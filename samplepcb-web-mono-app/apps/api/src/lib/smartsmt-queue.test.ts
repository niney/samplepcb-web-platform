import type { AdminSmtPaymentItemType, AdminSmtPaymentLineType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmtQueueState } from './smartsmt-assembly';

// SMT 조립 · 배송 큐(docs §13.9) — 결제된 의뢰를 할 차례로 가른다. 주문 · 결제 큐와 조립 상태는 흉내다.
const { payments, states } = vi.hoisted(() => ({ payments: vi.fn(), states: vi.fn() }));
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('./smartsmt-payments', () => ({ loadSmtPaymentItems: payments }));
vi.mock('./smartsmt-assembly', () => ({ loadSmtQueueStates: states }));

const { countSmtQueue, loadSmtQueueItems, smtQueueBucketOf } = await import('./smartsmt-queue');

const line = (orderRowId: number, over: Partial<AdminSmtPaymentLineType> = {}): AdminSmtPaymentLineType => ({
  orderRowId,
  orderId: `O-${String(orderRowId)}`,
  title: `의뢰 ${String(orderRowId)}`,
  quoteRowId: orderRowId * 10,
  ctId: 500 + orderRowId,
  ctStatus: '입금',
  isCurrentAttempt: true,
  isCanceled: false,
  progress: null,
  ...over,
});
const item = (odId: string, lines: AdminSmtPaymentLineType[], over: Partial<AdminSmtPaymentItemType> = {}): AdminSmtPaymentItemType => ({
  odId,
  orderedAt: '2026-12-05 10:00:00',
  mbId: 'kim',
  customerName: '김고객',
  odStatus: '입금',
  isPaid: true,
  settleCase: '무통장',
  orderPrice: 1000,
  receiptPrice: 1000,
  misu: 0,
  lines,
  ...over,
});
const state = (over: Partial<SmtQueueState> = {}): SmtQueueState => ({
  stage: 'none',
  materialsReady: true,
  waiting: [],
  waitingSupplied: [],
  openEqs: 0,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('칸 고르기', () => {
  it('배송했으면 배송함, 그 밖에는 조립 단계와 자재가 정한다', () => {
    expect(smtQueueBucketOf('입금', 'none', false)).toBe('materials');
    expect(smtQueueBucketOf('입금', 'none', true)).toBe('ready');
    expect(smtQueueBucketOf('준비', 'assembling', false)).toBe('working');
    expect(smtQueueBucketOf('준비', 'inspecting', true)).toBe('working');
    expect(smtQueueBucketOf('준비', 'done', true)).toBe('to_ship');
    expect(smtQueueBucketOf('배송', 'done', true)).toBe('shipped');
    expect(smtQueueBucketOf('완료', 'done', true)).toBe('shipped');
  });
});

describe('큐 만들기', () => {
  it('결제된 지금 줄만 싣는다 — 취소된 주문 · 미입금 줄 · 옛 주문 시도 · 지워진 의뢰는 뺀다', async () => {
    payments.mockResolvedValue([
      item('OD-1', [line(1), line(2, { ctStatus: '주문' }), line(3, { isCurrentAttempt: false }), line(4, { isCanceled: true, ctStatus: '취소' })]),
      item('OD-2', [line(5)], { odStatus: '취소' }),
      item('OD-3', [line(6)], { odStatus: '배송' }),
      item('OD-4', [line(7)]),
    ]);
    states.mockResolvedValue(
      new Map<bigint, SmtQueueState>([
        [1n, state({ materialsReady: false, waiting: ['pcb'], openEqs: 1 })],
        [6n, state({ stage: 'done' })],
      ]),
    );
    const items = await loadSmtQueueItems();
    expect(states).toHaveBeenCalledWith([1n, 6n, 7n]);
    expect(items).toEqual([
      expect.objectContaining({ orderRowId: 1, odId: 'OD-1', quoteRowId: 10, customerName: '김고객', bucket: 'materials', waiting: ['pcb'], openEqs: 1 }),
      expect.objectContaining({ orderRowId: 6, odId: 'OD-3', odStatus: '배송', stage: 'done', bucket: 'shipped' }),
    ]);
    expect(countSmtQueue(items)).toEqual({ materials: 1, ready: 0, working: 0, toShip: 0, shipped: 1, all: 2 });
  });
});
