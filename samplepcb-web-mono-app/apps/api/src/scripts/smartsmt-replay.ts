import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../lib/prisma';
import { loadSmtParts } from '../lib/smartsmt-parts';
import {
  SMARTSMT_REPLAY_ADDR_PREFIX,
  listSmartsmtReplayOrders,
  pollSmartsmtReplay,
  replaySmartsmtOrder,
  smartsmtReplayOwners,
  smartsmtReplaySource,
} from '../lib/smartsmt-replay';
import type { SmartsmtReplayResult } from '../lib/smartsmt-replay';

// SmartSMT 견적서 되받기 — 개발 서버가 받아 둔 전송분을 이 환경에 다시 받는다 (docs/SMARTSMT_INTEGRATION.md §13.11).
//
// SmartSMT 는 견적서를 개발 서버 한 곳으로만 보내고, 로컬 개발기는 바깥에서 닿지 않는다. 그 전송분(견적서 · 작업 상태 · 원본 파일)을
// 개발 서버의 읽기 주소로 받아 와 전송과 같은 길로 저장한다 — PCB · 메탈마스크 파트가 바로 이어진다.
//
// 사용:
//   pnpm smartsmt:replay <주문 번호> [--owner=<회원 아이디>]   그 의뢰 한 건(이미 다룬 것이어도 다시 살핀다)
//   pnpm smartsmt:replay --list                               되받을 환경의 최근 의뢰와 이 환경에 있는지
//   pnpm smartsmt:replay --recent [--hours=24]                최근 의뢰 가운데 아직 다루지 않은 것 전부(폴러의 한 바퀴)
//
// 설정(.env): SMARTSMT_REPLAY_SOURCE_URL(되받을 환경) · SMARTSMT_REPLAY_OWNERS(살펴볼 회원, --list · --recent 에 필요).
// 회원을 주지 않으면 이 환경에 있는 그 의뢰의 주인, 그다음 SMARTSMT_REPLAY_OWNERS 로 찾는다.
//
// ⚠ 부품 Case 는 이어지지 않는다 — 견적서가 가리키는 BOM 견적 번호는 되받은 환경의 것이다.
//   이 환경에서 BOM 을 올려 만든 뒤: pnpm smartsmt:attach-files <주문 번호> <폴더> --bom-quote=<번호> (§13.10)

const args = process.argv.slice(2);
const positional = args.filter((arg) => !arg.startsWith('--'));
const option = (name: string): string | undefined => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = (name: string): boolean => args.includes(`--${name}`);

const text = (a: unknown, b?: unknown): string => (typeof a === 'string' ? a : `${typeof b === 'string' ? b : ''} ${JSON.stringify(a, (_key, value: unknown) => (value instanceof Error ? value.message : typeof value === 'bigint' ? value.toString() : value))}`);
const log = {
  info: (a: unknown, b?: unknown): void => { console.log(text(a, b)); },
  warn: (a: unknown, b?: unknown): void => { console.warn(text(a, b)); },
  error: (a: unknown, b?: unknown): void => { console.error(text(a, b)); },
} as unknown as FastifyBaseLogger;

const OUTCOME: Readonly<Record<string, string>> = {
  saved: '새 견적으로 받음',
  duplicate: '이미 가진 견적',
  completed: '같은 내용의 견적에 파일 · 작업 상태를 채움',
};
const describe = (result: SmartsmtReplayResult): string =>
  result.ok
    ? `${result.orderId}: ${OUTCOME[result.outcome] ?? result.outcome} — 견적 ${result.quoteId}${result.files.length > 0 ? ` · 파일 ${result.files.join(', ')}` : ''}`
    : `실패(${result.error}): ${result.message}`;

async function printParts(orderId: string): Promise<void> {
  const order = await prisma.spSmtOrder.findUnique({ where: { orderId }, select: { id: true } });
  if (order === null) return;
  for (const part of await loadSmtParts(order.id)) {
    const state = part.refId !== null ? `Case #${String(part.refId)} — ${part.summary ?? ''}` : part.requested ? `없음(${part.blockReason ?? '?'})` : '시키지 않음';
    console.log(`  ${part.kind}: ${state}`);
  }
}

async function replayOne(orderId: string): Promise<void> {
  const local = await prisma.spSmtOrder.findUnique({ where: { orderId }, select: { ownerMbId: true } });
  const given = option('owner');
  const owners = given !== undefined ? [given] : [...new Set([local?.ownerMbId ?? '', ...smartsmtReplayOwners()].filter((owner) => owner !== ''))];
  if (owners.length === 0) throw new Error('누구의 의뢰인지 알 수 없습니다 — --owner=<회원 아이디> 를 주거나 SMARTSMT_REPLAY_OWNERS 를 설정하십시오');
  let result: SmartsmtReplayResult | null = null;
  for (const owner of owners) {
    result = await replaySmartsmtOrder(orderId, owner, log);
    // 주인이 다르면 없는 의뢰로 답한다 — 다음 회원으로 찾는다.
    if (result.ok || result.error !== 'NOT_FOUND') break;
  }
  if (result === null) return;
  console.log(describe(result));
  if (!result.ok) {
    process.exitCode = 1;
    return;
  }
  await printParts(orderId);
}

async function listRemote(): Promise<void> {
  const owners = smartsmtReplayOwners();
  if (owners.length === 0) throw new Error('SMARTSMT_REPLAY_OWNERS 가 비어 있습니다');
  for (const [index, owner] of owners.entries()) {
    const listed = await listSmartsmtReplayOrders(owner);
    // 회원 아이디는 찍지 않는다 — 순번으로만 가린다.
    console.log(`회원 ${String(index + 1)}/${String(owners.length)}`);
    if (!listed.ok) {
      console.log(`  실패(${listed.error}): ${listed.message}`);
      continue;
    }
    const quoteIds = listed.items.map((item) => item.quote_id);
    const orderIds = listed.items.map((item) => item.order_id);
    const [quotes, orders, logged] = await Promise.all([
      prisma.spSmtQuote.findMany({ where: { quoteId: { in: quoteIds } }, select: { quoteId: true } }),
      prisma.spSmtOrder.findMany({ where: { orderId: { in: orderIds } }, select: { orderId: true } }),
      prisma.spSmtReceiveLog.findMany({ where: { quoteId: { in: quoteIds }, remoteAddr: { startsWith: SMARTSMT_REPLAY_ADDR_PREFIX } }, select: { quoteId: true } }),
    ]);
    const hasQuote = new Set(quotes.map((row) => row.quoteId));
    const hasOrder = new Set(orders.map((row) => row.orderId));
    const handled = new Set(logged.map((row) => row.quoteId));
    for (const item of listed.items) {
      const here = hasQuote.has(item.quote_id) ? '같은 견적 있음' : handled.has(item.quote_id) ? '되받은 적 있음' : hasOrder.has(item.order_id) ? '의뢰는 있음(견적번호 다름)' : '없음';
      console.log(`  ${item.order_id}  ${item.requested_at}  ${item.review_status.padEnd(9)}  ${here}  ${item.title}`);
    }
  }
}

async function main(): Promise<void> {
  const source = smartsmtReplaySource();
  if (source === null) throw new Error('SMARTSMT_REPLAY_SOURCE_URL 이 설정되지 않았습니다 (https 주소)');
  console.log(`되받을 환경: ${source}`);
  if (flag('list')) return listRemote();
  if (flag('recent')) {
    const hours = Number(option('hours') ?? 24);
    if (!Number.isFinite(hours) || hours <= 0) throw new Error('--hours 는 0보다 큰 숫자여야 합니다');
    const results = await pollSmartsmtReplay(log, { lookbackMs: hours * 3_600_000 });
    if (results.length === 0) console.log('새로 받을 것이 없습니다');
    for (const result of results) console.log(describe(result));
    return undefined;
  }
  const [orderId] = positional;
  if (orderId === undefined) throw new Error('사용: pnpm smartsmt:replay <주문 번호> [--owner=<회원 아이디>] | --list | --recent [--hours=24]');
  return replayOne(orderId);
}

void main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
