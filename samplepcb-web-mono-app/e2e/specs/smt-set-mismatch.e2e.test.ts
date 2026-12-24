// 부품이 다른 세트 수로 계산돼 온 견적서 (docs/SMARTSMT_INTEGRATION.md §29)
//
// 고객이 smteyes 에서 수량을 바꾼 직후에 견적을 요청하면, 견적서의 부품 블록이 바꾸기 전 세트 수로 계산돼 온다(QTY_MISMATCH, 12-24 실측 #175).
// 무엇을 지키는가:
//   ① 처음 견적 — 부품 진행 건의 세트 수는 견적의 세트 수다
//   ② 수량을 바꾼 직후의 견적 — 손대지 않은 진행 건은 견적의 세트 수로 다시 만들어진다. 줄의 수량(옛 세트 수)을 쓰지 않고,
//      한 자리만 미실장인 줄(nc_refs)은 그 자리를 빼고, 재고가 모자란 부품은 가격을 비운다
//   ③ 손댄 진행 건은 그대로 두되, BOM 확정과 SMT 확정을 모두 막고 까닭을 말한다. 화면에 띠가 서고 확정 단추가 잠긴다
//   ④ [다시 만들기]로 맞추면 띠가 사라지고 확정된다. 「NC」 상세가 한 자리만 미실장인 것까지 센다
//
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-set-mismatch
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { API_URL, RUN, api, apiDir, cleanupSmtPartCases, closeBrowser, confirmSmtBomPart, disconnectPrisma, getPrisma, gotoApp, newSession, priceSmtPcbPart, requireCustomerCreds, signJwt, smtPartRefs, snap, type E2eSession } from '../helpers';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../../apps/api/src/lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

function readApiEnv(key: string): string | null {
  const text = readFileSync(join(apiDir, '.env'), 'utf8');
  const value = new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  return value === '' ? null : value;
}

const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER = `${PREFIX}SET`;
const TITLE = `E2E-세트수-${RUN_TAG}`;
const SERVICE_MB_ID = process.env.SVC_BOM_MB_ID ?? readApiEnv('SVC_BOM_MB_ID') ?? 'apibot';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
const admin = (): string => signJwt(ADMIN);
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};

/** 한 세트의 부품 — 자리 · 미실장 자리 · 단가 · 재고. C2 는 고객이 미실장으로 바꾼 자리다. */
const PARTS = [
  { refs: ['R1', 'R2'], nc: [] as string[], price: 10, stock: 5000 },
  { refs: ['C1', 'C2'], nc: ['C2'], price: 20, stock: 5000 },
  { refs: ['U1'], nc: [] as string[], price: 1000, stock: 50 },
];
const REVIEW = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '' };

interface Detail {
  parts: { kind: string; refId: number | null; stale: boolean }[];
  trackPrices: { kind: string; state: string; amount: number | null; setMismatch: { caseSets: number; quoteSets: number } | null }[];
  review: { status: string; blockAmounts: Record<string, number> } | null;
}

describe.skipIf(!RUN)('부품이 다른 세트 수로 계산돼 온 견적서', () => {
  let session: E2eSession;
  let secret = '';
  let owner = '';
  let bomFixtureId = 0n;
  let quoteSeq = 0;

  const latestQuoteRowId = async (): Promise<string> => {
    const row = (await getPrisma().spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { latestQuoteId: true } })) as { latestQuoteId: bigint };
    return String(row.latestQuoteId);
  };
  const detail = async (): Promise<Detail> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/quotes/${await latestQuoteRowId()}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: Detail }).data;
  };
  const partsOf = async () => {
    const now = await detail();
    return { part: now.parts.find((row) => row.kind === 'parts'), track: now.trackPrices.find((row) => row.kind === 'parts') };
  };
  const caseOf = async () =>
    (await getPrisma().spBomQuote.findUnique({
      where: { id: (await smtPartRefs(ORDER)).get('parts') ?? 0n },
      select: { id: true, setQty: true, spareQty: true, itemsTotal: true, items: { orderBy: { rowIdx: 'asc' }, select: { bomQty: true, orderQty: true, lineTotalKrw: true } } },
    })) as { id: bigint; setQty: number; spareQty: number; itemsTotal: number; items: { bomQty: number; orderQty: number; lineTotalKrw: unknown }[] };
  const confirm = async () => api(admin(), 'PUT', `/api/admin/smt/quotes/${await latestQuoteRowId()}/review`, { ...REVIEW, confirm: true });

  /** SmartSMT 처럼 견적서를 보낸다 — sets 세트를 조립하는데 부품은 partSets 세트로 계산했다. */
  const sendQuote = async (sets: number, partSets: number): Promise<void> => {
    quoteSeq += 1;
    const quoteId = `Q-E2E-${RUN_TAG}-SET-${String(quoteSeq)}`;
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({ review: true, orderId: ORDER, quoteId, ownerMbId: owner, ownerName: 'E2E 고객', files, partsQuoteRef: String(bomFixtureId) }) as {
      envelope_version: string;
      header: { title?: string; quantities: Record<string, unknown> };
      quote: { quantity: number; integrated: { blocks: (Record<string, unknown> & { block: string })[] } };
    };
    envelope.envelope_version = '19';
    envelope.header.title = TITLE;
    envelope.header.quantities = { ...envelope.header.quantities, make_set_qty: sets, total_set_qty: sets };
    envelope.quote.quantity = sets;
    const block = envelope.quote.integrated.blocks.find((row) => row.block === 'PARTS');
    if (block === undefined) throw new Error('견본 견적서에 부품 블록이 없습니다');
    const lines = PARTS.map((part, index) => {
      const qty = (part.refs.length - part.nc.length) * partSets;
      return { row_idx: index, refs: part.refs, nc_refs: part.nc, name: `P${String(index)}`, mpn: `P${String(index)}`, spec: '', mount: 'SMT', supply: 'TURNKEY', match: 'MATCHED', qty, unit_price: part.price, amount: qty * part.price };
    });
    const amount = lines.reduce((sum, line) => sum + line.amount, 0);
    Object.assign(block, {
      source_qty: partSets, amount, reason: sets === partSets ? 'QTY_UNVERIFIED' : 'QTY_MISMATCH',
      detail: { items_total_krw: amount, management_fee_krw: 0, shipping_fee_krw: 0, lines, ...(sets === partSets ? {} : { qty_mismatch: { assembled_qty: sets, source_qty: partSets } }) },
    });
    const { boundary, body } = buildSampleMultipart(envelope as unknown as Record<string, unknown>, files, { quoteId, orderId: ORDER });
    const sent = await fetch(`${API_URL}/api/smartsmt/quotes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF })}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: new Uint8Array(body),
    });
    expect(sent.status, await sent.text()).toBe(200);
  };

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    owner = requireCustomerCreds().id;
    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    // smteyes 가 만든 BOM 견적 — 고객이 수량을 바꿔도 이 시험 동안은 5세트에 머문다(재계산이 견적 요청보다 늦은 상황).
    const bom = (await getPrisma().spBomQuote.create({
      data: {
        mbId: SERVICE_MB_ID, title: `E2E-SMT-SET-${RUN_TAG}`, fileName: 'bom.xlsx', sourceKind: 'upload', status: 'draft', buildStatus: 'ready', enrichStatus: 'done',
        procurementMode: 'sample', setQty: 5, spareQty: 0, itemsTotal: 5300, shippingFee: 0, managementFee: 0, finalTotal: 5300, uncostedCount: 0,
        sheets: { create: [{ sheetIndex: 0, sheetName: 'S0', status: 'parsed', componentCount: PARTS.length, selected: true }] },
        items: {
          create: PARTS.map((part, rowIdx) => ({
            rowIdx, mpn: `P${String(rowIdx)}`, bomQty: part.refs.length, orderQty: part.refs.length * 5, matchStatus: 'auto', selectionSource: 'auto',
            selectedOffer: {
              offerKey: `ok2:e2e-set-${String(rowIdx)}`, supplier: 'digikey', supplierSku: `P${String(rowIdx)}-ND`, packaging: 'Cut Tape', breakQty: 1, unitPrice: part.price, currency: 'KRW',
              unitPriceKrw: part.price, moq: 1, orderMultiple: null, stock: part.stock, priceBreaks: [{ qty: 1, price: part.price }], fetchedAt: '2026-12-24T00:00:00.000Z', pinned: false,
            },
            lineTotalKrw: part.refs.length * 5 * part.price, sourceRow: { referenceDesignators: part.refs, inputPartNumber: `P${String(rowIdx)}` }, sourceSheetIndex: 0, sourceSheetName: 'S0',
          })),
        },
      },
      select: { id: true },
    })) as { id: bigint };
    bomFixtureId = bom.id;
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      await prisma.spBomQuote.deleteMany({ where: { mbId: 'smt-order', title: `[SMT] ${TITLE}` } });
      if (bomFixtureId !== 0n) await prisma.spBomQuote.deleteMany({ where: { id: bomFixtureId, mbId: SERVICE_MB_ID } });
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
  });

  test('① 처음 견적 — 부품 진행 건의 세트 수는 견적의 세트 수다. 한 자리만 미실장인 줄은 그 자리를 뺀다', async () => {
    await sendQuote(5, 5);
    const made = await caseOf();
    expect(made).toMatchObject({ setQty: 5, spareQty: 0 });
    expect(made.items.map((item) => [item.bomQty, item.orderQty])).toEqual([[2, 10], [1, 5], [1, 5]]);
    expect(await partsOf()).toMatchObject({ part: { stale: false }, track: { state: 'pending', setMismatch: null } });
  });

  test('② 수량을 바꾼 직후의 견적 — 손대지 않은 진행 건은 견적의 세트 수로 다시 만든다. 재고가 모자라면 가격을 비운다', async () => {
    const before = await caseOf();
    await sendQuote(100, 5);
    const made = await caseOf();
    expect(made.id).not.toBe(before.id);
    expect(made).toMatchObject({ setQty: 100, itemsTotal: 4000 }); // 200 × 10 + 100 × 20, U1 은 재고 50 이라 가격 없음
    expect(made.items.map((item) => [item.bomQty, item.orderQty, item.lineTotalKrw === null])).toEqual([[2, 200, false], [1, 100, false], [1, 100, true]]);
    expect(await partsOf()).toMatchObject({ part: { stale: false }, track: { setMismatch: null } });
  });

  test('③ 손댄 진행 건 — 그대로 두고 BOM 확정과 SMT 확정을 막는다. 화면이 까닭을 말하고 확정 단추를 잠근다', async () => {
    const touched = await caseOf();
    const started = await api(admin(), 'PATCH', `/api/admin/bom-quotes/${String(touched.id)}`, { status: 'reviewing' });
    expect(started.status, JSON.stringify(started.json)).toBe(200);
    await sendQuote(101, 100);
    expect((await caseOf()).id).toBe(touched.id);
    expect(await partsOf()).toMatchObject({ part: { stale: true }, track: { state: 'pending', amount: null, setMismatch: { caseSets: 100, quoteSets: 101 } } });

    const answered = await api(admin(), 'POST', `/api/admin/bom-quotes/${String(touched.id)}/complete`, { confirmedTotal: 4000, sendEmail: false });
    expect([answered.status, (answered.json as { error: string }).error]).toEqual([409, 'SMT_SET_MISMATCH']);
    await priceSmtPcbPart(admin(), ORDER);
    const refused = await confirm();
    expect([refused.status, (refused.json as { error: string }).error]).toEqual([409, 'SMT_SET_MISMATCH']);
    expect((refused.json as { message: string }).message).toMatch(/100세트.*101세트/);

    const page = session.page;
    await gotoApp(page, `/admin/smt/quotes/${await latestQuoteRowId()}`);
    const notice = page.getByTestId('smt-panel-set-mismatch');
    await notice.waitFor();
    expect(await notice.innerText()).toMatch(/100세트.*101세트/);
    expect(await page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    expect((await page.getByTestId('smt-track-parts').getByTestId('smt-track-text').innerText()).trim()).toContain('100세트 기준');
    await snap(page, 'smt-set-mismatch-blocked');
  });

  test('④ 다시 만들기로 맞추면 확정된다 — 「NC」 상세는 한 자리만 미실장인 것까지 센다', async () => {
    const page = session.page;
    // 가격을 비운 부품은 담당자가 확인해야 BOM 을 확정할 수 있다 — 여기서는 원본의 재고가 채워진 것으로 한다.
    const u1 = (await getPrisma().spBomQuoteItem.findFirst({ where: { quoteId: bomFixtureId, rowIdx: 2 }, select: { id: true, selectedOffer: true } })) as { id: bigint; selectedOffer: Record<string, unknown> };
    await getPrisma().spBomQuoteItem.update({ where: { id: u1.id }, data: { selectedOffer: { ...u1.selectedOffer, stock: 5000 } } });
    await page.getByTestId('smt-part-recreate').click();
    await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: '다시 만들기' }).click();
    await page.getByTestId('smt-panel-set-mismatch').waitFor({ state: 'detached' });
    expect(await caseOf()).toMatchObject({ setQty: 101 });
    expect(await partsOf()).toMatchObject({ part: { stale: false }, track: { setMismatch: null } });

    await page.getByTestId('smt-nc').waitFor();
    expect((await page.getByTestId('smt-nc').innerText()).replace(/\s+/g, ' ')).toContain('1줄 · 1개');
    await snap(page, 'smt-set-mismatch-matched');

    await confirmSmtBomPart(admin(), ORDER, 4_040);
    const done = await confirm();
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    expect((await detail()).review).toMatchObject({ status: 'confirmed', blockAmounts: { PARTS: 4_040 } });
  });
});
