<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ADMIN_SMT_QUEUE_TABS, type AdminSmtQueueTab } from '@sp/api-contract';
import rowChevron from '@/assets/admin/chevron-row.svg';
import rowChevronWhite from '@/assets/admin/chevron-row-white.svg';
import { queryPage, queryString, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import SmtBoardOrderCells from '@/next/components/smt/SmtBoardOrderCells.vue';
import { smtCount } from '@/next/components/smt/smt-format';
import { smtInvoiceText, smtQueueAction, smtQueueBadge, smtQueueNote, smtStamp } from '@/next/components/smt/smt-production';
import { useAdminSmtQueue, type AdminSmtQueueFilters } from '@/next/components/smt/useAdminSmt';

// SMT 「생산·납품」 — 결제된 의뢰마다 한 줄, 자재가 모두 들어온 뒤부터 고객에게 보낼 때까지(docs/SMARTSMT_INTEGRATION.md §13.9 · §23).
//   탭은 단계 그대로다: 자재 검수 → 키팅 → SMT 작업 → 조립 검사 → 배송(보낼 것 · 같은 주문의 다른 의뢰를 기다리는 것 · 보낸 것)
// 자재가 들어오는 일은 앞 메뉴 「선적·입고」의 것이라 여기 탭이 없다 — 그 의뢰는 「전체」에만 흐리게 서고 누르면 「선적·입고」 탭으로 간다.
// 자재를 기다리지 않고 사유를 적어 먼저 시작한 의뢰는 그 단계의 탭에 있다.
// 여기는 찾는 곳이다: 단계를 바꾸고 배송 처리하는 일은 SMT 상세의 「생산·납품」 탭에서 한다.

const TAB_LABELS: Readonly<Record<AdminSmtQueueTab, string>> = {
  check: '자재 검수',
  kitting: '키팅',
  assembling: 'SMT 작업',
  inspecting: '조립 검사',
  delivery: '배송',
  all: '전체',
};
const EMPTY_TEXT: Readonly<Record<AdminSmtQueueTab, string>> = {
  check: '자재를 검수할 의뢰가 없습니다.',
  kitting: '키팅 중인 의뢰가 없습니다.',
  assembling: 'SMT 작업 중인 의뢰가 없습니다.',
  inspecting: '조립 검사 중인 의뢰가 없습니다.',
  delivery: '보낼 의뢰도, 배송 중인 의뢰도 없습니다.',
  all: '결제된 SMT 의뢰가 없습니다.',
};
/** 메뉴 배지가 세는 칸 — 지금 우리가 할 일(§13.20). 배송 탭은 보낼 수 있는 것만 센다(toShip). */
const ATTENTION: readonly AdminSmtQueueTab[] = ['check', 'delivery'];

const route = useRoute();
const router = useRouter();
const tab = ref<AdminSmtQueueTab>(queryTab(route.query.tab, ADMIN_SMT_QUEUE_TABS, 'check'));
const filters = ref<AdminSmtQueueFilters>({
  page: queryPage(route.query.page),
  pageSize: 20,
  tab: tab.value,
  q: queryString(route.query.q),
});
const { data, isFetching } = useAdminSmtQueue(filters);

const total = computed(() => data.value?.data.total ?? 0);
const counts = computed(() => data.value?.data.counts ?? null);
const tabs = computed<QueueTab<AdminSmtQueueTab>[]>(() =>
  ADMIN_SMT_QUEUE_TABS.map((key) => ({
    key,
    label: TAB_LABELS[key],
    count: counts.value?.[key] ?? null,
    attention: ATTENTION.includes(key),
    ...(key === 'delivery' ? { todo: counts.value?.toShip ?? null } : {}),
  })),
);

watch(tab, (key) => {
  filters.value = { ...filters.value, tab: key, page: 1 };
});
const searchText = ref(filters.value.q);
const applySearch = (): void => {
  filters.value = { ...filters.value, q: searchText.value.trim(), page: 1 };
};
const setPage = (page: number): void => {
  filters.value = { ...filters.value, page };
};
watch(
  filters,
  (value) => {
    replaceListQuery(router, route.query, { tab: value.tab, page: value.page, q: value.q });
  },
  { deep: true, immediate: true },
);

const rows = computed(() =>
  (data.value?.data.items ?? []).map((item) => {
    const action = smtQueueAction(item, route.fullPath);
    const sent = item.bucket === 'shipping' || item.bucket === 'closed';
    return {
      // 보낸 의뢰는 납기를 재촉하지 않는다 — 왼쪽 칸이 닫힌 의뢰로 읽게 한다.
      head: { ...item, bucket: sent ? 'closed' : item.bucket },
      item,
      action,
      badge: smtQueueBadge(item),
      note: smtQueueNote(item),
      arrived: item.materialTotal === 0 ? '—' : `${String(item.arrived)} / ${String(item.materialTotal)}`,
      stageAt: smtStamp(sent ? (item.delivery?.shippedAt ?? null) : item.stageAt),
      stageBy: sent ? '' : (item.stageBy ?? ''),
      invoice: smtInvoiceText(item.delivery),
      dimmed: item.bucket === 'materials' || item.bucket === 'closed',
    };
  }),
);
/** 찾는 의뢰가 다른 칸에 있으면 그렇다고 알린다 — 자재가 덜 들어온 의뢰는 「전체」에만 있다. */
const emptyText = computed(() => {
  const { q, tab: key } = filters.value;
  if (q === '') return EMPTY_TEXT[key];
  const elsewhere = counts.value?.all ?? 0;
  return key === 'all' || elsewhere === 0 ? '찾는 의뢰가 없습니다.' : `이 칸에는 없습니다 — 「전체」에서 ${String(elsewhere)}건을 찾았습니다.`;
});
</script>

<template>
  <div class="flex flex-col" data-testid="smt-queue-page">
    <PageHeader
      title="생산·납품"
      inline
      description="자재가 모두 들어온 SMT 의뢰를 만들고 고객에게 보냅니다. 희망 납기가 빠른 순입니다."
    />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]">
      <template #end>
        <SearchInput v-model="searchText" variant="boxed" input-class="sm:w-[280px]" placeholder="의뢰, 고객, 주문번호, 송장 검색" @search="applySearch" />
      </template>
    </QueueTabs>

    <!-- 표 — 「발주·EQ」 · 「선적·입고」 전체와 같은 짜임. 의뢰마다 한 줄이다.
         열 폭은 1440 화면(본문 1152px)에서도 단추까지 보이게 잡고, 넓으면 늘린다. -->
    <Table variant="adm" class="mt-5 min-w-[1152px] table-fixed">
      <colgroup>
        <col class="w-[186px] 2xl:w-[230px]">
        <col class="w-[108px] 2xl:w-[130px]">
        <col class="w-[104px]">
        <col class="w-[72px] 2xl:w-[84px]">
        <col class="w-[72px] 2xl:w-[84px]">
        <col>
        <col class="w-[116px] 2xl:w-[140px]">
        <col class="w-[154px] 2xl:w-[210px]">
        <col class="w-[126px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>의뢰</TableHead>
          <TableHead>고객명</TableHead>
          <TableHead>희망 납기</TableHead>
          <TableHead>수량</TableHead>
          <TableHead>자재 입고</TableHead>
          <TableHead>단계</TableHead>
          <TableHead>바뀐 때</TableHead>
          <TableHead>송장</TableHead>
          <TableHead><span class="sr-only">열기</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow
          v-for="row in rows"
          :key="row.item.orderRowId"
          class="h-[62px]"
          :data-dimmed="row.dimmed ? '' : undefined"
          :data-testid="`smt-queue-${String(row.item.orderRowId)}`"
          :data-bucket="row.item.bucket"
        >
          <SmtBoardOrderCells :item="row.head" :rowspan="1" :to="row.action.to" test-prefix="smt-queue" single />
          <TableCell><span class="text-sm leading-4 tabular-nums" data-testid="smt-queue-quantity">{{ smtCount(row.item.quantity) }}</span></TableCell>
          <TableCell>
            <span
              class="text-sm leading-4 tabular-nums"
              :class="row.item.materialsReady ? '' : 'text-adm-chip-warning font-bold'"
              :title="row.item.materialsReady ? '자재가 모두 들어왔습니다' : '아직 들어오지 않은 자재가 있습니다'"
              data-testid="smt-queue-materials"
            >{{ row.arrived }}</span>
          </TableCell>
          <TableCell>
            <span class="flex min-w-0 flex-col items-start gap-1 py-1">
              <span class="flex flex-wrap items-center gap-1">
                <StatusChip :variant="row.badge.variant" data-testid="smt-queue-stage">{{ row.badge.label }}</StatusChip>
                <!-- 끝나지 않은 고객 확인 요청 — 단계를 올리기 전에 정리한다. -->
                <StatusChip v-if="row.item.openEqs > 0" variant="warning" data-testid="smt-queue-eq">확인 요청 {{ row.item.openEqs }}</StatusChip>
              </span>
              <span v-if="row.note !== ''" class="text-adm-ink-4 font-noto max-w-full truncate text-xs leading-4" :title="row.note" data-testid="smt-queue-note">{{ row.note }}</span>
            </span>
          </TableCell>
          <TableCell>
            <span class="font-noto flex min-w-0 flex-col" data-testid="smt-queue-stage-at">
              <span class="text-sm leading-5 tabular-nums" :class="row.stageAt === '—' ? 'text-adm-ink-4' : ''">{{ row.stageAt }}</span>
              <span v-if="row.stageBy !== ''" class="text-adm-ink-4 truncate text-xs leading-4" :title="row.stageBy">{{ row.stageBy }}</span>
            </span>
          </TableCell>
          <TableCell>
            <span v-if="row.invoice !== ''" class="block truncate text-sm leading-5" :title="row.invoice" data-testid="smt-queue-invoice">{{ row.invoice }}</span>
            <span v-else class="text-adm-ink-4">—</span>
          </TableCell>
          <TableCell class="text-right">
            <Button v-if="row.action.to !== null" :variant="row.action.primary ? 'adm-primary' : 'adm-outline'" size="adm-xs" as-child>
              <RouterLink :to="row.action.to" :aria-label="`${row.item.title} ${row.action.label}`" data-testid="smt-queue-action">
                {{ row.action.label }}
                <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                  <img :src="row.action.primary ? rowChevronWhite : rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                </span>
              </RouterLink>
            </Button>
          </TableCell>
        </TableRow>
        <TableEmptyRow v-if="rows.length === 0" variant="adm" :colspan="9" :loading="isFetching" :text="emptyText" />
      </TableBody>
    </Table>

    <ListPagination variant="numbers" class="mt-[26px]" :page="filters.page" :page-size="filters.pageSize" :total="total" @update:page="setPage" />
  </div>
</template>
