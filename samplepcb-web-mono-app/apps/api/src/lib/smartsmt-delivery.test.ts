import { describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';
import type { OrderHeaderLite } from './g5-db';

// SMT 의뢰의 고객 배송 값(docs §23) — 주문 머리에서 받는 곳과 송장을 고른다.
const { headers } = vi.hoisted(() => ({ headers: vi.fn() }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getOrderHeadersLite: headers }));
const { loadSmtDeliveries, smtDeliveryOf } = await import('./smartsmt-delivery');

const header = (over: Partial<OrderHeaderLite> = {}): OrderHeaderLite =>
  ({
    odStatus: '배송',
    customerName: '김고객',
    customerTel: '02-1',
    customerHp: '010-1',
    recipientName: '박수령',
    recipientTel: '02-2',
    recipientHp: '010-2',
    recipientZip1: '045',
    recipientZip2: '24',
    recipientAddr1: '서울시 중구 세종대로 110',
    recipientAddr2: '3층',
    recipientAddr3: '',
    deliveryCompany: null,
    invoiceNo: null,
    shippedAt: null,
    ...over,
  }) as OrderHeaderLite;

describe('배송 값', () => {
  it('받는 분 · 주소 한 줄 · 송장', () => {
    expect(smtDeliveryOf(header({ deliveryCompany: 'CJ대한통운', invoiceNo: '1234', shippedAt: '2026-12-10 11:00:00' }))).toEqual({
      recipientName: '박수령',
      recipientTel: '010-2',
      address: '(04524) 서울시 중구 세종대로 110 3층',
      company: 'CJ대한통운',
      invoiceNo: '1234',
      shippedAt: '2026-12-10 11:00:00',
    });
  });

  it('보내기 전에는 송장을 싣지 않는다 — 배송을 되돌린 주문의 옛 송장 · 택배사 칸의 기본값 0', () => {
    const none = { company: null, invoiceNo: null, shippedAt: null };
    expect(smtDeliveryOf(header({ odStatus: '준비', deliveryCompany: 'CJ대한통운', invoiceNo: '1234', shippedAt: '2026-12-10 11:00:00' }))).toMatchObject(none);
    expect(smtDeliveryOf(header({ odStatus: '입금', deliveryCompany: '0' }))).toMatchObject(none);
    expect(smtDeliveryOf(header({ deliveryCompany: '0' }))).toMatchObject({ company: null });
  });

  it('받는 분이 비어 있으면 주문한 사람 — 주소가 없으면 빈 글자', () => {
    const empty = { recipientName: ' ', recipientTel: '', recipientHp: '', recipientZip1: '', recipientZip2: '', recipientAddr1: '', recipientAddr2: '' };
    expect(smtDeliveryOf(header(empty))).toMatchObject({ recipientName: '김고객', recipientTel: '010-1', address: '' });
  });

  it('주문 번호로 읽는다 — 겹치는 번호는 한 번만', async () => {
    headers.mockResolvedValue(new Map([['OD-1', header()]]));
    const found = await loadSmtDeliveries(['OD-1', 'OD-1']);
    expect(headers).toHaveBeenCalledWith(['OD-1']);
    expect(found.get('OD-1')?.recipientName).toBe('박수령');
  });
});
