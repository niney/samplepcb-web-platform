-- SmartSMT 의뢰의 작업지시서 확인(2026-12-17, docs/SMARTSMT_INTEGRATION.md §23.6) — 「생산·납품」의 자재 검수.
--   sp_smt_work_check           작업지시서의 줄(PCB · 메탈마스크 · 실장 부품)마다 한 확인. 지금 확인된 줄만 있다(풀면 지운다).
--                               모든 줄을 확인해야 키팅으로 넘어간다. 모자라거나 발주하지 않은 줄은 사유(note)를 적는다
--   sp_smt_order.workPlannedOn  작업예정일(YYYY-MM-DD). 정하지 않았으면 null
-- 추가 전용(새 표 하나 · null 허용 칸 하나). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- AlterTable
ALTER TABLE `sp_smt_order` ADD COLUMN `workPlannedOn` VARCHAR(10) NULL;

-- CreateTable
CREATE TABLE `sp_smt_work_check` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `orderRefId` BIGINT NOT NULL,
    `quoteRefId` BIGINT NOT NULL,
    `lineKey` VARCHAR(16) NOT NULL,
    `partNo` VARCHAR(191) NOT NULL,
    `needQty` INTEGER NOT NULL,
    `note` VARCHAR(500) NULL,
    `actor` VARCHAR(60) NOT NULL,
    `checkedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `sp_smt_work_check_orderRefId_lineKey_key`(`orderRefId`, `lineKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sp_smt_work_check` ADD CONSTRAINT `sp_smt_work_check_orderRefId_fkey` FOREIGN KEY (`orderRefId`) REFERENCES `sp_smt_order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
