import type { AdminSmtPaymentItemType, AdminSmtPoBoardItemType, AdminSmtPoRowType, SmtPoRowState } from '@sp/api-contract';
import { SMT_PO_ROW_STATES, SMT_PO_STATE_TURNS, smtPoRowTurn } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmtBomPoFact, SmtPcbPoFact, SmtPcbWorkFact } from './smartsmt-po-board';

// SMT 「발주·EQ」의 「전체」(docs/SMARTSMT_INTEGRATION.md §20) — 의뢰 하나를 PCB · 부품 · 메탈마스크 줄로 묶는다. DB 는 흉내다.
const { db, payments, pcbWork } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findMany: vi.fn() },
    spSmtSupplied: { findMany: vi.fn() },
    spSmtEq: { findMany: vi.fn() },
    spSmtQuote: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    spOrderSpec: { findMany: vi.fn() },
    spPcbRfq: { findMany: vi.fn() },
    spPcbPo: { findMany: vi.fn() },
    spPcbShipmentPo: { findMany: vi.fn() },
    spBomQuote: { findMany: vi.fn() },
  },
  payments: vi.fn(),
  pcbWork: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./pcb-po', () => ({ loadAdminPcbPoWorkItems: pcbWork }));
vi.mock('./smartsmt-payments', () => ({ loadSmtPaymentItems: payments }));
vi.mock('./smartsmt-assembly', () => ({ loadSmtQueueStates: vi.fn() }));

const { compareSmtBoardItems: compareSmtPoItems } = await import('./smartsmt-board-base');
const { countSmtPoBoard, isSmtPoInTab, loadSmtPoBoard, matchesSmtPoSearch, partsRowOf, pcbRowOf, smtPoBucketOf } =
  await import('./smartsmt-po-board');

const TODAY = '2026-12-15';
const po = (status: string, over: Partial<SmtPcbPoFact> = {}): SmtPcbPoFact => ({
  status,
  partnerName: '협력1',
  krwAmount: 130_000,
  deliveryDate: new Date('2026-12-19T15:00:00Z'), // 한국 날짜로 12-20
  shipment: null,
  ...over,
});
const work = (over: Partial<SmtPcbWorkFact> = {}): SmtPcbWorkFact => ({ adminTurn: false, eqReview: null, eqAi: null, rejectedAt: null, reopenedAt: null, ...over });
const bomPo = (over: Partial<SmtBomPoFact> = {}): SmtBomPoFact => ({
  status: 'issued',
  partnerName: 'DigiKey',
  supplier: true,
  totalAmount: 1000,
  shipped: false,
  received: false,
  openShortage: false,
  ...over,
});
const stateOf = (row: AdminSmtPoRowType): SmtPoRowState => row.state;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PCB · 메탈마스크 줄', () => {
  it('발주 전 — 견적요청 · 회신 · 선정이 어디까지 왔는가', () => {
    const of = (...statuses: string[]) => pcbRowOf('pcb', 21, statuses.map((status) => ({ status })), null, null, TODAY);
    expect(of()).toMatchObject({ state: 'rfq_none', rfq: { sent: 0, replied: 0 }, refId: 21, partnerName: null, amount: null });
    expect(of('requested', 'requested')).toMatchObject({ state: 'rfq_waiting', rfq: { sent: 2, replied: 0 } });
    expect(of('quoted', 'requested')).toMatchObject({ state: 'rfq_select', rfq: { sent: 2, replied: 1 } });
    expect(of('selected', 'unselected')).toMatchObject({ state: 'po_ready', rfq: { sent: 2, replied: 2 } });
  });

  it('발주 뒤 — EQ 는 관리자 차례와 고객 회신 대기를 가른다', () => {
    expect(stateOf(pcbRowOf('pcb', 1, [], po('issued'), work(), TODAY))).toBe('po_waiting');
    expect(stateOf(pcbRowOf('pcb', 1, [], po('eq_requested'), work({ adminTurn: true }), TODAY))).toBe('eq_approve');
    expect(stateOf(pcbRowOf('pcb', 1, [], po('eq_requested'), work(), TODAY))).toBe('eq_customer');
    // 워크큐 줄을 못 찾았으면 숨기지 않고 관리자가 보게 한다.
    expect(stateOf(pcbRowOf('pcb', 1, [], po('eq_requested'), null, TODAY))).toBe('eq_approve');
    expect(pcbRowOf('stencil', 1, [], po('eq_done'), work(), TODAY)).toMatchObject({ kind: 'stencil', state: 'producing', eqApproved: true });
    expect(pcbRowOf('pcb', 1, [], po('producing'), work(), TODAY)).toMatchObject({ state: 'producing', eqApproved: true, partnerName: '협력1', partnerCount: 1, amount: 130_000 });
  });

  it('생산을 마친 뒤 — 물건이 어디 있는가', () => {
    expect(stateOf(pcbRowOf('pcb', 1, [], po('produced'), null, TODAY))).toBe('ordered');
    expect(stateOf(pcbRowOf('pcb', 1, [], po('produced', { shipment: { status: 'preparing', receivedAt: null } }), null, TODAY))).toBe('ordered');
    expect(stateOf(pcbRowOf('pcb', 1, [], po('produced', { shipment: { status: 'shipped', receivedAt: null } }), null, TODAY))).toBe('shipping');
    expect(stateOf(pcbRowOf('pcb', 1, [], po('produced', { shipment: { status: 'done', receivedAt: new Date() } }), null, TODAY))).toBe('received');
  });

  it('되돌아온 까닭은 발주 접수일 때만 — 추가 EQ 가 반려보다 앞선다', () => {
    const rejected = work({ rejectedAt: '2026-12-10T00:00:00.000Z' });
    expect(pcbRowOf('pcb', 1, [], po('issued'), rejected, TODAY).rework).toBe('reject');
    expect(pcbRowOf('pcb', 1, [], po('issued'), work({ rejectedAt: '2026-12-10T00:00:00.000Z', reopenedAt: '2026-12-11T00:00:00.000Z' }), TODAY).rework).toBe('reopen');
    expect(pcbRowOf('pcb', 1, [], po('eq_requested'), rejected, TODAY).rework).toBeNull();
  });

  it('납기 초과 — 한국 날짜로 견주고, 생산을 마쳤으면 늦은 것이 아니다', () => {
    const of = (status: string, today: string) => pcbRowOf('pcb', 1, [], po(status), null, today).overdue;
    expect(of('producing', '2026-12-20')).toBe(false);
    expect(of('producing', '2026-12-21')).toBe(true);
    expect(of('produced', '2026-12-21')).toBe(false);
  });
});

describe('부품 줄', () => {
  it('발주서가 없으면 발주 전', () => {
    expect(partsRowOf(1800, [])).toMatchObject({ kind: 'parts', state: 'po_ready', refId: 1800, purchase: null, amount: null, partnerCount: 0 });
  });

  it('발주서가 여럿이면 큰 곳의 이름 · 곳 수 · 합계로 줄이고, 구매 확인이 남은 수를 말한다', () => {
    const row = partsRowOf(1800, [
      bomPo({ partnerName: 'UniKeyIC', totalAmount: 11_687 }),
      bomPo({ partnerName: 'DigiKey', totalAmount: 432_620, status: 'confirmed' }),
      bomPo({ partnerName: 'Mouser', totalAmount: 145_395 }),
    ]);
    expect(row).toMatchObject({ state: 'purchase', partnerName: 'DigiKey', partnerCount: 3, amount: 589_702, purchase: { done: 1, total: 3 } });
  });

  it('사람 협력사의 확인은 협력사 차례다 — 구매 확인으로 세지 않는다', () => {
    const row = partsRowOf(1800, [bomPo({ supplier: false, partnerName: '협력2' })]);
    expect(row).toMatchObject({ state: 'po_waiting', purchase: null });
    expect(smtPoRowTurn(row)).toBe('waiting');
  });

  it('구매 뒤 — 오는 중 · 입고 · 부족분', () => {
    const done = { status: 'confirmed' } as const;
    expect(stateOf(partsRowOf(1, [bomPo(done), bomPo(done)]))).toBe('ordered');
    expect(stateOf(partsRowOf(1, [bomPo({ ...done, shipped: true }), bomPo(done)]))).toBe('shipping');
    expect(stateOf(partsRowOf(1, [bomPo({ ...done, shipped: true, received: true })]))).toBe('received');
    // 모자란 부품의 대체 발주가 남았으면 들어온 것이 있어도 할 일이다(조립 게이트와 같은 판정).
    expect(stateOf(partsRowOf(1, [bomPo({ ...done, shipped: true, received: true, openShortage: true })]))).toBe('shortage');
  });
});

describe('칸 · 정렬 · 찾기', () => {
  const row = (state: SmtPoRowState, confirms = { requested: 0, answered: 0 }): AdminSmtPoRowType => ({ ...partsRowOf(1, []), state, confirms });
  const item = (orderRowId: number, over: Partial<AdminSmtPoBoardItemType> = {}): AdminSmtPoBoardItemType => ({
    orderRowId,
    orderId: `o${String(orderRowId)}`,
    title: `의뢰 ${String(orderRowId)}`,
    quoteRowId: null,
    odId: `OD${String(orderRowId)}`,
    odStatus: '입금',
    orderedAt: '2026-12-05 10:00:00',
    mbId: 'kim',
    customerName: '김고객',
    dueOn: null,
    bucket: 'todo',
    rows: [row('po_ready')],
    ...over,
  });

  it('모든 상태에 차례가 있다', () => {
    expect(Object.keys(SMT_PO_STATE_TURNS).sort()).toEqual([...SMT_PO_ROW_STATES].sort());
  });

  it('한 줄이라도 관리자 차례면 할 일, 아니면 기다림, 다 끝났으면 발주 끝 — 배송했으면 어느 칸에도 없다', () => {
    expect(smtPoBucketOf('입금', [row('received'), row('no_case')])).toBe('todo');
    expect(smtPoBucketOf('준비', [row('received'), row('producing')])).toBe('doing');
    expect(smtPoBucketOf('준비', [row('received'), row('shipping'), row('waived'), row('customer_waiting')])).toBe('ordered');
    expect(smtPoBucketOf('배송', [row('no_case')])).toBe('closed');
    expect(smtPoBucketOf('완료', [row('no_case')])).toBe('closed');
  });

  it('고객 확인 요청 — 회신이 왔으면 할 일, 기다리는 중이면 발주가 끝났어도 진행 중', () => {
    expect(smtPoBucketOf('입금', [row('received', { requested: 0, answered: 1 })])).toBe('todo');
    expect(smtPoBucketOf('입금', [row('received', { requested: 1, answered: 0 })])).toBe('doing');
  });

  it('희망 납기가 빠른 것부터, 납기 없는 것은 먼저 주문한 순, 배송한 것은 맨 뒤에 최근 것부터', () => {
    const sorted = [
      item(1, { bucket: 'closed', orderedAt: '2026-12-01 10:00:00', dueOn: '2026-12-01' }),
      item(2, { orderedAt: '2026-12-07 10:00:00' }),
      item(3, { orderedAt: '2026-12-06 10:00:00' }),
      item(4, { dueOn: '2026-12-31' }),
      item(5, { dueOn: '2026-12-17' }),
      item(6, { bucket: 'closed', orderedAt: '2026-12-09 10:00:00' }),
    ].sort(compareSmtPoItems);
    expect(sorted.map((entry) => entry.orderRowId)).toEqual([5, 4, 3, 2, 6, 1]);
  });

  it('칸마다 의뢰를 센다 — 배송한 의뢰는 전체에만', () => {
    const items = [item(1), item(2, { bucket: 'doing' }), item(3, { bucket: 'ordered' }), item(4, { bucket: 'closed' })];
    expect(countSmtPoBoard(items)).toEqual({ todo: 1, doing: 1, ordered: 1, all: 4 });
    expect(items.filter((entry) => isSmtPoInTab(entry, 'all'))).toHaveLength(4);
    expect(items.filter((entry) => isSmtPoInTab(entry, 'ordered')).map((entry) => entry.orderRowId)).toEqual([3]);
  });

  it('의뢰 · 고객 · 주문번호 · 업체로 찾는다(대소문자 무시)', () => {
    const target = item(7, { title: 'MULTI_MAIN', rows: [{ ...row('purchase'), partnerName: 'DigiKey' }] });
    for (const q of ['', '  ', 'multi', 'O7', '김고객', 'KIM', 'od7', 'digikey']) expect(matchesSmtPoSearch(target, q), q).toBe(true);
    expect(matchesSmtPoSearch(target, 'mouser')).toBe(false);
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
  const quote = (id: bigint, processes: string[] | null, over: Record<string, unknown> = {}) => ({ id, processes, suppliedPartLines: 0, dueOn: null, ...over });

  beforeEach(() => {
    payments.mockResolvedValue([payment(1)]);
    pcbWork.mockResolvedValue([]);
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb', 'stencil', 'parts', 'smt'])]);
    for (const table of [db.spSmtSupplied, db.spSmtEq, db.spOrderSpec, db.spPcbRfq, db.spPcbPo, db.spPcbShipmentPo, db.spBomQuote]) table.findMany.mockResolvedValue([]);
  });
  const kinds = (item: AdminSmtPoBoardItemType | undefined) => item?.rows.map((row) => [row.kind, row.state]);

  it('결제된 의뢰가 없으면 아무것도 읽지 않는다', async () => {
    payments.mockResolvedValue([{ ...payment(1), odStatus: '취소' }]);
    expect(await loadSmtPoBoard()).toEqual([]);
    expect(db.spSmtOrder.findMany).not.toHaveBeenCalled();
  });

  it('시켰는데 Case 가 없으면 그것도 할 일로 선다 — 견적서 순서(PCB · 부품 · 메탈마스크)', async () => {
    const [item] = await loadSmtPoBoard();
    expect(kinds(item)).toEqual([['pcb', 'no_case'], ['parts', 'no_case'], ['stencil', 'no_case']]);
    expect(item).toMatchObject({ orderRowId: 1, odId: 'OD1', quoteRowId: 10, bucket: 'todo' });
  });

  it('트랙을 읽어 줄을 채운다 — 최신 회차 발주서 · 관리자가 받는 선적 · 부품 발주서 · 희망 납기', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'pcb', refId: 21n }, { kind: 'stencil', refId: 22n }, { kind: 'parts', refId: 18n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb', 'stencil', 'parts', 'smt'], { dueOn: '2026-12-17', suppliedPartLines: 4 })]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n }, { id: 22n }]);
    db.spPcbRfq.findMany.mockResolvedValue([{ specId: 22n, status: 'requested' }]);
    db.spPcbPo.findMany.mockResolvedValue([
      { id: 32n, specId: 21n, status: 'produced', krwAmount: 5000, deliveryDate: null, partner: { name: '재발주 협력사' } },
      { id: 31n, specId: 21n, status: 'issued', krwAmount: 4000, deliveryDate: null, partner: { name: '원발주 협력사' } },
    ]);
    db.spPcbShipmentPo.findMany.mockResolvedValue([{ poId: 32n, shipment: { status: 'done', receivedAt: new Date() } }]);
    db.spBomQuote.findMany.mockResolvedValue([
      {
        id: 18n,
        pos: [
          { status: 'issued', totalAmount: 100, partner: { name: 'Mouser', supplierCode: 'mouser' }, shipmentLink: null, items: [] },
          { status: 'confirmed', totalAmount: 300, partner: { name: '협력2', supplierCode: null }, shipmentLink: null, items: [] },
        ],
      },
    ]);
    const [item] = await loadSmtPoBoard();
    expect(kinds(item)).toEqual([['pcb', 'received'], ['parts', 'purchase'], ['stencil', 'rfq_waiting']]);
    expect(item?.rows[0]).toMatchObject({ refId: 21, partnerName: '재발주 협력사', amount: 5000 });
    expect(item?.rows[1]).toMatchObject({ refId: 18, partnerName: '협력2', partnerCount: 2, amount: 400, purchase: { done: 0, total: 1 }, customerLines: 4 });
    expect(item?.dueOn).toBe('2026-12-17');
    expect((db.spPcbShipmentPo.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ poId: { in: [32n] }, shipment: { receiverKind: 'admin' } });
  });

  it('지워진 Case 는 없는 것이다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'pcb', refId: 21n }, { kind: 'parts', refId: 18n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb', 'parts'])]);
    expect(kinds((await loadSmtPoBoard())[0])).toEqual([['pcb', 'no_case'], ['parts', 'no_case']]);
  });

  it('시키지 않은 자재는 고객이 보내고, 시킨 메탈마스크를 받지 않기로 적었으면 할 일이 아니다', async () => {
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['stencil', 'smt'])]);
    const event = (kind: string, action: string) => ({ orderRefId: 1n, kind, action, note: null, actor: 'admin', createdAt: new Date() });
    db.spSmtSupplied.findMany.mockResolvedValue([event('pcb', 'received'), event('stencil', 'waived')]);
    const [item] = await loadSmtPoBoard();
    expect(kinds(item)).toEqual([['pcb', 'customer_received'], ['parts', 'customer_waiting'], ['stencil', 'waived']]);
    expect(item?.bucket).toBe('ordered');
  });

  it('Case 없는 PCB — 입고 확인 · 받지 않음으로 적으면 할 일이 아니다. Case 가 있으면 그 Case 가 말한다(§34.4)', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'pcb', refId: 21n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb'])]);
    for (const [action, state] of [['received', 'received'], ['waived', 'waived'], ['undone', 'no_case']] as const) {
      db.spSmtSupplied.findMany.mockResolvedValue([{ orderRefId: 1n, kind: 'pcb', action, note: null, actor: 'admin', createdAt: new Date() }]);
      const [item] = await loadSmtPoBoard();
      expect(kinds(item)).toEqual([['pcb', state]]);
      expect(item?.bucket).toBe(state === 'no_case' ? 'todo' : 'ordered');
    }
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n }]);
    db.spSmtSupplied.findMany.mockResolvedValue([{ orderRefId: 1n, kind: 'pcb', action: 'received', note: null, actor: 'admin', createdAt: new Date() }]);
    expect(kinds((await loadSmtPoBoard())[0])).toEqual([['pcb', 'rfq_none']]);
  });

  it('조립도 시키지 않은 공정은 줄이 없다', async () => {
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb'])]);
    expect(kinds((await loadSmtPoBoard())[0])).toEqual([['pcb', 'no_case']]);
  });

  it('고객 확인 요청 — 부품은 부품 줄에, 조립은 줄을 하나 더 세운다', async () => {
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['parts', 'pcb'])]);
    db.spSmtEq.findMany.mockResolvedValue([
      { orderRefId: 1n, topic: 'parts', status: 'requested' },
      { orderRefId: 1n, topic: 'assembly', status: 'answered' },
      { orderRefId: 1n, topic: 'assembly', status: 'requested' },
    ]);
    const [item] = await loadSmtPoBoard();
    expect(kinds(item)).toEqual([['pcb', 'no_case'], ['parts', 'no_case'], ['smt', 'confirm_answered']]);
    expect(item?.rows.map((row) => row.confirms)).toEqual([{ requested: 0, answered: 0 }, { requested: 1, answered: 0 }, { requested: 1, answered: 1 }]);
  });

  it('같은 스펙에 워크큐 줄이 여럿이면 최신 회차를, 같은 회차면 관리자 차례를 본다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order(1n, [{ kind: 'pcb', refId: 21n }])]);
    db.spSmtQuote.findMany.mockResolvedValue([quote(10n, ['pcb'])]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n }]);
    db.spPcbPo.findMany.mockResolvedValue([{ id: 32n, specId: 21n, status: 'eq_requested', krwAmount: 1, deliveryDate: null, partner: { name: 'MD' } }]);
    const item = (reorderRound: number, adminTurn: boolean) => ({ item: { specId: 21, reorderRound, ...work({ adminTurn }) } });
    pcbWork.mockResolvedValue([item(0, true), item(1, false)]);
    expect(kinds((await loadSmtPoBoard())[0])).toEqual([['pcb', 'eq_customer']]);
    pcbWork.mockResolvedValue([item(1, false), item(1, true)]);
    expect(kinds((await loadSmtPoBoard())[0])).toEqual([['pcb', 'eq_approve']]);
  });

  it('의뢰 하나만 달라고 하면 그것만 만든다(SMT 상세, §21)', async () => {
    payments.mockResolvedValue([payment(1), payment(2)]);
    expect((await loadSmtPoBoard({ orderRowId: 1 })).map((item) => item.orderRowId)).toEqual([1]);
    expect((db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ id: { in: [1n] } });
    expect(await loadSmtPoBoard({ orderRowId: 9 })).toEqual([]);
  });

  it('이미 읽은 것을 넘기면 다시 읽지 않는다', async () => {
    await loadSmtPoBoard({ payments: [payment(1)], pcbWork: [] });
    expect(payments).not.toHaveBeenCalled();
    expect(pcbWork).not.toHaveBeenCalled();
  });
});
