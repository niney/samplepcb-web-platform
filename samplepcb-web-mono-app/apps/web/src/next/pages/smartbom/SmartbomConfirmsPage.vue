<script setup lang="ts">
// 결제 후 부품 확인 요청(D43) 워크큐 — 정본 docs/SMARTBOM_PARTNER_RFQ.md §6.39.
// 처리는 Case 상세의 '부품 확인 요청' 패널에서 한다(목록은 목록만 — 결정 UI 를 두 곳에 두지 않는다).
// 탭은 겹칠 수 있다: 한 요청이 '처리 필요'(적용할 품목)와 '환불 대기'(감액·환불 기록)에 함께 들 수 있다.
//
// 모양은 피그마 Samplepcb_Admin 「02-5 BOM_부품확인」(324:2066, 2026-12-10): 제목+설명 한 줄 → 알약 탭 → 검색 상자+Search →
// 1632px 기준 표(행 66px) → 숫자 쪽 번호. 시안의 출처 고르기(전체·BOM·SMT)는 뺐다 — 이 요청은 고객 주문이 있는 BOM Case 에만
// 생기고, SMT 의뢰의 부품 파트는 SMT 의 고객 확인 요청으로 묻는다(§13.9). 시안의 [SMT] 줄 · 주문번호가 든 칸들은 자리표시다.
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  ADMIN_BOM_CONFIRM_TAB_LABELS,
  BOM_CONFIRM_ISSUE_TYPE_LABELS,
  BOM_SETTLEMENT_KIND_LABELS,
  type AdminBomConfirmTabType,
} from '@sp/api-contract';
import { fmtKstDate } from '@sp/utils';
import rowChevron from '@/assets/admin/chevron-row.svg';
import { useAdminBomConfirmList, type AdminBomConfirmFilters } from '@/admin/useAdminBomConfirms';
import { smartbomFmtWon } from '@/admin/smartbom';
import { queryPage, queryString, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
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
import { bomConfirmStatusBadge } from '@/next/components/smartbom/smartbom-badges';

const TAB_ORDER: readonly AdminBomConfirmTabType[] = [
  'needs_action',
  'awaiting_customer',
  'awaiting_payment',
  'awaiting_refund',
  'backorder',
  'done',
  'canceled',
];
const PAGE_SIZE = 20;

const route = useRoute();
const router = useRouter();
const tab = ref<AdminBomConfirmTabType>(queryTab(route.query.tab, TAB_ORDER, 'needs_action'));
const page = ref(queryPage(route.query.page));
const search = ref(queryString(route.query.q));
const searchDraft = ref(search.value);
const filters = computed<AdminBomConfirmFilters>(() => ({
  tab: tab.value,
  page: page.value,
  pageSize: PAGE_SIZE,
  search: search.value,
}));
const listQuery = useAdminBomConfirmList(filters);
const items = computed(() => listQuery.data.value?.data.items ?? []);
const counts = computed(() => listQuery.data.value?.data.counts ?? null);
const total = computed(() => listQuery.data.value?.data.total ?? 0);

// 처리 필요가 관리자의 "지금 할 일" 칸이다.
const tabs = computed<QueueTab<AdminBomConfirmTabType>[]>(() =>
  TAB_ORDER.map((key) => ({
    key,
    label: ADMIN_BOM_CONFIRM_TAB_LABELS[key],
    count: counts.value === null ? null : counts.value[key],
    attention: key === 'needs_action',
  })),
);

watch(tab, () => {
  page.value = 1;
});
function applySearch(): void {
  search.value = searchDraft.value.trim();
  page.value = 1;
}
watch(
  filters,
  (value) => {
    replaceListQuery(router, route.query, { tab: value.tab, page: value.page, q: value.search });
  },
  { immediate: true },
);

const deltaText = (value: number | null): string => {
  if (value === null) return '회신 전';
  if (value === 0) return '변동 없음';
  return value > 0 ? `+${smartbomFmtWon(value)}` : `−${smartbomFmtWon(-value)}`;
};

// 표 — Table variant 'adm'. 열 폭 = 시안 상자 폭(150·350·150·300·150·120·160·76) + 칸 사이 몫(약 21px).
</script>

<template>
  <div class="flex flex-col">
    <PageHeader
      title="부품 확인"
      inline
      description="결제 뒤 재고 소진·MOQ 증가로 고객에게 물은 요청입니다. 적용·정산은 Case 상세의 부품 확인 패널에서 합니다."
    />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <SearchInput
      v-model="searchDraft"
      variant="boxed"
      class="mt-4"
      placeholder="Case명·고객 ID·고객명·주문번호"
      @search="applySearch"
    />

    <Alert v-if="listQuery.isError.value" variant="destructive" size="sm" class="mt-4">
      <AlertDescription>목록을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.</AlertDescription>
    </Alert>

    <Table v-else variant="adm" font="sans" class="mt-5 min-w-[1500px] table-fixed">
      <colgroup>
        <col class="w-[185px]">
        <col>
        <col class="w-[171px]">
        <col class="w-[321px]">
        <col class="w-[171px]">
        <col class="w-[141px]">
        <col class="w-[181px]">
        <col class="w-[112px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>상태</TableHead>
          <TableHead>Case</TableHead>
          <TableHead>고객</TableHead>
          <TableHead>문제</TableHead>
          <TableHead>요청기한</TableHead>
          <TableHead>순액</TableHead>
          <TableHead>정산</TableHead>
          <TableHead><span class="sr-only">작업</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="row in items" :key="row.id" class="h-[66px]">
          <TableCell>
            <span class="flex flex-col items-start gap-1 py-2">
              <StatusChip :variant="bomConfirmStatusBadge(row.status).variant">{{ bomConfirmStatusBadge(row.status).label }}</StatusChip>
              <span v-if="row.pendingApplyCount > 0" class="text-adm-chip-warning text-xs leading-4 font-medium">
                적용 대기 {{ row.pendingApplyCount }}
              </span>
              <span v-if="row.backorderCount > 0" class="text-adm-primary text-xs leading-4 font-medium">
                입고 대기 {{ row.backorderCount }}
              </span>
            </span>
          </TableCell>
          <TableCell>
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="truncate leading-5 font-medium" :title="row.quoteTitle">
                <span class="text-adm-primary font-bold">[BOM]</span>
                {{ row.quoteTitle }}
              </span>
              <span class="text-adm-ink-4 text-xs leading-4 tabular-nums">#{{ row.quoteId }} · 주문 {{ row.odId }}</span>
            </span>
          </TableCell>
          <TableCell>
            <CustomerCell :name="row.customerName ?? ''" :mb-id="row.mbId" stacked />
          </TableCell>
          <TableCell>
            <span class="line-clamp-2 leading-4">
              {{ row.issueCount }}건 · {{ row.issueTypes.map((type) => BOM_CONFIRM_ISSUE_TYPE_LABELS[type]).join(', ') }}
            </span>
          </TableCell>
          <TableCell>
            <span class="flex flex-col gap-0.5 tabular-nums">
              <span class="leading-4">{{ fmtKstDate(row.requestedAt) }}</span>
              <span
                v-if="row.dueOn !== null"
                class="text-xs leading-4"
                :class="row.overdue ? 'text-adm-danger font-semibold' : 'text-adm-ink-4'"
              >
                기한 {{ row.dueOn }}{{ row.overdue ? ' · 지남' : '' }}
              </span>
            </span>
          </TableCell>
          <TableCell>
            <span class="leading-4 font-bold tabular-nums">{{ deltaText(row.netDelta) }}</span>
          </TableCell>
          <TableCell>
            <span v-if="row.settlement !== null" class="flex flex-col gap-0.5">
              <span class="leading-4 tabular-nums">
                {{ BOM_SETTLEMENT_KIND_LABELS[row.settlement.kind] }} {{ smartbomFmtWon(row.settlement.amount) }}
              </span>
              <span class="text-adm-ink-4 text-xs leading-4">{{ row.settlement.statusLabel }}</span>
            </span>
            <span v-else class="text-adm-ink-4 leading-4">—</span>
          </TableCell>
          <TableCell class="text-right">
            <Button variant="adm-outline" size="adm-xs" as-child>
              <RouterLink :to="smartbomCaseTo(row.quoteId, 'confirms', `#bomc-admin-${String(row.id)}`)" title="Case 상세의 이 요청으로 엽니다">
                주문 상세
                <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                  <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                </span>
              </RouterLink>
            </Button>
          </TableCell>
        </TableRow>
        <TableEmptyRow
          v-if="items.length === 0"
          :colspan="8"
          :loading="listQuery.isFetching.value"
          text="이 탭에 해당하는 요청이 없습니다."
        />
      </TableBody>
    </Table>

    <ListPagination
      variant="numbers"
      class="mt-[26px]"
      :page="page"
      :page-size="PAGE_SIZE"
      :total="total"
      @update:page="(p: number) => (page = p)"
    />
  </div>
</template>
