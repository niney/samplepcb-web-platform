import { readSmartsmtPcbSpec, readSmartsmtPcbSpecSource, smartsmtPcbLeadTime, type SmartsmtPcbLeadTime } from '@sp/api-contract';
import { pcbSpecFormFields, pcbSpecValueLabel, resolvePcbSpecSet, type PcbSpecContext } from '@/lib/pcb-spec';
import { asArray, asNumber, asRecord, asText, isRecord, rawText } from './smt-envelope';
import { smtSourceNote, type SmtSourceNote } from './smt-source';

// 견적 상세의 「PCB 제작」 카드 — smteyes Order 화면의 PCB 제작 카드와 같은 것을 견적서에서 읽는다(docs/SMARTSMT_INTEGRATION.md §12.3).
//
// 사양은 header.user_edits.pcb_spec_inputs(고객이 보낸 사양), 없으면 PCB 블록 detail.price_inputs(GerberEye 에 값을 물은 값)다. 거기 없는 칸은
// header.pcb_spec 에서 채운다 — 버전 "17" 부터 크기 · 수량이 거기에만 온다(계약 readSmartsmtPcbSpec, §27.2).
// 반영본(§9.7)이면 담당자가 PCB 진행 건에서 고친 값이 들어 있고, 그 칸에 고객이 보낸 값을 함께 적는다(§27.3).
// 칸 이름은 **거버 앱의 상태 키**(kindpcb · edgerail · goldfingers · traceSpace(mm) · maxWidth …)라 우리 사양 사전(pcb-spec.ts,
// 프로젝트 저장 키)과 다르다. 칸 이름 · 순서는 smteyes 카드의 고정 20칸을 따르고(Advance 여도 같은 20칸 — 거버 세트와 다르다),
// 값 표시명은 smteyes 가 바꿔 보이는 것(녹색 · No)만 우리 사전에서 빌린다. 나머지는 받은 글자 그대로.
// 세트 밖의 칸도 버리지 않는다 — 뒤에 원래 키 이름으로 붙인다. 고객이 고른 제작기간(header.pcb_lead_time, §31)은 맨 끝에 선다.

export interface SmtPcbSpecField {
  /** 견적서의 칸 이름(여럿이면 · 로) — 툴팁으로 원문과 맞춰 보게 한다. */
  key: string;
  label: string;
  /** 화면 값. */
  value: string;
  /** 받은 값 그대로. */
  raw: string;
  /** 담당자가 고친 칸이면 고객이 보낸 값(보내지 않은 칸은 '없음'). 고치지 않았으면 null. */
  sent: string | null;
}

export interface SmtPcbMeasured {
  widthMm: number | null;
  heightMm: number | null;
  copperCount: number | null;
  sizeSource: string | null;
  /** true = 보드 크기 미확정(PCB 금액은 있음 — API 문서). */
  sizeUnconfirmed: boolean | null;
}

export interface SmtPcbView {
  /** false = 이 주문에서 PCB 를 시키지 않음(블록 included=false 또는 사유 NOT_ORDERED). */
  ordered: boolean;
  /** 제작 등급(currentKind) — Standard · Advance. */
  kind: string | null;
  /** 한 줄 요약 — '6층 · FR-4 · 1.6mm · HASL(lead) · 1oz'. */
  summary: string;
  /** PCB 장 수 — 블록이 센 수(source_qty), 없으면 가격 기준 수량(price_set_qty), 없으면 사양의 qty. */
  qty: number | null;
  /** '조립 6세트 (제작 5 + 예비 1) → PCB 가격 10장' — 세트 수와 가격 수량이 모두 있을 때. */
  qtyBasis: string | null;
  amount: number | null;
  /** 반영본에서 바뀐 금액의 SmartSMT 값(§9.7) — 받은 견적서면 빈 목록. */
  sources: SmtSourceNote[];
  unitPrice: number | null;
  currency: string | null;
  reason: string | null;
  requestStatus: string | null;
  valuation: string | null;
  priceBasis: string | null;
  /** 사양을 어디서 읽었나 — 고객이 보낸 사양(pcb_spec_inputs) · 가격을 물은 값(price_inputs) · 가격에 쓴 값(pcb_spec) · 없음. */
  specSource: 'pcb_spec_inputs' | 'price_inputs' | 'pcb_spec' | null;
  spec: SmtPcbSpecField[];
  /** 고객이 고른 제작기간(§31) — 오지 않았으면 null. */
  leadTime: SmartsmtPcbLeadTime | null;
  /** GerberEye 가 잰 값 — 금액이 나온 견적에만 온다. */
  measured: SmtPcbMeasured | null;
  /** 관리자가 볼 어긋남(층수 ↔ 측정 구리층, 가격을 물은 값 ↔ 사양, 사양 수량 ↔ 가격 수량)과 급행 제작기간. */
  warnings: string[];
  /** 제조 파일 묶음(header.files 의 gerber_archive) 이름. */
  gerberFile: string | null;
}

/** 소수 셋째 자리까지(부동소수 꼬리 제거) — 175.997 · 0.3. 숫자가 아니면 null. */
const tidy = (value: number): string => String(Number(value.toFixed(3)));

/** 숫자 칸 — 숫자 또는 숫자 글자('10'). */
const numberOf = (value: unknown): number | null => {
  const n = asNumber(value);
  if (n !== null) return n;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
};

/** 칸이 비었는가 — 없음 · null · 빈 글자. */
const isEmpty = (value: unknown): boolean => value === undefined || value === null || value === '';

/** 값 뒤에 단위 — 이미 단위가 붙은 글자는 그대로('1.6mm'). */
const withUnit = (value: unknown, unit: string): string => {
  const n = numberOf(value);
  if (n !== null) return `${tidy(n)}${unit}`;
  return rawText(value);
};

/** 패턴폭/간격 — traceSpace 는 mm 숫자다(0.1524). mil 로 딱 떨어지면 smteyes 처럼 '6/6 mil', 아니면 mm 그대로. */
const traceText = (value: unknown): string => {
  const mm = numberOf(value);
  if (mm === null) return rawText(value);
  const mil = mm / 0.0254;
  const whole = Math.round(mil);
  return Math.abs(mil - whole) < 0.05 ? `${String(whole)}/${String(whole)} mil` : `${tidy(mm)}mm`;
};

/** smteyes 가 바꿔 보이는 값(green → 녹색, no → No)만 우리 사양 사전(pcb-spec.ts 의 키)으로. */
const dictText = (dictKey: string) => (value: unknown): string => pcbSpecValueLabel(dictKey, rawText(value));

interface SpecRow {
  label: string;
  /** 읽는 칸 — 앞의 칸이 비면 다음 칸(pcbThickness → thickness). 크기만 둘을 함께 쓴다. */
  keys: readonly string[];
  format?: (value: unknown) => string;
}

// smteyes PCB 제작 카드의 20칸(2열, 행 순서 — 2026-12-04 Aside 실측) + PCB Spec 대화상자의 Inner Copper.
const SIZE_KEYS = ['maxWidth', 'maxHeight'] as const;
const SPEC_ROWS: readonly SpecRow[] = [
  { label: '크기(가로x세로)', keys: SIZE_KEYS },
  { label: 'PCB층수', keys: ['layers'] },
  { label: 'PCB두께', keys: ['pcbThickness', 'thickness'], format: (v) => withUnit(v, 'mm') },
  { label: 'PCB재료', keys: ['material'] },
  { label: '배열', keys: ['panel'], format: dictText('panel') },
  { label: '패턴폭/간격', keys: ['traceSpace'], format: traceText },
  { label: '최소홀크기', keys: ['minHole'], format: (v) => withUnit(v, 'mm') },
  { label: 'PCB색상', keys: ['solderMask'], format: dictText('solderMask') },
  { label: '실크색상', keys: ['silkscreen'], format: dictText('silkscreen') },
  { label: '표면마감', keys: ['surfaceFinish'] },
  { label: 'VIA가공', keys: ['viaProcess'] },
  { label: '동박두께', keys: ['copperWeights', 'copper'], format: (v) => withUnit(v, 'oz') },
  { label: 'PCB선택', keys: ['kindpcb'] },
  { label: '골드핑거', keys: ['goldfingers'], format: dictText('goldFingers') },
  { label: '파일갯수', keys: ['differentDesign'] },
  { label: 'E-Test', keys: ['etest'] },
  { label: '반홀가공', keys: ['halfHole'], format: dictText('halfHole') },
  { label: '자삽바', keys: ['edgerail'], format: dictText('edgeRail') },
  { label: '컷팅', keys: ['cutting'] },
  { label: '수량', keys: ['qty'] },
  { label: '내층 동박두께', keys: ['finishedCopperAdvance'], format: (v) => withUnit(v, 'oz') },
];
// 카드 머리에 따로 보이는 칸 — 표에는 다시 싣지 않는다.
const HEAD_KEYS: readonly string[] = ['currentKind', 'currentOrderType'];

/** 그 칸의 화면 이름 — 카드의 이름과 같다. 표에 없는 칸은 칸 이름 그대로. */
export const smtPcbSpecLabel = (key: string): string => SPEC_ROWS.find((row) => row.keys.includes(key))?.label ?? key;

/** `sent` = 담당자가 고친 칸 → 고객이 보낸 값(계약 readSmartsmtPcbSpecSource). */
function readSpecFields(spec: Readonly<Record<string, unknown>>, sent: Readonly<Record<string, unknown>>): SmtPcbSpecField[] {
  const sentText = (key: string, format: (value: unknown) => string): string | null =>
    !(key in sent) ? null : isEmpty(sent[key]) ? '없음' : format(sent[key]);
  const out: SmtPcbSpecField[] = [];
  const consumed = new Set<string>(HEAD_KEYS);
  for (const row of SPEC_ROWS) {
    for (const key of row.keys) consumed.add(key);
    if (row.keys === SIZE_KEYS) {
      const w = numberOf(spec.maxWidth);
      const h = numberOf(spec.maxHeight);
      if (w === null || h === null) continue;
      out.push({
        key: SIZE_KEYS.join(' · '),
        label: row.label,
        value: `${tidy(w)} X ${tidy(h)}mm`,
        raw: `${rawText(spec.maxWidth)} × ${rawText(spec.maxHeight)}`,
        sent: null,
      });
      continue;
    }
    const key = row.keys.find((k) => !isEmpty(spec[k]));
    if (key === undefined) continue;
    const value = spec[key];
    const format = row.format ?? rawText;
    out.push({ key, label: row.label, value: format(value), raw: rawText(value), sent: sentText(key, format) });
  }
  for (const [key, value] of Object.entries(spec)) {
    if (consumed.has(key) || isEmpty(value)) continue;
    out.push({ key, label: key, value: rawText(value), raw: rawText(value), sent: sentText(key, rawText) });
  }
  return out;
}

/** 그 제작 규격의 두께 목록에 없는 값인가 — 목록이 없거나(직접 적는 규격) 두께가 비었으면 아니다. '1.6' · '1.6mm' · '1.60' 은 같은 값이다. */
function isUnlistedThickness(ctx: PcbSpecContext, thickness: string): boolean {
  const listed = (pcbSpecFormFields(ctx).find(({ key }) => key === 'pcbThickness')?.options ?? []).map((option) => Number.parseFloat(option.value));
  const mm = Number.parseFloat(thickness);
  return listed.length > 0 && Number.isFinite(mm) && !listed.includes(mm);
}

/**
 * SMT 의뢰의 FPCB 진행 건에 일반 PCB 의 두께가 남아 있다는 안내(§34) — 맞는 두께를 넣으면 사라진다. FPCB 가 아니거나 맞으면 빈 글자.
 * SmartSMT 는 FPCB 에도 일반 PCB 의 기본값(1.6mm · HASL · 녹색)을 보낸다. 종류와 재질은 진행 건을 만들 때 FPCB 의 것으로 바꿨다(lib/smartsmt-parts.ts).
 */
export const smtFpcbNotice = (ctx: PcbSpecContext, thickness: string): string =>
  resolvePcbSpecSet(ctx) === 'flexibleFPCB' && isUnlistedThickness(ctx, thickness)
    ? `FPCB 의뢰인데 두께가 ${withUnit(thickness, 'mm')} 입니다. SmartSMT 는 FPCB 에도 일반 PCB 의 기본값(두께 · 표면처리 · 색상)을 보냅니다 — 고객에게 확인해 [사양 수정]에서 맞춰 주세요.`
    : '';

/** SMT 의뢰의 PCB 사양에 그 규격에 없는 두께를 적었을 때의 안내(§34) — 12-30 실측에서 Standard 2.4 를 확정하자 고객 화면에는 2.0 으로 보였다. */
export const smtThicknessNotice = (ctx: PcbSpecContext, thickness: string): string => {
  if (!isUnlistedThickness(ctx, thickness)) return '';
  const next = ctx.category === 'standard' ? '고객에게 제작 규격을 Advance 로 바꿔 다시 요청받는 편이 안전합니다' : '만들 수 있는 두께인지 확인해 주세요';
  return `이 제작 규격의 목록에 없는 두께(${withUnit(thickness, 'mm')})입니다. 확정해도 SmartSMT 고객 화면에는 다른 두께로 보일 수 있습니다 — ${next}.`;
};

/** 제작기간 — '8일' · 급행이면 '3일 · 급행'. */
export const smtLeadTimeText = ({ days, urgent }: SmartsmtPcbLeadTime): string => `${String(days)}일${urgent ? ' · 급행' : ''}`;

const firstText = (spec: Readonly<Record<string, unknown>>, keys: readonly string[]): string | null => {
  for (const key of keys) {
    if (!isEmpty(spec[key])) return rawText(spec[key]);
  }
  return null;
};

function summaryOf(spec: Readonly<Record<string, unknown>>): string {
  const layers = numberOf(spec.layers);
  const thickness = firstText(spec, ['pcbThickness', 'thickness']);
  const copper = firstText(spec, ['copperWeights']) ?? (numberOf(spec.copper) === null ? null : withUnit(spec.copper, 'oz'));
  return [
    layers === null ? null : `${String(layers)}층`,
    firstText(spec, ['kindpcb']),
    thickness === null ? null : withUnit(thickness, 'mm'),
    firstText(spec, ['surfaceFinish']),
    copper,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** 가격을 물은 값(price_inputs)이 고객 사양과 다른 칸 — 둘 다 있는 칸만, 글자로 비교(10 과 '10' 은 같다). */
function inputDiffs(spec: Readonly<Record<string, unknown>>, inputs: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(inputs).flatMap(([key, value]) => {
    if (isEmpty(value) || isEmpty(spec[key])) return [];
    const a = rawText(spec[key]);
    const b = rawText(value);
    return a === b || (numberOf(a) !== null && numberOf(a) === numberOf(b)) ? [] : [`${key} ${a} ↔ ${b}`];
  });
}

/** 견적서의 PCB 블록 · 사양 — PCB 블록도 사양도 없으면 null(카드를 그리지 않는다). */
export function readSmtPcb(envelope: Readonly<Record<string, unknown>>): SmtPcbView | null {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const block = asArray(asRecord(quote.integrated).blocks).find((entry) => isRecord(entry) && entry.block === 'PCB');
  const pcb = asRecord(block);
  const detail = asRecord(pcb.detail);
  const priceInputs = asRecord(detail.price_inputs);
  const { from: specSource, spec } = readSmartsmtPcbSpec(envelope);
  if (block === undefined && specSource === null) return null;
  const sent = readSmartsmtPcbSpecSource(envelope);

  const reason = asText(pcb.reason);
  const quantities = asRecord(header.quantities);
  const totalSets = numberOf(quantities.total_set_qty);
  const makeSets = numberOf(quantities.make_set_qty);
  const spareSets = numberOf(quantities.spare_set_qty);
  const priceQty = numberOf(quantities.price_set_qty);
  const sourceQty = numberOf(pcb.source_qty);
  const specQty = numberOf(spec.qty);
  const qty = sourceQty ?? priceQty ?? specQty;
  const setsText =
    totalSets === null
      ? null
      : makeSets !== null && spareSets !== null && spareSets > 0
        ? `조립 ${String(totalSets)}세트 (제작 ${String(makeSets)} + 예비 ${String(spareSets)})`
        : `조립 ${String(totalSets)}세트`;

  const measured: SmtPcbMeasured | null =
    ['width_mm', 'height_mm', 'copper_count', 'size_source', 'size_unconfirmed'].some((key) => key in detail)
      ? {
          widthMm: asNumber(detail.width_mm),
          heightMm: asNumber(detail.height_mm),
          copperCount: asNumber(detail.copper_count),
          sizeSource: asText(detail.size_source),
          sizeUnconfirmed: typeof detail.size_unconfirmed === 'boolean' ? detail.size_unconfirmed : null,
        }
      : null;

  const warnings: string[] = [];
  const ordered = pcb.included !== false && reason !== 'NOT_ORDERED';
  const leadTime = ordered ? smartsmtPcbLeadTime(envelope) : null;
  const layers = numberOf(spec.layers);
  const copperCount = measured?.copperCount ?? null;
  if (layers !== null && copperCount !== null && layers !== copperCount) {
    warnings.push(
      `사양 층수 ${String(layers)}층 ↔ 거버에서 잰 구리층 ${String(copperCount)}층 — PCB 금액이 다른 층수로 나왔을 수 있습니다.`,
    );
  }
  if (specSource === 'pcb_spec_inputs') {
    // 담당자가 고친 칸은 고객이 보낸 값으로 견준다 — 고친 것이 어긋남으로 보이지 않게. 숫자 칸 두께는 글자 칸을 따라 바뀐 값이다.
    const customerSpec = { ...spec, ...sent, ...('pcbThickness' in sent ? { thickness: sent.pcbThickness } : {}) };
    const diffs = inputDiffs(customerSpec, priceInputs);
    if (diffs.length > 0) warnings.push(`가격을 물은 값이 고객 사양과 다릅니다 — ${diffs.join(', ')}`);
  }
  if (specQty !== null && qty !== null && specQty !== qty) {
    warnings.push(`사양 수량 ${String(specQty)}장 ↔ PCB 가격 수량 ${String(qty)}장`);
  }
  if (leadTime?.urgent === true) {
    warnings.push(`고객이 급행 제작기간(${String(leadTime.days)}일)을 골랐습니다 — SmartSMT 의 PCB 금액은 표준 가격이라 급행 금액은 담당자가 정합니다.`);
  }

  const gerber = asArray(header.files).find((file) => isRecord(file) && file.part === 'gerber_archive');

  return {
    ordered,
    kind: firstText(spec, ['currentKind']),
    summary: summaryOf(spec),
    qty,
    qtyBasis: setsText !== null && priceQty !== null ? `${setsText} → PCB 가격 ${String(priceQty)}장` : null,
    amount: asNumber(pcb.amount),
    sources: [smtSourceNote(pcb, 'PCB 제작')].flatMap((note) => note ?? []),
    unitPrice: asNumber(pcb.display_only_unit_price),
    currency: asText(pcb.amount_currency) ?? asText(header.currency),
    reason,
    requestStatus: asText(pcb.request_status),
    valuation: asText(pcb.valuation),
    priceBasis: asText(detail.price_basis),
    specSource,
    spec: [
      ...readSpecFields(spec, sent),
      ...(leadTime === null ? [] : [{ key: 'pcb_lead_time', label: '제작기간', value: smtLeadTimeText(leadTime), raw: rawText(asRecord(header.pcb_lead_time)), sent: null }]),
    ],
    leadTime,
    measured,
    warnings,
    gerberFile: asText(asRecord(gerber).name),
  };
}
