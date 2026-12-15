import type { AdminPcbEqItemType, AdminPcbEqReviewViewType, AdminSmtPoBoardItemType, AdminSmtPoRowType } from '@sp/api-contract';
import { AdminSmtPoDetail } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SmartsmtPoBoard from './smartsmt-po-board';

// SMT 상세의 「발주·EQ」 탭(docs/SMARTSMT_INTEGRATION.md §21) — 목록의 묶음에 발주서와 EQ 의 질문 · 회신을 편다. DB 는 흉내다.
const { db, board, reviews, eqPoIdOf } = vi.hoisted(() => ({
  db: {
    spPcbPo: { findFirst: vi.fn(), findUnique: vi.fn() },
    spPcbShipmentPo: { findFirst: vi.fn() },
    spFile: { count: vi.fn() },
    spBomPo: { findMany: vi.fn() },
  },
  board: vi.fn(),
  reviews: vi.fn(),
  eqPoIdOf: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./pcb-eq-review', () => ({ listAdminEqReviews: reviews }));
vi.mock('./pcb-po', () => ({
  resolveEqRoundsPoId: eqPoIdOf,
  parseEqHistory: (json: unknown) => (Array.isArray(json) ? (json as unknown[]) : []),
  eqRoundStartOf: (po: { eqHistory: { at: string; toStatus: string }[] }) => {
    const at = po.eqHistory.filter((event) => event.toStatus === 'eq_requested').at(-1)?.at;
    return at === undefined ? null : new Date(at);
  },
}));
// 부품 발주서 한 장의 상태는 목록과 같은 함수(partsRowOf)가 정한다 — 묶음을 읽는 것만 흉내로 바꾼다.
vi.mock('./smartsmt-payments', () => ({ loadSmtPaymentItems: vi.fn() }));
vi.mock('./smartsmt-assembly', () => ({ loadSmtQueueStates: vi.fn() }));
vi.mock('./smartsmt-po-board', async (original) => ({ ...(await original<typeof SmartsmtPoBoard>()), loadSmtPoBoard: board }));

const { eqApprovedAtOf, loadSmtPoDetail, smtPoEqReviewOf } = await import('./smartsmt-po-detail');

const row = (kind: AdminSmtPoRowType['kind'], over: Partial<AdminSmtPoRowType> = {}): AdminSmtPoRowType => ({
  kind,
  state: 'producing',
  refId: 21,
  partnerName: '협력1',
  partnerCount: 1,
  rfq: null,
  purchase: null,
  amount: 130_000,
  dueAt: null,
  overdue: false,
  eqApproved: false,
  rework: null,
  eqReview: null,
  eqAi: null,
  confirms: { requested: 0, answered: 0 },
  customerLines: null,
  ...over,
});
const item = (rows: AdminSmtPoRowType[]): AdminSmtPoBoardItemType => ({
  orderRowId: 7,
  orderId: 'o7',
  title: '의뢰 7',
  quoteRowId: 70,
  odId: 'OD7',
  odStatus: '입금',
  orderedAt: '2026-12-05 10:00:00',
  mbId: 'kim',
  customerName: '김고객',
  dueOn: null,
  bucket: 'doing',
  rows,
});
const eqItem = (question: string, answer: { key: string; comment: string | null } | null): AdminPcbEqItemType =>
  ({ question, options: [{ key: 'A', label: '넓혀 주세요' }, { key: 'B', label: '그대로' }], answer }) as unknown as AdminPcbEqItemType;
const view = (over: Partial<AdminPcbEqReviewViewType>): AdminPcbEqReviewViewType =>
  ({
    status: 'requested',
    format: 'items',
    roundNo: 1,
    message: '',
    requestedAt: '2026-12-06T01:00:00.000Z',
    decidedAt: null,
    decisionNote: null,
    forwardedAt: null,
    items: [],
    ...over,
  }) as AdminPcbEqReviewViewType;
const pcbPo = (over: Record<string, unknown> = {}) => ({
  id: 31n,
  issuedAt: new Date('2026-12-05T01:00:00Z'),
  eqHistory: [
    { at: '2026-12-05T02:00:00.000Z', toStatus: 'eq_requested' },
    { at: '2026-12-05T03:00:00.000Z', toStatus: 'eq_done' },
  ],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  eqPoIdOf.mockImplementation((po: { id: bigint }) => Promise.resolve(po.id));
  db.spPcbPo.findFirst.mockResolvedValue(pcbPo());
  db.spPcbPo.findUnique.mockResolvedValue(null);
  db.spPcbShipmentPo.findFirst.mockResolvedValue(null);
  db.spFile.count.mockResolvedValue(0);
  db.spBomPo.findMany.mockResolvedValue([]);
  reviews.mockResolvedValue([]);
});

describe('고객에게 물은 회차', () => {
  it('가장 최근 것 하나 — 취소한 회차는 건너뛴다. 없으면 null', () => {
    expect(smtPoEqReviewOf([])).toBeNull();
    expect(smtPoEqReviewOf([view({ status: 'canceled', roundNo: 2 })])).toBeNull();
    expect(smtPoEqReviewOf([view({ status: 'canceled', roundNo: 3 }), view({ roundNo: 2 }), view({ roundNo: 1 })])?.roundNo).toBe(2);
  });

  it('문항형 — 고른 기호를 선택지의 글로 편다. 모르는 기호는 그대로, 답이 없으면 null', () => {
    const found = smtPoEqReviewOf([
      view({
        status: 'answered',
        decidedAt: '2026-12-07T01:00:00.000Z',
        items: [eqItem('패드를 넓힐까요?', { key: 'A', comment: '0.1mm 만' }), eqItem('실크를 지울까요?', { key: 'Z', comment: null }), eqItem('두께는?', null)],
      }),
    ]);
    expect(found).toMatchObject({ status: 'answered', answeredAt: '2026-12-07T01:00:00.000Z', forwardedAt: null });
    expect(found?.items).toEqual([
      { question: '패드를 넓힐까요?', answer: '넓혀 주세요', comment: '0.1mm 만' },
      { question: '실크를 지울까요?', answer: 'Z', comment: null },
      { question: '두께는?', answer: null, comment: null },
    ]);
  });

  it('문구형(옛 방식) — 글 하나에 승인 · 반려로 답한 것으로 편다', () => {
    const base = { format: 'message', roundNo: null, message: '도면을 확인해 주세요' } as const;
    expect(smtPoEqReviewOf([view(base)])?.items).toEqual([{ question: '도면을 확인해 주세요', answer: null, comment: null }]);
    expect(smtPoEqReviewOf([view({ ...base, status: 'rejected', decisionNote: '치수가 다릅니다' })])?.items).toEqual([
      { question: '도면을 확인해 주세요', answer: '고객 반려', comment: '치수가 다릅니다' },
    ]);
  });
});

it('승인 시각 — 마지막 승인. 이력이 없으면 null', () => {
  const event = (at: string, toStatus: string) => ({ at, toStatus, byRole: 'ADMIN', fromStatus: '', note: null });
  expect(eqApprovedAtOf([])).toBeNull();
  expect(eqApprovedAtOf([event('t1', 'eq_done'), event('t2', 'issued'), event('t3', 'eq_done'), event('t4', 'producing')])).toBe('t3');
  expect(eqApprovedAtOf([event('', 'eq_done')])).toBeNull();
});

describe('발주 상세', () => {
  it('결제된 의뢰가 아니면 null — 그 의뢰만 묻는다', async () => {
    board.mockResolvedValue([]);
    expect(await loadSmtPoDetail(7)).toBeNull();
    expect(board).toHaveBeenCalledWith({ orderRowId: 7 });
  });

  it('발주 전 · Case 없는 줄에는 발주서도 EQ 도 없다', async () => {
    board.mockResolvedValue([item([row('pcb', { state: 'rfq_select', partnerName: null }), row('parts', { state: 'po_ready', partnerName: null }), row('stencil', { state: 'no_case', refId: null, partnerName: null })])]);
    expect(await loadSmtPoDetail(7)).toMatchObject({ orders: [], eqs: [] });
    expect(db.spPcbPo.findFirst).not.toHaveBeenCalled();
    expect(db.spBomPo.findMany).not.toHaveBeenCalled();
  });

  it('PCB — 우리가 낸 최신 발주서와 관리자가 받는 선적, EQ 는 실제로 도는 하위 발주서의 것', async () => {
    board.mockResolvedValue([item([row('pcb', { state: 'received', eqApproved: true, partnerName: '마스터딜러' })])]);
    eqPoIdOf.mockResolvedValue(99n);
    db.spPcbPo.findFirst.mockResolvedValue(pcbPo({ eqHistory: [] }));
    db.spPcbPo.findUnique.mockResolvedValue(pcbPo({ id: 99n }));
    db.spPcbShipmentPo.findFirst.mockResolvedValue({ shipment: { receivedAt: new Date('2026-12-10T01:00:00Z'), carrier: 'CJ' } });
    db.spFile.count.mockResolvedValue(2);
    const detail = await loadSmtPoDetail(7);
    expect(detail?.orders).toEqual([
      { kind: 'pcb', poId: 31, partnerName: '마스터딜러', state: 'received', itemCount: null, issuedAt: '2026-12-05T01:00:00.000Z', amount: 130_000, receivedAt: '2026-12-10T01:00:00.000Z', carrier: 'CJ' },
    ]);
    expect(detail?.eqs).toEqual([
      { kind: 'pcb', refId: 21, requestedAt: '2026-12-05T02:00:00.000Z', approvedAt: '2026-12-05T03:00:00.000Z', fileCount: 2, review: null },
    ]);
    expect(reviews).toHaveBeenCalledWith(99n);
    expect((db.spFile.count.mock.calls[0]?.[0] as { where: { refId: bigint } }).where.refId).toBe(99n);
    // 화면이 읽는 계약과 같은 모양이다.
    expect(AdminSmtPoDetail.safeParse(detail).success).toBe(true);
  });

  it('승인이 풀린 EQ(반려 · 추가 요청)는 지난 승인 시각을 말하지 않는다', async () => {
    board.mockResolvedValue([item([row('pcb', { state: 'po_waiting', eqApproved: false, rework: 'reopen' })])]);
    expect((await loadSmtPoDetail(7))?.eqs[0]).toMatchObject({ approvedAt: null });
  });

  it('부품 — 업체마다 한 장. 장마다 제 상태 · 품목 수 · 입고를 말하고, 메워진 부족분은 남은 일이 아니다', async () => {
    board.mockResolvedValue([item([row('parts', { refId: 18, state: 'purchase', partnerName: 'DigiKey', partnerCount: 3 })])]);
    const po = (id: bigint, over: Record<string, unknown>) => ({
      id,
      status: 'confirmed',
      totalAmount: 100,
      issuedAt: new Date('2026-12-05T01:00:00Z'),
      partner: { name: 'DigiKey', supplierCode: 'digikey' },
      shipmentLink: null,
      items: [{ shortage: null }],
      ...over,
    });
    db.spBomPo.findMany.mockResolvedValue([
      po(454n, { status: 'issued', items: [{ shortage: null }, { shortage: null }] }),
      po(455n, { partner: { name: '협력2', supplierCode: null }, shipmentLink: { shipment: { receivedAt: new Date('2026-12-09T01:00:00Z'), carrier: 'CJ' } }, items: [{ shortage: { recoveryPoItemId: 5n } }] }),
      po(456n, { items: [{ shortage: { recoveryPoItemId: null } }] }),
    ]);
    const detail = await loadSmtPoDetail(7);
    expect(detail?.orders.map((order) => [order.poId, order.partnerName, order.state, order.itemCount, order.receivedAt, order.carrier])).toEqual([
      [454, 'DigiKey', 'purchase', 2, null, null],
      [455, '협력2', 'received', 1, '2026-12-09T01:00:00.000Z', 'CJ'],
      [456, 'DigiKey', 'shortage', 1, null, null],
    ]);
    expect(detail?.eqs).toEqual([]);
    expect((db.spBomPo.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ quoteId: 18n });
  });

  it('메탈마스크도 PCB 와 같이 편다 — 순서는 PCB · 부품 · 메탈마스크', async () => {
    board.mockResolvedValue([item([row('pcb'), row('parts', { refId: 18, partnerName: 'DigiKey' }), row('stencil', { refId: 22 })])]);
    db.spBomPo.findMany.mockResolvedValue([{ id: 1n, status: 'confirmed', totalAmount: 1, issuedAt: new Date(), partner: { name: 'DigiKey', supplierCode: 'digikey' }, shipmentLink: null, items: [] }]);
    const detail = await loadSmtPoDetail(7);
    expect(detail?.orders.map((order) => order.kind)).toEqual(['pcb', 'parts', 'stencil']);
    expect(detail?.eqs.map((eq) => [eq.kind, eq.refId])).toEqual([['pcb', 21], ['stencil', 22]]);
  });
});
