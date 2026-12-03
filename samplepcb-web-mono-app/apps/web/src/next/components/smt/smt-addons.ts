import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';

// 견적 상세의 「추가 작업 · 검사」 카드 — smteyes Order 화면의 같은 카드("작업 선택 및 상세내역" 체크 10개)를 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.10).
//
// ⚠ 고객이 고른 목록(견적 요청 본문의 selected — {"qa.spi": false …})은 견적서에 오지 않는다. 대신 견적 줄의 식으로 가린다 —
// API 문서: "끈 줄은 0원으로 표시", 실견적에서 끈 줄의 식은 늘 "선택 안 함". 그래서
//   식이 "선택 안 함" → 안 고름 / 질소(SMT-M03)는 머리의 reflow_atmosphere 가 N2 인가 /
//   요율이 없어 식이 설명뿐인 줄(세척 POST-05 "필요 여부 · 적용 공정 확인 후 산정")은 골랐는지 알 수 없다 / 그 밖은 고름.
// smteyes 의 체크 10개와 견적 줄(rate_key)의 짝은 이름으로 맞췄다(X-ray · FCT 처럼 둘을 한 체크로 묶은 것 포함) — 우리 판단.

export type SmtAddonState = 'selected' | 'off' | 'unknown';

export interface SmtAddonLine {
  code: string;
  item: string;
  formula: string;
  state: SmtAddonState;
  unitPrice: number | null;
  countUnit: string;
  amount: number | null;
}

export interface SmtAddonItem {
  label: string;
  /** smteyes 의 "양산 시" 표지. */
  massOnly: boolean;
  state: SmtAddonState;
  lines: SmtAddonLine[];
  /** 고른 줄의 금액 합 — 미정 줄이 있으면 null. 고른 줄이 없으면 0. */
  amount: number | null;
}

export interface SmtAddonsView {
  items: SmtAddonItem[];
  /** 고른 것의 이름 — smteyes 카드 머리("육안 검사"). */
  selectedLabels: string[];
  /** 카드 금액 — 고른 줄의 합(질소는 SMT 조립 묶음이라 뺀다). 미정 줄이 있으면 null. */
  amount: number | null;
}

// smteyes 체크 10개(2026-12-04 실측 순서) ↔ 견적 줄 코드.
const ITEMS: readonly { label: string; codes: readonly string[]; massOnly?: boolean; inSmt?: boolean }[] = [
  { label: '육안 검사', codes: ['QA-00'] },
  { label: '프로그램 입력', codes: ['QA-03'] },
  { label: 'X-ray · FCT', codes: ['QA-02', 'QA-04'] },
  { label: 'AOI', codes: ['QA-01'], massOnly: true },
  { label: 'SPI', codes: ['QA-SPI'], massOnly: true },
  { label: '케이스 조립 · 배선 연결', codes: ['ASSY-01', 'ASSY-02'] },
  { label: '코팅 · 마스킹', codes: ['POST-03', 'POST-04'] },
  { label: '특수 분할 · 세척', codes: ['POST-02', 'POST-05'] },
  { label: '개별 맞춤 포장', codes: ['PACK-01', 'PACK-02'] },
  { label: '질소 리플로우', codes: ['SMT-M03'], inSmt: true },
];

const OFF_FORMULA = '선택 안 함';

const stateOf = (line: Readonly<Record<string, unknown>>, nitrogen: boolean): SmtAddonState => {
  if (line.code === 'SMT-M03') return nitrogen ? 'selected' : 'off';
  const formula = asText(line.formula) ?? '';
  if (formula === OFF_FORMULA) return 'off';
  // 요율이 없어 계산식 없이 설명만 있는 줄 — 골랐는지 견적서로는 알 수 없다(세척).
  if (asNumber(line.unit_price) === null && !formula.includes('×')) return 'unknown';
  return 'selected';
};

const combine = (states: readonly SmtAddonState[]): SmtAddonState =>
  states.includes('selected') ? 'selected' : states.includes('unknown') ? 'unknown' : 'off';

const sumSelected = (lines: readonly SmtAddonLine[]): number | null => {
  const chosen = lines.filter((line) => line.state === 'selected');
  return chosen.some((line) => line.amount === null) ? null : chosen.reduce((sum, line) => sum + (line.amount ?? 0), 0);
};

/** 견적서의 추가 작업 · 검사 — 해당 견적 줄이 하나도 없으면 null(카드를 그리지 않는다). */
export function readSmtAddons(envelope: Readonly<Record<string, unknown>>): SmtAddonsView | null {
  const header = asRecord(envelope.header);
  const lines = asArray(asRecord(envelope.quote).lines).filter(isRecord);
  const nitrogen = header.reflow_atmosphere === 'N2';

  const items = ITEMS.flatMap((def) => {
    const found = def.codes.flatMap((code) => lines.filter((line) => line.code === code));
    if (found.length === 0) return [];
    const addonLines: SmtAddonLine[] = found.map((line) => ({
      code: asText(line.code) ?? '',
      item: asText(line.item) ?? '',
      formula: asText(line.formula) ?? '',
      state: stateOf(line, nitrogen),
      unitPrice: asNumber(line.unit_price),
      countUnit: asText(line.count_unit) ?? '',
      amount: asNumber(line.amount),
    }));
    return [
      {
        label: def.label,
        massOnly: def.massOnly === true,
        state: combine(addonLines.map((line) => line.state)),
        lines: addonLines,
        amount: sumSelected(addonLines),
        inSmt: def.inSmt === true,
      },
    ];
  });
  if (items.length === 0) return null;

  const counted = items.filter((item) => !item.inSmt);
  return {
    items: items.map(({ inSmt: _inSmt, ...item }) => item),
    selectedLabels: items.filter((item) => item.state === 'selected').map((item) => item.label),
    amount: counted.some((item) => item.amount === null) ? null : counted.reduce((sum, item) => sum + (item.amount ?? 0), 0),
  };
}
