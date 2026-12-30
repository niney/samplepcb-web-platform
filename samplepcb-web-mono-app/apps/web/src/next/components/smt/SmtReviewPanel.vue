<script setup lang="ts">
import { computed } from 'vue';
import { SMT_PART_KIND_LABELS, smtChangedPartsText, type AdminSmtPartType, type AdminSmtTrackPriceType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtAmount } from './smt-format';
import { smtDraftStateText, type SmtReviewDraft } from './smt-review-draft';
import SmtReviewActions from './SmtReviewActions.vue';

// 「견적 확정」 패널 — 분석 결과 아래에 붙어 스크롤을 따라온다(docs/SMARTSMT_INTEGRATION.md §12.21).
// smteyes 오른쪽 패널처럼, 「주요 내용」 팝업에서 추가 작업을 켜고 끄거나 금액을 고치면 여기 합계가 바로 바뀐다.
// 위 「분석 결과」의 금액은 SmartSMT 가 보낸 값 그대로이고, 이 패널이 담당자가 고친 금액으로 다시 계산한 값이다
// (계약 computeSmartsmtSheet — 저장할 때 서버가 같은 계산을 한다). 항목을 하나씩 고치는 표는 [견적서 표]가 연다.
const props = defineProps<{ draft: SmtReviewDraft; currency: string | null }>();
const emit = defineEmits<{ sheet: [] }>();

const money = (value: number): string => smtAmount(value, props.currency);

// 트랙의 금액(§13.8 · §19) — PCB · 메탈마스크 · 부품은 그 Case 에서 확정한 값이 여기로 온다. 메탈마스크는 견적 줄이라 등록 전이어도
// SmartSMT 금액으로 보낼 수 있다(막지 않는다). 확정 전이면 그 Case 로 가서 정한다 —
// 가는 길([Case 열기])은 「주요 내용」의 진행 줄에 하나만 둔다(§18).
const maskText = (track: AdminSmtTrackPriceType): string => {
  if (track.state === 'unlinked') return '이어진 진행 건 없음 — 견적서 표의 금액을 씁니다';
  if (track.state === 'pending') return '공급가 등록 전 — SmartSMT 금액으로 계산합니다(이대로 보낼 수 있습니다)';
  const amount = money(track.amount ?? 0);
  if (track.line !== null && props.draft.isTrackedLine(track.line)) return `${amount} (공급가, 간접비 · 이윤 별도)`;
  return props.draft.locked ? `${amount} — 주문 금액에는 들어가지 않습니다` : `${amount} — 견적서에 메탈마스크 줄이 없습니다`;
};
const trackText = (track: AdminSmtTrackPriceType, stale: AdminSmtPartType | undefined): string => {
  if (stale !== undefined) {
    return stale.changedParts === null
      ? '지금 견적과 다른 진행 건입니다 — 다시 만들어 맞춰 주세요'
      : `${smtChangedPartsText(stale.changedParts.length)} — 다시 만들기나 지금 부품 유지를 골라 주세요`;
  }
  if (track.kind === 'stencil') return maskText(track);
  if (track.state === 'confirmed') {
    const amount = money(track.amount ?? 0);
    return track.kind === 'pcb' ? `${amount} (확정가 ${money(track.trackPrice ?? 0)}, 부가세 포함)` : amount;
  }
  if (track.setMismatch !== null) {
    return `${String(track.setMismatch.caseSets)}세트 기준의 진행 건입니다(견적은 ${String(track.setMismatch.quoteSets)}세트) — 다시 만들어 맞춰 주세요`;
  }
  return track.state === 'pending'
    ? `확정 전 — ${track.kind === 'pcb' ? 'PCB 진행 건' : '스마트 BOM 진행 건'}에서 가격을 확정해 주세요`
    : '이어진 진행 건 없음 — 견적서 표에서 직접 넣습니다';
};
// 메탈마스크의 '등록 전'은 막는 일이 아니다 — 주의색을 쓰지 않는다.
const trackVariant = (track: AdminSmtTrackPriceType): 'success' | 'warning' | 'secondary' =>
  track.state === 'confirmed' ? 'success' : track.state === 'pending' && track.kind !== 'stencil' ? 'warning' : 'secondary';
const trackRows = computed(() =>
  props.draft.tracks.map((track) => {
    const stale = props.draft.staleParts.find((part) => part.kind === track.kind);
    return {
      track,
      label: SMT_PART_KIND_LABELS[track.kind],
      stale: stale !== undefined,
      variant: stale === undefined ? trackVariant(track) : ('warning' as const),
      text: trackText(track, stale),
    };
  }),
);
const rows = computed(() => {
  const { base, totals } = props.draft;
  return [
    { key: 'supply', label: '공급가액', before: base.supplyPrice, after: totals.supplyPrice },
    { key: 'vat', label: '부가세', before: base.vat, after: totals.vat },
    { key: 'total', label: '최종합계', before: base.total, after: totals.total },
  ];
});
const stateText = computed(() => smtDraftStateText(props.draft));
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
      <NoticeBand v-if="draft.setMismatchText !== ''" tone="warning" data-testid="smt-panel-set-mismatch">{{ draft.setMismatchText }}.</NoticeBand>
      <NoticeBand v-if="draft.staleText !== ''" tone="warning" data-testid="smt-panel-stale">{{ draft.staleText }}.</NoticeBand>
      <!-- 막지 않는 주의(§31) — 확정하기 전에 담당자가 보고 정할 것. -->
      <NoticeBand v-if="draft.oldPartsText !== ''" tone="warning" data-testid="smt-panel-old-parts">{{ draft.oldPartsText }}.</NoticeBand>
      <NoticeBand v-if="draft.leadTimeText !== ''" tone="warning" data-testid="smt-panel-lead-time">{{ draft.leadTimeText }}.</NoticeBand>
      <NoticeBand v-if="draft.stencilBoardText !== ''" tone="warning" data-testid="smt-panel-stencil-board">{{ draft.stencilBoardText }}.</NoticeBand>
      <NoticeBand v-if="draft.partsGapText !== ''" :tone="draft.partsGapBlocks ? 'warning' : 'info'" data-testid="smt-panel-parts-gap">
        {{ draft.partsGapText }}.
        <Button v-if="draft.partsGapBlocks" variant="link" size="xs" data-testid="smt-panel-parts-gap-note" @click="emit('sheet')">안내 글 적기</Button>
      </NoticeBand>
      <NoticeBand v-if="draft.emptyItems.length > 0" tone="warning" data-testid="smt-panel-empty">
        금액이 비어 있는 항목 {{ draft.emptyItems.length }}건 — {{ draft.emptyItems.join(', ') }}. 모두 채워야 확정할 수 있습니다.
      </NoticeBand>
    </template>

    <!-- 트랙의 금액 — PCB · 메탈마스크 · 부품은 그 트랙에서 정한 값이 합계로 들어온다. -->
    <ul v-if="trackRows.length > 0" class="flex flex-col gap-1.5 border-b pb-3 text-sm" data-testid="smt-panel-tracks">
      <li v-for="row in trackRows" :key="row.track.kind" class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5" :data-testid="`smt-track-${row.track.kind}`">
        <span class="w-16 shrink-0 font-medium">{{ row.label }}</span>
        <Badge
          :variant="row.variant"
          data-testid="smt-track-state"
        >
          {{ row.stale ? '새 견적과 다름' : row.track.state === 'confirmed' ? '확정' : row.track.state === 'pending' ? '확정 전' : '연결 없음' }}
        </Badge>
        <span class="text-muted-foreground w-full text-xs" data-testid="smt-track-text">{{ row.text }}</span>
      </li>
    </ul>

    <!-- PCB 진행 건에서 고친 사양(§27.3) — 금액과 함께 확정 견적서에 실려 고객 화면에 보인다. -->
    <p v-if="draft.pcbSpecLabels.length > 0" class="text-muted-foreground border-b pb-3 text-xs" data-testid="smt-panel-pcb-spec">
      고친 PCB 사양 — <span class="text-foreground font-medium">{{ draft.pcbSpecLabels.join(' · ') }}</span>.
      {{ draft.review?.status === 'confirmed' ? '고객 화면에도 이 값으로 보입니다.' : '확정하면 고객 화면에도 이 값으로 보입니다.' }}
    </p>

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
