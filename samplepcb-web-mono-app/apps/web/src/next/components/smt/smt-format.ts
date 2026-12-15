import type { AdminSmtPullReplayType } from '@sp/api-contract';
import { formatBytes, formatDateTime, formatKrw } from '@/lib/format';

/**
 * 가져오기 알림에 덧붙이는 동봉 파일 한 줄 — 되받을 환경이 설정된 로컬 개발기에서만 온다(docs §13.17).
 * 그 밖의 환경(replay 없음)과 채울 것이 없던 경우는 null.
 */
export function smtPullReplayNote(replay: AdminSmtPullReplayType | undefined): string | null {
  if (replay === undefined) return null;
  if (replay.error !== null) return `동봉 파일은 ${replay.host} 에서 받지 못했습니다 — ${replay.error}`;
  if (replay.files.length > 0) {
    const rest = replay.missing.length > 0 ? ` (${String(replay.missing.length)}개는 그 환경에도 없습니다)` : '';
    return `동봉 파일 ${String(replay.files.length)}개를 ${replay.host} 에서 받아 붙였습니다${rest}`;
  }
  return replay.missing.length > 0 ? `동봉 파일은 ${replay.host} 에도 같은 것이 없어 붙이지 못했습니다` : null;
}

// SMT 화면의 표시 포맷 — 금액·시각·크기. 원화와 시각은 관리자 공용 포맷터(@/lib/format)를 그대로 쓴다.
//
// 금액의 약속(docs/SMARTSMT_INTEGRATION.md §2 "금액을 읽는 법"): **null = 미정, 0 = 0원**. 둘을 섞지 않는다.
// 최종 금액은 통합 합계(finalTotal)이고 smtTotal 은 SMT 작업비만이다 — 이름을 바꿔 부르지 않는다.

const FOREIGN = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });

/** 금액 한 칸 — null 이면 '미정', 원화는 '1,234원', 그 밖의 통화는 '1,234.5 USD'. 통화를 모르면 숫자만. */
export const smtAmount = (value: number | null, currency?: string | null): string => {
  if (value === null) return '미정';
  if (currency === 'KRW') return formatKrw(value);
  if (currency === undefined || currency === null || currency === '') return FOREIGN.format(value);
  return `${FOREIGN.format(value)} ${currency}`;
};

/** 여러 줄의 합 — 미정 줄이 있으면 smteyes 처럼 '확인 필요 N건 + 금액'. */
export const smtSumText = (sum: { known: number; unknown: number }, currency?: string | null): string =>
  sum.unknown > 0 ? `확인 필요 ${String(sum.unknown)}건 + ${smtAmount(sum.known, currency)}` : smtAmount(sum.known, currency);

/**
 * 확정 금액이 미정인데 추정 금액이 있으면 '추정 1,234원' — 확정처럼 읽히지 않게 이름을 앞에 붙인다.
 * 추정은 SmartSMT 가 고객 화면에 가견적으로 보이는 값(estimated_total)이다.
 */
export const smtEstimate = (estimated: number | null, currency?: string | null): string | null =>
  estimated === null ? null : `추정 ${smtAmount(estimated, currency)}`;

const UNIT = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 4 });

/** 부품 단가 — 소수를 버리지 않는다(27.6원). null 이면 '—'(가격 없음), 원화가 아니면 숫자만. */
export const smtUnitPrice = (value: number | null, currency?: string | null): string => {
  if (value === null) return '—';
  return currency === 'KRW' ? `${UNIT.format(value)}원` : UNIT.format(value);
};

/** 수량·개수 — null 이면 '—'(금액이 아니므로 '미정'이라 하지 않는다). */
export const smtCount = (value: number | null): string => (value === null ? '—' : FOREIGN.format(value));

/** 시각(KST, YYYY-MM-DD HH:mm). 비었거나 날짜로 읽히지 않는 글자는 받은 그대로 둔다 — 견적서의 시각은 바깥 값이다. */
export const smtDateTime = (value: string | null | undefined): string => {
  if (value === null || value === undefined || value === '') return '—';
  return Number.isNaN(new Date(value).getTime()) ? value : formatDateTime(value);
};

/** 파일·요청 크기 — null 이면 '—'. */
export const smtBytes = (value: number | null): string => (value === null ? '—' : formatBytes(value));
