<script setup lang="ts">
import { computed } from 'vue';
import { fmtKstDate } from '@sp/utils';
import icDownload from '@/assets/admin/case/ic-download.svg';
import icOrder from '@/assets/admin/case/ic-order.svg';
import icProgress from '@/assets/admin/case/ic-progress.svg';
import icQuote from '@/assets/admin/case/ic-quote.svg';
import icSpec from '@/assets/admin/case/ic-spec.svg';
import icStepDone from '@/assets/admin/case/ic-step-done.svg';
import { smartbomFmtDate, smartbomFmtWon } from '@/admin/smartbom';
import AdmSection from '@/next/components/common/AdmSection.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import type { BadgeVariant } from '@/next/components/common/badge-types';
import { STEP_CHIP_LABELS, smartbomQuoteStatusBadge } from '@/next/components/smartbom/smartbom-badges';
import { Button } from '@/next/components/ui/button';
import { useSmartbomCaseContext } from './useSmartbomCase';

// '주문현황' 섹션 — 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」(324:3953, 2026-12-10). 네 덩어리를 위아래로 쌓는다:
//   진행현황 — 견적 상태 알약 · 결제수단 + 12단계 스텝퍼(지난=초록 체크, 지금=파란 원, 남은=회청 테두리).
//              단계 이름은 진행현황 목록의 '현재 단계' 알약과 같은 짧은 이름이다(목록 '5. 견적서 발송' ↔ 상세 '견적서 발송').
//              주문이 취소되면 지금 단계를 빨강으로 바꾸고 '주문 취소 · 재주문 대기'로 읽는다(e2e journey-bom-reorder E04).
//   주문 내역 — 세트·예비 + [원본 BOM 다운로드], 아래 고객 요청(견적 신청 때 남긴 메모 — 시안의 '고객 요청' 칸).
//   고객 견적 — 주문 내역 · 부품 합계 · 부가세 · 예상(확정이면 확정) 총액(VAT 포함, 강조 칸). 운송료·관리비가 있으면
//              그 칸을 하나 더 세운다 — 시안은 0원인 건이라 칸이 없지만, 빼면 부품 합계 + 부가세가 총액과 맞지 않는다.
//   주문 현황 — 주문 번호 · 주문 일자(+상태 알약) · 결제 금액(이 BOM 줄의 주문 시점 금액, 강조 칸). 주문이 있을 때만.
// 견적요청 상태의 첫 행동(검토 시작)은 스텝퍼 바로 아래에 둔다 — 이후 RFQ·품목 검토가 열리는 순서를 화면에서도
// 서버 상태 머신(requested→reviewing)과 같게 보장한다.
// 목록에서 들어오면(?from=) 그 목록의 상세 시안(02-2-1 ~ 02-6-1)대로 덩어리를 고른다 — case-core 의 orderBlocks.
//   견적관리 = 스텝퍼 없이 · 발주·부품 확인 = 주문 내역만 · 선적·배송 = 스텝퍼 + 주문 내역 · 주문·결제 = 전부.
const { detail, currentStep, orderCanceled, downloadOriginal, patch, saveReview, orderBlocks } = useSmartbomCaseContext();

const statusChip = computed(() => (detail.value === null ? null : smartbomQuoteStatusBadge(detail.value.status)));

const stepState = (step: number): 'done' | 'current' | 'todo' =>
  step < currentStep.value ? 'done' : step === currentStep.value ? 'current' : 'todo';

/** 고객 견적 칸 — 확정가가 있으면 확정, 없으면 예상. 금액은 모두 VAT 별도 저장이라 부가세는 화면에서 셈한다(견적서와 같은 반올림). */
const money = computed(() => {
  const d = detail.value;
  if (d === null) return null;
  const confirmed = d.confirmedTotal !== null;
  const base = d.confirmedTotal ?? d.finalTotal;
  const fees = confirmed
    ? (d.confirmedShippingFee ?? 0) + (d.confirmedManagementFee ?? 0)
    : d.shippingFee + d.managementFee;
  const total = Math.round(base * 1.1);
  return { confirmed, fees, vat: total - base, total };
});

const orderChip = computed<{ label: string; variant: BadgeVariant } | null>(() => {
  const info = detail.value?.orderInfo ?? null;
  if (info === null) return null;
  if (detail.value?.orderState === 'canceled') return { label: info.ctStatus, variant: 'secondary' };
  if (!info.isPaid) return { label: info.odStatus === '주문' ? '입금 대기' : info.odStatus, variant: 'warning' };
  return { label: info.odStatus, variant: 'success' };
});
</script>

<template>
  <AdmSection v-if="detail !== null" title="주문현황">
    <div class="flex flex-col gap-4 pt-2.75">
      <!-- ── 진행현황 ─────────────────────────────────────────────────────────── -->
      <div v-if="orderBlocks.progress" class="flex flex-col gap-1" data-smartbom-progress>
        <div class="flex min-h-8.25 flex-wrap items-center gap-x-4 gap-y-1 py-1">
          <span class="text-adm-strong text-adm-md flex items-center gap-1 font-sans font-medium">
            <img :src="icProgress" alt="">
            진행현황
          </span>
          <span class="flex flex-wrap items-center gap-2">
            <StatusChip v-if="statusChip !== null" :variant="statusChip.variant">{{ statusChip.label }}</StatusChip>
            <StatusChip v-if="orderCanceled" variant="danger" role="status">주문 취소 · 확정 견적 유지 · 고객 재주문 대기</StatusChip>
            <span v-if="detail.orderInfo !== null && detail.orderInfo.settleCase !== ''" class="text-adm-ink-2 text-adm-sm font-sans">
              {{ detail.orderInfo.settleCase }}
            </span>
          </span>
        </div>
        <div class="border-adm-line-strong rounded-adm-box border">
          <ol class="flex flex-wrap items-start gap-3 py-2.5 pr-2.5 pl-5" aria-label="12단계 진행 현황">
            <template v-for="(label, idx) in STEP_CHIP_LABELS" :key="label">
              <li
                class="flex min-w-6 flex-col items-center gap-0.5"
                :data-smartbom-step="idx + 1"
                :aria-current="stepState(idx + 1) === 'current' ? 'step' : undefined"
              >
                <img v-if="stepState(idx + 1) === 'done'" :src="icStepDone" alt="완료" class="size-6">
                <span
                  v-else
                  class="text-adm-sm flex size-6 items-center justify-center rounded-full font-sans leading-normal font-bold"
                  :class="
                    stepState(idx + 1) === 'current'
                      ? orderCanceled
                        ? 'bg-adm-danger text-adm-primary-foreground'
                        : 'bg-adm-step-current text-adm-primary-foreground'
                      : 'border-adm-step-todo text-adm-step-todo border-2'
                  "
                >
                  {{ idx + 1 }}
                </span>
                <span
                  class="font-sans text-xs leading-5 whitespace-nowrap"
                  :class="
                    stepState(idx + 1) !== 'current'
                      ? 'text-adm-ink'
                      : orderCanceled
                        ? 'text-adm-danger font-bold'
                        : 'text-adm-link font-bold'
                  "
                >
                  {{ stepState(idx + 1) === 'current' && orderCanceled ? '주문 취소 · 재주문 대기' : label }}
                </span>
              </li>
              <li v-if="idx < STEP_CHIP_LABELS.length - 1" aria-hidden="true" class="w-3 shrink-0 pt-2.75">
                <span
                  class="block h-0.75 rounded-full"
                  :class="stepState(idx + 1) === 'done' ? 'bg-adm-step-done' : 'bg-adm-step-todo'"
                />
              </li>
            </template>
          </ol>
        </div>
      </div>

      <div
        v-if="detail.status === 'requested'"
        class="bg-adm-chip-warning-soft flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md px-3 py-2.5 font-sans"
        aria-label="다음 작업"
      >
        <p class="text-adm-ink text-sm font-bold">다음 작업 · 검토 시작</p>
        <p class="text-adm-ink-2 text-adm-sm min-w-0 flex-1">
          검토를 시작하면 품목 확인과 협력사 견적요청을 순서대로 진행할 수 있습니다.
        </p>
        <Button variant="adm-primary" size="adm-xs" :disabled="patch.isPending.value" @click="void saveReview('reviewing')">
          {{ patch.isPending.value ? '시작 중…' : '검토 시작' }}
        </Button>
      </div>

      <!-- ── 주문 내역 ─────────────────────────────────────────────────────────── -->
      <div class="flex flex-col gap-2.5">
        <div class="flex min-h-6 flex-wrap items-center gap-x-3.5 gap-y-2">
          <span class="text-adm-ink text-adm-md inline-flex items-center gap-1 font-sans leading-4 font-medium">
            <img :src="icSpec" alt="">
            주문 내역
          </span>
          <div class="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 flex-wrap items-center gap-2 font-sans">
              <p class="text-adm-ink text-adm-md leading-5 tabular-nums">세트 {{ detail.setQty }}·예비 {{ detail.spareQty }}</p>
              <StatusChip v-if="detail.uncostedCount > 0" variant="warning" title="구매 조건이 없거나 환산하지 못해 금액이 빠진 품목">
                미산정 {{ detail.uncostedCount }}건
              </StatusChip>
              <span class="text-adm-ink-4 text-adm-sm">요청 {{ smartbomFmtDate(detail.requestedAt) }}</span>
            </div>
            <Button v-if="detail.fileUrl !== null" variant="adm-outline" size="adm-xs" @click="void downloadOriginal()">
              <img :src="icDownload" alt="">
              원본 BOM 다운로드
            </Button>
          </div>
        </div>
        <div
          v-if="detail.customerMemo !== null && detail.customerMemo.trim() !== ''"
          class="border-adm-line-strong flex min-h-16.5 flex-col justify-center gap-0.5 border-y px-3 py-2.5 font-sans"
        >
          <p class="text-adm-ink-4 text-adm-sm leading-4">고객 요청</p>
          <p class="text-adm-ink text-adm-md leading-5 break-words whitespace-pre-wrap">{{ detail.customerMemo }}</p>
        </div>
      </div>

      <!-- ── 고객 견적 ─────────────────────────────────────────────────────────── -->
      <div v-if="orderBlocks.quote && money !== null" class="flex flex-col gap-2.5">
        <div class="flex min-h-4 flex-wrap items-center gap-x-3.5 gap-y-2">
          <span class="text-adm-ink text-adm-md inline-flex items-center gap-1 font-sans leading-4 font-medium">
            <img :src="icQuote" alt="">
            고객 견적
          </span>
          <StatusChip v-if="detail.orderState === 'cart'" variant="warning">고객 장바구니 담김</StatusChip>
        </div>
        <div class="border-adm-line-mid flex flex-wrap items-stretch border-y font-sans">
          <div class="flex h-20 w-43.5 flex-col justify-center gap-3 px-3">
            <p class="text-adm-ink-4 text-adm-sm leading-4">주문 내역</p>
            <p class="text-adm-ink text-adm-md leading-5 whitespace-nowrap tabular-nums">세트 {{ detail.setQty }}·예비 {{ detail.spareQty }}</p>
          </div>
          <div class="flex h-20 w-43.5 flex-col justify-center gap-3 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">부품 합계</p>
            <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ smartbomFmtWon(detail.itemsTotal) }}</p>
          </div>
          <div v-if="money.fees !== 0" class="flex h-20 w-43.5 flex-col justify-center gap-3 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">운송료·관리비</p>
            <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ smartbomFmtWon(money.fees) }}</p>
          </div>
          <div class="flex h-20 w-43.5 flex-col justify-center gap-3 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">부가세</p>
            <p class="text-adm-ink text-base leading-5 font-bold tabular-nums">{{ smartbomFmtWon(money.vat) }}</p>
          </div>
          <div class="bg-adm-highlight flex h-20 w-43.5 flex-col items-end justify-center gap-2.5 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">{{ money.confirmed ? '확정' : '예상' }} 총액 (VAT 포함)</p>
            <p class="text-adm-primary text-xl leading-5 font-black tabular-nums">{{ smartbomFmtWon(money.total) }}</p>
          </div>
        </div>
      </div>

      <!-- ── 주문 현황 — ct→od 조인 파생(저장 아님) ─────────────────────────────── -->
      <div v-if="orderBlocks.order && detail.orderInfo !== null" class="flex flex-col gap-2.5">
        <div class="flex min-h-4 flex-wrap items-center gap-x-5 gap-y-2">
          <span class="text-adm-ink text-adm-md inline-flex items-center gap-1 font-sans leading-4 font-medium">
            <span class="flex size-3.5 shrink-0 items-center justify-center"><img :src="icOrder" alt=""></span>
            주문 현황
          </span>
          <StatusChip v-if="detail.orderState === 'canceled'" variant="danger">이전 주문 · 고객 재주문 가능</StatusChip>
        </div>
        <div class="border-adm-line-mid flex flex-wrap items-stretch border-y font-sans">
          <div class="flex h-20 min-w-43.5 flex-col justify-center gap-3 px-3">
            <p class="text-adm-ink-4 text-adm-sm leading-4">주문 번호</p>
            <p class="text-adm-ink text-adm-md leading-5 font-bold whitespace-nowrap tabular-nums">{{ detail.orderInfo.odId }}</p>
          </div>
          <div class="flex h-20 min-w-43.5 flex-col justify-center gap-3 px-3">
            <p class="text-adm-ink-4 text-adm-sm leading-4">주문 일자</p>
            <div class="flex items-center gap-2">
              <p class="text-adm-ink text-adm-md leading-5 whitespace-nowrap tabular-nums">{{ fmtKstDate(detail.orderInfo.orderedAt) }}</p>
              <StatusChip v-if="orderChip !== null" :variant="orderChip.variant">{{ orderChip.label }}</StatusChip>
            </div>
          </div>
          <div class="bg-adm-highlight flex h-20 w-43.5 flex-col items-end justify-center gap-2.5 px-3 text-right">
            <p class="text-adm-ink-4 text-adm-sm leading-4">결제 금액 (VAT 포함)</p>
            <p class="text-adm-primary text-xl leading-5 font-black tabular-nums">{{ smartbomFmtWon(detail.orderInfo.lineAmount) }}</p>
          </div>
          <!-- 수납액은 주문 전체 단위다 — 이 BOM 줄 금액과 다를 때(묶음 주문·부분 입금)만 옆에 둔다. -->
          <div
            v-if="detail.orderInfo.isPaid && detail.orderInfo.receiptPrice !== detail.orderInfo.lineAmount"
            class="flex h-20 flex-col justify-center gap-3 px-3"
          >
            <p class="text-adm-ink-4 text-adm-sm leading-4">주문 전체 수납액</p>
            <p class="text-adm-ink-2 text-base leading-5 font-bold whitespace-nowrap tabular-nums">
              {{ smartbomFmtWon(detail.orderInfo.receiptPrice) }}
            </p>
          </div>
        </div>
      </div>
    </div>
  </AdmSection>
</template>
