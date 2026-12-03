<script setup lang="ts">
import { computed } from 'vue';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtAmount } from './smt-format';
import type { SmtPcbaRow, SmtPcbaView } from './smt-pcba';

// 「PCBA Details」 카드 — smteyes Order 화면의 [PCBA Details] 창과 같은 내용(docs/SMARTSMT_INTEGRATION.md §12.12):
// 주문 정보(제작 형태 · 제작 수량 · 전체 핀 수 · 수삽 핀 수) · 예상 견적(Lead Time · 합계 참고값) · PCBA 표(항목 · 식 · 근거 · 금액).
// 전체 핀 수 · Lead Time 은 견적서에 없어 그렇다고 적는다. 표의 SMT 금액은 묶음별로 나눴다(smt-pcba.ts). 이 카드는 보기만 한다.
const props = defineProps<{ pcba: SmtPcbaView; currency: string | null }>();

const money = (value: number | null): string => smtAmount(value, props.currency);

const metaText = computed(() =>
  [props.pcba.orderType, props.pcba.setsText].filter((part): part is string => part !== null).join(' · '),
);
const infoFields = computed(() => [
  { key: 'type', label: '제작 형태', value: props.pcba.orderType ?? '—', missing: false },
  { key: 'sets', label: '제작 수량', value: props.pcba.setsText ?? '—', missing: false },
  { key: 'pins', label: '전체 핀 수', value: '견적서에 없음', missing: true },
  { key: 'handPins', label: '수삽 핀 수', value: props.pcba.handSolderPins ?? '—', missing: false },
  { key: 'lead', label: 'Lead Time', value: '견적서에 없음', missing: true },
]);

/** 금액 칸 — 없으면 덧말(담당자 견적 · 미정 · 안 시킴) 또는 '—', 금액 없는 줄이 섞이면 smteyes 처럼 '금액 확인 필요 N건'. */
const amountText = (row: SmtPcbaRow): string => {
  if (row.amount === null) return row.note ?? '—';
  return row.unknown > 0 ? `${money(row.amount)} 확인 필요 ${String(row.unknown)}건` : money(row.amount);
};
const amountTone = (row: SmtPcbaRow): string => {
  if (row.amount === null) return row.note === null || row.note === '안 시킴' ? 'text-muted-foreground' : 'text-warning';
  return row.unknown > 0 ? 'text-warning' : '';
};
const mismatch = computed(() => {
  const { supply, rowsSum } = props.pcba;
  return supply !== null && supply !== rowsSum;
});
const sumText = computed(() => `줄의 합 ${money(props.pcba.rowsSum)}`);
</script>

<template>
  <SectionCard data-testid="smt-pcba">
    <template #title>PCBA Details</template>
    <template #meta>{{ metaText }}</template>
    <template #actions>
      <span class="text-muted-foreground text-xs">합계 (VAT 별도){{ pcba.estimated ? ' 참고값' : '' }}</span>
      <span class="text-base font-semibold whitespace-nowrap tabular-nums" data-testid="smt-pcba-supply">{{ money(pcba.supply) }}</span>
    </template>
    <template v-if="mismatch" #notice>
      <NoticeBand tone="warning">
        표의 줄의 합 {{ money(pcba.rowsSum) }}이 공급가액 {{ money(pcba.supply) }}과 다릅니다 — 견적서의 칸 구성이 바뀌었을 수 있습니다.
      </NoticeBand>
    </template>

    <dl class="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-5" data-testid="smt-pcba-info">
      <div v-for="field in infoFields" :key="field.key" class="flex flex-col gap-0.5">
        <dt class="text-muted-foreground text-xs">{{ field.label }}</dt>
        <dd
          class="text-sm tabular-nums"
          :class="field.missing ? 'text-muted-foreground' : 'font-medium'"
          :title="field.missing ? 'smteyes 화면에만 있다 — docs §12.4' : undefined"
        >
          {{ field.value }}
        </dd>
      </div>
    </dl>

    <div class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">PCBA</h3>
      <Table data-testid="smt-pcba-rows">
        <TableHeader>
          <TableRow>
            <TableHead>항목</TableHead>
            <TableHead>식 · 근거</TableHead>
            <TableHead class="text-right">금액</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="row in pcba.rows" :key="row.key" :title="row.codes.join(', ')">
            <TableCell class="font-medium whitespace-nowrap">{{ row.label }}</TableCell>
            <TableCell class="text-muted-foreground text-xs">{{ row.basis }}</TableCell>
            <TableCell class="text-right whitespace-nowrap tabular-nums">
              <span :class="amountTone(row)">{{ amountText(row) }}</span>
              <span v-if="row.amount !== null && row.note !== null" class="text-muted-foreground block text-xs">{{ row.note }}</span>
            </TableCell>
          </TableRow>
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell class="font-semibold">합계 (VAT 별도)</TableCell>
            <TableCell class="text-muted-foreground text-xs tabular-nums">{{ sumText }}</TableCell>
            <TableCell class="text-right font-semibold whitespace-nowrap tabular-nums" :class="mismatch ? 'text-warning' : ''">
              {{ money(pcba.supply) }}
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </div>
    <p class="text-muted-foreground text-xs">
      smteyes 는 SMT 합계를 Placement 한 줄에 넣고 Program / Setup · Stencil · Double Side 금액을 비웁니다 — 여기서는 견적 줄 코드로 나눴습니다(줄에 마우스를 올리면 코드).
      <template v-if="pcba.ncCount !== null && pcba.ncCount > 0">NC {{ pcba.ncCount }}개는 위 NC 카드에 있습니다.</template>
    </p>
  </SectionCard>
</template>
