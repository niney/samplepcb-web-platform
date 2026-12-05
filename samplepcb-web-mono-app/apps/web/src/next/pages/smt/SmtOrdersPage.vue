<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowRightIcon } from '@lucide/vue';
import { ApiRequestError } from '@sp/shared';
import {
  ADMIN_SMT_PAYMENT_TABS,
  type AdminSmtPaymentItemType,
  type AdminSmtPaymentLineType,
  type AdminSmtPaymentTab,
} from '@sp/api-contract';
import { confirmDialog } from '@/next/lib/dialog';
import { queryPage, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smtQuoteTo } from '@/next/smt-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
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
import { smtPaymentLineBadge, smtPaymentStatusBadge } from '@/next/components/smt/smt-badges';
import { smtAmount } from '@/next/components/smt/smt-format';
import { useAdminSmtPayments, useConfirmSmtReceipt, type AdminSmtPaymentFilters } from '@/next/components/smt/useAdminSmt';

// SMT 주문·결제(주문 축, docs/SMARTSMT_INTEGRATION.md §13) — 고객이 확정 견적으로 주문한 영카트 주문.
// 결제 관점만 본다: 입금 대기 → 입금확인. 스마트 BOM 주문·결제(SmartbomOrdersPage)와 같은 짜임이다.
// 의뢰 하나 = 카트 1행이고, 같이 고른 의뢰는 한 주문 아래에 모인다. 주문 취소 · 환불과 주문 상세 편집은 통합 주문내역에서 한다.
// 주문된 의뢰는 잠긴다 — 견적 확정을 바꿀 수 없고 지울 수 없고 새 견적을 받지 않는다(취소하면 풀린다).

const TAB_LABELS: Record<AdminSmtPaymentTab, string> = {
  all: '전체',
  awaiting_payment: '입금 대기',
  paid: '결제 완료',
  completed: '완료',
};

const route = useRoute();
const router = useRouter();
// 처음 여는 칸은 입금 대기 — 메뉴 배지가 센 칸이다(§13.20).
const tab = ref<AdminSmtPaymentTab>(queryTab(route.query.tab, ADMIN_SMT_PAYMENT_TABS, 'awaiting_payment'));
const filters = ref<AdminSmtPaymentFilters>({ page: queryPage(route.query.page), pageSize: 20, tab: tab.value });
const { data, isFetching } = useAdminSmtPayments(filters);

const items = computed(() => data.value?.data.items ?? []);
const counts = computed(() => data.value?.data.counts ?? null);
const total = computed(() => data.value?.data.total ?? 0);

const tabCount = (key: AdminSmtPaymentTab): number | null => {
  const c = counts.value;
  if (c === null) return null;
  return key === 'all' ? c.all : key === 'awaiting_payment' ? c.awaitingPayment : key === 'paid' ? c.paid : c.completed;
};
// 입금 대기가 "지금 할 일" 칸이다.
const tabs = computed<QueueTab<AdminSmtPaymentTab>[]>(() =>
  ADMIN_SMT_PAYMENT_TABS.map((key) => ({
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

// 줄마다 배지를 한 번만 고른다.
const viewItems = computed(() =>
  items.value.map((item) => ({
    item,
    status: smtPaymentStatusBadge(item),
    lines: item.lines.map((line) => ({ line, badge: smtPaymentLineBadge(line) })),
  })),
);

/** 의뢰의 견적 상세 — 돌아올 때 이 목록(탭 · 쪽)으로 온다. */
const lineTo = (line: AdminSmtPaymentLineType) => (line.quoteRowId === null ? null : smtQuoteTo(line.quoteRowId, route.fullPath));

// 무통장 미입금 주문만 여기서 입금확인한다 — 살아 있는 SMT 줄이 아직 '주문'(입금 전)일 때.
const canConfirmReceipt = (item: AdminSmtPaymentItemType): boolean =>
  item.odStatus === '주문' &&
  item.settleCase.includes('무통장') &&
  item.lines.some((line) => line.isCurrentAttempt && !line.isCanceled && line.ctStatus === '주문');

// 주문일시 — 한국 스타일("2026. 12. 5. 오후 6:32"). 서버 값은 'YYYY-MM-DD HH:mm:ss'.
const fmtDate = (v: string | null): string =>
  v === null
    ? '—'
    : new Date(v.replace(' ', 'T')).toLocaleString('ko-KR', {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
const won = (value: number): string => smtAmount(value, 'KRW');

// ── 입금확인 — 통합 주문의 전이 API(코어 미러 + 알림) 재사용 ─────────────
const receipt = useConfirmSmtReceipt();
const actionError = ref('');

async function confirmReceipt(item: AdminSmtPaymentItemType): Promise<void> {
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
    actionError.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '입금확인에 실패했습니다.';
  }
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <PageHeader title="주문·결제">
      <template #description>
        고객이 확정 견적으로 주문한 SMT 의뢰 — 무통장 <span class="text-foreground font-medium">입금확인</span>은 여기서,
        주문 취소·환불과 주문 상세 편집은 통합 주문내역에서 합니다. 주문된 의뢰는 견적 확정을 바꿀 수 없습니다.
      </template>
      <template #actions>
        <Button variant="outline" size="sm" as-child>
          <RouterLink :to="{ name: 'admin-orders' }" title="주문 취소·환불과 주문 상세 편집은 통합 관리 주문내역에서">
            통합 주문내역
            <ArrowRightIcon />
          </RouterLink>
        </Button>
      </template>
    </PageHeader>

    <Alert v-if="actionError !== ''" variant="destructive" size="sm" role="alert">
      <AlertDescription>{{ actionError }}</AlertDescription>
    </Alert>

    <QueueTabs v-model="tab" :tabs="tabs" />

    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>주문번호</TableHead>
            <TableHead>주문일시</TableHead>
            <TableHead>고객</TableHead>
            <TableHead>SMT 의뢰</TableHead>
            <TableHead>결제수단</TableHead>
            <TableHead class="text-right">주문 합계</TableHead>
            <TableHead class="text-right">수납 / 미수</TableHead>
            <TableHead class="text-center">진행 / 작업</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="v in viewItems" :key="v.item.odId" :data-testid="`smt-payment-${v.item.odId}`">
            <TableCell class="align-top">
              <span class="text-muted-foreground font-mono text-xs">{{ v.item.odId }}</span>
            </TableCell>
            <TableCell class="text-muted-foreground align-top">{{ fmtDate(v.item.orderedAt) }}</TableCell>
            <TableCell class="align-top">
              <CustomerCell :name="v.item.customerName" :mb-id="v.item.mbId" />
            </TableCell>
            <TableCell class="align-top">
              <ul class="flex flex-col gap-1">
                <li v-for="entry in v.lines" :key="entry.line.ctId" class="flex max-w-72 items-center gap-1.5">
                  <RouterLink
                    v-if="lineTo(entry.line) !== null"
                    :to="lineTo(entry.line) ?? ''"
                    class="min-w-0 flex-1 truncate text-xs hover:underline"
                    :class="entry.line.isCanceled || !entry.line.isCurrentAttempt ? 'text-muted-foreground' : 'text-primary'"
                    :title="`${entry.line.title} · 주문 번호 ${entry.line.orderId}`"
                    data-testid="smt-payment-line"
                  >
                    {{ entry.line.title }}
                  </RouterLink>
                  <span v-else class="text-muted-foreground min-w-0 flex-1 truncate text-xs" :title="entry.line.title">
                    {{ entry.line.title }}
                  </span>
                  <Badge :variant="entry.badge.variant">{{ entry.badge.label }}</Badge>
                  <!-- 이행 진행(§13.7) — 결제된 줄이 자재 준비 · 조립 · 검사 가운데 어디에 있는가. -->
                  <Badge v-if="entry.line.progress !== null" variant="info" data-testid="smt-payment-progress">{{ entry.line.progress }}</Badge>
                </li>
              </ul>
            </TableCell>
            <TableCell class="text-muted-foreground align-top text-xs">{{ v.item.settleCase || '—' }}</TableCell>
            <TableCell class="text-right align-top font-semibold tabular-nums">{{ won(v.item.orderPrice) }}</TableCell>
            <TableCell class="text-right align-top text-xs tabular-nums">
              <span class="block">{{ won(v.item.receiptPrice) }}</span>
              <span v-if="v.item.misu > 0" class="text-destructive block">미수 {{ won(v.item.misu) }}</span>
              <!-- 음수는 돌려줄 돈 — 표시하지 않으면 과입금 주문이 정상 건과 구분되지 않는다. -->
              <span v-else-if="v.item.misu < 0" class="text-warning block">과입금 {{ won(-v.item.misu) }}</span>
            </TableCell>
            <TableCell class="text-center align-top">
              <span class="flex flex-col items-center gap-1.5">
                <Badge :variant="v.status.variant" data-testid="smt-payment-status">{{ v.status.label }}</Badge>
                <Button
                  v-if="canConfirmReceipt(v.item)"
                  size="sm"
                  :disabled="receipt.isPending.value"
                  data-testid="smt-payment-confirm"
                  @click="void confirmReceipt(v.item)"
                >
                  입금확인
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <TableEmptyRow v-if="items.length === 0" :colspan="8" :loading="isFetching" text="해당 상태의 주문이 없습니다." />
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
