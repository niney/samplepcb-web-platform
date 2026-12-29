<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowDownToLineIcon, ArrowRightIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon } from '@lucide/vue';
import {
  ADMIN_SMT_ORDER_TABS,
  isSmartsmtProtectedOrder,
  type AdminSmtOrderItemType,
  type AdminSmtOrderTab,
  type AdminSmtPullResponseType,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import { queryPage, queryString, queryTab, replaceSmtListQuery, smtQuoteTo } from '@/next/smt-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import RowCheckbox from '@/next/components/common/RowCheckbox.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import SelectionBar from '@/next/components/common/SelectionBar.vue';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import SmtReviewStateCell from '@/next/components/smt/SmtReviewStateCell.vue';
import SmtSupplyCell from '@/next/components/smt/SmtSupplyCell.vue';
import { smtMemberBadge } from '@/next/components/smt/smt-badges';
import { smtDeleteConfirmMessage, smtDeleteOutcome, type SmtDeleteOutcome } from '@/next/components/smt/smt-delete';
import { smtAmount, smtCount, smtEstimate, smtPullReplayNote } from '@/next/components/smt/smt-format';
import {
  findSmtQuoteRowId,
  useAdminSmtOrders,
  useDeleteSmtOrders,
  usePullSmtQuote,
  type AdminSmtOrderFilters,
} from '@/next/components/smt/useAdminSmt';

// SMT 견적관리 — docs/SMARTSMT_INTEGRATION.md §15. SmartSMT 가 보낸 견적서를 주문 단위로 보고, 검토해 고객에게 보낸다
// (한 주문에 견적이 여럿이면 마지막에 받은 견적이 한 줄을 대표한다). 줄을 누르면 그 견적의 상세로 간다.
// 금액: 담당자가 확정해 보낸 합계(부가세 포함). 그 전에는 SmartSMT 의 계산이라 늘 '추정'을 붙이고, 그것도 없으면 '미정'(0원이 아니다).
// 견적서 가져오기 = 전송을 놓쳤을 때 주문 번호로 SmartSMT 에서 당겨 오기(파일 없음, SmartSMT 보관 24시간).
// 선택 삭제 = 현재 쪽의 주문을 체크해 통째로 지운다(하드 삭제, §11). 확정한 주문도 막지 않고 확인창이 안내한다.
// 삭제 금지 주문(SMARTSMT_PROTECTED_ORDER_IDS)과 고객이 주문한 의뢰(영카트 주문됨, §13)는 체크를 잠근다.

const route = useRoute();
const router = useRouter();

// 처음 여는 칸은 견적 보내기 전 — 메뉴 배지가 센 칸이다(§13.20).
const initialTab = queryTab(route.query.tab, ADMIN_SMT_ORDER_TABS, 'unsent');
const tab = ref<AdminSmtOrderTab>(initialTab);
const filters = ref<AdminSmtOrderFilters>({
  page: queryPage(route.query.page),
  pageSize: 20,
  tab: initialTab,
  q: queryString(route.query.q),
});
const list = useAdminSmtOrders(filters);

const rows = computed(() => list.data.value?.data.items ?? []);
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? null);

// 건수는 검색어를 뺀 탭별 주문 수(서버). 견적을 보냈는가 = 담당자가 확정했는가(§13.8).
const tabs = computed<QueueTab<AdminSmtOrderTab>[]>(() => [
  { key: 'all', label: '전체', count: counts.value?.all ?? null },
  { key: 'unsent', label: '견적 보내기 전', count: counts.value?.unsent ?? null, attention: true },
  { key: 'sent', label: '견적 보냄', count: counts.value?.sent ?? null },
]);
const emptyText = computed(() => {
  if (filters.value.q.trim() !== '') {
    return tab.value === 'all' ? '검색 결과가 없습니다.' : '이 탭에는 검색 결과가 없습니다 — 「전체」 탭에서도 찾아보세요.';
  }
  if (tab.value === 'unsent') return '보낼 견적이 없습니다.';
  return tab.value === 'sent' ? '아직 보낸 견적이 없습니다.' : '견적이 없습니다 — SmartSMT 가 견적서를 보내면 여기에 쌓입니다.';
});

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
  [tab, filters],
  () => {
    replaceSmtListQuery(router, route.query, { tab: tab.value, page: filters.value.page, q: filters.value.q });
  },
  { deep: true, immediate: true },
);

/** 금액 한 칸 — 확정해 보낸 합계, 없으면 추정(SmartSMT 의 계산), 그것도 없으면 미정. */
const amountOf = (latest: AdminSmtOrderItemType['latest']): { text: string; tone: string } => {
  if (latest === null) return { text: '—', tone: 'text-muted-foreground' };
  if (latest.reviewStatus === 'confirmed') return { text: smtAmount(latest.reviewTotal, latest.currency), tone: 'font-medium' };
  const estimate = smtEstimate(latest.finalTotal ?? latest.finalEstimatedTotal, latest.currency);
  return estimate === null ? { text: smtAmount(null), tone: 'text-warning' } : { text: estimate, tone: 'text-muted-foreground' };
};

const viewRows = computed(() =>
  rows.value.map((row) => ({
    row,
    latest: row.latest,
    member: smtMemberBadge(row.ownerIsMember),
    amount: amountOf(row.latest),
    // 주문 번호 · 견적 수는 칸을 두지 않는다 — 견적번호에 올려 두면 보인다(찾기는 주문 번호로도 된다).
    numberHint: `주문 번호 ${row.orderId} · 받은 견적 ${String(row.quoteCount)}건`,
    // 삭제 금지 주문 — 체크를 잠근다(서버도 건너뛴다).
    protectedOrder: isSmartsmtProtectedOrder(row.orderId),
    // 지울 수 없는 주문 — 삭제 금지 주문, 그리고 고객이 주문한 의뢰(주문을 취소해야 지울 수 있다).
    locked: isSmartsmtProtectedOrder(row.orderId) || row.shopOrder?.state === 'ordered',
  })),
);

// ── 선택 삭제 ───────────────────────────────────────────────────────────────────────────────
// 현재 쪽만 고른다(탭 · 쪽 · 검색이 바뀌면 선택을 비운다). 지우기 전에 확인창이 사라지는 것을 알리고(확정한 주문 포함),
// 결과는 건수로 알린다 — 일부가 건너뛰어질 수 있다(이미 없음 · 삭제 금지, 서버가 가른다).
const del = useDeleteSmtOrders();
const deleteNotice = ref<SmtDeleteOutcome | null>(null);
const deleteError = ref('');
const selectedIds = ref<Set<number>>(new Set());
const selectableIds = computed(() => viewRows.value.filter((v) => !v.locked).map((v) => v.row.id));
const selectedCount = computed(() => selectableIds.value.filter((id) => selectedIds.value.has(id)).length);
const headerChecked = computed<boolean | 'indeterminate'>(() =>
  selectableIds.value.length > 0 && selectedCount.value === selectableIds.value.length
    ? true
    : selectedCount.value > 0
      ? 'indeterminate'
      : false,
);

const clearSelection = (): void => {
  selectedIds.value = new Set();
};
watch(filters, clearSelection);

function toggleRow(id: number): void {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = next;
}
function toggleAll(): void {
  const next = new Set(selectedIds.value);
  if (headerChecked.value === true) for (const id of selectableIds.value) next.delete(id);
  else for (const id of selectableIds.value) next.add(id);
  selectedIds.value = next;
}

async function deleteSelected(): Promise<void> {
  const targets = viewRows.value.filter((v) => !v.locked && selectedIds.value.has(v.row.id));
  if (targets.length === 0 || del.isPending.value) return;
  const ok = await confirmDialog({
    title: '주문 삭제',
    message: smtDeleteConfirmMessage(
      targets.map((v) => ({ orderId: v.row.orderId, confirmed: v.latest?.reviewStatus === 'confirmed' })),
    ),
    confirmLabel: `${String(targets.length)}건 영구 삭제`,
    tone: 'danger',
  });
  if (!ok) return;

  deleteNotice.value = null;
  deleteError.value = '';
  pullNotice.value = null;
  const shownBefore = rows.value.length;
  try {
    const { data } = await del.mutateAsync(targets.map((v) => v.row.id));
    deleteNotice.value = smtDeleteOutcome(data);
    clearSelection();
    // 현재 쪽을 통째로 비웠으면 한 쪽 앞으로 물러난다(빈 쪽에 남지 않게).
    if (data.deletedCount >= shownBefore && filters.value.page > 1) setPage(filters.value.page - 1);
  } catch (e) {
    deleteError.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '주문을 삭제하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  }
}

function openRow(row: AdminSmtOrderItemType): void {
  if (row.latest === null) return;
  void router.push(smtQuoteTo(row.latest.id, route.fullPath));
}

// ── 견적서 가져오기 ─────────────────────────────────────────────────────────────────────────
// 대화상자를 연 채로 가져오고(실패하면 입력을 둔 채 서버 문장을 보인다), 성공하면 그 견적 상세로 간다.
// 응답에는 견적 번호만 오므로 상세 주소의 행 번호는 목록에서 찾는다(findSmtQuoteRowId). 이미 받아 둔 견적이면
// 새로 생긴 것이 없으니 이동하지 않고 알린 뒤 그 주문을 목록에 띄운다.
interface PullNotice {
  duplicate: boolean;
  orderId: string;
  quoteId: string;
  quoteRowId: number | null;
  /** 동봉 파일을 되받을 환경에서 채운 결과 한 줄(로컬 개발기에서만, §13.17). */
  fileNote: string | null;
}
const { pull } = usePullSmtQuote();
const pullNotice = ref<PullNotice | null>(null);

async function openPull(): Promise<void> {
  const pulled = ref<AdminSmtPullResponseType['data'] | null>(null);
  const values = await promptDialog({
    title: '견적서 가져오기',
    description:
      'SmartSMT 에서 주문 번호로 그 주문의 견적서를 가져옵니다. 고객이 마지막으로 요청한 것이 아니라 SmartSMT 에 지금 있는 내용이라, 고치는 중인 것일 수 있습니다. 동봉 파일은 오지 않고, SmartSMT 보관 기간(24시간)이 지난 주문은 가져올 수 없습니다.',
    fields: [{ name: 'orderId', label: '주문 번호', required: true, maxlength: 100, placeholder: 'SmartSMT 주문 번호' }],
    confirmLabel: '가져오기',
    submit: async (input) => {
      pulled.value = await pull(input.orderId ?? '');
    },
    errorFallback: '견적서를 가져오지 못했습니다.',
  });
  const result = pulled.value;
  if (values === null || result === null) return;

  const rowId = await findSmtQuoteRowId(result.orderId, result.quoteId).catch(() => null);
  if (!result.duplicate && rowId !== null) {
    await router.push(smtQuoteTo(rowId, route.fullPath));
    return;
  }
  pullNotice.value = {
    duplicate: result.duplicate,
    orderId: result.orderId,
    quoteId: result.quoteId,
    quoteRowId: rowId,
    fileNote: smtPullReplayNote(result.replay),
  };
  searchText.value = result.orderId;
  tab.value = 'all';
  applySearch();
}

function openPulledQuote(): void {
  const id = pullNotice.value?.quoteRowId ?? null;
  if (id !== null) void router.push(smtQuoteTo(id, route.fullPath));
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <PageHeader
      title="견적관리"
      description="SMT 견적을 검토해 고객에게 보냅니다 — 주문 한 건에 한 줄(마지막 견적 기준). PCB·부품이 확정돼야 보낼 수 있습니다."
    >
      <template #actions>
        <Button @click="void openPull()">
          <ArrowDownToLineIcon />
          견적서 가져오기
        </Button>
      </template>
    </PageHeader>

    <Alert v-if="pullNotice !== null" :variant="pullNotice.duplicate ? 'info' : 'success'" size="sm" role="status">
      <InfoIcon v-if="pullNotice.duplicate" />
      <CircleCheckIcon v-else />
      <AlertDescription>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            {{ pullNotice.duplicate ? '이미 받아 둔 견적입니다' : '견적서를 가져왔습니다' }} — 주문
            <span class="font-mono">{{ pullNotice.orderId }}</span> · 견적
            <span class="font-mono">{{ pullNotice.quoteId }}</span>
            <span v-if="pullNotice.fileNote !== null" data-testid="smt-pull-file-note"> · {{ pullNotice.fileNote }}</span>
          </span>
          <Button v-if="pullNotice.quoteRowId !== null" variant="link" size="xs" @click="openPulledQuote">
            견적 보기
            <ArrowRightIcon />
          </Button>
          <Button variant="ghost" size="xs" class="ml-auto" @click="pullNotice = null">닫기</Button>
        </div>
      </AlertDescription>
    </Alert>

    <Alert v-if="deleteNotice !== null" :variant="deleteNotice.tone" size="sm" role="status" data-testid="smt-delete-notice">
      <CircleCheckIcon v-if="deleteNotice.tone === 'success'" />
      <InfoIcon v-else />
      <AlertDescription>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{{ deleteNotice.text }}</span>
          <Button variant="ghost" size="xs" class="ml-auto" @click="deleteNotice = null">닫기</Button>
        </div>
      </AlertDescription>
    </Alert>
    <Alert v-if="deleteError !== ''" variant="destructive" size="sm" role="alert">
      <TriangleAlertIcon />
      <AlertDescription>{{ deleteError }}</AlertDescription>
    </Alert>

    <QueueTabs v-model="tab" :tabs="tabs">
      <template #end>
        <SearchInput v-model="searchText" placeholder="견적번호·의뢰 이름·고객 검색" @search="applySearch" />
      </template>
    </QueueTabs>

    <SelectionBar :count="selectedCount" @delete="void deleteSelected()" />

    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead class="w-10">
              <RowCheckbox
                :checked="headerChecked"
                label="현재 페이지 주문 전체 선택"
                :disabled="selectableIds.length === 0"
                @change="toggleAll"
              />
            </TableHead>
            <TableHead>견적번호</TableHead>
            <TableHead>고객</TableHead>
            <TableHead>요청 조달 방식</TableHead>
            <TableHead>견적 검토 상태</TableHead>
            <TableHead>희망 납기</TableHead>
            <TableHead class="text-right">수량</TableHead>
            <TableHead class="text-right">금액 (VAT 포함)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="v in viewRows"
            :key="v.row.id"
            :class="v.latest === null ? '' : 'cursor-pointer'"
            :data-testid="`smt-order-${v.row.orderId}`"
            :data-state="selectedIds.has(v.row.id) ? 'selected' : undefined"
            @click="openRow(v.row)"
          >
            <TableCell>
              <RowCheckbox
                :checked="selectedIds.has(v.row.id)"
                :label="`${v.row.orderId} 선택`"
                :disabled="v.locked"
                @change="toggleRow(v.row.id)"
              />
            </TableCell>
            <TableCell :title="v.numberHint">
              <span class="inline-flex items-center gap-1.5 whitespace-nowrap">
                <span class="font-mono text-xs font-medium" data-testid="smt-row-quote">{{ v.latest?.quoteId ?? '—' }}</span>
                <Badge v-if="v.protectedOrder" variant="outline" title="삭제할 수 없는 주문 — 왕복 시험 의뢰입니다">삭제 금지</Badge>
              </span>
              <span class="text-muted-foreground block max-w-48 truncate text-xs" :title="v.row.title" data-testid="smt-row-title">{{ v.row.title }}</span>
            </TableCell>
            <TableCell>
              <!-- 이름을 앞세우고 아이디를 작게. 아이디가 없으면 '—'(비회원이라 단정하지 않는다), 회원 대조에 실패한 아이디만 '회원 아님'. -->
              <span class="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-1">
                <span
                  v-if="v.row.ownerName !== null && v.row.ownerName !== ''"
                  class="max-w-48 truncate font-medium"
                  :title="v.row.ownerName"
                >
                  {{ v.row.ownerName }}
                </span>
                <span class="text-muted-foreground text-xs whitespace-nowrap">{{ v.row.ownerMbId ?? '—' }}</span>
                <Badge v-if="v.member !== null" :variant="v.member.variant">{{ v.member.label }}</Badge>
              </span>
            </TableCell>
            <TableCell data-testid="smt-row-supply"><SmtSupplyCell :supply="v.row.supply" /></TableCell>
            <TableCell data-testid="smt-row-state"><SmtReviewStateCell :item="v.row" /></TableCell>
            <TableCell class="whitespace-nowrap tabular-nums" :class="v.row.dueOn === null ? 'text-muted-foreground' : ''" data-testid="smt-row-due">
              {{ v.row.dueOn ?? '미지정' }}
            </TableCell>
            <TableCell class="text-right tabular-nums">{{ smtCount(v.latest?.quantity ?? null) }}</TableCell>
            <TableCell class="text-right whitespace-nowrap tabular-nums" data-testid="smt-row-amount"><span :class="v.amount.tone">{{ v.amount.text }}</span></TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="rows.length === 0"
            :colspan="8"
            :loading="list.isFetching.value"
            :text="emptyText"
          />
        </TableBody>
      </Table>
    </TableCard>

    <ListPagination :page="filters.page" :page-size="filters.pageSize" :total="total" @update:page="setPage" />
  </div>
</template>
