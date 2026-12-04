import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmartsmtFileCheck } from './smartsmt';

// 가져온 견적에 동봉 파일 붙이기(docs §13.10) — 해시로만 대조한다. 파일서버와 DB 는 흉내다.
const { db, upload, remove } = vi.hoisted(() => ({
  db: {
    spSmtQuote: { findUnique: vi.fn(), update: vi.fn() },
    spFile: { create: vi.fn() },
    $transaction: vi.fn(),
  },
  upload: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./file-server', () => ({ uploadToFileServer: upload, deleteFromFileServer: remove }));
vi.mock('./smartsmt', () => ({
  SMARTSMT_FILE_REF_TYPE: 'sp_smt_quote',
  SMARTSMT_FILE_SERVICE_TYPE: 'smt',
  smartsmtFileTypeOf: (part: string): string => (part === 'gerber_archive' ? 'gerber' : part),
}));

const { attachSmartsmtFiles, planSmartsmtAttach, readSmartsmtFileChecks } = await import('./smartsmt-attach');

const sha = (text: string): string => createHash('sha256').update(Buffer.from(text)).digest('hex');
const input = (filename: string, text: string) => ({ filename, mimetype: 'application/octet-stream', buffer: Buffer.from(text) });
const check = (part: string, text: string, state: SmartsmtFileCheck['check'] = 'missing'): SmartsmtFileCheck => ({
  part, name: `${part}.bin`, bytes: Buffer.from(text).length, sha256: sha(text), check: state,
});
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never;

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation((run: (tx: typeof db) => Promise<void>) => run(db));
  remove.mockResolvedValue(undefined);
  upload.mockImplementation((files: { filename: string; buffer: Buffer }[]) =>
    Promise.resolve(
      files.map((file) => ({ uploadFileName: `stored-${file.filename}`, originFileName: file.filename, pathToken: `token-${file.filename}`, size: file.buffer.length })),
    ),
  );
});

describe('붙일 것 고르기', () => {
  it('없는 파트마다 해시가 같은 파일 — 이름은 보지 않는다', () => {
    const plan = planSmartsmtAttach(
      [check('gerber_archive', 'G'), check('bom', 'B'), check('cpl', 'C')],
      [input('이름이-다른-거버.zip', 'G'), input('cpl.csv', 'C'), input('엉뚱한.txt', 'X')],
    );
    expect(plan.picks.map((pick) => [pick.check.part, pick.input.filename])).toEqual([
      ['gerber_archive', '이름이-다른-거버.zip'],
      ['cpl', 'cpl.csv'],
    ]);
    expect(plan).toMatchObject({ already: [], missing: ['bom'], unmatched: ['엉뚱한.txt'] });
  });

  it('이미 있는 파트는 건드리지 않고, 같은 파일을 또 줘도 "맞지 않는 파일"로 치지 않는다', () => {
    const plan = planSmartsmtAttach([check('gerber_archive', 'G', 'match'), check('bom', 'B')], [input('g.zip', 'G'), input('b.xlsx', 'B')]);
    expect(plan.picks.map((pick) => pick.check.part)).toEqual(['bom']);
    expect(plan).toMatchObject({ already: ['gerber_archive'], missing: [], unmatched: [] });
  });

  it('해시가 없는 목록 항목에는 붙이지 않는다', () => {
    const plan = planSmartsmtAttach([{ part: 'bom', name: 'b.xlsx', bytes: 1, sha256: null, check: 'missing' }], [input('b.xlsx', 'B')]);
    expect(plan).toMatchObject({ picks: [], missing: ['bom'], unmatched: ['b.xlsx'] });
  });

  it('보관한 목록의 어긋난 항목은 버린다', () => {
    expect(readSmartsmtFileChecks([{ part: 'bom', name: 'b', bytes: 1, sha256: 'x', check: 'missing' }, { part: 3 }, 'x', null] as never)).toEqual([
      { part: 'bom', name: 'b', bytes: 1, sha256: 'x', check: 'missing' },
    ]);
    expect(readSmartsmtFileChecks(null)).toEqual([]);
  });
});

describe('붙이기', () => {
  it('파일서버에 올리고 파일 행을 만들고 대조 결과를 match 로 바꾼다 — 이름은 견적서의 것', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 558n, orderId: 'O-1', files: [check('gerber_archive', 'G'), check('bom', 'B')] });
    const result = await attachSmartsmtFiles(558n, [input('다른이름.zip', 'G')], 'attach-script-very-long-actor-name', log);
    expect(result).toEqual({ ok: true, attached: [{ part: 'gerber_archive', name: 'gerber_archive.bin' }], already: [], missing: ['bom'], unmatched: [] });
    expect(upload).toHaveBeenCalledWith([expect.objectContaining({ filename: 'gerber_archive.bin' })], 'smt');
    expect(db.spFile.create.mock.calls[0]?.[0]).toMatchObject({
      data: { refType: 'sp_smt_quote', refId: 558n, slot: 'gerber_archive', fileType: 'gerber', pathToken: 'token-gerber_archive.bin', uploadedBy: 'attach-script-very-l' },
    });
    expect(db.spSmtQuote.update.mock.calls[0]?.[0]).toMatchObject({
      where: { id: 558n },
      data: { files: [{ part: 'gerber_archive', check: 'match' }, { part: 'bom', check: 'missing' }] },
    });
  });

  it('맞는 파일이 없으면 아무것도 올리지 않는다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 558n, orderId: 'O-1', files: [check('gerber_archive', 'G')] });
    expect(await attachSmartsmtFiles(558n, [input('x.zip', 'X')], 'a', log)).toEqual({ ok: true, attached: [], already: [], missing: ['gerber_archive'], unmatched: ['x.zip'] });
    expect(upload).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('견적이 없으면 NOT_FOUND · 파일서버가 실패하면 올린 것을 되돌린다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValueOnce(null);
    expect(await attachSmartsmtFiles(1n, [], 'a', log)).toEqual({ ok: false, error: 'NOT_FOUND' });

    db.spSmtQuote.findUnique.mockResolvedValue({ id: 558n, orderId: 'O-1', files: [check('gerber_archive', 'G'), check('bom', 'B')] });
    upload.mockResolvedValueOnce([{ uploadFileName: 'u', originFileName: 'o', pathToken: 'first', size: 1 }]).mockRejectedValueOnce(new Error('down'));
    expect(await attachSmartsmtFiles(558n, [input('g', 'G'), input('b', 'B')], 'a', log)).toEqual({ ok: false, error: 'FILE_STORE_FAILED' });
    expect(remove).toHaveBeenCalledWith('first');
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('DB 저장이 실패하면 올린 파일을 되돌리고 던진다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 558n, orderId: 'O-1', files: [check('gerber_archive', 'G')] });
    db.$transaction.mockRejectedValue(new Error('db'));
    await expect(attachSmartsmtFiles(558n, [input('g', 'G')], 'a', log)).rejects.toThrow('db');
    expect(remove).toHaveBeenCalledWith('token-gerber_archive.bin');
  });
});
