<script setup lang="ts">
import imgNodata from '@/assets/admin/case/img-nodata.png';

// 빈 상태 상자 — 피그마 Samplepcb_Admin 상세(02-1-1)의 A/S 빈 칸: 높이 150 · 옅은 바탕 · 아래 #eee 선,
// 가운데 구름 그림(60) + 18px 띄운 안내 글(14px · 줄 높이 1.7≈24px · 흐린 남회색). 줄마다 슬롯 한 줄씩 넣는다.
</script>

<template>
  <div class="bg-adm-empty border-adm-line flex h-37.5 items-center justify-center gap-4.5 border-b">
    <img :src="imgNodata" alt="" class="size-15 shrink-0">
    <p class="font-noto text-adm-hint text-sm leading-6">
      <slot />
    </p>
  </div>
</template>
