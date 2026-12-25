<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import type { AdminSmtParentType, SmtPartKind } from '@sp/api-contract';
import { TriangleAlertIcon } from '@lucide/vue';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { smtQuoteTo } from '@/next/smt-navigation';
import { smtOldPartsText } from './smt-parts';
import { smtLeadTimeText } from './smt-pcb';

// "SMT 의뢰의 파트" 안내 — PCB · 메탈마스크 Case · 스마트 BOM Case 의 머리에 뜬다(docs/SMARTSMT_INTEGRATION.md §13.8 · §19).
// 같은 건이 그 트랙의 메뉴와 SMT 메뉴 양쪽에 보인다. 일(견적 · 발주 · 입고)은 이 Case 에서 하던 대로 하고,
// 여기서 확정한 가격이 SMT 견적의 그 파트 금액이 된다. 이 Case 에는 자기 주문 · 고객이 없다 — 결제 · 취소는 상위 SMT 주문을 따른다.
// 가격을 정하기 전에 알아야 할 것(급행 제작기간 · 옛 수량 때 고른 부품, §31)은 아래에 따로 띄운다.
const props = defineProps<{ parent: AdminSmtParentType }>();

const route = useRoute();
const PART_LABELS: Readonly<Record<SmtPartKind, string>> = { pcb: 'PCB', stencil: '메탈마스크', parts: '부품' };
const partLabel = computed(() => PART_LABELS[props.parent.kind]);
const owner = computed(() => {
  const name = (props.parent.ownerName ?? '').trim();
  const id = (props.parent.ownerMbId ?? '').trim();
  return name !== '' && id !== '' ? `${name} · ${id}` : name !== '' ? name : id;
});
const orderText = computed(() =>
  props.parent.isPaid ? '결제 완료' : props.parent.odStatus === null ? '아직 주문 전' : `주문 상태 ${props.parent.odStatus}`,
);
const cautionText = computed(() => {
  const { pcbLeadTime, oldParts, odId, odStatus } = props.parent;
  // 주문된 뒤에는 가격을 바꾸지 않는다. 제작기간은 위 안내에 남는다(발주할 때 본다).
  if (odId !== null && odStatus !== '취소') return '';
  if (pcbLeadTime?.urgent === true) {
    return `고객이 급행 제작기간(${String(pcbLeadTime.days)}일)을 골랐습니다. SmartSMT 의 PCB 금액은 표준 가격입니다 — 협력사 견적과 확정가를 급행 기준으로 정해 주세요.`;
  }
  if (oldParts === null) return '';
  return `${smtOldPartsText(oldParts)} — ${oldParts.changedLines === null ? '부품과 금액을 확인해 주세요' : 'SMT 의뢰에서 부품을 [다시 만들기]하면 그 부품으로 바뀝니다'}.`;
});
// 의뢰로 건너갔다가 이 Case 로 돌아오게 지금 주소를 실어 보낸다.
const smtTo = computed(() => (props.parent.quoteRowId === null ? null : smtQuoteTo(props.parent.quoteRowId, route.fullPath)));
</script>

<template>
  <Alert variant="info" size="sm" data-testid="smt-parent-notice">
    <AlertDescription>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          SMT 의뢰 <span class="font-mono">{{ parent.orderId }}</span>
          <template v-if="owner !== ''"> ({{ owner }})</template> 의 {{ partLabel }} 파트입니다 — 견적 · 발주 · 입고는 여기서 하던 대로 하고,
          <template v-if="parent.kind === 'stencil'">
            여기서 등록한 공급가가 SMT 견적의 메탈마스크 금액이 됩니다(등록 전이어도 SMT 견적은 보낼 수 있습니다).
          </template>
          <template v-else>여기서 확정한 가격이 SMT 견적의 {{ partLabel }} 금액이 됩니다.</template>
          발주는 SMT 주문이 결제된 뒤에 열립니다 ({{ orderText }}).
          <span v-if="parent.pcbLeadTime !== null" class="font-medium" data-testid="smt-parent-lead">고객이 고른 제작기간 {{ smtLeadTimeText(parent.pcbLeadTime) }}.</span>
        </span>
        <RouterLink v-if="smtTo !== null" :to="smtTo" class="text-primary font-medium hover:underline" data-testid="smt-parent-open">
          SMT 의뢰 열기
        </RouterLink>
      </div>
    </AlertDescription>
  </Alert>
  <Alert v-if="cautionText !== ''" variant="warning" size="sm" data-testid="smt-parent-caution">
    <TriangleAlertIcon />
    <AlertDescription>{{ cautionText }}</AlertDescription>
  </Alert>
</template>
