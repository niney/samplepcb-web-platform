-- SmartSMT 견적의 관리자 확정 — 부품 줄의 수량 · 단가 수정(2026-12-01, docs/SMARTSMT_INTEGRATION.md §9.6).
-- 견적서 판 11 부터 오는 부품 줄(PARTS.detail.lines)을 고친 값을 { 줄 번호: { qty, unitPrice } } 로 보관한다.
-- 추가 전용(NULL 허용 열 1개) — 기존 행은 NULL(고친 부품 줄 없음)로 남는다.
-- DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- AlterTable
ALTER TABLE `sp_smt_review` ADD COLUMN `partLines` JSON NULL;
