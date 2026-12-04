import type {
  AdminSmtPaymentCountsType,
  AdminSmtPaymentItemType,
  AdminSmtPaymentLineType,
  AdminSmtPaymentTab,
} from '@sp/api-contract';
import { cartStateFromStatus, getCartOrderAttemptsByIoIds, getOrderHeadersLite, isPaidOrderLineStatus } from './g5-db';
import { prisma } from './prisma';
import { loadSmtProgressByOrderIds } from './smartsmt-assembly';
import { smtOrderTitle } from './smartsmt-orders';
import { smtIoId } from './smartsmt-shop-order';

// SMT 주문 · 결제 큐 — 영카트 주문 축의 파생 목록 (docs/SMARTSMT_INTEGRATION.md §13).
// 저장 없음: 카트에 담은 적이 있는 의뢰(ctId) → 고정 io_id 로 카트 줄(지난 주문 시도 포함) → 주문 헤더.
// 스마트 BOM 주문 · 결제(routes/admin-bom-orders.ts)와 같은 방식이다. 규모가 작아 전체를 파생한 뒤 메모리에서 쪽을 나눈다.
// 입금확인 같은 전이는 통합 주문의 PATCH /api/admin/orders/status 를 그대로 쓴다(조작 경로 하나).

/** 배송 · 완료 · 취소 뒤에는 이행 진행을 붙이지 않는다 — 주문 상태가 정본이다(lib/order-progress.ts 와 같은 집합). */
const PROGRESS_CLOSED_OD = new Set(['배송', '완료', '취소']);

const activeLines = (item: AdminSmtPaymentItemType): AdminSmtPaymentLineType[] =>
  item.lines.filter((line) => line.isCurrentAttempt && !line.isCanceled);

/** 탭 판정 — 입금 대기(미입금 줄이 있다) · 결제 완료(입금된 줄이 있다) · 완료(주문이 완료됐다). */
export const SMT_PAYMENT_TAB_FILTERS: Readonly<
  Record<Exclude<AdminSmtPaymentTab, 'all'>, (item: AdminSmtPaymentItemType) => boolean>
> = {
  awaiting_payment: (item) => activeLines(item).some((line) => line.ctStatus === '주문'),
  paid: (item) => item.odStatus !== '취소' && activeLines(item).some((line) => isPaidOrderLineStatus(line.ctStatus)),
  completed: (item) => activeLines(item).length > 0 && item.odStatus === '완료',
};

export const countSmtPayments = (items: readonly AdminSmtPaymentItemType[]): AdminSmtPaymentCountsType => ({
  all: items.length,
  awaitingPayment: items.filter(SMT_PAYMENT_TAB_FILTERS.awaiting_payment).length,
  paid: items.filter(SMT_PAYMENT_TAB_FILTERS.paid).length,
  completed: items.filter(SMT_PAYMENT_TAB_FILTERS.completed).length,
});

/** SMT 의뢰가 담긴 영카트 주문 전부 — 최근 주문부터. 장바구니에만 있는 줄('쇼핑')은 주문이 아니라 싣지 않는다. */
export async function loadSmtPaymentItems(): Promise<AdminSmtPaymentItemType[]> {
  const orders = await prisma.spSmtOrder.findMany({
    where: { ctId: { not: null } },
    select: {
      id: true,
      orderId: true,
      title: true,
      ctId: true,
      orderedQuoteId: true,
      latestQuoteId: true,
      latestQuote: { select: { files: true } },
    },
  });
  if (orders.length === 0) return [];

  const attemptsByIoId = await getCartOrderAttemptsByIoIds(orders.map((order) => smtIoId(order.id)));
  const linesByOd = new Map<string, AdminSmtPaymentLineType[]>();
  for (const order of orders) {
    const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
    for (const attempt of attemptsByIoId.get(smtIoId(order.id)) ?? []) {
      if (!attempt.ordered) continue;
      const lines = linesByOd.get(attempt.odId) ?? [];
      lines.push({
        orderRowId: Number(order.id),
        orderId: order.orderId,
        title: smtOrderTitle(order.title, order.latestQuote?.files ?? null, order.orderId),
        quoteRowId: quoteRowId === null ? null : Number(quoteRowId),
        ctId: attempt.ctId,
        ctStatus: attempt.ctStatus,
        isCurrentAttempt: order.ctId === attempt.ctId,
        isCanceled: cartStateFromStatus(attempt.ctStatus) === 'canceled',
        progress: null,
      });
      linesByOd.set(attempt.odId, lines);
    }
  }

  const headers = await getOrderHeadersLite([...linesByOd.keys()]);
  // 이행 진행(§13.7) — 결제된 · 아직 배송 전인 지금 줄에만 붙인다. 그 밖(미입금 · 취소 · 배송 뒤)은 주문 상태가 말한다.
  const inFulfillment = (odStatus: string | undefined, line: AdminSmtPaymentLineType): boolean =>
    odStatus !== undefined &&
    !PROGRESS_CLOSED_OD.has(odStatus) &&
    line.isCurrentAttempt &&
    !line.isCanceled &&
    isPaidOrderLineStatus(line.ctStatus);
  const progress = await loadSmtProgressByOrderIds(
    [...linesByOd].flatMap(([odId, lines]) =>
      lines.filter((line) => inFulfillment(headers.get(odId)?.odStatus, line)).map((line) => BigInt(line.orderRowId)),
    ),
  ).catch(() => new Map<bigint, { shortLabel: string }>());
  for (const [odId, lines] of linesByOd) {
    for (const line of lines) {
      if (inFulfillment(headers.get(odId)?.odStatus, line)) line.progress = progress.get(BigInt(line.orderRowId))?.shortLabel ?? null;
    }
  }
  const items: AdminSmtPaymentItemType[] = [];
  for (const [odId, lines] of linesByOd) {
    const header = headers.get(odId);
    if (header === undefined) continue; // 주문 헤더가 지워진 줄(관리자가 미입금 주문을 지움) — 주문 축에서 뺀다
    lines.sort((a, b) => a.ctId - b.ctId);
    items.push({
      odId,
      orderedAt: header.orderedAt,
      mbId: header.mbId,
      customerName: header.customerName,
      odStatus: header.odStatus,
      // 헤더 상태만으로는 줄의 결제를 알 수 없다(부분 취소) — 살아 있는 줄 가운데 입금된 줄이 있는지로 본다.
      isPaid: lines.some((line) => line.isCurrentAttempt && !line.isCanceled && isPaidOrderLineStatus(line.ctStatus)),
      settleCase: header.settleCase,
      orderPrice: header.orderPrice,
      receiptPrice: header.receiptPrice,
      misu: header.misu,
      lines,
    });
  }
  items.sort((a, b) => {
    const left = a.orderedAt ?? '';
    const right = b.orderedAt ?? '';
    return left < right ? 1 : left > right ? -1 : a.odId < b.odId ? 1 : -1;
  });
  return items;
}
