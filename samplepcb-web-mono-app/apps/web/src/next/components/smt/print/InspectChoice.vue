<script setup lang="ts" generic="T extends string">
import { AUTO_BG, TEAL } from './inspection-style';

// 검사성적서의 고르는 칸 — 양식의 「□ 양호 □ 이상 …」. 적는 동안에는 누르면 고르고(다시 누르면 비운다), 보는 동안에는 표시만 한다.
const props = withDefaults(
  defineProps<{
    options: readonly { value: T; label: string }[];
    modelValue: T | null;
    editable: boolean;
    /** 화면 낭독기와 시험이 읽는 이름. */
    label: string;
    auto?: boolean;
    testId?: string;
  }>(),
  { auto: false, testId: '' },
);
const emit = defineEmits<{ 'update:modelValue': [value: T | null] }>();

const BOX = `display: inline-flex; align-items: center; justify-content: center; width: 3.3mm; height: 3.3mm; margin-right: 1.2mm; border: 0.25mm solid #60788a; border-radius: 0.5mm; background: #fff; color: ${TEAL}; font-size: 9pt; font-weight: 800; line-height: 1; flex: none`;
const ITEM = 'display: inline-flex; align-items: center; white-space: nowrap; font: inherit; color: inherit; background: none; border: 0; padding: 0.4mm 0.6mm; margin: 0';
const pick = (value: T): void => {
  emit('update:modelValue', props.modelValue === value ? null : value);
};
</script>

<template>
  <span
    role="radiogroup"
    :aria-label="label"
    :data-testid="testId === '' ? undefined : testId"
    :data-value="modelValue ?? ''"
    :style="`display: flex; flex-wrap: wrap; align-items: center; gap: 0.6mm 3mm; border-radius: 0.8mm; padding: 0 0.8mm; ${editable && auto ? `background: ${AUTO_BG}` : ''}`"
  >
    <template v-for="option in options" :key="option.value">
      <button
        v-if="editable"
        type="button"
        role="radio"
        :aria-checked="modelValue === option.value"
        :data-option="option.value"
        :style="`${ITEM}; cursor: pointer`"
        @click="pick(option.value)"
      >
        <span :style="BOX">{{ modelValue === option.value ? '✓' : '' }}</span>{{ option.label }}
      </button>
      <span v-else role="radio" :aria-checked="modelValue === option.value" :style="ITEM">
        <span :style="BOX">{{ modelValue === option.value ? '✓' : '' }}</span>{{ option.label }}
      </span>
    </template>
  </span>
</template>
