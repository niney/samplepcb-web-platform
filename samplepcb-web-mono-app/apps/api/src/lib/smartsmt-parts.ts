import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import {
  SMT_PART_KINDS,
  SMT_PART_KIND_LABELS,
  clampPcbProjectName,
  readSmartsmtPcbSpec,
  smartsmtBoardKind,
  smartsmtPartsQtyMismatch,
  smartsmtQuoteSets,
} from '@sp/api-contract';
import type {
  AdminSmtChangedPartType,
  AdminSmtPartSeenType,
  AdminSmtPartType,
  AdminSmtPickedPartType,
  SmtPartBlockReason,
  SmtPartKeepError,
  SmtPartKind,
  SmtShopOrderState,
} from '@sp/api-contract';
import { computeTotals, neededQty } from '@sp/utils';
import { nextBomReviewTimestamp } from './bom-admin-review';
import { filterActiveQuoteItems, reevaluateQuoteCandidates, selectQuotedParts, type QuoteItemRow } from './bom-quote';
import { closeRfqsForQuote } from './bom-rfq';
import { deleteFromFileServer, downloadFromFileServer, uploadToFileServer } from './file-server';
import { prisma } from './prisma';
import { isServiceMbId } from './service-actor';
import { SMARTSMT_FILE_REF_TYPE, stableJson } from './smartsmt';
import { bomMaterial, requestedSmtKinds, specMaterial } from './smartsmt-materials';
import { loadSmtOldParts } from './smartsmt-old-parts';
import { loadSmtPartsDiff } from './smartsmt-part-changes';
import { SMT_BOM_OWNER_MB_ID } from './smartsmt-part-gate';
import { smtOrderTitle } from './smartsmt-orders';
import { readSmtPartsRef } from './smartsmt-parts-bom';
import {
  isSameSmtPick,
  smtBomSetMismatch,
  smtCloneRowState,
  smtCloneSourceRow,
  smtEnvelopeLineEdits,
  smtEnvelopePartLines,
  smtPerSetQty,
  smtPickOfRow,
  smtQuotedPartMark,
  type SmtEnvelopePartLine,
} from './smartsmt-parts-lines';
import { draftSmtReview } from './smartsmt-pricing';
import { smtPartLineRefs, smtPartRefsDiffer } from './smartsmt-part-selections';
import { smtCurrentQuoteOf, smtShopLinkOf, withSmtOrder, type LockedSmtOrder } from './smartsmt-shop-order';
import { SMT_SUPPLY_SELECT, isSmtInHouseSettled, orderedSmtProcesses } from './smartsmt-supplied';

// ── SMT 의뢰의 파트 — 만들기와 요약 (docs/SMARTSMT_INTEGRATION.md §13.6 · §13.8) ─────────────────
// SMT 의뢰의 PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다. 파트마다 그 트랙의 Case 하나를 만든다.
// **의뢰(견적서)를 받을 때** 만든다(§13.8 — 견적부터 그 트랙의 프로세스를 탄다). 결제 뒤가 아니다.
//   · PCB → PCB 프로젝트(sp_quote + sp_order_spec + 제조 파일 사본). 자동 견적가 없이 '견적 대기(rfq)'로 만든다 —
//     관리자가 PCB 협력 Case 에서 하던 대로 협력사 견적 → 발주 → EQ · 생산 → 선적 → 입고를 한다. 제작 규격이 STENCIL 로 온 의뢰는 자동으로 만들지
//     않는다(§34 — PCB 를 만드는 의뢰인지 고객에게 물어야 안다).
//   · 메탈마스크(§19) → PCB 프로젝트(category metalMask). 프로세스는 PCB 와 같고 관리자 「메탈마스크」 메뉴에서 다룬다. 제작 사양은
//     견적서에 없어 기본값으로 채운다(smtStencilSpecOf) — 담당자가 Case 에서 고친다. 기존 것을 다시 쓰는 의뢰(REUSE)는 자동으로 만들지 않는다.
//     고객이 보내는 메탈마스크(CUSTOMER)는 시킨 것이 아니라 만들 수도 없다 — 사급으로 받는다(§25).
//   · 부품 → 견적서가 가리키는 BOM 견적(서비스 계정의 초안)의 **복제본**. 원본은 smteyes 가 계속 고칠 수 있어 그대로 둔다.
//     복제본은 견적 줄과 그 줄의 후보(다른 공급 조건)를 가진다 — 분석 · 원본 파일은 옮기지 않는다. 후보가 있어야 그 Case 에서
//     관리자가 다른 후보로 바꿀 수 있다(§13.12). 줄은 견적서의 부품 줄(고객 제공 · NC · 수량)에 맞춘다(§25, smartsmt-parts-lines.ts).
//     **부품도 견적서의 것이다**(§34.2) — 견적을 요청한 뒤 고객이 원본에서 바꾼 부품은 받은 것이 아니라 옮기지 않는다(alignToQuote).
//     세트 수는 견적의 세트 수다 — 부품 줄이 다른 세트 수로 계산돼 왔으면(§29) 줄의 수량 대신 견적의 세트 수로 다시 센다.
//     부품 줄이 모두 고객 제공이면 시킨 것이 아니다 — 만들지 않고 사급으로 받는다.
// 그 Case 는 **자기 카트 줄이 없고**(ctId null) 고객에게 보이지 않는다(스펙은 mbId null, BOM 은 내부 소유자).
// 결제 · 취소는 상위 SMT 주문으로 읽는다(lib/smartsmt-part-gate.ts). 판매가는 SMT 확정 견적서 하나다 — 여기서는 원가만 다룬다.

export { SMT_BOM_OWNER_MB_ID };
const GERBER_PART = 'gerber_archive';
const GERBER_FILE_SERVICE_TYPE = process.env.FILE_SERVICE_TYPE ?? 'gerber';
const PART_PRICE_VERSION = 'smt-part';
/** sp_quote.expiresAt 은 표시용이다 — 내부 파트는 만료가 없다고 멀리 둔다. */
const PART_QUOTE_TTL_MS = 3650 * 86_400_000;

type JsonRecord = Record<string, unknown>;
const asRecord = (value: unknown): JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : {};
const asNumber = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};
const asText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
const parseEnvelope = (text: string): JsonRecord => {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return {};
  }
};

// ── 견적서 → PCB 프로젝트 사양 ────────────────────────────────────────────────────────────
// 견적서의 사양(계약 readSmartsmtPcbSpec — header.user_edits.pcb_spec_inputs, 없으면 PCB 블록의 price_inputs, 크기는 header.pcb_spec)은 거버 앱의
// 상태 키다 — 프로젝트 저장 키로 이름을 바꾼다(거버 toProjectPayload 의 SPEC_KEY_MAP 과 같은 표). 값은 사람이 읽는 글자 그대로 둔다:
// 이 사양으로 가격을 내지 않는다(협력사가 읽는다). 담당자가 고친 사양을 되돌려 줄 때의 반대 표는 smartsmt-pcb-spec.ts 에 있다 — 함께 바꾼다.

const SPEC_KEY_RENAMES: Readonly<Record<string, string>> = {
  kindpcb: 'kindPcb',
  goldfingers: 'goldFingers',
  edgerail: 'edgeRail',
  mixTrace: 'minTraceSpacing',
  frame: 'framework',
  gusset: 'stiffener',
  sizeExtra: 'sizeCustom',
  impedence: 'impedance',
  electrop: 'electroPolish',
  stDirection: 'stencilSide',
};
/** 따로 옮기는 칸(수량 · 종류 · 크기 · 패턴 간격) — 그대로 싣지 않는다. */
const SPEC_KEYS_HANDLED = new Set(['qty', 'currentKind', 'currentOrderType', 'thickness', 'copper', 'traceSpace', 'maxWidth', 'maxHeight', 'minHole']);

export interface SmtPartSpec {
  category: string;
  orderCategory: 'sample' | 'mass';
  qty: number;
  spec: Record<string, string>;
}

const pcbBlockOf = (envelope: JsonRecord): JsonRecord => {
  const blocks: unknown = asRecord(asRecord(envelope.quote).integrated).blocks;
  const list: unknown[] = Array.isArray(blocks) ? blocks : [];
  return asRecord(list.find((block) => asRecord(block).block === 'PCB'));
};
const orderCategoryOf = (header: JsonRecord, spec: JsonRecord): 'sample' | 'mass' =>
  (asText(spec.currentOrderType) ?? asText(asRecord(header.quantities).order_type) ?? asText(header.strategy) ?? '').toLowerCase() === 'mass'
    ? 'mass'
    : 'sample';

/** PCB 파트의 프로젝트 사양. 사양 칸이 없는 견적서(옛 판)도 수량 · 크기는 채운다. */
export function smtPcbSpecOf(envelope: JsonRecord, fallbackQty: number | null): SmtPartSpec {
  const header = asRecord(envelope.header);
  const block = pcbBlockOf(envelope);
  const detail = asRecord(block.detail);
  const source = readSmartsmtPcbSpec(envelope).spec;

  const spec: Record<string, string> = {};
  const width = asNumber(source.maxWidth) ?? asNumber(detail.width_mm);
  const height = asNumber(source.maxHeight) ?? asNumber(detail.height_mm);
  if (width !== null) spec.width = width.toFixed(3);
  if (height !== null) spec.length = height.toFixed(3);
  const thickness = asText(source.pcbThickness) ?? asText(source.thickness);
  if (thickness !== null) spec.pcbThickness = thickness;
  // 패턴 폭/간격은 mm 로 온다 — mil 로 딱 떨어지면 프로젝트의 표기("6/6mil")로.
  const trace = asNumber(source.traceSpace);
  if (trace !== null && trace > 0) {
    const mil = trace / 0.0254;
    const rounded = Math.round(mil);
    spec.minTraceSpacing = Math.abs(mil - rounded) < 0.05 ? `${String(rounded)}/${String(rounded)}mil` : `${String(trace)}mm`;
  }
  const hole = source.minHole;
  if (typeof hole === 'number') spec.minHole = `${String(hole)}mm`;
  else if (asText(hole) !== null) spec.minHole = asText(hole) ?? '';
  for (const [key, value] of Object.entries(source)) {
    if (SPEC_KEYS_HANDLED.has(key) || key === 'pcbThickness') continue;
    const text = asText(value);
    if (text !== null) spec[SPEC_KEY_RENAMES[key] ?? key] = text;
  }

  const board = smartsmtBoardKind(envelope);
  if (board === 'flexible') {
    // SmartSMT 는 FPCB 에도 일반 PCB 의 기본값(FR-4 · TG130-140 · 1.6mm …)을 보낸다(12-30 실측). 종류와 재질은 FPCB 의 것으로 바꾼다(우리 FPCB 의
    // 재질은 POLYAMIDE 하나다). 두께 · 표면처리 · 색상은 받은 대로 둔다 — 고객에게 물어야 안다(진행 건의 화면이 알린다, §34).
    if (/^(?:fr-?4)?$/i.test(spec.kindPcb ?? '')) spec.kindPcb = 'FPCB';
    if (/^(?:tg.*)?$/i.test(spec.material ?? '')) spec.material = 'POLYAMIDE';
  }
  const quantities = asRecord(header.quantities);
  const qty = asNumber(block.source_qty) ?? asNumber(source.qty) ?? asNumber(quantities.price_set_qty) ?? asNumber(quantities.total_set_qty) ?? fallbackQty;
  return {
    category: board === 'stencil' ? 'standard' : board,
    orderCategory: orderCategoryOf(header, source),
    qty: qty !== null && qty >= 1 ? Math.round(qty) : 1,
    spec,
  };
}

/**
 * 메탈마스크의 기본 제작 사양(§19) — 견적서에는 조립 면과 세트 수뿐이라 나머지는 자사 주문에서 가장 흔한 값으로 채운다
 * (2025~2026년 메탈마스크 주문의 최빈값: Non Framework · 300 x 400 mm · 0.12mm). 값은 거버 앱의 선택지 값이다(web lib/pcb-spec.ts metalMask).
 */
const STENCIL_DEFAULT_SPEC: Readonly<Record<string, string>> = { framework: 'nonFramework', size: '300x400', stThickness: '0.12' };
/** 조립 면(header.assembly_sides) → 스텐실 면. 단면은 어느 면인지 견적서에 없다 — TOP 으로 두고 담당자가 본다. */
const STENCIL_SIDES: Readonly<Record<string, string>> = { SINGLE: 'Top Side', DOUBLE: 'Both Side' };

/** 메탈마스크 파트의 프로젝트 사양 — 기본 제작 사양 + 조립 면, 수량은 세트 수(양면이면 TOP · BOT 각 한 장이라 2). */
export function smtStencilSpecOf(envelope: JsonRecord): SmtPartSpec {
  const header = asRecord(envelope.header);
  const side = STENCIL_SIDES[(asText(header.assembly_sides) ?? '').toUpperCase()];
  const sets = asNumber(header.metal_mask_sets);
  return {
    category: 'metalMask',
    orderCategory: orderCategoryOf(header, {}),
    qty: sets !== null && sets >= 1 ? Math.round(sets) : 1,
    spec: { ...STENCIL_DEFAULT_SPEC, ...(side === undefined ? {} : { stencilSide: side }) },
  };
}

/** PCB 진행 건을 자동으로 만들지 않고 담당자에게 맡기는 까닭(계약 SMT_PART_HOLD_LABELS). 없으면 null. */
const pcbHoldOf = (envelope: JsonRecord): string | null => (smartsmtBoardKind(envelope) === 'stencil' ? 'STENCIL_BOARD' : null);

/** 고객이 가진 메탈마스크를 다시 쓰는 의뢰인가 — 협력사에 시킬 일이 없어 Case 를 자동으로 만들지 않는다(단추로는 만들 수 있다). */
const reusesStencil = (envelope: JsonRecord): boolean => asRecord(envelope.header).metal_mask_supply === 'REUSE';

// ── 파트의 지금 — 만들 수 있는가 · 진행 한 줄 ─────────────────────────────────────────────

const ORDER_SELECT = {
  id: true,
  orderId: true,
  title: true,
  ctId: true,
  orderedQuoteId: true,
  latestQuoteId: true,
  parts: true,
} satisfies Prisma.SpSmtOrderSelect;
type PartsOrder = Prisma.SpSmtOrderGetPayload<{ select: typeof ORDER_SELECT }>;

const PCB_PO_STATUS_TEXT: Readonly<Record<string, string>> = {
  issued: '발주됨',
  eq_requested: '확인 요청',
  eq_done: '확인 완료',
  producing: '생산 중',
  produced: '생산 완료',
};
const PCB_PO_STATUS_RANK = ['issued', 'eq_requested', 'eq_done', 'producing', 'produced'];

/** PCB Case 의 진행 한 줄. 스펙이 지워졌으면 null(파트가 없는 것으로 본다). */
async function specPartSummary(specId: bigint): Promise<string | null> {
  const spec = await prisma.spOrderSpec.findUnique({ where: { id: specId }, select: { status: true } });
  if (spec?.status !== 'active') return null;
  const [rfqs, pos] = await Promise.all([
    prisma.spPcbRfq.count({ where: { specId } }),
    prisma.spPcbPo.findMany({ where: { specId, parentPartnerId: 0n }, select: { status: true } }),
  ]);
  if (pos.length === 0) return `협력사 견적 ${String(rfqs)}건 · 발주 전`;
  // 발주가 여럿이면(회차) 가장 덜 간 것을 말한다 — 조립은 가장 느린 것을 기다린다.
  const slowest = pos.map((po) => po.status).sort((a, b) => PCB_PO_STATUS_RANK.indexOf(a) - PCB_PO_STATUS_RANK.indexOf(b))[0] ?? '';
  return `협력사 견적 ${String(rfqs)}건 · 발주 ${String(pos.length)}건 (${PCB_PO_STATUS_TEXT[slowest] ?? slowest})`;
}

/** 부품 Case 의 진행 한 줄. 견적이 지워졌거나 취소됐으면 null. */
async function bomPartSummary(quoteId: bigint): Promise<string | null> {
  const quote = await prisma.spBomQuote.findUnique({ where: { id: quoteId }, select: { status: true } });
  if (quote === null || quote.status === 'canceled') return null;
  const [rfqs, pos] = await Promise.all([
    prisma.spBomRfq.count({ where: { quoteId } }),
    prisma.spBomPo.count({ where: { quoteId } }),
  ]);
  return pos === 0 ? `협력사 견적 ${String(rfqs)}건 · 발주 전` : `협력사 견적 ${String(rfqs)}건 · 발주 ${String(pos)}건`;
}

interface PartSource {
  quoteRowId: bigint | null;
  /** 실제로 주문된 의뢰인가 — 장바구니에 담기만 했거나 취소한 의뢰는 아니다. */
  ordered: boolean;
  requested: ReadonlySet<SmtPartKind>;
  quantity: number | null;
  /** 보관한 제조 파일(가장 최근 것). */
  gerber: { pathToken: string; name: string } | null;
  /** 견적서가 가리키는 서비스 계정의 BOM 견적 번호. */
  bomQuoteId: bigint | null;
  envelope: JsonRecord;
  /** 그 견적의 행(내용 견주기에 쓴다). */
  quote: PartQuoteRow | null;
}

/** 파트를 만들 재료 — 주문한 견적(없으면 마지막 견적)의 공정 · 견적서, 보관한 제조 파일, 견적서가 가리키는 BOM 견적. */
async function loadPartSource(order: PartsOrder): Promise<PartSource> {
  const { ordered, quoteRowId } = smtCurrentQuoteOf(order, await smtShopLinkOf(order));
  const quote =
    quoteRowId === null
      ? null
      : await prisma.spSmtQuote.findUnique({ where: { id: quoteRowId }, select: { ...SMT_SUPPLY_SELECT, quantity: true, envelope: true, files: true } });
  const envelope = quote === null ? {} : parseEnvelope(quote.envelope);
  // 공정 목록이 없는 견적서는 전부 시킨 것으로 본다(견적서의 규칙 — smt-stencil.ts 와 같다).
  // 고객이 통째로 보내는 메탈마스크 · 부품은 시킨 것이 아니다 — Case 를 만들지 않고 사급으로 받는다(§25).
  const requested = new Set<SmtPartKind>(requestedSmtKinds(orderedSmtProcesses(quote)));

  // 제조 파일 — 가져온(pull) 견적에는 파일이 없다. 같은 의뢰에서 파일을 가진 가장 최근 견적의 것을 쓴다.
  const quotes = await prisma.spSmtQuote.findMany({ where: { orderRefId: order.id }, select: { id: true } });
  const file = await prisma.spFile.findFirst({
    where: { refType: SMARTSMT_FILE_REF_TYPE, refId: { in: quotes.map((row) => row.id) }, slot: GERBER_PART },
    orderBy: { id: 'desc' },
    select: { pathToken: true, originFileName: true },
  });

  let bomQuoteId: bigint | null = null;
  const ref = readSmtPartsRef(envelope);
  if (ref !== null && /^\d{1,18}$/.test(ref.quoteRef)) {
    const bom = await prisma.spBomQuote.findUnique({ where: { id: BigInt(ref.quoteRef) }, select: { id: true, mbId: true } });
    // 서비스 계정의 견적만 잇는다 — 다른 환경의 번호가 이 환경의 고객 견적과 겹칠 수 있다(§12.17 과 같은 규칙).
    if (bom !== null && isServiceMbId(bom.mbId)) bomQuoteId = bom.id;
  }
  return {
    quoteRowId,
    ordered,
    requested,
    // 세트 수 칸이 빈 채로 저장된 견적(12-24 이전에 받은 것)은 견적서에서 다시 읽는다.
    quantity: quote === null ? null : (quote.quantity ?? smartsmtQuoteSets(envelope)),
    gerber: file === null ? null : { pathToken: file.pathToken, name: file.originFileName },
    bomQuoteId,
    envelope,
    quote: quote === null ? null : { envelope: quote.envelope, files: quote.files, quantity: quote.quantity },
  };
}

/** 살아 있는 파트만 — 그 트랙에서 Case 를 지웠으면(스펙 삭제 · 견적 취소) 파트가 없는 것으로 본다. */
async function livePartSummaries(order: PartsOrder): Promise<Map<SmtPartKind, { refId: bigint; summary: string; received: boolean }>> {
  const out = new Map<SmtPartKind, { refId: bigint; summary: string; received: boolean }>();
  for (const part of order.parts) {
    const kind = SMT_PART_KINDS.find((value) => value === part.kind);
    if (kind === undefined) continue;
    const summary = kind === 'parts' ? await bomPartSummary(part.refId) : await specPartSummary(part.refId);
    if (summary === null) continue;
    // 입고 확인 — 조립을 여는 신호(§13.7). 그 트랙이 하던 입고 확인을 그대로 읽는다.
    const received = (kind === 'parts' ? await bomMaterial(part.refId) : await specMaterial(part.refId))?.received === true;
    out.set(kind, { refId: part.refId, summary: received ? `${summary} · 입고 완료` : summary, received });
  }
  return out;
}

/** 그 파트를 만들 수 없는 이유 — 시키지 않은 공정이거나 재료(제조 파일 · BOM 견적)가 없다. 결제는 묻지 않는다(§13.8). */
const partBlockOf = (kind: SmtPartKind, source: PartSource): SmtPartBlockReason | null => {
  if (!source.requested.has(kind)) return 'NOT_REQUESTED';
  if (kind === 'parts') return source.bomQuoteId === null ? 'NO_BOM_QUOTE' : null;
  return source.gerber === null ? 'NO_GERBER' : null;
};

async function buildPartViews(order: PartsOrder, source: PartSource): Promise<AdminSmtPartType[]> {
  // Case 의 모습을 먼저 적는다 — 아래의 판정 뒤에 누가 손대면 다시 만들 때 걸린다(§31.4).
  const stamps = new Map(await Promise.all(order.parts.map(async (part) => [part.kind, await caseStampOf(prisma, part.kind, part.refId)] as const)));
  const live = await livePartSummaries(order);
  const stale = await stalePartKinds(order, source, live);
  // Case 없이 입고 확인 · 받지 않음으로 적은 메탈마스크 · PCB — 협력사에 시킬 일이 없다(§19 · §34.4).
  const settled = new Set<SmtPartKind>();
  for (const kind of ['pcb', 'stencil'] as const) {
    if (!live.has(kind) && source.requested.has(kind) && (await isSmtInHouseSettled(order.id, kind))) settled.add(kind);
  }
  // 고른 부품이 옛 수량 때의 것인가(§31.3) — 새 견적과 다르면 그것부터 맞춘다. 주문된 의뢰는 묻지 않는다.
  const partsCase = live.get('parts');
  const oldParts =
    partsCase === undefined || source.ordered || stale.has('parts') || !source.requested.has('parts') ? null : await loadSmtOldParts(source.envelope, partsCase.refId);
  return SMT_PART_KINDS.map((kind) => {
    const made = live.get(kind);
    const blockReason = made === undefined ? (partBlockOf(kind, source) ?? (settled.has(kind) ? 'SETTLED' : null)) : null;
    return {
      kind,
      requested: source.requested.has(kind),
      refId: made === undefined ? null : Number(made.refId),
      quoteRowId: source.quoteRowId === null ? null : Number(source.quoteRowId),
      creatable: made === undefined && blockReason === null,
      blockReason,
      summary: made?.summary ?? null,
      received: made?.received ?? false,
      stale: stale.has(kind),
      changedParts: stale.get(kind) ?? null,
      oldParts: kind === 'parts' ? oldParts : null,
      holdReason: kind === 'pcb' && source.requested.has('pcb') ? pcbHoldOf(source.envelope) : null,
      stamp: made === undefined ? null : (stamps.get(kind) ?? null),
    };
  });
}

// ── 새 견적이 오면 — 파트의 내용이 바뀌었는가 (§13.8) ──────────────────────────────────────
// 주문 전에는 SmartSMT 가 같은 의뢰의 견적을 다시 보낼 수 있다. 파트는 자기를 만든 견적(quoteRefId)을 기억한다 —
// 그 견적과 지금 견적의 "그 파트가 쓰는 내용"(PCB = 제작 규격 · 사양 · 수량 · 제조 파일, 메탈마스크 = 조립 면 · 세트 수 · 제조 파일,
// 부품 = 가리키는 BOM 견적 · 부품 줄의 자리 · 수량 · 고른 부품, lib/smartsmt-part-changes.ts)을 견준다. 금액 · 재고처럼 흔들리는 값은 보지 않는다.

interface PartContent {
  body: string;
  /** 제조 파일의 해시 — 가져온(pull) 견적에는 파일이 없다(null = 견주지 않는다). */
  sha: string | null;
}
interface PartQuoteRow {
  envelope: string;
  files: Prisma.JsonValue | null;
  quantity: number | null;
}

const gerberShaOf = (files: Prisma.JsonValue | null): string | null => {
  const list: unknown[] = Array.isArray(files) ? files : [];
  const entry = asRecord(list.find((file) => asRecord(file).part === GERBER_PART));
  return asText(entry.sha256);
};

function specContentOf(kind: 'pcb' | 'stencil', quote: PartQuoteRow): PartContent {
  const envelope = parseEnvelope(quote.envelope);
  const spec = kind === 'stencil' ? smtStencilSpecOf(envelope) : { ...smtPcbSpecOf(envelope, quote.quantity), board: smartsmtBoardKind(envelope) };
  return { body: stableJson(spec), sha: gerberShaOf(quote.files) };
}

const sameContent = (a: PartContent, b: PartContent): boolean =>
  a.body === b.body && (a.sha === null || b.sha === null || a.sha === b.sha);

/** 부품 진행 건의 세트 수가 견적과 다른가(§29) — 부품 줄이 같아도 세트 수만 바뀌어 올 수 있어, 진행 건의 값을 직접 견준다. 주문된 의뢰는 묻지 않는다. */
async function hasSetMismatch(source: PartSource, live: ReadonlyMap<SmtPartKind, { refId: bigint }>): Promise<boolean> {
  const part = live.get('parts');
  if (part === undefined || source.ordered || !source.requested.has('parts')) return false;
  const bom = await prisma.spBomQuote.findUnique({ where: { id: part.refId }, select: { setQty: true, spareQty: true } });
  return bom !== null && smtBomSetMismatch(bom, source.quantity) !== null;
}

/**
 * 부품 진행 건의 자리(REF)가 견적서와 다른가(§29.6) — 다르면 그 진행 건의 값을 고객의 줄에 이을 수 없어 확정하지 못한다. 견적서의 부품 줄이 아니라
 * 진행 건의 행과 직접 견준다. 주문된 의뢰는 묻지 않는다.
 */
async function hasRefMismatch(source: PartSource, live: ReadonlyMap<SmtPartKind, { refId: bigint }>): Promise<boolean> {
  const part = live.get('parts');
  if (part === undefined || source.ordered || !source.requested.has('parts')) return false;
  const lineRefs = smtPartLineRefs(source.envelope);
  if (lineRefs.size === 0) return false;
  return smtPartRefsDiffer(lineRefs, await prisma.spBomQuoteItem.findMany({ where: { quoteId: part.refId }, select: { rowIdx: true, sourceRow: true } }));
}

/** 살아 있는 파트 가운데 지금 견적과 내용이 달라진 것 — 그 파트를 만든 견적과 견준다. 값은 부품만 바뀐 줄(§34)이고, 그 밖에는 null 이다. */
async function stalePartKinds(
  order: PartsOrder,
  source: PartSource,
  live: ReadonlyMap<SmtPartKind, { refId: bigint }>,
): Promise<Map<SmtPartKind, AdminSmtChangedPartType[] | null>> {
  const out = new Map<SmtPartKind, AdminSmtChangedPartType[] | null>();
  if (source.quoteRowId === null || source.quote === null) return out;
  if ((await hasSetMismatch(source, live)) || (await hasRefMismatch(source, live))) out.set('parts', null);
  const behind = order.parts.filter(
    (part) => part.quoteRefId !== null && part.quoteRefId !== source.quoteRowId && SMT_PART_KINDS.some((kind) => kind === part.kind && live.has(kind)),
  );
  if (behind.length === 0) return out;
  const made = await prisma.spSmtQuote.findMany({
    where: { id: { in: behind.flatMap((part) => (part.quoteRefId === null ? [] : [part.quoteRefId])) } },
    select: { id: true, envelope: true, files: true, quantity: true },
  });
  for (const part of behind) {
    const kind = SMT_PART_KINDS.find((value) => value === part.kind);
    const before = made.find((row) => row.id === part.quoteRefId);
    // 그 견적이 지워졌으면(이력 정리) 견줄 수 없다 — 달라졌다고 보지 않는다.
    if (kind === undefined || before === undefined || out.has(kind)) continue;
    if (kind === 'parts') {
      const diff = await loadSmtPartsDiff(part.refId, parseEnvelope(before.envelope), source.envelope);
      if (diff !== null) out.set(kind, diff.changed);
    } else if (!sameContent(specContentOf(kind, before), specContentOf(kind, source.quote))) out.set(kind, null);
  }
  return out;
}

/** 손대지 않은 Case 인가 — 협력사 견적 · 확정가 · 발주가 하나도 없다. 새 견적이 오면 이런 Case 는 조용히 다시 만든다. */
async function isUntouchedPart(kind: SmtPartKind, refId: bigint): Promise<boolean> {
  if (kind === 'parts') {
    const [quote, ...traces] = await Promise.all([
      prisma.spBomQuote.findUnique({ where: { id: refId }, select: { status: true } }),
      prisma.spBomRfq.count({ where: { quoteId: refId } }),
      prisma.spBomPo.count({ where: { quoteId: refId } }),
      // 담당자는 [검토 시작] 전에도 부품을 바꾸거나 줄을 확인할 수 있다 — 복제할 때는 옮기지 않는 기록이라 하나라도 있으면 손댄 것이다(§34).
      prisma.spBomQuoteSelectionEvent.count({ where: { quoteId: refId } }),
      prisma.spBomQuoteItemReview.count({ where: { quoteId: refId } }),
    ]);
    // [검토 시작]을 누르기 전(요청) — 그 뒤는 담당자가 손댄 것으로 본다.
    return quote?.status === 'requested' && traces.every((count) => count === 0);
  }
  const [spec, rfqs, pos] = await Promise.all([
    prisma.spOrderSpec.findUnique({ where: { id: refId }, select: { quoteStatus: true, finalPrice: true } }),
    prisma.spPcbRfq.count({ where: { specId: refId } }),
    prisma.spPcbPo.count({ where: { specId: refId } }),
  ]);
  return spec?.quoteStatus === 'rfq' && spec.finalPrice === null && rfqs === 0 && pos === 0;
}

/** 의뢰의 이행 파트 — 관리자 상세가 보인다. 의뢰가 없으면 빈 목록. */
export async function loadSmtParts(orderRowId: bigint): Promise<AdminSmtPartType[]> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return [];
  return buildPartViews(order, await loadPartSource(order));
}

// ── 파트 만들기 ───────────────────────────────────────────────────────────────────────

export type SmtPartCreateError = SmtPartBlockReason | 'NOT_FOUND' | 'FILE_COPY_FAILED';
export type SmtPartCreateResult = { ok: true; part: AdminSmtPartType } | { ok: false; error: SmtPartCreateError };

const provenance = (order: PartsOrder, kind: SmtPartKind): string =>
  `SMT 의뢰 ${order.orderId} 의 ${SMT_PART_KIND_LABELS[kind]} 파트입니다. 고객 판매가는 SMT 확정 견적서에 있습니다 — 이 진행 건에서는 협력사 원가(견적 · 발주)만 다룹니다. 결제 · 취소는 SMT 주문을 따릅니다.`;
/**
 * 메탈마스크 Case 의 요청사항 — 협력사 화면에도 보이는 글이라 작업에 필요한 말만 적는다(어느 SMT 의뢰의 것인지는 관리자 Case 의 안내가 말한다).
 */
const stencilMessage = (part: SmtPartSpec): string =>
  `SMT 조립용 메탈마스크입니다 — 제작 사양과 제조 파일(거버)을 확인해 주세요.${
    part.spec.stencilSide === 'Both Side' && part.qty > 1 ? ` 양면 조립이라 TOP · BOT 이 모두 필요합니다(합계 ${String(part.qty)}장).` : ''
  }`;
const partTitle = (order: PartsOrder, gerberName: string | null, mark = 'SMT'): string =>
  `[${mark}] ${smtOrderTitle(order.title, gerberName === null ? null : [{ part: GERBER_PART, name: gerberName }], order.orderId)}`;

/** PCB · 메탈마스크 — PCB 프로젝트(견적 대기)를 만들고 제조 파일의 사본을 붙인다. 만든 스펙 번호를 준다. */
async function createSpecPart(order: PartsOrder, kind: 'pcb' | 'stencil', source: PartSource, log: FastifyBaseLogger): Promise<bigint | null> {
  if (source.gerber === null) return null;
  // 파일은 사본을 만든다 — 같은 파일을 가리키면 한쪽(의뢰 · Case)을 지울 때 다른 쪽의 파일까지 사라진다.
  let uploaded;
  try {
    const original = await downloadFromFileServer(source.gerber.pathToken);
    if (original === null) return null;
    [uploaded] = await uploadToFileServer(
      [{ buffer: original.buffer, filename: source.gerber.name, mimetype: original.contentType }],
      GERBER_FILE_SERVICE_TYPE,
    );
  } catch (err) {
    log.error({ err, orderId: order.orderId }, 'smartsmt: 파트의 제조 파일 사본을 만들지 못했습니다');
    return null;
  }
  if (uploaded === undefined) return null;

  const part = kind === 'stencil' ? smtStencilSpecOf(source.envelope) : smtPcbSpecOf(source.envelope, source.quantity);
  const specJson: Prisma.InputJsonValue = part.spec;
  const now = new Date();
  const file = uploaded;
  try {
    return await prisma.$transaction(async (tx) => {
      const quote = await tx.spQuote.create({
        data: {
          category: part.category,
          orderCategory: part.orderCategory,
          qty: part.qty,
          specJson,
          specHash: createHash('sha256').update(JSON.stringify(part.spec)).digest('hex'),
          autoPrice: null, // 자동 견적가를 내지 않는다 — 판매가는 SMT 확정 견적서에 있다
          priceVersion: PART_PRICE_VERSION,
          expiresAt: new Date(now.getTime() + PART_QUOTE_TTL_MS),
        },
      });
      const spec = await tx.spOrderSpec.create({
        data: {
          mbId: null, // 고객 견적관리에 보이지 않게 — 고객이 따로 주문할 수 있으면 안 된다
          quoteId: quote.id,
          projectName: clampPcbProjectName(partTitle(order, source.gerber?.name ?? null, kind === 'stencil' ? 'SMT 메탈마스크' : 'SMT')),
          category: part.category,
          orderCategory: part.orderCategory,
          qty: part.qty,
          message: kind === 'stencil' ? stencilMessage(part) : provenance(order, kind),
          specJson,
          quoteStatus: 'rfq',
        },
      });
      await tx.spFile.create({
        data: {
          refType: 'sp_order_spec',
          refId: spec.id,
          uploadFileName: file.uploadFileName.slice(0, 255),
          originFileName: file.originFileName.slice(0, 255),
          pathToken: file.pathToken,
          size: BigInt(file.size),
          writeDate: now,
          fileType: 'gerber',
        },
      });
      return spec.id;
    });
  } catch (err) {
    await deleteFromFileServer(file.pathToken).catch(() => undefined);
    throw err;
  }
}

const jsonOrDbNull = (value: Prisma.JsonValue | null): Prisma.InputJsonValue | typeof Prisma.DbNull =>
  value ?? Prisma.DbNull;

/** 비어 있으면 안 되는 Json 칸 — 읽은 값이 JSON null 이면 JSON null 로 쓴다. */
const jsonOrJsonNull = (value: Prisma.JsonValue): Prisma.InputJsonValue | typeof Prisma.JsonNull =>
  value ?? Prisma.JsonNull;

/** 분석 행 한 묶음의 줄 수 — payload 가 커서 나눠 넣는다(lib/bom-analysis.ts 와 같은 생각). */
const ANALYSIS_COPY_BATCH_SIZE = 50;

type BomQuoteSheetRow = Prisma.SpBomQuoteSheetGetPayload<Record<string, never>>;
type BomAnalysisComponentRow = Prisma.SpBomAnalysisComponentGetPayload<Record<string, never>>;

/**
 * 원본의 견적 시트와 활성 분석(분석 시트 · 분석 행)을 복제본으로 옮기고, 복제본의 활성 분석으로 삼는다.
 * 공급사 최신 시세 조회(Case 의 「공급사 비교·선정」)는 견적 자신의 활성 분석을 엔진에 넘겨야 시작된다 —
 * 이것이 없으면 autoEnrichQuote 가 바로 null 을 주어 세 공급사가 모두 '미실행'으로 남는다(§13.15).
 * 원본 분석 행 번호 → 복제본 분석 행 번호를 준다(견적 줄의 추출 근거를 복제본 것으로 잇는다). 원본에 분석이 없으면 빈 Map.
 */
async function copyBomAnalysis(
  tx: Prisma.TransactionClient,
  original: { activeAnalysisRunId: bigint | null; sheets: readonly BomQuoteSheetRow[] },
  cloneQuoteId: bigint,
): Promise<Map<bigint, bigint>> {
  // 시트의 고름도 그대로 옮긴다 — 옮긴 줄은 고른 시트 · 수동 줄뿐이라 줄 거르기(filterActiveQuoteItems)는 달라지지 않는다.
  if (original.sheets.length > 0) {
    await tx.spBomQuoteSheet.createMany({
      data: original.sheets.map((sheet) => ({
        quoteId: cloneQuoteId,
        sheetIndex: sheet.sheetIndex,
        sheetName: sheet.sheetName,
        status: sheet.status,
        componentCount: sheet.componentCount,
        selected: sheet.selected,
        failureReason: sheet.failureReason,
        warnings: jsonOrDbNull(sheet.warnings),
      })),
    });
  }
  const componentIds = new Map<bigint, bigint>();
  if (original.activeAnalysisRunId === null) return componentIds;
  const run = await tx.spBomAnalysisRun.findUnique({
    where: { id: original.activeAnalysisRunId },
    include: { sheets: { orderBy: { sheetIndex: 'asc' } } },
  });
  if (run === null) return componentIds;
  const made = await tx.spBomAnalysisRun.create({
    data: {
      quoteId: cloneQuoteId,
      // 엔진 잡은 원본의 것이다 — 복제본은 영속 분석만 쓴다.
      engineJobId: null,
      engine: run.engine,
      schemaVersion: run.schemaVersion,
      parserVersion: run.parserVersion,
      sourceFile: run.sourceFile,
      engineModel: run.engineModel,
      promptVersion: run.promptVersion,
      status: run.status,
      summary: jsonOrJsonNull(run.summary),
      headers: jsonOrJsonNull(run.headers),
      failures: jsonOrJsonNull(run.failures),
      completedAt: run.completedAt,
    },
    select: { id: true },
  });
  if (run.sheets.length > 0) {
    await tx.spBomAnalysisSheet.createMany({
      data: run.sheets.map((sheet) => ({
        analysisRunId: made.id,
        sheetIndex: sheet.sheetIndex,
        sheetName: sheet.sheetName,
        status: sheet.status,
        componentCount: sheet.componentCount,
        columnCount: sheet.columnCount,
        failureReason: sheet.failureReason,
        payload: jsonOrJsonNull(sheet.payload),
      })),
    });
  }
  const madeSheets = await tx.spBomAnalysisSheet.findMany({
    where: { analysisRunId: made.id },
    select: { id: true, sheetIndex: true },
  });
  const madeSheetIdOf = new Map(madeSheets.map((sheet) => [sheet.sheetIndex, sheet.id] as const));
  const sheetIndexOf = new Map(run.sheets.map((sheet) => [sheet.id, sheet.sheetIndex] as const));
  // 원본 분석 행 번호 → 엔진 부품 id. 엔진 부품 id 는 한 분석 안에서 하나뿐이라 복제본 행을 이것으로 되찾는다.
  const engineIdOf = new Map<bigint, string>();
  let cursor: bigint | null = null;
  for (;;) {
    const batch: BomAnalysisComponentRow[] = await tx.spBomAnalysisComponent.findMany({
      where: { analysisRunId: run.id },
      orderBy: { id: 'asc' },
      take: ANALYSIS_COPY_BATCH_SIZE,
      ...(cursor === null ? {} : { cursor: { id: cursor }, skip: 1 }),
    });
    const last = batch.at(-1);
    if (last === undefined) break;
    cursor = last.id;
    const data = batch.flatMap((component) => {
      const sheetIndex = sheetIndexOf.get(component.analysisSheetId);
      const analysisSheetId = sheetIndex === undefined ? undefined : madeSheetIdOf.get(sheetIndex);
      if (analysisSheetId === undefined) return [];
      engineIdOf.set(component.id, component.engineComponentId);
      return [{
        analysisRunId: made.id,
        analysisSheetId,
        engineComponentId: component.engineComponentId,
        sourceRows: jsonOrJsonNull(component.sourceRows),
        referenceDesignators: jsonOrJsonNull(component.referenceDesignators),
        partNumber: component.partNumber,
        manufacturer: component.manufacturer,
        componentType: component.componentType,
        description: component.description,
        quantity: component.quantity,
        packageCode: component.packageCode,
        reviewStatus: component.reviewStatus,
        confidence: component.confidence,
        searchText: component.searchText,
        payload: jsonOrJsonNull(component.payload),
      }];
    });
    if (data.length > 0) await tx.spBomAnalysisComponent.createMany({ data });
  }
  const madeComponents = await tx.spBomAnalysisComponent.findMany({
    where: { analysisRunId: made.id },
    select: { id: true, engineComponentId: true },
  });
  const madeIdOf = new Map(madeComponents.map((component) => [component.engineComponentId, component.id] as const));
  for (const [originalId, engineId] of engineIdOf) {
    const madeId = madeIdOf.get(engineId);
    if (madeId !== undefined) componentIds.set(originalId, madeId);
  }
  await tx.spBomQuote.update({ where: { id: cloneQuoteId }, data: { activeAnalysisRunId: made.id } });
  return componentIds;
}

/** 후보 한 묶음의 줄 수 — payload 가 커서 한 INSERT 로 보내면 max_allowed_packet 을 넘는다(lib/bom-quote.ts 와 같은 값). */
const CANDIDATE_COPY_BATCH_SIZE = 20;

/**
 * 원본 줄의 후보(다른 공급 조건)를 복제본의 줄로 옮긴다 — 그 Case 의 후보 서랍에서 관리자가 다른 후보로 바꿀 수 있게(§13.12).
 * createMany 는 넣은 순서대로 번호를 준다 — 줄 수와 줄의 자리(rowIdx · 시트 · MPN)가 맞는 것을 확인하고 짝짓는다.
 * 어긋나면 옮기지 않는다(줄은 그대로다 — 후보 없이도 협력사 견적 · 발주는 된다). 옮긴 후보 수를 준다.
 */
async function copyBomCandidates(
  tx: Prisma.TransactionClient,
  originalQuoteId: bigint,
  cloneQuoteId: bigint,
  rows: readonly { id: bigint; rowIdx: number; sourceSheetIndex: number | null; mpn: string | null }[],
): Promise<number> {
  const created = await tx.spBomQuoteItem.findMany({
    where: { quoteId: cloneQuoteId },
    orderBy: { id: 'asc' },
    select: { id: true, rowIdx: true, sourceSheetIndex: true, mpn: true },
  });
  const idMap = new Map<bigint, bigint>();
  for (const [index, row] of rows.entries()) {
    const made = created[index];
    if (created.length !== rows.length || made === undefined) return 0;
    if (made.rowIdx !== row.rowIdx || made.sourceSheetIndex !== row.sourceSheetIndex || made.mpn !== row.mpn) return 0;
    idMap.set(row.id, made.id);
  }
  let copied = 0;
  let cursor: bigint | null = null;
  for (;;) {
    const batch: Awaited<ReturnType<typeof tx.spBomQuoteCandidate.findMany>> = await tx.spBomQuoteCandidate.findMany({
      where: { quoteId: originalQuoteId, quoteItemId: { in: [...idMap.keys()] } },
      orderBy: { id: 'asc' },
      take: CANDIDATE_COPY_BATCH_SIZE,
      ...(cursor === null ? {} : { cursor: { id: cursor }, skip: 1 }),
    });
    const last = batch.at(-1);
    if (last === undefined) return copied;
    cursor = last.id;
    const data = batch.flatMap((candidate) => {
      const quoteItemId = idMap.get(candidate.quoteItemId);
      if (quoteItemId === undefined) return [];
      return [{
        quoteId: cloneQuoteId,
        quoteItemId,
        candidateKey: candidate.candidateKey,
        technicalRank: candidate.technicalRank,
        status: candidate.status,
        selectionMode: candidate.selectionMode,
        safety: candidate.safety,
        autoEligible: candidate.autoEligible,
        mpn: candidate.mpn,
        manufacturerName: candidate.manufacturerName,
        payload: candidate.payload ?? Prisma.JsonNull,
      }];
    });
    if (data.length > 0) await tx.spBomQuoteCandidate.createMany({ data });
    copied += data.length;
  }
}

const decimalOrNull = (value: Prisma.Decimal | null | undefined): number | null => (value === null || value === undefined ? null : Number(value));

/** 진행 건의 메모에 적는 줄 이름 — 줄마다 첫 자리, 다섯 줄까지. */
const lineNamesOf = (lines: readonly QuoteItemRow[]): string => {
  const names = lines.map((row) => {
    const refs = asRecord(row.sourceRow).referenceDesignators;
    return (Array.isArray(refs) ? asText(refs[0]) : null) ?? `${String(row.rowIdx + 1)}번째 줄`;
  });
  return `${names.slice(0, 5).join(' · ')}${names.length > 5 ? ` 외 ${String(names.length - 5)}줄` : ''}`;
};

interface QuoteAlignment {
  rows: readonly QuoteItemRow[];
  /** 견적서의 부품으로 되돌린 줄. */
  restored: readonly QuoteItemRow[];
  /** 견적서의 부품(part)을 후보에서 찾지 못해 원본의 부품으로 남은 줄. */
  missed: readonly { row: QuoteItemRow; part: AdminSmtPickedPartType }[];
  /** 부품이 견적서와 다른 채로 남은 줄의 행 번호 — 찾지 못한 줄과 담당자가 원본에서 바꾼 줄. */
  otherParts: ReadonlySet<number>;
}

/**
 * 원본의 행을 받은 견적서의 부품으로 맞춘다(§34.2). 원본 BOM 은 고객이 견적을 요청한 뒤에도 바꿀 수 있고, 다시 요청하지 않은 변경은 우리가 받은 것이
 * 아니다(12-31 실측: 받고 14분 뒤 C7 이 바뀐 의뢰에서 [다시 만들기]를 누르면 그 변경까지 들어왔다). 견적서와 다른 줄은 그 줄의 후보에서 견적서의 부품을
 * 찾아 되돌린다. 찾지 못한 줄은 원본의 부품으로 두되 담당자가 그 줄을 확인해야 확정된다(missed). **담당자가 SMT 상세에서 원본의 부품을 바꾼 줄**(§12.18)은
 * 담당자가 정한 것이라 되돌리지 않는다. 사지 않는 줄(고객 제공 · 미실장 · 빼 둔 줄)과 부품 칸이 없던 옛 견적서는 견주지 않는다. 구매 조건
 * 없이 온 줄은 고르지 않은 것이라, 원본에도 구매 조건이 없으면 같다 — 품번 칸의 글은 보지 않는다(12-31 실측: 견적마다 십여 줄이 빈 품번으로 온다).
 */
async function alignToQuote(
  original: Parameters<typeof selectQuotedParts>[0],
  rows: readonly QuoteItemRow[],
  lines: ReadonlyMap<number, SmtEnvelopePartLine>,
): Promise<QuoteAlignment> {
  const differs = rows.flatMap((row) => {
    const line = lines.get(row.rowIdx);
    const part = line?.pick ?? null;
    if (!row.included || part === null || line?.supply === 'CUSTOMER' || line?.mount === 'NC' || line?.qty === 0) return [];
    const mine = smtPickOfRow(row);
    return (part.supplier === '' ? mine.supplier === '' : isSameSmtPick(mine, part)) ? [] : [{ row, part }];
  });
  const isStaffPick = ({ row }: { row: QuoteItemRow }): boolean => row.selectionSource === 'admin' || row.selectionSource === 'partner';
  const picked = await selectQuotedParts(original, differs.filter((entry) => !isStaffPick(entry)));
  const left = differs.filter(({ row }) => !picked.has(row.id));
  return {
    rows: rows.map((row) => picked.get(row.id) ?? row),
    restored: differs.flatMap(({ row }) => (picked.has(row.id) ? [row] : [])),
    missed: left.filter((entry) => !isStaffPick(entry)),
    otherParts: new Set(left.map(({ row }) => row.rowIdx)),
  };
}

/** 부품 — 견적서가 가리키는 BOM 견적을 복제한다(견적 줄 · 그 줄의 후보 · 시트 · 활성 분석). 만든 견적 번호를 준다. */
async function cloneBomPart(order: PartsOrder, source: PartSource, log: FastifyBaseLogger): Promise<bigint | null> {
  if (source.bomQuoteId === null) return null;
  // 원본을 읽기 직전의 시각 — 진행 건의 만든 시각으로 남겨, 그 뒤에 원본이 바뀌었는지 가린다(§31.3).
  const readAt = new Date();
  const original = await prisma.spBomQuote.findUnique({
    where: { id: source.bomQuoteId },
    include: { items: { orderBy: { rowIdx: 'asc' } }, sheets: { orderBy: { sheetIndex: 'asc' } } },
  });
  if (original === null) return null;
  const lines = smtEnvelopePartLines(source.envelope);
  const edits = smtEnvelopeLineEdits(source.envelope);
  const usdKrwRate = decimalOrNull(original.usdKrwRateUsed);
  // 세트 수는 견적의 것이다. 고객이 수량을 바꾼 직후의 견적서는 부품 줄이 바꾸기 전 세트 수로 와서(§29) 줄의 수량을 쓰지 않고 다시 센다.
  const sets = source.quantity !== null && source.quantity >= 1 ? source.quantity : null;
  const isMismatched = smartsmtPartsQtyMismatch(source.envelope) !== null;
  const resizeTo = isMismatched ? sets : null;
  // 고른 시트의 줄(과 수동 줄)만 옮긴다. 부품은 견적서의 것으로 맞춘다 — 부품 줄이 다른 세트 수로 계산돼 온 견적만 예외다: SmartSMT 가 새 수량으로 다시
  // 고른 원본이 맞다(§29 · §31.3).
  const sourceRows = filterActiveQuoteItems(original.items, original.sheets);
  const { rows, restored, missed, otherParts }: QuoteAlignment = isMismatched
    ? { rows: sourceRows, restored: [], missed: [], otherParts: new Set() }
    : await alignToQuote(original, sourceRows, lines);
  const missedParts = new Map(missed.map(({ row, part }) => [row.rowIdx, part]));
  // 견적서의 주문 수량은 **견적서의 부품**을 최소 수량 · 배수로 올린 값이다 — 다른 부품으로 남은 줄은 필요한 수에서 다시 센다(최소 5,000개짜리 부품의 수량으로
  // 다른 부품을 5,000개 사지 않게).
  const lineOf = (row: QuoteItemRow): SmtEnvelopePartLine | undefined => {
    const line = lines.get(row.rowIdx);
    return line === undefined || sets === null || !otherParts.has(row.rowIdx) ? line : { ...line, qty: neededQty(smtPerSetQty(row, line, edits), sets, 0) };
  };
  // 견적서의 부품 줄로 행을 맞춘다(§25) — 고객 제공 · NC 는 사지 않고, 주문 수량은 견적서가 고객에게 낸 수량이다.
  const states = rows.map((row) =>
    smtCloneRowState(
      { ...row, lineTotalKrw: decimalOrNull(row.lineTotalKrw) },
      lineOf(row),
      edits,
      usdKrwRate,
      resizeTo,
    ),
  );
  const adjusted = states.filter((state) => state.changed).length;
  // 옛 디지키 대체품 단가를 비운 행(§32). 견적서의 줄에 맞추느라 고친 행과 따로 센다 — 그 단가만 비운 행은 뒤의 것이 아니다.
  const priceDropped = rows.filter((_row, index) => states[index]?.priceDropped === true).map((row) => row.rowIdx);
  const fitted = states.filter((state, index) => {
    const row = rows[index];
    return state.changed && !(state.priceDropped && row?.included === state.included && row.bomQty === state.bomQty && row.orderQty === state.orderQty);
  }).length;
  // 행을 맞췄으면 합계도 다시 센다(운송료 · 관리비는 원본 그대로). 맞춘 것이 없으면 원본 합계 그대로.
  const totals = adjusted === 0 && restored.length === 0
    ? { itemsTotal: original.itemsTotal, finalTotal: original.finalTotal, uncostedCount: original.uncostedCount }
    : computeTotals(states.map((state) => ({ included: state.included, lineTotalKrw: state.lineTotalKrw })), original.shippingFee, original.managementFee);
  const setQty = sets === null ? original.setQty : Math.max(1, sets - original.spareQty);
  const now = new Date();
  const refId = await prisma.$transaction(async (tx) => {
    const quote = await tx.spBomQuote.create({
      data: {
        mbId: SMT_BOM_OWNER_MB_ID,
        title: partTitle(order, null).slice(0, 191),
        sourceKind: original.sourceKind,
        // 고객의 견적 요청처럼 '요청'으로 들어간다(§13.8) — BOM 견적관리에서 하던 대로 [검토 시작] → 협력사 견적 → 확정(회신).
        // 확정한 금액(confirmedTotal)이 SMT 견적의 부품 금액이 된다.
        status: 'requested',
        fileName: original.fileName,
        buildStatus: 'ready',
        procurementMode: original.procurementMode,
        setQty,
        spareQty: original.spareQty,
        itemsTotal: totals.itemsTotal,
        shippingFee: original.shippingFee,
        managementFee: original.managementFee,
        finalTotal: totals.finalTotal,
        usdKrwRateUsed: original.usdKrwRateUsed,
        exchangeRateSnapshot: jsonOrDbNull(original.exchangeRateSnapshot),
        partnerFxRates: jsonOrDbNull(original.partnerFxRates),
        uncostedCount: totals.uncostedCount,
        adminMemo: `${provenance(order, 'parts')} 원본 BOM 견적 #${String(original.id)}(SmartSMT 가 만든 초안)의 복제본 — 줄 · 후보 · 분석을 옮겼습니다.${
          restored.length === 0 ? '' : ` 견적을 받은 뒤 원본에서 바뀐 ${String(restored.length)}줄(${lineNamesOf(restored)})은 견적서의 부품으로 되돌렸습니다.`
        }${
          missed.length === 0 ? '' : ` 원본의 부품이 견적서와 다른 ${String(missed.length)}줄(${lineNamesOf(missed.map(({ row }) => row))})은 견적서의 부품을 후보에서 찾지 못해 원본대로입니다 — 그 줄을 확인해야 회신을 확정할 수 있습니다.`
        }${
          fitted === 0 ? '' : ` 견적서의 부품 줄(고객 제공 · 미실장 · 수량)에 맞춰 ${String(fitted)}행을 고쳤습니다.`
        }${
          priceDropped.length === 0 ? '' : ` 디지키 대체품 ${String(priceDropped.length)}행은 옛 방식으로 받은 단가(달러 한 개 값)라 가격을 비웠습니다 — 후보에서 다시 고르십시오.`
        }${resizeTo === null ? '' : ` 견적서의 부품 금액이 다른 세트 수로 계산돼 와서 ${String(resizeTo)}세트로 다시 셌습니다 — 재고가 모자란 부품은 가격을 비웠습니다.`}`,
        requestedAt: now,
        createdAt: readAt,
      },
      select: { id: true },
    });
    const analysisComponentIds = await copyBomAnalysis(tx, original, quote.id);
    if (rows.length > 0) {
      await tx.spBomQuoteItem.createMany({
        data: rows.map((row, index) => {
          const state = states[index];
          return {
          quoteId: quote.id,
          // 추출 근거는 복제본의 분석 행을 가리킨다. 옮기지 못한 행(원본의 지난 분석)은 원본의 것을 그대로 둔다.
          analysisComponentId: row.analysisComponentId === null
            ? null
            : (analysisComponentIds.get(row.analysisComponentId) ?? row.analysisComponentId),
          rowIdx: row.rowIdx,
          included: state?.included ?? row.included,
          mpn: row.mpn,
          manufacturerName: row.manufacturerName,
          description: row.description,
          bomQty: state?.bomQty ?? row.bomQty,
          orderQty: state?.orderQty ?? row.orderQty,
          matchStatus: row.matchStatus,
          matchEvidence: jsonOrDbNull(row.matchEvidence),
          searchRequirements: jsonOrDbNull(row.searchRequirements),
          recommendedCandidateKey: row.recommendedCandidateKey,
          selectedCandidateKey: row.selectedCandidateKey,
          selectionSource: row.selectionSource,
          partId: row.partId,
          selectedOffer: state?.changed === true ? jsonOrDbNull(state.selectedOffer as Prisma.JsonValue) : jsonOrDbNull(row.selectedOffer),
          // 협력사 회신 선정은 원본의 RFQ 를 가리킨다 — 복제본은 자기 RFQ 로 다시 고른다.
          selectedRfqItemId: null,
          lineTotalKrw: state?.changed === true ? state.lineTotalKrw : row.lineTotalKrw,
          fulfillment: state?.fulfillment ?? row.fulfillment,
          fulfillmentOn: row.fulfillmentOn,
          sourceRow: jsonOrDbNull(smtCloneSourceRow(row.sourceRow, lines.get(row.rowIdx), missedParts.get(row.rowIdx)) as Prisma.JsonValue),
          sourceSheetIndex: row.sourceSheetIndex,
          sourceSheetName: row.sourceSheetName,
          };
        }),
      });
      await copyBomCandidates(tx, original.id, quote.id, rows);
    }
    return quote.id;
    // 후보 payload 가 크다(견적 하나에 수 MB) — 기본 제한 시간(5초)으로는 모자랄 수 있다.
  }, { maxWait: 10_000, timeout: 60_000 });
  // 필요 수량이 원본과 달라진 행의 후보는 원본의 수량으로 판정한 것이라 고를 수 없다 — 지금 수량으로 다시 판정한다(§29.8).
  const resized = rows.flatMap((row, index) =>
    neededQty(states[index]?.bomQty ?? row.bomQty, setQty, original.spareQty) === neededQty(row.bomQty, original.setQty, original.spareQty) ? [] : [row.rowIdx],
  );
  // 단가를 비운 행은 수량이 같아도 다시 판정한다 — 후보에 그 단가가 남아 있어 담당자가 다시 고를 수 있다(§32).
  await refreshClonedCandidates(refId, resized, priceDropped, log);
  return refId;
}

/** 복제한 후보를 진행 건의 수량으로 다시 판정한다. 엔진이 꺼져 있어도 진행 건은 만든다 — 후보는 [공급사 비교]에서 다시 조회할 수 있다. */
async function refreshClonedCandidates(refId: bigint, resized: readonly number[], priceDropped: readonly number[], log: FastifyBaseLogger): Promise<void> {
  try {
    const { needed, updated, errorCodes } = await reevaluateQuoteCandidates(refId, resized, priceDropped);
    if (updated < needed) log.warn({ refId: Number(refId), needed, updated, errorCodes }, 'smartsmt: 부품 후보 일부를 진행 건의 수량으로 다시 판정하지 못했습니다');
  } catch (err) {
    log.warn({ err, refId: Number(refId) }, 'smartsmt: 부품 후보를 진행 건의 수량으로 다시 판정하지 못했습니다');
  }
}

async function removeCase(kind: SmtPartKind, refId: bigint): Promise<void> {
  if (kind === 'parts') {
    await prisma.spBomQuote.deleteMany({ where: { id: refId, mbId: SMT_BOM_OWNER_MB_ID } });
    return;
  }
  const spec = await prisma.spOrderSpec.findUnique({ where: { id: refId }, select: { quoteId: true } });
  const files = await prisma.spFile.findMany({ where: { refType: 'sp_order_spec', refId }, select: { pathToken: true } });
  await prisma.$transaction([
    prisma.spFile.deleteMany({ where: { refType: 'sp_order_spec', refId } }),
    prisma.spOrderSpec.deleteMany({ where: { id: refId, mbId: null } }),
    ...(spec === null ? [] : [prisma.spQuote.deleteMany({ where: { id: spec.quoteId } })]),
  ]);
  for (const file of files) await deleteFromFileServer(file.pathToken).catch(() => undefined);
}

/**
 * Case 를 지운다 — 만들다 만 것 · 다시 만들어 필요 없어진 것 · 의뢰와 함께 지우는 것. 실패하면 한 번 더 한다: 되돌리는 까닭이 DB 오류면 끊어진
 * 연결이 남아 첫 질의도 실패한다(§29.9 실측). 그래도 안 되면 적기만 한다.
 * **파트가 가리키고 있으면 지우지 않는다**(§29.10) — 저장이 끝난 뒤 응답만 잃어도 여기로 온다. 지우면 의뢰가 없는 Case 를 가리킨 채 남는다.
 */
async function discardPart(kind: SmtPartKind, refId: bigint, log: FastifyBaseLogger): Promise<void> {
  const discard = async (): Promise<void> => {
    if ((await prisma.spSmtPart.count({ where: { kind, refId } })) > 0) {
      log.warn({ kind, refId: Number(refId) }, 'smartsmt: 파트에 이어진 Case 라 지우지 않았습니다');
      return;
    }
    await removeCase(kind, refId);
  };
  await discard()
    .catch(discard)
    .catch((err: unknown) => {
      log.warn({ err, kind, refId: Number(refId) }, 'smartsmt: 파트의 Case 를 지우지 못했습니다');
    });
}

/**
 * 그 Case 를 다시 만들 수 없는 까닭 — 주문된 의뢰이거나 발주가 있으면 IN_PROGRESS(지우면 발주서째 사라진다). 고객이 담아 두었으면 IN_CART:
 * 담은 금액에 그 Case 의 확정가가 들어 있어 언제든 결제될 수 있다(PCB 확정가를 고칠 때와 같은 규칙 — lib/pcb-price.ts). 새 견적이 오면 카트에서
 * 빠지므로 「새 견적과 다름」인 의뢰는 여기 걸리지 않는다. 메탈마스크의 확정가는 보낸 견적을 묶지 않아 담겨 있어도 된다(§19).
 */
async function recreateBlockOf(kind: SmtPartKind, refId: bigint, cart: SmtShopOrderState): Promise<'IN_PROGRESS' | 'IN_CART' | null> {
  if (cart === 'ordered') return 'IN_PROGRESS';
  const pos = kind === 'parts' ? await prisma.spBomPo.count({ where: { quoteId: refId } }) : await prisma.spPcbPo.count({ where: { specId: refId } });
  if (pos > 0) return 'IN_PROGRESS';
  return cart === 'cart' && kind !== 'stencil' ? 'IN_CART' : null;
}

/**
 * 그 Case 의 지금 모습 — 상태와 마지막으로 고친 시각, 협력사 견적요청. 견적요청은 보내거나 회신이 와도 Case 의 시각이 그대로라 따로 본다.
 */
async function caseStampOf(
  db: Pick<Prisma.TransactionClient, 'spBomQuote' | 'spBomRfq' | 'spOrderSpec' | 'spPcbRfq'>,
  kind: string,
  refId: bigint,
): Promise<string> {
  const select = { status: true, updatedAt: true } as const;
  const sums = { _count: true, _max: { updatedAt: true } } as const;
  const [row, asked] =
    kind === 'parts'
      ? [await db.spBomQuote.findUnique({ where: { id: refId }, select }), await db.spBomRfq.aggregate({ where: { quoteId: refId }, ...sums })]
      : [await db.spOrderSpec.findUnique({ where: { id: refId }, select }), await db.spPcbRfq.aggregate({ where: { specId: refId }, ...sums })];
  return JSON.stringify([row?.status, row?.updatedAt, asked._count, asked._max.updatedAt]);
}

/**
 * 그 Case 의 행을 잠그고 지금 모습을 읽는다. 확정 · 견적요청은 그 행을 고치거나 잠그므로, 이 앞에 끝나 여기 보이거나 이 트랜잭션이 끝나기를 기다린다.
 */
async function lockCase(tx: Prisma.TransactionClient, kind: SmtPartKind, refId: bigint): Promise<string> {
  await lockCaseRow(tx, kind, refId);
  return caseStampOf(tx, kind, refId);
}
async function lockCaseRow(tx: Prisma.TransactionClient, kind: SmtPartKind, refId: bigint): Promise<Date | null> {
  const table = kind === 'parts' ? Prisma.sql`sp_bom_quote` : Prisma.sql`sp_order_spec`;
  const [row] = await tx.$queryRaw<{ updatedAt: Date }[]>(Prisma.sql`SELECT updatedAt FROM ${table} WHERE id = ${refId} FOR UPDATE`);
  return row?.updatedAt ?? null;
}

/**
 * 옛 Case 를 닫는다 — 이 순간을 기다리던 확정 · 견적요청 · 협력사 회신이 닫힌 것을 보고 거절된다. 부품은 견적을 취소할 때와 같게(lib/bom-quote-cancel.ts)
 * 견적요청까지 닫는다. 지우지 못하고 남아도 취소된 견적(정리 작업이 지운다) · 지운 프로젝트다.
 */
async function closeCase(tx: Prisma.TransactionClient, kind: SmtPartKind, refId: bigint): Promise<void> {
  if (kind === 'parts') {
    const now = new Date();
    await tx.spBomQuote.updateMany({ where: { id: refId }, data: { status: 'canceled', canceledAt: now, purgeAfter: now } });
    await closeRfqsForQuote(refId, tx);
    return;
  }
  await tx.spOrderSpec.updateMany({ where: { id: refId }, data: { status: 'deleted' } });
}

interface MadePart {
  kind: SmtPartKind;
  /** 방금 만든 Case. */
  refId: bigint;
  quoteRowId: bigint | null;
  actor: string;
}

/**
 * 잠근 의뢰의 지금 견적이 아직 그 견적인가(§34.5). 견적을 받을 때마다 파트를 맞추는데(syncSmtParts), 앞 견적의 일이 늦게 끝날 수 있다 — 12-31 에 앞 견적의
 * 일을 새 견적 뒤에 돌리자 진행 건이 앞 견적에 이어지고 「Any Vendor」 동의가 되돌아갔다. 새 견적의 것은 새 견적이 맞춘다.
 */
const isStillCurrent = (now: LockedSmtOrder | null, quoteRowId: bigint | null): now is LockedSmtOrder =>
  now !== null && smtCurrentQuoteOf(now, now).quoteRowId === quoteRowId;

/** 새 Case 를 파트로 잇는다. 같은 파트를 두 번 누른 경합이면 먼저 이은 쪽이 이긴다. 만드는 사이 새 견적이 왔으면 잇지 않는다. 잇지 못한 Case 는 되돌린다. */
async function linkNewPart(order: PartsOrder, part: MadePart, log: FastifyBaseLogger): Promise<'ALREADY_EXISTS' | 'CHANGED' | null> {
  const data = { orderRefId: order.id, kind: part.kind, refId: part.refId, quoteRefId: part.quoteRowId, createdBy: part.actor.slice(0, 60) };
  try {
    const isLinked = await withSmtOrder({ id: order.id }, async (tx, now) => {
      if (!isStillCurrent(now, part.quoteRowId)) return false;
      await tx.spSmtPart.create({ data });
      return true;
    });
    if (!isLinked) await discardPart(part.kind, part.refId, log);
    return isLinked ? null : 'CHANGED';
  } catch (err) {
    await discardPart(part.kind, part.refId, log);
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return 'ALREADY_EXISTS';
    throw err;
  }
}

/**
 * 다시 만들기의 뒷부분 — 새 Case 를 만든 다음에 파트를 그리로 옮기고 옛 Case 를 지운다. 옮기지 못하면 새 Case 를 되돌리고 까닭을 준다(옛 Case 는 그대로).
 * 만드는 동안(제조 파일 사본 · BOM 복제에 몇 초) 고객이 새로 담았거나, 새 견적이 왔거나, 발주가 나갔을 수 있다 — 처음 읽은 값이 아니라 **지금 값**으로
 * 다시 본다(§29.7). 의뢰와 카트 줄을 잠근 채 견주고, 파트를 옮기고, 보낸 견적을 푸는 것까지 **한 번에** 한다(withSmtOrder, §29.10): 결제(영카트의 카트
 * UPDATE) · 담기 · 새 견적은 그 앞이나 뒤로 밀리고, 중간에 실패하면 셋 다 없던 일이 된다. 저장에 실패하면 새 Case 를 지우고, 저장됐으면 지우지 않는다.
 *
 * 옛 Case 도 잠그고 처음 본 모습(stamp)과 견준다(§31.4) — 만드는 사이 다른 담당자가 확정했거나 견적요청을 보냈으면 지우지 않고 CHANGED. 그대로면 옮기면서
 * 닫는다: 그 뒤에 온 확정 · 견적요청은 닫힌 Case 를 보고 거절된다. 지우는 것은 저장이 끝난 다음이다.
 */
async function movePartTo(
  order: PartsOrder,
  part: MadePart & {
    old: bigint;
    /** 새 Case 를 만들기 전에 본 옛 Case 의 모습(caseStampOf). */
    stamp: string;
    /** 옛 수량의 부품이라 다시 만든 것이면(§31.3) 그 견적서 — 새 Case 도 그러면 옮기지 않는다: 만드는 사이 고객이 수량을 또 바꿨다. */
    partsOf: JsonRecord | null;
  },
  log: FastifyBaseLogger,
): Promise<'IN_PROGRESS' | 'IN_CART' | 'CHANGED' | null> {
  const { kind, old, refId, stamp, partsOf } = part;
  const before = order.parts.find((row) => row.kind === kind);
  let failed: 'IN_PROGRESS' | 'IN_CART' | 'CHANGED' | null = 'CHANGED';
  let unconfirmed = 0;
  try {
    if (before !== undefined && (partsOf === null || (await loadSmtOldParts(partsOf, refId)) === null)) {
      failed = await withSmtOrder({ id: order.id }, async (tx, now) => {
        const unchanged = now?.ctId === order.ctId && now.orderedQuoteId === order.orderedQuoteId && now.latestQuoteId === order.latestQuoteId;
        if (!unchanged) return 'CHANGED';
        const blocked = await recreateBlockOf(kind, old, now.state);
        if (blocked !== null) return blocked;
        if ((await lockCase(tx, kind, old)) !== stamp) return 'CHANGED';
        // 처음 본 그 줄만 옮긴다 — 두 번 눌러 먼저 옮겨졌거나 다른 견적으로 이어졌으면 0줄이다.
        const updated = await tx.spSmtPart.updateMany({
          where: { id: before.id, refId: old, quoteRefId: before.quoteRefId },
          data: { refId, quoteRefId: part.quoteRowId, createdBy: part.actor.slice(0, 60) },
        });
        if (updated.count === 0) return 'CHANGED';
        // 옛 Case 의 확정가가 사라진다 — 그 값으로 보낸 SMT 견적이 있으면 푼다. 메탈마스크의 확정가는 보낸 견적을 묶지 않는다(§19).
        if (kind !== 'stencil' && order.latestQuoteId !== null) unconfirmed = await draftSmtReview(tx, order.latestQuoteId);
        await closeCase(tx, kind, old);
        return null;
      });
    }
  } finally {
    if (failed !== null) await discardPart(kind, refId, log);
  }
  if (failed !== null) return failed;
  if (unconfirmed > 0) log.info({ orderId: order.orderId, kind }, 'smartsmt: 파트를 다시 만들어 보낸 견적을 임시 저장으로 되돌렸다');
  await discardPart(kind, old, log);
  return null;
}

/**
 * 그 파트의 Case 를 만든다. 시킨 공정에 한해, 한 번만 된다. 견적서를 받을 때 자동으로 부르고(syncSmtParts),
 * 그때 만들지 못한 것(제조 파일 사본 실패 등)은 관리자가 화면에서 다시 누른다.
 * 그 트랙에서 Case 를 지웠으면(파트 줄만 남음) 다시 만들 수 있다 — 낡은 파트 줄은 여기서 치운다.
 * recreate — 새 견적으로 내용이 바뀐 파트를 다시 만든다: 지금 견적으로 **새 Case 를 먼저 만들고**, 파트를 그리로 옮긴 뒤 옛 Case(협력사 견적 ·
 *   확정가째)를 지운다. 만들지 못하거나(제조 파일 사본 실패 등) 그사이 누가 옛 Case 에 손댔으면 옛 Case 가 그대로 남는다(§29.6 · §31.4). 지금 견적에
 *   맞는 Case 는 다시 만들지 않는다 — 옛 수량의 부품을 가진 부품 Case 만 예외다(§31.3).
 * untouched — 다시 만들되, 손대지 않은 Case 일 때만(견적서를 받을 때 서버가 스스로 부른다).
 * seen — 누른 사람이 화면에서 본 진행 건(그때의 모습까지)과 견적. 지금 것과 다르거나 null(보내지 않은 화면)이면 CHANGED(§29.9 · §31.4). 서버가 스스로
 *   부를 때는 주지 않는다.
 * bomQuoteId — 부품 파트를 **지정한 BOM 견적**으로 만든다. 견적서가 가리키는 번호는 SmartSMT 가 붙은 환경의 것이라,
 *   다른 환경의 SmartSMT 에서 가져온 견적은 이 환경에 그 번호가 없다(§13.10). 서비스 계정의 견적만 받는다.
 */
export async function createSmtPart(
  orderRowId: bigint,
  kind: SmtPartKind,
  actor: string,
  log: FastifyBaseLogger,
  options: { recreate?: boolean; untouched?: boolean; bomQuoteId?: bigint; seen?: { refId: number; quoteRowId: number; stamp?: string | undefined } | null } = {},
): Promise<SmtPartCreateResult> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return { ok: false, error: 'NOT_FOUND' };
  let source = await loadPartSource(order);
  if (kind === 'parts' && options.bomQuoteId !== undefined) {
    const bom = await prisma.spBomQuote.findUnique({ where: { id: options.bomQuoteId }, select: { id: true, mbId: true } });
    if (bom === null || !isServiceMbId(bom.mbId)) return { ok: false, error: 'NO_BOM_QUOTE' };
    source = { ...source, bomQuoteId: bom.id };
  }
  const view = (await buildPartViews(order, source)).find((part) => part.kind === kind);
  if (view === undefined) return { ok: false, error: 'NOT_FOUND' };
  const old = view.refId === null ? null : BigInt(view.refId);
  if (old !== null) {
    if (options.recreate !== true) return { ok: false, error: 'ALREADY_EXISTS' };
    // 누른 사람이 본 진행 건 · 견적이 지금 것이 아니면 멈춘다 — 다른 담당자가 새로 만들어 확정까지 한 것일 수 있다(§29.9). 그 진행 건이 본 뒤로
    // 달라졌어도 멈춘다 — 그사이 보낸 견적요청 · 확정을 모르고 지우게 된다(§31.4).
    const { seen } = options;
    if (seen !== undefined && (seen?.refId !== view.refId || seen.quoteRowId !== view.quoteRowId || (seen.stamp ?? view.stamp) !== view.stamp)) {
      return { ok: false, error: 'CHANGED' };
    }
    const blocked = (await recreateBlockOf(kind, old, (await smtShopLinkOf(order))?.state ?? 'none')) ?? partBlockOf(kind, source);
    if (blocked !== null) return { ok: false, error: blocked };
    // 지금 견적에 맞는 Case 는 다시 만들지 않는다 — 협력사 견적과 확정가만 잃는다. 화면에도 단추가 없다. 고른 부품이 옛 수량 때의 것이고
    // SmartSMT 가 새 수량으로 다시 고른 것이 있으면 만든다(§31.3).
    if (!view.stale && (view.oldParts?.changedLines ?? null) === null) return { ok: false, error: 'CHANGED' };
    if (options.untouched === true && !(await isUntouchedPart(kind, old))) return { ok: false, error: 'CHANGED' };
  } else {
    if (!view.creatable) return { ok: false, error: (view.blockReason as SmtPartBlockReason | null) ?? 'NOT_REQUESTED' };
    // 지워진 Case 를 가리키던 낡은 파트 줄(있다면)을 먼저 치운다 — 위에서 살아 있는 Case 가 없다고 확인한 그 줄만. 그사이 다른 일이 이어 둔 줄은 두고 진다.
    const dead = order.parts.find((row) => row.kind === kind);
    if (dead !== undefined) await prisma.spSmtPart.deleteMany({ where: { id: dead.id, refId: dead.refId } });
  }

  const refId = kind === 'parts' ? await cloneBomPart(order, source, log) : await createSpecPart(order, kind, source, log);
  if (refId === null) return { ok: false, error: kind === 'parts' ? 'NO_BOM_QUOTE' : 'FILE_COPY_FAILED' };

  const made = { kind, refId, quoteRowId: source.quoteRowId, actor };
  const failed =
    old === null ? await linkNewPart(order, made, log) : await movePartTo(order, { ...made, old, stamp: view.stamp ?? '', partsOf: view.stale ? null : source.envelope }, log);
  if (failed !== null) return { ok: false, error: failed };
  log.info({ orderId: order.orderId, kind, refId: Number(refId), replaced: view.refId, by: actor }, 'smartsmt: 이행 파트 만들기');
  const fresh = (await loadSmtParts(order.id)).find((part) => part.kind === kind);
  return fresh === undefined ? { ok: false, error: 'NOT_FOUND' } : { ok: true, part: fresh };
}

// ── 지금 부품 유지(§34) ────────────────────────────────────────────────────────────────────────
// 새 견적에서 고른 부품만 바뀌었는데 진행 건에는 이미 협력사 견적이나 확정가가 있다. 담당자는 그 진행 건을 지금 부품 그대로 새 견적에 이을 수 있다 —
// 확정하면 새 견적과 다른 줄은 「담당자가 바꾼 부품」으로 고객에게 보인다(§14.2). 말없이 이으면 고객의 새 선택이 사라진다(12-30 실측).

/**
 * 부품 진행 건의 줄 표시(smtCloneSourceRow)를 그 견적서에 맞춘다 — 부품 · 수량 · 금액은 그대로다. 표시가 바뀐 줄의 담당자 확인은 다시 받아야 할 수 있다
 * (lib/bom-admin-review.ts 의 지문이 이 표시를 본다). 견적서의 부품을 찾지 못했다는 표시는 새 견적서에도 그 부품이 그대로 적혀 있고 진행 건이 아직 다른 부품일
 * 때만 남긴다 — 견적서의 부품이 바뀌었으면 진행 건의 것과 같아졌거나, 담당자가 바뀐 줄을 보고 [지금 부품 유지]로 정했다.
 * 견적 행을 먼저 잠근다: 담당자가 줄을 고치는 저장과 겹치면 한쪽이 덮인다. 바뀐 줄이 있으면 진행 건의 고친 시각도 올린다 — 그 전에 연 화면의 확인은
 * 바뀐 표시를 보지 못한 것이라 409 로 돌려보낸다(§35.2).
 */
async function syncRowMarks(tx: Prisma.TransactionClient, refId: bigint, envelope: JsonRecord): Promise<void> {
  const previousUpdatedAt = await lockCaseRow(tx, 'parts', refId);
  if (previousUpdatedAt === null) return;
  const lines = smtEnvelopePartLines(envelope);
  const select = { id: true, rowIdx: true, mpn: true, manufacturerName: true, selectedOffer: true, sourceRow: true };
  let isChanged = false;
  for (const row of await tx.spBomQuoteItem.findMany({ where: { quoteId: refId }, select })) {
    const line = lines.get(row.rowIdx);
    const missed = smtQuotedPartMark(row.sourceRow);
    const isStillMissed = missed !== null && line !== undefined && line.pick !== null && isSameSmtPick(line.pick, missed) && !isSameSmtPick(smtPickOfRow(row), missed);
    const sourceRow = smtCloneSourceRow(row.sourceRow, line, isStillMissed ? missed : null);
    if (sourceRow === row.sourceRow) continue;
    await tx.spBomQuoteItem.update({ where: { id: row.id }, data: { sourceRow: jsonOrDbNull(sourceRow as Prisma.JsonValue) } });
    isChanged = true;
  }
  if (isChanged) {
    await tx.spBomQuote.updateMany({ where: { id: refId }, data: { updatedAt: nextBomReviewTimestamp(previousUpdatedAt) } });
  }
}

/** [지금 부품 유지] — 부품 진행 건을 그대로 두고 지금 견적에 잇는다. seen 은 누른 사람이 본 진행 건과 견적이다(createSmtPart 와 같다). */
export async function keepSmtParts(
  orderRowId: bigint,
  seen: AdminSmtPartSeenType,
  actor: string,
  log: FastifyBaseLogger,
): Promise<{ ok: true; part: AdminSmtPartType } | { ok: false; error: SmtPartKeepError | 'NOT_FOUND' }> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return { ok: false, error: 'NOT_FOUND' };
  const source = await loadPartSource(order);
  const view = (await buildPartViews(order, source)).find((part) => part.kind === 'parts');
  const part = order.parts.find((row) => row.kind === 'parts');
  if (view === undefined || part === undefined || view.refId !== seen.refId || view.quoteRowId !== seen.quoteRowId || view.stamp !== seen.stamp) {
    return { ok: false, error: 'CHANGED' };
  }
  // 두 번 눌렀거나 다른 담당자가 먼저 골랐다 — 이미 지금 견적에 맞는다.
  if (!view.stale) return { ok: true, part: view };
  if (view.changedParts === null) return { ok: false, error: 'LINES_CHANGED' };
  const kept = await withSmtOrder({ id: order.id }, async (tx, now) => {
    const unchanged = now?.ctId === order.ctId && now.orderedQuoteId === order.orderedQuoteId && now.latestQuoteId === order.latestQuoteId;
    if (!unchanged || (await lockCase(tx, 'parts', part.refId)) !== view.stamp) return false;
    const moved = await tx.spSmtPart.updateMany({ where: { id: part.id, refId: part.refId, quoteRefId: part.quoteRefId }, data: { quoteRefId: source.quoteRowId } });
    if (moved.count === 0) return false;
    await syncRowMarks(tx, part.refId, source.envelope);
    return true;
  });
  if (!kept) return { ok: false, error: 'CHANGED' };
  log.info({ orderId: order.orderId, refId: view.refId, changed: view.changedParts.length, by: actor }, 'smartsmt: 새 견적에서 바뀐 부품을 옮기지 않고 지금 부품을 유지');
  const fresh = (await loadSmtParts(order.id)).find((row) => row.kind === 'parts');
  return fresh === undefined ? { ok: false, error: 'NOT_FOUND' } : { ok: true, part: fresh };
}

// ── 의뢰를 지울 때 ───────────────────────────────────────────────────────────────────────
// 파트는 견적서를 받을 때 생기므로(§13.8) 거의 모든 의뢰에 파트가 있다. 발주가 나간 의뢰만 지우지 않고,
// 그 밖에는 파트의 Case(협력사 견적 · 확정가째)를 의뢰와 함께 지운다.

/** 의뢰의 파트가 가리키는 Case. */
export interface SmtPartCaseRef {
  kind: string;
  refId: bigint;
}

/** 파트 가운데 발주가 있는 Case 가 있는가. */
export async function smtPartsHavePo(parts: readonly SmtPartCaseRef[]): Promise<boolean> {
  for (const part of parts) {
    const count =
      part.kind === 'parts'
        ? await prisma.spBomPo.count({ where: { quoteId: part.refId } })
        : await prisma.spPcbPo.count({ where: { specId: part.refId } });
    if (count > 0) return true;
  }
  return false;
}

/** 지운 의뢰의 파트가 가리키던 Case 를 지운다 — 의뢰(와 파트 줄)를 지운 뒤에 부른다. 발주가 없는 것은 지우기 전에 확인했다. */
export async function discardSmtCases(parts: readonly SmtPartCaseRef[], log: FastifyBaseLogger): Promise<void> {
  for (const part of parts) {
    const kind = SMT_PART_KINDS.find((value) => value === part.kind);
    if (kind !== undefined) await discardPart(kind, part.refId, log);
  }
}

/** 견적서를 받을 때 자동으로 만든 파트의 만든 사람 칸. */
export const SMT_PART_AUTO_ACTOR = 'auto';

/**
 * 시키지 않게 된 파트의 Case 를 치운다 — 손대지 않았고 주문 전일 때만. 판정한 뒤로 새 견적이 왔거나 누가 그 Case 에 손댔으면 두고, 다시 만들 때처럼
 * 닫은 다음에 지운다(movePartTo). 실패해도 견적 수신을 막지 않는다.
 */
async function discardUnrequestedPart(order: PartsOrder, source: PartSource, view: AdminSmtPartType, log: FastifyBaseLogger): Promise<void> {
  const { kind } = view;
  const part = order.parts.find((row) => row.kind === kind);
  if (part === undefined || view.refId === null) return;
  try {
    if (!(await isUntouchedPart(kind, part.refId))) return;
    const isUnlinked = await withSmtOrder({ id: order.id }, async (tx, now) => {
      if (!isStillCurrent(now, source.quoteRowId) || (await recreateBlockOf(kind, part.refId, now.state)) === 'IN_PROGRESS') return false;
      if ((await lockCase(tx, kind, part.refId)) !== view.stamp) return false;
      const { count } = await tx.spSmtPart.deleteMany({ where: { id: part.id, refId: part.refId } });
      if (count > 0) await closeCase(tx, kind, part.refId);
      return count > 0;
    });
    if (!isUnlinked) return;
    await discardPart(kind, part.refId, log);
    log.info({ orderId: order.orderId, kind, refId: view.refId }, 'smartsmt: 새 견적에서 시키지 않게 된 파트를 치웠다');
  } catch (err) {
    log.warn({ err, orderId: order.orderId, kind }, 'smartsmt: 시키지 않게 된 파트를 치우지 못했습니다');
  }
}

/**
 * 내용이 같은 새 견적이면 그 파트를 그 견적으로 이어 둔다(quoteRefId 와, 부품이면 줄 표시만 맞춘다). 이미 이어졌거나 달라진 파트는 그대로다.
 * 판정한 뒤로 새 견적이 왔거나 파트가 바뀌었으면 잇지 않는다.
 */
async function relinkSamePart(order: PartsOrder, source: PartSource, view: AdminSmtPartType): Promise<void> {
  const part = order.parts.find((row) => row.kind === view.kind);
  if (part === undefined || view.refId === null || !view.requested || view.stale) return;
  if (source.quoteRowId === null || part.quoteRefId === source.quoteRowId) return;
  await withSmtOrder({ id: order.id }, async (tx, now) => {
    if (!isStillCurrent(now, source.quoteRowId)) return;
    const { count } = await tx.spSmtPart.updateMany({ where: { id: part.id, refId: part.refId, quoteRefId: part.quoteRefId }, data: { quoteRefId: source.quoteRowId } });
    if (count > 0 && view.kind === 'parts') await syncRowMarks(tx, part.refId, source.envelope);
  });
}

/** 그 파트를 만든 견적도 자동으로 만들지 않는 의뢰였는가 — 그러면 담당자가 일부러 만든 것이다. */
async function wasHeldPcb(quoteRefId: bigint | null): Promise<boolean> {
  const made = quoteRefId === null ? null : await prisma.spSmtQuote.findUnique({ where: { id: quoteRefId }, select: { envelope: true } });
  return made !== null && pcbHoldOf(parseEnvelope(made.envelope)) !== null;
}

/**
 * 견적을 확정하기 직전에(§29.6) — 내용은 같은데 앞 견적에 이어진 채인 파트를 지금 견적으로 잇는다. 견적서를 받을 때 하는 일이지만(syncSmtParts) 그때
 * 실패했으면 진행 건의 값을 고객의 줄에 싣지 못한다. 실패하면 던진다. 이으면서 진행 건의 고친 시각을 올릴 수 있다(syncRowMarks).
 */
export async function settleSmtParts(orderRowId: bigint): Promise<void> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return;
  const source = await loadPartSource(order);
  for (const view of await buildPartViews(order, source)) await relinkSamePart(order, source, view);
}

/**
 * 의뢰의 파트를 지금 견적에 맞춘다 — 견적서를 받을 때마다 부른다(§13.8).
 *  · 시킨 공정인데 Case 가 없으면 만든다.
 *  · Case 가 있고 새 견적과 내용이 같으면 그 견적으로 이어 둔다(relinkSamePart).
 *  · 그 품목을 더는 시키지 않으면(고객 제공으로 바꿨다 · 공정을 뺐다) 손대지 않은 Case 는 치운다(§25). 제작 규격이 STENCIL 로 바뀐 PCB 도 같다(§34).
 *  · 내용이 달라졌고 손대지 않은 Case 면 다시 만든다. 손댄 Case(협력사 견적 · 확정가)는 그대로 두고 화면이 "새 견적과 다름"을 알린다.
 * 파트 하나가 실패해도 나머지는 맞춘다. 주문된 의뢰는 새 견적을 받지 않으므로 여기 오지 않는다.
 */
export async function syncSmtParts(orderRowId: bigint, log: FastifyBaseLogger): Promise<void> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return;
  const source = await loadPartSource(order);
  if (source.quoteRowId === null) return;
  for (const view of await buildPartViews(order, source)) {
    const kind = view.kind;
    if (!view.requested) {
      // 새 견적에서 그 품목을 더는 시키지 않는다(고객 제공으로 바꿨다 · 공정을 뺐다, §25) — 손대지 않은 Case 는 치운다.
      // 손댄 Case(협력사 견적 · 확정가 · 발주)는 담당자가 정리하도록 그대로 둔다.
      if (view.refId !== null) await discardUnrequestedPart(order, source, view, log);
      continue;
    }
    try {
      if (view.refId === null) {
        if (view.creatable && view.holdReason === null && !(kind === 'stencil' && reusesStencil(source.envelope))) await createSmtPart(order.id, kind, SMT_PART_AUTO_ACTOR, log);
        continue;
      }
      const part = order.parts.find((row) => row.kind === view.kind);
      if (part === undefined || part.quoteRefId === source.quoteRowId) continue;
      if (!view.stale) await relinkSamePart(order, source, view);
      else if (view.holdReason !== null && !(await wasHeldPcb(part.quoteRefId))) await discardUnrequestedPart(order, source, view, log);
      else await createSmtPart(order.id, kind, SMT_PART_AUTO_ACTOR, log, { recreate: true, untouched: true });
    } catch (err) {
      log.warn({ err, orderId: order.orderId, kind: view.kind }, 'smartsmt: 파트를 새 견적에 맞추지 못했습니다');
    }
  }
}

/** 주문 번호로 — 견적서 수신(전송 · 가져오기) 뒤에 부른다. 실패해도 수신을 막지 않는다. */
export async function syncSmtPartsByOrderId(orderId: string, log: FastifyBaseLogger): Promise<void> {
  try {
    const order = await prisma.spSmtOrder.findUnique({ where: { orderId }, select: { id: true } });
    if (order !== null) await syncSmtParts(order.id, log);
  } catch (err) {
    log.warn({ err, orderId }, 'smartsmt: 견적서를 받았지만 파트를 맞추지 못했습니다');
  }
}
