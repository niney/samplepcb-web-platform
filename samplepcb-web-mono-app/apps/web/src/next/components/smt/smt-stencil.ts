import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtSourceNote, type SmtSourceNote } from './smt-source';

// 견적 상세의 「메탈마스크」 카드 — smteyes Order 화면의 메탈마스크 카드와 같은 것을 견적서에서 읽는다(docs/SMARTSMT_INTEGRATION.md §12.8).
//
// smteyes: 머리 "TOP/BOTTOM 2개 · 미적용 (안 시킨 공정)" · 0원, 펼치면 "재료비" 표(메탈마스크 제작 · 실장 위치 · 수량 · 단가 · 금액).
// 값은 머리의 metal_mask_supply · metal_mask_sets · assembly_sides 와 견적 줄 STN-01. 메탈마스크를 시켰는지는
// header.processes 에 'stencil' 이 있는가로 정해진다(null = 전부 시킴) — 실견적 5건 모두 그렇다:
// 'stencil' 이 없으면 STN-01 이 "미적용 (안 시킨 공정)" 0원이고, metal_mask_supply 는 그래도 TURNKEY 다.

export interface SmtStencilView {
  /** 이 주문에서 메탈마스크를 시켰는가(processes 에 stencil, 또는 processes 가 없음). */
  ordered: boolean;
  /** SMT 를 시켰는가 — 메탈마스크 없이 조립하는지 알릴 때. */
  smtOrdered: boolean;
  /** 실장 위치 — 양면 'TOP/BOTTOM', 단면 'TOP'. */
  sidesText: string | null;
  sides: string | null;
  sets: number | null;
  supply: string | null;
  code: string;
  item: string;
  formula: string;
  count: number | null;
  countUnit: string;
  unitPrice: number | null;
  amount: number | null;
  /** 반영본에서 바뀐 금액의 SmartSMT 값(§9.7) — 받은 견적서면 빈 목록. */
  sources: SmtSourceNote[];
  /** 요율 stencil.fixed(SET 당). */
  rate: number | null;
  warnings: string[];
}

const SIDES_TEXT: Readonly<Record<string, string>> = { DOUBLE: 'TOP/BOTTOM', SINGLE: 'TOP' };

/** 견적서의 메탈마스크 — 메탈마스크 줄도 조달 칸도 없으면 null(카드를 그리지 않는다). */
export function readSmtStencil(envelope: Readonly<Record<string, unknown>>): SmtStencilView | null {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const line = asRecord(
    asArray(quote.lines).find((entry) => isRecord(entry) && typeof entry.code === 'string' && entry.code.startsWith('STN-')),
  );
  const supply = asText(header.metal_mask_supply);
  if (Object.keys(line).length === 0 && supply === null) return null;

  const processes = Array.isArray(header.processes)
    ? asArray(header.processes).filter((entry): entry is string => typeof entry === 'string')
    : null;
  const ordered = processes === null || processes.includes('stencil');
  const smtOrdered = processes === null || processes.includes('smt');
  const sides = asText(header.assembly_sides);
  const sets = asNumber(header.metal_mask_sets);
  const rate = asNumber(asRecord(header.rates)['stencil.fixed']) ?? asNumber(line.unit_price);
  const count = asNumber(line.count);

  const warnings: string[] = [];
  if (!ordered && smtOrdered) {
    const cost = sets !== null && rate !== null ? ` 시킨다면 ${String(sets)} SET × 요율 ${rate.toLocaleString('ko-KR')}원 = ${(sets * rate).toLocaleString('ko-KR')}원.` : '';
    warnings.push(
      `메탈마스크를 시키지 않았습니다(주문 공정에 없음) — SMT 조립에는 메탈마스크가 필요합니다. 고객이 직접 주는지 확인하세요.${cost}` +
        (supply === 'TURNKEY' ? ' 견적서의 조달 값은 도급(TURNKEY)으로 와 있습니다.' : ''),
    );
  }
  if (ordered && sides === 'DOUBLE' && sets === 1) {
    warnings.push('양면 실장인데 메탈마스크가 1 SET 입니다 — TOP · BOTTOM 두 장이 필요한지 확인하세요.');
  }

  return {
    ordered,
    smtOrdered,
    sidesText: sides === null ? null : (SIDES_TEXT[sides] ?? sides),
    sides,
    sets,
    supply,
    code: asText(line.code) ?? 'STN-01',
    item: asText(line.item) ?? '메탈마스크 제작',
    formula: asText(line.formula) ?? '',
    count,
    countUnit: asText(line.count_unit) ?? '',
    unitPrice: asNumber(line.unit_price),
    amount: asNumber(line.amount),
    sources: [smtSourceNote(line, asText(line.item) ?? '메탈마스크 제작')].flatMap((note) => note ?? []),
    rate,
    warnings,
  };
}
