-- SmartSMT 확정 견적서의 저장본(2026-12-23, docs/SMARTSMT_INTEGRATION.md §28) — 확정할 때 고객에게 내준 견적서 전체.
--   confirmedEnvelope  확정이 살아 있는 동안 이 값을 그대로 내준다. 결제한 뒤 PCB 사양 · 부품을 바꿔도 고객이 결제한 견적서는 그대로다.
--                      확정이 풀리면 비운다. 비어 있으면(이 칸이 생기기 전의 확정) 전처럼 읽을 때 만든다.
-- 추가 전용(열 하나). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것과 같다.

-- AlterTable
ALTER TABLE `sp_smt_review` ADD COLUMN `confirmedEnvelope` MEDIUMTEXT NULL;
