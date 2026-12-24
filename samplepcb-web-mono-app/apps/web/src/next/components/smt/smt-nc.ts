import { SMARTSMT_PARTS_BLOCK, smartsmtLineNcRefs, smartsmtNcOverrides } from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';

// 견적 상세의 「NC」 카드 — smteyes Order 화면의 NC 카드(미실장 · 구매 · 실장비 제외)와 같은 것을 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.5).
//
// 줄은 PARTS 블록 detail.lines 의 mount=NC(판 11 부터)와, 실장하는 줄에서 일부 자리만 미실장인 것(판 19 는 줄의 nc_refs, 그 앞은
// 고객이 바꾼 nc_overrides — 계약 smartsmtLineNcRefs, §29). 그 앞 견적서(판 9)에는 부품 줄이 없어
// input_warnings 의 PART_NC_NOT_BOUGHT 묶음(item_id · ref)으로 REF 만 보인다(품번은 모른다).
// smteyes 표는 REF · PART(품번 + 제조사) 두 칸이다 — 제조사는 spec 의 ' / ' 앞(smteyes 와 같은 규칙: 'Walsin … / 0.1 µF …').
// 관리자에게는 두 가지를 더 보인다: 공급처 견적이 있어 부품비에서 뺀 금액(PART_NC_PRICED_BY_SUPPLIER.was_krw),
// BOM 값 끝에 미실장 표기(_NI 등)가 있는데 실장으로 잡힌 부품(people_mark_keys — SmartSMT 가 놓친 것, 2026-12-04 실견적의 P2).

export interface SmtNcRow {
  refs: string[];
  /** 품번(부품 줄의 name). 판 9 처럼 줄이 없으면 빈 글자. */
  name: string;
  /** 제조사 — spec 의 ' / ' 앞. 없으면 null. */
  maker: string | null;
  spec: string;
  /** 공급처 견적이 있어 부품비에서 뺀 금액(원). 없으면 null. */
  removedKrw: number | null;
  /** 같은 줄에서 실장하는 나머지 자리 수 — 줄이 통째로 미실장이면 0. */
  mountedRefs: number;
}

export interface SmtNcView {
  /** 줄을 어디서 읽었나 — 부품 줄(판 11~) · 경고 묶음(판 9). */
  source: 'lines' | 'warnings';
  rows: SmtNcRow[];
  refCount: number;
  /** 'C12, C128, C41 외 71개' — smteyes 카드 머리와 같은 꼴. */
  headline: string;
  /** 뺀 금액의 합 · 줄 수 — 공급처 견적이 있던 NC 줄만. 없으면 null. */
  removed: { krw: number; lines: number } | null;
  /** 부품비 차감 전 → 후(detail.items_total_krw → 블록 금액) — 둘 다 있고 전이 클 때만. */
  partsBefore: number | null;
  partsAfter: number | null;
  /** BOM 값 끝에 미실장 표기가 있는데 실장으로 잡힌 부품. */
  markedButMounted: { ref: string; value: string; name: string; mount: string | null }[];
}

const refsOf = (value: unknown): string[] =>
  asArray(value).flatMap((ref) => (typeof ref === 'string' && ref !== '' ? [ref] : []));

/** REF 묶음의 열쇠 — 순서와 무관하게 같은 묶음을 찾는다(경고 묶음 ↔ 부품 줄). */
const refsKey = (refs: readonly string[]): string => [...refs].sort().join(',');

/** 'C12, C128, C41 외 71개' — 앞 셋 + 나머지 개수. */
export const smtRefsHeadline = (refs: readonly string[], shown = 3): string =>
  refs.length <= shown ? refs.join(', ') : `${refs.slice(0, shown).join(', ')} 외 ${String(refs.length - shown)}개`;

const makerOf = (spec: string): string | null => {
  const index = spec.indexOf(' / ');
  return index > 0 ? spec.slice(0, index).trim() : null;
};

// BOM 값 끝의 미실장 표기 — 이 고객 BOM 은 '_NI'(Not Installed). 흔한 표기 몇 개를 함께 본다.
const NOT_MOUNTED_MARK = /[_\-\s](ni|nc|dnp|dni|nm)$/i;

interface WarningItem {
  refs: string[];
  wasKrw: number | null;
}

const warningItems = (warnings: readonly unknown[], kind: string): WarningItem[] => {
  const group = warnings.find((entry) => isRecord(entry) && entry.kind === kind);
  return asArray(asRecord(group).items).flatMap((item) =>
    isRecord(item) ? [{ refs: refsOf(item.ref), wasKrw: asNumber(item.was_krw) }] : [],
  );
};

/** 견적서의 NC — NC 가 하나도 없으면 null(카드를 그리지 않는다, smteyes 도 NC 가 있을 때만 카드가 있다). */
export function readSmtNc(envelope: Readonly<Record<string, unknown>>): SmtNcView | null {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const warnings = asArray(quote.input_warnings);
  const parts = asArray(asRecord(quote.integrated).blocks).find(
    (entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK,
  );
  const detail = asRecord(asRecord(parts).detail);
  const lines = asArray(detail.lines).filter(isRecord);

  const priced = new Map(
    warningItems(warnings, 'PART_NC_PRICED_BY_SUPPLIER').map((item) => [refsKey(item.refs), item.wasKrw]),
  );
  const overrides = smartsmtNcOverrides(envelope);
  const fromLines = lines.flatMap((line) => {
    const refs = smartsmtLineNcRefs(line, overrides);
    return line.mount === 'NC' || refs.length > 0 ? [{ line, refs }] : [];
  });
  const rows: SmtNcRow[] =
    fromLines.length > 0
      ? fromLines.map(({ line, refs }) => {
          const spec = asText(line.spec) ?? '';
          const mountedRefs = refsOf(line.refs).length - refs.length;
          return { refs, name: asText(line.name) ?? '', maker: makerOf(spec), spec, removedKrw: priced.get(refsKey(refs)) ?? null, mountedRefs };
        })
      : warningItems(warnings, 'PART_NC_NOT_BOUGHT').map((item) => ({
          refs: item.refs,
          name: '',
          maker: null,
          spec: '',
          removedKrw: priced.get(refsKey(item.refs)) ?? null,
          mountedRefs: 0,
        }));
  if (rows.length === 0) return null;

  const allRefs = rows.flatMap((row) => row.refs);
  const removedRows = rows.filter((row) => row.removedKrw !== null);
  const removedKrw = removedRows.reduce((sum, row) => sum + (row.removedKrw ?? 0), 0);
  const before = asNumber(detail.items_total_krw);
  const after = asNumber(asRecord(parts).amount);

  // 미실장 표기인데 실장으로 잡힌 부품 — people_mark_keys {REF: [REF, 풋프린트, 값]}(SmartSMT 가 소문자로 싣는다).
  const ncRefs = new Set(allRefs);
  const lineOf = (ref: string): Readonly<Record<string, unknown>> | undefined =>
    lines.find((line) => refsOf(line.refs).includes(ref));
  const markedButMounted = Object.entries(asRecord(asRecord(header.user_edits).people_mark_keys)).flatMap(([ref, mark]) => {
    const value = asText(asArray(mark)[2]) ?? '';
    if (ncRefs.has(ref) || !NOT_MOUNTED_MARK.test(value)) return [];
    const line = lineOf(ref);
    return [{ ref, value, name: asText(line?.name) ?? '', mount: asText(line?.mount) }];
  });

  return {
    source: fromLines.length > 0 ? 'lines' : 'warnings',
    rows,
    refCount: allRefs.length,
    headline: smtRefsHeadline(allRefs),
    removed: removedRows.length === 0 ? null : { krw: removedKrw, lines: removedRows.length },
    partsBefore: before !== null && after !== null && before > after ? before : null,
    partsAfter: before !== null && after !== null && before > after ? after : null,
    markedButMounted,
  };
}
