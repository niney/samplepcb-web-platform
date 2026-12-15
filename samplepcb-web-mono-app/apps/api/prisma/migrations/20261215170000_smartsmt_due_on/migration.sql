-- SmartSMT 견적의 고객 희망 납기(2026-12-15, docs/SMARTSMT_INTEGRATION.md §15) — SMT 견적관리 목록의 「희망 납기」.
--   sp_smt_quote.dueOn  견적서 header.due_date 의 날짜(YYYY-MM-DD). 지정하지 않았으면 null
-- 추가 전용(null 허용 칸 하나). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.
-- 이미 받은 견적은 보관해 둔 견적서에서 채운다 — 날짜로 읽히지 않으면 비워 둔다.

-- AlterTable
ALTER TABLE `sp_smt_quote` ADD COLUMN `dueOn` VARCHAR(10) NULL;

-- Backfill
UPDATE `sp_smt_quote`
SET `dueOn` = LEFT(JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.header.due_date')), 10)
WHERE JSON_VALID(`envelope`)
  AND JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.header.due_date')) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}';
