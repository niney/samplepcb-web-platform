import { z } from 'zod';

// ── 관리자 — SMT 작업지시서 (docs/SMARTSMT_INTEGRATION.md §23.6) ──────────────────────────────────────
// 「생산·납품」의 자재 검수가 하는 일이다: 들어온 자재가 만들 것과 맞는지 작업지시서의 줄마다 확인하고, 모두 확인해야 키팅으로 넘어간다.
// 양식은 SmartSMT 의 「작업지시서 양식 0.1」(2026-12-16)이다. 부품 줄은 주문한 견적서가 정하고(무엇을 몇 개 실장하나), SmartSMT 에 없는
// 구매수량 · 구매처 · 잔여수량 · PKG 는 우리 발주와 BOM Case 에서 채운다. 저장하는 것은 줄마다의 확인과 작업예정일뿐이다.
//
// 「모두 입고」는 발주한 것이 다 왔다는 뜻이지 BOM 의 부품이 다 있다는 뜻이 아니다 — 발주하지 않은 부품은 여기서 드러난다.

/**
 * 줄의 상태.
 *  ok         넉넉하다
 *  short      산 것이 소요보다 적다(협력사가 신고한 부족분은 뺀다)
 *  unordered  우리가 사야 하는데 발주가 없다
 *  customer   고객이 보낸다(사급) — 몇 개 왔는지는 적힌 곳이 없다
 */
export const SMT_WORK_LINE_STATES = ['ok', 'short', 'unordered', 'customer'] as const;
export type SmtWorkLineState = (typeof SMT_WORK_LINE_STATES)[number];

/** 확인할 때 사유를 적어야 하는 줄인가 — 보유 재고를 쓴다 · 실장하지 않기로 했다처럼, 모자란데 넘어가는 까닭을 남긴다. */
export const smtWorkNeedsNote = (state: SmtWorkLineState): boolean => state === 'short' || state === 'unordered';

export const AdminSmtWorkCheck = z.object({
  /** ISO 시각 */
  at: z.string(),
  by: z.string(),
  note: z.string().nullable(),
});
export type AdminSmtWorkCheckType = z.infer<typeof AdminSmtWorkCheck>;

export const AdminSmtWorkLine = z.object({
  /** 의뢰 안에서 줄을 가리키는 이름 — pcb · stencil · l<견적서 부품 줄의 자리>. */
  key: z.string(),
  /** 양식의 부품 줄(part)과, 양식에는 없지만 함께 확인하는 PCB · 메탈마스크. */
  kind: z.enum(['pcb', 'stencil', 'part']),
  /** 순번 — 부품 줄만. */
  no: z.number().int().nullable(),
  mount: z.enum(['SMT', 'THT']).nullable(),
  /** 실제로 산 품번. 사지 않았으면 BOM Case 에서 고른 품번 → 견적서의 품번 → BOM 표기. */
  partNo: z.string(),
  /** BOM 에 적힌 이름 — 품번과 다를 때만. */
  bomName: z.string().nullable(),
  /** 실장하는 자리 — 고객이 미실장으로 바꾼 자리는 뺐다(그 자리는 ncLines 에 있다). */
  refs: z.array(z.string()),
  package: z.string().nullable(),
  /** 보드 1장에 드는 수. PCB · 메탈마스크는 null. */
  setQty: z.number().int().nullable(),
  /** 소요수량 = 세트수량 × 작업수량. */
  needQty: z.number().int(),
  /** 우리가 사는가(도급) · 고객이 보내는가(사급). */
  supply: z.enum(['turnkey', 'customer']),
  /** 구매수량 — 사급이거나 셀 수 없으면 null. */
  boughtQty: z.number().int().nullable(),
  /** 잔여수량 = 구매 − 소요. */
  leftQty: z.number().int().nullable(),
  /** 구매처 — 여럿이면 ' · ' 로 잇는다. 없으면 빈 글자. */
  vendor: z.string(),
  /** 단가(원, 부가세 별도) — 발주 단가, 없으면 견적 단가. */
  unitPrice: z.number().nullable(),
  state: z.enum(SMT_WORK_LINE_STATES),
  /**
   * 실장하지 않는 부품일 수 있다 — SmartSMT 가 구매에서 뺐는데(match EXCLUDED) 미실장(NC)으로 보내지는 않은 줄.
   * BOM 의 NC · DNP 표시가 이렇게 오고, 소켓 · 나사처럼 정말 끼우는 것도 있어 사람이 본다. 수량에서 빼지 않는다.
   */
  checkMount: z.boolean().default(false),
  /** 확인이 묶이는 내용(품번 · 소요수량) — 확인할 때 그대로 돌려보낸다. 그사이 바뀌었으면 서버가 받지 않는다. */
  basis: z.string(),
  /** 확인 — 아직이거나, 확인한 뒤 품번 · 소요가 바뀌었으면 null. */
  check: AdminSmtWorkCheck.nullable(),
});
export type AdminSmtWorkLineType = z.infer<typeof AdminSmtWorkLine>;

/** 미실장(NC) 줄 — 보드에 올리지 않는 부품. 어느 자리를 비워 두는지 알리려고 적을 뿐, 챙길 자재가 없어 확인하지 않는다. */
export const AdminSmtWorkNcLine = z.object({
  key: z.string(),
  /** 순번 — 실장하는 부품 다음 번호로 잇는다. */
  no: z.number().int(),
  partNo: z.string(),
  refs: z.array(z.string()),
  package: z.string().nullable(),
});
export type AdminSmtWorkNcLineType = z.infer<typeof AdminSmtWorkNcLine>;

/** 확인이 어디까지 됐나 — 생산 카드 · 목록 · 발주 화면이 같은 수를 쓴다. */
export const AdminSmtWorkProgress = z.object({
  /** 확인한 줄 수 / 확인할 줄 수. */
  done: z.number().int(),
  total: z.number().int(),
  /** 아직 확인하지 않은 줄 가운데 발주하지 않은 부품 · 모자란 부품의 종수. */
  unordered: z.number().int(),
  short: z.number().int(),
  /** 확인한 줄 가운데 사유를 적은 줄(모자람 · 미발주를 알고 넘긴 줄) — 검수 이력으로 남는다. */
  noted: z.number().int().default(0),
});
export type AdminSmtWorkProgressType = z.infer<typeof AdminSmtWorkProgress>;

export const AdminSmtWorkOrder = z.object({
  /** sp_smt_order.id */
  orderRowId: z.number(),
  orderId: z.string(),
  /** 양식의 제목 — '샘플보드제작(MULTI_MAIN_REV0) 6pcs'. */
  heading: z.string(),
  /** 견적일자 'YYYY-MM-DD'. */
  madeOn: z.string().nullable(),
  customerName: z.string(),
  /** 매출일자 — 결제 확인일 'YYYY-MM-DD'. */
  paidOn: z.string().nullable(),
  /** 작업예정일 'YYYY-MM-DD' — 담당자가 적는다. */
  plannedOn: z.string().nullable(),
  /** 작업수량(제작 + 예비 세트). */
  sets: z.number().int().nullable(),
  sides: z.enum(['SINGLE', 'DOUBLE']).nullable(),
  /** 부품 도급 금액(원, 부가세 별도) — 정해지지 않았으면 null. */
  partsAmount: z.number().nullable(),
  /** 부품을 모두 고객이 보낸다. */
  partsSupplied: z.boolean(),
  smtKinds: z.number().int(),
  /** 실장점수 — SMT 줄의 세트수량 합(보드 1장). 견적의 실장 단가에 쓴 점수와 달리 수삽을 세지 않는다. */
  points: z.number().int(),
  thtKinds: z.number().int(),
  /** 수삽 핀 수(보드 1장) — 모르는 부품이 있으면 null. */
  pins: z.number().int().nullable(),
  /** 확인할 줄 — 실장하는 부품과 PCB · 메탈마스크. */
  lines: z.array(AdminSmtWorkLine),
  /** 미실장(NC) 줄 — 종수 · 점수 · 확인 수에 들지 않는다. */
  ncLines: z.array(AdminSmtWorkNcLine),
  progress: AdminSmtWorkProgress,
  /** 확인 · 작업예정일을 바꿀 수 있는가 — 취소됐거나 배송한 의뢰는 보기만 한다. */
  editable: z.boolean(),
});
export type AdminSmtWorkOrderType = z.infer<typeof AdminSmtWorkOrder>;

/** GET /api/admin/smt/orders/:id/work-order — 결제된, 조립을 시킨 의뢰에만 있다(아니면 404). 아래 두 주소도 이 모양으로 답한다. */
export const AdminSmtWorkOrderResponse = z.object({ result: z.literal(true), data: AdminSmtWorkOrder });
export type AdminSmtWorkOrderResponseType = z.infer<typeof AdminSmtWorkOrderResponse>;

/** POST /api/admin/smt/orders/:id/work-order/checks — 줄을 확인하거나 확인을 푼다(여러 줄을 한 번에). */
export const AdminSmtWorkCheckBody = z.object({
  lines: z.array(z.object({ key: z.string().max(16), basis: z.string().max(400) })).min(1).max(2000),
  checked: z.boolean(),
  /** 모자라거나 발주하지 않은 줄을 확인할 때는 꼭 적는다. 보낸 줄 모두에 적힌다. */
  note: z.string().trim().max(500).optional(),
});
export type AdminSmtWorkCheckBodyType = z.infer<typeof AdminSmtWorkCheckBody>;

/** PUT /api/admin/smt/orders/:id/work-order/plan — 작업예정일을 적거나 지운다(null). */
export const AdminSmtWorkPlanBody = z.object({
  plannedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((text) => !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text), '없는 날짜입니다')
    .nullable(),
});
export type AdminSmtWorkPlanBodyType = z.infer<typeof AdminSmtWorkPlanBody>;

/**
 * 확인 · 작업예정일을 바꿀 수 없는 이유.
 *  NOT_FOUND      없는 의뢰
 *  NOT_PAID       결제 전이거나 주문이 취소됐다
 *  NOT_ASSEMBLED  조립을 시키지 않은 의뢰 — 작업지시서가 없다
 *  ORDER_SHIPPED  이미 고객에게 배송했다
 *  LINE_CHANGED   그사이 품번 · 소요수량이 바뀌었거나 없는 줄이다
 *  NOTE_REQUIRED  모자라거나 발주하지 않은 줄은 사유를 적는다
 */
export const SMT_WORK_CHECK_ERRORS = ['NOT_FOUND', 'NOT_PAID', 'NOT_ASSEMBLED', 'ORDER_SHIPPED', 'LINE_CHANGED', 'NOTE_REQUIRED'] as const;
export type SmtWorkCheckError = (typeof SMT_WORK_CHECK_ERRORS)[number];
export const SMT_WORK_CHECK_ERROR_LABELS: Readonly<Record<SmtWorkCheckError, string>> = {
  NOT_FOUND: '의뢰를 찾을 수 없습니다',
  NOT_PAID: '결제된 의뢰가 아닙니다',
  NOT_ASSEMBLED: '조립을 시키지 않은 의뢰에는 작업지시서가 없습니다',
  ORDER_SHIPPED: '이미 고객에게 배송한 주문입니다 — 작업지시서를 바꿀 수 없습니다',
  LINE_CHANGED: '그사이 품번이나 수량이 바뀐 줄이 있습니다 — 화면을 새로 고쳐 다시 확인해 주세요',
  NOTE_REQUIRED: '모자라거나 발주하지 않은 부품은 사유를 적어 주세요',
};
