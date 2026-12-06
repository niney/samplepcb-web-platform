<script setup lang="ts">
import { CheckIcon, MinusIcon } from '@lucide/vue';
import { Checkbox } from '@/next/components/ui/checkbox';

// 표 선택 체크박스 — 행용과 머리(전체 선택)용 공용. 머리는 부분 선택이면 'indeterminate'.
// 클릭이 행 클릭(상세 열기)으로 번지지 않게 막는다.
// variant 'adm' = 피그마 Samplepcb_Admin 목록 표(2026-12-06)의 18px 선택칸(ui/checkbox 의 같은 이름).
withDefaults(
  defineProps<{
    checked: boolean | 'indeterminate';
    label: string;
    disabled?: boolean;
    variant?: 'default' | 'adm';
  }>(),
  { disabled: false, variant: 'default' },
);
const emit = defineEmits<{ change: [checked: boolean] }>();
</script>

<template>
  <Checkbox
    :model-value="checked"
    :aria-label="label"
    :disabled="disabled"
    :variant="variant"
    @click.stop
    @update:model-value="emit('change', $event === true)"
  >
    <template #default="{ state }">
      <MinusIcon v-if="state === 'indeterminate'" class="size-3.5" />
      <CheckIcon v-else class="size-3.5" />
    </template>
  </Checkbox>
</template>
