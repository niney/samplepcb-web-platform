import { Readable } from 'node:stream';
import Fastify from 'fastify';
import fastifySensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { openFromFileServer } from '../lib/file-server';
import { getPcbAsCaseFileDownload } from '../lib/pcb-as-case';
import { adminPcbAsCaseRoutes } from './admin-pcb-as-cases';
import { pcbThumbRoutes } from './pcb-thumbs';

const file = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock('../lib/prisma', () => ({ prisma: { spFile: file } }));
vi.mock('../lib/thumb-url', () => ({ verifyThumbSig: () => true }));
vi.mock('../lib/file-server', () => ({ openFromFileServer: vi.fn(), downloadFromFileServer: vi.fn(), uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
vi.mock('../lib/pcb-as-case', async (original) => ({ ...(await original<object>()), getPcbAsCaseFileDownload: vi.fn() }));

const open = vi.mocked(openFromFileServer);
const app = Fastify();
beforeAll(async () => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('requireAdmin', () => Promise.resolve());
  await app.register(fastifySensible);
  await app.register(pcbThumbRoutes);
  await app.register(adminPcbAsCaseRoutes);
});
afterAll(() => app.close());

describe('거버 썸네일', () => {
  it.each([['t.html', 'image/jpeg'], ['t.svg', 'image/jpeg'], ['t.PNG', 'image/png']])(
    '%s 로 올려도 그림(%s)으로만 내보낸다 — HTML 이 우리 도메인에서 실행되지 않는다',
    async (originFileName, expected) => {
      file.findFirst.mockResolvedValue({ pathToken: 'token', originFileName });
      open.mockResolvedValue({ stream: Readable.from([Buffer.from('<script>')]), contentType: 'text/html' });
      const res = await app.inject('/pcb-thumbs/1?exp=1&sig=x');
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe(expected);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    },
  );
});

describe('A/S 첨부 내려받기', () => {
  it('파일 내용을 그대로 보낸다(객체를 JSON 으로 보내던 결함)', async () => {
    vi.mocked(getPcbAsCaseFileDownload).mockResolvedValue({ pathToken: 'token', originFileName: '불량 사진.jpg' });
    open.mockResolvedValue({ stream: Readable.from([Buffer.from([0xff, 0xd8, 0xff])]), contentType: 'image/jpeg' });
    const res = await app.inject('/pcb-as-cases/1/files/2');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect([...res.rawPayload]).toEqual([0xff, 0xd8, 0xff]);
  });

  it('파일서버에 없으면 404', async () => {
    open.mockResolvedValue(null);
    expect((await app.inject('/pcb-as-cases/1/files/2')).statusCode).toBe(404);
  });
});
