<script setup lang="ts">
import { computed } from 'vue';
import { smtAmount } from './smt-format';
import type { SmtOrderGroup } from './smt-order-items';

// 발주 현황 표의 판매가 한 칸 — 정해진 금액에 정해지지 않은 항목이 섞였으면 금액 아래에 몇 건인지 적는다
// (「주요 내용」의 '확인 필요 1건 + 30,000원'은 한 줄이라 좁은 칸을 넘는다).
const props = defineProps<{ sale: SmtOrderGroup | null; currency: string | null }>();

const unknown = computed(() => (props.sale?.sum != null && props.sale.sum.known > 0 ? props.sale.sum.unknown : 0));
const text = computed(() => (unknown.value > 0 ? smtAmount(props.sale?.sum?.known ?? null, props.currency) : (props.sale?.amountText ?? '—')));
</script>

<template>
  <span class="inline-flex flex-col items-end">
    <span class="font-medium tabular-nums" :class="sale?.tone === 'warning' ? 'text-warning' : ''">{{ text }}</span>
    <span v-if="unknown > 0" class="text-warning text-xs">미정 {{ unknown }}건</span>
  </span>
</template>
