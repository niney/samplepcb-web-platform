// SMT 메뉴 배지 = 탭 숫자 (docs/SMARTSMT_INTEGRATION.md §13.20)
//
// 규칙: 단계 화면의 바깥 탭 [PCB | 메탈마스크 | 부품 | SMT] 건수 = 그 탭 안 화면의 강조 칸 건수(SMT 건만), 왼쪽 메뉴 배지 = 바깥 탭 건수의 합.
// 숫자는 서버 한 곳(GET /api/admin/smt/badge-counts)이 센다. 여기서 보는 것:
//
//   B01 지금 DB 그대로        배지 = 각 목록 API 의 강조 칸 건수(origin=smt, 메탈마스크는 origin=stencil — 메탈마스크 메뉴의 배지도 함께, §19)
//   B02~B13 의뢰 한 건       단계를 지날 때마다 그 칸에 들고 나며, 그때마다 배지 = 목록이 맞는다
//   B06 화면                메뉴 배지 = 바깥 탭 숫자 = 안쪽 강조 탭 숫자, 메뉴를 열면 강조 탭이 먼저 열린다
// 견적관리는 바깥 탭이 없다(§15) — 배지는 「견적 보내기 전」 하나고, PCB · 부품이 어디까지 왔는지는 그 줄의 트랙 표지가 말한다.
//
// 다른 건이 동시에 움직일 수 있으므로 전후 차이(+1 · −1)는 단언하지 않는다 — 대신 "이 건이 그 칸에 있는가"와
// "배지 = 목록"을 함께 본다. 둘이 맞으면 이 건이 배지에 든다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-badges
// 사전: API(3333) · 웹(5173) · nginx · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품 · 협력1 조직 · e2e 고객 계정
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  api,
  approveAndProduceMask,
  approvePcbEq,
  cleanupSmtJourney,
  closeBrowser,
  completeSmtOrder,
  confirmSmtReview,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  issueBomPo,
  issueMaskPo,
  issuePcbPo,
  moveSmtAssembly,
  newSession,
  openSmtJourney,
  orderSmtByFixture,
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
  shipBom,
  shipMask,
  shipPcb,
  shipSmtOrder,
  smtQueueBucket,
  smtResidueTotal,
  SMT_JOURNEY_ADMIN,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const TITLE = `E2E-배지-${RUN_TAG}`;
const BUYER = `E2E SMT BDG ${RUN_TAG}`;

interface Badges {
  quotes: number;
  pos: { pcb: number; stencil: number; parts: number; smt: number };
  logistics: { pcb: number; stencil: number; parts: number };
  orders: number;
  assembly: number;
  claims: number;
  mask: { rfqs: number; pos: number; remittances: number; shipments: number };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const total = (values: Record<string, number>): number => Object.values(values).reduce((sum, value) => sum + value, 0);

describe.skipIf(!RUN)('SMT 메뉴 배지 = 탭 숫자', () => {
  let j: SmtJourney;
  let admin: E2eSession;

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
  const counts = async (path: string): Promise<any> => (await data<{ counts: any }>(path)).counts;
  const badges = (): Promise<Badges> => data<Badges>('/api/admin/smt/badge-counts');

  /** 각 목록 화면이 강조하는 칸의 건수 — 화면이 부르는 그 주소(SMT 건만). */
  const fromLists = async (): Promise<Badges> => {
    const [orders, pcbCases, pcbPos, bomOrders, eqs, pcbShip, bomShip, payments, queue, claims, maskCases, maskRfqs, maskPos, maskRemits, maskShip] = await Promise.all([
      counts('/api/admin/smt/orders?page=1&pageSize=1'),
      counts('/api/admin/pcb-cases?tab=all&origin=smt&page=1&pageSize=1'),
      counts('/api/admin/pcb-pos?tab=eq_pending&origin=smt&page=1&pageSize=1'),
      counts('/api/admin/bom-orders?tab=paid_unissued&origin=smt&page=1&pageSize=1'),
      counts('/api/admin/smt/eqs?tab=answered&page=1&pageSize=1'),
      counts('/api/admin/pcb-shipments?tab=pending&origin=smt&page=1&pageSize=1'),
      counts('/api/admin/bom-shipments?tab=admin_pending&origin=smt&page=1&pageSize=1'),
      counts('/api/admin/smt/order-payments?page=1&pageSize=1'),
      counts('/api/admin/smt/assembly-queue?page=1&pageSize=1'),
      counts('/api/admin/smt/claims?page=1&pageSize=1'),
      counts('/api/admin/pcb-cases?tab=all&origin=stencil&page=1&pageSize=1'),
      counts('/api/admin/pcb-rfqs?tab=all&origin=stencil&page=1&pageSize=1'),
      counts('/api/admin/pcb-pos?tab=all&origin=stencil&page=1&pageSize=1'),
      counts('/api/admin/pcb-remittances?tab=pending&origin=stencil&page=1&pageSize=1'),
      counts('/api/admin/pcb-shipments?tab=pending&origin=stencil&page=1&pageSize=1'),
    ]);
    return {
      quotes: orders.unsent,
      pos: { pcb: pcbCases.todoPo + pcbPos.eq_pending, stencil: maskCases.todoPo + maskPos.eq_pending, parts: bomOrders.paidUnissued, smt: eqs.answered },
      logistics: { pcb: pcbShip.pending, stencil: maskShip.pending, parts: bomShip.adminPending },
      orders: payments.awaitingPayment,
      assembly: queue.ready + queue.toShip,
      claims: claims.pending,
      mask: {
        rfqs: maskCases.todoRfq + maskRfqs.quoted,
        pos: maskCases.todoPo + maskPos.eq_pending,
        remittances: maskRemits.pending,
        shipments: maskShip.pending + maskPos.to_ship,
      },
    };
  };
  /** 배지 = 목록 — 두 번 읽는 사이 다른 건이 움직였을 수 있어 몇 번 다시 읽는다. */
  const consistent = async (): Promise<Badges> => {
    let badge = await badges();
    let lists = await fromLists();
    for (let attempt = 0; attempt < 3 && JSON.stringify(badge) !== JSON.stringify(lists); attempt += 1) {
      await sleep(1_000);
      [badge, lists] = await Promise.all([badges(), fromLists()]);
    }
    expect(badge, '배지(/smt/badge-counts) = 각 목록의 강조 칸').toEqual(lists);
    return badge;
  };
  /** 이 의뢰의 무엇이 그 칸에 있는가. */
  const has = async (path: string, match: (item: any) => boolean): Promise<boolean> =>
    (await data<{ items: any[] }>(path)).items.some(match);

  const inUnsent = (): Promise<boolean> => has(`/api/admin/smt/orders?tab=unsent&pageSize=100&search=${encodeURIComponent(j.orderId)}`, (row) => row.orderId === j.orderId);
  /** 견적관리 줄의 트랙 표지(§15) — 트랙마다 어디까지 왔는가. */
  const trackSteps = async (): Promise<Record<string, string>> => {
    const { items } = await data<{ items: any[] }>(`/api/admin/smt/orders?tab=all&pageSize=100&search=${encodeURIComponent(j.orderId)}`);
    const row = items.find((item) => item.orderId === j.orderId);
    return Object.fromEntries(((row?.tracks ?? []) as { kind: string; step: string }[]).map((track) => [track.kind, track.step]));
  };
  const inAwaitingPayment = (): Promise<boolean> => has('/api/admin/smt/order-payments?tab=awaiting_payment&pageSize=100', (row) => row.odId === j.odId);
  const inPcbTodoPo = (): Promise<boolean> =>
    has(`/api/admin/pcb-cases?tab=todo_po&origin=smt&pageSize=100&q=${encodeURIComponent(TITLE)}`, (row) => row.specId === Number(j.specId));
  const inMaskTodo = (tab: 'todo_rfq' | 'todo_po'): Promise<boolean> =>
    has(`/api/admin/pcb-cases?tab=${tab}&origin=stencil&pageSize=100&q=${encodeURIComponent(TITLE)}`, (row) => row.specId === Number(j.maskSpecId));
  const inMaskReviewPending = (): Promise<boolean> => has('/api/admin/pcb-pos?tab=eq_pending&origin=stencil&pageSize=100', (row) => row.poId === j.maskPoId);
  const inMaskShipPending = (): Promise<boolean> =>
    has('/api/admin/pcb-shipments?tab=pending&origin=stencil&pageSize=100', (row) => (row.members as { poId: number }[]).some((member) => member.poId === j.maskPoId));
  const inPcbEqPending = (): Promise<boolean> => has('/api/admin/pcb-pos?tab=eq_pending&origin=smt&pageSize=100', (row) => row.poId === j.pcbPoId);
  const inPartsAwaiting = (): Promise<boolean> => has('/api/admin/bom-orders?tab=paid_unissued&origin=smt&pageSize=100', (row) => row.odId === j.odId);
  const inPcbShipPending = (): Promise<boolean> =>
    has('/api/admin/pcb-shipments?tab=pending&origin=smt&pageSize=100', (row) => (row.members as { poId: number }[]).some((member) => member.poId === j.pcbPoId));
  const inPartsShipPending = (): Promise<boolean> =>
    has('/api/admin/bom-shipments?tab=admin_pending&origin=smt&pageSize=100', (row) => row.shipmentId === j.bomShipmentId);
  const inEqAnswered = (eqId: number): Promise<boolean> => has('/api/admin/smt/eqs?tab=answered&pageSize=100', (row) => row.id === eqId);
  const inClaimsPending = (claimId: number): Promise<boolean> => has('/api/admin/smt/claims?tab=pending&pageSize=100', (row) => row.id === claimId);

  beforeAll(async () => {
    j = await openSmtJourney({ tag: RUN_TAG, key: 'BDG', title: TITLE });
    admin = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
  });

  afterAll(async () => {
    let left = null as Awaited<ReturnType<typeof cleanupSmtJourney>> | null;
    try {
      if (j !== undefined) left = await cleanupSmtJourney(j);
    } finally {
      await admin?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
    if (left !== null) expect(smtResidueTotal(left), `정리 뒤 잔재(${j.orderId}) ${JSON.stringify(left)}`).toBe(0);
  }, 180_000);

  step('B01 지금 DB 그대로 — 배지는 각 목록의 강조 칸(SMT 건만)과 같다', async () => {
    await consistent();
  });

  step('B02 수신 — 의뢰는 「견적 보내기 전」에 들고, PCB · 메탈마스크 · 부품은 대기다', async () => {
    await receiveSmtQuote(j);
    expect(await inUnsent(), '견적 보내기 전').toBe(true);
    expect(await trackSteps(), '받은 직후의 트랙').toEqual({ pcb: 'waiting', stencil: 'waiting', parts: 'waiting' });
    expect(await inMaskTodo('todo_rfq'), '메탈마스크 요청 대기').toBe(true);
    await consistent();
  });

  step('B03 견적 확정 — 트랙이 하나씩 확정되고, 보내면 칸에서 빠진다', async () => {
    await quotePcbPartByPartner(j);
    expect(await trackSteps(), 'PCB 확정 뒤').toEqual({ pcb: 'confirmed', stencil: 'waiting', parts: 'waiting' });
    await quoteMaskByPartner(j, { supply: 100_000 });
    expect(await trackSteps(), '메탈마스크 공급가 등록 뒤').toEqual({ pcb: 'confirmed', stencil: 'confirmed', parts: 'waiting' });
    expect(await inMaskTodo('todo_rfq'), '견적요청 뒤 메탈마스크 요청 대기').toBe(false);
    await quoteBomPartByPartner(j);
    expect(await trackSteps(), '부품 확정 뒤').toEqual({ pcb: 'confirmed', stencil: 'confirmed', parts: 'confirmed' });
    expect(await inUnsent(), 'SMT 확정 전').toBe(true);
    await confirmSmtReview(j);
    expect(await inUnsent(), '확정 뒤 견적 보내기 전').toBe(false);
    await consistent();
  });

  step('B04 주문 — 미입금 주문은 「주문·결제」 입금 대기에 든다', async () => {
    await orderSmtByFixture(j, BUYER);
    // 지름길은 입금된 주문을 만든다 — 주문서를 막 낸 상태(주문)로 되돌린다.
    const prisma = getPrisma();
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_order SET od_status = '주문' WHERE od_id = ?`, j.odId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET ct_status = '주문' WHERE od_id = ?`, j.odId);
    expect(await inAwaitingPayment(), '입금 대기').toBe(true);
    expect(await inPcbTodoPo(), '입금 전 PCB 발주 대기').toBe(false);
    expect(await inPartsAwaiting(), '입금 전 부품 발주 대기').toBe(false);
    await consistent();
  });

  step('B05 입금확인 — 입금 대기에서 빠지고 PCB · 부품이 「발주 대기」에 든다', async () => {
    // 화면의 [입금확인]이 부르는 그 주소(useConfirmSmtReceipt).
    const res = await api(j.A(), 'PATCH', '/api/admin/orders/status', { target: '입금', odIds: [j.odId], sendMail: false, sendSms: false });
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    expect(await inAwaitingPayment(), '입금확인 뒤 입금 대기').toBe(false);
    expect(await inPcbTodoPo(), 'PCB 발주 대기').toBe(true);
    expect(await inMaskTodo('todo_po'), '메탈마스크 발주 대기').toBe(true);
    expect(await inPartsAwaiting(), '부품 발주 대기').toBe(true);
    await consistent();
  });

  step('B06 화면 — 메뉴 배지 = 바깥 탭 숫자의 합 = 안쪽 강조 탭 숫자, 메뉴는 강조 탭으로 열린다', async () => {
    const { page } = admin;
    const expected = await consistent();

    /** 안쪽 화면의 탭 — 바깥 탭(smt-track-tabs)은 뺀다. 건수가 모두 오면 돌려준다. */
    const innerTabs = async (): Promise<{ key: string; count: number | null; attention: boolean; active: boolean }[]> =>
      page.evaluate(() => {
        const outer = document.querySelector('[data-testid="smt-track-tabs"]');
        return [...document.querySelectorAll('main [role="tab"][data-tab]')]
          .filter((el) => outer === null || !outer.contains(el))
          .map((el) => ({
            key: el.getAttribute('data-tab') ?? '',
            count: el.hasAttribute('data-count') ? Number(el.getAttribute('data-count')) : null,
            attention: el.getAttribute('data-attention') === 'true',
            active: el.getAttribute('data-state') === 'active',
          }));
      });
    const attentionSum = async (): Promise<number> => {
      let tabs = await innerTabs();
      await expect
        .poll(async () => {
          tabs = await innerTabs();
          return tabs.length > 0 && tabs.filter((tab) => tab.attention).every((tab) => tab.count !== null);
        }, { timeout: 20_000, message: '안쪽 화면의 탭 건수가 오지 않았습니다' })
        .toBe(true);
      return tabs.filter((tab) => tab.attention).reduce((sum, tab) => sum + (tab.count ?? 0), 0);
    };
    const activeIsAttention = async (): Promise<boolean> => (await innerTabs()).some((tab) => tab.active && tab.attention);
    const menuBadge = async (key: string): Promise<number> => {
      const link = page.locator(`a[data-menu="${key}"]`);
      await link.waitFor();
      return Number(await link.getAttribute('data-badge'));
    };
    const outerCount = async (track: string): Promise<number | null> => {
      const tab = page.locator(`[data-testid="smt-track-tabs"] [role="tab"][data-tab="${track}"]`);
      await tab.waitFor();
      const value = await tab.getAttribute('data-count');
      return value === null ? null : Number(value);
    };

    // 단계 화면 — 탭마다: 바깥 숫자 = 서버 배지 = 안쪽 강조 칸 합. 처음 열면 강조 칸이 먼저 보인다.
    const stages: { path: string; menu: string; tracks: Record<string, number> }[] = [
      { path: '/admin/smt/pos', menu: 'smt-pos', tracks: { pcb: expected.pos.pcb, stencil: expected.pos.stencil, parts: expected.pos.parts, smt: expected.pos.smt } },
      { path: '/admin/smt/logistics', menu: 'smt-logistics', tracks: { pcb: expected.logistics.pcb, stencil: expected.logistics.stencil, parts: expected.logistics.parts } },
    ];
    for (const stage of stages) {
      for (const [track, want] of Object.entries(stage.tracks)) {
        await gotoApp(page, `${stage.path}?track=${track}`);
        await page.getByTestId('smt-track-tabs').waitFor();
        await expect.poll(() => outerCount(track), { timeout: 20_000, message: `${stage.path} ${track} 바깥 탭` }).toBe(want);
        expect(await attentionSum(), `${stage.path} ${track} 안쪽 강조 칸 합`).toBe(want);
        expect(await activeIsAttention(), `${stage.path} ${track} 처음 열린 탭이 강조 칸`).toBe(true);
      }
      expect(await menuBadge(stage.menu), `${stage.menu} 메뉴 배지`).toBe(total(stage.tracks));
    }

    // 단계 화면이 아닌 메뉴 — 메뉴 배지 = 그 화면의 강조 칸 합, 처음 열면 강조 칸.
    const pages: { path: string; menu: string; want: number }[] = [
      { path: '/admin/smt/quotes', menu: 'smt-quotes', want: expected.quotes },
      { path: '/admin/smt/orders', menu: 'smt-orders', want: expected.orders },
      { path: '/admin/smt/assembly', menu: 'smt-assembly', want: expected.assembly },
      { path: '/admin/smt/claims', menu: 'smt-claims', want: expected.claims },
    ];
    for (const target of pages) {
      await gotoApp(page, target.path);
      expect(await attentionSum(), `${target.path} 강조 칸 합`).toBe(target.want);
      expect(await activeIsAttention(), `${target.path} 처음 열린 탭이 강조 칸`).toBe(true);
      // 배지 숫자는 목록과 따로 온다 — 올 때까지 기다린다.
      await expect.poll(() => menuBadge(target.menu), { timeout: 20_000, message: `${target.menu} 메뉴 배지` }).toBe(target.want);
    }
    // 메탈마스크 메뉴(§19) — 배지가 서버의 수와 같다(발주·확인은 안쪽 강조 칸 합과도 같다).
    await gotoApp(page, '/admin/metalmask/pos');
    expect(await attentionSum(), '메탈마스크 발주·확인 강조 칸 합').toBe(expected.mask.pos);
    for (const [section, want] of Object.entries(expected.mask)) {
      await expect.poll(() => menuBadge(`mask-${section}`), { timeout: 20_000, message: `mask-${section} 메뉴 배지` }).toBe(want);
    }
    expect(total(expected.pos), '이 건의 PCB · 메탈마스크 · 부품이 발주 대기에 있다').toBeGreaterThanOrEqual(3);
    expect(admin.pageErrors).toEqual([]);
  });

  step('B07 PCB 발주 — 발주 대기에서 빠지고, 협력사가 EQ 승인을 요청하면 「EQ 승인 대기」에 든다', async () => {
    await issuePcbPo(j);
    expect(await inPcbTodoPo(), '발주 뒤 발주 대기').toBe(false);
    await requestPcbEq(j);
    expect(await inPcbEqPending(), 'EQ 승인 대기').toBe(true);
    await consistent();
    await approvePcbEq(j);
    expect(await inPcbEqPending(), '승인 뒤 EQ 승인 대기').toBe(false);
  });

  step('B08 PCB 선적 — 협력사가 보내면 「입고·처리 대기」에 들고, 입고 확인하면 빠진다', async () => {
    await producePcb(j);
    await shipPcb(j);
    expect(await inPcbShipPending(), '입고·처리 대기').toBe(true);
    await consistent();
    await receivePcbShipment(j);
    expect(await inPcbShipPending(), '입고 뒤 입고·처리 대기').toBe(false);
  });

  step('B09 부품 발주 · 선적 — 발주하면 발주 대기에서 빠지고, 보내면 「내 차례」에 들고, 입고하면 빠진다', async () => {
    await issueBomPo(j);
    expect(await inPartsAwaiting(), '발주 뒤 부품 발주 대기').toBe(false);
    await shipBom(j);
    expect(await inPartsShipPending(), '부품 선적 내 차례').toBe(true);
    await consistent();
    await receiveBomShipment(j);
    expect(await inPartsShipPending(), '입고 뒤 내 차례').toBe(false);
  });

  step('B10 메탈마스크 — 발주 · 확인 · 선적마다 그 칸에 들고 나며, 입고로 자재가 모이면 「조립 대기」에 든다', async () => {
    await issueMaskPo(j);
    expect(await inMaskTodo('todo_po'), '발주 뒤 메탈마스크 발주 대기').toBe(false);
    await requestMaskReview(j);
    expect(await inMaskReviewPending(), '확인 승인 대기').toBe(true);
    await consistent();
    await approveAndProduceMask(j);
    expect(await inMaskReviewPending(), '확인 뒤').toBe(false);
    await consistent();
    await shipMask(j);
    expect(await inMaskShipPending(), '메탈마스크 입고·처리 대기').toBe(true);
    await consistent();
    expect(await smtQueueBucket(j)).toBe('materials');
    await receiveMask(j);
    expect(await inMaskShipPending(), '입고 뒤').toBe(false);
    expect(await smtQueueBucket(j)).toBe('ready');
    await consistent();
  });

  step('B11 SMT 확인 요청 — 고객이 회신하면 「회신 옴」에 들고, 확인을 마치면 빠진다', async () => {
    const created = await api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/eqs`, {
      topic: 'assembly',
      message: '조립 전에 확인이 필요한 사항입니다.',
      questions: [`[E2E ${RUN_TAG}] J1 방향을 실크 기준으로 맞출까요?`],
    });
    expect(created.status, JSON.stringify(created.json).slice(0, 300)).toBe(200);
    const eqId = Number((created.json as { data: { eq: { id: number } } }).data.eq.id);
    expect(await inEqAnswered(eqId), '회신 전').toBe(false);
    const mine = await api(j.C(), 'GET', `/api/smt/eqs?odId=${j.odId}`);
    const eq = (mine.json as { data: { eqs: { id: number; version: number }[] } }).data.eqs.find((entry) => entry.id === eqId);
    const answered = await api(j.C(), 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: eq?.version ?? 0, answers: ['네, 실크 기준으로 맞춰 주세요.'] });
    expect(answered.status, JSON.stringify(answered.json).slice(0, 300)).toBe(200);
    expect(await inEqAnswered(eqId), '회신 옴').toBe(true);
    // 열린 확인 요청이 있어도 조립 대기 칸에는 남는다 — 배지는 탭 숫자와 같아야 한다(§13.20).
    expect(await smtQueueBucket(j)).toBe('ready');
    await consistent();
    const closed = await api(j.A(), 'POST', `/api/admin/smt/eqs/${String(eqId)}/close`, { note: '회신대로 진행' });
    expect(closed.status, JSON.stringify(closed.json).slice(0, 300)).toBe(200);
    expect(await inEqAnswered(eqId), '확인 뒤 회신 옴').toBe(false);
  });

  step('B12 조립 · 배송 — 작업 중에는 빠지고, 조립을 마치면 「배송 대기」에 들고, 보내면 빠진다', async () => {
    for (const to of ['assembling', 'inspecting', 'done']) {
      const moved = await moveSmtAssembly(j, to);
      expect(moved.status, `${to}: ${JSON.stringify(moved.json).slice(0, 300)}`).toBe(200);
      if (to === 'assembling') expect(await smtQueueBucket(j)).toBe('working');
    }
    expect(await smtQueueBucket(j)).toBe('to_ship');
    await consistent();
    const shipped = await shipSmtOrder(j, `E2EBDG${RUN_TAG}`);
    expect(shipped.status, JSON.stringify(shipped.json).slice(0, 300)).toBe(200);
    expect(await smtQueueBucket(j)).toBe('shipped');
    const done = await completeSmtOrder(j);
    expect(done.status, JSON.stringify(done.json).slice(0, 300)).toBe(200);
    await consistent();
  });

  step('B13 클레임 — 접수되면 「할 일」에 들고, 종결하면 빠진다', async () => {
    const proxied = await api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/claims`, {
      kind: 'assembly',
      affectedQty: 1,
      description: `[E2E ${RUN_TAG}] U1 납 브리지 확인 요청`,
      requestedRemedy: 'consult',
    });
    expect(proxied.status, JSON.stringify(proxied.json).slice(0, 300)).toBe(200);
    const claim = (proxied.json as { data: { claim?: { id: number; version: number }; id?: number; version?: number } }).data;
    const claimId = Number(claim.claim?.id ?? claim.id);
    expect(await inClaimsPending(claimId), '할 일').toBe(true);
    await consistent();

    const version = async (): Promise<number> =>
      (await data<{ claims: { id: number; version: number }[] }>(`/api/admin/smt/orders/${String(j.orderRowId)}/claims`)).claims.find((row) => row.id === claimId)?.version ?? 0;
    const transition = (body: Record<string, unknown>) => api(j.A(), 'PATCH', `/api/admin/smt/claims/${String(claimId)}`, body);
    expect((await transition({ action: 'start_review', expectedVersion: await version() })).status).toBe(200);
    expect(await inClaimsPending(claimId), '검토 중도 할 일').toBe(true);
    const rejected = await transition({ action: 'reject', expectedVersion: await version(), faultType: 'customer', response: '사용 중 발생한 손상으로 확인되었습니다.' });
    expect(rejected.status, JSON.stringify(rejected.json).slice(0, 300)).toBe(200);
    expect(await inClaimsPending(claimId), '처리 불가 뒤 할 일').toBe(false);
    await consistent();
  });
});
