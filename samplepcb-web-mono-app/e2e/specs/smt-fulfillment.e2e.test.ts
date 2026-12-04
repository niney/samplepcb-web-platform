// SMT 의뢰의 이행 파트 — PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다 (docs/SMARTSMT_INTEGRATION.md §13.6)
//
// 무엇을 지키는가:
//   ① 결제 전에는 파트의 Case 를 만들 수 없다(입금 확인 뒤에 이행을 시작한다)
//   ② 결제된 의뢰에서 PCB 파트를 만들면 PCB 프로젝트(견적 대기)가 고객 없이 · 카트 줄 없이 생기고, 제조 파일의 **사본**이 붙는다.
//      고객의 견적관리에는 보이지 않는다. 메탈마스크도 같은 길(metalMask)
//   ③ 부품 파트는 견적서가 가리키는 BOM 견적(서비스 계정의 초안)의 **복제본**이다 — 고른 시트의 줄만, 내부 소유 · 검토 중.
//      원본은 그대로다. 고객 · 서비스 계정(/api/svc)에는 보이지 않는다. 관리자 BOM 상세가 상위 SMT 의뢰를 싣는다
//   ④ 발주 게이트가 상위 SMT 주문의 결제를 본다 — 미입금이면 NOT_PAID, 취소면 ORDER_CLOSED, 결제됐으면 게이트를 지난다(PCB · BOM 둘 다)
//   ⑤ 파트는 한 번만 만든다(ALREADY_EXISTS) · 파트가 있는 의뢰는 지울 수 없다(in_fulfillment)
//   ⑥ 관리자 SMT 상세의 「이행」 카드가 Case 로 가는 길과 진행 한 줄을 보이고, BOM Case 가 "SMT 의뢰의 부품 파트"임을 알린다
//
// 준비: 서비스 계정의 BOM 견적 픽스처(시트 2개 — 하나만 고름) + 그 번호를 실은 견적서 1건을 SmartSMT 처럼 보내고 확정 · 카트에 담는다.
// 결제는 주문서를 거치지 않고 만든다 — 시험용 주문 헤더(입금)를 하나 만들어 SMT 카트 줄을 그 주문으로 옮긴다(주문서 길은 smt-order-flow 가 본다).
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-fulfillment
// 사전: API(3333) · 웹(5173) · nginx · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품(smartsmt:seed-anchor) · 협력1 조직
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  RUN,
  api,
  apiDir,
  closeBrowser,
  createG5OrderFixture,
  deleteOrderHard,
  disconnectPrisma,
  getPartner,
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

const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER = `${PREFIX}FUL`;
const QUOTE = `Q-E2E-${RUN_TAG}-FUL`;
const TITLE = `E2E-이행-${RUN_TAG}`;
const BOM_TITLE = `E2E-SMT-BOM-${RUN_TAG}`;
const BUYER = `E2E SMT FUL ${RUN_TAG}`;
const CART_ID = `7${String(Date.now())}`; // 시험용 장바구니 번호(이 실행만 쓴다)
const ANCHOR = 'sp-smt-assy';
const BOM_OWNER = 'smt-order';
const SERVICE_MB_ID = process.env.SVC_BOM_MB_ID ?? readApiEnv('SVC_BOM_MB_ID') ?? 'apibot';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
const CONFIRM = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '', confirm: true };

interface Part {
  kind: string;
  requested: boolean;
  refId: number | null;
  creatable: boolean;
  blockReason: string | null;
  summary: string | null;
}

let secret = '';
const admin = (): string => signJwt(ADMIN);
const peerToken = (): string => signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};

describe.skipIf(!RUN)('SMT 의뢰의 이행 파트 — PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다', () => {
  let session: E2eSession;
  let owner = '';
  let partnerId = 0;
  let orderRowId = 0n;
  let quoteRowId = 0n;
  let smtCtId = 0;
  let odId = '';
  let bomFixtureId = 0n;
  const specIds: bigint[] = [];
  const bomCloneIds: bigint[] = [];

  const partsOf = async (): Promise<Part[]> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/quotes/${String(quoteRowId)}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { parts: Part[] } }).data.parts;
  };
  const makePart = (kind: string) => api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/parts`, { kind });
  /** 상위 SMT 주문의 카트 줄 상태를 바꾼다(입금 · 주문 · 취소) — 발주 게이트가 무엇을 보는지 확인하려고. */
  const setLine = async (ctStatus: string, odStatus: string): Promise<void> => {
    const prisma = getPrisma();
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET ct_status = ? WHERE ct_id = ?`, ctStatus, smtCtId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_order SET od_status = ? WHERE od_id = ?`, odStatus, odId);
  };
  const pcbPo = (specId: bigint) => api(admin(), 'POST', `/api/admin/pcb-projects/${String(specId)}/pos`, { partnerId });
  const bomPo = (bomId: bigint) => api(admin(), 'POST', `/api/admin/bom-quotes/${String(bomId)}/pos`, { partnerIds: [partnerId] });

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    owner = requireCustomerCreds().id;
    partnerId = Number((await getPartner('협력1')).id);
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

    // SmartSMT 처럼 보낸다 — 부품 블록이 그 BOM 견적을 가리킨다. 파일 3개(제조 파일 포함).
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({ review: true, orderId: ORDER, quoteId: QUOTE, ownerMbId: owner, ownerName: 'E2E 고객', files, partsQuoteRef: String(bom.id) }) as {
      header: Record<string, unknown>;
    };
    envelope.header.title = TITLE;
    const { boundary, body } = buildSampleMultipart(envelope, files, { quoteId: QUOTE, orderId: ORDER });
    const sent = await fetch(`${API_URL}/api/smartsmt/quotes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${peerToken()}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: new Uint8Array(body),
    });
    expect(sent.status, await sent.text()).toBe(200);
    const order = (await prisma.spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { id: true, latestQuoteId: true } })) as { id: bigint; latestQuoteId: bigint };
    orderRowId = order.id;
    quoteRowId = order.latestQuoteId;

    // 확정 → 카트에 담는다(고객 토큰 + 시험용 장바구니 번호).
    expect((await api(admin(), 'PUT', `/api/admin/smt/quotes/${String(quoteRowId)}/review`, CONFIRM)).status).toBe(200);
    const placed = await api(signJwt({ mbId: owner, cartId: CART_ID }), 'POST', '/api/smt/orders/order', { orderIds: [ORDER] });
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);
    smtCtId = (placed.json as { data: { orderedCtIds: number[] } }).data.orderedCtIds[0] ?? 0;
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      // 파트의 Case — PCB 프로젝트(스펙 · 견적 · 파일) · BOM 복제본.
      const madeSpecs = (await prisma.spSmtPart.findMany({ where: { orderRefId: orderRowId }, select: { kind: true, refId: true } })) as { kind: string; refId: bigint }[];
      const allSpecIds = [...new Set([...specIds, ...madeSpecs.filter((part) => part.kind !== 'parts').map((part) => part.refId)])];
      const allBomIds = [...new Set([...bomCloneIds, ...madeSpecs.filter((part) => part.kind === 'parts').map((part) => part.refId)])];
      for (const specId of allSpecIds) {
        const spec = (await prisma.spOrderSpec.findUnique({ where: { id: specId }, select: { quoteId: true } })) as { quoteId: string } | null;
        const files = (await prisma.spFile.findMany({ where: { refType: 'sp_order_spec', refId: specId }, select: { pathToken: true } })) as { pathToken: string }[];
        for (const file of files) await deleteStoredFile(file.pathToken);
        await prisma.spFile.deleteMany({ where: { refType: 'sp_order_spec', refId: specId } });
        await prisma.spOrderSpec.deleteMany({ where: { id: specId, mbId: null } });
        if (spec !== null) await prisma.spQuote.deleteMany({ where: { id: spec.quoteId } });
      }
      if (allBomIds.length > 0) await prisma.spBomQuote.deleteMany({ where: { id: { in: allBomIds }, mbId: BOM_OWNER } });
      if (bomFixtureId !== 0n) await prisma.spBomQuote.deleteMany({ where: { id: bomFixtureId, mbId: SERVICE_MB_ID } });
      // 영카트 — 시험용 주문 · 카트 줄 · 옵션 행.
      if (odId !== '') await deleteOrderHard(odId);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      // SMT 의뢰 — 동봉 파일 · 의뢰(견적 · 확정 · 파트는 cascade) · 수신 기록.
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

  test('① 결제 전에는 파트의 Case 를 만들 수 없다', async () => {
    const parts = await partsOf();
    expect(parts.map((part) => [part.kind, part.requested, part.creatable, part.blockReason])).toEqual([
      ['pcb', true, false, 'NOT_PAID'],
      ['stencil', true, false, 'NOT_PAID'],
      ['parts', true, false, 'NOT_PAID'],
    ]);
    const refused = await makePart('pcb');
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'NOT_PAID' });
    expect(await getPrisma().spSmtPart.count({ where: { orderRefId: orderRowId } })).toBe(0);
  });

  test('② 결제된 의뢰의 PCB · 메탈마스크 — 고객 없는 견적 대기 프로젝트 + 제조 파일의 사본', async () => {
    const prisma = getPrisma();
    // 결제를 만든다 — 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮긴다.
    const fixture = await createG5OrderFixture(owner, BUYER);
    odId = fixture.odId;
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE ct_id = ?`, fixture.ctId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = '입금' WHERE ct_id = ?`, odId, smtCtId);
    expect((await partsOf()).map((part) => [part.kind, part.creatable, part.blockReason])).toEqual([
      ['pcb', true, null],
      ['stencil', true, null],
      ['parts', true, null],
    ]);

    const made = await makePart('pcb');
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const part = (made.json as { data: { part: Part } }).data.part;
    expect(part).toMatchObject({ kind: 'pcb', creatable: false, blockReason: null, summary: '협력사 견적 0건 · 발주 전' });
    const specId = BigInt(part.refId ?? 0);
    specIds.push(specId);

    const spec = (await prisma.spOrderSpec.findUnique({ where: { id: specId } })) as Record<string, unknown>;
    expect(spec).toMatchObject({ mbId: null, ctId: null, status: 'active', quoteStatus: 'rfq', category: 'standard', orderCategory: 'sample', projectName: `[SMT] ${TITLE}` });
    expect(String(spec.message)).toContain(`SMT 의뢰 ${ORDER}`);
    const quote = (await prisma.spQuote.findUnique({ where: { id: String(spec.quoteId) } })) as Record<string, unknown>;
    expect(quote).toMatchObject({ autoPrice: null, priceVersion: 'smt-part', qty: spec.qty });

    // 제조 파일 — 사본이다(의뢰의 파일과 다른 토큰, 같은 이름 · 크기).
    const original = sampleFiles().find((file) => file.part === 'gerber_archive');
    const smtFile = (await prisma.spFile.findFirst({ where: { refType: 'sp_smt_quote', refId: quoteRowId, slot: 'gerber_archive' }, select: { pathToken: true } })) as { pathToken: string };
    const copy = (await prisma.spFile.findMany({ where: { refType: 'sp_order_spec', refId: specId } })) as { pathToken: string; originFileName: string; size: bigint; fileType: string }[];
    expect(copy).toHaveLength(1);
    expect(copy[0]).toMatchObject({ originFileName: original?.filename, fileType: 'gerber' });
    expect(Number(copy[0]?.size)).toBe(original?.buffer.length);
    expect(copy[0]?.pathToken).not.toBe(smtFile.pathToken);

    // 고객의 견적관리(PCB 목록)에는 보이지 않는다 — 고객이 따로 주문할 수 없다.
    const mine = await api(signJwt({ mbId: owner }), 'GET', '/api/pcb-projects');
    expect(JSON.stringify(mine.json)).not.toContain(`[SMT] ${TITLE}`);
    // 관리자 PCB Case 는 열린다(고객 · 주문 없음).
    const pcbCase = await api(admin(), 'GET', `/api/admin/pcb-projects/${String(specId)}`);
    expect(pcbCase.status).toBe(200);
    expect((pcbCase.json as { data: Record<string, unknown> }).data).toMatchObject({ cartState: 'none', applicant: null });

    // 메탈마스크도 같은 길.
    const stencil = await makePart('stencil');
    expect(stencil.status, JSON.stringify(stencil.json)).toBe(200);
    const stencilId = BigInt((stencil.json as { data: { part: Part } }).data.part.refId ?? 0);
    specIds.push(stencilId);
    expect(await prisma.spOrderSpec.findUnique({ where: { id: stencilId }, select: { category: true, mbId: true, ctId: true } })).toEqual({ category: 'metalMask', mbId: null, ctId: null });

    // 한 번만 만든다.
    const again = await makePart('pcb');
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ error: 'ALREADY_EXISTS' });
  });

  test('③ 부품 — BOM 견적의 복제본(고른 시트의 줄만 · 내부 소유 · 검토 중), 원본은 그대로', async () => {
    const prisma = getPrisma();
    const made = await makePart('parts');
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const cloneId = BigInt((made.json as { data: { part: Part } }).data.part.refId ?? 0);
    bomCloneIds.push(cloneId);
    expect(cloneId).not.toBe(bomFixtureId);

    const clone = (await prisma.spBomQuote.findUnique({
      where: { id: cloneId },
      include: { items: { orderBy: { rowIdx: 'asc' } }, sheets: true },
    })) as { mbId: string; status: string; ctId: number | null; title: string; setQty: number; itemsTotal: number; requestedAt: Date | null; items: Record<string, unknown>[]; sheets: unknown[] };
    expect(clone).toMatchObject({ mbId: BOM_OWNER, status: 'reviewing', ctId: null, title: `[SMT] ${TITLE}`, setQty: 5, itemsTotal: 660 });
    expect(clone.requestedAt).not.toBeNull();
    expect(clone.sheets).toHaveLength(0);
    // 고르지 않은 시트(1)의 줄은 오지 않는다.
    expect(clone.items.map((row) => row.mpn)).toEqual([`E2E-R-${RUN_TAG}`, `E2E-C-${RUN_TAG}`]);
    expect(clone.items[0]).toMatchObject({ orderQty: 5, selectionSource: 'auto', selectedRfqItemId: null, selectedOffer: { supplier: 'digikey', unitPriceKrw: 12 } });
    // 원본은 그대로다(초안 · 서비스 계정 · 줄 3개).
    expect(await prisma.spBomQuote.findUnique({ where: { id: bomFixtureId }, select: { status: true, mbId: true, _count: { select: { items: true } } } })).toEqual({
      status: 'draft', mbId: SERVICE_MB_ID, _count: { items: 3 },
    });

    // 고객 · 서비스 계정에는 보이지 않는다.
    expect(JSON.stringify((await api(signJwt({ mbId: owner }), 'GET', '/api/bom/quotes?page=1&pageSize=50')).json)).not.toContain(`[SMT] ${TITLE}`);
    expect((await fetch(`${API_URL}/api/svc/bom/quotes/${String(cloneId)}`)).status).toBe(404);

    // 관리자 BOM 상세 — 자기 주문은 없고(orderInfo null) 상위 SMT 의뢰가 실린다.
    const detail = await api(admin(), 'GET', `/api/admin/bom-quotes/${String(cloneId)}`);
    expect(detail.status, JSON.stringify(detail.json).slice(0, 300)).toBe(200);
    expect((detail.json as { data: Record<string, unknown> }).data).toMatchObject({
      orderInfo: null,
      serviceOwned: false,
      smtParent: { orderRowId: Number(orderRowId), orderId: ORDER, quoteRowId: Number(quoteRowId), odId, odStatus: '입금', ctStatus: '입금', isPaid: true },
    });
    // 원본(SMT 파트가 아님)에는 상위 의뢰가 없다.
    expect(((await api(admin(), 'GET', `/api/admin/bom-quotes/${String(bomFixtureId)}`)).json as { data: { smtParent: unknown } }).data.smtParent).toBeNull();
  });

  test('④ 발주 게이트가 상위 SMT 주문의 결제를 본다 — PCB · BOM 둘 다', async () => {
    const [pcbSpecId] = specIds;
    const [bomId] = bomCloneIds;
    if (pcbSpecId === undefined || bomId === undefined) throw new Error('앞 시험이 파트를 만들지 못했습니다');
    const errorOf = (res: { json: unknown }): string => String((res.json as { error?: unknown }).error ?? '');

    // 미입금으로 되돌리면 둘 다 NOT_PAID.
    await setLine('주문', '주문');
    expect(errorOf(await pcbPo(pcbSpecId))).toBe('NOT_PAID');
    expect(errorOf(await bomPo(bomId))).toBe('NOT_PAID');
    // 취소하면 ORDER_CLOSED.
    await setLine('취소', '취소');
    expect(errorOf(await pcbPo(pcbSpecId))).toBe('ORDER_CLOSED');
    expect(errorOf(await bomPo(bomId))).toBe('ORDER_CLOSED');
    // 결제됐으면 게이트를 지난다 — 그 뒤의 검사에서 멈춘다(발주가 미입력 · 그 협력사의 선정 줄 없음). 발주서는 만들지 않는다.
    await setLine('입금', '입금');
    const pcb = await pcbPo(pcbSpecId);
    expect(['NOT_ORDERED', 'NOT_PAID', 'ORDER_CLOSED']).not.toContain(errorOf(pcb));
    expect(errorOf(pcb)).toBe('PRICE_REQUIRED');
    const bom = await bomPo(bomId);
    expect(['NOT_ORDERED', 'NOT_PAID', 'ORDER_CLOSED']).not.toContain(errorOf(bom));
    expect(errorOf(bom)).toBe('NO_ELIGIBLE_ROWS');
    expect(await getPrisma().spPcbPo.count({ where: { specId: pcbSpecId } })).toBe(0);
    expect(await getPrisma().spBomPo.count({ where: { quoteId: bomId } })).toBe(0);

    // SMT 파트가 아닌 스펙(자기 카트 줄도 없음)은 전처럼 NOT_ORDERED 다 — 원본 BOM 견적도 NOT_PAID.
    expect(errorOf(await bomPo(bomFixtureId))).toBe('NOT_PAID');
  });

  test('⑤ 파트가 있는 의뢰는 지울 수 없다', async () => {
    // 주문을 취소해도(잠금이 풀려도) 이행 중인 의뢰는 지우지 않는다.
    await setLine('취소', '취소');
    const removed = await api(admin(), 'POST', '/api/admin/smt/orders/delete', { ids: [Number(orderRowId)] });
    expect(removed.json).toMatchObject({ data: { deletedCount: 0, skipped: [{ orderId: ORDER, reason: 'in_fulfillment' }] } });
    // 취소된 의뢰에서는 새 파트를 만들 수 없지만(ORDER_CLOSED) 만든 파트로 가는 길은 남는다.
    const parts = await partsOf();
    expect(parts.every((part) => part.refId !== null)).toBe(true);
    await setLine('입금', '입금');
  });

  test('⑥ 화면 — SMT 상세의 「이행」 카드와 BOM Case 의 상위 의뢰 안내', async () => {
    const { page } = session;
    await gotoApp(page, `/admin/smt/quotes/${String(quoteRowId)}`);
    const card = page.getByTestId('smt-fulfillment');
    await card.waitFor();
    expect((await page.getByTestId('smt-fulfillment-count').innerText()).trim()).toContain('파트 3 / 3');
    for (const kind of ['pcb', 'stencil', 'parts']) {
      const row = page.getByTestId(`smt-part-${kind}`);
      expect((await row.getByTestId('smt-part-summary').innerText()).trim()).toBe('협력사 견적 0건 · 발주 전');
      expect(await row.getByTestId('smt-part-create').count()).toBe(0);
    }
    await snap(page, 'smt-fulfillment-card');

    // 부품 파트의 [Case 열기] → 스마트 BOM Case, 상위 SMT 의뢰를 알린다.
    await page.getByTestId('smt-part-parts').getByTestId('smt-part-open').click();
    const notice = page.getByTestId('smt-parent-notice');
    await notice.waitFor();
    const text = (await notice.innerText()).replace(/\s+/g, ' ');
    expect(text).toContain(`SMT 의뢰 ${ORDER} 의 부품 파트입니다`);
    expect(text).toContain('결제 완료');
    // 고객 회신(확정가)은 SMT 쪽의 일이다 — 이 Case 에는 그 패널이 없고, 발주서는 만들 수 있다.
    expect(await page.getByRole('button', { name: '고객 회신 확정' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: '발주서 생성' }).isEnabled()).toBe(true);
    await snap(page, 'smt-fulfillment-bom-case');
    // [SMT 견적 열기] 로 돌아온다.
    await notice.getByRole('link', { name: 'SMT 견적 열기' }).click();
    await page.getByTestId('smt-fulfillment').waitFor();

    // PCB 파트의 [Case 열기] → PCB 협력 Case.
    await page.getByTestId('smt-part-pcb').getByTestId('smt-part-open').click();
    await page.getByText(`[SMT] ${TITLE}`).first().waitFor();
    await snap(page, 'smt-fulfillment-pcb-case');
    expect(session.pageErrors).toEqual([]);
  });
});
