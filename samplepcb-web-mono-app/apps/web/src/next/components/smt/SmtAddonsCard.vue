<script setup lang="ts">
import { Badge } from '@/next/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import SectionCard from '@/next/components/common/SectionCard.vue';
import type { SmtAddonLine, SmtAddonState, SmtAddonsView } from './smt-addons';
import { smtAmount } from './smt-format';

// 「추가 작업 · 검사」 카드 — smteyes Order 화면의 같은 카드(체크 10개 "작업 선택 및 상세내역")와 같은 목록
// (docs/SMARTSMT_INTEGRATION.md §12.10 · §12.19). 고른 것은 견적 줄과 머리로 가린다(고객이 고른 목록은 견적서에 없다 — smt-addons.ts).
// 관리자에게 더 보이는 것: 줄마다의 식 · 금액, 고르지 않은 작업의 단가(골랐다면 얼마인지), X-ray · FCT 중 무엇인지 · 포장 방식.
const props = defineProps<{ addons: SmtAddonsView; currency: string | null }>();
// 머리(요약 · 금액)만 보이고 [상세보기]로 편다 — smteyes Order 화면의 카드와 같은 모양(docs §12.16). 화면이 v-model:open 으로 한꺼번에 편다.
const open = defineModel<boolean>('open', { default: false });

const STATE: Readonly<Record<SmtAddonState, { label: string; variant: 'success' | 'secondary' }>> = {
  selected: { label: '선택', variant: 'success' },
  off: { label: '선택 안 함', variant: 'secondary' },
};

// 단가의 단위 — 견적 줄의 '회/EA'(한 장에 한 번)는 'EA' 로 줄인다.
const unitOf = (unit: string): string => (unit === '' ? '개' : unit === '회/EA' ? 'EA' : unit);

/** 줄 하나 — 고른 줄은 식, 안 고른 줄은 단가(골랐다면). */
const lineText = (line: SmtAddonLine): string => {
  // 다른 카드에 금액이 든 줄(질소 · 지그)은 금액을 줄에 적는다 — 이 카드의 금액 칸에는 안 든다.
  const tail = line.elsewhere && line.state === 'selected' ? ` = ${smtAmount(line.amount, props.currency)} (SMT 조립에 포함)` : '';
  if (line.state === 'selected') return `${line.item} — ${line.formula}${tail}`;
  return line.unitPrice === null
    ? line.item
    : `${line.item} ${smtAmount(line.unitPrice, props.currency)}/${unitOf(line.countUnit)}`;
};
</script>

<template>
  <SectionCard v-model:open="open" foldable data-testid="smt-addons">
    <template #title>추가 작업 · 검사</template>
    <template #meta>{{ addons.selectedLabels.length === 0 ? '고른 작업 없음' : addons.selectedLabels.join(' · ') }}</template>
    <template #actions>
      <span
        class="text-base font-semibold whitespace-nowrap tabular-nums"
        :class="addons.amount === null ? 'text-warning' : ''"
        data-testid="smt-addons-amount"
      >{{ smtAmount(addons.amount, currency) }}</span>
    </template>

    <div class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">작업 선택 및 상세내역</h3>
      <Table data-testid="smt-addons-rows">
        <TableHeader>
          <TableRow>
            <TableHead>작업</TableHead>
            <TableHead>선택</TableHead>
            <TableHead>견적 줄</TableHead>
            <TableHead class="text-right">금액</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="item in addons.items" :key="item.label">
            <TableCell>
              <span class="font-medium">{{ item.label }}</span>
              <span v-if="item.massOnly" class="text-muted-foreground ml-1.5 text-xs">양산 시</span>
              <span v-if="item.note !== null" class="text-muted-foreground block text-xs">{{ item.note }}</span>
            </TableCell>
            <TableCell>
              <Badge :variant="STATE[item.state].variant">{{ STATE[item.state].label }}</Badge>
            </TableCell>
            <TableCell class="text-muted-foreground text-xs">
              <span v-for="line in item.lines" :key="line.code" class="block" :title="line.code">{{ lineText(line) }}</span>
            </TableCell>
            <TableCell class="text-right tabular-nums" :class="item.amount === null ? 'text-warning' : ''">
              {{ item.priced ? smtAmount(item.amount, currency) : '—' }}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
    <p class="text-muted-foreground text-xs">
      고른 작업은 단가 × 세트 수로 계산돼 합계에 듭니다 — smteyes 화면의 "비용은 별도 견적" 문구와 달리 금액이 붙습니다(2026-12-04 실측).
      고른 것은 견적 줄과 머리로 가렸습니다(고객이 고른 목록은 견적서에 오지 않는다). 질소 리플로우 · 지그 제작비는 SMT 조립에 들어 있어 이 카드 금액에서 뺍니다.
    </p>
  </SectionCard>
</template>
