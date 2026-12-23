import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { databaseTarget, pruneDatabaseSnapshots, restoreDatabaseSnapshot } from './db-snapshot';

describe('DB 원복 대상 보호', () => {
  it('MySQL 시스템 DB와 SQL 식별자가 아닌 이름을 거부한다', () => {
    for (const name of ['mysql', 'information_schema', 'performance_schema', 'sys', 'samplepcb%60%3Bdrop']) expect(() => databaseTarget(`mysql://user:pass@localhost/${name}`)).toThrow();
  });
  it('확인한 DB 이름이 다르면 파일 접근·DB 연결 전에 거부한다', async () => {
    await expect(restoreDatabaseSnapshot('not-a-backup', 'other', databaseTarget('mysql://user:pass@localhost/samplepcb'))).rejects.toThrow('--confirm-database samplepcb');
  });
  it('잘못된 URL 오류에 비밀번호를 포함하지 않는다', () => {
    expect(() => databaseTarget('private-password-not-a-url')).toThrow('DATABASE_URL 형식이 올바르지 않습니다');
  });
});

describe('오래된 자동 백업 정리', () => {
  let root = '';
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'samplepcb-prune-test-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  const name = (day: number, label = 'before-deploy'): string => `2026-12-${String(day).padStart(2, '0')}T01-02-03-004Z-${label}-0a1b2c`;
  async function add(folder: string, options: { database?: string; bytes?: number; extra?: string } = {}): Promise<string> {
    const path = join(root, folder);
    await mkdir(path);
    await writeFile(join(path, 'database.sql.gz'), 'dump');
    await writeFile(join(path, 'backup-error.log'), '');
    await writeFile(join(path, 'manifest.json'), JSON.stringify({ format: 1, createdAt: '2026-12-01T00:00:00Z', label: 'x', database: options.database ?? 'samplepcb', host: 'localhost', port: 3306, serverVersion: '10.6', codeRef: null, archive: 'database.sql.gz', bytes: options.bytes ?? 4, sha256: 'a'.repeat(64), tables: [] }));
    if (options.extra) await writeFile(join(path, options.extra), 'keep');
    return path;
  }
  const left = async (): Promise<string[]> => (await readdir(root)).sort();

  it('배포·마이그레이션 백업을 합쳐 최근 10개만 남긴다', async () => {
    let latest = '';
    for (let day = 1; day <= 13; day += 1) latest = await add(name(day, day % 2 ? 'before-deploy' : 'before-migration'));
    expect((await pruneDatabaseSnapshots({ database: 'samplepcb', latest })).sort()).toEqual([name(1), name(2, 'before-migration'), name(3)]);
    expect(await left()).toHaveLength(10);
  });
  it('10개 이하면 아무것도 지우지 않는다', async () => {
    let latest = '';
    for (let day = 1; day <= 10; day += 1) latest = await add(name(day));
    expect(await pruneDatabaseSnapshots({ database: 'samplepcb', latest })).toEqual([]);
    expect(await left()).toHaveLength(10);
  });
  it('다른 이름·다른 DB·온전하지 않은 것·사람이 손댄 폴더는 남기고 개수에도 세지 않는다', async () => {
    const kept = [name(1, 'before-legacy-reset'), name(2, 'before-restore'), name(3, 'manual'), name(4), name(5), name(6), name(7), name(8), 'before-deploy-note'];
    await add(name(1, 'before-legacy-reset')); await add(name(2, 'before-restore')); await add(name(3, 'manual'));
    await add(name(4), { database: 'other' }); await add(name(5), { bytes: 999 }); await add(name(6), { extra: 'memo.txt' });
    await mkdir(join(root, name(7))); await writeFile(join(root, name(7), 'database.sql.gz.partial'), 'x');
    await mkdir(join(root, name(8))); await writeFile(join(root, 'before-deploy-note'), 'file');
    await add(name(9)); await add(name(10)); const latest = await add(name(11));
    expect(await pruneDatabaseSnapshots({ database: 'samplepcb', latest, keep: 2 })).toEqual([name(9)]);
    expect(await left()).toEqual([...kept, name(10), name(11)].sort());
  });
  it('링크로 걸린 폴더는 따라가 지우지 않는다', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'samplepcb-prune-outside-'));
    try {
      await writeFile(join(outside, 'database.sql.gz'), 'dump');
      await symlink(outside, join(root, name(1)), 'junction');
      await add(name(2)); const latest = await add(name(3));
      expect(await pruneDatabaseSnapshots({ database: 'samplepcb', latest, keep: 1 })).toEqual([name(2)]);
      expect(await readdir(outside)).toEqual(['database.sql.gz']);
      expect(await left()).toEqual([name(1), name(3)]);
    } finally { await rm(outside, { recursive: true, force: true }); }
  });
  it('방금 만든 백업이 남길 목록에 없으면 지우지 않는다', async () => {
    for (let day = 1; day <= 4; day += 1) await add(name(day));
    expect(await pruneDatabaseSnapshots({ database: 'samplepcb', latest: join(root, name(9)), keep: 1 })).toEqual([]);
    expect(await pruneDatabaseSnapshots({ database: 'samplepcb', latest: join(root, name(1)), keep: 1 })).toEqual([]);
    expect(await left()).toHaveLength(4);
  });
  it('남길 개수가 0이면 거부한다', async () => {
    await expect(pruneDatabaseSnapshots({ database: 'samplepcb', latest: await add(name(1)), keep: 0 })).rejects.toThrow('1 이상');
  });
});
