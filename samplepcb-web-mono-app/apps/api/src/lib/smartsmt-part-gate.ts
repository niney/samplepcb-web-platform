import type { AdminSmtParentType } from '@sp/api-contract';
import { getOrderInfoByCtId, isPaidOrderLineStatus } from './g5-db';
import { prisma } from './prisma';

// SMT 의뢰의 이행 파트가 보는 "주문" (docs/SMARTSMT_INTEGRATION.md §13.6).
//
// 결제된 SMT 의뢰는 PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다 — 파트마다 PCB 스펙(sp_order_spec) 또는 BOM 견적(sp_bom_quote)
// 하나가 생기고 sp_smt_part 가 그것을 상위 의뢰에 잇는다. 그 스펙 · 견적은 **자기 카트 줄이 없다**(ctId null):
// 고객이 결제한 것은 상위 SMT 주문 한 줄이다. 그래서 트랙의 "결제됐는가 · 취소됐는가" 판정은 상위 주문의 카트 줄로 읽는다.
//
// 이 모듈은 PCB · BOM 트랙의 게이트가 부른다 — 그쪽으로 되돌아가는 의존을 만들지 않게 prisma 와 g5-db 만 쓴다.
// ⚠ 여기서 주는 카트 줄 번호는 **읽기 게이트 전용**이다. 카트 줄을 고치거나(금액 · 요약) 지우는 데 쓰지 않는다 —
//   그 줄은 SMT 주문의 것이다.

export type SmtPartTrack = 'pcb' | 'bom';

const KINDS: Readonly<Record<SmtPartTrack, readonly string[]>> = { pcb: ['pcb', 'stencil'], bom: ['parts'] };

/**
 * 그 스펙(pcb) · 견적(bom)이 SMT 의뢰의 이행 파트면 상위 주문의 카트 줄 번호를 준다.
 * 파트가 아니거나, 파트인데 상위 의뢰가 카트에 담긴 적이 없으면 null(주문이 없는 것과 같다).
 */
export async function smtParentCtId(track: SmtPartTrack, refId: bigint): Promise<number | null> {
  const part = await prisma.spSmtPart.findFirst({
    where: { kind: { in: [...KINDS[track]] }, refId },
    select: { order: { select: { ctId: true } } },
  });
  return part?.order.ctId ?? null;
}

/** 주문 판정에 쓸 카트 줄 — 자기 카트 줄이 있으면 그것, 없으면 상위 SMT 주문의 카트 줄. 둘 다 없으면 null. */
export async function orderGateCtId(track: SmtPartTrack, ownCtId: number | null, refId: bigint): Promise<number | null> {
  return ownCtId ?? (await smtParentCtId(track, refId));
}

/**
 * 관리자 Case 상세용 — 그 스펙 · 견적이 SMT 의뢰의 이행 파트면 상위 의뢰와 그 주문의 결제 상태를 준다. 파트가 아니면 null.
 * Case 화면은 이 값으로 "SMT 의뢰의 파트"임을 알리고, 자기 주문이 없는 Case 의 발주 단추를 연다.
 */
export async function loadSmtParent(track: SmtPartTrack, refId: bigint): Promise<AdminSmtParentType | null> {
  const part = await prisma.spSmtPart.findFirst({
    where: { kind: { in: [...KINDS[track]] }, refId },
    select: {
      quoteRefId: true,
      order: { select: { id: true, orderId: true, title: true, ctId: true, orderedQuoteId: true, latestQuoteId: true } },
    },
  });
  if (part === null) return null;
  const { order } = part;
  const info = order.ctId === null ? null : await getOrderInfoByCtId(order.ctId);
  const quoteRowId = part.quoteRefId ?? order.orderedQuoteId ?? order.latestQuoteId;
  return {
    orderRowId: Number(order.id),
    orderId: order.orderId,
    title: order.title,
    quoteRowId: quoteRowId === null ? null : Number(quoteRowId),
    odId: info?.odId ?? null,
    odStatus: info?.odStatus ?? null,
    ctStatus: info?.rowCtStatus ?? null,
    isPaid: info !== null && isPaidOrderLineStatus(info.rowCtStatus),
  };
}
