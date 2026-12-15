<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AdminPcbRfqCaseItemType, AdminPcbRfqTabType } from '@sp/api-contract';
import { pcbMarginPercent } from '@sp/api-contract';
import { fmtKstDate as fmtDate } from '@sp/utils';
import { useAdminPcbRfqCases, type AdminPcbRfqCaseFilters } from '@/admin/useAdminPcbRfqs';
import { useAdminPcbTodoCounts } from '@/admin/useAdminPcbCases';
import { useListOrigin } from '@/next/lib/admin-origin';
import { useRowSelection } from '@/admin/useRowSelection';
import { fmtPcbAmount, pcbKrwSuffix } from '@/lib/pcb-money';
import { usePcbTrack } from '@/next/lib/pcb-track';
import { queryPage, queryString, queryTab, replacePcbListQuery } from '@/next/pcb-navigation';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/next/components/ui/tooltip';
import ListPagination from '@/next/components/common/ListPagination.vue';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import RowCheckbox from '@/next/components/common/RowCheckbox.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import DeleteQuoteDialog from '@/next/components/pcb/DeleteQuoteDialog.vue';
import SelectionBar from '@/next/components/common/SelectionBar.vue';
import TodoQueue from '@/next/components/pcb/TodoQueue.vue';
import { pcbCategoryBadge, pcbQuoteBadge, pcbRfqReplyBadge } from '@/next/components/pcb/pcb-badges';
import rowChevron from '@/assets/admin/case/ic-chevron-more.svg';

// PCB 견적요청(RFQ) 워크큐 — docs/PCB_PARTNER_TRACK.md §5.4. 큐 흐름:
//   요청 대기(RFQ 미발송 — 스펙 축) → 회신 대기 → 선정 대기(내 차례) → 확정가 대기 → 견적 완료.
// 첫 탭이 스펙 축인 이유: RFQ 행이 없는 건은 RFQ 축 모수에 들어올 수 없다. 배정·비교·선정
// 조작은 Case 상세(RFQ 패널)가 전담하고, 여기서는 조감과 진입만.
//
// 모양 — 피그마 Samplepcb_Admin 의 PCB 목록 틀(발주·EQ 「02-4」 등, 2026-12-06). 이 화면 자체의 시안은 없어 같은 틀에
// 칸을 다시 짰다: 상태(고객 견적 + 협력사 회신)는 가운데 칩 칸, 확정가는 굵은 금액 칸, 선정 협력사는 이름 위·선정가 아래
// 두 줄, 마진은 따로 칸(음수면 빨강 — 판단에 쓰는 숫자라 행을 훑을 때 보여야 한다).

type RfqTabKey = AdminPcbRfqTabType | 'todo';

const route = useRoute();
const router = useRouter();
const track = usePcbTrack();
const TAB_KEYS: readonly RfqTabKey[] = ['todo', 'pending', 'quoted', 'awaiting_price', 'priced', 'all'];
const initialTab = queryTab(route.query.tab, TAB_KEYS, 'todo');
const tab = ref<RfqTabKey>(initialTab);
const filters = ref<AdminPcbRfqCaseFilters>({
  page: queryPage(route.query.page),
  pageSize: 20,
  tab: initialTab === 'todo' ? 'pending' : initialTab,
  q: queryString(route.query.q),
});
const list = useAdminPcbRfqCases(filters);
const isAdminUser = computed(() => true); // 이 화면 자체가 관리자 전용 라우트
// 요청 대기 탭의 목록(TodoQueue)과 같은 출처로 센다.
const { todoRfq } = useAdminPcbTodoCounts(isAdminUser, useListOrigin());

const rows = computed(() => list.data.value?.data.items ?? []);
const total = computed(() => list.data.value?.data.total ?? 0);
const counts = computed(() => list.data.value?.data.counts ?? null);

// 앞 넷은 "무엇을 기다리는가", 마지막만 종결 — 이름만 보고 다음 행동이 읽히게 한다.
// 선정(협력사 축)과 확정가(고객 축)는 따로 일어나 선정 뒤를 두 칸으로 가른다.
// 요청 대기·선정 대기·확정가 대기는 지금 관리자가 움직일 칸이라 건수를 강조한다.
const tabs = computed<QueueTab<RfqTabKey>[]>(() => [
  { key: 'todo', label: '요청 대기', count: todoRfq.value, attention: true },
  { key: 'pending', label: '회신 대기', count: counts.value?.pending ?? null },
  { key: 'quoted', label: '선정 대기', count: counts.value?.quoted ?? null, attention: true },
  { key: 'awaiting_price', label: `${track.priceLabel} 대기`, count: counts.value?.awaiting_price ?? null, attention: true },
  { key: 'priced', label: '견적 완료', count: counts.value?.priced ?? null },
  { key: 'all', label: '전체', count: counts.value?.all ?? null },
]);

// 머리 설명 — 요청 대기 탭은 다른 목록(스펙 축)이라 그 큐가 무엇인지를 말한다.
const description = computed(() =>
  track.mask
    ? tab.value === 'todo'
      ? '협력사 견적요청을 아직 보내지 않은 SMT 의뢰의 메탈마스크입니다 — 행을 열어 RFQ 패널에서 시작하세요.'
      : '협력사 견적요청부터 선정·공급가까지 — 공급가를 등록하면 SMT 견적의 메탈마스크 금액이 그 값으로 바뀝니다(등록 전이어도 SMT 견적은 보낼 수 있습니다).'
    : tab.value === 'todo'
    ? '협력사 견적요청을 아직 보내지 않은 건입니다 — 행을 열어 RFQ 패널에서 시작하세요. 레거시 이관 건은 이 큐에서 제외됩니다.'
    : '협력사 견적요청부터 선정·확정가까지 — 배정·비교·선정은 Case 상세의 RFQ 패널에서 합니다.',
);

// 배치 삭제 선택 — 행은 견적(Case) 단위라 진행현황과 같은 규칙·툴바·대화상자를 쓴다
// (차단·경고·사유 판정은 서버가 정본 — RFQ 만 나간 건은 "메일은 회수되지 않는다" 경고가 붙는다).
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
  if (key !== 'todo') filters.value = { ...filters.value, tab: key, page: 1 };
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
  [tab, filters],
  () => {
    replacePcbListQuery(router, route.query, { tab: tab.value, page: filters.value.page, q: filters.value.q });
  },
  { deep: true, immediate: true },
);

// 마진 — '고객 견적'(확정가)은 VAT 포함 판매가, 선정가는 원가라 눈으로 빼면 10%p 가까이 부풀어
// 보인다. 계약의 순수 함수가 VAT 를 걷어낸 뒤 나눈다(선정 모달과 같은 식). 확정가 전이거나
// KRW 환산이 없으면 계산하지 않는다.
const marginOf = (row: AdminPcbRfqCaseItemType): number | null =>
  row.finalPrice === null || row.selectedKrwAmount === null
    ? null
    : pcbMarginPercent(row.finalPrice, row.selectedKrwAmount);

// 최근 요청 경과일 — 회신이 덜 모인 건만 붙인다(협력사를 기다린 날수). 회신이 다 모인 건의 D+n 은 소음이다.
const waitingDays = (row: AdminPcbRfqCaseItemType): number | null =>
  row.rfqQuoted >= row.rfqTotal
    ? null
    : Math.max(0, Math.floor((Date.now() - new Date(row.latestRequestedAt).getTime()) / 86_400_000));

function openCase(specId: number): void {
  void router.push(track.caseTo(specId, 'rfqs', route.fullPath));
}
</script>

<template>
  <div class="flex flex-col">
    <PageHeader :title="`${track.noun} 견적요청`" :description="description" inline />

    <QueueTabs v-model="tab" :tabs="tabs" variant="pill" class="mt-[22px]" />

    <!-- 요청 대기 — RFQ 행이 아직 없는 스펙 축(RFQ 축에는 존재하지 않는 모수) -->
    <TodoQueue v-if="tab === 'todo'" kind="todo_rfq" from="rfqs" action-label="견적요청" empty-text="요청 대기 건이 없습니다." />

    <template v-else>
      <div class="mt-4 flex flex-wrap items-end justify-between gap-3">
        <SearchInput
          v-model="searchText"
          variant="boxed"
          placeholder="프로젝트, 고객명, 아이디 검색"
          @search="applySearch"
        />
        <SelectionBar compact :count="selection.selectedIds.value.length" @delete="deleteIds = [...selection.selectedIds.value]" />
      </div>

      <!-- 표 — 1632px 기준 열 폭. 프로젝트 칸이 남는 폭을 갖는다. -->
      <TooltipProvider>
        <Table variant="adm" class="mt-5 min-w-[1500px] table-fixed">
          <colgroup>
            <col class="w-[150px]">
            <col>
            <col class="w-[156px]">
            <col class="w-[146px]">
            <col class="w-[176px]">
            <col class="w-[136px]">
            <col class="w-[196px]">
            <col class="w-[86px]">
            <col class="w-[156px]">
            <col class="w-[110px]">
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
              <TableHead>분류/수량</TableHead>
              <TableHead class="text-center">상태</TableHead>
              <TableHead>{{ track.priceLabel }}</TableHead>
              <TableHead>선정 협력사</TableHead>
              <TableHead>마진</TableHead>
              <TableHead>최근 요청</TableHead>
              <TableHead><span class="sr-only">열기</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow
              v-for="row in rows"
              :key="row.specId"
              class="h-[50px] cursor-pointer"
              :data-state="selection.isSelected(row.specId) ? 'selected' : undefined"
              :data-rfq-row="row.specId"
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
                  <span class="text-adm-ink text-sm leading-5">Q{{ row.specId }}</span>
                </span>
              </TableCell>
              <TableCell>
                <span class="text-adm-ink font-noto block truncate text-sm leading-5 font-medium" :title="row.projectName">
                  {{ row.projectName }}
                </span>
              </TableCell>
              <TableCell>
                <CustomerCell :name="row.customerName" :mb-id="row.mbId" :smt="row.smt" stacked />
              </TableCell>
              <!-- 분류는 칩으로 — standard 와 advance 는 공정·단가가 다른 물건이라 행을 훑을 때 갈려야 한다 -->
              <TableCell>
                <span class="inline-flex items-center gap-1.5">
                  <StatusChip :variant="pcbCategoryBadge(row.category).variant">{{ pcbCategoryBadge(row.category).label }}</StatusChip>
                  <span class="text-adm-ink text-sm leading-4 tabular-nums">{{ row.qty }}매</span>
                </span>
              </TableCell>
              <!-- 상태 — 고객 견적(확정가 게이트) + 협력사 회신 진척 -->
              <TableCell class="text-center">
                <span class="inline-flex flex-wrap items-center justify-center gap-1 py-1">
                  <StatusChip :variant="pcbQuoteBadge(row.quoteStatus).variant">{{ pcbQuoteBadge(row.quoteStatus).label }}</StatusChip>
                  <StatusChip :variant="pcbRfqReplyBadge(row.rfqQuoted, row.rfqTotal).variant">
                    {{ pcbRfqReplyBadge(row.rfqQuoted, row.rfqTotal).label }}
                  </StatusChip>
                </span>
              </TableCell>
              <TableCell>
                <span v-if="row.finalPrice !== null" class="text-adm-ink text-sm leading-4 font-bold tabular-nums">
                  {{ fmtPcbAmount('KRW', track.priceOf(row.finalPrice)) }}
                </span>
                <span v-else class="text-adm-ink-4 text-sm leading-4">-</span>
              </TableCell>
              <!-- 선정가(우리 원가) — 확정가를 매기러 행을 열지 않아도 목록에서 판단이 서게 한다.
                   값은 선정 시점 박제라 오늘 환율로 흔들리지 않는다. -->
              <TableCell>
                <span v-if="row.selectedPartnerName !== null" class="font-noto flex min-w-0 flex-col gap-0.5">
                  <span class="text-adm-ink truncate text-sm leading-5" :title="row.selectedPartnerName">{{ row.selectedPartnerName }}</span>
                  <span v-if="row.selectedPrice !== null" class="text-adm-ink-4 truncate text-xs leading-4 tabular-nums">
                    {{ fmtPcbAmount(row.selectedCurrency ?? 'KRW', row.selectedPrice) }}
                    {{ pcbKrwSuffix(row.selectedCurrency ?? 'KRW', row.selectedKrwAmount) }}
                  </span>
                </span>
                <span v-else class="text-adm-ink-4 text-sm leading-4">-</span>
              </TableCell>
              <TableCell>
                <Tooltip v-if="marginOf(row) !== null">
                  <TooltipTrigger as-child>
                    <span
                      class="text-sm leading-4 font-bold tabular-nums"
                      :class="(marginOf(row) ?? 0) < 0 ? 'text-adm-danger' : 'text-adm-ink'"
                      data-rfq-margin
                    >
                      {{ marginOf(row) }}%
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>확정가에서 VAT 를 걷어낸 뒤 선정가와 비교한 값입니다 — 선정 모달의 마진%와 같은 식.</TooltipContent>
                </Tooltip>
                <span v-else class="text-adm-ink-4 text-sm leading-4">-</span>
              </TableCell>
              <TableCell>
                <span class="font-noto inline-flex items-center gap-1.5 text-sm leading-4 whitespace-nowrap tabular-nums">
                  <span class="text-adm-ink-2">{{ fmtDate(row.latestRequestedAt) }}</span>
                  <span
                    v-if="waitingDays(row) !== null"
                    class="text-adm-ink font-medium"
                    title="회신이 덜 모인 건 — 최근 요청 뒤 지난 날수"
                  >D+{{ waitingDays(row) }}</span>
                </span>
              </TableCell>
              <TableCell class="text-right">
                <Button variant="adm-outline" size="adm-xs" @click.stop="openCase(row.specId)">
                  견적 상세
                  <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                    <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
                  </span>
                </Button>
              </TableCell>
            </TableRow>
            <TableEmptyRow
              v-if="rows.length === 0"
              variant="adm"
              :colspan="10"
              :loading="list.isFetching.value"
              text="해당 상태의 견적요청이 없습니다."
            >
              해당 상태의 견적요청이 없습니다.<br>
              견적요청은 [요청 대기] 탭에서 시작합니다.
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

    <!-- 배치 영구 삭제 — 진행현황·견적 관리와 같은 대화상자(서버 판정이 정본) -->
    <DeleteQuoteDialog v-if="deleteIds !== null" :ids="deleteIds" @close="deleteIds = null" @deleted="onDeleted" />
  </div>
</template>
