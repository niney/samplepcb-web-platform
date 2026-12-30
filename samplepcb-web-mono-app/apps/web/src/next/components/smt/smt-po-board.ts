import type { RouteLocationRaw } from 'vue-router';
import { smtInHouseSourceText, smtPoRowTurn, type AdminSmtPoBoardItemType, type AdminSmtPoRowType, type SmtPoRowKind, type SmtPoRowState } from '@sp/api-contract';
import { fmtKstDate, kstToday } from '@sp/utils';
import type { BadgeVariant, StatusBadge } from '@/next/components/common/badge-types';
import { pcbEqReviewBadge, pcbEqReworkBadge, pcbEqRowTitle } from '@/next/components/pcb/pos/pos-badges';
import { pcbCaseTo } from '@/next/pcb-navigation';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { smtQuoteTo } from '@/next/smt-navigation';

// SMT 「발주·EQ」의 「전체」 탭 — 서버가 준 줄을 화면의 글 · 색 · 갈 곳으로 바꾼다(docs/SMARTSMT_INTEGRATION.md §20).
// 무엇이 관리자 차례인가는 계약의 smtPoRowTurn 하나가 정한다 — 파란 단추와 「할 일」 칸이 어긋나지 않게.
// 색의 뜻은 다른 목록과 같다(badge-types.ts): warning=할 일 · info=기다림 · success=끝남 · danger=문제 · secondary=중립.

export const SMT_PO_KIND_LABELS: Readonly<Record<SmtPoRowKind, string>> = { pcb: 'PCB', parts: '부품', stencil: '메탈마스크', smt: 'SMT 조립' };

interface StateView {
  label: string;
  variant: BadgeVariant;
  /** 관리자 차례일 때의 단추 — 없으면 [보기]. */
  action?: string;
}
const STATES: Readonly<Record<SmtPoRowState, StateView>> = {
  no_case: { label: '진행 건 없음', variant: 'danger', action: '처리하기' },
  rfq_none: { label: '견적요청 전', variant: 'warning', action: '견적요청' },
  rfq_waiting: { label: '협력사 회신 대기', variant: 'info' },
  rfq_select: { label: '협력사 선정 필요', variant: 'warning', action: '발주하기' },
  po_ready: { label: '발주 전', variant: 'warning', action: '발주하기' },
  purchase: { label: '구매 확인', variant: 'warning', action: '구매 확인' },
  po_waiting: { label: '협력사 확인 중', variant: 'info' },
  eq_approve: { label: 'EQ 승인 대기', variant: 'warning', action: 'EQ 확인' },
  eq_customer: { label: '고객 회신 대기', variant: 'info' },
  producing: { label: '생산 중', variant: 'info' },
  shortage: { label: '부족분 발주 필요', variant: 'danger', action: '발주하기' },
  ordered: { label: '생산 완료', variant: 'success' },
  shipping: { label: '선적 중', variant: 'info' },
  received: { label: '입고 완료', variant: 'success' },
  customer_waiting: { label: '고객 제공 · 입고 대기', variant: 'secondary' },
  customer_received: { label: '고객 제공 · 입고', variant: 'success' },
  waived: { label: '받지 않음', variant: 'secondary' },
  confirm_answered: { label: '회신 옴', variant: 'warning', action: '회신 확인' },
  confirm_waiting: { label: '고객 회신 대기', variant: 'info' },
};

/** 진행 칩. 메탈마스크의 확인 단계는 EQ 라고 부르지 않는다(§19). */
export const smtPoStateBadge = (row: AdminSmtPoRowType): StatusBadge => {
  const { label, variant } = STATES[row.state];
  if (row.state === 'purchase' && row.purchase !== null) return { label: `${label} ${String(row.purchase.done)} / ${String(row.purchase.total)}`, variant };
  if (row.state === 'eq_approve' && row.kind === 'stencil') return { label: '확인 승인 대기', variant };
  if (row.state === 'ordered' && row.kind === 'parts') return { label: '구매 완료', variant };
  return { label, variant };
};

/** 업체 칸 — 발주 전에는 견적요청의 회신 수, 발주 뒤에는 업체 이름(여럿이면 '외 N곳'). 업체가 없는 줄은 빈 글. */
export const smtPoPartnerText = (row: AdminSmtPoRowType): string => {
  if (row.partnerName !== null) return row.partnerCount > 1 ? `${row.partnerName} 외 ${String(row.partnerCount - 1)}곳` : row.partnerName;
  if (row.rfq !== null && row.rfq.sent > 0) return `견적 회신 ${String(row.rfq.replied)} / ${String(row.rfq.sent)}곳`;
  if (row.state === 'customer_waiting' || row.state === 'customer_received') return '고객';
  return row.kind !== 'smt' && row.state === 'received' && row.refId === null ? smtInHouseSourceText(row.kind) : '';
};

/** EQ · 확인 칸 — 되돌아온 까닭 · 고객 회신 회차 · 승인 여부. 말할 것이 없으면 null. */
export const smtPoEqBadge = (row: AdminSmtPoRowType): (StatusBadge & { title?: string }) | null => {
  if (row.kind !== 'pcb' && row.kind !== 'stencil') return null;
  if (row.rework !== null) return pcbEqReworkBadge(row.kind === 'stencil' ? 'stencil' : 'eq', row.rework);
  if (row.eqApproved) return { label: row.kind === 'stencil' ? '확인 완료' : 'EQ 승인', variant: 'secondary' };
  if (row.eqReview === null && row.eqAi === null) return null;
  return { ...pcbEqReviewBadge(row.eqReview, row.eqAi), title: pcbEqRowTitle(row.eqReview, row.eqAi) };
};

/** 끝나지 않은 SMT 확인 요청(§13.9) — 회신이 온 것을 먼저 말한다. 없으면 null. */
export const smtPoConfirmBadge = (row: AdminSmtPoRowType): StatusBadge | null =>
  row.confirms.answered > 0
    ? { label: `확인 회신 ${String(row.confirms.answered)}건`, variant: 'warning' }
    : row.confirms.requested > 0
      ? { label: `확인 요청 ${String(row.confirms.requested)}건`, variant: 'info' }
      : null;

export interface SmtPoAction {
  label: string;
  /** 관리자 차례 — 파란 단추. */
  primary: boolean;
  to: RouteLocationRaw | null;
  /** 트랙에는 할 일이 없고 고객 확인 요청의 회신만 남았다 — 갈 곳이 SMT 상세의 확인 요청 카드다. */
  confirmOnly: boolean;
}

/**
 * 줄의 단추 — 그 일을 하는 곳으로 간다: 발주 · EQ · 구매 확인은 그 트랙의 Case, Case 가 없는 줄과 고객 확인 요청은 SMT 상세.
 * 돌아올 주소(지금 목록)를 실어 보낸다.
 */
export const smtPoAction = (item: AdminSmtPoBoardItemType, row: AdminSmtPoRowType, currentFullPath: string): SmtPoAction => {
  const view = STATES[row.state];
  const primary = smtPoRowTurn(row) === 'admin';
  // 트랙의 일이 남았으면 그것부터다 — 확인 요청의 회신은 그 일이 없을 때 이 단추가 맡는다(칩은 늘 그 자리로 간다).
  const confirmOnly = row.confirms.answered > 0 && view.action === undefined;
  const smtTo = item.quoteRowId === null ? null : smtQuoteTo(item.quoteRowId, currentFullPath, row.kind === 'smt' || confirmOnly ? { section: 'eq' } : {});
  const trackTo =
    row.refId === null || confirmOnly
      ? null
      : row.kind === 'parts'
        ? smartbomCaseTo(row.refId, 'pos', undefined, currentFullPath)
        : pcbCaseTo(row.refId, 'pos', currentFullPath, row.kind === 'stencil' ? 'mask' : 'pcb');
  return { label: confirmOnly ? '회신 확인' : primary ? (view.action ?? '보기') : '보기', primary, to: trackTo ?? smtTo, confirmOnly };
};

const DAY_MS = 86_400_000;
/** 희망 납기까지 남은 날 — 'D-2' · '오늘' · '3일 지남'. 배송한 의뢰 · 납기 없는 의뢰는 null. urgent 는 사흘 안이거나 지났을 때. */
export const smtPoDue = (item: { dueOn: string | null; bucket: string }, today = kstToday()): { label: string; urgent: boolean } | null => {
  if (item.dueOn === null || item.bucket === 'closed') return null;
  const days = Math.round((Date.parse(item.dueOn) - Date.parse(today)) / DAY_MS);
  if (Number.isNaN(days)) return null;
  return { label: days === 0 ? '오늘' : days > 0 ? `D-${String(days)}` : `${String(-days)}일 지남`, urgent: days <= 3 };
};

/** 업체 납기 칸. */
export const smtPoDueAtText = (row: AdminSmtPoRowType): string => fmtKstDate(row.dueAt);
