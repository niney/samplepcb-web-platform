<script setup lang="ts">
import { computed } from 'vue';
import { CheckIcon } from '@lucide/vue';
import type { AdminSmtAssemblyType, AdminSmtPoBoardItemType } from '@sp/api-contract';
import { smtPoSteps, type SmtPoStep } from './smt-po-detail';

// 단계 줄 — 이 의뢰가 주문부터 배송까지 어디에 있는가(docs/SMARTSMT_INTEGRATION.md §21). 보기만 한다.
const props = defineProps<{ item: AdminSmtPoBoardItemType; assembly: AdminSmtAssemblyType | null }>();

const steps = computed(() => smtPoSteps(props.item, props.assembly));
const TONE: Readonly<Record<SmtPoStep['state'], string>> = {
  done: 'bg-success-soft text-success',
  now: 'bg-primary text-primary-foreground',
  todo: 'bg-muted text-muted-foreground',
};
</script>

<template>
  <ol class="grid grid-cols-2 gap-1.5 text-sm md:grid-cols-5" aria-label="진행 단계" data-testid="smt-po-steps">
    <li
      v-for="(step, index) in steps"
      :key="step.key"
      class="flex min-w-0 items-center gap-2 rounded-lg px-3 py-2 font-semibold"
      :class="TONE[step.state]"
      :aria-current="step.state === 'now' ? 'step' : undefined"
      :data-testid="`smt-po-step-${step.key}`"
      :data-state="step.state"
    >
      <CheckIcon v-if="step.state === 'done'" class="size-4 shrink-0" aria-label="끝남" />
      <span v-else class="shrink-0 tabular-nums" aria-hidden="true">{{ index + 1 }}</span>
      <span class="shrink-0">{{ step.label }}</span>
      <span class="ml-auto truncate text-xs font-normal tabular-nums" :title="step.text">{{ step.text }}</span>
    </li>
  </ol>
</template>
