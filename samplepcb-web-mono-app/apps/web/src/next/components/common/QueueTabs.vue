<script setup lang="ts" generic="T extends string">
import { Badge } from '@/next/components/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@/next/components/ui/tabs';
import type { QueueTab } from './queue-tabs';

// 워크큐 탭 — 옛 관리자 화면과 같은 밑줄 탭(2026-10-06 사용자 결정): 줄 전체에 밑줄 한 줄, 활성 탭은 주 색 글자+밑줄,
// 탭이 많으면 다음 줄로 넘긴다(주문 상태 16칸도 이것 하나). 탭마다 건수 알약을 붙이고 null 이면(아직 모름) 비운다.
// attention 탭은 "지금 내가 움직여야 하는 칸"이라 건수가 있을 때 경고 알약으로 띄운다.
// 오른쪽 end 슬롯에는 검색 등 목록 도구를 둔다 — 탭과 같은 줄, 밑줄 위(좁은 화면에서는 아래로 내려간다).
//
// variant="pill" — 피그마 Samplepcb_Admin 목록 탭(2026-12-06, PCB 진행현황부터): 밑줄 없이 테두리 알약이 늘어서고
// 건수는 알약 대신 라벨 뒤에 '·건수'로 붙는다(예: 견적·67). 새 디자인으로 옮긴 화면만 켠다.
// 다만 attention 탭에 건수가 있으면 '·건수' 대신 옅은 노랑 작은 알약으로 띄운다 — 시안은 한 모양뿐이지만 "지금 내가
// 움직여야 하는 칸"을 옛 밑줄 탭(노란 건수 알약)처럼 갈라 보여야 한다(2026-12-06 사용자 결정). 선택된 파란 탭 위에서도 읽힌다.
// 칸의 일부만 내 차례면(todo) '·건수' 뒤에 그 수만 노란 알약으로 붙는다 — SMT 생산·납품의 배송(보낼 것 + 이미 보낸 것).
const props = withDefaults(defineProps<{ tabs: readonly QueueTab<T>[]; variant?: 'line' | 'pill' }>(), {
  variant: 'line',
});
const model = defineModel<T>({ required: true });

/** 노란 알약의 수 — 내 차례가 없으면 0. */
const todoOf = (tab: QueueTab<T>): number => (tab.attention === true ? (tab.todo ?? tab.count ?? 0) : 0);
/** '·건수'를 적는가 — 알약이 칸 전체를 말하고 있으면 겹쳐 적지 않는다. */
const showsCount = (tab: QueueTab<T>): boolean => tab.count !== null && tab.count !== undefined && (todoOf(tab) === 0 || todoOf(tab) !== tab.count);

const select = (value: string | number): void => {
  const match = props.tabs.find((tab) => tab.key === value);
  if (match !== undefined) model.value = match.key;
};
</script>

<template>
  <div
    class="flex flex-wrap justify-between gap-x-3 gap-y-2"
    :class="variant === 'pill' ? 'items-center' : 'items-end border-b'"
  >
    <Tabs :model-value="model" class="min-w-0" @update:model-value="select">
      <TabsList :variant="variant === 'pill' ? 'pill' : 'line'">
        <!-- data-tab · data-count · data-todo · data-attention — 배지 숫자와 탭 숫자를 대조하는 e2e 가 읽는다(docs/SMARTSMT_INTEGRATION.md §13.20). -->
        <TabsTrigger
          v-for="tab in tabs"
          :key="tab.key"
          :value="tab.key"
          :data-tab="tab.key"
          :data-count="tab.count ?? undefined"
          :data-todo="tab.todo ?? undefined"
          :data-attention="tab.attention === true ? 'true' : undefined"
        >
          <template v-if="variant === 'pill'">
            {{ tab.label }}<template v-if="showsCount(tab)"><span class="font-normal" aria-hidden="true">·</span><span class="tabular-nums">{{ tab.count }}</span></template><span
              v-if="todoOf(tab) > 0"
              class="bg-adm-chip-warning-soft text-adm-chip-warning ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-bold tabular-nums"
            >{{ todoOf(tab) }}</span>
          </template>
          <template v-else>
            {{ tab.label }}
            <Badge
              v-if="tab.count !== null && tab.count !== undefined"
              :variant="todoOf(tab) > 0 ? 'warning' : 'secondary'"
              class="tabular-nums"
            >
              {{ tab.count }}
            </Badge>
          </template>
        </TabsTrigger>
      </TabsList>
    </Tabs>
    <div v-if="$slots.end !== undefined" class="flex flex-wrap items-center gap-2" :class="variant === 'pill' ? '' : 'pb-1.5'">
      <slot name="end" />
    </div>
  </div>
</template>
