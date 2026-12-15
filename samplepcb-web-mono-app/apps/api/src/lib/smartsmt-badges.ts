import type { AdminPcbCaseOrigin, AdminSmtBadgeCountsType } from '@sp/api-contract';
import { loadAdminShipmentCrossList } from './bom-po';
import { listPcbCaseSpecs } from './g5-db';
import { loadAdminPcbPoWorkItems } from './pcb-po';
import { isPcbRemittanceInTab, loadAdminPcbRemittanceRows } from './pcb-remittance-rows';
import { loadAdminPcbRfqCases } from './pcb-rfq';
import { loadAdminPcbShipmentWorkItems } from './pcb-shipment';
import { prisma } from './prisma';
import { countAdminSmtClaims } from './smartsmt-claim';
import { SMT_EQ_TAB_WHERE } from './smartsmt-eq';
import { SMT_ORDER_TAB_WHERE } from './smartsmt-order-tabs';
import { loadSmtBomAwaiting, matchesBundleOrigin, matchesOrigin } from './smartsmt-part-gate';
import { countSmtPayments, loadSmtPaymentItems } from './smartsmt-payments';
import { countSmtQueue, loadSmtQueueItems } from './smartsmt-queue';

// SMT 메뉴 배지 · 단계 화면의 탭 건수 (docs/SMARTSMT_INTEGRATION.md §13.20)
//
// 「지금 관리자 차례」만 센다. 단계 화면(발주·EQ · 선적·입고)의 바깥 탭 [SMT | PCB | 메탈마스크 | 부품] 건수는 그 탭 안 화면의
// **강조 탭** 건수(SMT 건만)이고, 메뉴 배지는 바깥 탭 건수의 합이다. 숫자마다 그 화면의 목록 라우트와 **같은 함수 · 같은 조건**으로
// 센다 — 메뉴와 탭이 따로 세면 어긋난다(어긋나던 것이 이 모듈을 만든 까닭이다).
//
//   견적관리   견적 보내기 전(routes/admin-smt.ts unsent) — PCB · 부품의 진행은 그 줄의 상태에 보인다(§15)
//   발주·EQ    PCB 발주 대기(pcb-cases todoPo) + EQ 승인 대기(pcb-pos eq_pending) · 부품 발주 대기(bom-orders paid_unissued) ·
//              SMT 확인 요청 회신 옴(smt/eqs answered)
//   선적·입고  PCB 입고·처리 대기(pcb-shipments pending) · 부품 내 차례(bom-shipments admin_pending)
//   주문·결제  입금 대기 · 조립·배송 조립 대기 + 배송 대기 · 클레임·A/S 할 일
//
// 메탈마스크(§19)는 PCB 와 같은 조건을 출처만 바꿔(stencil) 센다. 메탈마스크 메뉴의 배지(mask)도 여기서 같이 준다 — PCB 메뉴의
// 배지와 같은 셈법이다(웹 useNextMenuBadges 의 pcb* 합산식): 견적요청 = 요청 대기 + 회신 검토, 발주·확인 = 발주 대기 + 확인 승인 대기,
// 송금 = 미송금, 선적·입고 = 선적 등록 대기 + 입고·처리 대기.

export async function loadSmtBadgeCounts(): Promise<AdminSmtBadgeCountsType> {
  const [unsent, pcbCases, maskCases, maskRfqs, maskRemittances, pcbPos, pcbShipments, bomAwaiting, bomShipments, eqAnswered, payments, claims] =
    await Promise.all([
      prisma.spSmtOrder.count({ where: SMT_ORDER_TAB_WHERE.unsent }),
      listPcbCaseSpecs({ tab: 'todo_po', q: '', page: 1, pageSize: 1, origin: 'smt' }),
      listPcbCaseSpecs({ tab: 'todo_po', q: '', page: 1, pageSize: 1, origin: 'stencil' }),
      loadAdminPcbRfqCases(),
      loadAdminPcbRemittanceRows({ origin: 'stencil' }),
      loadAdminPcbPoWorkItems(),
      loadAdminPcbShipmentWorkItems(),
      loadSmtBomAwaiting(),
      loadAdminShipmentCrossList(),
      prisma.spSmtEq.count({ where: SMT_EQ_TAB_WHERE.answered }),
      loadSmtPaymentItems(),
      countAdminSmtClaims(),
    ]);
  const queue = countSmtQueue(await loadSmtQueueItems(payments));
  const posIn = (origin: AdminPcbCaseOrigin, tab: 'eq_pending' | 'to_ship'): number =>
    pcbPos.filter(({ item, tabs }) => matchesOrigin(origin, item.smt) && tabs.includes(tab)).length;
  // 협력사 구간(받는 곳 = MD)은 관리자 차례가 되지 않는다 — 화면의 숨김 토글과 무관하게 같은 수다.
  const shipmentsIn = (origin: AdminPcbCaseOrigin): number =>
    pcbShipments.filter(({ item, tab }) => tab === 'pending' && matchesBundleOrigin(origin, item.members)).length;
  const maskPos = maskCases.counts.todoPo + posIn('stencil', 'eq_pending');
  const maskShipments = shipmentsIn('stencil');
  return {
    quotes: unsent,
    pos: {
      pcb: pcbCases.counts.todoPo + posIn('smt', 'eq_pending'),
      stencil: maskPos,
      parts: bomAwaiting.length,
      smt: eqAnswered,
    },
    logistics: {
      pcb: shipmentsIn('smt'),
      stencil: maskShipments,
      parts: bomShipments.filter((shipment) => shipment.adminPending && matchesOrigin('smt', shipment.smt)).length,
    },
    orders: countSmtPayments(payments).awaitingPayment,
    assembly: queue.ready + queue.toShip,
    claims: claims.pending,
    mask: {
      rfqs: maskCases.counts.todoRfq + maskRfqs.filter(({ item, tab }) => tab === 'quoted' && matchesOrigin('stencil', item.smt)).length,
      pos: maskPos,
      remittances: maskRemittances.filter((row) => isPcbRemittanceInTab(row, 'pending')).length,
      shipments: maskShipments + posIn('stencil', 'to_ship'),
    },
  };
}
