<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowRightIcon } from '@lucide/vue';
import {
  ADMIN_SMT_QUEUE_TABS,
  SMT_ASSEMBLY_STAGE_LABELS,
  SMT_PART_KIND_LABELS,
  SMT_SUPPLIED_KIND_LABELS,
  type AdminSmtQueueItemType,
  type AdminSmtQueueTab,
  type SmtAssemblyStage,
} from '@sp/api-contract';
import { queryPage, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smtQuoteTo } from '@/next/smt-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import { useAdminSmtQueue, type AdminSmtQueueFilters } from '@/next/components/smt/useAdminSmt';

// SMT 조립 · 배송 큐 — 결제된 SMT 의뢰가 지금 어느 칸에 있는가(docs/SMARTSMT_INTEGRATION.md §13.9).
//   자재 대기 → 조립 대기(자재가 다 들어왔다) → 조립 · 검사 중 → 배송 대기(조립 완료) → 배송함
// 여기는 찾는 곳이다: 단계를 올리고 배송 처리하는 일은 줄을 눌러 SMT 상세의 「주요 내용」 PCBA 묶음에서 한다(조작 경로 하나).
// 자재(PCB · 부품)의 발주 · 입고는 「발주·EQ」 · 「선적·입고」에서 그 트랙의 화면으로 한다.

const TAB_LABELS: Readonly<Record<AdminSmtQueueTab, string>> = {
  materials: '자재 대기',
  ready: '조립 대기',
  working: '조립 · 검사 중',
  to_ship: '배송 대기',
  shipped: '배송함',
  all: '전체',
};
/** 조립 대기 · 배송 대기가 "지금 할 일"이다. */
const ATTENTION: readonly AdminSmtQueueTab[] = ['ready', 'to_ship'];

const route = useRoute();
const router = useRouter();
// 처음 여는 칸은 조립 대기 — 메뉴 배지(조립 대기 + 배송 대기)가 센 칸의 앞쪽이다(§13.20).
const tab = ref<AdminSmtQueueTab>(queryTab(route.query.tab, ADMIN_SMT_QUEUE_TABS, 'ready'));
const filters = ref<AdminSmtQueueFilters>({ page: queryPage(route.query.page), pageSize: 20, tab: tab.value });
const { data, isFetching } = useAdminSmtQueue(filters);

const items = computed(() => data.value?.data.items ?? []);
const counts = computed(() => data.value?.data.counts ?? null);
const total = computed(() => data.value?.data.total ?? 0);

const tabCount = (key: AdminSmtQueueTab): number | null => {
  const c = counts.value;
  if (c === null) return null;
  return key === 'to_ship' ? c.toShip : c[key];
};
const tabs = computed<QueueTab<AdminSmtQueueTab>[]>(() =>
  ADMIN_SMT_QUEUE_TABS.map((key) => ({ key, label: TAB_LABELS[key], count: tabCount(key), attention: ATTENTION.includes(key) })),
);

watch(tab, (key) => {
  filters.value = { ...filters.value, tab: key, page: 1 };
});
const setPage = (page: number): void => {
  filters.value = { ...filters.value, page };
};
watch(
  filters,
  (value) => {
    replaceListQuery(router, route.query, { tab: value.tab, page: value.page, q: '' });
  },
  { deep: true, immediate: true },
);

const stageVariant = (stage: SmtAssemblyStage): 'secondary' | 'info' | 'warning' | 'success' =>
  stage === 'done' ? 'success' : stage === 'inspecting' ? 'warning' : stage === 'assembling' ? 'info' : 'secondary';

/** 이 줄에서 다음에 할 일 — 한 줄로. */
const nextText = (item: AdminSmtQueueItemType): string => {
  // 끝나지 않은 확인 요청이 있으면 조립 단계를 올리기 전에 그것부터다(조립 게이트 EQ_OPEN, docs §13.9).
  if (item.openEqs > 0 && (item.bucket === 'ready' || item.bucket === 'working')) return '고객 확인을 마친 뒤에 진행';
  switch (item.bucket) {
    case 'materials':
      // 시킨 파트와 고객이 보내는 자재(사급, §13.13)를 함께 말한다.
      return `입고 대기: ${[
        ...item.waiting.map((kind) => SMT_PART_KIND_LABELS[kind]),
        ...item.waitingSupplied.map((kind) => `${SMT_SUPPLIED_KIND_LABELS[kind]}(사급)`),
      ].join(' · ')}`;
    case 'ready':
      return '조립을 시작할 수 있습니다';
    case 'working':
      return item.stage === 'assembling' ? '조립 중 — 끝나면 검사로' : '검사 중 — 끝나면 조립 완료로';
    case 'to_ship':
      return '고객에게 배송 처리';
    default:
      return item.odStatus === '완료' ? '배송 완료' : '배송 중';
  }
};

const viewItems = computed(() =>
  items.value.map((item) => ({
    item,
    to: item.quoteRowId === null ? null : smtQuoteTo(item.quoteRowId, route.fullPath),
    stageLabel: SMT_ASSEMBLY_STAGE_LABELS[item.stage],
    stageVariant: stageVariant(item.stage),
    next: nextText(item),
  })),
);

// 주문일시 — 한국 스타일. 서버 값은 'YYYY-MM-DD HH:mm:ss'.
const fmtDate = (v: string | null): string =>
  v === null ? '—' : new Date(v.replace(' ', 'T')).toLocaleString('ko-KR', { year: 'numeric', month: 'numeric', day: 'numeric' });
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="smt-queue-page">
    <PageHeader title="조립·배송">
      <template #description>
        결제된 SMT 의뢰 — 자재가 모두 입고되면 <span class="text-foreground font-medium">조립 → 검사 → 조립 완료 → 고객 배송</span>으로
        나아갑니다. 단계는 의뢰를 열어 「주요 내용」의 PCBA 묶음에서 바꿉니다.
      </template>
    </PageHeader>

    <QueueTabs v-model="tab" :tabs="tabs" />

    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>SMT 의뢰</TableHead>
            <TableHead>고객</TableHead>
            <TableHead>주문</TableHead>
            <TableHead>자재</TableHead>
            <TableHead>조립</TableHead>
            <TableHead>할 일</TableHead>
            <TableHead class="w-0" />
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="v in viewItems" :key="v.item.orderRowId" :data-testid="`smt-queue-${v.item.orderRowId}`">
            <TableCell>
              <RouterLink v-if="v.to !== null" :to="v.to" class="text-primary hover:underline" data-testid="smt-queue-open">
                {{ v.item.title }}
              </RouterLink>
              <span v-else>{{ v.item.title }}</span>
              <span class="text-muted-foreground block font-mono text-xs">{{ v.item.orderId }}</span>
            </TableCell>
            <TableCell><CustomerCell :name="v.item.customerName" :mb-id="v.item.mbId" /></TableCell>
            <TableCell>
              <span class="text-muted-foreground font-mono text-xs">{{ v.item.odId }}</span>
              <span class="text-muted-foreground block text-xs">{{ fmtDate(v.item.orderedAt) }}</span>
            </TableCell>
            <TableCell>
              <Badge :variant="v.item.materialsReady ? 'success' : 'warning'" data-testid="smt-queue-materials">
                {{ v.item.materialsReady ? '입고 완료' : '입고 대기' }}
              </Badge>
            </TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center gap-1">
                <Badge :variant="v.stageVariant" data-testid="smt-queue-stage">{{ v.stageLabel }}</Badge>
                <Badge v-if="v.item.odStatus === '배송'" variant="info">배송 중</Badge>
                <Badge v-else-if="v.item.odStatus === '완료'" variant="success">배송 완료</Badge>
                <!-- 끝나지 않은 고객 확인 요청 — 단계를 올리기 전에 정리한다. -->
                <Badge v-if="v.item.openEqs > 0" variant="warning" data-testid="smt-queue-eq">확인 요청 {{ v.item.openEqs }}</Badge>
              </span>
            </TableCell>
            <TableCell class="text-muted-foreground text-xs">{{ v.next }}</TableCell>
            <TableCell>
              <Button v-if="v.to !== null" variant="outline" size="xs" as-child>
                <RouterLink :to="v.to">
                  열기
                  <ArrowRightIcon />
                </RouterLink>
              </Button>
            </TableCell>
          </TableRow>
          <TableEmptyRow v-if="items.length === 0" :colspan="7" :loading="isFetching" text="해당 칸의 의뢰가 없습니다." />
        </TableBody>
      </Table>
    </TableCard>

    <ListPagination
      v-if="data !== undefined"
      :page="filters.page"
      :page-size="filters.pageSize"
      :total="total"
      @update:page="setPage"
    />
  </div>
</template>
