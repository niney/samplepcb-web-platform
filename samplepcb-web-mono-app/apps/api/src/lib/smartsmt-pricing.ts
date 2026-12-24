import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { SMARTSMT_STENCIL_LINE } from '@sp/api-contract';
import type {
  AdminSmtOrderTrackType,
  AdminSmtTrackPriceType,
  SmartsmtTrackAmounts,
  SmartsmtTrackLineAmounts,
  SmtPartKind,
} from '@sp/api-contract';
import { splitVatIncluded } from '@sp/utils';
import { prisma } from './prisma';
import { requestedSmtKinds } from './smartsmt-materials';
import { smtBomSetMismatch } from './smartsmt-parts-lines';
import { smtSetsOfQuote } from './smartsmt-quote-sets';
import { SMT_SUPPLY_SELECT, orderedSmtProcesses } from './smartsmt-supplied';
import type { SmtPartTrack } from './smartsmt-part-gate';
import { changeSmtCart, releaseSmtCart, smtCurrentQuoteOf, smtShopLinkOf } from './smartsmt-shop-order';

// ── SMT 견적의 금액이 어디서 오는가 (docs/SMARTSMT_INTEGRATION.md §13.8) ──────────────────────────
// SMT 의뢰의 PCB · 부품은 그 트랙(PCB 견적요청 · 스마트 BOM 견적관리)에서 하던 대로 값을 정한다. SMT 견적서의 그 블록 금액은
// 손으로 넣지 않고 **트랙의 확정가를 읽어 온다**:
//   · PCB 블록(PCB)   ← PCB 프로젝트의 확정가(finalPrice — 부가세 포함)의 공급가
//   · 부품 블록(PARTS) ← BOM 견적의 확정 합계(confirmedTotal — 부가세 별도). 고객 회신을 확정(answered)한 뒤의 값
//   · 메탈마스크(§19)  ← 메탈마스크 Case 의 확정가(finalPrice)의 공급가. 블록이 아니라 견적 줄(STN-01 — 직접공정비라 간접비 · 이윤이 붙는다)이고,
//     **확정됐을 때만** 그 줄에 넣는다. 확정 전이면 SmartSMT 금액 그대로 견적을 보낼 수 있다.
// 조립비 · 배송은 SMT 담당자가 견적서 표에서 확인한다(트랙이 정하지 않는다).
// 부품 진행 건의 세트 수가 견적과 다르면(고객이 수량을 바꾼 직후의 견적서, §29) 그 확정가는 다른 수량의 값이다 — 확정 전으로 본다.
// 파트가 이어지지 않은 블록(제조 파일 없음 · BOM 견적 없음 · 옛 의뢰)은 트랙이 정하지 않는다 — 전처럼 직접 넣는다.
//
// 저장하지 않고 읽는다. 다만 고객에게 보낸 견적(확정)은 금액을 박아 두므로, 그 뒤에 트랙의 값이 바뀌면 보낸 견적을 푼다
// (unconfirmSmtQuoteOfPart) — 고객이 옛 금액으로 주문하지 않게. 고객에게 보이는 PCB 사양 · 부품이 바뀌었을 때도 푼다(§27.3):
// SmartSMT 는 확정 시각이 달라졌을 때만 화면을 새로 만들므로, 다시 확정해야 바뀐 값이 고객 화면에 간다.
// 메탈마스크는 풀지 않는다 — SmartSMT 금액으로도 보낼 수 있는 줄이라, 보낸 뒤에 확정된 값은 다음에 다시 보낼 때 들어간다.

/** 파트가 정하는 자리 — 견적서의 블록 또는 견적 줄. */
const TARGET_OF: Readonly<Record<SmtPartKind, { block: string | null; line: string | null }>> = {
  pcb: { block: 'PCB', line: null },
  stencil: { block: null, line: SMARTSMT_STENCIL_LINE },
  parts: { block: 'PARTS', line: null },
};

type TrackValue = Pick<AdminSmtTrackPriceType, 'state' | 'amount' | 'trackPrice' | 'setMismatch'>;
const UNLINKED: TrackValue = { state: 'unlinked', amount: null, trackPrice: null, setMismatch: null };
const PENDING: TrackValue = { state: 'pending', amount: null, trackPrice: null, setMismatch: null };

/** 순수 — PCB · 메탈마스크 Case 의 확정가. 상세의 금액과 목록의 진행(§15)이 같은 판정을 쓴다. */
const pcbTrackValue = (spec: { status: string; quoteStatus: string; finalPrice: number | null } | null | undefined): TrackValue => {
  if (spec?.status !== 'active') return UNLINKED;
  if (spec.quoteStatus !== 'quoted' || spec.finalPrice === null) return PENDING;
  // PCB 트랙의 확정가는 부가세 포함이다 — 견적서의 블록 · 줄은 공급가(부가세 별도)다.
  return { state: 'confirmed', amount: splitVatIncluded(spec.finalPrice).supply, trackPrice: spec.finalPrice, setMismatch: null };
};
const BOM_TRACK_SELECT = { status: true, confirmedTotal: true, setQty: true, spareQty: true } as const;
/**
 * 순수 — BOM 견적의 확정 합계. 고객 회신을 확정한 뒤(answered)의 값만 쓴다 — 검토 중에 적어 둔 값은 초안이다.
 * quoteSets — 견적의 세트 수. 다른 세트 수로 만든 진행 건의 값은 쓰지 않는다(§29). 이미 주문된 의뢰는 null 로 부른다(주문 금액은 정해졌다).
 */
const bomTrackValue = (
  bom: { status: string; confirmedTotal: number | null; setQty: number; spareQty: number } | null | undefined,
  quoteSets: number | null,
): TrackValue => {
  if (bom === null || bom === undefined || bom.status === 'canceled') return UNLINKED;
  const setMismatch = smtBomSetMismatch(bom, quoteSets);
  if (setMismatch !== null) return { ...PENDING, setMismatch };
  if (bom.status !== 'answered' || bom.confirmedTotal === null) return PENDING;
  return { state: 'confirmed', amount: bom.confirmedTotal, trackPrice: bom.confirmedTotal, setMismatch: null };
};

/** 그 의뢰의 지금 견적(주문한 견적, 없으면 마지막 견적)이 시킨 파트의 트랙 금액. */
export async function loadSmtTrackPrices(orderRowId: bigint): Promise<AdminSmtTrackPriceType[]> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { id: orderRowId },
    select: { ctId: true, orderedQuoteId: true, latestQuoteId: true, parts: { select: { kind: true, refId: true } } },
  });
  if (order === null) return [];
  const { ordered, quoteRowId } = smtCurrentQuoteOf(order, await smtShopLinkOf(order));
  const quote = quoteRowId === null ? null : await prisma.spSmtQuote.findUnique({ where: { id: quoteRowId }, select: { ...SMT_SUPPLY_SELECT, id: true, quantity: true } });
  const quoteSets = ordered ? null : await smtSetsOfQuote(quote);
  const out: AdminSmtTrackPriceType[] = [];
  for (const kind of requestedSmtKinds(orderedSmtProcesses(quote))) {
    const part = order.parts.find((row) => row.kind === kind);
    const value =
      part === undefined
        ? UNLINKED
        : kind !== 'parts'
          ? pcbTrackValue(await prisma.spOrderSpec.findUnique({ where: { id: part.refId }, select: { status: true, quoteStatus: true, finalPrice: true } }))
          : bomTrackValue(await prisma.spBomQuote.findUnique({ where: { id: part.refId }, select: BOM_TRACK_SELECT }), quoteSets);
    out.push({ kind, ...TARGET_OF[kind], refId: part === undefined || value.state === 'unlinked' ? null : Number(part.refId), ...value });
  }
  return out;
}

/**
 * 견적관리 목록의 트랙 진행(§15) — 의뢰마다 시킨 PCB · 메탈마스크 · 부품이 어디까지 왔는가. 한 쪽을 한 번에 읽는다.
 * 확정 · 연결 없음은 상세의 금액과 같은 판정이고, 확정 전은 그 트랙의 첫 일이 시작됐는가로 가른다:
 * PCB · 메탈마스크 = 협력사 견적요청이 나갔는가(PCB 견적요청의 「요청 대기」와 같은 조건), 부품 = 검토를 시작했는가(BOM 견적관리의 「검토 대기」).
 */
export async function loadSmtOrderTracks(
  orders: readonly { id: bigint; processes: Prisma.JsonValue | null; sets: number | null }[],
): Promise<Map<bigint, AdminSmtOrderTrackType[]>> {
  if (orders.length === 0) return new Map();
  const parts = await prisma.spSmtPart.findMany({
    where: { orderRefId: { in: orders.map((order) => order.id) } },
    select: { orderRefId: true, kind: true, refId: true },
  });
  const bomIds = parts.filter((part) => part.kind === 'parts').map((part) => part.refId);
  const specIds = parts.filter((part) => part.kind !== 'parts').map((part) => part.refId);
  const [specs, asked, boms] = await Promise.all([
    prisma.spOrderSpec.findMany({ where: { id: { in: specIds } }, select: { id: true, status: true, quoteStatus: true, finalPrice: true } }),
    prisma.spPcbRfq.findMany({ where: { specId: { in: specIds } }, distinct: ['specId'], select: { specId: true } }),
    prisma.spBomQuote.findMany({ where: { id: { in: bomIds } }, select: { id: true, ...BOM_TRACK_SELECT } }),
  ]);
  const trackOf = (kind: SmtPartKind, refId: bigint | undefined, sets: number | null): AdminSmtOrderTrackType => {
    const spec = kind !== 'parts' ? specs.find((row) => row.id === refId) : undefined;
    const bom = kind === 'parts' ? boms.find((row) => row.id === refId) : undefined;
    const { state } = kind !== 'parts' ? pcbTrackValue(spec) : bomTrackValue(bom, sets);
    if (refId === undefined || state === 'unlinked') return { kind, step: 'unlinked', refId: null };
    if (state === 'confirmed') return { kind, step: 'confirmed', refId: Number(refId) };
    const started = kind !== 'parts' ? asked.some((row) => row.specId === refId) : bom?.status !== 'draft' && bom?.status !== 'requested';
    return { kind, step: started ? 'working' : 'waiting', refId: Number(refId) };
  };
  return new Map(
    orders.map((order) => [
      order.id,
      requestedSmtKinds(order.processes)
        .map((kind) => trackOf(kind, parts.find((part) => part.orderRefId === order.id && part.kind === kind)?.refId, order.sets)),
    ]),
  );
}

/** 트랙이 정하는 블록 → 금액(확정 전이면 null). 이어지지 않은 파트의 블록은 싣지 않는다(직접 넣는 블록). */
export const smtTrackAmountsOf = (prices: readonly AdminSmtTrackPriceType[]): SmartsmtTrackAmounts =>
  Object.fromEntries(prices.flatMap((price) => (price.block === null || price.state === 'unlinked' ? [] : [[price.block, price.amount]])));

/** 트랙이 정하는 견적 줄 → 금액 — 확정된 것만(메탈마스크 STN-01, §19). 확정 전이면 싣지 않아 SmartSMT 금액이 그대로 쓰인다. */
export const smtTrackLineAmountsOf = (prices: readonly AdminSmtTrackPriceType[]): SmartsmtTrackLineAmounts =>
  Object.fromEntries(prices.flatMap((price) => (price.line === null || price.amount === null ? [] : [[price.line, price.amount]])));

/**
 * 보낸 견적(확정)에 박힌 금액이 지금 트랙의 값과 같은가 — 주문 직전에 한 번 더 본다.
 * 블록(PCB · 부품)만 본다 — 메탈마스크 줄은 보낸 견적의 값이 그대로 선다(§19).
 */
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

// 메탈마스크는 뺀다(§19) — 확정가가 바뀌어도 보낸 견적을 풀지 않는다.
const TRACK_KINDS: Readonly<Record<SmtPartTrack, readonly string[]>> = { pcb: ['pcb'], bom: ['parts'] };

/** 그 견적의 확정을 임시 저장으로 — 저장본(§28)도 비운다. 확정한 것이 아니면 0. 주문되지 않은 의뢰인지는 부르는 쪽이 본다. */
export const draftSmtReview = async (db: Pick<Prisma.TransactionClient, 'spSmtReview'>, quoteRowId: bigint): Promise<number> =>
  (
    await db.spSmtReview.updateMany({
      where: { quoteRefId: quoteRowId, status: 'confirmed' },
      data: { status: 'draft', confirmedAt: null, confirmedEnvelope: null },
    })
  ).count;

/**
 * 확정에 쓰는 진행 건들의 지금 모습 — 의뢰의 파트가 가리키는 건과 그 건을 마지막으로 고친 시각. 확정 견적서를 만들기 전과 저장하기 직전의 값이
 * 다르면 그사이 가격 · 사양 · 부품이 바뀌었거나 진행 건을 다시 만들었다(§29.10). 가격을 고치는 쪽은 "저장 → 보낸 견적 풀기" 차례라, 저장이 먼저면
 * 여기서 걸리고 나중이면 방금 한 확정이 풀린다 — 옛 값으로 확정된 채 남지 않는다.
 */
export async function smtCasesStamp(
  db: Pick<Prisma.TransactionClient, 'spSmtPart' | 'spOrderSpec' | 'spBomQuote'>,
  orderRowId: bigint,
): Promise<string> {
  const parts = await db.spSmtPart.findMany({ where: { orderRefId: orderRowId }, orderBy: { kind: 'asc' }, select: { kind: true, refId: true } });
  const ids = (bom: boolean): bigint[] => parts.filter((part) => (part.kind === 'parts') === bom).map((part) => part.refId);
  const specs = await db.spOrderSpec.findMany({ where: { id: { in: ids(false) } }, select: { id: true, updatedAt: true } });
  const boms = await db.spBomQuote.findMany({ where: { id: { in: ids(true) } }, select: { id: true, updatedAt: true } });
  return parts
    .map(({ kind, refId }) => {
      const row = (kind === 'parts' ? boms : specs).find((entry) => entry.id === refId);
      return `${kind}:${String(refId)}:${row === undefined ? '없음' : row.updatedAt.toISOString()}`;
    })
    .join('|');
}

/**
 * 그 의뢰의 보낸 견적(지금 견적의 확정)을 임시 저장으로 되돌린다 — 트랙의 금액이 바뀌어 박아 둔 합계가 낡았을 때.
 * 고객이 담아 둔 카트 줄도 뺀다. 주문된 의뢰는 건드리지 않는다(주문 금액은 이미 정해졌다). 푼 것이 있으면 true.
 */
export async function unconfirmSmtQuote(orderRowId: bigint, reason: string, log: FastifyBaseLogger): Promise<boolean> {
  const done = await changeSmtCart({ id: orderRowId }, async (tx, order) => {
    const quoteRowId = order?.latestQuoteId ?? null;
    if (order === null || quoteRowId === null || order.state === 'ordered') return null;
    if ((await draftSmtReview(tx, quoteRowId)) === 0) return null;
    await releaseSmtCart(tx, order);
    return order.orderId;
  });
  // 결제를 처리하고 있다 — 곧 주문된 의뢰가 된다. 주문 금액은 고객이 본 확정이다.
  if (done.paying) log.warn({ orderRowId: Number(orderRowId), reason }, 'smartsmt: 고객이 결제하는 중이라 보낸 견적을 풀지 않았습니다');
  if (done.paying || done.value === null) return false;
  log.info({ orderId: done.value, reason }, 'smartsmt: 트랙의 금액이 바뀌어 보낸 견적을 임시 저장으로 되돌렸다');
  return true;
}

/**
 * 트랙에서 그 Case(PCB 스펙 · BOM 견적)의 확정가 · 사양 · 부품이 바뀌었다 — SMT 의뢰의 파트면 보낸 견적을 푼다. 풀었으면 true.
 * 파트가 아니면 아무 일도 없다. 트랙의 저장을 막지 않는다(실패는 삼키고 적는다).
 */
export async function unconfirmSmtQuoteOfPart(
  track: SmtPartTrack,
  refId: bigint,
  log: FastifyBaseLogger,
  what = '확정가',
): Promise<boolean> {
  try {
    const part = await prisma.spSmtPart.findFirst({
      where: { kind: { in: [...TRACK_KINDS[track]] }, refId },
      select: { orderRefId: true },
    });
    return part === null ? false : await unconfirmSmtQuote(part.orderRefId, `${track} ${what} 변경`, log);
  } catch (err) {
    log.warn({ err, track, refId: Number(refId) }, 'smartsmt: 값이 바뀐 파트의 보낸 견적을 풀지 못했습니다');
    return false;
  }
}
