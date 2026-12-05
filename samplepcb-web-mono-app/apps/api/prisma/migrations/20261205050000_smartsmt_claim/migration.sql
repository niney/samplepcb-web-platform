-- SmartSMT 의뢰의 클레임 · A/S(2026-12-05, docs/SMARTSMT_INTEGRATION.md §13.14).
-- 고객에게 배송한 뒤의 접수 → 검토 → 종결(재작업 · 환불 협의 · 안내) 또는 처리 불가. PCB 클레임(sp_pcb_claim)과 같은 틀이다.
--   sp_smt_claim        activeKey 'smt:{orderRefId}' UNIQUE — 의뢰마다 열린 클레임 1건(종결하면 null)
--     status        open 접수됨 · reviewing 검토 중 · resolved 처리 완료 · rejected 처리 불가
--     reworkStatus  waiting_return 회수 대기 · returned 회수 입고 · reworking 재작업 중 · shipped 재발송 (재작업으로 종결한 건만)
--   sp_smt_claim_event  덧붙이기만 하는 기록(상태 전이 · 재작업 진행)
-- 추가 전용(새 표 둘). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- CreateTable
CREATE TABLE `sp_smt_claim` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `orderRefId` BIGINT NOT NULL,
    `mbId` VARCHAR(60) NOT NULL,
    `odId` VARCHAR(64) NOT NULL,
    `ctId` INTEGER NOT NULL,
    `activeKey` VARCHAR(96) NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'open',
    `kind` VARCHAR(24) NOT NULL,
    `description` TEXT NOT NULL,
    `orderedQty` INTEGER NOT NULL,
    `affectedQty` INTEGER NOT NULL,
    `requestedRemedy` VARCHAR(24) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 1,
    `createdByRole` VARCHAR(12) NOT NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `adminMbId` VARCHAR(191) NULL,
    `adminResponse` TEXT NULL,
    `faultType` VARCHAR(24) NULL,
    `resolutionKind` VARCHAR(24) NULL,
    `chargeAmount` INTEGER NULL,
    `refundAmount` INTEGER NULL,
    `reworkStatus` VARCHAR(16) NULL,
    `submittedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reviewStartedAt` DATETIME(3) NULL,
    `closedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `sp_smt_claim_activeKey_key`(`activeKey`),
    INDEX `sp_smt_claim_orderRefId_submittedAt_idx`(`orderRefId`, `submittedAt`),
    INDEX `sp_smt_claim_mbId_submittedAt_idx`(`mbId`, `submittedAt`),
    INDEX `sp_smt_claim_status_submittedAt_idx`(`status`, `submittedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sp_smt_claim_event` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `claimId` BIGINT NOT NULL,
    `action` VARCHAR(24) NOT NULL,
    `actorRole` VARCHAR(12) NOT NULL,
    `actorMbId` VARCHAR(191) NOT NULL,
    `fromStatus` VARCHAR(16) NULL,
    `toStatus` VARCHAR(16) NOT NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `sp_smt_claim_event_claimId_createdAt_idx`(`claimId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sp_smt_claim` ADD CONSTRAINT `sp_smt_claim_orderRefId_fkey` FOREIGN KEY (`orderRefId`) REFERENCES `sp_smt_order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sp_smt_claim_event` ADD CONSTRAINT `sp_smt_claim_event_claimId_fkey` FOREIGN KEY (`claimId`) REFERENCES `sp_smt_claim`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

