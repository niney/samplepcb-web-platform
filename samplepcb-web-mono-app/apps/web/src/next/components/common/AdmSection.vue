<script setup lang="ts">
import { ChevronRightIcon } from '@lucide/vue';
import { Button } from '@/next/components/ui/button';

// 상세 화면 섹션 — 피그마 Samplepcb_Admin 「02-1-1 PCB_진행현황 상세」(2026-12-06). 카드 상자 대신 평평한 덩어리:
//   머리 24px 줄(제목 16px 굵게 · 우측 동작) → 설명 한 줄(14px 회색, 선택) → 14px 아래 본문(검은 1px 윗선).
//   · ruled=false 면 본문 윗선을 그리지 않는다 — 표를 담을 때는 표 머리(TableHeader ruled)가 그 선이 된다.
//   · collapsed 면 머리 줄만 남기고 [펼치기]를 둔다(진입 맥락이 접어 둔 섹션 — SectionCard 의 collapsible 짝).
//   · 제목의 건수는 count 로 — "협력사 견적요청 (1)".
const props = withDefaults(
  defineProps<{
    title: string;
    count?: number | null;
    ruled?: boolean;
    collapsed?: boolean;
  }>(),
  { count: null, ruled: true, collapsed: false },
);
const emit = defineEmits<{ expand: [] }>();
</script>

<template>
  <section class="flex flex-col gap-3.5">
    <header class="flex flex-col gap-2">
      <div class="flex min-h-6 flex-wrap items-center justify-between gap-2">
        <h2 class="text-adm-heading text-adm-base font-sans font-semibold">
          <slot name="title">{{ props.title }}</slot><template v-if="props.count !== null"> ({{ props.count }})</template>
        </h2>
        <div class="flex flex-wrap items-center gap-2">
          <slot v-if="!props.collapsed" name="actions" />
          <Button v-if="props.collapsed" variant="adm-outline" size="adm-xs" @click="emit('expand')">
            <ChevronRightIcon class="size-3.5" />
            펼치기
          </Button>
        </div>
      </div>
      <p v-if="$slots.description !== undefined && !props.collapsed" class="text-adm-ink-2 text-adm-md font-sans">
        <slot name="description" />
      </p>
    </header>
    <template v-if="!props.collapsed">
      <slot name="notice" />
      <div :class="props.ruled ? 'border-adm-strong border-t' : ''">
        <slot />
      </div>
    </template>
  </section>
</template>
