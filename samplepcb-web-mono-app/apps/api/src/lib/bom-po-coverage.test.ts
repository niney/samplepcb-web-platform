import { beforeEach, describe, expect, it, vi } from 'vitest';

// 발주 누락 안내(docs/SMARTBOM_PARTNER_RFQ.md §6.47) — 발주서 생성과 같은 분류로 빠지는 줄을 사유마다 센다. DB 는 흉내다.
const { db } = vi.hoisted(() => ({
  db: {
    spBomQuote: { findUnique: vi.fn() },
    spBomRfqItem: { findMany: vi.fn() },
    spPartner: { findMany: vi.fn() },
    spBomPo: { findMany: vi.fn() },
  },
}));
vi.mock('./prisma', () => ({ prisma: db }));

const { collectPoDraftGroups, loadBomPoPlan } = await import('./bom-po');

const offer = (supplier: string, offerKey: string | null = `${supplier}:sku`) => ({
  offerKey,
  supplier,
  supplierSku: 'SKU',
  packaging: null,
  breakQty: 1,
  unitPrice: 10,
  currency: 'KRW',
  unitPriceKrw: 10,
  moq: 1,
  orderMultiple: null,
  stock: 100,
  priceBreaks: [{ qty: 1, price: 10 }],
  fetchedAt: '2026-12-19T00:00:00.000Z',
  pinned: false,
});
const row = (id: number, patch: Record<string, unknown> = {}) => ({
  id: BigInt(id),
  quoteId: 9n,
  rowIdx: id,
  included: true,
  mpn: `MPN-${String(id)}`,
  manufacturerName: null,
  description: null,
  bomQty: 1,
  orderQty: 6,
  matchStatus: 'auto',
  partId: null,
  selectedOffer: null,
  selectedRfqItemId: null,
  lineTotalKrw: null,
  sourceRow: null,
  sourceSheetIndex: null,
  sourceSheetName: null,
  matchEvidence: null,
  recommendedCandidateKey: null,
  selectedCandidateKey: null,
  selectionSource: 'auto',
  fulfillment: 'normal',
  fulfillmentOn: null,
  ...patch,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.spBomQuote.findUnique.mockResolvedValue({
    id: 9n,
    sheets: [],
    items: [
      row(1, { selectedOffer: offer('digikey') }),
      row(2, { selectedOffer: offer('digikey') }),
      row(3, { selectedOffer: offer('mouser') }),
      row(4, { selectedOffer: offer('unikeyic') }),
      row(5, { selectedOffer: offer('unikeyic') }),
      row(6), // 구매처를 고르지 않았다
      row(7, { selectedRfqItemId: 700n, selectedOffer: offer('partner', 'rfq:700') }), // 지워진 회신
      row(8, { included: false, selectedOffer: offer('mouser') }), // 뺀 줄 — 세지 않는다
      row(9, { fulfillment: 'customer_supply', selectedOffer: offer('digikey') }), // 사급 전환 뒤 구매 조건이 남은 줄
      row(10, { selectedOffer: offer('digikey') }), // 발주서가 나간 뒤 생긴 줄
    ],
  });
  db.spBomRfqItem.findMany.mockResolvedValue([]);
  db.spPartner.findMany.mockResolvedValue([{ id: 2n, supplierCode: 'digikey', name: 'DigiKey' }]);
  db.spBomPo.findMany.mockResolvedValue([{ partnerId: 2n, items: [{ quoteItemId: 1n }, { quoteItemId: 2n }] }]);
});

describe('발주 누락 안내', () => {
  it('당사가 살 줄을 발주됨 · 사유별 누락으로 가른다 — 뺀 줄 · 고객 사급은 세지 않는다', async () => {
    const { coverage, drafts } = await loadBomPoPlan(9n);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.lines.map((line) => line.quoteItemId)).toEqual(['1', '2', '10']);
    expect(coverage).toMatchObject({ total: 8, ordered: 2, waiting: 0 });
    expect(coverage.gaps.map((gap) => [gap.reason, gap.supplier, gap.items.map((item) => item.rowIdx)])).toEqual([
      ['no_selection', null, [6]],
      ['unmapped_supplier', 'unikeyic', [4, 5]],
      ['unmapped_supplier', 'mouser', [3]],
      ['rfq_missing', null, [7]],
      ['added_after_issue', null, [10]],
    ]);
  });

  it('발주서를 내기 전이면 매핑된 구매처의 줄은 발주 대기다', async () => {
    db.spBomPo.findMany.mockResolvedValue([]);
    const { coverage } = await loadBomPoPlan(9n);
    expect(coverage).toMatchObject({ total: 8, ordered: 0, waiting: 3 });
    expect(coverage.gaps.some((gap) => gap.reason === 'added_after_issue')).toBe(false);
  });

  it('발주서 생성의 대상은 그대로다 — 매핑된 구매처의 줄만', async () => {
    const groups = await collectPoDraftGroups(9n);
    expect([...groups.keys()]).toEqual([2n]);
    expect(groups.get(2n)?.map((line) => line.quoteItemId)).toEqual([1n, 2n, 10n]);
  });

  it('없는 견적은 빈 안내', async () => {
    db.spBomQuote.findUnique.mockResolvedValue(null);
    db.spBomPo.findMany.mockResolvedValue([]);
    expect(await loadBomPoPlan(9n)).toEqual({ coverage: { total: 0, ordered: 0, waiting: 0, gaps: [] }, drafts: [] });
  });
});
