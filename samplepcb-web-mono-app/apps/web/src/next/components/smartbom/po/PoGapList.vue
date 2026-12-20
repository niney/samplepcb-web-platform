<script setup lang="ts">
import { computed, ref } from 'vue';
import { BOM_PO_GAP_REASON_LABELS, type AdminBomPoCoverageType, type BomPoGapReason } from '@sp/api-contract';

// 발주서에 들어가지 않는 구매 줄(docs/SMARTBOM_PARTNER_RFQ.md §6.47) — 사유(· 공급사)마다 한 줄, [부품 보기]로 품번을 편다.
// 서버가 발주서 생성과 같은 분류로 센 값이다. 「조달·발주서」 패널과 [발주서 생성] 대화상자가 같이 쓴다.
const props = defineProps<{ coverage: AdminBomPoCoverageType }>();

/** 사유마다 담당자가 할 일 — 공급사를 등록하거나 구매처를 고르면 발주서에 들어간다. 그러지 않으면 따로 사야 한다. */
const HINTS: Readonly<Record<BomPoGapReason, string>> = {
  no_selection: '부품 비교에서 구매처를 고르면 발주서에 들어갑니다.',
  unmapped_supplier: '파트너 관리에 공급사 조직(supplierCode)을 등록하면 발주서에 들어갑니다.',
  rfq_missing: '협력사 회신이 지워졌습니다 — 구매처를 다시 고르세요.',
  added_after_issue: '그 구매처의 발주서가 이미 나가 다시 낼 수 없습니다 — 발주서를 지우고 다시 내거나 따로 구매하세요.',
};

const gaps = computed(() =>
  props.coverage.gaps.map((gap) => ({
    key: `${gap.reason}:${gap.supplier ?? ''}`,
    label: gap.supplier === null ? BOM_PO_GAP_REASON_LABELS[gap.reason] : `${BOM_PO_GAP_REASON_LABELS[gap.reason]} · ${gap.supplier}`,
    reason: gap.reason,
    items: gap.items,
  })),
);
const missing = computed(() => props.coverage.gaps.reduce((sum, gap) => sum + gap.items.length, 0));
const reasons = computed(() => [...new Set(props.coverage.gaps.map((gap) => gap.reason))]);
const open = ref(new Set<string>());
function toggle(key: string): void {
  const next = new Set(open.value);
  if (!next.delete(key)) next.add(key);
  open.value = next;
}
</script>

<template>
  <div class="flex flex-col gap-1 text-xs" data-testid="bom-po-gaps">
    <p class="text-sm font-medium">
      발주서에 들어가지 않는 부품 {{ missing }}종
      <span class="font-normal opacity-80">
        (구매 {{ coverage.total }}종 · 발주 {{ coverage.ordered }}종<template v-if="coverage.waiting > 0"> · 발행 대기 {{ coverage.waiting }}종</template>)
      </span>
    </p>
    <ul class="flex flex-col gap-0.5">
      <li v-for="gap in gaps" :key="gap.key" :data-gap="gap.key">
        <span class="font-medium">{{ gap.label }} {{ gap.items.length }}종</span>
        <button type="button" class="ml-2 underline" @click="toggle(gap.key)">{{ open.has(gap.key) ? '접기' : '부품 보기' }}</button>
        <p v-if="open.has(gap.key)" class="mt-0.5 break-words opacity-90">
          {{ gap.items.map((item) => `${String(item.rowIdx + 1)}행 ${item.mpn === '' ? '(품번 없음)' : item.mpn}`).join(' · ') }}
        </p>
      </li>
    </ul>
    <p v-for="reason in reasons" :key="reason" class="opacity-80">
      {{ HINTS[reason] }}
      <RouterLink v-if="reason === 'unmapped_supplier'" :to="{ name: 'admin-partners' }" class="font-medium underline">파트너 관리</RouterLink>
    </p>
  </div>
</template>
