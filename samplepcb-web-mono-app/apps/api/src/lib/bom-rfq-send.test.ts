import { beforeEach, describe, expect, it, vi } from 'vitest';

// 협력사 견적요청 보내기 — 견적을 잠근 뒤에 상태를 다시 본다(docs/SMARTSMT_INTEGRATION.md §31.4).
const { tx } = vi.hoisted(() => ({
  tx: { $queryRaw: vi.fn(), spBomRfq: { findMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() } },
}));
vi.mock('./prisma', () => ({ prisma: { $transaction: (work: (client: typeof tx) => unknown) => work(tx) } }));
vi.mock('./engine-client', () => ({ engineFetch: vi.fn() }));
const { RfqQuoteClosedError, diffSendRfqs } = await import('./bom-rfq');

beforeEach(() => {
  vi.clearAllMocks();
  tx.spBomRfq.findMany.mockResolvedValue([]);
});

describe('견적요청 보내기', () => {
  it('보내는 사이 견적이 닫혔거나 지워졌으면 아무것도 보내지 않는다 — 취소 · 회신 확정 · 진행 건 다시 만들기', async () => {
    for (const locked of [[{ status: 'canceled' }], [{ status: 'answered' }], [{ status: 'closed' }], []]) {
      tx.$queryRaw.mockResolvedValue(locked);
      await expect(diffSendRfqs(1800n, [3])).rejects.toBeInstanceOf(RfqQuoteClosedError);
    }
    expect(tx.spBomRfq.findMany).not.toHaveBeenCalled();
    expect(tx.spBomRfq.createMany).not.toHaveBeenCalled();
  });

  it('요청 · 검토 중인 견적은 그대로 보낸다', async () => {
    for (const status of ['requested', 'reviewing']) {
      tx.$queryRaw.mockResolvedValue([{ status }]);
      expect(await diffSendRfqs(1800n, [])).toMatchObject({ added: 0, kept: 0, removed: 0 });
    }
  });
});
