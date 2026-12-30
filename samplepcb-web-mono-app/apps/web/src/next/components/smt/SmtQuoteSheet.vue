<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { SMARTSMT_BLOCK_LABELS, SMARTSMT_PARTS_BLOCK, smartsmtLabel } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Input } from '@/next/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Textarea } from '@/next/components/ui/textarea';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import { smtLineStatusBadge } from './smt-badges';
import { smtAmount, smtCount, smtDateTime } from './smt-format';
import { smtSheetRowKey, type SmtReviewDraft } from './smt-review-draft';
import type { SmtSheetRow } from './smt-sheet';
import SmtPartLines from './SmtPartLines.vue';
import SmtReviewActions from './SmtReviewActions.vue';

// 「견적 확정」 표 — SmartSMT 「통합 견적서」와 같은 순서의 표에서 **항목별로 금액을 고친다**(docs/SMARTSMT_INTEGRATION.md §9 · §12.21).
//
//   · 왼쪽 금액은 SmartSMT 가 계산해 온 값, 오른쪽 입력칸이 관리자가 정하는 값이다. 비워 두면 SmartSMT 금액 그대로.
//   · 총액은 입력하지 않는다 — 간접비 · 기업이윤 · 부가세는 항목에서 계산돼 나온다(계약 computeSmartsmtSheet,
//     요율은 견적서가 실어 온 값). 저장할 때 서버가 같은 계산을 다시 한다.
//   · 빈 금액(미정)이 하나도 없어야 확정할 수 있다. 0원은 정한 금액이다.
//   · 부품은 표 아래 「부품 줄」에서 부품별 수량 · 단가를 고칠 수 있다(§9.6). 고치면 부품 금액이 그만큼 바뀐다 —
//     부품의 확정 금액 칸에 직접 넣은 값이 있으면 그 값이 앞선다.
// 입력 상태(draft)는 화면이 한 벌 들고 있다 — 「추가 작업 · 검사」 카드의 체크와 「부품 구매」 카드의 [BOM 단가 가져오기]가 같은 값을 고친다.
// 머리(상태 · 확정 합계)는 늘 보이고 표는 [상세보기]로 편다.
const props = defineProps<{
  draft: SmtReviewDraft;
  currency: string | null;
  /** 바뀔 때마다 「부품 줄」을 펴고 그리로 옮긴다 — 「부품 구매」 카드의 [부품 줄 열기] · [BOM 단가 가져오기]. */
  openPartsSignal?: number;
}>();
const open = defineModel<boolean>('open', { default: false });

const sheet = computed(() => props.draft.sheet);
const totals = computed(() => props.draft.totals);
const base = computed(() => props.draft.base);
const parts = computed(() => props.draft.parts);
const review = computed(() => props.draft.review);
const partRows = computed(() => props.draft.partRows);

const textOf = (row: SmtSheetRow): string => props.draft.texts[smtSheetRowKey(row)] ?? '';
const setText = (row: SmtSheetRow, value: string | number): void => {
  props.draft.setText(smtSheetRowKey(row), value);
};
const parsedOf = (row: SmtSheetRow): number | null | undefined => props.draft.parsed.get(smtSheetRowKey(row));
const isInvalid = (row: SmtSheetRow): boolean => parsedOf(row) === undefined;
const isEdited = (row: SmtSheetRow): boolean => typeof parsedOf(row) === 'number';
/** 고친 줄의 툴팁 — SmartSMT 가 보낸 상태. 확정 줄이면 SmartSMT 금액만. */
const sourceStatusOf = (row: SmtSheetRow): string => {
  const status = row.status === null || row.status === '' ? '' : ` · ${smtLineStatusBadge(row.status).label}`;
  return `SmartSMT ${row.original === null ? '금액 없음' : smtAmount(row.original, props.currency)}${status}`;
};

const isPartsRow = (row: SmtSheetRow): boolean => row.kind === 'block' && row.key === SMARTSMT_PARTS_BLOCK;
/** 그 블록은 트랙(PCB 견적요청 · 스마트 BOM 견적관리)이 값을 정한다(§13.8) — 여기서 고치지 않는다. */
const isTracked = (row: SmtSheetRow): boolean => row.kind === 'block' && props.draft.isTrackedBlock(row.key);
/** 그 견적 줄에는 메탈마스크 Case 의 공급가가 들어간다(§19) — 등록된 뒤에만 잠근다. */
const lineTrackAmount = (row: SmtSheetRow): number | null => (row.kind === 'line' ? (props.draft.trackLineAmounts[row.key] ?? null) : null);
const trackAmount = (row: SmtSheetRow): number | null => props.draft.trackAmounts[row.key] ?? null;
/** 고치지 않았을 때 이 줄에 적용되는 금액 — SmartSMT 금액. 부품은 부품 줄을 고쳤으면 거기서 계산한 값. */
const inherited = (row: SmtSheetRow): number | null => (isPartsRow(row) ? parts.value.blockAmount : row.original);
/** 이 줄에 지금 적용되는 금액 — 고친 값이 있으면 그 값, 없으면 inherited. */
const effective = (row: SmtSheetRow): number | null => {
  const tracked = lineTrackAmount(row);
  if (tracked !== null) return tracked;
  const value = parsedOf(row);
  return typeof value === 'number' ? value : inherited(row);
};
/** 부품 줄을 고쳐서 부품 금액이 바뀐 줄인가(직접 넣은 금액이 없을 때). */
const isFromParts = (row: SmtSheetRow): boolean => isPartsRow(row) && !isEdited(row) && parts.value.editedCount > 0;
const placeholderOf = (row: SmtSheetRow): string =>
  inherited(row) === null ? '미정' : smtAmount(inherited(row), props.currency);

// 수량 0 인 줄(SmartSMT 견적서에도 없는 "미적용")은 접어 둔다 — 고친 값이 있는 줄은 늘 보인다.
const showIdle = ref(false);
const idleCount = computed(() => sheet.value.groups.flatMap((group) => group.rows).filter((row) => row.idle).length);
const visibleRows = (rows: readonly SmtSheetRow[]): SmtSheetRow[] =>
  showIdle.value ? [...rows] : rows.filter((row) => !row.idle || textOf(row) !== '');
const groupSum = (rows: readonly SmtSheetRow[]): { amount: number; unknown: number } => {
  let amount = 0;
  let unknown = 0;
  for (const row of rows) {
    const value = effective(row);
    if (value === null) unknown += 1;
    else amount += value;
  }
  return { amount, unknown };
};

// 부품 줄 — 고친 줄이 저장돼 있으면 펼쳐 둔다. 「부품 구매」 카드가 부르면 펴고 그 자리로 옮긴다.
const partsOpen = ref(false);
const savedPartCount = (): number => Object.keys(review.value?.partLines ?? {}).length;
watch(
  () => review.value?.updatedAt ?? null,
  () => {
    if (savedPartCount() > 0) partsOpen.value = true;
  },
  { immediate: true },
);
const partsAnchor = ref<HTMLElement | null>(null);
watch(
  () => props.openPartsSignal ?? 0,
  async (signal) => {
    if (signal === 0) return;
    open.value = true;
    partsOpen.value = true;
    await nextTick();
    partsAnchor.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
);

const rateText = (rate: number): string => `${String(rate)}%`;
const hasRows = computed(() => props.draft.allRows.length > 0);
</script>

<template>
  <SectionCard v-model:open="open" foldable flush data-testid="smt-sheet">
    <template #title>견적 확정</template>
    <template #meta>
      <span class="inline-flex flex-wrap items-center gap-2">
        <Badge :variant="draft.status.variant" data-testid="smt-review-status">{{ draft.status.label }}</Badge>
        <span v-if="review !== null">
          {{ smtDateTime(review.updatedAt) }}<template v-if="review.updatedBy !== null"> · {{ review.updatedBy }}</template>
        </span>
        <span>항목의 금액(부품은 부품별 수량 · 단가도)을 고치면 간접비 · 기업이윤 · 부가세가 다시 계산됩니다. 비워 두면 SmartSMT 금액 그대로입니다.</span>
      </span>
    </template>
    <template #actions>
      <Button v-if="open && idleCount > 0" variant="ghost" size="xs" data-testid="smt-sheet-idle" @click="showIdle = !showIdle">
        {{ showIdle ? '수량 0 인 줄 접기' : `수량 0 인 줄 보기 (${String(idleCount)})` }}
      </Button>
      <span
        class="text-base font-semibold whitespace-nowrap tabular-nums"
        :class="totals.complete ? '' : 'text-warning'"
        :title="totals.complete ? '확정 금액으로 계산한 총합계(VAT 포함)' : '빈 금액을 0 으로 넣어 계산한 값입니다'"
        data-testid="smt-sheet-total"
      >{{ smtAmount(totals.total, currency) }}</span>
    </template>
    <template #notice>
      <NoticeBand v-if="draft.error !== ''" tone="destructive" role="alert">{{ draft.error }}</NoticeBand>
      <NoticeBand v-else-if="draft.notice !== ''" tone="info" role="status">{{ draft.notice }}</NoticeBand>
      <NoticeBand v-if="draft.setMismatchText !== ''" tone="warning" data-testid="smt-sheet-set-mismatch">{{ draft.setMismatchText }}.</NoticeBand>
      <NoticeBand v-if="draft.staleText !== ''" tone="warning" data-testid="smt-sheet-stale">{{ draft.staleText }}.</NoticeBand>
      <NoticeBand v-if="draft.oldPartsText !== ''" tone="warning" data-testid="smt-sheet-old-parts">{{ draft.oldPartsText }}.</NoticeBand>
      <NoticeBand v-if="draft.leadTimeText !== ''" tone="warning" data-testid="smt-sheet-lead-time">{{ draft.leadTimeText }}.</NoticeBand>
      <NoticeBand v-if="draft.stencilBoardText !== ''" tone="warning" data-testid="smt-sheet-stencil-board">{{ draft.stencilBoardText }}.</NoticeBand>
      <NoticeBand v-if="draft.partsGapText !== ''" :tone="draft.partsGapBlocks ? 'warning' : 'info'" data-testid="smt-sheet-parts-gap">{{ draft.partsGapText }}.</NoticeBand>
      <NoticeBand v-if="draft.emptyItems.length > 0" tone="warning" data-testid="smt-sheet-empty">
        금액이 비어 있는 항목 {{ draft.emptyItems.length }}건 — {{ draft.emptyItems.join(', ') }}. 모두 채워야 확정할 수 있습니다(받지 않으면 0).
      </NoticeBand>
    </template>

    <Table data-testid="smt-lines">
      <TableHeader>
        <TableRow>
          <TableHead>구분</TableHead>
          <TableHead>항목</TableHead>
          <TableHead>적용</TableHead>
          <TableHead class="text-right">수량</TableHead>
          <TableHead class="text-right">단가</TableHead>
          <TableHead class="text-right">SmartSMT 금액</TableHead>
          <TableHead class="w-40 text-right">확정 금액</TableHead>
          <TableHead>상태</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <!-- PCB · 부품 — 이 주문에서 사는 블록 -->
        <TableRow v-for="row in sheet.blocks" :key="smtSheetRowKey(row)" :data-testid="`smt-row-${row.key}`">
          <TableCell class="text-muted-foreground text-xs">{{ smartsmtLabel(SMARTSMT_BLOCK_LABELS, row.key) }}</TableCell>
          <TableCell class="font-medium">{{ row.item }}</TableCell>
          <TableCell class="text-muted-foreground">
            <Button v-if="isPartsRow(row) && partRows.length > 0 && !isTracked(row)" variant="link" size="xs" data-testid="smt-parts-open" @click="partsOpen = true">
              부품 줄 {{ partRows.length }}종<template v-if="parts.unpricedCount > 0"> · 가격 없음 {{ parts.unpricedCount }}종</template>
            </Button>
            <template v-else>{{ row.formula === '' ? '—' : row.formula }}</template>
          </TableCell>
          <TableCell class="text-right tabular-nums">
            {{ smtCount(row.count) }}<span v-if="row.countUnit !== ''" class="text-muted-foreground ml-1 text-xs">{{ row.countUnit }}</span>
          </TableCell>
          <TableCell class="text-right tabular-nums">{{ row.unitPrice === null ? '—' : smtAmount(row.unitPrice, currency) }}</TableCell>
          <TableCell class="text-right tabular-nums" :class="row.original === null ? 'text-warning' : ''">{{ smtAmount(row.original, currency) }}</TableCell>
          <TableCell class="text-right">
            <!-- 트랙이 정하는 블록 — 그 Case 의 확정가를 보인다. 확정 전이면 금액이 없다. -->
            <span
              v-if="isTracked(row)"
              class="block pr-3 text-right font-medium tabular-nums"
              :class="trackAmount(row) === null ? 'text-warning' : ''"
              :data-testid="`smt-track-amount-${row.key}`"
            >{{ trackAmount(row) === null ? '확정 전' : smtAmount(trackAmount(row), currency) }}</span>
            <Input
              v-else
              :model-value="textOf(row)"
              inputmode="numeric"
              class="h-7 text-right tabular-nums"
              :aria-label="`${row.item} 확정 금액`"
              :aria-invalid="isInvalid(row)"
              :placeholder="placeholderOf(row)"
              @update:model-value="(value) => setText(row, value)"
            />
          </TableCell>
          <TableCell>
            <Badge v-if="isTracked(row)" :variant="trackAmount(row) === null ? 'warning' : 'success'">{{ row.key === 'PARTS' ? 'BOM 확정가' : 'PCB 확정가' }}</Badge>
            <Badge v-else-if="isEdited(row)" variant="info">고침</Badge>
            <Badge v-else-if="isFromParts(row)" variant="info" data-testid="smt-parts-applied">부품 줄 반영</Badge>
            <span v-else class="text-muted-foreground">—</span>
          </TableCell>
        </TableRow>

        <!-- 견적 줄 — 묶음별 -->
        <template v-for="group in sheet.groups" :key="group.key">
          <TableRow
            v-for="(row, index) in visibleRows(group.rows)"
            :key="smtSheetRowKey(row)"
            :data-testid="`smt-row-${row.key}`"
          >
            <TableCell class="text-muted-foreground text-xs">{{ index === 0 ? group.label : '' }}</TableCell>
            <TableCell>
              <span class="block max-w-xs truncate font-medium" :title="row.item">{{ row.item }}</span>
              <span class="text-muted-foreground font-mono text-xs">{{ row.key }}</span>
            </TableCell>
            <TableCell class="text-muted-foreground">
              <span class="block max-w-xs truncate" :title="row.formula">{{ row.formula === '' ? '—' : row.formula }}</span>
            </TableCell>
            <TableCell class="text-right tabular-nums">
              {{ smtCount(row.count) }}<span v-if="row.countUnit !== ''" class="text-muted-foreground ml-1 text-xs">{{ row.countUnit }}</span>
            </TableCell>
            <TableCell class="text-right tabular-nums">{{ row.unitPrice === null ? '—' : smtAmount(row.unitPrice, currency) }}</TableCell>
            <TableCell class="text-right tabular-nums" :class="row.original === null ? 'text-warning' : ''">{{ smtAmount(row.original, currency) }}</TableCell>
            <TableCell class="text-right">
              <span
                v-if="lineTrackAmount(row) !== null"
                class="block pr-3 text-right font-medium tabular-nums"
                :data-testid="`smt-track-amount-${row.key}`"
              >{{ smtAmount(lineTrackAmount(row), currency) }}</span>
              <Input
                v-else
                :model-value="textOf(row)"
                inputmode="numeric"
                class="h-7 text-right tabular-nums"
                :aria-label="`${row.item} 확정 금액`"
                :aria-invalid="isInvalid(row)"
                :placeholder="placeholderOf(row)"
                @update:model-value="(value) => setText(row, value)"
              />
            </TableCell>
            <TableCell>
              <Badge v-if="lineTrackAmount(row) !== null" variant="success" :title="sourceStatusOf(row)">메탈마스크 공급가</Badge>
              <!-- 금액을 넣으면 그 금액이 이 줄의 값이다 — SmartSMT 의 상태(입력값 없음 · 요율 없음 …)는 툴팁으로만 남긴다. -->
              <Badge
                v-else-if="isEdited(row)"
                variant="info"
                :title="sourceStatusOf(row)"
                :data-testid="`smt-row-state-${row.key}`"
              >
                {{ row.original === null ? '담당자 입력' : '고침' }}
              </Badge>
              <Badge v-else-if="row.status !== null && row.status !== ''" :variant="smtLineStatusBadge(row.status).variant">
                {{ smtLineStatusBadge(row.status).label }}
              </Badge>
              <span v-else class="text-muted-foreground">—</span>
            </TableCell>
          </TableRow>
          <TableRow :data-testid="`smt-subtotal-${group.key}`">
            <TableCell colspan="6" class="text-right text-xs font-semibold">{{ group.label }} 소계</TableCell>
            <TableCell class="text-right font-semibold tabular-nums">
              <span class="mr-3">
                <span v-if="groupSum(group.rows).unknown > 0" class="text-warning mr-1 text-xs font-normal">미정 {{ groupSum(group.rows).unknown }}건 +</span>{{ smtAmount(groupSum(group.rows).amount, currency) }}
              </span>
            </TableCell>
            <TableCell />
          </TableRow>
        </template>

        <!-- 기타 — 간접비 · 기업이윤은 계산, 배송은 입력 -->
        <template v-if="hasRows">
          <TableRow data-testid="smt-row-indirect">
            <TableCell class="text-muted-foreground text-xs">기타</TableCell>
            <TableCell class="font-medium">간접비</TableCell>
            <TableCell class="text-muted-foreground">직접공정비 × 간접비율 {{ rateText(totals.rates.indirect) }}</TableCell>
            <TableCell class="text-muted-foreground text-right">—</TableCell>
            <TableCell class="text-muted-foreground text-right">—</TableCell>
            <TableCell class="text-right tabular-nums">{{ smtAmount(base.indirectCost, currency) }}</TableCell>
            <TableCell class="text-right font-medium tabular-nums"><span class="mr-3">{{ smtAmount(totals.indirectCost, currency) }}</span></TableCell>
            <TableCell class="text-muted-foreground text-xs">자동 계산</TableCell>
          </TableRow>
          <TableRow data-testid="smt-row-profit">
            <TableCell />
            <TableCell class="font-medium">기업이윤</TableCell>
            <TableCell class="text-muted-foreground">(직접공정비 + 간접비) × 기업이윤율 {{ rateText(totals.rates.profit) }}</TableCell>
            <TableCell class="text-muted-foreground text-right">—</TableCell>
            <TableCell class="text-muted-foreground text-right">—</TableCell>
            <TableCell class="text-right tabular-nums">{{ smtAmount(base.profit, currency) }}</TableCell>
            <TableCell class="text-right font-medium tabular-nums"><span class="mr-3">{{ smtAmount(totals.profit, currency) }}</span></TableCell>
            <TableCell class="text-muted-foreground text-xs">자동 계산</TableCell>
          </TableRow>
          <TableRow v-for="row in sheet.extras" :key="smtSheetRowKey(row)" :data-testid="`smt-row-${row.key}`">
            <TableCell />
            <TableCell class="font-medium">{{ row.item }}</TableCell>
            <TableCell class="text-muted-foreground">관리자가 정합니다</TableCell>
            <TableCell class="text-muted-foreground text-right">—</TableCell>
            <TableCell class="text-muted-foreground text-right">—</TableCell>
            <TableCell class="text-right tabular-nums" :class="row.original === null ? 'text-warning' : ''">{{ smtAmount(row.original, currency) }}</TableCell>
            <TableCell class="text-right">
              <Input
                :model-value="textOf(row)"
                inputmode="numeric"
                class="h-7 text-right tabular-nums"
                :aria-label="`${row.item} 확정 금액`"
                :aria-invalid="isInvalid(row)"
                :placeholder="placeholderOf(row)"
                @update:model-value="(value) => setText(row, value)"
              />
            </TableCell>
            <TableCell>
              <Badge v-if="isEdited(row)" variant="info">고침</Badge>
              <span v-else class="text-muted-foreground">—</span>
            </TableCell>
          </TableRow>
        </template>
        <TableEmptyRow v-if="!hasRows" :colspan="8" text="견적서에 항목이 없습니다." />
      </TableBody>
    </Table>

    <!-- 부품 줄 — 부품별 수량 · 단가. 고치면 위 표의 부품 금액과 아래 합계가 함께 바뀐다 -->
    <div ref="partsAnchor" class="scroll-mt-20" />
    <SmtPartLines
      v-if="partRows.length > 0"
      v-model:open="partsOpen"
      :rows="partRows"
      :fixed="draft.fixedPartRows"
      :texts="draft.texts"
      :parts="parts"
      :overridden="draft.partsOverridden"
      :currency="currency"
      @update="(key, value) => draft.setText(key, value)"
    />

    <!-- 합계 — 왼쪽은 SmartSMT 금액 그대로(고객 화면의 가견적과 같은 값), 오른쪽은 고친 금액을 넣은 계산 -->
    <div class="grid gap-x-8 gap-y-4 border-t px-4 py-3 md:grid-cols-2">
      <div class="flex flex-col gap-2">
        <label for="smt-review-note" class="text-muted-foreground text-xs font-medium">고객 안내 글</label>
        <Textarea
          id="smt-review-note"
          :model-value="draft.note"
          rows="4"
          maxlength="2000"
          :aria-invalid="draft.partsGapBlocks"
          placeholder="확정 금액과 함께 고객에게 알릴 내용 (납기, 확인할 것 등)"
          @update:model-value="(value) => draft.setNote(String(value))"
        />
      </div>
      <dl class="flex flex-col gap-1 text-sm" data-testid="smt-costs">
        <div class="text-muted-foreground flex justify-between gap-4 text-xs">
          <dt />
          <dd class="flex gap-6"><span class="w-28 text-right">SmartSMT 금액</span><span class="w-28 text-right">확정 금액</span></dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">직접공정비 <span class="text-xs">(견적 줄의 합)</span></dt>
          <dd class="flex gap-6 tabular-nums"><span class="w-28 text-right">{{ smtAmount(base.directCost, currency) }}</span><span class="w-28 text-right">{{ smtAmount(totals.directCost, currency) }}</span></dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">간접비 · 기업이윤</dt>
          <dd class="flex gap-6 tabular-nums"><span class="w-28 text-right">{{ smtAmount(base.indirectCost + base.profit, currency) }}</span><span class="w-28 text-right">{{ smtAmount(totals.indirectCost + totals.profit, currency) }}</span></dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">PCB · 부품 · 배송</dt>
          <dd class="flex gap-6 tabular-nums"><span class="w-28 text-right">{{ smtAmount(base.blockSum, currency) }}</span><span class="w-28 text-right">{{ smtAmount(totals.blockSum, currency) }}</span></dd>
        </div>
        <div class="flex justify-between gap-4 border-t pt-1">
          <dt>공급가액</dt>
          <dd class="flex gap-6 tabular-nums"><span class="w-28 text-right">{{ smtAmount(base.supplyPrice, currency) }}</span><span class="w-28 text-right">{{ smtAmount(totals.supplyPrice, currency) }}</span></dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt>부가세 <span class="text-muted-foreground text-xs">{{ rateText(totals.rates.vat) }}</span></dt>
          <dd class="flex gap-6 tabular-nums"><span class="w-28 text-right">{{ smtAmount(base.vat, currency) }}</span><span class="w-28 text-right">{{ smtAmount(totals.vat, currency) }}</span></dd>
        </div>
        <div class="flex justify-between gap-4 border-t pt-1 font-semibold">
          <dt>총합계 <span class="text-muted-foreground text-xs font-normal">(VAT 포함)</span></dt>
          <dd class="flex gap-6 tabular-nums">
            <span class="w-28 text-right">{{ smtAmount(base.total, currency) }}</span>
            <span class="w-28 text-right" :class="totals.complete ? 'text-success' : 'text-warning'" data-testid="smt-review-total">{{ smtAmount(totals.total, currency) }}</span>
          </dd>
        </div>
        <p v-if="!totals.complete" class="text-muted-foreground text-xs">빈 금액은 0 으로 넣어 계산한 값입니다.</p>
      </dl>
    </div>

    <div class="flex flex-wrap items-center gap-2 border-t px-4 py-3">
      <span v-if="draft.invalidCount > 0" class="text-destructive text-sm">금액 · 수량 · 단가는 0 이상의 숫자로 넣어 주세요(수량은 정수).</span>
      <span v-else-if="draft.dirty" class="text-muted-foreground text-sm">저장하지 않은 변경이 있습니다.</span>
      <SmtReviewActions :draft="draft" class="ml-auto" />
    </div>
  </SectionCard>
</template>
