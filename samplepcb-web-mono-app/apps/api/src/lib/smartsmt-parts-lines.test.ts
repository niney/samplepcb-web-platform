import { describe, expect, it } from 'vitest';
import {
  isSameSmtPick,
  smtBomSetMismatch,
  smtCloneRowState,
  smtCloneSourceRow,
  smtQuotedPartMark,
  smtEnvelopeLineEdits,
  smtEnvelopePartLines,
  smtPerSetQty,
  smtPickOfLine,
  smtPickOfRow,
} from './smartsmt-parts-lines';
import type { SmtCloneRowInput, SmtEnvelopeLineEdits } from './smartsmt-parts-lines';

// 부품 Case 의 줄을 견적서의 부품 줄에 맞춘다(docs/SMARTSMT_INTEGRATION.md §25). 12-18 옵션 시험(q55 · q56 · q80)의 모양을 줄였다.

const envelope = {
  header: {
    user_edits: {
      parts_qty_overrides: { '112985': 2, bad: 'x' },
      nc_overrides: { U20: true, R9: false },
    },
  },
  quote: {
    integrated: {
      blocks: [
        { block: 'PCB' },
        {
          block: 'PARTS',
          detail: {
            lines: [
              { row_idx: 0, refs: ['C1', 'C2'], qty: 50, supply: 'TURNKEY', mount: 'SMT', any_vendor_agreed: true },
              { row_idx: 3, refs: ['C4'], qty: 22, supply: 'CUSTOMER', mount: 'SMT' },
              { row_idx: 4, refs: ['C7'], qty: 44, supply: 'TURNKEY', mount: 'SMT' },
              { row_idx: 110, refs: ['U16', 'U20'], qty: 22, supply: 'TURNKEY', mount: 'SMT' },
              { row_idx: 126, refs: ['C12', 'C128'], qty: 0, supply: 'TURNKEY', mount: 'NC' },
              { row_idx: 'x', qty: 1 },
            ],
          },
        },
      ],
    },
  },
};

const offer = {
  supplier: 'digikey',
  supplierSku: 'SKU',
  packaging: 'Cut Tape',
  breakQty: 1,
  unitPrice: 100,
  currency: 'KRW',
  unitPriceKrw: 100,
  moq: 1,
  orderMultiple: null,
  stock: 1000,
  priceBreaks: [
    { qty: 1, price: 100 },
    { qty: 40, price: 50 },
  ],
  fetchedAt: '2026-12-18T00:00:00.000Z',
  pinned: false,
  // 옛 구매 조건 — offerKey 가 없고, 모르는 칸도 있다(그대로 남겨야 한다).
  extra: 'keep',
};

const row = (patch: Partial<SmtCloneRowInput> = {}): SmtCloneRowInput => ({
  id: 112985n,
  rowIdx: 4,
  included: true,
  bomQty: 1,
  orderQty: 22,
  fulfillment: 'normal',
  selectedOffer: offer,
  lineTotalKrw: 2200,
  sourceRow: { referenceDesignators: ['C7'] },
  matchEvidence: null,
  ...patch,
});

const lines = smtEnvelopePartLines(envelope);
const edits = smtEnvelopeLineEdits(envelope);
const noEdits: SmtEnvelopeLineEdits = { qtyOverrides: new Map() };

describe('견적서의 부품 줄 읽기', () => {
  it('row_idx 로 줄을 찾는다 — 번호가 아닌 줄은 건너뛴다', () => {
    expect([...lines.keys()]).toEqual([0, 3, 4, 110, 126]);
    expect(lines.get(3)).toEqual({ rowIdx: 3, supply: 'CUSTOMER', mount: 'SMT', qty: 22, ncRefs: [], anyVendorAgreed: false, pick: null });
    expect(lines.get(0)?.anyVendorAgreed).toBe(true);
    expect(smtEnvelopePartLines({}).size).toBe(0);
  });

  it('고객이 고친 수량 · NC — 숫자가 아닌 수량 · false 인 NC 는 버린다', () => {
    expect([...edits.qtyOverrides]).toEqual([['112985', 2]]);
    expect(lines.get(110)?.ncRefs).toEqual(['U20']);
  });
});

describe('고른 부품(§34)', () => {
  it('견적서의 줄과 BOM 견적의 행을 같은 모양으로 놓는다 — 대소문자 · 앞뒤 빈칸 · 빈 값의 표기는 다른 것이 아니다', () => {
    const line = { name: '100nF', mpn: ' CL05A104 ', manufacturer: 'Samsung', supplier: 'digikey', supplier_sku: 'S-1' };
    const mine = { mpn: 'cl05a104', manufacturerName: 'SAMSUNG', selectedOffer: { supplier: 'digikey', supplierSku: 's-1', unitPrice: 3 } };
    expect(smtPickOfLine(line)).toEqual({ mpn: 'CL05A104', manufacturer: 'Samsung', supplier: 'digikey', supplierSku: 'S-1' });
    expect(isSameSmtPick(smtPickOfLine(line), smtPickOfRow(mine))).toBe(true);
    for (const over of [{ mpn: 'X' }, { manufacturerName: null }, { selectedOffer: null }, { selectedOffer: { supplier: 'digikey', supplierSku: 'S-2' } }]) {
      expect(isSameSmtPick(smtPickOfLine(line), smtPickOfRow({ ...mine, ...over }))).toBe(false);
    }
    // 부품을 찾지 못한 줄은 품명으로 본다.
    expect(smtPickOfLine({ name: '100nF', mpn: null, supplier: null })).toEqual({ mpn: '100nF', manufacturer: '', supplier: '', supplierSku: '' });
    const withPick = { quote: { integrated: { blocks: [{ block: 'PARTS', detail: { lines: [{ row_idx: 0, ...line }] } }] } } };
    expect(smtEnvelopePartLines(withPick).get(0)?.pick).toEqual(smtPickOfLine(line));
    // 칸 하나라도 없는 견적서는 부품을 모르는 것이다 — 빈 칸(부품을 고르지 않은 줄)과 다르다.
    const pickOf = (over: Record<string, unknown>, ...drop: string[]) => {
      const sent = Object.fromEntries(Object.entries({ row_idx: 0, ...line, ...over }).filter(([key]) => !drop.includes(key)));
      return smtEnvelopePartLines({ quote: { integrated: { blocks: [{ block: 'PARTS', detail: { lines: [sent] } }] } } }).get(0)?.pick;
    };
    expect([pickOf({}, 'mpn'), pickOf({}, 'supplier')]).toEqual([null, null]);
    expect(pickOf({ supplier: null, supplier_sku: null })).toMatchObject({ mpn: 'CL05A104', supplier: '', supplierSku: '' });
    expect(pickOf({ mpn: '', manufacturer: '', supplier: null, supplier_sku: null }), '품명으로 채우지 않는다').toEqual({ mpn: '', manufacturer: '', supplier: '', supplierSku: '' });
  });

  it('한 세트에 필요한 수 — 고객이 고친 수량이 먼저고, 없으면 미실장으로 뺀 자리만큼 줄인다', () => {
    const two = { id: 7n, bomQty: 2, sourceRow: { referenceDesignators: ['U16', 'U20'] } };
    expect(smtPerSetQty(two, lines.get(110), noEdits)).toBe(1);
    expect(smtPerSetQty(two, undefined, noEdits)).toBe(2);
    expect(smtPerSetQty({ ...two, id: 112985n }, lines.get(110), edits)).toBe(2);
    // 자리 수와 수량이 다른 행은 미실장을 빼지 않는다.
    expect(smtPerSetQty({ ...two, bomQty: 5 }, lines.get(110), noEdits)).toBe(5);
  });
});

describe('「Any Vendor」로 바꾼 줄의 표시', () => {
  const source = { referenceDesignators: ['C1', 'C2'], inputPartNumber: 'CL05A105KA5NQNC' };

  it('바꾼 줄에만 표시를 더하고 원본 줄 정보는 그대로 둔다', () => {
    expect(smtCloneSourceRow(source, lines.get(0))).toEqual({ ...source, anyVendorAgreed: true });
    expect(smtCloneSourceRow(source, lines.get(4))).toBe(source);
    expect(smtCloneSourceRow(source, undefined)).toBe(source);
    expect(smtCloneSourceRow(null, lines.get(0))).toEqual({ anyVendorAgreed: true });
  });

  it('이미 표시가 있는 줄은 그대로, 동의를 거둔 줄은 표시만 뗀다(§34)', () => {
    const marked = { ...source, anyVendorAgreed: true };
    expect(smtCloneSourceRow(marked, lines.get(0))).toBe(marked);
    expect(smtCloneSourceRow(marked, lines.get(4))).toEqual(source);
    expect(smtCloneSourceRow(marked, undefined)).toBe(marked);
  });

  it('견적서의 부품을 찾지 못한 줄에는 그 부품을 남기고, 주지 않으면 뗀다 — 바꿀 것이 없으면 그대로다(§34.2)', () => {
    const quotedPart = { mpn: 'Q-1', manufacturer: 'TI', supplier: 'digikey', supplierSku: 'S-1' };
    const left = smtCloneSourceRow(source, lines.get(4), quotedPart);
    expect(left).toEqual({ ...source, quotedPart });
    expect(smtQuotedPartMark(left)).toEqual(quotedPart);
    expect(smtCloneSourceRow(source, lines.get(0), quotedPart)).toEqual({ ...source, anyVendorAgreed: true, quotedPart });
    // 같은 부품이면 대소문자가 달라도 그대로 두고, 다른 부품이면 바꾼다. 동의 표시만 달라져도 부품 표시는 남는다.
    expect(smtCloneSourceRow(left, lines.get(4), { ...quotedPart, manufacturer: 'ti' })).toBe(left);
    expect(smtCloneSourceRow(left, lines.get(4), { ...quotedPart, supplierSku: 'S-2' })).toEqual({ ...source, quotedPart: { ...quotedPart, supplierSku: 'S-2' } });
    expect(smtCloneSourceRow(left, lines.get(0), quotedPart)).toEqual({ ...source, anyVendorAgreed: true, quotedPart });
    expect(smtCloneSourceRow(left, lines.get(4))).toEqual(source);
    expect([smtQuotedPartMark(source), smtQuotedPartMark(null)]).toEqual([null, null]);
  });
});

describe('원본 행을 견적서의 줄에 맞추기', () => {
  it('고객 제공 줄은 사지 않고 사급으로 표시한다', () => {
    const state = smtCloneRowState(row({ id: 1n, rowIdx: 3 }), lines.get(3), noEdits, null);
    expect(state).toMatchObject({ changed: true, included: false, fulfillment: 'customer_supply', orderQty: 22 });
  });

  it('미실장(NC) 줄은 사지 않는다', () => {
    const state = smtCloneRowState(row({ id: 2n, rowIdx: 126, bomQty: 2, orderQty: 44 }), lines.get(126), noEdits, null);
    expect(state).toMatchObject({ changed: true, included: false, fulfillment: 'normal' });
  });

  it('고친 수량 — 한 세트 수량은 user_edits, 주문 수량은 견적서 줄. 가격 구간을 다시 찍는다', () => {
    const state = smtCloneRowState(row(), lines.get(4), edits, null);
    expect(state.changed).toBe(true);
    expect(state.bomQty).toBe(2);
    expect(state.orderQty).toBe(44);
    expect(state.selectedOffer).toMatchObject({ breakQty: 40, unitPrice: 50, unitPriceKrw: 50, extra: 'keep' });
    expect(state.selectedOffer).not.toHaveProperty('offerKey');
    expect(state.lineTotalKrw).toBe(2200);
  });

  it('일부 자리를 NC 로 바꾼 줄 — 한 세트 수량에서 그 자리를 빼고 주문 수량은 견적서대로 줄인다', () => {
    const state = smtCloneRowState(
      row({ id: 9n, rowIdx: 110, bomQty: 2, orderQty: 44, lineTotalKrw: 4400, sourceRow: { referenceDesignators: ['U16', 'U20'] } }),
      lines.get(110),
      edits,
      null,
    );
    expect(state).toMatchObject({ changed: true, included: true, bomQty: 1, orderQty: 22, lineTotalKrw: 2200 });
  });

  it('판 19 — 줄의 nc_refs 가 최종 값이다. 비어 있으면 고객이 바꾼 기록(nc_overrides)도 보지 않는다(§29)', () => {
    const v19 = (nc_refs: unknown) =>
      smtEnvelopePartLines({
        header: { user_edits: { nc_overrides: { U20: true } } },
        quote: { integrated: { blocks: [{ block: 'PARTS', detail: { lines: [{ row_idx: 110, refs: ['U16', 'U20'], qty: 22, supply: 'TURNKEY', mount: 'SMT', nc_refs }] } }] } },
      }).get(110);
    expect(v19(['U16'])?.ncRefs).toEqual(['U16']);
    expect(v19([])?.ncRefs).toEqual([]);
    expect(v19(undefined)?.ncRefs, '판 18 까지는 칸이 없다').toEqual(['U20']);
    const state = smtCloneRowState(
      row({ id: 9n, rowIdx: 110, bomQty: 2, orderQty: 44, lineTotalKrw: 4400, sourceRow: { referenceDesignators: ['U16', 'U20'] } }),
      v19(['U16']),
      noEdits,
      null,
    );
    expect(state).toMatchObject({ bomQty: 1, orderQty: 22 });
  });

  it('부품 줄이 다른 세트 수로 왔으면(§29) 한 세트 수량 × 견적의 세트 수로 다시 센다 — 고친 수량 · NC 는 그대로 지킨다', () => {
    // 6세트로 계산돼 온 줄(12개)을 101세트로 — U16 · U20.
    const u16 = row({ id: 9n, rowIdx: 110, bomQty: 2, orderQty: 12, lineTotalKrw: 1200, sourceRow: { referenceDesignators: ['U16', 'U99'] } });
    expect(smtCloneRowState(u16, lines.get(110), noEdits, null, 101)).toMatchObject({ included: true, bomQty: 2, orderQty: 202, lineTotalKrw: 10_100 });
    expect(smtCloneRowState(row(), lines.get(4), edits, null, 101)).toMatchObject({ bomQty: 2, orderQty: 202 });
    // 사지 않는 줄은 그대로 사지 않는다. 견적서에 없는 줄도 세트 수는 맞춘다.
    expect(smtCloneRowState(row({ rowIdx: 126 }), lines.get(126), noEdits, null, 101)).toMatchObject({ included: false });
    expect(smtCloneRowState(row({ rowIdx: 3 }), lines.get(3), noEdits, null, 101)).toMatchObject({ included: false, fulfillment: 'customer_supply' });
    expect(smtCloneRowState(row({ bomQty: 1, orderQty: 6 }), undefined, noEdits, null, 101)).toMatchObject({ changed: true, orderQty: 101 });
    expect(smtCloneRowState(row({ bomQty: 1, orderQty: 6 }), undefined, noEdits, null).changed).toBe(false);
  });

  it('다시 센 수량을 감당할 재고가 없으면 가격을 비운다 — 담당자가 다른 후보를 고른다(§29)', () => {
    const short = row({ bomQty: 1, orderQty: 6, selectedOffer: { ...offer, stock: 100 } });
    expect(smtCloneRowState(short, lines.get(0), noEdits, null, 101)).toMatchObject({ included: true, orderQty: 101, selectedOffer: null, lineTotalKrw: null });
    // 최소 주문 수량 때문에 주문 수량이 그대로여도 재고가 모자라면 비운다.
    const moq = row({ bomQty: 1, orderQty: 500, selectedOffer: { ...offer, moq: 500, stock: 300 }, lineTotalKrw: 25_000 });
    expect(smtCloneRowState(moq, lines.get(0), noEdits, null, 101)).toMatchObject({ changed: true, orderQty: 500, selectedOffer: null, lineTotalKrw: null });
    expect(smtCloneRowState({ ...moq, selectedOffer: { ...offer, moq: 500, stock: 500 } }, lines.get(0), noEdits, null, 101)).toMatchObject({ changed: false, orderQty: 500, lineTotalKrw: 25_000 });
    // 세트 수가 맞는 견적서에서는 재고를 묻지 않는다 — 견적서가 낸 값 그대로다.
    expect(smtCloneRowState({ ...short, selectedOffer: { ...offer, stock: 10 } }, lines.get(0), noEdits, null)).toMatchObject({ orderQty: 50, lineTotalKrw: 2500 });
  });

  it('진행 건의 세트 수 견주기 — 예비를 더해 견적과 견준다. 견적의 세트 수를 모르면 묻지 않는다', () => {
    expect(smtBomSetMismatch({ setQty: 6, spareQty: 0 }, 101)).toEqual({ caseSets: 6, quoteSets: 101 });
    expect(smtBomSetMismatch({ setQty: 100, spareQty: 1 }, 101)).toBeNull();
    expect(smtBomSetMismatch({ setQty: 6, spareQty: 0 }, null)).toBeNull();
  });

  it('MOQ · 배수로 올린다 — 견적서 수량보다 적게 사지 않는다', () => {
    const state = smtCloneRowState(
      row({ id: 3n, rowIdx: 0, bomQty: 2, orderQty: 12, selectedOffer: { ...offer, moq: 100, orderMultiple: 50 } }),
      lines.get(0),
      noEdits,
      null,
    );
    expect(state.orderQty).toBe(100);
  });

  it('달러 구매 조건은 견적의 환율로 원화를 센다 · 환율이 없으면 금액을 모른다', () => {
    const usd = { ...offer, currency: 'USD', priceBreaks: [{ qty: 1, price: 0.5 }], unitPrice: 0.5, unitPriceKrw: 700 };
    expect(smtCloneRowState(row({ id: 4n, rowIdx: 0, orderQty: 12, selectedOffer: usd }), lines.get(0), noEdits, 1400).lineTotalKrw).toBe(35_000);
    expect(smtCloneRowState(row({ id: 4n, rowIdx: 0, orderQty: 12, selectedOffer: usd }), lines.get(0), noEdits, null).lineTotalKrw).toBeNull();
  });

  it('구매 조건이 없는 행은 수량만 맞춘다', () => {
    const state = smtCloneRowState(row({ id: 5n, rowIdx: 0, orderQty: 12, selectedOffer: null, lineTotalKrw: null }), lines.get(0), noEdits, null);
    expect(state).toMatchObject({ changed: true, orderQty: 50, selectedOffer: null, lineTotalKrw: null });
  });

  describe('옛 디지키 대체품 단가(달러 한 개 값이 원화로 적힌 것)', () => {
    // 견적 #2176 의 LF1 · LF3 — 202개가 143원이었다(실제 13만원대).
    const old = (patch: Partial<SmtCloneRowInput> = {}) => row({
      rowIdx: 0, bomQty: 2, orderQty: 50, lineTotalKrw: 35.5,
      selectedOffer: { supplier: 'digikey', packaging: null, breakQty: 1, unitPrice: 0.71, currency: 'KRW', unitPriceKrw: 0.71, moq: null, orderMultiple: null, stock: 11_300, priceBreaks: [{ qty: 1, price: 0.71 }], fetchedAt: '2026-12-24T23:35:20Z', pinned: true },
      matchEvidence: { selectedReplacementSources: ['digikey_substitution'] },
      ...patch,
    });

    it('세트 수가 같아도 비운다 — 주문 수량은 견적서대로', () => {
      expect(smtCloneRowState(old(), lines.get(0), noEdits, null)).toMatchObject({ changed: true, priceDropped: true, included: true, orderQty: 50, selectedOffer: null, lineTotalKrw: null });
    });

    it('세트 수가 바뀌면 새 수량을 곱하지 않고 비운다', () => {
      expect(smtCloneRowState(old({ orderQty: 12 }), lines.get(0), noEdits, null, 101)).toMatchObject({ changed: true, priceDropped: true, orderQty: 202, selectedOffer: null, lineTotalKrw: null });
    });

    it('견적서에 없는 줄 · 원래 뺀 줄에서도 비운다 — 다시 넣었을 때 그 값이 살아나지 않게', () => {
      expect(smtCloneRowState(old({ rowIdx: 77 }), lines.get(77), noEdits, null)).toMatchObject({ changed: true, included: true, selectedOffer: null, lineTotalKrw: null });
      expect(smtCloneRowState(old({ included: false }), lines.get(0), noEdits, null)).toMatchObject({ included: false, selectedOffer: null });
    });

    it.each([
      ['포장 · 최소 수량을 아는 값(지금 방식)', { selectedOffer: { ...offer, supplier: 'digikey', packaging: 'Cut Tape', moq: 1 }, matchEvidence: { selectedReplacementSources: ['digikey_substitution'] } }],
      ['대체품이 아닌 것', { matchEvidence: { selectedReplacementSources: [] } }],
      ['다른 판매처가 추천한 것', { matchEvidence: { selectedReplacementSources: ['mouser_suggested'] } }],
    ])('%s은 건드리지 않는다', (_label, patch) => {
      const state = smtCloneRowState(old(patch), lines.get(0), noEdits, null);
      expect(state).toMatchObject({ changed: false, priceDropped: false });
      expect(state.selectedOffer).not.toBeNull();
    });
  });

  it('견적서에 없는 행 · 원래 뺀 행 · 이미 같은 행은 그대로', () => {
    expect(smtCloneRowState(row({ rowIdx: 77 }), lines.get(77), edits, null).changed).toBe(false);
    expect(smtCloneRowState(row({ id: 1n, rowIdx: 3, included: false }), lines.get(3), noEdits, null)).toMatchObject({ changed: false, fulfillment: 'normal' });
    expect(smtCloneRowState(row({ id: 6n, rowIdx: 0, bomQty: 2, orderQty: 50 }), lines.get(0), noEdits, null).changed).toBe(false);
  });
});
