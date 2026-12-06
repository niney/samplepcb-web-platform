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
  <tr
    data-slot="table-row"
    :class="cn(
      'hover:bg-muted/50 data-[state=selected]:bg-muted border-b transition-colors',
      variant === 'adm' && 'border-adm-line bg-background hover:bg-adm-head/60 data-[state=selected]:bg-adm-chip-info-soft/40',
      props.class,
    )"
  >
    <slot />
  </tr>
</template>
