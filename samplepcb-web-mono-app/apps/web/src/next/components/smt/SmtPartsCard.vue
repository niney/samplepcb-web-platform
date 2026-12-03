<script setup lang="ts">
import { computed } from 'vue';
import {
  SMARTSMT_PART_MATCH_LABELS,
  SMARTSMT_VALUATION_LABELS,
  smartsmtLabel,
} from '@sp/api-contract';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtBlockReasonLabel } from './smt-badges';
import { smtAmount } from './smt-format';
import type { SmtPartsCardView } from './smt-parts';

// 「부품 구매」 카드 — smteyes Order 화면의 부품 구매 카드와 같은 내용(docs/SMARTSMT_INTEGRATION.md §12.6):
// 머리 "141종 · 695개 부품 가격도급 (샘플피씨비 구매) - C1, C2 외 140종" · 금액, 본문 "부품 조달 방식 및 예비품" 표(도급 · 사급 · 예비품).
// 관리자에게 더 보이는 것: 가격 없는 줄(금액에 안 들어 있다 — smteyes 는 표시가 없다), 머리 숫자의 내역(구매 · NC · 제외),
// 부품 검색 결과 건수, 금액 근거(PartsEyes 견적 번호 · 세트 · 부품값 합 · NC 차감 · 환율).
// 부품 줄을 고치는 곳은 견적서 표의 「부품 줄」 — [부품 줄 보기]가 그리로 데려간다.
const props = defineProps<{ parts: SmtPartsCardView }>();
const emit = defineEmits<{ openParts: [] }>();

const won = (value: number | null): string => (value === null ? '—' : smtAmount(Math.round(value), props.parts.currency));

// 사급 — 없으면 smteyes 처럼 '없음'.
const customerText = computed(() => {
  const { lines, refs } = props.parts.customer;
  if (lines === 0) return '없음';
  return refs.length === 0 ? `${String(lines)}종` : `${String(lines)}종 · ${refs.slice(0, 5).join(', ')}${refs.length > 5 ? ' …' : ''}`;
});
const splitText = computed(() => {
  const split = props.parts.split;
  if (split === null) return null;
  const parts = [`구매 ${String(split.buy.lines)}종 · ${String(split.buy.refs)}개`];
  if (split.nc.lines > 0) parts.push(`NC ${String(split.nc.lines)}종 · ${String(split.nc.refs)}개(구매 안 함)`);
  if (split.excluded.lines > 0) parts.push(`검색 제외 ${String(split.excluded.lines)}줄(EXCLUDED — 사지 않음)`);
  return `머리의 ${String(props.parts.total.lines)}종 · ${String(props.parts.total.refs)}개 = ${parts.join(' + ')} — REF 수는 PCBA 한 장분.`;
});
const formText = (form: string): string => (form === 'reel' ? '릴' : form);
// 환율 — 기준 시각(fx_at)이 없으면 그렇다고 적는다(판 13 실견적은 null, §12.2).
const fxText = computed(() => {
  const fx = props.parts.fx;
  if (fx === null) return '';
  const where = [fx.source, fx.at ?? '기준 시각 없음'].filter((part): part is string => part !== null).join(', ');
  return `${fx.currency} ${String(fx.rate)} (${where})`;
});
</script>

<template>
  <SectionCard data-testid="smt-parts-card">
    <template #title>부품 구매</template>
    <template #meta>
      <template v-if="!parts.ordered">이 주문에서 사지 않음 — {{ smtBlockReasonLabel(parts.reason) }}</template>
      <template v-else>{{ parts.total.lines }}종 · {{ parts.total.refs }}개 · 도급 (샘플피씨비 구매)<template v-if="parts.headline !== null"> — {{ parts.headline }}</template></template>
    </template>
    <template v-if="parts.ordered" #actions>
      <span class="flex items-baseline gap-2">
        <span v-if="parts.unpriced.lines > 0" class="text-warning text-xs">가격 없음 {{ parts.unpriced.lines }}종 별도</span>
        <span class="text-base font-semibold whitespace-nowrap tabular-nums" data-testid="smt-parts-card-amount">{{ smtAmount(parts.amount, parts.currency) }}</span>
      </span>
    </template>
    <template v-if="parts.ordered" #notice>
      <NoticeBand v-if="parts.unpriced.lines > 0" tone="warning" data-testid="smt-parts-card-unpriced">
        <span class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            가격이 없는 줄 {{ parts.unpriced.lines }}종({{ parts.unpriced.refs }}개)은 부품 금액에 들어 있지 않습니다<template v-if="parts.unpriced.names.length > 0">
              — {{ parts.unpriced.names.join(', ') }}<template v-if="parts.unpriced.lines > parts.unpriced.names.length"> 외 {{ parts.unpriced.lines - parts.unpriced.names.length }}종</template></template>.
          </span>
          <Button variant="outline" size="xs" data-testid="smt-parts-card-open" @click="emit('openParts')">부품 줄에서 단가 넣기</Button>
        </span>
      </NoticeBand>
      <NoticeBand v-if="splitText !== null" tone="muted">{{ splitText }}</NoticeBand>
    </template>

    <template v-if="parts.ordered" #default>
      <!-- 부품 조달 방식 및 예비품 — smteyes 표 그대로 -->
      <div class="flex flex-col gap-1.5">
        <h3 class="text-muted-foreground text-xs font-medium">부품 조달 방식 및 예비품</h3>
        <Table data-testid="smt-parts-supply">
          <TableHeader>
            <TableRow>
              <TableHead>조달 방식</TableHead>
              <TableHead>설명</TableHead>
              <TableHead class="text-right">금액</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>
                <span class="block font-medium">도급 부품</span>
                <span class="text-muted-foreground block text-xs">샘플피씨비가 구매하여 조립하는 부품</span>
              </TableCell>
              <TableCell class="tabular-nums">{{ parts.total.lines }}종 · {{ parts.total.refs }}개</TableCell>
              <TableCell class="text-right font-medium tabular-nums">{{ smtAmount(parts.amount, parts.currency) }}</TableCell>
            </TableRow>
            <TableRow>
              <TableCell>
                <span class="block font-medium">사급 부품</span>
                <span class="text-muted-foreground block text-xs">고객이 직접 구매 · 보유하여 제공하는 부품</span>
              </TableCell>
              <TableCell>{{ customerText }}</TableCell>
              <TableCell class="text-muted-foreground text-right">구매비 제외 · 조립비 적용</TableCell>
            </TableRow>
            <TableRow>
              <TableCell class="font-medium">예비품</TableCell>
              <TableCell>기본 필요 수량에 추가</TableCell>
              <TableCell class="text-muted-foreground text-right">품목별 산출 후 반영 · 현재 합계 미포함</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <p class="text-muted-foreground text-xs">
          승인 대체품 — 견적서에 칸이 없어 보이지 않습니다(smteyes 화면에만 있다).
        </p>
      </div>

      <!-- 부품 검색 결과 · 금액 근거 — 원문과 맞춰 볼 때 -->
      <dl class="text-muted-foreground flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 text-xs" data-testid="smt-parts-basis">
        <div v-if="parts.matches.length > 0" class="flex gap-1.5">
          <dt>부품 검색</dt>
          <dd class="text-foreground">
            {{ parts.matches.map((m) => `${smartsmtLabel(SMARTSMT_PART_MATCH_LABELS, m.code)} ${String(m.lines)}`).join(' · ') }}
          </dd>
        </div>
        <div class="flex gap-1.5">
          <dt>PartsEyes 견적</dt>
          <dd class="text-foreground font-mono">{{ parts.quoteRef ?? '—' }}</dd>
        </div>
        <div v-if="parts.sets !== null" class="flex gap-1.5">
          <dt>세트</dt>
          <dd class="text-foreground tabular-nums">{{ parts.sets }} × 세트당 {{ won(parts.perSet) }}</dd>
        </div>
        <div v-if="parts.itemsTotal !== null" class="flex gap-1.5">
          <dt>부품값 합</dt>
          <dd class="text-foreground tabular-nums">
            {{ won(parts.itemsTotal) }}<template v-if="parts.ncRemoved !== null"> − NC {{ won(parts.ncRemoved) }}</template>
          </dd>
        </div>
        <div class="flex gap-1.5">
          <dt>배송 · 관리비</dt>
          <dd class="text-foreground tabular-nums">{{ won(parts.shippingFee) }} · {{ won(parts.managementFee) }}</dd>
        </div>
        <div v-if="parts.fx !== null" class="flex gap-1.5">
          <dt>환율</dt>
          <dd class="text-foreground tabular-nums">{{ fxText }}</dd>
        </div>
        <div class="flex gap-1.5">
          <dt>금액 성격</dt>
          <dd class="text-foreground">
            {{ smartsmtLabel(SMARTSMT_VALUATION_LABELS, parts.valuation, '—') }}<template v-if="parts.reason !== null"> · {{ smtBlockReasonLabel(parts.reason) }}</template>
          </dd>
        </div>
        <div v-if="parts.partsForm !== null" class="flex gap-1.5">
          <dt>부품 형태</dt>
          <dd class="text-foreground">{{ formText(parts.partsForm) }}</dd>
        </div>
      </dl>
    </template>
  </SectionCard>
</template>
