import type {
  AdminSmtPaymentItemType,
  AdminSmtPaymentLineType,
  AdminSmtQueueCountsType,
  AdminSmtQueueItemType,
  AdminSmtQueueTab,
} from '@sp/api-contract';
import { isPaidOrderLineStatus } from './g5-db';
import { loadSmtQueueStates } from './smartsmt-assembly';
import { loadSmtPaymentItems } from './smartsmt-payments';

// SMT 조립 · 배송 큐 — 결제된 SMT 의뢰를 "지금 누가 무엇을 할 차례인가"로 가른 파생 목록 (docs/SMARTSMT_INTEGRATION.md §13.9).
// 저장 없음: 주문 · 결제 큐(lib/smartsmt-payments.ts)의 결제된 줄에 조립 단계 · 자재 · 열린 확인 요청을 붙인다.
// 단계를 바꾸고 배송 처리하는 일은 여기서 하지 않는다 — 줄을 눌러 SMT 상세의 「주요 내용」 PCBA 묶음에서 한다(조작 경로 하나).

/** 고객에게 배송한 뒤. */
export const SHIPPED_OD: ReadonlySet<string> = new Set(['배송', '완료']);

/** 이 줄이 놓일 칸 — 배송했으면 배송함, 그 밖에는 조립 단계와 자재가 정한다. */
export function smtQueueBucketOf(
  odStatus: string,
  stage: AdminSmtQueueItemType['stage'],
  materialsReady: boolean,
): Exclude<AdminSmtQueueTab, 'all'> {
  if (SHIPPED_OD.has(odStatus)) return 'shipped';
  if (stage === 'done') return 'to_ship';
  if (stage === 'assembling' || stage === 'inspecting') return 'working';
  return materialsReady ? 'ready' : 'materials';
}

export const countSmtQueue = (items: readonly AdminSmtQueueItemType[]): AdminSmtQueueCountsType => {
  const of = (bucket: AdminSmtQueueItemType['bucket']): number => items.filter((item) => item.bucket === bucket).length;
  return {
    materials: of('materials'),
    ready: of('ready'),
    working: of('working'),
    toShip: of('to_ship'),
    shipped: of('shipped'),
    all: items.length,
  };
};

/**
 * 순수 — 주문 · 결제 큐에서 결제된 지금 줄(의뢰)만. 취소된 주문 · 미입금 줄 · 옛 주문 시도는 뺀다.
 * 결제 뒤의 일을 보는 큐(조립 · 배송 §13.9, 발주·EQ 「전체」 §20)가 같은 모수를 쓴다.
 */
export const paidSmtLines = (
  payments: readonly AdminSmtPaymentItemType[],
): { item: AdminSmtPaymentItemType; line: AdminSmtPaymentLineType }[] =>
  payments
    .filter((item) => item.odStatus !== '취소')
    .flatMap((item) =>
      item.lines
        .filter((line) => line.isCurrentAttempt && !line.isCanceled && isPaidOrderLineStatus(line.ctStatus))
        .map((line) => ({ item, line })),
    );

/**
 * 결제된 SMT 의뢰 전부 — 최근 주문부터. 취소된 주문 · 미입금 줄 · 옛 주문 시도는 싣지 않는다.
 * 주문 · 결제 큐를 이미 읽었으면 넘긴다(메뉴 배지가 두 큐를 함께 셀 때 한 번만 읽게).
 */
export async function loadSmtQueueItems(loaded?: readonly AdminSmtPaymentItemType[]): Promise<AdminSmtQueueItemType[]> {
  const rows = paidSmtLines(loaded ?? (await loadSmtPaymentItems()));
  const states = await loadSmtQueueStates(rows.map(({ line }) => BigInt(line.orderRowId)));
  const out: AdminSmtQueueItemType[] = [];
  for (const { item, line } of rows) {
    const state = states.get(BigInt(line.orderRowId));
    if (state === undefined) continue; // 그사이 의뢰가 지워졌다
    out.push({
      orderRowId: line.orderRowId,
      orderId: line.orderId,
      title: line.title,
      quoteRowId: line.quoteRowId,
      odId: item.odId,
      odStatus: item.odStatus,
      orderedAt: item.orderedAt,
      mbId: item.mbId,
      customerName: item.customerName,
      stage: state.stage,
      materialsReady: state.materialsReady,
      waiting: state.waiting,
      waitingSupplied: state.waitingSupplied,
      openEqs: state.openEqs,
      bucket: smtQueueBucketOf(item.odStatus, state.stage, state.materialsReady),
    });
  }
  return out;
}
