import { z } from 'zod';

// ── 관리자 — SMT 검사성적서 (docs/SMARTSMT_INTEGRATION.md §26) ───────────────────────────────────────
// 고객에게 보내기 전에 남기는 문서 두 장이다. 양식은 사내 「PCBA 검사성적서 · SMT 포함」(QC-01 Rev. 1.0) · 「BOM 자재 검사성적서」
// (BOM-QC Rev. 1.0, 별첨 A 입고사진)을 그대로 따른다.
//   pcba  조립 검사의 결과 — 외관검사 5항목 · 출고 제품 사진 · 종합 판정. 조립 검사 단계부터 적는다.
//   bom   자재 검수의 결과 — 부품별 입고 내역(작업지시서의 줄) · 자재 검사 5항목 · 입고사진. 검수를 마친 뒤부터 적는다.
// 채울 수 있는 칸(고객 · 주문 · 수량 · 부품 줄)은 주문 · 견적서 · 발주에서 채우고, 판정 · 사진 · 서명은 담당자가 넣는다.
// 저장은 임시 저장과 발급 둘이다 — 발급하면 그때의 문서를 통째로 박제한다(뒤에 발주나 견적이 바뀌어도 발급본은 그대로다).
// 고치려면 [수정]으로 다시 연다. 번호는 그대로이고 다시 발급하면 개정 차수가 오른다.
// 발급하지 않은 것은 배송을 막지 않는다 — 배송하기 전에 알리기만 한다. 「보류」 · 「부적합」으로 발급했으면 사유를 적어야 배송한다
// (SMT_INSPECTION_HELD). 고치려고 다시 연 동안에도 마지막으로 발급한 판정이 말한다.

export const SMT_INSPECTION_KINDS = ['pcba', 'bom'] as const;
export type SmtInspectionKind = (typeof SMT_INSPECTION_KINDS)[number];
export const SMT_INSPECTION_KIND_LABELS: Readonly<Record<SmtInspectionKind, string>> = { pcba: 'PCBA 검사성적서', bom: 'BOM 자재 검사성적서' };
/** 성적서 번호의 머리 — QC-YYMMDD-NNNN · BQ-YYMMDD-NNNN(발급일 + 의뢰 행 번호). */
export const SMT_INSPECTION_DOC_PREFIX: Readonly<Record<SmtInspectionKind, string>> = { pcba: 'QC', bom: 'BQ' };

/** none 아직 적지 않음 · draft 임시 저장 · issued 발급됨 */
export const SMT_INSPECTION_STATUSES = ['none', 'draft', 'issued'] as const;
export type SmtInspectionStatus = (typeof SMT_INSPECTION_STATUSES)[number];
export const SMT_INSPECTION_STATUS_LABELS: Readonly<Record<SmtInspectionStatus, string>> = { none: '작성 전', draft: '작성 중', issued: '발급됨' };

// ── 양식의 고르는 값 ─────────────────────────────────────────────────────────────────────

export const SMT_INSPECT_RESULTS = ['ok', 'bad', 'skipped', 'na'] as const;
export type SmtInspectResult = (typeof SMT_INSPECT_RESULTS)[number];
export const SMT_INSPECT_RESULT_LABELS: Readonly<Record<SmtInspectResult, string>> = { ok: '양호', bad: '이상', skipped: '미검사', na: '해당없음' };

export const SMT_INSPECT_DECISIONS = ['pass', 'hold', 'fail'] as const;
export type SmtInspectDecision = (typeof SMT_INSPECT_DECISIONS)[number];
export const SMT_INSPECT_DECISION_LABELS: Readonly<Record<SmtInspectDecision, string>> = { pass: '적합', hold: '보류', fail: '부적합' };

export const SMT_INSPECT_SIDES = ['top', 'bottom', 'both'] as const;
export type SmtInspectSide = (typeof SMT_INSPECT_SIDES)[number];
export const SMT_INSPECT_SIDE_LABELS: Readonly<Record<SmtInspectSide, string>> = { top: '상면', bottom: '하면', both: '양면' };

export const SMT_INSPECT_PCB_REPORTS = ['attached', 'missing', 'na'] as const;
export type SmtInspectPcbReport = (typeof SMT_INSPECT_PCB_REPORTS)[number];
export const SMT_INSPECT_PCB_REPORT_LABELS: Readonly<Record<SmtInspectPcbReport, string>> = { attached: '별첨', missing: '미수령', na: '해당없음' };

/** 부품 줄의 확인. */
export const SMT_INSPECT_ROW_STATUSES = ['ok', 'hold', 'bad'] as const;
export type SmtInspectRowStatus = (typeof SMT_INSPECT_ROW_STATUSES)[number];
export const SMT_INSPECT_ROW_STATUS_LABELS: Readonly<Record<SmtInspectRowStatus, string>> = { ok: '양호', hold: '보류', bad: '이상' };

export interface SmtInspectItem {
  label: string;
  text: string;
  /** 「해당없음」을 고를 수 있는가. */
  na: boolean;
}
/** PCBA — 「SMT 및 조립 외관검사」 5항목(양식의 글 그대로). */
export const SMT_PCBA_INSPECT_ITEMS: readonly SmtInspectItem[] = [
  { label: '제품 식별', text: '작업지시서와 기판의 모델명 및 Rev. 일치', na: true },
  { label: 'SMT·수삽', text: '실장도와 대조해 누락·쏠림·수삽 방향 확인', na: true },
  { label: '방향 및 극성', text: 'IC 1번 핀과 다이오드 등 극성 표시 대조', na: true },
  { label: '납땜 외관', text: '노출된 단자의 브리지·들뜸 여부 확인', na: true },
  { label: '기판 상태', text: '기판과 부품의 파손·이물·오염 확인', na: true },
];
/** BOM — 「자재 검사 결과」 5항목. 「해당없음」은 대체 자재에만 있다. */
export const SMT_BOM_INSPECT_ITEMS: readonly SmtInspectItem[] = [
  { label: '제조사·품번', text: '승인 BOM과 포장 라벨의 제조사·MPN 대조', na: false },
  { label: '규격·패키지', text: '라벨 또는 입고 자료의 부품값·규격 대조', na: false },
  { label: '자재 수량', text: '생산 소요량과 입고·키팅 수량 대조', na: false },
  { label: '포장·외관', text: '포장 손상 및 확인 가능한 부품 파손 점검', na: false },
  { label: '대체 자재', text: '변경 품번과 고객 승인 기록 대조', na: true },
];
export const SMT_INSPECT_ITEM_COUNT = 5;
/** 사진 수 — PCBA 는 양식의 두 칸, BOM 별첨 A 는 쪽마다 넷. */
export const SMT_INSPECTION_PHOTO_LIMITS: Readonly<Record<SmtInspectionKind, number>> = { pcba: 2, bom: 40 };
/** 사진 한 장의 크기 한도(바이트). */
export const SMT_INSPECTION_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

const Results = z.array(z.enum(SMT_INSPECT_RESULTS).nullable()).length(SMT_INSPECT_ITEM_COUNT);
const DateText = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, 'YYYY-MM-DD');
const Qty = z.number().int().min(0).max(9_999_999).nullable();

// ── 문서의 값 ───────────────────────────────────────────────────────────────────────────

export const AdminSmtInspectionMeta = z.object({
  status: z.enum(SMT_INSPECTION_STATUSES),
  /** 성적서 번호 — 처음 발급할 때 붙고 그 뒤로 바뀌지 않는다. */
  docNo: z.string().nullable(),
  /** 개정 차수 — 처음 발급 0, 고쳐 다시 발급할 때마다 1씩. */
  revision: z.number().int(),
  issuedAt: z.string().nullable(),
  issuedBy: z.string().nullable(),
  savedAt: z.string().nullable(),
  savedBy: z.string().nullable(),
  /** 지금 적을 수 있는가 — 아니면 blockedText 가 까닭을 말한다(아직 그 단계가 아니다). 이미 적은 것은 볼 수 있다. */
  writable: z.boolean(),
  blockedText: z.string().nullable(),
  /** 이 의뢰에 있는 문서인가 — 견적서에 부품 줄이 없으면 BOM 자재 검사성적서는 해당 없음이다. */
  applicable: z.boolean().default(true),
});
export type AdminSmtInspectionMetaType = z.infer<typeof AdminSmtInspectionMeta>;

export const AdminSmtPcbaPhoto = z.object({ fileId: z.number(), name: z.string(), caption: z.string() });
export type AdminSmtPcbaPhotoType = z.infer<typeof AdminSmtPcbaPhoto>;

/** PCBA 검사성적서의 칸 — 자동 값과 담당자가 넣은 값을 합친 것. 빈 글자 · null 은 아직 비어 있는 칸이다. */
export const AdminSmtPcbaSheet = z.object({
  inspectedOn: z.string(),
  customer: z.string(),
  orderNo: z.string(),
  product: z.string(),
  revLot: z.string(),
  /** 출고 수량 · 검사 수량(PCS). 검사 범위(전수 · 표본)는 둘이 같은가로 정해진다. */
  shipQty: z.number().int().nullable(),
  inspectQty: z.number().int().nullable(),
  side: z.enum(SMT_INSPECT_SIDES).nullable(),
  pcbReport: z.enum(SMT_INSPECT_PCB_REPORTS).nullable(),
  /** PCB LOT / 문서번호 — 적지 않아도 된다. */
  pcbLot: z.string(),
  results: Results,
  notes: z.string(),
  decision: z.enum(SMT_INSPECT_DECISIONS).nullable(),
  inspector: z.string(),
  approver: z.string(),
  photos: z.array(AdminSmtPcbaPhoto),
});
export type AdminSmtPcbaSheetType = z.infer<typeof AdminSmtPcbaSheet>;

/** 자동으로 채운 값 — 화면이 "자동 값 그대로인 칸"을 가려 보인다. 채울 수 없으면 빈 글자 · null. */
export const AdminSmtPcbaAuto = AdminSmtPcbaSheet.pick({ inspectedOn: true, customer: true, orderNo: true, product: true, shipQty: true, side: true, pcbReport: true });
export type AdminSmtPcbaAutoType = z.infer<typeof AdminSmtPcbaAuto>;

export const AdminSmtBomPhoto = z.object({
  fileId: z.number(),
  name: z.string(),
  /** No. / P/N */
  label: z.string(),
  /** LOT / Date Code — 없으면 '미표기'. */
  lot: z.string(),
  /** 입고일 / 수량 */
  arrival: z.string(),
});
export type AdminSmtBomPhotoType = z.infer<typeof AdminSmtBomPhoto>;

export const AdminSmtBomInspectRow = z.object({
  /** 작업지시서의 줄 이름(l<자리>)과 그때의 내용(품번 · 소요) — 저장할 때 그대로 돌려보낸다. */
  key: z.string(),
  basis: z.string(),
  no: z.number().int(),
  partNo: z.string(),
  refs: z.array(z.string()),
  package: z.string().nullable(),
  supply: z.enum(['turnkey', 'customer']),
  /** 세트당 수량 · 주문 소요(세트당 × 작업 세트) · 구매(사급은 null). */
  setQty: z.number().int(),
  needQty: z.number().int(),
  boughtQty: z.number().int().nullable(),
  /** 실입고 — 준비된 수량(보유 재고를 쓰면 그것도 센다). 아직 적지 않았으면 null. */
  received: z.number().int().nullable(),
  /** 잔여 = 실입고 − 소요. 음수면 부족. */
  leftQty: z.number().int().nullable(),
  /** 별첨 A 의 사진 번호 — '01' = A-01. 없으면 빈 글자. */
  photoNo: z.string(),
  status: z.enum(SMT_INSPECT_ROW_STATUSES).nullable(),
  /** 작업지시서에서 이 줄을 확인하며 적은 사유(보유 재고 사용 등). */
  workNote: z.string().nullable(),
  /** 실장하지 않는 부품일 수 있다(작업지시서의 checkMount) — 적는 동안에만 알린다. 12-22 전의 발급본에는 없다. */
  checkMount: z.boolean().default(false),
});
export type AdminSmtBomInspectRowType = z.infer<typeof AdminSmtBomInspectRow>;

export const AdminSmtBomCoc = z.object({
  /** 고객이 부품 적합성 인증서(CoC)를 요청했는가. */
  requested: z.boolean(),
  /** 요청 건수 · 대조를 마친 건수. */
  total: z.number().int().min(0).max(9999),
  done: z.number().int().min(0).max(9999),
});
export type AdminSmtBomCocType = z.infer<typeof AdminSmtBomCoc>;

export const AdminSmtBomSheet = z.object({
  inspectedOn: z.string(),
  customer: z.string(),
  orderNo: z.string(),
  product: z.string(),
  bomRev: z.string(),
  /** 작업 세트 수 — 작업지시서의 값이라 여기서 고치지 않는다(소요 수량이 이것으로 정해진다). */
  sets: z.number().int().nullable(),
  arrivedOn: z.string(),
  rows: z.array(AdminSmtBomInspectRow),
  results: Results,
  coc: AdminSmtBomCoc,
  notes: z.string(),
  decision: z.enum(SMT_INSPECT_DECISIONS).nullable(),
  inspector: z.string(),
  approver: z.string(),
  photos: z.array(AdminSmtBomPhoto),
});
export type AdminSmtBomSheetType = z.infer<typeof AdminSmtBomSheet>;

export const AdminSmtBomAuto = AdminSmtBomSheet.pick({ inspectedOn: true, customer: true, orderNo: true, product: true, arrivedOn: true, notes: true });
export type AdminSmtBomAutoType = z.infer<typeof AdminSmtBomAuto>;

export const AdminSmtPcbaInspection = z.object({ meta: AdminSmtInspectionMeta, sheet: AdminSmtPcbaSheet, auto: AdminSmtPcbaAuto });
export type AdminSmtPcbaInspectionType = z.infer<typeof AdminSmtPcbaInspection>;
export const AdminSmtBomInspection = z.object({ meta: AdminSmtInspectionMeta, sheet: AdminSmtBomSheet, auto: AdminSmtBomAuto });
export type AdminSmtBomInspectionType = z.infer<typeof AdminSmtBomInspection>;

export const AdminSmtInspections = z.object({
  /** sp_smt_order.id */
  orderRowId: z.number(),
  orderId: z.string(),
  pcba: AdminSmtPcbaInspection,
  bom: AdminSmtBomInspection,
});
export type AdminSmtInspectionsType = z.infer<typeof AdminSmtInspections>;

/**
 * GET /api/admin/smt/orders/:id/inspections — 결제된, 조립을 시킨 의뢰에만 있다(아니면 404).
 * 저장 · 발급 · 다시 열기 · 사진 올리기 · 지우기도 이 모양으로 답한다.
 */
export const AdminSmtInspectionsResponse = z.object({ result: z.literal(true), data: AdminSmtInspections });
export type AdminSmtInspectionsResponseType = z.infer<typeof AdminSmtInspectionsResponse>;

/** 의뢰의 두 성적서가 어디까지 됐나 — 「생산·납품」 목록이 보낼 줄에 붙인다. */
export const AdminSmtInspectionStates = z.object({
  pcba: z.enum(SMT_INSPECTION_STATUSES),
  bom: z.enum(SMT_INSPECTION_STATUSES),
  /** 마지막으로 발급한 판정 — 발급한 적이 없으면 null. */
  pcbaDecision: z.enum(SMT_INSPECT_DECISIONS).nullable().default(null),
  bomDecision: z.enum(SMT_INSPECT_DECISIONS).nullable().default(null),
  /** BOM 자재 검사성적서가 있는 의뢰인가 — 견적서에 부품 줄이 없으면 아니다. */
  bomApplicable: z.boolean().default(true),
});
export type AdminSmtInspectionStatesType = z.infer<typeof AdminSmtInspectionStates>;

// ── 「보류」 · 「부적합」인 채 배송하기 — 사유를 적으면 된다 ─────────────────────────────────────────

/** 마지막으로 발급한 판정이 「적합」이 아닌 성적서 한 장. */
export const AdminSmtInspectionHold = z.object({
  /** sp_smt_order.id */
  orderRowId: z.number(),
  /** 의뢰 이름 — 한 주문에 의뢰가 여럿일 수 있다. */
  title: z.string(),
  /** 관리자 SMT 상세로 가는 견적 행 번호 — 다른 의뢰의 성적서면 그 의뢰로 보낸다. */
  quoteRowId: z.number().nullable(),
  kind: z.enum(SMT_INSPECTION_KINDS),
  decision: z.enum(['hold', 'fail']),
});
export type AdminSmtInspectionHoldType = z.infer<typeof AdminSmtInspectionHold>;

/** '「의뢰 1」 BOM 자재 검사성적서 보류' — own 은 지금 보고 있는 의뢰라 이름을 뺀다(null 이면 모두 적는다). 없으면 빈 글자. */
export function smtInspectionHoldText(holds: readonly AdminSmtInspectionHoldType[], own: number | null): string {
  return holds
    .map((hold) => `${hold.orderRowId !== own ? `「${hold.title}」 ` : ''}${SMT_INSPECTION_KIND_LABELS[hold.kind]} ${SMT_INSPECT_DECISION_LABELS[hold.decision]}`)
    .join(' · ');
}

/** 배송 · 완료 처리(통합 주문 force-status)를 막는 오류 코드 — 판정이 「적합」이 아닌데 사유(inspectionNote)가 없다. */
export const SMT_INSPECTION_HELD = 'SMT_INSPECTION_HELD';
export const smtInspectionHeldMessage = (holds: readonly AdminSmtInspectionHoldType[]): string =>
  `검사 판정이 「적합」이 아닙니다(${smtInspectionHoldText(holds, null)}) — 배송하려면 사유를 적어야 합니다(SMT 「생산·납품」의 [배송 처리])`;
export const SMT_INSPECTION_NOTE_MAX = 500;

// ── 저장하는 값 ─────────────────────────────────────────────────────────────────────────
// 화면이 지금 보이는 칸을 통째로 보낸다. 자동 값과 같은 칸은 서버가 "따로 적지 않은 칸"으로 둔다 — 그 칸은 뒤에 주문 · 발주가 바뀌면 따라 바뀐다.

const Line = (max: number) => z.string().trim().max(max);

export const AdminSmtPcbaInspectionBody = z.object({
  inspectedOn: DateText,
  customer: Line(60),
  orderNo: Line(40),
  product: Line(60),
  revLot: Line(40),
  shipQty: Qty,
  inspectQty: Qty,
  side: z.enum(SMT_INSPECT_SIDES).nullable(),
  pcbReport: z.enum(SMT_INSPECT_PCB_REPORTS).nullable(),
  pcbLot: Line(40),
  results: Results,
  notes: Line(600),
  decision: z.enum(SMT_INSPECT_DECISIONS).nullable(),
  inspector: Line(20),
  approver: Line(20),
  photos: z.array(z.object({ fileId: z.number().int(), caption: Line(60) })).max(SMT_INSPECTION_PHOTO_LIMITS.pcba),
});
export type AdminSmtPcbaInspectionBodyType = z.infer<typeof AdminSmtPcbaInspectionBody>;

export const AdminSmtBomInspectionBody = z.object({
  inspectedOn: DateText,
  customer: Line(60),
  orderNo: Line(40),
  product: Line(60),
  bomRev: Line(40),
  arrivedOn: DateText,
  rows: z
    .array(
      z.object({
        key: z.string().max(16),
        basis: z.string().max(400),
        received: Qty,
        photoNo: z.string().trim().regex(/^\d{0,2}$/, '사진 번호는 숫자 두 자리까지'),
        status: z.enum(SMT_INSPECT_ROW_STATUSES).nullable(),
      }),
    )
    .max(2000),
  results: Results,
  coc: AdminSmtBomCoc,
  notes: Line(2000),
  decision: z.enum(SMT_INSPECT_DECISIONS).nullable(),
  inspector: Line(20),
  approver: Line(20),
  photos: z.array(z.object({ fileId: z.number().int(), label: Line(60), lot: Line(60), arrival: Line(60) })).max(SMT_INSPECTION_PHOTO_LIMITS.bom),
});
export type AdminSmtBomInspectionBodyType = z.infer<typeof AdminSmtBomInspectionBody>;

/**
 * 못 하는 이유.
 *  NOT_FOUND      없는 의뢰 · 없는 사진
 *  NOT_AVAILABLE  결제 전 · 취소된 주문이거나 조립을 시키지 않은 의뢰 — 성적서가 없다
 *  NOT_READY      아직 그 단계가 아니다(PCBA = 조립 검사부터, BOM = 검수를 마친 뒤부터)
 *  ISSUED         발급한 성적서다 — [수정]으로 다시 연 뒤 고친다
 *  NOT_ISSUED     발급한 성적서가 아니다(다시 열 것이 없다)
 *  INVALID        발급할 수 없다 — 비었거나 서로 맞지 않는 칸이 있다(message 에 적는다)
 *  PHOTO_LIMIT    사진을 더 붙일 수 없다
 *  BAD_FILE       사진 파일이 아니거나 너무 크다
 */
export const SMT_INSPECTION_ERRORS = ['NOT_FOUND', 'NOT_AVAILABLE', 'NOT_READY', 'ISSUED', 'NOT_ISSUED', 'INVALID', 'PHOTO_LIMIT', 'BAD_FILE'] as const;
export type SmtInspectionError = (typeof SMT_INSPECTION_ERRORS)[number];
export const SMT_INSPECTION_ERROR_LABELS: Readonly<Record<SmtInspectionError, string>> = {
  NOT_FOUND: '찾을 수 없습니다',
  NOT_AVAILABLE: '결제된, 조립을 시킨 의뢰에만 검사성적서가 있습니다',
  NOT_READY: '아직 적을 단계가 아닙니다',
  ISSUED: '발급한 성적서입니다 — [수정]으로 다시 연 뒤 고쳐 주세요',
  NOT_ISSUED: '발급한 성적서가 아닙니다',
  INVALID: '비었거나 맞지 않는 칸이 있어 발급할 수 없습니다',
  PHOTO_LIMIT: '사진을 더 붙일 수 없습니다',
  BAD_FILE: '사진 파일(JPG · PNG · WEBP, 10MB 이하)만 올릴 수 있습니다',
};

// ── 발급 전 점검 — 양식이 인쇄 전에 보던 것과 같다. 화면과 서버가 같은 함수를 쓴다 ──────────────────

const isDate = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));
const blank = (text: string): boolean => text.trim() === '';
const missingOf = (entries: readonly (readonly [string, boolean])[]): string[] => {
  const names = entries.filter(([, empty]) => empty).map(([name]) => name);
  return names.length === 0 ? [] : [`비어 있는 칸: ${names.join(' · ')}`];
};

/** 검사 범위 — 검사 수량이 출고 수량과 같으면 전수, 적으면 표본. 둘 중 하나라도 없으면 null. */
export const smtInspectScope = (shipQty: number | null, inspectQty: number | null): 'all' | 'sample' | null =>
  shipQty === null || inspectQty === null || shipQty <= 0 || inspectQty <= 0 ? null : inspectQty >= shipQty ? 'all' : 'sample';
export const SMT_INSPECT_SCOPE_LABELS: Readonly<Record<'all' | 'sample', string>> = { all: '전수', sample: '표본' };

/** PCBA 검사성적서를 발급할 수 없는 까닭 — 없으면 빈 목록. */
export function smtPcbaInspectionProblems(sheet: AdminSmtPcbaSheetType): string[] {
  const out = missingOf([
    ['검사일', !isDate(sheet.inspectedOn)],
    ['고객사', blank(sheet.customer)],
    ['주문번호', blank(sheet.orderNo)],
    ['제품명', blank(sheet.product)],
    ['Rev. / LOT', blank(sheet.revLot)],
    ['출고 수량', sheet.shipQty === null || sheet.shipQty <= 0],
    ['검사 수량', sheet.inspectQty === null || sheet.inspectQty <= 0],
    ['검사면', sheet.side === null],
    ['PCB 성적서', sheet.pcbReport === null],
    ['외관검사 판정', sheet.results.some((result) => result === null)],
    ['특이사항(없으면 「없음」)', blank(sheet.notes)],
    ['종합 판정', sheet.decision === null],
    ['검사자', blank(sheet.inspector)],
    ['승인자', blank(sheet.approver)],
  ]);
  if (sheet.shipQty !== null && sheet.inspectQty !== null && sheet.inspectQty > sheet.shipQty) out.push('검사 수량이 출고 수량보다 많습니다');
  if (sheet.decision === 'pass') {
    if (sheet.pcbReport === 'missing') out.push('PCB 성적서가 미수령이면 「적합」으로 발급할 수 없습니다');
    if (sheet.results.some((result) => result === 'bad' || result === 'skipped')) out.push('이상 · 미검사 항목이 있으면 「적합」으로 발급할 수 없습니다');
    else if (sheet.results.every((result) => result !== null) && !sheet.results.includes('ok')) out.push('「양호」인 항목이 하나도 없으면 「적합」으로 발급할 수 없습니다');
  }
  if (sheet.photos.some((photo) => blank(photo.caption))) out.push('붙인 사진의 설명(촬영면 / 보드 번호 또는 부위)을 적어 주세요');
  return out;
}

const rowList = (rows: readonly AdminSmtBomInspectRowType[]): string => {
  const shown = rows.slice(0, 8).map((row) => String(row.no)).join(', ');
  return rows.length > 8 ? `No. ${shown} 외 ${String(rows.length - 8)}줄` : `No. ${shown}`;
};

/** BOM 자재 검사성적서를 발급할 수 없는 까닭 — 없으면 빈 목록. */
export function smtBomInspectionProblems(sheet: AdminSmtBomSheetType): string[] {
  const out = missingOf([
    ['검사일', !isDate(sheet.inspectedOn)],
    ['고객사', blank(sheet.customer)],
    ['주문번호', blank(sheet.orderNo)],
    ['제품명', blank(sheet.product)],
    ['BOM Rev.', blank(sheet.bomRev)],
    ['작업 세트', sheet.sets === null || sheet.sets <= 0],
    ['입고일', !isDate(sheet.arrivedOn)],
    ['자재 검사 판정', sheet.results.some((result, index) => result === null || (result === 'na' && SMT_BOM_INSPECT_ITEMS[index]?.na !== true))],
    ['자재 판정', sheet.decision === null],
    ['검사자', blank(sheet.inspector)],
    ['승인자', blank(sheet.approver)],
  ]);
  if (sheet.rows.length === 0) out.push('부품 줄이 없습니다');
  const unfilled = sheet.rows.filter((row) => row.received === null || row.status === null);
  if (unfilled.length > 0) out.push(`실입고 · 확인을 적지 않은 줄이 있습니다 (${rowList(unfilled)})`);
  if (sheet.decision === 'pass') {
    const failing = sheet.rows.filter((row) => row.received !== null && row.status !== null && ((row.leftQty ?? 0) < 0 || row.status !== 'ok'));
    if (failing.length > 0) out.push(`부족하거나 보류 · 이상인 줄이 있으면 「적합」으로 발급할 수 없습니다 (${rowList(failing)})`);
    if (sheet.results.some((result) => result === 'bad' || result === 'skipped')) out.push('이상 · 미검사 항목이 있으면 「적합」으로 발급할 수 없습니다');
  }
  if (sheet.photos.length === 0) out.push('입고사진을 한 장 이상 붙여 주세요');
  if (sheet.photos.some((photo) => blank(photo.label) || blank(photo.lot) || blank(photo.arrival))) {
    out.push('입고사진마다 No. / P/N · LOT / Date Code · 입고일 / 수량을 적어 주세요(LOT 가 없으면 「미표기」)');
  }
  const dangling = sheet.rows.filter((row) => row.photoNo !== '' && (Number(row.photoNo) < 1 || Number(row.photoNo) > sheet.photos.length));
  if (dangling.length > 0) out.push(`없는 사진 번호를 적은 줄이 있습니다 (${rowList(dangling)})`);
  if (sheet.coc.requested && sheet.coc.total < 1) out.push('CoC 요청 건수를 적어 주세요');
  if (sheet.coc.done > sheet.coc.total) out.push('CoC 대조 완료 건수가 요청 건수보다 많습니다');
  return out;
}

/** 성적서 번호를 보이는 글 — 고쳐 다시 발급했으면 개정 차수를 붙인다(QC-261220-0602-R1). 아직 없으면 빈 글자. */
export const smtInspectionDocNoText = (meta: Pick<AdminSmtInspectionMetaType, 'docNo' | 'revision'>): string =>
  meta.docNo === null ? '' : meta.revision > 0 ? `${meta.docNo}-R${String(meta.revision)}` : meta.docNo;
