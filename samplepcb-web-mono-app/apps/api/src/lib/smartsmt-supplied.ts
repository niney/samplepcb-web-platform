import type { Prisma } from '@prisma/client';
import { SMT_PART_KINDS } from '@sp/api-contract';
import type { AdminSmtSuppliedType, AdminSmtSupplyModeType, SmtPartKind, SmtSuppliedReason } from '@sp/api-contract';
import { prisma } from './prisma';

// ── SMT 의뢰의 직접 적는 자재 — 사급(§13.13) · 시킨 메탈마스크(§19) (docs/SMARTSMT_INTEGRATION.md) ──────────────
// 트랙에 맡긴 파트(PCB · 메탈마스크 · 부품)의 입고는 그 트랙의 입고 확인을 읽는다(lib/smartsmt-materials.ts). 읽을 데가 없는 자재는 담당자가 적는다(sp_smt_supplied).
//   · 무엇이 사급인가는 견적서가 말한다 — 조립(smt)은 시켰는데 공정 목록에 없는 파트, 그리고 부품을 시켰어도 사급으로 표시된 줄.
//   · 시킨 메탈마스크(in_house)는 협력 Case 가 말한다(tracked) — 여기서는 "받지 않음"(보유한 것 재사용)만, 그것도 발주 전에만 적는다.
//     Case 가 없는 의뢰(제조 파일 없음 · 재사용 · 옛 의뢰)는 입고도 여기서 적는다. 이미 적은 기록은 나중에 Case 가 생겨도 그대로 선다.
//     메탈마스크는 시켰거나(in_house) 안 시켰거나(not_ordered) 둘 중 하나라 종류(kind)마다 기록이 섞이지 않는다.
//   · 기록은 덧붙이기만 한다. 종류마다 마지막 줄이 지금 상태다(received 입고 확인 · waived 받지 않음 · undone 되돌림).
//   · 입고 확인 또는 받지 않음이면 그 자재는 조립 시작을 막지 않는다.

export interface SmtSuppliedExpect {
  kind: SmtPartKind;
  reason: SmtSuppliedReason;
  /** 사급 줄 수 — reason 이 customer_lines 일 때만. */
  lines: number | null;
}

/** 순수 — 조립을 시킨 견적인가. 공정 목록이 없는 견적서는 전부 시킨 것으로 본다(견적서의 규칙). */
export const isSmtAssembled = (processes: Prisma.JsonValue | null | undefined): boolean =>
  !Array.isArray(processes) || processes.includes('smt');

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): JsonRecord => (isRecord(value) ? value : {});

/**
 * 순수 — 견적서의 공정 목록과 사급 부품 줄 수 → 직접 적을 자재.
 * 공정 목록이 없는 견적서는 전부 시킨 것으로 본다(견적서의 규칙). 조립을 시키지 않은 의뢰에는 사급이 없다 —
 * 시킨 메탈마스크는 조립과 상관없이 싣는다(만들어 들여야 하는 것은 같다).
 */
export function expectedSmtSupplied(
  processes: Prisma.JsonValue | null | undefined,
  suppliedPartLines: number | null | undefined,
): SmtSuppliedExpect[] {
  const listed = Array.isArray(processes) ? processes.filter((item): item is string => typeof item === 'string') : null;
  const assembled = isSmtAssembled(processes);
  const out: SmtSuppliedExpect[] = [];
  for (const kind of SMT_PART_KINDS) {
    const ordered = listed === null || listed.includes(kind);
    if (kind === 'stencil' && ordered) out.push({ kind, reason: 'in_house', lines: null });
    else if (!assembled) continue;
    else if (!ordered) out.push({ kind, reason: 'not_ordered', lines: null });
    else if (kind === 'parts' && (suppliedPartLines ?? 0) > 0) out.push({ kind, reason: 'customer_lines', lines: suppliedPartLines ?? null });
  }
  return out;
}

/** 목록에 보이는 순서 — PCB · 전자부품 · 메탈마스크. */
const SUPPLY_ORDER: readonly SmtPartKind[] = ['pcb', 'parts', 'stencil'];

/**
 * 순수 — 견적서의 공정 목록과 사급 부품 줄 수 → 품목별 조달 방식(견적관리 목록, §15).
 * 무엇이 사급인가는 입고를 적는 규칙(expectedSmtSupplied)과 같은 판정을 쓴다 — 목록의 "사급"이 SMT 상세의 입고 대기와 어긋나지 않게.
 */
export function smtSupplyModes(
  processes: Prisma.JsonValue | null | undefined,
  suppliedPartLines: number | null | undefined,
): AdminSmtSupplyModeType[] {
  const listed = Array.isArray(processes) ? processes : null;
  const supplied = expectedSmtSupplied(processes, suppliedPartLines);
  return SUPPLY_ORDER.map((kind): AdminSmtSupplyModeType => {
    const entry = supplied.find((expect) => expect.kind === kind);
    if (entry?.reason === 'customer_lines') return { kind, mode: 'partial', customerLines: entry.lines };
    if (entry?.reason === 'not_ordered') return { kind, mode: 'customer', customerLines: null };
    return { kind, mode: listed === null || listed.includes(kind) ? 'turnkey' : 'none', customerLines: null };
  });
}

/** 사급 부품 줄 수가 뜻이 있는 견적인가 — 부품과 조립을 함께 시킨 견적. 그 밖에는 견적서를 읽지 않는다. */
export const needsSuppliedPartLines = (processes: Prisma.JsonValue | null | undefined): boolean =>
  expectedSmtSupplied(processes, 1).some((expect) => expect.reason === 'customer_lines');

/** 순수 — 견적서(PARTS 블록의 detail.customer_line_count)에서 사급 부품 줄 수. 블록이 없거나 수가 아니면 0. */
export function suppliedPartLinesOf(envelope: unknown): number {
  const blocks: unknown = asRecord(asRecord(asRecord(envelope).quote).integrated).blocks;
  const block = asRecord((Array.isArray(blocks) ? blocks : []).find((entry) => asRecord(entry).block === 'PARTS'));
  const count = asRecord(block.detail).customer_line_count;
  return typeof count === 'number' && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

/** 견적서 글에서 사급 부품 줄 수 — 읽을 수 없는 글이면 0(사급 줄이 없는 것으로 본다). */
export function suppliedPartLinesOfText(text: string): number {
  try {
    return suppliedPartLinesOf(JSON.parse(text));
  } catch {
    return 0;
  }
}

export interface SmtSuppliedEvent {
  kind: string;
  action: string;
  note: string | null;
  actor: string;
  createdAt: Date;
}

/** 시킨 메탈마스크의 협력 Case(§19) — 없으면 null. */
export interface SmtStencilCase {
  /** 협력사에 발주했다 — "받지 않음"으로 돌릴 수 없다. */
  poIssued: boolean;
}

/** 순수 — 받을 자재와 기록(오래된 것부터) → 지금 상태. 받을 자재가 아닌 종류의 기록은 보이지 않는다. */
export function resolveSmtSupplied(
  expects: readonly SmtSuppliedExpect[],
  events: readonly SmtSuppliedEvent[],
  stencilCase: SmtStencilCase | null = null,
): AdminSmtSuppliedType[] {
  return expects.map((expect) => {
    let last: SmtSuppliedEvent | null = null;
    for (const event of events) if (event.kind === expect.kind) last = event;
    const status = last?.action === 'received' ? 'received' : last?.action === 'waived' ? 'waived' : 'waiting';
    const settled = status === 'waiting' ? null : last;
    return {
      ...expect,
      status,
      at: settled?.createdAt.toISOString() ?? null,
      by: settled?.actor ?? null,
      note: settled?.note ?? null,
      tracked: expect.reason === 'in_house' && stencilCase !== null,
      waivable: status === 'waiting' && !(expect.reason === 'in_house' && stencilCase?.poIssued === true),
    };
  });
}

export interface SmtSuppliedQuote {
  id: bigint;
  processes: Prisma.JsonValue | null;
  suppliedPartLines: number | null;
}

/**
 * 견적의 사급 부품 줄 수 — 칸이 비어 있으면(이 칸이 생기기 전에 받은 견적) 견적서에서 뽑아 칸에 채워 둔다.
 * 채우지 못해도 값은 돌려준다(다음에 다시 뽑는다).
 */
export async function suppliedPartLinesFor(quote: SmtSuppliedQuote): Promise<number> {
  if (quote.suppliedPartLines !== null) return quote.suppliedPartLines;
  const row = await prisma.spSmtQuote.findUnique({ where: { id: quote.id }, select: { envelope: true } });
  const lines = row === null ? 0 : suppliedPartLinesOfText(row.envelope);
  await prisma.spSmtQuote.updateMany({ where: { id: quote.id, suppliedPartLines: null }, data: { suppliedPartLines: lines } }).catch(() => undefined);
  return lines;
}

/** 메탈마스크를 이미 입고 확인 · 받지 않음으로 적었는가(마지막 기록 기준). */
export async function isSmtStencilSettled(orderRowId: bigint): Promise<boolean> {
  const last = await prisma.spSmtSupplied.findFirst({
    where: { orderRefId: orderRowId, kind: 'stencil' },
    orderBy: { id: 'desc' },
    select: { action: true },
  });
  return last?.action === 'received' || last?.action === 'waived';
}

/** 의뢰의 직접 적는 자재(사급 · 시킨 메탈마스크)와 그 입고 — 견적이 없으면 빈 목록. */
export async function loadSmtSupplied(
  orderRowId: bigint,
  quote: SmtSuppliedQuote | null,
  stencilCase: SmtStencilCase | null = null,
): Promise<AdminSmtSuppliedType[]> {
  if (quote === null) return [];
  const expects = expectedSmtSupplied(quote.processes, needsSuppliedPartLines(quote.processes) ? await suppliedPartLinesFor(quote) : 0);
  if (expects.length === 0) return [];
  const events = await prisma.spSmtSupplied.findMany({
    where: { orderRefId: orderRowId },
    orderBy: { id: 'asc' },
    select: { kind: true, action: true, note: true, actor: true, createdAt: true },
  });
  return resolveSmtSupplied(expects, events, stencilCase);
}
