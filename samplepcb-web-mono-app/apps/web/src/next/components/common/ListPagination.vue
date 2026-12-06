<script setup lang="ts">
import { computed } from 'vue';
import pageArrow from '@/assets/admin/page-next.svg';
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationNext,
  PaginationPrevious,
} from '@/next/components/ui/pagination';

// 목록 바닥 — 왼쪽 총 건수(#summary 로 교체 가능), 오른쪽 쪽 번호. 한 쪽뿐이면 번호를 숨기고 건수만 남긴다.
// page 는 1부터. 쪽을 옮기면 update:page 만 내고, 선택 해제 등 부수 효과는 호출부가 한다.
//
// variant="numbers" — 피그마 Samplepcb_Admin 목록 바닥(2026-12-06, PCB 진행현황부터): 가운데에 쪽 번호 다섯 개(16px,
// 18px 간격 — 지금 쪽은 파란 굵은 밑줄)와 양옆 화살표(끝이면 흐리게)만. 총 건수는 탭 알약이 말하므로 두지 않는다.
const props = withDefaults(
  defineProps<{
    page: number;
    pageSize: number;
    total: number;
    variant?: 'default' | 'numbers';
  }>(),
  { variant: 'default' },
);
const emit = defineEmits<{ 'update:page': [page: number] }>();

const totalPages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)));

// numbers — 지금 쪽을 가운데 두는 다섯 칸 창(양끝에서는 창이 끝에 붙는다). 창 밖에 쪽이 남으면 첫 쪽·끝 쪽을
// 양끝에 붙이고 사이를 '…'로 잇는다(1 … 5 6 7 8 9 … 819) — 이관 주문처럼 수백 쪽이면 끝으로 한 번에 갈 길이 있어야 한다.
const WINDOW = 5;
type PageItem = number | 'gap-start' | 'gap-end';
const windowPages = computed<PageItem[]>(() => {
  const last = totalPages.value;
  const start = Math.max(1, Math.min(props.page - Math.floor(WINDOW / 2), last - WINDOW + 1));
  const end = Math.min(last, start + WINDOW - 1);
  const items: PageItem[] = Array.from({ length: Math.max(0, end - start + 1) }, (_, index) => start + index);
  if (start > 1) items.unshift(...(start > 2 ? [1, 'gap-start' as const] : [1]));
  if (end < last) items.push(...(end < last - 1 ? ['gap-end' as const, last] : [last]));
  return items;
});
const go = (page: number): void => {
  if (page >= 1 && page <= totalPages.value && page !== props.page) emit('update:page', page);
};
</script>

<template>
  <nav v-if="variant === 'numbers'" class="flex justify-center" aria-label="쪽 번호">
    <div v-if="total > 0" class="flex items-center gap-6">
      <button
        type="button"
        class="relative h-2.5 w-1.5 shrink-0 disabled:opacity-30"
        :disabled="page <= 1"
        aria-label="이전 쪽"
        @click="go(page - 1)"
      >
        <img :src="pageArrow" alt="" class="absolute inset-[-10%_-16.67%] block max-w-none rotate-180">
      </button>
      <ol class="flex items-center gap-4.5 text-center text-base leading-normal whitespace-nowrap">
        <li v-for="item in windowPages" :key="item">
          <span v-if="typeof item !== 'number'" class="text-adm-page-ink" aria-hidden="true">…</span>
          <button
            v-else
            type="button"
            class="tabular-nums"
            :class="item === page
              ? 'text-adm-page-active font-bold underline'
              : 'text-adm-page-ink hover:text-adm-page-active font-medium'"
            :aria-current="item === page ? 'page' : undefined"
            :aria-label="`${item}쪽`"
            @click="go(item)"
          >
            {{ item }}
          </button>
        </li>
      </ol>
      <button
        type="button"
        class="relative h-2.5 w-1.5 shrink-0 disabled:opacity-30"
        :disabled="page >= totalPages"
        aria-label="다음 쪽"
        @click="go(page + 1)"
      >
        <img :src="pageArrow" alt="" class="absolute inset-[-10%_-16.67%] block max-w-none">
      </button>
    </div>
  </nav>
  <div v-else class="flex flex-wrap items-center justify-between gap-3">
    <!-- #summary 로 요약 문구를 바꿀 수 있다(예: "박스 N건 · 발주 M건"). -->
    <p class="text-muted-foreground text-sm">
      <slot name="summary">
        총 <span class="text-foreground font-medium tabular-nums">{{ total.toLocaleString('ko-KR') }}</span>건
      </slot>
    </p>
    <Pagination
      v-if="totalPages > 1"
      :page="page"
      :total="total"
      :items-per-page="pageSize"
      :sibling-count="1"
      show-edges
      class="mx-0 w-auto justify-end"
      @update:page="emit('update:page', $event)"
    >
      <PaginationContent v-slot="{ items }">
        <PaginationPrevious>
          <span>이전</span>
        </PaginationPrevious>
        <template v-for="(item, index) in items" :key="index">
          <PaginationItem v-if="item.type === 'page'" :value="item.value" :is-active="item.value === page">
            {{ item.value }}
          </PaginationItem>
          <PaginationEllipsis v-else :index="index" />
        </template>
        <PaginationNext>
          <span>다음</span>
        </PaginationNext>
      </PaginationContent>
    </Pagination>
  </div>
</template>
