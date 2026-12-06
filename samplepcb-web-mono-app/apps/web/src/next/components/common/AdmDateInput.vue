<script setup lang="ts">
import icCalendar from '@/assets/admin/remit/ic-calendar.svg';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/next/components/ui/input-group';

// 관리자 팝업의 날짜 칸(02-5-1 송금일) — 왼쪽 달력 그림 + 날짜. 브라우저의 오른쪽 달력 단추는 감추고
// 칸 아무 데나 누르면 달력을 연다(시안엔 그림이 왼쪽 하나뿐이다). 값은 YYYY-MM-DD 그대로 주고받는다.
const props = defineProps<{ id: string; modelValue: string; min?: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const openPicker = (event: MouseEvent): void => {
  const input = event.currentTarget;
  if (input instanceof HTMLInputElement && typeof input.showPicker === 'function') {
    try {
      input.showPicker();
    } catch {
      // 사용자 동작 밖이거나 막힌 브라우저 — 키보드로 고치면 된다.
    }
  }
};
</script>

<template>
  <InputGroup variant="adm-sm">
    <InputGroupAddon>
      <img :src="icCalendar" alt="">
    </InputGroupAddon>
    <InputGroupInput
      :id="props.id"
      variant="adm-sm"
      type="date"
      :model-value="props.modelValue"
      :min="props.min"
      class="tabular-nums [&::-webkit-calendar-picker-indicator]:hidden"
      @update:model-value="emit('update:modelValue', String($event))"
      @click="openPicker"
    />
  </InputGroup>
</template>
