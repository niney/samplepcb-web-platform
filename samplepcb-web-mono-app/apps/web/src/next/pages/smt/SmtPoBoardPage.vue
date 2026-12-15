<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ADMIN_SMT_PO_BOARD_TABS, type AdminSmtPoBoardTab } from '@sp/api-contract';
import rowChevron from '@/assets/admin/chevron-row.svg';
import rowChevronWhite from '@/assets/admin/chevron-row-white.svg';
import { fmtPcbAmount } from '@/lib/pcb-money';
import { queryPage, queryString, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smtQuoteTo } from '@/next/smt-navigation';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import {
  SMT_PO_KIND_LABELS,
  smtPoAction,
  smtPoConfirmBadge,
  smtPoDue,
  smtPoDueAtText,
  smtPoEqBadge,
  smtPoPartnerText,
  smtPoStateBadge,
} from '@/next/components/smt/smt-po-board';
import { useAdminSmtPoBoard, type AdminSmtPoBoardFilters } from '@/next/components/smt/useAdminSmt';

// SMT 「발주·EQ」의 「전체」 탭 — 결제된 의뢰 하나를 PCB · 부품 · 메탈마스크 줄로 묶는다(docs/SMARTSMT_INTEGRATION.md §20).
// 옆의 탭들은 Case · 발주서를 세는 그 트랙의 목록이라, 한 의뢰가 어디까지 왔는지는 여기서만 한눈에 보인다 — Case 가 없는
// 메탈마스크(제조 파일 없음 · 재사용 · 옛 의뢰)도 여기서만 선다.
// 여기는 찾는 곳이다: 단추는 그 일을 하는 곳(그 트랙의 Case · SMT 상세)으로 보내고, 돌아오면 이 목록의 같은 자리다.

const TAB_LABELS: Readonly<Record<AdminSmtPoBoardTab, string>> = { todo: '할 일', doing: '진행 중', ordered: '발주 끝', all: '전체' };
const EMPTY_TEXT: Readonly<Record<AdminSmtPoBoardTab, string>> = {
  todo: '지금 할 일이 있는 의뢰가 없습니다.',
  doing: '협력사나 고객을 기다리는 의뢰가 없습니다.',
  ordered: '발주가 모두 끝난 의뢰가 없습니다.',
  all: '결제된 SMT 의뢰가 없습니다.',
};
/** 한 의뢰가 서너 줄이라 다른 목록(20)보다 적게 나눈다. */
const PAGE_SIZE = 10;

const route = useRoute();
const router = useRouter();
const tab = ref<AdminSmtPoBoardTab>(queryTab(route.query.tab, ADMIN_SMT_PO_BOARD_TABS, 'todo'));
const filters = ref<AdminSmtPoBoardFilters>({
  page: queryPage(route.query.page),
  pageSize: PAGE_SIZE,
  tab: tab.value,
  q: queryString(route.query.q),
});
const { data, isFetching } = useAdminSmtPoBoard(filters);

const total = computed(() => data.value?.data.total ?? 0);
const counts = computed(() => data.value?.data.counts ?? null);
const tabs = computed<QueueTab<AdminSmtPoBoardTab>[]>(() =>
  ADMIN_SMT_PO_BOARD_TABS.map((key) => ({ key, label: TAB_LABELS[key], count: counts.value?.[key] ?? null, attention: key === 'todo' })),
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
  (data.value?.data.items ?? []).map((item) => ({
    item,
    closed: item.bucket === 'closed',
    to: item.quoteRowId === null ? null : smtQuoteTo(item.quoteRowId, route.fullPath),
    confirmTo: item.quoteRowId === null ? null : smtQuoteTo(item.quoteRowId, route.fullPath, { section: 'eq' }),
    due: smtPoDue(item),
    rows: item.rows.map((row) => ({
      row,
      kind: SMT_PO_KIND_LABELS[row.kind],
      state: smtPoStateBadge(row),
      partner: smtPoPartnerText(row),
      dueAt: smtPoDueAtText(row),
      eq: smtPoEqBadge(row),
      confirm: smtPoConfirmBadge(row),
      action: smtPoAction(item, row, route.fullPath),
    })),
  })),
);
</script>

<template>
  <div class="flex flex-col" data-testid="smt-po-board">
    <PageHeader
      title="발주·EQ 전체"
      inline
      description="결제된 SMT 의뢰마다 PCB · 부품 · 메탈마스크의 발주를 함께 봅니다. 희망 납기가 빠른 순입니다."
    />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]">
      <template #end>
        <SearchInput
          v-model="searchText"
          variant="boxed"
          input-class="sm:w-[280px]"
          placeholder="의뢰, 고객, 주문번호, 업체 검색"
          @search="applySearch"
        />
      </template>
    </QueueTabs>

    <!-- 표 — 1632px 기준 열 폭. 업체 칸이 남는 폭을 갖는다. 의뢰 단위 칸은 rowspan 으로 묶고, 의뢰 사이는 진한 선으로 가른다. -->
    <Table variant="adm" class="mt-5 min-w-[1360px] table-fixed">
      <colgroup>
        <col class="w-[206px]">
        <col class="w-[112px]">
        <col class="w-[104px]">
        <col class="w-[100px]">
        <col class="w-[164px]">
        <col>
        <col class="w-[126px]">
        <col class="w-[104px]">
        <col class="w-[160px]">
        <col class="w-[96px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>의뢰</TableHead>
          <TableHead>고객명</TableHead>
          <TableHead>희망 납기</TableHead>
          <TableHead>항목</TableHead>
          <TableHead>진행</TableHead>
          <TableHead>업체</TableHead>
          <TableHead><span class="block pr-6 text-right">발주가</span></TableHead>
          <TableHead>업체 납기</TableHead>
          <TableHead>EQ · 확인</TableHead>
          <TableHead><span class="sr-only">열기</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <template v-for="group in groups" :key="group.item.orderRowId">
          <TableRow
            v-for="(entry, index) in group.rows"
            :key="`${String(group.item.orderRowId)}-${entry.row.kind}`"
            class="h-[46px]"
            :data-dimmed="group.closed ? '' : undefined"
            :data-row-continued="index > 0 ? '' : undefined"
            :data-group-end="index === group.rows.length - 1 ? '' : undefined"
            :data-testid="`smt-po-row-${String(group.item.orderRowId)}-${entry.row.kind}`"
            :data-state-code="entry.row.state"
          >
            <!-- 의뢰 단위 칸 — 묶음의 위쪽에 맞춘다(줄이 셋이라 가운데면 어느 줄의 것인지 헷갈린다). -->
            <template v-if="index === 0">
              <TableCell :rowspan="group.rows.length" class="align-top" :data-testid="`smt-po-group-${String(group.item.orderRowId)}`">
                <span class="font-noto flex min-w-0 flex-col items-start gap-0.5 pt-3" :title="`${group.item.title} · 주문 ${group.item.odId}`">
                  <RouterLink
                    v-if="group.to !== null"
                    :to="group.to"
                    class="text-adm-primary max-w-full truncate text-sm leading-5 font-bold hover:underline"
                    data-testid="smt-po-open"
                  >
                    {{ group.item.title }}
                  </RouterLink>
                  <span v-else class="text-adm-ink max-w-full truncate text-sm leading-5 font-bold">{{ group.item.title }}</span>
                  <span class="text-adm-ink-4 font-mono text-xs leading-4">{{ group.item.orderId }}</span>
                  <StatusChip v-if="group.closed" variant="secondary" class="mt-1">{{ group.item.odStatus === '완료' ? '배송 완료' : '배송 중' }}</StatusChip>
                </span>
              </TableCell>
              <TableCell :rowspan="group.rows.length" class="align-top">
                <CustomerCell class="mt-3" :name="group.item.customerName" :mb-id="group.item.mbId === '' ? null : group.item.mbId" stacked />
              </TableCell>
              <TableCell :rowspan="group.rows.length" class="align-top">
                <span class="font-noto flex flex-col gap-0.5 pt-3" :class="group.due?.urgent === true ? 'text-adm-chip-danger' : ''">
                  <span class="text-sm leading-5 tabular-nums" :class="group.due?.urgent === true ? 'font-bold' : ''">{{ group.item.dueOn ?? '미지정' }}</span>
                  <span v-if="group.due !== null" class="text-xs leading-4" :class="group.due.urgent ? '' : 'text-adm-ink-4'" data-testid="smt-po-due">{{ group.due.label }}</span>
                </span>
              </TableCell>
            </template>
            <TableCell>
              <span class="font-noto flex flex-col">
                <span class="text-sm leading-5 font-medium">{{ entry.kind }}</span>
                <span v-if="entry.row.customerLines !== null" class="text-adm-ink-4 text-xs leading-4">일부 사급 {{ entry.row.customerLines }}종</span>
              </span>
            </TableCell>
            <TableCell>
              <StatusChip :variant="entry.state.variant" data-testid="smt-po-state">{{ entry.state.label }}</StatusChip>
            </TableCell>
            <TableCell>
              <span v-if="entry.partner !== ''" class="block truncate text-sm leading-5" :title="entry.partner" data-testid="smt-po-partner">{{ entry.partner }}</span>
              <span v-else class="text-adm-ink-4">—</span>
            </TableCell>
            <TableCell>
              <span class="block pr-6 text-right">
                <span v-if="entry.row.amount !== null" class="text-sm leading-4 font-bold tabular-nums" data-testid="smt-po-amount">{{ fmtPcbAmount('KRW', entry.row.amount) }}</span>
                <span v-else class="text-adm-ink-4">—</span>
              </span>
            </TableCell>
            <TableCell>
              <span
                class="text-sm leading-4 tabular-nums"
                :class="entry.row.overdue && !group.closed ? 'text-adm-danger font-bold' : entry.row.dueAt === null ? 'text-adm-ink-4' : ''"
                :title="entry.row.overdue ? '납기일이 지났는데 아직 생산완료가 아닙니다.' : undefined"
              >{{ entry.dueAt }}</span>
            </TableCell>
            <TableCell>
              <span class="inline-flex flex-wrap items-center gap-1 py-1">
                <StatusChip v-if="entry.eq !== null" :variant="entry.eq.variant" :title="entry.eq.title">{{ entry.eq.label }}</StatusChip>
                <RouterLink v-if="entry.confirm !== null && group.confirmTo !== null" :to="group.confirmTo" title="SMT 상세의 고객 확인 요청으로 갑니다" data-testid="smt-po-confirm">
                  <StatusChip :variant="entry.confirm.variant">{{ entry.confirm.label }}</StatusChip>
                </RouterLink>
                <span v-if="entry.eq === null && entry.confirm === null" class="text-adm-ink-4">—</span>
              </span>
            </TableCell>
            <TableCell class="text-right">
              <Button v-if="entry.action.to !== null" :variant="entry.action.primary && !group.closed ? 'adm-primary' : 'adm-outline'" size="adm-xs" as-child>
                <RouterLink :to="entry.action.to" :aria-label="`${group.item.title} ${entry.kind} ${entry.action.label}`" data-testid="smt-po-action">
                  {{ group.closed ? '보기' : entry.action.label }}
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img
                      :src="entry.action.primary && !group.closed ? rowChevronWhite : rowChevron"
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
