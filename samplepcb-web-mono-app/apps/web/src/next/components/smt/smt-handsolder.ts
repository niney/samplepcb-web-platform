import { SMARTSMT_PARTS_BLOCK } from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtRefsHeadline } from './smt-nc';

// 견적 상세의 「수삽」 카드 — smteyes Order 화면의 수삽 카드와 같은 것을 견적서에서 읽는다(docs/SMARTSMT_INTEGRATION.md §12.9).
//
// smteyes: 머리 "12 EA · CON1, CON2 외 8종 · 총 Pin 수 402개" · 100,500원, 펼치면 "수삽 부품" 표(REF · 부품 · 핀 수).
// 부품은 PARTS 부품 줄의 mount=THT(판 11~), 금액 · 핀 수 합은 견적 줄 POST-01(수삽 및 수동 납땜 — 장당 핀 × 단가 × 세트).
// ⚠ 부품별 핀 수는 견적서에 없다(smteyes 화면에만, POST-01 의 refs · breakdown 은 빈 배열) — 표의 핀 수 칸은 '—', 합만 보인다(§12.4).
// 머리의 "12 EA"는 한 장의 수삽 부품 수, "총 Pin 수 402개"는 세트 전부(67 × 6)다 — smteyes 그대로 두고 본문에 나눠 적는다.

export interface SmtHandSolderRow {
  refs: string[];
  refsText: string;
  name: string;
  /** spec 에 '표면 실장'(스루홀 없이)이 있는데 수삽으로 잡힌 부품 — 확인 대상. */
  surfaceMount: boolean;
}

export interface SmtHandSolderView {
  rows: SmtHandSolderRow[];
  /** 한 장의 수삽 부품 수(REF 합). 부품 줄이 없으면 null. */
  partCount: number | null;
  /** 'CON1, CON2 외 8종' — 앞 두 줄의 REF + 나머지 줄 수(smteyes 꼴). */
  headline: string | null;
  /** 장당 핀 수(POST-01 count) · 세트 · 총 핀 수. */
  pinsPerPcba: number | null;
  sets: number | null;
  totalPins: number | null;
  unitPrice: number | null;
  amount: number | null;
  formula: string;
  /** 머리의 hand_solder_pins — 사람이 넣은 장당 핀 수. null 이면 라이브러리 추정. */
  manualPins: number | null;
  code: string;
}

const refsOf = (value: unknown): string[] =>
  asArray(value).flatMap((ref) => (typeof ref === 'string' && ref !== '' ? [ref] : []));

// 표면 실장 표기(한 · 영) — 스루홀 · Through Hole 이 함께 있으면 혼합(USB-C 처럼)이라 보지 않는다.
const SURFACE = /(표면\s*실장|surface\s*mount|\bSMD\b)/i;
const THROUGH = /(스루\s*홀|through[\s-]*hole|\bTHT\b|\bDIP\b)/i;

/** 견적서의 수삽 — 수삽 줄(POST-01)도 수삽 부품도 없으면 null(카드를 그리지 않는다). */
export function readSmtHandSolder(envelope: Readonly<Record<string, unknown>>): SmtHandSolderView | null {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const line = asRecord(asArray(quote.lines).find((entry) => isRecord(entry) && entry.code === 'POST-01'));
  const parts = asArray(asRecord(quote.integrated).blocks).find(
    (entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK,
  );
  const tht = asArray(asRecord(asRecord(parts).detail).lines).filter((entry) => isRecord(entry) && entry.mount === 'THT');
  const pins = asNumber(line.count);
  if (tht.length === 0 && (pins ?? 0) === 0) return null;

  const rows: SmtHandSolderRow[] = tht.filter(isRecord).map((entry) => {
    const refs = refsOf(entry.refs);
    const spec = asText(entry.spec) ?? '';
    return {
      refs,
      refsText: smtRefsHeadline(refs),
      name: asText(entry.name) ?? '',
      surfaceMount: SURFACE.test(spec) && !THROUGH.test(spec),
    };
  });
  const firstRefs = rows.slice(0, 2).flatMap((row) => row.refs);
  const sets = asNumber(quote.quantity);

  return {
    rows,
    partCount: rows.length === 0 ? null : rows.reduce((sum, row) => sum + row.refs.length, 0),
    headline:
      rows.length === 0
        ? null
        : rows.length > 2
          ? `${firstRefs.join(', ')} 외 ${String(rows.length - 2)}종`
          : firstRefs.join(', '),
    pinsPerPcba: pins,
    sets,
    totalPins: pins === null || sets === null ? null : pins * sets,
    unitPrice: asNumber(line.unit_price),
    amount: asNumber(line.amount),
    formula: asText(line.formula) ?? '',
    manualPins: asNumber(header.hand_solder_pins),
    code: asText(line.code) ?? 'POST-01',
  };
}
