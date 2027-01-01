import { createPrivateKey, sign, type KeyObject } from 'node:crypto';

// 파일 서버 v2 를 부를 때 쓰는 서명 토큰(EdDSA JWT, 1분). 정본: docs/FILE_SERVER_V2.md §3.
//
// 개인 키는 이 서버에만 있고 파일 서버는 공개 키만 갖는다 — 파일 서버가 뚫려도 토큰을 만들 수 없다.
// 토큰 하나는 동작 하나(act)와 파일 하나(fid)에만 쓴다.

export type FileAction = 'create' | 'stat' | 'read' | 'delete' | 'restore';

interface FileKey {
  id: string;
  key: KeyObject;
}

const TTL_SECONDS = 60;
let cached: { source: string; value: FileKey } | null = null;

/** 환경변수의 키. 하나도 없으면 null(v2 를 안 씀), 반만 있거나 잘못됐으면 예외. */
export function fileKey(env: NodeJS.ProcessEnv = process.env): FileKey | null {
  const id = (env.FILE_API_KEY_ID ?? '').trim();
  const secret = (env.FILE_API_PRIVATE_KEY ?? '').trim();
  if (id === '' && secret === '') return null;
  const source = `${id}\n${secret}`;
  if (cached?.source !== source) {
    let key: KeyObject;
    try {
      key = createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' });
    } catch {
      // 원래 오류에는 키 조각이 섞일 수 있어 그대로 넘기지 않는다.
      throw new Error('FILE_API_PRIVATE_KEY 를 읽을 수 없습니다');
    }
    if (id === '' || key.asymmetricKeyType !== 'ed25519') throw new Error('FILE_API_KEY_ID · FILE_API_PRIVATE_KEY 설정이 잘못됐습니다');
    cached = { source, value: { id, key } };
  }
  return cached.value;
}

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

export function signFileToken(
  { id, key }: FileKey,
  act: FileAction,
  fid?: string,
  now: number = Math.floor(Date.now() / 1000),
): string {
  const body = `${encode({ alg: 'EdDSA', typ: 'JWT', kid: id })}.${encode({ aud: 'niney-file', iat: now, exp: now + TTL_SECONDS, act, fid })}`;
  return `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}`;
}
