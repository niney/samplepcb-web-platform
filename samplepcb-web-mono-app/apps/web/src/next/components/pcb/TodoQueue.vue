<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AdminPcbCaseTabType } from '@sp/api-contract';
import { fmtKstDate as fmtDate } from '@sp/utils';
import { useAdminPcbCases, type AdminPcbCaseFilters } from '@/admin/useAdminPcbCases';
import { useRowSelection } from '@/admin/useRowSelection';
import { fmtPcbAmount } from '@/lib/pcb-money';
import { usePcbTrack } from '@/next/lib/pcb-track';
import type { PcbAdminSection } from '@/next/pcb-navigation';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import ListPagination from '@/next/components/common/ListPagination.vue';
import RowCheckbox from '@/next/components/common/RowCheckbox.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import rowChevron from '@/assets/admin/case/ic-chevron-more.svg';
import DeleteQuoteDialog from './DeleteQuoteDialog.vue';
import SelectionBar from '@/next/components/common/SelectionBar.vue';
import { pcbCategoryBadge } from './pcb-badges';

// PCB 대기 큐(= 그 역할이 아직 시작하지 않은 일) — 견적요청·발주 화면의 첫 탭이 공유한다.
// 조작은 언제나 Case 상세가 전담하므로 여기서는 큐와 진입만 제공한다. 대기 큐는 잘못 만든
// 견적이 모이는 자리라 배치 삭제도 둔다(규칙·툴바·대화상자는 진행현황과 같은 공용).
// 모양은 피그마 Samplepcb_Admin 목록(발주·EQ 「02-4」, 2026-12-06): 검색 상자·Search / 삭제 → 1632px 표 → 쪽 번호.
// 안내 문장은 화면 머리 설명이 맡는다(이 안에는 그리지 않는다).
const props = defineProps<{
  /** todo_rfq(요청 대기) | todo_po(발주 대기) */
  kind: Extract<AdminPcbCaseTabType, 'todo_rfq' | 'todo_po'>;
  /** Case 상세 진입 시 붙일 ?from= (활성 메뉴·복귀 링크). */
  from: PcbAdminSection;
  /** 행 우측 진입 버튼 문구(꺾쇠는 자동). */
  actionLabel: string;
  emptyText: string;
}>();

const route = useRoute();
const router = useRouter();
const track = usePcbTrack();
const filters = ref<AdminPcbCaseFilters>({ page: 1, pageSize: 20, tab: props.kind, q: '' });
const list = useAdminPcbCases(filters);

const rows = computed(() => list.data.value?.data.items ?? []);
const total = computed(() => list.data.value?.data.total ?? 0);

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

const searchText = ref('');
const applySearch = (): void => {
  filters.value = { ...filters.value, q: searchText.value, page: 1 };
  selection.clear();
};
const setPage = (page: number): void => {
  filters.value = { ...filters.value, page };
  selection.clear();
};

function openCase(specId: number): void {
  void router.push(track.caseTo(specId, props.from, route.fullPath));
}
</script>

<template>
  <div class="flex flex-col">
    <div class="mt-4 flex flex-wrap items-end justify-between gap-3">
      <SearchInput
        v-model="searchText"
        variant="boxed"
        placeholder="프로젝트, 고객명, 아이디, 주문번호"
        @search="applySearch"
      />
      <SelectionBar compact :count="selection.selectedIds.value.length" @delete="deleteIds = [...selection.selectedIds.value]" />
    </div>

    <Table variant="adm" class="mt-5 min-w-[1300px] table-fixed">
      <colgroup>
        <col class="w-[190px]">
        <col>
        <col class="w-[176px]">
        <col class="w-[156px]">
        <col class="w-[236px]">
        <col class="w-[146px]">
        <col class="w-[126px]">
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
          <TableHead>주문</TableHead>
          <TableHead>{{ track.priceLabel }}</TableHead>
          <TableHead>신청일</TableHead>
          <TableHead><span class="sr-only">열기</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow
          v-for="row in rows"
          :key="row.specId"
          class="h-[50px] cursor-pointer"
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
          <TableCell>
            <span class="inline-flex items-center gap-1.5">
              <StatusChip :variant="pcbCategoryBadge(row.category).variant">{{ pcbCategoryBadge(row.category).label }}</StatusChip>
              <span class="text-adm-ink text-sm leading-4 tabular-nums">{{ row.qty }}매</span>
            </span>
          </TableCell>
          <TableCell>
            <span v-if="row.odId === null" class="text-adm-ink-4 text-sm leading-4">주문 전</span>
            <span v-else class="inline-flex min-w-0 items-center gap-1.5">
              <span class="text-adm-ink-2 truncate text-sm leading-4 tabular-nums">{{ row.odId }}</span>
              <StatusChip variant="info">{{ row.odStatus }}</StatusChip>
            </span>
          </TableCell>
          <TableCell>
            <span class="text-adm-ink text-sm leading-4 font-bold tabular-nums">{{ fmtPcbAmount('KRW', track.priceOf(row.finalPrice)) }}</span>
          </TableCell>
          <TableCell>
            <span class="text-adm-ink-2 text-sm leading-4 tabular-nums">{{ fmtDate(row.createdAt) }}</span>
          </TableCell>
          <TableCell class="text-right">
            <Button variant="adm-outline" size="adm-xs" @click.stop="openCase(row.specId)">
              {{ actionLabel }}
              <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                <img :src="rowChevron" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
              </span>
            </Button>
          </TableCell>
        </TableRow>
        <TableEmptyRow v-if="rows.length === 0" variant="adm" :colspan="8" :loading="list.isFetching.value" :text="emptyText" />
      </TableBody>
    </Table>

    <ListPagination
      variant="numbers"
      class="mt-[26px]"
      :page="filters.page"
      :page-size="filters.pageSize"
      :total="total"
      @update:page="setPage"
    />

    <DeleteQuoteDialog v-if="deleteIds !== null" :ids="deleteIds" @close="deleteIds = null" @deleted="onDeleted" />
  </div>
</template>
