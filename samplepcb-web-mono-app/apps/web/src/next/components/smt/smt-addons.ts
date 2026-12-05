import { SMARTSMT_ADDON_LINE_CODES, SMARTSMT_EDITED_FORMULA, SMARTSMT_LINE_OFF_FORMULA, smartsmtAddonDefault } from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';

// 견적 상세의 「추가 작업 · 검사」 카드 — smteyes Order 화면의 같은 카드("작업 선택 및 상세내역" 체크 10개)를 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.10 · §12.19 · §12.21).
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
//
// 담당자가 켜고 끄기(§12.21) — 우리 확정(§9)의 줄 금액으로 한다: 줄 금액이 0 보다 크면 켠 것, 0 이면 끈 것, 넣지 않았으면 받은 그대로.
// readSmtAddons 의 둘째 인자(담당자가 넣은 줄 금액)가 그 겹이다. 켰을 때의 기본 금액은 계약의 smartsmtAddonDefault(SmartSMT 와 같은 식).
// 금액 줄이 없는 선택(육안 검사 0원 · 개별 맞춤 포장 = 머리 값)은 우리가 바꿀 수 없다 — smteyes 주문에서만 바뀐다.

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
  /** 받은 견적서의 값 — 담당자가 고치기 전. */
  received: { state: SmtAddonState; amount: number | null };
  /** 담당자가 금액을 넣은 줄. */
  edited: boolean;
  /** 켰을 때의 기본 금액(SmartSMT 와 같은 식). 요율이 없으면 null — 금액을 넣어야 켜진다. */
  defaultAmount: number | null;
}

export type SmtAddonKind = 'check' | 'exam' | 'packing' | 'reflow';

export interface SmtAddonItem {
  /** 화면 · 시험에서 쓰는 이름(visual · program · exam …). */
  key: string;
  label: string;
  kind: SmtAddonKind;
  /** smteyes 의 "양산 시" 표지. */
  massOnly: boolean;
  state: SmtAddonState;
  /** 작업의 줄 — 딸린 줄(지그 제작비)은 그 작업을 골랐거나 딸린 줄이 켜져 있을 때만 든다. */
  lines: SmtAddonLine[];
  /** 딸린 줄(X-ray · FCT 의 지그 제작비) — 보이든 안 보이든. 없으면 null. */
  extra: SmtAddonLine | null;
  /** 고른 줄의 금액 합(다른 카드에 든 줄은 뺀다) — 미정 줄이 있으면 null. 고른 줄이 없으면 0. */
  amount: number | null;
  /** 이 카드 금액에 드는 고른 줄이 있는가 — 없으면 금액 칸은 비운다. */
  priced: boolean;
  /** 줄만으로는 안 보이는 것의 설명(X-ray · FCT 중 무엇을 골랐는지, 포장 방식). */
  note: string | null;
  /** 담당자가 금액으로 켜고 끌 수 있는가 — 금액 줄이 있는 작업만. */
  switchable: boolean;
  /** 담당자가 고친 줄이 있는가. */
  edited: boolean;
}

export interface SmtAddonsView {
  items: SmtAddonItem[];
  /** 고른 것의 이름 — smteyes 카드 머리("육안 검사"). */
  selectedLabels: string[];
  /** 카드 금액 — 고른 줄의 합(질소 · 지그는 SMT 조립 묶음이라 뺀다). 미정 줄이 있으면 null. */
  amount: number | null;
  /** 담당자가 고친 작업 수. */
  editedCount: number;
}

// smteyes 체크 10개(2026-12-04 실측 순서) ↔ 견적 줄 코드. extra = 딸린 줄(다른 카드에 금액이 든다).
const ITEMS: readonly { key: string; label: string; kind: SmtAddonKind; codes: readonly string[]; extra?: string; massOnly?: boolean }[] = [
  { key: 'visual', label: '육안 검사', kind: 'check', codes: ['QA-00'] },
  { key: 'program', label: '프로그램 입력', kind: 'check', codes: ['QA-03'] },
  { key: 'exam', label: 'X-ray · FCT', kind: 'exam', codes: ['QA-02', 'QA-04'], extra: 'JIG-01' },
  { key: 'aoi', label: 'AOI', kind: 'check', codes: ['QA-01'], massOnly: true },
  { key: 'spi', label: 'SPI', kind: 'check', codes: ['QA-SPI'], massOnly: true },
  { key: 'assembly', label: '케이스 조립 · 배선 연결', kind: 'check', codes: ['ASSY-01', 'ASSY-02'] },
  { key: 'coating', label: '코팅 · 마스킹', kind: 'check', codes: ['POST-03', 'POST-04'] },
  { key: 'depanel', label: '특수 분할 · 세척', kind: 'check', codes: ['POST-02', 'POST-05'] },
  { key: 'packing', label: '개별 맞춤 포장', kind: 'packing', codes: ['PACK-01', 'PACK-02'] },
  { key: 'reflow', label: '질소 리플로우', kind: 'reflow', codes: ['SMT-M03'] },
];

// 금액이 SMT 조립 묶음에 드는 줄.
const ELSEWHERE: ReadonlySet<string> = new Set(['SMT-M03', 'JIG-01']);
/** 담당자가 금액을 넣었는데 기본 금액과 다를 때의 식 — 확정 견적서(계약 applySmartsmtReview)와 같은 글. */
const EDITED_FORMULA = SMARTSMT_EDITED_FORMULA;

const receivedStateOf = (line: Readonly<Record<string, unknown>>, nitrogen: boolean): SmtAddonState => {
  if (line.code === 'SMT-M03') return nitrogen ? 'selected' : 'off';
  // 지그 — 안 만들면 "미적용 (지그 없음)" 0원, 만들면 "1SET × 250,000원 × 1회".
  if (line.code === 'JIG-01') return (asNumber(line.amount) ?? 0) > 0 ? 'selected' : 'off';
  const formula = asText(line.formula) ?? '';
  if (formula === SMARTSMT_LINE_OFF_FORMULA) return 'off';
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

/**
 * 견적서의 추가 작업 · 검사 — 해당 견적 줄이 하나도 없으면 null(카드를 그리지 않는다).
 * lineAmounts = 담당자가 넣은 줄 금액(코드 → 원). 넣은 줄은 그 금액으로 켜고 끈 것으로 읽는다.
 */
export function readSmtAddons(
  envelope: Readonly<Record<string, unknown>>,
  lineAmounts: Readonly<Record<string, number>> = {},
): SmtAddonsView | null {
  const header = asRecord(envelope.header);
  const lines = asArray(asRecord(envelope.quote).lines).filter(isRecord);
  const nitrogen = header.reflow_atmosphere === 'N2';
  const customPacking = header.packing_mode === 'CUSTOM';

  const toLine = (line: Readonly<Record<string, unknown>>): SmtAddonLine => {
    const code = asText(line.code) ?? '';
    const received = { state: receivedStateOf(line, nitrogen), amount: asNumber(line.amount) };
    const fallback = smartsmtAddonDefault(envelope, code);
    const edit = lineAmounts[code];
    const base = {
      code,
      item: asText(line.item) ?? '',
      unitPrice: asNumber(line.unit_price),
      countUnit: asText(line.count_unit) ?? '',
      elsewhere: ELSEWHERE.has(code),
      received,
      defaultAmount: fallback?.amount ?? null,
    };
    if (edit === undefined) {
      return { ...base, formula: asText(line.formula) ?? '', state: received.state, amount: received.amount, edited: false };
    }
    const on = edit > 0;
    return {
      ...base,
      formula: !on ? SMARTSMT_LINE_OFF_FORMULA : fallback?.amount === edit ? fallback.formula : EDITED_FORMULA,
      state: on ? 'selected' : 'off',
      amount: edit,
      edited: true,
    };
  };
  const pick = (codes: readonly string[]): SmtAddonLine[] =>
    codes.flatMap((code) => lines.filter((line) => line.code === code)).map(toLine);

  const items = ITEMS.flatMap((def): SmtAddonItem[] => {
    const own = pick(def.codes);
    if (own.length === 0) return [];
    const ownSelected = own.filter((line) => line.state === 'selected');
    const extra = def.extra === undefined ? null : (pick([def.extra])[0] ?? null);
    // 딸린 줄(지그 제작비)은 그 작업을 골랐거나 딸린 줄 자체가 켜져 있을 때만 보인다 — smteyes 도 X-ray · FCT 를 켜야 보인다.
    const all = extra !== null && (ownSelected.length > 0 || extra.state === 'selected') ? [...own, extra] : own;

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
        key: def.key,
        label: def.label,
        kind: def.kind,
        massOnly: def.massOnly === true,
        state,
        lines: all,
        extra,
        amount: sumSelected(all),
        priced: all.some((line) => line.state === 'selected' && !line.elsewhere),
        note,
        switchable: def.kind !== 'packing' && own.some((line) => SMARTSMT_ADDON_LINE_CODES.includes(line.code)),
        edited: all.some((line) => line.edited),
      },
    ];
  });
  if (items.length === 0) return null;

  return {
    items,
    selectedLabels: items.filter((item) => item.state === 'selected').map((item) => item.label),
    amount: items.some((item) => item.amount === null) ? null : items.reduce((sum, item) => sum + (item.amount ?? 0), 0),
    editedCount: items.filter((item) => item.edited).length,
  };
}

// ── 담당자가 켜고 끄기 ─ 줄 금액을 어떻게 바꿀지(코드 → 금액, null = 넣은 금액을 지워 받은 값으로) ────────────────
// 화면(카드)이 이 값을 확정 입력(smt-review-draft.ts)의 줄 금액에 넣는다. 순수 함수.

export type SmtAddonPatch = Record<string, number | null>;

/** 줄 하나를 켠다 — 받은 견적서에서 켜져 있던 줄은 받은 값으로, 꺼져 있던 줄은 기본 금액(없으면 그대로 두고 금액을 넣게 한다). */
const lineOn = (line: SmtAddonLine): number | null =>
  line.received.state === 'selected' ? null : line.defaultAmount;
/** 줄 하나를 끈다 — 받은 견적서에서 켜져 있던 줄은 0원, 꺼져 있던 줄은 받은 값(끔)으로. */
const lineOff = (line: SmtAddonLine): number | null => (line.received.state === 'selected' ? 0 : null);

/** 작업을 켜거나 끈다. X-ray · FCT 는 켜면 받은 선택(없으면 X-ray — smteyes 기본)을, 끄면 지그 제작비도 함께 끈다. */
export function smtAddonTogglePatch(item: SmtAddonItem, on: boolean): SmtAddonPatch {
  const own = item.lines.filter((line) => line !== item.extra);
  const patch: SmtAddonPatch = {};
  if (!on) {
    for (const line of own) patch[line.code] = lineOff(line);
    if (item.extra !== null) patch[item.extra.code] = lineOff(item.extra);
    return patch;
  }
  if (item.kind === 'exam') {
    const chosen = own.find((line) => line.received.state === 'selected') ?? own[0];
    for (const line of own) patch[line.code] = line === chosen ? lineOn(line) : lineOff(line);
    return patch;
  }
  for (const line of own) patch[line.code] = lineOn(line);
  return patch;
}

/** X-ray · FCT 가운데 하나를 고른다 — 고른 줄을 켜고 다른 줄을 끈다. */
export function smtAddonExamPatch(item: SmtAddonItem, code: string): SmtAddonPatch {
  const patch: SmtAddonPatch = {};
  for (const line of item.lines) {
    if (line === item.extra) continue;
    patch[line.code] = line.code === code ? lineOn(line) : lineOff(line);
  }
  return patch;
}

/** 딸린 줄(지그 제작비)을 켜거나 끈다. */
export function smtAddonExtraPatch(item: SmtAddonItem, on: boolean): SmtAddonPatch {
  return item.extra === null ? {} : { [item.extra.code]: on ? lineOn(item.extra) : lineOff(item.extra) };
}
