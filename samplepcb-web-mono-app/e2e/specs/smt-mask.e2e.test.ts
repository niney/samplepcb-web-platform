// SMT 의뢰의 메탈마스크 — 「메탈마스크」 메뉴 (docs/SMARTSMT_INTEGRATION.md §19)
//
// 메탈마스크는 PCB 와 같은 협력 프로세스를 타되 SMT 의뢰에서만 들어온다. 화면은 PCB 화면을 그대로 쓰고 "SMT 의뢰의 메탈마스크"만 거른다.
// 주문 · 결제 · 고객 배송은 SMT 에서 한다. 여기서 보는 것:
//
//   M01 수신        Case(metalMask)가 기본 사양 · 제조 파일 사본과 함께 생긴다. 협력사가 읽는 요청사항에 판매가 이야기가 없다
//   M02 출처        PCB 메뉴의 목록(all · direct · smt)에는 없고 메탈마스크 메뉴(stencil)에만 있다. PCB 파트는 그 반대다
//   M03 금액 규칙    등록 전에는 SmartSMT 금액으로 보낸다 → 등록하면 그 줄(STN-01)이 공급가로 바뀐다 → 보낸 견적은 풀리지 않는다   [API]
//   M04 화면 — 견적  메뉴 → 요청 대기 → Case(공급가 등록 · 견적서 없음) → SMT 견적서 표의 잠긴 줄                        [관리자 화면]
//   M05 주소        PCB 주소로 연 메탈마스크 Case 는 메탈마스크 메뉴로, 메탈마스크 주소로 연 PCB Case 는 PCB 메뉴로 바로잡힌다  [관리자 화면]
//   M06 주문 뒤      공급가는 잠기고(주문 금액이 정해졌다) 선정 · 발주만 한다. 선정하면 확정가 대기에 서지 않는다
//   M07 협력사       좌표파일 없이 확인을 요청할 수 있다 — 화면이 필수라고 말하지 않는다                                [협력사 화면]
//   M08 이행        SMT 메뉴의 탭 · 송금 · 선적에 같은 건이 서고, 입고하면 자재 게이트의 메탈마스크가 채워진다             [관리자 화면]
// 끝나면 이 실행이 만든 것을 지우고 잔재 0 을 확인한다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-mask
// 사전: API(3333) · 웹(5173) · nginx · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품 · 협력1 조직 · e2e 고객 계정
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  api,
  approveAndProduceMask,
  cleanupSmtJourney,
  closeBrowser,
  confirmSmtReview,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  issueMaskPo,
  newSession,
  openSmtJourney,
  orderSmtByFixture,
  quoteBomPartByPartner,
  quoteMaskByPartner,
  quotePcbPartByPartner,
  receiveMask,
  receiveSmtQuote,
  requestMaskReview,
  saveSmtReview,
  shipMask,
  smtAssembly,
  smtDetail,
  smtResidueTotal,
  snap,
  tryIssueMaskPo,
  SMT_JOURNEY_ADMIN,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const TITLE = `E2E-마스크-${RUN_TAG}`;
const BUYER = `E2E SMT MASK ${RUN_TAG}`;
const PCB_FINAL = 95_700;
const BOM_CONFIRMED = 20_000;
const MASK_SUPPLY = 100_000;
// 직접공정비 150,000(메탈마스크 120,000 + 나머지 30,000) → 간접비 8% · 이윤 10% → 178,200. 메탈마스크가 100,000 이면 154,440.
const REST = 87_000 + BOM_CONFIRMED + 5_000;
const TOTAL_BEFORE = Math.round((178_200 + REST) * 1.1);
const TOTAL_AFTER = Math.round((154_440 + REST) * 1.1);

describe.skipIf(!RUN)('SMT 의뢰의 메탈마스크 — PCB 와 같은 프로세스, 다른 메뉴', () => {
  let j: SmtJourney;
  let admin: E2eSession;
  let partner: E2eSession;
  let broken = false;
  const step = (name: string, run: () => Promise<void>, timeout = 180_000): void => {
    test(name, async (ctx) => {
      if (broken) return ctx.skip();
      try {
        await run();
      } catch (error) {
        broken = true;
        throw error;
      }
    }, timeout);
  };
  const data = async <T = any>(path: string): Promise<T> => {
    const res = await api(j.A(), 'GET', path);
    expect(res.status, `${path}: ${JSON.stringify(res.json).slice(0, 300)}`).toBe(200);
    return (res.json as { data: T }).data;
  };
  const inCases = async (origin: string, specId: bigint | null, tab = 'all'): Promise<boolean> =>
    (await data<{ items: { specId: number }[] }>(`/api/admin/pcb-cases?tab=${tab}&origin=${origin}&pageSize=100&q=${encodeURIComponent(TITLE)}`)).items.some(
      (row) => row.specId === Number(specId),
    );
  const maskPrice = (supply: number) =>
    api(j.A(), 'PATCH', `/api/admin/pcb-projects/${String(j.maskSpecId)}/price`, { finalPrice: supply + Math.round(supply * 0.1) });
  /** 지금 견적의 메탈마스크 줄에 박힌 값 · 확정 상태. */
  const reviewOf = async (): Promise<{ status: string; lineAmounts: Record<string, number>; totals: { total: number } } | null> =>
    (await data<{ review: any }>(`/api/admin/smt/quotes/${String(j.quoteRowId)}`)).review;
  /** 고객에게 가는 확정 견적서의 메탈마스크 줄. */
  const sentMaskLine = async (): Promise<unknown> => {
    const row = (await getPrisma().spSmtReview.findUnique({ where: { quoteRefId: j.quoteRowId }, select: { confirmedEnvelope: true } })) as { confirmedEnvelope: unknown };
    const envelope = (typeof row.confirmedEnvelope === 'string' ? JSON.parse(row.confirmedEnvelope) : row.confirmedEnvelope) as { quote: { lines: { code: string }[] } };
    return envelope.quote.lines.find((line) => line.code === 'STN-01');
  };
  const text = async (session: E2eSession, selector = 'main'): Promise<string> => (await session.page.locator(selector).first().innerText()).replace(/\s+/g, ' ');

  beforeAll(async () => {
    j = await openSmtJourney({ tag: RUN_TAG, key: 'MSK', title: TITLE });
    admin = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
    partner = await newSession({ mbId: j.partner.mbId ?? '' });
  });

  afterAll(async () => {
    let left = null as Awaited<ReturnType<typeof cleanupSmtJourney>> | null;
    try {
      if (j !== undefined) left = await cleanupSmtJourney(j);
    } finally {
      await partner?.close();
      await admin?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
    if (left !== null) expect(smtResidueTotal(left), `정리 뒤 잔재(${j.orderId}) ${JSON.stringify(left)}`).toBe(0);
  }, 180_000);

  step('M01 수신 — 메탈마스크 Case 가 기본 사양 · 제조 파일 사본과 함께 생긴다', async () => {
    await receiveSmtQuote(j);
    expect(j.maskSpecId).not.toBeNull();
    const spec = (await getPrisma().spOrderSpec.findUnique({ where: { id: j.maskSpecId ?? 0n } })) as any;
    expect(spec).toMatchObject({ mbId: null, ctId: null, category: 'metalMask', quoteStatus: 'rfq', finalPrice: null, projectName: `[SMT 메탈마스크] ${TITLE}` });
    expect(spec.specJson).toMatchObject({ framework: 'nonFramework', size: '300x400', stThickness: '0.12', stencilSide: 'Both Side' });
    expect(await getPrisma().spFile.count({ where: { refType: 'sp_order_spec', refId: j.maskSpecId ?? 0n, fileType: 'gerber' } })).toBe(1);
    expect(spec.message).toContain('SMT 조립용 메탈마스크');
    for (const word of ['원가', '판매가', '확정 견적서']) expect(spec.message, '협력사도 읽는 글이다').not.toContain(word);
  });

  step('M02 출처 — PCB 메뉴에는 없고 메탈마스크 메뉴에만 있다', async () => {
    for (const [origin, mask, pcb] of [['all', false, true], ['direct', false, false], ['smt', false, true], ['stencil', true, false]] as const) {
      expect(await inCases(origin, j.maskSpecId), `${origin} 의 메탈마스크`).toBe(mask);
      expect(await inCases(origin, j.specId), `${origin} 의 PCB`).toBe(pcb);
    }
    expect(await inCases('stencil', j.maskSpecId, 'todo_rfq'), '요청 대기').toBe(true);
  });

  step('M03 금액 — 등록 전에도 보낼 수 있고, 등록하면 그 줄이 바뀐다. 보낸 견적은 풀리지 않는다', async () => {
    await quotePcbPartByPartner(j, { finalPrice: PCB_FINAL });
    await quoteBomPartByPartner(j, { confirmedTotal: BOM_CONFIRMED });
    expect(await confirmSmtReview(j)).toBe(TOTAL_BEFORE);
    expect((await reviewOf())?.lineAmounts).not.toHaveProperty('STN-01');

    // 보낸 뒤에 공급가를 등록한다 — 고객이 본 금액은 그대로고, 다시 보낼 때 바뀐다.
    await quoteMaskByPartner(j, { partnerPrice: 70_000, supply: MASK_SUPPLY });
    expect((await smtDetail(j)).trackPrices.find((track) => track.kind === 'stencil')).toMatchObject({ block: null, line: 'STN-01', state: 'confirmed', amount: MASK_SUPPLY, trackPrice: 110_000 });
    expect(await reviewOf()).toMatchObject({ status: 'confirmed', totals: { total: TOTAL_BEFORE } });
    const mine = await api(j.C(), 'GET', '/api/smt/orders?pageSize=100');
    expect((mine.json as any).data.items.find((item: any) => item.orderId === j.orderId)).toMatchObject({ orderable: true, confirmedTotal: TOTAL_BEFORE });

    // 화면이 다른 값을 보내도 등록한 공급가가 선다.
    expect((await saveSmtReview(j, true, { lineAmounts: { 'STN-01': 1 } })).status).toBe(200);
    expect(await reviewOf()).toMatchObject({ status: 'confirmed', lineAmounts: { 'STN-01': MASK_SUPPLY }, totals: { total: TOTAL_AFTER } });
    // 고객 견적서의 단가 · 식도 등록한 공급가다 — 받은 120,000원이 남지 않는다(§30).
    expect(await sentMaskLine()).toMatchObject({ amount: MASK_SUPPLY, unit_price: MASK_SUPPLY, count: 1, formula: '100,000원 × 1 SET' });
  });

  step('M04 화면 — 메탈마스크 메뉴에서 Case 를 열어 공급가를 고치면 SMT 견적서 표의 줄이 그 값으로 잠긴다', async () => {
    const { page } = admin;
    await gotoApp(page, '/admin/metalmask/cases?tab=all');
    await page.getByRole('link', { name: '메탈마스크', exact: true }).first().waitFor();
    for (const section of ['cases', 'rfqs', 'pos', 'remittances', 'shipments']) await page.locator(`a[data-menu="mask-${section}"]`).waitFor();
    const row = page.locator('main tbody tr').filter({ hasText: `[SMT 메탈마스크] ${TITLE}` });
    await row.waitFor();
    // 목록의 금액은 공급가다(저장은 부가세 포함 110,000).
    expect(await row.innerText()).toContain('100,000');
    expect(await row.innerText(), '단계 이름도 메탈마스크의 것이다').toContain('공급가 등록');
    await snap(page, 'smt-mask-cases');

    await gotoApp(page, '/admin/metalmask/rfqs?tab=priced');
    await page.getByRole('heading', { name: '메탈마스크 견적요청' }).waitFor();
    await page.locator('main tbody tr').filter({ hasText: TITLE }).first().waitFor();
    await snap(page, 'smt-mask-rfqs');
    await page.locator('main tbody tr').filter({ hasText: TITLE }).first().click();
    await page.waitForURL((url) => url.pathname.endsWith(`/admin/metalmask/cases/${String(j.maskSpecId)}`));
    await page.locator('[data-mask-price]').waitFor();
    expect((await page.locator('[data-mask-supply]').innerText()).trim()).toContain('100,000');
    const body = await text(admin);
    expect(body).toContain('메탈마스크 파트입니다');
    expect(body, '고객에게 견적서를 따로 내지 않는다').not.toContain('다시 보내기');
    expect(await page.getByRole('button', { name: '견적서', exact: true }).count()).toBe(0);
    await snap(page, 'smt-mask-case');

    await page.locator('[data-price-open]').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.innerText()).toContain('공급가 (VAT 별도');
    expect(await dialog.locator('#pcb-final-price').inputValue()).toBe('100000');
    await dialog.locator('#pcb-final-price').fill('90000');
    await snap(page, 'smt-mask-price');
    await dialog.getByRole('button', { name: '등록', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await expect.poll(async () => (await page.locator('[data-mask-supply]').innerText()).trim(), { timeout: 15_000 }).toContain('90,000');
    expect(((await getPrisma().spOrderSpec.findUnique({ where: { id: j.maskSpecId ?? 0n }, select: { finalPrice: true } })) as any).finalPrice).toBe(99_000);

    // SMT 견적 상세 — 트랙 줄과 견적서 표.
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}`);
    await page.getByTestId('smt-track-stencil').waitFor();
    expect((await page.getByTestId('smt-track-stencil').innerText()).replace(/\s+/g, ' ')).toContain('90,000원 (공급가');
    // 관리자 카드의 식도 고객 견적서와 같은 규칙이다(§30).
    expect((await page.getByTestId('smt-stencil').innerText()).replace(/\s+/g, ' ')).toContain('90,000원 × 1 SET');
    await page.getByTestId('smt-panel-sheet').click();
    await page.getByTestId('smt-track-amount-STN-01').waitFor();
    expect((await page.getByTestId('smt-track-amount-STN-01').innerText()).trim()).toBe('90,000원');
    expect(await page.getByTestId('smt-row-STN-01').locator('input').count(), '직접 고치지 않는다').toBe(0);
    await snap(page, 'smt-mask-sheet');
    // 주문 전에 100,000 으로 되돌리고 다시 보낸다.
    expect((await maskPrice(MASK_SUPPLY)).status).toBe(200);
    expect(await confirmSmtReview(j)).toBe(TOTAL_AFTER);
    expect(admin.pageErrors).toEqual([]);
  });

  step('M05 주소 — 종류가 다른 메뉴의 주소로 열면 제 메뉴로 바로잡힌다', async () => {
    const { page } = admin;
    await gotoApp(page, `/admin/pcb/cases/${String(j.maskSpecId)}`);
    await page.waitForURL((url) => url.pathname.endsWith(`/admin/metalmask/cases/${String(j.maskSpecId)}`), { timeout: 20_000 });
    await gotoApp(page, `/admin/metalmask/cases/${String(j.specId)}`);
    await page.waitForURL((url) => url.pathname.endsWith(`/admin/pcb/cases/${String(j.specId)}`), { timeout: 20_000 });
    expect(admin.pageErrors).toEqual([]);
  });

  step('M06 주문 뒤 — 공급가는 잠기고 발주할 수 있다', async () => {
    expect((await tryIssueMaskPo(j)).status, '결제 전 발주').toBe(409);
    await orderSmtByFixture(j, BUYER);
    expect((await maskPrice(80_000)).json).toMatchObject({ error: 'ALREADY_ORDERED' });
    const tabs = await data<{ items: { specId: number }[] }>(`/api/admin/pcb-rfqs?tab=awaiting_price&origin=stencil&pageSize=100&q=${encodeURIComponent(TITLE)}`);
    expect(tabs.items, '공급가 대기에 서지 않는다').toEqual([]);
    expect(await inCases('stencil', j.maskSpecId, 'todo_po'), '발주 대기').toBe(true);
    await issueMaskPo(j);
    expect(await inCases('stencil', j.maskSpecId, 'todo_po'), '발주 뒤').toBe(false);
  });

  step('M07 협력사 — 좌표파일 없이 확인을 요청할 수 있다', async () => {
    const { page } = partner;
    await gotoApp(page, `/partner/pcb/pos/${String(j.maskPoId)}`);
    await page.locator('#stencil-note').waitFor({ timeout: 30_000 });
    const body = await text(partner, 'body');
    expect(body).not.toContain('좌표 파일을 업로드해야');
    expect(body).toContain('모두 선택');
    await snap(page, 'smt-mask-partner');
    await requestMaskReview(j, '홀 크기를 5% 줄여도 될까요?');
    expect(partner.pageErrors).toEqual([]);
  });

  step('M08 이행 — SMT 메뉴의 탭 · 송금 · 선적에 같은 건이 서고, 입고하면 자재 게이트가 채워진다', async () => {
    const { page } = admin;
    await gotoApp(page, '/admin/smt/pos?track=stencil&tab=eq_pending');
    await page.locator('main tbody tr').filter({ hasText: TITLE }).first().waitFor();
    await snap(page, 'smt-mask-smt-tab');
    await gotoApp(page, '/admin/metalmask/pos?tab=eq_pending');
    await page.locator('main tbody tr').filter({ hasText: TITLE }).first().waitFor();
    expect(await page.locator('main tbody tr').filter({ hasText: TITLE }).first().innerText(), '고객 확인을 거치지 않는다').not.toContain('고객 미요청');
    await snap(page, 'smt-mask-pos');
    await page.locator('main tbody tr').filter({ hasText: TITLE }).first().click();
    await page.waitForURL((url) => url.pathname.endsWith(`/admin/metalmask/cases/${String(j.maskSpecId)}`));

    await approveAndProduceMask(j);
    await shipMask(j);
    await gotoApp(page, '/admin/metalmask/shipments?tab=pending');
    await page.getByRole('heading', { name: '메탈마스크 선적·입고' }).waitFor();
    await page.locator('main tbody tr').filter({ hasText: TITLE }).first().waitFor();
    expect(await page.locator('[data-ship-section="customer"]').count(), '고객 배송은 SMT 에서 한다').toBe(0);
    await snap(page, 'smt-mask-shipments');
    await gotoApp(page, '/admin/metalmask/remittances');
    await page.locator('main tbody tr').filter({ hasText: TITLE }).first().waitFor();
    await snap(page, 'smt-mask-remittances');

    expect(await smtAssembly(j)).toMatchObject({ waiting: ['pcb', 'stencil', 'parts'] });
    await receiveMask(j);
    expect(await smtAssembly(j)).toMatchObject({ waiting: ['pcb', 'parts'] });
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}?_t=${String(Date.now())}`);
    await page.getByTestId('smt-part-stencil').getByTestId('smt-part-received').waitFor();
    // 주문에 들어간 공급가다 — 주문된 뒤에도 그렇게 말한다.
    expect((await page.getByTestId('smt-track-stencil').innerText()).replace(/\s+/g, ' ')).toContain('100,000원 (공급가');
    await snap(page, 'smt-mask-received');
    expect(admin.pageErrors).toEqual([]);
  });
});
