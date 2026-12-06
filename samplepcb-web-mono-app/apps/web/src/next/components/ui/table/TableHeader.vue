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
  <thead
    data-slot="table-header"
    :class="cn(
      '[&_tr]:border-b',
      variant === 'adm' && '[&_tr]:border-adm-line [&_tr]:bg-adm-head [&_tr]:hover:bg-adm-head [&_tr]:border-y',
      props.class,
    )"
  >
    <slot />
  </thead>
</template>
