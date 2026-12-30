import { describe, expect, it, vi } from 'vitest';

// SMT 작업지시서의 줄과 확인 세기(docs §23.6) — 순수 함수만 본다. 읽기와 저장은 smartsmt-work-check.test.ts.
vi.mock('./prisma', () => ({ prisma: {} }));
vi.mock('./file-server', () => ({ uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));

const { buildSmtWorkLines, matchSmtWorkItems, readSmtWorkSheet, smtWorkBasis, smtWorkProgressOf } = await import('./smartsmt-work-order');
type Source = Parameters<typeof buildSmtWorkLines>[0];
type Part = Source['sheet']['parts'][number];
type Item = Source['items'][number];
type PoItem = Source['poItems'][number];

const part = (refs: string[], over: Partial<Part> = {}): Part => ({
  refs,
  ncRefs: [],
  name: '100nF',
  mpn: 'CL05B104KO5NNNC',
  mount: 'SMT',
  match: 'MATCHED',
  supply: 'SAMPLEPCB',
  qty: refs.length * 6,
  unitPrice: 3,
  package: '0402',
  ...over,
});
const item = (id: number, refs: string[], over: Partial<Item> = {}): Item => ({
  id: BigInt(id),
  rowIdx: id,
  mpn: 'CL05B104KO5NNNC',
  matchStatus: 'matched',
  fulfillment: 'stock',
  sourceRow: { referenceDesignators: refs, packageCode: '0402' },
  ...over,
});
const bought = (id: number, qty: number, over: Partial<PoItem> = {}): PoItem => ({
  quoteItemId: BigInt(id),
  mpn: 'CL05B104KO5NNNC',
  qty,
  shortageQty: 0,
  unitPrice: 2.5,
  vendor: '디지키',
  ...over,
});
const board = (over: Partial<Source['pcb']> = {}): Source['pcb'] => ({ requested: true, po: { vendor: '갑PCB', qty: 6 }, record: null, ...over });
const build = (over: Partial<Source> = {}, parts: Part[] = []) =>
  buildSmtWorkLines({
    sheet: { sets: 6, sides: 'SINGLE', maskSets: 1, parts },
    partsRequested: true,
    items: [],
    poItems: [],
    pcb: board(),
    stencil: board({ po: { vendor: '을스텐실', qty: 1 } }),
    checks: [],
    ...over,
  });
const partLines = (...args: Parameters<typeof build>) => build(...args).lines.filter((line) => line.kind === 'part');

describe('견적서 읽기', () => {
  it('부품 줄 · 작업수량 · 면수 · 메탈마스크 장수를 읽는다', () => {
    const envelope = {
      header: { assembly_sides: 'DOUBLE', metal_mask_sets: 2, quantities: { total_set_qty: 22 } },
      quote: {
        integrated: {
          blocks: [
            { block: 'PCB', detail: {} },
            { block: 'PARTS', detail: { lines: [{ refs: ['R1', ' R2 ', 3], name: '10K', mpn: 'RC0402', mount: 'SMT', match: 'EXCLUDED', supply: 'CUSTOMER', qty: 44, unit_price: 1.5, footprint: '0402' }, null] } },
          ],
        },
      },
    };
    const sheet = readSmtWorkSheet(envelope, 20);
    expect(sheet).toMatchObject({ sets: 22, sides: 'DOUBLE', maskSets: 2 });
    expect(sheet.parts).toHaveLength(2);
    expect(sheet.parts[0]).toEqual({ refs: ['R1', 'R2'], ncRefs: [], name: '10K', mpn: 'RC0402', mount: 'SMT', match: 'EXCLUDED', supply: 'CUSTOMER', qty: 44, unitPrice: 1.5, package: '0402' });
  });

  it('고객이 미실장으로 바꾼 자리(nc_overrides)를 줄마다 표시한다 — true 인 것만, refs 는 그대로 둔다', () => {
    const envelope = {
      header: { user_edits: { nc_overrides: { U20: true, U16: false, X9: true } } },
      quote: { integrated: { blocks: [{ block: 'PARTS', detail: { lines: [{ refs: ['U16', 'U20'], mount: 'SMT' }, { refs: ['C1'], mount: 'SMT' }] } }] } },
    };
    expect(readSmtWorkSheet(envelope, 6).parts.map((row) => [row.refs, row.ncRefs])).toEqual([[['U16', 'U20'], ['U20']], [['C1'], []]]);
  });

  it('판 19 — 줄의 nc_refs 를 따른다. 고객이 바꾼 기록이 없어도, 비어 있어도 그 값이 최종이다(§29)', () => {
    const sheetOf = (nc_refs: unknown, nc_overrides: Record<string, boolean> = {}) =>
      readSmtWorkSheet(
        { header: { user_edits: { nc_overrides } }, quote: { integrated: { blocks: [{ block: 'PARTS', detail: { lines: [{ refs: ['U16', 'U20'], mount: 'SMT', nc_refs }] } }] } } },
        6,
      ).parts[0]?.ncRefs;
    expect(sheetOf(['U20'])).toEqual(['U20']);
    expect(sheetOf([], { U20: true })).toEqual([]);
    expect(sheetOf(['ZZ9'])).toEqual([]);
  });

  it('모르는 모양 — 비우고, 작업수량은 견적의 수량으로 읽는다', () => {
    expect(readSmtWorkSheet(null, 20)).toEqual({ sets: 20, sides: null, maskSets: null, parts: [] });
    expect(readSmtWorkSheet({ header: { assembly_sides: 'TOP' }, quote: { integrated: { blocks: 'x' } } }, null)).toEqual({ sets: null, sides: null, maskSets: null, parts: [] });
  });
});

describe('실장 여부 확인', () => {
  it('구매에서 뺐는데(EXCLUDED) 미실장으로 오지 않은 줄에만 붙인다 — 수량에서는 빼지 않는다', () => {
    const { lines, ncLines } = build({}, [part(['AE1'], { name: 'Antenna', match: 'EXCLUDED' }), part(['R1']), part(['C102'], { match: 'EXCLUDED', mount: 'NC' })]);
    expect(lines.map((line) => [line.key, line.checkMount, line.needQty])).toEqual([['pcb', false, 6], ['stencil', false, 1], ['l0', true, 6], ['l1', false, 6]]);
    expect(ncLines.map((line) => line.key)).toEqual(['l2']);
    expect(smtWorkProgressOf(lines).total).toBe(4);
  });
});

describe('견적서의 부품 줄 ↔ 부품 Case 의 행', () => {
  it('수가 같으면 차례로 잇는다 — 행 번호 순서로 세운다', () => {
    const items = [item(2, ['R1']), item(1, ['C1'])];
    expect(matchSmtWorkItems([part(['C1']), part(['R1'])], items).map((row) => row?.id)).toEqual([1n, 2n]);
    // REF 가 없는 줄이 있어도 차례로 잇는다.
    expect(matchSmtWorkItems([part([]), part(['R1'])], items).map((row) => row?.id)).toEqual([1n, 2n]);
  });

  it('행을 더하거나 뺐으면 REF 로 찾는다 — 못 찾으면 비운다', () => {
    const items = [item(1, ['C1', 'C2']), item(2, ['R1']), item(3, ['U9'])];
    expect(matchSmtWorkItems([part(['R1']), part(['C1']), part(['X1']), part([])], items).map((row) => row?.id ?? null)).toEqual([2n, 1n, null, null]);
    // 수가 같아도 REF 가 어긋나면 차례를 믿지 않는다.
    expect(matchSmtWorkItems([part(['R1']), part(['C1']), part(['U9'])], items).map((row) => row?.id)).toEqual([2n, 1n, 3n]);
  });
});

describe('작업지시서의 줄', () => {
  it('PCB · 메탈마스크 다음에 부품 — 소요는 세트수량 × 작업수량, 구매 · 구매처 · 단가는 발주에서', () => {
    const { lines, ncLines } = build({ items: [item(1, ['C1', 'C2'])], poItems: [bought(1, 20)] }, [part(['C1', 'C2'])]);
    expect(ncLines).toEqual([]);
    expect(lines.map((line) => line.key)).toEqual(['pcb', 'stencil', 'l0']);
    expect(lines[0]).toMatchObject({ kind: 'pcb', partNo: 'PCB', needQty: 6, boughtQty: 6, leftQty: 0, vendor: '갑PCB', state: 'ok', no: null });
    expect(lines[1]).toMatchObject({ kind: 'stencil', partNo: '메탈마스크', needQty: 1, vendor: '을스텐실', state: 'ok' });
    expect(lines[2]).toEqual({
      key: 'l0', kind: 'part', no: 1, mount: 'SMT', partNo: 'CL05B104KO5NNNC', bomName: '100nF', refs: ['C1', 'C2'], package: '0402',
      setQty: 2, needQty: 12, supply: 'turnkey', boughtQty: 20, leftQty: 8, vendor: '디지키', unitPrice: 2.5, state: 'ok', checkMount: false,
      basis: 'CL05B104KO5NNNC|12', check: null,
    });
  });

  it('미실장(NC)은 따로 싣는다 — 확인할 줄이 아니고, 번호는 부품 다음으로 잇는다. 빈 줄은 뺀다', () => {
    const parts = [part(['R9', 'R10'], { mount: 'NC', name: '0R_NI', package: '' }), part([], { name: '', mpn: '' }), part(['J1'], { mount: 'THT' }), part([], { mount: 'NC', name: '', mpn: '' })];
    const { lines, ncLines } = build({ items: [item(1, ['R9', 'R10']), item(2, []), item(3, ['J1']), item(4, [])] }, parts);
    // 줄의 이름은 견적서의 자리 그대로다.
    expect(lines.filter((line) => line.kind === 'part')).toEqual([expect.objectContaining({ key: 'l2', no: 1, mount: 'THT' })]);
    expect(ncLines).toEqual([{ key: 'l0', no: 2, partNo: '0R_NI', refs: ['R9', 'R10'], package: '0402' }]);
    expect(smtWorkProgressOf(lines).total, 'PCB · 메탈마스크 · J1').toBe(3);
  });

  it('한 줄에서 일부 자리만 미실장 — 그 자리를 빼고 세고, 뺀 자리는 미실장 줄로 적는다. 자리가 모두 빠지면 통째로 미실장이다', () => {
    const parts = [part(['U16', 'U20'], { ncRefs: ['U20'], qty: 50, name: 'LDO' }), part(['R1', 'R2'], { ncRefs: ['R1', 'R2'], name: '10K' }), part(['C1'])];
    // 부품 Case 의 행에는 BOM 의 자리가 그대로 있다 — 자리를 빼고 견주면 이어지지 않는다.
    const items = [item(1, ['U16', 'U20'], { mpn: 'LDO-1' }), item(2, ['R1', 'R2']), item(3, ['C1'])];
    const { lines, ncLines } = build({ items, poItems: [bought(1, 6, { mpn: 'LDO-1' }), bought(3, 6)] }, parts);
    const [ldo, cap] = lines.filter((line) => line.kind === 'part');
    expect(ldo, '줄의 qty(최소 주문 수량)가 아니라 남은 자리 × 작업수량').toMatchObject({ key: 'l0', no: 1, refs: ['U16'], setQty: 1, needQty: 6, boughtQty: 6, leftQty: 0, state: 'ok' });
    expect(cap).toMatchObject({ key: 'l2', no: 2, refs: ['C1'] });
    expect(ncLines).toEqual([
      { key: 'l0-nc', no: 3, partNo: 'LDO', refs: ['U20'], package: '0402' },
      { key: 'l1', no: 4, partNo: '10K', refs: ['R1', 'R2'], package: '0402' },
    ]);
    expect(smtWorkProgressOf(lines).total, 'PCB · 메탈마스크 · 부품 둘').toBe(4);
  });

  it('산 것이 모자라다 · 발주가 없다 — 협력사가 신고한 부족분은 빼고 대체 발주는 더한다', () => {
    const parts = [part(['C1', 'C2']), part(['R1']), part(['U1'])];
    const items = [item(1, ['C1', 'C2']), item(2, ['R1']), item(3, ['U1'])];
    const [short, missing, filled] = partLines({ items, poItems: [bought(1, 12, { shortageQty: 5 }), bought(3, 6, { shortageQty: 6 }), bought(3, 6, { mpn: 'ALT-1', vendor: '마우저' })] }, parts);
    expect(short).toMatchObject({ boughtQty: 7, leftQty: -5, state: 'short' });
    expect(missing).toMatchObject({ boughtQty: 0, leftQty: -6, vendor: '', unitPrice: 3, state: 'unordered' });
    expect(filled).toMatchObject({ boughtQty: 6, state: 'ok', vendor: '디지키 · 마우저' });
  });

  it('품번 — 산 것 · Case 에서 고른 것 · 견적서의 품번 · BOM 표기 순', () => {
    const name = (over: Partial<Source>, line: Partial<Part> = {}) => partLines(over, [part(['C1'], line)])[0]?.partNo;
    expect(name({ items: [item(1, ['C1'])], poItems: [bought(1, 6, { mpn: 'BOUGHT' })] })).toBe('BOUGHT');
    expect(name({ items: [item(1, ['C1'], { mpn: 'PICKED' })] })).toBe('PICKED');
    expect(name({ items: [item(1, ['C1'], { mpn: 'GUESS', matchStatus: 'none' })] })).toBe('CL05B104KO5NNNC');
    expect(name({}, { mpn: '' })).toBe('100nF');
    expect(partLines({}, [part(['C1'], { mpn: '' })])[0]?.bomName).toBeNull();
    expect(name({}, { mpn: '', name: '' })).toBe('(이름 없음)');
  });

  it('사급 — 견적서의 사급 줄 · 결제 뒤 사급으로 바꾼 행 · 부품을 시키지 않은 의뢰. 산 것을 세지 않는다', () => {
    const customer = { supply: 'customer', boughtQty: null, leftQty: null, vendor: '고객', unitPrice: null, state: 'customer' };
    expect(partLines({}, [part(['C1'], { supply: 'CUSTOMER' })])[0]).toMatchObject(customer);
    expect(partLines({ items: [item(1, ['C1'], { fulfillment: 'customer_supply' })] }, [part(['C1'])])[0]).toMatchObject(customer);
    expect(partLines({ partsRequested: false }, [part(['C1'])])[0]).toMatchObject(customer);
  });

  it('PCB · 메탈마스크 — 발주 전 · 모자람 · 고객이 보냄 · 담당자가 적은 입고', () => {
    const pcb = (over: Partial<Source['pcb']>) => build({ pcb: board(over) }).lines[0];
    expect(pcb({ po: null })).toMatchObject({ state: 'unordered', boughtQty: null });
    expect(pcb({ po: { vendor: '갑PCB', qty: 5 } })).toMatchObject({ state: 'short', leftQty: -1 });
    expect(pcb({ requested: false, po: null })).toMatchObject({ state: 'customer', supply: 'customer', vendor: '고객' });
    const mask = (status: 'waiting' | 'received' | 'waived') => build({ stencil: board({ po: null, record: { status, note: null } }) }).lines[1];
    expect(mask('waiting')).toMatchObject({ state: 'unordered' });
    expect(mask('received')).toMatchObject({ state: 'ok', vendor: '직접 구매' });
    expect(mask('waived')).toMatchObject({ state: 'ok', vendor: '보유한 것 사용' });
    // Case 없는 PCB(§34.4) — 고객이 보냈을 수도 있어 어디서 샀다고 적지 않는다.
    const bare = (status: 'waiting' | 'received' | 'waived') => pcb({ po: null, record: { status, note: null } });
    expect(['waiting', 'received', 'waived'].map((status) => [bare(status as 'waiting')?.state, bare(status as 'waiting')?.vendor])).toEqual([['unordered', ''], ['ok', '진행 건 없이 입고'], ['ok', '받지 않음']]);
  });
});

describe('확인', () => {
  const at = new Date('2026-12-17T02:00:00.000Z');
  const check = (lineKey: string, partNo: string, needQty: number, note: string | null = null) => ({ lineKey, partNo, needQty, note, actor: 'kim', checkedAt: at });
  const parts = [part(['C1', 'C2']), part(['R1'])];
  const source = { items: [item(1, ['C1', 'C2']), item(2, ['R1'])], poItems: [bought(1, 12)] };

  it('확인한 사람과 시각을 싣는다 — 품번이나 소요수량이 바뀌었으면 확인하지 않은 것이다', () => {
    const [first] = partLines({ ...source, checks: [check('l0', 'CL05B104KO5NNNC', 12)] }, parts);
    expect(first?.check).toEqual({ at: at.toISOString(), by: 'kim', note: null });
    expect(partLines({ ...source, checks: [check('l0', 'OTHER', 12)] }, parts)[0]?.check).toBeNull();
    expect(partLines({ ...source, checks: [check('l0', 'CL05B104KO5NNNC', 10)] }, parts)[0]?.check).toBeNull();
  });

  it('모자란 줄은 사유가 있어야 확인한 것이다 — 사유 없이 확인한 뒤 발주가 취소된 줄도 다시 연다', () => {
    expect(partLines({ ...source, checks: [check('l1', 'CL05B104KO5NNNC', 6)] }, parts)[1]?.check).toBeNull();
    expect(partLines({ ...source, checks: [check('l1', 'CL05B104KO5NNNC', 6, '보유 재고')] }, parts)[1]?.check).toMatchObject({ note: '보유 재고' });
  });

  it('진행 — 남은 줄 가운데 발주 없음 · 모자람을 센다', () => {
    const { lines } = build({ ...source, poItems: [bought(1, 5)], checks: [check('pcb', 'PCB', 6)] }, parts);
    expect(smtWorkProgressOf(lines)).toEqual({ done: 1, total: 4, unordered: 1, short: 1, noted: 0 });
    const { lines: noted } = build({ ...source, poItems: [bought(1, 5)], checks: [check('l1', 'CL05B104KO5NNNC', 6, '보유')] }, parts);
    expect(smtWorkProgressOf(noted)).toEqual({ done: 1, total: 4, unordered: 0, short: 1, noted: 1 });
  });

  it('긴 품번은 표의 칸만큼 잘라 견준다', () => {
    expect(smtWorkBasis('A'.repeat(300), 6)).toBe(`${'A'.repeat(191)}|6`);
    const long = 'B'.repeat(300);
    const [line] = partLines({ checks: [check('l0', long.slice(0, 191), 6, '보유')] }, [part(['C1'], { mpn: long })]);
    expect(line?.check).toMatchObject({ by: 'kim' });
  });
});
