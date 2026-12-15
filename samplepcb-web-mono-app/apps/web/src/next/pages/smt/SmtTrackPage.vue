<script setup lang="ts">
import { computed, defineAsyncComponent, provide, type Component } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ADMIN_ORIGIN_KEY } from '@/next/lib/admin-origin';
import { queryTab } from '@/next/lib/list-query';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import MaskScope from '@/next/components/pcb/MaskScope.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import { useSmtBadgeCounts } from '@/next/components/smt/useAdminSmt';
import { SMT_TRACK_STAGES, type SmtTrackStage } from '@/next/smt-navigation';

// SMT 메뉴의 단계 화면 — 발주·EQ · 선적·입고 (docs/SMARTSMT_INTEGRATION.md §13.8).
//
// SMT 의뢰는 PCB · 부품 · 메탈마스크 · SMT 조립으로 나뉜다. 두 화면 모두 「전체」(의뢰 하나를 한 묶음으로, §20 · §22)로 열린다.
// 나머지는 [PCB | 부품 | 메탈마스크 | SMT] 탭으로 갈라, SMT 밖의 탭에는 **그 트랙의 목록 화면을 그대로** 띄운다 —
// "SMT 의뢰의 파트만" 걸러서(출처 origin=smt). 같은 건이 PCB · 메탈마스크 · 스마트 BOM 메뉴에도 보이고, 일은 어느 쪽에서 열어도 같은 화면에서 한다.
// 화면 · 규칙을 두 벌 만들지 않는다: 여기는 탭과 출처만 정한다.
//
// 메탈마스크(§19)는 PCB 화면을 쓰되 출처가 다르다(stencil) — 그 탭만 MaskScope 로 한 겹 더 싼다.
//
// 주소: ?track=all|pcb|parts|stencil|smt 가 이 화면의 탭이다. 안쪽 목록은 자기 상태(tab · page · q)를 같은 주소에 싣는다 —
// 탭을 바꾸면 안쪽 상태는 버린다(다른 목록의 탭 이름이 섞이지 않게).
//
// 탭 건수(§13.20) = 그 탭 안 화면의 강조 칸 건수(SMT 건만). 숫자는 서버 한 곳(/smt/badge-counts)이 안쪽 목록과 같은 조건으로 센다.
// 왼쪽 메뉴 배지는 「전체」의 할 일(의뢰 수)이다 — 「전체」는 의뢰를, 나머지 탭은 Case · 발주서 · 선적을 센다.
const props = defineProps<{ stage: SmtTrackStage }>();

provide(ADMIN_ORIGIN_KEY, 'smt');

type TrackKey = 'all' | 'smt' | 'pcb' | 'stencil' | 'parts';
interface TrackTab {
  key: TrackKey;
  label: string;
  component: Component;
}
const page = (loader: () => Promise<{ default: Component }>): Component => defineAsyncComponent(loader);

const TABS: Readonly<Record<SmtTrackStage, readonly TrackTab[]>> = {
  // 발주 · EQ — 결제된 의뢰의 PCB · 메탈마스크 · 부품을 그 트랙에서 발주한다. PCB 의 제조 확인(EQ)은 발주 화면에 있고, 고객은 SMT 주문내역에서 답한다.
  // 순서는 견적서 · SMT 상세의 「주요 내용」과 같다(PCB · 부품 · 메탈마스크).
  pos: [
    { key: 'all', label: '전체', component: page(() => import('./SmtPoBoardPage.vue')) },
    { key: 'pcb', label: 'PCB', component: page(() => import('@/next/pages/pcb/PcbPosPage.vue')) },
    { key: 'parts', label: '부품', component: page(() => import('@/next/pages/smartbom/SmartbomPosPage.vue')) },
    { key: 'stencil', label: '메탈마스크', component: page(() => import('@/next/pages/pcb/PcbPosPage.vue')) },
    // SMT 의 고객 확인 요청(조립 · 부품, §13.9) — 한 회차형. PCB 의 제조 확인은 PCB 탭의 발주 화면에 있다.
    { key: 'smt', label: 'SMT 확인 요청', component: page(() => import('./SmtEqsPage.vue')) },
  ],
  // 선적 · 입고 — 자재가 samplepcb 에 들어오면 조립을 시작할 수 있다.
  logistics: [
    { key: 'all', label: '전체', component: page(() => import('./SmtLogisticsBoardPage.vue')) },
    { key: 'pcb', label: 'PCB', component: page(() => import('@/next/pages/pcb/PcbShipmentsPage.vue')) },
    { key: 'parts', label: '부품', component: page(() => import('@/next/pages/smartbom/SmartbomLogisticsPage.vue')) },
    { key: 'stencil', label: '메탈마스크', component: page(() => import('@/next/pages/pcb/PcbShipmentsPage.vue')) },
  ],
};

const route = useRoute();
const router = useRouter();
const tabs = computed(() => TABS[props.stage]);
const keys = computed(() => tabs.value.map((tab) => tab.key));
const track = computed<TrackKey>({
  get: () => queryTab(route.query.track, keys.value, keys.value[0] ?? 'pcb'),
  // 안쪽 목록의 탭 · 쪽 · 검색어는 버린다 — 탭마다 다른 목록이다.
  set: (key) => void router.replace({ query: { track: key } }),
});
const badges = useSmtBadgeCounts(computed(() => true));
const tabCount = (key: TrackKey): number | null => {
  const counts = badges.data.value;
  if (counts === undefined) return null;
  const stage: Partial<Record<TrackKey, number>> = counts[props.stage];
  return stage[key] ?? null;
};
const queueTabs = computed<QueueTab<TrackKey>[]>(() =>
  tabs.value.map((tab) => ({ key: tab.key, label: tab.label, count: tabCount(tab.key), attention: true })),
);
const active = computed(() => tabs.value.find((tab) => tab.key === track.value) ?? tabs.value[0]);
const stageLabel = computed(() => SMT_TRACK_STAGES[props.stage]);
</script>

<template>
  <div class="flex flex-col gap-4" data-testid="smt-track-page">
    <div class="flex flex-col gap-1">
      <p class="text-muted-foreground text-xs">
        SMT · {{ stageLabel }} — SMT 의뢰에 속한 건만 보입니다. 같은 건이 그 트랙의 메뉴에도 [SMT] 표지로 보입니다.
      </p>
      <QueueTabs v-model="track" :tabs="queueTabs" data-testid="smt-track-tabs" />
    </div>
    <!-- 탭마다 다른 목록 화면 — key 로 갈아 끼워 앞 탭의 상태가 남지 않게 한다. -->
    <MaskScope v-if="active !== undefined && active.key === 'stencil'" :key="`${stage}:stencil`">
      <component :is="active.component" />
    </MaskScope>
    <component :is="active.component" v-else-if="active !== undefined" :key="`${stage}:${track}`" />
  </div>
</template>
