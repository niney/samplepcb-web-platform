import type { AdminSmtPaymentItemType, AdminSmtPaymentLineType } from '@sp/api-contract';
import { isPaidOrderLineStatus } from './g5-db';

// 결제 뒤의 SMT 화면 — 「발주·EQ」 · 「선적·입고」 「전체」와 「생산·납품」 — 이 같은 의뢰를 본다. 누가 그 모수인가를 여기 하나만 둔다.

/** 고객에게 배송한 뒤. */
export const SHIPPED_OD: ReadonlySet<string> = new Set(['배송', '완료']);

/** 순수 — 주문 · 결제 큐에서 결제된 지금 줄(의뢰)만. 취소된 주문 · 미입금 줄 · 옛 주문 시도는 뺀다. */
export const paidSmtLines = (
  payments: readonly AdminSmtPaymentItemType[],
): { item: AdminSmtPaymentItemType; line: AdminSmtPaymentLineType }[] =>
  payments
    .filter((item) => item.odStatus !== '취소')
    .flatMap((item) =>
      item.lines
        .filter((line) => line.isCurrentAttempt && !line.isCanceled && isPaidOrderLineStatus(line.ctStatus))
        .map((line) => ({ item, line })),
    );
