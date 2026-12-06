<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useQueryClient } from '@tanstack/vue-query';
import type { AdminOrderForceStatusRequestType } from '@sp/api-contract';
import icProgress from '@/assets/admin/case/ic-progress.svg';
import icSelectChevron from '@/assets/admin/case/ic-select-chevron.svg';
import icStepDone from '@/assets/admin/case/ic-step-done.svg';
import { ORDER_PIPELINE, formatOdId, useAdminOrderDetail, type OrderForceTarget } from '@/admin/useAdminOrders';
import StatusChip from '@/next/components/common/StatusChip.vue';
import ForceStatusDialog from '@/next/components/core/orders/detail/ForceStatusDialog.vue';
import ProcessSection from '@/next/components/core/orders/detail/ProcessSection.vue';
import {
  nextOrderAction,
  orderTrackProgress,
  useOrderStatusLabel,
} from '@/next/components/core/orders/detail/order-detail';
import { orderStatusBadgeVariant } from '@/next/components/core/orders/order-badges';
import { Button } from '@/next/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/next/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/next/components/ui/dropdown-menu';
import { usePcbCaseContext } from './usePcbCase';

// 주문 진행현황 — 피그마 「02-4-1 PCB_PCB주문결제 상세」(2026-12-06). 주문결제 목록에서 들어온 Case 에만 선다.
//   머리 = 진행현황 · 지금 상태 알약 · 결제수단 · (협력 트랙이 따로 움직이면) 협력 트랙 한 마디 | [상태 변경 ⌄]
//   상자 = 12단계 스텝퍼(지난=초록 체크, 지금=파란 원, 남은=회청 테두리) + PG·거래번호·승인번호
// 주문(od) 상태는 주문 단위다 — 한 주문에 PCB 가 여럿이면 [상태 변경]은 그 주문 전체에 걸린다(대화상자가 밝힌다).
// 처리 로직은 통합 주문 상세의 [처리](ProcessSection)·상태 직접 변경 확인(ForceStatusDialog)을 그대로 쓴다.
// 협력 트랙(sp 축)은 od 와 따로 움직인다(D6 수동 동기) — 이 Case 의 줄이 어디까지 왔는지 머리 줄에 작게 남긴다.
const { detail } = usePcbCaseContext();
const { t } = useI18n();
const statusLabel = useOrderStatusLabel();
const queryClient = useQueryClient();

const odId = computed(() => detail.value?.order?.odId ?? null);
const orderQuery = useAdminOrderDetail(odId);
const order = computed(() => orderQuery.data.value?.data.order ?? null);
const items = computed(() => orderQuery.data.value?.data.items ?? []);

const steps = ORDER_PIPELINE as readonly string[];
const current = computed(() => (order.value === null ? -1 : steps.indexOf(order.value.status)));
const onPipeline = computed(() => current.value !== -1);

const settleLabel = computed(() =>
  order.value === null || order.value.settleCase === '' ? t('admin.orders.drawer.noSettle') : order.value.settleCase,
);
// 이 Case 의 줄이 주문에 있으면 그 줄의 트랙, 없으면(옛 데이터) 주문 전체의 가장 느린 줄.
const track = computed(() => {
  if (order.value === null) return null;
  const ctId = detail.value?.ctId ?? null;
  const mine = items.value.filter((it) => it.ctId === ctId);
  return orderTrackProgress(order.value.status, mine.length > 0 ? mine : items.value);
});
const payment = computed(() => order.value?.payment ?? null);
const hasPayment = computed(
  () => payment.value !== null && (payment.value.pg !== '' || payment.value.tno !== '' || payment.value.appNo !== ''),
);
const next = computed(() => (order.value === null ? null : nextOrderAction(order.value.status, order.value.settleCase)));
const pcbCount = computed(() => detail.value?.order?.orderPcbCount ?? 1);

// ── [상태 변경] — 메뉴에서 '다음 단계' 또는 '상태 직접 변경'을 고르면 처리 대화상자가 그 자리를 펼친 채 열린다.
type ForceDelivery = NonNullable<AdminOrderForceStatusRequestType['delivery']>;
const processOpen = ref(false);
const forceOpen = ref(false);
const forceConfirm = ref<{ target: OrderForceTarget; delivery: ForceDelivery | null } | null>(null);
const openProcess = (force: boolean): void => {
  forceOpen.value = force;
  processOpen.value = true;
};
const onProcessOpenChange = (open: boolean): void => {
  if (!open && forceConfirm.value === null) processOpen.value = false;
};
// 강제 변경 확인이 떠 있는 동안 Esc·바깥 클릭은 그 확인창 몫이다.
const guardLayer = (event: Event): void => {
  if (forceConfirm.value !== null) event.preventDefault();
};
const onForceDone = (): void => {
  forceConfirm.value = null;
  processOpen.value = false;
};

// 처리·강제 변경 훅은 통합 주문(['admin','orders'])만 새로 고친다 — 상태가 바뀌면 Case 의 주문 칸·PCB 목록도 따라오게 한다.
watch(
  () => order.value?.status,
  (now, before) => {
    if (before === undefined || now === undefined || now === before) return;
    void queryClient.invalidateQueries({ queryKey: ['admin', 'quotes'] });
    void queryClient.invalidateQueries({ queryKey: ['admin', 'pcbOrder'] });
    void queryClient.invalidateQueries({ queryKey: ['admin', 'pcbCase'] });
  },
);
</script>

<template>
  <div v-if="order !== null" class="flex flex-col gap-1" data-order-progress>
    <div class="flex min-h-8.25 flex-wrap items-center justify-between gap-2 py-1">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span class="text-adm-strong text-adm-md flex items-center gap-1 font-sans font-medium">
          <img :src="icProgress" alt="">
          진행현황
        </span>
        <span class="flex flex-wrap items-center gap-2">
          <StatusChip :variant="onPipeline ? 'primary' : orderStatusBadgeVariant(order.status)" data-order-status>
            {{ statusLabel(order.status) }}
          </StatusChip>
          <span class="text-adm-ink-2 text-adm-sm font-sans">{{ settleLabel }}</span>
          <span v-if="track !== null" class="text-adm-ink-4 text-adm-sm font-sans" data-order-track>
            · {{ t('admin.orders.drawer.trackProgress') }}: {{ track.label }}
          </span>
        </span>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger as-child>
          <Button variant="adm-outline" size="adm-select" data-order-status-menu>
            상태 변경
            <img :src="icSelectChevron" alt="" class="rotate-90">
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem v-if="next !== null" data-order-next @select="openProcess(false)">
            {{ t(`admin.orders.action.${next.labelKey}`) }}
          </DropdownMenuItem>
          <DropdownMenuItem data-order-force @select="openProcess(true)">{{ t('admin.orders.force.toggle') }}…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>

    <div class="border-adm-line-strong rounded-adm-box border">
      <ol
        v-if="onPipeline"
        class="flex flex-wrap items-start gap-3 p-2.5"
        :class="hasPayment ? 'border-adm-line border-b' : ''"
        :aria-label="`주문 진행 — 현재 ${statusLabel(order.status)}`"
      >
        <template v-for="(s, i) in steps" :key="s">
          <li class="flex w-6 flex-col items-center gap-0.5" :aria-current="i === current ? 'step' : undefined">
            <img v-if="i < current" :src="icStepDone" alt="완료" class="size-6">
            <span
              v-else
              class="text-adm-sm flex size-6 items-center justify-center rounded-full font-sans leading-normal font-bold"
              :class="
                i === current
                  ? 'bg-adm-step-current text-adm-primary-foreground'
                  : 'border-adm-step-todo text-adm-step-todo border-2'
              "
            >
              {{ i + 1 }}
            </span>
            <span
              class="font-noto text-xs leading-5 whitespace-nowrap"
              :class="i === current ? 'text-adm-link font-bold' : 'text-adm-ink'"
            >
              {{ statusLabel(s) }}
            </span>
          </li>
          <li v-if="i < steps.length - 1" aria-hidden="true" class="w-3 shrink-0 pt-2.75">
            <span class="block h-0.75 rounded-full" :class="i < current ? 'bg-adm-step-done' : 'bg-adm-step-todo'" />
          </li>
        </template>
      </ol>
      <!-- 파이프라인 밖(취소·반품·품절·A/S) — 진행바 대신 한 줄 -->
      <p
        v-else
        class="font-noto text-adm-chip-warning p-2.5 text-sm"
        :class="hasPayment ? 'border-adm-line border-b' : ''"
      >
        {{
          order.status === 'A/S'
            ? t('admin.orders.stepper.afterService')
            : t('admin.orders.stepper.offPipeline', { status: statusLabel(order.status) })
        }}
      </p>
      <dl v-if="hasPayment && payment !== null" class="font-noto flex flex-wrap gap-x-5 px-2.5">
        <div v-if="payment.pg !== ''" class="flex h-13.5 flex-col justify-center gap-0.5">
          <dt class="text-adm-ink-4 text-xs leading-4">{{ t('admin.orders.drawer.pg') }}</dt>
          <dd class="text-adm-ink text-adm-sm leading-5">{{ payment.pg }}</dd>
        </div>
        <div v-if="payment.tno !== ''" class="flex h-13.5 min-w-0 flex-col justify-center gap-0.5">
          <dt class="text-adm-ink-4 text-xs leading-4">{{ t('admin.orders.drawer.tno') }}</dt>
          <dd class="text-adm-ink text-adm-sm leading-5 break-all tabular-nums">{{ payment.tno }}</dd>
        </div>
        <div v-if="payment.appNo !== ''" class="flex h-13.5 w-37.5 flex-col justify-center gap-0.5">
          <dt class="text-adm-ink-4 text-xs leading-4">{{ t('admin.orders.drawer.appNo') }}</dt>
          <dd class="text-adm-ink text-adm-sm leading-5 tabular-nums">{{ payment.appNo }}</dd>
        </div>
      </dl>
    </div>
  </div>

  <Dialog :open="processOpen" @update:open="onProcessOpenChange">
    <DialogContent v-if="order !== null" class="sm:max-w-lg" @escape-key-down="guardLayer" @interact-outside="guardLayer">
      <DialogHeader>
        <DialogTitle>주문 상태 변경</DialogTitle>
        <DialogDescription>
          주문 {{ formatOdId(order.odId) }}<template v-if="pcbCount > 1"> 전체(PCB {{ pcbCount }}건)</template>에 적용됩니다 · 지금
          {{ statusLabel(order.status) }}
        </DialogDescription>
      </DialogHeader>
      <ProcessSection v-model:force-open="forceOpen" bare :order="order" @force="forceConfirm = $event" />
    </DialogContent>
  </Dialog>

  <ForceStatusDialog
    v-if="forceConfirm !== null && order !== null"
    :od-id="order.odId"
    :target="forceConfirm.target"
    :target-label="statusLabel(forceConfirm.target)"
    :delivery="forceConfirm.delivery"
    :misu="order.misu"
    @close="forceConfirm = null"
    @done="onForceDone"
  />
</template>
