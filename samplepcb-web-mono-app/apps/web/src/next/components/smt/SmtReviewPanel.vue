<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import type { RouteLocationRaw } from 'vue-router';
import { SMT_PART_KIND_LABELS, type AdminSmtTrackPriceType } from '@sp/api-contract';
import { NEXT_PCB_ROUTES } from '@/next/pcb-navigation';
import { NEXT_SMARTBOM_ROUTES } from '@/next/smartbom-navigation';
import { smtCrossQuery } from '@/next/smt-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtAmount } from './smt-format';
import type { SmtReviewDraft } from './smt-review-draft';
import SmtReviewActions from './SmtReviewActions.vue';

// 「견적 확정」 패널 — 분석 결과 아래에 붙어 스크롤을 따라온다(docs/SMARTSMT_INTEGRATION.md §12.21).
// smteyes 오른쪽 패널처럼, 왼쪽 카드에서 추가 작업을 켜고 끄거나 금액을 고치면 여기 합계가 바로 바뀐다.
// 위 「분석 결과」의 금액은 SmartSMT 가 보낸 값 그대로이고, 이 패널이 담당자가 고친 금액으로 다시 계산한 값이다
// (계약 computeSmartsmtSheet — 저장할 때 서버가 같은 계산을 한다). 항목을 하나씩 고치는 표는 [견적서 표]가 연다.
const props = defineProps<{ draft: SmtReviewDraft; currency: string | null }>();
const emit = defineEmits<{ sheet: [] }>();

const money = (value: number): string => smtAmount(value, props.currency);

// 트랙의 금액(§13.8) — PCB · 부품은 그 Case 에서 확정한 값이 여기로 온다. 확정 전이면 그 Case 로 가서 정한다.
const route = useRoute();
const caseTo = (track: AdminSmtTrackPriceType): RouteLocationRaw | null =>
  track.refId === null
    ? null
    : {
        name: track.kind === 'parts' ? NEXT_SMARTBOM_ROUTES.case : NEXT_PCB_ROUTES.case,
        params: { id: String(track.refId) },
        query: smtCrossQuery(route.fullPath),
      };
const trackRows = computed(() =>
  props.draft.tracks.map((track) => ({
    track,
    label: SMT_PART_KIND_LABELS[track.kind],
    to: caseTo(track),
    text:
      track.state === 'confirmed'
        ? track.kind === 'pcb'
          ? `${money(track.amount ?? 0)} (확정가 ${money(track.trackPrice ?? 0)}, 부가세 포함)`
          : money(track.amount ?? 0)
        : track.state === 'pending'
          ? `확정 전 — ${track.kind === 'pcb' ? 'PCB Case' : '스마트 BOM Case'} 에서 가격을 확정해 주세요`
          : '이어진 Case 없음 — 견적서 표에서 직접 넣습니다',
  })),
);
const rows = computed(() => {
  const { base, totals } = props.draft;
  return [
    { key: 'supply', label: '공급가액', before: base.supplyPrice, after: totals.supplyPrice },
    { key: 'vat', label: '부가세', before: base.vat, after: totals.vat },
    { key: 'total', label: '최종합계', before: base.total, after: totals.total },
  ];
});
const stateText = computed(() => {
  if (props.draft.invalidCount > 0) return '숫자가 아닌 입력이 있습니다';
  // 주문된 견적(§13) — 고쳐 볼 수는 있지만 저장되지 않는다.
  if (props.draft.locked) return props.draft.dirty ? '주문된 견적 — 고친 값은 저장되지 않습니다' : '주문된 견적';
  if (props.draft.dirty) return '저장하지 않은 변경이 있습니다';
  return props.draft.editCount === 0 ? '고친 항목 없음' : `고친 항목 ${String(props.draft.editCount)}개`;
});
</script>

<template>
  <SectionCard data-testid="smt-review-panel">
    <template #title>견적 확정</template>
    <template #meta>
      <span class="inline-flex flex-wrap items-center gap-1.5">
        <Badge :variant="draft.status.variant" data-testid="smt-panel-status">{{ draft.status.label }}</Badge>
        <span :class="draft.invalidCount > 0 ? 'text-destructive' : ''" data-testid="smt-panel-state">{{ stateText }}</span>
      </span>
    </template>
    <!-- 띠 자리는 늘 둔다 — SectionCard 는 슬롯이 있는지를 처음 한 번만 본다(나중에 생긴 띠는 그려지지 않는다). -->
    <template #notice>
      <NoticeBand v-if="draft.locked" tone="info" data-testid="smt-panel-locked">
        고객이 이 견적으로 주문했습니다 — 주문 금액이 이 확정에 묶여 있어 고칠 수 없습니다. 바꾸려면 주문을 먼저 취소해 주세요.
      </NoticeBand>
      <NoticeBand v-if="draft.error !== ''" tone="destructive" role="alert">{{ draft.error }}</NoticeBand>
      <NoticeBand v-else-if="draft.notice !== ''" tone="info" role="status" data-testid="smt-panel-notice">{{ draft.notice }}</NoticeBand>
      <NoticeBand v-if="draft.emptyItems.length > 0" tone="warning" data-testid="smt-panel-empty">
        금액이 비어 있는 항목 {{ draft.emptyItems.length }}건 — {{ draft.emptyItems.join(', ') }}. 모두 채워야 확정할 수 있습니다.
      </NoticeBand>
    </template>

    <!-- 트랙의 금액 — PCB · 부품은 그 트랙에서 정한 값이 합계로 들어온다. -->
    <ul v-if="trackRows.length > 0" class="flex flex-col gap-1.5 border-b pb-3 text-sm" data-testid="smt-panel-tracks">
      <li v-for="row in trackRows" :key="row.track.kind" class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5" :data-testid="`smt-track-${row.track.kind}`">
        <span class="w-16 shrink-0 font-medium">{{ row.label }}</span>
        <Badge
          :variant="row.track.state === 'confirmed' ? 'success' : row.track.state === 'pending' ? 'warning' : 'secondary'"
          data-testid="smt-track-state"
        >
          {{ row.track.state === 'confirmed' ? '확정' : row.track.state === 'pending' ? '확정 전' : '연결 없음' }}
        </Badge>
        <RouterLink v-if="row.to !== null" :to="row.to" class="text-primary text-xs font-medium hover:underline" data-testid="smt-track-open">Case 열기</RouterLink>
        <span class="text-muted-foreground w-full text-xs" data-testid="smt-track-text">{{ row.text }}</span>
      </li>
    </ul>

    <dl class="flex flex-col gap-1 text-sm" data-testid="smt-panel-totals">
      <div class="text-muted-foreground flex justify-between gap-3 text-xs">
        <dt />
        <dd class="flex gap-3"><span class="w-24 text-right">SmartSMT</span><span class="w-24 text-right">확정</span></dd>
      </div>
      <div v-for="row in rows" :key="row.key" class="flex items-baseline justify-between gap-3">
        <dt class="text-muted-foreground">{{ row.label }}</dt>
        <dd class="flex gap-3 whitespace-nowrap tabular-nums">
          <span class="text-muted-foreground w-24 text-right">{{ money(row.before) }}</span>
          <span
            class="w-24 text-right"
            :class="[row.key === 'total' ? 'font-semibold' : 'font-medium', draft.totals.complete ? '' : 'text-warning']"
            :data-testid="`smt-panel-${row.key}`"
          >{{ money(row.after) }}</span>
        </dd>
      </div>
    </dl>
    <p v-if="!draft.totals.complete" class="text-muted-foreground text-xs">빈 금액은 0 으로 넣어 계산한 값입니다.</p>

    <div class="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
      <Button variant="outline" size="xs" data-testid="smt-panel-sheet" @click="emit('sheet')">견적서 표</Button>
      <SmtReviewActions :draft="draft" scope="smt-panel" compact />
    </div>
  </SectionCard>
</template>
