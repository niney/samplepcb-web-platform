<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { cn } from '@/next/lib/utils'

const props = defineProps<{
  class?: HTMLAttributes["class"]
  // 관리자 리뉴얼: adm-sm = 팝업 입력칸(Input adm-sm 짝, 02-5-1) — 32px · 테두리 #d9d9d9 · 그림자 없음. 안의 입력칸에도 variant="adm-sm".
  variant?: "default" | "adm-sm"
}>()
</script>

<template>
  <div
    data-slot="input-group"
    role="group"
    :class="cn(
      'group/input-group border-input dark:bg-input/30 relative flex w-full items-center rounded-md border shadow-xs transition-[color,box-shadow] outline-none',
      'h-8 min-w-0 has-[>textarea]:h-auto',

      // Variants based on alignment.
      'has-[>[data-align=inline-start]]:[&>input]:pl-2',
      'has-[>[data-align=inline-end]]:[&>input]:pr-2',
      'has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-start]]:[&>input]:pb-3',
      'has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-end]]:[&>input]:pt-3',

      // Focus state.
      'has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-ring/50 has-[[data-slot=input-group-control]:focus-visible]:ring-3',

      // Error state.
      'has-[[data-slot][aria-invalid=true]]:ring-destructive/20 has-[[data-slot][aria-invalid=true]]:border-destructive dark:has-[[data-slot][aria-invalid=true]]:ring-destructive/40',

      props.variant === 'adm-sm' && 'border-adm-line-strong bg-background dark:bg-background shadow-none',

      props.class,
    )"
  >
    <slot />
  </div>
</template>
