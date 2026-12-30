import type { FastifyBaseLogger } from 'fastify';
import type { AdminSmtShopOrderType, AdminSmtSuppliedType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';
import type { SmtMaterialRow } from './smartsmt-materials';
import type * as SmtSupplied from './smartsmt-supplied';

// SMT 생산 단계 · 고객 진행 · 배송 게이트(docs §13.7 · §23). DB · 자재 판정 · 주문 상태는 흉내다.
const { db, materialsOf, suppliedOf, shopOrders, cartRows, deliveries, workLines } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    spSmtInspection: { findMany: vi.fn() },
    spSmtQuote: { findUnique: vi.fn() },
    spSmtEq: { count: vi.fn(), findMany: vi.fn() },
    spSmtSupplied: { create: vi.fn() },
    spPcbPo: { count: vi.fn() },
  },
  materialsOf: vi.fn(),
  suppliedOf: vi.fn(),
  shopOrders: vi.fn(),
  cartRows: vi.fn(),
  deliveries: vi.fn(),
  workLines: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getCartRowsByOdId: cartRows }));
// 자재 판정은 lib/smartsmt-materials.test.ts 가 본다.
vi.mock('./smartsmt-materials', () => ({
  loadSmtMaterials: materialsOf,
  requestedSmtKinds: (processes: unknown): string[] =>
    Array.isArray(processes) ? (processes as string[]).filter((kind) => kind !== 'smt') : ['pcb', 'stencil', 'parts'],
}));
vi.mock('./smartsmt-shop-order', () => ({ loadSmtShopOrders: shopOrders, smtOrderBlockReason: vi.fn() }));
// 사급 자재의 판정은 lib/smartsmt-supplied.test.ts 가 본다.
vi.mock('./smartsmt-supplied', async (original) => ({ ...(await original<typeof SmtSupplied>()), loadSmtSupplied: suppliedOf }));
vi.mock('./smartsmt-delivery', () => ({ loadSmtDeliveries: deliveries }));
// 작업지시서의 줄과 확인 세기는 lib/smartsmt-work-order.test.ts 가 본다.
vi.mock('./smartsmt-work-order', () => ({ loadSmtWorkLines: workLines }));

const {
  listSmtProgressForLines,
  loadSmtAssembly,
  loadSmtOrderShipping,
  loadSmtOrderShippingReadiness,
  loadSmtProgressByOrderIds,
  loadSmtQueueStates,
  moveSmtAssembly,
  readSmtAssemblyHistory,
  recordSmtShipping,
  recordSmtSupplied,
  resolveSmtProgress,
  smtAssemblyStageOf,
} = await import('./smartsmt-assembly');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;

const order = (over: Record<string, unknown> = {}) => ({
  id: 7n,
  orderId: 'O-1',
  title: '의뢰 1',
  ctId: 501,
  orderedQuoteId: 70n,
  latestQuoteId: 71n,
  assemblyStatus: null as string | null,
  assemblyHistory: null as unknown,
  parts: [{ kind: 'pcb', refId: 21n }, { kind: 'parts', refId: 88n }],
  latestQuote: { files: null },
  ...over,
});
const shop = (over: Partial<AdminSmtShopOrderType> = {}): AdminSmtShopOrderType => ({
  state: 'ordered',
  quoteRowId: 70,
  ctId: 501,
  odId: '2026120512345678',
  odStatus: '입금',
  isPaid: true,
  locked: true,
  ...over,
});
const material = (kind: SmtMaterialRow['kind'], received: boolean, shortLabel = received ? '입고 완료' : '생산 중'): SmtMaterialRow => ({
  kind,
  refId: 1n,
  received,
  shortLabel,
});
const setShop = (value: AdminSmtShopOrderType | null): void => {
  shopOrders.mockResolvedValue(value === null ? new Map() : new Map([[7n, value]]));
};
const ALL_IN = [material('pcb', true), material('parts', true)];
const sent = (kind: AdminSmtSuppliedType['kind'], status: AdminSmtSuppliedType['status'], over: Partial<AdminSmtSuppliedType> = {}): AdminSmtSuppliedType => ({
  kind,
  reason: 'not_ordered',
  lines: null,
  status,
  at: status === 'waiting' ? null : '2026-12-05T01:00:00.000Z',
  by: status === 'waiting' ? null : 'admin',
  note: null,
  tracked: false,
  waivable: status === 'waiting',
  ...over,
});
/** 작업지시서를 어디까지 확인했나 — 47줄 가운데. */
const checked = (done: number) => ({ progress: { done, total: 47, unordered: 0, short: 0, noted: 0 } });
const QUOTE = { id: 70n, processes: ['pcb', 'parts', 'smt'], suppliedPartLines: 0, quantity: 20, dueOn: '2026-12-20' };
/** 조립을 시키지 않은 의뢰 — PCB 만. */
const PCB_ONLY = { ...QUOTE, processes: ['pcb'] };

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.findUnique.mockResolvedValue(order());
  db.spSmtOrder.findMany.mockResolvedValue([]);
  db.spSmtOrder.updateMany.mockResolvedValue({ count: 1 });
  db.spSmtQuote.findUnique.mockResolvedValue(QUOTE);
  db.spSmtOrder.update.mockResolvedValue({});
  db.spSmtInspection.findMany.mockResolvedValue([]);
  db.spSmtEq.count.mockResolvedValue(0);
  db.spSmtEq.findMany.mockResolvedValue([]);
  db.spSmtSupplied.create.mockResolvedValue({});
  db.spPcbPo.count.mockResolvedValue(0);
  materialsOf.mockResolvedValue(ALL_IN);
  suppliedOf.mockResolvedValue([]);
  setShop(shop());
  cartRows.mockResolvedValue([]);
  deliveries.mockResolvedValue(new Map());
  workLines.mockResolvedValue(checked(47));
});

describe('고객에게 보이는 진행', () => {
  it('조립 전에는 자재가 말한다 — 덜 들어온 파트를 한 줄로(Case 없는 메탈마스크도 파트 순서로, §19)', () => {
    const stencil = sent('stencil', 'waiting', { reason: 'in_house' });
    expect(resolveSmtProgress('none', [material('pcb', false, '생산 중'), material('parts', true)], [stencil])).toEqual({
      stage: 'smt_materials',
      label: '자재 준비 중 — PCB 생산 중 · 메탈마스크 준비 중 · 부품 입고 완료',
      shortLabel: '자재 준비',
      partial: true,
    });
    expect(resolveSmtProgress('none', [material('pcb', false)]).partial).toBe(false);
  });

  it('협력 Case 가 있는 메탈마스크 — 그 Case 의 진행이 말한다. 기록 줄은 겹쳐 싣지 않는다 (§19)', () => {
    const tracked = sent('stencil', 'waiting', { reason: 'in_house', tracked: true });
    expect(resolveSmtProgress('none', [material('pcb', true), material('stencil', false, '확인 중')], [tracked])).toMatchObject({
      stage: 'smt_materials',
      label: '자재 준비 중 — PCB 입고 완료 · 메탈마스크 확인 중',
    });
    expect(resolveSmtProgress('none', [material('pcb', true), material('stencil', true)], [tracked])).toMatchObject({ stage: 'smt_materials_ready' });
  });

  it('Case 없는 메탈마스크 — 사급이 아니라 우리 자재로 말한다. 받지 않기로 하면 싣지 않는다 (§19)', () => {
    const stencil = (status: AdminSmtSuppliedType['status']) => sent('stencil', status, { reason: 'in_house' });
    expect(resolveSmtProgress('none', [], [stencil('waiting')])).toMatchObject({ stage: 'smt_materials', label: '자재 준비 중 — 메탈마스크 준비 중', partial: false });
    expect(resolveSmtProgress('none', [material('pcb', true)], [stencil('received')])).toMatchObject({ stage: 'smt_materials_ready', label: '자재 입고 완료 — 조립 대기' });
    expect(resolveSmtProgress('none', [material('pcb', true)], [stencil('waived')])).toMatchObject({ stage: 'smt_materials_ready', shortLabel: '자재 입고 완료' });
    // 사급과 섞인다 — 메탈마스크는 "보내 주실 자재"에 들지 않는다.
    expect(resolveSmtProgress('none', [], [stencil('received'), sent('parts', 'waiting')])).toMatchObject({
      label: '자재 준비 중 — 메탈마스크 입고 완료 · 보내 주실 자재(부품) 입고 대기',
      partial: true,
    });
  });

  it('모두 들어오면 조립 대기 — 시킨 파트가 없으면 입고를 말하지 않는다', () => {
    expect(resolveSmtProgress('none', ALL_IN)).toMatchObject({ stage: 'smt_materials_ready', label: '자재 입고 완료 — 조립 대기', shortLabel: '자재 입고 완료' });
    expect(resolveSmtProgress('none', [])).toMatchObject({ stage: 'smt_materials_ready', label: '조립 준비 중', shortLabel: '조립 준비' });
  });

  it('사급 자재 — 보내 주실 자재를 기다린다고 말하고, 받지 않기로 한 것은 싣지 않는다 (§13.13)', () => {
    // 조립만 시킨 의뢰: 고객이 PCB · 부품을 보낸다.
    expect(resolveSmtProgress('none', [], [sent('pcb', 'waiting'), sent('parts', 'received')])).toEqual({
      stage: 'smt_materials',
      label: '자재 준비 중 — 보내 주신 자재(부품) 입고 완료 · 보내 주실 자재(PCB) 입고 대기',
      shortLabel: '자재 준비',
      partial: true,
    });
    // 시킨 파트와 섞인다 — 둘 다 들어와야 입고 완료.
    expect(resolveSmtProgress('none', [material('pcb', true)], [sent('parts', 'waiting')])).toMatchObject({
      stage: 'smt_materials',
      label: '자재 준비 중 — PCB 입고 완료 · 보내 주실 자재(부품) 입고 대기',
      partial: true,
    });
    expect(resolveSmtProgress('none', [material('pcb', true)], [sent('parts', 'received')])).toMatchObject({ stage: 'smt_materials_ready', shortLabel: '자재 입고 완료' });
    expect(resolveSmtProgress('none', [], [sent('pcb', 'received')])).toMatchObject({ stage: 'smt_materials_ready', label: '자재 입고 완료 — 조립 대기' });
    expect(resolveSmtProgress('none', [], [sent('pcb', 'waiting'), sent('stencil', 'waiting'), sent('parts', 'waiting')]).label).toBe(
      '자재 준비 중 — 보내 주실 자재(PCB · 메탈마스크 · 부품) 입고 대기',
    );
    // 받지 않음 — 그 자재는 없는 것으로 본다.
    expect(resolveSmtProgress('none', [material('pcb', true)], [sent('stencil', 'waived')])).toMatchObject({ stage: 'smt_materials_ready', shortLabel: '자재 입고 완료' });
    expect(resolveSmtProgress('none', [], [sent('stencil', 'waived')])).toMatchObject({ stage: 'smt_materials_ready', label: '조립 준비 중' });
  });

  it('키팅은 우리 안의 준비다 — 고객에게는 그대로 자재가 말한다 (§23)', () => {
    expect(resolveSmtProgress('kitting', ALL_IN)).toEqual(resolveSmtProgress('none', ALL_IN));
    expect(resolveSmtProgress('kitting', [material('pcb', false)])).toMatchObject({ stage: 'smt_materials', label: '자재 준비 중 — PCB 생산 중' });
  });

  it('조립을 시키지 않은 의뢰 — 시킨 것이 들어오면 배송 준비라고 말한다 (§23)', () => {
    expect(resolveSmtProgress('none', [material('pcb', false)], [], false)).toMatchObject({ stage: 'smt_materials' });
    const ready = { stage: 'smt_materials_ready', label: '입고 완료 — 배송 준비 중', shortLabel: '배송 준비', partial: false };
    expect(resolveSmtProgress('none', [material('pcb', true)], [], false)).toEqual(ready);
    expect(resolveSmtProgress('none', [], [sent('stencil', 'waived', { reason: 'in_house' })], false)).toEqual(ready);
  });

  it('SMT 작업을 시작했으면 생산 단계가 말한다 — 자재가 덜 들어왔어도(강제 시작)', () => {
    const late = [material('pcb', false)];
    expect(resolveSmtProgress('assembling', late)).toMatchObject({ stage: 'smt_assembling', shortLabel: '조립 중' });
    expect(resolveSmtProgress('inspecting', late)).toMatchObject({ stage: 'smt_inspecting', shortLabel: '검사 중' });
    expect(resolveSmtProgress('done', late)).toMatchObject({ stage: 'smt_assembled', label: '조립 완료 — 배송 준비 중', shortLabel: '조립 완료' });
  });

  it('카트 줄 → 진행 항목 — 주인의 의뢰만, 취소된 줄은 내지 않는다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'assembling', title: null })]);
    const items = await listSmtProgressForLines(
      [{ ctId: 501, ctStatus: '입금' }, { ctId: 502, ctStatus: '취소' }],
      'hong123',
    );
    expect((db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ ctId: { in: [501] }, ownerMbId: 'hong123' });
    expect(items).toEqual([
      {
        track: 'smt',
        refId: '7',
        ctId: 501,
        // 이름이 없으면 주문 번호.
        projectName: 'O-1',
        reorderRound: 0,
        stage: 'smt_assembling',
        label: 'SMT 조립 중',
        shortLabel: '조립 중',
        partial: false,
        coordFile: null,
        noAssembly: false,
      },
    ]);
    // 시킨 파트는 주문한 견적의 공정으로 본다.
    expect(db.spSmtQuote.findUnique).toHaveBeenCalledWith({ where: { id: 70n }, select: { id: true, processes: true, metalMaskSupply: true, partsCustomerAll: true, suppliedPartLines: true, quantity: true, dueOn: true } });
    expect(materialsOf).toHaveBeenCalledWith(['pcb', 'parts'], order().parts);
    // 사급 자재도 같은 견적으로 본다.
    expect(suppliedOf).toHaveBeenCalledWith(7n, QUOTE, { stencil: null, pcb: true });
  });

  it('관리자는 주인 대조 없이 읽는다 — 줄이 없으면 DB 를 부르지 않는다', async () => {
    await listSmtProgressForLines([{ ctId: 501, ctStatus: '입금' }], null);
    expect((db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ ctId: { in: [501] } });
    db.spSmtOrder.findMany.mockClear();
    expect(await listSmtProgressForLines([{ ctId: 502, ctStatus: '반품' }], 'hong123')).toEqual([]);
    expect(db.spSmtOrder.findMany).not.toHaveBeenCalled();
  });

  it('의뢰 행 번호로도 읽는다(관리자 주문 · 결제 큐)', async () => {
    expect((await loadSmtProgressByOrderIds([])).size).toBe(0);
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'done' })]);
    const map = await loadSmtProgressByOrderIds([7n, 7n]);
    expect((db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ id: { in: [7n] } });
    expect(map.get(7n)?.shortLabel).toBe('조립 완료');
  });
});

describe('생산 카드', () => {
  it('주문되지 않은 의뢰 · 없는 의뢰에는 생산이 없다', async () => {
    setShop(shop({ state: 'cart', odId: null, odStatus: null, isPaid: false, locked: false }));
    expect(await loadSmtAssembly(7n)).toBeNull();
    setShop(shop({ state: 'none', ctId: null, odId: null, odStatus: null, isPaid: false, locked: false }));
    expect(await loadSmtAssembly(7n)).toBeNull();
    setShop(null);
    expect(await loadSmtAssembly(7n)).toBeNull();
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await loadSmtAssembly(7n)).toBeNull();
  });

  it('결제된 의뢰 — 자재가 다 들어왔으면 생산을 시작할 수 있다', async () => {
    const delivery = { recipientName: '홍길동', recipientTel: '010', address: '서울', company: null, invoiceNo: null, shippedAt: null };
    deliveries.mockResolvedValue(new Map([['2026120512345678', delivery]]));
    expect(await loadSmtAssembly(7n)).toEqual({
      stage: 'none',
      assembled: true,
      arrived: 2,
      materialTotal: 2,
      waitingMates: [],
      delivery,
      materialsReady: true,
      waiting: [],
      supplied: [],
      waitingSupplied: [],
      openEqs: 0,
      workCheck: { done: 47, total: 47, unordered: 0, short: 0, noted: 0 },
      next: 'kitting',
      prev: null,
      blockReason: null,
      odId: '2026120512345678',
      odStatus: '입금',
      canShip: false,
      inspectionHolds: [],
      canComplete: false,
      history: [],
    });
  });

  it('덜 들어온 파트를 알린다 — 다음 단계는 그대로 준다(강제 시작은 화면이 사유를 받는다)', async () => {
    materialsOf.mockResolvedValue([material('pcb', false), material('parts', true)]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: false, arrived: 1, materialTotal: 2, waiting: ['pcb'], next: 'kitting' });
  });

  it('미입금 · 취소 · 배송 뒤에는 단계를 바꿀 수 없다', async () => {
    setShop(shop({ odStatus: '주문', isPaid: false }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ blockReason: 'NOT_PAID', next: null, prev: null });
    setShop(shop({ state: 'canceled', odStatus: '취소', isPaid: false, locked: false }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ blockReason: 'ORDER_CLOSED', next: null, canShip: false, canComplete: false });
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'done' }));
    setShop(shop({ odStatus: '배송' }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ stage: 'done', blockReason: 'ORDER_SHIPPED', next: null, prev: null, canShip: false, canComplete: true });
    setShop(shop({ odStatus: '완료' }));
    workLines.mockClear();
    // 보낸 의뢰도 자재 검수를 어디까지 했는지는 이력으로 보인다(12-19 — 배송 뒤 「작업지시서 확인」이 사라지던 것).
    expect(await loadSmtAssembly(7n)).toMatchObject({ blockReason: 'ORDER_SHIPPED', canShip: false, canComplete: false, workCheck: { done: 47, total: 47 } });
    expect(workLines).toHaveBeenCalledTimes(1);
    // 미입금 · 취소된 의뢰의 작업지시서는 세지 않는다.
    workLines.mockClear();
    setShop(shop({ odStatus: '주문', isPaid: false }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ blockReason: 'NOT_PAID', workCheck: null });
    expect(workLines).not.toHaveBeenCalled();
  });

  it('조립 검사를 마치면 고객 배송이 열린다 — 끝에서는 내릴 수만 있다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'done' }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ stage: 'done', next: null, prev: 'inspecting', canShip: true, canComplete: false });
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'inspecting' }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ next: 'done', prev: 'assembling', canShip: false });
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'kitting' }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ next: 'assembling', prev: 'none', canShip: false });
  });

  it('조립을 시키지 않은 의뢰 — 올릴 단계가 없고, 시킨 것이 다 들어오면 바로 배송할 수 있다 (§23)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(PCB_ONLY);
    workLines.mockResolvedValue(null);
    materialsOf.mockResolvedValue([material('pcb', false)]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ assembled: false, next: null, prev: null, canShip: false, arrived: 0, materialTotal: 1, workCheck: null });
    materialsOf.mockResolvedValue([material('pcb', true)]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ assembled: false, next: null, canShip: true });
    expect(await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).toEqual({ ok: false, error: 'NOT_ASSEMBLED' });
    // 결제 전이면 다 들어와도 보내지 않는다.
    setShop(shop({ odStatus: '주문', isPaid: false }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ canShip: false });
  });

  it('같은 주문의 다른 의뢰가 남았으면 배송할 수 없다 — 무엇을 기다리는지 알린다 (§23)', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'done' }));
    cartRows.mockResolvedValue([{ ctId: 501, ctStatus: '입금' }, { ctId: 502, ctStatus: '입금' }]);
    const other = { id: 8n, orderId: 'O-2', title: '의뢰 2', ctId: 502, orderedQuoteId: 80n };
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'done' }), order({ ...other, assemblyStatus: 'inspecting' })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({
      stage: 'done',
      canShip: false,
      waitingMates: [{ orderRowId: 8, orderId: 'O-2', title: '의뢰 2', quoteRowId: 80 }],
    });
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'done' }), order({ ...other, assemblyStatus: 'done' })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ canShip: true, waitingMates: [] });
    // 보낸 뒤에는 기다릴 것이 없다 — 다른 의뢰를 읽지 않는다.
    cartRows.mockClear();
    setShop(shop({ odStatus: '배송' }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ waitingMates: [], canShip: false });
    expect(cartRows).not.toHaveBeenCalled();
  });

  it('기록을 읽는다 — 깨진 줄은 버리고 모르는 단계는 조립 전으로', () => {
    expect(smtAssemblyStageOf('assembling')).toBe('assembling');
    expect(smtAssemblyStageOf('kitting')).toBe('kitting');
    expect(smtAssemblyStageOf('nope')).toBe('none');
    expect(smtAssemblyStageOf(null)).toBe('none');
    expect(
      readSmtAssemblyHistory([
        { from: 'none', to: 'assembling', at: '2026-12-05T01:00:00.000Z', by: 'admin', note: '사급 도착', forced: true },
        { from: 'assembling', to: 'nope', at: '2026-12-05T02:00:00.000Z' },
        { from: 'none', to: 'assembling' },
        'x',
        null,
      ]),
    ).toEqual([
      { from: 'none', to: 'assembling', at: '2026-12-05T01:00:00.000Z', by: 'admin', note: '사급 도착', forced: true, shipped: false, shippedHeld: null },
      { from: 'assembling', to: 'none', at: '2026-12-05T02:00:00.000Z', by: '', note: null, forced: false, shipped: false, shippedHeld: null },
    ]);
    expect(readSmtAssemblyHistory(null)).toEqual([]);
    expect(readSmtAssemblyHistory({ a: 1 })).toEqual([]);
  });
});

describe('사급 자재 입고 (§13.13)', () => {
  const record = (body: Parameters<typeof recordSmtSupplied>[1]) => recordSmtSupplied(7n, body, 'admin', log);

  it('카드에 사급 자재가 실리고, 들어오지 않은 사급이 있으면 자재가 모인 것이 아니다', async () => {
    suppliedOf.mockResolvedValue([sent('stencil', 'waiting'), sent('parts', 'received', { reason: 'customer_lines', lines: 3 })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({
      materialsReady: false,
      waiting: [],
      waitingSupplied: ['stencil'],
      supplied: [{ kind: 'stencil', status: 'waiting' }, { kind: 'parts', status: 'received', lines: 3 }],
    });
    // 생산 시작 게이트가 함께 본다.
    expect(await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).toEqual({ ok: false, error: 'MATERIALS_NOT_READY' });
    suppliedOf.mockResolvedValue([sent('stencil', 'waived'), sent('parts', 'received')]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: true, waitingSupplied: [] });
  });

  it('협력 Case 가 있는 메탈마스크 — 그 Case 의 입고가 게이트를 연다. 여기서는 발주 전에 받지 않음만 적는다 (§19)', async () => {
    const row = (over: Partial<AdminSmtSuppliedType> = {}) => sent('stencil', 'waiting', { reason: 'in_house', tracked: true, ...over });
    materialsOf.mockResolvedValue([material('pcb', true), material('stencil', false)]);
    suppliedOf.mockResolvedValue([row()]);
    // 기록 줄과 Case 를 두 번 세지 않는다.
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: false, waiting: ['stencil'], waitingSupplied: [] });
    expect(suppliedOf).toHaveBeenCalledWith(7n, expect.anything(), { stencil: { poIssued: false }, pcb: true });
    expect(await record({ kind: 'stencil', action: 'received' })).toEqual({ ok: false, error: 'TRACKED' });
    expect((await record({ kind: 'stencil', action: 'waived', note: '보유한 것 재사용' })).ok).toBe(true);

    // 발주한 뒤에는 받지 않음으로 돌릴 수 없다.
    db.spPcbPo.count.mockResolvedValue(1);
    suppliedOf.mockResolvedValue([row({ waivable: false })]);
    expect(await record({ kind: 'stencil', action: 'waived', note: '보유한 것 재사용' })).toEqual({ ok: false, error: 'PO_ISSUED' });
    expect(suppliedOf).toHaveBeenLastCalledWith(7n, expect.anything(), { stencil: { poIssued: true }, pcb: true });

    // Case 에서 입고를 확인하면 자재가 모인다.
    materialsOf.mockResolvedValue([material('pcb', true), material('stencil', true)]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: true, waiting: [] });

    // 이미 적은 기록은 Case 보다 앞선다 — Case 가 아직 발주 전이어도 막지 않는다.
    materialsOf.mockResolvedValue([material('pcb', true), material('stencil', false)]);
    suppliedOf.mockResolvedValue([sent('stencil', 'waived', { reason: 'in_house', tracked: true })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: true, waiting: [] });
  });

  it('Case 없는 메탈마스크는 사급이 아니라 시킨 파트의 대기로 센다 (§19)', async () => {
    materialsOf.mockResolvedValue([material('pcb', false), material('parts', true)]);
    suppliedOf.mockResolvedValue([sent('stencil', 'waiting', { reason: 'in_house' })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: false, waiting: ['pcb', 'stencil'], waitingSupplied: [] });
    materialsOf.mockResolvedValue(ALL_IN);
    suppliedOf.mockResolvedValue([sent('stencil', 'received', { reason: 'in_house' })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: true, waiting: [], waitingSupplied: [] });
    // 입고를 적는 길은 사급과 같다.
    suppliedOf.mockResolvedValue([sent('stencil', 'waiting', { reason: 'in_house' })]);
    expect(await recordSmtSupplied(7n, { kind: 'stencil', action: 'received', note: '○○스텐실 · 240,000원' }, 'admin', log)).toMatchObject({ ok: true });
    expect(db.spSmtSupplied.create).toHaveBeenCalledWith({ data: { orderRefId: 7n, kind: 'stencil', action: 'received', note: '○○스텐실 · 240,000원', actor: 'admin' } });
  });

  // 12-31 까지: 제작 규격이 STENCIL 이거나 제조 파일이 없는 의뢰는 PCB 의 입고를 적을 데가 없어 끝까지 대기로 남고, 생산을 사유로 넘겨야 했다.
  it('Case 없는 PCB 도 시킨 파트의 대기로 세고, 적으면 자재가 모인다 (§34.4)', async () => {
    materialsOf.mockResolvedValue([material('parts', true)]);
    suppliedOf.mockResolvedValue([sent('pcb', 'waiting', { reason: 'in_house' })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: false, waiting: ['pcb'], waitingSupplied: [], arrived: 1, materialTotal: 2 });
    expect(suppliedOf).toHaveBeenCalledWith(7n, expect.anything(), { stencil: null, pcb: false });
    expect((await record({ kind: 'pcb', action: 'received', note: '고객이 보낸 PCB 22장' })).ok).toBe(true);
    for (const status of ['received', 'waived'] as const) {
      suppliedOf.mockResolvedValue([sent('pcb', status, { reason: 'in_house' })]);
      expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: true, waiting: [], arrived: 2, materialTotal: 2 });
    }
    // 적어 둔 PCB 가 메탈마스크 Case 의 입고 대기를 지우지 않는다.
    materialsOf.mockResolvedValue([material('stencil', false), material('parts', true)]);
    suppliedOf.mockResolvedValue([sent('pcb', 'waived', { reason: 'in_house' }), sent('stencil', 'waiting', { reason: 'in_house', tracked: true })]);
    expect(await loadSmtAssembly(7n)).toMatchObject({ materialsReady: false, waiting: ['stencil'] });
  });

  it('입고 확인을 적는다 — 메모는 비면 null, 적은 사람을 남긴다', async () => {
    suppliedOf.mockResolvedValue([sent('pcb', 'waiting')]);
    const res = await record({ kind: 'pcb', action: 'received', note: '22장 도착' });
    expect(res.ok).toBe(true);
    expect(db.spSmtSupplied.create).toHaveBeenCalledWith({ data: { orderRefId: 7n, kind: 'pcb', action: 'received', note: '22장 도착', actor: 'admin' } });
    await record({ kind: 'pcb', action: 'received', note: '' });
    expect((db.spSmtSupplied.create.mock.calls[1]?.[0] as { data: { note: unknown } }).data.note).toBeNull();
  });

  it('받지 않음은 사유가 있어야 한다', async () => {
    suppliedOf.mockResolvedValue([sent('stencil', 'waiting')]);
    expect(await record({ kind: 'stencil', action: 'waived' })).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect((await record({ kind: 'stencil', action: 'waived', note: '보유 메탈마스크 재사용' })).ok).toBe(true);
    expect(db.spSmtSupplied.create).toHaveBeenCalledTimes(1);
  });

  it('적힌 것은 되돌린 뒤에 다시 적는다 — 대기 중인 것은 되돌릴 것이 없다', async () => {
    suppliedOf.mockResolvedValue([sent('pcb', 'received'), sent('parts', 'waiting')]);
    expect(await record({ kind: 'pcb', action: 'received' })).toEqual({ ok: false, error: 'INVALID_TRANSITION' });
    expect(await record({ kind: 'pcb', action: 'waived', note: '사유' })).toEqual({ ok: false, error: 'INVALID_TRANSITION' });
    expect(await record({ kind: 'parts', action: 'undone' })).toEqual({ ok: false, error: 'INVALID_TRANSITION' });
    expect(db.spSmtSupplied.create).not.toHaveBeenCalled();
    expect((await record({ kind: 'pcb', action: 'undone' })).ok).toBe(true);
    expect(db.spSmtSupplied.create).toHaveBeenCalledWith({ data: { orderRefId: 7n, kind: 'pcb', action: 'undone', note: null, actor: 'admin' } });
  });

  it('고객이 보낼 자재가 아니면 적지 않는다', async () => {
    suppliedOf.mockResolvedValue([sent('pcb', 'waiting')]);
    expect(await record({ kind: 'parts', action: 'received' })).toEqual({ ok: false, error: 'NOT_EXPECTED' });
    suppliedOf.mockResolvedValue([]);
    expect(await record({ kind: 'pcb', action: 'received' })).toEqual({ ok: false, error: 'NOT_EXPECTED' });
  });

  it('결제 전에도 적는다 — 없는 의뢰 · 주문 전 · 취소 · 배송 뒤에는 적지 않는다', async () => {
    suppliedOf.mockResolvedValue([sent('pcb', 'waiting')]);
    setShop(shop({ isPaid: false, odStatus: '주문' }));
    expect((await record({ kind: 'pcb', action: 'received' })).ok).toBe(true);
    db.spSmtSupplied.create.mockClear();

    db.spSmtOrder.findUnique.mockResolvedValueOnce(null);
    expect(await record({ kind: 'pcb', action: 'received' })).toEqual({ ok: false, error: 'NOT_FOUND' });
    setShop(shop({ state: 'cart', odId: null, odStatus: null, isPaid: false }));
    expect(await record({ kind: 'pcb', action: 'received' })).toEqual({ ok: false, error: 'NOT_ORDERED' });
    setShop(shop({ state: 'canceled' }));
    expect(await record({ kind: 'pcb', action: 'received' })).toEqual({ ok: false, error: 'ORDER_CLOSED' });
    setShop(shop({ odStatus: '배송' }));
    expect(await record({ kind: 'pcb', action: 'received' })).toEqual({ ok: false, error: 'ORDER_SHIPPED' });
    expect(db.spSmtSupplied.create).not.toHaveBeenCalled();
  });
});

describe('생산 단계 바꾸기', () => {
  const updateArg = () => db.spSmtOrder.updateMany.mock.calls[0]?.[0] as { where: unknown; data: { assemblyStatus: string | null; assemblyHistory: unknown[] } };

  it('자재가 다 들어왔으면 키팅을 시작한다 — 읽은 단계 그대로일 때만 쓴다', async () => {
    const result = await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log);
    expect(result.ok).toBe(true);
    const arg = updateArg();
    expect(arg.where).toEqual({ id: 7n, assemblyStatus: null });
    expect(arg.data.assemblyStatus).toBe('kitting');
    expect(arg.data.assemblyHistory).toEqual([
      expect.objectContaining({ from: 'none', to: 'kitting', by: 'admin', note: null, forced: false }),
    ]);
  });

  it('자재가 덜 들어왔으면 시작하지 않는다 — 강제는 사유가 있어야 하고 기록에 남는다', async () => {
    materialsOf.mockResolvedValue([material('pcb', false)]);
    expect(await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).toEqual({ ok: false, error: 'MATERIALS_NOT_READY' });
    expect(await moveSmtAssembly(7n, { to: 'kitting', force: true }, 'admin', log)).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect(await moveSmtAssembly(7n, { to: 'kitting', force: true, note: '' }, 'admin', log)).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect(db.spSmtOrder.updateMany).not.toHaveBeenCalled();

    expect((await moveSmtAssembly(7n, { to: 'kitting', force: true, note: '고객 사급 PCB 도착' }, 'admin', log)).ok).toBe(true);
    expect(updateArg().data.assemblyHistory).toEqual([expect.objectContaining({ forced: true, note: '고객 사급 PCB 도착' })]);
  });

  it('작업지시서를 모두 확인해야 검수가 끝난다 — 사유로 넘기지 않고, 자재보다 나중에 묻는다 (§23.6)', async () => {
    workLines.mockResolvedValue(checked(46));
    expect(await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).toEqual({ ok: false, error: 'CHECK_INCOMPLETE' });
    expect(await moveSmtAssembly(7n, { to: 'kitting', force: true, note: '급해서' }, 'admin', log)).toEqual({ ok: false, error: 'CHECK_INCOMPLETE' });
    expect(db.spSmtOrder.updateMany).not.toHaveBeenCalled();

    // 자재가 덜 들어왔으면 그쪽을 먼저 말하고, 사유를 적고 먼저 시작할 때는 오지 않은 것을 확인하라고 하지 않는다.
    materialsOf.mockResolvedValue([material('pcb', false)]);
    expect(await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).toEqual({ ok: false, error: 'MATERIALS_NOT_READY' });
    expect((await moveSmtAssembly(7n, { to: 'kitting', force: true, note: 'PCB 먼저 도착' }, 'admin', log)).ok).toBe(true);

    // 키팅 뒤의 단계에서는 묻지 않는다.
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'kitting' }));
    expect((await moveSmtAssembly(7n, { to: 'assembling' }, 'admin', log)).ok).toBe(true);
    expect((await moveSmtAssembly(7n, { to: 'none' }, 'admin', log)).ok).toBe(true);
  });

  it('시작한 뒤에는 자재를 다시 묻지 않는다 — 한 칸씩 올리고 내린다', async () => {
    materialsOf.mockResolvedValue([material('pcb', false)]);
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'kitting' }));
    expect((await moveSmtAssembly(7n, { to: 'assembling' }, 'kim', log)).ok).toBe(true);
    db.spSmtOrder.updateMany.mockClear();
    const before = [{ from: 'none', to: 'assembling', at: '2026-12-05T01:00:00.000Z', by: 'admin', note: '사급', forced: true, shipped: false, shippedHeld: null }];
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'assembling', assemblyHistory: before }));
    expect((await moveSmtAssembly(7n, { to: 'inspecting', note: '1차 완료' }, 'kim', log)).ok).toBe(true);
    const arg = updateArg();
    expect(arg.where).toEqual({ id: 7n, assemblyStatus: 'assembling' });
    expect(arg.data.assemblyStatus).toBe('inspecting');
    // 기록은 이어 붙인다.
    expect(arg.data.assemblyHistory).toEqual([before[0], expect.objectContaining({ from: 'assembling', to: 'inspecting', by: 'kim', note: '1차 완료', forced: false })]);
  });

  it('끝나지 않은 고객 확인 요청이 있으면 올리지 않는다 — 사유를 적으면 넘기고, 내리는 것은 막지 않는다 (§13.9)', async () => {
    db.spSmtEq.count.mockResolvedValue(2);
    expect(await loadSmtAssembly(7n)).toMatchObject({ openEqs: 2, next: 'kitting' });
    expect(db.spSmtEq.count).toHaveBeenCalledWith({ where: { orderRefId: 7n, status: { in: ['requested', 'answered'] } } });
    expect(await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).toEqual({ ok: false, error: 'EQ_OPEN' });
    expect(await moveSmtAssembly(7n, { to: 'kitting', force: true }, 'admin', log)).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect(db.spSmtOrder.updateMany).not.toHaveBeenCalled();
    expect((await moveSmtAssembly(7n, { to: 'kitting', force: true, note: '전화로 확인함' }, 'admin', log)).ok).toBe(true);
    expect(updateArg().data.assemblyHistory).toEqual([expect.objectContaining({ forced: true, note: '전화로 확인함' })]);

    // 작업 중에 생긴 요청 — 검사로 올릴 때도 묻고, 키팅으로 내리는 것은 그냥 된다.
    db.spSmtOrder.updateMany.mockClear();
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'assembling' }));
    expect(await moveSmtAssembly(7n, { to: 'inspecting' }, 'admin', log)).toEqual({ ok: false, error: 'EQ_OPEN' });
    expect((await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).ok).toBe(true);
    expect(updateArg().data.assemblyHistory).toEqual([expect.objectContaining({ from: 'assembling', to: 'kitting', forced: false })]);
  });

  it('자재 검수로 내리면 칸을 비운다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'kitting' }));
    expect((await moveSmtAssembly(7n, { to: 'none' }, 'admin', log)).ok).toBe(true);
    expect(updateArg().data.assemblyStatus).toBeNull();
  });

  it.each([
    ['none', 'assembling'],
    ['none', 'done'],
    ['kitting', 'inspecting'],
    ['assembling', 'none'],
    ['none', 'none'],
    ['assembling', 'done'],
    ['done', 'assembling'],
  ] as const)('두 칸 · 제자리는 안 된다 — %s → %s', async (from, to) => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: from === 'none' ? null : from }));
    expect(await moveSmtAssembly(7n, { to }, 'admin', log)).toEqual({ ok: false, error: 'INVALID_TRANSITION' });
    expect(db.spSmtOrder.updateMany).not.toHaveBeenCalled();
  });

  it('그사이 다른 사람이 바꿨으면 쓰지 않는다', async () => {
    db.spSmtOrder.updateMany.mockResolvedValue({ count: 0 });
    expect(await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log)).toEqual({ ok: false, error: 'INVALID_TRANSITION' });
  });

  it('없는 의뢰 · 주문 전 · 미입금 · 취소 · 배송 뒤에는 바꾸지 않는다', async () => {
    setShop(shop({ odStatus: '주문', isPaid: false }));
    expect(await moveSmtAssembly(7n, { to: 'assembling' }, 'admin', log)).toEqual({ ok: false, error: 'NOT_PAID' });
    setShop(shop({ state: 'cart', odId: null, odStatus: null, isPaid: false, locked: false }));
    expect(await moveSmtAssembly(7n, { to: 'assembling' }, 'admin', log)).toEqual({ ok: false, error: 'NOT_PAID' });
    setShop(shop({ state: 'canceled', odStatus: '취소', isPaid: false, locked: false }));
    expect(await moveSmtAssembly(7n, { to: 'assembling' }, 'admin', log)).toEqual({ ok: false, error: 'ORDER_CLOSED' });
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'done' }));
    setShop(shop({ odStatus: '배송' }));
    expect(await moveSmtAssembly(7n, { to: 'inspecting' }, 'admin', log)).toEqual({ ok: false, error: 'ORDER_SHIPPED' });
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await moveSmtAssembly(7n, { to: 'assembling' }, 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(db.spSmtOrder.updateMany).not.toHaveBeenCalled();
  });

  it('기록은 최근 50건만 남긴다', async () => {
    const old = Array.from({ length: 50 }, (_, i) => ({ from: 'none', to: 'assembling', at: `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`, by: 'a', note: null, forced: false, shipped: false, shippedHeld: null }));
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyHistory: old }));
    await moveSmtAssembly(7n, { to: 'kitting' }, 'admin', log);
    const history = updateArg().data.assemblyHistory;
    expect(history).toHaveLength(50);
    expect(history[0]).toEqual(old[1]);
  });
});

describe('고객 배송 게이트', () => {
  const row = (ctId: number, ctStatus: string) => ({ ctId, ctStatus });

  it('SMT 의뢰가 없는 주문은 대상이 아니다', async () => {
    expect(await loadSmtOrderShippingReadiness('OD-1')).toEqual({ hasSmt: false, ready: true });
    expect(db.spSmtOrder.findMany).not.toHaveBeenCalled();
    cartRows.mockResolvedValue([row(900, '입금')]);
    expect(await loadSmtOrderShippingReadiness('OD-1')).toEqual({ hasSmt: false, ready: true });
  });

  it('살아 있는 줄의 의뢰가 모두 끝나야 한다 — 취소된 줄은 세지 않는다', async () => {
    cartRows.mockResolvedValue([row(501, '입금'), row(502, '입금'), row(503, '취소'), row(504, '쇼핑')]);
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'done' }), order({ assemblyStatus: 'inspecting' })]);
    expect(await loadSmtOrderShippingReadiness('OD-1')).toEqual({ hasSmt: true, ready: false });
    expect((db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ ctId: { in: [501, 502] } });
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'done' }), order({ assemblyStatus: 'done' })]);
    expect(await loadSmtOrderShippingReadiness('OD-1')).toEqual({ hasSmt: true, ready: true });
    db.spSmtOrder.findMany.mockResolvedValue([order()]);
    expect(await loadSmtOrderShippingReadiness('OD-1')).toEqual({ hasSmt: true, ready: false });
  });

  it('조립을 시키지 않은 의뢰는 시킨 것이 다 들어오면 끝난 것이다 (§23)', async () => {
    cartRows.mockResolvedValue([row(501, '입금')]);
    db.spSmtOrder.findMany.mockResolvedValue([order()]);
    db.spSmtQuote.findUnique.mockResolvedValue(PCB_ONLY);
    materialsOf.mockResolvedValue([material('pcb', false)]);
    expect(await loadSmtOrderShippingReadiness('OD-1')).toEqual({ hasSmt: true, ready: false });
    materialsOf.mockResolvedValue([material('pcb', true)]);
    expect(await loadSmtOrderShippingReadiness('OD-1')).toEqual({ hasSmt: true, ready: true });
  });
});

describe('검사 판정이 「적합」이 아닌 주문의 배송 (§26)', () => {
  const report = (orderRefId: bigint, kind: string, decision: string | null) => ({ orderRefId, kind, snapshot: decision === null ? null : { decision } });
  beforeEach(() => {
    cartRows.mockResolvedValue([{ ctId: 501, ctStatus: '입금' }, { ctId: 502, ctStatus: '입금' }]);
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'done' }), order({ id: 8n, title: '의뢰 2', assemblyStatus: 'done' })]);
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'done' }));
  });

  it('마지막으로 발급한 판정이 보류 · 부적합인 성적서만 — 같은 주문의 다른 의뢰 것도. 발급한 적이 없으면 묻지 않는다', async () => {
    db.spSmtInspection.findMany.mockResolvedValue([report(8n, 'pcba', 'fail'), report(7n, 'bom', 'hold'), report(7n, 'pcba', 'pass'), report(8n, 'bom', null)]);
    const holds = [
      { orderRowId: 7, title: '의뢰 1', quoteRowId: 70, kind: 'bom', decision: 'hold' },
      { orderRowId: 8, title: '의뢰 2', quoteRowId: 70, kind: 'pcba', decision: 'fail' },
    ];
    expect(await loadSmtOrderShipping('OD-1')).toEqual({ orders: [{ id: 7n, title: '의뢰 1', quoteRowId: 70 }, { id: 8n, title: '의뢰 2', quoteRowId: 70 }], holds });
    expect(await loadSmtAssembly(7n)).toMatchObject({ canShip: true, inspectionHolds: holds });
    cartRows.mockResolvedValue([]);
    db.spSmtInspection.findMany.mockClear();
    expect(await loadSmtOrderShipping('OD-1')).toEqual({ orders: [], holds: [] });
    expect(db.spSmtInspection.findMany).not.toHaveBeenCalled();
  });

  it('아직 보낼 수 없거나 이미 보낸 의뢰에는 싣지 않는다', async () => {
    db.spSmtInspection.findMany.mockResolvedValue([report(7n, 'bom', 'hold')]);
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'inspecting' }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ canShip: false, inspectionHolds: [] });
    db.spSmtOrder.findUnique.mockResolvedValue(order({ assemblyStatus: 'done' }));
    setShop(shop({ odStatus: '배송' }));
    expect(await loadSmtAssembly(7n)).toMatchObject({ canShip: false, inspectionHolds: [] });
  });

  // 두 의뢰를 한 주문으로 보낸다 — 저장은 흉내 표에 한다.
  const past = (n: number) => ({ from: 'none', to: 'kitting', at: `2026-12-01T00:00:${String(n).padStart(2, '0')}.000Z`, by: 'kim', note: `past-${String(n)}`, forced: false, shipped: false, shippedHeld: null });
  const store = (rows: [bigint, unknown][]) => {
    const saved = new Map<bigint, unknown>(rows);
    db.spSmtOrder.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) => Promise.resolve({ assemblyStatus: 'done', assemblyHistory: saved.get(where.id) }));
    db.spSmtOrder.update.mockImplementation(({ where, data }: { where: { id: bigint }; data: { assemblyHistory: unknown } }) => {
      saved.set(where.id, data.assemblyHistory);
      return Promise.resolve({});
    });
    return saved;
  };
  const ORDERS = [{ id: 7n, title: '의뢰 1', quoteRowId: 70 }, { id: 8n, title: '의뢰 2', quoteRowId: 80 }];
  const hold = (orderRowId: number, kind: 'pcba' | 'bom', decision: 'hold' | 'fail') => ({ orderRowId, title: '', quoteRowId: 70, kind, decision });

  it('배송을 의뢰마다 이력에 남긴다 — 걸린 의뢰에는 판정과 사유를, 적합한 의뢰에는 배송한 것만. 되돌리면 방금 적은 것만 지운다', async () => {
    const saved = store([[7n, [past(1)]], [8n, null]]);
    const undo = await recordSmtShipping({ orders: ORDERS, holds: [hold(7, 'pcba', 'fail'), hold(7, 'bom', 'hold')] }, '고객이 확인하고 동의함', 'admin', log);
    const event = { from: 'done', to: 'done', by: 'admin', shipped: true };
    expect(saved.get(7n)).toEqual([past(1), expect.objectContaining({ ...event, forced: true, note: '고객이 확인하고 동의함', shippedHeld: 'PCBA 검사성적서 부적합 · BOM 자재 검사성적서 보류' })]);
    expect(saved.get(8n)).toEqual([expect.objectContaining({ ...event, forced: false, note: null, shippedHeld: null })]);
    await undo();
    expect([saved.get(7n), saved.get(8n)]).toEqual([[past(1)], []]);
  });

  it('이력이 가득 차 있어도 되돌리면 그대로다 — 적을 때 오래된 것을 버리지 않는다', async () => {
    for (const length of [49, 50]) {
      const before = Array.from({ length }, (_, n) => past(n));
      const saved = store([[7n, before]]);
      const undo = await recordSmtShipping({ orders: ORDERS.slice(0, 1), holds: [hold(7, 'bom', 'hold')] }, '사유', 'admin', log);
      expect(saved.get(7n)).toHaveLength(length + 1);
      await undo();
      expect(saved.get(7n)).toEqual(before);
    }
  });

  it('한 주문의 뒤 의뢰에 적지 못하면 앞 의뢰에 적은 것도 지우고 알린다', async () => {
    const saved = store([[7n, [past(1)]], [8n, null]]);
    const write = db.spSmtOrder.update.getMockImplementation() as (args: { where: { id: bigint }; data: { assemblyHistory: unknown } }) => Promise<object>;
    db.spSmtOrder.update.mockImplementation((args: { where: { id: bigint }; data: { assemblyHistory: unknown } }) => (args.where.id === 8n ? Promise.reject(new Error('db down')) : write(args)));
    await expect(recordSmtShipping({ orders: ORDERS, holds: [hold(7, 'bom', 'hold')] }, '사유', 'admin', log)).rejects.toThrow('db down');
    expect([saved.get(7n), saved.get(8n)]).toEqual([[past(1)], null]);
  });
});

describe('「생산·납품」 목록이 읽는 상태', () => {
  it('지금 단계로 바꾼 때와 사람 · 입고 수 · 납기 · 수량을 준다', async () => {
    const event = (from: string, to: string, at: string, by: string) => ({ from, to, at, by, note: null, forced: false });
    const history = [
      event('none', 'kitting', '2026-12-05T01:00:00.000Z', 'kim'),
      event('kitting', 'none', '2026-12-05T02:00:00.000Z', 'lee'),
      event('none', 'kitting', '2026-12-06T01:00:00.000Z', 'park'),
      // 배송한 기록은 단계가 바뀌지 않는다 — "지금 단계로 바꾼 때"가 아니다.
      { ...event('kitting', 'kitting', '2026-12-07T01:00:00.000Z', 'choi'), shipped: true },
    ];
    db.spSmtOrder.findMany.mockResolvedValue([order({ assemblyStatus: 'kitting', assemblyHistory: history }), order({ id: 8n, assemblyHistory: history })]);
    db.spSmtEq.findMany.mockResolvedValue([{ orderRefId: 7n }, { orderRefId: 7n }]);
    materialsOf.mockResolvedValue([material('pcb', true), material('stencil', false)]);
    // Case 가 있는 메탈마스크의 기록 줄은 세지 않는다 — 「선적·입고」의 줄 수와 같다.
    suppliedOf.mockResolvedValue([sent('stencil', 'waiting', { reason: 'in_house', tracked: true }), sent('parts', 'waived')]);
    const states = await loadSmtQueueStates([7n, 8n]);
    expect(states.get(7n)).toMatchObject({
      stage: 'kitting', stageAt: '2026-12-06T01:00:00.000Z', stageBy: 'park', assembled: true, finished: false,
      materialsReady: false, arrived: 2, materialTotal: 3, waiting: ['stencil'], openEqs: 2, dueOn: '2026-12-20', quantity: 20,
    });
    // 자재 검수에는 바꾼 때를 적지 않는다 — 되돌린 기록이지 시작이 아니다.
    expect(states.get(8n)).toMatchObject({ stage: 'none', stageAt: null, stageBy: null, openEqs: 0 });
  });
});
