import { SMT_QUEUE_BUCKETS, SMT_QUEUE_BUCKET_TABS } from '@sp/api-contract';
import type { AdminSmtPaymentItemType, AdminSmtQueueCountsType, AdminSmtQueueItemType, AdminSmtQueueTab, SmtQueueBucket } from '@sp/api-contract';
import { loadSmtQueueStates, type SmtQueueState } from './smartsmt-assembly';
import { compareSmtBoardItems, groupBy, matchesSmtBoardSearch } from './smartsmt-board-base';
import { loadSmtDeliveries } from './smartsmt-delivery';
import { SHIPPED_OD, paidSmtLines } from './smartsmt-paid-lines';
import { loadSmtPaymentItems } from './smartsmt-payments';

// SMT 「생산·납품」 목록 — 결제된 SMT 의뢰를 "지금 누가 무엇을 할 차례인가"로 가른 파생 목록 (docs/SMARTSMT_INTEGRATION.md §13.9 · §23).
// 저장 없음: 주문 · 결제 큐(lib/smartsmt-payments.ts)의 결제된 줄에 생산 단계 · 자재 · 열린 확인 요청 · 송장을 붙인다.
// 단계를 바꾸고 배송 처리하는 일은 여기서 하지 않는다 — 줄을 눌러 SMT 상세의 「생산·납품」 탭에서 한다.

/**
 * 순수 — 이 줄이 놓일 칸. 보낸 뒤에는 주문 상태가, 그 전에는 생산 단계와 자재가 정한다.
 * 끝났어도 같은 주문의 다른 의뢰가 남았으면 배송 탭에서 기다린다(mates) — to_ship 은 지금 보낼 수 있는 것만이다.
 */
export function smtQueueBucketOf(
  odStatus: string,
  state: Pick<SmtQueueState, 'stage' | 'assembled' | 'finished' | 'materialsReady'>,
  waitsForMates: boolean,
): SmtQueueBucket {
  if (SHIPPED_OD.has(odStatus)) return odStatus === '완료' ? 'closed' : 'shipping';
  if (state.finished) return waitsForMates ? 'mates' : 'to_ship';
  if (state.assembled && state.stage !== 'none' && state.stage !== 'done') return state.stage;
  return state.materialsReady ? 'check' : 'materials';
}

export const countSmtQueue = (items: readonly AdminSmtQueueItemType[]): AdminSmtQueueCountsType => {
  const of = (bucket: SmtQueueBucket): number => items.filter((item) => item.bucket === bucket).length;
  return {
    check: of('check'),
    kitting: of('kitting'),
    assembling: of('assembling'),
    inspecting: of('inspecting'),
    delivery: of('to_ship') + of('mates') + of('shipping'),
    toShip: of('to_ship'),
    all: items.length,
  };
};

/** 순수 — 그 탭의 줄. 배송 탭은 지금 보낼 수 있는 것 · 기다리는 것 · 배송 중 순으로 다시 세우고, 나머지는 받은 순서(희망 납기)를 지킨다. */
export function smtQueueTabItems(items: readonly AdminSmtQueueItemType[], tab: AdminSmtQueueTab): AdminSmtQueueItemType[] {
  if (tab === 'all') return [...items];
  const shown = items.filter((item) => SMT_QUEUE_BUCKET_TABS[item.bucket] === tab);
  return tab === 'delivery' ? shown.sort((a, b) => SMT_QUEUE_BUCKETS.indexOf(a.bucket) - SMT_QUEUE_BUCKETS.indexOf(b.bucket)) : shown;
}

/** 찾기 — 의뢰 · 고객 · 주문번호 · 송장. */
export const matchesSmtQueueSearch = (item: AdminSmtQueueItemType, q: string): boolean =>
  matchesSmtBoardSearch(item, [item.delivery?.invoiceNo ?? null], q);

/** 희망 납기가 빠른 것부터 — 보낸 의뢰는 그 뒤, 배송이 끝난 의뢰는 맨 뒤(단계 화면 「전체」와 같은 순서). */
const compareSmtQueueItems = (a: AdminSmtQueueItemType, b: AdminSmtQueueItemType): number => {
  const closed = Number(a.bucket === 'closed') - Number(b.bucket === 'closed');
  return closed !== 0 ? closed : Number(a.bucket === 'shipping') - Number(b.bucket === 'shipping') || compareSmtBoardItems(a, b);
};

/**
 * 결제된 SMT 의뢰 전부. 취소된 주문 · 미입금 줄 · 옛 주문 시도는 싣지 않는다.
 * 주문 · 결제 큐를 이미 읽었으면 넘긴다(메뉴 배지가 두 큐를 함께 셀 때 한 번만 읽게).
 */
export async function loadSmtQueueItems(loaded?: readonly AdminSmtPaymentItemType[]): Promise<AdminSmtQueueItemType[]> {
  const lines = paidSmtLines(loaded ?? (await loadSmtPaymentItems()));
  const states = await loadSmtQueueStates(lines.map(({ line }) => BigInt(line.orderRowId)));
  const rows = lines.flatMap(({ item, line }) => {
    const state = states.get(BigInt(line.orderRowId));
    return state === undefined ? [] : [{ item, line, state }]; // 그사이 의뢰가 지워졌으면 뺀다
  });
  const matesOf = groupBy(rows, ({ item }) => item.odId);
  const shipped = rows.filter(({ item }) => SHIPPED_OD.has(item.odStatus)).map(({ item }) => item.odId);
  const deliveries = shipped.length === 0 ? null : await loadSmtDeliveries(shipped);
  return rows
    .map(({ item, line, state }): AdminSmtQueueItemType => {
      const waitingMates = SHIPPED_OD.has(item.odStatus)
        ? []
        : (matesOf.get(item.odId) ?? [])
            .filter((mate) => mate.line.orderRowId !== line.orderRowId && !mate.state.finished)
            .map(({ line: mate }) => ({ orderRowId: mate.orderRowId, orderId: mate.orderId, title: mate.title, quoteRowId: mate.quoteRowId }));
      return {
        orderRowId: line.orderRowId,
        orderId: line.orderId,
        title: line.title,
        quoteRowId: line.quoteRowId,
        odId: item.odId,
        odStatus: item.odStatus,
        orderedAt: item.orderedAt,
        mbId: item.mbId,
        customerName: item.customerName,
        dueOn: state.dueOn,
        quantity: state.quantity,
        stage: state.stage,
        stageAt: state.stageAt,
        stageBy: state.stageBy,
        assembled: state.assembled,
        materialsReady: state.materialsReady,
        arrived: state.arrived,
        materialTotal: state.materialTotal,
        waiting: state.waiting,
        waitingSupplied: state.waitingSupplied,
        openEqs: state.openEqs,
        // 확인 진행은 보이는 쪽의 줄에만 라우트가 붙인다 — 견적서를 통째로 읽는 일이라 배지가 셀 때는 하지 않는다.
        workCheck: null,
        inspections: null,
        waitingMates,
        delivery: deliveries?.get(item.odId) ?? null,
        bucket: smtQueueBucketOf(item.odStatus, state, waitingMates.length > 0),
      };
    })
    .sort(compareSmtQueueItems);
}
