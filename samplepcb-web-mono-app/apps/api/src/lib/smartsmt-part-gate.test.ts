import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';

// SMT 의뢰의 이행 파트가 보는 "주문"(docs §13.6) — 자기 카트 줄이 없는 스펙 · 견적은 상위 SMT 주문의 카트 줄로 결제를 본다.
const { db, orderInfo, cartLinks } = vi.hoisted(() => ({ db: { spSmtPart: { findFirst: vi.fn(), findMany: vi.fn() } }, orderInfo: vi.fn(), cartLinks: vi.fn() }));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getOrderInfoByCtId: orderInfo, getCartOrderLinks: cartLinks }));

const { loadSmtPaidParts, loadSmtParent, loadSmtPartRefsOfOwner, orderGateCtId, smtParentCtId, smtPartOwnerMbId } = await import('./smartsmt-part-gate');

const part = (ctId: number | null, over: Record<string, unknown> = {}) => ({
  quoteRefId: 70n,
  order: { id: 7n, orderId: 'O-1', title: '의뢰 1', ctId, orderedQuoteId: 70n, latestQuoteId: 71n },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtPart.findFirst.mockResolvedValue(null);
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

  it('자기 카트 줄이 있으면 그것을 쓴다 — 파트를 찾지 않는다', async () => {
    expect(await orderGateCtId('pcb', 900, 1n)).toBe(900);
    expect(db.spSmtPart.findFirst).not.toHaveBeenCalled();
    db.spSmtPart.findFirst.mockResolvedValue(part(501));
    expect(await orderGateCtId('bom', null, 1n)).toBe(501);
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
      orderRowId: 7,
      orderId: 'O-1',
      title: '의뢰 1',
      quoteRowId: 70,
      odId: '2026120512345678',
      odStatus: '입금',
      ctStatus: '입금',
      isPaid: true,
    });
    expect(orderInfo).toHaveBeenCalledWith(501);

    orderInfo.mockResolvedValue({ odId: '2026120512345678', odStatus: '주문', rowCtStatus: '주문' });
    expect(await loadSmtParent('bom', 1800n)).toMatchObject({ odStatus: '주문', isPaid: false });
  });

  it('상위 의뢰에 주문이 없으면(카트에서 빠짐 · 주문 헤더 없음) 주문 칸이 비고 미결제다 — 견적은 주문한 견적 · 마지막 견적 순', async () => {
    db.spSmtPart.findFirst.mockResolvedValue(part(null, { quoteRefId: null }));
    expect(await loadSmtParent('pcb', 1n)).toMatchObject({ quoteRowId: 70, odId: null, odStatus: null, ctStatus: null, isPaid: false });
    expect(orderInfo).not.toHaveBeenCalled();
    db.spSmtPart.findFirst.mockResolvedValue({ quoteRefId: null, order: { id: 7n, orderId: 'O-1', title: null, ctId: 501, orderedQuoteId: null, latestQuoteId: 71n } });
    expect(await loadSmtParent('pcb', 1n)).toMatchObject({ quoteRowId: 71, title: null, isPaid: false });
  });
});

describe('결제된 SMT 주문의 파트 — 트랙의 발주 대기 큐(§13.12)', () => {
  const row = (refId: bigint, orderRowId: bigint, ctId: number | null) => ({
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
      { refId: 1800n, ctId: 501, odId: 'OD-1', ctStatus: '입금', tag: { orderRowId: 7, orderId: 'O-7', title: '의뢰', quoteRowId: 70, ownerMbId: 'kim', ownerName: '김고객' } },
    ]);
    expect((db.spSmtPart.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ kind: { in: ['parts'] }, order: { ctId: { not: null } } });
    expect(cartLinks).toHaveBeenCalledWith([501, 502, 503, 504, 505]);
  });
});
