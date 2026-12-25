import { beforeEach, describe, expect, it, vi } from 'vitest';

// 부품 진행 건이 고른 부품이 옛 수량 때의 것인가(docs/SMARTSMT_INTEGRATION.md §31.3) — 시각과 세트 수는 12-25 서버의 #207 · #193 을 줄인 것이다.
const { db } = vi.hoisted(() => ({ db: { spBomQuote: { findUnique: vi.fn() }, spBomQuoteItem: { findMany: vi.fn() } } }));
vi.mock('./prisma', () => ({ prisma: db }));
const { loadSmtOldParts } = await import('./smartsmt-old-parts');

const CASE = 2187n;
const SOURCE = 2166n;
const at = (second: number): Date => new Date(Date.UTC(2026, 11, 25, 0, 6, second));
interface Part {
  mpn: string;
  sku: string | null;
}
const part = (mpn: string, sku: string | null = `${mpn}-1`): Part => ({ mpn, sku });
/** 견적서의 부품 줄 — 옛 수량(101세트) 때 고른 부품이 적혀 온다(판 15~). */
const lineOf = (rowIdx: number, { mpn, sku }: Part) => ({ row_idx: rowIdx, mpn, supplier: sku === null ? null : 'digikey', supplier_sku: sku, qty: 101 });
/** 251세트를 조립하는데 부품은 101세트로 계산해 온 견적. */
const envelope = (parts: readonly Part[] = [], block: Record<string, unknown> = {}): unknown => ({
  header: { quantities: { total_set_qty: 251 } },
  quote: {
    quantity: 251,
    integrated: {
      blocks: [{
        block: 'PARTS', included: true, reason: 'QTY_MISMATCH', quote_ref: String(SOURCE), source_qty: 101,
        detail: { lines: parts.map((entry, rowIdx) => lineOf(rowIdx, entry)), qty_mismatch: { assembled_qty: 251, source_qty: 101 } }, ...block,
      }],
    },
  },
});
const row = (rowIdx: number, { mpn, sku }: Part, selectionSource = 'auto') => ({
  rowIdx, mpn, selectionSource, selectedOffer: sku === null ? null : { supplier: 'digikey', supplierSku: sku, unitPriceKrw: 12 },
});
const rowsOf = (parts: readonly Part[]) => parts.map((entry, rowIdx) => row(rowIdx, entry));
const mock = (over: { mine?: object | null; source?: object | null; picked?: object[]; copied?: object[] } = {}): void => {
  const mine = over.mine === null ? null : { status: 'requested', setQty: 251, spareQty: 0, createdAt: at(52), ...over.mine };
  const source = over.source === null ? null : { mbId: 'apibot', setQty: 250, spareQty: 1, updatedAt: at(53), ...over.source };
  db.spBomQuote.findUnique.mockImplementation(({ where }: { where: { id: bigint } }) => Promise.resolve(where.id === CASE ? mine : source));
  db.spBomQuoteItem.findMany.mockImplementation(({ where }: { where: { quoteId: bigint } }) => Promise.resolve(where.quoteId === SOURCE ? (over.picked ?? []) : (over.copied ?? [])));
};
/** 101세트 때 고른 부품 넷 — 견적서에 적혀 왔고, 다시 고르기 전에 복제했으면 진행 건도 이것이다. */
const OLD = [part('A'), part('B'), part('C', 'C-CUT'), part('D')];
/** SmartSMT 가 251세트로 다시 고른 것 — B 는 다른 부품, C 는 다른 포장. */
const NEW = [part('A'), part('B2'), part('C', 'C-REEL'), part('D')];

beforeEach(() => {
  vi.clearAllMocks();
  mock();
});

describe('부품 진행 건이 고른 부품이 옛 수량 때의 것인가', () => {
  it('세트 수가 맞게 온 견적이면 DB 를 읽지 않는다', async () => {
    expect(await loadSmtOldParts(envelope(OLD, { reason: null, detail: {} }), CASE)).toBeNull();
    expect(await loadSmtOldParts(null, CASE)).toBeNull();
    expect(db.spBomQuote.findUnique).not.toHaveBeenCalled();
  });

  it('원본이 다시 골라지기 전에 복제했으면 다른 줄을 센다 — 품번 · 판매처 · 판매처 번호를 견주고, 단가만 다른 줄은 같다', async () => {
    // 단가는 새 수량의 구간으로 다시 찍혀 다르다(0).
    const copied = rowsOf(OLD).map((entry) => ({ ...entry, selectedOffer: { ...entry.selectedOffer, unitPriceKrw: 99 } }));
    mock({ picked: [...rowsOf(NEW), row(9, part('Z'))], copied });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toEqual({ quoteSets: 251, partSets: 101, changedLines: 2, staffLines: 0 });
    // 사는 줄만 견준다 — 고객 제공 · 미실장 줄은 원본에서도 사지 않을 것이다.
    expect(db.spBomQuoteItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { quoteId: CASE, included: true } }));
    // 부품이 적히지 않은 견적서(판 14 이하)는 진행 건의 줄로 견준다.
    const v14 = envelope([], { detail: { lines: OLD.map((_part, rowIdx) => ({ row_idx: rowIdx, qty: 101 })), qty_mismatch: { assembled_qty: 251, source_qty: 101 } } });
    expect(await loadSmtOldParts(v14, CASE)).toMatchObject({ changedLines: 2 });
  });

  it('재고가 모자라 구매 조건을 비운 줄 — 원래 고른 것(견적서)과 견준다. 원본도 그것을 다시 골랐으면 다시 만들어도 같다', async () => {
    const copied = rowsOf(OLD).map((entry) => (entry.rowIdx >= 2 ? { ...entry, selectedOffer: null } : entry));
    mock({ picked: rowsOf([part('A'), part('B'), part('C', 'C-REEL'), part('D')]), copied });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toMatchObject({ changedLines: 1 });
    mock({ picked: rowsOf(OLD), copied });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
    // 원본에서도 재고가 모자라 비워졌다(12-24 서버 #175 의 13줄) — 진행 건과 같다. 그 뒤에 원본이 저장만 됐어도 알리지 않는다.
    mock({ picked: copied, copied });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
  });

  it('담당자가 진행 건에서 바꾼 줄은 세지 않는다 — 일부러 다르게 고른 것이다. 몇 줄인지는 알린다(다시 만들면 지워진다)', async () => {
    const staff = [row(0, part('A9'), 'admin'), row(1, part('B9'), 'partner'), row(2, part('C', 'C-CUT')), row(3, part('D')), row(20, part('EXTRA'), 'catalog')];
    mock({ picked: rowsOf(NEW), copied: staff });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toEqual({ quoteSets: 251, partSets: 101, changedLines: 1, staffLines: 3 });
    // 맞게 복제한 건에서 담당자가 한 줄을 바꿨고, 고객이 원본을 저장만 했다(고친 시각만 바뀐다) — 옛 부품이 아니다.
    mock({ picked: rowsOf(OLD), copied: [row(0, part('A9'), 'admin'), ...rowsOf(OLD).slice(1)] });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
    // 사는 줄을 담당자가 모두 골랐다 — 원본을 찾지 못해도 물을 것이 없다.
    mock({ source: null, copied: staff.filter((entry) => entry.selectionSource !== 'auto') });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
  });

  it('옮겨 온 부품이 견적서와 다르면 다시 고른 뒤에 복제한 것이다 — 그 뒤에 원본이 어떻게 바뀌었든 알리지 않는다', async () => {
    // 12-25 #207 — 125줄 가운데 5줄이 견적서와 달랐다. 고객이 그 뒤에 수량을 또 바꿔 원본이 다른 세트 수여도, 다른 부품을 골랐어도 같다.
    for (const source of [{}, { setQty: 101, spareQty: 0 }, null]) {
      mock({ source, picked: rowsOf([part('A'), part('B3'), part('C', 'C-TRAY'), part('D')]), copied: rowsOf(NEW) });
      expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
    }
    expect(db.spBomQuoteItem.findMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: { quoteId: SOURCE } }));
  });

  it('복제한 뒤로 원본이 그대로면 알리지 않는다. 그 뒤에 저장됐어도 부품이 같으면 같다', async () => {
    mock({ source: { updatedAt: at(50) }, picked: rowsOf(NEW), copied: rowsOf(OLD) });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
    mock({ picked: rowsOf(OLD), copied: rowsOf(OLD) });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
  });

  it('원본의 세트 수가 견적과 다르면 견줄 수 없다 — 아직 다시 고르지 않았거나 고객이 또 바꿨다. 원본을 못 찾아도 같다', async () => {
    const unknown = { quoteSets: 251, partSets: 101, changedLines: null, staffLines: 0 };
    const copied = rowsOf(OLD);
    mock({ copied, source: { setQty: 101, spareQty: 0 } });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toEqual(unknown);
    mock({ copied, source: null });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toEqual(unknown);
    // 다른 환경의 번호가 이 환경의 고객 견적과 겹쳤다 — 남의 견적과 견주지 않는다.
    mock({ copied, source: { mbId: 'kim' } });
    expect(await loadSmtOldParts(envelope(OLD), CASE)).toEqual(unknown);
    expect(await loadSmtOldParts(envelope(OLD, { quote_ref: null }), CASE)).toEqual(unknown);
    expect(await loadSmtOldParts(envelope([], { quote_ref: null, source_qty: null, detail: {} }), CASE)).toEqual({ ...unknown, partSets: null });
    expect(db.spBomQuoteItem.findMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: { quoteId: SOURCE } }));
  });

  it('부품 금액을 확정했거나, 세트 수가 아직 다르거나, 지워진 진행 건은 묻지 않는다', async () => {
    for (const mine of [{ status: 'answered' }, { setQty: 101 }, null]) {
      mock({ mine, picked: rowsOf(NEW), copied: rowsOf(OLD) });
      expect(await loadSmtOldParts(envelope(OLD), CASE)).toBeNull();
    }
    expect(db.spBomQuoteItem.findMany).not.toHaveBeenCalled();
  });
});
