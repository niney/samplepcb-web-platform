import type { AdminSmtLogiItemType, AdminSmtPaymentItemType, AdminSmtPoBoardItemType, AdminSmtQueueItemType, AdminSmtTagType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';
import type * as LogiBoard from './smartsmt-logistics-board';
import type * as PartGate from './smartsmt-part-gate';
import type * as Payments from './smartsmt-payments';
import type * as PoBoard from './smartsmt-po-board';
import type * as Queue from './smartsmt-queue';

// SMT 메뉴 배지(docs/SMARTSMT_INTEGRATION.md §13.20) — 화면마다 「지금 관리자 차례」를 그 목록과 같은 조건으로 센다.
// 목록을 만드는 일(로더)은 흉내다. 여기서 보는 것은 고르는 규칙: SMT 건만 · 어느 칸을 세는가 · 어디를 더하는가.
const { db, pcbCases, pcbPos, pcbRfqs, pcbRemittances, pcbShipments, bomPos, bomShipments, claims, bomAwaiting, payments, queue, board, arrivals } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { count: vi.fn() },
    spSmtEq: { count: vi.fn() },
  },
  pcbCases: vi.fn(),
  pcbPos: vi.fn(),
  pcbRfqs: vi.fn(),
  pcbRemittances: vi.fn(),
  pcbShipments: vi.fn(),
  bomPos: vi.fn(),
  bomShipments: vi.fn(),
  claims: vi.fn(),
  bomAwaiting: vi.fn(),
  payments: vi.fn(),
  queue: vi.fn(),
  board: vi.fn(),
  arrivals: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
// 주문 줄 판정(isPaidOrderLineStatus 등 순수 함수)은 진짜를 쓴다.
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), listPcbCaseSpecs: pcbCases }));
vi.mock('./pcb-po', () => ({ loadAdminPcbPoWorkItems: pcbPos }));
vi.mock('./pcb-rfq', () => ({ loadAdminPcbRfqCases: pcbRfqs }));
vi.mock('./pcb-remittance-rows', () => ({
  loadAdminPcbRemittanceRows: pcbRemittances,
  isPcbRemittanceInTab: (row: { tab: string }, tab: string) => row.tab === tab,
}));
vi.mock('./pcb-shipment', () => ({ loadAdminPcbShipmentWorkItems: pcbShipments }));
vi.mock('./bom-po', () => ({
  loadAdminPoCrossList: bomPos,
  loadAdminShipmentCrossList: bomShipments,
  isSupplierPurchasePending: (po: { status: string; supplierCode: string | null }) => po.status === 'issued' && po.supplierCode !== null,
}));
vi.mock('./smartsmt-claim', () => ({ countAdminSmtClaims: claims }));
vi.mock('./smartsmt-eq', () => ({ SMT_EQ_TAB_WHERE: { answered: { status: 'answered' } } }));
vi.mock('./smartsmt-assembly', () => ({}));
vi.mock('./smartsmt-part-gate', async (original) => ({ ...(await original<typeof PartGate>()), loadSmtBomAwaiting: bomAwaiting }));
vi.mock('./smartsmt-payments', async (original) => ({ ...(await original<typeof Payments>()), loadSmtPaymentItems: payments }));
vi.mock('./smartsmt-queue', async (original) => ({ ...(await original<typeof Queue>()), loadSmtQueueItems: queue }));

vi.mock('./smartsmt-po-board', async (original) => ({ ...(await original<typeof PoBoard>()), loadSmtPoBoard: board }));
vi.mock('./smartsmt-logistics-board', async (original) => ({ ...(await original<typeof LogiBoard>()), loadSmtLogiBoard: arrivals }));

const { loadSmtBadgeCounts } = await import('./smartsmt-badges');
const { SMT_ORDER_TAB_WHERE } = await import('./smartsmt-order-tabs');

const tag: AdminSmtTagType = { kind: 'pcb', orderRowId: 1, orderId: 'O-1', title: '의뢰', quoteRowId: 10, ownerMbId: 'kim', ownerName: '김고객' };
const mask: AdminSmtTagType = { ...tag, kind: 'stencil' };
const payment = (odId: string, ctStatus: string): AdminSmtPaymentItemType => ({
  odId,
  orderedAt: '2026-12-05 10:00:00',
  mbId: 'kim',
  customerName: '김고객',
  odStatus: ctStatus === '주문' ? '주문' : '입금',
  isPaid: ctStatus !== '주문',
  settleCase: '무통장',
  orderPrice: 1000,
  receiptPrice: 0,
  misu: 1000,
  lines: [{ orderRowId: 1, orderId: 'O-1', title: '의뢰', quoteRowId: 10, ctId: 1, ctStatus, isCurrentAttempt: true, isCanceled: false, progress: null }],
});
const queued = (bucket: AdminSmtQueueItemType['bucket']): AdminSmtQueueItemType => ({
  orderRowId: 1,
  orderId: 'O-1',
  title: '의뢰',
  quoteRowId: 10,
  odId: 'OD',
  odStatus: '입금',
  orderedAt: null,
  mbId: 'kim',
  customerName: '김고객',
  dueOn: null,
  quantity: 20,
  stage: 'none',
  stageAt: null,
  stageBy: null,
  assembled: true,
  arrived: 0,
  materialTotal: 3,
  waitingMates: [],
  delivery: null,
  materialsReady: bucket !== 'materials',
  waiting: [],
  waitingSupplied: [],
  openEqs: 0,
  workCheck: null,
  inspections: null,
  bucket,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.count.mockResolvedValue(3);
  db.spSmtEq.count.mockResolvedValue(1);
  pcbCases.mockImplementation(({ origin }: { origin: string }) =>
    Promise.resolve({ rows: [], total: 1, counts: origin === 'stencil' ? { todoPo: 3, todoRfq: 2 } : { todoPo: 1, todoRfq: 4 } }),
  );
  pcbRfqs.mockResolvedValue([
    { item: { smt: mask }, tab: 'quoted' },
    { item: { smt: mask }, tab: 'pending' },
    { item: { smt: tag }, tab: 'quoted' },
  ]);
  pcbRemittances.mockResolvedValue([{ tab: 'pending' }, { tab: 'done' }]);
  pcbPos.mockResolvedValue([
    { item: { smt: tag }, tabs: ['eq_pending', 'all'] },
    { item: { smt: tag }, tabs: ['producing'] },
    { item: { smt: null }, tabs: ['eq_pending'] }, // 일반 PCB — SMT 메뉴에서 세지 않는다
    { item: { smt: mask }, tabs: ['eq_pending'] },
    { item: { smt: mask }, tabs: ['produced', 'to_ship'] },
  ]);
  pcbShipments.mockResolvedValue([
    { item: { members: [{ smt: null }, { smt: tag }] }, tab: 'pending' }, // 다른 고객 것과 한 상자 — SMT 건
    { item: { members: [{ smt: null }] }, tab: 'pending' },
    { item: { members: [{ smt: tag }] }, tab: 'active' },
    { item: { members: [{ smt: mask }] }, tab: 'pending' },
  ]);
  bomShipments.mockResolvedValue([
    { smt: tag, adminPending: true },
    { smt: tag, adminPending: false },
    { smt: null, adminPending: true },
  ]);
  bomAwaiting.mockResolvedValue([{}, {}]);
  bomPos.mockResolvedValue([
    { smt: tag, status: 'issued', supplierCode: 'mouser' },
    { smt: tag, status: 'issued', supplierCode: null }, // 사람 협력사 — 협력사 차례
    { smt: tag, status: 'confirmed', supplierCode: 'digikey' },
    { smt: null, status: 'issued', supplierCode: 'mouser' },
  ]);
  board.mockResolvedValue([{ bucket: 'todo' }, { bucket: 'todo' }, { bucket: 'doing' }, { bucket: 'closed' }] as AdminSmtPoBoardItemType[]);
  arrivals.mockResolvedValue([{ bucket: 'todo' }, { bucket: 'doing' }, { bucket: 'before' }, { bucket: 'arrived' }, { bucket: 'todo' }, { bucket: 'todo' }] as AdminSmtLogiItemType[]);
  claims.mockResolvedValue({ pending: 4, open: 1, reviewing: 1, rework: 2, closed: 0, all: 4 });
  payments.mockResolvedValue([payment('A', '주문'), payment('B', '입금'), payment('C', '주문')]);
  queue.mockResolvedValue([queued('materials'), queued('check'), queued('check'), queued('kitting'), queued('mates'), queued('to_ship'), queued('shipping'), queued('closed')]);
});

describe('SMT 메뉴 배지 — 지금 관리자 차례', () => {
  it('화면마다 강조 칸을 SMT 건만 센다', async () => {
    expect(await loadSmtBadgeCounts()).toEqual({
      // 견적 보내기 전 — 부품 검토 대기는 더하지 않는다(같은 의뢰가 두 번 세어진다, §15)
      quotes: 3,
      // 전체 = 할 일이 있는 의뢰 2(§20) · PCB = 발주 대기 1 + EQ 승인 대기 1(SMT 건만) · 부품 = 발주 대기 2 + 구매 확인 대기 1 · SMT = 회신 옴 1
      // 메탈마스크 = 발주 대기 3 + 확인 승인 대기 1
      pos: { all: 2, pcb: 2, stencil: 4, parts: 3, smt: 1 },
      // 전체 = 할 일이 있는 의뢰 3(§22) · PCB = 입고·처리 대기 가운데 SMT 파트가 낀 상자 1 · 부품 = 내 차례 가운데 SMT 건 1
      logistics: { all: 3, pcb: 1, stencil: 1, parts: 1 },
      orders: 2,
      // 자재 검수 2 + 배송 준비 1 — 자재 대기 · 생산 중 · 다른 의뢰를 기다리는 것 · 보낸 것은 세지 않는다
      assembly: 3,
      claims: 4,
      // 메탈마스크 메뉴(§19) — 견적요청 = 요청 대기 2 + 회신 검토 1 · 발주·확인 4 · 송금 = 미송금 1 · 선적·입고 = 입고·처리 대기 1 + 선적 등록 대기 1
      mask: { rfqs: 3, pos: 4, remittances: 1, shipments: 2 },
    });
  });

  it('각 목록과 같은 조건으로 묻는다 — 견적 보내기 전 · SMT PCB 발주 대기 · 회신 옴', async () => {
    await loadSmtBadgeCounts();
    expect(db.spSmtOrder.count).toHaveBeenCalledWith({ where: SMT_ORDER_TAB_WHERE.unsent });
    expect(pcbCases).toHaveBeenCalledWith(expect.objectContaining({ origin: 'smt', q: '' }));
    expect(pcbCases).toHaveBeenCalledWith(expect.objectContaining({ origin: 'stencil', q: '' }));
    expect(pcbRemittances).toHaveBeenCalledWith({ origin: 'stencil' });
    expect(db.spSmtEq.count).toHaveBeenCalledWith({ where: { status: 'answered' } });
  });

  it('주문 · 결제 큐와 PCB 발주 워크큐는 한 번만 읽어 조립 큐 · 발주 묶음 · 입고 묶음에 넘긴다', async () => {
    await loadSmtBadgeCounts();
    expect(payments).toHaveBeenCalledTimes(1);
    expect(pcbPos).toHaveBeenCalledTimes(1);
    const read: unknown = await payments.mock.results[0]?.value;
    expect(queue).toHaveBeenCalledWith(read);
    const work: unknown = await pcbPos.mock.results[0]?.value;
    expect(board).toHaveBeenCalledWith({ payments: read, pcbWork: work });
    expect(arrivals).toHaveBeenCalledWith({ payments: read });
  });
});
