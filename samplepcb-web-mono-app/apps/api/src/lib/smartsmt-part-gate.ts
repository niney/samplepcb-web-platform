import type { AdminSmtParentType, AdminSmtTagType } from '@sp/api-contract';
import { getCartOrderLinks, getOrderHeadersLite, getOrderInfoByCtId, isPaidOrderLineStatus } from './g5-db';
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

/**
 * SMT 의뢰의 부품 파트(BOM 견적의 복제본)의 소유자 — 회원 아이디가 될 수 없는 모양(하이픈)이라 어떤 고객의 목록에도 나오지 않고,
 * 서비스 계정(/api/svc)에도 안 보인다. 관리자 목록은 이 소유자로 "SMT 건"을 거른다.
 */
export const SMT_BOM_OWNER_MB_ID = 'smt-order';

// 메탈마스크는 트랙의 Case 를 만들지 않는다(§13.16) — PCB 트랙의 파트는 PCB 뿐이다.
const KINDS: Readonly<Record<SmtPartTrack, readonly string[]>> = { pcb: ['pcb'], bom: ['parts'] };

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

/**
 * 그 스펙 · 견적이 SMT 의뢰의 파트면 의뢰의 주인(회원 아이디) — 파트의 고객 확인(PCB 제조 확인)이 이 회원에게 간다(§13.9).
 * 파트가 아니거나 주인을 모르면 null.
 */
export async function smtPartOwnerMbId(track: SmtPartTrack, refId: bigint): Promise<string | null> {
  const part = await prisma.spSmtPart.findFirst({
    where: { kind: { in: [...KINDS[track]] }, refId },
    select: { order: { select: { ownerMbId: true } } },
  });
  const owner = part?.order.ownerMbId ?? null;
  return owner === '' ? null : owner;
}

/**
 * 그 회원의 SMT 의뢰에 이어진 파트(스펙 · 견적) — key = String(refId), 값 = 상위 주문의 카트 줄(담은 적이 없으면 null).
 * `ctIds` 를 주면 그 카트 줄에 담긴 의뢰의 파트만(주문 하나의 화면).
 */
export async function loadSmtPartRefsOfOwner(
  track: SmtPartTrack,
  mbId: string,
  ctIds?: readonly number[],
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (mbId === '' || ctIds?.length === 0) return out;
  const parts = await prisma.spSmtPart.findMany({
    where: {
      kind: { in: [...KINDS[track]] },
      order: { ownerMbId: mbId, ...(ctIds === undefined ? {} : { ctId: { in: [...ctIds] } }) },
    },
    select: { refId: true, order: { select: { ctId: true } } },
  });
  for (const part of parts) out.set(String(part.refId), part.order.ctId);
  return out;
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
      order: {
        select: { id: true, orderId: true, title: true, ctId: true, orderedQuoteId: true, latestQuoteId: true, ownerMbId: true, ownerName: true },
      },
    },
  });
  if (part === null) return null;
  const { order } = part;
  const info = order.ctId === null ? null : await getOrderInfoByCtId(order.ctId);
  // 지금 견적으로 간다 — 주문한 견적, 없으면 마지막 견적(새 견적이 오면 파트를 만든 견적은 이력이 된다).
  const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId ?? part.quoteRefId;
  return {
    orderRowId: Number(order.id),
    orderId: order.orderId,
    title: order.title,
    quoteRowId: quoteRowId === null ? null : Number(quoteRowId),
    odId: info?.odId ?? null,
    odStatus: info?.odStatus ?? null,
    ctStatus: info?.rowCtStatus ?? null,
    isPaid: info !== null && isPaidOrderLineStatus(info.rowCtStatus),
    ownerMbId: order.ownerMbId,
    ownerName: order.ownerName,
  };
}

/**
 * 목록용 — 그 스펙(pcb) · 견적(bom)들 가운데 SMT 의뢰의 파트인 것의 표지(§13.8). key = String(refId).
 * 파트가 아닌 것은 맵에 없다. 한 번의 조회로 끝낸다(목록 행마다 부르면 N+1).
 */
export async function loadSmtTags(track: SmtPartTrack, refIds: readonly (bigint | number)[]): Promise<Map<string, AdminSmtTagType>> {
  const out = new Map<string, AdminSmtTagType>();
  const ids = [...new Set(refIds.map((id) => BigInt(id)))];
  if (ids.length === 0) return out;
  const parts = await prisma.spSmtPart.findMany({
    where: { kind: { in: [...KINDS[track]] }, refId: { in: ids } },
    select: {
      refId: true,
      order: { select: { id: true, orderId: true, title: true, orderedQuoteId: true, latestQuoteId: true, ownerMbId: true, ownerName: true } },
    },
  });
  for (const { refId, order } of parts) {
    const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
    out.set(String(refId), {
      orderRowId: Number(order.id),
      orderId: order.orderId,
      title: order.title,
      quoteRowId: quoteRowId === null ? null : Number(quoteRowId),
      ownerMbId: order.ownerMbId,
      ownerName: order.ownerName,
    });
  }
  return out;
}

export interface SmtPaidPart {
  /** 파트의 스펙(pcb) · 견적(bom). */
  refId: bigint;
  /** 상위 SMT 주문의 카트 줄 — 읽기 전용(머리말의 ⚠). */
  ctId: number;
  odId: string;
  ctStatus: string;
  tag: AdminSmtTagType;
}

/**
 * 결제된 SMT 주문의 파트(§13.12) — 트랙의 "발주 대기" 큐가 자기 카트 줄이 없는 파트를 찾을 때 쓴다.
 * 상위 주문의 카트 줄이 입금 단계인 것만 준다(장바구니 · 미입금 · 취소 줄은 뺀다). 주문 헤더의 취소는 호출부가 헤더와 함께 본다.
 */
export async function loadSmtPaidParts(track: SmtPartTrack): Promise<SmtPaidPart[]> {
  const parts = await prisma.spSmtPart.findMany({
    where: { kind: { in: [...KINDS[track]] }, order: { ctId: { not: null } } },
    select: {
      refId: true,
      order: { select: { id: true, orderId: true, title: true, ctId: true, orderedQuoteId: true, latestQuoteId: true, ownerMbId: true, ownerName: true } },
    },
  });
  const links = await getCartOrderLinks([...new Set(parts.flatMap((part) => (part.order.ctId === null ? [] : [part.order.ctId])))]);
  return parts.flatMap(({ refId, order }) => {
    const link = order.ctId === null ? undefined : links.get(order.ctId);
    if (order.ctId === null || link === undefined || !link.ordered || !isPaidOrderLineStatus(link.ctStatus)) return [];
    const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
    return [{
      refId,
      ctId: order.ctId,
      odId: link.odId,
      ctStatus: link.ctStatus,
      tag: {
        orderRowId: Number(order.id),
        orderId: order.orderId,
        title: order.title,
        quoteRowId: quoteRowId === null ? null : Number(quoteRowId),
        ownerMbId: order.ownerMbId,
        ownerName: order.ownerName,
      },
    }];
  });
}

/** 발주 대기 줄이 그리는 부품 견적의 칸. */
const SMT_BOM_AWAITING_QUOTE_SELECT = { id: true, title: true, requestedAt: true, createdAt: true, confirmedTotal: true } as const;

/**
 * 스마트 BOM 「발주 대기」에 끼는 SMT 부품 파트(§13.12) — 상위 SMT 주문이 결제됐고(주문 취소가 아니고) 그 견적에 발주서가 없는 것.
 * 발주 대기 목록(routes/admin-bom-orders.ts)과 SMT 메뉴 배지(lib/smartsmt-badges.ts)가 같이 쓴다 — 두 곳이 따로 세면 숫자가 어긋난다.
 */
export async function loadSmtBomAwaiting() {
  const parts = await loadSmtPaidParts('bom');
  if (parts.length === 0) return [];
  const ids = parts.map((part) => part.refId);
  const [quotes, poGroups, headers] = await Promise.all([
    prisma.spBomQuote.findMany({ where: { id: { in: ids } }, select: SMT_BOM_AWAITING_QUOTE_SELECT }),
    prisma.spBomPo.groupBy({ by: ['quoteId'], where: { quoteId: { in: ids } }, _count: { _all: true } }),
    getOrderHeadersLite([...new Set(parts.map((part) => part.odId))]),
  ]);
  const quoteById = new Map(quotes.map((quote) => [quote.id, quote]));
  const issued = new Set(poGroups.map((group) => group.quoteId));
  return parts.flatMap((part) => {
    const quote = quoteById.get(part.refId);
    const header = headers.get(part.odId);
    if (quote === undefined || header === undefined || header.odStatus === '취소' || issued.has(part.refId)) return [];
    return [{ part, quote, header }];
  });
}


/** 출처로 거른다(§13.8) — smt 는 표지가 있는 것, direct 는 없는 것. 목록 라우트가 탭 · 쪽을 나누기 전에 부른다. */
export const matchesOrigin = (origin: 'all' | 'direct' | 'smt', smt: AdminSmtTagType | null): boolean =>
  origin === 'all' || (origin === 'smt') === (smt !== null);

/** 선적 묶음의 출처 — 구성원 가운데 SMT 의뢰의 파트가 하나라도 있으면 SMT 건이다(다른 고객 것과 한 상자일 수 있다). */
export const matchesBundleOrigin = (
  origin: 'all' | 'direct' | 'smt',
  members: readonly { smt: AdminSmtTagType | null }[],
): boolean => origin === 'all' || (origin === 'smt') === members.some((member) => member.smt !== null);

/** 그 스펙 · 견적들 가운데 SMT 의뢰의 파트인 것의 상위 주문 카트 줄 — key = String(refId). 담은 적이 없으면 맵에 없다. */
export async function loadSmtParentCtIds(track: SmtPartTrack, refIds: readonly (bigint | number)[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const ids = [...new Set(refIds.map((id) => BigInt(id)))];
  if (ids.length === 0) return out;
  const parts = await prisma.spSmtPart.findMany({
    where: { kind: { in: [...KINDS[track]] }, refId: { in: ids } },
    select: { refId: true, order: { select: { ctId: true } } },
  });
  for (const part of parts) if (part.order.ctId !== null) out.set(String(part.refId), part.order.ctId);
  return out;
}
