-- SmartSMT 의뢰의 영카트 주문 전환(2026-12-04, docs/SMARTSMT_INTEGRATION.md §13).
-- 확정한 의뢰 하나를 카트 1행으로 담아 주문 · 결제한다(부품 BOM 견적의 sp_bom_quote.ctId 와 같은 관례).
--   sp_smt_order.ctId            g5_shop_cart 의 줄 번호 — 주문 · 결제 상태는 저장하지 않고 이 줄로 조인해 읽는다.
--   sp_smt_order.orderedQuoteId  카트에 담은 견적(sp_smt_quote.id) — 그 견적의 확정 금액이 주문 금액이다.
-- 추가 전용(NULL 허용 열 2개 + 색인 1개) — 기존 행은 NULL(주문 안 함)로 남는다.
-- DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- AlterTable
ALTER TABLE `sp_smt_order` ADD COLUMN `ctId` INTEGER NULL,
    ADD COLUMN `orderedQuoteId` BIGINT NULL;

-- CreateIndex
CREATE INDEX `sp_smt_order_ctId_idx` ON `sp_smt_order`(`ctId`);
