import { describe, expect, it } from 'vitest';
import {
  SMARTSMT_SOURCE_KEY,
  applySmartsmtDraft,
  applySmartsmtReview,
  applySmartsmtTrackAmounts,
  computeSmartsmtParts,
  computeSmartsmtSheet,
  confirmedPartsCase,
  pickSmartsmtSheetEdits,
  readSmartsmtPartLineEdits,
  readSmartsmtPcbSpecSource,
  readSmartsmtSource,
  readSmartsmtSheetInput,
  smartsmtAddonDefault,
  smartsmtPartLineAmount,
  smartsmtPartsGap,
  smartsmtPartsGapText,
  smartsmtStencilTwice,
  smartsmtStencilTwiceText,
} from '@sp/api-contract';
import type { SmartsmtPartsPurchaseType, SmartsmtSheetEdits, SmartsmtSheetInput } from '@sp/api-contract';
import { buildSampleEnvelope } from './smartsmt-sample';

// 관리자 확정의 계산 — 항목 금액에서 합계를 낸다(계약 smartsmt-review.ts). 순수 함수만 본다.
// 기대값은 2026-11-18~19 에 실제로 받은 견적서 3건의 숫자다(SmartSMT 화면의 공급가액 · 부가세 · 최종합계와 같다).

const NONE = { lineAmounts: {}, blockAmounts: {}, partLines: {} };
const rates = { indirect: 8, profit: 10, vat: 10 };

describe('SmartSMT 견적 계산 — 항목에서 합계로', () => {
  it('구매에서 뺀 줄(EXCLUDED)은 금액이 비어 있어도 가격 없는 부품이 아니다(§29.6)', () => {
    const envelope = { quote: { integrated: { blocks: [{ block: 'PARTS', included: true, amount: 100, detail: { lines: [
      { refs: ['R1'], qty: 1, unit_price: 100, amount: 100, match: 'MATCHED' },
      { refs: [], qty: 6, unit_price: null, amount: null, match: 'EXCLUDED' },
      { refs: ['U1'], qty: 6, unit_price: null, amount: null, match: 'REVIEW' },
    ] } }] } } };
    expect(computeSmartsmtParts(readSmartsmtSheetInput(envelope), NONE).unpricedCount).toBe(1);
  });

  it('실제 견적(PCB+부품+SMT): 줄 합 873,750 → 공급가액 1,944,500 · 부가세 194,450 · 합계 2,138,950', () => {
    const input: SmartsmtSheetInput = {
      lines: [
        { code: 'SMT', amount: 790000 },
        { code: 'POST-01', amount: 83750 },
        { code: 'SMT-P03', amount: null },
      ],
      blocks: [
        { block: 'PCB', included: true, amount: 61000 },
        { block: 'PARTS', included: true, amount: 845485 },
        { block: 'SHIPPING', included: true, amount: null },
      ],
      partLines: [],
      rates,
    };
    expect(computeSmartsmtSheet(input, NONE)).toMatchObject({
      directCost: 873750,
      indirectCost: 69900,
      profit: 94365,
      smtSupplyPrice: 1038015,
      blockSum: 906485,
      supplyPrice: 1944500,
      vat: 194450,
      total: 2138950,
      unknownLines: ['SMT-P03'],
      unknownBlocks: ['SHIPPING'],
      complete: false,
    });
  });

  it('반올림 — 간접비 24,302.4 → 24,302, 부가세 103,801.5 → 103,802', () => {
    const small = computeSmartsmtSheet({ lines: [{ code: 'A', amount: 303780 }], blocks: [], partLines: [], rates }, NONE);
    expect(small).toMatchObject({ indirectCost: 24302, profit: 32808, smtSupplyPrice: 360890 });
    const smtOnly = computeSmartsmtSheet({ lines: [{ code: 'A', amount: 873750 }], blocks: [], partLines: [], rates }, NONE);
    expect(smtOnly).toMatchObject({ supplyPrice: 1038015, vat: 103802, total: 1141817, complete: true });
  });

  it('고친 금액이 SmartSMT 금액을 덮고, 빈 항목을 채우면 확정할 수 있다', () => {
    const input = readSmartsmtSheetInput(buildSampleEnvelope({ review: true }));
    const before = computeSmartsmtSheet(input, NONE);
    expect(before).toMatchObject({ directCost: 120000, unknownLines: ['SMT-P03'], unknownBlocks: ['SHIPPING'], complete: false });

    const after = computeSmartsmtSheet(input, {
      lineAmounts: { 'STN-01': 100000, 'SMT-P03': 30000 },
      blockAmounts: { SHIPPING: 5000 },
      partLines: {},
    });
    expect(after).toMatchObject({
      directCost: 130000,
      indirectCost: 10400,
      profit: 14040,
      smtSupplyPrice: 154440,
      blockSum: 107360, // PCB 87,000 + 부품 15,360 + 배송 5,000
      supplyPrice: 261800,
      vat: 26180,
      total: 287980,
      unknownLines: [],
      unknownBlocks: [],
      complete: true,
    });
  });

  it('0원은 정한 금액이다 — 빈 항목으로 세지 않는다', () => {
    const input = readSmartsmtSheetInput(buildSampleEnvelope({ review: true }));
    const totals = computeSmartsmtSheet(input, { lineAmounts: { 'SMT-P03': 0 }, blockAmounts: { SHIPPING: 0 }, partLines: {} });
    expect(totals.complete).toBe(true);
    expect(totals.directCost).toBe(120000);
  });

  it('이 주문에서 사지 않는 블록은 합계에 들지 않고 빈 항목으로도 세지 않는다', () => {
    const totals = computeSmartsmtSheet(
      {
        lines: [{ code: 'A', amount: 1000 }],
        blocks: [
          { block: 'PCB', included: false, amount: null },
          { block: 'PARTS', included: false, amount: 999 },
        ],
        partLines: [],
        rates: { indirect: 0, profit: 0, vat: 10 },
      },
      NONE,
    );
    expect(totals).toMatchObject({ blockSum: 0, supplyPrice: 1000, vat: 100, total: 1100, complete: true });
  });

  it('이 견적에 없는 줄 · 사지 않는 블록 · 없는 부품 줄 · 빈 고침은 버린다', () => {
    const input = readSmartsmtSheetInput(buildSampleEnvelope({ review: true }));
    expect(
      pickSmartsmtSheetEdits(input, {
        lineAmounts: { 'STN-01': 1, 'NO-SUCH': 2 },
        blockAmounts: { SHIPPING: 3, GHOST: 4 },
        partLines: { 0: { qty: 60, unitPrice: null }, 1: { qty: null, unitPrice: null }, 99: { qty: 1, unitPrice: 1 } },
      }),
    ).toEqual({ lineAmounts: { 'STN-01': 1 }, blockAmounts: { SHIPPING: 3 }, partLines: { 0: { qty: 60, unitPrice: null } } });
  });

  it('견적서를 읽을 수 없어도 죽지 않는다 — 항목 없음, 요율은 0 · 0 · 10', () => {
    for (const broken of [null, 'x', {}, { quote: { lines: 'no', integrated: { blocks: 3 } }, header: { controls: null } }]) {
      const input = readSmartsmtSheetInput(broken);
      expect(input).toEqual({ lines: [], blocks: [], partLines: [], rates: { indirect: 0, profit: 0, vat: 10 } });
      expect(computeSmartsmtSheet(input, NONE)).toMatchObject({ total: 0, complete: true });
    }
  });

  it('요율은 견적서가 실어 온 값을 쓴다 — SmartSMT 가 바꾸면 그대로 반영된다', () => {
    const envelope = buildSampleEnvelope({ review: true }) as { header: { controls: Record<string, number> } };
    envelope.header.controls['markup.indirect_cost_rate'] = 5;
    envelope.header.controls['markup.profit_rate'] = 20;
    const totals = computeSmartsmtSheet(readSmartsmtSheetInput(envelope), NONE);
    expect(totals).toMatchObject({ directCost: 120000, indirectCost: 6000, profit: 25200, rates: { indirect: 5, profit: 20, vat: 10 } });
  });
});

// 12-31 실측(견적 #279, 제작 규격 STENCIL): PCB 블록 80,000원 · STN-01 0원. 메탈마스크 진행 건에 80,000원을 등록하자 합계가 783,509 → 888,053원이 되고 확정됐다.
describe('SmartSMT 메탈마스크 값이 두 번 들어간 견적(§34.3)', () => {
  const board = (over: { kind?: string; pcb?: number | null; included?: boolean; stencil?: number | null } = {}) => {
    const { kind = 'Stencil', pcb = 80000, included = true, stencil = 0 } = over;
    return {
      header: { user_edits: { pcb_spec_inputs: { currentKind: kind } } },
      quote: { lines: [{ code: 'STN-01', amount: stencil }, { code: 'SMT-P03', amount: 30000 }], integrated: { blocks: [{ block: 'PCB', included, amount: pcb }] } },
    };
  };
  const twiceOf = (envelope: unknown, edits: Partial<SmartsmtSheetEdits> = {}, tracked: Record<string, number | null> = {}, trackedLines: Record<string, number> = {}) =>
    smartsmtStencilTwice(envelope, applySmartsmtTrackAmounts(readSmartsmtSheetInput(envelope), { ...NONE, ...edits }, tracked, trackedLines), tracked);

  it('받은 PCB 금액을 그대로 둔 채 메탈마스크 줄에도 금액이 들어가면 두 금액을 준다 — 진행 건의 공급가든 직접 넣은 값이든', () => {
    expect(twiceOf(board(), {}, {}, { 'STN-01': 90000 })).toEqual({ pcb: 80000, stencil: 90000 });
    expect(twiceOf(board(), { lineAmounts: { 'STN-01': 70000 } })).toEqual({ pcb: 80000, stencil: 70000 });
    expect(smartsmtStencilTwiceText({ pcb: 80000, stencil: 70000 })).toMatch(/메탈마스크 값 80,000원을 PCB 금액으로 .* 메탈마스크 줄에도 70,000원이 .*PCB 를 만들지 않으면 PCB 금액을 0원으로 넣고, PCB 도 만들면 PCB 진행 건에서 가격을 확정해 주세요$/);
  });

  it('한 번만 들어갔거나 PCB 금액을 담당자가 정했으면 막지 않는다', () => {
    const mask = { 'STN-01': 80000 };
    expect(twiceOf(board()), '메탈마스크 줄은 0원 그대로').toBeNull();
    expect(twiceOf(board(), { lineAmounts: { 'STN-01': 0 } })).toBeNull();
    for (const pcb of [0, 79999, 120000]) expect(twiceOf(board(), { blockAmounts: { PCB: pcb } }, {}, mask), `PCB 를 ${String(pcb)}원으로 넣었다`).toBeNull();
    for (const pcb of [90000, 80000]) expect(twiceOf(board(), {}, { PCB: pcb }, mask), `PCB 진행 건의 확정가 ${String(pcb)}원 — 받은 금액과 같아도 정한 것이다`).toBeNull();
    expect(twiceOf(board(), {}, { PCB: null }, mask), 'PCB 진행 건이 확정 전 — 다른 까닭으로 막힌다').toBeNull();
    for (const over of [{ pcb: 0 }, { pcb: null }, { included: false }]) expect(twiceOf(board(over), {}, {}, mask)).toBeNull();
  });

  it('받은 것과 똑같은 PCB 금액을 직접 넣은 것은 정한 것이 아니다 — 메탈마스크 값이 그대로 두 번 들어 있다', () => {
    expect(twiceOf(board(), { blockAmounts: { PCB: 80000 } }, {}, { 'STN-01': 80000 })).toEqual({ pcb: 80000, stencil: 80000 });
    expect(twiceOf(board(), { blockAmounts: { PCB: 80000 } }), '메탈마스크 줄은 0원 그대로').toBeNull();
  });

  it('제작 규격이 STENCIL 이 아니거나 SmartSMT 가 메탈마스크 줄에 값을 실어 온 견적은 묻지 않는다', () => {
    const mask = { 'STN-01': 80000 };
    expect(twiceOf(board({ kind: 'Standard' }), {}, {}, mask)).toBeNull();
    for (const stencil of [60000, null]) expect(twiceOf(board({ stencil }), {}, {}, mask)).toBeNull();
    expect(twiceOf(null, {}, {}, mask)).toBeNull();
  });
});

describe('SmartSMT 부품 줄 — 수량 · 단가에서 부품 금액으로', () => {
  // 견본의 부품 줄(판 11 모양): R1 50×12=600 · C1 100×27.6=2,760 · U1 5×2,400=12,000 · J1 가격 없음 · R9 미실장(수량 0).
  const input = readSmartsmtSheetInput(buildSampleEnvelope({ review: true }));
  const edits = (partLines: Record<string, { qty: number | null; unitPrice: number | null }>) => ({ ...NONE, partLines });

  it('부품 줄을 읽는다 — 키는 줄 번호, 받은 줄의 합은 부품 금액과 같다', () => {
    expect(input.partLines).toEqual([
      { key: '0', qty: 50, unitPrice: 12, amount: 600 },
      { key: '1', qty: 100, unitPrice: 27.6, amount: 2760 },
      { key: '2', qty: 5, unitPrice: 2400, amount: 12000 },
      { key: '3', qty: 5, unitPrice: null, amount: null },
      { key: '4', qty: 0, unitPrice: null, amount: 0, excluded: true },
    ]);
    expect(computeSmartsmtParts(input, NONE)).toMatchObject({
      originalSum: 15360,
      sum: 15360,
      editedCount: 0,
      unpricedCount: 1,
      blockAmount: 15360,
    });
  });

  it('줄 금액 = round(수량 × 단가) — 고치지 않은 칸은 SmartSMT 값을 쓴다', () => {
    const [r1, c1, , j1, r9] = input.partLines;
    if (r1 === undefined || c1 === undefined || j1 === undefined || r9 === undefined) throw new Error('견본에 부품 줄이 없습니다');
    expect(smartsmtPartLineAmount(r1, undefined)).toBe(600);
    expect(smartsmtPartLineAmount(r1, { qty: null, unitPrice: null })).toBe(600);
    expect(smartsmtPartLineAmount(r1, { qty: 60, unitPrice: null })).toBe(720);
    expect(smartsmtPartLineAmount(r1, { qty: null, unitPrice: 10.5 })).toBe(525);
    expect(smartsmtPartLineAmount(c1, { qty: 7, unitPrice: 27.65 })).toBe(194); // 193.55 → 194
    // 가격 없는 줄 — 단가를 넣으면 금액이 생기고, 수량만 바꾸면 여전히 가격 없음.
    expect(smartsmtPartLineAmount(j1, undefined)).toBeNull();
    expect(smartsmtPartLineAmount(j1, { qty: null, unitPrice: 800 })).toBe(4000);
    expect(smartsmtPartLineAmount(j1, { qty: 10, unitPrice: null })).toBeNull();
    // 수량 0 은 0원(사지 않는다). 미실장 자리에 수량만 넣으면 가격 없음.
    expect(smartsmtPartLineAmount(r1, { qty: 0, unitPrice: null })).toBe(0);
    expect(smartsmtPartLineAmount(r9, { qty: null, unitPrice: 30 })).toBe(0);
    expect(smartsmtPartLineAmount(r9, { qty: 5, unitPrice: null })).toBeNull();
    expect(smartsmtPartLineAmount(r9, { qty: 5, unitPrice: 30 })).toBe(150);
  });

  it('부품 금액 = 받은 부품 금액 + 줄의 차액 — 합계까지 이어진다', () => {
    // R1 50→60(+120) · J1 단가 800(+4,000) → 부품 15,360 → 19,480.
    const changed = edits({ 0: { qty: 60, unitPrice: null }, 3: { qty: null, unitPrice: 800 } });
    expect(computeSmartsmtParts(input, changed)).toMatchObject({
      amounts: { 0: 720, 1: 2760, 2: 12000, 3: 4000, 4: 0 },
      originalSum: 15360,
      sum: 19480,
      editedCount: 2,
      unpricedCount: 0,
      blockAmount: 19480,
    });
    const before = computeSmartsmtSheet(input, NONE);
    const after = computeSmartsmtSheet(input, changed);
    expect(after.blockSum - before.blockSum).toBe(4120);
    expect(after.supplyPrice - before.supplyPrice).toBe(4120);
    // 부품 줄은 직접공정비(간접비 · 기업이윤의 밑)에 들지 않는다.
    expect(after).toMatchObject({ directCost: before.directCost, indirectCost: before.indirectCost, profit: before.profit });
  });

  it('줄에 없는 금액(관리비 · 부품 배송비)은 그대로 남는다 — 받은 부품 금액이 줄의 합보다 클 때', () => {
    const withFee = { ...input, blocks: input.blocks.map((block) => (block.block === 'PARTS' ? { ...block, amount: 18360 } : block)) };
    expect(computeSmartsmtParts(withFee, edits({ 0: { qty: 0, unitPrice: null } })).blockAmount).toBe(17760); // 18,360 − 600
  });

  it('부품 금액이 미정이어도 줄을 고치면 줄의 합이 부품 금액이 된다', () => {
    const blank = { ...input, blocks: input.blocks.map((block) => (block.block === 'PARTS' ? { ...block, amount: null } : block)) };
    expect(computeSmartsmtParts(blank, NONE).blockAmount).toBeNull();
    expect(computeSmartsmtSheet(blank, NONE).unknownBlocks).toContain('PARTS');
    const priced = edits({ 3: { qty: null, unitPrice: 800 } });
    expect(computeSmartsmtParts(blank, priced).blockAmount).toBe(19360);
    expect(computeSmartsmtSheet(blank, priced).unknownBlocks).not.toContain('PARTS');
  });

  it('직접 넣은 부품 금액이 부품 줄에서 계산한 값보다 앞선다', () => {
    const both = { ...edits({ 0: { qty: 60, unitPrice: null } }), blockAmounts: { PARTS: 20000 } };
    const totals = computeSmartsmtSheet(input, both);
    expect(totals.blockSum).toBe(87000 + 20000); // PCB + 부품(직접 넣은 값), 배송은 미정이라 0
  });

  it('가격 없는 부품 줄은 확정을 막지 않는다', () => {
    const totals = computeSmartsmtSheet(input, { lineAmounts: { 'SMT-P03': 0 }, blockAmounts: { SHIPPING: 0 }, partLines: {} });
    expect(computeSmartsmtParts(input, NONE).unpricedCount).toBe(1);
    expect(totals.complete).toBe(true);
  });

  it('부품을 사지 않는 주문 · 부품 줄이 없는 옛 견적서는 부품 줄이 빈 목록이다', () => {
    const envelope = buildSampleEnvelope({ review: true }) as { quote: { integrated: { blocks: Record<string, unknown>[] } } };
    const parts = envelope.quote.integrated.blocks[1];
    if (parts === undefined) throw new Error('견본에 부품 블록이 없습니다');
    parts.included = false;
    expect(readSmartsmtSheetInput(envelope).partLines).toEqual([]);
    parts.included = true;
    parts.detail = {};
    expect(readSmartsmtSheetInput(envelope).partLines).toEqual([]);
    expect(readSmartsmtSheetInput(buildSampleEnvelope()).partLines).toEqual([]);
  });

  it('보관한 고침을 읽는다 — 모양이 다른 값 · 빈 고침은 버리고, 없으면 빈 객체', () => {
    expect(readSmartsmtPartLineEdits(null)).toEqual({});
    expect(readSmartsmtPartLineEdits([1, 2])).toEqual({});
    expect(
      readSmartsmtPartLineEdits({ 0: { qty: 60, unitPrice: null }, 1: { qty: 'x' }, 2: 5, 3: { unitPrice: 1.5 }, 4: { qty: null, unitPrice: null } }),
    ).toEqual({ 0: { qty: 60, unitPrice: null }, 3: { qty: null, unitPrice: 1.5 } });
  });
});

describe('SmartSMT 견적서에 확정 금액 채우기', () => {
  // 견본(판 9 모양): 줄 STN-01 120,000 · SMT-P03 미정, 블록 PCB 87,000 · 부품 15,360 · 배송 미정, 요율 8 · 10 · 10.
  interface Filled {
    review_status: string;
    customer_note: string;
    reviewed_at: string;
    header: Record<string, unknown>;
    quote: {
      quote_status: string;
      unknown_lines: unknown[];
      direct_cost: number;
      known_subtotal: number;
      indirect_cost: number;
      profit: number;
      supply_price: number;
      vat: number;
      total: number;
      estimated_total: number;
      lines: { code: string; amount: number; status: string }[];
      subtotals: { label: string; amount: number; known_amount: number; unknown_count: number }[];
      integrated: {
        blocked_by: unknown[];
        totals: Record<string, unknown>;
        blocks: { block: string; amount: number; reason: unknown; request_status: string; valuation: string; completeness: string }[];
      };
    };
  }
  const review = {
    lineAmounts: { 'SMT-P03': 30000 },
    blockAmounts: { SHIPPING: 5000 },
    partLines: {},
    customerNote: '배송비를 반영했습니다.',
    reviewedAt: '2026-11-19T01:30:00.000Z',
  };
  const fill = (): { original: Record<string, unknown>; filled: Filled } => {
    const original = buildSampleEnvelope({ review: true });
    return { original, filled: applySmartsmtReview(original, review) as unknown as Filled };
  };

  it('줄 · 블록 · 합계를 채우고 확정 표시를 단다 — 합계는 계산 함수와 같다', () => {
    const { original, filled } = fill();
    const totals = computeSmartsmtSheet(readSmartsmtSheetInput(original), review);
    expect(totals).toMatchObject({ directCost: 150000, supplyPrice: 285560, vat: 28556, total: 314116, complete: true });

    expect(filled.quote.lines.map((line) => [line.code, line.amount, line.status])).toEqual([
      ['STN-01', 120000, ''],
      ['SMT-P03', 30000, ''],
    ]);
    expect(filled.quote.subtotals).toMatchObject([
      { label: '메탈마스크', amount: 120000, known_amount: 120000, unknown_count: 0 },
      { label: 'SMT', amount: 30000, known_amount: 30000, unknown_count: 0 },
    ]);
    expect(filled.quote.integrated.blocks.map((block) => [block.block, block.amount, block.reason, block.valuation])).toEqual([
      ['PCB', 87000, null, 'CONFIRMED'],
      ['PARTS', 15360, null, 'CONFIRMED'],
      ['SHIPPING', 5000, null, 'CONFIRMED'],
    ]);
    expect(filled.quote.integrated.blocks.every((block) => block.request_status === 'DONE' && block.completeness === 'COMPLETE')).toBe(true);

    // SMT 작업비 — 직접 150,000 → 간접 12,000 · 이윤 16,200 → 공급가 178,200 → 부가세 17,820.
    expect(filled.quote).toMatchObject({
      direct_cost: 150000,
      known_subtotal: 150000,
      indirect_cost: 12000,
      profit: 16200,
      supply_price: 178200,
      vat: 17820,
      total: 196020,
      quote_status: 'CALCULATED',
      unknown_lines: [],
    });
    expect(filled.quote.integrated.totals).toMatchObject({ supply_price: totals.supplyPrice, vat: totals.vat, total: totals.total });
    expect(filled.quote.integrated.blocked_by).toEqual([]);
    expect(filled).toMatchObject({ review_status: 'CONFIRMED', customer_note: '배송비를 반영했습니다.', reviewed_at: '2026-11-19T01:30:00.000Z' });
  });

  it('받은 견적서는 바꾸지 않고, 그 밖의 칸(머리 · 추정 금액)은 그대로 둔다', () => {
    const { original, filled } = fill();
    const untouched = buildSampleEnvelope({ review: true });
    expect(original).toEqual(untouched);
    expect(filled.header).toEqual(untouched.header);
    expect(filled.quote.estimated_total).toBe(396979);
    expect(filled.quote.integrated.totals).toMatchObject({ estimated_total: 509575, estimated_blocks: ['PCB', 'PARTS', 'DETAIL'] });
  });

  it('이 주문에서 사지 않는 블록은 건드리지 않는다', () => {
    const envelope = buildSampleEnvelope({ review: true }) as { quote: { integrated: { blocks: Record<string, unknown>[] } } };
    const shipping = envelope.quote.integrated.blocks[2];
    if (shipping === undefined) throw new Error('견본에 배송 블록이 없습니다');
    shipping.included = false;
    const filled = applySmartsmtReview(envelope, { ...review, blockAmounts: { SHIPPING: 5000 } }) as unknown as Filled;
    expect(filled.quote.integrated.blocks[2]).toMatchObject({ block: 'SHIPPING', amount: null, reason: 'MISSING_INPUT', valuation: 'NA' });
    // 배송을 사지 않으니 합계에도 들지 않는다 — 178,200 + 87,000 + 15,360.
    expect(filled.quote.integrated.totals).toMatchObject({ supply_price: 280560 });
  });

  it('고친 부품 줄을 견적서에 채운다 — 수량 · 단가 · 금액, 부품 금액과 그 단가, 줄의 합', () => {
    interface PartsBlock {
      amount: number;
      display_only_unit_price: number;
      valuation: string;
      detail: { items_total_krw: number; lines: { qty: number; unit_price: number | null; amount: number | null }[] };
    }
    const original = buildSampleEnvelope({ review: true });
    const withParts = { ...review, partLines: { 0: { qty: 60, unitPrice: null }, 3: { qty: null, unitPrice: 800 } } };
    const filled = applySmartsmtReview(original, withParts) as unknown as { quote: { integrated: { blocks: PartsBlock[]; totals: Record<string, number> } } };
    const parts = filled.quote.integrated.blocks[1];
    if (parts === undefined) throw new Error('견본에 부품 블록이 없습니다');
    expect(parts).toMatchObject({ amount: 19480, display_only_unit_price: 3896, valuation: 'CONFIRMED' }); // 19,480 ÷ 5 SET
    expect(parts.detail.items_total_krw).toBe(19480);
    expect(parts.detail.lines.map((line) => [line.qty, line.unit_price, line.amount])).toEqual([
      [60, 12, 720],
      [100, 27.6, 2760],
      [5, 2400, 12000],
      [5, 800, 4000],
      [0, null, 0],
    ]);
    // 합계 — 줄만 고친 계산과 같다(공급가액 285,560 + 4,120).
    const totals = computeSmartsmtSheet(readSmartsmtSheetInput(original), withParts);
    expect(totals.supplyPrice).toBe(289680);
    expect(filled.quote.integrated.totals).toMatchObject({ supply_price: totals.supplyPrice, vat: totals.vat, total: totals.total });
    // 받은 견적서는 그대로다.
    expect(original).toEqual(buildSampleEnvelope({ review: true }));
  });

  it('부품 금액을 직접 넣으면 그 값이 실리고, 고친 줄은 줄대로 채운다', () => {
    const filled = applySmartsmtReview(buildSampleEnvelope({ review: true }), {
      ...review,
      blockAmounts: { SHIPPING: 5000, PARTS: 20000 },
      partLines: { 0: { qty: 60, unitPrice: null } },
    }) as unknown as { quote: { integrated: { blocks: { amount: number; display_only_unit_price: number; detail: { lines: { amount: number }[] } }[] } } };
    expect(filled.quote.integrated.blocks[1]).toMatchObject({ amount: 20000, display_only_unit_price: 4000 });
    expect(filled.quote.integrated.blocks[1]?.detail.lines[0]?.amount).toBe(720);
  });

  // 추가 작업 · 검사(§12.19) — 견본(판 13 모양, 5세트): 프로그램 입력(QA-03) 끔 · 3,000원, AOI(QA-01) 켬 20,000, 세척(POST-05) 끔 · 요율 없음, 지그(JIG-01) 0 SET.
  describe('추가 작업 줄', () => {
    const withRates = (): Record<string, unknown> => {
      const envelope = buildSampleEnvelope({ review: true, smtLines: true }) as { header: { rates: Record<string, unknown>; controls: Record<string, unknown> } };
      envelope.header.rates = { ...envelope.header.rates, 'reflow.nitrogen_per_ea': 1500, 'tooling.fixture_unit_price': 250000 };
      envelope.header.controls = { ...envelope.header.controls, 'reflow.nitrogen_minimum': 50000 };
      return envelope;
    };

    it('켰을 때의 금액 — 수량 × 단가 × 세트 수, 질소는 최소 금액, 지그는 1 SET, 요율이 없으면 null', () => {
      const plain = buildSampleEnvelope({ review: true, smtLines: true });
      expect(smartsmtAddonDefault(plain, 'QA-03')).toEqual({ amount: 15000, formula: '1회/EA × 3,000원 × 5 EA' });
      expect(smartsmtAddonDefault(plain, 'POST-02')).toEqual({ amount: 5000, formula: '1회/EA × 1,000원 × 5 EA' });
      for (const code of ['POST-05', 'SMT-M03', 'JIG-01', 'QA-99']) expect(smartsmtAddonDefault(plain, code)).toBeNull();
      const rated = withRates();
      expect(smartsmtAddonDefault(rated, 'SMT-M03')).toEqual({ amount: 50000, formula: 'MAX(5 EA × 1,500원, 최소 50,000원)' });
      expect(smartsmtAddonDefault(rated, 'JIG-01')).toEqual({ amount: 250000, formula: '1SET × 250,000원 × 1회' });
      for (const broken of [null, 'x', { quote: { lines: 3 } }]) expect(smartsmtAddonDefault(broken, 'QA-03')).toBeNull();
    });

    it('금액을 고친 줄은 확정 견적서의 식 · 단가도 그 금액에 맞는다 — 고치지 않은 줄은 그대로', () => {
      interface Line { code: string; amount: number; formula: string; count: number | null; unit_price: number | null }
      const original = withRates();
      const filled = applySmartsmtReview(original, {
        ...review,
        lineAmounts: { 'SMT-P03': 0, 'SMT-P04': 0, 'SMT-P06': 10000, 'QA-03': 15000, 'QA-01': 0, 'POST-02': 7000, 'POST-05': 9000, 'JIG-01': 180000 },
      }) as unknown as { quote: { lines: Line[] } };
      const line = (code: string): Line => {
        const found = filled.quote.lines.find((entry) => entry.code === code);
        if (found === undefined) throw new Error(`견본에 ${code} 줄이 없습니다`);
        return found;
      };
      expect(line('QA-03')).toMatchObject({ amount: 15000, formula: '1회/EA × 3,000원 × 5 EA' }); // 켬 — SmartSMT 와 같은 금액
      expect(line('QA-01')).toMatchObject({ amount: 0, formula: '선택 안 함' }); // 끔
      expect(line('POST-02')).toMatchObject({ amount: 7000, formula: '담당자 확정 금액', unit_price: null }); // 켬 — 기본 금액(5,000)과 다르다
      expect(line('POST-05')).toMatchObject({ amount: 9000, formula: '담당자 확정 금액' }); // 요율이 없는 줄
      expect(line('JIG-01')).toMatchObject({ amount: 180000, formula: '1SET × 180,000원 × 1회', count: 1, unit_price: 180000 }); // 요율은 250,000
      // 추가 작업이 아닌 줄도 — 전에는 받은 식이 남았다(§30).
      for (const code of ['SMT-P06', 'SMT-P03']) expect(line(code)).toMatchObject({ formula: '담당자 확정 금액', unit_price: null });
      const before = (original as unknown as { quote: { lines: Line[] } }).quote.lines;
      const edited = new Set(['SMT-P03', 'SMT-P04', 'SMT-P06', 'QA-03', 'QA-01', 'POST-02', 'POST-05', 'JIG-01']);
      const kept = before.filter((entry) => !edited.has(entry.code));
      expect(kept.length).toBeGreaterThan(5);
      for (const entry of kept) expect(line(entry.code)).toEqual({ ...entry, status: '' });
      expect(original).toEqual(withRates());
    });

    // 받은 줄의 모양은 12-24 서버 견적의 것이다(149건).
    it('고친 견적 줄의 단가 · 식 — 세트 · 1회 줄은 나눠서 다시 적고, 그 밖에는 단가를 비운다. 관리자 반영본도 같다(§30)', () => {
      const line = (code: string, more: Record<string, unknown>): Record<string, unknown> => ({
        code, item: code, group: 'X', basis: 'FIXED', count: 1, count_unit: 'LOT', unit_price: null, amount: null, status: '', per_pcba_amount: null, breakdown: [], supply: '', ...more,
      });
      const mask = { basis: 'PER_SET', count: 2, count_unit: 'SET', unit_price: 120_000, amount: 240_000, formula: '120,000원 × 2 SET', supply: 'TURNKEY' };
      const chip = { basis: 'PER_POINT', count: 18, count_unit: '점', amount: 7830, per_pcba_amount: 1566, formula: '(0603 18점 × 87원) × 5 EA', breakdown: [{ size: '0603', count: 18, unit_price: 87, amount: 7830 }] };
      const envelope = { header: { rates: {} }, quote: { quantity: 5, lines: [
        line('STN-01', mask),
        line('SMT-P01', { unit_price: 40_000, amount: 40_000, formula: '1LOT × 40,000원 × 1회' }),
        line('SMT-P02', { unit_price: 50_000, amount: 50_000, formula: '1LOT × 50,000원 × 1회' }),
        line('SMT-P06', { basis: 'PER_REEL', count: 10, count_unit: '릴', unit_price: 5000, amount: 50_000, formula: '10릴 × 5,000원 × 1회' }),
        line('SMT-P03', { basis: 'PER_SLOT', count: null, formula: '피더 슬롯 수 미입력', status: 'UNKNOWN_INPUT' }),
        line('SMT-M01S', chip),
        line('SMT-MIN', { amount: 12_000, formula: 'MAX(0, 최소 50,000원 − 실장 38,000원)' }),
      ] } };
      const at = (lineAmounts: Record<string, number>): Map<unknown, Record<string, unknown>> => {
        const edits = { lineAmounts, blockAmounts: {}, partLines: {} };
        const linesOf = (value: Record<string, unknown>) => (value as unknown as { quote: { lines: Record<string, unknown>[] } }).quote.lines;
        const sent = linesOf(applySmartsmtReview(envelope, { ...edits, customerNote: '', reviewedAt: '2026-12-24T00:00:00.000Z' }));
        const shown = linesOf(applySmartsmtDraft(envelope, { input: readSmartsmtSheetInput(envelope), edits, tracked: ['STN-01'] }));
        for (const [index, entry] of sent.entries()) {
          for (const key of ['formula', 'unit_price', 'per_pcba_amount', 'breakdown', 'count']) expect(shown[index]?.[key], `${String(entry.code)} ${key}`).toEqual(entry[key]);
        }
        return new Map(sent.map((entry) => [entry.code, entry]));
      };

      const sent = at({ 'STN-01': 198_000, 'SMT-P01': 46_000, 'SMT-P02': 0, 'SMT-P06': 60_000, 'SMT-P03': 35_000, 'SMT-M01S': 10_000, 'SMT-MIN': 10_000 });
      expect(sent.get('STN-01')).toMatchObject({ amount: 198_000, unit_price: 99_000, count: 2, formula: '99,000원 × 2 SET' });
      expect(sent.get('SMT-P01')).toMatchObject({ unit_price: 46_000, formula: '1LOT × 46,000원 × 1회' });
      for (const code of ['SMT-P02', 'SMT-P06', 'SMT-P03', 'SMT-MIN']) expect(sent.get(code), code).toMatchObject({ unit_price: null, formula: '담당자 확정 금액' });
      expect(sent.get('SMT-M01S')).toMatchObject({ amount: 10_000, unit_price: null, per_pcba_amount: 2000, breakdown: [], formula: '담당자 확정 금액' });

      // 두 장으로 나누어떨어지지 않으면 단가를 만들지 않는다. 받은 금액을 그대로 넣은 것은 고친 것이 아니다.
      const odd = at({ 'STN-01': 198_001, 'SMT-P01': 40_000, 'SMT-P03': 0 });
      expect(odd.get('STN-01')).toMatchObject({ amount: 198_001, unit_price: null, formula: '담당자 확정 금액' });
      expect(odd.get('SMT-P01')).toMatchObject({ unit_price: 40_000, formula: '1LOT × 40,000원 × 1회' });
      expect(odd.get('SMT-M01S')).toMatchObject(chip);
    });

    it('금액 없이 켜져 온 줄(세척 — 요율 미정)에 금액을 넣으면 식이 바뀐다', () => {
      const envelope = buildSampleEnvelope({ review: true, smtLines: true }) as { quote: { lines: Record<string, unknown>[] } };
      const wash = envelope.quote.lines.find((entry) => entry.code === 'POST-05');
      if (wash === undefined) throw new Error('견본에 세척 줄이 없습니다');
      Object.assign(wash, { amount: null, status: 'UNKNOWN_RATE', formula: '요율 미정 (post.wash)' });
      const filled = applySmartsmtReview(envelope, { ...review, lineAmounts: { 'POST-05': 6000 } }) as unknown as { quote: { lines: { code: string; amount: number; formula: string; status: string }[] } };
      expect(filled.quote.lines.find((entry) => entry.code === 'POST-05')).toMatchObject({ amount: 6000, formula: '담당자 확정 금액', status: '' });
    });
  });

  it('견적서를 읽을 수 없어도 죽지 않는다', () => {
    for (const broken of [null, 'x', [], { quote: 3 }]) {
      const filled = applySmartsmtReview(broken, review);
      expect(filled).toMatchObject({ review_status: 'CONFIRMED', quote: { quote_status: 'CALCULATED', total: 0 } });
    }
  });
});

describe('SmartSMT 확정 견적서 — 담당자가 고친 칸(staff_edits)과 바꾼 부품 (§14)', () => {
  const base = { lineAmounts: {}, blockAmounts: {}, partLines: {}, customerNote: '', reviewedAt: '2026-12-12T00:00:00.000Z' };
  const LINES = 'quote.integrated.blocks[block=PARTS].detail.lines';
  type PartLine = Record<string, unknown>;
  interface WithParts {
    staff_edits: { path: string; note: string | null }[];
    quote: { integrated: { blocks: { detail?: { lines: PartLine[] } }[] } };
  }
  const partLinesOf = (envelope: unknown): PartLine[] => (envelope as WithParts).quote.integrated.blocks[1]?.detail?.lines ?? [];
  const pathsOf = (envelope: unknown): string[] => (envelope as WithParts).staff_edits.map((edit) => edit.path);
  /** 견본의 부품 줄에 버전 "15" 의 칸을 단다 — row_idx 는 줄 차례(0~4)와 일부러 다르게(10 · 20 · …). J1(40)은 판매처가 없다. */
  const v15 = (): Record<string, unknown> => {
    const envelope = buildSampleEnvelope({ review: true });
    partLinesOf(envelope).forEach((line, index) => {
      Object.assign(line, {
        row_idx: (index + 1) * 10,
        mpn: `MPN-${String(index)}`,
        manufacturer: 'Yageo',
        supplier: index === 3 ? null : 'digikey',
        supplier_sku: index === 3 ? null : `DK-${String(index)}`,
      });
    });
    return envelope;
  };
  const same = (index: number) => ({
    rowIdx: (index + 1) * 10, mpn: `MPN-${String(index)}`, manufacturer: 'Yageo', supplier: 'digikey', supplierSku: `DK-${String(index)}`,
    name: `MPN-${String(index)}`, spec: 'Yageo / 진행 건의 설명',
  });

  it('고친 것이 없으면 빈 목록 — 칸은 언제나 있다', () => {
    expect(applySmartsmtReview(buildSampleEnvelope({ review: true }), base).staff_edits).toEqual([]);
    expect(applySmartsmtReview(null, base).staff_edits).toEqual([]);
  });

  it('받은 값과 달라진 줄 금액 · 블록 금액만 싣는다 — 같은 값을 넣은 칸과 따라 바뀐 합계는 싣지 않는다', () => {
    // STN-01 120,000 · PCB 87,000 은 받은 값 그대로, SMT-P03 · 배송은 미정이던 칸.
    const filled = applySmartsmtReview(buildSampleEnvelope({ review: true }), {
      ...base,
      lineAmounts: { 'STN-01': 120000, 'SMT-P03': 30000 },
      blockAmounts: { PCB: 87000, SHIPPING: 5000 },
    });
    expect(filled.staff_edits).toEqual([
      { path: 'quote.lines[code=SMT-P03].amount', note: null },
      { path: 'quote.integrated.blocks[block=SHIPPING].amount', note: null },
    ]);
  });

  it('트랙의 확정가로 채운 PCB · 부품 블록도 받은 값과 다르면 싣는다', () => {
    const filled = applySmartsmtReview(buildSampleEnvelope({ review: true }), { ...base, blockAmounts: { PCB: 91000, PARTS: 20000 } });
    expect(pathsOf(filled)).toEqual(['quote.integrated.blocks[block=PCB].amount', 'quote.integrated.blocks[block=PARTS].amount']);
  });

  it('부품 줄의 수량 · 단가는 row_idx 로 가리킨다 — 줄 금액 · 부품 금액은 따라 바뀐 값이라 싣지 않는다', () => {
    // 첫 줄(row_idx 10): 수량 50→60, 단가는 받은 값(12) 그대로. 넷째 줄(row_idx 40): 단가만 800.
    const filled = applySmartsmtReview(v15(), { ...base, partLines: { 0: { qty: 60, unitPrice: 12 }, 3: { qty: null, unitPrice: 800 } } });
    expect(pathsOf(filled)).toEqual([`${LINES}[row_idx=10].qty`, `${LINES}[row_idx=40].unit_price`]);
    expect(partLinesOf(filled).map((line) => [line.row_idx, line.qty, line.unit_price, line.amount])).toEqual([
      [10, 60, 12, 720],
      [20, 100, 27.6, 2760],
      [30, 5, 2400, 12000],
      [40, 5, 800, 4000],
      [50, 0, null, 0],
    ]);
  });

  it('row_idx 가 없는 견적서(버전 "14" 이하)는 값은 고치되 부품 줄 경로는 싣지 않는다', () => {
    const filled = applySmartsmtReview(buildSampleEnvelope({ review: true }), { ...base, partLines: { 0: { qty: 60, unitPrice: null } } });
    expect(filled.staff_edits).toEqual([]);
    expect(partLinesOf(filled)[0]).toMatchObject({ qty: 60, amount: 720 });
    // 고른 부품을 줘도 이을 줄 번호가 없다 — 아무것도 바꾸지 않는다.
    const picked = applySmartsmtReview(buildSampleEnvelope({ review: true }), { ...base, partSelections: [{ ...same(0), mpn: 'OTHER' }] });
    expect(picked.staff_edits).toEqual([]);
    expect(partLinesOf(picked)).toEqual(partLinesOf(buildSampleEnvelope({ review: true })));
  });

  // SmartSMT 는 네 칸이 다 적힌 줄만 작업 화면에 얹는다(회신 12-21, §27.1) — 그대로인 칸도 함께 싣는다.
  it('담당자가 부품을 바꾼 줄은 네 칸을 모두 싣는다 — 바뀐 칸이 하나여도. 같은 부품은 그대로', () => {
    const filled = applySmartsmtReview(v15(), {
      ...base,
      partSelections: [
        same(0),
        // 앞뒤 공백만 다른 값은 같은 값이다.
        { ...same(1), mpn: ' MPN-1 ', supplier: 'digikey ' },
        // 셋째 줄 — 다른 부품 · 다른 판매처.
        { rowIdx: 30, mpn: 'STM32G031F6P6', manufacturer: 'STMicroelectronics', supplier: 'mouser', supplierSku: '511-STM32G031F6P6', name: 'STM32G031F6P6', spec: 'STMicroelectronics / IC MCU 32BIT' },
        // 넷째 줄 — 판매처가 없던 줄에 판매처가 생겼다(품번 · 제조사는 그대로).
        { ...same(3), supplierSku: 'DK-NEW' },
        // 다섯째 줄 — 판매처를 뺐다.
        { ...same(4), supplier: null, supplierSku: null },
        // 견적서에 없는 줄 차례는 버린다(줄을 더하지 않는다).
        { rowIdx: 999, mpn: 'EXTRA', manufacturer: 'X', supplier: null, supplierSku: null, name: 'EXTRA', spec: 'X' },
      ],
    });
    expect(pathsOf(filled)).toEqual([
      `${LINES}[row_idx=30].mpn`,
      `${LINES}[row_idx=30].manufacturer`,
      `${LINES}[row_idx=30].supplier`,
      `${LINES}[row_idx=30].supplier_sku`,
      `${LINES}[row_idx=40].mpn`,
      `${LINES}[row_idx=40].manufacturer`,
      `${LINES}[row_idx=40].supplier`,
      `${LINES}[row_idx=40].supplier_sku`,
      `${LINES}[row_idx=50].mpn`,
      `${LINES}[row_idx=50].manufacturer`,
      `${LINES}[row_idx=50].supplier`,
      `${LINES}[row_idx=50].supplier_sku`,
    ]);
    const lines = partLinesOf(filled);
    expect(lines).toHaveLength(5);
    expect(lines.map((line) => [line.mpn, line.manufacturer, line.supplier, line.supplier_sku])).toEqual([
      ['MPN-0', 'Yageo', 'digikey', 'DK-0'],
      ['MPN-1', 'Yageo', 'digikey', 'DK-1'],
      ['STM32G031F6P6', 'STMicroelectronics', 'mouser', '511-STM32G031F6P6'],
      ['MPN-3', 'Yageo', 'digikey', 'DK-NEW'],
      ['MPN-4', 'Yageo', null, null],
    ]);
    // 품명 · 규격은 부품이 바뀐 셋째 줄만 새 부품의 것이다(§31) — 판매처만 바뀐 줄은 고객이 본 글 그대로.
    expect(lines.map((line) => [line.name, line.spec])).toEqual(
      partLinesOf(v15()).map((line, index) => (index === 2 ? ['STM32G031F6P6', 'STMicroelectronics / IC MCU 32BIT'] : [line.name, line.spec])),
    );
    // 부품을 바꾼 것만으로는 금액이 바뀌지 않는다 — 금액은 부품 블록 금액(트랙의 확정가)과 부품 줄 고침이 정한다.
    expect(lines.map((line) => line.amount)).toEqual([600, 2760, 12000, null, 0]);
  });

  it('품번이 같아도 제조사가 다르면 규격을 새로 적는다 — 고른 부품의 품명을 모르면 줄의 글을 그대로 둔다(§31)', () => {
    const filled = applySmartsmtReview(v15(), {
      ...base,
      partSelections: [
        { ...same(0), manufacturer: 'Walsin', spec: 'Walsin / 칩 저항' },
        { ...same(1), mpn: '', manufacturer: '', supplier: null, supplierSku: null, name: '', spec: '' },
      ],
    });
    const [first, second] = partLinesOf(filled);
    expect(first).toMatchObject({ mpn: 'MPN-0', manufacturer: 'Walsin', name: 'MPN-0', spec: 'Walsin / 칩 저항' });
    expect(second).toMatchObject({ mpn: '', manufacturer: '', name: '100nF 50V (1608)', spec: 'Samsung / MLCC' });
    // SmartSMT 는 이 두 칸의 경로를 받지 않는다 — 네 칸만 싣는다.
    expect(pathsOf(filled).filter((path) => /\.(name|spec)$/.test(path))).toEqual([]);
    expect(pathsOf(filled)).toHaveLength(8);
  });

  describe('부품 금액이 부품 진행 건의 확정가면 줄도 그 진행 건의 값이다 (§29.4)', () => {
    type Block = Record<string, unknown> & { block: string; detail: Record<string, unknown> & { lines: PartLine[] } };
    const partsBlock = (envelope: unknown): Block => {
      const block = (envelope as { quote: { integrated: { blocks: Block[] } } }).quote.integrated.blocks[1];
      if (block === undefined) throw new Error('견본에 부품 블록이 없습니다');
      return block;
    };
    const bought = (index: number, qty: number, unitPrice: number | null) => ({
      rowIdx: (index + 1) * 10, bought: true, qty, unitPrice, amount: unitPrice === null ? null : qty * unitPrice,
    });
    const notBought = (index: number) => ({ rowIdx: (index + 1) * 10, bought: false, qty: 0, unitPrice: null, amount: null });
    const purchase = (over: Partial<SmartsmtPartsPurchaseType> = {}): SmartsmtPartsPurchaseType => ({
      sets: 5, itemsTotal: 15_360, shippingFee: 0, managementFee: 0, uncostedCount: 0, added: { count: 0, amount: 0 }, lines: [], ...over,
    });
    const sumOf = (block: Block): number => block.detail.lines.reduce((sum, line) => sum + (typeof line.amount === 'number' ? line.amount : 0), 0);

    it('세트 수가 어긋나 온 견적서 — 모든 줄 · 세트 수 · 합계가 확정가와 맞는다. 줄의 경로는 싣지 않는다(세트 수를 따라 바뀐 값)', () => {
      const original = v15();
      Object.assign(partsBlock(original), { reason: 'QTY_MISMATCH' });
      Object.assign(partsBlock(original).detail, { qty_mismatch: { assembled_qty: 101, source_qty: 5 }, uncosted_count: 1, uncosted_line_count: 1, uncosted_refs: ['J1'] });
      Object.assign(partsBlock(original).detail.lines[2] ?? {}, { refs: ['U1', 'U2'], nc_refs: ['U2'] });
      const lines = [bought(0, 1010, 10), bought(1, 2020, 20.5), bought(2, 101, null), bought(3, 101, 800), notBought(4)];
      const itemsTotal = 1010 * 10 + 2020 * 20.5 + 101 * 800;
      const filled = applySmartsmtReview(original, { ...base, blockAmounts: { PARTS: itemsTotal + 3000 }, partsPurchase: purchase({ sets: 101, itemsTotal, shippingFee: 1000, managementFee: 2000, uncostedCount: 7, lines }) });
      const block = partsBlock(filled);
      expect(block.detail.lines.map((line) => [line.qty, line.unit_price, line.amount])).toEqual([
        [1010, 10, 10_100],
        [2020, 20.5, 41_410],
        [101, null, null],
        [101, 800, 80_800],
        [0, null, 0], // 미실장 — 그대로
      ]);
      expect(block).toMatchObject({ amount: itemsTotal + 3000, source_qty: 101, reason: null, display_only_unit_price: Math.round(((itemsTotal + 3000) / 101) * 100) / 100 });
      expect(block.detail).toMatchObject({ items_total_krw: itemsTotal, shipping_fee_krw: 1000, management_fee_krw: 2000, uncosted_count: 7, uncosted_line_count: 1, uncosted_refs: ['U1'] });
      expect(block.detail).not.toHaveProperty('qty_mismatch');
      expect(block.detail.lines.reduce((sum, line) => sum + (typeof line.amount === 'number' ? line.amount : 0), 0) + 3000).toBe(block.amount);
      expect(pathsOf(filled)).toEqual(['quote.integrated.blocks[block=PARTS].amount']);
      expect(partsBlock(original).detail).toHaveProperty('qty_mismatch');
    });

    it('세트 수가 맞는 견적서 — 달라진 줄만 고치고 경로를 싣는다. 같은 값은 받은 숫자 그대로', () => {
      const lines = [bought(0, 50, 12), bought(1, 100, 27.60004), bought(2, 5, 2100), notBought(3), notBought(4)];
      const filled = applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: 13_860 }, partsPurchase: purchase({ itemsTotal: 13_860, lines }) });
      expect(partsBlock(filled).detail.lines.map((line) => [line.qty, line.unit_price, line.amount])).toEqual([
        [50, 12, 600],
        [100, 27.6, 2760],
        [5, 2100, 10_500],
        [5, null, null], // 받은 견적서에도 값이 없던 줄
        [0, null, 0],
      ]);
      expect(pathsOf(filled)).toEqual(['quote.integrated.blocks[block=PARTS].amount', `${LINES}[row_idx=30].unit_price`]);
    });

    it('원 단위로 끊으면서 생긴 차이를 나눠 줄 합계를 진행 건의 부품값과 맞춘다 — 그대로인 줄은 건드리지 않는다', () => {
      // 원래 값의 합 = 600.4 + 1000.4 + 2000.4 + 800.4 = 4401.6 → 4,402. 따로 끊으면 4,400 이다.
      const amounts = [600.4, 1000.4, 2000.4, 800.4];
      const lines = [
        { ...bought(0, 50, 12), amount: 600.4 },
        ...[1, 2, 3].map((index) => ({ ...bought(index, 7, 1), amount: amounts[index] ?? 0 })),
        notBought(4),
      ];
      const filled = applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: 4_402 }, partsPurchase: purchase({ itemsTotal: 4_402, lines }) });
      const got = partsBlock(filled).detail.lines.map((line) => Number(line.amount));
      expect(got[0]).toBe(600);
      expect(got.reduce((sum, amount) => sum + amount, 0)).toBe(4_402);
      got.slice(1, 4).forEach((amount, index) => {
        expect(Math.abs(amount - (amounts[index + 1] ?? 0))).toBeLessThan(1);
      });
    });

    it('단가만 1원 안쪽으로 달라진 줄도 다시 센다 — 줄 합계가 진행 건의 부품값과 1원도 어긋나지 않는다', () => {
      // 받은 12,000원 → 11,999.4원. 받은 금액을 그대로 두면 합계가 1원 많다. 끊기 전 합 = 600 + 2,760 + 11,999.4 = 15,359.4.
      const lines = [bought(0, 50, 12), bought(1, 100, 27.6), { ...bought(2, 5, 2399.88), amount: 11_999.4 }];
      const filled = applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: 15_359 }, partsPurchase: purchase({ itemsTotal: 15_359, lines }) });
      expect(partsBlock(filled).detail.lines.map((line) => line.amount)).toEqual([600, 2760, 11_999, null, 0]);
      // 줄은 모두 그대로인데 끊는 자리에서만 1원이 갈린 경우 — 그대로인 줄에서 맞춘다.
      const half = [{ ...bought(0, 50, 12), amount: 600.3 }, { ...bought(1, 100, 27.6), amount: 2760.3 }];
      const nudged = applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: 3361 }, partsPurchase: purchase({ itemsTotal: 3361, lines: half }) });
      expect(partsBlock(nudged).detail.lines.slice(0, 2).reduce((sum, line) => sum + Number(line.amount), 0)).toBe(3361);
    });

    it('진행 건에 더한 부품은 줄에 넣지 않는다 — 줄 합계는 그만큼 모자라고, 그 차이를 알린다(§29.5)', () => {
      const lines = [bought(0, 50, 12), bought(1, 100, 27.6), bought(2, 5, 2400)];
      const withAdded = purchase({ itemsTotal: 15_360 + 10_100, added: { count: 1, amount: 10_100 }, lines });
      const filled = applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: 25_460 }, partsPurchase: withAdded });
      expect([partsBlock(filled).amount, sumOf(partsBlock(filled))]).toEqual([25_460, 15_360]);
      expect(smartsmtPartsGap(filled, withAdded.added)).toEqual({ amount: 10_100, addedCount: 1, addedAmount: 10_100 });
      expect(smartsmtPartsGapText({ amount: 10_100, addedCount: 1, addedAmount: 10_100 })).toMatch(/10,100원 많습니다.*더한 부품 1종 10,100원.*고객 안내 글/);
      // 운송료와 관리비는 내역에 있다.
      const withFees = purchase({ shippingFee: 1000, managementFee: 500, lines });
      expect(smartsmtPartsGap(applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: 16_860 }, partsPurchase: withFees }))).toBeNull();
    });

    it('차이는 보낼 견적서 자체로 센다 — 진행 건을 잇지 못했거나 줄 번호가 없는 견적서도 걸린다(§29.6)', () => {
      const gapOf = (envelope: Record<string, unknown>, parts: number) => smartsmtPartsGap(applySmartsmtReview(envelope, { ...base, blockAmounts: { PARTS: parts } }))?.amount ?? null;
      // 받은 견적서는 금액 = 줄 합계다. 총액만 바꾸면 줄 번호가 있든 없든 그만큼 다르다.
      expect([smartsmtPartsGap(v15()), smartsmtPartsGap(buildSampleEnvelope({ review: true }))]).toEqual([null, null]);
      expect([gapOf(v15(), 15_000), gapOf(buildSampleEnvelope({ review: true }), 25_460)]).toEqual([-360, 10_100]);
      expect(smartsmtPartsGapText({ amount: -360, addedCount: 0, addedAmount: 0 })).toMatch(/360원 적습니다 — 고객 안내 글/);
      // 부품 줄을 고쳐 바뀐 금액은 줄이 설명한다.
      expect(smartsmtPartsGap(applySmartsmtReview(v15(), { ...base, partLines: { 0: { qty: 60, unitPrice: null } } }))).toBeNull();
      // 묻지 않는 것 — 금액이 아직 없다 · 부품 줄이 없다(판 9) · 부품을 사지 않는다 · 견적서가 아니다.
      const without = (edit: (block: Block) => void): Record<string, unknown> => {
        const envelope = v15();
        edit(partsBlock(envelope));
        return envelope;
      };
      expect(smartsmtPartsGap(without((block) => { block.amount = null; }))).toBeNull();
      expect(smartsmtPartsGap(without((block) => { block.amount = 1; block.detail.lines = []; }))).toBeNull();
      expect(smartsmtPartsGap(without((block) => { block.amount = 1; block.included = false; }))).toBeNull();
      expect(smartsmtPartsGap(null)).toBeNull();
    });

    it('반올림 차이를 나눌 때 0원인 줄은 건드리지 않는다 — 음수 금액이 생기지 않는다(§29.6)', () => {
      // 0원으로 고른 줄만 바뀌었고, 끊는 차이(−1원)는 그대로인 줄에서 생겼다.
      const lines = [bought(0, 50, 0), { ...bought(1, 100, 27.6), amount: 2759.6 }, { ...bought(2, 5, 2400), amount: 11_999.6 }];
      const filled = applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: 14_759 }, partsPurchase: purchase({ itemsTotal: 14_759, lines }) });
      const got = partsBlock(filled).detail.lines.slice(0, 3).map((line) => Number(line.amount));
      expect(got[0]).toBe(0);
      expect(got.reduce((sum, amount) => sum + amount, 0)).toBe(14_759);
      expect(Math.min(...got)).toBeGreaterThanOrEqual(0);
    });

    it('관리자의 반영본이 고객에게 가는 확정 견적서와 같은 부품 블록을 보인다 — 줄에는 받은 금액을 남긴다(§29.5)', () => {
      const original = v15();
      Object.assign(partsBlock(original), { reason: 'QTY_MISMATCH' });
      Object.assign(partsBlock(original).detail, { qty_mismatch: { assembled_qty: 101, source_qty: 5 } });
      const lines = [bought(0, 1010, 10), bought(1, 100, 27.6), bought(2, 101, null), notBought(3), notBought(4)];
      const partsPurchase = purchase({ sets: 101, itemsTotal: 12_860, lines });
      const partSelections = [{ ...same(0), mpn: 'OTHER', name: 'OTHER' }];
      const confirmed = partsBlock(applySmartsmtReview(original, { ...base, blockAmounts: { PARTS: 12_860 }, partSelections, partsPurchase }));
      const { input, edits } = applySmartsmtTrackAmounts(readSmartsmtSheetInput(original), NONE, { PARTS: 12_860 });
      const drafted = applySmartsmtDraft(original, { input, edits, tracked: ['PARTS'], partsCase: { selections: partSelections, purchase: partsPurchase } });
      const shown = partsBlock(drafted);
      const plain = (line: PartLine): PartLine => Object.fromEntries(Object.entries(line).filter(([key]) => key !== SMARTSMT_SOURCE_KEY));
      expect(shown.detail.lines.map(plain)).toEqual(confirmed.detail.lines);
      for (const key of ['amount', 'source_qty', 'display_only_unit_price', 'reason']) expect(shown[key], key).toEqual(confirmed[key]);
      expect({ ...shown.detail, lines: [] }).toEqual({ ...confirmed.detail, lines: [] });
      expect(shown.detail.lines.map((line) => readSmartsmtSource(line)?.amount)).toEqual([600, undefined, 12_000, undefined, undefined]);
      // 확정 전(금액 없음)이면 줄의 수량 · 금액은 받은 값 그대로다.
      const pending = applySmartsmtTrackAmounts(readSmartsmtSheetInput(original), NONE, { PARTS: null });
      const waiting = applySmartsmtDraft(original, { ...pending, tracked: ['PARTS'], partsCase: { selections: partSelections, purchase: null } });
      // 바꾼 부품도 아직 적지 않는다 — 새 품명 옆에 옛 부품의 단가가 서지 않게(§31).
      expect(partsBlock(waiting).detail.lines).toEqual(partsBlock(original).detail.lines);
    });

    it('저장본에서 부품을 도로 읽으면 주문한 견적의 반영본이 저장본과 같다 — 줄 번호가 없으면 null', () => {
      const lines = [bought(0, 1010, 10.123), bought(1, 100, 27.6), bought(2, 101, null), notBought(3), notBought(4)];
      const total = Math.round(1010 * 10.123 + 2760);
      const frozen = applySmartsmtReview(v15(), { ...base, blockAmounts: { PARTS: total }, partSelections: [{ ...same(1), mpn: 'OTHER', name: 'OTHER' }], partsPurchase: purchase({ sets: 101, itemsTotal: total, lines }) });
      const read = confirmedPartsCase(frozen);
      expect(read?.purchase).toMatchObject({ sets: 101, itemsTotal: total, added: { count: 0, amount: 0 } });
      const { input, edits } = applySmartsmtTrackAmounts(readSmartsmtSheetInput(v15()), NONE, { PARTS: total });
      const drafted = partsBlock(applySmartsmtDraft(v15(), { input, edits, tracked: ['PARTS'], partsCase: read }));
      const cells = (line: PartLine): unknown[] => [line.mpn, line.name, line.spec, line.qty, line.unit_price, line.amount];
      expect(drafted.detail.lines.map(cells)).toEqual(partsBlock(frozen).detail.lines.map(cells));
      expect(partsBlock(frozen).detail.lines[1]).toMatchObject({ mpn: 'OTHER', name: 'OTHER', spec: 'Yageo / 진행 건의 설명' });
      // 품명을 함께 고치기 전에 굳힌 저장본은 고객이 본 글(옛 품명) 그대로 보인다.
      const before = v15();
      Object.assign(partsBlock(before).detail.lines[1] ?? {}, { mpn: 'OTHER' });
      const shown = partsBlock(applySmartsmtDraft(v15(), { input, edits, tracked: ['PARTS'], partsCase: confirmedPartsCase(before) }));
      expect(shown.detail.lines[1]).toMatchObject({ mpn: 'OTHER', name: '100nF 50V (1608)', spec: 'Samsung / MLCC' });
      // 전에 굳힌 저장본은 부품값 합(고객이 고치기 전)이 줄 합계와 몇 원 다르다 — 그 차이로 줄을 건드리지 않는다.
      const old = v15();
      partsBlock(old).detail.items_total_krw = 15_363;
      expect(sumOf(partsBlock(applySmartsmtReview(old, { ...base, blockAmounts: { PARTS: 15_360 }, partsPurchase: confirmedPartsCase(old)?.purchase ?? null })))).toBe(15_360);
      expect(confirmedPartsCase(buildSampleEnvelope({ review: true }))).toBeNull();
      expect(confirmedPartsCase(null)).toBeNull();
    });

    it('담당자가 사지 않기로 한 줄은 가격을 비운다 — 고객 제공은 그대로', () => {
      const original = v15();
      Object.assign(partsBlock(original).detail.lines[1] ?? {}, { supply: 'CUSTOMER' });
      const filled = applySmartsmtReview(original, { ...base, blockAmounts: { PARTS: 12_000 }, partsPurchase: purchase({ itemsTotal: 12_000, lines: [notBought(0), notBought(1), bought(2, 5, 2400)] }) });
      expect(partsBlock(filled).detail.lines.slice(0, 3).map((line) => [line.qty, line.unit_price, line.amount])).toEqual([[50, null, null], [100, 27.6, 2760], [5, 2400, 12_000]]);
      expect(pathsOf(filled)).toContain(`${LINES}[row_idx=10].unit_price`);
    });

    it('부품 줄이 없는 견적서(판 9)는 줄을 만들지 않는다', () => {
      const original = v15();
      delete (partsBlock(original).detail as Record<string, unknown>).lines;
      const filled = applySmartsmtReview(original, { ...base, blockAmounts: { PARTS: 1 }, partsPurchase: purchase({ sets: 101 }) });
      expect(partsBlock(filled)).toMatchObject({ amount: 1, source_qty: 5 });
      expect(partsBlock(filled).detail).not.toHaveProperty('lines');
    });
  });

  it('한 줄에서 수량과 부품을 함께 고치면 그 줄의 경로가 이어서 실린다 — 받은 견적서는 그대로', () => {
    const original = v15();
    const filled = applySmartsmtReview(original, {
      ...base,
      lineAmounts: { 'SMT-P03': 30000 },
      partLines: { 2: { qty: 6, unitPrice: null } },
      partSelections: [{ ...same(2), mpn: 'STM32G031F6P6' }],
    });
    expect(pathsOf(filled)).toEqual([
      'quote.lines[code=SMT-P03].amount',
      ...['qty', 'mpn', 'manufacturer', 'supplier', 'supplier_sku'].map((key) => `${LINES}[row_idx=30].${key}`),
    ]);
    expect(original).toEqual(v15());
    expect(original).not.toHaveProperty('staff_edits');
  });
});

describe('SmartSMT 확정 견적서 · 반영본 — 담당자가 고친 PCB 사양 (§27.3)', () => {
  const base = { lineAmounts: {}, blockAmounts: {}, partLines: {}, customerNote: '', reviewedAt: '2026-12-22T00:00:00.000Z' };
  const SPEC = 'header.user_edits.pcb_spec_inputs';
  interface WithSpec {
    header: { user_edits: Record<string, unknown> & { pcb_spec_inputs: Record<string, unknown> } };
    staff_edits: { path: string }[];
  }
  const edits = [
    { key: 'pcbThickness', value: '1.2', received: '1.6' },
    { key: 'surfaceFinish', value: 'ENIG', received: 'HASL(lead)' },
    { key: 'panelX', value: '2', received: null },
  ];
  const sample = (): Record<string, unknown> => buildSampleEnvelope({ review: true });
  const specOf = (envelope: unknown): Record<string, unknown> => (envelope as WithSpec).header.user_edits.pcb_spec_inputs;

  it('고친 칸만 고쳐서 싣는다 — 그 밖의 사양 · 받은 견적서는 그대로', () => {
    const original = sample();
    const before = { ...specOf(original) };
    const filled = applySmartsmtReview(original, { ...base, pcbSpec: edits });
    // 숫자 칸 두께는 글자 칸을 따라 맞춘다 — 고친 칸으로 세지 않는다.
    expect(specOf(filled)).toEqual({ ...before, pcbThickness: '1.2', thickness: 1.2, surfaceFinish: 'ENIG', panelX: '2' });
    expect((filled as unknown as WithSpec).staff_edits).toEqual([
      { path: `${SPEC}.pcbThickness`, note: null },
      { path: `${SPEC}.surfaceFinish`, note: null },
      { path: `${SPEC}.panelX`, note: null },
    ]);
    expect(specOf(original)).toEqual(before);
  });

  it('고친 것이 없으면 머리를 건드리지 않는다', () => {
    expect(applySmartsmtReview(sample(), { ...base, pcbSpec: [] }).header).toEqual(sample().header);
    expect(applySmartsmtReview(sample(), base).header).toEqual(sample().header);
  });

  it('사양 칸이 오지 않은 옛 견적서에는 고친 칸만 새로 적는다', () => {
    const filled = applySmartsmtReview({ header: {}, quote: {} }, { ...base, pcbSpec: edits.slice(1, 2) });
    expect(specOf(filled)).toEqual({ surfaceFinish: 'ENIG' });
  });

  it('반영본 — 고친 값으로 보이고 고객이 보낸 값을 남긴다. 확정 견적서에는 그 칸이 없다', () => {
    const envelope = sample();
    const draft = applySmartsmtDraft(envelope, { input: readSmartsmtSheetInput(envelope), edits: base, tracked: [], pcbSpec: edits });
    expect(specOf(draft)).toMatchObject({ pcbThickness: '1.2', surfaceFinish: 'ENIG' });
    expect(readSmartsmtPcbSpecSource(draft)).toEqual({ pcbThickness: '1.6', surfaceFinish: 'HASL(lead)', panelX: null });
    expect(readSmartsmtPcbSpecSource(envelope)).toEqual({});
    expect(readSmartsmtPcbSpecSource(null)).toEqual({});
    const confirmed = applySmartsmtReview(envelope, { ...base, pcbSpec: edits }) as unknown as WithSpec;
    expect(confirmed.header.user_edits).not.toHaveProperty(SMARTSMT_SOURCE_KEY);
  });
});

describe('SmartSMT 반영본 — 관리자 화면이 고친 금액으로 그리는 견적서', () => {
  // 견본(판 9 모양): 줄 STN-01 120,000 · SMT-P03 미정(UNKNOWN_INPUT), 블록 PCB 87,000 · 부품 15,360 · 배송 미정, 요율 8 · 10 · 10.
  interface Applied {
    quote: {
      quote_status: string;
      unknown_lines: unknown[];
      direct_cost: number | null;
      supply_price: number | null;
      estimated_supply_price: number | null;
      lines: Record<string, unknown>[];
      subtotals: { label: string; amount: number | null; known_amount: number; unknown_count: number }[];
      integrated: { blocked_by: unknown[]; totals: Record<string, unknown>; blocks: Record<string, unknown>[] };
    };
  }
  const draftOf = (edits: Partial<SmartsmtSheetEdits>, tracked: Record<string, number | null> = {}) => {
    const original = buildSampleEnvelope({ review: true });
    const applied = applySmartsmtTrackAmounts(readSmartsmtSheetInput(original), { ...NONE, ...edits }, tracked);
    const out = applySmartsmtDraft(original, { ...applied, tracked: Object.keys(tracked) }) as unknown as Applied;
    return { original, applied, out };
  };
  const lineOf = (out: Applied, code: string) => out.quote.lines.find((line) => line.code === code);
  const blockOf = (out: Applied, name: string) => out.quote.integrated.blocks.find((block) => block.block === name);

  it('빈 줄을 채워도 다른 빈 항목이 남으면 합계는 추정으로 둔다 — 미정을 0 으로 채우지 않는다', () => {
    const { original, out } = draftOf({ lineAmounts: { 'SMT-P03': 30000 } });
    expect(original).toEqual(buildSampleEnvelope({ review: true }));
    expect(lineOf(out, 'SMT-P03')).toMatchObject({ amount: 30000, status: '', formula: '담당자 확정 금액' });
    expect(readSmartsmtSource(lineOf(out, 'SMT-P03'))).toEqual({ amount: null, status: 'UNKNOWN_INPUT', from: 'edit' });
    expect(readSmartsmtSource(lineOf(out, 'STN-01'))).toBeNull();
    expect(out.quote.subtotals.find((entry) => entry.label === 'SMT')).toMatchObject({ amount: 30000, known_amount: 30000, unknown_count: 0 });
    // SMT 작업비는 다 정해졌다 — 150,000 → 간접 12,000 · 이윤 16,200 → 178,200. 배송이 미정이라 통합 합계는 추정.
    expect(out.quote).toMatchObject({ direct_cost: 150000, supply_price: 178200, unknown_lines: [] });
    expect(out.quote.quote_status).toBe('REVIEW_REQUIRED');
    expect(blockOf(out, 'SHIPPING')).toMatchObject({ amount: null, reason: 'MISSING_INPUT' });
    expect(out.quote.integrated.blocked_by).toEqual(['SHIPPING']);
    expect(out.quote.integrated.totals).toMatchObject({ supply_price: null, total: null, estimated_supply_price: 280560 });
    expect(out.quote.integrated.totals.estimated_blocks).not.toContain('DETAIL');
  });

  it('다 채우면 확정 견적서와 같은 합계 — 바꾼 블록에 원래 값을 남긴다', () => {
    const edits = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 } };
    const { original, out } = draftOf(edits);
    const confirmed = applySmartsmtReview(original, { ...NONE, ...edits, customerNote: '', reviewedAt: '' }) as unknown as Applied;
    expect(out.quote.integrated.totals).toMatchObject({ supply_price: 285560, vat: 28556, total: 314116 });
    expect(out.quote.integrated.totals).toMatchObject({
      supply_price: confirmed.quote.integrated.totals.supply_price,
      total: confirmed.quote.integrated.totals.total,
    });
    expect(out.quote).toMatchObject({ quote_status: 'CALCULATED', supply_price: confirmed.quote.supply_price });
    expect(out.quote.integrated.blocked_by).toEqual([]);
    expect(blockOf(out, 'SHIPPING')).toMatchObject({ amount: 5000, reason: null, valuation: 'CONFIRMED' });
    expect(readSmartsmtSource(blockOf(out, 'SHIPPING'))).toEqual({ amount: null, status: 'MISSING_INPUT', from: 'edit' });
    expect(readSmartsmtSource(blockOf(out, 'PCB'))).toBeNull();
  });

  it('트랙의 확정가 — 정해졌으면 그 값, 확정 전이면 SmartSMT 금액 대신 미정(어디서 왔는지 남긴다)', () => {
    const { out } = draftOf({ lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 } }, { PCB: 90000, PARTS: null });
    expect(blockOf(out, 'PCB')).toMatchObject({ amount: 90000, valuation: 'CONFIRMED' });
    expect(readSmartsmtSource(blockOf(out, 'PCB'))).toMatchObject({ amount: 87000, from: 'track' });
    expect(blockOf(out, 'PARTS')).toMatchObject({ amount: null });
    expect(readSmartsmtSource(blockOf(out, 'PARTS'))).toMatchObject({ amount: 15360, from: 'track' });
    expect(out.quote.integrated.blocked_by).toEqual(['PARTS']);
    expect(out.quote.integrated.totals).toMatchObject({ supply_price: null, estimated_supply_price: 178200 + 90000 + 5000 });
  });
});
