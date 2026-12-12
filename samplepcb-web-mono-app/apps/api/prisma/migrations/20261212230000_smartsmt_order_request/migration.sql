-- SmartSMT 의뢰의 고객 주문 요청(2026-12-12, docs/SMARTSMT_INTEGRATION.md §14.3).
-- 고객이 SmartSMT 화면에서 담당자 확정 견적을 보고 "이대로 주문"을 누르면 SmartSMT 서버가 알려 온다
-- (POST /api/smartsmt/orders/:orderId/order-request). 결제는 지금처럼 견적관리에서 한다 — 여기에는 "확인했다"는 기록만 남긴다.
--   orderRequestedAt           받은 시각
--   orderRequestedQuoteId      요청한 견적(sp_smt_quote.id) — FK 없는 느슨한 참조
--   orderRequestedConfirmedAt  고객이 본 확정의 시각(sp_smt_review.confirmedAt) — 그 뒤 확정이 바뀌면 지난 요청으로 읽는다
--   orderRequestedBy           확인한 회원 아이디
-- 추가형(널 허용 열 넷) — 기존 행은 그대로다.

-- AlterTable
ALTER TABLE `sp_smt_order` ADD COLUMN `orderRequestedAt` DATETIME(3) NULL,
    ADD COLUMN `orderRequestedBy` VARCHAR(60) NULL,
    ADD COLUMN `orderRequestedConfirmedAt` DATETIME(3) NULL,
    ADD COLUMN `orderRequestedQuoteId` BIGINT NULL;
