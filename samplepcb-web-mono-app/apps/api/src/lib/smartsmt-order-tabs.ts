import type { Prisma } from '@prisma/client';
import type { AdminSmtOrderTab } from '@sp/api-contract';

// SMT 받은 견적 목록의 탭 — 주문 단위 한 줄(마지막에 받은 견적 기준). 목록 라우트와 SMT 메뉴 배지가 같이 쓴다(docs/SMARTSMT_INTEGRATION.md §13.20).

/** 담당자가 확정해 고객에게 보낸 견적이 아니다 — 확정이 없거나 임시 저장이다. */
const NOT_CONFIRMED: Prisma.SpSmtQuoteWhereInput = {
  OR: [{ review: { is: null } }, { review: { is: { status: { not: 'confirmed' } } } }],
};

export const SMT_ORDER_TAB_WHERE: Readonly<Record<AdminSmtOrderTab, Prisma.SpSmtOrderWhereInput>> = {
  all: {},
  // SmartSMT 가 검토가 필요하다고 보냈고 담당자가 아직 확정하지 않은 견적. 확정하면 검토를 마친 것이라 빠진다.
  review: { latestQuote: { is: { quoteStatus: 'REVIEW_REQUIRED', ...NOT_CONFIRMED } } },
  // 최종 금액이 미정 — 합계가 막혔거나(blocked_by) 금액이 오지 않았고, 담당자가 확정한 금액도 없는 견적.
  undetermined: { latestQuote: { is: { finalTotal: null, ...NOT_CONFIRMED } } },
  // 지금 견적을 고객에게 보냈는가(§13.8) — 확정(confirmed)이 보낸 것이다. 확정이 없거나 임시 저장이면 보내기 전.
  unsent: { latestQuote: { is: NOT_CONFIRMED } },
  sent: { latestQuote: { is: { review: { is: { status: 'confirmed' } } } } },
};
