import { BOM_SHIPMENT_MODES, SHIPMENT_TRANSPORTS, smtLogiRowTurn } from '@sp/api-contract';
import type {
  AdminSmtLogiCountsType,
  AdminSmtLogiItemType,
  AdminSmtLogiLegType,
  AdminSmtLogiRowType,
  AdminSmtLogiTab,
  AdminSmtPaymentItemType,
  AdminSmtSuppliedType,
  SmtLogiKind,
  SmtLogiState,
} from '@sp/api-contract';
import { kstDateOnly, kstToday } from '@sp/utils';
import { loadReceivingTotalsByPo } from './bom-receiving';
import { prisma } from './prisma';
import { SMT_BOARD_KINDS, boardKey, compareSmtBoardItems, groupBy, loadSmtBoardOrders, matchesSmtBoardSearch, smtBoardHead } from './smartsmt-board-base';
import { SHIPPED_OD } from './smartsmt-paid-lines';

// ── SMT 「선적·입고」의 「전체」와 SMT 상세의 「선적·입고」 탭 — 의뢰 하나의 자재가 들어왔는가 (docs/SMARTSMT_INTEGRATION.md §22) ──
// 저장 없음: 결제된 SMT 의뢰(「발주·EQ」 「전체」와 같은 바탕)마다 자재가 어디 있는지를 각 트랙의 선적에서 읽는다.
//
// 트랙의 선적 목록은 **선적 문서**를 세므로 문서가 없는 자재 — 구매만 끝난 공급사 부품 · 고객이 보내는 자재 · Case 없는
// 메탈마스크 · PCB — 가 어디에도 나오지 않는다. 조립을 막고 있는 것은 그 자재들이라, 여기서는 시킨 것과 받을 것을 모두 세운다.
// 선적 처리 · 입고 확인은 그 트랙의 Case 에서 하고, 말해 줄 Case 가 없는 자재의 입고만 SMT 상세에서 적는다.

/** 선적 문서 한 장 — PCB 와 부품이 같은 코드 사전을 쓴다. */
export interface SmtLogiShipmentFact {
  status: string;
  mode: string;
  transport: string | null;
  carrier: string | null;
  trackingNumber: string | null;
  shipDate: Date | null;
  shippedAt: Date | null;
  receivedAt: Date | null;
  receivedNote: string | null;
  caseRefRequestedAt: Date | null;
  caseRef: string | null;
}

/** 발주서 한 장 — 무엇을 기다리는지까지만. */
export interface SmtLogiPoFact {
  poId: bigint;
  partnerName: string;
  /** 공급사(Mouser · DigiKey …) — 선적을 알려 줄 협력사 계정이 없다. */
  supplier: boolean;
  /** 보낼 준비가 됐다 — PCB · 메탈마스크는 생산 완료, 부품은 발주 확인(구매 완료). */
  ready: boolean;
  dueAt: Date | null;
  itemCount: number | null;
  shortageCount: number;
  scan: { scanned: number; ordered: number } | null;
  shipment: SmtLogiShipmentFact | null;
}

const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null;
const oneOf = <T extends string>(values: readonly T[], raw: string | null): T | null => values.find((value) => value === raw) ?? null;
/** 들어왔거나 들어온 뒤의 일 — 늦은 것으로 치지 않는다. */
const ARRIVED: ReadonlySet<SmtLogiState> = new Set(['received', 'shortage']);

/** 순수 — 발주서 한 장이 지금 어디 있는가. 관리자 차례인 상태는 두 트랙의 선적 목록과 같은 판정이다(다음 단계를 우리가 올린다). */
export function smtLegStateOf(po: Pick<SmtLogiPoFact, 'supplier' | 'ready' | 'shortageCount' | 'shipment'>): SmtLogiState {
  const { shipment } = po;
  if (shipment?.receivedAt != null) return po.shortageCount > 0 ? 'shortage' : 'received';
  if (shipment !== null && shipment.caseRefRequestedAt !== null && (shipment.caseRef === null || shipment.caseRef === '')) return 'case_ref';
  switch (shipment?.status) {
    case 'requested':
      return 'ship_ready';
    case 'shipped':
    case 'shipping':
      return 'in_transit';
    case 'arrived':
      return 'arrived';
    case 'customs':
      return 'customs';
    case 'done':
    case 'delivered':
      return 'receive';
    default:
      // 선적 문서가 없거나 준비 중이다. 공급사의 구매 확인 전은 발주 쪽 일이고, 협력사의 확인 · 제조는 기다리는 일이다.
      if (!po.ready) return po.supplier ? 'not_ordered' : 'making';
      return po.supplier ? 'purchased' : 'to_ship';
  }
}

/** 순수 — 발주서 한 장의 줄. 납기는 한국 날짜로 견주고, 배송까지 마친 의뢰는 부르는 쪽이 늦음을 지운다. */
export function smtLegOf(po: SmtLogiPoFact, today: string): AdminSmtLogiLegType {
  const state = smtLegStateOf(po);
  const { shipment } = po;
  const due = kstDateOnly(iso(po.dueAt));
  return {
    poId: Number(po.poId),
    partnerName: po.partnerName,
    state,
    late: due !== null && due !== '' && due < today && !ARRIVED.has(state),
    itemCount: po.itemCount,
    dueAt: iso(po.dueAt),
    mode: oneOf(BOM_SHIPMENT_MODES, shipment?.mode ?? null),
    transport: oneOf(SHIPMENT_TRANSPORTS, shipment?.transport ?? null),
    carrier: shipment?.carrier ?? null,
    trackingNumber: shipment?.trackingNumber ?? null,
    shipDate: iso(shipment?.shipDate),
    shippedAt: iso(shipment?.shippedAt),
    receivedAt: iso(shipment?.receivedAt),
    receivedNote: shipment?.receivedNote ?? null,
    shortageCount: po.shortageCount,
    scan: po.scan,
  };
}

/** 여러 장을 한 줄로 줄일 때 앞서는 것 — 우리가 할 일(입고에 가까운 것부터), 발주 쪽 일, 기다리는 일, 끝난 일. */
export const SMT_LEG_STATE_ORDER: readonly SmtLogiState[] = [
  'receive',
  'customs',
  'arrived',
  'case_ref',
  'ship_ready',
  'in_transit',
  'shortage',
  'not_ordered',
  'making',
  'to_ship',
  'purchased',
  'received',
];

const emptyRow = (kind: SmtLogiKind, state: SmtLogiState, refId: number | null = null): AdminSmtLogiRowType => ({
  kind,
  supply: 'order',
  state,
  late: false,
  refId,
  legs: [],
  customerLines: null,
  record: null,
});

/** 순수 — 트랙에 맡긴 자재 한 줄. 발주서가 없으면 아직 발주 쪽 일이다. */
export function smtTrackRowOf(kind: SmtLogiKind, refId: number, pos: readonly SmtLogiPoFact[], today: string): AdminSmtLogiRowType {
  const legs = pos.map((po) => smtLegOf(po, today));
  const state = SMT_LEG_STATE_ORDER.find((candidate) => legs.some((leg) => leg.state === candidate)) ?? 'not_ordered';
  return { ...emptyRow(kind, state, refId), late: legs.some((leg) => leg.late), legs };
}

/** 순수 — 담당자가 적는 자재 한 줄(사급 · Case 없는 메탈마스크와 PCB · 받지 않기로 한 메탈마스크). */
export function smtRecordRowOf(item: AdminSmtSuppliedType, refId: number | null): AdminSmtLogiRowType {
  const customer = item.reason !== 'in_house';
  const state: SmtLogiState =
    item.status === 'waived' ? 'waived' : customer ? (item.status === 'received' ? 'customer_received' : 'customer_waiting') : item.status === 'received' ? 'received' : 'direct_waiting';
  return {
    ...emptyRow(item.kind, state, refId),
    supply: customer ? 'customer' : 'order',
    customerLines: item.reason === 'customer_lines' ? item.lines : null,
    record: item.status === 'waiting' ? null : { at: item.at, by: item.by, note: item.note },
  };
}

/** 순수 — 이 묶음이 놓일 칸. 들어온 것도 오는 것도 없으면 아직 발주 쪽 일이다(before). */
export function smtLogiBucketOf(odStatus: string, rows: readonly AdminSmtLogiRowType[]): AdminSmtLogiItemType['bucket'] {
  if (SHIPPED_OD.has(odStatus)) return 'closed';
  const turns = rows.map(smtLogiRowTurn);
  if (turns.includes('admin')) return 'todo';
  if (turns.every((turn) => turn === 'done')) return 'arrived';
  return turns.some((turn) => turn !== 'before') ? 'doing' : 'before';
}

export const countSmtLogiBoard = (items: readonly AdminSmtLogiItemType[]): AdminSmtLogiCountsType => {
  const of = (bucket: AdminSmtLogiItemType['bucket']): number => items.filter((item) => item.bucket === bucket).length;
  return { todo: of('todo'), doing: of('doing'), arrived: of('arrived'), all: items.length };
};

export const isSmtLogiInTab = (item: AdminSmtLogiItemType, tab: AdminSmtLogiTab): boolean => tab === 'all' || item.bucket === tab;

export const matchesSmtLogiSearch = (item: AdminSmtLogiItemType, q: string): boolean =>
  matchesSmtBoardSearch(item, item.rows.flatMap((row) => row.legs.flatMap((leg) => [leg.partnerName, leg.trackingNumber])), q);

// ── 읽기 ────────────────────────────────────────────────────────────────────────────────

const SHIPMENT_SELECT = {
  status: true,
  mode: true,
  transport: true,
  carrier: true,
  trackingNumber: true,
  shipDate: true,
  shippedAt: true,
  receivedAt: true,
  receivedNote: true,
  caseRefRequestedAt: true,
  caseRef: true,
} as const;

/** PCB · 메탈마스크 Case 들의 지금 발주서(최신 회차) — key = 스펙 번호. 지워진 Case 는 맵에 없다. */
async function loadPcbLegFacts(specIds: readonly bigint[]): Promise<Map<string, SmtLogiPoFact[]>> {
  if (specIds.length === 0) return new Map();
  const ids = [...specIds];
  const [specs, pos] = await Promise.all([
    prisma.spOrderSpec.findMany({ where: { id: { in: ids }, status: 'active' }, select: { id: true } }),
    prisma.spPcbPo.findMany({
      where: { specId: { in: ids }, parentPartnerId: 0n },
      orderBy: [{ reorderRound: 'desc' }, { id: 'desc' }],
      select: { id: true, specId: true, status: true, deliveryDate: true, partner: { select: { name: true } } },
    }),
  ]);
  const posOf = groupBy(pos, (po) => boardKey(po.specId));
  const latest = [...posOf.values()].flatMap((list) => list.slice(0, 1));
  // 관리자가 받는 선적만 — 마스터딜러가 받는 구간은 아직 우리에게 온 것이 아니다(조립 게이트 · 고객 진행과 같은 판정).
  const links =
    latest.length === 0
      ? []
      : await prisma.spPcbShipmentPo.findMany({
          where: { poId: { in: latest.map((po) => po.id) }, shipment: { receiverKind: 'admin' } },
          select: { poId: true, shipment: { select: SHIPMENT_SELECT } },
        });
  const shipmentOf = new Map(links.map((link) => [boardKey(link.poId), link.shipment]));
  return new Map(
    specs.map((spec) => {
      const po = posOf.get(boardKey(spec.id))?.[0];
      const facts: SmtLogiPoFact[] =
        po === undefined
          ? []
          : [
              {
                poId: po.id,
                partnerName: po.partner.name,
                supplier: false,
                ready: po.status === 'produced',
                dueAt: po.deliveryDate,
                itemCount: null,
                shortageCount: 0,
                scan: null,
                shipment: shipmentOf.get(boardKey(po.id)) ?? null,
              },
            ];
      return [boardKey(spec.id), facts];
    }),
  );
}

/** 부품 Case 들의 발주서 — key = 견적 번호, 금액이 큰 것부터. 지워졌거나 취소된 견적은 맵에 없다. */
async function loadBomLegFacts(quoteIds: readonly bigint[]): Promise<Map<string, SmtLogiPoFact[]>> {
  if (quoteIds.length === 0) return new Map();
  const quotes = await prisma.spBomQuote.findMany({
    where: { id: { in: [...quoteIds] }, status: { not: 'canceled' } },
    select: {
      id: true,
      pos: {
        orderBy: [{ totalAmount: 'desc' }, { id: 'asc' }],
        select: {
          id: true,
          status: true,
          quotationDeliveryDate: true,
          partner: { select: { name: true, supplierCode: true } },
          shipmentLink: { select: { shipment: { select: SHIPMENT_SELECT } } },
          items: { select: { shortage: { select: { recoveryPoItemId: true } } } },
        },
      },
    },
  });
  const scans = await loadReceivingTotalsByPo(quotes.flatMap((quote) => quote.pos.map((po) => po.id)));
  return new Map(
    quotes.map((quote) => [
      boardKey(quote.id),
      quote.pos.map((po) => {
        const scan = scans.get(boardKey(po.id));
        return {
          poId: po.id,
          partnerName: po.partner.name,
          supplier: po.partner.supplierCode !== null,
          ready: po.status !== 'issued',
          dueAt: po.quotationDeliveryDate,
          itemCount: po.items.length,
          shortageCount: po.items.filter((item) => item.shortage !== null && item.shortage.recoveryPoItemId === null).length,
          scan: scan === undefined ? null : { scanned: scan.scannedQty, ordered: scan.orderedQty },
          shipment: po.shipmentLink?.shipment ?? null,
        };
      }),
    ]),
  );
}

/**
 * 결제된 SMT 의뢰 전부의 입고 묶음 — 보이는 순서대로. 규모가 작아 전체를 파생한 뒤 라우트가 거르고 쪽을 나눈다.
 * 주문 · 결제 큐를 이미 읽었으면 넘긴다(메뉴 배지). orderRowId 를 주면 그 의뢰만(SMT 상세의 탭).
 */
export async function loadSmtLogiBoard(
  loaded: { payments?: readonly AdminSmtPaymentItemType[]; orderRowId?: number } = {},
): Promise<AdminSmtLogiItemType[]> {
  const orders = await loadSmtBoardOrders(loaded);
  if (orders.length === 0) return [];
  const refsOf = (kinds: readonly SmtLogiKind[]): bigint[] => orders.flatMap((order) => kinds.flatMap((kind) => order.refIdOf(kind) ?? []));
  const [pcbFacts, bomFacts] = await Promise.all([loadPcbLegFacts(refsOf(['pcb', 'stencil'])), loadBomLegFacts(refsOf(['parts']))]);
  const today = kstToday();

  return orders
    .map((order): AdminSmtLogiItemType => {
      const rows = SMT_BOARD_KINDS.flatMap((kind): AdminSmtLogiRowType[] => {
        const refId = order.refIdOf(kind);
        const facts = refId === undefined ? undefined : (kind === 'parts' ? bomFacts : pcbFacts).get(boardKey(refId));
        const refOf = facts === undefined || refId === undefined ? null : Number(refId);
        const record = order.supplied.find((entry) => entry.kind === kind && entry.reason !== 'customer_lines');
        // 시키지 않은 자재 · 이미 적은 메탈마스크는 그 기록이 말한다(§19). 안 적은 메탈마스크는 Case 가 있으면 Case 가 말한다.
        if (record !== undefined && (record.reason === 'not_ordered' || record.status !== 'waiting' || facts === undefined)) return [smtRecordRowOf(record, refOf)];
        if (!order.requested.includes(kind)) return [];
        const own = facts === undefined || refOf === null ? emptyRow(kind, 'not_ordered') : smtTrackRowOf(kind, refOf, facts, today);
        const extra = order.supplied.find((entry) => entry.kind === kind && entry.reason === 'customer_lines');
        return extra === undefined ? [own] : [own, smtRecordRowOf(extra, null)];
      });
      const bucket = smtLogiBucketOf(order.item.odStatus, rows);
      return {
        ...smtBoardHead(order),
        bucket,
        // 고객에게 보낸 뒤에는 늦은 자재를 말하지 않는다 — 지나간 일이다.
        rows: bucket === 'closed' ? rows.map((row) => ({ ...row, late: false, legs: row.legs.map((leg) => ({ ...leg, late: false })) })) : rows,
      };
    })
    .sort(compareSmtBoardItems);
}
