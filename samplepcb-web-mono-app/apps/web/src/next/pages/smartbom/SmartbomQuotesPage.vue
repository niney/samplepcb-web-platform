<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AdminBomQuoteSummaryType, BomQuoteStatusType } from '@sp/api-contract';
import rowChevron from '@/assets/admin/chevron-row.svg';
import rowChevronWhite from '@/assets/admin/chevron-row-white.svg';
import { useAdminBomQuotes, usePatchAdminBomQuote } from '@/admin/useAdminBomQuotes';
import { smartbomCaseNo, smartbomFmtWon } from '@/admin/smartbom';
import { formatDateTime } from '@/lib/format';
import { queryPage, queryTab, replaceListQuery } from '@/next/lib/list-query';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { smtQuoteTo } from '@/next/smt-navigation';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/next/components/ui/tooltip';
import ListPagination from '@/next/components/common/ListPagination.vue';
import OriginFilter from '@/next/components/common/OriginFilter.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import RowCheckbox from '@/next/components/common/RowCheckbox.vue';
import SelectionBar from '@/next/components/common/SelectionBar.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import CaseBulkDeleteDialog from '@/next/components/smartbom/CaseBulkDeleteDialog.vue';
import QuickMailComposer from '@/next/components/smartbom/QuickMailComposer.vue';
import { smartbomQuoteStatusBadge, smartbomRfqBadge } from '@/next/components/smartbom/smartbom-badges';
import { useCaseBulkDelete } from '@/next/components/smartbom/cases/useCaseBulkDelete';

// 견적관리 워크큐 — 견적 담당의 화면. 진행현황(12단계 조감)과 달리 견적 흐름만 본다: 검토 대기 →
// RFQ 발송·회신 수집(reviewing 의 실황을 RFQ n/m 로) → 고객 회신(answered). RFQ 발송·비교·선정은
// Case 상세(RFQ 패널)가 전담 — 진입은 ?from=quotes 로(견적 관련 섹션만 펼침, §6.12).
//
// 모양 — 피그마 Samplepcb_Admin 에 BOM 견적관리 목록 틀은 없다(02-2 는 상세 「02-2-1」만). PCB 견적요청 목록처럼 진행현황
// 「02-1 BOM_진행현황」의 틀(제목+설명 한 줄 → 알약 탭 → 출처 고르기 · 선택 삭제 → 1632px 표, 행 66px)에 이 화면의 칸을 담는다.

type QuoteTab = BomQuoteStatusType | 'all';
const TAB_KEYS: readonly QuoteTab[] = ['requested', 'reviewing', 'answered', 'closed', 'all'];

const route = useRoute();
const router = useRouter();
const tab = ref<QuoteTab>(queryTab(route.query.tab, TAB_KEYS, 'requested'));
const page = ref(queryPage(route.query.page));
const statusFilter = computed<BomQuoteStatusType | null>(() => (tab.value === 'all' ? null : tab.value));
const list = useAdminBomQuotes(statusFilter, page);
const patch = usePatchAdminBomQuote();

const rows = computed(() => list.data.value?.data.items ?? []);
// 행마다 RFQ 실황 배지를 한 번만 계산해 둔다(템플릿에서 null 판정 뒤 그대로 쓰게).
const rowViews = computed(() => rows.value.map((q) => ({ q, rfq: smartbomRfqBadge(q) })));
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? null);

const tabs = computed<QueueTab<QuoteTab>[]>(() => [
  { key: 'requested', label: '검토 대기', count: counts.value?.requested ?? null, attention: true },
  { key: 'reviewing', label: 'RFQ 진행', count: counts.value?.reviewing ?? null },
  { key: 'answered', label: '회신 완료', count: counts.value?.answered ?? null },
  { key: 'closed', label: '마감', count: counts.value?.closed ?? null },
  { key: 'all', label: '전체', count: counts.value?.all ?? null },
]);

// 현재 쪽 Case 체크 + 일괄 영구 삭제(차단·경고·사유 판정은 서버가 정본).
const bulk = useCaseBulkDelete(computed(() => rows.value.map((row) => row.id)), page);

watch(tab, () => {
  page.value = 1;
});
watch([tab, page], () => {
  bulk.clear();
});
watch(
  [tab, page],
  () => {
    replaceListQuery(router, route.query, { tab: tab.value, page: page.value, q: '' });
  },
  { immediate: true },
);
// 출처를 바꾸면 좁힌 목록의 첫 쪽부터(고른 값은 OriginFilter 가 주소의 ?origin= 에 둔다).
const onOriginChange = (): void => {
  page.value = 1;
  bulk.clear();
};

// 프로젝트 칸 — [BOM]·[SMT] 표지 뒤의 제목. SMT 파트의 제목은 서버가 '[SMT] ' 를 붙여 저장하므로(lib/smartsmt-parts) 뗀다.
const bareTitle = (title: string): string => title.replace(/^\[SMT\]\s*/, '');
// 요청일 — 진행현황과 같이 날짜와 시각 사이를 두 칸 띄운다(2026-09-15  16:36).
const requestedLabel = (iso: string | null): string => (iso === null ? '-' : formatDateTime(iso).replace(' ', '  '));

function openCase(id: string): void {
  void router.push(smartbomCaseTo(id, 'quotes'));
}

const startError = ref('');
async function startReview(id: string): Promise<void> {
  startError.value = '';
  try {
    await patch.mutateAsync({ quoteId: id, body: { status: 'reviewing' } });
    openCase(id);
  } catch {
    startError.value = '검토 시작에 실패했습니다 — 목록을 새로고침해 주세요.';
  }
}

// 빠른 메일(§6.15) — 행 [메일] → 우하단 컴포즈 레이어(다른 행을 누르면 교체).
const mailTarget = ref<{ quoteId: string; caseNo: string; title: string; confirmedTotal: number | null } | null>(
  null,
);
function openMail(q: AdminBomQuoteSummaryType): void {
  mailTarget.value = {
    quoteId: q.id,
    caseNo: smartbomCaseNo(q.id, q.requestedAt, q.createdAt),
    title: q.title,
    confirmedTotal: q.confirmedTotal,
  };
}

// 표 — Table variant 'adm'(Pretendard). 열 폭은 진행현황 표(Case 225 · 고객명 163 …)에 맞추고 프로젝트 칸이 남는 폭을 갖는다.
</script>

<template>
  <div class="flex flex-col">
    <PageHeader
      title="견적관리"
      inline
      description="검토 대기 → RFQ 발송·회신 수집 → 고객 회신 순서의 견적 흐름입니다. RFQ 발송·비교·선정은 Case 상세의 RFQ 패널에서 합니다."
    />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <div class="mt-4 flex flex-wrap items-end justify-between gap-3">
      <OriginFilter variant="adm" direct-label="BOM" @change="onOriginChange" />
      <SelectionBar compact :count="bulk.selectedCount.value" @delete="bulk.openDialog" />
    </div>

    <Alert v-if="startError !== ''" variant="destructive" size="sm" class="mt-4">
      <AlertDescription>{{ startError }}</AlertDescription>
    </Alert>

    <TooltipProvider>
      <Table variant="adm" font="sans" class="mt-5 min-w-[1469px] table-fixed">
        <colgroup>
          <col class="w-[225px]">
          <col>
          <col class="w-[143px]">
          <col class="w-[123px]">
          <col class="w-[123px]">
          <col class="w-[143px]">
          <col class="w-[163px]">
          <col class="w-[183px]">
          <col class="w-[170px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>
              <span class="flex items-center gap-5">
                <RowCheckbox
                  :checked="bulk.headerChecked.value"
                  label="현재 페이지 Case 전체 선택"
                  :disabled="rows.length === 0"
                  variant="adm"
                  @change="bulk.toggleAll"
                />
                Case
              </span>
            </TableHead>
            <TableHead>프로젝트</TableHead>
            <TableHead>고객명</TableHead>
            <TableHead>품목(선정)</TableHead>
            <TableHead>RFQ</TableHead>
            <TableHead>예상 합계</TableHead>
            <TableHead>요청일</TableHead>
            <TableHead><span class="mr-1.75 block text-center">견적 상태</span></TableHead>
            <TableHead><span class="sr-only">작업</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="{ q, rfq } in rowViews"
            :key="q.id"
            class="h-[66px] cursor-pointer"
            :data-state="bulk.isSelected(q.id) ? 'selected' : undefined"
            @click="openCase(q.id)"
          >
            <TableCell>
              <span class="flex items-center gap-5">
                <RowCheckbox
                  :checked="bulk.isSelected(q.id)"
                  :label="`${smartbomCaseNo(q.id, q.requestedAt, q.createdAt)} 선택`"
                  variant="adm"
                  @change="bulk.toggleRow(q.id)"
                />
                <span class="truncate leading-4">{{ smartbomCaseNo(q.id, q.requestedAt, q.createdAt) }}</span>
              </span>
            </TableCell>
            <TableCell>
              <!-- [BOM] · [SMT] — 출처 표지. SMT 의뢰의 부품 파트(§13.8)는 그 의뢰로 가는 링크(돌아올 주소를 실어 보낸다). -->
              <span class="block truncate leading-5 font-medium" :title="q.title">
                <RouterLink
                  v-if="q.smt !== null && q.smt.quoteRowId !== null"
                  :to="smtQuoteTo(q.smt.quoteRowId, route.fullPath)"
                  :title="`SMT 의뢰 ${q.smt.title ?? q.smt.orderId} — 눌러서 의뢰 열기`"
                  class="text-adm-primary font-bold hover:underline"
                  data-testid="smt-tag"
                  @click.stop
                >[SMT]</RouterLink><span
                  v-else
                  class="text-adm-primary font-bold"
                  :data-testid="q.smt !== null ? 'smt-tag' : undefined"
                >{{ q.smt !== null ? '[SMT]' : '[BOM]' }}</span>
                {{ bareTitle(q.title) }}
              </span>
            </TableCell>
            <TableCell>
              <!-- SMT 의뢰의 파트는 내부 소유라 아이디 대신 의뢰한 고객을 보인다. -->
              <span class="block truncate leading-5">{{
                q.smt !== null ? (q.smt.ownerName ?? q.smt.ownerMbId ?? '-') : q.mbId
              }}</span>
            </TableCell>
            <TableCell>
              <span class="leading-4 tabular-nums whitespace-nowrap">
                {{ q.includedCount }}/{{ q.itemCount }} ({{ q.matchedCount }})
              </span>
            </TableCell>
            <TableCell>
              <StatusChip v-if="rfq !== null" :variant="rfq.variant">{{ rfq.label }}</StatusChip>
              <span v-else class="text-adm-ink-4 leading-4">-</span>
            </TableCell>
            <TableCell>
              <span class="leading-4 font-bold tabular-nums">{{ smartbomFmtWon(q.finalTotal) }}</span>
            </TableCell>
            <TableCell>
              <span class="text-adm-ink-2 leading-4 whitespace-pre tabular-nums">{{ requestedLabel(q.requestedAt) }}</span>
            </TableCell>
            <TableCell>
              <span class="mr-1.75 flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
                <StatusChip :variant="smartbomQuoteStatusBadge(q.status).variant">
                  {{ smartbomQuoteStatusBadge(q.status).label }}
                </StatusChip>
                <!-- 회신은 됐지만 확정가가 없어 고객 주문이 잠긴 건 — 견적 담당의 남은 일 -->
                <Tooltip v-if="q.status === 'answered' && q.confirmedTotal === null && q.orderState === 'none'">
                  <TooltipTrigger as-child>
                    <StatusChip variant="warning">확정가 미등록</StatusChip>
                  </TooltipTrigger>
                  <TooltipContent>확정 총액을 등록해야 고객이 주문할 수 있습니다</TooltipContent>
                </Tooltip>
              </span>
            </TableCell>
            <TableCell class="text-right">
              <span class="inline-flex items-center justify-end gap-2">
                <!-- 빠른 메일(§6.15) — 고객에게 바로 한 통 -->
                <Button
                  variant="adm-soft"
                  size="adm-xs"
                  class="w-12"
                  title="고객에게 빠른 메일 보내기"
                  @click.stop="openMail(q)"
                >
                  메일
                </Button>
                <Button
                  v-if="q.status === 'requested'"
                  variant="adm-primary"
                  size="adm-xs"
                  :disabled="patch.isPending.value"
                  @click.stop="void startReview(q.id)"
                >
                  검토 시작
                </Button>
                <Button v-else-if="q.status === 'reviewing'" variant="adm-primary" size="adm-xs" @click.stop="openCase(q.id)">
                  RFQ 관리
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img :src="rowChevronWhite" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                  </span>
                </Button>
                <Button v-else variant="adm-outline" size="adm-xs" @click.stop="openCase(q.id)">
                  견적 상세
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                  </span>
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="rows.length === 0"
            variant="adm"
            :colspan="9"
            :loading="list.isFetching.value"
            text="해당 상태의 견적이 없습니다."
          />
        </TableBody>
      </Table>
    </TooltipProvider>

    <ListPagination
      variant="numbers"
      class="mt-[26px]"
      :page="page"
      :page-size="20"
      :total="total"
      @update:page="page = $event"
    />

    <CaseBulkDeleteDialog
      v-if="bulk.dialogIds.value !== null"
      :quote-ids="bulk.dialogIds.value"
      @close="bulk.closeDialog"
      @deleted="bulk.finish"
    />

    <!-- 빠른 메일 컴포즈(§6.15) — 우하단 도킹, 행을 바꾸면 key 로 새로 연다 -->
    <QuickMailComposer
      v-if="mailTarget !== null"
      :key="mailTarget.quoteId"
      :quote-id="mailTarget.quoteId"
      :case-no="mailTarget.caseNo"
      :case-title="mailTarget.title"
      :confirmed-total="mailTarget.confirmedTotal"
      @close="mailTarget = null"
    />
  </div>
</template>
