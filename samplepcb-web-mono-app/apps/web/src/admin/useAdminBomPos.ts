import { computed, ref, watch, type Ref } from 'vue';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { ApiRequestError, apiGet, apiGetBlob, apiSend, apiSendBlob, apiSendForm } from '@sp/shared';
import { useListOrigin, withOrigin } from '@/next/lib/admin-origin';
import {
  AdminBomPartPackageResponse,
  AdminBomPoCreateResponse,
  AdminBomPoCrossListResponse,
  AdminBomPoListResponse,
  AdminBomPoMutationResponse,
  AdminBomShortageCandidatesResponse,
  type AdminBomShortageRecoverBodyType,
  AdminBomShipmentCrossListResponse,
  BomInvoiceDraftResponse,
  BomPartnerQuotationResponse,
  BomShipmentPackingListResponse,
  BomShipmentStatementResponse,
  apiRoutes,
  type AdminBomPartPackageActionBodyType,
  type AdminBomPoCreateBodyType,
  type AdminBomPoCrossListQueryType,
  type AdminBomShipmentCrossListQueryType,
  type AdminBomShipmentReceiveBodyType,
  type AdminBomShipmentUpsertBodyType,
  type BomInvoiceDataType,
  type BomPartnerQuotationType,
  type BomShipmentPackingListSaveBodyType,
  type BomShipmentPackingListType,
  type BomShipmentStatementType,
  type BomShipmentFileTypeType,
} from '@sp/api-contract';

// 협력사 발주서(D18) — /api/admin/bom-quotes/:id/pos (requireAdmin)

const base = apiRoutes.adminBomQuotes;

export function useAdminBomPos(quoteId: Ref<string | null>) {
  return useQuery({
    queryKey: computed(() => ['admin', 'bom-pos', quoteId.value]),
    queryFn: () => apiGet(`${base}/${quoteId.value ?? ''}/pos`, AdminBomPoListResponse),
    enabled: computed(() => quoteId.value !== null),
    retry: false,
  });
}

/** 두 관리자 화면에서 최신 미리보기를 읽은 뒤에만 구매처를 기본 선택한다. */
export function useBomPoOpener(quoteId: Ref<string | null>, poQuery: Pick<ReturnType<typeof useAdminBomPos>, 'refetch'>) {
  const poCreateOpen = ref(false);
  const poOpening = ref(false);
  const poError = ref('');
  let generation = 0;

  watch(quoteId, () => {
    // 조회 도중 다른 진행 건으로 이동했다가 돌아온 경우에도 이전 응답을 무시한다.
    generation++;
    poCreateOpen.value = false;
    poOpening.value = false;
    poError.value = '';
  }, { flush: 'sync' });

  async function openPoCreate(): Promise<void> {
    if (quoteId.value === null || poOpening.value || poCreateOpen.value) return;
    const current = generation;
    poOpening.value = true;
    poError.value = '';
    // 재조회에 실패해도 직전 데이터가 남아 있을 수 있다.
    const result = await poQuery.refetch({ throwOnError: true }).catch(() => null);
    if (current !== generation) return;
    poOpening.value = false;
    if (result?.isSuccess && result.fetchStatus === 'idle') poCreateOpen.value = true;
    else poError.value = '최신 발주 목록을 확인하지 못했습니다. 발주서 생성을 다시 눌러 주세요.';
  }

  return { poCreateOpen, poOpening, poError, openPoCreate };
}

const invalidate = (qc: ReturnType<typeof useQueryClient>): void => {
  void qc.invalidateQueries({ queryKey: ['admin', 'bom-pos'] });
  void qc.invalidateQueries({ queryKey: ['admin', 'bom-quotes'] }); // poCount 파생 갱신
  void qc.invalidateQueries({ queryKey: ['admin', 'bom-shipments'] }); // 횡단 워크큐 갱신
  void qc.invalidateQueries({ queryKey: ['admin', 'bom-orders'] }); // 부족분·대체 PO 배송 게이트
};

export function useAdminBomShortageCandidates(
  quoteId: Ref<string | null>,
  shortageId: Ref<number | null>,
) {
  return useQuery({
    queryKey: computed(() => [
      'admin',
      'bom-shortage-candidates',
      quoteId.value,
      shortageId.value,
    ]),
    queryFn: () =>
      apiGet(
        `${base}/${quoteId.value ?? ''}/shortages/${String(shortageId.value ?? '')}/candidates`,
        AdminBomShortageCandidatesResponse,
      ),
    enabled: computed(() => quoteId.value !== null && shortageId.value !== null),
    retry: false,
  });
}

export function useRecoverBomShortage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      quoteId,
      shortageId,
      body,
    }: {
      quoteId: string;
      shortageId: number;
      body: AdminBomShortageRecoverBodyType;
    }) =>
      apiSend(
        'POST',
        `${base}/${quoteId}/shortages/${String(shortageId)}/recover`,
        body,
        AdminBomPoMutationResponse,
      ),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

// ── 횡단 워크큐(관리자 메뉴 재편) — 발주/선적·배송 메뉴 목록 ─────────────────

export interface AdminBomPoCrossFilters {
  page: number;
  pageSize: number;
  tab: AdminBomPoCrossListQueryType['tab'];
}

export function useAdminBomPoCross(filters: Ref<AdminBomPoCrossFilters>) {
  const origin = useListOrigin();
  return useQuery({
    queryKey: ['admin', 'bom-pos', 'cross', filters, origin],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(filters.value.page),
        pageSize: String(filters.value.pageSize),
        tab: filters.value.tab,
      });
      return apiGet(withOrigin(`${apiRoutes.adminBomPos}?${params.toString()}`, origin.value), AdminBomPoCrossListResponse);
    },
    placeholderData: keepPreviousData,
  });
}

/** 메뉴 배지용 구매 확인 대기(공급사 발주서) 수 — 구매 완료 처리를 관리자가 한다. */
export function useBomPosPurchaseCount(enabled: Ref<boolean>) {
  return useQuery({
    queryKey: ['admin', 'bom-pos', 'purchase-count'],
    queryFn: () => apiGet(`${apiRoutes.adminBomPos}?page=1&pageSize=1&tab=purchase`, AdminBomPoCrossListResponse),
    enabled,
    select: (res) => res.data.counts.purchase,
    refetchInterval: 60_000,
  });
}

export interface AdminBomShipmentCrossFilters {
  page: number;
  pageSize: number;
  tab: AdminBomShipmentCrossListQueryType['tab'];
}

export function useAdminBomShipmentCross(filters: Ref<AdminBomShipmentCrossFilters>) {
  const origin = useListOrigin();
  return useQuery({
    queryKey: ['admin', 'bom-shipments', 'cross', filters, origin],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(filters.value.page),
        pageSize: String(filters.value.pageSize),
        tab: filters.value.tab,
      });
      return apiGet(
        withOrigin(`${apiRoutes.adminBomShipments}?${params.toString()}`, origin.value),
        AdminBomShipmentCrossListResponse,
      );
    },
    placeholderData: keepPreviousData,
  });
}

export function useCreateBomPos() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, body }: { quoteId: string; body: AdminBomPoCreateBodyType }) =>
      apiSend('POST', `${base}/${quoteId}/pos`, body, AdminBomPoCreateResponse),
    onError: async (error, { quoteId }) => {
      if (!(error instanceof ApiRequestError)) return;
      if (error.status !== 409 && error.payload?.error !== 'PO_ISSUE_TIMEOUT') return;
      // 창을 연 사이 구매처·회신·확인 상태가 달라질 수 있다. 이 건만 다시 읽고 발행은 자동 재시도하지 않는다.
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['admin', 'bom-quotes', 'detail', quoteId], exact: true }),
        qc.invalidateQueries({ queryKey: ['admin', 'bom-rfqs', quoteId], exact: true }),
        qc.invalidateQueries({ queryKey: ['admin', 'bom-pos', quoteId], exact: true }),
      ]);
    },
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

export function useDeleteBomPo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, poId }: { quoteId: string; poId: number }) =>
      apiSend('DELETE', `${base}/${quoteId}/pos/${String(poId)}`, undefined, AdminBomPoMutationResponse),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

export function useCloseBomPo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, poId }: { quoteId: string; poId: number }) =>
      apiSend('POST', `${base}/${quoteId}/pos/${String(poId)}/close`, undefined, AdminBomPoMutationResponse),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

// 공급사 조직은 포털 로그인 주체가 없으므로 구매담당이 실제 외부 주문 완료를 확인한다.
export function useConfirmSupplierBomPo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, poId }: { quoteId: string; poId: number }) =>
      apiSend(
        'POST',
        `${base}/${quoteId}/pos/${String(poId)}/confirm`,
        undefined,
        AdminBomPoMutationResponse,
      ),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

// 선적 등록/수정(D21) — 발주서당 1건, mode 는 생성 시 박제.
export function useUpsertBomShipment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      quoteId,
      poId,
      body,
    }: {
      quoteId: string;
      poId: number;
      body: AdminBomShipmentUpsertBodyType;
    }) =>
      apiSend('PUT', `${base}/${quoteId}/pos/${String(poId)}/shipment`, body, AdminBomPoMutationResponse),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

// 입고 확인(검수 ⑩, D21-2) — 편차 메모와 함께 최종 단계로 마감.
export function useReceiveBomShipment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      quoteId,
      poId,
      body,
    }: {
      quoteId: string;
      poId: number;
      body: AdminBomShipmentReceiveBodyType;
    }) =>
      apiSend('POST', `${base}/${quoteId}/pos/${String(poId)}/shipment/receive`, body, AdminBomPoMutationResponse),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

// 묶음에서 제외(§6.10) — 대표 불가·발송 준비 단계만(협력사와 같은 규칙).
export function useDetachBomShipmentPo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, poId }: { quoteId: string; poId: number }) =>
      apiSend(
        'DELETE',
        `${base}/${quoteId}/pos/${String(poId)}/shipment/membership`,
        undefined,
        AdminBomPoMutationResponse,
      ),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

// 선적 첨부(D22) — 종류별 1건(재업로드=교체), 실파일은 파일서버·메타는 sp_file.
export function useUploadBomShipmentFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      quoteId,
      poId,
      fileType,
      file,
    }: {
      quoteId: string;
      poId: number;
      fileType: BomShipmentFileTypeType;
      file: File;
    }) => {
      const form = new FormData();
      form.append('fileType', fileType);
      form.append('file', file);
      return apiSendForm(
        'POST',
        `${base}/${quoteId}/pos/${String(poId)}/shipment/files`,
        form,
        AdminBomPoMutationResponse,
      );
    },
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

export function useDeleteBomShipmentFile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, poId, fileId }: { quoteId: string; poId: number; fileId: number }) =>
      apiSend(
        'DELETE',
        `${base}/${quoteId}/pos/${String(poId)}/shipment/files/${String(fileId)}`,
        undefined,
        AdminBomPoMutationResponse,
      ),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}

/** 첨부 다운로드 — Bearer 필요라 <a href> 불가, blob → objectURL 저장(관례). */
export async function downloadBomShipmentFile(
  quoteId: string,
  poId: number,
  fileId: number,
  name: string,
): Promise<void> {
  const blob = await apiGetBlob(`${base}/${quoteId}/pos/${String(poId)}/shipment/files/${String(fileId)}`);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 상업송장 생성기(D23) API 묶음 — InvoiceEditorModal 콜백 주입용(관리자 대리 작성). */
export const adminInvoiceApi = (quoteId: string, poId: number) => ({
  loadDraft: (fresh: boolean): Promise<BomInvoiceDataType> =>
    apiGet(
      `${base}/${quoteId}/pos/${String(poId)}/shipment/invoice?fresh=${String(fresh)}`,
      BomInvoiceDraftResponse,
    ).then((res) => res.data),
  saveDraft: (data: BomInvoiceDataType) =>
    apiSend(
      'PUT',
      `${base}/${quoteId}/pos/${String(poId)}/shipment/invoice`,
      data,
      BomInvoiceDraftResponse,
    ),
  renderXlsx: (data: BomInvoiceDataType): Promise<Blob> =>
    apiSendBlob('POST', `${base}/${quoteId}/pos/${String(poId)}/shipment/invoice/xlsx`, data),
});

/** 묶음 선적의 Case 경계와 무관하게 PO별 협력사 견적서를 조회한다. */
export const loadAdminPartnerQuotation = (poId: number): Promise<BomPartnerQuotationType> =>
  apiGet(
    `${apiRoutes.adminBomPos}/${String(poId)}/quotation`,
    BomPartnerQuotationResponse,
  ).then((res) => res.data);

/** 선적별 거래명세서 — 협력사 포털과 같은 서버 스냅샷. */
export const loadAdminShipmentStatement = (
  shipmentId: number,
): Promise<BomShipmentStatementType> =>
  apiGet(
    `${apiRoutes.adminBomShipments}/${String(shipmentId)}/statement`,
    BomShipmentStatementResponse,
  ).then((res) => res.data);

/** 선적 리스트·QR 라벨(D24) — 관리자 대리 작성·재인쇄. */
export const adminPackingApi = (shipmentId: number) => ({
  load: (): Promise<BomShipmentPackingListType> =>
    apiGet(
      `${apiRoutes.adminBomShipments}/${String(shipmentId)}/packing-list`,
      BomShipmentPackingListResponse,
    ).then((res) => res.data),
  save: (body: BomShipmentPackingListSaveBodyType) =>
    apiSend(
      'PUT',
      `${apiRoutes.adminBomShipments}/${String(shipmentId)}/packing-list`,
      body,
      BomShipmentPackingListResponse,
    ).then((res) => res.data),
  markPrinted: () =>
    apiSend(
      'POST',
      `${apiRoutes.adminBomShipments}/${String(shipmentId)}/packing-list/print`,
      undefined,
      BomShipmentPackingListResponse,
    ).then((res) => res.data),
});

/** QR token 또는 인쇄된 labelCode로 실물 포장 추적 원장을 조회한다. */
export function useAdminBomPackage(code: Ref<string | null>) {
  return useQuery({
    queryKey: computed(() => ['admin', 'bom-package', code.value]),
    queryFn: () =>
      apiGet(
        `${apiRoutes.adminBomPackages}/${encodeURIComponent(code.value ?? '')}`,
        AdminBomPartPackageResponse,
      ),
    enabled: computed(() => code.value !== null && code.value !== ''),
    retry: false,
  });
}

export function useAdminBomPackageAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ code, body }: { code: string; body: AdminBomPartPackageActionBodyType }) =>
      apiSend(
        'POST',
        `${apiRoutes.adminBomPackages}/${encodeURIComponent(code)}/actions`,
        body,
        AdminBomPartPackageResponse,
      ),
    onSuccess: (_data, variables) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-package', variables.code] });
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-shipments'] });
    },
  });
}

// 외부 카트 상태 확인(D41) — Mouser 카트가 지금도 발주 품목대로 담겨 있는지 대조해 live* 로 박제.
// 다른 워크큐 파생값과 무관하므로 발주서 목록만 갱신한다.
export function useCheckExternalPo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, poId }: { quoteId: string; poId: number }) =>
      apiSend(
        'POST',
        `${base}/${quoteId}/pos/${String(poId)}/external/check`,
        undefined,
        AdminBomPoMutationResponse,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['admin', 'bom-pos'] });
    },
  });
}

/** 공급사 장바구니 가져오기 파일(D41) — Bearer 필요라 <a href> 불가, blob → objectURL 저장(관례). */
export async function downloadBomPoImportFile(
  quoteId: string,
  poId: number,
  name: string,
): Promise<void> {
  const blob = await apiGetBlob(`${base}/${quoteId}/pos/${String(poId)}/external/import-file`);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 외부 실행 재시도/재발급/다시 담기(D20·D41) — Mouser 는 같은 CartKey 전체 교체, DigiKey 는 새 single-use 리스트.
export function useExecuteExternalPo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ quoteId, poId }: { quoteId: string; poId: number }) =>
      apiSend('POST', `${base}/${quoteId}/pos/${String(poId)}/external`, undefined, AdminBomPoMutationResponse),
    onSuccess: () => {
      invalidate(qc);
    },
  });
}
