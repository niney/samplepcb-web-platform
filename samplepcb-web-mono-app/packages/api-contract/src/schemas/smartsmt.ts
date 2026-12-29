import { z } from 'zod';
import { AdminCaseCustomer, AdminEstimateCompany } from './admin';
import { ApiError } from './common';
import { SMARTSMT_VIEWS } from './smartsmt-orders';
import { AdminSmtReview, SmartsmtPartsCase, SmartsmtPcbSpecEdit } from './smartsmt-review';
import { AdminSmtAssembly, AdminSmtPart, AdminSmtShopOrder, AdminSmtTrackPrice, SMT_PART_KINDS } from './smartsmt-shop-order';

// SmartSMT 연동 — 견적서 수신 계약 (docs/SMARTSMT_INTEGRATION.md).
//
// SmartSMT(바깥의 SMT 견적 계산 서버)가 확정한 견적서를 multipart 로 보낸다. 보내는 쪽은 재시도가 없고
// 실패하면 담당자가 다시 보내야 하므로, 받는 스키마는 **느슨하게** 둔다 — 꼭 필요한 칸만 검사하고
// 나머지는 모르는 칸까지 그대로 통과시킨다. 코드 값(basis·status·reason …)을 enum 으로 막지 않는다.

/** multipart 파트 이름 — 견적서 전송 양식 0.3 의 "Multipart 파트 목록". */
/** 이름을 아는 파일 파트 — 화면 라벨과 보관 종류를 정해 둔 것. 이 밖의 이름도 아래 규칙에 맞으면 받는다. */
export const SMARTSMT_FILE_PARTS = ['gerber_archive', 'bom', 'cpl'] as const;
export type SmartsmtFilePart = (typeof SMARTSMT_FILE_PARTS)[number];
/**
 * 파일 파트의 이름 규칙 — 소문자로 시작하고 소문자 · 숫자 · 밑줄, 32자까지(packing · stackup · report 처럼).
 * SmartSMT 가 파트를 늘려도 우리 코드를 고치지 않고 받기 위한 규칙이다. 이름이 규칙에 맞지 않는 파일은 읽지 않는다.
 */
export const SMARTSMT_FILE_PART_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;
/** 견적서 하나에 딸려 오는 파일 수의 한도. 넘는 파일은 읽지 않는다. */
export const SMARTSMT_MAX_FILE_PARTS = 12;
/** 작업 상태(state 파트)의 한도 — 8MB. 넘으면 견적서를 받지 않는다(413). */
export const SMARTSMT_MAX_STATE_BYTES = 8 * 1024 * 1024;

/** 견적서(envelope) — 수신 때 꼭 있어야 하는 칸만. 나머지는 passthrough. */
export const SmartsmtEnvelope = z
  .object({
    kind: z.literal('smartsmt.quote'),
    envelope_version: z.string().min(1).max(16),
    header: z
      .object({
        quote_id: z.string().min(1).max(100),
        order_id: z.string().min(1).max(100),
        made_at: z.string().min(1),
      })
      .passthrough(),
    quote: z.object({}).passthrough(),
  })
  .passthrough();
export type SmartsmtEnvelopeType = z.infer<typeof SmartsmtEnvelope>;

/**
 * 수신 응답의 사유 코드 — 실패 응답 본문 `detail.reason` 과 수신 기록(sp_smt_receive_log.reason)에 같은 값으로 남는다.
 * 인증 4종은 SmartSMT 전달 규격(docs/SMARTSMT_AUTH_REQUEST.html 3.4)과 같다.
 */
export const SMARTSMT_INBOUND_REASONS = [
  'NO_TOKEN',
  'BAD_TOKEN',
  'WRONG_AUDIENCE',
  'EXPIRED',
  /** 우리 쪽 공유 비밀이 설정되지 않음(503). */
  'NOT_CONFIGURED',
  /** multipart 가 아니거나 파트를 읽을 수 없음. */
  'INVALID_REQUEST',
  /** 파일·값 파트가 한도를 넘음(413). */
  'TOO_LARGE',
  /** envelope 파트가 없거나 꼭 있어야 하는 칸이 없음. */
  'INVALID_ENVELOPE',
  /** multipart 의 quote_id·order_id 가 견적서 안 값과 다름. */
  'ID_MISMATCH',
  /** 읽기 주소 — 그런 의뢰 · 파일이 없거나 주인이 다름(404). */
  'NOT_FOUND',
  /** 동봉 파일의 크기·해시가 견적서의 파일 목록과 다름. */
  'FILE_MISMATCH',
  /** 파일서버 저장 실패(502) — 다시 보내면 된다. */
  'FILE_STORE_FAILED',
  /** 이미 주문된 의뢰(409) — 새 견적 · 주문 요청을 받지 않는다. 바꾸려면 주문을 취소하거나 새 의뢰로 보낸다(§13). */
  'ORDER_LOCKED',
  /** 주문 요청 — 아직 담당자가 확정하지 않은 의뢰(409, §14.3). */
  'NOT_CONFIRMED',
  /**
   * 보낸 쪽이 아는 확정이 지금 확정과 다름(409). 의뢰를 다시 읽어 고객에게 보여 준 뒤 다시 보낸다.
   *  · 주문 요청 — 고객이 본 확정(quote_id · confirmed_at)이 지금 확정과 다르다(§14.3).
   *  · 견적서 전송 — 담당자가 확정한 의뢰인데 고객이 본 확정(함께 온 confirmed, 없으면 보내기 직전에 읽어 간 것)이 지금 확정이 아니다(§33.1).
   */
  'CONFIRM_CHANGED',
] as const;
export type SmartsmtInboundReason = (typeof SMARTSMT_INBOUND_REASONS)[number];

/** 실패 응답 본문 — SmartSMT 서버가 쓰는 모양(`{"detail":{"reason","message"}}`)에 맞춘다. */
export const SmartsmtErrorBody = z.object({
  detail: z.object({ reason: z.string(), message: z.string() }),
});
export type SmartsmtErrorBodyType = z.infer<typeof SmartsmtErrorBody>;

// ── 견적서 가져오기 (관리자) — POST /api/admin/smt/pull ─────────────────────────────────────
// 관리자가 주문 번호로 SmartSMT 에서 견적서를 당겨 온다(GET {SmartSMT}/api/pricing/envelope). 파일은 오지 않는다.
// 전송을 놓쳤을 때의 보완 수단이다 — SmartSMT 의 보관 기간(24시간)이 지나면 가져올 수 없다.

export const AdminSmtPullBody = z.object({
  orderId: z.string().trim().min(1).max(100),
  /**
   * 담당자가 풀겠다고 한 확정의 시각(409 QUOTE_CONFIRMED 의 confirmed.confirmedAt) — 그 확정을 풀고 가져온다(§33.3).
   * 주지 않았거나 그사이 다시 확정했으면 409 로 묻는다.
   */
  replaceConfirmedAt: z.string().datetime().optional(),
});
export type AdminSmtPullBodyType = z.infer<typeof AdminSmtPullBody>;

/** 가져오면 풀리는 확정 — 무엇이 풀리는지 물을 때 보인다. total 은 부가세를 더한 합계다. */
export const AdminSmtPullConfirmed = z.object({
  quoteId: z.string(),
  confirmedAt: z.string(),
  total: z.number(),
  currency: z.string().nullable(),
});
export type AdminSmtPullConfirmedType = z.infer<typeof AdminSmtPullConfirmed>;

/** 가져오기의 409 — confirmed 는 QUOTE_CONFIRMED 일 때만 온다. */
export const AdminSmtPullConflict = ApiError.extend({ confirmed: AdminSmtPullConfirmed.optional() });

/**
 * 가져온 견적에 없는 동봉 파일을 **되받을 환경**(개발 서버)에서 받아 붙인 결과 — 그 환경이 설정된 로컬 개발기에서만 온다
 * (docs/SMARTSMT_INTEGRATION.md §13.17). files 이번에 붙인 파트 · missing 여전히 없는 파트 · error 받지 못한 사유(없으면 null).
 */
export const AdminSmtPullReplay = z.object({
  host: z.string(),
  files: z.array(z.string()),
  missing: z.array(z.string()),
  error: z.string().nullable(),
});
export type AdminSmtPullReplayType = z.infer<typeof AdminSmtPullReplay>;

/** duplicate=true 는 SmartSMT 가 준 견적(quote_id)을 이미 갖고 있는 경우 — 새로 저장하지 않는다. */
export const AdminSmtPullResponse = z.object({
  result: z.literal(true),
  data: z.object({
    quoteId: z.string(),
    orderId: z.string(),
    duplicate: z.boolean(),
    replay: AdminSmtPullReplay.optional(),
  }),
});
export type AdminSmtPullResponseType = z.infer<typeof AdminSmtPullResponse>;

/**
 * 가져오기 실패 코드 — 응답 `{error, message}` 의 error.
 *  SMARTSMT_NOT_CONFIGURED  503  우리 쪽 SmartSMT 주소 또는 공유 비밀 미설정
 *  SMARTSMT_UNREACHABLE     502  접속 실패 · 응답 시간 초과
 *  SMARTSMT_AUTH_REJECTED   502  SmartSMT 가 우리 토큰을 받지 않음(비밀이 서로 다르거나 SmartSMT 가 아직 토큰 방식이 아님)
 *  SMARTSMT_NOT_FOUND       404  주문 없음 또는 보관 기간(24시간) 만료
 *  SMARTSMT_NOT_READY       409  담당자 계산 전(NO_INPUTS) 또는 확정 전 견적(NOT_PUBLISHABLE)
 *  SMARTSMT_RECALCULATING   409  수량을 바꾼 직후라 부품 금액이 바꾸기 전 세트 수로 왔다 — 저장하지 않는다(§33.2)
 *  SMARTSMT_BAD_RESPONSE    502  견적서가 아닌 응답 · 다른 주문의 견적서 · 예상하지 못한 상태 코드
 *  ORDER_LOCKED             409  이미 주문된 의뢰 — 새 견적을 받지 않는다(§13)
 *  QUOTE_CONFIRMED          409  담당자가 확정한 견적이 있다 — 그 확정을 풀겠다고 해야(replaceConfirmedAt) 가져온다(§33.3)
 */
export const SMARTSMT_PULL_ERRORS = [
  'SMARTSMT_NOT_CONFIGURED',
  'SMARTSMT_UNREACHABLE',
  'SMARTSMT_AUTH_REJECTED',
  'SMARTSMT_NOT_FOUND',
  'SMARTSMT_NOT_READY',
  'SMARTSMT_RECALCULATING',
  'SMARTSMT_BAD_RESPONSE',
  'ORDER_LOCKED',
  'QUOTE_CONFIRMED',
] as const;
export type SmartsmtPullError = (typeof SMARTSMT_PULL_ERRORS)[number];

// ── 관리자 화면 — /api/admin/smt/* (모듈 SMT) ───────────────────────────────────────────────
// 금액 칸은 number | null 이다. **null = 미정, 0 = 0원** — 화면에서 둘을 섞지 않는다.

/** 견적관리 목록의 탭(§15). unsent = 지금 견적을 고객에게 보내지 않음(확정 전) · sent = 보냄(확정). */
export const ADMIN_SMT_ORDER_TABS = ['all', 'unsent', 'sent'] as const;
export type AdminSmtOrderTab = (typeof ADMIN_SMT_ORDER_TABS)[number];

export const AdminSmtOrderListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  tab: z.enum(ADMIN_SMT_ORDER_TABS).default('all'),
  /** 견적번호(지난 견적 포함) · 의뢰 이름 · 주문 번호 · 고객 아이디 · 고객 이름 부분 일치. */
  search: z.string().trim().min(1).max(100).optional(),
});
export type AdminSmtOrderListQueryType = z.infer<typeof AdminSmtOrderListQuery>;

/** 견적 한 건의 요약(목록용으로 뽑아 올린 값). id 는 sp_smt_quote 의 행 번호 — 상세 주소에 쓴다. */
export const AdminSmtQuoteSummary = z.object({
  id: z.number(),
  quoteId: z.string(),
  /** push = SmartSMT 가 보냄, pull = 관리자가 가져옴(파일 없음). */
  source: z.string(),
  madeAt: z.string().nullable(),
  receivedAt: z.string(),
  currency: z.string().nullable(),
  strategy: z.string().nullable(),
  quoteStatus: z.string().nullable(),
  quantity: z.number().nullable(),
  /** SMT 작업비만(quote.total). */
  smtTotal: z.number().nullable(),
  /** 최종 금액(quote.integrated.totals.total). */
  finalTotal: z.number().nullable(),
  /**
   * 추정 금액 — 확정 금액이 미정(null)일 때 SmartSMT 가 따로 싣는 가견적이다. 고객 화면의 "최종합계"가 이 값이다.
   * smtEstimatedTotal = quote.estimated_total(SMT 작업비만), finalEstimatedTotal = quote.integrated.totals.estimated_total.
   * **확정 금액이 아니다** — 화면에서 "추정"이라고 이름을 붙여 보인다.
   */
  smtEstimatedTotal: z.number().nullable(),
  finalEstimatedTotal: z.number().nullable(),
  /**
   * 관리자 확정(항목별 가격 수정, smartsmt-review.ts) — draft 임시 저장 · confirmed 확정. 손대지 않았으면 null.
   * reviewTotal 은 그때 계산한 합계(부가세 포함).
   */
  reviewStatus: z.string().nullable(),
  reviewTotal: z.number().nullable(),
  /** 합계를 막은 블록 이름. 비어 있지 않으면 합계 미확정. */
  blockedBy: z.array(z.string()),
  /**
   * 고객이 이 견적의 **지금 확정**을 SmartSMT 화면에서 보고 주문을 요청한 시각(§14.3). 없으면 null.
   * 확정을 다시 하거나 풀면 지난 요청이 되어 null 로 돌아간다. 결제와는 별개다 — 주문 상태는 shopOrder 가 말한다.
   */
  orderRequestedAt: z.string().nullable().default(null),
});
export type AdminSmtQuoteSummaryType = z.infer<typeof AdminSmtQuoteSummary>;

export const AdminSmtOrder = z.object({
  id: z.number(),
  orderId: z.string(),
  ownerMbId: z.string().nullable(),
  ownerName: z.string().nullable(),
  /** 견적서의 owner_mb_id 가 우리 회원인가. 아이디가 오지 않았으면 null. */
  ownerIsMember: z.boolean().nullable(),
  quoteCount: z.number(),
  firstReceivedAt: z.string(),
  lastReceivedAt: z.string(),
});
export type AdminSmtOrderType = z.infer<typeof AdminSmtOrder>;

/**
 * 요청 조달 방식(§15) — 견적서가 시킨 공정과 사급 부품 줄 수로 가른다. 견적서의 parts_supply · metal_mask_supply 는
 * 시키지 않은 품목도 '도급'으로 와서 쓰지 않는다.
 *   turnkey 도급 · partial 일부 사급(부품을 시켰는데 고객이 보내는 줄이 있다) · customer 사급(조립은 시켰는데 이 품목은 안 시켰다)
 *   · none 해당 없음(조립도 이 품목도 시키지 않았다) · reuse 재사용(메탈마스크를 기존 것으로 — 만들지 않는다)
 * 고객이 통째로 보내는 품목(메탈마스크 고객 제공 · 부품 줄 전부 고객 제공)은 공정 목록에 있어도 사급이다(§25).
 */
export const SMT_SUPPLY_MODES = ['turnkey', 'partial', 'customer', 'none', 'reuse'] as const;
export type SmtSupplyMode = (typeof SMT_SUPPLY_MODES)[number];
export const SMT_SUPPLY_MODE_LABELS: Readonly<Record<SmtSupplyMode, string>> = {
  turnkey: '도급',
  partial: '일부 사급',
  customer: '사급',
  none: '해당 없음',
  reuse: '기존 것 재사용',
};
export const AdminSmtSupplyMode = z.object({
  kind: z.enum(SMT_PART_KINDS),
  mode: z.enum(SMT_SUPPLY_MODES),
  /** 고객이 보내는 부품 줄 수 — partial 일 때만. */
  customerLines: z.number().nullable(),
});
export type AdminSmtSupplyModeType = z.infer<typeof AdminSmtSupplyMode>;

/**
 * 견적을 보내기 전 트랙의 진행(§15) — PCB · 부품이 각 트랙에서 확정돼야 SMT 견적을 보낼 수 있다(§13.8). 메탈마스크는 막지 않는다(§19).
 *   waiting 시작 전(PCB · 메탈마스크는 협력사 견적요청 전, 부품은 검토 시작 전) · working 진행 중 · confirmed 확정
 *   · unlinked 이어진 Case 가 없다(금액을 SMT 상세에서 직접 넣는다)
 */
export const SMT_TRACK_STEPS = ['waiting', 'working', 'confirmed', 'unlinked'] as const;
export type SmtTrackStep = (typeof SMT_TRACK_STEPS)[number];
export const AdminSmtOrderTrack = z.object({
  kind: z.enum(SMT_PART_KINDS),
  step: z.enum(SMT_TRACK_STEPS),
  /** 그 트랙의 Case 번호. 이어지지 않았으면 null. */
  refId: z.number().nullable(),
});
export type AdminSmtOrderTrackType = z.infer<typeof AdminSmtOrderTrack>;

/** 견적관리 목록의 한 줄 — 주문 하나, 값은 모두 마지막에 받은 견적 기준. */
export const AdminSmtOrderItem = AdminSmtOrder.extend({
  /** 의뢰 이름 — 없으면 제조 파일 이름, 그것도 없으면 주문 번호. */
  title: z.string(),
  /** 마지막에 받은 견적. */
  latest: AdminSmtQuoteSummary.nullable(),
  /** 고객 희망 납기(YYYY-MM-DD). 지정하지 않았으면 null. */
  dueOn: z.string().nullable(),
  /** PCB · 전자부품 · 메탈마스크의 조달 방식. 견적이 없으면 빈 목록. */
  supply: z.array(AdminSmtSupplyMode),
  /** 시킨 PCB · 메탈마스크 · 부품의 트랙 진행. 시키지 않은 것은 싣지 않는다. */
  tracks: z.array(AdminSmtOrderTrack),
  /** 영카트 주문 상태(§13) — 담은 적이 없으면 state 'none'. 카트를 읽지 못하면 null(목록은 뜬다). */
  shopOrder: AdminSmtShopOrder.nullable(),
});
export type AdminSmtOrderItemType = z.infer<typeof AdminSmtOrderItem>;

export const AdminSmtOrderListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminSmtOrderItem),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
    /** 검색어를 뺀 탭별 주문 수. */
    counts: z.object({
      all: z.number(),
      unsent: z.number(),
      sent: z.number(),
    }),
  }),
});
export type AdminSmtOrderListResponseType = z.infer<typeof AdminSmtOrderListResponse>;

/** 동봉 파일 한 줄. fileId 가 있으면 내려받을 수 있다(GET /api/admin/smt/files/:fileId). */
export const AdminSmtQuoteFile = z.object({
  part: z.string(),
  name: z.string().nullable(),
  bytes: z.number().nullable(),
  sha256: z.string().nullable(),
  /** match | unlisted | missing — SMARTSMT_FILE_CHECK_LABELS */
  check: z.string(),
  fileId: z.number().nullable(),
});
export type AdminSmtQuoteFileType = z.infer<typeof AdminSmtQuoteFile>;

/**
 * 부품 블록이 가리키는 우리 BOM 견적(docs/SMARTSMT_INTEGRATION.md §12.17). SmartSMT 는 부품 견적을 사내 BOM API(/api/svc)로 내고
 * 그 견적 번호를 PARTS 블록의 quote_ref 로 싣는다 — 그래서 받은 견적서의 부품 줄은 그 BOM 견적의 행과 같은 순서다.
 *   linked        찾았고 서비스 계정의 견적이며 행 수가 부품 줄 수와 같다 — rows 가 줄 순서대로 온다(부품 줄이 없는 옛 견적서는 rows 가 비어 온다)
 *   line_mismatch 찾았지만 행 수가 부품 줄 수와 다르다(견적서를 만든 뒤 BOM 견적이 바뀌었다) — 줄 대조를 하지 않는다(rows 비어 있음)
 *   not_found     그 번호의 BOM 견적이 없다(지워졌거나 다른 환경의 번호)
 *   not_service   그 번호가 서비스 계정의 견적이 아니다(다른 환경의 번호가 이 환경의 남의 견적과 겹쳤다) — 그 견적의 내용은 싣지 않는다
 */
export const SMARTSMT_PARTS_BOM_STATES = ['linked', 'line_mismatch', 'not_found', 'not_service'] as const;
export type SmartsmtPartsBomState = (typeof SMARTSMT_PARTS_BOM_STATES)[number];

export const AdminSmtPartsBomRow = z.object({
  /** 견적서 부품 줄 번호(0부터) — PARTS 블록 detail.lines 의 순서. */
  line: z.number().int().min(0),
  /** BOM 견적 행(sp_bom_quote_item) 번호 — 후보 조회(/api/admin/bom-quotes/:id/items/:itemId/candidates)에 쓴다. */
  itemId: z.string(),
  mpn: z.string(),
  /** BOM 원본에서 읽은 품번(sourceRow.inputPartNumber) — 지금 품번(mpn)과 다르면 다른 부품으로 바뀐 행이다(대체품). 원본 행이 없으면 null. */
  inputMpn: z.string().nullable(),
  manufacturerName: z.string().nullable(),
  included: z.boolean(),
  orderQty: z.number(),
  lineTotalKrw: z.number().nullable(),
  /** 지금 선정된 구매 조건 — 없으면 null(가격 없는 행). */
  offer: z
    .object({
      supplier: z.string(),
      unitPriceKrw: z.number().nullable(),
      breakQty: z.number(),
      stock: z.number().nullable(),
    })
    .nullable(),
  /** 엔진이 찾은 부품 후보 수(공급사 중복을 제조사+품번으로 묶은 수 — 후보 서랍에 보이는 수와 같다). 선정 근거가 없는 행은 0. */
  candidateCount: z.number().int().min(0),
  /** 관리자 BOM 상세 「검토 상태」와 같은 판정(@sp/utils bomQuoteAdminAttention) — kind · reasons 의 값은 그쪽 것 그대로. */
  attention: z.object({ kind: z.string(), reasons: z.array(z.string()) }),
  /** 관리자 품목 확인 — required 확인 대상인가 · completed 확인을 마쳤는가 · stale 확인한 뒤 행이 바뀌어 다시 봐야 하는가. */
  review: z.object({ required: z.boolean(), completed: z.boolean(), stale: z.boolean() }),
  partId: z.string().nullable(),
});
export type AdminSmtPartsBomRowType = z.infer<typeof AdminSmtPartsBomRow>;

export const AdminSmtPartsBom = z.object({
  /** PARTS 블록의 quote_ref(= BOM 견적 번호). */
  quoteRef: z.string(),
  state: z.enum(SMARTSMT_PARTS_BOM_STATES),
  /** 이어진 BOM 견적 — linked · line_mismatch 일 때만. */
  bom: z
    .object({
      id: z.string(),
      status: z.string(),
      title: z.string(),
      /** 계산에 든 행 수(고른 시트의 행). */
      itemCount: z.number(),
      /** 부품값 합(원) — 견적서의 detail.items_total_krw 와 다르면 견적서를 만든 뒤 BOM 견적이 바뀐 것이다. */
      itemsTotal: z.number(),
      uncostedCount: z.number(),
      setQty: z.number(),
      usdKrwRateUsed: z.number().nullable(),
      updatedAt: z.string(),
      /** 관리자가 이 견적의 품목을 확인 · 변경할 수 있는가(@sp/utils isBomQuoteAdminEditable — 서비스 계정의 작성 중 견적 포함). */
      editable: z.boolean(),
    })
    .nullable(),
  rows: z.array(AdminSmtPartsBomRow),
});
export type AdminSmtPartsBomType = z.infer<typeof AdminSmtPartsBom>;

export const AdminSmtQuoteDetailResponse = z.object({
  result: z.literal(true),
  data: z.object({
    order: AdminSmtOrder,
    quote: AdminSmtQuoteSummary.extend({
      envelopeVersion: z.string(),
      lang: z.string().nullable(),
      finalSupplyPrice: z.number().nullable(),
      finalVat: z.number().nullable(),
      /** 이 주문의 마지막 견적인가. */
      isLatest: z.boolean(),
    }),
    /**
     * 받은 견적서 전체(관리자 전용). 칸 구성은 SmartSMT 「견적서 전송 양식」을 따르고 모르는 칸도 그대로 온다 —
     * 화면은 아는 칸만 골라 보이고 나머지는 원문으로 보인다. labor_charge · user_edits 는 고객 화면에 내보내지 않는 값이다.
     */
    envelope: z.record(z.string(), z.unknown()),
    files: z.array(AdminSmtQuoteFile),
    /** 관리자가 항목 금액을 고쳐 저장한 것. 없으면 null. */
    review: AdminSmtReview.nullable(),
    /** 같은 주문의 견적들(최근 것부터). envelopeVersion 은 견적서 양식의 판이다. */
    history: z.array(AdminSmtQuoteSummary.extend({ isLatest: z.boolean(), envelopeVersion: z.string() })),
    /** 이 견적의 품목별 조달 방식(§17) — 견적관리 목록의 「요청 조달 방식」과 같은 판정. */
    supply: z.array(AdminSmtSupplyMode),
    /**
     * 통합 견적서의 「수신」 — 견적서 주인(owner_mb_id)의 지금 회원 정보. SmartSMT 로그인 인계(spcb/sso/smartsmt.php)와 같은 규칙
     * (회사명 = 회원 프로필 → mb_2, 연락처 = 휴대폰 → 일반전화, 이메일이 아이디와 같으면 뺀다)이라 smteyes 의 수신 칸과 같은 값이다.
     * 아이디가 없거나 탈퇴 · 차단 회원이면 null. docs/SMARTSMT_INTEGRATION.md §12.13.
     */
    recipient: AdminCaseCustomer.nullable(),
    /** 통합 견적서의 「공급자」 · 결제계좌 — 쇼핑몰 기본환경설정(g5_shop_default, 관리자 견적서 공통). 읽지 못하면 null. */
    supplier: AdminEstimateCompany.nullable(),
    /**
     * 부품 블록이 가리키는 우리 BOM 견적과 줄별 요약(읽기만) — 부품 블록에 견적 번호(quote_ref)가 없으면 null.
     * 읽지 못해도 화면은 뜨게 null. docs/SMARTSMT_INTEGRATION.md §12.17.
     */
    partsBom: AdminSmtPartsBom.nullable(),
    /**
     * 이 의뢰의 영카트 주문 상태(§13). locked 는 **이 견적**의 확정을 바꿀 수 없다는 뜻이다 — 주문된 의뢰의 주문한 견적.
     * 카트를 읽지 못하면 null(화면은 뜬다 — 저장할 때 서버가 다시 본다).
     */
    shopOrder: AdminSmtShopOrder.nullable(),
    /**
     * 이 의뢰의 이행 파트(§13.6) — PCB · 메탈마스크 · 부품 순. 파트마다 그 트랙의 Case 가 있는지, 지금 만들 수 있는지, 진행 한 줄.
     * 읽지 못하면 빈 목록(화면은 「주요 내용」에 진행 줄을 그리지 않는다).
     */
    parts: z.array(AdminSmtPart),
    /** SMT 조립(§13.7) — 주문되지 않은 의뢰 · 읽지 못했으면 null. */
    assembly: AdminSmtAssembly.nullable().default(null),
    /** 트랙의 금액(§13.8) — 이 견적이 의뢰의 지금 견적일 때 PCB · 메탈마스크 · 부품 금액이 어디까지 정해졌나. 지난 견적이면 빈 목록. */
    trackPrices: z.array(AdminSmtTrackPrice).default([]),
    /** 담당자가 PCB 진행 건에서 고친 사양(§27.3) — 확정하면 고객 화면에 전해지는 칸만. 고친 것이 없거나 지난 견적이면 빈 목록. */
    pcbSpecEdits: z.array(SmartsmtPcbSpecEdit).default([]),
    /** 부품 진행 건의 지금 부품 · 구매 값(§29.5) — 확정하면 고객의 부품 줄이 되는 값. 주문된 견적이면 확정할 때 남긴 값. 지난 견적이면 null. */
    partsCase: SmartsmtPartsCase.nullable().default(null),
  }),
});
export type AdminSmtQuoteDetailResponseType = z.infer<typeof AdminSmtQuoteDetailResponse>;

/** 수신 기록의 결과 — accepted 받음 · duplicate 이미 받은 견적 · rejected 거절(4xx) · failed 실패(5xx). */
export const SMARTSMT_RECEIVE_RESULTS = ['accepted', 'duplicate', 'rejected', 'failed'] as const;
export type SmartsmtReceiveResult = (typeof SMARTSMT_RECEIVE_RESULTS)[number];

export const AdminSmtReceiveLogQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
  result: z.enum(SMARTSMT_RECEIVE_RESULTS).optional(),
});
export type AdminSmtReceiveLogQueryType = z.infer<typeof AdminSmtReceiveLogQuery>;

export const AdminSmtReceiveLogItem = z.object({
  id: z.number(),
  result: z.string(),
  reason: z.string().nullable(),
  httpStatus: z.number(),
  quoteId: z.string().nullable(),
  orderId: z.string().nullable(),
  bytes: z.number().nullable(),
  durationMs: z.number(),
  remoteAddr: z.string().nullable(),
  message: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminSmtReceiveLogItemType = z.infer<typeof AdminSmtReceiveLogItem>;

export const AdminSmtReceiveLogResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminSmtReceiveLogItem),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
  }),
});
export type AdminSmtReceiveLogResponseType = z.infer<typeof AdminSmtReceiveLogResponse>;

/** 연동 상태 — 설정 여부만 알린다. 공유 비밀의 값은 어떤 응답에도 싣지 않는다. */
export const AdminSmtLinkStatusResponse = z.object({
  result: z.literal(true),
  data: z.object({
    /** 공유 비밀이 쓸 수 있는 값으로 설정돼 있는가(없음 · 너무 짧음 · JWT_SECRET 과 같음 = false). */
    secretConfigured: z.boolean(),
    /** 가져오기가 부르는 SmartSMT 주소. 미설정이면 null. */
    baseUrl: z.string().nullable(),
    timeoutMs: z.number(),
    /** SmartSMT 가 견적서를 보내는 우리 경로. */
    inboundPath: z.string(),
    /** SmartSMT 가 회원 브라우저를 보내는 우리 경로(로그인 인계 — 설정은 sp-php 쪽에 있다). */
    ssoPath: z.string(),
    fileServiceType: z.string(),
    /** 마지막으로 견적서를 받은 시각. */
    lastAcceptedAt: z.string().nullable(),
    /** 최근 24시간의 수신 시도 수. */
    last24h: z.object({ accepted: z.number(), duplicate: z.number(), rejected: z.number(), failed: z.number() }),
  }),
});
export type AdminSmtLinkStatusResponseType = z.infer<typeof AdminSmtLinkStatusResponse>;

// ── 주문 삭제 (관리자) — POST /api/admin/smt/orders/delete ───────────────────────────────────
// 주문 한 건과 그 주문의 견적 · 확정 · 동봉 파일(DB 행 + 파일서버)을 통째로 지운다(하드 삭제, 되돌릴 수 없다).
// 확정(confirmed)한 주문도 막지 않는다 — 화면이 안내만 한다. 지우면 고객 견적관리의 SMT 행도 함께 사라진다.
// 지운 뒤 SmartSMT 가 같은 주문을 다시 보내거나 관리자가 가져오면 새 주문으로 되살아난다(막지 않는다).

/**
 * 삭제할 수 없는 주문 번호 — 개발서버의 왕복 시험 의뢰(SmartSMT 반영 확인용, 고친 부품 줄을 유지한다).
 * 일괄 삭제에 실수로 섞이지 않게 서버가 건너뛰고 화면은 체크를 잠근다. 필요가 없어지면 여기서 뺀다.
 */
export const SMARTSMT_PROTECTED_ORDER_IDS: readonly string[] = ['8f02810503a5'];
export const isSmartsmtProtectedOrder = (orderId: string): boolean => SMARTSMT_PROTECTED_ORDER_IDS.includes(orderId);

// ── 고객 화면 보기 (관리자) — POST /api/admin/smt/orders/:id/staff-view (docs/SMARTSMT_INTEGRATION.md §27.5) ──────────
// 담당자가 고객이 본 smteyes 화면을 **보기 전용**으로 연다. 누를 때마다 한 번만 쓸 수 있는 2분짜리 주소를 새로 만든다 —
// 주소 안의 토큰이 곧 열람 권한이라 저장하거나 다른 사람에게 건네지 않는다.

export const AdminSmtStaffViewBody = z.object({ view: z.enum(SMARTSMT_VIEWS) });
export type AdminSmtStaffViewBodyType = z.infer<typeof AdminSmtStaffViewBody>;

export const AdminSmtStaffViewResponse = z.object({
  result: z.literal(true),
  data: z.object({ url: z.string() }),
});
export type AdminSmtStaffViewResponseType = z.infer<typeof AdminSmtStaffViewResponse>;

/** 한 번에 지울 수 있는 주문 수 — 목록의 한 쪽(최대 100). */
export const ADMIN_SMT_ORDER_DELETE_MAX = 100;

/** ids = 주문 행 번호(sp_smt_order.id — 목록 항목의 id). */
export const AdminSmtOrderDeleteBody = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(ADMIN_SMT_ORDER_DELETE_MAX),
});
export type AdminSmtOrderDeleteBodyType = z.infer<typeof AdminSmtOrderDeleteBody>;

/**
 * 건너뛴 이유 — not_found 이미 없음(다른 관리자가 먼저 지움) · protected 삭제 금지 주문 · ordered 영카트에서 주문된 의뢰(§13) ·
 * in_fulfillment 이행 파트의 Case 가 있는 의뢰(§13.6 — 지우면 그 Case 가 상위 주문을 잃는다).
 */
export const ADMIN_SMT_ORDER_SKIP_REASONS = ['not_found', 'protected', 'ordered', 'in_fulfillment'] as const;
export type AdminSmtOrderSkipReason = (typeof ADMIN_SMT_ORDER_SKIP_REASONS)[number];

/** 일부만 지워질 수 있다 — 전체를 되돌리지 않고 지운 것과 건너뛴 것을 따로 알린다(BOM 일괄 삭제와 같은 모양). */
export const AdminSmtOrderDeleteResponse = z.object({
  result: z.literal(true),
  data: z.object({
    requestedCount: z.number(),
    deletedCount: z.number(),
    retainedCount: z.number(),
    deletedIds: z.array(z.number()),
    skipped: z.array(
      z.object({
        id: z.number(),
        orderId: z.string().nullable(),
        reason: z.enum(ADMIN_SMT_ORDER_SKIP_REASONS),
      }),
    ),
    /** 지운 견적 수 · 지운 동봉 파일 행 수(파일서버에서 못 지운 파일은 서버 로그에 남는다). */
    quoteCount: z.number(),
    fileCount: z.number(),
  }),
});
export type AdminSmtOrderDeleteResponseType = z.infer<typeof AdminSmtOrderDeleteResponse>;

// ── 라벨 사전 — SmartSMT 「견적서 전송 양식 0.3」의 코드 값을 한국어로 ─────────────────────────
// 화면은 사전에 없는 코드를 **코드 그대로** 보인다(SmartSMT 가 값을 늘려도 깨지지 않게).

/** 사전에 있으면 라벨, 없으면 코드 그대로. 빈 값은 fallback. */
export const smartsmtLabel = (
  labels: Readonly<Record<string, string>>,
  code: string | null | undefined,
  fallback = '—',
): string => (code === null || code === undefined || code === '' ? fallback : (labels[code] ?? code));

export const SMARTSMT_QUOTE_STATUS_LABELS: Readonly<Record<string, string>> = {
  CALCULATED: '계산 완료',
  REVIEW_REQUIRED: '검토 필요',
};
export const SMARTSMT_STRATEGY_LABELS: Readonly<Record<string, string>> = { SAMPLE: '샘플', MASS: '양산' };
/** 생산 유형(quantities.order_type)과 부품 견적을 받은 방식(parts_procurement_mode, 판 21~). */
export const SMARTSMT_ORDER_TYPE_LABELS: Readonly<Record<string, string>> = { sample: '샘플', mass: '양산' };
export const SMARTSMT_SOURCE_LABELS: Readonly<Record<string, string>> = { push: '전송', pull: '가져오기', replay: '되받기' };
export const SMARTSMT_ORDER_SCENARIO_LABELS: Readonly<Record<string, string>> = {
  NEW_OR_CHANGED: '신규 · 변경',
  REORDER_SAME_REVISION: '재주문 (동일 리비전)',
};
export const SMARTSMT_ASSEMBLY_SIDES_LABELS: Readonly<Record<string, string>> = { SINGLE: '단면', DOUBLE: '양면' };
export const SMARTSMT_REFLOW_LABELS: Readonly<Record<string, string>> = { AIR: '대기', N2: '질소(N₂)' };
/** 조달 구분 — parts_supply · metal_mask_supply · lines[].supply. */
/** 견적서 맨 위 send_stage(버전 "13"~) — 왜 보낸 견적서인가. 가져오기(pull) 응답과 옛 견적서에는 없다. docs §12.22. */
export const SMARTSMT_SEND_STAGE_LABELS: Readonly<Record<string, string>> = {
  REQUESTED: '고객 견적 요청',
  REVIEWING: '견적 확인 중(자동 전달)',
};

/** 부품 줄의 substitute(버전 "14"~) — 대체품인가. 빈 글자는 대체품 아님. docs §12.22. */
export const SMARTSMT_SUBSTITUTE_LABELS: Readonly<Record<string, string>> = {
  APPLIED: '대체품 적용',
  STAFF_EDIT: '담당자 수정',
};

export const SMARTSMT_SUPPLY_LABELS: Readonly<Record<string, string>> = {
  TURNKEY: '도급',
  CUSTOMER: '사급',
  REUSE: '재사용',
};

/** lines[].basis — 세는 기준. */
export const SMARTSMT_BASIS_LABELS: Readonly<Record<string, string>> = {
  FIXED: '고정 금액',
  PER_EA: '보드 1장당',
  PER_SET: 'SET 당',
  PER_POINT: '실장점당',
  PER_COMPONENT: '부품 개수당',
  PER_COMPONENT_TYPE: '부품 종수당',
  PER_PIN: '핀당',
  PER_SLOT: '피더 칸당',
  PER_CUT_TAPE_TYPE: '컷테이프 종수당',
  PER_EA_WITH_LOT_MINIMUM: '보드 1장당 (최소금액 적용)',
  PER_TYPE_WITH_LOT_MINIMUM: '종수당 (최소금액 적용)',
  PER_DAY: '일수당',
  PER_REEL: '릴당',
  PER_PCBA: 'PCBA 1장당',
  PER_PCBA_WITH_LOT_MINIMUM: 'PCBA 1장당 (최소금액 적용)',
  VALUE: '값 그대로',
  LEGACY_LOT: '견적 당 한 번 (구 모델)',
  LEGACY_TOTAL: '수량이 든 총액 (구 모델)',
};

/** lines[].status — 빈 글자는 확정. */
export const SMARTSMT_LINE_STATUS_LABELS: Readonly<Record<string, string>> = {
  UNKNOWN_RATE: '요율 없음',
  REVIEW_REQUIRED: '검토 필요',
  UNKNOWN_TYPE: '부품 종류 미상',
  UNKNOWN_INPUT: '입력값 없음',
  ESTIMATED_PITCH: '피치 추정',
};

// ── 실제 견적서(envelope_version 9, 2026-11-18 수신분)에서 본 코드 ─────────────────────────────
// 「견적서 전송 양식 0.3」에는 값 목록이 없다 — 아래 라벨은 값의 쓰임을 보고 **우리가 붙인 이름**이다.
// SmartSMT 가 값 목록을 주면 그 뜻으로 고친다. 사전에 없는 코드는 화면에 코드 그대로 나온다.

/**
 * 통합 합계의 블록 이름 — blocks[].block · blocked_by · known.blocks · estimated_blocks.
 * DETAIL 은 blocks 배열에는 없다: SMT 작업비(이 견적서의 lines) 자신을 가리킨다.
 */
export const SMARTSMT_BLOCK_LABELS: Readonly<Record<string, string>> = {
  PCB: 'PCB',
  PARTS: '부품',
  SHIPPING: '배송',
  DETAIL: 'SMT 작업비',
};
/** blocks[].source — 금액을 낸 곳. */
export const SMARTSMT_BLOCK_SOURCE_LABELS: Readonly<Record<string, string>> = {
  GERBEREYE: 'GerberEye',
  PARTSEYES: 'PartsEyes',
  MANUAL: '사람이 입력',
};
export const SMARTSMT_REQUEST_STATUS_LABELS: Readonly<Record<string, string>> = {
  DONE: '받음',
  WAITING_INPUT: '입력 대기',
  SKIPPED: '건너뜀',
  // 판 13(2026-12-04) — Advance PCB 처럼 GerberEye 가 값을 내지 않는 종류. API 문서에 정의가 없다(docs §12.2).
  NOT_PRICED: '가격 안 냄',
};
/**
 * quote.checks — SmartSMT 의 문서 확인 목록(판 12~). 뜻은 SmartSMT API 문서(2026-12-01) "checks - 문서 확인 목록" 칸 그대로.
 * info=true 는 문제가 아니라 알림(테스트 포인트 · 판넬 장 수 · 압축 풀기 경로 …) — 관리자 「분석 결과」가 따로 보인다.
 */
export const SMARTSMT_CHECK_LABELS: Readonly<Record<string, { label: string; info?: true }>> = {
  bom_only: { label: 'BOM 에만 있는 부품' },
  cpl_only: { label: 'CPL 에만 있는 부품' },
  footprint_mismatch: { label: 'BOM 과 CPL 의 부품(풋프린트) 불일치' },
  placeholder_refs: { label: '테스트 포인트 · 패드 · 점퍼 · 실드캔 · 나사구멍', info: true },
  placement_mark_not_applied: { label: 'BOM 에 실장 제외 표기(NC)가 있는데 NC 로 안 됨' },
  kind_says_not_part: { label: 'BOM REF 이름 오류' },
  polarity_opposite: { label: '극성 표시가 거버 실크와 반대로 보이는 부품' },
  pin1_opposite: { label: '1번 핀이 거버 실크와 반대로 보이는 부품' },
  dup_ref_cpl: { label: 'CPL 에 같은 REF 중복' },
  cpl_same_position: { label: '같은 자리에 부품이 둘 이상(좌표 중복)' },
  cpl_panel_copies: { label: 'CPL 이 판넬 — 장 수', info: true },
  cpl_side_unknown: { label: '윗면 · 아랫면을 모르는 부품' },
  cpl_coord_not_number: { label: '좌표가 숫자가 아닌 부품' },
  dup_ref_bom: { label: 'BOM 에 같은 REF 중복' },
  dup_ref_bom_inline: { label: 'BOM 한 줄 안에서 같은 REF 반복' },
  qty_ref_mismatch: { label: 'BOM 수량과 REF 수가 다름' },
  bom_section_unknown: { label: 'BOM 의 모르는 구획' },
  bom_dnp_marked: { label: 'DNP 칸에 적힌 글', info: true },
  // 우리가 가른 것(§29) — bom_dnp_marked 가운데 SmartSMT 가 미실장으로 읽지 못한 글. 견적서의 칸 이름은 아니다.
  bom_dnp_unread: { label: '미실장으로 읽지 못한 DNP 칸의 글 — 그 줄은 실장으로 셈' },
  bom_placement_mark: { label: 'BOM 에서 찾은 실장 제외 표기', info: true },
  gerber_layer_roles_suspect: { label: '거버 층 역할 오류(구리층 없음 · 솔더마스크나 실크 없음 · 역할 미정 구리 2층 이하)' },
  gerber_drill_coords_missing: { label: '드릴 좌표 파일이 없음' },
  nested_gerber_picked: { label: '압축 안의 압축에서 고른 거버', info: true },
  nested_archive_expanded: { label: '압축 안의 압축을 푼 경로', info: true },
  nested_archive_skipped: { label: '압축 풀기 실패' },
  load_failed: { label: '분석 실패 단계(단계: 사유)' },
};
/** quote.checks.load_failed 의 사유 코드(SmartSMT API 문서). */
export const SMARTSMT_LOAD_FAILED_LABELS: Readonly<Record<string, string>> = {
  GERBEREYE_UNREACHABLE: '거버 분석 서비스에 연결하지 못함',
  GERBEREYE_HTTP: '거버 분석 서비스가 응답하지 않음',
  GERBEREYE_REFUSED: '거버 분석 서비스가 거절했거나 빈 응답',
  BOM_TIMEOUT: 'BOM 분석이 시간 안에 끝나지 않음',
  BOM_REFUSED: 'BOM 파일을 읽지 못함',
  CPL_HEADER_MISSING: 'CPL 에 필요한 칸이 없음',
  CPL_UNREADABLE: 'CPL 파일을 열거나 읽지 못함',
  UNKNOWN: '알 수 없음',
};
/** PCB 블록 detail.price_basis — 어느 사양으로 값을 물었나. API 문서 예시는 "10장" · "DEFAULT_SPEC". */
export const SMARTSMT_PCB_PRICE_BASIS_LABELS: Readonly<Record<string, string>> = {
  USER_SPEC: '고객이 고른 사양',
  DEFAULT_SPEC: '기본 사양',
};
export const SMARTSMT_VALUATION_LABELS: Readonly<Record<string, string>> = {
  CONFIRMED: '확정',
  ESTIMATED: '추정',
  NA: '해당 없음',
};
export const SMARTSMT_COMPLETENESS_LABELS: Readonly<Record<string, string>> = {
  COMPLETE: '전부',
  PARTIAL: '일부',
  NA: '해당 없음',
};
/** lines[].group — 공정 묶음. */
export const SMARTSMT_LINE_GROUP_LABELS: Readonly<Record<string, string>> = {
  PREP: '작업 준비',
  PLACEMENT: '실장',
  REFLOW: '리플로우',
  POST: '후공정',
  QA: '검사',
  ASSEMBLY: '조립 · 포장',
};
/** header.processes — 고객이 이 주문에서 시킨 공정. */
export const SMARTSMT_PROCESS_LABELS: Readonly<Record<string, string>> = {
  pcb: 'PCB',
  parts: '부품',
  stencil: '메탈마스크',
  smt: 'SMT',
};
/** 부품 줄(PARTS.detail.lines[], 판 11~)의 mount — 실장 방식. NC 는 싣지 않는 자리(수량 0). */
export const SMARTSMT_PART_MOUNT_LABELS: Readonly<Record<string, string>> = {
  SMT: 'SMT',
  THT: '수삽',
  NC: '미실장',
};
/** 부품 줄의 match — 부품 검색 결과. */
export const SMARTSMT_PART_MATCH_LABELS: Readonly<Record<string, string>> = {
  MATCHED: '찾음',
  REVIEW: '검토 필요',
  UNMATCHED: '못 찾음',
  NOSTOCK: '재고 없음',
  EXCLUDED: '제외',
};
export const SMARTSMT_PACKING_MODE_LABELS: Readonly<Record<string, string>> = { STANDARD: '기본 포장', CUSTOM: '개별 맞춤 포장' };
/** user_edits.preorder.parts_form — 부품을 어떤 모양으로 공급하나. smteyes 의 「릴/트레이」= reel, 「컷 테이프」= tape(12-18 실측). */
export const SMARTSMT_PARTS_FORM_LABELS: Readonly<Record<string, string>> = {
  reel: '릴 · 트레이',
  tape: '컷테이프',
  cut: '컷테이프',
  cut_tape: '컷테이프',
};
/** user_edits.preorder.region — smteyes 첫 화면의 지역(한국 · 중국). 12-18 실측 값은 kr · cn. */
export const SMARTSMT_REGION_LABELS: Readonly<Record<string, string>> = { kr: '한국', cn: '중국' };
/** header.quantities 의 칸 이름 — 판 9 의 이름(…_set_qty)과 양식 0.3 의 이름을 함께 둔다. */
export const SMARTSMT_QUANTITY_LABELS: Readonly<Record<string, string>> = {
  make_set_qty: '제작 수량 (SET)',
  spare_set_qty: '예비 수량 (SET)',
  total_set_qty: '합계 수량 (SET)',
  price_set_qty: '가격 기준 수량 (SET)',
  order_type: '주문 구분',
  set_qty: '세트 (한 판의 PCB 수)',
  panel_qty: '제작 (PCBA 판 수)',
  spare_qty: '예비 (낱장 PCB)',
  pcb_qty: 'PCB 장 수',
  pcb_price_qty: 'PCB 가격 기준 장 수',
  assembled_qty: '조립 보드 수',
};

/**
 * integrated.blocks[].reason — 사유와 "합계에 드는가".
 *  counted: no = 안 든다 · amount_only = 금액은 있지만 안 든다 · na = 해당 없음(이 주문에서 사지 않음)
 * 사유가 없으면(null) 정상이고 합계에 든다.
 */
export const SMARTSMT_BLOCK_REASONS: Readonly<
  Record<string, { label: string; counted: 'no' | 'amount_only' | 'na' }>
> = {
  NO_REQUEST: { label: '아직 요청하지 않음', counted: 'no' },
  MISSING_INPUT: { label: '사람이 적을 값이 오지 않음', counted: 'no' },
  EMPTY_RESULT: { label: '호출했으나 금액이 0', counted: 'no' },
  CALL_FAILED: { label: '출처 호출 실패', counted: 'no' },
  // 판 13(2026-12-04, 6층 Advance) — 자동 가격이 없는 종류라 담당자가 값을 넣는다. smteyes 화면은 "담당자 견적". API 문서에 정의 없음.
  KIND_NOT_PRICED: { label: '자동 가격 없는 종류 — 담당자 견적', counted: 'no' },
  QTY_UNVERIFIED: { label: '몇 장분인지 확인되지 않음', counted: 'amount_only' },
  QTY_MISMATCH: { label: '수량이 어긋남', counted: 'amount_only' },
  CURRENCY_UNVERIFIED: { label: '통화를 확인할 수 없음', counted: 'amount_only' },
  CUSTOMER_SUPPLIED: { label: '고객이 지급함', counted: 'na' },
  PCB_ONLY: { label: 'PCB 만 주문', counted: 'na' },
  NOT_ORDERED: { label: '주문하지 않은 공정', counted: 'na' },
};

export const SMARTSMT_FILE_PART_LABELS: Readonly<Record<string, string>> = {
  gerber_archive: '제조 파일 묶음',
  bom: 'BOM',
  cpl: '좌표 파일 (CPL)',
  stackup: 'Stackup',
};
/**
 * 검토서 그림의 파일 파트 이름(약속) — SmartSMT 가 견적서 전송 때 이 이름으로 PNG · JPG 를 함께 보내면 관리자 검토서가 그 자리에 보인다
 * (docs/SMARTSMT_INTEGRATION.md §12.15). 지금(2026-12-04)은 SmartSMT 가 보내지 않는다 — smteyes 검토서(PDF)에만 있는 그림 8장.
 * 순서 = 검토서에 놓이는 순서. 파일 파트는 견적 하나에 12개까지라 원본 3개(거버 · BOM · CPL) + 그림 8장이 들어간다.
 */
export const SMARTSMT_REPORT_IMAGE_PARTS: Readonly<Record<string, string>> = {
  report_gerber_top: 'Gerber 2D (TOP)',
  report_gerber_bottom: 'Gerber 2D (BOTTOM)',
  report_board_top: '보드 (TOP)',
  report_board_bottom: '보드 (BOTTOM)',
  report_nc_top: 'NC / DNP (TOP)',
  report_nc_bottom: 'NC / DNP (BOTTOM)',
  report_tht_top: '수삽 (TOP)',
  report_tht_bottom: '수삽 (BOTTOM)',
};
export const SMARTSMT_FILE_CHECK_LABELS: Readonly<Record<string, string>> = {
  match: '일치',
  unlisted: '목록에 없음',
  missing: '파일 없음',
};
export const SMARTSMT_RECEIVE_RESULT_LABELS: Readonly<Record<string, string>> = {
  accepted: '받음',
  duplicate: '이미 받은 견적',
  rejected: '거절',
  failed: '실패',
};

/** 수신 성공. duplicate=true 는 같은 quote_id 를 이미 받아 둔 경우(덮어쓰지 않는다). */
export const SmartsmtInboundAccepted = z.object({
  result: z.literal(true),
  data: z.object({
    quoteId: z.string(),
    orderId: z.string(),
    duplicate: z.boolean(),
  }),
});
export type SmartsmtInboundAcceptedType = z.infer<typeof SmartsmtInboundAccepted>;
