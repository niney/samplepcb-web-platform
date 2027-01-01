// 파일서버 v2 키 만들기 — 키를 쓸 서버에서 직접 돌린다(docs/FILE_SERVER_V2.md §3).
//   node --import tsx src/scripts/file-key.ts <kid> [.env 경로]
// 개인 키는 .env 에만 적고 화면에는 공개 키만 보인다. 이미 키가 있으면 아무것도 바꾸지 않는다.
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';

const [kid = '', path = '.env'] = process.argv.slice(2);
if (!/^[a-z0-9-]{3,40}$/.test(kid)) throw new Error('쓰는 법: node --import tsx src/scripts/file-key.ts <kid> [.env 경로]');

const publicKeyOf = (key: KeyObject): string => createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
const text = readFileSync(path, 'utf8');
const valueOf = (name: string): string | undefined => new RegExp(`^${name}=["']?([^"'\\r\\n]*)`, 'm').exec(text)?.[1];
const existing = valueOf('FILE_API_PRIVATE_KEY');

if (existing !== undefined && existing !== '') {
  const key = createPrivateKey({ key: Buffer.from(existing, 'base64'), format: 'der', type: 'pkcs8' });
  console.log(`이미 키가 있습니다 — 바꾸지 않았습니다\nkid        ${valueOf('FILE_API_KEY_ID') ?? '(없음)'}\npublicKey  ${publicKeyOf(key)}`);
} else {
  const { privateKey } = generateKeyPairSync('ed25519');
  const secret = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  appendFileSync(
    path,
    `${text === '' || text.endsWith('\n') ? '' : '\n'}# 파일서버 v2 키(docs/FILE_SERVER_V2.md §3) — 개인 키는 이 서버 밖으로 내보내지 않는다\nFILE_API_KEY_ID=${kid}\nFILE_API_PRIVATE_KEY=${secret}\n`,
  );
  console.log(`키를 만들어 ${path} 에 넣었습니다\nkid        ${kid}\npublicKey  ${publicKeyOf(privateKey)}`);
}
