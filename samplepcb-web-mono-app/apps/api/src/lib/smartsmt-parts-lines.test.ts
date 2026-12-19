import { describe, expect, it } from 'vitest';
import { smtCloneRowState, smtEnvelopeLineEdits, smtEnvelopePartLines } from './smartsmt-parts-lines';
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
              { row_idx: 0, refs: ['C1', 'C2'], qty: 50, supply: 'TURNKEY', mount: 'SMT' },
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
  ...patch,
});

const lines = smtEnvelopePartLines(envelope);
const edits = smtEnvelopeLineEdits(envelope);
const noEdits: SmtEnvelopeLineEdits = { qtyOverrides: new Map(), ncRefs: new Set() };

describe('견적서의 부품 줄 읽기', () => {
  it('row_idx 로 줄을 찾는다 — 번호가 아닌 줄은 건너뛴다', () => {
    expect([...lines.keys()]).toEqual([0, 3, 4, 110, 126]);
    expect(lines.get(3)).toEqual({ rowIdx: 3, supply: 'CUSTOMER', mount: 'SMT', qty: 22 });
    expect(smtEnvelopePartLines({}).size).toBe(0);
  });

  it('고객이 고친 수량 · NC — 숫자가 아닌 수량 · false 인 NC 는 버린다', () => {
    expect([...edits.qtyOverrides]).toEqual([['112985', 2]]);
    expect([...edits.ncRefs]).toEqual(['U20']);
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

  it('견적서에 없는 행 · 원래 뺀 행 · 이미 같은 행은 그대로', () => {
    expect(smtCloneRowState(row({ rowIdx: 77 }), lines.get(77), edits, null).changed).toBe(false);
    expect(smtCloneRowState(row({ id: 1n, rowIdx: 3, included: false }), lines.get(3), noEdits, null)).toMatchObject({ changed: false, fulfillment: 'normal' });
    expect(smtCloneRowState(row({ id: 6n, rowIdx: 0, bomQty: 2, orderQty: 50 }), lines.get(0), noEdits, null).changed).toBe(false);
  });
});
