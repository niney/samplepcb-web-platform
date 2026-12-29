import {
  SMARTSMT_ASSEMBLY_SIDES_LABELS,
  SMARTSMT_ORDER_SCENARIO_LABELS,
  SMARTSMT_PACKING_MODE_LABELS,
  SMARTSMT_PARTS_FORM_LABELS,
  SMARTSMT_QUANTITY_LABELS,
  SMARTSMT_REGION_LABELS,
  SMARTSMT_STRATEGY_LABELS,
  smartsmtLabel,
  smartsmtPcbLeadTime,
  smartsmtProcessesOf,
  type SmartsmtPcbLeadTime,
} from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord, valueText } from './smt-envelope';

// 견적서(envelope)에서 고객이 요청한 것을 읽는다 — 견적 상세 맨 위 「고객 요청」 카드(docs/SMARTSMT_INTEGRATION.md §17).
// 옛 「견적서 정보」의 조건 · 수량과 「고객 요청」의 글을 한자리에 모은 것이다. 고객사 · 담당자 · 조달 방식은 견적서가 아니라
// 상세 API 가 준다(recipient · supply). 견적서 비고 · 주의 문구(remark…)는 고객이 쓴 것이 아니라 여기 없다(예상 견적 창에 있다).
// 늘 보이는 칸은 값이 없으면 「미지정」 · '—', 대부분의 의뢰에서 비어 오는 칸은 값이 있을 때만(options) 준다.

export interface SmtRequestFact {
  key: string;
  label: string;
  value: string;
  /** 값 아래 작게 덧붙이는 글. */
  side: string | null;
}

export interface SmtRequestView {
  quantity: SmtRequestFact;
  due: SmtRequestFact;
  /** 긴급 제작을 요청했다(user_edits.preorder.rush). */
  rush: boolean;
  /** 고객이 고른 PCB 제작기간(§31) — 급행이면 화면이 표지를 붙인다. 오지 않았으면 null. */
  pcbLeadTime: SmartsmtPcbLeadTime | null;
  partsForm: SmtRequestFact;
  assembly: SmtRequestFact;
  /** 값이 있을 때만 보이는 칸. */
  options: SmtRequestFact[];
  /** 고객이 쓴 글. */
  notes: SmtRequestFact[];
}

const fact = (key: string, label: string, value: string, side: string | null = null): SmtRequestFact => ({ key, label, value, side });

/** 여러 조각을 ' · ' 로 — 빈 조각은 뺀다. 모두 비었으면 null. */
const joined = (parts: readonly (string | null)[]): string | null => {
  const filled = parts.filter((part): part is string => part !== null && part !== '');
  return filled.length === 0 ? null : filled.join(' · ');
};

const codeText = (labels: Readonly<Record<string, string>>, value: unknown): string | null => {
  const code = asText(value);
  return code === null || code === '' ? null : smartsmtLabel(labels, code);
};

/** 0 보다 큰 수만 — 0 · 빈 칸은 요청하지 않은 것이다. */
const positive = (value: unknown): number | null => {
  const count = asNumber(value);
  return count !== null && count > 0 ? count : null;
};

/** 리플로우 — 사전의 '대기'(검토서의 표기)는 홀로 쓰면 기다림으로 읽혀 여기서는 풀어 쓴다. */
const reflowText = (value: unknown): string | null => {
  const code = asText(value);
  if (code === 'AIR') return '일반 Air';
  if (code === 'N2') return '질소 리플로우';
  return code === '' ? null : code;
};

/** 고객이 쓴 글 — quote_request 는 판 9 부터 { text, mb_id, … } 객체다. 쓴 사람 정보는 보이지 않는다. */
const noteText = (value: unknown): string | null => {
  const text = isRecord(value) ? asText(value.text) : asText(value);
  return text === null || text.trim() === '' ? null : text.trim();
};

/** 메탈마스크 조달 — 고객이 보내거나 예전 것을 쓰는 것만 띄운다(도급은 조달 방식 칸이 말한다, §25). */
const METAL_MASK_SUPPLY_TEXT: Readonly<Record<string, string>> = { CUSTOMER: '고객 제공(사급)', REUSE: '기존 것 재사용' };

/**
 * 부품 메모(user_edits.memos) — 고객이 smteyes 의 부품 자리(REF)마다 남긴 글. { T32: { designator, text, … } } 모양이고
 * 글만 온 옛 모양({ T32: '…' })도 읽는다. 쓴 사람 정보는 보이지 않는다. 자리 순서대로 한 줄씩.
 */
const memosText = (value: unknown): string | null => {
  if (!isRecord(value)) return null;
  const lines = Object.entries(value).flatMap(([ref, memo]) => {
    const text = noteText(memo);
    const where = (isRecord(memo) ? asText(memo.designator) : null) ?? ref;
    return text === null ? [] : [`${where}: ${text}`];
  });
  return lines.length === 0 ? null : lines.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join('\n');
};

/** 추가 작업(preorder.extras) — 글자 목록. 객체로 오면 이름을 찾고, 없으면 값 그대로. */
const extrasText = (value: unknown): string | null => {
  if (!Array.isArray(value)) return noteText(value);
  return joined(asArray(value).map((item) => (isRecord(item) ? (asText(item.label) ?? asText(item.name) ?? valueText(item)) : valueText(item))));
};

/**
 * 조립 수량 — 판 9 부터는 합계(제작 + 예비)와 PCB 가격 기준 장 수가 온다. 합계 칸이 없는 옛 양식(0.3)은 요약의 수량을 앞세우고
 * 온 칸을 이름과 함께 그대로 덧붙인다.
 */
const readQuantity = (header: Readonly<Record<string, unknown>>, fallback: number | null): SmtRequestFact => {
  const quantities = asRecord(header.quantities);
  const kind = codeText(SMARTSMT_STRATEGY_LABELS, header.strategy);
  const total = asNumber(quantities.total_set_qty);
  const count = total ?? fallback;
  const value = joined([count === null ? null : `${String(count)}세트`, kind]) ?? '—';
  if (total === null) {
    const given = Object.entries(quantities).filter(([key]) => key !== 'order_type');
    return fact('quantities', '조립 수량', value, joined(given.map(([key, item]) => `${smartsmtLabel(SMARTSMT_QUANTITY_LABELS, key)} ${valueText(item)}`)));
  }
  const make = asNumber(quantities.make_set_qty);
  const spare = asNumber(quantities.spare_set_qty);
  const price = asNumber(quantities.price_set_qty);
  return fact(
    'quantities',
    '조립 수량',
    value,
    joined([
      make === null ? null : spare !== null && spare > 0 ? `제작 ${String(make)} + 예비 ${String(spare)}` : `제작 ${String(make)}, 예비 없음`,
      price === null ? null : `PCB 가격 기준 ${String(price)}장`,
    ]),
  );
};

/** 조립 조건 — 조립을 시키지 않은 의뢰는 실장 면 · 리플로우가 와도 뜻이 없다. 공정 목록이 없으면 전부 시킨 것이다. */
const readAssembly = (envelope: Readonly<Record<string, unknown>>): SmtRequestFact => {
  const header = asRecord(envelope.header);
  const assembled = smartsmtProcessesOf(envelope)?.includes('smt') ?? true;
  return fact(
    'assembly',
    '조립 조건',
    assembled
      ? (joined([
          codeText(SMARTSMT_ASSEMBLY_SIDES_LABELS, header.assembly_sides),
          reflowText(header.reflow_atmosphere),
          codeText(SMARTSMT_PACKING_MODE_LABELS, header.packing_mode),
        ]) ?? '—')
      : '조립을 시키지 않음',
  );
};

/**
 * 컷테이프 종수 — 사람이 직접 적은 값(cut_tape_types)이 먼저다. 고객이 사급 줄에서 체크한 것은 그 칸에 오지 않고(null 그대로)
 * 셈한 종수가 SMT-P04 줄의 수량에 온다(SmartSMT 회신 12-24, §31).
 */
const cutTapesOf = (envelope: Readonly<Record<string, unknown>>): number | null => {
  const line = asArray(asRecord(envelope.quote).lines).find((entry) => isRecord(entry) && entry.code === 'SMT-P04');
  return positive(asRecord(envelope.header).cut_tape_types) ?? positive(asRecord(line).count);
};

export function readSmtRequest(envelope: Readonly<Record<string, unknown>>, quantity: number | null): SmtRequestView {
  const header = asRecord(envelope.header);
  const preorder = asRecord(asRecord(header.user_edits).preorder);
  const cutTapes = cutTapesOf(envelope);
  const pcbLeadTime = smartsmtPcbLeadTime(envelope);
  const scenario = asText(header.order_scenario);
  const counted = (key: string, label: string, unit: string): SmtRequestFact[] => {
    const count = positive(header[key]);
    return count === null ? [] : [fact(key, label, `${String(count)}${unit}`)];
  };
  const written = (key: string, label: string, text: string | null): SmtRequestFact[] => (text === null ? [] : [fact(key, label, text)]);

  return {
    quantity: readQuantity(header, quantity),
    due: fact('due_date', '희망 납기', noteText(header.due_date) ?? '미지정'),
    rush: preorder.rush === true,
    pcbLeadTime,
    partsForm: fact(
      'preorder.parts_form',
      '부품 공급 형태',
      codeText(SMARTSMT_PARTS_FORM_LABELS, preorder.parts_form) ?? '미지정',
      cutTapes === null ? null : `컷테이프 ${String(cutTapes)}종`,
    ),
    assembly: readAssembly(envelope),
    options: [
      ...(pcbLeadTime === null ? [] : [fact('pcb_lead_time', 'PCB 제작기간', `${String(pcbLeadTime.days)}일`)]),
      // 신규 · 변경이 보통이다 — 재주문일 때만 띄운다.
      ...(scenario === null || scenario === '' || scenario === 'NEW_OR_CHANGED'
        ? []
        : [fact('order_scenario', '주문 유형', smartsmtLabel(SMARTSMT_ORDER_SCENARIO_LABELS, scenario))]),
      // 메탈마스크를 고객이 보내거나 예전 것을 쓴다 — 조달 방식 칸과 같은 말을 이름으로 한 번 더 적는다.
      ...written('metal_mask_supply', '메탈마스크', METAL_MASK_SUPPLY_TEXT[asText(header.metal_mask_supply) ?? ''] ?? null),
      ...counted('hand_solder_pins', '수삽 핀 수', '핀 (보드 1장)'),
      ...counted('feeder_slots', '피더 칸 수', '칸'),
      ...counted('fixture_quantity', '고정지그', '개'),
      ...counted('inspection_qty', '검사 수량', '개'),
      ...written('preorder.region', '지역', codeText(SMARTSMT_REGION_LABELS, preorder.region)),
    ],
    notes: [
      ...written('quote_request', '고객 요청사항', noteText(header.quote_request)),
      ...written('preorder.extra_note', '추가 요청', noteText(preorder.extra_note)),
      ...written('preorder.extras', '추가 작업', extrasText(preorder.extras)),
      ...written('user_edits.memos', '부품 메모', memosText(asRecord(header.user_edits).memos)),
    ],
  };
}
