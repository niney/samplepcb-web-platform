<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { ArrowRightIcon, ChevronDownIcon, ChevronUpIcon, Undo2Icon } from '@lucide/vue';
import type { AdminSmtLogiItemType, AdminSmtLogiRowType, AdminSmtSuppliedType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import CustomerShipDialog from '@/next/components/pcb/CustomerShipDialog.vue';
import { useSmtFulfillment, type SmtFulfillmentSource } from './smt-fulfillment';
import {
  SMT_LOGI_KIND_LABELS,
  smtLogiAction,
  smtLogiCarrierText,
  smtLogiCountText,
  smtLogiDay,
  smtLogiDueAt,
  smtLogiFrontLeg,
  smtLogiLegStateText,
  smtLogiReceivedAt,
  smtLogiReceivedCount,
  smtLogiRouteText,
  smtLogiScanText,
  smtLogiSenderText,
  smtLogiStateBadge,
  smtLogiSupplyText,
} from './smt-logistics-board';

// 입고 현황 — 의뢰 하나의 자재가 어디서 어떻게 오고 있고 들어왔는가(docs/SMARTSMT_INTEGRATION.md §22). 부품은 업체별로 편다.
// 자재가 모이면 조립을 시작하므로 SMT 조립 줄도 여기 선다.
//
// 선적 처리 · 입고 확인은 그 트랙의 Case 에서 한다 — 통관 · 포장 · 수량 스캔 · 부족분이 거기 있다. 여기서 적는 것은 말해 줄 Case 가
// 없는 자재(사급 · Case 없는 메탈마스크)의 입고와 조립 · 배송이고, 「견적」 탭의 진행 줄과 같은 함수(useSmtFulfillment)다.
// 시킨 메탈마스크를 만들지 않기로 하는 [받지 않음…]은 발주 대신 하는 결정이라 「발주·EQ」 탭에 있다.
const props = defineProps<{
  item: AdminSmtLogiItemType;
  /** 파트 · 조립의 진행 — 읽지 못했으면 null(Case 로 가는 단추만 남는다). */
  progress: SmtFulfillmentSource | null;
}>();
const emit = defineEmits<{ eq: []; po: [] }>();

const route = useRoute();
const fulfillment = useSmtFulfillment(() => props.progress);
const closed = computed(() => props.item.bucket === 'closed');
const countText = computed(() => smtLogiCountText(props.item.rows));

/** 그 줄을 담당자가 직접 적는가 — 일부 사급인 부품은 따로 선 기록이다. */
const suppliedOf = (row: AdminSmtLogiRowType): AdminSmtSuppliedType | null =>
  row.customerLines === null ? (fulfillment.partOf(row.kind)?.supplied ?? null) : (fulfillment.extraOf(row.kind)[0] ?? null);

const controlsOf = (row: AdminSmtLogiRowType, supplied: AdminSmtSuppliedType | null) => {
  const editable = fulfillment.suppliedEditable && supplied !== null;
  const waiting = supplied?.status === 'waiting';
  const inHouse = supplied?.reason === 'in_house';
  return {
    receive: editable && waiting && !supplied.tracked,
    waive: editable && waiting && supplied.waivable && !inHouse,
    undo: editable && !waiting && (!inHouse || supplied.status === 'received'),
    // Case 도 기록도 없다 — 발주부터 한다.
    ordering: row.state === 'not_ordered' && row.refId === null,
  };
};

const rows = computed(() =>
  props.item.rows.map((row) => {
    const front = smtLogiFrontLeg(row);
    const supplied = suppliedOf(row);
    const action = smtLogiAction(row, route.fullPath);
    return {
      key: `${row.kind}-${row.supply}`,
      row,
      supplied,
      controls: controlsOf(row, supplied),
      label: SMT_LOGI_KIND_LABELS[row.kind],
      supply: smtLogiSupplyText(row),
      state: smtLogiStateBadge(row),
      count: smtLogiReceivedCount(row),
      sender: smtLogiSenderText(row),
      poNo: row.legs.length === 1 && front !== null ? `PO #${String(front.poId)}` : '',
      /** 적어 둔 메모 — 담당자의 기록, 한 곳이면 그 선적의 검수 메모. */
      note: row.record?.note ?? (row.legs.length === 1 ? (front?.receivedNote ?? '') : ''),
      // 여럿이면 업체별 줄이 말한다.
      carrier: row.legs.length === 1 ? smtLogiCarrierText(front) : '',
      routeText: row.legs.length === 1 ? smtLogiRouteText(front) : '',
      shipDate: row.legs.length === 1 ? smtLogiDay(front?.shipDate ?? null) : '—',
      scan: row.legs.length === 1 && front !== null ? smtLogiScanText(front) : '',
      dueAt: smtLogiDay(smtLogiDueAt(row)),
      receivedAt: smtLogiDay(smtLogiReceivedAt(row)),
      primary: action.primary && !closed.value,
      actionLabel: action.primary && !closed.value ? action.label : 'Case 열기',
      caseTo: action.caseTo,
      legs:
        row.legs.length < 2
          ? []
          : row.legs.map((leg) => ({
              leg,
              state: smtLogiLegStateText(row.kind, leg),
              text: [leg.partnerName, leg.itemCount === null ? null : `${String(leg.itemCount)}품목`].filter((part) => part !== null).join(' · '),
              carrier: smtLogiCarrierText(leg),
              routeText: smtLogiRouteText(leg),
              extra: [smtLogiScanText(leg), leg.shortageCount === 0 ? '' : `부족 ${String(leg.shortageCount)}품목`, leg.receivedNote ?? ''].filter((part) => part !== '').join(' · '),
              shipDate: smtLogiDay(leg.shipDate),
              dueAt: smtLogiDay(leg.dueAt),
              receivedAt: smtLogiDay(leg.receivedAt),
            })),
    };
  }),
);

const assembly = computed(() => fulfillment.assembly);
const legsOpen = ref(true);
</script>

<template>
  <SectionCard title="입고 현황" flush data-testid="smt-logi-table">
    <template #meta>
      <span class="text-foreground" data-testid="smt-logi-count">{{ countText }}</span> — 선적 처리와 입고 확인은 각 Case 에서 합니다
    </template>
    <template #notice>
      <NoticeBand v-if="fulfillment.error !== null" tone="destructive" role="alert" data-testid="smt-logi-error">{{ fulfillment.error.text }}</NoticeBand>
    </template>
    <Table class="min-w-[1090px] table-fixed">
      <colgroup>
        <col class="w-[100px]">
        <col class="w-[190px]">
        <col>
        <col class="w-[196px]">
        <col class="w-[74px]">
        <col class="w-[74px]">
        <col class="w-[70px]">
        <col class="w-[206px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>항목</TableHead>
          <TableHead>입고 상태</TableHead>
          <TableHead>보내는 곳 · 발주서</TableHead>
          <TableHead>운송</TableHead>
          <TableHead>출고예정</TableHead>
          <TableHead>업체 납기</TableHead>
          <TableHead>입고일</TableHead>
          <TableHead><span class="sr-only">할 일</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <template v-for="entry in rows" :key="entry.key">
          <TableRow :data-testid="`smt-logi-line-${entry.key}`" :data-state-code="entry.row.state">
            <TableCell>
              <span class="font-medium">{{ entry.label }}</span>
              <span class="text-muted-foreground block text-xs" data-testid="smt-logi-line-supply">{{ entry.supply }}</span>
            </TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center gap-1">
                <Badge :variant="entry.state.variant" data-testid="smt-logi-line-state">{{ entry.state.label }}</Badge>
                <Badge v-if="entry.row.late" variant="danger" title="업체 납기가 지났는데 아직 들어오지 않았습니다" data-testid="smt-logi-line-late">납기 지남</Badge>
                <span v-if="entry.count !== '' || entry.scan !== ''" class="text-muted-foreground text-xs" data-testid="smt-logi-line-count">{{ entry.count === '' ? entry.scan : entry.count }}</span>
              </span>
            </TableCell>
            <TableCell>
              <span class="flex min-w-0 items-center gap-1.5" data-testid="smt-logi-line-sender">
                <span class="min-w-0 truncate" :class="entry.sender === '' ? 'text-muted-foreground' : ''" :title="entry.sender">{{ entry.sender === '' ? '—' : entry.sender }}</span>
                <span v-if="entry.poNo !== ''" class="text-muted-foreground shrink-0 text-xs tabular-nums">{{ entry.poNo }}</span>
                <Button v-if="entry.legs.length > 0" variant="ghost" size="xs" :aria-expanded="legsOpen" data-testid="smt-logi-legs-toggle" @click="legsOpen = !legsOpen">
                  {{ legsOpen ? '접기' : '업체별' }}
                  <ChevronUpIcon v-if="legsOpen" />
                  <ChevronDownIcon v-else />
                </Button>
              </span>
              <span v-if="entry.note !== ''" class="text-muted-foreground block truncate text-xs" :title="entry.note" data-testid="smt-logi-line-note">{{ entry.note }}</span>
            </TableCell>
            <TableCell>
              <span v-if="entry.carrier !== '' || entry.routeText !== ''" class="flex min-w-0 flex-col" data-testid="smt-logi-line-carrier">
                <span v-if="entry.carrier !== ''" class="truncate" :title="entry.carrier">{{ entry.carrier }}</span>
                <span class="text-muted-foreground truncate text-xs">{{ entry.routeText }}</span>
              </span>
              <span v-else class="text-muted-foreground">—</span>
            </TableCell>
            <TableCell><span class="tabular-nums">{{ entry.shipDate }}</span></TableCell>
            <TableCell><span class="tabular-nums" :class="entry.row.late ? 'text-destructive font-semibold' : ''" data-testid="smt-logi-line-due">{{ entry.dueAt }}</span></TableCell>
            <TableCell><span class="tabular-nums" data-testid="smt-logi-line-received">{{ entry.receivedAt }}</span></TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
                <Button v-if="entry.controls.undo" variant="ghost" size="xs" :disabled="fulfillment.supplying" data-testid="smt-logi-line-undo" @click="void fulfillment.recordSupplied(entry.supplied, 'undone')">
                  <Undo2Icon />
                  되돌리기
                </Button>
                <Button v-if="entry.controls.waive" variant="ghost" size="xs" :disabled="fulfillment.supplying" data-testid="smt-logi-line-waive" @click="void fulfillment.recordSupplied(entry.supplied, 'waived')">받지 않음…</Button>
                <Button v-if="entry.controls.receive" variant="outline" size="xs" :disabled="fulfillment.supplying" data-testid="smt-logi-line-receive" @click="void fulfillment.recordSupplied(entry.supplied, 'received')">입고 확인…</Button>
                <Button v-if="entry.controls.ordering" variant="outline" size="xs" data-testid="smt-logi-line-po" @click="emit('po')">발주·EQ 보기</Button>
                <Button v-if="entry.caseTo !== null" size="xs" :variant="entry.primary ? 'default' : 'outline'" as-child>
                  <RouterLink :to="entry.caseTo" data-testid="smt-logi-line-open">
                    {{ entry.actionLabel }}
                    <ArrowRightIcon />
                  </RouterLink>
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <!-- 업체별 — 부품만 여럿이다. -->
          <template v-if="legsOpen">
            <TableRow v-for="line in entry.legs" :key="line.leg.poId" data-sub="" :data-testid="`smt-logi-leg-${String(line.leg.poId)}`" :data-state-code="line.leg.state">
              <TableCell />
              <TableCell>
                <span class="text-muted-foreground text-xs">└ {{ line.state }}<span v-if="line.leg.late" class="text-destructive ml-1 font-medium">납기 지남</span></span>
              </TableCell>
              <TableCell>
                <span class="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
                  <span class="min-w-0 truncate" :title="line.text">{{ line.text }}</span>
                  <span class="shrink-0 tabular-nums">PO #{{ line.leg.poId }}</span>
                </span>
                <span v-if="line.extra !== ''" class="text-muted-foreground block truncate text-xs" :title="line.extra">{{ line.extra }}</span>
              </TableCell>
              <TableCell>
                <span class="text-muted-foreground block truncate text-xs" :title="line.carrier">{{ line.carrier === '' ? (line.routeText === '' ? '—' : line.routeText) : `${line.carrier} · ${line.routeText}` }}</span>
              </TableCell>
              <TableCell><span class="text-muted-foreground text-xs tabular-nums">{{ line.shipDate }}</span></TableCell>
              <TableCell><span class="text-xs tabular-nums" :class="line.leg.late ? 'text-destructive font-medium' : 'text-muted-foreground'">{{ line.dueAt }}</span></TableCell>
              <TableCell><span class="text-muted-foreground text-xs tabular-nums">{{ line.receivedAt }}</span></TableCell>
              <TableCell />
            </TableRow>
          </template>
        </template>

        <!-- SMT 조립 — 직접 한다. 자재가 모이면 시작하고, 끝나면 고객에게 보낸다(§13.7). -->
        <TableRow v-if="assembly !== null" data-testid="smt-logi-assembly">
          <TableCell><span class="font-medium">SMT 조립</span></TableCell>
          <TableCell>
            <span class="flex flex-wrap items-center gap-1">
              <Badge v-if="assembly.a.odStatus === '배송'" variant="info">배송 중</Badge>
              <Badge v-else-if="assembly.a.odStatus === '완료'" variant="success">배송 완료</Badge>
              <Badge v-else :variant="assembly.stageVariant" data-testid="smt-logi-assembly-stage">{{ assembly.stageLabel }}</Badge>
              <Badge v-if="assembly.a.openEqs > 0" as="button" type="button" variant="warning" title="누르면 「발주·EQ」 탭의 확인 요청으로 갑니다" data-testid="smt-logi-assembly-eq" @click="emit('eq')">확인 요청 {{ assembly.a.openEqs }}건</Badge>
            </span>
          </TableCell>
          <TableCell :colspan="5"><span class="text-muted-foreground block truncate" :title="assembly.note" data-testid="smt-logi-assembly-note">{{ assembly.note === '' ? '사내' : assembly.note }}</span></TableCell>
          <TableCell>
            <span class="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
              <Button v-if="assembly.a.prev !== null" variant="ghost" size="xs" :disabled="fulfillment.moving" data-testid="smt-logi-assembly-revert" @click="void fulfillment.revert()">
                <Undo2Icon />
                되돌리기
              </Button>
              <Button v-if="assembly.a.next !== null" size="xs" :variant="assembly.needsForce ? 'outline' : 'default'" :disabled="fulfillment.moving" data-testid="smt-logi-assembly-next" @click="void fulfillment.advance()">
                <Spinner v-if="fulfillment.moving" />
                {{ assembly.nextLabel }}
              </Button>
              <Button v-if="assembly.a.canShip" size="xs" data-testid="smt-logi-assembly-ship" @click="fulfillment.openShip()">배송 처리</Button>
              <Button v-if="assembly.a.canComplete" variant="outline" size="xs" :disabled="fulfillment.completing" data-testid="smt-logi-assembly-complete" @click="void fulfillment.finish()">배송 완료 처리</Button>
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
