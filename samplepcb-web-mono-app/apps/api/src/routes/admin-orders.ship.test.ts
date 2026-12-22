import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSmtInspectionHoldType } from '@sp/api-contract';
import auth from '../plugins/auth';
import type * as G5Db from '../lib/g5-db';
import { adminOrderRoutes } from './admin-orders';

// 통합 주문의 배송 처리 — SMT 검사 판정이 「적합」이 아니면 사유를 묻는다(docs/SMARTSMT_INTEGRATION.md §26).
// 무엇이 보류인지 · 이력에 어떻게 남는지는 lib/smartsmt-assembly.test.ts 가 본다. 여기서는 묻는 때와 차례만.
const { orderRow, forceStatus, delivery, readiness, shippingOf, record, undo } = vi.hoisted(() => ({
  orderRow: vi.fn(),
  forceStatus: vi.fn(),
  delivery: vi.fn(),
  readiness: vi.fn(),
  shippingOf: vi.fn(),
  record: vi.fn(),
  undo: vi.fn(),
}));
vi.mock('../lib/prisma', () => ({ prisma: {} }));
vi.mock('../lib/file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn(), downloadFromFileServer: vi.fn() }));
vi.mock('../lib/g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getOrderRow: orderRow, setOrderForceStatus: forceStatus, setOrdersDelivery: delivery }));
vi.mock('../lib/bom-order-shipping', () => ({ loadBomOrderShippingReadiness: () => Promise.resolve({ hasBomCases: false, ready: true, cases: [] }) }));
vi.mock('../lib/smartsmt-assembly', () => ({ loadSmtOrderShippingReadiness: readiness, loadSmtOrderShipping: shippingOf, recordSmtShipping: record }));

vi.stubEnv('JWT_SECRET', 'admin-orders-ship-unit-test-secret-0123456789');
const app = Fastify();
const HOLDS: AdminSmtInspectionHoldType[] = [{ orderRowId: 97, title: '메인 보드', quoteRowId: 144, kind: 'bom', decision: 'hold' }];
const ORDERS = [{ id: 97n, title: '메인 보드', quoteRowId: 144 }];
/** 「적합」이 아닌 성적서가 있는 주문 · 모두 적합한 주문. */
const HELD = { orders: ORDERS, holds: HOLDS };
const CLEAR = { orders: ORDERS, holds: [] };
const INVOICE = { method: 'parcel', deliveryCompany: 'CJ대한통운', invoiceNo: '1234', invoiceTime: '2026-12-22 10:00:00' };

beforeAll(async () => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(sensible);
  await app.register(auth);
  await app.register(adminOrderRoutes, { prefix: '/api/admin' });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});
beforeEach(() => {
  vi.clearAllMocks();
  orderRow.mockResolvedValue({ odId: 'OD-1', status: '입금' });
  forceStatus.mockResolvedValue('ok');
  delivery.mockImplementation((rows: { odId: string }[]) => Promise.resolve({ processed: rows.map((row) => row.odId), skipped: [] }));
  readiness.mockResolvedValue({ hasSmt: true, ready: true });
  shippingOf.mockResolvedValue(HELD);
  record.mockResolvedValue(undo);
});

const patch = (url: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'PATCH', url: `/api/admin${url}`, payload, headers: { authorization: `Bearer ${app.jwt.sign({ mbId: 'admin', mbNick: '관리자', level: 10, isAdmin: true }, { expiresIn: '10m' })}` } });
const ship = (over: Record<string, unknown> = {}) => patch('/orders/OD-1/force-status', { target: '배송', delivery: INVOICE, ...over });

describe('배송 처리 — 검사 판정이 「적합」이 아닌 주문', () => {
  it('사유가 없으면 막고 무엇이 걸렸는지 말한다 — 빈칸만 적은 것도 사유가 아니다', async () => {
    for (const inspectionNote of [undefined, '   ']) {
      const res = await ship({ inspectionNote });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'SMT_INSPECTION_HELD' });
      expect(res.json<{ message: string }>().message).toContain('「메인 보드」 BOM 자재 검사성적서 보류');
    }
    expect(record).not.toHaveBeenCalled();
    expect(forceStatus).not.toHaveBeenCalled();
  });

  it('사유를 적으면 보낸다 — 사유를 먼저 남기고 배송한다', async () => {
    expect((await ship({ inspectionNote: ' 고객이 동의함 ' })).statusCode).toBe(200);
    expect(record).toHaveBeenCalledWith(HELD, '고객이 동의함', 'admin', expect.anything());
    expect(record.mock.invocationCallOrder[0]).toBeLessThan(forceStatus.mock.invocationCallOrder[0] ?? 0);
    expect(undo).not.toHaveBeenCalled();
  });

  it('배송이 거절되면 적은 사유를 되돌린다', async () => {
    forceStatus.mockResolvedValue('HAS_POINT');
    expect((await ship({ inspectionNote: '고객이 동의함' })).statusCode).toBe(409);
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it('배송하다 예외가 나면 주문을 다시 읽어, 배송되지 않은 것이 확실할 때만 되돌린다', async () => {
    forceStatus.mockRejectedValue(new Error('db down'));
    expect((await ship({ inspectionNote: '고객이 동의함' })).statusCode).toBe(500);
    expect(undo).toHaveBeenCalledTimes(1);
    // 상태까지 바뀐 뒤에 난 예외 — 나간 배송의 사유를 지우지 않는다. 다시 읽지 못해도 그대로 둔다.
    undo.mockClear();
    orderRow.mockResolvedValueOnce({ odId: 'OD-1', status: '입금' }).mockResolvedValueOnce({ odId: 'OD-1', status: '배송' });
    expect((await ship({ inspectionNote: '고객이 동의함' })).statusCode).toBe(500);
    orderRow.mockResolvedValueOnce({ odId: 'OD-1', status: '입금' }).mockRejectedValueOnce(new Error('db down'));
    expect((await ship({ inspectionNote: '고객이 동의함' })).statusCode).toBe(500);
    expect(undo).not.toHaveBeenCalled();
  });

  it('사유는 500자까지다', async () => {
    expect((await ship({ inspectionNote: '가'.repeat(501) })).statusCode).toBe(400);
    expect((await ship({ inspectionNote: '가'.repeat(500) })).statusCode).toBe(200);
  });

  it('배송을 건너뛰어 완료로 올릴 때도 묻는다 — 이미 보낸 주문과 배송이 아닌 상태에는 묻지 않는다', async () => {
    expect((await patch('/orders/OD-1/force-status', { target: '완료' })).json()).toMatchObject({ error: 'SMT_INSPECTION_HELD' });
    shippingOf.mockClear();
    expect((await patch('/orders/OD-1/force-status', { target: '준비' })).statusCode).toBe(200);
    orderRow.mockResolvedValue({ odId: 'OD-1', status: '배송' });
    expect((await patch('/orders/OD-1/force-status', { target: '완료' })).statusCode).toBe(200);
    expect((await ship()).statusCode).toBe(200);
    expect(shippingOf).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('모두 적합해도 배송한 것은 적는다 — 다시 보냈을 때 지난번 사유와 갈린다. 생산이 끝나지 않은 것이 먼저다', async () => {
    shippingOf.mockResolvedValue(CLEAR);
    expect((await ship()).statusCode).toBe(200);
    expect(record).toHaveBeenCalledWith(CLEAR, '', 'admin', expect.anything());
    record.mockClear();
    shippingOf.mockResolvedValue(HELD);
    readiness.mockResolvedValue({ hasSmt: true, ready: false });
    expect((await ship({ inspectionNote: '고객이 동의함' })).json()).toMatchObject({ error: 'SMT_ASSEMBLY_INCOMPLETE' });
    expect(record).not.toHaveBeenCalled();
  });

  it('일괄 배송은 사유를 적을 자리가 없다 — 그 주문만 건너뛴다', async () => {
    shippingOf.mockImplementation((odId: string) => Promise.resolve(odId === 'OD-1' ? HELD : CLEAR));
    const res = await patch('/orders/status', { target: '배송', odIds: ['OD-1', 'OD-2'], delivery: [{ odId: 'OD-1', ...INVOICE }, { odId: 'OD-2', ...INVOICE }] });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: unknown }>().data).toMatchObject({ processed: ['OD-2'], skipped: [{ odId: 'OD-1', reason: 'SMT_INSPECTION_HELD' }] });
    expect((delivery.mock.calls[0]?.[0] as { odId: string }[]).map((row) => row.odId)).toEqual(['OD-2']);
    expect(record.mock.calls).toEqual([[CLEAR, null, 'admin', expect.anything()]]);
    // 배송은 이미 나갔다 — 기록에 실패해도 처리된 것으로 답한다.
    record.mockRejectedValue(new Error('db down'));
    const again = await patch('/orders/status', { target: '배송', odIds: ['OD-2'], delivery: [{ odId: 'OD-2', ...INVOICE }] });
    expect(again.json<{ data: unknown }>().data).toMatchObject({ processed: ['OD-2'], skipped: [] });
  });
});
