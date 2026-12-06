<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { cn } from '@/next/lib/utils'
import { useTableVariant } from "./context"

const props = defineProps<{
  class?: HTMLAttributes["class"]
  // 관리자 리뉴얼: ruled = 상세 화면(02-1-1) 섹션 표 — 머리 윗선이 섹션을 여는 검은 1px 선이 된다(목록 표는 위아래 회색 선).
  ruled?: boolean
}>()

const variant = useTableVariant()
</script>

<template>
  <thead
    data-slot="table-header"
    :class="cn(
      '[&_tr]:border-b',
      variant === 'adm' && '[&_tr]:border-adm-line [&_tr]:bg-adm-head [&_tr]:hover:bg-adm-head [&_tr]:border-y',
      variant === 'adm' && ruled && '[&_tr]:border-t-adm-strong',
      props.class,
    )"
  >
    <slot />
  </thead>
</template>
