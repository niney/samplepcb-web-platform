import type { AdminSmtDeliveryType } from '@sp/api-contract';
import { getOrderHeadersLite, type OrderHeaderLite } from './g5-db';
import { SHIPPED_OD } from './smartsmt-paid-lines';

// SMT 의뢰의 고객 배송 — 주문(g5_shop_order)의 받는 곳과 배송 처리한 값 (docs/SMARTSMT_INTEGRATION.md §23). 읽기만 한다:
// 배송 처리는 통합 주문의 force-status 가 한다.

const firstOf = (...texts: readonly string[]): string => texts.map((text) => text.trim()).find((text) => text !== '') ?? '';

/**
 * 순수 — 주문 머리 → 배송 값. 받는 분이 비어 있으면 주문한 사람이다.
 * 송장은 보낸 주문에서만 읽는다 — 배송을 되돌린 주문에도 옛 송장이 남아 있고, 택배사 칸의 기본값은 빈 글자가 아니라 '0' 이다(영카트).
 */
export const smtDeliveryOf = (header: OrderHeaderLite): AdminSmtDeliveryType => {
  const sent = SHIPPED_OD.has(header.odStatus);
  const zip = `${header.recipientZip1}${header.recipientZip2}`.trim();
  return {
    recipientName: firstOf(header.recipientName, header.customerName),
    recipientTel: firstOf(header.recipientHp, header.recipientTel, header.customerHp, header.customerTel),
    address: [zip === '' ? '' : `(${zip})`, header.recipientAddr1, header.recipientAddr2, header.recipientAddr3]
      .map((text) => text.trim())
      .filter((text) => text !== '')
      .join(' '),
    company: sent && header.deliveryCompany !== '0' ? header.deliveryCompany : null,
    invoiceNo: sent ? header.invoiceNo : null,
    shippedAt: sent ? header.shippedAt : null,
  };
};

/** 주문 번호 → 배송 값. */
export async function loadSmtDeliveries(odIds: readonly string[]): Promise<Map<string, AdminSmtDeliveryType>> {
  const headers = await getOrderHeadersLite([...new Set(odIds)]);
  return new Map([...headers].map(([odId, header]) => [odId, smtDeliveryOf(header)]));
}
