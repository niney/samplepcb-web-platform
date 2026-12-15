import { PCB_EQ_REVIEW_STATUS_LABELS } from '@sp/api-contract';
import type {
  AdminPcbEqReviewViewType,
  AdminSmtPoDetailType,
  AdminSmtPoEqReviewType,
  AdminSmtPoEqType,
  AdminSmtPoOrderType,
  AdminSmtPoRowType,
  PcbEqEventType,
} from '@sp/api-contract';
import { listAdminEqReviews } from './pcb-eq-review';
import { eqRoundStartOf, parseEqHistory, resolveEqRoundsPoId } from './pcb-po';
import { prisma } from './prisma';
import { loadSmtPoBoard, partsRowOf } from './smartsmt-po-board';

// ── SMT 상세의 「발주·EQ」 탭 — 의뢰 하나의 발주서와 제조 확인 (docs/SMARTSMT_INTEGRATION.md §21) ─────────────
// 줄의 상태 · 차례 · 합계는 목록의 묶음(loadSmtPoBoard)을 그대로 쓴다 — 목록과 상세가 다른 말을 하지 않게.
// 여기서는 목록이 줄여 보인 것만 더 읽는다: 발주서 한 장씩(발주일 · 품목 수 · 입고 · 운송사)과 EQ 의 질문 · 회신.
// 읽기만 한다 — 발주 · EQ 승인 · 구매 확인은 그 트랙의 Case 에서 한다(조작 경로 하나).

const EQ_REF_TYPE = 'sp_pcb_po_eq';

/** 순수 — 고객에게 물은 회차 가운데 가장 최근 것(취소한 회차는 빼고). views 는 최근 것부터다. */
export function smtPoEqReviewOf(views: readonly AdminPcbEqReviewViewType[]): AdminSmtPoEqReviewType | null {
  const view = views.find((entry) => entry.status !== 'canceled');
  if (view === undefined) return null;
  return {
    status: view.status,
    roundNo: view.roundNo,
    requestedAt: view.requestedAt,
    answeredAt: view.decidedAt,
    forwardedAt: view.forwardedAt,
    items:
      view.format === 'items'
        ? view.items.map((item) => ({
            question: item.question,
            answer: item.answer === null ? null : (item.options.find((option) => option.key === item.answer?.key)?.label ?? item.answer.key),
            comment: item.answer?.comment ?? null,
          }))
        : // 문구형(옛 방식) — 글 하나에 승인 · 반려로 답한다.
          [
            {
              question: view.message,
              answer: view.status === 'approved' || view.status === 'rejected' ? PCB_EQ_REVIEW_STATUS_LABELS[view.status] : null,
              comment: view.decisionNote,
            },
          ],
  };
}

/** 순수 — 마지막으로 승인한 시각. 이력이 없으면(이관 · 옛 발주서) null. */
export const eqApprovedAtOf = (history: readonly PcbEqEventType[]): string | null => {
  const at = history.filter((event) => event.toStatus === 'eq_done').at(-1)?.at;
  return at === undefined || at === '' ? null : at;
};

interface PcbTrackDetail {
  order: AdminSmtPoOrderType;
  eq: AdminSmtPoEqType;
}

/** PCB · 메탈마스크 한 줄의 발주서와 제조 확인. 업체 · 금액은 우리가 낸 발주서, EQ 는 실제로 도는 발주서(위임하면 하위)의 것이다. */
async function loadPcbTrackDetail(kind: 'pcb' | 'stencil', row: AdminSmtPoRowType): Promise<PcbTrackDetail | null> {
  if (row.refId === null || row.partnerName === null) return null;
  const po = await prisma.spPcbPo.findFirst({
    where: { specId: BigInt(row.refId), parentPartnerId: 0n },
    orderBy: [{ reorderRound: 'desc' }, { id: 'desc' }],
  });
  if (po === null) return null;
  const eqPoId = await resolveEqRoundsPoId(po);
  const [eqPo, link, fileCount, reviews] = await Promise.all([
    eqPoId === po.id ? po : prisma.spPcbPo.findUnique({ where: { id: eqPoId } }),
    prisma.spPcbShipmentPo.findFirst({
      where: { poId: po.id, shipment: { receiverKind: 'admin' } },
      select: { shipment: { select: { receivedAt: true, carrier: true } } },
    }),
    // 관리자의 회신 첨부(reply)는 협력사가 올린 것이 아니다.
    prisma.spFile.count({ where: { refType: EQ_REF_TYPE, refId: eqPoId, OR: [{ fileType: null }, { fileType: { not: 'reply' } }] } }),
    listAdminEqReviews(eqPoId),
  ]);
  return {
    order: {
      kind,
      poId: Number(po.id),
      partnerName: row.partnerName,
      state: row.state,
      itemCount: null,
      issuedAt: po.issuedAt.toISOString(),
      amount: row.amount,
      receivedAt: link?.shipment.receivedAt?.toISOString() ?? null,
      carrier: link?.shipment.carrier ?? null,
    },
    eq: {
      kind,
      refId: row.refId,
      requestedAt: eqPo === null ? null : (eqRoundStartOf(eqPo)?.toISOString() ?? null),
      approvedAt: row.eqApproved ? eqApprovedAtOf(parseEqHistory(eqPo?.eqHistory)) : null,
      fileCount,
      review: smtPoEqReviewOf(reviews),
    },
  };
}

/** 부품 한 줄의 발주서들 — 업체마다 한 장, 금액이 큰 것부터(목록이 대표로 적은 업체가 맨 위에 온다). */
async function loadBomOrders(row: AdminSmtPoRowType): Promise<AdminSmtPoOrderType[]> {
  const refId = row.refId;
  if (refId === null || row.partnerName === null) return [];
  const pos = await prisma.spBomPo.findMany({
    where: { quoteId: BigInt(refId) },
    orderBy: [{ totalAmount: 'desc' }, { id: 'asc' }],
    select: {
      id: true,
      status: true,
      totalAmount: true,
      issuedAt: true,
      partner: { select: { name: true, supplierCode: true } },
      shipmentLink: { select: { shipment: { select: { receivedAt: true, carrier: true } } } },
      items: { select: { shortage: { select: { recoveryPoItemId: true } } } },
    },
  });
  return pos.map((po) => {
    const shipment = po.shipmentLink?.shipment ?? null;
    return {
      kind: 'parts',
      poId: Number(po.id),
      partnerName: po.partner.name,
      state: partsRowOf(refId, [
        {
          status: po.status,
          partnerName: po.partner.name,
          supplier: po.partner.supplierCode !== null,
          totalAmount: po.totalAmount,
          shipped: shipment !== null,
          received: shipment?.receivedAt != null,
          openShortage: po.items.some((item) => item.shortage !== null && item.shortage.recoveryPoItemId === null),
        },
      ]).state,
      itemCount: po.items.length,
      issuedAt: po.issuedAt.toISOString(),
      amount: po.totalAmount,
      receivedAt: shipment?.receivedAt?.toISOString() ?? null,
      carrier: shipment?.carrier ?? null,
    };
  });
}

/** 의뢰 하나의 발주 상세 — 결제된 의뢰가 아니면(주문 전 · 입금 전 · 취소) null. */
export async function loadSmtPoDetail(orderRowId: number): Promise<AdminSmtPoDetailType | null> {
  const item = (await loadSmtPoBoard({ orderRowId })).at(0);
  if (item === undefined) return null;
  const rowOf = (kind: AdminSmtPoRowType['kind']): AdminSmtPoRowType | undefined => item.rows.find((row) => row.kind === kind);
  const [pcb, parts, stencil] = [rowOf('pcb'), rowOf('parts'), rowOf('stencil')];
  const [pcbDetail, orders, stencilDetail] = await Promise.all([
    pcb === undefined ? null : loadPcbTrackDetail('pcb', pcb),
    parts === undefined ? [] : loadBomOrders(parts),
    stencil === undefined ? null : loadPcbTrackDetail('stencil', stencil),
  ]);
  const tracks = [pcbDetail, stencilDetail].filter((track) => track !== null);
  return {
    item,
    orders: [...(pcbDetail === null ? [] : [pcbDetail.order]), ...orders, ...(stencilDetail === null ? [] : [stencilDetail.order])],
    eqs: tracks.map((track) => track.eq),
  };
}
