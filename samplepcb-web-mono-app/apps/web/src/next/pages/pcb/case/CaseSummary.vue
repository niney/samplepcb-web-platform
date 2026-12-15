<script setup lang="ts">
import { computed } from 'vue';
import { ChevronRightIcon } from '@lucide/vue';
import { fmtKstDate } from '@sp/utils';
import icDownload from '@/assets/admin/case/ic-download.svg';
import icEdit from '@/assets/admin/case/ic-edit.svg';
import icOpenlink from '@/assets/admin/case/ic-openlink-14.svg';
import icOrder from '@/assets/admin/case/ic-order.svg';
import icQuote from '@/assets/admin/case/ic-quote.svg';
import icSpec from '@/assets/admin/case/ic-spec.svg';
import { downloadAdminFile } from '@/admin/useAdminQuotes';
import { fmtPcbAmount, pcbKrwSuffix, pcbMoneyWithSub } from '@/lib/pcb-money';
import { Button } from '@/next/components/ui/button';
import AdmSection from '@/next/components/common/AdmSection.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import type { BadgeVariant } from '@/next/components/common/badge-types';
import { pcbCategoryBadge } from '@/next/components/pcb/pcb-badges';
import { rateNote } from './case-core';
import OrderProgressBlock from './OrderProgressBlock.vue';
import { usePcbCaseContext } from './usePcbCase';

// '주문현황' 섹션 — 피그마 「02-1-1 PCB_진행현황 상세」(2026-12-06). 세 덩어리를 위아래로 쌓는다:
//   제작사양 — 한 줄 요약(제품군 알약 + 크기·층수·두께·재질·수량) + 거버 내려받기 · [사양 수정], 그 아래 전 항목 3열 표와
//             고객 요청 전문. 예전의 우측 곁판(고정·전문 보기)은 없앴다 — 항목이 늘 펼쳐져 있다(사용자 결정).
//   고객 견적 — ① 확정가 → ② 발송 단계 글 + 공급가액 · 부가세 · 확정 총액(강조 칸). 선정 원가는 마진을 보려고 총액 옆에 작게.
//   주문 현황 — 주문번호 · 주문일자(+상태 알약) · 결제 금액(강조 칸). 미수·입금확인·주문 취소·전하실 말씀·세부는 그럴 때만.
// 확정가(판매가)는 주문 후 불변 — 주문된 건에선 [확정가 수정]이 사라진다(D10).
// SMT 의뢰의 메탈마스크(docs/SMARTSMT_INTEGRATION.md §19)는 고객이 이 금액을 보지 않는다 — '고객 견적' 자리가 'SMT 견적 금액'(공급가 하나)이
// 되고 견적서 발송은 없다. 이미 주문된 의뢰면 고객 금액이 정해져 공급가를 더 고치지 않는다.
// 주문결제 목록에서 들어오면(피그마 「02-4-1」) 맨 위에 주문 진행현황(스텝퍼·PG·[상태 변경])이 하나 더 선다 — OrderProgressBlock.
// 발주·EQ 목록에서 들어오면(피그마 「02-4-1 PCB_PCB발주EQ 상세」) 제작사양 한 줄 + 고객 요청만 편다:
//   사양 표는 [PCB Spec]으로 그 자리에서 펴고 접는다(펼 때만 [사양 수정]), 고객 견적·주문 현황은 한 줄 + [펼치기]로 접는다
//   ([보내기]·[확정가 수정]은 펼쳤을 때만). 숨기지 않고 접는 까닭은 진입 접힘과 같다 — 같은 주소에서 내용이 사라져 보이지 않게.
const {
  detail,
  orderEntry,
  collapsed,
  expandSection,
  toggleSection,
  specFoldable,
  specId,
  specHeadline,
  specEntries,
  gerberFiles,
  specEditOpen,
  selectedRow,
  estimateSent,
  estimateSendState,
  estimateEnabled,
  estimateBlockedReason,
  estimateProjectId,
  openPriceModal,
  orderDisplayStatus,
  isCanceledItem,
  canConfirmReceipt,
  confirmReceipt,
  receipt,
  canReviewOrderCancel,
  cancelOrderOpen,
  orderDetailOpen,
  smtMask,
  smtMaskOrdered,
} = usePcbCaseContext();

const message = computed(() => {
  const m = detail.value?.message ?? null;
  return m === null || m.trim() === '' ? null : m;
});
const headlineText = computed(() => specHeadline.value.map((k) => `${k.value}${k.unit ?? ''}`).join(' · '));
/** 사양 항목을 세 열로 — 열마다 위에서 아래로 읽는다(시안의 세 열 상자). */
const specColumns = computed(() => {
  const all = specEntries.value;
  const per = Math.ceil(all.length / 3);
  return [all.slice(0, per), all.slice(per, per * 2), all.slice(per * 2)].filter((c) => c.length > 0);
});
// 단계 글의 '지금 할 일'은 파랑, 끝났으면 초록, 문제는 빨강 — 확정가가 없으면 ①이 지금 할 일이다.
const SEND_TONE: Record<string, string> = {
  success: 'text-adm-chip-success',
  danger: 'text-adm-danger',
  warning: 'text-adm-amount',
};
const sendToneClass = computed(() => SEND_TONE[estimateSendState.value.tone] ?? 'text-adm-amount');
const orderChip = computed<{ label: string; variant: BadgeVariant } | null>(() => {
  const o = detail.value?.order ?? null;
  if (o === null) return null;
  if (isCanceledItem(o.ctStatus) || o.odStatus === '취소') return { label: orderDisplayStatus.value, variant: 'secondary' };
  if (!o.isPaid) return { label: orderDisplayStatus.value === '주문' ? '입금 대기' : orderDisplayStatus.value, variant: 'warning' };
  return { label: orderDisplayStatus.value, variant: 'success' };
});
/** 메탈마스크의 등록된 공급가 — 등록 전(자동 견적가뿐이거나 없음)이면 null. */
const maskSupply = computed(() => (detail.value?.finalPrice == null ? null : (detail.value.priceAmounts?.supply ?? null)));
const maskPriceText = computed(() =>
  maskSupply.value !== null
    ? '이 값이 SMT 견적의 메탈마스크 제작 금액입니다.'
    : smtMaskOrdered.value
      ? 'SmartSMT 금액으로 주문됐습니다 — 공급가를 등록하지 않아도 됩니다.'
      : '등록 전 — SMT 견적은 SmartSMT 금액으로 계산하고, 그대로 보낼 수 있습니다.',
);
const openEstimate = (): void => {
  estimateProjectId.value = specId.value;
};
const specOpen = computed(() => !collapsed.value.has('spec'));
const moneyOpen = computed(() => !collapsed.value.has('money'));
/** 접힌 견적·주문 줄의 요약 — 확정 총액 · 주문번호(+상태). 펴지 않아도 '얼마에 팔았고 주문이 어디까지 왔나'는 읽힌다. */
const moneySummary = computed(() => {
  const d = detail.value;
  if (d === null) return '';
  const parts = [smtMask.value ? `공급가 ${fmtPcbAmount('KRW', maskSupply.value)}` : `확정 총액 ${fmtPcbAmount('KRW', d.finalPrice)}`];
  if (d.order !== null) parts.push(`주문 ${d.order.odId}`);
  return parts.join(' · ');
});
</script>

<template>
  <AdmSection v-if="detail !== null" title="주문현황">
    <template v-if="moneyOpen" #actions>
      <!-- 누르면 견적서가 열리고, 수신자를 확인한 뒤 그 안에서 보낸다(클릭 즉시 발송 아님). -->
      <Button
        v-if="!smtMask"
        variant="adm-soft"
        size="adm-xs"
        :disabled="!estimateEnabled"
        :title="estimateEnabled ? '견적서를 열어 수신자를 확인하고 발송합니다' : estimateBlockedReason"
        @click="openEstimate"
      >
        {{ estimateSent ? '다시 보내기' : '보내기' }}
      </Button>
      <Button
        v-if="detail.order === null"
        variant="adm-outline"
        size="adm-xs"
        :disabled="detail.cartState !== 'none' || detail.status !== 'active' || smtMaskOrdered"
        :title="smtMaskOrdered ? '이미 주문된 SMT 의뢰입니다 — 고객 금액이 정해져 공급가를 고치지 않습니다' : undefined"
        data-price-open
        @click="openPriceModal"
      >
        {{ smtMask ? '공급가' : '확정가' }} {{ detail.finalPrice === null ? '등록' : '수정' }}
      </Button>
    </template>

    <div class="flex flex-col gap-4 pt-2.5">
      <OrderProgressBlock v-if="orderEntry && detail.order !== null" />
      <!-- ── 제작사양 ─────────────────────────────────────────────────────────── -->
      <div class="flex flex-col gap-2.5">
        <div class="flex min-h-6 flex-wrap items-center gap-x-3.5 gap-y-2">
          <span class="font-noto text-adm-ink inline-flex items-center gap-1 text-sm leading-4 font-medium">
            <img :src="icSpec" alt="">
            제작사양
          </span>
          <div class="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
              <StatusChip variant="secondary">{{ pcbCategoryBadge(detail.category).label }}</StatusChip>
              <p class="text-adm-heading text-adm-md min-w-0 truncate font-sans" :title="headlineText">{{ headlineText }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <Button
                v-for="f in gerberFiles"
                :key="f.fileId"
                variant="adm-outline"
                size="adm-xs"
                class="max-w-80"
                :title="f.originFileName"
                @click="void downloadAdminFile(f.fileId, f.originFileName)"
              >
                <img :src="icDownload" alt="">
                <span class="truncate">{{ f.originFileName }}</span>
              </Button>
              <!-- 사양 수정 — 저장하면 서버가 재견적까지 한다. 발주된 건은 서버가 409. 표를 접어 둔 동안은 고칠 대상이 안 보여 숨긴다. -->
              <Button v-if="specOpen" variant="adm-outline" size="adm-xs" @click="specEditOpen = true">
                <img :src="icEdit" alt="">
                사양 수정
              </Button>
              <Button
                v-if="specFoldable"
                variant="adm-soft"
                size="adm-xs"
                :aria-expanded="specOpen"
                :title="specOpen ? '사양 전 항목 접기' : '사양 전 항목 펼치기'"
                data-spec-toggle
                @click="toggleSection('spec')"
              >
                <img :src="icOpenlink" alt="">
                {{ smtMask ? '전 항목' : 'PCB Spec' }}
              </Button>
            </div>
          </div>
        </div>

        <div>
          <!-- 값은 거버 화면의 선택지 표시명, 저장 원문은 title 로 남긴다(협력사에 넘어가는 값). -->
          <div v-if="specOpen" class="bg-adm-panel border-adm-line-strong border-t" data-spec-table>
            <div v-if="specColumns.length > 0" class="grid grid-cols-1 lg:grid-cols-3">
              <dl
                v-for="(col, ci) in specColumns"
                :key="ci"
                class="border-adm-line-strong flex flex-col border-b"
                :class="ci === 2 ? 'pr-6 pl-7.5' : 'pr-7.5 pl-6'"
              >
                <div
                  v-for="(entry, i) in col"
                  :key="entry.key"
                  class="text-adm-md flex h-11 items-center justify-between gap-4 font-sans"
                  :class="i < col.length - 1 ? 'border-adm-line border-b' : ''"
                >
                  <dt class="text-adm-strong shrink-0 font-medium">{{ entry.label }}</dt>
                  <dd class="text-adm-ink-2 min-w-0 truncate tabular-nums" :title="`${entry.display} (저장값 ${entry.value})`">{{ entry.display }}</dd>
                </div>
              </dl>
            </div>
            <p v-else class="border-adm-line-strong text-adm-ink-4 font-noto border-b px-6 py-4 text-sm">
              사양 항목이 없는 견적입니다 — 수동으로 접수된 건입니다. 고객 요청과 첨부 파일로 검토하세요.
            </p>
          </div>
          <div
            v-if="message !== null"
            class="border-adm-line-strong font-noto flex min-h-16.5 flex-col justify-center gap-0.5 border-b px-3 py-2.5"
            :class="specOpen ? '' : 'border-t'"
          >
            <p class="text-adm-ink-4 text-adm-sm leading-4">{{ smtMask ? '요청사항' : '고객 요청' }}</p>
            <p class="text-adm-ink text-sm break-words whitespace-pre-wrap">{{ message }}</p>
          </div>
        </div>
      </div>

      <!-- ── 고객 견적·주문 접힘(발주·EQ 진입) — 한 줄 요약 + [펼치기]. 주문 상태·미수는 접혀 있어도 알약으로 남긴다. ── -->
      <div v-if="!moneyOpen" class="flex min-h-6 flex-wrap items-center justify-between gap-2" data-money-collapsed>
        <div class="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1">
          <span class="font-noto text-adm-ink inline-flex items-start gap-1 text-sm leading-4 font-medium">
            <img :src="icQuote" alt="">
            {{ smtMask ? 'SMT 견적 금액' : '고객 견적·주문' }}
          </span>
          <span class="text-adm-ink-2 text-adm-sm font-sans tabular-nums">{{ moneySummary }}</span>
          <StatusChip v-if="orderChip !== null" :variant="orderChip.variant">{{ orderChip.label }}</StatusChip>
          <StatusChip v-if="detail.order !== null && detail.order.misu !== 0" :variant="detail.order.misu > 0 ? 'danger' : 'warning'">
            {{ detail.order.misu > 0 ? '미수금' : '과입금' }} {{ fmtPcbAmount('KRW', Math.abs(detail.order.misu)) }}
          </StatusChip>
        </div>
        <Button variant="adm-outline" size="adm-xs" data-money-expand @click="expandSection('money')">
          <ChevronRightIcon class="size-3.5" />
          펼치기
        </Button>
      </div>

      <!-- ── SMT 견적 금액(메탈마스크, §19) — 공급가 하나. 간접비·이윤·부가세는 SMT 견적이 따로 붙인다. ── -->
      <div v-else-if="smtMask" class="flex flex-col gap-2.5" data-mask-price>
        <div class="flex flex-wrap items-center gap-x-3.5">
          <span class="font-noto text-adm-ink inline-flex items-start gap-1 text-sm leading-4 font-medium">
            <img :src="icQuote" alt="">
            SMT 견적 금액
          </span>
          <p class="font-noto text-adm-tab-ink text-sm leading-6 font-medium">{{ maskPriceText }}</p>
        </div>
        <div class="border-adm-line-mid font-noto flex flex-wrap items-stretch border-y">
          <div class="bg-adm-highlight flex h-20 w-43.5 flex-col items-end justify-center gap-2.5 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">공급가 (VAT 별도)</p>
            <p
              class="text-xl leading-5 font-black tabular-nums"
              :class="maskSupply === null ? 'text-adm-ink-5' : 'text-adm-amount'"
              data-mask-supply
            >
              {{ fmtPcbAmount('KRW', maskSupply) }}
            </p>
          </div>
          <div v-if="selectedRow !== null" class="flex h-20 flex-col justify-center gap-3 px-3">
            <p class="text-adm-ink-4 text-adm-sm leading-4">선정 원가</p>
            <p class="text-adm-ink text-sm leading-5 font-medium whitespace-nowrap tabular-nums">
              {{ pcbMoneyWithSub(selectedRow.currency, selectedRow.priceOriginal, selectedRow.subCurrency, selectedRow.subPriceOriginal)
              }}{{ pcbKrwSuffix(selectedRow.currency, selectedRow.krwAmount)
              }}<span class="text-adm-ink-4 text-xs font-normal">{{
                rateNote(selectedRow.currency, selectedRow.krwAmount, selectedRow.exchangeRate, '선정 시점')
              }}</span>
            </p>
          </div>
        </div>
      </div>

      <template v-else>
        <!-- ── 고객 견적 — ① 확정 → ② 발송. 확정가만 등록하고 끝내면 고객은 아무것도 모른다(자동 발송 없음). ── -->
        <div class="flex flex-col gap-2.5">
          <div class="flex flex-wrap items-center gap-x-3.5">
            <span class="font-noto text-adm-ink inline-flex items-start gap-1 text-sm leading-4 font-medium">
              <img :src="icQuote" alt="">
              고객 견적
            </span>
            <p class="font-noto text-adm-tab-ink text-sm leading-6 font-medium" :title="estimateSendState.title">
              <template v-if="detail.finalPrice === null">
                <b class="text-adm-amount font-bold">1. 확정가</b> → <span class="text-adm-ink-5">2. 발송</span>
              </template>
              <template v-else>
                1. 확정가 → <b class="font-bold" :class="sendToneClass">2. {{ estimateSendState.label }}</b>
              </template>
            </p>
          </div>
          <div class="border-adm-line-mid font-noto flex flex-wrap items-stretch border-y">
            <div class="flex h-20 w-43.5 flex-col justify-center gap-3 px-3 text-right">
              <p class="text-adm-ink-4 text-adm-sm leading-4">공급가액</p>
              <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ fmtPcbAmount('KRW', detail.priceAmounts?.supply ?? null) }}</p>
            </div>
            <div class="flex h-20 w-43.5 flex-col justify-center gap-3 px-3 text-right">
              <p class="text-adm-ink-4 text-adm-sm leading-4">부가세</p>
              <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ fmtPcbAmount('KRW', detail.priceAmounts?.vat ?? null) }}</p>
            </div>
            <div class="bg-adm-highlight flex h-20 w-43.5 flex-col items-end justify-center gap-2.5 px-3 text-right">
              <p class="text-adm-ink-4 text-adm-sm leading-4">확정 총액 (VAT 포함)</p>
              <p
                class="text-xl leading-5 font-black tabular-nums"
                :class="detail.finalPrice === null ? 'text-adm-ink-5' : 'text-adm-amount'"
              >
                {{ fmtPcbAmount('KRW', detail.finalPrice) }}
              </p>
            </div>
            <!-- 확정가 옆에 원가를 세우는 자리 — 이 둘만은 나란히 봐야 마진이 보인다. -->
            <div v-if="selectedRow !== null" class="flex h-20 flex-col justify-center gap-3 px-3">
              <p class="text-adm-ink-4 text-adm-sm leading-4">선정 원가</p>
              <p class="text-adm-ink text-sm leading-5 font-medium whitespace-nowrap tabular-nums">
                {{ pcbMoneyWithSub(selectedRow.currency, selectedRow.priceOriginal, selectedRow.subCurrency, selectedRow.subPriceOriginal)
                }}{{ pcbKrwSuffix(selectedRow.currency, selectedRow.krwAmount)
                }}<span class="text-adm-ink-4 text-xs font-normal">{{
                  rateNote(selectedRow.currency, selectedRow.krwAmount, selectedRow.exchangeRate, '선정 시점')
                }}</span>
              </p>
            </div>
          </div>
          <p v-if="detail.order === null && detail.finalPrice === null" class="text-adm-ink-4 font-noto text-xs">
            확정가를 등록해야 고객이 주문할 수 있습니다(견적 확정). 협력사 [선정] 대화상자에서 마진을 더해 함께 등록할 수
            있고, 여기서는 등록된 확정가를 수정합니다.
          </p>
        </div>

        <!-- ── 주문 현황 — od read-only 파생. 레거시 이관 주문 이력 열람의 정위치. ────────────── -->
        <div v-if="detail.order !== null" class="flex flex-col gap-2.5">
          <div class="flex min-h-6 flex-wrap items-center gap-x-5 gap-y-2">
            <span class="font-noto text-adm-ink inline-flex items-center gap-1 text-sm leading-4 font-medium">
              <span class="flex size-3.5 shrink-0 items-center justify-center"><img :src="icOrder" alt=""></span>
              주문 현황
            </span>
            <div class="flex flex-wrap items-center gap-2">
              <!-- 미수·과입금은 금액 칸에 섞지 않는다 — 다른 숫자와 같은 무게로 읽혀 놓친다. -->
              <StatusChip v-if="detail.order.misu !== 0" :variant="detail.order.misu > 0 ? 'danger' : 'warning'">
                {{ detail.order.misu > 0 ? '미수금' : '과입금' }} {{ fmtPcbAmount('KRW', Math.abs(detail.order.misu)) }}
              </StatusChip>
              <!-- 미입금이면 여기서 바로 처리 — 아래 발주 패널이 결제 게이트(NOT_PAID)로 막히기 때문. -->
              <Button
                v-if="canConfirmReceipt"
                variant="adm-primary"
                size="adm-xs"
                :disabled="receipt.isPending.value"
                @click="void confirmReceipt()"
              >
                입금확인
              </Button>
              <Button v-if="canReviewOrderCancel" variant="adm-outline" size="adm-xs" @click="cancelOrderOpen = true">주문 취소</Button>
              <!-- 세액·포인트·환불은 줄에 다 못 담는다. 실측상 대부분 0이라 접고, 값이 있으면 여기서 편다. -->
              <Button variant="adm-outline" size="adm-xs" :aria-expanded="orderDetailOpen" @click="orderDetailOpen = !orderDetailOpen">
                세부 {{ orderDetailOpen ? '접기' : '보기' }}
              </Button>
            </div>
          </div>
          <div class="border-adm-line-mid font-noto flex flex-wrap items-stretch border-y">
            <div class="flex h-20 min-w-43.5 flex-col justify-center gap-3 px-3">
              <p class="text-adm-ink-4 text-adm-sm leading-4">주문 번호</p>
              <p class="text-adm-ink text-sm leading-5 font-bold whitespace-nowrap tabular-nums">{{ detail.order.odId }}</p>
            </div>
            <div class="flex h-20 min-w-43.5 flex-col justify-center gap-3 px-3">
              <p class="text-adm-ink-4 text-adm-sm leading-4">주문 일자</p>
              <div class="flex items-center gap-2">
                <p class="text-adm-ink text-sm leading-5 whitespace-nowrap tabular-nums">{{ fmtKstDate(detail.order.orderedAt) }}</p>
                <StatusChip v-if="orderChip !== null" :variant="orderChip.variant">{{ orderChip.label }}</StatusChip>
              </div>
            </div>
            <div class="bg-adm-highlight flex h-20 w-43.5 flex-col items-end justify-center gap-2.5 px-3 text-right">
              <p class="text-adm-ink-4 text-adm-sm leading-4">결제 금액 (VAT 포함)</p>
              <p class="text-adm-amount text-xl leading-5 font-black tabular-nums">{{ fmtPcbAmount('KRW', detail.order.lineAmount) }}</p>
            </div>
            <!-- 한 주문에 PCB 가 여럿이면 이 PCB 금액과 주문 전체가 다르다 — 그때만 전체를 옆에 둔다. -->
            <div v-if="detail.order.orderPcbCount > 1" class="flex h-20 flex-col justify-center gap-3 px-3">
              <p class="text-adm-ink-4 text-adm-sm leading-4">주문 전체 결제대상 (PCB {{ detail.order.orderPcbCount }}건)</p>
              <p class="text-adm-ink-2 text-base leading-5 font-bold whitespace-nowrap tabular-nums">{{ fmtPcbAmount('KRW', detail.order.orderPrice) }}</p>
            </div>
          </div>
          <!-- 견적 접수 때의 고객 요청과 다른, 주문서의 전하실 말씀(od_memo) — 세부 접기 밖에 항상 보인다. -->
          <div
            v-if="detail.order.memo.trim() !== ''"
            class="border-adm-line-strong font-noto flex flex-col justify-center gap-0.5 border-b px-3 py-2.5"
          >
            <p class="text-adm-chip-warning text-adm-sm leading-4 font-medium">전하실 말씀</p>
            <p class="text-adm-ink text-sm break-words whitespace-pre-wrap">{{ detail.order.memo }}</p>
          </div>
          <p v-if="!detail.order.isPaid && !canConfirmReceipt" class="text-adm-chip-warning font-noto text-xs">
            미입금 주문입니다 — 무통장 외 결제수단은 통합 관리 주문내역에서 처리하세요.
          </p>
          <dl
            v-if="orderDetailOpen"
            class="bg-adm-highlight font-noto text-adm-ink grid grid-cols-2 gap-x-6 gap-y-1 px-3 py-3 text-xs sm:grid-cols-4"
          >
            <div class="flex justify-between gap-2">
              <dt class="text-adm-ink-4">공급가액</dt>
              <dd class="tabular-nums">{{ fmtPcbAmount('KRW', detail.order.taxAmounts.supply) }}</dd>
            </div>
            <div class="flex justify-between gap-2">
              <dt class="text-adm-ink-4">부가세</dt>
              <dd class="tabular-nums">{{ fmtPcbAmount('KRW', detail.order.taxAmounts.vat) }}</dd>
            </div>
            <div v-if="detail.order.taxAmounts.taxFree > 0" class="flex justify-between gap-2">
              <dt class="text-adm-ink-4">비과세액</dt>
              <dd class="tabular-nums">{{ fmtPcbAmount('KRW', detail.order.taxAmounts.taxFree) }}</dd>
            </div>
            <div v-if="detail.order.receiptPoint !== 0" class="flex justify-between gap-2">
              <dt class="text-adm-ink-4">사용 포인트</dt>
              <dd class="tabular-nums">{{ fmtPcbAmount('KRW', detail.order.receiptPoint) }}</dd>
            </div>
            <div v-if="detail.order.refundPrice !== 0" class="flex justify-between gap-2">
              <dt class="text-adm-ink-4">환불 누계</dt>
              <dd class="text-adm-danger tabular-nums">-{{ fmtPcbAmount('KRW', detail.order.refundPrice) }}</dd>
            </div>
            <div v-if="detail.order.receiptPoint !== 0 || detail.order.refundPrice !== 0" class="flex justify-between gap-2">
              <dt class="font-medium">순결제액</dt>
              <dd class="text-adm-chip-success font-medium tabular-nums">{{ fmtPcbAmount('KRW', detail.order.netReceipt) }}</dd>
            </div>
            <p class="text-adm-ink-4 col-span-full pt-0.5">세액은 주문 전체에 저장된 영카트 실제 값 기준입니다.</p>
          </dl>
        </div>
      </template>
    </div>
  </AdmSection>
</template>
