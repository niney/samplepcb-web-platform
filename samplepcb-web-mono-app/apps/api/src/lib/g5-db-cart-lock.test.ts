import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { G5Conn } from './g5-db';

// 카트 줄 잠그기 · 장바구니 맡기(docs/SMARTSMT_INTEGRATION.md §29.9 · §29.10) — 영카트의 결제와 겹치지 않게. DB 연결은 흉내다(진짜 잠금이 결제를
// 기다리게 하는 것 · 이름 잠금이 PHP 와 겹치지 않는 것은 e2e smt-checkout 과 문서의 실측).
const { sql, connection, pools } = vi.hoisted(() => ({
  sql: [] as string[],
  connection: { beginTransaction: vi.fn(), query: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn(), destroy: vi.fn() },
  pools: [] as number[],
}));
const getConnection = vi.hoisted(() => vi.fn());
vi.mock('mysql2/promise', () => ({
  createPool: (options: { connectionLimit: number }) => {
    pools.push(options.connectionLimit);
    return { getConnection };
  },
}));
process.env.G5_DATABASE_URL = 'mysql://test';
const { deleteCartRowIfUnordered, g5ConnOfTx, holdCarts, isDbDeadlock, lockCartRow } = await import('./g5-db');

let status: string | null = '쇼핑';
/** 줄의 od_id — 앞에서부터 하나씩 읽힌다(주문되면 주문 번호로 바뀐다). 마지막 값은 그대로 남는다. */
let buckets: string[] = ['cart-1'];
let deleted = 1;
/** 읽기 문장의 답 — 카트에는 이 줄(501)과 같은 장바구니의 다른 줄(499)이 있다. */
const answer = (text: string, values: readonly unknown[]): unknown[] => {
  if (text.startsWith('SELECT CAST(od_id')) {
    sql.push('od_id 읽기');
    const bucket = buckets.length > 1 ? buckets.shift() : buckets[0];
    return status === null ? [] : [{ bucket }];
  }
  sql.push(`잠금 ${String(values[0])}`);
  return values[0] === buckets[0] ? [{ ct_id: 499, ct_status: '쇼핑' }, { ct_id: 501, ct_status: status }] : [];
};
const conn: G5Conn = {
  rows: <T>(text: string, values: readonly unknown[]) => Promise.resolve(answer(text, values) as T[]),
  run: vi.fn(),
  insert: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  sql.length = 0;
  status = '쇼핑';
  buckets = ['cart-1'];
  deleted = 1;
  getConnection.mockResolvedValue(connection);
  for (const name of ['beginTransaction', 'commit', 'rollback'] as const) {
    connection[name].mockImplementation(() => {
      sql.push(name);
      return Promise.resolve();
    });
  }
  connection.query.mockImplementation((text: string, values: unknown[] = []) => {
    if (text.startsWith('SELECT')) return Promise.resolve([answer(text, values)]);
    sql.push(text.startsWith('SET') ? 'READ COMMITTED' : text.trim().split(/\s+/).slice(0, 3).join(' '));
    return Promise.resolve([{ affectedRows: deleted }]);
  });
});

describe('카트 줄 하나를 잠그기', () => {
  it.each([
    ['쇼핑', 'cart'],
    ['주문', 'ordered'],
    ['입금', 'ordered'],
    ['취소', 'canceled'],
    ['삭제', 'canceled'],
  ] as const)('잠근 뒤에 읽은 상태와 장바구니(주문) 번호를 준다 — %s → %s', async (now, state) => {
    status = now;
    const rows = vi.spyOn(conn, 'rows');
    expect(await lockCartRow(conn, 501)).toEqual({ state, bucket: 'cart-1' });
    // 영카트의 주문 문장과 같은 길(od_id 색인)로 잠근다 — 줄 번호로 먼저 잠그면 서로 기다린다.
    expect(rows).toHaveBeenLastCalledWith(expect.stringMatching(/FORCE INDEX \(od_id\) WHERE od_id = \? FOR UPDATE$/), ['cart-1']);
    rows.mockRestore();
  });

  it('읽고 잠그는 사이 주문됐으면(od_id 가 바뀐다) 새 번호로 다시 잠근다 — 지워진 줄은 null, 계속 바뀌면 포기한다', async () => {
    buckets = ['cart-1', 'order-9'];
    status = '입금';
    expect(await lockCartRow(conn, 501)).toEqual({ state: 'ordered', bucket: 'order-9' });
    expect(sql).toEqual(['od_id 읽기', '잠금 cart-1', 'od_id 읽기', '잠금 order-9']);
    status = null;
    expect(await lockCartRow(conn, 501)).toBeNull();
    status = '쇼핑';
    buckets = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    await expect(lockCartRow(conn, 501)).rejects.toThrow('잠그지 못했습니다');
  });

  it('Prisma 트랜잭션의 연결 — 값은 따로 묶어 보내고, 넣은 줄의 번호는 같은 연결에서 읽는다', async () => {
    const tx = { $queryRawUnsafe: vi.fn().mockResolvedValue([{ id: 77n }]), $executeRawUnsafe: vi.fn().mockResolvedValue(3) };
    const own = g5ConnOfTx(tx);
    expect(await own.rows('SELECT ?', [1])).toEqual([{ id: 77n }]);
    expect(await own.run('UPDATE x SET y = ? WHERE z = ?', ['a', 2])).toBe(3);
    expect(tx.$executeRawUnsafe).toHaveBeenLastCalledWith('UPDATE x SET y = ? WHERE z = ?', 'a', 2);
    expect(await own.insert('INSERT INTO x VALUES (?)', [5])).toBe(77);
    expect(tx.$queryRawUnsafe).toHaveBeenLastCalledWith('SELECT LAST_INSERT_ID() AS id');
  });

  it('교착 오류를 알아본다 — mysql2 의 번호, Prisma 의 모델 · 직접 쓴 문장', () => {
    expect([{ errno: 1213 }, { code: 'P2034' }, { code: 'P2010', meta: { code: '1213' } }].every(isDbDeadlock)).toBe(true);
    expect([{ errno: 1205 }, { code: 'P2002' }, { code: 'P2010', meta: { code: '1064' } }, new Error('Deadlock'), null, undefined].some(isDbDeadlock)).toBe(false);
  });
});

describe('담아 둔 줄 빼기(deleteCartRowIfUnordered)', () => {
  const steps = ['READ COMMITTED', 'beginTransaction', 'od_id 읽기', '잠금 cart-1', 'DELETE FROM g5_shop_cart', 'DELETE FROM g5_shop_item_option', 'commit'];

  it('잠근 뒤 옵션과 함께 지운다 — 상품 · 옵션이 다르거나 주문됐으면(0행) 옵션도 두고 false, 줄이 없어도 false', async () => {
    expect(await deleteCartRowIfUnordered(501, 'sp-bom-parts', 'bom-7')).toBe(true);
    expect(sql).toEqual(steps);
    expect(connection.query).toHaveBeenCalledWith(expect.stringContaining("ct_status = '쇼핑'"), [501, 'sp-bom-parts', 'bom-7']);
    deleted = 0;
    sql.length = 0;
    expect(await deleteCartRowIfUnordered(501, 'sp-bom-parts', 'bom-7')).toBe(false);
    expect(sql).toEqual([...steps.slice(0, 5), 'commit']);
    status = null;
    expect(await deleteCartRowIfUnordered(501, 'sp-bom-parts', 'bom-7')).toBe(false);
    expect(connection.release).toHaveBeenCalledTimes(3);
  });

  it('교착으로 밀려나면 되돌리고 처음부터 다시 한다(세 번까지) — 다른 오류는 그대로 던진다', async () => {
    const usual = connection.query.getMockImplementation() as (text: string, values?: unknown[]) => Promise<unknown>;
    const fail = (times: number, errno: number): void => {
      let left = times;
      connection.query.mockImplementation((text: string, values?: unknown[]) => {
        if (!text.startsWith('DELETE FROM g5_shop_cart') || left === 0) return usual(text, values);
        left -= 1;
        return Promise.reject(Object.assign(new Error('db'), { errno }));
      });
    };
    fail(2, 1213);
    expect(await deleteCartRowIfUnordered(501, 'sp-bom-parts', 'bom-7')).toBe(true);
    expect(sql).toEqual([...steps.slice(0, 4), 'rollback', ...steps.slice(0, 4), 'rollback', ...steps]);
    fail(3, 1213);
    await expect(deleteCartRowIfUnordered(501, 'sp-bom-parts', 'bom-7')).rejects.toThrow('db');
    fail(1, 1205);
    await expect(deleteCartRowIfUnordered(501, 'sp-bom-parts', 'bom-7')).rejects.toThrow('db');
    expect(connection.release).toHaveBeenCalledTimes(7);
  });
});

describe('장바구니 맡기(holdCarts)', () => {
  /** 이름 잠금 흉내 — held(이름): 1 잡음 · 0 기다리다 못 잡음. release: 놓기의 결과. */
  const lock = (held: (name: string) => number | null, release: () => Promise<unknown> = () => Promise.resolve([[]])): void => {
    connection.query.mockImplementation((text: string, values: unknown[]) => {
      sql.push(`${text.includes('GET_LOCK') ? '맡기' : '놓기'} ${values.map(String).join(' ')}`);
      return text.includes('GET_LOCK') ? Promise.resolve([[{ held: held(String(values[0])) }]]) : release();
    });
  };
  const work = (): Promise<string> => {
    sql.push('일');
    return Promise.resolve('됨');
  };

  it('PHP 와 같은 이름을 쥐고 일한 뒤 놓는다 — 다른 g5 함수와 다른 풀을 쓴다', async () => {
    lock(() => 1);
    expect(await holdCarts(['2026122512345678'], 3, work)).toEqual({ held: true, value: '됨' });
    expect(sql).toEqual(['맡기 sp-order:2026122512345678 3', '일', '놓기 sp-order:2026122512345678']);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).not.toHaveBeenCalled();
    expect(pools).toContain(8);
  });

  it('여러 장바구니는 연결 하나에서 번호순으로 맡는다 — 겹쳐도 서로 기다리지 않게(§29.11). 같은 것은 한 번만', async () => {
    lock(() => 1);
    expect(await holdCarts(['20261', '20260', '20261'], 3, work)).toEqual({ held: true, value: '됨' });
    expect(sql).toEqual(['맡기 sp-order:20260 3', '맡기 sp-order:20261 3', '일', '놓기 sp-order:20260', '놓기 sp-order:20261']);
    expect(getConnection).toHaveBeenCalledTimes(1);
    // 하나라도 못 맡으면 맡은 것을 놓고 일하지 않는다.
    lock((name) => (name.endsWith('20261') ? 0 : 1));
    sql.length = 0;
    expect(await holdCarts(['20261', '20260'], 3, work)).toEqual({ held: false });
    expect(sql).toEqual(['맡기 sp-order:20260 3', '맡기 sp-order:20261 3', '놓기 sp-order:20260']);
    expect(connection.release).toHaveBeenCalledTimes(2);
  });

  it('기다려도 맡지 못하면 일하지 않는다 · 일하다 실패해도 놓는다', async () => {
    for (const held of [0, null]) {
      lock(() => held);
      sql.length = 0;
      expect(await holdCarts(['1'], 3, work)).toEqual({ held: false });
      expect(sql).toEqual(['맡기 sp-order:1 3']);
    }
    lock(() => 1);
    sql.length = 0;
    await expect(holdCarts(['1'], 3, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(sql).toEqual(['맡기 sp-order:1 3', '놓기 sp-order:1']);
    expect(connection.release).toHaveBeenCalledTimes(3);
  });

  it('연결을 얻는 것도 그 시간까지만 기다린다 — 늦게 온 연결은 쓰지 않고 돌려준다(§29.11)', async () => {
    vi.useFakeTimers();
    try {
      lock(() => 1);
      const box: { give: (value: typeof connection) => void } = { give: () => undefined };
      getConnection.mockReturnValueOnce(new Promise((resolve) => { box.give = resolve; }));
      const waiting = holdCarts(['1'], 3, work);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await waiting).toEqual({ held: false });
      expect(sql).toEqual([]);
      box.give(connection);
      await vi.advanceTimersByTimeAsync(0);
      expect(connection.release).toHaveBeenCalledTimes(1);

      // 연결을 기다린 만큼 이름을 기다리는 시간이 준다.
      getConnection.mockReturnValueOnce(new Promise((resolve) => { setTimeout(() => { resolve(connection); }, 2_000); }));
      const late = holdCarts(['1'], 3, work);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(await late).toEqual({ held: true, value: '됨' });
      expect(sql[0]).toBe('맡기 sp-order:1 1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('놓지 못한 연결은 돌려주지 않고 끊는다 — 그 장바구니가 계속 잠겨 있지 않게', async () => {
    lock(() => 1, () => Promise.reject(new Error('closed')));
    expect(await holdCarts(['1'], 3, work)).toEqual({ held: true, value: '됨' });
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection.release).not.toHaveBeenCalled();
  });
});
