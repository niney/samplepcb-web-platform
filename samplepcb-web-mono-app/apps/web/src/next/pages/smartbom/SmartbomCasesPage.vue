<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AdminBomQuoteSummaryType, BomQuoteStatusType } from '@sp/api-contract';
import rowChevron from '@/assets/admin/chevron-row.svg';
import { useAdminBomQuotes, usePatchAdminBomQuote } from '@/admin/useAdminBomQuotes';
import { smartbomCaseNo, smartbomStepOf } from '@/admin/smartbom';
import { formatDateTime, formatKrw } from '@/lib/format';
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
import { smartbomQuoteStatusBadge, smartbomStepBadge } from '@/next/components/smartbom/smartbom-badges';
import { useCaseBulkDelete } from '@/next/components/smartbom/cases/useCaseBulkDelete';

// 스마트 BOM 진행현황 — 모듈 홈. 견적 상태 탭(작업 큐) + 행마다 12단계 파생 단계 칩 + 행 끝 다음 액션.
// 행 클릭 = Case 상세. 데이터는 /api/admin/bom-quotes 재사용(docs/SMARTBOM_PARTNER_RFQ.md §3.3).
//
// 모양은 피그마 Samplepcb_Admin 「02-1 BOM_진행현황」(324:3213, 2026-12-10): 제목+설명 한 줄 → 견적 상태 알약 탭 →
// 출처 고르기(전체·BOM·SMT, 왼쪽) / 삭제(오른쪽) → 1632px 기준 열 폭의 표(행 66px) → 가운데 쪽 번호. PCB 진행현황과 같은 틀
// (요약 카드는 탭 건수와 겹쳐 뺐다). 프로젝트 칸 머리의 [BOM]·[SMT] 가 출처를 말하고, [SMT] 는 그 의뢰로 가는 링크다.
// 시안에 없는 기존 표지(선적 처리 필요 · 확정가 미등록 · 재주문 대기)는 견적 상태 칸에 같은 알약으로 남긴다.

type CaseTab = BomQuoteStatusType | 'all';
const TAB_KEYS: readonly CaseTab[] = ['all', 'requested', 'reviewing', 'answered', 'closed', 'canceled'];

const route = useRoute();
const router = useRouter();
const tab = ref<CaseTab>(queryTab(route.query.tab, TAB_KEYS, 'all'));
const page = ref(queryPage(route.query.page));
const statusFilter = computed<BomQuoteStatusType | null>(() => (tab.value === 'all' ? null : tab.value));
const list = useAdminBomQuotes(statusFilter, page);
const patch = usePatchAdminBomQuote();

const rows = computed(() => list.data.value?.data.items ?? []);
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? null);

const tabs = computed<QueueTab<CaseTab>[]>(() => [
  { key: 'all', label: '전체', count: counts.value?.all ?? null },
  { key: 'requested', label: '견적요청', count: counts.value?.requested ?? null, attention: true },
  { key: 'reviewing', label: '검토 중', count: counts.value?.reviewing ?? null },
  { key: 'answered', label: '회신 완료', count: counts.value?.answered ?? null },
  { key: 'closed', label: '마감', count: counts.value?.closed ?? null },
  { key: 'canceled', label: '취소', count: counts.value?.canceled ?? null },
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

// 행 단계 — 주문·결제·발주·선적·검수·배송·완료 파생을 상세와 같은 입력으로 계산한다.
const stepOf = (q: AdminBomQuoteSummaryType): number =>
  smartbomStepOf(q.status, {
    orderState: q.orderState,
    isPaid: q.orderIsPaid ?? undefined,
    poCount: q.poCount,
    poReceivedCount: q.poReceivedCount,
    hasShipment: q.hasShipment,
    odStatus: q.orderStatus ?? undefined,
  });
const stepBadge = (q: AdminBomQuoteSummaryType): ReturnType<typeof smartbomStepBadge> | null => {
  const step = stepOf(q);
  return q.status === 'canceled' || step === 0 ? null : smartbomStepBadge(step, q.orderState === 'canceled');
};

// 프로젝트 칸 — [BOM]·[SMT] 표지 뒤의 제목. SMT 파트의 제목은 서버가 '[SMT] ' 를 붙여 저장하므로(lib/smartsmt-parts) 떼어
// 표지와 겹치지 않게 한다.
const bareTitle = (title: string): string => title.replace(/^\[SMT\]\s*/, '');

// 요청일 — 시안은 날짜와 시각 사이를 두 칸 띄운다(2026-09-15  16:36).
const requestedLabel = (iso: string | null): string => (iso === null ? '-' : formatDateTime(iso).replace(' ', '  '));

function openCase(id: string): void {
  void router.push(smartbomCaseTo(id));
}

// 인라인 다음 액션 — requested 는 목록에서 바로 검토 시작, 이후엔 Case 진입.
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

// 표 — Table variant 'adm'(칸 사이 6px 를 각 칸 오른쪽에, 양끝 14px · 머리 36px 회색). 열 폭은 피그마 1632px 기준
// colgroup(다음 칸 시작까지), 프로젝트 칸이 남는 폭을 갖고, 그보다 좁은 화면에서는 표 안에서 가로로 스크롤한다
// (min-w = 나머지 칸 + 프로젝트 200px). 가운데 맞춤 두 칸(단계 · 견적 상태)은 시안 상자가 칸보다 13px 좁아
// 알약 묶음에 오른쪽 7px 를 더 띄운다(칸 여백 6 + 7 = 13) — 알약 가운데가 시안 자리에 선다.
</script>

<template>
  <div class="flex flex-col">
    <PageHeader
      title="진행현황"
      inline
      description="요청 이후 전 Case 를 조감합니다. 행을 열면 Case 상세 — 견적요청 건은 목록에서 바로 검토를 시작할 수 있습니다."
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
          <col class="w-[163px]">
          <col class="w-[133px]">
          <col class="w-[163px]">
          <col class="w-[113px]">
          <col class="w-[163px]">
          <col class="w-[163px]">
          <col class="w-[146px]">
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
            <TableHead>예상 합계</TableHead>
            <TableHead><span class="mr-1.75 block text-center">현재 단계</span></TableHead>
            <TableHead><span class="mr-1.75 block text-center">견적 상태</span></TableHead>
            <TableHead>요청일</TableHead>
            <TableHead><span class="sr-only">작업</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="q in rows"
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
              <span class="leading-4 font-bold tabular-nums">{{
                q.finalTotal === null ? '-' : formatKrw(q.finalTotal)
              }}</span>
            </TableCell>
            <TableCell>
              <span class="mr-1.75 flex justify-center">
                <StatusChip v-if="stepBadge(q) !== null" :variant="stepBadge(q)?.variant ?? 'secondary'">
                  {{ stepBadge(q)?.label }}
                </StatusChip>
                <span v-else class="leading-4">-</span>
              </span>
            </TableCell>
            <TableCell>
              <span class="mr-1.75 flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
                <StatusChip :variant="smartbomQuoteStatusBadge(q.status).variant">
                  {{ smartbomQuoteStatusBadge(q.status).label }}
                </StatusChip>
                <!-- 협력사가 선적 단계를 넘겨 관리자 처리 차례인 건(D22) — 메일을 놓쳐도 보이게 -->
                <Tooltip v-if="q.shipmentAdminPending">
                  <TooltipTrigger as-child>
                    <StatusChip variant="warning">선적 처리 필요</StatusChip>
                  </TooltipTrigger>
                  <TooltipContent>
                    협력사가 선적 단계를 진행했습니다 — Case 상세 [선적 관리]에서 다음 단계를 처리해 주세요
                  </TooltipContent>
                </Tooltip>
                <!-- 회신은 됐지만 확정가가 없어 고객 주문이 잠긴 건 -->
                <Tooltip v-if="q.status === 'answered' && q.confirmedTotal === null && q.orderState === 'none'">
                  <TooltipTrigger as-child>
                    <StatusChip variant="warning">확정가 미등록</StatusChip>
                  </TooltipTrigger>
                  <TooltipContent>확정 총액을 등록해야 고객이 주문할 수 있습니다</TooltipContent>
                </Tooltip>
                <Tooltip v-else-if="q.orderState === 'canceled'">
                  <TooltipTrigger as-child>
                    <StatusChip variant="danger">재주문 대기</StatusChip>
                  </TooltipTrigger>
                  <TooltipContent>이전 주문이 취소되어 고객이 확정 견적으로 다시 주문할 수 있습니다</TooltipContent>
                </Tooltip>
                <!-- 주문은 됐는데 발주서가 없는 건 — 결제 확인 후 발주가 다음 액션(D18) -->
                <Tooltip v-else-if="q.orderState === 'ordered' && q.poCount === 0">
                  <TooltipTrigger as-child>
                    <StatusChip variant="info">발주 전</StatusChip>
                  </TooltipTrigger>
                  <TooltipContent>결제 확인 후 Case 에서 발주서를 발행하세요</TooltipContent>
                </Tooltip>
              </span>
            </TableCell>
            <TableCell>
              <span class="text-adm-ink-2 leading-4 whitespace-pre tabular-nums">{{ requestedLabel(q.requestedAt) }}</span>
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
                <Button v-else variant="adm-outline" size="adm-xs" @click.stop="openCase(q.id)">
                  주문 상세
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                  </span>
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="rows.length === 0"
            :colspan="9"
            :loading="list.isFetching.value"
            text="해당 상태의 Case 가 없습니다."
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
