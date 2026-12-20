-- SmartSMT 의뢰의 검사성적서(2026-12-20, docs/SMARTSMT_INTEGRATION.md §26) — 고객에게 보내기 전에 남기는 문서 두 장.
--   sp_smt_inspection  의뢰마다 PCBA 검사성적서(pcba) · BOM 자재 검사성적서(bom) 한 줄씩.
--                      input = 담당자가 넣은 값, snapshot = 발급한 문서 전체(발급본은 뒤에 주문 · 발주가 바뀌어도 그대로다).
--                      사진은 sp_file(ref_type 'sp_smt_inspection')에 둔다.
-- 추가 전용(새 표 하나). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- CreateTable
CREATE TABLE `sp_smt_inspection` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `orderRefId` BIGINT NOT NULL,
    `kind` VARCHAR(8) NOT NULL,
    `status` VARCHAR(8) NOT NULL,
    `docNo` VARCHAR(32) NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `input` JSON NOT NULL,
    `snapshot` JSON NULL,
    `issuedAt` DATETIME(3) NULL,
    `issuedBy` VARCHAR(60) NULL,
    `updatedBy` VARCHAR(60) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `sp_smt_inspection_orderRefId_kind_key`(`orderRefId`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sp_smt_inspection` ADD CONSTRAINT `sp_smt_inspection_orderRefId_fkey` FOREIGN KEY (`orderRefId`) REFERENCES `sp_smt_order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

