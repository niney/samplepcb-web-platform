import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readSmartsmtPcbSpec } from '@sp/api-contract';

// 담당자가 고친 PCB 사양을 smteyes 의 칸 · 값으로 옮기기(docs/SMARTSMT_INTEGRATION.md §27.2 · §27.3). DB 는 흉내다.
const { db } = vi.hoisted(() => ({
  db: { spSmtPart: { findFirst: vi.fn() }, spOrderSpec: { findUnique: vi.fn() } },
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ downloadFromFileServer: vi.fn(), uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));

const { confirmedPcbSpecEdits, loadSmtPcbSpecEdits, sameSmtPeerSpec, smtPcbSpecEdits } = await import('./smartsmt-pcb-spec');
const { smtPcbSpecOf } = await import('./smartsmt-parts');

// 실제로 받은 버전 "17" Advance 견적서의 사양 칸(주문 75e605c6abc3) — 크기 · 수량은 header.pcb_spec 에만 있다.
const CUSTOMER = {
  copper: 1, copperWeights: '1oz', currentKind: 'Advance', currentOrderType: 'sample', cutting: 'Single', differentDesign: '1', edgerail: 'No',
  etest: 'Flying', finishedCopperAdvance: '0.5oz', goldfingers: 'No', halfHole: 'no', kindpcb: 'FR-4', layers: 6, material: 'TG130-140', minHole: 0.3,
  panel: 'No', pcbThickness: '1.6', silkscreen: '흰색', solderMask: 'green', surfaceFinish: 'HASL(lead)', thickness: 1.6,
  traceSpace: 0.15239999999999998, viaProcess: 'Tenting',
};
const envelope = (over: { customer?: unknown; pcbSpec?: unknown; detail?: unknown } = {}) => ({
  header: {
    user_edits: { pcb_spec_inputs: over.customer ?? CUSTOMER },
    pcb_spec: over.pcbSpec ?? { ...CUSTOMER, qty: 10, maxWidth: 175.997, maxHeight: 94.996 },
  },
  quote: { integrated: { blocks: [{ block: 'PCB', reason: 'KIND_NOT_PRICED', detail: over.detail ?? { price_inputs: CUSTOMER } }] } },
});
/** 견적서를 받을 때 만드는 PCB 진행 건의 사양 — 담당자가 고치기 전. */
const made = () => smtPcbSpecOf(envelope(), null).spec;
const changed = (over: Record<string, string>) => smtPcbSpecEdits(envelope(), { ...made(), ...over });

describe('견적서가 실어 온 PCB 사양', () => {
  it('고객 사양에 없는 크기 · 수량은 header.pcb_spec 에서 채운다 (버전 "17"~)', () => {
    expect(readSmartsmtPcbSpec(envelope())).toEqual({
      from: 'pcb_spec_inputs',
      spec: { ...CUSTOMER, qty: 10, maxWidth: 175.997, maxHeight: 94.996 },
    });
    expect(made()).toMatchObject({ width: '175.997', length: '94.996', layers: '6', surfaceFinish: 'HASL(lead)' });
  });

  it('고객 사양이 앞선다 — 두 칸의 값이 다르면 고객 사양을 쓴다', () => {
    const both = envelope({ customer: { ...CUSTOMER, layers: 4 }, pcbSpec: { layers: 6, maxWidth: 10, maxHeight: 20 } });
    expect(readSmartsmtPcbSpec(both).spec).toMatchObject({ layers: 4, maxWidth: 10 });
  });

  it('고객 사양이 없으면 가격을 물은 값, 그것도 없으면 header.pcb_spec, 아무것도 없으면 빈 사양', () => {
    const v16 = envelope({ customer: {}, pcbSpec: { maxWidth: 10, layers: 2 }, detail: { price_inputs: { layers: 4 } } });
    expect(readSmartsmtPcbSpec(v16)).toEqual({ from: 'price_inputs', spec: { layers: 4, maxWidth: 10 } });
    expect(readSmartsmtPcbSpec(envelope({ customer: {}, pcbSpec: { layers: 2 }, detail: {} }))).toEqual({ from: 'pcb_spec', spec: { layers: 2 } });
    expect(readSmartsmtPcbSpec({})).toEqual({ from: null, spec: {} });
    expect(readSmartsmtPcbSpec(null)).toEqual({ from: null, spec: {} });
  });
});

describe('담당자가 고친 PCB 사양 → smteyes 의 칸 · 값', () => {
  it('고치지 않았으면 빈 목록 — 받을 때 옮긴 표와 되돌려 줄 때의 표가 서로 맞는다', () => {
    expect(smtPcbSpecEdits(envelope(), made())).toEqual([]);
  });

  it('목록에서 고른 값(거버 앱의 저장값)을 smteyes 가 쓰는 값으로 바꾼다', () => {
    const edits = changed({
      surfaceFinish: 'enig', solderMask: 'black', silkscreen: 'black', material: 'TG170', goldFingers: 'yes', halfHole: 'yes', panel: 'yes', edgeRail: '5mm',
      viaProcess: 'Plugged vias', cutting: 'V-Cut',
    });
    expect(Object.fromEntries(edits.map((edit) => [edit.key, edit.value]))).toEqual({
      material: 'TG170-180', solderMask: 'black', silkscreen: '검정', surfaceFinish: 'ENIG', viaProcess: 'Plugged', goldfingers: 'Yes', halfHole: 'yes',
      panel: 'Yes', edgerail: '5mm', cutting: 'V-Cut',
    });
    expect(edits.find((edit) => edit.key === 'surfaceFinish')?.received).toBe('HASL(lead)');
  });

  it('수 칸은 수로, 두께는 글자로 — 동박은 글자와 수 두 칸을 함께 적는다', () => {
    expect(changed({ layers: '4', pcbThickness: '1.0', copperWeights: '2oz', minTraceSpacing: '5/5mil', minHole: '0.25mm' })).toEqual([
      { key: 'layers', value: 4, received: 6 },
      { key: 'pcbThickness', value: '1.0', received: '1.6' },
      { key: 'copperWeights', value: '2oz', received: '1oz' },
      { key: 'copper', value: 2, received: 1 },
      { key: 'traceSpace', value: 0.127, received: 0.15239999999999998 },
      { key: 'minHole', value: 0.25, received: 0.3 },
    ]);
    // 손으로 적은 표기 — 1/2oz 는 0.5oz, 단위가 붙은 두께 · 층수.
    expect(changed({ copperWeights: '1/2oz', pcbThickness: '2T', layers: '8층' }).map((edit) => edit.value)).toEqual([8, '2.0', '0.5oz', 0.5]);
  });

  it('같은 뜻의 다른 표기는 고친 것이 아니다', () => {
    expect(changed({ surfaceFinish: 'hasl', silkscreen: 'white', goldFingers: 'no', viaProcess: 'Tenting vias', pcbThickness: '1.60', minTraceSpacing: '6/6 mil', material: 'TG130' })).toEqual([]);
  });

  it('받지 않는 칸 · 적어도 쓰지 않는 칸은 싣지 않는다 — 임피던스 · 크기', () => {
    expect(changed({ impedance: 'yes', width: '10', length: '20', mqty: '5' })).toEqual([]);
  });

  it('smteyes 의 꼴로 옮길 수 없는 값은 싣지 않는다 — 하나라도 틀리면 그 의뢰의 담당자 값 전체가 버려진다', () => {
    expect(changed({ layers: '협의', pcbThickness: '1.6~2.0', minTraceSpacing: '5/6mil', minHole: '미정', cutting: 'x'.repeat(65) })).toEqual([]);
    // 담당자가 지운 칸 — 비우기를 전할 길이 없다.
    expect(changed({ surfaceFinish: '', cutting: '   ' })).toEqual([]);
    expect(smtPcbSpecEdits(envelope(), null)).toEqual([]);
  });

  it('협의한 글자는 적은 그대로 싣는다(64자까지)', () => {
    expect(changed({ surfaceFinish: 'ENEPIG' })).toEqual([{ key: 'surfaceFinish', value: 'ENEPIG', received: 'HASL(lead)' }]);
    // 수로 읽히지 않는 동박은 글자 칸만.
    expect(changed({ copperWeights: '1/3' })).toEqual([{ key: 'copperWeights', value: '1/3oz', received: '1oz' }]);
  });

  it('고객이 보내지 않은 칸에 담당자가 값을 넣으면 받은 값은 null', () => {
    const twoLayer = envelope({ customer: { currentKind: 'Standard', layers: 2 }, pcbSpec: {}, detail: {} });
    expect(smtPcbSpecEdits(twoLayer, { layers: '4', finishedCopperAdvance: '1oz' })).toEqual([
      { key: 'layers', value: 4, received: 2 },
      { key: 'finishedCopperAdvance', value: '1oz', received: null },
    ]);
  });
});

describe('보낸 견적을 풀 만큼 사양이 달라졌는가', () => {
  it('SmartSMT 에 전하는 칸만 본다 — 크기 · 임피던스 · 같은 뜻의 표기는 같은 사양이다', () => {
    const spec = made();
    expect(sameSmtPeerSpec(spec, { ...spec, width: '1', impedance: 'yes', surfaceFinish: 'hasl' })).toBe(true);
    expect(sameSmtPeerSpec(spec, { ...spec, surfaceFinish: 'enig' })).toBe(false);
    expect(sameSmtPeerSpec(spec, { ...spec, surfaceFinish: '' })).toBe(false);
    expect(sameSmtPeerSpec({}, null)).toBe(true);
  });
});

describe('확정 견적서의 저장본에서 읽기 (§28)', () => {
  it('저장본의 staff_edits 가 말하는 사양 칸만 — 고객 값은 받은 견적서에서', () => {
    const received = { header: { user_edits: { pcb_spec_inputs: { surfaceFinish: 'HASL(lead)', layers: 4 } } } };
    const confirmed = {
      header: { user_edits: { pcb_spec_inputs: { surfaceFinish: 'ENIG', layers: 4, cutting: 'V-Cut' } } },
      staff_edits: ['quote.lines[code=SMT-P03].amount', 'header.user_edits.pcb_spec_inputs.surfaceFinish', 'header.user_edits.pcb_spec_inputs.cutting', 'header.user_edits.pcb_spec_inputs.none'].map((path) => ({ path, note: null })),
    };
    expect(confirmedPcbSpecEdits(confirmed, received)).toEqual([
      { key: 'surfaceFinish', value: 'ENIG', received: 'HASL(lead)' },
      { key: 'cutting', value: 'V-Cut', received: null },
    ]);
    expect(confirmedPcbSpecEdits({}, received)).toEqual([]);
  });
});

describe('그 의뢰의 PCB 진행 건에서 읽기', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.spSmtPart.findFirst.mockResolvedValue({ refId: 21485n, quoteRefId: 108n });
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'active', specJson: { ...made(), surfaceFinish: 'enig' } });
  });

  it('이 견적으로 만든 진행 건의 고친 사양을 준다', async () => {
    expect(await loadSmtPcbSpecEdits(7n, 108n, envelope())).toEqual([{ key: 'surfaceFinish', value: 'ENIG', received: 'HASL(lead)' }]);
    expect(db.spSmtPart.findFirst).toHaveBeenCalledWith({ where: { orderRefId: 7n, kind: 'pcb' }, select: { refId: true, quoteRefId: true } });
  });

  it('앞 견적에 이어진 채여도 내용이 같다고 견준 진행 건이면 읽는다(§29.7)', async () => {
    const edited = [{ key: 'surfaceFinish', value: 'ENIG', received: 'HASL(lead)' }];
    expect(await loadSmtPcbSpecEdits(7n, 109n, envelope(), { sameContent: true })).toEqual(edited);
    expect(await loadSmtPcbSpecEdits(7n, 109n, envelope(), { sameContent: false })).toEqual([]);
  });

  it('진행 건이 없거나 · 다른 견적의 것이거나 · 지워졌으면 빈 목록', async () => {
    db.spOrderSpec.findUnique.mockResolvedValue({ status: 'deleted', specJson: { surfaceFinish: 'enig' } });
    expect(await loadSmtPcbSpecEdits(7n, 108n, envelope())).toEqual([]);
    db.spOrderSpec.findUnique.mockClear();
    // 새 견적과 어긋난 진행 건 — 고객이 새로 고른 값을 옛 사양으로 덮지 않는다.
    expect(await loadSmtPcbSpecEdits(7n, 109n, envelope())).toEqual([]);
    db.spSmtPart.findFirst.mockResolvedValue(null);
    expect(await loadSmtPcbSpecEdits(7n, 108n, envelope())).toEqual([]);
    expect(db.spOrderSpec.findUnique).not.toHaveBeenCalled();
  });
});
