import type { Ref } from 'vue';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import {
  AdminSmtClaimListResponse,
  AdminSmtClaimOrderResponse,
  SmtClaimResponse,
  type AdminSmtClaimCreateBodyType,
  type AdminSmtClaimReworkBodyType,
  type AdminSmtClaimTab,
  type AdminSmtClaimTransitionBodyType,
} from '@sp/api-contract';
import { apiGet, apiGetBlob, apiSend } from '@sp/shared';

// SMT 클레임 · A/S 서버 상태 훅 — /api/admin/smt/claims (docs/SMARTSMT_INTEGRATION.md §13.14).
// 무효화는 SMT 모듈과 같은 ['admin','smt'] 접두다(useAdminSmt.ts) — 판정이 바뀌면 상세 · 목록 · 배지가 함께 다시 온다.

const base = '/api/admin/smt';
const SMT_KEY = ['admin', 'smt'] as const;

/** 그 의뢰의 클레임과 접수 자격 — SMT 상세의 카드. */
export function useAdminSmtClaimsOfOrder(orderRowId: Ref<number | null>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'claims', 'order', orderRowId],
    queryFn: () => apiGet(`${base}/orders/${String(orderRowId.value)}/claims`, AdminSmtClaimOrderResponse),
    enabled: () => orderRowId.value !== null,
    select: (res) => res.data,
  });
}

export interface AdminSmtClaimFilters {
  page: number;
  pageSize: number;
  tab: AdminSmtClaimTab;
}

const listPath = (f: AdminSmtClaimFilters): string => `${base}/claims?page=${String(f.page)}&pageSize=${String(f.pageSize)}&tab=${f.tab}`;

/** 의뢰를 가로지르는 목록 — SMT 메뉴 「클레임·A/S」. */
export function useAdminSmtClaims(filters: Ref<AdminSmtClaimFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'claims', 'list', filters],
    queryFn: () => apiGet(listPath(filters.value), AdminSmtClaimListResponse),
    placeholderData: keepPreviousData,
  });
}

/** 메뉴 배지 — 할 일이 남은 클레임(접수됨 + 검토 중 + 재작업 진행 중). */
export function useSmtClaimsPendingCount(enabled: Ref<boolean>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'claims', 'badge-counts'],
    queryFn: () => apiGet(listPath({ page: 1, pageSize: 1, tab: 'pending' }), AdminSmtClaimListResponse),
    enabled,
    select: (res) => res.data.counts.pending,
    refetchInterval: 60_000,
  });
}

function useClaimMutation<T>(send: (input: T) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/** 대리 접수 — 전화 · 메일로 받은 것을 담당자가 적는다. */
export const useCreateSmtClaim = () =>
  useClaimMutation((input: { orderRowId: number; body: AdminSmtClaimCreateBodyType }) =>
    apiSend('POST', `${base}/orders/${String(input.orderRowId)}/claims`, input.body, SmtClaimResponse),
  );

/** 판정 전이 — 검토 시작 · 처리 완료 · 처리 불가. */
export const useTransitionSmtClaim = () =>
  useClaimMutation((input: { claimId: number; body: AdminSmtClaimTransitionBodyType }) =>
    apiSend('PATCH', `${base}/claims/${String(input.claimId)}`, input.body, SmtClaimResponse),
  );

/** 재작업 진행 — 한 칸 올리거나 내린다. */
export const useMoveSmtClaimRework = () =>
  useClaimMutation((input: { claimId: number; body: AdminSmtClaimReworkBodyType }) =>
    apiSend('POST', `${base}/claims/${String(input.claimId)}/rework`, input.body, SmtClaimResponse),
  );

/** 고객이 올린 사진을 내려받는다. */
export async function downloadSmtClaimFile(claimId: number, fileId: number, name: string): Promise<void> {
  const blob = await apiGetBlob(`${base}/claims/${String(claimId)}/files/${String(fileId)}`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
