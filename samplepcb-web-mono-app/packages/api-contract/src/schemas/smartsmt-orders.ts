import { z } from 'zod';
import { SMT_SHOP_ORDER_STATES } from './smartsmt-shop-order';
import type { SmtShopOrderState } from './smartsmt-shop-order';

// SmartSMT 의뢰 읽기 — samplepcb 가 보관한 의뢰를 내주는 주소의 계약 (docs/SMARTSMT_INTEGRATION.md §10).
//
// 의뢰 데이터(견적서 · 원본 파일 · 작업 상태 · 담당자 확정)는 samplepcb 한 곳에 둔다. 읽는 쪽은 둘이다.
//   ① SmartSMT 서버 — `/api/smartsmt/orders…` (SmartSMT 전용 토큰, 회원 아이디를 owner 로 넘긴다)
//      내 의뢰 목록 · 다시 부르기 · 검토서/견적서가 이 주소에서 읽는다. 전달 규격은 docs/SMARTSMT_DATA_REQUEST.html 3장.
//   ② samplepcb 고객 화면 — `/api/smt/orders` (회원 JWT, 본인 것만). 마이페이지 견적관리의 SMT 행.
//
// ①의 칸 이름은 견적서(envelope)와 같은 밑줄 표기다 — 응답 안에 견적서가 그대로 실리고, 받는 쪽(SmartSMT)의 표기다.
// 견적서 전송의 응답(`data.quoteId`)은 이미 쓰이고 있어 그대로 둔다. ②는 다른 고객 API 와 같은 표기(camelCase).

/** 담당자 처리 상태 — 임시 저장은 밖에 알리지 않는다(REVIEWING). */
export const SMARTSMT_PUBLIC_REVIEW_STATUSES = ['REVIEWING', 'CONFIRMED'] as const;
export type SmartsmtPublicReviewStatus = (typeof SMARTSMT_PUBLIC_REVIEW_STATUSES)[number];

/**
 * samplepcb 의 주문 상태(§13 의 영카트 주문) — SmartSMT 에 알리는 표기.
 * NONE 담지 않음 · CART 장바구니에 담김 · ORDERED 주문됨(새 견적 · 주문 요청을 받지 않는다) · CANCELED 주문 취소.
 */
export const SMARTSMT_PUBLIC_ORDER_STATES = ['NONE', 'CART', 'ORDERED', 'CANCELED'] as const;
export type SmartsmtPublicOrderState = (typeof SMARTSMT_PUBLIC_ORDER_STATES)[number];
export const toSmartsmtPublicOrderState = (state: SmtShopOrderState): SmartsmtPublicOrderState =>
  state === 'cart' ? 'CART' : state === 'ordered' ? 'ORDERED' : state === 'canceled' ? 'CANCELED' : 'NONE';

/**
 * smteyes 에서 바로 여는 화면(§27.4) — 열기 주소의 `view` 값. 이름은 smteyes 의 화면 메뉴 그대로다.
 * 확정된 의뢰는 어느 화면을 골라도 확정 견적서가 먼저 열리고, 거기서 [수정]을 누르면 고른 화면으로 간다.
 */
export const SMARTSMT_VIEWS = ['pcb', 'parts', 'smt', 'order', 'quote'] as const;
export type SmartsmtView = (typeof SMARTSMT_VIEWS)[number];
export const SMARTSMT_VIEW_LABELS: Readonly<Record<SmartsmtView, string>> = {
  pcb: 'PCB',
  parts: 'PART',
  smt: 'SMT',
  order: 'Order',
  quote: '견적서',
};

/** 회원 아이디 — 로그인 인계 토큰의 sub. SmartSMT 가 세션에서 꺼내 넘긴다. */
const Owner = z.string().trim().min(1).max(60);

export const SmartsmtOrderOwnerQuery = z.object({ owner: Owner });
export const SmartsmtOrderListQuery = z.object({
  owner: Owner,
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});
export type SmartsmtOrderListQueryType = z.infer<typeof SmartsmtOrderListQuery>;

export const SmartsmtOrderListItem = z.object({
  order_id: z.string(),
  /** 의뢰 이름 — header.title, 없으면 올린 파일 이름, 그것도 없으면 주문 번호. */
  title: z.string(),
  processes: z.array(z.string()),
  /** samplepcb 가 보관한 견적번호(그 주문의 마지막 견적). */
  quote_id: z.string(),
  requested_at: z.string(),
  review_status: z.enum(SMARTSMT_PUBLIC_REVIEW_STATUSES),
  /** 받은 가견적 합계(부가세 포함). 오지 않았으면 null. */
  estimated_total: z.number().nullable(),
  /** 담당자가 확정한 합계(부가세 포함). 확정 전에는 null. */
  confirmed_total: z.number().nullable(),
  currency: z.string().nullable(),
  // 아래 두 칸은 2026-12-12 에 더했다. 이 계약으로 **읽는** 쪽도 있다(되받기 — lib/smartsmt-replay.ts 가 다른 환경의 읽기 주소를 읽는다).
  // 그 환경이 아직 옛 판이면 칸이 오지 않으므로 기본값을 둔다.
  /** 고객이 지금 확정을 보고 주문을 요청한 시각(§14.3). 요청이 없거나, 요청 뒤 확정이 바뀌었으면 null. */
  order_requested_at: z.string().nullable().default(null),
  /** samplepcb 의 주문 상태 — ORDERED 인 의뢰에는 새 견적을 받지 않는다(409 ORDER_LOCKED). */
  order_state: z.enum(SMARTSMT_PUBLIC_ORDER_STATES).default('NONE'),
});
export type SmartsmtOrderListItemType = z.infer<typeof SmartsmtOrderListItem>;

export const SmartsmtOrderListResponse = z.object({
  result: z.literal(true),
  data: z.object({ total: z.number(), items: z.array(SmartsmtOrderListItem) }),
});
export type SmartsmtOrderListResponseType = z.infer<typeof SmartsmtOrderListResponse>;

/** 보관한 원본 파일 한 줄 — `…/files/{part}` 로 내려받는다. */
export const SmartsmtOrderFile = z.object({
  part: z.string(),
  name: z.string(),
  bytes: z.number(),
  sha256: z.string().nullable(),
});
export type SmartsmtOrderFileType = z.infer<typeof SmartsmtOrderFile>;

export const SmartsmtOrderDetailResponse = z.object({
  result: z.literal(true),
  data: z.object({
    order_id: z.string(),
    title: z.string(),
    quote_id: z.string(),
    requested_at: z.string(),
    review_status: z.enum(SMARTSMT_PUBLIC_REVIEW_STATUSES),
    confirmed_at: z.string().nullable(),
    /** 고객 안내 글. 없으면 빈 글자. */
    customer_note: z.string(),
    /** 받은 견적서 그대로. */
    envelope: z.record(z.string(), z.unknown()),
    /**
     * 확정 금액을 채운 견적서(applySmartsmtReview). 확정 전에는 null.
     * 맨 위 `staff_edits` 에 담당자가 고친 칸의 경로가 실린다(§14.1). header.quote_id 는 확정한 견적의 번호 그대로다.
     */
    confirmed_envelope: z.record(z.string(), z.unknown()).nullable(),
    /** 받은 작업 상태 그대로. 오지 않았으면 null. */
    state: z.unknown(),
    files: z.array(SmartsmtOrderFile),
    /** 고객이 지금 확정을 보고 주문을 요청한 시각(§14.3). 요청이 없거나, 요청 뒤 확정이 바뀌었으면 null. 옛 판은 싣지 않는다(기본값). */
    order_requested_at: z.string().nullable().default(null),
    order_state: z.enum(SMARTSMT_PUBLIC_ORDER_STATES).default('NONE'),
  }),
});
export type SmartsmtOrderDetailResponseType = z.infer<typeof SmartsmtOrderDetailResponse>;

// ── 주문 요청 — POST /api/smartsmt/orders/:orderId/order-request (docs/SMARTSMT_INTEGRATION.md §14.3) ──────
// 고객이 SmartSMT 화면에서 담당자 확정 견적을 보고 "이대로 주문"을 누르면 SmartSMT 서버가 보낸다. 견적서 · 파일은 오지 않는다.
// samplepcb 는 **고객이 그 확정을 확인했다는 기록**만 남긴다 — 결제는 지금처럼 samplepcb 견적관리에서 한다.
// 요청은 그때의 확정(quote_id + confirmed_at)에 묶인다. 한 건 조회에서 받은 두 값을 그대로 돌려보내고, 그 사이 확정이 바뀌었으면 거절한다.

export const SMARTSMT_ORDER_REQUEST_STAGE = 'ORDER_REQUESTED';

export const SmartsmtOrderRequestBody = z.object({
  order_id: z.string().trim().min(1).max(100),
  /** 고객이 확인한 확정 견적서의 quote_id — 한 건 조회의 quote_id. */
  quote_id: z.string().trim().min(1).max(100),
  /** 고객이 확인한 확정 시각 — 한 건 조회의 confirmed_at(ISO 8601). */
  confirmed_at: z.string().trim().min(1).max(40),
  send_stage: z.literal(SMARTSMT_ORDER_REQUEST_STAGE),
  customer_confirm: z.object({
    /** 확인한 회원 아이디 — 의뢰의 주인이어야 한다. */
    mb_id: Owner,
    /** 고객이 확인한 시각(ISO 8601). */
    at: z.string().trim().min(1).max(40),
  }),
});
export type SmartsmtOrderRequestBodyType = z.infer<typeof SmartsmtOrderRequestBody>;

/** 받았다. duplicate=true 는 같은 확정에 대한 요청을 이미 받아 둔 경우 — 처음 받은 시각을 그대로 돌려준다. */
export const SmartsmtOrderRequestResponse = z.object({
  result: z.literal(true),
  data: z.object({
    order_id: z.string(),
    quote_id: z.string(),
    order_requested_at: z.string(),
    duplicate: z.boolean(),
  }),
});
export type SmartsmtOrderRequestResponseType = z.infer<typeof SmartsmtOrderRequestResponse>;

// ── 고객 화면 — GET /api/smt/orders (본인 의뢰만) ────────────────────────────────────────

export const SmtMyOrderListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});

export const SmtMyOrder = z.object({
  orderId: z.string(),
  title: z.string(),
  processes: z.array(z.string()),
  quoteId: z.string(),
  requestedAt: z.string(),
  reviewStatus: z.enum(['reviewing', 'confirmed']),
  /** 가견적 합계(부가세 포함). */
  estimatedTotal: z.number().nullable(),
  /** 확정 합계(부가세 포함). 확정 전에는 null. */
  confirmedTotal: z.number().nullable(),
  currency: z.string().nullable(),
  /** SmartSMT 화면으로 가는 주소. 설정이 없으면 null(링크를 걸지 않는다). */
  openUrl: z.string().nullable(),
  /**
   * 화면을 골라 여는 주소(§27.4) — smteyes 의 화면 순서. 주소를 모르거나 **주문된 의뢰**면 빈 목록이다
   * (주문된 의뢰는 SmartSMT 가 작업 화면을 다시 열지 않는다 — openUrl 의 확정 견적서만 본다).
   */
  views: z.array(z.object({ view: z.enum(SMARTSMT_VIEWS), label: z.string(), url: z.string() })),
  /** 영카트 주문 상태(§13) — 카트 줄에서 읽는다. 카트를 읽지 못하면 'none'. */
  orderState: z.enum(SMT_SHOP_ORDER_STATES),
  /** 지금 주문할 수 있는가 — 담당자 확정 · 원화 · 아직 주문되지 않음. */
  orderable: z.boolean(),
  /** 영카트 주문 번호 — 주문됨 · 주문 취소일 때만. */
  odId: z.string().nullable(),
});
export type SmtMyOrderType = z.infer<typeof SmtMyOrder>;

export const SmtMyOrderListResponse = z.object({
  result: z.literal(true),
  data: z.object({ items: z.array(SmtMyOrder), total: z.number() }),
});
export type SmtMyOrderListResponseType = z.infer<typeof SmtMyOrderListResponse>;
