import type { AdminSmtBadgeCountsType } from '@sp/api-contract';
import { loadAdminShipmentCrossList } from './bom-po';
import { listPcbCaseSpecs } from './g5-db';
import { loadAdminPcbPoWorkItems } from './pcb-po';
import { loadAdminPcbShipmentWorkItems } from './pcb-shipment';
import { prisma } from './prisma';
import { countAdminSmtClaims } from './smartsmt-claim';
import { SMT_EQ_TAB_WHERE } from './smartsmt-eq';
import { SMT_ORDER_TAB_WHERE } from './smartsmt-order-tabs';
import { SMT_BOM_OWNER_MB_ID, loadSmtBomAwaiting, matchesBundleOrigin, matchesOrigin } from './smartsmt-part-gate';
import { countSmtPayments, loadSmtPaymentItems } from './smartsmt-payments';
import { countSmtQueue, loadSmtQueueItems } from './smartsmt-queue';

// SMT 메뉴 배지 · 단계 화면의 탭 건수 (docs/SMARTSMT_INTEGRATION.md §13.20)
//
// 「지금 관리자 차례」만 센다. 단계 화면(견적 · 발주·EQ · 선적·입고)의 바깥 탭 [SMT | PCB | 부품] 건수는 그 탭 안 화면의
// **강조 탭** 건수(SMT 건만)이고, 메뉴 배지는 바깥 탭 건수의 합이다. 숫자마다 그 화면의 목록 라우트와 **같은 함수 · 같은 조건**으로
// 센다 — 메뉴와 탭이 따로 세면 어긋난다(어긋나던 것이 이 모듈을 만든 까닭이다).
//
//   견적       SMT 견적 보내기 전(routes/admin-smt.ts unsent) · 부품 검토 대기(admin-bom-quotes requested, 소유 smt-order)
//   발주·EQ    PCB 발주 대기(pcb-cases todoPo) + EQ 승인 대기(pcb-pos eq_pending) · 부품 발주 대기(bom-orders paid_unissued) ·
//              SMT 확인 요청 회신 옴(smt/eqs answered)
//   선적·입고  PCB 입고·처리 대기(pcb-shipments pending) · 부품 내 차례(bom-shipments admin_pending)
//   주문·결제  입금 대기 · 조립·배송 조립 대기 + 배송 대기 · 클레임·A/S 할 일

export async function loadSmtBadgeCounts(): Promise<AdminSmtBadgeCountsType> {
  const [unsent, partsRequested, pcbCases, pcbPos, pcbShipments, bomAwaiting, bomShipments, eqAnswered, payments, claims] =
    await Promise.all([
      prisma.spSmtOrder.count({ where: SMT_ORDER_TAB_WHERE.unsent }),
      prisma.spBomQuote.count({ where: { status: 'requested', mbId: SMT_BOM_OWNER_MB_ID } }),
      listPcbCaseSpecs({ tab: 'todo_po', q: '', page: 1, pageSize: 1, origin: 'smt' }),
      loadAdminPcbPoWorkItems(),
      loadAdminPcbShipmentWorkItems(),
      loadSmtBomAwaiting(),
      loadAdminShipmentCrossList(),
      prisma.spSmtEq.count({ where: SMT_EQ_TAB_WHERE.answered }),
      loadSmtPaymentItems(),
      countAdminSmtClaims(),
    ]);
  const queue = countSmtQueue(await loadSmtQueueItems(payments));
  return {
    pricing: { smt: unsent, parts: partsRequested },
    pos: {
      pcb:
        pcbCases.counts.todoPo +
        pcbPos.filter(({ item, tabs }) => matchesOrigin('smt', item.smt) && tabs.includes('eq_pending')).length,
      parts: bomAwaiting.length,
      smt: eqAnswered,
    },
    logistics: {
      // 협력사 구간(받는 곳 = MD)은 관리자 차례가 되지 않는다 — 화면의 숨김 토글과 무관하게 같은 수다.
      pcb: pcbShipments.filter(({ item, tab }) => tab === 'pending' && matchesBundleOrigin('smt', item.members)).length,
      parts: bomShipments.filter((shipment) => shipment.adminPending && matchesOrigin('smt', shipment.smt)).length,
    },
    orders: countSmtPayments(payments).awaitingPayment,
    assembly: queue.ready + queue.toShip,
    claims: claims.pending,
  };
}
