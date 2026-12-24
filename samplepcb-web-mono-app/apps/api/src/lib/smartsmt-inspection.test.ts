import type { FastifyBaseLogger } from 'fastify';
import { smtBomInspectionProblems, smtInspectScope, smtInspectionDocNoText, smtPcbaInspectionProblems } from '@sp/api-contract';
import type {
  AdminSmtAssemblyEventType,
  AdminSmtAssemblyType,
  AdminSmtBomInspectionBodyType,
  AdminSmtBomSheetType,
  AdminSmtPcbaInspectionBodyType,
  AdminSmtPcbaSheetType,
  AdminSmtWorkLineType,
} from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmtInspectionSource } from './smartsmt-inspection';

// SMT 검사성적서(docs §26) — 채우기 · 합치기 · 발급 점검 · 저장. DB · 주문 · 작업지시서 · 파일서버는 흉내다.
const { db, assemblyOf, linesOf, headers, recipient, board, upload, removeFile } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findUnique: vi.fn() },
    spSmtInspection: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    spFile: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(), create: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
    spPcbShipment: { findMany: vi.fn() },
  },
  assemblyOf: vi.fn(),
  linesOf: vi.fn(),
  headers: vi.fn(),
  recipient: vi.fn(),
  board: vi.fn(),
  upload: vi.fn(),
  removeFile: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: upload, deleteFromFileServer: removeFile }));
vi.mock('./g5-db', () => ({ getOrderHeadersLite: headers }));
vi.mock('./pcb-shipment', () => ({ PCB_SHIPMENT_FILE_REF: 'sp_pcb_shipment' }));
vi.mock('./smartsmt-assembly', () => ({ loadSmtAssembly: assemblyOf }));
vi.mock('./smartsmt-logistics-board', () => ({ loadSmtLogiBoard: board }));
vi.mock('./smartsmt-orders', () => ({ smtOrderTitle: (title: string | null, _files: unknown, orderId: string) => title ?? orderId }));
vi.mock('./smartsmt-parties', () => ({ readSmtRecipient: recipient }));
vi.mock('./smartsmt-work-order', () => ({ loadSmtWorkLines: linesOf }));

const {
  addSmtInspectionPhoto,
  issueSmtInspection,
  loadSmtInspectionStates,
  loadSmtInspections,
  mergeSmtBomSheet,
  mergeSmtPcbaSheet,
  reopenSmtInspection,
  saveSmtInspection,
  smtBomInspectionAuto,
  smtBomRowDefaults,
  smtInspectionBlockedText,
  smtInspectionDocNo,
  smtPcbaInspectionAuto,
  splitSmtBomInput,
  splitSmtPcbaInput,
  takeSmtInspectionFiles,
} = await import('./smartsmt-inspection');

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;
const event = (from: string, to: string, at: string): AdminSmtAssemblyEventType => ({ from, to, at, by: 'kim', note: null, forced: false }) as AdminSmtAssemblyEventType;
const HISTORY = [
  event('none', 'kitting', '2026-12-10T01:00:00.000Z'),
  event('kitting', 'assembling', '2026-12-11T01:00:00.000Z'),
  event('assembling', 'inspecting', '2026-12-12T01:00:00.000Z'),
  event('inspecting', 'done', '2026-12-13T16:00:00.000Z'), // 한국 날짜로는 14일
];
const CHECKED = { at: '2026-12-10T00:30:00.000Z', by: 'kim', note: null };
const line = (key: string, no: number | null, over: Partial<AdminSmtWorkLineType> = {}): AdminSmtWorkLineType => ({
  key, kind: 'part', no, mount: 'SMT', partNo: `P-${key}`, bomName: null, refs: ['R1', 'R2'], package: '0402', setQty: 2, needQty: 10, supply: 'turnkey',
  boughtQty: 12, leftQty: 2, vendor: '디지키', unitPrice: 1, state: 'ok', checkMount: false, basis: `P-${key}|10`, check: CHECKED, ...over,
});
const LINES = [
  line('pcb', null, { kind: 'pcb' }),
  line('l0', 1),
  line('l1', 2, { supply: 'customer', boughtQty: null, leftQty: null, state: 'customer' }),
  line('l2', 3, { boughtQty: 0, state: 'unordered', check: { ...CHECKED, note: '보유 재고 사용' } }),
  line('l3', 4, { boughtQty: 4, state: 'short', check: { ...CHECKED, note: '보유 재고 사용' } }),
  line('l4', 5, { check: null }),
];
const source = (over: Partial<SmtInspectionSource> = {}): SmtInspectionSource => ({
  odId: '2026121200000001', title: 'MAIN_BOARD', customer: '샘플전자', sets: 5, sides: 'DOUBLE', stage: 'done', history: HISTORY,
  arrivedAt: '2026-12-09T03:00:00.000Z', pcbReportAttached: false, lines: LINES, ...over,
});
const NO_RESULTS = [null, null, null, null, null];
const ALL_OK = ['ok', 'ok', 'ok', 'ok', 'ok'] as const;
const pcbaBody = (over: Partial<AdminSmtPcbaInspectionBodyType> = {}): AdminSmtPcbaInspectionBodyType => ({
  inspectedOn: '2026-12-14', customer: '샘플전자', orderNo: '2026121200000001', product: 'MAIN_BOARD', revLot: 'Rev.B / L01', shipQty: 5, inspectQty: 5,
  side: 'both', pcbReport: 'na', pcbLot: '', results: [...ALL_OK], notes: '없음', decision: 'pass', inspector: '김검사', approver: '이승인', photos: [], ...over,
});
const bomBody = (over: Partial<AdminSmtBomInspectionBodyType> = {}): AdminSmtBomInspectionBodyType => ({
  inspectedOn: '2026-12-10', customer: '샘플전자', orderNo: '2026121200000001', product: 'MAIN_BOARD', bomRev: 'A', arrivedOn: '2026-12-09',
  rows: [], results: ['ok', 'ok', 'ok', 'ok', 'na'], coc: { requested: false, total: 0, done: 0 }, notes: '보유 재고 사용 — No. 3, 4', decision: 'hold',
  inspector: '김검사', approver: '이승인', photos: [], ...over,
});

describe('자동으로 채우는 값', () => {
  it('PCBA — 검사일은 조립 검사를 마친 날(한국 날짜), 양면만 검사면을 채운다', () => {
    expect(smtPcbaInspectionAuto(source())).toEqual({
      inspectedOn: '2026-12-14', customer: '샘플전자', orderNo: '2026121200000001', product: 'MAIN_BOARD', shipQty: 5, side: 'both', pcbReport: null,
    });
    // 검사 중이면 시작한 날, 단면은 상 · 하를 몰라 비운다. 협력사가 성적서를 붙였으면 별첨.
    expect(smtPcbaInspectionAuto(source({ history: HISTORY.slice(0, 3), sides: 'SINGLE', pcbReportAttached: true, odId: null }))).toMatchObject({
      inspectedOn: '2026-12-12', side: null, pcbReport: 'attached', orderNo: '',
    });
  });

  it('BOM — 검사일은 검수를 마친 날, 입고일은 자재가 다 들어온 날, 특이사항은 작업지시서의 사유(같은 사유는 줄 번호를 잇는다)', () => {
    expect(smtBomInspectionAuto(source())).toEqual({
      inspectedOn: '2026-12-10', customer: '샘플전자', orderNo: '2026121200000001', product: 'MAIN_BOARD', arrivedOn: '2026-12-09', notes: '보유 재고 사용 — No. 3, 4',
    });
    expect(smtBomInspectionAuto(source({ history: [], arrivedAt: null, lines: LINES.slice(1, 2) }))).toMatchObject({ inspectedOn: '', arrivedOn: '', notes: '' });
  });

  it('부품 줄 — 사유 없이 확인한 산 부품만 「구매 수량 · 양호」로 채운다', () => {
    expect(LINES.slice(1).map(smtBomRowDefaults)).toEqual([
      { received: 12, status: 'ok' },
      { received: null, status: 'ok' }, // 사급 — 몇 개 왔는지 적힌 곳이 없다
      { received: null, status: null }, // 사유를 적은 줄은 담당자가 적는다
      { received: null, status: null },
      { received: null, status: null }, // 확인하지 않은 줄
    ]);
  });

  it('적을 수 있는 단계 · 성적서 번호', () => {
    expect([smtInspectionBlockedText('pcba', 'assembling'), smtInspectionBlockedText('pcba', 'inspecting'), smtInspectionBlockedText('pcba', 'done')]).toEqual(['조립 검사 단계부터 적을 수 있습니다', null, null]);
    expect([smtInspectionBlockedText('bom', 'none'), smtInspectionBlockedText('bom', 'kitting')]).toEqual(['자재 검수를 마친 뒤부터 적을 수 있습니다', null]);
    expect(smtInspectionDocNo('pcba', 602n, '2026-12-20')).toBe('QC-261220-0602');
    expect(smtInspectionDocNo('bom', 12345n, '2026-12-20')).toBe('BQ-261220-12345');
    expect([smtInspectionDocNoText({ docNo: null, revision: 0 }), smtInspectionDocNoText({ docNo: 'QC-1', revision: 0 }), smtInspectionDocNoText({ docNo: 'QC-1', revision: 2 })]).toEqual(['', 'QC-1', 'QC-1-R2']);
  });
});

describe('담당자가 적은 값만 남긴다', () => {
  it('PCBA — 자동 값 그대로인 칸은 적지 않고(null), 고친 칸만 남는다. 그 칸은 자동 값이 바뀌어도 그대로다', () => {
    const auto = smtPcbaInspectionAuto(source());
    const stored = splitSmtPcbaInput(pcbaBody({ customer: '샘플전자 연구소', shipQty: 4, photos: [{ fileId: 9, caption: '상면 #1' }] }), auto);
    expect(stored).toMatchObject({ inspectedOn: null, customer: '샘플전자 연구소', orderNo: null, product: null, shipQty: 4, side: null, pcbReport: 'na', captions: { 9: { caption: '상면 #1' } } });
    const later = smtPcbaInspectionAuto(source({ title: 'MAIN_BOARD_R2', customer: '다른 회사' }));
    const sheet = mergeSmtPcbaSheet(later, stored, [{ id: 9n, originFileName: 'top.jpg' }, { id: 10n, originFileName: 'bottom.jpg' }]);
    expect(sheet).toMatchObject({ product: 'MAIN_BOARD_R2', customer: '샘플전자 연구소', shipQty: 4, inspectQty: 5, side: 'both' });
    expect(sheet.photos).toEqual([{ fileId: 9, name: 'top.jpg', caption: '상면 #1' }, { fileId: 10, name: 'bottom.jpg', caption: '' }]);
  });

  it('BOM — 기본값 그대로인 줄과 그사이 바뀐 줄은 적지 않는다. 잔여는 실입고 − 소요다', () => {
    const auto = smtBomInspectionAuto(source());
    const stored = splitSmtBomInput(
      bomBody({
        rows: [
          { key: 'l0', basis: 'P-l0|10', received: 12, photoNo: '', status: 'ok' }, // 기본값 그대로
          { key: 'l1', basis: 'P-l1|10', received: 10, photoNo: '01', status: 'ok' },
          { key: 'l2', basis: 'P-l2|10', received: 10, photoNo: '', status: 'ok' },
          { key: 'l3', basis: 'OLD|10', received: 99, photoNo: '', status: 'bad' }, // 화면이 본 것과 다르다
          { key: 'pcb', basis: 'P-pcb|10', received: 1, photoNo: '', status: 'ok' }, // 부품 줄이 아니다
        ],
      }),
      auto,
      LINES,
    );
    expect(Object.keys(stored.rows)).toEqual(['l1', 'l2']);
    expect(stored.notes).toBeNull();
    const sheet = mergeSmtBomSheet(auto, source(), stored, [{ id: 5n, originFileName: 'reel.jpg' }]);
    expect(sheet.sets).toBe(5);
    expect(sheet.rows.map((row) => [row.no, row.supply, row.boughtQty, row.received, row.leftQty, row.status, row.photoNo])).toEqual([
      [1, 'turnkey', 12, 12, 2, 'ok', ''],
      [2, 'customer', null, 10, 0, 'ok', '01'],
      [3, 'turnkey', 0, 10, 0, 'ok', ''],
      [4, 'turnkey', 4, null, null, null, ''],
      [5, 'turnkey', 12, null, null, null, ''],
    ]);
    expect(sheet.rows[2]?.workNote).toBe('보유 재고 사용');
    expect(sheet.notes).toBe('보유 재고 사용 — No. 3, 4');
    // 품번이 바뀌면 적어 둔 값을 쓰지 않는다.
    const changed = LINES.map((entry) => (entry.key === 'l1' ? { ...entry, basis: 'NEW|10' } : entry));
    expect(mergeSmtBomSheet(auto, { lines: changed, sets: 5 }, stored, []).rows[1]).toMatchObject({ received: null, photoNo: '', status: 'ok' });
  });
});

describe('발급 전 점검', () => {
  const pcbaSheet = (over: Partial<AdminSmtPcbaSheetType> = {}): AdminSmtPcbaSheetType => ({ ...pcbaBody(), photos: [], ...over });
  const bomSheet = (over: Partial<AdminSmtBomSheetType> = {}): AdminSmtBomSheetType => ({
    ...mergeSmtBomSheet(smtBomInspectionAuto(source()), { lines: LINES.slice(1, 2), sets: 5 }, splitSmtBomInput(bomBody(), smtBomInspectionAuto(source()), LINES), [
      { id: 5n, originFileName: 'reel.jpg' },
    ]),
    bomRev: 'A',
    results: ['ok', 'ok', 'ok', 'ok', 'na'],
    decision: 'pass',
    inspector: '김검사',
    approver: '이승인',
    photos: [{ fileId: 5, name: 'reel.jpg', label: '1 / P-l0', lot: '미표기', arrival: '12-09 / 12' }],
    ...over,
  });

  it('PCBA — 다 채우면 통과하고, 빈 칸은 한 줄로 모아 말한다', () => {
    expect(smtPcbaInspectionProblems(pcbaSheet())).toEqual([]);
    expect(smtPcbaInspectionProblems(pcbaSheet({ revLot: ' ', inspectQty: null, results: NO_RESULTS, notes: '', decision: null, approver: '' }))).toEqual([
      '비어 있는 칸: Rev. / LOT · 검사 수량 · 외관검사 판정 · 특이사항(없으면 「없음」) · 종합 판정 · 승인자',
    ]);
    expect(smtInspectScope(5, 5)).toBe('all');
    expect(smtInspectScope(5, 2)).toBe('sample');
    expect(smtInspectScope(5, null)).toBeNull();
  });

  it('PCBA — 수량이 맞지 않거나, 이상 · 미검사 · 미수령인데 「적합」이면 막는다. 붙인 사진에는 설명이 있어야 한다', () => {
    expect(smtPcbaInspectionProblems(pcbaSheet({ inspectQty: 6 }))).toEqual(['검사 수량이 출고 수량보다 많습니다']);
    expect(smtPcbaInspectionProblems(pcbaSheet({ pcbReport: 'missing', results: ['ok', 'bad', 'ok', 'skipped', 'ok'] }))).toEqual([
      'PCB 성적서가 미수령이면 「적합」으로 발급할 수 없습니다',
      '이상 · 미검사 항목이 있으면 「적합」으로 발급할 수 없습니다',
    ]);
    expect(smtPcbaInspectionProblems(pcbaSheet({ results: ['na', 'na', 'na', 'na', 'na'] }))).toEqual(['「양호」인 항목이 하나도 없으면 「적합」으로 발급할 수 없습니다']);
    // 보류 · 부적합으로는 이상이 있어도 발급한다.
    expect(smtPcbaInspectionProblems(pcbaSheet({ decision: 'hold', results: ['ok', 'bad', 'ok', 'ok', 'ok'] }))).toEqual([]);
    expect(smtPcbaInspectionProblems(pcbaSheet({ photos: [{ fileId: 1, name: 'a.jpg', caption: '' }] }))).toEqual(['붙인 사진의 설명(촬영면 / 보드 번호 또는 부위)을 적어 주세요']);
  });

  it('BOM — 줄마다 실입고 · 확인이 있어야 하고, 부족 · 보류가 있으면 「적합」이 아니다', () => {
    expect(smtBomInspectionProblems(bomSheet())).toEqual([]);
    const rows = mergeSmtBomSheet(smtBomInspectionAuto(source()), source(), splitSmtBomInput(bomBody({ rows: [{ key: 'l1', basis: 'P-l1|10', received: 8, photoNo: '03', status: 'hold' }] }), smtBomInspectionAuto(source()), LINES), []).rows;
    expect(smtBomInspectionProblems(bomSheet({ rows }))).toEqual([
      '실입고 · 확인을 적지 않은 줄이 있습니다 (No. 3, 4, 5)',
      '부족하거나 보류 · 이상인 줄이 있으면 「적합」으로 발급할 수 없습니다 (No. 2)',
      '없는 사진 번호를 적은 줄이 있습니다 (No. 2)',
    ]);
  });

  it('BOM — 입고사진 · CoC · 「해당없음」을 고를 수 없는 항목', () => {
    expect(smtBomInspectionProblems(bomSheet({ photos: [], results: ['na', 'ok', 'ok', 'ok', 'ok'], bomRev: '', coc: { requested: true, total: 0, done: 2 } }))).toEqual([
      '비어 있는 칸: BOM Rev. · 자재 검사 판정',
      '입고사진을 한 장 이상 붙여 주세요',
      'CoC 요청 건수를 적어 주세요',
      'CoC 대조 완료 건수가 요청 건수보다 많습니다',
    ]);
    expect(smtBomInspectionProblems(bomSheet({ photos: [{ fileId: 5, name: 'reel.jpg', label: '1', lot: '', arrival: '12-09' }] }))).toEqual([
      '입고사진마다 No. / P/N · LOT / Date Code · 입고일 / 수량을 적어 주세요(LOT 가 없으면 「미표기」)',
    ]);
  });
});

describe('저장 · 발급 · 다시 열기', () => {
  const assembly = (over: Partial<AdminSmtAssemblyType> = {}): AdminSmtAssemblyType =>
    ({ assembled: true, blockReason: null, odId: '2026121200000001', stage: 'done', history: HISTORY, ...over }) as AdminSmtAssemblyType;
  const row = (over: Record<string, unknown> = {}) => ({
    id: 31n, orderRefId: 7n, kind: 'pcba', status: 'draft', docNo: null, revision: 0, input: {}, snapshot: null, issuedAt: null, issuedBy: null,
    updatedBy: 'admin', createdAt: new Date('2026-12-14T00:00:00Z'), updatedAt: new Date('2026-12-14T01:00:00Z'), ...over,
  });
  const upserted = () => db.spSmtInspection.upsert.mock.calls[0]?.[0] as { create: Record<string, unknown>; update: Record<string, unknown> };

  beforeEach(() => {
    vi.clearAllMocks();
    db.spSmtOrder.findUnique.mockResolvedValue({ id: 7n, orderId: 'O-1', title: 'MAIN_BOARD', ownerMbId: 'hong', parts: [{ kind: 'pcb', refId: 21n }], latestQuote: { files: null } });
    db.spSmtInspection.findMany.mockResolvedValue([]);
    db.spSmtInspection.findUnique.mockResolvedValue(null);
    db.spSmtInspection.upsert.mockImplementation(({ create }: { create: Record<string, unknown> }) => Promise.resolve({ docNo: create.docNo ?? 'QC-OLD', revision: 0 }));
    db.spSmtInspection.updateMany.mockResolvedValue({ count: 1 });
    db.spSmtInspection.create.mockResolvedValue(row());
    db.spFile.findMany.mockResolvedValue([]);
    db.spFile.count.mockResolvedValue(0);
    db.spPcbShipment.findMany.mockResolvedValue([]);
    assemblyOf.mockResolvedValue(assembly());
    linesOf.mockResolvedValue({ sheet: { sets: 5, sides: 'DOUBLE' }, lines: LINES });
    headers.mockResolvedValue(new Map([['2026121200000001', { customerName: '홍길동' }]]));
    recipient.mockResolvedValue({ companyName: '샘플전자', name: '홍길동' });
    board.mockResolvedValue([{ rows: [{ state: 'received', legs: [{ receivedAt: '2026-12-09T03:00:00.000Z' }], record: null }] }]);
    upload.mockResolvedValue([{ uploadFileName: 'u.jpg', pathToken: 'token' }]);
  });

  it('두 장을 채워서 준다 — 회사 이름이 없으면 주문자, 협력사가 붙인 성적서가 있으면 별첨', async () => {
    db.spPcbShipment.findMany.mockResolvedValue([{ id: 3n }]);
    db.spFile.count.mockResolvedValue(1);
    const view = await loadSmtInspections(7n, log);
    expect(view).toMatchObject({ orderRowId: 7, orderId: 'O-1' });
    expect(view?.pcba.meta).toMatchObject({ status: 'none', docNo: null, writable: true, blockedText: null });
    expect(view?.pcba.sheet).toMatchObject({ inspectedOn: '2026-12-14', customer: '샘플전자', orderNo: '2026121200000001', product: 'MAIN_BOARD', shipQty: 5, side: 'both', pcbReport: 'attached', inspectQty: null });
    expect(view?.bom.sheet).toMatchObject({ arrivedOn: '2026-12-09', sets: 5, notes: '보유 재고 사용 — No. 3, 4' });
    expect(view?.bom.sheet.rows).toHaveLength(5);
    expect(db.spFile.count).toHaveBeenCalledWith({ where: { refType: 'sp_pcb_shipment', refId: { in: [3n] }, fileType: 'test_report' } });

    recipient.mockResolvedValue({ companyName: null, name: '' });
    expect((await loadSmtInspections(7n, log))?.pcba.sheet.customer).toBe('홍길동');
  });

  it('결제 전 · 취소 · 조립을 시키지 않은 의뢰에는 없다', async () => {
    for (const view of [null, assembly({ assembled: false }), assembly({ blockReason: 'NOT_PAID' }), assembly({ blockReason: 'ORDER_CLOSED' })]) {
      assemblyOf.mockResolvedValue(view);
      expect(await loadSmtInspections(7n, log)).toBeNull();
      expect(await saveSmtInspection(7n, { kind: 'pcba', body: pcbaBody() }, 'admin', log)).toEqual({ ok: false, error: 'NOT_AVAILABLE' });
    }
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect(await saveSmtInspection(7n, { kind: 'pcba', body: pcbaBody() }, 'admin', log)).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(db.spSmtInspection.upsert).not.toHaveBeenCalled();
  });

  it('임시 저장 — 고친 칸만 적는다. 아직 그 단계가 아니면 적지 않고, 배송한 뒤에는 적을 수 있다', async () => {
    expect((await saveSmtInspection(7n, { kind: 'pcba', body: pcbaBody({ customer: '샘플전자 연구소', notes: '' }) }, 'admin', log)).ok).toBe(true);
    expect(upserted().create).toMatchObject({ orderRefId: 7n, kind: 'pcba', status: 'draft', updatedBy: 'admin', input: { customer: '샘플전자 연구소', product: null, shipQty: null, notes: '' } });
    expect(upserted().update).not.toHaveProperty('status');

    assemblyOf.mockResolvedValue(assembly({ stage: 'assembling' }));
    expect(await saveSmtInspection(7n, { kind: 'pcba', body: pcbaBody() }, 'admin', log)).toEqual({ ok: false, error: 'NOT_READY', message: '조립 검사 단계부터 적을 수 있습니다' });
    expect((await saveSmtInspection(7n, { kind: 'bom', body: bomBody() }, 'admin', log)).ok).toBe(true);
    assemblyOf.mockResolvedValue(assembly({ blockReason: 'ORDER_SHIPPED' }));
    expect((await saveSmtInspection(7n, { kind: 'pcba', body: pcbaBody() }, 'admin', log)).ok).toBe(true);
  });

  it('발급 — 점검에 걸리면 까닭을 줄마다 돌려주고 적지 않는다', async () => {
    const refused = await issueSmtInspection(7n, { kind: 'pcba', body: pcbaBody({ revLot: '', inspectQty: 9 }) }, 'admin', log);
    expect(refused).toEqual({ ok: false, error: 'INVALID', message: '비어 있는 칸: Rev. / LOT\n검사 수량이 출고 수량보다 많습니다' });
    expect(db.spSmtInspection.upsert).not.toHaveBeenCalled();
  });

  it('발급 — 번호를 붙이고 그때의 문서를 박제한다. 다시 발급하면 번호는 그대로, 개정 차수가 오른다', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-20T03:00:00Z') });
    try {
      expect((await issueSmtInspection(7n, { kind: 'pcba', body: pcbaBody() }, 'admin', log)).ok).toBe(true);
      const first = upserted();
      expect(first.create).toMatchObject({ status: 'issued', docNo: 'QC-261220-0007', issuedBy: 'admin', snapshot: { customer: '샘플전자', decision: 'pass', inspectQty: 5, photos: [] } });
      expect(first.update).toMatchObject({ docNo: 'QC-261220-0007' });
      expect(first.update).not.toHaveProperty('revision');

      db.spSmtInspection.upsert.mockClear();
      db.spSmtInspection.findUnique.mockResolvedValue(row({ status: 'draft', docNo: 'QC-261214-0007', issuedAt: new Date('2026-12-14T01:00:00Z') }));
      expect((await issueSmtInspection(7n, { kind: 'pcba', body: pcbaBody({ decision: 'hold' }) }, 'kim', log)).ok).toBe(true);
      expect(upserted().update).toMatchObject({ revision: { increment: 1 }, status: 'issued', issuedBy: 'kim' });
      expect(upserted().update).not.toHaveProperty('docNo');
    } finally {
      vi.useRealTimers();
    }
  });

  it('발급본은 박제를 읽고, 고치려면 다시 연다', async () => {
    const snapshot = { ...pcbaBody({ customer: '발급 때의 이름' }), photos: [] };
    db.spSmtInspection.findMany.mockResolvedValue([row({ status: 'issued', docNo: 'QC-261214-0007', revision: 1, snapshot, issuedAt: new Date('2026-12-14T01:00:00Z'), issuedBy: 'kim' })]);
    const view = await loadSmtInspections(7n, log);
    expect(view?.pcba.meta).toMatchObject({ status: 'issued', docNo: 'QC-261214-0007', revision: 1, issuedBy: 'kim' });
    expect(view?.pcba.sheet.customer).toBe('발급 때의 이름');

    db.spSmtInspection.findUnique.mockResolvedValue(row({ status: 'issued' }));
    expect(await saveSmtInspection(7n, { kind: 'pcba', body: pcbaBody() }, 'admin', log)).toEqual({ ok: false, error: 'ISSUED' });
    expect(await issueSmtInspection(7n, { kind: 'pcba', body: pcbaBody() }, 'admin', log)).toEqual({ ok: false, error: 'ISSUED' });
    expect((await reopenSmtInspection(7n, 'pcba', 'admin', log)).ok).toBe(true);
    expect(db.spSmtInspection.updateMany).toHaveBeenCalledWith({ where: { orderRefId: 7n, kind: 'pcba', status: 'issued' }, data: { status: 'draft', updatedBy: 'admin' } });
    db.spSmtInspection.updateMany.mockResolvedValue({ count: 0 });
    expect(await reopenSmtInspection(7n, 'pcba', 'admin', log)).toEqual({ ok: false, error: 'NOT_ISSUED' });
  });

  it('사진 — 그림 파일만, 장수 한도까지. 처음 붙이면 빈 초안이 생긴다', async () => {
    const photo = { buffer: Buffer.from('x'), filename: 'top.jpg', mimetype: 'image/jpeg' };
    expect(await addSmtInspectionPhoto(7n, 'pcba', { ...photo, mimetype: 'application/pdf' }, 'admin', log)).toEqual({ ok: false, error: 'BAD_FILE' });
    expect(await addSmtInspectionPhoto(7n, 'pcba', { ...photo, buffer: Buffer.alloc(0) }, 'admin', log)).toEqual({ ok: false, error: 'BAD_FILE' });
    expect((await addSmtInspectionPhoto(7n, 'pcba', photo, 'admin', log)).ok).toBe(true);
    expect(db.spSmtInspection.create).toHaveBeenCalledWith({ data: { orderRefId: 7n, kind: 'pcba', status: 'draft', input: {}, updatedBy: 'admin' } });
    expect(db.spFile.create).toHaveBeenCalledWith({ data: expect.objectContaining({ refType: 'sp_smt_inspection', refId: 31n, originFileName: 'top.jpg', fileType: 'photo', uploadedBy: 'ADMIN' }) as unknown });

    db.spFile.count.mockResolvedValue(2);
    expect(await addSmtInspectionPhoto(7n, 'pcba', photo, 'admin', log)).toEqual({ ok: false, error: 'PHOTO_LIMIT' });
    db.spSmtInspection.findUnique.mockResolvedValue(row({ status: 'issued' }));
    expect(await addSmtInspectionPhoto(7n, 'pcba', photo, 'admin', log)).toEqual({ ok: false, error: 'ISSUED' });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('목록에 붙이는 상태 — 마지막으로 발급한 판정과, 부품 줄이 있는 의뢰인지를 함께 준다', async () => {
    db.spSmtInspection.findMany.mockResolvedValue([
      { orderRefId: 7n, kind: 'pcba', status: 'issued', snapshot: { decision: 'pass' } },
      // 고치려고 다시 연 성적서 — 다시 발급하기 전까지는 지난 판정이 남는다.
      { orderRefId: 7n, kind: 'bom', status: 'draft', snapshot: { decision: 'hold' } },
      { orderRefId: 8n, kind: 'bom', status: 'issued', snapshot: { decision: 'fail' } },
    ]);
    linesOf.mockImplementation((id: bigint) => Promise.resolve({ lines: id === 9n ? LINES.slice(0, 1) : LINES }));
    const states = await loadSmtInspectionStates([7n, 8n, 9n]);
    expect([states.get(7n), states.get(8n), states.get(9n)]).toEqual([
      { pcba: 'issued', bom: 'draft', pcbaDecision: 'pass', bomDecision: 'hold', bomApplicable: true },
      { pcba: 'none', bom: 'issued', pcbaDecision: null, bomDecision: 'fail', bomApplicable: true },
      { pcba: 'none', bom: 'none', pcbaDecision: null, bomDecision: null, bomApplicable: false },
    ]);
    // 발급한 BOM 성적서가 있으면 견적서를 읽지 않는다.
    expect(linesOf.mock.calls.map(([id]) => id as bigint)).toEqual([7n, 9n]);
    expect((await loadSmtInspectionStates([])).size).toBe(0);
  });

  it('부품 줄이 없는 의뢰 — BOM 성적서는 해당 없음이고 적을 수 없다. PCBA 는 그대로 적는다', async () => {
    linesOf.mockResolvedValue({ sheet: { sets: 5, sides: 'DOUBLE' }, lines: LINES.slice(0, 1) });
    const view = await loadSmtInspections(7n, log);
    expect(view?.bom.meta).toMatchObject({ status: 'none', applicable: false, writable: false, blockedText: '견적서에 부품 줄이 없어 적을 것이 없습니다' });
    expect(view?.pcba.meta).toMatchObject({ applicable: true, writable: true });
    expect(await saveSmtInspection(7n, { kind: 'bom', body: bomBody() }, 'admin', log)).toEqual({ ok: false, error: 'NOT_READY', message: '견적서에 부품 줄이 없어 적을 것이 없습니다' });
    // 이미 발급한 것이 있으면 그 문서는 그대로 본다.
    db.spSmtInspection.findMany.mockResolvedValue([row({ kind: 'bom', status: 'issued', docNo: 'BQ-1' })]);
    expect((await loadSmtInspections(7n, log))?.bom.meta).toMatchObject({ status: 'issued', applicable: true });
  });

  it('「실장 여부 확인」 줄 — 적는 동안 알리려고 싣는다. 이 칸이 없던 때의 발급본도 박제를 그대로 읽는다', async () => {
    const doubtful = LINES.map((entry) => (entry.key === 'l1' ? { ...entry, checkMount: true } : entry));
    linesOf.mockResolvedValue({ sheet: { sets: 5, sides: 'DOUBLE' }, lines: doubtful });
    const rows = (await loadSmtInspections(7n, log))?.bom.sheet.rows ?? [];
    expect(rows.map((entry) => entry.checkMount)).toEqual([false, true, false, false, false]);
    const old = rows.map(({ checkMount: _checkMount, ...rest }) => ({ ...rest, partNo: '발급 때의 품번' }));
    const sheet = { ...bomBody(), sets: 5, rows: old, photos: [] };
    db.spSmtInspection.findMany.mockResolvedValue([row({ kind: 'bom', status: 'issued', docNo: 'BQ-1', snapshot: sheet })]);
    expect((await loadSmtInspections(7n, log))?.bom.sheet.rows[1]).toMatchObject({ partNo: '발급 때의 품번', checkMount: false });
  });

  it('의뢰를 지울 때 — 성적서 사진 행을 지우고 파일서버에서 지울 것을 준다. 성적서가 없으면 아무것도 하지 않는다', async () => {
    const tx = db as unknown as Parameters<typeof takeSmtInspectionFiles>[0];
    db.spSmtInspection.findMany.mockResolvedValue([]);
    db.spFile.findMany.mockClear();
    expect(await takeSmtInspectionFiles(tx, 7n)).toEqual([]);
    expect(db.spFile.findMany).not.toHaveBeenCalled();

    db.spSmtInspection.findMany.mockResolvedValue([{ id: 3n }, { id: 4n }]);
    db.spFile.findMany.mockResolvedValue([{ pathToken: 'tok-a' }]);
    expect(await takeSmtInspectionFiles(tx, 7n)).toEqual(['tok-a']);
    const where = { refType: 'sp_smt_inspection', refId: { in: [3n, 4n] } };
    expect(db.spFile.findMany).toHaveBeenCalledWith({ where, select: { pathToken: true } });
    expect(db.spFile.deleteMany).toHaveBeenCalledWith({ where });
  });
});
