import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findOrder } = vi.hoisted(() => ({ findOrder: vi.fn() }));
vi.mock('./prisma', () => ({ prisma: { spSmtOrder: { findUnique: findOrder } } }));

const { noteSmtConfirmTold, readSmtSeenConfirm, recentSmtConfirmTold, resetSmtConfirmTold, unknownSmtConfirm } = await import('./smartsmt-confirm');

// 확정 견적 지키기 — 고객이 본 확정이 지금 확정일 때만 받는다(docs/SMARTSMT_INTEGRATION.md §33.1).
const ORDER = '123456789abc';
const NOW = Date.parse('2026-12-28T09:00:00Z');
const FIRST = new Date('2026-12-28T05:48:14.123Z');
const AGAIN = new Date('2026-12-28T05:49:32.456Z');

beforeEach(() => {
  vi.clearAllMocks();
  resetSmtConfirmTold();
});

describe('견적에 함께 온 본 확정(confirmed)을 읽는다', () => {
  it('의뢰를 읽을 때 준 그대로 — 글자로 와도 객체로 와도 같다', () => {
    const seen = { quote_id: 'Q-1', confirmed_at: FIRST.toISOString() };
    expect(readSmtSeenConfirm(seen)).toEqual({ quoteId: 'Q-1', confirmedAt: FIRST });
    expect(readSmtSeenConfirm(JSON.stringify(seen))).toEqual({ quoteId: 'Q-1', confirmedAt: FIRST });
    // 시간대를 다르게 적어 돌려줘도 같은 때다.
    expect(readSmtSeenConfirm({ confirmed_at: '2026-12-28T14:48:14.123000+09:00' })).toEqual({ confirmedAt: FIRST });
  });

  it('견적번호가 없으면 시각만 읽는다', () => {
    for (const quote_id of [undefined, null, '', 5]) expect(readSmtSeenConfirm({ quote_id, confirmed_at: FIRST.toISOString() })).toEqual({ confirmedAt: FIRST });
  });

  it('확정을 보지 않은 창이면 null 이다', () => {
    for (const value of [null, 'null', { quote_id: 'Q-1', confirmed_at: null }]) expect(readSmtSeenConfirm(value)).toEqual({ confirmedAt: null });
  });

  it('읽을 수 없으면 오지 않은 것으로 본다', () => {
    for (const value of [undefined, '', 'true', '{', 5, [], {}, { confirmed_at: '어제' }, { confirmed_at: 5 }]) expect(readSmtSeenConfirm(value)).toBeNull();
  });
});

describe('알려 준 확정을 적어 둔다', () => {
  it('마지막으로 알려 준 것을 30초 동안 준다 — 알려 준 적이 없으면 null, 확정 전이라고 알려 줬으면 그렇다고', () => {
    expect(recentSmtConfirmTold(ORDER, NOW)).toBeNull();
    noteSmtConfirmTold(ORDER, FIRST, NOW);
    expect(recentSmtConfirmTold(ORDER, NOW + 30_000)).toEqual({ confirmedAt: FIRST });
    expect(recentSmtConfirmTold(ORDER, NOW + 30_001)).toBeNull();
    expect(recentSmtConfirmTold('other', NOW)).toBeNull();
    noteSmtConfirmTold(ORDER, null, NOW + 1_000);
    expect(recentSmtConfirmTold(ORDER, NOW + 1_000)).toEqual({ confirmedAt: null });
  });

  it('견적이 온 때까지 알려 준 것만 본다 — 받는 동안 다른 창이 읽어 간 것은 아니다', () => {
    noteSmtConfirmTold(ORDER, FIRST, NOW);
    noteSmtConfirmTold(ORDER, AGAIN, NOW + 5_000);
    expect(recentSmtConfirmTold(ORDER, NOW + 4_999)).toEqual({ confirmedAt: FIRST });
    expect(recentSmtConfirmTold(ORDER, NOW + 5_000)).toEqual({ confirmedAt: AGAIN });
  });

  it('2분이 지난 것은 지운다 — 다시 알려 준 의뢰는 그때부터 다시 센다', () => {
    noteSmtConfirmTold(ORDER, FIRST, NOW);
    noteSmtConfirmTold('old', FIRST, NOW + 1_000);
    noteSmtConfirmTold(ORDER, AGAIN, NOW + 60_000);
    noteSmtConfirmTold('new', null, NOW + 150_000);
    // 지워졌는지는 시각을 되돌려 본다 — 남아 있으면 그때의 답이 나온다.
    expect(recentSmtConfirmTold('old', NOW + 1_000)).toBeNull();
    expect(recentSmtConfirmTold(ORDER, NOW + 60_000)).toEqual({ confirmedAt: AGAIN });
    expect(recentSmtConfirmTold('new', NOW + 150_000)).toEqual({ confirmedAt: null });
    // 같은 의뢰의 오래된 것도 다음에 알려 줄 때 지운다.
    expect(recentSmtConfirmTold(ORDER, NOW)).toEqual({ confirmedAt: FIRST });
    noteSmtConfirmTold(ORDER, AGAIN, NOW + 150_000);
    expect(recentSmtConfirmTold(ORDER, NOW)).toBeNull();
  });
});

describe('알고 있는 것과 다른 지금 확정', () => {
  const latest = (review: { status: string; confirmedAt: Date | null; updatedAt: Date } | null) =>
    findOrder.mockResolvedValue({
      latestQuote: { quoteId: 'Q-KEPT', currency: 'KRW', review: review === null ? null : { total: new Prisma.Decimal('849327.00'), ...review } },
    });

  it('확정한 의뢰 — 그 확정을 알면 null, 모르면 무엇이 풀리는지 준다', async () => {
    latest({ status: 'confirmed', confirmedAt: AGAIN, updatedAt: new Date() });
    const now = { quoteId: 'Q-KEPT', confirmedAt: AGAIN, total: 849_327, currency: 'KRW' };
    expect(await unknownSmtConfirm(ORDER, { confirmedAt: new Date(AGAIN) })).toBeNull();
    expect(await unknownSmtConfirm(ORDER, { confirmedAt: FIRST })).toEqual(now); // 본 뒤에 다시 확정했다
    expect(await unknownSmtConfirm(ORDER, { confirmedAt: null })).toEqual(now); // 확정 전으로 안다
    expect(await unknownSmtConfirm(ORDER, null)).toEqual(now); // 모른다
  });

  it('견적번호까지 알면 둘 다 같아야 한다 — 시각이 같아도 다른 견적의 확정이면 모르는 것이다', async () => {
    latest({ status: 'confirmed', confirmedAt: AGAIN, updatedAt: new Date() });
    expect(await unknownSmtConfirm(ORDER, { quoteId: 'Q-KEPT', confirmedAt: AGAIN })).toBeNull();
    expect(await unknownSmtConfirm(ORDER, { quoteId: 'Q-OTHER', confirmedAt: AGAIN })).toMatchObject({ quoteId: 'Q-KEPT' });
    expect(await unknownSmtConfirm(ORDER, { quoteId: 'Q-KEPT', confirmedAt: FIRST })).toMatchObject({ quoteId: 'Q-KEPT' });
  });

  it('확정 시각이 없는 옛 확정은 마지막으로 고친 때로 견준다 — 읽기 주소가 알려 주는 값과 같다', async () => {
    latest({ status: 'confirmed', confirmedAt: null, updatedAt: FIRST });
    expect(await unknownSmtConfirm(ORDER, { confirmedAt: FIRST })).toBeNull();
    expect(await unknownSmtConfirm(ORDER, { confirmedAt: AGAIN })).toMatchObject({ confirmedAt: FIRST });
  });

  it('지킬 확정이 없으면 null — 처음 보는 의뢰 · 확정 전 · 임시 저장', async () => {
    findOrder.mockResolvedValue(null);
    expect(await unknownSmtConfirm(ORDER, null)).toBeNull();
    findOrder.mockResolvedValue({ latestQuote: null });
    expect(await unknownSmtConfirm(ORDER, null)).toBeNull();
    latest(null);
    expect(await unknownSmtConfirm(ORDER, null)).toBeNull();
    latest({ status: 'draft', confirmedAt: null, updatedAt: FIRST });
    expect(await unknownSmtConfirm(ORDER, null)).toBeNull();
  });

  it("'any' 는 읽지도 않는다", async () => {
    expect(await unknownSmtConfirm(ORDER, 'any')).toBeNull();
    expect(findOrder).not.toHaveBeenCalled();
  });
});
