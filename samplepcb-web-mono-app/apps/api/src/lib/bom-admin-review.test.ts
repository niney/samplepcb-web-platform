import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toItemDto, type QuoteItemRow } from './bom-quote';
import {
  bomQuoteItemReviewFingerprint,
  markUncheckedCustomerPicks,
  resolveBomQuoteItemReviewState,
} from './bom-admin-review';

const { db } = vi.hoisted(() => ({ db: { spBomQuoteCandidate: { findMany: vi.fn() } } }));
vi.mock('./prisma', () => ({ prisma: db }));

const row = (overrides: Partial<QuoteItemRow> = {}): QuoteItemRow => ({
  id: 1n,
  quoteId: 1n,
  analysisComponentId: null,
  rowIdx: 0,
  included: true,
  mpn: 'PART-1',
  manufacturerName: null,
  description: null,
  bomQty: 1,
  orderQty: 1,
  matchStatus: 'auto',
  matchEvidence: { conflicts: [], missingRequirements: [] },
  searchRequirements: null,
  recommendedCandidateKey: null,
  selectedCandidateKey: null,
  selectionSource: 'auto',
  partId: null,
  selectedOffer: null,
  selectedRfqItemId: null,
  lineTotalKrw: null,
  fulfillment: 'normal',
  fulfillmentOn: null,
  sourceRow: null,
  sourceSheetIndex: 0,
  sourceSheetName: 'BOM',
  createdAt: new Date('2026-08-04T00:00:00.000Z'),
  updatedAt: new Date('2026-08-04T00:00:00.000Z'),
  ...overrides,
});

describe('관리자 BOM 품목 검토 지문', () => {
  it('JSON 키 순서가 달라도 같은 행은 같은 지문을 만든다', () => {
    const first = row({ matchEvidence: { conflicts: [], componentStatus: 'matched' } });
    const second = row({ matchEvidence: { componentStatus: 'matched', conflicts: [] } });
    expect(bomQuoteItemReviewFingerprint(first)).toBe(bomQuoteItemReviewFingerprint(second));
  });

  it('선정 구매 조건이나 수량이 바뀌면 기존 확인을 무효화할 지문이 달라진다', () => {
    const original = row();
    expect(bomQuoteItemReviewFingerprint(row({ orderQty: 2 })))
      .not.toBe(bomQuoteItemReviewFingerprint(original));
    expect(bomQuoteItemReviewFingerprint(row({ selectedOffer: { supplier: 'mouser' } })))
      .not.toBe(bomQuoteItemReviewFingerprint(original));
  });

  it('같은 지문의 확인만 완료로 인정하고 행 변경 시 재확인 대상으로 되돌린다', () => {
    const original = row();
    const review = {
      action: 'confirmed',
      fingerprint: bomQuoteItemReviewFingerprint(original),
      actorMbId: 'admin',
      reason: '구매 조건 확인',
      createdAt: new Date('2026-08-04T01:00:00.000Z'),
    };
    expect(resolveBomQuoteItemReviewState(original, true, review)).toMatchObject({
      required: true,
      completed: true,
      stale: false,
      reviewedBy: 'admin',
    });
    expect(resolveBomQuoteItemReviewState(row({ orderQty: 2 }), true, review)).toMatchObject({
      required: true,
      completed: false,
      stale: true,
      reviewedBy: null,
    });
  });

  it('재검토 이벤트는 같은 행 지문이어도 완료로 보지 않는다', () => {
    const original = row();
    expect(resolveBomQuoteItemReviewState(original, true, {
      action: 'reopened',
      fingerprint: bomQuoteItemReviewFingerprint(original),
      actorMbId: 'admin',
      reason: null,
      createdAt: new Date('2026-08-04T01:00:00.000Z'),
    })).toMatchObject({ completed: false, stale: false });
  });

  it('현재 정상 품목이면 과거 확인 지문이 달라도 재확인을 요구하지 않는다', () => {
    const current = row({ orderQty: 2 });
    expect(resolveBomQuoteItemReviewState(current, false, {
      action: 'confirmed',
      fingerprint: bomQuoteItemReviewFingerprint(row()),
      actorMbId: 'admin',
      reason: null,
      createdAt: new Date('2026-08-04T01:00:00.000Z'),
    })).toMatchObject({ required: false, completed: true, stale: false });
  });
});

// docs/SMARTSMT_INTEGRATION.md §35 — 엔진의 판정은 후보에 있다. 고른 후보의 것만 본다.
describe('markUncheckedCustomerPicks — 고객이 고른 부품을 사람이 확인해야 하는 줄', () => {
  const picked = (id: bigint, over: Partial<QuoteItemRow> = {}) => toItemDto(row({ id, matchStatus: 'manual', selectionSource: 'customer', selectedCandidateKey: 'a', ...over }));
  const marked = (items: readonly { id: string; customerPickUnchecked?: boolean | undefined }[]) => items.filter((entry) => entry.customerPickUnchecked === true).map(({ id }) => id);

  beforeEach(() => {
    db.spBomQuoteCandidate.findMany.mockReset();
    // 엔진이 골라도 된다고 한 후보 — 줄 2 는 고르지 않은 다른 후보만 그렇다.
    db.spBomQuoteCandidate.findMany.mockResolvedValue([{ quoteItemId: 1n, candidateKey: 'a' }, { quoteItemId: 2n, candidateKey: 'b' }]);
  });

  it.each(['smt-order', 'apibot'])('SMT 의뢰의 BOM(%s) — 고른 후보를 엔진이 골라도 된다고 한 줄만 빼고 표시한다. 후보를 찾지 못한 줄도 표시한다', async (mbId) => {
    const items = [picked(1n), picked(2n), picked(3n, { selectedCandidateKey: 'gone' }), picked(4n, { selectionSource: 'admin' }), picked(5n, { selectedCandidateKey: null }), toItemDto(row({ id: 6n }))];
    const result = await markUncheckedCustomerPicks({ id: 9n, mbId }, items);
    expect(marked(result)).toEqual(['2', '3', '5']);
    // 표시 말고는 그대로다 — 줄의 차례도.
    expect(result.map(({ customerPickUnchecked: _mark, ...rest }) => rest)).toEqual(items);
    expect(db.spBomQuoteCandidate.findMany).toHaveBeenCalledWith({
      where: { quoteId: 9n, quoteItemId: { in: [1n, 2n, 3n, 5n] }, candidateKey: { in: ['a', 'gone'] }, autoEligible: true },
      select: { quoteItemId: true, candidateKey: true },
    });
  });

  it('고객이 직접 올린 BOM 과 고객이 고른 줄이 없는 BOM 은 후보를 읽지 않는다', async () => {
    expect(marked(await markUncheckedCustomerPicks({ id: 9n, mbId: 'hong' }, [picked(1n)]))).toEqual([]);
    expect(marked(await markUncheckedCustomerPicks({ id: 9n, mbId: 'smt-order' }, [picked(1n, { selectionSource: 'admin' }), toItemDto(row({ id: 2n }))]))).toEqual([]);
    expect(db.spBomQuoteCandidate.findMany).not.toHaveBeenCalled();
  });
});
