# 레거시 DB 마이그레이션 — samplepcb_php → 신규 플랫폼 DB

> 레거시(그누보드5/영카트, `D:\work\workspace_other\samplepcb_php` · 운영 www.samplepcb.co.kr)의
> 실데이터를 신규 플랫폼 DB(`samplepcb`)로 변환 이관하는 sp-node 기능의 절차·설계·실증 기록.
> 작성 2026-07-07 · **P1(2020 덤프)·P2(운영 풀 덤프 20260702)·P3(로컬 실 DB 컷오버) 전부 verify 그린** +
> 서비스 레벨(admin API·PHP 페이지) 실동작 검증 완료(§6-B). **파일(거버·첨부·회원이미지)은 전면 미이관 결정(2026-08-05, §2.4)** — 개방 항목 없음. 컷오버 준비 완료.
> 구현: `samplepcb-web-mono-app/apps/api/src/scripts/migrate/` · 계획 원본: 플랜 cuddly-wiggling-perlis(승인 2026-07-06)
> **2026-09-16 관리자 정책 변경**: `admin`도 레거시 정본으로 이관한다. 최초 이관에서는 기존 설치 admin을 갱신하고 프로필·포인트를 이관하며, 증분에서도 기본 보호하지 않는다. `kpeter`와 `MIGRATE_PROTECTED_MB_IDS` 추가 계정 보호는 유지한다. 운영 재이관은 [운영 DB 초기화·재이관 절차](legacy-production-reimport.md)를 따른다.
>
> **덤프 소재**: `D:\work\workspace_other\samplepcb_dump\` — `hyoh9150-20201221.dump.zip`(2020-12-21 백업),
> `hyoh9150-20260702.dump`(운영 풀 덤프, 666MB → 로컬 `samplepcb_legacy_full` 임포트),
> `samplepcb-backup-before-cutover-20260707.sql`(컷오버 직전 로컬 samplepcb 백업 — 복구용). 리포에는 덤프 미포함.

## 1. 두 모델의 차이 (변환의 이유)

| | 레거시 | 신규 |
|---|---|---|
| 거버 주문 | 제출마다 **g5_shop_item 생성**(운영 38,767건) — EAV `it_N`/`it_N_subj`에 사양, 실수량은 `it_stock_qty`, 주문자 정보까지 상품에 | 템플릿 상품 4종 앵커(`sp-pcb-std` 등) + **사양·파일은 `sp_order_spec`/`sp_quote`/`sp_file`(Prisma)** + cart 스냅샷 |
| cart 라인 | `ct_qty=1` 고정, `ct_price`=**공급가 총액**, item과 1:1 | `ct_qty=1`, `ct_price=0` + **`io_price`=부가세 포함 총액**, 옵션행(`io_id=quoteId`) 실등록 |
| 회원 귀속 | 상품엔 소유자 없음 — **cart.mb_id 매개**(고아 견적 51.6%는 귀속 불가) | spec.mbId 직접 소유 |
| 미수금 산식 | `cart(공급)+send+**floor(cart×0.1)**-수납` (VAT 별도항 — 레거시 shop.lib.php:1739 커스텀) | `cart(VAT포함)+send-수납` (`computeOrderMoney`, g5-db.ts) |
| 회원 확장 | `mb_1~13`+`mb_partner_auth`(+운영: 계좌 6컬럼·mb_14~20 JSON), **mb_id=이메일(255 확폭)** | `sp_member_profile` 명시 컬럼(여분필드 폐기 결정 2026-07-04의 연장) |
| 세금계산서 | `od_1~od_11`(주문서 무통장 섹션) | `sp_order_biz_info`(신규 Prisma 모델) |
| 주문 상태 | 22종(표준+생산 단계 커스텀) | 같은 한글 문자열 체계 16종(ACTIVE 13+취소류 3 — 신규가 레거시를 이식했으므로 대부분 그대로 통과) |

## 2. 확정 범위 (사용자 결정 2026-07-06)

1. **주문·자산 전부 이관**: order + cart + 배송지 주소록 + 포인트 원장 + 쿠폰 + 1:1문의.
2. **거버 상품은 주문 연결분만 변환**(운영 ~18,700건).
   레거시 자체 `sp_*`(sp_estimate 등)는 미이관 — 단 **주문된 ca20 라인은 sp_estimate 설문 JSON을 spec_json에 병합**해 실질 보존.
   → **2026-08-04 범위 확대**: "쇼핑/협력사 대기 cart 행 스킵"을 철회하고 **미주문 견적도 이관**한다(§5-C, phase 06).
   레거시 견적관리(`/adm/shop_admin/estimate.php`)에 떠 있는 대기 견적이 플랫폼에 없어 PCB 협력 모듈의
   견적요청 워크큐가 공동화되던 문제(사용자 지적)의 근본 교정. 고아 주문 라인·취소 잔재는 계속 스킵.
3. **회원 확장 필드 = sp_member_profile 확장**(계약 `AdminMemberBusiness` 필드명 정합, 잔여는 `legacyJson`). 신규 g5_member의 `mb_1~10`은 비움.
4. **파일 전면 미이관 (2026-08-05 결정)**: 거버·게시판 첨부·에디터/회원 이미지 **모두 이관하지 않는다**.
   `MIGRATE_LEGACY_FILES_DIR`·`MIGRATE_LEGACY_DATA_DIR` 미설정 유지 → 프레임워크가 파일 없이 정상 동작
   (원장에 pathToken 없으면 `sp_file` 행 미생성, verify `sp_file 연결`은 정보성이라 그린). **코드 변경 불요.**
   근거: 유일 개방 항목이던 파일 미러(서버 rsync)를 제거해 컷오버 즉시화. 영향: 과거 주문/견적의 거버·첨부를
   신규 플랫폼에서 조회 불가(레거시 아카이브 유지 시 그쪽 참조), phase 06 이관 견적은 협력사 RFQ 파일 부재.
   **소급 가능**: 후일 미러 확보 시 `migrate:files --sideload --relink`(멱등)로 이미 이관된 spec 에 파일만 보충.
5. g5_menu·g5_content(레거시 마이페이지류는 정적 목업이었음)·운영성 테이블 미이관. **애매한 항목 발견 시 중단 → 사용자 확인**(게이트로 코드화).

## 2-B. 전 테이블 처분표 — 운영 96개 전수 (행수 = 운영 덤프 20260702 실측)

> 정본은 `manifest.ts` `TABLE_RULES`(게이트가 이 표로 전수 대조 — 미분류 발견 시 중단). 아래는 그 스냅샷.

### 변환 (2) — 신규 모델로 재구성

| 테이블 | 행수 | 행선지 |
|---|---|---|
| g5_shop_item | 45,137 | **주문 연결분만** → sp_order_spec + sp_quote(+sp_file) + 신규 g5_shop_cart(io 규약) + g5_shop_item_option. 고아 견적(주문 미연결)은 스킵(사용자 확정) |
| g5_shop_item_use | 61 | 상품 별점후기 → **`sp_review`**(신규 Prisma 모델). it_id→레거시 cart 라인→quoteId→sp_order_spec 귀속. `is_password`(회원 비번 해시 사본) 미이관. §5-B (2026-07-09) |

### 복사+보정 (24) — 동명 테이블로 이관

| 테이블 | 행수 | 비고(보정) |
|---|---|---|
| g5_member | 6,245 | mb_1~10 비움(→profile), 신규 컬럼 기본값, admin/kpeter 스킵 → 타깃 6,246 |
| g5_member_social_profiles | 2,999 | 회원 삭제 고아 1건 제외 2,998 이관 |
| g5_point | 45,669 | 회원 매칭분 39,889 이관(레거시 mb_id 절단 고아 3,241행은 레거시 자체 결함 — 스킵·보고) |
| g5_shop_order | 15,924 | 전량. 금액 헤더는 VAT 변환 후 computeOrderMoney 재산출, od_1~11→sp_order_biz_info(11,085) |
| g5_shop_cart | 20,757 | 주문 연결 20,565만(견적 규약 재작성). 미연결(쇼핑 105·협력사 17·기타)은 스킵·보고 |
| g5_shop_order_address | 5,642 | 회원 주소록 — 5,639 이관(절단 고아 3) |
| g5_shop_category | 6 | 전량 |
| g5_shop_coupon (+coupon_log) | 2 (+0) | cp_id UNIQUE 게이트 후 전량 |
| g5_qa_config / g5_qa_content | 1 / 705 | 1:1문의 — qa_id 보존 전량 |
| g5_board / g5_group / g5_board_file | 9 / 1 / 222 | 동명(notice·qa)은 데이터만 주입, 신설 7종은 스킨 basic/gallery 정규화 |
| g5_auth | 8 | 회원 존재분만 |
| g5_write_{notice,qa,faq,data,customer_center,review,portfolio,production_s,open_market} | 28/706/37/38/9/87/0/0/11 | wr_id 보존(댓글·공지·첨부 참조 정합). open_market 은 P2 게이트 발견 후 추가 |

### 스킵 (45) — 운영성·파생·빈 테이블·설정(신규 유지)

| 그룹 | 테이블(행수) | 사유 |
|---|---|---|
| 설정(신규 유지) | g5_config(1) · g5_shop_default(1) | 신규 플랫폼 설정이 정본(사업자정보는 admin 설정 ⑱) |
| 지시상 미이관 | g5_menu(7) | 사용자 확정 |
| 컨텐츠 셸 | g5_content(15) | 레거시 마이페이지류도 정적 목업 — 신규 재구현 대상(본문류 수동 참고) |
| 운영 통계·로그 | g5_uniqid(275,376) · g5_visit(323,953) · g5_visit_sum(2,654) · g5_login(17) · g5_popular(174) | 방문/채번/접속 스냅샷 — 이관 가치 없음 |
| 임시·파생 | g5_autosave(94) · g5_board_new(8) · g5_board_good(0) · g5_mail(4) · g5_shop_order_data(1,693 — PG 임시) · g5_shop_cart_tmp(5,259 — 2022 멈춘 잔재, PHP 참조 0건) | 재생성/사문화 |
| 빈 테이블 | g5_memo · g5_scrap · g5_poll(_etc) · g5_faq(+master 1 — 실데이터는 write_faq) · g5_cert_history · g5_group_member · g5_new_win(26 — 팝업) · g5_shop_{order_delete, banner, event, event_item, coupon_zone, item_ext, item_option, item_qa, item_relation, item_stocksms, personalpay, sendcost, wish} · g5_shop_inicis_log(6) | 0행 또는 무가치 |
| SMS 플러그인 | sms5_book(3,461) · sms5_book_group(1) · sms5_{config,form,form_group,history,write}(0) | 주소록은 회원 연락처 파생 — 신규 sms5 에서 재동기화 |
| ✅ 재처분 완료 | **g5_shop_item_use(61)** — 상품 별점후기 | 2020 덤프 0건 기준 스킵이었으나 운영 61건 실재 → **2026-07-09 convert 재처분**: sp_order_spec 귀속 sp_review 변환(§5-B). "상품 연결 끊김"은 프로젝트 귀속으로 해소 |

### 미이관 — 레거시 자체 sp_* (25, 사용자 확정)

| 그룹 | 테이블(행수) |
|---|---|
| 견적 설문 | sp_estimate(305 — **주문된 ca20 라인은 설문 JSON 을 spec_json 에 병합해 실질 보존**) · sp_estimate_document(11) · sp_estimate_item(403) · sp_total_estimate(18) |
| 파트너 B2B | sp_partner_order(1)+document(14)+item(108) · sp_partner_estimate_document(49)+item(1,642) · sp_partner_chat_0(38)/1000(0) · sp_master_dealer_partner(2) · sp_pcb_partner_order(11)+document(6) · sp_outsourcing(5 — 사문화) |
| 부품(Smart BOM) | sp_pcb_parts(18,189) · sp_pcb_parts_price(23,461) · sp_pcb_parts_price_step(129,795) · sp_pcb_parts_{image,spec}(0) — 부품 DB 는 별도 트랙 |
| 기타 | sp_file(23) · sp_bom_document(21) · sp_shipment(11)+group(5) · sp_pcb_as_case(1) |

## 3. 실행 방법

```bash
cd samplepcb-web-mono-app/apps/api
cp .env.migration.example .env.migration   # 소스/타깃/미러 경로 설정 (리허설 = 사본 DB!)

pnpm migrate:gate    # 게이트만(처분표·컬럼·상태·길이·쿠폰·템플릿 검사)
pnpm migrate:dry     # 쓰기 없이 전 phase 변환 통계
pnpm migrate:files   # 거버 실파일 사전 이관(--sideload 정석 / API 업로드는 소량, --relink)
pnpm migrate:run     # 덤프 전량 실행 (--phase=members,shop,boards,misc,reviews 선택 가능)
pnpm migrate:sync    # ★ 증분 동기화 — 운영 레거시 직결 델타 반영(--dry-run --window=90 --final)
pnpm migrate:verify  # 검증 리포트(행수·금액 항등·참조 정합·센서스 / --light = 행수+금액만)
pnpm migrate:wipe    # (컷오버 전) 신규 테스트 거래 정리 — 목록 출력, --yes 로 실제 삭제
pnpm migrate:reset-data # 설정 외 PCB·BOM·개발·마켓·회원 전체 초기화 미리보기(실행 절차는 아래 링크)
```

- 원장/리포트: `<플랫폼>/.tmp/migrate/ledger-<타깃DB>.json`, `report-*.json`, `verify-*.json` — 타깃 DB별 분리.
- `gate/dry/run/verify`는 DB 초기화 명령이 아니다. 전체 업무 초기화는 [운영 DB 초기화·재이관](legacy-production-reimport.md)의 `migrate:reset-data -- --yes --confirm-database <DB명>`으로 실행한다. 사이트·가격·AI·SEO·마켓/개발 설정과 결제 앵커는 보존하고 회원·거래·의뢰·게시글은 지운다. 자동 백업 검증과 원장 보관이 선행된다.
- **멱등 재실행이 원자성의 대체**(g5 무트랜잭션 전제): od 단위 완료 마커 + 자연키 존재검사
  (mb_id / od_id / (od_id, io_id=quoteId) / (it_id, io_id) / quoteId / bo_table+wr_id / qa_id).
  quoteId는 **UUIDv5(`od_id:ct_id`, 고정 네임스페이스)** — 결정적이라 재실행·파일 원장·연결이 전부 이 키로 수렴.
- run.ts 안전 가드: 소스=타깃 동일 DB 거부 · DATABASE_URL≠G5_DATABASE_URL(공유 DB 전제) 거부.

## 4. 게이트 (manifest.ts) — "애매하면 중단"의 코드화

실행 전 항상: ① 레거시 전 테이블을 처분표(convert/copy/skip/legacy-sp)와 대조 — 미분류 발견 시 중단
② 이관 테이블의 레거시 전용 컬럼 허용목록 대조(소리 없이 버려질 데이터 검출)
③ **절단 위험**: 레거시 컬럼 정의가 타깃보다 넓으면 실데이터 최대 길이 대조(sql_mode='' 환경에서 유일한 방어선)
④ od/ct 상태값 전수 대조(미지 상태 중단) ⑤ 쿠폰 cp_id UNIQUE 충돌(기이관 동일 행은 통과)
⑥ 필수 템플릿 상품 전수 존재(현재 PCB 4종 + BOM `sp-bom-parts` = 5종) ⑦ 엔진·규모 정보. 위반은 `--allow-unknown`으로만 강등 가능(검토 후 의식적으로).

## 5. 변환 규칙 요약

- **금액(치명)**: 레거시 라인 공급가 → 그룹(활성/취소류)별 `vat=floor(Σ×0.1)` 최대잔여법 배분으로 **부가세 포함가** 변환(`money-convert.ts`, 단위테스트). 헤더(od_cart_price/od_misu/od_tax_mny 등)는 신규 `computeOrderMoney`로 재산출 → **이후 admin 전이/취소 재계산과 항등**(verify "금액 항등" 0건 불일치 실증).
- **상태**: 동일 문자열 통과 + `전체취소→취소` 매핑 + od `부분취소`는 활성 라인 최전진 상태로 해소. 미지 상태는 게이트 중단(`status-map.ts` — g5-db.ts 비공개 상수 미러, 변경 시 동기).
- **EAV→spec**: **subj 문자열 기준**(슬롯 무관 — 세대별 슬롯 충돌 대응), 1세대 별칭·오탈자 정규화, menu 오염 정규화(+it_name 접두 폴백), 미지 subj는 `_legacy.rawSpec` 격리(`eav-mapper.ts`). `_legacy`에 itId/ctId/odId/원본명/공급가/연락처/설문 보존.
- **cart 재작성 한정**: `it_id·it_name("템플릿명 · 파일명")·ct_price=0·io_id·io_price·io_type=0·ct_option(buildOptionSummary)`만 재작성, **나머지 전부 보존**(ct_status·ct_qty·ct_notax·ct_send_cost·it_sc_*·ct_point·ct_history·ct_time/ip·**ct_stock_use(재고 판정 입력 — 0 강제 금지)**·ct_select=1).
- **회원**: 교집합 복사(+NOT NULL 무default 명시 채움), mb_1~10 제외. 기존 `admin`은 교집합의 상이 컬럼·비밀번호를 레거시 기준으로 갱신하고 프로필·포인트도 이관한다. 같은 레거시 비밀번호에서 생성한 `sha256:` 재해시는 보존한다. 그 외 타깃 기존 회원은 스킵(주소록은 예외 — 타깃 0건이면 이관). `MIGRATE_PROTECTED_MB_IDS`에 `admin`을 명시하면 기존 회원 갱신을 보호하므로 admin 이관 시 목록에서 제거한다. 프로필 승격 매핑은 schema.prisma 주석 참조.
- **처리 순서(od 단위)**: 헤더 → 라인마다 [옵션행 → cart(ct_id 확보) → SpQuote → SpOrderSpec(**ctId 포함 생성** — 반쪽 상태 창 없음) → SpFile(원장 pathToken)] → SpOrderBizInfo.
- **quoteStatus**: 주문까지 간 견적이므로 전건 `quoted` + `finalPrice`(VAT 포함), `pricedBy='legacy-migration'`, `priceVersion='legacy-migration'`.

## 5-B. 별점후기 변환 (g5_shop_item_use → sp_review, 2026-07-09)

레거시는 후기를 "거버 제출건별 상품(it_id)"에 붙였으나 신규는 상품이 4종 템플릿뿐이라, 후기를
**주문/프로젝트(`sp_order_spec`) 단위로 재귀속**한다(A안 — Fable 독립 자문 + 코드/DB 재검증 확정).
구현 `phases/05-reviews.ts`(phase·sync 공유 순수 함수). manifest `convert` 처분 + 게이트
`LEGACY_ONLY_ALLOWED['g5_shop_item_use']`=is_reply_* 3컬럼.

- **귀속 결정 규칙**(순수·결정적 = sync 멱등): 후기 `it_id` → **레거시** `g5_shop_cart` 라인(⚠ 타깃
  cart.it_id 는 템플릿 재작성이라 반드시 레거시) → **mb_id 일치 필터**(작성자=주문자) → 그래도
  다수(재주문 1:N)면 `(od_id,ct_id)` 오름차순 **첫 라인** + 리포트 → `quoteId=uuidV5("od:ct")`
  (02-shop 산식 동일) → `sp_order_spec.quoteId` findFirst 로 `specId`.
- **매핑 실패도 저장**(quoteId/specId=null + `legacyItId` 보존 + 리포트) — 스킵 금지(데이터 보존). 단
  quoteId 는 대응 spec 이 실제 존재할 때만 채운다(verify "quoteId 비-null 행의 spec 존재" 불변식).
- **보안**: `is_password` 는 **회원 비번 해시 사본**(작성 당시 mb_password 복제 — 실측 61/61 일치)이라
  어떤 컬럼·`legacyJson`에도 넣지 않는다. `_legacy` 혼합 금지 → 명시 컬럼 + `legacyJson`(is_name·is_ip만) 분리.
- **답변**: is_reply_subject/content/name(커스텀 컬럼) → replySubject/Content/Name 1급 컬럼. **레거시에
  답변시각 컬럼이 없어** `repliedAt`은 이관분 항상 null(추정 조작 금지).
- **멱등 키**: `legacyIsId Int? @unique`(레거시 is_id — 후기 쓰기 경로에 재발급 없음 실측). 신규 작성분은 null.
- **증분 sync**(`resyncReviews`, 전행 대조): row-diff.syncTableRows 는 g5 writer 기반이라 Prisma 소유
  sp_review 에 못 써 전용 소형 루프. 부재 INSERT / 상이 UPDATE(후기 수정·답변 추가) / 동일 no-op /
  레거시 부재는 삭제 리포트-온리.
- **비범위**: 표시(홈/목록)·관리자 UI·고객 신규작성 폼(추후 별도).
- **실증(2026-07-09)**: run --phase=reviews → 61건 전량 귀속(실패 0·1:N 0), verify 그린(행수 61·score합
  302·귀속 61·답변 8). sync 리허설(신규 후기·별점 수정·답변 추가·삭제 주입) → 반영 정확 + 재실행 no-op +
  삭제 리포트 + 비번해시 유출 0 실측.

## 5-C. 미주문 견적 변환 (phase 06 quotes, 2026-08-04)

레거시 견적관리(`estimate.php`)는 **`g5_shop_cart` 기준**(`(it_23='rfq' AND it_use=1) OR ca_id=30`, `ca_id<>41`)
이라 주문 전 견적도 목록에 뜨는데, 이관은 `g5_shop_order` 순회라 **주문 연결분만** 들어와 대기 견적이 통째로
빠져 있었다(운영 실측 69건). 구현 `phases/06-quotes.ts` — 전 과정이 **upsert(멱등·드리프트 교정)**.

- **범위(사용자 확정)**: ca_id **10(거버)·20(설문)·30(수동·구매대행)**. **BOM(40·41) 제외** — 신규 플랫폼에
  전용 트랙(`sp_bom_quote`)이 있어 이중 표현 방지(레거시 BOM 자료 불요). 취소류·**고아 주문 라인**
  (주문 헤더가 사라졌는데 ct_status 가 `ACTIVE_ORDER_STATUSES`·`CANCEL_STATUSES`)은 견적으로
  되살리지 않고 리포트만 — `'가격확인'`은 어감과 달리 `PRODUCTION_STATUSES` 소속이라 여기 해당.
- **타깃 형상**: `sp_order_spec.ctId = **NULL**`(플랫폼 네이티브 "담기 전 견적") + `sp_quote`
  (`autoPrice=null`, `priceVersion='legacy-migration'`, `expiresAt=ct_time+72h`). cart 행을 만들면
  담김으로 보여 협력사 RFQ 가 IN_CART 게이트에 막히므로 **만들지 않는다**.
- **상태·금액**: `it_price>0 → quoted + finalPrice`, 아니면 `rfq`(가격 없이 `it_24='견적완료'`면 리포트).
  `it_price == ct_price` 실측 항등(불일치 0)이라 **주문 이관과 같은 VAT 산식**(`allocateVatIncl`)을 공유 —
  공급가 → 부가세 포함. 42,000 → 46,200 실증.
- **승격 앵커(핵심)**: 견적 단계 `quoteId = uuidV5('cart:'+ct_id)`. 미주문 cart 행의 `od_id` 는 **세션
  장바구니 id** 라 주문 시 실제 주문번호로 바뀌어 `uuidV5('od:ct')` 가 달라진다 → 그대로 두면 같은 물리
  cart 행이 견적/주문 두 spec 으로 **중복**된다. `ct_id` 는 승격 후에도 불변이라 앵커로 쓰고,
  `prepareShopDeps` 가 **전 spec 의 quoteId 집합**을 실어 `loadAndConvertOrder` 가
  **견적 quoteId 를 승계**한다.
  > ⚠ 앵커 집합을 `ctId IS NULL` 로 좁히면 안 된다(2026-08-05 실측 사고). 승격되는 순간 그 spec 은
  > ctId 를 얻어 집합에서 빠지고, 같은 실행의 뒤 단계(sync 의 (b) 재대조)가 같은 라인을
  > `uuidV5('od:ct')` 로 재해석한다 → cart 자연키 `(od_id, io_id)` 조회가 빗나가 **라인·spec 중복
  > 삽입 + 헤더 금액 2배**. 로컬 재구축에서 5주문/6라인으로 실제 발생했고, 전 spec 을 싣는 것으로
  > 교정(한 번 견적 id 로 만들어진 라인은 영구히 그 id 로 수렴 — 결정적·멱등). `migrateLine` 은 기존 spec 이 `ctId=null` 이면 생성 대신
  **승격 UPDATE**(ctId·quoteStatus·finalPrice·pricedAt) — 고객 견적 이력이 주문으로 이어진다.
  기존 이관분 20,788건은 주문 기반 quoteId 로 고정돼 **무영향**.
- **파일**: `upload-files.ts collectTargets` 의 주문 JOIN 을 LEFT JOIN 으로 바꿔 견적 파일도 대상에 포함
  (스코프는 `isPendingQuoteScope` 공유). 거버 파일은 협력사 RFQ 의 핵심이라 필수 — 다만 로컬
  `MIGRATE_LEGACY_FILES_DIR` 미러가 아직 없어 **연결은 미러 확보 후 `migrate:files [--sideload] --relink`** 로.
- **sync**: (a) 신규분에 `runQuotesPhase` 편입(upsert 라 가격·상태·사양 변경까지 함께 반영 — 별도 재대조 불요),
  (c) 에 `detectQuoteDeletions`(레거시에서 사라진 견적 = 고객 장바구니 삭제 → **리포트만**, 정책 동일).
  주문 phase 뒤에 두어 승격이 먼저 정리된다.
- **verify**: `미주문 견적 이관 누락`(레거시 대기 전건이 타깃에 있는지 — **누락 0이 불변식**) +
  `견적 금액 변환(VAT) 항등` 2항 추가. 타깃에만 남은 건(레거시에서 고객이 지운 견적)은 삭제 정책이
  리포트-온리라 정상 — 실패가 아니라 정보로 표기한다(초안의 "건수 일치" 단언은 덤프 실행 + 운영 sync
  조합에서 필연적으로 깨져 2026-08-05 교정).
- **실증(2026-08-04, 운영 직결)**: dry-run 69 → 실행 69 생성(standard 39·assembly 14·circuit 7·artwork 5·
  advance 2·mass 1·metalMask 1) · verify 전 항목 통과(69=69, VAT 불일치 0) · **재실행 완전 no-op** ·
  vitest 644(신규 9). 사용자가 지목한 건(`Working file F-E01200-2_Gerber(2).zip`, 견적접수)이
  spec #20905 `rfq` 로 정상 유입 확인.

## 6. P1 리허설 실증 (2026-07-07, 2020-12 덤프 → samplepcb 사본)

수치: 회원 863(+프로필 273·소셜 413·포인트 3,754행·주소록 632) · 주문 1,206 · 라인 1,487
(standard 1,248 / metalMask 91 / advance 22 / flexible 19 / ca20계열 11 / ca30계열 20 / unknown 76)
· spec/quote 각 1,438(상품행 부재 49는 플레인 복사) · 세금계산서 535 · 게시판 6종 신설+글 242·첨부 59
· 쿠폰 2 · 1:1 106. **verify 전 항목 통과 + 재실행 삽입 전부 0(완전 멱등)**. 전 phase 소요 ~2분(로컬).

**리허설이 잡아낸 것(게이트/검증의 존재 이유)**:
1. `g5_shop_coupon_zone` 처분 누락 → 게이트 중단으로 발견(스킵 등록).
2. **mb_id 절단**: 레거시는 이메일 아이디(255 확폭 운영, 최대 29자) ↔ 타깃 표준 20자 → 유니크 충돌.
   → `prepareTargetSchema`가 타깃의 모든 `mb_id` varchar(<255)를 255로 확폭(23개 테이블) + sp측 `mbId/pricedBy` VARCHAR(191) 마이그레이션. 게이트에 실데이터 길이 검사 신설.
3. **it_basic 최대 ~1MB** → SpOrderSpec.message TEXT(64KB) 절단 위험 → MEDIUMTEXT 확폭.
4. **레거시 od_misu 는 저장값이 레거시 자체 산식과도 559건 불일치**(2019 초기 VAT 항 부재 구산식·취소 잔재) → "레거시 misu 항등"은 불변식이 아니라 참고 대조로 강등. 정본 = 신규 산식 항등(0건 불일치).
5. 레거시 `g5_point.mb_id`는 20자 그대로라 **장문 아이디 회원의 포인트 원장이 레거시에서 이미 절단**(351행 고아) → 실태 보존+센서스 버킷 보고(잔액 mb_point는 회원 행으로 보존됨).

## 6-B. P2·P3 실증 (2026-07-07, 운영 풀 덤프 20260702 → 로컬 실 DB까지)

**P2 게이트가 잡은 운영 드리프트 5건과 처분**(전부 코드 반영):
`g5_shop_cart_tmp` 잔재 테이블(2022 멈춤·PHP 참조 0건)→skip · `open_market` 신설 게시판(글 11)→이관 목록 추가 ·
`mb_currency/sub_currency/country`(전원 KRW 기본값+실정보 5명)→legacyJson(KRW 제외) ·
`po_rel_id` 34자(코어가 mb_id 기록)→255 확폭 · `od_name` 261자/1,880건(운영 varchar(1000) 실사용)→1000 확폭.

**규모/결과**: 회원 6,245 · 주문 15,924 · 라인 20,565(spec/quote 20,443 + 오염 라인 122 플레인) ·
세금계산서 11,085 · 포인트 39,889행(레거시 절단 고아 3,241행 스킵) · 게시판 9종(공지 28·QA 706 등) ·
소셜 2,998(회원 삭제 고아 1 제외). **전체 실행 ~6분**, verify 전 항목 통과, 레거시 misu 참고 차이 890건
(자기산식 불일치 — §6 4번과 동일 성질). P3(로컬 실 samplepcb 컷오버)도 wipe→run→verify 그린.

**서비스 레벨 검증(실 API·PHP)**: `/api/admin/orders`(총 15,924·제작 단계 탭 카운트·상세의 과세 분해
64,000+6,400=70,400·PG 정보) · `/api/admin/members`(6,246·배타 카운트) · `/api/admin/pcb-projects`
(20,443·optionSummary·신청자 조인·cartState=ordered 파생) · PHP 공지/QA 게시판 목록·본문 렌더 — 전부 정상.

## 6-C. 증분 동기화(migrate:sync) — 설계·실증 (2026-07-07)

덤프 1회 이관 후, 컷오버 전까지 레거시가 계속 만드는 데이터를 **운영 레거시 직결(읽기 전용)**로
반복 반영. 레거시엔 수정시각 컬럼이 없어(**wr_last 조차 글 수정 시 미갱신 실측**) **대조(diff) 기반**.

**정책(사용자 확정)**: 컷오버 전 신규 플랫폼 조회 전용(레거시 정본 단방향 — 테스트 변경은 다음
sync 가 원복) · 삭제는 리포트만 · 수동 명령. 보호 계정(kpeter, `MIGRATE_PROTECTED_MB_IDS`
확장)은 상이해도 리포트만.

**파이프라인**: 매회 gate → (a) 신규분: 기존 phase 멱등 재사용(주문은 레거시∖타깃 차집합 +
**원장 무시** — 원장 파일은 타깃 DB "이름"으로만 구분돼 sync 에선 비권위) + 포인트 tail-append →
(b) 재대조: 주문(후보 = 비종결 ∪ window ∪ **헤더 지문 전량 대조** — 종결 주문의 사후 수납·송장까지
포착; 갱신은 덤프와 동일한 `loadAndConvertOrder` 단일 산식 → 금액 항등 유지, 라인 부재 시
migrateLine INSERT = 무트랜잭션 레이스 수습) · 회원(전량 Node 필드 대조 — 노이즈 mb_today_login/
mb_login_ip 제외(--final 에서 포함), **비번 앵커 규칙**: 타깃 재해시('sha256:') && mb_password2==레거시
구해시 → 보존 / 불일치 → 레거시 채택+앵커 초기화) · 게시판 9종·1:1(전행 해시 — 답변이 질문 행
qa_status 를 UPDATE 하는 구조 대응) · 주소록(회원별 replace-all) · 별점후기(전행 대조·legacyIsId
멱등 — 후기 수정·관리자 답변 추가 반영, §5-B) → (c) 삭제·이상 검출 리포트
(주문: **신규 플랫폼 자체 주문(v4 quoteId 라인)만 제외하고 전부 리포트** — 과검출이 미검출보다 안전).

**리허설 실증(변경 13종 주입 → sync → 값 검증 → 재실행 no-op → 픽스처 원복 후 최종 no-op+verify 그린)**:
신규 주문 체인 생성 · 상태 전이/가격·배송비/사양(specHash 드리프트→spec·quote·ct_option 일괄) ·
완료 주문 사후 수납(지문 포착) · 회원 정보/비번 변경·재해시 보존/채택(h1/h2) · 신규 회원+프로필 ·
포인트 tail-append · 글 수정/신규/1:1 답변(질문 상태 플립) · 주문/글 삭제 검출. baseline 이 잡아준
수정 3건: ① 라인 대조 SELECT 에 재작성 컬럼(ct_select) 누락 → 861건 오탐(데이터 무손상) 교정
② 프로필 비교를 canonicalJson 으로(MySQL JSON 키 재배열 진동) ③ `bizZip` VARCHAR(100) 확폭
(레거시 우편번호 칸에 주소 문자열 오염 실재 — 절단·진동 해소). 부수 실증: sync 는 외부에서 지워진
이관 데이터(g5_auth 등)를 레거시 정본으로 자동 복원한다.

## 6-D. migrate:sync 사용법 (운영 직결 쿡북)

**1) 접속 설정** — `.env.migration`의 `LEGACY_DATABASE_URL`만 운영으로 교체(나머지 불변):

```bash
# 운영 직결(읽기 전용 — legacy-db.ts 가 SELECT 외 거부). 비밀번호 특수문자는 URL 인코딩(! → %21 등)
LEGACY_DATABASE_URL="mysql://hyoh9150:<비밀번호>@www.samplepcb.co.kr:3306/hyoh9150"
# 로컬 폴백(덤프 임포트본) — 직결 불가 시 이 줄로 전환
#LEGACY_DATABASE_URL="mysql://root@127.0.0.1:3306/samplepcb_legacy_full"
```

JDBC 스타일 쿼리 파라미터(useSSL 등)는 불필요(`?` 뒤 무시, zero-date 는 dateStrings 처리).
실파일은 gitignore — 커밋 금지. 형식 참고는 `.env.migration.example`.

**2) 명령**

```bash
pnpm migrate:sync -- --dry-run    # 미리보기(타깃 무변경) — 델타 규모 확인. (a)/(b)가 같은 신규 라인을
                                  #   중복 카운트할 수 있음(실행 모드에선 (a)가 먼저 삽입하므로 한 번만 처리)
pnpm migrate:sync                 # 실제 반영. 기본 --window=90(주문 재대조 최근 생성 창 — 비종결·지문
                                  #   상이는 창과 무관하게 항상 후보)
pnpm migrate:sync -- --final      # 컷오버 마지막 1회 전용: 노이즈 컬럼(mb_today_login·mb_login_ip)까지 반영
pnpm migrate:verify               # 전량 검증(--light = 행수+금액 항등만)
```

평소엔 원할 때 `migrate:sync` 한 번(반복 안전 — 무변경이면 no-op). 매회 게이트가 먼저 돌므로
운영 스키마가 변하면(컬럼 추가 등) 위반으로 중단된다 → §4 요령대로 처분 확정 후 재실행.

**3) 리포트 읽는 법** — 콘솔 요약 + `.tmp/migrate/sync-report-<DB>-<시각>.json` 저장.
`sync.* 갱신/삽입` = 실반영. 다음은 **리포트-온리(자동 조치 없음, 수동 판단)**:
- `주문/게시글 삭제 검출` — 레거시에서 지워진 이관 데이터(신규 자체 주문은 v4 quoteId 로 자동 제외)
- `보호 계정 상이` — kpeter(ENV `MIGRATE_PROTECTED_MB_IDS` 확장)는 신규가 정본이라 미반영. admin은 기본 보호 대상이 아니므로 레거시 변경을 반영한다.
- `포인트 타깃 초과` — 신규 플랫폼에서 자체 적립 발생(컷오버 전 조회 전용 전제 위반 신호)
- `파일 교체 감지` — 가격확인 때 거버 재업로드된 라인(rsync+`migrate:files --sideload` 재실행 대상)
- `금액 항등 불일치` — 0 이 정상. 나오면 즉시 조사(단일 산식 공유가 깨진 것)

**4) 운영 직결 실증(2026-07-07, 20260702 덤프 기준 닷새치)**: 게이트 드리프트 0 · 신규 주문 43/
라인 57/spec·quote 56/회원 19/포인트 125행/1:1 1/글 2 · 재대조 갱신 헤더 109/라인 123/**사양
드리프트 12**(운영 가격확인 실발생)/회원 62/프로필 8(회사명 덮음 2 리포트) · 갱신분 금액 항등
109/109 · verify 전량 그린 · 재실행 no-op · 1회 소요 2~3분(원격 왕복 포함).

## 7. 운영 전환 절차 (P2·P3)

1. ~~P2 운영 덤프 리허설~~ ✅ 완료(§6-B — 20260702 덤프, verify 그린).
2. ~~P3 로컬 컷오버~~ ✅ 완료(§6-B — 로컬 samplepcb 에 운영 데이터 이관 완료, 백업으로 복구 가능).
3. ~~남은 개방 항목 — 거버 실파일~~ → **파일 전면 미이관 확정(§2.4, 2026-08-05)**. 컷오버에서 파일 단계 전부 제거.
   필요 시 후일 소급(`migrate:files --sideload --relink`, 멱등).
4. **운영(진짜 프로덕션) 전환 시 — sync 경로가 정식(§6-C)**:
   - T-준비: ~~운영 직결 sync 리허설~~ ✅ 완료(§6-D.4 — hyoh9150 직결, 닷새치 델타 반영·no-op·2~3분).
     이후 수시로 `migrate:sync` 반복(로컬을 운영 최신으로 유지). (파일 미이관 — 거버 rsync/relink 없음, §2.4.)
   - T-0: 레거시 쓰기 동결 → `migrate:sync --final`(노이즈 컬럼 포함 최종 반영) → `migrate:verify`
     → **화면 실측**(레거시 회원 로그인=구형 해시 자동 재해시 · 소셜 로그인 · /shop/orderinquiry
     상태 배지 · admin 드로어 전이 1회 왕복 후 원복) → 전환. (파일 미이관 — 첨부 다운로드는 대상 아님, §2.4.)
     (최종 덤프 재임포트+`migrate:run`은 백업 경로로 강등 — sync 불가 상황에서만)
   - 비밀번호 없는 실계정 로그인 실측은 이 단계에서만 가능(로컬은 해시만 보유).

## 7-B. 운영 컷오버 런북 (수작업 잔여물 전부 명세 — 로컬 실증에서 도출)

> 원칙: **DB 항목은 전부 스크립트가 나른다**(소셜 설정도 misc phase 에 승격됨 — 수작업 금지),
> 코드 항목은 git 배포가 나른다. 아래 체크리스트 밖의 수작업이 새로 생기면 스크립트/문서에 먼저 승격할 것.

### T-준비 (컷오버 전, 여유 있게)

- [ ] **코드 배포**: 마이그레이션 커밋(코어 최소 수정 `lib/common.lib.php` get_member 필터 포함!)이 운영 코드에 포함됐는지 — 이 수정 없이는 이메일 아이디 회원 전원 로그인 불가(§8).
- [ ] **sp 스키마**: 운영 공유 DB에 `prisma migrate deploy`(4개 마이그레이션 — reset/dev 금지).
- [ ] **필수 초기 데이터 시드·검증**(`pnpm db:seed-initial`) — 템플릿 `sp-pcb-std`·`sp-mask`·`sp-pcb-adv`·`sp-pcb-flex`·`sp-bom-parts` 5종과 `g5_shop_default` 사업자정보 11필드·무통장 사용/입금계좌 2필드를 함께 확인한다. 템플릿 부재 시 게이트·SmartBOM 주문이 중단되고, 쇼핑몰 기본설정 누락 시 푸터/견적서 정보 또는 주문서 결제수단이 사라지므로 선행.
- [ ] **덤프 루틴 확정**: `mysqldump -u<계정> -p --default-character-set=utf8 hyoh9150 > hyoh9150-$(date).dump` — 리허설·최종 동일 명령. 리허설 덤프로 `migrate:gate` 돌려 **드리프트 0** 확인(20260702 이후 스키마 변경이 있으면 여기서 잡힘).
- [ ] ~~파일 미러 / 거버 사전 이관~~ → **파일 전면 미이관(§2.4)**: `MIGRATE_LEGACY_FILES_DIR`·`MIGRATE_LEGACY_DATA_DIR`
  미설정 유지. sp_file 행 미생성·verify 그린이라 별도 조치 불요. 소급이 필요해지면 미러 확보 후
  `pnpm migrate:files -- --sideload --relink`(멱등 — 이미 이관된 spec 에 파일만 보충). 사이드로드 상세 절차는
  git 히스토리(2026-07-07판) 참조.
- [ ] `.env.migration` 운영값 작성(소스=최종 덤프 임포트 DB, 타깃=운영 공유 DB) + sp-node `.env`(SPCB_BRIDGE_URL 등 — HANDOFF WP3 항목).

### T-0 (컷오버 창)

1. 레거시 사이트 **쓰기 동결**(점검 모드) → 최종 덤프 → 임포트.
2. `migrate:wipe -- --yes`(신규 테스트 거래만 — 회원·게시판·설정 보존) ※ 운영 첫 개통이라 테스트 데이터가 없으면 스킵.
3. `migrate:gate` → `migrate:run` → `migrate:verify` **전 항목 통과 확인**(실측: 운영 전량 ~6분).
4. **화면 실측**: 이메일 아이디 회원 로그인(자동 재해시) · 소셜 로그인(운영 도메인 콜백) · /shop/orderinquiry 상태 배지 · admin orders/quotes/members · 게시판 글. (파일 미이관 — 첨부/거버 다운로드는 대상 아님, §2.4.)
5. DNS/nginx 전환.

### 사후

- [ ] 소셜 로그인 — `www.samplepcb.co.kr` 그대로면 콜백 등록은 필요 없다(2026-12-27 확인: 네이버 · 구글 · 카카오 모두 옛 사이트와 앱 번호가 같고 콜백도 같은 주소). 다른 주소로 열면 각 제공자 콘솔에 추가한다. 전환 날 볼 것:
  - **기존 네이버 회원으로 한 번 로그인** — 가입 화면이 아니라 바로 로그인돼야 한다. 네이버 회원 3,030명은 숫자 식별값으로 이어져 있고, 새 판은 회원 정보를 새 주소(`/v1/nid/me`)에서 받는다. 공식 문서는 2021-05-01 이전에 만든 앱은 숫자 식별값을 그대로 쓴다고 하지만 실제 계정으로는 아직 보지 않았다. 다르면 `plugin/social/Hybrid/Providers/Naver.php` 의 주소를 옛 것으로 되돌린다.
  - 구글 87명 · 카카오 23명(마지막 사용 2020년)도 한 번씩. 카카오는 콜백 검사를 로그인 뒤에 해서 미리 확인하지 못했다.
  - nginx 에 `www` 사이트를 만들 때 `SP_G5_DOMAIN https://www.samplepcb.co.kr` 을 넣고(`docs/UPSTREAM_SYNC.md` §3), `samplepcb.co.kr`(www 없음) · http 는 `https://www` 로 넘긴다 — 콜백이 등록된 주소와 달라지지 않게. 옛 사이트는 둘 다 그대로 열어 준다.
- [ ] CS 공지: 비회원 주문(95건) 조회는 관리자 대리조회(§8).
- [ ] 롤백 수단: 레거시는 읽기만 했으므로 **DNS 원복이 곧 롤백**. 신규 DB는 컷오버 직전 백업 보관.

## 8. 운영·CS 정책 메모

- **이메일 아이디 로그인(코어 최소 수정 — 기록된 예외, 2026-07-07)**: 이관 회원 3,224명의 mb_id 가
  이메일 형식인데, 신규 코어 `get_member()`(lib/common.lib.php:994)가 보안 패치로 영숫자·`_` 외
  문자를 거부해 **회원 조회 자체가 실패**했다(레거시는 이 필터를 주석 처리해 운영). 해시는 무죄 —
  구형 41자 폴백은 정상(실측: PASSWORD() 비교 identical). 조치: 허용 문자에 `@ . -` 3종만 추가
  (`[^0-9a-z_@.\-]` — 실데이터에 그 외 특수문자 0명). **subtree pull 충돌 시 같은 취지로 재적용.**
  실증: 이메일 아이디+구형 해시 시드 계정 HTTP 로그인 성공 + 코어가 첫 로그인에 자동 재해시
  (mb_password→`sha256:12000:…`, 구해시는 mb_password2 보관 — login_password_check 경로).
  **2026-12-27 — 그누보드 5.6.37 이 코어의 이 폴백을 없앴다.** 같은 일을 `extend/sp_legacy_password.extend.php` 가
  `member_login_check_before` 훅에서 한다(코어 무수정, 가드 등록). 5.6.68 로 올린 뒤 이메일·일반 아이디 · 따옴표와 한글이 든
  비밀번호로 확인 — 첫 로그인에 새 해시로 바뀌고, 틀린 비밀번호 · 차단 · 탈퇴 회원은 그대로 거절된다.
- **소셜 로그인 설정**: 소셜 키는 `g5_config`(cf_social_*·cf_naver/kakao/google/facebook/twitter/payco_*)
  에 있는데 g5_config 는 "신규 설정 유지" 처분이라 이관에서 제외됐었다 → **15개 컬럼만 선별 복사**
  (2026-07-07, cf_social_login_use=1 · servicelist naver,kakao,facebook,google,payco). 로그인 페이지
  소셜 버튼 노출 확인. ⚠ 프로바이더에 등록된 콜백 URL 은 운영 도메인(www.samplepcb.co.kr) 기준이라
  **로컬에선 인증 완주 불가**(버튼·설정 확인까지만) — 운영 전환 시 이관된 소셜 프로필 2,998명이
  (provider, identifier) 매칭으로 그대로 로그인된다.
- **admin 회원 상세 400 (2026-07-07)**: 계약 `MbIdParams` 가 표준 아이디 가정(max 20자)이라
  **20자 초과 이메일 아이디 838명**의 상세/편집 API 가 검증 단계에서 400. 전 회원(6,246) 스윕으로
  실측 후 max(191)(sp 한도 정합)로 완화 — 스윕 재실행 0 실패·드로어 실브라우저 실증.
  교훈: "mb_id ≤ 20자" 가정은 코어 필터·컬럼 폭·계약 3층에 숨어 있었다(§8 로그인 건과 동일 뿌리).
- **비회원 주문 95건**: 신규 코어의 od_pwd 조회는 구형 해시 폴백이 없어(회원 로그인 경로만) 이관 후 비회원 주문조회 단절 → **관리자 대리조회**로 안내.
- 이관 견적은 `priceVersion='legacy-migration'` — **향후 "만료 견적 정리 배치"는 `sp_order_spec.quoteId` 참조 견적을 반드시 제외**(1.87만 건 삭제 후보화 방지, HANDOFF 결정 로그 기록).
- ~~관리자 회원 드로어의 "레거시 사업자 정보(mb_1~9)" 패널은 이관 후 빈값~~ — 2027-01-01 `sp_member_profile` 도 찾게 해 해소(회원구분 배지 포함).
- `extend/sp_order_status.extend.php:22` `'A\S'` 오타(A/S가 고객 목록 '주문취소' 표기) — 기존 버그, 이관 데이터로 대량 노출되므로 수정 권장(후속).
- **신규 회원가입도 이메일 아이디(2027-01-01)** — 코어 `valid_mb_id()`(lib/register.lib.php)의 문자 필터에도 `@ . -` 를 허용했다(코어 최소 수정, 가드 ⑧).
  원본 필터로는 이메일 아이디 회원이 회원정보 수정도 저장하지 못했다. 새 가입은 이메일 형식만 받고(`extend/sp_register_join.extend.php`),
  예전 일반 아이디 회원은 그대로 로그인한다. 로그인 칸 입력 한도는 30 → 100자(30자를 넘는 회원 8명이 로그인할 수 없었다).
- **쪽지 회원 아이디 칸(20자)** — `g5_memo` 의 `me_recv_mb_id`·`me_send_mb_id` 는 이름이 `mb_id` 가 아니라 일괄 확폭에서 빠졌다. 이관 준비(`schema-prep.ts`)에 더했고,
  이미 이관을 마친 서버는 한 번 실행한다(날짜 칸의 0000-00-00 기본값 때문에 sql_mode 를 비운다): `SET SESSION sql_mode=''; ALTER TABLE g5_memo MODIFY me_recv_mb_id varchar(255) NOT NULL DEFAULT '', MODIFY me_send_mb_id varchar(255) NOT NULL DEFAULT '';`

## 9. 파일 색인

| 역할 | 위치(apps/api 기준) |
|---|---|
| 오케스트레이터/게이트 | `src/scripts/migrate/run.ts`(덤프 전량) · `sync.ts`(증분 §6-C/6-D) · `manifest.ts`(처분표) |
| phase | `phases/01-members.ts` · `02-shop.ts`(핵심 변환 — `loadAndConvertOrder` 를 sync 와 공유) · `03-boards.ts` · `04-misc.ts` · `05-reviews.ts`(별점후기→sp_review, sync 공유 §5-B) |
| 공용 lib | `lib/{money-convert,eav-mapper,status-map,schema-prep,g5-writer,ledger,context,util}.ts` |
| 증분(sync) lib | `lib/sync/{order-resync,member-resync,row-diff}.ts` (+ 단위테스트 4종 — 금액·EAV·상태·sync 규칙) |
| 파일/정리/검증 | `upload-files.ts`(--sideload/--relink) · `wipe-test-data.ts` · `verify.ts`(--light) |
| 스키마 | `prisma/migrations/20260707010000_legacy_migration_profile_bizinfo` · `20260707040000_widen_mbid_mediumtext` · `20260707120000_widen_profile_bizzip` |
| env | `.env.migration.example` (실파일 `.env.migration`은 gitignore — 운영 직결 URL·비번 포함) |
