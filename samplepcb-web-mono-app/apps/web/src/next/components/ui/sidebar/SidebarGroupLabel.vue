<script setup lang="ts">
import type { PrimitiveProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { Primitive } from "reka-ui"
import { cn } from '@/next/lib/utils'

// 관리자 리뉴얼: adm = 피그마 Samplepcb_Admin 셸(2026-12-06)의 모듈 이름 — 11px 굵게 회색(#96969e), 줄 높이 130%, 좌우 여백 없음.
const props = defineProps<PrimitiveProps & {
  class?: HTMLAttributes["class"]
  variant?: "default" | "adm"
}>()
</script>

<template>
  <!-- @vue-expect-error exactOptionalPropertyTypes — reka-ui 선택 prop 이 undefined 를 받지 않는다(scripts/next-ui-expect-errors.mjs) -->
  <Primitive
    data-slot="sidebar-group-label"
    data-sidebar="group-label"
    :as="as"
    :as-child="asChild"
    :class="cn(
      'text-sidebar-foreground/70 ring-sidebar-ring flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium outline-hidden transition-[margin,opacity] duration-200 ease-linear focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0',
      'group-data-[collapsible=icon]:pointer-events-none group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:select-none group-data-[collapsible=icon]:opacity-0',
      variant === 'adm' && 'text-adm-nav-label text-adm-xs h-auto px-0 font-semibold',
      props.class)"
  >
    <slot />
  </Primitive>
</template>
