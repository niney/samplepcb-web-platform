import type { Prisma } from '@prisma/client';
import { SMT_PART_KINDS } from '@sp/api-contract';
import type { AdminSmtSuppliedType, AdminSmtSupplyModeType, SmtPartKind, SmtSuppliedReason } from '@sp/api-contract';
import { prisma } from './prisma';

// ── SMT 의뢰의 직접 적는 자재 — 사급(§13.13) · 시킨 메탈마스크(§19) · 진행 건 없는 PCB(§34.4) (docs/SMARTSMT_INTEGRATION.md) ──────
// 트랙에 맡긴 파트(PCB · 메탈마스크 · 부품)의 입고는 그 트랙의 입고 확인을 읽는다(lib/smartsmt-materials.ts). 읽을 데가 없는 자재는 담당자가 적는다(sp_smt_supplied).
//   · 무엇이 사급인가는 견적서가 말한다 — 조립(smt)은 시켰는데 공정 목록에 없는 파트, 그리고 부품을 시켰어도 사급으로 표시된 줄.
//   · 시킨 메탈마스크(in_house)는 협력 Case 가 말한다(tracked) — 여기서는 "받지 않음"(보유한 것 재사용)만, 그것도 발주 전에만 적는다.
//     Case 가 없는 의뢰(제조 파일 없음 · 재사용 · 옛 의뢰)는 입고도 여기서 적는다. 이미 적은 기록은 나중에 Case 가 생겨도 그대로 선다.
//     메탈마스크는 시켰거나(in_house) 안 시켰거나(not_ordered) 둘 중 하나라 종류(kind)마다 기록이 섞이지 않는다.
//   · 시킨 PCB 는 **협력 Case 가 없을 때만**(제작 규격이 STENCIL 이라 만들지 않았다 · 제조 파일이 없다) 같은 방식으로 적는다 — 그 전에는 입고를 적을 데가
//     없어 끝까지 「진행 건 없음」으로 남고 생산을 사유로 넘겨야 했다(§34.4). Case 가 있으면 그 Case 의 입고 확인만 본다.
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

// ── 고객이 통째로 보내는 자재 (§25) ──────────────────────────────────────────────────────────
// 견적서의 공정 목록(processes)은 고객이 메탈마스크 · 부품을 직접 보내도 그 품목을 그대로 싣는다(그 공정을 "쓰는" 의뢰다).
// 우리에게는 시킬 일이 없는 품목이다 — 협력사 Case 를 만들지 않고 사급으로 받아야 한다. 그래서 공정 목록을 읽는 곳은 모두
// orderedSmtProcesses 를 거친다: 고객 제공(metal_mask_supply CUSTOMER) 메탈마스크 · 줄이 모두 고객 제공인 부품을 뺀 공정.
// 기존 것 재사용(REUSE)은 빼지 않는다 — 시킨 메탈마스크(in_house)로 두고 담당자가 「받지 않음」으로 닫는다(§19).

/** 견적서에서 뽑아 sp_smt_quote 에 둔 조달 칸. */
export interface SmtSupplyFacts {
  metalMaskSupply: string | null;
  partsCustomerAll: boolean;
}
/** 공정 목록과 조달 칸 — 견적 행에서 함께 읽는다. */
export interface SmtSupplySource extends SmtSupplyFacts {
  processes: Prisma.JsonValue | null;
}
/** 견적 행에서 함께 읽을 칸(prisma select). */
export const SMT_SUPPLY_SELECT = { processes: true, metalMaskSupply: true, partsCustomerAll: true } as const;

/** 순수 — 견적서 → 조달 칸. PARTS 블록이 고객 제공이라 말할 때만 부품 전부 사급이다(마이그레이션의 채우기와 같은 판정). */
export function smtSupplyFactsOf(envelope: unknown): SmtSupplyFacts {
  const root = asRecord(envelope);
  const supply = asRecord(root.header).metal_mask_supply;
  const blocks: unknown = asRecord(asRecord(root.quote).integrated).blocks;
  const parts = asRecord((Array.isArray(blocks) ? blocks : []).find((entry) => asRecord(entry).block === 'PARTS'));
  return {
    metalMaskSupply: typeof supply === 'string' && supply !== '' ? supply.slice(0, 16) : null,
    partsCustomerAll: parts.reason === 'CUSTOMER_SUPPLIED',
  };
}

/** 견적서 글 → 조달 칸. 읽을 수 없는 글이면 고객 제공이 없는 것으로 본다. */
export function smtSupplyFactsOfText(text: string): SmtSupplyFacts {
  try {
    return smtSupplyFactsOf(JSON.parse(text));
  } catch {
    return { metalMaskSupply: null, partsCustomerAll: false };
  }
}

/** 순수 — 고객이 통째로 보내는 품목. */
export const customerSuppliedKinds = (facts: SmtSupplyFacts): SmtPartKind[] => [
  ...(facts.metalMaskSupply === 'CUSTOMER' ? (['stencil'] as const) : []),
  ...(facts.partsCustomerAll ? (['parts'] as const) : []),
];

/** 모든 공정 — 공정 목록이 없는 견적서는 전부 시킨 것이다. */
const ALL_PROCESSES: readonly string[] = [...SMT_PART_KINDS, 'smt'];

/**
 * 순수 — 우리가 맡을 공정: 견적서의 공정 목록에서 고객이 통째로 보내는 품목을 뺀다. 뺄 것이 없으면 받은 값 그대로(null = 전부).
 * 공정 목록을 읽는 함수(requestedSmtKinds · expectedSmtSupplied · smtSupplyModes …)에는 이것을 넘긴다.
 */
export function orderedSmtProcesses(source: SmtSupplySource | null | undefined): Prisma.JsonValue | null {
  if (source === null || source === undefined) return null;
  const drop: readonly string[] = customerSuppliedKinds(source);
  if (drop.length === 0) return source.processes;
  const listed = Array.isArray(source.processes) ? source.processes : ALL_PROCESSES;
  return listed.filter((item) => !(typeof item === 'string' && drop.includes(item)));
}

/**
 * 순수 — 견적서의 공정 목록과 사급 부품 줄 수 → 직접 적을 자재.
 * 공정 목록이 없는 견적서는 전부 시킨 것으로 본다(견적서의 규칙). 조립을 시키지 않은 의뢰에는 사급이 없다 —
 * 시킨 메탈마스크 · PCB 는 조립과 상관없이 싣는다(만들어 들여야 하는 것은 같다). hasPcbCase — PCB 의 협력 Case 가 살아 있으면 싣지 않는다.
 */
export function expectedSmtSupplied(
  processes: Prisma.JsonValue | null | undefined,
  suppliedPartLines: number | null | undefined,
  hasPcbCase = true,
): SmtSuppliedExpect[] {
  const listed = Array.isArray(processes) ? processes.filter((item): item is string => typeof item === 'string') : null;
  const assembled = isSmtAssembled(processes);
  const out: SmtSuppliedExpect[] = [];
  for (const kind of SMT_PART_KINDS) {
    const ordered = listed === null || listed.includes(kind);
    if (ordered && (kind === 'stencil' || (kind === 'pcb' && !hasPcbCase))) out.push({ kind, reason: 'in_house', lines: null });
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
 * processes 는 우리가 맡을 공정(orderedSmtProcesses)이다. 시킨 메탈마스크가 기존 것 재사용(REUSE)이면 '재사용'이라 말한다(§25).
 */
export function smtSupplyModes(
  processes: Prisma.JsonValue | null | undefined,
  suppliedPartLines: number | null | undefined,
  metalMaskSupply: string | null = null,
): AdminSmtSupplyModeType[] {
  const listed = Array.isArray(processes) ? processes : null;
  const supplied = expectedSmtSupplied(processes, suppliedPartLines);
  return SUPPLY_ORDER.map((kind): AdminSmtSupplyModeType => {
    const entry = supplied.find((expect) => expect.kind === kind);
    if (entry?.reason === 'customer_lines') return { kind, mode: 'partial', customerLines: entry.lines };
    if (entry?.reason === 'not_ordered') return { kind, mode: 'customer', customerLines: null };
    if (!(listed === null || listed.includes(kind))) return { kind, mode: 'none', customerLines: null };
    return { kind, mode: kind === 'stencil' && metalMaskSupply === 'REUSE' ? 'reuse' : 'turnkey', customerLines: null };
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
    const mask = expect.reason === 'in_house' && expect.kind === 'stencil' ? stencilCase : null;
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
      tracked: mask !== null,
      waivable: status === 'waiting' && mask?.poIssued !== true,
    };
  });
}

export interface SmtSuppliedQuote extends SmtSupplySource {
  id: bigint;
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

/** 시킨 메탈마스크 · PCB 를 이미 입고 확인 · 받지 않음으로 적었는가(마지막 기록 기준). */
export async function isSmtInHouseSettled(orderRowId: bigint, kind: 'pcb' | 'stencil'): Promise<boolean> {
  const last = await prisma.spSmtSupplied.findFirst({
    where: { orderRefId: orderRowId, kind },
    orderBy: { id: 'desc' },
    select: { action: true },
  });
  return last?.action === 'received' || last?.action === 'waived';
}

/**
 * 의뢰의 직접 적는 자재(사급 · 시킨 메탈마스크 · Case 없는 PCB)와 그 입고 — 견적이 없으면 빈 목록. cases — 메탈마스크와 PCB 의 살아 있는 협력 Case.
 */
export async function loadSmtSupplied(
  orderRowId: bigint,
  quote: SmtSuppliedQuote | null,
  cases: { stencil: SmtStencilCase | null; pcb: boolean },
): Promise<AdminSmtSuppliedType[]> {
  if (quote === null) return [];
  const processes = orderedSmtProcesses(quote);
  const expects = expectedSmtSupplied(processes, needsSuppliedPartLines(processes) ? await suppliedPartLinesFor(quote) : 0, cases.pcb);
  if (expects.length === 0) return [];
  const events = await prisma.spSmtSupplied.findMany({
    where: { orderRefId: orderRowId },
    orderBy: { id: 'asc' },
    select: { kind: true, action: true, note: true, actor: true, createdAt: true },
  });
  return resolveSmtSupplied(expects, events, cases.stencil);
}
