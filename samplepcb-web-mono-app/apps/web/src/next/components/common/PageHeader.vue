<script setup lang="ts">
// 화면 머리 — 제목·설명·우측 동작. 리뉴얼 화면은 전부 이 한 모양으로 시작한다.
// 설명에 강조 등 마크업이 필요하면 description 슬롯을 쓴다(문자열 prop 보다 우선).
// inline — 피그마 Samplepcb_Admin 모양(2026-12-06, PCB 진행현황부터): 제목 24px 굵게(Noto Sans KR) 오른쪽에
// 설명 13px 회색을 한 줄로 잇는다(18px 띄움, 아래끝 맞춤). 새 디자인으로 옮긴 화면만 켠다.
defineProps<{
  title: string;
  description?: string;
  inline?: boolean;
}>();
</script>

<template>
  <header v-if="inline" class="flex flex-wrap items-end justify-between gap-4">
    <div class="flex min-w-0 flex-wrap items-end gap-x-4.5 gap-y-1">
      <h1 class="font-noto text-adm-title text-2xl leading-8 font-bold">{{ title }}</h1>
      <p
        v-if="$slots.description !== undefined || description !== undefined"
        class="text-adm-ink-2 text-adm-sm pb-0.5"
      >
        <slot name="description">{{ description }}</slot>
      </p>
    </div>
    <div v-if="$slots.actions !== undefined" class="flex shrink-0 flex-wrap items-center gap-2">
      <slot name="actions" />
    </div>
  </header>
  <header v-else class="flex flex-wrap items-start justify-between gap-4">
    <div class="min-w-0 space-y-1">
      <h1 class="text-xl font-semibold tracking-tight">{{ title }}</h1>
      <p v-if="$slots.description !== undefined || description !== undefined" class="text-muted-foreground text-sm">
        <slot name="description">{{ description }}</slot>
      </p>
    </div>
    <div v-if="$slots.actions !== undefined" class="flex shrink-0 flex-wrap items-center gap-2">
      <slot name="actions" />
    </div>
  </header>
</template>
