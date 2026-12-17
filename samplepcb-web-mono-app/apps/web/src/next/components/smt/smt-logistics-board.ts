import type { RouteLocationRaw } from 'vue-router';
import {
  BOM_SHIPMENT_MODE_LABELS,
  SHIPMENT_TRANSPORT_LABELS,
  smtLogiRowTurn,
  type AdminSmtLogiItemType,
  type AdminSmtLogiLegType,
  type AdminSmtLogiRowType,
  type SmtLogiKind,
  type SmtLogiState,
} from '@sp/api-contract';
import { fmtKstDate, kstToday } from '@sp/utils';
import type { BadgeVariant, StatusBadge } from '@/next/components/common/badge-types';
import { pcbCaseTo } from '@/next/pcb-navigation';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { smtQuoteTo } from '@/next/smt-navigation';

// SMT 「선적·입고」의 「전체」 탭과 SMT 상세의 「선적·입고」 탭 — 서버가 준 줄을 화면의 글 · 색 · 갈 곳으로 바꾼다
// (docs/SMARTSMT_INTEGRATION.md §22). 목록과 상세가 같은 함수를 써서 같은 말을 한다.
// 무엇이 관리자 차례인가는 계약의 smtLogiRowTurn 하나가 정한다 — 파란 단추와 「할 일」 칸이 어긋나지 않게.

export const SMT_LOGI_KIND_LABELS: Readonly<Record<SmtLogiKind, string>> = { pcb: 'PCB', parts: '부품', stencil: '메탈마스크' };

/** 누가 들이는가 — 일부만 사급인 부품은 몇 종인지 함께 적는다. */
export const smtLogiSupplyText = (row: Pick<AdminSmtLogiRowType, 'supply' | 'customerLines'>): string =>
  row.supply === 'order' ? '도급' : row.customerLines === null ? '사급' : `사급 ${String(row.customerLines)}종`;

interface StateView {
  label: string;
  variant: BadgeVariant;
  /** 관리자 차례일 때의 단추 — 없으면 [보기]. */
  action?: string;
}
const STATES: Readonly<Record<SmtLogiState, StateView>> = {
  not_ordered: { label: '발주 전', variant: 'secondary' },
  direct_waiting: { label: '입고 대기', variant: 'secondary' },
  making: { label: '제조 중', variant: 'info' },
  to_ship: { label: '발송 대기', variant: 'info' },
  purchased: { label: '공급사 배송 대기', variant: 'info' },
  case_ref: { label: '발송 참조번호 필요', variant: 'warning', action: '번호 입력' },
  ship_ready: { label: '선적 요청 옴', variant: 'warning', action: '선적 처리' },
  in_transit: { label: '운송 중', variant: 'info', action: '도착 처리' },
  arrived: { label: '국내 도착', variant: 'warning', action: '통관 처리' },
  customs: { label: '통관 중', variant: 'warning', action: '입고 확인' },
  receive: { label: '입고 확인 필요', variant: 'warning', action: '입고 확인' },
  shortage: { label: '부족분 대기', variant: 'danger' },
  received: { label: '입고 완료', variant: 'success' },
  customer_waiting: { label: '입고 대기', variant: 'secondary' },
  customer_received: { label: '입고 완료', variant: 'success' },
  waived: { label: '받지 않음', variant: 'secondary' },
};

/** 상태 칩 하나 — 부품은 제조가 아니라 확인이고, 국내 배송은 통관이 없어 도착하면 바로 입고다. */
const viewOf = (kind: SmtLogiKind, state: SmtLogiState, leg: AdminSmtLogiLegType | null): StateView => {
  const view = STATES[state];
  if (state === 'making' && kind === 'parts') return { ...view, label: '협력사 확인 중' };
  if (state === 'not_ordered' && leg !== null) return { ...view, label: '구매 확인 전' };
  if (state === 'in_transit' && leg?.mode === 'domestic') return { ...view, label: '배송 중', action: '입고 확인' };
  return view;
};

/** 여러 장 가운데 줄의 상태를 말하는 발주서 — 업체 · 운송 칸이 이것을 적는다. */
export const smtLogiFrontLeg = (row: AdminSmtLogiRowType): AdminSmtLogiLegType | null => row.legs.find((leg) => leg.state === row.state) ?? null;

export const smtLogiStateBadge = (row: AdminSmtLogiRowType): StatusBadge => {
  const { label, variant } = viewOf(row.kind, row.state, smtLogiFrontLeg(row));
  return { label, variant };
};
export const smtLogiLegStateText = (kind: SmtLogiKind, leg: AdminSmtLogiLegType): string => viewOf(kind, leg.state, leg).label;

/** 표의 날짜 — 올해면 '12-05', 아니면 '2025-12-05'. 없으면 '—'. */
export const smtLogiDay = (value: string | null, today = kstToday()): string => {
  const day = fmtKstDate(value);
  return day.startsWith(`${today.slice(0, 4)}-`) ? day.slice(5) : day;
};

/** 자재가 모두 들어온 때 — 마지막으로 들어온 것의 시각. 하나라도 덜 왔거나 때를 모르면 null(받지 않기로 한 것은 기다리지 않는다). */
export function smtLogiArrivedAt(item: AdminSmtLogiItemType): string | null {
  const times = item.rows.filter((row) => row.state !== 'waived').flatMap((row) => (row.legs.length > 0 ? row.legs.map((leg) => leg.receivedAt) : [row.record?.at ?? null]));
  return times.length === 0 || times.includes(null) ? null : times.filter((at) => at !== null).reduce((last, at) => (Date.parse(at) > Date.parse(last) ? at : last));
}

/** 부품처럼 여러 업체에서 올 때 — '3 / 4곳 입고'. 한 곳이면 빈 글. */
export const smtLogiReceivedCount = (row: AdminSmtLogiRowType): string =>
  row.legs.length < 2 ? '' : `${String(row.legs.filter((leg) => leg.receivedAt !== null).length)} / ${String(row.legs.length)}곳 입고`;

/** 보내는 곳 — 업체(여럿이면 '외 N곳'), 사급은 고객. Case 없이 들인 것은 직접 산 것이고, 아직이면 Case 가 없다고 적는다. */
export const smtLogiSenderText = (row: AdminSmtLogiRowType): string => {
  if (row.supply === 'customer') return '고객';
  const front = smtLogiFrontLeg(row);
  if (front !== null) return row.legs.length > 1 ? `${front.partnerName} 외 ${String(row.legs.length - 1)}곳` : front.partnerName;
  return row.state === 'received' ? '직접 구매' : row.state === 'direct_waiting' ? '진행 건 없음' : '';
};

/** 운송 — 운송사와 송장, 아래 줄에 국내 · 국외와 수단. */
export const smtLogiCarrierText = (leg: AdminSmtLogiLegType | null): string =>
  leg === null ? '' : [leg.carrier, leg.trackingNumber].filter((text) => text !== null && text !== '').join(' ');
export const smtLogiRouteText = (leg: AdminSmtLogiLegType | null): string =>
  leg?.mode == null
    ? ''
    : [BOM_SHIPMENT_MODE_LABELS[leg.mode], leg.mode === 'international' && leg.transport !== null ? SHIPMENT_TRANSPORT_LABELS[leg.transport] : null].filter((text) => text !== null).join(' · ');

/** 업체 납기 — 아직 안 들어온 것 가운데 가장 빠른 날(납기를 모르는 공급사뿐이면 없다). 다 들어왔으면 마지막 납기. */
export const smtLogiDueAt = (row: AdminSmtLogiRowType): string | null => {
  const dues = (legs: readonly AdminSmtLogiLegType[]): string[] => legs.flatMap((leg) => leg.dueAt ?? []).sort();
  const pending = row.legs.filter((leg) => leg.receivedAt === null);
  return (pending.length > 0 ? dues(pending).at(0) : dues(row.legs).at(-1)) ?? null;
};

/** 입고한 날 — 여러 곳이면 다 들어왔을 때 마지막 날. 담당자가 적은 자재는 적은 날. */
export const smtLogiReceivedAt = (row: AdminSmtLogiRowType): string | null => {
  if (row.record !== null) return row.state === 'waived' ? null : row.record.at;
  if (row.legs.length === 0 || row.legs.some((leg) => leg.receivedAt === null)) return null;
  return row.legs.flatMap((leg) => leg.receivedAt ?? []).sort().at(-1) ?? null;
};

/** 공급사 라벨을 스캔하는 중이면 어디까지 — 들어온 뒤에는 말하지 않는다. */
export const smtLogiScanText = (leg: AdminSmtLogiLegType): string =>
  leg.scan === null || leg.scan.scanned === 0 || leg.receivedAt !== null ? '' : `스캔 ${leg.scan.scanned.toLocaleString('ko-KR')} / ${leg.scan.ordered.toLocaleString('ko-KR')}개`;

export interface SmtLogiAction {
  label: string;
  /** 관리자 차례 — 파란 단추. */
  primary: boolean;
  /** 그 일을 하는 곳 — Case 가 없는 자재는 null(목록은 SMT 상세로, 상세는 그 자리에서 적는다). */
  caseTo: RouteLocationRaw | null;
}

/** 줄의 단추 — 선적 · 입고는 그 트랙의 Case 에서 한다. 아직 발주 쪽 일이면 같은 Case 의 발주 자리로 간다. */
export const smtLogiAction = (row: AdminSmtLogiRowType, currentFullPath: string): SmtLogiAction => {
  const primary = smtLogiRowTurn(row) === 'admin';
  const own = viewOf(row.kind, row.state, smtLogiFrontLeg(row)).action;
  const ordering = row.state === 'not_ordered' || row.state === 'shortage';
  const caseTo =
    row.refId === null
      ? null
      : row.kind === 'parts'
        ? smartbomCaseTo(row.refId, ordering ? 'pos' : 'logistics', undefined, currentFullPath)
        : pcbCaseTo(row.refId, ordering ? 'pos' : 'shipments', currentFullPath, row.kind === 'stencil' ? 'mask' : 'pcb');
  // 우리가 올릴 단계가 없는데 늦었다 — 업체에 물어볼 차례다.
  return { label: primary ? (own ?? '납기 확인') : '보기', primary, caseTo };
};

/** 목록의 단추가 가는 곳 — Case 가 없으면 SMT 상세. 발주부터 할 자재는 「발주·EQ」 탭으로 연다. */
export const smtLogiListTo = (item: AdminSmtLogiItemType, row: AdminSmtLogiRowType, action: SmtLogiAction, currentFullPath: string): RouteLocationRaw | null =>
  action.caseTo ?? (item.quoteRowId === null ? null : smtQuoteTo(item.quoteRowId, currentFullPath, row.state === 'not_ordered' ? { view: 'po' } : {}));

const ARRIVED: ReadonlySet<SmtLogiState> = new Set(['received', 'customer_received', 'waived']);

/** 표 머리의 한 줄 — '입고 1 / 3'. 받지 않기로 한 것도 기다릴 것이 없다. */
export const smtLogiCountText = (rows: readonly AdminSmtLogiRowType[]): string =>
  rows.length === 0 ? '받을 자재 없음' : `입고 ${String(rows.filter((row) => ARRIVED.has(row.state)).length)} / ${String(rows.length)}`;
