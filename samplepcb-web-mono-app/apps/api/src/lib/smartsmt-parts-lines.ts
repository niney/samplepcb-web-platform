import { BomQuoteSelectedOffer, smartsmtLineNcRefs, smartsmtNcOverrides } from '@sp/api-contract';
import type { AdminSmtPickedPartType, BomQuoteSelectedOfferType } from '@sp/api-contract';
import { neededQty, pickBreak, stampOrderQty, toKrw } from '@sp/utils';

// ── 부품 Case 의 줄을 견적서의 부품 줄에 맞춘다 (docs/SMARTSMT_INTEGRATION.md §25) ───────────────────────────
// 부품 Case 는 SmartSMT 가 만든 BOM 견적(서비스 계정의 초안)의 복제본이다. 고객이 smteyes 에서 줄마다 고친 것 —
// 고객 제공(사급) · 수량 · 미실장(NC) — 은 견적서의 PARTS 줄(detail.lines)에는 들어오지만 그 BOM 견적에는 들어가지 않는다
// (smteyes 는 user_edits 에만 적는다). 그대로 복제하면 고객이 보내는 줄 · 끼우지 않는 줄까지 사고, 고친 수량이 빠진다.
// 그래서 복제할 때 견적서의 줄(row_idx = 그 BOM 견적의 rowIdx)로 행을 맞춘다. 견적서가 고객에게 낸 값이 기준이다:
//   · 고객 제공(supply CUSTOMER) → 사지 않는다(included false) · 사급 표시(fulfillment customer_supply)
//   · 미실장(mount NC) · 수량 0 → 사지 않는다(included false)
//   · 그 밖에는 주문 수량 = 견적서 줄의 수량(그 줄이 이미 세트 · 예비 · 여유분을 셌다) — 구매 조건의 MOQ · 배수로 올리고 금액을 다시 센다
//   · 한 세트 수량(bomQty) = 고객이 고친 수량(user_edits.parts_qty_overrides — 원본 행 번호가 키), 없으면 NC 로 뺀 자리만큼 줄인다
//   · 견적서의 부품 줄이 **다른 세트 수**로 계산돼 왔으면(QTY_MISMATCH, §29) 줄의 수량을 믿지 않는다 — 한 세트 수량 × 견적의 세트 수로 센다.
//     고른 구매 조건의 재고가 그 수량에 모자라면 가격을 비운다 — BOM 엔진이 수량을 늘릴 때와 같다. 담당자가 다른 후보를 고른다.
//   · 2026-12-27 전에 찾은 디지키 대체품의 목록 단가는 세트 수와 상관없이 비운다(smtOldSubstitutePrice, §32)
// 견적서에 없는 행(줄 수가 어긋난 견적)은 손대지 않는다. 원래 빼 둔 행(included false)은 다시 넣지 않는다.

type JsonRecord = Record<string, unknown>;
const asRecord = (value: unknown): JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : {};
const asCount = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const textList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item !== '') : []);
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// ── 고른 부품(§34) — 견적서의 줄과 BOM 견적의 행을 같은 모양으로 놓고 견준다. 대소문자 · 앞뒤 빈칸 · 빈 값의 표기는 다른 것이 아니다. ──────────

/** 견적서의 부품 줄에 적힌 부품 — 품번이 없으면(부품을 찾지 못한 줄) 품명. */
export const smtPickOfLine = (line: Readonly<JsonRecord>): AdminSmtPickedPartType => ({
  mpn: textOf(line.mpn) === '' ? textOf(line.name) : textOf(line.mpn),
  manufacturer: textOf(line.manufacturer),
  supplier: textOf(line.supplier),
  supplierSku: textOf(line.supplier_sku),
});
/** BOM 견적의 행이 지금 고른 부품. */
export const smtPickOfRow = (row: { mpn: string; manufacturerName: string | null; selectedOffer: unknown }): AdminSmtPickedPartType => {
  const offer = asRecord(row.selectedOffer);
  return { mpn: textOf(row.mpn), manufacturer: textOf(row.manufacturerName), supplier: textOf(offer.supplier), supplierSku: textOf(offer.supplierSku) };
};
export const isSamePickText = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
export const isSameSmtPick = (a: AdminSmtPickedPartType, b: AdminSmtPickedPartType): boolean =>
  isSamePickText(a.mpn, b.mpn) && isSamePickText(a.manufacturer, b.manufacturer) && isSamePickText(a.supplier, b.supplier) && isSamePickText(a.supplierSku, b.supplierSku);

/** 견적서의 부품 줄 하나 — 행을 맞추는 데 쓰는 칸만. */
export interface SmtEnvelopePartLine {
  rowIdx: number;
  supply: string | null;
  mount: string | null;
  qty: number | null;
  /** 이 줄에서 싣지 않는 자리 — 줄이 통째로 미실장이면 전부(계약 smartsmtLineNcRefs). */
  ncRefs: string[];
  /** 고객이 「Any Vendor」(어느 회사 것이든 됨)로 바꾼 줄 — 줄마다 부품을 고른 것이 아니다. */
  anyVendorAgreed: boolean;
  /**
   * 견적서에 적힌 부품 — 품번과 판매처를 싣지 않던 옛 견적서(판 14 이하)는 null. 고르지 않은 줄은 판매처가 빈 채로 오고, 품번은 BOM 의 글이거나 비어 있다
   * (품명으로 채우지 않는다).
   */
  pick: AdminSmtPickedPartType | null;
}

/** 견적서에서 고객이 고친 것(user_edits) — 행을 맞추는 데 쓰는 것만. */
export interface SmtEnvelopeLineEdits {
  /** 원본 BOM 행 번호(문자) → 한 세트 수량. */
  qtyOverrides: ReadonlyMap<string, number>;
}

/** 순수 — 견적서의 PARTS 줄(row_idx 로). 블록 · 줄이 없으면 빈 지도. 같은 row_idx 가 둘이면 앞의 것. */
export function smtEnvelopePartLines(envelope: unknown): Map<number, SmtEnvelopePartLine> {
  const blocks: unknown = asRecord(asRecord(asRecord(envelope).quote).integrated).blocks;
  const block = asRecord((Array.isArray(blocks) ? blocks : []).find((entry) => asRecord(entry).block === 'PARTS'));
  const lines: unknown = asRecord(block.detail).lines;
  const overrides = smartsmtNcOverrides(envelope);
  const out = new Map<number, SmtEnvelopePartLine>();
  for (const entry of Array.isArray(lines) ? lines : []) {
    const line = asRecord(entry);
    const rowIdx = line.row_idx;
    if (typeof rowIdx !== 'number' || !Number.isInteger(rowIdx) || out.has(rowIdx)) continue;
    out.set(rowIdx, {
      rowIdx,
      supply: typeof line.supply === 'string' ? line.supply : null,
      mount: typeof line.mount === 'string' ? line.mount : null,
      qty: asCount(line.qty),
      ncRefs: smartsmtLineNcRefs(line, overrides),
      anyVendorAgreed: line.any_vendor_agreed === true,
      pick: 'mpn' in line && 'supplier' in line ? { ...smtPickOfLine(line), mpn: textOf(line.mpn) } : null,
    });
  }
  return out;
}

/** 순수 — 견적서의 user_edits 에서 수량을 고친 것. */
export function smtEnvelopeLineEdits(envelope: unknown): SmtEnvelopeLineEdits {
  const edits = asRecord(asRecord(asRecord(envelope).header).user_edits);
  const qtyOverrides = new Map<string, number>();
  for (const [key, value] of Object.entries(asRecord(edits.parts_qty_overrides))) {
    const qty = asCount(value);
    if (qty !== null && Number.isInteger(qty)) qtyOverrides.set(key, qty);
  }
  return { qtyOverrides };
}

/** 복제할 원본 행 — 맞추는 데 쓰는 칸만. */
export interface SmtCloneRowInput {
  /** 원본 행 번호 — user_edits 의 키. */
  id: bigint;
  rowIdx: number;
  included: boolean;
  bomQty: number;
  orderQty: number;
  fulfillment: string;
  selectedOffer: unknown;
  lineTotalKrw: number | null;
  sourceRow: unknown;
  matchEvidence: unknown;
}

/** 맞춘 결과 — 바뀐 칸만 덮어쓴다(changed false 면 원본 그대로). */
export interface SmtCloneRowState {
  changed: boolean;
  /** 옛 디지키 대체품 단가라 가격을 비웠다 — 후보에도 그 단가가 남아 있어 다시 판정해야 한다. */
  priceDropped: boolean;
  included: boolean;
  bomQty: number;
  orderQty: number;
  fulfillment: string;
  /** 주문 수량이 바뀌면 그 수량의 가격 구간으로 다시 찍은 구매 조건. 아니면 원본. */
  selectedOffer: unknown;
  lineTotalKrw: number | null;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** 순수 — 그 행이 한 세트에 몇 개 필요한가: 고객이 고친 수량, 없으면 미실장으로 뺀 자리만큼 줄인 수. */
export function smtPerSetQty(row: Pick<SmtCloneRowInput, 'id' | 'bomQty' | 'sourceRow'>, line: Pick<SmtEnvelopePartLine, 'ncRefs'> | undefined, edits: SmtEnvelopeLineEdits): number {
  const refs = textList(asRecord(row.sourceRow).referenceDesignators);
  const ncCount = refs.filter((ref) => line?.ncRefs.includes(ref)).length;
  return edits.qtyOverrides.get(String(row.id)) ?? (ncCount > 0 && refs.length === row.bomQty ? Math.max(0, row.bomQty - ncCount) : row.bomQty);
}

/** 행에 남긴 견적서의 부품(§34.2) — 후보에서 찾지 못해 다른 부품으로 남은 줄에만 있다. */
export const smtQuotedPartMark = (sourceRow: unknown): AdminSmtPickedPartType | null => {
  const part = asRecord(asRecord(sourceRow).quotedPart);
  return Object.keys(part).length === 0
    ? null
    : { mpn: textOf(part.mpn), manufacturer: textOf(part.manufacturer), supplier: textOf(part.supplier), supplierSku: textOf(part.supplierSku) };
};

/**
 * 순수 — 진행 건의 행에 남기는 원본 줄 정보. 담당자가 확인할 까닭을 표시로 남긴다. 바꿀 것이 없으면 받은 것을 그대로 준다.
 *  · anyVendorAgreed — 고객이 「Any Vendor」로 바꾼 줄. 줄마다 보고 고른 것이 아니라서, 대체품이거나 조건이 다 확인되지 않은 부품은 담당자 확인 대상으로 남는다
 *    (@sp/utils isBomQuoteBulkVendorChoicePending). 새 견적에서 동의를 거뒀으면 뗀다(§34).
 *  · quotedPart — 견적서의 부품을 후보에서 찾지 못한 줄(@sp/utils bomQuoteMissingQuotedPart). 주지 않으면 뗀다.
 */
export function smtCloneSourceRow(sourceRow: unknown, line: SmtEnvelopePartLine | undefined, quotedPart: AdminSmtPickedPartType | null = null): unknown {
  const row = asRecord(sourceRow);
  const wasAgreed = row.anyVendorAgreed === true;
  const isAgreed = line === undefined ? wasAgreed : line.anyVendorAgreed;
  const marked = smtQuotedPartMark(sourceRow);
  const isSameMark = marked === null || quotedPart === null ? marked === quotedPart : isSameSmtPick(marked, quotedPart);
  if (isAgreed === wasAgreed && isSameMark) return sourceRow;
  const rest = Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'anyVendorAgreed' && key !== 'quotedPart'));
  return { ...rest, ...(isAgreed ? { anyVendorAgreed: true } : {}), ...(quotedPart === null ? {} : { quotedPart }) };
}

/**
 * 순수 — 고른 구매 조건이 2026-12-27 전에 저장된 디지키 대체품의 목록 단가인가. 원화로 적혀 있지만 실제로는 달러이고 한 개를 살 때
 * 값이라 줄 금액이 수백 분의 일이다(202개 143원 — 실제 13만원대). 지금 엔진은 대체품마다 가격을 다시 조회하고 그런 단가는
 * substitute_price_unverified 로 거절한다(docs/BOM_AUTO_SELECTION_REVIEW.md ⑤). 같은 모양으로 알아본다 — 포장 · 최소 수량 · 배수가 없고
 * 1개 구간 하나뿐이다.
 */
export function smtOldSubstitutePrice(row: Pick<SmtCloneRowInput, 'selectedOffer' | 'matchEvidence'>): boolean {
  const offer = asRecord(row.selectedOffer);
  const breaks: readonly unknown[] = Array.isArray(offer.priceBreaks) ? offer.priceBreaks : [];
  return (
    offer.supplier === 'digikey' &&
    textList(asRecord(row.matchEvidence).selectedReplacementSources).includes('digikey_substitution') &&
    [offer.packaging, offer.moq, offer.orderMultiple].every((value) => value === null || value === undefined) &&
    breaks.length === 1 &&
    asRecord(breaks[0]).qty === 1
  );
}

/** 순수 — 부품 진행 건의 세트 수가 견적의 세트 수와 다른가(§29). 견적의 세트 수를 모르면 묻지 않는다. 맞으면 null. */
export const smtBomSetMismatch = (
  bom: { setQty: number; spareQty: number },
  quoteSets: number | null,
): { caseSets: number; quoteSets: number } | null => {
  const caseSets = bom.setQty + bom.spareQty;
  return quoteSets === null || quoteSets < 1 || caseSets === quoteSets ? null : { caseSets, quoteSets };
};

/**
 * 순수 — 원본 행 하나를 견적서의 줄에 맞춘다.
 * resizeTo — 견적서의 부품 줄이 다른 세트 수로 계산돼 왔을 때 맞출 세트 수(예비 포함). 줄의 수량 대신 한 세트 수량 × 이 값으로 센다.
 */
export function smtCloneRowState(
  row: SmtCloneRowInput,
  line: SmtEnvelopePartLine | undefined,
  edits: SmtEnvelopeLineEdits,
  usdKrwRate: number | null,
  resizeTo: number | null = null,
): SmtCloneRowState {
  const priceDropped = smtOldSubstitutePrice(row);
  const same: SmtCloneRowState = {
    changed: priceDropped,
    priceDropped,
    included: row.included,
    bomQty: row.bomQty,
    orderQty: row.orderQty,
    fulfillment: row.fulfillment,
    selectedOffer: priceDropped ? null : row.selectedOffer,
    lineTotalKrw: priceDropped ? null : row.lineTotalKrw,
  };
  if (!row.included || (line === undefined && resizeTo === null)) return same;
  if (line?.supply === 'CUSTOMER') return { ...same, changed: true, included: false, fulfillment: 'customer_supply' };
  if (line?.mount === 'NC' || line?.qty === 0) return { ...same, changed: true, included: false };

  const bomQty = smtPerSetQty(row, line, edits);
  const wanted = resizeTo === null ? (line?.qty ?? null) : neededQty(bomQty, resizeTo, 0);
  if (wanted === null) return bomQty === row.bomQty ? same : { ...same, changed: true, bomQty };

  // 옛 구매 조건에는 offerKey 가 없다(lib/bom-quote.ts legacyCompatibleOffer 와 같이 채워 읽는다). 저장은 원본 칸을 그대로 두고 값만 바꾼다.
  const stored = asRecord(same.selectedOffer);
  const parsed = BomQuoteSelectedOffer.safeParse({ offerKey: null, ...stored });
  const offer: BomQuoteSelectedOfferType | null = parsed.success ? parsed.data : null;
  const orderQty = Math.max(1, offer === null ? Math.round(wanted) : stampOrderQty(Math.round(wanted), offer.moq, offer.orderMultiple));
  // 재고를 먼저 본다 — 최소 주문 수량 때문에 주문 수량이 그대로여도 재고가 모자라면 그 가격으로 살 수 없다.
  if (resizeTo !== null && offer !== null && offer.stock !== null && offer.stock < orderQty) {
    return { ...same, changed: true, bomQty, orderQty, selectedOffer: null, lineTotalKrw: null };
  }
  if (orderQty === row.orderQty) return bomQty === row.bomQty ? same : { ...same, changed: true, bomQty };
  if (offer === null) return { ...same, changed: true, bomQty, orderQty };
  // 바뀐 수량의 가격 구간으로 단가를 다시 찍는다(lib/bom-quote.ts recalcItems 와 같은 산수).
  const step = pickBreak(offer.priceBreaks, orderQty);
  const unitPrice = step === null ? offer.unitPrice : step.price;
  const unitPriceKrw = toKrw(unitPrice, offer.currency, usdKrwRate);
  return {
    ...same,
    changed: true,
    bomQty,
    orderQty,
    selectedOffer: { ...stored, breakQty: step === null ? offer.breakQty : step.qty, unitPrice, unitPriceKrw },
    lineTotalKrw: unitPriceKrw === null ? null : round2(unitPriceKrw * orderQty),
  };
}
