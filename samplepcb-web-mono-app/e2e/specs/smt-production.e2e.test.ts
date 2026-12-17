// SMT 「생산·납품」 — 목록과 상세 탭, 한 주문에 의뢰가 둘일 때 (docs/SMARTSMT_INTEGRATION.md §23)
//
// 한 주문에 의뢰 둘을 담는다: A 는 조립만 시킨 의뢰(자재를 전부 고객이 보낸다), B 는 PCB 만 시키고 조립을 시키지 않은 의뢰.
//   ① 자재가 덜 들어온 의뢰는 탭에 없고 「전체」에만 흐리게 선다 — 누르면 「선적·입고」 탭이다. 찾으면 다른 칸에 있다고 알린다
//   ② A — 사유를 적고 먼저 시작하면 「생산 중」에 들고, 덜 들어온 자재를 함께 말한다
//   ③ A — 화면에서 SMT 작업 → 조립 검사 → 배송 준비로 올린다. 누른 사람 · 시각이 단계마다 적히고, 되돌리면 그 단계의 기록이 지워진다
//   ④ A 가 끝나도 B 가 남았으면 보낼 수 없다 — 단추가 없고 서버도 거절한다. 무엇을 기다리는지 알린다
//   ⑤ B — 조립을 시키지 않아 생산 단계가 없다. PCB 가 들어오면 둘 다 「배송 준비」가 된다
//   ⑥ 배송 처리 → 둘 다 「배송 중」, 목록에 송장이 서고 송장으로 찾는다 → 배송 완료면 「전체」에만 남는다
// 끝나면 만든 것을 지우고 잔재 0 을 확인한다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-production
// 사전: smt-lifecycle-combos 와 같다 + 웹(5173)
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  api,
  cleanupSmtJourney,
  closeBrowser,
  confirmSmtReview,
  disconnectPrisma,
  fulfillPcbPart,
  gotoApp,
  moveSmtAssembly,
  newSession,
  openSmtJourney,
  orderSmtByFixture,
  orderSmtInto,
  quotePcbPartByPartner,
  receiveSmtQuote,
  recordSmtSupplied,
  shipSmtOrder,
  smtAssembly,
  smtCustomerProgress,
  smtOdStatus,
  smtQueueBucket,
  smtResidueTotal,
  snap,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const BUYER = `E2E SMT PRD ${RUN_TAG}`;
const TITLE_A = `E2E-생산A-${RUN_TAG}`;
const TITLE_B = `E2E-생산B-${RUN_TAG}`;
const INVOICE = `E2EPRD${RUN_TAG}`;
const WHY = '부품 일부는 다음 주 입고 — TOP 면부터 작업';

describe.skipIf(!RUN)('SMT 「생산·납품」 — 목록 · 상세 탭 · 한 주문에 의뢰 둘', () => {
  let a: SmtJourney;
  let b: SmtJourney;
  let admin: E2eSession;

  let broken = false;
  const step = (name: string, run: () => Promise<void>, timeout = 180_000): void => {
    test(name, async (ctx) => {
      if (broken) return ctx.skip();
      try {
        await run();
      } catch (error) {
        broken = true;
        if (admin !== undefined) await snap(admin.page, 'smt-production-failed').catch(() => undefined);
        throw error;
      }
    }, timeout);
  };

  const rowOf = (j: SmtJourney) => admin.page.getByTestId(`smt-queue-${String(j.orderRowId)}`);
  const text = async (testId: string): Promise<string> => (await admin.page.getByTestId(testId).innerText()).trim().replace(/\s+/g, ' ');
  const openList = async (query: string): Promise<void> => {
    await gotoApp(admin.page, `/admin/smt/assembly?${query}&_t=${String(Date.now())}`);
    await admin.page.getByTestId('smt-queue-page').waitFor();
  };
  /** 상세를 「생산·납품」에서 들어온 주소로 연다 — 그 탭이 먼저 보인다. */
  const openTab = async (j: SmtJourney): Promise<void> => {
    await gotoApp(admin.page, `/admin/smt/quotes/${String(j.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/assembly?tab=kitting')}&_t=${String(Date.now())}`);
    await admin.page.getByTestId('smt-production').waitFor();
  };
  const activeView = (): Promise<string | null> => admin.page.locator('[data-testid="smt-view-tabs"] [role="tab"][data-state="active"]').getAttribute('data-tab');
  const stages = async (): Promise<Record<string, string | null>> => {
    const out: Record<string, string | null> = {};
    for (const row of await admin.page.locator('[data-testid^="smt-production-row-"]').all()) {
      out[((await row.getAttribute('data-testid')) ?? '').replace('smt-production-row-', '')] = await row.getAttribute('data-state-code');
    }
    return out;
  };
  const cells = async (key: string): Promise<string[]> =>
    (await admin.page.getByTestId(`smt-production-row-${key}`).locator('td').allInnerTexts()).map((cell) => cell.trim());
  const next = async (label: string, to: string): Promise<void> => {
    await expect.poll(() => text('smt-production-next'), { timeout: 15_000 }).toBe(label);
    await admin.page.getByTestId('smt-production-next').click();
    await expect.poll(async () => (await smtAssembly(a)).stage, { timeout: 30_000 }).toBe(to);
  };

  beforeAll(async () => {
    a = await openSmtJourney({ tag: RUN_TAG, key: 'PRDA', title: TITLE_A, processes: ['smt'] });
    b = await openSmtJourney({ tag: RUN_TAG, key: 'PRDB', title: TITLE_B, processes: ['pcb'] });
    admin = await newSession({ mbId: 'e2e-admin', isAdmin: true });
    await receiveSmtQuote(a);
    await confirmSmtReview(a);
    await receiveSmtQuote(b);
    await quotePcbPartByPartner(b, { finalPrice: 95_700 });
    await confirmSmtReview(b);
    await orderSmtByFixture(a, BUYER);
    await orderSmtInto(b, a);
  }, 180_000);

  afterAll(async () => {
    try {
      // B 부터 — 주문은 A 가 지운다.
      for (const j of [b, a]) {
        if (j === undefined) continue;
        const left = await cleanupSmtJourney(j);
        expect(smtResidueTotal(left), `정리 뒤 잔재(${j.orderId}): ${JSON.stringify(left)}`).toBe(0);
      }
    } finally {
      await admin?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  });

  step('① 자재가 덜 들어온 의뢰 — 탭에 없고 「전체」에만 흐리게 선다. 누르면 「선적·입고」 탭이다', async () => {
    const { page } = admin;
    for (const j of [a, b]) expect(await smtQueueBucket(j)).toBe('materials');
    await openList(`tab=check&q=${encodeURIComponent(TITLE_A)}`);
    expect(await page.locator('h1').first().innerText()).toBe('생산·납품');
    expect(await page.locator('[role="tab"]').evaluateAll((tabs: Element[]) => tabs.map((tab) => tab.getAttribute('data-tab')))).toEqual(['check', 'kitting', 'assembling', 'inspecting', 'delivery', 'all']);
    // 찾는 의뢰가 다른 칸에 있으면 그렇다고 알린다.
    await page.getByText('이 칸에는 없습니다 — 「전체」에서 1건을 찾았습니다.').waitFor();
    await page.locator('[role="tab"][data-tab="all"]').click();
    await rowOf(a).waitFor();
    expect(await rowOf(a).getAttribute('data-dimmed')).toBe('');
    expect((await rowOf(a).getByTestId('smt-queue-stage').innerText()).trim()).toBe('자재 대기');
    expect((await rowOf(a).getByTestId('smt-queue-materials').innerText()).trim()).toBe('0 / 3');
    expect((await rowOf(a).getByTestId('smt-queue-note').innerText()).trim()).toBe('입고 대기: PCB(사급) · 메탈마스크(사급) · 부품(사급)');
    await rowOf(a).getByTestId('smt-queue-action').click();
    await page.getByTestId('smt-logi-table').waitFor();
    expect(await activeView()).toBe('logistics');
    // 돌아가면 떠난 자리다.
    await page.getByRole('link', { name: '생산·납품으로' }).click();
    await rowOf(a).waitFor();
    expect(new URL(page.url()).searchParams.get('q')).toBe(TITLE_A);
  });

  step('② A — 사유를 적고 먼저 시작하면 「키팅」에 들고(작업지시서를 묻지 않는다), 덜 들어온 자재를 함께 말한다', async () => {
    const { page } = admin;
    expect((await recordSmtSupplied(a, 'pcb', 'received', '보드 22장')).status).toBe(200);
    expect((await recordSmtSupplied(a, 'stencil', 'waived', '보유 메탈마스크 재사용')).status).toBe(200);
    await openTab(a);
    expect(await activeView()).toBe('production');
    expect(await text('smt-production-stage')).toBe('자재 대기');
    expect(await text('smt-production-lacking')).toContain('입고 2 / 3');
    expect(await stages()).toEqual({ check: 'todo', kitting: 'todo', assembling: 'todo', inspecting: 'todo', ship: 'todo' });
    expect(await page.getByTestId('smt-po-step-assembly').innerText()).toContain('생산');
    expect(await text('smt-production-next')).toBe('자재 입고 전 시작…');
    await page.getByTestId('smt-production-next').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('textarea').fill(WHY);
    await dialog.getByRole('button', { name: '먼저 시작', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });
    expect(await smtAssembly(a)).toMatchObject({ stage: 'kitting', materialsReady: false, arrived: 2, materialTotal: 3 });
    await expect.poll(() => text('smt-production-stage'), { timeout: 15_000 }).toBe('키팅 중');
    expect(await stages()).toEqual({ check: 'done', kitting: 'now', assembling: 'todo', inspecting: 'todo', ship: 'todo' });
    // 확인하지 않은 채 넘어왔다는 것이 자재 검수 줄에 남는다.
    expect((await cells('check'))[4]).toMatch(/^작업지시서 확인 0 \/ \d+$/);
    const kitting = await cells('kitting');
    expect(kitting[2]).toMatch(/^\d{2}-\d{2} \d{2}:\d{2} · e2e-admin$/);
    expect(kitting[3]).toBe('—');
    expect(kitting[4]).toBe(`먼저 진행 — ${WHY}`);
    // 고객에게는 아직 자재가 말한다.
    expect((await smtCustomerProgress(a)).find((row) => row.projectName === TITLE_A)).toMatchObject({ stage: 'smt_materials', shortLabel: '자재 준비' });
    await snap(page, 'smt-production-forced');

    await openList(`tab=kitting&q=${encodeURIComponent(TITLE_A)}`);
    await rowOf(a).waitFor();
    expect((await rowOf(a).getByTestId('smt-queue-action').innerText()).trim()).toBe('SMT 작업 시작');
    expect((await rowOf(a).getByTestId('smt-queue-stage').innerText()).trim()).toBe('키팅 중');
    expect((await rowOf(a).getByTestId('smt-queue-materials').innerText()).trim()).toBe('2 / 3');
    expect((await rowOf(a).getByTestId('smt-queue-note').innerText()).trim()).toBe('덜 들어온 자재: 부품(사급)');
    expect((await rowOf(a).getByTestId('smt-queue-stage-at').innerText()).replace(/\s+/g, ' ')).toMatch(/\d{2}-\d{2} \d{2}:\d{2} e2e-admin/);
    await snap(page, 'smt-production-list-kitting');
    expect((await recordSmtSupplied(a, 'parts', 'received')).status).toBe(200);
  });

  step('③ A — 화면에서 SMT 작업 → 조립 검사로 올리고 되돌린다. 단계마다 시각 · 사람이 남는다', async () => {
    const { page } = admin;
    await openTab(a);
    expect(await page.getByTestId('smt-production-lacking').count()).toBe(0);
    await next('SMT 작업 시작', 'assembling');
    await next('조립 검사 시작', 'inspecting');
    await expect.poll(stages, { timeout: 15_000 }).toEqual({ check: 'done', kitting: 'done', assembling: 'done', inspecting: 'now', ship: 'todo' });
    expect((await cells('assembling'))[3], '끝난 시각').toMatch(/^\d{2}-\d{2} \d{2}:\d{2} · e2e-admin$/);

    // 되돌리면 그 단계의 기록이 사라진다 — 되돌린 일은 이력에 있다.
    await page.getByTestId('smt-production-revert').click();
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    expect(await confirm.innerText()).toContain('「SMT 작업 중」');
    await confirm.getByRole('button', { name: '확인', exact: true }).click();
    await expect.poll(async () => (await smtAssembly(a)).stage, { timeout: 30_000 }).toBe('assembling');
    await expect.poll(stages, { timeout: 15_000 }).toEqual({ check: 'done', kitting: 'done', assembling: 'now', inspecting: 'todo', ship: 'todo' });
    expect((await cells('assembling'))[3]).toBe('—');
    expect((await cells('inspecting'))[2]).toBe('—');
    await page.getByTestId('smt-production-history-toggle').click();
    expect(await page.getByTestId('smt-production-history').locator('> li').count()).toBe(4);

    // 작업 내용 — 견적서의 값.
    expect(await text('smt-production-work-quantities')).toContain('조립 수량');
    expect(await text('smt-production-work-assembly')).toContain('양면');
    expect(await text('smt-production-work-addons')).toContain('추가 작업 · 검사');
    await next('조립 검사 시작', 'inspecting');
  });

  step('④ A 가 끝나도 B 가 남았으면 보낼 수 없다 — 무엇을 기다리는지 알린다', async () => {
    const { page } = admin;
    await next('조립 검사 완료', 'done');
    await page.getByTestId('smt-production-mates').waitFor({ timeout: 15_000 });
    expect(await text('smt-production-mates')).toContain(TITLE_B);
    expect(await page.getByTestId('smt-production-ship').count(), '보낼 수 없으면 단추가 없다').toBe(0);
    expect(await smtAssembly(a)).toMatchObject({ stage: 'done', canShip: false, waitingMates: [{ title: TITLE_B }] });
    const refused = await shipSmtOrder(a, INVOICE);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'SMT_ASSEMBLY_INCOMPLETE' });
    expect(await smtOdStatus(a)).toBe('입금');
    await snap(page, 'smt-production-waits-mate');

    // 「배송」 탭에서 기다린다 — 노란 수(지금 할 일)에는 들지 않는다.
    expect(await smtQueueBucket(a)).toBe('mates');
    await openList(`tab=delivery&q=${encodeURIComponent(TITLE_A)}`);
    await rowOf(a).waitFor();
    const tab = page.locator('[role="tab"][data-tab="delivery"]');
    await expect.poll(async () => [await tab.getAttribute('data-count'), await tab.getAttribute('data-todo')]).toEqual(['1', '0']);
    expect((await rowOf(a).getByTestId('smt-queue-action').innerText()).trim()).toBe('보기');
    expect((await rowOf(a).getByTestId('smt-queue-stage').innerText()).trim()).toBe('배송 준비');
    expect((await rowOf(a).getByTestId('smt-queue-note').innerText()).trim()).toBe(`같은 주문의 「${TITLE_B}」를 기다림`);
  });

  step('⑤ B — 조립을 시키지 않아 생산 단계가 없다. PCB 가 들어오면 둘 다 「배송 준비」다', async () => {
    const { page } = admin;
    expect(await smtAssembly(b)).toMatchObject({ assembled: false, next: null, canShip: false, arrived: 0, materialTotal: 1 });
    expect((await moveSmtAssembly(b, 'kitting', { force: true, note: '조립 없음' })).json).toMatchObject({ error: 'NOT_ASSEMBLED' });
    await fulfillPcbPart(b);
    expect(await smtAssembly(b)).toMatchObject({ assembled: false, stage: 'none', materialsReady: true, canShip: true, waitingMates: [] });
    expect((await smtCustomerProgress(a)).find((row) => row.projectName === TITLE_B)).toMatchObject({ label: '입고 완료 — 배송 준비 중', shortLabel: '배송 준비' });
    for (const j of [a, b]) expect(await smtQueueBucket(j)).toBe('to_ship');

    await openTab(b);
    expect(await text('smt-production-stage')).toBe('배송 준비');
    expect(await text('smt-production-note')).toContain('조립을 시키지 않은 의뢰입니다');
    expect(await stages()).toEqual({ ship: 'now' });
    expect(await page.getByTestId('smt-production-next').count()).toBe(0);
    expect(await page.getByTestId('smt-production-work').count(), '작업 내용도 없다').toBe(0);
    expect(await page.getByTestId('smt-work-order').count(), '작업지시서도 없다').toBe(0);
    expect((await api(b.A(), 'GET', `/api/admin/smt/orders/${String(b.orderRowId)}/work-order`)).status).toBe(404);
    expect(await page.getByTestId('smt-po-step-assembly').innerText()).toContain('조립 없음');
    expect(await page.getByTestId('smt-po-step-assembly').getAttribute('data-state')).toBe('done');
    await snap(page, 'smt-production-no-assembly');

    await openList(`tab=delivery&q=${encodeURIComponent(RUN_TAG)}`);
    for (const j of [a, b]) {
      await rowOf(j).waitFor();
      expect((await rowOf(j).getByTestId('smt-queue-action').innerText()).trim()).toBe('배송 처리');
    }
    await snap(page, 'smt-production-list-to-ship');
  });

  step('⑥ 배송 처리 → 둘 다 「배송 중」, 송장으로 찾는다 → 배송 완료면 「전체」에만 남는다', async () => {
    const { page } = admin;
    await rowOf(a).getByTestId('smt-queue-action').click();
    await page.getByTestId('smt-production-ship').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#pcb-ship-company').fill('CJ대한통운');
    await dialog.locator('#pcb-ship-invoice').fill(INVOICE);
    await dialog.getByRole('button', { name: '배송 처리', exact: true }).click();
    await page.getByTestId('smt-production-complete').waitFor({ timeout: 30_000 });
    expect(await smtOdStatus(a)).toBe('배송');
    await expect.poll(() => text('smt-production-stage')).toBe('배송 중');
    const ship = await cells('ship');
    expect(ship[2]).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(ship[4]).toBe(`CJ대한통운 ${INVOICE}`);
    expect(await text('smt-production-delivery-invoice')).toContain(`CJ대한통운 ${INVOICE}`);
    expect(await page.getByTestId('smt-production-revert').count(), '보낸 뒤에는 되돌리지 않는다').toBe(0);
    await snap(page, 'smt-production-shipped');

    // 송장 하나로 나간 두 의뢰가 함께 나온다.
    await openList(`tab=delivery&q=${encodeURIComponent(INVOICE)}`);
    for (const j of [a, b]) {
      await rowOf(j).waitFor();
      expect((await rowOf(j).getByTestId('smt-queue-invoice').innerText()).trim()).toBe(`CJ대한통운 ${INVOICE}`);
    }
    await rowOf(b).getByTestId('smt-queue-action').click();
    await page.getByTestId('smt-production-complete').click();
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    await confirm.getByRole('button', { name: '확인', exact: true }).click();
    await page.getByTestId('smt-production-complete').waitFor({ state: 'detached', timeout: 30_000 });
    expect(await smtOdStatus(a)).toBe('완료');
    for (const j of [a, b]) expect(await smtQueueBucket(j)).toBe('closed');
    const counts = (await api(a.A(), 'GET', `/api/admin/smt/assembly-queue?tab=all&q=${encodeURIComponent(RUN_TAG)}`)).json as { data: { counts: unknown } };
    expect(counts.data.counts).toEqual({ check: 0, kitting: 0, assembling: 0, inspecting: 0, delivery: 0, toShip: 0, all: 2 });
    expect(admin.pageErrors).toEqual([]);
  });
});
