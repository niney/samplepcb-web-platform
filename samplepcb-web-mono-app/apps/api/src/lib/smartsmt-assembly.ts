import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { SMT_ASSEMBLY_STAGES, SMT_PART_KINDS, isSmtCustomerSupplied, smtInspectionHoldText } from '@sp/api-contract';
import type {
  AdminSmtAssemblyBodyType,
  AdminSmtAssemblyEventType,
  AdminSmtAssemblyType,
  AdminSmtInspectionHoldType,
  AdminSmtOrderMateType,
  AdminSmtSuppliedBodyType,
  AdminSmtSuppliedType,
  CustomerOrderProgressItemType,
  SmtAssemblyError,
  SmtAssemblyStage,
  SmtPartKind,
  SmtProgressStageType,
  SmtSuppliedError,
} from '@sp/api-contract';
import { getCartRowsByOdId, isCanceledCartStatus } from './g5-db';
import { prisma } from './prisma';
import { loadSmtDeliveries } from './smartsmt-delivery';
import { countOpenSmtEqs } from './smartsmt-eq';
import { loadSmtInspectionHolds } from './smartsmt-inspection-hold';
import { loadSmtMaterials, requestedSmtKinds } from './smartsmt-materials';
import type { SmtMaterialRow } from './smartsmt-materials';
import { smtOrderTitle } from './smartsmt-orders';
import { SHIPPED_OD } from './smartsmt-paid-lines';
import { loadSmtShopOrders } from './smartsmt-shop-order';
import { SMT_SUPPLY_SELECT, isSmtAssembled, loadSmtSupplied, orderedSmtProcesses } from './smartsmt-supplied';
import { loadSmtWorkLines } from './smartsmt-work-order';

// ── SMT 생산 — samplepcb 가 직접 하는 단계 (docs/SMARTSMT_INTEGRATION.md §13.7 · §23) ───────────────────
// PCB · 메탈마스크 · 부품은 협력 트랙이 단계를 말해 주지만 생산(조립)은 우리 손의 일이라 의뢰(sp_smt_order.assemblyStatus)에 직접 적는다.
//   자재 검수(null) → 키팅 → SMT 작업 → 조립 검사 → 배송 준비(done). 한 칸씩 올리고 내린다(실수는 내려서 고친다).
//   · 자재 검수는 작업지시서의 줄을 모두 확인하면 끝난다(§23.6, lib/smartsmt-work-order.ts) — 확인하지 않은 줄이 있으면 넘어가지 못한다.
//     모자란 줄도 사유를 적으면 확인되므로 여기에는 넘기는 길(force)을 두지 않는다.
//   · 검수는 자재가 모두 들어온 뒤에 마친다 — 트랙에 맡긴 파트(PCB · 메탈마스크 · 부품)는 그 트랙의 입고 확인(lib/smartsmt-materials.ts),
//     고객이 보내는 자재(사급, §13.13)와 협력 Case 없는 메탈마스크(§19) · PCB(§34.4)는 담당자가 적은 입고(lib/smartsmt-supplied.ts). 부분 입고처럼 먼저 시작해야 하면 사유를 적고 강제로 시작한다 —
//     기록(assemblyHistory)에 forced 로 남는다. 그때는 오지 않은 것을 확인할 수 없으므로 작업지시서를 묻지 않는다.
//   · 끝나지 않은 고객 확인 요청(§13.9)이 있으면 단계를 올릴 때도 사유를 적는다 — 회신을 기다리지 않고 진행한 기록이 남는다.
//   · 결제된 주문에서만 바꾼다. 고객에게 배송한 뒤(배송 · 완료)에는 바꾸지 않는다.
//   · 조립 검사를 마치면(done) 고객 배송이 열린다 — 배송은 주문 하나로 나가므로 같은 주문의 다른 의뢰도 끝나 있어야 한다.
//     통합 주문의 force-status 가 같은 판정(isSmtFinished)으로 다시 본다(loadSmtOrderShippingReadiness).
//   · 조립을 시키지 않은 의뢰(공정 목록에 smt 가 없다)에는 이 단계가 없다 — 시킨 것이 모두 들어오면 바로 배송한다.
// 주문 상태(od)는 건드리지 않는다. 고객 화면은 이 단계를 /api/order-progress 의 smt 트랙으로 읽는다(자재 검수 · 키팅은 우리 안의 준비라 보이지 않는다).

const HISTORY_LIMIT = 50;

export const smtAssemblyStageOf = (value: string | null | undefined): SmtAssemblyStage =>
  SMT_ASSEMBLY_STAGES.find((stage) => stage === value) ?? 'none';

const asText = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** 저장된 기록을 읽는다 — 모양이 깨진 줄은 버린다. */
export function readSmtAssemblyHistory(value: Prisma.JsonValue | null | undefined): AdminSmtAssemblyEventType[] {
  if (!Array.isArray(value)) return [];
  const out: AdminSmtAssemblyEventType[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const at = asText(raw.at);
    if (at === null) continue;
    out.push({
      from: smtAssemblyStageOf(asText(raw.from)),
      to: smtAssemblyStageOf(asText(raw.to)),
      at,
      by: asText(raw.by) ?? '',
      note: asText(raw.note),
      forced: raw.forced === true,
      shipped: raw.shipped === true,
      shippedHeld: asText(raw.shippedHeld),
    });
  }
  return out;
}

// ── 고객에게 보이는 진행 ─────────────────────────────────────────────────────────────────

/** 협력 Case 의 진행이 대신 말하는 줄인가 — 시킨 메탈마스크에 Case 가 있고 아직 적은 것이 없다(§19). 대기로 세지 않는다. */
const isSmtTrackWaiting = (row: AdminSmtSuppliedType): boolean => row.tracked && row.status === 'waiting';

const PART_NOUNS: Readonly<Record<SmtPartKind, string>> = { pcb: 'PCB', stencil: '메탈마스크', parts: '부품' };

export interface SmtProgressView {
  stage: SmtProgressStageType;
  label: string;
  shortLabel: string;
  /** 자재 일부만 들어왔다. */
  partial: boolean;
}

/**
 * 순수 판정 — 생산 단계 + 트랙 파트의 자재 상태 + 직접 적는 자재의 입고 → 고객 단계. SMT 작업을 시작했으면 그 단계가 말한다
 * (키팅까지는 자재가 말한다). 조립을 시키지 않은 의뢰(assembled=false)에는 조립을 기다린다고 말하지 않는다.
 * 사급 자재는 고객이 보내는 것이라 문구가 그렇게 말한다("보내 주실 자재"). 협력 Case 없는 메탈마스크 · PCB 는 우리 일이라
 * 트랙의 파트처럼 "메탈마스크 준비 중 · 입고 완료"로 말한다(Case 가 있으면 materials 가 말한다). 받지 않기로 한 자재는 싣지 않는다.
 */
export function resolveSmtProgress(
  stage: SmtAssemblyStage,
  materials: readonly SmtMaterialRow[],
  supplied: readonly AdminSmtSuppliedType[] = [],
  assembled = true,
): SmtProgressView {
  if (stage === 'done') return { stage: 'smt_assembled', label: '조립 완료 — 배송 준비 중', shortLabel: '조립 완료', partial: false };
  if (stage === 'inspecting') return { stage: 'smt_inspecting', label: 'SMT 조립 검사 중', shortLabel: '검사 중', partial: false };
  if (stage === 'assembling') return { stage: 'smt_assembling', label: 'SMT 조립 중', shortLabel: '조립 중', partial: false };
  const live = supplied.filter((row) => row.status !== 'waived' && !isSmtTrackWaiting(row));
  const sent = live.filter((row) => isSmtCustomerSupplied(row.reason));
  // 우리가 들이는 자재 — 트랙의 파트와 Case 없는 메탈마스크 · PCB. 파트 순서(PCB · 메탈마스크 · 부품)로 말한다.
  const own = [
    ...materials.map((row) => ({ kind: row.kind, received: row.received, text: row.shortLabel })),
    ...live
      .filter((row) => !isSmtCustomerSupplied(row.reason))
      .map((row) => ({ kind: row.kind, received: row.status === 'received', text: row.status === 'received' ? '입고 완료' : '준비 중' })),
  ].sort((a, b) => SMT_PART_KINDS.indexOf(a.kind) - SMT_PART_KINDS.indexOf(b.kind));
  // 조립을 시키지 않은 의뢰 — 시킨 것이 들어오면 바로 보낸다. 조립을 기다린다고 말하지 않는다(§23).
  if (!assembled && own.every((row) => row.received) && sent.every((row) => row.status === 'received')) {
    return { stage: 'smt_materials_ready', label: '입고 완료 — 배송 준비 중', shortLabel: '배송 준비', partial: false };
  }
  // 받을 자재가 없다(조립만 · 사급을 모두 받지 않기로 했다) — '입고 완료'라고 말하지 않는다.
  if (own.length === 0 && sent.length === 0) {
    return { stage: 'smt_materials_ready', label: '조립 준비 중', shortLabel: '조립 준비', partial: false };
  }
  if (own.every((row) => row.received) && sent.every((row) => row.status === 'received')) {
    return { stage: 'smt_materials_ready', label: '자재 입고 완료 — 조립 대기', shortLabel: '자재 입고 완료', partial: false };
  }
  // 사급은 종류를 묶어 한 덩이로 말한다 — "보내 주실 자재(메탈마스크 · 부품) 입고 대기".
  const nounsOf = (status: 'received' | 'waiting'): string =>
    sent
      .filter((row) => row.status === status)
      .map((row) => PART_NOUNS[row.kind])
      .join(' · ');
  const arrived = nounsOf('received');
  const awaited = nounsOf('waiting');
  const detail = [
    ...own.map((row) => `${PART_NOUNS[row.kind]} ${row.text}`),
    ...(arrived === '' ? [] : [`보내 주신 자재(${arrived}) 입고 완료`]),
    ...(awaited === '' ? [] : [`보내 주실 자재(${awaited}) 입고 대기`]),
  ].join(' · ');
  return {
    stage: 'smt_materials',
    label: `자재 준비 중 — ${detail}`,
    shortLabel: '자재 준비',
    partial: own.some((row) => row.received) || sent.some((row) => row.status === 'received'),
  };
}

const STATE_SELECT = {
  id: true,
  orderId: true,
  title: true,
  ctId: true,
  orderedQuoteId: true,
  latestQuoteId: true,
  assemblyStatus: true,
  assemblyHistory: true,
  parts: { select: { kind: true, refId: true } },
  latestQuote: { select: { files: true } },
} satisfies Prisma.SpSmtOrderSelect;
type StateOrder = Prisma.SpSmtOrderGetPayload<{ select: typeof STATE_SELECT }>;

interface SmtAssemblyState {
  stage: SmtAssemblyStage;
  /** 조립을 시킨 의뢰인가. */
  assembled: boolean;
  materials: SmtMaterialRow[];
  /** 직접 적는 자재와 그 입고 — 사급(§13.13) · 시킨 메탈마스크(§19) · Case 없는 PCB(§34.4). */
  supplied: AdminSmtSuppliedType[];
  materialsReady: boolean;
  /** 들어온 자재 수 / 받을 자재 수 — 「선적·입고」의 줄 수와 같다. 받지 않기로 한 것도 끝난 것이다. */
  arrived: number;
  materialTotal: number;
  dueOn: string | null;
  quantity: number | null;
}

/** 이 의뢰에서 할 일이 끝나 보낼 수 있는가 — 조립 검사를 마쳤거나, 조립을 시키지 않았고 시킨 것이 모두 들어왔다. */
const isSmtFinished = (state: SmtAssemblyState): boolean => state.stage === 'done' || (!state.assembled && state.materialsReady);

/** 의뢰의 생산 단계와 자재 — 시킨 파트 · 사급 자재는 주문한 견적(없으면 마지막 견적)의 공정으로 본다. */
async function loadState(order: StateOrder): Promise<SmtAssemblyState> {
  const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
  const quote =
    quoteRowId === null
      ? null
      : await prisma.spSmtQuote.findUnique({ where: { id: quoteRowId }, select: { id: true, ...SMT_SUPPLY_SELECT, suppliedPartLines: true, quantity: true, dueOn: true } });
  const tracked = await loadSmtMaterials(requestedSmtKinds(orderedSmtProcesses(quote)), order.parts);
  const stencilRefId = tracked.find((row) => row.kind === 'stencil')?.refId ?? null;
  const supplied = await loadSmtSupplied(order.id, quote, {
    stencil: stencilRefId === null ? null : { poIssued: (await prisma.spPcbPo.count({ where: { specId: stencilRefId } })) > 0 },
    pcb: tracked.some((row) => row.kind === 'pcb'),
  });
  // 이미 입고 확인 · 받지 않음으로 적은 메탈마스크는 그 기록이 Case 보다 앞선다 — 두 번 세지 않는다.
  const isSettledMask = supplied.some((row) => row.kind === 'stencil' && row.reason === 'in_house' && row.status !== 'waiting');
  const materials = isSettledMask ? tracked.filter((row) => row.kind !== 'stencil') : tracked;
  const recorded = supplied.filter((row) => !isSmtTrackWaiting(row));
  const arrived = materials.filter((row) => row.received).length + recorded.filter((row) => row.status !== 'waiting').length;
  const materialTotal = materials.length + recorded.length;
  return {
    stage: smtAssemblyStageOf(order.assemblyStatus),
    assembled: isSmtAssembled(quote?.processes),
    materials,
    supplied,
    materialsReady: arrived === materialTotal,
    arrived,
    materialTotal,
    dueOn: quote?.dueOn ?? null,
    quantity: quote?.quantity ?? null,
  };
}

/** 아직 들어오지 않은 사급 자재 — 고객이 보내는 것만. */
const waitingSuppliedOf = (supplied: readonly AdminSmtSuppliedType[]): SmtPartKind[] =>
  supplied.filter((row) => row.status === 'waiting' && isSmtCustomerSupplied(row.reason)).map((row) => row.kind);

/** 아직 들어오지 않은 시킨 파트 — 트랙의 파트와 Case 없는 메탈마스크 · PCB(파트 순서). */
const waitingOf = (state: SmtAssemblyState): SmtPartKind[] =>
  [
    ...state.materials.filter((row) => !row.received).map((row) => row.kind),
    ...state.supplied.filter((row) => row.status === 'waiting' && !row.tracked && !isSmtCustomerSupplied(row.reason)).map((row) => row.kind),
  ].sort((a, b) => SMT_PART_KINDS.indexOf(a) - SMT_PART_KINDS.indexOf(b));

/** 의뢰 행 번호 → 고객 진행. 관리자 주문 · 결제 큐가 줄마다 보인다. */
export async function loadSmtProgressByOrderIds(orderRowIds: readonly bigint[]): Promise<Map<bigint, SmtProgressView>> {
  const out = new Map<bigint, SmtProgressView>();
  if (orderRowIds.length === 0) return out;
  const orders = await prisma.spSmtOrder.findMany({ where: { id: { in: [...new Set(orderRowIds)] } }, select: STATE_SELECT });
  for (const order of orders) {
    const state = await loadState(order);
    out.set(order.id, resolveSmtProgress(state.stage, state.materials, state.supplied, state.assembled));
  }
  return out;
}

/**
 * 카트행들 → SMT 의뢰별 진행 항목(/api/order-progress 의 smt 트랙). `mbId` null 은 주인 대조 생략(관리자 전용).
 * 취소류 줄은 항목을 내지 않는다(다른 트랙과 같은 규칙).
 */
export async function listSmtProgressForLines(
  lines: readonly { ctId: number; ctStatus: string }[],
  mbId: string | null,
): Promise<CustomerOrderProgressItemType[]> {
  const ctIds = lines.filter((line) => !isCanceledCartStatus(line.ctStatus)).map((line) => line.ctId);
  if (ctIds.length === 0) return [];
  const orders = await prisma.spSmtOrder.findMany({
    where: { ctId: { in: ctIds }, ...(mbId === null ? {} : { ownerMbId: mbId }) },
    select: STATE_SELECT,
  });
  const out: CustomerOrderProgressItemType[] = [];
  for (const order of orders) {
    const state = await loadState(order);
    const view = resolveSmtProgress(state.stage, state.materials, state.supplied, state.assembled);
    out.push({
      track: 'smt',
      refId: String(order.id),
      ctId: order.ctId,
      projectName: smtOrderTitle(order.title, order.latestQuote?.files ?? null, order.orderId),
      reorderRound: 0,
      stage: view.stage,
      label: view.label,
      shortLabel: view.shortLabel,
      partial: view.partial,
      coordFile: null,
      noAssembly: !state.assembled,
    });
  }
  return out;
}

// ── 관리자 — 생산 · 납품 목록 ────────────────────────────────────────────────────────────

export interface SmtQueueState {
  stage: SmtAssemblyStage;
  /** 지금 단계로 바꾼 때와 사람 — 자재 검수면 null. */
  stageAt: string | null;
  stageBy: string | null;
  assembled: boolean;
  /** 이 의뢰에서 할 일이 끝났다 — 같은 주문의 다른 의뢰까지 끝나야 배송한다. */
  finished: boolean;
  materialsReady: boolean;
  arrived: number;
  materialTotal: number;
  waiting: SmtPartKind[];
  /** 아직 들어오지 않은 사급 자재. */
  waitingSupplied: SmtPartKind[];
  openEqs: number;
  dueOn: string | null;
  quantity: number | null;
}

/** 의뢰 행 번호 → 생산 단계 · 자재 · 열린 확인 요청. 「생산·납품」 목록(lib/smartsmt-queue.ts)이 줄마다 붙인다. */
export async function loadSmtQueueStates(orderRowIds: readonly bigint[]): Promise<Map<bigint, SmtQueueState>> {
  const out = new Map<bigint, SmtQueueState>();
  const ids = [...new Set(orderRowIds)];
  if (ids.length === 0) return out;
  const [orders, open] = await Promise.all([
    prisma.spSmtOrder.findMany({ where: { id: { in: ids } }, select: STATE_SELECT }),
    prisma.spSmtEq.findMany({ where: { orderRefId: { in: ids }, status: { in: ['requested', 'answered'] } }, select: { orderRefId: true } }),
  ]);
  const openEqs = new Map<bigint, number>();
  for (const row of open) openEqs.set(row.orderRefId, (openEqs.get(row.orderRefId) ?? 0) + 1);
  for (const order of orders) {
    const state = await loadState(order);
    const reached = state.stage === 'none' ? undefined : readSmtAssemblyHistory(order.assemblyHistory).filter((event) => event.to === state.stage && !event.shipped).at(-1);
    out.set(order.id, {
      stage: state.stage,
      stageAt: reached?.at ?? null,
      stageBy: reached?.by ?? null,
      assembled: state.assembled,
      finished: isSmtFinished(state),
      materialsReady: state.materialsReady,
      arrived: state.arrived,
      materialTotal: state.materialTotal,
      waiting: waitingOf(state),
      waitingSupplied: waitingSuppliedOf(state.supplied),
      openEqs: openEqs.get(order.id) ?? 0,
      dueOn: state.dueOn,
      quantity: state.quantity,
    });
  }
  return out;
}

// ── 같은 주문의 다른 의뢰 ──────────────────────────────────────────────────────────────────

/** 한 주문에 담긴 의뢰 하나. */
export interface SmtOrderEntry {
  id: bigint;
  title: string;
  /** 상세로 가는 견적 행 번호 — 주문한 견적, 없으면 마지막 견적. */
  quoteRowId: number | null;
}
interface SmtOrderMates {
  /** 이 주문에 담긴 SMT 의뢰. */
  orders: SmtOrderEntry[];
  /** 아직 끝나지 않은 의뢰. */
  unfinished: { id: bigint; mate: AdminSmtOrderMateType }[];
}

const entryOf = (order: StateOrder): SmtOrderEntry => {
  const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
  return { id: order.id, title: smtOrderTitle(order.title, order.latestQuote?.files ?? null, order.orderId), quoteRowId: quoteRowId === null ? null : Number(quoteRowId) };
};

/** 이 주문의 살아 있는 줄에 담긴 SMT 의뢰 — 취소된 줄은 세지 않는다. */
async function findSmtOrdersOf(odId: string): Promise<StateOrder[]> {
  const ctIds = (await getCartRowsByOdId(odId))
    .filter((row) => row.ctStatus !== '쇼핑' && !isCanceledCartStatus(row.ctStatus))
    .map((row) => row.ctId);
  return ctIds.length === 0 ? [] : prisma.spSmtOrder.findMany({ where: { ctId: { in: ctIds } }, select: STATE_SELECT });
}

/** 이 주문에 담긴 SMT 의뢰 가운데 아직 끝나지 않은 것 — 배송은 주문 하나로 나가므로 화면과 게이트가 같은 것을 본다. */
async function loadSmtOrderMates(odId: string): Promise<SmtOrderMates> {
  const orders = await findSmtOrdersOf(odId);
  const unfinished: SmtOrderMates['unfinished'] = [];
  for (const order of orders) {
    if (isSmtFinished(await loadState(order))) continue;
    const { id, title, quoteRowId } = entryOf(order);
    unfinished.push({ id, mate: { orderRowId: Number(id), orderId: order.orderId, title, quoteRowId } });
  }
  return { orders: orders.map(entryOf), unfinished };
}

// ── 관리자 — 생산 카드 ───────────────────────────────────────────────────────────────────

async function buildAssembly(order: StateOrder): Promise<AdminSmtAssemblyType | null> {
  const shop = (await loadSmtShopOrders([order])).get(order.id);
  // 주문되지 않은 의뢰(담지 않음 · 장바구니)에는 생산이 없다.
  if (shop === undefined || (shop.state !== 'ordered' && shop.state !== 'canceled')) return null;
  const shipped = shop.odStatus !== null && SHIPPED_OD.has(shop.odStatus);
  const blockReason: SmtAssemblyError | null =
    shop.state === 'canceled' ? 'ORDER_CLOSED' : !shop.isPaid ? 'NOT_PAID' : shipped ? 'ORDER_SHIPPED' : null;
  // 기다릴 다른 의뢰는 배송을 앞둔 주문에만 뜻이 있다. 작업지시서(§23.6)는 생산을 움직일 수 있는 의뢰와 보낸 의뢰에서 센다 —
  // 보낸 뒤에도 자재 검수를 어디까지 했는지(확인 수 · 사유)는 이력으로 보여야 한다(12-19: 배송 뒤 「작업지시서 확인 127/127」이 사라졌다).
  const [state, openEqs, mates, deliveries, work] = await Promise.all([
    loadState(order),
    countOpenSmtEqs(order.id),
    blockReason !== null || shop.odId === null ? null : loadSmtOrderMates(shop.odId),
    shop.odId === null ? null : loadSmtDeliveries([shop.odId]),
    blockReason === null || blockReason === 'ORDER_SHIPPED' ? loadSmtWorkLines(order.id) : null,
  ]);
  const waitingMates = (mates?.unfinished ?? []).filter(({ id }) => id !== order.id).map(({ mate }) => mate);
  const canShip = blockReason === null && isSmtFinished(state) && waitingMates.length === 0;
  const index = SMT_ASSEMBLY_STAGES.indexOf(state.stage);
  // 조립을 시키지 않은 의뢰에는 올리고 내릴 단계가 없다.
  const movable = blockReason === null && state.assembled;
  return {
    stage: state.stage,
    assembled: state.assembled,
    arrived: state.arrived,
    materialTotal: state.materialTotal,
    materialsReady: state.materialsReady,
    waiting: waitingOf(state),
    supplied: state.supplied,
    waitingSupplied: waitingSuppliedOf(state.supplied),
    openEqs,
    workCheck: work?.progress ?? null,
    next: movable ? (SMT_ASSEMBLY_STAGES[index + 1] ?? null) : null,
    prev: movable && index > 0 ? (SMT_ASSEMBLY_STAGES[index - 1] ?? null) : null,
    blockReason,
    odId: shop.odId,
    odStatus: shop.odStatus,
    waitingMates,
    canShip,
    // 배송은 주문 하나로 나가므로 같은 주문의 다른 의뢰 것도 함께 본다(§26).
    inspectionHolds: canShip ? await loadSmtInspectionHolds(mates?.orders ?? []) : [],
    canComplete: shop.state === 'ordered' && shop.odStatus === '배송',
    delivery: shop.odId === null ? null : (deliveries?.get(shop.odId) ?? null),
    history: readSmtAssemblyHistory(order.assemblyHistory),
  };
}

/** 의뢰의 생산 카드 — 주문되지 않은 의뢰 · 없는 의뢰는 null. */
export async function loadSmtAssembly(orderRowId: bigint): Promise<AdminSmtAssemblyType | null> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: STATE_SELECT });
  return order === null ? null : buildAssembly(order);
}

export type SmtAssemblyMoveResult = { ok: true; assembly: AdminSmtAssemblyType } | { ok: false; error: SmtAssemblyError };

/**
 * 생산 단계를 한 칸 올리거나 내린다. 결제된 · 아직 배송하지 않은 주문에서만 된다.
 * 검수 완료(자재 검수 → 키팅)는 자재가 모두 입고되고 작업지시서를 모두 확인해야 하고, 올릴 때는 끝나지 않은 고객 확인 요청이 없어야 한다.
 * 자재와 확인 요청은 force + 사유로 넘길 수 있다(내리는 것은 막지 않는다). 사유를 적고 시작한 뒤에는 자재를 다시 묻지 않는다.
 */
export async function moveSmtAssembly(
  orderRowId: bigint,
  body: AdminSmtAssemblyBodyType,
  actor: string,
  log: FastifyBaseLogger,
): Promise<SmtAssemblyMoveResult> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: STATE_SELECT });
  if (order === null) return { ok: false, error: 'NOT_FOUND' };
  const view = await buildAssembly(order);
  if (view === null) return { ok: false, error: 'NOT_PAID' };
  if (view.blockReason !== null) return { ok: false, error: view.blockReason as SmtAssemblyError };
  if (!view.assembled) return { ok: false, error: 'NOT_ASSEMBLED' };

  const from = SMT_ASSEMBLY_STAGES.indexOf(view.stage);
  const to = SMT_ASSEMBLY_STAGES.indexOf(body.to);
  if (Math.abs(to - from) !== 1) return { ok: false, error: 'INVALID_TRANSITION' };

  // 자재는 다 왔는데 확인하지 않은 줄이 있다 — 사유로 넘기지 않는다(모자란 줄은 그 줄에 사유를 적고 확인한다).
  if (to > from && view.stage === 'none' && view.materialsReady && view.workCheck !== null && view.workCheck.done < view.workCheck.total) {
    return { ok: false, error: 'CHECK_INCOMPLETE' };
  }

  const note = body.note === undefined || body.note === '' ? null : body.note;
  let forced = false;
  const gate: SmtAssemblyError | null =
    to < from ? null : view.stage === 'none' && !view.materialsReady ? 'MATERIALS_NOT_READY' : view.openEqs > 0 ? 'EQ_OPEN' : null;
  if (gate !== null) {
    if (body.force !== true) return { ok: false, error: gate };
    if (note === null) return { ok: false, error: 'NOTE_REQUIRED' };
    forced = true;
  }

  const event: AdminSmtAssemblyEventType = {
    from: view.stage,
    to: body.to,
    at: new Date().toISOString(),
    by: actor.slice(0, 60),
    note,
    forced,
    shipped: false,
    shippedHeld: null,
  };
  const history: Prisma.InputJsonValue = [...view.history, event].slice(-HISTORY_LIMIT);
  // 읽은 뒤 누가 먼저 바꿨으면 건드리지 않는다 — 두 사람이 같은 단추를 눌러 두 칸 가는 일을 막는다.
  const updated = await prisma.spSmtOrder.updateMany({
    where: { id: order.id, assemblyStatus: order.assemblyStatus },
    data: { assemblyStatus: body.to === 'none' ? null : body.to, assemblyHistory: history },
  });
  if (updated.count === 0) return { ok: false, error: 'INVALID_TRANSITION' };
  log.info({ orderId: order.orderId, from: view.stage, to: body.to, forced, by: actor }, 'smartsmt: 생산 단계 변경');

  const fresh = await loadSmtAssembly(order.id);
  return fresh === null ? { ok: false, error: 'NOT_FOUND' } : { ok: true, assembly: fresh };
}

// ── 직접 적는 자재 입고 — 사급(§13.13) · 시킨 메탈마스크(§19) · Case 없는 PCB(§34.4) ──────────────────────

export type SmtSuppliedRecordResult = { ok: true; assembly: AdminSmtAssemblyType } | { ok: false; error: SmtSuppliedError };

/**
 * 고객이 보낸 자재 · 시킨 메탈마스크 · Case 없는 PCB 의 입고를 적는다 — 입고 확인 · 받지 않음(사유) · 되돌리기. 주문된 · 아직 배송하지 않은 의뢰에서만 된다.
 * 결제 전에도 적는다(자재가 입금보다 먼저 올 수 있다). 조립을 시작한 뒤에도 적을 수 있다 — 강제로 시작한 뒤 자재가 온 경우다.
 */
export async function recordSmtSupplied(
  orderRowId: bigint,
  body: AdminSmtSuppliedBodyType,
  actor: string,
  log: FastifyBaseLogger,
): Promise<SmtSuppliedRecordResult> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: STATE_SELECT });
  if (order === null) return { ok: false, error: 'NOT_FOUND' };
  const view = await buildAssembly(order);
  if (view === null) return { ok: false, error: 'NOT_ORDERED' };
  if (view.blockReason === 'ORDER_CLOSED' || view.blockReason === 'ORDER_SHIPPED') return { ok: false, error: view.blockReason };

  const row = view.supplied.find((item) => item.kind === body.kind);
  if (row === undefined) return { ok: false, error: 'NOT_EXPECTED' };
  // 적힌 것은 되돌린 뒤에 다시 적는다 — 입고 확인을 받지 않음으로 덮어쓰는 실수를 막는다.
  if (body.action === 'undone' ? row.status === 'waiting' : row.status !== 'waiting') return { ok: false, error: 'INVALID_TRANSITION' };
  // 협력 Case 가 있는 메탈마스크(§19) — 입고는 그 Case 의 선적에서 확인한다. 보유한 것을 쓰기로 했을 때만, 발주 전에 "받지 않음"으로 적는다.
  if (row.tracked && body.action === 'received') return { ok: false, error: 'TRACKED' };
  if (body.action === 'waived' && !row.waivable) return { ok: false, error: 'PO_ISSUED' };
  const note = body.note === undefined || body.note === '' ? null : body.note;
  if (body.action === 'waived' && note === null) return { ok: false, error: 'NOTE_REQUIRED' };

  await prisma.spSmtSupplied.create({
    data: { orderRefId: order.id, kind: body.kind, action: body.action, note, actor: actor.slice(0, 60) },
  });
  log.info({ orderId: order.orderId, kind: body.kind, action: body.action, by: actor }, 'smartsmt: 자재 입고 기록(사급 · 메탈마스크)');

  const fresh = await loadSmtAssembly(order.id);
  return fresh === null ? { ok: false, error: 'NOT_FOUND' } : { ok: true, assembly: fresh };
}

// ── 고객 배송 게이트 ─────────────────────────────────────────────────────────────────────

export interface SmtOrderShippingReadiness {
  hasSmt: boolean;
  ready: boolean;
}

/**
 * 이 주문에 SMT 의뢰가 있으면 모두 끝났는가 — 통합 주문의 배송 · 완료 전이가 다시 본다
 * (화면을 거치지 않고 force-status 를 직접 불러도 생산 전 주문이 배송되지 않게). SMT 가 없는 주문은 대상이 아니다.
 */
export async function loadSmtOrderShippingReadiness(odId: string): Promise<SmtOrderShippingReadiness> {
  const { orders, unfinished } = await loadSmtOrderMates(odId);
  return { hasSmt: orders.length > 0, ready: unfinished.length === 0 };
}

export interface SmtOrderShipping {
  /** 이 주문에 담긴 SMT 의뢰. */
  orders: SmtOrderEntry[];
  /** 마지막으로 발급한 검사 판정이 「적합」이 아닌 성적서 — 있으면 사유를 적어야 배송한다(§26). */
  holds: AdminSmtInspectionHoldType[];
}

/** 배송하려는 주문의 SMT 의뢰와 걸린 성적서 — SMT 가 없는 주문은 둘 다 비어 있다. */
export async function loadSmtOrderShipping(odId: string): Promise<SmtOrderShipping> {
  const orders = (await findSmtOrdersOf(odId)).map(entryOf);
  return { orders, holds: await loadSmtInspectionHolds(orders) };
}

/**
 * 배송을 의뢰마다 생산 이력에 한 줄로 남긴다 — 「적합」이 아니면 그 판정과 사유도. 적합한 배송도 적어야 다시 보냈을 때
 * 지난번의 사유가 이번 것으로 보이지 않는다.
 *   · 배송 처리보다 먼저 부른다(사유 없이 나간 배송이 생기지 않게). 배송되지 않았으면 돌려받은 함수로 지운다.
 *   · 하나라도 적지 못하면 앞에서 적은 것을 지우고 던진다.
 *   · 여기서는 오래된 기록을 버리지 않는다 — 지울 때 되살릴 수 없다. 다음에 단계를 바꿀 때 정리된다.
 */
export async function recordSmtShipping(shipping: SmtOrderShipping, note: string | null, actor: string, log: FastifyBaseLogger): Promise<() => Promise<void>> {
  const at = new Date().toISOString();
  const rewrite = async (id: bigint, change: (history: AdminSmtAssemblyEventType[], stage: SmtAssemblyStage) => AdminSmtAssemblyEventType[]): Promise<void> => {
    const order = await prisma.spSmtOrder.findUnique({ where: { id }, select: { assemblyStatus: true, assemblyHistory: true } });
    if (order === null) return;
    const assemblyHistory: Prisma.InputJsonValue = change(readSmtAssemblyHistory(order.assemblyHistory), smtAssemblyStageOf(order.assemblyStatus));
    await prisma.spSmtOrder.update({ where: { id }, data: { assemblyHistory } });
  };
  const written: bigint[] = [];
  const undo = async (): Promise<void> => {
    for (const id of written) await rewrite(id, (history) => history.filter((event) => !event.shipped || event.at !== at));
  };
  try {
    for (const { id } of shipping.orders) {
      const held = smtInspectionHoldText(shipping.holds.filter((hold) => BigInt(hold.orderRowId) === id), Number(id));
      await rewrite(id, (history, stage) => [
        ...history,
        { from: stage, to: stage, at, by: actor.slice(0, 60), note: held === '' ? null : note, forced: held !== '', shipped: true, shippedHeld: held === '' ? null : held },
      ]);
      written.push(id);
    }
  } catch (err) {
    await undo().catch((failed: unknown) => {
      log.error({ err: failed, orderRowIds: written.map(String) }, 'smartsmt: 적다 만 배송 기록을 지우지 못했습니다');
    });
    throw err;
  }
  if (shipping.holds.length > 0) log.info({ orderRowIds: written.map(String), by: actor }, 'smartsmt: 검사 판정이 적합이 아닌 의뢰를 배송');
  return undo;
}
