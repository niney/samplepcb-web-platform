<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { cn } from '@/next/lib/utils'
import { useTableVariant } from "./context"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()

const variant = useTableVariant()
</script>

<template>
  <td
    data-slot="table-cell"
    :class="
      cn(
        'p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 *:[[role=checkbox]]:translate-y-0.5',
        variant === 'adm' && 'py-0 pr-1.5 pl-0 first:pl-3.5 last:pr-3.5',
        props.class,
      )
    "
  >
    <slot />
  </td>
</template>
