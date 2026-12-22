<script setup lang="ts">
import { computed } from 'vue';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import SectionCard from '@/next/components/common/SectionCard.vue';
import CustomerShipDialog from '@/next/components/pcb/CustomerShipDialog.vue';
import SmtAddonsDetail from './SmtAddonsDetail.vue';
import SmtAssemblyDetail from './SmtAssemblyDetail.vue';
import SmtGroupProgress from './SmtGroupProgress.vue';
import SmtHandSolderDetail from './SmtHandSolderDetail.vue';
import SmtNcDetail from './SmtNcDetail.vue';
import SmtOrderItemDialog from './SmtOrderItemDialog.vue';
import SmtPartsDetail from './SmtPartsDetail.vue';
import SmtPcbDetail from './SmtPcbDetail.vue';
import SmtSourceMark from './SmtSourceMark.vue';
import SmtStencilDetail from './SmtStencilDetail.vue';
import { useSmtAddonPicks } from './smt-addon-picks';
import type { SmtAddonsView } from './smt-addons';
import type { SmtAssemblyView } from './smt-assembly';
import { useSmtFulfillment, type SmtFulfillmentSource } from './smt-fulfillment';
import type { SmtHandSolderView } from './smt-handsolder';
import type { SmtNcView } from './smt-nc';
import { readSmtOrderGroups, type SmtAmountTone, type SmtOrderItemKey } from './smt-order-items';
import type { SmtPartsBomLine, SmtPartsBomView, SmtPartsCardView, SmtPartsPriceImport } from './smt-parts';
import type { SmtPcbView } from './smt-pcb';
import type { SmtReviewDraft } from './smt-review-draft';
import type { SmtStencilView } from './smt-stencil';

// 「주요 내용」 — 받은 견적서를 예상 견적과 같은 네 묶음(PCB · PARTS · 메탈마스크 · PCBA)의 표로 보인다(docs/SMARTSMT_INTEGRATION.md §16).
// 줄에는 요약 · 금액 · 확인 건수 — 팝업을 열지 않아도 볼 것이 있는지 안다. [상세보기]는 그 묶음의 팝업을 그 항목의 탭으로 연다.
// 묶음 머리에는 진행 줄(SmtGroupProgress, §18)이 함께 선다 — 금액 · 내용은 항목 줄이, 어디까지 왔고 무엇을 할 차례인지는 진행 줄이 말한다.
// [Case 열기]는 묶음에 하나(진행 줄), [상세보기]는 항목마다 하나다.
// 팝업 안에서 고치는 것(추가 작업의 체크 · 금액, BOM 단가 가져오기)은 견적 확정의 입력(draft)이라 닫아도 남는다.
const props = defineProps<{
  pcb: SmtPcbView | null;
  parts: SmtPartsCardView | null;
  bom: SmtPartsBomView | null;
  nc: SmtNcView | null;
  stencil: SmtStencilView | null;
  assembly: SmtAssemblyView | null;
  handSolder: SmtHandSolderView | null;
  addons: SmtAddonsView | null;
  priceImport: SmtPartsPriceImport | null;
  currency: string | null;
  draft: SmtReviewDraft;
  /** 진행 줄의 바탕 — 의뢰의 파트 · 조립. 보일 것이 없으면 null(진행 줄을 그리지 않는다). */
  progress: SmtFulfillmentSource | null;
  /** 바뀌면(다른 견적으로 옮김) 추가 작업의 임시 표시를 지운다. */
  resetKey: number | null;
  /** SmartSMT 원본으로 볼 때 — 금액을 고치지 못한다(진행 줄은 의뢰의 것이라 그대로 움직인다). */
  readonly: boolean;
  /** [후보·근거]를 눌러 후보 서랍을 여는 중인 BOM 행. */
  candidatePending: string | null;
}>();
const emit = defineEmits<{ candidates: [line: SmtPartsBomLine]; review: []; import: []; lines: [] }>();
/** 열린 팝업의 항목 — 화면이 쥔다(다른 자리로 옮겨 갈 때 닫는다). */
const open = defineModel<SmtOrderItemKey | null>('open', { default: null });

const fulfillment = useSmtFulfillment(() => props.progress);
const groups = computed(() =>
  readSmtOrderGroups({
    pcb: props.pcb,
    parts: props.parts,
    bom: props.bom,
    nc: props.nc,
    stencil: props.stencil,
    assembly: props.assembly,
    handSolder: props.handSolder,
    addons: props.addons,
    currency: props.currency,
    progressGroups: fulfillment.groups,
  }),
);
const picks = useSmtAddonPicks(() => props.resetKey);

// 열린 팝업의 묶음 — 그 묶음에서 자세히 볼 수 있는 항목이 탭이 된다.
const dialogGroup = computed(() => {
  const key = open.value;
  const group = groups.value.find((entry) => entry.items.some((item) => item.key === key && item.detail));
  return group === undefined ? null : { ...group, items: group.items.filter((item) => item.detail) };
});
// 확정 금액을 바꿀 수 있는 팝업만 아래에 확정 합계를 둔다 — 추가 작업이 있는 PCBA, BOM 단가를 가져올 수 있는 PARTS.
const editable = computed(() => {
  if (props.draft.allRows.length === 0) return false;
  if (dialogGroup.value?.key === 'pcba') return props.addons !== null;
  return dialogGroup.value?.key === 'parts' && props.priceImport?.linked === true;
});

const TONE: Readonly<Record<SmtAmountTone, string>> = { normal: '', warning: 'text-warning', muted: 'text-muted-foreground' };
</script>

<template>
  <SectionCard title="주요 내용" flush data-testid="smt-order-items">
    <template #meta>
      <span v-if="fulfillment.countText !== ''" class="text-foreground" data-testid="smt-fulfillment-count">{{ fulfillment.countText }}</span>
      <template v-if="fulfillment.countText !== ''"> — </template>간접비 · 기업이윤 · 배송은 「분석 결과」에 있습니다
    </template>
    <section
      v-for="group in groups"
      :key="group.key"
      class="border-t first:border-t-0"
      :aria-label="group.label"
      :data-testid="`smt-group-${group.key}`"
    >
      <header class="bg-muted/50 flex flex-col gap-1.5 px-4 py-2">
        <div class="flex items-center gap-3">
          <h3 class="min-w-0 flex-1 text-sm font-semibold">{{ group.label }}</h3>
          <span
            class="text-right text-base font-semibold whitespace-nowrap tabular-nums"
            :class="TONE[group.tone]"
            :data-testid="`smt-group-${group.key}-amount`"
          >{{ group.amountText }}</span>
          <span class="w-18 shrink-0" aria-hidden="true" />
        </div>
        <SmtGroupProgress :group="group.key" :progress="fulfillment" />
      </header>
      <ul v-if="group.items.length > 0" class="divide-y">
        <li v-for="item in group.items" :key="item.key" class="flex items-center gap-3 px-4 py-2.5" :data-testid="item.testId">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span class="text-sm font-medium">{{ item.title }}</span>
              <Badge v-if="item.kind !== null" variant="secondary" title="pcb_spec_inputs.currentKind">{{ item.kind }}</Badge>
              <Badge v-if="item.warnCount > 0" variant="warning" :data-testid="`${item.testId}-warn`">확인 {{ item.warnCount }}</Badge>
              <Badge v-for="note in item.notes" :key="note.testId" :variant="note.tone" :data-testid="note.testId">{{ note.text }}</Badge>
              <SmtSourceMark :sources="item.sources" :currency="item.currency" :track-label="item.trackLabel" />
            </div>
            <p v-if="item.meta !== ''" class="text-muted-foreground text-xs break-words">{{ item.meta }}</p>
          </div>
          <span
            class="text-right text-sm font-medium whitespace-nowrap tabular-nums"
            :class="TONE[item.tone]"
            :data-testid="`${item.testId}-amount`"
          >{{ item.amountText }}</span>
          <span class="flex w-18 shrink-0 justify-end">
            <Button
              v-if="item.detail"
              variant="outline"
              size="xs"
              aria-haspopup="dialog"
              :aria-label="`${item.title} 상세보기`"
              :data-testid="`${item.testId}-open`"
              @click="open = item.key"
            >
              상세보기
            </Button>
          </span>
        </li>
      </ul>
    </section>

    <SmtOrderItemDialog
      v-if="dialogGroup !== null && open !== null"
      v-model:current="open"
      :label="dialogGroup.label"
      :items="dialogGroup.items"
      :draft="draft"
      :currency="currency"
      :editable="editable"
      :readonly="readonly"
      @close="open = null"
    >
      <SmtPcbDetail v-if="open === 'pcb' && pcb !== null" :pcb="pcb" />
      <SmtPartsDetail
        v-else-if="open === 'parts' && parts !== null && bom !== null"
        :parts="parts"
        :bom="bom"
        :price-import="readonly ? null : priceImport"
        :candidate-pending="candidatePending"
        @candidates="(line) => emit('candidates', line)"
        @review="emit('review')"
        @import="emit('import')"
        @lines="emit('lines')"
      />
      <SmtNcDetail v-else-if="open === 'nc' && nc !== null" :nc="nc" />
      <SmtStencilDetail v-else-if="open === 'stencil' && stencil !== null" :stencil="stencil" :currency="currency" />
      <SmtAssemblyDetail v-else-if="open === 'assembly' && assembly !== null" :assembly="assembly" :currency="currency" />
      <SmtHandSolderDetail v-else-if="open === 'handSolder' && handSolder !== null" :solder="handSolder" :currency="currency" />
      <SmtAddonsDetail
        v-else-if="open === 'addons' && addons !== null"
        :addons="addons"
        :currency="currency"
        :draft="draft"
        :picks="picks"
        :readonly="readonly"
      />
    </SmtOrderItemDialog>

    <CustomerShipDialog
      :od-id="fulfillment.shipOdId"
      :incomplete-receipt="false"
      :customer-label="fulfillment.customerLabel"
      :project-name="fulfillment.projectName"
      :held="fulfillment.heldText"
      @close="fulfillment.closeShip()"
    />
  </SectionCard>
</template>
