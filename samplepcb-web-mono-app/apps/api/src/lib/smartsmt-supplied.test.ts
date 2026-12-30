import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleEnvelope } from './smartsmt-sample';

// SMT 의뢰의 사급 자재 — 무엇이 사급인가 · 기록에서 지금 상태(docs §13.13). DB 는 흉내다.
const { db } = vi.hoisted(() => ({
  db: {
    spSmtQuote: { findUnique: vi.fn(), updateMany: vi.fn() },
    spSmtSupplied: { findMany: vi.fn() },
  },
}));
vi.mock('./prisma', () => ({ prisma: db }));

const {
  customerSuppliedKinds,
  expectedSmtSupplied,
  loadSmtSupplied,
  orderedSmtProcesses,
  smtSupplyFactsOf,
  smtSupplyFactsOfText,
  needsSuppliedPartLines,
  resolveSmtSupplied,
  smtSupplyModes,
  suppliedPartLinesFor,
  suppliedPartLinesOf,
  suppliedPartLinesOfText,
} = await import('./smartsmt-supplied');

/** 고객이 통째로 보내는 자재가 없는 견적(§25). */
const noSupply = { metalMaskSupply: null, partsCustomerAll: false };

const event = (kind: string, action: string, minute: number, note: string | null = null) => ({
  kind,
  action,
  note,
  actor: 'admin',
  createdAt: new Date(Date.UTC(2026, 11, 5, 1, minute)),
});

/** 견본 견적서의 PARTS 블록에 사급 줄 수를 적는다. */
const withCustomerLines = (count: unknown): unknown => {
  const envelope = buildSampleEnvelope({ review: true }) as { quote: { integrated: { blocks: Record<string, unknown>[] } } };
  const block = envelope.quote.integrated.blocks.find((entry) => entry.block === 'PARTS');
  if (block === undefined) throw new Error('fixture');
  block.detail = { ...(block.detail as Record<string, unknown> | undefined), customer_line_count: count };
  return envelope;
};

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtQuote.findUnique.mockResolvedValue(null);
  db.spSmtQuote.updateMany.mockResolvedValue({ count: 1 });
  db.spSmtSupplied.findMany.mockResolvedValue([]);
});

describe('요청 조달 방식(견적관리 목록, §15)', () => {
  const modes = (processes: string[] | null, lines: number | null = 0): string[] =>
    smtSupplyModes(processes, lines).map((item) => `${item.kind}:${item.mode}`);

  it('시킨 것은 도급, 조립만 시킨 것은 사급 — PCB · 전자부품 · 메탈마스크 순서', () => {
    expect(modes(['pcb', 'parts', 'stencil', 'smt'])).toEqual(['pcb:turnkey', 'parts:turnkey', 'stencil:turnkey']);
    expect(modes(['smt'])).toEqual(['pcb:customer', 'parts:customer', 'stencil:customer']);
    expect(modes(['pcb', 'parts', 'smt'])).toEqual(['pcb:turnkey', 'parts:turnkey', 'stencil:customer']);
    // 공정 목록이 없는 견적서는 전부 시킨 것이다.
    expect(modes(null)).toEqual(['pcb:turnkey', 'parts:turnkey', 'stencil:turnkey']);
  });

  it('부품을 시켰는데 고객이 보내는 줄이 있으면 일부 사급 — 줄 수를 함께 준다', () => {
    expect(smtSupplyModes(['pcb', 'parts', 'stencil', 'smt'], 3)[1]).toEqual({ kind: 'parts', mode: 'partial', customerLines: 3 });
  });

  it('조립도 시키지 않았으면 안 시킨 품목은 해당 없음이다 — 고객이 보낼 일이 없다', () => {
    expect(modes(['pcb'])).toEqual(['pcb:turnkey', 'parts:none', 'stencil:none']);
    expect(modes(['pcb', 'parts'], 2)).toEqual(['pcb:turnkey', 'parts:turnkey', 'stencil:none']);
  });

  it('사급 줄 수는 부품과 조립을 함께 시킨 견적에서만 읽는다', () => {
    expect(needsSuppliedPartLines(['parts', 'smt'])).toBe(true);
    expect(needsSuppliedPartLines(null)).toBe(true);
    expect(needsSuppliedPartLines(['smt'])).toBe(false);
    expect(needsSuppliedPartLines(['parts'])).toBe(false);
  });
});

describe('무엇이 사급인가', () => {
  it('조립은 시켰는데 공정 목록에 없는 파트는 고객이 보낸다', () => {
    expect(expectedSmtSupplied(['smt'], 0)).toEqual([
      { kind: 'pcb', reason: 'not_ordered', lines: null },
      { kind: 'stencil', reason: 'not_ordered', lines: null },
      { kind: 'parts', reason: 'not_ordered', lines: null },
    ]);
    expect(expectedSmtSupplied(['pcb', 'stencil', 'smt'], 0)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }, { kind: 'parts', reason: 'not_ordered', lines: null }]);
    expect(expectedSmtSupplied(['pcb', 'parts', 'smt'], 0)).toEqual([{ kind: 'stencil', reason: 'not_ordered', lines: null }]);
  });

  it('시킨 PCB 는 협력 Case 가 없을 때만 싣는다(§34.4) — 조립을 시키지 않았어도, 공정 목록이 없어도', () => {
    const pcb = { kind: 'pcb', reason: 'in_house', lines: null };
    expect(expectedSmtSupplied(['pcb', 'parts', 'smt'], 0, false)).toEqual([pcb, { kind: 'stencil', reason: 'not_ordered', lines: null }]);
    expect(expectedSmtSupplied(['pcb'], 0, false)).toEqual([pcb]);
    expect(expectedSmtSupplied(null, 0, false)).toEqual([pcb, { kind: 'stencil', reason: 'in_house', lines: null }]);
    expect(expectedSmtSupplied(['pcb'], 0, true)).toEqual([]);
    // 시키지 않은 PCB 는 Case 가 없어도 고객이 보낸다.
    expect(expectedSmtSupplied(['parts', 'stencil', 'smt'], 0, false)[0]).toEqual({ kind: 'pcb', reason: 'not_ordered', lines: null });
  });

  it('시킨 메탈마스크는 samplepcb 가 들인다(in_house, §19) — 조립을 시키지 않았어도 싣는다', () => {
    expect(expectedSmtSupplied(['pcb', 'parts', 'stencil', 'smt'], 0)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }]);
    expect(expectedSmtSupplied(['stencil'], 0)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }]);
    expect(expectedSmtSupplied(['pcb', 'parts'], 0)).toEqual([]);
  });

  it('부품을 시켰어도 사급 줄이 있으면 그 줄은 고객이 보낸다 — 시키지 않았으면 줄 수를 따지지 않는다', () => {
    expect(expectedSmtSupplied(['pcb', 'parts', 'stencil', 'smt'], 3)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }, { kind: 'parts', reason: 'customer_lines', lines: 3 }]);
    expect(expectedSmtSupplied(['pcb', 'stencil', 'smt'], 3)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }, { kind: 'parts', reason: 'not_ordered', lines: null }]);
    expect(expectedSmtSupplied(['pcb', 'parts', 'stencil', 'smt'], null)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }]);
  });

  it('공정 목록이 없는 견적서는 전부 시킨 것 — 조립을 시키지 않은 의뢰에는 사급이 없다', () => {
    expect(expectedSmtSupplied(null, 0)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }]);
    expect(expectedSmtSupplied(null, 2)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }, { kind: 'parts', reason: 'customer_lines', lines: 2 }]);
    expect(expectedSmtSupplied(['pcb', 'parts'], 2)).toEqual([]);
    // 문자열이 아닌 값은 뺀다.
    expect(expectedSmtSupplied(['smt', 3, null, 'pcb', 'parts', 'stencil'], 0)).toEqual([{ kind: 'stencil', reason: 'in_house', lines: null }]);
  });

  it('견적서의 PARTS 블록에서 사급 줄 수를 뽑는다 — 없거나 수가 아니면 0', () => {
    expect(suppliedPartLinesOf(withCustomerLines(4))).toBe(4);
    expect(suppliedPartLinesOf(withCustomerLines(0))).toBe(0);
    expect(suppliedPartLinesOf(withCustomerLines('4'))).toBe(0);
    expect(suppliedPartLinesOf(withCustomerLines(-1))).toBe(0);
    expect(suppliedPartLinesOf(buildSampleEnvelope())).toBe(0);
    expect(suppliedPartLinesOf(null)).toBe(0);
    expect(suppliedPartLinesOfText(JSON.stringify(withCustomerLines(2)))).toBe(2);
    expect(suppliedPartLinesOfText('{깨진 글')).toBe(0);
  });
});

describe('기록에서 지금 상태', () => {
  const expects = expectedSmtSupplied(['smt'], 0);

  it('종류마다 마지막 줄이 말한다 — 기록이 없으면 입고 대기', () => {
    const rows = resolveSmtSupplied(expects, [event('pcb', 'received', 1, '22장'), event('stencil', 'waived', 2, '보유 마스크')]);
    expect(rows).toEqual([
      { kind: 'pcb', reason: 'not_ordered', lines: null, status: 'received', at: '2026-12-05T01:01:00.000Z', by: 'admin', note: '22장', tracked: false, waivable: false },
      { kind: 'stencil', reason: 'not_ordered', lines: null, status: 'waived', at: '2026-12-05T01:02:00.000Z', by: 'admin', note: '보유 마스크', tracked: false, waivable: false },
      { kind: 'parts', reason: 'not_ordered', lines: null, status: 'waiting', at: null, by: null, note: null, tracked: false, waivable: true },
    ]);
  });

  it('되돌리면 다시 입고 대기 — 그 뒤에 다시 적으면 새 기록이 말한다', () => {
    const undone = resolveSmtSupplied(expects, [event('pcb', 'received', 1, '22장'), event('pcb', 'undone', 2)]);
    expect(undone[0]).toMatchObject({ kind: 'pcb', status: 'waiting', at: null, by: null, note: null });
    const again = resolveSmtSupplied(expects, [event('pcb', 'received', 1), event('pcb', 'undone', 2), event('pcb', 'received', 3, '다시 셈')]);
    expect(again[0]).toMatchObject({ status: 'received', at: '2026-12-05T01:03:00.000Z', note: '다시 셈' });
  });

  it('받을 자재가 아닌 종류의 기록 · 모르는 일은 보이지 않는다', () => {
    const rows = resolveSmtSupplied([{ kind: 'pcb', reason: 'not_ordered', lines: null }], [event('parts', 'received', 1), event('pcb', 'lost', 2)]);
    expect(rows).toEqual([{ kind: 'pcb', reason: 'not_ordered', lines: null, status: 'waiting', at: null, by: null, note: null, tracked: false, waivable: true }]);
  });
});

describe('협력 Case 가 있는 메탈마스크(§19)', () => {
  const expects = expectedSmtSupplied(['pcb', 'stencil', 'smt'], 0);
  const stencilOf = (events: Parameters<typeof resolveSmtSupplied>[1], poIssued: boolean) =>
    resolveSmtSupplied(expects, events, { poIssued }).find((row) => row.kind === 'stencil');

  it('입고 대기면 그 Case 가 말한다(tracked) — 받지 않음은 발주 전에만', () => {
    expect(stencilOf([], false)).toMatchObject({ reason: 'in_house', status: 'waiting', tracked: true, waivable: true });
    expect(stencilOf([], true)).toMatchObject({ status: 'waiting', tracked: true, waivable: false });
    // 이미 적은 기록은 Case 가 생겨도 그대로 선다.
    expect(stencilOf([event('stencil', 'received', 1)], false)).toMatchObject({ status: 'received', tracked: true, waivable: false });
    // 사급 자재 · Case 없는 PCB 와는 상관없다.
    expect(resolveSmtSupplied(expects, [], { poIssued: true }).find((row) => row.kind === 'parts')).toMatchObject({ tracked: false, waivable: true });
    const [pcb] = resolveSmtSupplied(expectedSmtSupplied(['pcb', 'stencil'], 0, false), [], { poIssued: true });
    expect(pcb).toMatchObject({ kind: 'pcb', reason: 'in_house', tracked: false, waivable: true });
  });
});

/** PCB 는 협력 Case 가 있다 — 여기 나오지 않는다. */
const WITH_PCB = { stencil: null, pcb: true };

describe('의뢰의 사급 자재 읽기', () => {
  it('견적이 없거나 받을 자재가 없으면 기록을 읽지 않는다', async () => {
    expect(await loadSmtSupplied(7n, null, WITH_PCB)).toEqual([]);
    expect(await loadSmtSupplied(7n, { id: 70n, ...noSupply, processes: ['pcb', 'parts'], suppliedPartLines: 0 }, WITH_PCB)).toEqual([]);
    expect(db.spSmtSupplied.findMany).not.toHaveBeenCalled();
  });

  it('기록을 오래된 것부터 읽어 지금 상태를 준다', async () => {
    db.spSmtSupplied.findMany.mockResolvedValue([event('pcb', 'received', 1)]);
    const rows = await loadSmtSupplied(7n, { id: 70n, ...noSupply, processes: ['parts', 'stencil', 'smt'], suppliedPartLines: 2 }, WITH_PCB);
    expect(rows).toEqual([
      { kind: 'pcb', reason: 'not_ordered', lines: null, status: 'received', at: '2026-12-05T01:01:00.000Z', by: 'admin', note: null, tracked: false, waivable: false },
      // 시킨 메탈마스크 — 협력 Case 가 없으면 여기서 적는다(§19).
      { kind: 'stencil', reason: 'in_house', lines: null, status: 'waiting', at: null, by: null, note: null, tracked: false, waivable: true },
      { kind: 'parts', reason: 'customer_lines', lines: 2, status: 'waiting', at: null, by: null, note: null, tracked: false, waivable: true },
    ]);
    expect(db.spSmtSupplied.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orderRefId: 7n }, orderBy: { id: 'asc' } }));
    // 칸이 채워져 있으면 견적서를 읽지 않는다.
    expect(db.spSmtQuote.findUnique).not.toHaveBeenCalled();
  });

  it('사급 줄 수 칸이 비어 있으면 견적서에서 뽑아 채운다 — 부품을 시킨 견적에서만', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ envelope: JSON.stringify(withCustomerLines(5)) });
    const rows = await loadSmtSupplied(7n, { id: 70n, ...noSupply, processes: ['pcb', 'parts', 'smt'], suppliedPartLines: null }, WITH_PCB);
    expect(rows).toEqual([
      { kind: 'stencil', reason: 'not_ordered', lines: null, status: 'waiting', at: null, by: null, note: null, tracked: false, waivable: true },
      { kind: 'parts', reason: 'customer_lines', lines: 5, status: 'waiting', at: null, by: null, note: null, tracked: false, waivable: true },
    ]);
    expect(db.spSmtQuote.updateMany).toHaveBeenCalledWith({ where: { id: 70n, suppliedPartLines: null }, data: { suppliedPartLines: 5 } });

    vi.clearAllMocks();
    await loadSmtSupplied(7n, { id: 70n, ...noSupply, processes: ['pcb', 'stencil', 'smt'], suppliedPartLines: null }, WITH_PCB);
    expect(db.spSmtQuote.findUnique).not.toHaveBeenCalled();
  });

  it('시킨 PCB 에 Case 가 없으면 적은 입고를 읽는다(§34.4)', async () => {
    db.spSmtSupplied.findMany.mockResolvedValue([event('pcb', 'received', 1, '고객이 보낸 PCB')]);
    const quote = { id: 70n, ...noSupply, processes: ['pcb', 'stencil', 'smt'], suppliedPartLines: 0 };
    const pcbOf = async (pcb: boolean) => (await loadSmtSupplied(7n, quote, { stencil: null, pcb })).find((row) => row.kind === 'pcb');
    expect(await pcbOf(false)).toMatchObject({ reason: 'in_house', status: 'received', note: '고객이 보낸 PCB' });
    expect(await pcbOf(true), 'Case 가 있으면 그 Case 의 입고 확인만 본다').toBeUndefined();
  });

  it('채우지 못해도 값은 준다 — 지워진 견적은 0', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ envelope: JSON.stringify(withCustomerLines(1)) });
    db.spSmtQuote.updateMany.mockRejectedValue(new Error('db'));
    expect(await suppliedPartLinesFor({ id: 70n, ...noSupply, processes: null, suppliedPartLines: null })).toBe(1);
    db.spSmtQuote.findUnique.mockResolvedValue(null);
    expect(await suppliedPartLinesFor({ id: 70n, ...noSupply, processes: null, suppliedPartLines: null })).toBe(0);
    expect(await suppliedPartLinesFor({ id: 70n, ...noSupply, processes: null, suppliedPartLines: 9 })).toBe(9);
  });
});

describe('고객이 통째로 보내는 자재(§25)', () => {
  const envelopeWith = (metalMaskSupply: unknown, partsReason: string | null) => ({
    header: { metal_mask_supply: metalMaskSupply },
    quote: {
      integrated: {
        blocks: [
          { block: 'PCB', included: true, reason: 'KIND_NOT_PRICED' },
          ...(partsReason === null ? [] : [{ block: 'PARTS', included: partsReason !== 'CUSTOMER_SUPPLIED', reason: partsReason }]),
          { block: 'SHIPPING', included: true, reason: null },
        ],
      },
    },
  });

  it('견적서에서 메탈마스크 조달 · 부품 전부 고객 제공을 뽑는다', () => {
    expect(smtSupplyFactsOf(envelopeWith('CUSTOMER', 'QTY_UNVERIFIED'))).toEqual({ metalMaskSupply: 'CUSTOMER', partsCustomerAll: false });
    expect(smtSupplyFactsOf(envelopeWith('TURNKEY', 'CUSTOMER_SUPPLIED'))).toEqual({ metalMaskSupply: 'TURNKEY', partsCustomerAll: true });
    // 부품을 안 시킨 견적(NOT_ORDERED)은 고객 제공 블록이 아니다 — 공정 목록이 이미 말한다.
    expect(smtSupplyFactsOf(envelopeWith('REUSE', 'NOT_ORDERED'))).toEqual({ metalMaskSupply: 'REUSE', partsCustomerAll: false });
    expect(smtSupplyFactsOf(envelopeWith(null, null))).toEqual({ metalMaskSupply: null, partsCustomerAll: false });
    expect(smtSupplyFactsOfText('not json')).toEqual({ metalMaskSupply: null, partsCustomerAll: false });
  });

  it('우리가 맡을 공정 — 고객 제공 메탈마스크 · 부품을 뺀다. 재사용은 빼지 않는다', () => {
    const all = ['pcb', 'parts', 'stencil', 'smt'];
    expect(orderedSmtProcesses({ processes: all, ...noSupply })).toBe(all);
    expect(orderedSmtProcesses({ processes: all, metalMaskSupply: 'CUSTOMER', partsCustomerAll: false })).toEqual(['pcb', 'parts', 'smt']);
    expect(orderedSmtProcesses({ processes: all, metalMaskSupply: 'TURNKEY', partsCustomerAll: true })).toEqual(['pcb', 'stencil', 'smt']);
    expect(orderedSmtProcesses({ processes: all, metalMaskSupply: 'REUSE', partsCustomerAll: false })).toBe(all);
    // 공정 목록이 없는 견적서는 전부 시킨 것 — 뺄 것이 있으면 목록을 만들어 뺀다.
    expect(orderedSmtProcesses({ processes: null, metalMaskSupply: 'CUSTOMER', partsCustomerAll: true })).toEqual(['pcb', 'smt']);
    expect(orderedSmtProcesses({ processes: null, ...noSupply })).toBeNull();
    expect(orderedSmtProcesses(null)).toBeNull();
    expect(customerSuppliedKinds({ metalMaskSupply: 'CUSTOMER', partsCustomerAll: true })).toEqual(['stencil', 'parts']);
  });

  it('고객 제공은 사급으로 받는다 — 조달 방식 · 받을 자재가 같은 말을 한다', () => {
    const processes = orderedSmtProcesses({ processes: ['pcb', 'parts', 'stencil', 'smt'], metalMaskSupply: 'CUSTOMER', partsCustomerAll: true });
    expect(smtSupplyModes(processes, 141).map((item) => `${item.kind}:${item.mode}`)).toEqual(['pcb:turnkey', 'parts:customer', 'stencil:customer']);
    expect(expectedSmtSupplied(processes, 141)).toEqual([
      { kind: 'stencil', reason: 'not_ordered', lines: null },
      { kind: 'parts', reason: 'not_ordered', lines: null },
    ]);
    // 기존 것 재사용 — 만들지 않지만 시킨 메탈마스크(받지 않음으로 닫는다)로 둔다.
    expect(smtSupplyModes(['pcb', 'parts', 'stencil', 'smt'], 0, 'REUSE')[2]).toEqual({ kind: 'stencil', mode: 'reuse', customerLines: null });
  });

  it('고객 제공 메탈마스크는 사급 입고로 기다린다', async () => {
    db.spSmtSupplied.findMany.mockResolvedValue([]);
    const rows = await loadSmtSupplied(7n, { id: 70n, processes: ['pcb', 'parts', 'stencil', 'smt'], metalMaskSupply: 'CUSTOMER', partsCustomerAll: false, suppliedPartLines: 0 }, WITH_PCB);
    expect(rows).toEqual([
      { kind: 'stencil', reason: 'not_ordered', lines: null, status: 'waiting', at: null, by: null, note: null, tracked: false, waivable: true },
    ]);
  });
});
