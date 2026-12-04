import type { AdminSmtOrderDeleteResponseType } from '@sp/api-contract';

// 주문 삭제의 확인 문장 · 결과 문장 — 목록(선택 삭제)과 상세(한 건 삭제)가 같은 말을 쓰게 한 곳에 둔다.
// 삭제는 하드 삭제이고 확정한 주문도 막지 않는다(사용자 결정 2026-12-04) — 막는 대신 무엇이 사라지는지를 알린다.

export interface SmtDeleteTarget {
  orderId: string;
  /** 마지막 견적을 관리자가 확정했는가 — 고객 견적관리에 확정 금액으로 보이고 있다. */
  confirmed: boolean;
}

/** 확인 대화상자 본문. 건수가 많아도 주문 번호는 앞의 몇 개만 보인다. */
export function smtDeleteConfirmMessage(targets: readonly SmtDeleteTarget[]): string {
  const lines: string[] = [];
  if (targets.length === 1) {
    lines.push(`주문 ${targets[0]?.orderId ?? ''} 을(를) 삭제합니다.`);
  } else {
    const shown = targets.slice(0, 5).map((target) => target.orderId);
    const more = targets.length - shown.length;
    lines.push(
      `선택한 주문 ${String(targets.length)}건을 삭제합니다.`,
      `${shown.join(', ')}${more > 0 ? ` 외 ${String(more)}건` : ''}`,
    );
  }
  lines.push('주문의 견적 · 확정 금액 · 동봉 파일이 모두 지워지고 되돌릴 수 없습니다.');
  const confirmed = targets.filter((target) => target.confirmed).length;
  if (confirmed > 0) {
    lines.push(
      `확정한 견적이 있는 주문 ${String(confirmed)}건이 포함돼 있습니다 — 고객 견적관리의 SMT 행에서도 사라집니다.`,
    );
  }
  lines.push('지운 뒤 SmartSMT 가 같은 주문을 다시 보내거나 가져오면 새 주문으로 다시 생깁니다.');
  return lines.join('\n');
}

export interface SmtDeleteOutcome {
  tone: 'success' | 'warning';
  text: string;
}

/** 삭제 결과 한 줄 — 일부를 건너뛰었으면 이유별 건수를 덧붙이고 경고색으로 알린다. */
export function smtDeleteOutcome(data: AdminSmtOrderDeleteResponseType['data']): SmtDeleteOutcome {
  const protectedCount = data.skipped.filter((entry) => entry.reason === 'protected').length;
  const missingCount = data.skipped.filter((entry) => entry.reason === 'not_found').length;
  const orderedCount = data.skipped.filter((entry) => entry.reason === 'ordered').length;
  const parts: string[] = [];
  if (data.deletedCount > 0) {
    parts.push(
      `주문 ${String(data.deletedCount)}건을 삭제했습니다 (견적 ${String(data.quoteCount)}건 · 파일 ${String(data.fileCount)}개).`,
    );
  }
  if (protectedCount > 0) parts.push(`삭제할 수 없는 주문 ${String(protectedCount)}건은 건너뛰었습니다.`);
  // 이행 파트의 Case 가 있는 의뢰(docs §13.6) — 그 Case 가 상위 주문을 잃지 않게 지우지 않는다.
  const fulfillingCount = data.skipped.filter((entry) => entry.reason === 'in_fulfillment').length;
  if (fulfillingCount > 0) parts.push(`이행 중인 의뢰(PCB · 부품 Case 가 있음) ${String(fulfillingCount)}건은 건너뛰었습니다.`);
  // 영카트에서 주문된 의뢰(docs §13) — 주문을 취소해야 지울 수 있다.
  if (orderedCount > 0) parts.push(`고객이 주문한 의뢰 ${String(orderedCount)}건은 건너뛰었습니다 — 주문을 취소한 뒤 지울 수 있습니다.`);
  if (missingCount > 0) parts.push(`이미 없는 주문 ${String(missingCount)}건은 건너뛰었습니다.`);
  return {
    tone: data.skipped.length === 0 ? 'success' : 'warning',
    text: parts.length === 0 ? '삭제한 주문이 없습니다.' : parts.join(' '),
  };
}
