import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import auth from '../plugins/auth';
import { eraseExpiredLeftProfiles } from '../lib/member-profile';
import { memberSignupRoutes } from './member-signup';

const { member, orders, left, findUnique, findMany, deleteMany, upsert, update, upload, remove } = vi.hoisted(() => ({
  member: vi.fn<(mbId: string) => Promise<unknown>>(),
  orders: vi.fn<() => Promise<Map<string, number>>>(),
  left: vi.fn<(ymd: string) => Promise<string[]>>(),
  findUnique: vi.fn<() => Promise<unknown>>(),
  findMany: vi.fn<() => Promise<unknown>>(),
  deleteMany: vi.fn<(args: unknown) => Promise<{ count: number }>>(),
  upsert: vi.fn<(args: { create: Record<string, unknown> }) => Promise<unknown>>(),
  update: vi.fn<(args: { data: Record<string, unknown> }) => Promise<unknown>>(),
  upload: vi.fn<(files: { filename: string }[]) => Promise<unknown>>(),
  remove: vi.fn<(token: string) => Promise<void>>(),
}));
vi.mock('../lib/g5-db', () => ({ getMemberDetailRow: member, getMemberOrderCounts: orders, getMemberIdsLeftBefore: left }));
vi.mock('../lib/prisma', () => ({ prisma: { spMemberProfile: { findUnique, findMany, deleteMany, upsert, update } } }));
vi.mock('../lib/file-server', () => ({ uploadToFileServer: upload, deleteFromFileServer: remove }));

const app = Fastify();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const corporate = {
  memberType: 'corporate', companyName: '시험상사', bizNo: '123-45-67890', ceoName: '김대표', companyPhone: '02-111-2222',
  managerName: '이담당', managerPhone: '010-1111-2222', managerEmail: 'm@example.com',
};

beforeAll(async () => {
  vi.stubEnv('JWT_SECRET', 'member-signup-unit-test-secret');
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(sensible);
  await app.register(multipart);
  await app.register(auth);
  await app.register(memberSignupRoutes, { prefix: '/api' });
  await app.ready();
});
beforeEach(() => {
  vi.resetAllMocks();
  member.mockResolvedValue(null);
  findUnique.mockResolvedValue(null);
  orders.mockResolvedValue(new Map([['new@example.com', 1]]));
  deleteMany.mockResolvedValue({ count: 1 });
  upload.mockImplementation((files) => Promise.resolve(files.map((f) => ({ pathToken: `tok-${f.filename}`, size: 7 }))));
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

const token = (purpose?: string) =>
  app.jwt.sign(
    (purpose === undefined ? { mbId: 'new@example.com', mbNick: '회원', level: 2, isAdmin: false } : { mbId: 'new@example.com', purpose }),
    { expiresIn: '1m' },
  );
const send = async (payload: unknown, file: Blob | null, purpose: string | undefined = 'signup', field = 'bizLicense') => {
  const form = new FormData();
  form.append('payload', typeof payload === 'string' ? payload : JSON.stringify(payload));
  if (file !== null) form.append(field, file, '등록증.png');
  const req = new Request('http://local', { method: 'POST', body: form });
  return app.inject({
    method: 'POST',
    url: '/api/member-signup/profile',
    headers: { authorization: `Bearer ${token(purpose)}`, 'content-type': req.headers.get('content-type') ?? '' },
    payload: Buffer.from(await req.arrayBuffer()),
  });
};
const png = new Blob([PNG], { type: 'image/png' });

describe('가입 직전 프로필 저장', () => {
  it('기업회원의 회사 정보와 사업자등록증을 저장한다', async () => {
    const res = await send(corporate, png);
    expect(res.statusCode).toBe(200);
    expect(upsert.mock.calls[0]?.[0].create).toMatchObject({
      mbId: 'new@example.com', memberType: 'corporate', companyName: '시험상사', taxEmail: null,
      bizLicenseFile: { pathToken: 'tok-등록증.png', fileName: '등록증.png', size: 7 },
    });
  });

  it('로그인한 회원의 토큰이나 다른 용도의 토큰으로는 부를 수 없다', async () => {
    const memberToken = await app.inject({
      method: 'POST', url: '/api/member-signup/erase', headers: { authorization: `Bearer ${token()}` },
    });
    expect(memberToken.statusCode).toBe(401);
    expect((await send(corporate, png, 'leave')).statusCode).toBe(401);
    expect(upload).not.toHaveBeenCalled();
  });

  it('이미 있는 회원의 프로필은 덮지 않는다', async () => {
    member.mockResolvedValue({ mbId: 'new@example.com' });
    expect((await send(corporate, png)).statusCode).toBe(409);
    expect(upload).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it('필수 항목·등록증이 없거나 내용이 그림이 아니면 거절한다', async () => {
    expect((await send({ ...corporate, ceoName: ' ' }, png)).statusCode).toBe(400);
    expect((await send(corporate, null)).statusCode).toBe(400);
    expect((await send(corporate, new Blob(['<svg/>'], { type: 'image/png' }))).statusCode).toBe(400);
    expect((await send(corporate, png, 'signup', 'other')).statusCode).toBe(400);
    expect((await send('{', png)).statusCode).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('저장에 실패하면 방금 올린 서류를 지운다', async () => {
    upsert.mockRejectedValue(new Error('db down'));
    expect((await send(corporate, png)).statusCode).toBe(500);
    expect(remove).toHaveBeenCalledExactlyOnceWith('tok-등록증.png');
  });

  it('앞선 가입 시도가 남긴 서류는 새로 저장한 뒤 지운다', async () => {
    findUnique.mockResolvedValue({ bizLicenseFile: { pathToken: 'old', fileName: 'a.png', size: 1 }, bankbookFile: null });
    expect((await send(corporate, png)).statusCode).toBe(200);
    expect(remove).toHaveBeenCalledExactlyOnceWith('old');
  });
});

describe('탈퇴한 회원의 서류 지우기', () => {
  const erase = () => app.inject({ method: 'POST', url: '/api/member-signup/erase', headers: { authorization: `Bearer ${token('leave')}` } });

  it('서류와 개인 연락처를 지우고 회사 정보는 남긴다', async () => {
    findUnique.mockResolvedValue({ bizLicenseFile: { pathToken: 'a', fileName: 'a.png', size: 1 }, bankbookFile: { pathToken: 'b', fileName: 'b.png', size: 1 } });
    expect((await erase()).statusCode).toBe(200);
    expect(remove.mock.calls.flat()).toEqual(['a', 'b']);
    const data = update.mock.calls[0]?.[0].data ?? {};
    expect(data).toMatchObject({ bankAccount: null, managerPhone: null, nameEnFirst: null });
    expect(Object.keys(data)).not.toContain('companyName');
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('주문한 적이 없으면 회사 정보까지 모두 지운다', async () => {
    findUnique.mockResolvedValue({ bizLicenseFile: { pathToken: 'a', fileName: 'a.png', size: 1 }, bankbookFile: null });
    orders.mockResolvedValue(new Map());
    expect((await erase()).statusCode).toBe(200);
    expect(remove).toHaveBeenCalledWith('a');
    expect(deleteMany).toHaveBeenCalledWith({ where: { mbId: 'new@example.com' } });
    expect(update).not.toHaveBeenCalled();
  });

  it('탈퇴한 지 5년이 지나면 남긴 회사 정보도 지운다 — 하나가 실패해도 나머지는 지운다', async () => {
    left.mockResolvedValue(['a', 'b']);
    findMany.mockResolvedValue([
      { mbId: 'a', bizLicenseFile: { pathToken: 'x', fileName: 'x.png', size: 1 }, bankbookFile: null },
      { mbId: 'b', bizLicenseFile: null, bankbookFile: null },
    ]);
    remove.mockRejectedValue(new Error('file server down'));
    expect(await eraseExpiredLeftProfiles(app.log, new Date('2026-12-31T15:30:00Z'))).toBe(1);
    expect(left).toHaveBeenCalledWith('20220101'); // 한국 시각으로 센다
    expect(deleteMany).toHaveBeenCalledExactlyOnceWith({ where: { mbId: 'b' } });
  });

  it('파일을 지우지 못하면 저장 위치를 남긴다', async () => {
    findUnique.mockResolvedValue({ bizLicenseFile: { pathToken: 'a', fileName: 'a.png', size: 1 }, bankbookFile: null });
    remove.mockRejectedValue(new Error('file server down'));
    expect((await erase()).statusCode).toBe(500);
    expect(update).not.toHaveBeenCalled();
  });
});
