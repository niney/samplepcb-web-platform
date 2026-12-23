import { z } from 'zod';
import { PcbProjectSpec } from './pcb-project';
import { AdminSmtParent } from './smartsmt-shop-order';

// ── 관리자 견적 관리(/app/admin/quotes, sp-vue) 계약 ────────────────────────
// 사용자 계약(PcbProject*)과 의도적으로 분리 — 관리자 화면은 노출 필드·진화 속도가
// 다르다(AdminQuoteDetail 만 ListItem.extend 로 내부 재사용). 라우트는 전부
// requireAdmin(JWT isAdmin 클레임) 뒤에 있다.

// 목록 쿼리. tab 이 상태 필터를 겸한다:
//   rfq|priced|quoted = quoteStatus 1:1 · carted = ctId != null(담김+주문 진행분).
//   cartState(cart/ordered)는 g5_shop_cart 파생이라 SQL 필터가 불가 — 페이지네이션
//   정합이 유지되는 유일한 기준인 ctId 로 묶고, 행 뱃지가 cart/ordered 를 구분한다.
// PCB 전용이던 preorder 탭은 회수됐다(2026-08-05) — PCB 진행현황·대기 큐는 스펙 축
// 전용 계약(pcb-cases.ts)으로 옮겼다. 코어 견적 관리에 PCB 개념을 남기지 않는다.
export const AdminQuoteListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  tab: z.enum(['all', 'rfq', 'priced', 'quoted', 'carted']).default('all'),
  status: z.enum(['active', 'deleted', 'all']).default('active'), // 보관함(deleted) 포함 토글
  category: z.string().optional(),
  q: z.string().optional(), // 회원ID·프로젝트명 contains
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(), // 신청일 범위 시작 (KST 해석)
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(), // 신청일 범위 끝 (해당 일 포함)
});
export type AdminQuoteListQueryType = z.infer<typeof AdminQuoteListQuery>;

// 신청자 — g5_member read-only 파생(한정 예외 ⑤, lib/g5-db.ts).
// mbId 가 null(비회원)이면 applicant 자체가 null. 회원 행이 소실(탈퇴)된 경우엔
// mbId 만 채워지고 나머지는 빈 문자열이다.
export const AdminApplicant = z.object({
  mbId: z.string(),
  name: z.string(),
  nick: z.string(),
  email: z.string(),
  phone: z.string(), // mb_hp 우선, 없으면 mb_tel (서버 합성)
});
export type AdminApplicantType = z.infer<typeof AdminApplicant>;

// 탭 카운트 — 검색어·기간·카테고리·보관함 토글은 반영, 탭 자체는 미반영
// (= 현재 필터된 집합의 분포. total 은 "전체" 탭 값과 동일).
export const AdminQuoteCounts = z.object({
  total: z.number(),
  rfq: z.number(),
  priced: z.number(),
  quoted: z.number(),
  carted: z.number(), // ctId != null (담김+주문 진행분)
});
export type AdminQuoteCountsType = z.infer<typeof AdminQuoteCounts>;

// PCB 협력사 RFQ 진행 요약 — 페이지 행 단위 enrich(P3.5, 진행현황 배지용).
// RFQ 행이 없으면 null. 관리자 직속 트랙(parentPartnerId=0)만 집계.
export const AdminQuotePcbRfqSummary = z.object({
  total: z.number(),
  quoted: z.number(), // 회신(가격) 도착 수
  selected: z.boolean(),
});
export type AdminQuotePcbRfqSummaryType = z.infer<typeof AdminQuotePcbRfqSummary>;

export const AdminQuoteListItem = z.object({
  projectId: z.number(),
  quoteId: z.string(),
  projectName: z.string(),
  category: z.string(),
  orderCategory: z.enum(['sample', 'mass']),
  qty: z.number(),
  optionSummary: z.string(), // 사용자 목록·cart ct_option 과 같은 요약 문자열(표기 통일)
  thumbnailUrl: z.string().nullable(), // 거버 썸네일 서명 프록시 URL(만료 있음) — pathToken 미노출
  quoteStatus: z.enum(['priced', 'rfq', 'quoted']),
  status: z.enum(['active', 'deleted', 'archived']),
  price: z.number().nullable(), // finalPrice(관리자 확정) ?? autoPrice ?? null
  cartState: z.enum(['none', 'cart', 'ordered']),
  applicant: AdminApplicant.nullable(),
  createdAt: z.string(), // ISO
  pcbRfq: AdminQuotePcbRfqSummary.nullable(), // 협력사 RFQ 진행 — 없으면 null(P3.5)
});
export type AdminQuoteListItemType = z.infer<typeof AdminQuoteListItem>;

export const AdminQuoteListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminQuoteListItem),
    total: z.number(), // 탭 포함 전체 필터 적용 건수(페이지네이션용)
    page: z.number(),
    pageSize: z.number(),
    counts: AdminQuoteCounts,
  }),
});
export type AdminQuoteListResponseType = z.infer<typeof AdminQuoteListResponse>;

// 파일 목록 — pathToken 은 절대 싣지 않는다(무인증 파일서버 삭제 API 까지 여는 토큰).
// 원본 다운로드는 GET /api/admin/pcb-files/:fileId (Bearer 필요)로만.
export const AdminQuoteFile = z.object({
  fileId: z.number(),
  fileType: z.string().nullable(), // gerber | thumbnail (bom | drawing 예정)
  originFileName: z.string(),
  size: z.number(),
  writeDate: z.string(), // ISO
});
export type AdminQuoteFileType = z.infer<typeof AdminQuoteFile>;

// VAT 포함 판매가의 서버 계산 표시값. 공급가액 + 부가세는 항상 total 과 정확히 같다.
// 견적 상세·A4 견적서가 같은 구조를 공유하며, FE 에서 다시 역산하지 않는다.
export const AdminVatAmounts = z.object({
  supply: z.number(),
  vat: z.number(),
  total: z.number(),
});
export type AdminVatAmountsType = z.infer<typeof AdminVatAmounts>;

// PCB·SmartBOM Case 상세 공용 고객 표시값. Case 는 견적부터 주문 이후까지 이어지므로
// 현재 회원정보와 주문 당시 스냅샷을 같은 "주문자"로 섞지 않는다. source 가
// order_snapshot 이면 g5_shop_order 의 od_* 저장값, applicant 면 견적 신청 회원의
// 현재 표시정보다. 어떤 값을 우선할지는 서버가 결정하고 FE 는 그대로 표시한다.
export const AdminCaseCustomer = z.object({
  source: z.enum(['applicant', 'order_snapshot']),
  mbId: z.string().nullable(), // null = 비회원 주문
  companyName: z.string().nullable(),
  name: z.string(),
  email: z.string(),
  phone: z.string(), // 휴대폰 우선, 없으면 일반전화(서버 합성)
});
export type AdminCaseCustomerType = z.infer<typeof AdminCaseCustomer>;

export const AdminQuoteDetail = AdminQuoteListItem.extend({
  message: z.string().nullable(),
  // 수신처 회사명 — 서버 해석 규칙 적용값(스냅샷 ?? 회원 프로필). 2층 구조.
  companyName: z.string().nullable(),
  // 관리자 Case 상단 공용 고객 카드. 주문이 성립되면 주문 당시 od_* 스냅샷이 우선한다.
  customer: AdminCaseCustomer.nullable(),
  // SMT 의뢰의 파트(PCB · 메탈마스크)면 상위 의뢰와 그 주문의 결제 상태(docs/SMARTSMT_INTEGRATION.md §13.8) — 아니면 null.
  // 이 Case 에는 자기 주문 · 고객이 없다: 화면이 "SMT 의뢰의 파트"임을 알리고 의뢰로 가는 길을 보인다.
  smtParent: AdminSmtParent.nullable().default(null),
  spec: PcbProjectSpec, // specJson 원본 — 드로어 라벨링용
  finalPrice: z.number().nullable(),
  // 현재 고객 판매가(finalPrice ?? autoPrice)의 VAT 포함 역산값. 가격 미정이면 null.
  priceAmounts: AdminVatAmounts.nullable(),
  pricedBy: z.string().nullable(),
  pricedAt: z.string().nullable(),
  ctId: z.number().nullable(),
  // sp_quote 는 문자열 조인(FK/relation 없음) — row 소실 대비 nullable
  quote: z
    .object({
      autoPrice: z.number().nullable(),
      eta: z.string().nullable(),
      priceVersion: z.string(),
      expiresAt: z.string(),
      createdAt: z.string(),
    })
    .nullable(),
  files: z.array(AdminQuoteFile),
  updatedAt: z.string(),
  // 주문 요약(P3.5) — ctId → g5 cart/od read-only 파생(BOM D10 동형, 저장 없음).
  // 담김 전·유령이면 null. PCB Case 의 주문 카드와 레거시 이력 열람에 쓰인다.
  order: z
    .object({
      odId: z.string(),
      memo: z.string(), // od_memo — sp-php 주문서의 "전하실 말씀"(읽기 전용)
      odStatus: z.string(), // '주문'(미입금)|'입금'|'준비'|…|'완료'|'취소'
      ctStatus: z.string(), // 이 PCB 스펙의 카트행 상태 — 부분취소면 odStatus와 다를 수 있다.
      isPaid: z.boolean(), // od_status !== '주문'
      lineAmount: z.number(), // 현재 Case PCB 한 줄의 주문 시점 금액
      orderPcbCount: z.number().int().positive(), // 같은 주문에 포함된 PCB 줄 수
      cartPrice: z.number(), // 주문 전체 상품합(취소 전 헤더 금액)
      orderPrice: z.number(), // 취소·쿠폰·배송비를 반영한 현재 주문 결제 대상액
      receiptPrice: z.number(), // 현금 수납액
      receiptPoint: z.number(), // 사용 포인트
      refundPrice: z.number(), // 환불 누계
      netReceipt: z.number(), // 수납 + 포인트 - 환불
      misu: z.number(),
      settleCase: z.string(),
      orderedAt: z.string().nullable(),
      // 영카트 주문 헤더의 실제 저장 세액. 견적가 역산값과 구분한다.
      taxAmounts: z.object({
        supply: z.number(), // od_tax_mny
        vat: z.number(), // od_vat_mny
        taxFree: z.number(), // od_free_mny
      }),
    })
    .nullable(),
});
export type AdminQuoteDetailType = z.infer<typeof AdminQuoteDetail>;

export const AdminQuoteDetailResponse = z.object({
  result: z.literal(true),
  data: AdminQuoteDetail,
});
export type AdminQuoteDetailResponseType = z.infer<typeof AdminQuoteDetailResponse>;

// 가격 확정(rfq→quoted)·수동 조정·재확정. 장바구니 담김/주문 진행분은 서버가 409 로
// 거부한다(cart 행 io_price 스냅샷과 어긋나므로 — 사용자 수량 PATCH 와 동일 논리).
export const AdminConfirmPriceBody = z.object({
  finalPrice: z.number().int().positive().max(2_000_000_000), // DB Int 범위 내 sanity
});
export type AdminConfirmPriceBodyType = z.infer<typeof AdminConfirmPriceBody>;

export const AdminConfirmPriceResponse = z.object({
  result: z.literal(true),
  data: z.object({
    projectId: z.number(),
    quoteStatus: z.literal('quoted'),
    finalPrice: z.number(),
    pricedBy: z.string(),
    pricedAt: z.string(), // ISO
  }),
});
export type AdminConfirmPriceResponseType = z.infer<typeof AdminConfirmPriceResponse>;

// 수신처 회사명 저장(2층 구조) — 스냅샷(SpOrderSpec.companyName) 저장 + 회원이면 프로필
// (SpMemberProfile) 기억. 빈 문자열(트림 후)은 스냅샷 삭제(null 저장) 신호이며 프로필은
// 건드리지 않는다. 가격(/price)과 달리 담김/주문/보관 상태 가드가 없다(문서 메타데이터).
export const AdminCompanyNameBody = z.object({
  companyName: z.string().trim().max(255), // '' = 스냅샷 삭제
});
export type AdminCompanyNameBodyType = z.infer<typeof AdminCompanyNameBody>;

export const AdminCompanyNameResponse = z.object({
  result: z.literal(true),
  data: z.object({
    projectId: z.number(),
    companyName: z.string().nullable(), // 저장 후 해석 규칙 적용값(스냅샷 ?? 프로필)
  }),
});
export type AdminCompanyNameResponseType = z.infer<typeof AdminCompanyNameResponse>;

// ── 관리자 제작 사양 수정(P4.2) — docs/PCB_PARTNER_TRACK.md D17 ─────────────
// 사양은 **가격의 입력**이다(calculateQuote). 그래서 수정은 수량 변경(재견적)과 같은 길을
// 탄다: 새 sp_quote 발급(스냅샷 불변) → 가격 재계산 → quoteStatus 재판정 → 장바구니 동기화.
//
// 전 필드를 수정할 수 있다(사용자 결정 2026-08-07 — "관리자가 알아서 판단"). 거버에서
// 파생된 값(크기·층수·파일 개수)도 막지 않되, 화면이 그 사실을 경고한다. 막는 대신
// 대가를 보여주는 방식은 삭제 차단 전면 해제(D14)와 같은 결이다.

export const ADMIN_SPEC_REVISE_BLOCKERS = ['PO_ISSUED', 'REQUOTE_RFQ_IN_CART'] as const;
export type AdminSpecReviseBlockerType = (typeof ADMIN_SPEC_REVISE_BLOCKERS)[number];

export const ADMIN_SPEC_REVISE_BLOCK_TEXT: Record<AdminSpecReviseBlockerType, string> = {
  PO_ISSUED:
    '협력사 발주서가 있습니다. 합의된 사양이라 여기서 바꿀 수 없습니다 — 발주를 취소하거나 EQ·재발주로 진행하세요.',
  REQUOTE_RFQ_IN_CART:
    '장바구니에 담긴 견적을 자동견적 불가 사양으로 바꾸면 담긴 금액을 유지할 수 없습니다. 장바구니에서 빼고 수정하세요.',
};

export const AdminSpecReviseBody = z.object({
  /** 사양 전체(부분이 아니라 최종 상태) — 서버가 그대로 새 스냅샷으로 박제한다. */
  spec: PcbProjectSpec,
  /** 수량도 함께 바꿀 수 있다 — 사양과 수량은 같은 가격 계산의 입력이라 한 번에 처리한다. */
  qty: z.number().int().positive().optional(),
  /** 왜 고쳤는가 — 선택 입력(관리자 결정 2026-08-07, 삭제 사유와 같은 규칙).
   *  비우면 견적 체인에 "언제 무엇이"만 남고 사유는 null 이 된다. */
  reason: z.string().trim().max(1000).optional(),
});
export type AdminSpecReviseBodyType = z.infer<typeof AdminSpecReviseBody>;

/** 수정 결과 — 화면이 "무엇이 달라졌는지"를 그대로 보여줄 수 있게 서버가 완성해 내려준다. */
export const AdminSpecReviseResponse = z.object({
  result: z.literal(true),
  data: z.object({
    quoteId: z.string(),
    quoteStatus: z.enum(['priced', 'rfq', 'quoted']),
    /** 재계산된 자동견적가. null = 자동견적 불가(rfq) — 확정가를 다시 매겨야 한다. */
    autoPrice: z.number().nullable(),
    previousAutoPrice: z.number().nullable(),
    /** 사양 변경으로 기존 확정가의 근거가 사라졌다 — 화면이 재확정을 요구한다. */
    finalPriceStale: z.boolean(),
    /** 이미 회신받은 협력사 견적 수 — 0보다 크면 재확인이 필요하다(차단은 아니다). */
    answeredRfqCount: z.number().int().nonnegative(),
    changedKeys: z.array(z.string()),
    /** 주문된 건이라 주문행 사양 표기(ct_option)까지 함께 갱신됐다 — 결제 금액은 불변. */
    orderRowSynced: z.boolean(),
    /** SMT 의뢰의 PCB 파트라 이미 보낸 SMT 견적을 임시 저장으로 되돌렸다 — 다시 확정해야 고친 사양이 고객 화면에 간다. */
    smtQuoteReopened: z.boolean(),
  }),
});
export type AdminSpecReviseResponseType = z.infer<typeof AdminSpecReviseResponse>;

// ── 관리자 견적서(A4 인쇄) 계약 ─────────────────────────────────────────────
// GET /api/admin/pcb-projects/:id/estimate. 순수 표시 컴포넌트(EstimateSheet.vue)에
// props 로 주입한다. 향후 고객용 견적서 라우트에서 같은 스키마를 재사용할 수 있도록
// 화면이 필요로 하는 표시 데이터를 서버가 완성해서 내려준다(FE 계산 없음).

// 부가세 정석(내가·역산). 합계 = finalPrice ?? autoPrice(부가세 포함액)이며,
//   공급가액 = round(합계/1.1) · 부가세 = 합계 − 공급가액 → 합이 정확히 합계(1원 오차 없음,
//   영카트 orderformupdate.php 와 동일 공식). 서버에서 계산하며 FE 재계산 금지.
export const AdminEstimateAmounts = AdminVatAmounts;
export type AdminEstimateAmountsType = AdminVatAmountsType;

// 발신(공급자) 정보 — 영카트 기본환경설정(g5_shop_default) 재사용(하드코딩 아님).
// 로컬 DB 는 설치 더미값("회사명" 등)이 그대로 표시되는 게 정상(실값 입력은 운영 절차).
export const AdminEstimateCompany = z.object({
  name: z.string(),
  owner: z.string(),
  tel: z.string(),
  zip: z.string(),
  addr: z.string(),
  managerName: z.string(),
  managerEmail: z.string(),
  bankAccount: z.string(), // 빈 값이면 시트에서 결제계좌 행 생략
});
export type AdminEstimateCompanyType = z.infer<typeof AdminEstimateCompany>;

export const AdminEstimate = z.object({
  projectId: z.number(),
  estimateNo: z.string(), // "Q{projectId}"
  issuedAt: z.string(), // 발행일 (오늘, KST YYYY-MM-DD)
  validUntil: z.string(), // 유효기간 (확정가는 발행일+30일 · 자동견적만 quote.expiresAt KST, YYYY-MM-DD)
  projectName: z.string(),
  category: z.string(),
  orderCategory: z.enum(['sample', 'mass']),
  qty: z.number(),
  optionSummary: z.string(),
  spec: PcbProjectSpec, // 상세 드로어와 동일 원본 — 라벨링은 FE 거버 정본 사전(lib/pcb-spec.ts)
  eta: z.string().nullable(),
  applicant: AdminApplicant.nullable(),
  // 수신처 회사명 — 서버 해석 규칙 적용값(스냅샷 ?? 회원 프로필). 시트 recipientCompany 프리필용.
  companyName: z.string().nullable(),
  amounts: AdminEstimateAmounts.nullable(), // 가격 미확정(rfq)이면 null
  company: AdminEstimateCompany,
});
export type AdminEstimateType = z.infer<typeof AdminEstimate>;

export const AdminEstimateResponse = z.object({
  result: z.literal(true),
  data: AdminEstimate,
});
export type AdminEstimateResponseType = z.infer<typeof AdminEstimateResponse>;

// ── 관리자 견적서 발송 계약 (POST .../:id/send-estimate) ──────────────────────
// 레거시 sendFileMail(estimate.php) 이식 — 한 번에 메일 + 알림톡을 발송한다. 견적서는 PDF
// 없이 메일 본문에 직접 임베드한다. 전송은 sp-node 직송(메일=nodemailer→로컬 Mailpit,
// 알림톡=iwinv fetch)이라 발송 결과를 채널별로 정직하게 반환한다.
// 가격 미확정(rfq=amounts null)이면 라우트가 409(NOT_PRICED).
// 채널 게이트는 독립: 메일=cf_email_use(0이면 mail:'skipped'), 알림톡=ALIMTALK_ENABLED
// (로컬 기본 false → alimtalk:'skipped', 실발송 0). 비회원/무효번호도 alimtalk:'skipped'.
export const AdminNotifyChannelStatus = z.enum(['sent', 'failed', 'skipped']);
export type AdminNotifyChannelStatusType = z.infer<typeof AdminNotifyChannelStatus>;

// 수신자 이메일은 명시 파라미터(관리자가 화면에서 확인·수정 가능) — 회원 이메일에 암묵 의존 금지.
export const AdminSendEstimateBody = z.object({
  email: z.string().trim().email(),
});
export type AdminSendEstimateBodyType = z.infer<typeof AdminSendEstimateBody>;

export const AdminSendEstimateResponse = z.object({
  result: z.literal(true),
  data: z.object({
    email: z.string(), // 실제 발송 대상(요청값 반영)
    mail: AdminNotifyChannelStatus, // sent=성공 · failed=SMTP 실패 · skipped=cf_email_use=0
    alimtalk: AdminNotifyChannelStatus, // sent=성공 · failed=vendor 오류 · skipped=비활성/무효번호
  }),
});
export type AdminSendEstimateResponseType = z.infer<typeof AdminSendEstimateResponse>;

// ── 관리자 견적 배치 완전삭제 계약 ──────────────────────────────────────────
// "경고만 주고 관련 데이터 모두 삭제"(1단계 즉시 완전삭제) — 단건/다중 공통(ids 1개 =
// 단건). 되돌릴 수 없어 삭제 전 POST .../delete-preview 로 무엇이 지워지는지 집계해
// danger 모달에 보여준 뒤 POST .../delete 로 실행한다. 결제완료(입금/배송/완료) 주문이
// 묶인 견적은 PG환불 포함 취소 도메인이라 삭제 차단(deletable=false)하고 나머지만 지운다.
// 견적↔주문 1:N — 같은 미입금 주문에 묶인 선택 견적은 주문을 1회만 삭제하고, 선택 안 된
// 형제 견적은 함께 영향받는다고 경고한다.
export const AdminDeleteBatchBody = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(100),
});
export type AdminDeleteBatchBodyType = z.infer<typeof AdminDeleteBatchBody>;

/** audited=삭제 감사행을 남김(기본) | reset=업무 DB에 삭제 흔적을 남기지 않음.
 *  SmartBOM Case 삭제(AdminBomCaseDeleteMode)와 같은 어휘 — 감사 원장(sp_delete_audit)이
 *  같으니 말도 같게 둔다. reset 은 영카트 주문 삭제 백업(g5_shop_order_delete)까지 생략한다. */
export const AdminDeleteMode = z.enum(['audited', 'reset']);
export type AdminDeleteModeType = z.infer<typeof AdminDeleteMode>;

/** 실행 바디 — 프리뷰(위 Body)와 달리 되돌릴 수 없는 실행이라 최종 확인을 요구한다.
 *  audited 모드면 감사 원장 sp_delete_audit(subjectType='pcb_case')에 건별로 남는다. */
export const AdminDeleteExecuteBody = AdminDeleteBatchBody.extend({
  mode: AdminDeleteMode.default('audited'),
  /** 감사행에 남을 사유. 선택 입력(관리자 결정 2026-08-06) — 없으면 빈 문자열로 남는다. */
  reason: z.string().trim().max(1000).optional(),
  acknowledgeIrreversible: z.literal(true),
  /** 모든 차단을 해제한다 — PAID_ORDER·PO_ISSUED·SHIPMENT_EXISTS·SHARED_ORDER 전부. */
  forceDeleteAll: z.boolean().optional(),
});
export type AdminDeleteExecuteBodyType = z.infer<typeof AdminDeleteExecuteBody>;

/** 견적 상태보다 우선하는 거래·협력 무결성 차단(BOM §Case 삭제와 같은 위계).
 *  기본은 전부 차단이지만 forceDeleteAll 체크 하나로 **모두 우회한다**(관리자 결정
 *  2026-08-06). 발주·선적은 협력사와 합의된 기록이고 SHARED_ORDER 는 선택하지 않은
 *  형제 견적의 주문까지 지우므로, 차단 사유는 모달이 건별로 끝까지 보여줘야 한다. */
export const AdminDeleteBlockReason = z.enum([
  'PAID_ORDER', // 결제 완료 주문
  'PO_ISSUED', // 협력사 발주서 존재
  'SHIPMENT_EXISTS', // 선적 문서 존재
  'SHARED_ORDER', // 같은 주문에 선택되지 않은 형제 견적이 있음
]);
export type AdminDeleteBlockReasonType = z.infer<typeof AdminDeleteBlockReason>;

export const ADMIN_DELETE_BLOCK_TEXT: Record<AdminDeleteBlockReasonType, string> = {
  PAID_ORDER:
    '결제(입금)가 확인된 주문입니다. 강제 삭제하면 주문·결제 기록까지 함께 지웁니다 — 외부 PG 승인취소·환불은 따로 처리해야 합니다. 결제된 SMT 의뢰의 파트(PCB · 메탈마스크)면 SMT 주문은 남고 이 진행 건만 지워집니다 — SMT 의뢰의 그 파트 진행이 끊깁니다.',
  PO_ISSUED:
    '협력사 발주서가 있습니다. 강제 삭제하면 금액·납기가 합의된 발주서와 EQ 이력이 함께 사라집니다 — 협력사에 보낸 메일은 회수되지 않습니다.',
  SHIPMENT_EXISTS:
    '선적(발송) 문서가 있습니다. 강제 삭제하면 상업송장·AWB 등 물류 기록이 함께 사라집니다 — 이미 움직인 화물은 되돌아오지 않습니다.',
  SHARED_ORDER:
    '같은 주문에 선택되지 않은 다른 견적이 있습니다. 강제 삭제하면 **그 견적의 주문까지** 함께 지워집니다.',
};

/** 삭제해도 되지만 되돌릴 수 없는 부수효과 — 실행 전 1차 경고 레이어에 표시한다. */
export const AdminDeleteWarning = z.enum([
  'RFQ_EMAILS_REMAIN', // 이미 발송된 견적요청 메일·매직링크는 회수되지 않는다
  'PCB_ATTACHMENTS_DELETED', // EQ·Working·상업송장·AWB 첨부가 영구 삭제된다
  'UNPAID_ORDER_DELETED', // 단독 미입금 주문·장바구니 행도 함께 삭제된다
  'LEGACY_CASE', // 레거시 이관 건 — 원장 대조 근거가 사라진다
]);
export type AdminDeleteWarningType = z.infer<typeof AdminDeleteWarning>;

export const ADMIN_DELETE_WARNING_TEXT: Record<AdminDeleteWarningType, string> = {
  RFQ_EMAILS_REMAIN: '이미 발송된 협력사 견적요청 메일과 매직링크는 회수되지 않습니다.',
  PCB_ATTACHMENTS_DELETED: 'EQ·Working·상업송장 등 협력 트랙 첨부가 영구 삭제됩니다.',
  UNPAID_ORDER_DELETED: '단독 미입금 주문과 연결 장바구니 행도 함께 영구 삭제합니다.',
  LEGACY_CASE: '레거시에서 이관된 견적입니다 — 삭제하면 이관 원장과의 대조 근거가 사라집니다.',
};

// 건별 삭제 판정(프리뷰)
export const AdminDeletePreviewItem = z.object({
  projectId: z.number(),
  projectName: z.string(),
  cartState: z.enum(['none', 'cart', 'ordered']),
  deletable: z.boolean(), // false = 차단 사유가 하나 이상 있음
  /** 대표 차단 사유(표시용) — 전체는 blockReasons. */
  blockReason: AdminDeleteBlockReason.nullable(),
  blockReasons: z.array(AdminDeleteBlockReason),
  warnings: z.array(AdminDeleteWarning),
  fileCount: z.number(), // 삭제될 sp_file(거버·썸네일) 수 = 파일서버 실파일 수
  /** PCB 협력 트랙 동반 삭제분 — 화면이 "무엇이 함께 사라지는지" 말하는 근거. */
  pcb: z.object({
    rfqs: z.number().int().nonnegative(),
    pos: z.number().int().nonnegative(),
    shipments: z.number().int().nonnegative(),
    attachments: z.number().int().nonnegative(), // EQ·선적 첨부 파일 수
  }),
  isLegacy: z.boolean(),
  removesCartRow: z.boolean(), // 담김(cart) → 장바구니 행 제거 동반
  deletesOrder: z.boolean(), // 미입금 주문 → 주문(g5_shop_order)까지 삭제 동반
  odId: z.string().nullable(), // 주문됨이면 연결된 주문번호
  odStatus: z.string().nullable(),
});
export type AdminDeletePreviewItemType = z.infer<typeof AdminDeletePreviewItem>;

// 같은 주문(od_id)에 선택 견적이 묶인 그룹 — 주문 1회 삭제 + 미선택 형제 경고
export const AdminDeleteOrderGroup = z.object({
  odId: z.string(),
  odStatus: z.string(),
  isPaid: z.boolean(), // true 면 이 그룹의 견적들은 삭제 차단
  receiptPrice: z.number(), // 수납액
  selectedCount: z.number(), // 이 주문에 묶인 "선택된" 견적 수
  unselectedSiblings: z.array(z.string()), // 선택 안 됐지만 함께 영향받는 다른 견적명
});
export type AdminDeleteOrderGroupType = z.infer<typeof AdminDeleteOrderGroup>;

export const AdminDeletePreviewResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminDeletePreviewItem),
    orderGroups: z.array(AdminDeleteOrderGroup),
    notFound: z.array(z.number()), // 존재하지 않는(또는 이미 삭제된) projectId
    summary: z.object({
      deletableCount: z.number(),
      /** 차단된 건수 = 강제 해제 체크로 살릴 수 있는 건수(우회 불가 차단은 없다). */
      blockedCount: z.number(),
      /** 선택분 전체에서 모인 차단·경고(중복 제거) — 모달 요약 레이어가 읽는다. */
      blockReasons: z.array(AdminDeleteBlockReason),
      warnings: z.array(AdminDeleteWarning),
    }),
  }),
});
export type AdminDeletePreviewResponseType = z.infer<typeof AdminDeletePreviewResponse>;

// 건별 삭제 결과
export const AdminDeleteResultItem = z.object({
  projectId: z.number(),
  outcome: z.enum(['deleted', 'blocked', 'failed']),
  /** blocked 일 때 왜 막혔는지 — 프리뷰 이후 상태가 바뀐 레이스도 이 값으로 드러난다. */
  blockReason: AdminDeleteBlockReason.nullable(),
  orderDeleted: z.boolean(), // 미입금 주문(g5_shop_order)까지 삭제됨
  cartRemoved: z.boolean(), // 담김 장바구니 행 제거됨
});
export type AdminDeleteResultItemType = z.infer<typeof AdminDeleteResultItem>;

export const AdminDeleteResponse = z.object({
  result: z.literal(true),
  data: z.object({
    results: z.array(AdminDeleteResultItem),
    summary: z.object({
      deleted: z.number(),
      blocked: z.number(),
      failed: z.number(),
    }),
  }),
});
export type AdminDeleteResponseType = z.infer<typeof AdminDeleteResponse>;
