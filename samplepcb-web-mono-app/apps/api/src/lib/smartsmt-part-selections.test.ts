import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleEnvelope } from './smartsmt-sample';

// 담당자가 바꾼 부품 읽기 — 부품 파트(BOM 견적의 복제본)의 지금 선택을 견적서 줄 번호(row_idx)로 잇는다(docs §14.2).
const { db } = vi.hoisted(() => ({
  db: { spSmtPart: { findFirst: vi.fn() }, spBomQuoteItem: { findMany: vi.fn() }, spBomQuote: { findUnique: vi.fn() } },
}));
vi.mock('./prisma', () => ({ prisma: db }));

const { loadSmtPartsOfCase, pickSmtAddedParts, pickSmtPartSelections, pickSmtPartsBuying, smtPartLineRefs } = await import('./smartsmt-part-selections');
type CaseRow = Parameters<typeof pickSmtPartSelections>[1][number];
type BuyRow = Parameters<typeof pickSmtPartsBuying>[1][number];

/** 견본의 부품 줄(R1 · C1 · U1 · J1 · R9~R12)에 줄 번호를 단다 — 버전 "15" 모양. */
const v15 = (): Record<string, unknown> => {
  const envelope = buildSampleEnvelope({ review: true }) as { quote: { integrated: { blocks: { detail?: { lines: Record<string, unknown>[] } }[] } } };
  envelope.quote.integrated.blocks[1]?.detail?.lines.forEach((line, index) => {
    line.row_idx = index;
  });
  return envelope;
};
const row = (rowIdx: number, refs: string[], over: Partial<CaseRow> = {}): CaseRow => ({
  rowIdx,
  mpn: `MPN-${String(rowIdx)}`,
  manufacturerName: 'Yageo',
  description: '10 kΩ 칩 저항',
  selectedOffer: { supplier: 'digikey', supplierSku: `DK-${String(rowIdx)}`, unitPriceKrw: 12 },
  sourceRow: { referenceDesignators: refs },
  ...over,
});
const REFS = [['R1'], ['C1'], ['U1'], ['J1'], ['R9', 'R10', 'R11', 'R12']];
const caseRows = (): CaseRow[] => REFS.map((refs, index) => row(index, refs));

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtPart.findFirst.mockResolvedValue(null);
  db.spBomQuoteItem.findMany.mockResolvedValue([]);
  db.spBomQuote.findUnique.mockResolvedValue(null);
});

describe('견적서 부품 줄의 줄 번호', () => {
  it('row_idx → REF. 줄 번호가 없는 견적서 · 부품을 사지 않는 주문은 빈 표', () => {
    expect([...smtPartLineRefs(v15())]).toEqual(REFS.map((refs, index) => [index, refs]));
    expect(smtPartLineRefs(buildSampleEnvelope({ review: true })).size).toBe(0);
    expect(smtPartLineRefs(null).size).toBe(0);
    const unbought = v15() as { quote: { integrated: { blocks: { included: boolean }[] } } };
    const parts = unbought.quote.integrated.blocks[1];
    if (parts === undefined) throw new Error('견본에 부품 블록이 없습니다');
    parts.included = false;
    expect(smtPartLineRefs(unbought).size).toBe(0);
  });
});

describe('부품 파트의 줄에서 고른 부품 읽기', () => {
  const lineRefs = smtPartLineRefs(v15());

  it('줄 차례로 잇는다 — 품번 · 제조사 · 판매처 · 품명 · 규격("제조사 / 설명"), 고른 판매처가 없으면 null', () => {
    const picks = pickSmtPartSelections(lineRefs, [
      ...caseRows().slice(0, 1),
      row(1, ['C1'], { description: null }),
      row(2, ['U1'], { manufacturerName: ' ' }),
      row(3, ['J1'], { mpn: null, manufacturerName: null, description: null, selectedOffer: null }),
      row(4, ['R9', 'R10', 'R11', 'R12'], { selectedOffer: { supplier: ' ', supplierSku: '' } }),
    ]);
    expect(picks).toEqual([
      { rowIdx: 0, mpn: 'MPN-0', manufacturer: 'Yageo', supplier: 'digikey', supplierSku: 'DK-0', name: 'MPN-0', spec: 'Yageo / 10 kΩ 칩 저항' },
      { rowIdx: 1, mpn: 'MPN-1', manufacturer: 'Yageo', supplier: 'digikey', supplierSku: 'DK-1', name: 'MPN-1', spec: 'Yageo' },
      { rowIdx: 2, mpn: 'MPN-2', manufacturer: '', supplier: 'digikey', supplierSku: 'DK-2', name: 'MPN-2', spec: '10 kΩ 칩 저항' },
      { rowIdx: 3, mpn: '', manufacturer: '', supplier: null, supplierSku: null, name: '', spec: '' },
      { rowIdx: 4, mpn: 'MPN-4', manufacturer: 'Yageo', supplier: null, supplierSku: null, name: 'MPN-4', spec: 'Yageo / 10 kΩ 칩 저항' },
    ]);
  });

  it('견적서에 없는 줄 차례(담당자가 더한 줄)는 건너뛴다', () => {
    const picks = pickSmtPartSelections(lineRefs, [...caseRows(), row(5, ['D1'], { sourceRow: { manualAdded: true } })]);
    expect(picks.map((pick) => pick.rowIdx)).toEqual([0, 1, 2, 3, 4]);
  });

  it('같은 줄 차례의 REF 가 견적서와 다르면 아무것도 싣지 않는다 — 다른 BOM 의 Case 다', () => {
    expect(pickSmtPartSelections(lineRefs, [row(0, ['R1']), row(1, ['C2'])])).toEqual([]);
    expect(pickSmtPartSelections(lineRefs, [row(4, ['R9', 'R10'])])).toEqual([]);
    // 줄 차례가 겹쳐도 믿지 않는다.
    expect(pickSmtPartSelections(lineRefs, [row(0, ['R1']), row(0, ['R1'])])).toEqual([]);
    // REF 를 모르는 줄은 견줄 수 없다 — 넘긴다.
    expect(pickSmtPartSelections(lineRefs, [row(0, [], { sourceRow: null })])).toHaveLength(1);
  });

  it('줄 번호가 없는 견적서에는 이을 것이 없다', () => {
    expect(pickSmtPartSelections(new Map(), caseRows())).toEqual([]);
  });
});

describe('의뢰의 부품 파트에서 읽기', () => {
  it('이 견적으로 만든 부품 파트의 줄을 읽는다', async () => {
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 70n });
    db.spBomQuoteItem.findMany.mockResolvedValue(caseRows());
    const { selections, purchase } = await loadSmtPartsOfCase(7n, 70n, v15(), 15_360);
    expect(selections).toHaveLength(5);
    expect(purchase).toBeNull();
    expect(db.spSmtPart.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { orderRefId: 7n, kind: 'parts' } });
    expect(db.spBomQuoteItem.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { quoteId: 1900n } });
  });

  it('부품 파트가 없거나 다른 견적의 것이면 빈 목록 — 줄을 읽지 않는다', async () => {
    const nothing = { selections: [], purchase: null };
    expect(await loadSmtPartsOfCase(7n, 70n, v15(), 15_360)).toEqual(nothing);
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 69n });
    expect(await loadSmtPartsOfCase(7n, 70n, v15(), 15_360)).toEqual(nothing);
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: null });
    expect(await loadSmtPartsOfCase(7n, 70n, v15(), 15_360)).toEqual(nothing);
    expect(db.spBomQuoteItem.findMany).not.toHaveBeenCalled();
  });

  it('앞 견적에 이어진 채여도 내용이 같다고 견준 파트면 읽는다 — 자리가 다르면 그래도 싣지 않는다(§29.7)', async () => {
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 69n });
    db.spBomQuoteItem.findMany.mockResolvedValue(caseRows());
    expect((await loadSmtPartsOfCase(7n, 70n, v15(), 15_360, { sameContent: true })).selections).toHaveLength(5);
    expect((await loadSmtPartsOfCase(7n, 70n, v15(), 15_360, { sameContent: false })).selections).toEqual([]);
    db.spBomQuoteItem.findMany.mockResolvedValue([row(0, ['X1'])]);
    expect((await loadSmtPartsOfCase(7n, 70n, v15(), 15_360, { sameContent: true })).selections).toEqual([]);
    db.spSmtPart.findFirst.mockResolvedValue(null);
    expect(await loadSmtPartsOfCase(7n, 70n, v15(), 15_360, { sameContent: true })).toEqual({ selections: [], purchase: null });
  });

  it('줄 번호가 없는 견적서면 DB 를 읽지 않는다', async () => {
    expect(await loadSmtPartsOfCase(7n, 70n, buildSampleEnvelope({ review: true }), 15_360)).toEqual({ selections: [], purchase: null });
    expect(db.spSmtPart.findFirst).not.toHaveBeenCalled();
  });
});

describe('파트에서 지금 사는 값 (§29.4)', () => {
  const buy = (rowIdx: number, over: Partial<BuyRow> = {}): BuyRow => ({ ...row(rowIdx, REFS[rowIdx] ?? []), included: true, bomQty: 1, orderQty: 101, lineTotalKrw: 1212.12, ...over });
  const answered = { status: 'answered', confirmedTotal: 20_000, setQty: 100, spareQty: 1, itemsTotal: 17_000, shippingFee: 500, managementFee: 1_000, confirmedShippingFee: 2_000, confirmedManagementFee: null };

  it('줄마다 주문 수량 · 단가 · 금액 — 사지 않는 줄과 파트에 없는 줄은 bought false', () => {
    const lines = pickSmtPartsBuying(smtPartLineRefs(v15()), [buy(0), buy(1, { included: false }), buy(2, { selectedOffer: null, lineTotalKrw: null }), buy(4, { bomQty: 4, orderQty: 4, selectedOffer: null, lineTotalKrw: null })], answered);
    expect(lines).toEqual([
      { rowIdx: 0, bought: true, qty: 101, unitPrice: 12, amount: 1212.12 },
      { rowIdx: 1, bought: false, qty: 0, unitPrice: null, amount: null },
      // 가격을 정하지 못한 줄 — 산 값은 없고 필요한 수량만 있다. 한 세트 수량으로 남은 옛 파트의 줄은 세트 수를 곱한다.
      { rowIdx: 2, bought: true, qty: 101, unitPrice: null, amount: null },
      { rowIdx: 3, bought: false, qty: 0, unitPrice: null, amount: null },
      { rowIdx: 4, bought: true, qty: 404, unitPrice: null, amount: null },
    ]);
  });

  it('확정에 박힌 부품 금액이 이 파트의 확정가일 때만 싣는다', async () => {
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 70n });
    db.spBomQuoteItem.findMany.mockResolvedValue(REFS.map((_, index) => buy(index)));
    db.spBomQuote.findUnique.mockResolvedValue(answered);
    const { purchase } = await loadSmtPartsOfCase(7n, 70n, v15(), 20_000);
    expect(purchase).toMatchObject({ sets: 101, itemsTotal: 17_000, shippingFee: 2_000, managementFee: 1_000 });
    expect(purchase?.lines).toHaveLength(5);
    // 담당자가 직접 넣은 금액 · 금액 없음 · 회신을 확정하지 않은 파트.
    expect((await loadSmtPartsOfCase(7n, 70n, v15(), 19_000)).purchase).toBeNull();
    expect((await loadSmtPartsOfCase(7n, 70n, v15(), null)).purchase).toBeNull();
    db.spBomQuote.findUnique.mockResolvedValue({ ...answered, status: 'reviewing' });
    const reviewing = await loadSmtPartsOfCase(7n, 70n, v15(), 20_000);
    expect([reviewing.selections.length, reviewing.purchase]).toEqual([5, null]);
    // 다른 BOM 의 파트(REF 가 다르다)면 아무것도 싣지 않는다.
    db.spBomQuote.findUnique.mockResolvedValue(answered);
    db.spBomQuoteItem.findMany.mockResolvedValue([buy(0, { sourceRow: { referenceDesignators: ['X1'] } })]);
    expect(await loadSmtPartsOfCase(7n, 70n, v15(), 20_000)).toEqual({ selections: [], purchase: null });
  });

  it('견적서에 없는데 사는 줄(담당자가 더한 부품)과 가격 없는 부품을 센다 — 더한 줄은 견적서 줄에 넣지 않는다', async () => {
    const extra = buy(9, { sourceRow: { manualAdded: true }, lineTotalKrw: 10_100.4 });
    const dropped = buy(8, { included: false, sourceRow: null });
    const unpriced = buy(2, { selectedOffer: null, lineTotalKrw: null });
    expect(pickSmtAddedParts(smtPartLineRefs(v15()), [buy(0), dropped, extra])).toEqual({ count: 1, amount: 10_100 });
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 70n });
    db.spBomQuoteItem.findMany.mockResolvedValue([buy(0), buy(1, { included: false, lineTotalKrw: null }), unpriced, buy(3), buy(4), dropped, extra]);
    db.spBomQuote.findUnique.mockResolvedValue(answered);
    const { purchase } = await loadSmtPartsOfCase(7n, 70n, v15(), 20_000);
    expect(purchase).toMatchObject({ uncostedCount: 1, added: { count: 1, amount: 10_100 } });
    expect(purchase?.lines.map((line) => line.rowIdx)).toEqual([0, 1, 2, 3, 4]);
  });
});
