<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import type { ButtonGroupVariants } from "."
import { cn } from '@/next/lib/utils'
import { buttonGroupAdmFilterClass, buttonGroupVariants } from "."

const props = defineProps<{
  class?: HTMLAttributes["class"]
  orientation?: ButtonGroupVariants["orientation"]
  // 관리자 리뉴얼: adm-filter = 목록 출처 고르기 상자(index.ts 참고). orientation 은 쓰지 않는다.
  variant?: "default" | "adm-filter"
}>()
</script>

<template>
  <div
    role="group"
    data-slot="button-group"
    :data-orientation="props.orientation"
    :class="cn(props.variant === 'adm-filter' ? buttonGroupAdmFilterClass : buttonGroupVariants({ orientation: props.orientation }), props.class)"
  >
    <slot />
  </div>
</template>
