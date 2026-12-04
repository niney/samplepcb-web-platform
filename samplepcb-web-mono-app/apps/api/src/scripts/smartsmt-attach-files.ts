import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../lib/prisma';
import { attachSmartsmtFiles, type SmtAttachInput } from '../lib/smartsmt-attach';
import { createSmtPart, loadSmtParts, syncSmtParts } from '../lib/smartsmt-parts';

// 가져온(pull) 견적에 동봉 파일을 붙이고 파트의 Case 를 맞춘다 — docs/SMARTSMT_INTEGRATION.md §13.10.
//
// SmartSMT 개발 서버는 로컬 개발기로 견적서를 보낼 수 없어, 로컬에서는 [가져오기]로 받는다. 가져온 견적에는 파일이 없고
// (PCB · 메탈마스크 Case 를 만들 수 없다), 견적서가 가리키는 BOM 견적 번호는 SmartSMT 가 붙은 환경의 것이다(부품 Case 를 만들 수 없다).
// 고객이 올린 원본 파일을 구했을 때 이 스크립트로 잇는다.
//
// 사용: pnpm smartsmt:attach-files <주문 번호> <파일 폴더> [--bom-quote=<BOM 견적 번호>]
//   <주문 번호>          SmartSMT 의 order_id (관리자 SMT 상세의 머리에 있다)
//   <파일 폴더>          폴더 바로 아래의 파일들 — 견적서의 파일 목록과 **해시가 같은 것만** 붙는다(이름은 보지 않는다)
//   --bom-quote=<번호>   부품 Case 를 이 환경의 그 BOM 견적으로 만든다(서비스 계정의 견적만).
//                        먼저 BOM 을 올려 만든다: pnpm bom:verify <BOM 파일> --allow-local-token --local-member-id <서비스 계정>
//
// ⚠ 파일서버에 파일이 올라가고 PCB 프로젝트 · BOM 견적(복제본)이 생긴다. 의뢰를 지우면 함께 지워진다.

const ACTOR = 'attach-script';
const MAX_FILE_BYTES = 200 * 1024 * 1024;

const positional = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const bomOption = process.argv.slice(2).find((arg) => arg.startsWith('--bom-quote='))?.split('=')[1];

const text = (a: unknown, b?: unknown): string => (typeof a === 'string' ? a : `${typeof b === 'string' ? b : ''} ${JSON.stringify(a, (_key, value: unknown) => (value instanceof Error ? value.message : typeof value === 'bigint' ? value.toString() : value))}`);
const log = {
  info: (a: unknown, b?: unknown): void => { console.log(text(a, b)); },
  warn: (a: unknown, b?: unknown): void => { console.warn(text(a, b)); },
  error: (a: unknown, b?: unknown): void => { console.error(text(a, b)); },
} as unknown as FastifyBaseLogger;

async function readInputs(dir: string): Promise<SmtAttachInput[]> {
  const out: SmtAttachInput[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const file = path.join(dir, name);
    const info = await stat(file);
    if (!info.isFile() || info.size === 0 || info.size > MAX_FILE_BYTES) continue;
    out.push({ filename: name, mimetype: 'application/octet-stream', buffer: await readFile(file) });
  }
  return out;
}

async function main(): Promise<void> {
  const [orderId, dir] = positional;
  if (orderId === undefined || dir === undefined) {
    throw new Error('사용: pnpm smartsmt:attach-files <주문 번호> <파일 폴더> [--bom-quote=<BOM 견적 번호>]');
  }
  if (bomOption !== undefined && !/^\d{1,18}$/.test(bomOption)) throw new Error('--bom-quote 는 숫자여야 합니다');

  const order = await prisma.spSmtOrder.findUnique({ where: { orderId }, select: { id: true, title: true, latestQuoteId: true, orderedQuoteId: true } });
  if (order === null) throw new Error(`의뢰를 찾을 수 없습니다: ${orderId}`);
  const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
  if (quoteRowId === null) throw new Error('이 의뢰에는 견적이 없습니다');
  console.log(`의뢰 ${orderId} (${order.title ?? '이름 없음'}) · 견적 행 ${String(quoteRowId)}`);

  const inputs = await readInputs(path.resolve(dir));
  console.log(`폴더의 파일 ${String(inputs.length)}개: ${inputs.map((input) => input.filename).join(', ')}`);
  const attached = await attachSmartsmtFiles(quoteRowId, inputs, ACTOR, log);
  if (!attached.ok) throw new Error(`파일을 붙이지 못했습니다: ${attached.error}`);
  console.log(`붙임: ${attached.attached.map((file) => `${file.part}(${file.name})`).join(', ') || '없음'}`);
  if (attached.already.length > 0) console.log(`이미 있음: ${attached.already.join(', ')}`);
  if (attached.missing.length > 0) console.log(`여전히 없음: ${attached.missing.join(', ')}`);
  if (attached.unmatched.length > 0) console.log(`견적서의 파일과 해시가 달라 받지 않음: ${attached.unmatched.join(', ')}`);

  if (bomOption !== undefined) {
    const made = await createSmtPart(order.id, 'parts', ACTOR, log, { bomQuoteId: BigInt(bomOption) });
    if (made.ok) console.log(`부품 Case 를 BOM 견적 #${bomOption} 의 복제본으로 만들었습니다 → BOM 견적 #${String(made.part.refId)}`);
    else console.log(`부품 Case 를 만들지 않았습니다: ${made.error}`);
  }

  // 나머지 파트(PCB · 메탈마스크)는 견적서를 받을 때와 같은 길로 맞춘다.
  await syncSmtParts(order.id, log);
  for (const part of await loadSmtParts(order.id)) {
    const state = part.refId !== null ? `Case #${String(part.refId)} — ${part.summary ?? ''}` : part.requested ? `없음(${part.blockReason ?? '?'})` : '시키지 않음';
    console.log(`  ${part.kind}: ${state}`);
  }
}

void main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
