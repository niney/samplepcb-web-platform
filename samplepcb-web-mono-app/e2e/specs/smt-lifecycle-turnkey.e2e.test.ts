// SMT 의뢰 한 건을 처음부터 끝까지 — 턴키 통합 여정 (docs/SMARTSMT_INTEGRATION.md §13.19)
//
// 견적서를 받은 순간부터 A/S 재발송까지를 **한 건으로, 지름길 없이** 흘린다. 구간별 스펙은 앞 단계를 DB 로 건너뛰므로
// "PCB 트랙이 실제로 만든 입고가 SMT 조립을 여는가", "실제 주문서로 낸 주문이 발주 게이트를 여는가" 같은 이음매는
// 여기서만 본다. 역할 넷이 번갈아 움직인다 — 고객(영카트 화면) · 관리자(/app/admin) · 협력사(포털 API) · SmartSMT(수신 주소).
//
//   T01 수신            서명한 견적서 → PCB · 메탈마스크 · 부품 Case 자동 생성
//   T02 견적            PCB(협력사 견적요청 → 회신 → 선정+확정가) · 부품(검토 → 견적요청 → 회신 → 선정 → 회신 확정) → SMT 확정
//                       메탈마스크는 공급가를 등록하지 않은 채 보낸다(SmartSMT 금액, §19)
//   T03 주문            고객이 견적관리에서 골라 주문서를 무통장으로 낸다                              [영카트 화면]
//   T04 입금 전 게이트    미입금이면 발주 · 조립이 모두 막히고 고객에게 진행을 말하지 않는다
//   T05 입금확인         관리자 「주문·결제」 큐에서 [입금확인] → PCB · 부품이 각 트랙의 「발주 대기」에 뜬다     [관리자 화면]
//   T06 PCB 이행        발주 → 협력사 EQ → **고객 제조 확인(SMT 주문의 주문내역에서 승인)** → 생산 → 선적 → 입고  [영카트 화면]
//   T07 부품 이행        발주 → 협력사 확인 → 포장 · 발송 → 입고
//   T08 메탈마스크       협력사 견적요청 → 회신 → 선정 → 발주 → 확인(좌표파일 없이) → 생산 → 선적 → 입고 → 자재가 모인다   [관리자 화면]
//   T08-2 자재 검수      작업지시서의 줄을 확인해야(모자란 줄은 사유) [검수 완료]가 열린다(§23.6)              [관리자 화면]
//   T09 고객 확인 요청    열린 요청이 조립을 막는다 → 고객 회신 → 담당자 확인 → 열린다
//   T10 생산            [검수 완료] → SMT 작업 → 조립 검사 → [조립 검사 완료] — 고객 주문내역의 스텝퍼가 따라온다     [관리자 · 영카트 화면]
//   T11 배송            [배송 처리] → [배송 완료 처리]                                                [관리자 화면]
//   T12 A/S            고객이 주문내역에서 접수 → 검토 → 재작업 판정 → 회수 … 재발송                     [영카트 화면]
//   T13 끝 상태          트랙의 문서 상태 · 발송 원장 · 화면 오류 없음
// 끝나면 이 실행이 만든 것(견적요청 · 발주 · 선적 · 파일 · 주문 · 클레임)을 지우고 잔재 0 을 확인한다.
//
// 범위 밖: smteyes 화면(외부 서비스 — 수신 주소부터 시작한다) · 카드 결제(무통장만) · 공급사 발주(실제 카트 API).
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-lifecycle-turnkey
// 사전: API(3333) · 웹(5173) · nginx · PHP · 파일서버 · Mailpit · apps/api/.env 의 SMARTSMT_SHARED_SECRET ·
//       결제용 고정 상품(smartsmt:seed-anchor) · 협력1 조직 · e2e 고객 계정
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  BASE_URL,
  RUN,
  api,
  approveAndProduceMask,
  approvePcbEq,
  cleanupSmtJourney,
  closeBrowser,
  completePcbProduction,
  confirmSmtReview,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  issueBomPo,
  issueMaskPo,
  issuePcbPo,
  moveSmtAssembly,
  newPhpSession,
  newSession,
  openSmtJourney,
  orderSmtViaShop,
  producePcb,
  quoteBomPartByPartner,
  quoteMaskByPartner,
  quotePcbPartByPartner,
  receiveBomShipment,
  receiveMask,
  receivePcbShipment,
  receiveSmtQuote,
  requestMaskReview,
  requestPcbEq,
  requireCustomerCreds,
  saveSmtReview,
  shipBom,
  shipMask,
  shipPcb,
  smtAssembly,
  smtCustomerProgress,
  smtDetail,
  smtOdStatus,
  smtQueueBucket,
  smtWorkOrder,
  smtResidueTotal,
  snap,
  tryIssueBomPo,
  tryIssueMaskPo,
  tryIssuePcbPo,
  SMT_JOURNEY_ADMIN,
  type E2eSession,
  type PhpLoginResult,
  type SmtJourney,
} from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const TITLE = `E2E-여정-${RUN_TAG}`;
const BUYER = `E2E SMT JRN ${RUN_TAG}`;
const PCB_FINAL = 95_700; // 부가세 포함 — 공급가 87,000
const PCB_SUPPLY = 87_000;
const BOM_CONFIRMED = 20_000; // 부가세 별도
// 견본의 SMT 조립 공급가 178,200 + 배송 5,000 + PCB 87,000 + 부품 20,000 = 290,200 → 부가세 포함 319,220.
const CONFIRMED_TOTAL = 319_220;
const EQ_Q1 = `[E2E ${RUN_TAG}] J1 커넥터 방향을 실크 기준으로 맞추면 될까요?`;
const EQ_Q2 = `[E2E ${RUN_TAG}] U1 대체품(동일 풋프린트) 사용에 동의하시나요?`;
const SYMPTOM = `[E2E ${RUN_TAG}] 보드 2장의 U1 주변에 납 브리지가 보입니다. 재작업 부탁드립니다.`;
const REPLY = `[E2E ${RUN_TAG}] 조립 과정의 납 브리지로 확인했습니다. 회수해 재작업 후 다시 보내 드리겠습니다.`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!RUN)('SMT 의뢰 한 건을 처음부터 끝까지 — 턴키 통합 여정', () => {
  let j: SmtJourney;
  let customer: PhpLoginResult;
  let admin: E2eSession;
  let pcbReviewId = 0;
  let eqId = 0;
  let claimId = 0;

  /** 앞 단계가 깨지면 뒤 단계는 건너뛴다 — 한 건을 잇는 여정이라 뒤 단계는 뜻이 없다. */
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

  const label = async (): Promise<string> => (await smtCustomerProgress(j))[0]?.label ?? '';
  /** 고객 주문내역 상세(PHP) — 스텝퍼의 지금 단계와 진행 카드의 문구. */
  const customerView = async (): Promise<{ track: string; current: string; line: string; card: string[] }> => {
    await customer.page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${j.odId}&_t=${String(Date.now())}`, { waitUntil: 'domcontentloaded' });
    return customer.page.evaluate(() => {
      const text = (el: Element | null | undefined): string => (el?.textContent ?? '').trim().replace(/\s+/g, ' ');
      return {
        track: document.querySelector('.sp-steps-wrap')?.getAttribute('data-track') ?? '',
        current: text(document.querySelector('.sp-steps__item.is-current .sp-steps__dot')),
        line: text(document.querySelector('#sod_fin_list td[headers="th_itst"]')),
        card: [...document.querySelectorAll('#sp_progress_wrap .sp_eq_badge')].map((el) => text(el)),
      };
    });
  };
  /** 스마트 BOM 「발주 대기」에 이 주문이 있는가. */
  const bomAwaiting = async (): Promise<{ odId: string; cases: { quoteId: string; poCount: number }[] } | undefined> => {
    const res = await api(j.A(), 'GET', '/api/admin/bom-orders?tab=paid_unissued&origin=smt&pageSize=100');
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { items: { odId: string; cases: { quoteId: string; poCount: number }[] }[] } }).data.items.find((row) => row.odId === j.odId);
  };
  /** PCB 「발주 대기」에 이 의뢰의 PCB Case 가 있는가. */
  const pcbAwaiting = async (): Promise<boolean> => {
    const res = await api(j.A(), 'GET', `/api/admin/pcb-cases?tab=todo_po&origin=smt&pageSize=100&q=${encodeURIComponent(TITLE)}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { items: { specId: number }[] } }).data.items.some((row) => row.specId === Number(j.specId));
  };
  /** 발송 원장 — 발송은 응답을 기다리게 하지 않으므로 잠깐 기다려 본다. */
  const mailCount = async (refType: string, refId: string, kind: string): Promise<number> => {
    const prisma = getPrisma();
    let count = 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      count = (await prisma.spMailLog.count({ where: { refType, refId, kind } })) as number;
      if (count > 0) return count;
      await sleep(500);
    }
    return count;
  };
  interface Claim { id: number; status: string; version: number; resolutionKind: string | null; reworkStatus: string | null; files: { name: string }[] }
  const claimsOf = async (): Promise<{ claims: Claim[]; eligibility: { canSubmit: boolean; reason: string | null } }> => {
    const res = await api(j.A(), 'GET', `/api/admin/smt/orders/${String(j.orderRowId)}/claims`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { claims: Claim[]; eligibility: { canSubmit: boolean; reason: string | null } } }).data;
  };

  beforeAll(async () => {
    j = await openSmtJourney({ tag: RUN_TAG, key: 'JRN', title: TITLE });
    customer = await newPhpSession(requireCustomerCreds());
    admin = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
  });

  afterAll(async () => {
    let left = null as Awaited<ReturnType<typeof cleanupSmtJourney>> | null;
    try {
      if (j !== undefined) left = await cleanupSmtJourney(j);
    } finally {
      await customer?.close();
      await admin?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
    if (left !== null) {
      expect(left, `정리 뒤 잔재(${j.orderId})`).toMatchObject({ smtOrders: 0, specs: 0, bomQuotes: 0, pcbPos: 0, pcbRfqs: 0, bomPos: 0, cartRows: 0, g5Orders: 0 });
      expect(smtResidueTotal(left)).toBe(0);
    }
  }, 180_000);

  step('T01 수신 — 견적서를 받으면 PCB · 메탈마스크 · 부품 Case 가 생긴다', async () => {
    await receiveSmtQuote(j);
    const { parts, trackPrices, assembly } = await smtDetail(j);
    expect(parts.map((part) => [part.kind, part.requested, part.refId !== null])).toEqual([
      ['pcb', true, true],
      ['stencil', true, true],
      ['parts', true, true],
    ]);
    expect(trackPrices.map((track) => [track.kind, track.state])).toEqual([['pcb', 'pending'], ['stencil', 'pending'], ['parts', 'pending']]);
    expect(assembly).toBeNull();
    // 고객 — 견적관리에 보이지만 아직 주문할 수 없다.
    const mine = await api(j.C(), 'GET', '/api/smt/orders?pageSize=100');
    const row = (mine.json as { data: { items: { orderId: string; reviewStatus: string; orderable: boolean; orderState: string }[] } }).data.items.find((item) => item.orderId === j.orderId);
    expect(row).toMatchObject({ orderable: false, orderState: 'none' });
    // 두 Case 는 각 트랙의 「견적요청」 큐에 [SMT] 건으로 선다.
    const rfqQueue = await api(j.A(), 'GET', `/api/admin/pcb-cases?tab=todo_rfq&origin=smt&pageSize=100&q=${encodeURIComponent(TITLE)}`);
    expect((rfqQueue.json as { data: { items: { specId: number }[] } }).data.items.some((item) => item.specId === Number(j.specId))).toBe(true);
  });

  step('T02 견적 — PCB · 부품이 각 트랙에서 협력사 견적으로 확정되고, 그 값으로 SMT 견적을 보낸다', async () => {
    expect((await saveSmtReview(j, true)).json).toMatchObject({ error: 'TRACK_PRICE_PENDING' });
    await quotePcbPartByPartner(j, { finalPrice: PCB_FINAL });
    // 부품이 남아 있으면 아직 보낼 수 없다.
    expect((await saveSmtReview(j, true)).json).toMatchObject({ error: 'TRACK_PRICE_PENDING' });
    const bom = await quoteBomPartByPartner(j, { confirmedTotal: BOM_CONFIRMED });
    expect(bom.lines).toBe(2);

    expect(await confirmSmtReview(j)).toBe(CONFIRMED_TOTAL);
    const { trackPrices, review } = await smtDetail(j);
    expect(trackPrices.map((track) => [track.kind, track.state, track.amount, track.trackPrice])).toEqual([
      ['pcb', 'confirmed', PCB_SUPPLY, PCB_FINAL],
      // 메탈마스크는 아직 협력사 견적 전이다 — 그래도 보낼 수 있고, 합계에는 SmartSMT 금액이 들어 있다.
      ['stencil', 'pending', null, null],
      ['parts', 'confirmed', BOM_CONFIRMED, BOM_CONFIRMED],
    ]);
    expect(review).toMatchObject({ status: 'confirmed', totals: { total: CONFIRMED_TOTAL } });
  });

  step('T03 주문 — 고객이 견적관리에서 골라 주문서를 무통장으로 낸다', async () => {
    await orderSmtViaShop(j, customer.page, BUYER);
    await snap(customer.page, 'smt-lifecycle-order-placed');
    const header = ((await getPrisma().$queryRawUnsafe(
      `SELECT od_status, od_settle_case, od_cart_price, od_send_cost, od_send_cost2, od_misu, mb_id FROM g5_shop_order WHERE od_id = ?`,
      j.odId,
    )) as Record<string, unknown>[])[0];
    expect(header).toMatchObject({ od_status: '주문', od_settle_case: '무통장', mb_id: j.owner });
    // 상품 금액 = 확정 합계 한 줄. 배송비는 확정 합계 안에 있다.
    expect(Number(header?.od_cart_price)).toBe(CONFIRMED_TOTAL);
    expect(Number(header?.od_send_cost) + Number(header?.od_send_cost2)).toBe(0);
    expect(Number(header?.od_misu)).toBe(CONFIRMED_TOTAL);
  });

  step('T04 입금 전 게이트 — 미입금이면 발주 · 조립이 막히고 고객에게 진행을 말하지 않는다', async () => {
    const pcb = await tryIssuePcbPo(j);
    expect(pcb.status, JSON.stringify(pcb.json).slice(0, 200)).toBe(409);
    expect((await tryIssueBomPo(j)).json).toMatchObject({ error: 'NOT_PAID' });
    expect((await tryIssueMaskPo(j)).status).toBe(409);
    expect(await smtAssembly(j)).toMatchObject({ stage: 'none', blockReason: 'NOT_PAID', next: null });
    expect((await moveSmtAssembly(j, 'kitting', { force: true, note: '미입금 강제' })).json).toMatchObject({ error: 'NOT_PAID' });
    expect(await smtCustomerProgress(j)).toEqual([]);
    expect(await bomAwaiting()).toBeUndefined();
    expect(await pcbAwaiting()).toBe(false);
    // 주문된 의뢰는 잠긴다 — 확정을 고칠 수 없고, 트랙의 확정가도 고칠 수 없다.
    expect((await saveSmtReview(j, true)).status).toBe(409);
    const reprice = await api(j.A(), 'PATCH', `/api/admin/pcb-projects/${String(j.specId)}/price`, { finalPrice: PCB_FINAL + 1_100 });
    expect(reprice.status, JSON.stringify(reprice.json).slice(0, 200)).toBe(409);
    // 메탈마스크의 공급가도 주문 뒤에는 쓰일 데가 없다 — 협력사 선정과 발주만 한다.
    expect((await api(j.A(), 'PATCH', `/api/admin/pcb-projects/${String(j.maskSpecId)}/price`, { finalPrice: 110_000 })).json).toMatchObject({ error: 'ALREADY_ORDERED' });
  });

  step('T05 입금확인 — 「주문·결제」 큐에서 누르면 PCB · 부품이 각 트랙의 「발주 대기」에 뜬다', async () => {
    const { page } = admin;
    await gotoApp(page, '/admin/smt/orders?tab=awaiting_payment');
    const row = page.getByTestId(`smt-payment-${j.odId}`);
    await row.waitFor();
    expect((await row.getByTestId('smt-payment-status').innerText()).trim()).toBe('입금 대기');
    expect((await row.innerText()).replace(/\s+/g, ' ')).toContain('319,220');
    await row.getByTestId('smt-payment-confirm').click();
    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    await dialog.getByRole('button', { name: '입금확인', exact: true }).click();
    await row.waitFor({ state: 'detached', timeout: 30_000 });
    expect(await smtOdStatus(j)).toBe('입금');

    // 조립 카드가 열리고, 자재 셋을 기다린다.
    expect(await smtAssembly(j)).toMatchObject({ stage: 'none', materialsReady: false, waiting: ['pcb', 'stencil', 'parts'], waitingSupplied: [], blockReason: null, next: 'kitting' });
    expect(await smtQueueBucket(j)).toBe('materials');
    expect(await label()).toBe('자재 준비 중 — PCB 발주 준비 · 메탈마스크 발주 준비 · 부품 조달 준비');
    // 각 트랙의 「발주 대기」 — 결제는 SMT 주문 한 줄이지만 발주는 트랙의 일이다.
    expect(await pcbAwaiting()).toBe(true);
    expect(await bomAwaiting()).toMatchObject({ odId: j.odId, cases: [{ quoteId: String(j.cloneId), poCount: 0 }] });

    await gotoApp(page, '/admin/smartbom/pos?tab=awaiting');
    const awaiting = page.getByTestId('bom-po-awaiting-row').filter({ hasText: j.odId });
    await awaiting.waitFor();
    await awaiting.getByTestId('smt-tag').waitFor();
    await snap(page, 'smt-lifecycle-bom-awaiting');
  });

  step('T06 PCB 이행 — 발주 → 협력사 EQ → 고객 제조 확인(SMT 주문내역에서 승인) → 생산 → 선적 → 입고', async () => {
    await issuePcbPo(j);
    expect(await pcbAwaiting()).toBe(false);
    await requestPcbEq(j);

    // 관리자가 고객 확인을 건다 — SMT 의뢰의 PCB 파트는 의뢰의 주인에게 묻고, SMT 주문의 주문내역에 붙는다.
    const asked = await api(j.A(), 'POST', `/api/admin/pcb-eq-reviews/${String(j.pcbPoId)}`, { message: `[E2E ${RUN_TAG}] 실크 위치를 확인해 주세요`, sharedFileIds: [] });
    expect(asked.status, JSON.stringify(asked.json).slice(0, 300)).toBe(200);
    pcbReviewId = Number((asked.json as { data: { reviews: { id: number }[] } }).data.reviews[0]?.id ?? 0);
    expect(pcbReviewId).toBeGreaterThan(0);
    const listed = await api(j.C(), 'GET', `/api/pcb-eq-reviews?odId=${j.odId}`);
    expect((listed.json as { data: { reviews: { id: number; ctId: number | null }[] } }).data.reviews).toEqual([expect.objectContaining({ id: pcbReviewId, ctId: j.smtCtId })]);

    // 고객 — 주문내역 상세에서 승인한다.
    const page = customer.page;
    await page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${j.odId}&_t=${String(Date.now())}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.sp_eq_approve').first().waitFor({ timeout: 15_000 });
    await snap(page, 'smt-lifecycle-customer-pcb-eq');
    await page.locator('.sp_eq_approve').first().click();
    await page.locator('.sp-dlg-ok').waitFor({ state: 'visible', timeout: 10_000 });
    await Promise.all([page.waitForURL('**/orderinquiryview.php**', { timeout: 30_000 }), page.locator('.sp-dlg-ok').click()]);
    await expect
      .poll(async () => ((await getPrisma().spPcbEqReview.findUnique({ where: { id: BigInt(pcbReviewId) }, select: { status: true } })) as { status: string } | null)?.status ?? '', { timeout: 15_000 })
      .toBe('approved');

    await approvePcbEq(j);
    await producePcb(j, 'producing');
    expect(await label()).toBe('자재 준비 중 — PCB 생산 중 · 메탈마스크 발주 준비 · 부품 조달 준비');
    // 생산 중에는 조립을 시작할 수 없다.
    expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: 'MATERIALS_NOT_READY' });
    await completePcbProduction(j);
    await shipPcb(j);
    expect(await label()).toBe('자재 준비 중 — PCB 입고 중 · 메탈마스크 발주 준비 · 부품 조달 준비');
    expect((await smtDetail(j)).parts[0]).toMatchObject({ kind: 'pcb', received: false });

    await receivePcbShipment(j);
    const { parts, assembly } = await smtDetail(j);
    expect(parts[0]).toMatchObject({ kind: 'pcb', received: true });
    expect(assembly).toMatchObject({ materialsReady: false, waiting: ['stencil', 'parts'] });
    expect(await label()).toBe('자재 준비 중 — PCB 입고 완료 · 메탈마스크 발주 준비 · 부품 조달 준비');
  });

  step('T07 부품 이행 — 발주 → 협력사 확인 → 포장 · 발송 → 입고', async () => {
    await issueBomPo(j);
    // 발주서가 나가면 「발주 대기」에서 빠진다.
    expect(await bomAwaiting()).toBeUndefined();
    await shipBom(j);
    expect((await smtDetail(j)).parts[2]).toMatchObject({ kind: 'parts', received: false });
    expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: 'MATERIALS_NOT_READY' });

    await receiveBomShipment(j);
    const { parts, assembly } = await smtDetail(j);
    expect(parts[2]).toMatchObject({ kind: 'parts', received: true });
    expect(assembly).toMatchObject({ materialsReady: false, waiting: ['stencil'] });
    expect(await label()).toBe('자재 준비 중 — PCB 입고 완료 · 메탈마스크 발주 준비 · 부품 입고 완료');
    expect(await smtQueueBucket(j)).toBe('materials');
  });

  step('T08 메탈마스크 — 협력사 견적 · 발주 · 확인 · 선적을 거쳐 입고되면 자재가 모인다', async () => {
    const { page } = admin;
    // 주문 뒤라 공급가 없이 선정만 한다.
    await quoteMaskByPartner(j);
    await issueMaskPo(j);
    // 좌표파일 없이 확인을 요청한다 — SMT 의뢰의 메탈마스크는 선택이다.
    await requestMaskReview(j);
    expect(await label()).toBe('자재 준비 중 — PCB 입고 완료 · 메탈마스크 제작 전 확인 · 부품 입고 완료');
    await approveAndProduceMask(j);
    await shipMask(j);
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}`);
    await page.getByTestId('smt-assembly-track').waitFor();
    // 두 트랙의 파트는 입고됐고 메탈마스크만 남았다.
    expect(await page.getByTestId('smt-part-pcb').getByTestId('smt-part-received').count()).toBe(1);
    expect(await page.getByTestId('smt-part-parts').getByTestId('smt-part-received').count()).toBe(1);
    expect(await page.getByTestId('smt-assembly-note').innerText()).toContain('메탈마스크');
    const stencil = page.getByTestId('smt-part-stencil');
    expect((await stencil.innerText()).replace(/\s+/g, ' ')).toContain(`메탈마스크 진행 건 #${String(j.maskSpecId)}`);
    // 발주한 뒤라 받지 않음으로 돌릴 수 없고, 입고는 그 Case 에서 확인한다.
    expect(await stencil.getByTestId('smt-supplied-waive').count()).toBe(0);
    expect(await stencil.getByTestId('smt-supplied-receive').count()).toBe(0);
    await receiveMask(j);
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}?_t=${String(Date.now())}`);
    await page.getByTestId('smt-part-stencil').getByTestId('smt-part-received').waitFor({ timeout: 30_000 });
    await snap(page, 'smt-lifecycle-materials-ready');

    expect(await smtAssembly(j)).toMatchObject({ stage: 'none', materialsReady: true, waiting: [], waitingSupplied: [], next: 'kitting' });
    expect(await smtQueueBucket(j)).toBe('check');
    expect((await smtCustomerProgress(j))[0]).toMatchObject({ stage: 'smt_materials_ready', shortLabel: '자재 입고 완료' });
    expect(await customerView()).toMatchObject({ track: 'smt', current: '자재 입고' });
  });

  step('T08-2 자재 검수 — 작업지시서의 줄을 모두 확인해야 [검수 완료]가 열린다. 모자란 줄은 사유를 적는다', async () => {
    const { page } = admin;
    const progress = async (): Promise<string> => (await page.getByTestId('smt-work-progress').innerText()).trim();
    const sheet = await smtWorkOrder(j.A(), j.orderRowId);
    const total = sheet.progress.total;
    const missing = sheet.lines.filter((line) => line.state === 'unordered');
    expect(sheet.progress).toMatchObject({ done: 0, unordered: missing.length });
    expect(missing.length, '발주하지 않은 부품이 있는 의뢰다').toBeGreaterThan(0);
    // 「견적」 탭의 진행 줄 — 올리는 단추 대신 확인하는 자리로 보낸다.
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}?_t=${String(Date.now())}`);
    const row = page.getByTestId('smt-assembly-track');
    await row.waitFor();
    expect((await row.getByTestId('smt-assembly-stage').innerText()).trim()).toBe('자재 검수');
    expect((await row.getByTestId('smt-assembly-note').innerText()).trim()).toBe(`작업지시서의 남은 ${String(total)}줄을 확인하면 검수를 마칠 수 있습니다`);
    expect(await row.getByTestId('smt-assembly-next').count()).toBe(0);
    // 사유로도 넘기지 않는다.
    expect((await moveSmtAssembly(j, 'kitting', { force: true, note: '급해서' })).json).toMatchObject({ error: 'CHECK_INCOMPLETE' });
    await row.getByTestId('smt-assembly-work-order').click();
    await page.getByTestId('smt-work-order').waitFor();
    await expect.poll(progress, { timeout: 15_000 }).toBe(`확인 0 / ${String(total)}`);
    expect(await page.getByTestId('smt-production-next').isDisabled()).toBe(true);
    expect((await page.getByTestId('smt-work-missing').innerText()).trim()).toContain(`발주하지 않은 자재 ${String(missing.length)}종`);

    // 미실장(NC) — 표 끝에 비워 둘 자리를 적는다. 확인할 줄이 아니라 확인 수에 들지 않는다.
    expect(sheet.ncLines).toEqual([expect.objectContaining({ partNo: '0R (1608)', refs: ['R9', 'R10', 'R11', 'R12'] })]);
    const nc = page.getByTestId(`smt-work-nc-${sheet.ncLines[0]?.key ?? ''}`);
    expect((await nc.innerText()).replace(/\s+/g, ' ')).toContain('R9, R10, R11, R12');
    expect(await nc.innerText()).toContain('미실장 (NC)');
    expect(await nc.getByRole('checkbox').count()).toBe(0);
    expect(await page.getByTestId('smt-work-order').locator('[role="tab"][data-tab="all"]').getAttribute('data-count')).toBe(String(total + 1));

    // 한 줄 — 확인하고 푼다. 누가 언제가 저절로 적힌다.
    const line = (key: string) => page.getByTestId(`smt-work-line-${key}`);
    await line('pcb').getByRole('checkbox').click();
    await expect.poll(progress, { timeout: 15_000 }).toBe(`확인 1 / ${String(total)}`);
    expect((await line('pcb').getByTestId('smt-work-line-check').innerText()).trim()).toMatch(/^\d{2}-\d{2} \d{2}:\d{2} · e2e-admin$/);
    await line('pcb').getByRole('checkbox').click();
    await expect.poll(progress, { timeout: 15_000 }).toBe(`확인 0 / ${String(total)}`);

    // 사유가 필요한 줄을 누르면 사유를 묻는다 — 닫으면 확인되지 않는다.
    const first = missing[0]?.key ?? '';
    await line(first).getByRole('checkbox').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    expect(await dialog.innerText()).toContain('발주하지 않았습니다');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    expect(await line(first).getAttribute('data-checked')).toBe('false');

    // 보이는 줄 모두 — 사유가 필요한 줄은 빼고 적는다.
    await page.getByTestId('smt-work-check-all').click();
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    expect(await confirm.innerText()).toContain(`${String(missing.length)}줄은 사유가 필요해 빼고 적습니다`);
    await confirm.getByRole('button', { name: '모두 확인', exact: true }).click();
    await expect.poll(progress, { timeout: 15_000 }).toBe(`확인 ${String(total - missing.length)} / ${String(total)}`);
    expect(await page.getByTestId('smt-production-next').isDisabled()).toBe(true);

    // 「남은 것」에는 사유가 필요한 줄만 — 「부족 · 발주 없음」에서 같은 사유로 한 번에 적는다. 적은 줄은 자리에 남는다.
    const card = page.getByTestId('smt-work-order');
    await card.locator('[role="tab"][data-tab="left"]').click();
    await expect.poll(() => card.locator('[data-testid^="smt-work-line-"][data-checked]').count()).toBe(missing.length);
    await card.locator('[role="tab"][data-tab="problem"]').click();
    await page.getByTestId('smt-work-check-all').click();
    await dialog.waitFor();
    await dialog.locator('#next-prompt-note').fill('보유 재고 사용 — 2번 선반');
    await snap(page, 'smt-lifecycle-work-order-note');
    await dialog.getByRole('button', { name: '확인', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });
    await expect.poll(progress, { timeout: 15_000 }).toBe(`확인 ${String(total)} / ${String(total)}`);
    expect(await card.locator('[data-testid^="smt-work-line-"][data-checked="true"]').count()).toBe(missing.length);
    expect((await line(first).getByTestId('smt-work-line-check').innerText()).trim()).toContain('보유 재고 사용 — 2번 선반');
    expect(await page.getByTestId('smt-work-missing').count()).toBe(0);
    await expect.poll(() => page.getByTestId('smt-production-next').isDisabled(), { timeout: 15_000 }).toBe(false);
    expect((await page.getByTestId('smt-production-note').innerText()).trim()).toBe('작업지시서를 모두 확인했습니다 — 검수를 마칠 수 있습니다');

    // 작업예정일 — 저장하면 다시 열어도 남는다.
    await page.getByTestId('smt-work-plan').fill('2027-01-15');
    await page.getByTestId('smt-work-plan-save').click();
    await page.getByTestId('smt-work-plan-save').waitFor({ state: 'detached', timeout: 15_000 });
    expect(await smtWorkOrder(j.A(), j.orderRowId)).toMatchObject({ plannedOn: '2027-01-15', progress: { done: total, total } });

    // 인쇄 — 양식의 칸에 지금까지의 확인이 찍힌다.
    await page.getByTestId('smt-work-print').click();
    const paper = page.getByTestId('smt-work-sheet');
    await paper.waitFor();
    expect(await paper.getByTestId('smt-work-sheet-head').innerText()).toContain('2027-01-15');
    const printed = paper.getByTestId('smt-work-sheet-parts').locator('tbody tr');
    expect((await printed.count()) - 1 + 2, '부품 줄 + PCB · 메탈마스크(미실장 한 줄은 뺀다)').toBe(total);
    expect((await printed.last().innerText()).replace(/\s+/g, ' '), '미실장은 표 끝').toContain('R9, R10, R11, R12');
    expect(await paper.getByTestId('smt-work-sheet-parts').innerText()).not.toContain('☐');
    expect(await paper.getByTestId('smt-work-sheet-notes').innerText()).toContain('보유 재고 사용 — 2번 선반');
    await snap(page, 'smt-lifecycle-work-order-print');
    await page.getByTestId('smt-work-dialog-close').click();
    await paper.waitFor({ state: 'detached' });

    // 목록 — 어디까지 확인했는지와 다음 할 일. 고객에게는 그대로 자재 입고다.
    await gotoApp(page, '/admin/smt/assembly?tab=check');
    const listed = page.getByTestId(`smt-queue-${String(j.orderRowId)}`);
    await listed.waitFor();
    expect((await listed.getByTestId('smt-queue-note').innerText()).trim()).toBe(`작업지시서 확인 ${String(total)} / ${String(total)} · 사유 ${String(missing.length)}건`);
    expect((await listed.getByTestId('smt-queue-action').innerText()).trim()).toBe('검수 완료');
    expect(await customerView()).toMatchObject({ track: 'smt', current: '자재 입고' });
  });

  step('T09 고객 확인 요청 — 열린 요청이 조립을 막고, 고객 회신 · 담당자 확인 뒤에 열린다', async () => {
    const created = await api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/eqs`, { topic: 'assembly', message: '조립 전에 확인이 필요한 사항입니다.', questions: [EQ_Q1, EQ_Q2] });
    expect(created.status, JSON.stringify(created.json).slice(0, 300)).toBe(200);
    eqId = Number((created.json as { data: { eq: { id: number } } }).data.eq.id);
    expect(await smtAssembly(j)).toMatchObject({ materialsReady: true, openEqs: 1 });
    expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: 'EQ_OPEN' });
    expect(await mailCount('smt_order', String(j.orderRowId), 'smt_eq_customer_request')).toBe(1);

    // 고객 — 내 주문의 요청만 보이고, 항목마다 회신한다.
    const mine = await api(j.C(), 'GET', `/api/smt/eqs?odId=${j.odId}`);
    const eq = (mine.json as { data: { eqs: { id: number; status: string; version: number }[] } }).data.eqs.find((entry) => entry.id === eqId);
    expect(eq).toMatchObject({ status: 'requested' });
    const answered = await api(j.C(), 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: eq?.version ?? 0, answers: ['네, 실크 기준으로 맞춰 주세요.', '동의합니다.'] });
    expect(answered.status, JSON.stringify(answered.json).slice(0, 300)).toBe(200);
    // 회신이 와도 담당자가 확인을 마치기 전에는 조립을 올리지 않는다.
    expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: 'EQ_OPEN' });
    const closed = await api(j.A(), 'POST', `/api/admin/smt/eqs/${String(eqId)}/close`, { note: '회신대로 진행' });
    expect(closed.status, JSON.stringify(closed.json).slice(0, 300)).toBe(200);
    expect(await smtAssembly(j)).toMatchObject({ openEqs: 0, materialsReady: true });
  });

  step('T10 생산 — [검수 완료] → SMT 작업 → 조립 검사 → [조립 검사 완료], 고객 주문내역의 스텝퍼가 따라온다', async () => {
    const { page } = admin;
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}`);
    const row = page.getByTestId('smt-assembly-track');
    await row.waitFor();
    expect((await page.getByTestId('smt-fulfillment-count').innerText()).trim()).toContain('파트 3 / 3 · 입고 3 / 3');
    expect(await page.getByTestId('smt-assembly-eq').count()).toBe(0);
    for (const [button, stage, label] of [['검수 완료', 'kitting', '키팅 중'], ['SMT 작업 시작', 'assembling', 'SMT 작업 중']] as const) {
      await expect.poll(async () => (await row.getByTestId('smt-assembly-next').innerText()).trim(), { timeout: 15_000 }).toBe(button);
      await row.getByTestId('smt-assembly-next').click();
      await expect.poll(async () => (await smtAssembly(j)).stage, { timeout: 30_000 }).toBe(stage);
      await expect.poll(async () => (await row.getByTestId('smt-assembly-stage').innerText()).trim(), { timeout: 15_000 }).toBe(label);
      expect(await smtQueueBucket(j)).toBe(stage);
      // 키팅은 고객에게 보이지 않는다(§23).
      if (stage === 'kitting') expect(await customerView()).toMatchObject({ track: 'smt', current: '자재 입고' });
    }

    expect((await moveSmtAssembly(j, 'inspecting')).status).toBe(200);
    const view = await customerView();
    expect(view).toMatchObject({ track: 'smt', current: '조립 · 검사', line: '검사 중' });
    expect(view.card).toEqual(['SMT 조립 검사 중']);
    await snap(customer.page, 'smt-lifecycle-customer-inspecting');

    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}`);
    await row.getByTestId('smt-assembly-next').click();
    await row.getByTestId('smt-assembly-ship').waitFor({ timeout: 30_000 });
    expect(await smtAssembly(j)).toMatchObject({ stage: 'done', canShip: true });
    expect(await smtQueueBucket(j)).toBe('to_ship');
    expect((await smtAssembly(j)).history.map((entry) => `${entry.from}>${entry.to}`)).toEqual(['none>kitting', 'kitting>assembling', 'assembling>inspecting', 'inspecting>done']);
  });

  step('T11 배송 — [배송 처리] → [배송 완료 처리]', async () => {
    const { page } = admin;
    const row = page.getByTestId('smt-assembly-track');
    await row.getByTestId('smt-assembly-ship').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#pcb-ship-company').fill('CJ대한통운');
    await dialog.locator('#pcb-ship-invoice').fill(`E2E${RUN_TAG}`);
    await dialog.getByRole('button', { name: '배송 처리', exact: true }).click();
    await row.getByTestId('smt-assembly-complete').waitFor({ timeout: 30_000 });
    expect(await smtOdStatus(j)).toBe('배송');
    expect(await smtQueueBucket(j)).toBe('shipping');
    expect((await moveSmtAssembly(j, 'inspecting')).json).toMatchObject({ error: 'ORDER_SHIPPED' });
    expect((await customerView()).current).toBe('상품배송');

    await row.getByTestId('smt-assembly-complete').click();
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    await confirm.getByRole('button', { name: '확인', exact: true }).click();
    await row.getByTestId('smt-assembly-complete').waitFor({ state: 'detached', timeout: 30_000 });
    expect(await smtOdStatus(j)).toBe('완료');
    expect((await customerView()).current).toBe('배송완료');
    await snap(customer.page, 'smt-lifecycle-customer-completed');
  });

  step('T12 A/S — 고객이 주문내역에서 접수하고, 재작업 판정 → 회수 … 재발송까지 간다', async () => {
    expect((await claimsOf()).eligibility).toEqual({ canSubmit: true, reason: null });
    const page = customer.page;
    await page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${j.odId}&_t=${String(Date.now())}`, { waitUntil: 'domcontentloaded' });
    const wrap = page.locator('#sp_smt_as_wrap');
    await wrap.waitFor();
    await wrap.locator('details.sp_as_form_wrap summary').click();
    const form = wrap.locator('form.sp_smt_as_form');
    await form.locator('select[name=kind]').selectOption('assembly');
    await form.locator('input[name=affected_qty]').fill('2');
    await form.locator('select[name=requested_remedy]').selectOption('rework');
    await form.locator('textarea[name=description]').fill(SYMPTOM);
    await form.locator('input[name="photos[]"]').setInputFiles({ name: 'defect.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
    await form.locator('input[name=acknowledge]').check();
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60_000 }), form.locator('button[type=submit]').click()]);
    await page.locator('.sp-dlg-msg').waitFor();
    expect(await page.locator('.sp-dlg-msg').innerText()).toContain('A/S 접수가 완료되었습니다');
    await page.locator('.sp-dlg-ok').click();

    const created = (await claimsOf()).claims;
    expect(created).toEqual([expect.objectContaining({ status: 'open', kind: 'assembly', affectedQty: 2, requestedRemedy: 'rework', createdByRole: 'customer', odId: j.odId })]);
    claimId = created[0]?.id ?? 0;
    expect(created[0]?.files.map((file) => file.name)).toEqual(['defect.pdf']);
    expect(await mailCount('smt_order', String(j.orderRowId), 'smt_claim_received')).toBe(1);

    // 담당자 — 검토 → 재작업 판정.
    const transition = (body: Record<string, unknown>) => api(j.A(), 'PATCH', `/api/admin/smt/claims/${String(claimId)}`, body);
    const versionOf = async (): Promise<number> => (await claimsOf()).claims.find((claim) => claim.id === claimId)?.version ?? 0;
    expect((await transition({ action: 'start_review', expectedVersion: await versionOf() })).status).toBe(200);
    const resolved = await transition({ action: 'resolve', expectedVersion: await versionOf(), resolutionKind: 'rework', faultType: 'assembly', response: REPLY });
    expect(resolved.status, JSON.stringify(resolved.json).slice(0, 300)).toBe(200);
    expect(await mailCount('smt_order', String(j.orderRowId), 'smt_claim_decided')).toBe(1);

    // 재작업 — 회수 대기 → 회수 입고 → 재작업 중 → 재발송 완료, 한 칸씩.
    for (const to of ['returned', 'reworking', 'shipped']) {
      const moved = await api(j.A(), 'POST', `/api/admin/smt/claims/${String(claimId)}/rework`, { to, expectedVersion: await versionOf(), note: `[E2E] ${to}` });
      expect(moved.status, `${to}: ${JSON.stringify(moved.json).slice(0, 300)}`).toBe(200);
    }
    expect((await claimsOf()).claims.find((claim) => claim.id === claimId)).toMatchObject({ status: 'resolved', resolutionKind: 'rework', reworkStatus: 'shipped' });

    // 고객 — 답변과 재작업 단계가 보이고, 접수 자리가 다시 열린다.
    await page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${j.odId}&_t=${String(Date.now())}#smt-as-${String(claimId)}`, { waitUntil: 'domcontentloaded' });
    const item = page.locator(`#smt-as-${String(claimId)}`);
    await item.waitFor();
    expect((await item.locator('.sp_eq_badge').innerText()).trim()).toBe('처리 완료');
    expect(await item.locator('.sp_as_reply').innerText()).toContain(REPLY);
    expect(await item.locator('.sp_smt_as_rework').innerText()).toContain('재발송 완료');
    expect(await page.locator('#sp_smt_as_wrap form.sp_smt_as_form').count()).toBe(1);
    await snap(page, 'smt-lifecycle-customer-as-done');
  });

  step('T13 끝 상태 — 트랙의 문서가 끝까지 갔고, 화면 오류가 없다', async () => {
    const prisma = getPrisma();
    // PCB — 선정된 견적요청 · 생산 완료된 발주 · 입고 확인된 선적.
    expect(await prisma.spPcbRfq.findUnique({ where: { id: BigInt(j.pcbRfqId ?? 0) }, select: { status: true } })).toEqual({ status: 'selected' });
    expect(await prisma.spPcbPo.findUnique({ where: { id: BigInt(j.pcbPoId ?? 0) }, select: { status: true } })).toEqual({ status: 'produced' });
    const pcbShipment = (await prisma.spPcbShipment.findFirst({ where: { pos: { some: { poId: BigInt(j.pcbPoId ?? 0) } } }, select: { status: true, mode: true, receivedAt: true } })) as { status: string; mode: string; receivedAt: Date | null };
    expect(pcbShipment).toMatchObject({ status: 'delivered', mode: 'domestic' });
    expect(pcbShipment.receivedAt).not.toBeNull();
    // 부품 — 회신 확정된 견적 · 입고 확인된 선적. 복제본은 여전히 고객의 것이 아니다.
    expect(await prisma.spBomQuote.findUnique({ where: { id: j.cloneId ?? 0n }, select: { status: true, mbId: true, ctId: true, confirmedTotal: true } })).toMatchObject({ mbId: 'smt-order', ctId: null, confirmedTotal: BOM_CONFIRMED });
    const bomShipment = (await prisma.spBomShipment.findUnique({ where: { id: BigInt(j.bomShipmentId ?? 0) }, select: { status: true, receivedAt: true } })) as { status: string; receivedAt: Date | null };
    expect(bomShipment.status).toBe('delivered');
    expect(bomShipment.receivedAt).not.toBeNull();
    // SMT — 고객의 PCB · 부품 목록에는 파트의 Case 가 따로 서지 않는다(주문은 SMT 한 줄).
    const myPcb = await api(j.C(), 'GET', '/api/pcb-projects');
    expect(JSON.stringify(myPcb.json)).not.toContain(`[SMT] ${TITLE}`);
    // 자재 기록은 없다 — 메탈마스크의 입고는 그 Case 가 말한다(tracked).
    expect((await smtAssembly(j)).supplied.map((item) => [item.kind, item.reason, item.status, item.tracked])).toEqual([['stencil', 'in_house', 'waiting', true]]);
    // 관리자 · 고객 화면에 스크립트 오류가 없다.
    expect(admin.pageErrors).toEqual([]);
    expect(customer.pageErrors).toEqual([]);
    expect(API_URL).toBeTruthy();
  });
});
