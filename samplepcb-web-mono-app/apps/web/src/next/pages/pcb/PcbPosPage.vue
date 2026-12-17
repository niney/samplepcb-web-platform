<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { isPcbDeliveryOverdue, type AdminPcbPoTabType, type AdminPcbPoWorkItemType } from '@sp/api-contract';
import { fmtKstDate as fmtDate, kstDateOnly, kstToday } from '@sp/utils';
import rowChevron from '@/assets/admin/case/ic-chevron-more.svg';
import { useAdminPcbPoWork, type AdminPcbPoWorkFilters } from '@/admin/useAdminPcbPos';
import { useAdminPcbTodoCounts } from '@/admin/useAdminPcbCases';
import { useListOrigin } from '@/next/lib/admin-origin';
import { fmtPcbAmount, pcbKrwSuffix } from '@/lib/pcb-money';
import { usePcbTrack } from '@/next/lib/pcb-track';
import { queryPage, queryString, queryTab, replacePcbListQuery } from '@/next/pcb-navigation';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/next/components/ui/tooltip';
import AdmDateFilter from '@/next/components/common/AdmDateFilter.vue';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import TodoQueue from '@/next/components/pcb/TodoQueue.vue';
import { usePollWhile } from '@/next/components/pcb/eq/usePollWhile';
import { pcbEqReviewBadge, pcbEqReworkBadge, pcbEqRowTitle, pcbPoStatusBadge } from '@/next/components/pcb/pos/pos-badges';

// PCB 발주·EQ 워크큐(P2) — 구매 담당의 화면. 큐 흐름:
//   발주 대기(결제 완료+미발주 — 스펙 축) → 협력사 진행 → EQ 승인 대기 → 생산 진행 → 생산완료.
// 첫 탭이 스펙 축인 이유: 발주서가 없는 건은 PO 축 모수에 들어올 수 없어 "발주해야 할 건"이
// 어느 화면에도 안 보였다. 행은 실작업 발주서 단위(MD 경유 상위는 서버가 제외), 조작은 전부 Case 상세.
//
// 모양은 피그마 Samplepcb_Admin 「02-4 PCB_PCB발주EQ」(276:120413, 2026-12-06) — 진행현황 목록과 같은 골격에, 검색 상자
// 왼쪽에 납기 날짜 상자(고르기 | 달력 날짜)를 둔다. 사용자 결정(12-06): 시안의 '송금 예정' 칸은 납기로 두고(납기 초과 표시),
// 행 끝 단추는 여는 화면 이름([발주 상세]), 발주 대기 탭은 지금처럼 체크·삭제·[발주하기]를 남긴다.

type PosTabKey = AdminPcbPoTabType | 'awaiting';

const route = useRoute();
const router = useRouter();
const track = usePcbTrack();
const TAB_KEYS: readonly PosTabKey[] = ['awaiting', 'waiting', 'eq_pending', 'producing', 'produced', 'all'];
const tab = ref<PosTabKey>(queryTab(route.query.tab, TAB_KEYS, 'awaiting'));
const filters = ref<AdminPcbPoWorkFilters>({
  page: queryPage(route.query.page),
  pageSize: 20,
  tab: tab.value === 'awaiting' ? 'eq_pending' : tab.value,
  q: queryString(route.query.q),
  deliveryFrom: queryString(route.query.deliveryFrom),
  deliveryTo: queryString(route.query.deliveryTo),
});
const list = useAdminPcbPoWork(filters);
const isAdminUser = computed(() => true); // 이 화면 자체가 관리자 전용 라우트
// 발주 대기 탭의 목록(TodoQueue)과 같은 출처로 센다 — SMT 메뉴의 탭 안에서는 SMT 건만.
const { todoPo } = useAdminPcbTodoCounts(isAdminUser, useListOrigin());

const rows = computed(() => list.data.value?.data.items ?? []);
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? null);

// 협력사 진행 = 관리자가 누를 것은 없지만 재촉해야 할 대상(반려 뒤 보완 대기 포함)이라 조감한다.
// 발주 대기·EQ 승인 대기는 지금 관리자가 움직일 칸이라 건수를 강조한다.
const tabs = computed<QueueTab<PosTabKey>[]>(() => [
  { key: 'awaiting', label: '발주 대기', count: todoPo.value, attention: true },
  { key: 'waiting', label: '협력사 진행', count: counts.value?.waiting ?? null },
  { key: 'eq_pending', label: `${track.confirmNoun} 승인 대기`, count: counts.value?.eq_pending ?? null, attention: true },
  { key: 'producing', label: '생산 진행', count: counts.value?.producing ?? null },
  { key: 'produced', label: '생산 완료', count: counts.value?.produced ?? null },
  { key: 'all', label: '전체', count: counts.value?.all ?? null },
]);

watch(tab, (key) => {
  if (key !== 'awaiting') filters.value = { ...filters.value, tab: key, page: 1 };
});

const searchText = ref(filters.value.q);
const applySearch = (): void => {
  filters.value = { ...filters.value, q: searchText.value, page: 1 };
};
const setPage = (page: number): void => {
  filters.value = { ...filters.value, page };
};
// 발주 대기 탭은 아직 발주서·확정 납기가 없으므로 날짜 상자 자체를 띄우지 않는다.
const applyDelivery = (from: string, to: string): void => {
  filters.value = { ...filters.value, deliveryFrom: from, deliveryTo: to, page: 1 };
};
const clearDelivery = (): void => {
  filters.value = { ...filters.value, deliveryFrom: '', deliveryTo: '', page: 1 };
};
watch(
  [tab, filters],
  () => {
    replacePcbListQuery(router, route.query, {
      tab: tab.value,
      page: filters.value.page,
      q: filters.value.q,
      extra: { deliveryFrom: filters.value.deliveryFrom, deliveryTo: filters.value.deliveryTo },
    });
  },
  { deep: true, immediate: true },
);

// 납기 경과 — 판정은 계약의 순수 함수(Case 상세와 같은 규칙). KST 날짜로 넘긴다:
// 납기는 KST 자정 앵커라 ISO 를 그냥 자르면 하루 앞당겨진다.
const isOverdueRow = (row: AdminPcbPoWorkItemType): boolean =>
  isPcbDeliveryOverdue(row.status, kstDateOnly(row.deliveryDate), kstToday());

/** 발주일로부터 며칠 지났나(시안의 'D+8') — 발주가 얼마나 묵었는지를 날짜 계산 없이 읽는다. */
const elapsedDays = (iso: string | null): number | null => {
  if (iso === null) return null;
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
};

// EQ 고객 확인 축(D16) — 'EQ 승인 대기' 행은 모두 eq_requested 라 "지금 승인하면 되는 건"과
// "고객 답을 기다리는 건"이 섞인다. 그 갈림을 배지가 말한다. 승인 대기가 아니어도 결정이 있으면
// 남긴다(승인의 근거 — Case 와 동형). 문항형 회차(D20)면 배지가 회차 칩이 된다 — "EQ 2차 · 회신 대기
// D+2" · "회신 도착 · 전달 필요"(전달해야 공장이 움직인다 — 관리자 차례라 주의색).
// D20 P2 — 회차가 아직 없으면 AI 분석 상태(분석 중·안 됨)가 그 자리에 선다. 분석 중인 줄이 있는 동안만 다시 읽는다.
// 메탈마스크는 고객 확인을 거치지 않는다(문의사항 · 좌표파일을 관리자가 확인) — '고객 미요청'이 설 자리가 없다.
const showEqReview = (row: AdminPcbPoWorkItemType): boolean =>
  row.track !== 'stencil' && (row.status === 'eq_requested' || row.eqReview !== null || row.eqAi !== null);
usePollWhile(
  () => rows.value.some((row) => row.eqAi?.status === 'running'),
  () => void list.refetch(),
  5_000,
);

// 머리 설명 — 발주 대기 탭은 무엇이 들어오는 줄인지, 나머지는 화면 전체의 역할을 말한다.
const description = computed(() =>
  track.mask
    ? tab.value === 'awaiting'
      ? 'SMT 주문의 결제가 끝났는데 발주서가 없는 메탈마스크입니다 — 행을 열어 발주 패널에서 발행하세요.'
      : '발주 대기부터 확인 승인·생산완료까지 — 발주서 발행·확인 승인은 진행 건 상세의 발주 패널에서 합니다.'
    : tab.value === 'awaiting'
    ? '결제가 끝났는데 발주서가 없는 건입니다 — 행을 열어 발주 패널에서 발행하세요. 레거시 이관 건은 이 큐에서 제외됩니다.'
    : '발주 대기부터 EQ 승인·생산완료까지 — 발주서 발행·EQ 승인은 진행 건 상세의 발주 패널에서 합니다.',
);

function openCase(specId: number): void {
  void router.push(track.caseTo(specId, 'pos', route.fullPath));
}
</script>

<template>
  <div class="flex flex-col">
    <PageHeader :title="`${track.noun} 발주·${track.confirmNoun}`" :description="description" inline />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <!-- 발주 대기 — 발주서가 아직 없는 스펙 축(PO 축에는 존재하지 않는 모수) -->
    <TodoQueue
      v-if="tab === 'awaiting'"
      kind="todo_po"
      from="pos"
      action-label="발주하기"
      empty-text="발주 대기 건이 없습니다."
    />

    <template v-else>
      <div class="mt-4 flex flex-wrap items-start gap-3.5">
        <AdmDateFilter
          :from="filters.deliveryFrom"
          :to="filters.deliveryTo"
          :labels="{ single: '납기일', range: '납기 기간' }"
          hint="발주서의 확정 납기 기준입니다(기간은 양끝 날짜 포함 · 납기 미정 제외)."
          @apply="applyDelivery"
          @clear="clearDelivery"
        />
        <SearchInput
          v-model="searchText"
          variant="boxed"
          input-class="sm:w-[201px]"
          placeholder="프로젝트, 협력사, 고객명 검색"
          @search="applySearch"
        />
      </div>

      <!-- 표 — 1632px 기준 열 폭(칸 폭 + 사이 56px 를 오른쪽에). 프로젝트 칸이 남는 폭을 갖는다. 상태 칸은 시안(80)보다
           넓힌다 — 내 차례 · 반려됨 · EQ 회차 칩이 함께 선다(넘치면 줄을 바꾼다). -->
      <TooltipProvider>
        <Table variant="adm" class="mt-5 min-w-[1500px] table-fixed">
          <colgroup>
            <col class="w-[150px]">
            <col>
            <col class="w-[156px]">
            <col class="w-[166px]">
            <col class="w-[206px]">
            <col class="w-[196px]">
            <col class="w-[206px]">
            <col class="w-[176px]">
            <col class="w-[90px]">
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead>발주</TableHead>
              <TableHead>프로젝트</TableHead>
              <TableHead>고객명</TableHead>
              <TableHead>협력사</TableHead>
              <TableHead>발주가</TableHead>
              <TableHead class="text-center">상태</TableHead>
              <TableHead>납기</TableHead>
              <TableHead>발주일</TableHead>
              <TableHead><span class="sr-only">열기</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow
              v-for="row in rows"
              :key="row.poId"
              class="h-[50px] cursor-pointer"
              :data-po-row="row.poId"
              @click="openCase(row.specId)"
            >
              <TableCell>
                <span class="inline-flex items-center gap-1.5">
                  <span class="text-adm-ink text-sm leading-5">PO-{{ row.poId }}</span>
                  <StatusChip v-if="row.reorderRound > 0" variant="danger">{{ row.reorderRound }}차</StatusChip>
                </span>
              </TableCell>
              <TableCell>
                <span class="font-noto flex min-w-0 flex-col gap-0.5" :title="row.projectName">
                  <span class="text-adm-ink truncate text-sm leading-5 font-medium">{{ row.projectName }}</span>
                  <span class="text-adm-ink-4 text-xs leading-4">Q{{ row.specId }}</span>
                </span>
              </TableCell>
              <TableCell>
                <CustomerCell :name="row.customerName" :mb-id="row.mbId" :smt="row.smt" stacked />
              </TableCell>
              <TableCell>
                <span class="font-noto flex min-w-0 flex-col items-start gap-0.5">
                  <span class="text-adm-ink max-w-full truncate text-sm leading-5" :title="row.partnerName">{{ row.partnerName }}</span>
                  <span v-if="row.parentPartnerName !== null" class="text-adm-primary max-w-full truncate text-xs leading-4">
                    MD {{ row.parentPartnerName }}
                  </span>
                  <!-- 포털 계정 없는 조직 — 이 줄은 협력사가 스스로 진행할 수 없어 큐에서 기다리면 영영 안 온다. -->
                  <Tooltip v-if="!row.partnerHasPortal">
                    <TooltipTrigger as-child>
                      <StatusChip variant="warning">대행 필요</StatusChip>
                    </TooltipTrigger>
                    <TooltipContent>포털 연결 계정이 없는 조직입니다 — 이 단계는 관리자 대행으로만 진행됩니다.</TooltipContent>
                  </Tooltip>
                </span>
              </TableCell>
              <TableCell>
                <span class="font-noto inline-flex items-center gap-1.5 leading-4 whitespace-nowrap">
                  <span class="text-adm-ink text-sm font-bold tabular-nums">{{ fmtPcbAmount(row.currency, row.priceOriginal) }}</span>
                  <span class="text-adm-ink-4 text-xs tabular-nums">{{ pcbKrwSuffix(row.currency, row.krwAmount).trim() }}</span>
                </span>
              </TableCell>
              <TableCell class="text-center">
                <span class="inline-flex flex-wrap items-center justify-center gap-1 py-1">
                  <StatusChip :variant="pcbPoStatusBadge(row.track, row.status).variant">
                    {{ pcbPoStatusBadge(row.track, row.status).label }}
                  </StatusChip>
                  <StatusChip v-if="row.adminTurn" variant="warning">내 차례</StatusChip>
                  <!-- 추가 EQ 요청(D20 후속) — 승인 뒤 협력사가 EQ 를 다시 열어 발주접수로 돌아와 있다(주의색 — 반려의
                       문제색과 가른다). 사유는 Case 상세에. 서버가 '돌아온 이유가 추가 EQ 요청일 때'만 시각을 준다. -->
                  <Tooltip v-if="row.status === 'issued' && row.reopenedAt !== null">
                    <TooltipTrigger as-child>
                      <StatusChip :variant="pcbEqReworkBadge(row.track, 'reopen').variant" data-eq-rework-badge>
                        {{ pcbEqReworkBadge(row.track, 'reopen').label }} {{ fmtDate(row.reopenedAt) }}
                      </StatusChip>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{ fmtDate(row.reopenedAt) }} 추가 EQ 요청 — 승인 뒤 다시 열렸습니다. 협력사가 EQ 를 다시 올릴 차례(사유는 진행 건 상세).
                    </TooltipContent>
                  </Tooltip>
                  <!-- 반려 뒤 보완 대기 — 같은 '발주접수'라도 "아직 안 온 건"과 "돌려보낸 건"은 할 말이 다르다. -->
                  <Tooltip v-else-if="row.status === 'issued' && row.rejectedAt !== null">
                    <TooltipTrigger as-child>
                      <StatusChip variant="danger">반려됨 {{ fmtDate(row.rejectedAt) }}</StatusChip>
                    </TooltipTrigger>
                    <TooltipContent>
                      {{ fmtDate(row.rejectedAt) }} 반려 — 협력사가 보완 중입니다. 사유·회신 첨부는 진행 건 상세에서 볼 수 있습니다.
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip v-if="showEqReview(row)">
                    <TooltipTrigger as-child>
                      <StatusChip :variant="pcbEqReviewBadge(row.eqReview, row.eqAi).variant">
                        {{ pcbEqReviewBadge(row.eqReview, row.eqAi).label }}
                      </StatusChip>
                    </TooltipTrigger>
                    <TooltipContent>{{ pcbEqRowTitle(row.eqReview, row.eqAi) }}</TooltipContent>
                  </Tooltip>
                </span>
              </TableCell>
              <!-- 납기가 지났으면 그렇게 말한다(여정 14호) — 날짜만 찍으면 오늘과 하나하나 비교해야 한다. -->
              <TableCell>
                <span
                  v-if="isOverdueRow(row)"
                  class="text-adm-danger font-noto inline-flex items-center gap-1.5 text-sm leading-4 whitespace-nowrap"
                  title="납기일이 지났는데 아직 생산완료가 아닙니다."
                  data-po-overdue
                >
                  <span class="tabular-nums">{{ fmtDate(row.deliveryDate) }}</span>
                  <span class="font-bold">납기 초과</span>
                </span>
                <span v-else class="text-adm-ink-2 text-sm leading-4 tabular-nums">{{ fmtDate(row.deliveryDate) }}</span>
              </TableCell>
              <TableCell>
                <span class="font-noto inline-flex items-center gap-1.5 text-sm leading-4 whitespace-nowrap tabular-nums">
                  <span class="text-adm-ink-2">{{ fmtDate(row.issuedAt) }}</span>
                  <span v-if="elapsedDays(row.issuedAt) !== null" class="text-adm-ink font-medium">D+{{ elapsedDays(row.issuedAt) }}</span>
                </span>
              </TableCell>
              <TableCell class="text-right">
                <Button variant="adm-outline" size="adm-xs" @click.stop="openCase(row.specId)">
                  발주 상세
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                  </span>
                </Button>
              </TableCell>
            </TableRow>
            <TableEmptyRow
              v-if="rows.length === 0"
              variant="adm"
              :colspan="9"
              :loading="list.isFetching.value"
              text="해당 상태의 발주서가 없습니다."
            >
              해당 상태의 발주서가 없습니다.<br>
              발주서 발행은 [발주 대기] 탭에서 시작합니다.
            </TableEmptyRow>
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
    </template>
  </div>
</template>
