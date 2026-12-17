import type { FastifyBaseLogger } from 'fastify';
import { smtWorkNeedsNote } from '@sp/api-contract';
import type { AdminSmtAssemblyType, AdminSmtWorkCheckBodyType, AdminSmtWorkOrderType, SmtWorkCheckError } from '@sp/api-contract';
import { kstDateOnly } from '@sp/utils';
import { getOrderHeadersLite } from './g5-db';
import { prisma } from './prisma';
import { loadSmtAssembly } from './smartsmt-assembly';
import { loadSmtTrackPrices } from './smartsmt-pricing';
import { loadSmtWorkLines, type SmtWorkOrderCore } from './smartsmt-work-order';

// ── SMT 작업지시서 — 보이기와 확인 적기 (docs/SMARTSMT_INTEGRATION.md §23.6) ─────────────────────────────
// 줄을 만들고 확인을 세는 일은 lib/smartsmt-work-order.ts 가 한다(생산 단계의 게이트와 같은 함수). 여기는 화면 · 인쇄에 보일 머리 값과 저장이다.
//   · 결제된, 조립을 시킨 의뢰에만 있다. 자재가 오기 전에도 보고 인쇄하고 확인할 수 있다 — 상자가 나뉘어 오면 온 것부터 확인한다.
//   · 확인은 배송하기 전까지 바꿀 수 있다. 키팅을 시작한 뒤에 풀어도 단계는 내려가지 않는다.

type JsonRecord = Record<string, unknown>;
const asRecord = (value: unknown): JsonRecord => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonRecord) : {});
const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const listOf = (value: unknown): JsonRecord[] => (Array.isArray(value) ? value.map(asRecord) : []);

/** 순수 — 양식의 수량 글. 1000 이상은 K 로 줄인다(1000 = 1K). */
export const smtWorkQtyText = (sets: number): string => `${sets >= 1000 ? `${String(Number((sets / 1000).toFixed(2)))}K` : String(sets)}pcs`;

/** 순수 — 양식의 제목: {샘플/양산}보드제작({거버 파일 이름}) {수량}. 거버가 없으면 의뢰 이름으로. */
export function smtWorkHeading(envelope: unknown, sets: number | null): string {
  const header = asRecord(asRecord(envelope).header);
  const kind = header.strategy === 'MASS' ? '양산' : header.strategy === 'SAMPLE' ? '샘플' : '';
  const gerber = asText(listOf(header.files).find((file) => file.part === 'gerber_archive')?.name).replace(/\.[^./\\]+$/, '');
  const name = gerber === '' ? asText(header.title) : gerber;
  return [`${kind}보드제작${name === '' ? '' : `(${name})`}`, ...(sets === null ? [] : [smtWorkQtyText(sets)])].join(' ');
}

/** 순수 — 수삽 핀 수(보드 1장). 모르는 부품이 있거나 견적서에 핀 목록이 없으면 null, 수삽이 없으면 0. */
export function smtWorkPins(envelope: unknown): number | null {
  const line = listOf(asRecord(asRecord(envelope).quote).lines).find((entry) => entry.code === 'POST-01');
  if (line === undefined || !Array.isArray(line.pins_by_ref)) return null;
  const pins = listOf(line.pins_by_ref).map((entry) => asNumber(entry.pins));
  return pins.some((count) => count === null) ? null : pins.reduce<number>((sum, count) => sum + (count ?? 0), 0);
}

const partsBlockAmount = (envelope: unknown): number | null =>
  asNumber(listOf(asRecord(asRecord(asRecord(envelope).quote).integrated).blocks).find((block) => block.block === 'PARTS')?.amount);

async function viewOf(core: SmtWorkOrderCore, assembly: AdminSmtAssemblyType): Promise<AdminSmtWorkOrderType> {
  const [headers, prices] = await Promise.all([
    assembly.odId === null ? null : getOrderHeadersLite([assembly.odId]),
    core.partsRequested ? loadSmtTrackPrices(core.orderRowId) : [],
  ]);
  const header = assembly.odId === null ? undefined : headers?.get(assembly.odId);
  const parts = core.lines.filter((line) => line.kind === 'part');
  const smt = parts.filter((line) => line.mount === 'SMT');
  const tht = parts.filter((line) => line.mount === 'THT');
  return {
    orderRowId: Number(core.orderRowId),
    orderId: core.orderId,
    heading: smtWorkHeading(core.envelope, core.sheet.sets),
    madeOn: kstDateOnly(asText(asRecord(asRecord(core.envelope).header).made_at)),
    customerName: header?.customerName ?? '',
    paidOn: header?.receiptAt?.slice(0, 10) ?? null,
    plannedOn: core.plannedOn,
    sets: core.sheet.sets,
    sides: core.sheet.sides,
    // 부품 Case 의 확정가가 먼저다 — 고객에게 판 값이 그것이다.
    partsAmount: prices.find((price) => price.kind === 'parts')?.amount ?? partsBlockAmount(core.envelope),
    partsSupplied: parts.length > 0 && parts.every((line) => line.supply === 'customer'),
    smtKinds: smt.length,
    points: smt.reduce((sum, line) => sum + (line.setQty ?? 0), 0),
    thtKinds: tht.length,
    pins: tht.length === 0 ? 0 : smtWorkPins(core.envelope),
    lines: core.lines,
    ncLines: core.ncLines,
    progress: core.progress,
    editable: assembly.blockReason === null,
  };
}

/** 의뢰의 작업지시서 — 결제되지 않았거나 조립을 시키지 않은 의뢰는 null. 배송한 뒤에도 본다. */
export async function loadSmtWorkOrder(orderRowId: bigint): Promise<AdminSmtWorkOrderType | null> {
  const assembly = await loadSmtAssembly(orderRowId);
  if (assembly === null || !assembly.assembled || assembly.blockReason === 'NOT_PAID' || assembly.blockReason === 'ORDER_CLOSED') return null;
  const core = await loadSmtWorkLines(orderRowId);
  return core === null ? null : viewOf(core, assembly);
}

export type SmtWorkCheckResult = { ok: true; workOrder: AdminSmtWorkOrderType } | { ok: false; error: SmtWorkCheckError };

/** 지금 작업지시서를 바꿀 수 있는가 — 바꿀 수 있으면 생산 카드를 돌려준다. */
async function writable(orderRowId: bigint): Promise<{ ok: true; assembly: AdminSmtAssemblyType } | { ok: false; error: SmtWorkCheckError }> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: { id: true } });
  if (order === null) return { ok: false, error: 'NOT_FOUND' };
  const assembly = await loadSmtAssembly(orderRowId);
  if (assembly === null || assembly.blockReason === 'NOT_PAID' || assembly.blockReason === 'ORDER_CLOSED') return { ok: false, error: 'NOT_PAID' };
  if (assembly.blockReason !== null) return { ok: false, error: 'ORDER_SHIPPED' };
  return assembly.assembled ? { ok: true, assembly } : { ok: false, error: 'NOT_ASSEMBLED' };
}

const reload = async (orderRowId: bigint, assembly: AdminSmtAssemblyType): Promise<SmtWorkCheckResult> => {
  const core = await loadSmtWorkLines(orderRowId);
  return core === null ? { ok: false, error: 'NOT_FOUND' } : { ok: true, workOrder: await viewOf(core, assembly) };
};

/** 줄을 확인하거나 확인을 푼다. 하나라도 받을 수 없으면 아무것도 적지 않는다. */
export async function recordSmtWorkChecks(
  orderRowId: bigint,
  body: AdminSmtWorkCheckBodyType,
  actor: string,
  log: FastifyBaseLogger,
): Promise<SmtWorkCheckResult> {
  const gate = await writable(orderRowId);
  if (!gate.ok) return gate;
  const core = await loadSmtWorkLines(orderRowId);
  if (core === null) return { ok: false, error: 'NOT_ASSEMBLED' };

  const lineOf = new Map(core.lines.map((line) => [line.key, line]));
  const asked = new Map(body.lines.map((entry) => [entry.key, entry.basis]));
  const lines = [...asked].flatMap(([key, basis]) => {
    const line = lineOf.get(key);
    return line?.basis === basis ? [line] : [];
  });
  // 화면이 본 품번 · 수량과 다르다 — 본 적 없는 것을 확인한 것으로 적지 않는다.
  if (lines.length !== asked.size) return { ok: false, error: 'LINE_CHANGED' };

  const note = body.note === undefined || body.note === '' ? null : body.note;
  if (body.checked && note === null && lines.some((line) => smtWorkNeedsNote(line.state) && line.check === null)) return { ok: false, error: 'NOTE_REQUIRED' };
  // 이미 확인한 줄은 그대로 둔다(먼저 확인한 사람과 시각이 남는다) — 사유를 새로 적을 때만 다시 쓴다.
  const targets = body.checked && note === null ? lines.filter((line) => line.check === null) : lines;
  const keys = targets.map((line) => line.key);
  if (keys.length > 0) {
    await prisma.$transaction([
      prisma.spSmtWorkCheck.deleteMany({ where: { orderRefId: orderRowId, lineKey: { in: keys } } }),
      ...(body.checked
        ? [
            prisma.spSmtWorkCheck.createMany({
              data: targets.map((line) => ({
                orderRefId: orderRowId,
                quoteRefId: core.quoteRowId,
                lineKey: line.key,
                partNo: line.partNo.slice(0, 191),
                needQty: line.needQty,
                note,
                actor: actor.slice(0, 60),
              })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
    log.info({ orderId: core.orderId, lines: keys.length, checked: body.checked, noted: note !== null, by: actor }, 'smartsmt: 작업지시서 확인');
  }
  return reload(orderRowId, gate.assembly);
}

/** 작업예정일을 적거나 지운다. */
export async function setSmtWorkPlan(orderRowId: bigint, plannedOn: string | null, actor: string, log: FastifyBaseLogger): Promise<SmtWorkCheckResult> {
  const gate = await writable(orderRowId);
  if (!gate.ok) return gate;
  const { orderId } = await prisma.spSmtOrder.update({ where: { id: orderRowId }, data: { workPlannedOn: plannedOn }, select: { orderId: true } });
  log.info({ orderId, plannedOn, by: actor }, 'smartsmt: 작업예정일');
  return reload(orderRowId, gate.assembly);
}
