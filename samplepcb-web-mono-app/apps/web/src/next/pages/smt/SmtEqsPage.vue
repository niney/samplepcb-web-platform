<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  ADMIN_SMT_EQ_TABS,
  SMT_EQ_STATUS_LABELS,
  SMT_EQ_TOPIC_LABELS,
  type AdminSmtEqTab,
  type AdminSmtEqType,
  type SmtEqStatus,
} from '@sp/api-contract';
import { queryPage, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smtQuoteTo } from '@/next/smt-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import { smtDateTime } from '@/next/components/smt/smt-format';
import { useAdminSmtEqs, type AdminSmtEqFilters } from '@/next/components/smt/useAdminSmt';

// SMT 고객 확인 요청 목록 — 의뢰를 가로질러 "회신이 왔는가"를 본다(docs/SMARTSMT_INTEGRATION.md §13.9).
// SMT 메뉴 「발주·EQ」의 탭으로 뜬다. 요청을 쓰고 마치는 일은 그 의뢰의 상세(조립) · 스마트 BOM 의 Case(부품)에서 한다 —
// 여기는 찾는 곳이다. 줄을 누르면 SMT 상세로 간다. PCB 제조 확인은 같은 화면의 PCB 탭(발주·EQ)에 있다.

const TAB_LABELS: Readonly<Record<AdminSmtEqTab, string>> = {
  answered: '회신 옴',
  requested: '회신 대기',
  done: '끝남',
  all: '전체',
};
// 회신이 온 것이 "지금 할 일"이다 — 확인을 마쳐야 조립이 나아간다.
const TAB_ORDER: readonly AdminSmtEqTab[] = ['answered', 'requested', 'done', 'all'];

const route = useRoute();
const router = useRouter();
const tab = ref<AdminSmtEqTab>(queryTab(route.query.tab, ADMIN_SMT_EQ_TABS, 'answered'));
const filters = ref<AdminSmtEqFilters>({ page: queryPage(route.query.page), pageSize: 20, tab: tab.value });
const { data, isFetching } = useAdminSmtEqs(filters);

const items = computed(() => data.value?.data.items ?? []);
const counts = computed(() => data.value?.data.counts ?? null);
const total = computed(() => data.value?.data.total ?? 0);
const tabs = computed<QueueTab<AdminSmtEqTab>[]>(() =>
  TAB_ORDER.map((key) => ({ key, label: TAB_LABELS[key], count: counts.value?.[key] ?? null, attention: key === 'answered' })),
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

const STATUS_VARIANTS: Readonly<Record<SmtEqStatus, 'warning' | 'info' | 'success' | 'secondary'>> = {
  requested: 'warning',
  answered: 'info',
  closed: 'success',
  canceled: 'secondary',
};
const viewItems = computed(() =>
  items.value.map((eq) => ({
    eq,
    to: eq.quoteRowId === null ? null : smtQuoteTo(eq.quoteRowId, route.fullPath, { section: 'eq' }),
    statusLabel: SMT_EQ_STATUS_LABELS[eq.status],
    statusVariant: STATUS_VARIANTS[eq.status],
    topicLabel: SMT_EQ_TOPIC_LABELS[eq.topic],
    first: eq.items[0]?.question ?? '',
  })),
);
const more = (eq: AdminSmtEqType): string => (eq.items.length > 1 ? ` 외 ${String(eq.items.length - 1)}건` : '');
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="smt-eqs-page">
    <PageHeader title="고객 확인 요청">
      <template #description>
        SMT 의뢰의 고객에게 보낸 확인 요청(조립 · 부품) — <span class="text-foreground font-medium">회신이 오면 확인을 마쳐야</span>
        조립이 나아갑니다. 요청은 SMT 상세(조립)와 스마트 BOM 의 Case(부품)에서 씁니다.
      </template>
    </PageHeader>

    <QueueTabs v-model="tab" :tabs="tabs" />

    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>SMT 의뢰</TableHead>
            <TableHead>고객</TableHead>
            <TableHead>구분</TableHead>
            <TableHead>확인할 것</TableHead>
            <TableHead>요청</TableHead>
            <TableHead>회신</TableHead>
            <TableHead class="text-center">상태</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="v in viewItems" :key="v.eq.id" :data-testid="`smt-eq-row-${v.eq.id}`">
            <TableCell>
              <RouterLink v-if="v.to !== null" :to="v.to" class="text-primary hover:underline" data-testid="smt-eq-row-open">
                {{ v.eq.title }}
              </RouterLink>
              <span v-else>{{ v.eq.title }}</span>
              <span class="text-muted-foreground block font-mono text-xs">{{ v.eq.orderId }}</span>
            </TableCell>
            <TableCell><CustomerCell :name="v.eq.ownerName ?? ''" :mb-id="v.eq.ownerMbId" /></TableCell>
            <TableCell><Badge variant="outline">{{ v.topicLabel }}</Badge></TableCell>
            <TableCell class="max-w-96">
              <span class="block truncate" :title="v.first">{{ v.first }}</span>
              <span v-if="more(v.eq) !== ''" class="text-muted-foreground text-xs">{{ more(v.eq) }}</span>
            </TableCell>
            <TableCell class="text-muted-foreground text-xs">{{ smtDateTime(v.eq.requestedAt) }}</TableCell>
            <TableCell class="text-muted-foreground text-xs">{{ smtDateTime(v.eq.answeredAt) }}</TableCell>
            <TableCell class="text-center"><Badge :variant="v.statusVariant">{{ v.statusLabel }}</Badge></TableCell>
          </TableRow>
          <TableEmptyRow v-if="items.length === 0" :colspan="7" :loading="isFetching" text="해당 상태의 확인 요청이 없습니다." />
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
