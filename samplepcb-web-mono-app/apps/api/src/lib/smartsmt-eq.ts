import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { SMT_EQ_STATUSES, SMT_EQ_TOPICS } from '@sp/api-contract';
import type {
  AdminSmtEqCountsType,
  AdminSmtEqCreateBodyType,
  AdminSmtEqTab,
  AdminSmtEqType,
  CustomerSmtEqType,
  SmtEqError,
  SmtEqItemType,
  SmtEqStatus,
  SmtEqTopic,
} from '@sp/api-contract';
import { prisma } from './prisma';
import { smtOrderTitle } from './smartsmt-orders';
import { loadSmtShopLinks } from './smartsmt-shop-order';
import type { SmtShopLink } from './smartsmt-shop-order';

// ── SMT 의뢰의 고객 확인 요청 (docs/SMARTSMT_INTEGRATION.md §13.9) ───────────────────────────
// 한 회차형: 담당자가 확인할 것을 적어 보낸다(requested) → 고객이 주문내역에서 항목마다 회신한다(answered) → 담당자가 확인을
// 마친다(closed). 회신 전에는 요청을 거둘 수 있고(canceled), 전화로 확인했으면 메모를 적고 바로 마친다.
//   · 주문된 의뢰에서만 만든다 — 고객이 회신하는 자리가 주문내역 상세다.
//   · 금액은 다루지 않는다 — 결제 뒤에는 확정본이 동결이다(§13 결정 ④). 금액이 바뀌어야 하면 새 의뢰다.
//   · 끝나지 않은 요청이 있으면 조립 단계를 올릴 때 사유를 적어야 한다(lib/smartsmt-assembly.ts).
// 메일은 라우트가 보낸다 — 이 모듈은 sp_ 와 주문 상태(g5 읽기)만 다룬다.

const OPEN_STATUSES: readonly SmtEqStatus[] = ['requested', 'answered'];
const DONE_STATUSES: readonly SmtEqStatus[] = ['closed', 'canceled'];

const EQ_SELECT = {
  id: true,
  orderRefId: true,
  topic: true,
  status: true,
  message: true,
  items: true,
  requestedBy: true,
  requestedAt: true,
  answeredBy: true,
  answeredAt: true,
  closedBy: true,
  closedAt: true,
  closeNote: true,
  version: true,
  order: {
    select: {
      id: true,
      orderId: true,
      title: true,
      ctId: true,
      orderedQuoteId: true,
      latestQuoteId: true,
      ownerMbId: true,
      ownerName: true,
      latestQuote: { select: { files: true } },
    },
  },
} satisfies Prisma.SpSmtEqSelect;
type EqRow = Prisma.SpSmtEqGetPayload<{ select: typeof EQ_SELECT }>;

const ORDER_SELECT = EQ_SELECT.order.select;
type EqOrder = EqRow['order'];

export const smtEqTopicOf = (value: string): SmtEqTopic => SMT_EQ_TOPICS.find((topic) => topic === value) ?? 'assembly';
export const smtEqStatusOf = (value: string): SmtEqStatus => SMT_EQ_STATUSES.find((status) => status === value) ?? 'canceled';

/** 저장된 항목을 읽는다 — 모양이 깨진 줄은 버린다. */
export function readSmtEqItems(value: Prisma.JsonValue | null | undefined): SmtEqItemType[] {
  if (!Array.isArray(value)) return [];
  const out: SmtEqItemType[] = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    if (typeof raw.question !== 'string') continue;
    out.push({ question: raw.question, answer: typeof raw.answer === 'string' ? raw.answer : null });
  }
  return out;
}

const orderTitle = (order: EqOrder): string => smtOrderTitle(order.title, order.latestQuote?.files ?? null, order.orderId);

const toAdmin = (row: EqRow): AdminSmtEqType => {
  const quoteRowId = row.order.orderedQuoteId ?? row.order.latestQuoteId;
  return {
    id: Number(row.id),
    orderRowId: Number(row.order.id),
    orderId: row.order.orderId,
    title: orderTitle(row.order),
    quoteRowId: quoteRowId === null ? null : Number(quoteRowId),
    ownerMbId: row.order.ownerMbId,
    ownerName: row.order.ownerName,
    topic: smtEqTopicOf(row.topic),
    status: smtEqStatusOf(row.status),
    message: row.message ?? '',
    items: readSmtEqItems(row.items),
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt.toISOString(),
    answeredBy: row.answeredBy,
    answeredAt: row.answeredAt?.toISOString() ?? null,
    closedBy: row.closedBy,
    closedAt: row.closedAt?.toISOString() ?? null,
    closeNote: row.closeNote,
    version: row.version,
  };
};

/** 고객 뷰 — 누가 물었는지 · 확인 메모(내부 기록)는 싣지 않는다. */
const toCustomer = (row: EqRow, odId: string | null): CustomerSmtEqType => ({
  id: Number(row.id),
  projectName: orderTitle(row.order),
  topic: smtEqTopicOf(row.topic),
  status: smtEqStatusOf(row.status),
  message: row.message ?? '',
  items: readSmtEqItems(row.items),
  requestedAt: row.requestedAt.toISOString(),
  answeredAt: row.answeredAt?.toISOString() ?? null,
  closedAt: row.closedAt?.toISOString() ?? null,
  version: row.version,
  odId,
});

/** 의뢰의 주문 상태 → 새 요청을 만들 수 없는 이유. 만들 수 있으면 null. */
const createBlockOf = (order: Pick<EqOrder, 'ownerMbId'>, link: SmtShopLink | null): SmtEqError | null => {
  if (link === null || link.state === 'cart') return 'NOT_ORDERED';
  if (link.state === 'canceled') return 'ORDER_CLOSED';
  if (order.ownerMbId === null || order.ownerMbId === '') return 'NO_OWNER';
  return null;
};

const linkOf = async (order: Pick<EqOrder, 'ctId'>): Promise<SmtShopLink | null> =>
  order.ctId === null ? null : ((await loadSmtShopLinks([order.ctId])).get(order.ctId) ?? null);

// ── 관리자 ───────────────────────────────────────────────────────────────────────────────

export interface SmtEqOrderView {
  eqs: AdminSmtEqType[];
  blockReason: SmtEqError | null;
  odId: string | null;
}

/** 그 의뢰의 확인 요청(최신 먼저) — 없는 의뢰는 null. `topic` 을 주면 그 주제만(스마트 BOM 의 Case 는 부품만 본다). */
export async function loadSmtEqsOfOrder(orderRowId: bigint, topic?: SmtEqTopic): Promise<SmtEqOrderView | null> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return null;
  const [rows, link] = await Promise.all([
    prisma.spSmtEq.findMany({
      where: { orderRefId: orderRowId, ...(topic === undefined ? {} : { topic }) },
      select: EQ_SELECT,
      orderBy: { id: 'desc' },
    }),
    linkOf(order),
  ]);
  return { eqs: rows.map(toAdmin), blockReason: createBlockOf(order, link), odId: link?.odId ?? null };
}

/** 끝나지 않은 요청 수(회신 대기 + 회신 옴) — 조립 단계의 게이트가 읽는다. */
export async function countOpenSmtEqs(orderRowId: bigint): Promise<number> {
  return prisma.spSmtEq.count({ where: { orderRefId: orderRowId, status: { in: [...OPEN_STATUSES] } } });
}

export type SmtEqResult = { ok: true; eq: AdminSmtEqType; odId: string | null } | { ok: false; error: SmtEqError };

/** 확인할 것을 적어 고객에게 보낸다 — 만들면 곧 회신 대기다. */
export async function createSmtEq(
  orderRowId: bigint,
  body: AdminSmtEqCreateBodyType,
  actor: string,
  log: FastifyBaseLogger,
): Promise<SmtEqResult> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return { ok: false, error: 'NOT_FOUND' };
  const link = await linkOf(order);
  const block = createBlockOf(order, link);
  if (block !== null) return { ok: false, error: block };

  const items: SmtEqItemType[] = body.questions.map((question) => ({ question, answer: null }));
  const message = body.message === undefined || body.message === '' ? null : body.message;
  const row = await prisma.spSmtEq.create({
    data: { orderRefId: orderRowId, topic: body.topic, status: 'requested', message, items, requestedBy: actor.slice(0, 60) },
    select: EQ_SELECT,
  });
  log.info({ orderId: order.orderId, eqId: Number(row.id), topic: body.topic, items: items.length, by: actor }, 'smartsmt: 고객 확인 요청');
  return { ok: true, eq: toAdmin(row), odId: link?.odId ?? null };
}

/**
 * 확인을 마친다 — 회신이 온 요청은 그대로, 회신 대기인 요청은 메모를 적어야 한다(전화로 확인한 내용).
 * 이미 끝난 요청은 다시 마치지 않는다.
 */
export async function closeSmtEq(eqId: bigint, note: string | undefined, actor: string, log: FastifyBaseLogger): Promise<SmtEqResult> {
  const row = await prisma.spSmtEq.findUnique({ where: { id: eqId }, select: EQ_SELECT });
  if (row === null) return { ok: false, error: 'NOT_FOUND' };
  const status = smtEqStatusOf(row.status);
  if (DONE_STATUSES.includes(status)) return { ok: false, error: 'ALREADY_CLOSED' };
  const closeNote = note === undefined || note === '' ? null : note;
  if (status === 'requested' && closeNote === null) return { ok: false, error: 'NOTE_REQUIRED' };

  // 읽은 뒤 고객이 회신했으면(상태가 바뀜) 건드리지 않는다 — 회신을 못 본 채 마치는 일을 막는다.
  const updated = await prisma.spSmtEq.updateMany({
    where: { id: eqId, status: row.status, version: row.version },
    data: { status: 'closed', closedBy: actor.slice(0, 60), closedAt: new Date(), closeNote, version: { increment: 1 } },
  });
  if (updated.count === 0) return { ok: false, error: 'VERSION_CONFLICT' };
  log.info({ orderId: row.order.orderId, eqId: Number(eqId), from: status, by: actor }, 'smartsmt: 고객 확인 요청 마침');
  return freshResult(eqId);
}

/** 요청을 거둔다 — 회신 대기일 때만(회신이 왔으면 마친다). */
export async function cancelSmtEq(eqId: bigint, actor: string, log: FastifyBaseLogger): Promise<SmtEqResult> {
  const row = await prisma.spSmtEq.findUnique({ where: { id: eqId }, select: EQ_SELECT });
  if (row === null) return { ok: false, error: 'NOT_FOUND' };
  if (row.status !== 'requested') return { ok: false, error: 'NOT_REQUESTED' };
  const updated = await prisma.spSmtEq.updateMany({
    where: { id: eqId, status: 'requested', version: row.version },
    data: { status: 'canceled', closedBy: actor.slice(0, 60), closedAt: new Date(), version: { increment: 1 } },
  });
  if (updated.count === 0) return { ok: false, error: 'VERSION_CONFLICT' };
  log.info({ orderId: row.order.orderId, eqId: Number(eqId), by: actor }, 'smartsmt: 고객 확인 요청 취소');
  return freshResult(eqId);
}

async function freshResult(eqId: bigint): Promise<SmtEqResult> {
  const row = await prisma.spSmtEq.findUnique({ where: { id: eqId }, select: EQ_SELECT });
  if (row === null) return { ok: false, error: 'NOT_FOUND' };
  return { ok: true, eq: toAdmin(row), odId: (await linkOf(row.order))?.odId ?? null };
}

/** 확인 요청 목록의 탭 — SMT 메뉴 배지(lib/smartsmt-badges.ts)가 같은 조건으로 센다. */
export const SMT_EQ_TAB_WHERE: Readonly<Record<AdminSmtEqTab, Prisma.SpSmtEqWhereInput>> = {
  requested: { status: 'requested' },
  answered: { status: 'answered' },
  done: { status: { in: [...DONE_STATUSES] } },
  all: {},
};

/** 의뢰를 가로지르는 목록 — SMT 메뉴의 확인 요청 탭. 최신 먼저. */
export async function listAdminSmtEqs(
  tab: AdminSmtEqTab,
  page: number,
  pageSize: number,
): Promise<{ items: AdminSmtEqType[]; total: number; counts: AdminSmtEqCountsType }> {
  const [rows, total, requested, answered, done, all] = await Promise.all([
    prisma.spSmtEq.findMany({
      where: SMT_EQ_TAB_WHERE[tab],
      select: EQ_SELECT,
      orderBy: { id: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.spSmtEq.count({ where: SMT_EQ_TAB_WHERE[tab] }),
    prisma.spSmtEq.count({ where: SMT_EQ_TAB_WHERE.requested }),
    prisma.spSmtEq.count({ where: SMT_EQ_TAB_WHERE.answered }),
    prisma.spSmtEq.count({ where: SMT_EQ_TAB_WHERE.done }),
    prisma.spSmtEq.count(),
  ]);
  return { items: rows.map(toAdmin), total, counts: { requested, answered, done, all } };
}

// ── 고객 ─────────────────────────────────────────────────────────────────────────────────

/**
 * 이 주문의 카트 줄(ctIds)에 담긴 내 SMT 의뢰의 확인 요청(최신 먼저). od_id → ct_id 는 라우트가 한다.
 * 소유는 의뢰의 주인(ownerMbId)으로 다시 본다 — 카트 줄 번호만 믿지 않는다.
 */
export async function listCustomerSmtEqs(ctIds: readonly number[], mbId: string, odId: string): Promise<CustomerSmtEqType[]> {
  if (ctIds.length === 0) return [];
  const rows = await prisma.spSmtEq.findMany({
    where: { order: { ownerMbId: mbId, ctId: { in: [...ctIds] } } },
    select: EQ_SELECT,
    orderBy: { id: 'desc' },
  });
  return rows.map((row) => toCustomer(row, odId));
}

/** 회원의 전 주문을 가로지르는 확인 요청 — 마이페이지 목록. openCount 는 scope 와 무관하게 회신 대기만 센다(사이드바 배지와 같은 수). */
export async function listMySmtEqs(mbId: string, scope: 'open' | 'all'): Promise<{ eqs: CustomerSmtEqType[]; openCount: number }> {
  const mine = { order: { ownerMbId: mbId } } satisfies Prisma.SpSmtEqWhereInput;
  const [openCount, rows] = await Promise.all([
    prisma.spSmtEq.count({ where: { ...mine, status: 'requested' } }),
    prisma.spSmtEq.findMany({
      where: { ...mine, ...(scope === 'open' ? { status: 'requested' } : {}) },
      select: EQ_SELECT,
      orderBy: { id: 'desc' },
      take: 200,
    }),
  ]);
  const links = await loadSmtShopLinks(rows.flatMap((row) => (row.order.ctId === null ? [] : [row.order.ctId])));
  return {
    eqs: rows.map((row) => toCustomer(row, row.order.ctId === null ? null : (links.get(row.order.ctId)?.odId ?? null))),
    openCount,
  };
}

export type SmtEqAnswerResult =
  | { ok: true; eq: CustomerSmtEqType; admin: AdminSmtEqType }
  | { ok: false; error: SmtEqError };

/**
 * 고객 회신 — 항목마다 하나씩, 빈 회신 없이, 한 번만. 남의 의뢰는 없는 것과 같다(NOT_FOUND).
 * 주문이 취소됐으면 받지 않는다.
 */
export async function answerSmtEq(
  eqId: bigint,
  mbId: string,
  body: { expectedVersion: number; answers: readonly string[] },
): Promise<SmtEqAnswerResult> {
  const row = await prisma.spSmtEq.findUnique({ where: { id: eqId }, select: EQ_SELECT });
  if (row?.order.ownerMbId !== mbId) return { ok: false, error: 'NOT_FOUND' };
  if (row.status !== 'requested') return { ok: false, error: 'NOT_REQUESTED' };
  if (row.version !== body.expectedVersion) return { ok: false, error: 'VERSION_CONFLICT' };
  const link = await linkOf(row.order);
  if (link?.state !== 'ordered') return { ok: false, error: 'ORDER_CLOSED' };

  const items = readSmtEqItems(row.items);
  const answers = body.answers.map((answer) => answer.trim());
  if (answers.length !== items.length || answers.some((answer) => answer === '')) return { ok: false, error: 'BAD_ANSWERS' };
  const answered: SmtEqItemType[] = items.map((item, index) => ({ question: item.question, answer: answers[index] ?? '' }));

  const updated = await prisma.spSmtEq.updateMany({
    where: { id: eqId, status: 'requested', version: row.version },
    data: { status: 'answered', items: answered, answeredBy: mbId.slice(0, 60), answeredAt: new Date(), version: { increment: 1 } },
  });
  if (updated.count === 0) return { ok: false, error: 'VERSION_CONFLICT' };
  const fresh = await prisma.spSmtEq.findUnique({ where: { id: eqId }, select: EQ_SELECT });
  if (fresh === null) return { ok: false, error: 'NOT_FOUND' };
  return { ok: true, eq: toCustomer(fresh, link.odId), admin: toAdmin(fresh) };
}
