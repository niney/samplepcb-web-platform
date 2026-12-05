<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import type { RouteLocationRaw } from 'vue-router';
import { ArrowRightIcon, Undo2Icon } from '@lucide/vue';
import {
  SMT_ASSEMBLY_ERROR_LABELS,
  SMT_ASSEMBLY_STAGE_LABELS,
  SMT_PART_BLOCK_LABELS,
  SMT_PART_KIND_LABELS,
  SMT_SUPPLIED_KIND_LABELS,
  isSmtCustomerSupplied,
  isSmtTrackedPartKind,
  smartsmtLabel,
  type AdminSmtAssemblyBodyType,
  type AdminSmtAssemblyType,
  type AdminSmtPartType,
  type AdminSmtSuppliedType,
  type SmtAssemblyStage,
  type SmtPartKind,
  type SmtSuppliedAction,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { usePcbCompleteCustomerOrder } from '@/admin/useAdminPcbOrders';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import { NEXT_PCB_ROUTES } from '@/next/pcb-navigation';
import { NEXT_SMARTBOM_ROUTES } from '@/next/smartbom-navigation';
import { smtCrossQuery } from '@/next/smt-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import CustomerShipDialog from '@/next/components/pcb/CustomerShipDialog.vue';
import SmtBomBuild from './SmtBomBuild.vue';
import SmtSuppliedRow from './SmtSuppliedRow.vue';
import { smtDateTime } from './smt-format';
import { useCreateSmtPart, useMoveSmtAssembly, useRecordSmtSupplied, useRefreshSmt } from './useAdminSmt';

// 「이행」 카드 — 결제된 SMT 의뢰가 끝까지 가는 길(docs/SMARTSMT_INTEGRATION.md §13.6 · §13.7).
//   ① 자재: PCB · 부품을 기존 트랙에 맡긴다. 파트마다 그 트랙의 Case 하나(PCB = PCB 협력 Case, 부품 = 스마트 BOM Case)를
//      만들고, 거기서 하던 대로 협력사 견적 → 발주 → 입고를 한다. 여기는 만들기와 가는 길, 진행 한 줄, 입고 여부만 보인다 —
//      일은 그 Case 에서 한다.
//      메탈마스크는 트랙에 맡기지 않는다 — 업체에 직접 주문하고 여기서 입고를 적는다(§13.16).
//      고객이 보내는 자재(사급 — 시키지 않은 파트 · 사급으로 표시된 부품 줄)도 말해 줄 Case 가 없어 여기서 입고를 적는다(§13.13).
//   ② 조립: samplepcb 가 직접 한다. 자재가 모두 입고되면 조립 시작 → 검사 → 조립 완료로 한 칸씩 올린다(내릴 수도 있다).
//      자재가 덜 들어왔는데 시작해야 하면(부분 입고) 사유를 적고 시작한다.
//   ③ 배송: 조립 완료 뒤에 고객에게 보낸다(통합 주문의 배송 처리 — PCB 고객 배송과 같은 대화상자).
// 판매가는 이 견적의 확정 금액 하나다. 파트의 Case 는 원가만 다룬다.
const props = defineProps<{
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: number;
  parts: readonly AdminSmtPartType[];
  /** SMT 조립 — 주문되지 않은 의뢰 · 읽지 못했으면 null(조립 줄을 그리지 않는다). */
  assembly: AdminSmtAssemblyType | null;
  /** 배송 대화상자에 보일 고객 · 의뢰 이름. */
  customerLabel: string;
  projectName: string;
}>();

const create = useCreateSmtPart();
const move = useMoveSmtAssembly();
const supply = useRecordSmtSupplied();
const complete = usePcbCompleteCustomerOrder();
const refresh = useRefreshSmt();
const error = ref('');
const pendingKind = ref<SmtPartKind | null>(null);
const shipOdId = ref<string | null>(null);

// 그 트랙의 Case 로 건너간다 — 그 Case 의 '돌아가기'가 이 의뢰로 오게 지금 주소를 실어 보낸다(§13.8).
const route = useRoute();
const caseTo = (part: AdminSmtPartType): RouteLocationRaw | null =>
  part.refId === null
    ? null
    : {
        name: part.kind === 'parts' ? NEXT_SMARTBOM_ROUTES.case : NEXT_PCB_ROUTES.case,
        params: { id: String(part.refId) },
        query: smtCrossQuery(route.fullPath),
      };

// 직접 적는 자재 — 시키지 않은 파트(사급, §13.13)와 직접 주문하는 메탈마스크(§13.16)는 그 파트 줄에서,
// 부품을 시켰지만 일부 줄이 사급이면 따로 선 줄에서 입고를 적는다.
const supplied = computed(() => props.assembly?.supplied ?? []);
const suppliedOf = (kind: SmtPartKind): AdminSmtSuppliedType | null =>
  supplied.value.find((item) => item.kind === kind && item.reason !== 'customer_lines') ?? null;
const extraSupplied = computed(() => supplied.value.filter((item) => item.reason === 'customer_lines'));
const sentItems = computed(() => supplied.value.filter((item) => isSmtCustomerSupplied(item.reason)));
const sentDone = computed(() => sentItems.value.filter((item) => item.status !== 'waiting').length);
const inHouseItems = computed(() => supplied.value.filter((item) => item.reason === 'in_house'));
// 주문됐고 아직 배송 전이면 적을 수 있다(결제 전에도 — 자재가 입금보다 먼저 올 수 있다).
const suppliedEditable = computed(() => {
  const reason = props.assembly?.blockReason ?? null;
  return props.assembly !== null && reason !== 'ORDER_CLOSED' && reason !== 'ORDER_SHIPPED';
});

const rows = computed(() =>
  props.parts.map((part) => ({
    part,
    // 트랙에 맡긴 파트는 Case 가 말한다. 메탈마스크 · 시키지 않은 파트는 직접 적는 줄이 말한다.
    supplied: part.requested && isSmtTrackedPartKind(part.kind) ? null : suppliedOf(part.kind),
    // 시킨 메탈마스크 — 주문 전이라 아직 적을 줄이 없을 때의 안내.
    inHouse: part.requested && !isSmtTrackedPartKind(part.kind),
    label: SMT_PART_KIND_LABELS[part.kind],
    to: caseTo(part),
    caseName: part.kind === 'parts' ? `BOM Case #${String(part.refId)}` : `PCB Case #${String(part.refId)}`,
    // 만들 수 없는 이유 — 시키지 않은 공정은 조용히, 그 밖은 그대로 알린다.
    reason: part.blockReason === null ? '' : smartsmtLabel(SMT_PART_BLOCK_LABELS, part.blockReason, ''),
  })),
);
// 트랙에 맡긴 파트(Case)만 센다 — 메탈마스크는 Case 가 없다.
const trackedParts = computed(() => props.parts.filter((part) => isSmtTrackedPartKind(part.kind)));
const madeCount = computed(() => trackedParts.value.filter((part) => part.refId !== null).length);
const requestedCount = computed(() => trackedParts.value.filter((part) => part.requested).length);
// 입고 — 트랙의 파트와 직접 주문하는 메탈마스크(받지 않음도 끝난 것으로 센다).
const ownTotal = computed(() => requestedCount.value + inHouseItems.value.length);
const ownReceived = computed(
  () =>
    trackedParts.value.filter((part) => part.requested && part.received).length +
    inHouseItems.value.filter((item) => item.status !== 'waiting').length,
);

const failText = (e: unknown, fallback: string): string => (e instanceof ApiRequestError && e.message !== '' ? e.message : fallback);

async function make(kind: SmtPartKind, recreate = false): Promise<void> {
  // 메탈마스크는 Case 를 만들지 않는다(§13.16) — 단추도 없다.
  if (create.isPending.value || !isSmtTrackedPartKind(kind)) return;
  // 다시 만들기 — 옛 Case 가 협력사 견적 · 확정가째 지워진다. 한 번 더 묻는다.
  if (
    recreate &&
    !(await confirmDialog({
      title: '새 견적으로 다시 만들기',
      message: `${SMT_PART_KIND_LABELS[kind]} Case 를 지우고 지금 견적으로 새로 만듭니다. 그 Case 에서 받은 협력사 견적과 확정가도 함께 지워집니다.`,
      confirmLabel: '다시 만들기',
      tone: 'danger',
    }))
  ) {
    return;
  }
  error.value = '';
  pendingKind.value = kind;
  try {
    await create.mutateAsync({ orderRowId: props.orderRowId, kind, recreate });
  } catch (e) {
    error.value = failText(e, 'Case 를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    pendingKind.value = null;
  }
}

// ── 직접 적는 자재 입고(사급 · 메탈마스크 직접 주문) ──────────────────────────────────
async function recordSupplied(item: AdminSmtSuppliedType | null, action: SmtSuppliedAction): Promise<void> {
  if (item === null || supply.isPending.value) return;
  error.value = '';
  const inHouse = item.reason === 'in_house';
  const name = inHouse ? SMT_SUPPLIED_KIND_LABELS[item.kind] : `${SMT_SUPPLIED_KIND_LABELS[item.kind]}(사급)`;
  const fallback = '자재 입고를 적지 못했습니다. 잠시 후 다시 시도해 주세요.';
  const send = (note?: string): Promise<void> =>
    supply
      .mutateAsync({ orderRowId: props.orderRowId, body: { kind: item.kind, action, ...(note === undefined || note === '' ? {} : { note }) } })
      .then(() => undefined)
      .catch((e: unknown) => {
        throw new Error(failText(e, fallback));
      });
  if (action === 'undone') {
    if (!(await confirmDialog(`${name}의 「${item.status === 'waived' ? '받지 않음' : '입고 확인'}」을 되돌릴까요? 다시 입고 대기가 됩니다.`))) return;
    try {
      await send();
    } catch (e) {
      error.value = e instanceof Error ? e.message : fallback;
    }
    return;
  }
  // 메모를 받는 대화상자가 열린 채로 저장한다 — 실패하면 적은 글이 남는다.
  const waive = action === 'waived';
  await promptDialog({
    title: waive ? `${name} — 받지 않음` : `${name} — 입고 확인`,
    description: waive
      ? inHouse
        ? '새로 만들지 않을 때만 적어 주세요(예: 지난 주문의 메탈마스크 재사용). 조립 시작을 막지 않게 됩니다.'
        : '고객에게서 받을 자재가 없을 때만 적어 주세요(예: 보유 메탈마스크 재사용). 조립 시작을 막지 않게 됩니다.'
      : inHouse
        ? '주문한 메탈마스크가 들어왔을 때 적어 주세요. 업체 · 원가를 메모로 남겨 두면 나중에 찾기 쉽습니다. 고객 주문내역의 진행 표시도 함께 바뀝니다.'
        : '고객이 보낸 자재가 들어와 수량 · 상태를 확인했을 때 적어 주세요. 고객 주문내역의 진행 표시도 함께 바뀝니다.',
    confirmLabel: waive ? '받지 않음으로 적기' : '입고 확인',
    fields: [
      {
        name: 'note',
        label: waive ? '사유' : '메모',
        type: 'textarea',
        required: waive,
        maxlength: 500,
        placeholder: waive
          ? '예: 지난 주문의 메탈마스크를 다시 씁니다'
          : inHouse
            ? '예: ○○스텐실 · 양면 2 SET · 240,000원 · 12/5 도착'
            : '예: PCB 22장 도착(12/5), 외관 이상 없음',
      },
    ],
    submit: (values) => send(values.note ?? ''),
    errorFallback: fallback,
  });
}

// ── 조립 ─────────────────────────────────────────────────────────────────────────────
const NEXT_LABELS: Readonly<Record<SmtAssemblyStage, string>> = {
  none: '조립 전으로',
  assembling: '조립 시작',
  inspecting: '검사 시작',
  done: '조립 완료',
};
const stageVariant = (stage: SmtAssemblyStage): 'secondary' | 'info' | 'warning' | 'success' =>
  stage === 'done' ? 'success' : stage === 'inspecting' ? 'warning' : stage === 'assembling' ? 'info' : 'secondary';

/** 아직 들어오지 않은 자재 — 시킨 파트(메탈마스크 직접 주문 포함)와 고객이 보내는 자재(사급). */
const waitingNames = (a: AdminSmtAssemblyType): string[] => [
  ...a.waiting.map((kind) => SMT_PART_KIND_LABELS[kind]),
  ...a.waitingSupplied.map((kind) => `${SMT_SUPPLIED_KIND_LABELS[kind]}(사급)`),
];

const assemblyView = computed(() => {
  const a = props.assembly;
  if (a === null) return null;
  // 자재가 덜 들어온 조립 전 — 시작하려면 사유를 적는다(강제 시작).
  const waitingMaterials = a.stage === 'none' && !a.materialsReady;
  // 끝나지 않은 고객 확인 요청(§13.9) — 회신을 기다리지 않고 올리려면 사유를 적는다.
  const openEq = a.openEqs > 0;
  const needsForce = waitingMaterials || openEq;
  return {
    a,
    stageLabel: SMT_ASSEMBLY_STAGE_LABELS[a.stage],
    stageVariant: stageVariant(a.stage),
    needsForce,
    waitingMaterials,
    openEq,
    nextLabel: a.next === null ? '' : waitingMaterials ? '자재 입고 전 시작…' : openEq ? `${NEXT_LABELS[a.next]}…` : NEXT_LABELS[a.next],
    // 조립 전에는 자재가, 그 뒤에는 단계가 말한다.
    note:
      a.blockReason !== null
        ? smartsmtLabel(SMT_ASSEMBLY_ERROR_LABELS, a.blockReason, '')
        : a.stage !== 'none'
          ? ''
          : a.materialsReady
            ? requestedCount.value === 0 && a.supplied.every((item) => item.status === 'waived')
              ? '받을 자재가 없습니다 — 준비되면 시작해 주세요'
              : '자재가 모두 입고됐습니다 — 조립을 시작할 수 있습니다'
            : `입고 대기: ${waitingNames(a).join(' · ')}`,
    history: [...a.history].reverse().slice(0, 5),
  };
});

async function sendMove(body: AdminSmtAssemblyBodyType, fallback: string): Promise<void> {
  await move.mutateAsync({ orderRowId: props.orderRowId, body }).catch((e: unknown) => {
    throw new Error(failText(e, fallback));
  });
}

async function advance(): Promise<void> {
  const view = assemblyView.value;
  if (view?.a.next == null || move.isPending.value) return;
  error.value = '';
  const to = view.a.next;
  const fallback = '조립 단계를 바꾸지 못했습니다. 잠시 후 다시 시도해 주세요.';
  if (view.needsForce) {
    const waitingText = view.waitingMaterials
      ? `아직 입고되지 않은 자재가 있습니다(${waitingNames(view.a).join(' · ')}). 메탈마스크 · 고객이 보낸 자재가 들어왔으면 먼저 그 줄에서 입고 확인을 적어 주세요. 먼저 들어온 자재로 시작하는 경우에만 사유를 적고 진행해 주세요.`
      : '';
    const eqText = view.openEq
      ? `끝나지 않은 고객 확인 요청이 ${String(view.a.openEqs)}건 있습니다. 회신을 기다리지 않고 진행하는 사유를 적어 주세요.`
      : '';
    // 사유를 받는 대화상자가 열린 채로 저장한다 — 실패하면 적은 사유가 남는다.
    await promptDialog({
      title: view.waitingMaterials ? '자재 입고 전에 조립 시작' : '고객 확인이 끝나기 전에 진행',
      description: [waitingText, eqText].filter((text) => text !== '').join(' '),
      confirmLabel: view.waitingMaterials ? '조립 시작' : NEXT_LABELS[to],
      fields: [{ name: 'note', label: '사유', type: 'textarea', required: true, maxlength: 500, placeholder: '예: 부품 일부는 다음 주 입고 — TOP 면부터 조립' }],
      submit: (values) => sendMove({ to, force: true, note: values.note ?? '' }, fallback),
      errorFallback: fallback,
    });
    return;
  }
  try {
    await sendMove({ to }, fallback);
  } catch (e) {
    error.value = e instanceof Error ? e.message : fallback;
  }
}

async function revert(): Promise<void> {
  const view = assemblyView.value;
  if (view?.a.prev == null || move.isPending.value) return;
  const to = view.a.prev;
  if (!(await confirmDialog(`조립 단계를 「${SMT_ASSEMBLY_STAGE_LABELS[to]}」(으)로 되돌릴까요? 고객 주문내역의 진행 표시도 함께 바뀝니다.`))) return;
  error.value = '';
  const fallback = '조립 단계를 되돌리지 못했습니다. 잠시 후 다시 시도해 주세요.';
  try {
    await sendMove({ to }, fallback);
  } catch (e) {
    error.value = e instanceof Error ? e.message : fallback;
  }
}

// ── 고객 배송 ─────────────────────────────────────────────────────────────────────────
function closeShip(): void {
  shipOdId.value = null;
  // 대화상자는 PCB 주문 훅으로 주문을 바꾼다 — SMT 화면(주문 상태 배지 · 조립 줄)은 따로 다시 부른다.
  refresh();
}

async function finish(): Promise<void> {
  const odId = props.assembly?.odId ?? null;
  if (odId === null || complete.isPending.value) return;
  if (!(await confirmDialog('배송 완료로 처리할까요? 주문이 「완료」가 됩니다.'))) return;
  error.value = '';
  try {
    await complete.mutateAsync(odId);
    refresh();
  } catch (e) {
    error.value = failText(e, '배송 완료로 처리하지 못했습니다.');
  }
}
</script>

<template>
  <SectionCard data-testid="smt-fulfillment">
    <template #title>이행</template>
    <template #meta>
      <span data-testid="smt-fulfillment-count">
        파트 {{ madeCount }} / {{ requestedCount }}<template v-if="ownTotal > 0"> · 입고 {{ ownReceived }} / {{ ownTotal }}</template><template v-if="sentItems.length > 0"> · 사급 {{ sentDone }} / {{ sentItems.length }}</template>
        — PCB · 부품은 각 Case 에서 견적부터 하던 대로, 메탈마스크는 직접 주문해 여기서 입고를 적고, SMT 조립은 자재가 입고된 뒤 직접 합니다
      </span>
    </template>
    <!-- 띠 자리는 늘 둔다 — SectionCard 는 슬롯이 있는지를 처음 한 번만 본다. -->
    <template #notice>
      <NoticeBand v-if="error !== ''" tone="destructive" role="alert">{{ error }}</NoticeBand>
    </template>

    <ul class="flex flex-col divide-y text-sm">
      <li
        v-for="row in rows"
        :key="row.part.kind"
        class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0"
        :data-testid="`smt-part-${row.part.kind}`"
      >
        <span class="w-24 shrink-0 font-medium">{{ row.label }}</span>
        <template v-if="row.to !== null">
          <Badge variant="info">{{ row.caseName }}</Badge>
          <Badge v-if="row.part.received" variant="success" data-testid="smt-part-received">입고 완료</Badge>
          <!-- 새 견적이 와서 이 파트의 내용이 Case 를 만든 견적과 달라졌다(§13.8) — Case 에서 맞추거나 다시 만든다. -->
          <Badge v-if="row.part.stale" variant="warning" data-testid="smt-part-stale">새 견적과 다름</Badge>
          <span class="text-muted-foreground min-w-0 flex-1" data-testid="smt-part-summary">{{ row.part.summary ?? '' }}</span>
          <Button
            v-if="row.part.stale"
            variant="ghost"
            size="xs"
            :disabled="create.isPending.value"
            data-testid="smt-part-recreate"
            @click="void make(row.part.kind, true)"
          >
            <Spinner v-if="pendingKind === row.part.kind" />
            다시 만들기
          </Button>
          <Button variant="outline" size="xs" as-child>
            <RouterLink :to="row.to" data-testid="smt-part-open">
              Case 열기
              <ArrowRightIcon />
            </RouterLink>
          </Button>
        </template>
        <template v-else-if="row.supplied !== null">
          <!-- 시키지 않은 파트(사급, §13.13) · 직접 주문하는 메탈마스크(§13.16) — 입고를 여기서 적는다. -->
          <SmtSuppliedRow
            :item="row.supplied"
            :editable="suppliedEditable"
            :busy="supply.isPending.value"
            @record="(action) => void recordSupplied(row.supplied, action)"
          />
        </template>
        <template v-else-if="row.inHouse">
          <span class="text-muted-foreground min-w-0 flex-1" data-testid="smt-part-in-house">업체에 직접 주문합니다 — 주문된 뒤 여기서 입고를 적습니다</span>
        </template>
        <template v-else-if="!row.part.requested">
          <span class="text-muted-foreground min-w-0 flex-1">이 의뢰에서 시키지 않음</span>
        </template>
        <template v-else>
          <span class="text-muted-foreground min-w-0 flex-1" data-testid="smt-part-reason">
            {{ row.part.creatable ? '아직 Case 가 없습니다' : row.reason }}
          </span>
          <!-- 다른 환경의 SmartSMT 에서 받은 견적 — 붙어 있는 BOM 파일로 이 환경의 견적을 만든다(로컬 개발 전용, §13.18). -->
          <SmtBomBuild v-if="row.part.kind === 'parts' && row.part.blockReason === 'NO_BOM_QUOTE'" :order-row-id="orderRowId" />
          <Button
            size="xs"
            :disabled="!row.part.creatable || create.isPending.value"
            data-testid="smt-part-create"
            @click="void make(row.part.kind)"
          >
            <Spinner v-if="pendingKind === row.part.kind" />
            Case 만들기
          </Button>
        </template>
      </li>

      <!-- 부품을 시켰지만 일부 줄은 사급 — 시킨 부품(위의 Case)과 따로 들어온다. -->
      <li
        v-for="item in extraSupplied"
        :key="`supplied-${item.kind}`"
        class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
        :data-testid="`smt-supplied-${item.kind}`"
      >
        <span class="w-24 shrink-0 font-medium">{{ SMT_SUPPLIED_KIND_LABELS[item.kind] }}</span>
        <SmtSuppliedRow :item="item" :editable="suppliedEditable" :busy="supply.isPending.value" @record="(action) => void recordSupplied(item, action)" />
      </li>

      <!-- SMT 조립(§13.7) — 자재가 모이면 직접 조립하고, 끝나면 고객에게 보낸다. -->
      <li v-if="assemblyView !== null" class="flex flex-col gap-2 py-2 last:pb-0" data-testid="smt-assembly-track">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span class="w-24 shrink-0 font-medium">SMT 조립</span>
          <Badge :variant="assemblyView.stageVariant" data-testid="smt-assembly-stage">{{ assemblyView.stageLabel }}</Badge>
          <Badge v-if="assemblyView.a.odStatus === '배송'" variant="info">배송 중</Badge>
          <Badge v-else-if="assemblyView.a.odStatus === '완료'" variant="success">배송 완료</Badge>
          <Badge v-if="assemblyView.a.openEqs > 0" variant="warning" data-testid="smt-assembly-eq">확인 요청 {{ assemblyView.a.openEqs }}건 진행 중</Badge>
          <span class="text-muted-foreground min-w-0 flex-1" data-testid="smt-assembly-note">{{ assemblyView.note }}</span>
          <Button
            v-if="assemblyView.a.prev !== null"
            variant="ghost"
            size="xs"
            :disabled="move.isPending.value"
            data-testid="smt-assembly-revert"
            @click="void revert()"
          >
            <Undo2Icon />
            되돌리기
          </Button>
          <Button
            v-if="assemblyView.a.next !== null"
            size="xs"
            :variant="assemblyView.needsForce ? 'outline' : 'default'"
            :disabled="move.isPending.value"
            data-testid="smt-assembly-next"
            @click="void advance()"
          >
            <Spinner v-if="move.isPending.value" />
            {{ assemblyView.nextLabel }}
          </Button>
          <Button v-if="assemblyView.a.canShip" size="xs" data-testid="smt-assembly-ship" @click="shipOdId = assemblyView.a.odId">
            배송 처리
          </Button>
          <Button
            v-if="assemblyView.a.canComplete"
            variant="outline"
            size="xs"
            :disabled="complete.isPending.value"
            data-testid="smt-assembly-complete"
            @click="void finish()"
          >
            배송 완료 처리
          </Button>
        </div>
        <ol v-if="assemblyView.history.length > 0" class="text-muted-foreground flex flex-col gap-0.5 pl-27 text-xs" data-testid="smt-assembly-history">
          <li v-for="event in assemblyView.history" :key="event.at">
            {{ smtDateTime(event.at) }} · {{ event.by }} · {{ SMT_ASSEMBLY_STAGE_LABELS[event.from] }} → {{ SMT_ASSEMBLY_STAGE_LABELS[event.to] }}
            <template v-if="event.forced"> · {{ event.from === 'none' ? '자재 입고 · 고객 확인 전 시작' : '고객 확인 전 진행' }}</template>
            <template v-if="event.note !== null"> — {{ event.note }}</template>
          </li>
        </ol>
      </li>
    </ul>

    <CustomerShipDialog
      :od-id="shipOdId"
      :incomplete-receipt="false"
      :customer-label="customerLabel"
      :project-name="projectName"
      @close="closeShip"
    />
  </SectionCard>
</template>
