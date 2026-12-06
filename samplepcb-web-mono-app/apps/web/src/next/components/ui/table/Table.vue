<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { computed, provide } from "vue"
import { cn } from '@/next/lib/utils'
import { TABLE_VARIANT_KEY, type TableVariant } from "./context"

// 관리자 리뉴얼: variant — default(shadcn 기본)·adm(피그마 목록 표). context.ts 참고.
const props = defineProps<{
  class?: HTMLAttributes["class"]
  variant?: TableVariant
}>()

const variant = computed<TableVariant>(() => props.variant ?? "default")
provide(TABLE_VARIANT_KEY, variant)
</script>

<template>
  <div data-slot="table-container" class="relative w-full overflow-auto">
    <table data-slot="table" :class="cn('w-full caption-bottom text-sm', variant === 'adm' && 'font-noto text-adm-ink', props.class)">
      <slot />
    </table>
  </div>
</template>
