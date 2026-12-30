<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ArrowRightIcon, ChevronDownIcon, ChevronUpIcon, Undo2Icon } from '@lucide/vue';
import { SMT_SUPPLIED_STATUS_LABELS, type AdminSmtPoDetailType, type AdminSmtSuppliedType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtAmount } from './smt-format';
import { useSmtFulfillment, type SmtFulfillmentSource } from './smt-fulfillment';
import type { SmtOrderGroup } from './smt-order-items';
import SmtPoSale from './SmtPoSale.vue';
import { readSmtPoTableRows, smtPoCountText, smtPoDueTitle, smtPoMissingText, smtPoTotals, type SmtPoMaterialKind, type SmtPoTableRow } from './smt-po-detail';

// 발주 현황 — 의뢰 하나의 자재(PCB · 부품 · 메탈마스크)를 한 표로(docs/SMARTSMT_INTEGRATION.md §21).
// 업체 · 발주일 · 납기 · EQ · 입고일 · 발주가와 판매가가 한 줄에 선다. 부품은 업체별 발주서를 펴 보인다.
//
// 발주 · EQ 승인 · 구매 확인은 그 Case 에서 한다. 여기서 하는 것은 Case 만들기와, 시킨 메탈마스크 · Case 없는 PCB(§34.4)를 만들지 않기로 하는
// [받지 않음…](발주 대신 하는 결정)뿐이다. 자재의 입고는 「선적·입고」 탭(SmtLogisticsTable, §22), 생산과 배송은 「생산·납품」 탭(SmtProductionCard, §23)에서 적는다 — 같은 단추를 두 탭에 두지 않는다.
const props = defineProps<{
  detail: AdminSmtPoDetailType;
  /** 묶음마다의 판매가(공급가) — 「주요 내용」과 같은 합. */
  sales: readonly SmtOrderGroup[];
  /** 견적서의 통화 — 판매가 합계에 쓴다(발주가는 늘 원화 환산이다). */
  currency: string | null;
  /** 메탈마스크 제작 사양 — Case 가 없을 때 무엇을 만들지 적는다. */
  stencilNote: string;
  /** 파트 · 생산의 진행 — 읽지 못했으면 null(Case 로 가는 단추만 남는다). */
  progress: SmtFulfillmentSource | null;
}>();
const emit = defineEmits<{ eq: []; logistics: []; workOrder: [] }>();

const route = useRoute();
const fulfillment = useSmtFulfillment(() => props.progress);

/** 업체가 없는 줄의 설명 — 받지 않기로 적었으면 그 사유, 메탈마스크는 무엇을 만들지, 나머지는 왜 Case 가 없는지. */
const noteOf = (kind: SmtPoMaterialKind): string => {
  const part = fulfillment.partOf(kind);
  if (part?.supplied != null && part.supplied.status !== 'waiting') return part.supplied.note ?? '';
  if (kind === 'stencil' && props.stencilNote !== '') return props.stencilNote;
  if (part === null) return '';
  if (part.to !== null) return '';
  return part.reason;
};
const suppliedOf = (kind: SmtPoMaterialKind): AdminSmtSuppliedType | null => fulfillment.partOf(kind)?.supplied ?? null;

const rows = computed(() =>
  readSmtPoTableRows({ detail: props.detail, sales: props.sales, noteOf, suppliedOf, currentFullPath: route.fullPath }),
);
const totals = computed(() => smtPoTotals(rows.value));
const countText = computed(() => smtPoCountText(rows.value));
const closed = computed(() => props.detail.item.bucket === 'closed');
/** 사지 않았거나 모자란 부품 — 자재 검수에서 처음 알게 되면 늦다(§23.6). */
const missing = computed(() => smtPoMissingText(props.progress?.assembly ?? null, rows.value));

/** 그 줄에서 할 수 있는 일 — 시킨 메탈마스크 · Case 없는 PCB 만 여기서 적는다(만들지 않기로 했을 때). 사급과 입고는 「선적·입고」 탭이다. */
const controlsOf = (entry: SmtPoTableRow) => {
  const part = fulfillment.partOf(entry.kind);
  const supplied = part?.supplied ?? null;
  const editable = fulfillment.suppliedEditable && supplied?.reason === 'in_house';
  return {
    supplied,
    waive: editable && supplied.status === 'waiting' && supplied.waivable,
    undo: editable && supplied.status === 'waived',
    /** Case 없이 들이는 메탈마스크 · PCB — 들어오면 「선적·입고」에서 적는다. */
    toReceive: editable && supplied.status === 'waiting' && !supplied.tracked,
    create: part !== null && part.part.refId === null && part.part.creatable,
    /** 만들지 말지를 담당자에게 맡긴 파트(제작 규격 STENCIL 의 PCB) — 만들기를 권하지 않는다. */
    held: part !== null && part.part.holdReason !== null,
    // 기록이 Case 보다 앞서는 메탈마스크(받지 않음)도 Case 가 남아 있으면 그리로 간다.
    caseTo: entry.row.refId === null ? (part?.to ?? null) : entry.action.confirmOnly ? (part?.to ?? null) : entry.action.to,
  };
};
const tableRows = computed(() => rows.value.map((entry) => ({ ...entry, controls: controlsOf(entry) })));
/** 부품을 시켰지만 일부는 고객이 보낸다 — 부품 줄 아래에 따로 선다. */
const extras = computed(() => fulfillment.extraOf('parts'));

const linesOpen = ref(true);
const won = (value: number | null): string => (value === null ? '—' : smtAmount(value, 'KRW'));
</script>

<template>
  <SectionCard title="발주 현황" flush data-testid="smt-po-table">
    <template #meta>
      <span class="text-foreground" data-testid="smt-po-count">{{ countText }}</span><template v-if="countText !== ''"> — </template>금액은 부가세 별도
    </template>
    <template #notice>
      <NoticeBand v-if="fulfillment.error !== null" tone="destructive" role="alert" data-testid="smt-po-error">{{ fulfillment.error.text }}</NoticeBand>
      <NoticeBand v-if="missing !== ''" tone="warning" data-testid="smt-po-missing">
        {{ missing }}이 있습니다 — 더 발주하거나, 보유 재고를 쓰면 작업지시서에 사유를 적어 주세요
        <Button variant="link" size="xs" data-testid="smt-po-missing-open" @click="emit('workOrder')">작업지시서 보기</Button>
      </NoticeBand>
    </template>
    <!-- 열 폭 — 1440 화면(본문 1152px)에서도 단추까지 한눈에 들어오게 잡고, 넓으면 EQ 와 단추 칸을 늘린다. -->
    <Table class="min-w-[1090px] table-fixed">
      <colgroup>
        <col class="w-[92px]">
        <col class="w-[134px]">
        <col>
        <col class="w-[62px]">
        <col class="w-[74px]">
        <col class="w-[118px] 2xl:w-[208px]">
        <col class="w-[88px]">
        <col class="w-[96px]">
        <col class="w-[104px]">
        <col class="w-[190px] 2xl:w-[262px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>항목</TableHead>
          <TableHead>진행</TableHead>
          <TableHead>업체 · 발주서</TableHead>
          <TableHead>발주일</TableHead>
          <TableHead>업체 납기</TableHead>
          <TableHead>EQ · 확인</TableHead>
          <TableHead>입고</TableHead>
          <TableHead class="text-right">발주가</TableHead>
          <TableHead class="text-right">판매가</TableHead>
          <TableHead><span class="sr-only">할 일</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <template v-for="entry in tableRows" :key="entry.kind">
          <TableRow :data-testid="`smt-po-line-${entry.kind}`" :data-state-code="entry.row.state">
            <TableCell>
              <span class="font-medium">{{ entry.label }}</span>
            </TableCell>
            <TableCell>
              <Badge :variant="entry.state.variant" data-testid="smt-po-line-state">{{ entry.state.label }}</Badge>
            </TableCell>
            <TableCell>
              <span class="flex min-w-0 items-center gap-1.5" data-testid="smt-po-line-partner">
                <span class="min-w-0 truncate" :class="entry.partnerMuted ? 'text-muted-foreground' : ''" :title="entry.partner">{{ entry.partner === '' ? '—' : entry.partner }}</span>
                <span v-if="entry.poNo !== ''" class="text-muted-foreground shrink-0 text-xs tabular-nums">{{ entry.poNo }}</span>
                <Button v-if="entry.lines.length > 0" variant="ghost" size="xs" :aria-expanded="linesOpen" data-testid="smt-po-lines-toggle" @click="linesOpen = !linesOpen">
                  {{ linesOpen ? '접기' : '업체별' }}
                  <ChevronUpIcon v-if="linesOpen" />
                  <ChevronDownIcon v-else />
                </Button>
              </span>
            </TableCell>
            <TableCell><span class="tabular-nums">{{ entry.issuedAt }}</span></TableCell>
            <TableCell>
              <span class="tabular-nums" :class="entry.row.overdue && !closed ? 'text-destructive font-semibold' : ''" :title="smtPoDueTitle(entry.row)">{{ entry.dueAt }}</span>
            </TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center gap-1">
                <!-- 문항형 회차의 칩은 길다 — 칸을 넘으면 줄이고, 온전한 글은 아래 「EQ · 확인 요청」에 있다. -->
                <Badge v-if="entry.eq !== null" :variant="entry.eq.variant" :title="entry.eq.title ?? entry.eq.label" class="max-w-full" data-testid="smt-po-line-eq"><span class="truncate">{{ entry.eq.label }}</span></Badge>
                <Badge v-if="entry.confirm !== null" as="button" type="button" :variant="entry.confirm.variant" data-testid="smt-po-line-confirm" @click="emit('eq')">{{ entry.confirm.label }}</Badge>
                <span v-if="entry.eq === null && entry.confirm === null" class="text-muted-foreground">—</span>
              </span>
            </TableCell>
            <TableCell>
              <span class="tabular-nums" data-testid="smt-po-line-received">{{ entry.receivedAt }}</span>
              <span v-if="entry.carrier !== ''" class="text-muted-foreground ml-1 text-xs">{{ entry.carrier }}</span>
            </TableCell>
            <TableCell class="text-right"><span class="font-medium tabular-nums" data-testid="smt-po-line-amount">{{ won(entry.row.amount) }}</span></TableCell>
            <TableCell class="text-right">
              <SmtPoSale :sale="entry.sale" :currency="currency" data-testid="smt-po-line-sale" />
            </TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
                <Button v-if="entry.controls.undo && entry.controls.supplied !== null" variant="ghost" size="xs" :disabled="fulfillment.supplying" data-testid="smt-po-line-undo" @click="void fulfillment.recordSupplied(entry.controls.supplied, 'undone')">
                  <Undo2Icon />
                  되돌리기
                </Button>
                <Button v-if="entry.controls.waive" variant="ghost" size="xs" :disabled="fulfillment.supplying" data-testid="smt-po-line-waive" @click="void fulfillment.recordSupplied(entry.controls.supplied, 'waived')">받지 않음…</Button>
                <Button v-if="entry.controls.toReceive" variant="ghost" size="xs" title="진행 건 없이 들이는 자재의 입고는 「선적·입고」 탭에서 적습니다" data-testid="smt-po-line-to-receive" @click="emit('logistics')">입고 적기</Button>
                <Button v-if="entry.controls.create" size="xs" :variant="entry.row.state === 'no_case' && !entry.controls.held ? 'default' : 'outline'" :disabled="fulfillment.creating" data-testid="smt-po-line-create" @click="void fulfillment.make(entry.kind)">
                  <Spinner v-if="fulfillment.pendingKind === entry.kind" />
                  진행 건 만들기
                </Button>
                <Button v-if="entry.action.confirmOnly" size="xs" data-testid="smt-po-line-answer" @click="emit('eq')">회신 확인</Button>
                <Button v-if="entry.controls.caseTo !== null" size="xs" :variant="entry.action.primary && !entry.action.confirmOnly && !closed ? 'default' : 'outline'" as-child>
                  <RouterLink :to="entry.controls.caseTo" data-testid="smt-po-line-open">
                    {{ entry.action.primary && !entry.action.confirmOnly && !closed ? entry.action.label : '진행 건 열기' }}
                    <ArrowRightIcon />
                  </RouterLink>
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <!-- 업체별 발주서 — 부품만 여럿이다. -->
          <template v-if="linesOpen">
            <TableRow v-for="line in entry.lines" :key="line.order.poId" data-sub="" :data-testid="`smt-po-order-${String(line.order.poId)}`">
              <TableCell />
              <TableCell><span class="text-muted-foreground text-xs">└ {{ line.state }}</span></TableCell>
              <TableCell>
                <span class="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                  <span class="min-w-0 truncate" :title="line.text">{{ line.text }}</span>
                  <span class="shrink-0 tabular-nums">PO #{{ line.order.poId }}</span>
                </span>
              </TableCell>
              <TableCell><span class="text-muted-foreground text-xs tabular-nums">{{ line.issuedAt }}</span></TableCell>
              <TableCell />
              <TableCell />
              <TableCell>
                <span class="text-muted-foreground text-xs tabular-nums">{{ line.receivedAt }}<span v-if="line.order.carrier !== null" class="ml-1">{{ line.order.carrier }}</span></span>
              </TableCell>
              <TableCell class="text-right"><span class="text-muted-foreground text-xs tabular-nums">{{ won(line.order.amount) }}</span></TableCell>
              <TableCell />
              <TableCell />
            </TableRow>
          </template>
          <template v-if="entry.kind === 'parts'">
            <TableRow v-for="item in extras" :key="`extra-${item.kind}`" data-sub="" data-testid="smt-po-line-extra">
              <TableCell />
              <TableCell>
                <Badge :variant="item.status === 'received' ? 'success' : item.status === 'waived' ? 'secondary' : 'warning'">{{ SMT_SUPPLIED_STATUS_LABELS[item.status] }}</Badge>
              </TableCell>
              <TableCell :colspan="8"><span class="text-muted-foreground text-xs">사급 부품 {{ item.lines ?? 0 }}종 — 고객이 보냅니다</span></TableCell>
            </TableRow>
          </template>
        </template>

        <TableRow v-if="tableRows.length > 1" data-sub="" data-testid="smt-po-totals">
          <TableCell><span class="font-semibold">자재 합계</span></TableCell>
          <TableCell :colspan="6"><span class="text-muted-foreground text-xs" data-testid="smt-po-totals-note">{{ totals.note }}</span></TableCell>
          <TableCell class="text-right"><span class="font-semibold tabular-nums" data-testid="smt-po-totals-amount">{{ won(totals.ordered) }}</span></TableCell>
          <TableCell class="text-right">
            <span class="font-semibold tabular-nums" :class="totals.saleUnknown ? 'text-warning' : ''" :title="totals.saleUnknown ? '정해지지 않은 금액이 있습니다' : undefined" data-testid="smt-po-totals-sale">{{ smtAmount(totals.sale, currency) }}</span>
          </TableCell>
          <TableCell />
        </TableRow>
      </TableBody>
    </Table>
  </SectionCard>
</template>
