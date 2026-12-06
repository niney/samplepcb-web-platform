<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ApiRequestError } from '@sp/shared';
import {
  ADMIN_PCB_ORDER_TAB_LABELS,
  type AdminPcbOrderItemType,
  type AdminPcbOrderTabType,
} from '@sp/api-contract';
import { fmtKstDate as fmtDate } from '@sp/utils';
import {
  useAdminPcbOrderWork,
  useConfirmPcbOrderReceipt,
  type AdminPcbOrderFilters,
} from '@/admin/useAdminPcbOrders';
import { fmtPcbAmount } from '@/lib/pcb-money';
import { confirmDialog } from '@/next/lib/dialog';
import { pcbCaseTo, queryPage, queryString, queryTab, replacePcbListQuery } from '@/next/pcb-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/next/components/ui/tooltip';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import OrderCancelDialog from '@/next/components/pcb/OrderCancelDialog.vue';
import { pcbOrderStatusBadge } from '@/next/components/pcb/pcb-badges';
import rowChevron from '@/assets/admin/case/ic-chevron-more.svg';

// PCB 주문·결제 워크큐(P3.5) — 경리 관점 조감: 입금 대기 → 진행 중 → 완료/취소.
// 레거시 이관 주문 2만여 건이 이력 모수(서버 페이지네이션). od 상태 변경은 코어 주문 관리의 몫 —
// 여기서는 무통장 입금확인과 Case 진입만. 발주 시작은 Case 상세 발주 패널.
//
// 모양 — 피그마 Samplepcb_Admin 의 PCB 목록 틀(발주·EQ 「02-4」 등, 2026-12-06). 이 화면 자체의 시안은 없어 같은 틀에
// 칸을 다시 짰다: 주문 결제는 주문 금액 한 숫자(굵게) + 환불·포인트가 있을 때만 순결제 한 줄, 'PCB N건 포함'은 2건
// 이상일 때만, 입금 대기 주문은 주문일 옆에 경과일(D+n).

// 경리 관점 5탭만 — 고객 배송 탭(to_ship/shipping)은 선적·배송 화면 몫(P4.6).
type ScreenTab = Exclude<AdminPcbOrderTabType, 'to_ship' | 'shipping'>;
const TAB_KEYS: readonly ScreenTab[] = ['awaiting', 'active', 'done', 'canceled', 'all'];

const route = useRoute();
const router = useRouter();
const tab = ref<ScreenTab>(queryTab(route.query.tab, TAB_KEYS, 'awaiting'));
const filters = ref<AdminPcbOrderFilters>({
  page: queryPage(route.query.page),
  pageSize: 20,
  tab: tab.value,
  q: queryString(route.query.q),
});
const list = useAdminPcbOrderWork(filters);

const rows = computed(() => list.data.value?.data.items ?? []);
// 한 주문서(od)에 PCB 줄이 여럿이면 주문 단위 칸(주문번호·고객·결제수단·주문 결제·주문일)을 묶는다.
interface PcbOrderGroup {
  odId: string;
  header: AdminPcbOrderItemType;
  items: AdminPcbOrderItemType[];
}
const orderGroups = computed<PcbOrderGroup[]>(() => {
  const groups: PcbOrderGroup[] = [];
  const byOdId = new Map<string, PcbOrderGroup>();
  for (const item of rows.value) {
    const existing = byOdId.get(item.odId);
    if (existing !== undefined) {
      existing.items.push(item);
      continue;
    }
    const group = { odId: item.odId, header: item, items: [item] };
    byOdId.set(item.odId, group);
    groups.push(group);
  }
  return groups;
});
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? null);
// 입금 대기가 경리의 "지금 할 일" 칸이다.
const tabs = computed<QueueTab<ScreenTab>[]>(() =>
  TAB_KEYS.map((key) => ({
    key,
    label: ADMIN_PCB_ORDER_TAB_LABELS[key],
    count: counts.value === null ? null : counts.value[key],
    attention: key === 'awaiting',
  })),
);

watch(tab, (key) => {
  filters.value = { ...filters.value, tab: key, page: 1 };
});
const searchText = ref(filters.value.q);
const applySearch = (): void => {
  filters.value = { ...filters.value, q: searchText.value, page: 1 };
};
const setPage = (page: number): void => {
  filters.value = { ...filters.value, page };
};
watch(
  filters,
  (value) => {
    replacePcbListQuery(router, route.query, value);
  },
  { deep: true, immediate: true },
);

// 줄 상태 — 영카트는 줄 단위로 취소하고 전량일 때만 od_status 를 내린다. 줄이 취소·반품·품절·삭제면
// 그 줄 상태를, 아니면 주문 상태를 보인다.
const CANCELED_ITEM_STATUSES = new Set(['취소', '반품', '품절', '삭제']);
const displayStatus = (item: AdminPcbOrderItemType): string =>
  CANCELED_ITEM_STATUSES.has(item.ctStatus) ? item.ctStatus : item.odStatus;
const canReviewCancel = (item: AdminPcbOrderItemType): boolean =>
  !CANCELED_ITEM_STATUSES.has(item.ctStatus) && item.odStatus !== '취소' && item.odStatus !== '완료';
const cancelSpecId = ref<number | null>(null);

// 주문 결제 — 굵은 숫자는 주문 금액(입금과 견줄 값). 환불·포인트가 끼면 순결제 한 줄을 덧붙이고, 내역은 title 로.
const hasAdjustments = (h: AdminPcbOrderItemType): boolean => h.refundPrice !== 0 || h.receiptPoint !== 0;
const paymentTitle = (h: AdminPcbOrderItemType): string =>
  [
    `주문 ${fmtPcbAmount('KRW', h.orderAmount)}`,
    `현금수납 ${fmtPcbAmount('KRW', h.receiptPrice)}`,
    h.receiptPoint !== 0 ? `포인트 ${fmtPcbAmount('KRW', h.receiptPoint)}` : '',
    h.refundPrice !== 0 ? `환불 -${fmtPcbAmount('KRW', h.refundPrice)}` : '',
    hasAdjustments(h) ? `순결제 ${fmtPcbAmount('KRW', h.netReceipt)}` : '',
  ]
    .filter((part) => part !== '')
    .join(' · ');

// 입금 대기 경과일 — 아직 입금 전인 주문만(입금이 늦어지는 건이 바로 보이게).
const awaitingDays = (h: AdminPcbOrderItemType): number | null =>
  h.isPaid || h.odStatus !== '주문' || h.orderedAt === null
    ? null
    : Math.max(0, Math.floor((Date.now() - new Date(h.orderedAt).getTime()) / 86_400_000));

// ── 입금확인 — 무통장 미입금만(서버 가드 동일). 그 외 전이는 통합 관리 주문내역이 전담. ──
const receipt = useConfirmPcbOrderReceipt();
const actionError = ref('');
const canConfirmReceipt = (item: AdminPcbOrderItemType): boolean =>
  item.odStatus === '주문' && !item.isPaid && item.settleCase.includes('무통장');

async function confirmReceipt(item: AdminPcbOrderItemType): Promise<void> {
  if (
    !(await confirmDialog({
      title: '입금확인',
      message:
        `주문 ${item.odId} 전체(PCB ${String(item.orderPcbCount)}건 포함)를 입금확인 처리할까요?\n` +
        '이 주문의 결제 가능한 모든 상품이 함께 입금 상태로 변경되고 고객에게 확인 메일이 발송됩니다.',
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

function openCase(specId: number): void {
  void router.push(pcbCaseTo(specId, 'orders', route.fullPath));
}

function openCancelCase(): void {
  const id = cancelSpecId.value;
  cancelSpecId.value = null;
  if (id !== null) openCase(id);
}
</script>

<template>
  <div class="flex flex-col">
    <PageHeader title="PCB 주문·결제" inline>
      <template #description>
        주문 축 조감(레거시 이관 주문 포함) — 무통장 <span class="text-adm-ink font-medium">입금확인</span>은 여기서,
        그 밖의 상태 변경은 통합 관리 주문내역에서, 협력사 발주 시작은 Case 상세에서 합니다.
      </template>
    </PageHeader>

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <SearchInput
      v-model="searchText"
      variant="boxed"
      class="mt-4"
      input-class="sm:w-[260px]"
      placeholder="프로젝트, 고객명, 아이디, 주문번호 검색"
      @search="applySearch"
    />

    <Alert v-if="actionError !== ''" variant="destructive" size="sm" class="mt-4">
      <AlertDescription>{{ actionError }}</AlertDescription>
    </Alert>

    <!-- 표 — 1632px 기준 열 폭. 프로젝트 칸이 남는 폭을 갖는다. 주문 단위 칸은 rowspan 으로 묶는다. -->
    <TooltipProvider>
      <Table variant="adm" class="mt-5 min-w-[1500px] table-fixed">
        <colgroup>
          <col class="w-[166px]">
          <col>
          <col class="w-[146px]">
          <col class="w-[66px]">
          <col class="w-[116px]">
          <col class="w-[126px]">
          <col class="w-[86px]">
          <col class="w-[166px]">
          <col class="w-[96px]">
          <col class="w-[146px]">
          <col class="w-[216px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>주문번호</TableHead>
            <TableHead>프로젝트</TableHead>
            <TableHead>고객명</TableHead>
            <TableHead>수량</TableHead>
            <TableHead>PCB 금액</TableHead>
            <TableHead class="text-center">주문 상태</TableHead>
            <TableHead>결제수단</TableHead>
            <TableHead>주문 결제</TableHead>
            <TableHead>발주</TableHead>
            <TableHead>주문일</TableHead>
            <TableHead><span class="sr-only">동작</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <template v-for="group in orderGroups" :key="group.odId">
            <TableRow
              v-for="(row, rowIndex) in group.items"
              :key="`${String(row.specId)}-${row.odId}`"
              class="h-[50px] cursor-pointer"
              :data-order-row="row.odId"
              :data-row-continued="rowIndex > 0 ? '' : undefined"
              @click="openCase(row.specId)"
            >
              <!-- 주문 단위 칸 — 같은 주문서의 줄을 rowspan 으로 묶는다 -->
              <TableCell v-if="rowIndex === 0" :rowspan="group.items.length">
                <span class="font-noto flex flex-col gap-0.5">
                  <span class="text-adm-ink text-sm leading-5 tabular-nums">{{ group.odId }}</span>
                  <span v-if="group.header.orderPcbCount > 1" class="text-adm-primary text-xs leading-4">
                    PCB {{ group.header.orderPcbCount }}건 포함
                  </span>
                </span>
              </TableCell>
              <TableCell>
                <span class="font-noto flex min-w-0 flex-col gap-0.5" :title="row.projectName">
                  <span class="sr-only">주문 {{ row.odId }}</span>
                  <span class="text-adm-ink truncate text-sm leading-5 font-medium">{{ row.projectName }}</span>
                  <span class="text-adm-ink-4 text-xs leading-4">Q{{ row.specId }}</span>
                </span>
              </TableCell>
              <TableCell v-if="rowIndex === 0" :rowspan="group.items.length">
                <CustomerCell :name="group.header.customerName" :mb-id="group.header.mbId" stacked />
              </TableCell>
              <TableCell>
                <span class="text-adm-ink-2 text-sm leading-4 tabular-nums">{{ row.qty }}</span>
              </TableCell>
              <TableCell>
                <span class="text-adm-ink text-sm leading-4 font-bold tabular-nums">{{ fmtPcbAmount('KRW', row.lineAmount) }}</span>
              </TableCell>
              <TableCell class="text-center">
                <span class="inline-flex flex-wrap items-center justify-center gap-1 py-1">
                  <StatusChip :variant="pcbOrderStatusBadge(displayStatus(row)).variant">
                    {{ pcbOrderStatusBadge(displayStatus(row)).label }}
                  </StatusChip>
                  <!-- 줄 축 — 이 칩이 없으면 부분 취소된 줄이 살아 있는 줄과 똑같이 '입금'으로 보이고,
                       서버 가드는 막는데 화면은 진행 중이라 말한다(od 가 통째로 취소면 겹치니 제외). -->
                  <Tooltip v-if="row.lineCanceled && row.odStatus !== '취소'">
                    <TooltipTrigger as-child>
                      <StatusChip variant="secondary">줄 취소</StatusChip>
                    </TooltipTrigger>
                    <TooltipContent>
                      이 주문 줄만 취소됐습니다(주문서의 다른 줄은 살아 있습니다) — 협력 트랙 진행은 서버가 막습니다.
                    </TooltipContent>
                  </Tooltip>
                </span>
              </TableCell>
              <TableCell v-if="rowIndex === 0" :rowspan="group.items.length">
                <span class="text-adm-ink-2 block truncate text-sm leading-4" :title="group.header.settleCase">
                  {{ group.header.settleCase || '-' }}
                </span>
              </TableCell>
              <TableCell v-if="rowIndex === 0" :rowspan="group.items.length">
                <span class="font-noto flex flex-col items-start gap-0.5 py-1" :title="paymentTitle(group.header)" data-order-payment>
                  <span class="text-adm-ink text-sm leading-5 font-bold tabular-nums">
                    {{ fmtPcbAmount('KRW', group.header.orderAmount) }}
                  </span>
                  <span v-if="hasAdjustments(group.header)" class="text-adm-ink-4 text-xs leading-4 tabular-nums">
                    순결제 <span class="text-adm-ink font-medium">{{ fmtPcbAmount('KRW', group.header.netReceipt) }}</span>
                  </span>
                  <!-- 상태는 결제됨인데 미수가 남은 건 = 수납 없이 상태만 올린 주문(force-status).
                       PCB 축은 상태로만 isPaid 를 파생해 그대로 두면 영영 드러나지 않는다. -->
                  <Tooltip v-if="group.header.isPaid && group.header.misu > 0 && group.header.odStatus !== '취소'">
                    <TooltipTrigger as-child>
                      <StatusChip variant="danger">미수 {{ fmtPcbAmount('KRW', group.header.misu) }}</StatusChip>
                    </TooltipTrigger>
                    <TooltipContent>수납액이 결제금액에 못 미칩니다 — 통합 주문내역의 [입금 조정]으로 맞춰 주세요.</TooltipContent>
                  </Tooltip>
                  <!-- 반대 방향 — 돌려줄 돈. 취소 주문에도 남으므로 상태로 거르지 않는다. -->
                  <Tooltip v-else-if="group.header.misu < 0">
                    <TooltipTrigger as-child>
                      <StatusChip variant="warning">과입금 {{ fmtPcbAmount('KRW', -group.header.misu) }}</StatusChip>
                    </TooltipTrigger>
                    <TooltipContent>
                      수납액이 결제금액을 넘습니다 — 돌려줄 돈이 남아 있습니다(환불 실행은 주문 관리·결제사에서).
                    </TooltipContent>
                  </Tooltip>
                </span>
              </TableCell>
              <TableCell>
                <StatusChip v-if="row.poCount > 0" variant="secondary">발주 {{ row.poCount }}건</StatusChip>
                <StatusChip v-else-if="row.isPaid && row.odStatus !== '완료' && row.odStatus !== '취소'" variant="danger">
                  발주 대기
                </StatusChip>
                <span v-else class="text-adm-ink-4 text-sm leading-4">-</span>
              </TableCell>
              <TableCell v-if="rowIndex === 0" :rowspan="group.items.length">
                <span class="font-noto inline-flex items-center gap-1.5 text-sm leading-4 whitespace-nowrap tabular-nums">
                  <span class="text-adm-ink-2">{{ fmtDate(group.header.orderedAt) }}</span>
                  <span
                    v-if="awaitingDays(group.header) !== null"
                    class="text-adm-ink font-medium"
                    title="입금 전 — 주문 뒤 지난 날수"
                  >D+{{ awaitingDays(group.header) }}</span>
                </span>
              </TableCell>
              <TableCell class="text-right">
                <span class="inline-flex items-center justify-end gap-1.5">
                  <Button
                    v-if="rowIndex === 0 && canConfirmReceipt(group.header)"
                    variant="adm-primary"
                    size="adm-xs"
                    :disabled="receipt.isPending.value"
                    @click.stop="void confirmReceipt(group.header)"
                  >
                    입금확인
                  </Button>
                  <Button v-if="canReviewCancel(row)" variant="adm-outline" size="adm-xs" @click.stop="cancelSpecId = row.specId">
                    취소
                  </Button>
                  <Button variant="adm-outline" size="adm-xs" @click.stop="openCase(row.specId)">
                    주문상세
                    <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                      <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                    </span>
                  </Button>
                </span>
              </TableCell>
            </TableRow>
          </template>
          <TableEmptyRow
            v-if="rows.length === 0"
            variant="adm"
            :colspan="11"
            :loading="list.isFetching.value"
            text="해당 상태의 주문이 없습니다."
          />
        </TableBody>
      </Table>
    </TooltipProvider>

    <ListPagination
      variant="numbers"
      class="mt-[26px]"
      :page="filters.page"
      :page-size="filters.pageSize"
      :total="total"
      @update:page="setPage"
    />

    <OrderCancelDialog
      v-if="cancelSpecId !== null"
      :spec-id="cancelSpecId"
      @close="cancelSpecId = null"
      @done="cancelSpecId = null"
      @open-case="openCancelCase"
    />
  </div>
</template>
