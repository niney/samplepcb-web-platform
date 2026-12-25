<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AdminSmtQuoteDetailResponseType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import SectionCard from '@/next/components/common/SectionCard.vue';
import SmtSupplyCell from './SmtSupplyCell.vue';
import { smtMemberBadge } from './smt-badges';
import { smtLeadTimeText } from './smt-pcb';
import { readSmtRequest, type SmtRequestFact } from './smt-request';

// 「고객 요청」 카드 — 견적 상세 맨 위에서 누가 · 얼마나 · 언제까지 · 무엇을 시켰는지 한눈에 보인다(docs/SMARTSMT_INTEGRATION.md §17).
// 받은 견적서의 값이라 보기 기준([반영 금액] · [SmartSMT 원본])과 상관없이 같다. 이름 위에 마우스를 올리면 견적서의 칸 이름이 보인다.
// compact(「발주·EQ」 탭, §21) — 머리에 한 줄로 줄여 보이고 [상세보기]로 편다. 검토가 끝난 뒤라 수량 · 납기만 자주 찾는다.
const props = defineProps<{
  detail: AdminSmtQuoteDetailResponseType['data'];
  compact?: boolean;
  /** 희망 납기 옆에 붙이는 남은 날(D-16) — compact 에서만. */
  dueNote?: string;
}>();
const open = ref(!props.compact);

const request = computed(() => readSmtRequest(props.detail.envelope, props.detail.quote.quantity));
const memberBadge = computed(() => smtMemberBadge(props.detail.order.ownerIsMember));

const filled = (text: string | null | undefined): string | null => (text === null || text === undefined || text.trim() === '' ? null : text.trim());

// 고객사 · 담당자 — 지금 회원 정보(recipient). 회원을 찾지 못하면 견적서에 적혀 온 이름 · 아이디로.
const company = computed<SmtRequestFact>(() => {
  const { order, recipient } = props.detail;
  const id = filled(order.ownerMbId);
  const value = filled(recipient?.companyName) ?? filled(order.ownerName) ?? filled(recipient?.name) ?? id ?? '—';
  return { key: 'user_edits.owner_mb_id', label: '고객사', value, side: value === id ? null : id };
});
const contact = computed<SmtRequestFact>(() => {
  const { order, recipient } = props.detail;
  const reach = [filled(recipient?.phone), filled(recipient?.email)].filter((text) => text !== null).join(' · ');
  return {
    key: 'user_edits.owner_name',
    label: '고객 담당자',
    value: filled(recipient?.name) ?? filled(order.ownerName) ?? '—',
    side: reach === '' ? null : reach,
  };
});
/** 한 줄 요약 — 고객 · 수량 · 희망 납기 · 조립 조건. 조달 방식은 자기 칸(SmtSupplyCell)이 따라 붙는다. */
const brief = computed(() => [
  { key: 'customer', label: '고객', value: [company.value.value, contact.value.value].filter((text, index, all) => text !== '—' && all.indexOf(text) === index).join(' · ') || '—' },
  { key: 'quantity', label: '수량', value: request.value.quantity.value },
  { key: 'due', label: '희망 납기', value: [request.value.due.value, props.dueNote ?? ''].filter((text) => text !== '').join(' ') },
  { key: 'assembly', label: '조립', value: request.value.assembly.value },
  // 급행만 — PCB 를 발주할 때 납기로 적어야 한다(§31).
  ...(request.value.pcbLeadTime?.urgent === true ? [{ key: 'pcbLead', label: 'PCB 제작기간', value: smtLeadTimeText(request.value.pcbLeadTime) }] : []),
]);
const facts = computed(() => [
  company.value,
  contact.value,
  request.value.quantity,
  request.value.due,
  request.value.partsForm,
  request.value.assembly,
]);
</script>

<template>
  <SectionCard v-model:open="open" title="고객 요청" :foldable="compact" data-testid="smt-request">
    <template #meta>
      <span v-if="compact && !open" class="flex flex-wrap gap-x-5 gap-y-1 pl-2" data-testid="smt-request-brief">
        <span v-for="entry in brief" :key="entry.key">{{ entry.label }} <span class="text-foreground text-sm font-medium">{{ entry.value }}</span></span>
        <span>조달 <span class="text-foreground text-sm"><SmtSupplyCell :supply="detail.supply" /></span></span>
      </span>
    </template>
    <dl class="grid grid-cols-2 gap-x-6 gap-y-4 text-sm lg:grid-cols-4">
      <div v-for="field in facts" :key="field.key" class="min-w-0" :data-testid="`smt-request-${field.key}`">
        <dt class="text-muted-foreground text-xs" :title="field.key">{{ field.label }}</dt>
        <dd class="mt-0.5 font-medium break-words">
          {{ field.value }}
          <Badge v-if="field.key === 'user_edits.owner_mb_id' && memberBadge !== null" :variant="memberBadge.variant">{{ memberBadge.label }}</Badge>
          <Badge v-if="field.key === 'due_date' && request.rush" variant="danger" title="고객이 긴급 제작을 요청했습니다">긴급 제작</Badge>
          <span v-if="field.side !== null" class="text-muted-foreground block text-xs font-normal">{{ field.side }}</span>
        </dd>
      </div>
      <div class="col-span-2 min-w-0" data-testid="smt-request-supply">
        <dt class="text-muted-foreground text-xs" title="processes">조달 방식</dt>
        <dd class="mt-0.5"><SmtSupplyCell :supply="detail.supply" /></dd>
      </div>
      <div v-for="field in request.options" :key="field.key" class="min-w-0" :data-testid="`smt-request-${field.key}`">
        <dt class="text-muted-foreground text-xs" :title="field.key">{{ field.label }}</dt>
        <dd class="mt-0.5 font-medium break-words">
          {{ field.value }}
          <Badge v-if="field.key === 'pcb_lead_time' && request.pcbLeadTime?.urgent === true" variant="danger" title="표준보다 빠른 제작기간입니다 — SmartSMT 의 PCB 금액은 표준 가격입니다">급행</Badge>
        </dd>
      </div>
    </dl>
    <dl v-if="request.notes.length > 0" class="flex flex-col gap-3 border-t pt-3 text-sm" data-testid="smt-request-notes">
      <div v-for="field in request.notes" :key="field.key" class="flex flex-col gap-0.5">
        <dt class="text-muted-foreground text-xs" :title="field.key">{{ field.label }}</dt>
        <dd class="break-words whitespace-pre-wrap">{{ field.value }}</dd>
      </div>
    </dl>
  </SectionCard>
</template>
