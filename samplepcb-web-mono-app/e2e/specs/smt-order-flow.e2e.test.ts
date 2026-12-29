// SMT 의뢰의 주문 · 결제 전환 (docs/SMARTSMT_INTEGRATION.md §13)
//
// 무엇을 지키는가:
//   ① 담당자가 확정하기 전에는 주문할 수 없다(견적관리의 체크가 잠겨 있고 서버도 거절한다)
//   ② 확정하면 견적관리에서 체크 → [주문하기] → 영카트 주문서로 간다. 의뢰 하나 = 카트 1행, 금액 = 확정 합계(부가세 포함),
//      배송비는 붙지 않는다(확정 합계에 배송 블록이 들어 있다). 주문서를 내면 영카트 주문이 생긴다
//   ③ 주문된 의뢰는 잠긴다 — 다시 주문 · 견적 확정 고치기 · 되돌리기 · 새 견적 수신 · 주문 삭제가 모두 막힌다.
//      관리자 상세 · 목록 · 고객 견적관리가 "주문됨"을 보인다
//   ④ 관리자 「주문·결제」 큐에 그 주문이 입금 대기로 뜨고, [입금확인]을 누르면 결제 완료가 된다.
//      시킨 메탈마스크는 협력 Case 가 있고, 발주 전이면 「주요 내용」에서 받지 않음(보유한 것 재사용)으로 적을 수 있다(§19)
//   ⑤ 카트에만 담긴(아직 주문 전) 의뢰는 잠그지 않는다 — 확정이 바뀌거나 새 견적이 오면 담아 둔 카트 줄을 뺀다
//   ⑥ 주문을 취소하면 잠금이 풀린다(확정을 다시 고칠 수 있고, 다시 주문할 수 있고, 지울 수 있다)
//
// 준비: 고객 계정(e2e/.env.e2e)을 주인으로 한 견적서 2건을 SmartSMT 처럼 보낸다(가짜 견본 판 9 모양).
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다:
//   영카트 주문 · 카트 줄 · 옵션 행(io_id = smt-<의뢰 행 번호>) → 파일서버 파일 → sp_file → sp_smt_order → sp_smt_receive_log.
// 주문 번호는 "이 회원의 최신 주문"으로 찾지 않는다(다른 시험의 주문과 섞인다) — 이 의뢰의 카트 줄에서 읽는다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-order-flow
// 사전: API(3333) · 웹(5173) · nginx · PHP(8888) · Mailpit · e2e/.env.e2e 고객 자격 · apps/api/.env 의 SMARTSMT_SHARED_SECRET ·
//       결제용 고정 상품(pnpm --filter api run smartsmt:seed-anchor)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import {
  API_URL,
  RUN,
  api,
  apiDir,
  closeBrowser,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  newPhpSession,
  newSession,
  outputDir,
  requireCustomerCreds,
  askSmtOrder,
  cleanupSmtPartCases,
  priceSmtPcbPart,
  signJwt,
  snap,
  type E2eSession,
  type PhpLoginResult,
} from '../helpers';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../../apps/api/src/lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

/** apps/api/.env 의 값 하나 — 비밀은 로그·단언 메시지에 싣지 않는다. */
function readApiEnv(key: string): string | null {
  const text = readFileSync(join(apiDir, '.env'), 'utf8');
  const value = new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  return value === '' ? null : value;
}

const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER_A = `${PREFIX}ORD`;
const ORDER_B = `${PREFIX}CART`;
const QUOTE_A = `Q-E2E-${RUN_TAG}-ORD`;
const QUOTE_B = `Q-E2E-${RUN_TAG}-CART`;
const TITLE_A = `E2E-주문-${RUN_TAG}`;
const TITLE_B = `E2E-카트-${RUN_TAG}`;
const BUYER = `E2E SMT ${RUN_TAG}`;
const ANCHOR = 'sp-smt-assy';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
// 가짜 견본(판 9)의 빈 항목 둘을 채워 확정한다 — 피더 작업비 30,000 · 배송 5,000 → 합계 314,116(부가세 포함).
const CONFIRM = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '', confirm: true };
const CONFIRMED_TOTAL = 314116;

interface CartRow {
  ct_id: number;
  od_id: string;
  it_id: string;
  io_id: string;
  io_price: number;
  ct_price: number;
  ct_qty: number;
  ct_status: string;
  ct_select: number;
  ct_option: string;
  it_name: string;
}
interface SmtOrderRow {
  id: bigint;
  ctId: number | null;
  orderedQuoteId: bigint | null;
  latestQuoteId: bigint | null;
  quoteCount: number;
}
interface MyOrder {
  orderId: string;
  quoteId: string;
  reviewStatus: string;
  confirmedTotal: number | null;
  orderState: string;
  orderable: boolean;
  odId: string | null;
}

let secret = '';
const peerToken = (): string => signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });

/** SmartSMT 처럼 견적서를 보낸다. */
async function sendQuote(orderId: string, quoteId: string, title: string, owner: string): Promise<{ status: number; json: unknown }> {
  const files = sampleFiles();
  const envelope = buildSampleEnvelope({ review: true, orderId, quoteId, ownerMbId: owner, ownerName: 'E2E 고객', files }) as {
    header: Record<string, unknown>;
  };
  envelope.header.title = title;
  const { boundary, body } = buildSampleMultipart(envelope, files, { quoteId, orderId });
  // SmartSMT 처럼 보내기 직전에 의뢰를 읽는다 — 확정한 의뢰의 새 견적은 그래야 받는다(§33.1).
  await askSmtOrder(secret, orderId, owner);
  const res = await fetch(`${API_URL}/api/smartsmt/quotes`, {
    method: 'POST',
    headers: { authorization: `Bearer ${peerToken()}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: new Uint8Array(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
}

const smtOrder = async (orderId: string): Promise<SmtOrderRow> => {
  const row = (await getPrisma().spSmtOrder.findUnique({
    where: { orderId },
    select: { id: true, ctId: true, orderedQuoteId: true, latestQuoteId: true, quoteCount: true },
  })) as SmtOrderRow | null;
  if (row === null) throw new Error(`의뢰 ${orderId} 가 없습니다`);
  return row;
};
const quoteRowId = async (quoteId: string): Promise<bigint> => {
  const row = (await getPrisma().spSmtQuote.findUnique({ where: { quoteId }, select: { id: true } })) as { id: bigint } | null;
  if (row === null) throw new Error(`견적 ${quoteId} 가 없습니다`);
  return row.id;
};
const cartRow = async (ctId: number): Promise<CartRow | null> => {
  const rows = (await getPrisma().$queryRawUnsafe(
    `SELECT ct_id, od_id, it_id, io_id, io_price, ct_price, ct_qty, ct_status, ct_select, ct_option, it_name
       FROM g5_shop_cart WHERE ct_id = ?`,
    ctId,
  )) as CartRow[];
  const row = rows[0];
  return row === undefined ? null : { ...row, ct_id: Number(row.ct_id), io_price: Number(row.io_price), ct_price: Number(row.ct_price), ct_qty: Number(row.ct_qty), ct_select: Number(row.ct_select), od_id: String(row.od_id) };
};
const confirmQuote = async (quoteId: string, body: Record<string, unknown> = CONFIRM) => {
  // PCB 금액은 PCB Case 의 확정가다(docs §13.8) — 견적을 보내기(확정) 전에 PCB 프로세스로 넣는다.
  if (body.confirm === true) {
    const quote = (await getPrisma().spSmtQuote.findUnique({ where: { quoteId }, select: { orderId: true } })) as { orderId: string } | null;
    if (quote !== null) await priceSmtPcbPart(signJwt(ADMIN), quote.orderId);
  }
  return api(signJwt(ADMIN), 'PUT', `/api/admin/smt/quotes/${String(await quoteRowId(quoteId))}/review`, body);
};

/** 이 실행이 만든 의뢰의 카트 옵션 번호(smt-<행 번호>) — 시험이 의뢰를 지운 뒤에도 영카트 쪽 흔적을 찾을 수 있게 적어 둔다. */
const knownIoIds = new Set<string>();

/** 이 실행이 만든 것만 지운다. 남은 행 수를 돌려준다. */
async function cleanup(): Promise<number> {
  const prisma = getPrisma();
  // 의뢰에 이어진 파트의 Case(docs §13.8 — 견적서를 받을 때 생긴다)를 먼저 지운다. 의뢰를 지우면 찾을 길이 없다.
  await cleanupSmtPartCases(PREFIX, async (pathToken) => {
    await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
  });
  const orders = (await prisma.spSmtOrder.findMany({
    where: { orderId: { startsWith: PREFIX } },
    select: { id: true, quotes: { select: { id: true } } },
  })) as { id: bigint; quotes: { id: bigint }[] }[];

  // 영카트 — 이 의뢰들의 카트 줄(고정 io_id)과 그 줄이 속한 주문 · 옵션 행.
  for (const order of orders) knownIoIds.add(`smt-${String(order.id)}`);
  const ioIds = [...knownIoIds];
  let leftCart = 0;
  if (ioIds.length > 0) {
    const marks = ioIds.map(() => '?').join(',');
    const rows = (await prisma.$queryRawUnsafe(
      `SELECT DISTINCT od_id, ct_status FROM g5_shop_cart WHERE it_id = ? AND io_id IN (${marks})`,
      ANCHOR,
      ...ioIds,
    )) as { od_id: string; ct_status: string }[];
    const odIds = [...new Set(rows.filter((row) => row.ct_status !== '쇼핑').map((row) => String(row.od_id)))];
    for (const odId of odIds) {
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_order WHERE od_id = ? AND od_name = ?`, odId, BUYER);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id IN (${marks})`, ANCHOR, ...ioIds);
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id IN (${marks})`, ANCHOR, ...ioIds);
    const left = (await prisma.$queryRawUnsafe(
      `SELECT (SELECT COUNT(*) FROM g5_shop_cart WHERE it_id = ? AND io_id IN (${marks}))
            + (SELECT COUNT(*) FROM g5_shop_order WHERE od_name = ?) AS c`,
      ANCHOR,
      ...ioIds,
      BUYER,
    )) as { c: bigint | number }[];
    leftCart = Number(left[0]?.c ?? 0);
  }

  const quoteIds = orders.flatMap((order) => order.quotes.map((quote) => quote.id));
  const files =
    quoteIds.length === 0
      ? []
      : ((await prisma.spFile.findMany({
          where: { refType: 'sp_smt_quote', refId: { in: quoteIds } },
          select: { id: true, pathToken: true },
        })) as { id: bigint; pathToken: string }[]);
  for (const file of files) {
    const res = await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(file.pathToken)}`).catch(() => null);
    if (res === null || (!res.ok && res.status !== 404)) {
      console.warn(`[smt-order-flow] 파일서버 삭제 실패 sp_file#${String(file.id)} http=${String(res?.status ?? 'network')}`);
    }
  }
  if (files.length > 0) await prisma.spFile.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
  await prisma.spSmtOrder.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
  await prisma.spSmtReceiveLog.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
  return leftCart + ((await prisma.spSmtOrder.count({ where: { orderId: { startsWith: PREFIX } } })) as number);
}

describe.skipIf(!RUN)('SMT 의뢰 주문 · 결제 — 확정 → 주문 → 잠금 → 입금확인 → 취소', () => {
  let customer: PhpLoginResult;
  let admin: E2eSession;
  let owner = '';
  let odId = '';

  /** 고객의 진짜 로그인 토큰(장바구니 번호 포함) — 견적관리 화면이 쓰는 것과 같은 브리지. 10분짜리라 쓸 때마다 받는다. */
  const memberToken = async (): Promise<string> => {
    const me = (await customer.page.evaluate(async () => {
      const res = await fetch('/spcb/api/me', { credentials: 'include' });
      return (await res.json()) as { token?: string };
    })) as { token?: string };
    if (typeof me.token !== 'string') throw new Error('고객 로그인 토큰을 받지 못했습니다');
    return me.token;
  };
  const myOrder = async (orderId: string): Promise<MyOrder> => {
    const res = await api(await memberToken(), 'GET', '/api/smt/orders?pageSize=100');
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const found = (res.json as { data: { items: MyOrder[] } }).data.items.find((item) => item.orderId === orderId);
    if (found === undefined) throw new Error(`고객 목록에 의뢰 ${orderId} 가 없습니다`);
    return found;
  };
  const orderViaApi = async (orderIds: string[]) => api(await memberToken(), 'POST', '/api/smt/orders/order', { orderIds });
  const smtRow = (page: Page, title: string) => page.locator('#sp-quotes-rows li[data-type="smt"]').filter({ hasText: title });
  const openQuotes = async (title: string): Promise<void> => {
    await customer.page.goto(`/shop/quotes?_t=${String(Date.now())}`);
    await smtRow(customer.page, title).waitFor();
  };

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    customer = await newPhpSession(requireCustomerCreds());
    owner = customer.mbId;
    admin = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    for (const [orderId, quoteId, title] of [
      [ORDER_A, QUOTE_A, TITLE_A],
      [ORDER_B, QUOTE_B, TITLE_B],
    ] as const) {
      const sent = await sendQuote(orderId, quoteId, title, owner);
      expect(sent.status, JSON.stringify(sent.json)).toBe(200);
      knownIoIds.add(`smt-${String((await smtOrder(orderId)).id)}`);
    }
  });

  afterAll(async () => {
    let left = -1;
    try {
      left = await cleanup();
    } finally {
      await customer?.close();
      await admin?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
    if (left !== 0) throw new Error(`정리 뒤 ${PREFIX} 잔재 ${String(left)}행`);
  });

  test('① 확정 전에는 주문할 수 없다 — 견적관리의 체크가 잠겨 있고 서버도 거절한다', async () => {
    expect(await myOrder(ORDER_A)).toMatchObject({ reviewStatus: 'reviewing', orderState: 'none', orderable: false, odId: null });
    const refused = await orderViaApi([ORDER_A]);
    expect(refused.status).toBe(409);
    expect(refused.json).toEqual({ result: false, error: 'NO_ORDERABLE_ITEMS', failed: [{ orderId: ORDER_A, error: 'NOT_CONFIRMED' }] });
    // 남의(없는) 의뢰는 있는지조차 알려 주지 않는다.
    expect((await orderViaApi([`${PREFIX}NOPE`])).json).toMatchObject({ failed: [{ orderId: `${PREFIX}NOPE`, error: 'NOT_FOUND' }] });
    expect((await smtOrder(ORDER_A)).ctId).toBeNull();

    await openQuotes(TITLE_A);
    expect(await smtRow(customer.page, TITLE_A).locator('input[type=checkbox]').isDisabled()).toBe(true);
  });

  test('② 확정하면 견적관리에서 주문한다 — 카트 1행 · 확정 합계 · 배송비 없음', async () => {
    const confirmed = await confirmQuote(QUOTE_A);
    expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
    expect(await myOrder(ORDER_A)).toMatchObject({ reviewStatus: 'confirmed', confirmedTotal: CONFIRMED_TOTAL, orderState: 'none', orderable: true });

    const { page } = customer;
    await openQuotes(TITLE_A);
    const row = smtRow(page, TITLE_A);
    const check = row.locator('input.sp-smt__check');
    expect(await check.isDisabled()).toBe(false);
    // 주문 번호는 속성 문자열이 아니라 값으로 들어간다.
    expect(await check.inputValue()).toBe(ORDER_A);
    await row.locator('label[for^="sp-smt-check-"]').click();
    expect(await check.isChecked()).toBe(true);
    expect((await page.locator('#sp-quotes-count').innerText()).trim()).toBe('1건');
    expect((await page.locator('#sp-quotes-total').innerText()).trim()).toBe('314,116');
    await snap(page, 'smt-order-quotes-selected');

    await page.locator('.js-sp-quotes-direct:visible').first().click();
    await page.waitForURL('**/shop/orderform*', { timeout: 30_000 });

    // 담긴 카트 줄 — 의뢰 하나가 한 줄, 금액은 확정 합계(옵션가), 수량 1, 이번 주문 대상으로 골라져 있다.
    const order = await smtOrder(ORDER_A);
    expect(order.ctId).not.toBeNull();
    expect(order.orderedQuoteId).toBe(await quoteRowId(QUOTE_A));
    const cart = await cartRow(order.ctId ?? 0);
    expect(cart).toMatchObject({
      it_id: ANCHOR,
      io_id: `smt-${String(order.id)}`,
      io_price: CONFIRMED_TOTAL,
      ct_price: 0,
      ct_qty: 1,
      ct_status: '쇼핑',
      ct_select: 1,
      it_name: `SMT 조립 주문 · ${TITLE_A}`,
    });
    expect(cart?.ct_option).toBe('공정 PCB · 부품 · 메탈마스크 · SMT · 5세트 · VAT 포함');
    expect(await myOrder(ORDER_A)).toMatchObject({ orderState: 'cart', orderable: true, odId: null });

    // 주문서 — 그 줄이 확정 합계로 보인다.
    const formRow = page.locator('#sod_list tbody tr').filter({ hasText: TITLE_A }).first();
    await formRow.waitFor({ state: 'visible', timeout: 15_000 });
    expect((await formRow.innerText()).replace(/\s+/g, ' ')).toContain('314,116');
    await snap(page, 'smt-order-orderform');

    // 주문서를 채워 낸다(무통장) — 주문 번호는 이 의뢰의 카트 줄에서 읽는다.
    const fill = async (selector: string, value: string): Promise<void> => {
      const input = page.locator(selector).first();
      if ((await input.count()) > 0) await input.fill(value);
    };
    await fill('input[name="od_name"]', BUYER);
    await fill('input[name="od_tel"]', '02-000-0000');
    await fill('input[name="od_hp"]', '010-0000-0000');
    await fill('input[name="od_zip"]', '06236');
    await fill('input[name="od_addr1"]', '서울 강남구 테헤란로 1');
    await fill('input[name="od_addr2"]', 'e2e');
    await page.waitForTimeout(600); // '주문자와 동일'이 주문자 입력을 따라 받는분을 채운다(300ms 디바운스)
    if ((await page.locator('input[name="od_b_name"]').inputValue().catch(() => '')) === '') {
      await fill('input[name="od_b_name"]', BUYER);
      await fill('input[name="od_b_hp"]', '010-0000-0000');
      await fill('input[name="od_b_zip"]', '06236');
      await fill('input[name="od_b_addr1"]', '서울 강남구 테헤란로 1');
    }
    const bank = page.locator('input[name="od_settle_case"][value*="무통장"]');
    if ((await bank.count()) > 0 && !(await bank.first().isChecked())) await bank.first().check({ force: true });
    const account = page.locator('select[name="od_bank_account"]');
    if ((await account.count()) > 0 && (await account.first().inputValue().catch(() => '')) === '') {
      await account.first().selectOption({ index: 0 });
    }
    await fill('input[name="od_deposit_name"]', BUYER);
    for (const box of await page.locator('input[type=checkbox][name*="agree"]').all()) await box.check().catch(() => undefined);
    page.on('dialog', (dialog) => void dialog.accept());
    await page.getByText(/주문하기|결제하기/).last().click();

    await expect
      .poll(async () => (await cartRow(order.ctId ?? 0))?.ct_status ?? '', { timeout: 30_000, message: '주문서를 냈는데 카트 줄이 주문으로 바뀌지 않았습니다' })
      .toBe('주문');
    odId = (await cartRow(order.ctId ?? 0))?.od_id ?? '';
    expect(odId).toMatch(/^\d{10,}$/);

    // 영카트 주문 — 상품 금액 = 확정 합계, 배송비 0(확정 합계에 배송 블록이 들어 있다), 미입금.
    const header = ((await getPrisma().$queryRawUnsafe(
      `SELECT od_status, od_settle_case, od_cart_price, od_send_cost, od_send_cost2, od_misu, mb_id FROM g5_shop_order WHERE od_id = ?`,
      odId,
    )) as Record<string, unknown>[])[0];
    expect(header).toMatchObject({ od_status: '주문', od_settle_case: '무통장', mb_id: owner });
    expect(Number(header?.od_cart_price)).toBe(CONFIRMED_TOTAL);
    expect(Number(header?.od_send_cost) + Number(header?.od_send_cost2)).toBe(0);
    expect(Number(header?.od_misu)).toBe(CONFIRMED_TOTAL);
    await snap(page, 'smt-order-placed');
  });

  test('③ 주문된 의뢰는 잠긴다 — 다시 주문 · 확정 고치기 · 새 견적 · 삭제가 모두 막힌다', async () => {
    expect(await myOrder(ORDER_A)).toMatchObject({ orderState: 'ordered', orderable: false, odId });
    const again = await orderViaApi([ORDER_A]);
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ failed: [{ orderId: ORDER_A, error: 'ALREADY_ORDERED' }] });

    // 고객 견적관리 — 체크가 잠기고 "주문됨" · 주문내역으로 가는 링크가 붙는다.
    const { page } = customer;
    await openQuotes(TITLE_A);
    const row = smtRow(page, TITLE_A);
    expect(await row.locator('input.sp-smt__check').isDisabled()).toBe(true);
    const text = (await row.innerText()).replace(/\s+/g, ' ');
    expect(text).toContain('견적 확정');
    expect(text).toContain('주문됨');
    expect(await row.locator('a.sp-smt__order').getAttribute('href')).toContain(`od_id=${odId}`);
    // 주문된 의뢰는 SmartSMT 가 작업 화면을 다시 열지 않는다 — 화면 골라 열기를 두지 않는다(§27.4).
    expect(await row.locator('.sp-smt__views').count()).toBe(0);
    await row.screenshot({ path: join(outputDir, 'smt-order-quotes-row-ordered.png') });

    // 관리자 — 주문한 견적의 확정은 고칠 수도 되돌릴 수도 없다.
    const quoteId = String(await quoteRowId(QUOTE_A));
    const token = signJwt(ADMIN);
    const put = await api(token, 'PUT', `/api/admin/smt/quotes/${quoteId}/review`, { ...CONFIRM, blockAmounts: { SHIPPING: 9000 } });
    expect(put.status).toBe(409);
    expect(put.json).toMatchObject({ error: 'ORDER_LOCKED' });
    const del = await api(token, 'DELETE', `/api/admin/smt/quotes/${quoteId}/review`);
    expect(del.status).toBe(409);
    expect(del.json).toMatchObject({ error: 'ORDER_LOCKED' });

    // SmartSMT 가 같은 견적을 다시 보내면 받은 것으로 답하고, 새 견적은 받지 않는다(409 ORDER_LOCKED) — 견적 수가 그대로다.
    expect((await sendQuote(ORDER_A, QUOTE_A, TITLE_A, owner)).json).toMatchObject({ data: { duplicate: true } });
    const fresh = await sendQuote(ORDER_A, `${QUOTE_A}-2`, TITLE_A, owner);
    expect(fresh.status).toBe(409);
    expect(fresh.json).toMatchObject({ detail: { reason: 'ORDER_LOCKED' } });
    expect((await smtOrder(ORDER_A)).quoteCount).toBe(1);
    const logged = (await getPrisma().spSmtReceiveLog.findFirst({
      where: { orderId: ORDER_A, reason: 'ORDER_LOCKED' },
      select: { result: true, httpStatus: true },
    })) as { result: string; httpStatus: number } | null;
    expect(logged).toEqual({ result: 'rejected', httpStatus: 409 });

    // 주문 삭제도 건너뛴다.
    const order = await smtOrder(ORDER_A);
    const removed = await api(token, 'POST', '/api/admin/smt/orders/delete', { ids: [Number(order.id)] });
    expect(removed.json).toMatchObject({ data: { deletedCount: 0, skipped: [{ orderId: ORDER_A, reason: 'ordered' }] } });
    expect((await smtOrder(ORDER_A)).id).toBe(order.id);

    // 관리자 상세 · 목록 화면.
    const detail = await api(token, 'GET', `/api/admin/smt/quotes/${quoteId}`);
    expect((detail.json as { data: { shopOrder: unknown } }).data.shopOrder).toMatchObject({
      state: 'ordered',
      odId,
      odStatus: '주문',
      isPaid: false,
      locked: true,
      quoteRowId: Number(quoteId),
    });
    await gotoApp(admin.page, `/admin/smt/quotes/${quoteId}`);
    await admin.page.getByTestId('smt-analysis').waitFor();
    expect((await admin.page.getByTestId('smt-shop-order').innerText()).trim()).toBe('주문됨 · 입금 대기');
    await admin.page.getByTestId('smt-panel-locked').waitFor();
    expect(await admin.page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    expect(await admin.page.getByTestId('smt-panel-revert').isDisabled()).toBe(true);
    expect(await admin.page.getByTestId('smt-delete-order').isDisabled()).toBe(true);
    await snap(admin.page, 'smt-order-admin-detail-locked');

    await gotoApp(admin.page, `/admin/smt/quotes?tab=all&q=${encodeURIComponent(ORDER_A)}`);
    const listRow = admin.page.getByTestId(`smt-order-${ORDER_A}`);
    await listRow.waitFor();
    expect((await listRow.getByTestId('smt-row-shop').innerText()).trim()).toBe('주문됨 · 입금 대기');
    expect(await listRow.getByRole('checkbox').isDisabled()).toBe(true);
    expect(admin.pageErrors).toEqual([]);
  });

  test('④ 주문·결제 큐 — 입금 대기로 뜨고, 입금확인을 누르면 결제 완료가 된다', async () => {
    const token = signJwt(ADMIN);
    const awaiting = await api(token, 'GET', '/api/admin/smt/order-payments?tab=awaiting_payment&pageSize=100');
    const item = (awaiting.json as { data: { items: { odId: string; lines: unknown[] }[] } }).data.items.find((entry) => entry.odId === odId);
    expect(item).toMatchObject({
      odId,
      odStatus: '주문',
      isPaid: false,
      mbId: owner,
      orderPrice: CONFIRMED_TOTAL,
      misu: CONFIRMED_TOTAL,
      lines: [{ orderId: ORDER_A, title: TITLE_A, ctStatus: '주문', isCurrentAttempt: true, isCanceled: false }],
    });

    const { page } = admin;
    await gotoApp(page, '/admin/smt/orders?tab=awaiting_payment');
    const row = page.getByTestId(`smt-payment-${odId}`);
    await row.waitFor();
    expect((await row.getByTestId('smt-payment-status').innerText()).trim()).toBe('입금 대기');
    expect((await row.innerText()).replace(/\s+/g, ' ')).toContain('314,116');
    expect((await row.getByTestId('smt-payment-line').innerText()).trim()).toBe(TITLE_A);
    await snap(page, 'smt-order-admin-payments-awaiting');

    await row.getByTestId('smt-payment-confirm').click();
    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    await dialog.getByRole('button', { name: '입금확인', exact: true }).click();
    // 입금 대기 탭에서 사라진다 — 결제 완료 탭으로 옮겨 본다.
    await row.waitFor({ state: 'detached', timeout: 30_000 });
    await gotoApp(page, '/admin/smt/orders?tab=paid');
    const paidRow = page.getByTestId(`smt-payment-${odId}`);
    await paidRow.waitFor();
    expect((await paidRow.getByTestId('smt-payment-status').innerText()).trim()).toBe('결제 완료');
    expect(await paidRow.getByTestId('smt-payment-confirm').count()).toBe(0);
    await snap(page, 'smt-order-admin-payments-paid');

    // 줄을 누르면 그 의뢰의 주문한 견적으로 가고, 돌아가는 글이 '주문·결제로'다.
    await paidRow.getByTestId('smt-payment-line').click();
    await page.getByTestId('smt-analysis').waitFor();
    expect((await page.getByTestId('smt-shop-order').innerText()).trim()).toBe('주문됨 · 결제 완료');
    await page.getByRole('link', { name: '주문·결제로' }).waitFor();

    // 메탈마스크(§19) — 협력 Case 가 있고 발주 전이다. 보유한 것을 다시 쓰기로 하면 여기서 받지 않음으로 적는다.
    // 그 전에는 조립 대기 목록에 든다. 입고 확인은 여기 없다(그 Case 의 선적에서 한다).
    const stencilRow = page.getByTestId('smt-part-stencil');
    await stencilRow.getByTestId('smt-part-open').waitFor();
    expect(await stencilRow.innerText()).toContain('메탈마스크 진행 건 #');
    expect(await stencilRow.getByTestId('smt-supplied-receive').count()).toBe(0);
    expect(await page.getByTestId('smt-assembly-note').innerText()).toContain('메탈마스크');
    await stencilRow.getByTestId('smt-supplied-waive').click();
    const waive = page.getByRole('dialog');
    await waive.waitFor();
    await waive.locator('textarea').fill('E2E 지난 주문의 메탈마스크를 다시 씁니다');
    await snap(page, 'smt-order-stencil-waive');
    await waive.getByRole('button', { name: '받지 않음으로 적기', exact: true }).click();
    await stencilRow.getByTestId('smt-supplied-undo').waitFor({ timeout: 30_000 });
    expect((await stencilRow.getByTestId('smt-supplied-status').innerText()).trim()).toBe('받지 않음');
    expect(await stencilRow.getByTestId('smt-supplied-text').innerText()).toContain('E2E 지난 주문의 메탈마스크를 다시 씁니다');
    expect(await page.getByTestId('smt-assembly-note').innerText()).not.toContain('메탈마스크');
    await snap(page, 'smt-order-stencil-waived');

    const order = await smtOrder(ORDER_A);
    expect((await cartRow(order.ctId ?? 0))?.ct_status).toBe('입금');
    expect(await myOrder(ORDER_A)).toMatchObject({ orderState: 'ordered', orderable: false });

    // 고객 주문내역 — SMT 탭이 생기고 그 주문이 보인다.
    await customer.page.goto(`/shop/orderinquiry.php?track=smt&_t=${String(Date.now())}`);
    await customer.page.locator('.sp-oi-tabs a.is-active', { hasText: 'SMT' }).waitFor();
    expect(await customer.page.locator('body').innerText()).toContain(odId);
    expect(admin.pageErrors).toEqual([]);
  });

  test('⑤ 카트에만 담긴 의뢰는 잠그지 않는다 — 확정이 바뀌거나 새 견적이 오면 담아 둔 카트 줄을 뺀다', async () => {
    expect((await confirmQuote(QUOTE_B)).status).toBe(200);
    const placed = await orderViaApi([ORDER_B]);
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);
    const firstCt = (placed.json as { data: { orderedCtIds: number[] } }).data.orderedCtIds[0] ?? 0;
    expect(await cartRow(firstCt)).toMatchObject({ ct_status: '쇼핑', io_price: CONFIRMED_TOTAL });
    expect(await myOrder(ORDER_B)).toMatchObject({ orderState: 'cart', orderable: true });

    // 담당자가 배송비를 7,000 으로 고쳐 다시 확정 → 저장되고, 옛 금액의 카트 줄은 빠진다.
    const changed = await confirmQuote(QUOTE_B, { ...CONFIRM, blockAmounts: { SHIPPING: 7000 } });
    expect(changed.status, JSON.stringify(changed.json)).toBe(200);
    const newTotal = (changed.json as { data: { review: { totals: { total: number } } } }).data.review.totals.total;
    expect(newTotal).toBe(316316);
    expect(await cartRow(firstCt)).toBeNull();
    expect(await smtOrder(ORDER_B)).toMatchObject({ ctId: null, orderedQuoteId: null });
    expect(await myOrder(ORDER_B)).toMatchObject({ orderState: 'none', orderable: true, confirmedTotal: newTotal });

    // 다시 담으면 새 금액으로 담긴다.
    const again = await orderViaApi([ORDER_B]);
    const secondCt = (again.json as { data: { orderedCtIds: number[] } }).data.orderedCtIds[0] ?? 0;
    expect(secondCt).not.toBe(firstCt);
    expect(await cartRow(secondCt)).toMatchObject({ ct_status: '쇼핑', io_price: newTotal });

    // SmartSMT 가 새 견적을 보내면 받는다(주문 전이라 잠기지 않는다) — 카트 줄은 빠지고 의뢰는 다시 검토 중이 된다.
    const fresh = await sendQuote(ORDER_B, `${QUOTE_B}-2`, TITLE_B, owner);
    expect(fresh.status, JSON.stringify(fresh.json)).toBe(200);
    expect(fresh.json).toMatchObject({ data: { duplicate: false } });
    expect(await cartRow(secondCt)).toBeNull();
    expect(await smtOrder(ORDER_B)).toMatchObject({ ctId: null, quoteCount: 2 });
    expect(await myOrder(ORDER_B)).toMatchObject({ quoteId: `${QUOTE_B}-2`, reviewStatus: 'reviewing', orderState: 'none', orderable: false });
  });

  test('⑥ 주문을 취소하면 잠금이 풀린다 — 확정을 다시 고치고, 다시 주문하고, 지울 수 있다', async () => {
    const token = signJwt(ADMIN);
    const order = await smtOrder(ORDER_A);
    const canceled = await api(token, 'PATCH', `/api/admin/orders/${odId}/items/status`, { ctIds: [order.ctId], target: '취소' });
    expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);
    expect(canceled.json).toMatchObject({ data: { processed: [order.ctId], orderCancelled: true } });

    expect(await myOrder(ORDER_A)).toMatchObject({ orderState: 'canceled', orderable: true, odId });
    const quoteId = String(await quoteRowId(QUOTE_A));
    expect((await api(token, 'GET', `/api/admin/smt/quotes/${quoteId}`)).json).toMatchObject({
      data: { shopOrder: { state: 'canceled', locked: false, isPaid: false } },
    });
    // 큐에는 취소된 주문으로 남는다(기록).
    const all = await api(token, 'GET', '/api/admin/smt/order-payments?pageSize=100');
    expect((all.json as { data: { items: { odId: string }[] } }).data.items.find((entry) => entry.odId === odId)).toMatchObject({
      odStatus: '취소',
      isPaid: false,
      lines: [{ orderId: ORDER_A, isCanceled: true, isCurrentAttempt: true }],
    });

    // 확정을 다시 고칠 수 있다.
    const changed = await confirmQuote(QUOTE_A, { ...CONFIRM, blockAmounts: { SHIPPING: 7000 } });
    expect(changed.status, JSON.stringify(changed.json)).toBe(200);

    // 견적관리 — 다시 체크할 수 있고 "다시 주문할 수 있습니다"를 알린다.
    await openQuotes(TITLE_A);
    const row = smtRow(customer.page, TITLE_A);
    expect(await row.locator('input.sp-smt__check').isDisabled()).toBe(false);
    const text = (await row.innerText()).replace(/\s+/g, ' ');
    expect(text).toContain('이전 주문 취소 — 다시 주문할 수 있습니다');
    expect(text).toContain('316,316원');

    // 다시 담으면 새 카트 줄이 생기고 옛 줄(취소)은 기록으로 남는다.
    const again = await orderViaApi([ORDER_A]);
    expect(again.status, JSON.stringify(again.json)).toBe(200);
    const newCt = (again.json as { data: { orderedCtIds: number[] } }).data.orderedCtIds[0] ?? 0;
    expect(newCt).not.toBe(order.ctId);
    expect(await cartRow(newCt)).toMatchObject({ ct_status: '쇼핑', io_price: 316316 });
    expect((await cartRow(order.ctId ?? 0))?.ct_status).toBe('취소');

    // 주문 전(카트)이라 지울 수 있다 — 카트 줄도 함께 빠진다.
    const removed = await api(token, 'POST', '/api/admin/smt/orders/delete', { ids: [Number(order.id)] });
    expect(removed.json).toMatchObject({ data: { deletedCount: 1, skipped: [] } });
    expect(await cartRow(newCt)).toBeNull();
    expect(customer.pageErrors).toEqual([]);
  });
});
