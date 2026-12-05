import { computed, type ComputedRef } from 'vue';
import { useAuthStore } from '@sp/shared';
import { useRfqCount } from '@/admin/useAdminQuotes';
import { useDevelopModuleSignals } from '@/admin/useAdminDevelop';
import { usePcbRfqPendingCount } from '@/admin/useAdminPcbRfqs';
import { usePcbPoWorkCounts, usePcbShipmentPendingCount } from '@/admin/useAdminPcbPos';
import { usePcbOrdersAwaitingCount, usePcbOrdersToShipCount } from '@/admin/useAdminPcbOrders';
import { usePcbRemittancePendingCount } from '@/admin/useAdminPcbRemittances';
import { useAdminPcbTodoCounts } from '@/admin/useAdminPcbCases';
import { usePcbClaimsPendingCount } from '@/admin/useAdminPcbClaims';
import { useBomQuotesRequestedCount, useBomShipmentPendingCount } from '@/admin/useAdminBomQuotes';
import { useBomOrdersAwaitingCount, useBomPosAwaitingCount } from '@/admin/useAdminBomOrders';
import { useBomClaimsPendingCount } from '@/admin/useAdminBomClaims';
import { useBomConfirmsNeedsActionCount } from '@/admin/useAdminBomConfirms';
import { useSmtPaymentsAwaitingCount } from '@/next/components/smt/useAdminSmt';
import { useSmtClaimsPendingCount } from '@/next/components/smt/useAdminSmtClaims';
import type { NextMenuBadge } from '@/next/admin-menu';

// 리뉴얼 셸 메뉴 배지 — 옛 AdminLayout 과 같은 훅·같은 합산식(옛 화면과 숫자가 어긋나면 안 된다).
// PCB 배지는 합산이다: 시작 전(대기 큐)과 진행 중 내 차례가 모두 관리자 몫이라 하나만 세면
// 나머지가 묻힌다("이 역할이 지금 움직여야 하는 수"). SmartBOM 은 역할별 하나씩.
export function useNextMenuBadges(): ComputedRef<Record<NextMenuBadge, number>> {
  const auth = useAuthStore();
  const isAdminUser = computed(() => auth.me?.isAdmin === true);

  // 통합 — 거버 견적 대기(견적관리, 옛 화면 그대로).
  const { data: rfqCount } = useRfqCount(isAdminUser);

  // 개발 — 목록 API 한 번(counts·signals, 60초)으로 6개. 옛 셸 developBadges 와 같은 매핑.
  const { data: developModule } = useDevelopModuleSignals(isAdminUser);

  const { data: rfqPending } = usePcbRfqPendingCount(isAdminUser);
  const { eqPending, toShip } = usePcbPoWorkCounts(isAdminUser);
  const { data: shipmentPending } = usePcbShipmentPendingCount(isAdminUser);
  const { data: ordersAwaiting } = usePcbOrdersAwaitingCount(isAdminUser);
  // 고객 배송 대기(P4.6) — 입고확인이 끝났는데 od 가 배송 전인 주문(선적·배송 배지 합산분).
  const { data: customerToShip } = usePcbOrdersToShipCount(isAdminUser);
  // 송금 대기 — 발주됐는데 한 푼도 안 나간 건(P3.11).
  const remittancePending = usePcbRemittancePendingCount(isAdminUser);
  const { data: claimsPending } = usePcbClaimsPendingCount(isAdminUser);
  const { todoRfq, todoPo } = useAdminPcbTodoCounts(isAdminUser);

  // SmartBOM — 검토 대기(견적관리)·입금 대기(주문·결제)·발주 대기·확인 요청 처리 대기(D43)·
  // 관리자 차례 선적(D22)·클레임 접수+검토 중.
  const { data: bomQuotesRequested } = useBomQuotesRequestedCount(isAdminUser);
  const { data: bomOrdersAwaiting } = useBomOrdersAwaitingCount(isAdminUser);
  const { data: bomPosAwaiting } = useBomPosAwaitingCount(isAdminUser);
  const { data: bomConfirmsNeedsAction } = useBomConfirmsNeedsActionCount(isAdminUser);
  const { data: bomShipmentPending } = useBomShipmentPendingCount(isAdminUser);
  const { data: bomClaimsPending } = useBomClaimsPendingCount(isAdminUser);

  // SMT — 입금 대기(주문·결제, docs/SMARTSMT_INTEGRATION.md §13).
  const { data: smtOrdersAwaiting } = useSmtPaymentsAwaitingCount(isAdminUser);
  // SMT 클레임 — 접수됨 + 검토 중 + 재작업 진행 중(§13.14).
  const { data: smtClaimsPending } = useSmtClaimsPendingCount(isAdminUser);

  return computed(() => ({
    rfqCount: rfqCount.value ?? 0,
    developReplyOverdue: developModule.value?.signals.replyOverdue ?? 0,
    developReceived: developModule.value?.counts.received ?? 0,
    developAccepted: developModule.value?.counts.accepted ?? 0,
    developDocsAwaiting: developModule.value?.signals.docsAwaiting ?? 0,
    developDelivered: developModule.value?.counts.delivered ?? 0,
    developInquiries: developModule.value?.signals.inquiriesOpen ?? 0,
    pcbRfqPending: todoRfq.value + (rfqPending.value ?? 0),
    pcbPosPending: todoPo.value + eqPending.value,
    pcbShipmentPending: toShip.value + (shipmentPending.value ?? 0) + (customerToShip.value ?? 0),
    pcbOrdersAwaiting: ordersAwaiting.value ?? 0,
    pcbRemittancePending: remittancePending.value,
    pcbClaimsPending: claimsPending.value ?? 0,
    bomQuotesRequested: bomQuotesRequested.value ?? 0,
    bomOrdersAwaiting: bomOrdersAwaiting.value ?? 0,
    bomPosAwaiting: bomPosAwaiting.value ?? 0,
    bomConfirmsNeedsAction: bomConfirmsNeedsAction.value ?? 0,
    bomShipmentPending: bomShipmentPending.value ?? 0,
    bomClaimsPending: bomClaimsPending.value ?? 0,
    smtOrdersAwaiting: smtOrdersAwaiting.value ?? 0,
    smtClaimsPending: smtClaimsPending.value ?? 0,
  }));
}
