import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cartStateFromStatus } from './g5-db';
import type * as G5Db from './g5-db';

// SmartSMT 의뢰의 주문 전환(docs §13) — 영카트(g5) 접근은 흉내로 바꾸고, 상태 판정(cartStateFromStatus 등)은 진짜를 쓴다.
const { db, tx, g5, held } = vi.hoisted(() => ({
  db: { spSmtOrder: { findUnique: vi.fn(), findMany: vi.fn() }, $transaction: vi.fn() },
  tx: { $queryRaw: vi.fn(), spSmtOrder: { update: vi.fn() }, spSmtQuote: { findUnique: vi.fn() } },
  g5: {
    getCartOrderLinks: vi.fn(),
    getOrderHeadersLite: vi.fn(),
    getSmtAnchorItem: vi.fn(),
    insertCartRow: vi.fn(),
    insertQuoteOption: vi.fn(),
    updateCartQuoteRow: vi.fn(),
    deleteQuoteOption: vi.fn(),
    lockCartRow: vi.fn(),
    removeLockedCartRow: vi.fn(),
    holdCarts: vi.fn(),
    g5ConnOfTx: vi.fn(),
  },
  /** 맡았던 장바구니들. */
  held: [] as string[],
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), ...g5 }));

const {
  changeSmtCart,
  changeSmtReview,
  isSmtOrderedAlready,
  isSmtOrderedQuote,
  loadSmtCarts,
  loadSmtShopLinks,
  loadSmtShopOrders,
  orderSmtOrder,
  releaseSmtCart,
  smtCartOption,
  smtConfirmedPrice,
  smtCurrentQuoteOf,
  smtIoId,
  smtOrderBlockReason,
  withSmtOrder,
} = await import('./smartsmt-shop-order');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
/** 트랜잭션의 연결 표지 — 카트 문장이 의뢰와 같은 트랜잭션으로 가는지 본다. */
const CONN = { of: 'tx' };
const ANCHOR = { itId: 'sp-smt-assy', itName: 'SMT 조립 주문', scType: 1, scMethod: 0, scPrice: 0, scMinimum: 0, scQty: 0, notax: 0 };
const CART = '2026120500000001';
const OD = '2026120512345678';

const quote = (over: Record<string, unknown> = {}) => ({
  id: 70n,
  currency: 'KRW' as string | null,
  quantity: 6 as number | null,
  processes: ['pcb', 'parts', 'stencil', 'smt'] as Prisma.JsonValue | null,
  review: { status: 'confirmed', total: new Prisma.Decimal(314116) } as { status: string; total: Prisma.Decimal } | null,
  ...over,
});
/** 의뢰 행 흉내 — 잠그면 읽히는 값. */
let row: { id: bigint; orderId: string; ctId: number | null; orderedQuoteId: bigint | null; latestQuoteId: bigint | null } | null;
const setOrder = (over: Partial<NonNullable<typeof row>> = {}): void => {
  row = { id: 7n, orderId: 'O-1', ctId: null, orderedQuoteId: null, latestQuoteId: 70n, ...over };
};
const input = { title: 'MULTI_MAIN_REV0', mbId: 'hong123', cartId: CART, ip: '203.0.113.7', heldCarts: [CART] };
/** 카트 줄 흉내 — 줄 번호 → { od_id, ct_status }. */
const cartRows = (rows: Record<number, { odId: string; ctStatus: string }>): void => {
  g5.getCartOrderLinks.mockImplementation((ctIds: number[]) =>
    Promise.resolve(
      new Map(
        ctIds.flatMap((ctId) => {
          const line = rows[ctId];
          return line === undefined ? [] : [[ctId, { ...line, ordered: line.ctStatus !== '쇼핑' }] as const];
        }),
      ),
    ),
  );
  g5.lockCartRow.mockImplementation((_conn: unknown, ctId: number) => {
    const line = rows[ctId];
    return Promise.resolve(line === undefined ? null : { state: cartStateFromStatus(line.ctStatus), bucket: line.odId });
  });
};
const deadlock = () => Object.assign(new Error('Deadlock found'), { errno: 1213 });

beforeEach(() => {
  vi.clearAllMocks();
  held.length = 0;
  cartRows({});
  setOrder();
  g5.getOrderHeadersLite.mockResolvedValue(new Map());
  g5.getSmtAnchorItem.mockResolvedValue(ANCHOR);
  g5.insertCartRow.mockResolvedValue(501);
  g5.insertQuoteOption.mockResolvedValue(undefined);
  g5.updateCartQuoteRow.mockResolvedValue(undefined);
  g5.removeLockedCartRow.mockResolvedValue(true);
  g5.deleteQuoteOption.mockResolvedValue(undefined);
  g5.g5ConnOfTx.mockReturnValue(CONN);
  g5.holdCarts.mockImplementation(async (buckets: string[], _wait: number, work: () => Promise<unknown>) => {
    held.push(...buckets);
    return { held: true, value: await work() };
  });
  db.spSmtOrder.findUnique.mockImplementation(() => Promise.resolve(row));
  db.$transaction.mockImplementation((work: (client: typeof tx) => Promise<unknown>) => work(tx));
  tx.$queryRaw.mockImplementation(() => Promise.resolve(row === null ? [] : [{ ...row }]));
  tx.spSmtOrder.update.mockResolvedValue({});
  tx.spSmtQuote.findUnique.mockResolvedValue(quote());
});

describe('SMT 주문 — 금액 · 요약', () => {
  it('주문 금액은 확정 합계(부가세 포함)다 — 확정 전 · 임시 저장 · 0원 이하는 금액이 없다', () => {
    expect(smtConfirmedPrice(quote())).toBe(314116);
    // 소수는 원 단위로 반올림한다.
    expect(smtConfirmedPrice(quote({ review: { status: 'confirmed', total: new Prisma.Decimal('314116.5') } }))).toBe(314117);
    expect(smtConfirmedPrice(quote({ review: { status: 'draft', total: new Prisma.Decimal(314116) } }))).toBeNull();
    expect(smtConfirmedPrice(quote({ review: null }))).toBeNull();
    expect(smtConfirmedPrice(quote({ review: { status: 'confirmed', total: new Prisma.Decimal(0) } }))).toBeNull();
    expect(smtConfirmedPrice(null)).toBeNull();
  });

  it('주문할 수 없는 이유 — 확정 전이 먼저, 그다음 원화가 아닌 견적. 통화 칸이 없으면 원화로 본다', () => {
    expect(smtOrderBlockReason(quote())).toBeNull();
    expect(smtOrderBlockReason(quote({ currency: null }))).toBeNull();
    expect(smtOrderBlockReason(quote({ currency: 'USD' }))).toBe('NOT_KRW');
    expect(smtOrderBlockReason(quote({ currency: 'USD', review: null }))).toBe('NOT_CONFIRMED');
    expect(smtOrderBlockReason(null)).toBe('NOT_CONFIRMED');
  });

  it('카트 요약 — 공정 · 세트 수 · VAT 포함. 모르는 공정은 코드 그대로, 없는 칸은 뺀다', () => {
    expect(smtCartOption(quote())).toBe('공정 PCB · 부품 · 메탈마스크 · SMT · 6세트 · VAT 포함');
    expect(smtCartOption(quote({ processes: ['smt', 'coating'], quantity: null }))).toBe('공정 SMT · coating · VAT 포함');
    expect(smtCartOption(quote({ processes: null, quantity: 0 }))).toBe('VAT 포함');
  });

  it('카트 옵션 번호는 의뢰마다 하나다', () => {
    expect(smtIoId(7n)).toBe('smt-7');
    expect(smtIoId(7)).toBe('smt-7');
  });
});

describe('SMT 주문 — 카트 줄에서 읽는 상태', () => {
  it("'쇼핑' 은 담김, 취소 · 반품 · 품절 · 삭제는 주문 취소, 그 밖은 주문됨 — 주문 번호는 주문된 줄에만 있다", async () => {
    cartRows({
      1: { odId: CART, ctStatus: '쇼핑' },
      2: { odId: OD, ctStatus: '주문' },
      3: { odId: OD, ctStatus: '입금' },
      4: { odId: OD, ctStatus: '취소' },
      5: { odId: OD, ctStatus: '삭제' },
    });
    const links = await loadSmtShopLinks([1, 2, 3, 4, 5, 6, 2]);
    expect([...links.values()].map((link) => [link.ctId, link.state, link.odId])).toEqual([
      [1, 'cart', null],
      [2, 'ordered', OD],
      [3, 'ordered', OD],
      [4, 'canceled', OD],
      [5, 'canceled', OD],
    ]);
    expect(links.get(1)?.bucket).toBe(CART);
    // 같은 번호는 한 번만 묻고, 줄이 없으면(6) 맵에 없다.
    expect(g5.getCartOrderLinks).toHaveBeenCalledWith([1, 2, 3, 4, 5, 6]);
    expect(links.has(6)).toBe(false);
    // 물을 번호가 없으면 영카트를 부르지 않는다.
    expect((await loadSmtShopLinks([])).size).toBe(0);
    expect(g5.getCartOrderLinks).toHaveBeenCalledTimes(1);
  });

  it('관리자용 — 주문 헤더의 상태를 붙이고, 입금 여부는 카트 줄로 본다', async () => {
    cartRows({ 501: { odId: OD, ctStatus: '입금' }, 502: { odId: CART, ctStatus: '쇼핑' }, 503: { odId: 'OD-CANCEL', ctStatus: '취소' } });
    g5.getOrderHeadersLite.mockResolvedValue(new Map([[OD, { odStatus: '입금' }], ['OD-CANCEL', { odStatus: '취소' }]]));
    const out = await loadSmtShopOrders([
      { id: 7n, ctId: 501, orderedQuoteId: 70n },
      { id: 8n, ctId: 502, orderedQuoteId: 80n },
      { id: 9n, ctId: 503, orderedQuoteId: null },
      { id: 10n, ctId: null, orderedQuoteId: null },
      { id: 11n, ctId: 599, orderedQuoteId: 110n }, // 카트 줄이 사라짐
    ]);
    expect(out.get(7n)).toEqual({ state: 'ordered', quoteRowId: 70, ctId: 501, odId: OD, odStatus: '입금', isPaid: true, locked: true });
    expect(out.get(8n)).toEqual({ state: 'cart', quoteRowId: 80, ctId: 502, odId: null, odStatus: null, isPaid: false, locked: false });
    expect(out.get(9n)).toEqual({ state: 'canceled', quoteRowId: null, ctId: 503, odId: 'OD-CANCEL', odStatus: '취소', isPaid: false, locked: false });
    const none = { state: 'none', quoteRowId: null, ctId: null, odId: null, odStatus: null, isPaid: false, locked: false };
    expect(out.get(10n)).toEqual(none);
    expect(out.get(11n)).toEqual(none);
    // 장바구니 번호는 주문 번호가 아니다 — 헤더를 묻지 않는다.
    expect(g5.getOrderHeadersLite).toHaveBeenCalledWith([OD, 'OD-CANCEL']);
  });

  it('미입금 주문은 주문됨이지만 입금 전이다', async () => {
    cartRows({ 501: { odId: OD, ctStatus: '주문' } });
    g5.getOrderHeadersLite.mockResolvedValue(new Map([[OD, { odStatus: '주문' }]]));
    expect((await loadSmtShopOrders([{ id: 7n, ctId: 501, orderedQuoteId: 70n }])).get(7n)).toMatchObject({
      state: 'ordered',
      isPaid: false,
      locked: true,
    });
  });

  it('주문한 견적인가 — 담은 견적 번호가 비어 있으면 그렇다고 본다', () => {
    expect(isSmtOrderedQuote({ orderedQuoteId: 70n }, 70n)).toBe(true);
    expect(isSmtOrderedQuote({ orderedQuoteId: 70n }, 60n)).toBe(false);
    expect(isSmtOrderedQuote({ orderedQuoteId: null }, 60n)).toBe(true);
  });
});

describe('SMT 주문 — 카트에 담기', () => {
  it('확정한 의뢰를 새 카트 줄로 담는다 — 금액은 확정 합계, 줄 번호와 담은 견적을 적어 둔다. 모두 한 트랜잭션이다', async () => {
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: true, ctId: 501 });
    // 남은 옵션 행을 치우고 새로 만든 뒤 카트에 넣는다(코어의 가격 재검증을 통과하는 순서).
    expect(g5.deleteQuoteOption).toHaveBeenCalledWith('sp-smt-assy', 'smt-7', CONN);
    expect(g5.insertQuoteOption).toHaveBeenCalledWith('sp-smt-assy', 'smt-7', 314116, CONN);
    expect(g5.insertCartRow).toHaveBeenCalledWith(
      {
        odId: CART,
        mbId: 'hong123',
        item: ANCHOR,
        itemName: 'SMT 조립 주문 · MULTI_MAIN_REV0',
        ioId: 'smt-7',
        price: 314116,
        option: '공정 PCB · 부품 · 메탈마스크 · SMT · 6세트 · VAT 포함',
        ip: '203.0.113.7',
      },
      CONN,
    );
    expect(tx.spSmtOrder.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 7n }, data: { ctId: 501, orderedQuoteId: 70n, assemblyStatus: null } });
    // 담은 적이 없는 의뢰는 카트 상태를 묻지 않는다. 담을 장바구니는 부르는 쪽(라우트)이 맡고 있다 — 여기서 또 맡지 않는다.
    expect(g5.getCartOrderLinks).not.toHaveBeenCalled();
    expect(held).toEqual([]);
  });

  it('금액은 의뢰를 잠근 뒤에 읽은 마지막 견적의 확정이다 — 담는 사이 새 견적이 왔거나 다시 확정했으면 그 값(§29.10)', async () => {
    setOrder({ latestQuoteId: 71n });
    tx.spSmtQuote.findUnique.mockResolvedValue(quote({ id: 71n, review: { status: 'confirmed', total: new Prisma.Decimal(400000) } }));
    await orderSmtOrder(7n, input, log);
    expect(tx.spSmtQuote.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 71n } }));
    expect(g5.insertCartRow).toHaveBeenCalledWith(expect.objectContaining({ price: 400000 }), CONN);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.spSmtQuote.findUnique.mock.invocationCallOrder[0] ?? 0);
  });

  it.each([
    ['확정 전', quote({ review: null }), 'NOT_CONFIRMED'],
    ['임시 저장', quote({ review: { status: 'draft', total: new Prisma.Decimal(100) } }), 'NOT_CONFIRMED'],
    ['원화가 아님', quote({ currency: 'USD' }), 'NOT_KRW'],
  ])('%s — 담지 않는다', async (_label, latest, error) => {
    tx.spSmtQuote.findUnique.mockResolvedValue(latest);
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: false, error });
    expect(g5.insertCartRow).not.toHaveBeenCalled();
    expect(tx.spSmtOrder.update).not.toHaveBeenCalled();
  });

  it('견적이 없거나 그사이 지워진 의뢰는 담지 않는다', async () => {
    setOrder({ latestQuoteId: null });
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: false, error: 'NOT_CONFIRMED' });
    row = null;
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(g5.insertCartRow).not.toHaveBeenCalled();
  });

  it('결제용 고정 상품이 없으면 담지 않는다 (시드 누락)', async () => {
    g5.getSmtAnchorItem.mockResolvedValue(null);
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: false, error: 'ANCHOR_ITEM_MISSING' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('이미 주문된 의뢰는 거절한다 — 카트를 건드리지 않는다', async () => {
    cartRows({ 501: { odId: OD, ctStatus: '주문' } });
    setOrder({ ctId: 501, orderedQuoteId: 70n });
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: false, error: 'ALREADY_ORDERED' });
    expect(g5.insertQuoteOption).not.toHaveBeenCalled();
    expect(g5.deleteQuoteOption).not.toHaveBeenCalled();
    expect(g5.insertCartRow).not.toHaveBeenCalled();
  });

  it('같은 장바구니에 담겨 있으면 그 줄의 금액 · 요약을 지금 확정으로 맞춘다', async () => {
    cartRows({ 501: { odId: CART, ctStatus: '쇼핑' } });
    setOrder({ ctId: 501, orderedQuoteId: 60n, latestQuoteId: 71n });
    tx.spSmtQuote.findUnique.mockResolvedValue(quote({ id: 71n, review: { status: 'confirmed', total: new Prisma.Decimal(400000) } }));
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: true, ctId: 501 });
    expect(g5.insertQuoteOption).toHaveBeenCalledWith('sp-smt-assy', 'smt-7', 400000, CONN);
    expect(g5.updateCartQuoteRow).toHaveBeenCalledWith(501, 'smt-7', 400000, '공정 PCB · 부품 · 메탈마스크 · SMT · 6세트 · VAT 포함', CONN);
    expect(g5.removeLockedCartRow).not.toHaveBeenCalled();
    expect(g5.insertCartRow).not.toHaveBeenCalled();
    // 담은 견적은 지금의 마지막 견적으로 바뀐다. 이미 맡고 있는 장바구니라 또 맡지 않는다(자기를 기다린다).
    expect(tx.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { orderedQuoteId: 71n } });
    expect(held).toEqual([]);
  });

  it('다른 장바구니에 담겨 있으면 그 줄을 빼고 지금 장바구니에 새로 담는다 — 두 장바구니 모두 부르는 쪽이 맡고 있다', async () => {
    cartRows({ 501: { odId: '2026120100000009', ctStatus: '쇼핑' } });
    setOrder({ ctId: 501, orderedQuoteId: 70n });
    g5.insertCartRow.mockResolvedValue(777);
    expect(await orderSmtOrder(7n, { ...input, heldCarts: [CART, '2026120100000009'] }, log)).toEqual({ ok: true, ctId: 777 });
    expect(g5.removeLockedCartRow).toHaveBeenCalledWith(CONN, 501, 'sp-smt-assy', 'smt-7');
    expect(g5.updateCartQuoteRow).not.toHaveBeenCalled();
    expect(tx.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { ctId: 777, orderedQuoteId: 70n, assemblyStatus: null } });
    // 여기서 더 맡지 않는다 — 하나를 쥔 채 또 맡으면 몰렸을 때 서로 기다리다 멈춘다(§29.11).
    expect(held).toEqual([]);
  });

  it('맡지 않은 장바구니로 그사이 옮겨졌으면 담지 않는다 — ORDER_PAYING, 카트를 건드리지 않는다', async () => {
    cartRows({ 501: { odId: '2026120100000009', ctStatus: '쇼핑' } });
    setOrder({ ctId: 501, orderedQuoteId: 70n });
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: false, error: 'ORDER_PAYING' });
    expect(g5.removeLockedCartRow).not.toHaveBeenCalled();
    expect(g5.insertCartRow).not.toHaveBeenCalled();
    expect(held).toEqual([]);
  });

  it.each([
    ['주문이 취소된 의뢰', { 501: { odId: OD, ctStatus: '취소' } }],
    ['주문이 지워진 의뢰', { 501: { odId: OD, ctStatus: '삭제' } }],
    ['장바구니에서 뺀 의뢰(줄 없음)', {}],
  ])('%s 는 옛 줄을 두고 새 줄로 다시 담는다', async (_label, rows) => {
    cartRows(rows);
    setOrder({ ctId: 501, orderedQuoteId: 60n });
    g5.insertCartRow.mockResolvedValue(777);
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: true, ctId: 777 });
    expect(g5.removeLockedCartRow).not.toHaveBeenCalled();
    expect(tx.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { ctId: 777, orderedQuoteId: 70n, assemblyStatus: null } });
  });

  it('담다가 실패하면 트랜잭션째 없던 일이 된다 — 치울 것을 따로 치우지 않는다', async () => {
    g5.insertCartRow.mockRejectedValue(new Error('insert failed'));
    expect(await orderSmtOrder(7n, input, log)).toEqual({ ok: false, error: 'CART_INSERT_FAILED' });
    expect(g5.deleteQuoteOption).toHaveBeenCalledTimes(1);
    expect(tx.spSmtOrder.update).not.toHaveBeenCalled();
  });

  it('의뢰 이름이 길어도 상품명 칸(255자)을 넘기지 않는다', async () => {
    await orderSmtOrder(7n, { ...input, title: '가'.repeat(300) }, log);
    const name = (g5.insertCartRow.mock.calls[0]?.[0] as { itemName: string }).itemName;
    expect(name.length).toBe(255);
    expect(name.startsWith('SMT 조립 주문 · 가')).toBe(true);
  });
});

describe('의뢰를 잠그고 바꾸기 (§29.10)', () => {
  it('의뢰 행 다음에 카트 줄을 잠그고, 잠근 뒤의 값을 준다 — 장바구니 번호는 담겨 있을 때만', async () => {
    cartRows({ 501: { odId: CART, ctStatus: '쇼핑' }, 502: { odId: OD, ctStatus: '입금' } });
    setOrder({ ctId: 501, orderedQuoteId: 70n });
    expect(await withSmtOrder({ id: 7n }, (_tx, order) => Promise.resolve(order))).toEqual({ id: 7n, orderId: 'O-1', ctId: 501, orderedQuoteId: 70n, latestQuoteId: 70n, state: 'cart', bucket: CART });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(g5.lockCartRow.mock.invocationCallOrder[0] ?? 0);
    expect(g5.lockCartRow).toHaveBeenCalledWith(CONN, 501);
    // 잠근 뒤에 읽는 값이 새 값이어야 한다.
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ isolationLevel: 'ReadCommitted' }));
    setOrder({ ctId: 502, orderedQuoteId: 70n });
    expect(await withSmtOrder({ orderId: 'O-1' }, (_tx, order) => Promise.resolve(order))).toMatchObject({ state: 'ordered', bucket: null });
    setOrder();
    expect(await withSmtOrder({ id: 7n }, (_tx, order) => Promise.resolve(order))).toMatchObject({ state: 'none', bucket: null });
    row = null;
    expect(await withSmtOrder({ id: 9n }, (_tx, order) => Promise.resolve(order))).toBeNull();
  });

  it('교착으로 밀려나면 처음부터 다시 한다(세 번까지) — 다른 오류는 그대로 던진다', async () => {
    db.$transaction.mockRejectedValueOnce(deadlock()).mockRejectedValueOnce({ code: 'P2034' });
    expect(await withSmtOrder({ id: 7n }, () => Promise.resolve('됨'))).toBe('됨');
    expect(db.$transaction).toHaveBeenCalledTimes(3);
    db.$transaction.mockImplementation(() => Promise.reject(deadlock()));
    await expect(withSmtOrder({ id: 7n }, () => Promise.resolve('됨'))).rejects.toThrow('Deadlock');
    expect(db.$transaction).toHaveBeenCalledTimes(6);
    db.$transaction.mockRejectedValueOnce(new Error('closed'));
    await expect(withSmtOrder({ id: 7n }, () => Promise.resolve('됨'))).rejects.toThrow('closed');
    expect(db.$transaction).toHaveBeenCalledTimes(7);
  });

  it('담겨 있으면 그 장바구니를 맡고 바꾼다 — 결제를 처리하고 있으면 기다렸다가 하지 않고 알린다', async () => {
    const work = vi.fn(() => Promise.resolve('됨'));
    expect(await changeSmtCart({ id: 7n }, work)).toEqual({ paying: false, value: '됨' });
    expect(held).toEqual([]); // 담긴 적이 없으면 맡을 것이 없다
    cartRows({ 501: { odId: CART, ctStatus: '쇼핑' } });
    setOrder({ ctId: 501 });
    expect(await changeSmtCart({ id: 7n }, work)).toEqual({ paying: false, value: '됨' });
    expect(g5.holdCarts).toHaveBeenLastCalledWith([CART], 3, expect.any(Function));
    g5.holdCarts.mockResolvedValueOnce({ held: false });
    work.mockClear();
    expect(await changeSmtCart({ id: 7n }, work, { waitSeconds: 10 })).toEqual({ paying: true });
    expect(g5.holdCarts).toHaveBeenLastCalledWith([CART], 10, expect.any(Function));
    expect(work).not.toHaveBeenCalled();
  });

  it('읽고 잠그는 사이 담겼으면 바꾸지 않고, 그 장바구니를 맡고 다시 한다', async () => {
    const work = vi.fn((_tx: unknown, order: { state: string } | null) => Promise.resolve(order?.state));
    db.spSmtOrder.findUnique.mockResolvedValueOnce({ ctId: null }); // 처음 읽을 때는 담기 전
    cartRows({ 501: { odId: CART, ctStatus: '쇼핑' } });
    setOrder({ ctId: 501 });
    expect(await changeSmtCart({ id: 7n }, work)).toEqual({ paying: false, value: 'cart' });
    expect(work).toHaveBeenCalledTimes(1);
    expect(held).toEqual([CART]);
  });

  it('의뢰들이 지금 담겨 있는 장바구니 — 그 회원의 것 가운데 담겨만 있는 것(한꺼번에 담기 전에 맡을 것)', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([{ ctId: 501 }, { ctId: 502 }, { ctId: 503 }]);
    cartRows({ 501: { odId: '2026120100000009', ctStatus: '쇼핑' }, 502: { odId: OD, ctStatus: '주문' } });
    expect(await loadSmtCarts('hong123', ['O-1', 'O-2', 'O-3'])).toEqual(['2026120100000009']);
    expect(db.spSmtOrder.findMany).toHaveBeenCalledWith({ where: { orderId: { in: ['O-1', 'O-2', 'O-3'] }, ownerMbId: 'hong123', ctId: { not: null } }, select: { ctId: true } });
  });
});

describe('SMT 주문 — 담아 둔 카트 줄 빼기', () => {
  const locked = { id: 7n, orderId: 'O-1', ctId: 501, orderedQuoteId: 70n, latestQuoteId: 70n, state: 'cart' as const, bucket: CART };
  const release = (over: Partial<Parameters<typeof releaseSmtCart>[1]>) => releaseSmtCart(tx as unknown as Prisma.TransactionClient, { ...locked, ...over });

  it('담겨만 있는 줄을 옵션 행과 함께 빼고 의뢰의 줄 번호 · 담은 견적을 비운다 — 같은 트랜잭션으로', async () => {
    expect(await release({})).toBe(true);
    expect(g5.removeLockedCartRow).toHaveBeenCalledWith(CONN, 501, 'sp-smt-assy', 'smt-7');
    expect(tx.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { ctId: null, orderedQuoteId: null } });
  });

  it('주문됐거나 취소됐거나 담은 적이 없으면 아무것도 바꾸지 않는다', async () => {
    for (const over of [{ state: 'ordered' }, { state: 'canceled' }, { state: 'none' }, { ctId: null }] as const) expect(await release(over)).toBe(false);
    expect(g5.removeLockedCartRow).not.toHaveBeenCalled();
    expect(tx.spSmtOrder.update).not.toHaveBeenCalled();
  });
});

describe('견적의 확정 바꾸기 (§29.10)', () => {
  const change = vi.fn();
  beforeEach(() => {
    change.mockReset().mockResolvedValue({ status: 'draft' });
    cartRows({ 501: { odId: CART, ctStatus: '쇼핑' } });
    setOrder({ ctId: 501, orderedQuoteId: 70n });
  });

  it('담아 둔 견적이면 확정을 바꾸고 그 카트 줄을 함께 뺀다', async () => {
    expect(await changeSmtReview(7n, 70n, log, change)).toEqual({ ok: true, value: { status: 'draft' } });
    expect(change).toHaveBeenCalledWith(tx, expect.objectContaining({ state: 'cart', latestQuoteId: 70n }));
    expect(g5.removeLockedCartRow).toHaveBeenCalledTimes(1);
    expect(held).toEqual([CART]);
  });

  it('그 견적으로 주문됐으면 바꾸지 않는다 — 다시 읽어 잠근 뒤의 값으로 본다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue({ ctId: null }); // 처음 읽을 때는 담기 전이었다
    cartRows({ 501: { odId: OD, ctStatus: '입금' } });
    expect(await changeSmtReview(7n, 70n, log, change)).toEqual({ ok: false, error: 'ORDERED' });
    expect(change).not.toHaveBeenCalled();
  });

  it('주문한 견적이 아니면(이력의 옛 견적) 주문 · 카트와 상관없이 바꾼다', async () => {
    cartRows({ 501: { odId: OD, ctStatus: '입금' } });
    expect((await changeSmtReview(7n, 60n, log, change)).ok).toBe(true);
    cartRows({ 501: { odId: CART, ctStatus: '쇼핑' } });
    expect((await changeSmtReview(7n, 60n, log, change)).ok).toBe(true);
    expect(g5.removeLockedCartRow).not.toHaveBeenCalled();
  });

  it('바꾸지 않기로 했으면(null) 카트도 그대로 둔다 · 결제 중 · 지워진 의뢰', async () => {
    change.mockResolvedValue(null);
    expect(await changeSmtReview(7n, 70n, log, change)).toEqual({ ok: false, error: 'CHANGED' });
    expect(g5.removeLockedCartRow).not.toHaveBeenCalled();
    g5.holdCarts.mockResolvedValueOnce({ held: false });
    expect(await changeSmtReview(7n, 70n, log, change)).toEqual({ ok: false, error: 'PAYING' });
    row = null;
    expect(await changeSmtReview(7n, 70n, log, change)).toEqual({ ok: false, error: 'GONE' });
  });
});

describe('의뢰의 지금 견적 (§29.4)', () => {
  it('실제로 주문된 의뢰는 주문한 견적, 담김 · 취소 · 장바구니에서 뺀 의뢰는 마지막 견적', () => {
    const order = { orderedQuoteId: 70n, latestQuoteId: 71n };
    expect(smtCurrentQuoteOf(order, { state: 'ordered' })).toEqual({ ordered: true, quoteRowId: 70n });
    for (const shop of [{ state: 'cart' }, { state: 'canceled' }, { state: 'none' }, null, undefined] as const) {
      expect(smtCurrentQuoteOf(order, shop)).toEqual({ ordered: false, quoteRowId: 71n });
    }
    // 담은 견적 번호가 없는 옛 주문은 마지막 견적으로 본다.
    expect(smtCurrentQuoteOf({ orderedQuoteId: null, latestQuoteId: 71n }, { state: 'ordered' })).toEqual({ ordered: true, quoteRowId: 71n });
  });
});

describe('SMT 주문 — 견적서를 받기 전의 확인', () => {
  it('처음 보는 주문 · 담은 적이 없는 의뢰는 영카트를 묻지 않는다', async () => {
    row = null;
    expect(await isSmtOrderedAlready('NEW-ORDER')).toBe(false);
    setOrder();
    expect(await isSmtOrderedAlready('O-1')).toBe(false);
    expect(db.spSmtOrder.findUnique).toHaveBeenLastCalledWith({ where: { orderId: 'O-1' }, select: { ctId: true } });
    expect(g5.getCartOrderLinks).not.toHaveBeenCalled();
  });

  it.each([
    ['주문', true],
    ['입금', true],
    ['쇼핑', false],
    ['취소', false],
  ])('카트 줄이 %s → 주문됨 %s', async (ctStatus, ordered) => {
    setOrder({ ctId: 501, orderedQuoteId: 70n });
    cartRows({ 501: { odId: OD, ctStatus } });
    expect(await isSmtOrderedAlready('O-1')).toBe(ordered);
  });

  it('카트 줄이 사라졌으면 주문되지 않은 것으로 본다', async () => {
    setOrder({ ctId: 501, orderedQuoteId: 70n });
    expect(await isSmtOrderedAlready('O-1')).toBe(false);
  });
});
