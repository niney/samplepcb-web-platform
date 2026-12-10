<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiRequestError } from '@sp/shared';
import type { AdminBomOrderCaseType, AdminBomOrderListItemType } from '@sp/api-contract';
import rowChevron from '@/assets/admin/chevron-row.svg';
import { useAdminBomOrders, useConfirmBomOrderReceipt, type AdminBomOrderFilters } from '@/admin/useAdminBomOrders';
import { smartbomFmtWon } from '@/admin/smartbom';
import { confirmDialog } from '@/next/lib/dialog';
import { queryPage, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { NEXT_SMARTBOM_ROUTES, smartbomCaseTo } from '@/next/smartbom-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import OriginFilter from '@/next/components/common/OriginFilter.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import OrderCancelDialog from '@/next/components/smartbom/OrderCancelDialog.vue';
import { bomOrderCaseBadge, bomOrderStatusBadge } from '@/next/components/smartbom/smartbom-badges';

// 스마트 BOM 주문·결제(주문 축, D19 — 결제 관점만): 경리/CS 의 화면. 입금 대기 → 입금확인.
// D17 배치 주문이면 한 주문에 Case 여러 개. 발주 대기 큐는 [발주], 배송 처리·구매확정은 [선적·배송] 메뉴.
// 미입금 무통장·발주 전 BOM 행은 여기서 안전 취소하고, 결제 승인 취소·환불처럼 영카트 원장이 필요한
// 처리는 통합 주문내역으로 안내한다.
//
// 모양은 피그마 Samplepcb_Admin 「02-3 BOM_주문결제」(324:920, 2026-12-10): 제목+설명 한 줄(끝에 [선적 배송 >]·[통합 주문내역 >])
// → 알약 탭 → 출처 고르기 → 1632px 기준 표(행 66px). 시안에 없는 기존 일은 남긴다 — 행 끝 [입금확인]·[주문 상세 >],
// 프로젝트 칸의 Case 별 [취소](미입금 BOM 행), 미수·과입금 표시. 시안의 마지막 열 머리 '견적 상태'는 진행현황에서 옮겨 온
// 이름이라(값은 주문 상태 '입금') '주문 상태'로 부른다.

type ScreenTab = Extract<AdminBomOrderFilters['tab'], 'all' | 'awaiting_payment' | 'paid' | 'completed'>;
const TAB_KEYS: readonly ScreenTab[] = ['all', 'awaiting_payment', 'paid', 'completed'];
const TAB_LABELS: Record<ScreenTab, string> = {
  all: '전체',
  awaiting_payment: '입금 대기',
  paid: '결제 완료',
  completed: '완료',
};

const route = useRoute();
const router = useRouter();
const tab = ref<ScreenTab>(queryTab(route.query.tab, TAB_KEYS, 'all'));
const filters = ref<AdminBomOrderFilters>({ page: queryPage(route.query.page), pageSize: 20, tab: tab.value });
const { data, isFetching } = useAdminBomOrders(filters);

const items = computed(() => data.value?.data.items ?? []);
const counts = computed(() => data.value?.data.counts ?? null);
const total = computed(() => data.value?.data.total ?? 0);

const tabCount = (key: ScreenTab): number | null => {
  const c = counts.value;
  if (c === null) return null;
  return key === 'all' ? c.all : key === 'awaiting_payment' ? c.awaitingPayment : key === 'paid' ? c.paid : c.completed;
};
// 입금 대기가 경리의 "지금 할 일" 칸이다.
const tabs = computed<QueueTab<ScreenTab>[]>(() =>
  TAB_KEYS.map((key) => ({
    key,
    label: TAB_LABELS[key],
    count: tabCount(key),
    attention: key === 'awaiting_payment',
  })),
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
// 출처를 바꾸면 좁힌 목록의 첫 쪽부터(고른 값은 OriginFilter 가 주소의 ?origin= 에 둔다).
const onOriginChange = (): void => {
  setPage(1);
};

// from=orders — Case 상세가 주문 정보+발주 현황만 펼친다(§6.12).
const caseTo = (quoteId: string) => smartbomCaseTo(quoteId, 'orders');
// 행 끝 [주문 상세 >] — Case 하나짜리 주문만(배치 주문은 프로젝트 칸의 Case 이름이 각자 링크다). 지금 시도의 Case 를 연다.
const soleCase = (item: AdminBomOrderListItemType): AdminBomOrderCaseType | null =>
  item.cases.length === 1 ? (item.cases[0] ?? null) : null;

const canConfirmReceipt = (item: AdminBomOrderListItemType): boolean =>
  item.odStatus === '주문' &&
  item.settleCase.includes('무통장') &&
  item.cases.some((entry) => entry.isCurrentAttempt && !entry.isCanceled && entry.ctStatus === '주문');

const canCancel = (entry: AdminBomOrderCaseType): boolean =>
  entry.isCurrentAttempt && !entry.isCanceled && entry.ctStatus === '주문';

const cancelTarget = ref<AdminBomOrderCaseType | null>(null);
function closeCancel(): void {
  cancelTarget.value = null;
}
function openCancelCase(): void {
  const quoteId = cancelTarget.value?.quoteId;
  cancelTarget.value = null;
  if (quoteId !== undefined) void router.push(caseTo(quoteId));
}

// 주문일시 — 시안은 날짜와 시각 사이를 두 칸 띄운다(2026-09-30  21:55). 서버 값은 'YYYY-MM-DD HH:mm:ss'(KST).
const fmtOrderedAt = (v: string | null): string => (v === null ? '—' : v.slice(0, 16).replace(' ', '  '));

// 주문 합계 밑 한 줄 — 상품 − 취소 + 배송(0 인 항목은 뺀다).
const priceBreakdown = (item: AdminBomOrderListItemType): string =>
  [
    `상품 ${smartbomFmtWon(item.cartPrice)}`,
    item.cancelPrice > 0 ? `− 취소 ${smartbomFmtWon(item.cancelPrice)}` : '',
    item.shippingPrice > 0 ? `+ 배송 ${smartbomFmtWon(item.shippingPrice)}` : '',
  ]
    .filter((part) => part !== '')
    .join(' ');

// ── 입금확인 — 기존 주문 전이 API(코어 미러 + 알림 브리지) 재사용 ─────────────
const receipt = useConfirmBomOrderReceipt();
const actionError = ref('');

async function confirmReceipt(item: AdminBomOrderListItemType): Promise<void> {
  // 메일 없이 처리하는 예외 케이스는 통합 관리 주문내역(체크박스 게이트)에서 — 여기선 단순 1확인.
  if (
    !(await confirmDialog({
      title: '입금확인',
      message: `주문 ${item.odId} 입금확인 처리할까요?\n고객에게 입금 확인 메일이 발송됩니다.`,
      confirmLabel: '입금확인',
    }))
  ) {
    return;
  }
  actionError.value = '';
  try {
    const res = await receipt.mutateAsync({ odId: item.odId, sendMail: true });
    if (res.data.skipped.length > 0) {
      actionError.value = `처리되지 않았습니다: ${res.data.skipped[0]?.reason ?? ''} — 목록을 새로고침해 주세요.`;
    }
  } catch (e) {
    actionError.value = e instanceof ApiRequestError ? e.message : '입금확인에 실패했습니다.';
  }
}

// 표 — Table variant 'adm'(칸 오른쪽 6px · 양끝 14px · 머리 36px 회색). 열 폭은 시안 상자 폭(160·150·150·350·120·120·120·100)
// 에 칸 사이 몫을 더한 것 — 시안에 없는 행 끝 동작 칸(입금확인 · 주문 상세)을 들이느라 칸 사이를 시안보다 좁혔다. 프로젝트 칸이
// 남는 폭을 갖고, 그보다 좁은 화면에서는 표 안에서 가로로 스크롤한다. 금액 두 칸은 120px 상자 안에서 오른쪽 맞춤(시안 그대로).
</script>

<template>
  <div class="flex flex-col">
    <PageHeader title="주문·결제" inline>
      <template #description>
        결제 관점 조감 — 무통장 입금확인과 미입금 BOM 행 취소는 여기서, 결제 승인 취소·환불과 주문 상세 편집은 통합 주문내역에서 합니다.
        <span class="ml-2 inline-flex items-center gap-2 align-middle">
          <Button variant="adm-outline" size="adm-xs" as-child>
            <RouterLink :to="{ name: NEXT_SMARTBOM_ROUTES.logistics }" title="고객 배송 처리·구매확정은 선적·배송 메뉴에서">
              선적 배송
              <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
              </span>
            </RouterLink>
          </Button>
          <Button variant="adm-outline" size="adm-xs" as-child>
            <RouterLink :to="{ name: 'admin-orders' }" title="결제 승인 취소·환불과 주문 상세 편집은 통합 관리 주문내역에서">
              통합 주문내역
              <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
              </span>
            </RouterLink>
          </Button>
        </span>
      </template>
    </PageHeader>

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <div class="mt-4 flex flex-wrap items-end justify-between gap-3">
      <OriginFilter variant="adm" direct-label="BOM" @change="onOriginChange" />
    </div>

    <Alert v-if="actionError !== ''" variant="destructive" size="sm" class="mt-4">
      <AlertDescription>{{ actionError }}</AlertDescription>
    </Alert>

    <!-- 주문 목록(주문 축 — 배치 주문이면 프로젝트 칸에 Case 여러 줄). -->
    <Table variant="adm" font="sans" class="mt-5 min-w-[1500px] table-fixed">
      <colgroup>
        <col class="w-[196px]">
        <col class="w-[172px]">
        <col class="w-[172px]">
        <col>
        <col class="w-[142px]">
        <col class="w-[142px]">
        <col class="w-[142px]">
        <col class="w-[122px]">
        <col class="w-[178px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>주문번호</TableHead>
          <TableHead>주문일시</TableHead>
          <TableHead>고객명</TableHead>
          <TableHead>프로젝트</TableHead>
          <TableHead>결제수단</TableHead>
          <TableHead><span class="block w-30 text-right">주문 합계</span></TableHead>
          <TableHead><span class="block w-30 text-right">수납/미수</span></TableHead>
          <TableHead><span class="block w-25 text-center">주문 상태</span></TableHead>
          <TableHead><span class="sr-only">작업</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="item in items" :key="item.odId" class="h-[66px]" :data-order-row="item.odId">
          <TableCell>
            <span class="leading-4 tabular-nums">{{ item.odId }}</span>
          </TableCell>
          <TableCell>
            <span class="text-adm-ink-2 leading-4 whitespace-pre tabular-nums">{{ fmtOrderedAt(item.orderedAt) }}</span>
          </TableCell>
          <TableCell>
            <CustomerCell :name="item.customerName" :mb-id="item.mbId" stacked />
          </TableCell>
          <TableCell>
            <ul class="flex flex-col gap-1 py-2">
              <li
                v-for="entry in item.cases"
                :key="`${entry.quoteId}-${String(entry.ctId)}`"
                class="flex min-w-0 items-center gap-1.5"
              >
                <RouterLink
                  :to="caseTo(entry.quoteId)"
                  class="min-w-0 truncate leading-5 font-medium hover:underline"
                  :class="entry.isCanceled || !entry.isCurrentAttempt ? 'text-adm-ink-4' : 'text-adm-ink'"
                  :title="entry.title"
                >
                  <span class="text-adm-primary font-bold">{{ item.smt !== null ? '[SMT]' : '[BOM]' }}</span>
                  {{ entry.title }}
                </RouterLink>
                <StatusChip :variant="bomOrderCaseBadge(entry).variant" class="shrink-0">{{ bomOrderCaseBadge(entry).label }}</StatusChip>
                <Button
                  v-if="canCancel(entry)"
                  variant="adm-outline"
                  size="adm-xs"
                  class="shrink-0"
                  :aria-label="`${entry.title} 주문 취소`"
                  @click="cancelTarget = entry"
                >
                  취소
                </Button>
              </li>
            </ul>
          </TableCell>
          <TableCell>
            <span class="block truncate leading-4" :title="item.settleCase">{{ item.settleCase || '—' }}</span>
          </TableCell>
          <TableCell>
            <span class="flex w-30 flex-col items-end gap-0.5 text-right tabular-nums" data-order-payment>
              <span class="leading-4 font-bold">{{ smartbomFmtWon(item.orderPrice) }}</span>
              <span class="text-adm-ink-4 text-xs leading-4">{{ priceBreakdown(item) }}</span>
            </span>
          </TableCell>
          <TableCell>
            <span class="flex w-30 flex-col items-end gap-0.5 text-right tabular-nums">
              <span class="leading-4 font-bold">{{ smartbomFmtWon(item.receiptPrice) }}</span>
              <span v-if="item.misu > 0" class="text-adm-danger text-xs leading-4">미수 {{ smartbomFmtWon(item.misu) }}</span>
              <!-- 음수는 돌려줄 돈 — 표시하지 않으면 과입금 주문이 정상 건과 구분되지 않는다. -->
              <span v-else-if="item.misu < 0" class="text-adm-chip-warning text-xs leading-4">과입금 {{ smartbomFmtWon(-item.misu) }}</span>
            </span>
          </TableCell>
          <TableCell>
            <span class="flex w-25 justify-center">
              <StatusChip :variant="bomOrderStatusBadge(item).variant">{{ bomOrderStatusBadge(item).label }}</StatusChip>
            </span>
          </TableCell>
          <TableCell class="text-right">
            <span class="inline-flex items-center justify-end gap-2">
              <Button
                v-if="canConfirmReceipt(item)"
                variant="adm-primary"
                size="adm-xs"
                :disabled="receipt.isPending.value"
                @click="void confirmReceipt(item)"
              >
                입금확인
              </Button>
              <Button v-if="soleCase(item) !== null" variant="adm-outline" size="adm-xs" as-child>
                <RouterLink :to="caseTo(soleCase(item)?.quoteId ?? '')">
                  주문 상세
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                  </span>
                </RouterLink>
              </Button>
            </span>
          </TableCell>
        </TableRow>
        <TableEmptyRow v-if="items.length === 0" :colspan="9" :loading="isFetching" text="해당 상태의 주문이 없습니다." />
      </TableBody>
    </Table>

    <ListPagination
      v-if="data !== undefined"
      variant="numbers"
      class="mt-[26px]"
      :page="filters.page"
      :page-size="filters.pageSize"
      :total="total"
      @update:page="setPage"
    />

    <OrderCancelDialog
      v-if="cancelTarget !== null"
      :quote-id="cancelTarget.quoteId"
      @close="closeCancel"
      @done="closeCancel"
      @open-case="openCancelCase"
    />
  </div>
</template>
