import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { buffer as readAll } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteFromFileServer, downloadFromFileServer, openFromFileServer, uploadsToV2, uploadToFileServer } from './file-server';
import { fileKey, signFileToken } from './file-token';

const ID = '3f9c2b7e-8a41-4d06-9e5b-2c71d0a4f836';
const pair = generateKeyPairSync('ed25519');
const privateKey = pair.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const file = { buffer: Buffer.from('hello'), filename: '등록증.png', mimetype: 'image/png' };
const sha256 = createHash('sha256').update('hello').digest('hex');

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const answer = (body: unknown, status = 200): void => {
  fetchMock.mockResolvedValueOnce(
    status === 204 ? new Response(null, { status }) : new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }),
  );
};
const call = (index = 0): { url: string; init: RequestInit } => {
  const found = fetchMock.mock.calls[index];
  if (found === undefined) throw new Error('fetch 가 불리지 않았습니다');
  return { url: found[0], init: found[1] ?? {} };
};
const claimsOf = (init: RequestInit): Record<string, unknown> => {
  const token = new Headers(init.headers).get('authorization')?.replace('Bearer ', '') ?? '';
  const [head = '', body = '', signature = ''] = token.split('.');
  expect(verify(null, Buffer.from(`${head}.${body}`), pair.publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
  return JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('FILE_API_KEY_ID', 'samplepcb-2701');
  vi.stubEnv('FILE_API_PRIVATE_KEY', privateKey);
  vi.stubEnv('FILE_UPLOAD_API', 'v2');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('파일서버 v2 토큰', () => {
  it('파일서버 명세의 예시 값과 같다(docs/FILE_SERVER_V2.md §3)', () => {
    const key = fileKey({
      FILE_API_KEY_ID: 'example-2701',
      FILE_API_PRIVATE_KEY: 'MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g',
    });
    if (key === null) throw new Error('키를 읽지 못했습니다');
    const token = signFileToken(key, 'read', ID, 1798761600);
    const [head = '', body = '', signature = ''] = token.split('.');
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({ alg: 'EdDSA', typ: 'JWT', kid: 'example-2701' });
    expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toEqual({
      aud: 'niney-file', iat: 1798761600, exp: 1798761660, act: 'read', fid: ID,
    });
    const publicKey = createPublicKey({
      key: Buffer.from('MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=', 'base64'), format: 'der', type: 'spki',
    });
    expect(verify(null, Buffer.from(`${head}.${body}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
  });

  it('키가 반만 있거나 깨졌으면 알린다 — 오류에 키 값은 싣지 않는다', () => {
    expect(fileKey({})).toBeNull();
    expect(() => fileKey({ FILE_API_KEY_ID: 'a' })).toThrow('FILE_API_PRIVATE_KEY');
    expect(() => fileKey({ FILE_API_PRIVATE_KEY: privateKey })).toThrow('FILE_API_KEY_ID');
    expect(() => fileKey({ FILE_API_KEY_ID: 'a', FILE_API_PRIVATE_KEY: 'c2VjcmV0LXZhbHVl' })).toThrow(/^FILE_API_PRIVATE_KEY 를 읽을 수 없습니다$/);
  });
});

describe('올릴 곳(FILE_UPLOAD_API)', () => {
  it.each([
    ['v1', 'member', false], ['', 'member', false], ['v2', 'gerber', true],
    ['v2:member', 'member', true], ['v2:member, bom', 'bom', true], ['v2:member', 'gerber', false], ['v2:', 'member', false],
  ])('%j 이면 %s 는 v2=%s', (setting, purpose, expected) => {
    expect(uploadsToV2(purpose, setting)).toBe(expected);
  });

  it('모르는 값은 v1 로 넘기지 않고 알린다', () => {
    expect(() => uploadsToV2('member', 'V2')).toThrow('FILE_UPLOAD_API');
  });

  it('v1 이면 지금처럼 무인증 주소로 올린다', async () => {
    vi.stubEnv('FILE_UPLOAD_API', 'v1');
    answer({ result: true, data: [{ uploadFileName: 'a_1.png', originFileName: '등록증.png', pathToken: 'bWVt', size: 5 }] });
    expect(await uploadToFileServer([file], 'member')).toEqual([{ uploadFileName: 'a_1.png', originFileName: '등록증.png', pathToken: 'bWVt', size: 5 }]);
    expect(call().url).toMatch(/\/api\/uploadFileByAnonymous$/);
    expect(new Headers(call().init.headers).has('authorization')).toBe(false);
  });
});

describe('v2 로 올리기', () => {
  it('용도와 해시를 파일보다 먼저 보내고 v2: 값을 돌려준다', async () => {
    answer({ fileId: ID, originalName: '등록증.png', size: 5, sha256 }, 201);
    expect(await uploadToFileServer([file], 'member')).toEqual([
      { uploadFileName: ID, originFileName: '등록증.png', pathToken: `v2:${ID}`, size: 5 },
    ]);
    const { url, init } = call();
    expect(url).toMatch(/\/api\/v2\/files$/);
    expect([...(init.body as FormData).keys()]).toEqual(['purpose', 'sha256', 'file']);
    expect((init.body as FormData).get('purpose')).toBe('member');
    expect((init.body as FormData).get('sha256')).toBe(sha256);
    expect(claimsOf(init)).toMatchObject({ aud: 'niney-file', act: 'create' });
    expect(claimsOf(init)).not.toHaveProperty('fid');
  });

  it('키가 없으면 v1 로 돌리지 않고 멈춘다', async () => {
    vi.stubEnv('FILE_API_KEY_ID', '');
    vi.stubEnv('FILE_API_PRIVATE_KEY', '');
    await expect(uploadToFileServer([file], 'member')).rejects.toThrow('v2 키');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('거절한 까닭과 다른 해시를 알린다', async () => {
    answer({ error: 'FILE_TOO_LARGE' }, 413);
    await expect(uploadToFileServer([file], 'member')).rejects.toThrow('HTTP 413 FILE_TOO_LARGE');
    answer({ fileId: ID, originalName: 'a', size: 5, sha256: '0'.repeat(64) }, 201);
    await expect(uploadToFileServer([file], 'member')).rejects.toThrow('invalid response');
  });
});

describe('읽기와 삭제는 값의 앞머리로 갈린다', () => {
  it('v2 값은 그 파일에만 쓰는 토큰으로 연다', async () => {
    answer('hello');
    expect((await downloadFromFileServer(`v2:${ID}`))?.buffer.toString()).toBe('hello');
    expect(call().url).toMatch(new RegExp(`/api/v2/files/${ID}/content$`));
    expect(claimsOf(call().init)).toMatchObject({ act: 'read', fid: ID });
  });

  it('예전 값은 키 없이 v1 로 연다', async () => {
    answer('hello');
    expect((await downloadFromFileServer('Z2VyYmVy'))?.buffer.toString()).toBe('hello');
    expect(call().url).toMatch(/\/api\/download\/Z2VyYmVy$/);
    expect(new Headers(call().init.headers).has('authorization')).toBe(false);
  });

  it('스트림으로 열어도 내용이 같고, 흐르는 동안에는 시간 제한을 걸지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    answer('hello');
    const opened = await openFromFileServer(`v2:${ID}`);
    vi.advanceTimersByTime(600_000);
    vi.useRealTimers();
    expect(call().init.signal?.aborted).toBe(false);
    if (opened === null) throw new Error('열지 못했습니다');
    expect((await readAll(opened.stream)).toString()).toBe('hello');
  });

  it.each([404, 410])('%i 은 없는 파일이다', async (status) => {
    answer({ error: 'x' }, status);
    expect(await downloadFromFileServer(`v2:${ID}`)).toBeNull();
    answer({ error: 'x' }, status);
    expect(await openFromFileServer(`v2:${ID}`)).toBeNull();
    answer({ error: 'x' }, status);
    await expect(deleteFromFileServer(`v2:${ID}`)).resolves.toBeUndefined();
  });

  it('인증 실패를 없는 파일로 숨기지 않는다', async () => {
    answer({ error: 'UNAUTHORIZED' }, 401);
    await expect(downloadFromFileServer(`v2:${ID}`)).rejects.toThrow('401');
    answer({ error: 'FORBIDDEN' }, 403);
    await expect(deleteFromFileServer(`v2:${ID}`)).rejects.toThrow('403 FORBIDDEN');
  });

  it('v2 삭제는 DELETE 로, v1 삭제는 예전 주소로 한다', async () => {
    answer(null, 204);
    await deleteFromFileServer(`v2:${ID}`);
    expect(call().init.method).toBe('DELETE');
    expect(claimsOf(call().init)).toMatchObject({ act: 'delete', fid: ID });
    answer({ result: true });
    await deleteFromFileServer('Z2VyYmVy');
    expect(call(1).url).toMatch(/\/api\/delete\/Z2VyYmVy$/);
  });
});
