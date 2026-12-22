import { smtWorkNeedsNote, type AdminSmtWorkLineType, type AdminSmtWorkOrderType } from '@sp/api-contract';
import type { StatusBadge } from '@/next/components/common/badge-types';
import { smtCount } from './smt-format';

// SMT 작업지시서(docs/SMARTSMT_INTEGRATION.md §23.6) — 화면(SmtWorkOrderCard)과 인쇄(print/SmtWorkOrderDoc)가 함께 쓰는 글과 거르기.
// 줄과 수는 서버가 만든다(lib/smartsmt-work-order.ts). 여기는 그 값을 양식의 글로 바꾸기만 한다.

export type SmtWorkFilter = 'left' | 'problem' | 'checked' | 'nc' | 'all';

/** 확인할 줄이 그 칸에 드는가 — left 남은 것 · problem 모자라거나 발주하지 않은 것(확인했어도 남는다) · checked 확인한 것. 미실장(nc)은 확인할 줄이 아니다. */
export const smtWorkMatches = (line: AdminSmtWorkLineType, filter: SmtWorkFilter): boolean => {
  switch (filter) {
    case 'left':
      return line.check === null;
    case 'problem':
      return smtWorkNeedsNote(line.state);
    case 'checked':
      return line.check !== null;
    case 'nc':
      return false;
    case 'all':
      return true;
  }
};

/** 사유를 적어야 확인할 수 있는 줄의 배지 — 나머지는 null. */
export const smtWorkProblemBadge = (line: AdminSmtWorkLineType): StatusBadge | null =>
  line.state === 'short' ? { label: '모자람', variant: 'danger' } : line.state === 'unordered' ? { label: '발주 없음', variant: 'danger' } : null;

/** 실장하지 않는 부품일 수 있는 줄 — BOM 의 NC · DNP 표시가 미실장으로 오지 않은 것(줄의 checkMount). */
export const SMT_CHECK_MOUNT_LABEL = '실장 여부 확인';
export const SMT_CHECK_MOUNT_HINT = 'SmartSMT 가 구매에서 뺀 부품입니다 — BOM 에 NC · DNP 로 적힌 자리일 수 있으니 실장하는지 확인해 주세요. 수량에서는 빼지 않았습니다';

/** 순번 — 부품은 양식의 번호, 양식에 없는 PCB · 메탈마스크는 A · B. */
export const smtWorkNoText = (line: AdminSmtWorkLineType): string => (line.kind === 'pcb' ? 'A' : line.kind === 'stencil' ? 'B' : String(line.no ?? ''));

/** REF — 앞의 몇 개만. 온전한 글은 툴팁과 인쇄가 보인다. */
export const smtWorkRefsText = (refs: readonly string[], max = 5): string =>
  refs.length > max + 1 ? `${refs.slice(0, max).join(', ')} 외 ${String(refs.length - max)}` : refs.join(', ');

export const smtWorkSidesText = (sides: AdminSmtWorkOrderType['sides']): string => (sides === 'DOUBLE' ? '양면' : sides === 'SINGLE' ? '단면' : '—');

/** 수삽 핀 — '67 / 402핀'(보드 1장 / 전체). 모르는 부품이 있으면 그렇다고 적는다. */
export const smtWorkPinsText = ({ pins, sets, thtKinds }: Pick<AdminSmtWorkOrderType, 'pins' | 'sets' | 'thtKinds'>): string =>
  thtKinds === 0 ? '0핀' : pins === null ? '핀 수 모름' : sets === null ? `${smtCount(pins)}핀` : `${smtCount(pins)} / ${smtCount(pins * sets)}핀`;

/** 모자라거나 발주하지 않은 자재 — 아직 확인하지 않은 줄만. 없으면 빈 글자. */
export const smtWorkMissingText = (lines: readonly AdminSmtWorkLineType[]): string => {
  const open = lines.filter((line) => line.check === null);
  const unordered = open.filter((line) => line.state === 'unordered').length;
  const short = open.filter((line) => line.state === 'short').length;
  return [unordered === 0 ? null : `발주하지 않은 자재 ${String(unordered)}종`, short === 0 ? null : `모자란 자재 ${String(short)}종`].filter((part) => part !== null).join(' · ');
};

/** 한 줄의 수량을 말로 — 사유를 묻는 창. '소요 12 · 구매 2 — 10 모자랍니다'. */
export const smtWorkShortText = (line: AdminSmtWorkLineType): string =>
  line.state === 'unordered'
    ? `소요 ${smtCount(line.needQty)} · 발주하지 않았습니다`
    : `소요 ${smtCount(line.needQty)} · 구매 ${smtCount(line.boughtQty)} — ${smtCount(line.needQty - (line.boughtQty ?? 0))} 모자랍니다`;
