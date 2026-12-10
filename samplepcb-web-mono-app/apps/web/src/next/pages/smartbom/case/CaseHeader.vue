<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { formatDate } from '@/lib/format';
import icBack from '@/assets/admin/case/ic-back.svg';
import icTrash from '@/assets/admin/ic-trash.svg';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { smartbomQuoteStatusBadge } from '@/next/components/smartbom/smartbom-badges';
import { Button } from '@/next/components/ui/button';
import { NEXT_SMARTBOM_ROUTES } from '@/next/smartbom-navigation';
import { safeSmtCrossReturnTo, smtQuoteTo } from '@/next/smt-navigation';
import { useSmartbomCaseContext } from './useSmartbomCase';

// Case 머리 — 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」(324:3953, 2026-12-10):
//   ← [BOM] 제목(24px 굵게) · Case 번호(회색 14px) · [견적서 미리보기][메일][Case 삭제].
// 앞의 파란 표지는 진행현황 목록과 같은 규칙 — SMT 의뢰의 부품 파트면 [SMT](그 의뢰로 가는 길), 아니면 [BOM].
// SMT 파트 제목은 서버가 '[SMT] ' 를 붙여 저장해 표지와 겹치지 않게 떼어 보인다.
// 상태 배지는 두지 않는다(PCB 상세와 같은 결정) — 아래 스텝퍼가 같은 것을 말한다. 스텝퍼에 없는 마감 · 취소만 알약으로 남긴다.
// 삭제는 PCB Case 상세와 같은 자리·같은 모양(2026-10-06 사용자 결정 — 옛 화면은 맨 아래 '위험 구역'이었다).
const { detail, caseNo, patch, openEstimatePreview, mailOpen, caseDeleteOpen } = useSmartbomCaseContext();

// SMT 의뢰에서 건너왔으면(§13.8) 그 의뢰로 돌아간다 — 아니면 진행현황.
const route = useRoute();
const smtReturn = computed(() => safeSmtCrossReturnTo(route.query.returnTo));
const backLabel = computed(() =>
  smtReturn.value === null ? '진행현황' : smtReturn.value.includes('/smt/quotes/') ? 'SMT 의뢰' : 'SMT 메뉴',
);
const bareTitle = computed(() => (detail.value?.title ?? '').replace(/^\[SMT\]\s*/, ''));
const endChip = computed(() => {
  const status = detail.value?.status;
  return status === 'closed' || status === 'canceled' ? smartbomQuoteStatusBadge(status) : null;
});
</script>

<template>
  <header class="flex flex-wrap items-end gap-x-2.5 gap-y-2">
    <div class="flex min-w-0 items-center gap-3.25">
      <RouterLink
        :to="smtReturn ?? { name: NEXT_SMARTBOM_ROUTES.cases }"
        class="shrink-0"
        :aria-label="backLabel"
        :title="backLabel"
        data-testid="case-back"
      >
        <img :src="icBack" alt="">
      </RouterLink>
      <h1 v-if="detail !== null" class="font-noto text-adm-title truncate text-2xl font-bold" :title="detail.title">
        <RouterLink
          v-if="detail.smtParent !== null && detail.smtParent.quoteRowId !== null"
          :to="smtQuoteTo(detail.smtParent.quoteRowId, route.fullPath)"
          class="text-adm-primary hover:underline"
          data-testid="smt-tag"
          title="이 부품 파트를 낳은 SMT 의뢰로 갑니다"
        >
          [SMT]
        </RouterLink><span v-else class="text-adm-primary">{{ detail.smtParent !== null ? '[SMT]' : '[BOM]' }}</span>
        {{ bareTitle }}
      </h1>
    </div>
    <template v-if="detail !== null">
      <span class="text-adm-ink text-adm-md pb-0.75 font-sans leading-4 whitespace-nowrap tabular-nums">{{ caseNo }}</span>
      <StatusChip v-if="endChip !== null" :variant="endChip.variant" class="mb-0.5">{{ endChip.label }}</StatusChip>
      <!-- 취소된 견적 — 고객에게 고지한 날이 지나면 자동 정리가 지운다(통합 메뉴 "삭제 기록"). -->
      <span
        v-if="detail.status === 'canceled' && detail.purgeAfter !== null"
        class="text-adm-ink-4 text-adm-sm pb-0.75 font-sans"
        data-testid="case-purge-date"
      >
        {{ formatDate(detail.purgeAfter) }} 이후 자동 삭제
      </span>
      <div class="ml-2.5 flex items-center gap-1.5">
        <!-- 견적서(§6.8) — 확정 전이면 시트가 "가안" 표기. 회신 전이면 현재 입력값을 먼저 저장한다. -->
        <Button variant="adm-outline" size="adm-xs" :disabled="patch.isPending.value" @click="void openEstimatePreview()">
          견적서 미리보기
        </Button>
        <!-- 빠른 메일(§6.15) — 고객에게 바로 한 통. -->
        <Button variant="adm-soft" size="adm-xs" class="w-12" @click="mailOpen = true">메일</Button>
        <!-- 영구 삭제 — 목록 행이 아니라 상세 단건에만 둔다(오작동 방지). 삭제를 막는 발주·선적을 정리하는 곳이
             바로 이 화면이라 정리하고 곧장 지울 수 있게 머리에 둔다. 차단·경고 판정은 대화상자(서버 정본). -->
        <Button variant="adm-danger" size="adm-xs" @click="caseDeleteOpen = true">
          <img :src="icTrash" alt="">
          Case 삭제
        </Button>
      </div>
    </template>
  </header>
</template>
