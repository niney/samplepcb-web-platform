<script setup lang="ts">
import { computed } from 'vue';
import { AUTO_BG } from './inspection-style';

// 검사성적서의 글 칸 하나 — 적는 동안에는 입력칸, 보는(인쇄하는) 동안에는 글이다. 입력칸째 인쇄하면 긴 글이 잘리므로 인쇄는 글로만 한다.
const props = withDefaults(
  defineProps<{
    modelValue: string;
    editable: boolean;
    /** 화면 낭독기와 시험이 읽는 이름. */
    label: string;
    type?: 'text' | 'date' | 'number';
    multiline?: boolean;
    /** 자동으로 채운 값 그대로다 — 적는 동안 옅게 칠한다. */
    auto?: boolean;
    align?: 'left' | 'center' | 'right';
    placeholder?: string;
    maxlength?: number;
    testId?: string;
  }>(),
  { type: 'text', multiline: false, auto: false, align: 'left', placeholder: '', maxlength: 60, testId: '' },
);
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const box = computed(
  () =>
    `box-sizing: border-box; width: 100%; min-width: 0; font: inherit; color: inherit; text-align: ${props.align}; border: 0.25mm solid #c6d3da; border-radius: 0.8mm; padding: 0.7mm 1.4mm; background: ${props.auto ? AUTO_BG : '#fff'}`,
);
const onInput = (event: Event): void => {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) emit('update:modelValue', target.value);
};
</script>

<template>
  <textarea
    v-if="editable && multiline"
    :value="modelValue"
    :aria-label="label"
    :placeholder="placeholder"
    :maxlength="maxlength"
    :data-testid="testId === '' ? undefined : testId"
    rows="3"
    :style="`${box}; resize: vertical; display: block`"
    @input="onInput"
  />
  <input
    v-else-if="editable"
    :type="type"
    :value="modelValue"
    :aria-label="label"
    :placeholder="placeholder"
    :maxlength="maxlength"
    :inputmode="type === 'number' ? 'numeric' : undefined"
    :min="type === 'number' ? 0 : undefined"
    :data-testid="testId === '' ? undefined : testId"
    :style="box"
    @input="onInput"
  >
  <span v-else :data-testid="testId === '' ? undefined : testId" :style="`display: block; width: 100%; min-width: 0; text-align: ${align}; white-space: pre-wrap; overflow-wrap: anywhere`">{{ modelValue }}</span>
</template>
