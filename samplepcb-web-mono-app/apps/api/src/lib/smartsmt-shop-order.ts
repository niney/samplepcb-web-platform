import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { SMARTSMT_PROCESS_LABELS, SMT_ORDER_CURRENCY } from '@sp/api-contract';
import type { AdminSmtShopOrderType, SmtOrderError, SmtShopOrderState } from '@sp/api-contract';
import {
  SMT_ANCHOR_IT_ID,
  cartStateFromStatus,
  deleteCartRowIfUnordered,
  deleteQuoteOption,
  getCartOrderLinks,
  getOrderHeadersLite,
  getSmtAnchorItem,
  insertCartRow,
  insertQuoteOption,
  isDbDeadlock,
  isPaidOrderLineStatus,
  updateCartQuoteRow,
  withCartRowLock,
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

// ── 주문(카트 담기) ───────────────────────────────────────────────────────────────────

/** 주문 금액을 정하는 견적의 칸 — 그 의뢰의 마지막 견적. */
export interface SmtQuoteForCart {
  id: bigint;
  currency: string | null;
  quantity: number | null;
  processes: Prisma.JsonValue | null;
  review: { status: string; total: Prisma.Decimal } | null;
}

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
 *  · 이미 주문된 의뢰는 거절한다.
 *  · 같은 장바구니에 담겨 있으면 금액 · 요약을 지금 확정으로 맞추고 그 줄을 다시 쓴다.
 *  · 다른 장바구니에 담겨 있거나(로그인이 바뀌어 장바구니 번호가 달라짐) 취소 · 삭제된 줄이면 새 줄을 만든다.
 */
export async function orderSmtOrder(
  order: SmtOrderCartRef & { latestQuote: SmtQuoteForCart | null },
  input: { title: string; mbId: string; cartId: string; ip: string },
  log: FastifyBaseLogger,
): Promise<SmtOrderResult> {
  const quote = order.latestQuote;
  const blocked = smtOrderBlockReason(quote);
  if (blocked !== null) return { ok: false, error: blocked };
  const price = smtConfirmedPrice(quote);
  if (quote === null || price === null) return { ok: false, error: 'NOT_CONFIRMED' };

  const item = await getSmtAnchorItem();
  if (item === null) {
    log.error({ itId: SMT_ANCHOR_IT_ID }, 'SMT 주문 앵커 상품 없음 — pnpm --filter api run smartsmt:seed-anchor 필요');
    return { ok: false, error: 'ANCHOR_ITEM_MISSING' };
  }

  const ioId = smtIoId(order.id);
  const option = smtCartOption(quote);
  const link = await smtShopLinkOf(order);
  if (link?.state === 'ordered') return { ok: false, error: 'ALREADY_ORDERED' };
  if (link?.state === 'cart') {
    if (link.bucket === input.cartId) {
      await deleteQuoteOption(item.itId, ioId);
      await insertQuoteOption(item.itId, ioId, price);
      await updateCartQuoteRow(link.ctId, ioId, price, option);
      await prisma.spSmtOrder.update({ where: { id: order.id }, data: { orderedQuoteId: quote.id } });
      return { ok: true, ctId: link.ctId };
    }
    // 다른 장바구니의 줄 — 그 줄을 빼고 지금 장바구니에 새로 담는다. 그사이 주문됐으면(0행) 거절한다.
    if (!(await deleteCartRowIfUnordered(link.ctId, item.itId, ioId))) return { ok: false, error: 'ALREADY_ORDERED' };
  }
  // 주문 취소 · 주문 삭제 · 장바구니에서 뺌 → 옛 줄은 기록으로 두고 새 줄로 다시 담는다.

  await deleteQuoteOption(item.itId, ioId); // 남은 옵션 행 멱등 청소(거버 · BOM 관례)
  await insertQuoteOption(item.itId, ioId, price);
  let ctId: number;
  try {
    ctId = await insertCartRow({
      odId: input.cartId,
      mbId: input.mbId,
      item,
      itemName: `${item.itName} · ${input.title}`.slice(0, 255),
      ioId,
      price,
      option,
      ip: input.ip,
    });
  } catch (err) {
    await deleteQuoteOption(item.itId, ioId).catch(() => undefined);
    log.error({ err, orderRowId: Number(order.id) }, 'g5_shop_cart INSERT 실패 (SMT 주문 담기)');
    return { ok: false, error: 'CART_INSERT_FAILED' };
  }
  // 새 주문은 조립 전에서 시작한다 — 취소한 주문에서 올려 둔 조립 단계를 물려받지 않는다(기록은 남긴다, §13.7).
  await prisma.spSmtOrder.update({ where: { id: order.id }, data: { ctId, orderedQuoteId: quote.id, assemblyStatus: null } });
  return { ok: true, ctId };
}

/**
 * 카트에만 담긴(아직 주문 전) 의뢰의 카트 줄을 뺀다 — 견적이나 확정이 바뀌어 담아 둔 금액이 낡았을 때.
 * 뺐으면 true. 담겨 있지 않거나 그사이 주문됐으면 false(주문된 줄은 건드리지 않는다).
 */
export async function releaseSmtCart(order: Pick<SmtOrderCartRef, 'id' | 'ctId'>): Promise<boolean> {
  if (order.ctId === null) return false;
  if (!(await deleteCartRowIfUnordered(order.ctId, SMT_ANCHOR_IT_ID, smtIoId(order.id)))) return false;
  await prisma.spSmtOrder.updateMany({ where: { id: order.id, ctId: order.ctId }, data: { ctId: null, orderedQuoteId: null } });
  return true;
}

/**
 * 주문되지 않은 의뢰의 확정을 바꾼다(§29.9) — 카트 줄을 잠근 채 주문 여부를 보고, 담아 둔 줄이 있으면 빼고, change 를 한다. 셋 사이에 결제가 끼어들지
 * 못한다: 전에는 결제한 의뢰의 확정이 풀려 고객에게 확정 견적서가 없고, 주문 잠금 때문에 다시 확정할 수도 없었다.
 * 이미 주문됐으면 아무것도 하지 않고 ordered. 바꾼 것이 없으면(changed 가 false) 뺀 줄을 되돌린다.
 * 카트에서 **먼저** 뺀다 — 다른 카트 작업과 교착이 나 밀려나면 잠금도 함께 풀리는데, 아직 바꾼 것이 없어 처음부터 다시 하면 된다.
 * change 안에서는 g5 를 읽지 않는다(withCartRowLock).
 */
export async function changeUnorderedSmtOrder<T>(
  order: Pick<SmtOrderCartRef, 'id' | 'ctId'>,
  log: FastifyBaseLogger,
  change: () => Promise<T>,
  changed: (value: T) => boolean = () => true,
): Promise<{ ordered: true } | { ordered: false; value: T }> {
  const progress = { started: false };
  const run = () =>
    withCartRowLock(order.ctId, async (cart) => {
      if (cart.state === 'ordered') return null;
      const released = cart.state === 'cart' && (await cart.remove(SMT_ANCHOR_IT_ID, smtIoId(order.id)));
      progress.started = true;
      const value = await change();
      if (!released || changed(value)) return { value, released };
      await cart.restore();
      return { value, released: false };
    });
  const again = (err: unknown): ReturnType<typeof run> => {
    if (progress.started || !isDbDeadlock(err)) throw err;
    return run();
  };
  const done = await run().catch(again).catch(again);
  if (done === null) return { ordered: true };
  if (done.released) {
    await prisma.spSmtOrder.updateMany({ where: { id: order.id, ctId: order.ctId }, data: { ctId: null, orderedQuoteId: null } });
    log.info({ orderRowId: Number(order.id) }, 'smartsmt: 확정이 바뀌어 담아 둔 카트 줄을 뺐습니다');
  }
  return { ordered: false, value: done.value };
}

/** 견적서를 받기 전에 — 그 주문 번호의 의뢰가 지금 어떤 주문 상태인가. 처음 보는 주문이면 'none'. */
export async function smtReceiveLock(
  orderId: string,
): Promise<{ state: SmtShopOrderState; order: SmtOrderCartRef | null }> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { orderId },
    select: { id: true, ctId: true, orderedQuoteId: true },
  });
  if (order === null) return { state: 'none', order: null };
  return { state: (await smtShopLinkOf(order))?.state ?? 'none', order };
}
