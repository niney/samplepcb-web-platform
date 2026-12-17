import type { AdminSmtPaymentItemType, AdminSmtPaymentLineType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmtQueueState } from './smartsmt-assembly';

// SMT 「생산·납품」 목록(docs §13.9 · §23) — 결제된 의뢰를 할 차례로 가른다. 주문 · 결제 큐 · 생산 상태 · 송장은 흉내다.
const { payments, states, deliveries } = vi.hoisted(() => ({ payments: vi.fn(), states: vi.fn(), deliveries: vi.fn() }));
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('./smartsmt-payments', () => ({ loadSmtPaymentItems: payments }));
vi.mock('./smartsmt-assembly', () => ({ loadSmtQueueStates: states }));
vi.mock('./smartsmt-delivery', () => ({ loadSmtDeliveries: deliveries }));

const { countSmtQueue, loadSmtQueueItems, matchesSmtQueueSearch, smtQueueBucketOf, smtQueueTabItems } = await import('./smartsmt-queue');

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
  stageAt: null,
  stageBy: null,
  assembled: true,
  finished: over.stage === 'done',
  materialsReady: true,
  arrived: 3,
  materialTotal: 3,
  waiting: [],
  waitingSupplied: [],
  openEqs: 0,
  dueOn: null,
  quantity: 20,
  ...over,
});
const SENT = { recipientName: '김고객', recipientTel: '010-0000-0000', address: '(04524) 서울시 중구', company: 'CJ대한통운', invoiceNo: '6543-2100', shippedAt: '2026-12-10 11:00:00' };

beforeEach(() => {
  vi.clearAllMocks();
  deliveries.mockResolvedValue(new Map());
});

describe('칸 고르기', () => {
  it('보낸 뒤에는 주문 상태가, 그 전에는 생산 단계와 자재가 정한다', () => {
    expect(smtQueueBucketOf('입금', state({ materialsReady: false }), false)).toBe('materials');
    expect(smtQueueBucketOf('입금', state(), false)).toBe('check');
    expect(smtQueueBucketOf('입금', state({ stage: 'kitting', materialsReady: false }), false)).toBe('kitting');
    expect(smtQueueBucketOf('준비', state({ stage: 'assembling' }), false)).toBe('assembling');
    expect(smtQueueBucketOf('준비', state({ stage: 'inspecting' }), false)).toBe('inspecting');
    expect(smtQueueBucketOf('준비', state({ stage: 'done' }), false)).toBe('to_ship');
    expect(smtQueueBucketOf('배송', state({ stage: 'done' }), false)).toBe('shipping');
    expect(smtQueueBucketOf('완료', state({ stage: 'done' }), false)).toBe('closed');
  });

  it('끝났어도 같은 주문의 다른 의뢰가 남았으면 기다린다 — 지금 보낼 수 있는 것과 가른다', () => {
    expect(smtQueueBucketOf('입금', state({ stage: 'done' }), true)).toBe('mates');
    expect(smtQueueBucketOf('입금', state({ assembled: false, finished: true }), true)).toBe('mates');
    // 이미 보낸 주문은 기다릴 것이 없다.
    expect(smtQueueBucketOf('배송', state({ stage: 'done' }), true)).toBe('shipping');
  });

  it('조립을 시키지 않은 의뢰는 생산을 거치지 않는다 — 자재가 다 들어오면 배송 준비', () => {
    expect(smtQueueBucketOf('입금', state({ assembled: false, materialsReady: false }), false)).toBe('materials');
    expect(smtQueueBucketOf('입금', state({ assembled: false, finished: true }), false)).toBe('to_ship');
    // 예전에 눌러 둔 단계가 있어도 자재가 정한다.
    expect(smtQueueBucketOf('입금', state({ assembled: false, stage: 'assembling', materialsReady: false }), false)).toBe('materials');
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
        [1n, state({ materialsReady: false, arrived: 2, waiting: ['pcb'], openEqs: 1, dueOn: '2026-12-20' })],
        [6n, state({ stage: 'done', stageAt: '2026-12-09T01:00:00.000Z', stageBy: 'kim' })],
      ]),
    );
    deliveries.mockResolvedValue(new Map([['OD-3', SENT]]));
    const items = await loadSmtQueueItems();
    expect(states).toHaveBeenCalledWith([1n, 6n, 7n]);
    expect(items).toEqual([
      expect.objectContaining({ orderRowId: 1, odId: 'OD-1', quoteRowId: 10, customerName: '김고객', bucket: 'materials', waiting: ['pcb'], openEqs: 1, arrived: 2, materialTotal: 3, dueOn: '2026-12-20', quantity: 20, delivery: null }),
      expect.objectContaining({ orderRowId: 6, odId: 'OD-3', odStatus: '배송', stage: 'done', stageBy: 'kim', bucket: 'shipping', delivery: SENT }),
    ]);
    // 송장은 보낸 주문만 읽는다. 자재가 덜 들어온 의뢰는 「전체」에만 있다.
    expect(deliveries).toHaveBeenCalledWith(['OD-3']);
    expect(countSmtQueue(items)).toEqual({ check: 0, kitting: 0, assembling: 0, inspecting: 0, delivery: 1, toShip: 0, all: 2 });
    expect(smtQueueTabItems(items, 'all')).toHaveLength(2);
    expect(smtQueueTabItems(items, 'check')).toEqual([]);
  });

  it('한 주문에 의뢰가 둘 — 하나만 끝났으면 다른 의뢰를 기다린다고 말하고, 둘 다 끝나야 배송 준비다', async () => {
    payments.mockResolvedValue([item('OD-1', [line(1), line(2)])]);
    states.mockResolvedValue(new Map([[1n, state({ stage: 'done' })], [2n, state({ stage: 'inspecting' })]]));
    const [first, second] = await loadSmtQueueItems();
    expect(first).toMatchObject({ orderRowId: 1, bucket: 'mates', waitingMates: [{ orderRowId: 2, orderId: 'O-2', title: '의뢰 2', quoteRowId: 20 }] });
    expect(second).toMatchObject({ orderRowId: 2, bucket: 'inspecting', waitingMates: [] });
    states.mockResolvedValue(new Map([[1n, state({ stage: 'done' })], [2n, state({ assembled: false, finished: true })]]));
    expect((await loadSmtQueueItems()).map((row) => row.bucket)).toEqual(['to_ship', 'to_ship']);
    expect(deliveries).not.toHaveBeenCalled();
  });

  it('희망 납기가 빠른 것부터 — 보낸 의뢰는 그 뒤, 배송이 끝난 의뢰는 맨 뒤', async () => {
    payments.mockResolvedValue([
      item('OD-1', [line(1)], { odStatus: '완료' }),
      item('OD-2', [line(2)], { odStatus: '배송' }),
      item('OD-3', [line(3)]),
      item('OD-4', [line(4)]),
      item('OD-5', [line(5)]),
    ]);
    states.mockResolvedValue(
      new Map([
        [1n, state({ stage: 'done', dueOn: '2026-12-01' })],
        [2n, state({ stage: 'done', dueOn: '2026-12-02' })],
        [3n, state()],
        [4n, state({ dueOn: '2026-12-25' })],
        [5n, state({ dueOn: '2026-12-18' })],
      ]),
    );
    expect((await loadSmtQueueItems()).map((row) => row.orderRowId)).toEqual([5, 4, 3, 2, 1]);
  });

  it('배송 탭 — 지금 보낼 수 있는 것 · 다른 의뢰를 기다리는 것 · 배송 중 순이고, 지금 보낼 수 있는 것만 따로 센다', async () => {
    payments.mockResolvedValue([item('OD-1', [line(1), line(2)]), item('OD-2', [line(3)], { odStatus: '배송' }), item('OD-3', [line(4)]), item('OD-4', [line(5)], { odStatus: '완료' })]);
    states.mockResolvedValue(
      new Map([
        [1n, state({ stage: 'done', dueOn: '2026-12-01' })],
        [2n, state({ stage: 'kitting', dueOn: '2026-12-01' })],
        [3n, state({ stage: 'done' })],
        [4n, state({ stage: 'done', dueOn: '2026-12-30' })],
        [5n, state({ stage: 'done' })],
      ]),
    );
    const items = await loadSmtQueueItems();
    expect(smtQueueTabItems(items, 'delivery').map((row) => [row.orderRowId, row.bucket])).toEqual([[4, 'to_ship'], [1, 'mates'], [3, 'shipping']]);
    expect(countSmtQueue(items)).toEqual({ check: 0, kitting: 1, assembling: 0, inspecting: 0, delivery: 3, toShip: 1, all: 5 });
  });

  it('찾기 — 의뢰 · 고객 · 주문번호 · 송장', async () => {
    payments.mockResolvedValue([item('OD-3', [line(6)], { odStatus: '배송' })]);
    states.mockResolvedValue(new Map([[6n, state({ stage: 'done' })]]));
    deliveries.mockResolvedValue(new Map([['OD-3', SENT]]));
    const [row] = await loadSmtQueueItems();
    if (row === undefined) throw new Error('줄이 없다');
    for (const q of ['', '의뢰 6', 'o-6', '김고객', 'od-3', '6543']) expect(matchesSmtQueueSearch(row, q)).toBe(true);
    expect(matchesSmtQueueSearch(row, '없는 것')).toBe(false);
  });
});
