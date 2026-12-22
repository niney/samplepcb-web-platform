import type { FastifyBaseLogger } from 'fastify';
import type { AdminSmtAssemblyType, AdminSmtWorkLineType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SmtWorkOrder from './smartsmt-work-order';

// SMT 작업지시서 — 머리 값과 저장(docs §23.6). 줄 만들기는 smartsmt-work-order.test.ts 가 본다.
const { db, assemblyOf, linesOf, headers, prices } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findUnique: vi.fn(), update: vi.fn() },
    spSmtWorkCheck: { deleteMany: vi.fn(), createMany: vi.fn() },
    $transaction: vi.fn(),
  },
  assemblyOf: vi.fn(),
  linesOf: vi.fn(),
  headers: vi.fn(),
  prices: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', () => ({ getOrderHeadersLite: headers }));
vi.mock('./smartsmt-assembly', () => ({ loadSmtAssembly: assemblyOf }));
vi.mock('./smartsmt-pricing', () => ({ loadSmtTrackPrices: prices }));
vi.mock('./smartsmt-work-order', () => ({ loadSmtWorkLines: linesOf }));

const { loadSmtWorkOrder, recordSmtWorkChecks, setSmtWorkPlan, smtWorkHeading, smtWorkPins, smtWorkQtyText } = await import('./smartsmt-work-check');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
const line = (key: string, over: Partial<AdminSmtWorkLineType> = {}): AdminSmtWorkLineType => ({
  key, kind: 'part', no: 1, mount: 'SMT', partNo: 'R-1', bomName: null, refs: ['R1'], package: '0402', setQty: 1, needQty: 6, supply: 'turnkey',
  boughtQty: 10, leftQty: 4, vendor: '디지키', unitPrice: 1, state: 'ok', checkMount: false, basis: 'R-1|6', check: null, ...over,
});
const ENVELOPE = {
  header: { strategy: 'SAMPLE', title: '메인 보드', made_at: '2026-12-01T23:30:00Z', files: [{ part: 'gerber_archive', name: 'MULTI_MAIN_REV0.zip' }] },
  quote: { lines: [{ code: 'POST-01', pins_by_ref: [{ ref: 'J1', pins: 40 }, { ref: 'J2', pins: 27 }] }], integrated: { blocks: [{ block: 'PARTS', amount: 500 }] } },
};
const core = (over: Partial<SmtWorkOrder.SmtWorkOrderCore> = {}): SmtWorkOrder.SmtWorkOrderCore => ({
  orderRowId: 7n,
  orderId: 'O-1',
  quoteRowId: 70n,
  envelope: ENVELOPE,
  sheet: { sets: 6, sides: 'DOUBLE', maskSets: 1, parts: [] },
  partsRequested: true,
  plannedOn: null,
  lines: [line('pcb', { kind: 'pcb', no: null, mount: null, setQty: null }), line('l0', { setQty: 3 }), line('l1', { mount: 'THT', setQty: 2 }), line('l2', { state: 'unordered' })],
  ncLines: [{ key: 'l3', no: 4, partNo: 'R-NC', refs: ['R9', 'R10'], package: null }],
  progress: { done: 0, total: 4, unordered: 1, short: 0, noted: 0 },
  ...over,
});
const assembly = (over: Partial<AdminSmtAssemblyType> = {}): AdminSmtAssemblyType => ({ assembled: true, blockReason: null, odId: 'OD-1', ...over }) as AdminSmtAssemblyType;
const CHECKED = { at: '2026-12-16T00:00:00.000Z', by: 'kim', note: null };
const record = (body: Parameters<typeof recordSmtWorkChecks>[1]) => recordSmtWorkChecks(7n, body, 'admin', log);

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.findUnique.mockResolvedValue({ id: 7n });
  db.spSmtOrder.update.mockResolvedValue({ orderId: 'O-1' });
  db.$transaction.mockResolvedValue([]);
  assemblyOf.mockResolvedValue(assembly());
  linesOf.mockResolvedValue(core());
  headers.mockResolvedValue(new Map([['OD-1', { customerName: '홍길동', receiptAt: '2026-12-05 10:00:00' }]]));
  prices.mockResolvedValue([{ kind: 'parts', amount: 1234 }]);
});

describe('머리 값', () => {
  it('양식의 제목 — 샘플/양산, 거버 파일 이름, 수량(1000 이상은 K)', () => {
    expect(smtWorkHeading(ENVELOPE, 6)).toBe('샘플보드제작(MULTI_MAIN_REV0) 6pcs');
    expect(smtWorkHeading({ header: { strategy: 'MASS', title: '메인 보드' } }, 1000)).toBe('양산보드제작(메인 보드) 1Kpcs');
    expect(smtWorkHeading(null, null)).toBe('보드제작');
    expect(smtWorkQtyText(1500)).toBe('1.5Kpcs');
    expect(smtWorkQtyText(999)).toBe('999pcs');
  });

  it('수삽 핀 수 — 하나라도 모르면 적지 않는다', () => {
    expect(smtWorkPins(ENVELOPE)).toBe(67);
    expect(smtWorkPins({ quote: { lines: [{ code: 'POST-01', pins_by_ref: [{ pins: 4 }, { pins: null }] }] } })).toBeNull();
    expect(smtWorkPins({ quote: { lines: [] } })).toBeNull();
  });

  it('견적일자 · 매출일자(결제 확인일) · 부품 금액(확정가 먼저) · 종수와 점수', async () => {
    expect(await loadSmtWorkOrder(7n)).toMatchObject({
      heading: '샘플보드제작(MULTI_MAIN_REV0) 6pcs',
      madeOn: '2026-12-02', // 한국 날짜
      customerName: '홍길동',
      paidOn: '2026-12-05',
      sets: 6,
      sides: 'DOUBLE',
      partsAmount: 1234,
      partsSupplied: false,
      smtKinds: 2,
      points: 4,
      thtKinds: 1,
      pins: 67,
      ncLines: [{ partNo: 'R-NC', refs: ['R9', 'R10'] }],
      editable: true,
    });
    prices.mockResolvedValue([]);
    expect(await loadSmtWorkOrder(7n)).toMatchObject({ partsAmount: 500 });
  });

  it('수삽이 없으면 0핀 · 부품이 모두 사급이면 그렇게 말한다', async () => {
    linesOf.mockResolvedValue(core({ partsRequested: false, lines: [line('l0', { supply: 'customer', state: 'customer' })] }));
    expect(await loadSmtWorkOrder(7n)).toMatchObject({ thtKinds: 0, pins: 0, partsSupplied: true });
    expect(prices).not.toHaveBeenCalled();
  });

  it('결제 전 · 취소 · 조립을 시키지 않은 의뢰에는 없다 — 배송한 뒤에는 보기만 한다', async () => {
    for (const view of [null, assembly({ blockReason: 'NOT_PAID' }), assembly({ blockReason: 'ORDER_CLOSED' }), assembly({ assembled: false })]) {
      assemblyOf.mockResolvedValue(view);
      expect(await loadSmtWorkOrder(7n)).toBeNull();
    }
    assemblyOf.mockResolvedValue(assembly({ blockReason: 'ORDER_SHIPPED' }));
    expect(await loadSmtWorkOrder(7n)).toMatchObject({ editable: false });
  });
});

describe('확인 적기', () => {
  const created = () => db.spSmtWorkCheck.createMany.mock.calls[0]?.[0] as { data: unknown[]; skipDuplicates: boolean };

  it('품번 · 소요수량 · 사람을 함께 적는다 — 옛 확인은 지우고 새로 쓴다', async () => {
    const result = await record({ lines: [{ key: 'l0', basis: 'R-1|6' }, { key: 'l0', basis: 'R-1|6' }], checked: true });
    expect(result.ok).toBe(true);
    expect(db.spSmtWorkCheck.deleteMany).toHaveBeenCalledWith({ where: { orderRefId: 7n, lineKey: { in: ['l0'] } } });
    expect(created()).toEqual({
      data: [{ orderRefId: 7n, quoteRefId: 70n, lineKey: 'l0', partNo: 'R-1', needQty: 6, note: null, actor: 'admin' }],
      skipDuplicates: true,
    });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('모자란 줄은 사유를 적는다 — 하나라도 받을 수 없으면 아무것도 적지 않는다', async () => {
    const lines = [{ key: 'l0', basis: 'R-1|6' }, { key: 'l2', basis: 'R-1|6' }];
    expect(await record({ lines, checked: true })).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect(await record({ lines, checked: true, note: '' })).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect((await record({ lines, checked: true, note: '보유 재고 사용' })).ok).toBe(true);
    expect(created().data).toEqual([expect.objectContaining({ lineKey: 'l0', note: '보유 재고 사용' }), expect.objectContaining({ lineKey: 'l2', note: '보유 재고 사용' })]);
  });

  it('화면이 본 것과 달라졌거나 없는 줄은 받지 않는다', async () => {
    expect(await record({ lines: [{ key: 'l0', basis: 'R-9|6' }], checked: true })).toEqual({ ok: false, error: 'LINE_CHANGED' });
    expect(await record({ lines: [{ key: 'l99', basis: 'R-1|6' }], checked: true })).toEqual({ ok: false, error: 'LINE_CHANGED' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('이미 확인한 줄은 그대로 둔다 — 먼저 확인한 사람이 남는다', async () => {
    linesOf.mockResolvedValue(core({ lines: [line('l0', { check: CHECKED }), line('l1')] }));
    await record({ lines: [{ key: 'l0', basis: 'R-1|6' }, { key: 'l1', basis: 'R-1|6' }], checked: true });
    expect(created().data).toEqual([expect.objectContaining({ lineKey: 'l1' })]);
    vi.clearAllMocks();
    expect((await record({ lines: [{ key: 'l0', basis: 'R-1|6' }], checked: true })).ok).toBe(true);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('확인을 푼다 — 사유를 묻지 않는다', async () => {
    expect((await record({ lines: [{ key: 'l2', basis: 'R-1|6' }], checked: false })).ok).toBe(true);
    expect(db.spSmtWorkCheck.deleteMany).toHaveBeenCalledWith({ where: { orderRefId: 7n, lineKey: { in: ['l2'] } } });
    expect(db.spSmtWorkCheck.createMany).not.toHaveBeenCalled();
  });

  it('작업예정일 — 적고 지운다', async () => {
    expect((await setSmtWorkPlan(7n, '2026-12-21', 'admin', log)).ok).toBe(true);
    expect(db.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { workPlannedOn: '2026-12-21' }, select: { orderId: true } });
    await setSmtWorkPlan(7n, null, 'admin', log);
    expect(db.spSmtOrder.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: { workPlannedOn: null } }));
  });

  it('바꿀 수 없는 의뢰 — 없음 · 결제 전 · 취소 · 배송 뒤 · 조립을 시키지 않음', async () => {
    const cases: [AdminSmtAssemblyType | null, string][] = [
      [null, 'NOT_PAID'],
      [assembly({ blockReason: 'NOT_PAID' }), 'NOT_PAID'],
      [assembly({ blockReason: 'ORDER_CLOSED' }), 'NOT_PAID'],
      [assembly({ blockReason: 'ORDER_SHIPPED' }), 'ORDER_SHIPPED'],
      [assembly({ assembled: false }), 'NOT_ASSEMBLED'],
    ];
    for (const [view, error] of cases) {
      assemblyOf.mockResolvedValue(view);
      expect(await record({ lines: [{ key: 'l0', basis: 'R-1|6' }], checked: true })).toEqual({ ok: false, error });
      expect(await setSmtWorkPlan(7n, null, 'admin', log)).toEqual({ ok: false, error });
    }
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await setSmtWorkPlan(7n, null, 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.spSmtOrder.update).not.toHaveBeenCalled();
  });
});
