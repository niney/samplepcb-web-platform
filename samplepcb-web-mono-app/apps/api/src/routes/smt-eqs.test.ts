import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSmtEqType, CustomerSmtEqType } from '@sp/api-contract';
import auth from '../plugins/auth';
import { getCartRowsByOdId, getMembersByIds } from '../lib/g5-db';
import type * as G5Db from '../lib/g5-db';
import { recordMailLog } from '../lib/mail-log';
import { sendPcbMail } from '../lib/pcb-rfq-email';
import type * as PcbRfqEmail from '../lib/pcb-rfq-email';
import {
  answerSmtEq,
  cancelSmtEq,
  closeSmtEq,
  createSmtEq,
  listAdminSmtEqs,
  listCustomerSmtEqs,
  listMySmtEqs,
  loadSmtEqsOfOrder,
} from '../lib/smartsmt-eq';
import { adminSmtEqRoutes } from './admin-smt-eqs';
import { smtEqRoutes } from './smt-eqs';

// SMT 고객 확인 요청의 라우트(docs §13.9) — 관리자(/api/admin/smt/…)와 고객(/api/smt/eqs…). 판정은 lib 시험이 본다:
// 여기서는 권한 · 오류의 HTTP 코드 · 알림 메일을 본다.
const { db } = vi.hoisted(() => ({ db: { spPartner: { findFirst: vi.fn() } } }));
vi.mock('../lib/prisma', () => ({ prisma: db }));
vi.mock('../lib/g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getMembersByIds: vi.fn(), getCartRowsByOdId: vi.fn() }));
vi.mock('../lib/mail-log', () => ({ recordMailLog: vi.fn(), errorReason: vi.fn() }));
vi.mock('../lib/pcb-rfq-email', async (original) => ({ ...(await original<typeof PcbRfqEmail>()), sendPcbMail: vi.fn() }));
vi.mock('../lib/smartsmt-eq', () => ({
  answerSmtEq: vi.fn(),
  cancelSmtEq: vi.fn(),
  closeSmtEq: vi.fn(),
  createSmtEq: vi.fn(),
  listAdminSmtEqs: vi.fn(),
  listCustomerSmtEqs: vi.fn(),
  listMySmtEqs: vi.fn(),
  loadSmtEqsOfOrder: vi.fn(),
}));

const create = vi.mocked(createSmtEq);
const close = vi.mocked(closeSmtEq);
const cancel = vi.mocked(cancelSmtEq);
const ofOrder = vi.mocked(loadSmtEqsOfOrder);
const adminList = vi.mocked(listAdminSmtEqs);
const customerList = vi.mocked(listCustomerSmtEqs);
const mine = vi.mocked(listMySmtEqs);
const answer = vi.mocked(answerSmtEq);
const members = vi.mocked(getMembersByIds);
const cartRows = vi.mocked(getCartRowsByOdId);
const mail = vi.mocked(sendPcbMail);
const mailLog = vi.mocked(recordMailLog);

const app = Fastify();
const admin = { mbId: 'admin', mbNick: '관리자', level: 10, isAdmin: true };
const member = { mbId: 'kim', mbNick: '김고객', level: 2, isAdmin: false };
const JWT_SECRET = 'smt-eq-unit-test-secret-0123456789abcdef';
const OD = '2026120512345678';

const adminEq = (over: Partial<AdminSmtEqType> = {}): AdminSmtEqType => ({
  id: 3,
  orderRowId: 7,
  orderId: 'O-1',
  title: '의뢰 1',
  quoteRowId: 70,
  ownerMbId: 'kim',
  ownerName: '김고객',
  topic: 'assembly',
  status: 'requested',
  message: '조립 전 확인',
  items: [{ question: 'U3 방향?', answer: null }],
  requestedBy: 'admin',
  requestedAt: '2026-12-05T01:00:00.000Z',
  answeredBy: null,
  answeredAt: null,
  closedBy: null,
  closedAt: null,
  closeNote: null,
  version: 1,
  ...over,
});
const customerEq = (over: Partial<CustomerSmtEqType> = {}): CustomerSmtEqType => ({
  id: 3,
  projectName: '의뢰 1',
  topic: 'assembly',
  status: 'requested',
  message: '조립 전 확인',
  items: [{ question: 'U3 방향?', answer: null }],
  requestedAt: '2026-12-05T01:00:00.000Z',
  answeredAt: null,
  closedAt: null,
  version: 1,
  odId: OD,
  ...over,
});

beforeAll(async () => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  await app.register(sensible);
  await app.register(auth);
  await app.register(adminSmtEqRoutes, { prefix: '/api/admin' });
  await app.register(smtEqRoutes, { prefix: '/api' });
  await app.ready();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  members.mockResolvedValue(new Map());
  cartRows.mockResolvedValue([]);
  db.spPartner.findFirst.mockResolvedValue({ contactEmail: 'house@example.test' });
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

const call = (method: 'GET' | 'POST', url: string, options: { identity?: typeof admin | null; body?: unknown } = {}) => {
  const identity = options.identity === undefined ? admin : options.identity;
  return app.inject({
    method,
    url,
    headers: identity === null ? {} : { authorization: `Bearer ${app.jwt.sign(identity, { expiresIn: '10m' })}` },
    ...(options.body === undefined ? {} : { payload: options.body as Record<string, unknown> }),
  });
};
const errorOf = (res: { json: () => unknown }): string => (res.json() as { error: string }).error;

describe('관리자 — 권한', () => {
  it.each([
    ['GET', '/api/admin/smt/eqs', undefined],
    ['GET', '/api/admin/smt/orders/7/eqs', undefined],
    ['POST', '/api/admin/smt/orders/7/eqs', { topic: 'assembly', questions: ['q'] }],
    ['POST', '/api/admin/smt/eqs/3/close', {}],
    ['POST', '/api/admin/smt/eqs/3/cancel', {}],
  ] as const)('%s %s — 비로그인 401, 일반 회원 403', async (method, url, body) => {
    expect((await call(method, url, { identity: null, body })).statusCode).toBe(401);
    expect((await call(method, url, { identity: member, body })).statusCode).toBe(403);
    for (const fn of [create, close, cancel, ofOrder, adminList]) expect(fn).not.toHaveBeenCalled();
  });
});

describe('관리자 — 적어 보내기', () => {
  it('만들면 의뢰의 주인에게 메일을 보낸다 — 주문내역으로 가는 링크, 회신 단추는 없다', async () => {
    create.mockResolvedValue({ ok: true, eq: adminEq(), odId: OD });
    members.mockResolvedValue(new Map([['kim', { email: 'kim@example.test' }]]) as never);
    const res = await call('POST', '/api/admin/smt/orders/7/eqs', { body: { topic: 'assembly', message: ' 조립 전 확인 ', questions: [' U3 방향? '] } });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { eq: AdminSmtEqType } }>().data.eq).toMatchObject({ id: 3, status: 'requested' });
    // 본문은 다듬어 넘긴다.
    expect(create.mock.calls[0]?.slice(0, 3)).toEqual([7n, { topic: 'assembly', message: '조립 전 확인', questions: ['U3 방향?'] }, 'admin']);
    expect(mail).toHaveBeenCalledTimes(1);
    const [, to, built, meta] = mail.mock.calls[0] ?? [];
    expect(to).toBe('kim@example.test');
    expect(built?.subject).toBe('[샘플피씨비] SMT 조립 확인 요청 — 의뢰 1');
    expect(built?.html).toContain(`orderinquiryview.php?od_id=${OD}#smt-eq-3`);
    expect(meta).toMatchObject({ kind: 'smt_eq_customer_request', refType: 'smt_order', refId: 7, sentBy: 'admin', toMbId: 'kim' });
  });

  it('메일 주소를 모르면 건너뛰고 원장에 남긴다 — 요청은 만들어진다', async () => {
    create.mockResolvedValue({ ok: true, eq: adminEq(), odId: OD });
    const res = await call('POST', '/api/admin/smt/orders/7/eqs', { body: { topic: 'parts', questions: ['q'] } });
    expect(res.statusCode).toBe(200);
    expect(mail).not.toHaveBeenCalled();
    expect(mailLog.mock.calls[0]?.[2]).toMatchObject({ status: 'skipped', reason: 'missing_recipient' });
  });

  it.each([
    ['NOT_FOUND', 404],
    ['NOT_ORDERED', 409],
    ['ORDER_CLOSED', 409],
    ['NO_OWNER', 409],
  ] as const)('만들 수 없으면 %s → %i, 메일은 없다', async (error, status) => {
    create.mockResolvedValue({ ok: false, error });
    const res = await call('POST', '/api/admin/smt/orders/7/eqs', { body: { topic: 'assembly', questions: ['q'] } });
    expect(res.statusCode).toBe(status);
    if (status === 409) expect(errorOf(res)).toBe(error);
    expect(mail).not.toHaveBeenCalled();
    expect(mailLog).not.toHaveBeenCalled();
  });

  it('항목이 없거나 너무 많으면 400', async () => {
    expect((await call('POST', '/api/admin/smt/orders/7/eqs', { body: { topic: 'assembly', questions: [] } })).statusCode).toBe(400);
    expect((await call('POST', '/api/admin/smt/orders/7/eqs', { body: { topic: 'assembly', questions: ['  '] } })).statusCode).toBe(400);
    const many = Array.from({ length: 21 }, (_, index) => `q${String(index)}`);
    expect((await call('POST', '/api/admin/smt/orders/7/eqs', { body: { topic: 'assembly', questions: many } })).statusCode).toBe(400);
    expect((await call('POST', '/api/admin/smt/orders/7/eqs', { body: { topic: 'pcb', questions: ['q'] } })).statusCode).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
});

describe('관리자 — 읽기 · 마치기 · 취소', () => {
  it('의뢰의 요청 — 주제를 넘기고, 없는 의뢰는 404', async () => {
    ofOrder.mockResolvedValue({ eqs: [adminEq({ topic: 'parts' })], blockReason: null, odId: OD });
    const res = await call('GET', '/api/admin/smt/orders/7/eqs?topic=parts');
    expect(res.statusCode).toBe(200);
    expect(ofOrder).toHaveBeenCalledWith(7n, 'parts');
    expect(res.json<{ data: { eqs: unknown[]; odId: string } }>().data).toMatchObject({ odId: OD, blockReason: null });
    ofOrder.mockResolvedValue(null);
    expect((await call('GET', '/api/admin/smt/orders/9/eqs')).statusCode).toBe(404);
  });

  it('목록 — 기본 탭은 회신 옴', async () => {
    adminList.mockResolvedValue({ items: [adminEq({ status: 'answered' })], total: 1, counts: { requested: 2, answered: 1, done: 0, all: 3 } });
    const res = await call('GET', '/api/admin/smt/eqs');
    expect(res.statusCode).toBe(200);
    expect(adminList).toHaveBeenCalledWith('answered', 1, 20);
    expect(res.json<{ data: { total: number; counts: unknown } }>().data).toMatchObject({ total: 1, counts: { requested: 2, answered: 1, done: 0, all: 3 } });
  });

  it('마치기 — 메모를 넘기고, 못 마치면 이유를 409 로', async () => {
    close.mockResolvedValue({ ok: true, eq: adminEq({ status: 'closed' }), odId: OD });
    expect((await call('POST', '/api/admin/smt/eqs/3/close', { body: { note: ' 전화로 확인 ' } })).statusCode).toBe(200);
    expect(close.mock.calls[0]?.slice(0, 3)).toEqual([3n, '전화로 확인', 'admin']);
    close.mockResolvedValue({ ok: false, error: 'NOTE_REQUIRED' });
    const res = await call('POST', '/api/admin/smt/eqs/3/close', { body: {} });
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toBe('NOTE_REQUIRED');
    close.mockResolvedValue({ ok: false, error: 'NOT_FOUND' });
    expect((await call('POST', '/api/admin/smt/eqs/3/close', { body: {} })).statusCode).toBe(404);
  });

  it('취소 — 회신이 온 뒤에는 409', async () => {
    cancel.mockResolvedValue({ ok: true, eq: adminEq({ status: 'canceled' }), odId: OD });
    expect((await call('POST', '/api/admin/smt/eqs/3/cancel', { body: {} })).statusCode).toBe(200);
    cancel.mockResolvedValue({ ok: false, error: 'NOT_REQUESTED' });
    const res = await call('POST', '/api/admin/smt/eqs/3/cancel', { body: {} });
    expect(res.statusCode).toBe(409);
    expect(errorOf(res)).toBe('NOT_REQUESTED');
  });
});

describe('고객', () => {
  it('비로그인은 401', async () => {
    expect((await call('GET', `/api/smt/eqs?odId=${OD}`, { identity: null })).statusCode).toBe(401);
    expect((await call('GET', '/api/smt/eqs/mine', { identity: null })).statusCode).toBe(401);
    expect((await call('POST', '/api/smt/eqs/3/answer', { identity: null, body: { expectedVersion: 1, answers: ['a'] } })).statusCode).toBe(401);
  });

  it('주문의 요청 — 그 주문의 카트 줄과 내 아이디로 찾는다', async () => {
    cartRows.mockResolvedValue([{ ctId: 501 }, { ctId: 502 }] as never);
    customerList.mockResolvedValue([customerEq()]);
    const res = await call('GET', `/api/smt/eqs?odId=${OD}`, { identity: member });
    expect(res.statusCode).toBe(200);
    expect(customerList).toHaveBeenCalledWith([501, 502], 'kim', OD);
    expect(res.json<{ data: { eqs: CustomerSmtEqType[] } }>().data.eqs).toHaveLength(1);
  });

  it('내 요청 — 기본은 열린 것만', async () => {
    mine.mockResolvedValue({ eqs: [customerEq()], openCount: 1 });
    const res = await call('GET', '/api/smt/eqs/mine', { identity: member });
    expect(res.statusCode).toBe(200);
    expect(mine).toHaveBeenCalledWith('kim', 'open');
    await call('GET', '/api/smt/eqs/mine?scope=all', { identity: member });
    expect(mine).toHaveBeenLastCalledWith('kim', 'all');
  });

  it('회신하면 담당자에게 알린다', async () => {
    const items = [{ question: 'U3 방향?', answer: '거버 기준' }];
    answer.mockResolvedValue({ ok: true, eq: customerEq({ status: 'answered', items }), admin: adminEq({ status: 'answered', items }) });
    const res = await call('POST', '/api/smt/eqs/3/answer', { identity: member, body: { expectedVersion: 1, answers: [' 거버 기준 '] } });
    expect(res.statusCode).toBe(200);
    expect(answer).toHaveBeenCalledWith(3n, 'kim', { expectedVersion: 1, answers: ['거버 기준'] });
    const [, to, built, meta] = mail.mock.calls[0] ?? [];
    expect(to).toBe('house@example.test');
    expect(built?.subject).toBe('[SMT 조립 확인] 고객 회신 — 의뢰 1');
    expect(built?.html).toContain('거버 기준');
    expect(built?.html).toContain('/app/admin/smt/quotes/70');
    expect(meta).toMatchObject({ kind: 'smt_eq_customer_answer', refType: 'smt_order', refId: 7, sentBy: 'kim' });
  });

  it.each([
    ['NOT_FOUND', 404],
    ['BAD_ANSWERS', 400],
    ['VERSION_CONFLICT', 409],
    ['NOT_REQUESTED', 409],
    ['ORDER_CLOSED', 409],
  ] as const)('회신을 못 받으면 %s → %i, 알림은 없다', async (error, status) => {
    answer.mockResolvedValue({ ok: false, error });
    const res = await call('POST', '/api/smt/eqs/3/answer', { identity: member, body: { expectedVersion: 1, answers: ['a'] } });
    expect(res.statusCode).toBe(status);
    expect(errorOf(res)).toBe(error);
    expect(mail).not.toHaveBeenCalled();
  });
});
