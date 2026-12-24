import type { Prisma } from '@prisma/client';
import { applySmartsmtReview, readSmartsmtPartLineEdits } from '@sp/api-contract';
import type { SmartsmtPartsCaseType, SmartsmtPcbSpecEditType } from '@sp/api-contract';
import { PARTNER_SUPPLIER_LABEL, SAMPLEPCB_SUPPLIER } from './parts-facts';
import { prisma } from './prisma';
import { SMARTSMT_FILE_REF_TYPE } from './smartsmt';
import { loadSmtPartsOfCase } from './smartsmt-part-selections';
import { loadSmtPcbSpecEdits } from './smartsmt-pcb-spec';
import { loadSmtShopLinks, smtCurrentQuoteOf, smtOrderBlockReason, smtShopLinkOf } from './smartsmt-shop-order';
import type { SmtOrderCartRef } from './smartsmt-shop-order';

// SmartSMT 의뢰 읽기 — 보관한 의뢰를 주인(회원 아이디)에게만 내준다 (docs/SMARTSMT_INTEGRATION.md §10).
// 두 곳이 쓴다: SmartSMT 서버가 부르는 읽기 주소(routes/smartsmt-orders.ts)와 고객 화면(routes/smt-orders.ts).
//
// 기준은 그 주문의 **마지막 견적**(관리자가 보고 확정하는 견적)이다. 주문된 의뢰는 **주문한 견적**이다(§29.10) — 주문된 의뢰에는 새 견적이 붙지
// 않아 보통 둘이 같지만, 다르면 고객이 결제한 견적서를 보인다. 원본 파일과 작업 상태는 그 견적에 없으면 같은 주문의 앞선 견적에서 찾는다 —
// 가져오기(pull)로 받은 견적에는 파일도 작업 상태도 없다.
//
// 주인 대조는 DB 조건(ownerMbId = owner)으로 한다. 주인이 다른 의뢰는 "없는 의뢰"와 구분해 알려 주지 않는다.

const LATEST_SELECT = {
  id: true,
  quoteId: true,
  receivedAt: true,
  currency: true,
  quantity: true,
  processes: true,
  files: true,
  finalTotal: true,
  finalEstimatedTotal: true,
  review: { select: { status: true, total: true, confirmedAt: true, updatedAt: true } },
} satisfies Prisma.SpSmtQuoteSelect;
type LatestRow = Prisma.SpSmtQuoteGetPayload<{ select: typeof LATEST_SELECT }>;

/** 의뢰 행에서 고객의 주문 요청을 읽는 칸(§14.3). */
const ORDER_REQUEST_SELECT = {
  orderRequestedAt: true,
  orderRequestedQuoteId: true,
  orderRequestedConfirmedAt: true,
} satisfies Prisma.SpSmtOrderSelect;
export type SmtOrderRequestRef = Prisma.SpSmtOrderGetPayload<{ select: typeof ORDER_REQUEST_SELECT }>;

/** 확정의 시각 — 확정한 때(옛 행은 마지막으로 고친 때). 읽기 주소의 confirmed_at 이 이 값이다. */
export const smtConfirmedAtOf = (review: { confirmedAt: Date | null; updatedAt: Date }): Date =>
  review.confirmedAt ?? review.updatedAt;

/**
 * 고객의 주문 요청이 **지금 확정**에 대한 것인가(§14.3) — 그렇다면 받은 시각, 아니면 null.
 * 요청은 그때의 견적 + 확정 시각에 묶인다. 그 뒤 담당자가 확정을 바꿨거나(시각이 달라진다) 풀었거나 새 견적이 왔으면 지난 요청이다.
 */
export function liveSmtOrderRequest(
  order: SmtOrderRequestRef,
  quote: { id: bigint; review: { status: string; confirmedAt: Date | null; updatedAt: Date } | null },
): Date | null {
  if (order.orderRequestedAt === null || order.orderRequestedQuoteId !== quote.id) return null;
  if (quote.review?.status !== 'confirmed' || order.orderRequestedConfirmedAt === null) return null;
  return order.orderRequestedConfirmedAt.getTime() === smtConfirmedAtOf(quote.review).getTime() ? order.orderRequestedAt : null;
}

export interface SmtOrderRow {
  /** sp_smt_order.id — 주문 전환(카트 옵션 번호)에 쓴다. 밖으로 내보내지 않는다. */
  rowId: bigint;
  /** 카트 줄 번호(docs §13). 담은 적이 없으면 null. */
  ctId: number | null;
  /** 주문할 수 없는 이유(견적만 보고 아는 것 — 확정 전 · 원화 아님). 없으면 null. */
  orderBlock: 'NOT_CONFIRMED' | 'NOT_KRW' | null;
  orderId: string;
  /** 의뢰 이름 — header.title, 없으면 올린 파일 이름, 그것도 없으면 주문 번호. */
  title: string;
  processes: string[];
  quoteId: string;
  requestedAt: Date;
  /** 담당자가 확정했는가. 임시 저장은 확정이 아니다. */
  confirmed: boolean;
  /** 가견적 합계(부가세 포함) — 추정 합계, 없으면 받은 확정 합계. */
  estimatedTotal: number | null;
  /** 담당자가 확정한 합계(부가세 포함). 확정 전에는 null. */
  confirmedTotal: number | null;
  currency: string | null;
  /** 고객이 지금 확정을 보고 주문을 요청한 시각(§14.3). 없거나 지난 요청이면 null. */
  orderRequestedAt: Date | null;
}

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** 견적의 파일 대조 결과(sp_smt_quote.files) 한 줄. */
const fileEntries = (value: Prisma.JsonValue | null): { part: string; name: string | null; sha256: string | null }[] =>
  Array.isArray(value)
    ? value.flatMap((entry) =>
        isObject(entry) && typeof entry.part === 'string'
          ? [{
              part: entry.part,
              name: typeof entry.name === 'string' ? entry.name : null,
              sha256: typeof entry.sha256 === 'string' ? entry.sha256 : null,
            }]
          : [],
      )
    : [];

/** 파일 이름에서 확장자를 뗀다(`board.zip` → `board`). 점으로 시작하는 이름은 그대로. */
const stem = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
};

/** 의뢰 이름 — 보낸 이름이 없으면 제조 파일 묶음의 이름, 그다음 아무 파일의 이름, 그것도 없으면 주문 번호. */
export function smtOrderTitle(title: string | null, files: Prisma.JsonValue | null, orderId: string): string {
  if (title !== null && title.trim() !== '') return title.trim();
  const named = fileEntries(files).filter((file) => file.name !== null && file.name.trim() !== '');
  const pick = named.find((file) => file.part === 'gerber_archive') ?? named[0];
  return pick?.name === null || pick?.name === undefined ? orderId : stem(pick.name.trim());
}

const toNumber = (value: Prisma.Decimal | null | undefined): number | null =>
  value === null || value === undefined ? null : value.toNumber();

const toRow = (
  order: { id: bigint; orderId: string; title: string | null; ctId: number | null } & SmtOrderRequestRef,
  latest: LatestRow,
): SmtOrderRow => {
  const confirmed = latest.review?.status === 'confirmed';
  return {
    rowId: order.id,
    ctId: order.ctId,
    orderBlock: smtOrderBlockReason(latest),
    orderId: order.orderId,
    title: smtOrderTitle(order.title, latest.files, order.orderId),
    processes: Array.isArray(latest.processes)
      ? latest.processes.filter((item): item is string => typeof item === 'string')
      : [],
    quoteId: latest.quoteId,
    requestedAt: latest.receivedAt,
    confirmed,
    estimatedTotal: toNumber(latest.finalEstimatedTotal) ?? toNumber(latest.finalTotal),
    confirmedTotal: confirmed ? toNumber(latest.review?.total) : null,
    currency: latest.currency,
    orderRequestedAt: liveSmtOrderRequest(order, latest),
  };
};

/**
 * 마지막 견적 대신 보일 견적 — 주문된 의뢰인데 주문한 견적이 마지막 견적이 아닐 때만(의뢰 행 번호 → 견적 행 번호). 보통은 비어 있고 아무것도 더 읽지
 * 않는다. 영카트 DB 를 읽지 못하면 마지막 견적으로 보인다.
 */
async function orderedQuoteOverrides(orders: readonly (SmtOrderCartRef & { latestQuoteId: bigint | null })[]): Promise<Map<bigint, bigint>> {
  const out = new Map<bigint, bigint>();
  const differing = orders.filter((order) => order.ctId !== null && order.orderedQuoteId !== null && order.orderedQuoteId !== order.latestQuoteId);
  if (differing.length === 0) return out;
  const links = await loadSmtShopLinks(differing.flatMap((order) => (order.ctId === null ? [] : [order.ctId]))).catch(() => null);
  for (const order of differing) {
    const { quoteRowId } = smtCurrentQuoteOf(order, order.ctId === null ? null : links?.get(order.ctId));
    if (quoteRowId !== null && quoteRowId !== order.latestQuoteId) out.set(order.id, quoteRowId);
  }
  return out;
}

/** 그 회원의 의뢰 목록 — 최근에 받은 것부터. */
export async function listSmtOrdersOf(
  owner: string,
  page: number,
  pageSize: number,
): Promise<{ total: number; items: SmtOrderRow[] }> {
  const where: Prisma.SpSmtOrderWhereInput = { ownerMbId: owner, latestQuoteId: { not: null } };
  const [rows, total] = await Promise.all([
    prisma.spSmtOrder.findMany({
      where,
      select: { id: true, orderId: true, title: true, ctId: true, orderedQuoteId: true, latestQuoteId: true, ...ORDER_REQUEST_SELECT, latestQuote: { select: LATEST_SELECT } },
      orderBy: [{ lastReceivedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.spSmtOrder.count({ where }),
  ]);
  const overrides = await orderedQuoteOverrides(rows);
  const ordered = overrides.size === 0 ? [] : await prisma.spSmtQuote.findMany({ where: { id: { in: [...overrides.values()] } }, select: LATEST_SELECT });
  return {
    total,
    items: rows.flatMap((row) => {
      const quote = ordered.find((entry) => entry.id === overrides.get(row.id)) ?? row.latestQuote;
      return quote === null ? [] : [toRow(row, quote)];
    }),
  };
}

/**
 * 주문 전환용(docs §13) — 그 회원의 의뢰 한 건의 번호 · 마지막 견적 번호 · 이름. 없거나 주인이 다르면 null.
 * 주문 금액은 담을 때 의뢰를 잠그고 읽는다(orderSmtOrder) — 언제나 **마지막 견적의 확정**, 고객이 견적관리에서 보는 금액과 같은 값이다.
 */
export async function loadSmtOrderForCart(owner: string, orderId: string): Promise<{ id: bigint; latestQuoteId: bigint | null; title: string } | null> {
  const order = await prisma.spSmtOrder.findFirst({
    where: { orderId, ownerMbId: owner },
    select: { id: true, orderId: true, title: true, latestQuoteId: true, latestQuote: { select: { files: true } } },
  });
  if (order === null) return null;
  return { id: order.id, latestQuoteId: order.latestQuoteId, title: smtOrderTitle(order.title, order.latestQuote?.files ?? null, order.orderId) };
}

/** 보관한 원본 파일 한 줄 — pathToken 은 응답에 싣지 않는다(파일서버 경유 내려받기에만 쓴다). */
export interface SmtOrderStoredFile {
  part: string;
  name: string;
  bytes: number;
  sha256: string | null;
  pathToken: string;
}

/**
 * 그 견적의 원본 파일 — 그 견적까지 가운데 파일을 실제로 보관하고 있는 가장 최근 견적의 것.
 * 가져오기로 받은 견적에는 파일이 없으므로, 그 견적에 없으면 앞선 견적(고객이 보낸 것)에서 찾는다.
 */
async function storedFilesOf(orderRefId: bigint, quoteRowId: bigint): Promise<SmtOrderStoredFile[]> {
  const quotes = await prisma.spSmtQuote.findMany({
    where: { orderRefId, id: { lte: quoteRowId } },
    orderBy: { id: 'desc' },
    take: 50,
    select: { id: true, files: true },
  });
  if (quotes.length === 0) return [];
  const stored = await prisma.spFile.findMany({
    where: { refType: SMARTSMT_FILE_REF_TYPE, refId: { in: quotes.map((quote) => quote.id) } },
    orderBy: { id: 'asc' },
    select: { refId: true, slot: true, originFileName: true, size: true, pathToken: true },
  });
  const holder = quotes.find((quote) => stored.some((file) => file.refId === quote.id));
  if (holder === undefined) return [];
  const checks = fileEntries(holder.files);
  return stored.flatMap((file) =>
    file.refId === holder.id && file.slot !== null
      ? [{
          part: file.slot,
          name: file.originFileName,
          bytes: Number(file.size),
          sha256: checks.find((check) => check.part === file.slot)?.sha256 ?? null,
          pathToken: file.pathToken,
        }]
      : [],
  );
}

export interface SmtOrderDetail {
  row: SmtOrderRow;
  /** 받은 견적서 그대로. 읽지 못하면 빈 객체. */
  envelope: JsonObject;
  /** 확정 금액을 채운 견적서. 확정 전에는 null. */
  confirmedEnvelope: JsonObject | null;
  confirmedAt: Date | null;
  customerNote: string;
  /** 받은 작업 상태 그대로(JSON 으로 읽히면 그 값, 아니면 글자). 없으면 null. */
  state: unknown;
  files: SmtOrderStoredFile[];
}

const toAmounts = (value: unknown): Record<string, number> =>
  isObject(value)
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
    : {};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** 확정 견적서를 만드는 데 쓰는 확정의 칸. */
export interface SmtConfirmedReview {
  lineAmounts: unknown;
  blockAmounts: unknown;
  partLines: unknown;
  customerNote: string | null;
  confirmedAt: Date | null;
  updatedAt: Date;
}

/** 순수 — 받은 견적서 + 확정 + 진행 건에서 읽은 것(바꾼 부품 · 지금 사는 값 · 고친 PCB 사양) → 확정 견적서. */
const fillConfirmed = (
  envelope: JsonObject,
  review: SmtConfirmedReview,
  parts: SmartsmtPartsCaseType,
  pcbSpec: SmartsmtPcbSpecEditType[],
): JsonObject =>
  applySmartsmtReview(envelope, {
    lineAmounts: toAmounts(review.lineAmounts),
    blockAmounts: toAmounts(review.blockAmounts),
    partLines: readSmartsmtPartLineEdits(review.partLines),
    customerNote: review.customerNote ?? '',
    reviewedAt: smtConfirmedAtOf(review).toISOString(),
    partSelections: parts.selections,
    partsPurchase: parts.purchase,
    pcbSpec,
  });

/** 확정에 박힌 부품 금액 — 직접 넣었거나 부품 진행 건의 확정가. 없으면 null. */
const partsAmountOf = (review: SmtConfirmedReview): number | null => toAmounts(review.blockAmounts).PARTS ?? null;

/**
 * 확정 견적서의 저장본(§28) — 확정할 때 만들어 확정과 함께 남긴다(sp_smt_review.confirmedEnvelope). 결제한 뒤 진행 건의 사양 · 부품을
 * 바꿔도 고객이 결제한 견적서는 그대로여야 한다. 진행 건을 읽지 못하면 던진다 — 빠진 채로 굳히지 않는다.
 * 확정 검사는 이 견적서를 보고, 저장도 이것을 한다(§29.6) — 검사한 것과 고객에게 가는 것이 같은 한 벌이다. 진행 건에서 읽은 부품(parts)도 함께 준다.
 */
export async function buildSmtConfirmedEnvelope(
  orderRowId: bigint,
  quoteRowId: bigint,
  envelope: unknown,
  review: SmtConfirmedReview,
): Promise<{ confirmed: Readonly<Record<string, unknown>>; parts: SmartsmtPartsCaseType }> {
  const [parts, pcbSpec] = await Promise.all([
    loadSmtPartsOfCase(orderRowId, quoteRowId, envelope, partsAmountOf(review)),
    loadSmtPcbSpecEdits(orderRowId, quoteRowId, envelope),
  ]);
  return { confirmed: fillConfirmed(isObject(envelope) ? envelope : {}, review, parts, pcbSpec), parts };
}

/** 저장본의 글 — 저장본이 없는 옛 확정을 채울 때(scripts/smartsmt-freeze-confirmed.ts). */
export async function freezeSmtConfirmedEnvelope(orderRowId: bigint, quoteRowId: bigint, envelope: unknown, review: SmtConfirmedReview): Promise<string> {
  return JSON.stringify((await buildSmtConfirmedEnvelope(orderRowId, quoteRowId, envelope, review)).confirmed);
}

/** 저장본을 읽는다 — 없거나 읽을 수 없으면 null(읽을 때 만든다). */
export const readFrozenEnvelope = (text: string | null | undefined): JsonObject | null => {
  if (text === null || text === undefined) return null;
  const parsed = parseJson(text);
  return isObject(parsed) ? parsed : null;
};

/** 이름을 그대로 내보내는 판매처 — 공개된 유통사와 자사. 여기 없는 이름은 협력사로 본다. */
const PUBLIC_SUPPLIERS: ReadonlySet<string> = new Set(['digikey', 'mouser', 'unikeyic', 'lcsc', SAMPLEPCB_SUPPLIER]);

const partsLinesOf = (envelope: JsonObject): unknown[] => {
  const quote = isObject(envelope.quote) ? envelope.quote : {};
  const blocks = isObject(quote.integrated) ? quote.integrated.blocks : null;
  const block: unknown = (Array.isArray(blocks) ? (blocks as unknown[]) : []).find((entry) => isObject(entry) && entry.block === 'PARTS');
  const lines = isObject(block) && isObject(block.detail) ? block.detail.lines : null;
  return Array.isArray(lines) ? (lines as unknown[]) : [];
};

/**
 * 밖으로 내보내기 직전 — 담당자가 협력사로 바꾼 부품의 판매처에서 협력사 실명을 가린다(§28.3). 저장본에는 실명이 남아 있다.
 * 고객이 고른 판매처(받은 값 그대로인 줄)와 공개된 유통사는 건드리지 않는다. 모르는 이름은 협력사로 보고 가린다. 받은 객체를 고친다.
 */
export function hidePartnerNames(confirmed: JsonObject, received: JsonObject): JsonObject {
  const before = partsLinesOf(received);
  for (const [index, line] of partsLinesOf(confirmed).entries()) {
    if (!isObject(line) || typeof line.supplier !== 'string') continue;
    const name = line.supplier.trim();
    const was = before[index];
    if (name === '' || PUBLIC_SUPPLIERS.has(name.toLowerCase()) || (isObject(was) && was.supplier === line.supplier)) continue;
    line.supplier = PARTNER_SUPPLIER_LABEL;
    // 협력사의 판매처 번호는 없거나 우리 원장의 행 번호다(PARTNER_SUPPLIER) — 밖에서는 뜻이 없다.
    line.supplier_sku = null;
  }
  return confirmed;
}

const DETAIL_SELECT = { ...LATEST_SELECT, envelope: true, state: true, review: true } satisfies Prisma.SpSmtQuoteSelect;

/** 그 회원의 의뢰 한 건. 없거나 주인이 다르면 null. */
export async function loadSmtOrderOf(owner: string, orderId: string): Promise<SmtOrderDetail | null> {
  const order = await prisma.spSmtOrder.findFirst({
    where: { orderId, ownerMbId: owner },
    select: {
      id: true,
      orderId: true,
      title: true,
      ctId: true,
      orderedQuoteId: true,
      latestQuoteId: true,
      ...ORDER_REQUEST_SELECT,
      latestQuote: { select: DETAIL_SELECT },
    },
  });
  if (order === null) return null;
  const orderedId = (await orderedQuoteOverrides([order])).get(order.id);
  const ordered = orderedId === undefined ? null : await prisma.spSmtQuote.findUnique({ where: { id: orderedId }, select: DETAIL_SELECT });
  const latest = ordered ?? order.latestQuote;
  if (latest === null) return null;

  const parsed = parseJson(latest.envelope);
  const envelope: JsonObject = isObject(parsed) ? parsed : {};
  // 확정한 것만 밖에 내보낸다 — 임시 저장(draft)은 담당자가 고치는 중이다.
  const review = latest.review !== null && latest.review.status === 'confirmed' ? latest.review : null;

  // 작업 상태 — 그 견적에 없으면 그 앞에 받은 것 가운데 가장 최근 것.
  let stateText = latest.state;
  if (stateText === null) {
    const earlier = await prisma.spSmtQuote.findFirst({
      where: { orderRefId: order.id, id: { lte: latest.id }, state: { not: null } },
      orderBy: { id: 'desc' },
      select: { state: true },
    });
    stateText = earlier?.state ?? null;
  }
  const stateJson = stateText === null ? undefined : parseJson(stateText);

  // 확정 견적서 — 확정할 때 남긴 저장본을 그대로 준다(§28). 저장본이 없는 확정(그 칸이 생기기 전)은 진행 건의 지금 값으로 만든다:
  // 담당자가 바꾼 부품(§14.2) · 고친 PCB 사양(§27.3). 읽지 못해도 확정 견적서는 내준다(그 칸은 받은 값).
  let confirmedEnvelope = readFrozenEnvelope(review?.confirmedEnvelope);
  if (review !== null && confirmedEnvelope === null) {
    const [parts, pcbSpec] = await Promise.all([
      loadSmtPartsOfCase(order.id, latest.id, envelope, partsAmountOf(review)).catch(() => ({ selections: [], purchase: null })),
      loadSmtPcbSpecEdits(order.id, latest.id, envelope).catch(() => []),
    ]);
    confirmedEnvelope = fillConfirmed(envelope, review, parts, pcbSpec);
  }

  return {
    row: toRow(order, latest),
    envelope,
    confirmedEnvelope: confirmedEnvelope === null ? null : hidePartnerNames(confirmedEnvelope, envelope),
    confirmedAt: review === null ? null : smtConfirmedAtOf(review),
    customerNote: review?.customerNote ?? '',
    state: stateText === null ? null : stateJson === undefined ? stateText : stateJson,
    files: await storedFilesOf(order.id, latest.id),
  };
}

// ── 주문 요청 — 고객이 SmartSMT 화면에서 확정 견적을 보고 "이대로 주문"을 눌렀다 (§14.3) ─────────────────────
// samplepcb 는 그 확인을 적어 두기만 한다. 결제는 지금처럼 견적관리에서 고객이 직접 한다(카트 → 주문서).

export interface SmtOrderRequestInput {
  /** 고객이 본 확정 견적서의 번호(한 건 조회의 quote_id). */
  quoteId: string;
  /** 고객이 본 확정 시각(한 건 조회의 confirmed_at). */
  confirmedAt: string;
}

export type SmtOrderRequestResult =
  | { ok: true; orderId: string; quoteId: string; requestedAt: Date; duplicate: boolean }
  | { ok: false; error: 'NOT_FOUND' | 'ORDER_LOCKED' | 'NOT_CONFIRMED' | 'CONFIRM_CHANGED' };

/**
 * 주문 요청을 적는다. 그 회원의 의뢰여야 하고(아니면 없는 의뢰), 고객이 본 확정이 지금 확정과 같아야 한다.
 *   ORDER_LOCKED     이미 주문된 의뢰 — 더 요청할 것이 없다
 *   NOT_CONFIRMED    담당자가 확정하지 않았다(임시 저장 포함)
 *   CONFIRM_CHANGED  고객이 본 뒤에 새 견적이 왔거나 담당자가 다시 확정했다 — 다시 읽어 보여 준 뒤 보내야 한다
 * 같은 확정에 대한 요청을 또 받으면 처음 받은 시각을 그대로 돌려준다(duplicate).
 */
export async function requestSmtOrder(
  owner: string,
  orderId: string,
  input: SmtOrderRequestInput,
  now: Date = new Date(),
): Promise<SmtOrderRequestResult> {
  const order = await prisma.spSmtOrder.findFirst({
    where: { orderId, ownerMbId: owner },
    select: { id: true, orderId: true, ctId: true, ...ORDER_REQUEST_SELECT, latestQuote: { select: LATEST_SELECT } },
  });
  const latest = order?.latestQuote ?? null;
  if (order === null || latest === null) return { ok: false, error: 'NOT_FOUND' };
  // 주문 상태는 카트 줄에서 읽는다. 영카트 DB 를 읽지 못하면 막지 않는다 — 요청은 기록일 뿐이고, 주문은 견적관리에서 다시 확인한다.
  const link = await smtShopLinkOf(order).catch(() => null);
  if (link?.state === 'ordered') return { ok: false, error: 'ORDER_LOCKED' };
  if (latest.review?.status !== 'confirmed') return { ok: false, error: 'NOT_CONFIRMED' };

  const confirmedAt = smtConfirmedAtOf(latest.review);
  const seen = new Date(input.confirmedAt);
  if (input.quoteId !== latest.quoteId || Number.isNaN(seen.getTime()) || seen.getTime() !== confirmedAt.getTime()) {
    return { ok: false, error: 'CONFIRM_CHANGED' };
  }
  const already = liveSmtOrderRequest(order, latest);
  if (already !== null) return { ok: true, orderId: order.orderId, quoteId: latest.quoteId, requestedAt: already, duplicate: true };

  await prisma.spSmtOrder.update({
    where: { id: order.id },
    data: {
      orderRequestedAt: now,
      orderRequestedQuoteId: latest.id,
      orderRequestedConfirmedAt: confirmedAt,
      orderRequestedBy: owner,
    },
  });
  return { ok: true, orderId: order.orderId, quoteId: latest.quoteId, requestedAt: now, duplicate: false };
}
