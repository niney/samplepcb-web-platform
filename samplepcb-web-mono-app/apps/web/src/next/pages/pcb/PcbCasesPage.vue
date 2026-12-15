<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AdminPcbCaseItemType, AdminPcbCaseTabType } from '@sp/api-contract';
import rowChevron from '@/assets/admin/chevron-row.svg';
import { useAdminPcbCases, type AdminPcbCaseFilters } from '@/admin/useAdminPcbCases';
import { useRowSelection } from '@/admin/useRowSelection';
import { formatDateTime, formatKrw } from '@/lib/format';
import { usePcbTrack } from '@/next/lib/pcb-track';
import { queryPage, queryString, queryTab, replacePcbListQuery } from '@/next/pcb-navigation';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/next/components/ui/tooltip';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import OriginFilter from '@/next/components/common/OriginFilter.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import RowCheckbox from '@/next/components/common/RowCheckbox.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import DeleteQuoteDialog from '@/next/components/pcb/DeleteQuoteDialog.vue';
import SelectionBar from '@/next/components/common/SelectionBar.vue';
import { pcbHealthBadge, pcbRfqReplyBadge, pcbStepBadge } from '@/next/components/pcb/pcb-badges';

// PCB 진행현황 — 모듈 홈, 총괄의 화면. 견적요청부터 선적·배송까지를 순서대로 조감한다: 행마다
// 12단계 파생 단계(PCB_STEPS)를 칩으로 보이고, 탭은 큰 구간으로 나눈다. 단계는 저장 상태가 아니라
// 원장(RFQ·발주·선적·od)에서 서버가 계산한 표시값. 조작은 언제나 Case 상세 — 여기서는 조감과 진입만
// (역할별 대기 큐는 각 워크큐 첫 탭).
//
// 모양은 피그마 Samplepcb_Admin 「02-1 PCB_진행현황」(276:126473, 2026-12-06): 제목+설명 한 줄 → 구간 알약 탭 →
// 검색 상자·Search(왼쪽) / 삭제(오른쪽) → 1632px 기준 열 폭의 표(행 66px) → 가운데 쪽 번호.
// 칸 내용은 사용자 결정(12-06): 견적 칸 = 견적번호, 고객명 아래 = 아이디(지금 데이터 유지), '관리' = 이상 여부
// (정상 · 취소 · A/S 진행 — 옛 '주문' 칸 대신, 진행 정도는 '단계' 칸이 말한다).

// 탭 = 흐름 구간. 기본은 '발주·생산'(지금 굴러가는 건) — 완료 2만 건이 모수를 덮지 않게.
type CaseTab = Extract<AdminPcbCaseTabType, 'quoting' | 'unpaid' | 'production' | 'closed' | 'all'>;
const TAB_KEYS: readonly CaseTab[] = ['quoting', 'unpaid', 'production', 'closed', 'all'];

const route = useRoute();
const router = useRouter();
const track = usePcbTrack();
const tab = ref<CaseTab>(queryTab(route.query.tab, TAB_KEYS, 'production'));
const filters = ref<AdminPcbCaseFilters>({
  page: queryPage(route.query.page),
  pageSize: 20,
  tab: tab.value,
  q: queryString(route.query.q),
});
const list = useAdminPcbCases(filters);

const rows = computed(() => list.data.value?.data.items ?? []);
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? null);
const tabs = computed<QueueTab<CaseTab>[]>(() => [
  { key: 'quoting', label: '견적', count: counts.value?.quoting ?? null },
  { key: 'unpaid', label: '주문/결제', count: counts.value?.unpaid ?? null },
  { key: 'production', label: '발주/생산', count: counts.value?.production ?? null },
  { key: 'closed', label: '완료/취소', count: counts.value?.closed ?? null },
  { key: 'all', label: '전체', count: counts.value?.all ?? null },
]);

// 배치 삭제 선택 — 차단·경고·사유 판정은 서버가 정본이라 협력 발주·선적이 걸린 건은 여기서도
// 그냥 지워지지 않는다.
const pageIds = computed(() => rows.value.map((r) => r.specId));
const selection = useRowSelection(pageIds);
const headerChecked = computed<boolean | 'indeterminate'>(() =>
  selection.allSelected.value ? true : selection.someSelected.value ? 'indeterminate' : false,
);
const deleteIds = ref<number[] | null>(null);
const onDeleted = (): void => {
  deleteIds.value = null;
  selection.clear();
};

watch(tab, (key) => {
  filters.value = { ...filters.value, tab: key, page: 1 };
  selection.clear();
});
const searchText = ref(filters.value.q);
const applySearch = (): void => {
  filters.value = { ...filters.value, q: searchText.value, page: 1 };
  selection.clear();
};
const setPage = (page: number): void => {
  filters.value = { ...filters.value, page };
  selection.clear();
};
watch(
  filters,
  (value) => {
    replacePcbListQuery(router, route.query, value);
  },
  { deep: true, immediate: true },
);

// 협력사 칸 — RFQ 진척(선정 끝이면 '선정 완료') + 발주 표지. 둘 다 없으면 '-'.
const hasPartnerWork = (row: AdminPcbCaseItemType): boolean => row.rfqTotal > 0 || row.poCount > 0;
const poLabel = (count: number): string => (count > 1 ? `발주 ${String(count)}` : '발주');
// 신청일 — 시안은 날짜와 시각 사이를 두 칸 띄운다(2026-09-15  16:36).
const createdLabel = (iso: string): string => formatDateTime(iso).replace(' ', '  ');

// 표 — Table variant 'adm'(칸 사이 6px 를 각 칸 오른쪽에, 양끝 14px · 머리 36px 회색). 열 폭은 피그마 1632px 기준
// colgroup(칸 폭 + 6px), 프로젝트 칸이 남는 폭을 갖고, 그보다 좁은 화면에서는 표 안에서 가로로 스크롤한다
// (min-w = 나머지 칸 + 프로젝트 200px).

function openCase(specId: number): void {
  void router.push(track.caseTo(specId, 'cases', route.fullPath));
}
</script>

<template>
  <div class="flex flex-col">
    <PageHeader title="진행현황" inline>
      <template v-if="track.mask" #description>
        SMT 의뢰의 메탈마스크를 견적요청 → SMT 주문·결제 → 발주·생산 → 선적·입고 순서로 조감합니다. 주문·결제와 고객 배송은 SMT
        메뉴에서 합니다.
      </template>
      <template v-else #description>
        전 견적건을 견적요청 → 주문·결제 → 발주·생산 → 선적·배송 순서로 조감합니다. 각 역할이 시작해야 할 일은
        견적요청·발주·EQ·선적·배송 메뉴의 첫 탭에 있습니다.
      </template>
    </PageHeader>

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <div class="mt-4 flex flex-wrap items-end justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2.5">
        <SearchInput
          v-model="searchText"
          variant="boxed"
          placeholder="프로젝트, 고객명, 아이디, 주문번호"
          @search="applySearch"
        />
        <OriginFilter @change="setPage(1)" />
      </div>
      <SelectionBar compact :count="selection.selectedIds.value.length" @delete="deleteIds = [...selection.selectedIds.value]" />
    </div>

    <TooltipProvider>
      <Table variant="adm" class="mt-5 min-w-[1476px] table-fixed">
        <colgroup>
          <col class="w-[218px]">
          <col>
          <col class="w-[206px]">
          <col class="w-[86px]">
          <col class="w-[106px]">
          <col class="w-[156px]">
          <col class="w-[106px]">
          <col class="w-[156px]">
          <col class="w-[156px]">
          <col class="w-[86px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>
              <span class="flex items-center gap-5">
                <RowCheckbox
                  :checked="headerChecked"
                  label="현재 페이지 전체 선택"
                  :disabled="rows.length === 0"
                  variant="adm"
                  @change="selection.toggleAll"
                />
                견적
              </span>
            </TableHead>
            <TableHead>프로젝트</TableHead>
            <TableHead>고객명</TableHead>
            <TableHead>수량</TableHead>
            <TableHead class="text-center">단계</TableHead>
            <TableHead class="text-center">협력사</TableHead>
            <TableHead class="text-center">관리</TableHead>
            <TableHead>{{ track.mask ? track.priceLabel : '금액' }}</TableHead>
            <TableHead>신청일</TableHead>
            <TableHead><span class="sr-only">열기</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow
            v-for="row in rows"
            :key="row.specId"
            class="h-[66px] cursor-pointer"
            :data-state="selection.isSelected(row.specId) ? 'selected' : undefined"
            @click="openCase(row.specId)"
          >
            <TableCell>
              <span class="flex items-center gap-5">
                <RowCheckbox
                  :checked="selection.isSelected(row.specId)"
                  :label="`Q${String(row.specId)} 선택`"
                  variant="adm"
                  @change="selection.toggleOne(row.specId)"
                />
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="leading-4">Q{{ row.specId }}</span>
                  <StatusChip v-if="row.isLegacy" variant="secondary" title="레거시 이관 건">이관</StatusChip>
                </span>
              </span>
            </TableCell>
            <TableCell>
              <span class="block truncate leading-5" :title="row.projectName">{{ row.projectName }}</span>
            </TableCell>
            <TableCell>
              <CustomerCell :name="row.customerName" :mb-id="row.mbId" :smt="row.smt" stacked />
            </TableCell>
            <TableCell>
              <span class="leading-4 tabular-nums">{{ row.qty.toLocaleString('ko-KR') }}</span>
            </TableCell>
            <TableCell class="text-center">
              <StatusChip :variant="pcbStepBadge(row.step).variant">{{ pcbStepBadge(row.step, track.mask).label }}</StatusChip>
            </TableCell>
            <TableCell class="text-center">
              <span v-if="hasPartnerWork(row)" class="inline-flex items-center justify-center gap-2">
                <template v-if="row.rfqTotal > 0">
                  <StatusChip v-if="row.rfqSelected" variant="success">선정 완료</StatusChip>
                  <StatusChip v-else :variant="pcbRfqReplyBadge(row.rfqQuoted, row.rfqTotal).variant">
                    {{ pcbRfqReplyBadge(row.rfqQuoted, row.rfqTotal).label }}
                  </StatusChip>
                </template>
                <StatusChip v-if="row.poCount > 0" variant="secondary">{{ poLabel(row.poCount) }}</StatusChip>
              </span>
              <span v-else class="leading-4">-</span>
            </TableCell>
            <TableCell class="text-center">
              <!-- A/S 회차(정책 확정 08-10) — 진행 중이면 od 완료여도 '발주·생산' 구간에 선다
                   (판정 축 = 최상위 발주의 최신 회차). 종결 회차는 '정상'에 이력만 남긴다. -->
              <Tooltip v-if="row.asRound > 0 && row.asOpen">
                <TooltipTrigger as-child>
                  <StatusChip :variant="pcbHealthBadge(row).variant">{{ pcbHealthBadge(row).label }}</StatusChip>
                </TooltipTrigger>
                <TooltipContent>A/S 재생산 회차가 진행 중입니다 — 주문이 완료여도 진행 구간에 섭니다</TooltipContent>
              </Tooltip>
              <StatusChip
                v-else
                :variant="pcbHealthBadge(row).variant"
                :title="row.asRound > 0 ? `A/S ${String(row.asRound)}차 종결 이력이 있습니다` : undefined"
              >
                {{ pcbHealthBadge(row).label }}
              </StatusChip>
            </TableCell>
            <TableCell>
              <span class="leading-4 font-bold tabular-nums">{{
                row.finalPrice === null ? '-' : formatKrw(track.priceOf(row.finalPrice) ?? 0)
              }}</span>
            </TableCell>
            <TableCell>
              <span class="text-adm-ink-2 leading-4 whitespace-pre tabular-nums">{{ createdLabel(row.createdAt) }}</span>
            </TableCell>
            <TableCell class="text-right">
              <Button variant="adm-outline" size="adm-xs" @click.stop="openCase(row.specId)">
                주문상세
                <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                  <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                </span>
              </Button>
            </TableCell>
          </TableRow>
          <TableEmptyRow
            v-if="rows.length === 0"
            :colspan="10"
            :loading="list.isFetching.value"
            text="해당 구간의 견적건이 없습니다."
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

    <!-- 배치 영구 삭제 — 견적 관리와 같은 대화상자(차단·경고·사유 판정은 서버가 정본) -->
    <DeleteQuoteDialog v-if="deleteIds !== null" :ids="deleteIds" @close="deleteIds = null" @deleted="onDeleted" />
  </div>
</template>
