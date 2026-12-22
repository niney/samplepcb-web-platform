import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  AdminSmtBomCoc,
  AdminSmtBomSheet,
  AdminSmtPcbaSheet,
  SMT_INSPECTION_DOC_PREFIX,
  SMT_INSPECTION_PHOTO_LIMITS,
  SMT_INSPECTION_PHOTO_MAX_BYTES,
  SMT_INSPECT_DECISIONS,
  SMT_INSPECT_ITEM_COUNT,
  SMT_INSPECT_PCB_REPORTS,
  SMT_INSPECT_RESULTS,
  SMT_INSPECT_ROW_STATUSES,
  SMT_INSPECT_SIDES,
  smtBomInspectionProblems,
  smtLogiArrivedAt,
  smtPcbaInspectionProblems,
} from '@sp/api-contract';
import type {
  AdminSmtAssemblyEventType,
  AdminSmtAssemblyType,
  AdminSmtBomAutoType,
  AdminSmtBomInspectRowType,
  AdminSmtBomInspectionBodyType,
  AdminSmtBomInspectionType,
  AdminSmtBomSheetType,
  AdminSmtInspectionMetaType,
  AdminSmtInspectionStatesType,
  AdminSmtInspectionsType,
  AdminSmtPcbaAutoType,
  AdminSmtPcbaInspectionBodyType,
  AdminSmtPcbaInspectionType,
  AdminSmtPcbaSheetType,
  AdminSmtWorkLineType,
  SmtAssemblyStage,
  SmtInspectRowStatus,
  SmtInspectionError,
  SmtInspectionKind,
  SmtInspectionStatus,
} from '@sp/api-contract';
import { kstDateOnly, kstToday } from '@sp/utils';
import { deleteFromFileServer, uploadToFileServer, type UploadTarget } from './file-server';
import { getOrderHeadersLite } from './g5-db';
import { PCB_SHIPMENT_FILE_REF } from './pcb-shipment';
import { prisma } from './prisma';
import { loadSmtAssembly } from './smartsmt-assembly';
import { smtIssuedDecision } from './smartsmt-inspection-hold';
import { loadSmtLogiBoard } from './smartsmt-logistics-board';
import { smtOrderTitle } from './smartsmt-orders';
import { readSmtRecipient } from './smartsmt-parties';
import { loadSmtWorkLines } from './smartsmt-work-order';

// ── SMT 검사성적서 — 채우기 · 저장 · 발급 (docs/SMARTSMT_INTEGRATION.md §26) ─────────────────────────────
// 의뢰마다 PCBA 검사성적서와 BOM 자재 검사성적서 한 장씩. 칸은 세 갈래다:
//   · 자동으로 채우는 칸(고객 · 주문 · 제품 · 수량 · 검사일 · 부품 줄) — 주문 · 견적서 · 발주 · 작업지시서에서 읽는다.
//     담당자가 고치면 그 값을 적어 두고, 손대지 않은 칸은 저장하지 않는다(null) — 뒤에 주문 · 발주가 바뀌면 따라 바뀐다.
//   · 담당자가 넣는 칸(판정 · 특이사항 · 서명 · 사진의 설명)
//   · 부품 줄의 실입고 · 확인 — 작업지시서에서 사유 없이 확인한 줄은 「구매 수량 · 양호」가 기본이다. 고친 줄만 적어 둔다.
//     줄은 작업지시서와 같이 그때의 품번 · 소요수량에 묶인다(바뀌면 적어 둔 값을 쓰지 않는다).
// 발급하면 그때의 문서를 통째로 박제한다(snapshot) — 발급본은 이 박제만 읽는다.
// 결제된, 조립을 시킨 의뢰에만 있다. 배송한 뒤에도 적고 발급할 수 있다(발급하지 않아도 배송되므로 뒤늦게 낼 수 있어야 한다).
// 「보류」 · 「부적합」으로 발급한 채 배송하려면 사유를 적는다 — lib/smartsmt-inspection-hold.ts.

export const SMT_INSPECTION_FILE_REF = 'sp_smt_inspection';
/** 파일서버의 보관 구분 — 클레임 사진과 같은 곳을 쓴다. */
const UPLOAD_SERVICE_TYPE = 'pcb_claim';
const PHOTO_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp']);

// ── 저장한 값(input) — 바깥에서 온 JSON 이라 칸마다 너그럽게 읽는다 ──────────────────────────────────

const NO_RESULTS = Array.from({ length: SMT_INSPECT_ITEM_COUNT }, () => null);
const text = z.string().catch('');
const optionalText = z.string().nullable().catch(null);
const optionalQty = z.number().int().nullable().catch(null);
const results = z.array(z.enum(SMT_INSPECT_RESULTS).nullable()).length(SMT_INSPECT_ITEM_COUNT).catch(NO_RESULTS);
const decision = z.enum(SMT_INSPECT_DECISIONS).nullable().catch(null);

const StoredPcba = z.object({
  inspectedOn: optionalText,
  customer: optionalText,
  orderNo: optionalText,
  product: optionalText,
  revLot: text,
  shipQty: optionalQty,
  inspectQty: optionalQty,
  side: z.enum(SMT_INSPECT_SIDES).nullable().catch(null),
  pcbReport: z.enum(SMT_INSPECT_PCB_REPORTS).nullable().catch(null),
  pcbLot: text,
  results,
  notes: text,
  decision,
  inspector: text,
  approver: text,
  captions: z.record(z.string(), z.object({ caption: text })).catch({}),
});
type StoredPcbaType = z.infer<typeof StoredPcba>;

const StoredBom = z.object({
  inspectedOn: optionalText,
  customer: optionalText,
  orderNo: optionalText,
  product: optionalText,
  bomRev: text,
  arrivedOn: optionalText,
  rows: z
    .record(z.string(), z.object({ basis: z.string(), received: optionalQty, photoNo: text, status: z.enum(SMT_INSPECT_ROW_STATUSES).nullable().catch(null) }))
    .catch({}),
  results,
  coc: AdminSmtBomCoc.catch({ requested: false, total: 0, done: 0 }),
  notes: optionalText,
  decision,
  inspector: text,
  approver: text,
  captions: z.record(z.string(), z.object({ label: text, lot: text, arrival: text })).catch({}),
});
type StoredBomType = z.infer<typeof StoredBom>;

const readStored = <S extends z.ZodTypeAny>(schema: S, value: unknown): z.infer<S> => schema.parse(typeof value === 'object' && value !== null ? value : {}) as z.infer<S>;

// ── 자동 값 ─────────────────────────────────────────────────────────────────────────────

export interface SmtInspectionSource {
  /** 영카트 주문번호 — 고객이 아는 번호다. */
  odId: string | null;
  /** 의뢰 이름. */
  title: string;
  /** 회사 이름, 없으면 주문자 이름. */
  customer: string;
  sets: number | null;
  sides: 'SINGLE' | 'DOUBLE' | null;
  stage: SmtAssemblyStage;
  history: readonly AdminSmtAssemblyEventType[];
  /** 자재가 모두 들어온 때(ISO) — 아직이면 null. */
  arrivedAt: string | null;
  /** PCB 협력사가 선적에 검사 성적서를 붙였다. */
  pcbReportAttached: boolean;
  /** 작업지시서의 줄 — 부품 줄만 쓴다. */
  lines: readonly AdminSmtWorkLineType[];
}

const dayOf = (iso: string | null | undefined): string => kstDateOnly(iso) ?? '';
/** 그 단계로 마지막으로 올린 때 — 되돌린 뒤 다시 올렸으면 뒤의 것. */
const lastMove = (history: readonly AdminSmtAssemblyEventType[], match: (event: AdminSmtAssemblyEventType) => boolean): string | null =>
  history.filter(match).at(-1)?.at ?? null;

/** 순수 — PCBA 검사성적서에 채우는 값. 검사일은 조립 검사를 마친 날(아직이면 시작한 날). 단면은 상 · 하를 알 수 없어 비운다. */
export function smtPcbaInspectionAuto(source: SmtInspectionSource): AdminSmtPcbaAutoType {
  const inspected = lastMove(source.history, (event) => event.from === 'inspecting' && event.to === 'done') ?? lastMove(source.history, (event) => event.to === 'inspecting');
  return {
    inspectedOn: dayOf(inspected),
    customer: source.customer,
    orderNo: source.odId ?? '',
    product: source.title,
    shipQty: source.sets,
    side: source.sides === 'DOUBLE' ? 'both' : null,
    pcbReport: source.pcbReportAttached ? 'attached' : null,
  };
}

/** 작업지시서에 적은 사유를 한데 모은다 — 같은 사유는 줄 번호를 이어 적는다('보유 재고 사용 — No. 19, 20'). */
function workNotesOf(lines: readonly AdminSmtWorkLineType[]): string {
  const groups = new Map<string, number[]>();
  for (const line of lines) {
    const note = line.check?.note ?? null;
    if (line.kind !== 'part' || note === null || line.no === null) continue;
    groups.set(note, [...(groups.get(note) ?? []), line.no]);
  }
  return [...groups].map(([note, nos]) => `${note} — No. ${nos.join(', ')}`).join('\n').slice(0, 2000);
}

/** 순수 — BOM 자재 검사성적서에 채우는 값. 검사일은 자재 검수를 마친 날, 특이사항은 작업지시서에 적은 사유다. */
export function smtBomInspectionAuto(source: SmtInspectionSource): AdminSmtBomAutoType {
  return {
    inspectedOn: dayOf(lastMove(source.history, (event) => event.from === 'none')),
    customer: source.customer,
    orderNo: source.odId ?? '',
    product: source.title,
    arrivedOn: dayOf(source.arrivedAt),
    notes: workNotesOf(source.lines),
  };
}

/**
 * 순수 — 부품 줄의 기본값. 작업지시서에서 사유 없이 확인한 줄은 "품번과 수량이 맞는 자재가 있다"고 본 것이다 —
 * 산 것은 구매 수량을 실입고로, 확인은 양호로 둔다. 사급은 몇 개 왔는지 적힌 곳이 없어 실입고를 비운다.
 * 사유를 적은 줄(모자람 · 발주 없음)과 확인하지 않은 줄은 담당자가 적는다.
 */
export function smtBomRowDefaults(line: AdminSmtWorkLineType): { received: number | null; status: SmtInspectRowStatus | null } {
  const confirmed = line.check !== null && line.check.note === null;
  const bought = line.supply === 'turnkey' ? (line.boughtQty ?? 0) : 0;
  return { received: confirmed && bought > 0 ? bought : null, status: confirmed ? 'ok' : null };
}

// ── 합치기 · 가르기 ─────────────────────────────────────────────────────────────────────

export interface SmtInspectionFile {
  id: bigint;
  originFileName: string;
}

/** 순수 — 자동 값 위에 담당자가 적은 값을 얹는다. */
export function mergeSmtPcbaSheet(auto: AdminSmtPcbaAutoType, stored: StoredPcbaType, files: readonly SmtInspectionFile[]): AdminSmtPcbaSheetType {
  return {
    inspectedOn: stored.inspectedOn ?? auto.inspectedOn,
    customer: stored.customer ?? auto.customer,
    orderNo: stored.orderNo ?? auto.orderNo,
    product: stored.product ?? auto.product,
    revLot: stored.revLot,
    shipQty: stored.shipQty ?? auto.shipQty,
    inspectQty: stored.inspectQty,
    side: stored.side ?? auto.side,
    pcbReport: stored.pcbReport ?? auto.pcbReport,
    pcbLot: stored.pcbLot,
    results: stored.results,
    notes: stored.notes,
    decision: stored.decision,
    inspector: stored.inspector,
    approver: stored.approver,
    photos: files.map((file) => ({ fileId: Number(file.id), name: file.originFileName, caption: stored.captions[String(file.id)]?.caption ?? '' })),
  };
}

/** 자동 값과 같으면 적지 않는다(null) — 그 칸은 자동 값을 따라간다. */
const kept = <T>(value: T, auto: T): T | null => (value === auto ? null : value);

/** 순수 — 화면이 보낸 칸에서 담당자가 적은 것만 남긴다. */
export function splitSmtPcbaInput(body: AdminSmtPcbaInspectionBodyType, auto: AdminSmtPcbaAutoType): StoredPcbaType {
  return {
    inspectedOn: kept(body.inspectedOn, auto.inspectedOn),
    customer: kept(body.customer, auto.customer),
    orderNo: kept(body.orderNo, auto.orderNo),
    product: kept(body.product, auto.product),
    revLot: body.revLot,
    shipQty: kept(body.shipQty, auto.shipQty),
    inspectQty: body.inspectQty,
    side: kept(body.side, auto.side),
    pcbReport: kept(body.pcbReport, auto.pcbReport),
    pcbLot: body.pcbLot,
    results: body.results,
    notes: body.notes,
    decision: body.decision,
    inspector: body.inspector,
    approver: body.approver,
    captions: Object.fromEntries(body.photos.map((photo) => [String(photo.fileId), { caption: photo.caption }])),
  };
}

/** 순수 — 부품 줄 + 자동 값 + 담당자가 적은 값. 미실장(NC)과 PCB · 메탈마스크는 이 문서의 줄이 아니다. */
export function mergeSmtBomSheet(
  auto: AdminSmtBomAutoType,
  source: Pick<SmtInspectionSource, 'lines' | 'sets'>,
  stored: StoredBomType,
  files: readonly SmtInspectionFile[],
): AdminSmtBomSheetType {
  const rows = source.lines.flatMap((line): AdminSmtBomInspectRowType[] => {
    if (line.kind !== 'part' || line.no === null) return [];
    const base = smtBomRowDefaults(line);
    const found = stored.rows[line.key];
    const mine = found?.basis === line.basis ? found : null;
    const received = mine === null ? base.received : mine.received;
    return [
      {
        key: line.key,
        basis: line.basis,
        no: line.no,
        partNo: line.partNo,
        refs: line.refs,
        package: line.package,
        supply: line.supply,
        setQty: line.setQty ?? 0,
        needQty: line.needQty,
        boughtQty: line.supply === 'customer' ? null : line.boughtQty,
        received,
        leftQty: received === null ? null : received - line.needQty,
        photoNo: mine?.photoNo ?? '',
        status: mine === null ? base.status : mine.status,
        workNote: line.check?.note ?? null,
        checkMount: line.checkMount,
      },
    ];
  });
  return {
    inspectedOn: stored.inspectedOn ?? auto.inspectedOn,
    customer: stored.customer ?? auto.customer,
    orderNo: stored.orderNo ?? auto.orderNo,
    product: stored.product ?? auto.product,
    bomRev: stored.bomRev,
    sets: source.sets,
    arrivedOn: stored.arrivedOn ?? auto.arrivedOn,
    rows,
    results: stored.results,
    coc: stored.coc,
    notes: stored.notes ?? auto.notes,
    decision: stored.decision,
    inspector: stored.inspector,
    approver: stored.approver,
    photos: files.map((file) => {
      const caption = stored.captions[String(file.id)];
      return { fileId: Number(file.id), name: file.originFileName, label: caption?.label ?? '', lot: caption?.lot ?? '', arrival: caption?.arrival ?? '' };
    }),
  };
}

/** 순수 — 화면이 보낸 칸에서 담당자가 적은 것만 남긴다. 그사이 품번 · 소요가 바뀐 줄과 기본값 그대로인 줄은 적지 않는다. */
export function splitSmtBomInput(body: AdminSmtBomInspectionBodyType, auto: AdminSmtBomAutoType, lines: readonly AdminSmtWorkLineType[]): StoredBomType {
  const lineOf = new Map(lines.map((line) => [line.key, line]));
  const rows: StoredBomType['rows'] = {};
  for (const row of body.rows) {
    const line = lineOf.get(row.key);
    if (line?.kind !== 'part' || line.basis !== row.basis) continue;
    const base = smtBomRowDefaults(line);
    if (row.received === base.received && row.status === base.status && row.photoNo === '') continue;
    rows[row.key] = { basis: row.basis, received: row.received, photoNo: row.photoNo, status: row.status };
  }
  return {
    inspectedOn: kept(body.inspectedOn, auto.inspectedOn),
    customer: kept(body.customer, auto.customer),
    orderNo: kept(body.orderNo, auto.orderNo),
    product: kept(body.product, auto.product),
    bomRev: body.bomRev,
    arrivedOn: kept(body.arrivedOn, auto.arrivedOn),
    rows,
    results: body.results,
    coc: body.coc,
    notes: kept(body.notes, auto.notes),
    decision: body.decision,
    inspector: body.inspector,
    approver: body.approver,
    captions: Object.fromEntries(body.photos.map((photo) => [String(photo.fileId), { label: photo.label, lot: photo.lot, arrival: photo.arrival }])),
  };
}

/** 적을 부품 줄이 있는가 — 없으면 BOM 자재 검사성적서는 해당 없음이다(부품을 시키지 않은 의뢰에 SmartSMT 가 줄을 보내지 않는다). */
const hasPartLines = (lines: readonly AdminSmtWorkLineType[]): boolean => lines.some((line) => line.kind === 'part');

/** 순수 — 지금 적을 수 있는가. PCBA 는 조립 검사부터, BOM 은 자재 검수를 마친 뒤부터다. 부품 줄이 없으면 BOM 은 적을 것이 없다. */
export function smtInspectionBlockedText(kind: SmtInspectionKind, stage: SmtAssemblyStage, hasParts = true): string | null {
  if (kind === 'bom' && !hasParts) return '견적서에 부품 줄이 없어 적을 것이 없습니다';
  if (kind === 'pcba') return stage === 'inspecting' || stage === 'done' ? null : '조립 검사 단계부터 적을 수 있습니다';
  return stage === 'none' ? '자재 검수를 마친 뒤부터 적을 수 있습니다' : null;
}

/** 순수 — 성적서 번호. 발급일(한국 날짜) + 의뢰 행 번호 — 의뢰마다 한 장이라 겹치지 않는다. */
export const smtInspectionDocNo = (kind: SmtInspectionKind, orderRowId: bigint, today = kstToday()): string =>
  `${SMT_INSPECTION_DOC_PREFIX[kind]}-${today.slice(2).replaceAll('-', '')}-${String(orderRowId).padStart(4, '0')}`;

// ── 읽기 ────────────────────────────────────────────────────────────────────────────────

type Row = Prisma.SpSmtInspectionGetPayload<object>;

interface Context {
  orderRowId: bigint;
  orderId: string;
  assembly: AdminSmtAssemblyType;
  source: SmtInspectionSource;
}

/** PCB 협력사가 그 진행 건의 선적에 검사 성적서(test_report)를 붙였는가. */
async function hasPcbTestReport(specId: bigint | undefined): Promise<boolean> {
  if (specId === undefined) return false;
  const shipments = await prisma.spPcbShipment.findMany({ where: { specId }, select: { id: true } });
  if (shipments.length === 0) return false;
  const found = await prisma.spFile.count({ where: { refType: PCB_SHIPMENT_FILE_REF, refId: { in: shipments.map((shipment) => shipment.id) }, fileType: 'test_report' } });
  return found > 0;
}

/** 성적서를 쓸 수 있는 의뢰의 바탕 값 — 없는 의뢰는 NOT_FOUND, 결제 전 · 취소 · 조립을 시키지 않은 의뢰는 NOT_AVAILABLE. */
async function loadContext(orderRowId: bigint, log: FastifyBaseLogger): Promise<Context | 'NOT_FOUND' | 'NOT_AVAILABLE'> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { id: orderRowId },
    select: { id: true, orderId: true, title: true, ownerMbId: true, parts: { select: { kind: true, refId: true } }, latestQuote: { select: { files: true } } },
  });
  if (order === null) return 'NOT_FOUND';
  const assembly = await loadSmtAssembly(orderRowId);
  if (assembly === null || !assembly.assembled || assembly.blockReason === 'NOT_PAID' || assembly.blockReason === 'ORDER_CLOSED') return 'NOT_AVAILABLE';
  const core = await loadSmtWorkLines(orderRowId);
  if (core === null) return 'NOT_AVAILABLE';

  const [headers, recipient, board, pcbReportAttached] = await Promise.all([
    assembly.odId === null ? null : getOrderHeadersLite([assembly.odId]),
    readSmtRecipient(order.ownerMbId, log),
    // 입고일을 읽지 못해도 성적서는 뜬다 — 그 칸만 비운다.
    loadSmtLogiBoard({ orderRowId: Number(orderRowId) }).catch((err: unknown) => {
      log.warn({ err }, 'smartsmt: 검사성적서의 입고일을 읽지 못했습니다');
      return [];
    }),
    hasPcbTestReport(order.parts.find((part) => part.kind === 'pcb')?.refId),
  ]);
  const orderer = assembly.odId === null ? '' : (headers?.get(assembly.odId)?.customerName ?? '');
  const [logi] = board;
  return {
    orderRowId,
    orderId: order.orderId,
    assembly,
    source: {
      odId: assembly.odId,
      title: smtOrderTitle(order.title, order.latestQuote?.files ?? null, order.orderId),
      customer: (recipient?.companyName ?? '').trim() || (recipient?.name ?? '').trim() || orderer,
      sets: core.sheet.sets,
      sides: core.sheet.sides,
      stage: assembly.stage,
      history: assembly.history,
      arrivedAt: logi === undefined ? null : smtLogiArrivedAt(logi),
      pcbReportAttached,
      lines: core.lines,
    },
  };
}

const statusOf = (row: Row | undefined): SmtInspectionStatus => (row === undefined ? 'none' : row.status === 'issued' ? 'issued' : 'draft');

const metaOf = (kind: SmtInspectionKind, row: Row | undefined, { stage, lines }: SmtInspectionSource): AdminSmtInspectionMetaType => {
  const hasParts = hasPartLines(lines);
  const status = statusOf(row);
  const blockedText = smtInspectionBlockedText(kind, stage, hasParts);
  return {
    status,
    docNo: row?.docNo ?? null,
    revision: row?.revision ?? 0,
    issuedAt: row?.issuedAt?.toISOString() ?? null,
    issuedBy: row?.issuedBy ?? null,
    savedAt: row?.updatedAt.toISOString() ?? null,
    savedBy: row?.updatedBy ?? null,
    writable: blockedText === null,
    blockedText,
    // 이미 발급했으면 그 문서가 있는 것이다.
    applicable: kind === 'pcba' || hasParts || status === 'issued',
  };
};

async function loadRows(orderRowId: bigint): Promise<{ rows: Map<SmtInspectionKind, Row>; files: Map<SmtInspectionKind, SmtInspectionFile[]> }> {
  const found = await prisma.spSmtInspection.findMany({ where: { orderRefId: orderRowId } });
  const rows = new Map<SmtInspectionKind, Row>();
  for (const row of found) if (row.kind === 'pcba' || row.kind === 'bom') rows.set(row.kind, row);
  const stored = found.length === 0 ? [] : await prisma.spFile.findMany({ where: { refType: SMT_INSPECTION_FILE_REF, refId: { in: found.map((row) => row.id) } }, orderBy: { id: 'asc' } });
  const files = new Map<SmtInspectionKind, SmtInspectionFile[]>();
  for (const [kind, row] of rows) files.set(kind, stored.filter((file) => file.refId === row.id).map((file) => ({ id: file.id, originFileName: file.originFileName })));
  return { rows, files };
}

/** 발급본은 박제를 읽는다 — 박제가 없거나 읽히지 않으면(없어야 한다) 지금 값으로 대신한다. */
const issuedSheet = <S extends z.ZodTypeAny>(schema: S, row: Row | undefined): z.infer<S> | null => {
  if (row?.status !== 'issued') return null;
  const parsed = schema.safeParse(row.snapshot);
  return parsed.success ? (parsed.data as z.infer<S>) : null;
};

function viewOf(context: Context, loaded: Awaited<ReturnType<typeof loadRows>>): AdminSmtInspectionsType {
  const { source } = context;
  const pcbaRow = loaded.rows.get('pcba');
  const bomRow = loaded.rows.get('bom');
  const pcbaAuto = smtPcbaInspectionAuto(source);
  const bomAuto = smtBomInspectionAuto(source);
  const pcba: AdminSmtPcbaInspectionType = {
    meta: metaOf('pcba', pcbaRow, source),
    sheet: issuedSheet(AdminSmtPcbaSheet, pcbaRow) ?? mergeSmtPcbaSheet(pcbaAuto, readStored(StoredPcba, pcbaRow?.input), loaded.files.get('pcba') ?? []),
    auto: pcbaAuto,
  };
  const bom: AdminSmtBomInspectionType = {
    meta: metaOf('bom', bomRow, source),
    sheet: issuedSheet(AdminSmtBomSheet, bomRow) ?? mergeSmtBomSheet(bomAuto, source, readStored(StoredBom, bomRow?.input), loaded.files.get('bom') ?? []),
    auto: bomAuto,
  };
  return { orderRowId: Number(context.orderRowId), orderId: context.orderId, pcba, bom };
}

/** 의뢰의 검사성적서 두 장 — 결제되지 않았거나 조립을 시키지 않은 의뢰는 null. */
export async function loadSmtInspections(orderRowId: bigint, log: FastifyBaseLogger): Promise<AdminSmtInspectionsType | null> {
  const context = await loadContext(orderRowId, log);
  return typeof context === 'string' ? null : viewOf(context, await loadRows(orderRowId));
}

/**
 * 의뢰 행 번호 → 두 성적서의 상태와 마지막으로 발급한 판정. 「생산·납품」 목록이 보낼 줄에 붙인다(보이는 쪽의 것만).
 * BOM 성적서를 내지 않은 의뢰는 부품 줄이 있는지 견적서를 읽어 본다 — 없으면 해당 없음이라 미발급이라고 말하지 않는다.
 */
export async function loadSmtInspectionStates(orderRowIds: readonly bigint[]): Promise<Map<bigint, AdminSmtInspectionStatesType>> {
  const out = new Map<bigint, AdminSmtInspectionStatesType>();
  if (orderRowIds.length === 0) return out;
  const ids = [...new Set(orderRowIds)];
  for (const id of ids) out.set(id, { pcba: 'none', bom: 'none', pcbaDecision: null, bomDecision: null, bomApplicable: true });
  const rows = await prisma.spSmtInspection.findMany({ where: { orderRefId: { in: ids } }, select: { orderRefId: true, kind: true, status: true, snapshot: true } });
  for (const row of rows) {
    const states = out.get(row.orderRefId);
    if (states === undefined) continue;
    const status = row.status === 'issued' ? 'issued' : 'draft';
    if (row.kind === 'pcba') Object.assign(states, { pcba: status, pcbaDecision: smtIssuedDecision(row.snapshot) });
    if (row.kind === 'bom') Object.assign(states, { bom: status, bomDecision: smtIssuedDecision(row.snapshot) });
  }
  for (const [id, states] of out) {
    if (states.bom === 'issued') continue;
    const core = await loadSmtWorkLines(id);
    states.bomApplicable = core === null || hasPartLines(core.lines);
  }
  return out;
}

// ── 쓰기 ────────────────────────────────────────────────────────────────────────────────

export type SmtInspectionInput = { kind: 'pcba'; body: AdminSmtPcbaInspectionBodyType } | { kind: 'bom'; body: AdminSmtBomInspectionBodyType };
export type SmtInspectionResult = { ok: true; inspections: AdminSmtInspectionsType } | { ok: false; error: SmtInspectionError; message?: string };

const refuse = (error: SmtInspectionError, message?: string): SmtInspectionResult => ({ ok: false, error, ...(message === undefined ? {} : { message }) });

/** 적을 수 있는 의뢰 · 단계인가, 그리고 지금 그 성적서의 줄. */
async function open(orderRowId: bigint, kind: SmtInspectionKind, log: FastifyBaseLogger): Promise<{ ok: true; context: Context; row: Row | null } | { ok: false; refused: SmtInspectionResult }> {
  const context = await loadContext(orderRowId, log);
  if (typeof context === 'string') return { ok: false, refused: refuse(context) };
  const blockedText = smtInspectionBlockedText(kind, context.source.stage, hasPartLines(context.source.lines));
  if (blockedText !== null) return { ok: false, refused: refuse('NOT_READY', blockedText) };
  const row = await prisma.spSmtInspection.findUnique({ where: { orderRefId_kind: { orderRefId: orderRowId, kind } } });
  return { ok: true, context, row };
}

const reload = async (context: Context): Promise<SmtInspectionResult> => ({ ok: true, inspections: viewOf(context, await loadRows(context.orderRowId)) });

const filesOf = async (row: Row | null): Promise<SmtInspectionFile[]> =>
  row === null
    ? []
    : (await prisma.spFile.findMany({ where: { refType: SMT_INSPECTION_FILE_REF, refId: row.id }, orderBy: { id: 'asc' }, select: { id: true, originFileName: true } })).map((file) => ({
        id: file.id,
        originFileName: file.originFileName,
      }));

/** 화면이 보낸 값 → 적어 둘 값과, 그 값으로 만든 문서. */
function compose(context: Context, input: SmtInspectionInput, files: readonly SmtInspectionFile[]): { stored: Prisma.InputJsonObject; sheet: Prisma.InputJsonObject; problems: string[] } {
  if (input.kind === 'pcba') {
    const auto = smtPcbaInspectionAuto(context.source);
    const stored = splitSmtPcbaInput(input.body, auto);
    const sheet = mergeSmtPcbaSheet(auto, stored, files);
    return { stored, sheet, problems: smtPcbaInspectionProblems(sheet) };
  }
  const auto = smtBomInspectionAuto(context.source);
  const stored = splitSmtBomInput(input.body, auto, context.source.lines);
  const sheet = mergeSmtBomSheet(auto, context.source, stored, files);
  return { stored, sheet, problems: smtBomInspectionProblems(sheet) };
}

/** 임시 저장 — 발급한 성적서는 [수정]으로 다시 연 뒤에 고친다. */
export async function saveSmtInspection(orderRowId: bigint, input: SmtInspectionInput, actor: string, log: FastifyBaseLogger): Promise<SmtInspectionResult> {
  const opened = await open(orderRowId, input.kind, log);
  if (!opened.ok) return opened.refused;
  const { context, row } = opened;
  if (row?.status === 'issued') return refuse('ISSUED');
  const { stored } = compose(context, input, await filesOf(row));
  const by = actor.slice(0, 60);
  await prisma.spSmtInspection.upsert({
    where: { orderRefId_kind: { orderRefId: orderRowId, kind: input.kind } },
    create: { orderRefId: orderRowId, kind: input.kind, status: 'draft', input: stored, updatedBy: by },
    update: { input: stored, updatedBy: by },
  });
  return reload(context);
}

/** 발급 — 보낸 값을 저장하고, 빈 칸 · 맞지 않는 칸이 없으면 그때의 문서를 박제한다. 번호는 처음 발급할 때 붙는다. */
export async function issueSmtInspection(orderRowId: bigint, input: SmtInspectionInput, actor: string, log: FastifyBaseLogger): Promise<SmtInspectionResult> {
  const opened = await open(orderRowId, input.kind, log);
  if (!opened.ok) return opened.refused;
  const { context, row } = opened;
  if (row?.status === 'issued') return refuse('ISSUED');
  const { stored, sheet, problems } = compose(context, input, await filesOf(row));
  if (problems.length > 0) return refuse('INVALID', problems.join('\n'));
  const by = actor.slice(0, 60);
  const issued = { status: 'issued', input: stored, snapshot: sheet, issuedAt: new Date(), issuedBy: by, updatedBy: by };
  const saved = await prisma.spSmtInspection.upsert({
    where: { orderRefId_kind: { orderRefId: orderRowId, kind: input.kind } },
    create: { orderRefId: orderRowId, kind: input.kind, docNo: smtInspectionDocNo(input.kind, orderRowId), ...issued },
    // 다시 발급 — 번호는 그대로, 개정 차수만 오른다.
    update: row?.docNo == null ? { docNo: smtInspectionDocNo(input.kind, orderRowId), ...issued } : { revision: { increment: 1 }, ...issued },
  });
  log.info({ orderId: context.orderId, kind: input.kind, docNo: saved.docNo, revision: saved.revision, by: actor }, 'smartsmt: 검사성적서 발급');
  return reload(context);
}

/** 발급한 성적서를 고치려고 다시 연다 — 번호와 박제는 그대로 두고, 다시 발급할 때 바뀐다. */
export async function reopenSmtInspection(orderRowId: bigint, kind: SmtInspectionKind, actor: string, log: FastifyBaseLogger): Promise<SmtInspectionResult> {
  const context = await loadContext(orderRowId, log);
  if (typeof context === 'string') return refuse(context);
  const updated = await prisma.spSmtInspection.updateMany({ where: { orderRefId: orderRowId, kind, status: 'issued' }, data: { status: 'draft', updatedBy: actor.slice(0, 60) } });
  if (updated.count === 0) return refuse('NOT_ISSUED');
  log.info({ orderId: context.orderId, kind, by: actor }, 'smartsmt: 검사성적서 다시 열기');
  return reload(context);
}

// ── 사진 ────────────────────────────────────────────────────────────────────────────────

/** 사진 한 장을 붙인다 — 아직 적은 것이 없으면 빈 초안이 생긴다. 설명은 저장할 때 함께 적는다. */
export async function addSmtInspectionPhoto(orderRowId: bigint, kind: SmtInspectionKind, file: UploadTarget, actor: string, log: FastifyBaseLogger): Promise<SmtInspectionResult> {
  if (!PHOTO_TYPES.has(file.mimetype) || file.buffer.length === 0 || file.buffer.length > SMT_INSPECTION_PHOTO_MAX_BYTES) return refuse('BAD_FILE');
  const opened = await open(orderRowId, kind, log);
  if (!opened.ok) return opened.refused;
  const { context } = opened;
  if (opened.row?.status === 'issued') return refuse('ISSUED');
  const by = actor.slice(0, 60);
  const row = opened.row ?? (await prisma.spSmtInspection.create({ data: { orderRefId: orderRowId, kind, status: 'draft', input: {}, updatedBy: by } }));
  if ((await prisma.spFile.count({ where: { refType: SMT_INSPECTION_FILE_REF, refId: row.id } })) >= SMT_INSPECTION_PHOTO_LIMITS[kind]) return refuse('PHOTO_LIMIT');

  const [uploaded] = await uploadToFileServer([file], UPLOAD_SERVICE_TYPE);
  if (uploaded === undefined) throw new Error('검사성적서 사진 업로드에 실패했습니다');
  await prisma.spFile.create({
    data: {
      refType: SMT_INSPECTION_FILE_REF,
      refId: row.id,
      uploadFileName: uploaded.uploadFileName,
      originFileName: file.filename.slice(0, 255),
      pathToken: uploaded.pathToken,
      size: BigInt(file.buffer.length),
      writeDate: new Date(),
      fileType: 'photo',
      uploadedBy: 'ADMIN',
    },
  });
  return reload(context);
}

/** 사진을 뗀다 — 발급한 성적서의 사진은 다시 연 뒤에 뗀다. */
export async function removeSmtInspectionPhoto(orderRowId: bigint, kind: SmtInspectionKind, fileId: bigint, log: FastifyBaseLogger): Promise<SmtInspectionResult> {
  const context = await loadContext(orderRowId, log);
  if (typeof context === 'string') return refuse(context);
  const row = await prisma.spSmtInspection.findUnique({ where: { orderRefId_kind: { orderRefId: orderRowId, kind } } });
  const file = row === null ? null : await prisma.spFile.findUnique({ where: { id: fileId } });
  if (row === null || file?.refType !== SMT_INSPECTION_FILE_REF || file.refId !== row.id) return refuse('NOT_FOUND');
  if (row.status === 'issued') return refuse('ISSUED');
  await deleteFromFileServer(file.pathToken).catch(() => undefined);
  await prisma.spFile.delete({ where: { id: file.id } });
  return reload(context);
}

/** 사진을 내려받을 자리 — 그 의뢰 · 그 성적서의 사진이 아니면 null. */
export async function getSmtInspectionPhoto(orderRowId: bigint, kind: SmtInspectionKind, fileId: bigint): Promise<{ pathToken: string; originFileName: string } | null> {
  const row = await prisma.spSmtInspection.findUnique({ where: { orderRefId_kind: { orderRefId: orderRowId, kind } }, select: { id: true } });
  if (row === null) return null;
  const file = await prisma.spFile.findUnique({ where: { id: fileId } });
  return file?.refType !== SMT_INSPECTION_FILE_REF || file.refId !== row.id ? null : { pathToken: file.pathToken, originFileName: file.originFileName };
}

/** 의뢰들의 성적서 사진을 모두 지운다(실파일 먼저 → DB). 의뢰를 지우기 전에 부른다 — sp_file 은 cascade 가 닿지 않는다. */
export async function deleteSmtInspectionFilesOfOrders(orderRowIds: readonly bigint[]): Promise<void> {
  if (orderRowIds.length === 0) return;
  const rows = await prisma.spSmtInspection.findMany({ where: { orderRefId: { in: [...orderRowIds] } }, select: { id: true } });
  if (rows.length === 0) return;
  const files = await prisma.spFile.findMany({ where: { refType: SMT_INSPECTION_FILE_REF, refId: { in: rows.map((row) => row.id) } } });
  for (const file of files) {
    await deleteFromFileServer(file.pathToken).catch(() => undefined);
    await prisma.spFile.delete({ where: { id: file.id } });
  }
}
