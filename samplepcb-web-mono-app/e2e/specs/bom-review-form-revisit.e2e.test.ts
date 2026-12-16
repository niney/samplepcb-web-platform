// 스마트 BOM Case 「검토·고객 회신」 폼 — 같은 견적을 다시 열어도 저장된 확정가 · 메모가 폼에 채워져야 한다.
//
// 2026-12-16 결함(Case #1874): 상세가 쿼리 캐시에 남아 있는 채로 Case 화면을 다시 열면(SMT 상세 ↔ Case 열기 왕복,
// 목록 ↔ Case) 폼을 채우는 감시가 한 번도 돌지 않았다 — 저장된 확정가가 빈 칸 + 「확정가 없음」으로 보였고,
// 그대로 저장 · 고객 회신 확정하면 확정가 세 칸과 내부 메모가 null 로 덮어써졌다.
// 지키는 것: ① 처음 열 때 · SPA 안에서 다시 열 때 모두 저장값이 보인다 ② 다시 연 화면에서 [저장]해도 저장값이 그대로다.
//
// 이 실행이 만든 견적 한 건(검토 중 · 확정가 저장됨)만 쓰고 지운다. 메일은 보내지 않는다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run bom-review-form-revisit
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { RUN, closeBrowser, disconnectPrisma, getPrisma, newSession, type E2eSession } from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const OWNER = `e2e-bomform-${RUN_TAG.toLowerCase()}`;
const SAVED = { confirmedShippingFee: 1_000, confirmedManagementFee: 2_000, confirmedTotal: 12_345 } as const;
const ADMIN_MEMO = `E2E 내부 메모 ${RUN_TAG}`;
const ANSWER_NOTE = `E2E 회신 메모 ${RUN_TAG}`;

describe.skipIf(!RUN)('스마트 BOM Case 검토 폼 — 다시 열어도 저장값을 채운다', () => {
  let session: E2eSession;
  let quoteId = 0n;

  const offer = (sku: string, price: number) => ({
    offerKey: `ok2:e2e-${sku}`, supplier: 'digikey', supplierSku: sku, packaging: 'Cut Tape', breakQty: 1, unitPrice: price, currency: 'KRW',
    unitPriceKrw: price, moq: 1, orderMultiple: null, stock: 5000, priceBreaks: [{ qty: 1, price }], fetchedAt: '2026-12-16T00:00:00.000Z', pinned: false,
  });
  const item = (rowIdx: number, mpn: string, price: number) => ({
    rowIdx, mpn, bomQty: 1, orderQty: 5, matchStatus: 'auto', selectionSource: 'auto', selectedOffer: offer(`${mpn}-ND`, price),
    lineTotalKrw: price * 5, sourceRow: { referenceDesignators: [`R${String(rowIdx)}`], inputPartNumber: mpn }, sourceSheetIndex: 0, sourceSheetName: 'S0',
  });

  const stored = async () =>
    (await getPrisma().spBomQuote.findUnique({
      where: { id: quoteId },
      select: { confirmedShippingFee: true, confirmedManagementFee: true, confirmedTotal: true, adminMemo: true, answerNote: true },
    })) as { confirmedShippingFee: unknown; confirmedManagementFee: unknown; confirmedTotal: unknown; adminMemo: string | null; answerNote: string | null };

  const readForm = async () => {
    const { page } = session;
    await page.locator('#bom-confirmed-total').waitFor({ state: 'visible' });
    return {
      shipping: await page.locator('#bom-confirmed-shipping').inputValue(),
      management: await page.locator('#bom-confirmed-management').inputValue(),
      total: await page.locator('#bom-confirmed-total').inputValue(),
      answerNote: await page.locator('#bom-answer-note').inputValue(),
      adminMemo: await page.locator('#bom-admin-memo').inputValue(),
      noPriceAlert: await page.getByText('확정가 없음 — 고객은 예상 금액만', { exact: false }).count(),
    };
  };
  const expectSavedForm = async (label: string) => {
    expect(await readForm(), label).toEqual({
      shipping: String(SAVED.confirmedShippingFee),
      management: String(SAVED.confirmedManagementFee),
      total: String(SAVED.confirmedTotal),
      answerNote: ANSWER_NOTE,
      adminMemo: ADMIN_MEMO,
      noPriceAlert: 0,
    });
  };

  beforeAll(async () => {
    const quote = (await getPrisma().spBomQuote.create({
      data: {
        mbId: OWNER, title: `E2E-검토폼-${RUN_TAG}`, fileName: 'bom.xlsx', sourceKind: 'upload', status: 'reviewing', buildStatus: 'ready', enrichStatus: 'done',
        procurementMode: 'sample', setQty: 5, spareQty: 0, itemsTotal: 660, shippingFee: 0, managementFee: 0, finalTotal: 660, uncostedCount: 0,
        requestedAt: new Date(), adminMemo: ADMIN_MEMO, answerNote: ANSWER_NOTE, ...SAVED,
        sheets: { create: [{ sheetIndex: 0, sheetName: 'S0', status: 'parsed', componentCount: 2, selected: true }] },
        items: { create: [item(0, `E2E-FR-${RUN_TAG}`, 12), item(1, `E2E-FC-${RUN_TAG}`, 120)] },
      },
      select: { id: true },
    })) as { id: bigint };
    quoteId = quote.id;
    session = await newSession({ mbId: 'e2e-admin', isAdmin: true }, { localStorage: { 'sp-theme': 'light' } });
  });

  afterAll(async () => {
    try {
      if (quoteId !== 0n) await getPrisma().spBomQuote.deleteMany({ where: { id: quoteId, mbId: OWNER } });
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  });

  test('① 처음 열 때와 목록을 다녀와 다시 열 때 모두 저장된 확정가 · 메모가 보인다', async () => {
    const { page, pageErrors } = session;
    await page.goto(`/app/admin/smartbom/cases/${String(quoteId)}`);
    await expectSavedForm('처음 열기');

    // SPA 안에서 다른 화면으로 갔다가 돌아온다 — 상세는 쿼리 캐시에서 바로 나온다(결함 재현 경로).
    await page.locator('[data-slot="sidebar"] a[href="/app/admin/smartbom/quotes"]').first().click();
    await page.getByRole('heading', { name: '견적관리', exact: true }).waitFor();
    await page.goBack();
    await page.waitForURL(new RegExp(`/smartbom/cases/${String(quoteId)}`));
    await expectSavedForm('목록을 다녀와 다시 열기');
    expect(pageErrors).toEqual([]);
  });

  test('② 다시 연 화면에서 [저장]해도 확정가 · 메모가 그대로다', async () => {
    const { page } = session;
    const saved = page.waitForResponse(
      (res) => res.request().method() === 'PATCH' && res.url().includes(`/api/admin/bom-quotes/${String(quoteId)}`),
    );
    await page.getByRole('button', { name: '저장', exact: true }).click();
    expect((await saved).status()).toBe(200);
    const row = await stored();
    expect({
      confirmedShippingFee: Number(row.confirmedShippingFee),
      confirmedManagementFee: Number(row.confirmedManagementFee),
      confirmedTotal: Number(row.confirmedTotal),
      adminMemo: row.adminMemo,
      answerNote: row.answerNote,
    }).toEqual({ ...SAVED, adminMemo: ADMIN_MEMO, answerNote: ANSWER_NOTE });
  });
});
