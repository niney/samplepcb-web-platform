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
import CustomerShipDialog from '@/next/components/pcb/CustomerShipDialog.vue';
import { smtAmount } from './smt-format';
import { useSmtFulfillment, type SmtFulfillmentSource } from './smt-fulfillment';
import type { SmtOrderGroup } from './smt-order-items';
import SmtPoSale from './SmtPoSale.vue';
import { smtPoConfirmBadge } from './smt-po-board';
import { readSmtPoTableRows, smtPoCountText, smtPoDueTitle, smtPoTotals, type SmtPoMaterialKind, type SmtPoTableRow } from './smt-po-detail';

// 발주 현황 — 의뢰 하나의 자재(PCB · 부품 · 메탈마스크)와 조립을 한 표로(docs/SMARTSMT_INTEGRATION.md §21).
// 업체 · 발주일 · 납기 · EQ · 입고 · 발주가와 판매가가 한 줄에 선다. 부품은 업체별 발주서를 펴 보인다.
//
// 단추는 두 가지다: 트랙에 맡긴 자재는 그 Case 로 건너가고(발주 · EQ 승인 · 구매 확인은 거기서 한다), 말해 줄 Case 가 없는 자재
// (사급 · Case 없는 메탈마스크)의 입고와 조립 · 배송은 여기서 적는다 — 「견적」 탭의 진행 줄과 같은 함수(useSmtFulfillment)다.
const props = defineProps<{
  detail: AdminSmtPoDetailType;
  /** 묶음마다의 판매가(공급가) — 「주요 내용」과 같은 합. */
  sales: readonly SmtOrderGroup[];
  /** 견적서의 통화 — 판매가 합계에 쓴다(발주가는 늘 원화 환산이다). */
  currency: string | null;
  /** 메탈마스크 제작 사양 — Case 가 없을 때 무엇을 만들지 적는다. */
  stencilNote: string;
  /** 파트 · 조립의 진행 — 읽지 못했으면 null(Case 로 가는 단추만 남는다). */
  progress: SmtFulfillmentSource | null;
}>();
const emit = defineEmits<{ eq: [] }>();

const route = useRoute();
const fulfillment = useSmtFulfillment(() => props.progress);

/** 업체가 없는 줄의 설명 — 받지 않기로 적었으면 그 사유, 메탈마스크는 무엇을 만들지, 나머지는 왜 Case 가 없는지. */
const noteOf = (kind: SmtPoMaterialKind): string => {
  const part = fulfillment.partOf(kind);
  if (part?.supplied != null && part.supplied.status !== 'waiting') return part.supplied.note ?? '';
  if (kind === 'stencil' && props.stencilNote !== '') return props.stencilNote;
  if (part === null) return '';
  if (part.to !== null) return '';
  return part.part.creatable ? '아직 Case 가 없습니다' : part.reason;
};
const suppliedOf = (kind: SmtPoMaterialKind): AdminSmtSuppliedType | null => fulfillment.partOf(kind)?.supplied ?? null;

const rows = computed(() =>
  readSmtPoTableRows({ detail: props.detail, sales: props.sales, noteOf, suppliedOf, currentFullPath: route.fullPath }),
);
const totals = computed(() => smtPoTotals(rows.value));
const countText = computed(() => smtPoCountText(rows.value));
const closed = computed(() => props.detail.item.bucket === 'closed');

/** 그 줄에서 할 수 있는 일 — 줄이 트랙에 맡겨졌는지(Case) · 직접 적는 자재인지로 갈린다. */
const controlsOf = (entry: SmtPoTableRow) => {
  const part = fulfillment.partOf(entry.kind);
  const supplied = part?.supplied ?? null;
  const editable = fulfillment.suppliedEditable && supplied !== null;
  const waiting = supplied?.status === 'waiting';
  return {
    supplied,
    waive: editable && waiting && supplied.waivable,
    receive: editable && waiting && !supplied.tracked,
    undo: editable && !waiting,
    create: part !== null && part.part.refId === null && part.part.creatable,
    // 기록이 Case 보다 앞서는 메탈마스크(받지 않음)도 Case 가 남아 있으면 그리로 간다.
    caseTo: entry.row.refId === null ? (part?.to ?? null) : entry.action.confirmOnly ? (part?.to ?? null) : entry.action.to,
  };
};
const tableRows = computed(() => rows.value.map((entry) => ({ ...entry, controls: controlsOf(entry) })));
/** 부품을 시켰지만 일부는 고객이 보낸다 — 부품 줄 아래에 따로 선다. */
const extras = computed(() => fulfillment.extraOf('parts'));

const assembly = computed(() => fulfillment.assembly);
const assemblySale = computed(() => props.sales.find((group) => group.key === 'pcba') ?? null);
const assemblyConfirm = computed(() => {
  const row = props.detail.item.rows.find((entry) => entry.kind === 'smt');
  return row === undefined ? null : smtPoConfirmBadge(row);
});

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
                <Button v-if="entry.controls.receive" variant="outline" size="xs" :disabled="fulfillment.supplying" data-testid="smt-po-line-receive" @click="void fulfillment.recordSupplied(entry.controls.supplied, 'received')">입고 확인…</Button>
                <Button v-if="entry.controls.create" size="xs" :variant="entry.row.state === 'no_case' ? 'default' : 'outline'" :disabled="fulfillment.creating" data-testid="smt-po-line-create" @click="void fulfillment.make(entry.kind)">
                  <Spinner v-if="fulfillment.pendingKind === entry.kind" />
                  Case 만들기
                </Button>
                <Button v-if="entry.action.confirmOnly" size="xs" data-testid="smt-po-line-answer" @click="emit('eq')">회신 확인</Button>
                <Button v-if="entry.controls.caseTo !== null" size="xs" :variant="entry.action.primary && !entry.action.confirmOnly && !closed ? 'default' : 'outline'" as-child>
                  <RouterLink :to="entry.controls.caseTo" data-testid="smt-po-line-open">
                    {{ entry.action.primary && !entry.action.confirmOnly && !closed ? entry.action.label : 'Case 열기' }}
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
              <TableCell :colspan="7"><span class="text-muted-foreground text-xs">사급 부품 {{ item.lines ?? 0 }}종 — 고객이 보냅니다</span></TableCell>
              <TableCell>
                <span v-if="fulfillment.suppliedEditable" class="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
                  <template v-if="item.status === 'waiting'">
                    <Button v-if="item.waivable" variant="ghost" size="xs" :disabled="fulfillment.supplying" @click="void fulfillment.recordSupplied(item, 'waived')">받지 않음…</Button>
                    <Button variant="outline" size="xs" :disabled="fulfillment.supplying" data-testid="smt-po-extra-receive" @click="void fulfillment.recordSupplied(item, 'received')">입고 확인…</Button>
                  </template>
                  <Button v-else variant="ghost" size="xs" :disabled="fulfillment.supplying" @click="void fulfillment.recordSupplied(item, 'undone')">
                    <Undo2Icon />
                    되돌리기
                  </Button>
                </span>
              </TableCell>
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

        <!-- SMT 조립 — 직접 한다. 자재가 모이면 시작하고, 끝나면 고객에게 보낸다(§13.7). -->
        <TableRow v-if="assembly !== null" data-testid="smt-po-assembly">
          <TableCell><span class="font-medium">SMT 조립</span></TableCell>
          <TableCell>
            <span class="flex flex-wrap items-center gap-1">
              <Badge v-if="assembly.a.odStatus === '배송'" variant="info">배송 중</Badge>
              <Badge v-else-if="assembly.a.odStatus === '완료'" variant="success">배송 완료</Badge>
              <Badge v-else :variant="assembly.stageVariant" data-testid="smt-po-assembly-stage">{{ assembly.stageLabel }}</Badge>
            </span>
          </TableCell>
          <TableCell :colspan="3"><span class="text-muted-foreground block truncate" :title="assembly.note" data-testid="smt-po-assembly-note">{{ assembly.note === '' ? '사내' : assembly.note }}</span></TableCell>
          <TableCell>
            <Badge v-if="assemblyConfirm !== null" as="button" type="button" :variant="assemblyConfirm.variant" data-testid="smt-po-assembly-confirm" @click="emit('eq')">{{ assemblyConfirm.label }}</Badge>
            <span v-else class="text-muted-foreground">—</span>
          </TableCell>
          <TableCell />
          <TableCell />
          <TableCell class="text-right"><SmtPoSale :sale="assemblySale" :currency="currency" data-testid="smt-po-assembly-sale" /></TableCell>
          <TableCell>
            <span class="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
              <Button v-if="assembly.a.prev !== null" variant="ghost" size="xs" :disabled="fulfillment.moving" data-testid="smt-po-assembly-revert" @click="void fulfillment.revert()">
                <Undo2Icon />
                되돌리기
              </Button>
              <Button v-if="assembly.a.next !== null" size="xs" :variant="assembly.needsForce ? 'outline' : 'default'" :disabled="fulfillment.moving" data-testid="smt-po-assembly-next" @click="void fulfillment.advance()">
                <Spinner v-if="fulfillment.moving" />
                {{ assembly.nextLabel }}
              </Button>
              <Button v-if="assembly.a.canShip" size="xs" data-testid="smt-po-assembly-ship" @click="fulfillment.openShip()">배송 처리</Button>
              <Button v-if="assembly.a.canComplete" variant="outline" size="xs" :disabled="fulfillment.completing" data-testid="smt-po-assembly-complete" @click="void fulfillment.finish()">배송 완료 처리</Button>
            </span>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>

    <CustomerShipDialog
      :od-id="fulfillment.shipOdId"
      :incomplete-receipt="false"
      :customer-label="fulfillment.customerLabel"
      :project-name="fulfillment.projectName"
      @close="fulfillment.closeShip()"
    />
  </SectionCard>
</template>
