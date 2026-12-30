<script setup lang="ts">
import { computed } from 'vue';
import { Undo2Icon } from '@lucide/vue';
import { SMT_SUPPLIED_STATUS_LABELS, type AdminSmtSuppliedType, type SmtSuppliedAction } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { smtDateTime } from './smt-format';

// 직접 적는 자재 한 줄 — 고객이 보내는 PCB · 메탈마스크 · 부품(사급, docs/SMARTSMT_INTEGRATION.md §13.13)과
// 협력 Case 없이 받거나 받지 않기로 한 메탈마스크(§19) · PCB(§34.4)의 입고. 트랙에 맡긴 파트는 그 Case 가 입고를 말하지만 이것들은 말해 줄 데가 없어
// 담당자가 여기서 적는다. 「주요 내용」의 진행 줄(SmtGroupProgress, §18)이 파트 줄(시키지 않은 파트 · 메탈마스크)과 따로 선 줄(부품을 시켰지만
// 일부가 사급)에 함께 쓴다.
const props = defineProps<{
  item: AdminSmtSuppliedType;
  /** 협력 Case 가 없는 까닭(만들 수 없다 · 담당자에게 맡겼다) — 시킨 자재일 때만. */
  reason?: string;
  /** 적을 수 있는가(주문됨 · 아직 배송 전). */
  editable: boolean;
  busy: boolean;
}>();
const emit = defineEmits<{ record: [action: SmtSuppliedAction] }>();

const variant = computed(() => (props.item.status === 'received' ? 'success' : props.item.status === 'waived' ? 'secondary' : 'warning'));
/** 누가 보내는 자재인가 — 메탈마스크는 Case 가 있으면 여기서 적은 까닭(받지 않음)이 곧 설명이라 표지를 달지 않는다. */
const sourceLabel = computed(() => (props.item.reason !== 'in_house' ? '사급' : props.item.tracked ? '' : '진행 건 없음'));
const text = computed(() => {
  const who = props.item.at === null ? '' : `${smtDateTime(props.item.at)} · ${props.item.by ?? ''}`;
  const note = props.item.note === null ? '' : ` — ${props.item.note}`;
  if (props.item.status !== 'waiting') return `${who}${note}`;
  if (props.item.reason === 'in_house') {
    return (props.reason ?? '') === ''
      ? '진행 건이 없습니다 — 진행 건을 만들어 맡기거나, 따로 구했으면 들어올 때 입고 확인을 적어 주세요'
      : `${props.reason ?? ''}. 따로 구했으면 들어올 때 입고 확인을, 받을 것이 없으면 받지 않음을 적어 주세요`;
  }
  return props.item.reason === 'customer_lines'
    ? `사급으로 표시된 부품 ${String(props.item.lines ?? 0)}종 — 고객이 보냅니다`
    : '이 의뢰에서 시키지 않음 — 고객이 보냅니다';
});
</script>

<template>
  <Badge v-if="sourceLabel !== ''" variant="outline" data-testid="smt-supplied-source">{{ sourceLabel }}</Badge>
  <Badge :variant="variant" data-testid="smt-supplied-status">{{ SMT_SUPPLIED_STATUS_LABELS[item.status] }}</Badge>
  <span class="text-muted-foreground min-w-40 flex-1" data-testid="smt-supplied-text">{{ text }}</span>
  <template v-if="editable">
    <template v-if="item.status === 'waiting'">
      <Button v-if="item.waivable" variant="ghost" size="xs" :disabled="busy" data-testid="smt-supplied-waive" @click="emit('record', 'waived')">받지 않음…</Button>
      <Button v-if="!item.tracked" size="xs" :disabled="busy" data-testid="smt-supplied-receive" @click="emit('record', 'received')">입고 확인…</Button>
    </template>
    <Button v-else variant="ghost" size="xs" :disabled="busy" data-testid="smt-supplied-undo" @click="emit('record', 'undone')">
      <Undo2Icon />
      되돌리기
    </Button>
  </template>
</template>
