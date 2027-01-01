-- 회원가입(개인·기업) 화면이 받는 칸 — 추가만(기존 행은 NULL)
ALTER TABLE `sp_member_profile`
    ADD COLUMN `bizCountry` VARCHAR(100) NULL,
    ADD COLUMN `companyPhone` VARCHAR(50) NULL,
    ADD COLUMN `managerDept` VARCHAR(255) NULL,
    ADD COLUMN `homepage` VARCHAR(255) NULL,
    ADD COLUMN `bankAccount` VARCHAR(255) NULL,
    ADD COLUMN `nameEnFirst` VARCHAR(100) NULL,
    ADD COLUMN `nameEnLast` VARCHAR(100) NULL,
    ADD COLUMN `bizLicenseFile` JSON NULL,
    ADD COLUMN `bankbookFile` JSON NULL;
