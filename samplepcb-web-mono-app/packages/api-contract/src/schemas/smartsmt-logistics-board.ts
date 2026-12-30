import { z } from 'zod';
import { BomShipmentMode, ShipmentTransport } from './bom-po';

// ── 관리자 — GET /api/admin/smt/logistics-board · /smt/orders/:id/logistics (SMT 「선적·입고」, docs/SMARTSMT_INTEGRATION.md §22) ──
// 결제된 SMT 의뢰 하나를 한 묶음으로, 그 안의 자재(PCB · 부품 · 메탈마스크)가 samplepcb 에 들어왔는지를 한 줄씩 보인다.
// 저장하지 않고 각 트랙의 선적과 담당자가 적은 기록을 읽는다. 목록과 상세가 같은 묶음을 쓴다.

/** 줄의 종류 — 견적서 · SMT 상세 · 「발주·EQ」(§20)와 같은 순서. */
export const SMT_LOGI_KINDS = ['pcb', 'parts', 'stencil'] as const;
export type SmtLogiKind = (typeof SMT_LOGI_KINDS)[number];

/**
 * 자재의 지금 — 보내기 앞에서 들어올 때까지.
 *  not_ordered       아직 발주하지 않았거나 공급사 발주서의 구매 확인 전 — 「발주·EQ」의 일이다
 *  direct_waiting    Case 가 없는 메탈마스크 · PCB — 직접 들이고 입고를 적는다
 *  making            발주했다 — 협력사가 확인 · 제조한다
 *  to_ship           협력사가 보낼 차례(생산 완료 · 발주 확인, 선적 준비 포함)
 *  purchased         공급사에서 샀다 — 우리 쪽에 선적을 알려 줄 사람이 없다
 *  case_ref          협력사가 발송 참조번호를 기다린다
 *  ship_ready        협력사가 선적을 요청했다 — 우리가 부친다
 *  in_transit        오는 중
 *  arrived · customs 국내 도착 · 통관
 *  receive           마지막 단계까지 왔는데 입고 확인만 남았다
 *  shortage          들어왔지만 모자란 부품의 대체 발주가 남았다
 *  received          입고 완료
 *  customer_waiting  고객이 보낸다(사급)
 *  customer_received 고객이 보낸 자재가 들어왔다
 *  waived            받지 않기로 했다
 */
export const SMT_LOGI_STATES = [
  'not_ordered',
  'direct_waiting',
  'making',
  'to_ship',
  'purchased',
  'case_ref',
  'ship_ready',
  'in_transit',
  'arrived',
  'customs',
  'receive',
  'shortage',
  'received',
  'customer_waiting',
  'customer_received',
  'waived',
] as const;
export type SmtLogiState = (typeof SMT_LOGI_STATES)[number];

/**
 * 누구 차례인가 — admin 관리자 · waiting 협력사 · 공급사 · 고객을 기다림 · before 아직 발주 쪽 일 · done 끝남.
 * 오는 중 · 도착 · 통관이 관리자 차례인 것은 각 트랙의 선적 목록(「입고·처리 대기」 · 「내 차례」)과 같은 판정이다.
 */
export type SmtLogiTurn = 'admin' | 'waiting' | 'before' | 'done';

export const SMT_LOGI_STATE_TURNS: Readonly<Record<SmtLogiState, SmtLogiTurn>> = {
  not_ordered: 'before',
  direct_waiting: 'before',
  making: 'waiting',
  to_ship: 'waiting',
  purchased: 'waiting',
  case_ref: 'admin',
  ship_ready: 'admin',
  in_transit: 'admin',
  arrived: 'admin',
  customs: 'admin',
  receive: 'admin',
  shortage: 'waiting',
  received: 'done',
  customer_waiting: 'waiting',
  customer_received: 'done',
  waived: 'done',
};

/** 발주서 한 장이 오는 길 — PCB · 메탈마스크는 하나, 부품은 업체마다 하나. */
export const AdminSmtLogiLeg = z.object({
  poId: z.number(),
  partnerName: z.string(),
  state: z.enum(SMT_LOGI_STATES),
  /** 업체 납기가 지났는데 아직 들어오지 않았다. 납기를 모르는 발주서(공급사)는 늘 false. */
  late: z.boolean(),
  /** 품목 수 — 부품만. */
  itemCount: z.number().int().nullable(),
  /** 업체 납기(ISO) — 발주서의 확정 납기(부품은 협력사 견적의 납기). 공급사 발주서에는 없다. */
  dueAt: z.string().nullable(),
  /** 국내 · 국외 — 선적 문서가 없으면 null. */
  mode: BomShipmentMode.nullable(),
  /** 운송수단 — 국외이고 골랐을 때만. */
  transport: ShipmentTransport.nullable(),
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  /** 출고예정일(ISO) — 협력사가 국외 선적을 요청할 때 적는다. */
  shipDate: z.string().nullable(),
  shippedAt: z.string().nullable(),
  receivedAt: z.string().nullable(),
  receivedNote: z.string().nullable(),
  /** 대체 발주가 남은 부족 품목 수. */
  shortageCount: z.number().int(),
  /** 공급사 라벨 스캔 누적 — 공급사 발주서만. */
  scan: z.object({ scanned: z.number().int(), ordered: z.number().int() }).nullable(),
});
export type AdminSmtLogiLegType = z.infer<typeof AdminSmtLogiLeg>;

export const AdminSmtLogiRow = z.object({
  kind: z.enum(SMT_LOGI_KINDS),
  /** order 우리가 들인다(도급) · customer 고객이 보낸다(사급). 부품을 시켰지만 일부가 사급이면 두 줄이 된다. */
  supply: z.enum(['order', 'customer']),
  state: z.enum(SMT_LOGI_STATES),
  late: z.boolean(),
  /** 그 트랙의 Case 번호. 없으면 null — 화면은 SMT 상세로 보낸다. */
  refId: z.number().nullable(),
  legs: z.array(AdminSmtLogiLeg),
  /** 사급 부품 줄 수 — 일부 사급일 때만. */
  customerLines: z.number().int().nullable(),
  /** 담당자가 적은 입고 · 받지 않음 — Case 가 말해 주지 않는 자재만. */
  record: z.object({ at: z.string().nullable(), by: z.string().nullable(), note: z.string().nullable() }).nullable(),
});
export type AdminSmtLogiRowType = z.infer<typeof AdminSmtLogiRow>;

/** 그 줄이 지금 누구 차례인가 — 납기가 지났는데 안 들어왔으면 업체에 물어볼 차례다(관리자). */
export const smtLogiRowTurn = (row: Pick<AdminSmtLogiRowType, 'state' | 'late'>): SmtLogiTurn =>
  row.late ? 'admin' : SMT_LOGI_STATE_TURNS[row.state];

/** 자재가 모두 들어온 때 — 마지막으로 들어온 것의 시각. 하나라도 덜 왔거나 때를 모르면 null(받지 않기로 한 것은 기다리지 않는다). */
export function smtLogiArrivedAt(item: { rows: readonly Pick<AdminSmtLogiRowType, 'state' | 'legs' | 'record'>[] }): string | null {
  const times = item.rows.filter((row) => row.state !== 'waived').flatMap((row) => (row.legs.length > 0 ? row.legs.map((leg) => leg.receivedAt) : [row.record?.at ?? null]));
  return times.length === 0 || times.includes(null) ? null : times.filter((at) => at !== null).reduce((last, at) => (Date.parse(at) > Date.parse(last) ? at : last));
}

/**
 * 칸 — todo 할 일(한 줄이라도 관리자 차례) · doing 진행 중(오기를 기다린다) · arrived 입고 끝.
 * 아직 아무것도 발주하지 않은 의뢰(before)와 고객에게 배송한 의뢰(closed)는 전체에만 보인다.
 */
export const ADMIN_SMT_LOGI_TABS = ['todo', 'doing', 'arrived', 'all'] as const;
export type AdminSmtLogiTab = (typeof ADMIN_SMT_LOGI_TABS)[number];

export const AdminSmtLogiBoardQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  /** 의뢰 수 — 한 의뢰가 서너 줄이라 다른 목록보다 적게 나눈다. */
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  tab: z.enum(ADMIN_SMT_LOGI_TABS).default('todo'),
  /** 의뢰 이름 · 의뢰 번호 · 고객 · 주문번호 · 업체 · 운송장. */
  q: z.string().trim().max(100).default(''),
});
export type AdminSmtLogiBoardQueryType = z.infer<typeof AdminSmtLogiBoardQuery>;

export const AdminSmtLogiItem = z.object({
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
  bucket: z.enum(['todo', 'doing', 'arrived', 'before', 'closed']),
  rows: z.array(AdminSmtLogiRow),
});
export type AdminSmtLogiItemType = z.infer<typeof AdminSmtLogiItem>;

export const AdminSmtLogiCounts = z.object({
  todo: z.number().int(),
  doing: z.number().int(),
  arrived: z.number().int(),
  all: z.number().int(),
});
export type AdminSmtLogiCountsType = z.infer<typeof AdminSmtLogiCounts>;

export const AdminSmtLogiBoardResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminSmtLogiItem),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    /** 칸마다의 의뢰 수 — 검색어를 건 뒤에 센다. */
    counts: AdminSmtLogiCounts,
  }),
});
export type AdminSmtLogiBoardResponseType = z.infer<typeof AdminSmtLogiBoardResponse>;

/** :id 는 의뢰 행 번호(sp_smt_order.id). 결제되지 않은 의뢰에는 들어올 자재가 없어 404 다. */
export const AdminSmtLogiDetailResponse = z.object({ result: z.literal(true), data: AdminSmtLogiItem });
export type AdminSmtLogiDetailResponseType = z.infer<typeof AdminSmtLogiDetailResponse>;
