<script setup lang="ts">
import { computed } from 'vue';
import { neededQty } from '@sp/utils';
import CandidateDrawer from '@/next/components/bom/CandidateDrawer.vue';
import { useSmartbomCaseContext } from './useSmartbomCase';

// 품목 표의 [후보·근거] · [부품 검색·변경]이 여는 후보 서랍 — Case 상세(CaseExternals)와 SMT 견적 상세의 「부품 품목 확인」
// (pages/smt/quote/SmtPartsReview.vue, docs/SMARTSMT_INTEGRATION.md §12.18)이 같이 쓴다. 상태 · 조작은 Case 컨텍스트의 것 그대로다.
// 부품 변경 확인 창(PartSelectionConfirmDialog)은 이 서랍 위에 떠야 하므로 서랍보다 뒤에 둔다.
const {
  detail,
  candidateItemId,
  candidateQuery,
  candidateItem,
  candidateSelection,
  candidateSelectionError,
  candidateSelectionUnavailableReason,
  candidateSelectionNotice,
  candidateForceSelectionAllowed,
  candidateDrawerView,
  requestCandidateSelection,
  requestCatalogSelection,
  closePartSelection,
} = useSmartbomCaseContext();

const candidateNeeded = computed(() => {
  const item = candidateItem.value;
  const quote = detail.value;
  return item === null || quote === null ? 1 : neededQty(item.bomQty, quote.setQty, quote.spareQty);
});
</script>

<template>
  <CandidateDrawer
    :open="candidateItemId !== null"
    :context="candidateQuery.data.value?.data ?? null"
    :loading="candidateQuery.isLoading.value"
    :failed="candidateQuery.isError.value"
    :read-only="candidateSelectionUnavailableReason !== null"
    :selecting="candidateSelection.isPending.value"
    :catalog-selecting="candidateSelection.isPending.value"
    :selection-error="candidateSelectionError"
    :selection-locked-reason="candidateSelectionNotice ?? ''"
    :force-selection-allowed="candidateForceSelectionAllowed"
    :interaction-locked="candidateSelection.isPending.value"
    :initial-view="candidateDrawerView"
    :search-initial-query="candidateItem?.mpn ?? ''"
    :current-part-id="candidateItem?.partId ?? null"
    :needed="candidateNeeded"
    :usd-krw-rate="detail?.usdKrwRateUsed ?? null"
    :search-refresh-enabled="false"
    @select="requestCandidateSelection"
    @catalog-select="requestCatalogSelection"
    @close="closePartSelection"
  />
</template>
