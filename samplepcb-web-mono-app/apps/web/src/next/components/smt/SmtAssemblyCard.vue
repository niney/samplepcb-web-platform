<script setup lang="ts">
import { computed } from 'vue';
import { SMARTSMT_ASSEMBLY_SIDES_LABELS, smartsmtLabel } from '@sp/api-contract';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Badge } from '@/next/components/ui/badge';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import type { SmtAmountSum, SmtAssemblyView } from './smt-assembly';
import { smtAmount, smtCount } from './smt-format';
import SmtSourceMark from './SmtSourceMark.vue';

// 「SMT 조립」 카드 — smteyes Order 화면의 SMT 조립 카드("SMT 산출 상세내역")와 같은 표(docs/SMARTSMT_INTEGRATION.md §12.7):
// 부품 실장 비용(분류 표) · 작업 준비 비용 · 소계 넷. 관리자에게 더 보이는 것: 그 밖의 비용의 줄(smteyes 는 "견적 미리보기 확인"),
// IC 처럼 합친 줄의 내역, 피치를 모르는 줄, 견적서로 셀 수 있는 어긋남(릴 연장 · 실장 점수에 수삽 · 사급 없는 사급 컷테이프).
// 이 카드는 보기만 한다(금액 수정 · 확정 화면은 2026-12-04 에 걷어냈다 — §9).
const props = defineProps<{ assembly: SmtAssemblyView; currency: string | null }>();
// 머리(요약 · 금액)만 보이고 [상세보기]로 편다 — smteyes Order 화면의 카드와 같은 모양(docs §12.16). 화면이 v-model:open 으로 한꺼번에 편다.
const open = defineModel<boolean>('open', { default: false });

const money = (value: number | null): string => smtAmount(value, props.currency);
/** 소계 — 미정 줄이 있으면 smteyes 처럼 '확인 필요 N건 + 금액'. */
const sumText = (sum: SmtAmountSum): string =>
  sum.unknown > 0 ? `확인 필요 ${String(sum.unknown)}건 + ${money(sum.known)}` : money(sum.known);
const headText = computed(() => {
  const { sides, pointsPerPcba, sets } = props.assembly;
  return [
    sides === null ? null : smartsmtLabel(SMARTSMT_ASSEMBLY_SIDES_LABELS, sides),
    pointsPerPcba === null ? null : `장당 ${smtCount(pointsPerPcba)}점`,
    sets === null ? null : `${String(sets)}세트`,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
});
const subtotals = computed(() => [
  { key: 'placement', label: '부품 실장 소계', sum: props.assembly.placementSum },
  { key: 'prep', label: '작업 준비 소계', sum: props.assembly.prepSum },
  { key: 'others', label: '그 밖의 비용 소계', sum: props.assembly.othersSum },
  { key: 'total', label: 'SMT 조립 합계', sum: props.assembly.total },
]);
</script>

<template>
  <SectionCard v-model:open="open" foldable data-testid="smt-assembly">
    <template #title>SMT 조립</template>
    <template #meta>부품별 실장 비용 + 작업 준비 비용(수량에 따라 자동 계산)</template>
    <template #actions>
      <Badge v-if="assembly.warnings.length > 0" variant="warning" data-testid="smt-assembly-warn">확인 {{ assembly.warnings.length }}</Badge>
      <span
        class="text-base font-semibold whitespace-nowrap tabular-nums"
        :class="assembly.total.unknown > 0 ? 'text-warning' : ''"
        data-testid="smt-assembly-total"
      >{{ sumText(assembly.total) }}</span>
    </template>
    <template v-if="assembly.warnings.length > 0 || assembly.pitchUnknown !== null" #notice>
      <NoticeBand v-for="(warning, index) in assembly.warnings" :key="index" tone="warning">{{ warning }}</NoticeBand>
      <NoticeBand v-if="assembly.pitchUnknown !== null" tone="muted">
        피치를 모르는 줄({{ assembly.pitchUnknown.items.join(' · ') }})은 표준 단가로 계산했습니다 — 피치 미확인 REF {{ assembly.pitchUnknown.refs.join(', ') }}.
      </NoticeBand>
    </template>

    <p v-if="headText !== ''" class="text-muted-foreground text-xs">{{ headText }}</p>

    <!-- 부품 실장 비용 — smteyes 분류 표 그대로 -->
    <div class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">부품 실장 비용</h3>
      <Table data-testid="smt-assembly-placement">
        <TableHeader>
          <TableRow>
            <TableHead>부품 분류</TableHead>
            <TableHead class="text-right">수량 (BOM)</TableHead>
            <TableHead class="text-right">세트 수량</TableHead>
            <TableHead class="text-right">총 실장 수량</TableHead>
            <TableHead class="text-right">적용 단가/개</TableHead>
            <TableHead class="text-right">금액</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="row in assembly.placement" :key="row.label">
            <TableCell>
              <span class="block font-medium" :title="row.codes.join(' · ')">{{ row.label }}</span>
              <span v-if="row.parts.length > 0" class="text-muted-foreground block text-xs">
                {{ row.parts.map((p) => `${p.item} ${smtCount(p.count)}${p.unit}`).join(' · ') }}
              </span>
            </TableCell>
            <TableCell class="text-right tabular-nums">{{ smtCount(row.count) }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ smtCount(row.sets) }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ smtCount(row.total) }}{{ row.unit }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ row.unitPrice === null ? '—' : money(row.unitPrice) }}</TableCell>
            <TableCell class="text-right font-medium tabular-nums" :class="row.amount === null ? 'text-warning' : ''">
              <SmtSourceMark :sources="row.sources" :currency="currency" class="mr-1.5" />
              {{ row.amount === null ? '확인 필요' : money(row.amount) }}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>

    <!-- 작업 준비 비용 — smteyes 의 세 줄 -->
    <div class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">작업 준비 비용</h3>
      <Table data-testid="smt-assembly-prep">
        <TableHeader>
          <TableRow>
            <TableHead>항목</TableHead>
            <TableHead class="text-right">작업 수량</TableHead>
            <TableHead class="text-right">단가</TableHead>
            <TableHead class="text-right">금액</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="row in assembly.prep" :key="row.code">
            <TableCell class="font-medium" :title="row.code">{{ row.item }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ row.quantity }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ row.unitPrice === null ? '—' : money(row.unitPrice) }}</TableCell>
            <TableCell class="text-right font-medium tabular-nums" :class="row.amount === null ? 'text-warning' : ''">
              <SmtSourceMark :sources="row.sources" :currency="currency" class="mr-1.5" />
              {{ row.amount === null ? '확인 필요' : money(row.amount) }}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>

    <!-- 그 밖의 비용 — smteyes 는 "견적 미리보기 확인"으로 미룬 줄(0원 줄은 뺀다) -->
    <div v-if="assembly.others.length > 0" class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">그 밖의 비용</h3>
      <dl class="grid gap-x-8 text-sm sm:grid-cols-2" data-testid="smt-assembly-others">
        <div v-for="row in assembly.others" :key="row.code" class="flex items-baseline justify-between gap-3 border-b py-1.5">
          <dt class="text-muted-foreground" :title="row.code">{{ row.item }}</dt>
          <dd class="font-medium tabular-nums" :class="row.amount === null ? 'text-warning' : ''">
            <SmtSourceMark :sources="row.sources" :currency="currency" class="mr-1.5" />
            {{ row.amount === null ? '확인 필요' : money(row.amount) }}
          </dd>
        </div>
      </dl>
    </div>

    <!-- 소계 넷 — smteyes 와 같은 이름. 그 밖의 비용 소계는 미정 줄도 센다(smteyes 는 세지 않는다, §12.7). -->
    <dl class="grid gap-x-8 gap-y-1 border-t pt-3 text-sm sm:grid-cols-2 lg:grid-cols-4" data-testid="smt-assembly-sums">
      <div v-for="item in subtotals" :key="item.key" class="flex flex-col">
        <dt class="text-muted-foreground text-xs">{{ item.label }}</dt>
        <dd class="font-semibold tabular-nums" :class="item.sum.unknown > 0 ? 'text-warning' : ''">{{ sumText(item.sum) }}</dd>
      </div>
    </dl>
  </SectionCard>
</template>
