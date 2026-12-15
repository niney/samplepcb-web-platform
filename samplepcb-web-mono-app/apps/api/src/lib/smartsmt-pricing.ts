import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { SMT_TRACKED_PART_KINDS, isSmtTrackedPartKind } from '@sp/api-contract';
import type {
  AdminSmtOrderTrackType,
  AdminSmtTrackPriceType,
  SmartsmtTrackAmounts,
  SmtPartKind,
  SmtTrackedPartKind,
} from '@sp/api-contract';
import { splitVatIncluded } from '@sp/utils';
import { prisma } from './prisma';
import { requestedSmtKinds } from './smartsmt-materials';
import type { SmtPartTrack } from './smartsmt-part-gate';
import { releaseSmtCart, smtShopLinkOf } from './smartsmt-shop-order';

// ── SMT 견적의 금액이 어디서 오는가 (docs/SMARTSMT_INTEGRATION.md §13.8) ──────────────────────────
// SMT 의뢰의 PCB · 부품은 그 트랙(PCB 견적요청 · 스마트 BOM 견적관리)에서 하던 대로 값을 정한다. SMT 견적서의 그 블록 금액은
// 손으로 넣지 않고 **트랙의 확정가를 읽어 온다**:
//   · PCB 블록(PCB)   ← PCB 프로젝트의 확정가(finalPrice — 부가세 포함)의 공급가
//   · 부품 블록(PARTS) ← BOM 견적의 확정 합계(confirmedTotal — 부가세 별도). 고객 회신을 확정(answered)한 뒤의 값
// 조립비 · 메탈마스크 · 배송은 SMT 담당자가 견적서 표에서 확인한다(트랙이 정하지 않는다).
// 파트가 이어지지 않은 블록(제조 파일 없음 · BOM 견적 없음 · 옛 의뢰)은 트랙이 정하지 않는다 — 전처럼 직접 넣는다.
//
// 저장하지 않고 읽는다. 다만 고객에게 보낸 견적(확정)은 금액을 박아 두므로, 그 뒤에 트랙의 값이 바뀌면 보낸 견적을 푼다
// (unconfirmSmtQuoteOfPart) — 고객이 옛 금액으로 주문하지 않게.

const BLOCK_OF: Readonly<Record<SmtPartKind, string | null>> = { pcb: 'PCB', stencil: null, parts: 'PARTS' };

type TrackValue = Pick<AdminSmtTrackPriceType, 'state' | 'amount' | 'trackPrice'>;
const UNLINKED: TrackValue = { state: 'unlinked', amount: null, trackPrice: null };
const PENDING: TrackValue = { state: 'pending', amount: null, trackPrice: null };

/** 순수 — PCB Case 의 확정가. 상세의 금액과 목록의 진행(§15)이 같은 판정을 쓴다. */
const pcbTrackValue = (spec: { status: string; quoteStatus: string; finalPrice: number | null } | null | undefined): TrackValue => {
  if (spec?.status !== 'active') return UNLINKED;
  if (spec.quoteStatus !== 'quoted' || spec.finalPrice === null) return PENDING;
  // PCB 확정가는 부가세 포함이다 — 견적서의 블록은 공급가(부가세 별도)다.
  return { state: 'confirmed', amount: splitVatIncluded(spec.finalPrice).supply, trackPrice: spec.finalPrice };
};
/** 순수 — BOM 견적의 확정 합계. 고객 회신을 확정한 뒤(answered)의 값만 쓴다 — 검토 중에 적어 둔 값은 초안이다. */
const bomTrackValue = (bom: { status: string; confirmedTotal: number | null } | null | undefined): TrackValue => {
  if (bom === null || bom === undefined || bom.status === 'canceled') return UNLINKED;
  if (bom.status !== 'answered' || bom.confirmedTotal === null) return PENDING;
  return { state: 'confirmed', amount: bom.confirmedTotal, trackPrice: bom.confirmedTotal };
};

/** 그 의뢰의 지금 견적(주문한 견적, 없으면 마지막 견적)이 시킨 파트의 트랙 금액. 메탈마스크는 트랙에 맡기지 않아(§13.16) 싣지 않는다. */
export async function loadSmtTrackPrices(orderRowId: bigint): Promise<AdminSmtTrackPriceType[]> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { id: orderRowId },
    select: { orderedQuoteId: true, latestQuoteId: true, parts: { select: { kind: true, refId: true } } },
  });
  if (order === null) return [];
  const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
  const quote = quoteRowId === null ? null : await prisma.spSmtQuote.findUnique({ where: { id: quoteRowId }, select: { processes: true } });
  const out: AdminSmtTrackPriceType[] = [];
  for (const kind of requestedSmtKinds(quote?.processes)) {
    const block = BLOCK_OF[kind];
    if (block === null) continue;
    const part = order.parts.find((row) => row.kind === kind);
    const value =
      part === undefined
        ? UNLINKED
        : kind === 'pcb'
          ? pcbTrackValue(await prisma.spOrderSpec.findUnique({ where: { id: part.refId }, select: { status: true, quoteStatus: true, finalPrice: true } }))
          : bomTrackValue(await prisma.spBomQuote.findUnique({ where: { id: part.refId }, select: { status: true, confirmedTotal: true } }));
    out.push({ kind, block, refId: part === undefined || value.state === 'unlinked' ? null : Number(part.refId), ...value });
  }
  return out;
}

/**
 * 견적관리 목록의 트랙 진행(§15) — 의뢰마다 시킨 PCB · 부품이 어디까지 왔는가. 한 쪽을 한 번에 읽는다.
 * 확정 · 연결 없음은 상세의 금액과 같은 판정이고, 확정 전은 그 트랙의 첫 일이 시작됐는가로 가른다:
 * PCB = 협력사 견적요청이 나갔는가(PCB 견적요청의 「요청 대기」와 같은 조건), 부품 = 검토를 시작했는가(BOM 견적관리의 「검토 대기」).
 */
export async function loadSmtOrderTracks(
  orders: readonly { id: bigint; processes: Prisma.JsonValue | null }[],
): Promise<Map<bigint, AdminSmtOrderTrackType[]>> {
  if (orders.length === 0) return new Map();
  const parts = await prisma.spSmtPart.findMany({
    where: { orderRefId: { in: orders.map((order) => order.id) }, kind: { in: [...SMT_TRACKED_PART_KINDS] } },
    select: { orderRefId: true, kind: true, refId: true },
  });
  const refIds = (kind: SmtTrackedPartKind): bigint[] => parts.filter((part) => part.kind === kind).map((part) => part.refId);
  const [specs, asked, boms] = await Promise.all([
    prisma.spOrderSpec.findMany({ where: { id: { in: refIds('pcb') } }, select: { id: true, status: true, quoteStatus: true, finalPrice: true } }),
    prisma.spPcbRfq.findMany({ where: { specId: { in: refIds('pcb') } }, distinct: ['specId'], select: { specId: true } }),
    prisma.spBomQuote.findMany({ where: { id: { in: refIds('parts') } }, select: { id: true, status: true, confirmedTotal: true } }),
  ]);
  const trackOf = (kind: SmtTrackedPartKind, refId: bigint | undefined): AdminSmtOrderTrackType => {
    const spec = kind === 'pcb' ? specs.find((row) => row.id === refId) : undefined;
    const bom = kind === 'parts' ? boms.find((row) => row.id === refId) : undefined;
    const { state } = kind === 'pcb' ? pcbTrackValue(spec) : bomTrackValue(bom);
    if (refId === undefined || state === 'unlinked') return { kind, step: 'unlinked', refId: null };
    if (state === 'confirmed') return { kind, step: 'confirmed', refId: Number(refId) };
    const started = kind === 'pcb' ? asked.some((row) => row.specId === refId) : bom?.status !== 'draft' && bom?.status !== 'requested';
    return { kind, step: started ? 'working' : 'waiting', refId: Number(refId) };
  };
  return new Map(
    orders.map((order) => [
      order.id,
      requestedSmtKinds(order.processes)
        .filter(isSmtTrackedPartKind)
        .map((kind) => trackOf(kind, parts.find((part) => part.orderRefId === order.id && part.kind === kind)?.refId)),
    ]),
  );
}

/** 트랙이 정하는 블록 → 금액(확정 전이면 null). 이어지지 않은 파트의 블록은 싣지 않는다(직접 넣는 블록). */
export const smtTrackAmountsOf = (prices: readonly AdminSmtTrackPriceType[]): SmartsmtTrackAmounts =>
  Object.fromEntries(prices.flatMap((price) => (price.block === null || price.state === 'unlinked' ? [] : [[price.block, price.amount]])));

/** 보낸 견적(확정)에 박힌 금액이 지금 트랙의 값과 같은가 — 주문 직전에 한 번 더 본다. */
export const smtReviewMatchesTracks = (
  blockAmounts: Readonly<Record<string, unknown>>,
  tracked: SmartsmtTrackAmounts,
): boolean => Object.entries(tracked).every(([block, amount]) => amount !== null && blockAmounts[block] === amount);

/** 그 견적의 확정에 박힌 PCB · 부품 금액이 지금 트랙의 확정가와 같은가. 트랙이 정하는 블록이 없으면 true. */
export async function smtQuoteMatchesTracks(orderRowId: bigint, quoteRowId: bigint): Promise<boolean> {
  const tracked = smtTrackAmountsOf(await loadSmtTrackPrices(orderRowId));
  if (Object.keys(tracked).length === 0) return true;
  const review = await prisma.spSmtReview.findUnique({ where: { quoteRefId: quoteRowId }, select: { blockAmounts: true } });
  const saved = review?.blockAmounts;
  const amounts = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {};
  return smtReviewMatchesTracks(amounts, tracked);
}

// 메탈마스크는 트랙의 Case 가 없다(§13.16) — 그 금액은 SMT 담당자가 견적 확정에서 정한다.
const TRACK_KINDS: Readonly<Record<SmtPartTrack, readonly string[]>> = { pcb: ['pcb'], bom: ['parts'] };

/**
 * 그 의뢰의 보낸 견적(지금 견적의 확정)을 임시 저장으로 되돌린다 — 트랙의 금액이 바뀌어 박아 둔 합계가 낡았을 때.
 * 고객이 담아 둔 카트 줄도 뺀다. 주문된 의뢰는 건드리지 않는다(주문 금액은 이미 정해졌다). 푼 것이 있으면 true.
 */
export async function unconfirmSmtQuote(orderRowId: bigint, reason: string, log: FastifyBaseLogger): Promise<boolean> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { id: orderRowId },
    select: { id: true, orderId: true, ctId: true, latestQuoteId: true },
  });
  const quoteRowId = order?.latestQuoteId ?? null;
  if (order === null || quoteRowId === null) return false;
  const link = await smtShopLinkOf(order);
  if (link?.state === 'ordered') return false;
  const updated = await prisma.spSmtReview.updateMany({
    where: { quoteRefId: quoteRowId, status: 'confirmed' },
    data: { status: 'draft', confirmedAt: null },
  });
  if (updated.count === 0) return false;
  if (link?.state === 'cart') {
    await releaseSmtCart(order).catch((err: unknown) => {
      log.warn({ err, orderId: order.orderId }, 'smartsmt: 보낸 견적을 풀었지만 담아 둔 카트 줄을 빼지 못했습니다');
    });
  }
  log.info({ orderId: order.orderId, reason }, 'smartsmt: 트랙의 금액이 바뀌어 보낸 견적을 임시 저장으로 되돌렸다');
  return true;
}

/**
 * 트랙에서 그 Case(PCB 스펙 · BOM 견적)의 확정가가 바뀌었다 — SMT 의뢰의 파트면 보낸 견적을 푼다.
 * 파트가 아니면 아무 일도 없다. 트랙의 저장을 막지 않는다(실패는 삼키고 적는다).
 */
export async function unconfirmSmtQuoteOfPart(track: SmtPartTrack, refId: bigint, log: FastifyBaseLogger): Promise<void> {
  try {
    const part = await prisma.spSmtPart.findFirst({
      where: { kind: { in: [...TRACK_KINDS[track]] }, refId },
      select: { orderRefId: true },
    });
    if (part !== null) await unconfirmSmtQuote(part.orderRefId, `${track} 확정가 변경`, log);
  } catch (err) {
    log.warn({ err, track, refId: Number(refId) }, 'smartsmt: 확정가가 바뀐 파트의 보낸 견적을 풀지 못했습니다');
  }
}
