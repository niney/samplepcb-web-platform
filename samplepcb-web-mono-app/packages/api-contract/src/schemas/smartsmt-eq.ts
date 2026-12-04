import { z } from 'zod';

// ── SMT 의뢰의 고객 확인 요청 (docs/SMARTSMT_INTEGRATION.md §13.9) ───────────────────────────
// 한 회차형이다: 담당자가 확인할 것을 적어 보낸다 → 고객이 주문내역에서 항목마다 회신한다 → 담당자가 확인을 마친다.
// 더 물을 것이 있으면 새 요청을 만든다(회차를 잇지 않는다). 금액은 다루지 않는다 — 결제 뒤에는 확정본이 동결이다(§13 결정 ④).
//   · 조립(assembly) — SMT 담당자가 조립 전후에 묻는다(실장 방향 · 미실장 · 대체품 …).
//   · 부품(parts)    — 부품 담당자가 스마트 BOM 의 Case 에서 묻는다. 스마트 BOM 의 「결제 후 부품 확인」(추가 결제 · 환불)은
//                      SMT 건에 쓰지 않는다 — 고객이 결제한 것은 SMT 주문 한 줄이다.
// PCB 제조 확인은 PCB 트랙의 것을 그대로 쓴다(협력사 EQ · 그림 · 협력사 전달이 거기 있다) — 고객만 SMT 의뢰의 주인으로 읽는다.

export const SMT_EQ_TOPICS = ['assembly', 'parts'] as const;
export type SmtEqTopic = (typeof SMT_EQ_TOPICS)[number];

export const SMT_EQ_TOPIC_LABELS: Readonly<Record<SmtEqTopic, string>> = { assembly: '조립', parts: '부품' };

export const SMT_EQ_STATUSES = ['requested', 'answered', 'closed', 'canceled'] as const;
export type SmtEqStatus = (typeof SMT_EQ_STATUSES)[number];

/** 관리자 어휘. */
export const SMT_EQ_STATUS_LABELS: Readonly<Record<SmtEqStatus, string>> = {
  requested: '회신 대기',
  answered: '회신 옴',
  closed: '확인 완료',
  canceled: '요청 취소',
};

/** 고객 어휘 — sp-php(extend/sp_smt_eq.extend.php)가 같은 말을 쓴다(수동 동기). */
export const SMT_EQ_CUSTOMER_STATUS_LABELS: Readonly<Record<SmtEqStatus, string>> = {
  requested: '확인 대기',
  answered: '회신 완료',
  closed: '확인 완료',
  canceled: '요청 취소',
};

/** 아직 끝나지 않은 요청 — 조립을 앞으로 올리기 전에 정리한다. */
export const isSmtEqOpen = (status: SmtEqStatus): boolean => status === 'requested' || status === 'answered';

export const SMT_EQ_MAX_ITEMS = 20;
export const SMT_EQ_QUESTION_MAX = 1000;
export const SMT_EQ_ANSWER_MAX = 2000;

export const SmtEqItem = z.object({
  question: z.string(),
  /** 회신 전 null. */
  answer: z.string().nullable(),
});
export type SmtEqItemType = z.infer<typeof SmtEqItem>;

/**
 * 요청을 만들거나 바꿀 수 없는 이유.
 *  NOT_FOUND         없는 의뢰 · 없는 요청
 *  NOT_ORDERED       주문 전 — 고객이 회신할 주문내역이 없다
 *  ORDER_CLOSED      주문이 취소됐다
 *  NO_OWNER          의뢰의 주인(회원)을 모른다
 *  NOT_REQUESTED     회신 대기가 아니다(이미 회신했거나 끝났다)
 *  ALREADY_CLOSED    이미 끝난 요청이다
 *  NOTE_REQUIRED     회신 없이 확인을 마칠 때는 메모를 적는다
 *  VERSION_CONFLICT  그사이 내용이 바뀌었다
 *  BAD_ANSWERS       항목 수와 회신 수가 다르다 · 빈 회신이 있다
 */
export const SMT_EQ_ERRORS = [
  'NOT_FOUND',
  'NOT_ORDERED',
  'ORDER_CLOSED',
  'NO_OWNER',
  'NOT_REQUESTED',
  'ALREADY_CLOSED',
  'NOTE_REQUIRED',
  'VERSION_CONFLICT',
  'BAD_ANSWERS',
] as const;
export type SmtEqError = (typeof SMT_EQ_ERRORS)[number];

export const SMT_EQ_ERROR_LABELS: Readonly<Record<SmtEqError, string>> = {
  NOT_FOUND: '확인 요청을 찾을 수 없습니다',
  NOT_ORDERED: '주문된 의뢰에서만 고객에게 확인을 요청할 수 있습니다',
  ORDER_CLOSED: '주문이 취소됐습니다',
  NO_OWNER: '의뢰의 고객(회원)을 알 수 없어 확인을 요청할 수 없습니다',
  NOT_REQUESTED: '이미 처리된 확인 요청입니다 — 화면을 새로 고쳐 주세요',
  ALREADY_CLOSED: '이미 끝난 확인 요청입니다',
  NOTE_REQUIRED: '회신을 받지 않고 마칠 때는 확인한 내용을 메모로 적어 주세요',
  VERSION_CONFLICT: '그사이 내용이 바뀌었습니다 — 화면을 새로 고쳐 주세요',
  BAD_ANSWERS: '모든 항목에 회신을 적어 주세요',
};

// ── 관리자 ───────────────────────────────────────────────────────────────────────────────

export const AdminSmtEq = z.object({
  id: z.number(),
  /** sp_smt_order.id */
  orderRowId: z.number(),
  orderId: z.string(),
  title: z.string(),
  /** 상세로 가는 견적 행 번호 — 주문한 견적, 없으면 마지막 견적. */
  quoteRowId: z.number().nullable(),
  ownerMbId: z.string().nullable(),
  ownerName: z.string().nullable(),
  topic: z.enum(SMT_EQ_TOPICS),
  status: z.enum(SMT_EQ_STATUSES),
  message: z.string(),
  items: z.array(SmtEqItem),
  requestedBy: z.string(),
  /** ISO 시각 */
  requestedAt: z.string(),
  answeredBy: z.string().nullable(),
  answeredAt: z.string().nullable(),
  closedBy: z.string().nullable(),
  closedAt: z.string().nullable(),
  closeNote: z.string().nullable(),
  version: z.number(),
});
export type AdminSmtEqType = z.infer<typeof AdminSmtEq>;

/** GET /api/admin/smt/orders/:id/eqs — 그 의뢰의 확인 요청(최신 먼저). :id 는 의뢰 행 번호. */
export const AdminSmtEqOrderQuery = z.object({
  topic: z.enum(SMT_EQ_TOPICS).optional(),
});
export const AdminSmtEqOrderResponse = z.object({
  result: z.literal(true),
  data: z.object({
    eqs: z.array(AdminSmtEq),
    /** 새 요청을 만들 수 없는 이유(NOT_ORDERED · ORDER_CLOSED · NO_OWNER). 만들 수 있으면 null. */
    blockReason: z.string().nullable(),
    /** 영카트 주문 번호 — 고객 주문내역. 주문 전이면 null. */
    odId: z.string().nullable(),
  }),
});
export type AdminSmtEqOrderResponseType = z.infer<typeof AdminSmtEqOrderResponse>;

const question = z.string().trim().min(1).max(SMT_EQ_QUESTION_MAX);

/** POST /api/admin/smt/orders/:id/eqs — 확인할 것을 적어 고객에게 보낸다(만들면 곧 나간다). */
export const AdminSmtEqCreateBody = z.object({
  topic: z.enum(SMT_EQ_TOPICS),
  message: z.string().trim().max(2000).optional(),
  questions: z.array(question).min(1).max(SMT_EQ_MAX_ITEMS),
});
export type AdminSmtEqCreateBodyType = z.infer<typeof AdminSmtEqCreateBody>;

/** POST /api/admin/smt/eqs/:id/close — 확인을 마친다. 회신 없이 마치면(전화로 확인) note 가 필요하다. */
export const AdminSmtEqCloseBody = z.object({
  note: z.string().trim().max(1000).optional(),
});
export type AdminSmtEqCloseBodyType = z.infer<typeof AdminSmtEqCloseBody>;

export const AdminSmtEqResponse = z.object({
  result: z.literal(true),
  data: z.object({ eq: AdminSmtEq }),
});
export type AdminSmtEqResponseType = z.infer<typeof AdminSmtEqResponse>;

/** GET /api/admin/smt/eqs — 의뢰를 가로지르는 목록(SMT 메뉴의 확인 요청 탭). */
export const ADMIN_SMT_EQ_TABS = ['requested', 'answered', 'done', 'all'] as const;
export type AdminSmtEqTab = (typeof ADMIN_SMT_EQ_TABS)[number];

export const AdminSmtEqListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  tab: z.enum(ADMIN_SMT_EQ_TABS).default('answered'),
});
export type AdminSmtEqListQueryType = z.infer<typeof AdminSmtEqListQuery>;

export const AdminSmtEqCounts = z.object({
  requested: z.number(),
  answered: z.number(),
  done: z.number(),
  all: z.number(),
});
export type AdminSmtEqCountsType = z.infer<typeof AdminSmtEqCounts>;

export const AdminSmtEqListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminSmtEq),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    counts: AdminSmtEqCounts,
  }),
});
export type AdminSmtEqListResponseType = z.infer<typeof AdminSmtEqListResponse>;

// ── 고객 (sp-php 주문내역 상세 · 마이페이지가 서버사이드에서 부른다) ─────────────────────────────

export const CustomerSmtEq = z.object({
  id: z.number(),
  /** 의뢰 이름. */
  projectName: z.string(),
  topic: z.enum(SMT_EQ_TOPICS),
  status: z.enum(SMT_EQ_STATUSES),
  message: z.string(),
  items: z.array(SmtEqItem),
  requestedAt: z.string(),
  answeredAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  version: z.number(),
  /** 영카트 주문 번호 — 주문내역 딥링크. */
  odId: z.string().nullable(),
});
export type CustomerSmtEqType = z.infer<typeof CustomerSmtEq>;

/** GET /api/smt/eqs?odId= — 그 주문의 확인 요청. */
export const CustomerSmtEqListQuery = z.object({ odId: z.string().trim().min(1).max(40) });
export const CustomerSmtEqListResponse = z.object({
  result: z.literal(true),
  data: z.object({ eqs: z.array(CustomerSmtEq) }),
});
export type CustomerSmtEqListResponseType = z.infer<typeof CustomerSmtEqListResponse>;

/** GET /api/smt/eqs/mine?scope=open|all — 주문을 가로지르는 내 확인 요청(마이페이지). */
export const CustomerSmtEqMineQuery = z.object({ scope: z.enum(['open', 'all']).default('open') });
export const CustomerSmtEqMineResponse = z.object({
  result: z.literal(true),
  data: z.object({ eqs: z.array(CustomerSmtEq), openCount: z.number() }),
});
export type CustomerSmtEqMineResponseType = z.infer<typeof CustomerSmtEqMineResponse>;

/** POST /api/smt/eqs/:id/answer — 항목마다 회신한다(물은 순서대로, 빈 회신 없이). 한 번만 낸다. */
export const CustomerSmtEqAnswerBody = z.object({
  expectedVersion: z.number().int(),
  answers: z.array(z.string().trim().max(SMT_EQ_ANSWER_MAX)).min(1).max(SMT_EQ_MAX_ITEMS),
});
export type CustomerSmtEqAnswerBodyType = z.infer<typeof CustomerSmtEqAnswerBody>;

export const CustomerSmtEqAnswerResponse = z.object({
  result: z.literal(true),
  data: z.object({ eq: CustomerSmtEq }),
});
export type CustomerSmtEqAnswerResponseType = z.infer<typeof CustomerSmtEqAnswerResponse>;
