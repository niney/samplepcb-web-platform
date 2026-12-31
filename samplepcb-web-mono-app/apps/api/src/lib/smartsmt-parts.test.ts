import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Materials from './smartsmt-materials';
import type * as BomQuote from './bom-quote';
import type * as SmartsmtShopOrder from './smartsmt-shop-order';

// SMT 의뢰의 이행 파트 — 만들기와 요약(docs §13.6). DB · 파일서버 · 카트는 흉내다.
const { db, tx, files, shopLink, lockOrder, materials, draftReview, reevaluate, selectParts, oldParts, closeRfqs } = vi.hoisted(() => {
  // 파트 줄은 의뢰를 잠근 뒤에 잇고 옮기고 지운다(§34.5) — 잠근 쪽(tx)과 밖(db)이 같은 흉내다.
  const [createPart, updateParts, deleteParts] = [vi.fn(), vi.fn(), vi.fn()];
  // 옛 Case 의 지금 모습 — 처음 볼 때(db)와 잠근 뒤(tx)가 같은 흉내를 읽는다. 사이에 바꾸면 그사이 누가 손댄 것이다.
  const findSpec = vi.fn();
  const findBom = vi.fn();
  const askedPcb = vi.fn();
  const askedBom = vi.fn();
  const txMock = {
    $queryRaw: vi.fn(),
    spSmtPart: { create: createPart, updateMany: updateParts, deleteMany: deleteParts },
    spQuote: { create: vi.fn() },
    spOrderSpec: { create: vi.fn(), findUnique: findSpec, updateMany: vi.fn() },
    spPcbRfq: { aggregate: askedPcb },
    spBomRfq: { aggregate: askedBom },
    spFile: { create: vi.fn() },
    spBomQuote: { create: vi.fn(), update: vi.fn(), findUnique: findBom, updateMany: vi.fn() },
    spBomQuoteItem: { createMany: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    spBomQuoteCandidate: { findMany: vi.fn(), createMany: vi.fn() },
    spBomQuoteSheet: { createMany: vi.fn() },
    spBomAnalysisRun: { findUnique: vi.fn(), create: vi.fn() },
    spBomAnalysisSheet: { createMany: vi.fn(), findMany: vi.fn() },
    spBomAnalysisComponent: { findMany: vi.fn(), createMany: vi.fn() },
  };
  return {
    tx: txMock,
    db: {
      spSmtOrder: { findUnique: vi.fn() },
      spSmtQuote: { findUnique: vi.fn(), findMany: vi.fn() },
      spSmtPart: { create: createPart, count: vi.fn(), deleteMany: deleteParts, updateMany: updateParts },
      spBomQuoteItem: { findMany: vi.fn() },
      spSmtSupplied: { findFirst: vi.fn() },
      spFile: { findFirst: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
      spBomQuote: { findUnique: findBom, deleteMany: vi.fn() },
      spBomRfq: { count: vi.fn(), aggregate: askedBom },
      spBomPo: { count: vi.fn() },
      spBomQuoteSelectionEvent: { count: vi.fn() },
      spBomQuoteItemReview: { count: vi.fn() },
      spOrderSpec: { findUnique: findSpec, deleteMany: vi.fn() },
      spQuote: { deleteMany: vi.fn() },
      spPcbRfq: { count: vi.fn(), aggregate: askedPcb },
      spPcbPo: { findMany: vi.fn(), count: vi.fn() },
      $transaction: vi.fn(),
    },
    files: { download: vi.fn(), upload: vi.fn(), remove: vi.fn() },
    shopLink: vi.fn(),
    materials: { spec: vi.fn(), bom: vi.fn() },
    lockOrder: vi.fn(),
    draftReview: vi.fn(),
    reevaluate: vi.fn(),
    selectParts: vi.fn(),
    oldParts: vi.fn(),
    closeRfqs: vi.fn(),
  };
});
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ downloadFromFileServer: files.download, uploadToFileServer: files.upload, deleteFromFileServer: files.remove }));
// 의뢰 잠그기(docs §29.10)는 lib/smartsmt-shop-order.test.ts 가 본다 — 여기서는 잠근 뒤의 값으로 움직이는지만.
vi.mock('./smartsmt-shop-order', async (original) => ({ smtCurrentQuoteOf: (await original<typeof SmartsmtShopOrder>()).smtCurrentQuoteOf, smtShopLinkOf: shopLink, withSmtOrder: lockOrder }));
// 보낸 견적 풀기(docs §13.8)는 lib/smartsmt-pricing.test.ts 가 본다 — 여기서는 불렀는지만.
vi.mock('./smartsmt-pricing', () => ({ draftSmtReview: draftReview }));
// 후보를 다시 판정하는 것(docs §29.8)과 후보에서 견적서의 부품을 고르는 것(§34.2)은 lib/bom-quote-reprice.test.ts 가 본다 — 여기서는 어느 행을 맡겼는지만.
vi.mock('./bom-quote', async (original) => ({ ...(await original<typeof BomQuote>()), reevaluateQuoteCandidates: reevaluate, selectQuotedParts: selectParts }));
// 견적요청 닫기는 견적을 취소할 때(lib/bom-quote-cancel.ts)와 같은 함수다 — 여기서는 같은 트랜잭션에서 불렀는지만.
vi.mock('./bom-rfq', () => ({ closeRfqsForQuote: closeRfqs }));
// 옛 수량의 부품인가(docs §31.3)는 lib/smartsmt-old-parts.test.ts 가 본다 — 여기서는 그때 다시 만들 수 있는지만.
vi.mock('./smartsmt-old-parts', () => ({ loadSmtOldParts: oldParts }));
// 자재 입고 판정(docs §13.7)은 lib/smartsmt-materials.test.ts 가 본다 — 시킨 파트 읽기만 진짜를 쓴다.
vi.mock('./smartsmt-materials', async (original) => ({
  ...(await original<typeof Materials>()),
  specMaterial: materials.spec,
  bomMaterial: materials.bom,
}));

const { SMT_BOM_OWNER_MB_ID, createSmtPart, keepSmtParts, loadSmtParts, settleSmtParts, smtPcbSpecOf, smtStencilSpecOf, syncSmtParts } = await import('./smartsmt-parts');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;

// 실제로 받은 모양(판 14, 주문 78c74200f339) — 거버 앱의 상태 키.
const SPEC_INPUTS = {
  traceSpace: 0.15239999999999998, minHole: 0.3, layers: 6, thickness: 1.6, copper: 1, maxWidth: 175.997, maxHeight: 94.996, qty: '10',
  panel: 'No', edgerail: 'No', kindpcb: 'FR-4', material: 'TG130-140', pcbThickness: '1.6', silkscreen: '흰색', surfaceFinish: 'HASL(lead)',
  copperWeights: '1oz', goldfingers: 'No', viaProcess: 'Tenting', etest: 'Flying', cutting: 'Single', solderMask: 'green', halfHole: 'no',
  differentDesign: '1', finishedCopperAdvance: '0.5oz', currentKind: 'Advance', currentOrderType: 'sample',
};
const envelope = (over: { spec?: unknown; pcb?: Record<string, unknown>; header?: Record<string, unknown>; partsRef?: string | null } = {}) => ({
  header: {
    processes: ['pcb', 'parts', 'stencil', 'smt'],
    quantities: { make_set_qty: 5, spare_set_qty: 1, total_set_qty: 6, price_set_qty: 10, order_type: 'sample' },
    assembly_sides: 'BOTH',
    metal_mask_sets: 1,
    user_edits: over.spec === undefined ? { pcb_spec_inputs: SPEC_INPUTS } : { pcb_spec_inputs: over.spec },
    ...over.header,
  },
  quote: {
    integrated: {
      blocks: [
        { block: 'PCB', amount: null, source_qty: null, detail: { price_inputs: { qty: 10, layers: 6 } }, ...over.pcb },
        ...(over.partsRef === null ? [] : [{ block: 'PARTS', quote_ref: over.partsRef ?? '1747', detail: { lines: [] } }]),
      ],
    },
  },
});

describe('견적서 → PCB 프로젝트 사양', () => {
  it('거버 앱의 상태 키를 프로젝트 키로 옮긴다 — 크기 · 패턴 간격 · 최소 홀은 프로젝트의 표기로', () => {
    const part = smtPcbSpecOf(envelope(), 6);
    expect(part).toMatchObject({ category: 'advance', orderCategory: 'sample', qty: 10 });
    expect(part.spec).toEqual({
      width: '175.997', length: '94.996', pcbThickness: '1.6', minTraceSpacing: '6/6mil', minHole: '0.3mm', layers: '6',
      panel: 'No', edgeRail: 'No', kindPcb: 'FR-4', material: 'TG130-140', silkscreen: '흰색', surfaceFinish: 'HASL(lead)',
      copperWeights: '1oz', goldFingers: 'No', viaProcess: 'Tenting', etest: 'Flying', cutting: 'Single', solderMask: 'green',
      halfHole: 'no', differentDesign: '1', finishedCopperAdvance: '0.5oz',
    });
    // 따로 옮긴 칸(수량 · 종류 · 원래 이름)은 사양에 남지 않는다.
    for (const key of ['qty', 'currentKind', 'currentOrderType', 'traceSpace', 'maxWidth', 'kindpcb', 'thickness', 'copper']) expect(part.spec).not.toHaveProperty(key);
  });

  it('수량은 PCB 블록이 센 수가 먼저다 — 없으면 사양의 수량 · 가격 수량 · 세트 수 · 견적 수량 순', () => {
    expect(smtPcbSpecOf(envelope({ pcb: { source_qty: 5 } }), 6).qty).toBe(5);
    expect(smtPcbSpecOf(envelope({ spec: {}, pcb: { detail: {} } }), 6).qty).toBe(10); // quantities.price_set_qty
    expect(smtPcbSpecOf(envelope({ spec: {}, pcb: { detail: {} }, header: { quantities: {} } }), 6).qty).toBe(6);
    expect(smtPcbSpecOf(envelope({ spec: {}, pcb: { detail: {} }, header: { quantities: {} } }), null).qty).toBe(1);
  });

  it('사양 칸이 없는 옛 견적서는 가격을 물은 값과 거버에서 잰 크기로 채운다', () => {
    const part = smtPcbSpecOf(envelope({ spec: {}, pcb: { source_qty: 10, detail: { price_inputs: { currentOrderType: 'sample', layers: 4, qty: 10 }, width_mm: 68.999, height_mm: 37.998 } } }), 6);
    expect(part).toMatchObject({ category: 'standard', orderCategory: 'sample', qty: 10 });
    expect(part.spec).toEqual({ width: '68.999', length: '37.998', layers: '4' });
  });

  // 버전 "17" 부터 고객 사양 칸에 크기 · 수량이 없다 — Advance 는 PCB 블록에도 잰 크기가 없어 진행 건의 크기가 비었다(§27.2).
  it('크기가 고객 사양에 없으면 header.pcb_spec 에서 채운다 — 금액을 내지 않은 Advance 도 크기가 있다', () => {
    const { maxWidth, maxHeight, qty, ...customer } = SPEC_INPUTS;
    const v17 = envelope({ spec: customer, pcb: { detail: {} }, header: { pcb_spec: { ...SPEC_INPUTS, maxWidth, maxHeight, qty: Number(qty) } } });
    expect(smtPcbSpecOf(v17, 6)).toEqual(smtPcbSpecOf(envelope(), 6));
    // 어디에도 없으면 비운다.
    expect(smtPcbSpecOf(envelope({ spec: customer, pcb: { detail: {} } }), 6).spec).not.toHaveProperty('width');
  });

  it('종류 · 구분 — Standard/Advance/Flexible, 양산은 mass. mil 로 안 떨어지는 간격은 mm 로 둔다', () => {
    expect(smtPcbSpecOf(envelope({ spec: { currentKind: 'Standard' } }), 1).category).toBe('standard');
    expect(smtPcbSpecOf(envelope({ spec: { currentKind: 'Flexible' } }), 1).category).toBe('flexible');
    expect(smtPcbSpecOf(envelope({ spec: { currentOrderType: 'mass' } }), 1).orderCategory).toBe('mass');
    expect(smtPcbSpecOf(envelope({ spec: {}, header: { strategy: 'MASS', quantities: {} } }), 1).orderCategory).toBe('mass');
    expect(smtPcbSpecOf(envelope({ spec: { traceSpace: 0.2 } }), 1).spec.minTraceSpacing).toBe('0.2mm');
  });

  it('FPCB — SmartSMT 가 보낸 일반 PCB 의 종류 · 재질은 FPCB 의 것으로 바꾸고, 두께 · 표면처리는 받은 대로 둔다(§34)', () => {
    // 12-30 실측(견적 #263) — 제작 규격만 FPCB 이고 나머지는 일반 PCB 의 기본값이다.
    const rigid = { ...SPEC_INPUTS, currentKind: 'FPCB', layers: 2 };
    const part = smtPcbSpecOf(envelope({ spec: rigid }), 1);
    expect(part.category).toBe('flexible');
    expect(part.spec).toMatchObject({ kindPcb: 'FPCB', material: 'POLYAMIDE', pcbThickness: '1.6', surfaceFinish: 'HASL(lead)', solderMask: 'green' });
    // 고객이 고른 FPCB 의 값이 오면 그대로 쓴다. 비어 와도 채운다.
    expect(smtPcbSpecOf(envelope({ spec: { ...rigid, kindpcb: 'Rigid-Flex', material: 'PET', pcbThickness: '0.13' } }), 1).spec).toMatchObject({ kindPcb: 'Rigid-Flex', material: 'PET', pcbThickness: '0.13' });
    expect(smtPcbSpecOf(envelope({ spec: { currentKind: 'FPCB' } }), 1).spec).toMatchObject({ kindPcb: 'FPCB', material: 'POLYAMIDE' });
    // 일반 PCB 는 손대지 않는다.
    expect(smtPcbSpecOf(envelope(), 1).spec).toMatchObject({ kindPcb: 'FR-4', material: 'TG130-140' });
    expect(smtPcbSpecOf(envelope({ spec: { ...SPEC_INPUTS, currentKind: 'Stencil' } }), 1)).toMatchObject({ category: 'standard', spec: { kindPcb: 'FR-4' } });
  });

  it('메탈마스크 — 견적서에 없는 제작 사양은 기본값, 면은 조립 면, 수량은 세트 수(§19)', () => {
    const base = { framework: 'nonFramework', size: '300x400', stThickness: '0.12' };
    expect(smtStencilSpecOf(envelope({ header: { assembly_sides: 'DOUBLE', metal_mask_sets: 2 } }))).toEqual({
      category: 'metalMask', orderCategory: 'sample', qty: 2, spec: { ...base, stencilSide: 'Both Side' },
    });
    expect(smtStencilSpecOf(envelope({ header: { assembly_sides: 'SINGLE' } }))).toMatchObject({ qty: 1, spec: { ...base, stencilSide: 'Top Side' } });
    // 모르는 면 · 이상한 세트 수 — 면은 비우고 한 장으로.
    expect(smtStencilSpecOf(envelope({ header: { assembly_sides: null, metal_mask_sets: 0 } }))).toMatchObject({ qty: 1, spec: base });
    expect(smtStencilSpecOf({})).toMatchObject({ category: 'metalMask', orderCategory: 'sample', qty: 1, spec: base });
  });
});

const order = (over: Record<string, unknown> = {}) => ({ id: 7n, orderId: 'O-1', title: 'MAIN', ctId: 501, orderedQuoteId: 70n, latestQuoteId: 70n, parts: [], ...over });
const PAID = { state: 'ordered', ctId: 501, ctStatus: '입금', bucket: 'OD', odId: 'OD' };
type LockedWork = (client: typeof tx, now: unknown) => unknown;
/** 잠그고 보니 이런 의뢰다 — 처음 읽은 값에 over 를 덮는다. null 이면 지워진 의뢰. */
const lockedAs =
  (over: Record<string, unknown> | null) =>
  async (_key: unknown, work: LockedWork): Promise<unknown> => {
    const first = await (db.spSmtOrder.findUnique as () => Promise<Record<string, unknown>>)();
    const link = await (shopLink as () => Promise<{ state: string } | null>)();
    return work(tx, over === null ? null : { ...first, state: link?.state ?? 'none', ...over });
  };

const NOT_ASKED = { _count: 0, _max: { updatedAt: null } };

beforeEach(() => {
  vi.clearAllMocks();
  tx.$queryRaw.mockResolvedValue([{ updatedAt: new Date(0) }]);
  db.spPcbRfq.aggregate.mockResolvedValue(NOT_ASKED);
  db.spBomRfq.aggregate.mockResolvedValue(NOT_ASKED);
  db.spSmtOrder.findUnique.mockResolvedValue(order());
  db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'parts', 'stencil', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()) });
  db.spSmtQuote.findMany.mockResolvedValue([{ id: 70n }, { id: 69n }]);
  db.spFile.findFirst.mockResolvedValue({ pathToken: 'smt-gerber-token', originFileName: 'MAIN.zip' });
  db.spFile.findMany.mockResolvedValue([]);
  db.spBomQuote.findUnique.mockResolvedValue({ id: 1747n, mbId: 'apibot' });
  db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active' });
  db.spPcbRfq.count.mockResolvedValue(0);
  db.spPcbPo.findMany.mockResolvedValue([]);
  db.spPcbPo.count.mockResolvedValue(0);
  reevaluate.mockResolvedValue({ needed: 0, updated: 0, errorCodes: [] });
  selectParts.mockResolvedValue(new Map());
  oldParts.mockResolvedValue(null);
  // 옮기기 직전에 잠그고 읽는 의뢰의 지금 값 — 기본은 처음 읽은 그대로다.
  lockOrder.mockImplementation((_key: unknown, work: LockedWork) => lockedAs({})(_key, work));
  draftReview.mockResolvedValue(1);
  db.spSmtPart.count.mockResolvedValue(0);
  db.spSmtPart.updateMany.mockResolvedValue({ count: 1 });
  db.spBomQuoteItem.findMany.mockResolvedValue([]);
  db.spSmtSupplied.findFirst.mockResolvedValue(null);
  db.spBomRfq.count.mockResolvedValue(0);
  db.spBomPo.count.mockResolvedValue(0);
  db.spBomQuoteSelectionEvent.count.mockResolvedValue(0);
  db.spBomQuoteItemReview.count.mockResolvedValue(0);
  db.spSmtPart.create.mockResolvedValue({});
  db.spSmtPart.deleteMany.mockResolvedValue({ count: 0 });
  db.$transaction.mockImplementation((arg: unknown) =>
    typeof arg === 'function' ? (arg as (client: typeof tx) => Promise<unknown>)(tx) : Promise.all(arg as Promise<unknown>[]),
  );
  tx.spQuote.create.mockResolvedValue({ id: 'quote-uuid' });
  tx.spOrderSpec.create.mockResolvedValue({ id: 21800n });
  tx.spBomQuote.create.mockResolvedValue({ id: 1800n });
  tx.spBomQuoteItem.findMany.mockResolvedValue([]);
  tx.spBomQuoteCandidate.findMany.mockResolvedValue([]);
  tx.spBomAnalysisRun.findUnique.mockResolvedValue(null);
  tx.spBomAnalysisSheet.findMany.mockResolvedValue([]);
  tx.spBomAnalysisComponent.findMany.mockResolvedValue([]);
  shopLink.mockResolvedValue(PAID);
  materials.spec.mockResolvedValue({ received: false, shortLabel: '생산 중' });
  materials.bom.mockResolvedValue({ received: false, shortLabel: '조달 중' });
  files.download.mockResolvedValue({ buffer: Buffer.from('PK'), contentType: 'application/zip' });
  files.upload.mockResolvedValue([{ uploadFileName: 'stored.zip', originFileName: 'MAIN.zip', pathToken: 'copy-token', size: 2 }]);
  files.remove.mockResolvedValue(undefined);
});

describe('이행 파트의 지금', () => {
  it('결제된 의뢰 — 시킨 공정은 만들 수 있다', async () => {
    expect(await loadSmtParts(7n)).toEqual([
      { kind: 'pcb', requested: true, refId: null, quoteRowId: 70, creatable: true, blockReason: null, summary: null, received: false, stale: false, changedParts: null, oldParts: null, holdReason: null, stamp: null },
      { kind: 'stencil', requested: true, refId: null, quoteRowId: 70, creatable: true, blockReason: null, summary: null, received: false, stale: false, changedParts: null, oldParts: null, holdReason: null, stamp: null },
      { kind: 'parts', requested: true, refId: null, quoteRowId: 70, creatable: true, blockReason: null, summary: null, received: false, stale: false, changedParts: null, oldParts: null, holdReason: null, stamp: null },
    ]);
    // 재료는 주문한 견적에서 읽고, 제조 파일은 그 의뢰의 견적들 가운데 가장 최근 것을 쓴다.
    expect(db.spSmtQuote.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 70n } }));
    expect((db.spFile.findFirst.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ refType: 'sp_smt_quote', refId: { in: [70n, 69n] }, slot: 'gerber_archive' });
  });

  it.each([
    ['입금 전(주문만)', { ...PAID, ctStatus: '주문' }],
    ['장바구니에만 담김', { ...PAID, state: 'cart', ctStatus: '쇼핑' }],
    ['담은 적 없음', null],
    ['주문 취소', { ...PAID, state: 'canceled', ctStatus: '취소' }],
  ])('%s — 결제를 묻지 않는다: 견적부터 그 트랙의 프로세스를 탄다(§13.8)', async (_label, link) => {
    shopLink.mockResolvedValue(link);
    expect((await loadSmtParts(7n)).map((part) => [part.creatable, part.blockReason])).toEqual([[true, null], [true, null], [true, null]]);
  });

  it('시키지 않은 공정 · 제조 파일이 없는 의뢰 · BOM 견적을 못 잇는 의뢰', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'parts', 'smt'], quantity: 6, envelope: JSON.stringify(envelope({ partsRef: null })) });
    db.spFile.findFirst.mockResolvedValue(null);
    expect((await loadSmtParts(7n)).map((part) => [part.kind, part.requested, part.blockReason])).toEqual([
      ['pcb', true, 'NO_GERBER'],
      ['stencil', false, 'NOT_REQUESTED'],
      ['parts', true, 'NO_BOM_QUOTE'],
    ]);
    // 서비스 계정의 견적이 아니면 잇지 않는다(다른 환경의 번호가 고객 견적과 겹칠 수 있다).
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: null, quantity: 6, envelope: JSON.stringify(envelope()) });
    db.spBomQuote.findUnique.mockResolvedValue({ id: 1747n, mbId: 'hong123' });
    const parts = await loadSmtParts(7n);
    expect(parts.find((part) => part.kind === 'parts')).toMatchObject({ requested: true, blockReason: 'NO_BOM_QUOTE' });
    // 공정 목록이 없는 견적서는 전부 시킨 것으로 본다.
    expect(parts.every((part) => part.requested)).toBe(true);
  });

  it('만든 파트는 Case 번호와 진행 한 줄을 준다 — 발주가 여럿이면 가장 덜 간 것', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ kind: 'pcb', refId: 21800n }, { kind: 'parts', refId: 1800n }] }));
    db.spPcbRfq.count.mockResolvedValue(2);
    db.spPcbPo.findMany.mockResolvedValue([{ status: 'produced' }, { status: 'eq_requested' }]);
    db.spBomQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) =>
      Promise.resolve(where.id === 1800n ? { status: 'reviewing' } : { id: 1747n, mbId: 'apibot' }),
    );
    db.spBomRfq.count.mockResolvedValue(1);
    const parts = await loadSmtParts(7n);
    expect(parts[0]).toEqual({ kind: 'pcb', requested: true, refId: 21800, quoteRowId: 70, creatable: false, blockReason: null, summary: '협력사 견적 2건 · 발주 2건 (확인 요청)', received: false, stale: false, changedParts: null, oldParts: null, holdReason: null, stamp: expect.any(String) as string });
    expect(parts[2]).toEqual({ kind: 'parts', requested: true, refId: 1800, quoteRowId: 70, creatable: false, blockReason: null, summary: '협력사 견적 1건 · 발주 전', received: false, stale: false, changedParts: null, oldParts: null, holdReason: null, stamp: expect.any(String) as string });
    // 관리자 발주만 센다(MD 의 하위 발주는 빼고).
    expect(db.spPcbPo.findMany).toHaveBeenCalledWith({ where: { specId: 21800n, parentPartnerId: 0n }, select: { status: true } });
  });

  it('입고 확인된 파트는 그렇게 알린다 — 조립을 여는 신호(docs §13.7)', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ kind: 'pcb', refId: 21800n }, { kind: 'parts', refId: 1800n }] }));
    db.spPcbPo.findMany.mockResolvedValue([{ status: 'produced' }]);
    db.spBomQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) =>
      Promise.resolve(where.id === 1800n ? { status: 'reviewing' } : { id: 1747n, mbId: 'apibot' }),
    );
    db.spBomPo.count.mockResolvedValue(2);
    materials.spec.mockResolvedValue({ received: true, shortLabel: '입고 완료' });
    const parts = await loadSmtParts(7n);
    expect(parts[0]).toMatchObject({ kind: 'pcb', received: true, summary: '협력사 견적 0건 · 발주 1건 (생산 완료) · 입고 완료' });
    expect(parts[2]).toMatchObject({ kind: 'parts', received: false, summary: '협력사 견적 0건 · 발주 2건' });
    expect(materials.spec).toHaveBeenCalledWith(21800n);
    expect(materials.bom).toHaveBeenCalledWith(1800n);
  });

  it('그 트랙에서 Case 를 지웠으면 파트가 없는 것으로 본다 — 다시 만들 수 있다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ kind: 'pcb', refId: 21800n }, { kind: 'parts', refId: 1800n }] }));
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'deleted' });
    db.spBomQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) =>
      Promise.resolve(where.id === 1800n ? { status: 'canceled' } : { id: 1747n, mbId: 'apibot' }),
    );
    const parts = await loadSmtParts(7n);
    expect(parts.map((part) => [part.kind, part.refId, part.creatable])).toEqual([['pcb', null, true], ['stencil', null, true], ['parts', null, true]]);
  });

  it('없는 의뢰는 빈 목록', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await loadSmtParts(9n)).toEqual([]);
  });
});

describe('이행 파트 만들기', () => {
  it('PCB — 제조 파일의 사본을 올리고, 견적 대기 프로젝트를 고객 없이 만든 뒤 파트로 잇는다', async () => {
    // 만든 뒤 다시 읽을 때는 파트가 있다.
    db.spSmtOrder.findUnique.mockResolvedValueOnce(order()).mockResolvedValue(order({ parts: [{ kind: 'pcb', refId: 21800n }] }));
    const result = await createSmtPart(7n, 'pcb', 'admin', log);
    expect(result).toMatchObject({ ok: true, part: { kind: 'pcb', refId: 21800, creatable: false, summary: '협력사 견적 0건 · 발주 전' } });

    // 파일은 사본 — 의뢰의 파일과 같은 토큰을 쓰지 않는다.
    expect(files.download).toHaveBeenCalledWith('smt-gerber-token');
    expect(files.upload).toHaveBeenCalledWith([{ buffer: Buffer.from('PK'), filename: 'MAIN.zip', mimetype: 'application/zip' }], 'gerber');
    const quote = (tx.spQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(quote).toMatchObject({ category: 'advance', orderCategory: 'sample', qty: 10, autoPrice: null, priceVersion: 'smt-part' });
    const spec = (tx.spOrderSpec.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(spec).toMatchObject({ mbId: null, quoteId: 'quote-uuid', projectName: '[SMT] MAIN', category: 'advance', qty: 10, quoteStatus: 'rfq' });
    expect(spec.message).toContain('SMT 의뢰 O-1');
    expect(spec).not.toHaveProperty('ctId');
    expect((tx.spFile.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data).toMatchObject({
      refType: 'sp_order_spec', refId: 21800n, pathToken: 'copy-token', fileType: 'gerber',
    });
    expect(db.spSmtPart.create).toHaveBeenCalledWith({ data: { orderRefId: 7n, kind: 'pcb', refId: 21800n, quoteRefId: 70n, createdBy: 'admin' } });
  });

  const stencilQuote = (header: Record<string, unknown> = {}) => ({
    processes: ['stencil', 'smt'],
    quantity: 6,
    envelope: JSON.stringify(envelope({ header: { assembly_sides: 'DOUBLE', metal_mask_sets: 2, metal_mask_supply: 'TURNKEY', ...header } })),
    files: null,
  });

  it('메탈마스크 — 견적서를 받으면 PCB 트랙의 Case(metalMask)를 만든다(§19)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(stencilQuote());
    shopLink.mockResolvedValue(null);
    await syncSmtParts(7n, log);
    const spec = (tx.spOrderSpec.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(spec).toMatchObject({ mbId: null, projectName: '[SMT 메탈마스크] MAIN', category: 'metalMask', qty: 2, quoteStatus: 'rfq' });
    expect(spec.specJson).toEqual({ framework: 'nonFramework', size: '300x400', stThickness: '0.12', stencilSide: 'Both Side' });
    // 요청사항은 협력사도 읽는다 — 판매가 · 원가 이야기를 싣지 않는다.
    expect(spec.message).toContain('TOP · BOT');
    expect(spec.message).not.toContain('원가');
    // 제조 파일은 PCB 와 마찬가지로 사본이다.
    expect((tx.spFile.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data).toMatchObject({ refId: 21800n, pathToken: 'copy-token', fileType: 'gerber' });
    expect(db.spSmtPart.create).toHaveBeenCalledWith({ data: { orderRefId: 7n, kind: 'stencil', refId: 21800n, quoteRefId: 70n, createdBy: 'auto' } });
  });

  it('메탈마스크 Case — 진행 한 줄과 입고는 PCB 와 같은 규칙이다(§19)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(stencilQuote());
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ id: 3n, kind: 'stencil', refId: 21801n, quoteRefId: 70n }] }));
    db.spPcbRfq.count.mockResolvedValue(1);
    db.spPcbPo.findMany.mockResolvedValue([{ status: 'produced' }]);
    materials.spec.mockResolvedValue({ received: true, shortLabel: '입고 완료' });
    const stencil = (await loadSmtParts(7n)).find((part) => part.kind === 'stencil');
    expect(stencil).toEqual({
      kind: 'stencil', requested: true, refId: 21801, quoteRowId: 70, creatable: false, blockReason: null, received: true, stale: false, changedParts: null, oldParts: null, holdReason: null, stamp: expect.any(String) as string,
      summary: '협력사 견적 1건 · 발주 1건 (생산 완료) · 입고 완료',
    });
  });

  it('고객 것을 다시 쓰는 의뢰(REUSE)는 자동으로 만들지 않는다 — 단추로는 만들 수 있다(§19)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(stencilQuote({ metal_mask_supply: 'REUSE' }));
    shopLink.mockResolvedValue(null);
    await syncSmtParts(7n, log);
    expect(tx.spOrderSpec.create).not.toHaveBeenCalled();
    expect((await loadSmtParts(7n)).find((part) => part.kind === 'stencil')).toMatchObject({ creatable: true, blockReason: null });
  });

  it('이미 입고 확인 · 받지 않음으로 적은 메탈마스크에는 Case 를 만들지 않는다(§19)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(stencilQuote());
    for (const action of ['received', 'waived']) {
      db.spSmtSupplied.findFirst.mockResolvedValue({ action });
      expect(await createSmtPart(7n, 'stencil', 'admin', log)).toEqual({ ok: false, error: 'SETTLED' });
    }
    db.spSmtSupplied.findFirst.mockResolvedValue({ action: 'undone' });
    expect((await loadSmtParts(7n)).find((part) => part.kind === 'stencil')).toMatchObject({ creatable: true });
  });

  it('Case 없는 PCB 를 입고 확인 · 받지 않음으로 적었으면 진행 건을 만들지 않는다 — 되돌리면 만들 수 있다(§34.4)', async () => {
    db.spSmtSupplied.findFirst.mockImplementation(({ where }: { where: { kind: string } }) => Promise.resolve(where.kind === 'pcb' ? { action: 'received' } : null));
    const pcbOf = async () => (await loadSmtParts(7n)).find((part) => part.kind === 'pcb');
    expect(await pcbOf()).toMatchObject({ creatable: false, blockReason: 'SETTLED' });
    expect((await loadSmtParts(7n)).find((part) => part.kind === 'stencil')).toMatchObject({ creatable: true, blockReason: null });
    expect(await createSmtPart(7n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'SETTLED' });
    db.spSmtSupplied.findFirst.mockResolvedValue({ action: 'undone' });
    expect(await pcbOf()).toMatchObject({ creatable: true });
  });

  it('부품 — BOM 견적의 고른 시트 줄만 복제한다. 내부 소유 · 요청 상태 · 협력사 선정은 비운다', async () => {
    const item = (rowIdx: number, sheet: number | null, over: Record<string, unknown> = {}) => ({
      id: BigInt(rowIdx), quoteId: 1747n, analysisComponentId: 900n, rowIdx, included: true, mpn: `MPN-${String(rowIdx)}`, manufacturerName: null, description: null,
      bomQty: 1, orderQty: 6, matchStatus: 'auto', matchEvidence: null, searchRequirements: null, recommendedCandidateKey: 'k', selectedCandidateKey: 'k',
      selectionSource: 'auto', partId: 5n, selectedOffer: { supplier: 'Mouser', unitPriceKrw: 100 }, selectedRfqItemId: 77n, lineTotalKrw: new Prisma.Decimal(600),
      fulfillment: 'normal', fulfillmentOn: null, sourceRow: { ref: 'R1' }, sourceSheetIndex: sheet, sourceSheetName: 'BOM', ...over,
    });
    db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
      Promise.resolve(
        include === undefined
          ? { id: 1747n, mbId: 'apibot' }
          : {
              id: 1747n, mbId: 'apibot', sourceKind: 'upload', fileName: 'bom.xlsx', procurementMode: 'sample', setQty: 5, spareQty: 1, itemsTotal: 690191,
              shippingFee: 30000, managementFee: 25000, finalTotal: 745191, usdKrwRateUsed: new Prisma.Decimal(1347.42), exchangeRateSnapshot: null,
              partnerFxRates: null, uncostedCount: 2,
              items: [item(0, 0), item(1, 1), item(2, null)],
              sheets: [{ sheetIndex: 0, selected: true }, { sheetIndex: 1, selected: false }],
            },
      ),
    );
    // 복제본의 줄은 넣은 순서대로 번호를 받는다(줄 0 → 5000, 줄 2 → 5001). 원본 후보는 줄 0 에 둘, 줄 2 에 하나.
    tx.spBomQuoteItem.findMany.mockResolvedValue([
      { id: 5000n, rowIdx: 0, sourceSheetIndex: 0, mpn: 'MPN-0' },
      { id: 5001n, rowIdx: 2, sourceSheetIndex: null, mpn: 'MPN-2' },
    ]);
    const candidate = (id: bigint, quoteItemId: bigint, candidateKey: string) => ({
      id, quoteId: 1747n, quoteItemId, candidateKey, technicalRank: 1, status: 'ok', selectionMode: 'exact', safety: 'safe', autoEligible: true,
      mpn: 'MPN', manufacturerName: 'Yageo', payload: { candidateKey, offers: [{ supplier: 'Mouser' }] },
    });
    tx.spBomQuoteCandidate.findMany
      .mockResolvedValueOnce([candidate(1n, 0n, 'a'), candidate(2n, 0n, 'b'), candidate(3n, 2n, 'c')])
      .mockResolvedValueOnce([]);
    await createSmtPart(7n, 'parts', 'admin', log);
    // 후보(다른 공급 조건)도 옮긴다 — 고른 줄의 후보만 읽고, 복제본의 줄 번호로 바꿔 넣는다(§13.12).
    expect(tx.spBomQuoteCandidate.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { quoteId: 1747n, quoteItemId: { in: [0n, 2n] } } }));
    const copied = (tx.spBomQuoteCandidate.createMany.mock.calls[0]?.[0] as { data: Record<string, unknown>[] }).data;
    expect(copied.map((row) => [row.quoteId, row.quoteItemId, row.candidateKey])).toEqual([[1800n, 5000n, 'a'], [1800n, 5000n, 'b'], [1800n, 5001n, 'c']]);
    expect(copied[0]).toMatchObject({ technicalRank: 1, selectionMode: 'exact', safety: 'safe', autoEligible: true, payload: { candidateKey: 'a', offers: [{ supplier: 'Mouser' }] } });
    const quote = (tx.spBomQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(quote).toMatchObject({ mbId: SMT_BOM_OWNER_MB_ID, title: '[SMT] MAIN', status: 'requested', buildStatus: 'ready', setQty: 5, spareQty: 1, itemsTotal: 690191 });
    expect(quote).not.toHaveProperty('ctId');
    expect(quote).not.toHaveProperty('activeAnalysisRunId');
    expect(quote.adminMemo).toContain('#1747');
    const rows = (tx.spBomQuoteItem.createMany.mock.calls[0]?.[0] as { data: Record<string, unknown>[] }).data;
    // 고르지 않은 시트(1)의 줄은 옮기지 않는다. 수동 줄(시트 없음)은 옮긴다.
    expect(rows.map((row) => row.rowIdx)).toEqual([0, 2]);
    expect(rows[0]).toMatchObject({ quoteId: 1800n, mpn: 'MPN-0', orderQty: 6, selectedOffer: { supplier: 'Mouser', unitPriceKrw: 100 }, selectedRfqItemId: null, analysisComponentId: 900n });
    expect(rows[0]?.matchEvidence).toBe(Prisma.DbNull);
    expect(db.spSmtPart.create).toHaveBeenCalledWith({ data: { orderRefId: 7n, kind: 'parts', refId: 1800n, quoteRefId: 70n, createdBy: 'admin' } });
    // 파일은 건드리지 않는다.
    expect(files.upload).not.toHaveBeenCalled();
  });

  it('부품 — 시트와 활성 분석도 옮겨 복제본의 것으로 삼는다(공급사 최신 시세 조회가 시작되도록, §13.15)', async () => {
    const item = (rowIdx: number, analysisComponentId: bigint | null) => ({
      id: BigInt(rowIdx), quoteId: 1747n, analysisComponentId, rowIdx, included: true, mpn: `MPN-${String(rowIdx)}`, sourceSheetIndex: 0,
      bomQty: 1, orderQty: 6, matchStatus: 'auto', matchEvidence: null, searchRequirements: null, selectedOffer: null, sourceRow: null,
    });
    const sheet = { id: 1n, quoteId: 1747n, sheetIndex: 0, sheetName: 'BOM', status: 'parsed', componentCount: 2, selected: true, failureReason: null, warnings: ['w'] };
    db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
      Promise.resolve(
        include === undefined
          ? { id: 1747n, mbId: 'apibot' }
          : {
              id: 1747n, mbId: 'apibot', activeAnalysisRunId: 600n, sourceKind: 'upload', fileName: 'bom.xlsx', procurementMode: 'sample', setQty: 5, spareQty: 1,
              itemsTotal: 1, shippingFee: 0, managementFee: 0, finalTotal: 1, usdKrwRateUsed: null, exchangeRateSnapshot: null, partnerFxRates: null, uncostedCount: 0,
              items: [item(0, 900n), item(1, 901n), item(2, 555n), item(3, null)],
              sheets: [sheet],
            },
      ),
    );
    tx.spBomAnalysisRun.findUnique.mockResolvedValue({
      id: 600n, quoteId: 1747n, engineJobId: 'job-original', engine: 'sp-engine', schemaVersion: '1', parserVersion: 'p', sourceFile: 'bom.xlsx',
      engineModel: null, promptVersion: null, status: 'completed', summary: { components: 2 }, headers: [], failures: [], completedAt: new Date('2026-12-05T00:00:00Z'),
      sheets: [{ id: 10n, analysisRunId: 600n, sheetIndex: 0, sheetName: 'BOM', status: 'parsed', componentCount: 2, columnCount: 8, failureReason: null, payload: { sheet_index_0based: 0 } }],
    });
    tx.spBomAnalysisRun.create.mockResolvedValue({ id: 700n });
    tx.spBomAnalysisSheet.findMany.mockResolvedValue([{ id: 20n, sheetIndex: 0 }]);
    const component = (id: bigint, engineComponentId: string) => ({
      id, analysisRunId: 600n, analysisSheetId: 10n, engineComponentId, sourceRows: [2], referenceDesignators: ['R1'], partNumber: 'P', manufacturer: null,
      componentType: null, description: null, quantity: 1, packageCode: null, reviewStatus: 'ok', confidence: 0.9, searchText: 'P', payload: { component_id: engineComponentId },
    });
    tx.spBomAnalysisComponent.findMany
      .mockResolvedValueOnce([component(900n, 'c-a'), component(901n, 'c-b')])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 3000n, engineComponentId: 'c-a' }, { id: 3001n, engineComponentId: 'c-b' }]);
    await createSmtPart(7n, 'parts', 'admin', log);
    // 시트는 고름째 옮긴다.
    expect(tx.spBomQuoteSheet.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ quoteId: 1800n, sheetIndex: 0, sheetName: 'BOM', selected: true, warnings: ['w'] })] });
    // 분석 실행은 복제본 것으로 새로 만든다 — 엔진 잡 번호는 원본의 것이라 비운다.
    const run = (tx.spBomAnalysisRun.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(run).toMatchObject({ quoteId: 1800n, engineJobId: null, engine: 'sp-engine', status: 'completed', summary: { components: 2 } });
    expect(tx.spBomAnalysisSheet.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ analysisRunId: 700n, sheetIndex: 0, columnCount: 8 })] });
    const components = (tx.spBomAnalysisComponent.createMany.mock.calls[0]?.[0] as { data: Record<string, unknown>[] }).data;
    expect(components.map((row) => [row.analysisRunId, row.analysisSheetId, row.engineComponentId])).toEqual([[700n, 20n, 'c-a'], [700n, 20n, 'c-b']]);
    expect(tx.spBomQuote.update).toHaveBeenCalledWith({ where: { id: 1800n }, data: { activeAnalysisRunId: 700n } });
    // 견적 줄의 추출 근거는 복제본의 분석 행으로 바꾼다. 옮기지 못한 행(555)은 그대로, 없던 것은 없는 대로.
    const rows = (tx.spBomQuoteItem.createMany.mock.calls[0]?.[0] as { data: Record<string, unknown>[] }).data;
    expect(rows.map((row) => row.analysisComponentId)).toEqual([3000n, 3001n, 555n, null]);
  });

  it('부품 — 복제본의 줄이 원본과 짝이 맞지 않으면 후보를 옮기지 않는다(줄은 그대로)', async () => {
    db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
      Promise.resolve(
        include === undefined
          ? { id: 1747n, mbId: 'apibot' }
          : {
              id: 1747n, mbId: 'apibot', sourceKind: 'upload', fileName: 'bom.xlsx', procurementMode: 'sample', setQty: 5, spareQty: 1, itemsTotal: 1,
              shippingFee: 0, managementFee: 0, finalTotal: 1, usdKrwRateUsed: null, exchangeRateSnapshot: null, partnerFxRates: null, uncostedCount: 0,
              items: [{ id: 1n, quoteId: 1747n, rowIdx: 0, mpn: 'MPN-0', sourceSheetIndex: null, included: true, bomQty: 1, orderQty: 6, matchStatus: 'auto' }],
              sheets: [],
            },
      ),
    );
    // 번호 순서로 읽은 줄의 MPN 이 다르다.
    tx.spBomQuoteItem.findMany.mockResolvedValue([{ id: 5000n, rowIdx: 0, sourceSheetIndex: null, mpn: 'OTHER' }]);
    expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
    expect(tx.spBomQuoteItem.createMany).toHaveBeenCalledTimes(1);
    expect(tx.spBomQuoteCandidate.findMany).not.toHaveBeenCalled();
    expect(tx.spBomQuoteCandidate.createMany).not.toHaveBeenCalled();
  });

  it('부품 — 견적서의 부품 줄(고객 제공 · NC · 고친 수량)에 맞춰 복제하고 합계를 다시 센다(§25)', async () => {
    const krwOffer = {
      supplier: 'digikey', supplierSku: 'S', packaging: null, breakQty: 1, unitPrice: 100, currency: 'KRW', unitPriceKrw: 100, moq: 1,
      orderMultiple: null, stock: 1000, priceBreaks: [{ qty: 1, price: 100 }], fetchedAt: '2026-12-18T00:00:00Z', pinned: false,
    };
    const item = (rowIdx: number, refs: string[]) => ({
      id: BigInt(rowIdx), quoteId: 1747n, analysisComponentId: null, rowIdx, included: true, mpn: `MPN-${String(rowIdx)}`, sourceSheetIndex: null,
      bomQty: refs.length, orderQty: refs.length * 6, matchStatus: 'auto', matchEvidence: null, searchRequirements: null, selectedOffer: krwOffer,
      lineTotalKrw: new Prisma.Decimal(refs.length * 600), fulfillment: 'normal', fulfillmentOn: null, sourceRow: { referenceDesignators: refs },
    });
    db.spSmtQuote.findUnique.mockResolvedValue({
      processes: ['pcb', 'parts', 'stencil', 'smt'], metalMaskSupply: 'TURNKEY', partsCustomerAll: false, quantity: 6, files: null,
      envelope: JSON.stringify({
        ...envelope(),
        header: { ...envelope().header, user_edits: { parts_qty_overrides: { '2': 3 }, nc_overrides: { U20: true } } },
        quote: {
          integrated: {
            blocks: [{
              block: 'PARTS', quote_ref: '1747', detail: {
                lines: [
                  { row_idx: 0, refs: ['C1'], qty: 6, supply: 'TURNKEY', mount: 'SMT' },
                  { row_idx: 1, refs: ['C4'], qty: 6, supply: 'CUSTOMER', mount: 'SMT' },
                  { row_idx: 2, refs: ['C7'], qty: 18, supply: 'TURNKEY', mount: 'SMT' },
                  { row_idx: 3, refs: ['U16', 'U20'], qty: 6, supply: 'TURNKEY', mount: 'SMT' },
                  { row_idx: 4, refs: ['C12'], qty: 0, supply: 'TURNKEY', mount: 'NC' },
                ],
              },
            }],
          },
        },
      }),
    });
    db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
      Promise.resolve(
        include === undefined
          ? { id: 1747n, mbId: 'apibot' }
          : {
              id: 1747n, mbId: 'apibot', sourceKind: 'upload', fileName: 'bom.xlsx', procurementMode: 'sample', setQty: 6, spareQty: 0, itemsTotal: 3600,
              shippingFee: 3000, managementFee: 0, finalTotal: 6600, usdKrwRateUsed: null, exchangeRateSnapshot: null, partnerFxRates: null, uncostedCount: 0,
              items: [item(0, ['C1']), item(1, ['C4']), item(2, ['C7']), item(3, ['U16', 'U20']), item(4, ['C12'])],
              sheets: [],
            },
      ),
    );
    expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
    const rows = (tx.spBomQuoteItem.createMany.mock.calls[0]?.[0] as { data: Record<string, unknown>[] }).data;
    expect(rows.map((row) => [row.rowIdx, row.included, row.fulfillment, row.bomQty, row.orderQty])).toEqual([
      [0, true, 'normal', 1, 6], // 그대로
      [1, false, 'customer_supply', 1, 6], // 고객 제공 — 사지 않는다
      [2, true, 'normal', 3, 18], // 고친 수량
      [3, true, 'normal', 1, 6], // U20 을 NC 로
      [4, false, 'normal', 1, 6], // NC 줄
    ]);
    expect(rows[2]).toMatchObject({ lineTotalKrw: 1800 });
    const quote = (tx.spBomQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    // 산 줄만 센다 — 600 + 1800 + 600. 운송료는 원본 그대로.
    expect(quote).toMatchObject({ itemsTotal: 3000, finalTotal: 6000, shippingFee: 3000, uncostedCount: 0 });
    expect(quote.adminMemo).toContain('4행을 고쳤습니다');
    // 한 세트 수량이 바뀐 두 행의 후보만 지금 수량으로 다시 판정한다(§29.8).
    expect(reevaluate).toHaveBeenCalledWith(1800n, [2, 3], []);
  });

  it('부품 — 옛 디지키 대체품 단가(달러 한 개 값)는 세트 수가 같아도 비우고, 그 행의 후보를 다시 판정한다(§32)', async () => {
    const item = (rowIdx: number, refs: string[], unitPrice: number, old: boolean) => ({
      id: BigInt(rowIdx), quoteId: 1747n, analysisComponentId: null, rowIdx, included: true, mpn: `MPN-${String(rowIdx)}`, sourceSheetIndex: null,
      bomQty: refs.length, orderQty: refs.length * 6, matchStatus: 'manual', matchEvidence: { selectedReplacementSources: old ? ['digikey_substitution'] : [] }, searchRequirements: null,
      selectedOffer: {
        supplier: 'digikey', supplierSku: 'S', packaging: old ? null : 'Cut Tape', breakQty: 1, unitPrice, currency: 'KRW', unitPriceKrw: unitPrice, moq: old ? null : 1,
        orderMultiple: null, stock: 1000, priceBreaks: [{ qty: 1, price: unitPrice }], fetchedAt: '2026-12-24T00:00:00Z', pinned: true,
      },
      lineTotalKrw: new Prisma.Decimal(refs.length * 6 * unitPrice), fulfillment: 'normal', fulfillmentOn: null, sourceRow: { referenceDesignators: refs },
    });
    db.spSmtQuote.findUnique.mockResolvedValue({
      processes: ['pcb', 'parts', 'stencil', 'smt'], metalMaskSupply: 'TURNKEY', partsCustomerAll: false, quantity: 6, files: null,
      envelope: JSON.stringify({
        ...envelope(),
        quote: { integrated: { blocks: [{ block: 'PARTS', quote_ref: '1747', detail: { lines: [
          { row_idx: 0, refs: ['C1'], qty: 6, supply: 'TURNKEY', mount: 'SMT', any_vendor_agreed: true },
          { row_idx: 1, refs: ['LF1', 'LF3'], qty: 12, supply: 'TURNKEY', mount: 'SMT', any_vendor_agreed: true },
        ] } }] } },
      }),
    });
    db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
      Promise.resolve(
        include === undefined
          ? { id: 1747n, mbId: 'apibot' }
          : {
              id: 1747n, mbId: 'apibot', sourceKind: 'upload', fileName: 'bom.xlsx', procurementMode: 'mass', setQty: 6, spareQty: 0, itemsTotal: 609,
              shippingFee: 0, managementFee: 0, finalTotal: 609, usdKrwRateUsed: null, exchangeRateSnapshot: null, partnerFxRates: null, uncostedCount: 0,
              items: [item(0, ['C1'], 100, false), item(1, ['LF1', 'LF3'], 0.75, true)],
              sheets: [],
            },
      ),
    );
    expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
    const quote = (tx.spBomQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(quote).toMatchObject({ itemsTotal: 600, finalTotal: 600, uncostedCount: 1 });
    expect(quote.adminMemo).toContain('디지키 대체품 1행은 옛 방식으로 받은 단가');
    expect(quote.adminMemo, '견적서의 줄에 맞추느라 고친 행은 없다').not.toContain('행을 고쳤습니다');
    const rows = (tx.spBomQuoteItem.createMany.mock.calls[0]?.[0] as { data: Record<string, unknown>[] }).data;
    expect(rows.map((row) => [row.orderQty, row.lineTotalKrw === null])).toEqual([[6, false], [12, true]]);
    // 수량은 그대로지만 후보에 그 단가가 남아 있다 — 담당자가 다시 고르지 못하게 새 규칙으로 판정한다.
    expect(reevaluate).toHaveBeenCalledWith(1800n, [], [1]);
  });

  it('부품 — 견적서의 부품 줄이 다른 세트 수로 왔으면(QTY_MISMATCH) 견적의 세트 수로 다시 센다(§29)', async () => {
    const offer = {
      supplier: 'unikeyic', supplierSku: 'S', packaging: null, breakQty: 1, unitPrice: 100, currency: 'KRW', unitPriceKrw: 100, moq: 1,
      orderMultiple: null, stock: 1000, priceBreaks: [{ qty: 1, price: 100 }, { qty: 100, price: 80 }], fetchedAt: '2026-12-24T00:00:00Z', pinned: false,
    };
    db.spSmtQuote.findUnique.mockResolvedValue({
      processes: ['pcb', 'parts', 'stencil', 'smt'], metalMaskSupply: 'TURNKEY', partsCustomerAll: false, quantity: 101, files: null,
      envelope: JSON.stringify({
        ...envelope(),
        quote: {
          integrated: {
            blocks: [{
              block: 'PARTS', quote_ref: '1747', included: true, source_qty: 6, reason: 'QTY_MISMATCH',
              detail: { qty_mismatch: { assembled_qty: 101, source_qty: 6 }, lines: [{ row_idx: 0, refs: ['U16', 'U20'], qty: 12, supply: 'TURNKEY', mount: 'SMT', nc_refs: [] }] },
            }],
          },
        },
      }),
    });
    let readOriginalAt = 0;
    db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
      Promise.resolve(
        include === undefined
          ? { id: 1747n, mbId: 'apibot' }
          : (readOriginalAt = Date.now()) && {
              id: 1747n, mbId: 'apibot', sourceKind: 'upload', fileName: 'bom.xlsx', procurementMode: 'mass', setQty: 6, spareQty: 0, itemsTotal: 1200,
              shippingFee: 0, managementFee: 0, finalTotal: 1200, usdKrwRateUsed: null, exchangeRateSnapshot: null, partnerFxRates: null, uncostedCount: 0,
              items: [{
                id: 1n, quoteId: 1747n, analysisComponentId: null, rowIdx: 0, included: true, mpn: 'SN74', sourceSheetIndex: null, bomQty: 2, orderQty: 12,
                matchStatus: 'auto', matchEvidence: null, searchRequirements: null, selectedOffer: offer, lineTotalKrw: new Prisma.Decimal(1200),
                fulfillment: 'normal', fulfillmentOn: null, sourceRow: { referenceDesignators: ['U16', 'U20'] },
              }],
              sheets: [],
            },
      ),
    );
    expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
    const quote = (tx.spBomQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    // 202개 × 80원(100개 구간).
    expect(quote).toMatchObject({ setQty: 101, spareQty: 0, itemsTotal: 16_160, finalTotal: 16_160 });
    expect(quote.adminMemo).toContain('101세트로 다시 셌습니다');
    // 만든 시각은 원본을 읽기 직전이다 — 그 뒤에 원본이 다시 골라졌는지 가린다(§31.3).
    expect(readOriginalAt).toBeGreaterThanOrEqual((quote.createdAt as Date).getTime());
    expect((tx.spBomQuoteItem.createMany.mock.calls[0]?.[0] as { data: unknown[] }).data).toMatchObject([{ bomQty: 2, orderQty: 202, lineTotalKrw: 16_160 }]);
    // 후보는 6세트로 판정한 것이다 — 101세트로 다시 판정한다(§29.8). 엔진이 답하지 않아도 진행 건은 만든다.
    expect(reevaluate).toHaveBeenCalledWith(1800n, [0], []);
    reevaluate.mockRejectedValueOnce(new Error('engine down'));
    expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
    expect(log.warn).toHaveBeenCalled();
  });

  // 12-31 실측(의뢰 593859892ca3): 견적을 받고 14분 뒤 원본의 C7 이 바뀌었다 — [다시 만들기]를 누르면 다시 요청하지 않은 그 변경까지 들어왔다.
  describe('부품 — 받은 견적서의 부품으로 만든다(§34.2)', () => {
    const priced = (unitPriceKrw: number, supplier = 'digikey') => ({
      supplier, supplierSku: `${supplier}-1`, packaging: null, breakQty: 1, unitPrice: unitPriceKrw, currency: 'KRW', unitPriceKrw, moq: 1, orderMultiple: null, stock: 1000,
      priceBreaks: [{ qty: 1, price: unitPriceKrw }], fetchedAt: '2026-12-30T00:00:00Z', pinned: false,
    });
    const item = (rowIdx: number, ref: string, over: Record<string, unknown> = {}) => ({
      id: BigInt(rowIdx + 1), quoteId: 1747n, analysisComponentId: null, rowIdx, included: true, mpn: 'NOW', manufacturerName: 'VCC', sourceSheetIndex: null, bomQty: 1, orderQty: 6,
      matchStatus: 'manual', matchEvidence: null, searchRequirements: null, selectedOffer: priced(100, 'unikeyic'), lineTotalKrw: new Prisma.Decimal(600), fulfillment: 'normal',
      fulfillmentOn: null, sourceRow: { referenceDesignators: [ref] }, ...over,
    });
    const line = (rowIdx: number, ref: string, over: Record<string, unknown> = {}) => ({
      row_idx: rowIdx, refs: [ref], qty: 6, supply: 'TURNKEY', mount: 'SMT', name: 'QUOTED', mpn: 'QUOTED', manufacturer: 'Samsung', supplier: 'digikey', supplier_sku: 'digikey-1', ...over,
    });
    const QUOTED = { mpn: 'QUOTED', manufacturer: 'Samsung', supplier: 'digikey', supplierSku: 'digikey-1' };
    const received = (lines: Record<string, unknown>[], items: Record<string, unknown>[], block: Record<string, unknown> = {}, detail: Record<string, unknown> = {}): void => {
      db.spSmtQuote.findUnique.mockResolvedValue({
        processes: ['pcb', 'parts', 'stencil', 'smt'], quantity: 6, files: null,
        envelope: JSON.stringify({ ...envelope(), quote: { integrated: { blocks: [{ block: 'PARTS', quote_ref: '1747', included: true, ...block, detail: { lines, ...detail } }] } } }),
      });
      db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
        Promise.resolve(
          include === undefined
            ? { id: 1747n, mbId: 'apibot' }
            : {
                id: 1747n, mbId: 'apibot', sourceKind: 'upload', fileName: 'bom.xlsx', procurementMode: 'sample', setQty: 6, spareQty: 0, itemsTotal: 600 * items.length,
                shippingFee: 0, managementFee: 0, finalTotal: 600 * items.length, usdKrwRateUsed: null, exchangeRateSnapshot: null, partnerFxRates: null, uncostedCount: 0, items, sheets: [],
              },
        ),
      );
    };
    const wantedOf = () => (selectParts.mock.calls[0]?.[1] as { row: { rowIdx: number }; part: unknown }[]).map(({ row, part }) => [row.rowIdx, part]);
    const madeRows = () => (tx.spBomQuoteItem.createMany.mock.calls[0]?.[0] as { data: Record<string, unknown>[] }).data;
    const madeQuote = () => (tx.spBomQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;

    it('받은 뒤 원본에서 바뀐 줄은 견적서의 부품으로 되돌리고 합계를 다시 센다 — 메모에 남긴다', async () => {
      const items = [item(0, 'C7'), item(1, 'R1', { mpn: 'quoted', manufacturerName: 'SAMSUNG', selectedOffer: { supplier: 'DigiKey', supplierSku: 'DIGIKEY-1' } })];
      received([line(0, 'C7'), line(1, 'R1')], items);
      selectParts.mockResolvedValue(new Map([[1n, { ...items[0], mpn: 'QUOTED', manufacturerName: 'Samsung', matchStatus: 'auto', selectedOffer: priced(10), lineTotalKrw: new Prisma.Decimal(60) }]]));
      expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
      // 다른 줄만 맡긴다 — 대소문자만 다른 R1 은 같은 부품이다.
      expect(wantedOf()).toEqual([[0, QUOTED]]);
      expect(selectParts.mock.calls[0]?.[0]).toMatchObject({ id: 1747n, setQty: 6 });
      expect(madeRows().map((row) => [row.rowIdx, row.mpn, row.matchStatus, Number(row.lineTotalKrw)])).toEqual([[0, 'QUOTED', 'auto', 60], [1, 'quoted', 'manual', 600]]);
      expect(madeQuote()).toMatchObject({ itemsTotal: 660, finalTotal: 660 });
      expect(madeQuote().adminMemo).toContain('견적을 받은 뒤 원본에서 바뀐 1줄(C7)은 견적서의 부품으로 되돌렸습니다');
      expect(madeQuote().adminMemo).not.toContain('찾지 못해');
    });

    it('후보에서 찾지 못한 줄은 원본대로 두고 알린다', async () => {
      received(Array.from({ length: 7 }, (_, index) => line(index, `C${String(index)}`)), Array.from({ length: 7 }, (_, index) => item(index, `C${String(index)}`)));
      expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
      expect(madeRows().map((row) => row.mpn)).toEqual(Array.from({ length: 7 }, () => 'NOW'));
      expect(madeQuote()).toMatchObject({ itemsTotal: 4200 });
      expect(madeQuote().adminMemo).toContain('7줄(C0 · C1 · C2 · C3 · C4 외 2줄)은 견적서의 부품을 후보에서 찾지 못해 원본대로입니다 — 그 줄을 확인해야 회신을 확정할 수 있습니다');
      expect(madeQuote().adminMemo).not.toContain('되돌렸습니다');
      // 담당자가 그 줄을 확인해야 확정되게 견적서의 부품을 줄에 남긴다(@sp/utils bomQuoteMissingQuotedPart).
      expect(madeRows().map((row) => row.sourceRow)).toEqual(Array.from({ length: 7 }, (_, index) => ({ referenceDesignators: [`C${String(index)}`], quotedPart: QUOTED })));
    });

    // 견적서의 주문 수량은 견적서의 부품을 최소 수량으로 올린 값이다 — 최소 5,000개짜리의 수량으로 다른 부품을 5,000개 사면 안 된다.
    it('찾지 못한 줄은 견적서의 주문 수량을 쓰지 않고 필요한 수에서 다시 센다 — 부품이 같은 줄은 견적서의 수량 그대로다', async () => {
      const same = { mpn: 'QUOTED', manufacturerName: 'Samsung', selectedOffer: priced(1), lineTotalKrw: new Prisma.Decimal(6) };
      received(
        [line(0, 'R1', { qty: 5000 }), line(1, 'R2', { qty: 5000 }), line(2, 'R3', { qty: 5000 }), line(3, 'R4', { refs: ['R4', 'R5'], nc_refs: ['R5'], qty: 5000 })],
        // 원본은 견적 뒤에 10세트로 바뀌었다(주문 수량 10) — 첫 줄은 최소 1개, 둘째 줄은 최소 50개인 다른 부품이고, 넷째 줄은 두 자리 중 하나가 미실장이다.
        [item(0, 'R1', { orderQty: 10 }), item(1, 'R2', { orderQty: 50, selectedOffer: { ...priced(2, 'unikeyic'), moq: 50 }, lineTotalKrw: new Prisma.Decimal(100) }), item(2, 'R3', same),
          item(3, 'R4', { bomQty: 2, orderQty: 20, sourceRow: { referenceDesignators: ['R4', 'R5'] } })],
      );
      expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
      expect(madeRows().map((row) => [row.mpn, row.orderQty, Number(row.lineTotalKrw)])).toEqual([['NOW', 6, 600], ['NOW', 50, 100], ['QUOTED', 5000, 5000], ['NOW', 6, 600]]);
      expect(madeRows().map((row) => 'quotedPart' in (row.sourceRow as object))).toEqual([true, true, false, true]);
    });

    it('담당자가 SMT 상세에서 원본의 부품을 바꾼 줄(§12.18)은 되돌리지 않는다 — 담당자가 정한 것이라 다시 묻지도 않는다', async () => {
      received(
        [line(0, 'R1', { qty: 5000 }), line(1, 'R2'), line(2, 'R3')],
        [item(0, 'R1', { selectionSource: 'admin' }), item(1, 'R2', { selectionSource: 'partner' }), item(2, 'R3', { selectionSource: 'customer' })],
      );
      expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
      expect(wantedOf()).toEqual([[2, QUOTED]]);
      expect(madeRows().map((row) => [row.mpn, row.orderQty, 'quotedPart' in (row.sourceRow as object)])).toEqual([['NOW', 6, false], ['NOW', 6, false], ['NOW', 6, true]]);
      expect(madeQuote().adminMemo).toContain('1줄(R3)은 견적서의 부품을 후보에서 찾지 못해');
    });

    it('부품 줄이 다른 세트 수로 계산돼 온 견적은 원본이 맞다 — SmartSMT 가 새 수량으로 다시 고른 것이다(§29)', async () => {
      received([line(0, 'C7')], [item(0, 'C7')], { reason: 'QTY_MISMATCH' }, { qty_mismatch: { source: 101, assembled: 6 } });
      expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
      expect(selectParts).not.toHaveBeenCalled();
      expect(madeRows()[0]).toMatchObject({ mpn: 'NOW' });
    });

    // 12-31 실측: 견적마다 십여 줄이 품번 없이(품명만) 온다 — 원본의 행도 고르지 않은 채 BOM 의 글만 갖고 있다.
    it('구매 조건 없이 온 줄 — 원본에도 구매 조건이 없으면 같다. 원본에서 나중에 골랐으면 고르지 않은 줄로 되돌린다', async () => {
      const none = { mpn: '', manufacturer: '', supplier: null, supplier_sku: null };
      const items = [item(0, 'C1', { mpn: '12pF/50V/1005', manufacturerName: null, matchStatus: 'none', selectedOffer: null, lineTotalKrw: null }), item(1, 'C2')];
      received([line(0, 'C1', { ...none, name: '12pF' }), line(1, 'C2', { ...none, name: '10pF' })], items);
      expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
      expect(wantedOf()).toEqual([[1, { mpn: '', manufacturer: '', supplier: '', supplierSku: '' }]]);
    });

    it('사지 않는 줄 · 견적서에 없는 줄 · 부품 칸이 없던 옛 견적서는 견주지 않는다', async () => {
      const { mpn, manufacturer, supplier, supplier_sku, ...old } = line(4, 'C4');
      expect([mpn, manufacturer, supplier, supplier_sku]).toHaveLength(4);
      received(
        [line(0, 'C0', { supply: 'CUSTOMER' }), line(1, 'C1', { mount: 'NC' }), line(2, 'C2', { qty: 0 }), line(3, 'C3'), old],
        [item(0, 'C0'), item(1, 'C1'), item(2, 'C2'), item(3, 'C3', { included: false }), item(4, 'C4'), item(5, 'C5')],
      );
      expect(await createSmtPart(7n, 'parts', 'admin', log)).toMatchObject({ ok: true });
      expect(wantedOf()).toEqual([]);
      expect(madeQuote().adminMemo).not.toContain('견적서의 부품을');
    });
  });

  it('고객이 보내는 메탈마스크 · 줄이 모두 고객 제공인 부품은 시킨 것이 아니다 — 만들지 않는다(§25)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({
      processes: ['pcb', 'parts', 'stencil', 'smt'], metalMaskSupply: 'CUSTOMER', partsCustomerAll: true, quantity: 6, files: null, envelope: JSON.stringify(envelope()),
    });
    expect(await createSmtPart(7n, 'stencil', 'admin', log)).toEqual({ ok: false, error: 'NOT_REQUESTED' });
    expect(await createSmtPart(7n, 'parts', 'admin', log)).toEqual({ ok: false, error: 'NOT_REQUESTED' });
    const views = await loadSmtParts(7n);
    expect(views.map((view) => [view.kind, view.requested])).toEqual([['pcb', true], ['stencil', false], ['parts', false]]);
  });

  it('만들 수 없는 파트는 이유를 준다 — 아무것도 만들지 않는다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['parts', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()), files: null });
    expect(await createSmtPart(7n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'NOT_REQUESTED' });
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'parts', 'stencil', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()), files: null });
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ kind: 'pcb', refId: 21800n, quoteRefId: 70n }] }));
    expect(await createSmtPart(7n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'ALREADY_EXISTS' });
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await createSmtPart(9n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(files.upload).not.toHaveBeenCalled();
    expect(db.spSmtPart.create).not.toHaveBeenCalled();
  });

  it('제조 파일을 옮기지 못하면 만들지 않는다', async () => {
    files.download.mockResolvedValue(null);
    expect(await createSmtPart(7n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'FILE_COPY_FAILED' });
    files.download.mockRejectedValue(new Error('file server down'));
    expect(await createSmtPart(7n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'FILE_COPY_FAILED' });
    expect(tx.spOrderSpec.create).not.toHaveBeenCalled();
  });

  it('같은 파트를 동시에 두 번 누르면 진 쪽은 만든 Case 를 되돌리고 ALREADY_EXISTS 로 답한다', async () => {
    db.spSmtPart.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' }));
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteId: 'quote-uuid' });
    db.spFile.findMany.mockResolvedValue([{ pathToken: 'copy-token' }]);
    expect(await createSmtPart(7n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'ALREADY_EXISTS' });
    expect(db.spOrderSpec.deleteMany).toHaveBeenCalledWith({ where: { id: 21800n, mbId: null } });
    expect(db.spQuote.deleteMany).toHaveBeenCalledWith({ where: { id: 'quote-uuid' } });
    expect(files.remove).toHaveBeenCalledWith('copy-token');
  });

  it('프로젝트를 쓰다 실패하면 올린 사본을 지운다', async () => {
    tx.spOrderSpec.create.mockRejectedValue(new Error('db down'));
    await expect(createSmtPart(7n, 'pcb', 'admin', log)).rejects.toThrow('db down');
    expect(files.remove).toHaveBeenCalledWith('copy-token');
    expect(db.spSmtPart.create).not.toHaveBeenCalled();
  });
});

// ── 새 견적이 오면(§13.8) ────────────────────────────────────────────────────────────────
const quoteRow = (over: { spec?: unknown; sha?: string | null; lines?: unknown[]; partsRef?: string } = {}) => ({
  processes: ['pcb', 'parts', 'stencil', 'smt'],
  quantity: 6,
  envelope: JSON.stringify({
    ...envelope({ spec: over.spec }),
    quote: {
      integrated: {
        blocks: [
          { block: 'PCB', amount: null, source_qty: null, detail: { price_inputs: { qty: 10, layers: 6 } } },
          { block: 'PARTS', quote_ref: over.partsRef ?? '1747', detail: { lines: over.lines ?? [{ refs: ['R1'], name: '10k', qty: 50, supply: 'TURNKEY', mount: 'SMT', unit_price: 12, amount: 600 }] } },
        ],
      },
    },
  }),
  files: over.sha === null ? [] : [{ part: 'gerber_archive', name: 'MAIN.zip', bytes: 2, sha256: over.sha ?? 'sha-a', check: 'match' }],
});
/** 의뢰는 지금 견적 71 을 보고, 파트는 견적 70 으로 만들었다. */
const behind = (kinds: ('pcb' | 'stencil' | 'parts')[] = ['pcb', 'parts']) =>
  order({
    orderedQuoteId: null,
    latestQuoteId: 71n,
    parts: kinds.map((kind, index) => ({ id: BigInt(index + 1), kind, refId: kind === 'parts' ? 1800n : 21800n, quoteRefId: 70n })),
  });
const liveCases = (): void => {
  db.spBomQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) =>
    Promise.resolve(where.id === 1800n ? { status: 'requested', setQty: 6, spareQty: 0 } : { id: 1747n, mbId: 'apibot' }),
  );
};

describe('새 견적과 파트', () => {
  it('내용이 그대로면 달라졌다고 하지 않는다 — 금액 · 견적번호만 바뀐 견적', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind());
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ lines: [{ refs: ['R1'], name: '10k', qty: 50, supply: 'TURNKEY', mount: 'SMT', unit_price: 15, amount: 750 }] }));
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow() }] : [{ id: 71n }, { id: 70n }]),
    );
    liveCases();
    expect((await loadSmtParts(7n)).map((part) => [part.kind, part.stale])).toEqual([['pcb', false], ['stencil', false], ['parts', false]]);
  });

  it('사양 · 제조 파일 · 부품 줄이 바뀌면 그 파트만 달라졌다고 알린다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind());
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow() }] : [{ id: 71n }, { id: 70n }]),
    );
    liveCases();
    // 제조 파일이 바뀜 → PCB 만.
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ sha: 'sha-b' }));
    expect((await loadSmtParts(7n)).filter((part) => part.stale).map((part) => part.kind)).toEqual(['pcb']);
    // 사양이 바뀜 → PCB 만.
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ spec: { ...SPEC_INPUTS, layers: 4 } }));
    expect((await loadSmtParts(7n)).filter((part) => part.stale).map((part) => part.kind)).toEqual(['pcb']);
    // 부품 수량이 바뀜 → 부품만.
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ lines: [{ refs: ['R1'], name: '10k', qty: 80, supply: 'TURNKEY', mount: 'SMT' }] }));
    expect((await loadSmtParts(7n)).filter((part) => part.stale).map((part) => part.kind)).toEqual(['parts']);
    // 가져온 견적에는 파일이 없다 — 해시를 견주지 않는다.
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ sha: null }));
    expect((await loadSmtParts(7n)).some((part) => part.stale)).toBe(false);
  });

  it('부품 줄이 같아도 진행 건의 세트 수가 견적과 다르면 달라진 것이다 — 주문된 의뢰는 묻지 않는다(§29)', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['parts']));
    shopLink.mockResolvedValue(null);
    // 견적은 101세트인데 부품 줄은 6세트로 계산돼 왔다 — 줄만 견주면 같다.
    db.spSmtQuote.findUnique.mockResolvedValue({ ...quoteRow(), quantity: 101 });
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow() }] : [{ id: 71n }, { id: 70n }]),
    );
    liveCases();
    const stale = async () => (await loadSmtParts(7n)).filter((part) => part.stale).map((part) => part.kind);
    expect(await stale()).toEqual(['parts']);
    // 이미 이 견적으로 이어 둔 진행 건도 알린다(고치기 전에 만들어진 것).
    db.spSmtOrder.findUnique.mockResolvedValue({ ...behind(['parts']), parts: [{ id: 1n, kind: 'parts', refId: 1800n, quoteRefId: 71n }] });
    expect(await stale()).toEqual(['parts']);
    db.spSmtOrder.findUnique.mockResolvedValue({ ...behind(['parts']), orderedQuoteId: 71n });
    shopLink.mockResolvedValue(PAID);
    expect(await stale()).toEqual([]);
    // 담은 표시만 남고 주문된 것이 아니면(장바구니에서 뺌 · 취소) 묻는다(§29.4).
    shopLink.mockResolvedValue(null);
    expect(await stale()).toEqual(['parts']);
    shopLink.mockResolvedValue({ ...PAID, state: 'canceled', ctStatus: '취소' });
    expect(await stale()).toEqual(['parts']);
  });

  it('세트 수 칸이 빈 견적은 견적서 머리의 세트 수로 본다(§29.4)', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['parts']));
    shopLink.mockResolvedValue(null);
    const row = quoteRow();
    const body = JSON.parse(row.envelope) as Record<string, unknown> & { quote: Record<string, unknown> };
    delete body.quote.quantity;
    const blocked = (total: number) => ({ ...row, quantity: null, envelope: JSON.stringify({ ...body, header: { ...(body.header as object | undefined), quantities: { total_set_qty: total } } }) });
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow() }] : [{ id: 71n }, { id: 70n }]),
    );
    liveCases();
    const stale = async () => (await loadSmtParts(7n)).filter((part) => part.stale).map((part) => part.kind);
    db.spSmtQuote.findUnique.mockResolvedValue(blocked(6));
    expect(await stale()).toEqual([]);
    db.spSmtQuote.findUnique.mockResolvedValue(blocked(101));
    expect(await stale()).toEqual(['parts']);
  });

  const recreatable = (): void => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['pcb']));
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ sha: 'sha-b' }));
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow() }] : [{ id: 71n }, { id: 70n }]),
    );
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteId: 'quote-old' });
    tx.spOrderSpec.create.mockResolvedValue({ id: 30000n });
    shopLink.mockResolvedValue(null);
  };
  const deletedSpecs = (): unknown[] => db.spOrderSpec.deleteMany.mock.calls.map(([args]) => (args as { where: { id: bigint } }).where.id);

  it('다시 만들기 — 새 Case 를 만들지 못하면 옛 Case 가 그대로 남는다(§29.6)', async () => {
    recreatable();
    // 제조 파일이 없다 · 사본을 올리지 못했다 · 쓰다 실패했다.
    files.download.mockResolvedValueOnce(null);
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'FILE_COPY_FAILED' });
    files.upload.mockRejectedValueOnce(new Error('file server down'));
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'FILE_COPY_FAILED' });
    tx.spOrderSpec.create.mockRejectedValueOnce(new Error('db down'));
    await expect(createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).rejects.toThrow('db down');
    expect(deletedSpecs()).toEqual([]);
    expect(db.spSmtPart.deleteMany).not.toHaveBeenCalled();
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
    expect(draftReview).not.toHaveBeenCalled();
  });

  it('다시 만들기 — 만드는 사이 고객이 주문했거나 다른 사람이 먼저 만들었으면 새 Case 를 되돌린다(§29.6)', async () => {
    // 담아 둔 의뢰가 사본을 만드는 동안 결제됐다 — 카트 번호는 그대로다.
    recreatable();
    tx.spOrderSpec.create.mockImplementationOnce(() => {
      shopLink.mockResolvedValue(PAID);
      return Promise.resolve({ id: 30001n });
    });
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'IN_PROGRESS' });
    expect(deletedSpecs()).toEqual([30001n]);
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();

    // 카트가 없던 의뢰를 그사이 새로 담았다 · 새 견적이 왔다 · 의뢰가 지워졌다(§29.7) — 처음 읽은 값이 아니라 지금 값으로 본다.
    for (const now of [{ ctId: 10, orderedQuoteId: 71n, latestQuoteId: 71n }, { ctId: 501, orderedQuoteId: null, latestQuoteId: 72n }, null]) {
      recreatable();
      db.spOrderSpec.deleteMany.mockClear();
      lockOrder.mockImplementationOnce(lockedAs(now));
      tx.spOrderSpec.create.mockResolvedValueOnce({ id: 30003n });
      expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'CHANGED' });
      expect(deletedSpecs()).toEqual([30003n]);
      expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
    }

    recreatable();
    db.spOrderSpec.deleteMany.mockClear();
    tx.spOrderSpec.create.mockResolvedValueOnce({ id: 30002n });
    db.spSmtPart.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'CHANGED' });
    expect(deletedSpecs()).toEqual([30002n]);
    expect(draftReview).not.toHaveBeenCalled();
  });

  it('다시 만들기 — 주문 여부는 의뢰를 잠근 뒤의 값으로 본다. 결제가 겹치지 않는다(§29.9)', async () => {
    recreatable();
    // 처음 물었을 때는 담겨 있지 않았고, 잠그고 보니 주문됐다 · 담겨 있다.
    for (const [state, error] of [['ordered', 'IN_PROGRESS'], ['cart', 'IN_CART']] as const) {
      db.spOrderSpec.deleteMany.mockClear();
      lockOrder.mockImplementationOnce(lockedAs({ state }));
      expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error });
      expect(deletedSpecs()).toEqual([30000n]); // 새로 만든 것만 지운다
    }
    expect(lockOrder).toHaveBeenCalledWith({ id: 7n }, expect.any(Function));
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
    expect(draftReview).not.toHaveBeenCalled();
  });

  it('다시 만들기 — 만드는 사이 다른 담당자가 옛 Case 를 확정했거나 견적요청을 보냈으면 지우지 않는다(§31.4)', async () => {
    const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 25, 9, minute));
    const before = { status: 'active', quoteId: 'quote-old', updatedAt: at(0) };
    // 확정가를 넣었다 · 견적요청을 보냈다 · 보내 둔 견적요청에 회신이 왔다(Case 의 시각은 그대로다) · 그 트랙에서 지웠다.
    const touched: [string, () => void][] = [
      ['확정', () => db.spOrderSpec.findUnique.mockResolvedValue({ ...before, updatedAt: at(1) })],
      ['발송', () => db.spPcbRfq.aggregate.mockResolvedValue({ _count: 1, _max: { updatedAt: at(1) } })],
      ['회신', () => db.spPcbRfq.aggregate.mockResolvedValue({ _count: 0, _max: { updatedAt: at(1) } })],
      ['삭제', () => db.spOrderSpec.findUnique.mockResolvedValue({ ...before, status: 'deleted' })],
    ];
    for (const [label, touch] of touched) {
      recreatable();
      db.spOrderSpec.findUnique.mockResolvedValue(before);
      db.spPcbRfq.aggregate.mockResolvedValue(NOT_ASKED);
      db.spOrderSpec.deleteMany.mockClear();
      tx.spOrderSpec.create.mockImplementationOnce(() => {
        touch();
        return Promise.resolve({ id: 30004n });
      });
      expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true }), label).toEqual({ ok: false, error: 'CHANGED' });
      expect(deletedSpecs(), label).toEqual([30004n]); // 새로 만든 것만 지운다
    }
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
    expect(draftReview).not.toHaveBeenCalled();
    expect(tx.spOrderSpec.updateMany).not.toHaveBeenCalled();
  });

  it('다시 만들기 — 고객이 담아 둔 의뢰는 만들지도 않는다. 메탈마스크는 보낸 견적을 묶지 않아 된다(§29.9)', async () => {
    recreatable();
    shopLink.mockResolvedValue({ ...PAID, state: 'cart', ctStatus: '쇼핑' });
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'IN_CART' });
    expect(tx.spOrderSpec.create).not.toHaveBeenCalled();
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['stencil']));
    expect((await createSmtPart(7n, 'stencil', 'admin', log, { recreate: true })).ok).toBe(true);
    // 메탈마스크의 확정가는 보낸 견적을 묶지 않는다 — 풀지 않는다(§19).
    expect(draftReview).not.toHaveBeenCalled();
  });

  it('다시 만들기 — 옮기고 보낸 견적을 푸는 중에 실패하면 새 Case 만 지우고 옛 Case 가 남는다(§29.9)', async () => {
    recreatable();
    draftReview.mockRejectedValueOnce(new Error('lock wait timeout'));
    // 끊어진 연결이 남아 지우는 첫 질의도 실패한다 — 한 번 더 해서 지운다.
    db.$transaction.mockImplementationOnce((run: (client: typeof tx) => unknown) => run(tx)); // 만들기
    db.$transaction.mockRejectedValueOnce(new Error('Server has closed the connection')); // 지우기
    await expect(createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).rejects.toThrow('lock wait timeout');
    expect(deletedSpecs()).toEqual([30000n, 30000n]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('다시 만들기 — 저장은 됐는데 응답만 잃었으면 이어진 새 Case 를 지우지 않는다(§29.10)', async () => {
    recreatable();
    lockOrder.mockRejectedValueOnce(new Error('connection lost'));
    db.spSmtPart.count.mockResolvedValue(1); // 파트가 이미 새 Case 를 가리킨다
    await expect(createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).rejects.toThrow('connection lost');
    expect(db.spSmtPart.count).toHaveBeenCalledWith({ where: { kind: 'pcb', refId: 30000n } });
    expect(deletedSpecs()).toEqual([]);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('다시 만들기 — 화면에서 본 진행 건 · 견적이 지금 것이 아니면 멈춘다. 지금 견적에 맞는 Case 도 다시 만들지 않는다(§29.9)', async () => {
    recreatable();
    // 지금은 진행 건 21800 · 견적 71. 다른 담당자가 새로 만들었다 · 새 견적이 왔다 · 무엇을 봤는지 보내지 않은 옛 화면.
    for (const seen of [{ refId: 21799, quoteRowId: 71 }, { refId: 21800, quoteRowId: 70 }, null]) {
      expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true, seen })).toEqual({ ok: false, error: 'CHANGED' });
    }
    // 달라진 것이 없는 Case — 협력사 견적과 확정가만 잃는다.
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow());
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true, seen: { refId: 21800, quoteRowId: 71 } })).toEqual({ ok: false, error: 'CHANGED' });
    expect(tx.spOrderSpec.create).not.toHaveBeenCalled();
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ sha: 'sha-b' }));
    expect((await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true, seen: { refId: 21800, quoteRowId: 71 } })).ok).toBe(true);
  });

  it('다시 만들기 — 화면에서 본 뒤로 그 진행 건에 손댄 사람이 있으면 만들지도 않는다(§31.4)', async () => {
    recreatable();
    const stampNow = async (): Promise<string> => (await loadSmtParts(7n)).find((part) => part.kind === 'pcb')?.stamp ?? '';
    const recreate = (stamp: string) => createSmtPart(7n, 'pcb', 'admin', log, { recreate: true, seen: { refId: 21800, quoteRowId: 71, stamp } });
    const seen = await stampNow();
    // 화면을 연 뒤에 다른 담당자가 견적요청을 보냈다 · 확정가를 넣었다.
    db.spPcbRfq.aggregate.mockResolvedValue({ _count: 1, _max: { updatedAt: new Date('2026-12-25T01:00:00Z') } });
    expect(await recreate(seen)).toEqual({ ok: false, error: 'CHANGED' });
    db.spPcbRfq.aggregate.mockResolvedValue(NOT_ASKED);
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteId: 'quote-old', updatedAt: new Date('2026-12-25T01:00:00Z') });
    expect(await recreate(seen)).toEqual({ ok: false, error: 'CHANGED' });
    expect(tx.spOrderSpec.create).not.toHaveBeenCalled();
    // 새로 읽고 다시 누르면 된다 — 무엇이 지워지는지 알고 하는 것은 막지 않는다.
    expect((await recreate(await stampNow())).ok).toBe(true);
  });

  it('다시 만들기 — 지금 견적에 맞아도 옛 수량의 부품을 가진 부품 Case 는 된다. 새로 가져올 것이 없으면 안 된다(§31.3)', async () => {
    recreatable();
    db.spSmtOrder.findUnique.mockResolvedValue({ ...behind(['parts']), parts: [{ id: 1n, kind: 'parts', refId: 1800n, quoteRefId: 71n }] });
    liveCases();
    const seen = { refId: 1800, quoteRowId: 71 };
    const partsView = async () => (await loadSmtParts(7n)).find((part) => part.kind === 'parts');
    const recreate = () => createSmtPart(7n, 'parts', 'admin', log, { recreate: true, seen });
    expect(await partsView()).toMatchObject({ stale: false, oldParts: null });
    expect(await recreate()).toEqual({ ok: false, error: 'CHANGED' });
    // SmartSMT 가 아직 다시 고르지 않았다 — 다시 만들어도 같은 부품이다.
    oldParts.mockResolvedValue({ quoteSets: 6, partSets: 5, changedLines: null });
    expect(await partsView()).toMatchObject({ stale: false, oldParts: { changedLines: null } });
    expect(await recreate()).toEqual({ ok: false, error: 'CHANGED' });
    // 다시 고른 부품이 있다 — 새 Case(1900)로 옮긴다. 옛 Case 는 잠그고, 옮기면서 닫은 다음에 지운다(§31.4).
    const again = { quoteSets: 6, partSets: 5, changedLines: 3, staffLines: 0 };
    const isOld = (now: typeof again | null) => oldParts.mockImplementation((_envelope: unknown, id: bigint) => Promise.resolve(id === 1800n ? again : now));
    isOld(null);
    const source = { id: 1747n, mbId: 'apibot', setQty: 6, spareQty: 0, shippingFee: 0, managementFee: 0, itemsTotal: 0, finalTotal: 0, uncostedCount: 0, items: [], sheets: [] };
    db.spBomQuote.findUnique.mockImplementation(({ where, include }: { where: { id: bigint }; include?: unknown }) =>
      Promise.resolve(where.id === 1800n ? { status: 'requested', setQty: 6, spareQty: 0 } : include === undefined ? { id: 1747n, mbId: 'apibot' } : source),
    );
    tx.spBomQuote.create.mockResolvedValue({ id: 1900n });
    await recreate();
    const moved = { where: { id: 1n, refId: 1800n, quoteRefId: 71n }, data: { refId: 1900n, quoteRefId: 71n, createdBy: 'admin' } };
    expect(db.spSmtPart.updateMany).toHaveBeenCalledExactlyOnceWith(moved);
    expect(tx.spBomQuote.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1800n }, data: { status: 'canceled', canceledAt: expect.any(Date) as Date, purgeAfter: expect.any(Date) as Date } });
    expect(closeRfqs).toHaveBeenCalledExactlyOnceWith(1800n, tx);
    const deletedBoms = (): unknown[] => db.spBomQuote.deleteMany.mock.calls.map(([args]) => (args as { where: { id: bigint } }).where.id);
    expect(deletedBoms()).toEqual([1800n]);
    const at = (mock: { mock: { invocationCallOrder: number[] } }): number => mock.mock.invocationCallOrder[0] ?? 0;
    const steps = [tx.spBomQuote.create, tx.$queryRaw, db.spSmtPart.updateMany, tx.spBomQuote.updateMany, db.spBomQuote.deleteMany].map(at);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    // 복제하는 사이 고객이 수량을 또 바꿨다 — 새 Case 도 옛 부품이다. 옮기지 않는다.
    db.spBomQuote.deleteMany.mockClear();
    isOld({ ...again, changedLines: 0 });
    expect(await recreate()).toEqual({ ok: false, error: 'CHANGED' });
    // 복제하는 사이 다른 담당자가 옛 Case 를 확정했다.
    isOld(null);
    tx.spBomQuote.create.mockImplementationOnce(() => {
      db.spBomQuote.findUnique.mockImplementation(({ where, include }: { where: { id: bigint }; include?: unknown }) =>
        Promise.resolve(where.id === 1800n ? { status: 'answered', setQty: 6, spareQty: 0 } : include === undefined ? { id: 1747n, mbId: 'apibot' } : source),
      );
      return Promise.resolve({ id: 1900n });
    });
    expect(await recreate()).toEqual({ ok: false, error: 'CHANGED' });
    expect(deletedBoms()).toEqual([1900n, 1900n]);
    expect(db.spSmtPart.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.spBomQuote.updateMany).toHaveBeenCalledTimes(1);
    liveCases();
    isOld(null);
    // 발주가 있거나 담아 둔 의뢰는 그래도 안 된다. 주문된 의뢰에는 묻지도 않는다.
    db.spBomPo.count.mockResolvedValue(1);
    expect(await recreate()).toEqual({ ok: false, error: 'IN_PROGRESS' });
    oldParts.mockClear();
    shopLink.mockResolvedValue(PAID);
    db.spSmtOrder.findUnique.mockResolvedValue({ ...behind(['parts']), orderedQuoteId: 71n, parts: [{ id: 1n, kind: 'parts', refId: 1800n, quoteRefId: 71n }] });
    expect(await partsView()).toMatchObject({ oldParts: null });
    expect(oldParts).not.toHaveBeenCalled();
  });

  it('부품 진행 건의 자리(REF)가 견적서와 다르면 달라진 것이다 — 이미 이 견적의 것이어도(§29.6). 주문된 의뢰는 묻지 않는다', async () => {
    shopLink.mockResolvedValue(null);
    db.spSmtOrder.findUnique.mockResolvedValue({ ...behind(['parts']), parts: [{ id: 1n, kind: 'parts', refId: 1800n, quoteRefId: 71n }] });
    const row = quoteRow({ lines: [{ row_idx: 0, refs: ['R1', 'R2'], qty: 12, supply: 'TURNKEY', mount: 'SMT' }] });
    db.spSmtQuote.findUnique.mockResolvedValue({ ...row, envelope: row.envelope.replace('"block":"PARTS"', '"block":"PARTS","included":true') });
    db.spSmtQuote.findMany.mockResolvedValue([{ id: 71n }]);
    liveCases();
    const stale = async () => (await loadSmtParts(7n)).filter((part) => part.stale).map((part) => part.kind);
    const rowWith = (refs: string[]) => [{ rowIdx: 0, sourceRow: { referenceDesignators: refs } }];
    db.spBomQuoteItem.findMany.mockResolvedValue(rowWith(['R1', 'R2']));
    expect(await stale()).toEqual([]);
    db.spBomQuoteItem.findMany.mockResolvedValue(rowWith(['R1', 'R9']));
    expect(await stale()).toEqual(['parts']);
    shopLink.mockResolvedValue(PAID);
    expect(await stale()).toEqual([]);
  });

  it('확정하기 직전에 — 내용이 같은데 앞 견적에 이어진 채인 파트를 지금 견적으로 잇는다. 달라진 파트는 그대로 두고 알린다(§29.6)', async () => {
    recreatable();
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow());
    expect((await loadSmtParts(7n)).map((part) => [part.kind, part.stale])).toEqual([['pcb', false], ['stencil', false], ['parts', false]]);
    await settleSmtParts(7n);
    expect(db.spSmtPart.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1n, refId: 21800n, quoteRefId: 70n }, data: { quoteRefId: 71n } });
    db.spSmtPart.updateMany.mockClear();
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow({ sha: 'sha-b' }));
    expect((await loadSmtParts(7n)).find((part) => part.kind === 'pcb')).toMatchObject({ stale: true });
    await settleSmtParts(7n);
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    await settleSmtParts(9n);
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
  });

  it('다시 만들기 — 새 Case 를 만들어 파트를 옮긴 뒤에 옛 Case 를 지운다', async () => {
    recreatable();
    const result = await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true });
    expect(result.ok).toBe(true);
    expect(db.spOrderSpec.deleteMany).toHaveBeenCalledWith({ where: { id: 21800n, mbId: null } });
    expect(db.spQuote.deleteMany).toHaveBeenCalledWith({ where: { id: 'quote-old' } });
    // 그 Case 의 확정가가 사라졌다 — 보낸 SMT 견적을 푼다.
    expect(draftReview).toHaveBeenCalledExactlyOnceWith(tx, 71n);
    // 옛 Case 를 가리키던 파트 줄을 새 Case · 지금 견적으로 옮긴다 — 만들고, 옮기고, 지우는 차례다.
    expect(db.spSmtPart.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1n, refId: 21800n, quoteRefId: 70n }, data: { refId: 30000n, quoteRefId: 71n, createdBy: 'admin' } });
    expect(db.spSmtPart.create).not.toHaveBeenCalled();
    const at = (mock: { mock: { invocationCallOrder: number[] } }): number => mock.mock.invocationCallOrder[0] ?? 0;
    expect(at(tx.spOrderSpec.create)).toBeLessThan(at(db.spSmtPart.updateMany));
    expect(at(db.spSmtPart.updateMany)).toBeLessThan(at(db.spOrderSpec.deleteMany));
    // 지우기 전에 닫는다 — 그사이 온 확정 · 견적요청이 거절된다(§31.4).
    expect(tx.spOrderSpec.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 21800n }, data: { status: 'deleted' } });
    expect(at(tx.$queryRaw)).toBeLessThan(at(db.spSmtPart.updateMany));
    expect(at(tx.spOrderSpec.updateMany)).toBeLessThan(at(db.spOrderSpec.deleteMany));
  });

  it('다시 만들기 — 주문된 의뢰 · 발주가 있는 Case 는 안 된다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['pcb']));
    db.spSmtQuote.findUnique.mockResolvedValue(quoteRow());
    db.spSmtQuote.findMany.mockResolvedValue([{ id: 71n }, { id: 70n }]);
    shopLink.mockResolvedValue(PAID);
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'IN_PROGRESS' });
    shopLink.mockResolvedValue(null);
    db.spPcbPo.count.mockResolvedValue(1);
    expect(await createSmtPart(7n, 'pcb', 'admin', log, { recreate: true })).toEqual({ ok: false, error: 'IN_PROGRESS' });
    expect(db.spOrderSpec.deleteMany).not.toHaveBeenCalled();
    expect(db.spSmtPart.deleteMany).not.toHaveBeenCalled();
  });
});

// ── 품번은 같고 제조사 · 판매처만 바뀐 새 견적(§34) ─────────────────────────────────────────────
// 12-30 실측(견적 #276 → #277): 고객이 U15 를 같은 품번의 VCC 로 바꿨는데 진행 건은 TI 로 남고, 확정하자 고객 화면이 TI 로 되돌아갔다.
const U15 = {
  row_idx: 0, refs: ['U15'], qty: 6, supply: 'TURNKEY', mount: 'SMT', name: 'TLV75718PDBVR', mpn: 'TLV75718PDBVR', manufacturer: 'TI', supplier: 'mouser', supplier_sku: 'M-1',
  any_vendor_agreed: false,
};
const VCC = { ...U15, manufacturer: 'VCC', supplier: 'unikeyic', supplier_sku: 'U-1' };
/** 부품 진행 건(TI)은 견적 70 으로 만들었고 지금 견적은 71 이다. */
const repicked = (now: Record<string, unknown>[] = [VCC], partsRef?: string): void => {
  shopLink.mockResolvedValue(null);
  db.spSmtOrder.findUnique.mockResolvedValue(behind(['parts']));
  const lines = (list: Record<string, unknown>[]) => ({ ...quoteRow({ lines: list }), processes: ['parts', 'smt'] });
  db.spSmtQuote.findUnique.mockResolvedValue({ ...lines(now), ...(partsRef === undefined ? {} : { envelope: quoteRow({ lines: now, partsRef }).envelope }) });
  db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
    Promise.resolve(select.envelope === true ? [{ id: 70n, ...lines([U15]) }] : [{ id: 71n }, { id: 70n }]),
  );
  liveCases();
  db.spBomQuoteItem.findMany.mockResolvedValue([{ rowIdx: 0, mpn: 'TLV75718PDBVR', manufacturerName: 'TI', selectedOffer: { supplier: 'mouser', supplierSku: 'M-1' }, sourceRow: { referenceDesignators: ['U15'] } }]);
};
const partsView = async () => (await loadSmtParts(7n)).find((part) => part.kind === 'parts');
const TI_TO_VCC = [
  {
    refs: ['U15'],
    mine: { mpn: 'TLV75718PDBVR', manufacturer: 'TI', supplier: 'mouser', supplierSku: 'M-1' },
    quoted: { mpn: 'TLV75718PDBVR', manufacturer: 'VCC', supplier: 'unikeyic', supplierSku: 'U-1' },
  },
];

/** 진행 건의 고친 시각을 한 번 올렸다 — 그 전에 연 화면의 확인은 409 로 돌아간다(§35.2). */
const TOUCHED = [[{ where: { id: 1800n }, data: { updatedAt: expect.any(Date) as Date } }]];

describe('새 견적에서 부품만 바뀌었다(§34)', () => {
  it('바뀐 줄을 준다 — 줄 자체가 달라졌거나 세트 수가 어긋났으면 다시 만드는 길뿐이다', async () => {
    repicked();
    expect(await partsView()).toMatchObject({ stale: true, changedParts: TI_TO_VCC });
    repicked([U15]);
    expect(await partsView()).toMatchObject({ stale: false, changedParts: null });
    repicked([{ ...U15, qty: 8 }]);
    expect(await partsView()).toMatchObject({ stale: true, changedParts: null });
    repicked();
    db.spBomQuote.findUnique.mockResolvedValue({ status: 'requested', setQty: 100, spareQty: 1 });
    expect(await partsView()).toMatchObject({ stale: true, changedParts: null });
  });

  it('견적서를 받을 때 — 손대지 않은 진행 건은 새 부품으로 다시 만들고, 손댄 진행 건은 그대로 둔다', async () => {
    repicked();
    const original = { id: 1747n, mbId: 'apibot', setQty: 6, spareQty: 0, shippingFee: 0, managementFee: 0, items: [], sheets: [] };
    db.spBomQuote.findUnique.mockImplementation(({ where, include }: { where: { id: bigint }; include?: unknown }) =>
      Promise.resolve(where.id === 1800n ? { status: 'requested', setQty: 6, spareQty: 0 } : include === undefined ? { id: 1747n, mbId: 'apibot' } : original),
    );
    tx.spBomQuote.create.mockResolvedValue({ id: 1900n });
    // 담당자는 [검토 시작] 전에도 부품을 바꾸거나 줄을 확인할 수 있다 — 그 흔적이 하나라도 있으면 말없이 지우지 않는다.
    for (const trace of [db.spBomQuoteSelectionEvent.count, db.spBomQuoteItemReview.count, db.spBomRfq.count, db.spBomPo.count]) {
      trace.mockResolvedValue(1);
      await syncSmtParts(7n, log);
      expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
      expect(tx.spBomQuote.create).not.toHaveBeenCalled();
      trace.mockResolvedValue(0);
    }
    await syncSmtParts(7n, log);
    expect((db.spSmtPart.updateMany.mock.calls[0]?.[0] as { data: unknown }).data).toEqual({ refId: 1900n, quoteRefId: 71n, createdBy: 'auto' });
  });

  it('「Any Vendor」 동의만 바뀐 견적은 표시만 맞추고 새 견적에 잇는다 — 손댄 진행 건도 그대로 쓴다', async () => {
    repicked([{ ...U15, any_vendor_agreed: true }, { ...U15, row_idx: 1, refs: ['U16'] }, { ...U15, row_idx: 2, refs: ['U17'], any_vendor_agreed: true }]);
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow({ lines: [U15, { ...U15, refs: ['U16'] }, { ...U15, refs: ['U17'] }] }) }] : [{ id: 71n }, { id: 70n }]),
    );
    db.spBomRfq.count.mockResolvedValue(1);
    tx.spBomQuoteItem.findMany.mockResolvedValue([
      { id: 11n, rowIdx: 0, sourceRow: { componentId: 'a' } },
      { id: 12n, rowIdx: 1, sourceRow: { componentId: 'b', anyVendorAgreed: true } },
      { id: 13n, rowIdx: 2, sourceRow: { componentId: 'c', anyVendorAgreed: true } },
      { id: 14n, rowIdx: 9, sourceRow: { manualAdded: true } },
    ]);
    await syncSmtParts(7n, log);
    expect(tx.spBomQuoteItem.update.mock.calls.map(([args]) => args as unknown)).toEqual([
      { where: { id: 11n }, data: { sourceRow: { componentId: 'a', anyVendorAgreed: true } } },
      { where: { id: 12n }, data: { sourceRow: { componentId: 'b' } } },
    ]);
    expect(db.spSmtPart.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1n, refId: 1800n, quoteRefId: 70n }, data: { quoteRefId: 71n } });
    // 진행 건을 잠근 뒤에 줄을 읽는다 — 담당자가 줄을 고치는 저장과 겹치지 않게.
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.spBomQuoteItem.findMany.mock.invocationCallOrder[0] ?? 0);
    expect(tx.spBomQuote.create).not.toHaveBeenCalled();
    expect(tx.spBomQuote.updateMany.mock.calls, '두 줄이 바뀌어도 한 번').toEqual(TOUCHED);
  });

  it.each([
    { previous: 500, expected: 1000 },
    { previous: 1000, expected: 1001 },
    { previous: 1001, expected: 1002 },
  ])('동의가 바뀌면 잠근 진행 건의 수정 시각($previous ms)보다 반드시 늦은 시각을 쓴다', async ({ previous, expected }) => {
    repicked([{ ...U15, any_vendor_agreed: true }]);
    tx.$queryRaw.mockResolvedValue([{ updatedAt: new Date(previous) }]);
    tx.spBomQuoteItem.findMany.mockResolvedValue([{ id: 11n, rowIdx: 0, sourceRow: { componentId: 'a' } }]);
    vi.useFakeTimers({ toFake: ['Date'], now: 1000 });
    try {
      await syncSmtParts(7n, log);
      expect(tx.spBomQuote.updateMany).toHaveBeenCalledExactlyOnceWith({
        where: { id: 1800n },
        data: { updatedAt: new Date(expected) },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('바뀐 표시가 없는 견적은 진행 건의 고친 시각을 그대로 둔다 — 담당자가 열어 둔 화면을 물리지 않는다(§35.2)', async () => {
    repicked([U15]);
    tx.spBomQuoteItem.findMany.mockResolvedValue([{ id: 11n, rowIdx: 0, sourceRow: { componentId: 'a' } }]);
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.spBomQuoteItem.update).not.toHaveBeenCalled();
    expect(tx.spBomQuote.updateMany).not.toHaveBeenCalled();
  });

  const seenNow = async () => {
    const view = await partsView();
    return { refId: view?.refId ?? 0, quoteRowId: view?.quoteRowId ?? 0, stamp: view?.stamp ?? '' };
  };

  it('[지금 부품 유지] — 진행 건은 그대로 두고 새 견적에 잇는다. 동의 표시는 새 견적의 것이다', async () => {
    repicked([{ ...VCC, any_vendor_agreed: true }]);
    tx.spBomQuoteItem.findMany.mockResolvedValue([{ id: 11n, rowIdx: 0, sourceRow: null }]);
    const seen = await seenNow();
    expect(await keepSmtParts(7n, seen, 'admin', log)).toMatchObject({ ok: true, part: { kind: 'parts', refId: 1800 } });
    expect(db.spSmtPart.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1n, refId: 1800n, quoteRefId: 70n }, data: { quoteRefId: 71n } });
    expect(tx.spBomQuoteItem.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 11n }, data: { sourceRow: { anyVendorAgreed: true } } });
    expect(tx.spBomQuote.updateMany.mock.calls).toEqual(TOUCHED);
    expect(tx.spBomQuote.create).not.toHaveBeenCalled();
    expect(db.spBomQuote.deleteMany).not.toHaveBeenCalled();
    // 이미 맞는 진행 건 — 두 번 눌렀거나 다른 담당자가 먼저 골랐다.
    repicked([U15]);
    db.spSmtPart.updateMany.mockClear();
    expect(await keepSmtParts(7n, seen, 'admin', log)).toMatchObject({ ok: true });
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
  });

  it('견적서의 부품을 찾지 못했다는 표시 — 새 견적에도 그 부품이 그대로이고 진행 건이 아직 다른 부품일 때만 남는다(§34.2)', async () => {
    const pickOf = (line: typeof U15) => ({ mpn: line.mpn, manufacturer: line.manufacturer, supplier: line.supplier, supplierSku: line.supplier_sku });
    const rowOf = (line: typeof U15) => ({ rowIdx: 0, mpn: line.mpn, manufacturerName: line.manufacturer, selectedOffer: { supplier: line.supplier, supplierSku: line.supplier_sku } });
    const marked = (mine: typeof U15, quotedPart: ReturnType<typeof pickOf>): void => {
      tx.spBomQuoteItem.update.mockClear();
      repicked([VCC]);
      db.spBomQuoteItem.findMany.mockResolvedValue([rowOf(mine)]);
      tx.spBomQuoteItem.findMany.mockResolvedValue([{ id: 11n, ...rowOf(mine), sourceRow: { componentId: 'a', quotedPart } }]);
    };
    const DROPPED = [[{ where: { id: 11n }, data: { sourceRow: { componentId: 'a' } } }]];
    // 새 견적에도 그 부품(VCC)이 적혀 있고 진행 건은 아직 TI 다 — 담당자가 확인할 때까지 남는다.
    marked(U15, pickOf(VCC));
    expect(await keepSmtParts(7n, await seenNow(), 'admin', log)).toMatchObject({ ok: true });
    expect(tx.spBomQuoteItem.update).not.toHaveBeenCalled();
    // 새 견적의 부품이 또 바뀌었다 — 담당자가 바뀐 줄을 보고 지금 부품을 유지하기로 했다.
    marked(U15, { ...pickOf(VCC), supplierSku: 'GONE' });
    expect(await keepSmtParts(7n, await seenNow(), 'admin', log)).toMatchObject({ ok: true });
    expect(tx.spBomQuoteItem.update.mock.calls).toEqual(DROPPED);
    // 새 견적의 부품이 진행 건의 것과 같아졌다 — 묻지 않고 잇는다.
    marked(VCC, { ...pickOf(VCC), supplierSku: 'GONE' });
    await syncSmtParts(7n, log);
    expect(tx.spBomQuoteItem.update.mock.calls).toEqual(DROPPED);
    marked(VCC, pickOf(VCC));
    await syncSmtParts(7n, log);
    expect(tx.spBomQuoteItem.update.mock.calls).toEqual(DROPPED);
  });

  it('[지금 부품 유지] — 줄 자체가 달라졌으면 안 된다. 화면에서 본 것이 지금 것이 아니면 멈춘다', async () => {
    repicked([{ ...U15, qty: 8 }]);
    const seen = await seenNow();
    expect(await keepSmtParts(7n, seen, 'admin', log)).toEqual({ ok: false, error: 'LINES_CHANGED' });
    repicked();
    for (const other of [{ refId: 1 }, { quoteRowId: 70 }, { stamp: '옛 모습' }]) expect(await keepSmtParts(7n, { ...seen, ...other }, 'admin', log)).toEqual({ ok: false, error: 'CHANGED' });
    // 누른 뒤 — 새 견적이 또 왔거나, 고객이 담았거나, 다른 담당자가 그 진행 건을 고쳤거나, 먼저 옮겼다.
    for (const now of [{ latestQuoteId: 72n }, { ctId: 900 }, { orderedQuoteId: 71n }, null]) {
      lockOrder.mockImplementationOnce(lockedAs(now));
      expect(await keepSmtParts(7n, seen, 'admin', log)).toEqual({ ok: false, error: 'CHANGED' });
    }
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
    lockOrder.mockImplementationOnce(async (key: unknown, work: LockedWork) => {
      db.spBomRfq.aggregate.mockResolvedValue({ _count: 1, _max: { updatedAt: null } });
      return lockedAs({})(key, work);
    });
    expect(await keepSmtParts(7n, seen, 'admin', log)).toEqual({ ok: false, error: 'CHANGED' });
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
    db.spBomRfq.aggregate.mockResolvedValue(NOT_ASKED);
    db.spSmtPart.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await keepSmtParts(7n, seen, 'admin', log)).toEqual({ ok: false, error: 'CHANGED' });
    expect(tx.spBomQuoteItem.update).not.toHaveBeenCalled();
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await keepSmtParts(9n, seen, 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
  });
});

// ── 제작 규격 STENCIL(§34) ──────────────────────────────────────────────────────────────
// 12-30 실측(견적 #279): PCB 블록 80,000원이 메탈마스크 값이고 STN-01 은 0원이다 — PCB 를 만드는 의뢰인지 견적서만으로는 알 수 없다.
describe('제작 규격이 STENCIL 인 의뢰(§34)', () => {
  const board = (currentKind: string) => ({ ...SPEC_INPUTS, currentKind });
  const received = (now: string, before = 'Standard'): void => {
    shopLink.mockResolvedValue(null);
    db.spSmtQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) =>
      Promise.resolve({ ...quoteRow({ spec: board(where.id === 71n ? now : before) }), processes: ['pcb', 'smt'] }),
    );
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow({ spec: board(before) }) }] : [{ id: 71n }, { id: 70n }]),
    );
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'rfq', finalPrice: null, quoteId: 'quote-old' });
    db.spSmtPart.deleteMany.mockResolvedValue({ count: 1 });
  };
  const created = (): number => tx.spOrderSpec.create.mock.calls.length;

  it('PCB 진행 건을 자동으로 만들지 않고 까닭을 알린다 — 담당자는 만들 수 있다. 메탈마스크는 전처럼 만든다', async () => {
    received('Stencil');
    db.spSmtOrder.findUnique.mockResolvedValue(order({ orderedQuoteId: null, latestQuoteId: 71n }));
    db.spSmtQuote.findUnique.mockResolvedValue({ ...quoteRow({ spec: board('Stencil') }), processes: ['pcb', 'stencil', 'smt'] });
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.create.mock.calls.map(([args]) => (args as { data: { kind: string } }).data.kind)).toEqual(['stencil']);
    const views = await loadSmtParts(7n);
    expect(views.map((part) => [part.kind, part.creatable, part.holdReason])).toEqual([['pcb', true, 'STENCIL_BOARD'], ['stencil', true, null], ['parts', false, null]]);
    db.spSmtPart.create.mockClear();
    expect((await createSmtPart(7n, 'pcb', 'admin', log)).ok).toBe(true);
    expect(db.spSmtPart.create).toHaveBeenCalledTimes(1);
  });

  it('STENCIL 로 바뀐 견적이 오면 손대지 않은 PCB 진행 건은 치운다 — 손댄 것은 두고 다르다고 알린다', async () => {
    received('Stencil');
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['pcb']));
    expect((await loadSmtParts(7n))[0]).toMatchObject({ kind: 'pcb', stale: true, holdReason: 'STENCIL_BOARD' });
    db.spPcbRfq.count.mockResolvedValue(1);
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.deleteMany).not.toHaveBeenCalled();
    db.spPcbRfq.count.mockResolvedValue(0);
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1n, refId: 21800n } });
    expect(created()).toBe(0);
  });

  it('담당자가 STENCIL 견적으로 만든 PCB 진행 건은 치우지 않는다 — 다음 견적의 사양이 바뀌면 다른 건처럼 다시 만든다', async () => {
    received('Stencil', 'Stencil');
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['pcb']));
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1n, refId: 21800n, quoteRefId: 70n }, data: { quoteRefId: 71n } });
    db.spSmtQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) =>
      Promise.resolve({ ...quoteRow({ spec: { ...board('Stencil'), ...(where.id === 71n ? { layers: 4 } : {}) } }), processes: ['pcb', 'smt'] }),
    );
    await syncSmtParts(7n, log);
    expect(created()).toBe(1);
    expect(db.spSmtPart.deleteMany).not.toHaveBeenCalled();
  });
});

describe('견적서를 받을 때 파트를 맞춘다', () => {
  it('시킨 공정인데 Case 가 없으면 만든다 — 결제 전이어도', async () => {
    shopLink.mockResolvedValue(null);
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()), files: null });
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.create).toHaveBeenCalledTimes(1);
    expect((db.spSmtPart.create.mock.calls.at(-1)?.[0] as { data: Record<string, unknown> }).data).toMatchObject({ kind: 'pcb', createdBy: 'auto' });
  });

  it('재료가 없는 파트는 건너뛴다 — 가져온 견적뿐이라 제조 파일이 없다', async () => {
    db.spFile.findFirst.mockResolvedValue(null);
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()), files: null });
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.create).not.toHaveBeenCalled();
  });

  it('내용이 같은 새 견적 — Case 는 그대로 두고 그 견적으로 이어 둔다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['pcb']));
    db.spSmtQuote.findUnique.mockResolvedValue({ ...quoteRow(), processes: ['pcb', 'smt'] });
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow() }] : [{ id: 71n }, { id: 70n }]),
    );
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.updateMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 1n, refId: 21800n, quoteRefId: 70n }, data: { quoteRefId: 71n } });
    expect(db.spOrderSpec.deleteMany).not.toHaveBeenCalled();
    expect(db.spSmtPart.create).not.toHaveBeenCalled();
  });

  it('내용이 달라진 새 견적 — 손대지 않은 Case 는 다시 만들고, 손댄 Case 는 그대로 둔다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(behind(['pcb']));
    db.spSmtQuote.findUnique.mockResolvedValue({ ...quoteRow({ sha: 'sha-b' }), processes: ['pcb', 'smt'] });
    db.spSmtQuote.findMany.mockImplementation(({ select }: { select: Record<string, unknown> }) =>
      Promise.resolve(select.envelope === true ? [{ id: 70n, ...quoteRow() }] : [{ id: 71n }, { id: 70n }]),
    );
    shopLink.mockResolvedValue(null);
    // 손댄 Case — 협력사 견적을 보냈다.
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteStatus: 'rfq', finalPrice: null, quoteId: 'quote-old' });
    db.spPcbRfq.count.mockResolvedValue(1);
    await syncSmtParts(7n, log);
    expect(db.spOrderSpec.deleteMany).not.toHaveBeenCalled();
    expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
    // 손대지 않은 Case.
    db.spPcbRfq.count.mockResolvedValue(0);
    await syncSmtParts(7n, log);
    expect(db.spOrderSpec.deleteMany).toHaveBeenCalledWith({ where: { id: 21800n, mbId: null } });
    expect((db.spSmtPart.updateMany.mock.calls.at(-1)?.[0] as { data: Record<string, unknown> }).data).toMatchObject({ quoteRefId: 71n, createdBy: 'auto' });
  });

  it('새 견적에서 고객 제공으로 바뀐 품목 — 손대지 않은 Case 는 치우고, 손댄 Case 는 둔다(§25)', async () => {
    shopLink.mockResolvedValue(null);
    db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ id: 3n, kind: 'parts', refId: 1800n, quoteRefId: 69n }] }));
    db.spSmtQuote.findUnique.mockResolvedValue({
      processes: ['parts', 'smt'], metalMaskSupply: null, partsCustomerAll: true, quantity: 6, files: null, envelope: JSON.stringify(envelope()),
    });
    db.spBomQuote.findUnique.mockResolvedValue({ id: 1800n, mbId: SMT_BOM_OWNER_MB_ID, status: 'requested' });
    db.spBomQuote.deleteMany.mockResolvedValue({ count: 1 });
    db.spSmtPart.deleteMany.mockResolvedValue({ count: 1 });
    db.spBomRfq.count.mockResolvedValue(1);
    await syncSmtParts(7n, log);
    expect(db.spBomQuote.deleteMany).not.toHaveBeenCalled();
    db.spBomRfq.count.mockResolvedValue(0);
    await syncSmtParts(7n, log);
    expect(db.spSmtPart.deleteMany).toHaveBeenCalledWith({ where: { id: 3n, refId: 1800n } });
    expect(db.spBomQuote.deleteMany).toHaveBeenCalledWith({ where: { id: 1800n, mbId: SMT_BOM_OWNER_MB_ID } });
    expect(db.spSmtPart.create).not.toHaveBeenCalled();
  });

  // 12-31 재현: 견적 #72 를 받아 맞춘 뒤 #71 의 일이 끝나자 진행 건이 #71 에 이어지고 「Any Vendor」 동의가 되돌아갔다.
  describe('늦게 끝난 옛 견적의 일은 새 견적의 것을 덮지 않는다(§34.5)', () => {
    /** 판정한 뒤로 새 견적(72)이 왔다. */
    const overtaken = (): void => {
      lockOrder.mockImplementation(lockedAs({ latestQuoteId: 72n }));
    };

    it('내용이 같은 견적의 연결 · 동의 표시 — 새 견적이 왔거나 파트가 바뀌었으면 손대지 않는다', async () => {
      const agreed = { ...U15, any_vendor_agreed: true };
      tx.spBomQuoteItem.findMany.mockResolvedValue([{ id: 11n, rowIdx: 0, sourceRow: { componentId: 'a' } }]);
      repicked([agreed]);
      overtaken();
      await syncSmtParts(7n, log);
      await settleSmtParts(7n);
      expect(db.spSmtPart.updateMany).not.toHaveBeenCalled();
      lockOrder.mockImplementation(lockedAs({}));
      db.spSmtPart.updateMany.mockResolvedValue({ count: 0 });
      await syncSmtParts(7n, log);
      expect(tx.spBomQuoteItem.update).not.toHaveBeenCalled();
      db.spSmtPart.updateMany.mockResolvedValue({ count: 1 });
      await syncSmtParts(7n, log);
      expect(tx.spBomQuoteItem.update).toHaveBeenCalledTimes(1);
    });

    it('고객이 그사이 장바구니에 담은 것은 새 견적이 아니다 — 잇는다', async () => {
      repicked([U15]);
      lockOrder.mockImplementation(lockedAs({ ctId: 900, state: 'cart', orderedQuoteId: 71n }));
      await syncSmtParts(7n, log);
      expect(db.spSmtPart.updateMany).toHaveBeenCalledTimes(1);
    });

    it('새로 만든 Case — 만드는 사이 새 견적이 왔으면 잇지 않고 되돌린다', async () => {
      shopLink.mockResolvedValue(null);
      db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()), files: null });
      db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', quoteId: 'quote-uuid' });
      overtaken();
      expect(await createSmtPart(7n, 'pcb', 'admin', log)).toEqual({ ok: false, error: 'CHANGED' });
      expect(db.spSmtPart.create).not.toHaveBeenCalled();
      expect(db.spOrderSpec.deleteMany).toHaveBeenCalledWith({ where: { id: 21800n, mbId: null } });
    });

    it('시키지 않게 된 Case 치우기 — 새 견적이 왔거나, 누가 손댔거나, 먼저 옮겨졌으면 두고, 치울 때는 닫은 다음에 지운다', async () => {
      const unrequested = (): void => {
        shopLink.mockResolvedValue(null);
        db.spSmtOrder.findUnique.mockResolvedValue(behind(['parts']));
        db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['parts', 'smt'], metalMaskSupply: null, partsCustomerAll: true, quantity: 6, files: null, envelope: JSON.stringify(envelope()) });
        db.spBomQuote.findUnique.mockResolvedValue({ status: 'requested', setQty: 6, spareQty: 0 });
        db.spSmtPart.deleteMany.mockResolvedValue({ count: 1 });
      };
      unrequested();
      overtaken();
      await syncSmtParts(7n, log);
      lockOrder.mockImplementation(async (key: unknown, work: LockedWork) => {
        db.spBomRfq.aggregate.mockResolvedValue({ _count: 1, _max: { updatedAt: null } });
        return lockedAs({})(key, work);
      });
      await syncSmtParts(7n, log);
      expect(db.spSmtPart.deleteMany).not.toHaveBeenCalled();
      db.spBomRfq.aggregate.mockResolvedValue(NOT_ASKED);
      lockOrder.mockImplementation(lockedAs({}));
      db.spSmtPart.deleteMany.mockResolvedValue({ count: 0 });
      await syncSmtParts(7n, log);
      expect(closeRfqs).not.toHaveBeenCalled();
      expect(db.spBomQuote.deleteMany).not.toHaveBeenCalled();
      db.spSmtPart.deleteMany.mockResolvedValue({ count: 1 });
      await syncSmtParts(7n, log);
      expect(closeRfqs).toHaveBeenCalledExactlyOnceWith(1800n, tx);
      expect(db.spBomQuote.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('지워진 Case 를 가리키던 낡은 줄만 치운다 — 그사이 다른 일이 이어 둔 줄은 건드리지 않는다', async () => {
      shopLink.mockResolvedValue(null);
      db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()), files: null });
      expect(await createSmtPart(7n, 'pcb', 'admin', log)).toMatchObject({ ok: true });
      expect(db.spSmtPart.deleteMany).not.toHaveBeenCalled();
      db.spSmtOrder.findUnique.mockResolvedValue(order({ parts: [{ id: 4n, kind: 'pcb', refId: 999n, quoteRefId: 70n }] }));
      db.spOrderSpec.findUnique.mockResolvedValue({ status: 'deleted' });
      await createSmtPart(7n, 'pcb', 'admin', log);
      expect(db.spSmtPart.deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { id: 4n, refId: 999n } });
    });
  });

  it('파트 하나가 실패해도 나머지는 맞춘다 — 없는 의뢰는 아무 일도 없다', async () => {
    shopLink.mockResolvedValue(null);
    db.spSmtQuote.findUnique.mockResolvedValue({ processes: ['pcb', 'parts', 'smt'], quantity: 6, envelope: JSON.stringify(envelope()), files: null });
    tx.spOrderSpec.create.mockRejectedValueOnce(new Error('db down'));
    db.spBomQuote.findUnique.mockImplementation(({ include }: { include?: unknown }) =>
      Promise.resolve(include === undefined ? { id: 1747n, mbId: 'apibot' } : { id: 1747n, mbId: 'apibot', items: [], sheets: [] }),
    );
    await syncSmtParts(7n, log);
    // PCB 는 쓰다 실패했고, 부품은 만들어진다.
    expect(db.spSmtPart.create.mock.calls.map((call) => (call[0] as { data: { kind: string } }).data.kind)).toEqual(['parts']);
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    await expect(syncSmtParts(9n, log)).resolves.toBeUndefined();
  });
});
