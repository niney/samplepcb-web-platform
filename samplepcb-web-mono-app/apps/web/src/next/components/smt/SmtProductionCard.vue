<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { useRoute } from 'vue-router';
import { ChevronDownIcon, ChevronUpIcon, Undo2Icon } from '@lucide/vue';
import type { AdminSmtAssemblyType } from '@sp/api-contract';
import { safeSmtReturnTo, smtQuoteTo } from '@/next/smt-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import CustomerShipDialog from '@/next/components/pcb/CustomerShipDialog.vue';
import { smtDateTime } from './smt-format';
import SmtInspectionCard from './SmtInspectionCard.vue';
import SmtWorkOrderCard from './SmtWorkOrderCard.vue';
import { smtInspectionMissingText } from './smt-inspection';
import { useSmtFulfillment, type SmtFulfillmentSource } from './smt-fulfillment';
import { readSmtWork, smtEventTitle, smtProductionRows, smtStamp, smtWaitingNames, type SmtWorkSource } from './smt-production';
import { useAdminSmtInspections } from './useAdminSmt';

// 「생산·납품」 탭(docs/SMARTSMT_INTEGRATION.md §23) — 자재 검수 → 키팅 → SMT 작업 → 조립 검사를 한 칸씩 올리고, 끝나면 고객에게 보낸다.
//   ① 생산 현황  단계마다 언제 누가 시작하고 끝냈는가 + 다음 단계 단추. 누른 사람과 시각은 저절로 적힌다.
//   ② 작업지시서  자재 검수 — 줄마다 확인하고, 모두 확인해야 [검수 완료]가 열린다(§23.6, SmtWorkOrderCard). 조립을 시킨 의뢰만
//   ③ 검사성적서  PCBA · BOM 두 장 — 고객에게 보내기 전에 적고 발급한다(§26, SmtInspectionCard). 조립을 시킨 의뢰만
//   ④ 작업 내용  수량 · 조립 조건 · 실장 점수 · 수삽 · 추가 작업 — 받은 견적서의 값(조립을 시킨 의뢰만)
//   ⑤ 배송 정보  받는 곳 · 송장
// 자재의 입고는 「선적·입고」, 고객 확인 요청은 「발주·EQ」 탭에서 한다 — 여기서는 남아 있다고 알리고 보낸다.
// 배송은 주문 하나로 나간다: 같은 주문에 다른 의뢰가 있으면 모두 끝나야 [배송 처리]가 열린다.
const props = defineProps<{
  progress: SmtFulfillmentSource;
  assembly: AdminSmtAssemblyType;
  work: SmtWorkSource | null;
  /** 자재가 모두 들어온 때 — 「선적·입고」의 값. 아직이거나 모르면 null. */
  arrivedAt: string | null;
}>();
const emit = defineEmits<{ eq: []; logistics: [] }>();

const route = useRoute();
const fulfillment = useSmtFulfillment(() => props.progress);
const view = computed(() => fulfillment.assembly);
const rows = computed(() => smtProductionRows(props.assembly, props.arrivedAt));
const historyOpen = ref(false);

const open = computed(() => props.assembly.blockReason === null);
/** 생산을 시작했거나 시작할 수 있는데 자재가 덜 왔다. */
const lacking = computed(() => (open.value && !props.assembly.materialsReady ? smtWaitingNames(props.assembly) : ''));
const mates = computed(() =>
  view.value?.waitsForMates === true
    ? props.assembly.waitingMates.map((mate) => ({
        key: mate.orderRowId,
        title: mate.title,
        to: mate.quoteRowId === null ? null : smtQuoteTo(mate.quoteRowId, safeSmtReturnTo(route.query.returnTo), { view: 'production' }),
      }))
    : [],
);

/** 머리의 한 줄 — 아래 띠가 같은 말을 하면 비운다. */
const note = computed(() => (lacking.value !== '' || mates.value.length > 0 ? '' : (view.value?.note ?? '')));

/** 작업지시서는 결제된, 조립을 시킨 의뢰에만 있다 — 배송한 뒤에도 본다. */
const hasWorkOrder = computed(() => props.assembly.assembled && (props.assembly.blockReason === null || props.assembly.blockReason === 'ORDER_SHIPPED'));
// 보낼 수 있는데 검사성적서를 발급하지 않았으면 알린다(§26) — 막지는 않는다. 「보류」 · 「부적합」이면 배송할 때 사유를 묻는다. 카드(SmtInspectionCard)와 같은 조회다.
const inspections = useAdminSmtInspections(toRef(() => props.progress.orderRowId), hasWorkOrder);
const inspectionEl = ref<HTMLElement | null>(null);
const missingInspection = computed(() => {
  const found = inspections.data.value;
  return !props.assembly.canShip || found === undefined ? '' : smtInspectionMissingText({ pcba: found.pcba.meta.status, bom: found.bom.meta.status, bomApplicable: found.bom.meta.applicable });
});
/** 「보류」 · 「부적합」인 성적서 — 배송은 할 수 있지만 사유를 적는다(같은 주문의 다른 의뢰 것도). */
const heldTone = computed(() => (props.assembly.inspectionHolds.some((hold) => hold.decision === 'fail') ? 'destructive' : 'warning'));
const heldHere = computed(() => props.assembly.inspectionHolds.some((hold) => hold.orderRowId === props.progress.orderRowId));
/** 걸린 성적서가 같은 주문의 다른 의뢰 것이면 그 의뢰로 보낸다 — 여기 카드에는 없다. */
const heldMates = computed(() => {
  const found = new Map(props.assembly.inspectionHolds.filter((hold) => hold.orderRowId !== props.progress.orderRowId).map((hold) => [hold.orderRowId, hold]));
  return [...found.values()].flatMap(({ orderRowId, title, quoteRowId }) =>
    quoteRowId === null ? [] : [{ key: orderRowId, title, to: smtQuoteTo(quoteRowId, safeSmtReturnTo(route.query.returnTo), { view: 'production' }) }],
  );
});
const work = computed(() => (props.work === null || !props.assembly.assembled ? null : readSmtWork(props.work)));
const delivery = computed(() => {
  const found = props.assembly.delivery;
  if (found === null) return null;
  return [
    { key: 'recipient', label: '받는 분', value: found.recipientName, side: found.recipientTel },
    { key: 'address', label: '주소', value: found.address, side: '' },
    { key: 'invoice', label: '배송 방법 · 송장', value: [found.company, found.invoiceNo].filter((text) => text !== null).join(' '), side: '' },
    { key: 'shipped-at', label: '배송 처리', value: found.shippedAt === null ? '' : smtStamp(found.shippedAt), side: '' },
  ];
});
</script>

<template>
  <SectionCard title="생산 현황" flush data-testid="smt-production">
    <template #meta>
      <span v-if="view !== null" class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge v-if="assembly.odStatus === '배송'" variant="info" data-testid="smt-production-stage">배송 중</Badge>
        <Badge v-else-if="assembly.odStatus === '완료'" variant="success" data-testid="smt-production-stage">배송 완료</Badge>
        <Badge v-else :variant="view.stageVariant" data-testid="smt-production-stage">{{ view.stageLabel }}</Badge>
        <span v-if="note !== ''" data-testid="smt-production-note">{{ note }}</span>
      </span>
    </template>
    <template v-if="view !== null" #actions>
      <Button v-if="assembly.prev !== null" variant="ghost" size="sm" :disabled="fulfillment.moving" data-testid="smt-production-revert" @click="void fulfillment.revert()">
        <Undo2Icon />
        되돌리기
      </Button>
      <Button v-if="assembly.next !== null" size="sm" :variant="view.needsForce ? 'outline' : 'default'" :disabled="fulfillment.moving || view.checkLeft > 0" data-testid="smt-production-next" @click="void fulfillment.advance()">
        <Spinner v-if="fulfillment.moving" />
        {{ view.nextLabel }}
      </Button>
      <Button v-if="assembly.canShip" size="sm" data-testid="smt-production-ship" @click="fulfillment.openShip()">배송 처리</Button>
      <Button v-if="assembly.canComplete" variant="outline" size="sm" :disabled="fulfillment.completing" data-testid="smt-production-complete" @click="void fulfillment.finish()">배송 완료 처리</Button>
    </template>
    <!-- 자리는 늘 둔다 — SectionCard 는 나중에 생긴 자리를 알아채지 못한다. -->
    <template #notice>
      <NoticeBand v-if="fulfillment.error !== null" tone="destructive" role="alert" data-testid="smt-production-error">{{ fulfillment.error.text }}</NoticeBand>
      <NoticeBand v-if="lacking !== ''" tone="warning" data-testid="smt-production-lacking">
        아직 들어오지 않은 자재가 있습니다(입고 {{ assembly.arrived }} / {{ assembly.materialTotal }}) — {{ lacking }}
        <Button variant="link" size="xs" data-testid="smt-production-logistics" @click="emit('logistics')">선적·입고 보기</Button>
      </NoticeBand>
      <NoticeBand v-if="open && assembly.openEqs > 0" tone="warning" data-testid="smt-production-eq">
        끝나지 않은 고객 확인 요청이 {{ assembly.openEqs }}건 있습니다
        <Button variant="link" size="xs" data-testid="smt-production-eq-open" @click="emit('eq')">확인 요청 보기</Button>
      </NoticeBand>
      <NoticeBand v-if="fulfillment.heldText !== ''" :tone="heldTone" data-testid="smt-production-held">
        검사 판정이 「적합」이 아닙니다({{ fulfillment.heldText }}) — 배송하려면 사유를 적어야 합니다
        <Button v-for="mate in heldMates" :key="mate.key" variant="link" size="xs" as-child>
          <RouterLink :to="mate.to" data-testid="smt-production-held-mate">「{{ mate.title }}」 열기</RouterLink>
        </Button>
        <Button v-if="heldHere" variant="link" size="xs" data-testid="smt-production-held-open" @click="inspectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })">검사성적서 보기</Button>
      </NoticeBand>
      <NoticeBand v-if="missingInspection !== ''" tone="warning" data-testid="smt-production-inspection">
        검사성적서를 발급하지 않았습니다({{ missingInspection }}) — 그대로 배송할 수도 있습니다
        <Button variant="link" size="xs" data-testid="smt-production-inspection-open" @click="inspectionEl?.scrollIntoView({ behavior: 'smooth', block: 'start' })">검사성적서 보기</Button>
      </NoticeBand>
      <NoticeBand v-if="mates.length > 0" tone="info" data-testid="smt-production-mates">
        같은 주문의 다른 의뢰가 끝나면 함께 배송합니다 —
        <template v-for="(mate, index) in mates" :key="mate.key">
          <template v-if="index > 0"> · </template>
          <RouterLink v-if="mate.to !== null" :to="mate.to" class="font-medium underline-offset-4 hover:underline">{{ mate.title }}</RouterLink>
          <span v-else class="font-medium">{{ mate.title }}</span>
        </template>
      </NoticeBand>
    </template>
    <Table class="min-w-[860px] table-fixed">
      <colgroup>
        <col class="w-[120px]">
        <col class="w-[130px]">
        <col class="w-[210px]">
        <col class="w-[210px]">
        <col>
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>단계</TableHead>
          <TableHead>상태</TableHead>
          <TableHead>시작</TableHead>
          <TableHead>끝</TableHead>
          <TableHead>메모</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="row in rows" :key="row.key" :data-testid="`smt-production-row-${row.key}`" :data-state-code="row.state">
          <TableCell><span class="font-medium" :class="row.state === 'todo' ? 'text-muted-foreground' : ''">{{ row.label }}</span></TableCell>
          <TableCell><Badge :variant="row.badge.variant">{{ row.badge.label }}</Badge></TableCell>
          <TableCell><span class="tabular-nums" :class="row.startedAt === '—' ? 'text-muted-foreground' : ''">{{ row.startedAt }}</span></TableCell>
          <TableCell><span class="tabular-nums" :class="row.endedAt === '—' ? 'text-muted-foreground' : ''">{{ row.endedAt }}</span></TableCell>
          <TableCell><span class="block break-words whitespace-normal" :class="row.note === '' ? 'text-muted-foreground' : ''">{{ row.note === '' ? '—' : row.note }}</span></TableCell>
        </TableRow>
      </TableBody>
    </Table>
    <div v-if="view !== null && view.history.length > 0" class="flex flex-col items-start gap-1.5 border-t px-4 py-2">
      <Button variant="ghost" size="xs" :aria-expanded="historyOpen" data-testid="smt-production-history-toggle" @click="historyOpen = !historyOpen">
        변경 이력 {{ view.history.length }}건
        <ChevronUpIcon v-if="historyOpen" />
        <ChevronDownIcon v-else />
      </Button>
      <ol v-if="historyOpen" class="text-muted-foreground flex flex-col gap-0.5 pb-1 pl-2 text-xs" data-testid="smt-production-history">
        <li v-for="event in view.history" :key="event.at">
          {{ smtDateTime(event.at) }} · {{ event.by }} · {{ smtEventTitle(event) }}
          <template v-if="event.forced && !event.shipped"> · 먼저 진행</template>
          <template v-if="event.note !== null"> — {{ event.note }}</template>
        </li>
      </ol>
    </div>

    <CustomerShipDialog
      :od-id="fulfillment.shipOdId"
      :incomplete-receipt="false"
      :customer-label="fulfillment.customerLabel"
      :project-name="fulfillment.projectName"
      :held="fulfillment.heldText"
      @close="fulfillment.closeShip()"
    />
  </SectionCard>

  <SmtWorkOrderCard
    v-if="hasWorkOrder"
    :key="progress.orderRowId"
    :order-row-id="progress.orderRowId"
    :stage="assembly.stage"
    :parts-case-to="fulfillment.partOf('parts')?.to ?? null"
  />

  <div v-if="hasWorkOrder" ref="inspectionEl" class="scroll-mt-20">
    <SmtInspectionCard :key="progress.orderRowId" :order-row-id="progress.orderRowId" />
  </div>

  <SectionCard v-if="work !== null" title="작업 내용" data-testid="smt-production-work">
    <template #meta>받은 견적서의 값입니다</template>
    <dl class="grid grid-cols-2 gap-x-6 gap-y-4 text-sm lg:grid-cols-3">
      <div v-for="field in work.facts" :key="field.key" class="min-w-0" :data-testid="`smt-production-work-${field.key}`">
        <dt class="text-muted-foreground text-xs">{{ field.label }}</dt>
        <dd class="mt-0.5 font-medium break-words">
          {{ field.value }}
          <span v-if="field.side !== null" class="text-muted-foreground block text-xs font-normal">{{ field.side }}</span>
        </dd>
      </div>
    </dl>
    <dl v-if="work.notes.length > 0" class="flex flex-col gap-3 border-t pt-3 text-sm">
      <div v-for="field in work.notes" :key="field.key" class="flex flex-col gap-0.5">
        <dt class="text-muted-foreground text-xs">{{ field.label }}</dt>
        <dd class="break-words whitespace-pre-wrap">{{ field.value }}</dd>
      </div>
    </dl>
  </SectionCard>

  <SectionCard v-if="delivery !== null" title="배송 정보" data-testid="smt-production-delivery">
    <template #meta>주문 {{ assembly.odId }}</template>
    <dl class="grid grid-cols-2 gap-x-6 gap-y-4 text-sm lg:grid-cols-[1fr_2fr_1fr_1fr]">
      <div v-for="field in delivery" :key="field.key" class="min-w-0" :data-testid="`smt-production-delivery-${field.key}`">
        <dt class="text-muted-foreground text-xs">{{ field.label }}</dt>
        <dd class="mt-0.5 font-medium break-words" :class="field.value === '' ? 'text-muted-foreground' : ''">
          {{ field.value === '' ? '—' : field.value }}
          <span v-if="field.side !== ''" class="text-muted-foreground block text-xs font-normal tabular-nums">{{ field.side }}</span>
        </dd>
      </div>
    </dl>
  </SectionCard>
</template>
