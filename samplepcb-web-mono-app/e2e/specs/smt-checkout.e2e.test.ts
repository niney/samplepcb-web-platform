// SMT 의뢰의 결제와 겹치는 일 (docs/SMARTSMT_INTEGRATION.md §29.10)
//
// 영카트의 주문 처리(orderformupdate.php)는 장바구니 금액을 검사한 뒤 결제 승인 · 주문 저장을 거쳐 마지막에 카트 줄을 주문으로 옮긴다.
// 그 사이에 확정 · 견적 · 장바구니가 바뀌면 금액과 품목이 어긋난 주문이 생긴다. 진짜 주문서를 내고 그 순간에 세워 둔 채 겹쳐 본다.
// 무엇을 지키는가:
//   ① 결제창이 열린 동안 확정을 풀면 — 돌아와 낸 주문은 승인을 부르기 전에 멈춘다(1건 · 2건 중 1건). 주문이 남지 않는다
//   ② PHP 가 주문을 처리하는 동안 — 확정 풀기 · 다른 탭에서 담기는 3초 기다렸다가 409 ORDER_PAYING, 의뢰 삭제는 건너뛴다. 주문의 금액과 품목은 맞다.
//      기다리는 사이에 끝나면 409 ORDER_LOCKED — 새 견적도 받지 않는다. PHP 가 죽으면 표시도 함께 사라진다
//   ③ 그래도 처리하는 사이에 카트 줄이 빠지면(이 표시를 모르는 길) — 주문을 접고 장바구니로 보낸다. 남은 줄로 다시 주문할 수 있다
//   ④ 담당자가 금액을 고쳐 확정하는 사이 고객이 담으면 — 담긴 금액은 고친 금액이다. 확정을 푸는 사이였으면 담기지 않는다
//   ⑤ 저장하다 연결이 끊기면 — 확정 · 카트 줄 · 진행 건 · 견적이 모두 바꾸기 전 그대로다(반쪽 없음)
//   ⑥ 주문된 의뢰는 고객 화면과 SmartSMT 에 **주문한 견적**을 보인다 — 마지막 견적이 달라도
//   ⑦ 결제를 처리하는 중이라 거절된 까닭이 화면에 보인다 — 담당자의 [임시 저장], 고객의 [주문하기]. 고친 글은 남아 다시 누르면 저장된다
//
// ⚠ 혼자 돌릴 것 — 주문 저장을 세워 두려고 g5_shop_order 의 새 주문 자리를 잠근다(그동안 다른 시험의 주문도 멈춘다).
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-checkout
// 사전: smt-order-flow 와 같다(API · 웹 · nginx · PHP · 고객 자격 · 결제용 고정 상품).
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  RUN,
  SMT_ANCHOR_ITEM,
  SMT_JOURNEY_ADMIN,
  api,
  cleanupSmtJourney,
  closeBrowser,
  confirmSmtReview,
  deleteOrderHard,
  disconnectPrisma,
  fillShopOrderForm,
  getPrisma,
  gotoApp,
  newPhpSession,
  newSession,
  openSmtJourney,
  priceSmtPcbPart,
  receiveSmtQuote,
  requireCustomerCreds,
  saveSmtReview,
  sendSmtQuote,
  smtPartRefs,
  type ApiResult,
  type PhpLoginResult,
  type SmtJourney,
} from '../helpers';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

const RUN_TAG = `${Date.now().toString(36).toUpperCase()}K`;
const BUYER = `E2E 결제 ${RUN_TAG}`;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const refusal = (res: ApiResult): [number, unknown] => {
  const body = res.json as { error?: string; detail?: { reason?: string } } | null;
  return [res.status, body?.error ?? body?.detail?.reason];
};

interface CartLine {
  ctId: number;
  bucket: string;
  status: string;
  price: number;
}

describe.skipIf(!RUN)('SMT 의뢰의 결제와 겹치는 일', () => {
  let customer: PhpLoginResult;
  /** 두 의뢰 — a 는 PCB 진행 건이 있고, b 는 조립만 시켰다. */
  let a: SmtJourney;
  let b: SmtJourney;
  const totals = new Map<string, number>();
  const totalOf = (j: SmtJourney): number => totals.get(j.orderId) ?? 0;
  const dialogs: string[] = [];
  let firstLogId = 0;

  const rows = async (sql: string, ...params: unknown[]): Promise<Record<string, unknown>[]> =>
    (await getPrisma().$queryRawUnsafe(sql, ...params)) as Record<string, unknown>[];
  const run = (sql: string, ...params: unknown[]): Promise<number> => getPrisma().$executeRawUnsafe(sql, ...params) as Promise<number>;

  // ── 읽기 ──
  /** 이 시험이 낸 주문 — 주문 금액과, 실제로 붙은 품목의 수 · 합계. */
  const orders = async (): Promise<{ odId: string; price: number; items: number; sum: number }[]> =>
    (
      await rows(
        `SELECT CAST(o.od_id AS CHAR) AS od, o.od_cart_price AS price, COUNT(c.ct_id) AS items, COALESCE(SUM(c.io_price), 0) AS total
           FROM g5_shop_order o LEFT JOIN g5_shop_cart c ON c.od_id = o.od_id WHERE o.od_name = ? GROUP BY o.od_id, o.od_cart_price`,
        BUYER,
      )
    ).map((row) => ({ odId: String(row.od), price: Number(row.price), items: Number(row.items), sum: Number(row.total) }));
  const cartLine = async (j: SmtJourney): Promise<CartLine | null> => {
    const [row] = await rows(
      `SELECT ct_id, CAST(od_id AS CHAR) AS bucket, ct_status, io_price FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`,
      SMT_ANCHOR_ITEM,
      `smt-${String(j.orderRowId)}`,
    );
    return row === undefined ? null : { ctId: Number(row.ct_id), bucket: String(row.bucket), status: String(row.ct_status), price: Number(row.io_price) };
  };
  const smtOrder = async (j: SmtJourney) =>
    (await getPrisma().spSmtOrder.findUnique({
      where: { orderId: j.orderId },
      select: { ctId: true, orderedQuoteId: true, latestQuoteId: true, quoteCount: true },
    })) as { ctId: number | null; orderedQuoteId: bigint | null; latestQuoteId: bigint | null; quoteCount: number };
  const review = async (j: SmtJourney): Promise<{ status: string; total: number }> => {
    const row = (await getPrisma().spSmtReview.findUnique({ where: { quoteRefId: j.quoteRowId }, select: { status: true, total: true } })) as { status: string; total: unknown };
    return { status: row.status, total: Number(row.total) };
  };
  /** 영카트가 이 고객의 주문을 멈춘 까닭 — 마지막 기록. */
  const stopReason = async (): Promise<string> => {
    const [row] = await rows(`SELECT ol_msg FROM g5_shop_order_post_log WHERE mb_id = ? AND ol_code = 'error' AND log_id > ? ORDER BY log_id DESC LIMIT 1`, a.owner, firstLogId);
    return String(row?.ol_msg ?? '');
  };

  // ── 하기 ──
  /** 고객의 진짜 로그인 토큰(장바구니 번호 포함) — 주문을 처리하는 동안에는 받을 수 없다(PHP 가 세션을 쥐고 있다). */
  const memberToken = async (): Promise<string> => {
    const { token } = (await customer.page.evaluate(async () => (await (await fetch('/spcb/api/me', { credentials: 'include' })).json()) as { token?: string })) as { token?: string };
    if (typeof token !== 'string') throw new Error('고객 로그인 토큰을 받지 못했습니다');
    return token;
  };
  const placeWith = (token: string, picked: readonly SmtJourney[]): Promise<ApiResult> => api(token, 'POST', '/api/smt/orders/order', { orderIds: picked.map((j) => j.orderId) });
  const place = async (picked: readonly SmtJourney[]): Promise<ApiResult> => placeWith(await memberToken(), picked);
  const unconfirm = (j: SmtJourney): Promise<ApiResult> => saveSmtReview(j, false);
  /** 앞 경우의 주문 · 카트 줄을 지우고 두 의뢰를 다시 확정한다. */
  const reset = async (): Promise<void> => {
    for (const { odId } of await orders()) await deleteOrderHard(odId);
    for (const j of [a, b]) {
      await run(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, SMT_ANCHOR_ITEM, `smt-${String(j.orderRowId)}`);
      await getPrisma().spSmtOrder.update({ where: { orderId: j.orderId }, data: { ctId: null, orderedQuoteId: null } });
      totals.set(j.orderId, await confirmSmtReview(j));
    }
    dialogs.length = 0;
  };
  /** 의뢰를 담고 주문서를 채운다 — 아직 내지 않는다. 담긴 장바구니 번호를 준다. */
  const toForm = async (picked: readonly SmtJourney[], method = '무통장'): Promise<string> => {
    const { page } = customer;
    const placed = await place(picked);
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);
    await page.goto(`/shop/orderform.php?_t=${String(Date.now())}`);
    await page.locator('#sod_list').waitFor();
    await fillShopOrderForm(page, BUYER);
    await page.evaluate((value) => {
      for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="od_settle_case"]')) radio.checked = radio.value === value;
    }, method);
    return (await cartLine(picked[0] ?? a))?.bucket ?? '';
  };
  /** 주문서를 낸다 — 결제창에서 인증을 마치고 돌아온 때처럼, 화면의 검사를 거치지 않고 바로 낸다. */
  const submit = (): Promise<void> =>
    customer.page.evaluate(() => {
      const form = document.forms.namedItem('forderform');
      if (form !== null) HTMLFormElement.prototype.submit.call(form);
    });
  const arriveAt = (path: string): Promise<void> => customer.page.waitForURL((url) => url.pathname.includes(path), { timeout: 20_000 });

  /** 그 문장에서 멈춰 있는 DB 연결의 번호 — 나타날 때까지 기다린다. */
  const threadAt = async (like: string): Promise<number> => {
    for (let tries = 0; tries < 300; tries += 1) {
      const [row] = await rows(`SELECT ID AS id FROM information_schema.PROCESSLIST WHERE ID <> CONNECTION_ID() AND INFO LIKE ?`, like);
      if (row !== undefined) return Number(row.id);
      await sleep(40);
    }
    throw new Error(`「${like}」에서 기다리는 연결이 없습니다`);
  };
  /** 주문서를 내고, PHP 가 금액 검사를 마치고 주문을 저장하려는 순간에 세워 둔 채 일한다. 끝나면 PHP 가 이어서 간다. */
  const whileProcessing = async (work: () => Promise<void>): Promise<void> => {
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date()).replaceAll('-', '');
    await getPrisma().$transaction(
      async (tx: ReturnType<typeof getPrisma>) => {
        await tx.$queryRawUnsafe(`SELECT od_id FROM g5_shop_order WHERE od_id >= ? FOR UPDATE`, BigInt(`${today}00000000`));
        await submit();
        await threadAt('insert%g5_shop_order%');
        await work();
      },
      { timeout: 40_000, isolationLevel: 'RepeatableRead' },
    );
  };
  /** 그 행을 잠가 두고 일을 시작한다 — 그 행에 닿은 연결(like)이 나타나면 meanwhile 을 하고 놓는다. */
  const stoppedAt = async <T>(lock: string, params: unknown[], like: string, start: () => Promise<T>, meanwhile: (thread: number) => Promise<void>): Promise<T> => {
    const box: { working: Promise<T> | null } = { working: null };
    await getPrisma().$transaction(
      async (tx: ReturnType<typeof getPrisma>) => {
        await tx.$queryRawUnsafe(lock, ...params);
        box.working = start();
        await meanwhile(await threadAt(like));
      },
      { timeout: 30_000 },
    );
    if (box.working === null) throw new Error('시작하지 못했습니다');
    return box.working;
  };
  const kill = async (thread: number): Promise<void> => {
    await run(`KILL ${String(thread)}`);
  };

  beforeAll(async () => {
    customer = await newPhpSession(requireCustomerCreds());
    customer.page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });
    firstLogId = Number((await rows(`SELECT COALESCE(MAX(log_id), 0) AS id FROM g5_shop_order_post_log`))[0]?.id ?? 0);
    a = await openSmtJourney({ tag: RUN_TAG, key: 'PAY-A', title: `E2E-결제A-${RUN_TAG}`, processes: ['pcb', 'smt'] });
    b = await openSmtJourney({ tag: RUN_TAG, key: 'PAY-B', title: `E2E-결제B-${RUN_TAG}`, processes: ['smt'] });
    await Promise.all([receiveSmtQuote(a), receiveSmtQuote(b)]);
    await priceSmtPcbPart(a.A(), a.orderId);
  });

  afterAll(async () => {
    const left: Record<string, unknown>[] = [];
    try {
      for (const { odId } of await orders()) await deleteOrderHard(odId);
      for (const j of [a, b]) if (j !== undefined) left.push({ ...(await cleanupSmtJourney(j)) });
      await run(`DELETE FROM g5_shop_order_post_log WHERE mb_id = ? AND log_id > ?`, a.owner, firstLogId);
    } finally {
      await customer?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
    for (const residue of left) for (const [name, count] of Object.entries(residue)) expect(count, `남은 ${name}`).toBe(0);
  });

  test('① 결제창이 열린 동안 확정을 풀면 — 돌아와 낸 주문은 승인 전에 멈춘다', async () => {
    const { page } = customer;
    // 카드가 켜져 있으면 카드로 낸다 — 결제 승인(PG)보다 금액 검사가 먼저인지까지 본다.
    for (const picked of [[a], [a, b]]) {
      await reset();
      await toForm(picked);
      const card = (await page.locator('input[name="od_settle_case"][value="신용카드"]').count()) > 0;
      if (card) {
        await page.evaluate(() => {
          for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="od_settle_case"]')) radio.checked = radio.value === '신용카드';
        });
      }
      expect((await unconfirm(a)).status).toBe(200);
      expect(await cartLine(a), '확정을 풀면 담긴 줄도 빠진다').toBeNull();
      await Promise.all([page.waitForURL(/orderformupdate|cart\.php/), submit()]);
      await expect.poll(stopReason, { message: `${card ? '카드' : '무통장'} · ${String(picked.length)}건` }).toMatch(picked.length === 1 ? /장바구니가 비어/ : /Error/);
      expect(await orders()).toEqual([]);
      if (picked.length > 1) expect(await cartLine(b)).toMatchObject({ status: '쇼핑', price: totalOf(b) });
    }
  });

  test('② PHP 가 주문을 처리하는 동안 — 확정 · 담기 · 삭제 · 새 견적이 끼어들지 못한다', async () => {
    // ㉮ 처리가 길어진다 — 3초 기다렸다가 까닭을 말한다. 주문은 고객이 본 금액과 품목 그대로 된다.
    await reset();
    let bucket = await toForm([a]);
    const otherTab = await memberToken(); // 다른 탭의 견적관리 화면이 이미 받아 둔 토큰
    await whileProcessing(async () => {
      const from = Date.now();
      const [drafted, placed, removed] = await Promise.all([
        unconfirm(a),
        placeWith(otherTab, [b]),
        api(a.A(), 'POST', '/api/admin/smt/orders/delete', { ids: [Number(a.orderRowId)] }),
      ]);
      expect(refusal(drafted)).toEqual([409, 'ORDER_PAYING']);
      expect(refusal(placed)).toEqual([409, 'ORDER_PAYING']);
      expect(removed.json).toMatchObject({ data: { deletedCount: 0, skipped: [{ id: Number(a.orderRowId), reason: 'ordered' }] } });
      expect(Date.now() - from).toBeGreaterThan(2_800);
    });
    await arriveAt('orderinquiryview');
    expect(await orders()).toEqual([expect.objectContaining({ price: totalOf(a), items: 1, sum: totalOf(a) })]);
    expect(await review(a)).toEqual({ status: 'confirmed', total: totalOf(a) });
    expect(await cartLine(b)).toBeNull();
    expect((await rows(`SELECT IS_FREE_LOCK(?) AS free`, `sp-order:${bucket}`))[0]?.free, '처리가 끝나면 놓는다').toSatisfy((free) => Number(free) === 1);

    // ㉯ 기다리는 사이에 끝났다 — 주문된 의뢰로 답한다. 파일까지 올려 둔 새 견적도 받지 않는다.
    await reset();
    await toForm([a]);
    const { quoteCount, latestQuoteId } = await smtOrder(a);
    const late: { fresh: Promise<ApiResult>; drafted: Promise<ApiResult> }[] = [];
    await whileProcessing(async () => {
      const fresh = sendSmtQuote(a);
      await threadAt('SELECT GET_LOCK%');
      late.push({ fresh, drafted: unconfirm(a) });
      await sleep(700);
    });
    await arriveAt('orderinquiryview');
    expect(refusal(await (late[0]?.drafted ?? unconfirm(a)))).toEqual([409, 'ORDER_LOCKED']);
    expect(refusal(await (late[0]?.fresh ?? sendSmtQuote(a)))).toEqual([409, 'ORDER_LOCKED']);
    expect(await smtOrder(a)).toMatchObject({ quoteCount, latestQuoteId, orderedQuoteId: latestQuoteId });
    expect(await orders()).toEqual([expect.objectContaining({ price: totalOf(a), items: 1, sum: totalOf(a) })]);

    // ㉰ PHP 가 처리하다 죽었다 — 표시도 함께 사라져 담당자가 기다리지 않는다. 주문은 생기지 않는다.
    await reset();
    bucket = await toForm([a]);
    await whileProcessing(async () => {
      const holder = async (): Promise<number> => Number((await rows(`SELECT IS_USED_LOCK(?) AS id`, `sp-order:${bucket}`))[0]?.id ?? 0);
      const php = await holder();
      expect(php, '처리하는 동안 그 장바구니를 맡는다').toBeGreaterThan(0);
      await kill(php);
      await expect.poll(holder).toBe(0);
      expect((await unconfirm(a)).status).toBe(200);
    });
    expect(await orders()).toEqual([]);
    expect(await cartLine(a)).toBeNull();
  });

  test('③ 그래도 처리하는 사이에 카트 줄이 빠지면 — 주문을 접고, 남은 줄로 다시 주문할 수 있다', async () => {
    for (const picked of [[b], [a, b]]) {
      await reset();
      const bucket = await toForm(picked);
      // 이 표시를 모르는 길 — b 의 줄을 직접 지운다.
      await whileProcessing(async () => {
        expect(await run(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ? AND ct_status = '쇼핑'`, SMT_ANCHOR_ITEM, `smt-${String(b.orderRowId)}`)).toBe(1);
      });
      await arriveAt('/shop/cart.php');
      expect(dialogs.join('\n')).toContain('장바구니가 바뀌어 주문을 마치지 못했습니다');
      expect(dialogs.join('\n'), '결제한 돈이 없으니 취소를 말하지 않는다').not.toContain('자동으로 취소');
      expect(await stopReason()).toMatch(picked.length === 1 ? /품목 합계 0원\(0건\)/ : /품목 합계 [\d,]+원\(1건\)/);
      expect(await orders()).toEqual([]);
      expect(await cartLine(a)).toEqual(picked.length === 1 ? null : expect.objectContaining({ bucket, status: '쇼핑', price: totalOf(a) }));
    }
    // 접힌 뒤 — 남은 a 를 그대로 다시 주문한다.
    await toForm([a]);
    await submit();
    await arriveAt('orderinquiryview');
    expect(await orders()).toEqual([expect.objectContaining({ price: totalOf(a), items: 1, sum: totalOf(a) })]);
  });

  test('④ 담당자가 확정을 고치는 사이 고객이 담으면 — 담긴 금액은 고친 금액이다', async () => {
    const REVIEW_ROW = 'SELECT id FROM sp_smt_review WHERE quoteRefId = ? FOR UPDATE';
    const overlap = async (change: () => Promise<ApiResult>): Promise<{ changed: number; placed: ApiResult }> => {
      await reset();
      const box: { placed: Promise<ApiResult> | null } = { placed: null };
      // 확정을 저장하는 문장에서 세워 두고 담는다 — 의뢰가 잠겨 있어 담기가 기다린다.
      const changed = await stoppedAt(REVIEW_ROW, [a.quoteRowId], '%sp_smt_review%', change, async () => {
        box.placed = place([a]);
        await threadAt('%FROM sp_smt_order WHERE%FOR UPDATE%');
        await sleep(200);
        expect(await cartLine(a), '확정이 끝나기 전에 담겼다').toBeNull();
      });
      return { changed: changed.status, placed: await (box.placed ?? place([a])) };
    };
    const dearer = await overlap(() => saveSmtReview(a, true, { blockAmounts: { SHIPPING: 14_504 } }));
    expect([dearer.changed, dearer.placed.status]).toEqual([200, 200]);
    const now = await review(a);
    expect(now).toMatchObject({ status: 'confirmed' });
    expect(now.total).toBeGreaterThan(totalOf(a));
    expect(await cartLine(a)).toMatchObject({ status: '쇼핑', price: now.total });

    const drafted = await overlap(() => unconfirm(a));
    expect(drafted.changed).toBe(200);
    expect(drafted.placed.json).toEqual({ result: false, error: 'NO_ORDERABLE_ITEMS', failed: [{ orderId: a.orderId, error: 'NOT_CONFIRMED' }] });
    expect(await cartLine(a)).toBeNull();
  });

  test('⑤ 저장하다 연결이 끊기면 — 바꾸기 전 그대로다', async () => {
    const OPTION_ROW = 'SELECT io_no FROM g5_shop_item_option WHERE it_id = ? AND io_id = ? FOR UPDATE';
    const option = [SMT_ANCHOR_ITEM, `smt-${String(a.orderRowId)}`];
    const DELETE_OPTION = 'DELETE FROM g5_shop_item_option%';

    // ㉮ 담긴 의뢰의 확정 풀기 — 확정을 바꾸고 카트 줄까지 지운 뒤에 끊는다.
    await reset();
    expect((await place([a])).status).toBe(200);
    const before = { review: await review(a), line: await cartLine(a), order: await smtOrder(a) };
    expect((await stoppedAt(OPTION_ROW, option, DELETE_OPTION, () => unconfirm(a), kill)).status).toBe(500);
    expect({ review: await review(a), line: await cartLine(a), order: await smtOrder(a) }).toEqual(before);

    // ㉯ 새 견적 받기 — 견적을 저장하고 카트 줄까지 지운 뒤에 끊는다. 보내는 쪽은 다시 보내면 된다.
    const broken = await stoppedAt(OPTION_ROW, option, DELETE_OPTION, () => sendSmtQuote(a), kill);
    expect(broken.status).toBeGreaterThanOrEqual(500);
    expect({ review: await review(a), line: await cartLine(a), order: await smtOrder(a) }).toEqual(before);

    // ㉰ PCB 진행 건 다시 만들기 — 파트를 새 건으로 옮기고 보낸 견적을 풀려는 순간에 끊는다.
    const layered = (envelope: { header: { user_edits: { pcb_spec_inputs: Record<string, unknown> } } }): void => {
      envelope.header.user_edits.pcb_spec_inputs.layers = '6';
    };
    await receiveSmtQuote(a, layered);
    expect((await unconfirm(a)).status).toBe(200);
    // 보낸 견적이 있는 것으로 둔다 — 다시 만들기는 그것을 함께 푼다.
    await getPrisma().spSmtReview.update({ where: { quoteRefId: a.quoteRowId }, data: { status: 'confirmed' } });
    const old = (await smtPartRefs(a.orderId)).get('pcb');
    const detail = (await api(a.A(), 'GET', `/api/admin/smt/quotes/${String(a.quoteRowId)}`)).json as { data: { parts: { kind: string; refId: number; quoteRowId: number; stale: boolean }[] } };
    const seen = detail.data.parts.find((part) => part.kind === 'pcb');
    expect(seen).toMatchObject({ refId: Number(old), stale: true });
    const cases = (): Promise<number> => getPrisma().spOrderSpec.count({ where: { mbId: null, projectName: `[SMT] ${a.title}` } }) as Promise<number>;
    const recreate = (): Promise<ApiResult> =>
      api(a.A(), 'POST', `/api/admin/smt/orders/${String(a.orderRowId)}/parts`, { kind: 'pcb', recreate: true, seen: { refId: seen?.refId, quoteRowId: seen?.quoteRowId } });
    const failed = await stoppedAt('SELECT id FROM sp_smt_review WHERE quoteRefId = ? FOR UPDATE', [a.quoteRowId], '%sp_smt_review%', recreate, kill);
    expect(failed.status).toBe(500);
    expect((await smtPartRefs(a.orderId)).get('pcb'), '옛 진행 건에 이어진 채다').toBe(old);
    expect(await cases(), '새로 만든 것은 지웠고 옛것은 있다').toBe(1);
    expect((await review(a)).status).toBe('confirmed');
    // 다시 누르면 된다.
    expect((await recreate()).status).toBe(200);
    expect((await smtPartRefs(a.orderId)).get('pcb')).not.toBe(old);
    expect(await cases()).toBe(1);
    expect((await review(a)).status).toBe('draft');
    await priceSmtPcbPart(a.A(), a.orderId);
  });

  test('⑥ 주문된 의뢰는 주문한 견적을 보인다 — 마지막 견적이 달라도', async () => {
    await reset();
    await toForm([a]);
    await submit();
    await arriveAt('orderinquiryview');
    const paid = (await getPrisma().spSmtQuote.findUnique({ where: { id: a.quoteRowId }, select: { quoteId: true } })) as { quoteId: string };
    const other = (await getPrisma().spSmtQuote.findFirst({ where: { orderId: a.orderId, id: { not: a.quoteRowId } }, select: { id: true } })) as { id: bigint };
    const { latestQuoteId } = await smtOrder(a);
    // 전에 이 결함으로 생긴 자료처럼 — 마지막 견적이 주문한 견적이 아니다.
    await getPrisma().spSmtOrder.update({ where: { orderId: a.orderId }, data: { latestQuoteId: other.id } });
    try {
      const mine = (await api(a.C(), 'GET', '/api/smt/orders?pageSize=100')).json as { data: { items: { orderId: string }[] } };
      expect(mine.data.items.find((item) => item.orderId === a.orderId)).toMatchObject({ quoteId: paid.quoteId, reviewStatus: 'confirmed', confirmedTotal: totalOf(a), orderState: 'ordered' });
      const token = signSmartsmtToken(a.secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
      const read = await fetch(`${API_URL}/api/smartsmt/orders/${encodeURIComponent(a.orderId)}?owner=${encodeURIComponent(a.owner)}`, { headers: { authorization: `Bearer ${token}` } });
      const { data } = (await read.json()) as { data: { quote_id: string; review_status: string; confirmed_envelope: unknown } };
      expect(data).toMatchObject({ quote_id: paid.quoteId, review_status: 'CONFIRMED', confirmed_envelope: { review_status: 'CONFIRMED' } });
    } finally {
      await getPrisma().spSmtOrder.update({ where: { orderId: a.orderId }, data: { latestQuoteId } });
    }
  });

  test('⑦ 결제를 처리하는 중이라 거절된 까닭이 화면에 보인다', async () => {
    const NOTE = '결제하는 사이 고친 안내 글';
    await reset();
    expect((await place([a])).status).toBe(200);
    const name = `sp-order:${(await cartLine(a))?.bucket ?? ''}`;
    const admin = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
    try {
      const { page } = admin;
      await gotoApp(page, `/admin/smt/quotes/${String(a.quoteRowId)}`);
      await page.getByTestId('smt-panel-sheet').click();
      await page.locator('#smt-review-note').fill(NOTE);
      await getPrisma().$transaction(
        async (tx: ReturnType<typeof getPrisma>) => {
          // 영카트가 주문을 처리하는 중인 것처럼 그 장바구니를 맡아 둔다. 되돌려도 풀리지 않으므로 반드시 놓는다.
          await tx.$queryRawUnsafe(`SELECT GET_LOCK(?, 5) AS held`, name);
          try {
            await page.getByTestId('smt-review-save').click();
            await page.getByRole('alert').filter({ hasText: '고객이 결제를 진행하고 있습니다' }).first().waitFor();
            expect(await review(a)).toMatchObject({ status: 'confirmed' });

            const shop = customer.page;
            await shop.goto(`/shop/quotes?_t=${String(Date.now())}`);
            const row = shop.locator('#sp-quotes-rows li[data-type="smt"]').filter({ has: shop.locator(`input.sp-smt__check[value="${b.orderId}"]`) });
            await row.waitFor();
            await row.locator('label[for^="sp-smt-check-"]').click();
            await shop.locator('.js-sp-quotes-direct:visible').first().click();
            await expect.poll(() => dialogs.join('\n'), { timeout: 10_000 }).toContain('지금 결제를 처리하고 있습니다');
            expect(await cartLine(b)).toBeNull();
          } finally {
            await tx.$executeRawUnsafe(`DO RELEASE_LOCK(?)`, name);
          }
        },
        { timeout: 40_000 },
      );
      expect(await page.locator('#smt-review-note').inputValue()).toBe(NOTE);
      await page.getByTestId('smt-review-save').click();
      await expect.poll(async () => (await review(a)).status).toBe('draft');
      expect(await cartLine(a)).toBeNull();
    } finally {
      await admin.close();
    }
  });
});
