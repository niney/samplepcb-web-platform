<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { cn } from '@/next/lib/utils'
import { useTableVariant } from "./context"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()

const variant = useTableVariant()
// adm 첫 칸 들여쓰기(14px)는 표의 첫 열에만 — rowspan 묶음의 이어지는 줄(TableRow 에 data-row-continued)은 첫 열이
// 위 줄에 묶여 있어 DOM 의 첫 칸이 둘째 열이다. 그 칸까지 들여 쓰면 묶음 안 둘째 줄만 오른쪽으로 밀린다.
</script>

<template>
  <td
    data-slot="table-cell"
    :class="
      cn(
        'p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 *:[[role=checkbox]]:translate-y-0.5',
        variant === 'adm' && 'py-0 pr-1.5 pl-0 first:pl-3.5 last:pr-3.5 [[data-row-continued]>&]:first:pl-0',
        props.class,
      )
    "
  >
    <slot />
  </td>
</template>
