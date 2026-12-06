<script setup lang="ts">
import type { DialogTitleProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { reactiveOmit } from "@vueuse/core"
import { DialogTitle, useForwardProps } from "reka-ui"
import { cn } from '@/next/lib/utils'

// 관리자 리뉴얼: adm = 관리자 팝업 머리 줄 제목(02-5-1) — Pretendard 16px 굵게 · 줄 높이 normal.
const props = defineProps<DialogTitleProps & { class?: HTMLAttributes["class"], variant?: "default" | "adm" }>()

const delegatedProps = reactiveOmit(props, "class", "variant")

const forwardedProps = useForwardProps(delegatedProps)
</script>

<template>
  <!-- @vue-expect-error exactOptionalPropertyTypes — reka-ui 선택 prop 이 undefined 를 받지 않는다(scripts/next-ui-expect-errors.mjs) -->
  <DialogTitle
    data-slot="dialog-title"
    v-bind="forwardedProps"
    :class="cn('text-lg leading-none font-semibold', props.variant === 'adm' && 'text-adm-title font-sans text-base leading-normal font-bold', props.class)"
  >
    <slot />
  </DialogTitle>
</template>
