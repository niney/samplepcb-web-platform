-- SmartSMT 의뢰의 고객 확인 요청(2026-12-05, docs/SMARTSMT_INTEGRATION.md §13.9).
-- 한 회차형: 담당자가 확인할 것을 적어 보내고 → 고객이 주문내역에서 회신하고 → 담당자가 확인을 마친다.
--   topic   assembly 조립 · parts 부품(스마트 BOM 의 「결제 후 부품 확인」 대신 — 추가 결제가 없다)
--   status  requested 회신 대기 · answered 회신 옴 · closed 확인 완료 · canceled 요청 취소
--   items   [{ question, answer }] — answer 는 회신 전 null
-- 추가 전용(새 표 하나). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- CreateTable
CREATE TABLE `sp_smt_eq` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `orderRefId` BIGINT NOT NULL,
    `topic` VARCHAR(16) NOT NULL,
    `status` VARCHAR(16) NOT NULL,
    `message` TEXT NULL,
    `items` JSON NOT NULL,
    `requestedBy` VARCHAR(60) NOT NULL,
    `requestedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `answeredBy` VARCHAR(60) NULL,
    `answeredAt` DATETIME(3) NULL,
    `closedBy` VARCHAR(60) NULL,
    `closedAt` DATETIME(3) NULL,
    `closeNote` TEXT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `sp_smt_eq_orderRefId_idx`(`orderRefId`),
    INDEX `sp_smt_eq_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sp_smt_eq` ADD CONSTRAINT `sp_smt_eq_orderRefId_fkey` FOREIGN KEY (`orderRefId`) REFERENCES `sp_smt_order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
