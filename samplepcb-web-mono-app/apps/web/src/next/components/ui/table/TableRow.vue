<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { cn } from '@/next/lib/utils'
import { useTableVariant } from "./context"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()

const variant = useTableVariant()
// adm — rowspan 묶음의 마지막 줄(data-group-end)은 진한 선으로 닫는다. 묶음 안의 줄 사이 선과 같으면 어디까지가 한 건인지 안 보인다.
// data-sub 는 위 줄에 딸린 줄 · 합계 줄 — 옅은 바탕으로 가른다.
// data-dimmed 는 이미 끝나 볼 일이 없는 줄(배송한 의뢰)을 흐리게 둔다.
</script>

<template>
  <tr
    data-slot="table-row"
    :class="cn(
      'hover:bg-muted/50 data-[state=selected]:bg-muted data-sub:bg-muted/40 border-b transition-colors',
      variant === 'adm' && 'border-adm-line bg-background hover:bg-adm-head/60 data-[state=selected]:bg-adm-chip-info-soft/40 data-dimmed:opacity-60 data-group-end:border-adm-line-strong',
      props.class,
    )"
  >
    <slot />
  </tr>
</template>
