<script setup lang="ts">
import { computed } from 'vue';
import { Button } from '@/next/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/next/components/ui/dialog';
import DialogScrollBody from '@/next/components/common/DialogScrollBody.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import { smtAmount } from './smt-format';
import type { SmtAmountTone, SmtOrderItem, SmtOrderItemKey } from './smt-order-items';
import { smtDraftStateText, type SmtReviewDraft } from './smt-review-draft';
import SmtSourceMark from './SmtSourceMark.vue';

// 「주요 내용」 묶음의 팝업(docs/SMARTSMT_INTEGRATION.md §16) — 묶음마다 하나, 자세히 볼 항목이 둘 이상이면 탭으로 옮겨 다닌다.
// 본문은 부모가 슬롯으로 넣는다. 금액을 고칠 수 있는 팝업은 아래에 확정 합계를 늘 보인다 — 팝업이 오른쪽 「견적 확정」 패널을 가려서다.
// 저장은 여기서 하지 않는다(「견적 확정」의 [임시 저장] · [확정]). 부모가 v-if 로 마운트를 제어한다.
const props = defineProps<{
  /** 묶음 이름 — 탭이 있을 때의 제목. */
  label: string;
  items: readonly SmtOrderItem[];
  draft: SmtReviewDraft;
  currency: string | null;
  editable: boolean;
  readonly: boolean;
}>();
const emit = defineEmits<{ close: [] }>();
const current = defineModel<SmtOrderItemKey>('current', { required: true });

const item = computed(() => props.items.find((entry) => entry.key === current.value) ?? null);
const tabbed = computed(() => props.items.length > 1);
const title = computed(() => (tabbed.value ? props.label : (item.value?.title ?? props.label)));
const tabs = computed<QueueTab<SmtOrderItemKey>[]>(() =>
  props.items.map((entry) => ({
    key: entry.key,
    label: entry.title,
    count: entry.warnCount > 0 ? entry.warnCount : null,
    attention: true,
  })),
);

const money = (value: number): string => smtAmount(value, props.currency);
const TONE: Readonly<Record<SmtAmountTone, string>> = { normal: '', warning: 'text-warning', muted: 'text-muted-foreground' };

const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogContent class="sm:max-w-5xl" data-testid="smt-item-dialog">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <QueueTabs v-if="tabbed" v-model="current" :tabs="tabs" class="mt-1" />
        <div v-if="item !== null" class="flex items-baseline justify-between gap-4 pt-1">
          <DialogDescription class="min-w-0 break-words" data-testid="smt-item-meta">{{ item.meta }}</DialogDescription>
          <span class="flex shrink-0 items-center gap-2">
            <SmtSourceMark :sources="item.sources" :currency="item.currency" :track-label="item.trackLabel" />
            <span class="text-base font-semibold whitespace-nowrap tabular-nums" :class="TONE[item.tone]" data-testid="smt-item-amount">
              {{ item.amountText }}
            </span>
          </span>
        </div>
      </DialogHeader>

      <!-- 탭마다 길이가 크게 다르다 — 탭이 있으면 높이를 고정해 옮겨 다녀도 창이 움직이지 않게 한다. -->
      <DialogScrollBody :class="tabbed ? 'h-[65vh]' : ''">
        <slot />
      </DialogScrollBody>

      <footer v-if="editable" class="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <p v-if="readonly" class="text-muted-foreground text-sm" data-testid="smt-item-readonly">
          SmartSMT 원본으로 보는 중이라 고칠 수 없습니다 — [반영 금액]으로 바꾸면 고칠 수 있습니다.
        </p>
        <div v-else class="flex flex-col gap-0.5">
          <p class="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span class="text-muted-foreground">확정 합계 (부가세 포함)</span>
            <span
              class="text-base font-semibold tabular-nums"
              :class="draft.totals.complete ? '' : 'text-warning'"
              data-testid="smt-item-total"
            >{{ money(draft.totals.total) }}</span>
            <span class="text-muted-foreground text-xs tabular-nums">SmartSMT {{ money(draft.base.total) }}</span>
            <span v-if="!draft.totals.complete" class="text-warning text-xs">빈 금액 {{ draft.emptyItems.length }}건은 0 으로 계산</span>
          </p>
          <p class="text-muted-foreground text-xs" data-testid="smt-item-state">
            {{ smtDraftStateText(draft) }} · 저장은 「견적 확정」의 [임시 저장] · [확정]으로 합니다.
          </p>
        </div>
        <Button variant="outline" data-testid="smt-item-close" @click="emit('close')">닫기</Button>
      </footer>
    </DialogContent>
  </Dialog>
</template>
