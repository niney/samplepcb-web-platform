import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as G5Db from './g5-db';

// PCB 확정가 게이트 — SMT 의뢰의 파트(docs/SMARTSMT_INTEGRATION.md §13.8 · §29.5). DB · 카트는 흉내다.
const { db, links, partRef } = vi.hoisted(() => ({
  db: { spOrderSpec: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() } },
  links: vi.fn(),
  partRef: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getCartOrderLinks: links, getCartStates: vi.fn() }));
vi.mock('./smartsmt-part-gate', () => ({ smtPartRefOf: partRef }));

const { checkPcbPriceGate } = await import('./pcb-price');
const cartLine = (ctStatus: string | null) =>
  new Map(ctStatus === null ? [] : [[501, { odId: '2026122400000001', ctStatus, ordered: ctStatus !== '쇼핑' }]]);

beforeEach(() => {
  vi.clearAllMocks();
  db.spOrderSpec.findFirst.mockResolvedValue({ id: 21n, status: 'active', ctId: null });
  partRef.mockResolvedValue({ kind: 'pcb', ctId: 501 });
});

describe('SMT 의뢰의 PCB 파트 — 확정가를 넣을 수 있는가', () => {
  it.each([
    ['쇼핑', 'IN_CART'],
    ['주문', 'ALREADY_ORDERED'],
    ['입금', 'ALREADY_ORDERED'],
    ['완료', 'ALREADY_ORDERED'],
  ])('카트 줄이 %s → %s', async (ctStatus, error) => {
    links.mockResolvedValue(cartLine(ctStatus));
    expect(await checkPcbPriceGate(21n)).toMatchObject({ ok: false, error, status: 409 });
  });

  it('주문을 취소했거나 장바구니에서 뺀 의뢰는 다시 정할 수 있다 — 새 견적으로 다시 주문받는다', async () => {
    for (const ctStatus of ['취소', '반품', '품절', '삭제', null]) {
      links.mockResolvedValue(cartLine(ctStatus));
      expect(await checkPcbPriceGate(21n), String(ctStatus)).toMatchObject({ ok: true });
    }
  });

  it('메탈마스크는 담아 둔 동안에도 정할 수 있다 — 주문된 뒤에만 막는다(§19)', async () => {
    partRef.mockResolvedValue({ kind: 'stencil', ctId: 501 });
    links.mockResolvedValue(cartLine('쇼핑'));
    expect(await checkPcbPriceGate(21n)).toMatchObject({ ok: true });
    links.mockResolvedValue(cartLine('입금'));
    expect(await checkPcbPriceGate(21n)).toMatchObject({ ok: false, error: 'ALREADY_ORDERED' });
  });
});
