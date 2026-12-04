import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { Prisma } from '@prisma/client';
import { SMT_PART_KINDS, SMT_PART_KIND_LABELS, clampPcbProjectName } from '@sp/api-contract';
import type { AdminSmtPartType, SmtPartBlockReason, SmtPartKind } from '@sp/api-contract';
import { filterActiveQuoteItems } from './bom-quote';
import { deleteFromFileServer, downloadFromFileServer, uploadToFileServer } from './file-server';
import { isPaidOrderLineStatus } from './g5-db';
import { prisma } from './prisma';
import { isServiceMbId } from './service-actor';
import { SMARTSMT_FILE_REF_TYPE } from './smartsmt';
import { bomMaterial, requestedSmtKinds, specMaterial } from './smartsmt-materials';
import { smtOrderTitle } from './smartsmt-orders';
import { readSmtPartsRef } from './smartsmt-parts-bom';
import { smtShopLinkOf } from './smartsmt-shop-order';

// ── SMT 의뢰의 이행 파트 — 만들기와 요약 (docs/SMARTSMT_INTEGRATION.md §13.6) ────────────────────
// 결제된 SMT 의뢰의 PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다. 파트마다 그 트랙의 Case 하나를 만든다.
//   · PCB · 메탈마스크 → PCB 프로젝트(sp_quote + sp_order_spec + 제조 파일 사본). 자동 견적가 없이 '견적 대기(rfq)'로 만든다 —
//     관리자가 PCB 협력 Case 에서 하던 대로 협력사 견적 → 발주 → EQ · 생산 → 선적 → 입고를 한다.
//   · 부품 → 견적서가 가리키는 BOM 견적(서비스 계정의 초안)의 **복제본**. 원본은 smteyes 가 계속 고칠 수 있어 그대로 둔다.
//     복제본은 견적 줄만 가진다(후보 · 분석 · 원본 파일은 옮기지 않는다) — 협력사 RFQ · 발주 · 입고에 필요한 것은 줄뿐이다.
// 그 Case 는 **자기 카트 줄이 없고**(ctId null) 고객에게 보이지 않는다(스펙은 mbId null, BOM 은 내부 소유자).
// 결제 · 취소는 상위 SMT 주문으로 읽는다(lib/smartsmt-part-gate.ts). 판매가는 SMT 확정 견적서 하나다 — 여기서는 원가만 다룬다.

/** 복제한 BOM 견적의 소유자 — 회원 아이디가 될 수 없는 모양(하이픈)이라 어떤 고객의 목록에도 나오지 않고, 서비스 계정(/api/svc)에도 안 보인다. */
export const SMT_BOM_OWNER_MB_ID = 'smt-order';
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
// 견적서의 사양(header.user_edits.pcb_spec_inputs, 없으면 PCB 블록의 price_inputs)은 거버 앱의 상태 키다 —
// 프로젝트 저장 키로 이름을 바꾼다(거버 toProjectPayload 의 SPEC_KEY_MAP 과 같은 표). 값은 사람이 읽는 글자 그대로 둔다:
// 이 사양으로 가격을 내지 않는다(협력사가 읽는다).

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
  const userSpec = asRecord(asRecord(header.user_edits).pcb_spec_inputs);
  const source = Object.keys(userSpec).length > 0 ? userSpec : asRecord(detail.price_inputs);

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

  const kind = (asText(source.currentKind) ?? '').toLowerCase();
  const quantities = asRecord(header.quantities);
  const qty = asNumber(block.source_qty) ?? asNumber(source.qty) ?? asNumber(quantities.price_set_qty) ?? asNumber(quantities.total_set_qty) ?? fallbackQty;
  return {
    category: kind.startsWith('adv') ? 'advance' : kind.startsWith('flex') ? 'flexible' : 'standard',
    orderCategory: orderCategoryOf(header, source),
    qty: qty !== null && qty >= 1 ? Math.round(qty) : 1,
    spec,
  };
}

/** 메탈마스크 파트의 프로젝트 사양 — 견적서에는 조립 면과 수량(SET)뿐이다. 나머지는 Case 에서 협력사와 정한다. */
export function smtStencilSpecOf(envelope: JsonRecord): SmtPartSpec {
  const header = asRecord(envelope.header);
  const spec: Record<string, string> = {};
  const sides = asText(header.assembly_sides);
  if (sides !== null) spec.stencilSide = sides;
  const sets = asNumber(header.metal_mask_sets);
  return {
    category: 'metalMask',
    orderCategory: orderCategoryOf(header, {}),
    qty: sets !== null && sets >= 1 ? Math.round(sets) : 1,
    spec,
  };
}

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

/** PCB · 메탈마스크 Case 의 진행 한 줄. 스펙이 지워졌으면 null(파트가 없는 것으로 본다). */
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
  requested: ReadonlySet<SmtPartKind>;
  quantity: number | null;
  /** 보관한 제조 파일(가장 최근 것). */
  gerber: { pathToken: string; name: string } | null;
  /** 견적서가 가리키는 서비스 계정의 BOM 견적 번호. */
  bomQuoteId: bigint | null;
  envelope: JsonRecord;
}

/** 파트를 만들 재료 — 주문한 견적(없으면 마지막 견적)의 공정 · 견적서, 보관한 제조 파일, 견적서가 가리키는 BOM 견적. */
async function loadPartSource(order: PartsOrder): Promise<PartSource> {
  const quoteRowId = order.orderedQuoteId ?? order.latestQuoteId;
  const quote =
    quoteRowId === null
      ? null
      : await prisma.spSmtQuote.findUnique({ where: { id: quoteRowId }, select: { processes: true, quantity: true, envelope: true } });
  const envelope = quote === null ? {} : parseEnvelope(quote.envelope);
  // 공정 목록이 없는 견적서는 전부 시킨 것으로 본다(견적서의 규칙 — smt-stencil.ts 와 같다).
  const requested = new Set<SmtPartKind>(requestedSmtKinds(quote?.processes));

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
    requested,
    quantity: quote?.quantity ?? null,
    gerber: file === null ? null : { pathToken: file.pathToken, name: file.originFileName },
    bomQuoteId,
    envelope,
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

async function buildPartViews(order: PartsOrder, source: PartSource): Promise<AdminSmtPartType[]> {
  const [live, link] = await Promise.all([livePartSummaries(order), smtShopLinkOf(order)]);
  const paid = link?.state === 'ordered' && isPaidOrderLineStatus(link.ctStatus);
  const blockOf = (kind: SmtPartKind): SmtPartBlockReason | null => {
    if (!source.requested.has(kind)) return 'NOT_REQUESTED';
    if (link?.state === 'canceled') return 'ORDER_CLOSED';
    if (!paid) return 'NOT_PAID';
    if (kind === 'parts') return source.bomQuoteId === null ? 'NO_BOM_QUOTE' : null;
    return source.gerber === null ? 'NO_GERBER' : null;
  };
  return SMT_PART_KINDS.map((kind) => {
    const made = live.get(kind);
    const blockReason = made === undefined ? blockOf(kind) : null;
    return {
      kind,
      requested: source.requested.has(kind),
      refId: made === undefined ? null : Number(made.refId),
      creatable: made === undefined && blockReason === null,
      blockReason,
      summary: made?.summary ?? null,
      received: made?.received ?? false,
    };
  });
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
  `SMT 의뢰 ${order.orderId} 의 ${SMT_PART_KIND_LABELS[kind]} 파트입니다. 고객 판매가는 SMT 확정 견적서에 있습니다 — 이 Case 에서는 협력사 원가(견적 · 발주)만 다룹니다. 결제 · 취소는 SMT 주문을 따릅니다.`;
const partTitle = (order: PartsOrder, gerberName: string | null): string =>
  `[SMT] ${smtOrderTitle(order.title, gerberName === null ? null : [{ part: GERBER_PART, name: gerberName }], order.orderId)}`;

/** PCB · 메탈마스크 — PCB 프로젝트(견적 대기)를 만들고 제조 파일의 사본을 붙인다. 만든 스펙 번호를 준다. */
async function createSpecPart(order: PartsOrder, source: PartSource, kind: 'pcb' | 'stencil', log: FastifyBaseLogger): Promise<bigint | null> {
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

  const part = kind === 'pcb' ? smtPcbSpecOf(source.envelope, source.quantity) : smtStencilSpecOf(source.envelope);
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
          projectName: clampPcbProjectName(partTitle(order, source.gerber?.name ?? null)),
          category: part.category,
          orderCategory: part.orderCategory,
          qty: part.qty,
          message: provenance(order, kind),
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

/** 부품 — 견적서가 가리키는 BOM 견적을 복제한다(견적 줄만). 만든 견적 번호를 준다. */
async function cloneBomPart(order: PartsOrder, source: PartSource): Promise<bigint | null> {
  if (source.bomQuoteId === null) return null;
  const original = await prisma.spBomQuote.findUnique({
    where: { id: source.bomQuoteId },
    include: { items: { orderBy: { rowIdx: 'asc' } }, sheets: { select: { sheetIndex: true, selected: true } } },
  });
  if (original === null) return null;
  // 고른 시트의 줄만 옮긴다 — 복제본에는 시트를 두지 않는다(시트가 없으면 모든 줄이 살아 있는 줄이다).
  const rows = filterActiveQuoteItems(original.items, original.sheets);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const quote = await tx.spBomQuote.create({
      data: {
        mbId: SMT_BOM_OWNER_MB_ID,
        title: partTitle(order, null).slice(0, 191),
        sourceKind: original.sourceKind,
        // 협력사 견적(RFQ)을 바로 보낼 수 있게 '검토 중'으로 만든다. 고객 회신(완료) 단계는 쓰지 않는다 — 판매가는 SMT 쪽에 있다.
        status: 'reviewing',
        fileName: original.fileName,
        buildStatus: 'ready',
        procurementMode: original.procurementMode,
        setQty: original.setQty,
        spareQty: original.spareQty,
        itemsTotal: original.itemsTotal,
        shippingFee: original.shippingFee,
        managementFee: original.managementFee,
        finalTotal: original.finalTotal,
        usdKrwRateUsed: original.usdKrwRateUsed,
        exchangeRateSnapshot: jsonOrDbNull(original.exchangeRateSnapshot),
        partnerFxRates: jsonOrDbNull(original.partnerFxRates),
        uncostedCount: original.uncostedCount,
        adminMemo: `${provenance(order, 'parts')} 원본 BOM 견적 #${String(original.id)}(SmartSMT 가 만든 초안)의 복제본 — 줄만 옮겼습니다.`,
        requestedAt: now,
      },
      select: { id: true },
    });
    if (rows.length > 0) {
      await tx.spBomQuoteItem.createMany({
        data: rows.map((row) => ({
          quoteId: quote.id,
          // 추출 근거(비교 화면)는 원본의 분석 행을 그대로 가리킨다 — 원본이 지워지면 비워진다(SetNull).
          analysisComponentId: row.analysisComponentId,
          rowIdx: row.rowIdx,
          included: row.included,
          mpn: row.mpn,
          manufacturerName: row.manufacturerName,
          description: row.description,
          bomQty: row.bomQty,
          orderQty: row.orderQty,
          matchStatus: row.matchStatus,
          matchEvidence: jsonOrDbNull(row.matchEvidence),
          searchRequirements: jsonOrDbNull(row.searchRequirements),
          recommendedCandidateKey: row.recommendedCandidateKey,
          selectedCandidateKey: row.selectedCandidateKey,
          selectionSource: row.selectionSource,
          partId: row.partId,
          selectedOffer: jsonOrDbNull(row.selectedOffer),
          // 협력사 회신 선정은 원본의 RFQ 를 가리킨다 — 복제본은 자기 RFQ 로 다시 고른다.
          selectedRfqItemId: null,
          lineTotalKrw: row.lineTotalKrw,
          fulfillment: row.fulfillment,
          fulfillmentOn: row.fulfillmentOn,
          sourceRow: jsonOrDbNull(row.sourceRow),
          sourceSheetIndex: row.sourceSheetIndex,
          sourceSheetName: row.sourceSheetName,
        })),
      });
    }
    return quote.id;
  });
}

/** 만든 Case 를 되돌린다(파트 줄을 잇지 못했을 때) — 방금 만든 것만 지운다. */
async function discardPart(kind: SmtPartKind, refId: bigint, log: FastifyBaseLogger): Promise<void> {
  try {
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
  } catch (err) {
    log.warn({ err, kind, refId: Number(refId) }, 'smartsmt: 만들다 만 파트를 되돌리지 못했습니다');
  }
}

/**
 * 그 파트의 Case 를 만든다. 결제된 의뢰에서, 시킨 공정에 한해, 한 번만 된다.
 * 그 트랙에서 Case 를 지웠으면(파트 줄만 남음) 다시 만들 수 있다 — 낡은 파트 줄은 여기서 치운다.
 */
export async function createSmtPart(
  orderRowId: bigint,
  kind: SmtPartKind,
  actor: string,
  log: FastifyBaseLogger,
): Promise<SmtPartCreateResult> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return { ok: false, error: 'NOT_FOUND' };
  const source = await loadPartSource(order);
  const view = (await buildPartViews(order, source)).find((part) => part.kind === kind);
  if (view === undefined) return { ok: false, error: 'NOT_FOUND' };
  if (view.refId !== null) return { ok: false, error: 'ALREADY_EXISTS' };
  if (!view.creatable) return { ok: false, error: (view.blockReason as SmtPartBlockReason | null) ?? 'NOT_PAID' };

  // 지워진 Case 를 가리키던 낡은 파트 줄(있다면)을 먼저 치운다 — 위에서 살아 있는 Case 가 없다고 확인했다.
  await prisma.spSmtPart.deleteMany({ where: { orderRefId: order.id, kind } });
  const refId = kind === 'parts' ? await cloneBomPart(order, source) : await createSpecPart(order, source, kind, log);
  if (refId === null) return { ok: false, error: kind === 'parts' ? 'NO_BOM_QUOTE' : 'FILE_COPY_FAILED' };

  try {
    await prisma.spSmtPart.create({
      data: { orderRefId: order.id, kind, refId, quoteRefId: source.quoteRowId, createdBy: actor.slice(0, 60) },
    });
  } catch (err) {
    // 같은 파트를 두 번 누른 경합 — 먼저 이은 쪽이 이겼다. 방금 만든 Case 는 되돌린다.
    await discardPart(kind, refId, log);
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return { ok: false, error: 'ALREADY_EXISTS' };
    throw err;
  }
  log.info({ orderId: order.orderId, kind, refId: Number(refId), by: actor }, 'smartsmt: 이행 파트 만들기');
  const fresh = (await loadSmtParts(order.id)).find((part) => part.kind === kind);
  return fresh === undefined ? { ok: false, error: 'NOT_FOUND' } : { ok: true, part: fresh };
}
