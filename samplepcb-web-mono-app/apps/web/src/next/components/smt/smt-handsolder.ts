import { SMARTSMT_PARTS_BLOCK } from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtRefsHeadline } from './smt-nc';
import { smtSourceNote, type SmtSourceNote } from './smt-source';

// 견적 상세의 「수삽」 카드 — smteyes Order 화면의 수삽 카드와 같은 것을 견적서에서 읽는다(docs/SMARTSMT_INTEGRATION.md §12.9).
//
// smteyes: 머리 "12 EA · CON1, CON2 외 8종 · 총 Pin 수 402개" · 100,500원, 펼치면 "수삽 부품" 표(REF · 부품 · 핀 수).
// 부품은 PARTS 부품 줄의 mount=THT(판 11~), 금액 · 핀 수 합은 견적 줄 POST-01(수삽 및 수동 납땜 — 장당 핀 × 단가 × 세트).
// 부품별 핀 수는 견적서 버전 "14" 부터 POST-01 줄의 pins_by_ref([{ ref, pins }] — PCBA 1세트당 핀 수)로 온다(§12.22, 요청 판 0.7 의 1번).
//   · pins null = 담당자가 수삽으로 정했으나 핀 수를 모르는 부품
//   · 합계는 줄의 count 가 기준이다 — 담당자가 핀 수를 고친 견적서는 목록의 합과 다를 수 있다(SmartSMT 문서) → 다르면 알린다
//   · 목록에는 있는데 부품 줄에서 수삽(THT)이 아닌 REF(담당자가 수삽으로 돌린 부품)는 따로 줄을 만들어 보인다
// 버전 "13" 까지는 칸이 없다 — 표의 핀 수 칸은 '—', 합만 보인다.
// 머리의 "12 EA"는 한 장의 수삽 부품 수, "총 Pin 수 402개"는 세트 전부(67 × 6)다 — smteyes 그대로 두고 본문에 나눠 적는다.

export interface SmtHandSolderPin {
  ref: string;
  /** 1세트당 핀 수. null = 핀 수 모름(목록에 null 로 왔거나 목록에 없는 REF). */
  pins: number | null;
  /** 핀 수 목록(pins_by_ref)에 있는 REF 인가. */
  listed: boolean;
}

export interface SmtHandSolderRow {
  refs: string[];
  refsText: string;
  name: string;
  /** spec 에 '표면 실장'(스루홀 없이)이 있는데 수삽으로 잡힌 부품 — 확인 대상. */
  surfaceMount: boolean;
  /** REF 마다의 핀 수 — 핀 수 목록이 온 견적서(버전 "14"~)에서만. 아니면 빈 배열. */
  pins: SmtHandSolderPin[];
  /** 이 줄의 핀 수 합 — 모르는 REF 가 있거나 목록이 없으면 null. */
  pinSum: number | null;
  /** 부품 줄에서는 수삽(THT)이 아닌데 핀 수 목록에 있는 REF 로 만든 줄 — 그 줄의 실장 방식. 아니면 null. */
  otherMount: string | null;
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
  /** 반영본에서 바뀐 금액의 SmartSMT 값(§9.7) — 받은 견적서면 빈 목록. */
  sources: SmtSourceNote[];
  formula: string;
  /** 머리의 hand_solder_pins — 사람이 넣은 장당 핀 수. null 이면 라이브러리 추정. */
  manualPins: number | null;
  code: string;
  /** 부품별 핀 수가 왔는가 — POST-01 의 pins_by_ref 에 값이 있다(버전 "14"~). */
  pinsListed: boolean;
  /** 목록의 핀 수 합(모르는 것은 빼고). 목록이 없으면 null. */
  listedSum: number | null;
  /** 핀 수를 모르는 REF — 목록에 null 로 온 것 · 수삽 줄인데 목록에 없는 것. */
  unknownRefs: string[];
  /** 목록의 합이 줄의 핀 수(count)와 다른가 — 금액은 줄의 핀 수로 계산된다. */
  sumMismatch: boolean;
}

/** 확인할 것의 수 — 표면 실장 표기 부품 + 핀 수 합이 다름 + 핀 수 모르는 부품. 「주요 내용」 줄의 배지. */
export const smtHandSolderWarnCount = (solder: SmtHandSolderView): number =>
  solder.rows.filter((row) => row.surfaceMount).length + (solder.sumMismatch ? 1 : 0) + (solder.unknownRefs.length > 0 ? 1 : 0);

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

  // 부품별 핀 수(버전 "14"~) — REF → 핀 수. 같은 REF 가 두 번 오면 앞의 것을 쓴다.
  const listed = new Map<string, number | null>();
  for (const entry of asArray(line.pins_by_ref)) {
    const ref = isRecord(entry) ? asText(entry.ref) : null;
    if (ref !== null && ref !== '' && isRecord(entry) && !listed.has(ref)) listed.set(ref, asNumber(entry.pins));
  }
  const pinsListed = listed.size > 0;
  const pinsOf = (refs: readonly string[]): { pins: SmtHandSolderPin[]; pinSum: number | null } => {
    if (!pinsListed) return { pins: [], pinSum: null };
    const entries = refs.map((ref) => ({ ref, pins: listed.get(ref) ?? null, listed: listed.has(ref) }));
    return {
      pins: entries,
      pinSum: entries.some((entry) => entry.pins === null) ? null : entries.reduce((sum, entry) => sum + (entry.pins ?? 0), 0),
    };
  };

  const rows: SmtHandSolderRow[] = tht.filter(isRecord).map((entry) => {
    const refs = refsOf(entry.refs);
    const spec = asText(entry.spec) ?? '';
    return {
      refs,
      refsText: smtRefsHeadline(refs),
      name: asText(entry.name) ?? '',
      surfaceMount: SURFACE.test(spec) && !THROUGH.test(spec),
      ...pinsOf(refs),
      otherMount: null,
    };
  });
  // 목록에는 있는데 수삽 줄에 없는 REF — 그 REF 가 든 부품 줄(다른 실장 방식)로 줄을 만든다. 부품 줄에 없으면 REF 만.
  const inRows = new Set(rows.flatMap((row) => row.refs));
  const strays = [...listed.keys()].filter((ref) => !inRows.has(ref));
  if (strays.length > 0) {
    const others = asArray(asRecord(asRecord(parts).detail).lines).filter(isRecord);
    const grouped = new Map<Readonly<Record<string, unknown>> | null, string[]>();
    for (const ref of strays) {
      const owner = others.find((entry) => refsOf(entry.refs).includes(ref)) ?? null;
      grouped.set(owner, [...(grouped.get(owner) ?? []), ref]);
    }
    for (const [owner, refs] of grouped) {
      rows.push({
        refs,
        refsText: smtRefsHeadline(refs),
        name: owner === null ? '' : (asText(owner.name) ?? ''),
        surfaceMount: false,
        ...pinsOf(refs),
        otherMount: owner === null ? '부품 줄에 없음' : (asText(owner.mount) ?? '—'),
      });
    }
  }
  const allPins = rows.flatMap((row) => row.pins);
  const listedSum = pinsListed ? allPins.reduce((sum, entry) => sum + (entry.pins ?? 0), 0) : null;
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
    sources: [smtSourceNote(line, asText(line.item) ?? '수삽')].flatMap((note) => note ?? []),
    formula: asText(line.formula) ?? '',
    manualPins: asNumber(header.hand_solder_pins),
    code: asText(line.code) ?? 'POST-01',
    pinsListed,
    listedSum,
    unknownRefs: allPins.filter((entry) => entry.pins === null).map((entry) => entry.ref),
    sumMismatch: listedSum !== null && pins !== null && listedSum !== pins,
  };
}
