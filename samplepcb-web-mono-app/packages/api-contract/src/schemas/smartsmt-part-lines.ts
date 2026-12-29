// SmartSMT 견적서를 읽는 판정 — 부품 줄의 미실장 자리와 세트 수(docs/SMARTSMT_INTEGRATION.md §29), PCB 제작기간(§31), 시킨 공정(§33.4).
//
// 같은 판정을 부품 진행 건 만들기 · 작업지시서 · 견적 확정(API)과 관리자 화면의 NC · 부품 카드가 함께 쓴다.
//   · 미실장 자리 — 판 19 부터 줄마다 `nc_refs` 가 온다. BOM 의 미실장 표기와 고객이 바꾼 것(nc_overrides)을 합친 **최종 값**이라
//     그 칸이 있으면 그것만 본다(빈 목록이면 모두 싣는다). 판 18 까지는 줄의 mount 와 고객이 바꾼 자리로 센다.
//     줄의 `refs` 는 미실장 자리도 담은 BOM 의 자리 그대로다.
//   · 세트 수 — 고객이 수량을 바꾼 직후에 보낸 견적서는 부품 블록이 **바꾸기 전 세트 수**로 계산돼 온다(reason QTY_MISMATCH).
//     QTY_UNVERIFIED 는 다르다 — 세트 수는 맞고 몇 줄의 수량을 확인하지 못했다는 뜻이라 막지 않는다.

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): Json => (isJson(value) ? value : {});
const textList = (value: unknown): string[] =>
  Array.isArray(value) ? (value as unknown[]).filter((item): item is string => typeof item === 'string' && item !== '') : [];
const asCount = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/**
 * 순수 — 견적의 세트 수(예비 포함). SmartSMT 가 SMT 작업비를 셈하지 못한 견적서에는 `quote.quantity` 가 없다 — 그때는 머리의
 * `quantities.total_set_qty` 를 본다(12-24 서버: 167건 가운데 18건, 모두 부품이 들어 있었다). 둘 다 없으면 null.
 * 저장(sp_smt_quote.quantity) · 진행 건 만들기 · 확정 견적서가 이 함수 하나로 읽는다.
 */
export function smartsmtQuoteSets(envelope: unknown): number | null {
  const root = asRecord(envelope);
  const told = [asRecord(root.quote).quantity, asRecord(asRecord(root.header).quantities).total_set_qty];
  return told.find((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2_147_483_647) ?? null;
}

/**
 * 순수 — 고객이 시킨 공정(header.processes). **null = 네 공정 모두** — 칸이 없을 때도, 빈 목록일 때도 그렇다(SmartSMT 회신 12-27). 빈 목록을 "시킨 것
 * 없음"으로 읽지 않게 받은 견적서에서는 이 함수로만 읽는다.
 */
export function smartsmtProcessesOf(envelope: unknown): string[] | null {
  const listed = textList(asRecord(asRecord(envelope).header).processes);
  return listed.length === 0 ? null : listed;
}

/** 고객이 Pick Place 에서 미실장으로 바꾼 자리(header.user_edits.nc_overrides) — REF → true. */
export const smartsmtNcOverrides = (envelope: unknown): Readonly<Record<string, unknown>> =>
  asRecord(asRecord(asRecord(asRecord(envelope).header).user_edits).nc_overrides);

/** 순수 — 부품 줄 하나에서 싣지 않는 자리. 줄이 통째로 미실장이면 그 줄의 자리 전부, 모두 실으면 빈 목록. */
export function smartsmtLineNcRefs(line: Readonly<Json>, overrides: Readonly<Record<string, unknown>>): string[] {
  const refs = textList(line.refs);
  if (line.mount === 'NC') return refs;
  if (Array.isArray(line.nc_refs)) {
    const nc = new Set(textList(line.nc_refs));
    return refs.filter((ref) => nc.has(ref));
  }
  return refs.filter((ref) => overrides[ref] === true);
}

export interface SmartsmtQtyMismatch {
  /** 조립할 세트 수(예비 포함). */
  assembled: number | null;
  /** 부품 블록을 계산한 세트 수. */
  source: number | null;
}

/** 순수 — 부품 블록이 다른 세트 수로 계산돼 왔는가. 부품을 사지 않는 견적(고객 제공 · 주문 안 함)은 묻지 않는다. 맞으면 null. */
export function smartsmtPartsQtyMismatch(envelope: unknown): SmartsmtQtyMismatch | null {
  const root = asRecord(envelope);
  const blocks = asRecord(asRecord(root.quote).integrated).blocks;
  const block = (Array.isArray(blocks) ? (blocks as unknown[]) : []).find((entry): entry is Json => isJson(entry) && entry.block === 'PARTS');
  if (block?.included !== true) return null;
  const detail = asRecord(block.detail);
  if (block.reason !== 'QTY_MISMATCH' && !isJson(detail.qty_mismatch)) return null;
  const told = asRecord(detail.qty_mismatch);
  return {
    assembled: asCount(told.assembled_qty) ?? asCount(asRecord(asRecord(root.header).quantities).total_set_qty),
    source: asCount(told.source_qty) ?? asCount(block.source_qty),
  };
}

/**
 * 고객이 고른 PCB 제작기간(header.pcb_lead_time, 판 20~) — urgent 는 표준보다 빠른 급행이다.
 * **PCB 금액은 급행이어도 표준 가격으로 온다** — 급행 금액은 담당자가 정한다(SmartSMT 회신 12-24, §31).
 */
export interface SmartsmtPcbLeadTime {
  days: number;
  urgent: boolean;
}

/** 순수 — 견적서의 PCB 제작기간. PCB 를 시켰고 제작 규격이 Standard 일 때만 온다 — 오지 않았거나 읽을 수 없으면 null. */
export function smartsmtPcbLeadTime(envelope: unknown): SmartsmtPcbLeadTime | null {
  const told = asRecord(asRecord(asRecord(envelope).header).pcb_lead_time);
  const days = asCount(told.days);
  return days === null || days === 0 ? null : { days, urgent: told.urgent === true };
}

/** SmartSMT 가 미실장으로 읽는 글(판 19 — 12-24 회신과 실측). 대소문자는 가리지 않는다. */
const NOT_MOUNTED_WORD = /^(nc|n\.c|dnp|dnf|dni)$/i;
/** 미실장 표기를 견적서에 반영하기 시작한 판. 그 앞은 DNP 칸에 무엇이 적혀 있어도 부품으로 셌다. */
export const SMARTSMT_NC_REFS_VERSION = 19;

/** 견적서 판 번호 — 읽을 수 없으면 0. */
export const smartsmtEnvelopeVersion = (envelope: unknown): number => {
  const value = asRecord(envelope).envelope_version;
  const version = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(version) && version > 0 ? version : 0;
};

/** 순수 — BOM 의 DNP 칸에 적힌 글 가운데 미실장으로 읽지 못한 것(예: `X` · `1`). 그 줄은 실장하는 부품으로 온다 — 어느 줄인지는 견적서에 없다. */
export const unreadSmartsmtDnpMarks = (marks: readonly string[], version: number): string[] =>
  version < SMARTSMT_NC_REFS_VERSION ? [...marks] : marks.filter((mark) => !NOT_MOUNTED_WORD.test(mark.trim()));
