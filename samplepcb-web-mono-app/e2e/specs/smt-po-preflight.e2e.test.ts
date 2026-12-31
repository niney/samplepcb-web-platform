import { afterAll, describe, expect, test } from 'vitest';
import {
  RUN, SMT_JOURNEY_ADMIN, api, cleanupSmtJourney, closeBrowser, confirmSmtBomPart, confirmSmtReview,
  disconnectPrisma, getPrisma, gotoApp, newSession, num, openSmtJourney, orderSmtByFixture,
  priceSmtPcbPart, quoteBomPartByPartner, receiveSmtQuote, smtFutureDate, smtResidueTotal,
  tryIssueBomPo, type ApiResult, type SmtJourney,
} from '../helpers';

const tag = Date.now().toString(36).toUpperCase();

// 이 시험이 만든 진행 건의 잠금에서 발행 요청이 실제로 기다리기 시작한 뒤부터 시간을 잰다.
async function holdDuringIssue(
  quoteId: bigint,
  start: () => Promise<void>,
  whileWaiting: (tx: ReturnType<typeof getPrisma>) => Promise<void>,
): Promise<void> {
  const db = getPrisma();
  await db.$transaction(async (tx: ReturnType<typeof getPrisma>) => {
    await tx.$queryRaw`SELECT id FROM sp_bom_quote WHERE id = ${quoteId} FOR UPDATE`;
    await start();
    await expect.poll(async () => {
      const waiting = await db.$queryRaw`
        SELECT ID FROM information_schema.PROCESSLIST WHERE ID <> CONNECTION_ID()
          AND DB = DATABASE() AND INFO LIKE 'SELECT id FROM sp_bom_quote WHERE id = % FOR UPDATE%'
      ` as unknown[];
      return waiting.length;
    }, { timeout: 10_000 }).toBeGreaterThan(0);
    await whileWaiting(tx);
  }, { timeout: 25_000 });
}

async function reply(j: SmtJourney, quoteId: bigint): Promise<void> {
  const at = `/api/admin/bom-quotes/${String(quoteId)}/rfqs`;
  const sent = await api(j.A(), 'POST', at, { partnerIds: [num(j.partner.id)] });
  expect(sent.status).toBe(200);
  const rfqs = (await api(j.A(), 'GET', at)).json.data.rfqs as { partnerId: number; rfqId: number }[];
  const rfq = rfqs.find((entry) => entry.partnerId === num(j.partner.id));
  if (!rfq) throw new Error('협력사 견적요청이 없습니다.');
  const target = `/api/partner/rfqs/${String(rfq.rfqId)}`;
  const rows = (await api(j.P(), 'GET', target)).json.data.items as { quoteItemId: string; orderQty: number }[];
  expect(rows).toHaveLength(2);
  const result = await api(j.P(), 'PUT', target, {
    items: rows.map((item, index) => ({
      quoteItemId: item.quoteItemId, unitPrice: 50 + index, replyQty: item.orderQty,
      moq: 1, stock: 999, dateCode: '25+', leadTime: '재고', memo: null,
    })),
    deliveryDate: smtFutureDate(7), memo: '발주 전 조회 시험',
  });
  expect(result.status).toBe(200);
}

describe.skipIf(!RUN)('SMT 발주 미리보기', () => {
  afterAll(async () => {
    await closeBrowser();
    await disconnectPrisma();
  });

  test('결제 후 회신을 선정하면 새 구매처가 보이고 잠금이 6초 뒤 풀려도 한 번에 발행된다', async () => {
    const session = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
    const { page } = session;
    const j = await openSmtJourney({ tag, key: 'FRESH', title: `E2E-발주목록-${tag}` });
    try {
      await receiveSmtQuote(j);
      await priceSmtPcbPart(j.A(), j.orderId);
      await confirmSmtBomPart(j.A(), j.orderId, 20_000);
      await confirmSmtReview(j);
      await orderSmtByFixture(j, `E2E-${tag}`);
      const id = j.cloneId;
      if (!id) throw new Error('부품 진행 건이 없습니다.');
      // 결제 후 부품 진행 건을 다시 검토하는 상태로 준비한다.
      await getPrisma().spBomQuote.update({
        where: { id }, data: { status: 'reviewing', answeredAt: null, answerNote: null, confirmedTotal: null },
      });
      await reply(j, id);
      const at = `/api/admin/bom-quotes/${String(id)}/pos`;
      const list = () => page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(at) && r.ok());
      const initial = list();
      await gotoApp(page, `/admin/smartbom/cases/${String(id)}`);
      await initial;
      await page.getByRole('button', { name: '공급사 비교·선정', exact: true }).click();
      const boxes = page.getByLabel(new RegExp(`${j.partner.name}.* 회신 선정$`));
      await expect.poll(() => boxes.count()).toBe(2);
      for (const box of await boxes.all()) await box.click();
      const apply = page.getByRole('button', { name: '선정 적용', exact: true });
      await Promise.all([list(), apply.click()]);
      await apply.waitFor({ state: 'detached' });
      await Promise.all([list(), page.getByRole('button', { name: '발주서 생성', exact: true }).click()]);
      const dialog = page.getByRole('dialog').filter({ hasText: '발주서 생성' });
      const group = dialog.getByTestId(`bom-po-group-${String(j.partner.id)}`);
      expect(await group.innerText()).toContain('505원');
      expect(await group.getByRole('checkbox').isChecked()).toBe(true);
      expect(await dialog.getByText('DigiKey', { exact: true }).count()).toBe(0);
      const issued = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(at));
      await holdDuringIssue(
        id,
        () => dialog.getByRole('button', { name: '발주서 발행 (1곳)' }).click(),
        () => new Promise((resolve) => setTimeout(resolve, 6_000)),
      );
      expect((await issued).status()).toBe(200);
      const pos = await getPrisma().spBomPo.findMany({ where: { quoteId: id }, select: { partnerId: true, totalAmount: true } });
      expect(pos).toEqual([{ partnerId: j.partner.id, totalAmount: 505 }]);
      expect(session.pageErrors).toEqual([]);
    } finally {
      await session.close();
      expect(smtResidueTotal(await cleanupSmtJourney(j))).toBe(0);
    }
  });

  test('잠금을 기다리는 동안 수량이 바뀌면 거절하고, 새 조건으로 동시에 두 번 발행해도 한 장만 저장한다', async () => {
    const j = await openSmtJourney({ tag, key: 'DOUBLE', title: `E2E-동시발주-${tag}` });
    try {
      await receiveSmtQuote(j);
      await priceSmtPcbPart(j.A(), j.orderId);
      await quoteBomPartByPartner(j);
      await confirmSmtReview(j);
      await orderSmtByFixture(j, `E2E-${tag}`);
      const id = j.cloneId;
      if (!id) throw new Error('부품 진행 건이 없습니다.');
      let pending!: Promise<ApiResult>;
      await holdDuringIssue(id, async () => {
        pending = tryIssueBomPo(j);
      }, async (tx) => {
        // 상위 BOM 수정 시각이 그대로인 결제 후 변경도 품목 버전으로 잡아야 한다.
        const changed = await tx.spBomQuoteItem.updateMany({
          where: { quoteId: id, rowIdx: 0 }, data: { orderQty: { increment: 1 } },
        });
        expect(changed.count).toBe(1);
      });
      const rejected = await pending;
      expect([rejected.status, rejected.json.error]).toEqual([409, 'PO_PREVIEW_CHANGED']);
      expect(await getPrisma().spBomPo.count({ where: { quoteId: id } })).toBe(0);
      const results: ApiResult[] = await Promise.all([tryIssueBomPo(j), tryIssueBomPo(j)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)?.json.error).toBe('ALREADY_ISSUED');
      expect(await getPrisma().spBomPo.count({ where: { quoteId: id } })).toBe(1);
    } finally {
      expect(smtResidueTotal(await cleanupSmtJourney(j))).toBe(0);
    }
  });
});
