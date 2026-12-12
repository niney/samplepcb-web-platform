<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CircleCheckIcon,
  CopyIcon,
  DownloadIcon,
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
  isSmartsmtProtectedOrder,
  smartsmtLabel,
  type AdminSmtQuoteFileType,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { confirmDialog } from '@/next/lib/dialog';
import { NEXT_SMT_ROUTES, safeSmtReturnTo, smtQuoteTo, smtReturnLabel } from '@/next/smt-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { ButtonGroup } from '@/next/components/ui/button-group';
import { Spinner } from '@/next/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import Panel from '@/next/components/common/Panel.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import SmtBlocksSection from '@/next/components/smt/SmtBlocksSection.vue';
import SmtFieldGrid from '@/next/components/smt/SmtFieldGrid.vue';
import SmtAddonsCard from '@/next/components/smt/SmtAddonsCard.vue';
import SmtAnalysisCard from '@/next/components/smt/SmtAnalysisCard.vue';
import SmtAssemblyCard from '@/next/components/smt/SmtAssemblyCard.vue';
import SmtBasicWorkCard from '@/next/components/smt/SmtBasicWorkCard.vue';
import SmtEstimateDialog from '@/next/components/smt/SmtEstimateDialog.vue';
import SmtHandSolderCard from '@/next/components/smt/SmtHandSolderCard.vue';
import SmtNcCard from '@/next/components/smt/SmtNcCard.vue';
import SmtPartsCard from '@/next/components/smt/SmtPartsCard.vue';
import SmtPcbCard from '@/next/components/smt/SmtPcbCard.vue';
import SmtPcbaDialog from '@/next/components/smt/SmtPcbaDialog.vue';
import SmtQuoteSheet from '@/next/components/smt/SmtQuoteSheet.vue';
import SmtReviewPanel from '@/next/components/smt/SmtReviewPanel.vue';
import SmtStencilCard from '@/next/components/smt/SmtStencilCard.vue';
import SmtClaimCard from '@/next/components/smt/SmtClaimCard.vue';
import SmtEqCard from '@/next/components/smt/SmtEqCard.vue';
import SmtFulfillmentCard from '@/next/components/smt/SmtFulfillmentCard.vue';
import SmtReportDialog from '@/next/components/smt/SmtReportDialog.vue';
import SmtPartsReview from './quote/SmtPartsReview.vue';
import {
  smtBlockedBadge,
  smtFileCheckBadge,
  smtQuoteStatusBadge,
  smtSendStageBadge,
  smtShopOrderBadge,
  smtSourceBadge,
} from '@/next/components/smt/smt-badges';
import { readSmtQuoteView, type SmtField } from '@/next/components/smt/smt-envelope';
import { readSmtAddons } from '@/next/components/smt/smt-addons';
import { readSmtAnalysis } from '@/next/components/smt/smt-analysis';
import { readSmtAssembly } from '@/next/components/smt/smt-assembly';
import { readSmtHandSolder } from '@/next/components/smt/smt-handsolder';
import { readSmtNc } from '@/next/components/smt/smt-nc';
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
import { smtDeleteConfirmMessage, smtDeleteOutcome } from '@/next/components/smt/smt-delete';
import { smtAmount, smtBytes, smtDateTime, smtEstimate, smtPullReplayNote } from '@/next/components/smt/smt-format';
import {
  downloadAdminSmtFile,
  findSmtQuoteRowId,
  useAdminSmtQuote,
  useDeleteSmtOrders,
  usePullSmtQuote,
} from '@/next/components/smt/useAdminSmt';

// SMT 견적 상세 — docs/SMARTSMT_INTEGRATION.md §4.6 · §12.16. 받은 견적서 한 건을 smteyes Order 화면과 같은 짜임으로 보인다:
// 머리(주문 번호 · 상태 · 단추 [PCBA Details][예상 견적][검토서]) → 왼쪽 주문 내용 카드(smteyes 카드 순서 — 머리만 보이고 [상세보기]로 편다)
// + 오른쪽 분석 결과 패널(주문 정보 · 확인 필요 · 합계) · 견적 확정 패널(스크롤을 따라온다) → 견적 확정 표 → 관리자 전용: 고객 요청 · 동봉 파일 · 견적 이력 →
// 접힌 구획: 견적서 정보 · 통합 합계 블록 · 경고 · 요율 · 제어값 · 원문.
// 견적 확정(§9 · §12.21) — 항목별 금액을 고쳐 [임시 저장] · [확정]. 입력 상태 한 벌(useSmtReviewDraft)을 세 곳이 고친다:
// 「견적 확정」 표, 「추가 작업 · 검사」 카드의 체크, 「부품 구매」 카드의 [BOM 단가 가져오기]. 주문 내용 카드의 나머지는 받은 견적서를 보기만 한다.
// 견적서(envelope)는 바깥 JSON 이라 칸이 없거나 모양이 달라도 죽지 않게 smt-envelope.ts 가 타입 가드로 읽는다.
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
// 주문 내용 — smteyes Order 화면의 카드(docs/SMARTSMT_INTEGRATION.md §12.1). 지금은 PCB 제작 · NC · 부품 구매 · SMT 조립 · 메탈마스크 · 수삽 · 추가 작업 · 검사 · 기본 제공 작업.
const pcb = computed(() => (shownEnvelope.value === null ? null : readSmtPcb(shownEnvelope.value)));
const nc = computed(() => (shownEnvelope.value === null ? null : readSmtNc(shownEnvelope.value)));
const partsCard = computed(() => (shownEnvelope.value === null ? null : readSmtPartsCard(shownEnvelope.value)));
// 부품 블록이 가리키는 우리 BOM 견적(§12.17) — 가격 없는 줄에 BOM 쪽의 검토 상태 · 후보 수를 붙인다.
const partsBom = computed(() => (detail.value === null ? null : readSmtPartsBom(detail.value.envelope, detail.value.partsBom)));
// 「부품 품목 확인」(§12.18) — 그 BOM 견적을 관리자 BOM 상세와 같은 표 · 후보 서랍으로 본다. 열 때만 마운트한다(BOM 견적 전체를 읽는다).
// 부품 구매 카드의 [품목 확인 열기]는 구획을 펴 그리로 옮기고, [후보·근거]는 구획을 펴면서 그 행의 후보 서랍을 바로 띄운다.
const partsReviewOpen = ref(false);
const partsReviewFocus = ref<string | null>(null);
const partsReviewEl = ref<HTMLElement | null>(null);
const partsReviewBomId = computed(() => partsBom.value?.link?.bomId ?? null);
async function openPartsReview(line: SmtPartsBomLine | null): Promise<void> {
  partsReviewFocus.value = line?.bom?.itemId ?? null;
  partsReviewOpen.value = true;
  if (line !== null) return;
  await nextTick();
  partsReviewEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// 다른 견적으로 옮겨 가면(이력) 닫는다.
watch(quoteRowId, () => {
  partsReviewOpen.value = false;
  partsReviewFocus.value = null;
  sheetOpen.value = false;
});
const assembly = computed(() => (shownEnvelope.value === null ? null : readSmtAssembly(shownEnvelope.value)));
const stencil = computed(() => (shownEnvelope.value === null ? null : readSmtStencil(shownEnvelope.value)));
const handSolder = computed(() => (shownEnvelope.value === null ? null : readSmtHandSolder(shownEnvelope.value)));
// ── 견적 확정 — 담당자가 고치는 항목 금액 한 벌(§9 · §12.21). 표 · 추가 작업 카드 · BOM 단가 가져오기가 같은 값을 고친다. ──
const draft = useSmtReviewDraft({
  quoteRowId: () => quoteRowId.value,
  envelope: () => detail.value?.envelope ?? null,
  review: () => detail.value?.review ?? null,
  // 고객이 주문한 견적은 확정을 잠근다(§13) — 서버도 409 로 막는다.
  locked: () => detail.value?.shopOrder?.locked === true,
  // PCB · 부품 블록은 그 트랙의 확정가다(§13.8).
  trackPrices: () => detail.value?.trackPrices ?? [],
});
// ── 보기 기준(§9.7) — [반영 금액](기본): 카드 · 창 · 머리가 견적 확정 표의 지금 값(고친 금액 · 트랙의 확정가)으로 그린다.
// [SmartSMT 원본]: SmartSMT 가 보낸 값 · 상태 그대로(고치지 못한다). 견적 확정 표 · 패널은 두 기준을 늘 나란히 보인다.
type SmtViewMode = 'applied' | 'source';
const viewMode = ref<SmtViewMode>('applied');
const shownEnvelope = computed<Readonly<Record<string, unknown>> | null>(() =>
  detail.value === null ? null : viewMode.value === 'source' ? detail.value.envelope : draft.appliedEnvelope,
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
// 「이행」 카드(§13.6 · §13.7) — 주문된 의뢰이거나 이미 만든 파트가 있을 때(주문이 취소된 뒤에도 만든 Case 로 가는 길은 남긴다).
// 조립 단계는 파트를 읽지 못했어도 보인다(조립만 시킨 의뢰 · 파트 읽기 실패).
// 파트는 견적서를 받을 때 만든다(§13.8) — 주문 전에도 시킨 공정이 있으면 보인다.
const showFulfillment = computed(() => {
  const parts = detail.value?.parts ?? [];
  return parts.some((part) => part.requested || part.refId !== null) || detail.value?.assembly != null;
});
// 고객 확인 요청(§13.9) — 고객이 회신하는 자리가 주문내역이라 주문된(또는 주문했다 취소된) 의뢰에만 보인다.
const showEq = computed(() => {
  const state = shopOrder.value?.state;
  return state === 'ordered' || state === 'canceled';
});
const shopTitle = computed(() => {
  const shop = shopOrder.value;
  if (shop === null) return '';
  const parts = [shop.odId === null ? '' : `주문 번호 ${shop.odId}`];
  // 같은 의뢰의 다른 견적으로 주문했을 때 — 이 견적은 주문 금액이 아니다.
  if (shop.quoteRowId !== null && shop.quoteRowId !== quoteRowId.value) parts.push('이 의뢰의 다른 견적으로 주문했습니다');
  return parts.filter((part) => part !== '').join(' · ');
});
// 추가 작업 · 검사 — 담당자가 넣은 줄 금액을 겹쳐 읽는다(체크를 켜고 끈 것이 카드에 바로 보인다).
const addons = computed(() =>
  detail.value === null ? null : readSmtAddons(detail.value.envelope, viewMode.value === 'source' ? {} : draft.edits.lineAmounts),
);
// 「견적 확정」 표 — 머리(상태 · 확정 합계)만 보이고 [상세보기]로 편다. 패널의 [견적서 표] · 부품 구매 카드가 펴고 그리로 옮긴다.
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
function importBomPrices(): void {
  draft.patchParts(bomImports.value);
  openPartsSignal.value += 1;
}
// 분석 결과 — smteyes 오른쪽 패널(주문 정보 · 확인 필요 · 합계). 화면 오른쪽에 붙어 스크롤을 따라온다.
// 반영 금액으로 보면 금액을 넣은 SMT 줄은 "금액 없는 줄" 경고에서 빠진다(입력하는 대로).
const analysis = computed(() => (shownEnvelope.value === null ? null : readSmtAnalysis(shownEnvelope.value)));
// PCBA Details — smteyes [PCBA Details] 창.
const pcba = computed(() => (shownEnvelope.value === null ? null : readSmtPcba(shownEnvelope.value)));

// 창 — smteyes 의 진입점과 같은 세 단추. 열 때만 마운트한다(인쇄 규칙의 수명 = 창의 수명).
type SmtDialog = 'pcba' | 'estimate' | 'report';
const dialog = ref<SmtDialog | null>(null);

// 주문 내용 카드 — 머리(요약 · 금액)만 보이고 [상세보기]로 편다(smteyes 와 같은 모양). [모두 펼치기]가 한꺼번에 편다.
const cardOpen = reactive({ pcb: false, nc: false, parts: false, assembly: false, stencil: false, handSolder: false, addons: false });
const allCardsOpen = computed(() => Object.values(cardOpen).every((open) => open));
function toggleAllCards(): void {
  const next = !allCardsOpen.value;
  for (const key of Object.keys(cardOpen) as (keyof typeof cardOpen)[]) cardOpen[key] = next;
}

// 접힌 구획 — 견적서 정보 · 통합 합계 블록 · 경고(확인할 때만 편다).
const infoOpen = ref(false);
const blocksOpen = ref(false);
const warningsOpen = ref(false);
const warningCount = computed(() => (view.value?.warnings ?? []).reduce((sum, group) => sum + group.items.length, 0));

// ── 주문 정보 — 견적서 머리(header)에서 읽은 칸 + 서버가 대조한 주인(회원 여부) ──────────────────────
const memberText = (isMember: boolean | null): string =>
  isMember === null ? '확인 못 함' : isMember ? '회원' : '회원 아님';
const customerFields = computed<SmtField[]>(() => {
  const d = detail.value;
  if (d === null) return [];
  return [
    { key: 'user_edits.owner_name', label: '고객 이름', value: d.order.ownerName ?? '—' },
    { key: 'user_edits.owner_mb_id', label: '고객 아이디', value: d.order.ownerMbId ?? '—' },
    { key: 'owner_is_member', label: '회원 여부', value: memberText(d.order.ownerIsMember) },
    { key: 'header.made_at', label: '만든 시각', value: smtDateTime(d.quote.madeAt ?? view.value?.madeAt) },
    { key: 'received_at', label: '받은 시각', value: smtDateTime(d.quote.receivedAt) },
    { key: 'envelope_version', label: '견적서 판', value: d.quote.envelopeVersion },
  ];
});

// ── 다시 가져오기 — 이 주문 번호로 SmartSMT 에서 다시 당겨 온다. 새 견적이면 그 견적으로 옮겨 간다. ─────────
interface PullNotice {
  duplicate: boolean;
  quoteId: string;
  /** 동봉 파일을 되받을 환경에서 채운 결과 한 줄(로컬 개발기에서만, §13.17). */
  fileNote: string | null;
}
const pull = usePullSmtQuote();
const pullNotice = ref<PullNotice | null>(null);
const pullError = ref('');
const fileError = ref('');

// 다른 견적으로 옮겨 가면 앞 견적에서 띄운 알림은 지운다.
watch(quoteRowId, () => {
  pullNotice.value = null;
  pullError.value = '';
  fileError.value = '';
  deleteError.value = '';
  dialog.value = null;
});

async function repull(): Promise<void> {
  const orderId = detail.value?.order.orderId;
  if (orderId === undefined || pull.isPending.value) return;
  pullNotice.value = null;
  pullError.value = '';
  try {
    const { data } = await pull.mutateAsync(orderId);
    const rowId = data.duplicate ? null : await findSmtQuoteRowId(data.orderId, data.quoteId).catch(() => null);
    if (rowId !== null && rowId !== quoteRowId.value) await router.push(smtQuoteTo(rowId, returnTo.value));
    pullNotice.value = { duplicate: data.duplicate, quoteId: data.quoteId, fileNote: smtPullReplayNote(data.replay) };
  } catch (e) {
    pullError.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '견적서를 가져오지 못했습니다.';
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
  void router.push(smtQuoteTo(id, returnTo.value));
}

// ── 요율 · 제어값 / 원문 — 접힌 채로 둔다(확인할 때만 편다) ─────────────────────────────────────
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
        <h1 class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-xl font-semibold tracking-tight">
          <span class="font-mono">{{ detail?.order.orderId ?? '견적' }}</span>
          <span v-if="quote !== null" class="text-muted-foreground font-mono text-sm font-medium">{{ quote.quoteId }}</span>
        </h1>
        <template v-if="quote !== null">
          <template v-if="viewMode === 'applied' && reviewBadge !== null">
            <Badge :variant="reviewBadge.variant" data-testid="smt-review-badge">{{ reviewBadge.label }}</Badge>
            <Badge v-if="draft.emptyItems.length > 0" variant="warning" :title="draft.emptyItems.join(', ')" data-testid="smt-empty-badge">
              미정 {{ draft.emptyItems.length }}건
            </Badge>
          </template>
          <template v-else>
            <Badge :variant="smtQuoteStatusBadge(quote.quoteStatus).variant">{{ smtQuoteStatusBadge(quote.quoteStatus).label }}</Badge>
            <Badge v-if="blockedBadge !== null" :variant="blockedBadge.variant">{{ blockedBadge.label }}</Badge>
          </template>
          <Badge v-if="sendStage !== null" :variant="sendStage.variant" :title="sendStageTitle" data-testid="smt-send-stage">{{ sendStage.label }}</Badge>
          <Badge :variant="smtSourceBadge(quote.source).variant">{{ smtSourceBadge(quote.source).label }}</Badge>
          <Badge v-if="!quote.isLatest" variant="warning" title="같은 주문에 더 나중에 받은 견적이 있습니다">최신 견적 아님</Badge>
          <!-- 영카트 주문 상태(§13) — 주문 · 결제 큐로 간다. -->
          <RouterLink v-if="shopBadge !== null" :to="{ name: NEXT_SMT_ROUTES.orders }" :title="shopTitle" data-testid="smt-shop-order">
            <Badge :variant="shopBadge.variant">{{ shopBadge.label }}</Badge>
          </RouterLink>
          <!-- 고객이 SmartSMT 화면에서 이 확정을 보고 주문을 요청했다(§14.3) — 확정을 다시 하면 사라진다. 결제는 견적관리에서 따로 한다. -->
          <Badge
            v-if="quote.orderRequestedAt"
            variant="info"
            :title="`고객이 확정 견적을 확인하고 주문을 요청했습니다 — ${smtDateTime(quote.orderRequestedAt)}`"
            data-testid="smt-order-requested"
          >
            고객 주문 요청
          </Badge>
        </template>
        <div v-if="detail !== null" class="ml-auto flex items-center gap-2">
          <!-- 보기 기준(§9.7) — 카드 · 창 · 머리 배지가 따른다. 견적 확정을 시작하지 않은 견적은 두 기준이 같다. -->
          <ButtonGroup v-if="draft.allRows.length > 0" aria-label="금액 보기 기준" data-testid="smt-view-mode">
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
          <Button
            variant="outline"
            size="sm"
            :disabled="pull.isPending.value"
            title="이 주문 번호로 SmartSMT 에서 견적서를 다시 가져옵니다(파일은 오지 않습니다)"
            @click="void repull()"
          >
            <Spinner v-if="pull.isPending.value" />
            <RefreshCwIcon v-else />
            다시 가져오기
          </Button>
          <Button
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
        @close="dialog = null"
      />
    </template>

    <Alert v-if="pullError !== ''" variant="destructive" size="sm" role="alert">
      <TriangleAlertIcon />
      <AlertDescription>{{ pullError }}</AlertDescription>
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
          받은 견적 목록으로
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

    <template v-else-if="detail !== null && quote !== null && view !== null">
      <NoticeBand v-if="viewMode === 'source'" tone="muted" data-testid="smt-view-source-notice">
        SmartSMT 가 보낸 견적서 그대로입니다 — 담당자가 고친 금액 · PCB · BOM 확정가가 들어 있지 않고, 여기서는 고칠 수 없습니다.
        <Button variant="link" size="xs" @click="viewMode = 'applied'">반영 금액으로 보기</Button>
      </NoticeBand>
      <!-- 본문 — smteyes Order 화면과 같은 두 칸: 왼쪽 주문 내용 카드, 오른쪽 분석 결과 패널(좁은 화면에서는 패널이 위로). -->
      <div class="grid items-start gap-4 xl:grid-cols-3">
        <div class="order-last flex min-w-0 flex-col gap-3 xl:order-none xl:col-span-2" data-testid="smt-cards">
          <!-- 이행(§13.6) — 주문된 의뢰의 PCB · 메탈마스크 · 부품을 기존 트랙의 Case 로 맡긴다. 주문 전에는 보이지 않는다. -->
          <SmtFulfillmentCard
            v-if="showFulfillment"
            :order-row-id="detail.order.id"
            :parts="detail.parts"
            :assembly="detail.assembly"
            :customer-label="detail.order.ownerName ?? detail.order.ownerMbId ?? ''"
            :project-name="`SMT 의뢰 ${detail.order.orderId}`"
          />
          <!-- 고객 확인 요청(§13.9) — 주문된 의뢰의 고객에게 조립에 대해 묻는다. 부품은 스마트 BOM 의 Case 에서 묻고 여기에도 보인다. -->
          <SmtEqCard v-if="showEq" :order-row-id="detail.order.id" />
          <!-- 클레임 · A/S(§13.14) — 배송한 뒤에만 그려진다(카드가 스스로 가른다). -->
          <SmtClaimCard v-if="showEq" :order-row-id="detail.order.id" />
          <div class="flex items-center justify-between gap-2">
            <h2 class="text-sm font-semibold">주문 내용</h2>
            <Button variant="ghost" size="xs" data-testid="smt-cards-toggle" @click="toggleAllCards()">
              <ChevronsDownUpIcon v-if="allCardsOpen" />
              <ChevronsUpDownIcon v-else />
              {{ allCardsOpen ? '모두 접기' : '모두 펼치기' }}
            </Button>
          </div>
          <!-- smteyes 카드 순서(§12.1). 추가 작업 · 검사(체크) · 부품 구매([BOM 단가 가져오기])는 견적 확정의 금액을 고친다. -->
          <SmtPcbCard v-if="pcb !== null" v-model:open="cardOpen.pcb" :pcb="pcb" />
          <SmtNcCard v-if="nc !== null" v-model:open="cardOpen.nc" :nc="nc" />
          <SmtPartsCard
            v-if="partsCard !== null && partsBom !== null"
            v-model:open="cardOpen.parts"
            :parts="partsCard"
            :bom="partsBom"
            :price-import="partsImport"
            @candidates="(line) => void openPartsReview(line)"
            @review="void openPartsReview(null)"
            @import="importBomPrices()"
            @lines="openPartsSignal += 1"
          />
          <SmtAssemblyCard v-if="assembly !== null" v-model:open="cardOpen.assembly" :assembly="assembly" :currency="currency" />
          <SmtStencilCard v-if="stencil !== null" v-model:open="cardOpen.stencil" :stencil="stencil" :currency="currency" />
          <SmtHandSolderCard v-if="handSolder !== null" v-model:open="cardOpen.handSolder" :solder="handSolder" :currency="currency" />
          <SmtAddonsCard
            v-if="addons !== null"
            v-model:open="cardOpen.addons"
            :addons="addons"
            :currency="currency"
            :draft="draft"
            :reset-key="quoteRowId"
            :readonly="viewMode === 'source'"
          />
          <!-- 기본 제공 작업 — smteyes 도 고정 문구(견적서에 칸 없음). SMT 를 시킨 주문에만. -->
          <SmtBasicWorkCard v-if="assembly !== null" />
        </div>
        <!-- 견적 확정 · 분석 결과 — 큰 화면에서는 머리 띠(h-14) 아래에 붙어 따라온다. 화면보다 길면 패널 안에서 스크롤한다.
             견적 확정을 위에 둔다 — 왼쪽 카드에서 고칠 때 합계와 [임시 저장] · [확정]이 늘 보이게.
             카드는 줄어들지 않게 한다(shrink-0) — 높이가 모자라면 카드가 잘리는 대신 패널이 스크롤된다. -->
        <aside class="flex min-w-0 flex-col gap-3 *:shrink-0 xl:sticky xl:top-18 xl:max-h-svh xl:overflow-y-auto xl:pb-18">
          <SmtReviewPanel v-if="draft.allRows.length > 0" :draft="draft" :currency="currency" @sheet="void openSheet()" />
          <SmtAnalysisCard v-if="analysis !== null" :analysis="analysis" :currency="currency" />
        </aside>
      </div>

      <!-- 부품 품목 확인 — 부품 블록이 가리키는 BOM 견적을 BOM 상세와 같은 표 · 후보 서랍으로(§12.18). 부품 구매 카드가 연다. -->
      <div v-if="partsReviewOpen && partsReviewBomId !== null" ref="partsReviewEl" class="scroll-mt-20">
        <SmtPartsReview
          :bom-id="partsReviewBomId"
          :focus-item-id="partsReviewFocus"
          :synced-at="partsBom?.link?.updatedAt ?? null"
          @focused="partsReviewFocus = null"
          @changed="void detailQuery.refetch()"
          @close="partsReviewOpen = false"
        />
      </div>

      <!-- 견적 확정 표 — 통합 견적서와 같은 순서의 표에서 항목별 금액을 고친다(§9). 머리만 보이고 [상세보기]로 편다. -->
      <div v-if="draft.allRows.length > 0" ref="sheetEl" class="scroll-mt-20">
        <SmtQuoteSheet v-model:open="sheetOpen" :draft="draft" :currency="currency" :open-parts-signal="openPartsSignal" />
      </div>

      <!-- 고객 요청 — 고객이 SmartSMT 에 쓴 것. 있을 때만. -->
      <SectionCard v-if="view.request.length > 0" title="고객 요청">
        <dl class="flex flex-col gap-3 text-sm">
          <div v-for="field in view.request" :key="field.key" class="flex flex-col gap-0.5">
            <dt class="text-muted-foreground text-xs" :title="field.key">{{ field.label }}</dt>
            <dd class="break-words whitespace-pre-wrap">{{ field.value }}</dd>
          </div>
        </dl>
      </SectionCard>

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

      <!-- 견적서 정보 — 견적서 머리에서 읽은 칸(고객 · 시각 · 요율 판 · 조건 · 수량). 확인할 때만 편다. -->
      <SectionCard v-model:open="infoOpen" title="견적서 정보" collapsible>
        <template #collapsed>견적서 정보 — 고객 · 시각 · 요율 판 · 조건 · 수량</template>
        <SmtFieldGrid title="고객 · 시각" :fields="customerFields" />
        <SmtFieldGrid title="요율 판" :fields="view.versions" />
        <SmtFieldGrid title="조건" :fields="view.conditions" />
        <SmtFieldGrid title="수량" :fields="view.quantities" />
      </SectionCard>

      <SmtBlocksSection v-model:open="blocksOpen" :blocks="view.blocks" :known="view.known" :currency="currency" />

      <!-- 경고 — SmartSMT 가 계산하며 남긴 것. 있을 때만(주문 내용 카드가 같은 것을 풀어 보인다). -->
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

      <!-- 요율 · 제어값 — 계산에 쓴 값 그대로(% 는 숫자 그대로 10 = 10%, 피치는 nm). 확인할 때만 편다. -->
      <SectionCard v-model:open="ratesOpen" title="요율 · 제어값" collapsible>
        <template #collapsed>요율 · 제어값 — 제어값 {{ view.controls.length }}개 · 요율 {{ view.rates.length }}개</template>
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

      <!-- 원문 — 받은 견적서 JSON 그대로(관리자 전용 값 포함). 화면이 아직 모르는 칸도 여기서 본다. -->
      <SectionCard v-model:open="rawOpen" title="원문 (견적서 JSON)" collapsible>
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
