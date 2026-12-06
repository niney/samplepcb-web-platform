<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { XIcon } from '@lucide/vue';
import icCaret from '@/assets/admin/ic-caret-down.svg';
import icCalendar from '@/assets/admin/remit/ic-calendar.svg';
import { Button } from '@/next/components/ui/button';

// 목록의 날짜 조건 한 상자 — 피그마 Samplepcb_Admin 「02-4 PCB_PCB발주EQ」(276:120415, 2026-12-06): 검색 상자 왼쪽에
// 테두리 상자(높이 36 · 모서리 6) 하나 — 고르기(14px 중간 + 꺾쇠 9×4.5) | 세로선 28 | 달력 16 + 날짜.
// 시안의 'day ▾' 자리는 고르는 방식(하루 · 기간)과 빠른 선택(오늘 · 이번 달 …)을 한 고르기에 담는다. 적용 단추는 없다 —
// 날짜가 다 차면 바로 적용하고(기간은 시작 ≤ 끝일 때), 적용 중이면 상자 끝의 ✕ 가 지운다.
// from·to 는 적용된 값(목록 쿼리, YYYY-MM-DD), 입력 중인 날짜·방식·오류는 이 안에서만 든다. 하루도 from=to 로 보낸다.
export interface AdmDatePreset {
  key: string;
  label: string;
  range: () => { from: string; to: string };
}

const props = withDefaults(
  defineProps<{
    from: string;
    to: string;
    /** 고르기의 두 방식 이름 — 예) { single: '납기일', range: '납기 기간' } */
    labels: { single: string; range: string };
    presets?: readonly AdmDatePreset[];
    /** 상자 title — 무엇을 기준으로 거르는지(예: 발주서의 확정 납기). */
    hint?: string;
  }>(),
  { presets: () => [], hint: '' },
);
const emit = defineEmits<{ apply: [from: string, to: string]; clear: [] }>();

type Mode = 'single' | 'range';
const applied = computed(() => props.from !== '' && props.to !== '');
const mode = ref<Mode>(applied.value && props.from !== props.to ? 'range' : 'single');
const choice = ref<string>(mode.value);
const single = ref(applied.value && props.from === props.to ? props.from : '');
const rangeFrom = ref(mode.value === 'range' ? props.from : '');
const rangeTo = ref(mode.value === 'range' ? props.to : '');
const error = ref('');

// 바깥에서 조건이 지워지면(탭 이동 · 협력사 집계로 넘어감) 입력도 비운다.
watch(applied, (on) => {
  if (on) return;
  single.value = '';
  rangeFrom.value = '';
  rangeTo.value = '';
  error.value = '';
  if (choice.value !== 'single' && choice.value !== 'range') choice.value = mode.value;
});

const tryApply = (): void => {
  const from = mode.value === 'single' ? single.value : rangeFrom.value;
  const to = mode.value === 'single' ? single.value : rangeTo.value;
  if (from === '' || to === '') return;
  if (from > to) {
    error.value = '끝 날짜가 시작 날짜보다 빠릅니다.';
    return;
  }
  error.value = '';
  emit('apply', from, to);
};

const onChoice = (event: Event): void => {
  const value = (event.target as HTMLSelectElement).value;
  error.value = '';
  if (value === 'single' || value === 'range') {
    mode.value = value;
    choice.value = value;
    return;
  }
  const preset = props.presets.find((p) => p.key === value);
  if (preset === undefined) return;
  const range = preset.range();
  choice.value = value;
  if (range.from === range.to) {
    mode.value = 'single';
    single.value = range.from;
  } else {
    mode.value = 'range';
    rangeFrom.value = range.from;
    rangeTo.value = range.to;
  }
  emit('apply', range.from, range.to);
};

// 날짜를 손으로 고치면 빠른 선택 표시는 풀린다(고른 이름과 날짜가 어긋나 보이지 않게).
const onDate = (target: 'single' | 'from' | 'to', event: Event): void => {
  const value = (event.target as HTMLInputElement).value;
  if (target === 'single') single.value = value;
  else if (target === 'from') rangeFrom.value = value;
  else rangeTo.value = value;
  choice.value = mode.value;
  tryApply();
};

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

const clear = (): void => {
  single.value = '';
  rangeFrom.value = '';
  rangeTo.value = '';
  error.value = '';
  choice.value = mode.value;
  emit('clear');
};

const DATE_CLASS =
  'font-noto text-adm-nav-ink h-6 border-0 bg-transparent p-0 text-sm leading-6 font-medium tabular-nums outline-none [&::-webkit-calendar-picker-indicator]:hidden';
</script>

<template>
  <div class="flex flex-col gap-1">
    <div
      class="border-adm-line-strong flex h-9 items-center gap-3 rounded-md border bg-white pr-3.5 pl-4 focus-within:border-adm-action"
      :title="hint === '' ? undefined : hint"
      data-date-filter
    >
      <span class="relative flex items-center">
        <select
          :value="choice"
          :aria-label="`${labels.single} 검색 방식`"
          class="font-noto text-adm-nav-ink h-6 cursor-pointer appearance-none bg-transparent pr-4.25 text-sm leading-6 font-medium outline-none"
          @change="onChoice"
        >
          <option value="single">{{ labels.single }}</option>
          <option value="range">{{ labels.range }}</option>
          <option v-for="p in presets" :key="p.key" :value="p.key">{{ p.label }}</option>
        </select>
        <span class="pointer-events-none absolute right-0 h-[4.5px] w-[9px]">
          <img :src="icCaret" alt="" class="absolute inset-[-16.67%_-8.33%] block max-w-none">
        </span>
      </span>
      <span class="bg-adm-line-strong h-7 w-px shrink-0" aria-hidden="true" />
      <span class="flex items-center gap-1.5">
        <img :src="icCalendar" alt="" class="size-4 shrink-0">
        <input
          v-if="mode === 'single'"
          type="date"
          :value="single"
          :aria-label="labels.single"
          :class="DATE_CLASS"
          @change="onDate('single', $event)"
          @click="openPicker"
        >
        <template v-else>
          <input
            type="date"
            :value="rangeFrom"
            :aria-label="`${labels.range} 시작일`"
            :class="DATE_CLASS"
            @change="onDate('from', $event)"
            @click="openPicker"
          >
          <span class="text-adm-ink-4 text-sm">~</span>
          <input
            type="date"
            :value="rangeTo"
            :aria-label="`${labels.range} 종료일`"
            :class="DATE_CLASS"
            @change="onDate('to', $event)"
            @click="openPicker"
          >
        </template>
      </span>
      <Button
        v-if="applied"
        variant="adm-text"
        size="adm-icon"
        :aria-label="`${labels.single} 조건 지우기`"
        title="날짜 조건 지우기"
        @click="clear"
      >
        <XIcon class="size-3.5" />
      </Button>
    </div>
    <p v-if="error !== ''" role="alert" class="text-adm-danger text-xs font-medium">{{ error }}</p>
  </div>
</template>
