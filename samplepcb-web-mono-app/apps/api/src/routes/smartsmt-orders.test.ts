import { Readable } from 'node:stream';
import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import auth from '../plugins/auth';
import { openFromFileServer } from '../lib/file-server';
import { holdCarts, selectCartRows } from '../lib/g5-db';
import type * as G5Db from '../lib/g5-db';
import { listSmtOrdersOf, loadSmtOrderForCart, loadSmtOrderOf, requestSmtOrder } from '../lib/smartsmt-orders';
import type * as SmartsmtOrders from '../lib/smartsmt-orders';
import type { SmtOrderDetail, SmtOrderRow } from '../lib/smartsmt-orders';
import { recentSmtConfirmTold, resetSmtConfirmTold } from '../lib/smartsmt-confirm';
import { loadSmtCarts, loadSmtShopLinks, orderSmtOrder } from '../lib/smartsmt-shop-order';
import type * as SmartsmtShopOrder from '../lib/smartsmt-shop-order';
import { smtQuoteMatchesTracks } from '../lib/smartsmt-pricing';
import type { SmtShopLink } from '../lib/smartsmt-shop-order';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../lib/smartsmt-token';
import { smartsmtOrderRoutes } from './smartsmt-orders';
import { smtOrderRoutes } from './smt-orders';

// 의뢰 읽기 주소 — SmartSMT 서버용(/api/smartsmt/orders…)과 고객용(/api/smt/orders). 조회 · 카트는 흉내로 바꾼다.
vi.mock('../lib/prisma', () => ({ prisma: {} }));
vi.mock('../lib/file-server', () => ({ openFromFileServer: vi.fn(), uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
vi.mock('../lib/g5-db', async (original) => ({ ...(await original<typeof G5Db>()), selectCartRows: vi.fn(), holdCarts: vi.fn() }));
vi.mock('../lib/smartsmt-orders', async (original) => ({
  ...(await original<typeof SmartsmtOrders>()),
  listSmtOrdersOf: vi.fn(),
  loadSmtOrderOf: vi.fn(),
  loadSmtOrderForCart: vi.fn(),
  requestSmtOrder: vi.fn(),
}));
// 보낸 견적의 금액이 지금 트랙의 확정가와 같은가(docs §13.8) — 판정은 lib/smartsmt-pricing.test.ts 가 본다.
vi.mock('../lib/smartsmt-pricing', () => ({ smtQuoteMatchesTracks: vi.fn() }));
vi.mock('../lib/smartsmt-shop-order', async (original) => ({
  ...(await original<typeof SmartsmtShopOrder>()),
  loadSmtShopLinks: vi.fn(),
  loadSmtCarts: vi.fn(),
  orderSmtOrder: vi.fn(),
}));

const list = vi.mocked(listSmtOrdersOf);
const load = vi.mocked(loadSmtOrderOf);
const loadForCart = vi.mocked(loadSmtOrderForCart);
const requestOrder = vi.mocked(requestSmtOrder);
const shopLinks = vi.mocked(loadSmtShopLinks);
const placeOrder = vi.mocked(orderSmtOrder);
const matchesTracks = vi.mocked(smtQuoteMatchesTracks);
const selectRows = vi.mocked(selectCartRows);
const hold = vi.mocked(holdCarts);
const cartsOf = vi.mocked(loadSmtCarts);
const download = vi.mocked(openFromFileServer);
const SECRET = 'orders-test-secret-0123456789abcdefghijklmnopqrstu';
const JWT_SECRET = 'orders-test-jwt-secret-0123456789abcdefghijklmnop';
const app = Fastify();

const row = (over: Partial<SmtOrderRow> = {}): SmtOrderRow => ({
  rowId: 7n,
  ctId: null,
  orderBlock: 'NOT_CONFIRMED',
  orderId: 'a49af3b5fa9f',
  title: 'MULTI_MAIN_REV0',
  processes: ['pcb', 'parts', 'smt'],
  quoteId: 'Q-KEPT',
  requestedAt: new Date('2026-11-18T15:57:01.000Z'),
  confirmed: false,
  estimatedTotal: 2138950,
  confirmedTotal: null,
  currency: 'KRW',
  orderRequestedAt: null,
  ...over,
});
const detail = (over: Partial<SmtOrderDetail> = {}): SmtOrderDetail => ({
  row: row(),
  envelope: { kind: 'smartsmt.quote', header: { order_id: 'a49af3b5fa9f' }, quote: {} },
  confirmedEnvelope: null,
  confirmedAt: null,
  customerNote: '',
  state: null,
  files: [{ part: 'cpl', name: 'Pick Place 좌표.csv', bytes: 5, sha256: 'c'.repeat(64), pathToken: 'secret-path-token' }],
  ...over,
});

beforeAll(async () => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  await app.register(sensible);
  await app.register(auth);
  await app.register(smartsmtOrderRoutes, { prefix: '/api' });
  await app.register(smtOrderRoutes, { prefix: '/api' });
  await app.ready();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  vi.stubEnv('SMARTSMT_SHARED_SECRET', SECRET);
  vi.stubEnv('SMARTSMT_BASE_URL', 'https://smteyes.samplepcb.co.kr');
  vi.stubEnv('SMARTSMT_OPEN_URL_TEMPLATE', '');
  list.mockResolvedValue({ total: 0, items: [] });
  load.mockResolvedValue(null);
  loadForCart.mockResolvedValue(null);
  requestOrder.mockResolvedValue({ ok: false, error: 'NOT_FOUND' });
  resetSmtConfirmTold();
  shopLinks.mockResolvedValue(new Map());
  selectRows.mockResolvedValue(undefined);
  // 장바구니 맡기(§29.10)는 lib/g5-db-cart-lock.test.ts 가 본다 — 기본은 바로 맡는다.
  hold.mockImplementation(async (_carts, _wait, work) => ({ held: true, value: await work() }));
  cartsOf.mockResolvedValue([]);
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

/** SmartSMT 서버처럼 부른다 — 기본은 올바른 토큰(iss=smartsmt, aud=samplepcb). */
const peer = (url: string, token: string | null = signSmartsmtToken(SECRET, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF }), headers: Record<string, string> = {}) =>
  app.inject({ method: 'GET', url: `/api${url}`, headers: token === null ? {} : { authorization: `Bearer ${token}`, ...headers } });
const reasonOf = (res: { json: () => unknown }): unknown => (res.json() as { detail?: { reason?: unknown } }).detail?.reason;
const shopLink = (ctId: number, state: SmtShopLink['state']): [number, SmtShopLink] => [
  ctId,
  { state, ctId, ctStatus: state === 'cart' ? '쇼핑' : state === 'ordered' ? '주문' : '취소', bucket: '2026120500000001', odId: state === 'cart' ? null : '2026120512345678' },
];

describe('SmartSMT 의뢰 읽기 — 인증', () => {
  const urls = ['/smartsmt/orders?owner=hong123', '/smartsmt/orders/o1?owner=hong123', '/smartsmt/orders/o1/files/bom?owner=hong123'];

  it.each(urls)('%s — 토큰이 없거나 방향이 다르면 401, 아무것도 조회하지 않는다', async (url) => {
    const none = await peer(url, null);
    expect(none.statusCode).toBe(401);
    expect(reasonOf(none)).toBe('NO_TOKEN');
    // 우리가 SmartSMT 를 부를 때 쓰는 토큰(반대 방향)과 로그인 인계 토큰은 통하지 않는다.
    for (const aud of [SMARTSMT_PEER, 'smartsmt-login']) {
      const wrong = await peer(url, signSmartsmtToken(SECRET, { iss: SMARTSMT_SELF, aud }));
      expect(wrong.statusCode).toBe(401);
      expect(reasonOf(wrong)).toBe('WRONG_AUDIENCE');
    }
    const forged = await peer(url, signSmartsmtToken('another-secret-0123456789abcdefghijklmnopqrstuv', { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF }));
    expect(reasonOf(forged)).toBe('BAD_TOKEN');
    expect(list).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it('회원 · 관리자 로그인 토큰으로는 읽을 수 없다', async () => {
    const adminToken = app.jwt.sign({ mbId: 'admin', mbNick: '관리자', level: 10, isAdmin: true }, { expiresIn: '10m' });
    const res = await peer(urls[0] ?? '', adminToken);
    expect(res.statusCode).toBe(401);
    expect(list).not.toHaveBeenCalled();
  });

  it('공유 비밀이 설정되지 않았으면 닫혀 있다 (503)', async () => {
    vi.stubEnv('SMARTSMT_SHARED_SECRET', '');
    const res = await peer(urls[0] ?? '');
    expect(res.statusCode).toBe(503);
    expect(reasonOf(res)).toBe('NOT_CONFIGURED');
  });
});

describe('SmartSMT 의뢰 읽기 — 목록', () => {
  it('owner 가 없으면 400 — 조회하지 않는다', async () => {
    for (const url of ['/smartsmt/orders', '/smartsmt/orders?owner=', '/smartsmt/orders?owner=%20']) {
      const res = await peer(url);
      expect(res.statusCode).toBe(400);
      expect(reasonOf(res)).toBe('INVALID_REQUEST');
    }
    expect((await peer('/smartsmt/orders?owner=hong123&page_size=1000')).statusCode).toBe(400);
    expect(list).not.toHaveBeenCalled();
  });

  it('그 회원의 의뢰를 밑줄 표기로 준다', async () => {
    list.mockResolvedValue({
      total: 2,
      items: [row({ confirmed: true, confirmedTotal: 2171950 }), row({ orderId: 'o2', quoteId: 'Q-2', estimatedTotal: null })],
    });
    const res = await peer('/smartsmt/orders?owner=hong%40example.com&page=2&page_size=5');
    expect(res.statusCode).toBe(200);
    expect(list).toHaveBeenCalledWith('hong@example.com', 2, 5);
    expect(res.json()).toEqual({
      result: true,
      data: {
        total: 2,
        items: [
          {
            order_id: 'a49af3b5fa9f',
            title: 'MULTI_MAIN_REV0',
            processes: ['pcb', 'parts', 'smt'],
            quote_id: 'Q-KEPT',
            requested_at: '2026-11-18T15:57:01.000Z',
            review_status: 'CONFIRMED',
            estimated_total: 2138950,
            confirmed_total: 2171950,
            currency: 'KRW',
            order_requested_at: null,
            order_state: 'NONE',
          },
          expect.objectContaining({ order_id: 'o2', review_status: 'REVIEWING', estimated_total: null, confirmed_total: null }),
        ],
      },
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('주문 요청 시각과 주문 상태를 함께 준다 — 카트를 읽지 못해도 목록은 뜬다(NONE)', async () => {
    const items = [
      row({ orderId: 'asked', ctId: 11, confirmed: true, orderRequestedAt: new Date('2026-12-12T02:00:00.000Z') }),
      row({ orderId: 'ordered', ctId: 12, confirmed: true }),
      row({ orderId: 'canceled', ctId: 13, confirmed: true }),
      row({ orderId: 'gone', ctId: 14 }),
      row({ orderId: 'plain' }),
    ].map((item, index) => ({ ...item, rowId: BigInt(index + 1) }));
    list.mockResolvedValue({ total: 5, items });
    shopLinks.mockResolvedValue(new Map([shopLink(11, 'cart'), shopLink(12, 'ordered'), shopLink(13, 'canceled')]));
    const read = async () =>
      (await peer('/smartsmt/orders?owner=hong123'))
        .json<{ data: { items: { order_id: string; order_requested_at: string | null; order_state: string }[] } }>()
        .data.items.map((item) => [item.order_id, item.order_requested_at, item.order_state]);
    expect(await read()).toEqual([
      ['asked', '2026-12-12T02:00:00.000Z', 'CART'],
      ['ordered', null, 'ORDERED'],
      ['canceled', null, 'CANCELED'],
      ['gone', null, 'NONE'],
      ['plain', null, 'NONE'],
    ]);
    expect(shopLinks).toHaveBeenCalledWith([11, 12, 13, 14]);

    shopLinks.mockRejectedValue(new Error('g5 down'));
    expect((await read()).map((item) => item[2])).toEqual(['NONE', 'NONE', 'NONE', 'NONE', 'NONE']);
  });

  it('쪽 · 쪽 크기를 주지 않으면 1쪽 · 20건', async () => {
    await peer('/smartsmt/orders?owner=hong123');
    expect(list).toHaveBeenCalledWith('hong123', 1, 20);
  });
});

describe('SmartSMT 의뢰 읽기 — 한 건 · 파일', () => {
  it('없는 의뢰 · 남의 의뢰는 똑같이 404 다', async () => {
    const res = await peer('/smartsmt/orders/o1?owner=someone-else');
    expect(res.statusCode).toBe(404);
    expect(reasonOf(res)).toBe('NOT_FOUND');
    expect(load).toHaveBeenCalledWith('someone-else', 'o1');
    expect((await peer('/smartsmt/orders/o1')).statusCode).toBe(400);
  });

  it('확정 전 — 받은 견적서 · 작업 상태 · 파일 목록을 준다 (파일서버 토큰은 싣지 않는다)', async () => {
    load.mockResolvedValue(detail({ state: { step: 'order' } }));
    const res = await peer('/smartsmt/orders/a49af3b5fa9f?owner=hong123');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      result: true,
      data: {
        order_id: 'a49af3b5fa9f',
        title: 'MULTI_MAIN_REV0',
        quote_id: 'Q-KEPT',
        requested_at: '2026-11-18T15:57:01.000Z',
        review_status: 'REVIEWING',
        confirmed_at: null,
        customer_note: '',
        envelope: { kind: 'smartsmt.quote', header: { order_id: 'a49af3b5fa9f' }, quote: {} },
        confirmed_envelope: null,
        state: { step: 'order' },
        files: [{ part: 'cpl', name: 'Pick Place 좌표.csv', bytes: 5, sha256: 'c'.repeat(64) }],
        order_requested_at: null,
        order_state: 'NONE',
      },
    });
    expect(res.body).not.toContain('secret-path-token');
  });

  it('확정 — 확정 금액을 채운 견적서와 안내 글을 함께 준다', async () => {
    load.mockResolvedValue(
      detail({
        row: row({ confirmed: true, confirmedTotal: 314116 }),
        confirmedEnvelope: { review_status: 'CONFIRMED', quote: { integrated: { totals: { total: 314116 } } } },
        confirmedAt: new Date('2026-11-19T01:30:00.000Z'),
        customerNote: '배송비를 반영했습니다.',
      }),
    );
    const data = (await peer('/smartsmt/orders/a49af3b5fa9f?owner=hong123')).json<{ data: Record<string, unknown> }>().data;
    expect(data).toMatchObject({
      review_status: 'CONFIRMED',
      confirmed_at: '2026-11-19T01:30:00.000Z',
      customer_note: '배송비를 반영했습니다.',
      confirmed_envelope: { review_status: 'CONFIRMED', quote: { integrated: { totals: { total: 314116 } } } },
      state: null,
      order_requested_at: null,
      order_state: 'NONE',
    });
  });

  it('알려 준 확정을 적어 둔다 — 곧 올 견적이 그것을 알고 보낸 것인지 수신이 가린다(§33.1)', async () => {
    const confirmedAt = new Date('2026-12-28T05:49:32.456Z');
    // 내주지 않은 의뢰(없음 · 남의 것 · 인증 실패)와 목록은 알려 준 것이 아니다.
    await peer('/smartsmt/orders/a49af3b5fa9f?owner=someone-else');
    list.mockResolvedValue({ total: 1, items: [row({ confirmed: true })] });
    await peer('/smartsmt/orders?owner=hong123');
    load.mockResolvedValue(detail({ row: row({ confirmed: true }), confirmedAt }));
    await peer('/smartsmt/orders/a49af3b5fa9f?owner=hong123', null);
    // 우리 되받기 도구도 같은 주소를 읽지만 견적을 보내려는 것이 아니다.
    expect((await peer('/smartsmt/orders/a49af3b5fa9f?owner=hong123', undefined, { 'x-samplepcb-replay': '1' })).statusCode).toBe(200);
    expect(recentSmtConfirmTold('a49af3b5fa9f')).toBeNull();

    await peer('/smartsmt/orders/a49af3b5fa9f?owner=hong123');
    expect(recentSmtConfirmTold('a49af3b5fa9f')).toEqual({ confirmedAt });
    load.mockResolvedValue(detail());
    await peer('/smartsmt/orders/a49af3b5fa9f?owner=hong123');
    expect(recentSmtConfirmTold('a49af3b5fa9f')).toEqual({ confirmedAt: null });
  });

  it('주문 요청을 받은 의뢰 · 주문된 의뢰 — 요청 시각과 주문 상태를 준다', async () => {
    load.mockResolvedValue(detail({ row: row({ ctId: 11, confirmed: true, orderRequestedAt: new Date('2026-12-12T02:00:00.000Z') }) }));
    shopLinks.mockResolvedValue(new Map([shopLink(11, 'ordered')]));
    const data = (await peer('/smartsmt/orders/a49af3b5fa9f?owner=hong123')).json<{ data: Record<string, unknown> }>().data;
    expect(data).toMatchObject({ review_status: 'CONFIRMED', order_requested_at: '2026-12-12T02:00:00.000Z', order_state: 'ORDERED' });
    expect(shopLinks).toHaveBeenCalledWith([11]);
  });

  it('원본 파일을 파일서버를 거쳐 그대로 준다', async () => {
    load.mockResolvedValue(detail());
    download.mockResolvedValue({ stream: Readable.from([Buffer.from('X,Y\n1')]), contentType: 'text/csv' });
    const res = await peer('/smartsmt/orders/a49af3b5fa9f/files/cpl?owner=hong123');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('Pick Place 좌표.csv')}`);
    expect(res.body).toBe('X,Y\n1');
    expect(download).toHaveBeenCalledWith('secret-path-token');
  });

  it('없는 파트 · 남의 의뢰 · 파일서버에 없는 파일은 404 — 남의 의뢰는 파일서버를 부르지 않는다', async () => {
    load.mockResolvedValue(detail());
    expect((await peer('/smartsmt/orders/a49af3b5fa9f/files/bom?owner=hong123')).statusCode).toBe(404);
    load.mockResolvedValue(null);
    expect((await peer('/smartsmt/orders/a49af3b5fa9f/files/cpl?owner=someone-else')).statusCode).toBe(404);
    expect(download).not.toHaveBeenCalled();
    load.mockResolvedValue(detail());
    download.mockResolvedValue(null);
    const gone = await peer('/smartsmt/orders/a49af3b5fa9f/files/cpl?owner=hong123');
    expect(gone.statusCode).toBe(404);
    expect(reasonOf(gone)).toBe('NOT_FOUND');
  });
});

describe('SmartSMT 주문 요청 — POST /api/smartsmt/orders/:orderId/order-request (§14.3)', () => {
  const CONFIRMED_AT = '2026-12-12T01:30:00.000Z';
  const body = (over: Record<string, unknown> = {}) => ({
    order_id: 'a49af3b5fa9f',
    quote_id: 'Q-KEPT',
    confirmed_at: CONFIRMED_AT,
    send_stage: 'ORDER_REQUESTED',
    customer_confirm: { mb_id: 'hong123', at: '2026-12-12T02:00:00.000Z' },
    ...over,
  });
  const post = (
    payload: unknown,
    orderId = 'a49af3b5fa9f',
    token: string | null = signSmartsmtToken(SECRET, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF }),
  ) =>
    app.inject({
      method: 'POST',
      url: `/api/smartsmt/orders/${orderId}/order-request`,
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      payload: payload as Record<string, unknown>,
    });

  it('토큰이 없거나 방향이 다르면 401 — 아무것도 적지 않는다', async () => {
    const none = await post(body(), 'a49af3b5fa9f', null);
    expect(none.statusCode).toBe(401);
    expect(reasonOf(none)).toBe('NO_TOKEN');
    const wrong = await post(body(), 'a49af3b5fa9f', signSmartsmtToken(SECRET, { iss: SMARTSMT_SELF, aud: SMARTSMT_PEER }));
    expect(reasonOf(wrong)).toBe('WRONG_AUDIENCE');
    expect(requestOrder).not.toHaveBeenCalled();
  });

  it('받았다 — 본문의 회원 · 견적번호 · 확정 시각으로 적고, 받은 시각을 돌려준다', async () => {
    requestOrder.mockResolvedValue({ ok: true, orderId: 'a49af3b5fa9f', quoteId: 'Q-KEPT', requestedAt: new Date('2026-12-12T02:00:05.000Z'), duplicate: false });
    const res = await post(body());
    expect(res.statusCode).toBe(200);
    expect(requestOrder).toHaveBeenCalledWith('hong123', 'a49af3b5fa9f', { quoteId: 'Q-KEPT', confirmedAt: CONFIRMED_AT });
    expect(res.json()).toEqual({
      result: true,
      data: { order_id: 'a49af3b5fa9f', quote_id: 'Q-KEPT', order_requested_at: '2026-12-12T02:00:05.000Z', duplicate: false },
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('같은 확정에 대한 요청을 또 보내면 200 · duplicate — 처음 받은 시각', async () => {
    requestOrder.mockResolvedValue({ ok: true, orderId: 'a49af3b5fa9f', quoteId: 'Q-KEPT', requestedAt: new Date('2026-12-12T02:00:05.000Z'), duplicate: true });
    const res = await post(body({ customer_confirm: { mb_id: 'hong123', at: '2026-12-12T03:00:00.000Z' } }));
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: unknown }>().data).toMatchObject({ order_requested_at: '2026-12-12T02:00:05.000Z', duplicate: true });
  });

  it.each([
    ['NOT_FOUND', 404],
    ['NOT_CONFIRMED', 409],
    ['CONFIRM_CHANGED', 409],
    ['ORDER_LOCKED', 409],
  ] as const)('거절 %s → %i, 견적서 전송과 같은 모양의 본문', async (error, status) => {
    requestOrder.mockResolvedValue({ ok: false, error });
    const res = await post(body());
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ detail: { reason: error, message: expect.any(String) as unknown } });
  });

  it('형식이 틀린 요청은 400 — 적지 않는다', async () => {
    const bad = [
      {},
      body({ send_stage: 'REQUESTED' }),
      body({ quote_id: '' }),
      body({ customer_confirm: { at: '2026-12-12T02:00:00.000Z' } }),
      body({ confirmed_at: 'yesterday' }),
      body({ customer_confirm: { mb_id: 'hong123', at: 'now' } }),
      // 주소와 본문의 주문 번호가 다르다.
      body({ order_id: 'another' }),
    ];
    for (const payload of bad) {
      const res = await post(payload);
      expect(res.statusCode).toBe(400);
      expect(reasonOf(res)).toBe('INVALID_REQUEST');
    }
    expect(requestOrder).not.toHaveBeenCalled();
  });
});

describe('고객 본인의 SMT 의뢰 — GET /api/smt/orders', () => {
  const member = (mbId: string) =>
    ({ authorization: `Bearer ${app.jwt.sign({ mbId, mbNick: mbId, level: 2, isAdmin: false }, { expiresIn: '10m' })}` });

  it('로그인하지 않으면 401 — SmartSMT 토큰으로도 읽을 수 없다', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/smt/orders' })).statusCode).toBe(401);
    const peerToken = signSmartsmtToken(SECRET, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
    expect((await app.inject({ method: 'GET', url: '/api/smt/orders', headers: { authorization: `Bearer ${peerToken}` } })).statusCode).toBe(401);
    expect(list).not.toHaveBeenCalled();
  });

  it('토큰의 회원 아이디로만 찾는다 — 주소로 남의 아이디를 넘겨도 무시한다', async () => {
    list.mockResolvedValue({ total: 1, items: [row({ confirmed: true, confirmedTotal: 314116, orderBlock: null })] });
    const res = await app.inject({ method: 'GET', url: '/api/smt/orders?owner=someone-else&pageSize=10', headers: member('hong123') });
    expect(res.statusCode).toBe(200);
    expect(list).toHaveBeenCalledWith('hong123', 1, 10);
    expect(res.json()).toEqual({
      result: true,
      data: {
        total: 1,
        items: [
          {
            orderId: 'a49af3b5fa9f',
            title: 'MULTI_MAIN_REV0',
            processes: ['pcb', 'parts', 'smt'],
            quoteId: 'Q-KEPT',
            requestedAt: '2026-11-18T15:57:01.000Z',
            reviewStatus: 'confirmed',
            estimatedTotal: 2138950,
            confirmedTotal: 314116,
            currency: 'KRW',
            openUrl: 'https://smteyes.samplepcb.co.kr/open?order=a49af3b5fa9f',
            // 화면 골라 열기(§27.4) — smteyes 의 화면 순서.
            views: [['pcb', 'PCB'], ['parts', 'PART'], ['smt', 'SMT'], ['order', 'Order'], ['quote', '견적서']].map(([view, label]) => ({
              view,
              label,
              url: `https://smteyes.samplepcb.co.kr/open?order=a49af3b5fa9f&view=${String(view)}`,
            })),
            // 확정됐고 담은 적이 없다 — 주문할 수 있다.
            orderState: 'none',
            orderable: true,
            odId: null,
          },
        ],
      },
    });
    // 담은 적이 없는 의뢰뿐이면 카트를 읽을 줄 번호가 없다.
    expect(shopLinks).toHaveBeenCalledWith([]);
  });

  it('주문 상태는 카트 줄에서 읽는다 — 주문된 의뢰는 다시 주문할 수 없고, 취소된 의뢰는 다시 주문할 수 있다', async () => {
    const link = (ctId: number, state: SmtShopLink['state'], odId: string | null): [number, SmtShopLink] => [
      ctId,
      { state, ctId, ctStatus: state === 'cart' ? '쇼핑' : state === 'ordered' ? '주문' : '취소', bucket: odId ?? '2026120500000001', odId },
    ];
    list.mockResolvedValue({
      total: 6,
      items: [
        row({ orderId: 'ordered', ctId: 11, confirmed: true, confirmedTotal: 100, orderBlock: null }),
        row({ orderId: 'canceled', ctId: 12, confirmed: true, confirmedTotal: 100, orderBlock: null }),
        row({ orderId: 'cart', ctId: 13, confirmed: true, confirmedTotal: 100, orderBlock: null }),
        // 카트 줄이 사라졌다(고객이 장바구니에서 뺐다) — 담지 않은 것과 같다.
        row({ orderId: 'gone', ctId: 14, confirmed: true, confirmedTotal: 100, orderBlock: null }),
        // 확정 전 · 원화가 아닌 견적은 주문할 수 없다.
        row({ orderId: 'reviewing', orderBlock: 'NOT_CONFIRMED' }),
        row({ orderId: 'usd', confirmed: true, confirmedTotal: 100, currency: 'USD', orderBlock: 'NOT_KRW' }),
      ],
    });
    shopLinks.mockResolvedValue(new Map([link(11, 'ordered', '2026120512345678'), link(12, 'canceled', '2026120411111111'), link(13, 'cart', null)]));
    const res = await app.inject({ method: 'GET', url: '/api/smt/orders', headers: member('hong123') });
    expect(shopLinks).toHaveBeenCalledWith([11, 12, 13, 14]);
    const items = res.json<{ data: { items: { orderId: string; orderState: string; orderable: boolean; odId: string | null; views: unknown[] }[] } }>().data.items;
    // 주문된 의뢰는 SmartSMT 가 작업 화면을 다시 열지 않는다 — 화면을 고르는 주소를 주지 않는다(§27.4).
    expect(items.map((item) => item.views.length)).toEqual([0, 5, 5, 5, 5, 5]);
    expect(items.map((item) => [item.orderId, item.orderState, item.orderable, item.odId])).toEqual([
      ['ordered', 'ordered', false, '2026120512345678'],
      ['canceled', 'canceled', true, '2026120411111111'],
      ['cart', 'cart', true, null],
      ['gone', 'none', true, null],
      ['reviewing', 'none', false, null],
      ['usd', 'none', false, null],
    ]);
  });

  it('카트를 읽지 못해도 목록은 뜬다 — 담지 않은 것으로 보인다', async () => {
    list.mockResolvedValue({ total: 1, items: [row({ ctId: 11, confirmed: true, confirmedTotal: 100, orderBlock: null })] });
    shopLinks.mockRejectedValue(new Error('g5 down'));
    const res = await app.inject({ method: 'GET', url: '/api/smt/orders', headers: member('hong123') });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { items: { orderState: string; orderable: boolean }[] } }>().data.items[0]).toMatchObject({
      orderState: 'none',
      orderable: true,
    });
  });

  it('열기 주소 설정이 있으면 그 주소로, SmartSMT 주소가 없으면 링크를 주지 않는다', async () => {
    list.mockResolvedValue({ total: 1, items: [row()] });
    vi.stubEnv('SMARTSMT_OPEN_URL_TEMPLATE', 'https://other.example/view/{order_id}');
    const withTemplate = await app.inject({ method: 'GET', url: '/api/smt/orders', headers: member('hong123') });
    expect(withTemplate.json<{ data: { items: { openUrl: string | null }[] } }>().data.items[0]?.openUrl).toBe(
      'https://other.example/view/a49af3b5fa9f',
    );
    vi.stubEnv('SMARTSMT_OPEN_URL_TEMPLATE', '');
    vi.stubEnv('SMARTSMT_BASE_URL', '');
    const without = await app.inject({ method: 'GET', url: '/api/smt/orders', headers: member('hong123') });
    expect(without.json<{ data: { items: { openUrl: string | null; reviewStatus: string }[] } }>().data.items[0]).toMatchObject({
      openUrl: null,
      reviewStatus: 'reviewing',
    });
  });
});

describe('고객 본인의 SMT 의뢰 주문 — POST /api/smt/orders/order', () => {
  const CART = '2026120500000001';
  const member = (mbId: string, cartId: string | null = CART) => ({
    authorization: `Bearer ${app.jwt.sign({ mbId, mbNick: mbId, level: 2, isAdmin: false, ...(cartId === null ? {} : { cartId }) }, { expiresIn: '10m' })}`,
  });
  const forCart = (id: bigint, latestQuoteId: bigint | null = null) => ({ id, latestQuoteId, title: `의뢰 ${String(id)}` });
  const order = (orderIds: unknown, headers: Record<string, string> = member('hong123')) =>
    app.inject({ method: 'POST', url: '/api/smt/orders/order', headers, payload: { orderIds } });

  it('로그인하지 않으면 401, 장바구니 번호가 없는 토큰은 409 — 아무것도 담지 않는다', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/smt/orders/order', payload: { orderIds: ['o1'] } })).statusCode).toBe(401);
    const noCart = await order(['o1'], member('hong123', null));
    expect(noCart.statusCode).toBe(409);
    expect(noCart.json()).toEqual({ result: false, error: 'NO_CART_ID' });
    expect((await order([])).statusCode).toBe(400);
    expect(loadForCart).not.toHaveBeenCalled();
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('토큰의 회원 의뢰만 담는다 — 담긴 줄을 한 번에 고르고 주문서 주소를 준다', async () => {
    loadForCart.mockImplementation((_owner, orderId) => Promise.resolve(orderId === 'o1' ? forCart(1n) : orderId === 'o2' ? forCart(2n) : null));
    placeOrder.mockImplementation((id) => Promise.resolve({ ok: true, ctId: Number(id) + 100 }));
    // 같은 주문 번호를 두 번 넘겨도 한 번만 담는다.
    const res = await order(['o1', 'o2', 'o1']);
    expect(res.statusCode).toBe(200);
    expect(loadForCart.mock.calls.map((call) => call.slice(0, 2))).toEqual([['hong123', 'o1'], ['hong123', 'o2']]);
    expect(placeOrder).toHaveBeenCalledTimes(2);
    expect(placeOrder.mock.calls[0]?.slice(0, 2)).toEqual([1n, expect.objectContaining({ title: '의뢰 1', mbId: 'hong123', cartId: CART })]);
    expect(selectRows).toHaveBeenCalledWith(CART, [101, 102]);
    expect(res.json()).toEqual({
      result: true,
      data: { orderedCtIds: [101, 102], redirectUrl: expect.stringMatching(/\/shop\/orderform\.php$/) as unknown },
    });
  });

  it('보낸 견적의 PCB · 부품 금액이 그 트랙의 확정가와 달라졌으면 담지 않는다 — 확정 전으로 알린다(§13.8)', async () => {
    loadForCart.mockImplementation((_owner, orderId) => Promise.resolve(forCart(orderId === 'same' ? 1n : 2n, 70n)));
    matchesTracks.mockImplementation((orderRowId) => Promise.resolve(orderRowId === 1n));
    placeOrder.mockResolvedValue({ ok: true, ctId: 101 });
    const res = await order(['same', 'drifted']);
    expect(res.statusCode).toBe(200);
    expect(matchesTracks.mock.calls).toEqual([[1n, 70n], [2n, 70n]]);
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(res.json<{ data: unknown }>().data).toMatchObject({ orderedCtIds: [101], failed: [{ orderId: 'drifted', error: 'NOT_CONFIRMED' }] });
  });

  it('못 담은 의뢰는 failed 로 알리고 담긴 것만 진행한다', async () => {
    loadForCart.mockImplementation((_owner, orderId) => Promise.resolve(orderId === 'missing' ? null : forCart(orderId === 'ok' ? 1n : 2n)));
    placeOrder.mockImplementation((id) =>
      Promise.resolve(id === 1n ? { ok: true, ctId: 101 } : { ok: false, error: 'ALREADY_ORDERED' }),
    );
    const res = await order(['ok', 'ordered', 'missing']);
    expect(res.statusCode).toBe(200);
    expect(selectRows).toHaveBeenCalledWith(CART, [101]);
    expect(res.json<{ data: unknown }>().data).toMatchObject({
      orderedCtIds: [101],
      failed: [
        { orderId: 'ordered', error: 'ALREADY_ORDERED' },
        { orderId: 'missing', error: 'NOT_FOUND' },
      ],
    });
  });

  it('그 장바구니를 맡은 채 담고 고른다 — 다른 탭에서 결제를 처리하고 있으면 409 ORDER_PAYING, 아무것도 담지 않는다(§29.10)', async () => {
    const steps: string[] = [];
    loadForCart.mockResolvedValue(forCart(1n));
    placeOrder.mockImplementation(() => { steps.push('담기'); return Promise.resolve({ ok: true, ctId: 101 }); });
    selectRows.mockImplementation(() => { steps.push('고르기'); return Promise.resolve(undefined); });
    hold.mockImplementation(async (_carts, _wait, work) => {
      steps.push('맡기');
      const value = await work();
      steps.push('놓기');
      return { held: true, value };
    });
    expect((await order(['o1'])).statusCode).toBe(200);
    expect(steps).toEqual(['맡기', '담기', '고르기', '놓기']);
    expect(hold.mock.calls[0]?.slice(0, 2)).toEqual([[CART], 3]);

    // 다른 장바구니(다른 로그인)에 담겨 있는 의뢰가 있으면 그것까지 한 번에 맡는다 — 겹쳐 맡으면 몰렸을 때 멈춘다(§29.11).
    cartsOf.mockResolvedValue(['2026120100000009']);
    expect((await order(['o1', 'o1'])).statusCode).toBe(200);
    expect(cartsOf).toHaveBeenLastCalledWith('hong123', ['o1']);
    expect(hold.mock.calls[1]?.[0]).toEqual([CART, '2026120100000009']);
    expect(hold).toHaveBeenCalledTimes(2);
    expect(placeOrder.mock.calls.at(-1)?.[1]).toMatchObject({ cartId: CART, heldCarts: [CART, '2026120100000009'] });

    steps.length = 0;
    hold.mockResolvedValue({ held: false });
    const paying = await order(['o1']);
    expect(paying.statusCode).toBe(409);
    expect(paying.json()).toEqual({ result: false, error: 'ORDER_PAYING' });
    expect(steps).toEqual([]);
  });

  it('하나도 못 담으면 409 — 주문서로 보내지 않는다', async () => {
    loadForCart.mockResolvedValue(forCart(1n));
    placeOrder.mockResolvedValue({ ok: false, error: 'NOT_CONFIRMED' });
    const res = await order(['o1']);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ result: false, error: 'NO_ORDERABLE_ITEMS', failed: [{ orderId: 'o1', error: 'NOT_CONFIRMED' }] });
    expect(selectRows).not.toHaveBeenCalled();
  });
});
