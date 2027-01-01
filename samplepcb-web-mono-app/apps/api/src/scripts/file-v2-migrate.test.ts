import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteFromFileServer, downloadFromFileServer, uploadToFileServerV2 } from '../lib/file-server';
import { moveFile, purposeOfV1, readLedger, type StoredFile } from './file-v2-migrate';

vi.mock('../lib/file-server', () => ({ deleteFromFileServer: vi.fn(), downloadFromFileServer: vi.fn(), uploadToFileServerV2: vi.fn() }));

const v1 = (relative: string): string => Buffer.from(encodeURIComponent(relative)).toString('base64');
const updateMany = vi.fn();
const tx = { spFile: { updateMany } };
const prisma = { $transaction: (work: (client: typeof tx) => unknown) => work(tx) } as unknown as PrismaClient;
const file: StoredFile = { token: v1('pcb_eq/2026/1231//그림_1.png'), purpose: 'pcb_eq', name: '그림.png', size: 2, fileIds: [1n, 2n], documents: [] };
let dir: string;

beforeEach(() => {
  vi.clearAllMocks();
  dir = mkdtempSync(path.join(tmpdir(), 'ledger-'));
  vi.mocked(downloadFromFileServer).mockResolvedValue({ buffer: Buffer.from('hi'), contentType: 'image/png' });
  vi.mocked(uploadToFileServerV2).mockResolvedValue({ uploadFileName: 'id', originFileName: '그림.png', pathToken: 'v2:id', size: 2 });
  updateMany.mockResolvedValue({ count: 2 });
});
afterEach(() => {
  rmSync(dir, { recursive: true });
});

describe('파일서버 v1 → v2 이전', () => {
  it('저장 경로의 첫 마디로 용도를 안다 — 모르는 용도와 깨진 값은 건너뛴다', () => {
    expect(purposeOfV1(file.token)).toBe('pcb_eq');
    expect(purposeOfV1(v1('openMarket/2024/0101//a.png'))).toBeNull();
    expect(purposeOfV1(Buffer.from('%E0%A4%A').toString('base64'))).toBeNull();
  });

  it('값을 함께 쓰는 행을 모두 바꾸고, 대조표는 DB 보다 먼저 적는다', async () => {
    const ledgerFile = path.join(dir, 'ledger.jsonl');
    updateMany.mockImplementation(() => {
      expect(readFileSync(ledgerFile, 'utf8')).toContain('v2:id');
      return Promise.resolve({ count: 2 });
    });
    expect(await moveFile(prisma, file, new Map(), ledgerFile)).toBe('moved');
    expect(updateMany).toHaveBeenCalledWith({ where: { id: { in: [1n, 2n] }, pathToken: file.token }, data: { pathToken: 'v2:id' } });
  });

  it('대조표에 있으면 다시 올리지 않는다', async () => {
    const ledgerFile = path.join(dir, 'ledger.jsonl');
    writeFileSync(ledgerFile, `${JSON.stringify({ v1: file.token, v2: 'v2:before', sha256: 'x' })}\n`);
    expect(await moveFile(prisma, file, readLedger(ledgerFile), ledgerFile)).toBe('moved');
    expect(uploadToFileServerV2).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { pathToken: 'v2:before' } }));
  });

  it('그사이 지워진 파일이면 v2 사본도 지운다', async () => {
    updateMany.mockResolvedValue({ count: 0 });
    expect(await moveFile(prisma, file, new Map(), path.join(dir, 'ledger.jsonl'))).toBe('gone');
    expect(deleteFromFileServer).toHaveBeenCalledWith('v2:id');
  });

  it('v1 에 파일이 없으면 DB 를 건드리지 않는다', async () => {
    vi.mocked(downloadFromFileServer).mockResolvedValue(null);
    expect(await moveFile(prisma, file, new Map(), path.join(dir, 'ledger.jsonl'))).toBe('missing');
    expect(updateMany).not.toHaveBeenCalled();
  });
});
