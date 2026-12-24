import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleEnvelope } from './smartsmt-sample';
import type * as SmartsmtShopOrder from './smartsmt-shop-order';

// 의뢰 읽기 — 주인에게만, 마지막 견적 기준으로(docs/SMARTSMT_INTEGRATION.md §10). DB 는 붙이지 않는다.
const { db } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    spSmtQuote: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    spFile: { findMany: vi.fn() },
    spSmtPart: { findFirst: vi.fn() },
    spBomQuoteItem: { findMany: vi.fn() },
    spBomQuote: { findUnique: vi.fn() },
    spOrderSpec: { findUnique: vi.fn() },
  },
}));
const { shopLink, shopLinks } = vi.hoisted(() => ({ shopLink: vi.fn(), shopLinks: vi.fn() }));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
// 주문 상태는 카트 줄에서 읽는다 — 흉내로 바꾼다(판정은 smartsmt-shop-order.test.ts 가 본다).
vi.mock('./smartsmt-shop-order', async (original) => ({ ...(await original<typeof SmartsmtShopOrder>()), smtShopLinkOf: shopLink, loadSmtShopLinks: shopLinks }));

const { freezeSmtConfirmedEnvelope, liveSmtOrderRequest, listSmtOrdersOf, loadSmtOrderForCart, loadSmtOrderOf, requestSmtOrder, smtOrderTitle } =
  await import('./smartsmt-orders');

const at = (iso: string): Date => new Date(iso);
const checks = [
  { part: 'gerber_archive', name: 'MULTI_MAIN_REV0.Zip', bytes: 100, sha256: 'a'.repeat(64), check: 'match' },
  { part: 'bom', name: 'bom.xlsx', bytes: 50, sha256: 'b'.repeat(64), check: 'match' },
];
const latest = (over: Record<string, unknown> = {}) => ({
  id: 70n,
  quoteId: 'Q-KEPT',
  receivedAt: at('2026-11-18T15:57:01Z'),
  currency: 'KRW',
  processes: ['pcb', 'parts', 'smt'],
  files: checks,
  finalTotal: null,
  finalEstimatedTotal: new Prisma.Decimal(2138950),
  review: null,
  ...over,
});
const confirmedReview = {
  status: 'confirmed',
  total: new Prisma.Decimal(314116),
  lineAmounts: { 'SMT-P03': 30000 },
  blockAmounts: { SHIPPING: 5000 },
  customerNote: '배송비를 반영했습니다.',
  confirmedAt: at('2026-11-19T01:30:00Z'),
  updatedAt: at('2026-11-19T01:30:00Z'),
};

beforeEach(() => {
  vi.clearAllMocks();
  db.spSmtOrder.count.mockResolvedValue(0);
  db.spSmtOrder.findMany.mockResolvedValue([]);
  db.spSmtOrder.findFirst.mockResolvedValue(null);
  db.spSmtQuote.findMany.mockResolvedValue([]);
  db.spSmtQuote.findFirst.mockResolvedValue(null);
  db.spSmtQuote.findUnique.mockResolvedValue(null);
  db.spFile.findMany.mockResolvedValue([]);
  db.spSmtPart.findFirst.mockResolvedValue(null);
  db.spBomQuoteItem.findMany.mockResolvedValue([]);
  db.spBomQuote.findUnique.mockResolvedValue(null);
  db.spOrderSpec.findUnique.mockResolvedValue(null);
  db.spSmtOrder.update.mockResolvedValue({});
  shopLink.mockResolvedValue(null);
  shopLinks.mockResolvedValue(new Map());
});

describe('SMT 의뢰 이름', () => {
  it('보낸 이름 → 제조 파일 묶음의 이름 → 아무 파일의 이름 → 주문 번호 순으로 정한다', () => {
    expect(smtOrderTitle('  NM-CTRL-V2 ', checks, 'o1')).toBe('NM-CTRL-V2');
    expect(smtOrderTitle(null, checks, 'o1')).toBe('MULTI_MAIN_REV0');
    expect(smtOrderTitle('', [{ part: 'bom', name: 'only.bom.xlsx' }], 'o1')).toBe('only.bom');
    expect(smtOrderTitle(null, [{ part: 'bom', name: null }], 'o1')).toBe('o1');
    expect(smtOrderTitle(null, null, 'o1')).toBe('o1');
    expect(smtOrderTitle(null, [{ part: 'cpl', name: '.hidden' }], 'o1')).toBe('.hidden');
  });
});

describe('SMT 의뢰 목록 — 그 회원 것만', () => {
  it('주인 조건으로 찾고, 임시 저장은 확정으로 알리지 않는다', async () => {
    db.spSmtOrder.count.mockResolvedValue(3);
    db.spSmtOrder.findMany.mockResolvedValue([
      { orderId: 'o-confirmed', title: 'A', latestQuote: latest({ review: { status: 'confirmed', total: new Prisma.Decimal(314116) } }) },
      { orderId: 'o-draft', title: null, latestQuote: latest({ quoteId: 'Q-2', review: { status: 'draft', total: new Prisma.Decimal(999) } }) },
      { orderId: 'o-plain', title: null, latestQuote: latest({ quoteId: 'Q-3', finalEstimatedTotal: null, finalTotal: new Prisma.Decimal(1186232), processes: null, files: null }) },
    ]);
    const { total, items } = await listSmtOrdersOf('hong123', 2, 20);
    expect(total).toBe(3);
    const call = db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown; skip: number; take: number };
    expect(call.where).toEqual({ ownerMbId: 'hong123', latestQuoteId: { not: null } });
    expect([call.skip, call.take]).toEqual([20, 20]);

    expect(items[0]).toMatchObject({ orderId: 'o-confirmed', title: 'A', confirmed: true, confirmedTotal: 314116, estimatedTotal: 2138950, processes: ['pcb', 'parts', 'smt'] });
    // 임시 저장 — 담당자가 고치는 중인 금액은 밖에 내보내지 않는다.
    expect(items[1]).toMatchObject({ orderId: 'o-draft', title: 'MULTI_MAIN_REV0', confirmed: false, confirmedTotal: null });
    // 추정 합계가 없으면 받은 합계를, 이름 · 공정이 없으면 주문 번호 · 빈 목록을.
    expect(items[2]).toMatchObject({ orderId: 'o-plain', title: 'o-plain', estimatedTotal: 1186232, processes: [] });
  });

  it('주문 전환에 쓰는 칸 — 의뢰 행 번호 · 카트 줄 번호 · 주문할 수 없는 이유 (docs §13)', async () => {
    const confirmed = { status: 'confirmed', total: new Prisma.Decimal(314116) };
    db.spSmtOrder.findMany.mockResolvedValue([
      { id: 7n, ctId: 501, orderId: 'o-carted', title: 'A', latestQuote: latest({ review: confirmed }) },
      { id: 8n, ctId: null, orderId: 'o-draft', title: 'B', latestQuote: latest({ review: { status: 'draft', total: new Prisma.Decimal(999) } }) },
      { id: 9n, ctId: null, orderId: 'o-usd', title: 'C', latestQuote: latest({ currency: 'USD', review: confirmed }) },
    ]);
    const { items } = await listSmtOrdersOf('hong123', 1, 20);
    expect(items.map((item) => [item.rowId, item.ctId, item.orderBlock])).toEqual([
      [7n, 501, null],
      [8n, null, 'NOT_CONFIRMED'],
      [9n, null, 'NOT_KRW'],
    ]);
    const call = db.spSmtOrder.findMany.mock.calls[0]?.[0] as { select: Record<string, unknown> };
    expect(call.select).toMatchObject({ id: true, ctId: true });
  });
});

describe('SMT 의뢰 — 주문된 의뢰는 주문한 견적을 보인다 (docs §29.10)', () => {
  const confirmed = (total: number) => ({ ...confirmedReview, total: new Prisma.Decimal(total) });
  const kept = latest({ id: 70n, quoteId: 'Q-PAID', envelope: JSON.stringify(buildSampleEnvelope({ review: true })), state: null, review: confirmed(314116) });
  const newer = latest({ id: 71n, quoteId: 'Q-NEW', envelope: '{}', state: null, review: null });
  /** 주문한 견적(70)과 마지막 견적(71)이 다른 의뢰. */
  const differing = { id: 7n, orderId: 'o1', title: 'A', ctId: 501, orderedQuoteId: 70n, latestQuoteId: 71n, latestQuote: newer };
  const link = (state: string) => new Map([[501, { state, ctId: 501, ctStatus: state, bucket: 'b', odId: null }]]);

  it('목록 — 마지막 견적이 다르면 고객이 결제한 견적의 확정과 금액을 준다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([differing]);
    db.spSmtQuote.findMany.mockResolvedValue([kept]);
    shopLinks.mockResolvedValue(link('ordered'));
    const { items } = await listSmtOrdersOf('hong123', 1, 20);
    expect(items[0]).toMatchObject({ quoteId: 'Q-PAID', confirmed: true, confirmedTotal: 314116 });
    expect(shopLinks).toHaveBeenCalledWith([501]);
    expect(db.spSmtQuote.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { id: { in: [70n] } } });
  });

  it('한 건 — 견적서 · 확정 견적서 · 원본 파일 모두 주문한 견적까지의 것이다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(differing);
    db.spSmtQuote.findUnique.mockResolvedValue(kept);
    shopLinks.mockResolvedValue(link('ordered'));
    const detail = await loadSmtOrderOf('hong123', 'o1');
    expect(detail?.row).toMatchObject({ quoteId: 'Q-PAID', confirmed: true });
    expect(detail?.confirmedEnvelope).toMatchObject({ review_status: 'CONFIRMED' });
    expect(db.spSmtQuote.findUnique.mock.calls[0]?.[0]).toMatchObject({ where: { id: 70n } });
    expect(db.spSmtQuote.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { orderRefId: 7n, id: { lte: 70n } } });
    expect(db.spSmtQuote.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { orderRefId: 7n, id: { lte: 70n } } });
  });

  it('담기만 했거나 취소한 의뢰 · 카트를 읽지 못한 때는 마지막 견적이다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([differing]);
    for (const links of [link('cart'), link('canceled'), new Map()]) {
      shopLinks.mockResolvedValue(links);
      expect((await listSmtOrdersOf('hong123', 1, 20)).items[0]).toMatchObject({ quoteId: 'Q-NEW', confirmed: false });
    }
    shopLinks.mockRejectedValue(new Error('g5 down'));
    expect((await listSmtOrdersOf('hong123', 1, 20)).items[0]?.quoteId).toBe('Q-NEW');
  });

  it('둘이 같으면(보통) 카트도 견적도 더 읽지 않는다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([{ ...differing, latestQuoteId: 70n, latestQuote: kept }]);
    expect((await listSmtOrdersOf('hong123', 1, 20)).items[0]?.quoteId).toBe('Q-PAID');
    expect(shopLinks).not.toHaveBeenCalled();
    expect(db.spSmtQuote.findMany).not.toHaveBeenCalled();
  });
});

describe('SMT 의뢰 — 주문 전환용 조회 (docs §13)', () => {
  it('그 회원의 의뢰만 찾는다 — 의뢰 번호 · 마지막 견적 번호 · 이름만 준다(금액은 담을 때 잠그고 읽는다, §29.10)', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue({ id: 7n, orderId: 'o1', title: null, latestQuoteId: 70n, latestQuote: { files: checks } });
    expect(await loadSmtOrderForCart('hong123', 'o1')).toEqual({ id: 7n, latestQuoteId: 70n, title: 'MULTI_MAIN_REV0' });
    const call = db.spSmtOrder.findFirst.mock.calls[0]?.[0] as { where: unknown; select: { latestQuote: unknown } };
    expect(call.where).toEqual({ orderId: 'o1', ownerMbId: 'hong123' });
    expect(call.select.latestQuote).toEqual({ select: { files: true } });
  });

  it('견적이 없는 의뢰 — 이름은 주문 번호다. 없거나 남의 의뢰면 null', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue({ id: 7n, orderId: 'o1', title: null, latestQuoteId: null, latestQuote: null });
    expect(await loadSmtOrderForCart('hong123', 'o1')).toEqual({ id: 7n, latestQuoteId: null, title: 'o1' });
    db.spSmtOrder.findFirst.mockResolvedValue(null);
    expect(await loadSmtOrderForCart('someone-else', 'o1')).toBeNull();
  });
});

describe('SMT 의뢰 한 건', () => {
  const order = (over: Record<string, unknown> = {}) => ({
    id: 7n,
    orderId: 'o1',
    title: null,
    ctId: null,
    orderedQuoteId: null,
    latestQuoteId: 70n,
    latestQuote: latest({ envelope: JSON.stringify(buildSampleEnvelope({ review: true })), state: null, ...over }),
  });

  it('없거나 주인이 다르면 null — 주인은 DB 조건으로 대조한다', async () => {
    expect(await loadSmtOrderOf('someone-else', 'o1')).toBeNull();
    expect(db.spSmtOrder.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { orderId: 'o1', ownerMbId: 'someone-else' } });
  });

  it('확정 전 — 받은 견적서만 주고 확정 금액 · 안내 글은 비운다 (임시 저장도 같다)', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order({ review: { ...confirmedReview, status: 'draft' } }));
    const detail = await loadSmtOrderOf('hong123', 'o1');
    expect(detail?.row.confirmed).toBe(false);
    expect(detail?.confirmedEnvelope).toBeNull();
    expect(detail?.confirmedAt).toBeNull();
    expect(detail?.customerNote).toBe('');
    expect(detail?.envelope).toMatchObject({ kind: 'smartsmt.quote', envelope_version: '9' });
  });

  it('확정 — 확정 금액을 채운 견적서와 안내 글을 준다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order({ review: confirmedReview }));
    const detail = await loadSmtOrderOf('hong123', 'o1');
    expect(detail?.row).toMatchObject({ confirmed: true, confirmedTotal: 314116 });
    expect(detail?.confirmedAt?.toISOString()).toBe('2026-11-19T01:30:00.000Z');
    expect(detail?.customerNote).toBe('배송비를 반영했습니다.');
    expect(detail?.confirmedEnvelope).toMatchObject({
      review_status: 'CONFIRMED',
      reviewed_at: '2026-11-19T01:30:00.000Z',
      quote: { quote_status: 'CALCULATED', integrated: { totals: { supply_price: 285560, vat: 28556, total: 314116 }, blocked_by: [] } },
    });
    // 받은 견적서는 그대로다.
    expect(detail?.envelope).toMatchObject({ quote: { quote_status: 'REVIEW_REQUIRED', integrated: { totals: { total: null } } } });
  });

  it('확정 — 고친 부품 줄(수량 · 단가)도 채워서 준다', async () => {
    // R1 50→60(+120) · J1 단가 800(+4,000) → 부품 15,360 → 19,480, 공급가액 285,560 → 289,680.
    db.spSmtOrder.findFirst.mockResolvedValue(
      order({ review: { ...confirmedReview, partLines: { 0: { qty: 60, unitPrice: null }, 3: { qty: null, unitPrice: 800 } } } }),
    );
    const detail = await loadSmtOrderOf('hong123', 'o1');
    const confirmed = detail?.confirmedEnvelope as
      | { quote: { integrated: { totals: { supply_price: number }; blocks: { block: string; amount: number; detail: { lines: { amount: number | null }[] } }[] } } }
      | undefined;
    expect(confirmed?.quote.integrated.totals.supply_price).toBe(289680);
    const parts = confirmed?.quote.integrated.blocks.find((block) => block.block === 'PARTS');
    expect(parts?.amount).toBe(19480);
    expect(parts?.detail.lines.map((line) => line.amount)).toEqual([720, 2760, 12000, 4000, 0]);
  });

  it('작업 상태 — 마지막 견적에 없으면 같은 주문에서 가장 최근에 받은 것, JSON 이 아니면 글자 그대로', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order({ state: '{"step":"order","qty":5}' }));
    expect((await loadSmtOrderOf('hong123', 'o1'))?.state).toEqual({ step: 'order', qty: 5 });
    expect(db.spSmtQuote.findFirst).not.toHaveBeenCalled();

    db.spSmtOrder.findFirst.mockResolvedValue(order());
    db.spSmtQuote.findFirst.mockResolvedValue({ state: '[1,2,3]' });
    expect((await loadSmtOrderOf('hong123', 'o1'))?.state).toEqual([1, 2, 3]);
    expect(db.spSmtQuote.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { orderRefId: 7n, id: { lte: 70n }, state: { not: null } }, orderBy: { id: 'desc' } });

    db.spSmtQuote.findFirst.mockResolvedValue({ state: 'not json' });
    expect((await loadSmtOrderOf('hong123', 'o1'))?.state).toBe('not json');
    db.spSmtQuote.findFirst.mockResolvedValue(null);
    expect((await loadSmtOrderOf('hong123', 'o1'))?.state).toBeNull();
  });

  it('원본 파일 — 파일을 보관한 가장 최근 견적의 것을 준다 (가져온 견적에는 파일이 없다)', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order());
    // 71 = 가져온 견적(파일 없음), 70 = 고객이 보낸 견적(파일 2개), 60 = 더 앞선 견적(파일 1개)
    db.spSmtQuote.findMany.mockResolvedValue([
      { id: 71n, files: [{ part: 'gerber_archive', name: 'x.zip', sha256: 'z'.repeat(64), check: 'missing' }] },
      { id: 70n, files: checks },
      { id: 60n, files: checks },
    ]);
    db.spFile.findMany.mockResolvedValue([
      { refId: 60n, slot: 'gerber_archive', originFileName: 'old.zip', size: 9n, pathToken: 'tok-old' },
      { refId: 70n, slot: 'gerber_archive', originFileName: 'MULTI_MAIN_REV0.Zip', size: 100n, pathToken: 'tok-g' },
      { refId: 70n, slot: 'bom', originFileName: 'bom.xlsx', size: 50n, pathToken: 'tok-b' },
    ]);
    const detail = await loadSmtOrderOf('hong123', 'o1');
    expect(detail?.files).toEqual([
      { part: 'gerber_archive', name: 'MULTI_MAIN_REV0.Zip', bytes: 100, sha256: 'a'.repeat(64), pathToken: 'tok-g' },
      { part: 'bom', name: 'bom.xlsx', bytes: 50, sha256: 'b'.repeat(64), pathToken: 'tok-b' },
    ]);
    expect(db.spFile.findMany.mock.calls[0]?.[0]).toMatchObject({ where: { refType: 'sp_smt_quote', refId: { in: [71n, 70n, 60n] } } });
  });

  it('보관한 견적서를 읽을 수 없어도 죽지 않는다 (빈 견적서)', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order({ envelope: '{broken' }));
    const detail = await loadSmtOrderOf('hong123', 'o1');
    expect(detail?.envelope).toEqual({});
    expect(detail?.files).toEqual([]);
  });
});

describe('SMT 의뢰 — 바꾼 부품을 확정 견적서에 싣기 (§14.2)', () => {
  const LINES = 'quote.integrated.blocks[block=PARTS].detail.lines';
  /** 견본의 부품 줄에 버전 "15" 의 칸을 단다(줄 번호 0~4). */
  const v15 = (): string => {
    const envelope = buildSampleEnvelope({ review: true }) as { quote: { integrated: { blocks: { detail?: { lines: Record<string, unknown>[] } }[] } } };
    envelope.quote.integrated.blocks[1]?.detail?.lines.forEach((line, index) => {
      Object.assign(line, { row_idx: index, mpn: `MPN-${String(index)}`, manufacturer: 'Yageo', supplier: 'digikey', supplier_sku: `DK-${String(index)}` });
    });
    return JSON.stringify(envelope);
  };
  const REFS = [['R1'], ['C1'], ['U1'], ['J1'], ['R9', 'R10', 'R11', 'R12']];
  const caseRows = (changed: Record<number, Record<string, unknown>> = {}) =>
    REFS.map((refs, index) => ({
      rowIdx: index,
      mpn: `MPN-${String(index)}`,
      manufacturerName: 'Yageo',
      selectedOffer: { supplier: 'digikey', supplierSku: `DK-${String(index)}` },
      sourceRow: { referenceDesignators: refs },
      ...changed[index],
    }));
  const order = () => ({ id: 7n, orderId: 'o1', title: null, ctId: null, orderedQuoteId: null, latestQuoteId: 70n, latestQuote: latest({ envelope: v15(), state: null, review: confirmedReview }) });
  const editsOf = async (): Promise<string[]> => {
    const detail = await loadSmtOrderOf('hong123', 'o1');
    return ((detail?.confirmedEnvelope as { staff_edits?: { path: string }[] } | null)?.staff_edits ?? []).map((edit) => edit.path);
  };
  const AMOUNTS = ['quote.lines[code=SMT-P03].amount', 'quote.integrated.blocks[block=SHIPPING].amount'];

  it('부품 파트에서 부품을 바꾼 줄만 고쳐서 준다 — 그대로인 줄은 받은 값', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order());
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 70n });
    db.spBomQuoteItem.findMany.mockResolvedValue(
      caseRows({ 2: { mpn: 'STM32G031F6P6', selectedOffer: { supplier: 'mouser', supplierSku: '511-STM32G031F6P6' } } }),
    );
    // 제조사는 그대로지만 네 칸을 함께 싣는다(§27.1).
    const part = ['mpn', 'manufacturer', 'supplier', 'supplier_sku'].map((key) => `${LINES}[row_idx=2].${key}`);
    expect(await editsOf()).toEqual([...AMOUNTS.slice(0, 1), ...part, ...AMOUNTS.slice(1)]);
    expect(db.spSmtPart.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { orderRefId: 7n, kind: 'parts' } });
  });

  it('부품 파트가 없거나 · 다른 견적의 것이거나 · 읽지 못해도 확정 견적서는 내준다 — 부품 줄은 받은 값 그대로', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order());
    expect(await editsOf()).toEqual(AMOUNTS);
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 1900n, quoteRefId: 69n });
    db.spBomQuoteItem.findMany.mockResolvedValue(caseRows({ 2: { mpn: 'OTHER' } }));
    expect(await editsOf()).toEqual(AMOUNTS);
    db.spSmtPart.findFirst.mockRejectedValue(new Error('db down'));
    expect(await editsOf()).toEqual(AMOUNTS);
  });

  it('PCB 진행 건에서 고친 사양을 함께 싣는다 — 읽지 못해도 확정 견적서는 내준다 (§27.3)', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order());
    db.spSmtPart.findFirst.mockImplementation(({ where }: { where: { kind: string } }) =>
      Promise.resolve(where.kind === 'pcb' ? { refId: 21485n, quoteRefId: 70n } : null),
    );
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', specJson: { surfaceFinish: 'enig', layers: '4', pcbThickness: '1.6' } });
    const detail = await loadSmtOrderOf('hong123', 'o1');
    expect(await editsOf()).toEqual(['header.user_edits.pcb_spec_inputs.surfaceFinish', ...AMOUNTS]);
    expect(detail?.confirmedEnvelope).toMatchObject({ header: { user_edits: { pcb_spec_inputs: { surfaceFinish: 'ENIG', layers: 4 } } } });
    expect(detail?.envelope).toMatchObject({ header: { user_edits: { pcb_spec_inputs: { surfaceFinish: 'HASL(lead)' } } } });
    db.spOrderSpec.findUnique.mockRejectedValue(new Error('db down'));
    expect(await editsOf()).toEqual(AMOUNTS);
  });

  it('저장본이 있으면 그대로 준다 — 결제한 뒤 진행 건의 사양 · 부품을 바꿔도 확정 견적서는 같다 (§28)', async () => {
    db.spSmtPart.findFirst.mockImplementation(({ where }: { where: { kind: string } }) =>
      Promise.resolve(where.kind === 'pcb' ? { refId: 21485n, quoteRefId: 70n } : { refId: 1900n, quoteRefId: 70n }),
    );
    db.spBomQuoteItem.findMany.mockResolvedValue(caseRows({ 2: { mpn: 'STM32G031F6P6' } }));
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', specJson: { surfaceFinish: 'enig', layers: '4', pcbThickness: '1.6' } });
    db.spSmtOrder.findFirst.mockResolvedValue(order());
    const live = await loadSmtOrderOf('hong123', 'o1');
    const text = await freezeSmtConfirmedEnvelope(7n, 70n, JSON.parse(v15()), { partLines: null, ...confirmedReview });
    expect(JSON.parse(text), '굳힌 것 = 읽을 때 만든 것').toEqual(live?.confirmedEnvelope);

    // 결제한 뒤 — 진행 건의 사양과 부품이 또 바뀌었다.
    db.spBomQuoteItem.findMany.mockResolvedValue(caseRows({ 2: { mpn: 'AFTER-ORDER' } }));
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', specJson: { surfaceFinish: 'osp', layers: '4', pcbThickness: '1.6' } });
    db.spSmtPart.findFirst.mockClear();
    const frozen = { ...confirmedReview, confirmedEnvelope: text };
    db.spSmtOrder.findFirst.mockResolvedValue({ ...order(), latestQuote: latest({ envelope: v15(), state: null, review: frozen }) });
    const after = await loadSmtOrderOf('hong123', 'o1');
    expect(after?.confirmedEnvelope).toEqual(live?.confirmedEnvelope);
    expect(after?.confirmedAt?.toISOString()).toBe('2026-11-19T01:30:00.000Z');
    expect(db.spSmtPart.findFirst, '진행 건을 읽지 않는다').not.toHaveBeenCalled();
  });

  it('협력사 실명은 내보내지 않는다 — 저장본에 있어도 가리고, 유통사 · 고객이 고른 판매처는 그대로 (§28.3)', async () => {
    db.spSmtPart.findFirst.mockImplementation(({ where }: { where: { kind: string } }) => Promise.resolve(where.kind === 'parts' ? { refId: 1900n, quoteRefId: 70n } : null));
    const rows = caseRows({
      1: { selectedOffer: { supplier: '파트너사1', supplierSku: '' } },
      2: { mpn: 'ALT-1', selectedOffer: { supplier: 'partner', supplierSku: '77410' } },
      3: { selectedOffer: { supplier: 'UniKeyIC', supplierSku: 'UK-3' } },
    });
    db.spBomQuoteItem.findMany.mockResolvedValue(rows);
    // 0번 줄 — 고객이 이미 그 이름의 판매처를 골라 보냈다.
    const envelope = JSON.parse(v15()) as { quote: { integrated: { blocks: { detail?: { lines: Record<string, unknown>[] } }[] } } };
    Object.assign(envelope.quote.integrated.blocks[1]?.detail?.lines[0] ?? {}, { supplier: '고객 거래처' });
    rows[0] = { ...rows[0], selectedOffer: { supplier: '고객 거래처', supplierSku: 'DK-0' } } as (typeof rows)[number];
    const text = await freezeSmtConfirmedEnvelope(7n, 70n, envelope, { partLines: null, ...confirmedReview });
    expect(text, '저장본에는 실명이 남는다').toContain('파트너사1');

    const suppliersWith = async (confirmedEnvelope: string | null): Promise<unknown[]> => {
      db.spSmtOrder.findFirst.mockResolvedValue({
        ...order(), latestQuote: latest({ envelope: JSON.stringify(envelope), state: null, review: { ...confirmedReview, confirmedEnvelope } }),
      });
      const detail = await loadSmtOrderOf('hong123', 'o1');
      expect(JSON.stringify(detail?.confirmedEnvelope)).not.toMatch(/파트너사1|"partner"|77410/);
      const out = detail?.confirmedEnvelope as typeof envelope | null | undefined;
      return (out?.quote.integrated.blocks[1]?.detail?.lines ?? []).map((line) => [line.supplier, line.supplier_sku]);
    };
    const shown = [['고객 거래처', 'DK-0'], ['당사 협력 공급처', null], ['당사 협력 공급처', null], ['UniKeyIC', 'UK-3'], ['digikey', 'DK-4']];
    expect(await suppliersWith(text)).toEqual(shown);
    expect(await suppliersWith(null), '저장본이 없는 확정도 같다').toEqual(shown);
  });

  it('저장본 — 임시 저장에는 쓰지 않고, 읽을 수 없으면 읽을 때 만든다. 진행 건을 읽지 못하면 굳히지 않는다 (§28)', async () => {
    const withReview = (review: Record<string, unknown>) => ({ ...order(), latestQuote: latest({ envelope: v15(), state: null, review }) });
    db.spSmtOrder.findFirst.mockResolvedValue(withReview({ ...confirmedReview, status: 'draft', confirmedEnvelope: '{"a":1}' }));
    expect((await loadSmtOrderOf('hong123', 'o1'))?.confirmedEnvelope).toBeNull();
    db.spSmtOrder.findFirst.mockResolvedValue(withReview({ ...confirmedReview, confirmedEnvelope: '{깨짐' }));
    expect(await editsOf()).toEqual(AMOUNTS);
    db.spSmtPart.findFirst.mockRejectedValue(new Error('db down'));
    await expect(freezeSmtConfirmedEnvelope(7n, 70n, JSON.parse(v15()), { partLines: null, ...confirmedReview })).rejects.toThrow('db down');
  });

  it('확정 전에는 부품 파트를 읽지 않는다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue({ ...order(), latestQuote: latest({ envelope: v15(), state: null, review: null }) });
    expect((await loadSmtOrderOf('hong123', 'o1'))?.confirmedEnvelope).toBeNull();
    expect(db.spSmtPart.findFirst).not.toHaveBeenCalled();
  });
});

describe('SMT 의뢰 — 고객의 주문 요청 (§14.3)', () => {
  const CONFIRMED_AT = '2026-11-19T01:30:00.000Z';
  const review = { status: 'confirmed', total: new Prisma.Decimal(314116), confirmedAt: at(CONFIRMED_AT), updatedAt: at(CONFIRMED_AT) };
  const requested = { orderRequestedAt: at('2026-11-19T02:00:00Z'), orderRequestedQuoteId: 70n, orderRequestedConfirmedAt: at(CONFIRMED_AT) };
  const none = { orderRequestedAt: null, orderRequestedQuoteId: null, orderRequestedConfirmedAt: null };
  const order = (over: Record<string, unknown> = {}, quote: Record<string, unknown> = {}) => ({
    id: 7n,
    orderId: 'o1',
    title: null,
    ctId: null,
    ...none,
    latestQuote: latest({ review, ...quote }),
    ...over,
  });
  const ask = (over: Partial<{ quoteId: string; confirmedAt: string }> = {}) =>
    requestSmtOrder('hong123', 'o1', { quoteId: 'Q-KEPT', confirmedAt: CONFIRMED_AT, ...over }, at('2026-11-19T03:00:00Z'));

  it('요청은 그때의 견적 + 확정 시각에 묶인다 — 확정이 바뀌면 지난 요청이다', () => {
    const quote = { id: 70n, review };
    expect(liveSmtOrderRequest(requested, quote)?.toISOString()).toBe('2026-11-19T02:00:00.000Z');
    expect(liveSmtOrderRequest(none, quote)).toBeNull();
    // 새 견적이 왔다 · 담당자가 다시 확정했다 · 확정을 풀었다(임시 저장) · 확정을 지웠다.
    expect(liveSmtOrderRequest(requested, { id: 71n, review })).toBeNull();
    expect(liveSmtOrderRequest(requested, { id: 70n, review: { ...review, confirmedAt: at('2026-11-20T00:00:00Z') } })).toBeNull();
    expect(liveSmtOrderRequest(requested, { id: 70n, review: { ...review, status: 'draft' } })).toBeNull();
    expect(liveSmtOrderRequest(requested, { id: 70n, review: null })).toBeNull();
    // 확정 시각이 없는 옛 행은 마지막으로 고친 때로 견준다.
    expect(liveSmtOrderRequest(requested, { id: 70n, review: { ...review, confirmedAt: null } })).not.toBeNull();
  });

  it('목록 — 지금 확정에 대한 요청만 알린다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([
      { ...order({ orderId: 'o-asked', ...requested }) },
      { ...order({ orderId: 'o-stale', ...requested }, { id: 71n }) },
      { ...order({ orderId: 'o-none' }) },
    ]);
    const { items } = await listSmtOrdersOf('hong123', 1, 20);
    expect(items.map((item) => [item.orderId, item.orderRequestedAt?.toISOString() ?? null])).toEqual([
      ['o-asked', '2026-11-19T02:00:00.000Z'],
      ['o-stale', null],
      ['o-none', null],
    ]);
  });

  it('받는다 — 그 회원의 의뢰이고, 고객이 본 확정이 지금 확정과 같을 때. 그 확정을 함께 적는다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order());
    expect(await ask()).toEqual({ ok: true, orderId: 'o1', quoteId: 'Q-KEPT', requestedAt: at('2026-11-19T03:00:00Z'), duplicate: false });
    expect(db.spSmtOrder.findFirst.mock.calls[0]?.[0]).toMatchObject({ where: { orderId: 'o1', ownerMbId: 'hong123' } });
    expect(db.spSmtOrder.update).toHaveBeenCalledWith({
      where: { id: 7n },
      data: {
        orderRequestedAt: at('2026-11-19T03:00:00Z'),
        orderRequestedQuoteId: 70n,
        orderRequestedConfirmedAt: at(CONFIRMED_AT),
        orderRequestedBy: 'hong123',
      },
    });
  });

  it('같은 시각을 다른 표기(시간대)로 보내도 같은 확정이다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order());
    expect(await ask({ confirmedAt: '2026-11-19T10:30:00+09:00' })).toMatchObject({ ok: true, duplicate: false });
  });

  it('같은 확정에 대한 요청을 또 받으면 처음 받은 시각을 돌려주고 다시 적지 않는다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order(requested));
    expect(await ask()).toEqual({ ok: true, orderId: 'o1', quoteId: 'Q-KEPT', requestedAt: at('2026-11-19T02:00:00Z'), duplicate: true });
    expect(db.spSmtOrder.update).not.toHaveBeenCalled();
  });

  it('지난 요청이 있어도 지금 확정에 대한 요청은 새로 받는다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order({ ...requested, orderRequestedConfirmedAt: at('2026-11-18T00:00:00Z') }));
    expect(await ask()).toMatchObject({ ok: true, duplicate: false });
    expect(db.spSmtOrder.update).toHaveBeenCalledTimes(1);
  });

  it('거절 — 없는(남의) 의뢰 · 확정 전 · 확정이 바뀜 · 이미 주문됨. 아무것도 적지 않는다', async () => {
    expect(await ask()).toEqual({ ok: false, error: 'NOT_FOUND' });

    db.spSmtOrder.findFirst.mockResolvedValue(order({}, { review: null }));
    expect(await ask()).toEqual({ ok: false, error: 'NOT_CONFIRMED' });
    db.spSmtOrder.findFirst.mockResolvedValue(order({}, { review: { ...review, status: 'draft' } }));
    expect(await ask()).toEqual({ ok: false, error: 'NOT_CONFIRMED' });

    db.spSmtOrder.findFirst.mockResolvedValue(order());
    // 고객이 본 뒤에 새 견적이 왔다(번호가 다르다) · 담당자가 다시 확정했다(시각이 다르다) · 시각을 읽을 수 없다.
    expect(await ask({ quoteId: 'Q-OLD' })).toEqual({ ok: false, error: 'CONFIRM_CHANGED' });
    expect(await ask({ confirmedAt: '2026-11-19T01:29:59.000Z' })).toEqual({ ok: false, error: 'CONFIRM_CHANGED' });
    expect(await ask({ confirmedAt: 'yesterday' })).toEqual({ ok: false, error: 'CONFIRM_CHANGED' });

    db.spSmtOrder.findFirst.mockResolvedValue(order({ ctId: 501 }));
    shopLink.mockResolvedValue({ state: 'ordered', ctId: 501, ctStatus: '주문', bucket: '2026120512345678', odId: '2026120512345678' });
    expect(await ask()).toEqual({ ok: false, error: 'ORDER_LOCKED' });
    expect(db.spSmtOrder.update).not.toHaveBeenCalled();
  });

  it('장바구니에 담겼거나 주문이 취소된 의뢰 · 카트를 읽지 못한 의뢰는 받는다', async () => {
    db.spSmtOrder.findFirst.mockResolvedValue(order({ ctId: 501 }));
    shopLink.mockResolvedValue({ state: 'cart', ctId: 501, ctStatus: '쇼핑', bucket: 'b', odId: null });
    expect(await ask()).toMatchObject({ ok: true });
    shopLink.mockResolvedValue({ state: 'canceled', ctId: 501, ctStatus: '취소', bucket: 'b', odId: '2026120411111111' });
    expect(await ask()).toMatchObject({ ok: true });
    shopLink.mockRejectedValue(new Error('g5 down'));
    expect(await ask()).toMatchObject({ ok: true });
  });
});
