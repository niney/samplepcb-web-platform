<script setup lang="ts">
import { computed } from 'vue';
import { Badge } from '@/next/components/ui/badge';
import { smtAmount } from './smt-format';
import type { SmtSourceNote } from './smt-source';

// 반영본에서 바뀐 금액의 표시(docs/SMARTSMT_INTEGRATION.md §9.7) — 트랙의 확정가 · "담당자 입력"(SmartSMT 금액이 없던 것) · "고침".
// 툴팁에 SmartSMT 가 보낸 금액을 적는다. 바뀐 것이 없으면 그리지 않는다.
const props = defineProps<{
  sources: readonly SmtSourceNote[];
  currency: string | null;
  /** 모두 트랙에서 온 값일 때의 이름 — 'PCB 확정가' · 'BOM 확정가'. */
  trackLabel?: string;
}>();

const label = computed(() => {
  if (props.sources.every((source) => source.from === 'track')) return props.trackLabel ?? '확정가';
  return props.sources.every((source) => source.amount === null) ? '담당자 입력' : '고침';
});
const title = computed(() => {
  const single = props.sources.length === 1;
  const list = props.sources.map((source) => `${single ? '' : `${source.item} `}${smtAmount(source.amount, props.currency)}`);
  return `SmartSMT 금액 ${list.join(' · ')}`;
});
</script>

<template>
  <Badge v-if="sources.length > 0" variant="info" :title="title" data-testid="smt-source-mark">{{ label }}</Badge>
</template>
