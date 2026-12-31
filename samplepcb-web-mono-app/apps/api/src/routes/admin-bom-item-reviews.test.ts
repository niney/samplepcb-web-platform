import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { validatorCompiler } from 'fastify-type-provider-zod';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bomQuoteAdminAttention, bomQuoteMissingQuotedPart } from '@sp/utils';
import auth from '../plugins/auth';
import { toItemDto } from '../lib/bom-quote';
import type * as BomQuoteLib from '../lib/bom-quote';
import type { QuoteItemRow } from '../lib/bom-quote';
import type * as SmtPartGate from '../lib/smartsmt-part-gate';
import { adminBomQuoteRoutes } from './admin-bom-quotes';

// 견적서의 부품을 후보에서 찾지 못해 다른 부품으로 남은 줄(docs/SMARTSMT_INTEGRATION.md §34.2)과 고객이 고른 부품을 사람이 확인해야 하는 줄(§35)은
// **한 줄씩만** 확인을 받는다.
// 화면은 그 줄을 일괄 확인에서 빼지만, 열어 둔 옛 화면이나 직접 부른 요청은 서버가 막아야 한다. 확인할 줄인지는 진짜 판정
// 함수(toItemDto · bomQuoteAdminAttention · loadBomQuoteItemReviewStates)로 보고, DB 만 흉내로 바꾼다.

const { db } = vi.hoisted(() => ({
  db: {
    spBomQuote: { findUnique: vi.fn(), updateMany: vi.fn() },
    spBomQuoteItemReview: { groupBy: vi.fn(), findMany: vi.fn(), createMany: vi.fn() },
    spBomQuoteCandidate: { findMany: vi.fn() },
    spBomRfq: { updateMany: vi.fn() },
    spFile: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock('../lib/prisma', () => ({ prisma: db }));
// 상세 응답의 내용은 여기서 보지 않는다.
vi.mock('../lib/bom-quote', async (original) => ({ ...(await original<typeof BomQuoteLib>()), toAdminDetailDto: vi.fn(() => Promise.resolve({})) }));
vi.mock('../lib/smartsmt-part-gate', async (original) => ({ ...(await original<typeof SmtPartGate>()), loadSmtSetMismatch: vi.fn(() => Promise.resolve(null)) }));

const JWT_SECRET = 'admin-bom-item-reviews-test-secret-0123456789';
const MADE_AT = new Date('2026-12-31T00:00:00.000Z');

const row = (id: bigint, over: Partial<QuoteItemRow> = {}): QuoteItemRow => ({
  id,
  quoteId: 9n,
  analysisComponentId: null,
  rowIdx: Number(id),
  included: true,
  mpn: `PART-${String(id)}`,
  manufacturerName: 'UTC',
  description: null,
  bomQty: 1,
  orderQty: 6,
  matchStatus: 'manual',
  matchEvidence: null,
  searchRequirements: null,
  recommendedCandidateKey: null,
  selectedCandidateKey: 'chosen',
  selectionSource: 'customer',
  partId: null,
  selectedOffer: {
    offerKey: 'o1', supplier: 'unikeyic', supplierSku: 'SKU', packaging: null, breakQty: 1, unitPrice: 300, currency: 'KRW', unitPriceKrw: 300,
    moq: 1, orderMultiple: 1, stock: 5000, priceBreaks: [{ qty: 1, price: 300 }], fetchedAt: MADE_AT.toISOString(), pinned: true,
  },
  selectedRfqItemId: null,
  lineTotalKrw: 1800 as unknown as Prisma.Decimal,
  fulfillment: 'normal',
  fulfillmentOn: null,
  sourceRow: null,
  sourceSheetIndex: null,
  sourceSheetName: null,
  createdAt: MADE_AT,
  updatedAt: MADE_AT,
  ...over,
});
const quotedPart = { mpn: 'TLV75718PDBVR', manufacturer: 'TI', supplier: 'digikey', supplierSku: '497-6934-1-ND' };
const LOST = row(1n, { sourceRow: { quotedPart } });
const READY = row(2n);
/** 다른 까닭으로 확인할 줄 — 금액이 없다. */
const UNCOSTED = row(3n, { lineTotalKrw: null });
/** 사지 않는 줄 — 확인할 것이 없다. */
const EXCLUDED = row(4n, { included: false });
const LOST_TOO = row(5n, { sourceRow: { quotedPart: { ...quotedPart, mpn: 'RC0603FR-0710KL' } } });
/** 고객이 고른 것으로 왔는데 엔진은 사람이 확인하라고 한 후보 — 「Any Vendor」 동의 표시는 없다(§35). */
const UNCHECKED = row(6n, { selectedCandidateKey: 'manual-one' });
/** 고른 후보가 지워져 엔진의 판정을 알 수 없는 줄. */
const LOST_CANDIDATE = row(7n, { selectedCandidateKey: 'gone' });
/** 엔진이 골라도 된다고 한 후보 — 줄 6 에도 하나 있지만 고객이 고른 것은 다른 후보다. */
const trustedCandidates = [1n, 2n, 3n, 4n, 5n, 6n].map((quoteItemId) => ({ quoteItemId, candidateKey: 'chosen' }));

interface Review { id: bigint; quoteItemId: bigint; action: string; fingerprint: string; actorMbId: string; reason: string | null; createdAt: Date }
let quote: { id: bigint; items: QuoteItemRow[]; sheets: never[]; updatedAt: Date; status: string; mbId: string; answeredAt: Date | null };
let reviews: Review[] = [];

const app = Fastify();
beforeAll(async () => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(() => (body) => JSON.stringify(body));
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  await app.register(sensible);
  await app.register(auth);
  await app.register(adminBomQuoteRoutes, { prefix: '/api/admin' });
  await app.ready();
});
beforeEach(() => {
  quote = { id: 9n, items: [LOST, READY, UNCOSTED, EXCLUDED, LOST_TOO], sheets: [], updatedAt: MADE_AT, status: 'reviewing', mbId: 'smt-order', answeredAt: null };
  reviews = [];
  db.spBomQuote.findUnique.mockImplementation(() => Promise.resolve(quote));
  db.spBomQuote.updateMany.mockReset();
  db.spBomQuote.updateMany.mockImplementation(({ data }: { data: Partial<typeof quote> }) => {
    quote = { ...quote, ...data };
    return Promise.resolve({ count: 1 });
  });
  db.spBomRfq.updateMany.mockResolvedValue({ count: 0 });
  db.spBomQuoteCandidate.findMany.mockReset();
  db.spBomQuoteCandidate.findMany.mockImplementation(({ where }: { where: { quoteItemId: { in: bigint[] }; candidateKey: { in: string[] }; autoEligible: boolean } }) =>
    Promise.resolve(where.autoEligible ? trustedCandidates.filter(({ quoteItemId, candidateKey }) => where.quoteItemId.in.includes(quoteItemId) && where.candidateKey.in.includes(candidateKey)) : []));
  db.spFile.findFirst.mockResolvedValue(null);
  db.spBomQuoteItemReview.groupBy.mockImplementation(() => Promise.resolve(reviews.map(({ id }) => ({ _max: { id } }))));
  db.spBomQuoteItemReview.findMany.mockImplementation(() => Promise.resolve(reviews));
  db.spBomQuoteItemReview.createMany.mockImplementation(({ data }: { data: Omit<Review, 'id' | 'createdAt'>[] }) => {
    for (const entry of data) reviews.push({ ...entry, id: BigInt(reviews.length + 1), createdAt: MADE_AT });
    return Promise.resolve({ count: data.length });
  });
  db.$transaction.mockImplementation((work: (tx: typeof db) => Promise<unknown>) => work(db));
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

const send = async (method: 'PUT' | 'POST', path: string, payload: Record<string, unknown>): Promise<{ status: number; error: string | undefined }> => {
  const token = app.jwt.sign({ mbId: 'admin', mbNick: '관리자', level: 10, isAdmin: true }, { expiresIn: '10m' });
  const response = await app.inject({ method, url: `/api/admin/bom-quotes/9/${path}`, headers: { authorization: `Bearer ${token}` }, payload });
  return { status: response.statusCode, error: response.json<{ error?: string }>().error };
};
const review = (rows: readonly QuoteItemRow[], completed = true) =>
  send('PUT', 'item-reviews', { completed, itemIds: rows.map(({ id }) => String(id)), expectedQuoteUpdatedAt: quote.updatedAt.toISOString() });
const complete = () => send('POST', 'complete', { confirmedTotal: 20_000, sendEmail: false });
const reviewed = (): bigint[] => reviews.map(({ quoteItemId }) => quoteItemId);

describe('PUT /bom-quotes/:id/item-reviews — 견적서의 부품을 찾지 못한 줄', () => {
  it('시험 자료 — 확인할 줄은 찾지 못한 두 줄과 금액 없는 줄뿐이다', () => {
    const items = [LOST, READY, UNCOSTED, EXCLUDED, LOST_TOO].map((entry) => toItemDto(entry));
    expect(items.map((item) => bomQuoteAdminAttention(item).reviewRequired)).toEqual([true, false, true, false, true]);
    expect(items.map((item) => bomQuoteMissingQuotedPart(item)?.mpn ?? null)).toEqual(['TLV75718PDBVR', null, null, null, 'RC0603FR-0710KL']);
  });

  it('한 줄만 확인하면 기록하고, 그제야 BOM 을 확정할 수 있다', async () => {
    quote.items = [LOST, READY];
    expect(await complete()).toEqual({ status: 409, error: 'BOM_ITEM_REVIEW_REQUIRED' });
    expect((await review([LOST])).status).toBe(200);
    expect(reviewed()).toEqual([1n]);
    expect((await complete()).status).toBe(200);
    expect(quote.status).toBe('answered');
  });

  // 확인할 것이 없는 줄과 섞어도 여러 줄을 한꺼번에 확인한 것이다 — 그 줄만 기록되고 끝나면 읽지 않고 지나간다.
  it.each([
    ['다른 까닭으로 확인할 줄', [LOST, UNCOSTED]],
    ['확인할 것이 없는 줄', [LOST, READY]],
    ['사지 않는 줄', [LOST, EXCLUDED]],
    ['찾지 못한 또 다른 줄', [LOST, LOST_TOO]],
  ])('%s과 함께 보내면 받지 않는다 — 확인이 남지 않고 BOM 확정도 막힌 채다', async (_name, rows) => {
    quote.items = rows;
    expect(await review(rows)).toEqual({ status: 409, error: 'INDIVIDUAL_REVIEW_REQUIRED' });
    expect(await review([...rows].reverse())).toEqual({ status: 409, error: 'INDIVIDUAL_REVIEW_REQUIRED' });
    expect([reviews, quote.updatedAt, quote.status]).toEqual([[], MADE_AT, 'reviewing']);
    expect(await complete()).toEqual({ status: 409, error: 'BOM_ITEM_REVIEW_REQUIRED' });
  });

  it('그런 줄이 없으면 여러 줄을 한꺼번에 확인한다 — 확인할 줄만 기록한다', async () => {
    expect((await review([READY, UNCOSTED, EXCLUDED])).status).toBe(200);
    expect(reviewed()).toEqual([3n]);
  });

  it('확인을 되돌리는 것은 여러 줄이어도 받는다', async () => {
    expect((await review([LOST, UNCOSTED], false)).status).toBe(200);
    expect(reviews.map(({ quoteItemId, action }) => [quoteItemId, action])).toEqual([[1n, 'reopened'], [3n, 'reopened']]);
  });
});

describe('PUT /bom-quotes/:id/item-reviews — 고객이 고른 부품을 사람이 확인해야 하는 줄(§35)', () => {
  it('한 줄만 확인하면 기록하고, 그제야 BOM 을 확정할 수 있다 — 고르지 않은 후보의 판정은 묻지 않는다', async () => {
    quote.items = [UNCHECKED, READY];
    expect(await complete()).toEqual({ status: 409, error: 'BOM_ITEM_REVIEW_REQUIRED' });
    expect((await review([UNCHECKED])).status).toBe(200);
    expect(reviewed()).toEqual([6n]);
    expect((await complete()).status).toBe(200);
  });

  it.each([
    ['다른 까닭으로 확인할 줄', [UNCHECKED, UNCOSTED]],
    ['확인할 것이 없는 줄', [UNCHECKED, READY]],
    ['견적서의 부품을 찾지 못한 줄', [UNCHECKED, LOST]],
  ])('%s과 함께 보내면 받지 않는다', async (_name, rows) => {
    quote.items = rows;
    expect(await review(rows)).toEqual({ status: 409, error: 'INDIVIDUAL_REVIEW_REQUIRED' });
    expect([reviews, quote.updatedAt]).toEqual([[], MADE_AT]);
    expect(await complete()).toEqual({ status: 409, error: 'BOM_ITEM_REVIEW_REQUIRED' });
  });

  it('SmartSMT 가 만든 원본 BOM 도 같다', async () => {
    quote = { ...quote, mbId: 'apibot', items: [UNCHECKED, UNCOSTED] };
    expect(await review([UNCHECKED, UNCOSTED])).toEqual({ status: 409, error: 'INDIVIDUAL_REVIEW_REQUIRED' });
    expect((await review([UNCHECKED])).status).toBe(200);
  });

  it('고객이 직접 올린 BOM 은 전과 같다 — 고객이 고른 줄을 다시 묻지 않고, 후보를 읽지도 않는다', async () => {
    quote = { ...quote, mbId: 'hong', items: [UNCHECKED, UNCOSTED] };
    expect((await review([UNCHECKED, UNCOSTED])).status).toBe(200);
    expect(reviewed()).toEqual([3n]);
    expect((await complete()).status).toBe(200);
    expect(db.spBomQuoteCandidate.findMany).not.toHaveBeenCalled();
  });

  it('고른 후보가 지워져 판정을 모르는 줄도 확인을 받는다', async () => {
    quote.items = [LOST_CANDIDATE, READY];
    expect(await complete()).toEqual({ status: 409, error: 'BOM_ITEM_REVIEW_REQUIRED' });
    expect((await review([LOST_CANDIDATE])).status).toBe(200);
    expect(reviewed()).toEqual([7n]);
  });

  // §35.2 — 확인이 남은 줄은 발주를 막는다. 회신한 뒤에 생긴 줄도 풀 길이 있어야 한다.
  it.each(['answered', 'closed'])('SMT 의뢰의 부품 진행 건은 회신한 뒤(%s)에도 확인만은 한다 — 상태 · 금액은 그대로다', async (status) => {
    quote = { ...quote, status, items: [UNCHECKED, READY] };
    expect((await review([UNCHECKED])).status).toBe(200);
    expect(reviewed()).toEqual([6n]);
    expect(db.spBomQuote.updateMany.mock.calls.map(([call]) => Object.keys((call as { data: object }).data))).toEqual([['updatedAt']]);
    expect(quote.status).toBe(status);
    // 되돌리는 것도 된다 — 발주를 다시 막는다.
    expect((await review([UNCHECKED], false)).status).toBe(200);
    expect(reviews.at(-1)).toMatchObject({ quoteItemId: 6n, action: 'reopened' });
  });

  it.each([true, false])('같은 밀리초에 확인 상태(%s)를 저장해도 이전 화면의 두 번째 요청은 거절한다', async (completed) => {
    quote = { ...quote, status: 'answered', items: [UNCHECKED] };
    const expectedQuoteUpdatedAt = quote.updatedAt.toISOString();
    vi.useFakeTimers({ toFake: ['Date'], now: quote.updatedAt });
    try {
      expect((await review([UNCHECKED], completed)).status).toBe(200);
      expect(quote.updatedAt.getTime()).toBe(MADE_AT.getTime() + 1);
      expect(await send('PUT', 'item-reviews', {
        completed: !completed, itemIds: [String(UNCHECKED.id)], expectedQuoteUpdatedAt,
      })).toEqual({ status: 409, error: 'STALE_QUOTE' });
      expect(reviewed()).toEqual([UNCHECKED.id]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('고객이 직접 올린 BOM 과 취소한 진행 건은 전처럼 막는다', async () => {
    quote = { ...quote, status: 'answered', mbId: 'hong', items: [UNCOSTED] };
    expect(await review([UNCOSTED])).toEqual({ status: 409, error: 'INVALID_QUOTE_STATUS' });
    quote = { ...quote, status: 'canceled', mbId: 'smt-order' };
    expect(await review([UNCOSTED])).toEqual({ status: 409, error: 'INVALID_QUOTE_STATUS' });
    expect(reviews).toEqual([]);
  });

  it('담당자가 다시 고른 줄은 묻지 않는다', async () => {
    quote.items = [{ ...UNCHECKED, selectionSource: 'admin' }, READY];
    expect((await complete()).status).toBe(200);
  });
});
