import type { FastifyBaseLogger } from 'fastify';
import type { BomQuoteDetailType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 부품 견적(BOM) 만들기 — 로컬 개발 전용(docs §13.18). 이 서버의 /api/svc 와 부품 엔진은 흉내다.
const { db, source, loadParts, createPart, download, engine } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findUnique: vi.fn() },
    spFile: { findFirst: vi.fn() },
    spBomQuote: { findMany: vi.fn(), updateMany: vi.fn() },
  },
  source: vi.fn(),
  loadParts: vi.fn(),
  createPart: vi.fn(),
  download: vi.fn(),
  engine: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ downloadFromFileServer: download, uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
vi.mock('./smartsmt-shop-order', () => ({ isSmtOrderedAlready: vi.fn(), changeSmtCart: vi.fn(), releaseSmtCart: vi.fn() }));
vi.mock('./smartsmt-parts', () => ({ loadSmtParts: loadParts, createSmtPart: createPart }));
vi.mock('./smartsmt-replay', () => ({ smartsmtReplaySource: source }));
vi.mock('./engine-client', () => ({ engineFetch: engine }));

const { getSmtBomBuild, readSmtBomBuildWant, resetSmtBomBuilds, startSmtBomBuild } = await import('./smartsmt-bom-build');

const SELF = 'http://127.0.0.1:3333';
const SHA = 'a'.repeat(64);
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
/** 글자 일부 대조 — toMatchObject 안에서 쓴다. */
const has = (part: string): string => expect.stringContaining(part) as string;

const envelope = (over: { sourceQty?: unknown; quantities?: Record<string, unknown>; strategy?: string; quotedAs?: string | null } = {}) => ({
  header: { strategy: over.strategy ?? 'SAMPLE', ...('quotedAs' in over ? { parts_procurement_mode: over.quotedAs } : {}), quantities: over.quantities ?? { make_set_qty: 5, spare_set_qty: 1, total_set_qty: 6, order_type: 'sample' } },
  quote: { quantity: 6, integrated: { blocks: [{ block: 'PARTS', quote_ref: '1752', source_qty: 'sourceQty' in over ? over.sourceQty : 6 }] } },
});

/** 의뢰 — 부품을 시켰고, 견적서의 BOM 견적은 이 환경에 없고, BOM 파일은 붙어 있다. */
const order = (over: { files?: unknown[]; part?: Record<string, unknown> | null } = {}): void => {
  db.spSmtOrder.findUnique.mockResolvedValue({
    id: 7n,
    orderId: 'ORDER-1',
    latestQuote: {
      id: 70n,
      envelope: JSON.stringify(envelope()),
      files: over.files ?? [{ part: 'bom', name: 'bom.xlsx', bytes: 3, sha256: SHA, check: 'match' }],
    },
  });
  loadParts.mockResolvedValue(
    over.part === null ? [] : [{ kind: 'parts', requested: true, refId: null, creatable: false, blockReason: 'NO_BOM_QUOTE', ...over.part }],
  );
};

const detail = (over: Partial<BomQuoteDetailType> = {}): BomQuoteDetailType => {
  const now = '2026-12-05T00:00:00.000Z';
  return {
    id: '900', title: 'bom.xlsx', sourceKind: 'upload', status: 'draft', fileName: 'bom.xlsx', itemCount: 0, includedCount: 0, matchedCount: 0,
    finalTotal: 0, createdAt: now, updatedAt: now, requestedAt: null, answeredAt: null, canceledAt: null, purgeAfter: null, cancelRetentionDays: null,
    engineJobId: 'J1', procurementMode: 'sample', orderState: 'none', orderProgress: null, buildStatus: 'ready',
    sheets: [{ sheetIndex: 0, sheetName: 'BOM', status: 'parsed', componentCount: 1, selected: true, hasItems: true, failureReason: null, warnings: [] }],
    enrichStatus: 'done', enrichedAt: now, supplierSearchLimitedCount: 0, supplierSearchLimitSummary: null, partDataStatus: 'ready',
    partDataFailureReason: null, setQty: 1, spareQty: 0, itemsTotal: 0, shippingFee: 0, managementFee: 0, usdKrwRateUsed: null,
    exchangeRateSnapshot: null, uncostedCount: 0, customerMemo: null, confirmedShippingFee: null, confirmedManagementFee: null,
    confirmedTotal: null, confirmedDeliveryDate: null, answerNote: null, items: [],
    ...over,
  };
};
const jobBody = (status: 'running' | 'completed' | 'failed') => ({
  result: true,
  data: {
    job_id: 'J1', engine: 'smartbom', filename: 'bom.xlsx', status, progress: 0, message: status === 'failed' ? '읽을 수 없는 파일' : '', error: null,
    result_available: status === 'completed', supplier_search: { status: null, progress: 0, message: '', error: null, result_available: false },
  },
});

/** 이 서버의 /api/svc 흉내 — "METHOD 경로" 마다 차례로 내줄 응답. 마지막 응답은 되풀이한다. */
const selfApi = (script: Record<string, { status?: number; body: unknown }[]>) => {
  const calls: { key: string; body: unknown }[] = [];
  const cursor = new Map<string, number>();
  const fetchImpl = ((url: string, init: RequestInit) => {
    const key = `${init.method ?? 'GET'} ${new URL(url).pathname.replace('/api/svc', '')}`;
    calls.push({ key, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : null });
    const steps = script[key];
    if (steps === undefined) return Promise.resolve(Response.json({ error: 'NO_SCRIPT', message: key }, { status: 500 }));
    const index = Math.min(cursor.get(key) ?? 0, steps.length - 1);
    cursor.set(key, index + 1);
    const step = steps[index];
    return Promise.resolve(Response.json(step?.body ?? null, { status: step?.status ?? 200 }));
  }) as unknown as typeof fetch;
  return { fetchImpl, calls, keys: () => calls.map((call) => call.key) };
};
const ok = (data: BomQuoteDetailType) => ({ body: { result: true, data } });
const options = (fetchImpl: typeof fetch) => ({ selfBase: SELF, fetchImpl, sleep: () => Promise.resolve() });

beforeEach(() => {
  vi.clearAllMocks();
  resetSmtBomBuilds();
  source.mockReturnValue('https://source.test');
  order();
  db.spFile.findFirst.mockResolvedValue({ pathToken: 'token-bom', originFileName: 'bom.xlsx' });
  db.spBomQuote.findMany.mockResolvedValue([]);
  db.spBomQuote.updateMany.mockResolvedValue({ count: 1 });
  download.mockResolvedValue({ buffer: Buffer.from('bom') });
  engine.mockResolvedValue(new Response('{}'));
  createPart.mockResolvedValue({ ok: true, part: {} });
});

describe('견적서 → BOM 견적의 수량 · 조달 모드', () => {
  it('SmartSMT 가 넣는 것과 같게 — 세트 수 전체를 setQty 로, 여유분은 0', () => {
    expect(readSmtBomBuildWant(envelope())).toEqual({ setQty: 6, spareQty: 0, procurementMode: 'sample' });
  });
  it('부품 블록의 수량이 없으면 세트 수 합계 → 견적 수량 → 1', () => {
    expect(readSmtBomBuildWant(envelope({ sourceQty: null })).setQty).toBe(6);
    expect(readSmtBomBuildWant(envelope({ sourceQty: null, quantities: {} })).setQty).toBe(6);
    expect(readSmtBomBuildWant({}).setQty).toBe(1);
    expect(readSmtBomBuildWant(null)).toEqual({ setQty: 1, spareQty: 0, procurementMode: 'sample' });
  });
  it('양산은 주문 종류(없으면 전략)로 안다', () => {
    expect(readSmtBomBuildWant(envelope({ quantities: { order_type: 'mass' } })).procurementMode).toBe('mass');
    expect(readSmtBomBuildWant(envelope({ quantities: {}, strategy: 'MASS' })).procurementMode).toBe('mass');
    expect(readSmtBomBuildWant(envelope({ quantities: { order_type: 'sample' }, strategy: 'MASS' })).procurementMode).toBe('sample');
  });
  it('부품 견적을 받은 방식이 오면(버전 "21") 생산 유형보다 그것이 먼저다', () => {
    expect(readSmtBomBuildWant(envelope({ quotedAs: 'sample', quantities: { order_type: 'mass' }, strategy: 'MASS' })).procurementMode).toBe('sample');
    expect(readSmtBomBuildWant(envelope({ quotedAs: 'mass' })).procurementMode).toBe('mass');
    // 아직 받지 못했으면 null 로 온다.
    expect(readSmtBomBuildWant(envelope({ quotedAs: null, quantities: { order_type: 'mass' } })).procurementMode).toBe('mass');
  });
});

describe('상태', () => {
  it('되받을 환경이 없는 곳(운영 · 개발 서버)은 늘 unavailable — 견적을 찾지도 않는다', async () => {
    source.mockReturnValue(null);
    expect(await getSmtBomBuild(7n)).toEqual({ state: 'unavailable', step: null, message: null, bomQuoteId: null });
    expect(loadParts).not.toHaveBeenCalled();
    expect((await startSmtBomBuild(7n, 'admin', log, options(selfApi({}).fetchImpl)))?.status.state).toBe('unavailable');
    expect(db.spBomQuote.findMany).not.toHaveBeenCalled();
  });
  it('없는 의뢰는 null', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await getSmtBomBuild(7n)).toBeNull();
    expect(await startSmtBomBuild(7n, 'admin', log, options(selfApi({}).fetchImpl))).toBeNull();
  });
  it('부품 파트가 이미 이어졌으면 linked, 이 환경에 그 견적이 있으면([Case 만들기]가 한다) · 부품을 안 시켰으면 unavailable', async () => {
    order({ part: { refId: '2289' } });
    expect((await getSmtBomBuild(7n))?.state).toBe('linked');
    order({ part: { creatable: true, blockReason: null } });
    expect((await getSmtBomBuild(7n))?.state).toBe('unavailable');
    order({ part: { requested: false, blockReason: null } });
    expect((await getSmtBomBuild(7n))?.state).toBe('unavailable');
    order({ part: null });
    expect((await getSmtBomBuild(7n))?.state).toBe('unavailable');
  });
  it('BOM 파일이 붙어 있지 않으면 만들 수 없다 — 먼저 받으라고 알린다', async () => {
    order({ files: [{ part: 'bom', name: 'bom.xlsx', bytes: 3, sha256: SHA, check: 'missing' }] });
    expect(await getSmtBomBuild(7n)).toMatchObject({ state: 'unavailable', message: has('다시 가져오기') });
  });
  it('만들 수 있으면 idle — 같은 파일로 만든 견적이 있으면 그것을 쓴다고 알린다', async () => {
    expect(await getSmtBomBuild(7n)).toMatchObject({ state: 'idle', bomQuoteId: null, message: has('새로 만듭니다') });
    db.spBomQuote.findMany.mockResolvedValue([{ id: 2276n, buildStatus: 'ready', enrichStatus: 'done', updatedAt: new Date(0) }]);
    expect(await getSmtBomBuild(7n)).toMatchObject({ state: 'idle', bomQuoteId: '2276', message: has('#2276') });
    // 같은 파일 · 서비스 계정 · 초안 · 실패하지 않은 것만 본다.
    expect(db.spBomQuote.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { mbId: 'apibot', contentHash: SHA, status: 'draft', buildStatus: { not: 'failed' } } }),
    );
  });
});

describe('만들기', () => {
  it('새로 — 파일을 올리고, 분석 → 시트 계산 → 공급사 확인을 기다리고, 수량을 맞추고, 부품 파트를 잇는다', async () => {
    const api = selfApi({
      'POST /bom/quotes': [{ status: 201, body: { result: true, data: { quoteId: '900', jobId: 'J1' } } }],
      'GET /bom/quotes/900': [ok(detail({ buildStatus: 'parsing', enrichStatus: 'idle' })), ok(detail({ enrichStatus: 'searching' })), ok(detail())],
      'GET /bom/jobs/J1': [{ body: jobBody('running') }, { body: jobBody('completed') }],
      'POST /bom/quotes/900/prepare': [ok(detail({ buildStatus: 'selecting', enrichStatus: 'idle' }))],
      'POST /bom/quotes/900/build': [ok(detail({ enrichStatus: 'searching' }))],
      'PATCH /bom/quotes/900': [ok(detail({ setQty: 6 }))],
    });
    const started = await startSmtBomBuild(7n, 'admin', log, options(api.fetchImpl));
    expect(started?.status).toMatchObject({ state: 'running' });
    expect((await getSmtBomBuild(7n))?.state).toBe('running');
    await started?.done;

    expect(api.keys()).toEqual([
      'POST /bom/quotes',
      'GET /bom/quotes/900',
      'GET /bom/jobs/J1',
      'GET /bom/jobs/J1',
      'POST /bom/quotes/900/prepare',
      'POST /bom/quotes/900/build',
      'GET /bom/quotes/900',
      'GET /bom/quotes/900',
      'PATCH /bom/quotes/900',
    ]);
    expect(download).toHaveBeenCalledWith('token-bom');
    expect(api.calls[0]?.body).toMatchObject({ procurementMode: 'sample' });
    expect(api.calls.find((call) => call.key === 'POST /bom/quotes/900/build')?.body).toEqual({ sheetIndexes: [0] });
    expect(api.calls.at(-1)?.body).toEqual({ setQty: 6, spareQty: 0, procurementMode: 'sample' });
    expect(createPart).toHaveBeenCalledWith(7n, 'parts', 'admin', log, { bomQuoteId: 900n });
    // 끝난 작업은 잊는다 — 그 뒤는 파트가 이어졌는지로 안다.
    order({ part: { refId: '2300' } });
    expect((await getSmtBomBuild(7n))?.state).toBe('linked');
  });

  it('같은 파일로 만든 견적이 있으면 올리지 않는다 — 수량이 같으면 엔진도 부르지 않는다', async () => {
    db.spBomQuote.findMany.mockResolvedValue([{ id: 2276n, buildStatus: 'ready', enrichStatus: 'done', updatedAt: new Date(0) }]);
    const api = selfApi({ 'GET /bom/quotes/2276': [ok(detail({ id: '2276', setQty: 6 }))] });
    await (await startSmtBomBuild(7n, 'admin', log, options(api.fetchImpl)))?.done;
    expect(api.keys()).toEqual(['GET /bom/quotes/2276']);
    expect(download).not.toHaveBeenCalled();
    expect(engine).not.toHaveBeenCalled();
    expect(createPart).toHaveBeenCalledWith(7n, 'parts', 'admin', log, { bomQuoteId: 2276n });
  });

  it('수량이 다른데 엔진이 꺼져 있으면 고치지 않는다 — 줄이 낡은 값으로 주저앉지 않게', async () => {
    db.spBomQuote.findMany.mockResolvedValue([{ id: 2276n, buildStatus: 'ready', enrichStatus: 'done', updatedAt: new Date(0) }]);
    engine.mockRejectedValue(new Error('ECONNREFUSED'));
    const api = selfApi({ 'GET /bom/quotes/2276': [ok(detail({ id: '2276', setQty: 5, spareQty: 1 }))] });
    await (await startSmtBomBuild(7n, 'admin', log, options(api.fetchImpl)))?.done;
    expect(api.keys()).toEqual(['GET /bom/quotes/2276']);
    expect(createPart).not.toHaveBeenCalled();
    expect(await getSmtBomBuild(7n)).toMatchObject({ state: 'failed', bomQuoteId: '2276', message: has('엔진') });
  });

  it('엔진이 꺼져 있어 올리지 못하면 실패로 남고, 다시 누르면 다시 한다', async () => {
    const down = selfApi({ 'POST /bom/quotes': [{ status: 502, body: { result: false, error: 'BOM_ENGINE_UNREACHABLE' } }] });
    await (await startSmtBomBuild(7n, 'admin', log, options(down.fetchImpl)))?.done;
    expect(await getSmtBomBuild(7n)).toMatchObject({ state: 'failed', message: has('부품 엔진에 접속하지 못했습니다') });

    db.spBomQuote.findMany.mockResolvedValue([{ id: 2276n, buildStatus: 'ready', enrichStatus: 'done', updatedAt: new Date(0) }]);
    const up = selfApi({ 'GET /bom/quotes/2276': [ok(detail({ id: '2276', setQty: 6 }))] });
    await (await startSmtBomBuild(7n, 'admin', log, options(up.fetchImpl)))?.done;
    expect(createPart).toHaveBeenCalledTimes(1);
  });

  it('분석에서 멈춘 견적은 실패로 적는다 — 다음에 이어받지 않게', async () => {
    const api = selfApi({
      'POST /bom/quotes': [{ status: 201, body: { result: true, data: { quoteId: '900', jobId: 'J1' } } }],
      'GET /bom/quotes/900': [ok(detail({ buildStatus: 'parsing', enrichStatus: 'idle' }))],
      'GET /bom/jobs/J1': [{ body: jobBody('failed') }],
    });
    await (await startSmtBomBuild(7n, 'admin', log, options(api.fetchImpl)))?.done;
    expect(db.spBomQuote.updateMany).toHaveBeenCalledWith({ where: { id: 900n, mbId: 'apibot', buildStatus: 'parsing' }, data: { buildStatus: 'failed' } });
    expect(await getSmtBomBuild(7n)).toMatchObject({ state: 'failed', bomQuoteId: '900', message: has('BOM 분석 실패') });
    expect(createPart).not.toHaveBeenCalled();
  });

  it('만들다 만 견적은 기한 안에서만 이어받는다 — 오래 멈춘 것은 버리고 새로 만든다', async () => {
    const now = Date.parse('2026-12-05T04:00:00Z');
    db.spBomQuote.findMany.mockResolvedValue([
      { id: 950n, buildStatus: 'ready', enrichStatus: 'searching', updatedAt: new Date(now - 60 * 60_000) },
      { id: 940n, buildStatus: 'selecting', enrichStatus: 'idle', updatedAt: new Date(now - 60_000) },
    ]);
    const api = selfApi({
      'GET /bom/quotes/940': [ok(detail({ id: '940', buildStatus: 'selecting', enrichStatus: 'idle', setQty: 6 })), ok(detail({ id: '940', setQty: 6 }))],
      'POST /bom/quotes/940/build': [ok(detail({ id: '940', enrichStatus: 'searching', setQty: 6 }))],
    });
    await (await startSmtBomBuild(7n, 'admin', log, { ...options(api.fetchImpl), now: () => now }))?.done;
    expect(api.keys()).toEqual(['GET /bom/quotes/940', 'POST /bom/quotes/940/build', 'GET /bom/quotes/940']);
    expect(createPart).toHaveBeenCalledWith(7n, 'parts', 'admin', log, { bomQuoteId: 940n });
  });

  it('도는 중에 또 누르면 하나만 돈다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    db.spBomQuote.findMany.mockResolvedValue([{ id: 2276n, buildStatus: 'ready', enrichStatus: 'done', updatedAt: new Date(0) }]);
    const api = selfApi({ 'GET /bom/quotes/2276': [ok(detail({ id: '2276', setQty: 6 }))] });
    const slow = (async (url: string, init: RequestInit) => {
      await gate;
      return api.fetchImpl(url, init);
    }) as unknown as typeof fetch;
    const first = await startSmtBomBuild(7n, 'admin', log, options(slow));
    const second = await startSmtBomBuild(7n, 'admin', log, options(slow));
    expect(second?.status.state).toBe('running');
    release();
    await first?.done;
    await second?.done;
    expect(createPart).toHaveBeenCalledTimes(1);
  });

  it('부품 Case 를 못 만들면 그 이유로 실패한다', async () => {
    db.spBomQuote.findMany.mockResolvedValue([{ id: 2276n, buildStatus: 'ready', enrichStatus: 'done', updatedAt: new Date(0) }]);
    createPart.mockResolvedValue({ ok: false, error: 'NO_BOM_QUOTE' });
    const api = selfApi({ 'GET /bom/quotes/2276': [ok(detail({ id: '2276', setQty: 6 }))] });
    await (await startSmtBomBuild(7n, 'admin', log, options(api.fetchImpl)))?.done;
    expect(await getSmtBomBuild(7n)).toMatchObject({ state: 'failed', message: has('부품 진행 건을 만들지 못했습니다') });
  });
});
