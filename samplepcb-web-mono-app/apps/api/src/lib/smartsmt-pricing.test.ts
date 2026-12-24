import type { FastifyBaseLogger } from 'fastify';
import { applySmartsmtTrackAmounts, computeSmartsmtSheet } from '@sp/api-contract';
import type { SmartsmtSheetInput } from '@sp/api-contract';
import type * as SmartsmtShopOrder from './smartsmt-shop-order';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// SMT 견적의 금액이 어디서 오는가(docs §13.8) — PCB · 부품 블록은 그 트랙의 확정가다. DB · 카트는 흉내다.
const { db, shop } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findUnique: vi.fn() },
    spSmtQuote: { findUnique: vi.fn() },
    spOrderSpec: { findUnique: vi.fn(), findMany: vi.fn() },
    spBomQuote: { findUnique: vi.fn(), findMany: vi.fn() },
    spPcbRfq: { findMany: vi.fn() },
    spSmtReview: { findUnique: vi.fn(), updateMany: vi.fn() },
    spSmtPart: { findFirst: vi.fn(), findMany: vi.fn() },
  },
  shop: { smtShopLinkOf: vi.fn(), changeSmtCart: vi.fn(), releaseSmtCart: vi.fn() },
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', () => ({}));
vi.mock('./smartsmt-shop-order', async (original) => ({ smtCurrentQuoteOf: (await original<typeof SmartsmtShopOrder>()).smtCurrentQuoteOf, ...shop }));
vi.mock('./smartsmt-materials', () => ({
  requestedSmtKinds: (processes: unknown): string[] =>
    Array.isArray(processes) ? (processes as string[]).filter((kind) => kind !== 'smt') : ['pcb', 'stencil', 'parts'],
}));

const {
  loadSmtOrderTracks,
  loadSmtTrackPrices,
  smtCasesStamp,
  smtQuoteMatchesTracks,
  smtReviewMatchesTracks,
  smtTrackAmountsOf,
  smtTrackLineAmountsOf,
  unconfirmSmtQuote,
  unconfirmSmtQuoteOfPart,
} = await import('./smartsmt-pricing');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
const order = (over: Record<string, unknown> = {}) => ({
  id: 7n,
  orderId: 'O-1',
  ctId: null as number | null,
  orderedQuoteId: null,
  latestQuoteId: 71n,
  parts: [{ kind: 'pcb', refId: 21n }, { kind: 'stencil', refId: 22n }, { kind: 'parts', refId: 88n }],
  ...over,
});

/** 잠근 뒤의 의뢰로 일을 시킨다. */
const locked = (over: Record<string, unknown> | null): void => {
  const now = over === null ? null : { id: 7n, orderId: 'O-1', ctId: 501, orderedQuoteId: 71n, latestQuoteId: 71n, bucket: null, ...over };
  shop.changeSmtCart.mockImplementation(async (_key: unknown, work: (tx: typeof db, order: unknown) => Promise<unknown>) => ({ paying: false, value: await work(db, now) }));
};

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.findUnique.mockResolvedValue(order());
  db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'stencil', 'parts', 'smt'] });
  db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'rfq', finalPrice: null });
  db.spBomQuote.findUnique.mockResolvedValue({ status: 'reviewing', confirmedTotal: null });
  db.spSmtReview.findUnique.mockResolvedValue(null);
  db.spSmtReview.updateMany.mockResolvedValue({ count: 1 });
  db.spSmtPart.findFirst.mockResolvedValue(null);
  shop.smtShopLinkOf.mockResolvedValue(null);
  // 잠그고 바꾸기(§29.10)는 lib/smartsmt-shop-order.test.ts 가 본다 — 기본은 담아 둔 의뢰다.
  locked({ state: 'cart' });
});

describe('트랙의 금액', () => {
  it('확정 전 — 이어졌지만 금액이 없다. 메탈마스크는 블록이 아니라 견적 줄이다(§19)', async () => {
    expect(await loadSmtTrackPrices(7n)).toEqual([
      { kind: 'pcb', block: 'PCB', line: null, refId: 21, state: 'pending', amount: null, trackPrice: null, setMismatch: null },
      { kind: 'stencil', block: null, line: 'STN-01', refId: 22, state: 'pending', amount: null, trackPrice: null, setMismatch: null },
      { kind: 'parts', block: 'PARTS', line: null, refId: 88, state: 'pending', amount: null, trackPrice: null, setMismatch: null },
    ]);
    // 시킨 파트는 지금 견적(주문한 견적, 없으면 마지막 견적)의 공정으로 본다.
    expect(db.spSmtQuote.findUnique).toHaveBeenCalledWith({ where: { id: 71n }, select: { processes: true, metalMaskSupply: true, partsCustomerAll: true, id: true, quantity: true } });
  });

  it('고객이 보내는 메탈마스크 · 부품은 트랙 금액이 없다 — 견적서 금액 그대로(§25)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'stencil', 'parts', 'smt'], metalMaskSupply: 'CUSTOMER', partsCustomerAll: true });
    expect((await loadSmtTrackPrices(7n)).map((price) => price.kind)).toEqual(['pcb']);
  });

  it('PCB 확정가는 부가세 포함이다 — 블록에는 공급가가 들어간다. 부품은 회신을 확정한 뒤의 확정 합계', async () => {
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'quoted', finalPrice: 96_800 });
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'answered', confirmedTotal: 15_360 });
    const prices = await loadSmtTrackPrices(7n);
    expect(prices).toEqual([
      { kind: 'pcb', block: 'PCB', line: null, refId: 21, state: 'confirmed', amount: 88_000, trackPrice: 96_800, setMismatch: null },
      { kind: 'stencil', block: null, line: 'STN-01', refId: 22, state: 'confirmed', amount: 88_000, trackPrice: 96_800, setMismatch: null },
      { kind: 'parts', block: 'PARTS', line: null, refId: 88, state: 'confirmed', amount: 15_360, trackPrice: 15_360, setMismatch: null },
    ]);
    expect(smtTrackAmountsOf(prices)).toEqual({ PCB: 88_000, PARTS: 15_360 });
    expect(smtTrackLineAmountsOf(prices)).toEqual({ 'STN-01': 88_000 });
  });

  it('메탈마스크가 확정 전이면 줄을 싣지 않는다 — SmartSMT 금액 그대로 보낼 수 있다(§19)', async () => {
    const prices = await loadSmtTrackPrices(7n);
    expect(smtTrackAmountsOf(prices)).toEqual({ PCB: null, PARTS: null });
    expect(smtTrackLineAmountsOf(prices)).toEqual({});
  });

  it('부품 진행 건의 세트 수가 견적과 다르면 확정가가 있어도 쓰지 않는다 — 주문된 의뢰는 묻지 않는다(§29)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['parts', 'smt'], quantity: 101 });
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'answered', confirmedTotal: 405_536, setQty: 6, spareQty: 0 });
    expect(await loadSmtTrackPrices(7n)).toEqual([
      { kind: 'parts', block: 'PARTS', line: null, refId: 88, state: 'pending', amount: null, trackPrice: null, setMismatch: { caseSets: 6, quoteSets: 101 } },
    ]);
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'answered', confirmedTotal: 2_278_542, setQty: 100, spareQty: 1 });
    expect((await loadSmtTrackPrices(7n))[0]).toMatchObject({ state: 'confirmed', amount: 2_278_542, setMismatch: null });
    db.spSmtOrder.findUnique.mockResolvedValue(order({ ctId: 501, orderedQuoteId: 70n }));
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'answered', confirmedTotal: 405_536, setQty: 6, spareQty: 0 });
    shop.smtShopLinkOf.mockResolvedValue({ state: 'ordered' });
    expect((await loadSmtTrackPrices(7n))[0]).toMatchObject({ state: 'confirmed', amount: 405_536, setMismatch: null });
    expect((db.spSmtQuote.findUnique.mock.calls.at(-1)?.[0] as { where: unknown }).where).toEqual({ id: 70n });
  });

  it('세트 수 칸이 빈 견적은 견적서 머리의 세트 수와 견준다(§29.5)', async () => {
    const envelope = JSON.stringify({ header: { quantities: { total_set_qty: 101 } }, quote: {} });
    db.spSmtQuote.findUnique.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? { envelope } : { id: 71n, processes: ['parts', 'smt'], quantity: null }),
    );
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'answered', confirmedTotal: 405_536, setQty: 6, spareQty: 0 });
    expect((await loadSmtTrackPrices(7n))[0]).toMatchObject({ state: 'pending', setMismatch: { caseSets: 6, quoteSets: 101 } });
  });

  it('담은 표시(orderedQuoteId)가 남아 있어도 주문된 것이 아니면 마지막 견적으로 본다 — 담김 · 취소 · 장바구니에서 뺌(§29.4)', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ ctId: 501, orderedQuoteId: 70n }));
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['parts', 'smt'], quantity: 101 });
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'answered', confirmedTotal: 405_536, setQty: 6, spareQty: 0 });
    for (const link of [{ state: 'cart' }, { state: 'canceled' }, null]) {
      shop.smtShopLinkOf.mockResolvedValue(link);
      expect((await loadSmtTrackPrices(7n))[0]).toMatchObject({ state: 'pending', amount: null, setMismatch: { caseSets: 6, quoteSets: 101 } });
      expect((db.spSmtQuote.findUnique.mock.calls.at(-1)?.[0] as { where: unknown }).where).toEqual({ id: 71n });
    }
  });

  it('검토 중에 적어 둔 확정 합계는 초안이다 — 회신 확정(answered) 전에는 쓰지 않는다', async () => {
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'reviewing', confirmedTotal: 15_360 });
    expect((await loadSmtTrackPrices(7n))[2]).toMatchObject({ kind: 'parts', state: 'pending', amount: null });
    // 가격만 적고 상태가 견적 대기인 PCB 도 확정이 아니다.
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'rfq', finalPrice: 96_800 });
    expect((await loadSmtTrackPrices(7n))[0]).toMatchObject({ state: 'pending', amount: null });
  });

  it('이어진 Case 가 없으면(없음 · 지워짐 · 취소) 트랙이 정하지 않는다 — 금액을 직접 넣는다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ kind: 'pcb', refId: 21n }, { kind: 'parts', refId: 88n }] }));
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'deleted', quoteStatus: 'quoted', finalPrice: 96_800 });
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'canceled', confirmedTotal: 15_360 });
    const prices = await loadSmtTrackPrices(7n);
    expect(prices.map((price) => [price.kind, price.state, price.refId])).toEqual([['pcb', 'unlinked', null], ['stencil', 'unlinked', null], ['parts', 'unlinked', null]]);
    expect(smtTrackAmountsOf(prices)).toEqual({});
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [] }));
    expect((await loadSmtTrackPrices(7n)).every((price) => price.state === 'unlinked')).toBe(true);
  });

  it('시키지 않은 파트는 싣지 않는다 — 없는 의뢰는 빈 목록', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'smt'] });
    expect((await loadSmtTrackPrices(7n)).map((price) => price.kind)).toEqual(['pcb']);
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await loadSmtTrackPrices(9n)).toEqual([]);
  });
});

describe('목록의 트랙 진행(견적관리, §15)', () => {
  const part = (orderRefId: bigint, kind: string, refId: bigint) => ({ orderRefId, kind, refId });
  const ALL = ['pcb', 'parts', 'smt'];
  beforeEach(() => {
    db.spSmtPart.findMany.mockResolvedValue([]);
    db.spOrderSpec.findMany.mockResolvedValue([]);
    db.spBomQuote.findMany.mockResolvedValue([]);
    db.spPcbRfq.findMany.mockResolvedValue([]);
  });
  const stepsOf = async (processes: string[] | null = ALL): Promise<unknown> =>
    (await loadSmtOrderTracks([{ id: 7n, processes, sets: 6 }])).get(7n);

  it('확정 전은 첫 일이 시작됐는가로 가른다 — PCB 는 협력사 견적요청, 부품은 검토 시작', async () => {
    db.spSmtPart.findMany.mockResolvedValue([part(7n, 'pcb', 21n), part(7n, 'parts', 88n)]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n, status: 'active', quoteStatus: 'rfq', finalPrice: null }]);
    db.spBomQuote.findMany.mockResolvedValue([{ id: 88n, status: 'requested', confirmedTotal: null, setQty: 6, spareQty: 0 }]);
    expect(await stepsOf()).toEqual([
      { kind: 'pcb', step: 'waiting', refId: 21 },
      { kind: 'parts', step: 'waiting', refId: 88 },
    ]);
    db.spPcbRfq.findMany.mockResolvedValue([{ specId: 21n }]);
    db.spBomQuote.findMany.mockResolvedValue([{ id: 88n, status: 'reviewing', confirmedTotal: 15_360, setQty: 6, spareQty: 0 }]);
    expect(await stepsOf()).toEqual([
      { kind: 'pcb', step: 'working', refId: 21 },
      { kind: 'parts', step: 'working', refId: 88 },
    ]);
  });

  it('확정은 상세의 금액과 같은 판정이다', async () => {
    db.spSmtPart.findMany.mockResolvedValue([part(7n, 'pcb', 21n), part(7n, 'parts', 88n)]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n, status: 'active', quoteStatus: 'quoted', finalPrice: 96_800 }]);
    db.spBomQuote.findMany.mockResolvedValue([{ id: 88n, status: 'answered', confirmedTotal: 15_360, setQty: 6, spareQty: 0 }]);
    expect(await stepsOf()).toEqual([
      { kind: 'pcb', step: 'confirmed', refId: 21 },
      { kind: 'parts', step: 'confirmed', refId: 88 },
    ]);
  });

  it('이어진 Case 가 없거나 지워졌으면 연결 없음 — 갈 곳(refId)도 없다. 시키지 않은 것은 싣지 않는다', async () => {
    db.spSmtPart.findMany.mockResolvedValue([part(7n, 'pcb', 21n)]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 21n, status: 'deleted', quoteStatus: 'quoted', finalPrice: 96_800 }]);
    expect(await stepsOf()).toEqual([
      { kind: 'pcb', step: 'unlinked', refId: null },
      { kind: 'parts', step: 'unlinked', refId: null },
    ]);
    expect(await stepsOf(['smt'])).toEqual([]);
  });

  it('메탈마스크도 PCB 와 같은 판정이다 — 협력사 견적요청 전 · 진행 중 · 확정(§19)', async () => {
    const steps = async (): Promise<unknown> => stepsOf(['stencil', 'smt']);
    expect(await steps()).toEqual([{ kind: 'stencil', step: 'unlinked', refId: null }]);
    db.spSmtPart.findMany.mockResolvedValue([part(7n, 'stencil', 22n)]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 22n, status: 'active', quoteStatus: 'rfq', finalPrice: null }]);
    expect(await steps()).toEqual([{ kind: 'stencil', step: 'waiting', refId: 22 }]);
    db.spPcbRfq.findMany.mockResolvedValue([{ specId: 22n }]);
    expect(await steps()).toEqual([{ kind: 'stencil', step: 'working', refId: 22 }]);
    db.spOrderSpec.findMany.mockResolvedValue([{ id: 22n, status: 'active', quoteStatus: 'quoted', finalPrice: 110_000 }]);
    expect(await steps()).toEqual([{ kind: 'stencil', step: 'confirmed', refId: 22 }]);
  });

  it('여러 의뢰를 한 번에 읽고 섞지 않는다 — 없으면 묻지 않는다', async () => {
    db.spSmtPart.findMany.mockResolvedValue([part(7n, 'pcb', 21n), part(8n, 'pcb', 22n)]);
    db.spOrderSpec.findMany.mockResolvedValue([
      { id: 21n, status: 'active', quoteStatus: 'rfq', finalPrice: null },
      { id: 22n, status: 'active', quoteStatus: 'quoted', finalPrice: 1_100 },
    ]);
    const tracks = await loadSmtOrderTracks([{ id: 7n, processes: ['pcb', 'smt'], sets: 6 }, { id: 8n, processes: ['pcb', 'smt'], sets: 6 }]);
    expect(tracks.get(7n)).toEqual([{ kind: 'pcb', step: 'waiting', refId: 21 }]);
    expect(tracks.get(8n)).toEqual([{ kind: 'pcb', step: 'confirmed', refId: 22 }]);
    expect(db.spOrderSpec.findMany).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    expect(await loadSmtOrderTracks([])).toEqual(new Map());
    expect(db.spSmtPart.findMany).not.toHaveBeenCalled();
  });
});

describe('견적서 계산에 끼우기', () => {
  const input: SmartsmtSheetInput = {
    lines: [{ code: 'SMT-P01', amount: 100_000 }],
    blocks: [
      { block: 'PCB', included: true, amount: 87_000 },
      { block: 'PARTS', included: true, amount: 15_360 },
      { block: 'SHIPPING', included: true, amount: null },
    ],
    partLines: [{ key: '0', qty: 50, unitPrice: 12, amount: 600 }],
    rates: { indirect: 10, profit: 10, vat: 10 },
  };
  const edits = { lineAmounts: {}, blockAmounts: { PCB: 1, PARTS: 2, SHIPPING: 5_000 }, partLines: { '0': { qty: 80, unitPrice: null } } };

  it('트랙이 정하는 블록은 트랙의 값만 쓴다 — 화면이 보낸 값 · 부품 줄 고침은 버린다', () => {
    const applied = applySmartsmtTrackAmounts(input, edits, { PCB: 88_000, PARTS: 20_000 });
    expect(applied.edits.blockAmounts).toEqual({ PCB: 88_000, PARTS: 20_000, SHIPPING: 5_000 });
    expect(applied.edits.partLines).toEqual({});
    const totals = computeSmartsmtSheet(applied.input, applied.edits);
    // SMT 공급가 = 100,000 + 10,000 + 11,000, 블록 = 88,000 + 20,000 + 5,000.
    expect(totals).toMatchObject({ smtSupplyPrice: 121_000, blockSum: 113_000, supplyPrice: 234_000, vat: 23_400, total: 257_400, complete: true });
  });

  it('확정 전인 블록은 금액 없음이다 — SmartSMT 가 낸 자동 금액으로 대신하지 않는다', () => {
    const applied = applySmartsmtTrackAmounts(input, edits, { PCB: null, PARTS: null });
    const totals = computeSmartsmtSheet(applied.input, applied.edits);
    expect(totals.unknownBlocks).toEqual(['PCB', 'PARTS']);
    expect(totals.complete).toBe(false);
    expect(applied.edits.blockAmounts).toEqual({ SHIPPING: 5_000 });
  });

  it('메탈마스크 줄은 확정된 값이 그 줄에 들어간다 — 직접공정비라 간접비 · 이윤이 붙는다. 견적서에 없는 줄은 넣지 않는다(§19)', () => {
    const sheet = { ...input, lines: [...input.lines, { code: 'STN-01', amount: 240_000 }] };
    const typed = { ...edits, lineAmounts: { 'STN-01': 1, 'SMT-P01': 90_000 } };
    const applied = applySmartsmtTrackAmounts(sheet, typed, {}, { 'STN-01': 200_000 });
    expect(applied.edits.lineAmounts).toEqual({ 'STN-01': 200_000, 'SMT-P01': 90_000 });
    expect(computeSmartsmtSheet(applied.input, applied.edits)).toMatchObject({ directCost: 290_000, indirectCost: 29_000, profit: 31_900 });
    // 확정 전이면 담당자가 고친 값 · SmartSMT 금액이 그대로 선다.
    expect(applySmartsmtTrackAmounts(sheet, typed, {}, {}).edits).toBe(typed);
    expect(applySmartsmtTrackAmounts(input, edits, {}, { 'STN-01': 200_000 }).edits).toBe(edits);
  });

  it('트랙이 정하지 않는 블록은 전처럼 직접 넣는다', () => {
    const applied = applySmartsmtTrackAmounts(input, edits, {});
    expect(applied.edits).toBe(edits);
    expect(applied.input).toBe(input);
    // 이 견적에서 사지 않는 블록은 건드리지 않는다.
    const noPcb = { ...input, blocks: input.blocks.map((block) => (block.block === 'PCB' ? { ...block, included: false } : block)) };
    expect(applySmartsmtTrackAmounts(noPcb, edits, { PCB: 88_000 }).edits).toBe(edits);
  });
});

describe('보낸 견적과 트랙', () => {
  it('박힌 금액이 지금 확정가와 같아야 한다 — 확정 전 · 다른 금액 · 빠진 블록은 다르다', () => {
    expect(smtReviewMatchesTracks({ PCB: 88_000, PARTS: 15_360, SHIPPING: 5_000 }, { PCB: 88_000, PARTS: 15_360 })).toBe(true);
    expect(smtReviewMatchesTracks({ PCB: 88_000 }, { PCB: 90_000 })).toBe(false);
    expect(smtReviewMatchesTracks({ PCB: 88_000 }, { PCB: null })).toBe(false);
    expect(smtReviewMatchesTracks({}, { PCB: 88_000 })).toBe(false);
    expect(smtReviewMatchesTracks({ SHIPPING: 5_000 }, {})).toBe(true);
  });

  it('주문 직전에 한 번 더 본다 — 트랙이 정하는 블록이 없으면 통과', async () => {
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'quoted', finalPrice: 96_800 });
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'answered', confirmedTotal: 15_360 });
    db.spSmtReview.findUnique.mockResolvedValue({ blockAmounts: { PCB: 88_000, PARTS: 15_360 } });
    expect(await smtQuoteMatchesTracks(7n, 71n)).toBe(true);
    // PCB 확정가가 그 뒤에 바뀌었다.
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'quoted', finalPrice: 110_000 });
    expect(await smtQuoteMatchesTracks(7n, 71n)).toBe(false);
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [] }));
    db.spSmtReview.findUnique.mockClear();
    expect(await smtQuoteMatchesTracks(7n, 71n)).toBe(true);
    expect(db.spSmtReview.findUnique).not.toHaveBeenCalled();
  });

  it('메탈마스크의 확정가는 보낸 견적을 막지 않는다 — 보낸 뒤에 정해지거나 바뀌어도 주문할 수 있다(§19)', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ kind: 'stencil', refId: 22n }] }));
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['stencil', 'smt'] });
    expect(await smtQuoteMatchesTracks(7n, 71n)).toBe(true);
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'quoted', finalPrice: 110_000 });
    expect(await smtQuoteMatchesTracks(7n, 71n)).toBe(true);
  });

  it('트랙의 금액이 바뀌면 보낸 견적을 임시 저장으로 되돌리고 담아 둔 카트 줄을 뺀다 — 의뢰를 잠근 채, 잠근 뒤의 마지막 견적으로', async () => {
    locked({ state: 'cart', latestQuoteId: 72n });
    expect(await unconfirmSmtQuote(7n, 'pcb 확정가 변경', log)).toBe(true);
    expect(shop.changeSmtCart).toHaveBeenCalledWith({ id: 7n }, expect.any(Function));
    expect(db.spSmtReview.updateMany).toHaveBeenCalledWith({ where: { quoteRefId: 72n, status: 'confirmed' }, data: { status: 'draft', confirmedAt: null, confirmedEnvelope: null } });
    expect(shop.releaseSmtCart).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({ id: 7n, ctId: 501 }));
  });

  it('주문된 의뢰 · 견적이 없는 의뢰 · 지워진 의뢰 · 결제 중인 의뢰는 건드리지 않는다. 풀 것이 없으면 카트도 그대로 둔다', async () => {
    for (const now of [{ state: 'ordered' }, { state: 'none', latestQuoteId: null }, null]) {
      locked(now);
      expect(await unconfirmSmtQuote(7n, 'x', log)).toBe(false);
    }
    shop.changeSmtCart.mockResolvedValueOnce({ paying: true });
    expect(await unconfirmSmtQuote(7n, 'x', log)).toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(db.spSmtReview.updateMany).not.toHaveBeenCalled();
    locked({ state: 'cart' });
    db.spSmtReview.updateMany.mockResolvedValue({ count: 0 });
    expect(await unconfirmSmtQuote(7n, 'x', log)).toBe(false);
    expect(shop.releaseSmtCart).not.toHaveBeenCalled();
  });

  it('진행 건들의 지금 모습 — 파트가 다른 건을 가리키거나 그 건을 고쳤으면 달라진다(§29.10)', async () => {
    const at = (ms: number) => new Date(Date.UTC(2026, 11, 25) + ms);
    const cases = { spec: 21n, specAt: at(0), bomAt: at(0) };
    db.spSmtPart.findMany.mockImplementation(() => Promise.resolve([{ kind: 'parts', refId: 88n }, { kind: 'pcb', refId: cases.spec }]));
    db.spOrderSpec.findMany.mockImplementation(() => Promise.resolve([{ id: 21n, updatedAt: cases.specAt }]));
    db.spBomQuote.findMany.mockImplementation(() => Promise.resolve([{ id: 88n, updatedAt: cases.bomAt }]));
    const stamp = () => smtCasesStamp(db as unknown as Parameters<typeof smtCasesStamp>[0], 7n);
    const before = await stamp();
    expect(await stamp()).toBe(before);
    expect(db.spOrderSpec.findMany).toHaveBeenCalledWith({ where: { id: { in: [21n] } }, select: { id: true, updatedAt: true } });
    expect(db.spBomQuote.findMany).toHaveBeenCalledWith({ where: { id: { in: [88n] } }, select: { id: true, updatedAt: true } });
    for (const change of [{ specAt: at(1) }, { specAt: at(0), bomAt: at(1) }, { bomAt: at(0), spec: 22n }]) {
      Object.assign(cases, change);
      expect(await stamp()).not.toBe(before);
    }
  });

  it('파트의 확정가 · 사양 · 부품이 바뀌면 그 의뢰를 찾아 푼다 — 파트가 아니면 아무 일도 없고, 실패해도 트랙의 저장을 막지 않는다', async () => {
    await expect(unconfirmSmtQuoteOfPart('pcb', 21n, log)).resolves.toBe(false);
    expect(db.spSmtPart.findFirst).toHaveBeenCalledWith({ where: { kind: { in: ['pcb'] }, refId: 21n }, select: { orderRefId: true } });
    expect(db.spSmtReview.updateMany).not.toHaveBeenCalled();
    db.spSmtPart.findFirst.mockResolvedValue({ orderRefId: 7n });
    await expect(unconfirmSmtQuoteOfPart('pcb', 21n, log, '사양')).resolves.toBe(true);
    expect(db.spSmtReview.updateMany).toHaveBeenCalledTimes(1);
    await unconfirmSmtQuoteOfPart('bom', 88n, log, '부품');
    expect(db.spSmtPart.findFirst).toHaveBeenLastCalledWith({ where: { kind: { in: ['parts'] }, refId: 88n }, select: { orderRefId: true } });
    db.spSmtPart.findFirst.mockRejectedValue(new Error('db down'));
    await expect(unconfirmSmtQuoteOfPart('bom', 88n, log)).resolves.toBe(false);
  });
});
