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
  <th
    data-slot="table-head"
    :class="cn(
      'text-foreground h-10 px-2 text-left align-middle font-medium whitespace-nowrap [&:has([role=checkbox])]:pr-0 *:[[role=checkbox]]:translate-y-0.5',
      variant === 'adm' && 'text-adm-ink-3 h-9 py-0 pr-1.5 pl-0 text-xs leading-6 font-normal first:pl-3.5 last:pr-3.5',
      props.class,
    )"
  >
    <slot />
  </th>
</template>
