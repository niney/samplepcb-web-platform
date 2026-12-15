<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ExternalLinkIcon, RotateCwIcon, TriangleAlertIcon, XIcon } from '@lucide/vue';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import CaseCandidateDrawer from '@/next/pages/smartbom/case/CaseCandidateDrawer.vue';
import ItemsSection from '@/next/pages/smartbom/case/ItemsSection.vue';
import PartSelectionConfirmDialog from '@/next/pages/smartbom/case/dialogs/PartSelectionConfirmDialog.vue';
import { provideSmartbomCase } from '@/next/pages/smartbom/case/useSmartbomCase';

// SMT 견적 상세의 「부품 품목 확인」 — 그 주문의 BOM 견적(부품 블록의 quote_ref)을 관리자 BOM 상세와 **같은 표 · 같은 후보 서랍 · 같은 확인 창**으로
// 본다(docs/SMARTSMT_INTEGRATION.md §12.18). BOM Case 상세의 상태 묶음(provideSmartbomCase)을 주소 대신 받은 견적 번호로 만들어,
// 품목 표(ItemsSection — partsOnly) · 후보 서랍 · 부품 변경 확인 창이 그 컨텍스트를 그대로 쓴다.
//
// 여기서 하는 일은 BOM 견적에 저장된다(확인 기록 · 부품 변경) — 받은 견적서(SmartSMT)의 금액은 바뀌지 않는다.
// 행을 늘리거나 줄이는 일(부품 추가 · 수동 행 제거)과 RFQ 는 감춘다: 행이 견적서 부품 줄과 같은 순서여야 하고, 작성 중인 견적이라 RFQ 를 보내지 않는다.
const props = defineProps<{
  /** BOM 견적 번호(sp_bom_quote). */
  bomId: string;
  /** 열자마자 후보 서랍을 띄울 행(부품 구매 상세의 [후보·근거]) — 띄운 뒤 focused, BOM 견적을 읽지 못하면 failed 를 알린다. */
  focusItemId: string | null;
  /** SMT 상세가 알고 있는 BOM 견적의 판(updatedAt) — 이 화면이 본 것과 다르면 changed 를 알려 SMT 상세가 다시 읽게 한다. */
  syncedAt: string | null;
}>();
const emit = defineEmits<{ close: []; changed: []; focused: []; failed: [] }>();

const { detail, detailQuery, detailNotFound, detailErrorMessage, retryDetail, openPartSelection } = provideSmartbomCase({
  quoteId: computed<string | null>(() => props.bomId),
});

// 서랍 · 확인 창의 층 — 창은 body 에 붙은 순서대로 쌓인다(모두 z-50). 이 구획이 「주요 내용」 팝업보다 먼저 떠 있었으면 서랍이
// 팝업 아래에 깔리므로, 팝업에서 부를 때마다 새로 붙여 맨 위로 올린다(상태는 Case 컨텍스트에 있어 잃는 것이 없다).
const layerKey = ref(0);
// 부품 구매 상세의 [후보·근거] — 견적을 다 읽은 뒤 그 행의 후보 서랍을 연다.
watch(
  () => [props.focusItemId, detail.value] as const,
  ([itemId, quote]) => {
    if (itemId === null || quote === null) return;
    const item = quote.items.find((entry) => entry.id === itemId);
    if (item !== undefined) {
      layerKey.value += 1;
      openPartSelection(item, 'candidates');
    }
    emit('focused');
  },
  { immediate: true },
);

// 읽지 못했으면 서랍이 뜨지 않는다 — 팝업을 닫고 이 구획의 오류를 보이게 한다.
watch(
  () => props.focusItemId !== null && detail.value === null && detailQuery.isError.value,
  (failed) => {
    if (failed) emit('failed');
  },
  { immediate: true },
);

// BOM 견적이 바뀌면(부품 변경 · 확인 기록, 또는 그사이 SmartSMT 가 고침) SMT 상세의 요약(부품 구매)도 다시 읽게 한다.
watch(
  () => detail.value?.updatedAt,
  (updatedAt) => {
    if (updatedAt !== undefined && updatedAt !== props.syncedAt) emit('changed');
  },
  { immediate: true },
);
</script>

<template>
  <section class="flex scroll-mt-20 flex-col gap-3" data-testid="smt-parts-review">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2 class="text-sm font-semibold">부품 품목 확인</h2>
      <RouterLink
        :to="smartbomCaseTo(bomId)"
        target="_blank"
        class="text-primary inline-flex items-center gap-1 text-sm underline-offset-2 hover:underline"
        data-testid="smt-parts-review-bom"
      >
        BOM 견적 #{{ bomId }}
        <ExternalLinkIcon class="size-3.5" />
      </RouterLink>
      <p class="text-muted-foreground text-xs">
        관리자 BOM 상세와 같은 표입니다 — 확인 기록과 고른 부품은 이 BOM 견적에 저장됩니다. 받은 견적서의 부품 금액은 바뀌지 않습니다.
      </p>
      <Button variant="ghost" size="sm" class="ml-auto" data-testid="smt-parts-review-close" @click="emit('close')">
        <XIcon />
        닫기
      </Button>
    </div>

    <p v-if="detailQuery.isLoading.value" class="text-muted-foreground flex items-center gap-2 text-sm">
      <Spinner />
      BOM 견적을 불러오는 중…
    </p>
    <Alert v-else-if="detailQuery.isError.value" variant="destructive" size="sm" role="alert">
      <TriangleAlertIcon />
      <AlertDescription>
        <div class="flex flex-wrap items-center gap-3">
          <span>{{ detailNotFound ? 'BOM 견적을 찾을 수 없습니다 — 지워졌을 수 있습니다.' : detailErrorMessage }}</span>
          <Button v-if="!detailNotFound" variant="outline" size="sm" :disabled="detailQuery.isFetching.value" @click="retryDetail">
            <RotateCwIcon />
            다시 시도
          </Button>
        </div>
      </AlertDescription>
    </Alert>
    <template v-else-if="detail !== null">
      <Alert v-if="!detail.serviceOwned" variant="warning" size="sm" role="status">
        <TriangleAlertIcon />
        <AlertDescription>이 BOM 견적은 SmartSMT 서비스 계정의 견적이 아닙니다 — 여기서 고치지 말고 BOM 상세에서 확인하세요.</AlertDescription>
      </Alert>
      <ItemsSection parts-only title="품목 확인 · 부품 변경" />
    </template>

    <CaseCandidateDrawer :key="`drawer-${String(layerKey)}`" />
    <!-- 후보 서랍 위에 떠야 하므로 서랍보다 뒤에 둔다. -->
    <PartSelectionConfirmDialog :key="`confirm-${String(layerKey)}`" />
  </section>
</template>
