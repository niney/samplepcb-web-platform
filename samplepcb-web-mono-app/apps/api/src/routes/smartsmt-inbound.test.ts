import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSmartsmtReceiveLogLimit } from '../lib/smartsmt';
import { noteSmtConfirmTold, resetSmtConfirmTold } from '../lib/smartsmt-confirm';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../lib/smartsmt-sample';
import type { SmartsmtSampleFile } from '../lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../lib/smartsmt-token';
import { smartsmtInboundRoutes } from './smartsmt-inbound';

const { db, tx, upload, remove, ordered, change, release } = vi.hoisted(() => {
  const txMock = {
    spSmtOrder: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    spSmtQuote: { create: vi.fn() },
    spFile: { create: vi.fn() },
  };
  return {
    tx: txMock,
    db: {
      spSmtOrder: { findUnique: vi.fn() },
      spSmtQuote: { findUnique: vi.fn() },
      spSmtReceiveLog: { create: vi.fn() },
      $transaction: vi.fn(),
    },
    upload: vi.fn(),
    remove: vi.fn(),
    ordered: vi.fn(),
    change: vi.fn(),
    release: vi.fn(),
  };
});
vi.mock('../lib/prisma', () => ({ prisma: db }));
vi.mock('../lib/file-server', () => ({ uploadToFileServer: upload, deleteFromFileServer: remove }));
// 그 주문 번호의 의뢰가 영카트에서 주문됐는지(docs §13) · 의뢰 잠그기(§29.10) — lib/smartsmt-shop-order.test.ts 가 본다. 여기서는 흉내다.
vi.mock('../lib/smartsmt-shop-order', () => ({ isSmtOrderedAlready: ordered, changeSmtCart: change, releaseSmtCart: release }));

const SECRET = 'route-test-secret-0123456789abcdefghijklmnopqrstuv';
const JWT_SECRET = 'route-test-jwt-secret-0123456789abcdefghijklmnop';
const app = Fastify();
/** 저장할 때 의뢰를 잠그고 보니 이런 상태다 — 처음 보는 주문이면 null. */
const lockedAs = (order: Record<string, unknown> | null): void => {
  change.mockImplementation(async (_key: unknown, work: (client: typeof tx, now: unknown) => Promise<unknown>) => ({
    paying: false,
    value: (await db.$transaction((client: typeof tx) => work(client, order))) as unknown,
  }));
};
/** 그 의뢰의 지금 확정 — 파일을 올리기 전(early)과 의뢰를 잠근 뒤(locked). */
const confirmedAs = (early: Date | null, locked: Date | null = early): void => {
  const order = (confirmedAt: Date | null) => ({
    latestQuote: {
      quoteId: 'Q-KEPT',
      currency: 'KRW',
      review: confirmedAt === null ? null : { status: 'confirmed', total: new Prisma.Decimal(849_327), confirmedAt, updatedAt: confirmedAt },
    },
  });
  db.spSmtOrder.findUnique.mockResolvedValue(order(early));
  tx.spSmtOrder.findUnique.mockResolvedValue(order(locked));
};
const CARTED = { id: 7n, orderId: '123456789abc', ctId: 501, orderedQuoteId: 70n, latestQuoteId: 70n, bucket: null };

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
  resetSmtConfirmTold();
  db.spSmtQuote.findUnique.mockResolvedValue(null);
  confirmedAs(null);
  ordered.mockResolvedValue(false);
  lockedAs(null);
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
  /** 보낸 창이 본 확정 — 실은 글자 그대로. */
  confirmed?: string;
} = {}) => {
  const files = options.files ?? sampleFiles();
  const envelope = options.envelope === undefined ? buildSampleEnvelope({ files: sampleFiles() }) : options.envelope;
  const { boundary, body } = buildSampleMultipart(
    envelope,
    files,
    options.ids ?? { quoteId: 'Q-123456-123456-123abc', orderId: '123456789abc' },
    {
      ...(options.state === undefined ? {} : { state: options.state }),
      ...(options.confirmed === undefined ? {} : { confirmed: options.confirmed }),
    },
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

    // 취소한 주문의 표시도 함께 지운다 — 새 견적이 지금 견적이다.
    expect(tx.spSmtOrder.update).toHaveBeenCalledWith({ where: { id: 7n }, data: { latestQuoteId: 70n, orderedQuoteId: null } });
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
    ordered.mockResolvedValue(true);
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(reasonOf(res)).toBe('ORDER_LOCKED');
    expect(ordered).toHaveBeenCalledWith('123456789abc');
    expect(upload).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(lastLog()).toMatchObject({ result: 'rejected', reason: 'ORDER_LOCKED', httpStatus: 409, orderId: '123456789abc' });
  });

  it('파일을 올리는 사이 결제됐으면 받지 않는다 — 결제한 견적이 최신 견적으로 남고, 올린 파일은 되돌린다(§29.10)', async () => {
    lockedAs({ ...CARTED, state: 'ordered' });
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(reasonOf(res)).toBe('ORDER_LOCKED');
    expect(upload).toHaveBeenCalledTimes(3);
    expect(remove).toHaveBeenCalledTimes(3);
    expect(tx.spSmtOrder.upsert).not.toHaveBeenCalled();
    expect(tx.spSmtQuote.create).not.toHaveBeenCalled();
  });

  it('저장하려는데 고객이 결제하는 중이면 10초까지 기다린다 — 그래도 끝나지 않으면 주문된 것으로 본다', async () => {
    change.mockResolvedValue({ paying: true });
    const res = await send();
    expect(res.statusCode).toBe(409);
    expect(reasonOf(res)).toBe('ORDER_LOCKED');
    expect(change).toHaveBeenCalledWith({ orderId: '123456789abc' }, expect.any(Function), { waitSeconds: 10 });
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it('주문된 의뢰라도 이미 받은 quote_id 는 duplicate 로 답한다 (같은 견적을 다시 보낸 것)', async () => {
    ordered.mockResolvedValue(true);
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n });
    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ data: { duplicate: true } });
  });

  describe('담당자가 확정한 의뢰 — 지금 확정을 보고 보낸 견적만 받는다 (§33.1)', () => {
    const CONFIRMED_AT = new Date('2026-12-28T05:49:32.456Z');
    const EARLIER = new Date('2026-12-28T05:48:14.123Z');
    const seen = (confirmedAt: Date, quoteId = 'Q-KEPT'): string => JSON.stringify({ quote_id: quoteId, confirmed_at: confirmedAt.toISOString() });
    const refused = (res: Awaited<ReturnType<typeof send>>, message: string): void => {
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ detail: { reason: 'CONFIRM_CHANGED', message: expect.stringContaining(message) as string } });
      expect(tx.spSmtOrder.upsert).not.toHaveBeenCalled();
      expect(tx.spSmtQuote.create).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(lastLog()).toMatchObject({ result: 'rejected', reason: 'CONFIRM_CHANGED', httpStatus: 409, orderId: '123456789abc', quoteId: 'Q-123456-123456-123abc' });
    };
    beforeEach(() => {
      lockedAs({ ...CARTED, state: 'cart' });
      confirmedAs(CONFIRMED_AT);
    });

    it('보내기 직전에 지금 확정을 읽어 갔으면 받는다 — 고객이 확정 견적을 보고 다시 요청한 것이다', async () => {
      noteSmtConfirmTold('123456789abc', CONFIRMED_AT);
      expect((await send()).statusCode).toBe(200);
      expect(tx.spSmtQuote.create).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
    });

    it('읽어 간 기록이 없으면(SmartSMT 가 읽지 못하고 보냈다) 받지 않는다 — 파일도 올리지 않는다', async () => {
      refused(await send(), '보내기 직전에 의뢰를 다시 읽고');
      expect(upload).not.toHaveBeenCalled();
      // 읽어 간 지 오래됐거나 다른 의뢰를 읽어 간 것도 같다.
      noteSmtConfirmTold('123456789abc', CONFIRMED_AT, Date.now() - 31_000);
      noteSmtConfirmTold('other', CONFIRMED_AT);
      refused(await send(), '보내기 직전에 의뢰를 다시 읽고');
    });

    it('읽어 간 뒤에 확정했거나 다시 확정했으면 받지 않는다', async () => {
      for (const told of [null, EARLIER]) {
        noteSmtConfirmTold('123456789abc', told);
        refused(await send(), '확정 견적이 바뀌었습니다');
        expect(upload).not.toHaveBeenCalled();
      }
    });

    it('견적이 온 뒤에 다른 창이 읽어 간 것으로는 받지 않는다 — 받는 사이 다시 확정했다', async () => {
      noteSmtConfirmTold('123456789abc', EARLIER);
      // 이미 받은 견적인지 보는 자리 — 요청이 온 뒤다.
      db.spSmtQuote.findUnique.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        noteSmtConfirmTold('123456789abc', CONFIRMED_AT);
        return null;
      });
      refused(await send(), '확정 견적이 바뀌었습니다');
    });

    it('본 확정(confirmed)이 함께 왔으면 그것으로 가린다 — 같으면 읽어 간 기록이 없어도 받는다', async () => {
      expect((await send({ confirmed: seen(CONFIRMED_AT) })).statusCode).toBe(200);
      expect(lastLog()).toMatchObject({ result: 'accepted', message: null });
    });

    it('본 확정이 지금 확정과 다르면, 다른 창이 방금 지금 확정을 읽어 갔어도 받지 않는다', async () => {
      for (const confirmed of [seen(EARLIER), seen(CONFIRMED_AT, 'Q-OTHER'), 'null']) {
        noteSmtConfirmTold('123456789abc', CONFIRMED_AT);
        refused(await send({ confirmed }), '확정 견적이 바뀌었습니다');
        expect(upload).not.toHaveBeenCalled();
      }
    });

    it('본 확정을 읽을 수 없으면 오지 않은 것으로 본다 — 읽어 간 기록으로 가리고, 이름을 수신 기록에 남긴다', async () => {
      refused(await send({ confirmed: '{}' }), '보내기 직전에 의뢰를 다시 읽고');
      noteSmtConfirmTold('123456789abc', CONFIRMED_AT);
      expect((await send({ confirmed: '{}' })).statusCode).toBe(200);
      expect(lastLog()).toMatchObject({ result: 'accepted', message: '읽지 않은 파트: confirmed' });
    });

    it('파일을 올리는 사이 확정했으면 받지 않고 올린 파일을 되돌린다 — 저장할 때 의뢰를 잠그고 다시 본다', async () => {
      noteSmtConfirmTold('123456789abc', null);
      confirmedAs(null, CONFIRMED_AT);
      refused(await send(), '확정 견적이 바뀌었습니다');
      expect(upload).toHaveBeenCalledTimes(3);
      expect(remove).toHaveBeenCalledTimes(3);
    });

    it('파일을 올리는 사이 담당자가 확정을 풀었으면 받는다', async () => {
      noteSmtConfirmTold('123456789abc', CONFIRMED_AT);
      confirmedAs(CONFIRMED_AT, null);
      expect((await send()).statusCode).toBe(200);
    });

    it('이미 주문된 의뢰면 그 사유가 먼저다 — 이미 받은 견적은 받은 것으로 답한다', async () => {
      ordered.mockResolvedValue(true);
      expect(reasonOf(await send())).toBe('ORDER_LOCKED');
      db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n });
      expect((await send()).json()).toMatchObject({ data: { duplicate: true } });
    });
  });

  it('이미 있는 의뢰의 새 견적 — 담아 둔 카트 줄을 같은 트랜잭션에서 빼고, 전에 담았던 견적의 표시를 지운다', async () => {
    // 담김 · 주문 취소 · 장바구니에서 뺌 — 카트 줄을 실제로 뺄지는 releaseSmtCart 가 상태로 가른다.
    for (const state of ['cart', 'canceled', 'none']) {
      release.mockClear();
      tx.spSmtOrder.update.mockClear();
      lockedAs({ ...CARTED, state });
      expect((await send()).statusCode).toBe(200);
      expect(release).toHaveBeenCalledExactlyOnceWith(tx, expect.objectContaining({ state, ctId: 501 }));
      expect(tx.spSmtOrder.update).toHaveBeenCalledExactlyOnceWith({ where: { id: 7n }, data: { latestQuoteId: 70n, orderedQuoteId: null } });
    }
  });

  it('카트 줄을 빼지 못하면 견적도 저장하지 않는다 — 옛 금액의 줄이 남은 채 새 견적만 받지 않게', async () => {
    lockedAs({ ...CARTED, state: 'cart' });
    release.mockRejectedValue(new Error('g5 down'));
    const res = await send();
    expect(res.statusCode).toBe(500);
    expect(remove).toHaveBeenCalledTimes(3);
    expect(lastLog()).toMatchObject({ result: 'failed', httpStatus: 500 });
  });

  it('처음 보는 주문은 뺄 카트 줄이 없다', async () => {
    expect((await send()).statusCode).toBe(200);
    expect(release).not.toHaveBeenCalled();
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

  it('본 확정(confirmed)이 함께 와도 파일로 치지 않는다 — 확정 전 의뢰는 무엇을 봤든 받는다', async () => {
    expect((await send({ confirmed: 'null' })).statusCode).toBe(200);
    expect((await send({ confirmed: '{"quote_id":"Q-1","confirmed_at":"2026-12-28T05:49:32.456Z"}' })).statusCode).toBe(200);
    expect(lastLog()).toMatchObject({ result: 'accepted', message: null });
    // 파일로 실어 오면 읽지 않는다 — 고객의 제조 파일에 섞지 않고 이름만 남긴다.
    const files = [...sampleFiles(), { part: 'confirmed', filename: 'blob', mimetype: 'application/json', buffer: Buffer.from('null') }];
    expect((await send({ files })).statusCode).toBe(200);
    expect(tx.spFile.create.mock.calls.map((call) => (call[0] as { data: { slot: string } }).data.slot)).not.toContain('confirmed');
    expect(lastLog()).toMatchObject({ result: 'accepted', message: '읽지 않은 파트: confirmed' });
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
