import { readSmartsmtPcbSpec, type SmartsmtPcbSpecEditType } from '@sp/api-contract';
import { prisma } from './prisma';

// 담당자가 고친 PCB 사양을 SmartSMT 에 전하기 (docs/SMARTSMT_INTEGRATION.md §27.3).
//
// 담당자는 그 의뢰의 PCB 진행 건에서 사양을 고친다([사양 수정]). 그 사양(sp_order_spec.specJson)은 거버 앱의 저장 칸 · 값이고
// (kindPcb · minTraceSpacing '6/6mil' · surfaceFinish 'enig'), 견적서의 `header.user_edits.pcb_spec_inputs` 는 smteyes 의 칸 · 값이다
// (kindpcb · traceSpace 0.1524 · surfaceFinish 'ENIG'). 받을 때 옮기는 것은 lib/smartsmt-parts.ts `smtPcbSpecOf`, 여기는 그 반대 방향이다 —
// 옮긴 뒤 고객이 보낸 값과 다른 칸만 골라 확정 견적서에 싣는다(계약 applySmartsmtReview).
//
// SmartSMT 의 규칙(회신 2026-12-21) — 하나라도 어기면 **그 의뢰의 담당자 값 전체**(금액 · 부품까지)가 버려진다.
// 그래서 확실히 옮길 수 있는 칸만 싣고 나머지는 뺀다:
//   · 정해진 30 칸만. 우리 사양에는 그 밖의 칸(임피던스 · 양산 수량 …)이 있다
//   · 값은 글자(64자 이하) 또는 수만. 비우기(null)가 없으므로 담당자가 값을 지운 칸은 전하지 않는다
//   · 크기 · 수량 · 샘플/양산은 적어도 SmartSMT 값을 쓴다 — 싣지 않는다

type JsonRecord = Record<string, unknown>;
const asRecord = (value: unknown): JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : {};

// ── 우리 값 → smteyes 값 ─────────────────────────────────────────────────────────────────
// 담당자가 목록에서 고르면 거버 앱의 저장값(enig), 손으로 적으면 적은 글자(ENIG · 무광 …)가 들어 있다. 둘 다 받는다.

type PeerValue = string | number;
type Convert = (raw: string) => PeerValue | null;

const MAX_TEXT_LENGTH = 64;

/** 이름이 다른 값만 바꾼다 — 표에 없는 글자(협의한 사양)는 적은 그대로. */
const named =
  (names: Readonly<Record<string, string>>): Convert =>
  (raw) =>
    names[raw.toLowerCase()] ?? raw;
const asIs: Convert = (raw) => raw;

/** 단위가 붙은 수 하나('1.6' · '1.6mm') → 수. 그렇게 읽히지 않으면 null(싣지 않는다). */
const numberWith =
  (unit: string): ((raw: string) => number | null) =>
  (raw) => {
    const found = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*(?:${unit})?$`, 'i').exec(raw)?.[1];
    return found === undefined ? null : Number(found);
  };
const layerCount: Convert = (raw) => {
  const count = numberWith('층|l|layers?')(raw);
  return count !== null && Number.isInteger(count) && count > 0 ? count : null;
};
const millimeters = numberWith('mm');
/** 두께는 글자다 — 거버 앱과 같은 표기('1.0' · '1.6'). */
const thicknessText: Convert = (raw) => {
  const mm = numberWith('mm|t')(raw);
  if (mm === null) return null;
  return Number.isInteger(mm) ? mm.toFixed(1) : String(mm);
};
/** 패턴 폭/간격('6/6mil' · '0.2mm') → mm. 폭과 간격이 다르면 한 수로 적을 수 없다(null). */
const traceMillimeters: Convert = (raw) => {
  const mil = /^(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?)\s*)?mil$/i.exec(raw);
  if (mil?.[1] !== undefined) {
    const width = Number(mil[1]);
    return mil[2] !== undefined && Number(mil[2]) !== width ? null : Number((width * 0.0254).toFixed(4));
  }
  return /mm$/i.test(raw) ? millimeters(raw) : null;
};
/** 동박 무게 — '1oz' · '1' · '1/2oz' → 수. 딱 떨어지지 않는 분수(1/3) · 범위(~12)는 null. */
const ounces = (raw: string): number | null => {
  const found = /^(\d+(?:\.\d+)?)(?:\/(\d+))?\s*(?:oz)?$/i.exec(raw);
  if (found?.[1] === undefined) return null;
  const weight = Number(found[1]) / (found[2] === undefined ? 1 : Number(found[2]));
  return Number.isFinite(weight) && Number(weight.toFixed(2)) === weight ? weight : null;
};
const ounceText: Convert = (raw) => {
  const weight = ounces(raw);
  if (weight !== null) return `${String(weight)}oz`;
  return /^~?\d+(?:\/\d+)?$/.test(raw) ? `${raw}oz` : raw;
};

interface SpecField {
  /** 우리 사양(specJson)의 칸. */
  from: string;
  /** smteyes 의 칸. */
  to: string;
  convert: Convert;
  /** 이 칸이 바뀌면 함께 적어야 하는 짝 칸 — 동박은 글자(copperWeights)와 수(copper) 두 칸이다. */
  pair?: { to: string; convert: Convert };
}

const SPEC_FIELDS: readonly SpecField[] = [
  { from: 'layers', to: 'layers', convert: layerCount },
  // 수 칸(thickness)은 적지 않는다 — SmartSMT 가 이 칸에 맞춘다.
  { from: 'pcbThickness', to: 'pcbThickness', convert: thicknessText },
  { from: 'kindPcb', to: 'kindpcb', convert: asIs },
  { from: 'material', to: 'material', convert: named({ tg130: 'TG130-140', tg150: 'TG150-160', tg170: 'TG170-180' }) },
  {
    from: 'solderMask',
    to: 'solderMask',
    convert: named({
      녹색: 'green', 빨강: 'red', 노랑: 'yellow', 파랑: 'blue', 흰색: 'white', 검정: 'black', 유광검정: 'black', 무광검정: 'matteBlack',
      green: 'green', red: 'red', yellow: 'yellow', blue: 'blue', white: 'white', black: 'black',
    }),
  },
  { from: 'silkscreen', to: 'silkscreen', convert: named({ white: '흰색', black: '검정' }) },
  {
    from: 'surfaceFinish',
    to: 'surfaceFinish',
    convert: named({ hasl: 'HASL(lead)', hasllf: 'HASL(free)', enig: 'ENIG', osp: 'OSP', hardgold: 'Hard Gold', ag: 'Ag' }),
  },
  { from: 'copperWeights', to: 'copperWeights', convert: ounceText, pair: { to: 'copper', convert: ounces } },
  { from: 'finishedCopperAdvance', to: 'finishedCopperAdvance', convert: ounceText },
  { from: 'minTraceSpacing', to: 'traceSpace', convert: traceMillimeters },
  { from: 'minHole', to: 'minHole', convert: millimeters },
  { from: 'viaProcess', to: 'viaProcess', convert: named({ 'tenting vias': 'Tenting', 'plugged vias': 'Plugged' }) },
  { from: 'goldFingers', to: 'goldfingers', convert: named({ yes: 'Yes', no: 'No' }) },
  { from: 'halfHole', to: 'halfHole', convert: named({ yes: 'yes', no: 'no' }) },
  { from: 'panel', to: 'panel', convert: named({ yes: 'Yes', no: 'No' }) },
  { from: 'panelX', to: 'panelX', convert: asIs },
  { from: 'panelY', to: 'panelY', convert: asIs },
  { from: 'edgeRail', to: 'edgerail', convert: named({ no: 'No' }) },
  { from: 'differentDesign', to: 'differentDesign', convert: asIs },
  { from: 'etest', to: 'etest', convert: asIs },
  { from: 'cutting', to: 'cutting', convert: asIs },
];

/** 우리 사양의 칸 하나를 smteyes 값으로. 비었거나 옮길 수 없으면 null. */
function peerValueOf(spec: JsonRecord, from: string, convert: Convert): PeerValue | null {
  const raw = spec[from];
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  if (text === '') return null;
  const value = convert(text);
  if (typeof value === 'string') return value.trim() === '' || value.length > MAX_TEXT_LENGTH ? null : value;
  return value !== null && Number.isFinite(value) ? value : null;
}

/** 수로 읽히면 수로(10 과 '10', 0.1524 와 0.15239999999999998 은 같다), 아니면 대소문자를 가리지 않고 글자로 견준다. */
function sameValue(mine: PeerValue, theirs: unknown): boolean {
  if (typeof theirs !== 'string' && typeof theirs !== 'number') return false;
  if (theirs === '') return false;
  const [a, b] = [Number(mine), Number(theirs)];
  if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) < 0.0005;
  return String(mine).trim().toLowerCase() === String(theirs).trim().toLowerCase();
}

/** 담당자가 고친 PCB 사양 — 우리 사양을 smteyes 의 칸 · 값으로 옮겨, 고객이 보낸 값과 다른 칸만. 순수 함수. */
export function smtPcbSpecEdits(envelope: unknown, spec: unknown): SmartsmtPcbSpecEditType[] {
  const received = readSmartsmtPcbSpec(envelope).spec;
  const mine = asRecord(spec);
  const receivedOf = (key: string): PeerValue | null => {
    const value = received[key];
    return typeof value === 'string' || typeof value === 'number' ? value : null;
  };
  return SPEC_FIELDS.flatMap(({ from, to, convert, pair }) => {
    const value = peerValueOf(mine, from, convert);
    if (value === null || sameValue(value, received[to])) return [];
    const edits: SmartsmtPcbSpecEditType[] = [{ key: to, value, received: receivedOf(to) }];
    const paired = pair === undefined ? null : peerValueOf(mine, from, pair.convert);
    if (pair !== undefined && paired !== null && !sameValue(paired, received[pair.to])) {
      edits.push({ key: pair.to, value: paired, received: receivedOf(pair.to) });
    }
    return edits;
  });
}

const PCB_SPEC_PATH = 'header.user_edits.pcb_spec_inputs.';

/**
 * 순수 — 확정 견적서의 저장본(§28)에 실린, 담당자가 고친 PCB 사양. 결제한 견적은 이 값으로 보인다 — 그 뒤 진행 건의 사양이 바뀌어도 그대로다.
 * 고친 칸은 저장본의 staff_edits 가 말하고, 고객이 보낸 값은 받은 견적서에서 읽는다.
 */
export function confirmedPcbSpecEdits(confirmed: unknown, envelope: unknown): SmartsmtPcbSpecEditType[] {
  const root = asRecord(confirmed);
  const saved = asRecord(asRecord(asRecord(root.header).user_edits).pcb_spec_inputs);
  const received = readSmartsmtPcbSpec(envelope).spec;
  const valueOf = (value: unknown): PeerValue | null => (typeof value === 'string' || typeof value === 'number' ? value : null);
  return (Array.isArray(root.staff_edits) ? root.staff_edits : []).flatMap((entry: unknown): SmartsmtPcbSpecEditType[] => {
    const path = asRecord(entry).path;
    if (typeof path !== 'string' || !path.startsWith(PCB_SPEC_PATH)) return [];
    const key = path.slice(PCB_SPEC_PATH.length);
    const value = valueOf(saved[key]);
    return value === null ? [] : [{ key, value, received: valueOf(received[key]) }];
  });
}

/** SmartSMT 에 전하는 칸만 놓고 보면 두 사양이 같은가 — 다르면 이미 보낸 견적을 풀어 다시 보내게 한다(§27.3). */
export function sameSmtPeerSpec(a: unknown, b: unknown): boolean {
  const [left, right] = [asRecord(a), asRecord(b)];
  return SPEC_FIELDS.every(({ from, convert }) => {
    const before = peerValueOf(left, from, convert);
    const after = peerValueOf(right, from, convert);
    return before === null || after === null ? before === after : sameValue(before, after);
  });
}

/**
 * 그 의뢰의 PCB 진행 건에서 담당자가 고친 사양 — 진행 건이 없거나 지워졌거나 **이 견적**의 것이 아니면 빈 목록.
 * 새 견적과 어긋난 진행 건(옛 견적으로 만든 것)의 사양을 실으면 고객이 새로 고른 값을 덮는다(부품과 같은 규칙, §14.2).
 * sameContent — 앞 견적에 이어진 채여도 내용이 이 견적과 같다고 이미 견준 때(관리자 미리보기, §29.7).
 */
export async function loadSmtPcbSpecEdits(
  orderRowId: bigint,
  quoteRowId: bigint,
  envelope: unknown,
  options: { sameContent?: boolean } = {},
): Promise<SmartsmtPcbSpecEditType[]> {
  const part = await prisma.spSmtPart.findFirst({
    where: { orderRefId: orderRowId, kind: 'pcb' },
    select: { refId: true, quoteRefId: true },
  });
  if (part === null || (part.quoteRefId !== quoteRowId && options.sameContent !== true)) return [];
  const spec = await prisma.spOrderSpec.findUnique({ where: { id: part.refId }, select: { status: true, specJson: true } });
  return spec?.status === 'active' ? smtPcbSpecEdits(envelope, spec.specJson) : [];
}
