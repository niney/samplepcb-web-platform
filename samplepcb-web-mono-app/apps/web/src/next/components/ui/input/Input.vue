<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { useVModel } from "@vueuse/core"
import { cn } from '@/next/lib/utils'

const props = defineProps<{
  defaultValue?: string | number
  modelValue?: string | number
  class?: HTMLAttributes["class"]
  // 관리자 리뉴얼: adm = 피그마 Samplepcb_Admin 목록의 검색칸(2026-12-06) — 36px · 테두리 #d9d9d9 · 모서리 6 ·
  // Noto 14px 중간 · 흐린 회색 placeholder · 그림자 없음. 좌우 13px = 시안 14px − 테두리 1px(피그마 테두리는 상자 안쪽에 그린다).
  // type=search 의 지우기 단추는 숨긴다 — Chrome 은 빈 칸에서도 그 자리(약 26px)를 비워 두어 시안 placeholder 가 잘린다.
  // adm-sm = 관리자 팝업의 입력칸(02-5-1 송금 원장) — 32px · Noto 13px 중간 · 좌우 12px, 테두리·모서리·placeholder 는 adm 과 같다.
  variant?: "default" | "adm" | "adm-sm"
}>()

const emits = defineEmits<{
  (e: "update:modelValue", payload: string | number): void
}>()

// @ts-expect-error exactOptionalPropertyTypes — reka-ui 선택 prop 이 undefined 를 받지 않는다(scripts/next-ui-expect-errors.mjs)
const modelValue = useVModel(props, "modelValue", emits, {
  passive: true,
  defaultValue: props.defaultValue,
})
</script>

<template>
  <input
    v-model="modelValue"
    data-slot="input"
    :class="cn(
      'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input h-8 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
      'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3',
      'aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive',
      variant === 'adm' && 'border-adm-line-strong text-adm-ink placeholder:text-adm-placeholder font-noto bg-background dark:bg-background h-9 rounded-md px-3.25 text-sm leading-6 font-medium shadow-none md:text-sm [&::-webkit-search-cancel-button]:hidden',
      variant === 'adm-sm' && 'border-adm-line-strong text-adm-ink placeholder:text-adm-placeholder font-noto bg-background dark:bg-background text-adm-sm md:text-adm-sm h-8 rounded-md px-3 leading-6 font-medium shadow-none',
      props.class,
    )"
  >
</template>
