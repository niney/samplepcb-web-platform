<script setup lang="ts">
import { computed } from 'vue';
import { PCB_PO_STATUS_LABELS, SHIPMENT_TRANSPORT_LABELS, type AdminPcbPoViewType } from '@sp/api-contract';
import { fmtKstDate } from '@sp/utils';
import { fmtPcbAmount, pcbKrwSuffix, pcbMoneyWithSub } from '@/lib/pcb-money';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { TableCell, TableRow } from '@/next/components/ui/table';
import ChildPoRow from './ChildPoRow.vue';
import PoActionsCell from './PoActionsCell.vue';
import PoEqBand from './PoEqBand.vue';
import ShipmentRow from './ShipmentRow.vue';
import { pcbPoStatusVariant as poStatusVariant } from '@/next/components/pcb/pcb-badges';
import { pcbEqReworkBadge } from '@/next/components/pcb/pos/pos-badges';
import { dateOnly, rateNote } from './case-core';
import { usePcbCaseContext } from './usePcbCase';

// 발주서 한 건 — 본행 + EQ 줄(파일·고객 확인·판정을 요청 회차로) + 선적 줄(대표 발주 아래 1줄, 묶음 포함) + MD 하위 발주 요약 줄.
const props = defineProps<{ po: AdminPcbPoViewType }>();

const { poRework, poReopenAuthor, isPoOverdue, shipRowsOf, childPosOf, showEqBand, shipEntry, shipmentByPo } = usePcbCaseContext();

// 발주접수로 돌아온 이유 — 관리자 반려(우리가 돌려보냄) 또는 협력사 추가 EQ 요청(승인 뒤 협력사가 다시 연 것, D20 후속).
const rework = computed(() => poRework(props.po));
const reworkBadge = computed(() => (rework.value === null ? null : pcbEqReworkBadge(props.po.track, rework.value.kind)));

// ── 선적·배송 진입(피그마 「02-4-1 PCB_PCB선적배송 상세」) — 납기 대신 이 발주가 실린 선적의 운송사 · 선적일 · 입고일 ──
const shipment = computed(() => shipmentByPo.value.get(props.po.poId) ?? null);
/** 시안 「항공·DHL」 — 운송수단(국제만 박제) · 운송회사. 둘 다 없으면 —. */
const carrierLabel = computed(() => {
  const s = shipment.value;
  if (s === null) return '—';
  const parts = [s.transport === null ? '' : SHIPMENT_TRANSPORT_LABELS[s.transport], s.carrier ?? ''].filter((p) => p !== '');
  return parts.length === 0 ? '—' : parts.join('·');
});
/** 선적일 — 실제로 선적한 날. 아직이면 협력사가 정한 출고예정일을 흐리게 '예정'으로. */
const shipDay = computed<{ text: string; planned: boolean }>(() => {
  const s = shipment.value;
  if (s === null) return { text: '—', planned: false };
  if (s.shippedAt !== null) return { text: dateOnly(s.shippedAt), planned: false };
  if (s.shipDate !== null) return { text: `${fmtKstDate(s.shipDate)} 예정`, planned: true };
  return { text: '—', planned: false };
});
// EQ 가 끝난 발주(eq_done 이후)는 선적 단계에서 볼 일이 없다 — 시안대로 EQ 줄을 뺀다. 아직 열린 EQ 는 그대로 둔다.
const EQ_FINISHED: readonly string[] = ['eq_done', 'producing', 'produced'];
const eqBandVisible = computed(() => showEqBand(props.po) && !(shipEntry.value && EQ_FINISHED.includes(props.po.status)));
</script>

<template>
  <!-- EQ 승인요청 = 관리자 차례 — 행을 강조해 표에서 먼저 눈에 걸리게 한다(바로 아래 EQ 줄도 같이 강조된다). -->
  <TableRow :data-state="po.status === 'eq_requested' ? 'selected' : undefined" class="h-12.5" data-po-row>
    <!-- 협력사 이름은 줄바꿈 금지 — 옆 칸의 긴 결제조건이 폭을 가져가면 이 칸이 0폭으로 붕괴한다 -->
    <TableCell class="whitespace-nowrap">
      <div class="py-2">
        <p class="flex items-center gap-1.5 text-sm">
          {{ po.partnerName }}
          <StatusChip v-if="po.reorderRound > 0" variant="danger">{{ po.reorderRound }}차</StatusChip>
        </p>
        <p v-if="po.eqDelegatePoId !== null" class="text-adm-link text-xs">
          MD 경유 — {{ po.track === 'stencil' ? '확인은' : 'EQ는' }} 하위에서 진행(자동 반영)
        </p>
        <p v-else-if="po.eqBlocked" class="text-adm-chip-warning text-xs">
          MD 하위 발주 대기 — 발주되면 {{ po.track === 'stencil' ? '확인 절차' : 'EQ' }} 시작
        </p>
        <p v-else-if="po.fulfillmentMode === 'self'" class="text-adm-ink-4 text-xs">
          직접 제작 — 이 발주서에서 {{ po.track === 'stencil' ? '확인·생산' : 'EQ·생산' }} 진행
        </p>
        <!-- 계정 없는 조직 — 기다려도 오지 않는다. 대행이 필요하다는 신호를 이름 밑에 둔다(어느 줄이 대행
             몫인지부터 읽혀야 한다). -->
        <p
          v-if="!po.partnerHasPortal"
          class="text-adm-chip-warning text-xs font-medium"
          :title="`이 조직에는 포털 연결 계정이 없습니다 — ${po.track === 'stencil' ? '확인' : 'EQ'}·생산·선적을 관리자가 대행해야 진행됩니다(견적 회신은 매직링크로 협력사가 직접 합니다).`"
        >
          포털 계정 없음 — 대행 필요
        </p>
      </div>
    </TableCell>
    <TableCell>
      <span class="flex w-25 flex-wrap items-center justify-center gap-1">
        <StatusChip :variant="poStatusVariant(po.status)">{{ PCB_PO_STATUS_LABELS[po.track][po.status] }}</StatusChip>
        <!-- 반려하거나 협력사가 추가 EQ 를 요청하면 상태가 issued 로 돌아가 '발주접수'만 남는다 — 방금 돌아온 건과
             발주 직후인 건이 같아진다. 워크큐와 같은 문구로 갈라 주고(반려=문제색 · 추가 EQ 요청=주의색), 사유를 함께 보여 준다. -->
        <StatusChip v-if="po.status === 'issued' && rework !== null && reworkBadge !== null" :variant="reworkBadge.variant" data-eq-rework-badge>
          {{ reworkBadge.label }} {{ fmtKstDate(rework.at) }}
        </StatusChip>
      </span>
      <!-- 사유 — 반려는 내가 쓴 말, 추가 EQ 요청은 협력사가 쓴 말(누구 말인지 색과 머리말로 가른다). 전문은 바로 아래
           EQ 줄이 잘리지 않게 보이므로, 여기서는 EQ 줄이 없는 행(위임·차단 발주)에서만 줄여서 남긴다. -->
      <p
        v-if="!showEqBand(po) && rework !== null && rework.note !== '' && (po.status === 'issued' || po.status === 'eq_requested')"
        class="mt-1 max-w-52 truncate text-xs"
        :class="rework.kind === 'reopen' ? 'text-adm-chip-warning' : 'text-adm-danger'"
        :title="rework.kind === 'reopen' ? `추가 EQ 요청 사유(${poReopenAuthor(po, rework)}): ${rework.note}` : rework.note"
        data-eq-rework-note
      >
        <template v-if="rework.kind === 'reopen'">{{ poReopenAuthor(po, rework) }}: </template>“{{ rework.note }}”
      </p>
    </TableCell>
    <TableCell class="leading-4 whitespace-nowrap tabular-nums">
      <span class="text-sm font-bold">{{ pcbMoneyWithSub(po.currency, po.priceOriginal, po.subCurrency, po.subPriceOriginal) }}</span>
      <span class="text-adm-ink-4 ml-1 text-xs">
        {{ pcbKrwSuffix(po.currency, po.krwAmount) }}{{ rateNote(po.currency, po.krwAmount, po.exchangeRate, '발주 시점') }}
      </span>
    </TableCell>
    <!-- 조건 문자열은 길다(예: '50% PRE-PAID / 50% BEFORE SHIPMENT') — 잘라서 제목으로 넘기고 폭을 고정한다. -->
    <TableCell class="max-w-56 text-sm leading-4">
      <p v-if="po.paymentTerms !== null" class="text-adm-ink-3 truncate text-xs" :title="po.paymentTerms">{{ po.paymentTerms }}</p>
      <p v-if="po.remittanceDueOn !== null" class="text-adm-link mt-0.5 text-xs font-medium">송금 예정 {{ fmtKstDate(po.remittanceDueOn) }}</p>
      <!-- 초록 알약 하나로는 부분 송금과 완납이 같아 보인다 — 금액으로 말한다 -->
      <p v-if="po.remittance.count > 0" class="mt-0.5">
        <StatusChip
          :variant="po.remittance.balance > 0.005 ? 'warning' : 'success'"
          :title="`최근 송금 ${dateOnly(po.remittedAt)} · ${String(po.remittance.count)}회`"
        >
          송금 {{ fmtPcbAmount(po.currency, po.remittance.paidAmount) }}/{{ fmtPcbAmount(po.currency, po.priceOriginal) }}
          <template v-if="po.remittance.balance > 0.005"> · 잔액 {{ fmtPcbAmount(po.currency, po.remittance.balance) }}</template>
          <template v-else-if="po.remittance.balance < -0.005"> · 과지급 {{ fmtPcbAmount(po.currency, -po.remittance.balance) }}</template>
        </StatusChip>
      </p>
      <p v-else>송금 전</p>
    </TableCell>
    <template v-if="shipEntry">
      <TableCell class="text-adm-ink-2 text-sm leading-4 whitespace-nowrap" data-ship-carrier>{{ carrierLabel }}</TableCell>
      <TableCell class="text-sm leading-4 whitespace-nowrap" :class="shipDay.planned ? 'text-adm-ink-4' : 'text-adm-ink-2'" data-ship-day>
        {{ shipDay.text }}
      </TableCell>
      <TableCell class="text-adm-ink-2 text-sm leading-4 whitespace-nowrap" data-ship-received>{{ dateOnly(shipment?.receivedAt ?? null) }}</TableCell>
    </template>
    <!-- 납기 경과는 큐와 같은 규칙(계약 isPcbDeliveryOverdue)으로 말한다 -->
    <TableCell v-else class="text-sm leading-4 whitespace-nowrap" :class="isPoOverdue(po) ? 'text-adm-danger font-medium' : 'text-adm-ink-2'">
      {{ dateOnly(po.deliveryDate) }}
      <StatusChip v-if="isPoOverdue(po)" variant="danger" title="납기일이 지났는데 아직 생산완료가 아닙니다.">납기 초과</StatusChip>
    </TableCell>
    <TableCell>
      <PoActionsCell :po="po" />
    </TableCell>
  </TableRow>
  <PoEqBand v-if="eqBandVisible" :po="po" />
  <ShipmentRow v-for="s in shipRowsOf(po.poId)" :key="`ship-${String(s.shipmentId)}`" :po="po" :shipment="s" />
  <ChildPoRow v-if="childPosOf(po).length > 0" :po="po" />
</template>
