-- SmartSMT 의뢰의 이행 파트(2026-12-05, docs/SMARTSMT_INTEGRATION.md §13.6).
-- 결제된 SMT 의뢰의 PCB · 메탈마스크 · 부품을 기존 트랙(PCB 협력 · 스마트 BOM)에 맡길 때의 연결 표.
--   kind  pcb | stencil | parts
--   refId pcb · stencil = sp_order_spec.id, parts = sp_bom_quote.id (FK 없는 느슨한 참조)
-- 그 스펙 · 견적은 자기 카트 줄이 없다 — 발주 게이트가 이 표를 거쳐 상위 SMT 주문의 결제를 본다.
-- 추가 전용(새 표 1개). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- CreateTable
CREATE TABLE `sp_smt_part` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `orderRefId` BIGINT NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `refId` BIGINT NOT NULL,
    `quoteRefId` BIGINT NULL,
    `createdBy` VARCHAR(60) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `sp_smt_part_kind_refId_idx`(`kind`, `refId`),
    UNIQUE INDEX `sp_smt_part_orderRefId_kind_key`(`orderRefId`, `kind`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sp_smt_part` ADD CONSTRAINT `sp_smt_part_orderRefId_fkey` FOREIGN KEY (`orderRefId`) REFERENCES `sp_smt_order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
