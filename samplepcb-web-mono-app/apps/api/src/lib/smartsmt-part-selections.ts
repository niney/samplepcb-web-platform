import type { SmartsmtPartSelectionType, SmartsmtPartsCaseType, SmartsmtPartsPurchaseType } from '@sp/api-contract';
import { neededQty } from '@sp/utils';
import { prisma } from './prisma';

// 담당자가 바꾼 부품을 확정 견적서에 싣기 (docs/SMARTSMT_INTEGRATION.md §14.2).
//
// 견적서 버전 "15" 부터 부품 줄(PARTS.detail.lines)에 `row_idx` · `mpn` · `manufacturer` · `supplier` · `supplier_sku` 가 온다.
// `row_idx` 는 SmartSMT 가 견적을 낸 우리 BOM 견적의 줄 차례(sp_bom_quote_item.rowIdx)다(2026-12-12 실견적 141줄 전부 일치).
// 담당자는 그 의뢰의 부품 파트(BOM 견적의 복제본, §13.8)에서 하던 대로 부품을 바꾼다 — 복제본은 줄 차례를 그대로 옮겨 온다.
// 여기서는 복제본 줄의 지금 선택을 `row_idx` 별로 읽어 준다. 받은 값과 다른 칸만 확정 견적서에서 고쳐진다(계약 applySmartsmtReview).
// 부품이 바뀐 줄은 품명 · 규격도 함께 바뀐다(§31) — 고객이 보는 확정 견적서 창이 그 두 칸을 쓴다.
//
// 엉뚱한 Case 의 값이 실리지 않게 두 가지를 본다 — 하나라도 어긋나면 아무것도 싣지 않는다(부품 줄은 받은 값 그대로):
//   · 그 파트가 **이 견적**으로 만든(또는 이 견적으로 옮겨 온) 것인가(quoteRefId)
//   · 같은 줄 차례의 REF 가 견적서 줄과 같은가
//
// 부품 금액이 그 파트의 확정가면 줄의 수량 · 단가 · 금액도 함께 읽는다(§29.4) — 담당자가 부품을 바꾸거나 세트 수를 다시 센 뒤에도
// 고객에게 가는 견적서의 줄 합계가 부품 금액과 맞게. 협력사 부품도 싣는다(사용자 결정 12-24: 줄 단가는 고객에게 보여도 된다).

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
  description: string | null;
  selectedOffer: unknown;
  sourceRow: unknown;
}

/**
 * 순수 — 같은 줄 차례의 자리(REF)가 견적서와 다른 줄이 하나라도 있는가. 있으면 그 파트의 줄을 견적서에 이을 수 없다.
 * REF 가 한쪽에 없으면 견줄 수 없다 — 넘긴다(lib/smartsmt-parts-bom.ts 와 같은 규칙). 줄 번호가 없는 견적서는 늘 false.
 */
export function smtPartRefsDiffer(lineRefs: ReadonlyMap<number, readonly string[]>, rows: readonly Pick<SmtPartCaseRow, 'rowIdx' | 'sourceRow'>[]): boolean {
  return rows.some((row) => {
    const refs = lineRefs.get(row.rowIdx);
    const mine = isObject(row.sourceRow) ? refsOf(row.sourceRow.referenceDesignators) : [];
    if (refs === undefined || mine.length === 0 || refs.length === 0) return false;
    return mine.length !== refs.length || mine.some((ref, index) => ref !== refs[index]);
  });
}

/**
 * 부품 파트의 줄에서 견적서 줄에 실을 선택을 고른다. 순수 함수.
 * 줄 차례가 겹치거나, 같은 줄 차례의 REF 가 견적서와 다른 줄이 하나라도 있으면 빈 목록 — 그 Case 는 이 견적서의 것이 아니다.
 * 견적서에 없는 줄 차례(담당자가 더한 줄)는 건너뛴다 — 견적서에 줄을 더하지 않는다.
 */
export function pickSmtPartSelections(
  lineRefs: ReadonlyMap<number, readonly string[]>,
  rows: readonly SmtPartCaseRow[],
): SmartsmtPartSelectionType[] {
  if (lineRefs.size === 0 || smtPartRefsDiffer(lineRefs, rows)) return [];
  const seen = new Set<number>();
  const out: SmartsmtPartSelectionType[] = [];
  for (const row of rows) {
    if (seen.has(row.rowIdx)) return [];
    seen.add(row.rowIdx);
    if (!lineRefs.has(row.rowIdx)) continue;
    const offer = isObject(row.selectedOffer) ? row.selectedOffer : {};
    const mpn = textOf(row.mpn);
    const manufacturer = textOf(row.manufacturerName);
    out.push({
      rowIdx: row.rowIdx,
      mpn,
      manufacturer,
      supplier: textOf(offer.supplier) === '' ? null : textOf(offer.supplier),
      supplierSku: textOf(offer.supplierSku) === '' ? null : textOf(offer.supplierSku),
      // SmartSMT 가 우리 BOM 견적으로 적는 것과 같은 표기 — 서버의 12개 견적 1,253줄이 모두 이 모양이었다(12-25).
      name: mpn,
      spec: [manufacturer, textOf(row.description)].filter((text) => text !== '').join(' / '),
    });
  }
  return out;
}

/** 구매 값을 읽는 데 쓰는 파트의 줄 — 고른 부품에 쓰는 칸에 더해. */
export interface SmtPartBuyRow extends SmtPartCaseRow {
  included: boolean;
  bomQty: number;
  orderQty: number;
  lineTotalKrw: number | null;
}

const priceOf = (offer: unknown): number | null =>
  isObject(offer) && typeof offer.unitPriceKrw === 'number' && Number.isFinite(offer.unitPriceKrw) ? offer.unitPriceKrw : null;

/**
 * 순수 — 견적서 줄마다 파트에서 지금 사는 값. 파트에 없는 줄(담당자가 뺐다)과 사지 않는 줄은 bought false 다.
 * 가격을 정하지 못한 줄은 주문 수량이 한 세트 수량으로 남아 있는 옛 파트가 있어, 필요한 수량보다 작게 적지 않는다.
 */
export function pickSmtPartsBuying(
  lineRefs: ReadonlyMap<number, readonly string[]>,
  rows: readonly SmtPartBuyRow[],
  bom: { setQty: number; spareQty: number },
): SmartsmtPartsPurchaseType['lines'] {
  const byIdx = new Map(rows.map((row) => [row.rowIdx, row]));
  return [...lineRefs.keys()].map((rowIdx) => {
    const row = byIdx.get(rowIdx);
    if (row?.included !== true) return { rowIdx, bought: false, qty: 0, unitPrice: null, amount: null };
    const unitPrice = priceOf(row.selectedOffer);
    if (unitPrice === null || row.lineTotalKrw === null) {
      return { rowIdx, bought: true, qty: Math.max(row.orderQty, neededQty(row.bomQty, bom.setQty, bom.spareQty)), unitPrice: null, amount: null };
    }
    return { rowIdx, bought: true, qty: row.orderQty, unitPrice, amount: row.lineTotalKrw };
  });
}

/**
 * 순수 — 견적서에 없는데 사는 줄(담당자가 파트에 더한 부품, §14.2). 고객에게 가는 줄에는 넣지 않으므로 그 금액만큼 줄 합계가 모자란다(§29.5).
 */
export function pickSmtAddedParts(lineRefs: ReadonlyMap<number, readonly string[]>, rows: readonly SmtPartBuyRow[]): { count: number; amount: number } {
  const added = rows.filter((row) => row.included && !lineRefs.has(row.rowIdx));
  return { count: added.length, amount: Math.round(added.reduce((sum, row) => sum + (row.lineTotalKrw ?? 0), 0)) };
}

const NOTHING: SmartsmtPartsCaseType = { selections: [], purchase: null };

/**
 * 그 의뢰의 부품 파트에서 확정 견적서에 실을 것. partsAmount = 확정에 박힌 부품 금액(blockAmounts.PARTS).
 * sameContent — 파트가 앞 견적에 이어진 채여도 내용이 이 견적과 같다고 이미 견준 때(관리자 미리보기, §29.7). 확정할 때는 먼저 잇고 부르므로 쓰지 않는다.
 */
export async function loadSmtPartsOfCase(
  orderRowId: bigint,
  quoteRowId: bigint,
  envelope: unknown,
  partsAmount: number | null,
  options: { sameContent?: boolean } = {},
): Promise<SmartsmtPartsCaseType> {
  const lineRefs = smtPartLineRefs(envelope);
  if (lineRefs.size === 0) return NOTHING;
  const part = await prisma.spSmtPart.findFirst({
    where: { orderRefId: orderRowId, kind: 'parts' },
    select: { refId: true, quoteRefId: true },
  });
  if (part === null || (part.quoteRefId !== quoteRowId && options.sameContent !== true)) return NOTHING;
  const [bom, items] = await Promise.all([
    prisma.spBomQuote.findUnique({
      where: { id: part.refId },
      select: {
        status: true, confirmedTotal: true, setQty: true, spareQty: true, itemsTotal: true,
        shippingFee: true, managementFee: true, confirmedShippingFee: true, confirmedManagementFee: true,
      },
    }),
    prisma.spBomQuoteItem.findMany({
      where: { quoteId: part.refId },
      orderBy: { rowIdx: 'asc' },
      select: {
        rowIdx: true, mpn: true, manufacturerName: true, description: true, selectedOffer: true, sourceRow: true,
        included: true, bomQty: true, orderQty: true, lineTotalKrw: true,
      },
    }),
  ]);
  const rows = items.map((item) => ({ ...item, lineTotalKrw: item.lineTotalKrw === null ? null : Number(item.lineTotalKrw) }));
  const selections = pickSmtPartSelections(lineRefs, rows);
  // 견적서와 맞지 않는 파트(selections 가 비었다)나, 파트의 확정가로 정하지 않은 금액이면 줄을 바꾸지 않는다.
  if (selections.length === 0 || bom?.status !== 'answered' || partsAmount === null || bom.confirmedTotal !== partsAmount) {
    return { selections, purchase: null };
  }
  return {
    selections,
    purchase: {
      sets: bom.setQty + bom.spareQty,
      itemsTotal: bom.itemsTotal,
      // 회신에서 확정한 운송료 · 관리비가 있으면 그 값이다.
      shippingFee: bom.confirmedShippingFee ?? bom.shippingFee,
      managementFee: bom.confirmedManagementFee ?? bom.managementFee,
      uncostedCount: rows.filter((row) => row.included && row.lineTotalKrw === null).length,
      added: pickSmtAddedParts(lineRefs, rows),
      lines: pickSmtPartsBuying(lineRefs, rows, bom),
    },
  };
}
