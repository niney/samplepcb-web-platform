<script setup lang="ts">
import { computed } from 'vue';
import { Undo2Icon } from '@lucide/vue';
import { SMT_SUPPLIED_STATUS_LABELS, type AdminSmtSuppliedType, type SmtSuppliedAction } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { smtDateTime } from './smt-format';

// 사급 자재 한 줄 — 고객이 보내는 PCB · 메탈마스크 · 부품의 입고(docs/SMARTSMT_INTEGRATION.md §13.13).
// 시킨 파트는 그 트랙의 Case 가 입고를 말하지만 사급은 말해 줄 데가 없어 담당자가 여기서 적는다.
// 「이행」 카드가 파트 줄 안(시키지 않은 파트)과 따로 선 줄(부품을 시켰지만 일부가 사급)에 함께 쓴다.
const props = defineProps<{
  item: AdminSmtSuppliedType;
  /** 적을 수 있는가(주문됨 · 아직 배송 전). */
  editable: boolean;
  busy: boolean;
}>();
const emit = defineEmits<{ record: [action: SmtSuppliedAction] }>();

const variant = computed(() => (props.item.status === 'received' ? 'success' : props.item.status === 'waived' ? 'secondary' : 'warning'));
const text = computed(() => {
  const who = props.item.at === null ? '' : `${smtDateTime(props.item.at)} · ${props.item.by ?? ''}`;
  const note = props.item.note === null ? '' : ` — ${props.item.note}`;
  if (props.item.status !== 'waiting') return `${who}${note}`;
  return props.item.reason === 'customer_lines'
    ? `사급으로 표시된 부품 ${String(props.item.lines ?? 0)}종 — 고객이 보냅니다`
    : '이 의뢰에서 시키지 않음 — 고객이 보냅니다';
});
</script>

<template>
  <Badge variant="outline">사급</Badge>
  <Badge :variant="variant" data-testid="smt-supplied-status">{{ SMT_SUPPLIED_STATUS_LABELS[item.status] }}</Badge>
  <span class="text-muted-foreground min-w-0 flex-1" data-testid="smt-supplied-text">{{ text }}</span>
  <template v-if="editable">
    <template v-if="item.status === 'waiting'">
      <Button variant="ghost" size="xs" :disabled="busy" data-testid="smt-supplied-waive" @click="emit('record', 'waived')">받지 않음…</Button>
      <Button size="xs" :disabled="busy" data-testid="smt-supplied-receive" @click="emit('record', 'received')">입고 확인…</Button>
    </template>
    <Button v-else variant="ghost" size="xs" :disabled="busy" data-testid="smt-supplied-undo" @click="emit('record', 'undone')">
      <Undo2Icon />
      되돌리기
    </Button>
  </template>
</template>
