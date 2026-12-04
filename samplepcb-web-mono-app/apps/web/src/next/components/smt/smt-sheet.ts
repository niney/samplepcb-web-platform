import { SMARTSMT_BLOCK_LABELS, SMARTSMT_PARTS_BLOCK, smartsmtLabel } from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord, valueText } from './smt-envelope';
import { readSmtPcb } from './smt-pcb';

// 견적서 표의 줄 — SmartSMT 「통합 견적서」와 같은 순서로 읽는다(2026-11-19 화면 실측). 「견적 확정」 표(SmtQuoteSheet)와 「예상 견적」 창(smt-estimate.ts)이 쓴다.
//
//   PCB · 부품(이 주문에서 사는 블록) → 견적 줄을 묶음별로(quote.subtotals 의 label · codes:
//   메탈마스크 / SMT / 수삽 및 후공정 / 검사 · 시험 · 프로그램 / 완제품 조립 · 포장) → 기타(간접비 · 기업이윤 · 배송)
//
// 여기서는 줄을 읽기만 한다. 금액 계산은 계약의 computeSmartsmtSheet 가 한다(서버와 같은 함수) — 입력 상태는 smt-review-draft.ts.
// 견적서는 바깥 JSON 이라 칸이 없거나 모양이 달라도 죽지 않게 타입 가드로 읽는다.

export interface SmtSheetRow {
  /** line = 견적 줄(quote.lines), block = 통합 합계 블록(PCB · PARTS · SHIPPING …). */
  kind: 'line' | 'block';
  /** 고친 금액의 키 — 줄은 code, 블록은 block. */
  key: string;
  item: string;
  /** 줄의 식 · 블록의 설명. */
  formula: string;
  count: number | null;
  countUnit: string;
  unitPrice: number | null;
  /** SmartSMT 가 계산해 온 금액. null = 미정. */
  original: number | null;
  /** 줄 상태(lines[].status — 빈 글자 = 확정). 블록은 null. */
  status: string | null;
  /** 수량이 0 이라 SmartSMT 견적서에도 나오지 않는 줄("미적용") — 기본으로 접어 둔다. */
  idle: boolean;
}

export interface SmtSheetGroup {
  key: string;
  label: string;
  rows: SmtSheetRow[];
}

export interface SmtSheet {
  /** 이 주문에서 사는 블록 중 PCB · 부품 — 표의 맨 위. */
  blocks: SmtSheetRow[];
  /** 견적 줄 — 묶음별. */
  groups: SmtSheetGroup[];
  /** 기타에 놓는 블록(배송 등 — PCB · 부품이 아닌 것). */
  extras: SmtSheetRow[];
}

const TOP_BLOCKS: readonly string[] = ['PCB', 'PARTS'];

const readLine = (value: unknown): SmtSheetRow | null => {
  if (!isRecord(value)) return null;
  const code = asText(value.code);
  if (code === null || code === '') return null;
  const count = asNumber(value.count);
  const original = asNumber(value.amount);
  return {
    kind: 'line',
    key: code,
    item: valueText(value.item),
    formula: asText(value.formula) ?? '',
    count,
    countUnit: asText(value.count_unit) ?? '',
    unitPrice: asNumber(value.unit_price),
    original,
    status: asText(value.status),
    idle: count === 0 && original === 0,
  };
};

const readBlock = (value: unknown): SmtSheetRow | null => {
  if (!isRecord(value) || value.included !== true) return null;
  const name = asText(value.block);
  if (name === null || name === '') return null;
  return {
    kind: 'block',
    key: name,
    item: smartsmtLabel(SMARTSMT_BLOCK_LABELS, name),
    formula: '',
    count: asNumber(value.source_qty),
    countUnit: asText(value.source_qty_unit) ?? '',
    unitPrice: asNumber(value.display_only_unit_price),
    original: asNumber(value.amount),
    status: null,
    idle: false,
  };
};

export function readSmtSheet(envelope: Readonly<Record<string, unknown>>): SmtSheet {
  const quote = asRecord(envelope.quote);
  const lines = asArray(quote.lines).flatMap((entry) => readLine(entry) ?? []);
  const blocks = asArray(asRecord(quote.integrated).blocks).flatMap((entry) => readBlock(entry) ?? []);

  // 묶음 — SmartSMT 가 실어 온 소계(label · codes)를 따른다. 어느 묶음에도 없는 줄은 맨 끝 '그 밖의 줄'.
  const placed = new Set<string>();
  const groups: SmtSheetGroup[] = [];
  for (const [index, entry] of asArray(quote.subtotals).entries()) {
    if (!isRecord(entry)) continue;
    const codes = asArray(entry.codes).flatMap((code) => (typeof code === 'string' ? [code] : []));
    const rows = codes.flatMap((code) => {
      const line = placed.has(code) ? undefined : lines.find((row) => row.key === code);
      if (line === undefined) return [];
      placed.add(code);
      return [line];
    });
    if (rows.length > 0) groups.push({ key: `subtotal-${String(index)}`, label: valueText(entry.label), rows });
  }
  const rest = lines.filter((line) => !placed.has(line.key));
  if (rest.length > 0) groups.push({ key: 'rest', label: groups.length === 0 ? '견적 줄' : '그 밖의 줄', rows: rest });

  // PCB 줄은 smteyes 통합 견적서처럼 'PCB 제작 · 6층 · …' 과 장 수를 보인다(블록에는 사양이 없어 머리의 사양에서 읽는다).
  const pcb = readSmtPcb(envelope);
  const top = blocks
    .filter((block) => TOP_BLOCKS.includes(block.key))
    .map((block) =>
      block.key !== 'PCB' || pcb === null
        ? block
        : {
            ...block,
            item: 'PCB 제작',
            formula: pcb.summary,
            count: block.count ?? pcb.qty,
            countUnit: block.countUnit !== '' ? block.countUnit : pcb.qty === null ? '' : '장',
          },
    );

  return {
    blocks: top,
    groups,
    extras: blocks.filter((block) => !TOP_BLOCKS.includes(block.key)),
  };
}

// ── 부품 줄(판 11 부터 오는 PARTS.detail.lines) ───────────────────────────────────────────

export interface SmtPartRow {
  /** 줄 번호(0부터) — 고친 값의 키. 계약 readSmartsmtSheetInput 의 partLines[].key 와 같은 번호다. */
  key: string;
  /** 자리 이름(REF) — 'R1, R2'. */
  refs: string;
  name: string;
  spec: string;
  /** 실장 방식(SMT · THT · NC). */
  mount: string | null;
  /** 조달(TURNKEY · CUSTOMER). */
  supply: string | null;
  /** 부품 검색 결과(MATCHED · REVIEW …). */
  match: string | null;
  qty: number | null;
  /** 단가(원, 소수 가능). null = 가격 없음. */
  unitPrice: number | null;
  /** SmartSMT 가 낸 금액. null = 가격 없음. */
  original: number | null;
  /** 싣지 않는 자리(NC)거나 수량 0 인 줄 — 기본으로 접어 둔다. */
  idle: boolean;
}

/** 부품 줄을 읽는다 — 부품을 이 주문에서 살 때만. 옛 견적서(판 11 앞)에는 없다(빈 목록). */
export function readSmtPartRows(envelope: Readonly<Record<string, unknown>>): SmtPartRow[] {
  const blocks = asArray(asRecord(asRecord(envelope.quote).integrated).blocks);
  const parts = blocks.find((entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK && entry.included === true);
  return asArray(asRecord(asRecord(parts).detail).lines).flatMap((entry, index) => {
    if (!isRecord(entry)) return [];
    const qty = asNumber(entry.qty);
    const original = asNumber(entry.amount);
    const mount = asText(entry.mount);
    return [{
      key: String(index),
      refs: asArray(entry.refs).filter((ref): ref is string => typeof ref === 'string').join(', '),
      name: asText(entry.name) ?? '',
      spec: asText(entry.spec) ?? '',
      mount,
      supply: asText(entry.supply),
      match: asText(entry.match),
      qty,
      unitPrice: asNumber(entry.unit_price),
      original,
      idle: mount === 'NC' || (qty === 0 && (original ?? 0) === 0),
    }];
  });
}

/** 부품 줄 입력칸의 이름 — 수량 · 단가. */
export const partQtyKey = (key: string): string => `part:${key}:qty`;
export const partPriceKey = (key: string): string => `part:${key}:price`;

/** 수량 입력 — 빈 글자는 null(고치지 않음), 0 이상의 정수가 아니면 undefined. 쉼표 · 공백은 뗀다. */
export function parseSheetQty(text: string): number | null | undefined {
  const cleaned = text.replace(/[,\s]/g, '');
  if (cleaned === '') return null;
  if (!/^\d{1,9}$/.test(cleaned)) return undefined;
  const value = Number(cleaned);
  return value <= 100_000_000 ? value : undefined;
}

/** 단가 입력 — 빈 글자는 null, 0 이상의 숫자(소수 여섯째 자리까지 — BOM 견적의 원화 단가가 그렇다)가 아니면 undefined. 쉼표 · 공백 · '원'은 뗀다. */
export function parseSheetPrice(text: string): number | null | undefined {
  const cleaned = text.replace(/[,\s원]/g, '');
  if (cleaned === '') return null;
  if (!/^\d{1,10}(\.\d{1,6})?$/.test(cleaned)) return undefined;
  const value = Number(cleaned);
  return value <= 1_000_000_000 ? value : undefined;
}

/** 입력칸의 글자를 금액으로 — 빈 글자는 null(고치지 않음), 숫자가 아니면 undefined(잘못된 입력). 쉼표 · 공백 · '원'은 뗀다. */
export function parseSheetAmount(text: string): number | null | undefined {
  const cleaned = text.replace(/[,\s원]/g, '');
  if (cleaned === '') return null;
  if (!/^\d{1,13}$/.test(cleaned)) return undefined;
  return Number(cleaned);
}
