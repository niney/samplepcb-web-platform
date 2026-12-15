import { z } from 'zod';

// ── SMT 의뢰의 클레임 · A/S (docs/SMARTSMT_INTEGRATION.md §13.14) ─────────────────────────────
// 고객에게 배송한 SMT 주문의 문제(조립 불량 · 부품 · PCB · 파손 · 수량)를 접수 → 검토 → 종결(재작업 · 환불 협의 · 안내) 또는 처리 불가.
// PCB 클레임(pcb-claim.ts)과 같은 틀이다 — 값이 같아도 사전을 나눈다(트랙 간 어휘 격리).
//   · 접수는 배송이 시작된 주문에서만(배송 · 완료). 의뢰마다 열린 클레임은 1건.
//   · 접수가 주문 취소 · 환불을 자동으로 실행하지 않는다 — 판정과 기록이다.
//   · 재작업은 samplepcb 가 직접 한다 — 그 진행(회수 대기 → 회수 입고 → 재작업 중 → 재발송)을 클레임에 적는다.
//   · 원인이 PCB · 부품 협력사에 있으면 그 파트의 Case 에서 협력사와 따로 다룬다(이 클레임은 고객 ↔ samplepcb 축).

export const SMT_CLAIM_STATUSES = ['open', 'reviewing', 'resolved', 'rejected'] as const;
export type SmtClaimStatus = (typeof SMT_CLAIM_STATUSES)[number];

export const SMT_CLAIM_STATUS_LABELS: Readonly<Record<SmtClaimStatus, string>> = {
  open: '접수됨',
  reviewing: '검토 중',
  resolved: '처리 완료',
  rejected: '처리 불가',
};

/** 진행 중(열린) 클레임인가 — 접수됨 · 검토 중. */
export const isSmtClaimActive = (status: string): boolean => status === 'open' || status === 'reviewing';

export const SMT_CLAIM_KINDS = ['assembly', 'part', 'pcb', 'damaged', 'shortage', 'other'] as const;
export type SmtClaimKind = (typeof SMT_CLAIM_KINDS)[number];

export const SMT_CLAIM_KIND_LABELS: Readonly<Record<SmtClaimKind, string>> = {
  assembly: '조립 불량(납땜 · 미실장 · 틀어짐)',
  part: '부품 문제(오삽 · 누락 · 불량)',
  pcb: 'PCB 불량',
  damaged: '파손',
  shortage: '수량 부족',
  other: '기타',
};

/** 고객이 바라는 처리 — 참고값이다(판정은 담당자가 한다). */
export const SMT_CLAIM_REMEDIES = ['rework', 'refund', 'consult'] as const;
export type SmtClaimRemedy = (typeof SMT_CLAIM_REMEDIES)[number];

export const SMT_CLAIM_REMEDY_LABELS: Readonly<Record<SmtClaimRemedy, string>> = {
  rework: '재작업 · 수리 희망',
  refund: '환불 희망',
  consult: '상담 요청',
};

/** 귀책 — 담당자의 판정. */
export const SMT_CLAIM_FAULT_TYPES = ['assembly', 'material', 'customer', 'shipping_damage', 'unknown'] as const;
export type SmtClaimFaultType = (typeof SMT_CLAIM_FAULT_TYPES)[number];

export const SMT_CLAIM_FAULT_LABELS: Readonly<Record<SmtClaimFaultType, string>> = {
  assembly: '조립 과실',
  material: '자재 불량(PCB · 부품)',
  customer: '고객 자료 · 사급 자재',
  shipping_damage: '배송 중 파손',
  unknown: '판단 불가',
};

/** 종결 방식. */
export const SMT_CLAIM_RESOLUTIONS = ['rework', 'refund_coordination', 'guidance'] as const;
export type SmtClaimResolution = (typeof SMT_CLAIM_RESOLUTIONS)[number];

export const SMT_CLAIM_RESOLUTION_LABELS: Readonly<Record<SmtClaimResolution, string>> = {
  rework: '재작업(A/S)',
  refund_coordination: '환불 협의',
  guidance: '안내 · 상담 종결',
};

/**
 * 재작업(A/S) 진행 — 재작업으로 종결한 클레임에만 있다. 한 칸씩 올리고 내린다.
 *  waiting_return 회수 대기(고객이 보낸다) → returned 회수 입고 → reworking 재작업 중 → shipped 재발송
 */
export const SMT_REWORK_STAGES = ['waiting_return', 'returned', 'reworking', 'shipped'] as const;
export type SmtReworkStage = (typeof SMT_REWORK_STAGES)[number];

export const SMT_REWORK_STAGE_LABELS: Readonly<Record<SmtReworkStage, string>> = {
  waiting_return: '회수 대기',
  returned: '회수 입고',
  reworking: '재작업 중',
  shipped: '재발송 완료',
};

/**
 * 접수할 수 없는 이유.
 *  NO_ORDER        주문되지 않은 의뢰
 *  LINE_CLOSED     취소된 주문
 *  NOT_DELIVERED   아직 배송 전
 *  ACTIVE_CLAIM    이미 진행 중인 접수가 있다
 */
export const SMT_CLAIM_ELIGIBILITY_REASONS = ['NO_ORDER', 'LINE_CLOSED', 'NOT_DELIVERED', 'ACTIVE_CLAIM'] as const;
export type SmtClaimEligibilityReason = (typeof SMT_CLAIM_ELIGIBILITY_REASONS)[number];

export const SMT_CLAIM_ELIGIBILITY_LABELS: Readonly<Record<SmtClaimEligibilityReason, string>> = {
  NO_ORDER: '주문된 건만 접수할 수 있습니다.',
  LINE_CLOSED: '취소된 주문은 접수할 수 없습니다.',
  NOT_DELIVERED: '배송이 시작된 뒤에 접수할 수 있습니다.',
  ACTIVE_CLAIM: '이미 진행 중인 접수가 있습니다.',
};

/**
 * 처리할 수 없는 이유(관리자).
 *  NOT_FOUND           없는 클레임 · 없는 의뢰
 *  STALE_CLAIM         그사이 다른 사람이 먼저 처리했다(expectedVersion 불일치)
 *  INVALID_TRANSITION  지금 상태에서 할 수 없는 처리 · 재작업 단계는 한 칸씩
 *  NOT_REWORK          재작업으로 종결한 클레임이 아니다
 *  QTY_EXCEEDS_ORDER   문제 수량이 주문 수량을 넘는다
 */
export const SMT_CLAIM_ERRORS = ['NOT_FOUND', 'STALE_CLAIM', 'INVALID_TRANSITION', 'NOT_REWORK', 'QTY_EXCEEDS_ORDER', ...SMT_CLAIM_ELIGIBILITY_REASONS] as const;
export type SmtClaimError = (typeof SMT_CLAIM_ERRORS)[number];

export const SMT_CLAIM_ERROR_LABELS: Readonly<Record<SmtClaimError, string>> = {
  ...SMT_CLAIM_ELIGIBILITY_LABELS,
  NOT_FOUND: '클레임을 찾을 수 없습니다.',
  STALE_CLAIM: '다른 관리자가 먼저 처리했습니다. 최신 상태를 다시 확인해 주세요.',
  INVALID_TRANSITION: '지금 상태에서는 요청한 처리를 진행할 수 없습니다.',
  NOT_REWORK: '재작업으로 종결한 클레임에서만 재작업 진행을 적을 수 있습니다.',
  QTY_EXCEEDS_ORDER: '문제 수량은 주문 수량을 넘을 수 없습니다.',
};

export const SMT_CLAIM_EVENT_ACTIONS = ['submitted', 'review_started', 'resolved', 'rejected', 'rework'] as const;
export type SmtClaimEventAction = (typeof SMT_CLAIM_EVENT_ACTIONS)[number];

export const SmtClaimEvent = z.object({
  id: z.number(),
  action: z.enum(SMT_CLAIM_EVENT_ACTIONS),
  actorRole: z.enum(['customer', 'admin']),
  actorMbId: z.string(),
  /** 상태 전이는 클레임 상태, rework 는 재작업 단계. */
  fromStatus: z.string().nullable(),
  toStatus: z.string(),
  note: z.string().nullable(),
  /** ISO 시각 */
  createdAt: z.string(),
});
export type SmtClaimEventType = z.infer<typeof SmtClaimEvent>;

export const SmtClaimFile = z.object({
  fileId: z.number(),
  name: z.string(),
  size: z.number(),
  /** CUSTOMER | ADMIN */
  uploadedBy: z.string().nullable(),
  uploadedAt: z.string(),
});
export type SmtClaimFileType = z.infer<typeof SmtClaimFile>;

export const SmtClaimView = z.object({
  id: z.number(),
  /** sp_smt_order.id */
  orderRowId: z.number(),
  orderId: z.string(),
  title: z.string(),
  /** 관리자 상세로 가는 견적 행 번호 — 주문한 견적, 없으면 마지막 견적. */
  quoteRowId: z.number().nullable(),
  mbId: z.string(),
  odId: z.string(),
  status: z.enum(SMT_CLAIM_STATUSES),
  kind: z.enum(SMT_CLAIM_KINDS),
  description: z.string(),
  /** 주문 수량(박제) — 모르면 0. */
  orderedQty: z.number(),
  affectedQty: z.number(),
  requestedRemedy: z.enum(SMT_CLAIM_REMEDIES),
  version: z.number(),
  createdByRole: z.enum(['customer', 'admin']),
  adminResponse: z.string().nullable(),
  faultType: z.enum(SMT_CLAIM_FAULT_TYPES).nullable(),
  resolutionKind: z.enum(SMT_CLAIM_RESOLUTIONS).nullable(),
  chargeAmount: z.number().nullable(),
  refundAmount: z.number().nullable(),
  reworkStatus: z.enum(SMT_REWORK_STAGES).nullable(),
  /** ISO 시각 */
  submittedAt: z.string(),
  reviewStartedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  files: z.array(SmtClaimFile),
  events: z.array(SmtClaimEvent),
});
export type SmtClaimViewType = z.infer<typeof SmtClaimView>;

/** 할 일이 남은 클레임인가 — 접수됨 · 검토 중, 그리고 재작업으로 종결했지만 아직 재발송 전(클레임 큐의 「할 일」 탭과 같은 뜻). */
export const isSmtClaimPending = (claim: Pick<SmtClaimViewType, 'status' | 'resolutionKind' | 'reworkStatus'>): boolean =>
  claim.status === 'open' ||
  claim.status === 'reviewing' ||
  (claim.status === 'resolved' && claim.resolutionKind === 'rework' && claim.reworkStatus !== null && claim.reworkStatus !== 'shipped');

export const SmtClaimEligibility = z.object({
  canSubmit: z.boolean(),
  reason: z.enum(SMT_CLAIM_ELIGIBILITY_REASONS).nullable(),
});
export type SmtClaimEligibilityType = z.infer<typeof SmtClaimEligibility>;

// ── 고객 — /api/smt/claims (소비처는 sp-php 주문내역 상세 · 마이페이지 A/S) ─────────────────

export const CustomerSmtClaimListQuery = z.object({ odId: z.string().min(1) });

/** 그 주문의 SMT 의뢰마다 — 접수할 수 있는가와 접수 내역. */
export const CustomerSmtClaimOrder = z.object({
  orderRowId: z.number(),
  title: z.string(),
  /** 주문 수량 — 모르면 0(수량 상한을 두지 않는다). */
  qty: z.number(),
  eligibility: SmtClaimEligibility,
  claims: z.array(SmtClaimView),
});
export type CustomerSmtClaimOrderType = z.infer<typeof CustomerSmtClaimOrder>;

export const CustomerSmtClaimListResponse = z.object({
  result: z.literal(true),
  data: z.object({ orders: z.array(CustomerSmtClaimOrder) }),
});
export type CustomerSmtClaimListResponseType = z.infer<typeof CustomerSmtClaimListResponse>;

export const CustomerSmtClaimMineQuery = z.object({ scope: z.enum(['open', 'all']).default('open') });

/** 주문을 가로지르는 내 SMT A/S — 접수 내역만(접수는 주문 상세에서 한다). */
export const CustomerSmtClaimMineResponse = z.object({
  result: z.literal(true),
  data: z.object({ claims: z.array(SmtClaimView), openCount: z.number() }),
});
export type CustomerSmtClaimMineResponseType = z.infer<typeof CustomerSmtClaimMineResponse>;

/** 고객 접수 — multipart(사진 동반 1회 제출)라 필드는 서버가 문자열로 받아 검증한다. */
export const SmtClaimCreateFields = z.object({
  orderRowId: z.coerce.bigint(),
  kind: z.enum(SMT_CLAIM_KINDS),
  affectedQty: z.coerce.number().int().min(1),
  description: z.string().trim().min(5).max(2000),
  requestedRemedy: z.enum(SMT_CLAIM_REMEDIES),
  /** 접수가 주문 취소 · 환불을 자동으로 실행하지 않는다는 확인. */
  acknowledge: z.literal('1'),
});
export type SmtClaimCreateFieldsType = z.infer<typeof SmtClaimCreateFields>;

export const SmtClaimResponse = z.object({
  result: z.literal(true),
  data: z.object({ claim: SmtClaimView }),
});
export type SmtClaimResponseType = z.infer<typeof SmtClaimResponse>;

// ── 관리자 — /api/admin/smt/claims ───────────────────────────────────────────────────────

/** pending = 접수됨 + 검토 중 + 재작업이 끝나지 않은 처리 완료(할 일이 남은 것). */
export const ADMIN_SMT_CLAIM_TABS = ['pending', 'open', 'reviewing', 'rework', 'closed', 'all'] as const;
export type AdminSmtClaimTab = (typeof ADMIN_SMT_CLAIM_TABS)[number];

export const AdminSmtClaimListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  tab: z.enum(ADMIN_SMT_CLAIM_TABS).default('pending'),
});
export type AdminSmtClaimListQueryType = z.infer<typeof AdminSmtClaimListQuery>;

export const AdminSmtClaimCounts = z.object({
  /** 할 일이 남은 것 — 접수됨 + 검토 중 + 재작업 진행 중. 메뉴 배지. */
  pending: z.number(),
  open: z.number(),
  reviewing: z.number(),
  /** 재작업으로 종결했고 아직 재발송 전. */
  rework: z.number(),
  /** 끝난 것 — 처리 완료(재작업이면 재발송까지) + 처리 불가. */
  closed: z.number(),
  all: z.number(),
});
export type AdminSmtClaimCountsType = z.infer<typeof AdminSmtClaimCounts>;

export const AdminSmtClaimListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(SmtClaimView),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    counts: AdminSmtClaimCounts,
  }),
});
export type AdminSmtClaimListResponseType = z.infer<typeof AdminSmtClaimListResponse>;

/** GET /api/admin/smt/orders/:id/claims — 그 의뢰의 클레임(SMT 상세의 카드). */
export const AdminSmtClaimOrderResponse = z.object({
  result: z.literal(true),
  data: z.object({
    eligibility: SmtClaimEligibility,
    /** 주문 수량 — 모르면 0. */
    qty: z.number(),
    claims: z.array(SmtClaimView),
  }),
});
export type AdminSmtClaimOrderResponseType = z.infer<typeof AdminSmtClaimOrderResponse>;

/** POST /api/admin/smt/orders/:id/claims — 대리 접수(전화 · 메일로 받은 것을 담당자가 적는다). */
export const AdminSmtClaimCreateBody = z.object({
  kind: z.enum(SMT_CLAIM_KINDS),
  affectedQty: z.number().int().min(1),
  description: z.string().trim().min(5).max(2000),
  requestedRemedy: z.enum(SMT_CLAIM_REMEDIES),
});
export type AdminSmtClaimCreateBodyType = z.infer<typeof AdminSmtClaimCreateBody>;

const ExpectedSmtClaimVersion = z.number().int().positive();

/** PATCH /api/admin/smt/claims/:id — 판정 전이. 접수됨 → 검토 중 → 처리 완료 / 처리 불가(한 방향). */
export const AdminSmtClaimTransitionBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start_review'), expectedVersion: ExpectedSmtClaimVersion }),
  z.object({
    action: z.literal('resolve'),
    expectedVersion: ExpectedSmtClaimVersion,
    resolutionKind: z.enum(SMT_CLAIM_RESOLUTIONS),
    faultType: z.enum(SMT_CLAIM_FAULT_TYPES),
    /** 고객에게 보이는 판정 회신. */
    response: z.string().trim().min(5).max(2000),
    chargeAmount: z.number().int().min(0).optional(),
    refundAmount: z.number().int().min(0).optional(),
  }),
  z.object({
    action: z.literal('reject'),
    expectedVersion: ExpectedSmtClaimVersion,
    faultType: z.enum(SMT_CLAIM_FAULT_TYPES).optional(),
    response: z.string().trim().min(5).max(2000),
  }),
]);
export type AdminSmtClaimTransitionBodyType = z.infer<typeof AdminSmtClaimTransitionBody>;

/** POST /api/admin/smt/claims/:id/rework — 재작업 진행을 한 칸 올리거나 내린다. */
export const AdminSmtClaimReworkBody = z.object({
  to: z.enum(SMT_REWORK_STAGES),
  expectedVersion: ExpectedSmtClaimVersion,
  /** 회수 운송장 · 재작업 내용 · 재발송 송장 등. */
  note: z.string().trim().max(500).optional(),
});
export type AdminSmtClaimReworkBodyType = z.infer<typeof AdminSmtClaimReworkBody>;
