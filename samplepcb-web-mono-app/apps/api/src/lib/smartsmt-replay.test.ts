import type { FastifyBaseLogger } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SmartsmtAttach from './smartsmt-attach';
import { buildSampleEnvelope, sampleFiles } from './smartsmt-sample';
import { verifySmartsmtToken } from './smartsmt-token';

// SmartSMT 견적서 되받기(docs §13.11) — 되받을 환경(개발 서버)의 읽기 주소는 흉내다.
const { db, tx, upload, ordered, change, release, attach, syncParts, syncPartsByOrderId } = vi.hoisted(() => ({
  tx: {
    spSmtOrder: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    spSmtQuote: { create: vi.fn() },
    spFile: { create: vi.fn() },
  },
  db: {
    spSmtQuote: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    spSmtOrder: { findUnique: vi.fn() },
    spSmtReceiveLog: { create: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  upload: vi.fn(),
  ordered: vi.fn(),
  change: vi.fn(),
  release: vi.fn(),
  attach: vi.fn(),
  syncParts: vi.fn(),
  syncPartsByOrderId: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: upload, deleteFromFileServer: vi.fn() }));
vi.mock('./smartsmt-shop-order', () => ({ isSmtOrderedAlready: ordered, changeSmtCart: change, releaseSmtCart: release }));
vi.mock('./smartsmt-parts', () => ({ syncSmtParts: syncParts, syncSmtPartsByOrderId: syncPartsByOrderId }));
vi.mock('./smartsmt-attach', async (original) => ({ ...(await original<typeof SmartsmtAttach>()), attachSmartsmtFiles: attach }));

const {
  SMARTSMT_REPLAY_ADDR_PREFIX,
  fillSmartsmtPulledQuote,
  pollSmartsmtReplay,
  replaySmartsmtOrder,
  resetSmartsmtReplayPoll,
  smartsmtReplayOwners,
  smartsmtReplayPoll,
  smartsmtReplaySource,
} = await import('./smartsmt-replay');

const SECRET = 'replay-test-secret-0123456789abcdefghijklmnopqrstu';
const SOURCE = 'https://source.test';
const ORDER = '123456789abc';
const OWNER = 'kim';
const NOW = Date.parse('2026-12-05T03:00:00Z');
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;

interface RemoteOrder {
  orderId: string;
  quoteId: string;
  requestedAt?: string;
  envelope?: Record<string, unknown>;
  state?: unknown;
  /** 내주는 파일 — 기본은 견본 파일 셋. 내용을 바꾸면 견적서의 해시와 어긋난다. sha256 은 목록에 실어 주는 해시(없으면 null). */
  files?: { part: string; name: string; buffer: Buffer; sha256?: string }[];
}

/** 되받을 환경을 흉내 낸다 — 의뢰 목록 · 한 건 · 원본 파일. 받은 요청은 calls 에 쌓인다. */
const remote = (orders: RemoteOrder[], options: { status?: number } = {}) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const filesOf = (order: RemoteOrder): NonNullable<RemoteOrder['files']> =>
    order.files ?? sampleFiles().map((file) => ({ part: file.part, name: file.filename, buffer: file.buffer }));
  const envelopeOf = (order: RemoteOrder) => order.envelope ?? buildSampleEnvelope({ orderId: order.orderId, quoteId: order.quoteId });
  const fetchImpl = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (options.status !== undefined) return Promise.resolve(new Response('{}', { status: options.status }));
    const { pathname } = new URL(url);
    const [, orderId, , part] = /^\/api\/smartsmt\/orders(?:\/([^/]+)(\/files\/([^/]+))?)?$/.exec(pathname) ?? [];
    if (orderId === undefined) {
      const items = orders.map((order) => ({
        order_id: order.orderId,
        title: order.orderId,
        processes: [],
        quote_id: order.quoteId,
        requested_at: order.requestedAt ?? new Date(NOW - 60_000).toISOString(),
        review_status: 'REVIEWING',
        estimated_total: null,
        confirmed_total: null,
        currency: 'KRW',
      }));
      return Promise.resolve(Response.json({ result: true, data: { total: items.length, items } }));
    }
    const order = orders.find((entry) => entry.orderId === decodeURIComponent(orderId));
    if (order === undefined) return Promise.resolve(Response.json({ detail: { reason: 'NOT_FOUND', message: '…' } }, { status: 404 }));
    if (part !== undefined) {
      const file = filesOf(order).find((entry) => entry.part === part);
      return Promise.resolve(file === undefined ? new Response('', { status: 404 }) : new Response(new Uint8Array(file.buffer), { status: 200 }));
    }
    return Promise.resolve(
      Response.json({
        result: true,
        data: {
          order_id: order.orderId,
          title: order.orderId,
          quote_id: order.quoteId,
          requested_at: order.requestedAt ?? new Date(NOW - 60_000).toISOString(),
          review_status: 'REVIEWING',
          confirmed_at: null,
          customer_note: '',
          envelope: envelopeOf(order),
          confirmed_envelope: null,
          state: order.state ?? null,
          files: filesOf(order).map((file) => ({ part: file.part, name: file.name, bytes: file.buffer.length, sha256: file.sha256 ?? null })),
        },
      }),
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, calls, envelopeOf };
};

const createdQuote = (): Record<string, unknown> => (tx.spSmtQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
const receiveLogs = (): Record<string, unknown>[] => db.spSmtReceiveLog.create.mock.calls.map((call) => (call[0] as { data: Record<string, unknown> }).data);

/** 저장할 때 의뢰를 잠그고 보니 이런 상태다 — 처음 보는 주문이면 null. */
const lockedAs = (order: Record<string, unknown> | null): void => {
  change.mockImplementation(async (_key: unknown, work: (client: typeof tx, now: unknown) => Promise<unknown>) => ({
    paying: false,
    value: (await db.$transaction((client: typeof tx) => work(client, order))) as unknown,
  }));
};

beforeEach(() => {
  vi.clearAllMocks();
  resetSmartsmtReplayPoll();
  vi.stubEnv('SMARTSMT_SHARED_SECRET', SECRET);
  vi.stubEnv('JWT_SECRET', 'replay-test-jwt-secret-0123456789abcdefghijklmno');
  vi.stubEnv('SMARTSMT_REPLAY_SOURCE_URL', `${SOURCE}/`);
  vi.stubEnv('SMARTSMT_REPLAY_OWNERS', OWNER);
  db.spSmtQuote.findUnique.mockResolvedValue(null);
  db.spSmtQuote.findMany.mockResolvedValue([]);
  db.spSmtOrder.findUnique.mockResolvedValue(null);
  db.spSmtReceiveLog.findMany.mockResolvedValue([]);
  db.spSmtReceiveLog.create.mockResolvedValue({});
  ordered.mockResolvedValue(false);
  lockedAs(null);
  release.mockResolvedValue(true);
  db.$transaction.mockImplementation((run: (client: typeof tx) => Promise<unknown>) => run(tx));
  tx.spSmtOrder.upsert.mockResolvedValue({ id: 7n });
  tx.spSmtQuote.create.mockResolvedValue({ id: 70n });
  upload.mockImplementation((files: { filename: string; buffer: Buffer }[]) =>
    Promise.resolve(files.map((file) => ({ uploadFileName: `stored-${file.filename}`, originFileName: file.filename, pathToken: `token-${file.filename}`, size: file.buffer.length }))),
  );
});

describe('설정', () => {
  it('되받을 주소는 https 만 받는다 — 끝의 / 는 뗀다', () => {
    expect(smartsmtReplaySource({ SMARTSMT_REPLAY_SOURCE_URL: 'https://new.example.com/' })).toBe('https://new.example.com');
    expect(smartsmtReplaySource({ SMARTSMT_REPLAY_SOURCE_URL: 'http://new.example.com' })).toBeNull();
    expect(smartsmtReplaySource({ SMARTSMT_REPLAY_SOURCE_URL: 'https://new.example.com/api' })).toBeNull();
    expect(smartsmtReplaySource({})).toBeNull();
  });

  it('회원은 쉼표로 여럿 — 빈 값 · 겹친 값은 버린다', () => {
    expect(smartsmtReplayOwners({ SMARTSMT_REPLAY_OWNERS: ' kim, lee ,,kim ' })).toEqual(['kim', 'lee']);
    expect(smartsmtReplayOwners({})).toEqual([]);
  });

  it('폴러는 켠다고 적고(=1) 주소 · 비밀 · 회원이 모두 있을 때만 돈다', () => {
    const env = { SMARTSMT_REPLAY_POLL: '1', SMARTSMT_REPLAY_SOURCE_URL: SOURCE, SMARTSMT_REPLAY_OWNERS: OWNER, SMARTSMT_SHARED_SECRET: SECRET };
    expect(smartsmtReplayPoll(env)).toEqual({ intervalMs: 20_000, lookbackMs: 24 * 3_600_000 });
    expect(smartsmtReplayPoll({ ...env, SMARTSMT_REPLAY_POLL_SECONDS: '60', SMARTSMT_REPLAY_LOOKBACK_HOURS: '2' })).toEqual({ intervalMs: 60_000, lookbackMs: 2 * 3_600_000 });
    // 너무 잦은 주기는 기본값으로.
    expect(smartsmtReplayPoll({ ...env, SMARTSMT_REPLAY_POLL_SECONDS: '1' })?.intervalMs).toBe(20_000);
    expect(smartsmtReplayPoll({ ...env, SMARTSMT_REPLAY_POLL: '' })).toBeNull();
    expect(smartsmtReplayPoll({ ...env, SMARTSMT_REPLAY_OWNERS: '' })).toBeNull();
    expect(smartsmtReplayPoll({ ...env, SMARTSMT_REPLAY_SOURCE_URL: '' })).toBeNull();
    expect(smartsmtReplayPoll({ ...env, SMARTSMT_SHARED_SECRET: '' })).toBeNull();
  });
});

describe('한 건 되받기', () => {
  it('SmartSMT 의 토큰(iss=smartsmt, aud=samplepcb)으로 읽기 주소를 부른다', async () => {
    const { fetchImpl, calls } = remote([]);
    expect(await replaySmartsmtOrder('A B/1', OWNER, log, fetchImpl)).toMatchObject({ ok: false, error: 'NOT_FOUND', transient: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${SOURCE}/api/smartsmt/orders/A%20B%2F1?owner=kim`);
    expect(calls[0]?.init.redirect).toBe('manual');
    const header = (calls[0]?.init.headers as Record<string, string>).authorization ?? '';
    expect(verifySmartsmtToken(header.slice(7), SECRET, { iss: 'smartsmt', aud: 'samplepcb' }).ok).toBe(true);
    // 견적을 보내려고 읽는 것이 아니라는 표시 — 없으면 그 환경이 SmartSMT 가 확정을 읽어 갔다고 센다(§33.1).
    expect(calls[0]?.init.headers).toMatchObject({ 'x-samplepcb-replay': '1' });
    expect(db.spSmtReceiveLog.create).not.toHaveBeenCalled();
  });

  it('설정이 없으면 부르지 않는다', async () => {
    vi.stubEnv('SMARTSMT_REPLAY_SOURCE_URL', '');
    const { fetchImpl, calls } = remote([]);
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toMatchObject({ ok: false, error: 'NOT_CONFIGURED' });
    expect(calls).toHaveLength(0);
  });

  it('새 견적 — 파일을 받아 대조하고 전송과 같은 길로 저장한다 (출처 replay, 작업 상태 · 파일 · 파트 잇기 · 수신 기록)', async () => {
    const { fetchImpl, calls } = remote([{ orderId: ORDER, quoteId: 'Q-NEW', state: { step: 3 } }]);
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toEqual({
      ok: true,
      outcome: 'saved',
      quoteId: 'Q-NEW',
      sourceQuoteId: 'Q-NEW',
      orderId: ORDER,
      files: ['gerber_archive', 'bom', 'cpl'],
    });
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      `/api/smartsmt/orders/${ORDER}`,
      `/api/smartsmt/orders/${ORDER}/files/gerber_archive`,
      `/api/smartsmt/orders/${ORDER}/files/bom`,
      `/api/smartsmt/orders/${ORDER}/files/cpl`,
    ]);
    const quote = createdQuote();
    expect(quote).toMatchObject({ source: 'replay', quoteId: 'Q-NEW', orderId: ORDER, state: '{"step":3}' });
    expect((quote.files as { check: string }[]).map((file) => file.check)).toEqual(['match', 'match', 'match']);
    expect(tx.spFile.create).toHaveBeenCalledTimes(3);
    expect(syncPartsByOrderId).toHaveBeenCalledWith(ORDER, log);
    expect(receiveLogs()).toEqual([expect.objectContaining({ result: 'accepted', httpStatus: 200, quoteId: 'Q-NEW', orderId: ORDER, remoteAddr: `${SMARTSMT_REPLAY_ADDR_PREFIX}source.test` })]);
  });

  it('이 환경에서 확정한 의뢰여도 새 견적으로 바꾼다 — 되받기는 확정을 묻지 않는다(§33.1)', async () => {
    const confirmed = { status: 'confirmed', confirmedAt: new Date(NOW), updatedAt: new Date(NOW) };
    tx.spSmtOrder.findUnique.mockResolvedValue({ latestQuote: { review: confirmed } });
    db.spSmtOrder.findUnique.mockResolvedValue({ latestQuote: { quoteId: 'Q-KEPT', envelope: '{}', review: confirmed } });
    lockedAs({ id: 7n, state: 'none' });
    const { fetchImpl } = remote([{ orderId: ORDER, quoteId: 'Q-NEW' }]);
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toMatchObject({ ok: true, outcome: 'saved' });
  });

  it('같은 견적번호가 이미 있으면 파일을 받지 않는다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n });
    const { fetchImpl, calls } = remote([{ orderId: ORDER, quoteId: 'Q-HAVE' }]);
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toMatchObject({ ok: true, outcome: 'duplicate', quoteId: 'Q-HAVE', files: [] });
    expect(calls).toHaveLength(1);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('가져온 견적(내용이 같고 번호만 다름) — 새 견적을 만들지 않고 없는 파일 · 작업 상태만 채운다', async () => {
    const stored = JSON.stringify(buildSampleEnvelope({ orderId: ORDER, quoteId: 'Q-PULLED', madeAt: '2026-12-05T08:20:52+09:00' }));
    db.spSmtOrder.findUnique.mockResolvedValue({ latestQuote: { quoteId: 'Q-PULLED', envelope: stored } });
    db.spSmtQuote.findUnique.mockImplementation((args: { where: { quoteId: string } }) =>
      Promise.resolve(
        args.where.quoteId === 'Q-PULLED'
          ? { id: 55n, orderRefId: 5n, state: null, files: [{ part: 'gerber_archive', name: 'g.zip', bytes: 1, sha256: 'a', check: 'missing' }, { part: 'bom', name: 'b.csv', bytes: 1, sha256: 'b', check: 'match' }] }
          : null,
      ),
    );
    attach.mockResolvedValue({ ok: true, attached: [{ part: 'gerber_archive', name: 'g.zip' }], already: ['bom'], missing: [], unmatched: [] });
    const { fetchImpl, calls } = remote([{ orderId: ORDER, quoteId: 'Q-PUSHED', state: { step: 1 } }]);

    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toEqual({
      ok: true,
      outcome: 'completed',
      quoteId: 'Q-PULLED',
      sourceQuoteId: 'Q-PUSHED',
      orderId: ORDER,
      files: ['gerber_archive'],
    });
    // 없는 파트만 받는다.
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([`/api/smartsmt/orders/${ORDER}`, `/api/smartsmt/orders/${ORDER}/files/gerber_archive`]);
    expect(attach).toHaveBeenCalledWith(55n, [expect.objectContaining({ filename: 'sample-board.zip' })], 'replay', log);
    expect(db.spSmtQuote.update).toHaveBeenCalledWith({ where: { id: 55n }, data: { state: '{"step":1}' } });
    expect(syncParts).toHaveBeenCalledWith(5n, log);
    expect(db.$transaction).not.toHaveBeenCalled();
    // 되받은 환경의 견적번호로 기록한다 — 폴러가 이 번호를 다시 건드리지 않는다.
    expect(receiveLogs()).toEqual([expect.objectContaining({ result: 'duplicate', quoteId: 'Q-PUSHED' })]);
  });

  it('받은 파일이 견적서의 해시와 다르면 저장하지 않는다', async () => {
    const files = sampleFiles().map((file) => ({ part: file.part, name: file.filename, buffer: file.part === 'bom' ? Buffer.from('바뀐 내용') : file.buffer }));
    const { fetchImpl } = remote([{ orderId: ORDER, quoteId: 'Q-BAD', files }]);
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toMatchObject({ ok: false, error: 'FILE_MISMATCH', transient: false });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(receiveLogs()).toEqual([expect.objectContaining({ result: 'rejected', reason: 'FILE_MISMATCH', quoteId: 'Q-BAD' })]);
  });

  it('이 환경에서 이미 주문된 의뢰는 받지 않는다', async () => {
    ordered.mockResolvedValue(true);
    const { fetchImpl } = remote([{ orderId: ORDER, quoteId: 'Q-LOCK' }]);
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toMatchObject({ ok: false, error: 'ORDER_LOCKED', transient: false });
    expect(receiveLogs()).toEqual([expect.objectContaining({ result: 'rejected', reason: 'ORDER_LOCKED', httpStatus: 409 })]);
  });

  it('접속 실패 · 인증 거절을 가른다 — 접속 실패만 다시 해 볼 실패다', async () => {
    const down = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, down)).toMatchObject({ ok: false, error: 'UNREACHABLE', transient: true });
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, remote([], { status: 401 }).fetchImpl)).toMatchObject({ ok: false, error: 'AUTH_REJECTED', transient: false });
    expect(db.spSmtReceiveLog.create).not.toHaveBeenCalled();
  });

  it('다른 주문의 견적서를 주면 받지 않는다', async () => {
    const { fetchImpl } = remote([{ orderId: ORDER, quoteId: 'Q-X', envelope: buildSampleEnvelope({ orderId: 'other-order', quoteId: 'Q-X' }) }]);
    expect(await replaySmartsmtOrder(ORDER, OWNER, log, fetchImpl)).toMatchObject({ ok: false, error: 'BAD_RESPONSE' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe('[가져오기] 뒤 — 없는 동봉 파일을 되받을 환경에서 채운다', () => {
  const PULLED = 'Q-PULLED';
  /** 가져온 견적 — 파일은 목록만 있고 전부 없다(bom 은 이미 붙어 있다). */
  const pulled = (over: Record<string, unknown> = {}): void => {
    db.spSmtQuote.findUnique.mockResolvedValue({
      id: 55n,
      orderId: ORDER,
      orderRefId: 5n,
      state: null,
      envelope: JSON.stringify(buildSampleEnvelope({ orderId: ORDER, quoteId: PULLED, madeAt: '2026-12-05T12:30:35+09:00' })),
      files: [
        { part: 'gerber_archive', name: 'g.zip', bytes: 1, sha256: 'aa', check: 'missing' },
        { part: 'bom', name: 'b.csv', bytes: 1, sha256: 'bb', check: 'match' },
        { part: 'cpl', name: 'c.csv', bytes: 1, sha256: 'cc', check: 'missing' },
      ],
      order: { ownerMbId: OWNER },
      ...over,
    });
  };

  it('없는 파트만 받아 붙이고 파트를 잇는다 — 내용이 같으면 작업 상태도 채운다', async () => {
    pulled();
    attach.mockResolvedValue({ ok: true, attached: [{ part: 'gerber_archive', name: 'g.zip' }, { part: 'cpl', name: 'c.csv' }], already: ['bom'], missing: [], unmatched: [] });
    const { fetchImpl, calls } = remote([{ orderId: ORDER, quoteId: 'Q-PUSHED', state: { step: 1 } }]);

    expect(await fillSmartsmtPulledQuote(PULLED, log, fetchImpl)).toEqual({ ok: true, host: 'source.test', files: ['gerber_archive', 'cpl'], missing: [] });
    // 의뢰한 회원의 읽기 주소를 부르고, 이미 있는 bom 은 받지 않는다.
    expect(calls.map((call) => `${new URL(call.url).pathname}${new URL(call.url).search}`)).toEqual([
      `/api/smartsmt/orders/${ORDER}?owner=${OWNER}`,
      `/api/smartsmt/orders/${ORDER}/files/gerber_archive?owner=${OWNER}`,
      `/api/smartsmt/orders/${ORDER}/files/cpl?owner=${OWNER}`,
    ]);
    expect(attach).toHaveBeenCalledWith(55n, [expect.objectContaining({ part: 'gerber_archive' }), expect.objectContaining({ part: 'cpl' })], 'replay', log);
    expect(db.spSmtQuote.update).toHaveBeenCalledWith({ where: { id: 55n }, data: { state: '{"step":1}' } });
    expect(syncParts).toHaveBeenCalledWith(5n, log);
    // 그 환경의 견적번호로 기록한다 — 폴러가 같은 의뢰를 새 견적으로 또 받지 않는다.
    expect(receiveLogs()).toEqual([
      expect.objectContaining({ result: 'duplicate', quoteId: 'Q-PUSHED', orderId: ORDER, remoteAddr: `${SMARTSMT_REPLAY_ADDR_PREFIX}source.test` }),
    ]);
  });

  it('견적 내용이 다르면 파일만 붙이고 작업 상태는 두지 않는다', async () => {
    pulled();
    attach.mockResolvedValue({ ok: true, attached: [{ part: 'gerber_archive', name: 'g.zip' }], already: ['bom'], missing: ['cpl'], unmatched: [] });
    const changed = buildSampleEnvelope({ orderId: ORDER, quoteId: 'Q-PUSHED' });
    (changed.quote as Record<string, unknown>).total = 1;
    const { fetchImpl } = remote([{ orderId: ORDER, quoteId: 'Q-PUSHED', envelope: changed, state: { step: 1 } }]);

    expect(await fillSmartsmtPulledQuote(PULLED, log, fetchImpl)).toEqual({ ok: true, host: 'source.test', files: ['gerber_archive'], missing: ['cpl'] });
    expect(db.spSmtQuote.update).not.toHaveBeenCalled();
  });

  it('그 환경이 알려 준 해시가 견적서와 다르면 받지도 않는다', async () => {
    pulled();
    const files = [
      { part: 'gerber_archive', name: 'other.zip', buffer: Buffer.from('다른 파일'), sha256: 'zz' },
      { part: 'cpl', name: 'c.csv', buffer: Buffer.from('c'), sha256: 'cc' },
    ];
    attach.mockResolvedValue({ ok: true, attached: [{ part: 'cpl', name: 'c.csv' }], already: ['bom'], missing: ['gerber_archive'], unmatched: [] });
    const { fetchImpl, calls } = remote([{ orderId: ORDER, quoteId: 'Q-PUSHED', files }]);

    expect(await fillSmartsmtPulledQuote(PULLED, log, fetchImpl)).toEqual({ ok: true, host: 'source.test', files: ['cpl'], missing: ['gerber_archive'] });
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([`/api/smartsmt/orders/${ORDER}`, `/api/smartsmt/orders/${ORDER}/files/cpl`]);
  });

  it('되받을 주소가 없는 환경 · 없는 파일이 없는 견적은 아무것도 부르지 않는다', async () => {
    const { fetchImpl, calls } = remote([{ orderId: ORDER, quoteId: 'Q-PUSHED' }]);
    pulled({ files: [{ part: 'bom', name: 'b.csv', bytes: 1, sha256: 'bb', check: 'match' }] });
    expect(await fillSmartsmtPulledQuote(PULLED, log, fetchImpl)).toBeNull();
    pulled();
    vi.stubEnv('SMARTSMT_REPLAY_SOURCE_URL', '');
    expect(await fillSmartsmtPulledQuote(PULLED, log, fetchImpl)).toBeNull();
    expect(calls).toEqual([]);
    expect(attach).not.toHaveBeenCalled();
  });

  it('받지 못하면 사유를 돌려주고 기록하지 않는다 — 그 환경에 없는 의뢰 · 접속 실패 · 회원 모름', async () => {
    pulled();
    expect(await fillSmartsmtPulledQuote(PULLED, log, remote([]).fetchImpl)).toMatchObject({ ok: false, error: 'NOT_FOUND', host: 'source.test' });
    const down = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
    expect(await fillSmartsmtPulledQuote(PULLED, log, down)).toMatchObject({ ok: false, error: 'UNREACHABLE', transient: true });
    pulled({ order: { ownerMbId: null } });
    expect(await fillSmartsmtPulledQuote(PULLED, log, down)).toMatchObject({ ok: false, error: 'NOT_FOUND' });
    expect(attach).not.toHaveBeenCalled();
    expect(receiveLogs()).toEqual([]);
  });
});

describe('폴러', () => {
  const HOUR = 3_600_000;

  it('최근 의뢰 가운데 아직 다루지 않은 견적만 되받는다 — 먼저 요청된 것부터', async () => {
    const { fetchImpl, calls } = remote([
      { orderId: 'new-2', quoteId: 'Q-NEW-2', requestedAt: new Date(NOW - 5 * 60_000).toISOString() },
      { orderId: 'new-1', quoteId: 'Q-NEW-1', requestedAt: new Date(NOW - 10 * 60_000).toISOString() },
      { orderId: 'have', quoteId: 'Q-HAVE', requestedAt: new Date(NOW - 20 * 60_000).toISOString() },
      { orderId: 'handled', quoteId: 'Q-HANDLED', requestedAt: new Date(NOW - 30 * 60_000).toISOString() },
      { orderId: 'old', quoteId: 'Q-OLD', requestedAt: new Date(NOW - 30 * HOUR).toISOString() },
    ]);
    db.spSmtQuote.findMany.mockResolvedValue([{ quoteId: 'Q-HAVE' }]);
    db.spSmtReceiveLog.findMany.mockResolvedValue([{ quoteId: 'Q-HANDLED' }]);

    const results = await pollSmartsmtReplay(log, { lookbackMs: 24 * HOUR }, fetchImpl, NOW);
    expect(results.map((result) => (result.ok ? `${result.orderId}:${result.outcome}` : result.error))).toEqual(['new-1:saved', 'new-2:saved']);
    // 살펴본 견적번호 — 기간 밖(Q-OLD)은 묻지도 않는다.
    expect(db.spSmtQuote.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { quoteId: { in: ['Q-NEW-2', 'Q-NEW-1', 'Q-HAVE', 'Q-HANDLED'] } } }));
    expect(db.spSmtReceiveLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { quoteId: { in: ['Q-NEW-2', 'Q-NEW-1', 'Q-HAVE', 'Q-HANDLED'] }, remoteAddr: { startsWith: 'replay:' } } }),
    );
    expect(calls.filter((call) => /\/orders\/(have|handled|old)/.test(call.url))).toHaveLength(0);
  });

  it('새 의뢰가 없으면 목록만 읽는다', async () => {
    const { fetchImpl, calls } = remote([{ orderId: 'old', quoteId: 'Q-OLD', requestedAt: new Date(NOW - 30 * HOUR).toISOString() }]);
    expect(await pollSmartsmtReplay(log, { lookbackMs: 24 * HOUR }, fetchImpl, NOW)).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${SOURCE}/api/smartsmt/orders?owner=kim&page_size=20`);
    expect(db.spSmtQuote.findMany).not.toHaveBeenCalled();
  });

  it('받지 못한 견적은 세 번까지만 다시 시도한다 — 안 되는 것이 분명한 실패는 한 번만', async () => {
    // 목록 · 한 건은 주지만 원본 파일을 내주지 못하는 환경(파일 404) — 다시 해 볼 실패.
    const listed = remote([{ orderId: ORDER, quoteId: 'Q-FLAKY' }]);
    const broken = ((url: string, init: RequestInit) =>
      url.includes('/files/') ? Promise.resolve(new Response('', { status: 404 })) : listed.fetchImpl(url, init)) as unknown as typeof fetch;
    for (let round = 0; round < 5; round += 1) await pollSmartsmtReplay(log, { lookbackMs: 24 * HOUR }, broken, NOW);
    expect(listed.calls.filter((call) => new URL(call.url).pathname === `/api/smartsmt/orders/${ORDER}`)).toHaveLength(3);

    resetSmartsmtReplayPoll();
    ordered.mockResolvedValue(true);
    const locked = remote([{ orderId: ORDER, quoteId: 'Q-LOCK' }]);
    for (let round = 0; round < 3; round += 1) await pollSmartsmtReplay(log, { lookbackMs: 24 * HOUR }, locked.fetchImpl, NOW);
    expect(locked.calls.filter((call) => new URL(call.url).pathname === `/api/smartsmt/orders/${ORDER}`)).toHaveLength(1);
  });

  it('되받을 환경이 내려가 있으면 조용히 넘어간다 — 같은 사유는 한 번만 적는다', async () => {
    const down = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
    expect(await pollSmartsmtReplay(log, { lookbackMs: 24 * HOUR }, down, NOW)).toEqual([]);
    expect(await pollSmartsmtReplay(log, { lookbackMs: 24 * HOUR }, down, NOW)).toEqual([]);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });
});
