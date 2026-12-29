// 담당자가 확정한 견적은 말없이 풀리지 않는다 (docs/SMARTSMT_INTEGRATION.md §33)
//
// 확정한 의뢰(주문 전)에 새 견적을 받으면 확정이 풀린다. SmartSMT 는 보내기 직전에 그 의뢰를 읽어 고객이 본 확정과 견주지만, 읽지 못하면 그대로 보내고
// 읽은 뒤에 담당자가 확정하면 모르고 보낸다. 그래서 우리도 견준다 — 고객이 본 확정이 지금 확정일 때만 받는다. 본 확정은 견적에 함께 온 `confirmed`,
// 오지 않았으면 방금 알려 준 것이다.
// 무엇을 지키는가:
//   ① 의뢰를 읽지 않고 보낸 견적 — 409 CONFIRM_CHANGED. 확정 · 금액 · 견적 수가 그대로고, 「연동 상태」에 왜 받지 않았는지 남는다
//   ② 읽은 뒤에 담당자가 다시 확정한 것, 우리 되받기 도구만 읽어 간 것도 받지 않는다. 다른 창이 지금 확정을 읽어 갔어도 함께 온 본 확정이 옛것이면 같다
//   ③ 관리자의 [다시 가져오기]도 확정한 의뢰면 무엇이 풀리는지 보이며 먼저 묻는다 — 그만두면 가져오지 않고, 묻는 사이 다시 확정했으면 다시 묻는다
//   ④ 지금 확정을 읽고 보낸 견적(고객이 확정 견적을 보고 고쳐 다시 요청한 것)은 전과 같이 받는다 — 확정이 풀리고 새 견적이 지금 견적이 된다
//   ⑤ 지금 확정을 본 창이 보낸 견적은 직전에 읽지 못했어도 받는다
//
// ③ 은 화면만 본다(가져오기 응답을 흉내 낸다 — 진짜 주소는 SmartSMT 서버라 부르지 않는다). 서버의 판정은 apps/api 의 smartsmt-pull.test.ts 가 본다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-confirm-guard
// 사전: API(3333) · 웹(5173) · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 협력1 조직 · e2e 고객 계정
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  SMT_JOURNEY_ADMIN,
  api,
  askSmtOrder,
  cleanupSmtJourney,
  closeBrowser,
  confirmSmtBomPart,
  confirmSmtReview,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  newSession,
  openSmtJourney,
  priceSmtPcbPart,
  receiveSmtQuote,
  sendSmtQuote,
  smtResidueTotal,
  snap,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const TAG = Date.now().toString(36).toUpperCase();

interface Now {
  quoteCount: number;
  latestQuote: { quoteId: string; review: { status: string; total: unknown } | null } | null;
}

describe.skipIf(!RUN)('확정한 견적 지키기', () => {
  let session: E2eSession;
  let j: SmtJourney;
  let confirmed: Now;

  /** 의뢰의 지금 — 견적 수 · 마지막 견적 · 그 확정. */
  const now = async (): Promise<Now> =>
    (await getPrisma().spSmtOrder.findUnique({
      where: { orderId: j.orderId },
      select: { quoteCount: true, latestQuote: { select: { quoteId: true, review: { select: { status: true, total: true } } } } },
    })) as unknown as Now;
  const refusal = (sent: { status: number; json: unknown }): unknown[] => [sent.status, (sent.json as { detail?: { reason?: string } } | null)?.detail?.reason];
  const openQuote = async (): Promise<void> => {
    await gotoApp(session.page, `/admin/smt/quotes/${String(j.quoteRowId)}?_t=${String(Date.now())}`);
    await session.page.getByTestId('smt-review-panel').waitFor();
  };
  const panelStatus = async (): Promise<string> => (await session.page.getByTestId('smt-panel-status').innerText()).trim();

  beforeAll(async () => {
    session = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
    session.page.setDefaultTimeout(15_000);
    j = await openSmtJourney({ tag: TAG, key: 'GUARD', title: `E2E-확정-${TAG}` });
    await receiveSmtQuote(j);
    await priceSmtPcbPart(j.A(), j.orderId);
    await confirmSmtBomPart(j.A(), j.orderId, 20_000);
    await confirmSmtReview(j);
    confirmed = await now();
    expect(confirmed).toMatchObject({ quoteCount: 1, latestQuote: { review: { status: 'confirmed' } } });
  });

  afterAll(async () => {
    try {
      const left = await cleanupSmtJourney(j);
      expect(smtResidueTotal(left), JSON.stringify(left)).toBe(0);
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  });

  test('① 의뢰를 읽지 않고 보낸 견적은 받지 않는다 — 확정이 그대로고 까닭이 수신 기록에 남는다', async () => {
    expect(refusal(await sendSmtQuote(j, undefined, false))).toEqual([409, 'CONFIRM_CHANGED']);
    expect(await now()).toEqual(confirmed);
    await openQuote();
    expect(await panelStatus()).toBe('확정');

    const { page } = session;
    await gotoApp(page, `/admin/smt/link?_t=${String(Date.now())}`);
    const row = page.getByRole('row').filter({ hasText: j.orderId }).filter({ hasText: 'CONFIRM_CHANGED' });
    await row.waitFor();
    expect(await row.innerText()).toContain('담당자가 확정한 의뢰입니다. 보내기 직전에 의뢰를 다시 읽고 보내 주십시오');
    await snap(page, 'smt-guard-log');
  });

  test('② 읽은 뒤에 다시 확정했거나, 우리 되받기 도구만 읽어 간 것이면 받지 않는다', async () => {
    // SmartSMT 가 읽어 갔다 — 그 직후 담당자가 배송비를 더해 다시 확정했다.
    const told = await askSmtOrder(j.secret, j.orderId, j.owner);
    expect([told.status, told.json.data.review_status]).toEqual([200, 'CONFIRMED']);
    await confirmSmtReview(j, { blockAmounts: { SHIPPING: 9_000 } });
    const again = await now();
    expect(String(again.latestQuote?.review?.total)).not.toBe(String(confirmed.latestQuote?.review?.total));
    expect(refusal(await sendSmtQuote(j, undefined, false))).toEqual([409, 'CONFIRM_CHANGED']);

    // 되받기 도구가 지금 확정을 읽어 갔지만 SmartSMT 는 읽지 않았다.
    expect((await askSmtOrder(j.secret, j.orderId, j.owner, { 'x-samplepcb-replay': '1' })).status).toBe(200);
    expect(refusal(await sendSmtQuote(j, undefined, false))).toEqual([409, 'CONFIRM_CHANGED']);

    // 다른 창이 지금 확정을 막 읽어 갔다 — 함께 온 본 확정이 앞의 것이거나, 확정을 보지 않은 창이면 받지 않는다.
    const { quote_id, confirmed_at } = told.json.data as { quote_id: string; confirmed_at: string };
    for (const seen of [{ quote_id, confirmed_at }, null]) {
      expect((await askSmtOrder(j.secret, j.orderId, j.owner)).json.data.confirmed_at).not.toBe(confirmed_at);
      expect(refusal(await sendSmtQuote(j, undefined, false, seen))).toEqual([409, 'CONFIRM_CHANGED']);
    }
    expect(await now()).toEqual(again);
  });

  test('③ [다시 가져오기] — 확정한 의뢰면 먼저 묻고, 그만두면 가져오지 않는다. 묻는 사이 다시 확정했으면 다시 묻는다', async () => {
    const { page } = session;
    const asked: unknown[] = [];
    const FIRST = { quoteId: 'Q-KEPT', confirmedAt: '2026-12-28T05:48:14.123Z', total: 849_327, currency: 'KRW' };
    const AGAIN = { ...FIRST, confirmedAt: '2026-12-28T05:52:32.456Z', total: 900_000 };
    await page.route('**/api/admin/smt/pull', async (route) => {
      const body = route.request().postDataJSON() as { orderId: string; replaceConfirmedAt?: string };
      asked.push(body);
      await (body.replaceConfirmedAt === AGAIN.confirmedAt
        ? route.fulfill({ json: { result: true, data: { quoteId: 'Q-SAME', orderId: body.orderId, duplicate: true } } })
        : route.fulfill({
            status: 409,
            json: { error: 'QUOTE_CONFIRMED', message: '담당자가 확정한 견적이 있습니다', confirmed: body.replaceConfirmedAt === undefined ? FIRST : AGAIN },
          }));
    });
    try {
      await openQuote();
      const dialog = page.getByRole('alertdialog');
      await page.getByRole('button', { name: '다시 가져오기' }).click();
      await dialog.waitFor();
      expect(await dialog.innerText()).toContain('지금 확정: 849,327원 (2026-12-28 14:48)');
      expect(await dialog.innerText()).toContain('이 확정이 풀려 고객에게 「검토 중」으로 보이고');
      await snap(page, 'smt-guard-pull');
      await dialog.getByRole('button', { name: '취소' }).click();
      await dialog.waitFor({ state: 'detached' });
      expect(asked).toEqual([{ orderId: j.orderId }]);
      expect(await page.getByRole('alert').count()).toBe(0);

      await page.getByRole('button', { name: '다시 가져오기' }).click();
      await dialog.getByRole('button', { name: '확정 풀고 가져오기' }).click();
      // 그사이 다른 담당자가 다시 확정했다 — 앞의 대답으로 풀지 않고, 새 금액과 시각을 보이며 다시 묻는다.
      await dialog.getByText('그사이 다시 확정했습니다').waitFor();
      expect(await dialog.innerText()).toContain('지금 확정: 900,000원 (2026-12-28 14:52)');
      await snap(page, 'smt-guard-pull-again');
      await dialog.getByRole('button', { name: '확정 풀고 가져오기' }).click();
      await page.getByText('이미 받아 둔 견적입니다').waitFor();
      expect(asked.slice(1)).toEqual([
        { orderId: j.orderId },
        { orderId: j.orderId, replaceConfirmedAt: FIRST.confirmedAt },
        { orderId: j.orderId, replaceConfirmedAt: AGAIN.confirmedAt },
      ]);

      // 목록의 [견적서 가져오기]도 같다 — 묻는 창이 입력 창 위에 뜬다.
      await gotoApp(page, `/admin/smt/quotes?_t=${String(Date.now())}`);
      await page.getByRole('button', { name: '견적서 가져오기' }).click();
      const prompt = page.getByRole('dialog', { name: '견적서 가져오기' });
      await prompt.getByRole('textbox').fill(j.orderId);
      await prompt.getByRole('button', { name: '가져오기', exact: true }).click();
      await dialog.waitFor();
      await dialog.getByRole('button', { name: '취소' }).click();
      await prompt.waitFor({ state: 'detached' });
      expect(asked).toHaveLength(5);
    } finally {
      await page.unroute('**/api/admin/smt/pull');
    }
    expect(session.pageErrors).toEqual([]);
  });

  test('④ 지금 확정을 읽고 보낸 견적은 받는다 — 확정이 풀리고 새 견적이 지금 견적이 된다', async () => {
    const sent = await sendSmtQuote(j);
    expect([sent.status, JSON.stringify(sent.json)]).toEqual([200, expect.stringContaining('"duplicate":false')]);
    const after = await now();
    expect(after).toMatchObject({ quoteCount: 2, latestQuote: { review: null } });
    expect(after.latestQuote?.quoteId).not.toBe(confirmed.latestQuote?.quoteId);
    // 확정이 풀린 의뢰는 지킬 것이 없다 — 읽지 않고 보내도 받는다(처음 요청과 같다).
    expect((await sendSmtQuote(j, undefined, false)).status).toBe(200);
    const list = (await api(j.C(), 'GET', '/api/smt/orders')).json as { data: { items: { orderId: string; reviewStatus: string }[] } };
    expect(list.data.items.find((item) => item.orderId === j.orderId)?.reviewStatus).toBe('reviewing');
  });

  test('⑤ 지금 확정을 본 창이 보낸 견적은 직전에 읽지 못했어도 받는다', async () => {
    await receiveSmtQuote(j);
    await confirmSmtReview(j);
    const kept = await now();
    expect(kept.latestQuote?.review?.status).toBe('confirmed');
    // 창을 열 때 읽은 확정이다 — 보내기 직전에 읽은 것이 아니므로 우리 기록에는 남기지 않는다(머리글).
    const { quote_id, confirmed_at } = (await askSmtOrder(j.secret, j.orderId, j.owner, { 'x-samplepcb-replay': '1' })).json.data as { quote_id: string; confirmed_at: string };
    // 시각이 같아도 다른 견적의 확정이면 이 확정을 본 것이 아니다.
    expect(refusal(await sendSmtQuote(j, undefined, false, { quote_id: `${quote_id}-other`, confirmed_at }))).toEqual([409, 'CONFIRM_CHANGED']);
    expect((await sendSmtQuote(j, undefined, false, { quote_id, confirmed_at })).status).toBe(200);
    expect(await now()).toMatchObject({ quoteCount: kept.quoteCount + 1, latestQuote: { review: null } });
  });
});
