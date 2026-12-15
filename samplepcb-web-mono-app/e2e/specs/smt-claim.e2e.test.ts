// SMT 클레임 · A/S — 접수 · 검토 · 처리 · 재작업 진행 (docs/SMARTSMT_INTEGRATION.md §13.14)
//
// 무엇을 지키는가:
//   ① 배송 전에는 접수할 수 없다 — 주문 전(NO_ORDER) · 배송 전(NOT_DELIVERED). 관리자 상세에 카드가 없다
//   ② 배송 뒤 고객이 주문내역 상세에서 사진과 함께 접수한다. 남의 의뢰는 보이지도 접수되지도 않는다.
//      진행 중인 접수가 있으면 고객도 담당자도 새로 접수할 수 없다(ACTIVE_CLAIM)
//   ③ 담당자 — 「클레임·A/S」 큐에서 찾아 SMT 상세의 카드에서 검토를 시작하고 재작업으로 종결한다. 고객에게 회신 메일이 간다
//   ④ 재작업 진행 — 회수 대기 → 회수 입고 → 재작업 중 → 재발송. 한 칸씩만 · 판이 다르면 거절.
//      고객 화면에 답변과 재작업 단계가 보이고, 담당자 아이디 · 귀책 · 내부 메모는 가지 않는다
//   ⑤ 종결 뒤에는 다시 접수할 수 있다 — 대리 접수(담당자) · 주문 수량 초과 거절 · 처리 불가 종결
//
// 준비: smt-eq 와 같다 — PCB + SMT 만 시킨 견적서 1건을 보내고 확정 · 카트에 담은 뒤, 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮긴다.
// 배송은 주문 · 카트 줄의 상태를 '배송'으로 바꿔 만든다(조립 · 배송 처리는 smt-assembly 가 지킨다).
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-claim
// 사전: API(3333) · 웹(5173) · nginx · PHP · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품(smartsmt:seed-anchor) · e2e 고객 계정
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  BASE_URL,
  RUN,
  api,
  apiDir,
  cleanupSmtPartCases,
  closeBrowser,
  createG5OrderFixture,
  deleteOrderHard,
  disconnectPrisma,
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
const ORDER = `${PREFIX}AS`;
const QUOTE = `Q-E2E-${RUN_TAG}-AS`;
const TITLE = `E2E-클레임-${RUN_TAG}`;
const BUYER = `E2E SMT AS ${RUN_TAG}`;
const CART_ID = `7${String(Date.now())}`; // 시험용 장바구니 번호(이 실행만 쓴다)
const ANCHOR = 'sp-smt-assy';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
const STRANGER = 'e2e-mdsub1'; // 남 — 이 의뢰의 주인이 아니다
const CONFIRM = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '', confirm: true };
const SYMPTOM = `U3 주변 납땜 브리지로 전원이 들어오지 않습니다. (${RUN_TAG})`;
const REPLY = `납땜 불량으로 확인되어 무상 재작업해 드리겠습니다. (${RUN_TAG})`;
const REWORK_NOTE = '3장 도착, 외관 확인';

interface ClaimEvent {
  action: string;
  actorRole: string;
  actorMbId: string;
  fromStatus: string | null;
  toStatus: string;
  note: string | null;
}
interface Claim {
  id: number;
  orderRowId: number;
  quoteRowId: number | null;
  odId: string;
  status: string;
  kind: string;
  description: string;
  affectedQty: number;
  requestedRemedy: string;
  version: number;
  createdByRole: string;
  adminResponse: string | null;
  faultType: string | null;
  resolutionKind: string | null;
  reworkStatus: string | null;
  files: { fileId: number; name: string }[];
  events: ClaimEvent[];
}
interface OrderClaims {
  eligibility: { canSubmit: boolean; reason: string | null };
  qty: number;
  claims: Claim[];
}
interface Counts {
  pending: number;
  open: number;
  reviewing: number;
  rework: number;
  closed: number;
  all: number;
}

let secret = '';
const admin = (): string => signJwt(ADMIN);
const peerToken = (): string => signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!RUN)('SMT 클레임 · A/S — 접수 · 검토 · 처리 · 재작업 진행', () => {
  let session: E2eSession;
  let owner = '';
  let orderRowId = 0n;
  let quoteRowId = 0n;
  let smtCtId = 0;
  let odId = '';
  let qty = 0;
  let claimId = 0;
  let secondId = 0;

  const customer = (): string => signJwt({ mbId: owner });
  const claimsOf = async (): Promise<OrderClaims> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/orders/${String(orderRowId)}/claims`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: OrderClaims }).data;
  };
  const claimOf = async (id: number): Promise<Claim> => {
    const found = (await claimsOf()).claims.find((claim) => claim.id === id);
    if (found === undefined) throw new Error(`클레임 ${String(id)} 이 없습니다`);
    return found;
  };
  const queueOf = async (tab: string): Promise<{ items: Claim[]; counts: Counts }> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/claims?tab=${tab}&pageSize=100`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { items: Claim[]; counts: Counts } }).data;
  };
  /** 고객 접수 — 브리지가 보내는 것과 같은 multipart. */
  const submit = async (token: string, over: Record<string, string> = {}): Promise<{ status: number; json: unknown }> => {
    const form = new FormData();
    const fields: Record<string, string> = {
      orderRowId: String(orderRowId),
      kind: 'assembly',
      affectedQty: '1',
      description: SYMPTOM,
      requestedRemedy: 'rework',
      acknowledge: '1',
      ...over,
    };
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const res = await fetch(`${API_URL}/api/smt/claims`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const proxy = (body: Record<string, unknown>) => api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/claims`, body);
  const transition = (id: number, body: Record<string, unknown>) => api(admin(), 'PATCH', `/api/admin/smt/claims/${String(id)}`, body);
  const rework = (id: number, body: Record<string, unknown>) => api(admin(), 'POST', `/api/admin/smt/claims/${String(id)}/rework`, body);
  /** 발송 원장 — 발송은 응답을 기다리게 하지 않으므로 잠깐 기다려 본다. */
  const mailKinds = async (kind: string, atLeast = 1): Promise<number> => {
    const prisma = getPrisma();
    let count = 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      count = (await prisma.spMailLog.count({ where: { refType: 'smt_order', refId: String(orderRowId), kind } })) as number;
      if (count >= atLeast) return count;
      await sleep(500);
    }
    return count;
  };

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    owner = requireCustomerCreds().id;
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

    expect(await priceSmtPcbPart(admin(), ORDER)).not.toBeNull();
    expect((await api(admin(), 'PUT', `/api/admin/smt/quotes/${String(quoteRowId)}/review`, CONFIRM)).status).toBe(200);
    const placed = await api(signJwt({ mbId: owner, cartId: CART_ID }), 'POST', '/api/smt/orders/order', { orderIds: [ORDER] });
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);
    smtCtId = (placed.json as { data: { orderedCtIds: number[] } }).data.orderedCtIds[0] ?? 0;
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      if (orderRowId !== 0n) {
        await prisma.spMailLog.deleteMany({ where: { refType: 'smt_order', refId: String(orderRowId) } });
        // 클레임 사진 — 파일서버의 것부터 지운다(클레임 행은 의뢰를 지울 때 함께 사라진다).
        const claims = (await prisma.spSmtClaim.findMany({ where: { orderRefId: orderRowId }, select: { id: true } })) as { id: bigint }[];
        const photos = (await prisma.spFile.findMany({ where: { refType: 'sp_smt_claim', refId: { in: claims.map((claim) => claim.id) } }, select: { id: true, pathToken: true } })) as { id: bigint; pathToken: string }[];
        for (const file of photos) await deleteStoredFile(file.pathToken);
        if (photos.length > 0) await prisma.spFile.deleteMany({ where: { id: { in: photos.map((file) => file.id) } } });
      }
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      if (odId !== '') await deleteOrderHard(odId);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      // SMT 의뢰 — 동봉 파일 · 의뢰(견적 · 확정 · 파트 · 클레임은 cascade) · 수신 기록.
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

  test('① 배송 전에는 접수할 수 없다', async () => {
    const prisma = getPrisma();
    // 카트에 담기만 했다 — 주문이 없다.
    expect((await claimsOf()).eligibility).toEqual({ canSubmit: false, reason: 'NO_ORDER' });

    // 결제를 만든다 — 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮긴다.
    const fixture = await createG5OrderFixture(owner, BUYER);
    odId = fixture.odId;
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE ct_id = ?`, fixture.ctId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = '입금' WHERE ct_id = ?`, odId, smtCtId);
    const paid = await claimsOf();
    expect(paid).toMatchObject({ eligibility: { canSubmit: false, reason: 'NOT_DELIVERED' }, claims: [] });
    qty = paid.qty;

    // 고객도 담당자(대리)도 접수할 수 없다.
    const refused = await submit(customer());
    expect(refused.status, JSON.stringify(refused.json)).toBe(409);
    expect(refused.json).toMatchObject({ error: 'NOT_DELIVERED' });
    const proxied = await proxy({ kind: 'assembly', affectedQty: 1, description: SYMPTOM, requestedRemedy: 'rework' });
    expect(proxied.status).toBe(409);
    expect(proxied.json).toMatchObject({ error: 'NOT_DELIVERED' });

    // 고객 — 그 주문의 의뢰는 보이지만 접수할 수 없다.
    const listed = await api(customer(), 'GET', `/api/smt/claims?odId=${odId}`);
    expect(listed.status, JSON.stringify(listed.json).slice(0, 300)).toBe(200);
    expect((listed.json as { data: { orders: unknown[] } }).data.orders).toEqual([
      expect.objectContaining({ orderRowId: Number(orderRowId), eligibility: { canSubmit: false, reason: 'NOT_DELIVERED' }, claims: [] }),
    ]);

    // 관리자 상세 — 접수할 것도 내역도 없어 카드가 없다.
    const page = session.page;
    await gotoApp(page, `/admin/smt/quotes/${String(quoteRowId)}`);
    await page.getByTestId('smt-eq-card').waitFor();
    await page.waitForLoadState('networkidle');
    expect(await page.getByTestId('smt-claims').count()).toBe(0);
  });

  test('② 배송 뒤 — 고객이 주문내역 상세에서 사진과 함께 접수한다', async () => {
    const prisma = getPrisma();
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_order SET od_status = '배송' WHERE od_id = ?`, odId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET ct_status = '배송' WHERE ct_id = ?`, smtCtId);
    expect((await claimsOf()).eligibility).toEqual({ canSubmit: true, reason: null });

    // 남의 의뢰는 보이지도 접수되지도 않는다.
    const stranger = signJwt({ mbId: STRANGER });
    expect(((await api(stranger, 'GET', `/api/smt/claims?odId=${odId}`)).json as { data: { orders: unknown[] } }).data.orders).toEqual([]);
    expect((await submit(stranger)).status).toBe(404);
    // 확인(자동 환불 아님)에 체크하지 않은 접수 · 너무 짧은 증상은 받지 않는다.
    expect((await submit(customer(), { acknowledge: '0' })).status).toBe(400);
    expect((await submit(customer(), { description: '고장' })).status).toBe(400);
    expect((await claimsOf()).claims).toEqual([]);

    const affected = qty > 0 ? Math.min(3, qty) : 3;
    const php = await newPhpSession(requireCustomerCreds());
    try {
      const page = php.page;
      await page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${odId}`, { waitUntil: 'domcontentloaded' });
      const wrap = page.locator('#sp_smt_as_wrap');
      await wrap.waitFor();
      expect(await wrap.locator('.sp_eq_proj').first().innerText()).toContain(TITLE);
      await wrap.locator('details.sp_as_form_wrap summary').click();
      const form = wrap.locator('form.sp_smt_as_form');
      await form.locator('select[name=kind]').selectOption('assembly');
      await form.locator('input[name=affected_qty]').fill(String(affected));
      await form.locator('select[name=requested_remedy]').selectOption('rework');
      await form.locator('textarea[name=description]').fill(SYMPTOM);
      await form.locator('input[name="photos[]"]').setInputFiles({ name: 'defect.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
      await form.locator('input[name=acknowledge]').check();
      await snap(page, 'smt-claim-customer-form');
      // 이미 주문 상세에 있다 — 접수 POST 뒤의 되돌림을 기다린다.
      await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60_000 }), form.locator('button[type=submit]').click()]);
      await page.locator('.sp-dlg-msg').waitFor();
      expect(await page.locator('.sp-dlg-msg').innerText()).toContain('A/S 접수가 완료되었습니다');
      await page.locator('.sp-dlg-ok').click();

      const created = (await claimsOf()).claims;
      expect(created).toEqual([
        expect.objectContaining({ status: 'open', kind: 'assembly', description: SYMPTOM, affectedQty: affected, requestedRemedy: 'rework', createdByRole: 'customer', odId }),
      ]);
      claimId = created[0]?.id ?? 0;
      expect(created[0]?.files.map((file) => file.name)).toEqual(['defect.pdf']);

      // 그 자리에 접수 내역이 서고, 진행 중이라 새 접수는 닫힌다.
      const row = page.locator(`#smt-as-${String(claimId)}`);
      await row.waitFor();
      expect((await row.locator('.sp_eq_badge').innerText()).trim()).toBe('접수됨');
      expect(await row.locator('.sp_eq_msg').innerText()).toContain(SYMPTOM);
      expect(await page.locator('#sp_smt_as_wrap form').count()).toBe(0);
      expect(await page.locator('#sp_smt_as_wrap').innerText()).toContain('처리 중인 접수가 있어 새 접수는 잠시 닫혀 있습니다');
      await snap(page, 'smt-claim-customer-submitted');
    } finally {
      await php.close();
    }

    // 진행 중인 접수가 있으면 고객도 담당자도 새로 접수할 수 없다.
    expect((await claimsOf()).eligibility).toEqual({ canSubmit: false, reason: 'ACTIVE_CLAIM' });
    const again = await submit(customer());
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ error: 'ACTIVE_CLAIM' });
    expect((await proxy({ kind: 'damaged', affectedQty: 1, description: SYMPTOM, requestedRemedy: 'consult' })).json).toMatchObject({ error: 'ACTIVE_CLAIM' });
    expect(await mailKinds('smt_claim_received')).toBe(1);
  });

  test('③ 담당자 — 큐에서 찾아 SMT 상세에서 검토하고 재작업으로 종결한다', async () => {
    const before = await queueOf('pending');
    expect(before.items.find((claim) => claim.id === claimId)).toMatchObject({ status: 'open', quoteRowId: Number(quoteRowId) });
    expect(before.counts.pending).toBeGreaterThanOrEqual(1);

    const page = session.page;
    await gotoApp(page, '/admin/smt/claims');
    await page.getByTestId('smt-claims-page').waitFor();
    const listRow = page.getByTestId(`smt-claims-row-${String(claimId)}`);
    await listRow.waitFor();
    expect(await listRow.innerText()).toContain(TITLE);
    expect((await listRow.getByTestId('smt-claims-status').innerText()).trim()).toBe('접수됨');
    await snap(page, 'smt-claim-admin-queue');
    await listRow.getByTestId('smt-claims-open').click();
    await page.waitForURL(new RegExp(`/admin/smt/quotes/${String(quoteRowId)}`));

    const row = page.getByTestId(`smt-claim-${String(claimId)}`);
    await row.waitFor();
    expect((await row.getByTestId('smt-claim-status').innerText()).trim()).toBe('접수됨');
    expect(await row.getByTestId('smt-claim-description').innerText()).toContain(SYMPTOM);
    expect(await row.getByTestId('smt-claim-file').count()).toBe(1);
    // 목록에서 오면 화면 아래쪽의 그 카드에서 열리고(#claims, §17), 머리의 배지가 할 일을 알린다.
    expect(new URL(page.url()).hash).toBe('#claims');
    await expect.poll(() => isInView(page, 'smt-claims')).toBe(true);
    expect((await page.getByTestId('smt-head-claims').innerText()).trim()).toBe('클레임 1건 처리 중');
    // 진행 중이라 대리 접수 단추는 없다.
    expect(await page.getByTestId('smt-claim-create').count()).toBe(0);

    // 사진을 내려받을 수 있다.
    const fileId = (await claimOf(claimId)).files[0]?.fileId ?? 0;
    const downloaded = await fetch(`${API_URL}/api/admin/smt/claims/${String(claimId)}/files/${String(fileId)}`, { headers: { authorization: `Bearer ${admin()}` } });
    expect(downloaded.status).toBe(200);
    expect((await downloaded.arrayBuffer()).byteLength).toBeGreaterThan(0);

    // 검토 전에는 종결할 수 없다.
    const early = await transition(claimId, { action: 'resolve', expectedVersion: (await claimOf(claimId)).version, resolutionKind: 'rework', faultType: 'assembly', response: REPLY });
    expect(early.status).toBe(409);
    expect(early.json).toMatchObject({ error: 'INVALID_TRANSITION' });

    await row.getByTestId('smt-claim-review').click();
    await row.getByTestId('smt-claim-resolve').waitFor({ timeout: 30_000 });
    expect((await row.getByTestId('smt-claim-status').innerText()).trim()).toBe('검토 중');

    await row.getByTestId('smt-claim-resolve').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#next-prompt-resolutionKind').selectOption('재작업(A/S)');
    await dialog.locator('#next-prompt-faultType').selectOption('조립 과실');
    await dialog.locator('#next-prompt-response').fill(REPLY);
    await snap(page, 'smt-claim-admin-resolve-dialog');
    await dialog.getByRole('button', { name: '처리 완료', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });
    await row.getByTestId('smt-claim-rework').waitFor({ timeout: 30_000 });
    expect((await row.getByTestId('smt-claim-status').innerText()).trim()).toBe('처리 완료');
    expect(await row.getByTestId('smt-claim-decision').innerText()).toContain(REPLY);
    expect((await row.getByTestId('smt-claim-rework-stage').innerText()).trim()).toBe('회수 대기');
    await snap(page, 'smt-claim-admin-resolved');

    expect(await claimOf(claimId)).toMatchObject({ status: 'resolved', resolutionKind: 'rework', faultType: 'assembly', adminResponse: REPLY, reworkStatus: 'waiting_return' });
    // 종결했으니 접수 자리가 다시 열린다 — 재작업은 할 일로 남는다.
    expect((await claimsOf()).eligibility).toEqual({ canSubmit: true, reason: null });
    expect((await queueOf('rework')).items.some((claim) => claim.id === claimId)).toBe(true);
    expect(await mailKinds('smt_claim_decided')).toBe(1);
  });

  test('④ 재작업 진행 — 한 칸씩 적는다 · 고객 화면에 답변과 단계가 보인다', async () => {
    const page = session.page;
    const row = page.getByTestId(`smt-claim-${String(claimId)}`);
    await row.getByTestId('smt-claim-rework-next').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#next-prompt-note').fill(REWORK_NOTE);
    await dialog.getByRole('button', { name: '회수 입고', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });
    await row.getByTestId('smt-claim-rework-back').waitFor({ timeout: 30_000 });
    expect((await row.getByTestId('smt-claim-rework-stage').innerText()).trim()).toBe('회수 입고');
    expect(await row.getByTestId('smt-claim-events').innerText()).toContain(REWORK_NOTE);
    await snap(page, 'smt-claim-admin-rework');

    // 두 칸은 못 건너뛴다 · 판이 다르면 거절한다 · 한 칸 되돌릴 수 있다.
    const current = await claimOf(claimId);
    expect(current.reworkStatus).toBe('returned');
    expect((await rework(claimId, { to: 'shipped', expectedVersion: current.version })).json).toMatchObject({ error: 'INVALID_TRANSITION' });
    expect((await rework(claimId, { to: 'reworking', expectedVersion: current.version - 1 })).json).toMatchObject({ error: 'STALE_CLAIM' });
    const back = await rework(claimId, { to: 'waiting_return', expectedVersion: current.version });
    expect(back.status, JSON.stringify(back.json)).toBe(200);
    let version = (back.json as { data: { claim: Claim } }).data.claim.version;
    for (const to of ['returned', 'reworking']) {
      const moved = await rework(claimId, { to, expectedVersion: version });
      expect(moved.status, JSON.stringify(moved.json)).toBe(200);
      version = (moved.json as { data: { claim: Claim } }).data.claim.version;
    }
    // 재발송 전까지는 할 일이다.
    expect((await queueOf('pending')).items.some((claim) => claim.id === claimId)).toBe(true);
    const shipped = await rework(claimId, { to: 'shipped', expectedVersion: version, note: 'CJ대한통운 1234-5678-9012' });
    expect(shipped.status, JSON.stringify(shipped.json)).toBe(200);
    expect((shipped.json as { data: { claim: Claim } }).data.claim.reworkStatus).toBe('shipped');
    // 재발송하면 끝난 것이다.
    expect((await queueOf('pending')).items.some((claim) => claim.id === claimId)).toBe(false);
    expect((await queueOf('closed')).items.some((claim) => claim.id === claimId)).toBe(true);
    // 판정이 끝난 클레임은 다시 판정하지 않는다.
    expect((await transition(claimId, { action: 'start_review', expectedVersion: version + 1 })).json).toMatchObject({ error: 'INVALID_TRANSITION' });

    // 고객 — 내부 값(담당자 아이디 · 귀책 · 담당자의 메모)은 가지 않는다.
    const listed = await api(customer(), 'GET', `/api/smt/claims?odId=${odId}`);
    const mine = (listed.json as { data: { orders: { claims: Claim[] }[] } }).data.orders[0]?.claims.find((claim) => claim.id === claimId);
    expect(mine).toMatchObject({ status: 'resolved', resolutionKind: 'rework', adminResponse: REPLY, reworkStatus: 'shipped', faultType: null, quoteRowId: null });
    const adminEvents = (mine?.events ?? []).filter((event) => event.actorRole === 'admin');
    expect(adminEvents.length).toBeGreaterThanOrEqual(6);
    expect(adminEvents.every((event) => event.actorMbId === '' && event.note === null)).toBe(true);
    expect(JSON.stringify(listed.json)).not.toContain('e2e-admin');

    const php = await newPhpSession(requireCustomerCreds());
    try {
      const customerPage = php.page;
      await customerPage.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${odId}#smt-as-${String(claimId)}`, { waitUntil: 'domcontentloaded' });
      const item = customerPage.locator(`#smt-as-${String(claimId)}`);
      await item.waitFor();
      expect((await item.locator('.sp_eq_badge').innerText()).trim()).toBe('처리 완료');
      const reply = await item.locator('.sp_as_reply').innerText();
      expect(reply).toContain('재작업(A/S)');
      expect(reply).toContain(REPLY);
      expect(await item.locator('.sp_smt_as_rework').innerText()).toContain('재발송 완료');
      // 종결했으니 접수 폼이 다시 열린다.
      expect(await customerPage.locator('#sp_smt_as_wrap form.sp_smt_as_form').count()).toBe(1);
      await snap(customerPage, 'smt-claim-customer-resolved');
    } finally {
      await php.close();
    }
  });

  test('⑤ 종결 뒤 — 대리 접수 · 주문 수량 초과 거절 · 처리 불가 종결', async () => {
    // 주문 수량을 아는 견적이면 그보다 많은 문제 수량은 받지 않는다.
    if (qty > 0) {
      const over = await proxy({ kind: 'shortage', affectedQty: qty + 1, description: SYMPTOM, requestedRemedy: 'consult' });
      expect(over.status).toBe(409);
      expect(over.json).toMatchObject({ error: 'QTY_EXCEEDS_ORDER' });
    }

    // 담당자가 전화로 받은 것을 대신 접수한다.
    const page = session.page;
    await gotoApp(page, `/admin/smt/quotes/${String(quoteRowId)}?_t=${String(Date.now())}`);
    await page.getByTestId('smt-claims').waitFor();
    await page.getByTestId('smt-claim-create').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#next-prompt-kind').selectOption('파손');
    await dialog.locator('#next-prompt-affectedQty').fill('1');
    await dialog.locator('#next-prompt-requestedRemedy').selectOption('환불 희망');
    await dialog.locator('#next-prompt-description').fill(`배송 상자가 찌그러져 기판 모서리가 깨졌습니다. (${RUN_TAG})`);
    await snap(page, 'smt-claim-admin-proxy-dialog');
    await dialog.getByRole('button', { name: '접수', exact: true }).click();
    await dialog.waitFor({ state: 'detached', timeout: 30_000 });

    const claims = (await claimsOf()).claims;
    expect(claims.map((claim) => [claim.status, claim.createdByRole, claim.kind])).toEqual([
      ['open', 'admin', 'damaged'],
      ['resolved', 'customer', 'assembly'],
    ]);
    secondId = claims[0]?.id ?? 0;
    await page.getByTestId(`smt-claim-${String(secondId)}`).waitFor({ timeout: 30_000 });
    expect(await page.getByTestId(`smt-claim-${String(secondId)}`).innerText()).toContain('대리 접수');
    await snap(page, 'smt-claim-admin-two');
    expect(await mailKinds('smt_claim_received', 2)).toBe(2);

    // 처리 불가로 종결한다 — 회신은 꼭 적는다.
    const started = await transition(secondId, { action: 'start_review', expectedVersion: claims[0]?.version ?? 0 });
    expect(started.status, JSON.stringify(started.json)).toBe(200);
    const reviewing = (started.json as { data: { claim: Claim } }).data.claim;
    expect((await transition(secondId, { action: 'reject', expectedVersion: reviewing.version, response: '불가' })).status).toBe(400);
    const rejected = await transition(secondId, { action: 'reject', expectedVersion: reviewing.version, faultType: 'customer', response: '수령 확인 뒤 사용 중 발생한 손상으로 확인되었습니다.' });
    expect(rejected.status, JSON.stringify(rejected.json)).toBe(200);
    expect((rejected.json as { data: { claim: Claim } }).data.claim).toMatchObject({ status: 'rejected', reworkStatus: null, resolutionKind: null });
    // 처리 불가에는 재작업 진행이 없다.
    expect((await rework(secondId, { to: 'returned', expectedVersion: reviewing.version + 1 })).json).toMatchObject({ error: 'NOT_REWORK' });
    expect(await mailKinds('smt_claim_decided', 2)).toBe(2);

    // 고객 — 내 A/S 내역에 둘 다 있고 진행 중인 것은 없다. 남에게는 보이지 않는다.
    const mine = await api(customer(), 'GET', '/api/smt/claims/mine?scope=all');
    expect(mine.status, JSON.stringify(mine.json).slice(0, 300)).toBe(200);
    const mineIds = (mine.json as { data: { claims: Claim[] } }).data.claims.map((claim) => claim.id);
    expect(mineIds).toEqual(expect.arrayContaining([claimId, secondId]));
    const open = await api(customer(), 'GET', '/api/smt/claims/mine');
    expect((open.json as { data: { claims: Claim[] } }).data.claims.some((claim) => claim.id === claimId || claim.id === secondId)).toBe(false);
    const others = await api(signJwt({ mbId: STRANGER }), 'GET', '/api/smt/claims/mine?scope=all');
    expect((others.json as { data: { claims: Claim[] } }).data.claims.some((claim) => claim.id === claimId || claim.id === secondId)).toBe(false);
  });
});
