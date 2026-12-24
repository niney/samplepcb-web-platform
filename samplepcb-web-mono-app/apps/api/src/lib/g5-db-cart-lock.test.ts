import { beforeEach, describe, expect, it, vi } from 'vitest';

// 카트 줄 잠그기(docs/SMARTSMT_INTEGRATION.md §29.9) — 영카트의 결제와 겹치지 않게. DB 연결은 흉내다(진짜 잠금이 결제를 기다리게 하는 것은 문서의 실측).
const { connection, sql } = vi.hoisted(() => {
  const calls: string[] = [];
  return {
    sql: calls,
    connection: { beginTransaction: vi.fn(), query: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() },
  };
});
const getConnection = vi.hoisted(() => vi.fn());
vi.mock('mysql2/promise', () => ({ createPool: () => ({ getConnection }) }));
process.env.G5_DATABASE_URL = 'mysql://test';
const { deleteCartRowIfUnordered, withCartRowLock } = await import('./g5-db');

let status: string | null = '쇼핑';
/** 줄의 od_id — 앞에서부터 하나씩 읽힌다(주문되면 주문 번호로 바뀐다). 마지막 값은 그대로 남는다. */
let buckets: string[] = ['cart-1'];
let deleted = 1;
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
    if (text.startsWith('SELECT od_id')) {
      sql.push('od_id 읽기');
      const bucket = buckets.length > 1 ? buckets.shift() : buckets[0];
      return Promise.resolve([status === null ? [] : [{ od_id: bucket }]]);
    }
    if (text.startsWith('SELECT')) {
      sql.push(`잠금 ${String(values[0])}`);
      return Promise.resolve([values[0] === buckets[0] ? [{ ct_id: 499, ct_status: '쇼핑' }, { ct_id: 501, ct_status: status }] : []]);
    }
    sql.push(text.trim().split(/\s+/).slice(0, 3).join(' '));
    return Promise.resolve([{ affectedRows: deleted }]);
  });
});

describe('카트 줄 하나를 잠그고 일하기', () => {
  it.each([
    ['쇼핑', 'cart'],
    ['주문', 'ordered'],
    ['입금', 'ordered'],
    ['취소', 'canceled'],
    ['삭제', 'canceled'],
  ] as const)('잠근 뒤에 읽은 상태를 준다 — %s → %s', async (now, state) => {
    status = now;
    expect(await withCartRowLock(501, (cart) => Promise.resolve(cart.state))).toBe(state);
    // 영카트의 주문 문장과 같은 길(od_id 색인)로 잠근다 — 줄 번호로 먼저 잠그면 서로 기다린다.
    expect(connection.query).toHaveBeenCalledWith(expect.stringMatching(/FORCE INDEX \(od_id\) WHERE od_id = \? FOR UPDATE$/), ['cart-1']);
    expect(sql).toEqual(['od_id 읽기', 'beginTransaction', '잠금 cart-1', 'commit']);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it('읽고 잠그는 사이 주문됐으면(od_id 가 바뀐다) 새 번호로 다시 잠근다 — 지워진 줄은 none, 계속 바뀌면 포기한다', async () => {
    buckets = ['cart-1', 'order-9'];
    status = '입금';
    expect(await withCartRowLock(501, (cart) => Promise.resolve(cart.state))).toBe('ordered');
    expect(sql).toEqual(['od_id 읽기', 'beginTransaction', '잠금 cart-1', 'rollback', 'od_id 읽기', 'beginTransaction', '잠금 order-9', 'commit']);
    status = null;
    sql.length = 0;
    expect(await withCartRowLock(501, (cart) => Promise.resolve(cart.state))).toBe('none');
    expect(sql).toEqual(['od_id 읽기']);
    status = '쇼핑';
    buckets = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    await expect(withCartRowLock(501, (cart) => Promise.resolve(cart.state))).rejects.toThrow('잠그지 못했습니다');
    expect(connection.release).toHaveBeenCalledTimes(3);
  });

  it('담긴 줄은 잠근 그 연결에서 옵션과 함께 지운다 — 상품 · 옵션이 다르거나 주문됐으면(0행) 옵션도 두고 false', async () => {
    expect(await withCartRowLock(501, (cart) => cart.remove('sp-smt-assy', 'smt-7'))).toBe(true);
    expect(connection.query).toHaveBeenCalledWith(expect.stringContaining("ct_status = '쇼핑'"), [501, 'sp-smt-assy', 'smt-7']);
    expect(sql.slice(3)).toEqual(['SAVEPOINT cart_row', 'DELETE FROM g5_shop_cart', 'DELETE FROM g5_shop_item_option', 'commit']);
    deleted = 0;
    sql.length = 0;
    expect(await withCartRowLock(501, (cart) => cart.remove('sp-smt-assy', 'smt-7'))).toBe(false);
    expect(sql.slice(3)).toEqual(['SAVEPOINT cart_row', 'DELETE FROM g5_shop_cart', 'commit']);
    sql.length = 0;
    await withCartRowLock(501, async (cart) => {
      await cart.remove('sp-smt-assy', 'smt-7');
      await cart.restore();
    });
    expect(sql.slice(-2)).toEqual(['ROLLBACK TO SAVEPOINT', 'commit']);
  });

  it('담아 둔 줄 빼기(deleteCartRowIfUnordered)도 같은 길로 잠근 뒤 지운다 — 줄이 없으면 false', async () => {
    expect(await deleteCartRowIfUnordered(501, 'sp-smt-assy', 'smt-7')).toBe(true);
    expect(sql).toEqual(['od_id 읽기', 'beginTransaction', '잠금 cart-1', 'SAVEPOINT cart_row', 'DELETE FROM g5_shop_cart', 'DELETE FROM g5_shop_item_option', 'commit']);
    status = null;
    expect(await deleteCartRowIfUnordered(501, 'sp-smt-assy', 'smt-7')).toBe(false);
  });

  it('교착으로 밀려나면 다시 한다 — 잠그다가는 그 자리에서, 지우다가는 처음부터. 다른 오류는 그대로 던진다', async () => {
    const usual = connection.query.getMockImplementation() as (text: string, values?: unknown[]) => Promise<unknown>;
    const failOnce = (starts: string, errno: number): void => {
      let left = 1;
      connection.query.mockImplementation((text: string, values?: unknown[]) => {
        if (!text.startsWith(starts) || left === 0) return usual(text, values);
        left -= 1;
        return Promise.reject(Object.assign(new Error('db'), { errno }));
      });
    };
    const work = vi.fn(() => Promise.resolve('done'));
    failOnce('SELECT ct_id', 1213);
    expect(await withCartRowLock(501, work)).toBe('done');
    expect(work).toHaveBeenCalledTimes(1);
    expect(sql).toEqual(['od_id 읽기', 'beginTransaction', 'rollback', 'od_id 읽기', 'beginTransaction', '잠금 cart-1', 'commit']);
    failOnce('DELETE FROM g5_shop_cart', 1213);
    expect(await deleteCartRowIfUnordered(501, 'sp-smt-assy', 'smt-7')).toBe(true);
    failOnce('DELETE FROM g5_shop_cart', 1205);
    await expect(deleteCartRowIfUnordered(501, 'sp-smt-assy', 'smt-7')).rejects.toThrow('db');
    failOnce('SELECT ct_id', 1205);
    await expect(withCartRowLock(501, work)).rejects.toThrow('db');
  });

  it('일하다 실패하면 되돌리고 연결을 놓는다 · 담은 적이 없으면 연결을 쓰지 않는다', async () => {
    await expect(withCartRowLock(501, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(sql.at(-1)).toBe('rollback');
    expect(connection.release).toHaveBeenCalledTimes(1);
    getConnection.mockClear();
    expect(await withCartRowLock(null, async (cart) => [cart.state, await cart.remove('a', 'b')])).toEqual(['none', false]);
    expect(getConnection).not.toHaveBeenCalled();
  });
});
