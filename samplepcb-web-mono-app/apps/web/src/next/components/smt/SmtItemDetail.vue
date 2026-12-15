<script setup lang="ts">
// 「주요 내용」 팝업의 본문 틀(docs/SMARTSMT_INTEGRATION.md §16) — 안내 띠(#notice) 묶음 + 본문. 제목 · 요약 · 금액은 팝업의 머리가 그린다.
// 띠가 하나도 없으면(모두 v-if 로 빠짐) 테두리 상자도 감춘다.
</script>

<template>
  <div class="flex flex-col gap-3">
    <div v-if="$slots.notice" class="overflow-hidden rounded-md border empty:hidden [&>*:last-child]:border-b-0">
      <slot name="notice" />
    </div>
    <slot />
  </div>
</template>
