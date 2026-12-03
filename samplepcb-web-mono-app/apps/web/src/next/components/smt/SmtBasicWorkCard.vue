<script setup lang="ts">
import SectionCard from '@/next/components/common/SectionCard.vue';

// 「기본 제공 작업」 카드 — smteyes Order 화면 맨 끝의 한 줄(docs/SMARTSMT_INTEGRATION.md §12.10).
// smteyes 도 고정 문구다 — 견적서에 칸이 없다. 문구를 그대로 둔다(PCB 분할 · 세척 · 완충 및 외부포장은 조립비에 포함, 0원).
</script>

<template>
  <SectionCard data-testid="smt-basic-work">
    <template #title>기본 제공 작업</template>
    <template #meta>PCB 분할 · 세척 · 완충 및 외부포장 — 조립비에 포함</template>
    <template #actions>
      <span class="text-base font-semibold whitespace-nowrap tabular-nums">0원</span>
    </template>
  </SectionCard>
</template>
