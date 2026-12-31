<script setup lang="ts">
import { computed, ref } from 'vue';
import { ArrowLeftIcon, ArrowRightIcon } from '@lucide/vue';
import {
  SHIPMENT_TRANSPORT_LABELS,
  BOM_PO_SHORTAGE_REASON_LABELS,
  BOM_SHIPMENT_DOMESTIC_PREPARING_LABEL,
  BOM_SHIPMENT_MODE_LABELS,
  BOM_SHIPMENT_STATUS_LABELS,
  bomShipmentActorOf,
  bomShipmentNextStatus,
  bomShipmentStatusLabel,
  type AdminBomPoCoverageType,
  type AdminBomPoViewType,
  type BomPoItemViewType,
} from '@sp/api-contract';
import icFold from '@/assets/admin/case/ic-chevron-fold.svg';
import icPlusWhite from '@/assets/admin/case/ic-plus-white.svg';
import icRow from '@/assets/admin/case/ic-sub-row.svg';
import { smartbomFmtDate, smartbomFmtWon } from '@/admin/smartbom';
import { partnerAmountText } from '@/admin/bom-partner-money';
import { Button } from '@/next/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/next/components/ui/table';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { mouserCartHealthLabel, mouserCartTone } from './po/mouser-cart';
import PoGapList from './po/PoGapList.vue';
import PoExtrasRow from './PoExtrasRow.vue';
import PoShipmentRow from './PoShipmentRow.vue';
import { bomPoStatusBadge } from './smartbom-badges';

// Case 상세의 협력사 발주서 패널(D18) — 옛 components/admin/smartbom/BomPoPanel.vue 의 짝(같은 props·emits).
// 발행·확인·마감 현황. 발주서는 박제 문서라 수정이 없고, 재발행 = 미확인(issued) 삭제 후 재생성.
const props = defineProps<{
  pos: AdminBomPoViewType[];
  loading: boolean;
  canIssue: boolean; // 결제 확인(isPaid) 후에만 발행 가능(D18-4)
  issueDisabledReason: string;
  busy: boolean;
  checkingPoId: number | null; // 카트 상태 확인 중인 발주서(D41) — 확인 버튼만 잠근다
  collapsed?: boolean; // 진입 맥락(?from=)이 접어 둔 섹션 — 머리 줄과 [펼치기]만
  /**
   * 선적·배송 목록에서 들어왔다(피그마 「02-6-1 BOM_선적배송 상세」) — 표가 「선적·배송 현황」이 된다: 품목·발행 대신
   * 송금 · 운송사 · 선적일 · 입고일, 협력사(RFQ) 국제 선적 아래에 서류 카드 줄(PoShipmentRow). 구매 도구(카트·부족분
   * 카드)와 [발주서 생성]은 이 단계에서 쓸 일이 없어 뺀다.
   */
  shipEntry?: boolean;
  quoteId?: string; // 선적 줄의 파일·생성기 API 가 쓴다(shipEntry 일 때)
  /** 발주서에 들어가지 않는 구매 줄(§6.47) — 있으면 머리 아래 주의 띠로 늘 보인다(발행 뒤에도). */
  coverage?: AdminBomPoCoverageType | null;
}>();
const showGaps = computed(() => !props.shipEntry && (props.coverage?.gaps.length ?? 0) > 0);
const emit = defineEmits<{
  create: [];
  remove: [po: AdminBomPoViewType];
  confirmSupplier: [po: AdminBomPoViewType];
  close: [po: AdminBomPoViewType];
  external: [po: AdminBomPoViewType]; // 외부 실행 재시도/재발급/다시 담기(D20·D41)
  check: [po: AdminBomPoViewType]; // Mouser 카트 상태 확인(D41)
  importFile: [po: AdminBomPoViewType]; // 공급사 장바구니 가져오기 파일(D41)
  shipment: [po: AdminBomPoViewType]; // 선적 관리(D21)
  recover: [po: AdminBomPoViewType, item: BomPoItemViewType]; // 부족분 대체발주(D31)
  expand: [];
}>();

/** 표의 칸 수 — 하위 줄이 colspan 으로 전체 폭을 덮는다. */
const colCount = computed(() => (props.shipEntry ? 8 : 7));
/** 시안 「항공·DHL」 — 운송수단(국제만 박제) · 운송회사. 둘 다 없으면 —. */
function carrierLabel(po: AdminBomPoViewType): string {
  const s = po.shipment;
  if (s === null) return '—';
  const parts = [s.transport === null ? '' : SHIPMENT_TRANSPORT_LABELS[s.transport], s.carrier ?? ''].filter((part) => part !== '');
  return parts.length === 0 ? '—' : parts.join('·');
}
/** 선적일 — 실제로 선적한 날. 아직이면 협력사가 정한 출고예정일을 흐리게 '예정'으로(PCB 선적·배송 상세와 같다). */
function shipDay(po: AdminBomPoViewType): { text: string; planned: boolean } {
  const s = po.shipment;
  if (s === null) return { text: '—', planned: false };
  if (s.shippedAt !== null) return { text: smartbomFmtDate(s.shippedAt), planned: false };
  if (s.shipDate !== null) return { text: `${smartbomFmtDate(s.shipDate)} 예정`, planned: true };
  return { text: '—', planned: false };
}
/** 선적 줄(서류 카드)을 세울 발주 — 협력사(RFQ) 국제 선적만(2026-12-10 사용자 결정). */
const hasShipRow = (po: AdminBomPoViewType): boolean =>
  props.shipEntry && po.supplierCode === null && po.shipment?.mode === 'international';

function openExternal(url: string): void {
  window.open(url, '_blank', 'noopener');
}

// ── Mouser 카트 인계(D41) — API 카트는 웹 '현재 장바구니'가 아니고 시간이 지나면 비워질 수 있다.
//    CartKey·담은 시각·실시간 상태를 보이고 [다시 담기]·가져오기 파일로 길을 둔다. 한눈 줄(사실·상태) +
//    버튼 줄이 기본이고, 식별자·상세·안내는 [자세히] 안에 둔다.
const externalDetailOpen = ref(new Set<number>());
function toggleExternalDetail(poId: number): void {
  const next = new Set(externalDetailOpen.value);
  if (next.has(poId)) next.delete(poId);
  else next.add(poId);
  externalDetailOpen.value = next;
}
/** 카트 상태 글자색 — mouserCartTone 의 뜻(완료·중립·주의)을 카드 안 한 줄 글자로. */
const CART_TONE_TEXT: Readonly<Record<ReturnType<typeof mouserCartTone>, string>> = {
  success: 'text-adm-chip-success',
  muted: 'text-adm-ink-3',
  warning: 'text-adm-chip-warning',
};
const shortCartKey = (key: string): string => `${key.slice(0, 8)}…`;
const copiedKey = ref<string | null>(null);
async function copyCartKey(key: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(key);
    copiedKey.value = key;
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null;
    }, 1500);
  } catch {
    /* 클립보드 거부 — 키는 title 로도 노출돼 있다 */
  }
}
const fmtMoney = (amount: number | null | undefined, currency: string | null | undefined): string =>
  amount === null || amount === undefined ? '' : `${amount.toLocaleString('ko-KR')} ${currency ?? ''}`.trim();

// 선적 요약 라벨 — 국내 preparing 은 '배송 준비'
function shipmentLabel(po: AdminBomPoViewType): string {
  const shipment = po.shipment;
  if (shipment === null) return '—';
  const statusText =
    shipment.mode === 'domestic' && shipment.status === 'preparing'
      ? BOM_SHIPMENT_DOMESTIC_PREPARING_LABEL
      : BOM_SHIPMENT_STATUS_LABELS[shipment.status];
  return `${BOM_SHIPMENT_MODE_LABELS[shipment.mode]} · ${statusText}`;
}

// 핑퐁 차례(D22 인지) — 다음 단계 주체가 관리자면 행·버튼 강조, 협력사면 대기 힌트.
function shipmentNextActor(po: AdminBomPoViewType): 'ADMIN' | 'PARTNER' | null {
  const shipment = po.shipment;
  if (shipment === null) return null;
  if (shipment.receivedAt !== null) return null;
  const next = bomShipmentNextStatus(shipment.mode, shipment.status);
  // 마지막 단계까지 올렸는데 입고 확인이 남았다 — 그것도 관리자 차례다(서버 isShipmentAdminPending 과 같은 판정).
  return next === null ? 'ADMIN' : bomShipmentActorOf(shipment.mode, next);
}
function shipmentNextLabel(po: AdminBomPoViewType): string {
  const shipment = po.shipment;
  if (shipment === null) return '';
  const next = bomShipmentNextStatus(shipment.mode, shipment.status);
  return next === null ? '입고 확인' : bomShipmentStatusLabel(shipment.mode, next);
}
function shipmentCaseRefPending(po: AdminBomPoViewType): boolean {
  const shipment = po.shipment;
  return (
    shipment !== null &&
    shipment.receivedAt === null &&
    shipment.caseRefRequestedAt !== null &&
    (shipment.caseRef === null || shipment.caseRef === '')
  );
}
function shipmentAdminPending(po: AdminBomPoViewType): boolean {
  return shipmentCaseRefPending(po) || shipmentNextActor(po) === 'ADMIN';
}
const adminPendingCount = computed(() => props.pos.filter(shipmentAdminPending).length);
const confirmedCount = computed(() => props.pos.filter((p) => p.status !== 'issued').length);
const openShortageCount = computed(() =>
  props.pos.reduce(
    (count, po) => count + po.items.filter((item) => item.shortage !== null && item.shortage.recovery === null).length,
    0,
  ),
);
const procurementItems = (po: AdminBomPoViewType): BomPoItemViewType[] =>
  po.items.filter((item) => item.shortage !== null || item.recoverySource !== null);

const externalFailureResolved = (po: AdminBomPoViewType): boolean =>
  po.externalRef?.state === 'failed' && po.status !== 'issued';

const externalFailureRetryable = (po: AdminBomPoViewType): boolean =>
  po.externalRef?.state === 'failed' && po.status === 'issued' && (po.externalRef.skippedNoSku ?? 0) < po.itemCount;

const shipmentTitle = (po: AdminBomPoViewType): string =>
  po.status === 'issued'
    ? po.supplierCode !== null
      ? '공급사 구매 완료 처리 후 선적을 진행할 수 있습니다'
      : '협력사가 발주 확인을 완료한 뒤 선적을 진행할 수 있습니다'
    : '';

// 좁은 화면 — 표 안쪽 가로 스크롤을 버튼으로도 옮긴다(선적·입고·작업 열이 오른쪽에 있다).
const tableWrap = ref<HTMLElement | null>(null);
function moveTable(direction: -1 | 1): void {
  tableWrap.value
    ?.querySelector<HTMLElement>('[data-slot="table-container"]')
    ?.scrollBy({ left: direction * 280, behavior: 'smooth' });
}
</script>

<template>
  <!-- 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」의 「조달·발주서」 — 제목 줄 + 표(검은 윗선 머리) ·
       발주서 한 줄 아래에 옅은 덧줄(꺾인 화살표): 공급사 카트·리스트 카드, 공급 부족 카드, 송금(PoExtrasRow).
       접힘은 진입 맥락(?from=)이 정한다 — 접힌 때만 [펼치기]. -->
  <AdmSection :title="shipEntry ? '선적·배송 현황' : '조달·발주서'" :ruled="false" :collapsed="collapsed" @expand="emit('expand')">
    <template #title>
      <template v-if="shipEntry">선적<span class="font-normal">·</span>배송 현황</template>
      <template v-else>조달<span class="font-normal">·</span>발주서<template v-if="pos.length > 0"> (발주서 {{ pos.length }} · 확인 {{ confirmedCount }})</template></template>
      <StatusChip v-if="adminPendingCount > 0" variant="info" class="ml-2 align-middle">선적 처리 필요 {{ adminPendingCount }}</StatusChip>
      <StatusChip v-if="openShortageCount > 0" variant="danger" class="ml-2 align-middle">대체발주 대기 {{ openShortageCount }}</StatusChip>
    </template>
    <template v-if="!shipEntry" #actions>
      <Button variant="adm-primary" size="adm-xs" :disabled="!canIssue || busy" :title="canIssue ? '' : issueDisabledReason" @click="emit('create')">
        <img :src="icPlusWhite" alt="" width="14" height="14">
        발주서 생성
      </Button>
    </template>
    <!-- 시안의 단계 이름(선적 대기·선적일 전달·선적 방법 선택·운송장 발급·배송 시작)은 화면 알약에 없는 말이라,
         관리자가 실제로 보게 될 상태 이름으로 쓴다(선적 줄 알약 · [선적 관리]). -->
    <template v-if="shipEntry" #description>
      협력사가 출고예정일과 인보이스를 붙여 선적을 요청합니다. <b class="text-adm-ink font-semibold">선적 준비</b> →
      <b class="text-adm-ink font-semibold">선적 요청</b>(협력사 출고예정일·인보이스) →
      <b class="text-adm-ink font-semibold">선적</b>(운송서류·운송장, Case ID 요청이면 회신) → <b class="text-adm-ink font-semibold">국내도착</b> →
      <b class="text-adm-ink font-semibold">통관</b> → <b class="text-adm-ink font-semibold">완료</b>(입고 확인). 국내 발송은
      <b class="text-adm-ink font-semibold">배송 준비</b> → <b class="text-adm-ink font-semibold">배송 중</b> → <b class="text-adm-ink font-semibold">입고 완료</b>
    </template>
    <template v-if="pos.length > 0 || showGaps" #notice>
      <NoticeBand v-if="showGaps && coverage" tone="warning">
        <PoGapList :coverage="coverage" />
      </NoticeBand>
      <NoticeBand v-if="pos.length > 0" class="flex items-center gap-2 text-xs xl:hidden">
        <span class="min-w-0 flex-1">좌우로 이동해 선적·입고 상태와 작업 버튼을 확인할 수 있습니다.</span>
        <Button variant="outline" size="icon-xs" aria-label="발주 표 왼쪽으로 이동" @click="moveTable(-1)">
          <ArrowLeftIcon />
        </Button>
        <Button variant="outline" size="icon-xs" aria-label="발주 표 오른쪽으로 이동" @click="moveTable(1)">
          <ArrowRightIcon />
        </Button>
      </NoticeBand>
    </template>

    <div ref="tableWrap">
      <Table variant="adm" font="sans" class="min-w-[1500px] table-fixed">
        <!-- 열 너비 = 시안 열 시작점 사이 간격. 구매처 칸만 시안 261 에서 14 줄였다 — 본문 폭이 1630 이라 동작 칸(선적 관리·마감 123)이 두 줄로 꺾였다. -->
        <!-- 선적·배송 현황 — 시안 고정 폭(300·100·150·150·120·120·120 + 동작 141)에 칸 사이 몫(약 58px)을 더한 열 시작점 간격. -->
        <colgroup v-if="shipEntry">
          <col class="w-[358px]">
          <col class="w-[158px]">
          <col class="w-[208px]">
          <col class="w-[208px]">
          <col class="w-[178px]">
          <col class="w-[178px]">
          <col class="w-[178px]">
          <col>
        </colgroup>
        <colgroup v-else>
          <col class="w-[247px]">
          <col class="w-[167px]">
          <col class="w-[147px]">
          <col class="w-[237px]">
          <col class="w-[317px]">
          <col class="w-[367px]">
          <col>
        </colgroup>
        <TableHeader ruled>
          <TableRow>
            <TableHead>{{ shipEntry ? '협력사' : '구매처' }}</TableHead>
            <TableHead><span class="block w-25 text-center">상태</span></TableHead>
            <template v-if="shipEntry">
              <TableHead>발주가</TableHead>
              <TableHead>송금</TableHead>
              <TableHead>운송사</TableHead>
              <TableHead>선적일</TableHead>
              <TableHead>입고일</TableHead>
            </template>
            <template v-else>
              <TableHead>품목</TableHead>
              <TableHead>발주 문서 / 실제 공급 (VAT 별도)</TableHead>
              <TableHead>선적·입고</TableHead>
              <TableHead>발행 / 확인</TableHead>
            </template>
            <TableHead><span class="sr-only">동작</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-if="pos.length === 0">
            <TableCell :colspan="colCount">
              <p v-if="loading" class="text-adm-ink-3 py-6 text-center text-sm">불러오는 중…</p>
              <AdmEmpty v-else class="-mx-3.5">
                아직 발행한 발주서가 없습니다{{ canIssue ? '' : ` — ${issueDisabledReason}` }}.
              </AdmEmpty>
            </TableCell>
          </TableRow>
          <template v-for="po in pos" :key="po.poId">
            <TableRow class="h-12.5" data-bom-po-row :data-po-id="po.poId" :data-state="shipmentAdminPending(po) ? 'selected' : undefined">
              <TableCell class="text-sm leading-5 whitespace-normal">
                <span class="inline-flex flex-wrap items-center gap-1">
                  {{ po.partnerName }}
                  <span v-if="po.supplierCode !== null" class="text-adm-ink-3 font-mono text-xs">{{ po.supplierCode }}</span>
                </span>
              </TableCell>
              <TableCell>
                <span class="flex w-25 justify-center">
                  <!-- 선적·배송 현황은 선적 상태를, 선적 전이면 발주 상태를 -->
                  <StatusChip v-if="shipEntry && po.shipment !== null" :variant="po.shipment.receivedAt !== null ? 'success' : 'info'">
                    {{ po.shipment.receivedAt !== null ? '입고 완료' : bomShipmentStatusLabel(po.shipment.mode, po.shipment.status) }}
                  </StatusChip>
                  <StatusChip v-else :variant="bomPoStatusBadge(po).variant">{{ bomPoStatusBadge(po).label }}</StatusChip>
                </span>
              </TableCell>
              <template v-if="shipEntry">
                <TableCell class="text-sm leading-4 tabular-nums">
                  <span class="block font-bold">{{ smartbomFmtWon(po.totalAmount) }}</span>
                  <span v-if="po.totalOriginal !== null" class="text-adm-ink-3 mt-0.5 block text-xs">{{ partnerAmountText(po.totalOriginal, po.currency) }}</span>
                </TableCell>
                <TableCell class="text-sm leading-5" data-ship-remit>
                  <template v-if="po.remittance === null"><span class="text-adm-ink-4">—</span></template>
                  <template v-else-if="po.remittance.paidAmount === 0"><span class="text-adm-ink-3">송금 전</span></template>
                  <template v-else>
                    송금 <b class="font-bold tabular-nums">{{ partnerAmountText(po.remittance.paidAmount, po.remittance.currency) }}</b>
                    <span v-if="po.remittance.balance > 0" class="text-adm-ink-3 block text-xs tabular-nums">잔액 {{ partnerAmountText(po.remittance.balance, po.remittance.currency) }}</span>
                  </template>
                </TableCell>
                <TableCell class="text-adm-ink-2 text-sm leading-4 whitespace-nowrap" data-ship-carrier>{{ carrierLabel(po) }}</TableCell>
                <TableCell class="text-sm leading-4 whitespace-nowrap" :class="shipDay(po).planned ? 'text-adm-ink-4' : 'text-adm-ink-2'" data-ship-day>
                  {{ shipDay(po).text }}
                </TableCell>
                <TableCell class="text-adm-ink-2 text-sm leading-4 whitespace-nowrap" data-ship-received>
                  {{ po.shipment?.receivedAt == null ? '—' : smartbomFmtDate(po.shipment.receivedAt) }}
                </TableCell>
              </template>
              <template v-else>
                <TableCell class="text-adm-ink-2 text-sm leading-4 tabular-nums">{{ po.itemCount }}</TableCell>
                <TableCell class="text-sm leading-4 tabular-nums">
                  <span class="block w-42.5 text-right">
                    <span class="block font-bold">{{ smartbomFmtWon(po.totalAmount) }}</span>
                    <span
                      v-if="po.totalOriginal !== null"
                      class="text-adm-ink-3 mt-0.5 block text-xs"
                      title="협력사에게 지급할 결제통화 금액 · 발주서 발행 시점의 실제 환율"
                    >
                      {{ partnerAmountText(po.totalOriginal, po.currency) }}
                      <template v-if="po.exchangeRate !== null"> · 환율 {{ po.exchangeRate.toLocaleString('ko-KR') }}</template>
                    </span>
                    <span v-if="po.actualSupplyAmount !== po.totalAmount" class="text-adm-chip-warning mt-0.5 block text-xs font-semibold">
                      실제 공급 {{ smartbomFmtWon(po.actualSupplyAmount) }}
                    </span>
                  </span>
                </TableCell>
                <!-- 선적(D21·D22) — 모드·상태·송장 + 차례 표시 + 입고 확인 -->
                <TableCell class="whitespace-normal">
                  <span class="flex flex-wrap items-center gap-2 py-1.5">
                    <span
                      class="text-sm leading-4"
                      :class="po.shipment === null ? 'text-adm-ink-4' : shipmentAdminPending(po) ? 'text-adm-chip-info font-semibold' : 'text-adm-ink-2'"
                    >{{ shipmentLabel(po) }}</span>
                    <StatusChip
                      v-if="shipmentCaseRefPending(po)"
                      variant="warning"
                      title="협력사가 샘플피씨비 운송의 발송 참조번호(Case ID)를 기다리고 있습니다."
                    >Case ID 요청</StatusChip>
                    <StatusChip
                      v-else-if="shipmentNextActor(po) === 'ADMIN'"
                      variant="info"
                      :title="`협력사가 단계를 넘겼습니다 — [선적 관리]에서 '${shipmentNextLabel(po)}' 처리를 진행해 주세요`"
                    >{{ shipmentNextLabel(po) }} 처리 필요</StatusChip>
                    <span
                      v-else-if="shipmentNextActor(po) === 'PARTNER'"
                      class="text-adm-ink-3 text-xs"
                      :title="`협력사의 '${shipmentNextLabel(po)}' 처리를 기다리는 중`"
                    >협력사 차례</span>
                    <!-- 선적 그룹(§6.10) — 여러 발주서 한 물류 묶음 -->
                    <StatusChip
                      v-if="(po.shipment?.groupPos.length ?? 0) > 1"
                      variant="secondary"
                      outline
                      :title="po.shipment?.groupPos.map((g) => g.quoteTitle).join('\n')"
                    >
                      묶음 {{ po.shipment?.groupPos.length }}건
                    </StatusChip>
                    <span
                      v-if="po.shipment?.trackingNumber != null"
                      class="text-adm-ink-3 font-mono text-xs"
                      :title="po.shipment.carrier ?? ''"
                    >{{ po.shipment.trackingNumber }}</span>
                    <StatusChip v-if="po.shipment?.receivedAt != null" variant="success" :title="po.shipment.receivedNote ?? ''">입고 완료</StatusChip>
                  </span>
                </TableCell>
                <TableCell class="text-adm-ink-2 text-sm leading-4 whitespace-normal">
                  {{ smartbomFmtDate(po.issuedAt) }}
                  <template v-if="po.confirmedAt !== null"> → {{ smartbomFmtDate(po.confirmedAt) }}</template>
                </TableCell>
              </template>
              <TableCell class="whitespace-normal">
                <span class="flex flex-wrap justify-end gap-2 py-1.5">
                  <Button
                    :variant="shipmentAdminPending(po) ? 'adm-primary' : 'adm-outline'"
                    size="adm-xs"
                    :disabled="busy || po.status === 'issued'"
                    :title="shipmentTitle(po)"
                    @click="emit('shipment', po)"
                  >
                    선적 관리
                  </Button>
                  <Button
                    v-if="po.supplierCode !== null && po.status === 'issued'"
                    variant="adm-primary"
                    size="adm-xs"
                    :disabled="busy"
                    @click="emit('confirmSupplier', po)"
                  >
                    구매 완료 처리
                  </Button>
                  <Button
                    v-if="po.status === 'issued'"
                    variant="adm-danger"
                    size="adm-xs"
                    :disabled="busy"
                    title="미확인 발주서 발행 취소(재발행 = 삭제 후 재생성)"
                    @click="emit('remove', po)"
                  >
                    발행 취소
                  </Button>
                  <Button v-if="po.status !== 'closed'" variant="adm-soft" size="adm-xs" class="w-12" :disabled="busy" @click="emit('close', po)">
                    마감
                  </Button>
                </span>
              </TableCell>
            </TableRow>

            <!-- 덧줄 — 공급사 자동 실행 결과(D20·D41) 카드와 공급 부족(D31) 카드. 카트·리스트까지, 실결제는 공급사 사이트에서. -->
            <TableRow
              v-if="!shipEntry && (po.externalRef !== null || procurementItems(po).length > 0)"
              data-bom-po-sub
              :data-po-id="po.poId"
              :data-po-partner="po.partnerName"
            >
              <TableCell :colspan="colCount" class="bg-adm-sub whitespace-normal">
                <div class="flex items-start gap-1 py-3.25">
                  <span class="flex h-5.5 shrink-0 items-center"><img :src="icRow" alt=""></span>
                  <div class="flex min-w-0 flex-1 flex-wrap items-start gap-3.5">
                    <template v-if="po.externalRef !== null">
                      <!-- Mouser 카트 — 한눈 줄(사실·상태) + 링크 줄, 식별자·상세·안내는 [자세히] 안 -->
                      <div
                        v-if="po.externalRef.state === 'ok' && po.externalRef.cartKey !== undefined"
                        class="bg-background border-adm-card-line rounded-adm-card flex w-135.25 max-w-full flex-col gap-2.5 border px-3.5 py-3 font-sans"
                        data-testid="mouser-cart-box"
                      >
                        <div class="flex items-start justify-between gap-3">
                          <div class="flex min-w-0 flex-col gap-1">
                            <p class="flex flex-wrap items-baseline gap-x-1 leading-tight">
                              <b class="text-adm-strong text-sm font-semibold">Mouser 카트 담김 · {{ po.externalRef.lineCount ?? 0 }}행</b>
                              <span class="text-adm-ink-3 text-adm-sm">
                                {{ fmtMoney(po.externalRef.merchandiseTotal, po.externalRef.currencyCode) }} · {{ smartbomFmtDate(po.externalRef.executedAt) }}
                              </span>
                              <span
                                class="text-adm-sm font-semibold"
                                :class="CART_TONE_TEXT[mouserCartTone(po)]"
                                data-testid="mouser-cart-health"
                                :title="po.externalRef.checkError ?? (po.externalRef.liveDiff ?? []).join('\n')"
                              >{{ mouserCartHealthLabel(po) }}</span>
                              <span
                                v-if="(po.externalRef.errors?.length ?? 0) > 0"
                                class="text-adm-chip-warning text-adm-sm"
                                :title="po.externalRef.errors?.join('\n')"
                              >행 오류 {{ po.externalRef.errors?.length }}</span>
                            </p>
                            <p class="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                              <Button
                                v-if="po.externalRef.cartWebUrl !== undefined"
                                variant="adm-link"
                                size="adm-inline-sm"
                                @click="openExternal(po.externalRef.cartWebUrl)"
                              >
                                Mouser 열기→
                              </Button>
                              <Button
                                v-if="po.status === 'issued'"
                                variant="adm-link"
                                size="adm-inline-sm"
                                :disabled="busy || checkingPoId === po.poId"
                                @click="emit('check', po)"
                              >
                                {{ checkingPoId === po.poId ? '확인 중…' : '카트 상태 확인' }}
                              </Button>
                              <Button
                                v-if="po.status === 'issued'"
                                variant="adm-link"
                                size="adm-inline-sm"
                                :disabled="busy"
                                title="같은 CartKey 카트를 발주 품목으로 다시 채웁니다(전체 교체)"
                                @click="emit('external', po)"
                              >
                                다시 담기
                              </Button>
                            </p>
                          </div>
                          <Button
                            variant="adm-outline"
                            size="adm-sm"
                            :aria-expanded="externalDetailOpen.has(po.poId)"
                            @click="toggleExternalDetail(po.poId)"
                          >
                            {{ externalDetailOpen.has(po.poId) ? '접기' : '자세히' }}
                            <img :src="icFold" alt="" :class="externalDetailOpen.has(po.poId) ? '-rotate-90' : 'rotate-90'">
                          </Button>
                        </div>
                        <div
                          v-if="externalDetailOpen.has(po.poId)"
                          class="border-adm-card-line text-adm-ink text-adm-sm flex flex-col gap-1 border-t pt-2.5 leading-tight"
                          data-testid="mouser-cart-detail"
                        >
                          <p class="flex flex-wrap items-center gap-1 font-medium" :title="po.externalRef.cartKey">
                            <span class="font-mono">CartKey {{ shortCartKey(po.externalRef.cartKey) }}</span>
                            <Button variant="adm-link" size="adm-inline-sm" @click="copyCartKey(po.externalRef.cartKey)">
                              {{ copiedKey === po.externalRef.cartKey ? '복사됨' : '복사' }}
                            </Button>
                            <span v-if="(po.externalRef.refilledCount ?? 0) > 0" class="text-adm-ink-3">· 다시 담기 {{ po.externalRef.refilledCount }}회</span>
                          </p>
                          <p v-if="po.externalRef.checkedAt !== undefined">
                            <template v-if="po.externalRef.checkError !== undefined">확인 실패 · {{ po.externalRef.checkError }}</template>
                            <template v-else-if="(po.externalRef.liveLineCount ?? 0) === 0">
                              카트가 비어 있습니다(만료·삭제됨) — [다시 담기] 뒤 바로 주문하세요.
                            </template>
                            <template v-else-if="po.externalRef.liveMatches === false">
                              발주와 다름 · {{ (po.externalRef.liveDiff ?? []).join(', ') }}
                            </template>
                            <template v-else>
                              카트 {{ po.externalRef.liveLineCount }}행 일치 · {{ smartbomFmtDate(po.externalRef.checkedAt) }} 확인
                            </template>
                          </p>
                          <p v-else class="text-adm-ink-4 text-adm-xs">아직 확인 전 — API 카트는 시간이 지나면 비워질 수 있습니다.</p>
                          <p v-if="po.status === 'issued'" class="flex flex-wrap items-center gap-x-2">
                            <Button
                              variant="adm-link"
                              size="adm-inline-sm"
                              :disabled="busy"
                              title="API 카트와 무관하게 Mouser 장바구니 '스프레드시트 업로드'에 올리는 .csv"
                              @click="emit('importFile', po)"
                            >
                              가져오기 파일(.csv)
                            </Button>
                            <span class="text-adm-ink-4 text-adm-xs">
                              SamplePCB 계정 로그인 → '저장한 장바구니'에서 이 CartKey 카트 선택. 비어 있으면 [다시 담기] 또는 .csv 업로드.
                            </span>
                          </p>
                        </div>
                      </div>

                      <!-- DigiKey 리스트(D20·D41) — Mouser 카트 카드와 같은 틀 -->
                      <div
                        v-else-if="po.externalRef.state === 'ok' && po.externalRef.singleUseUrl !== undefined"
                        class="bg-background border-adm-card-line rounded-adm-card flex w-135.25 max-w-full flex-col gap-2.5 border px-3.5 py-3 font-sans"
                        data-testid="digikey-list-box"
                      >
                        <div class="flex items-center justify-between gap-3">
                          <div class="flex min-w-0 flex-col gap-1">
                            <p class="flex flex-wrap items-baseline gap-x-1 leading-tight">
                              <b class="text-adm-strong text-sm font-semibold">DigiKey 리스트 생성됨 · {{ po.externalRef.lineCount ?? 0 }}행</b>
                              <span class="text-adm-ink-3 text-adm-sm">{{ smartbomFmtDate(po.externalRef.executedAt) }}</span>
                            </p>
                            <p class="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                              <Button
                                variant="adm-link"
                                size="adm-inline-sm"
                                title="1회용 URL — 열면 소진되며 [재발급]으로 다시 만들 수 있습니다"
                                @click="openExternal(po.externalRef.singleUseUrl)"
                              >
                                <span>DigiKey 리스트 열기(<span data-testid="digikey-list-health">1회용 URL</span>)→</span>
                              </Button>
                            </p>
                          </div>
                          <Button
                            variant="adm-outline"
                            size="adm-sm"
                            :aria-expanded="externalDetailOpen.has(po.poId)"
                            @click="toggleExternalDetail(po.poId)"
                          >
                            {{ externalDetailOpen.has(po.poId) ? '접기' : '자세히' }}
                            <img :src="icFold" alt="" :class="externalDetailOpen.has(po.poId) ? '-rotate-90' : 'rotate-90'">
                          </Button>
                        </div>
                        <div
                          v-if="externalDetailOpen.has(po.poId)"
                          class="border-adm-card-line flex flex-col gap-1 border-t pt-2.5 leading-tight"
                          data-testid="digikey-list-detail"
                        >
                          <p class="text-adm-ink text-adm-sm flex flex-wrap items-center gap-x-2 font-medium" :title="po.externalRef.listName ?? ''">
                            <span>리스트 {{ po.externalRef.listName ?? '—' }}</span>
                            <span v-if="(po.externalRef.refilledCount ?? 0) > 0" class="text-adm-ink-3 font-normal">· 재발급 {{ po.externalRef.refilledCount }}회</span>
                            <Button
                              v-if="po.status === 'issued'"
                              variant="adm-link"
                              size="adm-inline-sm"
                              :disabled="busy"
                              title="새 single-use URL 을 발급합니다(이전 URL 은 그대로 소진)"
                              @click="emit('external', po)"
                            >
                              재발급
                            </Button>
                            <Button
                              v-if="po.status === 'issued'"
                              variant="adm-link"
                              size="adm-inline-sm"
                              :disabled="busy"
                              title="리스트와 무관하게 DigiKey 장바구니 업로드에 쓰는 .csv"
                              @click="emit('importFile', po)"
                            >
                              가져오기 파일(.csv)
                            </Button>
                          </p>
                          <p class="text-adm-ink-4 text-adm-xs">
                            : 열면 담당자 본인 DigiKey 계정 myLists 에 담기며 URL 은 소진됩니다. 소진됐으면 [재발급]으로 새 URL 을 만듭니다.
                          </p>
                        </div>
                      </div>

                      <!-- 자동 실행 실패 — 수동 주문으로 넘긴다 -->
                      <div
                        v-else
                        class="bg-background border-adm-card-line rounded-adm-card flex w-135.25 max-w-full flex-col gap-1 border px-3.5 py-3 font-sans"
                      >
                        <p
                          class="text-sm leading-tight font-semibold"
                          :class="externalFailureResolved(po) ? 'text-adm-chip-warning' : 'text-adm-danger'"
                        >
                          {{ externalFailureResolved(po) ? '자동 실행 실패 · 수동 구매 완료' : '자동 실행 실패 · 수동 주문 필요' }}
                        </p>
                        <p class="text-adm-ink-2 text-adm-sm break-words" :title="po.externalRef.error">
                          {{ po.externalRef.error ?? '공급사 자동 실행을 완료하지 못했습니다.' }}
                        </p>
                        <p v-if="(po.externalRef.skippedNoSku ?? 0) > 0" class="text-adm-chip-warning text-adm-sm">SKU 없음 {{ po.externalRef.skippedNoSku }}행 제외</p>
                        <p v-if="externalFailureRetryable(po)">
                          <Button variant="adm-link" size="adm-inline-sm" :disabled="busy" @click="emit('external', po)">
                            자동 실행 재시도
                          </Button>
                        </p>
                      </div>
                      <span
                        v-if="po.externalRef.state === 'ok' && (po.externalRef.skippedNoSku ?? 0) > 0"
                        class="text-adm-chip-warning text-adm-sm self-center"
                      >SKU 없음 {{ po.externalRef.skippedNoSku }}행 제외</span>
                    </template>

                    <!-- 공급 부족(D31) · 대체발주로 회복한 품목 -->
                    <div
                      v-for="item in procurementItems(po)"
                      :key="`procurement-${String(item.poItemId)}`"
                      class="bg-background border-adm-card-line rounded-adm-card flex w-135.25 max-w-full flex-col gap-1 border px-3.5 py-3 font-sans"
                    >
                      <template v-if="item.shortage !== null">
                        <p class="text-adm-danger text-sm leading-tight font-semibold">
                          {{ item.mpn || '품번 미기재' }} · {{ BOM_PO_SHORTAGE_REASON_LABELS[item.shortage.reason] }} · 부족
                          {{ item.shortage.shortageQty.toLocaleString('ko-KR') }}개
                        </p>
                        <p class="text-adm-ink-2 text-adm-sm">
                          원 PO 공급 {{ item.shortage.suppliedQty.toLocaleString('ko-KR') }}/{{ item.qty.toLocaleString('ko-KR') }}개 · 실제 공급 금액
                          {{ smartbomFmtWon(item.shortage.suppliedAmount) }}
                        </p>
                        <p v-if="item.shortage.recovery !== null" class="text-adm-chip-success text-adm-sm font-medium">
                          → {{ item.shortage.recovery.partnerName }} 대체 PO #{{ item.shortage.recovery.poId }}
                          <template v-if="item.shortage.recovery.receivedAt !== null"> · 입고 완료</template>
                        </p>
                        <p v-else>
                          <Button variant="adm-danger" size="adm-xs" :disabled="busy" @click="emit('recover', po, item)">잔량 대체발주</Button>
                        </p>
                      </template>
                      <template v-else-if="item.recoverySource !== null">
                        <p class="text-adm-chip-info text-sm leading-tight font-semibold">{{ item.mpn || '품번 미기재' }} · 대체발주 {{ item.qty.toLocaleString('ko-KR') }}개</p>
                        <p class="text-adm-ink-2 text-adm-sm">{{ item.recoverySource.sourcePartnerName }} 공급 부족분 회복</p>
                      </template>
                    </div>
                  </div>
                </div>
              </TableCell>
            </TableRow>

            <PoShipmentRow v-if="hasShipRow(po) && po.shipment !== null" :po="po" :shipment="po.shipment" :quote-id="quoteId ?? ''" :colspan="colCount" />
            <PoExtrasRow :po="po" :colspan="colCount" />
          </template>
        </TableBody>
      </Table>
    </div>
  </AdmSection>
</template>
