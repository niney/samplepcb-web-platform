-- SmartSMT 의뢰의 사급 자재 입고(2026-12-05, docs/SMARTSMT_INTEGRATION.md §13.13).
-- 고객이 보내는 PCB · 메탈마스크 · 부품이 samplepcb 에 들어왔는가를 담당자가 적는다 — 조립 시작 게이트가 함께 본다.
--   sp_smt_supplied          덧붙이기만 한다. 종류(kind)마다 마지막 줄이 지금 상태다
--     action  received 입고 확인 · waived 받지 않음(사유) · undone 되돌림(다시 입고 대기)
--   sp_smt_quote.suppliedPartLines  PARTS 블록의 사급 줄 수(detail.customer_line_count). null = 아직 뽑지 않음(옛 견적 — 읽을 때 채운다)
-- 추가 전용(새 표 하나 · null 허용 칸 하나). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- AlterTable
ALTER TABLE `sp_smt_quote` ADD COLUMN `suppliedPartLines` INTEGER NULL;

-- CreateTable
CREATE TABLE `sp_smt_supplied` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `orderRefId` BIGINT NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `action` VARCHAR(16) NOT NULL,
    `note` TEXT NULL,
    `actor` VARCHAR(60) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `sp_smt_supplied_orderRefId_id_idx`(`orderRefId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sp_smt_supplied` ADD CONSTRAINT `sp_smt_supplied_orderRefId_fkey` FOREIGN KEY (`orderRefId`) REFERENCES `sp_smt_order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
