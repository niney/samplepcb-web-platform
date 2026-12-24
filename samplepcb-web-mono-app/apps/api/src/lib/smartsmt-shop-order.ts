import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import { SMARTSMT_PROCESS_LABELS, SMT_ORDER_CURRENCY } from '@sp/api-contract';
import type { AdminSmtShopOrderType, SmtOrderError, SmtShopOrderState } from '@sp/api-contract';
import {
  SMT_ANCHOR_IT_ID,
  cartStateFromStatus,
  deleteQuoteOption,
  g5ConnOfTx,
  getCartOrderLinks,
  getOrderHeadersLite,
  getSmtAnchorItem,
  holdCarts,
  insertCartRow,
  insertQuoteOption,
  isDbDeadlock,
  isPaidOrderLineStatus,
  lockCartRow,
  removeLockedCartRow,
  updateCartQuoteRow,
} from './g5-db';
import { prisma } from './prisma';

// ── SmartSMT 의뢰의 주문 · 결제 전환 (docs/SMARTSMT_INTEGRATION.md §13) ──────────────────────────
// 부품 BOM 주문(lib/bom-order.ts)과 같은 방식: 확정한 의뢰 1건 = 카트 1행(ct_qty=1, 확정 합계 스냅샷).
//   · 카트 금액 = 확정 합계(sp_smt_review.total — 이미 부가세 포함). 배송 블록이 들어 있어 앵커 상품은 무료배송이다.
//   · 주문 · 결제 상태는 저장하지 않는다 — sp_smt_order.ctId 로 카트 줄을 찾아 그때그때 읽는다(g5 미러 금지).
//   · io_id 는 의뢰마다 고정(`smt-{sp_smt_order.id}`) — 취소 뒤 다시 주문해도 옛 카트 줄을 같은 번호로 찾는다.
//
// 잠금 규칙(주문된 의뢰):
//   · 주문한 견적의 확정(sp_smt_review)을 고치거나 되돌릴 수 없다          → 관리자 라우트
//   · 새 견적을 받지 않는다(전송 · 가져오기 모두 409 ORDER_LOCKED)           → saveSmartsmtQuote
//   · 주문을 지울 수 없다                                                    → deleteSmartsmtOrders
// 카트에만 담긴 의뢰(아직 주문 전)는 잠그지 않는다 — 견적이나 확정이 바뀌면 그 카트 줄을 빼서 옛 금액으로 주문되지 않게 한다.
//
// 결제 · 담기 · 확정 · 새 견적 · 삭제가 겹쳐도 어긋나지 않게(§29.10) — 의뢰의 견적 · 확정 · 카트 줄을 바꾸는 일은 모두 아래 둘 중 하나로 한다:
//   · withSmtOrder   의뢰 행 → 카트 줄 **차례로** 잠그고, 지금 값을 보고, 바꾼다. 한 트랜잭션이라 중간에 실패하면 모두 없던 일이 된다.
//   · changeSmtCart  카트 줄을 빼거나 고칠 수 있는 일 — 영카트가 그 장바구니의 주문을 처리하고 있으면 잠깐 기다린다(holdCarts).
// 차례가 섞이면(카트 줄 먼저) 서로 기다리다 한쪽이 밀려난다(실측 600회에 68번) — 잠그는 곳을 새로 만들지 말고 이 둘을 쓴다.

/** 영카트 주문서 주소(같은 도메인 상대경로) — 담은 뒤 화면이 이리로 간다. */
export const smtOrderformUrl = '/shop/orderform.php';

/** 의뢰의 카트 옵션 번호 — 의뢰마다 하나, 다시 주문해도 같다. */
export const smtIoId = (orderRowId: bigint | number): string => `smt-${String(orderRowId)}`;

/** 주문 전환에 필요한 의뢰의 칸. */
export interface SmtOrderCartRef {
  id: bigint;
  ctId: number | null;
  orderedQuoteId: bigint | null;
}

export interface SmtShopLink {
  state: Exclude<SmtShopOrderState, 'none'>;
  ctId: number;
  ctStatus: string;
  /** 카트 줄의 od_id — 담김('쇼핑')일 때는 장바구니 번호, 그 밖에는 영카트 주문 번호다. */
  bucket: string;
  /** 영카트 주문 번호 — 주문됨 · 주문 취소일 때만. */
  odId: string | null;
}

/** 카트 줄 번호 → 주문 상태. 줄이 없으면(장바구니에서 뺐다) 맵에 없다 = 'none'. */
export async function loadSmtShopLinks(ctIds: readonly number[]): Promise<Map<number, SmtShopLink>> {
  const out = new Map<number, SmtShopLink>();
  if (ctIds.length === 0) return out;
  const links = await getCartOrderLinks([...new Set(ctIds)]);
  for (const [ctId, link] of links) {
    const state = cartStateFromStatus(link.ctStatus);
    out.set(ctId, { state, ctId, ctStatus: link.ctStatus, bucket: link.odId, odId: state === 'cart' ? null : link.odId });
  }
  return out;
}

/** 의뢰 하나의 주문 상태. */
export async function smtShopLinkOf(order: Pick<SmtOrderCartRef, 'ctId'>): Promise<SmtShopLink | null> {
  if (order.ctId === null) return null;
  return (await loadSmtShopLinks([order.ctId])).get(order.ctId) ?? null;
}

/** 이 견적이 그 의뢰의 주문한 견적인가 — 담은 견적 번호가 비어 있으면(옛 행) 그렇다고 본다. */
export const isSmtOrderedQuote = (order: Pick<SmtOrderCartRef, 'orderedQuoteId'>, quoteRowId: bigint): boolean =>
  order.orderedQuoteId === null || order.orderedQuoteId === quoteRowId;

/**
 * 순수 — 의뢰의 지금 견적(§29.4). **실제로 주문된** 의뢰는 주문한 견적, 그 밖에는 마지막 견적. orderedQuoteId 는 장바구니에 담을 때 적히고
 * 장바구니에서 빼거나 주문을 취소해도 남으므로, 그 칸만 보고 "주문됨"으로 읽지 않는다. shop = 영카트의 주문 상태(smtShopLinkOf).
 */
export function smtCurrentQuoteOf(
  order: Pick<SmtOrderCartRef, 'orderedQuoteId'> & { latestQuoteId: bigint | null },
  shop: { state: SmtShopOrderState } | null | undefined,
): { ordered: boolean; quoteRowId: bigint | null } {
  const ordered = shop?.state === 'ordered';
  return { ordered, quoteRowId: ordered ? (order.orderedQuoteId ?? order.latestQuoteId) : (order.latestQuoteId ?? order.orderedQuoteId) };
}

const NO_SHOP_ORDER: AdminSmtShopOrderType = {
  state: 'none',
  quoteRowId: null,
  ctId: null,
  odId: null,
  odStatus: null,
  isPaid: false,
  locked: false,
};

/** 관리자 목록 · 상세용 — 의뢰마다의 주문 상태. locked 는 의뢰 단위(주문됨)다. */
export async function loadSmtShopOrders(orders: readonly SmtOrderCartRef[]): Promise<Map<bigint, AdminSmtShopOrderType>> {
  const links = await loadSmtShopLinks(orders.flatMap((order) => (order.ctId === null ? [] : [order.ctId])));
  const odIds = [...new Set([...links.values()].flatMap((link) => (link.odId === null ? [] : [link.odId])))];
  const headers = await getOrderHeadersLite(odIds);
  const out = new Map<bigint, AdminSmtShopOrderType>();
  for (const order of orders) {
    const link = order.ctId === null ? undefined : links.get(order.ctId);
    if (link === undefined) {
      out.set(order.id, NO_SHOP_ORDER);
      continue;
    }
    out.set(order.id, {
      state: link.state,
      quoteRowId: order.orderedQuoteId === null ? null : Number(order.orderedQuoteId),
      ctId: link.ctId,
      odId: link.odId,
      odStatus: link.odId === null ? null : (headers.get(link.odId)?.odStatus ?? null),
      isPaid: link.state === 'ordered' && isPaidOrderLineStatus(link.ctStatus),
      locked: link.state === 'ordered',
    });
  }
  return out;
}

// ── 의뢰를 잠그고 바꾸기 (§29.10) ─────────────────────────────────────────────────────────

/** 의뢰를 찾는 열쇠 — 행 번호 또는 SmartSMT 주문 번호. */
export type SmtOrderKey = { id: bigint } | { orderId: string };

/** 잠근 의뢰의 지금 모습 — 놓을 때(트랜잭션이 끝날 때)까지 바뀌지 않는다. */
export interface LockedSmtOrder extends SmtOrderCartRef {
  orderId: string;
  latestQuoteId: bigint | null;
  state: SmtShopOrderState;
  /** 담긴 장바구니 번호 — 담겨 있을 때(state 'cart')만. */
  bucket: string | null;
}

// READ COMMITTED — 잠근 뒤에 읽는 값이 그사이 저장된 새 값이어야 한다(lockCartRow). 기본 제한 시간(5초)은 큰 견적서를 쓰기에 짧다.
const LOCK_TX = { isolationLevel: 'ReadCommitted', maxWait: 10_000, timeout: 30_000 } as const;

async function lockSmtOrder(tx: Prisma.TransactionClient, key: SmtOrderKey): Promise<LockedSmtOrder | null> {
  const where = 'id' in key ? Prisma.sql`id = ${key.id}` : Prisma.sql`orderId = ${key.orderId}`;
  const [row] = await tx.$queryRaw<Omit<LockedSmtOrder, 'state' | 'bucket'>[]>(
    Prisma.sql`SELECT id, orderId, ctId, orderedQuoteId, latestQuoteId FROM sp_smt_order WHERE ${where} FOR UPDATE`,
  );
  if (row === undefined) return null;
  const line = row.ctId === null ? null : await lockCartRow(g5ConnOfTx(tx), row.ctId);
  return { ...row, state: line?.state ?? 'none', bucket: line?.state === 'cart' ? line.bucket : null };
}

/**
 * 의뢰를 잠그고 일한다 — 의뢰 행, 그다음 카트 줄. 놓을 때까지 결제(영카트의 카트 UPDATE) · 담기 · 새 견적 · 확정은 그 앞이나 뒤로 밀린다.
 * 의뢰가 없으면 work 에 null 을 준다. work 의 쓰기는 모두 tx 로 한다 — 던지면 카트까지 함께 되돌아간다. 교착으로 밀려나면 처음부터 다시 하므로
 * (저장된 것이 없다) work 는 다시 불려도 되게 쓴다.
 */
export async function withSmtOrder<T>(key: SmtOrderKey, work: (tx: Prisma.TransactionClient, order: LockedSmtOrder | null) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => work(tx, await lockSmtOrder(tx, key)), LOCK_TX);
    } catch (err) {
      if (!isDbDeadlock(err) || attempt >= 3) throw err;
    }
  }
}

/** 결제 처리를 기다리는 시간(초) — 무통장은 0.1초, 카드 승인은 몇 초다. 넘으면 바꾸지 않고 paying 으로 답한다. */
export const SMT_PAYING_WAIT_SECONDS = 3;

/** 맡지 않은 장바구니에 담겨 있다 — 읽고 잠그는 사이 옮겨졌다. */
class CartMovedError extends Error {}

/** 의뢰들이 지금 담겨 있는 장바구니 — 담겨만 있는 것(주문된 것은 뺀다). 여러 의뢰를 한꺼번에 담기 전에 맡을 것을 고를 때 쓴다. */
export async function loadSmtCarts(owner: string, orderIds: readonly string[]): Promise<string[]> {
  const orders = await prisma.spSmtOrder.findMany({ where: { orderId: { in: [...orderIds] }, ownerMbId: owner, ctId: { not: null } }, select: { ctId: true } });
  const links = await loadSmtShopLinks(orders.flatMap(({ ctId }) => (ctId === null ? [] : [ctId])));
  return [...links.values()].flatMap((link) => (link.state === 'cart' ? [link.bucket] : []));
}

/**
 * withSmtOrder 와 같되, 담긴 카트 줄을 빼거나 고칠 수 있는 일에 쓴다 — 그 장바구니를 맡고 한다(holdCarts). 영카트가 그 장바구니의 주문을 처리하고
 * 있으면 끝나기를 waitSeconds 까지 기다린다. 그 안에 끝나면 결과(주문됨 · 실패)를 보고 일하고, 끝나지 않으면 아무것도 하지 않고 paying.
 * heldCarts — 부르는 쪽이 이미 맡은 장바구니들. 주면 여기서는 맡지 않는다: 겹쳐 맡으면 몰렸을 때 연결이 모자라 서로 기다린다(§29.11). 의뢰가 그
 * 밖의 장바구니로 옮겨졌으면(방금 다른 로그인에서 담았다) paying — 잠시 뒤 다시 하면 된다.
 */
export async function changeSmtCart<T>(
  key: SmtOrderKey,
  work: (tx: Prisma.TransactionClient, order: LockedSmtOrder | null) => Promise<T>,
  options: { waitSeconds?: number; heldCarts?: readonly string[] } = {},
): Promise<{ paying: true } | { paying: false; value: T }> {
  const { heldCarts, waitSeconds = SMT_PAYING_WAIT_SECONDS } = options;
  for (let attempt = 1; ; attempt += 1) {
    const seen = heldCarts === undefined ? await prisma.spSmtOrder.findUnique({ where: key, select: { ctId: true } }) : null;
    const link = seen === null ? null : await smtShopLinkOf(seen);
    const carts = heldCarts ?? (link?.state === 'cart' ? [link.bucket] : []);
    const run = (): Promise<T> =>
      withSmtOrder(key, (tx, order) => {
        if (order?.bucket != null && !carts.includes(order.bucket)) throw new CartMovedError();
        return work(tx, order);
      });
    try {
      if (heldCarts !== undefined || carts.length === 0) return { paying: false, value: await run() };
      const held = await holdCarts(carts, waitSeconds, run);
      return held.held ? { paying: false, value: held.value } : { paying: true };
    } catch (err) {
      if (!(err instanceof CartMovedError)) throw err;
      if (heldCarts !== undefined) return { paying: true };
      if (attempt >= 5) throw err; // 그 장바구니를 맡고 다시 한다
    }
  }
}

/** 담아 둔 카트 줄을 뺀다 — 견적이나 확정이 바뀌어 담은 금액이 낡았을 때. 담겨만 있을 때만 빼고, 뺐으면 true(changeSmtCart 안에서 부른다). */
export async function releaseSmtCart(tx: Prisma.TransactionClient, order: LockedSmtOrder): Promise<boolean> {
  if (order.state !== 'cart' || order.ctId === null) return false;
  await removeLockedCartRow(g5ConnOfTx(tx), order.ctId, SMT_ANCHOR_IT_ID, smtIoId(order.id));
  await tx.spSmtOrder.update({ where: { id: order.id }, data: { ctId: null, orderedQuoteId: null } });
  return true;
}

export type SmtReviewChange<T> = { ok: true; value: T } | { ok: false; error: 'ORDERED' | 'PAYING' | 'CHANGED' | 'GONE' };

/**
 * 견적 하나의 확정을 바꾼다(확정 · 임시 저장 · 되돌리기) — 그 견적을 담아 둔 카트 줄이 있으면 함께 뺀다. 그 견적으로 이미 주문됐으면 바꾸지 않는다.
 * 주문한 견적이 아니면(이력의 옛 견적) 주문 · 카트와 상관없이 바꾼다.
 * change 가 null 을 주면(그사이 의뢰가 바뀌어 하지 않았다) 카트도 그대로 두고 CHANGED.
 */
export async function changeSmtReview<T>(
  orderRowId: bigint,
  quoteRowId: bigint,
  log: FastifyBaseLogger,
  change: (tx: Prisma.TransactionClient, order: LockedSmtOrder) => Promise<T | null>,
): Promise<SmtReviewChange<T>> {
  const cart = { released: false };
  const done = await changeSmtCart({ id: orderRowId }, async (tx, order): Promise<SmtReviewChange<T>> => {
    cart.released = false;
    if (order === null) return { ok: false, error: 'GONE' };
    const carted = isSmtOrderedQuote(order, quoteRowId);
    if (carted && order.state === 'ordered') return { ok: false, error: 'ORDERED' };
    const value = await change(tx, order);
    if (value === null) return { ok: false, error: 'CHANGED' };
    if (carted) cart.released = await releaseSmtCart(tx, order);
    return { ok: true, value };
  });
  if (done.paying) return { ok: false, error: 'PAYING' };
  if (cart.released) log.info({ orderRowId: Number(orderRowId) }, 'smartsmt: 확정이 바뀌어 담아 둔 카트 줄을 뺐습니다');
  return done.value;
}

// ── 주문(카트 담기) ───────────────────────────────────────────────────────────────────

/** 주문 금액을 정하는 견적의 칸 — 그 의뢰의 마지막 견적. */
const CART_QUOTE_SELECT = {
  id: true,
  currency: true,
  quantity: true,
  processes: true,
  review: { select: { status: true, total: true } },
} satisfies Prisma.SpSmtQuoteSelect;
export type SmtQuoteForCart = Prisma.SpSmtQuoteGetPayload<{ select: typeof CART_QUOTE_SELECT }>;

/** 확정 합계(원, 부가세 포함). 확정 전이거나 0 이하면 null. */
export function smtConfirmedPrice(quote: Pick<SmtQuoteForCart, 'review'> | null): number | null {
  if (quote?.review?.status !== 'confirmed') return null;
  const price = Math.round(quote.review.total.toNumber());
  return price > 0 ? price : null;
}

/** 주문할 수 없는 이유(견적만 보고 아는 것). 없으면 null. */
export function smtOrderBlockReason(quote: SmtQuoteForCart | null): Extract<SmtOrderError, 'NOT_CONFIRMED' | 'NOT_KRW'> | null {
  if (smtConfirmedPrice(quote) === null) return 'NOT_CONFIRMED';
  // 통화 칸이 없는 견적서는 원화로 본다(SmartSMT 의 기본).
  if (quote?.currency !== null && quote?.currency !== undefined && quote.currency !== SMT_ORDER_CURRENCY) return 'NOT_KRW';
  return null;
}

/** 카트 · 주문서에 보이는 요약 — "공정 PCB · 부품 · 메탈마스크 · SMT · 6세트 · VAT 포함". */
export function smtCartOption(quote: Pick<SmtQuoteForCart, 'processes' | 'quantity'>): string {
  const processes = Array.isArray(quote.processes)
    ? quote.processes.filter((item): item is string => typeof item === 'string').map((code) => SMARTSMT_PROCESS_LABELS[code] ?? code)
    : [];
  return [
    ...(processes.length === 0 ? [] : [`공정 ${processes.join(' · ')}`]),
    ...(quote.quantity === null || quote.quantity <= 0 ? [] : [`${String(quote.quantity)}세트`]),
    'VAT 포함',
  ].join(' · ');
}

export type SmtOrderResult = { ok: true; ctId: number } | { ok: false; error: SmtOrderError };

/**
 * 확정한 의뢰를 카트에 담는다(주문서로 가기 직전). ct_select 는 호출자 몫이다 — 여러 건을 한 번에 고른다.
 * 부르는 쪽이 장바구니를 맡고(holdCarts) 부른다 — 다른 탭에서 그 장바구니를 결제하는 중에 줄을 더하거나 고르면 그 주문에 섞인다.
 * heldCarts = 맡은 장바구니들: 담을 장바구니(cartId)와, 의뢰가 지금 담겨 있는 다른 장바구니(loadSmtCarts).
 *  · 금액은 의뢰를 잠근 뒤에 읽은 **지금 확정**이다 — 담는 사이 담당자가 다른 금액으로 다시 확정하거나 풀었으면 그 값을 따른다(§29.10).
 *  · 이미 주문된 의뢰는 거절한다.
 *  · 같은 장바구니에 담겨 있으면 금액 · 요약을 지금 확정으로 맞추고 그 줄을 다시 쓴다.
 *  · 다른 장바구니에 담겨 있으면(로그인이 바뀌어 장바구니 번호가 달라짐) 그 줄을 빼고 새 줄을 만든다.
 *  · 취소 · 삭제된 줄이면 기록으로 두고 새 줄을 만든다.
 */
export async function orderSmtOrder(
  orderRowId: bigint,
  input: { title: string; mbId: string; cartId: string; ip: string; heldCarts: readonly string[] },
  log: FastifyBaseLogger,
): Promise<SmtOrderResult> {
  const item = await getSmtAnchorItem();
  if (item === null) {
    log.error({ itId: SMT_ANCHOR_IT_ID }, 'SMT 주문 앵커 상품 없음 — pnpm --filter api run smartsmt:seed-anchor 필요');
    return { ok: false, error: 'ANCHOR_ITEM_MISSING' };
  }
  const ioId = smtIoId(orderRowId);
  try {
    const done = await changeSmtCart(
      { id: orderRowId },
      async (tx, order): Promise<SmtOrderResult> => {
        if (order === null) return { ok: false, error: 'NOT_FOUND' };
        if (order.state === 'ordered') return { ok: false, error: 'ALREADY_ORDERED' };
        const quote = order.latestQuoteId === null ? null : await tx.spSmtQuote.findUnique({ where: { id: order.latestQuoteId }, select: CART_QUOTE_SELECT });
        const blocked = smtOrderBlockReason(quote);
        const price = smtConfirmedPrice(quote);
        if (blocked !== null || quote === null || price === null) return { ok: false, error: blocked ?? 'NOT_CONFIRMED' };

        const conn = g5ConnOfTx(tx);
        const option = smtCartOption(quote);
        const here = order.bucket === input.cartId;
        if (order.ctId !== null && order.state === 'cart' && !here) await removeLockedCartRow(conn, order.ctId, item.itId, ioId);
        await deleteQuoteOption(item.itId, ioId, conn); // 남은 옵션 행 멱등 청소(거버 · BOM 관례)
        await insertQuoteOption(item.itId, ioId, price, conn);
        if (order.ctId !== null && here) {
          await updateCartQuoteRow(order.ctId, ioId, price, option, conn);
          await tx.spSmtOrder.update({ where: { id: order.id }, data: { orderedQuoteId: quote.id } });
          return { ok: true, ctId: order.ctId };
        }
        const ctId = await insertCartRow(
          { odId: input.cartId, mbId: input.mbId, item, itemName: `${item.itName} · ${input.title}`.slice(0, 255), ioId, price, option, ip: input.ip },
          conn,
        );
        // 새 주문은 조립 전에서 시작한다 — 취소한 주문에서 올려 둔 조립 단계를 물려받지 않는다(기록은 남긴다, §13.7).
        await tx.spSmtOrder.update({ where: { id: order.id }, data: { ctId, orderedQuoteId: quote.id, assemblyStatus: null } });
        return { ok: true, ctId };
      },
      { heldCarts: input.heldCarts },
    );
    return done.paying ? { ok: false, error: 'ORDER_PAYING' } : done.value;
  } catch (err) {
    log.error({ err, orderRowId: Number(orderRowId) }, 'SMT 주문 담기 실패 — 저장된 것은 없습니다');
    return { ok: false, error: 'CART_INSERT_FAILED' };
  }
}

/**
 * 견적서를 받기 전에 — 그 주문 번호의 의뢰가 이미 주문됐는가. 파일을 올리기 전에 가리려는 것이라 잠그지 않는다: 저장할 때 잠그고 다시 본다
 * (saveSmartsmtQuote). 처음 보는 주문이면 false.
 */
export async function isSmtOrderedAlready(orderId: string): Promise<boolean> {
  const order = await prisma.spSmtOrder.findUnique({ where: { orderId }, select: { ctId: true } });
  return order !== null && (await smtShopLinkOf(order))?.state === 'ordered';
}
