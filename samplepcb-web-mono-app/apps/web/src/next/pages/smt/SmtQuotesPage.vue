<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowDownToLineIcon, ArrowRightIcon, CircleCheckIcon, InfoIcon, TriangleAlertIcon } from '@lucide/vue';
import {
  ADMIN_SMT_ORDER_TABS,
  SMARTSMT_STRATEGY_LABELS,
  isSmartsmtProtectedOrder,
  smartsmtLabel,
  type AdminSmtOrderItemType,
  type AdminSmtOrderTab,
  type AdminSmtPullResponseType,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import { useAdminOrigin } from '@/next/lib/admin-origin';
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
import {
  smtBlockedBadge,
  smtMemberBadge,
  smtQuoteStatusBadge,
  smtShopOrderBadge,
  smtSourceBadge,
} from '@/next/components/smt/smt-badges';
import { smtDeleteConfirmMessage, smtDeleteOutcome, type SmtDeleteOutcome } from '@/next/components/smt/smt-delete';
import { smtAmount, smtCount, smtDateTime, smtEstimate, smtPullReplayNote } from '@/next/components/smt/smt-format';
import {
  findSmtQuoteRowId,
  useAdminSmtOrders,
  useDeleteSmtOrders,
  usePullSmtQuote,
  type AdminSmtOrderFilters,
} from '@/next/components/smt/useAdminSmt';

// SMT 받은 견적 — docs/SMARTSMT_INTEGRATION.md §4.6. SmartSMT 가 계산을 끝내 보낸 견적서를 주문 단위로 본다
// (한 주문에 견적이 여럿이면 마지막에 받은 견적이 한 줄을 대표한다). 줄을 누르면 그 견적의 상세로 간다.
// 금액: **최종 금액 = 통합 합계(finalTotal)**, null 이면 '미정'(0원이 아니다) — 그때는 SMT 작업비(smtTotal)를 보조로 보인다.
// 견적서 가져오기 = 전송을 놓쳤을 때 주문 번호로 SmartSMT 에서 당겨 오기(파일 없음, SmartSMT 보관 24시간).
// 선택 삭제 = 현재 쪽의 주문을 체크해 통째로 지운다(하드 삭제, §11). 확정한 주문도 막지 않고 확인창이 안내한다.
// 삭제 금지 주문(SMARTSMT_PROTECTED_ORDER_IDS)과 고객이 주문한 의뢰(영카트 주문됨, §13)는 체크를 잠근다.

const route = useRoute();
const router = useRouter();

// 「견적」 단계 화면(SmtTrackPage)의 SMT 탭으로 열렸으면(§13.8) 아직 고객에게 보내지 않은 견적부터 보인다.
const embedded = useAdminOrigin() !== null;
const initialTab = queryTab(route.query.tab, ADMIN_SMT_ORDER_TABS, embedded ? 'unsent' : 'all');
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

// 건수는 검색어를 뺀 탭별 주문 수(서버). 검토 필요 · 보내기 전은 담당자가 볼 차례라 건수를 강조한다 — 둘 다 확정 전인 견적이다.
// 「견적」 단계 화면의 탭으로 열리면 강조는 보내기 전 하나다: 그 수가 바깥 탭 · 메뉴 배지의 수이고(§13.20), 검토 필요는 그 안에 든다.
const tabs = computed<QueueTab<AdminSmtOrderTab>[]>(() => [
  { key: 'all', label: '전체', count: counts.value?.all ?? null },
  { key: 'review', label: '검토 필요', count: counts.value?.review ?? null, attention: !embedded },
  { key: 'undetermined', label: '합계 미확정', count: counts.value?.undetermined ?? null },
  // 지금 견적을 고객에게 보냈는가 — PCB · 부품의 확정가가 모이면 보낸다(§13.8).
  { key: 'unsent', label: '견적 보내기 전', count: counts.value?.unsent ?? null, attention: true },
  { key: 'sent', label: '견적 보냄', count: counts.value?.sent ?? null },
]);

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

// 줄마다 배지를 한 번만 고른다(템플릿에서 같은 함수를 여러 번 부르지 않게).
const viewRows = computed(() =>
  rows.value.map((row) => ({
    row,
    latest: row.latest,
    member: smtMemberBadge(row.ownerIsMember),
    status: row.latest === null ? null : smtQuoteStatusBadge(row.latest.quoteStatus),
    blocked: row.latest === null ? null : smtBlockedBadge(row.latest.blockedBy),
    pulled: row.latest?.source === 'pull' ? smtSourceBadge(row.latest.source) : null,
    // 영카트 주문 상태(§13) — 장바구니 · 주문됨(입금 대기 / 결제 완료) · 주문 취소. 담지 않았으면 배지가 없다.
    shop: smtShopOrderBadge(row.shopOrder),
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
const pull = usePullSmtQuote();
const pullNotice = ref<PullNotice | null>(null);

async function openPull(): Promise<void> {
  const pulled = ref<AdminSmtPullResponseType['data'] | null>(null);
  const values = await promptDialog({
    title: '견적서 가져오기',
    description:
      'SmartSMT 에서 주문 번호로 그 주문의 견적서를 가져옵니다. 동봉 파일은 오지 않고, SmartSMT 보관 기간(24시간)이 지난 주문은 가져올 수 없습니다.',
    fields: [{ name: 'orderId', label: '주문 번호', required: true, maxlength: 100, placeholder: 'SmartSMT 주문 번호' }],
    confirmLabel: '가져오기',
    submit: async (input) => {
      pulled.value = (await pull.mutateAsync(input.orderId ?? '')).data;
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
      title="받은 견적"
      description="SmartSMT 가 계산해 보낸 SMT 견적서 — 주문 한 건에 한 줄(마지막 견적 기준). 최종 금액은 PCB·부품·배송까지 더한 통합 합계입니다."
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
        <SearchInput v-model="searchText" placeholder="주문 번호·고객 이름·아이디 검색" @search="applySearch" />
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
            <TableHead>주문 번호</TableHead>
            <TableHead>고객</TableHead>
            <TableHead>구분</TableHead>
            <TableHead class="text-right">수량</TableHead>
            <TableHead class="text-right">최종 금액</TableHead>
            <TableHead>상태</TableHead>
            <TableHead class="text-right">견적 수</TableHead>
            <TableHead>받은 시각</TableHead>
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
            <TableCell class="font-mono text-xs font-medium">
              {{ v.row.orderId }}
              <Badge v-if="v.protectedOrder" variant="outline" class="ml-1" title="삭제할 수 없는 주문 — 왕복 시험 의뢰입니다">삭제 금지</Badge>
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
            <TableCell>{{ smartsmtLabel(SMARTSMT_STRATEGY_LABELS, v.latest?.strategy) }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ smtCount(v.latest?.quantity ?? null) }}</TableCell>
            <TableCell class="text-right">
              <template v-if="v.latest !== null">
                <div class="font-medium tabular-nums" :class="v.latest.finalTotal === null ? 'text-warning' : ''">
                  {{ smtAmount(v.latest.finalTotal, v.latest.currency) }}
                </div>
                <!-- 최종 금액이 미정이면 SmartSMT 의 추정(고객 화면의 가견적)을 보조로 — 확정으로 읽히지 않게 이름을 붙인다. -->
                <!-- 관리자가 항목 금액을 확정했으면 그 합계를 먼저 보인다. -->
                <div v-if="v.latest.reviewStatus === 'confirmed'" class="text-success text-xs tabular-nums" data-testid="smt-row-confirmed">
                  확정 {{ smtAmount(v.latest.reviewTotal, v.latest.currency) }}
                </div>
                <template v-else-if="v.latest.finalTotal === null">
                  <div
                    v-if="v.latest.finalEstimatedTotal !== null"
                    class="text-muted-foreground text-xs tabular-nums"
                    data-testid="smt-row-estimate"
                  >
                    {{ smtEstimate(v.latest.finalEstimatedTotal, v.latest.currency) }}
                  </div>
                  <div v-else class="text-muted-foreground text-xs tabular-nums">
                    SMT 작업비 {{ smtAmount(v.latest.smtTotal, v.latest.currency) }}
                  </div>
                </template>
              </template>
              <span v-else class="text-muted-foreground">—</span>
            </TableCell>
            <TableCell>
              <span v-if="v.status !== null" class="inline-flex flex-wrap items-center gap-1">
                <Badge :variant="v.status.variant">{{ v.status.label }}</Badge>
                <Badge v-if="v.blocked !== null" :variant="v.blocked.variant">{{ v.blocked.label }}</Badge>
                <Badge v-if="v.pulled !== null" :variant="v.pulled.variant">{{ v.pulled.label }}</Badge>
                <!-- 영카트 주문 상태(§13) — 주문된 의뢰는 지울 수 없어 체크가 잠긴다. -->
                <Badge
                  v-if="v.shop !== null"
                  :variant="v.shop.variant"
                  :title="v.row.shopOrder?.odId ? `주문 번호 ${v.row.shopOrder.odId}` : undefined"
                  data-testid="smt-row-shop"
                >
                  {{ v.shop.label }}
                </Badge>
                <!-- 고객이 SmartSMT 화면에서 지금 확정을 보고 주문을 요청했다(§14.3) — 결제는 아직일 수 있다. -->
                <Badge
                  v-if="v.latest?.orderRequestedAt"
                  variant="info"
                  :title="`고객이 확정 견적을 확인하고 주문을 요청했습니다 — ${smtDateTime(v.latest.orderRequestedAt)}`"
                  data-testid="smt-row-order-requested"
                >
                  주문 요청
                </Badge>
              </span>
              <span v-else class="text-muted-foreground">견적 없음</span>
            </TableCell>
            <TableCell class="text-right tabular-nums">{{ v.row.quoteCount }}</TableCell>
            <TableCell class="text-muted-foreground tabular-nums">
              {{ smtDateTime(v.latest?.receivedAt ?? v.row.lastReceivedAt) }}
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="rows.length === 0"
            :colspan="9"
            :loading="list.isFetching.value"
            :text="filters.q.trim() === ''
              ? '받은 견적이 없습니다 — SmartSMT 가 견적서를 보내면 여기에 쌓입니다.'
              : '검색 결과가 없습니다.'"
          />
        </TableBody>
      </Table>
    </TableCard>

    <ListPagination :page="filters.page" :page-size="filters.pageSize" :total="total" @update:page="setPage" />
  </div>
</template>
