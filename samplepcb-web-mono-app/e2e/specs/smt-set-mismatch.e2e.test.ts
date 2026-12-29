// 부품이 다른 세트 수로 계산돼 온 견적서 (docs/SMARTSMT_INTEGRATION.md §29)
//
// 고객이 smteyes 에서 수량을 바꾼 직후에 견적을 요청하면, 견적서의 부품 블록이 바꾸기 전 세트 수로 계산돼 온다(QTY_MISMATCH, 12-24 실측 #175).
// 무엇을 지키는가:
//   ① 처음 견적 — 부품 진행 건의 세트 수는 견적의 세트 수다
//   ② 수량을 바꾼 직후의 견적 — 손대지 않은 진행 건은 견적의 세트 수로 다시 만들어진다. 줄의 수량(옛 세트 수)을 쓰지 않고,
//      한 자리만 미실장인 줄(nc_refs)은 그 자리를 빼고, 재고가 모자란 부품은 가격을 비운다
//   ③ 손댄 진행 건은 그대로 두되, BOM 확정과 SMT 확정을 모두 막고 까닭을 말한다. 화면에 띠가 서고 확정 단추가 잠긴다
//   ④ [다시 만들기]로 맞추면 띠가 사라지고 확정된다. 「NC」 상세가 한 자리만 미실장인 것까지 센다.
//      고객에게 가는 확정 견적서의 부품 줄도 다시 센 수량 · 금액이다 — 줄 합계가 부품 금액과 같다(§29.4)
//   ⑤ 장바구니에 담았다가 뺀 뒤, ⑥ 주문을 취소한 뒤에 온 새 견적도 세트 수를 견준다 — 담은 표시가 남아 검사를 건너뛰지 않는다
//   ⑦ 세트 수는 같고 PCB 사양 · 부품이 바뀐 새 견적 — 옛 진행 건의 확정가로는 확정되지 않는다(§29.5)
//   ⑧ 담당자가 진행 건에 부품을 더하면 — 고객 줄 합계와의 차이를 알리고, 고객 안내 글을 적어야 확정된다(§29.5)
//   ⑨ 평소 길이 아닌 때(§29.6) — 다시 만들기가 실패하면 옛 진행 건이 그대로 남는다 · 앞 견적에 이어진 채인 진행 건은 확정할 때 잇고, 화면도 그 값을 읽는다(§29.7) ·
//      자리(REF)가 다르면 [다시 만들기]가 보인다 · 줄 번호가 없는 옛 견적서도 차이가 있으면 안내 글이 필요하다
//   ⑩ 겹치는 일(§29.9) — 오래 열어 둔 화면의 [다시 만들기]는 다른 담당자가 새로 만들어 확정한 진행 건을 지우지 못한다 ·
//      고객이 담아 둔 의뢰는 다시 만들지 못한다 · 확정을 푸는 도중의 결제는 다 풀릴 때까지 기다린다
//
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-set-mismatch
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { API_URL, RUN, api, apiDir, askSmtOrder, cleanupSmtPartCases, closeBrowser, confirmSmtBomPart, disconnectPrisma, getPrisma, gotoApp, newSession, priceSmtPcbPart, requireCustomerCreds, signJwt, smtPartRefs, snap, type E2eSession } from '../helpers';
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
const SMT_ANCHOR_ITEM = 'sp-smt-assy';
const REVIEW = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '' };

interface Detail {
  parts: { kind: string; refId: number | null; quoteRowId: number | null; stale: boolean }[];
  trackPrices: { kind: string; state: string; amount: number | null; setMismatch: { caseSets: number; quoteSets: number } | null }[];
  review: { status: string; blockAmounts: Record<string, number> } | null;
}

interface SentEnvelope {
  envelope_version: string;
  header: { title?: string; quantities: Record<string, unknown>; user_edits: { pcb_spec_inputs?: Record<string, unknown> } };
  quote: { quantity: number; integrated: { blocks: (Record<string, unknown> & { block: string })[] } };
}
interface CustomerParts {
  block: string;
  amount: number;
  source_qty: number;
  display_only_unit_price: number;
  detail: { items_total_krw: number; qty_mismatch?: unknown; lines: { row_idx: number; qty: number; unit_price: number | null; amount: number | null }[] };
  paths: string[];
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
  /** SmartSMT 가 읽어 가는 확정 견적서의 부품 블록 — 고객이 보는 것. */
  const customerParts = async (): Promise<CustomerParts> => {
    const token = signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
    const res = await fetch(`${API_URL}/api/smartsmt/orders/${encodeURIComponent(ORDER)}?owner=${encodeURIComponent(owner)}`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as { data: { confirmed_envelope: { quote: { integrated: { blocks: CustomerParts[] } }; staff_edits: { path: string }[] } } };
    const block = data.confirmed_envelope.quote.integrated.blocks.find((row) => row.block === 'PARTS');
    if (block === undefined) throw new Error('확정 견적서에 부품 블록이 없습니다');
    return { ...block, paths: data.confirmed_envelope.staff_edits.map((edit) => edit.path) };
  };
  const orderRow = async () =>
    (await getPrisma().spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { id: true, ctId: true, orderedQuoteId: true, latestQuoteId: true } })) as {
      id: bigint; ctId: number | null; orderedQuoteId: bigint | null; latestQuoteId: bigint;
    };
  /** 고객이 확정한 의뢰를 장바구니에 담는다 — 카트 줄 번호. */
  const putInCart = async (): Promise<number> => {
    const placed = await api(signJwt({ mbId: owner, cartId: `7${String(Date.now())}` }), 'POST', '/api/smt/orders/order', { orderIds: [ORDER] });
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);
    const { ctId, orderedQuoteId, latestQuoteId } = await orderRow();
    expect(ctId).toBeGreaterThan(0);
    expect(orderedQuoteId).toBe(latestQuoteId);
    return ctId ?? 0;
  };
  /** 새 견적의 세트 수가 진행 건과 다르다고 알리고 확정을 막는가. 담은 표시도 지워졌는가. */
  const expectBlocked = async (caseSets: number, quoteSets: number): Promise<void> => {
    expect(await orderRow()).toMatchObject({ orderedQuoteId: null });
    expect(await partsOf()).toMatchObject({ part: { stale: true }, track: { state: 'pending', amount: null, setMismatch: { caseSets, quoteSets } } });
    const refused = await confirm();
    expect([refused.status, (refused.json as { error: string }).error]).toEqual([409, 'SMT_SET_MISMATCH']);
  };
  const saveDraft = async (): Promise<void> => {
    const saved = await api(admin(), 'PUT', `/api/admin/smt/quotes/${await latestQuoteRowId()}/review`, { ...REVIEW, confirm: false });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  };
  const openPartLines = async (page: E2eSession['page']): Promise<void> => {
    await page.getByTestId('smt-panel-sheet').click();
    await page.getByTestId('smt-parts-toggle').click();
    await page.getByTestId('smt-part-lines').waitFor();
  };
  /** 화면의 [다시 만들기]처럼 — 본 진행 건과 견적을 함께 보낸다(§29.9). */
  const recreate = async (kind: string) => {
    const part = (await detail()).parts.find((row) => row.kind === kind);
    return api(admin(), 'POST', `/api/admin/smt/orders/${String((await orderRow()).id)}/parts`, { kind, recreate: true, seen: { refId: part?.refId, quoteRowId: part?.quoteRowId } });
  };
  /** 진행 건을 지금 견적에 맞춘다 — 손대지 않아 저절로 다시 만들어진 것은 그대로다. */
  const matchPart = async (kind: string): Promise<void> => {
    if ((await detail()).parts.find((row) => row.kind === kind)?.stale !== true) return;
    const remade = await recreate(kind);
    expect(remade.status, JSON.stringify(remade.json)).toBe(200);
  };
  /** 손댄 부품 진행 건을 버리고 새로 만든다 — 지금 견적에 맞는 진행 건은 다시 만들 수 없어(§29.9), BOM 에서 지운 것처럼 하고 만든다. */
  const freshParts = async (): Promise<void> => {
    await getPrisma().spBomQuote.delete({ where: { id: (await caseOf()).id } });
    const made = await api(admin(), 'POST', `/api/admin/smt/orders/${String((await orderRow()).id)}/parts`, { kind: 'parts' });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
  };
  const numberIn = (text: string): number => Number(text.replace(/[^\d]/g, ''));
  const confirm = async () => api(admin(), 'PUT', `/api/admin/smt/quotes/${await latestQuoteRowId()}/review`, { ...REVIEW, confirm: true });

  /** SmartSMT 처럼 견적서를 보낸다 — sets 세트를 조립하는데 부품은 partSets 세트로 계산했다. */
  const sendQuote = async (sets: number, partSets: number, edit?: (envelope: SentEnvelope, lines: Record<string, unknown>[]) => void): Promise<void> => {
    quoteSeq += 1;
    const quoteId = `Q-E2E-${RUN_TAG}-SET-${String(quoteSeq)}`;
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({ review: true, orderId: ORDER, quoteId, ownerMbId: owner, ownerName: 'E2E 고객', files, partsQuoteRef: String(bomFixtureId) }) as unknown as SentEnvelope;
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
    edit?.(envelope, lines);
    const amount = lines.reduce((sum, line) => sum + line.amount, 0);
    Object.assign(block, {
      source_qty: partSets, amount, reason: sets === partSets ? 'QTY_UNVERIFIED' : 'QTY_MISMATCH',
      detail: { items_total_krw: amount, management_fee_krw: 0, shipping_fee_krw: 0, lines, ...(sets === partSets ? {} : { qty_mismatch: { assembled_qty: sets, source_qty: partSets } }) },
    });
    const { boundary, body } = buildSampleMultipart(envelope as unknown as Record<string, unknown>, files, { quoteId, orderId: ORDER });
    // SmartSMT 처럼 보내기 직전에 의뢰를 읽는다 — 확정한 의뢰의 새 견적은 그래야 받는다(§33.1).
    await askSmtOrder(secret, ORDER, owner);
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
      // 담았던 카트 줄 — 앵커 상품의 이 의뢰 것(io_id smt-<의뢰 행 번호>)만 지운다.
      const mine = (await prisma.spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { id: true } })) as { id: bigint } | null;
      if (mine !== null) {
        await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, SMT_ANCHOR_ITEM, `smt-${String(mine.id)}`);
        await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, SMT_ANCHOR_ITEM, `smt-${String(mine.id)}`);
      }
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

    // 202 × 10 + 101 × 20 + 101 × 1,000
    await confirmSmtBomPart(admin(), ORDER, 105_040);
    const done = await confirm();
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    expect((await detail()).review).toMatchObject({ status: 'confirmed', blockAmounts: { PARTS: 105_040 } });

    // 고객이 보는 확정 견적서 — 받은 줄은 100세트 기준(200 · 100 · 100개)이었다.
    const sent = await customerParts();
    expect(sent.detail.lines.map((line) => [line.qty, line.unit_price, line.amount])).toEqual([[202, 10, 2_020], [101, 20, 2_020], [101, 1000, 101_000]]);
    expect(sent).toMatchObject({ amount: 105_040, source_qty: 101, display_only_unit_price: 1_040, detail: { items_total_krw: 105_040 } });
    expect(sent.detail.lines.reduce((sum, line) => sum + (line.amount ?? 0), 0)).toBe(sent.amount);
    expect(sent.detail).not.toHaveProperty('qty_mismatch');
    // 담당자가 줄을 고친 것이 아니다 — 부품 금액만 고친 칸으로 알린다.
    expect(sent.paths.filter((path) => path.endsWith('.qty') || path.endsWith('.unit_price'))).toEqual([]);

    // 관리자가 보는 부품 줄도 같은 값이다 — 스마트 BOM 진행 건이 정하는 견적이라 여기서는 고치지 못한다(§29.5).
    await gotoApp(page, `/admin/smt/quotes/${await latestQuoteRowId()}`);
    await openPartLines(page);
    for (const [index, line] of sent.detail.lines.entries()) {
      expect(numberIn(await page.getByTestId(`smt-part-qty-${String(index)}`).innerText())).toBe(line.qty);
      expect(numberIn(await page.getByTestId(`smt-part-amount-${String(index)}`).innerText())).toBe(line.amount);
    }
    expect(await page.getByTestId('smt-part-lines').getByRole('textbox').count()).toBe(0);
    expect(numberIn((await page.getByTestId('smt-parts-summary').innerText()).split('줄의 합')[1] ?? '')).toBe(105_040);
    await snap(page, 'smt-set-mismatch-preview');
  });

  test('⑤ 장바구니에 담았다가 뺀 뒤에 온 새 견적 — 세트 수를 견주고 확정을 막는다', async () => {
    const ctId = await putInCart();
    // 고객이 장바구니에서 지운다 — 영카트가 줄을 지울 뿐 우리 쪽 표시(ctId · orderedQuoteId)는 남는다.
    await getPrisma().$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE ct_id = ? AND it_id = ?`, ctId, SMT_ANCHOR_ITEM);
    await sendQuote(201, 101);
    await expectBlocked(101, 201);
  });

  test('⑥ 주문을 취소한 뒤에 온 새 견적 — 세트 수를 견주고 확정을 막는다', async () => {
    await matchPart('parts');
    expect(await caseOf()).toMatchObject({ setQty: 201 });
    await confirmSmtBomPart(admin(), ORDER, 209_040);
    const done = await confirm();
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    const ctId = await putInCart();
    await getPrisma().$executeRawUnsafe(`UPDATE g5_shop_cart SET ct_status = '취소' WHERE ct_id = ? AND it_id = ?`, ctId, SMT_ANCHOR_ITEM);
    await sendQuote(301, 201);
    await expectBlocked(201, 301);
  });

  test('⑦ 세트 수는 같고 PCB 사양 · 부품이 바뀐 새 견적 — 옛 진행 건의 확정가로는 확정되지 않는다', async () => {
    const page = session.page;
    await matchPart('parts');
    await confirmSmtBomPart(admin(), ORDER, (await caseOf()).itemsTotal);
    expect((await confirm()).status).toBe(200);

    // U1 이 다른 부품으로, PCB 는 다른 층수로. 둘 다 이미 값을 확정한 진행 건이라 저절로 다시 만들지 않는다.
    const layers = '6';
    await sendQuote(301, 301, (envelope, lines) => {
      Object.assign(lines[2] ?? {}, { mpn: 'U1-NEW', name: 'U1-NEW', unit_price: 3000, amount: 301 * 3000 });
      const spec = envelope.header.user_edits.pcb_spec_inputs;
      if (spec === undefined) throw new Error('견본 견적서에 PCB 사양이 없습니다');
      expect(String(spec.layers)).not.toBe(layers);
      spec.layers = layers;
    });
    const now = await detail();
    expect(now.parts.filter((part) => part.stale).map((part) => part.kind)).toEqual(['pcb', 'parts']);
    expect(now.trackPrices.filter((price) => price.kind !== 'stencil').map((price) => price.state)).toEqual(['confirmed', 'confirmed']);
    const refused = await confirm();
    expect([refused.status, (refused.json as { error: string }).error]).toEqual([409, 'SMT_CASE_STALE']);

    await saveDraft();
    await gotoApp(page, `/admin/smt/quotes/${await latestQuoteRowId()}`);
    const notice = page.getByTestId('smt-panel-stale');
    await notice.waitFor();
    expect(await notice.innerText()).toMatch(/PCB.*부품.*다시 만들기/);
    expect(await page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    expect(await page.getByTestId('smt-track-pcb').getByTestId('smt-track-state').innerText()).toContain('새 견적과 다름');
    await snap(page, 'smt-stale-blocked');

    // 맞추면 풀린다 — 확정가가 지워졌으니 다시 정한다.
    await matchPart('pcb');
    await matchPart('parts');
    await priceSmtPcbPart(admin(), ORDER);
    await confirmSmtBomPart(admin(), ORDER, (await caseOf()).itemsTotal);
    await page.reload();
    await page.getByTestId('smt-panel-confirm').waitFor();
    await expect.poll(() => page.getByTestId('smt-panel-confirm').isDisabled()).toBe(false);
    expect(await page.getByTestId('smt-panel-stale').count()).toBe(0);
    expect((await confirm()).status).toBe(200);
  });

  test('⑧ 담당자가 부품을 더한 진행 건 — 고객 줄 합계와의 차이를 알리고, 안내 글을 적어야 확정된다', async () => {
    const page = session.page;
    const prisma = getPrisma();
    await freshParts();
    const made = await caseOf();
    expect((await api(admin(), 'PATCH', `/api/admin/bom-quotes/${String(made.id)}`, { status: 'reviewing' })).status).toBe(200);
    // 카탈로그의 부품 하나를 세트마다 두 개씩 더한다.
    const catalog = (await prisma.spPart.findFirst({ where: { offers: { some: { stock: { gt: 100_000 }, priceBreaks: { some: {} } } } }, select: { id: true } })) as { id: bigint } | null;
    if (catalog === null) throw new Error('로컬 부품 카탈로그에 재고 있는 부품이 없습니다');
    const { updatedAt } = (await prisma.spBomQuote.findUnique({ where: { id: made.id }, select: { updatedAt: true } })) as { updatedAt: Date };
    const added = await api(admin(), 'POST', `/api/admin/bom-quotes/${String(made.id)}/items`, { partId: String(catalog.id), offer: null, bomQty: 2, expectedQuoteUpdatedAt: updatedAt.toISOString(), force: false });
    expect(added.status, JSON.stringify(added.json)).toBe(200);
    const total = (await caseOf()).itemsTotal;
    const extra = total - made.itemsTotal;
    expect(extra).toBeGreaterThan(0);
    const completed = await api(admin(), 'POST', `/api/admin/bom-quotes/${String(made.id)}/complete`, { confirmedTotal: total, sendEmail: false });
    expect(completed.status, JSON.stringify(completed.json)).toBe(200);

    const refused = await confirm();
    expect([refused.status, (refused.json as { error: string }).error]).toEqual([409, 'PARTS_GAP_NOTE_REQUIRED']);
    expect((refused.json as { message: string }).message).toContain(`${extra.toLocaleString('ko-KR')}원 많습니다`);

    await saveDraft();
    await gotoApp(page, `/admin/smt/quotes/${await latestQuoteRowId()}`);
    await page.getByTestId('smt-panel-parts-gap').waitFor();
    expect(await page.getByTestId('smt-panel-parts-gap').innerText()).toMatch(/더한 부품 1종/);
    expect(await page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    await snap(page, 'smt-parts-gap');
    await page.getByTestId('smt-panel-parts-gap-note').click();
    await page.locator('#smt-review-note').fill('요청하신 커넥터 1종을 부품 금액에 더했습니다.');
    await expect.poll(() => page.getByTestId('smt-panel-confirm').isDisabled()).toBe(false);
    await page.getByTestId('smt-panel-confirm').click();
    await expect.poll(async () => (await detail()).review?.status).toBe('confirmed');
    const sent = await customerParts();
    expect(sent.amount - sent.detail.lines.reduce((sum, line) => sum + (line.amount ?? 0), 0)).toBe(extra);
  });

  test('⑨ 평소 길이 아닌 때 — 다시 만들기 실패 · 이어지지 않은 진행 건 · 다른 자리 · 줄 번호 없는 견적서', async () => {
    const page = session.page;
    const prisma = getPrisma();
    const { id } = await orderRow();
    const partRow = async (kind: string) =>
      (await prisma.spSmtPart.findFirst({ where: { orderRefId: id, kind }, select: { id: true, refId: true, quoteRefId: true } })) as { id: bigint; refId: bigint; quoteRefId: bigint };
    await freshParts();
    await confirmSmtBomPart(admin(), ORDER, (await caseOf()).itemsTotal);
    expect((await confirm()).status).toBe(200);
    // 지금 견적에 맞는 진행 건은 다시 만들지 않는다 — 협력사 견적과 확정가만 잃는다(§29.9).
    const needless = await recreate('pcb');
    expect([needless.status, (needless.json as { error: string }).error]).toEqual([409, 'CHANGED']);
    expect((await detail()).review?.status).toBe('confirmed');

    // ㉮ PCB 층수만 바뀐 새 견적 — 다시 만들다가 제조 파일의 사본을 만들지 못했다. 옛 PCB 진행 건과 확정가가 그대로다.
    await sendQuote(301, 301, (envelope, lines) => {
      Object.assign(lines[2] ?? {}, { mpn: 'U1-NEW', name: 'U1-NEW', unit_price: 3000, amount: 301 * 3000 });
      const spec = envelope.header.user_edits.pcb_spec_inputs;
      if (spec !== undefined) spec.layers = '8';
    });
    expect((await detail()).parts.filter((part) => part.stale).map((part) => part.kind)).toEqual(['pcb']);
    const before = await partRow('pcb');
    const quotes = (await prisma.spSmtQuote.findMany({ where: { orderId: ORDER }, select: { id: true } })) as { id: bigint }[];
    const gerbers = (await prisma.spFile.findMany({ where: { refType: 'sp_smt_quote', refId: { in: quotes.map((quote) => quote.id) }, slot: 'gerber_archive' }, select: { id: true, pathToken: true } })) as { id: bigint; pathToken: string }[];
    expect(gerbers.length).toBeGreaterThan(0);
    for (const file of gerbers) await prisma.spFile.update({ where: { id: file.id }, data: { pathToken: `e2e-missing-${String(file.id)}` } });
    const failed = await recreate('pcb');
    for (const file of gerbers) await prisma.spFile.update({ where: { id: file.id }, data: { pathToken: file.pathToken } });
    expect([failed.status, (failed.json as { error: string }).error]).toEqual([502, 'FILE_COPY_FAILED']);
    expect(await partRow('pcb')).toEqual(before);
    expect((await prisma.spOrderSpec.findUnique({ where: { id: before.refId }, select: { status: true, finalPrice: true } })) as unknown).toMatchObject({ status: 'active', finalPrice: 95_700 });
    // 성공하면 새 진행 건으로 옮기고 옛것은 없어진다.
    expect((await recreate('pcb')).status).toBe(200);
    expect((await partRow('pcb')).refId).not.toBe(before.refId);
    expect(await prisma.spOrderSpec.count({ where: { id: before.refId } })).toBe(0);
    await priceSmtPcbPart(admin(), ORDER);

    // ㉯ 내용이 같은 새 견적인데 진행 건이 앞 견적에 이어진 채다 — 확정할 때 이어져 고객의 줄이 진행 건의 값이 된다.
    const row = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: (await caseOf()).id, rowIdx: 1 }, select: { id: true, orderQty: true, selectedOffer: true } })) as { id: bigint; orderQty: number; selectedOffer: Record<string, unknown> };
    const cheap = await caseOf();
    await prisma.spBomQuoteItem.update({ where: { id: row.id }, data: { selectedOffer: { ...row.selectedOffer, unitPrice: 30, unitPriceKrw: 30 }, lineTotalKrw: row.orderQty * 30 } });
    const total = cheap.itemsTotal + row.orderQty * 10;
    await prisma.spBomQuote.update({ where: { id: cheap.id }, data: { itemsTotal: total, finalTotal: total, confirmedTotal: total } });
    const link = await partRow('parts');
    const older = quotes.map((quote) => quote.id).filter((quoteId) => quoteId !== link.quoteRefId).at(-1);
    const sameAsNow = (await prisma.spSmtQuote.findUnique({ where: { id: link.quoteRefId }, select: { envelope: true } })) as { envelope: string };
    const olderBody = (await prisma.spSmtQuote.findUnique({ where: { id: older ?? 0n }, select: { envelope: true } })) as { envelope: string };
    await prisma.spSmtQuote.update({ where: { id: older ?? 0n }, data: { envelope: sameAsNow.envelope } });
    await prisma.spSmtPart.update({ where: { id: link.id }, data: { quoteRefId: older } });
    // 화면도 진행 건의 값을 읽는다 — 이어지지 않았다고 거짓 차이를 내세워 단추를 잠그지 않는다(§29.7).
    await saveDraft();
    await gotoApp(page, `/admin/smt/quotes/${await latestQuoteRowId()}`);
    await page.getByTestId('smt-panel-confirm').waitFor();
    await expect.poll(() => page.getByTestId('smt-panel-confirm').isDisabled()).toBe(false);
    expect(await page.getByTestId('smt-panel-parts-gap').count()).toBe(0);
    const linked = await confirm();
    await prisma.spSmtQuote.update({ where: { id: older ?? 0n }, data: { envelope: olderBody.envelope } });
    expect(linked.status, JSON.stringify(linked.json)).toBe(200);
    expect((await partRow('parts')).quoteRefId).toBe(link.quoteRefId);
    const sent = await customerParts();
    expect(sent.detail.lines[1]?.unit_price).toBe(30);
    expect(sent.detail.lines.reduce((sum, line) => sum + (line.amount ?? 0), 0)).toBe(sent.amount);

    // ㉰ 자리가 다른 진행 건 — 확정이 막히고, 화면에 배지와 [다시 만들기]가 있다. 단추도 잠긴다.
    const first = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: (await caseOf()).id, rowIdx: 0 }, select: { id: true, sourceRow: true } })) as { id: bigint; sourceRow: Record<string, unknown> };
    await prisma.spBomQuoteItem.update({ where: { id: first.id }, data: { sourceRow: { ...first.sourceRow, referenceDesignators: ['R1', 'R9'] } } });
    const refused = await confirm();
    expect([refused.status, (refused.json as { error: string }).error]).toEqual([409, 'SMT_CASE_STALE']);
    await saveDraft();
    await gotoApp(page, `/admin/smt/quotes/${await latestQuoteRowId()}`);
    await page.getByTestId('smt-panel-stale').waitFor();
    expect(await page.getByTestId('smt-part-recreate').count()).toBe(1);
    expect(await page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    await page.getByTestId('smt-part-recreate').click();
    await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: '다시 만들기' }).click();
    await page.getByTestId('smt-panel-stale').waitFor({ state: 'detached' });

    // ㉱ 줄 번호가 없는 견적서(버전 "14" 이하) — 진행 건의 값을 줄에 싣지 못하지만, 금액이 줄 합계와 다르면 안내 글이 필요하다.
    await sendQuote(5, 5, (_envelope, lines) => {
      for (const line of lines) Reflect.deleteProperty(line, 'row_idx');
    });
    for (const kind of ['pcb', 'parts']) await matchPart(kind);
    await priceSmtPcbPart(admin(), ORDER);
    // 줄 번호가 없으면 미실장 자리도 이을 수 없다 — 원본 BOM 그대로 C2 까지 센다(5,300원).
    expect(await caseOf()).toMatchObject({ itemsTotal: 5_300 });
    await confirmSmtBomPart(admin(), ORDER, 5_200 + 10_100);
    const noted = await confirm();
    expect([noted.status, (noted.json as { error: string }).error]).toEqual([409, 'PARTS_GAP_NOTE_REQUIRED']);
    expect((noted.json as { message: string }).message).toContain('10,100원 많습니다');
  });

  test('⑩ 겹치는 일 — 오래 열어 둔 화면 · 담아 둔 의뢰 · 확정을 푸는 도중의 결제', async () => {
    const page = session.page;
    const prisma = getPrisma();
    const pcbCase = async () => {
      const { refId } = (await prisma.spSmtPart.findFirst({ where: { order: { orderId: ORDER }, kind: 'pcb' }, select: { refId: true } })) as { refId: bigint };
      const spec = (await prisma.spOrderSpec.findUnique({ where: { id: refId }, select: { finalPrice: true } })) as { finalPrice: number | null };
      return { refId, finalPrice: spec.finalPrice };
    };
    const layered = (layers: string) => (envelope: SentEnvelope): void => {
      const spec = envelope.header.user_edits.pcb_spec_inputs;
      if (spec !== undefined) spec.layers = layers;
    };
    await sendQuote(5, 5, layered('6'));
    await matchPart('pcb');
    await freshParts();
    await priceSmtPcbPart(admin(), ORDER);
    await sendQuote(5, 5, layered('8'));

    // ㉮ 담당자 A 가 「새 견적과 다름」 화면을 열어 둔 사이, B 가 다시 만들고 값을 확정해 견적을 보냈다.
    await gotoApp(page, `/admin/smt/quotes/${await latestQuoteRowId()}`);
    await page.getByTestId('smt-part-recreate').waitFor();
    await matchPart('pcb');
    await priceSmtPcbPart(admin(), ORDER);
    await confirmSmtBomPart(admin(), ORDER, (await caseOf()).itemsTotal);
    const sent = await confirm();
    expect(sent.status, JSON.stringify(sent.json)).toBe(200);
    const byB = await pcbCase();
    expect(byB.finalPrice).toBe(95_700);
    // A 의 화면에는 아직 단추가 있다. 누르면 까닭을 말하고, B 의 것은 그대로다. 화면은 새로 읽혀 단추가 사라진다.
    await page.getByTestId('smt-part-recreate').click();
    await page.getByRole('alertdialog').or(page.getByRole('dialog')).getByRole('button', { name: '다시 만들기' }).click();
    await page.getByText('그사이 의뢰가 바뀌어 다시 만들지 않았습니다').waitFor();
    await page.getByTestId('smt-part-recreate').waitFor({ state: 'detached' });
    expect(await pcbCase()).toEqual(byB);
    expect((await detail()).review?.status).toBe('confirmed');

    // ㉯ 고객이 담아 두었다 — 새 견적이 오기 전에는 다르지 않지만, 자리가 어긋난 부품 진행 건이라도 다시 만들지 못한다.
    let ctId = await putInCart();
    const row = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: (await caseOf()).id, rowIdx: 0 }, select: { id: true, sourceRow: true } })) as { id: bigint; sourceRow: Record<string, unknown> };
    await prisma.spBomQuoteItem.update({ where: { id: row.id }, data: { sourceRow: { ...row.sourceRow, referenceDesignators: ['R1', 'R9'] } } });
    const inCart = await recreate('parts');
    await prisma.spBomQuoteItem.update({ where: { id: row.id }, data: { sourceRow: row.sourceRow } });
    expect([inCart.status, (inCart.json as { error: string }).error]).toEqual([409, 'IN_CART']);
    expect((await detail()).review?.status).toBe('confirmed');

    // ㉰ 확정을 푸는 도중에 결제 — 확정 행을 잠가 그 순간에 세워 둔다. 결제(영카트의 카트 UPDATE)는 기다렸다가, 줄이 빠져 0행이 된다.
    const quoteRowId = BigInt(await latestQuoteRowId());
    // 영카트의 문장(orderformupdate.php) 그대로 — 줄 번호가 아니라 장바구니 번호(od_id)로 찾는다. 잠그는 차례가 여기에 달려 있다.
    const bucket = async (): Promise<string> => {
      const rows = (await prisma.$queryRawUnsafe('SELECT CAST(od_id AS CHAR) AS od FROM g5_shop_cart WHERE ct_id = ?', ctId)) as { od: string }[];
      return rows[0]?.od ?? '';
    };
    let cartBucket = await bucket();
    const pay = () => prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET ct_status = '입금' WHERE od_id = ? AND ct_select = '1'`, cartBucket) as Promise<number>;
    const during = async (work: () => Promise<{ status: number }>): Promise<{ status: number; paid: number }> => {
      let working: Promise<{ status: number }> = Promise.resolve({ status: 0 });
      let paying: Promise<number> = Promise.resolve(-1);
      let paidEarly = false;
      await prisma.$transaction(async (tx: typeof prisma) => {
        await tx.$queryRawUnsafe('SELECT id FROM sp_smt_review WHERE quoteRefId = ? FOR UPDATE', quoteRowId);
        working = work();
        await new Promise((resolve) => setTimeout(resolve, 700));
        paying = pay().then((count) => {
          paidEarly = true;
          return count;
        });
        await new Promise((resolve) => setTimeout(resolve, 700));
        expect(paidEarly, '확정을 푸는 동안 결제가 끼어들었다').toBe(false);
      }, { timeout: 20_000 });
      return { status: (await working).status, paid: await paying };
    };
    const reviewPath = `/api/admin/smt/quotes/${String(quoteRowId)}/review`;
    expect(await during(() => api(admin(), 'PUT', reviewPath, { ...REVIEW, confirm: false }))).toEqual({ status: 200, paid: 0 });
    expect(await orderRow()).toMatchObject({ ctId: null });
    expect((await detail()).review?.status).toBe('draft');

    // 먼저 결제됐으면 확정은 풀리지 않는다 — 고객의 확정 견적서도 그대로다.
    expect((await confirm()).status).toBe(200);
    ctId = await putInCart();
    cartBucket = await bucket();
    expect(await pay()).toBe(1);
    const late = await api(admin(), 'PUT', reviewPath, { ...REVIEW, confirm: false });
    expect([late.status, (late.json as { error: string }).error]).toEqual([409, 'ORDER_LOCKED']);
    expect((await detail()).review?.status).toBe('confirmed');
    expect((await customerParts()).amount).toBeGreaterThan(0);
  });
});
