import {
  SMARTSMT_BLOCK_LABELS,
  SMARTSMT_BLOCK_REASONS,
  SMARTSMT_FILE_CHECK_LABELS,
  SMARTSMT_LINE_STATUS_LABELS,
  SMARTSMT_PART_MATCH_LABELS,
  SMARTSMT_QUOTE_STATUS_LABELS,
  SMARTSMT_RECEIVE_RESULT_LABELS,
  SMARTSMT_SEND_STAGE_LABELS,
  SMARTSMT_SOURCE_LABELS,
  smartsmtLabel,
  type SmtPartKind,
  type SmtTrackStep,
} from '@sp/api-contract';
import type { BadgeVariant, StatusBadge } from '@/next/components/common/badge-types';
import { ADMIN_ATTENTION_META, ADMIN_ATTENTION_REASON_LABEL } from '@/next/components/smartbom/smartbom-badges';

// SMT 모듈 배지 사전 — 색은 모듈마다 한 곳(docs/ADMIN_NEXT_UI.md §8). 라벨은 계약 패키지의 SmartSMT 사전
// (smartsmt.ts)을 그대로 쓰고, 여기서는 색만 정한다. 사전에 없는 코드는 **코드 그대로** 보인다 — SmartSMT 가
// 값을 늘려도 화면이 깨지거나 값을 숨기지 않게(smartsmtLabel).
// 뜻별 variant(common/badge-types.ts): warning=기다림·주의, info=진행, success=끝남, danger=문제,
// secondary=중립·이력, outline=부가 표지.
// <Badge :variant="b.variant">{{ b.label }}</Badge>

export type SmtBadge = StatusBadge;

const QUOTE_STATUS: Readonly<Record<string, BadgeVariant>> = {
  REVIEW_REQUIRED: 'warning',
  CALCULATED: 'success',
};

/** 견적 상태(quote.quote_status). 모르는 값은 코드 그대로 중립색. */
export const smtQuoteStatusBadge = (status: string | null): SmtBadge => ({
  label: smartsmtLabel(SMARTSMT_QUOTE_STATUS_LABELS, status, '상태 없음'),
  variant: status === null ? 'secondary' : (QUOTE_STATUS[status] ?? 'secondary'),
});

// ── 견적관리 목록의 「견적 검토 상태」(docs §15) ──────────────────────────────────────────────
// 보내기 전에는 PCB · 메탈마스크 · 부품 · SMT 가 저마다 어디까지 왔는지를 같은 네 낱말로 말한다.
const REVIEW_STEP: Readonly<Record<SmtTrackStep, SmtBadge>> = {
  waiting: { label: '대기', variant: 'warning' },
  working: { label: '검토 중', variant: 'info' },
  confirmed: { label: '확정', variant: 'success' },
  unlinked: { label: '연결 없음', variant: 'secondary' },
};
const TRACK_NAME: Readonly<Record<SmtPartKind, string>> = { pcb: 'PCB', stencil: '메탈마스크', parts: '부품' };
const TRACK_HINT: Readonly<Record<SmtPartKind, Readonly<Record<SmtTrackStep, string>>>> = {
  pcb: {
    waiting: '협력사 견적요청 전',
    working: '협력사 견적 진행 중 — 확정가 등록 전',
    confirmed: '확정가 등록됨',
    unlinked: '이어진 PCB 진행 건 없음 — 금액은 견적 상세에서 직접 넣습니다',
  },
  // 메탈마스크는 SMT 견적을 막지 않는다(§19) — 확정 전이면 SmartSMT 금액으로 보낸다.
  stencil: {
    waiting: '협력사 견적요청 전 — SMT 견적은 SmartSMT 금액으로 보낼 수 있습니다',
    working: '협력사 견적 진행 중 — 공급가 등록 전(SMT 견적은 SmartSMT 금액으로 보낼 수 있습니다)',
    confirmed: '공급가 등록됨',
    unlinked: '이어진 메탈마스크 진행 건 없음 — 금액은 견적서의 값을 씁니다',
  },
  parts: {
    waiting: '부품 검토 시작 전',
    working: '부품 검토 중 — 고객 회신 확정 전',
    confirmed: '고객 회신 확정됨',
    unlinked: '이어진 BOM 진행 건 없음 — 금액은 견적 상세에서 직접 넣습니다',
  },
};

/** 트랙(PCB · 메탈마스크 · 부품)의 진행 — 라벨은 'PCB 확정'처럼 이름을 앞세운다. */
export const smtTrackStepBadge = (kind: SmtPartKind, step: SmtTrackStep): SmtBadge & { hint: string } => ({
  label: `${TRACK_NAME[kind]} ${REVIEW_STEP[step].label}`,
  variant: kind === 'stencil' && step === 'waiting' ? 'secondary' : REVIEW_STEP[step].variant,
  hint: TRACK_HINT[kind][step],
});

/** SMT 담당자의 차례 — 손대지 않았으면 대기, 임시 저장했으면 검토 중. 보낸 견적(confirmed)은 부르지 않는다. */
export const smtOwnStepBadge = (reviewStatus: string | null): SmtBadge & { hint: string } =>
  reviewStatus === null
    ? { label: `SMT ${REVIEW_STEP.waiting.label}`, variant: REVIEW_STEP.waiting.variant, hint: '견적 작성 전' }
    : { label: `SMT ${REVIEW_STEP.working.label}`, variant: REVIEW_STEP.working.variant, hint: '임시 저장됨 — 고객에게 보내기 전' };

/** 합계를 막은 블록(blocked_by) — 비어 있으면 null(배지 없음). 최종 금액이 미정이라는 문제 신호다. */
export const smtBlockedBadge = (blockedBy: readonly string[]): SmtBadge | null =>
  blockedBy.length === 0 ? null : { label: `합계 막힘: ${smtBlockNames(blockedBy)}`, variant: 'danger' };

/** 블록 이름들(PCB · PARTS · SHIPPING · DETAIL)을 한국어로 이어 붙인다. 모르는 이름은 코드 그대로. */
export const smtBlockNames = (blocks: readonly string[]): string =>
  blocks.map((block) => smartsmtLabel(SMARTSMT_BLOCK_LABELS, block)).join(', ');

/** 견적 단계(견적서 맨 위 send_stage) — 고객이 요청한 견적인가, CPL 없는 주문의 자동 전달(담당자 확인용)인가. 칸이 없으면 null. */
export const smtSendStageBadge = (stage: unknown): SmtBadge | null =>
  typeof stage !== 'string' || stage === ''
    ? null
    : { label: smartsmtLabel(SMARTSMT_SEND_STAGE_LABELS, stage), variant: stage === 'REVIEWING' ? 'warning' : 'info' };

/** 출처 — push(전송)·pull(가져오기). 부가 표지라 outline. */
export const smtSourceBadge = (source: string): SmtBadge => ({
  label: smartsmtLabel(SMARTSMT_SOURCE_LABELS, source),
  variant: 'outline',
});

const FILE_CHECK: Readonly<Record<string, BadgeVariant>> = {
  match: 'success',
  unlisted: 'warning',
  missing: 'secondary',
};

/** 동봉 파일 대조 결과 — match 일치 · unlisted 목록에 없음 · missing 파일 없음. */
export const smtFileCheckBadge = (check: string): SmtBadge => ({
  label: smartsmtLabel(SMARTSMT_FILE_CHECK_LABELS, check),
  variant: FILE_CHECK[check] ?? 'outline',
});

const RECEIVE_RESULT: Readonly<Record<string, BadgeVariant>> = {
  accepted: 'success',
  duplicate: 'secondary',
  rejected: 'warning',
  failed: 'danger',
};

/** 수신 기록의 결과 — accepted 받음 · duplicate 이미 받은 견적 · rejected 거절(4xx) · failed 실패(5xx). */
export const smtReceiveResultBadge = (result: string): SmtBadge => ({
  label: smartsmtLabel(SMARTSMT_RECEIVE_RESULT_LABELS, result),
  variant: RECEIVE_RESULT[result] ?? 'outline',
});

/** 견적 줄 상태(lines[].status) — 빈 글자는 확정, 그 밖은 사람이 볼 줄이라 주의색. */
export const smtLineStatusBadge = (status: string): SmtBadge =>
  status === ''
    ? { label: '확정', variant: 'secondary' }
    : { label: smartsmtLabel(SMARTSMT_LINE_STATUS_LABELS, status), variant: 'warning' };

const PART_MATCH: Readonly<Record<string, BadgeVariant>> = {
  MATCHED: 'success',
  REVIEW: 'warning',
  NOSTOCK: 'warning',
  UNMATCHED: 'danger',
  EXCLUDED: 'secondary',
};

/** 부품 줄의 검색 결과(detail.lines[].match). 값이 없으면 null(배지 없음), 모르는 값은 코드 그대로. */
export const smtPartMatchBadge = (match: string | null): SmtBadge | null =>
  match === null || match === ''
    ? null
    : { label: smartsmtLabel(SMARTSMT_PART_MATCH_LABELS, match), variant: PART_MATCH[match] ?? 'outline' };

/**
 * 통합 합계 블록의 사유(reason) → "합계에 드는가". 사유가 없으면 정상이라 합계에 든다.
 * no 안 든다(합계를 막는다) · amount_only 금액은 있지만 안 든다 · na 해당 없음(이 주문에서 사지 않음).
 * 사전에 없는 사유는 드는지 알 수 없다 — 코드 그대로 두고 '알 수 없음'.
 */
export const smtBlockReasonLabel = (reason: string | null): string =>
  reason === null || reason === '' ? '—' : (SMARTSMT_BLOCK_REASONS[reason]?.label ?? reason);

export const smtBlockCountedBadge = (reason: string | null): SmtBadge => {
  if (reason === null || reason === '') return { label: '든다', variant: 'success' };
  const counted = SMARTSMT_BLOCK_REASONS[reason]?.counted;
  if (counted === 'no') return { label: '안 든다', variant: 'danger' };
  if (counted === 'amount_only') return { label: '금액은 있지만 안 든다', variant: 'warning' };
  if (counted === 'na') return { label: '해당 없음', variant: 'secondary' };
  return { label: '알 수 없음', variant: 'outline' };
};

/**
 * 영카트 주문 상태(docs §13) — 담지 않았으면 null(배지 없음). 주문된 의뢰는 결제까지 갈라 보인다:
 * 입금 대기(warning — 관리자가 입금확인할 일) · 결제 완료(success, 주문 헤더의 상태를 그대로) · 장바구니 · 주문 취소.
 */
export const smtShopOrderBadge = (
  shopOrder: { state: string; odStatus: string | null; isPaid: boolean } | null,
): SmtBadge | null => {
  if (shopOrder === null || shopOrder.state === 'none') return null;
  if (shopOrder.state === 'cart') return { label: '장바구니 담김', variant: 'outline' };
  if (shopOrder.state === 'canceled') return { label: '주문 취소', variant: 'secondary' };
  if (!shopOrder.isPaid) return { label: '주문됨 · 입금 대기', variant: 'warning' };
  const status = shopOrder.odStatus ?? '';
  return { label: status === '' || status === '입금' ? '주문됨 · 결제 완료' : `주문됨 · ${status}`, variant: 'success' };
};

/** 주문 · 결제 큐의 주문 상태 — 주문 헤더의 상태(주문 · 입금 … 완료 · 취소)를 색으로 가른다. */
export const smtPaymentStatusBadge = (item: { odStatus: string; isPaid: boolean }): SmtBadge => {
  if (item.odStatus === '취소') return { label: '취소', variant: 'secondary' };
  if (item.odStatus === '완료') return { label: '완료', variant: 'success' };
  if (!item.isPaid) return { label: '입금 대기', variant: 'warning' };
  return { label: item.odStatus === '입금' ? '결제 완료' : item.odStatus, variant: 'info' };
};

/** 주문 · 결제 큐의 SMT 줄 — 취소된 줄 · 지난 주문 시도는 흐리게 가른다. */
export const smtPaymentLineBadge = (line: { ctStatus: string; isCanceled: boolean; isCurrentAttempt: boolean }): SmtBadge =>
  line.isCanceled
    ? { label: line.ctStatus, variant: 'secondary' }
    : !line.isCurrentAttempt
      ? { label: '지난 주문', variant: 'secondary' }
      : { label: line.ctStatus === '주문' ? '입금 대기' : line.ctStatus, variant: line.ctStatus === '주문' ? 'warning' : 'outline' };

/** 견적서의 owner_mb_id 가 우리 회원인가 — null 은 모름(아이디가 오지 않았거나 대조 실패), 표지를 달지 않는다. */
export const smtMemberBadge = (isMember: boolean | null): SmtBadge | null =>
  isMember === false ? { label: '회원 아님', variant: 'warning' } : null;

// ── 부품 블록이 가리키는 BOM 견적 행(docs/SMARTSMT_INTEGRATION.md §12.17) ───────────────────────────────────────
// 관리자 BOM 상세 「검토 상태」와 같은 배지 · 사유 — 색과 글은 SmartBOM 모듈의 사전(smartbom-badges.ts)을 그대로 쓴다.
// 서버가 문자열로 주므로(계약 partsBom.rows[].attention) 사전에 없는 값은 코드 그대로 중립색으로 보인다.
const BOM_ATTENTION: Readonly<Record<string, { label: string; variant: BadgeVariant } | undefined>> = ADMIN_ATTENTION_META;
const BOM_ATTENTION_REASON: Readonly<Record<string, string | undefined>> = ADMIN_ATTENTION_REASON_LABEL;

/** BOM 견적 행의 검토 상태(즉시 처리 · 구매 확인 · 기술 검토 · 문의 진행 · 정상 · 제외). */
export const smtBomAttentionBadge = (kind: string): SmtBadge => {
  const meta = BOM_ATTENTION[kind];
  return meta === undefined ? { label: kind, variant: 'secondary' } : { label: meta.label, variant: meta.variant };
};

/** 검토 사유 — 앞의 몇 개만 잇고 나머지는 '외 N'. 사유가 없으면 빈 글. */
export const smtBomAttentionReasons = (reasons: readonly string[], max = 2): string => {
  const labels = reasons.slice(0, max).map((reason) => BOM_ATTENTION_REASON[reason] ?? reason);
  return labels.join(' · ') + (reasons.length > max ? ` 외 ${String(reasons.length - max)}` : '');
};

/** BOM 견적 행의 검토 상태 배지 — 관리자 확인 기록을 반영한다(BOM 상세 품목 표와 같은 글: 확인 완료 · 미매칭 확인 · 재확인 필요). */
export const smtBomReviewBadge = (row: {
  attention: { kind: string; reasons: readonly string[] };
  review: { required: boolean; completed: boolean; stale: boolean };
}): SmtBadge => {
  if (row.review.required && row.review.completed) {
    return { label: row.attention.reasons.includes('unmatched') ? '미매칭 확인' : '확인 완료', variant: 'success' };
  }
  const badge = smtBomAttentionBadge(row.attention.kind);
  return row.review.stale ? { label: '재확인 필요', variant: badge.variant } : badge;
};
