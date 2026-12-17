// SMT 고객 확인 요청 · 생산 게이트 · 「생산·납품」 목록 · 출처 단추 (docs/SMARTSMT_INTEGRATION.md §13.9 · §23)
//
// 무엇을 지키는가:
//   ① 주문 전에는 확인 요청을 보낼 수 없다(NOT_ORDERED)
//   ② PCB 제조 확인 — SMT 의뢰의 PCB 파트는 고객이 없는 스펙이다. PCB 트랙의 제조 확인이 의뢰의 주인에게 가고
//      SMT 주문의 주문내역에 붙는다. 남은 답할 수 없다
//   ③ 담당자가 SMT 상세에서 적어 보낸다 — 한 줄이 한 항목. 고객 알림이 발송 원장에 남는다
//   ④ 조립 게이트 — 끝나지 않은 확인 요청이 있으면 생산을 올릴 수 없다(EQ_OPEN). 「생산·납품」 목록이 그 건을 보인다
//   ⑤ 고객 — 주문내역 상세에서 항목마다 회신한다. 사이드바 건수 · /shop/eq 목록이 함께 움직인다. 남의 것 · 빈 회신 · 두 번 회신은 거절
//   ⑥ 담당자 — SMT 「발주·EQ」의 「SMT 확인 요청」 탭에 회신이 뜨고, SMT 상세에서 확인을 마치면 조립이 열린다
//   ⑦ 취소 · 회신 없이 마치기(메모 필수) · 부품 주제 · 사유를 적고 먼저 진행(강제 기록)
//   ⑧ PCB 진행현황의 출처 단추 — 전체 / 일반 / SMT
//
// 준비: smt-assembly 와 같다 — PCB + SMT 만 시킨 견적서 1건을 보내고 확정 · 카트에 담은 뒤, 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮긴다.
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-eq
// 사전: API(3333) · 웹(5173) · nginx · PHP · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품(smartsmt:seed-anchor) · 협력1 조직 · e2e 고객 계정
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  BASE_URL,
  RUN,
  api,
  apiDir,
  cleanupPcbPos,
  cleanupSmtPartCases,
  confirmSmtWorkOrder,
  closeBrowser,
  createG5OrderFixture,
  createPcbPo,
  deleteOrderHard,
  disconnectPrisma,
  getPartner,
  getPrisma,
  gotoApp,
  isInView,
  newPhpSession,
  newSession,
  priceSmtPcbPart,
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
const ORDER = `${PREFIX}EQ`;
const QUOTE = `Q-E2E-${RUN_TAG}-EQ`;
const TITLE = `E2E-확인요청-${RUN_TAG}`;
const BUYER = `E2E SMT EQ ${RUN_TAG}`;
const CART_ID = `7${String(Date.now())}`; // 시험용 장바구니 번호(이 실행만 쓴다)
const ANCHOR = 'sp-smt-assy';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
const STRANGER = 'e2e-mdsub1'; // 남 — 이 의뢰의 주인이 아니다
const CONFIRM = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '', confirm: true };
const Q1 = `U3 실장 방향이 실크와 다릅니다 — 거버 기준으로 실장해도 될까요? (${RUN_TAG})`;
const Q2 = 'C12 는 동급 대체품으로 실장해도 될까요?';
const A1 = `거버 기준으로 실장해 주세요. (${RUN_TAG})`;
const A2 = '네, 대체품으로 진행해 주세요.';

interface Eq {
  id: number;
  topic: string;
  status: string;
  message: string | null;
  items: { question: string; answer: string | null }[];
  version: number;
  closeNote?: string | null;
  requestedBy?: string;
}
interface Assembly {
  stage: string;
  materialsReady: boolean;
  openEqs: number;
  history: { from: string; to: string; note: string | null; forced: boolean }[];
}

let secret = '';
const admin = (): string => signJwt(ADMIN);
const peerToken = (): string => signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!RUN)('SMT 고객 확인 요청 — 회신 · 생산 게이트 · 「생산·납품」 목록', () => {
  let session: E2eSession;
  let owner = '';
  let partnerId = 0n;
  let orderRowId = 0n;
  let quoteRowId = 0n;
  let smtCtId = 0;
  let odId = '';
  let specId = 0n;
  let poId = 0n;
  let eqId = 0;

  const customer = (): string => signJwt({ mbId: owner });
  const eqsOf = async (topic?: string): Promise<{ eqs: Eq[]; blockReason: string | null; odId: string | null }> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/orders/${String(orderRowId)}/eqs${topic === undefined ? '' : `?topic=${topic}`}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { eqs: Eq[]; blockReason: string | null; odId: string | null } }).data;
  };
  const createEq = (body: Record<string, unknown>) => api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/eqs`, body);
  const assemblyOf = async (): Promise<Assembly> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/quotes/${String(quoteRowId)}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    const found = (res.json as { data: { assembly: Assembly | null } }).data.assembly;
    if (found === null) throw new Error('조립 카드가 없습니다');
    return found;
  };
  const move = (body: Record<string, unknown>) => api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/assembly`, body);
  /** 발송 원장 — 발송은 응답을 기다리게 하지 않으므로 잠깐 기다려 본다. */
  const mailKinds = async (kind: string): Promise<number> => {
    const prisma = getPrisma();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const count = (await prisma.spMailLog.count({ where: { refType: 'smt_order', refId: String(orderRowId), kind } })) as number;
      if (count > 0) return count;
      await sleep(500);
    }
    return 0;
  };

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    owner = requireCustomerCreds().id;
    partnerId = (await getPartner('협력1')).id;
    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    const prisma = getPrisma();

    // SmartSMT 처럼 보낸다 — PCB 와 SMT 만 시킨 의뢰.
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({ review: true, orderId: ORDER, quoteId: QUOTE, ownerMbId: owner, ownerName: 'E2E 고객', files }) as {
      header: Record<string, unknown>;
    };
    envelope.header.title = TITLE;
    envelope.header.processes = ['pcb', 'smt'];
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

    specId = (await priceSmtPcbPart(admin(), ORDER)) ?? 0n;
    expect(specId).not.toBe(0n);
    expect((await api(admin(), 'PUT', `/api/admin/smt/quotes/${String(quoteRowId)}/review`, CONFIRM)).status).toBe(200);
    const placed = await api(signJwt({ mbId: owner, cartId: CART_ID }), 'POST', '/api/smt/orders/order', { orderIds: [ORDER] });
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);
    smtCtId = (placed.json as { data: { orderedCtIds: number[] } }).data.orderedCtIds[0] ?? 0;
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      if (orderRowId !== 0n) await prisma.spMailLog.deleteMany({ where: { refType: 'smt_order', refId: String(orderRowId) } });
      if (poId !== 0n) {
        await prisma.spPcbEqReview.deleteMany({ where: { poId } });
        await cleanupPcbPos([poId]);
      }
      if (specId !== 0n) await prisma.spMailLog.deleteMany({ where: { refType: 'pcb_spec', refId: String(specId) } });
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      if (odId !== '') await deleteOrderHard(odId);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      // SMT 의뢰 — 동봉 파일 · 의뢰(견적 · 확정 · 파트 · 확인 요청은 cascade) · 수신 기록.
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

  test('① 주문 전에는 확인 요청을 보낼 수 없다', async () => {
    const prisma = getPrisma();
    expect(await eqsOf()).toMatchObject({ eqs: [], blockReason: 'NOT_ORDERED', odId: null });
    const refused = await createEq({ topic: 'assembly', questions: [Q1] });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'NOT_ORDERED' });

    // 결제를 만든다 — 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮긴다.
    const fixture = await createG5OrderFixture(owner, BUYER);
    odId = fixture.odId;
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE ct_id = ?`, fixture.ctId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = '입금' WHERE ct_id = ?`, odId, smtCtId);
    expect(await eqsOf()).toMatchObject({ eqs: [], blockReason: null, odId });
  });

  test('② PCB 제조 확인 — SMT 의뢰의 PCB 파트는 의뢰의 주인에게 묻고, SMT 주문의 주문내역에 붙는다', async () => {
    // 협력 발주(승인 요청 칸) — PCB 트랙의 실 관리자 경로로 확인 요청을 만든다.
    const po = (await createPcbPo({ specId, partnerId, status: 'eq_requested' })) as { id: bigint };
    poId = po.id;
    const created = await api(admin(), 'POST', `/api/admin/pcb-eq-reviews/${String(poId)}`, { message: `[E2E] SMT 파트 제조 확인 ${RUN_TAG}`, sharedFileIds: [] });
    expect(created.status, JSON.stringify(created.json)).toBe(200);
    const reviewId = Number((created.json as { data: { reviews: { id: number }[] } }).data.reviews[0]?.id ?? 0);
    expect(reviewId).toBeGreaterThan(0);

    // 고객 — SMT 주문의 주문내역(odId)에 붙고, 카트 줄은 상위 SMT 주문의 것이다.
    const listed = await api(customer(), 'GET', `/api/pcb-eq-reviews?odId=${odId}`);
    expect(listed.status, JSON.stringify(listed.json).slice(0, 300)).toBe(200);
    expect((listed.json as { data: { reviews: { id: number; ctId: number | null }[] } }).data.reviews).toEqual([
      expect.objectContaining({ id: reviewId, ctId: smtCtId }),
    ]);
    const mine = await api(customer(), 'GET', '/api/pcb-eq-reviews/mine');
    const mineRow = (mine.json as { data: { reviews: { id: number; odId: string | null }[] } }).data.reviews.find((row) => row.id === reviewId);
    expect(mineRow).toMatchObject({ odId });

    // 남은 볼 수도 답할 수도 없다.
    const others = await api(signJwt({ mbId: STRANGER }), 'GET', '/api/pcb-eq-reviews/mine?scope=all');
    expect((others.json as { data: { reviews: { id: number }[] } }).data.reviews.some((row) => row.id === reviewId)).toBe(false);
    expect((await api(signJwt({ mbId: STRANGER }), 'POST', `/api/pcb-eq-reviews/${String(reviewId)}/decide`, { decision: 'approve' })).status).toBe(404);
    // 의뢰의 주인이 승인한다.
    const decided = await api(customer(), 'POST', `/api/pcb-eq-reviews/${String(reviewId)}/decide`, { decision: 'approve' });
    expect(decided.status, JSON.stringify(decided.json)).toBe(200);
  });

  test('③ 담당자가 SMT 상세에서 적어 보낸다 — 한 줄이 한 항목, 고객 알림이 원장에 남는다', async () => {
    const page = session.page;
    await gotoApp(page, `/admin/smt/quotes/${String(quoteRowId)}`);
    const card = page.getByTestId('smt-eq-card');
    await card.waitFor();
    expect(await card.getByTestId('smt-eq-empty').count()).toBe(1);
    // 보낸 요청이 없으면 한 줄과 단추만이고, 「주요 내용」 아래에 있다(§17). 머리의 배지는 할 일이 있을 때만.
    expect((await card.boundingBox())?.height ?? 999).toBeLessThan(70);
    expect((await card.boundingBox())?.y ?? 0).toBeGreaterThan((await page.getByTestId('smt-order-items').boundingBox())?.y ?? 0);
    expect(await page.getByTestId('smt-head-eq').count()).toBe(0);

    await card.getByTestId('smt-eq-create').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#next-prompt-questions').fill(`${Q1}\n\n${Q2}\n`);
    await dialog.locator('#next-prompt-message').fill('조립 전에 확인이 필요한 사항입니다.');
    await snap(page, 'smt-eq-admin-create-dialog');
    await dialog.getByRole('button', { name: '고객에게 보내기', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });

    const { eqs } = await eqsOf();
    expect(eqs).toEqual([
      expect.objectContaining({
        topic: 'assembly', status: 'requested', message: '조립 전에 확인이 필요한 사항입니다.', requestedBy: 'e2e-admin',
        items: [{ question: Q1, answer: null }, { question: Q2, answer: null }],
      }),
    ]);
    eqId = eqs[0]?.id ?? 0;
    const row = page.getByTestId(`smt-eq-${String(eqId)}`);
    await row.waitFor();
    expect((await row.getByTestId('smt-eq-status').innerText()).trim()).toBe('회신 대기');
    expect(await row.getByTestId('smt-eq-item').count()).toBe(2);
    // 「주요 내용」의 PCBA 진행 줄이 진행 중인 요청을 알린다.
    await page.getByTestId('smt-assembly-eq').waitFor();
    expect((await page.getByTestId('smt-assembly-eq').innerText()).trim()).toBe('확인 요청 1건 진행 중');
    // 머리의 배지(§17) — 누르면 아래쪽 카드로 내려간다.
    expect((await page.getByTestId('smt-head-eq').innerText()).trim()).toBe('확인 요청 1건');
    await page.evaluate(() => { window.scrollTo(0, 0); });
    await page.getByTestId('smt-head-eq').click();
    await expect.poll(() => isInView(page, 'smt-eq-card')).toBe(true);
    await snap(page, 'smt-eq-admin-requested');

    expect(await mailKinds('smt_eq_customer_request')).toBe(1);
  });

  test('④ 조립 게이트 — 끝나지 않은 확인 요청이 있으면 생산을 올릴 수 없다 · 「생산·납품」 목록', async () => {
    const prisma = getPrisma();
    // 자재를 입고시킨다(PCB 생산 완료 → 선적 입고 확인) — 남는 게이트는 확인 요청뿐이다.
    await prisma.spPcbPo.update({ where: { id: poId }, data: { status: 'produced' } });
    await prisma.spPcbShipment.create({
      data: { poId, specId, mode: 'domestic', status: 'delivered', receiverKind: 'admin', shippedAt: new Date(), receivedAt: new Date(), pos: { create: { poId } } },
    });
    // 시키지 않은 메탈마스크 · 부품은 고객이 보낸다(사급, docs §13.13) — 들어온 것으로 적는다.
    for (const body of [{ kind: 'stencil', action: 'waived', note: '보유 메탈마스크 재사용' }, { kind: 'parts', action: 'received' }]) {
      const recorded = await api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/supplied`, body);
      expect(recorded.status, JSON.stringify(recorded.json)).toBe(200);
    }
    expect(await assemblyOf()).toMatchObject({ stage: 'none', materialsReady: true, openEqs: 1 });
    // 작업지시서도 확인해 둔다(§23.6) — 남는 게이트는 확인 요청이다.
    expect((await move({ to: 'kitting' })).json).toMatchObject({ error: 'CHECK_INCOMPLETE' });
    await confirmSmtWorkOrder(admin(), orderRowId);

    const refused = await move({ to: 'kitting' });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'EQ_OPEN' });
    expect((await move({ to: 'kitting', force: true })).json).toMatchObject({ error: 'NOTE_REQUIRED' });
    expect((await assemblyOf()).stage).toBe('none');

    // 「생산·납품」 — 자재는 들어왔으니 「자재 검수」 칸, 확인 요청이 걸려 있다.
    const queue = await api(admin(), 'GET', '/api/admin/smt/assembly-queue?tab=check');
    expect(queue.status, JSON.stringify(queue.json).slice(0, 300)).toBe(200);
    const queued = (queue.json as { data: { items: { orderRowId: number }[] } }).data.items.find((item) => item.orderRowId === Number(orderRowId));
    expect(queued).toMatchObject({ odId, bucket: 'check', stage: 'none', materialsReady: true, openEqs: 1, quoteRowId: Number(quoteRowId) });

    const page = session.page;
    await gotoApp(page, '/admin/smt/assembly?tab=check');
    const row = page.getByTestId(`smt-queue-${String(orderRowId)}`);
    await row.waitFor();
    expect((await row.getByTestId('smt-queue-eq').innerText()).trim()).toBe('확인 요청 1');
    await snap(page, 'smt-eq-admin-queue');
    // 줄을 열면 「생산·납품」 탭이다 — 확인 요청이 남았다고 알리고, 누르면 「발주·EQ」 탭의 그 카드로 간다(§23).
    await row.getByTestId('smt-queue-action').click();
    await page.getByTestId('smt-production').waitFor();
    expect((await page.getByTestId('smt-production-next').innerText()).trim()).toBe('검수 완료…');
    expect((await page.getByTestId('smt-production-eq').innerText()).trim()).toContain('1건');
    await page.getByTestId('smt-production-eq-open').click();
    await page.getByTestId('smt-po-table').waitFor();
    await page.getByTestId('smt-eq-card').waitFor();
  });

  test('⑤ 고객 — 주문내역 상세에서 항목마다 회신한다', async () => {
    // API — 내 주문의 요청만, 내부 값(보낸 사람 · 확인 메모)은 없다.
    const listed = await api(customer(), 'GET', `/api/smt/eqs?odId=${odId}`);
    expect(listed.status, JSON.stringify(listed.json).slice(0, 300)).toBe(200);
    const mineEqs = (listed.json as { data: { eqs: Eq[] } }).data.eqs;
    expect(mineEqs).toEqual([expect.objectContaining({ id: eqId, status: 'requested', topic: 'assembly' })]);
    expect(mineEqs[0]).not.toHaveProperty('requestedBy');
    expect(mineEqs[0]).not.toHaveProperty('closeNote');
    const version = mineEqs[0]?.version ?? 0;

    // 남의 것 · 항목 수가 어긋난 회신 · 빈 회신은 거절한다.
    const stranger = signJwt({ mbId: STRANGER });
    expect(((await api(stranger, 'GET', `/api/smt/eqs?odId=${odId}`)).json as { data: { eqs: Eq[] } }).data.eqs).toEqual([]);
    expect((await api(stranger, 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: version, answers: [A1, A2] })).status).toBe(404);
    expect((await api(customer(), 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: version, answers: [A1] })).status).toBe(400);
    expect((await api(customer(), 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: version + 5, answers: [A1, A2] })).status).toBe(409);

    const php = await newPhpSession(requireCustomerCreds());
    try {
      const page = php.page;
      const badgeOf = async (): Promise<number> =>
        page.evaluate(() => {
          const link = [...document.querySelectorAll('a')].find((a) => (a.querySelector('.lbl')?.textContent ?? '').trim() === '제조 확인');
          return Number((link?.querySelector('.nav_badge')?.textContent ?? '0').replace(/[^0-9]/g, '')) || 0;
        });
      // /shop/eq — 확인 대기 목록에 SMT 요청이 있고, 행은 주문 상세의 그 자리로 보낸다.
      await page.goto(`${BASE_URL}/shop/eq`, { waitUntil: 'domcontentloaded' });
      const before = await badgeOf();
      expect(before).toBeGreaterThanOrEqual(1);
      const href = await page.evaluate((anchor: string) => [...document.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '').find((value) => value.endsWith(anchor)) ?? '', `#smt-eq-${String(eqId)}`);
      expect(href).toContain(`od_id=${odId}`);
      await snap(page, 'smt-eq-customer-list');

      await page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${odId}#smt-eq-${String(eqId)}`, { waitUntil: 'domcontentloaded' });
      const item = page.locator(`#smt-eq-${String(eqId)}`);
      await item.waitFor();
      expect((await item.locator('.sp_eq_badge').first().innerText()).trim()).toBe('확인 대기');
      expect(await item.locator('.sp_smt_eq_qt').allInnerTexts()).toEqual([Q1, Q2]);
      await item.locator('textarea[name="answer[0]"]').fill(A1);
      await item.locator('textarea[name="answer[1]"]').fill(A2);
      await snap(page, 'smt-eq-customer-form');
      await item.locator('button.sp_eq_approve').click();
      await page.locator('.sp-dlg-ok').waitFor();
      await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.locator('.sp-dlg-ok').click()]);
      await page.waitForURL(/orderinquiryview\.php/);
      // 결과 문구가 뜨고, 그 요청은 회신 완료로 바뀐다(폼은 사라진다).
      await page.locator('.sp-dlg-msg').waitFor();
      expect(await page.locator('.sp-dlg-msg').innerText()).toContain('회신을 보냈습니다');
      await page.locator('.sp-dlg-ok').click();
      const done = page.locator(`#smt-eq-${String(eqId)}`);
      expect((await done.locator('.sp_eq_badge').first().innerText()).trim()).toBe('회신 완료');
      expect(await done.locator('form').count()).toBe(0);
      expect(await done.locator('.sp_smt_eq_a').allInnerTexts()).toEqual([`회신 ${A1}`, `회신 ${A2}`]);
      await snap(page, 'smt-eq-customer-answered');
      // 사이드바 건수가 하나 줄었다.
      expect(await badgeOf()).toBe(before - 1);
    } finally {
      await php.close();
    }

    const { eqs } = await eqsOf();
    expect(eqs[0]).toMatchObject({ status: 'answered', items: [{ question: Q1, answer: A1 }, { question: Q2, answer: A2 }] });
    // 두 번 회신할 수 없다.
    const again = await api(customer(), 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: eqs[0]?.version ?? 0, answers: [A1, A2] });
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ error: 'NOT_REQUESTED' });
    expect(await mailKinds('smt_eq_customer_answer')).toBe(1);
  });

  test('⑥ 담당자 — 「SMT 확인 요청」 탭에 회신이 뜨고, 확인을 마치면 조립이 열린다', async () => {
    // 회신이 와도 확인을 마치기 전에는 조립을 올리지 않는다.
    expect((await move({ to: 'kitting' })).json).toMatchObject({ error: 'EQ_OPEN' });

    const page = session.page;
    await gotoApp(page, '/admin/smt/pos?track=smt');
    await page.getByTestId('smt-eqs-page').waitFor();
    const listRow = page.getByTestId(`smt-eq-row-${String(eqId)}`);
    await listRow.waitFor();
    expect(await listRow.innerText()).toContain(TITLE);
    await snap(page, 'smt-eq-admin-list');
    await listRow.getByTestId('smt-eq-row-open').click();
    await page.waitForURL(new RegExp(`/admin/smt/quotes/${String(quoteRowId)}`));

    const row = page.getByTestId(`smt-eq-${String(eqId)}`);
    await row.waitFor();
    expect((await row.getByTestId('smt-eq-status').innerText()).trim()).toBe('회신 옴');
    expect((await row.getByTestId('smt-eq-answer').allInnerTexts()).map((text) => text.replace('↳', '').trim())).toEqual([A1, A2]);
    // 목록에서 오면 그 카드 자리에서 열린다(#eq, §17).
    expect(new URL(page.url()).hash).toBe('#eq');
    await expect.poll(() => isInView(page, 'smt-eq-card')).toBe(true);
    expect((await page.getByTestId('smt-head-eq').innerText()).trim()).toBe('확인 요청 1건 · 회신 옴');
    await snap(page, 'smt-eq-admin-answered');

    await row.getByTestId('smt-eq-close').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#next-prompt-note').fill('회신대로 진행');
    await dialog.getByRole('button', { name: '확인 완료', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });
    await page.getByTestId('smt-assembly-eq').waitFor({ state: 'detached', timeout: 30_000 });
    await page.getByTestId('smt-head-eq').waitFor({ state: 'detached' });
    expect((await row.getByTestId('smt-eq-status').innerText()).trim()).toBe('확인 완료');
    expect((await row.getByTestId('smt-eq-note').innerText()).trim()).toContain('회신대로 진행');
    await snap(page, 'smt-eq-admin-closed');

    expect((await eqsOf()).eqs[0]).toMatchObject({ status: 'closed', closeNote: '회신대로 진행' });
    expect(await assemblyOf()).toMatchObject({ openEqs: 0 });
    // 생산이 열린다.
    for (const to of ['kitting', 'assembling']) {
      const started = await move({ to });
      expect(started.status, JSON.stringify(started.json)).toBe(200);
    }
  });

  test('⑦ 취소 · 회신 없이 마치기 · 부품 주제 · 사유를 적고 먼저 진행', async () => {
    // 회신 전 취소.
    const second = await createEq({ topic: 'assembly', questions: ['취소할 요청'] });
    expect(second.status, JSON.stringify(second.json)).toBe(200);
    const secondId = (second.json as { data: { eq: Eq } }).data.eq.id;
    // 회신 없이 마치려면 메모가 있어야 한다.
    const noNote = await api(admin(), 'POST', `/api/admin/smt/eqs/${String(secondId)}/close`, {});
    expect(noNote.status).toBe(409);
    expect(noNote.json).toMatchObject({ error: 'NOTE_REQUIRED' });
    expect((await api(admin(), 'POST', `/api/admin/smt/eqs/${String(secondId)}/cancel`, {})).status).toBe(200);
    expect((await api(admin(), 'POST', `/api/admin/smt/eqs/${String(secondId)}/cancel`, {})).status).toBe(409);
    // 취소된 요청에는 회신할 수 없다.
    const late = await api(customer(), 'POST', `/api/smt/eqs/${String(secondId)}/answer`, { expectedVersion: 2, answers: ['늦은 회신'] });
    expect(late.status).toBe(409);

    // 부품 주제 — 스마트 BOM 의 Case 가 보는 목록은 부품 요청만이다.
    const third = await createEq({ topic: 'parts', questions: ['R5 를 1% 품으로 바꿔 구매해도 될까요?'] });
    expect(third.status, JSON.stringify(third.json)).toBe(200);
    const thirdId = (third.json as { data: { eq: Eq } }).data.eq.id;
    expect((await eqsOf('parts')).eqs.map((eq) => eq.id)).toEqual([thirdId]);
    expect((await eqsOf()).eqs.map((eq) => [eq.id, eq.status])).toEqual([
      [thirdId, 'requested'],
      [secondId, 'canceled'],
      [eqId, 'closed'],
    ]);

    // 열린 요청이 있어도 사유를 적으면 먼저 올릴 수 있다 — 강제로 기록된다. 내리는 것은 막지 않는다.
    expect((await move({ to: 'inspecting' })).json).toMatchObject({ error: 'EQ_OPEN' });
    const forced = await move({ to: 'inspecting', force: true, note: '전화로 먼저 확인' });
    expect(forced.status, JSON.stringify(forced.json)).toBe(200);
    expect((await move({ to: 'assembling' })).status).toBe(200);
    expect((await assemblyOf()).history.map((event) => [event.from, event.to, event.note, event.forced])).toEqual([
      ['none', 'kitting', null, false],
      ['kitting', 'assembling', null, false],
      ['assembling', 'inspecting', '전화로 먼저 확인', true],
      ['inspecting', 'assembling', null, false],
    ]);

    // 회신 없이 마치기 — 확인한 내용을 적는다.
    const closed = await api(admin(), 'POST', `/api/admin/smt/eqs/${String(thirdId)}/close`, { note: '12/5 전화 — 1% 품으로 구매' });
    expect(closed.status, JSON.stringify(closed.json)).toBe(200);
    expect((closed.json as { data: { eq: Eq } }).data.eq).toMatchObject({ status: 'closed', closeNote: '12/5 전화 — 1% 품으로 구매', items: [{ answer: null }] });
    expect(await assemblyOf()).toMatchObject({ openEqs: 0 });

    // 끝난 것은 「끝남」 탭에 모인다.
    const done = await api(admin(), 'GET', '/api/admin/smt/eqs?tab=done&pageSize=50');
    expect(done.status, JSON.stringify(done.json).slice(0, 300)).toBe(200);
    const doneIds = (done.json as { data: { items: { id: number }[] } }).data.items.map((eq) => eq.id);
    expect(doneIds).toEqual(expect.arrayContaining([eqId, secondId, thirdId]));
  });

  test('⑧ PCB 진행현황의 출처 단추 — 전체 / 일반 / SMT', async () => {
    const page = session.page;
    await gotoApp(page, `/admin/pcb/cases?tab=all&q=${encodeURIComponent(TITLE)}`);
    const row = page.locator('tbody tr', { hasText: TITLE });
    await row.first().waitFor();
    await page.getByTestId('origin-filter').waitFor();

    // 일반 — SMT 의뢰의 파트는 빠진다.
    await page.getByTestId('origin-filter-direct').click();
    await row.first().waitFor({ state: 'detached', timeout: 30_000 });
    expect(page.url()).toContain('origin=direct');
    // SMT — 다시 보인다. 고른 값은 주소에 남아 새로고침에도 유지된다.
    await page.getByTestId('origin-filter-smt').click();
    await row.first().waitFor({ timeout: 30_000 });
    expect(page.url()).toContain('origin=smt');
    await gotoApp(page, `/admin/pcb/cases?tab=all&origin=direct&q=${encodeURIComponent(TITLE)}&_t=${String(Date.now())}`);
    await page.getByTestId('origin-filter').waitFor();
    expect(await page.getByTestId('origin-filter-direct').getAttribute('aria-pressed')).toBe('true');
    await page.waitForLoadState('networkidle');
    expect(await row.count()).toBe(0);
    // 전체 — 주소에서 지운다.
    await page.getByTestId('origin-filter-all').click();
    await row.first().waitFor({ timeout: 30_000 });
    expect(page.url()).not.toContain('origin=');
    await snap(page, 'smt-eq-admin-origin-filter');

    // SMT 메뉴의 탭 안에서는 늘 SMT 건만이라 단추가 없다.
    await gotoApp(page, '/admin/smt/pos?track=pcb');
    await page.getByTestId('smt-track-tabs').waitFor();
    await page.waitForLoadState('networkidle');
    expect(await page.getByTestId('origin-filter').count()).toBe(0);
  });
});
