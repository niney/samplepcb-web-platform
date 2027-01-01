// 파일서버 v1 에 있는 새 사이트 파일을 v2 로 옮긴다 — docs/FILE_SERVER_V2.md §10.
//
//   node --env-file=.env --import tsx src/scripts/file-v2-migrate.ts                     무엇을 옮길지 보기만 한다
//     --apply [--purpose=member,bom] [--limit=100]   복사하고 DB 값을 바꾼다(v1 원본은 남는다). 멈추면 다시 돌려 이어 간다
//     --rollback                                     대조표대로 DB 값을 v1 로 되돌린다
//     --delete-v1                                    v2 내용을 다시 대조한 뒤 v1 원본을 지운다(되돌릴 수 없다)
//     --ledger=경로                                  대조표 자리(기본 samplepcb-web-mono-app/.tmp/file-v2/ledger.jsonl)
//
// DB 행이 아니라 pathToken 값 단위로 옮긴다 — PCB EQ 그림은 여러 행이 값 하나를 함께 쓴다.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { deleteFromFileServer, downloadFromFileServer, uploadToFileServerV2 } from '../lib/file-server';

const DEFAULT_LEDGER = path.resolve(import.meta.dirname, '../../../../.tmp/file-v2/ledger.jsonl');
const PURPOSES = new Set([
  'member', 'bom', 'gerber', 'smt', 'develop', 'market', 'bom_shipment',
  'pcb_eq', 'pcb_shipment', 'pcb_remittance', 'pcb_claim', 'pcb_as_case', 'demo',
]);
const DOCUMENT_COLUMNS = ['bizLicenseFile', 'bankbookFile'] as const;
const CONCURRENCY = 4;

export interface StoredFile {
  token: string;
  purpose: string;
  name: string;
  size: number;
  fileIds: bigint[];
  documents: { mbId: string; column: (typeof DOCUMENT_COLUMNS)[number] }[];
}

const Entry = z.object({ v1: z.string(), v2: z.string(), sha256: z.string() });
type EntryType = z.infer<typeof Entry>;
const Document = z.object({ pathToken: z.string(), fileName: z.string(), size: z.number() });

/** v1 값을 풀면 저장 경로가 나온다. 첫 마디가 용도다. */
export const purposeOfV1 = (token: string): string | null => {
  try {
    const first = decodeURIComponent(Buffer.from(token, 'base64').toString('latin1')).split('/')[0] ?? '';
    return PURPOSES.has(first) ? first : null;
  } catch {
    return null;
  }
};

const isV1 = (token: string): boolean => !token.includes(':');
const sha256Of = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

/** DB 에 있는 v1 값을 모은다. 같은 값은 하나로 묶는다(대소문자를 구별해야 해서 DB 가 아니라 여기서 묶는다). */
export async function collectV1(prisma: PrismaClient): Promise<{ files: StoredFile[]; unknown: string[] }> {
  const files = new Map<string, StoredFile>();
  const unknown: string[] = [];
  const add = (token: string, name: string, size: number): StoredFile | null => {
    if (!isV1(token)) return null;
    const purpose = purposeOfV1(token);
    if (purpose === null) {
      unknown.push(name);
      return null;
    }
    const found = files.get(token) ?? { token, purpose, name, size, fileIds: [], documents: [] };
    files.set(token, found);
    return found;
  };
  for (const row of await prisma.spFile.findMany({ select: { id: true, pathToken: true, originFileName: true, size: true } })) {
    add(row.pathToken, row.originFileName, Number(row.size))?.fileIds.push(row.id);
  }
  const profiles = await prisma.spMemberProfile.findMany({
    where: { OR: DOCUMENT_COLUMNS.map((column) => ({ [column]: { not: Prisma.DbNull } })) },
    select: { mbId: true, bizLicenseFile: true, bankbookFile: true },
  });
  for (const profile of profiles) {
    for (const column of DOCUMENT_COLUMNS) {
      const file = Document.safeParse(profile[column]);
      if (file.success) add(file.data.pathToken, file.data.fileName, file.data.size)?.documents.push({ mbId: profile.mbId, column });
    }
  }
  return { files: [...files.values()], unknown };
}

/** 값 하나를 쓰는 모든 곳을 한 번에 바꾼다. 바꾼 수를 돌려준다. */
export const replaceToken = (prisma: PrismaClient, file: Pick<StoredFile, 'fileIds' | 'documents'>, from: string, to: string): Promise<number> =>
  prisma.$transaction(async (tx) => {
    let changed = 0;
    if (file.fileIds.length > 0) {
      changed += (await tx.spFile.updateMany({ where: { id: { in: file.fileIds }, pathToken: from }, data: { pathToken: to } })).count;
    }
    for (const { mbId, column } of file.documents) {
      const profile = await tx.spMemberProfile.findUnique({ where: { mbId } });
      const document = Document.safeParse(profile?.[column]);
      if (!document.success || document.data.pathToken !== from) continue;
      await tx.spMemberProfile.update({ where: { mbId }, data: { [column]: { ...document.data, pathToken: to } } });
      changed += 1;
    }
    return changed;
  });

export const readLedger = (file: string): Map<string, EntryType> =>
  new Map(
    (existsSync(file) ? readFileSync(file, 'utf8') : '')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => Entry.parse(JSON.parse(line)))
      .map((entry) => [entry.v1, entry]),
  );

/** 파일 하나를 복사하고 DB 값을 바꾼다. 대조표에 먼저 적어, 중간에 멈춰도 두 번 올리지 않는다. */
export async function moveFile(prisma: PrismaClient, file: StoredFile, ledger: Map<string, EntryType>, ledgerFile: string): Promise<'moved' | 'missing' | 'gone'> {
  let entry = ledger.get(file.token);
  if (entry === undefined) {
    const original = await downloadFromFileServer(file.token);
    if (original === null) return 'missing';
    // 올린 쪽과 파일서버가 계산한 해시가 다르면 uploadToFileServerV2 가 멈춘다.
    const stored = await uploadToFileServerV2({ buffer: original.buffer, filename: file.name, mimetype: original.contentType }, file.purpose);
    entry = { v1: file.token, v2: stored.pathToken, sha256: sha256Of(original.buffer) };
    appendFileSync(ledgerFile, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    ledger.set(file.token, entry);
  }
  if ((await replaceToken(prisma, file, file.token, entry.v2)) > 0) return 'moved';
  // 그사이 화면에서 지운 파일 — 아무도 가리키지 않는 사본을 남기지 않는다.
  await deleteFromFileServer(entry.v2);
  return 'gone';
}

async function each<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean', default: false },
      rollback: { type: 'boolean', default: false },
      'delete-v1': { type: 'boolean', default: false },
      purpose: { type: 'string' },
      limit: { type: 'string' },
      ledger: { type: 'string', default: DEFAULT_LEDGER },
    },
  });
  if ([values.apply, values.rollback, values['delete-v1']].filter(Boolean).length > 1) throw new Error('--apply · --rollback · --delete-v1 은 하나만 쓴다');
  const ledgerFile = path.resolve(values.ledger);
  const prisma = new PrismaClient();
  const ledger = readLedger(ledgerFile);
  const failures: string[] = [];
  const tally = new Map<string, number>();
  const count = (key: string): void => {
    tally.set(key, (tally.get(key) ?? 0) + 1);
  };
  const attempt = async (name: string, work: () => Promise<string>): Promise<void> => {
    try {
      count(await work());
    } catch (error) {
      failures.push(`${name}: ${messageOf(error)}`);
    }
  };

  try {
    if (values.rollback) {
      const rows = await prisma.spFile.findMany({ where: { pathToken: { startsWith: 'v2:' } }, select: { id: true, pathToken: true } });
      const profiles = await prisma.spMemberProfile.findMany({ select: { mbId: true, bizLicenseFile: true, bankbookFile: true } });
      await each([...ledger.values()], async ({ v1, v2 }) => {
        await attempt(v2, async () => {
          const documents = profiles.flatMap((profile) =>
            DOCUMENT_COLUMNS.filter((column) => Document.safeParse(profile[column]).data?.pathToken === v2).map((column) => ({ mbId: profile.mbId, column })),
          );
          const changed = await replaceToken(prisma, { fileIds: rows.filter((row) => row.pathToken === v2).map((row) => row.id), documents }, v2, v1);
          return changed > 0 ? '되돌림' : '이미 v1 이거나 지운 파일';
        });
      });
    } else if (values['delete-v1']) {
      const inUse = new Set((await collectV1(prisma)).files.map((file) => file.token));
      await each([...ledger.values()], async ({ v1, v2, sha256 }) => {
        await attempt(v2, async () => {
          if (inUse.has(v1)) return 'DB 가 아직 v1 을 쓰므로 둠';
          const copy = await downloadFromFileServer(v2);
          // v2 에서도 지운 파일이면 v1 원본도 남길 까닭이 없다.
          if (copy !== null && sha256Of(copy.buffer) !== sha256) throw new Error('v2 내용이 다릅니다');
          await deleteFromFileServer(v1);
          return 'v1 원본을 지움';
        });
      });
    } else {
      const { files, unknown } = await collectV1(prisma);
      const wanted = values.purpose?.split(',');
      const chosen = files.filter((file) => wanted === undefined || wanted.includes(file.purpose)).slice(0, values.limit === undefined ? undefined : Number(values.limit));
      for (const purpose of new Set(files.map((file) => file.purpose))) {
        const group = files.filter((file) => file.purpose === purpose);
        const megabytes = group.reduce((sum, file) => sum + file.size, 0) / 1024 / 1024;
        console.log(`${purpose.padEnd(16)} 파일 ${String(group.length)} · DB 에서 쓰는 곳 ${String(group.reduce((sum, file) => sum + file.fileIds.length + file.documents.length, 0))} · ${megabytes.toFixed(1)}MB`);
      }
      if (unknown.length > 0) console.log(`⚠ 용도를 알 수 없어 건너뜀 ${String(unknown.length)}건`);
      console.log(`대조표 ${String(ledger.size)}건 · 이번 대상 ${String(chosen.length)}건`);
      if (!values.apply) return;
      mkdirSync(path.dirname(ledgerFile), { recursive: true });
      let done = 0;
      await each(chosen, async (file) => {
        await attempt(`sp_file ${file.fileIds.join(',')} ${file.purpose}`, async () => {
          const result = await moveFile(prisma, file, ledger, ledgerFile);
          if (result === 'missing') throw new Error('v1 에 파일이 없습니다');
          return result === 'moved' ? '옮김' : '그사이 지워진 파일';
        });
        done += 1;
        if (done % 200 === 0) console.log(`  ${String(done)} / ${String(chosen.length)}`);
      });
    }
  } finally {
    await prisma.$disconnect();
  }
  for (const [key, number] of tally) console.log(`${key} ${String(number)}건`);
  if (failures.length > 0) {
    console.log(`실패 ${String(failures.length)}건`);
    for (const failure of failures.slice(0, 50)) console.log(`  ${failure}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
