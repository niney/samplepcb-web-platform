import { beforeEach, describe, expect, it, vi } from 'vitest';

// PCB 제조 확인의 고객 — SMT 의뢰의 PCB · 메탈마스크 파트는 자기 회원 · 카트 줄이 없다.
// 의뢰의 주인이 고객이고, 상위 SMT 주문의 카트 줄로 읽는다(docs/SMARTSMT_INTEGRATION.md §13.9).
const { db, owner, refs } = vi.hoisted(() => ({
  db: {
    spPcbEqReview: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn() },
    spOrderSpec: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  owner: vi.fn(),
  refs: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
vi.mock('./smartsmt-part-gate', () => ({ smtPartOwnerMbId: owner, loadSmtPartRefsOfOwner: refs }));

const { answerEqReview, decideEqReview, getEqReviewFile, listCustomerEqReviews, listMyEqReviews } = await import('./pcb-eq-review');

const whereOf = (call: unknown): unknown => (call as { where: unknown }).where;

beforeEach(() => {
  vi.clearAllMocks();
  db.spPcbEqReview.findMany.mockResolvedValue([]);
  db.spPcbEqReview.count.mockResolvedValue(0);
  db.spOrderSpec.findMany.mockResolvedValue([]);
  owner.mockResolvedValue(null);
  refs.mockResolvedValue(new Map());
});

describe('소유 판정', () => {
  // 작성 중(draft) 회차는 소유 판정을 지난 뒤에 "없는 것"으로 답한다 — 판정을 지났는지를 이 차이로 본다.
  const draft = { id: 9n, specId: 21n, poId: 5n, status: 'draft', format: 'message', po: { status: 'eq_requested' }, items: [], events: [] };

  it('자기 회원이 있는 스펙 — 그 회원만 고객이다(의뢰를 찾지 않는다)', async () => {
    db.spPcbEqReview.findUnique.mockResolvedValue(draft);
    db.spOrderSpec.findUnique.mockResolvedValue({ mbId: 'kim' });
    expect(await decideEqReview(9n, 'kim', 'approve', null)).toEqual({ ok: false, error: 'REVIEW_NOT_FOUND' });
    expect(await decideEqReview(9n, 'lee', 'approve', null)).toEqual({ ok: false, error: 'NOT_OWNER' });
    expect(owner).not.toHaveBeenCalled();
  });

  it('SMT 의뢰의 파트 — 의뢰의 주인이 고객이다', async () => {
    db.spPcbEqReview.findUnique.mockResolvedValue(draft);
    db.spOrderSpec.findUnique.mockResolvedValue({ mbId: null });
    owner.mockResolvedValue('kim');
    expect(await decideEqReview(9n, 'kim', 'approve', null)).toEqual({ ok: false, error: 'REVIEW_NOT_FOUND' });
    expect(owner).toHaveBeenCalledWith('pcb', 21n);
    expect(await decideEqReview(9n, 'lee', 'approve', null)).toEqual({ ok: false, error: 'NOT_OWNER' });
    expect(await answerEqReview(9n, 'lee', { expectedVersion: 1, answers: [] })).toEqual({ ok: false, error: 'NOT_OWNER' });
    expect(await answerEqReview(9n, 'kim', { expectedVersion: 1, answers: [] })).toEqual({ ok: false, error: 'REVIEW_NOT_FOUND' });
  });

  it('주인을 모르는 내부 스펙은 누구의 것도 아니다 — 파일도 내주지 않는다', async () => {
    db.spPcbEqReview.findUnique.mockResolvedValue({ ...draft, status: 'requested' });
    db.spOrderSpec.findUnique.mockResolvedValue({ mbId: null });
    expect(await decideEqReview(9n, 'kim', 'approve', null)).toEqual({ ok: false, error: 'NOT_OWNER' });
    expect(await getEqReviewFile(9n, 1n, 'kim')).toBeNull();
    db.spOrderSpec.findUnique.mockResolvedValue(null);
    expect(await decideEqReview(9n, 'kim', 'approve', null)).toEqual({ ok: false, error: 'NOT_OWNER' });
  });
});

describe('목록', () => {
  it('주문의 요청 — 내 스펙에 더해 그 주문에 담긴 SMT 의뢰의 파트를 읽는다', async () => {
    db.spOrderSpec.findMany
      .mockResolvedValueOnce([{ id: 11n, ctId: 500, projectName: '내 PCB' }])
      .mockResolvedValueOnce([{ id: 21n, projectName: 'SMT 의뢰 PCB' }]);
    refs.mockResolvedValue(new Map([['21', 501]]));
    expect(await listCustomerEqReviews([500, 501], 'kim')).toEqual([]);
    expect(refs).toHaveBeenCalledWith('pcb', 'kim', [500, 501]);
    // 파트의 스펙은 자기 회원이 없는 것만 받는다.
    expect(whereOf(db.spOrderSpec.findMany.mock.calls[1]?.[0])).toEqual({ id: { in: [21n] }, mbId: null });
    const where = whereOf(db.spPcbEqReview.findMany.mock.calls[0]?.[0]) as { AND: [{ specId: { in: bigint[] } }, unknown] };
    expect(where.AND[0]).toEqual({ specId: { in: [11n, 21n] } });
  });

  it('주문의 요청 — 파트가 없으면 내 스펙만, 둘 다 없으면 요청을 읽지 않는다', async () => {
    expect(await listCustomerEqReviews([500], 'kim')).toEqual([]);
    expect(db.spOrderSpec.findMany).toHaveBeenCalledTimes(1);
    expect(db.spPcbEqReview.findMany).not.toHaveBeenCalled();
    expect(await listCustomerEqReviews([], 'kim')).toEqual([]);
  });

  it('내 요청 — SMT 의뢰의 파트를 함께 세고 읽는다', async () => {
    refs.mockResolvedValue(new Map([['21', 501]]));
    db.spPcbEqReview.count.mockResolvedValue(3);
    const mine = await listMyEqReviews('kim', 'open');
    expect(mine).toEqual({ reviews: [], openCount: 3 });
    const smtOr = { OR: [{ po: { spec: { mbId: 'kim' } } }, { specId: { in: [21n] }, po: { spec: { mbId: null } } }] };
    expect(whereOf(db.spPcbEqReview.count.mock.calls[0]?.[0])).toEqual({ ...smtOr, status: 'requested' });

    // 의뢰가 없는 회원은 예전 그대로다.
    refs.mockResolvedValue(new Map());
    await listMyEqReviews('kim', 'open');
    expect(whereOf(db.spPcbEqReview.count.mock.calls[1]?.[0])).toEqual({ po: { spec: { mbId: 'kim' } }, status: 'requested' });
  });
});
