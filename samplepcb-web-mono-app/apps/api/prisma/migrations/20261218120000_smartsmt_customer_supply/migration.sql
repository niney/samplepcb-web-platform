-- SmartSMT 견적의 고객이 통째로 보내는 자재(2026-12-18, docs/SMARTSMT_INTEGRATION.md §25).
--   sp_smt_quote.metalMaskSupply   header.metal_mask_supply 그대로(TURNKEY · CUSTOMER · REUSE). 칸이 없으면 null
--   sp_smt_quote.partsCustomerAll  부품 줄이 모두 고객 제공(PARTS 블록 reason CUSTOMER_SUPPLIED)
-- 공정 목록(processes)에 메탈마스크 · 부품이 있어도 이 두 칸이 고객 제공이라 말하면 협력사 Case 를 만들지 않고 사급으로 받는다.
-- 추가 전용(null 허용 칸 · 기본값 있는 칸). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.
-- 받은 견적은 견적서(envelope)에서 채운다 — 읽을 수 없는 견적서는 건너뛴다(null · false 그대로).

-- AlterTable
ALTER TABLE `sp_smt_quote` ADD COLUMN `metalMaskSupply` VARCHAR(16) NULL,
    ADD COLUMN `partsCustomerAll` BOOLEAN NOT NULL DEFAULT false;

-- Backfill — 받는 코드(lib/smartsmt-supplied.ts smtSupplyFactsOf)와 같은 판정. 블록은 넷을 넘지 않는다(PCB · PARTS · SHIPPING).
UPDATE `sp_smt_quote`
SET `metalMaskSupply` = LEFT(JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.header.metal_mask_supply')), 16)
WHERE JSON_VALID(`envelope`) AND JSON_TYPE(JSON_EXTRACT(`envelope`, '$.header.metal_mask_supply')) = 'STRING';

UPDATE `sp_smt_quote`
SET `partsCustomerAll` = true
WHERE JSON_VALID(`envelope`) AND (
  (JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[0].block')) = 'PARTS' AND JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[0].reason')) = 'CUSTOMER_SUPPLIED')
  OR (JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[1].block')) = 'PARTS' AND JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[1].reason')) = 'CUSTOMER_SUPPLIED')
  OR (JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[2].block')) = 'PARTS' AND JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[2].reason')) = 'CUSTOMER_SUPPLIED')
  OR (JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[3].block')) = 'PARTS' AND JSON_UNQUOTE(JSON_EXTRACT(`envelope`, '$.quote.integrated.blocks[3].reason')) = 'CUSTOMER_SUPPLIED')
);
