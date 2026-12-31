import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';
import type * as SmtPartGate from './smartsmt-part-gate';

// SMT 부품의 발주 — 담당자 확인이 남은 품목이 든 구매처는 통째로 보류한다(docs/SMARTSMT_INTEGRATION.md §35.2). 확인할 줄인지는 진짜 판정 함수로 보고,
// DB 와 결제 조회만 흉내로 바꾼다.
const { db, paid } = vi.hoisted(() => ({
  db: {
    spBomQuote: { findUnique: vi.fn() },
    spBomQuoteItemReview: { groupBy: vi.fn(), findMany: vi.fn() },
    spBomQuoteCandidate: { findMany: vi.fn() },
    spBomRfqItem: { findMany: vi.fn() },
    spBomConfirmIssue: { findMany: vi.fn() },
    spPartner: { findMany: vi.fn() },
    spBomPo: { findMany: vi.fn(), create: vi.fn() },
    spBomPoItem: { createMany: vi.fn(), findMany: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  },
  paid: { current: true },
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', async (original) => ({
  ...(await original<typeof G5Db>()),
  getOrderInfoByCtId: vi.fn(() => Promise.resolve({ odStatus: '입금', rowCtStatus: paid.current ? '입금' : '주문' })),
}));
vi.mock('./smartsmt-part-gate', async (original) => ({ ...(await original<typeof SmtPartGate>()), orderGateCtId: vi.fn(() => Promise.resolve(77)) }));

const { createBomPos } = await import('./bom-po');
const { bomQuoteItemReviewFingerprint } = await import('./bom-admin-review');
type Row = Parameters<typeof bomQuoteItemReviewFingerprint>[0];

const READ_AT = new Date('2026-12-31T00:00:00.000Z');
const [DIGIKEY, UNIKEY] = [2n, 5n];
const offer = (supplier: string) => ({
  offerKey: `${supplier}:sku`, supplier, supplierSku: 'SKU', packaging: null, breakQty: 1, unitPrice: 10, currency: 'KRW', unitPriceKrw: 10, moq: 1, orderMultiple: null, stock: 100,
  priceBreaks: [{ qty: 1, price: 10 }], fetchedAt: READ_AT.toISOString(), pinned: false,
});
const row = (id: number, supplier: string, patch: Record<string, unknown> = {}): Row =>
  ({
    id: BigInt(id), quoteId: 9n, analysisComponentId: null, rowIdx: id, included: true, mpn: `MPN-${String(id)}`, manufacturerName: null, description: null, bomQty: 1, orderQty: 6, matchStatus: 'manual',
    matchEvidence: null, searchRequirements: null, recommendedCandidateKey: null, selectedCandidateKey: 'trusted', selectionSource: 'customer', partId: null, selectedOffer: offer(supplier), selectedRfqItemId: null,
    lineTotalKrw: 60, fulfillment: 'normal', fulfillmentOn: null, sourceRow: { referenceDesignators: [`U${String(id)}`] }, sourceSheetIndex: null, sourceSheetName: null, createdAt: READ_AT, updatedAt: READ_AT, ...patch,
  }) as unknown as Row;
/** 「Any Vendor」를 끄면서 다른 제조사로 바뀌어 온 줄 — 엔진은 사람이 확인하라고 한 후보다. */
const UNCHECKED = row(3, 'unikeyic', { selectedCandidateKey: 'manual-one', mpn: 'TLV75733PDBVR' });

let quote: { id: bigint; mbId: string; ctId: number | null; title: string; partnerFxRates: null; updatedAt: Date; items: Row[]; sheets: never[] };
let confirmed: Row[];
/** 잠근 뒤에 다시 읽은 진행 건의 시각 — 다르면 그사이 바뀐 것이다. */
let lockedAt: Date;

beforeEach(() => {
  vi.clearAllMocks();
  paid.current = true;
  quote = { id: 9n, mbId: 'smt-order', ctId: null, title: '[SMT] MAIN', partnerFxRates: null, updatedAt: READ_AT, items: [row(1, 'digikey'), row(2, 'unikeyic'), UNCHECKED], sheets: [] };
  confirmed = [];
  lockedAt = READ_AT;
  db.spBomQuote.findUnique.mockImplementation(({ select }: { select?: object }) => Promise.resolve(select === undefined ? quote : { updatedAt: lockedAt }));
  db.spBomQuoteItemReview.groupBy.mockImplementation(() => Promise.resolve(confirmed.map((_row, index) => ({ _max: { id: BigInt(index + 1) } }))));
  db.spBomQuoteItemReview.findMany.mockImplementation(() =>
    Promise.resolve(confirmed.map((entry, index) => ({ id: BigInt(index + 1), quoteItemId: entry.id, action: 'confirmed', fingerprint: bomQuoteItemReviewFingerprint(entry), actorMbId: 'admin', reason: null, createdAt: READ_AT }))));
  db.spBomQuoteCandidate.findMany.mockImplementation(({ where }: { where: { quoteItemId: { in: bigint[] } } }) =>
    Promise.resolve(where.quoteItemId.in.filter((id) => id !== UNCHECKED.id).map((quoteItemId) => ({ quoteItemId, candidateKey: 'trusted' }))));
  db.spBomRfqItem.findMany.mockResolvedValue([]);
  db.spBomConfirmIssue.findMany.mockResolvedValue([]);
  const partners = [{ id: DIGIKEY, name: 'DigiKey', supplierCode: 'digikey', type: 'supplier', country: 'US' }, { id: UNIKEY, name: 'UniKeyIC', supplierCode: 'unikeyic', type: 'supplier', country: 'HK' }];
  db.spPartner.findMany.mockImplementation(({ where }: { where: { id?: { in: bigint[] } } }) => Promise.resolve(where.id === undefined ? partners : partners.filter(({ id }) => where.id?.in.includes(id))));
  db.spBomPo.findMany.mockResolvedValue([]);
  db.spBomPo.create.mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...data, id: 31n, issuedAt: READ_AT }));
  db.spBomPoItem.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation((work: (tx: typeof db) => Promise<unknown>) => work(db));
});

const issue = async (...partnerIds: bigint[]) => {
  const result = await createBomPos(9n, partnerIds.map(Number), null);
  return result.ok ? 'ok' : [result.error, result.detail];
};
const issuedTo = (): bigint[] => db.spBomPo.create.mock.calls.map(([call]) => (call as { data: { partnerId: bigint } }).data.partnerId);

describe('createBomPos — SMT 의뢰의 부품 진행 건', () => {
  it('확인이 남은 품목이 든 구매처는 발주하지 않고, 어느 구매처의 어느 품목인지 알린다', async () => {
    expect(await issue(UNIKEY)).toEqual(['ITEM_REVIEW_PENDING', 'UniKeyIC(U3 TLV75733PDBVR)']);
    // 함께 고르면 모두 내지 않는다 — 발주는 전부 아니면 전무다.
    expect(await issue(DIGIKEY, UNIKEY)).toEqual(['ITEM_REVIEW_PENDING', 'UniKeyIC(U3 TLV75733PDBVR)']);
    expect(issuedTo()).toEqual([]);
  });

  it('다른 구매처는 따로 발주할 수 있고, 확인을 마치면 보류한 구매처도 낸다', async () => {
    expect(await issue(DIGIKEY)).toBe('ok');
    expect(issuedTo()).toEqual([DIGIKEY]);
    confirmed = [UNCHECKED];
    expect(await issue(UNIKEY)).toBe('ok');
    expect(issuedTo()).toEqual([DIGIKEY, UNIKEY]);
  });

  it('고객 선택이 아니어도 담당자 확인이 남은 줄이면 막는다 — 결제 뒤에 만든 진행 건은 BOM 확정 없이도 여기까지 온다', async () => {
    quote.items = [row(1, 'digikey', { selectionSource: 'auto', matchStatus: 'auto', selectedCandidateKey: null }), row(4, 'digikey', { selectionSource: 'admin', sourceRow: { quantityResolution: 'missing' } })];
    expect(await issue(DIGIKEY)).toEqual(['ITEM_REVIEW_PENDING', 'DigiKey(MPN-4)']);
  });

  it('사지 않는 줄 · 담당자가 다시 고른 줄은 막지 않는다', async () => {
    quote.items = [row(2, 'unikeyic'), { ...UNCHECKED, included: false }];
    expect(await issue(UNIKEY)).toBe('ok');
    quote.items = [row(2, 'unikeyic'), { ...UNCHECKED, fulfillment: 'customer_supply' }];
    expect(await issue(UNIKEY)).toBe('ok');
    quote.items = [row(2, 'unikeyic'), { ...UNCHECKED, selectionSource: 'admin' }];
    expect(await issue(UNIKEY)).toBe('ok');
  });

  it('확인을 본 뒤로 진행 건이 바뀌었으면 내지 않는다', async () => {
    lockedAt = new Date(READ_AT.getTime() + 1);
    expect(await issue(DIGIKEY)).toEqual(['STALE_QUOTE', undefined]);
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(issuedTo()).toEqual([]);
  });

  it('결제 전이면 전처럼 그것부터 알린다', async () => {
    paid.current = false;
    expect(await issue(UNIKEY)).toEqual(['NOT_PAID', undefined]);
  });
});

describe('createBomPos — 고객이 직접 올린 BOM', () => {
  it('전과 같다 — 확인 상태를 읽지도, 견적을 잠그지도 않는다', async () => {
    quote = { ...quote, mbId: 'hong', ctId: 12 };
    lockedAt = new Date(READ_AT.getTime() + 1);
    expect(await issue(DIGIKEY, UNIKEY)).toBe('ok');
    expect(issuedTo()).toEqual([DIGIKEY, UNIKEY]);
    expect([db.spBomQuoteCandidate.findMany.mock.calls.length, db.spBomQuoteItemReview.groupBy.mock.calls.length, db.$queryRaw.mock.calls.length]).toEqual([0, 0, 0]);
  });
});
