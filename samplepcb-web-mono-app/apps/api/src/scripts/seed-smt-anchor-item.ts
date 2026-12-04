// SmartSMT 의뢰 주문 앵커 상품 시드 — 확정한 SMT 의뢰의 카트행이 참조하는 단일 상품 sp-smt-assy 를
// g5_shop_item 에 1회 등록한다(존재하면 건너뜀). 멱등 키 = it_id 존재. docs/SMARTSMT_INTEGRATION.md §13.
// 실행: pnpm --filter api run smartsmt:seed-anchor
// ⚠ 자체 mysql2 풀 + end() — g5-db 전역 풀은 스크립트가 닫을 수 없어 프로세스 잔류(마켓 시드 관례).
// ⚠ it_price=0(코어 before_check_cart_price 통과) · it_sc_type=1(무료배송 명시 — 확정 합계에 배송 블록이 이미 들어 있어
//   주문서에서 배송비가 또 붙으면 안 된다) · ca_id='10'(노출 억제) · it_notax=0(과세).
import { createPool } from 'mysql2/promise';
import { SMT_ANCHOR_IT_ID } from '../lib/g5-db';

const url = process.env.G5_DATABASE_URL;
if (url === undefined || url === '') {
  throw new Error('G5_DATABASE_URL 이 필요합니다 (apps/api/.env)');
}
const pool = createPool({ uri: url.split('?')[0] ?? url, connectionLimit: 2 });

const [found] = await pool.query('SELECT it_id FROM g5_shop_item WHERE it_id = ?', [SMT_ANCHOR_IT_ID]);
if (Array.isArray(found) && found.length > 0) {
  console.log(`skip (exists): ${SMT_ANCHOR_IT_ID}`);
} else {
  await pool.query(
    `INSERT INTO g5_shop_item
       (it_id, ca_id, it_name, it_price, it_use, it_soldout, it_stock_qty,
        it_sc_type, it_sc_price, it_sc_minimum, it_sc_qty, it_notax, it_time, it_update_time)
     VALUES (?, '10', 'SMT 조립 주문', 0, 1, 0, 9999999,
             1, 0, 0, 0, 0, NOW(), NOW())`,
    [SMT_ANCHOR_IT_ID],
  );
  console.log(`seeded: ${SMT_ANCHOR_IT_ID} (SMT 조립 주문)`);
}

await pool.end();
