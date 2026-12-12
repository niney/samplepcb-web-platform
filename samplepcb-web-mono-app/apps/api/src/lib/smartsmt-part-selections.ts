import type { SmartsmtPartSelection } from '@sp/api-contract';
import { prisma } from './prisma';

// 담당자가 바꾼 부품을 확정 견적서에 싣기 (docs/SMARTSMT_INTEGRATION.md §14.2).
//
// 견적서 버전 "15" 부터 부품 줄(PARTS.detail.lines)에 `row_idx` · `mpn` · `manufacturer` · `supplier` · `supplier_sku` 가 온다.
// `row_idx` 는 SmartSMT 가 견적을 낸 우리 BOM 견적의 줄 차례(sp_bom_quote_item.rowIdx)다(2026-12-12 실견적 141줄 전부 일치).
// 담당자는 그 의뢰의 부품 파트(BOM 견적의 복제본, §13.8)에서 하던 대로 부품을 바꾼다 — 복제본은 줄 차례를 그대로 옮겨 온다.
// 여기서는 복제본 줄의 지금 선택을 `row_idx` 별로 읽어 준다. 받은 값과 다른 칸만 확정 견적서에서 고쳐진다(계약 applySmartsmtReview).
//
// 엉뚱한 Case 의 값이 실리지 않게 두 가지를 본다 — 하나라도 어긋나면 아무것도 싣지 않는다(부품 줄은 받은 값 그대로):
//   · 그 파트가 **이 견적**으로 만든(또는 이 견적으로 옮겨 온) 것인가(quoteRefId)
//   · 같은 줄 차례의 REF 가 견적서 줄과 같은가

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
const refsOf = (value: unknown): string[] => asList(value).filter((ref): ref is string => typeof ref === 'string');
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** 견적서 부품 줄의 `row_idx` → REF. 부품 블록이 없거나 `row_idx` 가 없는 견적서(버전 "14" 이하)는 빈 표. */
export function smtPartLineRefs(envelope: unknown): Map<number, string[]> {
  const quote = isObject(envelope) && isObject(envelope.quote) ? envelope.quote : {};
  const blocks = asList(isObject(quote.integrated) ? quote.integrated.blocks : null);
  const parts = blocks.find((block) => isObject(block) && block.block === 'PARTS' && block.included === true);
  const lines = asList(isObject(parts) && isObject(parts.detail) ? parts.detail.lines : null);
  const out = new Map<number, string[]>();
  for (const line of lines) {
    if (isObject(line) && typeof line.row_idx === 'number' && Number.isInteger(line.row_idx)) out.set(line.row_idx, refsOf(line.refs));
  }
  return out;
}

export interface SmtPartCaseRow {
  rowIdx: number;
  mpn: string | null;
  manufacturerName: string | null;
  selectedOffer: unknown;
  sourceRow: unknown;
}

/**
 * 부품 파트의 줄에서 견적서 줄에 실을 선택을 고른다. 순수 함수.
 * 줄 차례가 겹치거나, 같은 줄 차례의 REF 가 견적서와 다른 줄이 하나라도 있으면 빈 목록 — 그 Case 는 이 견적서의 것이 아니다.
 * 견적서에 없는 줄 차례(담당자가 더한 줄)는 건너뛴다 — 견적서에 줄을 더하지 않는다.
 */
export function pickSmtPartSelections(
  lineRefs: ReadonlyMap<number, readonly string[]>,
  rows: readonly SmtPartCaseRow[],
): SmartsmtPartSelection[] {
  if (lineRefs.size === 0) return [];
  const seen = new Set<number>();
  const out: SmartsmtPartSelection[] = [];
  for (const row of rows) {
    if (seen.has(row.rowIdx)) return [];
    seen.add(row.rowIdx);
    const refs = lineRefs.get(row.rowIdx);
    if (refs === undefined) continue;
    const mine = isObject(row.sourceRow) ? refsOf(row.sourceRow.referenceDesignators) : [];
    // REF 가 한쪽에 없으면 견줄 수 없다 — 넘긴다(lib/smartsmt-parts-bom.ts 와 같은 규칙).
    if (mine.length > 0 && refs.length > 0 && (mine.length !== refs.length || mine.some((ref, index) => ref !== refs[index]))) return [];
    const offer = isObject(row.selectedOffer) ? row.selectedOffer : {};
    out.push({
      rowIdx: row.rowIdx,
      mpn: textOf(row.mpn),
      manufacturer: textOf(row.manufacturerName),
      supplier: textOf(offer.supplier) === '' ? null : textOf(offer.supplier),
      supplierSku: textOf(offer.supplierSku) === '' ? null : textOf(offer.supplierSku),
    });
  }
  return out;
}

/** 그 의뢰의 부품 파트에서 지금 고른 부품 — 파트가 없거나 이 견적의 것이 아니면 빈 목록. */
export async function loadSmtPartSelections(
  orderRowId: bigint,
  quoteRowId: bigint,
  envelope: unknown,
): Promise<SmartsmtPartSelection[]> {
  const lineRefs = smtPartLineRefs(envelope);
  if (lineRefs.size === 0) return [];
  const part = await prisma.spSmtPart.findFirst({
    where: { orderRefId: orderRowId, kind: 'parts' },
    select: { refId: true, quoteRefId: true },
  });
  if (part?.quoteRefId !== quoteRowId) return [];
  const rows = await prisma.spBomQuoteItem.findMany({
    where: { quoteId: part.refId },
    orderBy: { rowIdx: 'asc' },
    select: { rowIdx: true, mpn: true, manufacturerName: true, selectedOffer: true, sourceRow: true },
  });
  return pickSmtPartSelections(lineRefs, rows);
}
