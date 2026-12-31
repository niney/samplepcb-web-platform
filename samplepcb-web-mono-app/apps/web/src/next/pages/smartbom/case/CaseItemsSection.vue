<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronLeftIcon, ChevronRightIcon } from '@lucide/vue';
import icPlus from '@/assets/admin/case/ic-plus.svg';
import icSearch from '@/assets/admin/case/ic-search.svg';
import { smartbomFmtWon } from '@/admin/smartbom';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import RowCheckbox from '@/next/components/common/RowCheckbox.vue';
import SearchInput from '@/next/components/common/SearchInput.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import { Button } from '@/next/components/ui/button';
import { Checkbox } from '@/next/components/ui/checkbox';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import type { ItemRfqBadgeTone } from '@/next/components/smartbom/smartbom-badges';
import { smtBomMakerText, smtMissingQuotedPartNotice, smtMissingQuotedPartTexts, smtUncheckedPickNotice } from '@/next/components/smt/smt-parts';
import {
  ADMIN_ITEM_FILTER_OPTIONS,
  isManualQuoteItem,
  itemLabel,
  itemLocation,
  itemReviewBadge,
  RFQ_ROW_PICKER_ID,
  rfqEngineComponentType,
  type AdminItemFilter,
  type AdminItemView,
} from './case-items';
import { useSmartbomCaseContext } from './useSmartbomCase';

// 관리자 품목 확인 — 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」(2026-12-10). 제목 줄(+확인 요약 알약) →
// 확인 대기열 알약(전체·확인 필요·…) → 검색 · 확인 대상 우선 · RFQ 빠른 고르기(눌린 것 = 지금 선택과 같은 묶음) · [부품 추가] →
// 다음 RFQ 발송 행 선택 줄(시안에 없지만 발송 대화상자 [품목 표에서 고르기]가 데려오는 자리라 남긴다) → 표(검은 윗선 머리).
// 동작·상태는 ItemsSection.vue(SMT 견적의 부품 표가 쓰는 옛 모양)와 같은 useSmartbomCase 의 것이다.
//   · 시안의 동작 열 머리 '신청일'은 잘못 붙은 말이라 비운다(PCB 목록과 같은 처리).
//   · 시안 열 너비 = 머리 글자 시작점 사이 간격(첫 칸은 왼쪽 여백 14 포함, 마지막 칸은 나머지).
defineProps<{ collapsed?: boolean }>();
const emit = defineEmits<{ expand: [] }>();

const {
  detail,
  scopeItems,
  rfqItemSelection,
  rfqSelectable,
  allRfqRowsSelected,
  rfqQuickSelectionGroups,
  selectRfqRowsExcluding,
  toggleRfqRow,
  toggleAllRfqRows,
  useFullRfqScope,
  rfqRowPickerFlash,
  selectUnofferedRfqRows,
  itemPartnerHolders,
  partnerStockItemIds,
  selectPartnerStockRows,
  partnerHolderTitle,
  rfqBadgesFor,
  itemRfqBadgeTitle,
  openRfqReply,
  partMutationUnavailableReason,
  partChangeButtonTitle,
  openPartSelection,
  partAddUnavailableReason,
  openPartAdd,
  partRemove,
  partRemoveError,
  requestPartRemove,
  itemReview,
  adminItemFilter,
  adminItemSearch,
  attentionFirst,
  itemReviewError,
  reviewingItemIds,
  adminItemFilterCounts,
  adminReviewPendingCount,
  visibleAdminItemViews,
  visiblePendingReviewIds,
  missingQuotedPartCount,
  uncheckedPickCount,
  canUpdateItemReview,
  adminReviewSummaryLabel,
  adminReviewSummaryVariant,
  adminAttentionTitle,
  adminAttentionReasonSummary,
  itemReviewActionLabel,
  updateItemReviews,
  completeItemReviews,
} = useSmartbomCaseContext();

// 확인 대기열 알약 — '확인 필요'만 내 차례(건수가 있으면 노랑 알약).
const filterTabs = computed<QueueTab<AdminItemFilter>[]>(() =>
  ADMIN_ITEM_FILTER_OPTIONS.map((option) => ({
    key: option.key,
    label: option.label,
    count: adminItemFilterCounts.value[option.key],
    attention: option.key === 'attention',
  })),
);

// RFQ 빠른 고르기 — 지금 선택이 그 묶음과 같으면 눌린 모양(시안의 파란 테두리 칩).
const selectionIs = (ids: readonly string[]): boolean =>
  ids.length > 0 && ids.length === rfqItemSelection.value.size && ids.every((id) => rfqItemSelection.value.has(id));

// 품목 관점 RFQ 칩의 상태 점 — 칩 자체는 버튼(누르면 그 협력사 회신을 연다), 상태는 점 색이 말한다.
const RFQ_DOT: Record<ItemRfqBadgeTone, string> = {
  waiting: 'bg-adm-chip-info',
  replied: 'bg-adm-chip-success',
  missing: 'bg-adm-chip-warning',
  closed: 'bg-adm-ink-4',
};

const reviewActionTitle = (view: AdminItemView): string =>
  view.item.adminReview.completed
    ? '품목을 다시 확인 대상으로 돌립니다'
    : view.attention.reasons.includes('unmatched')
      ? '부품·가격을 생성하지 않고 미매칭 상태를 예외로 확인합니다'
      : adminAttentionTitle(view);

function toggleReview(view: AdminItemView): void {
  if (view.item.adminReview.completed) void updateItemReviews([view.item.id], false);
  else void completeItemReviews([view.item.id]);
}

// 좁은 화면 — 표가 가로로 스크롤한다. 이동 버튼은 표 컨테이너를 움직인다.
const tableWrap = ref<HTMLElement | null>(null);
function moveTable(direction: -1 | 1): void {
  tableWrap.value?.querySelector<HTMLElement>('[data-slot="table-container"]')?.scrollBy({
    left: direction * 320,
    behavior: 'smooth',
  });
}
</script>

<template>
  <AdmSection
    v-if="detail !== null"
    title="관리자 품목 확인"
    :ruled="false"
    :collapsed="collapsed"
    data-testid="bom-items-section"
    @expand="emit('expand')"
  >
    <template #title>
      관리자 품목 확인
      <StatusChip
        :variant="adminReviewSummaryVariant"
        class="ml-2 align-middle"
        :title="!canUpdateItemReview && adminReviewPendingCount > 0
          ? '검토 이력 기능 도입 전에 회신된 견적입니다. 기존 회신 상태는 변경하지 않습니다.'
          : undefined"
      >
        {{ adminReviewSummaryLabel }}
      </StatusChip>
    </template>
    <template #actions>
      <Button
        v-if="canUpdateItemReview && visiblePendingReviewIds.length > 0"
        variant="adm-primary"
        size="adm-xs"
        :disabled="itemReview.isPending.value"
        title="현재 검색·필터에 표시된 확인 대상만 완료 처리합니다"
        @click="void completeItemReviews(visiblePendingReviewIds)"
      >
        표시된 {{ visiblePendingReviewIds.length }}건 확인 완료
      </Button>
    </template>
    <template #notice>
      <NoticeBand v-if="missingQuotedPartCount > 0" tone="warning" data-testid="bom-quoted-part-missing">
        {{ smtMissingQuotedPartNotice(missingQuotedPartCount) }}
      </NoticeBand>
      <NoticeBand v-if="uncheckedPickCount > 0" tone="warning" data-testid="bom-unchecked-pick">
        {{ smtUncheckedPickNotice(uncheckedPickCount) }}
      </NoticeBand>
      <NoticeBand v-if="itemReviewError !== ''" tone="destructive" class="font-medium">{{ itemReviewError }}</NoticeBand>
      <NoticeBand v-if="partRemoveError !== ''" tone="destructive" class="font-medium">{{ partRemoveError }}</NoticeBand>
    </template>

    <div class="flex flex-col gap-4">
      <!-- 확인 대기열 -->
      <QueueTabs v-model="adminItemFilter" :tabs="filterTabs" variant="pill" />

      <!-- 검색 · 확인 대상 우선 · RFQ 빠른 고르기 · 부품 추가 -->
      <div class="flex flex-wrap items-end justify-between gap-3.5">
        <div class="flex flex-wrap items-center gap-3.5">
          <SearchInput v-model="adminItemSearch" variant="boxed" placeholder="MPN·제조사·Excel 행 검색" input-class="sm:w-[200px]" />
          <label class="text-adm-ink text-adm-sm flex cursor-pointer items-center gap-1.5 py-0.5 font-sans leading-6 font-medium">
            <Checkbox variant="adm" :model-value="attentionFirst" @update:model-value="attentionFirst = $event === true" />
            확인 대상 우선
          </label>
          <!-- 유형 빠른 선택 = '제외' 방식. 숫자는 누르면 선택되는 행 수. 뺄 행이 없거나 남는 행이 없으면 끈다 —
               전부 고르면 전체 발송과 같고, 빈 선택은 전체 발송으로 뒤집힌다. -->
          <div class="flex flex-wrap items-center gap-2.5">
            <Button
              variant="adm-chip"
              size="adm-chip"
              :aria-pressed="selectionIs(rfqQuickSelectionGroups.withoutResistorIds)"
              :disabled="rfqQuickSelectionGroups.resistorIds.length === 0 || rfqQuickSelectionGroups.withoutResistorIds.length === 0"
              :title="`sp-engine이 저항으로 분류한 ${rfqQuickSelectionGroups.resistorIds.length}행을 뺀 나머지를 선택합니다`"
              @click="selectRfqRowsExcluding('resistor')"
            >
              <span>저항 제외<span class="font-normal">·</span>{{ rfqQuickSelectionGroups.withoutResistorIds.length }}</span>
            </Button>
            <Button
              variant="adm-chip"
              size="adm-chip"
              :aria-pressed="selectionIs(rfqQuickSelectionGroups.withoutCapacitorIds)"
              :disabled="rfqQuickSelectionGroups.capacitorIds.length === 0 || rfqQuickSelectionGroups.withoutCapacitorIds.length === 0"
              :title="`sp-engine이 캐패시터로 분류한 ${rfqQuickSelectionGroups.capacitorIds.length}행을 뺀 나머지를 선택합니다`"
              @click="selectRfqRowsExcluding('capacitor')"
            >
              <span>캐패시터 제외<span class="font-normal">·</span>{{ rfqQuickSelectionGroups.withoutCapacitorIds.length }}</span>
            </Button>
            <Button
              variant="adm-chip"
              size="adm-chip"
              :aria-pressed="selectionIs(rfqQuickSelectionGroups.withoutPassiveIds)"
              :disabled="rfqQuickSelectionGroups.passiveIds.length === 0 || rfqQuickSelectionGroups.withoutPassiveIds.length === 0"
              :title="`sp-engine이 저항·캐패시터로 분류한 ${rfqQuickSelectionGroups.passiveIds.length}행을 뺀 나머지를 선택합니다`"
              @click="selectRfqRowsExcluding('passive')"
            >
              <span>저항+캐패시터 제외<span class="font-normal">·</span>{{ rfqQuickSelectionGroups.withoutPassiveIds.length }}</span>
            </Button>
            <Button
              variant="adm-chip"
              size="adm-chip"
              :aria-pressed="selectionIs(rfqQuickSelectionGroups.unofferedIds)"
              :disabled="rfqQuickSelectionGroups.unofferedIds.length === 0"
              title="선정 구매 조건이 없는 행만 선택합니다"
              @click="selectUnofferedRfqRows"
            >
              <span>구매 조건 없음<span class="font-normal">·</span>{{ rfqQuickSelectionGroups.unofferedIds.length }}</span>
            </Button>
            <Button
              variant="adm-chip"
              size="adm-chip"
              :aria-pressed="selectionIs(partnerStockItemIds)"
              :disabled="partnerStockItemIds.length === 0"
              title="협력사가 보유하고 있다고 알린 행만 선택합니다 (docs/PARTNER_PARTS.md)"
              @click="selectPartnerStockRows"
            >
              <span>협력사 보유<span class="font-normal">·</span>{{ partnerStockItemIds.length }}</span>
            </Button>
            <span
              v-if="rfqQuickSelectionGroups.unclassifiedCount > 0"
              class="text-adm-ink-3 font-sans text-xs leading-6"
              title="엔진 부품 유형이 없는 행(IC 등, 과거 견적·수동 행)은 저항·캐패시터로 보지 않아 '제외' 선택에 남습니다"
            >
              분류 미확인 {{ rfqQuickSelectionGroups.unclassifiedCount }}행 포함
            </span>
          </div>
        </div>
        <Button
          variant="adm-outline"
          size="adm-xs"
          :title="partAddUnavailableReason ?? '카탈로그에서 부품을 검색해 견적에 수동 행으로 추가합니다'"
          @click="openPartAdd"
        >
          <img :src="icPlus" alt="" width="14" height="14">
          부품 추가
        </Button>
      </div>

      <!-- 다음 RFQ 발송 행 선택(§6.13) — 체크는 이 표에서, 발송 대화상자는 확인만. 선택이 없으면 전체 발송.
           발송 대화상자 [품목 표에서 고르기]가 이 줄로 데려와 잠깐 테두리를 칠한다. -->
      <div
        :id="RFQ_ROW_PICKER_ID"
        tabindex="-1"
        class="text-adm-ink-3 flex min-h-6 flex-wrap items-center gap-2 rounded-sm font-sans text-xs outline-none transition-shadow"
        :class="rfqRowPickerFlash ? 'ring-adm-primary ring-2 ring-offset-2' : ''"
      >
        <span>다음 RFQ 발송 행 선택 — 선택 없으면 전체 {{ scopeItems.length }}행 발송</span>
        <StatusChip v-if="rfqItemSelection.size > 0" variant="info">{{ rfqItemSelection.size }}행 선택됨</StatusChip>
        <Button
          v-if="rfqItemSelection.size > 0"
          variant="adm-outline"
          size="adm-xs"
          title="체크 선택을 지우고 전체 발송 상태로 돌아갑니다"
          @click="useFullRfqScope"
        >
          선택 해제(전체 발송)
        </Button>
      </div>

      <NoticeBand tone="info" class="flex items-center gap-2 text-xs min-[1880px]:hidden">
        <span class="min-w-0 flex-1">좌우로 이동해 협력사 RFQ, 주문수량, 합계와 작업 버튼을 확인할 수 있습니다.</span>
        <Button variant="outline" size="icon-xs" aria-label="품목표 왼쪽으로 이동" @click="moveTable(-1)">
          <ChevronLeftIcon />
        </Button>
        <Button variant="outline" size="icon-xs" aria-label="품목표 오른쪽으로 이동" @click="moveTable(1)">
          <ChevronRightIcon />
        </Button>
      </NoticeBand>

      <div ref="tableWrap">
        <Table variant="adm" font="sans" class="min-w-[1632px] table-fixed">
          <colgroup>
            <col class="w-[335px]">
            <col class="w-[133px]">
            <col class="w-[233px]">
            <col class="w-[233px]">
            <col class="w-[183px]">
            <col class="w-[133px]">
            <col class="w-[183px]">
            <col>
          </colgroup>
          <TableHeader ruled>
            <TableRow>
              <TableHead>
                <span class="flex items-center gap-5" title="다음 협력사 RFQ에 포함할 품목 선택">
                  <RowCheckbox
                    variant="adm"
                    :checked="allRfqRowsSelected ? true : rfqItemSelection.size > 0 ? 'indeterminate' : false"
                    label="다음 RFQ 발송 행 전체 선택/해제"
                    @change="toggleAllRfqRows"
                  />
                  검토 상태
                </span>
              </TableHead>
              <TableHead>Excel 위치</TableHead>
              <TableHead>부품</TableHead>
              <TableHead>선정 구매 조건</TableHead>
              <TableHead>협력사 RFQ</TableHead>
              <TableHead>주문수량</TableHead>
              <TableHead>예상 합계</TableHead>
              <TableHead><span class="sr-only">동작</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="view in visibleAdminItemViews" :key="view.item.id" class="h-16.5" :data-testid="`bom-item-${view.item.id}`">
              <TableCell class="whitespace-normal">
                <span class="flex items-center gap-5 py-2">
                  <span class="flex size-4.5 shrink-0 items-center">
                    <RowCheckbox
                      v-if="rfqSelectable(view.item)"
                      variant="adm"
                      :checked="rfqItemSelection.has(view.item.id)"
                      :label="`${itemLabel(view.item)} RFQ 포함`"
                      @change="toggleRfqRow(view.item.id)"
                    />
                  </span>
                  <span class="flex w-62.5 min-w-0 items-center gap-2">
                    <StatusChip :variant="itemReviewBadge(view).variant" :title="adminAttentionTitle(view)">{{ itemReviewBadge(view).label }}</StatusChip>
                    <span
                      v-if="view.attention.reasons.length > 0"
                      class="text-adm-ink min-w-0 text-sm leading-4"
                      :title="adminAttentionTitle(view)"
                    >
                      {{ adminAttentionReasonSummary(view) }}
                    </span>
                  </span>
                </span>
              </TableCell>
              <TableCell class="truncate text-sm leading-5">{{ itemLocation(view.item) }}</TableCell>
              <TableCell class="whitespace-normal">
                <p class="flex flex-wrap items-center gap-1">
                  <span class="text-adm-ink text-sm leading-5 font-medium break-all">{{ itemLabel(view.item) }}</span>
                  <StatusChip v-if="rfqEngineComponentType(view.item) === 'resistor'" variant="secondary" outline title="sp-engine 분류">저항</StatusChip>
                  <StatusChip v-else-if="rfqEngineComponentType(view.item) === 'capacitor'" variant="secondary" outline title="sp-engine 분류">캐패시터</StatusChip>
                </p>
                <p class="text-adm-ink-4 text-xs leading-4">{{ view.item.manufacturerName }}</p>
                <!-- 견적서의 부품을 찾지 못한 줄(docs/SMARTSMT_INTEGRATION.md §34.2) — 고객이 본 부품과 지금 부품. -->
                <p
                  v-if="smtMissingQuotedPartTexts(view.item) !== null"
                  class="text-xs leading-4 break-words"
                  :class="view.pending ? 'text-adm-chip-warning font-medium' : 'text-adm-ink-4'"
                  data-testid="bom-item-quoted-part"
                >
                  <span class="block">견적서: {{ smtMissingQuotedPartTexts(view.item)?.quoted }}</span>
                  <span class="block">지금: {{ smtMissingQuotedPartTexts(view.item)?.mine }}</span>
                </p>
                <!-- 고객이 고른 부품의 제조사가 BOM 과 다른 줄(§35). -->
                <p
                  v-if="smtBomMakerText(view.item) !== null"
                  class="text-xs leading-4 break-words"
                  :class="view.pending ? 'text-adm-chip-warning font-medium' : 'text-adm-ink-4'"
                  data-testid="bom-item-bom-maker"
                >
                  {{ smtBomMakerText(view.item) }}
                </p>
              </TableCell>
              <TableCell class="text-sm leading-5 whitespace-normal">
                <template v-if="view.item.selectedOffer !== null">
                  <span class="block truncate">
                    {{ view.item.selectedOffer.supplier }}·{{ view.item.selectedOffer.unitPrice }} {{ view.item.selectedOffer.currency }} @{{ view.item.selectedOffer.breakQty }}+
                  </span>
                </template>
                <span v-else class="text-adm-chip-warning font-medium">{{ view.item.matchStatus === 'none' ? '미매칭' : '구매 조건 없음' }}</span>
                <!-- 협력사 보유(docs/PARTNER_PARTS.md) — 누구에게 견적요청을 걸지 판단 -->
                <span
                  v-if="itemPartnerHolders(view.item.id).length > 0"
                  class="text-adm-chip-warning block truncate text-xs leading-4 font-medium"
                  :title="partnerHolderTitle(view.item.id)"
                >
                  협력사 보유 · {{ itemPartnerHolders(view.item.id).map((h) => h.partnerName).join(', ') }}
                </span>
              </TableCell>
              <TableCell class="whitespace-normal">
                <span v-if="rfqBadgesFor(view.item.id).length > 0" class="flex flex-wrap gap-1 py-1.5">
                  <Button
                    v-for="badge in rfqBadgesFor(view.item.id)"
                    :key="badge.rfq.rfqId"
                    variant="adm-tag"
                    size="adm-xs"
                    class="max-w-full"
                    :title="itemRfqBadgeTitle(badge)"
                    @click="openRfqReply(badge.rfq)"
                  >
                    <span class="size-2 shrink-0 rounded-full" :class="RFQ_DOT[badge.tone]" />
                    <span class="truncate">{{ badge.rfq.partnerName }}</span>
                    <span class="shrink-0">{{ badge.label }}</span>
                  </Button>
                </span>
                <span v-else-if="rfqSelectable(view.item)" class="text-adm-ink-4 text-xs">미요청</span>
                <span v-else class="text-adm-ink-4">—</span>
              </TableCell>
              <TableCell class="text-sm leading-4 tabular-nums">{{ view.item.orderQty.toLocaleString('ko-KR') }}</TableCell>
              <TableCell class="text-sm leading-4 font-bold tabular-nums">
                {{ view.item.lineTotalKrw === null ? '—' : smartbomFmtWon(Math.round(view.item.lineTotalKrw)) }}
              </TableCell>
              <TableCell class="whitespace-normal">
                <span class="flex flex-wrap justify-end gap-2 py-2">
                  <Button
                    v-if="view.attention.reviewRequired && canUpdateItemReview"
                    :variant="view.item.adminReview.completed ? 'adm-soft' : 'adm-primary'"
                    size="adm-xs"
                    :disabled="!canUpdateItemReview || reviewingItemIds.has(view.item.id)"
                    :title="reviewActionTitle(view)"
                    @click="toggleReview(view)"
                  >
                    {{ itemReviewActionLabel(view) }}
                  </Button>
                  <Button variant="adm-soft" size="adm-xs" @click="openPartSelection(view.item, 'candidates')">
                    {{ view.pending ? '검토하기' : '후보·근거' }}
                  </Button>
                  <Button variant="adm-outline" size="adm-xs" :title="partChangeButtonTitle(view.item)" @click="openPartSelection(view.item, 'search')">
                    <img :src="icSearch" alt="" width="14" height="14">
                    부품 검색·변경
                  </Button>
                  <Button
                    v-if="isManualQuoteItem(view.item)"
                    variant="adm-danger"
                    size="adm-xs"
                    :disabled="partRemove.isPending.value || partMutationUnavailableReason() !== null"
                    :title="partMutationUnavailableReason() ?? '관리자가 수동 추가한 이 품목을 견적에서 제거합니다'"
                    @click="requestPartRemove(view.item)"
                  >
                    수동 행 제거
                  </Button>
                </span>
              </TableCell>
            </TableRow>
            <TableRow v-if="visibleAdminItemViews.length === 0">
              <TableCell :colspan="8">
                <AdmEmpty class="-mx-3.5">검색·필터 조건에 맞는 품목이 없습니다.</AdmEmpty>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>
  </AdmSection>
</template>
