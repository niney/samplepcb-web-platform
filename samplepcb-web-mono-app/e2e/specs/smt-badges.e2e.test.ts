// SMT 메뉴 배지 = 탭 숫자 (docs/SMARTSMT_INTEGRATION.md §13.20)
//
// 규칙: 단계 화면의 바깥 탭 [PCB | 부품 | 메탈마스크 | SMT] 건수 = 그 탭 안 화면의 강조 칸 건수(SMT 건만). 왼쪽 메뉴 배지는 두 화면 모두
// 「전체」 탭의 할 일(의뢰 수, §20 · §22)이다. 두 「전체」의 줄이 단계마다 맞게 바뀌는지도 같은 여정에서 본다.
// 숫자는 서버 한 곳(GET /api/admin/smt/badge-counts)이 센다. 여기서 보는 것:
//
//   B01 지금 DB 그대로        배지 = 각 목록 API 의 강조 칸 건수(origin=smt, 메탈마스크는 origin=stencil — 메탈마스크 메뉴의 배지도 함께, §19)
//   B02~B13 의뢰 한 건       단계를 지날 때마다 그 칸에 들고 나며, 그때마다 배지 = 목록이 맞는다
//   B06 화면                바깥 탭 숫자 = 안쪽 강조 탭 숫자, 메뉴 배지 = 서버의 수, 메뉴를 열면 강조 탭이 먼저 열린다
// SMT 상세의 「발주·EQ」(§21) · 「선적·입고」(§22) 탭도 이 여정에서 본다 — 목록과 같은 줄 · 같은 차례를 말하고, 왼쪽 메뉴가 보는 탭을 따라 켜지는지.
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
  confirmSmtWorkOrder,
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
  snap,
  SMT_JOURNEY_ADMIN,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const TITLE = `E2E-배지-${RUN_TAG}`;
const BUYER = `E2E SMT BDG ${RUN_TAG}`;

interface Badges {
  quotes: number;
  pos: { all: number; pcb: number; stencil: number; parts: number; smt: number };
  logistics: { all: number; pcb: number; stencil: number; parts: number };
  orders: number;
  assembly: number;
  claims: number;
  mask: { rfqs: number; pos: number; remittances: number; shipments: number };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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
    const [orders, pcbCases, pcbPos, bomOrders, eqs, pcbShip, bomShip, payments, queue, claims, maskCases, maskRfqs, maskPos, maskRemits, maskShip, board, bomPos, arrivals] = await Promise.all([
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
      counts('/api/admin/smt/po-board?tab=todo&page=1&pageSize=1'),
      counts('/api/admin/bom-pos?tab=purchase&origin=smt&page=1&pageSize=1'),
      counts('/api/admin/smt/logistics-board?tab=todo&page=1&pageSize=1'),
    ]);
    return {
      quotes: orders.unsent,
      pos: {
        all: board.todo,
        pcb: pcbCases.todoPo + pcbPos.eq_pending,
        stencil: maskCases.todoPo + maskPos.eq_pending,
        parts: bomOrders.paidUnissued + bomPos.purchase,
        smt: eqs.answered,
      },
      logistics: { all: arrivals.todo, pcb: pcbShip.pending, stencil: maskShip.pending, parts: bomShip.adminPending },
      orders: payments.awaitingPayment,
      assembly: queue.check + queue.toShip,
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

  /** 「전체」 탭(§20)의 이 의뢰 — 줄마다의 상태와 놓인 칸. 결제 전이면 null. */
  const board = async (): Promise<{ bucket: string; rows: Record<string, string>; item: any } | null> => {
    const { items } = await data<{ items: any[] }>(`/api/admin/smt/po-board?tab=all&pageSize=50&q=${encodeURIComponent(j.orderId)}`);
    const item = items.find((row) => row.orderId === j.orderId);
    if (item === undefined) return null;
    return { bucket: item.bucket as string, rows: Object.fromEntries((item.rows as { kind: string; state: string }[]).map((row) => [row.kind, row.state])), item };
  };
  const boardIs = async (bucket: string, rows: Record<string, string>, when: string): Promise<void> => {
    const now = await board();
    expect(now === null ? null : { bucket: now.bucket, rows: now.rows }, `「전체」 — ${when}`).toEqual({ bucket, rows });
  };

  /** 선적·입고의 「전체」 탭(§22)에서 이 의뢰 — 줄마다의 상태와 놓인 칸. */
  const logi = async (): Promise<{ bucket: string; rows: Record<string, string>; item: any } | null> => {
    const { items } = await data<{ items: any[] }>(`/api/admin/smt/logistics-board?tab=all&pageSize=50&q=${encodeURIComponent(j.orderId)}`);
    const item = items.find((row) => row.orderId === j.orderId);
    if (item === undefined) return null;
    return { bucket: item.bucket as string, rows: Object.fromEntries((item.rows as { kind: string; state: string }[]).map((row) => [row.kind, row.state])), item };
  };
  const logiIs = async (bucket: string, rows: Record<string, string>, when: string): Promise<void> => {
    const now = await logi();
    expect(now === null ? null : { bucket: now.bucket, rows: now.rows }, `선적·입고 「전체」 — ${when}`).toEqual({ bucket, rows });
  };
  const openLogiTab = async (): Promise<void> => {
    await gotoApp(admin.page, `/admin/smt/quotes/${String(j.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/logistics')}&_t=${String(Date.now())}`);
    await admin.page.getByTestId('smt-logi-table').waitFor();
  };
  const logiLine = (kind: string) => admin.page.getByTestId(`smt-logi-line-${kind}-order`);

  /** SMT 상세를 「발주·EQ」에서 들어온 주소로 연다 — 발주·EQ 탭이 먼저 보인다(§21). */
  const openPoTab = async (): Promise<void> => {
    await gotoApp(admin.page, `/admin/smt/quotes/${String(j.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/pos')}&_t=${String(Date.now())}`);
    await admin.page.getByTestId('smt-po-table').waitFor();
  };
  const poLine = (kind: string) => admin.page.getByTestId(`smt-po-line-${kind}`);
  const stepStates = async (): Promise<Record<string, string | null>> => {
    const out: Record<string, string | null> = {};
    for (const key of ['order', 'po', 'receive', 'assembly', 'ship']) out[key] = await admin.page.getByTestId(`smt-po-step-${key}`).getAttribute('data-state');
    return out;
  };
  /** 켜진 왼쪽 메뉴. */
  const activeMenu = (): Promise<string | null> => admin.page.locator('a[data-menu][data-active="true"]').first().getAttribute('data-menu');
  const activeView = (): Promise<string | null> => admin.page.locator('[data-testid="smt-view-tabs"] [role="tab"][data-state="active"]').getAttribute('data-tab');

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
    expect(await board(), '입금 전에는 「전체」에 없다').toBeNull();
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
    await boardIs('todo', { pcb: 'po_ready', parts: 'po_ready', stencil: 'po_ready' }, '입금 뒤');
    await logiIs('before', { pcb: 'not_ordered', parts: 'not_ordered', stencil: 'not_ordered' }, '아직 발주하지 않았다 — 전체에만');
    await consistent();
  });

  step('B05a 삭제 — 결제된 의뢰의 Case 는 발주 전이어도 결제된 주문으로 막힌다(§20)', async () => {
    for (const specId of [Number(j.specId), Number(j.maskSpecId)]) {
      const preview = await api(j.A(), 'POST', '/api/admin/pcb-projects/delete-preview', { ids: [specId] });
      expect(preview.status, JSON.stringify(preview.json).slice(0, 300)).toBe(200);
      const item = (preview.json as { data: { items: any[] } }).data.items[0];
      expect(item, `#${String(specId)} 프리뷰`).toMatchObject({ deletable: false, deletesOrder: false });
      expect(item.blockReasons).toContain('PAID_ORDER');
      const run = await api(j.A(), 'POST', '/api/admin/pcb-projects/delete', { ids: [specId], acknowledgeIrreversible: true, reason: `[E2E ${RUN_TAG}] 막히는지 확인` });
      expect(run.status, JSON.stringify(run.json).slice(0, 300)).toBe(200);
      expect((run.json as { data: { results: any[] } }).data.results[0]).toMatchObject({ outcome: 'blocked', blockReason: 'PAID_ORDER' });
    }
    expect((await board())?.rows, '그대로 남아 있다').toEqual({ pcb: 'po_ready', parts: 'po_ready', stencil: 'po_ready' });
  });

  step('B06 화면 — 바깥 탭 숫자 = 안쪽 강조 탭 숫자, 메뉴 배지도 서버의 수와 같고, 메뉴는 강조 탭으로 열린다', async () => {
    const { page } = admin;
    const expected = await consistent();

    /** 안쪽 화면의 탭 — 바깥 탭(smt-track-tabs)은 뺀다. 건수가 모두 오면 돌려준다. */
    const innerTabs = async (): Promise<{ key: string; count: number | null; todo: number | null; attention: boolean; active: boolean }[]> =>
      page.evaluate(() => {
        const outer = document.querySelector('[data-testid="smt-track-tabs"]');
        return [...document.querySelectorAll('main [role="tab"][data-tab]')]
          .filter((el) => outer === null || !outer.contains(el))
          .map((el) => ({
            key: el.getAttribute('data-tab') ?? '',
            count: el.hasAttribute('data-count') ? Number(el.getAttribute('data-count')) : null,
            // 칸의 일부만 내 차례인 탭(생산·납품의 배송) — 노란 알약의 수.
            todo: el.hasAttribute('data-todo') ? Number(el.getAttribute('data-todo')) : null,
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
      return tabs.filter((tab) => tab.attention).reduce((sum, tab) => sum + (tab.todo ?? tab.count ?? 0), 0);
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
    const stages: { path: string; menu: string; badge: number; tracks: Record<string, number> }[] = [
      { path: '/admin/smt/pos', menu: 'smt-pos', badge: expected.pos.all, tracks: { ...expected.pos } },
      { path: '/admin/smt/logistics', menu: 'smt-logistics', badge: expected.logistics.all, tracks: { ...expected.logistics } },
    ];
    for (const stage of stages) {
      for (const [track, want] of Object.entries(stage.tracks)) {
        await gotoApp(page, `${stage.path}?track=${track}`);
        await page.getByTestId('smt-track-tabs').waitFor();
        await expect.poll(() => outerCount(track), { timeout: 20_000, message: `${stage.path} ${track} 바깥 탭` }).toBe(want);
        expect(await attentionSum(), `${stage.path} ${track} 안쪽 강조 칸 합`).toBe(want);
        expect(await activeIsAttention(), `${stage.path} ${track} 처음 열린 탭이 강조 칸`).toBe(true);
      }
      expect(await menuBadge(stage.menu), `${stage.menu} 메뉴 배지`).toBe(stage.badge);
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
    expect(expected.pos.pcb + expected.pos.stencil + expected.pos.parts, '이 건의 PCB · 메탈마스크 · 부품이 발주 대기에 있다').toBeGreaterThanOrEqual(3);
    expect(admin.pageErrors).toEqual([]);
  });

  step('B06a 「전체」 화면 — 한 의뢰가 세 줄로 묶이고, 줄의 단추는 그 Case 로 갔다가 이 목록으로 돌아온다(§20)', async () => {
    const { page } = admin;
    const row = (kind: string) => page.getByTestId(`smt-po-row-${String(j.orderRowId)}-${kind}`);
    // 메뉴를 열면 「전체」의 할 일이 먼저다.
    await gotoApp(page, '/admin/smt/pos');
    await page.getByTestId('smt-po-board').waitFor();
    expect(await page.locator('[data-testid="smt-track-tabs"] [role="tab"][data-state="active"]').getAttribute('data-tab')).toBe('all');
    await page.getByPlaceholder('의뢰, 고객, 주문번호, 업체 검색').fill(j.orderId);
    await page.getByRole('button', { name: 'Search' }).click();
    await row('pcb').waitFor();
    // 찾기 전의 목록이 새 목록이 올 때까지 남아 있다.
    await expect.poll(() => page.locator('[data-testid^="smt-po-group-"]').count(), { timeout: 10_000, message: '찾은 의뢰만' }).toBe(1);
    for (const kind of ['pcb', 'parts', 'stencil']) {
      expect(await row(kind).getByTestId('smt-po-state').innerText(), kind).toBe('발주 전');
      expect((await row(kind).getByTestId('smt-po-action').innerText()).trim(), kind).toBe('발주하기');
    }
    const cases: Record<string, string> = { pcb: `/admin/pcb/cases/${String(j.specId)}`, parts: `/admin/smartbom/cases/${String(j.cloneId)}`, stencil: `/admin/metalmask/cases/${String(j.maskSpecId)}` };
    for (const [kind, path] of Object.entries(cases)) {
      await row(kind).getByTestId('smt-po-action').click();
      await page.waitForURL((url) => url.pathname.endsWith(path));
      const back = page.getByRole('link', { name: 'SMT 발주·EQ' });
      await back.waitFor();
      await back.click();
      await row(kind).waitFor();
      expect(new URL(page.url()).searchParams.get('q'), `${kind} — 찾던 목록 그대로`).toBe(j.orderId);
    }
    // 의뢰 이름은 SMT 상세로 간다.
    await page.getByTestId('smt-po-open').click();
    await page.waitForURL((url) => url.pathname.includes('/admin/smt/quotes/'));
    await page.getByRole('link', { name: '발주·EQ로' }).waitFor();
    expect(admin.pageErrors).toEqual([]);
  });

  step('B06b 상세의 「발주·EQ」 탭 — 들어온 자리에 맞는 탭이 열리고, 메뉴가 따라 켜지며, Case 에 갔다 와도 그 탭이다(§21)', async () => {
    const { page } = admin;
    // 앞 걸음에서 「발주·EQ」의 의뢰 이름을 눌러 들어왔다.
    await page.getByTestId('smt-po-table').waitFor();
    expect(await activeView()).toBe('po');
    expect(await activeMenu()).toBe('smt-pos');
    expect(await page.getByTestId('smt-po-title').innerText()).toContain(TITLE);
    expect(await page.locator('[data-testid="smt-view-tabs"] [data-tab="po"]').getAttribute('data-count'), '할 일이 있는 줄 수').toBe('3');
    expect(await stepStates()).toEqual({ order: 'done', po: 'now', receive: 'todo', assembly: 'todo', ship: 'todo' });
    for (const kind of ['pcb', 'parts', 'stencil']) {
      expect(await poLine(kind).getByTestId('smt-po-line-state').innerText(), kind).toBe('발주 전');
      expect((await poLine(kind).getByTestId('smt-po-line-open').innerText()).trim(), kind).toBe('발주하기');
    }
    expect((await page.getByTestId('smt-po-count').innerText()).trim()).toBe('발주 0 / 3 · 입고 0 / 3');
    expect(await page.getByTestId('smt-po-totals-amount').innerText()).toBe('—');
    // 견적을 고치는 단추는 견적 탭에만 있다.
    expect(await page.getByTestId('smt-delete-order').count()).toBe(0);

    const { pathname, search } = new URL(page.url());
    await poLine('pcb').getByTestId('smt-po-line-open').click();
    await page.waitForURL((url) => url.pathname.endsWith(`/admin/pcb/cases/${String(j.specId)}`));
    await page.getByRole('link', { name: 'SMT 의뢰' }).first().click();
    await page.waitForURL((url) => url.pathname === pathname);
    expect(new URL(page.url()).search, '떠난 주소 그대로').toBe(search);
    await page.getByTestId('smt-po-table').waitFor();

    // 견적 탭 — 지금까지의 화면 그대로이고 메뉴는 견적관리다. 탭은 주소에 남는다.
    await page.locator('[data-testid="smt-view-tabs"] [data-tab="quote"]').click();
    await page.getByTestId('smt-order-items').waitFor();
    await expect.poll(activeMenu).toBe('smt-quotes');
    expect(new URL(page.url()).searchParams.get('view')).toBe('quote');
    expect(await page.getByTestId('smt-delete-order').count()).toBe(1);
    await page.reload();
    await page.getByTestId('smt-order-items').waitFor();
    expect(await activeView(), '새로 불러와도 그 탭').toBe('quote');
    // 판매가는 견적 탭의 묶음 합계와 같다.
    const sale = async (group: string): Promise<string> => (await page.getByTestId(`smt-group-${group}-amount`).innerText()).trim();
    const sales = { pcb: await sale('pcb'), parts: await sale('parts'), stencil: await sale('stencil') };
    await page.locator('[data-testid="smt-view-tabs"] [data-tab="po"]').click();
    for (const [kind, amount] of Object.entries(sales)) expect((await poLine(kind).getByTestId('smt-po-line-sale').innerText()).trim(), `${kind} 판매가`).toBe(amount);
    await expect.poll(activeMenu).toBe('smt-pos');
    // 견적관리에서 들어오면 견적 탭이 먼저다.
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/quotes')}`);
    await page.getByTestId('smt-order-items').waitFor();
    expect([await activeView(), await activeMenu()]).toEqual(['quote', 'smt-quotes']);
    expect(admin.pageErrors).toEqual([]);
  });

  step('B07 PCB 발주 — 발주 대기에서 빠지고, 협력사가 EQ 승인을 요청하면 「EQ 승인 대기」에 든다', async () => {
    await issuePcbPo(j);
    expect(await inPcbTodoPo(), '발주 뒤 발주 대기').toBe(false);
    await boardIs('todo', { pcb: 'po_waiting', parts: 'po_ready', stencil: 'po_ready' }, 'PCB 발주 뒤');
    const issued = (await board())?.item.rows[0];
    expect(issued, '업체 · 발주가 · 납기').toMatchObject({ partnerCount: 1, amount: expect.any(Number), dueAt: expect.any(String), eqApproved: false });
    await requestPcbEq(j);
    expect(await inPcbEqPending(), 'EQ 승인 대기').toBe(true);
    expect((await board())?.rows.pcb, 'EQ 승인 차례').toBe('eq_approve');
    await consistent();
    // 상세의 「발주·EQ」 탭(§21) — 발주서와 EQ 가 보이고, 고객에게 물은 회차가 있으면 질문과 회신까지 읽는다.
    await openPoTab();
    expect(await poLine('pcb').getByTestId('smt-po-line-state').innerText()).toBe('EQ 승인 대기');
    expect(await poLine('pcb').getByTestId('smt-po-line-partner').innerText()).toContain(`PO #${String(j.pcbPoId)}`);
    expect((await poLine('pcb').getByTestId('smt-po-line-open').innerText()).trim()).toBe('EQ 확인');
    const eqEntry = admin.page.getByTestId('smt-po-eq-pcb');
    expect(await eqEntry.getByTestId('smt-po-eq-note').innerText()).toContain('고객에게 물을 것이 있는지');
    const prisma = getPrisma();
    const review = await prisma.spPcbEqReview.create({
      data: {
        poId: BigInt(j.pcbPoId ?? 0),
        specId: BigInt(j.specId ?? 0),
        status: 'answered',
        format: 'items',
        message: '',
        sharedFileIds: [],
        requestedBy: 'e2e-admin',
        requestedAt: new Date(Date.now() + 60_000),
        decidedAt: new Date(Date.now() + 120_000),
        items: {
          create: [
            { seq: 0, category: 'pad', question: `[E2E ${RUN_TAG}] U3 패드 간격을 0.1mm 로 넓혀도 될까요?`, options: [{ key: 'A', label: '넓혀 주세요', labelOrig: null, recommended: true, requiresComment: false }], figures: [], answerKey: 'A', answerComment: '0.1mm 만' },
          ],
        },
      },
    });
    try {
      await openPoTab();
      const asked = eqEntry.getByTestId('smt-po-eq-item');
      expect(await asked.innerText()).toContain('U3 패드 간격을 0.1mm 로 넓혀도 될까요?');
      expect((await asked.getByTestId('smt-po-eq-answer').innerText()).trim()).toBe('↳ 넓혀 주세요 — 0.1mm 만');
      expect(await eqEntry.getByTestId('smt-po-eq-badge').innerText()).toContain('회신');
      await snap(admin.page, 'smt-po-detail-eq');
    } finally {
      await prisma.spPcbEqReview.delete({ where: { id: review.id } });
    }
    await approvePcbEq(j);
    expect(await inPcbEqPending(), '승인 뒤 EQ 승인 대기').toBe(false);
    expect((await board())?.item.rows[0], '승인 뒤').toMatchObject({ state: 'producing', eqApproved: true });
    await logiIs('doing', { pcb: 'making', parts: 'not_ordered', stencil: 'not_ordered' }, 'PCB 제조 중');
  });

  step('B07a 지연 — 업체 납기가 지났는데 안 들어왔으면 「할 일」이 되고, 목록과 상세가 같은 말을 한다(§22)', async () => {
    const { page } = admin;
    const prisma = getPrisma();
    const poId = BigInt(j.pcbPoId ?? 0);
    const before = await prisma.spPcbPo.findUnique({ where: { id: poId }, select: { deliveryDate: true } });
    await prisma.spPcbPo.update({ where: { id: poId }, data: { deliveryDate: new Date(Date.now() - 3 * 86_400_000) } });
    try {
      const now = await logi();
      expect(now?.bucket, '늦은 자재는 할 일').toBe('todo');
      expect(now?.item.rows[0], '늦은 줄').toMatchObject({ kind: 'pcb', supply: 'order', state: 'making', late: true });
      await consistent();
      // 메뉴를 열면 「전체」의 할 일이 먼저고, 이 의뢰가 세 줄로 선다.
      await gotoApp(page, '/admin/smt/logistics');
      await page.getByTestId('smt-logi-board').waitFor();
      expect(await page.locator('[data-testid="smt-track-tabs"] [role="tab"][data-state="active"]').getAttribute('data-tab')).toBe('all');
      await page.getByPlaceholder('의뢰, 고객, 주문번호, 업체, 송장 검색').fill(j.orderId);
      await page.getByRole('button', { name: 'Search' }).click();
      const row = (kind: string) => page.getByTestId(`smt-logi-row-${String(j.orderRowId)}-${kind}-order`);
      await row('pcb').waitFor();
      await expect.poll(() => page.locator('[data-testid^="smt-logi-group-"]').count(), { timeout: 10_000, message: '찾은 의뢰만' }).toBe(1);
      expect(await row('pcb').getByTestId('smt-logi-state').innerText()).toBe('제조 중');
      expect(await row('pcb').getByTestId('smt-logi-late').innerText()).toBe('납기 지남');
      expect((await row('pcb').getByTestId('smt-logi-action').innerText()).trim()).toBe('납기 확인');
      expect(await row('parts').getByTestId('smt-logi-late').count()).toBe(0);
      expect((await row('parts').getByTestId('smt-logi-action').innerText()).trim()).toBe('보기');
      await snap(page, 'smt-logi-board-late');
      // 단추는 그 Case 로 갔다가 찾던 목록으로 돌아온다.
      await row('pcb').getByTestId('smt-logi-action').click();
      await page.waitForURL((url) => url.pathname.endsWith(`/admin/pcb/cases/${String(j.specId)}`));
      const back = page.getByRole('link', { name: 'SMT 선적·입고' });
      await back.waitFor();
      await back.click();
      await row('pcb').waitFor();
      expect(new URL(page.url()).searchParams.get('q'), '찾던 목록 그대로').toBe(j.orderId);
      // 의뢰 이름은 SMT 상세의 「선적·입고」 탭으로 간다.
      await page.getByTestId('smt-logi-open').click();
      await page.getByTestId('smt-logi-table').waitFor();
      expect([await activeView(), await activeMenu()]).toEqual(['logistics', 'smt-logistics']);
      expect(await page.locator('[data-testid="smt-view-tabs"] [data-tab="logistics"]').getAttribute('data-count'), '할 일이 있는 줄 수').toBe('1');
      expect((await page.getByTestId('smt-logi-count').innerText()).trim()).toBe('입고 0 / 3');
      expect(await logiLine('pcb').getByTestId('smt-logi-line-late').innerText()).toBe('납기 지남');
      expect(await logiLine('pcb').getByTestId('smt-logi-line-sender').innerText()).toContain(`PO #${String(j.pcbPoId)}`);
      expect((await logiLine('pcb').getByTestId('smt-logi-line-open').innerText()).trim()).toBe('납기 확인');
      // 트랙에 맡긴 자재의 입고는 Case 에서 한다 — 여기에는 적는 단추가 없다.
      expect(await page.getByTestId('smt-logi-line-receive').count()).toBe(0);
      expect(admin.pageErrors).toEqual([]);
    } finally {
      await prisma.spPcbPo.update({ where: { id: poId }, data: { deliveryDate: before?.deliveryDate ?? null } });
    }
    expect((await logi())?.bucket, '납기를 되돌리면 기다리는 일').toBe('doing');
  });

  step('B08 PCB 선적 — 협력사가 보내면 「입고·처리 대기」에 들고, 입고 확인하면 빠진다', async () => {
    await producePcb(j);
    expect((await board())?.rows.pcb, '생산 완료 — 발주 쪽 일은 끝').toBe('ordered');
    expect((await logi())?.rows.pcb, '협력사가 보낼 차례').toBe('to_ship');
    await shipPcb(j);
    expect(await inPcbShipPending(), '입고·처리 대기').toBe(true);
    await logiIs('todo', { pcb: 'in_transit', parts: 'not_ordered', stencil: 'not_ordered' }, 'PCB 가 오는 중');
    expect((await logi())?.item.rows[0].legs[0], '운송사와 송장').toMatchObject({ mode: 'domestic', carrier: 'CJ대한통운', trackingNumber: `SMT-PCB-${j.tag}`, receivedAt: null });
    await consistent();
    await receivePcbShipment(j);
    expect(await inPcbShipPending(), '입고 뒤 입고·처리 대기').toBe(false);
    await boardIs('todo', { pcb: 'received', parts: 'po_ready', stencil: 'po_ready' }, 'PCB 입고 뒤');
    await logiIs('doing', { pcb: 'received', parts: 'not_ordered', stencil: 'not_ordered' }, '하나가 들어왔다');
  });

  step('B09 부품 발주 · 선적 — 발주하면 발주 대기에서 빠지고, 보내면 「내 차례」에 들고, 입고하면 빠진다', async () => {
    await issueBomPo(j);
    expect(await inPartsAwaiting(), '발주 뒤 부품 발주 대기').toBe(false);
    expect((await board())?.rows.parts, '협력사가 확인한 발주서').toBe('ordered');
    // 공급사 발주서는 확인할 사람이 관리자다 — 같은 발주서를 공급사 것으로 돌려 구매 확인 대기를 본다.
    const prisma = getPrisma();
    const supplier = await prisma.spPartner.findFirst({ where: { supplierCode: { not: null } }, select: { id: true } });
    expect(supplier, '공급사 조직').not.toBeNull();
    const poId = BigInt(j.bomPoId ?? 0);
    const own = await prisma.spBomPo.findUnique({ where: { id: poId }, select: { partnerId: true, status: true, confirmedAt: true } });
    await prisma.spBomPo.update({ where: { id: poId }, data: { partnerId: supplier?.id, status: 'issued', confirmedAt: null } });
    try {
      expect((await board())?.item.rows[1], '구매 확인 대기').toMatchObject({ kind: 'parts', state: 'purchase', purchase: { done: 0, total: 1 } });
      expect(await has('/api/admin/bom-pos?tab=purchase&origin=smt&pageSize=100', (row) => row.poId === j.bomPoId), '부품 탭의 구매 확인 대기').toBe(true);
      expect(await has('/api/admin/bom-pos?tab=reply&origin=smt&pageSize=100', (row) => row.poId === j.bomPoId), '협력사 확인 대기에는 없다').toBe(false);
      expect((await logi())?.rows.parts, '구매 확인 전은 발주 쪽 일').toBe('not_ordered');
      // 구매만 끝난 공급사 부품 — 선적 문서가 없어 부품 탭에는 없지만 여기에는 「진행 중」으로 선다.
      await prisma.spBomPo.update({ where: { id: poId }, data: { status: 'confirmed', confirmedAt: new Date() } });
      await logiIs('doing', { pcb: 'received', parts: 'purchased', stencil: 'not_ordered' }, '공급사에서 산 뒤');
      await consistent();
    } finally {
      await prisma.spBomPo.update({ where: { id: poId }, data: { partnerId: own?.partnerId, status: own?.status, confirmedAt: own?.confirmedAt } });
    }
    await shipBom(j);
    expect((await board())?.rows.parts, '오는 중').toBe('shipping');
    expect(await inPartsShipPending(), '부품 선적 내 차례').toBe(true);
    expect((await logi())?.rows.parts, '부품이 오는 중').toBe('in_transit');
    await consistent();
    // 마지막 단계까지 올렸는데 입고 확인이 남은 선적 — 부품 탭의 「내 차례」와 「전체」의 할 일에 함께 남는다.
    const shipmentId = BigInt(j.bomShipmentId ?? 0);
    const held = await prisma.spBomShipment.findUnique({ where: { id: shipmentId }, select: { status: true, mode: true } });
    await prisma.spBomShipment.update({ where: { id: shipmentId }, data: { status: held?.mode === 'domestic' ? 'delivered' : 'done' } });
    try {
      expect(await inPartsShipPending(), '입고 확인만 남은 것도 내 차례').toBe(true);
      await logiIs('todo', { pcb: 'received', parts: 'receive', stencil: 'not_ordered' }, '입고 확인만 남았다');
      await consistent();
    } finally {
      await prisma.spBomShipment.update({ where: { id: shipmentId }, data: { status: held?.status } });
    }
    await receiveBomShipment(j);
    expect(await inPartsShipPending(), '입고 뒤 내 차례').toBe(false);
  });

  step('B10 메탈마스크 — 발주 · 확인 · 선적마다 그 칸에 들고 나며, 입고로 자재가 모이면 「자재 검수」에 든다', async () => {
    await issueMaskPo(j);
    expect(await inMaskTodo('todo_po'), '발주 뒤 메탈마스크 발주 대기').toBe(false);
    await boardIs('doing', { pcb: 'received', parts: 'received', stencil: 'po_waiting' }, '메탈마스크까지 발주 — 협력사를 기다린다');
    await requestMaskReview(j);
    expect(await inMaskReviewPending(), '확인 승인 대기').toBe(true);
    await boardIs('todo', { pcb: 'received', parts: 'received', stencil: 'eq_approve' }, '메탈마스크 확인 요청');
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
    expect(await smtQueueBucket(j)).toBe('check');
    await boardIs('ordered', { pcb: 'received', parts: 'received', stencil: 'received' }, '모두 입고');
    await logiIs('arrived', { pcb: 'received', parts: 'received', stencil: 'received' }, '모두 입고');
    await openPoTab();
    expect(await stepStates(), '자재가 모이면 생산이 지금').toEqual({ order: 'done', po: 'done', receive: 'done', assembly: 'now', ship: 'todo' });
    expect((await admin.page.getByTestId('smt-po-count').innerText()).trim()).toBe('발주 3 / 3 · 입고 3 / 3');
    // 「모두 입고」는 발주한 것만 본다 — 사지 않은 부품은 여기서 미리 알린다(§23.6).
    expect((await admin.page.getByTestId('smt-po-missing').innerText()).trim()).toContain('발주하지 않은 부품 3종');
    expect(await admin.page.locator('[data-testid="smt-view-tabs"] [data-tab="po"]').getAttribute('data-count'), '할 일이 없으면 숫자도 없다').toBeNull();
    for (const kind of ['pcb', 'parts', 'stencil']) {
      expect(await poLine(kind).getByTestId('smt-po-line-state').innerText(), kind).toBe('입고 완료');
      expect(await poLine(kind).getByTestId('smt-po-line-received').innerText(), kind).toMatch(/^\d{2}-\d{2}$/);
      expect((await poLine(kind).getByTestId('smt-po-line-open').innerText()).trim(), kind).toBe('진행 건 열기');
    }
    expect(await admin.page.getByTestId('smt-po-line-receive').count(), '입고는 선적·입고 탭에서').toBe(0);
    // 「선적·입고」 탭 — 자재가 다 모였다고 알리고 「생산·납품」 탭으로 보낸다(§23).
    await openLogiTab();
    expect((await admin.page.getByTestId('smt-logi-count').innerText()).trim()).toBe('입고 3 / 3');
    for (const kind of ['pcb', 'parts', 'stencil']) {
      expect(await logiLine(kind).getByTestId('smt-logi-line-state').innerText(), kind).toBe('입고 완료');
      expect(await logiLine(kind).getByTestId('smt-logi-line-received').innerText(), kind).toMatch(/^\d{2}-\d{2}$/);
    }
    expect(await logiLine('pcb').getByTestId('smt-logi-line-carrier').innerText()).toContain(`CJ대한통운 SMT-PCB-${j.tag}`);
    await snap(admin.page, 'smt-logi-detail-arrived');
    await admin.page.getByTestId('smt-logi-production').click();
    await admin.page.getByTestId('smt-production').waitFor();
    expect([await activeView(), await activeMenu()]).toEqual(['production', 'smt-assembly']);
    // 작업지시서를 확인하기 전에는 검수를 마칠 수 없다(§23.6).
    expect((await admin.page.getByTestId('smt-production-next').innerText()).trim()).toBe('검수 완료');
    expect(await admin.page.getByTestId('smt-production-next').isDisabled()).toBe(true);
    expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: 'CHECK_INCOMPLETE' });
    expect(await admin.page.locator('[data-testid="smt-view-tabs"] [data-tab="production"]').getAttribute('data-count'), '지금 할 일').toBe('1');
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
    await boardIs('doing', { pcb: 'received', parts: 'received', stencil: 'received', smt: 'confirm_waiting' }, '조립 확인 요청');
    const mine = await api(j.C(), 'GET', `/api/smt/eqs?odId=${j.odId}`);
    const eq = (mine.json as { data: { eqs: { id: number; version: number }[] } }).data.eqs.find((entry) => entry.id === eqId);
    const answered = await api(j.C(), 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: eq?.version ?? 0, answers: ['네, 실크 기준으로 맞춰 주세요.'] });
    expect(answered.status, JSON.stringify(answered.json).slice(0, 300)).toBe(200);
    expect(await inEqAnswered(eqId), '회신 옴').toBe(true);
    await boardIs('todo', { pcb: 'received', parts: 'received', stencil: 'received', smt: 'confirm_answered' }, '고객 회신');
    // 상세의 「생산·납품」 탭 — 남은 확인 요청을 알리고, 누르면 「발주·EQ」 탭의 확인 요청 카드로 옮겨 가 회신을 읽는다(§23).
    await gotoApp(admin.page, `/admin/smt/quotes/${String(j.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/assembly')}&_t=${String(Date.now())}`);
    await admin.page.getByTestId('smt-production').waitFor();
    expect(await activeView(), '「생산·납품」에서 들어오면 그 탭').toBe('production');
    expect((await admin.page.getByTestId('smt-production-eq').innerText()).trim()).toContain('1건');
    await admin.page.getByTestId('smt-production-eq-open').click();
    await admin.page.getByTestId('smt-po-table').waitFor();
    expect(await activeView()).toBe('po');
    const request = admin.page.getByTestId(`smt-eq-${String(eqId)}`);
    await request.waitFor();
    expect(await request.getByTestId('smt-eq-answer').innerText()).toContain('네, 실크 기준으로 맞춰 주세요.');
    expect(await admin.page.getByTestId('smt-po-eqs').count(), 'PCB EQ · 메탈마스크 확인과 한 카드에 있다').toBe(1);
    // 열린 확인 요청이 있어도 자재 검수 칸에는 남는다 — 배지는 탭 숫자와 같아야 한다(§13.20).
    expect(await smtQueueBucket(j)).toBe('check');
    await consistent();
    const closed = await api(j.A(), 'POST', `/api/admin/smt/eqs/${String(eqId)}/close`, { note: '회신대로 진행' });
    expect(closed.status, JSON.stringify(closed.json).slice(0, 300)).toBe(200);
    expect(await inEqAnswered(eqId), '확인 뒤 회신 옴').toBe(false);
    expect((await board())?.rows, '확인을 마치면 조립 줄이 사라진다').toEqual({ pcb: 'received', parts: 'received', stencil: 'received' });
  });

  step('B12 생산 · 납품 — 생산 중에는 빠지고, 조립 검사를 마치면 「배송 준비」에 들고, 보내면 빠진다', async () => {
    await confirmSmtWorkOrder(j.A(), j.orderRowId);
    await consistent();
    for (const to of ['kitting', 'assembling', 'inspecting', 'done']) {
      const moved = await moveSmtAssembly(j, to);
      expect(moved.status, `${to}: ${JSON.stringify(moved.json).slice(0, 300)}`).toBe(200);
      if (to !== 'done') expect(await smtQueueBucket(j), to).toBe(to);
    }
    expect(await smtQueueBucket(j)).toBe('to_ship');
    await consistent();
    const shipped = await shipSmtOrder(j, `E2EBDG${RUN_TAG}`);
    expect(shipped.status, JSON.stringify(shipped.json).slice(0, 300)).toBe(200);
    expect(await smtQueueBucket(j)).toBe('shipping');
    expect((await board())?.bucket, '배송한 의뢰는 전체에만').toBe('closed');
    expect((await logi())?.bucket, '선적·입고도 같다').toBe('closed');
    await openPoTab();
    expect(await stepStates(), '배송 중').toEqual({ order: 'done', po: 'done', receive: 'done', assembly: 'done', ship: 'now' });
    const done = await completeSmtOrder(j);
    expect(done.status, JSON.stringify(done.json).slice(0, 300)).toBe(200);
    expect(await smtQueueBucket(j)).toBe('closed');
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
