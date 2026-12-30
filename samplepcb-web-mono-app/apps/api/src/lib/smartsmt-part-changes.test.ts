import { beforeEach, describe, expect, it, vi } from 'vitest';

// 부품 진행 건이 지금 견적과 다른가(docs/SMARTSMT_INTEGRATION.md §34). 줄의 모양은 12-30 에 받은 견적(판 21)의 것이다.
const { rowsOf } = vi.hoisted(() => ({ rowsOf: vi.fn() }));
vi.mock('./prisma', () => ({ prisma: { spBomQuoteItem: { findMany: rowsOf } } }));
const { loadSmtPartsDiff } = await import('./smartsmt-part-changes');

type Line = Record<string, unknown>;
const U15: Line = {
  row_idx: 109, refs: ['U15'], qty: 6, supply: 'TURNKEY', mount: 'SMT', name: 'TLV75718PDBVR', mpn: 'TLV75718PDBVR', manufacturer: 'TI', supplier: 'mouser',
  supplier_sku: '595-TLV75718PDBVR', any_vendor_agreed: true, unit_price: 479, amount: 2874,
};
const C1: Line = { row_idx: 0, refs: ['C1', 'C2'], qty: 12, supply: 'TURNKEY', mount: 'SMT', name: '12pF/50V/1005', mpn: '', manufacturer: '', supplier: null, supplier_sku: null, any_vendor_agreed: false };
const quote = (lines: Line[], ref = '2411', header: Record<string, unknown> = {}) => ({
  header: { quantities: { total_set_qty: 6 }, user_edits: {}, ...header },
  quote: { integrated: { blocks: [{ block: 'PCB' }, { block: 'PARTS', quote_ref: ref, detail: { lines } }] } },
});
/** 고객이 U15 를 VCC 의 같은 품번으로 바꿨다(#277). */
const VCC: Line = { ...U15, manufacturer: 'VCC', supplier: 'unikeyic', supplier_sku: '1003001031340771', unit_price: 133.363026, amount: 800 };
const TI_ROW = { rowIdx: 109, mpn: 'TLV75718PDBVR', manufacturerName: 'TI', selectedOffer: { supplier: 'mouser', supplierSku: '595-TLV75718PDBVR' } };
const VCC_ROW = { rowIdx: 109, mpn: 'TLV75718PDBVR', manufacturerName: 'VCC', selectedOffer: { supplier: 'unikeyic', supplierSku: '1003001031340771' } };

beforeEach(() => {
  rowsOf.mockReset();
  rowsOf.mockResolvedValue([TI_ROW]);
});

describe('부품 진행 건과 새 견적', () => {
  it('금액 · 단가 · 재고 표시만 바뀌었거나 「Any Vendor」 동의만 바뀐 견적은 같은 것이다 — 진행 건을 읽지 않는다', async () => {
    const again = { ...U15, unit_price: 500, amount: 3000, match: 'REVIEW', any_vendor_agreed: false };
    expect(await loadSmtPartsDiff(1n, quote([C1, U15]), quote([C1, again]))).toBeNull();
    // 대소문자 · 앞뒤 빈칸 · 없는 값의 표기(null · 빈 글자)는 다른 것이 아니다.
    expect(await loadSmtPartsDiff(1n, quote([C1]), quote([{ ...C1, name: ' 12PF/50V/1005 ', supplier: '' }]))).toBeNull();
    expect(rowsOf).not.toHaveBeenCalled();
  });

  it('품번이 같아도 제조사 · 판매처가 바뀌면 다르다 — 진행 건의 지금 부품과 새 견적의 부품을 준다', async () => {
    expect(await loadSmtPartsDiff(1n, quote([C1, U15]), quote([C1, VCC]))).toEqual({
      changed: [
        {
          refs: ['U15'],
          mine: { mpn: 'TLV75718PDBVR', manufacturer: 'TI', supplier: 'mouser', supplierSku: '595-TLV75718PDBVR' },
          quoted: { mpn: 'TLV75718PDBVR', manufacturer: 'VCC', supplier: 'unikeyic', supplierSku: '1003001031340771' },
        },
      ],
    });
    // 바뀐 줄만 읽는다.
    expect((rowsOf.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ quoteId: 1n, rowIdx: { in: [109] } });
  });

  it.each([
    ['품번', { mpn: 'TLV75718PDRVR' }],
    ['품명', { name: 'TLV75718PDRVR' }],
    ['제조사', { manufacturer: 'VCC' }],
    ['판매처', { supplier: 'digikey' }],
    ['판매처 번호', { supplier_sku: '296-TLV75718' }],
  ])('%s 하나만 바뀌어도 다르다', async (_label, over) => {
    // 진행 건이 새 견적의 부품을 갖고 있지 않은 때만 다르다 — 품명은 진행 건에 따로 없다.
    rowsOf.mockResolvedValue([{ ...TI_ROW, mpn: 'OTHER' }]);
    expect((await loadSmtPartsDiff(1n, quote([U15]), quote([{ ...U15, ...over }])))?.changed).toHaveLength(1);
  });

  it('진행 건이 이미 새 견적의 부품을 갖고 있는 줄은 뺀다 — 담당자가 먼저 바꿨거나 고객이 바꾼 뒤에 만든 진행 건', async () => {
    rowsOf.mockResolvedValue([VCC_ROW]);
    expect(await loadSmtPartsDiff(1n, quote([C1, U15]), quote([C1, VCC]))).toBeNull();
    // 담당자가 앞 견적과도 다른 부품으로 바꿔 둔 줄은 그 부품을 보인다.
    rowsOf.mockResolvedValue([{ ...TI_ROW, manufacturerName: 'UTC' }]);
    expect((await loadSmtPartsDiff(1n, quote([U15]), quote([VCC])))?.changed?.[0]?.mine.manufacturer).toBe('UTC');
    // 고객이 바꾸지 않은 줄은 진행 건이 달라도 묻지 않는다 — 담당자가 일부러 바꾼 것이다.
    expect(await loadSmtPartsDiff(1n, quote([U15]), quote([{ ...U15, amount: 1 }]))).toBeNull();
  });

  it.each([
    ['수량', [{ ...U15, qty: 8 }]],
    ['자리', [{ ...U15, refs: ['U15', 'U16'] }]],
    ['고객 제공', [{ ...U15, supply: 'CUSTOMER' }]],
    ['미실장', [{ ...U15, mount: 'NC' }]],
    ['줄 수', [U15, C1]],
  ] as [string, Line[]][])('%s(이)가 달라지면 줄 자체가 다르다 — 지금 부품을 그대로 둘 수 없다', async (_label, lines) => {
    expect(await loadSmtPartsDiff(1n, quote([U15]), quote(lines))).toEqual({ changed: null });
    expect(await loadSmtPartsDiff(1n, quote(lines), quote([U15]))).toEqual({ changed: null });
    expect(rowsOf).not.toHaveBeenCalled();
  });

  it('줄의 수량은 주문 수량이다 — 새 부품의 최소 수량 · 배수 때문에 달라진 것은 줄이 달라진 것이 아니다(12-30 #266 → #268)', async () => {
    const moq = { ...VCC, qty: 10 };
    expect((await loadSmtPartsDiff(1n, quote([C1, U15]), quote([C1, moq])))?.changed).toHaveLength(1);
    const edited = (overrides: Record<string, number>) => ({ user_edits: { parts_qty_overrides: overrides } });
    expect((await loadSmtPartsDiff(1n, quote([U15], '2411', edited({ a: 1, b: 2 })), quote([moq], '2411', edited({ b: 2, a: 1 }))))?.changed).toHaveLength(1);
    // 필요한 수량이 달라졌으면 줄이 다르다 — 세트 수 · 고객이 고친 한 세트 수량 · 미실장 자리 수.
    for (const header of [{ quantities: { total_set_qty: 10 } }, { user_edits: { parts_qty_overrides: { '112985': 2 } } }]) {
      expect(await loadSmtPartsDiff(1n, quote([C1, U15]), quote([C1, moq], '2411', header))).toEqual({ changed: null });
    }
    expect(await loadSmtPartsDiff(1n, quote([C1, U15]), quote([C1, { ...moq, nc_refs: ['U15'] }]))).toEqual({ changed: null });
  });

  // 12-31 리뷰 — C102 가 24 → 30 개로 늘었는데 최소 수량이 50 이라 줄의 수량은 50 그대로였다.
  describe('주문 수량이 그대로여도 필요한 수량이 달라졌으면 줄이 다르다', () => {
    const C102: Line = { ...U15, refs: ['C102', 'C103', 'C104', 'C105'], qty: 50 };
    const edited = (overrides: Record<string, unknown>, sets = 6) => ({ quantities: { total_set_qty: sets }, user_edits: { parts_qty_overrides: overrides } });
    /** 원본 BOM 의 행 — 한 세트에 넷(24개). 새 원본(2500)에서는 같은 줄의 번호가 다르다. */
    const sources = (...missing: string[]) => {
      rowsOf.mockImplementation(({ where }: { where: { quoteId: bigint } }) => {
        const id = { '2411': 101n, '2500': 901n }[String(where.quoteId)];
        return Promise.resolve(id === undefined ? [TI_ROW] : missing.includes(String(where.quoteId)) ? [] : [{ id, rowIdx: 109, bomQty: 4, sourceRow: { referenceDesignators: C102.refs } }]);
      });
    };
    const diffOf = (before: ReturnType<typeof edited>, after: ReturnType<typeof edited>, ref = '2411', lines: Line[] = [C102]) =>
      loadSmtPartsDiff(1n, quote([C102], '2411', before), quote(lines, ref, after));

    it('고객이 한 세트 수량을 고쳤거나(5개), 세트 수가 바뀌었거나, 미실장 자리가 늘었다', async () => {
      sources();
      expect(await diffOf(edited({}), edited({ '101': 5 }))).toEqual({ changed: null });
      expect(await diffOf(edited({ '101': 5 }), edited({ '101': 6 }))).toEqual({ changed: null });
      expect(await diffOf(edited({}), edited({}, 8))).toEqual({ changed: null });
      expect(await diffOf(edited({}), edited({}), '2411', [{ ...C102, nc_refs: ['C105'] }])).toEqual({ changed: null });
      // 부품까지 바뀐 줄도 같다 — 지금 부품을 그대로 두면 모자란다.
      expect(await diffOf(edited({}), edited({ '101': 5 }), '2411', [{ ...VCC, refs: C102.refs, qty: 50 }])).toEqual({ changed: null });
    });

    it('같은 필요 수량이면 다르지 않다 — 원래 수량으로 되돌려 적었거나, 원본이 바뀌어 줄의 번호만 다르다', async () => {
      sources();
      expect(await diffOf(edited({}), edited({ '101': 4 }))).toBeNull();
      expect(await diffOf(edited({ '101': 5 }), edited({ '901': 5 }), '2500')).toEqual({ changed: [] });
      expect(await diffOf(edited({ '101': 5 }), edited({ '901': 6 }), '2500')).toEqual({ changed: null });
      rowsOf.mockClear();
      expect(await diffOf(edited({ '101': 5 }), edited({ '101': 5 }))).toBeNull();
      expect(rowsOf, '같게 적혀 왔으면 원본을 읽지 않는다').not.toHaveBeenCalled();
    });

    it('원본을 읽을 수 없으면 다른 것으로 본다 — 지워졌거나, 고친 줄이 원본에 없다', async () => {
      sources('2500');
      expect(await diffOf(edited({ '101': 5 }), edited({ '901': 5 }), '2500')).toEqual({ changed: null });
      sources();
      expect(await diffOf(edited({}), edited({ '777': 5 }))).toEqual({ changed: null });
      expect(await diffOf(edited({}), edited({ '101': 4 }), 'draft-1')).toEqual({ changed: null });
      // 두 견적 모두 읽을 수 없는 원본을 가리킨다.
      expect(await loadSmtPartsDiff(1n, quote([C102], 'draft-1', edited({})), quote([C102], 'draft-1', edited({ '101': 4 })))).toEqual({ changed: null });
    });
  });

  it('미실장을 옛 방식(고객이 끈 자리)으로 보내던 견적서와도 같은 수로 견준다', async () => {
    const before = quote([{ ...U15, refs: ['U15', 'U16'] }], '2411', { user_edits: { nc_overrides: { U16: true } } });
    expect(await loadSmtPartsDiff(1n, before, quote([{ ...U15, refs: ['U15', 'U16'], nc_refs: ['U16'] }]))).toBeNull();
    expect(await loadSmtPartsDiff(1n, before, quote([{ ...U15, refs: ['U15', 'U16'], nc_refs: [] }]))).toEqual({ changed: null });
  });

  it('줄은 모두 같은데 가리키는 BOM 견적이 바뀌었으면 빈 목록이다', async () => {
    expect(await loadSmtPartsDiff(1n, quote([U15]), quote([U15], '2500'))).toEqual({ changed: [] });
    rowsOf.mockResolvedValue([VCC_ROW]);
    expect(await loadSmtPartsDiff(1n, quote([U15]), quote([VCC], '2500'))).toEqual({ changed: [] });
  });

  it('부품 칸이 없던 옛 견적서(판 14 이하)와는 품명만 견준다 — 진행 건의 줄을 모르면 앞 견적의 부품을 보인다', async () => {
    const old = { refs: ['U15'], qty: 6, supply: 'TURNKEY', mount: 'SMT', name: 'TLV75718PDBVR' };
    expect(await loadSmtPartsDiff(1n, quote([old]), quote([VCC]))).toBeNull();
    rowsOf.mockResolvedValue([]);
    expect(await loadSmtPartsDiff(1n, quote([old]), quote([{ ...old, name: 'LM1117' }]))).toEqual({
      changed: [
        {
          refs: ['U15'],
          mine: { mpn: 'TLV75718PDBVR', manufacturer: '', supplier: '', supplierSku: '' },
          quoted: { mpn: 'LM1117', manufacturer: '', supplier: '', supplierSku: '' },
        },
      ],
    });
  });

  it('부품 블록이 없는 견적서끼리는 다르지 않다', async () => {
    expect(await loadSmtPartsDiff(1n, {}, null)).toBeNull();
  });
});
