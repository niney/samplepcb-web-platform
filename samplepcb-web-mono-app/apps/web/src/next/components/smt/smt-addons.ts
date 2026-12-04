import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';

// 견적 상세의 「추가 작업 · 검사」 카드 — smteyes Order 화면의 같은 카드("작업 선택 및 상세내역" 체크 10개)를 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.10 · §12.19).
//
// 고객이 고른 목록(견적 계산 조건의 selected — {"qa.spi": true …})은 견적서에 오지 않는다. 견적 줄과 머리로 가린다.
// 2026-12-04 에 smteyes 에서 체크를 하나씩 켜 보며 받은 견적서(§12.19)로 맞춘 규칙:
//   · 켠 줄   금액 = 수량 × 단가 × 세트 수, 식 "1회/EA × 3,000원 × 6 EA"
//   · 끈 줄   0원, 식 "선택 안 함"
//   · 세척(POST-05 — 요율이 없다)  켜면 금액이 비고 상태 UNKNOWN_RATE · 식 "요율 미정 (post.wash)"(SMT 합계를 막는다),
//                                   끄면 0원 · 식 "필요 여부 · 적용 공정 확인 후 산정"
//   · 질소 리플로우   머리의 reflow_atmosphere 가 N2(줄 SMT-M03 — "MAX(6 EA × 1,500원, 최소 50,000원)")
//   · 개별 맞춤 포장   머리의 packing_mode 가 CUSTOM — 이때 표준 포장 줄(PACK-01 · PACK-02)은 꺼진다(바꿔치기)
//   · X-ray · FCT   둘 중 하나(라디오) — QA-02 나 QA-04 한 줄만 켜진다. 딸린 체크 「지그 제작비」는 JIG-01(SMT 고정지그 제작, 250,000원/SET)
// smteyes 의 체크 10개와 견적 줄(rate_key)의 짝은 smteyes 화면 코드(2026-12-01 번들)에서 읽었다.

export type SmtAddonState = 'selected' | 'off';

export interface SmtAddonLine {
  code: string;
  item: string;
  formula: string;
  state: SmtAddonState;
  unitPrice: number | null;
  countUnit: string;
  amount: number | null;
  /** 금액이 다른 카드(SMT 조립)에 들어 있다 — 이 카드 금액에서 뺀다(질소 리플로우 가산 · 지그 제작비). */
  elsewhere: boolean;
}

export interface SmtAddonItem {
  label: string;
  /** smteyes 의 "양산 시" 표지. */
  massOnly: boolean;
  state: SmtAddonState;
  lines: SmtAddonLine[];
  /** 고른 줄의 금액 합(다른 카드에 든 줄은 뺀다) — 미정 줄이 있으면 null. 고른 줄이 없으면 0. */
  amount: number | null;
  /** 이 카드 금액에 드는 고른 줄이 있는가 — 없으면 금액 칸은 비운다. */
  priced: boolean;
  /** 줄만으로는 안 보이는 것의 설명(X-ray · FCT 중 무엇을 골랐는지, 포장 방식). */
  note: string | null;
}

export interface SmtAddonsView {
  items: SmtAddonItem[];
  /** 고른 것의 이름 — smteyes 카드 머리("육안 검사"). */
  selectedLabels: string[];
  /** 카드 금액 — 고른 줄의 합(질소 · 지그는 SMT 조립 묶음이라 뺀다). 미정 줄이 있으면 null. */
  amount: number | null;
}

type ItemKind = 'check' | 'exam' | 'packing' | 'reflow';

// smteyes 체크 10개(2026-12-04 실측 순서) ↔ 견적 줄 코드. extra = 딸린 줄(다른 카드에 금액이 든다).
const ITEMS: readonly { label: string; kind: ItemKind; codes: readonly string[]; extra?: readonly string[]; massOnly?: boolean }[] = [
  { label: '육안 검사', kind: 'check', codes: ['QA-00'] },
  { label: '프로그램 입력', kind: 'check', codes: ['QA-03'] },
  { label: 'X-ray · FCT', kind: 'exam', codes: ['QA-02', 'QA-04'], extra: ['JIG-01'] },
  { label: 'AOI', kind: 'check', codes: ['QA-01'], massOnly: true },
  { label: 'SPI', kind: 'check', codes: ['QA-SPI'], massOnly: true },
  { label: '케이스 조립 · 배선 연결', kind: 'check', codes: ['ASSY-01', 'ASSY-02'] },
  { label: '코팅 · 마스킹', kind: 'check', codes: ['POST-03', 'POST-04'] },
  { label: '특수 분할 · 세척', kind: 'check', codes: ['POST-02', 'POST-05'] },
  { label: '개별 맞춤 포장', kind: 'packing', codes: ['PACK-01', 'PACK-02'] },
  { label: '질소 리플로우', kind: 'reflow', codes: ['SMT-M03'] },
];

const OFF_FORMULA = '선택 안 함';
// 금액이 SMT 조립 묶음에 드는 줄.
const ELSEWHERE: ReadonlySet<string> = new Set(['SMT-M03', 'JIG-01']);

const stateOf = (line: Readonly<Record<string, unknown>>, nitrogen: boolean): SmtAddonState => {
  if (line.code === 'SMT-M03') return nitrogen ? 'selected' : 'off';
  // 지그 — 안 만들면 "미적용 (지그 없음)" 0원, 만들면 "1SET × 250,000원 × 1회".
  if (line.code === 'JIG-01') return (asNumber(line.amount) ?? 0) > 0 ? 'selected' : 'off';
  const formula = asText(line.formula) ?? '';
  if (formula === OFF_FORMULA) return 'off';
  // 요율이 없는 줄(세척) — 켜면 금액이 비고(UNKNOWN_RATE), 끄면 0원에 설명만 온다.
  if (asNumber(line.unit_price) === null && !formula.includes('×')) {
    return asNumber(line.amount) === null || line.status === 'UNKNOWN_RATE' ? 'selected' : 'off';
  }
  return 'selected';
};

const sumSelected = (lines: readonly SmtAddonLine[]): number | null => {
  const chosen = lines.filter((line) => line.state === 'selected' && !line.elsewhere);
  return chosen.some((line) => line.amount === null) ? null : chosen.reduce((sum, line) => sum + (line.amount ?? 0), 0);
};

/** 견적서의 추가 작업 · 검사 — 해당 견적 줄이 하나도 없으면 null(카드를 그리지 않는다). */
export function readSmtAddons(envelope: Readonly<Record<string, unknown>>): SmtAddonsView | null {
  const header = asRecord(envelope.header);
  const lines = asArray(asRecord(envelope.quote).lines).filter(isRecord);
  const nitrogen = header.reflow_atmosphere === 'N2';
  const customPacking = header.packing_mode === 'CUSTOM';

  const toLine = (line: Readonly<Record<string, unknown>>): SmtAddonLine => {
    const code = asText(line.code) ?? '';
    return {
      code,
      item: asText(line.item) ?? '',
      formula: asText(line.formula) ?? '',
      state: stateOf(line, nitrogen),
      unitPrice: asNumber(line.unit_price),
      countUnit: asText(line.count_unit) ?? '',
      amount: asNumber(line.amount),
      elsewhere: ELSEWHERE.has(code),
    };
  };
  const pick = (codes: readonly string[]): SmtAddonLine[] =>
    codes.flatMap((code) => lines.filter((line) => line.code === code)).map(toLine);

  const items = ITEMS.flatMap((def): SmtAddonItem[] => {
    const own = pick(def.codes);
    if (own.length === 0) return [];
    const ownSelected = own.filter((line) => line.state === 'selected');
    // 딸린 줄(지그 제작비)은 그 작업을 골랐거나 딸린 줄 자체가 켜져 있을 때만 보인다 — smteyes 도 X-ray · FCT 를 켜야 보인다.
    const extra = pick(def.extra ?? []).filter((line) => ownSelected.length > 0 || line.state === 'selected');
    const all = [...own, ...extra];

    let state: SmtAddonState = ownSelected.length > 0 ? 'selected' : 'off';
    let note: string | null = null;
    if (def.kind === 'exam' && ownSelected.length > 0) {
      note = `둘 중 하나 — ${ownSelected.map((line) => line.item).join(' · ')}`;
    }
    if (def.kind === 'packing') {
      // 체크 = 고객 지정 포장(packing_mode CUSTOM). 표준 포장 줄이 켜져 있으면(체크가 꺼진 채) 그 금액이 든다.
      state = customPacking ? 'selected' : 'off';
      if (customPacking) note = '고객 지정 포장 — 표준 포장 줄은 꺼지고 비용은 따로 정한다';
      else if (ownSelected.length > 0) note = '체크는 꺼져 있지만 표준 포장 줄이 켜져 있다 — 그 금액이 든다';
    }
    return [
      {
        label: def.label,
        massOnly: def.massOnly === true,
        state,
        lines: all,
        amount: sumSelected(all),
        priced: all.some((line) => line.state === 'selected' && !line.elsewhere),
        note,
      },
    ];
  });
  if (items.length === 0) return null;

  return {
    items,
    selectedLabels: items.filter((item) => item.state === 'selected').map((item) => item.label),
    amount: items.some((item) => item.amount === null) ? null : items.reduce((sum, item) => sum + (item.amount ?? 0), 0),
  };
}
