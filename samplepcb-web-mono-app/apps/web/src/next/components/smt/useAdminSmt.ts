import { computed, type Ref } from 'vue';
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/vue-query';
import {
  AdminSmtAssemblyResponse,
  AdminSmtBadgeCountsResponse,
  AdminSmtBomBuildResponse,
  AdminSmtEqListResponse,
  AdminSmtEqOrderResponse,
  AdminSmtEqResponse,
  AdminSmtLinkStatusResponse,
  AdminOrderActionResponse,
  AdminSmtOrderDeleteResponse,
  AdminSmtOrderListResponse,
  AdminSmtPartCreateResponse,
  AdminSmtPaymentListResponse,
  AdminSmtLogiBoardResponse,
  AdminSmtLogiDetailResponse,
  AdminSmtPoBoardResponse,
  AdminSmtPoDetailResponse,
  AdminSmtPullConflict,
  AdminSmtPullResponse,
  AdminSmtQueueListResponse,
  AdminSmtQuoteDetailResponse,
  AdminSmtReceiveLogResponse,
  AdminSmtReviewResponse,
  AdminSmtStaffViewResponse,
  AdminSmtInspectionsResponse,
  AdminSmtWorkOrderResponse,
  apiRoutes,
  type AdminSmtAssemblyBodyType,
  type AdminSmtPartSeenType,
  type AdminSmtSuppliedBodyType,
  type AdminSmtEqCreateBodyType,
  type AdminSmtEqTab,
  type AdminSmtQueueTab,
  type SmtEqTopic,
  type AdminSmtOrderTab,
  type AdminSmtPaymentTab,
  type AdminSmtLogiTab,
  type AdminSmtPoBoardTab,
  type AdminSmtPullBodyType,
  type AdminSmtPullResponseType,
  type AdminSmtQuoteDetailResponseType,
  type AdminSmtReviewBodyType,
  type AdminSmtWorkCheckBodyType,
  type AdminSmtWorkOrderResponseType,
  type AdminSmtWorkPlanBodyType,
  type AdminSmtBomInspectionBodyType,
  type AdminSmtInspectionsResponseType,
  type AdminSmtInspectionsType,
  type AdminSmtPcbaInspectionBodyType,
  type SmtInspectionKind,
  type SmartsmtReceiveResult,
  type SmartsmtView,
  type SmtPartKind,
} from '@sp/api-contract';
import { ApiRequestError, apiGet, apiGetBlob, apiSend, apiSendForm } from '@sp/shared';
import { confirmDialog } from '@/next/lib/dialog';
import { smtAmount, smtDateTime } from './smt-format';

// SMT 모듈 서버 상태 훅 — /api/admin/smt/* (docs/SMARTSMT_INTEGRATION.md §4.5). 계약은 @sp/api-contract
// (smartsmt.ts 의 "관리자 화면" 절), 무효화는 ['admin','smt'] 접두 일괄(관례). 계약 패키지의 apiRoutes 에는 이
// 모듈의 경로가 없어 여기 한 곳에 둔다(useAdminMailLogs 와 같은 방식).

const base = '/api/admin/smt';
const SMT_KEY = ['admin', 'smt'] as const;

export interface AdminSmtOrderFilters {
  page: number;
  pageSize: number;
  tab: AdminSmtOrderTab;
  q: string;
}

const orderListPath = (f: AdminSmtOrderFilters): string => {
  const params = new URLSearchParams();
  params.set('page', String(f.page));
  params.set('pageSize', String(f.pageSize));
  params.set('tab', f.tab);
  if (f.q.trim() !== '') params.set('search', f.q.trim());
  return `${base}/orders?${params.toString()}`;
};

/** 견적관리 목록 — 주문 단위 한 줄(마지막 견적 기준). */
export function useAdminSmtOrders(filters: Ref<AdminSmtOrderFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'orders', filters],
    queryFn: () => apiGet(orderListPath(filters.value), AdminSmtOrderListResponse),
    placeholderData: keepPreviousData,
  });
}

// ── 주문 · 결제 큐(docs §13) — SMT 의뢰가 담긴 영카트 주문 ───────────────────────────────────

export interface AdminSmtPaymentFilters {
  page: number;
  pageSize: number;
  tab: AdminSmtPaymentTab;
}

const paymentListPath = (f: AdminSmtPaymentFilters): string =>
  `${base}/order-payments?${new URLSearchParams({ page: String(f.page), pageSize: String(f.pageSize), tab: f.tab }).toString()}`;

/** 주문 · 결제 — 영카트 주문 한 건이 한 줄. */
export function useAdminSmtPayments(filters: Ref<AdminSmtPaymentFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'payments', 'list', filters],
    queryFn: () => apiGet(paymentListPath(filters.value), AdminSmtPaymentListResponse),
    placeholderData: keepPreviousData,
  });
}

/**
 * SMT 메뉴 배지 · 단계 화면의 바깥 탭 건수(docs §13.20) — 지금 관리자 차례인 일. 숫자의 정의는 서버 한 곳(GET /smt/badge-counts)이다.
 * 메뉴와 단계 화면이 같은 키를 써서 요청은 한 번 나간다. SMT 의 조작은 ['admin','smt'] 를 무효화하므로 함께 새로 읽힌다.
 */
export function useSmtBadgeCounts(enabled: Ref<boolean>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'badge-counts'],
    queryFn: () => apiGet(`${base}/badge-counts`, AdminSmtBadgeCountsResponse),
    enabled,
    select: (res) => res.data,
    refetchInterval: 60_000,
  });
}

/**
 * 입금확인 — 통합 주문의 전이(PATCH /api/admin/orders/status)를 그대로 쓴다(조작 경로 하나).
 * 성공하면 SMT 모듈 전체를 다시 부른다 — 견적관리 목록 · 상세의 주문 상태(입금)도 함께 바뀐다.
 */
export function useConfirmSmtReceipt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ odId, sendMail }: { odId: string; sendMail: boolean }) =>
      apiSend(
        'PATCH',
        `${apiRoutes.adminOrders}/status`,
        { target: '입금', odIds: [odId], sendMail, sendSms: false },
        AdminOrderActionResponse,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/**
 * 부품 견적(BOM) 만들기의 상태 — 로컬 개발 전용(docs §13.18). 만드는 중에는 3초마다 다시 읽는다.
 * 되받을 환경이 없는 곳(운영 · 개발 서버)은 늘 unavailable 이라 화면에 아무것도 나오지 않는다.
 */
export function useSmtBomBuild(orderRowId: Ref<number>, enabled: Ref<boolean>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'bom-build', orderRowId],
    queryFn: () => apiGet(`${base}/orders/${String(orderRowId.value)}/bom-build`, AdminSmtBomBuildResponse),
    enabled,
    refetchInterval: (query) => (query.state.data?.data.state === 'running' ? 3_000 : false),
  });
}

/** 부품 견적(BOM) 만들기 시작 — 뒤에서 돈다. 응답은 시작한 뒤의 상태다. */
export function useStartSmtBomBuild() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderRowId: number) => apiSend('POST', `${base}/orders/${String(orderRowId)}/bom-build`, undefined, AdminSmtBomBuildResponse),
    onSuccess: (_data, orderRowId) => {
      void qc.invalidateQueries({ queryKey: [...SMT_KEY, 'bom-build', orderRowId] });
    },
  });
}

/**
 * 이행 파트의 Case 만들기(docs §13.6) — PCB · 메탈마스크는 PCB 협력 Case, 부품은 스마트 BOM Case(견적의 복제본).
 * 결제된 의뢰에서만 된다(서버가 409 로 이유를 준다). 성공하면 상세를 다시 부른다.
 */
export function useCreateSmtPart() {
  const qc = useQueryClient();
  return useMutation({
    // seen — 다시 만들 때, 화면에서 본 진행 건(그때의 모습까지)과 견적. 그사이 다른 담당자가 바꿨으면 서버가 멈춘다(§29.9 · §31.4).
    mutationFn: (input: { orderRowId: number; kind: SmtPartKind; recreate?: { refId: number; quoteRowId: number; stamp?: string } }) =>
      apiSend(
        'POST',
        `${base}/orders/${String(input.orderRowId)}/parts`,
        { kind: input.kind, ...(input.recreate === undefined ? {} : { recreate: true, seen: input.recreate }) },
        AdminSmtPartCreateResponse,
      ),
    // 거절됐을 때도 다시 부른다 — 대개 화면이 낡아서다.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/** [지금 부품 유지](§34) — 새 견적에서 부품만 바뀐 부품 진행 건을 그대로 두고 새 견적에 잇는다. seen 은 다시 만들 때와 같다. */
export function useKeepSmtParts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { orderRowId: number; seen: AdminSmtPartSeenType }) =>
      apiSend('POST', `${base}/orders/${String(input.orderRowId)}/parts/keep`, { seen: input.seen }, AdminSmtPartCreateResponse),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/**
 * SMT 생산 단계(docs §13.7 · §23) — 한 칸씩 올리고 내린다. 시작(키팅)은 자재가 모두 입고된 뒤(또는 사유를 적은 강제 시작).
 * 서버가 409 로 이유를 준다. 성공하면 상세 · 주문 · 결제 큐를 다시 부른다.
 */
export function useMoveSmtAssembly() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { orderRowId: number; body: AdminSmtAssemblyBodyType }) =>
      apiSend('POST', `${base}/orders/${String(input.orderRowId)}/assembly`, input.body, AdminSmtAssemblyResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/** 사급 자재 입고(§13.13) — 고객이 보낸 자재의 입고 확인 · 받지 않음 · 되돌리기. 생산 카드가 새로 온다. */
export function useRecordSmtSupplied() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { orderRowId: number; body: AdminSmtSuppliedBodyType }) =>
      apiSend('POST', `${base}/orders/${String(input.orderRowId)}/supplied`, input.body, AdminSmtAssemblyResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

// ── 작업지시서(docs §23.6) — 자재 검수. 줄마다 확인하고, 모두 확인해야 키팅으로 넘어간다 ─────────────────

const workOrderKey = (orderRowId: number) => [...SMT_KEY, 'work-order', orderRowId] as const;

/** 의뢰의 작업지시서 — 결제된, 조립을 시킨 의뢰에만 있다(아니면 404). */
export function useAdminSmtWorkOrder(orderRowId: Ref<number>) {
  return useQuery({
    queryKey: computed(() => workOrderKey(orderRowId.value)),
    queryFn: () => apiGet(`${base}/orders/${String(orderRowId.value)}/work-order`, AdminSmtWorkOrderResponse),
    select: (res) => res.data,
  });
}

/**
 * 응답으로 받은 새 작업지시서를 그 자리에 놓는다. 줄 하나를 누를 때마다 SMT 화면 전체를 다시 부르지 않게, 생산 카드가 읽는
 * 확인 수(상세의 assembly.workCheck)만 함께 고치고 목록은 다음에 열 때 새로 읽게 둔다.
 */
function putWorkOrder(qc: QueryClient, res: AdminSmtWorkOrderResponseType): void {
  const { orderRowId, progress } = res.data;
  qc.setQueryData(workOrderKey(orderRowId), res);
  qc.setQueriesData<AdminSmtQuoteDetailResponseType>({ queryKey: [...SMT_KEY, 'quote'] }, (old) =>
    old?.data.assembly == null || old.data.order.id !== orderRowId
      ? old
      : { ...old, data: { ...old.data, assembly: { ...old.data.assembly, workCheck: progress } } },
  );
  void qc.invalidateQueries({ queryKey: [...SMT_KEY, 'queue'], refetchType: 'none' });
}

/** 줄을 확인하거나 푼다. 빠르게 여러 줄을 눌러도 한 번에 하나씩 나간다 — 늦게 온 앞의 답이 뒤의 답을 덮지 않게. */
export function useCheckSmtWork(orderRowId: Ref<number>) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: 'smt-work-check' },
    mutationFn: (body: AdminSmtWorkCheckBodyType) => apiSend('POST', `${base}/orders/${String(orderRowId.value)}/work-order/checks`, body, AdminSmtWorkOrderResponse),
    onSuccess: (res) => {
      putWorkOrder(qc, res);
    },
    // 그사이 발주가 바뀌었을 수 있다 — 지금 값을 다시 읽는다.
    onError: () => {
      void qc.invalidateQueries({ queryKey: workOrderKey(orderRowId.value) });
    },
  });
}

/** 작업예정일을 적거나 지운다. */
export function usePlanSmtWork(orderRowId: Ref<number>) {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: 'smt-work-check' },
    mutationFn: (body: AdminSmtWorkPlanBodyType) => apiSend('PUT', `${base}/orders/${String(orderRowId.value)}/work-order/plan`, body, AdminSmtWorkOrderResponse),
    onSuccess: (res) => {
      putWorkOrder(qc, res);
    },
  });
}

// ── 검사성적서(docs §26) — PCBA · BOM 두 장. 고객에게 보내기 전에 적고 발급한다 ───────────────────────

const inspectionsKey = (orderRowId: number) => [...SMT_KEY, 'inspections', orderRowId] as const;
const inspectionsPath = (orderRowId: number): string => `${base}/orders/${String(orderRowId)}/inspections`;

/** 의뢰의 검사성적서 두 장 — 결제된, 조립을 시킨 의뢰에만 있다(아니면 404). */
export function useAdminSmtInspections(orderRowId: Ref<number>, enabled?: Ref<boolean>) {
  return useQuery({
    queryKey: computed(() => inspectionsKey(orderRowId.value)),
    queryFn: () => apiGet(inspectionsPath(orderRowId.value), AdminSmtInspectionsResponse),
    select: (res) => res.data,
    ...(enabled === undefined ? {} : { enabled }),
  });
}

export type SmtInspectionSend = { kind: 'pcba'; body: AdminSmtPcbaInspectionBodyType } | { kind: 'bom'; body: AdminSmtBomInspectionBodyType };

/**
 * 검사성적서를 적는 일들 — 임시 저장 · 발급 · 다시 열기 · 사진 붙이기 · 떼기. 모두 두 장을 통째로 돌려받아 그 자리에 놓는다.
 * 상세의 다른 값은 바뀌지 않으므로 다시 부르지 않고, 목록(보낼 줄의 성적서 표시)만 다음에 열 때 새로 읽게 둔다.
 * 발급만 다르다 — 판정이 배송 처리(사유를 물을지)를 바꾸므로 상세를 다시 읽는다.
 */
export function useSmtInspectionActions(orderRowId: () => number) {
  const qc = useQueryClient();
  const put = (res: AdminSmtInspectionsResponseType): AdminSmtInspectionsType => {
    qc.setQueryData(inspectionsKey(res.data.orderRowId), res);
    void qc.invalidateQueries({ queryKey: [...SMT_KEY, 'queue'], refetchType: 'none' });
    return res.data;
  };
  const path = (): string => inspectionsPath(orderRowId());
  const save = useMutation({ mutationFn: (input: SmtInspectionSend) => apiSend('PUT', `${path()}/${input.kind}`, input.body, AdminSmtInspectionsResponse).then(put) });
  const issue = useMutation({
    mutationFn: (input: SmtInspectionSend) => apiSend('POST', `${path()}/${input.kind}/issue`, input.body, AdminSmtInspectionsResponse).then(put),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...SMT_KEY, 'quote'] }),
  });
  const reopen = useMutation({ mutationFn: (kind: SmtInspectionKind) => apiSend('POST', `${path()}/${kind}/reopen`, {}, AdminSmtInspectionsResponse).then(put) });
  const addPhoto = useMutation({
    mutationFn: ({ kind, file }: { kind: SmtInspectionKind; file: File }) => {
      const form = new FormData();
      form.append('file', file, file.name);
      return apiSendForm('POST', `${path()}/${kind}/photos`, form, AdminSmtInspectionsResponse).then(put);
    },
  });
  const removePhoto = useMutation({
    mutationFn: ({ kind, fileId }: { kind: SmtInspectionKind; fileId: number }) => apiSend('DELETE', `${path()}/${kind}/photos/${String(fileId)}`, undefined, AdminSmtInspectionsResponse).then(put),
  });
  return {
    save: save.mutateAsync,
    issue: issue.mutateAsync,
    reopen: reopen.mutateAsync,
    addPhoto: addPhoto.mutateAsync,
    removePhoto: removePhoto.mutateAsync,
    saving: save.isPending,
    issuing: issue.isPending,
    reopening: reopen.isPending,
  };
}

/** 성적서의 사진 — <img> 는 인증 헤더를 못 실으므로 받아서 blob 주소로 바꾼다. 다 쓰면 revokeObjectURL. */
export async function fetchSmtInspectionPhotoUrl(orderRowId: number, kind: SmtInspectionKind, fileId: number): Promise<string> {
  return URL.createObjectURL(await apiGetBlob(`${inspectionsPath(orderRowId)}/${kind}/photos/${String(fileId)}`));
}

// ── 「생산·납품」 목록(docs §13.9 · §23) — 결제된 의뢰를 할 차례로 가른다 ────────────────────────

export interface AdminSmtQueueFilters {
  page: number;
  pageSize: number;
  tab: AdminSmtQueueTab;
  q: string;
}

export function useAdminSmtQueue(filters: Ref<AdminSmtQueueFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'queue', filters],
    queryFn: () =>
      apiGet(
        `${base}/assembly-queue?${new URLSearchParams({ page: String(filters.value.page), pageSize: String(filters.value.pageSize), tab: filters.value.tab, q: filters.value.q }).toString()}`,
        AdminSmtQueueListResponse,
      ),
    placeholderData: keepPreviousData,
  });
}

// ── 발주·EQ 「전체」(docs §20) — 의뢰 하나를 PCB · 부품 · 메탈마스크 줄로 묶는다 ──────────────────

export interface AdminSmtPoBoardFilters {
  page: number;
  pageSize: number;
  tab: AdminSmtPoBoardTab;
  q: string;
}

export function useAdminSmtPoBoard(filters: Ref<AdminSmtPoBoardFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'po-board', filters],
    queryFn: () => {
      const { page, pageSize, tab, q } = filters.value;
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), tab, ...(q === '' ? {} : { q }) });
      return apiGet(`${base}/po-board?${params.toString()}`, AdminSmtPoBoardResponse);
    },
    placeholderData: keepPreviousData,
  });
}

/** SMT 상세의 「발주·EQ」 탭(docs §21) — 의뢰 하나의 묶음 · 발주서 · EQ 의 질문과 회신. 결제된 의뢰만(아니면 null 을 준다). */
export function useAdminSmtPoDetail(orderRowId: Ref<number | null>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'po-detail', orderRowId],
    queryFn: () => apiGet(`${base}/orders/${String(orderRowId.value)}/po-detail`, AdminSmtPoDetailResponse),
    enabled: computed(() => orderRowId.value !== null),
    select: (res) => res.data,
  });
}

// ── 선적·입고 「전체」(docs §22) — 의뢰 하나의 자재가 들어왔는가 ──────────────────────────────────

export interface AdminSmtLogiBoardFilters {
  page: number;
  pageSize: number;
  tab: AdminSmtLogiTab;
  q: string;
}

export function useAdminSmtLogiBoard(filters: Ref<AdminSmtLogiBoardFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'logistics-board', filters],
    queryFn: () => {
      const { page, pageSize, tab, q } = filters.value;
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), tab, ...(q === '' ? {} : { q }) });
      return apiGet(`${base}/logistics-board?${params.toString()}`, AdminSmtLogiBoardResponse);
    },
    placeholderData: keepPreviousData,
  });
}

/** SMT 상세의 「선적·입고」 탭(docs §22) — 목록의 묶음 하나. 결제된 의뢰만(아니면 null 을 준다). */
export function useAdminSmtLogiDetail(orderRowId: Ref<number | null>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'logistics-detail', orderRowId],
    queryFn: () => apiGet(`${base}/orders/${String(orderRowId.value)}/logistics`, AdminSmtLogiDetailResponse),
    enabled: computed(() => orderRowId.value !== null),
    select: (res) => res.data,
  });
}

// ── 고객 확인 요청(docs §13.9) — 적어 보내기 → 고객 회신 → 확인 완료 ───────────────────────────

/** 그 의뢰의 확인 요청 — topic 을 주면 그 주제만(스마트 BOM 의 Case 는 부품만 본다). */
export function useAdminSmtEqsOfOrder(orderRowId: Ref<number | null>, topic?: SmtEqTopic) {
  return useQuery({
    queryKey: [...SMT_KEY, 'eqs', 'order', orderRowId, topic ?? 'all'],
    queryFn: () =>
      apiGet(`${base}/orders/${String(orderRowId.value)}/eqs${topic === undefined ? '' : `?topic=${topic}`}`, AdminSmtEqOrderResponse),
    enabled: computed(() => orderRowId.value !== null),
    retry: false,
  });
}

export interface AdminSmtEqFilters {
  page: number;
  pageSize: number;
  tab: AdminSmtEqTab;
}

/** 의뢰를 가로지르는 확인 요청 목록 — SMT 메뉴 「발주·EQ」의 탭. */
export function useAdminSmtEqs(filters: Ref<AdminSmtEqFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'eqs', 'list', filters],
    queryFn: () =>
      apiGet(
        `${base}/eqs?${new URLSearchParams({ page: String(filters.value.page), pageSize: String(filters.value.pageSize), tab: filters.value.tab }).toString()}`,
        AdminSmtEqListResponse,
      ),
    placeholderData: keepPreviousData,
  });
}

/** 확인할 것을 적어 고객에게 보낸다 — 만들면 곧 나간다(메일 + 주문내역). */
export function useCreateSmtEq() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { orderRowId: number; body: AdminSmtEqCreateBodyType }) =>
      apiSend('POST', `${base}/orders/${String(input.orderRowId)}/eqs`, input.body, AdminSmtEqResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/** 확인을 마친다 — 회신 없이 마치면 메모가 필요하다(서버가 409 로 알린다). */
export function useCloseSmtEq() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { eqId: number; note?: string }) =>
      apiSend('POST', `${base}/eqs/${String(input.eqId)}/close`, input.note === undefined ? {} : { note: input.note }, AdminSmtEqResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/** 요청을 거둔다 — 회신 대기일 때만. */
export function useCancelSmtEq() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eqId: number) => apiSend('POST', `${base}/eqs/${String(eqId)}/cancel`, {}, AdminSmtEqResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/** SMT 화면을 다시 부르는 손잡이 — 통합 주문의 전이(배송 · 완료)처럼 다른 모듈의 훅으로 주문을 바꾼 뒤에 쓴다. */
export function useRefreshSmt(): () => void {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: SMT_KEY });
  };
}

/** 견적 상세 — 견적서 전체 + 동봉 파일 + 같은 주문의 견적 이력. id 는 sp_smt_quote 행 번호. */
export function useAdminSmtQuote(id: Ref<number | null>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'quote', id],
    queryFn: () => apiGet(`${base}/quotes/${String(id.value)}`, AdminSmtQuoteDetailResponse),
    enabled: computed(() => id.value !== null),
    // 없는 견적(404)을 세 번 다시 묻지 않는다.
    retry: false,
  });
}

export interface AdminSmtReceiveLogFilters {
  page: number;
  pageSize: number;
  /** '' = 전체 */
  result: SmartsmtReceiveResult | '';
}

/** 수신 기록 — SmartSMT 가 보낸 시도(성공·실패). */
export function useAdminSmtReceiveLogs(filters: Ref<AdminSmtReceiveLogFilters>) {
  return useQuery({
    queryKey: [...SMT_KEY, 'receive-logs', filters],
    queryFn: () => {
      const params = new URLSearchParams();
      params.set('page', String(filters.value.page));
      params.set('pageSize', String(filters.value.pageSize));
      if (filters.value.result !== '') params.set('result', filters.value.result);
      return apiGet(`${base}/receive-logs?${params.toString()}`, AdminSmtReceiveLogResponse);
    },
    placeholderData: keepPreviousData,
  });
}

/** 연동 상태 — 설정 여부와 최근 24시간 수신 요약(공유 비밀의 값은 오지 않는다). */
export function useAdminSmtLinkStatus() {
  return useQuery({
    queryKey: [...SMT_KEY, 'link-status'],
    queryFn: () => apiGet(`${base}/link-status`, AdminSmtLinkStatusResponse),
  });
}

/**
 * 견적서 가져오기 — 주문 번호로 SmartSMT 에서 당겨 와 저장한다(파일 없음). 실패는 ApiRequestError 로 던진다
 * (message = 서버가 준 문장, payload.error = SMARTSMT_PULL_ERRORS). 성공하면 목록·상세를 다시 부른다.
 * 화면은 `pull` 을 부른다 — 담당자가 확정한 의뢰면 무엇이 풀리는지 보이며 묻고, 풀겠다고 한 **그 확정**만 푼다(§33.3). 묻는 사이 다시 확정했으면
 * 서버가 받지 않으므로 다시 묻는다. 그만두면 null.
 */
export function usePullSmtQuote() {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: (body: AdminSmtPullBodyType) => apiSend('POST', `${base}/pull`, body, AdminSmtPullResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
  const attempt = async (body: AdminSmtPullBodyType): Promise<AdminSmtPullResponseType['data'] | null> => {
    try {
      return (await mutation.mutateAsync(body)).data;
    } catch (e) {
      const confirmed = e instanceof ApiRequestError ? AdminSmtPullConflict.safeParse(e.body).data?.confirmed : undefined;
      if (confirmed === undefined) throw e;
      const again = body.replaceConfirmedAt !== undefined;
      const ok = await confirmDialog({
        title: again ? '그사이 다시 확정했습니다' : '확정한 견적이 있습니다',
        message: `지금 확정: ${smtAmount(confirmed.total, confirmed.currency)} (${smtDateTime(confirmed.confirmedAt)})\n\nSmartSMT 의 지금 내용을 가져오면 이 확정이 풀려 고객에게 「검토 중」으로 보이고, 장바구니에 담아 둔 의뢰면 거기서도 빠집니다. 고객이 고치기만 하고 아직 견적을 요청하지 않은 내용일 수도 있습니다.\n\n확정을 풀고 가져올까요?`,
        confirmLabel: '확정 풀고 가져오기',
        tone: 'danger',
      });
      return ok ? await attempt({ ...body, replaceConfirmedAt: confirmed.confirmedAt }) : null;
    }
  };
  return { pull: (orderId: string) => attempt({ orderId }), isPending: mutation.isPending };
}

/**
 * 견적 확정 저장 — 항목(견적 줄 · 블록)의 금액만 보낸다. 합계는 서버가 계산한다. confirm=true 는 빈 금액이 없을 때만 받는다(409).
 * 성공하면 목록 · 상세를 다시 부른다(목록의 확정 표시가 함께 바뀐다).
 */
export function useSaveSmtReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: number; body: AdminSmtReviewBodyType }) =>
      apiSend('PUT', `${base}/quotes/${String(input.id)}/review`, input.body, AdminSmtReviewResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/**
 * 고객이 보는 smteyes 화면을 보기 전용으로 여는 주소(docs §27.5) — 누를 때마다 새로 받는다(2분 안에 한 번만 쓸 수 있다).
 * 주소가 곧 열람 권한이라 조회 캐시에 남지 않게 훅이 아니라 함수로 둔다.
 */
export async function fetchSmtStaffViewUrl(orderRowId: number, view: SmartsmtView): Promise<string> {
  const res = await apiSend('POST', `${base}/orders/${String(orderRowId)}/staff-view`, { view }, AdminSmtStaffViewResponse);
  return res.data.url;
}

/**
 * 주문 삭제(하드) — 주문 + 견적 · 확정 · 동봉 파일을 통째로 지운다. ids = 주문 행 번호(목록 항목의 id).
 * 일부만 지워질 수 있다(이미 없음 · 삭제 금지) — 응답의 deletedIds · skipped 로 가른다. 성공하면 목록 · 상세를 다시 부른다.
 */
export function useDeleteSmtOrders() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: number[]) => apiSend('POST', `${base}/orders/delete`, { ids }, AdminSmtOrderDeleteResponse),
    // 목록은 쓰지 않는 캐시(refetchType 'all')까지 새로 받고 끝나기를 기다린다 — 상세에서 지우고 목록으로 돌아갔을 때
    // 지운 줄이 옛 캐시로 잠깐 보이지 않게. 지운 주문의 상세는 다시 부르지 않는다(404 라 쓸 데가 없고 화면이 깜빡인다).
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: [...SMT_KEY, 'orders'], refetchType: 'all' });
    },
  });
}

/** 고친 금액을 버리고 SmartSMT 가 보낸 금액으로 되돌린다. */
export function useResetSmtReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => apiSend('DELETE', `${base}/quotes/${String(id)}/review`, undefined, AdminSmtReviewResponse),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: SMT_KEY });
    },
  });
}

/**
 * 가져오기 응답에는 견적 번호(quote_id)만 온다 — 상세 주소에 쓰는 행 번호를 찾는다.
 * 그 주문을 목록에서 찾아 마지막 견적이 그 견적이면 그 행, 아니면(이미 받아 둔 옛 견적) 상세의 이력에서 찾는다.
 * 못 찾으면 null(목록 검색으로 보여 준다).
 */
export async function findSmtQuoteRowId(orderId: string, quoteId: string): Promise<number | null> {
  const params = new URLSearchParams({ page: '1', pageSize: '100', tab: 'all', search: orderId });
  const list = await apiGet(`${base}/orders?${params.toString()}`, AdminSmtOrderListResponse);
  const latest = list.data.items.find((item) => item.orderId === orderId)?.latest ?? null;
  if (latest === null) return null;
  if (latest.quoteId === quoteId) return latest.id;
  const detail = await apiGet(`${base}/quotes/${String(latest.id)}`, AdminSmtQuoteDetailResponse);
  return detail.data.history.find((entry) => entry.quoteId === quoteId)?.id ?? null;
}

/** 동봉 파일 내려받기 — 인증 헤더가 필요한 주소라 <a href> 대신 Blob 으로 받아 저장한다(다른 관리자 화면과 같은 방식). */
// 동봉 파일을 그림으로 보일 때 — blob 주소를 만든다(다 쓰면 호출부가 URL.revokeObjectURL). 저장된 파일은 종류가 application/octet-stream 이라
// 파일 이름의 확장자로 그림 종류를 붙인다(검토서의 그림 파일, SMARTSMT_REPORT_IMAGE_PARTS).
const IMAGE_TYPES: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
export async function fetchAdminSmtImageUrl(fileId: number, name: string | null): Promise<string> {
  const blob = await apiGetBlob(`${base}/files/${String(fileId)}`);
  const extension = (name ?? '').split('.').pop()?.toLowerCase() ?? '';
  return URL.createObjectURL(new Blob([blob], { type: IMAGE_TYPES[extension] ?? 'image/png' }));
}

export async function downloadAdminSmtFile(fileId: number, name: string): Promise<void> {
  const blob = await apiGetBlob(`${base}/files/${String(fileId)}`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
