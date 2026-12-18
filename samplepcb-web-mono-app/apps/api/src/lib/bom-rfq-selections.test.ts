import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { AdminBomRfqSelectionBodyType, BomQuoteSelectedOfferType } from '@sp/api-contract';
import type * as ExchangeRate from './exchange-rate';

// 공급사 비교의 일괄 선정(applyAdminRfqSelections) — docs/SMARTBOM_PARTNER_RFQ.md §6.46.
// 행마다 견적 전체를 다시 쓰던 것을 "한 번 읽고 · 달라진 행만 쓰고 · 전부 아니면 전무"로 바꾼 자리다.
// 옛 방식(한 건씩)과 결과가 같다는 것은 실데이터 대조로 확인했고(§6.46), 여기서는 그 성질을 고정한다.

const prismaMocks = vi.hoisted(() => ({ transaction: vi.fn() }));

vi.mock('./prisma', () => ({ prisma: { $transaction: prismaMocks.transaction } }));
vi.mock('./engine-client', () => ({ engineFetch: vi.fn() }));
vi.mock('./exchange-rate', async (importOriginal) => ({
  ...(await importOriginal<typeof ExchangeRate>()),
  getBomQuoteRuntimeConfig: vi.fn().mockResolvedValue({ usdKrwRate: 1400, exchangeRateSnapshot: null }),
}));

import {
  changedQuoteItemIds,
  computeQuote,
  persistQuoteComputed,
  toItemDto,
  type QuoteItemRow,
} from './bom-quote';
import { applyAdminRfqSelections } from './bom-rfq';

afterEach(() => {
  vi.clearAllMocks();
});

const QUOTE_ID = 7n;
const NOW = new Date('2026-12-18T00:00:00.000Z');

function offer(over: Partial<BomQuoteSelectedOfferType> = {}): BomQuoteSelectedOfferType {
  return {
    offerKey: 'ok2:base',
    supplier: 'digikey',
    supplierSku: 'SKU-1',
    packaging: null,
    breakQty: 1,
    unitPrice: 100,
    currency: 'KRW',
    unitPriceKrw: 100,
    moq: null,
    orderMultiple: null,
    stock: 500,
    priceBreaks: [{ qty: 1, price: 100 }],
    fetchedAt: '2026-12-01T00:00:00.000Z',
    pinned: false,
    ...over,
  };
}

function row(id: bigint, over: Partial<QuoteItemRow> = {}): QuoteItemRow {
  return {
    id,
    quoteId: QUOTE_ID,
    analysisComponentId: null,
    rowIdx: Number(id),
    included: true,
    mpn: `MPN-${String(id)}`,
    manufacturerName: null,
    description: null,
    bomQty: 1,
    orderQty: 10,
    matchStatus: 'auto',
    matchEvidence: null,
    searchRequirements: null,
    recommendedCandidateKey: null,
    selectedCandidateKey: 'cand-1',
    selectionSource: 'auto',
    partId: null,
    selectedOffer: offer(),
    selectedRfqItemId: null,
    lineTotalKrw: new Prisma.Decimal(1000),
    fulfillment: 'normal',
    fulfillmentOn: null,
    sourceRow: null,
    sourceSheetIndex: null,
    sourceSheetName: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

// ── changedQuoteItemIds ──────────────────────────────────────────────────────

describe('changedQuoteItemIds', () => {
  const rows = [
    row(1n),
    row(2n, {
      selectedOffer: offer({ unitPrice: 0.5, currency: 'USD', unitPriceKrw: 700, priceBreaks: [{ qty: 1, price: 0.5 }] }) as unknown as Prisma.JsonValue,
      lineTotalKrw: new Prisma.Decimal(7000),
    }),
    row(3n, { selectedOffer: null, lineTotalKrw: null, matchStatus: 'none', selectionSource: 'none' }),
  ];

  it('아무것도 고치지 않고 같은 환율로 다시 계산하면 달라진 행이 없다', () => {
    const baseline = rows.map((r) => toItemDto(r));
    const computed = computeQuote(rows.map((r) => toItemDto(r)), 1400, 0, 0);
    expect([...changedQuoteItemIds(baseline, computed.items)]).toEqual([]);
  });

  it('고친 행만 잡는다', () => {
    const baseline = rows.map((r) => toItemDto(r));
    const items = rows.map((r) => toItemDto(r));
    const target = items[0];
    if (target === undefined) throw new Error('fixture');
    target.selectedOffer = offer({ offerKey: 'rfq:501', supplier: '협력사', unitPrice: 80, unitPriceKrw: 80, priceBreaks: [{ qty: 1, price: 80 }], pinned: true });
    target.selectionSource = 'partner';
    const computed = computeQuote(items, 1400, 0, 0);
    expect([...changedQuoteItemIds(baseline, computed.items)]).toEqual(['1']);
  });

  it('환율이 바뀌면 달러 행이 함께 잡힌다 — 고르지 않은 행의 원화 환산도 저장돼야 한다', () => {
    const baseline = rows.map((r) => toItemDto(r));
    const computed = computeQuote(rows.map((r) => toItemDto(r)), 1500, 0, 0);
    expect([...changedQuoteItemIds(baseline, computed.items)]).toEqual(['2']);
  });

  it('키 순서와 undefined 키는 차이로 보지 않는다(DB 에 적히는 모양으로 비교)', () => {
    const baseline = rows.map((r) => toItemDto(r));
    const computed = computeQuote(rows.map((r) => toItemDto(r)), 1400, 0, 0);
    const first = computed.items[0];
    if (first?.selectedOffer == null) throw new Error('fixture');
    const { offerKey, ...rest } = first.selectedOffer;
    first.selectedOffer = { ...rest, offerKey, sourcePrice: undefined };
    expect([...changedQuoteItemIds(baseline, computed.items)]).toEqual([]);
  });

  it('저장본에 짝이 없는 행은 달라진 것으로 본다', () => {
    const computed = computeQuote(rows.map((r) => toItemDto(r)), 1400, 0, 0);
    expect([...changedQuoteItemIds([], computed.items)]).toEqual(['1', '2', '3']);
  });
});

// ── persistQuoteComputed — changedItemIds · selectionEvents ──────────────────

function buildPersistTx(itemIds: bigint[]) {
  return {
    spBomQuote: {
      findUnique: vi.fn().mockResolvedValue({ activeAnalysisRunId: null, items: itemIds.map((id) => ({ id })) }),
      update: vi.fn().mockResolvedValue({}),
    },
    spBomQuoteItem: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn().mockResolvedValue({}),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    spBomAnalysisComponent: { findMany: vi.fn().mockResolvedValue([]) },
    spBomQuoteSelectionEvent: {
      create: vi.fn().mockResolvedValue({}),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

describe('persistQuoteComputed changedItemIds · selectionEvents', () => {
  const rows = [row(10n), row(11n), row(12n)];
  const computed = computeQuote(rows.map((r) => toItemDto(r)), null, 0, 0);
  const event = (itemId: string) => ({
    itemId,
    source: 'admin' as const,
    actorId: 'admin',
    previousCandidateKey: null,
    selectedCandidateKey: null,
    previousMpn: null,
    selectedMpn: null,
    previousOfferKey: null,
    selectedOfferKey: null,
    previousLineTotalKrw: null,
    selectedLineTotalKrw: null,
    reasonCodes: [],
  });

  it('changedItemIds 를 주면 그 행만 쓴다', async () => {
    const tx = buildPersistTx([10n, 11n, 12n]);
    await persistQuoteComputed(
      QUOTE_ID,
      computed,
      null,
      { changedItemIds: new Set(['11']) },
      tx as unknown as Prisma.TransactionClient,
    );
    expect(tx.spBomQuoteItem.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.spBomQuoteItem.updateMany.mock.calls[0]?.[0]).toMatchObject({ where: { id: 11n, quoteId: QUOTE_ID } });
    // 합계는 행을 쓰지 않아도 항상 적는다.
    expect(tx.spBomQuote.update).toHaveBeenCalledTimes(1);
  });

  it('changedItemIds 가 없으면 지금까지처럼 모든 행을 쓴다', async () => {
    const tx = buildPersistTx([10n, 11n, 12n]);
    await persistQuoteComputed(QUOTE_ID, computed, null, {}, tx as unknown as Prisma.TransactionClient);
    expect(tx.spBomQuoteItem.updateMany).toHaveBeenCalledTimes(3);
  });

  it('견적에 없는 행 id 는 changedItemIds 와 무관하게 거부한다', async () => {
    const tx = buildPersistTx([10n, 11n]);
    await expect(
      persistQuoteComputed(
        QUOTE_ID,
        computed,
        null,
        { changedItemIds: new Set<string>() },
        tx as unknown as Prisma.TransactionClient,
      ),
    ).rejects.toThrow('does not belong to quote');
  });

  it('selectionEvents 는 행마다 한 건을 한 번에 적는다', async () => {
    const tx = buildPersistTx([10n, 11n, 12n]);
    await persistQuoteComputed(
      QUOTE_ID,
      computed,
      null,
      { selectionEvents: [event('10'), event('12')], changedItemIds: new Set(['10', '12']) },
      tx as unknown as Prisma.TransactionClient,
    );
    expect(tx.spBomQuoteSelectionEvent.create).not.toHaveBeenCalled();
    expect(tx.spBomQuoteSelectionEvent.createMany).toHaveBeenCalledTimes(1);
    const created = tx.spBomQuoteSelectionEvent.createMany.mock.calls[0]?.[0] as { data: { quoteItemId: bigint }[] };
    expect(created.data.map((entry) => entry.quoteItemId)).toEqual([10n, 12n]);
  });
});

// ── applyAdminRfqSelections ──────────────────────────────────────────────────

interface RfqItemFixture {
  id: bigint;
  quoteItemId: bigint;
  unitPrice: number | null;
  quoteId?: bigint;
  parentPartnerId?: bigint;
}

function buildSelectionTx(input: {
  rows: QuoteItemRow[];
  status?: string;
  enrichStatus?: string;
  rfqItems?: RfqItemFixture[];
}) {
  const quote = {
    id: QUOTE_ID,
    status: input.status ?? 'reviewing',
    enrichStatus: input.enrichStatus ?? 'done',
    setQty: 1,
    spareQty: 0,
    shippingFee: 3000,
    managementFee: 0,
    usdKrwRateUsed: new Prisma.Decimal(1400),
    exchangeRateSnapshot: null,
    partnerFxRates: null,
    activeAnalysisRunId: null,
    items: input.rows,
    sheets: [],
  };
  const rfqItems = new Map((input.rfqItems ?? []).map((item) => [item.id, item] as const));
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ id: QUOTE_ID }]),
    spBomQuote: {
      findUnique: vi.fn().mockResolvedValue(quote),
      update: vi.fn().mockResolvedValue({}),
    },
    spBomQuoteItem: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn().mockResolvedValue({}),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    spBomRfqItem: {
      findUnique: vi.fn(({ where }: { where: { id: bigint } }) => {
        const item = rfqItems.get(where.id);
        if (item === undefined) return Promise.resolve(null);
        return Promise.resolve({
          id: item.id,
          quoteItemId: item.quoteItemId,
          unitPrice: item.unitPrice === null ? null : new Prisma.Decimal(item.unitPrice),
          currency: 'KRW',
          replyQty: null,
          moq: null,
          stock: 100,
          rfq: {
            quoteId: item.quoteId ?? QUOTE_ID,
            parentPartnerId: item.parentPartnerId ?? 0n,
            respondedAt: NOW,
            partner: { name: '파트너사1' },
          },
        });
      }),
    },
    spBomQuoteCandidate: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue(null) },
    spPart: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue(null) },
    spBomAnalysisComponent: { findMany: vi.fn().mockResolvedValue([]) },
    spBomQuoteSelectionEvent: {
      create: vi.fn().mockResolvedValue({}),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
  };
}
type SelectionTx = ReturnType<typeof buildSelectionTx>;

function runWith(tx: SelectionTx, changes: AdminBomRfqSelectionBodyType[]) {
  prismaMocks.transaction.mockImplementation(async (callback: (client: SelectionTx) => Promise<unknown>) => callback(tx));
  return applyAdminRfqSelections(QUOTE_ID, changes, 'admin');
}

describe('applyAdminRfqSelections', () => {
  it('여러 행을 한 번에 선정한다 — 견적은 한 번 읽고 달라진 행만 쓴다', async () => {
    const tx = buildSelectionTx({
      rows: [row(1n), row(2n), row(3n), row(4n)],
      rfqItems: [
        { id: 501n, quoteItemId: 1n, unitPrice: 80 },
        { id: 503n, quoteItemId: 3n, unitPrice: 50 },
      ],
    });
    const outcome = await runWith(tx, [
      { kind: 'partner', itemId: '1', rfqItemId: 501 },
      { kind: 'partner', itemId: '3', rfqItemId: 503 },
    ]);

    expect(outcome).toEqual({ result: 'ok', applied: 2 });
    expect(prismaMocks.transaction).toHaveBeenCalledTimes(1);
    // 견적 행을 먼저 잠근다(회신 저장·견적요청 발송과 같은 잠금).
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    // 고른 두 행만 쓴다 — 4행을 두 번(8회) 쓰던 자리다.
    expect(tx.spBomQuoteItem.updateMany).toHaveBeenCalledTimes(2);
    const written = tx.spBomQuoteItem.updateMany.mock.calls.map(
      (call) => call[0] as { where: { id: bigint }; data: { selectionSource: string; selectedOffer: { offerKey: string }; lineTotalKrw: number } },
    );
    expect(written.map((entry) => [entry.where.id, entry.data.selectionSource, entry.data.selectedOffer.offerKey, entry.data.lineTotalKrw])).toEqual([
      [1n, 'partner', 'rfq:501', 800],
      [3n, 'partner', 'rfq:503', 500],
    ]);
    // 합계는 한 번 — 800 + 1000 + 500 + 1000, 운송료 3000.
    expect(tx.spBomQuote.update).toHaveBeenCalledTimes(1);
    expect(tx.spBomQuote.update.mock.calls[0]?.[0]).toMatchObject({
      data: { itemsTotal: 3300, finalTotal: 6300, uncostedCount: 0, usdKrwRateUsed: 1400 },
    });
    // 감사 이벤트는 행마다 한 건, 선정 전·후 금액을 담는다.
    const events = tx.spBomQuoteSelectionEvent.createMany.mock.calls[0]?.[0] as {
      data: { quoteItemId: bigint; previousLineTotalKrw: number; selectedLineTotalKrw: number; previousOfferKey: string; selectedOfferKey: string; actorId: string }[];
    };
    expect(events.data.map((entry) => [entry.quoteItemId, entry.previousOfferKey, entry.selectedOfferKey, entry.previousLineTotalKrw, entry.selectedLineTotalKrw, entry.actorId])).toEqual([
      [1n, 'ok2:base', 'rfq:501', 1000, 800, 'admin'],
      [3n, 'ok2:base', 'rfq:503', 1000, 500, 'admin'],
    ]);
    // 선정 포인터.
    expect(tx.spBomQuoteItem.update.mock.calls.map((call): unknown => call[0])).toEqual([
      { where: { id: 1n }, data: { selectedRfqItemId: 501n } },
      { where: { id: 3n }, data: { selectedRfqItemId: 503n } },
    ]);
  });

  it('한 행이라도 안 되면 아무것도 쓰지 않고 안 되는 행을 모두 돌려준다', async () => {
    const tx = buildSelectionTx({
      rows: [row(1n), row(2n), row(3n)],
      rfqItems: [
        { id: 501n, quoteItemId: 1n, unitPrice: 80 },
        { id: 502n, quoteItemId: 2n, unitPrice: null },
        // 다른 견적의 회신·마스터딜러 하위 회신은 고를 수 없다.
        { id: 503n, quoteItemId: 3n, unitPrice: 50, parentPartnerId: 9n },
      ],
    });
    const outcome = await runWith(tx, [
      { kind: 'partner', itemId: '1', rfqItemId: 501 },
      { kind: 'partner', itemId: '2', rfqItemId: 502 },
      { kind: 'partner', itemId: '3', rfqItemId: 503 },
      { kind: 'partner', itemId: '99', rfqItemId: 501 },
      { kind: 'partner', itemId: '1', rfqItemId: null },
    ]);

    expect(outcome).toEqual({
      result: 'rejected',
      failures: [
        { itemId: '2', reason: 'not-priced' },
        { itemId: '3', reason: 'rfq-item-not-found' },
        { itemId: '99', reason: 'item-not-found' },
        { itemId: '1', reason: 'duplicate-item' },
      ],
    });
    expect(tx.spBomQuoteItem.updateMany).not.toHaveBeenCalled();
    expect(tx.spBomQuoteItem.update).not.toHaveBeenCalled();
    expect(tx.spBomQuote.update).not.toHaveBeenCalled();
    expect(tx.spBomQuoteSelectionEvent.createMany).not.toHaveBeenCalled();
  });

  it('거절은 예외로 트랜잭션을 되돌린다 — 그사이 쓴 것(굳힌 환율 등)이 남지 않는다', async () => {
    const tx = buildSelectionTx({ rows: [row(1n)] });
    let thrown: unknown = null;
    prismaMocks.transaction.mockImplementation(async (callback: (client: SelectionTx) => Promise<unknown>) => {
      try {
        return await callback(tx);
      } catch (error) {
        thrown = error;
        throw error;
      }
    });
    const outcome = await applyAdminRfqSelections(QUOTE_ID, [{ kind: 'partner', itemId: '1', rfqItemId: 999 }], 'admin');
    expect(outcome).toEqual({ result: 'rejected', failures: [{ itemId: '1', reason: 'rfq-item-not-found' }] });
    expect(thrown).toBeInstanceOf(Error);
  });

  it('선정을 해제하면 구매 조건과 포인터를 비운다', async () => {
    const selected = row(1n, {
      selectionSource: 'partner',
      selectedCandidateKey: null,
      selectedRfqItemId: 501n,
      selectedOffer: offer({ offerKey: 'rfq:501', supplier: '파트너사1', pinned: true }) as unknown as Prisma.JsonValue,
    });
    const tx = buildSelectionTx({ rows: [selected, row(2n)] });
    const outcome = await runWith(tx, [{ kind: 'partner', itemId: '1', rfqItemId: null }]);

    expect(outcome).toEqual({ result: 'ok', applied: 1 });
    expect(tx.spBomQuoteItem.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.spBomQuoteItem.updateMany.mock.calls[0]?.[0]).toMatchObject({
      where: { id: 1n, quoteId: QUOTE_ID },
      data: { selectionSource: 'none', selectedOffer: Prisma.DbNull, lineTotalKrw: null },
    });
    expect(tx.spBomQuoteItem.updateMany.mock.calls[1]?.[0]).toEqual({
      where: { quoteId: QUOTE_ID, id: { in: [1n] } },
      data: { selectedRfqItemId: null },
    });
    expect(tx.spBomQuote.update.mock.calls[0]?.[0]).toMatchObject({ data: { itemsTotal: 1000, uncostedCount: 1 } });
  });

  it('검토 단계가 아니면 막는다', async () => {
    const tx = buildSelectionTx({ rows: [row(1n)], status: 'answered' });
    const outcome = await runWith(tx, [{ kind: 'partner', itemId: '1', rfqItemId: null }]);
    expect(outcome).toEqual({ result: 'invalid-status', status: 'answered' });
    expect(tx.spBomQuoteItem.updateMany).not.toHaveBeenCalled();
  });

  it('공급사 시세 확인이 도는 중에는 공급사 구매 조건이 섞인 묶음을 통째로 막는다', async () => {
    const tx = buildSelectionTx({ rows: [row(1n), row(2n)], enrichStatus: 'searching' });
    const outcome = await runWith(tx, [
      { kind: 'partner', itemId: '1', rfqItemId: null },
      { kind: 'supplier', itemId: '2', candidateKey: 'cand-1', offerKey: 'ok2:other' },
    ]);
    expect(outcome).toEqual({ result: 'supplier-refresh-running' });
    expect(tx.spBomQuoteItem.updateMany).not.toHaveBeenCalled();
  });

  it('지금 선정된 기술 후보가 아니면 공급사 구매 조건을 고를 수 없다', async () => {
    const tx = buildSelectionTx({ rows: [row(1n)] });
    const outcome = await runWith(tx, [
      { kind: 'supplier', itemId: '1', candidateKey: 'cand-other', offerKey: 'ok2:other' },
    ]);
    expect(outcome).toEqual({ result: 'rejected', failures: [{ itemId: '1', reason: 'candidate-not-current' }] });
  });
});
