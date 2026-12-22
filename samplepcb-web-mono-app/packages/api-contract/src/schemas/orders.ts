import { z } from 'zod';
import { AdminEstimateCompany } from './admin';

// ── 관리자 주문내역(/app/admin/orders, sp-vue) 계약 ─────────────────────────
// 레거시 /adm/shop_admin/orderlist.php(영카트 주문관리)를 sp-vue 로 마이그레이션.
// 이번 WP 는 **읽기 경로만**(목록/상세) — 상태 전이·삭제·엑셀배송은 다음 WP.
// 전 라우트가 requireAdmin(JWT isAdmin) 뒤에 있고, 백엔드는 g5_shop_order/g5_shop_cart
// read-only SELECT(한정 예외 ⑫, lib/g5-db.ts) + sp_order_spec/sp_file 조인(Prisma)으로
// 구현한다. 응답은 이 response 스키마로 직렬화되어 미선언 필드(민감 컬럼: od_pwd·
// od_cash·od_cash_info)가 구조적으로 탈락한다 — 단 민감 컬럼은 SELECT 자체에서도 배제.

// 쿼리스트링 boolean 플래그 — z.coerce.boolean() 은 'false' 문자열도 true 로 만드는
// 함정이 있어 명시적 토큰 비교로 강제한다. 미전달(undefined)은 그대로 통과(필터 미적용).
// 프런트는 체크 시에만 전송하지만, 오전송('false'/'0') 방어를 위해 파싱을 명시한다.
const orderBoolFlag = z
  .union([z.literal('true'), z.literal('false'), z.literal('1'), z.literal('0')])
  .transform((v) => v === 'true' || v === '1')
  .optional();

// 주문상태 탭 — 한글 리터럴 패스스루(DB 저장값 그대로, 매핑 금지). PHP 원본과 다른 점:
//   '취소' = od_status='취소'(스톡의 '전체취소' 라벨) · '부분취소' = od_status IN(진행상태들)
//   AND od_cancel_price>0. '전체' 는 상태 조건 없음.
export const AdminOrderTab = z.enum([
  '전체',
  '주문',
  '입금',
  '준비',
  // PCB 제작 단계(레거시 이식) — '준비'와 '배송' 사이. g5-db OrderTab 과 순서·집합 동기.
  '가격확인',
  '파일검사',
  'EQ',
  '생산시작',
  '생산중',
  '품질시험',
  '생산완료',
  'A/S',
  '배송',
  '완료',
  '취소',
  '부분취소',
]);
export type AdminOrderTabType = z.infer<typeof AdminOrderTab>;

// 목록 쿼리. qField+q 는 둘 다 있을 때만 LIKE '%q%'(escape 필수). from/to 는 od_time
// 범위(KST native 문자열 비교). settleCase '간편결제' 는 IN 확장. 플래그 5종은 조건부.
export const AdminOrderListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  tab: AdminOrderTab.default('전체'),
  qField: z
    .enum([
      'od_id',
      'mb_id',
      'od_name',
      'od_tel',
      'od_hp',
      'od_b_name',
      'od_b_tel',
      'od_b_hp',
      'od_deposit_name',
      'od_invoice',
    ])
    .optional(),
  q: z.string().optional(), // qField 대상 contains (qField 와 동반 필수)
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(), // od_time >= 'from 00:00:00'
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(), // od_time <= 'to 23:59:59'
  settleCase: z.string().optional(), // 결제수단 등호(‘간편결제’만 IN 확장)
  misu: orderBoolFlag, // od_misu <> 0 (미수금)
  cancelled: orderBoolFlag, // od_cancel_price <> 0 (반품/품절)
  refund: orderBoolFlag, // od_refund_price <> 0 (환불)
  point: orderBoolFlag, // od_receipt_point <> 0 (포인트주문)
  coupon: orderBoolFlag, // od_cart_coupon+od_coupon+od_send_coupon > 0 (쿠폰)
  sort: z
    .enum(['od_id', 'od_cart_price', 'od_receipt_price', 'od_cancel_price', 'od_misu', 'od_time'])
    .optional(),
  order: z.enum(['asc', 'desc']).optional(),
});
export type AdminOrderListQueryType = z.infer<typeof AdminOrderListQuery>;

// 탭 카운트 — 검색·기간·결제수단·플래그 필터는 반영, 탭 자체는 미반영(배타 집계).
// 8키 전부(= 현재 필터 집합에서 각 탭이 잡는 건수). total 은 선택 탭의 카운트와 동일.
export const AdminOrderCounts = z.object({
  전체: z.number(),
  주문: z.number(),
  입금: z.number(),
  준비: z.number(),
  // PCB 제작 단계 — g5-db OrderCounts(Record<OrderTab>) 와 키 1:1 동기(불일치 시 직렬화 탈락→0).
  가격확인: z.number(),
  파일검사: z.number(),
  EQ: z.number(),
  생산시작: z.number(),
  생산중: z.number(),
  품질시험: z.number(),
  생산완료: z.number(),
  'A/S': z.number(),
  배송: z.number(),
  완료: z.number(),
  취소: z.number(),
  부분취소: z.number(),
});
export type AdminOrderCountsType = z.infer<typeof AdminOrderCounts>;

// 목록·상세 공용 코어(주문 헤더 요약). status 는 z.string() — od_status 는 운영이 커스텀
// 값을 넣을 수 있어(메모: 운영 커스텀 상태) enum 으로 좁히면 직렬화가 500 날 위험이 있다.
// 입력측 tab 만 고정 enum 이고, 출력 status 는 DB 값 패스스루(방어적 선택).
export const AdminOrderCore = z.object({
  odId: z.string(), // od_id (varchar — bigint 정밀도 방어 목적의 string 표현)
  odName: z.string(), // 주문자
  mbId: z.string(), // '' = 비회원
  odTel: z.string(),
  odHp: z.string(),
  odBName: z.string(), // 받는분
  status: z.string(), // od_status 한글 패스스루
  settleCase: z.string(), // od_settle_case
  orderPrice: z.number(), // od_cart_price+od_send_cost+od_send_cost2 (SQL 계산)
  receiptPrice: z.number(), // od_receipt_price
  cancelPrice: z.number(), // od_cancel_price
  couponPrice: z.number(), // od_cart_coupon+od_coupon+od_send_coupon (SQL 계산)
  misu: z.number(), // od_misu
  cartCount: z.number(), // od_cart_count
  deliveryMethod: z.string(), // od_delivery_method 패스스루('' = 미지정 → 택배 간주)
  deliveryCompany: z.string().nullable(), // od_delivery_company, ''→null
  invoiceNo: z.string().nullable(), // od_invoice, ''→null
  invoiceTime: z.string().nullable(), // od_invoice_time, zero-date→null
  receiptTime: z.string().nullable(), // od_receipt_time, zero-date→null
  odTime: z.string(), // od_time (KST native 문자열)
  isMobile: z.boolean(), // od_mobile
  isTest: z.boolean(), // od_test
});
export type AdminOrderCoreType = z.infer<typeof AdminOrderCore>;

// 목록 행 = 코어 + 회원 누적주문수(비회원 0). 누적주문수는 페이지 mbId 배치 GROUP BY.
export const AdminOrderListItem = AdminOrderCore.extend({
  memberOrderCount: z.number(), // 회원의 전체 주문 건수(필터 무관), 비회원 0
});
export type AdminOrderListItemType = z.infer<typeof AdminOrderListItem>;

export const AdminOrderListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminOrderListItem),
    total: z.number(), // 탭 포함 필터 적용 건수(페이지네이션용)
    page: z.number(),
    pageSize: z.number(),
    counts: AdminOrderCounts,
  }),
});
export type AdminOrderListResponseType = z.infer<typeof AdminOrderListResponse>;

// 주소(주문자/받는분 공통 형태) — 값은 DB 원본 그대로(빈 값 판정은 FE).
export const AdminOrderAddress = z.object({
  zip1: z.string(),
  zip2: z.string(),
  addr1: z.string(),
  addr2: z.string(),
  addr3: z.string(),
  jibeon: z.string(), // *_addr_jibeon
});
export type AdminOrderAddressType = z.infer<typeof AdminOrderAddress>;

// 상세 헤더 = 코어 + 주문자 이메일/주소 + 받는분 전체 + 메모 + 금액 분해 + 결제 참조.
// 민감 컬럼(od_pwd·od_cash·od_cash_info)은 스키마에도 SELECT 에도 없다.
export const AdminOrderDetailOrder = AdminOrderCore.extend({
  email: z.string(), // od_email
  addr: AdminOrderAddress, // 주문자 주소(od_zip1/2·od_addr1~3·od_addr_jibeon)
  receiver: z.object({
    name: z.string(), // od_b_name
    tel: z.string(), // od_b_tel
    hp: z.string(), // od_b_hp
    zip1: z.string(),
    zip2: z.string(),
    addr1: z.string(),
    addr2: z.string(),
    addr3: z.string(),
    jibeon: z.string(), // od_b_addr_jibeon
  }),
  depositName: z.string(), // od_deposit_name
  memo: z.string(), // od_memo (주문자 요청)
  shopMemo: z.string(), // od_shop_memo (관리자 메모)
  hopeDate: z.string().nullable(), // od_hope_date, zero-date→null
  amounts: z.object({
    sendCost: z.number(), // od_send_cost
    sendCost2: z.number(), // od_send_cost2
    sendCoupon: z.number(), // od_send_coupon
    cartCoupon: z.number(), // od_cart_coupon
    coupon: z.number(), // od_coupon
    refundPrice: z.number(), // od_refund_price
    receiptPoint: z.number(), // od_receipt_point
    taxMny: z.number(), // od_tax_mny
    vatMny: z.number(), // od_vat_mny
    freeMny: z.number(), // od_free_mny
  }),
  payment: z.object({
    pg: z.string(), // od_pg
    tno: z.string(), // od_tno
    appNo: z.string(), // od_app_no
  }),
  ip: z.string(), // od_ip
});
export type AdminOrderDetailOrderType = z.infer<typeof AdminOrderDetailOrder>;

// 카트행(ct_id) 단위 라인 — GROUP BY 없이 실물 그대로. sp_order_spec 조인 시 quote 채움.
export const AdminOrderItemQuote = z.object({
  projectId: z.string(), // sp_order_spec.id (bigint → string)
  quoteStatus: z.enum(['priced', 'rfq', 'quoted']),
  specSummary: z.string(), // option-summary.ts 재사용(수량 포함 요약)
  thumbUrl: z.string().nullable(), // sp_file thumbnail 서명 URL(만료 있음), 없으면 null
  finalPrice: z.number().nullable(), // 관리자 확정가
});
export type AdminOrderItemQuoteType = z.infer<typeof AdminOrderItemQuote>;

export const AdminOrderCartItem = z.object({
  ctId: z.number(),
  itId: z.string(),
  itName: z.string(),
  ctOption: z.string(), // ct_option (사양 요약 스냅샷)
  ctQty: z.number(),
  ctPrice: z.number(),
  ioId: z.string(),
  ioType: z.number(),
  ioPrice: z.number(),
  ctStatus: z.string(), // ct_status (쇼핑/주문/…)
  ctSelect: z.number(), // ct_select 0/1
  quote: AdminOrderItemQuote.nullable(),
  /**
   * 협력 트랙 진행(sp_pcb_po 파생, od 무접촉 — D6). od 가 '입금'에 머물러도 실제 제작은
   * EQ→생산→입고로 움직이는데 드로어가 od 스텝퍼만 보여 주면 관리자도 '입금'에서 멈춘
   * 화면을 본다(2026-08-25 실측). 고객 카드와 같은 사전(pcb-customer-progress)으로 찍는다.
   */
  pcbProgress: z
    .object({ stage: z.string(), label: z.string(), shortLabel: z.string() })
    .nullable(),
});
export type AdminOrderCartItemType = z.infer<typeof AdminOrderCartItem>;

export const AdminOrderDetailResponse = z.object({
  result: z.literal(true),
  data: z.object({
    order: AdminOrderDetailOrder,
    items: z.array(AdminOrderCartItem),
    memberOrderCount: z.number(), // 회원 누적주문수(비회원 0)
  }),
});
export type AdminOrderDetailResponseType = z.infer<typeof AdminOrderDetailResponse>;

// ── 상태 전이·선택삭제 쓰기 계약 (WP: adm/shop_admin/orderlistupdate.php·orderlistdelete.php 이식) ─
// 레거시 일괄 상태 전이(주문→입금→준비→배송→완료)와 미입금 선택삭제를 sp-node 로 이식한다.
// 메일/SMS 는 Node 재구현이 아니라 PHP 브리지(spcb/api/order-notify.php) 재사용 — 커스텀된
// 주문 메일 템플릿(ordermail.mail.php, 견적 건별 표시)의 드리프트를 막기 위한 아키텍처 결정.
// 전이는 od 단위 독립 처리(하나 실패해도 나머지 진행) — 성공은 processed, 가드 위반은 skipped(reason).

// ── 배송방법 (P1, 2026-08-17 결정) ────────────────────────────────────────────
// 코어 영카트에는 배송방법 개념이 없다 — od_delivery_company 자유 텍스트뿐이고, 운영 실무는
// 수년째 퀵·방문수령·직배송을 그 칸에 수기로 적어 왔다(이관 실측: 퀵 계열 284·방문/내방 163·
// 직배 140건, 송장은 공란). od_delivery_method 는 플랫폼 신설 컬럼(varchar(20) NOT NULL
// DEFAULT '' — 코어 자신의 od_other_pay_type 런타임 ALTER 전례와 동형)이고, od_delivery_company
// 는 폐기하지 않고 **한글 라벨을 병용 기록**한다 — /adm 주문상세·배송 메일 {택배회사} 치환
// (spcb/api/order-notify.php)·고객 주문조회가 0줄 수정으로 호환된다. 정본 docs/DELIVERY_METHOD.md.
// quick_prepaid(퀵 선불)는 거리별 요금이라 금액 확정이 불가해 1차 제외 — 값만 예약(선택지 미노출).
export const DeliveryMethod = z.enum(['parcel', 'quick_cod', 'quick_prepaid', 'pickup', 'direct']);
export type DeliveryMethodType = z.infer<typeof DeliveryMethod>;

// 배송 처리 화면이 노출하는 선택지(예약값 제외) — FE 셀렉트 공용.
export const SELECTABLE_DELIVERY_METHODS = ['parcel', 'quick_cod', 'pickup', 'direct'] as const;

// ''(미지정 — 구주문·P2 전 주문서)·parcel = 택배(운송장 3필드 필수). 그 외 = 비택배.
export const isParcelDeliveryMethod = (method: string): boolean =>
  method === '' || method === 'parcel';

// 비택배 방법의 od_delivery_company 표준 라벨 — 배송 처리 시 서버가 강제 기록(어휘 계약화).
// 운영 수기 관행('퀵배송'/'방문수령'/'직배송')과 정렬하되 퀵은 요금 방식을 라벨에 박는다.
export const DELIVERY_METHOD_COMPANY_LABEL: Record<
  Exclude<DeliveryMethodType, 'parcel'>,
  string
> = {
  quick_cod: '퀵배송(착불)',
  quick_prepaid: '퀵배송(선불)',
  pickup: '방문수령',
  direct: '직배송',
};

// 방법 → 저장할 od_delivery_company. 택배는 입력한 택배사명, 비택배는 표준 라벨(입력 무시).
export const deliveryCompanyForMethod = (method: DeliveryMethodType, company: string): string =>
  method === 'parcel' ? company : DELIVERY_METHOD_COMPANY_LABEL[method];

// 배송 처리 입력 행 — target='배송'일 때 od 별 운송장 정보(코어 order_update_delivery 미러).
// invoiceTime 은 g5 관례상 'YYYY-MM-DD HH:MM:SS' KST native 문자열.
// method 기본 parcel(기존 호출 하위호환 — method 없이 3필드를 보내던 계약이 그대로 통과).
// 택배만 회사·송장 필수(refine) — 비택배는 일시만 받고, 회사는 서버가 표준 라벨로,
// od_invoice 는 '' 로 기록한다(운영 관행 미러: 퀵·방문수령은 송장이 존재하지 않는다).
const deliveryFieldsBase = z.object({
  method: DeliveryMethod.default('parcel'), // od_delivery_method
  deliveryCompany: z.string().default(''), // od_delivery_company(택배만 필수)
  invoiceNo: z.string().default(''), // od_invoice(택배만 필수)
  invoiceTime: z.string().min(1), // od_invoice_time
});
const parcelNeedsInvoice = (v: {
  method: DeliveryMethodType;
  deliveryCompany: string;
  invoiceNo: string;
}): boolean => v.method !== 'parcel' || (v.deliveryCompany.trim() !== '' && v.invoiceNo.trim() !== '');
const PARCEL_INVOICE_MSG = 'method=parcel 이면 deliveryCompany·invoiceNo 가 필요합니다';

// odId 없는 형태 — force-status(단건 경로)의 delivery 가 재사용.
export const AdminOrderDeliveryFields = deliveryFieldsBase.refine(parcelNeedsInvoice, {
  message: PARCEL_INVOICE_MSG,
});
export type AdminOrderDeliveryFieldsType = z.infer<typeof AdminOrderDeliveryFields>;

export const AdminOrderDeliveryRow = deliveryFieldsBase
  .extend({ odId: z.string().min(1).max(20) })
  .refine(parcelNeedsInvoice, { message: PARCEL_INVOICE_MSG });
export type AdminOrderDeliveryRowType = z.infer<typeof AdminOrderDeliveryRow>;

// 상태 전이 요청 — target(전이 후 상태)·odIds(선택)·알림 플래그. 배송이면 delivery 필수(refine).
// sendMail/sendSms 는 성공 전이 건에 한해 PHP 브리지로 발송(입금·배송 전이만 — 코어가 준비·완료
// 전이에선 알림을 보내지 않음. 브리지 gating 은 라우트가 담당).
export const AdminOrderStatusRequest = z
  .object({
    // 표준 + 제작 7단계 선형 전이(A/S 제외 — force-status 전용). g5-db OrderTransitionTarget 과 동기.
    target: z.enum([
      '입금',
      '준비',
      '가격확인',
      '파일검사',
      'EQ',
      '생산시작',
      '생산중',
      '품질시험',
      '생산완료',
      '배송',
      '완료',
    ]),
    odIds: z.array(z.string().min(1).max(20)).min(1),
    sendMail: z.boolean().default(false),
    sendSms: z.boolean().default(false),
    delivery: z.array(AdminOrderDeliveryRow).optional(),
  })
  .refine((v) => v.target !== '배송' || (v.delivery !== undefined && v.delivery.length > 0), {
    message: 'target=배송 이면 delivery 가 필요합니다',
    path: ['delivery'],
  });
export type AdminOrderStatusRequestType = z.infer<typeof AdminOrderStatusRequest>;

// 선택삭제 요청 — 미입금(od_status='주문')만 대상(코어 orderlistdelete.php: 백업→cart 삭제→order DELETE).
export const AdminOrderDeleteRequest = z.object({
  odIds: z.array(z.string().min(1).max(20)).min(1),
});
export type AdminOrderDeleteRequestType = z.infer<typeof AdminOrderDeleteRequest>;

// 전이/삭제 공통 응답 — processed(성공 od), skipped(가드 위반 od+reason), notify(성공 od별 발송 결과).
// reason 코드: NOT_FOUND · NOT_ORDER_STATUS · NOT_DEPOSIT_STATUS · NOT_READY_STATUS ·
//   NOT_SHIPPING_STATUS · NOT_BANK_TRANSFER · MISSING_INVOICE · SMT_INSPECTION_HELD. notify 상태: sent|failed|skipped.
export const AdminOrderNotifyStatus = z.enum(['sent', 'failed', 'skipped']);
export type AdminOrderNotifyStatusType = z.infer<typeof AdminOrderNotifyStatus>;

export const AdminOrderActionResponse = z.object({
  result: z.literal(true),
  data: z.object({
    processed: z.array(z.string()),
    skipped: z.array(z.object({ odId: z.string(), reason: z.string() })),
    notify: z.array(
      z.object({
        odId: z.string(),
        mail: AdminOrderNotifyStatus.optional(),
        sms: AdminOrderNotifyStatus.optional(),
      }),
    ),
  }),
});
export type AdminOrderActionResponseType = z.infer<typeof AdminOrderActionResponse>;

// ── 알림(메일/SMS) 발송 설정 조회 계약 — 체크박스 노출 게이트 ──────────────────
// 코어는 화면별로 게이트가 엇갈린다: 주문 상세(orderform.php:717·825·851)는 실제 설정으로
// 게이트하지만, 목록(orderlist.php:475)은 상태만 보고 무조건 노출한다(설정 꺼져도 뜬 뒤
// 발송 시 조용히 skip — 코어 자체 결함). sp-vue 는 목록·상세를 이 설정으로 **일관** 게이트한다.
// SMS 조건은 코어 상세(cf_sms_use truthy)보다 좁혀, 실발송(order-notify.php:119)과 동일하게
// cf_sms_use==='icode' + 전이별 de_sms_use4(입금)/de_sms_use5(배송) 로 맞춘다(노출-발송 정합).
// 메일은 cf_email_use. 서버가 정책을 계산해 boolean 만 내려주고 FE 는 소비만 한다.
export const AdminNotifyConfigResponse = z.object({
  result: z.literal(true),
  data: z.object({
    mailAvailable: z.boolean(), // cf_email_use
    smsDepositAvailable: z.boolean(), // cf_sms_use==='icode' && de_sms_use4 (입금 전이)
    smsShippingAvailable: z.boolean(), // cf_sms_use==='icode' && de_sms_use5 (배송 전이)
  }),
});
export type AdminNotifyConfigResponseType = z.infer<typeof AdminNotifyConfigResponse>;

// ── 주문 상세 편집 + 입금 조정 + 인쇄 계약 (adm/shop_admin/orderformupdate.php·
// orderformreceiptupdate.php·orderprint 이식) ───────────────────────────────────
// info/memo 는 상태 무관(코어 orderformupdate.php 동일). 입금 조정은 무통장 한정·3필드로
// 좁혀 이식(코어 receiptupdate 의 배송/에스크로/재고/상태전이/메일 부수효과는 스코프 밖 — WP3
// 전이·배송이 담당). 부분 갱신 응답은 회원 ⑨-b 관례(에코 대신 { odId } → FE refetch).

// 주소 형식 플래그 — 'R'(도로명)·'J'(지번)·''(미상). 회원 mb_addr_jibeon 과 동일 의미.
const AddrJibeonFlag = z.enum(['R', 'J', '']);

// 주문자/받는분/배송지/희망일 부분 편집 — 전부 optional, 최소 1개(refine). zip 은 상세 스키마와
// 동일하게 zip1/zip2 분리 입력(코어는 합본 od_zip 을 서버가 분해 — FE 분리로 상위 이관).
export const AdminOrderInfoBody = z
  .object({
    odName: z.string().max(255).optional(),
    odEmail: z.string().max(255).optional(),
    odTel: z.string().max(255).optional(),
    odHp: z.string().max(255).optional(),
    zip1: z.string().max(10).optional(),
    zip2: z.string().max(10).optional(),
    addr1: z.string().max(255).optional(),
    addr2: z.string().max(255).optional(),
    addr3: z.string().max(255).optional(),
    addrJibeon: AddrJibeonFlag.optional(),
    bName: z.string().max(255).optional(),
    bTel: z.string().max(255).optional(),
    bHp: z.string().max(255).optional(),
    bZip1: z.string().max(10).optional(),
    bZip2: z.string().max(10).optional(),
    bAddr1: z.string().max(255).optional(),
    bAddr2: z.string().max(255).optional(),
    bAddr3: z.string().max(255).optional(),
    bAddrJibeon: AddrJibeonFlag.optional(),
    depositName: z.string().max(255).optional(),
    hopeDate: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: '수정할 필드가 최소 1개 필요합니다',
  });
export type AdminOrderInfoBodyType = z.infer<typeof AdminOrderInfoBody>;

// 관리자 메모(od_shop_memo) — ''=비움. od_memo(주문자 요청사항)는 편집 대상 아님(코어 동일).
export const AdminOrderMemoBody = z.object({ shopMemo: z.string().max(65535) });
export type AdminOrderMemoBodyType = z.infer<typeof AdminOrderMemoBody>;

// 무통장 입금 수동 조정 — 입금액·입금일시·입금자명. 수정 후 미수금 자동 재계산(recomputeOrderMoney).
export const AdminOrderReceiptBody = z.object({
  receiptPrice: z.number().int().min(0),
  receiptTime: z.string().regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
  depositName: z.string().max(255),
});
export type AdminOrderReceiptBodyType = z.infer<typeof AdminOrderReceiptBody>;

// 환불 처리 기록(여정 10호) — od_refund_price 는 **미수 산식에 이미 들어 있다**
// (computeOrderMoney: - (receiptPrice + receiptPoint - refundPrice)). 그래서 돌려준 금액을
// 여기 적는 순간 과입금(음수 미수)이 그만큼 0 으로 수렴한다.
//
// ⚠ 이 API 는 **돈을 보내지 않는다**. 실제 환불은 결제사·계좌에서 사람이 하고, 여기에는
//    "돌려줬다"는 사실만 남긴다. 기록이 없으면 시스템은 같은 건을 두 번 돌려주거나
//    영영 안 돌려준다 — 그것을 막는 것이 이 창구의 전부다.
// ⚠ 금액은 **누계**다(코어 orderform.php '결제취소/환불 금액' 입력란과 같은 필드·같은 뜻).
//    두 번째 환불이면 이전 금액을 더한 값을 적는다 — 화면이 그렇게 프리필한다.
export const AdminOrderRefundBody = z.object({
  refundPrice: z.number().int().min(0),
  /** 이력(od_mod_history)에 함께 남길 한 줄 — 수단·전표번호 등. */
  note: z.string().max(255).optional(),
});
export type AdminOrderRefundBodyType = z.infer<typeof AdminOrderRefundBody>;

// 부분 편집 공통 응답 — 에코 대신 { odId }(FE refetch). 회원 ⑨-b 관례 미러.
export const AdminOrderEditResponse = z.object({
  result: z.literal(true),
  data: z.object({
    odId: z.string(),
    /** force-status 배송 처리에서 요청한 주문 알림 결과. 일반 편집 응답에는 없다. */
    notify: z
      .object({
        mail: AdminOrderNotifyStatus.optional(),
      })
      .optional(),
  }),
});
export type AdminOrderEditResponseType = z.infer<typeof AdminOrderEditResponse>;

// 주문서 인쇄 데이터 — 상세(order+items) + 발신처(seller, 견적서 발신처 스키마 재사용).
export const AdminOrderPrintResponse = z.object({
  result: z.literal(true),
  data: z.object({
    order: AdminOrderDetailOrder,
    items: z.array(AdminOrderCartItem),
    seller: AdminEstimateCompany,
  }),
});
export type AdminOrderPrintResponseType = z.infer<typeof AdminOrderPrintResponse>;

// ── 카트행 단위 취소/반품/품절 (adm/shop_admin/orderformcartupdate.php 이식, 무통장 한정) ──
// 주문의 개별 카트행(ct_id)을 취소/반품/품절로 전환. 부수효과: 재고 복원(ct_stock_use=1 행만)·
// 미수금/취소금액 재계산·전량 취소류면 od_status='취소'. PG 결제건은 무통장 guard(409)로 제외
// (PG 부분취소는 PHP 도메인 존치). 취소된 견적행은 주문내역에 남고 견적관리로 되돌리지 않는다
// (독립 모델 — sp_order_spec/sp_quote 무접촉). ct 단위 독립 처리(processed/skipped).
export const AdminOrderItemStatusRequest = z.object({
  ctIds: z.array(z.number().int().positive()).min(1),
  target: z.enum(['취소', '반품', '품절']),
});
export type AdminOrderItemStatusRequestType = z.infer<typeof AdminOrderItemStatusRequest>;

// reason 코드: NOT_IN_ORDER(ct 가 이 주문 소속 아님) · ALREADY_CANCELLED(이미 취소류) ·
//   HAS_POINT(포인트 딸린 행 — PCB 는 ct_point=0 이라 미발생, 구주문 유입 대비 안전판 → PHP 관리자로).
// odStatus: 재계산 후 주문 상태 · orderCancelled: 전량 취소류로 od_status='취소' 전환됐는지(FE 헤더 반영).
export const AdminOrderItemActionResponse = z.object({
  result: z.literal(true),
  data: z.object({
    processed: z.array(z.number()),
    skipped: z.array(z.object({ ctId: z.number(), reason: z.string() })),
    odStatus: z.string(),
    orderCancelled: z.boolean(),
  }),
});
export type AdminOrderItemActionResponseType = z.infer<typeof AdminOrderItemActionResponse>;

// ── 주문 임의 상태 변경 (adm/shop_admin/orderformcartupdate.php 정상 상태 분기 이식) ──────
// 드로어에서 주문 상태를 임의 값(역방향 포함)으로 점프. 활성 카트행 ct_status=target + od_status
// =target 동기. 스톡 실동작이 앵커: target 배송/완료 진입 시 재고 차감(ct_stock_use=0 행), target
// 주문(역방향) 시 재고 복원(ct_stock_use=1 행). 코어 정상 분기엔 **결제수단 가드 없음**(임의 변경
// 허용). 운송장은 스톡이 요구하지 않아 **optional(refine 없음)** — target='배송'에 delivery 제공 시
// 만 od_delivery_method/od_delivery_company/od_invoice/od_invoice_time 반영(contract 필드 존중,
// AdminOrderDeliveryFields 재사용 — 비택배는 송장 없이 허용). 응답은 { odId }(FE refetch).
export const AdminOrderForceStatusRequest = z.object({
  // 제작 8단계(가격확인~A/S) 포함 — g5-db OrderForceStatusTarget 과 동기. 전환 허용의 게이트.
  target: z.enum([
    '주문',
    '입금',
    '준비',
    '가격확인',
    '파일검사',
    'EQ',
    '생산시작',
    '생산중',
    '품질시험',
    '생산완료',
    'A/S',
    '배송',
    '완료',
  ]),
  delivery: AdminOrderDeliveryFields.optional(),
  /** 배송 진입 시 영카트 주문 메일 템플릿으로 안내한다. 기존 호출은 기본 미발송. */
  sendMail: z.boolean().optional(),
  /** 부분취소 주문의 이행 화면에서 취소·반품·품절 행을 되살리지 않고 활성 행만 전이한다. */
  preserveCanceled: z.boolean().optional(),
  /** SMT 검사 판정이 「보류」 · 「부적합」인데 배송하는 사유 — 없으면 409 SMT_INSPECTION_HELD. 의뢰의 생산 이력에 남는다. */
  inspectionNote: z.string().trim().max(500).optional(),
});
export type AdminOrderForceStatusRequestType = z.infer<typeof AdminOrderForceStatusRequest>;
