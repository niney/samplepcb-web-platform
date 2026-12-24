import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';

// SmartSMT 의뢰의 주문 전환(docs §13) — 영카트(g5) 접근은 흉내로 바꾸고, 상태 판정(cartStateFromStatus 등)은 진짜를 쓴다.
const { db, g5 } = vi.hoisted(() => ({
  db: { spSmtOrder: { update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() } },
  g5: {
    getCartOrderLinks: vi.fn(),
    getOrderHeadersLite: vi.fn(),
    getSmtAnchorItem: vi.fn(),
    insertCartRow: vi.fn(),
    insertQuoteOption: vi.fn(),
    updateCartQuoteRow: vi.fn(),
    deleteCartRowIfUnordered: vi.fn(),
    deleteQuoteOption: vi.fn(),
    withCartRowLock: vi.fn(),
  },
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), ...g5 }));

const {
  changeUnorderedSmtOrder,
  isSmtOrderedQuote,
  loadSmtShopLinks,
  loadSmtShopOrders,
  orderSmtOrder,
  releaseSmtCart,
  smtCartOption,
  smtConfirmedPrice,
  smtCurrentQuoteOf,
  smtIoId,
  smtOrderBlockReason,
  smtReceiveLock,
} = await import('./smartsmt-shop-order');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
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
const order = (over: Record<string, unknown> = {}) => ({
  id: 7n,
  ctId: null as number | null,
  orderedQuoteId: null as bigint | null,
  latestQuote: quote() as ReturnType<typeof quote> | null,
  ...over,
});
const input = { title: 'MULTI_MAIN_REV0', mbId: 'hong123', cartId: CART, ip: '203.0.113.7' };
/** 카트 줄 흉내 — 줄 번호 → { od_id, ct_status }. */
const cartRows = (rows: Record<number, { odId: string; ctStatus: string }>): void => {
  g5.getCartOrderLinks.mockImplementation((ctIds: number[]) =>
    Promise.resolve(
      new Map(
        ctIds.flatMap((ctId) => {
          const row = rows[ctId];
          return row === undefined ? [] : [[ctId, { ...row, ordered: row.ctStatus !== '쇼핑' }] as const];
        }),
      ),
    ),
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  cartRows({});
  g5.getOrderHeadersLite.mockResolvedValue(new Map());
  g5.getSmtAnchorItem.mockResolvedValue(ANCHOR);
  g5.insertCartRow.mockResolvedValue(501);
  g5.insertQuoteOption.mockResolvedValue(undefined);
  g5.updateCartQuoteRow.mockResolvedValue(undefined);
  g5.deleteCartRowIfUnordered.mockResolvedValue(true);
  g5.deleteQuoteOption.mockResolvedValue(undefined);
  db.spSmtOrder.update.mockResolvedValue({});
  db.spSmtOrder.updateMany.mockResolvedValue({ count: 1 });
  db.spSmtOrder.findUnique.mockResolvedValue(null);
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
  it('확정한 의뢰를 새 카트 줄로 담는다 — 금액은 확정 합계, 줄 번호와 담은 견적을 적어 둔다', async () => {
    expect(await orderSmtOrder(order(), input, log)).toEqual({ ok: true, ctId: 501 });
    // 남은 옵션 행을 치우고 새로 만든 뒤 카트에 넣는다(코어의 가격 재검증을 통과하는 순서).
    expect(g5.deleteQuoteOption).toHaveBeenCalledWith('sp-smt-assy', 'smt-7');
    expect(g5.insertQuoteOption).toHaveBeenCalledWith('sp-smt-assy', 'smt-7', 314116);
    expect(g5.insertCartRow).toHaveBeenCalledWith({
      odId: CART,
      mbId: 'hong123',
      item: ANCHOR,
      itemName: 'SMT 조립 주문 · MULTI_MAIN_REV0',
      ioId: 'smt-7',
      price: 314116,
      option: '공정 PCB · 부품 · 메탈마스크 · SMT · 6세트 · VAT 포함',
      ip: '203.0.113.7',
    });
    expect(db.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { ctId: 501, orderedQuoteId: 70n, assemblyStatus: null } });
    // 담은 적이 없는 의뢰는 카트 상태를 묻지 않는다.
    expect(g5.getCartOrderLinks).not.toHaveBeenCalled();
  });

  it.each([
    ['확정 전', { latestQuote: quote({ review: null }) }, 'NOT_CONFIRMED'],
    ['임시 저장', { latestQuote: quote({ review: { status: 'draft', total: new Prisma.Decimal(100) } }) }, 'NOT_CONFIRMED'],
    ['견적이 없음', { latestQuote: null }, 'NOT_CONFIRMED'],
    ['원화가 아님', { latestQuote: quote({ currency: 'USD' }) }, 'NOT_KRW'],
  ])('%s — 담지 않는다', async (_label, over, error) => {
    expect(await orderSmtOrder(order(over), input, log)).toEqual({ ok: false, error });
    expect(g5.getSmtAnchorItem).not.toHaveBeenCalled();
    expect(g5.insertCartRow).not.toHaveBeenCalled();
    expect(db.spSmtOrder.update).not.toHaveBeenCalled();
  });

  it('결제용 고정 상품이 없으면 담지 않는다 (시드 누락)', async () => {
    g5.getSmtAnchorItem.mockResolvedValue(null);
    expect(await orderSmtOrder(order(), input, log)).toEqual({ ok: false, error: 'ANCHOR_ITEM_MISSING' });
    expect(g5.insertQuoteOption).not.toHaveBeenCalled();
  });

  it('이미 주문된 의뢰는 거절한다 — 카트를 건드리지 않는다', async () => {
    cartRows({ 501: { odId: OD, ctStatus: '주문' } });
    expect(await orderSmtOrder(order({ ctId: 501, orderedQuoteId: 70n }), input, log)).toEqual({ ok: false, error: 'ALREADY_ORDERED' });
    expect(g5.insertQuoteOption).not.toHaveBeenCalled();
    expect(g5.deleteQuoteOption).not.toHaveBeenCalled();
    expect(g5.insertCartRow).not.toHaveBeenCalled();
  });

  it('같은 장바구니에 담겨 있으면 그 줄의 금액 · 요약을 지금 확정으로 맞춘다', async () => {
    cartRows({ 501: { odId: CART, ctStatus: '쇼핑' } });
    const target = order({ ctId: 501, orderedQuoteId: 60n, latestQuote: quote({ id: 71n, review: { status: 'confirmed', total: new Prisma.Decimal(400000) } }) });
    expect(await orderSmtOrder(target, input, log)).toEqual({ ok: true, ctId: 501 });
    expect(g5.insertQuoteOption).toHaveBeenCalledWith('sp-smt-assy', 'smt-7', 400000);
    expect(g5.updateCartQuoteRow).toHaveBeenCalledWith(501, 'smt-7', 400000, '공정 PCB · 부품 · 메탈마스크 · SMT · 6세트 · VAT 포함');
    expect(g5.insertCartRow).not.toHaveBeenCalled();
    // 담은 견적은 지금의 마지막 견적으로 바뀐다.
    expect(db.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { orderedQuoteId: 71n } });
  });

  it('다른 장바구니에 담겨 있으면 그 줄을 빼고 지금 장바구니에 새로 담는다', async () => {
    cartRows({ 501: { odId: '2026120100000009', ctStatus: '쇼핑' } });
    g5.insertCartRow.mockResolvedValue(777);
    expect(await orderSmtOrder(order({ ctId: 501, orderedQuoteId: 70n }), input, log)).toEqual({ ok: true, ctId: 777 });
    expect(g5.deleteCartRowIfUnordered).toHaveBeenCalledWith(501, 'sp-smt-assy', 'smt-7');
    expect(g5.updateCartQuoteRow).not.toHaveBeenCalled();
    expect(db.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { ctId: 777, orderedQuoteId: 70n, assemblyStatus: null } });
  });

  it('옛 줄을 빼는 사이 주문이 됐으면 거절한다', async () => {
    cartRows({ 501: { odId: '2026120100000009', ctStatus: '쇼핑' } });
    g5.deleteCartRowIfUnordered.mockResolvedValue(false);
    expect(await orderSmtOrder(order({ ctId: 501, orderedQuoteId: 70n }), input, log)).toEqual({ ok: false, error: 'ALREADY_ORDERED' });
    expect(g5.insertCartRow).not.toHaveBeenCalled();
  });

  it.each([
    ['주문이 취소된 의뢰', { 501: { odId: OD, ctStatus: '취소' } }],
    ['주문이 지워진 의뢰', { 501: { odId: OD, ctStatus: '삭제' } }],
    ['장바구니에서 뺀 의뢰(줄 없음)', {}],
  ])('%s 는 옛 줄을 두고 새 줄로 다시 담는다', async (_label, rows) => {
    cartRows(rows);
    g5.insertCartRow.mockResolvedValue(777);
    expect(await orderSmtOrder(order({ ctId: 501, orderedQuoteId: 60n }), input, log)).toEqual({ ok: true, ctId: 777 });
    expect(g5.deleteCartRowIfUnordered).not.toHaveBeenCalled();
    expect(db.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { ctId: 777, orderedQuoteId: 70n, assemblyStatus: null } });
  });

  it('카트 담기가 실패하면 만든 옵션 행을 치우고 의뢰는 그대로 둔다', async () => {
    g5.insertCartRow.mockRejectedValue(new Error('insert failed'));
    expect(await orderSmtOrder(order(), input, log)).toEqual({ ok: false, error: 'CART_INSERT_FAILED' });
    expect(g5.deleteQuoteOption).toHaveBeenCalledTimes(2);
    expect(db.spSmtOrder.update).not.toHaveBeenCalled();
  });

  it('의뢰 이름이 길어도 상품명 칸(255자)을 넘기지 않는다', async () => {
    await orderSmtOrder(order(), { ...input, title: '가'.repeat(300) }, log);
    const name = (g5.insertCartRow.mock.calls[0]?.[0] as { itemName: string }).itemName;
    expect(name.length).toBe(255);
    expect(name.startsWith('SMT 조립 주문 · 가')).toBe(true);
  });
});

describe('SMT 주문 — 담아 둔 카트 줄 빼기', () => {
  it("아직 주문 전('쇼핑')인 줄만 뺀다(옵션 행도 함께 지워진다) — 의뢰의 줄 번호를 비운다", async () => {
    expect(await releaseSmtCart({ id: 7n, ctId: 501 })).toBe(true);
    expect(g5.deleteCartRowIfUnordered).toHaveBeenCalledWith(501, 'sp-smt-assy', 'smt-7');
    // 그사이 다른 줄로 바뀌었으면 지우지 않게 줄 번호까지 조건에 건다.
    expect(db.spSmtOrder.updateMany).toHaveBeenCalledWith({ where: { id: 7n, ctId: 501 }, data: { ctId: null, orderedQuoteId: null } });
  });

  it('그사이 주문이 됐으면(0행) 아무것도 바꾸지 않는다', async () => {
    g5.deleteCartRowIfUnordered.mockResolvedValue(false);
    expect(await releaseSmtCart({ id: 7n, ctId: 501 })).toBe(false);
    expect(g5.deleteQuoteOption).not.toHaveBeenCalled();
    expect(db.spSmtOrder.updateMany).not.toHaveBeenCalled();
  });

  it('담은 적이 없으면 영카트를 부르지 않는다', async () => {
    expect(await releaseSmtCart({ id: 7n, ctId: null })).toBe(false);
    expect(g5.deleteCartRowIfUnordered).not.toHaveBeenCalled();
  });
});

describe('주문되지 않은 의뢰의 확정 바꾸기 — 카트 줄을 잠근 채(§29.9)', () => {
  const steps: string[] = [];
  const deadlock = () => Object.assign(new Error('Deadlock found'), { errno: 1213 });
  const locked = (state: string, remove = vi.fn().mockResolvedValue(true)) => {
    steps.length = 0;
    g5.withCartRowLock.mockImplementation(async (_ctId: unknown, work: (cart: unknown) => Promise<unknown>) => {
      steps.push('잠금');
      const result = await work({ state, remove: (...args: unknown[]): unknown => { steps.push('줄 빼기'); return (remove as (...values: unknown[]) => unknown)(...args); }, restore: () => { steps.push('줄 되돌리기'); return Promise.resolve(); } });
      steps.push('놓음');
      return result;
    });
    db.spSmtOrder.updateMany.mockImplementation(() => { steps.push('번호 비우기'); return Promise.resolve({ count: 1 }); });
    return remove;
  };
  const change = () => { steps.push('바꾸기'); return Promise.resolve(1); };

  it('담아 둔 의뢰 — 그 줄을 빼고 바꾸는 것까지 잠근 채 한다. 의뢰의 줄 번호는 놓은 뒤에 비운다', async () => {
    const remove = locked('cart');
    expect(await changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, change)).toEqual({ ordered: false, value: 1 });
    expect(steps).toEqual(['잠금', '줄 빼기', '바꾸기', '놓음', '번호 비우기']);
    expect(g5.withCartRowLock).toHaveBeenCalledWith(501, expect.any(Function));
    expect(remove).toHaveBeenCalledWith('sp-smt-assy', 'smt-7');
    expect(db.spSmtOrder.updateMany).toHaveBeenCalledWith({ where: { id: 7n, ctId: 501 }, data: { ctId: null, orderedQuoteId: null } });
  });

  it('잠그고 보니 주문됐으면 바꾸지 않는다 · 담겨 있지 않거나 바뀐 것이 없으면 카트를 건드리지 않는다', async () => {
    locked('ordered');
    expect(await changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, change)).toEqual({ ordered: true });
    expect(steps).toEqual(['잠금', '놓음']);
    for (const state of ['none', 'canceled']) {
      locked(state);
      expect(await changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, change)).toEqual({ ordered: false, value: 1 });
      expect(steps).toEqual(['잠금', '바꾸기', '놓음']);
    }
    locked('cart');
    await changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, change, () => false);
    expect(steps).toEqual(['잠금', '줄 빼기', '바꾸기', '줄 되돌리기', '놓음']);
  });

  it('교착으로 밀려나면 아직 바꾼 것이 없어 처음부터 다시 한다 — 세 번까지. 카트를 빼지 못하면 바꾸지 않는다', async () => {
    locked('cart', vi.fn().mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(deadlock()).mockResolvedValue(true));
    expect(await changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, change)).toEqual({ ordered: false, value: 1 });
    expect(steps).toEqual(['잠금', '줄 빼기', '잠금', '줄 빼기', '잠금', '줄 빼기', '바꾸기', '놓음', '번호 비우기']);
    locked('cart', vi.fn().mockImplementation(() => Promise.reject(deadlock())));
    await expect(changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, change)).rejects.toThrow('Deadlock');
    expect(steps).toEqual(['잠금', '줄 빼기', '잠금', '줄 빼기', '잠금', '줄 빼기']);
    locked('cart', vi.fn().mockRejectedValue(new Error('g5 down')));
    await expect(changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, change)).rejects.toThrow('g5 down');
    expect(steps).toEqual(['잠금', '줄 빼기']);
    // 바꾸는 중에 난 교착은 다시 하지 않는다 — 어디까지 됐는지 모른다.
    locked('cart');
    await expect(changeUnorderedSmtOrder({ id: 7n, ctId: 501 }, log, () => Promise.reject(deadlock()))).rejects.toThrow('Deadlock');
    expect(steps).toEqual(['잠금', '줄 빼기']);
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
    expect(await smtReceiveLock('NEW-ORDER')).toEqual({ state: 'none', order: null });
    const ref = { id: 7n, ctId: null, orderedQuoteId: null };
    db.spSmtOrder.findUnique.mockResolvedValue(ref);
    expect(await smtReceiveLock('O-1')).toEqual({ state: 'none', order: ref });
    expect(db.spSmtOrder.findUnique).toHaveBeenLastCalledWith({ where: { orderId: 'O-1' }, select: { id: true, ctId: true, orderedQuoteId: true } });
    expect(g5.getCartOrderLinks).not.toHaveBeenCalled();
  });

  it.each([
    ['주문', 'ordered'],
    ['입금', 'ordered'],
    ['쇼핑', 'cart'],
    ['취소', 'canceled'],
  ])('카트 줄이 %s → %s', async (ctStatus, state) => {
    const ref = { id: 7n, ctId: 501, orderedQuoteId: 70n };
    db.spSmtOrder.findUnique.mockResolvedValue(ref);
    cartRows({ 501: { odId: OD, ctStatus } });
    expect(await smtReceiveLock('O-1')).toEqual({ state, order: ref });
  });

  it('카트 줄이 사라졌으면 담지 않은 것으로 본다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue({ id: 7n, ctId: 501, orderedQuoteId: 70n });
    expect((await smtReceiveLock('O-1')).state).toBe('none');
  });
});
