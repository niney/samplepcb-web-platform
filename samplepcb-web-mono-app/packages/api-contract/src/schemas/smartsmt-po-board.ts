import { z } from 'zod';
import { PcbEqReviewStatus, PcbPoEqAiSummary, PcbPoEqReviewSummary } from './pcb-eq-review';

// ── 관리자 — GET /api/admin/smt/po-board (SMT 「발주·EQ」의 「전체」 탭, docs/SMARTSMT_INTEGRATION.md §20) ──────────
// 결제된 SMT 의뢰 하나를 한 묶음으로, 그 안의 PCB · 부품 · 메탈마스크를 한 줄씩 보인다. 저장하지 않고 각 트랙을 읽는다.
// 여기는 찾는 곳이다 — 발주 · EQ 승인 · 구매 확인은 줄의 Case 에서, 자재 기록은 SMT 상세에서 한다(조작 경로 하나).

/** 줄의 종류 — 견적서 · SMT 상세와 같은 순서. smt 는 조립에 대한 고객 확인 요청이 열려 있을 때만 선다. */
export const SMT_PO_ROW_KINDS = ['pcb', 'parts', 'stencil', 'smt'] as const;
export type SmtPoRowKind = (typeof SMT_PO_ROW_KINDS)[number];

/**
 * 줄의 지금 — 발주 앞에서 끝까지.
 *  no_case           시켰는데 협력 Case 가 없다(제조 파일 없음 · 재사용 · 옛 의뢰) — 그 트랙의 목록에는 나오지 않는다
 *  rfq_none          Case 는 있는데 협력사 견적요청을 보내지 않았다
 *  rfq_waiting       협력사의 견적 회신을 기다린다
 *  rfq_select        회신이 왔다 — 협력사를 고른다
 *  po_ready          발주할 수 있다(부품은 발주 전)
 *  purchase          공급사 발주서의 구매 확인이 남았다
 *  po_waiting        발주했다 — 협력사가 확인 · EQ 를 준비한다
 *  eq_approve        EQ(메탈마스크는 확인) 승인 차례 — 고객 회신이 왔거나 물을 것이 없다
 *  eq_customer       고객의 EQ 회신을 기다린다
 *  producing         생산 중
 *  shortage          입고에서 모자란 부품의 대체 발주가 남았다
 *  ordered           생산 완료(PCB · 메탈마스크) · 구매 완료(부품) — 입고는 「선적·입고」가 본다
 *  shipping          오는 중
 *  received          입고 완료(Case 없이 적은 입고 포함)
 *  customer_waiting  시키지 않은 자재 — 고객이 보낸다
 *  customer_received 고객이 보낸 자재가 들어왔다
 *  waived            받지 않기로 했다(보유한 것 재사용)
 *  confirm_answered  고객 확인 요청의 회신이 왔다(smt 줄)
 *  confirm_waiting   고객 확인 요청의 회신을 기다린다(smt 줄)
 */
export const SMT_PO_ROW_STATES = [
  'no_case',
  'rfq_none',
  'rfq_waiting',
  'rfq_select',
  'po_ready',
  'purchase',
  'po_waiting',
  'eq_approve',
  'eq_customer',
  'producing',
  'shortage',
  'ordered',
  'shipping',
  'received',
  'customer_waiting',
  'customer_received',
  'waived',
  'confirm_answered',
  'confirm_waiting',
] as const;
export type SmtPoRowState = (typeof SMT_PO_ROW_STATES)[number];

/** 누구 차례인가 — admin 관리자가 지금 할 일 · waiting 협력사나 고객을 기다림 · done 발주 쪽 일이 끝남. */
export type SmtPoTurn = 'admin' | 'waiting' | 'done';

export const SMT_PO_STATE_TURNS: Readonly<Record<SmtPoRowState, SmtPoTurn>> = {
  no_case: 'admin',
  rfq_none: 'admin',
  rfq_waiting: 'waiting',
  rfq_select: 'admin',
  po_ready: 'admin',
  purchase: 'admin',
  po_waiting: 'waiting',
  eq_approve: 'admin',
  eq_customer: 'waiting',
  producing: 'waiting',
  shortage: 'admin',
  ordered: 'done',
  shipping: 'done',
  received: 'done',
  customer_waiting: 'done',
  customer_received: 'done',
  waived: 'done',
  confirm_answered: 'admin',
  confirm_waiting: 'waiting',
};

export const AdminSmtPoRow = z.object({
  kind: z.enum(SMT_PO_ROW_KINDS),
  state: z.enum(SMT_PO_ROW_STATES),
  /** 그 트랙의 Case 번호(PCB · 메탈마스크 = 스펙, 부품 = BOM 견적). 없으면 null — 화면은 SMT 상세로 보낸다. */
  refId: z.number().nullable(),
  /** 발주한 업체 — 여럿이면 금액이 가장 큰 곳. 발주 전이면 null. */
  partnerName: z.string().nullable(),
  /** 발주한 업체 수. */
  partnerCount: z.number().int(),
  /** 발주 전 — 견적요청을 보낸 협력사 수와 회신한 수. 발주한 뒤에는 null. */
  rfq: z.object({ sent: z.number().int(), replied: z.number().int() }).nullable(),
  /** 부품 — 구매 확인이 끝난 발주서 / 전체 공급사 발주서. 공급사 발주서가 없으면 null. */
  purchase: z.object({ done: z.number().int(), total: z.number().int() }).nullable(),
  /** 발주 합계(원) — 외화 발주는 원화 환산값. 발주 전이거나 환산값이 없으면 null. */
  amount: z.number().nullable(),
  /** 업체 납기(ISO) — PCB · 메탈마스크 발주서의 확정 납기. */
  dueAt: z.string().nullable(),
  /** 납기가 지났는데 아직 생산 완료가 아니다. */
  overdue: z.boolean(),
  /** EQ 승인(메탈마스크는 확인)이 끝났는가. */
  eqApproved: z.boolean(),
  /** 발주 접수로 되돌아온 까닭 — 반려 · 협력사의 추가 EQ. 아니면 null. */
  rework: z.enum(['reject', 'reopen']).nullable(),
  eqReview: PcbPoEqReviewSummary.nullable(),
  eqAi: PcbPoEqAiSummary.nullable(),
  /** 끝나지 않은 SMT 확인 요청(§13.9) — 부품 줄은 주제 parts, smt 줄은 assembly. */
  confirms: z.object({ requested: z.number().int(), answered: z.number().int() }),
  /** 부품을 시켰지만 고객이 보내는 줄 수(일부 사급). */
  customerLines: z.number().int().nullable(),
});
export type AdminSmtPoRowType = z.infer<typeof AdminSmtPoRow>;

/** 그 줄이 지금 누구 차례인가 — 확인 요청의 회신이 와 있으면 상태와 상관없이 관리자 차례다. */
export const smtPoRowTurn = (row: Pick<AdminSmtPoRowType, 'state' | 'confirms'>): SmtPoTurn => {
  if (row.confirms.answered > 0) return 'admin';
  const turn = SMT_PO_STATE_TURNS[row.state];
  return turn === 'done' && row.confirms.requested > 0 ? 'waiting' : turn;
};

/**
 * 칸 — todo 할 일(한 줄이라도 관리자 차례) · doing 진행 중(관리자 차례는 없고 협력사 · 고객을 기다린다) · ordered 발주 끝.
 * 고객에게 배송한 의뢰(closed)는 전체에만 보인다.
 */
export const ADMIN_SMT_PO_BOARD_TABS = ['todo', 'doing', 'ordered', 'all'] as const;
export type AdminSmtPoBoardTab = (typeof ADMIN_SMT_PO_BOARD_TABS)[number];

export const AdminSmtPoBoardQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  /** 의뢰 수 — 한 의뢰가 서너 줄이라 다른 목록보다 적게 나눈다. */
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  tab: z.enum(ADMIN_SMT_PO_BOARD_TABS).default('todo'),
  /** 의뢰 이름 · 의뢰 번호 · 고객 · 주문번호 · 업체. */
  q: z.string().trim().max(100).default(''),
});
export type AdminSmtPoBoardQueryType = z.infer<typeof AdminSmtPoBoardQuery>;

export const AdminSmtPoBoardItem = z.object({
  /** sp_smt_order.id */
  orderRowId: z.number(),
  orderId: z.string(),
  title: z.string(),
  /** 상세로 가는 견적 행 번호 — 주문한 견적, 없으면 마지막 견적. */
  quoteRowId: z.number().nullable(),
  odId: z.string(),
  odStatus: z.string(),
  /** 'YYYY-MM-DD HH:mm:ss'(한국 시각) */
  orderedAt: z.string().nullable(),
  mbId: z.string(),
  customerName: z.string(),
  /** 고객 희망 납기 'YYYY-MM-DD'. */
  dueOn: z.string().nullable(),
  bucket: z.enum(['todo', 'doing', 'ordered', 'closed']),
  rows: z.array(AdminSmtPoRow),
});
export type AdminSmtPoBoardItemType = z.infer<typeof AdminSmtPoBoardItem>;

export const AdminSmtPoBoardCounts = z.object({
  todo: z.number().int(),
  doing: z.number().int(),
  ordered: z.number().int(),
  all: z.number().int(),
});
export type AdminSmtPoBoardCountsType = z.infer<typeof AdminSmtPoBoardCounts>;

export const AdminSmtPoBoardResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminSmtPoBoardItem),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    /** 칸마다의 의뢰 수 — 검색어를 건 뒤에 센다. */
    counts: AdminSmtPoBoardCounts,
  }),
});
export type AdminSmtPoBoardResponseType = z.infer<typeof AdminSmtPoBoardResponse>;

// ── 관리자 — GET /api/admin/smt/orders/:id/po-detail (SMT 상세의 「발주·EQ」 탭, docs §21) ─────────────────────────
// 목록의 묶음 하나(item — 같은 함수가 만든다)에, 목록이 줄여 보인 것을 편다: 발주서 한 장씩과 제조 확인(EQ)의 질문 · 회신.
// :id 는 의뢰 행 번호(sp_smt_order.id). 결제되지 않은 의뢰에는 발주가 없어 404 다.

/** 줄의 발주서 한 장 — PCB · 메탈마스크는 하나, 부품은 업체마다 하나. */
export const AdminSmtPoOrder = z.object({
  kind: z.enum(['pcb', 'parts', 'stencil']),
  poId: z.number(),
  partnerName: z.string(),
  /** 이 발주서만 놓고 본 지금. */
  state: z.enum(SMT_PO_ROW_STATES),
  /** 품목 수 — 부품만. */
  itemCount: z.number().int().nullable(),
  issuedAt: z.string(),
  /** 발주가(원) — 원화 환산값이 없으면 null. */
  amount: z.number().nullable(),
  receivedAt: z.string().nullable(),
  /** 운송사 — 선적을 만들었고 적었을 때만. */
  carrier: z.string().nullable(),
});
export type AdminSmtPoOrderType = z.infer<typeof AdminSmtPoOrder>;

/** 고객에게 물은 회차 — 가장 최근 것 하나(취소한 회차는 빼고). 문구형(옛 방식)은 질문 하나로 편다. */
export const AdminSmtPoEqReview = z.object({
  status: PcbEqReviewStatus,
  /** 문항형의 몇 번째 회차인가. 문구형은 null. */
  roundNo: z.number().int().nullable(),
  requestedAt: z.string(),
  answeredAt: z.string().nullable(),
  /** 회신을 협력사에 전달한 시각. */
  forwardedAt: z.string().nullable(),
  items: z.array(
    z.object({
      question: z.string(),
      /** 고객이 고른 답(선택지의 글). 아직이면 null. */
      answer: z.string().nullable(),
      /** 고객이 덧붙인 글. */
      comment: z.string().nullable(),
    }),
  ),
});
export type AdminSmtPoEqReviewType = z.infer<typeof AdminSmtPoEqReview>;

/** 협력사의 제조 확인 — PCB 는 EQ, 메탈마스크는 확인. 발주한 줄마다 하나. 읽기만 한다(승인 · 전달은 그 Case 에서). */
export const AdminSmtPoEq = z.object({
  kind: z.enum(['pcb', 'stencil']),
  /** 그 트랙의 Case(스펙) 번호. */
  refId: z.number(),
  /** 협력사가 승인을 요청한 시각(마지막 회차). */
  requestedAt: z.string().nullable(),
  /** 관리자가 승인한 시각 — 지금 승인된 상태일 때만. */
  approvedAt: z.string().nullable(),
  /** 협력사가 올린 첨부 수. */
  fileCount: z.number().int(),
  review: AdminSmtPoEqReview.nullable(),
});
export type AdminSmtPoEqType = z.infer<typeof AdminSmtPoEq>;

export const AdminSmtPoDetail = z.object({
  item: AdminSmtPoBoardItem,
  orders: z.array(AdminSmtPoOrder),
  eqs: z.array(AdminSmtPoEq),
});
export type AdminSmtPoDetailType = z.infer<typeof AdminSmtPoDetail>;

export const AdminSmtPoDetailResponse = z.object({ result: z.literal(true), data: AdminSmtPoDetail });
export type AdminSmtPoDetailResponseType = z.infer<typeof AdminSmtPoDetailResponse>;
