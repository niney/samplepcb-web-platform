import type { FastifyBaseLogger } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmtShopLink } from './smartsmt-shop-order';

// SMT 의뢰의 고객 확인 요청(docs §13.9) — 한 회차형: 적어 보내기 → 고객 회신 → 확인 완료. DB · 주문 상태는 흉내다.
const { db, links } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findUnique: vi.fn() },
    spSmtEq: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  },
  links: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
vi.mock('./smartsmt-shop-order', () => ({ loadSmtShopLinks: links }));

const {
  answerSmtEq,
  cancelSmtEq,
  closeSmtEq,
  countOpenSmtEqs,
  createSmtEq,
  listAdminSmtEqs,
  listCustomerSmtEqs,
  listMySmtEqs,
  loadSmtEqsOfOrder,
  readSmtEqItems,
} = await import('./smartsmt-eq');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
const OD = '2026120512345678';

const order = (over: Record<string, unknown> = {}) => ({
  id: 7n,
  orderId: 'O-1',
  title: '의뢰 1',
  ctId: 501 as number | null,
  orderedQuoteId: 70n,
  latestQuoteId: 71n,
  ownerMbId: 'kim' as string | null,
  ownerName: '김고객',
  latestQuote: { files: null },
  ...over,
});
const eq = (over: Record<string, unknown> = {}) => ({
  id: 3n,
  orderRefId: 7n,
  topic: 'assembly',
  status: 'requested',
  message: null as string | null,
  items: [
    { question: 'U3 방향?', answer: null },
    { question: 'C12 대체?', answer: null },
  ] as unknown,
  requestedBy: 'admin',
  requestedAt: new Date('2026-12-05T01:00:00.000Z'),
  answeredBy: null as string | null,
  answeredAt: null as Date | null,
  closedBy: null as string | null,
  closedAt: null as Date | null,
  closeNote: null as string | null,
  version: 1,
  order: order(),
  ...over,
});
const setLink = (state: SmtShopLink['state'] | null, ctId = 501): void => {
  links.mockResolvedValue(
    state === null
      ? new Map()
      : new Map([[ctId, { state, ctId, ctStatus: state === 'cart' ? '쇼핑' : '입금', bucket: OD, odId: state === 'cart' ? null : OD }]]),
  );
};
const updateArg = () => db.spSmtEq.updateMany.mock.calls[0]?.[0] as { where: Record<string, unknown>; data: Record<string, unknown> };

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.findUnique.mockResolvedValue(order());
  db.spSmtEq.findUnique.mockResolvedValue(eq());
  db.spSmtEq.findMany.mockResolvedValue([]);
  db.spSmtEq.count.mockResolvedValue(0);
  db.spSmtEq.updateMany.mockResolvedValue({ count: 1 });
  setLink('ordered');
});

describe('항목 읽기', () => {
  it('깨진 줄은 버리고 회신이 없으면 null', () => {
    expect(readSmtEqItems([{ question: 'a', answer: 'b' }, { question: 'c' }, { answer: 'x' }, 'x', null])).toEqual([
      { question: 'a', answer: 'b' },
      { question: 'c', answer: null },
    ]);
    expect(readSmtEqItems(null)).toEqual([]);
    expect(readSmtEqItems({ question: 'a' })).toEqual([]);
  });
});

describe('의뢰의 확인 요청 — 관리자', () => {
  it('없는 의뢰는 null', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await loadSmtEqsOfOrder(7n)).toBeNull();
  });

  it('주문된 의뢰 — 요청과 주문 번호를 주고, 주제를 주면 그 주제만 읽는다', async () => {
    db.spSmtEq.findMany.mockResolvedValue([eq({ topic: 'parts' })]);
    const view = await loadSmtEqsOfOrder(7n, 'parts');
    expect(view).toMatchObject({ blockReason: null, odId: OD });
    expect(view?.eqs).toEqual([
      expect.objectContaining({ id: 3, orderRowId: 7, orderId: 'O-1', title: '의뢰 1', quoteRowId: 70, ownerMbId: 'kim', topic: 'parts', status: 'requested', message: '' }),
    ]);
    expect((db.spSmtEq.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ orderRefId: 7n, topic: 'parts' });
    await loadSmtEqsOfOrder(7n);
    expect((db.spSmtEq.findMany.mock.calls[1]?.[0] as { where: unknown }).where).toEqual({ orderRefId: 7n });
  });

  it.each([
    ['담은 적이 없다', null, {}, 'NOT_ORDERED'],
    ['장바구니에만 있다', 'cart', {}, 'NOT_ORDERED'],
    ['주문이 취소됐다', 'canceled', {}, 'ORDER_CLOSED'],
    ['주인을 모른다', 'ordered', { ownerMbId: null }, 'NO_OWNER'],
  ] as const)('새 요청을 만들 수 없는 이유 — %s', async (_name, state, over, reason) => {
    setLink(state);
    db.spSmtOrder.findUnique.mockResolvedValue(order(over));
    expect((await loadSmtEqsOfOrder(7n))?.blockReason).toBe(reason);
    expect(await createSmtEq(7n, { topic: 'assembly', questions: ['q'] }, 'admin', log)).toEqual({ ok: false, error: reason });
    expect(db.spSmtEq.create).not.toHaveBeenCalled();
  });

  it('끝나지 않은 요청을 센다 — 회신 대기와 회신 옴', async () => {
    db.spSmtEq.count.mockResolvedValue(2);
    expect(await countOpenSmtEqs(7n)).toBe(2);
    expect(db.spSmtEq.count).toHaveBeenCalledWith({ where: { orderRefId: 7n, status: { in: ['requested', 'answered'] } } });
  });
});

describe('적어 보내기', () => {
  it('만들면 곧 회신 대기다 — 항목은 회신이 빈 채로, 빈 머리말은 null', async () => {
    db.spSmtEq.create.mockResolvedValue(eq({ topic: 'parts' }));
    const result = await createSmtEq(7n, { topic: 'parts', message: '', questions: ['U3 방향?', 'C12 대체?'] }, 'admin', log);
    expect(result).toMatchObject({ ok: true, odId: OD, eq: { id: 3, topic: 'parts', status: 'requested' } });
    expect((db.spSmtEq.create.mock.calls[0]?.[0] as { data: unknown }).data).toEqual({
      orderRefId: 7n,
      topic: 'parts',
      status: 'requested',
      message: null,
      items: [
        { question: 'U3 방향?', answer: null },
        { question: 'C12 대체?', answer: null },
      ],
      requestedBy: 'admin',
    });
  });

  it('없는 의뢰', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await createSmtEq(7n, { topic: 'assembly', questions: ['q'] }, 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
  });
});

describe('확인 마치기 · 요청 취소', () => {
  it('회신이 온 요청은 메모 없이 마친다 — 읽은 상태 · 판본 그대로일 때만 쓴다', async () => {
    db.spSmtEq.findUnique.mockResolvedValue(eq({ status: 'answered', version: 2 }));
    expect((await closeSmtEq(3n, undefined, 'admin', log)).ok).toBe(true);
    const arg = updateArg();
    expect(arg.where).toEqual({ id: 3n, status: 'answered', version: 2 });
    expect(arg.data).toMatchObject({ status: 'closed', closedBy: 'admin', closeNote: null, version: { increment: 1 } });
  });

  it('회신 대기인 요청은 메모가 있어야 마친다(전화로 확인)', async () => {
    expect(await closeSmtEq(3n, undefined, 'admin', log)).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect(await closeSmtEq(3n, '', 'admin', log)).toEqual({ ok: false, error: 'NOTE_REQUIRED' });
    expect(db.spSmtEq.updateMany).not.toHaveBeenCalled();
    expect((await closeSmtEq(3n, '전화로 확인 — 거버 기준', 'admin', log)).ok).toBe(true);
    expect(updateArg().data).toMatchObject({ status: 'closed', closeNote: '전화로 확인 — 거버 기준' });
  });

  it('이미 끝난 요청 · 없는 요청 · 그사이 고객이 회신한 요청', async () => {
    db.spSmtEq.findUnique.mockResolvedValue(eq({ status: 'closed' }));
    expect(await closeSmtEq(3n, 'x', 'admin', log)).toEqual({ ok: false, error: 'ALREADY_CLOSED' });
    db.spSmtEq.findUnique.mockResolvedValue(eq({ status: 'canceled' }));
    expect(await closeSmtEq(3n, 'x', 'admin', log)).toEqual({ ok: false, error: 'ALREADY_CLOSED' });
    db.spSmtEq.findUnique.mockResolvedValue(null);
    expect(await closeSmtEq(3n, 'x', 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
    db.spSmtEq.findUnique.mockResolvedValue(eq());
    db.spSmtEq.updateMany.mockResolvedValue({ count: 0 });
    expect(await closeSmtEq(3n, 'x', 'admin', log)).toEqual({ ok: false, error: 'VERSION_CONFLICT' });
  });

  it('취소는 회신 대기일 때만', async () => {
    expect((await cancelSmtEq(3n, 'admin', log)).ok).toBe(true);
    expect(updateArg()).toMatchObject({ where: { id: 3n, status: 'requested', version: 1 }, data: { status: 'canceled', closedBy: 'admin' } });
    db.spSmtEq.findUnique.mockResolvedValue(eq({ status: 'answered' }));
    expect(await cancelSmtEq(3n, 'admin', log)).toEqual({ ok: false, error: 'NOT_REQUESTED' });
    db.spSmtEq.findUnique.mockResolvedValue(null);
    expect(await cancelSmtEq(3n, 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
  });
});

describe('목록', () => {
  it('탭마다 거르고 탭별 수를 함께 준다', async () => {
    db.spSmtEq.findMany.mockResolvedValue([eq({ status: 'answered' })]);
    db.spSmtEq.count.mockResolvedValueOnce(1).mockResolvedValueOnce(4).mockResolvedValueOnce(1).mockResolvedValueOnce(6).mockResolvedValueOnce(11);
    const result = await listAdminSmtEqs('answered', 2, 20);
    expect(result).toMatchObject({ total: 1, counts: { requested: 4, answered: 1, done: 6, all: 11 } });
    expect(db.spSmtEq.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { status: 'answered' }, skip: 20, take: 20 });
    await listAdminSmtEqs('done', 1, 20);
    expect(db.spSmtEq.findMany.mock.calls[1]?.[0]).toMatchObject({ where: { status: { in: ['closed', 'canceled'] } }, skip: 0 });
  });
});

describe('고객', () => {
  it('주문의 요청 — 의뢰의 주인과 카트 줄로 찾고, 내부 기록은 싣지 않는다', async () => {
    db.spSmtEq.findMany.mockResolvedValue([eq({ status: 'closed', closeNote: '내부 메모', closedBy: 'admin' })]);
    const eqs = await listCustomerSmtEqs([501, 502], 'kim', OD);
    expect((db.spSmtEq.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ order: { ownerMbId: 'kim', ctId: { in: [501, 502] } } });
    expect(eqs).toEqual([
      {
        id: 3,
        projectName: '의뢰 1',
        topic: 'assembly',
        status: 'closed',
        message: '',
        items: [
          { question: 'U3 방향?', answer: null },
          { question: 'C12 대체?', answer: null },
        ],
        requestedAt: '2026-12-05T01:00:00.000Z',
        answeredAt: null,
        closedAt: null,
        version: 1,
        odId: OD,
      },
    ]);
    expect(await listCustomerSmtEqs([], 'kim', OD)).toEqual([]);
  });

  it('내 요청 — 열린 것만 또는 전부, 대기 수는 늘 회신 대기만 센다', async () => {
    db.spSmtEq.count.mockResolvedValue(2);
    db.spSmtEq.findMany.mockResolvedValue([eq(), eq({ id: 4n, order: order({ ctId: null }) })]);
    const mine = await listMySmtEqs('kim', 'open');
    expect(db.spSmtEq.count).toHaveBeenCalledWith({ where: { order: { ownerMbId: 'kim' }, status: 'requested' } });
    expect((db.spSmtEq.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ order: { ownerMbId: 'kim' }, status: 'requested' });
    expect(mine.openCount).toBe(2);
    expect(mine.eqs.map((row) => row.odId)).toEqual([OD, null]);
    await listMySmtEqs('kim', 'all');
    expect((db.spSmtEq.findMany.mock.calls[1]?.[0] as { where: unknown }).where).toEqual({ order: { ownerMbId: 'kim' } });
  });

  it('회신 — 항목마다 하나씩, 물은 순서대로 붙인다', async () => {
    db.spSmtEq.findUnique.mockResolvedValueOnce(eq()).mockResolvedValueOnce(
      eq({
        status: 'answered',
        version: 2,
        items: [
          { question: 'U3 방향?', answer: '거버 기준' },
          { question: 'C12 대체?', answer: '대체 가능' },
        ],
      }),
    );
    const result = await answerSmtEq(3n, 'kim', { expectedVersion: 1, answers: [' 거버 기준 ', '대체 가능'] });
    expect(result).toMatchObject({ ok: true, eq: { status: 'answered', odId: OD, version: 2 }, admin: { orderRowId: 7, quoteRowId: 70 } });
    const arg = updateArg();
    expect(arg.where).toEqual({ id: 3n, status: 'requested', version: 1 });
    expect(arg.data).toMatchObject({
      status: 'answered',
      answeredBy: 'kim',
      items: [
        { question: 'U3 방향?', answer: '거버 기준' },
        { question: 'C12 대체?', answer: '대체 가능' },
      ],
    });
  });

  it('남의 요청은 없는 것과 같다 — 이미 회신 · 판본 어긋남 · 취소된 주문 · 빈 회신은 받지 않는다', async () => {
    const body = { expectedVersion: 1, answers: ['a', 'b'] };
    expect(await answerSmtEq(3n, 'lee', body)).toEqual({ ok: false, error: 'NOT_FOUND' });
    db.spSmtEq.findUnique.mockResolvedValue(null);
    expect(await answerSmtEq(3n, 'kim', body)).toEqual({ ok: false, error: 'NOT_FOUND' });
    db.spSmtEq.findUnique.mockResolvedValue(eq({ status: 'answered' }));
    expect(await answerSmtEq(3n, 'kim', body)).toEqual({ ok: false, error: 'NOT_REQUESTED' });
    db.spSmtEq.findUnique.mockResolvedValue(eq());
    expect(await answerSmtEq(3n, 'kim', { ...body, expectedVersion: 9 })).toEqual({ ok: false, error: 'VERSION_CONFLICT' });
    expect(await answerSmtEq(3n, 'kim', { expectedVersion: 1, answers: ['a'] })).toEqual({ ok: false, error: 'BAD_ANSWERS' });
    expect(await answerSmtEq(3n, 'kim', { expectedVersion: 1, answers: ['a', '  '] })).toEqual({ ok: false, error: 'BAD_ANSWERS' });
    setLink('canceled');
    expect(await answerSmtEq(3n, 'kim', body)).toEqual({ ok: false, error: 'ORDER_CLOSED' });
    expect(db.spSmtEq.updateMany).not.toHaveBeenCalled();
    // 그사이 담당자가 거뒀다.
    setLink('ordered');
    db.spSmtEq.updateMany.mockResolvedValue({ count: 0 });
    expect(await answerSmtEq(3n, 'kim', body)).toEqual({ ok: false, error: 'VERSION_CONFLICT' });
  });
});
