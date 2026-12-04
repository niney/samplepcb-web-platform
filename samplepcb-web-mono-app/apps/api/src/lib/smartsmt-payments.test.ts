import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';

// SMT 주문 · 결제 큐(docs §13) — 의뢰와 카트 줄 · 주문 헤더를 이어 붙이는 파생. 영카트 접근은 흉내로 바꾼다.
const { db, g5, progressOf } = vi.hoisted(() => ({
  db: { spSmtOrder: { findMany: vi.fn() } },
  g5: { getCartOrderAttemptsByIoIds: vi.fn(), getOrderHeadersLite: vi.fn() },
  progressOf: vi.fn(),
}));
// 이행 진행(docs §13.7)의 판정은 lib/smartsmt-assembly.test.ts 가 본다 — 여기서는 어느 줄에 붙이는지만.
vi.mock('./smartsmt-assembly', () => ({ loadSmtProgressByOrderIds: progressOf }));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), ...g5 }));

const { SMT_PAYMENT_TAB_FILTERS, countSmtPayments, loadSmtPaymentItems } = await import('./smartsmt-payments');

const smtOrder = (over: Record<string, unknown> = {}) => ({
  id: 7n,
  orderId: 'O-1',
  title: '의뢰 1',
  ctId: 501,
  orderedQuoteId: 70n,
  latestQuoteId: 71n,
  latestQuote: { files: null },
  ...over,
});
const attempt = (ioId: string, ctId: number, odId: string, ctStatus: string) => ({ ioId, ctId, odId, ctStatus, ordered: ctStatus !== '쇼핑' });
const header = (odId: string, over: Record<string, unknown> = {}) => [
  odId,
  { odId, mbId: 'hong123', customerName: '홍길동', odStatus: '주문', settleCase: '무통장', orderPrice: 314116, receiptPrice: 0, misu: 314116, orderedAt: '2026-12-05 10:00:00', ...over },
] as const;
const attempts = (rows: ReturnType<typeof attempt>[]): void => {
  const map = new Map<string, ReturnType<typeof attempt>[]>();
  for (const row of rows) map.set(row.ioId, [...(map.get(row.ioId) ?? []), row]);
  g5.getCartOrderAttemptsByIoIds.mockResolvedValue(map);
};

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.findMany.mockResolvedValue([]);
  attempts([]);
  g5.getOrderHeadersLite.mockResolvedValue(new Map());
  progressOf.mockResolvedValue(new Map());
});

describe('SMT 주문 · 결제 큐', () => {
  it('카트에 담은 적이 있는 의뢰만 본다 — 없으면 영카트를 부르지 않는다', async () => {
    expect(await loadSmtPaymentItems()).toEqual([]);
    expect((db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ ctId: { not: null } });
    expect(g5.getCartOrderAttemptsByIoIds).not.toHaveBeenCalled();
  });

  it('영카트 주문 한 건이 한 줄 — 같이 주문한 의뢰는 한 주문 아래에 모인다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([smtOrder(), smtOrder({ id: 8n, orderId: 'O-2', title: null, ctId: 502, orderedQuoteId: null, latestQuoteId: 80n })]);
    attempts([attempt('smt-7', 501, 'OD-A', '주문'), attempt('smt-8', 502, 'OD-A', '주문')]);
    g5.getOrderHeadersLite.mockResolvedValue(new Map([header('OD-A')]));
    const items = await loadSmtPaymentItems();
    expect(g5.getCartOrderAttemptsByIoIds).toHaveBeenCalledWith(['smt-7', 'smt-8']);
    expect(items).toEqual([
      {
        odId: 'OD-A',
        orderedAt: '2026-12-05 10:00:00',
        mbId: 'hong123',
        customerName: '홍길동',
        odStatus: '주문',
        isPaid: false,
        settleCase: '무통장',
        orderPrice: 314116,
        receiptPrice: 0,
        misu: 314116,
        lines: [
          { orderRowId: 7, orderId: 'O-1', title: '의뢰 1', quoteRowId: 70, ctId: 501, ctStatus: '주문', isCurrentAttempt: true, isCanceled: false, progress: null },
          // 이름이 없으면 주문 번호, 담은 견적 번호가 없으면 마지막 견적으로 간다.
          { orderRowId: 8, orderId: 'O-2', title: 'O-2', quoteRowId: 80, ctId: 502, ctStatus: '주문', isCurrentAttempt: true, isCanceled: false, progress: null },
        ],
      },
    ]);
  });

  it('장바구니에만 있는 줄은 주문이 아니다 — 싣지 않는다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([smtOrder()]);
    attempts([attempt('smt-7', 501, '2026120500000001', '쇼핑')]);
    expect(await loadSmtPaymentItems()).toEqual([]);
    expect(g5.getOrderHeadersLite).toHaveBeenCalledWith([]);
  });

  it('취소 뒤 다시 주문하면 옛 주문과 새 주문이 따로 보인다 — 옛 줄은 지금 줄이 아니다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([smtOrder({ ctId: 601 })]);
    attempts([attempt('smt-7', 501, 'OD-OLD', '취소'), attempt('smt-7', 601, 'OD-NEW', '입금')]);
    g5.getOrderHeadersLite.mockResolvedValue(
      new Map([header('OD-OLD', { odStatus: '취소', orderedAt: '2026-12-04 09:00:00' }), header('OD-NEW', { odStatus: '입금', orderedAt: '2026-12-05 09:00:00' })]),
    );
    const items = await loadSmtPaymentItems();
    // 최근 주문부터.
    expect(items.map((item) => [item.odId, item.isPaid])).toEqual([['OD-NEW', true], ['OD-OLD', false]]);
    expect(items[0]?.lines[0]).toMatchObject({ ctId: 601, isCurrentAttempt: true, isCanceled: false });
    expect(items[1]?.lines[0]).toMatchObject({ ctId: 501, isCurrentAttempt: false, isCanceled: true });
    expect(countSmtPayments(items)).toEqual({ all: 2, awaitingPayment: 0, paid: 1, completed: 0 });
  });

  it('이행 진행은 결제된 · 배송 전인 지금 줄에만 붙인다 — 미입금 · 취소 · 배송 뒤 · 옛 줄은 주문 상태가 말한다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([
      smtOrder({ id: 7n, ctId: 601 }),
      smtOrder({ id: 8n, orderId: 'O-2', ctId: 602 }),
      smtOrder({ id: 9n, orderId: 'O-3', ctId: 603 }),
    ]);
    attempts([
      attempt('smt-7', 501, 'OD-OLD', '취소'),
      attempt('smt-7', 601, 'OD-PAID', '입금'),
      attempt('smt-8', 602, 'OD-WAIT', '주문'),
      attempt('smt-9', 603, 'OD-SHIPPED', '배송'),
    ]);
    g5.getOrderHeadersLite.mockResolvedValue(
      new Map([
        header('OD-OLD', { odStatus: '취소' }),
        header('OD-PAID', { odStatus: '입금' }),
        header('OD-WAIT', { odStatus: '주문' }),
        header('OD-SHIPPED', { odStatus: '배송' }),
      ]),
    );
    progressOf.mockResolvedValue(new Map([[7n, { shortLabel: '자재 준비' }], [9n, { shortLabel: '조립 완료' }]]));
    const items = await loadSmtPaymentItems();
    // 결제된 지금 줄 하나만 물어본다.
    expect(progressOf).toHaveBeenCalledWith([7n]);
    const progress = Object.fromEntries(items.map((item) => [item.odId, item.lines.map((line) => line.progress)]));
    expect(progress).toEqual({ 'OD-OLD': [null], 'OD-PAID': ['자재 준비'], 'OD-WAIT': [null], 'OD-SHIPPED': [null] });
  });

  it('이행 진행을 읽지 못해도 목록은 나온다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([smtOrder()]);
    attempts([attempt('smt-7', 501, 'OD-PAID', '입금')]);
    g5.getOrderHeadersLite.mockResolvedValue(new Map([header('OD-PAID', { odStatus: '입금' })]));
    progressOf.mockRejectedValue(new Error('db down'));
    expect((await loadSmtPaymentItems())[0]?.lines[0]?.progress).toBeNull();
  });

  it('주문 헤더가 지워진 줄은 주문 축에서 뺀다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([smtOrder()]);
    attempts([attempt('smt-7', 501, 'OD-GONE', '삭제')]);
    expect(await loadSmtPaymentItems()).toEqual([]);
  });

  it('탭 판정 — 입금 대기 · 결제 완료 · 완료', () => {
    const line = (ctStatus: string, over: Record<string, unknown> = {}) => ({
      orderRowId: 7, orderId: 'O-1', title: 't', quoteRowId: 70, ctId: 501, ctStatus, isCurrentAttempt: true, isCanceled: false, progress: null, ...over,
    });
    const item = (odStatus: string, lines: ReturnType<typeof line>[]) => ({
      odId: 'A', orderedAt: null, mbId: 'm', customerName: 'n', odStatus, isPaid: false, settleCase: '', orderPrice: 0, receiptPrice: 0, misu: 0, lines,
    });
    const { awaiting_payment: awaiting, paid, completed } = SMT_PAYMENT_TAB_FILTERS;
    expect(awaiting(item('주문', [line('주문')]))).toBe(true);
    expect(awaiting(item('입금', [line('입금')]))).toBe(false);
    expect(paid(item('입금', [line('입금')]))).toBe(true);
    expect(paid(item('배송', [line('배송')]))).toBe(true);
    expect(paid(item('주문', [line('주문')]))).toBe(false);
    // 취소된 주문 · 취소된 줄 · 옛 줄은 결제 완료로 세지 않는다.
    expect(paid(item('취소', [line('입금')]))).toBe(false);
    expect(paid(item('입금', [line('입금', { isCanceled: true })]))).toBe(false);
    expect(paid(item('입금', [line('입금', { isCurrentAttempt: false })]))).toBe(false);
    expect(completed(item('완료', [line('완료')]))).toBe(true);
    expect(completed(item('완료', [line('취소', { isCanceled: true })]))).toBe(false);
  });
});
