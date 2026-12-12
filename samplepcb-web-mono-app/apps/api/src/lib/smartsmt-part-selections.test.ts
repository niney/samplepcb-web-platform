import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleEnvelope } from './smartsmt-sample';

// 담당자가 바꾼 부품 읽기 — 부품 파트(BOM 견적의 복제본)의 지금 선택을 견적서 줄 번호(row_idx)로 잇는다(docs §14.2).
const { db } = vi.hoisted(() => ({
  db: { spSmtPart: { findFirst: vi.fn() }, spBomQuoteItem: { findMany: vi.fn() } },
}));
vi.mock('./prisma', () => ({ prisma: db }));

const { loadSmtPartSelections, pickSmtPartSelections, smtPartLineRefs } = await import('./smartsmt-part-selections');
type CaseRow = Parameters<typeof pickSmtPartSelections>[1][number];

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

  it('줄 차례로 잇는다 — 품번 · 제조사 · 판매처, 고른 판매처가 없으면 null', () => {
    const picks = pickSmtPartSelections(lineRefs, [
      ...caseRows().slice(0, 3),
      row(3, ['J1'], { mpn: null, manufacturerName: null, selectedOffer: null }),
      row(4, ['R9', 'R10', 'R11', 'R12'], { selectedOffer: { supplier: ' ', supplierSku: '' } }),
    ]);
    expect(picks).toEqual([
      { rowIdx: 0, mpn: 'MPN-0', manufacturer: 'Yageo', supplier: 'digikey', supplierSku: 'DK-0' },
      { rowIdx: 1, mpn: 'MPN-1', manufacturer: 'Yageo', supplier: 'digikey', supplierSku: 'DK-1' },
      { rowIdx: 2, mpn: 'MPN-2', manufacturer: 'Yageo', supplier: 'digikey', supplierSku: 'DK-2' },
      { rowIdx: 3, mpn: '', manufacturer: '', supplier: null, supplierSku: null },
      { rowIdx: 4, mpn: 'MPN-4', manufacturer: 'Yageo', supplier: null, supplierSku: null },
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
    const picks = await loadSmtPartSelections(7n, 70n, v15());
    expect(picks).toHaveLength(5);
    expect(db.spSmtPart.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { orderRefId: 7n, kind: 'parts' } });
    expect(db.spBomQuoteItem.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { quoteId: 1900n } });
  });

  it('부품 파트가 없거나 다른 견적의 것이면 빈 목록 — 줄을 읽지 않는다', async () => {
    expect(await loadSmtPartSelections(7n, 70n, v15())).toEqual([]);
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 69n });
    expect(await loadSmtPartSelections(7n, 70n, v15())).toEqual([]);
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: null });
    expect(await loadSmtPartSelections(7n, 70n, v15())).toEqual([]);
    expect(db.spBomQuoteItem.findMany).not.toHaveBeenCalled();
  });

  it('줄 번호가 없는 견적서면 DB 를 읽지 않는다', async () => {
    expect(await loadSmtPartSelections(7n, 70n, buildSampleEnvelope({ review: true }))).toEqual([]);
    expect(db.spSmtPart.findFirst).not.toHaveBeenCalled();
  });
});
