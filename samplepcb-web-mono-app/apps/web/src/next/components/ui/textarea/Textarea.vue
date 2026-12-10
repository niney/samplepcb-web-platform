<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { useVModel } from "@vueuse/core"
import { cn } from '@/next/lib/utils'

const props = defineProps<{
  class?: HTMLAttributes["class"]
  defaultValue?: string | number
  modelValue?: string | number
  // 관리자 리뉴얼: adm-sm = 피그마 Samplepcb_Admin 상세(02-1-1 BOM 검토·고객 회신)의 메모칸 — Input adm-sm 과 같은
  // 테두리 #d9d9d9 · 모서리 6 · Noto 13px 중간 · 좌우 12 · 위아래 6, 그림자 없음. 높이는 내용에 맞춰 는다(field-sizing).
  variant?: "default" | "adm-sm"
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
  <textarea
    v-model="modelValue"
    data-slot="textarea"
    :class="cn(
      'border-input placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 flex field-sizing-content min-h-16 w-full rounded-md border bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-3 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm',
      variant === 'adm-sm' && 'border-adm-line-strong text-adm-ink placeholder:text-adm-placeholder font-noto bg-background dark:bg-background text-adm-sm md:text-adm-sm min-h-12 rounded-md px-3 py-1.5 leading-[1.3] font-medium shadow-none',
      props.class,
    )"
  />
</template>
