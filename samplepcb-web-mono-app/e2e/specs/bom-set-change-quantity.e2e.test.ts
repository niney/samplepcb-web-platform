// 세트 수를 바꾼 BOM 견적 — 아직 고르지 못한 줄의 수량 (docs/BOM_QUOTE.md 「주문수량」)
//
// 고르지 못한 줄은 협력사에 견적을 물어 산다. 고객이 세트 수를 바꿀 때 그 줄만 앞 세트 수로 남으면 협력사에 적은 수량으로 묻고,
// 그 회신을 고르면 금액과 발주 수량까지 모자란다(12-17 서버 시험 견적에서 발주서 3장 54줄이 그랬다).
// 무엇을 지키는가:
//   ① 고객 화면에서 세트 수를 바꾸면 고르지 못한 줄도 바로 필요 수량이 되고 그대로 저장된다. 줄일 때도 같다
//   ② 앞 세트 수로 남아 있던 옛 초안도 견적을 요청할 때 맞는다
//   ③ 협력사는 그 수량으로 요청받고, 회신을 고르면 금액 · 주문 수량이 그 수량이다
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run bom-set-change-quantity
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { RUN, api, closeBrowser, disconnectPrisma, ensureStagePartner, getPrisma, gotoApp, newSession, num, requireCustomerCreds, signJwt, snap, type E2eSession, type PartnerFixture } from '../helpers';

const RUN_KEY = Date.now().toString(36).toUpperCase();
const TITLE = `E2E 세트 수 변경 ${RUN_KEY}`;
const PARTNER = { mbId: 'e2e-bomsets', orgName: 'e2e세트수협력', country: 'KR', currency: 'KRW', capabilities: ['bom_rfq'] };

/** 줄 — 고른 줄 하나와 고르지 못한 줄 둘(한 세트 2개 · 1개). */
const LINES = [
  { mpn: 'RC0402FR-0710KL', bomQty: 10, unitPrice: 5 },
  { mpn: 'ADM2587EBRWZ', bomQty: 2, unitPrice: null },
  { mpn: 'STM32F103C8T6', bomQty: 1, unitPrice: null },
] as const;

describe.skipIf(!RUN)('세트 수를 바꾼 견적 — 고르지 못한 줄의 수량', () => {
  let session: E2eSession;
  let partner: PartnerFixture;
  let quoteId = '';
  let ids: string[] = [];
  const customer = { mbId: '', isAdmin: false };
  const admin = signJwt({ mbId: 'e2e-admin', isAdmin: true });

  const quantities = async (): Promise<number[]> => {
    const rows = (await getPrisma().spBomQuoteItem.findMany({ where: { quoteId: BigInt(quoteId) }, orderBy: { rowIdx: 'asc' }, select: { orderQty: true } })) as { orderQty: number }[];
    return rows.map((row) => row.orderQty);
  };

  beforeAll(async () => {
    customer.mbId = requireCustomerCreds().id;
    partner = await ensureStagePartner(PARTNER);
    const quote = (await getPrisma().spBomQuote.create({
      data: {
        mbId: customer.mbId, title: TITLE, fileName: 'bom.csv', sourceKind: 'upload', status: 'draft', buildStatus: 'ready', enrichStatus: 'done', procurementMode: 'mass',
        setQty: 1, spareQty: 0, itemsTotal: 50, shippingFee: 0, managementFee: 0, finalTotal: 50, uncostedCount: 2,
        sheets: { create: [{ sheetIndex: 0, sheetName: 'BOM', status: 'parsed', componentCount: LINES.length, selected: true }] },
        items: {
          create: LINES.map((line, rowIdx) => ({
            rowIdx, mpn: line.mpn, bomQty: line.bomQty, orderQty: line.bomQty, sourceSheetIndex: 0, sourceSheetName: 'BOM',
            matchStatus: line.unitPrice === null ? 'none' : 'manual', selectionSource: line.unitPrice === null ? 'none' : 'customer',
            sourceRow: { componentId: `e2e-${String(rowIdx)}`, inputPartNumber: line.mpn, referenceDesignators: [`U${String(rowIdx + 1)}`] },
            ...(line.unitPrice === null ? {} : {
              lineTotalKrw: line.unitPrice * line.bomQty,
              selectedOffer: {
                offerKey: null, supplier: 'digikey', supplierSku: `${line.mpn}-ND`, packaging: 'Cut Tape', breakQty: 1, unitPrice: line.unitPrice, currency: 'KRW', unitPriceKrw: line.unitPrice,
                moq: 1, orderMultiple: null, stock: 100_000, priceBreaks: [{ qty: 1, price: line.unitPrice }], fetchedAt: new Date().toISOString(), pinned: true,
              },
            }),
          })),
        },
      },
      select: { id: true, items: { select: { id: true }, orderBy: { rowIdx: 'asc' } } },
    })) as { id: bigint; items: { id: bigint }[] };
    quoteId = String(quote.id);
    ids = quote.items.map((item) => String(item.id));
    session = await newSession(customer);
  }, 120_000);

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      if (quoteId !== '') {
        await prisma.spBomRfq.deleteMany({ where: { quoteId: BigInt(quoteId) } });
        await prisma.spMailLog.deleteMany({ where: { refType: 'bom_quote', refId: quoteId } });
        await prisma.spBomQuote.deleteMany({ where: { id: BigInt(quoteId), title: TITLE } });
      }
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  }, 60_000);

  test('① 고객이 세트 수를 바꾸면 고르지 못한 줄도 필요 수량이 된다 — 줄일 때도', async () => {
    const page = session.page;
    await gotoApp(page, `/bom/${quoteId}`);
    await page.locator('#bom-results-table').waitFor();
    const sets = page.getByLabel('세트 수량', { exact: true });
    const cell = (mpn: string) => page.locator('#bom-results-table tbody tr').filter({ hasText: mpn }).locator('input[type="number"]');

    await sets.fill('100');
    await sets.press('Tab');
    await expect.poll(() => cell('ADM2587EBRWZ').inputValue(), { message: '저장을 기다리지 않고 화면이 바로 바뀐다' }).toBe('200');
    await expect.poll(quantities, { timeout: 30_000 }).toEqual([1000, 200, 100]);
    await snap(page, 'bom-set-change-quantity');

    await sets.fill('6');
    await sets.press('Tab');
    await expect.poll(quantities, { timeout: 30_000 }).toEqual([60, 12, 6]);
  }, 90_000);

  test('② 앞 세트 수로 남아 있던 옛 초안도 견적을 요청할 때 맞는다', async () => {
    await getPrisma().spBomQuote.update({ where: { id: BigInt(quoteId) }, data: { setQty: 100 } });
    await getPrisma().spBomQuoteItem.updateMany({ where: { quoteId: BigInt(quoteId), selectionSource: 'none' }, data: { orderQty: 2 } });
    const requested = await api(signJwt(customer), 'POST', `/api/bom/quotes/${quoteId}/request`, { title: TITLE });
    expect(requested.status, JSON.stringify(requested.json).slice(0, 300)).toBe(200);
    expect((await quantities()).slice(1)).toEqual([200, 100]);
  });

  test('③ 협력사는 그 수량으로 요청받고, 회신을 고르면 금액 · 주문 수량이 그 수량이다', async () => {
    const started = await api(admin, 'PATCH', `/api/admin/bom-quotes/${quoteId}`, { status: 'reviewing' });
    expect(started.status, JSON.stringify(started.json).slice(0, 300)).toBe(200);
    const sent = await api(admin, 'POST', `/api/admin/bom-quotes/${quoteId}/rfqs`, { partnerIds: [num(partner.id)], itemIds: [ids[1]] });
    expect(sent.status, JSON.stringify(sent.json)).toBe(200);
    const rfq = (await getPrisma().spBomRfq.findFirst({ where: { quoteId: BigInt(quoteId) }, select: { id: true } })) as { id: bigint };

    const partnerToken = signJwt({ mbId: PARTNER.mbId, isAdmin: false });
    const asked = await api(partnerToken, 'GET', `/api/partner/rfqs/${String(rfq.id)}`);
    expect(asked.status, JSON.stringify(asked.json).slice(0, 300)).toBe(200);
    expect(asked.json.data.items.map((item: { mpn: string; orderQty: number }) => [item.mpn, item.orderQty])).toEqual([['ADM2587EBRWZ', 200]]);

    const replied = await api(partnerToken, 'PUT', `/api/partner/rfqs/${String(rfq.id)}`, {
      items: [{ quoteItemId: ids[1], unitPrice: 9_000, replyQty: null, moq: null, stock: 500, dateCode: null, leadTime: null, memo: null }],
    });
    expect(replied.status, JSON.stringify(replied.json).slice(0, 300)).toBe(200);
    const reply = (await getPrisma().spBomRfqItem.findFirst({ where: { rfqId: rfq.id }, select: { id: true } })) as { id: bigint };
    const chosen = await api(admin, 'POST', `/api/admin/bom-quotes/${quoteId}/rfq-selections`, { changes: [{ kind: 'partner', itemId: ids[1], rfqItemId: Number(reply.id) }] });
    expect(chosen.status, JSON.stringify(chosen.json)).toBe(200);
    const row = (await getPrisma().spBomQuoteItem.findUnique({ where: { id: BigInt(ids[1] ?? '0') }, select: { orderQty: true, lineTotalKrw: true, selectionSource: true } })) as { orderQty: number; lineTotalKrw: unknown; selectionSource: string };
    expect({ ...row, lineTotalKrw: Number(row.lineTotalKrw) }).toEqual({ orderQty: 200, lineTotalKrw: 1_800_000, selectionSource: 'partner' });
  });
});
