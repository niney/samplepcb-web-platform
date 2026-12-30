import { z } from 'zod';
import { AdminSmtInspectionHold, AdminSmtInspectionStates } from './smartsmt-inspection';
import { AdminSmtWorkProgress } from './smartsmt-work-order';

// SmartSMT 의뢰의 주문 · 결제 전환 (docs/SMARTSMT_INTEGRATION.md §13).
//
// 담당자가 확정한 의뢰 하나를 영카트 카트 1행으로 담아 주문 · 결제한다(부품 BOM 견적과 같은 방식).
//   · 금액 = 확정 합계(부가세 포함) — 배송 블록이 이미 들어 있어 주문서에서 배송비를 더하지 않는다.
//   · 주문 · 결제 상태는 저장하지 않는다 — sp_smt_order.ctId 로 카트 줄을 찾아 그때그때 읽는다.
//   · 주문된 의뢰는 잠긴다: 그 견적의 확정을 바꿀 수 없고, 주문을 지울 수 없고, 새 견적을 받지 않는다.
//     고치려면 주문을 먼저 취소한다(수량 · 사양이 바뀌면 새 의뢰).
//
// PCB · 부품 견적과 섞어 주문하지 않는다(같은 유형끼리만 — 견적관리 화면이 막는다).

/** 카트 줄에서 읽은 주문 상태 — none 담지 않음 · cart 장바구니 · ordered 주문됨 · canceled 주문 취소(다시 주문할 수 있다). */
export const SMT_SHOP_ORDER_STATES = ['none', 'cart', 'ordered', 'canceled'] as const;
export type SmtShopOrderState = (typeof SMT_SHOP_ORDER_STATES)[number];

export const SMT_SHOP_ORDER_STATE_LABELS: Readonly<Record<SmtShopOrderState, string>> = {
  none: '',
  cart: '장바구니 담김',
  ordered: '주문됨',
  canceled: '주문 취소',
};

/** 주문 금액을 받는 통화 — 영카트 주문은 원화뿐이다. */
export const SMT_ORDER_CURRENCY = 'KRW';

/**
 * 고객이 주문할 수 없는 이유.
 *  NOT_FOUND            없는 의뢰(또는 남의 의뢰)
 *  NOT_CONFIRMED        담당자 확정 전 · 확정 합계가 0 이하
 *  NOT_KRW              원화가 아닌 견적
 *  ALREADY_ORDERED      이미 주문된 의뢰
 *  ANCHOR_ITEM_MISSING  결제용 고정 상품이 없음(시드 누락)
 *  CART_INSERT_FAILED   카트 담기 실패
 *  ORDER_PAYING         그 장바구니의 주문을 영카트가 처리하고 있음(다른 탭에서 결제 중) — SMT_ORDER_PAYING
 */
export const SMT_ORDER_ERRORS = [
  'NOT_FOUND',
  'NOT_CONFIRMED',
  'NOT_KRW',
  'ALREADY_ORDERED',
  'ANCHOR_ITEM_MISSING',
  'CART_INSERT_FAILED',
  'ORDER_PAYING',
] as const;
export type SmtOrderError = (typeof SMT_ORDER_ERRORS)[number];

/** 주문된 의뢰를 고치려 할 때의 오류 코드(관리자 확정 · 삭제, 견적서 수신 · 가져오기). */
export const SMT_ORDER_LOCKED = 'ORDER_LOCKED';
export const SMT_ORDER_LOCKED_MESSAGE =
  '이미 주문된 의뢰입니다 — 견적을 바꾸려면 주문을 먼저 취소해 주세요 (수량 · 사양이 바뀌면 새 의뢰로 받습니다)';

/** 고객이 낸 주문을 영카트가 처리하는 동안(결제 승인 → 주문 저장) — 잠깐 기다렸는데도 끝나지 않으면 바꾸지 않고 이 코드로 답한다(§29.10). */
export const SMT_ORDER_PAYING = 'ORDER_PAYING';
export const SMT_ORDER_PAYING_MESSAGE = '고객이 결제를 진행하고 있습니다 — 결제가 완료되거나 취소된 뒤 다시 시도해 주세요';

/** 확정하는 사이 의뢰가 바뀌었다(새 견적 · 진행 건의 가격 · 사양 · 부품) — 바뀌기 전의 값으로 확정하지 않는다(§29.10). */
export const SMT_REVIEW_CHANGED = 'SMT_REVIEW_CHANGED';
export const SMT_REVIEW_CHANGED_MESSAGE =
  '확정하는 사이 의뢰가 바뀌었습니다(새 견적 · 진행 건의 가격 · 사양 · 부품) — 화면을 새로 고쳐 확인한 뒤 다시 확정해 주세요';

// ── 고객 — POST /api/smt/orders/order (본인 의뢰만) ──────────────────────────────────────

/** 주문할 의뢰들(SmartSMT 주문 번호). 한 번에 담아 주문서로 간다. */
export const SmtOrderBatchBody = z.object({
  orderIds: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
});
export type SmtOrderBatchBodyType = z.infer<typeof SmtOrderBatchBody>;

export const SmtOrderBatchFailed = z.object({
  orderId: z.string(),
  /** SMT_ORDER_ERRORS */
  error: z.string(),
});
export type SmtOrderBatchFailedType = z.infer<typeof SmtOrderBatchFailed>;

/** 담긴 것만 진행한다 — 못 담은 의뢰는 failed 로 알린다(부품 BOM 배치 주문과 같은 모양). */
export const SmtOrderBatchResponse = z.object({
  result: z.literal(true),
  data: z.object({
    orderedCtIds: z.array(z.number().int()),
    /** 영카트 주문서 주소 — 화면은 이 주소로 통째 이동한다. */
    redirectUrl: z.string(),
    failed: z.array(SmtOrderBatchFailed).optional(),
  }),
});
export type SmtOrderBatchResponseType = z.infer<typeof SmtOrderBatchResponse>;

export const SmtOrderBatchError = z.object({
  result: z.literal(false),
  /** NO_CART_ID · NO_ORDERABLE_ITEMS */
  error: z.string(),
  failed: z.array(SmtOrderBatchFailed).optional(),
});
export type SmtOrderBatchErrorType = z.infer<typeof SmtOrderBatchError>;

// ── 관리자 — 의뢰의 주문 상태(목록 · 상세에 실린다) ──────────────────────────────────────

export const AdminSmtShopOrder = z.object({
  state: z.enum(SMT_SHOP_ORDER_STATES),
  /** 카트에 담은(주문한) 견적의 행 번호(sp_smt_quote.id). 담은 적이 없으면 null. */
  quoteRowId: z.number().nullable(),
  ctId: z.number().nullable(),
  /** 영카트 주문 번호 — 주문됨 · 주문 취소일 때만. */
  odId: z.string().nullable(),
  /** 주문 헤더의 상태(주문 · 입금 · 준비 … 완료 · 취소). 헤더를 못 읽으면 null. */
  odStatus: z.string().nullable(),
  /** 입금이 확인됐는가 — 카트 줄의 상태로 본다. */
  isPaid: z.boolean(),
  /** 주문된 의뢰 — 주문한 견적의 확정을 바꿀 수 없고 주문을 지울 수 없다. */
  locked: z.boolean(),
});
export type AdminSmtShopOrderType = z.infer<typeof AdminSmtShopOrder>;

// ── 관리자 — 이행 파트 (docs §13.6) ──────────────────────────────────────────────────────
// SMT 의뢰의 PCB · 메탈마스크 · 부품을 기존 트랙(PCB 협력 · 스마트 BOM)에 맡긴다. 파트마다 그 트랙의 Case 하나
// (PCB · 메탈마스크 = sp_order_spec, 부품 = sp_bom_quote 의 복제본)를 만들고, 그 Case 에서 하던 대로 협력사 견적 → 발주 → 입고를 한다.
// 그 Case 는 자기 카트 줄이 없다 — 결제 · 취소는 상위 SMT 주문으로 읽고, 고객 화면에는 보이지 않는다.
// 메탈마스크(§19)는 PCB 와 같은 프로세스를 타되 관리자 「메탈마스크」 메뉴에서 다룬다. 금액은 견적 줄(STN-01)이고 SMT 견적 발송을 막지 않는다.
// Case 가 없는 메탈마스크 · PCB(제조 파일 없음 · 기존 것 재사용 · 제작 규격이 STENCIL · 옛 의뢰)는 SMT 상세에서 입고를 적는다(SMT_SUPPLIED_REASONS 의 in_house).

export const SMT_PART_KINDS = ['pcb', 'stencil', 'parts'] as const;
export type SmtPartKind = (typeof SMT_PART_KINDS)[number];

export const SMT_PART_KIND_LABELS: Readonly<Record<SmtPartKind, string>> = {
  pcb: 'PCB 제작',
  stencil: '메탈마스크',
  parts: '부품 구매',
};

/**
 * 파트의 Case 를 만들 수 없는 이유.
 *  NOT_REQUESTED   이 의뢰에서 시키지 않은 공정
 *  NOT_PAID        결제(입금 확인) 전 — 이행은 결제 뒤에 시작한다
 *  ORDER_CLOSED    주문이 취소됐거나 끝났다
 *  ALREADY_EXISTS  이미 만들었다
 *  NO_GERBER       보관한 제조 파일(gerber_archive)이 없다 — 가져온(pull) 견적만 있는 의뢰
 *  NO_BOM_QUOTE    견적서의 부품 견적 번호로 이을 BOM 견적이 없다(없음 · 서비스 계정 것이 아님)
 *  IN_PROGRESS     다시 만들기 — 주문된 의뢰이거나 그 Case 에 발주가 있다
 *  CHANGED         다시 만들기 — 화면을 연 뒤나 만드는 사이에 의뢰가 바뀌었다(새 견적 · 장바구니 · 다른 사람이 먼저 만듦), 이미 지금 견적에 맞는 Case 다(§29.7 · §29.9)
 *  IN_CART         다시 만들기 — 고객이 장바구니에 담아 두었다(결제가 겹칠 수 있다, §29.9)
 *  SETTLED         메탈마스크 · PCB — SMT 상세에서 이미 입고 확인 · 받지 않음으로 적었다(§19 · §34.4)
 * (NOT_PAID · ORDER_CLOSED 는 파트를 결제 뒤에 만들던 때의 이유다 — 지금은 견적서를 받을 때 만들어 쓰지 않는다, §13.8)
 */
export const SMT_PART_BLOCK_REASONS = [
  'NOT_REQUESTED',
  'NOT_PAID',
  'ORDER_CLOSED',
  'ALREADY_EXISTS',
  'NO_GERBER',
  'NO_BOM_QUOTE',
  'IN_PROGRESS',
  'CHANGED',
  'IN_CART',
  'SETTLED',
] as const;
export type SmtPartBlockReason = (typeof SMT_PART_BLOCK_REASONS)[number];

export const SMT_PART_BLOCK_LABELS: Readonly<Record<SmtPartBlockReason, string>> = {
  NOT_REQUESTED: '이 의뢰에서 시키지 않은 공정입니다',
  NOT_PAID: '결제(입금 확인) 뒤에 시작할 수 있습니다',
  ORDER_CLOSED: '주문이 취소됐거나 끝났습니다',
  ALREADY_EXISTS: '이미 만든 파트입니다',
  NO_GERBER: '보관한 제조 파일이 없습니다 — 고객이 보낸 견적이 있어야 합니다',
  NO_BOM_QUOTE: '견적서의 부품 견적(BOM)을 찾을 수 없습니다',
  IN_PROGRESS: '이미 주문됐거나 발주한 파트입니다 — 다시 만들 수 없습니다',
  CHANGED: '그사이 의뢰가 바뀌어 다시 만들지 않았습니다(새 견적 · 수량 변경 · 다른 담당자의 확정이나 견적요청 등) — 진행 건의 지금 상태를 확인하세요',
  IN_CART: '고객이 장바구니에 담은 의뢰입니다 — SMT 견적을 되돌린 뒤 다시 만들 수 있습니다',
  SETTLED: '이미 입고 확인(또는 받지 않음)으로 적은 자재입니다 — 되돌린 뒤에 만들 수 있습니다',
};

/**
 * 부품 진행 건이 고른 부품이 옛 수량 때의 것이다(§31.3) — 고객이 수량을 바꾼 직후에 요청해 부품이 바꾸기 전 세트 수로 계산돼 온 견적(§29)인데,
 * SmartSMT 가 새 수량으로 다시 고르기 전에 우리가 복제했다. 진행 건의 세트 수 · 금액은 이미 견적에 맞춰 다시 셌다. 확정을 막지는 않는다.
 */
export const AdminSmtOldParts = z.object({
  /** 견적의 세트 수 · 견적서의 부품을 계산한 세트 수(오지 않았으면 null). */
  quoteSets: z.number(),
  partSets: z.number().nullable(),
  /**
   * SmartSMT 가 새 수량으로 다시 고른 부품과 다른 줄 수 — [다시 만들기]로 그 부품을 가져온다. 담당자가 진행 건에서 바꾼 줄은 세지 않는다.
   * null 이면 견줄 수 없다: 아직 다시 고르지 않았거나, 고객이 그 뒤에 수량을 또 바꿨다. 그때는 다시 만들어도 나아지지 않는다.
   */
  changedLines: z.number().nullable(),
  /** 담당자가 진행 건에서 바꾸거나 더한 줄 수 — 다시 만들면 함께 지워진다. */
  staffLines: z.number(),
});
export type AdminSmtOldPartsType = z.infer<typeof AdminSmtOldParts>;

/** 고른 부품 하나 — 견적서의 부품 줄과 부품 진행 건의 행을 같은 모양으로 놓는다(§34). 없는 값은 빈 글자. */
export const AdminSmtPickedPart = z.object({
  /** 품번. 부품을 찾지 못한 줄은 견적서에 적힌 품명. */
  mpn: z.string(),
  manufacturer: z.string(),
  supplier: z.string(),
  supplierSku: z.string(),
});
export type AdminSmtPickedPartType = z.infer<typeof AdminSmtPickedPart>;

/** 새 견적에서 부품이 바뀐 줄 하나(§34). */
export const AdminSmtChangedPart = z.object({
  refs: z.array(z.string()),
  /** 부품 진행 건이 지금 갖고 있는 부품. */
  mine: AdminSmtPickedPart,
  /** 새 견적의 부품. */
  quoted: AdminSmtPickedPart,
});
export type AdminSmtChangedPartType = z.infer<typeof AdminSmtChangedPart>;

/**
 * 부품 진행 건이 새 견적과 무엇이 다른가 — SMT 견적 상세 · 스마트 BOM 진행 건 · 확정 단추가 같은 글을 쓴다. lines 는 부품만 바뀐 줄 수이고,
 * 줄 자체(자리 · 수량 …)가 달라졌으면 null 이다. 누가 바꿨는지는 말하지 않는다 — 고객이 골랐거나 SmartSMT 가 다시 고른 것이다.
 */
export const smtChangedPartsText = (lines: number | null): string =>
  lines === null
    ? '새 견적의 부품 줄(자리 · 수량 · 고객 제공 · 미실장)이 이 진행 건과 다릅니다'
    : lines === 0
      ? '새 견적이 다른 부품 견적(BOM)을 가리킵니다(부품 줄은 같습니다)'
      : `새 견적에서 부품 ${String(lines)}줄이 바뀌었습니다`;

/**
 * 자동으로 만들지 않고 담당자에게 맡긴 까닭 — 만들 수는 있다.
 *  STENCIL_BOARD  제작 규격이 STENCIL 로 왔다(§34) — PCB 블록의 금액이 메탈마스크 값이라 PCB 를 만드는 의뢰인지 알 수 없다
 */
export const SMT_PART_HOLD_LABELS: Readonly<Record<string, string>> = {
  STENCIL_BOARD: '제작 규격이 STENCIL 인 의뢰라 PCB 진행 건을 자동으로 만들지 않았습니다 — PCB 제작이 필요한지 고객에게 확인해 주세요',
};

export const AdminSmtPart = z.object({
  kind: z.enum(SMT_PART_KINDS),
  /** 이 의뢰에서 시킨 공정인가(header.processes). */
  requested: z.boolean(),
  /**
   * 그 트랙의 Case 번호 — PCB · 메탈마스크 = PCB 프로젝트(sp_order_spec.id), 부품 = BOM 견적(sp_bom_quote.id). 아직 없으면 null.
   */
  refId: z.number().nullable(),
  /** 지금 견적(sp_smt_quote.id) — 이 파트가 맞는지 견준 견적. 없으면 null. 다시 만들 때 seen 으로 되돌려 보낸다(§29.9). */
  quoteRowId: z.number().int().nullable(),
  /** 지금 만들 수 있는가. */
  creatable: z.boolean(),
  /** 만들 수 없는 이유(SMT_PART_BLOCK_REASONS). 만들 수 있거나 이미 있으면 null. */
  blockReason: z.string().nullable(),
  /** Case 의 진행 한 줄(협력사 견적 · 발주 · 입고). Case 가 없으면 null. */
  summary: z.string().nullable(),
  /** 이 파트의 자재가 samplepcb 에 입고 확인됐는가 — 조립을 여는 신호(§13.7). Case 가 없으면 false. */
  received: z.boolean().default(false),
  /** 새 견적이 와서 이 파트의 내용(사양 · 제조 파일 · 부품 줄)이 Case 를 만든 견적과 달라졌다 — 다시 만들어 맞춘다(§13.8). 그때까지 견적을 확정하지 못한다(§29.5). */
  stale: z.boolean().default(false),
  /**
   * 새 견적에서 부품이 바뀐 줄(§34) — 부품 파트가 stale 이고 줄 자체(자리 · 수량 · 제공 · 실장)는 그대로일 때만. 그때는 담당자가 다시 만들거나 지금 부품을
   * 그대로 두는 것을 고른다. 빈 목록이면 줄은 모두 같고 가리키는 BOM 견적만 바뀌었다. null 이면 다시 만드는 길뿐이다.
   */
  changedParts: z.array(AdminSmtChangedPart).nullable().default(null),
  /** 고른 부품이 옛 수량 때의 것이다 — 부품 파트일 때만. 부품 금액을 확정했거나 stale 이면 null. */
  oldParts: AdminSmtOldParts.nullable().default(null),
  /** 자동으로 만들지 않고 담당자에게 맡긴 까닭(SMT_PART_HOLD_LABELS 의 키). 없으면 null. */
  holdReason: z.string().nullable().default(null),
  /** Case 의 지금 모습(상태 · 고친 시각 · 협력사 견적요청)을 적은 글 — 뜻은 읽지 않는다. 다시 만들 때 seen 으로 되돌려 보낸다(§31.4). Case 가 없으면 null. */
  stamp: z.string().nullable().default(null),
});
export type AdminSmtPartType = z.infer<typeof AdminSmtPart>;

/** 목록의 출처 거르기(§13.8) — PCB · 스마트 BOM 의 관리자 목록이 같이 쓴다. SMT 메뉴의 탭은 smt 로 같은 목록을 부른다. */
export const ADMIN_CASE_ORIGINS = ['all', 'direct', 'smt'] as const;
export type AdminCaseOrigin = (typeof ADMIN_CASE_ORIGINS)[number];
export const ADMIN_CASE_ORIGIN_LABELS: Readonly<Record<AdminCaseOrigin, string>> = { all: '전체', direct: '일반', smt: 'SMT' };

/**
 * PCB 트랙 목록의 출처(§19) — SMT 의뢰의 메탈마스크도 같은 트랙(sp_order_spec)이지만 「메탈마스크」 메뉴가 따로 다룬다.
 *   stencil  SMT 의뢰의 메탈마스크만(메탈마스크 메뉴)
 *   all · direct · smt  그 메탈마스크를 뺀 나머지 — PCB 메뉴에는 나오지 않는다(단독 주문한 메탈마스크는 일반 건이라 그대로 나온다)
 */
export const ADMIN_PCB_CASE_ORIGINS = [...ADMIN_CASE_ORIGINS, 'stencil'] as const;
export type AdminPcbCaseOrigin = (typeof ADMIN_PCB_CASE_ORIGINS)[number];

/**
 * 목록 행의 [SMT] 표지 — 그 Case(PCB 스펙 · BOM 견적)가 SMT 의뢰의 파트일 때(§13.8).
 * PCB · 스마트 BOM 의 관리자 목록 행이 싣는다: 같은 건이 SMT 메뉴와 그 트랙의 메뉴 양쪽에 보이고, 표지를 눌러 의뢰로 간다.
 * 파트의 Case 에는 고객이 없다 — 목록의 고객 칸은 의뢰한 고객(owner)을 쓴다.
 */
export const AdminSmtTag = z.object({
  /** 그 Case 가 맡은 파트 — PCB 트랙의 목록은 PCB 와 메탈마스크를 이것으로 가른다(§19). */
  kind: z.enum(SMT_PART_KINDS),
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: z.number(),
  orderId: z.string(),
  title: z.string().nullable(),
  /** 관리자 SMT 상세로 가는 견적 행 번호 — 주문한 견적, 없으면 마지막 견적. */
  quoteRowId: z.number().nullable(),
  ownerMbId: z.string().nullable(),
  ownerName: z.string().nullable(),
});
export type AdminSmtTagType = z.infer<typeof AdminSmtTag>;

/**
 * 그 Case(PCB 스펙 · BOM 견적)가 SMT 의뢰의 이행 파트일 때 — 상위 의뢰와 그 주문의 결제 상태.
 * PCB · 스마트 BOM 의 관리자 Case 상세가 싣는다: Case 에는 자기 주문이 없으므로 발주 게이트 · 안내가 이 값을 본다.
 */
export const AdminSmtParent = z.object({
  /** 그 Case 가 맡은 파트. */
  kind: z.enum(SMT_PART_KINDS),
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: z.number(),
  orderId: z.string(),
  title: z.string().nullable(),
  /** 관리자 SMT 상세로 가는 견적 행 번호 — 이 파트를 만든 견적, 없으면 주문한 견적 · 마지막 견적. */
  quoteRowId: z.number().nullable(),
  /** 상위 SMT 주문의 영카트 주문 번호 · 상태 · 카트 줄 상태. 주문 헤더를 못 읽으면 null. */
  odId: z.string().nullable(),
  odStatus: z.string().nullable(),
  ctStatus: z.string().nullable(),
  isPaid: z.boolean(),
  /** 의뢰한 고객(견적서의 owner) — Case 의 고객 카드가 쓴다. */
  ownerMbId: z.string().nullable().default(null),
  ownerName: z.string().nullable().default(null),
  /** 고객이 고른 PCB 제작기간(§31) — PCB 파트일 때만. 급행이어도 견적서의 PCB 금액은 표준 가격이다(계약 smartsmtPcbLeadTime). */
  pcbLeadTime: z.object({ days: z.number(), urgent: z.boolean() }).nullable().default(null),
  /** 고른 부품이 옛 수량 때의 것이다(§31.3) — 부품 파트일 때만. SMT 상세의 AdminSmtPart.oldParts 와 같은 판정. */
  oldParts: AdminSmtOldParts.nullable().default(null),
  /** 앞 견적으로 만든 진행 건이고 지금 견적의 부품이 다르다(§34) — 부품 파트일 때만. changedLines 는 smtChangedPartsText 의 lines. */
  newQuote: z.object({ changedLines: z.number().int().nullable() }).nullable().default(null),
});
export type AdminSmtParentType = z.infer<typeof AdminSmtParent>;

/**
 * 누른 사람이 화면에서 본 진행 건과 지금 견적(AdminSmtPart 의 refId · quoteRowId · stamp). 서버의 지금 값과 다르거나 보내지 않으면 CHANGED 다: 오래
 * 열어 둔 화면이 다른 담당자가 새로 만들어 확정까지 한 진행 건이나(§29.9), 그 뒤에 보낸 견적요청을 모르고 바꾸지 않게(§31.4).
 */
export const AdminSmtPartSeen = z.object({ refId: z.number().int(), quoteRowId: z.number().int(), stamp: z.string().max(400) });
export type AdminSmtPartSeenType = z.infer<typeof AdminSmtPartSeen>;

/** POST /api/admin/smt/orders/:id/parts — 그 파트의 Case 를 만든다. :id 는 의뢰 행 번호(sp_smt_order.id). */
export const AdminSmtPartCreateBody = z.object({
  kind: z.enum(SMT_PART_KINDS),
  /** 이미 있는 Case 를 지우고 지금 견적으로 다시 만든다(협력사 견적 · 확정가째 지워진다). 발주가 있거나 주문된 의뢰는 안 된다. */
  recreate: z.boolean().optional(),
  /** 다시 만들 때 필요하다. stamp 만 빠진 것(배포 전에 연 화면)은 그것을 견주지 않는다. */
  seen: AdminSmtPartSeen.partial({ stamp: true }).optional(),
});
export type AdminSmtPartCreateBodyType = z.infer<typeof AdminSmtPartCreateBody>;

export const AdminSmtPartCreateResponse = z.object({
  result: z.literal(true),
  data: z.object({ part: AdminSmtPart }),
});
export type AdminSmtPartCreateResponseType = z.infer<typeof AdminSmtPartCreateResponse>;

/**
 * POST /api/admin/smt/orders/:id/parts/keep — [지금 부품 유지](§34): 부품 진행 건을 협력사 견적 · 확정가째 그대로 두고 지금 견적에 잇는다. 부품만 바뀐
 * 새 견적(changedParts)에서만 된다. 응답은 만들기와 같다.
 */
export const AdminSmtPartKeepBody = z.object({ seen: AdminSmtPartSeen });
export type AdminSmtPartKeepBodyType = z.infer<typeof AdminSmtPartKeepBody>;

/** 그대로 둘 수 없는 까닭. */
export const SMT_PART_KEEP_ERRORS = {
  CHANGED: '그사이 의뢰가 바뀌어 잇지 않았습니다(새 견적 · 다른 담당자의 확정이나 견적요청 등) — 진행 건의 지금 상태를 확인하세요',
  LINES_CHANGED: '새 견적의 부품 줄(자리 · 수량 · 고객 제공 · 미실장)까지 바뀌어 지금 부품을 그대로 둘 수 없습니다 — [다시 만들기]로 맞춰 주세요',
} as const;
export type SmtPartKeepError = keyof typeof SMT_PART_KEEP_ERRORS;

// ── 관리자 — 부품 견적(BOM) 만들기: 로컬 개발 전용 (docs §13.18) ─────────────────
// 다른 환경의 SmartSMT 에서 받은 견적서는 부품 견적 번호(quote_ref)가 그 환경의 것이라 이 환경에 없다. 붙어 있는 BOM 파일로
// 이 환경의 BOM 견적을 만들어 부품 파트에 잇는다. 되받을 환경이 설정된 곳에서만 된다 — 그 밖에서는 늘 unavailable.
//   unavailable 만들 수 없다(설정 없음 · 부품을 안 시킴 · 이 환경에 그 견적이 있음 · BOM 파일 없음 — 파일이 없을 때만 message)
//   idle 만들 수 있다(message = 무엇을 할지) · running 만드는 중(step) · failed 실패(message) · linked 부품 파트가 이어졌다
export const SMT_BOM_BUILD_STATES = ['unavailable', 'idle', 'running', 'failed', 'linked'] as const;
export const AdminSmtBomBuild = z.object({
  state: z.enum(SMT_BOM_BUILD_STATES),
  step: z.string().nullable(),
  message: z.string().nullable(),
  /** 쓰는(쓸) 이 환경의 BOM 견적 번호. */
  bomQuoteId: z.string().nullable(),
});
export type AdminSmtBomBuildType = z.infer<typeof AdminSmtBomBuild>;
export const AdminSmtBomBuildResponse = z.object({ result: z.literal(true), data: AdminSmtBomBuild });
export type AdminSmtBomBuildResponseType = z.infer<typeof AdminSmtBomBuildResponse>;

// ── 관리자 — 트랙의 금액 (docs §13.8) ────────────────────────────────────────────────────
// SMT 견적서의 PCB · 부품 블록은 그 트랙에서 확정한 값을 읽어 온다. 화면은 이 값으로 "어느 트랙이 아직 값을 안 정했나"를 보인다.
// 메탈마스크는 블록이 아니라 견적 줄(STN-01)이다(§19) — 확정된 값만 그 줄에 넣고, 확정 전이면 SmartSMT 금액 그대로 보낼 수 있다.

/** 메탈마스크 제작 줄의 코드 — SmartSMT 견적서의 견적 줄(직접공정비). */
export const SMARTSMT_STENCIL_LINE = 'STN-01';

/** confirmed 트랙에서 확정 · pending 이어졌지만 확정 전 · unlinked 이어진 Case 가 없다(금액을 직접 넣는다). */
export const SMT_TRACK_PRICE_STATES = ['confirmed', 'pending', 'unlinked'] as const;
export type SmtTrackPriceState = (typeof SMT_TRACK_PRICE_STATES)[number];

export const AdminSmtTrackPrice = z.object({
  kind: z.enum(SMT_PART_KINDS),
  /** 이 파트가 정하는 견적서 블록(PCB · PARTS). 메탈마스크는 null — 블록이 아니라 견적 줄이다. */
  block: z.string().nullable(),
  /** 이 파트가 정하는 견적 줄(메탈마스크 = STN-01). PCB · 부품은 null. */
  line: z.string().nullable(),
  /** 그 트랙의 Case 번호. 이어지지 않았으면 null. */
  refId: z.number().nullable(),
  state: z.enum(SMT_TRACK_PRICE_STATES),
  /** 견적서 블록 · 줄에 들어가는 금액 — 공급가(원, 부가세 별도). 확정 전 · 이어지지 않음은 null. */
  amount: z.number().nullable(),
  /** 트랙에 적힌 확정가 그대로 — PCB · 메탈마스크는 부가세 포함, 부품은 부가세 별도. */
  trackPrice: z.number().nullable(),
  /**
   * 부품 진행 건의 세트 수가 견적의 세트 수와 다르다(§29) — 그 확정가는 다른 수량의 값이라 쓰지 않는다(state 는 pending). 맞으면 null.
   */
  setMismatch: z.object({ caseSets: z.number(), quoteSets: z.number() }).nullable().default(null),
});
export type AdminSmtTrackPriceType = z.infer<typeof AdminSmtTrackPrice>;

/** 세트 수가 어긋난 부품 진행 건의 안내 — 확정 단추를 막는 까닭으로 서버와 화면이 같은 글을 쓴다. */
export const smtSetMismatchText = (mismatch: { caseSets: number; quoteSets: number }): string =>
  `부품 진행 건은 ${String(mismatch.caseSets)}세트 기준인데 견적은 ${String(mismatch.quoteSets)}세트입니다 — 부품을 [다시 만들기]로 맞춘 뒤 BOM 을 확정해 주세요`;

/**
 * 순수 — 지금 견적과 달라진 진행 건이 견적 금액을 정하고 있는가(§29.5). 그 확정가는 옛 사양 · 옛 부품의 값이라 확정을 막는다.
 * 세트 수가 어긋난 부품은 따로 말한다(smtSetMismatchText). 메탈마스크는 확정가가 견적 줄에 들어갈 때만 — 등록 전이면 SmartSMT 금액으로 보낸다.
 */
export const smtStaleParts = <T extends Pick<AdminSmtPartType, 'kind' | 'stale'>>(
  parts: readonly T[],
  prices: readonly Pick<AdminSmtTrackPriceType, 'kind' | 'block' | 'state' | 'setMismatch'>[],
): T[] =>
  parts.filter((part) => {
    const price = prices.find((row) => row.kind === part.kind);
    if (!part.stale || price?.setMismatch !== null) return false;
    return price.state === 'confirmed' || (price.state === 'pending' && price.block !== null);
  });

/** 그 안내 — 확정 단추를 막는 까닭으로 서버와 화면이 같은 글을 쓴다. 부품만 바뀐 부품 파트는 담당자가 고를 것이 둘이라 따로 말한다(§34). */
export const smtStaleText = (parts: readonly Pick<AdminSmtPartType, 'kind' | 'changedParts'>[]): string => {
  const changed = parts.find((part) => part.kind === 'parts')?.changedParts ?? null;
  const rest = parts.filter((part) => part.kind !== 'parts' || changed === null);
  return [
    ...(rest.length === 0
      ? []
      : [`${rest.map((part) => SMT_PART_KIND_LABELS[part.kind]).join(' · ')} 진행 건이 지금 견적과 다릅니다(사양 · 제조 파일 · 부품이 바뀐 새 견적) — [다시 만들기]로 맞춘 뒤 가격을 확정해 주세요`]),
    ...(changed === null ? [] : [`${smtChangedPartsText(changed.length)} — 「주요 내용」의 부품에서 [다시 만들기]나 [지금 부품 유지]를 골라 주세요`]),
  ].join('. ');
};

// ── 관리자 — SMT 생산 (docs §13.7 · §23) ──────────────────────────────────────────────────
// SMT 생산(조립)은 samplepcb 가 직접 한다 — 협력 트랙이 없어 단계를 의뢰(sp_smt_order.assemblyStatus)에 직접 적는다.
//   자재 검수(none) → 키팅 → SMT 작업 → 조립 검사 → 배송 준비(done). 한 칸씩 올리고 내린다. 자재 검수와 키팅은 우리 안의 준비라 고객 화면에는 보이지 않는다.
//   자재 검수는 자재가 모두 들어온 뒤에 한다 — 시킨 파트(PCB · 메탈마스크 · 부품)는 그 트랙의 입고 확인, 고객이 보내는 자재는 담당자가 적은
//   사급 입고(§13.13). 작업지시서의 줄을 모두 확인해야(§23.6, schemas/smartsmt-work-order.ts) 키팅으로 넘어간다.
//   부분 입고처럼 먼저 시작해야 하면 사유를 적고 강제로 시작한다(force) — 그때는 확인도 다 하지 못하므로 묻지 않는다.
//   조립 검사를 마치면(done) 고객 배송(통합 주문의 force-status '배송')이 열린다. 한 주문에 SMT 의뢰가 여럿이면 모두 마쳐야 열린다.
//   조립을 시키지 않은 의뢰(공정 목록에 smt 가 없다)에는 이 단계가 없다 — 시킨 것이 모두 들어오면 바로 배송할 수 있다.

export const SMT_ASSEMBLY_STAGES = ['none', 'kitting', 'assembling', 'inspecting', 'done'] as const;
export type SmtAssemblyStage = (typeof SMT_ASSEMBLY_STAGES)[number];

export const SMT_ASSEMBLY_STAGE_LABELS: Readonly<Record<SmtAssemblyStage, string>> = {
  none: '자재 검수',
  kitting: '키팅 중',
  assembling: 'SMT 작업 중',
  inspecting: '조립 검사 중',
  done: '배송 준비',
};

/**
 * 생산 단계를 바꿀 수 없는 이유.
 *  NOT_FOUND            없는 의뢰
 *  NOT_PAID             결제(입금 확인) 전
 *  ORDER_CLOSED         주문이 취소됐다
 *  ORDER_SHIPPED        이미 고객에게 배송했다(배송 · 완료) — 단계를 더 바꾸지 않는다
 *  NOT_ASSEMBLED        조립을 시키지 않은 의뢰다 — 올릴 단계가 없다(§23)
 *  INVALID_TRANSITION   한 칸씩만 올리고 내린다 · 그사이 다른 사람이 바꿨다
 *  MATERIALS_NOT_READY  자재(시킨 파트 · 사급)가 다 들어오지 않았다(force 로 넘길 수 있다)
 *  CHECK_INCOMPLETE     자재는 다 들어왔는데 작업지시서에 확인하지 않은 줄이 있다 — force 로 넘길 수 없다(모자란 줄은 사유를 적고 확인한다, §23.6)
 *  EQ_OPEN              끝나지 않은 고객 확인 요청이 있다(force 로 넘길 수 있다, §13.9)
 *  NOTE_REQUIRED        강제로 넘길 때는 사유를 적는다
 */
export const SMT_ASSEMBLY_ERRORS = [
  'NOT_FOUND',
  'NOT_PAID',
  'ORDER_CLOSED',
  'ORDER_SHIPPED',
  'NOT_ASSEMBLED',
  'INVALID_TRANSITION',
  'MATERIALS_NOT_READY',
  'CHECK_INCOMPLETE',
  'EQ_OPEN',
  'NOTE_REQUIRED',
] as const;
export type SmtAssemblyError = (typeof SMT_ASSEMBLY_ERRORS)[number];

export const SMT_ASSEMBLY_ERROR_LABELS: Readonly<Record<SmtAssemblyError, string>> = {
  NOT_FOUND: '의뢰를 찾을 수 없습니다',
  NOT_PAID: '결제(입금 확인) 뒤에 생산을 진행할 수 있습니다',
  ORDER_CLOSED: '주문이 취소됐습니다',
  ORDER_SHIPPED: '이미 고객에게 배송한 주문입니다 — 생산 단계를 바꿀 수 없습니다',
  NOT_ASSEMBLED: '조립을 시키지 않은 의뢰입니다 — 자재가 모두 들어오면 바로 배송할 수 있습니다',
  INVALID_TRANSITION: '생산 단계는 한 칸씩 바꿉니다 — 화면을 새로 고쳐 지금 단계를 확인해 주세요',
  MATERIALS_NOT_READY: '자재가 모두 입고되지 않았습니다 — 입고 확인 뒤에 시작하거나, 사유를 적고 먼저 시작해 주세요',
  CHECK_INCOMPLETE: '작업지시서에 확인하지 않은 줄이 있습니다 — 모두 확인하면 검수를 마칠 수 있습니다',
  EQ_OPEN: '끝나지 않은 고객 확인 요청이 있습니다 — 확인을 마친 뒤에 올리거나, 사유를 적고 먼저 올려 주세요',
  NOTE_REQUIRED: '먼저 진행하는 사유를 적어 주세요',
};

/** 배송 · 완료 처리(통합 주문 force-status)를 막는 오류 코드 — 생산이 끝나지 않은 의뢰가 있는 SMT 주문. */
export const SMT_ASSEMBLY_INCOMPLETE = 'SMT_ASSEMBLY_INCOMPLETE';
export const SMT_ASSEMBLY_INCOMPLETE_MESSAGE =
  'SMT 생산이 끝나지 않은 의뢰가 있습니다 — SMT 「생산·납품」에서 조립 검사까지 마친 뒤 배송 처리해 주세요';

export const AdminSmtAssemblyEvent = z.object({
  from: z.enum(SMT_ASSEMBLY_STAGES),
  to: z.enum(SMT_ASSEMBLY_STAGES),
  /** ISO 시각 */
  at: z.string(),
  by: z.string(),
  note: z.string().nullable(),
  /** 자재 입고 전 · 고객 확인이 끝나기 전에 강제로 올렸다. */
  forced: z.boolean(),
  /** 고객에게 배송한 기록 — 배송할 때마다 한 줄이고 단계는 바뀌지 않는다(from = to). 되돌린 뒤 다시 보내면 줄이 하나 더 선다(§26). */
  shipped: z.boolean().default(false),
  /** 배송할 때 이 의뢰의 검사 판정이 「적합」이 아니었으면 그 판정('BOM 자재 검사성적서 보류'), 아니면 null. 배송한 까닭은 note 에 있다. */
  shippedHeld: z.string().nullable().default(null),
});
export type AdminSmtAssemblyEventType = z.infer<typeof AdminSmtAssemblyEvent>;

// ── 직접 적는 자재 입고 — 사급(§13.13) · Case 없는 메탈마스크(§19) · PCB(§34.4) ──────────────────
// 트랙에 맡긴 파트(PCB · 메탈마스크 · 부품)의 입고는 그 트랙의 입고 확인을 읽는다. 읽을 데가 없는 자재는 담당자가 직접 적는다. 조립 시작 게이트가 함께 본다.
//   not_ordered     조립은 시켰는데 그 공정(PCB · 메탈마스크 · 부품)을 시키지 않았다 — 고객이 보낸다(사급)
//   customer_lines  부품을 시켰지만 일부 줄은 사급이다(PARTS 블록의 customer_line_count)
//   in_house        메탈마스크를 시켰다 — samplepcb 가 들인다(사급이 아니다). 협력 Case 가 있으면(tracked) 그 Case 의 입고 확인이 말하고,
//                   여기서는 발주 전에 "받지 않음"(보유한 것 재사용)만 적는다. Case 가 없으면 입고도 여기서 적는다.
//                   PCB 는 시켰는데 Case 가 없을 때만 여기 온다(§34.4) — 제작 규격이 STENCIL 이라 만들지 않았거나 제조 파일이 없는 의뢰다

export const SMT_SUPPLIED_REASONS = ['not_ordered', 'customer_lines', 'in_house'] as const;
export type SmtSuppliedReason = (typeof SMT_SUPPLIED_REASONS)[number];

/** waiting 입고 대기 · received 입고 확인 · waived 받지 않음(보유 메탈마스크 재사용처럼 받을 것이 없다). */
export const SMT_SUPPLIED_STATUSES = ['waiting', 'received', 'waived'] as const;
export type SmtSuppliedStatus = (typeof SMT_SUPPLIED_STATUSES)[number];

export const SMT_SUPPLIED_STATUS_LABELS: Readonly<Record<SmtSuppliedStatus, string>> = {
  waiting: '입고 대기',
  received: '입고 확인',
  waived: '받지 않음',
};

/** 고객이 보내는 자재(사급)인가 — in_house(직접 조달)는 아니다. 문구 · 큐의 "사급" 표시가 가른다. */
export const isSmtCustomerSupplied = (reason: SmtSuppliedReason): boolean => reason !== 'in_house';

/**
 * 협력 Case 없이 들어온 자재(in_house)를 어디서 왔다고 적는가. 메탈마스크는 직접 산 것이다. PCB 는 고객이 보냈을 수도 있어(제작 규격이 STENCIL 인 의뢰)
 * 단정하지 않는다 — 입고를 적은 메모가 말한다.
 */
export const smtInHouseSourceText = (kind: (typeof SMT_PART_KINDS)[number]): string => (kind === 'pcb' ? '진행 건 없이 입고' : '직접 구매');

/** 직접 적는 자재의 이름 — 파트(일)의 이름(PCB 제작 · 부품 구매)이 아니라 물건의 이름이다. */
export const SMT_SUPPLIED_KIND_LABELS: Readonly<Record<(typeof SMT_PART_KINDS)[number], string>> = {
  pcb: 'PCB',
  stencil: '메탈마스크',
  parts: '부품',
};

/** 적는 일 — undone 은 적은 것을 되돌린다(다시 입고 대기). */
export const SMT_SUPPLIED_ACTIONS = ['received', 'waived', 'undone'] as const;
export type SmtSuppliedAction = (typeof SMT_SUPPLIED_ACTIONS)[number];

/**
 * 자재 입고(사급 · 직접 조달)를 적을 수 없는 이유.
 *  NOT_FOUND           없는 의뢰
 *  NOT_ORDERED         아직 주문되지 않은 의뢰(담지 않음 · 장바구니)
 *  ORDER_CLOSED        주문이 취소됐다
 *  ORDER_SHIPPED       이미 고객에게 배송했다
 *  NOT_EXPECTED        이 의뢰에서 직접 적는 자재가 아니다(트랙에 맡긴 파트 · 받을 것이 없는 자재)
 *  INVALID_TRANSITION  이미 적혀 있다 · 되돌릴 것이 없다(그사이 다른 사람이 바꿨다)
 *  NOTE_REQUIRED       받지 않을 때는 사유를 적는다
 *  TRACKED             메탈마스크 협력 Case 가 있다 — 입고는 그 Case 에서 확인한다
 *  PO_ISSUED           이미 협력사에 발주한 메탈마스크 — 받지 않음으로 적을 수 없다
 */
export const SMT_SUPPLIED_ERRORS = [
  'NOT_FOUND',
  'NOT_ORDERED',
  'ORDER_CLOSED',
  'ORDER_SHIPPED',
  'NOT_EXPECTED',
  'INVALID_TRANSITION',
  'NOTE_REQUIRED',
  'TRACKED',
  'PO_ISSUED',
] as const;
export type SmtSuppliedError = (typeof SMT_SUPPLIED_ERRORS)[number];

export const SMT_SUPPLIED_ERROR_LABELS: Readonly<Record<SmtSuppliedError, string>> = {
  NOT_FOUND: '의뢰를 찾을 수 없습니다',
  NOT_ORDERED: '주문된 뒤에 자재 입고를 적을 수 있습니다',
  ORDER_CLOSED: '주문이 취소됐습니다',
  ORDER_SHIPPED: '이미 고객에게 배송한 주문입니다 — 자재 입고를 바꿀 수 없습니다',
  NOT_EXPECTED: '이 의뢰에서 직접 입고를 적는 자재가 아닙니다',
  INVALID_TRANSITION: '이미 적혀 있거나 되돌릴 것이 없습니다 — 화면을 새로 고쳐 확인해 주세요',
  NOTE_REQUIRED: '받지 않는 사유를 적어 주세요',
  TRACKED: '메탈마스크 진행 건이 있습니다 — 입고는 그 진행 건의 선적에서 확인해 주세요',
  PO_ISSUED: '이미 협력사에 발주한 메탈마스크입니다 — 받지 않음으로 적을 수 없습니다',
};

export const AdminSmtSupplied = z.object({
  kind: z.enum(SMT_PART_KINDS),
  reason: z.enum(SMT_SUPPLIED_REASONS),
  /** 사급 줄 수 — reason 이 customer_lines 일 때만. */
  lines: z.number().nullable(),
  status: z.enum(SMT_SUPPLIED_STATUSES),
  /** 적은 시각(ISO) · 사람 · 메모 — 입고 대기면 null. */
  at: z.string().nullable(),
  by: z.string().nullable(),
  note: z.string().nullable(),
  /** 메탈마스크 협력 Case 가 있다(§19) — 입고 대기면 그 Case 의 진행이 말한다(조립을 막는 것도 그 Case 다). */
  tracked: z.boolean(),
  /** 지금 "받지 않음"으로 적을 수 있는가 — 협력사에 발주한 메탈마스크는 안 된다. */
  waivable: z.boolean(),
});
export type AdminSmtSuppliedType = z.infer<typeof AdminSmtSupplied>;

/** POST /api/admin/smt/orders/:id/supplied — 직접 적는 자재(사급 · Case 없는 메탈마스크 · PCB)의 입고를 적는다. 응답은 조립 카드(AdminSmtAssemblyResponse). */
export const AdminSmtSuppliedBody = z.object({
  kind: z.enum(SMT_PART_KINDS),
  action: z.enum(SMT_SUPPLIED_ACTIONS),
  /** 들어온 수량 · 상태(직접 조달이면 업체 · 원가도). 받지 않을 때(waived)는 꼭 적는다. */
  note: z.string().trim().max(500).optional(),
});
export type AdminSmtSuppliedBodyType = z.infer<typeof AdminSmtSuppliedBody>;

/** 같은 주문에 담긴 다른 의뢰 가운데 아직 보낼 수 없는 것 — 배송은 주문 하나로 나간다(§23). */
export const AdminSmtOrderMate = z.object({
  /** sp_smt_order.id */
  orderRowId: z.number(),
  orderId: z.string(),
  title: z.string(),
  quoteRowId: z.number().nullable(),
});
export type AdminSmtOrderMateType = z.infer<typeof AdminSmtOrderMate>;

/** 고객 배송 — 주문의 받는 곳과 배송 처리한 값. 보내기 전이면 company 부터 비어 있다. */
export const AdminSmtDelivery = z.object({
  recipientName: z.string(),
  /** 휴대전화가 먼저, 없으면 전화. */
  recipientTel: z.string(),
  /** '(우편번호) 주소' 한 줄. */
  address: z.string(),
  /** 택배사 — 택배가 아니면 방법 이름(퀵서비스(착불) · 방문수령 · 직배송). */
  company: z.string().nullable(),
  invoiceNo: z.string().nullable(),
  /** 배송 처리한 때 'YYYY-MM-DD HH:mm:ss'(한국 시각). */
  shippedAt: z.string().nullable(),
});
export type AdminSmtDeliveryType = z.infer<typeof AdminSmtDelivery>;

export const AdminSmtAssembly = z.object({
  stage: z.enum(SMT_ASSEMBLY_STAGES),
  /** 조립을 시킨 의뢰인가 — 아니면 생산 단계가 없고, 자재가 모두 들어오면 바로 배송한다(§23). */
  assembled: z.boolean(),
  /** 들어온 자재 수 / 받을 자재 수 — 「선적·입고」의 '입고 n / m' 과 같은 셈(받지 않기로 한 것도 끝난 것이다). */
  arrived: z.number(),
  materialTotal: z.number(),
  /** 자재가 모두 들어왔는가 — 트랙의 파트는 입고 확인, 직접 적는 자재(사급 · 메탈마스크)는 입고 확인 또는 받지 않음(§13.13 · §19). */
  materialsReady: z.boolean(),
  /** 아직 입고되지 않은 시킨 파트 — 트랙의 파트와 Case 없는 메탈마스크 · PCB. */
  waiting: z.array(z.enum(SMT_PART_KINDS)),
  /** 직접 적는 자재와 그 입고 — 사급(§13.13), 시킨 메탈마스크(§19, Case 가 있으면 tracked), Case 없는 PCB(§34.4). 없으면 빈 목록. */
  supplied: z.array(AdminSmtSupplied).default([]),
  /** 아직 들어오지 않은 사급 자재(고객이 보내는 것만 — 직접 조달은 waiting 에). */
  waitingSupplied: z.array(z.enum(SMT_PART_KINDS)).default([]),
  /** 끝나지 않은 고객 확인 요청(회신 대기 + 회신 옴, §13.9) — 있으면 단계를 올릴 때 사유가 필요하다. */
  openEqs: z.number().default(0),
  /** 작업지시서 확인이 어디까지 됐나(§23.6) — 조립을 시키지 않았거나 주문이 끝난 의뢰는 null. */
  workCheck: AdminSmtWorkProgress.nullable().default(null),
  /** 올릴 다음 단계 · 내릴 이전 단계 — 끝이면 null. */
  next: z.enum(SMT_ASSEMBLY_STAGES).nullable(),
  prev: z.enum(SMT_ASSEMBLY_STAGES).nullable(),
  /** 단계를 바꿀 수 없는 이유(NOT_PAID · ORDER_CLOSED · ORDER_SHIPPED). 바꿀 수 있으면 null. */
  blockReason: z.string().nullable(),
  /** 영카트 주문 번호 · 상태 — 배송 처리에 쓴다. */
  odId: z.string().nullable(),
  odStatus: z.string().nullable(),
  /** 같은 주문의 아직 끝나지 않은 다른 의뢰 — 있으면 이 의뢰가 끝나도 배송할 수 없다(§23). */
  waitingMates: z.array(AdminSmtOrderMate),
  /** 고객 배송을 열 수 있는가(생산이 끝남 — 조립을 시키지 않았으면 자재가 다 들어옴 · 결제됨 · 아직 배송 전 · 기다릴 다른 의뢰 없음). */
  canShip: z.boolean(),
  /** 배송할 수 있는데 검사 판정이 「적합」이 아닌 성적서 — 같은 주문의 다른 의뢰 것도. 있으면 배송할 때 사유를 적는다(§26). */
  inspectionHolds: z.array(AdminSmtInspectionHold).default([]),
  /** 배송 완료(구매확정)로 올릴 수 있는가(주문이 '배송'). */
  canComplete: z.boolean(),
  /** 받는 곳 · 송장 — 주문을 읽지 못했으면 null. */
  delivery: AdminSmtDelivery.nullable(),
  /** 단계 변경 기록 — 오래된 것부터. */
  history: z.array(AdminSmtAssemblyEvent),
});
export type AdminSmtAssemblyType = z.infer<typeof AdminSmtAssembly>;

/** POST /api/admin/smt/orders/:id/assembly — 조립 단계를 한 칸 올리거나 내린다. :id 는 의뢰 행 번호(sp_smt_order.id). */
export const AdminSmtAssemblyBody = z.object({
  to: z.enum(SMT_ASSEMBLY_STAGES),
  /** 자재가 다 들어오지 않았는데 시작한다(부분 입고) · 고객 확인이 끝나기 전에 올린다 — note 가 필요하다. */
  force: z.boolean().optional(),
  note: z.string().trim().max(500).optional(),
});
export type AdminSmtAssemblyBodyType = z.infer<typeof AdminSmtAssemblyBody>;

export const AdminSmtAssemblyResponse = z.object({
  result: z.literal(true),
  data: z.object({ assembly: AdminSmtAssembly }),
});
export type AdminSmtAssemblyResponseType = z.infer<typeof AdminSmtAssemblyResponse>;

// ── 관리자 — GET /api/admin/smt/assembly-queue (생산 · 납품 목록, §13.9 · §23) ──────────────────
// 결제된 SMT 의뢰를 "지금 무엇을 할 차례인가"로 가른다. 단계를 바꾸고 배송 처리하는 일은 SMT 상세의 「생산·납품」 탭에서 한다.
// 탭은 단계 그대로다: 자재 검수 · 키팅 · SMT 작업 · 조립 검사 · 배송 · 전체. 배송 탭에는 셋이 모인다 —
//   to_ship 지금 보낼 수 있다 · mates 끝났지만 같은 주문의 다른 의뢰를 기다린다 · shipping 배송 중
// 탭에 없는 칸이 둘 있다 — materials(자재가 덜 들어왔다: 「선적·입고」의 일) · closed(배송 완료). 「전체」에만 보인다.

export const ADMIN_SMT_QUEUE_TABS = ['check', 'kitting', 'assembling', 'inspecting', 'delivery', 'all'] as const;
export type AdminSmtQueueTab = (typeof ADMIN_SMT_QUEUE_TABS)[number];
export const SMT_QUEUE_BUCKETS = ['materials', 'check', 'kitting', 'assembling', 'inspecting', 'to_ship', 'mates', 'shipping', 'closed'] as const;
export type SmtQueueBucket = (typeof SMT_QUEUE_BUCKETS)[number];

/** 칸이 보이는 탭 — 「전체」에만 보이는 칸은 null. */
export const SMT_QUEUE_BUCKET_TABS: Readonly<Record<SmtQueueBucket, Exclude<AdminSmtQueueTab, 'all'> | null>> = {
  materials: null,
  check: 'check',
  kitting: 'kitting',
  assembling: 'assembling',
  inspecting: 'inspecting',
  to_ship: 'delivery',
  mates: 'delivery',
  shipping: 'delivery',
  closed: null,
};

export const AdminSmtQueueListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  tab: z.enum(ADMIN_SMT_QUEUE_TABS).default('all'),
  /** 의뢰 · 고객 · 주문번호 · 송장. */
  q: z.string().trim().max(100).default(''),
});
export type AdminSmtQueueListQueryType = z.infer<typeof AdminSmtQueueListQuery>;

export const AdminSmtQueueItem = z.object({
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
  /** 희망 납기 'YYYY-MM-DD' — 정하지 않았으면 null. */
  dueOn: z.string().nullable(),
  /** 조립 수량(세트). */
  quantity: z.number().nullable(),
  stage: z.enum(SMT_ASSEMBLY_STAGES),
  /** 지금 단계로 바꾼 때와 사람 — 바꾼 적이 없으면 null. */
  stageAt: z.string().nullable(),
  stageBy: z.string().nullable(),
  /** 조립을 시킨 의뢰인가 — 아니면 생산 단계가 없다(§23). */
  assembled: z.boolean(),
  materialsReady: z.boolean(),
  /** 들어온 자재 수 / 받을 자재 수. */
  arrived: z.number(),
  materialTotal: z.number(),
  /** 아직 입고되지 않은 시킨 파트 — 트랙의 파트와 Case 없는 메탈마스크. */
  waiting: z.array(z.enum(SMT_PART_KINDS)),
  /** 아직 들어오지 않은 사급 자재(§13.13). */
  waitingSupplied: z.array(z.enum(SMT_PART_KINDS)).default([]),
  /** 끝나지 않은 고객 확인 요청(회신 대기 + 회신 옴). */
  openEqs: z.number(),
  /** 작업지시서 확인(§23.6) — 자재 검수 칸의 줄에만 있다. */
  workCheck: AdminSmtWorkProgress.nullable(),
  /** 검사성적서 두 장의 상태(§26) — 보낼 수 있는 줄에만 있다. 조립을 시키지 않은 의뢰는 null. */
  inspections: AdminSmtInspectionStates.nullable().default(null),
  /** 같은 주문의 아직 끝나지 않은 다른 의뢰(§23). */
  waitingMates: z.array(AdminSmtOrderMate),
  /** 배송 처리한 값 — 보내기 전이면 null. */
  delivery: AdminSmtDelivery.nullable(),
  /** 이 줄이 놓인 칸. */
  bucket: z.enum(SMT_QUEUE_BUCKETS),
});
export type AdminSmtQueueItemType = z.infer<typeof AdminSmtQueueItem>;

export const AdminSmtQueueCounts = z.object({
  check: z.number(),
  kitting: z.number(),
  assembling: z.number(),
  inspecting: z.number(),
  delivery: z.number(),
  /** 배송 가운데 지금 보낼 수 있는 것 — 메뉴 배지는 이것과 자재 검수를 더한다. */
  toShip: z.number(),
  all: z.number(),
});
export type AdminSmtQueueCountsType = z.infer<typeof AdminSmtQueueCounts>;

export const AdminSmtQueueListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminSmtQueueItem),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    counts: AdminSmtQueueCounts,
  }),
});
export type AdminSmtQueueListResponseType = z.infer<typeof AdminSmtQueueListResponse>;

// ── 관리자 — GET /api/admin/smt/order-payments (주문 · 결제 큐) ──────────────────────────
// 영카트 주문 한 건이 한 줄이다. 한 주문에 SMT 의뢰가 여럿 담길 수 있다(같이 고른 의뢰).
// 입금확인은 통합 주문의 전이(PATCH /api/admin/orders/status)를 그대로 쓴다.

export const ADMIN_SMT_PAYMENT_TABS = ['all', 'awaiting_payment', 'paid', 'completed'] as const;
export type AdminSmtPaymentTab = (typeof ADMIN_SMT_PAYMENT_TABS)[number];

export const AdminSmtPaymentListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  tab: z.enum(ADMIN_SMT_PAYMENT_TABS).default('all'),
});
export type AdminSmtPaymentListQueryType = z.infer<typeof AdminSmtPaymentListQuery>;

/** 그 주문에 담긴 SMT 의뢰 한 줄. */
export const AdminSmtPaymentLine = z.object({
  /** sp_smt_order.id */
  orderRowId: z.number(),
  orderId: z.string(),
  title: z.string(),
  /** 상세로 가는 견적 행 번호 — 주문한 견적, 없으면 마지막 견적. */
  quoteRowId: z.number().nullable(),
  ctId: z.number(),
  ctStatus: z.string(),
  /** 지금 그 의뢰가 가리키는 카트 줄인가(취소 뒤 다시 주문하면 옛 줄은 false). */
  isCurrentAttempt: z.boolean(),
  isCanceled: z.boolean(),
  /** 이행 진행의 짧은 문구 — 고객 화면과 같은 말(자재 준비 · 자재 입고 완료 · 조립 중 · 검사 중 · 조립 완료) — 결제 전 · 취소 · 옛 줄이면 null. */
  progress: z.string().nullable().default(null),
});
export type AdminSmtPaymentLineType = z.infer<typeof AdminSmtPaymentLine>;

export const AdminSmtPaymentItem = z.object({
  odId: z.string(),
  /** 'YYYY-MM-DD HH:mm:ss'(한국 시각) */
  orderedAt: z.string().nullable(),
  mbId: z.string(),
  customerName: z.string(),
  odStatus: z.string(),
  /** 지금 살아 있는 SMT 줄 가운데 입금이 확인된 줄이 있는가. */
  isPaid: z.boolean(),
  settleCase: z.string(),
  /** 취소 · 쿠폰 · 배송비까지 반영한 주문 결제 대상액. */
  orderPrice: z.number(),
  receiptPrice: z.number(),
  misu: z.number(),
  lines: z.array(AdminSmtPaymentLine),
});
export type AdminSmtPaymentItemType = z.infer<typeof AdminSmtPaymentItem>;

export const AdminSmtPaymentCounts = z.object({
  all: z.number(),
  awaitingPayment: z.number(),
  paid: z.number(),
  completed: z.number(),
});
export type AdminSmtPaymentCountsType = z.infer<typeof AdminSmtPaymentCounts>;

export const AdminSmtPaymentListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminSmtPaymentItem),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    counts: AdminSmtPaymentCounts,
  }),
});
export type AdminSmtPaymentListResponseType = z.infer<typeof AdminSmtPaymentListResponse>;

// ── 관리자 — GET /api/admin/smt/badge-counts (SMT 메뉴 배지 · 단계 화면의 탭 건수) ─────────────────
// 「지금 관리자 차례」만 센다. 규칙: 단계 화면의 바깥 탭 [PCB | 부품 | 메탈마스크 | SMT] 건수 = 그 탭 안 화면의 강조 탭 건수(SMT 건만).
// 메뉴 배지 — 선적·입고는 바깥 탭 건수의 합, 발주·EQ 는 「전체」 탭의 할 일(의뢰 수, §20)이다: 탭은 저마다 발주서 · Case 를 세어 더하면
// 한 의뢰가 여러 번 세어지고, Case 없는 자재는 빠진다. 숫자의 정의를 서버 한 곳에 둔다 — 메뉴와 탭이 따로 세면 어긋난다(docs/SMARTSMT_INTEGRATION.md §13.20).
// 같은 일이 그 트랙의 메뉴(PCB · 스마트 BOM) 배지에도 든다 — 같은 건을 양쪽에서 보는 설계라 두 메뉴의 배지를 더하지 않는다.

export const AdminSmtBadgeCounts = z.object({
  /** 견적관리 — 견적 보내기 전(§15). 부품 검토 대기는 더하지 않는다 — 같은 의뢰가 두 번 세어진다. */
  quotes: z.number(),
  /**
   * 발주·EQ — all: 할 일이 있는 **의뢰 수**(「전체」 탭 · 메뉴 배지, §20) · PCB · 메탈마스크: 발주 대기 + 확인 승인 대기 ·
   * 부품: 발주 대기 + 공급사 구매 확인 대기 · SMT: 확인 요청 회신 옴.
   */
  pos: z.object({ all: z.number(), pcb: z.number(), stencil: z.number(), parts: z.number(), smt: z.number() }),
  /** 선적·입고 — all: 할 일이 있는 **의뢰 수**(「전체」 탭 · 메뉴 배지, §22) · PCB · 메탈마스크: 입고·처리 대기 · 부품: 내 차례. */
  logistics: z.object({ all: z.number(), pcb: z.number(), stencil: z.number(), parts: z.number() }),
  /** 주문·결제 — 입금 대기. */
  orders: z.number(),
  /** 생산·납품 — 자재 검수 + 배송 준비(§23). */
  assembly: z.number(),
  /** 클레임·A/S — 할 일(접수됨 + 검토 중 + 재작업 중). */
  claims: z.number(),
  /**
   * 메탈마스크 메뉴(§19) — PCB 메뉴의 배지와 같은 셈법을 SMT 의뢰의 메탈마스크에만 적용한다.
   * 견적요청: 요청 대기 + 회신 검토 · 발주·확인: 발주 대기 + 확인 승인 대기 · 송금: 미송금 · 선적·입고: 선적 등록 대기 + 입고·처리 대기.
   */
  mask: z.object({ rfqs: z.number(), pos: z.number(), remittances: z.number(), shipments: z.number() }),
});
export type AdminSmtBadgeCountsType = z.infer<typeof AdminSmtBadgeCounts>;

export const AdminSmtBadgeCountsResponse = z.object({
  result: z.literal(true),
  data: AdminSmtBadgeCounts,
});
export type AdminSmtBadgeCountsResponseType = z.infer<typeof AdminSmtBadgeCountsResponse>;
