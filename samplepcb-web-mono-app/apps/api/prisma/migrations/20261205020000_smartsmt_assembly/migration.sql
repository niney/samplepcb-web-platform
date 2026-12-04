-- SmartSMT 의뢰의 SMT 조립 단계(2026-12-05, docs/SMARTSMT_INTEGRATION.md §13.7).
-- SMT 조립은 samplepcb 가 직접 한다 — 협력 트랙이 없어 단계를 의뢰에 직접 적는다.
--   assemblyStatus   null 시작 전(자재 대기) · assembling 조립 중 · inspecting 검사 중 · done 조립 완료(출하 대기)
--   assemblyHistory  [{from,to,at,by,note,forced}] — 누가 언제 올리고 내렸는가
-- 추가 전용(null 허용 칸 2개). DDL 은 `prisma migrate diff`(스키마 대 스키마, DB 무접속)가 낸 것을 그대로 옮겼다.

-- AlterTable
ALTER TABLE `sp_smt_order` ADD COLUMN `assemblyHistory` JSON NULL,
    ADD COLUMN `assemblyStatus` VARCHAR(16) NULL;
