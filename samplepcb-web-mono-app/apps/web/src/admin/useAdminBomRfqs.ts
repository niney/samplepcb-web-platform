import { computed, watch, type Ref } from 'vue';
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { ApiRequestError, apiGet, apiSend } from '@sp/shared';
import {
  AdminBomQuotePartnerStockResponse,
  AdminBomRfqListResponse,
  AdminBomRfqReplyResponse,
  AdminBomRfqSelectionsRejected,
  AdminBomRfqSelectionsResponse,
  AdminBomRfqSendResponse,
  AdminBomSupplierRefreshResponse,
  apiRoutes,
  type AdminBomPartnerFxBodyType,
  type AdminBomRfqSelectionBodyType,
  type AdminBomRfqSelectionFailureReasonType,
  type AdminBomRfqSelectionsRejectedType,
  type AdminBomRfqSendBodyType,
  type BomRfqReplyBodyType,
} from '@sp/api-contract';

// 협력사 RFQ 발송·현황·대리 입력 — /api/admin/bom-quotes/:id/rfqs (requireAdmin)
// 설계 docs/SMARTBOM_PARTNER_RFQ.md §2.4·§3.4.

const base = apiRoutes.adminBomQuotes;

// 품목 × 보유 협력사(docs/PARTNER_PARTS.md) — "이 행을 누가 갖고 있나".
// 견적요청 대상을 고르는 근거라 품목 테이블과 발송 모달이 **같은 캐시**를 본다.
export function useAdminBomQuotePartnerStock(quoteId: Ref<string | null>) {
  return useQuery({
    queryKey: computed(() => ['admin', 'bom-quotes', quoteId.value, 'partner-stock'] as const),
    queryFn: () =>
      apiGet(
        `${base}/${quoteId.value ?? ''}/partner-stock`,
        AdminBomQuotePartnerStockResponse,
      ),
    enabled: computed(() => quoteId.value !== null),
    retry: false,
  });
}

export function useAdminBomRfqs(quoteId: Ref<string | null>) {
  return useQuery({
    queryKey: computed(() => ['admin', 'bom-rfqs', quoteId.value]),
    queryFn: () => apiGet(`${base}/${quoteId.value ?? ''}/rfqs`, AdminBomRfqListResponse),
    enabled: computed(() => quoteId.value !== null),
    retry: false,
  });
}

/** 회신 비교 진입 시 시작한 선정 부품 MPN 3사 최신조회 상태·결과. */
export function useAdminSupplierOfferRefresh(
  quoteId: Ref<string | null>,
  enabled: Ref<boolean>,
) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: computed(() => ['admin', 'bom-rfqs', quoteId.value, 'supplier-offers']),
    queryFn: () => apiGet(
      `${base}/${quoteId.value ?? ''}/supplier-offer-refresh`,
      AdminBomSupplierRefreshResponse,
    ),
    enabled: computed(() => enabled.value && quoteId.value !== null),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.data.status === 'running' ? 2_000 : false,
  });
  // 일부 공급사 조회가 실패해도 다른 쪽 구매 조건은 바뀔 수 있다. 같은 실행의 완료 응답은 한 번만 반영한다.
  let lastRun: string | null = null;
  watch(() => query.data.value?.data, (data) => {
    const id = quoteId.value;
    if (!id || !data?.runId || data.runId === lastRun || (data.status !== 'completed' && data.status !== 'failed')) return;
    lastRun = data.runId;
    void qc.invalidateQueries({ queryKey: ['admin', 'bom-quotes', 'detail', id] });
    void qc.invalidateQueries({ queryKey: ['admin', 'bom-quotes', 'candidates', id] });
    void qc.invalidateQueries({ queryKey: ['admin', 'bom-pos', id], exact: true });
  });
  return query;
}

export function useStartAdminSupplierOfferRefresh() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId }: { quoteId: string }) => apiSend(
      'POST',
      `${base}/${quoteId}/supplier-offer-refresh`,
      undefined,
      AdminBomSupplierRefreshResponse,
    ),
    onSuccess: (response, { quoteId }) => {
      qc.setQueryData(
        ['admin', 'bom-rfqs', quoteId, 'supplier-offers'],
        response,
      );
    },
  });
}

export function useSendBomRfqs() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, body }: { quoteId: string; body: AdminBomRfqSendBodyType }) =>
      apiSend('POST', `${base}/${quoteId}/rfqs`, body, AdminBomRfqSendResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-rfqs'] });
    },
  });
}

// 행별 협력사 회신/선정 부품 공급사 통합 선정 — 서버가 스냅샷 박제+재계산.
// 비교 화면의 「선정 적용」 — 바뀐 행을 한 번에 보낸다(전부 되거나 전부 안 된다, §6.46).
// 한 행씩 보내면 건마다 서버가 견적 전체를 다시 쓰고 화면도 건마다 다시 불러온다.
export function useApplyRfqSelections() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, changes }: { quoteId: string; changes: AdminBomRfqSelectionBodyType[] }) =>
      apiSend('POST', `${base}/${quoteId}/rfq-selections`, { changes }, AdminBomRfqSelectionsResponse),
    onSuccess: (_, { quoteId }) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-rfqs'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-quotes'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-pos', quoteId], exact: true });
    },
  });
}

/** 선정할 수 없는 행이 있어 묶음이 통째로 거절됐을 때의 행 목록 — 그 밖의 오류면 null. */
export function rfqSelectionFailuresOf(
  error: unknown,
): AdminBomRfqSelectionsRejectedType['failures'] | null {
  if (!(error instanceof ApiRequestError)) return null;
  const parsed = AdminBomRfqSelectionsRejected.safeParse(error.body);
  return parsed.success ? parsed.data.failures : null;
}

export const RFQ_SELECTION_FAILURE_LABELS: Record<AdminBomRfqSelectionFailureReasonType, string> = {
  'duplicate-item': '같은 행이 두 번 들어 있습니다',
  'item-not-found': '견적에서 이 행을 찾지 못했습니다',
  'rfq-item-not-found': '협력사 회신을 찾지 못했습니다',
  'not-priced': '회신에 단가가 없습니다',
  'fx-unavailable': '외화 환율이 없습니다 — 환율을 입력한 뒤 선정해 주세요',
  'candidate-not-found': '부품 후보를 찾지 못했습니다',
  'candidate-blocked': '선정할 수 없는 후보입니다',
  'candidate-not-exact': '품번이 정확히 일치하지 않는 후보입니다',
  'candidate-not-current': '그사이 선정 부품이 바뀌었습니다',
  'offer-not-found': '최신 시세에서 이 구매 조건이 사라졌습니다',
  'supplier-not-allowed': '선정할 수 없는 공급사입니다',
  'offer-not-priced': '이 구매 조건으로는 가격을 낼 수 없습니다',
};

// 협력사 외화 환율을 직접 굳힌다(견적 단위·통화별) — 이미 그 통화로 선정한 품목은 서버가 다시 환산한다.
export function useSetBomPartnerFx() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, body }: { quoteId: string; body: AdminBomPartnerFxBodyType }) =>
      apiSend('PUT', `${base}/${quoteId}/partner-fx`, body, AdminBomRfqListResponse),
    onSuccess: (_, { quoteId }) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-rfqs'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-quotes'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-pos', quoteId], exact: true });
    },
  });
}

// 매직링크 재발급(§6.9) — 구 토큰 즉시 무효(유출 회수·구 데이터 소급 발급 공용).
export function useReissueRfqMagicLink() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, rfqId }: { quoteId: string; rfqId: number }) =>
      apiSend(
        'POST',
        `${base}/${quoteId}/rfqs/${String(rfqId)}/magic-link`,
        undefined,
        AdminBomRfqListResponse,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-rfqs'] });
    },
  });
}

export function useAdminRfqReply() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      quoteId,
      rfqId,
      body,
    }: {
      quoteId: string;
      rfqId: number;
      body: BomRfqReplyBodyType;
    }) =>
      apiSend(
        'PUT',
        `${base}/${quoteId}/rfqs/${String(rfqId)}/reply`,
        body,
        AdminBomRfqReplyResponse,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-rfqs'] });
    },
  });
}
