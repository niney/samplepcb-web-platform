<script setup lang="ts">
import { computed } from 'vue';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SmtItemDetail from './SmtItemDetail.vue';
import { smtAmount, smtCount } from './smt-format';
import type { SmtHandSolderRow, SmtHandSolderView } from './smt-handsolder';

// 「수삽」 상세 — smteyes Order 화면의 수삽 카드와 같은 내용(docs/SMARTSMT_INTEGRATION.md §12.9). 「주요 내용」 PCBA 팝업의 탭(§16) —
// 요약 "12 EA · CON1, CON2 외 8종 · 총 Pin 수 402개" · 금액은 줄과 팝업 머리에 있다. 본문은 "수삽 부품" 표(REF · 부품 · 핀 수).
// 부품별 핀 수는 견적서 버전 "14" 부터 온다(POST-01 줄의 pins_by_ref — §12.22). 그 앞 견적서는 '—'. 합(장당 핀 · 세트 · 총 핀)과 계산식은 POST-01 줄에서.
// 금액은 줄의 핀 수로 계산된다 — 부품별 핀 수의 합이 그와 다르면(담당자가 핀 수를 고친 견적서) 알린다. 핀 수를 모르는 부품도.
// 관리자에게 더 보이는 것: spec 에 '표면 실장'이 있는데 수삽으로 잡힌 부품(실견적의 CON1 microSD).
const props = defineProps<{ solder: SmtHandSolderView; currency: string | null }>();

const surfaceRows = computed(() => props.solder.rows.filter((row) => row.surfaceMount));
/** 줄의 핀 수 — 합, 모르는 REF 가 있으면 '모름'. 핀 수 목록이 없는 견적서는 '—'. */
const rowPins = (row: SmtHandSolderRow): string => {
  if (row.pins.length === 0) return '—';
  return row.pinSum === null ? '모름' : smtCount(row.pinSum);
};
/** REF 가 여럿인 줄 — REF 마다의 핀 수. */
const rowPinDetail = (row: SmtHandSolderRow): string | null =>
  row.pins.length < 2 ? null : row.pins.map((entry) => `${entry.ref} ${entry.pins === null ? '모름' : String(entry.pins)}`).join(' · ');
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
  <SmtItemDetail data-testid="smt-handsolder-detail">
    <template #notice>
      <NoticeBand v-if="surfaceRows.length > 0" tone="warning" data-testid="smt-handsolder-surface">
        부품 설명에 '표면 실장'이 있는데 수삽으로 잡혔습니다 — {{ surfaceRows.map((row) => `${row.refsText} ${row.name}`).join(', ') }}. 수삽 핀 · SMT 실장 중 어디에 들지 확인하세요.
      </NoticeBand>
      <NoticeBand v-if="solder.sumMismatch" tone="warning" data-testid="smt-handsolder-mismatch">
        부품별 핀 수의 합 {{ smtCount(solder.listedSum) }}핀이 견적 줄의 {{ smtCount(solder.pinsPerPcba) }}핀과 다릅니다 — 금액은 견적 줄의 핀 수로 계산됐습니다(담당자가 핀 수를 고친 견적서일 수 있습니다).
      </NoticeBand>
      <NoticeBand v-if="solder.unknownRefs.length > 0" tone="warning" data-testid="smt-handsolder-unknown">
        핀 수를 모르는 수삽 부품 {{ solder.unknownRefs.length }}개 — {{ solder.unknownRefs.join(', ') }}.
      </NoticeBand>
    </template>

    <p v-if="pinsText !== null" class="text-muted-foreground text-xs" :title="solder.formula">
      {{ pinsText }} · {{ solder.unitPrice === null ? '—' : smtAmount(solder.unitPrice, currency) }}/핀
    </p>

    <!-- 수삽 부품 — smteyes 표 그대로(REF · 부품 · 핀 수) -->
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
            <TableCell class="font-medium">
              {{ row.name === '' ? '—' : row.name }}
              <span v-if="row.otherMount !== null" class="text-warning block text-xs font-normal">부품 줄의 실장 방식은 {{ row.otherMount }} — 핀 수 목록에만 있습니다</span>
            </TableCell>
            <TableCell class="text-right tabular-nums" :class="row.pins.length === 0 ? 'text-muted-foreground' : row.pinSum === null ? 'text-warning' : 'font-medium'">
              {{ rowPins(row) }}
              <span v-if="rowPinDetail(row) !== null" class="text-muted-foreground block text-xs font-normal">{{ rowPinDetail(row) }}</span>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <p v-if="solder.pinsListed" class="text-muted-foreground text-xs" data-testid="smt-handsolder-pins-note">
        부품별 핀 수는 견적 줄 {{ solder.code }} 의 목록(1세트당 핀 수)입니다 — 합 {{ smtCount(solder.listedSum) }}핀. 금액은 견적 줄의 핀 수로 계산됩니다.
      </p>
      <p v-else class="text-muted-foreground text-xs" data-testid="smt-handsolder-pins-note">
        부품별 핀 수는 견적서 버전 14 부터 옵니다 — 이 견적서에는 없어 합만 보입니다(견적 줄 {{ solder.code }} 의 값).
      </p>
    </div>
    <p v-else class="text-muted-foreground text-sm">이 견적서(판 11 앞)에는 부품 줄이 없어 수삽 부품을 모릅니다 — 견적 줄 {{ solder.code }} 의 합만 보입니다.</p>
  </SmtItemDetail>
</template>
