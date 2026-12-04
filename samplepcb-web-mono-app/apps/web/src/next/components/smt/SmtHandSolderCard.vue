<script setup lang="ts">
import { computed } from 'vue';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Badge } from '@/next/components/ui/badge';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtAmount, smtCount } from './smt-format';
import type { SmtHandSolderView } from './smt-handsolder';

// 「수삽」 카드 — smteyes Order 화면의 수삽 카드와 같은 내용(docs/SMARTSMT_INTEGRATION.md §12.9):
// 머리 "12 EA · CON1, CON2 외 8종 · 총 Pin 수 402개" · 금액, 본문 "수삽 부품" 표(REF · 부품 · 핀 수).
// 부품별 핀 수는 견적서에 없어 '—' — 합(장당 핀 · 세트 · 총 핀)과 계산식은 POST-01 줄에서.
// 관리자에게 더 보이는 것: spec 에 '표면 실장'이 있는데 수삽으로 잡힌 부품(실견적의 CON1 microSD).
const props = defineProps<{ solder: SmtHandSolderView; currency: string | null }>();
// 머리(요약 · 금액)만 보이고 [상세보기]로 편다 — smteyes Order 화면의 카드와 같은 모양(docs §12.16). 화면이 v-model:open 으로 한꺼번에 편다.
const open = defineModel<boolean>('open', { default: false });

const metaText = computed(() => {
  const { partCount, headline, totalPins } = props.solder;
  return [
    partCount === null ? null : `${String(partCount)} EA`,
    headline,
    totalPins === null ? null : `총 Pin 수 ${smtCount(totalPins)}개`,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
});
const surfaceRows = computed(() => props.solder.rows.filter((row) => row.surfaceMount));
const pinsText = computed(() => {
  const { pinsPerPcba, sets, totalPins, manualPins } = props.solder;
  if (pinsPerPcba === null) return null;
  const source = manualPins === null ? '라이브러리 추정' : '사람이 넣은 값';
  return sets === null || totalPins === null
    ? `장당 ${smtCount(pinsPerPcba)}핀 (${source})`
    : `장당 ${smtCount(pinsPerPcba)}핀 × ${String(sets)}세트 = ${smtCount(totalPins)}핀 (${source})`;
});
</script>

<template>
  <SectionCard v-model:open="open" foldable data-testid="smt-handsolder">
    <template #title>수삽</template>
    <template #meta>{{ metaText }}</template>
    <template #actions>
      <Badge v-if="surfaceRows.length > 0" variant="warning" data-testid="smt-handsolder-warn">확인 {{ surfaceRows.length }}</Badge>
      <span class="text-base font-semibold whitespace-nowrap tabular-nums" data-testid="smt-handsolder-amount">
        {{ smtAmount(solder.amount, currency) }}
      </span>
    </template>
    <template v-if="surfaceRows.length > 0" #notice>
      <NoticeBand tone="warning" data-testid="smt-handsolder-surface">
        부품 설명에 '표면 실장'이 있는데 수삽으로 잡혔습니다 — {{ surfaceRows.map((row) => `${row.refsText} ${row.name}`).join(', ') }}. 수삽 핀 · SMT 실장 중 어디에 들지 확인하세요.
      </NoticeBand>
    </template>

    <p v-if="pinsText !== null" class="text-muted-foreground text-xs" :title="solder.formula">
      {{ pinsText }} · {{ solder.unitPrice === null ? '—' : smtAmount(solder.unitPrice, currency) }}/핀
    </p>

    <!-- 수삽 부품 — smteyes 표 그대로(핀 수는 견적서에 없다) -->
    <div v-if="solder.rows.length > 0" class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">수삽 부품</h3>
      <Table data-testid="smt-handsolder-rows">
        <TableHeader>
          <TableRow>
            <TableHead>REF</TableHead>
            <TableHead>부품</TableHead>
            <TableHead class="text-right">핀 수</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="(row, index) in solder.rows" :key="index">
            <TableCell>
              <span class="block max-w-64 truncate tabular-nums" :title="row.refs.join(', ')">{{ row.refsText }}</span>
            </TableCell>
            <TableCell class="font-medium">{{ row.name === '' ? '—' : row.name }}</TableCell>
            <TableCell class="text-muted-foreground text-right">—</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <p class="text-muted-foreground text-xs">부품별 핀 수는 견적서에 오지 않습니다(smteyes 화면에만 있다) — 위 합은 견적 줄 {{ solder.code }} 의 값입니다.</p>
    </div>
    <p v-else class="text-muted-foreground text-sm">이 견적서(판 11 앞)에는 부품 줄이 없어 수삽 부품을 모릅니다 — 견적 줄 {{ solder.code }} 의 합만 보입니다.</p>
  </SectionCard>
</template>
