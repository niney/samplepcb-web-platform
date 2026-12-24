import { SMARTSMT_PARTS_BLOCK, smartsmtLineNcRefs, smartsmtNcOverrides } from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtSourceNote, type SmtSourceNote } from './smt-source';

// 견적 상세의 「SMT 조립」 카드 — smteyes Order 화면의 SMT 조립 카드("SMT 산출 상세내역")와 같은 것을 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.7). 이 카드는 보기만 한다(금액 수정 · 확정 화면은 2026-12-04 에 걷어냈다 — §9).
//
// smteyes 는 SMT 묶음(quote.subtotals 의 label 'SMT')의 줄을 세 덩어리로 보인다(2026-12-04 실측):
//   부품 실장 비용 — 분류 표(칩자재 일반 · 이형자재 · IC · BGA(일반) · BGA(Fine 피치)): 수량(BOM) · 세트 · 총 실장 · 단가 · 금액
//     IC 는 일반 IC + QFN 을 합친 한 줄(단가 '—'). LGA 도 IC 에 넣었다(실견적에 없어 확인 못 함 — 우리 판단).
//   작업 준비 비용 — 티칭 및 초도품 확인 · 피더 작업비 · 릴 연장 작업
//   그 밖의 비용 — 나머지(제조자료 검토 · 실장 프로그램 · 사급 컷테이프 · 지그 · 샘플 최소작업비 · 양면 · 질소)
// smteyes 의 "그 밖의 비용 소계"는 미정 줄(사급 컷테이프)을 세지 않는다 — 우리는 센다(합계의 "확인 필요 2건"과 맞게).

export interface SmtAmountSum {
  /** 금액이 있는 줄의 합. */
  known: number;
  /** 금액이 없는(미정) 줄 수. */
  unknown: number;
}

export interface SmtPlacementRow {
  label: string;
  /** 견적 줄 코드(툴팁). */
  codes: string[];
  /** PCBA 한 장의 실장 수(BOM). */
  count: number | null;
  sets: number | null;
  total: number | null;
  /** 총 실장 수의 단위 — 점 · 개. 섞이면 빈 글자(smteyes 의 IC 처럼). */
  unit: string;
  /** 단가 — 줄이 하나거나 단가가 같을 때만. */
  unitPrice: number | null;
  amount: number | null;
  /** 합친 줄의 내역(IC = 일반 IC + QFN …) — 둘 이상일 때만. */
  parts: { item: string; count: number | null; unit: string; amount: number | null }[];
  /** 반영본에서 바뀐 줄의 SmartSMT 금액(§9.7) — 받은 견적서면 빈 목록. */
  sources: SmtSourceNote[];
}

export interface SmtPrepRow {
  code: string;
  item: string;
  /** '1LOT' · '125릴' · '—'. */
  quantity: string;
  unitPrice: number | null;
  amount: number | null;
  sources: SmtSourceNote[];
}

export interface SmtOtherRow {
  code: string;
  item: string;
  amount: number | null;
  sources: SmtSourceNote[];
}

export interface SmtAssemblyView {
  /** SMT 묶음 합계 — smteyes 머리 "확인 필요 N건 + 금액". */
  total: SmtAmountSum;
  placement: SmtPlacementRow[];
  placementSum: SmtAmountSum;
  prep: SmtPrepRow[];
  prepSum: SmtAmountSum;
  /** 그 밖의 비용 — 0원 줄은 뺀다(smteyes 견적서가 숨기는 '미적용' 줄). */
  others: SmtOtherRow[];
  othersSum: SmtAmountSum;
  sets: number | null;
  sides: string | null;
  /** PCBA 한 장의 실장 점수(part_counts.groups.total). */
  pointsPerPcba: number | null;
  /** 피치를 모르는 채 표준 단가로 계산한 줄이 있으면 — 그 줄들의 REF(합집합, §12.2: SmartSMT 가 줄마다 같은 목록을 싣는다). */
  pitchUnknown: { items: string[]; refs: string[] } | null;
  /** 관리자가 볼 어긋남 — 견적서만으로 셀 수 있는 것(릴 연장에 수삽 줄 · 실장 점수에 수삽 부품 · 사급이 없는데 사급 컷테이프 미정). */
  warnings: string[];
}

interface Line {
  code: string;
  item: string;
  count: number | null;
  unit: string;
  unitPrice: number | null;
  amount: number | null;
  status: string;
  refs: string[];
  source: SmtSourceNote | null;
}

const refsOf = (value: unknown): string[] =>
  asArray(value).flatMap((ref) => (typeof ref === 'string' && ref !== '' ? [ref] : []));

const readLine = (value: unknown): Line | null => {
  if (!isRecord(value)) return null;
  const code = asText(value.code);
  if (code === null || code === '') return null;
  return {
    code,
    item: asText(value.item) ?? code,
    count: asNumber(value.count),
    unit: asText(value.count_unit) ?? '',
    unitPrice: asNumber(value.unit_price),
    amount: asNumber(value.amount),
    status: asText(value.status) ?? '',
    refs: refsOf(value.refs),
    source: smtSourceNote(value, asText(value.item) ?? code),
  };
};

const sourcesOf = (lines: readonly Line[]): SmtSourceNote[] => lines.flatMap((line) => line.source ?? []);

const sumOf = (lines: readonly { amount: number | null }[]): SmtAmountSum => ({
  known: lines.reduce((sum, line) => sum + (line.amount ?? 0), 0),
  unknown: lines.filter((line) => line.amount === null).length,
});

// smteyes 분류 표 — always 는 0 이어도 보인다(smteyes 가 그렇다), 나머지는 수량이 있을 때만.
const PLACEMENT_ROWS: readonly { label: string; codes: readonly string[]; always: boolean }[] = [
  { label: '칩자재 일반', codes: ['SMT-M01A'], always: true },
  { label: '소형 칩', codes: ['SMT-M01S'], always: false },
  { label: '이형자재', codes: ['SMT-M01E'], always: true },
  { label: 'IC', codes: ['SMT-M01B', 'SMT-M01Q', 'SMT-M01QF', 'SMT-M01L', 'SMT-M01LF'], always: true },
  { label: 'BGA(일반)', codes: ['SMT-M01C'], always: true },
  { label: 'BGA(Fine 피치)', codes: ['SMT-M01F'], always: true },
  { label: 'BGA(마이크로 피치)', codes: ['SMT-M01U'], always: false },
  { label: 'BGA 수동 검토', codes: ['SMT-M01R'], always: false },
  { label: '타입 미확인', codes: ['SMT-M01X'], always: false },
];
const PREP_CODES: readonly string[] = ['SMT-P05', 'SMT-P03', 'SMT-P06'];

function placementRow(label: string, lines: readonly Line[], sets: number | null): SmtPlacementRow {
  const counted = lines.filter((line) => (line.count ?? 0) > 0);
  const count = lines.some((line) => line.count !== null) ? lines.reduce((sum, line) => sum + (line.count ?? 0), 0) : null;
  const units = new Set(counted.map((line) => line.unit));
  const prices = new Set(counted.map((line) => line.unitPrice));
  // 단가 — 수량이 있는 줄이 하나면 그 단가, 여럿이면 같을 때만, 없으면 '—'(smteyes 의 0 줄처럼).
  const single = counted.length === 1 ? counted[0] : undefined;
  return {
    label,
    codes: lines.map((line) => line.code),
    count,
    sets,
    total: count === null || sets === null ? null : count * sets,
    unit: units.size === 1 ? ([...units][0] ?? '') : counted.length === 0 ? (lines[0]?.unit ?? '') : '',
    unitPrice: single !== undefined ? single.unitPrice : counted.length > 1 && prices.size === 1 ? ([...prices][0] ?? null) : null,
    amount: lines.some((line) => line.amount === null) ? null : lines.reduce((sum, line) => sum + (line.amount ?? 0), 0),
    parts:
      counted.length > 1
        ? counted.map((line) => ({ item: line.item, count: line.count, unit: line.unit, amount: line.amount }))
        : [],
    sources: sourcesOf(lines),
  };
}

/** 견적서의 SMT 조립 — SMT 줄이 하나도 없으면 null(카드를 그리지 않는다). */
export function readSmtAssembly(envelope: Readonly<Record<string, unknown>>): SmtAssemblyView | null {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const all = asArray(quote.lines).flatMap((entry) => readLine(entry) ?? []);
  const group = asArray(quote.subtotals).find((entry) => isRecord(entry) && entry.label === 'SMT');
  const groupCodes = refsOf(asRecord(group).codes);
  const smt =
    groupCodes.length > 0
      ? all.filter((line) => groupCodes.includes(line.code))
      : all.filter((line) => line.code.startsWith('SMT-') || line.code.startsWith('JIG-'));
  if (smt.length === 0) return null;
  const byCode = new Map(smt.map((line) => [line.code, line]));
  const sets = asNumber(quote.quantity);

  const placementCodes = new Set(PLACEMENT_ROWS.flatMap((row) => row.codes));
  const placement = PLACEMENT_ROWS.flatMap((row) => {
    const lines = row.codes.flatMap((code) => byCode.get(code) ?? []);
    if (lines.length === 0) return [];
    if (!row.always && lines.every((line) => (line.count ?? 0) === 0 && (line.amount ?? 0) === 0)) return [];
    return [placementRow(row.label, lines, sets)];
  });
  const placementLines = smt.filter((line) => placementCodes.has(line.code));

  const prepLines = PREP_CODES.flatMap((code) => byCode.get(code) ?? []);
  const prep = prepLines.map((line) => ({
    code: line.code,
    item: line.item,
    quantity: line.count === null ? '—' : `${String(line.count)}${line.unit}`,
    unitPrice: line.unitPrice,
    amount: line.amount,
    sources: sourcesOf([line]),
  }));

  const otherLines = smt.filter((line) => !placementCodes.has(line.code) && !PREP_CODES.includes(line.code));
  const others = otherLines
    .filter((line) => line.amount === null || line.amount !== 0)
    .map((line) => ({ code: line.code, item: line.item, amount: line.amount, sources: sourcesOf([line]) }));

  const pitchLines = placementLines.filter((line) => line.status === 'ESTIMATED_PITCH');
  const pitchUnknown =
    pitchLines.length === 0
      ? null
      : { items: pitchLines.map((line) => line.item), refs: [...new Set(pitchLines.flatMap((line) => line.refs))] };

  // ── 어긋남 — 부품 줄(판 11~)로 센다 ─────────────────────────────────────────────────
  const warnings: string[] = [];
  const parts = asArray(asRecord(quote.integrated).blocks).find(
    (entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK,
  );
  const partsDetail = asRecord(asRecord(parts).detail);
  const partLines = asArray(partsDetail.lines).filter(isRecord);
  // SmartSMT 가 릴 · 실장 점수를 세는 줄 = NC 가 아니고 REF 가 있는 부품 줄(판 13 · 판 11 실견적에서 숫자가 맞는다).
  const mounted = partLines.filter((line) => line.mount !== 'NC' && refsOf(line.refs).length > 0);
  const tht = mounted.filter((line) => line.mount === 'THT');
  const thtRefs = tht.reduce((sum, line) => sum + refsOf(line.refs).length, 0);
  const reel = byCode.get('SMT-P06');
  const reelCount = reel?.count ?? null;
  if (reelCount !== null && tht.length > 0 && reelCount === mounted.length) {
    warnings.push(
      `릴 연장 ${String(reelCount)}릴은 부품 줄 수와 같습니다 — 수삽 줄 ${String(tht.length)}줄이 들어 있습니다(SMT 줄 ${String(mounted.length - tht.length)}).`,
    );
  }
  const points = asNumber(asRecord(asRecord(quote.part_counts).groups).total);
  // 실장하는 줄에서 일부 자리만 미실장인 것은 점수에 들지 않는다(§29).
  const overrides = smartsmtNcOverrides(envelope);
  const mountedRefs = mounted.reduce((sum, line) => sum + refsOf(line.refs).length - smartsmtLineNcRefs(line, overrides).length, 0);
  if (points !== null && thtRefs > 0 && points === mountedRefs) {
    warnings.push(
      `실장 점수 ${String(points)}점에 수삽 부품 ${String(thtRefs)}개가 들어 있습니다(SMT ${String(points - thtRefs)}점) — 샘플 최소작업비보다 크면 수삽비와 겹칩니다.`,
    );
  }
  const cutTape = byCode.get('SMT-P04');
  const customerLines = asNumber(partsDetail.customer_line_count);
  if (cutTape?.amount === null && header.parts_supply === 'TURNKEY' && (customerLines ?? 0) === 0) {
    warnings.push(`사급 부품이 없는데(도급만) ${cutTape.item}가 미정입니다 — 사급이 없으니 0원이 맞습니다.`);
  }

  return {
    total: sumOf(smt),
    placement,
    placementSum: sumOf(placementLines),
    prep,
    prepSum: sumOf(prepLines),
    others,
    othersSum: sumOf(otherLines),
    sets,
    sides: asText(header.assembly_sides),
    pointsPerPcba: points,
    pitchUnknown,
    warnings,
  };
}
