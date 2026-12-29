// SMT 의뢰와 PCB · 스마트 BOM 프로세스의 연계 (docs/SMARTSMT_INTEGRATION.md §13.8)
//
// SMT 의뢰의 PCB · 부품은 그 트랙의 메뉴에서 **견적부터** 하던 대로 한다. 같은 건이 SMT 메뉴와 그 트랙의 메뉴 양쪽에 보인다.
// 무엇을 지키는가:
//   ① 견적서를 받으면(결제 전) PCB · 부품의 Case 가 자동으로 생긴다 — PCB 는 고객 없는 견적 대기 프로젝트 + 제조 파일 사본,
//      부품은 서비스 계정 BOM 견적의 복제본(요청 상태 · 고른 시트의 줄만). 고객의 PCB 견적관리에는 보이지 않는다.
//      메탈마스크도 Case 가 생긴다(§19) — 목록 · 금액 · 화면은 smt-mask 스펙이 본다
//   ② PCB · BOM 목록이 그 건에 [SMT] 표지(의뢰 · 의뢰한 고객)를 싣고, 출처(origin)로 거른다. Case 상세가 상위 의뢰를 싣는다
//   ③ SMT 견적의 PCB · 부품 금액은 그 트랙의 확정가다 — 확정 전에는 견적을 보낼 수 없고(TRACK_PRICE_PENDING),
//      PCB 확정가(부가세 포함)의 공급가 · BOM 회신 확정의 확정 합계가 그대로 들어간다. 화면이 보낸 값은 버린다
//   ④ 보낸 뒤 PCB 확정가를 바꾸면 보낸 견적이 풀려 고객이 주문할 수 없다. 고객이 담은 뒤에는 PCB 확정가를 고칠 수 없다(IN_CART)
//   ⑤ 새 견적 — 내용이 같으면 Case 는 그대로, 사양이 바뀌면 손댄 Case 는 "새 견적과 다름"으로 알리고 [다시 만들기]로 새로 만든다
//   ⑥ 화면 — PCB 진행현황의 [SMT] 표지 → SMT 의뢰 → 돌아가기, SMT 상세의 트랙 금액 · PCB Case 의 안내
//   ⑦ 의뢰를 지우면 발주가 없는 파트의 Case 도 함께 지워진다
//
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-linked
// 사전: API(3333) · 웹(5173) · nginx · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품(smartsmt:seed-anchor)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  RUN,
  api,
  apiDir,
  askSmtOrder,
  cleanupSmtPartCases,
  closeBrowser,
  confirmSmtBomPart,
  createG5OrderFixture,
  deleteOrderHard,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  newSession,
  priceSmtPcbPart,
  requireCustomerCreds,
  signJwt,
  smtPartRefs,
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

const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER = `${PREFIX}LNK`;
const TITLE = `E2E-연계-${RUN_TAG}`;
const BOM_TITLE = `E2E-SMT-BOM-${RUN_TAG}`;
const CART_ID = `7${String(Date.now())}`; // 시험용 장바구니 번호(이 실행만 쓴다)
const ANCHOR = 'sp-smt-assy';
const BOM_OWNER = 'smt-order';
const OWNER_NAME = 'E2E 고객';
const SERVICE_MB_ID = process.env.SVC_BOM_MB_ID ?? readApiEnv('SVC_BOM_MB_ID') ?? 'apibot';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
/** SMT 담당자가 확인하는 금액 — 피더 작업비 · 배송. PCB · 부품은 보내도 버려진다(트랙의 값). */
// 부품 총액을 줄 합계와 다르게 확정하는 시험이라 안내 글을 적는다(§29.6).
const SMT_EDITS = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000, PCB: 1, PARTS: 2 }, customerNote: '부품 금액에 관리비가 들어 있습니다.' };
const PCB_FINAL = 95_700; // 부가세 포함 — 공급가 87,000
const BOM_CONFIRMED = 20_000; // 부가세 별도

interface Part {
  kind: string;
  requested: boolean;
  refId: number | null;
  creatable: boolean;
  blockReason: string | null;
  stale: boolean;
}
interface Track {
  kind: string;
  block: string | null;
  refId: number | null;
  state: string;
  amount: number | null;
  trackPrice: number | null;
}
interface Detail {
  parts: Part[];
  trackPrices: Track[];
  review: { status: string; blockAmounts: Record<string, number>; totals: { total: number } } | null;
}
interface SmtTag {
  orderId: string;
  ownerName: string | null;
}

let secret = '';
const admin = (): string => signJwt(ADMIN);
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};

describe.skipIf(!RUN)('SMT 의뢰와 PCB · 스마트 BOM 프로세스의 연계', () => {
  let session: E2eSession;
  let owner = '';
  let orderRowId = 0n;
  let bomFixtureId = 0n;
  let specId = 0n;
  let maskSpecId = 0n;
  let cloneId = 0n;
  let quoteSeq = 0;

  const latestQuoteRowId = async (): Promise<bigint> => {
    const row = (await getPrisma().spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { latestQuoteId: true } })) as { latestQuoteId: bigint };
    return row.latestQuoteId;
  };
  const detail = async (): Promise<Detail> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/quotes/${String(await latestQuoteRowId())}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: Detail }).data;
  };
  const saveReview = async (confirm: boolean) =>
    api(admin(), 'PUT', `/api/admin/smt/quotes/${String(await latestQuoteRowId())}/review`, { ...SMT_EDITS, confirm });
  const customerOrder = () => api(signJwt({ mbId: owner, cartId: CART_ID }), 'POST', '/api/smt/orders/order', { orderIds: [ORDER] });
  /** SmartSMT 처럼 견적서를 보낸다 — 같은 주문 번호, 새 견적 번호. layers 로 PCB 사양을 바꾼다. */
  const sendQuote = async (layers = 4): Promise<void> => {
    quoteSeq += 1;
    const quoteId = `Q-E2E-${RUN_TAG}-LNK-${String(quoteSeq)}`;
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({
      review: true, orderId: ORDER, quoteId, ownerMbId: owner, ownerName: OWNER_NAME, files, partsQuoteRef: String(bomFixtureId),
    }) as { header: { title?: string; user_edits?: { pcb_spec_inputs?: Record<string, unknown> } } };
    envelope.header.title = TITLE;
    // 고객이 고른 PCB 사양(견적서의 user_edits.pcb_spec_inputs) — 파트의 프로젝트 사양이 여기서 온다.
    const inputs = envelope.header.user_edits?.pcb_spec_inputs;
    if (inputs === undefined) throw new Error('견본 견적서에 PCB 사양 칸이 없습니다');
    inputs.layers = layers;
    const { boundary, body } = buildSampleMultipart(envelope, files, { quoteId, orderId: ORDER });
    // SmartSMT 처럼 보내기 직전에 의뢰를 읽는다 — 확정한 의뢰의 새 견적은 그래야 받는다(§33.1).
    await askSmtOrder(secret, ORDER, owner);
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
    owner = requireCustomerCreds().id;
    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    const prisma = getPrisma();

    // 서비스 계정의 BOM 견적 — 시트 둘 가운데 0번만 골랐다. 1번 시트의 줄은 복제되면 안 된다.
    const offer = (sku: string, price: number) => ({
      offerKey: `ok2:e2e-${sku}`, supplier: 'digikey', supplierSku: sku, packaging: 'Cut Tape', breakQty: 1, unitPrice: price, currency: 'KRW',
      unitPriceKrw: price, moq: 1, orderMultiple: null, stock: 5000, priceBreaks: [{ qty: 1, price }], fetchedAt: '2026-12-03T20:39:30.000Z', pinned: false,
    });
    const item = (rowIdx: number, mpn: string, sheet: number, price: number) => ({
      rowIdx, mpn, bomQty: 1, orderQty: 5, matchStatus: 'auto', selectionSource: 'auto', selectedOffer: offer(`${mpn}-ND`, price),
      lineTotalKrw: price * 5, sourceRow: { referenceDesignators: [`R${String(rowIdx)}`], inputPartNumber: mpn }, sourceSheetIndex: sheet, sourceSheetName: `S${String(sheet)}`,
    });
    const bom = (await prisma.spBomQuote.create({
      data: {
        mbId: SERVICE_MB_ID, title: BOM_TITLE, fileName: 'bom.xlsx', sourceKind: 'upload', status: 'draft', buildStatus: 'ready', enrichStatus: 'done',
        procurementMode: 'sample', setQty: 5, spareQty: 0, itemsTotal: 660, shippingFee: 0, managementFee: 0, finalTotal: 660, uncostedCount: 0,
        sheets: { create: [{ sheetIndex: 0, sheetName: 'S0', status: 'parsed', componentCount: 2, selected: true }, { sheetIndex: 1, sheetName: 'S1', status: 'parsed', componentCount: 1, selected: false }] },
        items: { create: [item(0, `E2E-R-${RUN_TAG}`, 0, 12), item(1, `E2E-C-${RUN_TAG}`, 0, 120), item(2, `E2E-X-${RUN_TAG}`, 1, 999)] },
      },
      select: { id: true },
    })) as { id: bigint };
    bomFixtureId = bom.id;

    await sendQuote();
    orderRowId = ((await prisma.spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { id: true } })) as { id: bigint }).id;
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      // 다시 만들기로 떨어져 나간 Case 가 남았으면 이름으로 찾아 지운다.
      await prisma.spBomQuote.deleteMany({ where: { mbId: BOM_OWNER, title: `[SMT] ${TITLE}` } });
      const strays = (await prisma.spOrderSpec.findMany({ where: { mbId: null, projectName: `[SMT] ${TITLE}` }, select: { id: true, quoteId: true } })) as { id: bigint; quoteId: string }[];
      for (const stray of strays) {
        const files = (await prisma.spFile.findMany({ where: { refType: 'sp_order_spec', refId: stray.id }, select: { pathToken: true } })) as { pathToken: string }[];
        for (const file of files) await deleteStoredFile(file.pathToken);
        await prisma.spFile.deleteMany({ where: { refType: 'sp_order_spec', refId: stray.id } });
        await prisma.spOrderSpec.deleteMany({ where: { id: stray.id, mbId: null } });
        await prisma.spQuote.deleteMany({ where: { id: stray.quoteId } });
      }
      if (bomFixtureId !== 0n) await prisma.spBomQuote.deleteMany({ where: { id: bomFixtureId, mbId: SERVICE_MB_ID } });
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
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

  test('① 견적서를 받으면 결제 전에 PCB · 메탈마스크 · 부품의 Case 가 자동으로 생긴다', async () => {
    const prisma = getPrisma();
    const { parts, trackPrices } = await detail();
    expect(parts.map((part) => [part.kind, part.requested, part.refId !== null, part.creatable, part.stale])).toEqual([
      ['pcb', true, true, false, false],
      ['stencil', true, true, false, false],
      ['parts', true, true, false, false],
    ]);
    const refs = await smtPartRefs(ORDER);
    maskSpecId = refs.get('stencil') ?? 0n;
    expect(maskSpecId).toBeGreaterThan(0n);
    expect((await api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/parts`, { kind: 'stencil' })).json).toMatchObject({ error: 'ALREADY_EXISTS' });
    specId = refs.get('pcb') ?? 0n;
    cloneId = refs.get('parts') ?? 0n;

    // PCB — 고객 없는 · 카트 줄 없는 견적 대기 프로젝트 + 제조 파일의 사본. 자동으로 만든 것이다.
    const spec = (await prisma.spOrderSpec.findUnique({ where: { id: specId } })) as Record<string, unknown>;
    expect(spec).toMatchObject({ mbId: null, ctId: null, status: 'active', quoteStatus: 'rfq', finalPrice: null, projectName: `[SMT] ${TITLE}` });
    expect(await prisma.spFile.count({ where: { refType: 'sp_order_spec', refId: specId, fileType: 'gerber' } })).toBe(1);
    expect(((await prisma.spSmtPart.findFirst({ where: { orderRefId: orderRowId, kind: 'pcb' }, select: { createdBy: true } })) as { createdBy: string }).createdBy).toBe('auto');

    // 부품 — 복제본은 고객의 견적 요청처럼 '요청' 상태로 BOM 견적관리에 들어간다. 고른 시트의 줄만.
    const clone = (await prisma.spBomQuote.findUnique({ where: { id: cloneId }, select: { mbId: true, status: true, ctId: true, title: true, _count: { select: { items: true } } } })) as Record<string, unknown>;
    expect(clone).toMatchObject({ mbId: BOM_OWNER, status: 'requested', ctId: null, title: `[SMT] ${TITLE}`, _count: { items: 2 } });
    // 원본(서비스 계정의 초안)은 그대로다.
    expect(await prisma.spBomQuote.findUnique({ where: { id: bomFixtureId }, select: { status: true, mbId: true } })).toEqual({ status: 'draft', mbId: SERVICE_MB_ID });

    // 고객의 PCB 견적관리에는 보이지 않는다 — 고객이 따로 주문할 수 없다.
    const mine = await api(signJwt({ mbId: owner }), 'GET', '/api/pcb-projects');
    expect(JSON.stringify(mine.json)).not.toContain(`[SMT] ${TITLE}`);
    // 트랙의 금액 — 이어졌지만 아직 확정 전. 메탈마스크는 블록이 아니라 견적 줄이다.
    expect(trackPrices.map((track) => [track.kind, track.block, track.state, track.amount])).toEqual([
      ['pcb', 'PCB', 'pending', null],
      ['stencil', null, 'pending', null],
      ['parts', 'PARTS', 'pending', null],
    ]);
  });

  test('② PCB · BOM 목록이 [SMT] 표지를 싣고 출처로 거른다 — Case 상세가 상위 의뢰를 싣는다', async () => {
    const pcbCases = async (origin: string) => {
      const res = await api(admin(), 'GET', `/api/admin/pcb-cases?origin=${origin}&q=${encodeURIComponent(TITLE)}&pageSize=50`);
      expect(res.status, JSON.stringify(res.json).slice(0, 200)).toBe(200);
      return (res.json as { data: { items: { specId: number; customerName: string; smt: SmtTag | null }[] } }).data.items;
    };
    const smtRows = await pcbCases('smt');
    const mineRow = smtRows.find((row) => row.specId === Number(specId));
    // 고객 칸은 의뢰한 고객이다(그 Case 에는 고객이 없다).
    expect(mineRow).toMatchObject({ customerName: OWNER_NAME, smt: { orderId: ORDER, ownerName: OWNER_NAME } });
    expect((await pcbCases('all')).some((row) => row.specId === Number(specId))).toBe(true);
    expect((await pcbCases('direct')).some((row) => row.specId === Number(specId))).toBe(false);

    const bomList = async (origin: string) => {
      const res = await api(admin(), 'GET', `/api/admin/bom-quotes?origin=${origin}&status=requested&pageSize=100`);
      expect(res.status, JSON.stringify(res.json).slice(0, 200)).toBe(200);
      return (res.json as { data: { items: { id: string; smt: SmtTag | null }[] } }).data.items;
    };
    expect((await bomList('smt')).find((row) => row.id === String(cloneId))?.smt).toMatchObject({ orderId: ORDER });
    expect((await bomList('direct')).some((row) => row.id === String(cloneId))).toBe(false);
    // 발주 · 선적 목록도 출처를 받는다(SMT 메뉴의 탭이 쓴다) — 아직 발주 전이라 이 의뢰의 줄은 없다.
    for (const path of ['/api/admin/pcb-pos?origin=smt', '/api/admin/pcb-shipments?origin=smt', '/api/admin/bom-pos?origin=smt', '/api/admin/bom-shipments?origin=smt']) {
      const res = await api(admin(), 'GET', path);
      expect(res.status, `${path}: ${JSON.stringify(res.json).slice(0, 200)}`).toBe(200);
    }

    const pcbCase = await api(admin(), 'GET', `/api/admin/pcb-projects/${String(specId)}`);
    expect((pcbCase.json as { data: { smtParent: Record<string, unknown> | null } }).data.smtParent).toMatchObject({ orderId: ORDER, isPaid: false, ownerName: OWNER_NAME });
    const bomCase = await api(admin(), 'GET', `/api/admin/bom-quotes/${String(cloneId)}`);
    expect((bomCase.json as { data: { smtParent: Record<string, unknown> | null } }).data.smtParent).toMatchObject({ orderId: ORDER });
  });

  test('③ SMT 견적의 PCB · 부품 금액은 그 트랙의 확정가다 — 확정 전에는 견적을 보낼 수 없다', async () => {
    const refused = await saveReview(true);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'TRACK_PRICE_PENDING' });

    // PCB — PCB 프로세스로 확정가를 넣는다. 부가세 포함 95,700 → 블록에는 공급가 87,000.
    await priceSmtPcbPart(admin(), ORDER, PCB_FINAL);
    expect((await detail()).trackPrices[0]).toMatchObject({ kind: 'pcb', state: 'confirmed', amount: 87_000, trackPrice: PCB_FINAL });
    const stillParts = await saveReview(true);
    expect(stillParts.status).toBe(409);
    expect((stillParts.json as { message: string }).message).toContain('부품 구매');

    // 부품 — BOM 프로세스로 [검토 시작] → 고객 회신 확정. 확정 합계(부가세 별도)가 그대로 들어간다.
    await confirmSmtBomPart(admin(), ORDER, BOM_CONFIRMED);
    expect((await detail()).trackPrices.find((track) => track.kind === 'parts')).toMatchObject({ state: 'confirmed', amount: BOM_CONFIRMED });

    const sent = await saveReview(true);
    expect(sent.status, JSON.stringify(sent.json)).toBe(200);
    const review = (await detail()).review;
    // 화면이 보낸 PCB 1원 · 부품 2원은 버려지고 트랙의 값이 박힌다.
    expect(review).toMatchObject({ status: 'confirmed', blockAmounts: { PCB: 87_000, PARTS: BOM_CONFIRMED, SHIPPING: 5000 } });
    // 고객 견적관리의 확정 금액이 이 합계다.
    const mine = await api(signJwt({ mbId: owner }), 'GET', '/api/smt/orders?pageSize=50');
    const row = (mine.json as { data: { items: { orderId: string; confirmedTotal: number | null; orderable: boolean }[] } }).data.items.find((entry) => entry.orderId === ORDER);
    expect(row).toMatchObject({ confirmedTotal: review?.totals.total, orderable: true });
  });

  test('④ 보낸 뒤 PCB 확정가를 바꾸면 보낸 견적이 풀린다 — 고객이 담은 뒤에는 PCB 확정가를 고칠 수 없다', async () => {
    await priceSmtPcbPart(admin(), ORDER, 110_000);
    expect((await detail()).review?.status).toBe('draft');
    const blocked = await customerOrder();
    expect(blocked.status).toBe(409);
    expect(JSON.stringify(blocked.json)).toContain('NOT_CONFIRMED');

    // 다시 보내면 새 PCB 금액(공급가 100,000)으로 주문할 수 있다.
    expect((await saveReview(true)).status).toBe(200);
    expect((await detail()).review?.blockAmounts.PCB).toBe(100_000);
    const placed = await customerOrder();
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);

    const frozen = await api(admin(), 'PATCH', `/api/admin/pcb-projects/${String(specId)}/price`, { finalPrice: 120_000 });
    expect(frozen.status).toBe(409);
    expect(frozen.json).toMatchObject({ error: 'IN_CART' });
    expect(await getPrisma().spOrderSpec.findUnique({ where: { id: specId }, select: { finalPrice: true } })).toEqual({ finalPrice: 110_000 });
  });

  test('④-2 결제된 SMT 의뢰의 부품 파트는 스마트 BOM 「발주 대기」에 뜬다 — 결제 · 배송 탭에는 없다', async () => {
    const prisma = getPrisma();
    interface OrderRow { odId: string; isPaid: boolean; smt: SmtTag | null; cases: { quoteId: string; poCount: number }[] }
    interface OrderList { items: OrderRow[]; total: number; counts: Record<string, number> }
    const orders = async (tab: string, origin: string): Promise<OrderList> => {
      const res = await api(admin(), 'GET', `/api/admin/bom-orders?tab=${tab}&origin=${origin}&pageSize=100`);
      expect(res.status, JSON.stringify(res.json).slice(0, 200)).toBe(200);
      return (res.json as { data: OrderList }).data;
    };
    const mine = (list: OrderList): OrderRow | undefined => list.items.find((row) => row.smt?.orderId === ORDER);

    // 담기만 한 의뢰 — 발주 대기가 아니다.
    expect(mine(await orders('paid_unissued', 'smt'))).toBeUndefined();

    // 결제를 만든다 — 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮긴다(smt-assembly 와 같은 방식). 끝나면 되돌린다:
    // 뒤 시험(새 견적 · 삭제)은 주문되지 않은 의뢰를 쓴다.
    const { ctId: smtCtId } = (await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: { ctId: true } })) as { ctId: number };
    const [before] = (await prisma.$queryRawUnsafe(`SELECT od_id, ct_status FROM g5_shop_cart WHERE ct_id = ?`, smtCtId)) as { od_id: string | bigint; ct_status: string }[];
    if (before === undefined) throw new Error('SMT 카트 줄이 없습니다');
    const fixture = await createG5OrderFixture(owner, OWNER_NAME);
    try {
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE ct_id = ?`, fixture.ctId);
      await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = '입금' WHERE ct_id = ?`, fixture.odId, smtCtId);

      const smtOnly = await orders('paid_unissued', 'smt');
      // 주문 칸은 SMT 주문의 것이고, Case 는 부품 파트(복제본)다.
      expect(mine(smtOnly)).toMatchObject({ odId: fixture.odId, isPaid: true, smt: { orderId: ORDER, ownerName: OWNER_NAME }, cases: [{ quoteId: String(cloneId), poCount: 0 }] });
      expect(smtOnly.items.every((row) => row.smt !== null)).toBe(true);
      // 건수도 거른 뒤에 센다 — SMT 파트는 발주 대기에만 있다.
      expect(smtOnly.counts).toMatchObject({ paidUnissued: smtOnly.total, all: 0, awaitingPayment: 0, paid: 0, toShip: 0, shipping: 0, completed: 0 });
      expect(mine(await orders('paid_unissued', 'all'))).toBeDefined();
      expect(mine(await orders('paid_unissued', 'direct'))).toBeUndefined();
      // 결제 · 고객 배송은 SMT 메뉴의 일이다 — 스마트 BOM 의 그 탭들에는 이 주문이 없다.
      for (const tab of ['all', 'paid', 'to_ship']) {
        expect((await orders(tab, 'all')).items.some((row) => row.odId === fixture.odId), tab).toBe(false);
      }

      // 화면 — 발주 화면의 「발주 대기」에 [SMT] 표지와 함께 뜬다. SMT 메뉴의 부품 탭도 같은 줄을 보인다.
      const page = session.page;
      await gotoApp(page, '/admin/smartbom/pos?tab=awaiting');
      const row = page.getByTestId('bom-po-awaiting-row').filter({ hasText: fixture.odId });
      await row.waitFor();
      await row.getByTestId('smt-tag').waitFor();
      await snap(page, 'smt-linked-bom-po-awaiting');
      await gotoApp(page, '/admin/smt/pos?track=parts&tab=awaiting');
      await page.getByTestId('bom-po-awaiting-row').filter({ hasText: fixture.odId }).waitFor();
      expect(await page.getByTestId('bom-po-awaiting-row').count()).toBe(await page.getByTestId('bom-po-awaiting-row').filter({ has: page.getByTestId('smt-tag') }).count());
    } finally {
      await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = ? WHERE ct_id = ?`, before.od_id, before.ct_status, smtCtId);
      await deleteOrderHard(fixture.odId);
    }
    expect(mine(await orders('paid_unissued', 'smt'))).toBeUndefined();
  });

  test('⑤ 화면 — PCB 진행현황의 [SMT] 표지에서 의뢰로 건너가고, SMT 상세가 트랙의 금액을, PCB Case 가 상위 의뢰를 보인다', async () => {
    const page = session.page;
    await gotoApp(page, `/admin/pcb/cases?tab=all&q=${encodeURIComponent(TITLE)}`);
    const tag = page.getByTestId('smt-tag').first();
    await tag.waitFor();
    await snap(page, 'smt-linked-pcb-cases');
    await tag.click();

    // SMT 의뢰 — 돌아가기가 떠나온 PCB 목록을 말한다.
    await page.getByTestId('smt-panel-tracks').waitFor();
    await page.getByRole('link', { name: 'PCB 로 돌아가기' }).waitFor();
    const pcbTrack = page.getByTestId('smt-track-pcb');
    expect((await pcbTrack.getByTestId('smt-track-state').innerText()).trim()).toBe('확정');
    expect((await pcbTrack.getByTestId('smt-track-text').innerText()).trim()).toContain('100,000');
    expect((await page.getByTestId('smt-track-parts').getByTestId('smt-track-state').innerText()).trim()).toBe('확정');
    await snap(page, 'smt-linked-smt-detail');

    // 「주요 내용」 PCB 묶음의 진행 줄에서 PCB Case 로(§18) — 안내가 상위 의뢰를 말하고, 돌아가기가 SMT 의뢰로 온다.
    expect(await page.getByTestId('smt-review-panel').getByRole('link').count()).toBe(0);
    await page.getByTestId('smt-group-pcb').getByTestId('smt-part-open').click();
    const notice = page.getByTestId('smt-parent-notice');
    await notice.waitFor();
    expect((await notice.innerText()).replace(/\s+/g, ' ')).toContain(`SMT 의뢰 ${ORDER}`);
    await page.getByRole('link', { name: 'SMT 의뢰', exact: true }).waitFor();
    await snap(page, 'smt-linked-pcb-case');
    await notice.getByTestId('smt-parent-open').click();
    await page.getByTestId('smt-panel-tracks').waitFor();

    // PCB · 부품 메뉴에서 출처를 SMT 로 거르면 SMT 의뢰의 파트만 남는다(SMT 메뉴에 같은 목록을 또 두지 않는다, §15).
    await gotoApp(page, '/admin/pcb/cases?tab=all&origin=smt');
    await page.getByText(`[SMT] ${TITLE}`).first().waitFor();
    // 거른 목록이다 — 보이는 줄은 모두 [SMT] 표지를 단다.
    const rowCount = await page.locator('tbody tr').count();
    expect(rowCount).toBeGreaterThan(0);
    expect(await page.getByTestId('smt-tag').count()).toBe(rowCount);
    await snap(page, 'smt-linked-origin-pcb');
    // 부품은 고객 회신까지 확정했다(③) — 스마트 BOM 견적관리의 '회신 완료' 탭에 있다.
    await gotoApp(page, '/admin/smartbom/quotes?tab=answered&origin=smt');
    await page.getByText(`[SMT] ${TITLE}`).first().waitFor();
    await snap(page, 'smt-linked-origin-parts');
    // SMT 견적관리 — 이 의뢰는 견적을 보냈다.
    await gotoApp(page, `/admin/smt/quotes?tab=sent&q=${encodeURIComponent(ORDER)}`);
    const sentRow = page.getByTestId(`smt-order-${ORDER}`);
    await sentRow.waitFor();
    expect((await sentRow.getByTestId('smt-row-title').innerText()).trim()).toBe(TITLE);
    expect((await sentRow.getByTestId('smt-row-sent').innerText()).trim()).toBe('견적 보냄');
    await snap(page, 'smt-linked-quotes-sent');
    // 발주·EQ · 선적·입고 — 탭이 그 트랙의 목록을 SMT 의뢰의 파트만으로 띄운다(이 의뢰는 아직 발주 전이라 줄은 없을 수 있다).
    const firstTabText = async (): Promise<string> => (await page.getByTestId('smt-track-tabs').innerText()).replace(/\s+/g, ' ');
    for (const stage of ['pos', 'logistics']) {
      await gotoApp(page, `/admin/smt/${stage}`);
      await page.getByTestId('smt-track-page').waitFor();
      // 두 화면 모두 의뢰를 묶은 「전체」로 열린다(§20 · §22).
      expect(await firstTabText()).toMatch(/^전체 .*PCB/);
    }
  });

  test('⑥ 새 견적 — 내용이 같으면 Case 는 그대로, 사양이 바뀌면 "새 견적과 다름"으로 알리고 다시 만든다', async () => {
    const prisma = getPrisma();
    // 같은 내용의 새 견적 — 담아 둔 카트 줄이 빠지고, Case 는 그대로 새 견적에 이어진다.
    await sendQuote();
    let now = await detail();
    expect(now.parts.map((part) => [part.kind, part.refId, part.stale])).toEqual([
      ['pcb', Number(specId), false],
      ['stencil', Number(maskSpecId), false],
      ['parts', Number(cloneId), false],
    ]);
    expect(now.review).toBeNull(); // 새 견적은 아직 보내지 않았다
    expect(now.trackPrices[0]).toMatchObject({ state: 'confirmed', amount: 100_000 });

    // PCB 사양이 바뀐 새 견적 — 확정가를 넣은(손댄) Case 는 지우지 않고 알린다.
    await sendQuote(6);
    now = await detail();
    expect(now.parts.find((part) => part.kind === 'pcb')).toMatchObject({ refId: Number(specId), stale: true });
    expect(now.parts.find((part) => part.kind === 'parts')?.stale).toBe(false);

    // 다시 만들기 — 옛 Case 가 사라지고 지금 견적으로 새 Case 가 생긴다. 확정가는 다시 넣어야 한다.
    // 화면에서 본 진행 건과 견적을 함께 보낸다 — 보내지 않으면(배포 전부터 열어 둔 화면) 멈춘다(§29.9).
    const remake = async (seen?: { refId: number; quoteRowId: number }) =>
      api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/parts`, { kind: 'pcb', recreate: true, seen });
    const blind = await remake();
    expect([blind.status, (blind.json as { error: string }).error]).toEqual([409, 'CHANGED']);
    const latest = (await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: { latestQuoteId: true } })) as { latestQuoteId: bigint };
    const remade = await remake({ refId: Number(specId), quoteRowId: Number(latest.latestQuoteId) });
    expect(remade.status, JSON.stringify(remade.json)).toBe(200);
    const fresh = (await smtPartRefs(ORDER)).get('pcb') ?? 0n;
    expect(fresh).not.toBe(specId);
    expect(await prisma.spOrderSpec.findUnique({ where: { id: specId } })).toBeNull();
    now = await detail();
    expect(now.parts.find((part) => part.kind === 'pcb')).toMatchObject({ refId: Number(fresh), stale: false });
    expect(now.trackPrices[0]).toMatchObject({ kind: 'pcb', state: 'pending', amount: null });
    specId = fresh;
  });

  test('⑦ 의뢰를 지우면 발주가 없는 파트의 Case 도 함께 지워진다', async () => {
    const prisma = getPrisma();
    const refs = await smtPartRefs(ORDER);
    const removed = await api(admin(), 'POST', '/api/admin/smt/orders/delete', { ids: [Number(orderRowId)] });
    expect(removed.status, JSON.stringify(removed.json)).toBe(200);
    expect((removed.json as { data: Record<string, unknown> }).data).toMatchObject({ deletedCount: 1, skipped: [] });
    expect(await prisma.spSmtOrder.findUnique({ where: { id: orderRowId } })).toBeNull();
    expect(await prisma.spOrderSpec.count({ where: { id: refs.get('pcb') ?? 0n } })).toBe(0);
    expect(await prisma.spBomQuote.count({ where: { id: refs.get('parts') ?? 0n } })).toBe(0);
    // 원본 BOM 견적은 남는다.
    expect(await prisma.spBomQuote.count({ where: { id: bomFixtureId } })).toBe(1);
  });
});
