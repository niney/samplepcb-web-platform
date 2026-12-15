<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ADMIN_SMT_LOGI_TABS, type AdminSmtLogiTab } from '@sp/api-contract';
import rowChevron from '@/assets/admin/chevron-row.svg';
import rowChevronWhite from '@/assets/admin/chevron-row-white.svg';
import { queryPage, queryString, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smtQuoteTo } from '@/next/smt-navigation';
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
import {
  SMT_LOGI_KIND_LABELS,
  smtLogiAction,
  smtLogiCarrierText,
  smtLogiDay,
  smtLogiDueAt,
  smtLogiFrontLeg,
  smtLogiListTo,
  smtLogiReceivedAt,
  smtLogiReceivedCount,
  smtLogiRouteText,
  smtLogiSenderText,
  smtLogiStateBadge,
  smtLogiSupplyText,
} from '@/next/components/smt/smt-logistics-board';
import { useAdminSmtLogiBoard, type AdminSmtLogiBoardFilters } from '@/next/components/smt/useAdminSmt';

// SMT 「선적·입고」의 「전체」 탭 — 결제된 의뢰 하나를 PCB · 부품 · 메탈마스크 줄로 묶어 들어왔는지를 본다(docs/SMARTSMT_INTEGRATION.md §22).
// 옆의 탭들은 선적 문서를 세는 그 트랙의 목록이라, 문서가 없는 자재(구매만 끝난 공급사 부품 · 고객이 보내는 자재 · Case 없는
// 메탈마스크)는 여기서만 선다. 업체 납기가 지났는데 안 들어온 자재도 여기서 「할 일」이 된다.
// 여기는 찾는 곳이다: 단추는 그 일을 하는 곳(그 트랙의 Case · SMT 상세)으로 보내고, 돌아오면 이 목록의 같은 자리다.

const TAB_LABELS: Readonly<Record<AdminSmtLogiTab, string>> = { todo: '할 일', doing: '진행 중', arrived: '입고 끝', all: '전체' };
const EMPTY_TEXT: Readonly<Record<AdminSmtLogiTab, string>> = {
  todo: '지금 할 일이 있는 의뢰가 없습니다.',
  doing: '자재를 기다리는 의뢰가 없습니다.',
  arrived: '자재가 모두 들어온 의뢰가 없습니다.',
  all: '결제된 SMT 의뢰가 없습니다.',
};
/** 한 의뢰가 서너 줄이라 다른 목록(20)보다 적게 나눈다. */
const PAGE_SIZE = 10;

const route = useRoute();
const router = useRouter();
const tab = ref<AdminSmtLogiTab>(queryTab(route.query.tab, ADMIN_SMT_LOGI_TABS, 'todo'));
const filters = ref<AdminSmtLogiBoardFilters>({
  page: queryPage(route.query.page),
  pageSize: PAGE_SIZE,
  tab: tab.value,
  q: queryString(route.query.q),
});
const { data, isFetching } = useAdminSmtLogiBoard(filters);

const total = computed(() => data.value?.data.total ?? 0);
const counts = computed(() => data.value?.data.counts ?? null);
const tabs = computed<QueueTab<AdminSmtLogiTab>[]>(() =>
  ADMIN_SMT_LOGI_TABS.map((key) => ({ key, label: TAB_LABELS[key], count: counts.value?.[key] ?? null, attention: key === 'todo' })),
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

const groups = computed(() =>
  (data.value?.data.items ?? []).map((item) => {
    const closed = item.bucket === 'closed';
    return {
      item,
      closed,
      to: item.quoteRowId === null ? null : smtQuoteTo(item.quoteRowId, route.fullPath),
      rows: item.rows.map((row) => {
        const front = smtLogiFrontLeg(row);
        const action = smtLogiAction(row, route.fullPath);
        return {
          key: `${row.kind}-${row.supply}`,
          row,
          kind: SMT_LOGI_KIND_LABELS[row.kind],
          supply: smtLogiSupplyText(row),
          state: smtLogiStateBadge(row),
          count: smtLogiReceivedCount(row),
          sender: smtLogiSenderText(row),
          carrier: smtLogiCarrierText(front),
          routeText: smtLogiRouteText(front),
          shipDate: front?.shipDate ?? null,
          dueAt: smtLogiDay(smtLogiDueAt(row)),
          receivedAt: smtLogiDay(smtLogiReceivedAt(row)),
          label: closed ? '보기' : action.label,
          primary: action.primary && !closed,
          to: smtLogiListTo(item, row, action, route.fullPath),
        };
      }),
    };
  }),
);
</script>

<template>
  <div class="flex flex-col" data-testid="smt-logi-board">
    <PageHeader
      title="선적·입고 전체"
      inline
      description="결제된 SMT 의뢰마다 PCB · 부품 · 메탈마스크가 들어왔는지 함께 봅니다. 희망 납기가 빠른 순입니다."
    />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]">
      <template #end>
        <SearchInput
          v-model="searchText"
          variant="boxed"
          input-class="sm:w-[280px]"
          placeholder="의뢰, 고객, 주문번호, 업체, 송장 검색"
          @search="applySearch"
        />
      </template>
    </QueueTabs>

    <!-- 표 — 「발주·EQ 전체」와 같은 짜임. 의뢰 단위 칸은 rowspan 으로 묶고, 의뢰 사이는 진한 선으로 가른다.
         열 폭은 1440 화면(본문 1152px)에서도 단추까지 보이게 잡고, 넓으면 늘린다. -->
    <Table variant="adm" class="mt-5 min-w-[1152px] table-fixed">
      <colgroup>
        <col class="w-[176px] 2xl:w-[206px]">
        <col class="w-[98px] 2xl:w-[112px]">
        <col class="w-[100px] 2xl:w-[104px]">
        <col class="w-[88px] 2xl:w-[112px]">
        <col class="w-[172px] 2xl:w-[212px]">
        <col>
        <col class="w-[168px] 2xl:w-[230px]">
        <col class="w-[76px] 2xl:w-[96px]">
        <col class="w-[64px] 2xl:w-[84px]">
        <col class="w-[98px] 2xl:w-[104px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>의뢰</TableHead>
          <TableHead>고객명</TableHead>
          <TableHead>희망 납기</TableHead>
          <TableHead>항목</TableHead>
          <TableHead>입고 상태</TableHead>
          <TableHead>보내는 곳</TableHead>
          <TableHead>운송</TableHead>
          <TableHead>업체 납기</TableHead>
          <TableHead>입고일</TableHead>
          <TableHead><span class="sr-only">열기</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <template v-for="group in groups" :key="group.item.orderRowId">
          <TableRow
            v-for="(entry, index) in group.rows"
            :key="`${String(group.item.orderRowId)}-${entry.key}`"
            class="h-[46px]"
            :data-dimmed="group.closed ? '' : undefined"
            :data-row-continued="index > 0 ? '' : undefined"
            :data-group-end="index === group.rows.length - 1 ? '' : undefined"
            :data-testid="`smt-logi-row-${String(group.item.orderRowId)}-${entry.key}`"
            :data-state-code="entry.row.state"
          >
            <SmtBoardOrderCells v-if="index === 0" :item="group.item" :rowspan="group.rows.length" :to="group.to" test-prefix="smt-logi" />
            <TableCell>
              <span class="font-noto flex flex-col">
                <span class="text-sm leading-5 font-medium">{{ entry.kind }}</span>
                <span class="text-adm-ink-4 text-xs leading-4" data-testid="smt-logi-supply">{{ entry.supply }}</span>
              </span>
            </TableCell>
            <TableCell>
              <span class="inline-flex flex-wrap items-center gap-1 py-1">
                <StatusChip :variant="entry.state.variant" data-testid="smt-logi-state">{{ entry.state.label }}</StatusChip>
                <StatusChip v-if="entry.row.late" variant="danger" title="업체 납기가 지났는데 아직 들어오지 않았습니다." data-testid="smt-logi-late">납기 지남</StatusChip>
                <span v-if="entry.count !== ''" class="text-adm-ink-4 text-xs" data-testid="smt-logi-count">{{ entry.count }}</span>
              </span>
            </TableCell>
            <TableCell>
              <span v-if="entry.sender !== ''" class="block truncate text-sm leading-5" :title="entry.sender" data-testid="smt-logi-sender">{{ entry.sender }}</span>
              <span v-else class="text-adm-ink-4">—</span>
            </TableCell>
            <TableCell>
              <span v-if="entry.carrier !== '' || entry.routeText !== ''" class="font-noto flex min-w-0 flex-col" data-testid="smt-logi-carrier">
                <span v-if="entry.carrier !== ''" class="truncate text-sm leading-5" :title="entry.carrier">{{ entry.carrier }}</span>
                <span class="text-adm-ink-4 truncate text-xs leading-4">{{ entry.routeText }}<template v-if="entry.shipDate !== null"> · 출고예정 {{ smtLogiDay(entry.shipDate) }}</template></span>
              </span>
              <span v-else class="text-adm-ink-4">—</span>
            </TableCell>
            <TableCell>
              <span class="text-sm leading-4 tabular-nums" :class="entry.row.late ? 'text-adm-danger font-bold' : entry.dueAt === '—' ? 'text-adm-ink-4' : ''" data-testid="smt-logi-due-at">{{ entry.dueAt }}</span>
            </TableCell>
            <TableCell>
              <span class="text-sm leading-4 tabular-nums" :class="entry.receivedAt === '—' ? 'text-adm-ink-4' : ''" data-testid="smt-logi-received">{{ entry.receivedAt }}</span>
            </TableCell>
            <TableCell class="text-right">
              <Button v-if="entry.to !== null" :variant="entry.primary ? 'adm-primary' : 'adm-outline'" size="adm-xs" as-child>
                <RouterLink :to="entry.to" :aria-label="`${group.item.title} ${entry.kind} ${entry.label}`" data-testid="smt-logi-action">
                  {{ entry.label }}
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img
                      :src="entry.primary ? rowChevronWhite : rowChevron"
                      alt=""
                      class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none"
                    >
                  </span>
                </RouterLink>
              </Button>
            </TableCell>
          </TableRow>
        </template>
        <TableEmptyRow v-if="groups.length === 0" variant="adm" :colspan="10" :loading="isFetching" :text="filters.q === '' ? EMPTY_TEXT[filters.tab] : '찾는 의뢰가 없습니다.'" />
      </TableBody>
    </Table>

    <ListPagination variant="numbers" class="mt-[26px]" :page="filters.page" :page-size="filters.pageSize" :total="total" @update:page="setPage" />
  </div>
</template>
