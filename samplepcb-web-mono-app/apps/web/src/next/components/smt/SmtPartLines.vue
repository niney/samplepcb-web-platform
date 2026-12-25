<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  SMARTSMT_PART_MOUNT_LABELS,
  SMARTSMT_SUPPLY_LABELS,
  smartsmtLabel,
  type SmartsmtPartsSum,
} from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Input } from '@/next/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import { smtPartMatchBadge } from './smt-badges';
import { smtAmount, smtCount, smtUnitPrice } from './smt-format';
import { parseSheetPrice, parseSheetQty, partPriceKey, partQtyKey, type SmtPartRow } from './smt-sheet';

// 부품 줄 — 부품 하나에 한 줄(판 11 견적서의 PARTS.detail.lines). 견적서 표 아래에 접혀 있다가 펼친다.
//
//   · 줄마다 **수량 · 단가**를 고친다. 줄 금액 = round(수량 × 단가), 부품 금액 = 받은 부품 금액 + 줄의 차액
//     (계약 computeSmartsmtParts — 계산은 부모가 해서 내려 준다). 비워 두면 SmartSMT 값 그대로.
//   · 가격 없는 줄은 부품 금액에 들어 있지 않다. 단가를 넣으면 들어간다. 확정을 막지는 않는다.
//   · 싣지 않는 자리(NC) · 수량 0 인 줄은 접어 둔다 — 고친 값이 있는 줄은 늘 보인다.
//   · 부품 금액을 스마트 BOM 진행 건이 정하는 견적(fixed)이면 고치지 못한다 — 서버도 받지 않는다(§13.8). 고객에게 갈 값(진행 건의 지금 수량 ·
//     단가 · 금액, 바꾼 부품이면 새 품명 · 규격(§31))을 보이고, 고치는 일은 그 진행 건에서 한다(§29.5).
// 입력 글자는 부모(SmtQuoteSheet)가 들고 있다 — 저장 · 변경 감지가 견적서 표와 한 벌이라서.
const props = defineProps<{
  rows: readonly SmtPartRow[];
  /** 부품 진행 건이 정한 값 — 있으면 입력칸 대신 이 값을 보인다. rows 와 같은 차례 · 같은 key. */
  fixed?: readonly SmtPartRow[] | null;
  /** 입력칸의 글자 — 키는 partQtyKey · partPriceKey. */
  texts: Readonly<Record<string, string>>;
  parts: SmartsmtPartsSum;
  /** 부품 금액을 직접 넣었는가 — 그러면 부품 줄에서 계산한 값은 합계에 쓰이지 않는다. */
  overridden: boolean;
  currency: string | null;
}>();
const emit = defineEmits<{ update: [key: string, value: string] }>();
const open = defineModel<boolean>('open', { default: false });

const qtyText = (row: SmtPartRow): string => props.texts[partQtyKey(row.key)] ?? '';
const priceText = (row: SmtPartRow): string => props.texts[partPriceKey(row.key)] ?? '';
const fixedByKey = computed(() => (props.fixed ? new Map(props.fixed.map((row) => [row.key, row])) : null));
const fixedOf = (row: SmtPartRow): SmtPartRow => fixedByKey.value?.get(row.key) ?? row;
const isTouched = (row: SmtPartRow): boolean => fixedByKey.value === null && (qtyText(row) !== '' || priceText(row) !== '');
const isEdited = (row: SmtPartRow): boolean =>
  typeof parseSheetQty(qtyText(row)) === 'number' || typeof parseSheetPrice(priceText(row)) === 'number';
const amountOf = (row: SmtPartRow): number | null => (fixedByKey.value === null ? (props.parts.amounts[row.key] ?? null) : fixedOf(row).original);
const isChanged = (row: SmtPartRow): boolean =>
  fixedByKey.value !== null && (fixedOf(row).qty !== row.qty || fixedOf(row).original !== row.original || fixedOf(row).name !== row.name);
/** 품명 위의 툴팁 — 담당자가 부품을 바꾼 줄은 SmartSMT 가 보낸 부품을 함께 말한다. */
const nameTitle = (row: SmtPartRow): string =>
  fixedOf(row).name === row.name ? row.name : `${fixedOf(row).name} — SmartSMT 가 보낸 부품은 ${[row.name, row.spec].filter((text) => text !== '').join(' · ')}`;
const fixedSum = computed(() => (props.fixed ?? []).reduce((sum, row) => sum + (row.original ?? 0), 0));
/** 가격이 없는 부품인가 — 구매에서 뺀 줄(PCB 자체처럼 살 것이 아닌 줄)은 금액이 비어 있어도 아니다. 「부품 구매」 카드와 같은 수다. */
const isUnpriced = (row: SmtPartRow): boolean => row.match !== 'EXCLUDED' && amountOf(row) === null;
const unpricedCount = computed(() => props.rows.filter(isUnpriced).length);

const showIdle = ref(false);
const onlyUnpriced = ref(false);
const idleCount = computed(() => props.rows.filter((row) => row.idle).length);
const visible = computed(() =>
  props.rows.filter((row) => {
    if (isTouched(row)) return true;
    if (onlyUnpriced.value) return isUnpriced(row);
    return showIdle.value || !row.idle;
  }),
);

const kindText = (row: SmtPartRow): string =>
  [
    row.mount === null ? '' : smartsmtLabel(SMARTSMT_PART_MOUNT_LABELS, row.mount),
    row.supply === null ? '' : smartsmtLabel(SMARTSMT_SUPPLY_LABELS, row.supply),
  ]
    .filter((text) => text !== '')
    .join(' · ');
</script>

<template>
  <div class="border-t" data-testid="smt-parts">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
      <span class="text-sm font-medium">부품 줄</span>
      <span class="text-muted-foreground text-xs" data-testid="smt-parts-summary">
        {{ rows.length }}종 · 가격 없음 {{ unpricedCount }}종 ·
        <template v-if="fixed">줄의 합 {{ smtAmount(fixedSum, currency) }}</template>
        <template v-else>
          고친 줄 {{ parts.editedCount }} · 줄의 합
          {{ smtAmount(parts.originalSum, currency) }}<template v-if="parts.editedCount > 0"> → {{ smtAmount(parts.sum, currency) }}</template>
        </template>
      </span>
      <span class="ml-auto flex flex-wrap items-center gap-1">
        <Button v-if="open && idleCount > 0" variant="ghost" size="xs" data-testid="smt-parts-idle" @click="showIdle = !showIdle">
          {{ showIdle ? '미실장 · 수량 0 접기' : `미실장 · 수량 0 보기 (${String(idleCount)})` }}
        </Button>
        <Button v-if="open" variant="ghost" size="xs" data-testid="smt-parts-unpriced" @click="onlyUnpriced = !onlyUnpriced">
          {{ onlyUnpriced ? '모든 줄 보기' : '가격 없는 줄만' }}
        </Button>
        <Button variant="outline" size="xs" data-testid="smt-parts-toggle" @click="open = !open">
          {{ open ? '접기' : fixed ? '부품별 수량 · 단가 보기' : '부품별 수량 · 단가 고치기' }}
        </Button>
      </span>
    </div>
    <NoticeBand v-if="fixed && open" tone="muted" data-testid="smt-parts-fixed">
      부품 금액을 스마트 BOM 진행 건이 정하는 견적입니다 — 확정하면 고객에게 이 수량 · 단가로 보입니다. 고치려면 그 진행 건에서 고칩니다.
    </NoticeBand>
    <NoticeBand v-else-if="!fixed && overridden && parts.editedCount > 0" tone="warning" data-testid="smt-parts-overridden">
      부품 금액을 위 표에 직접 넣어 두어, 부품 줄에서 계산한 값({{ smtAmount(parts.blockAmount, currency) }})은 합계에 쓰이지 않습니다. 줄에서 계산하려면
      부품의 확정 금액 칸을 비우세요.
    </NoticeBand>
    <NoticeBand v-else-if="!fixed && open && unpricedCount > 0" tone="muted">
      가격 없는 부품 {{ unpricedCount }}종은 부품 금액에 들어 있지 않습니다. 단가를 넣으면 부품 금액과 합계에 반영됩니다.
    </NoticeBand>

    <Table v-if="open" data-testid="smt-part-lines">
      <TableHeader>
        <TableRow>
          <TableHead>자리</TableHead>
          <TableHead>부품</TableHead>
          <TableHead>실장 · 조달</TableHead>
          <TableHead>검색</TableHead>
          <TableHead class="w-28 text-right">수량</TableHead>
          <TableHead class="w-32 text-right">단가</TableHead>
          <TableHead class="text-right">SmartSMT 금액</TableHead>
          <TableHead class="text-right">확정 금액</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="row in visible" :key="row.key" :data-testid="`smt-part-${row.key}`">
          <TableCell class="font-mono text-xs">{{ row.refs === '' ? '—' : row.refs }}</TableCell>
          <TableCell>
            <span class="block max-w-sm truncate font-medium" :title="nameTitle(row)">{{ fixedOf(row).name === '' ? '—' : fixedOf(row).name }}</span>
            <span v-if="fixedOf(row).spec !== ''" class="text-muted-foreground block max-w-sm truncate text-xs" :title="fixedOf(row).spec">{{ fixedOf(row).spec }}</span>
          </TableCell>
          <TableCell class="text-muted-foreground text-xs">{{ kindText(row) === '' ? '—' : kindText(row) }}</TableCell>
          <TableCell>
            <Badge v-if="smtPartMatchBadge(row.match) !== null" :variant="smtPartMatchBadge(row.match)?.variant">
              {{ smtPartMatchBadge(row.match)?.label }}
            </Badge>
            <span v-else class="text-muted-foreground">—</span>
          </TableCell>
          <TableCell v-if="fixed" class="text-right tabular-nums" :data-testid="`smt-part-qty-${row.key}`">{{ smtCount(fixedOf(row).qty) }}</TableCell>
          <TableCell v-else class="text-right">
            <Input
              :model-value="qtyText(row)"
              inputmode="numeric"
              class="h-7 text-right tabular-nums"
              :aria-label="`${row.refs} 수량`"
              :aria-invalid="parseSheetQty(qtyText(row)) === undefined"
              :placeholder="smtCount(row.qty)"
              :data-testid="`smt-part-qty-${row.key}`"
              @update:model-value="(value) => emit('update', partQtyKey(row.key), String(value))"
            />
          </TableCell>
          <TableCell v-if="fixed" class="text-right tabular-nums" :data-testid="`smt-part-price-${row.key}`">
            {{ fixedOf(row).unitPrice === null ? '가격 없음' : smtUnitPrice(fixedOf(row).unitPrice, currency) }}
          </TableCell>
          <TableCell v-else class="text-right">
            <Input
              :model-value="priceText(row)"
              inputmode="decimal"
              class="h-7 text-right tabular-nums"
              :aria-label="`${row.refs} 단가`"
              :aria-invalid="parseSheetPrice(priceText(row)) === undefined"
              :placeholder="row.unitPrice === null ? '가격 없음' : smtUnitPrice(row.unitPrice, currency)"
              :data-testid="`smt-part-price-${row.key}`"
              @update:model-value="(value) => emit('update', partPriceKey(row.key), String(value))"
            />
          </TableCell>
          <TableCell class="text-right tabular-nums" :class="row.original === null ? 'text-warning' : ''">
            {{ row.original === null ? '가격 없음' : smtAmount(row.original, currency) }}
          </TableCell>
          <TableCell class="text-right tabular-nums" :data-testid="`smt-part-amount-${row.key}`">
            <span class="inline-flex items-center gap-1">
              <Badge v-if="isChanged(row)" variant="info">진행 건</Badge>
              <Badge v-else-if="!fixed && isEdited(row)" variant="info">고침</Badge>
              <span :class="amountOf(row) === null ? 'text-warning' : 'font-medium'">
                {{ amountOf(row) === null ? '가격 없음' : smtAmount(amountOf(row), currency) }}
              </span>
            </span>
          </TableCell>
        </TableRow>
        <TableEmptyRow v-if="visible.length === 0" :colspan="8" text="보여 줄 부품 줄이 없습니다." />
      </TableBody>
    </Table>
  </div>
</template>
