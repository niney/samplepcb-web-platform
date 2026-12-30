import { SMT_LOGI_STATES, SMT_LOGI_STATE_TURNS, smtLogiRowTurn } from '@sp/api-contract';
import type { AdminSmtLogiItemType, AdminSmtLogiRowType, AdminSmtPaymentItemType, AdminSmtSuppliedType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmtLogiPoFact, SmtLogiShipmentFact } from './smartsmt-logistics-board';

// SMT 「선적·입고」의 「전체」(docs/SMARTSMT_INTEGRATION.md §22) — 의뢰 하나의 자재가 들어왔는가. DB 는 흉내다.
const { db, payments, scans } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findMany: vi.fn() },
    spSmtSupplied: { findMany: vi.fn() },
    spSmtQuote: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    spOrderSpec: { findMany: vi.fn() },
    spPcbPo: { findMany: vi.fn() },
    spPcbShipmentPo: { findMany: vi.fn() },
    spBomQuote: { findMany: vi.fn() },
  },
  payments: vi.fn(),
  scans: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./bom-receiving', () => ({ loadReceivingTotalsByPo: scans }));
vi.mock('./smartsmt-payments', () => ({ loadSmtPaymentItems: payments }));
vi.mock('./smartsmt-assembly', () => ({ loadSmtQueueStates: vi.fn() }));
vi.mock('@sp/utils', async (original) => ({ ...(await original<object>()), kstToday: () => '2026-12-16' }));

const { SMT_LEG_STATE_ORDER, countSmtLogiBoard, isSmtLogiInTab, loadSmtLogiBoard, matchesSmtLogiSearch, smtLegOf, smtLegStateOf, smtLogiBucketOf, smtRecordRowOf, smtTrackRowOf } =
  await import('./smartsmt-logistics-board');

const TODAY = '2026-12-16';
const NOW = new Date('2026-12-16T03:00:00Z');
const shipment = (status: string, over: Partial<SmtLogiShipmentFact> = {}): SmtLogiShipmentFact => ({
  status,
  mode: 'international',
  transport: 'air',
  carrier: null,
  trackingNumber: null,
  shipDate: null,
  shippedAt: null,
  receivedAt: null,
  receivedNote: null,
  caseRefRequestedAt: null,
  caseRef: null,
  ...over,
});
const po = (over: Partial<SmtLogiPoFact> = {}): SmtLogiPoFact => ({
  poId: 31n,
  partnerName: '협력1',
  supplier: false,
  ready: true,
  dueAt: null,
  itemCount: null,
  shortageCount: 0,
  scan: null,
  shipment: null,
  ...over,
});
const record = (over: Partial<AdminSmtSuppliedType> = {}): AdminSmtSuppliedType => ({
  kind: 'pcb',
  reason: 'not_ordered',
  lines: null,
  status: 'waiting',
  at: null,
  by: null,
  note: null,
  tracked: false,
  waivable: true,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('발주서 한 장이 어디 있는가', () => {
  it('선적 문서가 없을 때 — 공급사의 구매 확인 전은 발주 쪽 일, 산 뒤와 협력사는 기다리는 일', () => {
    expect(smtLegStateOf(po({ ready: false }))).toBe('making');
    expect(smtLegStateOf(po())).toBe('to_ship');
    expect(smtLegStateOf(po({ supplier: true, ready: false }))).toBe('not_ordered');
    expect(smtLegStateOf(po({ supplier: true }))).toBe('purchased');
    expect(smtLegStateOf(po({ supplier: true, shipment: shipment('preparing') })), '문서만 만들어 둔 것').toBe('purchased');
  });

  it('선적 단계를 그대로 말하고, 마지막 단계인데 입고 확인이 없으면 확인이 남은 것이다', () => {
    const of = (status: string) => smtLegStateOf(po({ shipment: shipment(status) }));
    expect(['preparing', 'requested', 'shipped', 'arrived', 'customs', 'done'].map(of)).toEqual(['to_ship', 'ship_ready', 'in_transit', 'arrived', 'customs', 'receive']);
    expect(smtLegStateOf(po({ shipment: shipment('shipping', { mode: 'domestic' }) }))).toBe('in_transit');
    expect(smtLegStateOf(po({ shipment: shipment('delivered', { mode: 'domestic' }) }))).toBe('receive');
  });

  it('발송 참조번호를 기다리면 그것부터다 — 채웠으면 원래 단계', () => {
    expect(smtLegStateOf(po({ shipment: shipment('requested', { caseRefRequestedAt: NOW }) }))).toBe('case_ref');
    expect(smtLegStateOf(po({ shipment: shipment('requested', { caseRefRequestedAt: NOW, caseRef: 'SP-1' }) }))).toBe('ship_ready');
  });

  it('들어왔어도 모자란 부품의 대체 발주가 남았으면 다 온 것이 아니다', () => {
    const received = shipment('done', { receivedAt: NOW });
    expect(smtLegStateOf(po({ shipment: received }))).toBe('received');
    expect(smtLegStateOf(po({ shipment: received, shortageCount: 2 }))).toBe('shortage');
  });

  it('지연 — 한국 날짜로 견주고, 들어온 것과 납기를 모르는 것은 늦은 것이 아니다', () => {
    const due = new Date('2026-12-14T15:00:00Z'); // 한국 날짜로 12-15
    expect(smtLegOf(po({ dueAt: due }), TODAY).late).toBe(true);
    expect(smtLegOf(po({ dueAt: due }), '2026-12-15').late, '납기 당일').toBe(false);
    expect(smtLegOf(po({ dueAt: due, shipment: shipment('shipped') }), TODAY).late, '오는 중이어도 아직 안 왔다').toBe(true);
    expect(smtLegOf(po({ dueAt: due, shipment: shipment('done', { receivedAt: NOW }) }), TODAY).late).toBe(false);
    expect(smtLegOf(po({ supplier: true }), TODAY).late).toBe(false);
  });

  it('운송 정보를 옮긴다 — 사전에 없는 값은 비운다', () => {
    const leg = smtLegOf(po({ shipment: shipment('shipped', { carrier: 'DHL', trackingNumber: '123', transport: 'rail', shipDate: NOW }) }), TODAY);
    expect(leg).toMatchObject({ poId: 31, mode: 'international', transport: null, carrier: 'DHL', trackingNumber: '123', shipDate: NOW.toISOString(), receivedAt: null });
  });
});

describe('줄 — 여러 장을 하나로', () => {
  it('발주서가 없으면 발주 전', () => {
    expect(smtTrackRowOf('parts', 18, [], TODAY)).toMatchObject({ state: 'not_ordered', refId: 18, legs: [], supply: 'order' });
  });

  it('우리가 할 일이 있는 것을 앞세우고, 다 들어와야 입고 완료다', () => {
    const received = po({ shipment: shipment('done', { receivedAt: NOW }) });
    expect(smtTrackRowOf('parts', 18, [received, po({ supplier: true }), po({ shipment: shipment('arrived') })], TODAY).state).toBe('arrived');
    expect(smtTrackRowOf('parts', 18, [received, po({ supplier: true })], TODAY).state).toBe('purchased');
    expect(smtTrackRowOf('parts', 18, [received, received], TODAY).state).toBe('received');
  });

  it('한 장이라도 늦으면 그 줄이 늦은 것이고, 업체에 물어볼 차례다', () => {
    const row = smtTrackRowOf('parts', 18, [po(), po({ dueAt: new Date('2026-12-10T00:00:00Z') })], TODAY);
    expect(row).toMatchObject({ state: 'to_ship', late: true });
    expect(smtLogiRowTurn(row)).toBe('admin');
    expect(smtLogiRowTurn({ ...row, late: false })).toBe('waiting');
  });

  it('담당자가 적는 자재 — 사급과 직접 산 메탈마스크를 가르고, 적은 것이 있으면 기록을 싣는다', () => {
    expect(smtRecordRowOf(record(), null)).toMatchObject({ kind: 'pcb', supply: 'customer', state: 'customer_waiting', record: null });
    expect(smtRecordRowOf(record({ status: 'received', by: 'admin', note: '22장' }), null)).toMatchObject({ state: 'customer_received', record: { by: 'admin', note: '22장' } });
    expect(smtRecordRowOf(record({ kind: 'parts', reason: 'customer_lines', lines: 4 }), null)).toMatchObject({ supply: 'customer', customerLines: 4 });
    expect(smtRecordRowOf(record({ kind: 'stencil', reason: 'in_house' }), null)).toMatchObject({ supply: 'order', state: 'direct_waiting' });
    expect(smtRecordRowOf(record({ kind: 'stencil', reason: 'in_house', status: 'waived' }), 22)).toMatchObject({ state: 'waived', refId: 22 });
  });

  it('모든 상태에 차례가 있고, 발주서에서 나오는 상태는 모두 순서가 있다', () => {
    expect(Object.keys(SMT_LOGI_STATE_TURNS).sort()).toEqual([...SMT_LOGI_STATES].sort());
    const recorded = ['direct_waiting', 'customer_waiting', 'customer_received', 'waived'];
    expect([...SMT_LEG_STATE_ORDER, ...recorded].sort()).toEqual([...SMT_LOGI_STATES].sort());
  });
});

describe('칸', () => {
  const row = (state: AdminSmtLogiRowType['state'], late = false): AdminSmtLogiRowType => ({ kind: 'pcb', supply: 'order', state, late, refId: 1, legs: [], customerLines: null, record: null });

  it('한 줄이라도 관리자 차례면 할 일, 다 들어왔으면 입고 끝, 나머지는 진행 중', () => {
    expect(smtLogiBucketOf('입금', [row('received'), row('in_transit')])).toBe('todo');
    expect(smtLogiBucketOf('입금', [row('received'), row('to_ship', true)]), '늦은 자재').toBe('todo');
    expect(smtLogiBucketOf('입금', [row('purchased'), row('customer_waiting')]), '구매만 끝났거나 고객이 보낼 것').toBe('doing');
    expect(smtLogiBucketOf('입금', [row('received'), row('waived'), row('customer_received')])).toBe('arrived');
    expect(smtLogiBucketOf('배송', [row('in_transit')])).toBe('closed');
  });

  it('아직 아무것도 발주하지 않았으면 어느 칸에도 없다 — 하나라도 들어왔으면 진행 중', () => {
    expect(smtLogiBucketOf('입금', [row('not_ordered'), row('direct_waiting')])).toBe('before');
    expect(smtLogiBucketOf('입금', [row('received'), row('not_ordered')])).toBe('doing');
  });

  it('세기 · 거르기 · 찾기 — 업체와 운송장으로도 찾는다', () => {
    const leg = smtLegOf(po({ partnerName: 'DigiKey', shipment: shipment('shipped', { trackingNumber: 'AB-123' }) }), TODAY);
    const item = (orderRowId: number, bucket: AdminSmtLogiItemType['bucket']): AdminSmtLogiItemType => ({
      orderRowId,
      orderId: `o${String(orderRowId)}`,
      title: '모터 보드',
      quoteRowId: 1,
      odId: 'OD1',
      odStatus: '입금',
      orderedAt: null,
      mbId: 'kim',
      customerName: '김고객',
      dueOn: null,
      bucket,
      rows: [{ ...row('in_transit'), legs: [leg] }],
    });
    const items = [item(1, 'todo'), item(2, 'before'), item(3, 'closed'), item(4, 'arrived')];
    expect(countSmtLogiBoard(items)).toEqual({ todo: 1, doing: 0, arrived: 1, all: 4 });
    expect(items.filter((entry) => isSmtLogiInTab(entry, 'all'))).toHaveLength(4);
    expect(items.filter((entry) => isSmtLogiInTab(entry, 'doing'))).toHaveLength(0);
    for (const q of ['digikey', 'ab-123', '모터', '김고객', '']) expect(matchesSmtLogiSearch(item(1, 'todo'), q), q).toBe(true);
    expect(matchesSmtLogiSearch(item(1, 'todo'), 'mouser')).toBe(false);
  });
});

describe('묶음 만들기', () => {
  const payment = (orderRowId: number, odStatus = '입금'): AdminSmtPaymentItemType => ({
    odId: `OD${String(orderRowId)}`,
    orderedAt: '2026-12-05 10:00:00',
    mbId: 'kim',
    customerName: '김고객',
    odStatus,
    isPaid: true,
    settleCase: '무통장',
    orderPrice: 1,
    receiptPrice: 1,
    misu: 0,
    lines: [{ orderRowId, orderId: `o${String(orderRowId)}`, title: `의뢰 ${String(orderRowId)}`, quoteRowId: orderRowId * 10, ctId: orderRowId, ctStatus: '입금', isCurrentAttempt: true, isCanceled: false, progress: null }],
  });
  const order = (id: bigint, parts: { kind: string; refId: bigint }[]) => ({ id, orderedQuoteId: id * 10n, latestQuoteId: id * 10n, parts });
  const quote = (id: bigint, processes: string[], over: Record<string, unknown> = {}) => ({ id, processes, suppliedPartLines: 0, dueOn: null, ...over });
  const event = (kind: string, action: string) => ({ orderRefId: 1n, kind, action, note: '메모', actor: 'admin', createdAt: NOW });
  const states = (item: AdminSmtLogiItemType | undefined) => item?.rows.map((row) => [row.kind, row.supply, row.state]);

  beforeEach(() => {
    payments.mockResolvedValue([payment(1)]);
    scans.mockResolvedValue(new Map());
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb', 'stencil', 'parts', 'smt'])]);
    for (const table of [db.spSmtSupplied, db.spOrderSpec, db.spPcbPo, db.spPcbShipmentPo, db.spBomQuote]) table.findMany.mockResolvedValue([]);
  });

  it('결제된 의뢰가 없으면 아무것도 읽지 않는다', async () => {
    payments.mockResolvedValue([{ ...payment(1), odStatus: '취소' }]);
    expect(await loadSmtLogiBoard()).toEqual([]);
    expect(db.spSmtOrder.findMany).not.toHaveBeenCalled();
  });

  it('Case 가 없어도 시킨 자재는 모두 선다 — 메탈마스크 · PCB 는 직접 들이는 것으로', async () => {
    const [item] = await loadSmtLogiBoard();
    expect(states(item)).toEqual([['pcb', 'order', 'direct_waiting'], ['parts', 'order', 'not_ordered'], ['stencil', 'order', 'direct_waiting']]);
    expect(item).toMatchObject({ orderRowId: 1, quoteRowId: 10, bucket: 'before' });
  });

  it('Case 없는 PCB 는 담당자가 적은 입고가 말한다 — 지워진 Case 도 없는 것이다. 살아 있는 Case 가 있으면 그 Case 가 말한다(§34.4)', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'pcb', refId: 21n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb'])]);
    db.spSmtSupplied.findMany.mockResolvedValue([event('pcb', 'received')]);
    const [item] = await loadSmtLogiBoard();
    expect(states(item)).toEqual([['pcb', 'order', 'received']]);
    expect(item).toMatchObject({ bucket: 'arrived', rows: [{ refId: null, record: { by: 'admin', note: '메모' } }] });
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n }]);
    expect(states((await loadSmtLogiBoard())[0])).toEqual([['pcb', 'order', 'not_ordered']]);
  });

  it('트랙의 선적을 읽는다 — 최신 회차 발주서 · 관리자가 받는 선적 · 업체마다의 부품 · 일부 사급', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'pcb', refId: 21n }, { kind: 'stencil', refId: 22n }, { kind: 'parts', refId: 18n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb', 'stencil', 'parts', 'smt'], { suppliedPartLines: 4 })]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n }, { id: 22n }]);
    db.spPcbPo.findMany.mockResolvedValue([
      { id: 32n, specId: 21n, status: 'produced', deliveryDate: null, partner: { name: '재발주 협력사' } },
      { id: 31n, specId: 21n, status: 'produced', deliveryDate: null, partner: { name: '원발주 협력사' } },
    ]);
    db.spPcbShipmentPo.findMany.mockResolvedValue([{ poId: 32n, shipment: shipment('customs') }]);
    db.spBomQuote.findMany.mockResolvedValue([
      {
        id: 18n,
        pos: [
          { id: 5n, status: 'confirmed', quotationDeliveryDate: null, partner: { name: 'Mouser', supplierCode: 'mouser' }, shipmentLink: null, items: [{ shortage: null }, { shortage: null }] },
          { id: 6n, status: 'confirmed', quotationDeliveryDate: null, partner: { name: '협력2', supplierCode: null }, shipmentLink: { shipment: shipment('done', { receivedAt: NOW }) }, items: [{ shortage: { recoveryPoItemId: 9n } }] },
        ],
      },
    ]);
    scans.mockResolvedValue(new Map([['5', { scannedQty: 120, orderedQty: 500 }]]));
    const [item] = await loadSmtLogiBoard();
    expect(states(item)).toEqual([
      ['pcb', 'order', 'customs'],
      ['parts', 'order', 'purchased'],
      ['parts', 'customer', 'customer_waiting'],
      ['stencil', 'order', 'not_ordered'],
    ]);
    expect(item?.rows[0]?.legs).toEqual([expect.objectContaining({ poId: 32, partnerName: '재발주 협력사' })]);
    expect(item?.rows[1]?.legs.map((leg) => [leg.partnerName, leg.state, leg.itemCount, leg.scan])).toEqual([
      ['Mouser', 'purchased', 2, { scanned: 120, ordered: 500 }],
      ['협력2', 'received', 1, null],
    ]);
    expect(item?.rows[2]).toMatchObject({ customerLines: 4, refId: null });
    expect(item?.bucket).toBe('todo');
    expect((db.spPcbShipmentPo.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ poId: { in: [32n] }, shipment: { receiverKind: 'admin' } });
  });

  it('적어 둔 메탈마스크는 Case 보다 앞서고, Case 로 가는 길은 남는다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'stencil', refId: 22n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['stencil', 'smt'])]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 22n }]);
    db.spSmtSupplied.findMany.mockResolvedValue([event('pcb', 'received'), event('stencil', 'waived')]);
    const [item] = await loadSmtLogiBoard();
    expect(states(item)).toEqual([['pcb', 'customer', 'customer_received'], ['parts', 'customer', 'customer_waiting'], ['stencil', 'order', 'waived']]);
    expect(item?.rows[2]).toMatchObject({ refId: 22, record: { by: 'admin', note: '메모' } });
    expect(item?.bucket).toBe('doing');
  });

  it('배송한 의뢰에서는 늦은 자재를 말하지 않는다', async () => {
    payments.mockResolvedValue([payment(1, '배송')]);
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'pcb', refId: 21n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb'])]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n }]);
    db.spPcbPo.findMany.mockResolvedValue([{ id: 31n, specId: 21n, status: 'produced', deliveryDate: new Date('2026-12-01T00:00:00Z'), partner: { name: '협력1' } }]);
    const [item] = await loadSmtLogiBoard();
    expect(item).toMatchObject({ bucket: 'closed', rows: [{ late: false, legs: [{ late: false }] }] });
  });

  it('의뢰 하나만, 이미 읽은 주문 · 결제 큐를 넘기면 다시 읽지 않는다', async () => {
    const items = await loadSmtLogiBoard({ payments: [payment(1), payment(2)], orderRowId: 1 });
    expect(items.map((entry) => entry.orderRowId)).toEqual([1]);
    expect(payments).not.toHaveBeenCalled();
    expect(await loadSmtLogiBoard({ orderRowId: 9 })).toEqual([]);
  });
});
