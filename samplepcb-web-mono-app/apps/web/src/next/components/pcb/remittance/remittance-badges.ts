import { PCB_REMITTANCE_STATUS_LABELS, type PcbRemittanceStatusType } from '@sp/api-contract';
import { kstDateOnly, kstToday } from '@sp/utils';
import type { PcbBadge } from '@/next/components/pcb/pcb-badges';

// 송금 화면 배지 사전 — 키트(pcb-badges.ts)와 같은 뜻 규칙: warning=기다림·주의, success=끝남,
// danger=문제, secondary=중립. 송금 원장(목록·패널)만 쓰므로 송금 폴더에 둔다.

const STATUS_VARIANT: Record<PcbRemittanceStatusType, PcbBadge['variant']> = {
  unpaid: 'secondary',
  partial: 'warning',
  paid: 'success',
  over: 'danger',
};

/** 발주서 1건의 지급 상태(서버 summarizePcbRemittances 판정). */
export const pcbRemittanceStatusBadge = (status: PcbRemittanceStatusType): PcbBadge => ({
  label: PCB_REMITTANCE_STATUS_LABELS[status],
  variant: STATUS_VARIANT[status],
});

/** 무상 A/S 재생산 회차 — 지급 대상이 아니다(잔액 0 취급). 지급 상태 대신 이 배지를 세운다. */
export const PCB_FREE_AS_BADGE: PcbBadge = { label: '무상 A/S', variant: 'success' };

/** 같은 프로젝트가 A/S 회차만큼 여러 줄로 선다 — Case·포털과 같은 회차 표지. */
export const pcbReorderRoundBadge = (round: number): PcbBadge => ({
  label: `${String(round)}차`,
  variant: 'danger',
});

const DAY_MS = 86_400_000;
/** 송금 예정일까지 남은 날·지연 — 미지급 잔액이 있을 때만 말한다(완납 뒤 과거 일정 경고는 끈다).
 *  목록 행과 송금 팝업이 같은 말을 하게 한 곳에 둔다. tone: danger=지연, warning=오늘, info=남음. */
export const pcbRemittanceDueTiming = (
  dueOn: string | null,
  balance: number,
): { label: string; tone: 'danger' | 'warning' | 'info' } | null => {
  const day = kstDateOnly(dueOn);
  if (day === null || balance <= 0) return null;
  const delta = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${kstToday()}T00:00:00Z`)) / DAY_MS);
  if (delta < 0) return { label: `${String(-delta)}일 지연`, tone: 'danger' };
  if (delta === 0) return { label: '오늘', tone: 'warning' };
  return { label: `D-${String(delta)}`, tone: 'info' };
};
