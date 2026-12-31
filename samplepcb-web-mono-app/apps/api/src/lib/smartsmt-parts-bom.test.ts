import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import type { QuoteItemRow } from './bom-quote';
import { buildSampleEnvelope } from './smartsmt-sample';
import { loadBomQuoteItemReviewStates, markUncheckedCustomerPicks } from './bom-admin-review';
import { buildSmtPartsBom, readSmtPartsBom, readSmtPartsRef, type SmtPartsBomQuote } from './smartsmt-parts-bom';

const { db } = vi.hoisted(() => ({ db: { spBomQuote: { findUnique: vi.fn() } } }));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./bom-admin-review', () => ({ loadBomQuoteItemReviewStates: vi.fn(), markUncheckedCustomerPicks: vi.fn() }));
const reviewStates = vi.mocked(loadBomQuoteItemReviewStates);
const markPicks = vi.mocked(markUncheckedCustomerPicks);
const log = { warn: vi.fn() } as unknown as FastifyBaseLogger;

// 가격 없는 행의 선정 근거 — 실견적(BOM 1740, 2026-12-03)의 것을 줄였다: 후보는 4개 찾았지만 살 수 있다고 본 것은 없다.
const reviewEvidence = {
  policyVersion: 'engine-procurement-projection-v13',
  componentId: 'c-usb',
  componentStatus: 'spec_partial',
  selectionApplicationState: 'not_selected',
  confirmationRequired: false,
  procurementUnavailabilityReason: 'other',
  identityFallback: true,
  candidateStatus: 'spec_partial',
  selectionMode: 'review',
  candidateCount: 5,
  eligibleCandidateCount: 0,
  selectedMpn: null,
  selectedManufacturer: null,
  selectedSupplier: null,
  selectedSupplierSku: null,
  identityConfidence: 0,
  specificationConfidence: 0.75,
  conflicts: [],
  missingRequirements: ['mount_style'],
  reasons: ['part_type_match'],
  corroboratingSuppliers: ['mouser'],
  groupedCandidateCount: 4,
  alternativeCandidateCount: 0,
  recommendedCandidateKey: null,
  selectedCandidateKey: null,
  selectedTechnicalRank: null,
  recommendationType: 'none',
  decisionReasonCodes: ['engine-procurement-unavailable'],
  verifiedRequirementCount: 3,
  requiredRequirementCount: 7,
  priceEvidence: null,
};

const offer = {
  offerKey: 'ok2:r1',
  supplier: 'digikey',
  supplierSku: 'R1-ND',
  packaging: 'Cut Tape',
  breakQty: 50,
  unitPrice: 12,
  currency: 'KRW',
  unitPriceKrw: 12,
  moq: 1,
  orderMultiple: null,
  stock: 5000,
  priceBreaks: [{ qty: 1, price: 20 }, { qty: 50, price: 12 }],
  fetchedAt: '2026-12-03T20:39:30.000Z',
  pinned: false,
};

/** BOM 견적 행 — 견본 견적서(review 모양)의 부품 줄 R1 · C1 · U1 · J1 · R9~R12 와 같은 순서. */
const item = (rowIdx: number, refs: string[], over: Partial<Record<keyof QuoteItemRow, unknown>> = {}): QuoteItemRow =>
  ({
    id: BigInt(9000 + rowIdx),
    quoteId: 1740n,
    analysisComponentId: null,
    rowIdx,
    included: true,
    mpn: `MPN-${String(rowIdx)}`,
    manufacturerName: 'Yageo',
    description: null,
    bomQty: 1,
    orderQty: 5,
    matchStatus: 'auto',
    matchEvidence: null,
    searchRequirements: null,
    recommendedCandidateKey: null,
    selectedCandidateKey: null,
    selectionSource: 'auto',
    partId: null,
    selectedOffer: offer,
    selectedRfqItemId: null,
    lineTotalKrw: 600,
    fulfillment: 'normal',
    fulfillmentOn: null,
    sourceRow: { referenceDesignators: refs, quantityResolution: 'verified', procurementDisposition: 'eligible' },
    sourceSheetIndex: 0,
    sourceSheetName: 'BOM',
    createdAt: new Date('2026-12-03T20:39:17.000Z'),
    updatedAt: new Date('2026-12-03T20:40:57.000Z'),
    ...over,
  }) as unknown as QuoteItemRow;

const rows = (): QuoteItemRow[] => [
  item(0, ['R1']),
  item(1, ['C1']),
  item(2, ['U1']),
  item(3, ['J1'], { mpn: 'USB-C-16P', matchStatus: 'none', selectionSource: 'none', selectedOffer: null, lineTotalKrw: null, matchEvidence: reviewEvidence }),
  item(4, ['R9', 'R10', 'R11', 'R12']),
];

const bomQuote = (over: Partial<SmtPartsBomQuote> = {}): SmtPartsBomQuote => ({
  id: 1740n,
  mbId: 'apibot',
  title: 'bom.xlsx',
  status: 'draft',
  itemsTotal: 15360,
  uncostedCount: 1,
  setQty: 5,
  usdKrwRateUsed: { toString: () => '1352.62' },
  updatedAt: new Date('2026-12-03T20:40:57.127Z'),
  items: rows(),
  sheets: [{ sheetIndex: 0, selected: true }],
  ...over,
});

const envelope = (partsQuoteRef?: string): Record<string, unknown> =>
  buildSampleEnvelope({ review: true, ...(partsQuoteRef === undefined ? {} : { partsQuoteRef }) });
const refOf = (partsQuoteRef = '1740') => {
  const ref = readSmtPartsRef(envelope(partsQuoteRef));
  if (ref === null) throw new Error('부품 블록의 견적 번호를 읽지 못했습니다');
  return ref;
};

beforeEach(() => {
  vi.clearAllMocks();
  reviewStates.mockResolvedValue(new Map());
  markPicks.mockImplementation((_quote, items) => Promise.resolve([...items]));
});

describe('readSmtPartsRef — 부품 블록의 BOM 견적 번호', () => {
  it('quote_ref 와 부품 줄의 REF 를 읽는다', () => {
    expect(refOf()).toEqual({ quoteRef: '1740', lineRefs: [['R1'], ['C1'], ['U1'], ['J1'], ['R9', 'R10', 'R11', 'R12']], anyVendorRows: new Set() });
  });

  it('고객이 「Any Vendor」로 바꾼 줄은 행 번호로 기억한다', () => {
    const sent = envelope('1740') as { quote: { integrated: { blocks: { block: string; detail: { lines: Record<string, unknown>[] } }[] } } };
    const lines = sent.quote.integrated.blocks.find((block) => block.block === 'PARTS')?.detail.lines ?? [];
    for (const [index, line] of lines.entries()) Object.assign(line, { row_idx: index, any_vendor_agreed: index === 1 });
    expect([...(readSmtPartsRef(sent)?.anyVendorRows ?? [])]).toEqual([1]);
  });

  it('번호가 없거나 부품 블록이 없으면 null', () => {
    expect(readSmtPartsRef(envelope())).toBeNull();
    expect(readSmtPartsRef(buildSampleEnvelope())).toBeNull();
    expect(readSmtPartsRef({})).toBeNull();
  });
});

describe('buildSmtPartsBom — 연결 상태와 줄별 요약', () => {
  it('「Any Vendor」로 바뀐 줄은 진행 건과 같은 기준으로 확인 대상이다(§32)', () => {
    const picked = { matchStatus: 'manual', selectionSource: 'customer', matchEvidence: { ...reviewEvidence, procurementUnavailabilityReason: null } };
    const rows = (anyVendorRows: ReadonlySet<number>) => {
      const quote = bomQuote();
      const items = quote.items.map((row) => (row.rowIdx === 1 ? { ...row, ...picked } : row)) as SmtPartsBomQuote['items'];
      return buildSmtPartsBom({ ...refOf(), anyVendorRows }, { ...quote, items }).rows[1];
    };
    expect(rows(new Set())?.attention.reasons).not.toContain('bulk_vendor_choice');
    expect(rows(new Set([1]))).toMatchObject({ attention: { kind: 'technical' }, review: { required: true, completed: false } });
    expect(rows(new Set([1]))?.attention.reasons).toContain('bulk_vendor_choice');
  });

  it('서비스 계정의 견적이고 줄이 맞으면 linked — 줄 순서대로 BOM 행의 요약', () => {
    const result = buildSmtPartsBom(refOf(), bomQuote());
    expect(result.state).toBe('linked');
    expect(result.bom).toEqual({
      id: '1740',
      status: 'draft',
      title: 'bom.xlsx',
      itemCount: 5,
      itemsTotal: 15360,
      uncostedCount: 1,
      setQty: 5,
      usdKrwRateUsed: 1352.62,
      updatedAt: '2026-12-03T20:40:57.127Z',
      // 서비스 계정의 견적은 작성 중에도 관리자가 품목을 확인 · 변경한다(§12.18).
      editable: true,
    });
    expect(result.rows.map((row) => row.line)).toEqual([0, 1, 2, 3, 4]);
    // 가격 있는 행 — 선정 구매 조건의 요약만.
    expect(result.rows[0]).toMatchObject({
      itemId: '9000',
      mpn: 'MPN-0',
      lineTotalKrw: 600,
      offer: { supplier: 'digikey', unitPriceKrw: 12, breakQty: 50, stock: 5000 },
      candidateCount: 0,
    });
    // 가격 없는 행 — 후보 수와 관리자 BOM 화면과 같은 검토 상태.
    expect(result.rows[3]).toMatchObject({
      itemId: '9003',
      mpn: 'USB-C-16P',
      lineTotalKrw: null,
      offer: null,
      // 공급사 중복을 묶은 수(groupedCandidateCount) — 후보 서랍에 보이는 수.
      candidateCount: 4,
    });
    expect(result.rows[3]?.attention.reasons).toEqual(expect.arrayContaining(['uncosted', 'engine_review', 'requirement_missing']));
    expect(result.rows[3]?.attention.kind).not.toBe('ready');
    // 확인 기록이 없으면 — 확인 대상인 행은 남은 것, 아닌 행은 끝난 것.
    expect(result.rows[3]?.review).toEqual({ required: true, completed: false, stale: false });
    expect(result.rows[0]?.review).toEqual({ required: false, completed: true, stale: false });
  });

  it('BOM 원본의 품번을 싣는다 — 지금 품번과 다르면 다른 부품으로 바뀐 행(대체품)이다', () => {
    const items = rows();
    items[2] = item(2, ['U1'], { mpn: 'STM32G030F6P6', sourceRow: { referenceDesignators: ['U1'], inputPartNumber: ' STM32G030F6 ' } });
    const result = buildSmtPartsBom(refOf(), bomQuote({ items }));
    expect(result.rows[2]).toMatchObject({ mpn: 'STM32G030F6P6', inputMpn: 'STM32G030F6' });
    // 원본 품번을 읽지 못한 행은 null.
    expect(result.rows[0]?.inputMpn).toBeNull();
  });

  it('관리자 품목 확인 기록을 행에 싣는다 — 확인 완료 · 행이 바뀌어 다시 볼 것', () => {
    const reviews = new Map([
      ['9003', { required: true, completed: true, stale: false }],
      ['9002', { required: true, completed: false, stale: true }],
    ]);
    const result = buildSmtPartsBom(refOf(), bomQuote(), reviews);
    expect(result.rows[3]?.review).toEqual({ required: true, completed: true, stale: false });
    expect(result.rows[2]?.review).toEqual({ required: true, completed: false, stale: true });
  });

  it('회신 뒤 상태로 넘어간 견적은 editable 이 아니다', () => {
    expect(buildSmtPartsBom(refOf(), bomQuote({ status: 'answered' })).bom?.editable).toBe(false);
    expect(buildSmtPartsBom(refOf(), bomQuote({ status: 'reviewing' })).bom?.editable).toBe(true);
  });

  it('행은 rowIdx 순서로 맞춘다 — 고르지 않은 시트의 행은 뺀다', () => {
    const shuffled = [...rows()].reverse();
    const other = item(0, ['X1'], { id: 9999n, sourceSheetIndex: 1 });
    const result = buildSmtPartsBom(
      refOf(),
      bomQuote({ items: [...shuffled, other], sheets: [{ sheetIndex: 0, selected: true }, { sheetIndex: 1, selected: false }] }),
    );
    expect(result.state).toBe('linked');
    expect(result.rows.map((row) => row.itemId)).toEqual(['9000', '9001', '9002', '9003', '9004']);
  });

  it('없는 견적은 not_found', () => {
    expect(buildSmtPartsBom(refOf(), null)).toEqual({ quoteRef: '1740', state: 'not_found', bom: null, rows: [] });
  });

  it('서비스 계정의 견적이 아니면 not_service — 그 견적의 내용은 싣지 않는다', () => {
    expect(buildSmtPartsBom(refOf(), bomQuote({ mbId: 'hong123' }))).toEqual({ quoteRef: '1740', state: 'not_service', bom: null, rows: [] });
  });

  it('행 수가 다르면 line_mismatch — 견적은 잇되 줄 대조는 하지 않는다', () => {
    const result = buildSmtPartsBom(refOf(), bomQuote({ items: rows().slice(0, 4) }));
    expect(result).toMatchObject({ state: 'line_mismatch', bom: { id: '1740', itemCount: 4 }, rows: [] });
  });

  it('행 수는 같아도 REF 가 다른 줄이 있으면 line_mismatch', () => {
    const swapped = rows();
    swapped[1] = item(1, ['C7']);
    expect(buildSmtPartsBom(refOf(), bomQuote({ items: swapped })).state).toBe('line_mismatch');
  });

  it('REF 가 한쪽에 없는 줄은 순서만 본다(수동 추가 행)', () => {
    const manual = rows();
    manual[2] = item(2, []);
    expect(buildSmtPartsBom(refOf(), bomQuote({ items: manual })).state).toBe('linked');
  });

  it('부품 줄이 없는 옛 견적서는 견적만 잇는다', () => {
    const result = buildSmtPartsBom({ quoteRef: '1442', lineRefs: [], anyVendorRows: new Set() }, bomQuote({ id: 1442n }));
    expect(result).toMatchObject({ quoteRef: '1442', state: 'linked', bom: { id: '1442', itemCount: 5 }, rows: [] });
  });
});

describe('readSmtPartsBom — 견적서에서 BOM 견적 찾기', () => {
  it('견적 번호로 찾아 연결한다', async () => {
    db.spBomQuote.findUnique.mockResolvedValue(bomQuote());
    const result = await readSmtPartsBom(envelope('1740'), log);
    expect(result?.state).toBe('linked');
    expect(db.spBomQuote.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1740n } }));
  });

  it('서비스 계정의 견적이면 관리자 품목 확인 기록을 읽어 싣는다 — 남의 견적이면 읽지 않는다', async () => {
    db.spBomQuote.findUnique.mockResolvedValue(bomQuote());
    reviewStates.mockResolvedValue(new Map([['9003', { required: true, completed: true, stale: false, reviewedBy: 'admin', reviewedAt: '2026-12-04T00:00:00.000Z', reason: null }]]));
    const result = await readSmtPartsBom(envelope('1740'), log);
    expect(result?.rows[3]?.review).toEqual({ required: true, completed: true, stale: false });
    expect(reviewStates).toHaveBeenCalledTimes(1);

    reviewStates.mockClear();
    db.spBomQuote.findUnique.mockResolvedValue(bomQuote({ mbId: 'hong123' }));
    await expect(readSmtPartsBom(envelope('1740'), log)).resolves.toMatchObject({ state: 'not_service', rows: [] });
    expect(reviewStates).not.toHaveBeenCalled();
  });

  it('고객이 고른 부품을 사람이 확인해야 하는 줄(§35)은 확인할 줄로 싣는다', async () => {
    const items = rows().map((row) => (row.rowIdx === 1 ? { ...row, matchStatus: 'manual', selectionSource: 'customer' } : row));
    db.spBomQuote.findUnique.mockResolvedValue(bomQuote({ items }));
    expect((await readSmtPartsBom(envelope('1740'), log))?.rows[1]).toMatchObject({ attention: { kind: 'ready' }, review: { required: false } });
    markPicks.mockImplementation((quote, dtos) => Promise.resolve(dtos.map((dto) => (quote.id === 1740n && dto.id === '9001' ? { ...dto, customerPickUnchecked: true } : dto))));
    const result = await readSmtPartsBom(envelope('1740'), log);
    expect(result?.rows[1]).toMatchObject({ attention: { kind: 'technical', reasons: ['customer_pick_unverified'] }, review: { required: true, completed: false } });
    expect(result?.rows[0]).toMatchObject({ attention: { kind: 'ready' }, review: { required: false } });
    // 확인 기록도 같은 표시를 단 줄로 읽는다.
    expect(reviewStates.mock.lastCall?.[1].filter((dto) => dto.customerPickUnchecked === true).map((dto) => dto.id)).toEqual(['9001']);
  });

  it('번호가 없으면 찾지 않고 null', async () => {
    await expect(readSmtPartsBom(envelope(), log)).resolves.toBeNull();
    expect(db.spBomQuote.findUnique).not.toHaveBeenCalled();
  });

  it('숫자가 아닌 번호는 찾지 않고 not_found', async () => {
    await expect(readSmtPartsBom(envelope('PE-2026-1'), log)).resolves.toMatchObject({ quoteRef: 'PE-2026-1', state: 'not_found' });
    expect(db.spBomQuote.findUnique).not.toHaveBeenCalled();
  });

  it('읽기에 실패해도 화면은 뜨게 null', async () => {
    db.spBomQuote.findUnique.mockRejectedValue(new Error('db down'));
    await expect(readSmtPartsBom(envelope('1740'), log)).resolves.toBeNull();
  });
});
