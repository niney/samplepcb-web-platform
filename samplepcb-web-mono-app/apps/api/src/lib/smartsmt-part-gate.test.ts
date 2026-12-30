import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';

// SMT 의뢰의 이행 파트가 보는 "주문"(docs §13.6) — 자기 카트 줄이 없는 스펙 · 견적은 상위 SMT 주문의 카트 줄로 결제를 본다.
const { db, orderInfo, cartLinks, oldParts, partsDiff } = vi.hoisted(() => ({ oldParts: vi.fn(), partsDiff: vi.fn(), db: { spSmtPart: { findFirst: vi.fn(), findMany: vi.fn() }, spSmtQuote: { findUnique: vi.fn() } }, orderInfo: vi.fn(), cartLinks: vi.fn() }));
vi.mock('./prisma', () => ({ prisma: db }));
// 옛 수량의 부품인가(docs §31.3)는 lib/smartsmt-old-parts.test.ts 가 본다 — 여기서는 어느 Case 를 물었는지만.
vi.mock('./smartsmt-old-parts', () => ({ loadSmtOldParts: oldParts }));
// 새 견적과 다른 줄(docs §34)은 lib/smartsmt-part-changes.test.ts 가 본다 — 여기서는 어느 두 견적을 견주었는지만.
vi.mock('./smartsmt-part-changes', () => ({ loadSmtPartsDiff: partsDiff }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getOrderInfoByCtId: orderInfo, getCartOrderLinks: cartLinks }));

const { loadSmtPaidParts, loadSmtPaidRefIds, loadSmtParent, loadSmtPartRefsOfOwner, loadSmtSetMismatch, loadSmtTags, matchesBundleOrigin, matchesOrigin, orderGateCtId, smtParentCtId, smtPartOwnerMbId, smtPartRefOf } =
  await import('./smartsmt-part-gate');

const part = (ctId: number | null, over: Record<string, unknown> = {}) => ({
  kind: 'parts',
  quoteRefId: 70n,
  order: { id: 7n, orderId: 'O-1', title: '의뢰 1', ctId, orderedQuoteId: 70n, latestQuoteId: 71n },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtPart.findFirst.mockResolvedValue(null);
  db.spSmtQuote.findUnique.mockResolvedValue(null);
  oldParts.mockResolvedValue(null);
  partsDiff.mockResolvedValue(null);
  orderInfo.mockResolvedValue(null);
});

describe('이행 파트의 주문 게이트', () => {
  it('PCB 스펙은 PCB · 메탈마스크 파트에서, BOM 견적은 부품 파트에서 찾는다', async () => {
    db.spSmtPart.findFirst.mockResolvedValue(part(501));
    expect(await smtParentCtId('pcb', 21800n)).toBe(501);
    expect((db.spSmtPart.findFirst.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ kind: { in: ['pcb', 'stencil'] }, refId: 21800n });
    expect(await smtParentCtId('bom', 1800n)).toBe(501);
    expect((db.spSmtPart.findFirst.mock.calls[1]?.[0] as { where: unknown }).where).toEqual({ kind: { in: ['parts'] }, refId: 1800n });
  });

  it('파트가 아니거나 상위 의뢰가 카트에 담긴 적이 없으면 주문이 없는 것이다', async () => {
    expect(await smtParentCtId('pcb', 1n)).toBeNull();
    db.spSmtPart.findFirst.mockResolvedValue(part(null));
    expect(await smtParentCtId('pcb', 1n)).toBeNull();
  });

  it('맡은 파트의 종류를 함께 준다 — PCB 트랙은 이것으로 메탈마스크를 가른다(§19)', async () => {
    expect(await smtPartRefOf('pcb', 1n)).toBeNull();
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { kind: 'stencil' }));
    expect(await smtPartRefOf('pcb', 1n)).toEqual({ kind: 'stencil', ctId: null });
    db.spSmtPart.findFirst.mockResolvedValue(part(501, { kind: 'pcb' }));
    expect(await smtPartRefOf('pcb', 1n)).toEqual({ kind: 'pcb', ctId: 501 });
  });

  it('자기 카트 줄이 있으면 그것을 쓴다 — 파트를 찾지 않는다', async () => {
    expect(await orderGateCtId('pcb', 900, 1n)).toBe(900);
    expect(db.spSmtPart.findFirst).not.toHaveBeenCalled();
    db.spSmtPart.findFirst.mockResolvedValue(part(501));
    expect(await orderGateCtId('bom', null, 1n)).toBe(501);
  });
});

describe('부품 진행 건의 세트 수 (§29)', () => {
  const bom = { id: 1800n, setQty: 6, spareQty: 0 };
  const linked = (ctId: number | null, quantity: number | null) => ({ order: { ctId, latestQuote: { id: 71n, quantity } } });
  const cartLine = (ctStatus: string) => new Map([[501, { odId: '2026122400000001', ctStatus, ordered: ctStatus !== '쇼핑' }]]);
  it('지금 견적의 세트 수와 견준다 — 파트가 아니거나 주문된 의뢰는 묻지 않는다', async () => {
    expect(await loadSmtSetMismatch(bom)).toBeNull();
    db.spSmtPart.findFirst.mockResolvedValue(linked(null, 101));
    expect(await loadSmtSetMismatch(bom)).toEqual({ caseSets: 6, quoteSets: 101 });
    expect((db.spSmtPart.findFirst.mock.calls.at(-1)?.[0] as { where: unknown }).where).toEqual({ kind: { in: ['parts'] }, refId: 1800n });
    expect(await loadSmtSetMismatch({ ...bom, setQty: 100, spareQty: 1 })).toBeNull();
    db.spSmtPart.findFirst.mockResolvedValue(linked(501, 101));
    cartLinks.mockResolvedValue(cartLine('입금'));
    expect(await loadSmtSetMismatch(bom)).toBeNull();
    // 장바구니에 담기만 했거나, 취소했거나, 장바구니에서 뺐으면 주문된 것이 아니다 — 묻는다(§29.4).
    for (const links of [cartLine('쇼핑'), cartLine('취소'), new Map()]) {
      cartLinks.mockResolvedValue(links);
      expect(await loadSmtSetMismatch(bom)).toEqual({ caseSets: 6, quoteSets: 101 });
    }
    // 세트 수 칸이 빈 견적은 견적서에서 읽는다 — 읽을 수 없으면 묻지 않는다(§29.5).
    db.spSmtPart.findFirst.mockResolvedValue(linked(null, null));
    db.spSmtQuote.findUnique.mockResolvedValue({ envelope: JSON.stringify({ header: { quantities: { total_set_qty: 101 } }, quote: {} }) });
    expect(await loadSmtSetMismatch(bom)).toEqual({ caseSets: 6, quoteSets: 101 });
    for (const row of [{ envelope: '{}' }, { envelope: '깨진 글' }, null]) {
      db.spSmtQuote.findUnique.mockResolvedValue(row);
      expect(await loadSmtSetMismatch(bom)).toBeNull();
    }
  });
});

describe('파트의 고객 = 의뢰의 주인 (§13.9)', () => {
  it('파트면 의뢰의 주인을 준다 — 파트가 아니거나 주인을 모르면 null', async () => {
    expect(await smtPartOwnerMbId('pcb', 21n)).toBeNull();
    db.spSmtPart.findFirst.mockResolvedValue({ order: { ownerMbId: 'kim' } });
    expect(await smtPartOwnerMbId('pcb', 21n)).toBe('kim');
    expect((db.spSmtPart.findFirst.mock.calls[1]?.[0] as { where: unknown }).where).toEqual({ kind: { in: ['pcb', 'stencil'] }, refId: 21n });
    db.spSmtPart.findFirst.mockResolvedValue({ order: { ownerMbId: '' } });
    expect(await smtPartOwnerMbId('pcb', 21n)).toBeNull();
    db.spSmtPart.findFirst.mockResolvedValue({ order: { ownerMbId: null } });
    expect(await smtPartOwnerMbId('bom', 88n)).toBeNull();
  });

  it('그 회원의 의뢰에 이어진 파트 — 카트 줄을 주면 그 주문의 것만', async () => {
    db.spSmtPart.findMany.mockResolvedValue([
      { refId: 21n, order: { ctId: 501 } },
      { refId: 22n, order: { ctId: null } },
    ]);
    expect(await loadSmtPartRefsOfOwner('pcb', 'kim')).toEqual(
      new Map<string, number | null>([
        ['21', 501],
        ['22', null],
      ]),
    );
    expect((db.spSmtPart.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ kind: { in: ['pcb', 'stencil'] }, order: { ownerMbId: 'kim' } });
    await loadSmtPartRefsOfOwner('pcb', 'kim', [501]);
    expect((db.spSmtPart.findMany.mock.calls[1]?.[0] as { where: unknown }).where).toEqual({
      kind: { in: ['pcb', 'stencil'] },
      order: { ownerMbId: 'kim', ctId: { in: [501] } },
    });
    // 물을 것이 없으면 DB 에 가지 않는다.
    expect(await loadSmtPartRefsOfOwner('pcb', 'kim', [])).toEqual(new Map());
    expect(await loadSmtPartRefsOfOwner('pcb', '')).toEqual(new Map());
    expect(db.spSmtPart.findMany).toHaveBeenCalledTimes(2);
  });
});

describe('관리자 Case 상세의 상위 SMT 의뢰', () => {
  it('파트가 아니면 null', async () => {
    expect(await loadSmtParent('bom', 1n)).toBeNull();
    expect(orderInfo).not.toHaveBeenCalled();
  });

  it('상위 의뢰와 그 주문의 결제 상태를 준다 — 입금 여부는 카트 줄로 본다', async () => {
    db.spSmtPart.findFirst.mockResolvedValue(part(501));
    orderInfo.mockResolvedValue({ odId: '2026120512345678', odStatus: '입금', rowCtStatus: '입금' });
    expect(await loadSmtParent('bom', 1800n)).toEqual({
      kind: 'parts',
      orderRowId: 7,
      orderId: 'O-1',
      title: '의뢰 1',
      quoteRowId: 70,
      odId: '2026120512345678',
      odStatus: '입금',
      ctStatus: '입금',
      isPaid: true,
      pcbLeadTime: null,
      oldParts: null,
      newQuote: null,
    });
    expect(orderInfo).toHaveBeenCalledWith(501);

    orderInfo.mockResolvedValue({ odId: '2026120512345678', odStatus: '주문', rowCtStatus: '주문' });
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ odStatus: '주문', isPaid: false });
  });

  it('상위 의뢰에 주문이 없으면(카트에서 빠짐 · 주문 헤더 없음) 주문 칸이 비고 미결제다 — 견적은 마지막 견적', async () => {
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { quoteRefId: null }));
    expect(await loadSmtParent('pcb', 1n)).toMatchObject({ quoteRowId: 71, odId: null, odStatus: null, ctStatus: null, isPaid: false });
    expect(orderInfo).not.toHaveBeenCalled();
    // 취소한 주문의 견적 번호는 남아 있다 — 그 뒤에 온 견적이 지금 견적이다.
    db.spSmtPart.findFirst.mockResolvedValue(part(501));
    orderInfo.mockResolvedValue({ odId: '2026120512345678', odStatus: '취소', rowCtStatus: '취소' });
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ quoteRowId: 71, odStatus: '취소' });
    orderInfo.mockResolvedValue(null);
    db.spSmtPart.findFirst.mockResolvedValue({ kind: 'stencil', quoteRefId: null, order: { id: 7n, orderId: 'O-1', title: null, ctId: 501, orderedQuoteId: null, latestQuoteId: 71n } });
    expect(await loadSmtParent('pcb', 1n)).toMatchObject({ kind: 'stencil', quoteRowId: 71, title: null, isPaid: false });
  });
});

describe('Case 상세에 알릴 것 — 지금 견적에서 읽는다(§31)', () => {
  const told = { header: { pcb_lead_time: { days: 3, urgent: true } } };
  const quoteOf = (): unknown => (db.spSmtQuote.findUnique.mock.calls[0]?.[0] as { where: { id: unknown } } | undefined)?.where.id;

  it('PCB 파트는 고객이 고른 제작기간 — 파트를 만든 견적이 아니라 지금 견적의 것', async () => {
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { kind: 'pcb', quoteRefId: 69n }));
    db.spSmtQuote.findUnique.mockResolvedValue({ envelope: JSON.stringify(told) });
    expect(await loadSmtParent('pcb', 1n)).toMatchObject({ pcbLeadTime: { days: 3, urgent: true }, oldParts: null });
    expect(quoteOf()).toBe(71n);
    expect(oldParts).not.toHaveBeenCalled();
  });

  it('부품 파트는 고른 부품이 옛 수량 때의 것인가 — 앞 견적의 파트면 묻지 않는다', async () => {
    const old = { quoteSets: 101, partSets: 251, changedLines: 7, staffLines: 0 };
    oldParts.mockResolvedValue(old);
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { quoteRefId: 71n }));
    db.spSmtQuote.findUnique.mockResolvedValue({ envelope: JSON.stringify(told) });
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ pcbLeadTime: null, oldParts: old, newQuote: null });
    expect(oldParts).toHaveBeenCalledExactlyOnceWith(told, 1800n);
    expect(partsDiff).not.toHaveBeenCalled();
    oldParts.mockClear();
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { quoteRefId: 69n }));
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ pcbLeadTime: null, oldParts: null });
    expect(oldParts).not.toHaveBeenCalled();
  });

  it('앞 견적의 부품 파트는 지금 견적과 다른가 — 부품만 바뀐 줄 수, 줄 자체가 달라졌으면 null(§34)', async () => {
    const [before, now] = [{ header: { was: 1 } }, { header: { now: 1 } }];
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { quoteRefId: 69n }));
    db.spSmtQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) => Promise.resolve({ envelope: JSON.stringify(where.id === 71n ? now : before) }));
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ newQuote: null });
    expect(partsDiff).toHaveBeenCalledExactlyOnceWith(1800n, before, now);
    partsDiff.mockResolvedValue({ changed: [{}, {}] });
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ newQuote: { changedLines: 2 } });
    partsDiff.mockResolvedValue({ changed: null });
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ newQuote: { changedLines: null } });
    // 만든 견적이 지워졌으면 견줄 수 없다.
    partsDiff.mockClear();
    db.spSmtQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) => Promise.resolve(where.id === 71n ? { envelope: '{}' } : null));
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ newQuote: null });
    expect(partsDiff).not.toHaveBeenCalled();
  });

  it('메탈마스크 · 읽을 수 없는 견적서 · 지워진 견적은 알릴 것이 없다 — Case 는 그대로 열린다', async () => {
    const none = { pcbLeadTime: null, oldParts: null, newQuote: null };
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { kind: 'stencil' }));
    expect(await loadSmtParent('pcb', 1n)).toMatchObject(none);
    expect(db.spSmtQuote.findUnique).not.toHaveBeenCalled();
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { kind: 'pcb' }));
    expect(await loadSmtParent('pcb', 1n)).toMatchObject({ ...none, quoteRowId: 71 });
    db.spSmtQuote.findUnique.mockResolvedValue({ envelope: '{깨진 글' });
    expect(await loadSmtParent('pcb', 1n)).toMatchObject({ ...none, quoteRowId: 71 });
  });
});

describe('결제된 SMT 주문의 파트 — 트랙의 발주 대기 큐(§13.12)', () => {
  const row = (refId: bigint, orderRowId: bigint, ctId: number | null) => ({
    kind: 'parts',
    refId,
    order: { id: orderRowId, orderId: `O-${String(orderRowId)}`, title: '의뢰', ctId, orderedQuoteId: 70n, latestQuoteId: 71n, ownerMbId: 'kim', ownerName: '김고객' },
  });

  it('상위 주문의 카트 줄이 입금 단계인 파트만 준다 — 장바구니 · 미입금 · 취소 줄과 카트에 없는 줄은 뺀다', async () => {
    db.spSmtPart.findMany.mockResolvedValue([row(1800n, 7n, 501), row(1801n, 8n, 502), row(1802n, 9n, 503), row(1803n, 10n, 504), row(1804n, 11n, 505)]);
    cartLinks.mockResolvedValue(
      new Map([
        [501, { odId: 'OD-1', ctStatus: '입금', ordered: true }],
        [502, { odId: 'OD-2', ctStatus: '주문', ordered: true }],
        [503, { odId: '', ctStatus: '쇼핑', ordered: false }],
        [504, { odId: 'OD-4', ctStatus: '취소', ordered: true }],
        // 505 — 카트 줄이 지워졌다.
      ]),
    );
    expect(await loadSmtPaidParts('bom')).toEqual([
      { refId: 1800n, ctId: 501, odId: 'OD-1', ctStatus: '입금', tag: { kind: 'parts', orderRowId: 7, orderId: 'O-7', title: '의뢰', quoteRowId: 70, ownerMbId: 'kim', ownerName: '김고객' } },
    ]);
    expect((db.spSmtPart.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ kind: { in: ['parts'] }, order: { ctId: { not: null } } });
    expect(cartLinks).toHaveBeenCalledWith([501, 502, 503, 504, 505]);
  });
});

describe('결제된 SMT 의뢰의 파트 — 삭제 판정(§20)', () => {
  it('상위 주문의 카트 줄이 입금 단계인 것만 — 장바구니 · 미입금 · 취소는 뺀다', async () => {
    const parts = [501, 502, 503, 504, null].map((ctId, index) => ({ refId: BigInt(21 + index), order: { ctId } }));
    db.spSmtPart.findMany.mockResolvedValue(parts);
    cartLinks.mockResolvedValue(
      new Map([
        [501, { ctId: 501, odId: 'OD-1', ctStatus: '입금', ordered: true }],
        [502, { ctId: 502, odId: 'OD-2', ctStatus: '주문', ordered: true }],
        [503, { ctId: 503, odId: 'B-3', ctStatus: '쇼핑', ordered: false }],
        [504, { ctId: 504, odId: 'OD-4', ctStatus: '취소', ordered: true }],
      ]),
    );
    expect([...(await loadSmtPaidRefIds('pcb', [21n, 22n, 23n, 24n, 25n, 99n]))]).toEqual(['21']);
  });

  it('파트가 하나도 없으면 주문을 묻지 않는다', async () => {
    db.spSmtPart.findMany.mockResolvedValue([]);
    expect((await loadSmtPaidRefIds('pcb', [1n])).size).toBe(0);
    expect(cartLinks).not.toHaveBeenCalled();
  });
});

describe('출처 거르기 — PCB 메뉴와 메탈마스크 메뉴(§19)', () => {
  const pcb = { kind: 'pcb' } as const;
  const stencil = { kind: 'stencil' } as const;

  it('SMT 의뢰의 메탈마스크는 stencil 에만 나온다 — 나머지 셋은 그것을 뺀 안에서 가른다', () => {
    const table = (['all', 'direct', 'smt', 'stencil'] as const).map((origin) => [origin, matchesOrigin(origin, null), matchesOrigin(origin, pcb), matchesOrigin(origin, stencil)]);
    expect(table).toEqual([
      ['all', true, true, false],
      ['direct', true, false, false],
      ['smt', false, true, false],
      ['stencil', false, false, true],
    ]);
    // 부품 파트(BOM 트랙)도 앞의 셋으로 가른다.
    expect(matchesOrigin('smt', { kind: 'parts' })).toBe(true);
    expect(matchesOrigin('direct', { kind: 'parts' })).toBe(false);
  });

  it('한 상자에 섞이면 구성원마다 본다 — 메탈마스크와 PCB 를 같이 담은 상자는 양쪽에 나온다', () => {
    const box = (...members: ({ kind: 'pcb' | 'stencil' } | null)[]) => members.map((smt) => ({ smt }));
    const of = (members: { smt: { kind: 'pcb' | 'stencil' } | null }[]) =>
      (['all', 'direct', 'smt', 'stencil'] as const).filter((origin) => matchesBundleOrigin(origin, members));
    expect(of(box(stencil))).toEqual(['stencil']);
    expect(of(box(pcb, stencil))).toEqual(['all', 'smt', 'stencil']);
    expect(of(box(null, stencil))).toEqual(['all', 'direct', 'stencil']);
    expect(of(box(null, pcb))).toEqual(['all', 'smt']);
    expect(of(box(null))).toEqual(['all', 'direct']);
    // 다 뺀 상자는 PCB 메뉴에 남는다.
    expect(of(box())).toEqual(['all', 'direct']);
  });

  it('표지에 맡은 파트가 실린다', async () => {
    const order = { id: 7n, orderId: 'O-7', title: '의뢰', orderedQuoteId: null, latestQuoteId: 71n, ownerMbId: 'kim', ownerName: '김고객' };
    db.spSmtPart.findMany.mockResolvedValue([{ kind: 'pcb', refId: 21n, order }, { kind: 'stencil', refId: 22n, order }]);
    const tags = await loadSmtTags('pcb', [21n, 22n]);
    expect([tags.get('21')?.kind, tags.get('22')?.kind]).toEqual(['pcb', 'stencil']);
  });
});
