<script setup lang="ts">
import { computed } from 'vue';
import {
  SMARTSMT_PCB_PRICE_BASIS_LABELS,
  SMARTSMT_REQUEST_STATUS_LABELS,
  SMARTSMT_VALUATION_LABELS,
  smartsmtLabel,
} from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SmtItemDetail from './SmtItemDetail.vue';
import { smtBlockReasonLabel } from './smt-badges';
import { smtAmount } from './smt-format';
import type { SmtPcbView } from './smt-pcb';

// 「PCB 제작」 상세 — smteyes Order 화면의 PCB 제작 카드와 같은 내용(docs/SMARTSMT_INTEGRATION.md §12.3). 「주요 내용」 PCB 팝업의 본문(§16) —
// 등급 · 장 수 · 요약 · 금액은 줄과 팝업 머리에 있다(smt-order-items.ts). 시킨 주문에만 열린다.
// 본문: 금액의 근거 · 제작 사양 20칸(smteyes 순서) · 거버에서 잰 값(금액이 나온 견적만) · 가격 근거. 관리자가 볼 어긋남(층수 ↔ 측정 구리층 등)은 위 띠로.
// 보기만 한다 — 사양은 PCB 진행 건에서 고친다. 고친 칸에는 「고침」이 붙고 툴팁에 고객이 보낸 값이 있다(반영 금액으로 볼 때, §27.3).
const props = defineProps<{ pcb: SmtPcbView }>();

const SOURCE_TEXT: Readonly<Record<NonNullable<SmtPcbView['specSource']>, string>> = {
  pcb_spec_inputs: '고객이 보낸 사양 (user_edits.pcb_spec_inputs)',
  price_inputs: '가격을 물은 값 (고객 사양이 오지 않음)',
  pcb_spec: '가격에 쓴 값 (header.pcb_spec — 고객 사양이 오지 않음)',
};
const sourceText = computed(() => (props.pcb.specSource === null ? '없음' : SOURCE_TEXT[props.pcb.specSource]));
const sizeText = (w: number | null, h: number | null): string =>
  w === null || h === null ? '—' : `${String(w)} × ${String(h)} mm`;
</script>

<template>
  <SmtItemDetail data-testid="smt-pcb-detail">
    <template #notice>
      <NoticeBand v-for="(warning, index) in pcb.warnings" :key="index" tone="warning">{{ warning }}</NoticeBand>
    </template>

    <!-- 금액의 근거 — 금액이 있으면 장당 · 장 수, 없으면 사유. -->
    <div class="flex flex-col gap-1 text-sm">
      <p v-if="pcb.amount !== null" class="tabular-nums">
        장당 {{ smtAmount(pcb.unitPrice, pcb.currency) }} × {{ pcb.qty ?? '—' }}장
        <span class="text-muted-foreground">· {{ smartsmtLabel(SMARTSMT_VALUATION_LABELS, pcb.valuation) }}</span>
      </p>
      <p v-else class="text-muted-foreground">
        {{ smtBlockReasonLabel(pcb.reason) }}. PCB 금액은 합계에 들어 있지 않습니다.
      </p>
      <p v-if="pcb.qtyBasis !== null" class="text-muted-foreground text-xs" title="header.quantities">{{ pcb.qtyBasis }}</p>
    </div>

    <!-- 제작 사양 — smteyes 카드와 같은 이름 · 순서(2열). 이름 위에 견적서의 칸 이름 · 받은 값. -->
    <div v-if="pcb.spec.length > 0" class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">PCB 제작 사양</h3>
      <dl class="grid gap-x-8 text-sm sm:grid-cols-2" data-testid="smt-pcb-spec">
        <div v-for="field in pcb.spec" :key="field.key" class="flex min-w-0 items-baseline justify-between gap-3 border-b py-1.5">
          <dt class="text-muted-foreground shrink-0" :title="`${field.key}: ${field.raw}`">{{ field.label }}</dt>
          <dd class="flex min-w-0 items-center justify-end gap-1.5 font-medium tabular-nums">
            <Badge v-if="field.sent !== null" variant="info" :title="`고객이 보낸 값 ${field.sent}`" data-testid="smt-pcb-spec-edited">고침</Badge>
            <span class="truncate" :title="field.value">{{ field.value }}</span>
          </dd>
        </div>
      </dl>
    </div>
    <p v-else class="text-muted-foreground text-sm">견적서에 PCB 사양이 오지 않았습니다.</p>

    <!-- 거버에서 잰 값 — GerberEye 가 금액을 냈을 때만 온다(Advance 처럼 값을 안 내면 없다). -->
    <div v-if="pcb.measured !== null" class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">거버에서 잰 값</h3>
      <dl class="flex flex-wrap gap-x-8 gap-y-1 text-sm" data-testid="smt-pcb-measured">
        <div class="flex gap-2">
          <dt class="text-muted-foreground" title="detail.width_mm · height_mm">크기</dt>
          <dd class="font-medium tabular-nums">{{ sizeText(pcb.measured.widthMm, pcb.measured.heightMm) }}</dd>
        </div>
        <div class="flex gap-2">
          <dt class="text-muted-foreground" title="detail.copper_count">구리층</dt>
          <dd class="font-medium tabular-nums">{{ pcb.measured.copperCount ?? '—' }}</dd>
        </div>
        <div v-if="pcb.measured.sizeUnconfirmed !== null" class="flex gap-2">
          <dt class="text-muted-foreground" :title="`detail.size_unconfirmed · size_source ${pcb.measured.sizeSource ?? '—'}`">보드 크기</dt>
          <dd class="font-medium">{{ pcb.measured.sizeUnconfirmed ? '미확정' : '확정' }}</dd>
        </div>
      </dl>
    </div>

    <!-- 가격 근거 · 사양 출처 · 제조 파일 — 원문과 맞춰 볼 때 -->
    <dl class="text-muted-foreground flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 text-xs">
      <div class="flex gap-1.5">
        <dt>가격을 물은 사양</dt>
        <dd class="text-foreground" :title="pcb.priceBasis ?? ''">{{ smartsmtLabel(SMARTSMT_PCB_PRICE_BASIS_LABELS, pcb.priceBasis, '—') }}</dd>
      </div>
      <div class="flex gap-1.5">
        <dt>GerberEye 요청</dt>
        <dd class="text-foreground" :title="pcb.requestStatus ?? ''">{{ smartsmtLabel(SMARTSMT_REQUEST_STATUS_LABELS, pcb.requestStatus, '—') }}</dd>
      </div>
      <div class="flex gap-1.5">
        <dt>사양 출처</dt>
        <dd class="text-foreground">{{ sourceText }}</dd>
      </div>
      <div v-if="pcb.gerberFile !== null" class="flex min-w-0 gap-1.5">
        <dt>제조 파일</dt>
        <dd class="text-foreground truncate font-mono" :title="pcb.gerberFile">{{ pcb.gerberFile }}</dd>
      </div>
    </dl>
  </SmtItemDetail>
</template>
