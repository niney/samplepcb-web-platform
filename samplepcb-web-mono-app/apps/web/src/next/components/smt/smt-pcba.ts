import { SMARTSMT_STRATEGY_LABELS, smartsmtLabel } from '@sp/api-contract';
import { readSmtAnalysis } from './smt-analysis';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtAmount } from './smt-format';
import { readSmtNc } from './smt-nc';

// 견적 상세의 「PCBA Details」 카드 — smteyes Order 화면의 [PCBA Details] 창(주문 정보 · 예상 견적 · PCBA 표)과 같은 것을 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.12).
//
// smteyes 주문 정보: 제작 형태(샘플 · 양산) · 제작 수량("5세트 · 총 6세트 (제작 5 + 예비 1)") · 전체 핀 수("1,408핀 · 1장", "21줄 (22개) 모름") ·
//   수삽 핀 수("자동 · 67핀 · 1장") / 예상 견적: Lead Time · 합계 (VAT 별도) 참고값.
//   ⚠ 전체 핀 수 · 핀 수 모름 줄 · Lead Time 은 견적서에 없다(§12.4) — "견적서에 없음".
// smteyes PCBA 표: PCB 제작 · 부품 구매 · Placement · Program / Setup · Stencil · Double Side / Fine Pitch · Hand Solder · 검사비 ·
//   그 밖 후공정 · 운송비 · 간접비 · 기업이윤 · 합계. smteyes 는 SMT 묶음 합계(1,110,000)를 Placement 한 줄에 넣고 Program / Setup ·
//   Stencil · Double Side 금액을 비운다(§12.2) — 여기서는 견적 줄 코드로 나눠 각 줄에 넣는다(줄의 합 = 공급가액):
//   Placement = SMT-M01* + SMT-MIN(샘플 최소작업비), Program / Setup = SMT-P*, Stencil = STN- · JIG-, Double Side / Fine Pitch = SMT-M02(양면 가산 —
//   미세피치 단가는 Placement 의 미세피치 줄에 있다), Hand Solder = POST-01, 검사비 = QA-, 그 밖 후공정 = 나머지(질소 · 분할 · 코팅 · 세척 · 조립 · 포장).
//   나눈 기준은 우리 판단이다.

export interface SmtPcbaRow {
  key: string;
  label: string;
  /** 식 · 근거 — 줄 이름(앞 셋 + 외 N) · 수삽 식 · 간접비율 등. 없으면 빈 글자. */
  basis: string;
  amount: number | null;
  /** 금액 없는 줄 수 — smteyes "확인 필요 N건". */
  unknown: number;
  /** 금액이 없을 때의 말(담당자 견적 · 미정 · 안 시킴) 또는 덧말. */
  note: string | null;
  /** 견적 줄 코드(툴팁). */
  codes: string[];
}

export interface SmtPcbaView {
  /** 제작 형태 — 샘플 · 양산. */
  orderType: string | null;
  /** '5세트 · 총 6세트 (제작 5 + 예비 1)'. */
  setsText: string | null;
  /** 수삽 핀 수 — '자동 · 67핀 · 1장'(라이브러리 추정) / '수동 · 67핀 · 1장'(사람이 넣은 값). 수삽 줄이 없으면 null. */
  handSolderPins: string | null;
  rows: SmtPcbaRow[];
  /** 공급가액(합계 VAT 별도) — 확정, 없으면 추정. */
  supply: number | null;
  estimated: boolean;
  rowsSum: number;
  /** NC 부품 수(REF) — smteyes 창 아래 "NC 74개". */
  ncCount: number | null;
}

const LINE_GROUPS: readonly { key: string; label: string; match: (code: string) => boolean }[] = [
  { key: 'placement', label: 'Placement', match: (code) => code.startsWith('SMT-M01') || code === 'SMT-MIN' },
  { key: 'setup', label: 'Program / Setup', match: (code) => code.startsWith('SMT-P') },
  { key: 'stencil', label: 'Stencil', match: (code) => code.startsWith('STN-') || code.startsWith('JIG-') },
  { key: 'double', label: 'Double Side / Fine Pitch', match: (code) => code === 'SMT-M02' },
  { key: 'handSolder', label: 'Hand Solder', match: (code) => code === 'POST-01' },
  { key: 'inspection', label: '검사비', match: (code) => code.startsWith('QA-') },
];

/** 이름 목록을 앞 셋 + '외 N'으로(smteyes 꼴 — '육안검사 · SPI · AOI 외 3'). */
const namesText = (names: readonly string[]): string =>
  names.length <= 3 ? names.join(' · ') : `${names.slice(0, 3).join(' · ')} 외 ${String(names.length - 3)}`;

/** 견적서의 PCBA Details — 견적 줄이 없으면 null(카드를 그리지 않는다). */
export function readSmtPcba(envelope: Readonly<Record<string, unknown>>): SmtPcbaView | null {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const lines = asArray(quote.lines).filter(isRecord);
  if (lines.length === 0) return null;
  const currency = asText(header.currency);
  const money = (value: number | null): string => smtAmount(value, currency);
  const analysis = readSmtAnalysis(envelope);
  const summaryRow = (key: string) => analysis?.rows.find((row) => row.key === key) ?? null;

  // ── 주문 정보 ──
  const quantities = asRecord(header.quantities);
  const orderTypeCode = asText(quantities.order_type);
  const strategy = asText(header.strategy);
  const orderType =
    orderTypeCode === 'sample'
      ? '샘플'
      : orderTypeCode === 'mass'
        ? '양산'
        : strategy === null
          ? null
          : smartsmtLabel(SMARTSMT_STRATEGY_LABELS, strategy);
  const make = asNumber(quantities.make_set_qty);
  const spare = asNumber(quantities.spare_set_qty);
  const total = asNumber(quantities.total_set_qty) ?? asNumber(quantities.set_qty);
  const setsText =
    total === null
      ? null
      : make !== null
        ? `${String(make)}세트 · 총 ${String(total)}세트${spare !== null && spare > 0 ? ` (제작 ${String(make)} + 예비 ${String(spare)})` : ''}`
        : `${String(total)}세트`;
  const handLine = lines.find((line) => line.code === 'POST-01') ?? null;
  const manualPins = asNumber(header.hand_solder_pins);
  const pinsPerPcba = handLine === null ? null : asNumber(handLine.count);
  const handSolderPins =
    handLine === null
      ? null
      : `${manualPins === null ? '자동' : '수동'} · ${pinsPerPcba === null ? '—' : `${String(pinsPerPcba)}핀`} · 1장`;

  // ── PCBA 표 ──
  const rows: SmtPcbaRow[] = [];
  const pcb = summaryRow('pcb');
  if (pcb !== null) rows.push({ key: 'pcb', label: 'PCB 제작', basis: '', amount: pcb.amount, unknown: 0, note: pcb.note, codes: [] });
  const parts = summaryRow('parts');
  if (parts !== null) {
    // '부품 구매 (141종 · 695개)' → 식 칸에 '141종 · 695개'.
    const counts = /\((.+)\)$/.exec(parts.label)?.[1] ?? '';
    rows.push({ key: 'parts', label: '부품 구매', basis: counts, amount: parts.amount, unknown: 0, note: parts.note, codes: [] });
  }
  const used = new Set<Readonly<Record<string, unknown>>>();
  const groupRow = (key: string, label: string, mine: readonly Readonly<Record<string, unknown>>[]): SmtPcbaRow => {
    for (const line of mine) used.add(line);
    const amounts = mine.map((line) => asNumber(line.amount));
    const named = mine.filter((line) => asNumber(line.amount) !== 0);
    const names = (named.length > 0 ? named : mine).map((line) => asText(line.item) ?? asText(line.code) ?? '');
    return {
      key,
      label,
      basis: key === 'handSolder' ? (asText(mine[0]?.formula) ?? '') : namesText(names),
      amount: mine.length === 0 ? null : amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0),
      unknown: amounts.filter((amount) => amount === null).length,
      note: null,
      codes: mine.map((line) => asText(line.code) ?? ''),
    };
  };
  for (const group of LINE_GROUPS) {
    const mine = lines.filter((line) => group.match(asText(line.code) ?? ''));
    // smteyes 는 줄이 없어도 칸을 둔다 — 금액 '—'.
    rows.push(groupRow(group.key, group.label, mine));
  }
  rows.push(groupRow('post', '그 밖 후공정', lines.filter((line) => !used.has(line))));

  const shipping = summaryRow('shipping');
  if (shipping !== null) rows.push({ key: 'shipping', label: '운송비', basis: '', amount: shipping.amount, unknown: 0, note: shipping.note, codes: [] });
  const controls = asRecord(header.controls);
  const indirectRate = asNumber(controls['markup.indirect_cost_rate']);
  const profitRate = asNumber(controls['markup.profit_rate']);
  const direct = asNumber(quote.direct_cost) ?? asNumber(quote.known_subtotal);
  const indirect = summaryRow('indirect');
  const profit = summaryRow('profit');
  const rateText = (rate: number | null): string => (rate === null ? '' : ` ${String(rate)}%`);
  if (indirect !== null) {
    rows.push({
      key: 'indirect',
      label: '간접비',
      basis: `공정 직접비${direct === null ? '' : ` ${money(direct)}`} × 간접비율${rateText(indirectRate)}`,
      amount: indirect.amount,
      unknown: 0,
      note: indirect.note,
      codes: [],
    });
  }
  if (profit !== null) {
    rows.push({
      key: 'profit',
      label: '기업이윤',
      basis: `(공정 직접비 + 간접비) × 기업이윤율${rateText(profitRate)}`,
      amount: profit.amount,
      unknown: 0,
      note: profit.note,
      codes: [],
    });
  }

  const nc = readSmtNc(envelope);
  return {
    orderType,
    setsText,
    handSolderPins,
    rows,
    supply: analysis?.supply ?? null,
    estimated: analysis?.estimated ?? true,
    rowsSum: rows.reduce((sum, row) => sum + (row.amount ?? 0), 0),
    ncCount: nc === null ? null : nc.refCount,
  };
}
