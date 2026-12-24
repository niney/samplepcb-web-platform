import {
  SMARTSMT_PARTS_BLOCK,
  type AdminSmtPartsBomRowType,
  type AdminSmtPartsBomType,
  type SmartsmtPartsBomState,
  smartsmtLineNcRefs,
  smartsmtNcOverrides,
} from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtSourceNote, type SmtSourceNote } from './smt-source';

// 견적 상세의 「부품 구매」 카드 — smteyes Order 화면의 부품 구매 카드(조달 방식 · 예비품)와 같은 것을 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.6). 부품 줄 전부는 「예상 견적」 창의 BOM 견적서가 보이고, 줄별 수량 · 단가는 「견적 확정」 표의 부품 줄에서 고친다(§9.6 · §12.21).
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
  /** 반영본에서 바뀐 금액의 SmartSMT 값(§9.7) — 받은 견적서면 빈 목록. */
  sources: SmtSourceNote[];
  currency: string | null;
  /** 부품 줄 수(turnkey_line_count, 없으면 줄 수) · REF 수(줄의 REF 합, 없으면 people_mark_keys 수) — smteyes 머리 숫자. */
  total: SmtPartsCount;
  /** 'C1, C2 외 140종' — 첫 줄의 REF + 나머지 줄 수. 줄이 없으면 null. */
  headline: string | null;
  /** 실제로 사는 줄(NC · 제외 줄을 뺀 것) · NC 줄 · 제외 줄(PCB 행 등). 부품 줄이 없으면 null. */
  split: { buy: SmtPartsCount; /** 사는 줄에서 싣지 않는 자리(§29) — buy.refs 에는 들지 않는다. */ buyNcRefs: number; nc: SmtPartsCount; excluded: SmtPartsCount } | null;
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
  // 사는 줄에서 일부 자리만 미실장인 것(§29) — 줄은 사지만 그 자리는 싣지 않는다.
  const overrides = smartsmtNcOverrides(envelope);
  const buyNcRefs = buy.reduce((sum, line) => sum + smartsmtLineNcRefs(line, overrides).length, 0);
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
    sources: [smtSourceNote(block, '부품 구매')].flatMap((note) => note ?? []),
    currency: asText(block.amount_currency) ?? asText(header.currency),
    total: { lines: lineCount, refs: refCount },
    headline:
      firstRefs.length === 0
        ? null
        : lineCount > 1
          ? `${firstRefs.join(', ')} 외 ${String(lineCount - 1)}종`
          : firstRefs.join(', '),
    split:
      lines.length === 0
        ? null
        : { buy: { lines: buy.length, refs: countOf(buy).refs - buyNcRefs }, buyNcRefs, nc: countOf(nc), excluded: countOf(excluded) },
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

// ── 부품 블록 ↔ 우리 BOM 견적(docs/SMARTSMT_INTEGRATION.md §12.17) ─────────────────────────────────────────────
// SmartSMT 는 부품 견적을 사내 BOM API 로 내고 그 번호를 PARTS 블록의 quote_ref 로 싣는다 — 상세 API 가 그 BOM 견적을 찾아
// 줄 순서대로 요약(partsBom)을 준다. 여기서는 견적서의 가격 없는 실장 줄에 같은 줄의 BOM 행(후보 수 · 검토 상태)을 붙인다. 읽기만 한다.

export interface SmtPartsBomLine {
  /** 견적서 부품 줄 번호(0부터). */
  line: number;
  refs: string[];
  name: string;
  spec: string;
  qty: number | null;
  mount: string | null;
  match: string | null;
  /** 같은 줄의 BOM 견적 행 — 줄 대조가 안 되면 null. */
  bom: AdminSmtPartsBomRowType | null;
}

export interface SmtPartsBomLink {
  /** PARTS 블록의 quote_ref. */
  quoteRef: string;
  state: SmartsmtPartsBomState;
  /** 열 수 있는 BOM 견적 번호 — linked · line_mismatch 일 때만. */
  bomId: string | null;
  bomStatus: string | null;
  bomItems: number | null;
  usdKrwRate: number | null;
  /** BOM 견적의 판(updatedAt) — 「부품 품목 확인」이 본 판과 다르면 상세를 다시 읽는다. */
  updatedAt: string | null;
  /** 관리자가 이 BOM 견적의 품목을 확인 · 변경할 수 있는가. */
  editable: boolean;
  /** 견적서를 만든 뒤 BOM 견적의 부품값 합이 바뀌었으면 { 견적서 때 값, 지금 값 } — 같으면 null. */
  drift: { quoted: number; now: number } | null;
}

/** 대체품 줄 — 부품 줄의 substitute 가 빈 글자가 아닌 줄(견적서 버전 "14"~, docs §12.22). */
export interface SmtSubstituteLine {
  /** 견적서 부품 줄 번호(0부터). */
  line: number;
  refs: string[];
  /** 지금 품번(바뀐 부품) · 설명. */
  name: string;
  spec: string;
  /** APPLIED(BOM 견적에서 대체품으로 바뀜) · STAFF_EDIT(담당자가 대체품으로 정함) — 모르는 값도 그대로. */
  kind: string;
  match: string | null;
  /** 원래 품번 — 우리 BOM 견적 원본의 품번(지금 품번과 다를 때만). 줄 대조가 안 됐거나 같으면 null. */
  original: string | null;
}

export interface SmtPartsBomView {
  /** 부품 블록이 가리키는 BOM 견적 — 견적서에 번호가 없거나 서버가 읽지 못했으면 null. */
  link: SmtPartsBomLink | null;
  /** 대체품 표시가 오는 견적서인가(부품 줄에 substitute 칸 — 버전 "14"~) · 대체품 줄. */
  substituteKnown: boolean;
  substitutes: SmtSubstituteLine[];
  /** 견적서 부품 줄 수. */
  lineCount: number;
  /** 가격 없는 실장 줄(NC · 제외 줄은 뺀다). */
  unpriced: SmtPartsBomLine[];
  /** 가격 없는 줄 가운데 — BOM 에 후보가 있는 줄 · 후보도 없는 줄 · BOM 에서는 이미 가격이 붙은 줄(견적서를 만든 뒤 고른 것). */
  withCandidates: number;
  withoutCandidates: number;
  pricedInBom: number;
  /**
   * 관리자 품목 확인 — 줄 대조가 된 견적만(known). required 확인 대상 행 수 · pending 그중 아직 확인하지 않은 행 수.
   * 가격 없는 줄뿐 아니라 BOM 견적의 모든 행을 센다(가격이 있어도 검토 대상인 행이 있다).
   */
  review: { known: boolean; required: number; pending: number };
}

/** 가격 없는 부품 줄 + 같은 줄의 BOM 행. PARTS 블록이 없으면 빈 목록. */
export function readSmtPartsBom(
  envelope: Readonly<Record<string, unknown>>,
  partsBom: AdminSmtPartsBomType | null,
): SmtPartsBomView {
  const quote = asRecord(envelope.quote);
  const block = asArray(asRecord(quote.integrated).blocks).find(
    (entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK,
  );
  const detail = isRecord(block) ? asRecord(block.detail) : {};
  const lines = asArray(detail.lines).filter(isRecord);

  const rows = new Map<number, AdminSmtPartsBomRowType>();
  if (partsBom?.state === 'linked') for (const row of partsBom.rows) rows.set(row.line, row);

  const unpriced: SmtPartsBomLine[] = [];
  const substitutes: SmtSubstituteLine[] = [];
  lines.forEach((line, index) => {
    const kind = asText(line.substitute) ?? '';
    if (kind !== '') {
      const name = asText(line.name) ?? '';
      const original = rows.get(index)?.inputMpn ?? null;
      substitutes.push({
        line: index,
        refs: refsOf(line.refs),
        name,
        spec: asText(line.spec) ?? '',
        kind,
        match: asText(line.match),
        original: original !== null && original !== name ? original : null,
      });
    }
    if (line.mount === 'NC' || line.match === 'EXCLUDED' || asNumber(line.amount) !== null) return;
    unpriced.push({
      line: index,
      refs: refsOf(line.refs),
      name: asText(line.name) ?? '',
      spec: asText(line.spec) ?? '',
      qty: asNumber(line.qty),
      mount: asText(line.mount),
      match: asText(line.match),
      bom: rows.get(index) ?? null,
    });
  });

  const quoted = asNumber(detail.items_total_krw);
  const bom = partsBom?.bom ?? null;
  const joined = unpriced.flatMap((entry) => (entry.bom === null ? [] : [entry.bom]));
  return {
    link:
      partsBom === null
        ? null
        : {
            quoteRef: partsBom.quoteRef,
            state: partsBom.state,
            bomId: bom?.id ?? null,
            bomStatus: bom?.status ?? null,
            bomItems: bom?.itemCount ?? null,
            usdKrwRate: bom?.usdKrwRateUsed ?? null,
            updatedAt: bom?.updatedAt ?? null,
            editable: bom?.editable ?? false,
            drift: bom === null || quoted === null || Math.round(quoted) === bom.itemsTotal ? null : { quoted, now: bom.itemsTotal },
          },
    substituteKnown: lines.some((line) => 'substitute' in line),
    substitutes,
    lineCount: lines.length,
    unpriced,
    withCandidates: joined.filter((row) => row.offer === null && row.candidateCount > 0).length,
    withoutCandidates: joined.filter((row) => row.offer === null && row.candidateCount === 0).length,
    pricedInBom: joined.filter((row) => row.offer !== null).length,
    review: {
      known: rows.size > 0,
      required: [...rows.values()].filter((row) => row.review.required).length,
      pending: [...rows.values()].filter((row) => row.review.required && !row.review.completed).length,
    },
  };
}

// ── BOM 견적의 단가를 확정 금액으로(docs/SMARTSMT_INTEGRATION.md §12.21 — 12.18 의 3단계) ───────────────────────
// 받은 견적서의 부품 줄은 견적서를 만들 때의 BOM 견적 값이다(수량 = BOM 의 주문 수량, 단가 = 선정 구매 조건의 원화 단가 — 2026-12-04 실견적
// 141줄 대조: 가격 있는 89줄이 소수 자리까지 같다). 그 뒤 담당자가 BOM 에서 부품을 고르면 BOM 견적만 바뀐다 — 여기서 달라진 줄을 찾아
// 확정(§9.6 부품 줄 고침)에 넣을 값을 낸다. 화면이 확정 입력(smt-review-draft.ts)에 넣고, 저장은 [임시 저장] · [확정]이 한다.

export interface SmtBomPriceImport {
  /** 부품 줄 번호(0부터) — 확정의 부품 줄 키. */
  key: string;
  /** 넣을 수량 · 단가 — 견적서와 같은 칸은 null(SmartSMT 값 그대로). */
  qty: number | null;
  unitPrice: number | null;
  /** priced = 견적서에는 가격이 없던 줄, changed = 수량 · 단가가 달라진 줄. */
  kind: 'priced' | 'changed';
}

/** 「부품 구매」 카드의 [BOM 단가 가져오기] 줄에 보일 건수 — 화면이 센다. */
export interface SmtPartsPriceImport {
  /** BOM 견적과 줄이 이어졌는가 — 아니면 가져올 수 없다. */
  linked: boolean;
  /** 견적서와 수량 · 단가가 다른 줄 — 그중 견적서에 가격이 없던 줄 · 값이 바뀐 줄 · 아직 확정 입력에 넣지 않은 줄. */
  total: number;
  priced: number;
  changed: number;
  pending: number;
}

/** BOM 견적의 지금 값(주문 수량 · 원화 단가)이 견적서 부품 줄과 다른 줄. 줄 대조가 안 된 견적이면 빈 목록. */
export function readSmtBomPriceImports(
  envelope: Readonly<Record<string, unknown>>,
  partsBom: AdminSmtPartsBomType | null,
): SmtBomPriceImport[] {
  if (partsBom?.state !== 'linked') return [];
  const block = asArray(asRecord(asRecord(envelope.quote).integrated).blocks).find(
    (entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK && entry.included === true,
  );
  const lines = asArray(asRecord(asRecord(block).detail).lines);
  const rows = new Map(partsBom.rows.map((row) => [row.line, row]));
  return lines.flatMap((line, index): SmtBomPriceImport[] => {
    const row = rows.get(index);
    // 사지 않는 줄(NC · 검색 제외 · 수량 0)은 BOM 에 가격이 있어도 가져오지 않는다 — SmartSMT 가 부품비에서 뺀 줄이다.
    if (!isRecord(line) || row === undefined || line.mount === 'NC' || line.match === 'EXCLUDED') return [];
    const qty = asNumber(line.qty);
    const bomPrice = row.offer?.unitPriceKrw ?? null;
    if (qty === null || qty === 0 || !row.included || bomPrice === null) return [];
    // 입력칸이 받는 자리수(소수 여섯째 자리 — smt-sheet.ts parseSheetPrice)로 맞춘다.
    const price = Math.round(bomPrice * 1_000_000) / 1_000_000;
    const quotedPrice = asNumber(line.unit_price);
    const samePrice = quotedPrice !== null && Math.abs(quotedPrice - price) < 0.000_000_5;
    const sameQty = !Number.isInteger(row.orderQty) || row.orderQty < 0 || row.orderQty === qty;
    if (samePrice && sameQty) return [];
    return [
      {
        key: String(index),
        qty: sameQty ? null : row.orderQty,
        unitPrice: samePrice ? null : price,
        kind: quotedPrice === null ? 'priced' : 'changed',
      },
    ];
  });
}
