import { isPcbDeliveryOverdue, smtPoRowTurn } from '@sp/api-contract';
import type {
  AdminPcbPoWorkItemType,
  AdminSmtPaymentItemType,
  AdminSmtPaymentLineType,
  AdminSmtPoBoardCountsType,
  AdminSmtPoBoardItemType,
  AdminSmtPoBoardTab,
  AdminSmtPoRowType,
  AdminSmtSuppliedType,
  SmtEqTopic,
  SmtPartKind,
  SmtPoRowState,
} from '@sp/api-contract';
import { kstDateOnly, kstToday } from '@sp/utils';
import { resolvePcbProgressStage } from './pcb-customer-progress';
import { loadAdminPcbPoWorkItems } from './pcb-po';
import { prisma } from './prisma';
import { requestedSmtKinds } from './smartsmt-materials';
import { SHIPPED_OD, paidSmtLines } from './smartsmt-queue';
import { loadSmtPaymentItems } from './smartsmt-payments';
import { expectedSmtSupplied, needsSuppliedPartLines, resolveSmtSupplied, suppliedPartLinesFor } from './smartsmt-supplied';

// ── SMT 「발주·EQ」의 「전체」 — 의뢰 하나를 한 묶음으로 (docs/SMARTSMT_INTEGRATION.md §20) ─────────────────────
// 저장 없음: 결제된 SMT 의뢰(조립 · 배송 큐와 같은 모수)마다 PCB · 부품 · 메탈마스크가 지금 어디까지 왔는지를 각 트랙에서 읽는다.
//
// 모수가 **의뢰**다 — 트랙의 목록은 Case 를 세므로 Case 가 없는 자재(제조 파일이 없거나 재사용이거나 옛 의뢰인 메탈마스크)가
// 어느 탭에도 나오지 않는다. 여기서는 "시켰는데 Case 없음"도 한 줄로 서서 할 일이 된다.
//
// 줄의 상태는 순수 함수(pcbRowOf · partsRowOf)가 정하고, 읽기는 한 번에 모아 한다(의뢰마다 부르면 화면과 60초 배지가 함께 느려진다).

export interface SmtPoRfqFact {
  status: string;
}
/** 관리자가 낸 발주서(최상위) 가운데 최신 회차 — 금액 · 업체 · 납기는 이 발주서의 것이다(마스터딜러를 거쳐도 우리 원가). */
export interface SmtPcbPoFact {
  status: string;
  partnerName: string;
  krwAmount: number | null;
  deliveryDate: Date | null;
  shipment: { status: string; receivedAt: Date | null } | null;
}
/** 실제로 EQ 가 도는 발주서의 워크큐 줄 — 위임하면 하위 협력사의 것이다. */
export type SmtPcbWorkFact = Pick<AdminPcbPoWorkItemType, 'adminTurn' | 'eqReview' | 'eqAi' | 'rejectedAt' | 'reopenedAt'>;
export interface SmtBomPoFact {
  status: string;
  partnerName: string;
  /** 공급사(Mouser · DigiKey …) 발주서 — 구매 확인을 관리자가 한다. */
  supplier: boolean;
  totalAmount: number;
  shipped: boolean;
  received: boolean;
  openShortage: boolean;
}

/** 줄의 순서 — 견적서 · SMT 상세의 「주요 내용」과 같다(PCB · 부품 · 메탈마스크). */
const ROW_ORDER = ['pcb', 'parts', 'stencil'] as const satisfies readonly SmtPartKind[];

const emptyRow = (kind: AdminSmtPoRowType['kind'], state: SmtPoRowState, refId: number | null = null): AdminSmtPoRowType => ({
  kind,
  state,
  refId,
  partnerName: null,
  partnerCount: 0,
  rfq: null,
  purchase: null,
  amount: null,
  dueAt: null,
  overdue: false,
  eqApproved: false,
  rework: null,
  eqReview: null,
  eqAi: null,
  confirms: { requested: 0, answered: 0 },
  customerLines: null,
});

/** 시키지 않은 자재 · 기록으로 끝낸 메탈마스크 — 담당자가 적은 입고가 곧 상태다. */
const suppliedStateOf = (item: AdminSmtSuppliedType): SmtPoRowState => {
  if (item.status === 'waived') return 'waived';
  if (item.reason === 'in_house') return 'received';
  return item.status === 'received' ? 'customer_received' : 'customer_waiting';
};

/** 순수 — PCB · 메탈마스크 한 줄. Case 가 있는 파트만 받는다. */
export function pcbRowOf(
  kind: 'pcb' | 'stencil',
  refId: number,
  rfqs: readonly SmtPoRfqFact[],
  po: SmtPcbPoFact | null,
  work: SmtPcbWorkFact | null,
  today: string,
): AdminSmtPoRowType {
  if (po === null) {
    const replied = rfqs.filter((rfq) => rfq.status !== 'requested').length;
    const state: SmtPoRowState =
      rfqs.length === 0 ? 'rfq_none' : rfqs.some((rfq) => rfq.status === 'selected') ? 'po_ready' : replied === 0 ? 'rfq_waiting' : 'rfq_select';
    return { ...emptyRow(kind, state, refId), rfq: { sent: rfqs.length, replied } };
  }
  const stage = resolvePcbProgressStage(po.status, po.shipment);
  const state: SmtPoRowState =
    stage === 'received' || stage === 'shipping'
      ? stage
      : stage === 'produced'
        ? 'ordered'
        : stage === 'producing' || stage === 'eq_done'
          ? 'producing'
          : stage === 'eq'
            ? work === null || work.adminTurn
              ? 'eq_approve'
              : 'eq_customer'
            : 'po_waiting';
  const dueAt = po.deliveryDate?.toISOString() ?? null;
  return {
    ...emptyRow(kind, state, refId),
    partnerName: po.partnerName,
    partnerCount: 1,
    amount: po.krwAmount,
    dueAt,
    overdue: isPcbDeliveryOverdue(po.status, kstDateOnly(dueAt), today),
    eqApproved: stage !== 'eq_pending' && stage !== 'eq',
    // 되돌아온 까닭은 아직 발주 접수일 때만 말한다 — 다시 요청했으면 지나간 일이다.
    rework: state !== 'po_waiting' || work === null ? null : work.reopenedAt !== null ? 'reopen' : work.rejectedAt !== null ? 'reject' : null,
    eqReview: work?.eqReview ?? null,
    eqAi: work?.eqAi ?? null,
  };
}

/** 순수 — 부품 한 줄. Case 가 있는 파트만 받는다. 발주서가 여럿이면 가장 큰 곳의 이름과 곳 수로 줄인다. */
export function partsRowOf(refId: number, pos: readonly SmtBomPoFact[]): AdminSmtPoRowType {
  if (pos.length === 0) return emptyRow('parts', 'po_ready', refId);
  const suppliers = pos.filter((po) => po.supplier);
  const pending = suppliers.filter((po) => po.status === 'issued').length;
  // 관리자가 할 일(구매 확인 · 부족분)을 먼저, 그다음 협력사의 확인, 나머지는 물건이 어디 있는가.
  const state: SmtPoRowState =
    pending > 0
      ? 'purchase'
      : pos.some((po) => po.openShortage)
        ? 'shortage'
        : pos.some((po) => po.status === 'issued')
          ? 'po_waiting'
          : pos.every((po) => po.received)
            ? 'received'
            : pos.some((po) => po.shipped)
              ? 'shipping'
              : 'ordered';
  const largest = pos.reduce((top, po) => (po.totalAmount > top.totalAmount ? po : top));
  return {
    ...emptyRow('parts', state, refId),
    partnerName: largest.partnerName,
    partnerCount: pos.length,
    purchase: suppliers.length === 0 ? null : { done: suppliers.length - pending, total: suppliers.length },
    amount: pos.reduce((sum, po) => sum + po.totalAmount, 0),
  };
}

/** 순수 — 이 묶음이 놓일 칸. 고객에게 배송했으면 발주 쪽에서 볼 일이 없다. */
export function smtPoBucketOf(odStatus: string, rows: readonly AdminSmtPoRowType[]): AdminSmtPoBoardItemType['bucket'] {
  if (SHIPPED_OD.has(odStatus)) return 'closed';
  const turns = rows.map(smtPoRowTurn);
  return turns.includes('admin') ? 'todo' : turns.includes('waiting') ? 'doing' : 'ordered';
}

/** 희망 납기가 빠른 것부터 — 납기를 정하지 않은 의뢰는 그 뒤에 먼저 주문한 순, 배송한 의뢰는 맨 뒤에 최근 것부터. */
export function compareSmtPoItems(a: AdminSmtPoBoardItemType, b: AdminSmtPoBoardItemType): number {
  const closed = Number(a.bucket === 'closed') - Number(b.bucket === 'closed');
  if (closed !== 0) return closed;
  const ordered = (a.orderedAt ?? '').localeCompare(b.orderedAt ?? '') || a.orderRowId - b.orderRowId;
  if (a.bucket === 'closed') return -ordered;
  return (a.dueOn ?? '9999-12-31').localeCompare(b.dueOn ?? '9999-12-31') || ordered;
}

export const countSmtPoBoard = (items: readonly AdminSmtPoBoardItemType[]): AdminSmtPoBoardCountsType => {
  const of = (bucket: AdminSmtPoBoardItemType['bucket']): number => items.filter((item) => item.bucket === bucket).length;
  return { todo: of('todo'), doing: of('doing'), ordered: of('ordered'), all: items.length };
};

export const isSmtPoInTab = (item: AdminSmtPoBoardItemType, tab: AdminSmtPoBoardTab): boolean => tab === 'all' || item.bucket === tab;

/** 찾기 — 의뢰 이름 · 의뢰 번호 · 고객 · 주문번호 · 업체(대소문자 무시). */
export function matchesSmtPoSearch(item: AdminSmtPoBoardItemType, q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (needle === '') return true;
  return [item.title, item.orderId, item.customerName, item.mbId, item.odId, ...item.rows.map((row) => row.partnerName ?? '')].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

// ── 읽기 ────────────────────────────────────────────────────────────────────────────────

const key = (id: bigint): string => id.toString();
const groupBy = <T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(keyOf(row));
    if (list === undefined) out.set(keyOf(row), [row]);
    else list.push(row);
  }
  return out;
};

/** PCB · 메탈마스크 Case 들의 견적요청과 발주 — key = 스펙 번호. 지워진 Case 는 맵에 없다. */
async function loadPcbFacts(specIds: readonly bigint[]): Promise<Map<string, { rfqs: SmtPoRfqFact[]; po: SmtPcbPoFact | null }>> {
  const out = new Map<string, { rfqs: SmtPoRfqFact[]; po: SmtPcbPoFact | null }>();
  if (specIds.length === 0) return out;
  const where = { specId: { in: [...specIds] }, parentPartnerId: 0n };
  const [specs, rfqs, pos] = await Promise.all([
    prisma.spOrderSpec.findMany({ where: { id: { in: [...specIds] }, status: 'active' }, select: { id: true } }),
    prisma.spPcbRfq.findMany({ where, select: { specId: true, status: true } }),
    prisma.spPcbPo.findMany({
      where,
      orderBy: [{ reorderRound: 'desc' }, { id: 'desc' }],
      select: { id: true, specId: true, status: true, krwAmount: true, deliveryDate: true, partner: { select: { name: true } } },
    }),
  ]);
  const rfqsOf = groupBy(rfqs, (rfq) => key(rfq.specId));
  const posOf = groupBy(pos, (po) => key(po.specId));
  // 입고는 관리자가 받는 선적만 본다(마스터딜러가 받는 구간은 아니다) — 고객 진행 · 조립 게이트와 같은 판정(loadPcbSpecStage).
  const latest = [...posOf.values()].flatMap((list) => list.slice(0, 1));
  const links =
    latest.length === 0
      ? []
      : await prisma.spPcbShipmentPo.findMany({
          where: { poId: { in: latest.map((po) => po.id) }, shipment: { receiverKind: 'admin' } },
          select: { poId: true, shipment: { select: { status: true, receivedAt: true } } },
        });
  const shipmentOf = new Map(links.map((link) => [key(link.poId), link.shipment]));
  for (const spec of specs) {
    const po = posOf.get(key(spec.id))?.[0];
    out.set(key(spec.id), {
      rfqs: rfqsOf.get(key(spec.id)) ?? [],
      po:
        po === undefined
          ? null
          : {
              status: po.status,
              partnerName: po.partner.name,
              krwAmount: po.krwAmount,
              deliveryDate: po.deliveryDate,
              shipment: shipmentOf.get(key(po.id)) ?? null,
            },
    });
  }
  return out;
}

/** 부품 Case(BOM 견적의 복제본)들의 발주서 — key = 견적 번호. 지워졌거나 취소된 견적은 맵에 없다. */
async function loadBomFacts(quoteIds: readonly bigint[]): Promise<Map<string, SmtBomPoFact[]>> {
  if (quoteIds.length === 0) return new Map();
  const quotes = await prisma.spBomQuote.findMany({
    where: { id: { in: [...quoteIds] }, status: { not: 'canceled' } },
    select: {
      id: true,
      pos: {
        orderBy: { id: 'asc' },
        select: {
          status: true,
          totalAmount: true,
          partner: { select: { name: true, supplierCode: true } },
          shipmentLink: { select: { shipment: { select: { receivedAt: true } } } },
          items: {
            where: { shortage: { is: { recoveryPoItemId: null } } },
            select: { id: true },
          },
        },
      },
    },
  });
  return new Map(
    quotes.map((quote) => [
      key(quote.id),
      quote.pos.map((po) => ({
        status: po.status,
        partnerName: po.partner.name,
        supplier: po.partner.supplierCode !== null,
        totalAmount: po.totalAmount,
        shipped: po.shipmentLink !== null,
        received: po.shipmentLink?.shipment.receivedAt != null,
        openShortage: po.items.length > 0,
      })),
    ]),
  );
}

/**
 * 결제된 SMT 의뢰 전부의 발주 묶음 — 보이는 순서대로. 규모가 작아 전체를 파생한 뒤 라우트가 거르고 쪽을 나눈다.
 * 주문 · 결제 큐와 PCB 발주 워크큐를 이미 읽었으면 넘긴다(메뉴 배지가 함께 셀 때 한 번만 읽게).
 * orderRowId 를 주면 그 의뢰만 만든다(SMT 상세의 「발주·EQ」 탭, §21).
 */
export async function loadSmtPoBoard(
  loaded: {
    payments?: readonly AdminSmtPaymentItemType[];
    pcbWork?: readonly { item: AdminPcbPoWorkItemType }[];
    orderRowId?: number;
  } = {},
): Promise<AdminSmtPoBoardItemType[]> {
  const lines = paidSmtLines(loaded.payments ?? (await loadSmtPaymentItems())).filter(
    ({ line }) => loaded.orderRowId === undefined || line.orderRowId === loaded.orderRowId,
  );
  if (lines.length === 0) return [];
  const orderIds = [...new Set(lines.map(({ line }) => BigInt(line.orderRowId)))];
  const [orders, events, confirms, pcbWork] = await Promise.all([
    prisma.spSmtOrder.findMany({
      where: { id: { in: orderIds } },
      select: { id: true, orderedQuoteId: true, latestQuoteId: true, parts: { select: { kind: true, refId: true } } },
    }),
    prisma.spSmtSupplied.findMany({
      where: { orderRefId: { in: orderIds } },
      orderBy: { id: 'asc' },
      select: { orderRefId: true, kind: true, action: true, note: true, actor: true, createdAt: true },
    }),
    prisma.spSmtEq.findMany({
      where: { orderRefId: { in: orderIds }, status: { in: ['requested', 'answered'] } },
      select: { orderRefId: true, topic: true, status: true },
    }),
    loaded.pcbWork ?? loadAdminPcbPoWorkItems(),
  ]);
  const quoteIdOf = (order: (typeof orders)[number]): bigint | null => order.orderedQuoteId ?? order.latestQuoteId;
  const refsOf = (kinds: readonly SmtPartKind[]): bigint[] =>
    orders.flatMap((order) => order.parts.filter((part) => kinds.some((kind) => kind === part.kind)).map((part) => part.refId));
  const [quotes, pcbFacts, bomFacts] = await Promise.all([
    prisma.spSmtQuote.findMany({
      where: { id: { in: orders.flatMap((order) => quoteIdOf(order) ?? []) } },
      select: { id: true, processes: true, suppliedPartLines: true, dueOn: true },
    }),
    loadPcbFacts(refsOf(['pcb', 'stencil'])),
    loadBomFacts(refsOf(['parts'])),
  ]);

  const orderOf = new Map(orders.map((order) => [key(order.id), order]));
  const quoteOf = new Map(quotes.map((quote) => [key(quote.id), quote]));
  const eventsOf = groupBy(events, (event) => key(event.orderRefId));
  const confirmsOf = groupBy(confirms, (confirm) => key(confirm.orderRefId));
  // 스펙마다 최신 회차의 워크큐 줄 하나 — 같은 회차에 여럿이면 관리자 차례인 것이 앞선다.
  const workOf = new Map<string, AdminPcbPoWorkItemType>();
  for (const { item } of pcbWork) {
    const held = workOf.get(String(item.specId));
    if (held === undefined || item.reorderRound > held.reorderRound || (item.reorderRound === held.reorderRound && item.adminTurn && !held.adminTurn)) {
      workOf.set(String(item.specId), item);
    }
  }
  const today = kstToday();

  const toItem = async (item: AdminSmtPaymentItemType, line: AdminSmtPaymentLineType): Promise<AdminSmtPoBoardItemType | null> => {
    const id = String(line.orderRowId);
    const order = orderOf.get(id);
    if (order === undefined) return null; // 그사이 의뢰가 지워졌다
    const quoteId = quoteIdOf(order);
    const quote = quoteId === null ? undefined : quoteOf.get(key(quoteId));
    const customerLines = quote !== undefined && needsSuppliedPartLines(quote.processes) ? await suppliedPartLinesFor(quote) : 0;
    const supplied = quote === undefined ? [] : resolveSmtSupplied(expectedSmtSupplied(quote.processes, customerLines), eventsOf.get(id) ?? []);
    const requested = requestedSmtKinds(quote?.processes);
    const open = confirmsOf.get(id) ?? [];
    const confirmsOfTopic = (topic: SmtEqTopic): AdminSmtPoRowType['confirms'] => ({
      requested: open.filter((confirm) => confirm.topic === topic && confirm.status === 'requested').length,
      answered: open.filter((confirm) => confirm.topic === topic && confirm.status === 'answered').length,
    });

    const partRow = (kind: SmtPartKind): AdminSmtPoRowType | null => {
      const record = supplied.find((entry) => entry.kind === kind && entry.reason !== 'customer_lines');
      // 시키지 않은 자재 — 고객이 보낸다. 시킨 메탈마스크를 이미 적었으면(입고 · 받지 않음) 그 기록이 Case 보다 앞선다(§19).
      if (record !== undefined && (record.reason === 'not_ordered' || record.status !== 'waiting')) return emptyRow(kind, suppliedStateOf(record));
      if (!requested.includes(kind)) return null;
      const refId = order.parts.find((part) => part.kind === kind)?.refId;
      if (refId !== undefined && kind === 'parts') {
        const pos = bomFacts.get(key(refId));
        if (pos !== undefined) return partsRowOf(Number(refId), pos);
      } else if (refId !== undefined && kind !== 'parts') {
        const facts = pcbFacts.get(key(refId));
        if (facts !== undefined) return pcbRowOf(kind, Number(refId), facts.rfqs, facts.po, workOf.get(key(refId)) ?? null, today);
      }
      return emptyRow(kind, 'no_case');
    };
    const rows: AdminSmtPoRowType[] = [];
    for (const kind of ROW_ORDER) {
      const row = partRow(kind);
      if (row === null) continue;
      rows.push(
        kind === 'parts'
          ? { ...row, confirms: confirmsOfTopic('parts'), customerLines: requested.includes('parts') && customerLines > 0 ? customerLines : null }
          : row,
      );
    }
    // 조립에 대한 고객 확인 요청 — 열려 있을 때만 한 줄이 더 선다(조립 단계를 막고 있다, §13.9).
    const assembly = confirmsOfTopic('assembly');
    if (assembly.requested + assembly.answered > 0) {
      rows.push({ ...emptyRow('smt', assembly.answered > 0 ? 'confirm_answered' : 'confirm_waiting'), confirms: assembly });
    }
    return {
      orderRowId: line.orderRowId,
      orderId: line.orderId,
      title: line.title,
      quoteRowId: line.quoteRowId,
      odId: item.odId,
      odStatus: item.odStatus,
      orderedAt: item.orderedAt,
      mbId: item.mbId,
      customerName: item.customerName,
      dueOn: quote?.dueOn ?? null,
      bucket: smtPoBucketOf(item.odStatus, rows),
      rows,
    };
  };
  const items = await Promise.all(lines.map(({ item, line }) => toItem(item, line)));
  return items.filter((item) => item !== null).sort(compareSmtPoItems);
}
