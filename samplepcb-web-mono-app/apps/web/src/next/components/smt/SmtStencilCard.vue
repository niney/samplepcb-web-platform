<script setup lang="ts">
import { computed } from 'vue';
import { SMARTSMT_ASSEMBLY_SIDES_LABELS, SMARTSMT_SUPPLY_LABELS, smartsmtLabel } from '@sp/api-contract';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { Badge } from '@/next/components/ui/badge';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtAmount, smtCount } from './smt-format';
import type { SmtStencilView } from './smt-stencil';
import SmtSourceMark from './SmtSourceMark.vue';

// 「메탈마스크」 카드 — smteyes Order 화면의 메탈마스크 카드와 같은 내용(docs/SMARTSMT_INTEGRATION.md §12.8):
// 머리 "TOP/BOTTOM 2개 · 미적용 (안 시킨 공정)" · 금액, 본문 "재료비" 표 한 줄.
// 관리자에게 더 보이는 것: 조달 · SET 수 · 주문 공정에 있는지 · 요율, 메탈마스크 없이 SMT 를 시킨 주문의 경고.
const props = defineProps<{ stencil: SmtStencilView; currency: string | null }>();
// 머리(요약 · 금액)만 보이고 [상세보기]로 편다 — smteyes Order 화면의 카드와 같은 모양(docs §12.16). 화면이 v-model:open 으로 한꺼번에 편다.
const open = defineModel<boolean>('open', { default: false });

const metaText = computed(() => {
  const { sidesText, sets, formula } = props.stencil;
  const where = [sidesText, sets === null ? null : `${String(sets)}개`].filter((part): part is string => part !== null).join(' ');
  return [where, formula].filter((part) => part !== '').join(' · ');
});
// smteyes 는 수량이 없으면 수량 · 단가를 '—'로 둔다.
const quantityText = computed(() =>
  props.stencil.count === null ? '—' : `${smtCount(props.stencil.count)}${props.stencil.countUnit === '' ? '' : ` ${props.stencil.countUnit}`}`,
);
const unitText = computed(() =>
  props.stencil.count === null || props.stencil.unitPrice === null ? '—' : smtAmount(props.stencil.unitPrice, props.currency),
);
</script>

<template>
  <SectionCard v-model:open="open" foldable data-testid="smt-stencil">
    <template #title>메탈마스크</template>
    <template #meta>{{ metaText }}</template>
    <template #actions>
      <Badge v-if="stencil.warnings.length > 0" variant="warning" data-testid="smt-stencil-warn">확인 {{ stencil.warnings.length }}</Badge>
      <SmtSourceMark :sources="stencil.sources" :currency="currency" />
      <span class="text-base font-semibold whitespace-nowrap tabular-nums" data-testid="smt-stencil-amount">
        {{ smtAmount(stencil.amount, currency) }}
      </span>
    </template>
    <template v-if="stencil.warnings.length > 0" #notice>
      <NoticeBand v-for="(warning, index) in stencil.warnings" :key="index" tone="warning">{{ warning }}</NoticeBand>
    </template>

    <!-- 재료비 — smteyes 표 그대로 -->
    <div class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">재료비</h3>
      <Table data-testid="smt-stencil-row">
        <TableHeader>
          <TableRow>
            <TableHead>부품 분류</TableHead>
            <TableHead>실장 위치</TableHead>
            <TableHead class="text-right">수량</TableHead>
            <TableHead class="text-right">단가/개</TableHead>
            <TableHead class="text-right">금액</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell class="font-medium" :title="stencil.code">{{ stencil.item }}</TableCell>
            <TableCell>{{ stencil.sidesText ?? '—' }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ quantityText }}</TableCell>
            <TableCell class="text-right tabular-nums">{{ unitText }}</TableCell>
            <TableCell class="text-right font-medium tabular-nums">{{ smtAmount(stencil.amount, currency) }}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>

    <!-- 조달 · 주문 공정 · 요율 — 원문과 맞춰 볼 때 -->
    <dl class="text-muted-foreground flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 text-xs" data-testid="smt-stencil-basis">
      <div class="flex gap-1.5">
        <dt>주문 공정</dt>
        <dd class="text-foreground">{{ stencil.ordered ? '메탈마스크 있음' : '메탈마스크 없음' }}</dd>
      </div>
      <div class="flex gap-1.5">
        <dt>조달</dt>
        <dd class="text-foreground" :title="stencil.supply ?? ''">{{ smartsmtLabel(SMARTSMT_SUPPLY_LABELS, stencil.supply, '—') }}</dd>
      </div>
      <div v-if="stencil.sets !== null" class="flex gap-1.5">
        <dt>SET 수</dt>
        <dd class="text-foreground tabular-nums">{{ stencil.sets }}</dd>
      </div>
      <div v-if="stencil.sides !== null" class="flex gap-1.5">
        <dt>실장 면</dt>
        <dd class="text-foreground">{{ smartsmtLabel(SMARTSMT_ASSEMBLY_SIDES_LABELS, stencil.sides) }}</dd>
      </div>
      <div v-if="stencil.rate !== null" class="flex gap-1.5">
        <dt>요율 (SET 당)</dt>
        <dd class="text-foreground tabular-nums">{{ smtAmount(stencil.rate, currency) }}</dd>
      </div>
    </dl>
  </SectionCard>
</template>
