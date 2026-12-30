import type { Prisma } from '@prisma/client';
import type { AdminSmtPaymentItemType, AdminSmtPaymentLineType, AdminSmtSuppliedType, SmtPartKind } from '@sp/api-contract';
import { prisma } from './prisma';
import { requestedSmtKinds } from './smartsmt-materials';
import { loadSmtPaymentItems } from './smartsmt-payments';
import { paidSmtLines } from './smartsmt-paid-lines';
import {
  SMT_SUPPLY_SELECT,
  expectedSmtSupplied,
  needsSuppliedPartLines,
  orderedSmtProcesses,
  resolveSmtSupplied,
  suppliedPartLinesFor,
} from './smartsmt-supplied';

// ── SMT 단계 화면 「전체」의 바탕 — 결제된 의뢰 하나를 한 묶음으로 (docs/SMARTSMT_INTEGRATION.md §20 · §22) ─────────────
// 「발주·EQ」(lib/smartsmt-po-board.ts)와 「선적·입고」(lib/smartsmt-logistics-board.ts)가 같은 의뢰를 다른 눈으로 본다.
// 누가 모수인가 · 어느 견적을 보는가 · 무엇을 시켰고 무엇이 사급인가 · 정렬 · 찾기는 두 화면이 같아야 하므로 여기 하나만 둔다.

/** 줄의 순서 — 견적서 · SMT 상세의 「주요 내용」과 같다(PCB · 부품 · 메탈마스크). */
export const SMT_BOARD_KINDS = ['pcb', 'parts', 'stencil'] as const satisfies readonly SmtPartKind[];

export interface SmtBoardQuote {
  id: bigint;
  processes: Prisma.JsonValue | null;
  suppliedPartLines: number | null;
  dueOn: string | null;
}

export interface SmtBoardOrder {
  item: AdminSmtPaymentItemType;
  line: AdminSmtPaymentLineType;
  /** 주문한 견적, 없으면 마지막 견적. */
  quote: SmtBoardQuote | undefined;
  /** 시킨 파트. */
  requested: readonly SmtPartKind[];
  /** 담당자가 적는 자재(사급 · 시킨 메탈마스크 · Case 없는 PCB)와 그 기록. */
  supplied: readonly AdminSmtSuppliedType[];
  /** 부품을 시켰지만 고객이 보내는 줄 수. */
  customerLines: number;
  /** 파트의 협력 Case 번호 — 만들지 않았으면 undefined. */
  refIdOf: (kind: SmtPartKind) => bigint | undefined;
}

export const boardKey = (id: bigint): string => id.toString();
export const groupBy = <T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(keyOf(row));
    if (list === undefined) out.set(keyOf(row), [row]);
    else list.push(row);
  }
  return out;
};

/**
 * 결제된 의뢰마다의 바탕 — 주문 · 결제 큐의 순서 그대로. 그사이 지워진 의뢰는 뺀다.
 * 주문 · 결제 큐를 이미 읽었으면 넘긴다. orderRowId 를 주면 그 의뢰만.
 */
export async function loadSmtBoardOrders(
  loaded: { payments?: readonly AdminSmtPaymentItemType[]; orderRowId?: number } = {},
): Promise<SmtBoardOrder[]> {
  const lines = paidSmtLines(loaded.payments ?? (await loadSmtPaymentItems())).filter(
    ({ line }) => loaded.orderRowId === undefined || line.orderRowId === loaded.orderRowId,
  );
  if (lines.length === 0) return [];
  const orderIds = [...new Set(lines.map(({ line }) => BigInt(line.orderRowId)))];
  const [orders, events] = await Promise.all([
    prisma.spSmtOrder.findMany({
      where: { id: { in: orderIds } },
      select: { id: true, orderedQuoteId: true, latestQuoteId: true, parts: { select: { kind: true, refId: true } } },
    }),
    prisma.spSmtSupplied.findMany({
      where: { orderRefId: { in: orderIds } },
      orderBy: { id: 'asc' },
      select: { orderRefId: true, kind: true, action: true, note: true, actor: true, createdAt: true },
    }),
  ]);
  const quoteIdOf = (order: (typeof orders)[number]): bigint | null => order.orderedQuoteId ?? order.latestQuoteId;
  const pcbRefOf = (order: (typeof orders)[number]): bigint | undefined => order.parts.find((part) => part.kind === 'pcb')?.refId;
  const [quotes, pcbCases] = await Promise.all([
    prisma.spSmtQuote.findMany({
      where: { id: { in: orders.flatMap((order) => quoteIdOf(order) ?? []) } },
      select: { id: true, ...SMT_SUPPLY_SELECT, suppliedPartLines: true, dueOn: true },
    }),
    // 살아 있는 PCB Case — 없는 의뢰의 PCB 는 담당자가 입고를 적는다(§34.4).
    prisma.spOrderSpec.findMany({ where: { id: { in: orders.flatMap((order) => pcbRefOf(order) ?? []) }, status: 'active' }, select: { id: true } }),
  ]);
  const livePcb = new Set(pcbCases.map(({ id }) => boardKey(id)));
  const orderOf = new Map(orders.map((order) => [boardKey(order.id), order]));
  const quoteOf = new Map(quotes.map((quote) => [boardKey(quote.id), quote]));
  const eventsOf = groupBy(events, (event) => boardKey(event.orderRefId));

  const found = await Promise.all(
    lines.map(async ({ item, line }): Promise<SmtBoardOrder | null> => {
      const id = String(line.orderRowId);
      const order = orderOf.get(id);
      if (order === undefined) return null;
      const quoteId = quoteIdOf(order);
      const quote = quoteId === null ? undefined : quoteOf.get(boardKey(quoteId));
      const processes = orderedSmtProcesses(quote);
      const customerLines = quote !== undefined && needsSuppliedPartLines(processes) ? await suppliedPartLinesFor(quote) : 0;
      const pcbRef = pcbRefOf(order);
      const hasPcbCase = pcbRef !== undefined && livePcb.has(boardKey(pcbRef));
      return {
        item,
        line,
        quote,
        requested: requestedSmtKinds(processes),
        supplied: quote === undefined ? [] : resolveSmtSupplied(expectedSmtSupplied(processes, customerLines, hasPcbCase), eventsOf.get(id) ?? []),
        customerLines,
        refIdOf: (kind) => order.parts.find((part) => part.kind === kind)?.refId,
      };
    }),
  );
  return found.filter((entry) => entry !== null);
}

/** 묶음의 머리 — 의뢰 · 주문 · 고객 · 희망 납기. 두 화면의 왼쪽 칸이 같다. */
export const smtBoardHead = ({ item, line, quote }: SmtBoardOrder) => ({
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
});

interface SmtBoardSortable {
  bucket: string;
  orderRowId: number;
  orderedAt: string | null;
  dueOn: string | null;
}

/** 희망 납기가 빠른 것부터 — 납기를 정하지 않은 의뢰는 그 뒤에 먼저 주문한 순, 배송한 의뢰는 맨 뒤에 최근 것부터. */
export function compareSmtBoardItems(a: SmtBoardSortable, b: SmtBoardSortable): number {
  const closed = Number(a.bucket === 'closed') - Number(b.bucket === 'closed');
  if (closed !== 0) return closed;
  const ordered = (a.orderedAt ?? '').localeCompare(b.orderedAt ?? '') || a.orderRowId - b.orderRowId;
  if (a.bucket === 'closed') return -ordered;
  return (a.dueOn ?? '9999-12-31').localeCompare(b.dueOn ?? '9999-12-31') || ordered;
}

interface SmtBoardSearchable {
  title: string;
  orderId: string;
  customerName: string;
  mbId: string;
  odId: string;
}

/** 찾기 — 의뢰 이름 · 의뢰 번호 · 고객 · 주문번호와 화면마다 더 보는 글(업체 · 운송장). 대소문자 무시. */
export function matchesSmtBoardSearch(item: SmtBoardSearchable, extra: readonly (string | null)[], q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (needle === '') return true;
  return [item.title, item.orderId, item.customerName, item.mbId, item.odId, ...extra].some((text) => text?.toLowerCase().includes(needle) === true);
}
