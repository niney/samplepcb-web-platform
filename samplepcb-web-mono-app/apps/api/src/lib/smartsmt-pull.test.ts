import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleEnvelope } from './smartsmt-sample';
import { verifySmartsmtToken } from './smartsmt-token';

const { db, tx, upload, ordered, change, release } = vi.hoisted(() => ({
  tx: {
    spSmtOrder: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    spSmtQuote: { create: vi.fn() },
    spFile: { create: vi.fn() },
  },
  db: { spSmtQuote: { findUnique: vi.fn() }, spSmtOrder: { findUnique: vi.fn() }, $transaction: vi.fn() },
  upload: vi.fn(),
  ordered: vi.fn(),
  change: vi.fn(),
  release: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: upload, deleteFromFileServer: vi.fn() }));
// 그 주문 번호의 의뢰가 영카트에서 주문됐는지(docs §13) — 카트 조회는 흉내로 바꾼다.
vi.mock('./smartsmt-shop-order', () => ({ isSmtOrderedAlready: ordered, changeSmtCart: change, releaseSmtCart: release }));

const { pullSmartsmtQuote, smartsmtBaseUrl } = await import('./smartsmt-pull');

const SECRET = 'pull-test-secret-0123456789abcdefghijklmnopqrstuv';
const BASE = 'http://smartsmt.test:8090';
const ORDER = '123456789abc';
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;

/** SmartSMT 의 응답을 흉내 낸다. 받은 요청은 calls 에 쌓인다. */
const peer = (status: number, body: string) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(new Response(body, { status }));
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
};
const peerError = (reason: string): string => JSON.stringify({ detail: { reason, message: '…' } });

/** 저장할 때 의뢰를 잠그고 보니 이런 상태다 — 처음 보는 주문이면 null. */
const lockedAs = (order: Record<string, unknown> | null): void => {
  change.mockImplementation(async (_key: unknown, work: (client: typeof tx, now: unknown) => Promise<unknown>) => ({
    paying: false,
    value: (await db.$transaction((client: typeof tx) => work(client, order))) as unknown,
  }));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SMARTSMT_SHARED_SECRET', SECRET);
  vi.stubEnv('JWT_SECRET', 'pull-test-jwt-secret-0123456789abcdefghijklmnop');
  vi.stubEnv('SMARTSMT_BASE_URL', `${BASE}/`);
  db.spSmtQuote.findUnique.mockResolvedValue(null);
  db.spSmtOrder.findUnique.mockResolvedValue(null);
  tx.spSmtOrder.findUnique.mockResolvedValue(null);
  ordered.mockResolvedValue(false);
  lockedAs(null);
  release.mockResolvedValue(true);
  db.$transaction.mockImplementation((run: (client: typeof tx) => Promise<unknown>) => run(tx));
  tx.spSmtOrder.upsert.mockResolvedValue({ id: 7n });
  tx.spSmtQuote.create.mockResolvedValue({ id: 70n });
});

describe('SmartSMT 견적서 가져오기 — 요청', () => {
  it('주문 번호를 주소에 싣고, SmartSMT 용 토큰(iss=samplepcb, aud=smartsmt)으로 부른다', async () => {
    const { fetchImpl, calls } = peer(404, peerError('NOT_FOUND'));
    await pullSmartsmtQuote('A B/1&x', log, { fetchImpl });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${BASE}/api/pricing/envelope?orderId=A%20B%2F1%26x`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.redirect).toBe('manual');
    const header = (calls[0]?.init.headers as Record<string, string>).authorization ?? '';
    expect(header.startsWith('Bearer ')).toBe(true);
    expect(verifySmartsmtToken(header.slice(7), SECRET, { iss: 'samplepcb', aud: 'smartsmt' }).ok).toBe(true);
    // 로그인 인계용이나 우리 수신용 자리에서는 통하지 않는 토큰이다.
    expect(verifySmartsmtToken(header.slice(7), SECRET, { iss: 'smartsmt', aud: 'samplepcb' }).ok).toBe(false);
  });

  it('주소나 공유 비밀이 없으면 부르지 않는다 (503)', async () => {
    const { fetchImpl, calls } = peer(200, '{}');
    vi.stubEnv('SMARTSMT_BASE_URL', '');
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject({ ok: false, status: 503, error: 'SMARTSMT_NOT_CONFIGURED' });
    vi.stubEnv('SMARTSMT_BASE_URL', BASE);
    vi.stubEnv('SMARTSMT_SHARED_SECRET', '');
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject({ ok: false, status: 503, error: 'SMARTSMT_NOT_CONFIGURED' });
    expect(calls).toHaveLength(0);
  });

  it('주소 설정은 http(s) 만 받고 끝의 / 를 뗀다', () => {
    expect(smartsmtBaseUrl({ SMARTSMT_BASE_URL: ' http://1.2.3.4:8090// ' })).toBe('http://1.2.3.4:8090');
    expect(smartsmtBaseUrl({ SMARTSMT_BASE_URL: 'ftp://x' })).toBeNull();
    expect(smartsmtBaseUrl({ SMARTSMT_BASE_URL: 'smartsmt' })).toBeNull();
    expect(smartsmtBaseUrl({})).toBeNull();
  });
});

describe('SmartSMT 견적서 가져오기 — 저장', () => {
  // 실제 응답 글자 — 숫자 표기(1.0)까지 받은 그대로 남는지 본다.
  const body = JSON.stringify(buildSampleEnvelope({ orderId: ORDER })).replace('"volume_factor":1,', '"volume_factor":1.0,');

  it('200 견적서 → 저장한다 (출처 pull, 파일은 전부 missing, 견적서는 받은 글자 그대로)', async () => {
    const { fetchImpl } = peer(200, body);
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toEqual({
      ok: true,
      quoteId: 'Q-123456-123456-123abc',
      orderId: ORDER,
      duplicate: false,
    });
    const quote = (tx.spSmtQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(quote).toMatchObject({ source: 'pull', quoteId: 'Q-123456-123456-123abc', orderId: ORDER });
    expect(quote.envelope).toBe(body);
    expect(quote.envelope as string).toContain('"volume_factor":1.0,');
    expect((quote.files as { check: string }[]).map((file) => file.check)).toEqual(['missing', 'missing', 'missing']);
    expect(String(quote.finalTotal)).toBe('1186232');
    expect(upload).not.toHaveBeenCalled();
    expect(tx.spFile.create).not.toHaveBeenCalled();
  });

  it('이미 갖고 있는 견적이면 저장하지 않고 duplicate 로 답한다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n });
    const { fetchImpl } = peer(200, body);
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject({ ok: true, duplicate: true });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('이미 주문된 의뢰는 가져오지 않는다 (409 ORDER_LOCKED) — 저장하지 않는다', async () => {
    ordered.mockResolvedValue(true);
    const { fetchImpl } = peer(200, body);
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject({ ok: false, status: 409, error: 'ORDER_LOCKED' });
    expect(ordered).toHaveBeenCalledWith(ORDER);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('장바구니에만 담긴 의뢰는 가져와 저장하고, 담아 둔 카트 줄을 뺀다', async () => {
    const order = { id: 7n, ctId: 501, orderedQuoteId: 70n };
    lockedAs({ ...order, state: 'cart' });
    const { fetchImpl } = peer(200, body);
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject({ ok: true, duplicate: false });
    expect(release).toHaveBeenCalledExactlyOnceWith(tx, expect.objectContaining(order));
  });

  it('부품을 다시 계산하는 중이면 저장하지 않는다 (409) — 부품 금액이 바꾸기 전 세트 수의 것이다(§33.2)', async () => {
    const envelope = buildSampleEnvelope({ review: true, orderId: ORDER }) as { quote: { integrated: { blocks: { block: string; detail: object }[] } } };
    const parts = envelope.quote.integrated.blocks.find((entry) => entry.block === 'PARTS');
    if (parts === undefined) throw new Error('견본에 PARTS 블록이 없습니다');
    // 단위나 환율 사유가 함께 있으면 reason 은 그 사유로 오고 두 세트 수는 칸으로만 온다(SmartSMT 회신 12-27).
    Object.assign(parts, { included: true, reason: 'UNIT_UNVERIFIED', detail: { ...parts.detail, qty_mismatch: { source_qty: 606, assembled_qty: 253 } } });
    const { fetchImpl } = peer(200, JSON.stringify(envelope));
    const result = await pullSmartsmtQuote(ORDER, log, { fetchImpl, replaceConfirmedAt: new Date() });
    expect(result).toMatchObject({ ok: false, status: 409, error: 'SMARTSMT_RECALCULATING' });
    expect((result as { message: string }).message).toContain('606세트 기준입니다(견적은 253세트)');
    expect(ordered).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  describe('담당자가 확정한 견적이 있으면 — 풀겠다고 한 그 확정만 푼다(§33.3)', () => {
    const FIRST = new Date('2026-12-28T05:48:14.123Z');
    const AGAIN = new Date('2026-12-28T05:49:32.456Z');
    const confirmedAs = (at: Date, total: number) => ({
      latestQuote: {
        quoteId: 'Q-KEPT',
        currency: 'KRW',
        envelope: '{}',
        review: { status: 'confirmed', total: new Prisma.Decimal(total), confirmedAt: at, updatedAt: new Date() },
      },
    });
    const { fetchImpl } = peer(200, body);
    const asks = (at: Date, total: number) => ({
      ok: false,
      status: 409,
      error: 'QUOTE_CONFIRMED',
      confirmed: { quoteId: 'Q-KEPT', confirmedAt: at.toISOString(), total, currency: 'KRW' },
    });
    const nothingSaved = (): void => {
      expect(tx.spSmtQuote.create).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
    };
    beforeEach(() => {
      db.spSmtOrder.findUnique.mockResolvedValue(confirmedAs(FIRST, 849_327));
      tx.spSmtOrder.findUnique.mockResolvedValue(confirmedAs(FIRST, 849_327));
      lockedAs({ id: 7n, ctId: 501, orderedQuoteId: 70n, state: 'cart' });
    });

    it('먼저 묻는다 (409 QUOTE_CONFIRMED) — 무엇이 풀리는지(견적 · 확정 시각 · 금액) 함께 준다', async () => {
      expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject(asks(FIRST, 849_327));
      expect(db.$transaction).not.toHaveBeenCalled();
      nothingSaved();
    });

    it('그 확정을 풀겠다고 하면 저장한다', async () => {
      expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl, replaceConfirmedAt: FIRST })).toMatchObject({ ok: true, duplicate: false });
      expect(tx.spSmtQuote.create).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    });

    it('묻는 사이 다시 확정했으면 다시 묻는다 — 앞의 대답으로 새 확정을 풀지 않는다', async () => {
      db.spSmtOrder.findUnique.mockResolvedValue(confirmedAs(AGAIN, 900_000));
      expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl, replaceConfirmedAt: FIRST })).toMatchObject(asks(AGAIN, 900_000));
      expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('저장하려고 의뢰를 잠근 뒤에도 다시 본다 — 가져오는 사이 확정했거나 다시 확정한 것', async () => {
      tx.spSmtOrder.findUnique.mockResolvedValue(confirmedAs(AGAIN, 900_000));
      expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl, replaceConfirmedAt: FIRST })).toMatchObject(asks(AGAIN, 900_000));
      db.spSmtOrder.findUnique.mockResolvedValue(null);
      expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject(asks(AGAIN, 900_000));
      expect(db.$transaction).toHaveBeenCalledTimes(2);
      nothingSaved();
    });

    it('묻는 사이 확정을 풀었으면 그대로 저장한다', async () => {
      db.spSmtOrder.findUnique.mockResolvedValue({ latestQuote: { quoteId: 'Q-KEPT', currency: 'KRW', envelope: '{}', review: null } });
      tx.spSmtOrder.findUnique.mockResolvedValue(null);
      expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl, replaceConfirmedAt: FIRST })).toMatchObject({ ok: true, duplicate: false });
    });
  });

  it('다른 주문의 견적서가 오면 저장하지 않는다', async () => {
    const { fetchImpl } = peer(200, body);
    expect(await pullSmartsmtQuote('OTHER-ORDER', log, { fetchImpl })).toMatchObject({ ok: false, status: 502, error: 'SMARTSMT_BAD_RESPONSE' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['JSON 이 아닌 응답', '<html>oops</html>'],
    ['견적서가 아닌 JSON', '{"hello":"world"}'],
    ['꼭 있어야 하는 칸이 없는 견적서', JSON.stringify({ kind: 'smartsmt.quote', envelope_version: '3', header: { quote_id: 'Q' }, quote: {} })],
  ])('%s → 502 SMARTSMT_BAD_RESPONSE, 저장하지 않는다', async (_label, text) => {
    const { fetchImpl } = peer(200, text);
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject({ ok: false, status: 502, error: 'SMARTSMT_BAD_RESPONSE' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe('SmartSMT 견적서 가져오기 — SmartSMT 가 거절할 때', () => {
  it.each([
    [403, 'BAD_KEY', 502, 'SMARTSMT_AUTH_REJECTED', 'BAD_KEY'],
    [401, 'EXPIRED', 502, 'SMARTSMT_AUTH_REJECTED', 'EXPIRED'],
    [404, 'NOT_FOUND', 404, 'SMARTSMT_NOT_FOUND', '24시간'],
    [409, 'NO_INPUTS', 409, 'SMARTSMT_NOT_READY', '계산하지 않은'],
    [409, 'NOT_PUBLISHABLE', 409, 'SMARTSMT_NOT_READY', '확정되지 않은'],
    [503, 'NO_KEY', 502, 'SMARTSMT_BAD_RESPONSE', 'NO_KEY'],
    [500, '', 502, 'SMARTSMT_BAD_RESPONSE', 'HTTP 500'],
    [302, '', 502, 'SMARTSMT_BAD_RESPONSE', 'HTTP 302'],
  ])('HTTP %i %s → %i %s', async (peerStatus, reason, status, error, hint) => {
    const { fetchImpl } = peer(peerStatus, reason === '' ? 'not json' : peerError(reason));
    const result = await pullSmartsmtQuote(ORDER, log, { fetchImpl });
    expect(result).toMatchObject({ ok: false, status, error });
    expect(result.ok ? '' : result.message).toContain(hint);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('접속 실패 · 시간 초과 → 502 SMARTSMT_UNREACHABLE', async () => {
    const fetchImpl = (() => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toMatchObject({ ok: false, status: 502, error: 'SMARTSMT_UNREACHABLE' });
  });
});

describe('SmartSMT 견적서 가져오기 — 같은 견적인지는 주문 번호와 내용으로 가린다', () => {
  // SmartSMT 는 읽을 때마다 견적번호 · 만든 시각을 새로 만든다 — 번호만 보면 같은 견적이 계속 새 견적으로 쌓인다.
  const stored = (over: Record<string, unknown> = {}): string =>
    JSON.stringify(buildSampleEnvelope({ review: true, orderId: ORDER, quoteId: 'Q-KEPT', madeAt: '2026-11-19T01:01:02+09:00', ...over }));
  const pulled = (over: Record<string, unknown> = {}): string =>
    JSON.stringify(buildSampleEnvelope({ review: true, orderId: ORDER, quoteId: 'Q-NEW', madeAt: '2026-11-19T01:06:45+09:00', ...over }));

  it('마지막 견적과 내용이 같으면 저장하지 않고, 우리가 보관한 견적번호를 돌려준다', async () => {
    // 확정한 견적이라도 내용이 같으면 묻지 않는다 — 바뀌는 것이 없다.
    db.spSmtOrder.findUnique.mockResolvedValue({ latestQuote: { quoteId: 'Q-KEPT', envelope: stored(), review: { status: 'confirmed', confirmedAt: new Date(), updatedAt: new Date() } } });
    const { fetchImpl } = peer(200, pulled());
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toEqual({ ok: true, quoteId: 'Q-KEPT', orderId: ORDER, duplicate: true });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.spSmtOrder.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { orderId: ORDER } }));
  });

  it('내용이 달라졌으면 새 견적으로 저장한다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue({ latestQuote: { quoteId: 'Q-KEPT', envelope: stored({ ownerName: '다른 이름' }) } });
    const { fetchImpl } = peer(200, pulled());
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl })).toEqual({ ok: true, quoteId: 'Q-NEW', orderId: ORDER, duplicate: false });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('처음 받는 주문이거나 보관한 견적서를 읽을 수 없으면 저장한다', async () => {
    const first = peer(200, pulled());
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl: first.fetchImpl })).toMatchObject({ ok: true, duplicate: false });
    db.spSmtOrder.findUnique.mockResolvedValue({ latestQuote: { quoteId: 'Q-KEPT', envelope: '{broken' } });
    const second = peer(200, pulled());
    expect(await pullSmartsmtQuote(ORDER, log, { fetchImpl: second.fetchImpl })).toMatchObject({ ok: true, duplicate: false });
    expect(db.$transaction).toHaveBeenCalledTimes(2);
  });
});
