<script setup lang="ts">
import { computed } from 'vue';
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon } from '@lucide/vue';
import { Badge } from '@/next/components/ui/badge';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import type { SmtAnalysisView, SmtCheckGroup, SmtSummaryRow } from './smt-analysis';
import { smtAmount } from './smt-format';

// 「분석 결과」 카드 — smteyes Order 화면 오른쪽 패널(주문 정보 · 확인 필요 탭)을 두 칸으로(docs/SMARTSMT_INTEGRATION.md §12.11).
// 주문 정보는 smteyes 줄에 수삽 · 배송 · 간접비 · 기업이윤을 더해 줄의 합이 공급가액이 되게 보인다(smt-analysis.ts).
// 확인 필요는 PCB · BOM · SMT 확인 — SMT 확인은 견적서의 문서 확인 목록(checks)이다. 이 카드는 보기만 한다.
const props = defineProps<{ analysis: SmtAnalysisView; currency: string | null }>();

const money = (value: number | null): string => smtAmount(value, props.currency);

/** 줄의 금액 — 금액이 없으면 덧말(담당자 견적 · 미정 · 안 시킴), 금액 없는 줄이 섞이면 smteyes 처럼 '미정 +금액'. */
const rowText = (row: SmtSummaryRow): string => {
  if (row.amount === null) return row.note ?? '—';
  if (row.unknown === 0) return money(row.amount);
  return row.amount === 0 ? '미정' : `미정 +${money(row.amount)}`;
};
const rowSide = (row: SmtSummaryRow): string | null => {
  if (row.amount === null) return null;
  if (row.unknown > 0) return `금액 없는 줄 ${String(row.unknown)}건`;
  return row.note;
};
const rowTone = (row: SmtSummaryRow): string => {
  if (row.amount === null) return row.note === '안 시킴' ? 'text-muted-foreground' : 'text-warning';
  return row.unknown > 0 ? 'text-warning' : '';
};

const totals = computed(() => {
  const { supply, vat, total } = props.analysis;
  return [
    { key: 'supply', label: '공급가액', value: supply },
    { key: 'vat', label: '부가세', value: vat },
    { key: 'total', label: '최종합계', value: total },
  ];
});
const mismatch = computed(() => {
  const { supply, rowsSum } = props.analysis;
  return supply !== null && supply !== rowsSum
    ? `줄의 합 ${money(rowsSum)}이 공급가액 ${money(supply)}과 다릅니다 — 견적서의 칸 구성이 바뀌었을 수 있습니다. 아래 견적서 표에서 확인하세요.`
    : null;
});
const issueGroups = computed(() => props.analysis.groups.filter((group) => group.issues > 0));
const metaText = computed(() => {
  const groups = issueGroups.value;
  if (groups.length === 0) return '확인할 것 없음';
  const issues = groups.reduce((sum, group) => sum + group.issues, 0);
  return `확인 필요 ${String(groups.length)}곳 · ${String(issues)}건`;
});

/**
 * 묶음 끝의 한 줄 — SMT 는 문서 확인 목록(checks)에 걸린 것이 없으면 smteyes 문구 그대로(우리가 더 보인 항목과 따로),
 * checks 가 없는 견적서(판 12 앞)는 그렇다고. PCB · BOM 은 항목이 하나도 없을 때만 "확인할 것 없음".
 */
const okText = (group: SmtCheckGroup): { text: string; tone: 'ok' | 'info' } | null => {
  if (group.key === 'SMT') {
    if (group.checksClean === null) return { text: '문서 확인 목록(checks)이 없는 견적서입니다(판 12 부터 옴).', tone: 'info' };
    return group.checksClean ? { text: '오류 없음. 정상 — SMT 내용 분석 결과 발견된 이상이 없습니다.', tone: 'ok' } : null;
  }
  return group.items.length === 0 ? { text: '확인할 것 없음', tone: 'ok' } : null;
};
const groupViews = computed(() => props.analysis.groups.map((group) => ({ ...group, end: okText(group) })));

// smteyes 패널 아래 안내 세 줄(고객이 보는 글 그대로).
const CUSTOMER_NOTES = [
  'AI로 산출한 가견적입니다.',
  '예비품 비용 · 미확정 비용 별도입니다.',
  '확인이 필요한 항목이 있어도 견적을 요청할 수 있습니다.',
] as const;
</script>

<template>
  <SectionCard data-testid="smt-analysis">
    <template #title>분석 결과</template>
    <template #meta>{{ metaText }}</template>
    <template v-if="mismatch !== null" #notice>
      <NoticeBand tone="warning">{{ mismatch }}</NoticeBand>
    </template>

    <div class="grid gap-6 lg:grid-cols-2">
      <section class="flex flex-col gap-2" data-testid="smt-analysis-order">
        <h3 class="text-muted-foreground text-xs font-medium">주문 정보</h3>
        <dl class="flex flex-col text-sm">
          <div
            v-for="row in analysis.rows"
            :key="row.key"
            class="flex items-baseline justify-between gap-3 border-b py-1.5"
            :title="row.source"
          >
            <dt>{{ row.label }}</dt>
            <dd class="text-right whitespace-nowrap tabular-nums">
              <span class="font-medium" :class="rowTone(row)">{{ rowText(row) }}</span>
              <span v-if="rowSide(row) !== null" class="text-muted-foreground block text-xs">{{ rowSide(row) }}</span>
            </dd>
          </div>
        </dl>
        <dl class="flex flex-col gap-1 text-sm" data-testid="smt-analysis-totals">
          <div v-for="cost in totals" :key="cost.key" class="flex items-baseline justify-between gap-3">
            <dt class="text-muted-foreground">
              {{ cost.label }}
              <span v-if="analysis.estimated" class="text-xs">(추정)</span>
            </dt>
            <dd
              class="whitespace-nowrap tabular-nums"
              :class="[cost.key === 'total' ? 'text-base font-semibold' : 'font-medium', cost.value === null ? 'text-warning' : '']"
            >
              {{ money(cost.value) }}
            </dd>
          </div>
        </dl>
        <p class="text-muted-foreground text-xs">
          smteyes 는 수삽을 「추가 작업 · 검사」로 보이고 배송 · 간접비 · 기업이윤 줄이 없습니다 — 여기서는 나눠 보여 줄의 합이 공급가액입니다.
        </p>
        <ul class="text-muted-foreground text-xs">
          <li v-for="note in CUSTOMER_NOTES" :key="note">· {{ note }}</li>
        </ul>
      </section>

      <section class="flex flex-col gap-3" data-testid="smt-analysis-checks">
        <h3 class="text-muted-foreground text-xs font-medium">확인 필요</h3>
        <div v-for="group in groupViews" :key="group.key" class="flex flex-col gap-1" :data-testid="`smt-analysis-${group.key}`">
          <h4 class="flex items-center gap-1.5 text-sm font-medium">
            {{ group.title }}
            <Badge v-if="group.issues > 0" variant="warning">{{ group.issues }}건</Badge>
          </h4>
          <ul class="flex flex-col gap-1 text-sm">
            <li v-for="item in group.items" :key="item.key" class="flex items-start gap-1.5" :title="item.title">
              <TriangleAlertIcon v-if="item.tone === 'warn'" class="text-warning mt-0.5 size-3.5 shrink-0" />
              <InfoIcon v-else-if="item.tone === 'info'" class="text-info mt-0.5 size-3.5 shrink-0" />
              <CircleCheckIcon v-else class="text-success mt-0.5 size-3.5 shrink-0" />
              <span class="min-w-0">
                {{ item.label }}
                <span v-if="item.value !== ''" class="font-medium tabular-nums">— {{ item.value }}</span>
              </span>
            </li>
          </ul>
          <p v-if="group.end !== null" class="text-muted-foreground flex items-start gap-1.5 text-sm">
            <InfoIcon v-if="group.end.tone === 'info'" class="text-info mt-0.5 size-3.5 shrink-0" />
            <CircleCheckIcon v-else class="text-success mt-0.5 size-3.5 shrink-0" />
            {{ group.end.text }}
          </p>
        </div>
      </section>
    </div>
  </SectionCard>
</template>
