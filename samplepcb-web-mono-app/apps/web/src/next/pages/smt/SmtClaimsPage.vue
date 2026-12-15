<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowRightIcon } from '@lucide/vue';
import {
  ADMIN_SMT_CLAIM_TABS,
  SMT_CLAIM_KIND_LABELS,
  SMT_CLAIM_REMEDY_LABELS,
  SMT_CLAIM_RESOLUTION_LABELS,
  SMT_CLAIM_STATUS_LABELS,
  SMT_REWORK_STAGE_LABELS,
  type AdminSmtClaimTab,
  type SmtClaimStatus,
  type SmtClaimViewType,
} from '@sp/api-contract';
import { queryPage, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smtQuoteTo } from '@/next/smt-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import { smtDateTime } from '@/next/components/smt/smt-format';
import { useAdminSmtClaims, type AdminSmtClaimFilters } from '@/next/components/smt/useAdminSmtClaims';

// SMT 클레임 · A/S 큐 — 배송한 SMT 주문에 접수된 문제를 할 차례로 가른다(docs/SMARTSMT_INTEGRATION.md §13.14).
//   접수됨 → 검토 중 → 처리 완료(재작업이면 재발송까지) / 처리 불가
// 여기는 찾는 곳이다: 검토 · 판정 · 재작업 진행은 줄을 눌러 SMT 상세의 「클레임 · A/S」 카드에서 한다(조작 경로 하나).

const TAB_LABELS: Readonly<Record<AdminSmtClaimTab, string>> = {
  pending: '할 일',
  open: '접수됨',
  reviewing: '검토 중',
  rework: '재작업 중',
  closed: '끝남',
  all: '전체',
};

const route = useRoute();
const router = useRouter();
const tab = ref<AdminSmtClaimTab>(queryTab(route.query.tab, ADMIN_SMT_CLAIM_TABS, 'pending'));
const filters = ref<AdminSmtClaimFilters>({ page: queryPage(route.query.page), pageSize: 20, tab: tab.value });
const { data, isFetching } = useAdminSmtClaims(filters);

const items = computed(() => data.value?.data.items ?? []);
const counts = computed(() => data.value?.data.counts ?? null);
const total = computed(() => data.value?.data.total ?? 0);

const tabs = computed<QueueTab<AdminSmtClaimTab>[]>(() =>
  ADMIN_SMT_CLAIM_TABS.map((key) => ({ key, label: TAB_LABELS[key], count: counts.value?.[key] ?? null, attention: key === 'pending' })),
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

const statusVariant = (status: SmtClaimStatus): 'warning' | 'info' | 'success' | 'secondary' =>
  status === 'open' ? 'warning' : status === 'reviewing' ? 'info' : status === 'resolved' ? 'success' : 'secondary';

/** 이 줄에서 다음에 할 일 — 한 줄로. */
const nextText = (claim: SmtClaimViewType): string => {
  if (claim.status === 'open') return '검토를 시작합니다';
  if (claim.status === 'reviewing') return '판정하고 고객에게 회신';
  if (claim.status === 'rejected') return '처리 불가로 종결';
  switch (claim.reworkStatus) {
    case 'waiting_return':
      return '고객이 보낸 제품의 회수 입고를 적습니다';
    case 'returned':
      return '재작업을 시작합니다';
    case 'reworking':
      return '재작업이 끝나면 재발송';
    case 'shipped':
      return '재발송 완료';
    default:
      return claim.resolutionKind === null ? '처리 완료' : `${SMT_CLAIM_RESOLUTION_LABELS[claim.resolutionKind]}(으)로 종결`;
  }
};

const viewItems = computed(() =>
  items.value.map((claim) => ({
    claim,
    to: claim.quoteRowId === null ? null : smtQuoteTo(claim.quoteRowId, route.fullPath, { section: 'claims' }),
    statusLabel: SMT_CLAIM_STATUS_LABELS[claim.status],
    statusVariant: statusVariant(claim.status),
    qty: claim.orderedQty > 0 ? `${String(claim.affectedQty)} / ${String(claim.orderedQty)}` : String(claim.affectedQty),
    next: nextText(claim),
  })),
);
</script>

<template>
  <div class="flex flex-col gap-6" data-testid="smt-claims-page">
    <PageHeader title="클레임·A/S">
      <template #description>
        배송한 SMT 주문에 접수된 문제 — <span class="text-foreground font-medium">접수 → 검토 → 처리 완료(재작업 · 환불 협의 · 안내)</span>로
        나아갑니다. 판정과 재작업 진행은 의뢰를 열어 「클레임 · A/S」 카드에서 합니다.
      </template>
    </PageHeader>

    <QueueTabs v-model="tab" :tabs="tabs" />

    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>SMT 의뢰</TableHead>
            <TableHead>고객 · 주문</TableHead>
            <TableHead>유형</TableHead>
            <TableHead>문제 수량</TableHead>
            <TableHead>상태</TableHead>
            <TableHead>할 일</TableHead>
            <TableHead>접수</TableHead>
            <TableHead class="w-0" />
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="v in viewItems" :key="v.claim.id" :data-testid="`smt-claims-row-${v.claim.id}`">
            <TableCell>
              <RouterLink v-if="v.to !== null" :to="v.to" class="text-primary hover:underline" data-testid="smt-claims-open">
                {{ v.claim.title }}
              </RouterLink>
              <span v-else>{{ v.claim.title }}</span>
              <span class="text-muted-foreground block font-mono text-xs">{{ v.claim.orderId }}</span>
            </TableCell>
            <TableCell>
              <span class="text-xs whitespace-nowrap">{{ v.claim.mbId }}</span>
              <span class="text-muted-foreground block font-mono text-xs">{{ v.claim.odId }}</span>
            </TableCell>
            <TableCell>
              {{ SMT_CLAIM_KIND_LABELS[v.claim.kind] }}
              <span class="text-muted-foreground block text-xs">{{ SMT_CLAIM_REMEDY_LABELS[v.claim.requestedRemedy] }}</span>
            </TableCell>
            <TableCell class="tabular-nums">{{ v.qty }}</TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center gap-1">
                <Badge :variant="v.statusVariant" data-testid="smt-claims-status">{{ v.statusLabel }}</Badge>
                <Badge v-if="v.claim.reworkStatus !== null" :variant="v.claim.reworkStatus === 'shipped' ? 'success' : 'info'" data-testid="smt-claims-rework">
                  {{ SMT_REWORK_STAGE_LABELS[v.claim.reworkStatus] }}
                </Badge>
                <Badge v-if="v.claim.createdByRole === 'admin'" variant="outline">대리 접수</Badge>
              </span>
            </TableCell>
            <TableCell class="text-muted-foreground text-xs">{{ v.next }}</TableCell>
            <TableCell class="text-muted-foreground text-xs whitespace-nowrap">{{ smtDateTime(v.claim.submittedAt) }}</TableCell>
            <TableCell>
              <Button v-if="v.to !== null" variant="outline" size="xs" as-child>
                <RouterLink :to="v.to">
                  열기
                  <ArrowRightIcon />
                </RouterLink>
              </Button>
            </TableCell>
          </TableRow>
          <TableEmptyRow v-if="items.length === 0" :colspan="8" :loading="isFetching" text="해당 칸의 클레임이 없습니다." />
        </TableBody>
      </Table>
    </TableCard>

    <ListPagination v-if="data !== undefined" :page="filters.page" :page-size="filters.pageSize" :total="total" @update:page="setPage" />
  </div>
</template>
