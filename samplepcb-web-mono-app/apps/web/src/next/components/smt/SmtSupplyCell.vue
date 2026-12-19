<script setup lang="ts">
import { computed } from 'vue';
import { SMT_SUPPLY_MODE_LABELS, type AdminSmtSupplyModeType, type SmtPartKind } from '@sp/api-contract';

// 견적관리 목록의 「요청 조달 방식」(docs/SMARTSMT_INTEGRATION.md §15) — 셋이 모두 같으면 '전체 · 도급' 한 마디, 다르면 품목마다.
// 고객이 보내는 것(사급 · 일부 사급)은 받아야 할 자재라 색으로 띄운다. 메탈마스크 재사용(reuse)은 만들지 않을 뿐 색은 없다(§25).
const props = defineProps<{ supply: readonly AdminSmtSupplyModeType[] }>();

const KIND_LABELS: Readonly<Record<SmtPartKind, string>> = { pcb: 'PCB', parts: '전자부품', stencil: '메탈마스크' };

const entries = computed(() => {
  const toEntry = (item: AdminSmtSupplyModeType, name: string) => ({
    key: item.kind,
    name,
    mode: SMT_SUPPLY_MODE_LABELS[item.mode],
    fromCustomer: item.mode === 'customer' || item.mode === 'partial',
    title: item.customerLines === null ? undefined : `고객이 보내는 부품 ${String(item.customerLines)}종`,
  });
  const [first] = props.supply;
  if (first !== undefined && props.supply.every((item) => item.mode === first.mode)) return [toEntry(first, '전체')];
  return props.supply.map((item) => toEntry(item, KIND_LABELS[item.kind]));
});
</script>

<template>
  <span v-if="entries.length === 0" class="text-muted-foreground">—</span>
  <span v-else class="inline-flex flex-wrap gap-x-3 gap-y-0.5">
    <span v-for="entry in entries" :key="entry.key" class="whitespace-nowrap" :title="entry.title">
      <span class="text-muted-foreground">{{ entry.name }} · </span>
      <span class="font-medium" :class="entry.fromCustomer ? 'text-warning' : ''">{{ entry.mode }}</span>
    </span>
  </span>
</template>
