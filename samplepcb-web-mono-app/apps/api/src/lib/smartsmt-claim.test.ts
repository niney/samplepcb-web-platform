import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';

// SMT 클레임 · A/S — 접수 자격 · 판정 전이 · 재작업 진행(docs §13.14). DB · 주문 상태는 흉내다.
const { db, orderInfo } = vi.hoisted(() => {
  const tables = {
    spSmtOrder: { findUnique: vi.fn(), findMany: vi.fn() },
    spSmtQuote: { findUnique: vi.fn() },
    spSmtClaim: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    spSmtClaimEvent: { create: vi.fn() },
    spFile: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
  };
  return {
    db: { ...tables, $transaction: vi.fn(async (run: (tx: typeof tables) => Promise<unknown>) => run(tables)) },
    orderInfo: vi.fn(),
  };
});
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn(() => Promise.resolve()) }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getOrderInfoByCtId: orderInfo }));

const {
  canMoveSmtRework,
  countAdminSmtClaims,
  createSmtClaim,
  takeSmtClaimFiles,
  listCustomerSmtClaims,
  moveSmtClaimRework,
  resolveSmtClaimEligibilityReason,
  resolveSmtClaimTransition,
  toCustomerSmtClaim,
  transitionSmtClaim,
} = await import('./smartsmt-claim');

const order = (over: Record<string, unknown> = {}) => ({
  id: 7n,
  orderId: 'O-1',
  title: '의뢰 1',
  ownerMbId: 'hong123',
  ctId: 501,
  orderedQuoteId: 70n,
  latestQuote: { files: null },
  ...over,
});
const claimRow = (over: Record<string, unknown> = {}) => ({
  id: 3n,
  orderRefId: 7n,
  mbId: 'hong123',
  odId: '2026120512345678',
  ctId: 501,
  activeKey: 'smt:7',
  status: 'open',
  kind: 'assembly',
  description: '납땜 불량이 있습니다',
  orderedQty: 20,
  affectedQty: 3,
  requestedRemedy: 'rework',
  version: 1,
  createdByRole: 'customer',
  createdBy: 'hong123',
  adminMbId: null,
  adminResponse: null,
  faultType: null,
  resolutionKind: null,
  chargeAmount: null,
  refundAmount: null,
  reworkStatus: null,
  submittedAt: new Date('2026-12-05T01:00:00Z'),
  reviewStartedAt: null,
  closedAt: null,
  events: [],
  order: { orderId: 'O-1', title: '의뢰 1', orderedQuoteId: 70n, latestQuoteId: 71n, latestQuote: { files: null } },
  ...over,
});
const delivered = { odId: '2026120512345678', odStatus: '배송', rowCtStatus: '배송' };
const input = { kind: 'assembly', affectedQty: 3, description: '납땜 불량이 있습니다', requestedRemedy: 'rework', createdByRole: 'customer' as const, createdBy: 'hong123' };

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.findUnique.mockResolvedValue(order());
  db.spSmtOrder.findMany.mockResolvedValue([order()]);
  db.spSmtQuote.findUnique.mockResolvedValue({ quantity: 20 });
  db.spSmtClaim.findFirst.mockResolvedValue(null);
  db.spSmtClaim.findUnique.mockResolvedValue(claimRow());
  db.spSmtClaim.findMany.mockResolvedValue([]);
  db.spSmtClaim.create.mockResolvedValue({ id: 3n });
  db.spSmtClaim.updateMany.mockResolvedValue({ count: 1 });
  db.spSmtClaim.count.mockResolvedValue(0);
  db.spSmtClaimEvent.create.mockResolvedValue({});
  db.spFile.findMany.mockResolvedValue([]);
  orderInfo.mockResolvedValue(delivered);
});

describe('접수 자격', () => {
  const of = (odStatus: string, ctStatus: string, hasActiveClaim = false) =>
    resolveSmtClaimEligibilityReason({ ctId: 501, order: { odStatus, ctStatus }, hasActiveClaim });

  it('배송이 시작된 살아 있는 주문만 — 배송 · 완료', () => {
    expect(of('배송', '배송')).toBeNull();
    expect(of('완료', '완료')).toBeNull();
    expect(of('입금', '입금')).toBe('NOT_DELIVERED');
    expect(of('배송', '입금')).toBe('NOT_DELIVERED');
    expect(of('취소', '취소')).toBe('LINE_CLOSED');
    expect(of('완료', '반품')).toBe('LINE_CLOSED');
  });

  it('주문되지 않은 의뢰 · 진행 중인 접수가 있으면 받지 않는다', () => {
    expect(resolveSmtClaimEligibilityReason({ ctId: null, order: null, hasActiveClaim: false })).toBe('NO_ORDER');
    expect(resolveSmtClaimEligibilityReason({ ctId: 501, order: null, hasActiveClaim: false })).toBe('NO_ORDER');
    expect(of('배송', '배송', true)).toBe('ACTIVE_CLAIM');
  });

  it('고객은 자기 의뢰만 본다 — 접수 자격과 수량이 함께 온다', async () => {
    const rows = await listCustomerSmtClaims([501, 502], 'hong123');
    expect(db.spSmtOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ctId: { in: [501, 502] }, ownerMbId: 'hong123' } }));
    expect(rows).toEqual([{ orderRowId: 7, title: '의뢰 1', qty: 20, eligibility: { canSubmit: true, reason: null }, claims: [] }]);
    expect(await listCustomerSmtClaims([], 'hong123')).toEqual([]);
  });
});

describe('접수', () => {
  it('접수하면 열린 클레임 한 건 — 주문 번호 · 수량 · 주인을 박제하고 기록을 남긴다', async () => {
    const result = await createSmtClaim(7n, input, 'hong123');
    expect(result).toMatchObject({ ok: true, claim: { id: 3, orderRowId: 7, title: '의뢰 1', quoteRowId: 70, status: 'open', kind: 'assembly' } });
    expect((db.spSmtClaim.create.mock.calls[0]?.[0] as { data: unknown }).data).toMatchObject({
      orderRefId: 7n,
      mbId: 'hong123',
      odId: '2026120512345678',
      ctId: 501,
      activeKey: 'smt:7',
      orderedQty: 20,
      affectedQty: 3,
      createdByRole: 'customer',
      events: { create: { action: 'submitted', actorRole: 'customer', actorMbId: 'hong123', fromStatus: null, toStatus: 'open' } },
    });
  });

  it('남의 의뢰 · 없는 의뢰는 없는 것으로 답한다 — 관리자 대리는 주인을 따지지 않는다', async () => {
    expect(await createSmtClaim(7n, input, 'other')).toEqual({ ok: false, error: 'NOT_FOUND' });
    db.spSmtOrder.findUnique.mockResolvedValueOnce(null);
    expect(await createSmtClaim(7n, input, 'hong123')).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(db.spSmtClaim.create).not.toHaveBeenCalled();
    expect((await createSmtClaim(7n, { ...input, createdByRole: 'admin', createdBy: 'admin' }, null)).ok).toBe(true);
  });

  it('배송 전 · 진행 중인 접수 · 수량 초과는 받지 않는다 — 수량을 모르는 견적에는 상한이 없다', async () => {
    orderInfo.mockResolvedValueOnce({ ...delivered, odStatus: '입금', rowCtStatus: '입금' });
    expect(await createSmtClaim(7n, input, 'hong123')).toEqual({ ok: false, error: 'NOT_DELIVERED' });
    db.spSmtClaim.findFirst.mockResolvedValueOnce({ id: 9n });
    expect(await createSmtClaim(7n, input, 'hong123')).toEqual({ ok: false, error: 'ACTIVE_CLAIM' });
    expect(await createSmtClaim(7n, { ...input, affectedQty: 21 }, 'hong123')).toEqual({ ok: false, error: 'QTY_EXCEEDS_ORDER' });
    expect(db.spSmtClaim.create).not.toHaveBeenCalled();
    db.spSmtQuote.findUnique.mockResolvedValueOnce({ quantity: null });
    expect((await createSmtClaim(7n, { ...input, affectedQty: 999 }, 'hong123')).ok).toBe(true);
  });

  it('검사와 생성 사이에 다른 접수가 들어오면 UNIQUE 가 잡는다', async () => {
    db.spSmtClaim.create.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));
    expect(await createSmtClaim(7n, input, 'hong123')).toEqual({ ok: false, error: 'ACTIVE_CLAIM' });
    db.spSmtClaim.create.mockRejectedValueOnce(new Error('db down'));
    await expect(createSmtClaim(7n, input, 'hong123')).rejects.toThrow('db down');
  });
});

describe('판정 전이', () => {
  it('접수됨 → 검토 중 → 처리 완료 / 처리 불가 — 한 방향이다', () => {
    expect(resolveSmtClaimTransition('open', 'review_started')).toBe('reviewing');
    expect(resolveSmtClaimTransition('reviewing', 'resolved')).toBe('resolved');
    expect(resolveSmtClaimTransition('reviewing', 'rejected')).toBe('rejected');
    expect(resolveSmtClaimTransition('open', 'resolved')).toBeNull();
    expect(resolveSmtClaimTransition('resolved', 'review_started')).toBeNull();
    expect(resolveSmtClaimTransition('rejected', 'resolved')).toBeNull();
  });

  it('검토 시작 — 읽은 판 그대로일 때만 쓰고 기록을 남긴다', async () => {
    const result = await transitionSmtClaim(3n, { action: 'start_review', expectedVersion: 1 }, 'admin');
    expect(result.ok).toBe(true);
    const call = db.spSmtClaim.updateMany.mock.calls[0]?.[0] as { where: unknown; data: Record<string, unknown> };
    expect(call.where).toEqual({ id: 3n, version: 1, status: 'open' });
    expect(call.data).toMatchObject({ status: 'reviewing', adminMbId: 'admin', version: { increment: 1 } });
    expect(call.data.activeKey).toBeUndefined();
    expect(db.spSmtClaimEvent.create).toHaveBeenCalledWith({
      data: { claimId: 3n, action: 'review_started', actorRole: 'admin', actorMbId: 'admin', fromStatus: 'open', toStatus: 'reviewing', note: null },
    });
  });

  it('재작업으로 종결하면 회수 대기에서 시작한다 — 열린 클레임 자리를 비운다', async () => {
    db.spSmtClaim.findUnique.mockResolvedValue(claimRow({ status: 'reviewing', version: 2 }));
    const body = { action: 'resolve' as const, expectedVersion: 2, resolutionKind: 'rework' as const, faultType: 'assembly' as const, response: '재작업해 드리겠습니다' };
    expect((await transitionSmtClaim(3n, body, 'admin')).ok).toBe(true);
    expect((db.spSmtClaim.updateMany.mock.calls[0]?.[0] as { data: unknown }).data).toMatchObject({
      status: 'resolved',
      activeKey: null,
      adminResponse: '재작업해 드리겠습니다',
      resolutionKind: 'rework',
      faultType: 'assembly',
      reworkStatus: 'waiting_return',
      chargeAmount: null,
      refundAmount: null,
    });
    // 환불 협의 · 안내로 종결하면 재작업 진행이 없다.
    await transitionSmtClaim(3n, { ...body, resolutionKind: 'refund_coordination', refundAmount: 50000 }, 'admin');
    expect((db.spSmtClaim.updateMany.mock.calls[1]?.[0] as { data: unknown }).data).toMatchObject({ reworkStatus: null, refundAmount: 50000 });
  });

  it('처리 불가 — 회신을 남기고 닫는다', async () => {
    db.spSmtClaim.findUnique.mockResolvedValue(claimRow({ status: 'reviewing', version: 2 }));
    expect((await transitionSmtClaim(3n, { action: 'reject', expectedVersion: 2, response: '사용 중 손상으로 판단됩니다' }, 'admin')).ok).toBe(true);
    expect((db.spSmtClaim.updateMany.mock.calls[0]?.[0] as { data: unknown }).data).toMatchObject({ status: 'rejected', activeKey: null, faultType: null });
    expect((db.spSmtClaimEvent.create.mock.calls[0]?.[0] as { data: unknown }).data).toMatchObject({ action: 'rejected', note: '사용 중 손상으로 판단됩니다' });
  });

  it('없는 클레임 · 판이 다름 · 순서가 맞지 않음 · 그사이 바뀜은 쓰지 않는다', async () => {
    db.spSmtClaim.findUnique.mockResolvedValueOnce(null);
    expect(await transitionSmtClaim(3n, { action: 'start_review', expectedVersion: 1 }, 'admin')).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await transitionSmtClaim(3n, { action: 'start_review', expectedVersion: 9 }, 'admin')).toEqual({ ok: false, error: 'STALE_CLAIM' });
    expect(await transitionSmtClaim(3n, { action: 'reject', expectedVersion: 1, response: '검토 전 반려' }, 'admin')).toEqual({ ok: false, error: 'INVALID_TRANSITION' });
    expect(db.spSmtClaim.updateMany).not.toHaveBeenCalled();
    db.spSmtClaim.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await transitionSmtClaim(3n, { action: 'start_review', expectedVersion: 1 }, 'admin')).toEqual({ ok: false, error: 'STALE_CLAIM' });
    expect(db.spSmtClaimEvent.create).not.toHaveBeenCalled();
  });
});

describe('재작업 진행', () => {
  const rework = (over: Record<string, unknown> = {}) => claimRow({ status: 'resolved', resolutionKind: 'rework', reworkStatus: 'waiting_return', version: 3, activeKey: null, ...over });

  it('한 칸씩 올리고 내린다', () => {
    expect(canMoveSmtRework('waiting_return', 'returned')).toBe(true);
    expect(canMoveSmtRework('returned', 'waiting_return')).toBe(true);
    expect(canMoveSmtRework('reworking', 'shipped')).toBe(true);
    expect(canMoveSmtRework('waiting_return', 'reworking')).toBe(false);
    expect(canMoveSmtRework('returned', 'returned')).toBe(false);
  });

  it('회수 입고를 적는다 — 메모와 함께 기록에 남는다', async () => {
    db.spSmtClaim.findUnique.mockResolvedValue(rework());
    expect((await moveSmtClaimRework(3n, { to: 'returned', expectedVersion: 3, note: '3장 도착' }, 'admin')).ok).toBe(true);
    expect(db.spSmtClaim.updateMany).toHaveBeenCalledWith({ where: { id: 3n, version: 3, reworkStatus: 'waiting_return' }, data: { reworkStatus: 'returned', version: { increment: 1 } } });
    expect(db.spSmtClaimEvent.create).toHaveBeenCalledWith({
      data: { claimId: 3n, action: 'rework', actorRole: 'admin', actorMbId: 'admin', fromStatus: 'waiting_return', toStatus: 'returned', note: '3장 도착' },
    });
  });

  it('재작업으로 종결한 클레임이 아니면 · 두 칸이면 · 판이 다르면 적지 않는다', async () => {
    db.spSmtClaim.findUnique.mockResolvedValueOnce(claimRow({ status: 'reviewing' }));
    expect(await moveSmtClaimRework(3n, { to: 'returned', expectedVersion: 1 }, 'admin')).toEqual({ ok: false, error: 'NOT_REWORK' });
    db.spSmtClaim.findUnique.mockResolvedValueOnce(rework({ resolutionKind: 'guidance', reworkStatus: null }));
    expect(await moveSmtClaimRework(3n, { to: 'returned', expectedVersion: 3 }, 'admin')).toEqual({ ok: false, error: 'NOT_REWORK' });
    db.spSmtClaim.findUnique.mockResolvedValue(rework());
    expect(await moveSmtClaimRework(3n, { to: 'shipped', expectedVersion: 3 }, 'admin')).toEqual({ ok: false, error: 'INVALID_TRANSITION' });
    expect(await moveSmtClaimRework(3n, { to: 'returned', expectedVersion: 2 }, 'admin')).toEqual({ ok: false, error: 'STALE_CLAIM' });
    expect(db.spSmtClaim.updateMany).not.toHaveBeenCalled();
  });
});

describe('관리자 목록의 수', () => {
  it('할 일이 남은 것 = 접수됨 + 검토 중 + 재작업 진행 중, 끝난 것은 나머지', async () => {
    db.spSmtClaim.count.mockResolvedValueOnce(2).mockResolvedValueOnce(1).mockResolvedValueOnce(3).mockResolvedValueOnce(10);
    expect(await countAdminSmtClaims()).toEqual({ pending: 6, open: 2, reviewing: 1, rework: 3, closed: 4, all: 10 });
  });
});

describe('고객에게 보이는 모양', () => {
  it('담당자 아이디 · 귀책 · 담당자의 메모 · 담당자가 올린 파일은 빼고, 고객이 한 일은 그대로 둔다', () => {
    const event = { id: 1, fromStatus: null, toStatus: 'open', createdAt: '2026-12-05T00:00:00.000Z' };
    const view = toCustomerSmtClaim({
      id: 3,
      orderRowId: 7,
      orderId: 'O-1',
      title: '의뢰 1',
      quoteRowId: 11,
      mbId: 'user1',
      odId: '2026120500001',
      status: 'resolved',
      kind: 'assembly',
      description: '납땜 브리지',
      orderedQty: 10,
      affectedQty: 3,
      requestedRemedy: 'rework',
      version: 4,
      createdByRole: 'customer',
      adminResponse: '무상 재작업해 드립니다',
      faultType: 'assembly',
      resolutionKind: 'rework',
      chargeAmount: null,
      refundAmount: null,
      reworkStatus: 'returned',
      submittedAt: '2026-12-05T00:00:00.000Z',
      reviewStartedAt: null,
      closedAt: null,
      files: [
        { fileId: 1, name: 'a.jpg', size: 10, uploadedBy: 'CUSTOMER', uploadedAt: '2026-12-05T00:00:00.000Z' },
        { fileId: 2, name: 'b.jpg', size: 10, uploadedBy: 'ADMIN', uploadedAt: '2026-12-05T00:00:00.000Z' },
      ],
      events: [
        { ...event, action: 'submitted', actorRole: 'customer', actorMbId: 'user1', note: null },
        { ...event, id: 2, action: 'rework', actorRole: 'admin', actorMbId: 'staff9', fromStatus: 'waiting_return', toStatus: 'returned', note: '3장 도착' },
      ],
    });
    expect(view.faultType).toBeNull();
    expect(view.quoteRowId).toBeNull();
    expect(view.files.map((file) => file.fileId)).toEqual([1]);
    expect(view.events.map((e) => [e.actorMbId, e.note])).toEqual([
      ['user1', null],
      ['', null],
    ]);
    expect(view.adminResponse).toBe('무상 재작업해 드립니다');
    expect(view.reworkStatus).toBe('returned');
  });
});

describe('의뢰를 지울 때의 사진 정리', () => {
  it('그 의뢰의 클레임 사진 행을 지우고 파일서버에서 지울 것을 준다 — 클레임이 없으면 아무것도 하지 않는다', async () => {
    const tx = db as unknown as Parameters<typeof takeSmtClaimFiles>[0];
    db.spSmtClaim.findMany.mockResolvedValueOnce([]);
    expect(await takeSmtClaimFiles(tx, 7n)).toEqual([]);
    expect(db.spFile.findMany).not.toHaveBeenCalled();

    db.spSmtClaim.findMany.mockResolvedValueOnce([{ id: 3n }, { id: 4n }]);
    db.spFile.findMany.mockResolvedValueOnce([{ pathToken: 'tok-a' }]);
    expect(await takeSmtClaimFiles(tx, 7n)).toEqual(['tok-a']);
    const where = { refType: 'sp_smt_claim', refId: { in: [3n, 4n] } };
    expect(db.spFile.findMany).toHaveBeenCalledWith({ where, select: { pathToken: true } });
    expect(db.spFile.deleteMany).toHaveBeenCalledWith({ where });
  });
});
