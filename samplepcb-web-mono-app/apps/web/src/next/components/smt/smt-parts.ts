import { SMARTSMT_PARTS_BLOCK } from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';

// 견적 상세의 「부품 구매」 카드 — smteyes Order 화면의 부품 구매 카드(조달 방식 · 예비품)와 같은 것을 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.6). 이 카드는 보기만 한다 — 부품 줄 전부는 「예상 견적」 창의 BOM 견적서가 보인다(부품 줄 편집은 2026-12-04 에 걷어냈다 — §9.6).
//
// smteyes 머리의 "141종 · 695개"는 부품 줄 전부(NC 줄 · PCB 행 포함)와 그 REF 수다 — 같은 숫자를 보이고,
// 실제로 사는 것(실장 줄)이 몇 종 · 몇 개인지를 따로 나눠 보인다(§12.2: 141 = 구매 125 + NC 15 + PCB 행 1).
// 판 9 처럼 부품 줄이 없으면 detail 의 집계 칸(turnkey_line_count · uncosted_*)만 쓴다.

export interface SmtPartsCount {
  lines: number;
  refs: number;
}

export interface SmtPartsCardView {
  /** false = 이 주문에서 부품을 사지 않음(included=false — 사유 NOT_ORDERED · CUSTOMER_SUPPLIED …). 카드는 머리 한 줄. */
  ordered: boolean;
  amount: number | null;
  currency: string | null;
  /** 부품 줄 수(turnkey_line_count, 없으면 줄 수) · REF 수(줄의 REF 합, 없으면 people_mark_keys 수) — smteyes 머리 숫자. */
  total: SmtPartsCount;
  /** 'C1, C2 외 140종' — 첫 줄의 REF + 나머지 줄 수. 줄이 없으면 null. */
  headline: string | null;
  /** 실제로 사는 줄(NC · 제외 줄을 뺀 것) · NC 줄 · 제외 줄(PCB 행 등). 부품 줄이 없으면 null. */
  split: { buy: SmtPartsCount; nc: SmtPartsCount; excluded: SmtPartsCount } | null;
  /** 가격이 없는 실장 줄 — 부품 금액에 들어 있지 않다. names 는 앞 몇 개. */
  unpriced: { lines: number; refs: number; names: string[] };
  /** 실장 줄의 부품 검색 결과(MATCHED · REVIEW · UNMATCHED · NOSTOCK …) 건수 — 줄이 없으면 빈 목록. */
  matches: { code: string; lines: number }[];
  /** 사급(고객 제공) — 줄 수 · REF. */
  customer: { lines: number; refs: string[] };
  quoteRef: string | null;
  sets: number | null;
  perSet: number | null;
  itemsTotal: number | null;
  shippingFee: number | null;
  managementFee: number | null;
  /** NC 라서 부품비에서 뺀 금액(부품값 합 − 블록 금액). 없으면 null. */
  ncRemoved: number | null;
  fx: { currency: string; rate: number; source: string | null; at: string | null } | null;
  reason: string | null;
  valuation: string | null;
  completeness: string | null;
  /** 부품 형태(user_edits.preorder.parts_form — reel …). */
  partsForm: string | null;
}

const refsOf = (value: unknown): string[] =>
  asArray(value).flatMap((ref) => (typeof ref === 'string' && ref !== '' ? [ref] : []));

const countOf = (lines: readonly Readonly<Record<string, unknown>>[]): SmtPartsCount => ({
  lines: lines.length,
  refs: lines.reduce((sum, line) => sum + refsOf(line.refs).length, 0),
});

// 부품 검색 결과의 보이는 순서 — 찾음 → 검토 필요 → 못 찾음 → 재고 없음 → 그 밖.
const MATCH_ORDER: readonly string[] = ['MATCHED', 'REVIEW', 'UNMATCHED', 'NOSTOCK'];
const matchRank = (code: string): number => {
  const index = MATCH_ORDER.indexOf(code);
  return index === -1 ? MATCH_ORDER.length : index;
};

/** 견적서의 부품 구매 — PARTS 블록이 없으면 null(카드를 그리지 않는다). 사지 않는 주문은 ordered=false. */
export function readSmtPartsCard(envelope: Readonly<Record<string, unknown>>): SmtPartsCardView | null {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const block = asArray(asRecord(quote.integrated).blocks).find(
    (entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK,
  );
  if (!isRecord(block)) return null;
  const detail = asRecord(block.detail);
  const lines = asArray(detail.lines).filter(isRecord);
  const edits = asRecord(header.user_edits);

  const nc = lines.filter((line) => line.mount === 'NC');
  const excluded = lines.filter((line) => line.mount !== 'NC' && line.match === 'EXCLUDED');
  const buy = lines.filter((line) => line.mount !== 'NC' && line.match !== 'EXCLUDED');
  const unpricedLines = buy.filter((line) => asNumber(line.amount) === null);

  const matchCounts = new Map<string, number>();
  for (const line of buy) {
    const code = asText(line.match) ?? '';
    if (code !== '') matchCounts.set(code, (matchCounts.get(code) ?? 0) + 1);
  }

  const lineCount = asNumber(detail.turnkey_line_count) ?? lines.length;
  const refCount = lines.length > 0 ? countOf(lines).refs : Object.keys(asRecord(edits.people_mark_keys)).length;
  const firstRefs = lines.length > 0 ? refsOf(lines[0]?.refs) : [];

  const amount = asNumber(block.amount);
  const itemsTotal = asNumber(detail.items_total_krw);
  const fxRate = asNumber(block.fx_rate);
  const sourceCurrency = asText(block.source_currency);

  return {
    ordered: block.included === true,
    amount,
    currency: asText(block.amount_currency) ?? asText(header.currency),
    total: { lines: lineCount, refs: refCount },
    headline:
      firstRefs.length === 0
        ? null
        : lineCount > 1
          ? `${firstRefs.join(', ')} 외 ${String(lineCount - 1)}종`
          : firstRefs.join(', '),
    split: lines.length === 0 ? null : { buy: countOf(buy), nc: countOf(nc), excluded: countOf(excluded) },
    unpriced:
      lines.length > 0
        ? {
            lines: unpricedLines.length,
            refs: countOf(unpricedLines).refs,
            names: unpricedLines.slice(0, 5).map((line) => asText(line.name) ?? refsOf(line.refs).join(', ')),
          }
        : { lines: asNumber(detail.uncosted_line_count) ?? 0, refs: refsOf(detail.uncosted_refs).length, names: [] },
    matches: [...matchCounts.entries()]
      .map(([code, count]) => ({ code, lines: count }))
      .sort((a, b) => matchRank(a.code) - matchRank(b.code)),
    customer: { lines: asNumber(detail.customer_line_count) ?? 0, refs: refsOf(detail.customer_refs) },
    quoteRef: asText(block.quote_ref),
    sets: asNumber(block.source_qty),
    perSet: asNumber(block.display_only_unit_price),
    itemsTotal,
    shippingFee: asNumber(detail.shipping_fee_krw),
    managementFee: asNumber(detail.management_fee_krw),
    ncRemoved: itemsTotal !== null && amount !== null && itemsTotal > amount ? itemsTotal - amount : null,
    fx:
      fxRate === null || sourceCurrency === null
        ? null
        : { currency: sourceCurrency, rate: fxRate, source: asText(block.fx_source), at: asText(block.fx_at) },
    reason: asText(block.reason),
    valuation: asText(block.valuation),
    completeness: asText(block.completeness),
    partsForm: asText(asRecord(edits.preorder).parts_form),
  };
}
