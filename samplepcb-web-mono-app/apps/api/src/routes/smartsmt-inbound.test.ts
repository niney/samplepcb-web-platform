import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSmartsmtReceiveLogLimit } from '../lib/smartsmt';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../lib/smartsmt-sample';
import type { SmartsmtSampleFile } from '../lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../lib/smartsmt-token';
import { smartsmtInboundRoutes } from './smartsmt-inbound';

const { db, tx, upload, remove, lock, release } = vi.hoisted(() => {
  const txMock = {
    spSmtOrder: { upsert: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    spSmtQuote: { create: vi.fn() },
    spFile: { create: vi.fn() },
  };
  return {
    tx: txMock,
    db: {
      spSmtQuote: { findUnique: vi.fn() },
      spSmtReceiveLog: { create: vi.fn() },
      $transaction: vi.fn(),
    },
    upload: vi.fn(),
    remove: vi.fn(),
    lock: vi.fn(),
    release: vi.fn(),
  };
});
vi.mock('../lib/prisma', () => ({ prisma: db }));
vi.mock('../lib/file-server', () => ({ uploadToFileServer: upload, deleteFromFileServer: remove }));
// 그 주문 번호의 의뢰가 영카트에서 주문됐는지(docs §13) — 카트 조회는 흉내로 바꾼다.
vi.mock('../lib/smartsmt-shop-order', () => ({ smtReceiveLock: lock, releaseSmtCart: release }));

const SECRET = 'route-test-secret-0123456789abcdefghijklmnopqrstuv';
const JWT_SECRET = 'route-test-jwt-secret-0123456789abcdefghijklmnop';
const app = Fastify();

beforeAll(async () => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(sensible);
  await app.register(multipart, { limits: { fileSize: 64 * 1024 } });
  await app.register(smartsmtInboundRoutes, { prefix: '/api' });
  await app.ready();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('SMARTSMT_SHARED_SECRET', SECRET);
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  resetSmartsmtReceiveLogLimit();
  db.spSmtQuote.findUnique.mockResolvedValue(null);
  lock.mockResolvedValue({ state: 'none', order: null });
  release.mockResolvedValue(true);
  db.spSmtReceiveLog.create.mockResolvedValue({});
  db.$transaction.mockImplementation((run: (client: typeof tx) => Promise<unknown>) => run(tx));
  tx.spSmtOrder.upsert.mockResolvedValue({ id: 7n });
  tx.spSmtQuote.create.mockResolvedValue({ id: 70n });
  upload.mockImplementation((files: { filename: string; buffer: Buffer }[]) =>
    Promise.resolve(files.map((file) => ({
      uploadFileName: `stored-${file.filename}`,
      originFileName: file.filename,
      pathToken: `token-${file.filename}`,
      size: file.buffer.length,
    }))));
  remove.mockResolvedValue(undefined);
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

const validToken = (): string => signSmartsmtToken(SECRET, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });

const send = (options: {
  token?: string | null;
  envelope?: unknown;
  files?: readonly SmartsmtSampleFile[];
  ids?: { quoteId?: string; orderId?: string };
  state?: string;
} = {}) => {
  const files = options.files ?? sampleFiles();
  const envelope = options.envelope === undefined ? buildSampleEnvelope({ files: sampleFiles() }) : options.envelope;
  const { boundary, body } = buildSampleMultipart(
    envelope,
    files,
    options.ids ?? { quoteId: 'Q-123456-123456-123abc', orderId: '123456789abc' },
    options.state === undefined ? {} : { state: options.state },
  );
  const token = options.token === undefined ? validToken() : options.token;
  return app.inject({
    method: 'POST',
    url: '/api/smartsmt/quotes',
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    payload: body,
  });
};

const lastLog = (): Record<string, unknown> =>
  (db.spSmtReceiveLog.create.mock.calls.at(-1)?.[0] as { data: Record<string, unknown> }).data;
const reasonOf = (res: { json: () => unknown }): unknown => (res.json() as { detail?: { reason?: unknown } }).detail?.reason;
const noBodyWork = (): void => {
  expect(db.spSmtQuote.findUnique).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  expect(db.$transaction).not.toHaveBeenCalled();
};

describe('SmartSMT 견적서 수신 — 인증은 본문보다 먼저', () => {
  it('공유 비밀이 설정되지 않았으면 닫혀 있다 (503)', async () => {
    vi.stubEnv('SMARTSMT_SHARED_SECRET', '');
    const res = await send();
    expect(res.statusCode).toBe(503);
    expect(reasonOf(res)).toBe('NOT_CONFIGURED');
    noBodyWork();
  });

  it('비밀이 JWT_SECRET 과 같은 값이어도 닫는다', async () => {
    vi.stubEnv('SMARTSMT_SHARED_SECRET', JWT_SECRET);
    const res = await send({ token: signSmartsmtToken(JWT_SECRET, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF }) });
    expect(res.statusCode).toBe(503);
    noBodyWork();
  });

  it.each([
    ['토큰 없음', null, 'NO_TOKEN'],
    ['다른 비밀로 서명', signSmartsmtToken('wrong-secret-0123456789abcdefghijklmnopqrstuvwx', { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF }), 'BAD_TOKEN'],
    ['우리 JWT_SECRET 으로 서명', signSmartsmtToken(JWT_SECRET, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF }), 'BAD_TOKEN'],
    ['우리가 SmartSMT 로 보내는 토큰', signSmartsmtToken(SECRET, { iss: SMARTSMT_SELF, aud: SMARTSMT_PEER }), 'WRONG_AUDIENCE'],
    ['로그인 인계용 토큰', signSmartsmtToken(SECRET, { iss: SMARTSMT_SELF, aud: 'smartsmt-login' }), 'WRONG_AUDIENCE'],
    ['만료된 토큰', signSmartsmtToken(SECRET, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF }, Math.floor(Date.now() / 1000) - 600), 'EXPIRED'],
  ])('%s → 401, 본문을 읽지 않는다', async (_label, token, reason) => {
    const res = await send({ token });
    expect(res.statusCode).toBe(401);
    expect(reasonOf(res)).toBe(reason);
    noBodyWork();
    expect(lastLog()).toMatchObject({ result: 'rejected', reason, httpStatus: 401 });
  });

  it('인증 실패 기록은 시간당 30건까지만 남긴다', async () => {
    for (let i = 0; i < 35; i += 1) await send({ token: null });
    expect(db.spSmtReceiveLog.create).toHaveBeenCalledTimes(30);
  });
});

describe('SmartSMT 견적서 수신 — 저장', () => {
  it('정상 견적서 → 200, 견적서 전체와 파일 3개를 저장한다', async () => {
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: true, data: { quoteId: 'Q-123456-123456-123abc', orderId: '123456789abc', duplicate: false } });

    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls.map((call: unknown[]) => call[1])).toEqual(['smt', 'smt', 'smt']);

    const order = tx.spSmtOrder.upsert.mock.calls[0]?.[0] as { where: unknown; create: Record<string, unknown> };
    expect(order.where).toEqual({ orderId: '123456789abc' });
    expect(order.create).toMatchObject({ ownerMbId: 'hong123', ownerName: '홍길동', quoteCount: 1 });

    const quote = (tx.spSmtQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(quote).toMatchObject({
      orderRefId: 7n,
      quoteId: 'Q-123456-123456-123abc',
      source: 'push',
      envelopeVersion: '3',
      quoteStatus: 'CALCULATED',
      quantity: 20,
    });
    // 최종 금액은 통합 합계, SMT 작업비는 따로.
    expect(String(quote.finalTotal)).toBe('1186232');
    expect(String(quote.smtTotal)).toBe('1042826');
    // envelope 는 application/json 파트라 객체로 들어온다 — 그래도 견적서 전체가 글자로 남아야 한다.
    const stored = JSON.parse(quote.envelope as string) as { kind: string; header: { rates: Record<string, number>; labor_charge: unknown } };
    expect(stored.kind).toBe('smartsmt.quote');
    expect(stored.header.rates['placement.chip_base']).toBe(58);
    expect(stored.header.labor_charge).toBeDefined();
    expect((quote.files as { check: string }[]).map((file) => file.check)).toEqual(['match', 'match', 'match']);

    expect(tx.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { latestQuoteId: 70n } });
    expect(tx.spFile.create.mock.calls.map((call) => (call[0] as { data: { slot: string; fileType: string; refId: bigint; refType: string } }).data))
      .toMatchObject([
        { slot: 'gerber_archive', fileType: 'gerber', refId: 70n, refType: 'sp_smt_quote' },
        { slot: 'bom', fileType: 'bom' },
        { slot: 'cpl', fileType: 'cpl' },
      ]);
    expect(lastLog()).toMatchObject({ result: 'accepted', httpStatus: 200, quoteId: 'Q-123456-123456-123abc', orderId: '123456789abc' });
  });

  it('이름을 모르는 파일 파트도 받는다 — 이름 규칙에 맞으면 저장하고, 맞지 않으면 읽지 않고 기록만 남긴다', async () => {
    const extra = (part: string, filename: string): SmartsmtSampleFile => ({
      part,
      filename,
      mimetype: 'application/octet-stream',
      buffer: Buffer.from(`내용-${part}`),
    });
    const files = [...sampleFiles(), extra('stackup', 'stackup.pdf'), extra('report', 'report.xlsx'), extra('Bad-Name', 'x.bin')];
    const res = await send({ files });
    expect(res.statusCode).toBe(200);

    // 규칙에 맞는 다섯 개만 올린다(대문자 · 하이픈이 든 이름은 읽지 않는다).
    expect(upload).toHaveBeenCalledTimes(5);
    expect(tx.spFile.create.mock.calls.map((call) => (call[0] as { data: { slot: string; fileType: string } }).data))
      .toMatchObject([
        { slot: 'gerber_archive', fileType: 'gerber' },
        { slot: 'bom', fileType: 'bom' },
        { slot: 'cpl', fileType: 'cpl' },
        { slot: 'stackup', fileType: 'stackup' },
        { slot: 'report', fileType: 'report' },
      ]);
    // 견적서의 파일 목록에 없던 파일은 '목록에 없음'으로 적는다.
    const quote = (tx.spSmtQuote.create.mock.calls[0]?.[0] as { data: { files: { part: string; check: string }[] } }).data;
    expect(quote.files.map((file) => [file.part, file.check])).toEqual([
      ['gerber_archive', 'match'],
      ['bom', 'match'],
      ['cpl', 'match'],
      ['stackup', 'unlisted'],
      ['report', 'unlisted'],
    ]);
    expect(lastLog()).toMatchObject({ result: 'accepted', message: '읽지 않은 파트: Bad-Name' });
  });

  it('파일은 12개까지 받는다 — 넘는 파일은 읽지 않는다', async () => {
    const many: SmartsmtSampleFile[] = Array.from({ length: 14 }, (_, index) => ({
      part: `extra_${String(index)}`,
      filename: `extra-${String(index)}.bin`,
      mimetype: 'application/octet-stream',
      buffer: Buffer.from(String(index)),
    }));
    const res = await send({ files: many, envelope: buildSampleEnvelope({ files: [] }) });
    expect(res.statusCode).toBe(200);
    expect(upload).toHaveBeenCalledTimes(12);
    expect(lastLog()).toMatchObject({ result: 'accepted', message: '읽지 않은 파트: extra_12, extra_13' });
  });

  it('모르는 코드·모르는 칸·모르는 판이어도 받는다 (재시도가 없다)', async () => {
    const envelope = buildSampleEnvelope() as Record<string, unknown> & { quote: Record<string, unknown> };
    envelope.envelope_version = '9';
    envelope.brand_new_section = { anything: true };
    envelope.quote.quote_status = 'SOMETHING_NEW';
    const res = await send({ envelope });
    expect(res.statusCode).toBe(200);
    const quote = (tx.spSmtQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;
    expect(quote).toMatchObject({ envelopeVersion: '9', quoteStatus: 'SOMETHING_NEW' });
    expect(JSON.parse(quote.envelope as string)).toHaveProperty('brand_new_section.anything', true);
  });

  it('파일 없이 와도 받는다 — 목록의 파일은 missing 으로 적는다', async () => {
    const res = await send({ files: [] });
    expect(res.statusCode).toBe(200);
    expect(upload).not.toHaveBeenCalled();
    const quote = (tx.spSmtQuote.create.mock.calls[0]?.[0] as { data: { files: { check: string }[] } }).data;
    expect(quote.files.map((file) => file.check)).toEqual(['missing', 'missing', 'missing']);
  });

  it('이미 받은 quote_id → 200 duplicate, 파일을 다시 올리지 않는다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n });
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { duplicate: true } });
    expect(upload).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(lastLog()).toMatchObject({ result: 'duplicate', httpStatus: 200 });
  });

  const uniqueViolation = (): Error =>
    new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' });

  it('같은 quote_id 가 동시에 와서 유니크 제약에 걸리면 duplicate 로 답하고 올린 파일을 되돌린다', async () => {
    // 사전 확인 때는 없었고, 충돌 뒤 다시 보니 다른 요청이 이미 저장해 둔 경우.
    db.spSmtQuote.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 70n });
    db.$transaction.mockRejectedValueOnce(uniqueViolation());
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { duplicate: true } });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it('새 주문의 서로 다른 견적 두 건이 동시에 와서 주문 행에서 부딪치면 한 번 더 써서 저장한다', async () => {
    // 충돌은 났지만 이 quote_id 는 아직 없다 → 중복이 아니다. 중복으로 답하면 견적을 잃는다.
    db.$transaction.mockRejectedValueOnce(uniqueViolation());
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { duplicate: false } });
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.spSmtQuote.create).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    expect(lastLog()).toMatchObject({ result: 'accepted' });
  });

  it('두 번째에도 부딪치면 올린 파일을 되돌리고 오류로 끝낸다 (2xx 로 답하지 않는다)', async () => {
    db.$transaction.mockRejectedValue(uniqueViolation());
    const res = await send();
    expect(res.statusCode).toBe(500);
    expect(db.$transaction).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledTimes(3);
    expect(lastLog()).toMatchObject({ result: 'failed', httpStatus: 500 });
  });
});

describe('SmartSMT 견적서 수신 — 거절', () => {
  it('envelope 파트가 없으면 400 INVALID_ENVELOPE', async () => {
    const boundary = 'x-boundary';
    const res = await app.inject({
      method: 'POST',
      url: '/api/smartsmt/quotes',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, authorization: `Bearer ${validToken()}` },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="quote_id"\r\n\r\nQ-1\r\n--${boundary}--\r\n`,
    });
    expect(res.statusCode).toBe(400);
    expect(reasonOf(res)).toBe('INVALID_ENVELOPE');
    expect(lastLog()).toMatchObject({ result: 'rejected', quoteId: 'Q-1' });
  });

  it('꼭 있어야 하는 칸이 없으면 어느 칸인지 알려 준다', async () => {
    const envelope = buildSampleEnvelope() as { header: Record<string, unknown> };
    delete envelope.header.order_id;
    const res = await send({ envelope });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ detail: { reason: 'INVALID_ENVELOPE', message: expect.stringContaining('header.order_id') as unknown } });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('다른 종류의 문서(kind)는 받지 않는다', async () => {
    const res = await send({ envelope: { ...buildSampleEnvelope(), kind: 'something.else' } });
    expect(res.statusCode).toBe(400);
    expect(reasonOf(res)).toBe('INVALID_ENVELOPE');
  });

  it('multipart 의 번호가 견적서와 다르면 400 ID_MISMATCH', async () => {
    const res = await send({ ids: { quoteId: 'Q-OTHER', orderId: '123456789abc' } });
    expect(res.statusCode).toBe(400);
    expect(reasonOf(res)).toBe('ID_MISMATCH');
    expect(upload).not.toHaveBeenCalled();
  });

  it('번호 파트가 없으면 견적서의 번호로 받는다', async () => {
    const res = await send({ ids: {} });
    expect(res.statusCode).toBe(200);
  });

  it('파일 내용이 견적서의 해시와 다르면 400 FILE_MISMATCH, 아무것도 저장하지 않는다', async () => {
    const files = sampleFiles().map((file) => (file.part === 'bom' ? { ...file, buffer: Buffer.from('tampered') } : file));
    const res = await send({ files });
    expect(res.statusCode).toBe(400);
    expect(reasonOf(res)).toBe('FILE_MISMATCH');
    expect(upload).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('파일서버가 중간에 실패하면 502, 앞서 올린 파일을 되돌리고 견적을 남기지 않는다', async () => {
    upload.mockImplementationOnce((files: { filename: string; buffer: Buffer }[]) =>
      Promise.resolve(files.map((file) => ({ uploadFileName: 'a', originFileName: file.filename, pathToken: 'token-first', size: file.buffer.length }))));
    upload.mockRejectedValueOnce(new Error('file server HTTP 500'));
    const res = await send();
    expect(res.statusCode).toBe(502);
    expect(reasonOf(res)).toBe('FILE_STORE_FAILED');
    expect(remove).toHaveBeenCalledExactlyOnceWith('token-first');
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(lastLog()).toMatchObject({ result: 'failed', reason: 'FILE_STORE_FAILED', httpStatus: 502 });
  });

  it('이미 주문된 의뢰의 새 견적은 받지 않는다 (409 ORDER_LOCKED) — 파일을 올리지 않고 기록만 남긴다', async () => {
    lock.mockResolvedValue({ state: 'ordered', order: { id: 7n, ctId: 501, orderedQuoteId: 70n } });
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(reasonOf(res)).toBe('ORDER_LOCKED');
    expect(lock).toHaveBeenCalledWith('123456789abc');
    expect(upload).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    expect(lastLog()).toMatchObject({ result: 'rejected', reason: 'ORDER_LOCKED', httpStatus: 409, orderId: '123456789abc' });
  });

  it('주문된 의뢰라도 이미 받은 quote_id 는 duplicate 로 답한다 (같은 견적을 다시 보낸 것)', async () => {
    lock.mockResolvedValue({ state: 'ordered', order: { id: 7n, ctId: 501, orderedQuoteId: 70n } });
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n });
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { duplicate: true } });
  });

  it('장바구니에만 담긴 의뢰의 새 견적은 받고, 담아 둔 카트 줄을 뺀다 (옛 금액으로 주문되지 않게)', async () => {
    const order = { id: 7n, ctId: 501, orderedQuoteId: 70n };
    lock.mockResolvedValue({ state: 'cart', order });
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { duplicate: false } });
    expect(tx.spSmtQuote.create).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledExactlyOnceWith(order);
  });

  it('카트 줄을 빼지 못해도 받은 견적은 받은 것이다 (200)', async () => {
    lock.mockResolvedValue({ state: 'cart', order: { id: 7n, ctId: 501, orderedQuoteId: 70n } });
    release.mockRejectedValue(new Error('g5 down'));
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(lastLog()).toMatchObject({ result: 'accepted' });
  });

  it('주문이 취소된 의뢰 · 장바구니에서 뺀 의뢰는 그대로 받는다 — 카트를 건드리지 않고, 그때 담은 견적의 표시만 지운다(§29.4)', async () => {
    for (const state of ['canceled', 'none']) {
      vi.clearAllMocks();
      db.spSmtQuote.findUnique.mockResolvedValue(null);
      db.spSmtReceiveLog.create.mockResolvedValue({});
      lock.mockResolvedValue({ state, order: { id: 7n, ctId: 501, orderedQuoteId: 70n } });
      expect((await send()).statusCode).toBe(200);
      expect(release).not.toHaveBeenCalled();
      // 그사이 다시 담았으면(카트 줄이 달라졌으면) 지우지 않는다.
      const cleared = tx.spSmtOrder.updateMany.mock.calls.map(([args]) => args as { where: Record<string, unknown>; data: unknown });
      expect(cleared).toHaveLength(1);
      expect(cleared[0]).toMatchObject({ where: { ctId: 501, orderedQuoteId: 70n }, data: { orderedQuoteId: null } });
    }
    // 담은 적이 없는 의뢰 · 처음 보는 주문은 지울 것이 없다.
    for (const order of [{ id: 7n, ctId: null, orderedQuoteId: null }, null]) {
      vi.clearAllMocks();
      db.spSmtQuote.findUnique.mockResolvedValue(null);
      db.spSmtReceiveLog.create.mockResolvedValue({});
      lock.mockResolvedValue({ state: 'none', order });
      expect((await send()).statusCode).toBe(200);
      expect(tx.spSmtOrder.updateMany).not.toHaveBeenCalled();
    }
  });

  it('파일이 한도를 넘으면 413 TOO_LARGE', async () => {
    const files = sampleFiles().map((file) => (file.part === 'gerber_archive' ? { ...file, buffer: Buffer.alloc(80 * 1024, 1) } : file));
    const res = await send({ files, envelope: buildSampleEnvelope({ files }) });
    expect(res.statusCode).toBe(413);
    expect(reasonOf(res)).toBe('TOO_LARGE');
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('multipart 가 아니면 400 INVALID_REQUEST', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/smartsmt/quotes',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${validToken()}` },
      payload: JSON.stringify(buildSampleEnvelope()),
    });
    expect(res.statusCode).toBe(400);
    expect(reasonOf(res)).toBe('INVALID_REQUEST');
  });
});

describe('SmartSMT 견적서 수신 — 작업 상태(state) · 의뢰 이름', () => {
  const savedQuote = (): Record<string, unknown> =>
    (tx.spSmtQuote.create.mock.calls[0]?.[0] as { data: Record<string, unknown> }).data;

  it('작업 상태를 뜻을 보지 않고 보관한다 — 다시 읽으면 보낸 값 그대로다', async () => {
    const state = { step: 'order', parts: { C1: { qty: 2, supply: 'TURNKEY' } }, memo: '한글 메모', list: [1, 2, 3] };
    const res = await send({ state: JSON.stringify(state) });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(savedQuote().state as string)).toEqual(state);
    // 작업 상태는 파일이 아니다 — 파일서버에 올리지 않고 '읽지 않은 파트'로도 적지 않는다.
    expect(upload).toHaveBeenCalledTimes(3);
    expect(lastLog()).toMatchObject({ result: 'accepted', message: null });
  });

  it('작업 상태가 오지 않으면 null 로 둔다', async () => {
    expect((await send()).statusCode).toBe(200);
    expect(savedQuote().state).toBeNull();
  });

  it('작업 상태가 8MB 를 넘으면 받지 않는다 (아무것도 저장하지 않는다)', async () => {
    const res = await send({ state: JSON.stringify({ big: 'x'.repeat(8 * 1024 * 1024) }) });
    expect([400, 413]).toContain(res.statusCode);
    expect(res.json<{ detail: { message: string } }>().detail.message).toContain('8MB');
    expect(upload).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('의뢰 이름과 주문 공정을 함께 저장한다', async () => {
    const envelope = buildSampleEnvelope({ review: true, files: sampleFiles() }) as { header: Record<string, unknown> };
    envelope.header.title = 'MULTI_MAIN_REV0';
    const res = await send({ envelope });
    expect(res.statusCode).toBe(200);
    const order = tx.spSmtOrder.upsert.mock.calls[0]?.[0] as { create: Record<string, unknown>; update: Record<string, unknown> };
    expect(order.create).toMatchObject({ title: 'MULTI_MAIN_REV0' });
    expect(order.update).toMatchObject({ title: 'MULTI_MAIN_REV0' });
    expect(savedQuote().processes).toEqual(['pcb', 'parts', 'stencil', 'smt']);
  });

  it('의뢰 이름이 없는 견적은 앞서 받은 이름을 지우지 않는다', async () => {
    expect((await send()).statusCode).toBe(200);
    const order = tx.spSmtOrder.upsert.mock.calls[0]?.[0] as { update: Record<string, unknown> };
    expect('title' in order.update).toBe(false);
  });
});
