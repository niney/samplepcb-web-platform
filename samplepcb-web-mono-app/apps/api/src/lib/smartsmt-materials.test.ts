import { beforeEach, describe, expect, it, vi } from 'vitest';

// SMT 의뢰의 자재 입고 판정(docs §13.7) — 파트의 Case 가 자기 트랙에서 한 입고 확인을 읽는다. DB 는 흉내다.
const { db } = vi.hoisted(() => ({
  db: {
    spOrderSpec: { findUnique: vi.fn() },
    spPcbPo: { findFirst: vi.fn() },
    spPcbShipmentPo: { findFirst: vi.fn() },
    spPcbShipment: { findFirst: vi.fn() },
    spBomQuote: { findUnique: vi.fn() },
  },
}));
vi.mock('./prisma', () => ({ prisma: db }));

const { bomMaterial, loadSmtMaterials, requestedSmtKinds, specMaterial } = await import('./smartsmt-materials');

const pcbPo = (status: string, over: Record<string, unknown> = {}) => ({ id: 31n, status, reorderRound: 0, destinationCountry: null, ...over });
const shipment = (status: string, receivedAt: Date | null = null) => ({ status, receivedAt });
const bomPo = (
  status: string,
  ship: { status: string; mode?: string; receivedAt?: Date | null } | null = null,
  shortage: { recoveryPoItemId: bigint | null } | null = null,
) => ({
  status,
  shipmentLink: ship === null ? null : { shipment: { status: ship.status, mode: ship.mode ?? 'domestic', receivedAt: ship.receivedAt ?? null } },
  items: [{ shortage }],
});
const NOW = new Date('2026-12-05T03:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', category: 'standard' });
  db.spPcbPo.findFirst.mockResolvedValue(null);
  db.spPcbShipmentPo.findFirst.mockResolvedValue(null);
  db.spPcbShipment.findFirst.mockResolvedValue(null);
  db.spBomQuote.findUnique.mockResolvedValue(null);
});

describe('시킨 파트', () => {
  it('공정 목록에 있는 파트만 — 목록이 없는 견적서는 전부 시킨 것으로 본다', () => {
    expect(requestedSmtKinds(['pcb', 'smt'])).toEqual(['pcb']);
    expect(requestedSmtKinds(['parts', 'stencil', 'pcb', 'smt'])).toEqual(['pcb', 'stencil', 'parts']);
    expect(requestedSmtKinds(['smt'])).toEqual([]);
    expect(requestedSmtKinds(null)).toEqual(['pcb', 'stencil', 'parts']);
    expect(requestedSmtKinds(undefined)).toEqual(['pcb', 'stencil', 'parts']);
  });
});

describe('PCB · 메탈마스크 Case 의 자재', () => {
  it('지워진 스펙은 없는 것으로 본다', async () => {
    db.spOrderSpec.findUnique.mockResolvedValue(null);
    expect(await specMaterial(21n)).toBeNull();
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'deleted', category: 'standard' });
    expect(await specMaterial(21n)).toBeNull();
  });

  it('발주 전 · 생산 중 · 운송 중은 아직 입고가 아니다', async () => {
    expect(await specMaterial(21n)).toEqual({ received: false, shortLabel: '발주 준비' });
    // 최상위 발주의 최신 회차를 본다.
    expect(db.spPcbPo.findFirst).toHaveBeenCalledWith({ where: { specId: 21n, parentPartnerId: 0n }, orderBy: { reorderRound: 'desc' } });

    db.spPcbPo.findFirst.mockResolvedValue(pcbPo('producing'));
    expect(await specMaterial(21n)).toEqual({ received: false, shortLabel: '생산 중' });

    db.spPcbPo.findFirst.mockResolvedValue(pcbPo('produced'));
    db.spPcbShipmentPo.findFirst.mockResolvedValue({ shipmentId: 5n });
    db.spPcbShipment.findFirst.mockResolvedValue(shipment('shipped'));
    expect(await specMaterial(21n)).toEqual({ received: false, shortLabel: '입고 중' });
  });

  it('관리자향 선적이 입고 확인되면 입고 완료', async () => {
    db.spPcbPo.findFirst.mockResolvedValue(pcbPo('produced'));
    db.spPcbShipmentPo.findFirst.mockResolvedValue({ shipmentId: 5n });
    db.spPcbShipment.findFirst.mockResolvedValue(shipment('received', NOW));
    expect(await specMaterial(21n)).toEqual({ received: true, shortLabel: '입고 완료' });
    expect((db.spPcbShipment.findFirst.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ id: 5n, receiverKind: 'admin' });
  });

  it('메탈마스크는 확인 구간을 스텐실 말로 — A/S 회차면 그 회차를 기다린다', async () => {
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', category: 'metalMask' });
    db.spPcbPo.findFirst.mockResolvedValue(pcbPo('eq_requested'));
    expect(await specMaterial(22n)).toEqual({ received: false, shortLabel: '제작 전 확인' });
    db.spPcbPo.findFirst.mockResolvedValue(pcbPo('producing', { reorderRound: 1 }));
    expect(await specMaterial(22n)).toEqual({ received: false, shortLabel: 'A/S 생산 중' });
  });
});

describe('부품 Case 의 자재', () => {
  const quote = (pos: ReturnType<typeof bomPo>[], status = 'reviewing') => ({ status, pos });

  it('지워졌거나 취소된 견적은 없는 것으로 본다', async () => {
    expect(await bomMaterial(88n)).toBeNull();
    db.spBomQuote.findUnique.mockResolvedValue(quote([], 'canceled'));
    expect(await bomMaterial(88n)).toBeNull();
  });

  it('발주서가 없으면 조달 준비 — 빈 Case 를 입고로 보지 않는다', async () => {
    db.spBomQuote.findUnique.mockResolvedValue(quote([]));
    expect(await bomMaterial(88n)).toEqual({ received: false, shortLabel: '조달 준비' });
  });

  it('가장 느린 발주서가 말한다 — 일부만 입고됐으면 아직이다', async () => {
    db.spBomQuote.findUnique.mockResolvedValue(quote([bomPo('confirmed', { status: 'received', receivedAt: NOW }), bomPo('issued')]));
    expect(await bomMaterial(88n)).toEqual({ received: false, shortLabel: '조달 중' });
    db.spBomQuote.findUnique.mockResolvedValue(
      quote([bomPo('confirmed', { status: 'received', receivedAt: NOW }), bomPo('confirmed', { status: 'customs', mode: 'international' })]),
    );
    expect(await bomMaterial(88n)).toEqual({ received: false, shortLabel: '통관 중' });
  });

  it('모든 발주서가 입고 확인되면 입고 완료', async () => {
    db.spBomQuote.findUnique.mockResolvedValue(
      quote([bomPo('confirmed', { status: 'received', receivedAt: NOW }), bomPo('closed', { status: 'received', receivedAt: NOW })]),
    );
    expect(await bomMaterial(88n)).toEqual({ received: true, shortLabel: '입고 완료' });
  });

  it('풀리지 않은 공급 부족 · 도착만 하고 입고 확인이 없는 선적은 입고 완료가 아니다', async () => {
    db.spBomQuote.findUnique.mockResolvedValue(quote([bomPo('confirmed', { status: 'received', receivedAt: NOW }, { recoveryPoItemId: null })]));
    expect(await bomMaterial(88n)).toEqual({ received: false, shortLabel: '입고 확인 중' });
    // 대체 발주로 풀린 부족은 막지 않는다.
    db.spBomQuote.findUnique.mockResolvedValue(quote([bomPo('confirmed', { status: 'received', receivedAt: NOW }, { recoveryPoItemId: 9n })]));
    expect((await bomMaterial(88n))?.received).toBe(true);
    db.spBomQuote.findUnique.mockResolvedValue(quote([bomPo('confirmed', { status: 'delivered' })]));
    expect(await bomMaterial(88n)).toEqual({ received: false, shortLabel: '입고 확인 중' });
  });
});

describe('의뢰의 자재', () => {
  it('시킨 파트를 싣는다 — Case 가 없거나 지워졌으면 준비 중. Case 없는 메탈마스크는 싣지 않는다(담당자가 적는 기록이 말한다, §19)', async () => {
    db.spPcbPo.findFirst.mockResolvedValue(pcbPo('producing'));
    db.spBomQuote.findUnique.mockResolvedValue(null);
    const rows = await loadSmtMaterials(['pcb', 'stencil', 'parts'], [{ kind: 'pcb', refId: 21n }, { kind: 'parts', refId: 88n }]);
    expect(rows).toEqual([
      { kind: 'pcb', refId: 21n, received: false, shortLabel: '생산 중' },
      // 부품 Case 가 지워졌다.
      { kind: 'parts', refId: null, received: false, shortLabel: '준비 중' },
    ]);
    // Case 없는 PCB 도 싣지 않는다(§34.4) — 만들지 않았거나 지워졌다.
    expect(await loadSmtMaterials(['pcb'], [])).toEqual([]);
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'deleted', category: 'standard' });
    expect(await loadSmtMaterials(['pcb'], [{ kind: 'pcb', refId: 21n }])).toEqual([]);
    // 메탈마스크도 Case 가 있으면 PCB 와 같은 판정으로 말한다.
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', category: 'metalMask' });
    expect(await loadSmtMaterials(['stencil'], [{ kind: 'stencil', refId: 22n }])).toEqual([
      { kind: 'stencil', refId: 22n, received: false, shortLabel: '생산 중' },
    ]);
    // 시키지 않은 파트는 Case 가 있어도 보지 않는다.
    expect(await loadSmtMaterials([], [{ kind: 'pcb', refId: 21n }])).toEqual([]);
  });
});
