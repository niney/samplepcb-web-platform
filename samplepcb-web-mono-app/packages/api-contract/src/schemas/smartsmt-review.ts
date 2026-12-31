import { z } from 'zod';
import { smartsmtQuoteSets } from './smartsmt-part-lines';
import { SMARTSMT_STENCIL_LINE } from './smartsmt-shop-order';

// SmartSMT 견적의 관리자 확정 — 항목별 가격 수정 (docs/SMARTSMT_INTEGRATION.md §9).
//
// 관리자는 SmartSMT 가 계산해 온 견적을 놓고 **항목(견적 줄 · 블록 · 부품 줄)의 금액**을 고친다. 총액은 고치지 않는다 —
// 항목에서 계산돼 나온다. 계산 순서는 SmartSMT 통합 견적서와 같다(2026-11-19 실제 견적 3건으로 맞춰 봄):
//
//   직접공정비  = 견적 줄(quote.lines) 금액의 합
//   간접비      = round(직접공정비 × 간접비율)
//   기업이윤    = round((직접공정비 + 간접비) × 기업이윤율)
//   SMT 공급가  = 직접공정비 + 간접비 + 기업이윤
//   공급가액    = SMT 공급가 + 이 주문에서 사는 블록(PCB · 부품 · 배송 …)의 금액
//   부가세      = round(공급가액 × 부가세율)        합계 = 공급가액 + 부가세
//
// 부품 줄(판 11 부터 오는 PARTS.detail.lines — 부품 하나에 한 줄)은 수량 · 단가를 고친다(§9.6):
//
//   부품 줄 금액 = round(수량 × 단가)                  (2026-12-01 실제 견적의 가격 있는 줄 전부와 맞음)
//   부품 금액    = 받은 부품 금액 + (고친 뒤 부품 줄의 합 − 받은 부품 줄의 합)
//
// 부품 금액을 직접 넣으면(blockAmounts.PARTS) 그 값이 부품 줄에서 계산한 값보다 앞선다.
//
// 요율은 견적서가 실어 온 값(header.controls)을 쓴다 — SmartSMT 가 요율을 바꾸면 다음 견적부터 그대로 반영된다.
// 서버와 화면이 같은 함수를 쓴다(화면은 입력하는 동안 미리 보여 주고, 저장할 때 서버가 다시 계산한다).

export const SMARTSMT_REVIEW_STATUSES = ['draft', 'confirmed'] as const;
export type SmartsmtReviewStatus = (typeof SMARTSMT_REVIEW_STATUSES)[number];
export const SMARTSMT_REVIEW_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '임시 저장',
  confirmed: '확정',
};

/** 부품 블록의 이름 — 부품 줄은 이 블록에만 있다. */
export const SMARTSMT_PARTS_BLOCK = 'PARTS';

/** 고친 금액 한 칸 — 0 이상의 정수(원). 미정으로 되돌리려면 그 키를 빼면 된다(SmartSMT 금액으로 돌아간다). */
const EditedAmount = z.number().int().min(0).max(1_000_000_000_000);

/** 부품 줄의 키 — 줄 번호(0부터). */
const PartLineKey = z.string().regex(/^(0|[1-9]\d{0,4})$/);

/** 부품 한 줄의 고친 값 — 수량(개)과 단가(원, 소수 가능). 비운 칸(null)은 SmartSMT 값 그대로. */
const EditedPartLine = z.object({
  qty: z.number().int().min(0).max(100_000_000).nullable().default(null),
  unitPrice: z.number().min(0).max(1_000_000_000).nullable().default(null),
});

export const AdminSmtReviewBody = z.object({
  /** 견적 줄의 금액 덮어쓰기 — 키는 lines[].code. 키가 없는 줄은 SmartSMT 금액 그대로. */
  lineAmounts: z.record(z.string().min(1).max(40), EditedAmount).default({}),
  /** 블록 금액 덮어쓰기 — 키는 blocks[].block(PCB · PARTS · SHIPPING …). */
  blockAmounts: z.record(z.string().min(1).max(40), EditedAmount).default({}),
  /** 부품 줄의 수량 · 단가 덮어쓰기 — 키는 PARTS.detail.lines 의 줄 번호(0부터). */
  partLines: z.record(PartLineKey, EditedPartLine).default({}),
  /** 고객 안내 글. */
  customerNote: z.string().max(2000).default(''),
  /** true = 확정(빈 금액이 하나도 없어야 한다), false = 임시 저장. */
  confirm: z.boolean().default(false),
});
export type AdminSmtReviewBodyType = z.infer<typeof AdminSmtReviewBody>;

export const SmartsmtSheetTotals = z.object({
  /** 금액이 정해진 견적 줄의 합(직접공정비). 빈 줄은 0 으로 센다. */
  directCost: z.number(),
  indirectCost: z.number(),
  profit: z.number(),
  /** 직접공정비 + 간접비 + 기업이윤. */
  smtSupplyPrice: z.number(),
  /** 이 주문에서 사는 블록 금액의 합. 빈 블록은 0 으로 센다. */
  blockSum: z.number(),
  supplyPrice: z.number(),
  vat: z.number(),
  total: z.number(),
  /** 금액이 비어 있는 견적 줄의 코드. */
  unknownLines: z.array(z.string()),
  /** 금액이 비어 있는 블록(이 주문에서 사는 것만). */
  unknownBlocks: z.array(z.string()),
  /** 빈 금액이 하나도 없는가 — 확정할 수 있다. */
  complete: z.boolean(),
  /** 계산에 쓴 요율(%). */
  rates: z.object({ indirect: z.number(), profit: z.number(), vat: z.number() }),
});
export type SmartsmtSheetTotalsType = z.infer<typeof SmartsmtSheetTotals>;

/** 저장된 확정(또는 임시 저장) 한 벌 — 견적 하나에 하나. */
export const AdminSmtReview = z.object({
  status: z.enum(SMARTSMT_REVIEW_STATUSES),
  lineAmounts: z.record(z.string(), z.number()),
  blockAmounts: z.record(z.string(), z.number()),
  partLines: z.record(z.string(), z.object({ qty: z.number().nullable(), unitPrice: z.number().nullable() })),
  customerNote: z.string(),
  /** 저장할 때 서버가 계산한 값. */
  totals: SmartsmtSheetTotals,
  updatedBy: z.string().nullable(),
  updatedAt: z.string(),
  confirmedAt: z.string().nullable(),
});
export type AdminSmtReviewType = z.infer<typeof AdminSmtReview>;

export const AdminSmtReviewResponse = z.object({
  result: z.literal(true),
  data: z.object({ review: AdminSmtReview.nullable() }),
});
export type AdminSmtReviewResponseType = z.infer<typeof AdminSmtReviewResponse>;

// ── 계산 ────────────────────────────────────────────────────────────────────────────────

/** 부품 한 줄(PARTS.detail.lines[]) — 계산에 쓰는 값만. */
export interface SmartsmtPartLine {
  /** 줄 번호(0부터) — 고친 값의 키. 보관한 견적서는 바뀌지 않으므로 견적 하나 안에서는 변하지 않는다. */
  key: string;
  qty: number | null;
  /** 단가(원). 소수일 수 있다. null = 가격 없음. */
  unitPrice: number | null;
  /** SmartSMT 가 낸 금액. null = 가격 없음. */
  amount: number | null;
  /** 구매에서 뺀 줄(match EXCLUDED — PCB 자체처럼 살 것이 아닌 줄). 금액이 비어 있어도 "가격 없는 부품"으로 세지 않는다. */
  excluded?: true;
}

export interface SmartsmtPartLineEdit {
  qty: number | null;
  unitPrice: number | null;
}

export interface SmartsmtSheetInput {
  lines: readonly { code: string; amount: number | null }[];
  blocks: readonly { block: string; included: boolean; amount: number | null }[];
  /** 부품 줄 — 부품을 이 주문에서 살 때만. 판 11 보다 앞선 견적서에는 없다(빈 목록). */
  partLines: readonly SmartsmtPartLine[];
  /** 요율(%) — 10 = 10%. */
  rates: { indirect: number; profit: number; vat: number };
}

export interface SmartsmtSheetEdits {
  lineAmounts: Readonly<Record<string, number>>;
  blockAmounts: Readonly<Record<string, number>>;
  partLines: Readonly<Record<string, SmartsmtPartLineEdit>>;
}

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): Json => (isJson(value) ? value : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
const asAmount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const asRate = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;

/**
 * 견적서(envelope)에서 계산에 필요한 값만 읽는다. 견적서는 바깥 JSON 이라 칸이 없어도 죽지 않게 읽는다 —
 * 줄 · 블록 · 부품 줄이 없으면 빈 목록, 간접비율 · 이윤율이 없으면 0, 부가세율이 없으면 10.
 */
export function readSmartsmtSheetInput(envelope: unknown): SmartsmtSheetInput {
  const root = asRecord(envelope);
  const quote = asRecord(root.quote);
  const controls = asRecord(asRecord(root.header).controls);
  const blocks = asList(asRecord(quote.integrated).blocks);
  const parts = blocks.find((entry) => isJson(entry) && entry.block === SMARTSMT_PARTS_BLOCK && entry.included === true);
  return {
    lines: asList(quote.lines).flatMap((entry) => {
      const line = asRecord(entry);
      return typeof line.code === 'string' && line.code !== '' ? [{ code: line.code, amount: asAmount(line.amount) }] : [];
    }),
    blocks: blocks.flatMap((entry) => {
      const block = asRecord(entry);
      return typeof block.block === 'string' && block.block !== ''
        ? [{ block: block.block, included: block.included === true, amount: asAmount(block.amount) }]
        : [];
    }),
    partLines: asList(asRecord(asRecord(parts).detail).lines).flatMap((entry, index) =>
      isJson(entry)
        ? [{
            key: String(index),
            qty: asAmount(entry.qty),
            unitPrice: asAmount(entry.unit_price),
            amount: asAmount(entry.amount),
            ...(entry.match === 'EXCLUDED' ? { excluded: true as const } : {}),
          }]
        : [],
    ),
    rates: {
      indirect: asRate(controls['markup.indirect_cost_rate'], 0),
      profit: asRate(controls['markup.profit_rate'], 0),
      vat: asRate(controls['policy.vat_rate'], 10),
    },
  };
}

const isPartLineEdited = (edit: SmartsmtPartLineEdit | undefined): edit is SmartsmtPartLineEdit =>
  edit !== undefined && (edit.qty !== null || edit.unitPrice !== null);

/** 보관해 둔 부품 줄 고침(JSON)을 읽는다 — 모양이 다른 값은 버린다. 없으면(옛 행) 빈 객체. */
export function readSmartsmtPartLineEdits(value: unknown): Record<string, SmartsmtPartLineEdit> {
  return Object.fromEntries(
    Object.entries(asRecord(value)).flatMap(([key, entry]): [string, SmartsmtPartLineEdit][] => {
      const edit = { qty: asAmount(asRecord(entry).qty), unitPrice: asAmount(asRecord(entry).unitPrice) };
      return isPartLineEdited(edit) ? [[key, edit]] : [];
    }),
  );
}

/** 고친 금액 중 이 견적에 실제로 있는 항목만 남긴다(없는 코드 · 사지 않는 블록 · 없는 부품 줄 · 빈 고침은 버린다). */
export function pickSmartsmtSheetEdits(input: SmartsmtSheetInput, edits: SmartsmtSheetEdits): SmartsmtSheetEdits {
  const lineCodes = new Set(input.lines.map((line) => line.code));
  const blockNames = new Set(input.blocks.filter((block) => block.included).map((block) => block.block));
  const partKeys = new Set(input.partLines.map((line) => line.key));
  return {
    lineAmounts: Object.fromEntries(Object.entries(edits.lineAmounts).filter(([code]) => lineCodes.has(code))),
    blockAmounts: Object.fromEntries(Object.entries(edits.blockAmounts).filter(([name]) => blockNames.has(name))),
    partLines: Object.fromEntries(
      Object.entries(edits.partLines).filter(([key, edit]) => partKeys.has(key) && isPartLineEdited(edit)),
    ),
  };
}

/**
 * 부품 한 줄에 지금 적용되는 금액. 고치지 않았으면 SmartSMT 금액 그대로(가격 없는 줄은 null).
 * 고쳤으면 round(수량 × 단가) — 수량 0 은 0원, 수량을 바꿨는데 단가가 어디에도 없으면 가격 없음(null).
 */
export function smartsmtPartLineAmount(line: SmartsmtPartLine, edit: SmartsmtPartLineEdit | undefined): number | null {
  if (!isPartLineEdited(edit)) return line.amount;
  const qty = edit.qty ?? line.qty;
  const unitPrice = edit.unitPrice ?? line.unitPrice;
  if (qty === null) return line.amount;
  if (qty === 0) return 0;
  if (unitPrice === null) return qty === line.qty ? line.amount : null;
  return Math.round(qty * unitPrice);
}

export interface SmartsmtPartsSum {
  /** 줄마다 지금 적용되는 금액 — 키는 줄 번호. 가격 없는 줄은 null. */
  amounts: Readonly<Record<string, number | null>>;
  /** 받은 부품 줄 금액의 합(가격 없는 줄은 0). */
  originalSum: number;
  /** 고친 값을 넣은 부품 줄 금액의 합. */
  sum: number;
  /** 고친 줄 수. */
  editedCount: number;
  /** 가격이 없는 줄 수(고친 값을 넣은 뒤). 부품 금액에 들어 있지 않다. 구매에서 뺀 줄은 세지 않는다. */
  unpricedCount: number;
  /**
   * 부품 줄에서 계산한 부품 금액 — 받은 부품 금액에 줄의 차액을 더한 값(관리비 · 부품 배송비처럼 줄에 없는 금액은 그대로 남는다).
   * 고친 줄이 없으면 받은 부품 금액 그대로(미정이면 null). 직접 넣은 부품 금액(blockAmounts.PARTS)은 여기에 들지 않는다.
   */
  blockAmount: number | null;
}

/** 부품 줄을 합친다. 순수 함수. */
export function computeSmartsmtParts(input: SmartsmtSheetInput, edits: SmartsmtSheetEdits): SmartsmtPartsSum {
  const amounts: Record<string, number | null> = {};
  let originalSum = 0;
  let sum = 0;
  let editedCount = 0;
  let unpricedCount = 0;
  for (const line of input.partLines) {
    const edit = edits.partLines[line.key];
    const amount = smartsmtPartLineAmount(line, edit);
    amounts[line.key] = amount;
    originalSum += line.amount ?? 0;
    sum += amount ?? 0;
    if (isPartLineEdited(edit)) editedCount += 1;
    if (amount === null && line.excluded !== true) unpricedCount += 1;
  }
  const received =
    input.blocks.find((block) => block.block === SMARTSMT_PARTS_BLOCK && block.included)?.amount ?? null;
  return {
    amounts,
    originalSum,
    sum,
    editedCount,
    unpricedCount,
    blockAmount: editedCount === 0 ? received : Math.max(0, (received ?? originalSum) + sum - originalSum),
  };
}

/** 항목 금액에서 합계를 낸다. 고친 금액이 있으면 그 값, 없으면 SmartSMT 금액. 순수 함수. */
export function computeSmartsmtSheet(input: SmartsmtSheetInput, edits: SmartsmtSheetEdits): SmartsmtSheetTotalsType {
  const unknownLines: string[] = [];
  let directCost = 0;
  for (const line of input.lines) {
    const amount = edits.lineAmounts[line.code] ?? line.amount;
    if (amount === null) unknownLines.push(line.code);
    else directCost += amount;
  }
  const parts = computeSmartsmtParts(input, edits);
  const unknownBlocks: string[] = [];
  let blockSum = 0;
  for (const block of input.blocks) {
    if (!block.included) continue;
    const amount =
      edits.blockAmounts[block.block] ?? (block.block === SMARTSMT_PARTS_BLOCK ? parts.blockAmount : block.amount);
    if (amount === null) unknownBlocks.push(block.block);
    else blockSum += amount;
  }
  const indirectCost = Math.round((directCost * input.rates.indirect) / 100);
  const profit = Math.round(((directCost + indirectCost) * input.rates.profit) / 100);
  const smtSupplyPrice = directCost + indirectCost + profit;
  const supplyPrice = smtSupplyPrice + blockSum;
  const vat = Math.round((supplyPrice * input.rates.vat) / 100);
  return {
    directCost,
    indirectCost,
    profit,
    smtSupplyPrice,
    blockSum,
    supplyPrice,
    vat,
    total: supplyPrice + vat,
    unknownLines,
    unknownBlocks,
    complete: unknownLines.length === 0 && unknownBlocks.length === 0,
    rates: { ...input.rates },
  };
}

// ── 트랙이 정하는 블록 (docs/SMARTSMT_INTEGRATION.md §13.8) ─────────────────────────────────
// SMT 의뢰의 PCB · 부품은 그 트랙(PCB 견적요청 · 스마트 BOM 견적관리)에서 값을 정한다. 견적서의 그 블록 금액은 트랙의 확정가다 —
// 화면에서 직접 고치지 않는다. 확정 전이면 그 블록은 "금액 없음"이다(SmartSMT 가 낸 자동 금액으로 대신하지 않는다).

/** 블록 이름(PCB · PARTS) → 트랙의 확정 공급가(원). null = 그 트랙에서 아직 확정 전. 키가 없는 블록은 트랙이 정하지 않는다. */
export type SmartsmtTrackAmounts = Readonly<Record<string, number | null>>;

/**
 * 견적 줄 코드(STN-01) → 트랙의 확정 공급가(원). 블록과 달리 **확정된 줄만** 싣는다 — 확정 전이면 SmartSMT 금액(또는 담당자가
 * 고친 값) 그대로 견적을 보낼 수 있다(§19).
 */
export type SmartsmtTrackLineAmounts = Readonly<Record<string, number>>;

/**
 * 트랙이 정하는 블록 · 줄을 계산에 끼운다 — 그 블록의 직접 고친 값 · 부품 줄 고침, 그 줄의 고친 값은 버리고 트랙의 값만 쓴다. 순수 함수.
 * 견적서에 없는 블록 · 줄은 건드리지 않는다.
 */
export function applySmartsmtTrackAmounts(
  input: SmartsmtSheetInput,
  received: SmartsmtSheetEdits,
  tracked: SmartsmtTrackAmounts,
  trackedLines: SmartsmtTrackLineAmounts = {},
): { input: SmartsmtSheetInput; edits: SmartsmtSheetEdits } {
  const lines = Object.entries(trackedLines).filter(([code]) => input.lines.some((line) => line.code === code));
  const edits: SmartsmtSheetEdits =
    lines.length === 0 ? received : { ...received, lineAmounts: { ...received.lineAmounts, ...Object.fromEntries(lines) } };
  const names = new Set(Object.keys(tracked).filter((name) => input.blocks.some((block) => block.block === name && block.included)));
  if (names.size === 0) return { input, edits };
  const blockAmounts: Record<string, number> = Object.fromEntries(Object.entries(edits.blockAmounts).filter(([name]) => !names.has(name)));
  for (const name of names) {
    const amount = tracked[name];
    if (amount !== null && amount !== undefined) blockAmounts[name] = amount;
  }
  return {
    input: { ...input, blocks: input.blocks.map((block) => (names.has(block.block) ? { ...block, amount: tracked[block.block] ?? null } : block)) },
    edits: { ...edits, blockAmounts, partLines: names.has(SMARTSMT_PARTS_BLOCK) ? {} : edits.partLines },
  };
}

// ── 추가 작업 · 검사 줄 ──────────────────────────────────────────────────────────────────
//
// smteyes 「추가 작업 · 검사」 카드의 체크가 켜고 끄는 견적 줄(docs/SMARTSMT_INTEGRATION.md §12.19, 2026-12-04 실측):
//   켠 줄  금액 = 수량 × 단가 × 세트 수, 식 "1회/EA × 3,000원 × 6 EA"        끈 줄  0원, 식 "선택 안 함"(단가는 실려 온다)
//   질소 리플로우(SMT-M03)  MAX(세트 수 × reflow.nitrogen_per_ea, reflow.nitrogen_minimum)
//   지그 제작비(JIG-01)     tooling.fixture_unit_price × 1 SET          세척(POST-05)  요율이 없다 — 금액을 사람이 넣는다
// 관리자는 이 줄을 금액으로 켜고 끈다(lineAmounts): 0 보다 크면 켠 것, 0 이면 끈 것. 화면과 확정 견적서가 같은 식을 쓴다.

/** 끈 줄의 식. */
export const SMARTSMT_LINE_OFF_FORMULA = '선택 안 함';
/** 담당자가 금액을 정한 줄의 식 — 견적서의 식(수량 × 단가)이 그 금액을 설명하지 않을 때. */
export const SMARTSMT_EDITED_FORMULA = '담당자 확정 금액';

/** 켜고 끄는 추가 작업 · 검사 줄의 코드. 육안 검사(QA-00)는 0원이라 금액으로 가를 수 없어 뺀다. */
export const SMARTSMT_ADDON_LINE_CODES: readonly string[] = [
  'QA-SPI', 'QA-01', 'QA-02', 'QA-03', 'QA-04',
  'ASSY-01', 'ASSY-02',
  'POST-02', 'POST-03', 'POST-04', 'POST-05',
  'PACK-01', 'PACK-02',
  'SMT-M03', 'JIG-01',
];
const NITROGEN_LINE = 'SMT-M03';
const FIXTURE_LINE = 'JIG-01';

const wonText = (value: number): string => value.toLocaleString('ko-KR');
const fixtureFormula = (unit: number): string => `1SET × ${wonText(unit)}원 × 1회`;

export interface SmartsmtAddonDefault {
  amount: number;
  formula: string;
}

/**
 * 추가 작업 줄을 켰을 때 SmartSMT 가 내는 금액과 식 — 견적서에 실려 온 단가 · 요율로 낸다.
 * 줄이 없거나 요율이 없으면(세척, 요율 표가 없는 옛 견적서) null — 금액을 담당자가 넣는다.
 */
export function smartsmtAddonDefault(envelope: unknown, code: string): SmartsmtAddonDefault | null {
  const root = asRecord(envelope);
  const header = asRecord(root.header);
  const rates = asRecord(header.rates);
  const line = asList(asRecord(root.quote).lines).map(asRecord).find((entry) => entry.code === code);
  if (line === undefined) return null;

  if (code === FIXTURE_LINE) {
    const unit = asAmount(rates['tooling.fixture_unit_price']) ?? asAmount(line.unit_price);
    return unit === null || unit <= 0 ? null : { amount: Math.round(unit), formula: fixtureFormula(unit) };
  }
  const sets = smartsmtQuoteSets(root);
  if (sets === null) return null;
  if (code === NITROGEN_LINE) {
    const perEa = asAmount(rates['reflow.nitrogen_per_ea']);
    if (perEa === null || perEa <= 0) return null;
    const minimum = asAmount(asRecord(header.controls)['reflow.nitrogen_minimum']) ?? 0;
    const formula =
      minimum > 0
        ? `MAX(${String(sets)} EA × ${wonText(perEa)}원, 최소 ${wonText(minimum)}원)`
        : `${String(sets)} EA × ${wonText(perEa)}원`;
    return { amount: Math.max(Math.round(sets * perEa), minimum), formula };
  }
  const unit = asAmount(line.unit_price) ?? (typeof line.rate_key === 'string' ? asAmount(rates[line.rate_key]) : null);
  if (unit === null || unit <= 0) return null;
  const count = asAmount(line.count);
  const times = count !== null && count > 0 ? count : 1;
  const unitName = typeof line.count_unit === 'string' ? line.count_unit : '';
  return {
    amount: Math.round(times * unit * sets),
    formula: `${String(times)}${unitName} × ${wonText(unit)}원 × ${String(sets)} EA`,
  };
}

/** 담당자가 추가 작업 줄에 넣은 금액의 식 — 0 이면 끈 줄, 지그는 1 SET 이라 그 금액이 단가다, SmartSMT 의 금액과 같으면 그 식. 화면과 확정 견적서가 함께 쓴다. */
export function smartsmtAddonFormula(code: string, amount: number, fallback: SmartsmtAddonDefault | null): string {
  if (amount === 0) return SMARTSMT_LINE_OFF_FORMULA;
  if (code === FIXTURE_LINE) return fixtureFormula(amount);
  return fallback !== null && fallback.amount === amount ? fallback.formula : SMARTSMT_EDITED_FORMULA;
}

/** 담당자가 금액을 고친 추가 작업 줄의 식 · 단가 · 수량을 금액에 맞춘다(켠 줄에 "선택 안 함"이 남지 않게). */
function applyAddonChoice(line: Json, code: string, amount: number, fallback: SmartsmtAddonDefault | null): void {
  line.formula = smartsmtAddonFormula(code, amount, fallback);
  if (amount === 0) return;
  // 지그는 안 만들 때 0 SET 으로 온다 — 켜면 1 SET.
  if (asAmount(line.count) === 0) line.count = 1;
  if (code === FIXTURE_LINE) line.unit_price = amount;
  else if (line.formula === SMARTSMT_EDITED_FORMULA) line.unit_price = null;
}

/** 세트 · 1회로 세는 줄의 basis — 금액이 수량 × 단가 그대로라, 고친 금액을 수량으로 나눠 단가를 다시 말할 수 있다. */
const WHOLE_BASES: ReadonlySet<unknown> = new Set(['PER_SET', 'FIXED']);

/**
 * 담당자가 금액을 고친 견적 줄의 단가 · 식을 그 금액에 맞춘다(§30) — 고객이 보는 줄에서 "120,000원 × 1 SET"과 127,000원이 어긋나지 않게.
 *   · 추가 작업 · 검사 줄   켠 금액의 식(applyAddonChoice)
 *   · 세트 · 1회로 세는 줄  수량으로 나누어떨어지면 그 단가로 — 받은 식에서 단가 글자만 바꾼다("99,000원 × 2 SET")
 *   · 그 밖의 줄            식은 "담당자 확정 금액", 단가는 비운다 — 점 · 핀 단가를 억지로 만들지 않는다. "미입력" 같은 받은 글도 지워진다
 * PCBA 당 금액은 다시 나누고, 크기별 내역(breakdown)은 합이 금액과 달라져 비운다. 금액 칸은 부르는 쪽이 적는다.
 * 확정 견적서(applySmartsmtReview)와 관리자 반영본(applySmartsmtDraft)이 함께 쓴다 — 담당자가 보는 것과 고객이 보는 것이 같다.
 */
function explainEditedLine(line: Json, amount: number, envelope: unknown, sets: number | null): void {
  const received = asAmount(line.amount);
  if (typeof line.code === 'string' && SMARTSMT_ADDON_LINE_CODES.includes(line.code)) {
    applyAddonChoice(line, line.code, amount, smartsmtAddonDefault(envelope, line.code));
  } else {
    const unit = asAmount(line.unit_price);
    const count = asAmount(line.count);
    const told = unit === null ? '' : `${wonText(unit)}원`;
    const pieces = told === '' || typeof line.formula !== 'string' ? [] : line.formula.split(told);
    if (
      WHOLE_BASES.has(line.basis) && unit !== null && count !== null && count > 0 && received === unit * count &&
      amount > 0 && amount % count === 0 && pieces.length === 2
    ) {
      line.unit_price = amount / count;
      line.formula = pieces.join(`${wonText(amount / count)}원`);
    } else {
      line.unit_price = null;
      line.formula = SMARTSMT_EDITED_FORMULA;
    }
  }
  if (typeof line.per_pcba_amount === 'number' && sets !== null) line.per_pcba_amount = Math.round((amount / sets) * 100) / 100;
  if (Array.isArray(line.breakdown) && line.breakdown.length > 0) line.breakdown = [];
}

// ── 확정 금액을 견적서에 채우기 ───────────────────────────────────────────────────────────

/**
 * 담당자가 고른 부품 — 그 의뢰의 부품 파트(BOM 견적)의 지금 선택(docs/SMARTSMT_INTEGRATION.md §14.2).
 * 견적서 부품 줄의 `row_idx`(= BOM 견적의 줄 차례, 견적서 버전 "15"~)로 잇는다.
 */
export const SmartsmtPartSelection = z.object({
  rowIdx: z.number(),
  /** 고른 부품의 품번. 고른 것이 없으면 빈 글자. */
  mpn: z.string(),
  /** 제조사. 모르면 빈 글자. */
  manufacturer: z.string(),
  /** 판매처. 고른 판매처가 없으면 null. */
  supplier: z.string().nullable(),
  supplierSku: z.string().nullable(),
  /** 고른 부품의 품명 · 규격 — 견적서 부품 줄의 표기 그대로(품번 · "제조사 / 설명"). 부품이 바뀐 줄에만 쓴다. 품명이 빈 글자면 줄의 글을 그대로 둔다. */
  name: z.string().default(''),
  spec: z.string().default(''),
});
export type SmartsmtPartSelectionType = z.infer<typeof SmartsmtPartSelection>;

/**
 * 부품 진행 건이 지금 사는 것 — 부품 금액이 그 진행 건의 확정가일 때, 확정 견적서의 부품 줄을 여기에 맞춘다(§29.4).
 * 맞추지 않으면 고객에게 가는 견적서의 부품 금액과 줄 합계가 어긋난다.
 */
export const SmartsmtPartsPurchase = z.object({
  /** 진행 건의 세트 수(예비 포함). */
  sets: z.number(),
  itemsTotal: z.number(),
  shippingFee: z.number(),
  managementFee: z.number(),
  /** 사는 부품 가운데 가격이 없는 것의 수 — 견적서의 uncosted_count. 견적서 줄로 센 uncosted_line_count 와 다르다(구매에서 뺀 줄은 여기 없다). */
  uncostedCount: z.number(),
  /** 견적서에 없는데 사는 부품 — 담당자가 진행 건에 더했다. 고객에게 가는 줄에는 보이지 않는다. */
  added: z.object({ count: z.number(), amount: z.number() }),
  /**
   * 견적서 줄마다의 지금 값. bought false = 진행 건에서 사지 않는 줄 — 받은 견적서에 값이 있었으면 가격을 비운다(미실장 · 고객 제공은 그대로).
   * 사는 줄인데 고른 구매 조건이 없으면 unitPrice · amount 가 null 이다(가격 없는 부품).
   */
  lines: z.array(z.object({ rowIdx: z.number(), bought: z.boolean(), qty: z.number(), unitPrice: z.number().nullable(), amount: z.number().nullable() })),
});
export type SmartsmtPartsPurchaseType = z.infer<typeof SmartsmtPartsPurchase>;

/** 부품 진행 건에서 확정 견적서에 실을 것 — 서버가 확정할 때 쓰고, 관리자 화면의 반영본(applySmartsmtDraft)이 같은 값으로 미리 보인다. */
export const SmartsmtPartsCase = z.object({
  /** 줄마다 지금 고른 부품. 진행 건이 없거나 이 견적의 것이 아니면 빈 목록. */
  selections: z.array(SmartsmtPartSelection),
  /** 줄마다 지금 사는 값 — 부품 금액이 그 진행 건의 확정가가 아니면 null(줄은 받은 값 그대로). */
  purchase: SmartsmtPartsPurchase.nullable(),
});
export type SmartsmtPartsCaseType = z.infer<typeof SmartsmtPartsCase>;

export interface SmartsmtPartsGap {
  /** 부품 금액 − 고객이 보는 내역(줄 합계 + 운송료 + 관리비). */
  amount: number;
  addedCount: number;
  addedAmount: number;
}

/**
 * 순수 — 고객에게 가는 견적서의 부품 금액이 그 내역과 다른가(§29.5 · §29.6). **보낼 견적서 자체**(확정 견적서, 화면에서는 반영본)를 놓고 센다 —
 * 어떤 까닭으로든 줄이 금액을 설명하지 못하면 걸린다: 담당자가 진행 건에 부품을 더했다(고객의 줄에는 없다) · 총액을 다르게 적었다 ·
 * 부품 금액을 직접 넣었다. 다르면 고객 안내 글을 적어야 확정된다. 같으면 null.
 * 부품을 사지 않는 견적 · 금액이 아직 없는 견적 · 부품 줄이 없는 견적(판 9)은 묻지 않는다. 받은 견적서는 이 차이가 없다(12-24 서버 113건 모두 0).
 */
export function smartsmtPartsGap(envelope: unknown, added: SmartsmtPartsPurchaseType['added'] | null | undefined = null): SmartsmtPartsGap | null {
  const blocks = asList(asRecord(asRecord(asRecord(envelope).quote).integrated).blocks);
  const block = asRecord(blocks.find((entry) => isJson(entry) && entry.block === SMARTSMT_PARTS_BLOCK && entry.included === true));
  const total = asAmount(block.amount);
  const detail = asRecord(block.detail);
  const lines = asList(detail.lines).filter(isJson);
  if (total === null || lines.length === 0) return null;
  const shown =
    lines.reduce((sum, line) => sum + (asAmount(line.amount) ?? 0), 0) + (asAmount(detail.shipping_fee_krw) ?? 0) + (asAmount(detail.management_fee_krw) ?? 0);
  const amount = Math.round(total - shown);
  return amount === 0 ? null : { amount, addedCount: added?.count ?? 0, addedAmount: added?.amount ?? 0 };
}

/** 그 차이의 안내 — 서버(409)와 화면이 같은 글을 쓴다. */
export const smartsmtPartsGapText = (gap: SmartsmtPartsGap): string => {
  const won = (value: number): string => `${Math.abs(value).toLocaleString('ko-KR')}원`;
  const added = gap.addedCount === 0 ? '' : `(진행 건에 더한 부품 ${String(gap.addedCount)}종 ${won(gap.addedAmount)}은 고객의 부품 줄에 보이지 않습니다) `;
  return `부품 금액이 고객에게 보이는 줄 합계보다 ${won(gap.amount)} ${gap.amount > 0 ? '많습니다' : '적습니다'} ${added}— 고객 안내 글에 까닭을 적어야 확정할 수 있습니다`;
};

/** 담당자가 직접 고친 칸 하나 — 확정 견적서 맨 위 `staff_edits` 의 한 줄(§14.1). */
export interface SmartsmtStaffEdit {
  /** 칸 경로 — 목록 안의 줄은 `[칸=값]` 으로 고른다(예: `quote.lines[code=POST-01].amount`). */
  path: string;
  /** 그 칸에 붙인 담당자 메모. 지금은 칸마다 메모를 받지 않는다 — 언제나 null(전체 안내 글은 customer_note). */
  note: string | null;
}

/**
 * 담당자가 고친 PCB 사양 한 칸(docs/SMARTSMT_INTEGRATION.md §27.3) — 그 의뢰의 PCB 진행 건에서 고친 값을 smteyes 의 칸 이름 · 값으로 옮긴 것.
 * 칸 이름은 견적서의 `header.user_edits.pcb_spec_inputs` 와 같다. 값은 글자(64자 이하) 또는 수만 — SmartSMT 는 모르는 칸이나 꼴이 틀린 값이
 * 하나라도 있으면 그 의뢰의 담당자 값 전체를 버린다. 옮기고 거르는 일은 서버(lib/smartsmt-pcb-spec.ts)가 한다.
 */
export const SmartsmtPcbSpecEdit = z.object({
  key: z.string(),
  value: z.union([z.string(), z.number()]),
  /** 고객이 보낸 값. 오지 않은 칸이면 null. */
  received: z.union([z.string(), z.number()]).nullable(),
});
export type SmartsmtPcbSpecEditType = z.infer<typeof SmartsmtPcbSpecEdit>;

export interface SmartsmtReviewToApply extends SmartsmtSheetEdits {
  customerNote: string;
  /** 확정한 시각(ISO 8601). */
  reviewedAt: string;
  /** 담당자가 바꾼 부품(부품 파트의 지금 선택). 주지 않으면 부품 줄의 품번 · 제조사 · 판매처는 받은 값 그대로다. */
  partSelections?: readonly SmartsmtPartSelectionType[];
  /** 부품 진행 건이 지금 사는 것 — 부품 금액이 그 진행 건의 확정가일 때만 준다. 주지 않으면 줄의 수량 · 단가 · 금액은 받은 값(과 부품 줄 고침)이다. */
  partsPurchase?: SmartsmtPartsPurchaseType | null;
  /** 담당자가 고친 PCB 사양(PCB 진행 건의 지금 사양). 주지 않으면 사양은 받은 값 그대로다. */
  pcbSpec?: readonly SmartsmtPcbSpecEditType[];
}

const PCB_SPEC_PATH = 'header.user_edits.pcb_spec_inputs';

/**
 * 고친 PCB 사양을 견적서(사본)의 `header.user_edits.pcb_spec_inputs` 에 적고 그 위 칸(user_edits)을 준다. 고친 것이 없으면 null.
 * 두께는 글자 칸(pcbThickness)만 고친 칸이다 — 숫자 칸(thickness)은 따라 바뀐 값이라 함께 맞추되 고친 칸으로 세지 않는다(SmartSMT 도 그렇게 맞춘다).
 */
function writePcbSpec(root: Json, edits: readonly SmartsmtPcbSpecEditType[]): Json | null {
  if (edits.length === 0) return null;
  const header = isJson(root.header) ? root.header : {};
  root.header = header;
  const userEdits = isJson(header.user_edits) ? header.user_edits : {};
  header.user_edits = userEdits;
  const spec = isJson(userEdits.pcb_spec_inputs) ? userEdits.pcb_spec_inputs : {};
  userEdits.pcb_spec_inputs = spec;
  for (const { key, value } of edits) {
    spec[key] = value;
    if (key === 'pcbThickness' && Number.isFinite(Number(value))) spec.thickness = Number(value);
  }
  return userEdits;
}

const PARTS_LINES_PATH = `quote.integrated.blocks[block=${SMARTSMT_PARTS_BLOCK}].detail.lines`;

/**
 * 부품 블록(사본)의 줄을 부품 진행 건이 지금 사는 값으로 적는다(§29.4). 고친 칸의 경로와, 값이 바뀐 줄(받은 금액)을 준다.
 * 값이 같은 줄은 받은 숫자를 그대로 둔다 — 견적서의 줄 금액은 원 단위로 끊은 값이라 소수까지 같지 않다.
 * 바꾼 줄은 원 단위로 끊되, 끊으면서 생긴 몇 원의 차이는 오차가 큰 줄부터 1원씩 나눈다 — 줄 합계가 진행 건의 부품값과 같아진다.
 * 바꾼 줄만으로 모자라면 그대로인 줄에서도 나눈다. 0원인 줄은 그대로 둔다.
 */
function writePartsPurchase(block: Json, purchase: SmartsmtPartsPurchaseType): { paths: string[]; changed: { line: Json; received: number | null }[] } {
  const detail = isJson(block.detail) ? block.detail : null;
  if (detail === null || !Array.isArray(detail.lines)) return { paths: [], changed: [] };
  const paths: string[] = [];
  const changed: { line: Json; received: number | null }[] = [];
  // 다른 세트 수로 계산돼 온 견적서 — 줄이 모두 달라지지만 담당자가 고친 것이 아니라 세트 수를 따라 바뀐 값이다.
  const sourceQty = asAmount(block.source_qty);
  const resized = isJson(detail.qty_mismatch) || (sourceQty !== null && sourceQty !== purchase.sets);
  const buying = new Map(purchase.lines.map((line) => [line.rowIdx, line]));
  const uncosted: Json[] = [];
  const priced: { line: Json; amount: number; error: number; kept: boolean }[] = [];
  for (const line of detail.lines as unknown[]) {
    if (!isJson(line)) continue;
    const mine = typeof line.row_idx === 'number' ? buying.get(line.row_idx) : undefined;
    const received = { qty: asAmount(line.qty), unitPrice: asAmount(line.unit_price), amount: asAmount(line.amount) };
    const now =
      mine === undefined
        ? null
        : mine.bought
          ? { qty: mine.qty, unitPrice: mine.unitPrice, amount: mine.amount }
          : line.supply !== 'CUSTOMER' && (received.amount ?? 0) > 0
            ? { qty: received.qty, unitPrice: null, amount: null }
            : null;
    if (now !== null) {
      const at = `${PARTS_LINES_PATH}[row_idx=${String(line.row_idx)}]`;
      if (now.qty !== received.qty) {
        line.qty = now.qty;
        if (!resized) paths.push(`${at}.qty`);
      }
      const samePrice =
        now.unitPrice === null || received.unitPrice === null
          ? now.unitPrice === received.unitPrice
          : Math.abs(now.unitPrice - received.unitPrice) < 0.0001;
      if (!samePrice) {
        line.unit_price = now.unitPrice;
        if (!resized) paths.push(`${at}.unit_price`);
      }
      const sameLine = samePrice && now.qty === received.qty;
      const kept = sameLine && now.amount !== null && received.amount !== null && Math.abs(now.amount - received.amount) < 1;
      const amount = now.amount === null ? null : kept ? received.amount : Math.round(now.amount);
      line.amount = amount;
      if (now.amount !== null && amount !== null) priced.push({ line, amount, error: now.amount - amount, kept });
      if (!sameLine || amount !== received.amount) changed.push({ line, received: received.amount });
    }
    if (asAmount(line.amount) === null) uncosted.push(line);
  }
  // 맞출 합 — 이 줄들의 끊기 전 합을 원으로 끊은 값. 진행 건의 부품값(더한 부품은 빼고)이 거기서 1원 안이면 그 값이다(끊는 순서로 생긴 1원).
  const exact = priced.reduce((sum, { amount, error }) => sum + amount + error, 0);
  const told = purchase.itemsTotal - purchase.added.amount;
  const short = (Math.abs(told - exact) < 1 ? told : Math.round(exact)) - priced.reduce((sum, { amount }) => sum + amount, 0);
  const step = Math.sign(short);
  // 끊으면서 그 방향으로 어긋난 줄부터(그래야 1원을 옮겨도 원래 값에서 1원 안이다), 그 안에서는 바꾼 줄부터. 0원인 줄은 건드리지 않고, 0원으로 만들지도 않는다.
  const towards = (row: { error: number }): number => (row.error * step > 0 ? 0 : 1);
  const movable = priced.filter(({ amount }) => (step < 0 ? amount > 1 : amount > 0));
  movable.sort((a, b) => towards(a) - towards(b) || Number(a.kept) - Number(b.kept) || step * (b.error - a.error));
  for (const { line, amount } of movable.slice(0, Math.abs(short))) line.amount = amount + step;
  block.source_qty = purchase.sets;
  delete detail.qty_mismatch;
  detail.items_total_krw = purchase.itemsTotal;
  detail.shipping_fee_krw = purchase.shippingFee;
  detail.management_fee_krw = purchase.managementFee;
  // 앞은 사는 부품 수, 뒤는 견적서의 줄 수 — SmartSMT 도 따로 센다(구매에서 뺀 줄은 뒤에만 들어간다).
  if ('uncosted_count' in detail) detail.uncosted_count = purchase.uncostedCount;
  if ('uncosted_line_count' in detail) detail.uncosted_line_count = uncosted.length;
  if ('uncosted_refs' in detail) {
    detail.uncosted_refs = uncosted.flatMap((line) => {
      const nc = new Set(asList(line.nc_refs));
      return asList(line.refs).filter((ref) => typeof ref === 'string' && !nc.has(ref));
    });
  }
  return { paths, changed };
}

/**
 * 부품 줄(사본)의 네 칸을 담당자가 고른 부품으로 적는다(§14.2). 네 칸이 다 같으면 그대로 두고 빈 목록, 하나라도 다르면 네 칸의 이름을 준다 —
 * SmartSMT 는 하나라도 빠진 줄을 고객 부품 그대로 둔다(§27.1). 판매처만 바뀐 것이 아니면 품명 · 규격도 새 부품의 것으로 적는다: 옛 품번과 제조사가
 * 새 품번 옆에 보이지 않게(§31). 이 두 칸은 확정 견적서 창에만 쓰여 경로를 싣지 않는다(SmartSMT 회신 12-24).
 */
function writePartSelection(line: Json, pick: SmartsmtPartSelectionType): string[] {
  const chosen = {
    mpn: textOf(pick.mpn),
    manufacturer: textOf(pick.manufacturer),
    supplier: optionalText(pick.supplier),
    supplier_sku: optionalText(pick.supplierSku),
  };
  const samePart =
    textOf(line.mpn) === chosen.mpn &&
    textOf(line.manufacturer) === chosen.manufacturer &&
    optionalText(line.supplier) === chosen.supplier &&
    optionalText(line.supplier_sku) === chosen.supplier_sku;
  if (samePart) return [];
  const swapped = textOf(line.mpn) !== chosen.mpn || textOf(line.manufacturer) !== chosen.manufacturer;
  Object.assign(line, chosen, swapped && textOf(pick.name) !== '' ? { name: textOf(pick.name), spec: textOf(pick.spec) } : {});
  return Object.keys(chosen);
}

/** 부품 줄의 품번 · 제조사는 빈 글자, 판매처는 null 이 "없음"이다 — 견적서(버전 "15")의 표기. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const optionalText = (value: unknown): string | null => (textOf(value) === '' ? null : textOf(value));

/**
 * 받은 견적서에 담당자가 확정한 금액을 채운 **새 견적서**를 만든다(받은 견적서는 바꾸지 않는다). 순수 함수.
 * 모양은 받은 견적서와 같다 — SmartSMT 가 지금 견적서 화면에 그대로 넣어 그릴 수 있게(docs/SMARTSMT_DATA_REQUEST.html 3.4).
 *
 * 바뀌는 칸:
 *   quote.lines[].amount · status("")                          줄 금액(고친 값, 없으면 받은 값)
 *   quote.lines[] 가운데 담당자가 금액을 고친 줄                formula · unit_price · per_pcba_amount · breakdown 을 그 금액에 맞춘다(explainEditedLine, §30)
 *   quote.subtotals[].amount · known_amount · unknown_count(0)  묶음별 합
 *   quote.integrated.blocks[] (이 주문에서 사는 것)             amount, reason=null, request_status=DONE, valuation=CONFIRMED, completeness=COMPLETE
 *                                                              display_only_unit_price(금액이 바뀌었을 때 — 금액 ÷ 수량)
 *   PARTS 블록의 detail.lines[] (고친 줄만)                     qty · unit_price · amount, detail.items_total_krw(줄의 차액만큼)
 *   quote.direct_cost … total · known_subtotal                 다시 계산한 SMT 작업비
 *   quote.integrated.totals.supply_price · vat · total         다시 계산한 통합 합계
 *   quote.quote_status=CALCULATED, quote.unknown_lines=[], quote.integrated.blocked_by=[]
 *   PARTS 블록 — review.partsPurchase 를 줬을 때(§29.4)          lines[] 의 qty · unit_price · amount 를 진행 건의 값으로, source_qty(진행 건의 세트 수) ·
 *                                                              items_total_krw · shipping_fee_krw · management_fee_krw · uncosted_*. qty_mismatch 는 지운다
 *   PARTS 블록의 detail.lines[] (담당자가 부품을 바꾼 줄만)     mpn · manufacturer · supplier · supplier_sku — review.partSelections 를 줬을 때.
 *                                                              품번이나 제조사가 바뀌었으면 name · spec 도(§31)
 *   header.user_edits.pcb_spec_inputs (담당자가 고친 칸만)      review.pcbSpec 을 줬을 때(§27.3)
 *   맨 위 review_status=CONFIRMED · customer_note · reviewed_at
 *   맨 위 staff_edits                                          담당자가 직접 고친 칸의 경로 목록(§14.1) — 고친 것이 없으면 빈 목록
 * 그 밖의 칸(header · estimated_* · 경고 · 가격 없는 부품 줄 …)은 받은 값 그대로다.
 *
 * staff_edits 에는 **받은 값과 달라진, 직접 고친 칸**만 싣는다: PCB 사양 · 줄 금액 · 블록 금액(트랙의 확정가로 채운 PCB · 부품 블록 포함) ·
 * 부품 줄의 수량 · 단가 · 바꾼 부품. 거기서 따라 바뀐 값(소계 · 합계 · 부품 줄 금액 · 견적 줄의 단가와 식)은 싣지 않는다.
 * 받은 견적서의 부품이 다른 세트 수로 계산돼 왔으면(qty_mismatch) 줄의 수량 · 단가도 세트 수를 따라 바뀐 값이라 싣지 않는다.
 * 바꾼 부품은 네 칸(품번 · 제조사 · 판매처 · 판매처 번호)의 경로를 **함께** 싣는다 — SmartSMT 는 네 칸이 다 적힌 줄만 작업 화면에 얹는다(§27.1).
 * 그래서 판매처가 그대로인 교체도 판매처 칸이 실린다.
 * 부품 줄은 `row_idx` 로 고른다 — `row_idx` 가 없는 줄(버전 "14" 이하)은 값은 고치되 경로는 싣지 않는다.
 */
export function applySmartsmtReview(envelope: unknown, review: SmartsmtReviewToApply): Record<string, unknown> {
  const copy: unknown = JSON.parse(JSON.stringify(envelope ?? {}));
  const root: Json = isJson(copy) ? copy : {};
  const input = readSmartsmtSheetInput(root);
  const totals = computeSmartsmtSheet(input, review);
  const parts = computeSmartsmtParts(input, review);

  const staffEdits: SmartsmtStaffEdit[] = [];
  const edited = (path: string): void => {
    staffEdits.push({ path, note: null });
  };
  const selections = new Map((review.partSelections ?? []).map((pick) => [pick.rowIdx, pick]));

  const pcbSpec = review.pcbSpec ?? [];
  if (writePcbSpec(root, pcbSpec) !== null) for (const { key } of pcbSpec) edited(`${PCB_SPEC_PATH}.${key}`);

  const quote = isJson(root.quote) ? root.quote : {};
  root.quote = quote;
  const amountOf = new Map<string, number>();
  const sets = smartsmtQuoteSets(root);
  if (Array.isArray(quote.lines)) {
    for (const entry of quote.lines as unknown[]) {
      if (!isJson(entry) || typeof entry.code !== 'string') continue;
      const received = asAmount(entry.amount);
      const lineEdit = review.lineAmounts[entry.code];
      const amount = lineEdit ?? received ?? 0;
      if (lineEdit !== undefined && lineEdit !== received) {
        explainEditedLine(entry, lineEdit, envelope, sets);
        edited(`quote.lines[code=${entry.code}].amount`);
      }
      entry.amount = amount;
      entry.status = '';
      amountOf.set(entry.code, amount);
    }
  }
  if (Array.isArray(quote.subtotals)) {
    for (const entry of quote.subtotals as unknown[]) {
      if (!isJson(entry)) continue;
      const sum = asList(entry.codes).reduce<number>(
        (acc, code) => acc + (typeof code === 'string' ? (amountOf.get(code) ?? 0) : 0),
        0,
      );
      entry.amount = sum;
      entry.known_amount = sum;
      entry.unknown_count = 0;
    }
  }

  const smtVat = Math.round((totals.smtSupplyPrice * totals.rates.vat) / 100);
  quote.direct_cost = totals.directCost;
  quote.known_subtotal = totals.directCost;
  quote.indirect_cost = totals.indirectCost;
  quote.profit = totals.profit;
  quote.supply_price = totals.smtSupplyPrice;
  quote.vat = smtVat;
  quote.total = totals.smtSupplyPrice + smtVat;
  quote.quote_status = 'CALCULATED';
  quote.unknown_lines = [];

  const integrated = isJson(quote.integrated) ? quote.integrated : {};
  quote.integrated = integrated;
  if (Array.isArray(integrated.blocks)) {
    for (const entry of integrated.blocks as unknown[]) {
      if (!isJson(entry) || entry.included !== true || typeof entry.block !== 'string') continue;
      const isParts = entry.block === SMARTSMT_PARTS_BLOCK;
      const received = asAmount(entry.amount);
      const blockEdit = review.blockAmounts[entry.block];
      const amount = blockEdit ?? (isParts ? parts.blockAmount : received) ?? 0;
      if (blockEdit !== undefined && blockEdit !== received) edited(`quote.integrated.blocks[block=${entry.block}].amount`);
      entry.amount = amount;
      entry.reason = null;
      entry.request_status = 'DONE';
      entry.valuation = 'CONFIRMED';
      entry.completeness = 'COMPLETE';
      const purchase = isParts ? (review.partsPurchase ?? null) : null;
      if (purchase !== null) for (const path of writePartsPurchase(entry, purchase).paths) edited(path);
      // 견적서 표의 단가(금액 ÷ 수량)가 고친 금액과 어긋나지 않게 한다.
      const sourceQty = asAmount(entry.source_qty);
      if ((amount !== received || purchase !== null) && typeof entry.display_only_unit_price === 'number' && sourceQty !== null && sourceQty > 0) {
        entry.display_only_unit_price = Math.round((amount / sourceQty) * 100) / 100;
      }
      if (isParts && isJson(entry.detail) && (parts.editedCount > 0 || selections.size > 0)) {
        const detail = entry.detail;
        for (const [index, line] of asList(detail.lines).entries()) {
          if (!isJson(line)) continue;
          // 줄을 고르는 번호 — SmartSMT 가 정한 row_idx(버전 "15"~). 없는 줄은 경로를 만들 수 없다.
          const rowIdx = typeof line.row_idx === 'number' && Number.isInteger(line.row_idx) ? line.row_idx : null;
          const at = rowIdx === null ? null : `${PARTS_LINES_PATH}[row_idx=${String(rowIdx)}]`;
          const key = String(index);
          const edit = review.partLines[key];
          if (isPartLineEdited(edit)) {
            if (edit.qty !== null) {
              if (at !== null && edit.qty !== asAmount(line.qty)) edited(`${at}.qty`);
              line.qty = edit.qty;
            }
            if (edit.unitPrice !== null) {
              if (at !== null && edit.unitPrice !== asAmount(line.unit_price)) edited(`${at}.unit_price`);
              line.unit_price = edit.unitPrice;
            }
            line.amount = parts.amounts[key] ?? null;
          }
          // 담당자가 부품을 바꿨으면 그 줄의 품번 · 제조사 · 판매처를 지금 고른 부품으로 고친다(§14.2).
          const pick = rowIdx === null ? undefined : selections.get(rowIdx);
          if (pick === undefined || at === null) continue;
          for (const key of writePartSelection(line, pick)) edited(`${at}.${key}`);
        }
        if (parts.editedCount > 0 && typeof detail.items_total_krw === 'number') {
          detail.items_total_krw = Math.max(0, detail.items_total_krw + parts.sum - parts.originalSum);
        }
      }
    }
  }
  integrated.totals = {
    ...(isJson(integrated.totals) ? integrated.totals : {}),
    supply_price: totals.supplyPrice,
    vat: totals.vat,
    total: totals.total,
  };
  integrated.blocked_by = [];

  root.review_status = 'CONFIRMED';
  root.customer_note = review.customerNote;
  root.reviewed_at = review.reviewedAt;
  root.staff_edits = staffEdits;
  return root;
}

// ── 반영본 — 관리자 화면이 고친 금액으로 그리는 견적서 ─────────────────────────────────────────
// 견적 상세의 카드 · 창은 견적서를 읽어 그린다. 담당자가 고친 금액 · 트랙의 확정가를 넣은 사본을 주면 카드가 그 값을 그린다
// (화면의 [반영 금액], docs/SMARTSMT_INTEGRATION.md §9.7). 확정 견적서(applySmartsmtReview)와 다른 점:
//   · 아직 정하지 않은 금액은 미정(null)으로 남긴다 — 0 으로 채우지 않는다. 합계도 그때는 추정(estimated_*)으로 둔다.
//   · 바꾼 칸에는 SmartSMT 가 보낸 값을 SMARTSMT_SOURCE_KEY 에 남긴다 — 카드가 "고침"과 원래 값을 보인다.
//   · 바꾸지 않은 줄의 상태(피치 추정 등)는 그대로 둔다. 금액이 없던 줄을 채우면 그 줄의 상태만 지운다.

/** 반영본에서 바꾼 칸에 남기는 SmartSMT 원래 값의 이름. SmartSMT 로 보내는 견적서에는 없다. */
export const SMARTSMT_SOURCE_KEY = '_source';

/** 바꾼 칸의 원래 값 — 줄은 금액 · 상태, 블록은 금액 · 사유와 어디서 왔는가(트랙의 확정가 · 담당자가 넣은 값). */
export interface SmartsmtSourceValue {
  amount: number | null;
  /** 줄의 status · 블록의 reason. 없으면 빈 글자. */
  status: string;
  from: 'edit' | 'track';
}

export interface SmartsmtDraftToApply {
  /** 트랙의 값을 끼운 계산 재료(applySmartsmtTrackAmounts 의 결과). */
  input: SmartsmtSheetInput;
  edits: SmartsmtSheetEdits;
  /** 트랙이 정하는 블록 이름 · 견적 줄 코드(STN-01, §19) — 값이 같아도 원래 값을 남긴다(카드가 "확정가"라고 말하게). */
  tracked: readonly string[];
  /** 담당자가 고친 PCB 사양(§27.3) — 고친 칸의 고객 값은 user_edits 의 SMARTSMT_SOURCE_KEY 에 남긴다. */
  pcbSpec?: readonly SmartsmtPcbSpecEditType[];
  /** 부품 진행 건의 지금 부품 · 구매 값(§29.5) — 확정 견적서와 같은 규칙으로 줄에 적는다. */
  partsCase?: SmartsmtPartsCaseType | null;
}

/**
 * 견적서가 실어 온 PCB 사양 — smteyes 의 칸 이름 그대로. 서버(PCB 진행 건 만들기 · 고친 칸 찾기)와 관리자 화면(「PCB 제작」)이 함께 쓴다(§27.2).
 * 고객 사양(`header.user_edits.pcb_spec_inputs`, 버전 "17" 부터 늘 온다)이 먼저고, 없으면 PCB 블록의 `price_inputs`(가격을 물은 값)다.
 * 거기 없는 칸은 `header.pcb_spec`(버전 "16"~)에서 채운다 — 버전 "17" 부터 **크기와 수량은 거기에만** 온다.
 */
export function readSmartsmtPcbSpec(envelope: unknown): {
  /** 어느 칸에서 읽었나(채운 칸은 빼고). 아무 데도 없으면 null. */
  from: 'pcb_spec_inputs' | 'price_inputs' | 'pcb_spec' | null;
  spec: Readonly<Record<string, unknown>>;
} {
  const header = asRecord(asRecord(envelope).header);
  const block = asList(asRecord(asRecord(asRecord(envelope).quote).integrated).blocks).find((entry) => asRecord(entry).block === 'PCB');
  const customer = asRecord(asRecord(header.user_edits).pcb_spec_inputs);
  const asked = asRecord(asRecord(asRecord(block).detail).price_inputs);
  const priced = asRecord(header.pcb_spec);
  const isFilled = (box: Json): boolean => Object.keys(box).length > 0;
  const from = isFilled(customer) ? 'pcb_spec_inputs' : isFilled(asked) ? 'price_inputs' : isFilled(priced) ? 'pcb_spec' : null;
  const sent = from === 'pcb_spec_inputs' ? customer : from === 'price_inputs' ? asked : {};
  const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '';
  return { from, spec: { ...sent, ...Object.fromEntries(Object.entries(priced).filter(([key]) => isEmpty(sent[key]))) } };
}

/**
 * 고객이 고른 PCB 제작 규격(사양의 currentKind) — smteyes 는 Standard · Advance · FPCB · Stencil 넷을 보낸다(12-30 실측). 오지 않았거나 모르는 값이면
 * standard. **stencil 이면 PCB 를 만드는 의뢰인지 알 수 없다**(§34): PCB 블록의 금액이 메탈마스크 값이고 메탈마스크 줄(STN-01)은 0원으로 온다.
 */
export function smartsmtBoardKind(envelope: unknown): 'standard' | 'advance' | 'flexible' | 'stencil' {
  const { currentKind } = readSmartsmtPcbSpec(envelope).spec;
  const kind = typeof currentKind === 'string' ? currentKind.trim().toLowerCase() : '';
  if (kind.startsWith('adv')) return 'advance';
  if (kind.startsWith('flex') || kind.includes('fpcb')) return 'flexible';
  return kind.includes('stencil') ? 'stencil' : 'standard';
}

/**
 * 순수 — 메탈마스크 값이 두 번 들어간 견적인가(§34.3). 제작 규격이 STENCIL 이면 SmartSMT 는 메탈마스크 값을 PCB 금액으로 보내고 메탈마스크 줄은 0원으로
 * 보낸다. PCB 금액이 **받은 그대로인 채** 메탈마스크 줄에도 금액이 들어가면(진행 건의 공급가 · 직접 넣은 값) 같은 것을 두 번 받는다 — 두 금액을 준다.
 * 다른 금액을 직접 넣었거나 PCB 진행 건이 금액을 정하면(tracked 에 PCB 가 있다) 정말 둘 다 만드는 의뢰로 본다. **받은 것과 똑같은 금액을 직접 넣은 것은 정한 것이
 * 아니다** — 확정가가 받은 금액과 같은 PCB 진행 건과는 금액만으로 갈리지 않아 tracked 를 따로 받는다. sheet 는 트랙의 값을 끼운 뒤의 것이다
 * (applySmartsmtTrackAmounts).
 */
export function smartsmtStencilTwice(
  envelope: unknown,
  { input, edits }: { input: SmartsmtSheetInput; edits: SmartsmtSheetEdits },
  tracked: SmartsmtTrackAmounts,
): { pcb: number; stencil: number } | null {
  if (smartsmtBoardKind(envelope) !== 'stencil' || 'PCB' in tracked) return null;
  const pcb = input.blocks.find((block) => block.block === 'PCB' && block.included)?.amount ?? 0;
  if ((edits.blockAmounts.PCB ?? pcb) !== pcb) return null;
  const received = input.lines.find((line) => line.code === SMARTSMT_STENCIL_LINE)?.amount;
  const stencil = edits.lineAmounts[SMARTSMT_STENCIL_LINE] ?? 0;
  return received === 0 && pcb > 0 && stencil > 0 ? { pcb, stencil } : null;
}

/** 그 안내 — 서버(409)와 화면이 같은 글을 쓴다. */
export const smartsmtStencilTwiceText = ({ pcb, stencil }: { pcb: number; stencil: number }): string => {
  const won = (value: number): string => `${value.toLocaleString('ko-KR')}원`;
  return `메탈마스크 금액이 두 번 들어갑니다 — 제작 규격이 STENCIL 인 의뢰라 SmartSMT 가 메탈마스크 값 ${won(pcb)}을 PCB 금액으로 보냈는데, 메탈마스크 줄에도 ${won(stencil)}이 들어 있습니다. PCB 를 만들지 않으면 PCB 금액을 0원으로 넣고, PCB 도 만들면 PCB 진행 건에서 가격을 확정해 주세요`;
};

/** 반영본에서 고친 PCB 사양 칸 → 고객이 보낸 값(오지 않은 칸이면 null). 고친 것이 없거나 받은 견적서면 빈 객체. */
export function readSmartsmtPcbSpecSource(envelope: unknown): Readonly<Record<string, unknown>> {
  const header = isJson(envelope) && isJson(envelope.header) ? envelope.header : {};
  const source = isJson(header.user_edits) ? header.user_edits[SMARTSMT_SOURCE_KEY] : undefined;
  return isJson(source) && isJson(source.pcb_spec_inputs) ? source.pcb_spec_inputs : {};
}

/** 받은 견적서에 고친 금액 · 트랙의 확정가를 넣은 사본(반영본). 받은 견적서는 바꾸지 않는다. 순수 함수. */
export function applySmartsmtDraft(envelope: unknown, draft: SmartsmtDraftToApply): Record<string, unknown> {
  const copy: unknown = JSON.parse(JSON.stringify(envelope ?? {}));
  const root: Json = isJson(copy) ? copy : {};
  const { input, edits } = draft;
  const tracked = new Set(draft.tracked);
  const totals = computeSmartsmtSheet(input, edits);
  const parts = computeSmartsmtParts(input, edits);
  const sets = smartsmtQuoteSets(root);

  const pcbSpec = draft.pcbSpec ?? [];
  const userEdits = writePcbSpec(root, pcbSpec);
  if (userEdits !== null) {
    userEdits[SMARTSMT_SOURCE_KEY] = { pcb_spec_inputs: Object.fromEntries(pcbSpec.map(({ key, received }) => [key, received])) };
  }

  const quote = isJson(root.quote) ? root.quote : {};
  root.quote = quote;
  const amountOf = new Map<string, number | null>();
  for (const entry of asList(quote.lines)) {
    if (!isJson(entry) || typeof entry.code !== 'string') continue;
    const received = asAmount(entry.amount);
    const edited = edits.lineAmounts[entry.code];
    const byTrack = tracked.has(entry.code);
    if (edited !== undefined && (edited !== received || byTrack)) {
      const status = typeof entry.status === 'string' ? entry.status : '';
      if (edited !== received) explainEditedLine(entry, edited, envelope, sets);
      entry[SMARTSMT_SOURCE_KEY] = { amount: received, status, from: byTrack ? 'track' : 'edit' } satisfies SmartsmtSourceValue;
      entry.amount = edited;
      if (received === null) entry.status = '';
    }
    amountOf.set(entry.code, asAmount(entry.amount));
  }
  for (const entry of asList(quote.subtotals)) {
    if (!isJson(entry)) continue;
    let known = 0;
    let unknown = 0;
    for (const code of asList(entry.codes)) {
      if (typeof code !== 'string' || !amountOf.has(code)) continue;
      const amount = amountOf.get(code) ?? null;
      if (amount === null) unknown += 1;
      else known += amount;
    }
    entry.known_amount = known;
    entry.unknown_count = unknown;
    entry.amount = unknown > 0 ? null : known;
  }

  // SMT 작업비 — 빈 줄이 남았으면 추정으로 둔다(SmartSMT 가 보내는 모양과 같게). SmartSMT 가 추정도 주지 않았으면 미정 그대로.
  const smtOpen = totals.unknownLines.length > 0;
  const smtVat = Math.round((totals.smtSupplyPrice * totals.rates.vat) / 100);
  const smtTotals = {
    indirect_cost: totals.indirectCost,
    profit: totals.profit,
    supply_price: totals.smtSupplyPrice,
    vat: smtVat,
    total: totals.smtSupplyPrice + smtVat,
  };
  quote.known_subtotal = totals.directCost;
  quote.unknown_lines = [...totals.unknownLines];
  quote.direct_cost = smtOpen ? null : totals.directCost;
  for (const [key, value] of Object.entries(smtTotals)) {
    quote[key] = smtOpen ? null : value;
    const estimatedKey = `estimated_${key}`;
    quote[estimatedKey] = smtOpen && asAmount(quote[estimatedKey]) === null ? null : value;
  }
  if (totals.complete) quote.quote_status = 'CALCULATED';

  const integrated = isJson(quote.integrated) ? quote.integrated : {};
  quote.integrated = integrated;
  const changedBlocks = new Set<string>();
  for (const entry of asList(integrated.blocks)) {
    if (!isJson(entry) || entry.included !== true || typeof entry.block !== 'string') continue;
    const name = entry.block;
    const isParts = name === SMARTSMT_PARTS_BLOCK;
    const received = asAmount(entry.amount);
    const base = input.blocks.find((block) => block.block === name)?.amount ?? null;
    const amount = edits.blockAmounts[name] ?? (isParts ? parts.blockAmount : base);
    const partsEdited = isParts && parts.editedCount > 0;
    if (amount === received && !tracked.has(name) && !partsEdited) continue;
    changedBlocks.add(name);
    const status = typeof entry.reason === 'string' ? entry.reason : '';
    entry[SMARTSMT_SOURCE_KEY] = { amount: received, status, from: tracked.has(name) ? 'track' : 'edit' } satisfies SmartsmtSourceValue;
    entry.amount = amount;
    const purchase = isParts && amount !== null ? (draft.partsCase?.purchase ?? null) : null;
    if (purchase !== null) {
      for (const { line, received: before } of writePartsPurchase(entry, purchase).changed) {
        line[SMARTSMT_SOURCE_KEY] = { amount: before, status: '', from: 'track' } satisfies SmartsmtSourceValue;
      }
    }
    // 진행 건이 금액을 정하기 전이면 줄은 받은 값 그대로다 — 새 부품의 이름 옆에 옛 부품의 단가가 서지 않게(§31).
    if (isParts && amount !== null && draft.partsCase) {
      const picks = new Map(draft.partsCase.selections.map((pick) => [pick.rowIdx, pick]));
      for (const line of asList(asRecord(entry.detail).lines)) {
        const pick = isJson(line) && typeof line.row_idx === 'number' ? picks.get(line.row_idx) : undefined;
        if (isJson(line) && pick !== undefined) writePartSelection(line, pick);
      }
    }
    if (amount !== null) {
      entry.reason = null;
      entry.request_status = 'DONE';
      entry.valuation = 'CONFIRMED';
      entry.completeness = 'COMPLETE';
      const sourceQty = asAmount(entry.source_qty);
      if ((amount !== received || purchase !== null) && typeof entry.display_only_unit_price === 'number' && sourceQty !== null && sourceQty > 0) {
        entry.display_only_unit_price = Math.round((amount / sourceQty) * 100) / 100;
      }
    }
    if (partsEdited && isJson(entry.detail)) {
      const detail = entry.detail;
      for (const [index, line] of asList(detail.lines).entries()) {
        const key = String(index);
        const edit = edits.partLines[key];
        if (!isJson(line) || !isPartLineEdited(edit)) continue;
        line[SMARTSMT_SOURCE_KEY] = { amount: asAmount(line.amount), status: '', from: 'edit' } satisfies SmartsmtSourceValue;
        if (edit.qty !== null) line.qty = edit.qty;
        if (edit.unitPrice !== null) line.unit_price = edit.unitPrice;
        line.amount = parts.amounts[key] ?? null;
      }
      if (typeof detail.items_total_krw === 'number') {
        detail.items_total_krw = Math.max(0, detail.items_total_krw + parts.sum - parts.originalSum);
      }
    }
  }

  const sums = isJson(integrated.totals) ? integrated.totals : {};
  integrated.totals = sums;
  for (const [key, value] of Object.entries({ supply_price: totals.supplyPrice, vat: totals.vat, total: totals.total })) {
    sums[key] = totals.complete ? value : null;
    // 빈 항목이 남았을 때 — SmartSMT 가 추정 합계를 주지 않았으면(막혀서) 우리도 아는 금액의 합을 추정이라 부르지 않는다.
    const estimatedKey = `estimated_${key}`;
    sums[estimatedKey] = !totals.complete && asAmount(sums[estimatedKey]) === null ? null : value;
  }
  // 추정에 든 블록 — 담당자 값 · 트랙의 확정가로 바꾼 블록은 빼고, SMT 작업비(DETAIL)는 빈 줄이 남았을 때만.
  sums.estimated_blocks = asList(sums.estimated_blocks).filter(
    (name) => typeof name === 'string' && !changedBlocks.has(name) && (name !== 'DETAIL' || smtOpen),
  );
  integrated.blocked_by = [...totals.unknownBlocks, ...(smtOpen ? ['DETAIL'] : [])];
  return root;
}

/**
 * 순수 — 확정할 때 남긴 견적서(저장본, §28)에서 부품 줄에 실린 것을 도로 읽는다. 주문된 견적의 반영본은 진행 건의 지금 값이 아니라
 * 고객이 주문한 값으로 보인다. 줄 번호가 없는 견적서면 null.
 */
export function confirmedPartsCase(confirmed: unknown): SmartsmtPartsCaseType | null {
  const quote = asRecord(asRecord(confirmed).quote);
  const block = asList(asRecord(quote.integrated).blocks).find((entry) => isJson(entry) && entry.block === SMARTSMT_PARTS_BLOCK && entry.included === true);
  const detail = asRecord(asRecord(block).detail);
  const sets = asAmount(asRecord(block).source_qty);
  const lines = asList(detail.lines).flatMap((line) => {
    const qty = isJson(line) ? asAmount(line.qty) : null;
    return isJson(line) && typeof line.row_idx === 'number' && qty !== null ? [{ line, rowIdx: line.row_idx, qty }] : [];
  });
  if (sets === null || lines.length === 0) return null;
  return {
    selections: lines.map(({ line, rowIdx }) => ({
      rowIdx, mpn: textOf(line.mpn), manufacturer: textOf(line.manufacturer), supplier: optionalText(line.supplier), supplierSku: optionalText(line.supplier_sku),
      name: textOf(line.name), spec: textOf(line.spec),
    })),
    purchase: {
      sets,
      itemsTotal: asAmount(detail.items_total_krw) ?? 0,
      shippingFee: asAmount(detail.shipping_fee_krw) ?? 0,
      managementFee: asAmount(detail.management_fee_krw) ?? 0,
      uncostedCount: asAmount(detail.uncosted_count) ?? 0,
      added: { count: 0, amount: 0 },
      lines: lines.map(({ line, rowIdx, qty }) => ({ rowIdx, bought: true, qty, unitPrice: asAmount(line.unit_price), amount: asAmount(line.amount) })),
    },
  };
}

/** 반영본의 칸(줄 · 블록 · 부품 줄)에서 SmartSMT 원래 값을 읽는다 — 바꾸지 않은 칸이면 null. */
export function readSmartsmtSource(value: unknown): SmartsmtSourceValue | null {
  const raw = asRecord(value)[SMARTSMT_SOURCE_KEY];
  if (!isJson(raw)) return null;
  const source = raw;
  return {
    amount: asAmount(source.amount),
    status: typeof source.status === 'string' ? source.status : '',
    from: source.from === 'track' ? 'track' : 'edit',
  };
}
