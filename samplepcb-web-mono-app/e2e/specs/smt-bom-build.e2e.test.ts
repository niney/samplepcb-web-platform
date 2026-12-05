// 부품 견적(BOM) 만들기 — 로컬 개발 전용 (docs/SMARTSMT_INTEGRATION.md §13.18)
//
// 다른 환경의 SmartSMT 에서 받은 견적서는 부품 견적 번호(quote_ref)가 그 환경의 것이라 이 환경에 없다 — 「이행」 카드의 부품 줄이
// "견적서의 부품 견적(BOM)을 찾을 수 없습니다"로 남는다. [BOM 견적 만들기]가 붙어 있는 BOM 파일로 이 환경의 BOM 견적을 만들어 잇는다.
//
// ⚠ **고른 사람만 돈다**(SMT_BOM_BUILD_E2E=1) — 부품 엔진(8400)이 떠 있어야 하고, 실제 공급사 API 조회가 BOM 줄 수(2줄)만큼 나간다.
//   apps/api/.env 에 되받을 환경(SMARTSMT_REPLAY_SOURCE_URL)이 있어야 단추가 나온다(운영 · 개발 서버에는 없는 설정).
// 실행: cd e2e && PORTAL_E2E=1 SMT_BOM_BUILD_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-bom-build
// 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다(주문 번호 SIM-E2E-<실행 꼬리>- · 이 실행의 BOM 파일 해시).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  RUN,
  api,
  apiDir,
  cleanupSmtPartCases,
  closeBrowser,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  newSession,
  requireCustomerCreds,
  signJwt,
  snap,
  type E2eSession,
} from '../helpers';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../../apps/api/src/lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

function readApiEnv(key: string): string | null {
  const text = readFileSync(join(apiDir, '.env'), 'utf8');
  const value = new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  return value === '' ? null : value;
}

const OPTED_IN = RUN && process.env.SMT_BOM_BUILD_E2E === '1';
const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER = `${PREFIX}BOM`;
const ORDER_AGAIN = `${PREFIX}BOM2`;
const TITLE = `E2E-부품견적-${RUN_TAG}`;
const OWNER_NAME = 'E2E 고객';
const SERVICE_MB_ID = process.env.SVC_BOM_MB_ID ?? readApiEnv('SVC_BOM_MB_ID') ?? 'apibot';
const ENGINE_URL = process.env.BOM_ENGINE_URL ?? readApiEnv('BOM_ENGINE_URL') ?? 'http://127.0.0.1:8400';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
/** 이 환경에 없는 BOM 견적 번호 — 다른 환경의 번호를 흉내 낸다. */
const FOREIGN_BOM_REF = '987654321';
// 실행마다 내용이 달라야 한다 — 같은 파일로 만든 견적이 있으면 새로 만들지 않고 그것을 쓴다(그 길은 둘째 의뢰가 본다).
const BOM_CSV = [
  'Reference,Quantity,Manufacturer Part Number,Manufacturer,Description',
  `R1,1,RC0603FR-0710KL,YAGEO,RES 10K 1% 0603 (e2e ${RUN_TAG})`,
  'C1,2,CL10B104KB8NNNC,Samsung Electro-Mechanics,CAP 0.1uF 50V X7R 0603',
  '',
].join('\n');
const BOM_SHA = createHash('sha256').update(BOM_CSV).digest('hex');

interface Build {
  state: string;
  step: string | null;
  message: string | null;
  bomQuoteId: string | null;
}
interface Part {
  kind: string;
  refId: number | null;
  creatable: boolean;
  blockReason: string | null;
}

const admin = (): string => signJwt(ADMIN);
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};

describe.skipIf(!OPTED_IN)('SMT 부품 견적(BOM) 만들기 — 로컬 개발 전용', () => {
  let session: E2eSession;
  let secret = '';
  let owner = '';
  let sourceBomId = '';

  const rowIds = async (orderId: string): Promise<{ order: bigint; quote: bigint }> => {
    const row = (await getPrisma().spSmtOrder.findUnique({ where: { orderId }, select: { id: true, latestQuoteId: true } })) as { id: bigint; latestQuoteId: bigint };
    return { order: row.id, quote: row.latestQuoteId };
  };
  const build = async (orderId: string, method: 'GET' | 'POST' = 'GET'): Promise<Build> => {
    const res = await api(admin(), method, `/api/admin/smt/orders/${String((await rowIds(orderId)).order)}/bom-build`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: Build }).data;
  };
  const partsPart = async (orderId: string): Promise<Part> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/quotes/${String((await rowIds(orderId)).quote)}`);
    expect(res.status).toBe(200);
    const part = (res.json as { data: { parts: Part[] } }).data.parts.find((entry) => entry.kind === 'parts');
    if (part === undefined) throw new Error('부품 파트 줄이 없습니다');
    return part;
  };
  /** SmartSMT 처럼 견적서를 보낸다 — 부품 견적 번호는 이 환경에 없는 번호, BOM 파일은 이 실행의 것. */
  const sendQuote = async (orderId: string): Promise<void> => {
    const quoteId = `Q-E2E-${RUN_TAG}-${orderId.slice(PREFIX.length)}`;
    const files = sampleFiles().map((file) => (file.part === 'bom' ? { ...file, filename: `e2e-bom-${RUN_TAG}.csv`, buffer: Buffer.from(BOM_CSV) } : file));
    const envelope = buildSampleEnvelope({
      review: true, orderId, quoteId, ownerMbId: owner, ownerName: OWNER_NAME, files, partsQuoteRef: FOREIGN_BOM_REF,
    }) as { header: { title?: string } };
    envelope.header.title = TITLE;
    const { boundary, body } = buildSampleMultipart(envelope, files, { quoteId, orderId });
    const sent = await fetch(`${API_URL}/api/smartsmt/quotes`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF })}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      body: new Uint8Array(body),
    });
    expect(sent.status, await sent.text()).toBe(200);
  };

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    if (readApiEnv('SMARTSMT_REPLAY_SOURCE_URL') === null) throw new Error('apps/api/.env 에 SMARTSMT_REPLAY_SOURCE_URL 이 없습니다 — 이 기능은 그 설정이 있는 로컬에서만 됩니다');
    const engine = await fetch(`${ENGINE_URL}/health`, { signal: AbortSignal.timeout(5_000) }).catch(() => null);
    if (engine === null) throw new Error(`부품 엔진(${ENGINE_URL})이 꺼져 있습니다 — 켠 뒤 다시 돌리십시오`);
    const taken = await getPrisma().spBomQuote.findUnique({ where: { id: BigInt(FOREIGN_BOM_REF) }, select: { id: true } });
    if (taken !== null) throw new Error(`이 환경에 BOM 견적 #${FOREIGN_BOM_REF} 이 있습니다 — 없는 번호여야 합니다`);
    owner = requireCustomerCreds().id;
    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    await sendQuote(ORDER);
  }, 120_000);

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      await prisma.spBomQuote.deleteMany({ where: { mbId: 'smt-order', title: `[SMT] ${TITLE}` } });
      const strays = (await prisma.spOrderSpec.findMany({ where: { mbId: null, projectName: `[SMT] ${TITLE}` }, select: { id: true, quoteId: true } })) as { id: bigint; quoteId: string }[];
      for (const stray of strays) {
        const files = (await prisma.spFile.findMany({ where: { refType: 'sp_order_spec', refId: stray.id }, select: { pathToken: true } })) as { pathToken: string }[];
        for (const file of files) await deleteStoredFile(file.pathToken);
        await prisma.spFile.deleteMany({ where: { refType: 'sp_order_spec', refId: stray.id } });
        await prisma.spOrderSpec.deleteMany({ where: { id: stray.id, mbId: null } });
        await prisma.spQuote.deleteMany({ where: { id: stray.quoteId } });
      }
      // 이 실행의 BOM 파일로 만든 서비스 계정 견적(원본) — 해시로 찾는다.
      const sources = (await prisma.spBomQuote.findMany({ where: { mbId: SERVICE_MB_ID, contentHash: BOM_SHA }, select: { id: true } })) as { id: bigint }[];
      for (const source of sources) {
        const files = (await prisma.spFile.findMany({ where: { refType: 'sp_bom_quote', refId: source.id }, select: { pathToken: true } })) as { pathToken: string }[];
        for (const file of files) await deleteStoredFile(file.pathToken);
        await prisma.spFile.deleteMany({ where: { refType: 'sp_bom_quote', refId: source.id } });
        await prisma.spBomQuote.deleteMany({ where: { id: source.id, mbId: SERVICE_MB_ID } });
      }
      const quotes = (await prisma.spSmtQuote.findMany({ where: { orderId: { startsWith: PREFIX } }, select: { id: true } })) as { id: bigint }[];
      const stored = (await prisma.spFile.findMany({ where: { refType: 'sp_smt_quote', refId: { in: quotes.map((quote) => quote.id) } }, select: { id: true, pathToken: true } })) as { id: bigint; pathToken: string }[];
      for (const file of stored) await deleteStoredFile(file.pathToken);
      if (stored.length > 0) await prisma.spFile.deleteMany({ where: { id: { in: stored.map((file) => file.id) } } });
      await prisma.spSmtOrder.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
      await prisma.spSmtReceiveLog.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  }, 120_000);

  test('받은 직후 — 부품 파트는 이어지지 않고, 만들 수 있다고 알린다', async () => {
    expect(await partsPart(ORDER)).toMatchObject({ refId: null, creatable: false, blockReason: 'NO_BOM_QUOTE' });
    const state = await build(ORDER);
    expect(state.state).toBe('idle');
    expect(state.bomQuoteId).toBeNull();
    expect(state.message).toContain('새로 만듭니다');
  });

  test('화면 — 「이행」 카드의 [BOM 견적 만들기]를 누르면 만들어 잇고, 그 줄이 BOM Case 로 바뀐다', async () => {
    const { page } = session;
    await gotoApp(page, `/admin/smt/quotes/${String((await rowIds(ORDER)).quote)}`);
    const row = page.getByTestId('smt-part-parts');
    await row.waitFor();
    expect((await row.getByTestId('smt-part-reason').innerText()).trim()).toBe('견적서의 부품 견적(BOM)을 찾을 수 없습니다');
    const button = row.getByTestId('smt-bom-build');
    await button.waitFor();
    expect((await button.innerText()).trim()).toBe('BOM 견적 만들기');
    await snap(page, 'smt-bom-build-before');

    await button.click();
    await row.getByText('만드는 중').first().waitFor({ timeout: 15_000 });
    await snap(page, 'smt-bom-build-running');
    // 분석 → 시트 계산 → 공급사 확인 → 수량 → 부품 Case. 공급사 조회가 나가므로 넉넉히 기다린다.
    await row.getByText(/BOM Case #\d+/).waitFor({ timeout: 600_000 });
    expect(await row.getByTestId('smt-bom-build').count()).toBe(0);
    await snap(page, 'smt-bom-build-linked');
  }, 660_000);

  test('만든 견적 — 견적서의 수량으로 맞춘 이 환경의 서비스 계정 견적이고, 부품 Case 는 그 복제본이다', async () => {
    expect((await build(ORDER)).state).toBe('linked');
    const prisma = getPrisma();
    const sources = (await prisma.spBomQuote.findMany({
      where: { mbId: SERVICE_MB_ID, contentHash: BOM_SHA },
      select: { id: true, status: true, buildStatus: true, enrichStatus: true, setQty: true, spareQty: true, procurementMode: true, _count: { select: { items: true } } },
    })) as { id: bigint; status: string; buildStatus: string; enrichStatus: string; setQty: number; spareQty: number; procurementMode: string; _count: { items: number } }[];
    expect(sources).toHaveLength(1);
    const source = sources[0];
    if (source === undefined) throw new Error('원본 BOM 견적이 없습니다');
    sourceBomId = String(source.id);
    // 견본 견적서의 부품 블록 수량(source_qty)은 5세트다.
    expect(source).toMatchObject({ status: 'draft', buildStatus: 'ready', setQty: 5, spareQty: 0, procurementMode: 'sample', _count: { items: 2 } });
    expect(source.enrichStatus).not.toBe('searching');

    const part = await partsPart(ORDER);
    expect(part.refId).not.toBeNull();
    const clone = (await prisma.spBomQuote.findUnique({
      where: { id: BigInt(part.refId ?? 0) },
      select: { mbId: true, status: true, setQty: true, adminMemo: true, _count: { select: { items: true } } },
    })) as { mbId: string; status: string; setQty: number; adminMemo: string | null; _count: { items: number } };
    expect(clone).toMatchObject({ mbId: 'smt-order', status: 'requested', setQty: 5, _count: { items: 2 } });
    expect(clone.adminMemo).toContain(`#${sourceBomId}`);
  });

  test('같은 BOM 파일의 다른 의뢰 — 새로 만들지 않고 그 견적을 쓴다', async () => {
    await sendQuote(ORDER_AGAIN);
    const before = await build(ORDER_AGAIN);
    expect(before).toMatchObject({ state: 'idle', bomQuoteId: sourceBomId });
    expect(before.message).toContain(`#${sourceBomId}`);

    expect((await build(ORDER_AGAIN, 'POST')).state).toMatch(/^(running|linked)$/);
    await expect.poll(async () => (await build(ORDER_AGAIN)).state, { timeout: 60_000, interval: 1_000 }).toBe('linked');
    expect((await partsPart(ORDER_AGAIN)).refId).not.toBeNull();
    const sources = await getPrisma().spBomQuote.count({ where: { mbId: SERVICE_MB_ID, contentHash: BOM_SHA } });
    expect(sources).toBe(1);
  }, 120_000);
});
