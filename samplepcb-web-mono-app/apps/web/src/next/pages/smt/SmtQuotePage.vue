<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileTextIcon,
  InfoIcon,
  ListChecksIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  RotateCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from '@lucide/vue';
import {
  SMARTSMT_FILE_PART_LABELS,
  SMARTSMT_VIEWS,
  SMARTSMT_VIEW_LABELS,
  isSmartsmtProtectedOrder,
  isSmtClaimPending,
  smartsmtLabel,
  smtLogiRowTurn,
  smtPoRowTurn,
  type AdminSmtQuoteFileType,
  type SmartsmtView,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { confirmDialog } from '@/next/lib/dialog';
import {
  NEXT_SMT_ROUTES,
  isSmtDebugQuery,
  safeSmtReturnTo,
  smtQuoteSectionOf,
  smtQuoteTo,
  smtQuoteViewOf,
  smtReturnLabel,
  type SmtQuoteSection,
  type SmtQuoteView,
} from '@/next/smt-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { ButtonGroup } from '@/next/components/ui/button-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/next/components/ui/dropdown-menu';
import { Spinner } from '@/next/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import Panel from '@/next/components/common/Panel.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import SmtBlocksSection from '@/next/components/smt/SmtBlocksSection.vue';
import SmtFieldGrid from '@/next/components/smt/SmtFieldGrid.vue';
import SmtAnalysisCard from '@/next/components/smt/SmtAnalysisCard.vue';
import SmtEstimateDialog from '@/next/components/smt/SmtEstimateDialog.vue';
import SmtLogisticsTable from '@/next/components/smt/SmtLogisticsTable.vue';
import SmtOrderItems from '@/next/components/smt/SmtOrderItems.vue';
import SmtPcbaDialog from '@/next/components/smt/SmtPcbaDialog.vue';
import SmtPoEqList from '@/next/components/smt/SmtPoEqList.vue';
import SmtPoFiles from '@/next/components/smt/SmtPoFiles.vue';
import SmtPoSteps from '@/next/components/smt/SmtPoSteps.vue';
import SmtPoTable from '@/next/components/smt/SmtPoTable.vue';
import SmtProductionCard from '@/next/components/smt/SmtProductionCard.vue';
import SmtQuoteSheet from '@/next/components/smt/SmtQuoteSheet.vue';
import SmtReviewPanel from '@/next/components/smt/SmtReviewPanel.vue';
import SmtClaimCard from '@/next/components/smt/SmtClaimCard.vue';
import SmtEqCard from '@/next/components/smt/SmtEqCard.vue';
import SmtReportDialog from '@/next/components/smt/SmtReportDialog.vue';
import SmtRequestCard from '@/next/components/smt/SmtRequestCard.vue';
import SmtPartsReview from './quote/SmtPartsReview.vue';
import {
  smtBlockedBadge,
  smtFileCheckBadge,
  smtQuoteStatusBadge,
  smtSendStageBadge,
  smtShopOrderBadge,
  smtSourceBadge,
} from '@/next/components/smt/smt-badges';
import { readSmtQuoteView } from '@/next/components/smt/smt-envelope';
import { readSmtAddons } from '@/next/components/smt/smt-addons';
import { readSmtAnalysis } from '@/next/components/smt/smt-analysis';
import { readSmtAssembly } from '@/next/components/smt/smt-assembly';
import { readSmtHandSolder } from '@/next/components/smt/smt-handsolder';
import { readSmtNc } from '@/next/components/smt/smt-nc';
import { readSmtOrderGroups, type SmtOrderItemKey } from '@/next/components/smt/smt-order-items';
import {
  readSmtBomPriceImports,
  readSmtPartsBom,
  readSmtPartsCard,
  type SmtPartsBomLine,
} from '@/next/components/smt/smt-parts';
import { readSmtPcb } from '@/next/components/smt/smt-pcb';
import { readSmtPcba } from '@/next/components/smt/smt-pcba';
import { useSmtReviewDraft } from '@/next/components/smt/smt-review-draft';
import { readSmtStencil } from '@/next/components/smt/smt-stencil';
import { smtLogiArrivedAt } from '@/next/components/smt/smt-logistics-board';
import { smtPoDue } from '@/next/components/smt/smt-po-board';
import { smtDeleteConfirmMessage, smtDeleteOutcome } from '@/next/components/smt/smt-delete';
import { smtAmount, smtBytes, smtDateTime, smtEstimate, smtPullReplayNote } from '@/next/components/smt/smt-format';
import type { SmtFulfillmentSource } from '@/next/components/smt/smt-fulfillment';
import type { SmtWorkSource } from '@/next/components/smt/smt-production';
import { readSmtRequest } from '@/next/components/smt/smt-request';
import {
  downloadAdminSmtFile,
  fetchSmtStaffViewUrl,
  findSmtQuoteRowId,
  useAdminSmtEqsOfOrder,
  useAdminSmtLogiDetail,
  useAdminSmtPoDetail,
  useAdminSmtQuote,
  useDeleteSmtOrders,
  usePullSmtQuote,
} from '@/next/components/smt/useAdminSmt';
import { useAdminSmtClaimsOfOrder } from '@/next/components/smt/useAdminSmtClaims';

// SMT 견적 상세 — docs/SMARTSMT_INTEGRATION.md §4.6 · §12.16. 받은 견적서 한 건을 smteyes Order 화면과 같은 짜임으로 보인다:
// 머리(주문 번호 · 상태 · 단추 [PCBA Details][예상 견적][검토서][고객 화면 ▾ — 고객이 보는 smteyes 화면을 보기 전용으로, §27.5]) → 「고객 요청」(§17) → 왼쪽 「주요 내용」(예상 견적과 같은 네 묶음 —
// 묶음마다 진행 줄(Case · 입고 · 조립 · 배송, §18)과 항목 줄([상세보기]는 팝업, §16)) + 오른쪽 견적 확정 패널 · 분석 결과 패널(스크롤을 따라온다) → 견적 확정 표 → 고객 확인 요청 · 클레임 · A/S(주문된 의뢰) →
// 동봉 파일 · 견적 이력 → 접힌 구획: 통합 합계 블록 · 경고. 주소에 ?debug=1 을 붙이면 점검용 구획(요율 · 제어값 · 원문)이 더 보인다.
// 견적 확정(§9 · §12.21) — 항목별 금액을 고쳐 [임시 저장] · [확정]. 입력 상태 한 벌(useSmtReviewDraft)을 세 곳이 고친다:
// 「견적 확정」 표, 「추가 작업 · 검사」 상세의 체크, 「부품 구매」 상세의 [BOM 단가 가져오기]. 「주요 내용」의 나머지는 받은 견적서를 보기만 한다.
// 견적서(envelope)는 바깥 JSON 이라 칸이 없거나 모양이 달라도 죽지 않게 smt-envelope.ts 가 타입 가드로 읽는다.
// 결제된 의뢰에는 보기가 넷이다: [견적] 위의 화면 그대로 · [발주·EQ](§21) 단계 줄 → 고객 요청 한 줄 → 발주 현황 표 → EQ · 확인 요청 → 발주 자료 ·
// [선적·입고](§22) 단계 줄 → 고객 요청 한 줄 → 입고 현황 표 ·
// [생산·납품](§23) 단계 줄 → 고객 요청 한 줄 → 생산 현황(단계 · 배송) → 작업지시서(자재 검수, §23.6) → 작업 내용 → 배송 정보.
// 견적서의 글자는 글자로만 넣는다(v-html 없음). 이 화면은 관리자 전용 값(labor_charge·user_edits)을 담은
// 원문까지 보인다 — 고객 화면에 재사용하지 않는다.

const route = useRoute();
const router = useRouter();

const quoteRowId = computed<number | null>(() => {
  const raw = route.params.id;
  const id = typeof raw === 'string' ? Number(raw) : Number.NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
});
const detailQuery = useAdminSmtQuote(quoteRowId);
const detail = computed(() => detailQuery.data.value?.data ?? null);
const view = computed(() => (detail.value === null ? null : readSmtQuoteView(detail.value.envelope)));

const notFound = computed(() => {
  const reason = detailQuery.error.value;
  return quoteRowId.value === null || (reason instanceof ApiRequestError && reason.status === 404);
});
const errorMessage = computed(() => {
  const reason = detailQuery.error.value;
  return reason instanceof ApiRequestError && reason.message !== ''
    ? reason.message
    : '견적을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.';
});

// 목록 복귀 — 떠나온 목록(검색·탭·쪽)으로. 우리 목록 경로가 아니면 받지 않는다.
const returnTo = computed(() => safeSmtReturnTo(route.query.returnTo));
const backTo = computed<RouteLocationRaw>(() => returnTo.value ?? { name: NEXT_SMT_ROUTES.quotes });

const quote = computed(() => detail.value?.quote ?? null);
// ── 보기(§21 ~ §23) — 결제된 의뢰는 [견적 | 발주·EQ | 선적·입고 | 생산·납품] 탭으로 나눈다. 뒤의 셋은 의뢰의 것이라 주문한 견적의 화면에만 선다 —
// 이력의 다른 견적을 보다가 누르면 주문한 견적으로 옮겨 간다(판매가가 그 견적의 것이다).
const paidQuoteRowId = computed(() => {
  const shop = detail.value?.shopOrder ?? null;
  return shop?.state === 'ordered' && shop.isPaid ? (shop.quoteRowId ?? quoteRowId.value) : null;
});
const openView = computed<SmtQuoteView>(() =>
  paidQuoteRowId.value !== null && paidQuoteRowId.value === quoteRowId.value ? smtQuoteViewOf(route.query) : 'quote',
);
/** 견적을 보는 자리가 아니다 — 결제 뒤의 일(발주 · 입고 · 생산)을 하는 탭. 견적의 상태와 견적을 고치는 단추를 숨긴다. */
const workView = computed(() => openView.value !== 'quote');
const poView = computed(() => openView.value === 'po');
const logiView = computed(() => openView.value === 'logistics');
const productionView = computed(() => openView.value === 'production');
const paidOrderRowId = computed(() => (paidQuoteRowId.value === null ? null : (detail.value?.order.id ?? null)));
const poQuery = useAdminSmtPoDetail(paidOrderRowId);
const poDetail = computed(() => poQuery.data.value ?? null);
const logiQuery = useAdminSmtLogiDetail(paidOrderRowId);
const logiDetail = computed(() => logiQuery.data.value ?? null);
const viewTabs = computed<QueueTab<SmtQuoteView>[]>(() => {
  const po = poDetail.value?.item ?? null;
  const logi = logiDetail.value;
  // 할 일이 있는 줄 수 — 없거나 배송을 마쳤으면 숫자를 두지 않는다.
  const poMine = po === null || po.bucket === 'closed' ? 0 : po.rows.filter((row) => smtPoRowTurn(row) === 'admin').length;
  const logiMine = logi === null || logi.bucket === 'closed' ? 0 : logi.rows.filter((row) => smtLogiRowTurn(row) === 'admin').length;
  // 생산 · 납품은 의뢰 하나의 일이다 — 자재를 검수할 차례이거나 보낼 수 있으면 1(목록의 자재 검수 · 배송 준비).
  const make = detail.value?.assembly ?? null;
  const makeMine = make !== null && (make.canShip || (make.next !== null && make.stage === 'none' && make.materialsReady));
  return [
    { key: 'quote', label: '견적' },
    { key: 'po', label: '발주·EQ', count: poMine === 0 ? null : poMine, attention: true },
    { key: 'logistics', label: '선적·입고', count: logiMine === 0 ? null : logiMine, attention: true },
    { key: 'production', label: '생산·납품', count: makeMine ? 1 : null, attention: true },
  ];
});
const viewTab = computed<SmtQuoteView>({
  get: () => openView.value,
  set: (view) => {
    void showView(view);
  },
});
/** 탭은 주소에 남긴다 — Case 로 건너갔다 돌아와도 보던 탭이고, 왼쪽 메뉴도 주소를 보고 켜진다. */
async function showView(view: SmtQuoteView, section?: SmtQuoteSection): Promise<void> {
  const target = view === 'quote' ? quoteRowId.value : paidQuoteRowId.value;
  if (target === null) return;
  const to = smtQuoteTo(target, returnTo.value, { view, debug: showDebug.value, ...(section === undefined ? {} : { section }) });
  await (target === quoteRowId.value ? router.replace(to) : router.push(to));
}
/** 이 화면의 다른 견적으로 — 단계 화면에서 들어온 주소라도 견적을 보던 자리다. */
const siblingOptions = computed(() => ({ debug: showDebug.value, ...(paidQuoteRowId.value === null ? {} : { view: 'quote' as const }) }));
const currency = computed(() => quote.value?.currency ?? view.value?.currency ?? null);
const blockedBadge = computed(() => (quote.value === null ? null : smtBlockedBadge(quote.value.blockedBy)));
// 견적 단계(견적서 맨 위 send_stage — 버전 "13"~, §12.22): 고객이 요청한 견적인가, CPL 없는 주문을 SmartSMT 가 자동으로 넘긴 것(담당자 확인용)인가.
// 가져온(pull) 견적서와 옛 견적서에는 칸이 없다.
const sendStage = computed(() => (detail.value === null ? null : smtSendStageBadge(detail.value.envelope.send_stage)));
const sendStageTitle = computed(() =>
  detail.value?.envelope.send_stage === 'REVIEWING'
    ? 'CPL 이 없는 주문을 SmartSMT 가 자동으로 넘긴 견적서입니다 — 고객이 견적을 요청하기 전이고 금액이 확정되지 않았습니다'
    : '고객이 smteyes 에서 견적 요청을 누른 견적서입니다',
);
// 주요 내용 — smteyes Order 화면의 카드(docs/SMARTSMT_INTEGRATION.md §12.1)를 예상 견적과 같은 네 묶음(PCB · PARTS · 메탈마스크 · PCBA)으로 보인다(§16).
// 자세한 것은 묶음의 팝업이 보인다. 열린 항목은 여기서 쥔다 — 다른 자리로 옮겨 가거나 다른 견적으로 가면 닫는다.
const openItem = ref<SmtOrderItemKey | null>(null);
const pcb = computed(() => (shownEnvelope.value === null ? null : readSmtPcb(shownEnvelope.value)));
const nc = computed(() => (shownEnvelope.value === null ? null : readSmtNc(shownEnvelope.value)));
const partsCard = computed(() => (shownEnvelope.value === null ? null : readSmtPartsCard(shownEnvelope.value)));
// 부품 블록이 가리키는 우리 BOM 견적(§12.17) — 가격 없는 줄에 BOM 쪽의 검토 상태 · 후보 수를 붙인다.
const partsBom = computed(() => (detail.value === null ? null : readSmtPartsBom(detail.value.envelope, detail.value.partsBom)));
// 「부품 품목 확인」(§12.18) — 그 BOM 견적을 관리자 BOM 상세와 같은 표 · 후보 서랍으로 본다. 열 때만 마운트한다(BOM 견적 전체를 읽는다).
// 부품 구매 상세의 [품목 확인 열기]는 팝업을 닫고 구획을 펴 그리로 옮기고, [후보·근거]는 팝업을 둔 채 그 행의 후보 서랍을 위에 띄운다.
const partsReviewOpen = ref(false);
const partsReviewFocus = ref<string | null>(null);
const partsReviewEl = ref<HTMLElement | null>(null);
const partsReviewBomId = computed(() => partsBom.value?.link?.bomId ?? null);
async function openPartsReview(line: SmtPartsBomLine | null): Promise<void> {
  partsReviewFocus.value = line?.bom?.itemId ?? null;
  partsReviewOpen.value = true;
  if (line !== null) return;
  await showPartsReview();
}
async function showPartsReview(): Promise<void> {
  openItem.value = null;
  await nextTick();
  partsReviewEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// 후보 서랍을 띄우려 했는데 BOM 견적을 읽지 못했다 — 오류와 [다시 시도]가 있는 구획으로 옮긴다.
function onPartsReviewFailed(): void {
  partsReviewFocus.value = null;
  void showPartsReview();
}
// 다른 견적으로 옮겨 가면(이력) 닫는다.
watch(quoteRowId, () => {
  openItem.value = null;
  partsReviewOpen.value = false;
  partsReviewFocus.value = null;
  sheetOpen.value = false;
});
const assembly = computed(() => (shownEnvelope.value === null ? null : readSmtAssembly(shownEnvelope.value)));
const stencil = computed(() => (shownEnvelope.value === null ? null : readSmtStencil(shownEnvelope.value)));
const handSolder = computed(() => (shownEnvelope.value === null ? null : readSmtHandSolder(shownEnvelope.value)));
// ── 견적 확정 — 담당자가 고치는 항목 금액 한 벌(§9 · §12.21). 표 · 추가 작업 상세 · BOM 단가 가져오기가 같은 값을 고친다. ──
const draft = useSmtReviewDraft({
  quoteRowId: () => quoteRowId.value,
  envelope: () => detail.value?.envelope ?? null,
  review: () => detail.value?.review ?? null,
  // 고객이 주문한 견적은 확정을 잠근다(§13) — 서버도 409 로 막는다.
  locked: () => detail.value?.shopOrder?.locked === true,
  // PCB · 부품 블록은 그 트랙의 확정가다(§13.8).
  trackPrices: () => detail.value?.trackPrices ?? [],
  // PCB 진행 건에서 고친 사양 — 반영 금액으로 볼 때 고친 값으로 보인다(§27.3).
  pcbSpecEdits: () => detail.value?.pcbSpecEdits ?? [],
  // 새 견적과 달라진 진행 건 · 부품 진행 건의 구매 값 — 확정을 막는 까닭과 고객에게 갈 부품 줄(§29.5).
  parts: () => detail.value?.parts ?? [],
  partsCase: () => detail.value?.partsCase ?? null,
});
// ── 보기 기준(§9.7) — [반영 금액](기본): 카드 · 창 · 머리가 견적 확정 표의 지금 값(고친 금액 · 트랙의 확정가)으로 그린다.
// [SmartSMT 원본]: SmartSMT 가 보낸 값 · 상태 그대로(고치지 못한다). 견적 확정 표 · 패널은 두 기준을 늘 나란히 보인다.
type SmtViewMode = 'applied' | 'source';
const viewMode = ref<SmtViewMode>('applied');
/** 결제 뒤의 탭의 금액은 늘 반영 금액이다 — 보기 기준은 「견적」 탭의 것이다. */
const sourceView = computed(() => viewMode.value === 'source' && !workView.value);
const shownEnvelope = computed<Readonly<Record<string, unknown>> | null>(() =>
  detail.value === null ? null : sourceView.value ? detail.value.envelope : draft.appliedEnvelope,
);
/** 머리의 확정 배지 — 반영 금액으로 볼 때 SmartSMT 의 견적 상태 · 합계 막힘 대신 보인다. */
const reviewBadge = computed<{ label: string; variant: 'secondary' | 'success' | 'warning' } | null>(() => {
  if (draft.allRows.length === 0) return null;
  if (draft.dirty) return { label: '저장하지 않은 변경', variant: 'warning' };
  const saved = draft.review;
  if (saved?.status === 'confirmed') return { label: `담당자 확정 ${smtAmount(saved.totals.total, currency.value)}`, variant: 'success' };
  if (saved !== null) return { label: '임시 저장', variant: 'warning' };
  return { label: '담당자 확정 전', variant: 'secondary' };
});
// 영카트 주문 상태(§13) — 장바구니 · 주문됨(입금 대기 / 결제 완료) · 주문 취소. 담지 않았으면 배지가 없다.
const shopOrder = computed(() => detail.value?.shopOrder ?? null);
const shopBadge = computed(() => smtShopOrderBadge(shopOrder.value));
// 「주요 내용」의 진행 줄(§13.6 · §13.7 · §18) — 시킨 파트가 있거나 이미 만든 파트가 있을 때(주문이 취소된 뒤에도 만든 Case 로 가는 길은 남긴다).
// 조립 단계는 파트를 읽지 못했어도 보인다(조립만 시킨 의뢰 · 파트 읽기 실패).
// 파트는 견적서를 받을 때 만든다(§13.8) — 주문 전에도 시킨 공정이 있으면 보인다.
const progress = computed<SmtFulfillmentSource | null>(() => {
  const found = detail.value;
  if (found === null) return null;
  const { order, parts, assembly: track } = found;
  if (track === null && !parts.some((part) => part.requested || part.refId !== null)) return null;
  return {
    orderRowId: order.id,
    parts,
    assembly: track,
    customerLabel: order.ownerName ?? order.ownerMbId ?? '',
    projectName: `SMT 의뢰 ${order.orderId}`,
    workOrderTo:
      paidQuoteRowId.value === null || productionView.value ? null : smtQuoteTo(paidQuoteRowId.value, returnTo.value, { view: 'production', debug: showDebug.value }),
  };
});
// 고객 확인 요청(§13.9) — 고객이 회신하는 자리가 주문내역이라 주문된(또는 주문했다 취소된) 의뢰에만 보인다.
const showEq = computed(() => {
  const state = shopOrder.value?.state;
  return state === 'ordered' || state === 'canceled';
});
// 확인 요청과 클레임은 화면 아래쪽에 있다(§17) — 할 일이 남은 건수를 머리에 띄우고, 누르면 그 자리로 내려간다.
// 조회는 두 카드와 같은 키라 한 번만 나간다.
const followRowId = computed(() => (showEq.value ? (detail.value?.order.id ?? null) : null));
const eqsQuery = useAdminSmtEqsOfOrder(followRowId);
const claimsQuery = useAdminSmtClaimsOfOrder(followRowId);
const eqBadge = computed(() => {
  const eqs = followRowId.value === null ? [] : (eqsQuery.data.value?.data.eqs ?? []);
  const waiting = eqs.filter((eq) => eq.status === 'requested').length;
  const answered = eqs.filter((eq) => eq.status === 'answered').length;
  if (waiting + answered === 0) return null;
  return {
    label: `확인 요청 ${String(waiting + answered)}건${answered > 0 ? ' · 회신 옴' : ''}`,
    title: `회신 대기 ${String(waiting)}건 · 회신 옴 ${String(answered)}건 — 누르면 「고객 확인 요청」으로 내려갑니다`,
  };
});
const claimBadge = computed(() => {
  const claims = followRowId.value === null ? [] : (claimsQuery.data.value?.claims ?? []);
  const pending = claims.filter(isSmtClaimPending).length;
  return pending === 0
    ? null
    : { label: `클레임 ${String(pending)}건 처리 중`, title: '누르면 「클레임 · A/S」로 내려갑니다' };
});
const eqEl = ref<HTMLElement | null>(null);
const claimEl = ref<HTMLElement | null>(null);
function showSection(section: SmtQuoteSection, behavior: ScrollBehavior = 'smooth'): void {
  // 카드가 없는 탭이면 있는 탭으로 바꾼다 — 클레임은 「견적」, 확인 요청은 「발주·EQ」. 주소의 # 이 그 자리로 옮긴다(아래 watch).
  if (section === 'claims' ? workView.value : logiView.value || productionView.value) {
    void showView(section === 'claims' ? 'quote' : 'po', section);
    return;
  }
  (section === 'eq' ? eqEl.value : claimEl.value)?.scrollIntoView({ behavior, block: 'start' });
}
// 목록 · 메일의 링크(#eq · #claims)로 들어오면 그 자리에서 연다 — 두 카드가 다 그려져야 자리가 정해진다. 한 번만 옮긴다.
const landedOn = ref('');
watch(
  () => {
    const section = smtQuoteSectionOf(route.hash);
    const ready = !eqsQuery.isPending.value && !claimsQuery.isPending.value && (!poView.value || !poQuery.isPending.value);
    return section === null || followRowId.value === null || !ready ? null : { section, at: `${String(followRowId.value)}${viewTab.value}${route.hash}` };
  },
  async (target) => {
    if (target === null || landedOn.value === target.at) return;
    landedOn.value = target.at;
    await nextTick();
    showSection(target.section, 'auto');
  },
  { immediate: true },
);
const shopTitle = computed(() => {
  const shop = shopOrder.value;
  if (shop === null) return '';
  const parts = [shop.odId === null ? '' : `주문 번호 ${shop.odId}`];
  // 같은 의뢰의 다른 견적으로 주문했을 때 — 이 견적은 주문 금액이 아니다.
  if (shop.quoteRowId !== null && shop.quoteRowId !== quoteRowId.value) parts.push('이 의뢰의 다른 견적으로 주문했습니다');
  return parts.filter((part) => part !== '').join(' · ');
});
// 추가 작업 · 검사 — 담당자가 넣은 줄 금액을 겹쳐 읽는다(체크를 켜고 끈 것이 줄과 팝업에 바로 보인다).
const addons = computed(() =>
  detail.value === null ? null : readSmtAddons(detail.value.envelope, sourceView.value ? {} : draft.edits.lineAmounts),
);
// 「견적 확정」 표 — 머리(상태 · 확정 합계)만 보이고 [상세보기]로 편다. 패널의 [견적서 표] · 부품 구매 상세의 [부품 줄 열기]가 펴고 그리로 옮긴다.
const sheetOpen = ref(false);
const sheetEl = ref<HTMLElement | null>(null);
const openPartsSignal = ref(0);
async function openSheet(): Promise<void> {
  sheetOpen.value = true;
  await nextTick();
  sheetEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// BOM 견적의 지금 단가 · 수량이 견적서 부품 줄과 다른 줄 — [BOM 단가 가져오기]가 확정의 부품 줄에 넣는다(12.18 의 3단계).
const bomImports = computed(() => (detail.value === null ? [] : readSmtBomPriceImports(detail.value.envelope, detail.value.partsBom)));
const partsImport = computed(() => {
  // 부품 금액을 스마트 BOM Case 의 확정 합계로 받는 의뢰(§13.8)에는 부품 줄을 여기서 고치지 않는다.
  if (draft.partRows.length === 0 || draft.isTrackedBlock('PARTS')) return null;
  const list = bomImports.value;
  return {
    linked: detail.value?.partsBom?.state === 'linked',
    total: list.length,
    priced: list.filter((entry) => entry.kind === 'priced').length,
    changed: list.filter((entry) => entry.kind === 'changed').length,
    pending: list.filter((entry) => !draft.hasPartPatch(entry)).length,
  };
});
// 팝업은 그대로 둔다 — 가져온 줄 수와 바뀐 확정 합계가 팝업에 바로 보인다. 줄별 값은 [부품 줄 열기]로 본다.
function importBomPrices(): void {
  draft.patchParts(bomImports.value);
}
async function openPartLines(): Promise<void> {
  openItem.value = null;
  await nextTick();
  openPartsSignal.value += 1;
}
const arrivedAt = computed(() => (logiDetail.value === null ? null : smtLogiArrivedAt(logiDetail.value)));
// 「생산·납품」 탭의 작업 내용 — 받은 견적서에서 현장이 찾는 것만(수량 · 조립 조건 · 실장 점수 · 수삽 · 추가 작업).
const work = computed<SmtWorkSource | null>(() =>
  !productionView.value || detail.value === null
    ? null
    : { request: readSmtRequest(detail.value.envelope, detail.value.quote.quantity), assembly: assembly.value, handSolder: handSolder.value, addons: addons.value },
);
// 분석 결과 — smteyes 오른쪽 패널(주문 정보 · 확인 필요 · 합계). 화면 오른쪽에 붙어 스크롤을 따라온다.
// 반영 금액으로 보면 금액을 넣은 SMT 줄은 "금액 없는 줄" 경고에서 빠진다(입력하는 대로).
const analysis = computed(() => (shownEnvelope.value === null ? null : readSmtAnalysis(shownEnvelope.value)));
// 「발주·EQ」 탭의 판매가 — 「주요 내용」의 묶음 합계와 같은 계산(공급가).
const poSales = computed(() =>
  poView.value
    ? readSmtOrderGroups({
        pcb: pcb.value,
        parts: partsCard.value,
        bom: partsBom.value,
        nc: null,
        stencil: stencil.value,
        assembly: assembly.value,
        handSolder: handSolder.value,
        addons: addons.value,
        currency: currency.value,
        progressGroups: [],
      })
    : [],
);
/** Case 가 없는 메탈마스크 줄에 적을 제작 사양 — 'TOP/BOTTOM 2개'. */
const stencilNote = computed(() => {
  const spec = [stencil.value?.sidesText ?? null, stencil.value?.sets == null ? null : `${String(stencil.value.sets)}개`].filter((text) => text !== null).join(' ');
  return spec === '' ? '' : `제작 사양 ${spec}`;
});
/** 희망 납기 옆에 붙이는 남은 날 — 결제 뒤의 탭의 고객 요청 한 줄. */
const poDueNote = computed(() => {
  const item = poDetail.value?.item ?? logiDetail.value;
  const due = item === null ? null : smtPoDue(item);
  return due === null ? '' : `(${due.label})`;
});
// PCBA Details — smteyes [PCBA Details] 창.
const pcba = computed(() => (shownEnvelope.value === null ? null : readSmtPcba(shownEnvelope.value)));

// 창 — smteyes 의 진입점과 같은 세 단추. 열 때만 마운트한다(인쇄 규칙의 수명 = 창의 수명).
type SmtDialog = 'pcba' | 'estimate' | 'report';
const dialog = ref<SmtDialog | null>(null);

// 접힌 구획 — 통합 합계 블록 · 경고(확인할 때만 편다).
const blocksOpen = ref(false);
const warningsOpen = ref(false);
const warningCount = computed(() => (view.value?.warnings ?? []).reduce((sum, group) => sum + group.items.length, 0));

// ── 다시 가져오기 — 이 주문 번호로 SmartSMT 에서 다시 당겨 온다. 새 견적이면 그 견적으로 옮겨 간다. ─────────
interface PullNotice {
  duplicate: boolean;
  quoteId: string;
  /** 동봉 파일을 되받을 환경에서 채운 결과 한 줄(로컬 개발기에서만, §13.17). */
  fileNote: string | null;
}
const { pull, isPending: pullPending } = usePullSmtQuote();
const pullNotice = ref<PullNotice | null>(null);
const pullError = ref('');
const fileError = ref('');

// 다른 견적으로 옮겨 가면 앞 견적에서 띄운 알림은 지운다.
watch(quoteRowId, () => {
  pullNotice.value = null;
  pullError.value = '';
  fileError.value = '';
  deleteError.value = '';
  customerViewError.value = '';
  dialog.value = null;
});

async function repull(): Promise<void> {
  const orderId = detail.value?.order.orderId;
  if (orderId === undefined || pullPending.value) return;
  pullNotice.value = null;
  pullError.value = '';
  try {
    const data = await pull(orderId);
    if (data === null) return;
    const rowId = data.duplicate ? null : await findSmtQuoteRowId(data.orderId, data.quoteId).catch(() => null);
    if (rowId !== null && rowId !== quoteRowId.value) await router.push(smtQuoteTo(rowId, returnTo.value, siblingOptions.value));
    pullNotice.value = { duplicate: data.duplicate, quoteId: data.quoteId, fileNote: smtPullReplayNote(data.replay) };
  } catch (e) {
    pullError.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '견적서를 가져오지 못했습니다.';
  }
}

// ── 고객 화면(§27.5) — 고객이 본 smteyes 화면을 새 창에 보기 전용으로 연다. 저장 · 견적 요청 · 주문 요청은 SmartSMT 가 막는다. ──────────
const customerViewError = ref('');
async function openCustomerView(view: SmartsmtView): Promise<void> {
  const orderRowId = detail.value?.order.id;
  if (orderRowId === undefined) return;
  customerViewError.value = '';
  // 창은 누른 그 순간에 열어야 브라우저가 막지 않는다 — 빈 창을 먼저 열고, 서버가 만든 주소(2분 안에 한 번만 쓸 수 있다)가 오면 그리로 옮긴다.
  const tab = window.open('', '_blank');
  if (tab === null) {
    customerViewError.value = '새 창이 막혔습니다 — 브라우저에서 이 사이트의 팝업을 허용해 주세요.';
    return;
  }
  tab.opener = null;
  tab.document.title = '고객 화면을 여는 중…';
  try {
    tab.location.replace(await fetchSmtStaffViewUrl(orderRowId, view));
  } catch (e) {
    tab.close();
    customerViewError.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '고객 화면을 열지 못했습니다.';
  }
}

// ── 주문 삭제 — 이 견적이 속한 주문을 통째로 지우고 목록으로 돌아간다(하드 삭제, docs/SMARTSMT_INTEGRATION.md §11) ──
// 확정한 주문도 막지 않는다 — 확인창이 고객 견적관리에서도 사라진다고 알린다. 삭제 금지 주문은 버튼을 잠근다.
const del = useDeleteSmtOrders();
const deleteError = ref('');
const orderProtected = computed(() => detail.value !== null && isSmartsmtProtectedOrder(detail.value.order.orderId));
// 고객이 주문한 의뢰는 지울 수 없다(§13) — 주문을 취소하면 지울 수 있다.
const orderOrdered = computed(() => detail.value?.shopOrder?.state === 'ordered');
const orderLocked = computed(() => orderProtected.value || orderOrdered.value);
const deleteTitle = computed(() =>
  orderProtected.value
    ? '삭제할 수 없는 주문입니다 — 왕복 시험 의뢰'
    : orderOrdered.value
      ? '고객이 주문한 의뢰입니다 — 주문을 취소한 뒤 지울 수 있습니다'
      : '이 주문을 견적 · 확정 · 동봉 파일까지 통째로 지웁니다',
);

async function deleteOrder(): Promise<void> {
  const d = detail.value;
  if (d === null || orderLocked.value || del.isPending.value) return;
  const confirmedOrder = d.history.some((entry) => entry.reviewStatus === 'confirmed');
  const ok = await confirmDialog({
    title: '주문 삭제',
    message: smtDeleteConfirmMessage([{ orderId: d.order.orderId, confirmed: confirmedOrder }]),
    confirmLabel: '영구 삭제',
    tone: 'danger',
  });
  if (!ok) return;
  deleteError.value = '';
  try {
    const { data } = await del.mutateAsync([d.order.id]);
    // 건너뛰어졌으면(이미 없음 · 삭제 금지) 이 화면에 남아 이유를 알린다 — 지워졌을 때만 목록으로 돌아간다.
    if (data.deletedCount > 0) await router.push(backTo.value);
    else deleteError.value = smtDeleteOutcome(data).text;
  } catch (e) {
    deleteError.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '주문을 삭제하지 못했습니다.';
  }
}

// ── 동봉 파일 · 이력 ──────────────────────────────────────────────────────────────────────
async function download(file: AdminSmtQuoteFileType): Promise<void> {
  if (file.fileId === null) return;
  fileError.value = '';
  try {
    await downloadAdminSmtFile(file.fileId, file.name ?? `${file.part}.bin`);
  } catch (e) {
    fileError.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '파일을 내려받지 못했습니다.';
  }
}

function openQuote(id: number): void {
  if (id === quoteRowId.value) return;
  void router.push(smtQuoteTo(id, returnTo.value, siblingOptions.value));
}

// ── 요율 · 제어값 / 원문 — 평소에는 숨긴다(§17). SmartSMT 와 값이 다를 때 원인을 찾는 자리라, 주소에 ?debug=1 을 붙이면 접힌 채로 보인다. ──
const showDebug = computed(() => isSmtDebugQuery(route.query.debug));
const ratesOpen = ref(false);
const rawOpen = ref(false);
const settingTables = computed(() => [
  { key: 'controls', title: '제어값 (controls)', entries: view.value?.controls ?? [] },
  { key: 'rates', title: '요율 (rates)', entries: view.value?.rates ?? [] },
]);
const rawJson = computed(() => (detail.value === null ? '' : JSON.stringify(detail.value.envelope, null, 2)));
const copied = ref(false);
async function copyRaw(): Promise<void> {
  try {
    await navigator.clipboard.writeText(rawJson.value);
    copied.value = true;
    window.setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    // 클립보드 권한이 없는 환경 — 원문은 화면에서 직접 고를 수 있다.
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- 머리 — 복귀 링크 · 주문 번호 + 견적 번호 · 상태 · 출처 · 최신 여부 · 다시 가져오기 -->
    <header class="flex flex-col gap-2">
      <RouterLink :to="backTo" class="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-sm">
        <ArrowLeftIcon class="size-4" />
        {{ smtReturnLabel(returnTo) }}
      </RouterLink>
      <div class="flex flex-wrap items-center gap-2">
        <!-- 결제 뒤에는 의뢰 이름으로 찾는다 — 이름을 앞에, 번호를 뒤에. -->
        <h1 v-if="workView" class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xl font-semibold tracking-tight" data-testid="smt-po-title">
          <span class="min-w-0 break-words">{{ poDetail?.item.title ?? detail?.order.orderId }}</span>
          <span class="text-muted-foreground font-mono text-sm font-medium">{{ detail?.order.orderId }}</span>
        </h1>
        <h1 v-else class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xl font-semibold tracking-tight">
          <span class="font-mono">{{ detail?.order.orderId ?? '견적' }}</span>
          <span v-if="quote !== null" class="text-muted-foreground font-mono text-sm font-medium">{{ quote.quoteId }}</span>
        </h1>
        <template v-if="quote !== null">
          <!-- 견적의 상태 · 출처는 「견적」 탭에서만 — 결제 뒤의 탭에서는 주문과 남은 할 일만 말한다. -->
          <template v-if="workView" />
          <template v-else-if="viewMode === 'applied' && reviewBadge !== null">
            <Badge :variant="reviewBadge.variant" data-testid="smt-review-badge">{{ reviewBadge.label }}</Badge>
            <Badge v-if="draft.emptyItems.length > 0" variant="warning" :title="draft.emptyItems.join(', ')" data-testid="smt-empty-badge">
              미정 {{ draft.emptyItems.length }}건
            </Badge>
          </template>
          <template v-else>
            <Badge :variant="smtQuoteStatusBadge(quote.quoteStatus).variant">{{ smtQuoteStatusBadge(quote.quoteStatus).label }}</Badge>
            <Badge v-if="blockedBadge !== null" :variant="blockedBadge.variant">{{ blockedBadge.label }}</Badge>
          </template>
          <Badge v-if="sendStage !== null && !workView" :variant="sendStage.variant" :title="sendStageTitle" data-testid="smt-send-stage">{{ sendStage.label }}</Badge>
          <Badge v-if="!workView" :variant="smtSourceBadge(quote.source).variant">{{ smtSourceBadge(quote.source).label }}</Badge>
          <Badge v-if="!quote.isLatest" variant="warning" title="같은 주문에 더 나중에 받은 견적이 있습니다">최신 견적 아님</Badge>
          <!-- 영카트 주문 상태(§13) — 주문 · 결제 큐로 간다. -->
          <RouterLink v-if="shopBadge !== null" :to="{ name: NEXT_SMT_ROUTES.orders }" :title="shopTitle" data-testid="smt-shop-order">
            <Badge :variant="shopBadge.variant">{{ shopBadge.label }}</Badge>
          </RouterLink>
          <!-- 고객이 SmartSMT 화면에서 이 확정을 보고 주문을 요청했다(§14.3) — 확정을 다시 하면 사라진다. 결제는 견적관리에서 따로 한다. -->
          <Badge
            v-if="quote.orderRequestedAt && !workView"
            variant="info"
            :title="`고객이 확정 견적을 확인하고 주문을 요청했습니다 — ${smtDateTime(quote.orderRequestedAt)}`"
            data-testid="smt-order-requested"
          >
            고객 주문 요청
          </Badge>
          <!-- 아래쪽 카드의 할 일(§17) — 누르면 그 자리로 내려간다. -->
          <Badge v-if="eqBadge !== null" as="button" type="button" variant="warning" :title="eqBadge.title" data-testid="smt-head-eq" @click="showSection('eq')">
            {{ eqBadge.label }}
          </Badge>
          <Badge v-if="claimBadge !== null" as="button" type="button" variant="danger" :title="claimBadge.title" data-testid="smt-head-claims" @click="showSection('claims')">
            {{ claimBadge.label }}
          </Badge>
        </template>
        <div v-if="detail !== null" class="ml-auto flex items-center gap-2">
          <!-- 보기 기준(§9.7) — 카드 · 창 · 머리 배지가 따른다. 견적 확정을 시작하지 않은 견적은 두 기준이 같다. -->
          <ButtonGroup v-if="draft.allRows.length > 0 && !workView" aria-label="금액 보기 기준" data-testid="smt-view-mode">
            <Button
              type="button"
              size="sm"
              :variant="viewMode === 'applied' ? 'secondary' : 'outline'"
              :aria-pressed="viewMode === 'applied'"
              title="견적 확정 표의 지금 값 — 담당자가 고친 금액 · PCB · BOM 확정가"
              data-testid="smt-view-applied"
              @click="viewMode = 'applied'"
            >
              반영 금액
            </Button>
            <Button
              type="button"
              size="sm"
              :variant="viewMode === 'source' ? 'secondary' : 'outline'"
              :aria-pressed="viewMode === 'source'"
              title="SmartSMT 가 보낸 견적서 그대로"
              data-testid="smt-view-source"
              @click="viewMode = 'source'"
            >
              SmartSMT 원본
            </Button>
          </ButtonGroup>
          <!-- smteyes Order 화면의 진입점과 같은 세 단추 — 모두 창으로 연다. -->
          <Button
            v-if="pcba !== null"
            variant="outline"
            size="sm"
            title="제작 형태 · 수량 · 핀 수와 항목별 금액(PCBA 표)"
            data-testid="smt-pcba-open"
            @click="dialog = 'pcba'"
          >
            <ListChecksIcon />
            PCBA Details
          </Button>
          <Button
            variant="outline"
            size="sm"
            title="통합 견적서와 별첨(PCB · BOM · 메탈마스크 · SMT 견적서)을 보고 인쇄합니다"
            data-testid="smt-estimate-open"
            @click="dialog = 'estimate'"
          >
            <ReceiptTextIcon />
            예상 견적
          </Button>
          <Button
            variant="outline"
            size="sm"
            title="받은 견적서로 만든 관리자 검토서(A4)를 미리 보고 인쇄합니다"
            data-testid="smt-report-open"
            @click="dialog = 'report'"
          >
            <FileTextIcon />
            검토서
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button
                variant="outline"
                size="sm"
                :disabled="detail.order.ownerMbId === null"
                :title="detail.order.ownerMbId === null ? '의뢰한 회원을 알 수 없어 열 수 없습니다' : '고객이 보는 smteyes 화면을 보기 전용으로 엽니다'"
                data-testid="smt-customer-view"
              >
                <EyeIcon />
                고객 화면
                <ChevronDownIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" class="w-56">
              <DropdownMenuLabel>
                <span class="text-muted-foreground text-xs font-normal">고객이 마지막으로 보낸 견적을 새 창에 보기 전용으로 엽니다</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                v-for="key in SMARTSMT_VIEWS"
                :key="key"
                :data-testid="`smt-customer-view-${key}`"
                @select="void openCustomerView(key)"
              >
                {{ SMARTSMT_VIEW_LABELS[key] }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <!-- 견적을 고치는 일(다시 가져오기 · 삭제)은 「견적」 탭에만 둔다. -->
          <Button
            v-if="!workView"
            variant="outline"
            size="sm"
            :disabled="pullPending"
            title="SmartSMT 에 지금 있는 내용을 다시 가져옵니다 — 고객이 고치는 중인 것일 수 있습니다(파일은 오지 않습니다)"
            @click="void repull()"
          >
            <Spinner v-if="pullPending" />
            <RefreshCwIcon v-else />
            다시 가져오기
          </Button>
          <Button
            v-if="!workView"
            variant="outline"
            size="sm"
            :disabled="del.isPending.value || orderLocked"
            :title="deleteTitle"
            data-testid="smt-delete-order"
            @click="void deleteOrder()"
          >
            <Spinner v-if="del.isPending.value" />
            <Trash2Icon v-else />
            주문 삭제
          </Button>
        </div>
      </div>
    </header>
    <QueueTabs v-if="paidQuoteRowId !== null" v-model="viewTab" :tabs="viewTabs" data-testid="smt-view-tabs" />

    <template v-if="detail !== null">
      <SmtPcbaDialog v-if="dialog === 'pcba' && pcba !== null" :pcba="pcba" :currency="currency" @close="dialog = null" />
      <SmtEstimateDialog
        v-if="dialog === 'estimate' && shownEnvelope !== null"
        :envelope="shownEnvelope"
        :recipient="detail.recipient"
        :supplier="detail.supplier"
        :owner-name="detail.order.ownerName"
        :review="detail.review"
        @close="dialog = null"
      />
      <SmtReportDialog
        v-if="dialog === 'report' && shownEnvelope !== null"
        :envelope="shownEnvelope"
        :files="detail.files"
        :review="detail.review"
        :supply="detail.supply"
        @close="dialog = null"
      />
    </template>

    <Alert v-if="pullError !== ''" variant="destructive" size="sm" role="alert">
      <TriangleAlertIcon />
      <AlertDescription>{{ pullError }}</AlertDescription>
    </Alert>
    <Alert v-if="customerViewError !== ''" variant="destructive" size="sm" role="alert" data-testid="smt-customer-view-error">
      <TriangleAlertIcon />
      <AlertDescription>{{ customerViewError }}</AlertDescription>
    </Alert>
    <Alert v-if="deleteError !== ''" variant="destructive" size="sm" role="alert">
      <TriangleAlertIcon />
      <AlertDescription>{{ deleteError }}</AlertDescription>
    </Alert>
    <Alert v-if="pullNotice !== null" :variant="pullNotice.duplicate ? 'info' : 'success'" size="sm" role="status">
      <InfoIcon v-if="pullNotice.duplicate" />
      <CircleCheckIcon v-else />
      <AlertDescription>
        {{ pullNotice.duplicate ? '이미 받아 둔 견적입니다' : '견적서를 가져왔습니다' }} — 견적
        <span class="font-mono">{{ pullNotice.quoteId }}</span>
        <span v-if="pullNotice.fileNote !== null" data-testid="smt-pull-file-note"> · {{ pullNotice.fileNote }}</span>
      </AlertDescription>
    </Alert>

    <p v-if="detailQuery.isLoading.value" class="text-muted-foreground flex items-center gap-2 text-sm">
      <Spinner />
      불러오는 중…
    </p>
    <div v-else-if="notFound" class="flex flex-col items-start gap-3">
      <p class="text-muted-foreground text-sm">견적을 찾을 수 없습니다.</p>
      <Button variant="outline" size="sm" as-child>
        <RouterLink :to="backTo">
          <ArrowLeftIcon />
          견적관리로
        </RouterLink>
      </Button>
    </div>
    <Alert v-else-if="detailQuery.isError.value" variant="destructive">
      <TriangleAlertIcon />
      <AlertDescription>
        <div class="flex flex-wrap items-center gap-3">
          <span>{{ errorMessage }}</span>
          <Button variant="outline" size="sm" :disabled="detailQuery.isFetching.value" @click="void detailQuery.refetch()">
            <RotateCwIcon />
            다시 시도
          </Button>
        </div>
      </AlertDescription>
    </Alert>

    <!-- 「발주·EQ」 탭(§21) — 결제된 의뢰의 자재가 어디까지 왔고 무엇을 할 차례인가. -->
    <template v-else-if="detail !== null && poView">
      <p v-if="poQuery.isPending.value" class="text-muted-foreground flex items-center gap-2 text-sm">
        <Spinner />
        발주 현황을 불러오는 중…
      </p>
      <Alert v-else-if="poDetail === null" variant="destructive">
        <TriangleAlertIcon />
        <AlertDescription>
          <div class="flex flex-wrap items-center gap-3">
            <span>발주 현황을 불러오지 못했습니다.</span>
            <Button variant="outline" size="sm" :disabled="poQuery.isFetching.value" @click="void poQuery.refetch()">
              <RotateCwIcon />
              다시 시도
            </Button>
          </div>
        </AlertDescription>
      </Alert>
      <template v-else>
        <SmtPoSteps :item="poDetail.item" :assembly="detail.assembly" />
        <SmtRequestCard :key="detail.order.id" :detail="detail" compact :due-note="poDueNote" />
        <SmtPoTable :detail="poDetail" :sales="poSales" :currency="currency" :stencil-note="stencilNote" :progress="progress" @eq="showSection('eq')" @logistics="void showView('logistics')" @work-order="void showView('production')" />
        <div ref="eqEl" class="scroll-mt-20">
          <SmtEqCard :order-row-id="detail.order.id" :lead="poDetail.eqs.length > 0">
            <template #lead>
              <SmtPoEqList v-if="poDetail.eqs.length > 0" :detail="poDetail" />
            </template>
          </SmtEqCard>
        </div>
        <SmtPoFiles :files="detail.files" :error="fileError" @download="(file) => void download(file)" />
      </template>
    </template>

    <!-- 「생산·납품」 탭(§23) — 만들어 고객에게 보낸다. 단계 줄은 발주 현황이 오면 선다. -->
    <template v-else-if="detail !== null && productionView">
      <SmtPoSteps v-if="poDetail !== null" :item="poDetail.item" :assembly="detail.assembly" />
      <SmtRequestCard :key="detail.order.id" :detail="detail" compact :due-note="poDueNote" />
      <SmtProductionCard
        v-if="progress !== null && detail.assembly !== null"
        :progress="progress"
        :assembly="detail.assembly"
        :work="work"
        :arrived-at="arrivedAt"
        @eq="showSection('eq')"
        @logistics="void showView('logistics')"
      />
      <Alert v-else variant="destructive">
        <TriangleAlertIcon />
        <AlertDescription>
          <div class="flex flex-wrap items-center gap-3">
            <span>생산 현황을 불러오지 못했습니다.</span>
            <Button variant="outline" size="sm" :disabled="detailQuery.isFetching.value" @click="void detailQuery.refetch()">
              <RotateCwIcon />
              다시 시도
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    </template>

    <!-- 「선적·입고」 탭(§22) — 자재가 들어왔는가. -->
    <template v-else-if="detail !== null && logiView">
      <p v-if="logiQuery.isPending.value" class="text-muted-foreground flex items-center gap-2 text-sm">
        <Spinner />
        입고 현황을 불러오는 중…
      </p>
      <Alert v-else-if="logiDetail === null" variant="destructive">
        <TriangleAlertIcon />
        <AlertDescription>
          <div class="flex flex-wrap items-center gap-3">
            <span>입고 현황을 불러오지 못했습니다.</span>
            <Button variant="outline" size="sm" :disabled="logiQuery.isFetching.value" @click="void logiQuery.refetch()">
              <RotateCwIcon />
              다시 시도
            </Button>
          </div>
        </AlertDescription>
      </Alert>
      <template v-else>
        <SmtPoSteps v-if="poDetail !== null" :item="poDetail.item" :assembly="detail.assembly" />
        <SmtRequestCard :key="detail.order.id" :detail="detail" compact :due-note="poDueNote" />
        <SmtLogisticsTable :item="logiDetail" :progress="progress" @po="void showView('po')" @production="void showView('production')" />
      </template>
    </template>

    <template v-else-if="detail !== null && quote !== null && view !== null">
      <NoticeBand v-if="viewMode === 'source'" tone="muted" data-testid="smt-view-source-notice">
        SmartSMT 가 보낸 견적서 그대로입니다 — 담당자가 고친 금액 · PCB · BOM 확정가가 들어 있지 않고, 여기서는 고칠 수 없습니다.
        <Button variant="link" size="xs" @click="viewMode = 'applied'">반영 금액으로 보기</Button>
      </NoticeBand>
      <!-- 고객 요청(§17) — 누가 · 얼마나 · 언제까지 · 무엇을 시켰나. 검토는 여기서 시작한다. -->
      <SmtRequestCard :detail="detail" />

      <!-- 본문 — smteyes Order 화면과 같은 두 칸: 왼쪽 주요 내용, 오른쪽 분석 결과 패널(좁은 화면에서는 패널이 위로). -->
      <div class="grid items-start gap-4 xl:grid-cols-3">
        <div class="order-last flex min-w-0 flex-col gap-3 xl:order-none xl:col-span-2" data-testid="smt-cards">
          <!-- 주요 내용(§16 · §18) — 예상 견적과 같은 네 묶음. 묶음 머리의 진행 줄에서 Case 로 건너가고 자재 입고 · 조립 · 배송을 적는다. 추가 작업 · 검사(체크) · 부품 구매([BOM 단가 가져오기])는 견적 확정의 금액을 고친다. -->
          <SmtOrderItems
            v-model:open="openItem"
            :pcb="pcb"
            :parts="partsCard"
            :bom="partsBom"
            :nc="nc"
            :stencil="stencil"
            :assembly="assembly"
            :hand-solder="handSolder"
            :addons="addons"
            :price-import="partsImport"
            :currency="currency"
            :draft="draft"
            :progress="progress"
            :reset-key="quoteRowId"
            :readonly="viewMode === 'source'"
            :candidate-pending="partsReviewFocus"
            @candidates="(line) => void openPartsReview(line)"
            @review="void openPartsReview(null)"
            @import="importBomPrices()"
            @lines="void openPartLines()"
          />
        </div>
        <!-- 견적 확정 · 분석 결과 — 큰 화면에서는 머리 띠(h-14) 아래에 붙어 따라온다. 화면보다 길면 패널 안에서 스크롤한다.
             견적 확정을 위에 둔다 — 왼쪽에서 고칠 때 합계와 [임시 저장] · [확정]이 늘 보이게.
             카드는 줄어들지 않게 한다(shrink-0) — 높이가 모자라면 카드가 잘리는 대신 패널이 스크롤된다. -->
        <aside class="flex min-w-0 flex-col gap-3 *:shrink-0 xl:sticky xl:top-18 xl:max-h-svh xl:overflow-y-auto xl:pb-18">
          <SmtReviewPanel v-if="draft.allRows.length > 0" :draft="draft" :currency="currency" @sheet="void openSheet()" />
          <SmtAnalysisCard v-if="analysis !== null" :analysis="analysis" :currency="currency" />
        </aside>
      </div>

      <!-- 부품 품목 확인 — 부품 블록이 가리키는 BOM 견적을 BOM 상세와 같은 표 · 후보 서랍으로(§12.18). 부품 구매 상세가 연다. -->
      <div v-if="partsReviewOpen && partsReviewBomId !== null" ref="partsReviewEl" class="scroll-mt-20">
        <SmtPartsReview
          :bom-id="partsReviewBomId"
          :focus-item-id="partsReviewFocus"
          :synced-at="partsBom?.link?.updatedAt ?? null"
          @focused="partsReviewFocus = null"
          @failed="onPartsReviewFailed()"
          @changed="void detailQuery.refetch()"
          @close="partsReviewOpen = false"
        />
      </div>

      <!-- 견적 확정 표 — 통합 견적서와 같은 순서의 표에서 항목별 금액을 고친다(§9). 머리만 보이고 [상세보기]로 편다. -->
      <div v-if="draft.allRows.length > 0" ref="sheetEl" class="scroll-mt-20">
        <SmtQuoteSheet v-model:open="sheetOpen" :draft="draft" :currency="currency" :open-parts-signal="openPartsSignal" />
      </div>

      <!-- 고객 확인 요청(§13.9) — 주문된 의뢰의 고객에게 조립에 대해 묻는다. 부품은 스마트 BOM 의 Case 에서 묻고 여기에도 보인다.
           끝나지 않은 건은 머리의 배지가 알린다(§17). -->
      <div v-if="showEq" ref="eqEl" class="scroll-mt-20">
        <SmtEqCard :order-row-id="detail.order.id" />
      </div>
      <!-- 클레임 · A/S(§13.14) — 배송한 뒤에만 그려진다(카드가 스스로 가른다). 그 전에는 빈 자리가 여백을 차지하지 않게 숨긴다. -->
      <div v-if="showEq" ref="claimEl" class="scroll-mt-20 empty:hidden">
        <SmtClaimCard :order-row-id="detail.order.id" />
      </div>

      <!-- 동봉 파일 — 견적서의 파일 목록과 받은 파일을 맞춘 결과. 가져오기(pull) 견적은 파일이 오지 않는다. -->
      <SectionCard title="동봉 파일" flush>
        <template #meta>{{ detail.files.length }}개</template>
        <template v-if="fileError !== ''" #notice>
          <NoticeBand tone="destructive">{{ fileError }}</NoticeBand>
        </template>
        <Table data-testid="smt-files">
          <TableHeader>
            <TableRow>
              <TableHead>종류</TableHead>
              <TableHead>파일 이름</TableHead>
              <TableHead class="text-right">크기</TableHead>
              <TableHead>대조 결과</TableHead>
              <TableHead class="text-right">내려받기</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="(file, index) in detail.files" :key="`${file.part}-${String(index)}`">
              <TableCell>{{ smartsmtLabel(SMARTSMT_FILE_PART_LABELS, file.part) }}</TableCell>
              <TableCell>
                <span class="block max-w-xs truncate font-mono text-xs" :title="file.name ?? ''">{{ file.name ?? '—' }}</span>
              </TableCell>
              <TableCell class="text-right tabular-nums">{{ smtBytes(file.bytes) }}</TableCell>
              <TableCell>
                <Badge :variant="smtFileCheckBadge(file.check).variant">{{ smtFileCheckBadge(file.check).label }}</Badge>
              </TableCell>
              <TableCell class="text-right">
                <Button
                  v-if="file.fileId !== null"
                  variant="outline"
                  size="xs"
                  :aria-label="`${file.name ?? file.part} 내려받기`"
                  @click="void download(file)"
                >
                  <DownloadIcon />
                  내려받기
                </Button>
                <span v-else class="text-muted-foreground text-xs">파일 없음</span>
              </TableCell>
            </TableRow>
            <TableEmptyRow v-if="detail.files.length === 0" :colspan="5" text="동봉 파일이 없습니다." />
          </TableBody>
        </Table>
      </SectionCard>

      <!-- 견적 이력 — 같은 주문의 견적들(최근 것부터). 다른 줄을 누르면 그 견적으로. -->
      <SectionCard title="견적 이력" flush>
        <template #meta>{{ detail.history.length }}건</template>
        <Table data-testid="smt-history">
          <TableHeader>
            <TableRow>
              <TableHead>견적 번호</TableHead>
              <TableHead>출처</TableHead>
              <TableHead>만든 시각</TableHead>
              <TableHead>받은 시각</TableHead>
              <TableHead>견적서 판</TableHead>
              <TableHead>상태</TableHead>
              <TableHead class="text-right">최종 금액</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow
              v-for="entry in detail.history"
              :key="entry.id"
              :class="entry.id === quote.id ? '' : 'cursor-pointer'"
              :data-state="entry.id === quote.id ? 'selected' : undefined"
              :aria-current="entry.id === quote.id ? 'true' : undefined"
              @click="openQuote(entry.id)"
            >
              <TableCell class="font-mono text-xs font-medium">{{ entry.quoteId }}</TableCell>
              <TableCell>
                <Badge :variant="smtSourceBadge(entry.source).variant">{{ smtSourceBadge(entry.source).label }}</Badge>
              </TableCell>
              <TableCell class="text-muted-foreground tabular-nums">{{ smtDateTime(entry.madeAt) }}</TableCell>
              <TableCell class="text-muted-foreground tabular-nums">{{ smtDateTime(entry.receivedAt) }}</TableCell>
              <TableCell class="text-muted-foreground tabular-nums">{{ entry.envelopeVersion }}</TableCell>
              <TableCell>
                <span class="inline-flex flex-wrap items-center gap-1">
                  <Badge :variant="smtQuoteStatusBadge(entry.quoteStatus).variant">{{ smtQuoteStatusBadge(entry.quoteStatus).label }}</Badge>
                  <Badge v-if="entry.blockedBy.length > 0" variant="danger">합계 막힘</Badge>
                </span>
              </TableCell>
              <TableCell class="text-right font-medium tabular-nums" :class="entry.finalTotal === null ? 'text-warning' : ''">
                {{ smtAmount(entry.finalTotal, entry.currency) }}
                <div v-if="entry.reviewStatus === 'confirmed'" class="text-success text-xs font-normal">
                  확정 {{ smtAmount(entry.reviewTotal, entry.currency) }}
                </div>
                <div
                  v-else-if="entry.finalTotal === null && entry.finalEstimatedTotal !== null"
                  class="text-muted-foreground text-xs font-normal"
                >
                  {{ smtEstimate(entry.finalEstimatedTotal, entry.currency) }}
                </div>
              </TableCell>
              <TableCell class="text-right">
                <span class="inline-flex items-center gap-1">
                  <Badge v-if="entry.isLatest" variant="info">최신</Badge>
                  <Badge v-if="entry.id === quote.id" variant="outline">보는 중</Badge>
                </span>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </SectionCard>

      <SmtBlocksSection v-model:open="blocksOpen" :blocks="view.blocks" :known="view.known" :currency="currency" />

      <!-- 경고 — SmartSMT 가 계산하며 남긴 것. 있을 때만(「주요 내용」이 같은 것을 풀어 보인다). -->
      <SectionCard v-if="view.warnings.length > 0" v-model:open="warningsOpen" title="경고" collapsible>
        <template #collapsed>경고 — SmartSMT 가 계산하며 남긴 것 {{ warningCount }}건</template>
        <template #notice>
          <NoticeBand tone="warning">SmartSMT 가 계산하며 남긴 경고입니다 — 금액을 쓰기 전에 확인하세요.</NoticeBand>
        </template>
        <div v-for="group in view.warnings" :key="group.key" class="flex flex-col gap-1">
          <h3 class="text-muted-foreground text-xs font-medium" :title="group.key">
            {{ group.label }} <span class="tabular-nums">({{ group.items.length }})</span>
          </h3>
          <ul class="list-disc pl-5 text-sm">
            <li v-for="(item, index) in group.items" :key="index" class="break-words">{{ item }}</li>
          </ul>
        </div>
      </SectionCard>

      <!-- 점검용(?debug=1) — 요율 · 제어값: 계산에 쓴 값 그대로(% 는 숫자 그대로 10 = 10%, 피치는 nm)와 그 판. -->
      <SectionCard v-if="showDebug" v-model:open="ratesOpen" title="요율 · 제어값" collapsible>
        <template #collapsed>요율 · 제어값 — 제어값 {{ view.controls.length }}개 · 요율 {{ view.rates.length }}개</template>
        <SmtFieldGrid title="요율 판" :fields="view.versions" />
        <div class="grid gap-4 lg:grid-cols-2">
          <div v-for="table in settingTables" :key="table.key" class="flex flex-col gap-1.5">
            <h3 class="text-muted-foreground text-xs font-medium">{{ table.title }}</h3>
            <TableCard>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>키</TableHead>
                    <TableHead class="text-right">값</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableRow v-for="entry in table.entries" :key="entry.key">
                    <TableCell class="font-mono text-xs">{{ entry.key }}</TableCell>
                    <TableCell class="text-right font-mono text-xs">
                      <span class="block max-w-xs truncate" :title="entry.value">{{ entry.value }}</span>
                    </TableCell>
                  </TableRow>
                  <TableEmptyRow v-if="table.entries.length === 0" :colspan="2" text="값이 없습니다." />
                </TableBody>
              </Table>
            </TableCard>
          </div>
        </div>
      </SectionCard>

      <!-- 점검용(?debug=1) — 원문: 받은 견적서 JSON 그대로(관리자 전용 값 포함). 화면이 아직 모르는 칸도 여기서 본다. -->
      <SectionCard v-if="showDebug" v-model:open="rawOpen" title="원문 (견적서 JSON)" collapsible>
        <template #actions>
          <Button variant="outline" size="xs" @click="void copyRaw()">
            <CheckIcon v-if="copied" />
            <CopyIcon v-else />
            {{ copied ? '복사했습니다' : '복사' }}
          </Button>
        </template>
        <Panel tone="muted" class="max-h-160 overflow-auto">
          <pre class="font-mono text-xs leading-5" data-testid="smt-raw">{{ rawJson }}</pre>
        </Panel>
      </SectionCard>
    </template>
  </div>
</template>
