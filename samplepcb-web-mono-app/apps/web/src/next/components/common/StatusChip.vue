<script setup lang="ts">
import { computed } from 'vue';
import type { BadgeVariant } from './badge-types';

// 상태 알약 — 피그마 Samplepcb_Admin 목록(2026-12-06, PCB 진행현황부터)의 모양: 높이 24 · 좌우 8 · 13px 굵게(Pretendard) ·
// 둥근 알약, 옅은 바탕 + 진한 글자. 색의 뜻은 Badge 와 같은 BadgeVariant 로 받는다(모듈 배지 사전을 그대로 쓴다 —
// pcb-badges.ts 의 { label, variant }). 새 디자인으로 옮긴 화면은 Badge 대신 이것을 쓴다.
//   success → 초록(#d6fce3/#00772f) · warning → 노랑(#fef9c2/#c26011) · info → 파랑(#d6e7fe/#1741e3)
//   danger·destructive → 빨강 · secondary·outline·default → 회색(#eff3f8/#0e172b, 시안의 '발주')
//   primary → 옅은 파랑(#ebf2ff/#1e64fd) — 진행 스텝퍼의 '지금 단계'(주문결제 상세 02-4-1). Badge 사전에는 없는 칩 전용 색.
// outline — 바탕 없이 같은 색의 옅은(40%) 테두리 + 진한 글자(02-1-1 BOM 선정 공급사의 API · RFQ 종류 알약).
const props = defineProps<{ variant: BadgeVariant | 'primary'; outline?: boolean }>();

const TONE: Readonly<Record<BadgeVariant | 'primary', string>> = {
  primary: 'bg-adm-chip-primary-soft text-adm-primary',
  success: 'bg-adm-chip-success-soft text-adm-chip-success',
  warning: 'bg-adm-chip-warning-soft text-adm-chip-warning',
  info: 'bg-adm-chip-info-soft text-adm-chip-info',
  danger: 'bg-adm-chip-danger-soft text-adm-chip-danger',
  destructive: 'bg-adm-chip-danger-soft text-adm-chip-danger',
  secondary: 'bg-adm-chip-neutral-soft text-adm-chip-neutral',
  outline: 'bg-adm-chip-neutral-soft text-adm-chip-neutral',
  default: 'bg-adm-chip-neutral-soft text-adm-chip-neutral',
};
const OUTLINE: Readonly<Record<BadgeVariant | 'primary', string>> = {
  primary: 'border-adm-primary/40 text-adm-primary',
  success: 'border-adm-chip-success/40 text-adm-chip-success',
  warning: 'border-adm-chip-warning/40 text-adm-chip-warning',
  info: 'border-adm-primary/40 text-adm-primary',
  danger: 'border-adm-chip-danger/40 text-adm-chip-danger',
  destructive: 'border-adm-chip-danger/40 text-adm-chip-danger',
  secondary: 'border-adm-line-strong text-adm-ink-2',
  outline: 'border-adm-line-strong text-adm-ink-2',
  default: 'border-adm-line-strong text-adm-ink-2',
};
const tone = computed(() => (props.outline ? `border ${OUTLINE[props.variant]}` : TONE[props.variant]));
</script>

<template>
  <span
    class="inline-flex h-6 shrink-0 items-center justify-center rounded-full px-2 text-center font-sans text-adm-sm leading-normal font-bold whitespace-nowrap"
    :class="tone"
  >
    <slot />
  </span>
</template>
