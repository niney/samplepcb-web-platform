# 거버 주문 프로세스 — 업로드부터 장바구니까지

> 거버 뷰어에서 [주문하기]를 누른 순간부터 영카트 장바구니(cart.php)에 행이 보이기까지,
> **영카트 코어를 한 줄도 수정하지 않고** 커스텀 레이어(sp-node·인증 브리지·거버 뷰어)로
> 동적 주문을 구현한 과정의 기록. 설계 결정의 배경은 `HANDOFF.md`, 플랫폼 전반은 `AGENTS.md` 참조.
>
> 작성 2026-07-02 · 실브라우저 end-to-end 검증 완료 시점 기준
> 갱신 2026-08-16 · **PCB Case 주문자 요청 표시** — sp-php 주문서의 `전하실 말씀`(`g5_shop_order.od_memo`)을 `getOrderHeadersLite` read-only 조회와 PCB 상세 계약의 `order.memo`로 전달해 `/app/admin/pcb/cases/:id` 주문·수금 카드에 표시한다. 견적 접수 시의 `sp_order_spec.message`와 별도 정보로 유지하며 DB 마이그레이션·쓰기 경로 변경은 없다.
> 갱신 2026-07-03 · 가격 엔진 라이브 패리티 체계 + spec 키 differentDesign 통일 반영
> 갱신 2026-07-03 · 견적관리(/shop/quotes)·지난 견적 보관함(/shop/quotes/archive) — 장바구니와 독립 모델 확립
> 갱신 2026-07-03 · 장바구니 견적 행 건별 인라인 수량변경 — 담긴 상태에서 서버 재견적+cart 행 동기화(기법 #8 개정)
> 갱신 2026-07-04 · 견적 수신처 회사명 2층 구조(SpOrderSpec.companyName 스냅샷 + SpMemberProfile 프로필) — 여분필드(mb_1/mb_2) 비사용
> 갱신 2026-07-04 · 관리자 회원 관리(/app/admin/members) — 레거시 member_list.php 이관. g5 한정 예외에 ⑧(g5_member·g5_config read-only SELECT)·⑨(g5_member mb_intercept_date·mb_level UPDATE) 추가
> 갱신 2026-07-04 · 회원 상세 편집 확장 — 회원 정보(이름·닉·이메일·연락처·주소)+관리자 메모. 카탈로그 ⑨-b(g5_member 정보/메모 UPDATE — 코어 정합성 이식, 가드 차등: self·cf_admin 허용)
> 갱신 2026-07-04 · 드로어 주소 검색(Daum/카카오 우편번호) — 범용 composable `useDaumPostcode.ts`(win_zip 매핑 이식). mb_addr_jibeon 은 코어 동일 **형식 플래그(R/J)** 저장(검색 시) / addr1 수동 변경 시 '' 초기화(감사 판정 — HANDOFF #12). DB 스키마·카탈로그 문구 무변경
> 갱신 2026-07-04 · **방침 개정** — sp-php 업무 기능의 모노레포 점진 마이그레이션 확정. g5 접근을 "원칙 금지 + 한정 예외"에서 "규율된 **접근 카탈로그**"로 재정의(5장, HANDOFF 결정 로그 #11)
> 갱신 2026-07-05 · 관리자 주문내역 **상태 전이·선택삭제 백엔드**(adm/shop_admin/orderlistupdate.php·orderlistdelete.php 이식) + **PHP 알림 브리지**(spcb/api/order-notify.php — 메일/SMS 는 Node 재구현이 아니라 커스텀 주문 메일 템플릿 재사용). g5 카탈로그에 ⑬(g5_shop_order 상태·금액 UPDATE·DELETE / g5_shop_cart ct_status / g5_shop_item it_sum_qty·재고 / g5_shop_item_option 재고) 추가
> 갱신 2026-07-05 · **엑셀 배송일괄처리**(orderdeliveryexcel.php·orderdeliveryupdate.php 이식 — exceljs. 다운로드=준비·미수0 주문 xlsx / 업로드=A·I·J열 파싱→matchDeliveryRows+setOrdersDelivery 재사용, 알림 opt-in 기본 off). ⑫에 getDeliveryExcelRows 추가, 목록 정렬에 od_time 추가
> 갱신 2026-07-05 · **주문 상세 편집 + 입금 조정 + 인쇄**(orderformupdate.php·orderformreceiptupdate.php 이식). ⑭ 신설(updateOrderInfo 화이트리스트·updateOrderShopMemo·updateOrderReceipt 무통장 3필드+미수금 재계산). 인쇄 GET .../print = 상세(⑫)+발신처(⑦) 조합. 입금 조정은 무통장·3필드로 좁혀 이식(코어의 배송/에스크로/재고/상태전이/메일 부수효과는 스코프 밖 — WP3 전이가 담당)
> 갱신 2026-07-05 · **카트행 단위 취소/반품/품절**(orderformcartupdate.php 이식, 무통장 한정). ⑮ 신설(setOrderItemsStatus — ct 단위, 재고 복원 add_io_stock·ct_history·전량취소→od_status='취소'·it_sum_qty·미수금/취소금액 재계산 recomputeOrderMoneyOnItemChange). 무통장 409 로 PG 부분취소 제외. 포인트 복원 no-op(PCB ct_point=0, ct_point>0 은 HAS_POINT skip)·send_cost/쿠폰 저장값 재사용(WP3 갭 동일). sp 견적행 무접촉
> 갱신 2026-07-05 · **주문 임의 상태 변경**(orderformcartupdate.php 정상 상태 분기 이식, ⑮ 취소류의 짝). ⑯ 신설(setOrderForceStatus — 주문 라인(쇼핑/삭제 제외, **취소류 포함** — 취소류→정상 = un-cancel) ct_status=target+od_status=target, 역방향 포함). 스톡 앵커 resolveForceStatusStock: 배송/완료 진입 차감·주문 역방향/취소 복귀 무차감. 코어 정상 분기에 결제수단 가드·운송장 요구·od_mod_history append **없음**(스톡이 안 하는 부수효과 미창작). ct_point>0 은 409 HAS_POINT
> 갱신 2026-07-05 · **PCB 제작 8단계 주문 상태 도입**(가격확인·파일검사·EQ·생산시작·생산중·품질시험·생산완료·A/S — 레거시 lib/common.lib.php `get_order_status_list` 이식). '준비'와 '배송' 사이 커스텀 상태로 **od_status/ct_status 재사용**(신규 컬럼·Prisma 마이그레이션 없음 — 공유 DB reset 제약 회피). 관리자 전환은 **force-status(⑯) 확장**으로만(선형 전이 체인 무변경) — 제작 단계는 무부수효과(재고차감·송장은 '배송' 진입에서만, `resolveForceStatusStock` 자동 none). ⑰ 신설(**`ACTIVE_ORDER_STATUSES` 상수 SSOT** — 정상합계/부분취소/카운트 IN절 리터럴 6곳 통합; g5-db `OrderTab`·`OrderForceStatusTarget`·`FORCE_STATUS_LINE_IN`·counts SQL + 계약 `AdminOrderTab`/`AdminOrderCounts`/force target enum + FE 탭16·배지 variant·i18n ko/en). 고객 주문조회(sp-lite/shop/orderinquiry.sub.php) 배지 switch 에 제작단계 case(default '주문취소' 오작동 방어, `status_03` 재사용·CSS 무변경·테마 오버라이드라 코어 무수정). HANDOFF:72 "제작 상태 나중 고려(기록만)" 해소. 알림 미포함(force-status 무알림 — 필요 시 order-notify 후속). typecheck·135 test·lint 통과, e2e 실구동 미검증
> 갱신 2026-07-05 · **관리자 설정 > 사업자정보**(영카트 쇼핑몰설정 사업자정보 11필드 이식 — g5_shop_default de_admin_*). 카탈로그 ⑱ 신설(getBusinessInfo/updateBusinessInfo — 11컬럼만 UPDATE, 코어 ~150컬럼 일괄 대비 무관 설정 미훼손). 저장 규칙 3종(check_vaild_callback·대표자명 공백 가드·clean_xss_tags) → `lib/shop-config.ts`(isValidCallback·cleanXssTags 순수함수 + 단위테스트) + `routes/admin-settings.ts`. 사이드바 "설정" 1-depth + 페이지 내부 탭(첫 탭 사업자정보, 결제/배송/알림 확장 뼈대). 번호 ⑰은 병존 미커밋 PCB 제작단계 작업이 ACTIVE_ORDER_STATUSES SSOT 로 선점 → 사업자정보는 ⑱
> 갱신 2026-07-05 · **제작 상태 선형 전이로 개정**(위 force-status-only 방침 대체 — 리뷰/실사용 피드백 반영). 제작 7단계(가격확인~생산완료)를 **정방향 선형 체인에 편입** — '다음 단계 처리' 버튼이 준비→가격확인→…→생산완료→배송→완료 순차(g5-db `TRANSITION_REQUIRED_STATUS`·`setOrdersStage`, 계약 `AdminOrderStatusRequest.target`, FE `TAB_ACTION`/`NEXT_ACTION`). 배송 실무(운송장·재고차감·배송알림)는 '준비'→'생산완료'로 이동(배송 전이 from, 운송장 입력 탭 `OrdersTable`/`AdminOrders`, `getDeliveryExcelRows` 동기). **A/S 는 선형 제외 force-status 전용**. 요청 "준비 처리→가격확인 순차" + 배송알림 소실(force 무알림) 동시 해결(생산완료→배송이 선형이라 알림 브리지 자동). 관리자 드로어 **상태 스텝퍼**(`OrderStatusStepper` + `ORDER_PIPELINE`) 추가. F3(완료→A/S it_sum_qty)는 이번 스코프 제외(레거시 동작 유지). typecheck·136 test·lint 통과.
> 갱신 2026-08-09 · **PCB·SmartBOM 관리자 Case 고객 정보 통일** — 주문 전에는 견적 신청 회원(g5_member)+회사명 프로필/문서 스냅샷을 표시하고, 주문 뒤에는 영카트 주문 당시 `od_name`·`od_email`·`od_hp`/`od_tel`·`mb_id`를 우선한다. `getOrdererContactByOdId` 최소 read-only 조회를 카탈로그 ⑩에 추가하고 `sp_order_biz_info.companyName`을 주문 회사명 1순위로 사용한다. DB 마이그레이션 없음.
> 갱신 2026-08-10 · **SmartBOM 고객 배송 수신처·메일 정합화** — 배송 워크큐가 주문 시점 `od_name`·`od_email`과 `od_b_name`·`od_b_tel`/`od_b_hp`·`od_b_zip1/2`·`od_b_addr1~3`를 `getOrderHeadersLite` 배치 조회로 표시한다. `force-status` 배송 진입은 명시적 `sendMail` 선택 시 기존 PHP 주문 알림 브리지/영카트 메일 양식을 재사용하고 발송 결과를 `sp_mail_log`에 남긴다. 신규 DB 마이그레이션 없음.
> 갱신 2026-08-09 · **PCB 주문·결제 취소** — `/app/admin/pcb/orders`와 PCB Case에서 공용 취소 미리보기·실행 모달 제공. 영카트 `orderformcartupdate.php`의 ⑮ 카트행 취소를 재사용하되 미입금(`od_status='주문'`)·수납액 0·무통장·협력사 발주 0건만 즉시 허용한다. 실행 시 주문 헤더를 `FOR UPDATE` 잠그고 같은 조건을 재검사한 뒤 카트행·금액·헤더·변경이력을 한 트랜잭션으로 반영하며 취소 사유를 `od_mod_history`에 남긴다. 입금/PG는 로컬 상태를 먼저 바꾸지 않고 원본 영카트 승인취소·환불 화면으로 위임한다. 부분취소 행은 PCB 취소 탭에 따로 집계하고 해당 스펙의 후속 RFQ·발주도 라인 상태로 차단한다. DB 마이그레이션 없음.
> 갱신 2026-08-12 · **다건 PCB 주문·결제 단위 정합화** — 같은 `od_id`의 PCB 여러 줄을 주문 1건으로 카운트·페이지네이션하고 한 페이지에서 함께 펼친다. 입금확인·주문 결제 블록은 주문당 1회, PCB 행은 `io_type`·수량을 반영한 줄 금액을 표시한다. 계약에 주문 결제대상·현금수납·포인트·환불·순결제·미수·동반 PCB 수를 명시하고 Case도 `이 PCB 주문금액`과 `주문 전체`를 분리한다. PHP 주문 저장은 일반 상품 `distinct it_id` + 커스텀 스냅샷 `ct_id` 건수로 `od_cart_count`를 기록하고, 고객·통합 관리자 주문목록은 같은 집계로 기존 오저장 주문도 표시 시 보정한다. 고객 목록 결제액은 수납+포인트-환불 순액, 상세 완불 판정은 저장된 `od_misu`를 정본으로 사용한다. DB 마이그레이션·신규 쓰기 경로 없음. 실제 PHP 주문→동시 입금→부분취소·환불 E2E 3회 통과.

---

## 1. 목표와 제약

**문제**: PCB 주문은 고정 상품이 아니다 — 사용자가 Gerber 파일을 올리면 그때 사양과 가격이 정해진다.
영카트는 "미리 등록된 상품을 담는" 모델이라 정면으로 충돌한다. 레거시는 **주문마다 상품을 강제
생성**(EAV 여분필드 `it_1~it_50`에 사양 저장)해서 풀었지만, 상품 테이블 오염·관리자 노이즈·
모델 왜곡을 낳았다.

**제약(원칙)**:
- 그누보드/영카트 **코어 비수정** — subtree pull 로 보안 패치를 계속 받아야 한다
- 신규 기능은 모노레포(sp-node/sp-vue)·`spcb/`(브리지)·테마에만
- 신규 테이블은 `sp_` 접두사, 그누보드 스키마 직접 결합 금지(한정 예외만 허용)

**해법 한 줄 요약**: 상품은 카테고리 앵커(템플릿 4종)로 고정하고, 주문의 실체(사양·파일·가격)는
`sp_*` 테이블이 소유하며, 영카트에는 **스냅샷(cart 행)만 밀어 넣는다.**

## 2. 등장 요소

```
[브라우저]
  거버 뷰어 (React) ── local-gerber.samplepcb.co.kr (dev) / www…/gerberview (prod)
  관리자 견적 관리 (Vue, sp-vue) ── /app/admin/quotes — 전 사용자 견적 목록·가격 확정
      │
[PHP — 그누보드/영카트, 코어 무수정]
  spcb/api/me.php                인증 브리지(커스텀): 세션 → JWT 발급 (mbId + cartId 클레임)
  shop/cart.php                  장바구니(코어 + 테마 스킨 오버라이드): 세션 ss_cart_id 로 조회
  spcb/pages/quotes.php          견적관리 /shop/quotes (커스텀): 순수 견적 목록·수량 재견적·바로 주문·삭제
  spcb/pages/quotes-archive.php  지난 견적 보관함 /shop/quotes/archive (커스텀): 삭제된 견적 목록·영구 삭제
      │
[Node — sp-node (Fastify), samplepcb-web-mono-app/apps/api]
  POST  /api/pcb-projects        담기 API: 검증→견적→파일→저장→cart INSERT
  GET   /api/pcb-projects        목록(?status=active|deleted) — cart 삭제 지연 반영(lazy reconcile) 겸함
  POST  /api/pcb-projects/order  바로 주문: 배치 담기 + ct_select 행 단위 선택 → orderform 직행
  PATCH /api/pcb-projects/:id    수량 수정 = 서버 재견적(새 quoteId 발급)
  DELETE /api/pcb-projects/:id   active→소프트 삭제(보관함) / deleted→하드 삭제(파일 포함 파기)
  GET   /api/admin/pcb-projects       관리자 목록(전 사용자·탭·검색·기간·페이지네이션) — requireAdmin
  GET   /api/admin/pcb-projects/:id   관리자 상세(사양 전체·파일·회원·견적 스냅샷)
  PATCH /api/admin/pcb-projects/:id/price  가격 확정 rfq→quoted (finalPrice/pricedBy/pricedAt 기록)
  GET   /api/admin/pcb-files/:fileId  관리자 원본 다운로드(거버 등 — Bearer, pathToken 미노출)
  src/pricing/engine.ts          가격 엔진(레거시 PHP 이식, 라이브 실측 패리티 검증)
  src/lib/file-server.ts         파일서버 업로드·삭제 대행
  src/lib/g5-db.ts               g5 접근(한정 예외 모듈: cart INSERT·옵션 행·ct_select·파생 SELECT)
      │
[저장소]
  samplepcb DB 공유(sp_* 는 Prisma 소유): sp_quote · sp_order_spec · sp_file
  그누보드 DB:                    g5_shop_cart (INSERT만) · g5_shop_item (템플릿 SELECT만)
  file.samplepcb.kr:              실파일 (pathToken 발급)
```

## 3. 프로세스 — 단계별

### ① 인증: 세션 → JWT (브리지)

```
거버 뷰어 ──GET /spcb/api/me (credentials: include)──▶ me.php
         ◀── { token: JWT(mbId·mbNick·level·isAdmin·cartId, 10분) } ──
```

- 브라우저가 **PHPSESSID 쿠키**를 자동 첨부 → `me.php`가 그누보드 세션으로 회원 확인
- 핵심 클레임 **`cartId`** = 영카트 세션의 `ss_cart_id`(없으면 표준 `set_cart_id()`로 생성).
  이 값이 곧 `g5_shop_cart.od_id` — cart.php 가 장바구니를 조회하는 유일한 키다.
  **JWT는 "누구인가"와 함께 "어느 장바구니 버킷인가"를 배달하는 서명된 택배**
- 비로그인 → 401 → 거버가 로그인 페이지로 유도 (비회원 주문은 미사용 결정)
- dev 교차 서브도메인(local-gerber→local-web): same-site 라 쿠키는 전달되고,
  me.php 의 CORS 가 `*.samplepcb.co.kr` 오리진을 반사 허용
- 세션 = 진실원본, JWT = 10분 캐시. 갱신은 me 재호출(제출 직전 발급 패턴 — 저장 금지)

### ② 제출: 단일 multipart 호출

```
거버 뷰어 ──POST /api/pcb-projects (Authorization: Bearer JWT)──▶ sp-node
  FormData:
    gerber    : 거버 zip (IndexedDB 보드 → zip blob)
    thumbnail : 렌더 썸네일 png
    payload   : JSON { flow, projectName, category, orderCategory, qty, message, spec{…} }
```

- 레거시도 "파일+사양 단일 form.submit()"이었으므로 같은 모델 유지 — 클라이언트 변경 최소화
- **어댑터(`toProjectPayload`)**: 기존 화면단 조립(`inputOptions`)은 그대로 두고 전송 직전에만
  신규 포맷으로 보정(별칭·오탈자 정규화, menu→category / category→orderCategory 승격 등).
  뿌리 수정 없이 계약을 맞추는 전략
- **가격은 보내지 않는다** — 화면 표시용일 뿐. 서버 재계산만이 진실(위변조 원천 차단)

### ③ sp-node 처리 (한 요청 안에서 순차)

```
1. payload Zod 검증 ── @sp/api-contract PcbProjectPayload (spec 키 39종 계약)
2. JWT 검증 ── 없으면 401. mbId·cartId 클레임 확보
3. 견적 재계산 ── pricing/engine.ts (레거시 pcb_price*.lib.php 충실 이식)
     standard → 면적식+옵션표+마진브래킷+소형고정가 / metalMask → 국내가표
     advance·flexible류 / 양산(mass) / 가격 0 → rfq (자동견적 불가)
     가격표 = 라이브 pricing_data.json 스냅샷(관리자가 수시 조정 — 동기화·재캡처 절차는
     docs/pricing-engine-parity.md). spec 의 파일 개수 키는 differentDesign (2026-07-03 통일)
4. 파일서버 업로드 대행 ── file.samplepcb.kr (서버-to-서버, pathToken 클라이언트 미노출)
     실패 시 여기서 중단 — 파일 없는 프로젝트를 만들지 않는다
5. 저장 (Prisma 단일 트랜잭션, sp_* 테이블)
     sp_quote      견적 스냅샷 (specHash·가격표버전·72h 만료) — 감사·재검증의 진실원본
     sp_order_spec 프로젝트 실체 (mbId·사양 JSON·quoteStatus)
     sp_file       pathToken 연결 (ref_type='sp_order_spec')
6. 장바구니 INSERT ── flow=order & 가격 확정일 때만 (lib/g5-db.ts, 한정 예외)
     od_id = JWT cartId · it_id = 템플릿 상품 · it_name = "Standard PCB · mood.zip"(스냅샷)
     실패해도 5까지는 유효 — 프로젝트는 "견적 보관" 상태로 남아 데이터 오염 없음
7. spec.ctId ← cart insertId 연결, 응답 반환
```

응답:

```jsonc
{ "result": true, "data": {
    "projectId": 7, "quoteId": "…", "quoteStatus": "priced",
    "price": 35000, "eta": "2026.07.13",
    "cartAdded": true, "redirectUrl": "…/shop/cart.php" } }
```

### ④ 장바구니: 코어가 "그냥" 보여준다

- 거버는 `redirectUrl`로 이동만 한다 (order+가격 확정 → cart.php / rfq → 견적관리 `/shop/quotes`)
- cart.php 코어는 **한 줄도 안 고쳤다** — 자기 세션의 `ss_cart_id`로 조회했더니 행이 있을 뿐.
  ①에서 그 세션 값을 JWT로 배달했고 ⑥에서 od_id 로 꽂았으므로 순환이 닫힌다
  (표현은 테마 스킨 오버라이드 — 견적 행은 [선택사항수정] 숨김·"견적 N건" 표기, 아래 기법 #8)
- 이후 주문서(orderform)→PG 결제→관리자 주문관리는 영카트 표준 흐름 그대로

### ⑤ 견적관리와 보관함: 한 건은 한 화면에만 (독립 모델, 2026-07-03)

```
견적관리 /shop/quotes        순수 견적 (ctId 없음, status='active')
장바구니·주문내역 (영카트)     담긴/주문된 건 (cart 행 존재) — 견적관리에 미노출
보관함 /shop/quotes/archive   삭제된 건 (status='deleted') — 영구 삭제만 가능
```

- **견적관리**: cart.php 와 같은 카드 문법(체크|썸네일|이름+사양요약+메타|수량+가격) +
  툴바 [선택삭제]/[비우기]. 수량 인라인 수정 = PATCH 서버 재견적(새 quoteId, 비선형 브래킷),
  [바로 주문] = POST /order (배치 담기 + `ct_select` 행 단위 선택 → orderform 직행).
  목록 API 의 `optionSummary` 가 cart 의 `ct_option` 과 같은 문자열이라 두 화면 표기가 항상 일치
- **장바구니에서도 수량 변경·주문 (2026-07-03)**: 담긴 견적은 견적관리에 안 나오지만(독립 모델),
  이제 **장바구니 카드에서 직접** 수량을 바꾼다 — 견적 행을 건별(ct_id) 카드로 분리하고 인라인
  수량 입력이 `PATCH /:id`(담김 허용) 를 호출, 서버가 재견적하고 **cart 행 `io_price`/`ct_option`/
  옵션 행을 새 견적에 동기화**(기법 #8·한정 예외 ⑥). 주문은 `/order`(행 단위 선택)로 직행
- **장바구니에서 삭제하면**: sp-lite cart 의 [선택삭제]/[비우기]는 견적 행을 `DELETE /:id`(담김
  허용, cart 행·옵션 행을 **ct_id 단위**로 제거 → status='deleted' 보관함)로 지운다. 코어
  cartupdate 로 지운 경우(다른 경로)를 위한 **lazy reconcile 백스톱**도 유지 — 목록 조회 시점에
  "ctId 는 있는데 cart 행이 없다"를 감지해 status='deleted' 로 지연 반영. 주문 완료 건의 cart
  행은 코어가 보존하므로 오탐 없음
- **보관함**: 보기 전용 + [영구 삭제](복원 없음). 하드 삭제 순서가 핵심 — 실파일(파일서버) 먼저,
  전부 성공했을 때만 DB 파기. 실패 시 spec 보존 → 재클릭이 곧 재시도(멱등)

## 4. 코어 무수정을 지킨 기법 카탈로그

코어와 충돌한 지점마다 "코어를 고치는 대신" 쓴 우회 기법들. **이 문서의 핵심 가치.**

| # | 충돌 지점 (코어 동작) | 기법 |
|---|---|---|
| 1 | 상품이 미리 있어야 담긴다 | **PCB 템플릿 상품 4종**(카테고리 앵커, `sp-pcb-std` 등) — 가격·사양은 읽지 않고 존재만 시킨다. 주문 실체는 `sp_order_spec`. 공용 시드는 SmartBOM 앵커 `sp-bom-parts`까지 현재 총 5종이다. |
| 2 | cart 는 담는 시점 값을 복사(스냅샷) | 이를 **역이용** — `cartupdate.php` 를 우회해 직접 INSERT 하며 행마다 다른 `it_name`("템플릿명 · 파일명")·사양요약(`ct_option`)·가격 주입 |
| 3 | `before_check_cart_price` 가 조회마다 `ct_price`≠상품가면 **상품가로 덮어씀**, 옵션가도 옵션표와 대조 (`lib/shop.lib.php:2582`) | 견적가를 **`io_price`(옵션가)** 에 싣는다 — `ct_price=0(=템플릿가)`, 견적마다 `g5_shop_item_option` 에 **옵션 행을 실등록**(`io_id=quoteId`, `io_price=견적가`)해 코어 재검증을 정당하게 통과. 합계 = (ct_price+io_price)×qty, 표준 계산식 그대로. (미등록 io_id 로 스킵시키는 초기안은 PHP 8 null 경고로 폐기) |
| 4 | 장바구니 키 `od_id` = PHP 세션 `ss_cart_id` — 외부 서버는 알 수 없음 | **인증 브리지 확장** — `me.php`(커스텀 영역) JWT 에 `cartId` 클레임 추가. cart.php 무수정 |
| 5 | `cartupdate.php:276` 이 같은 `it_id` 재담기 시 기존 행 전부 삭제 | 템플릿 상품을 **일반 목록/상세에 노출 금지** — 표준 담기 경로 자체를 차단 |
| 6 | 가격 로직이 PHP 에 있음 | **실측 패리티 이식** — 라이브 레거시 API 에 실캡처 body 46케이스를 재생한 fixture 와 대조(`legacy-parity.test.ts`, 판매가·제작일·무게·eta 전항목). 가격표는 서버 라이브 파일이 정본이라 스냅샷 동기화 절차가 필수(`pnpm pricing:sync` → PRICE_VERSION bump → `pnpm pricing:capture`). 상세 `docs/pricing-engine-parity.md` |
| 7 | 사양이 EAV(`it_1~it_50`) 50슬롯 제한 | `sp_order_spec.spec_json` — 슬롯 제한 없음(레거시에서 유실되던 `gusset` 등도 수용) |
| 8 | [선택사항수정] 팝업이 수량을 옵션표 `io_price`×수량으로 선형 재계산 — 견적 행은 io_price 가 **총액**이라 곱 오류. 게다가 코어 cart 는 `GROUP BY it_id` 라 같은 템플릿 견적이 한 카드("견적 N건")로 뭉친다 | **테마 cart 스킨에서 견적 행을 건별(ct_id) 카드로 분리 + 인라인 수량 입력** — 코어 [선택사항수정] 대신 수량 입력이 sp-node 재견적(`PATCH /:id`)을 호출해 비선형 가격을 서버가 다시 계산하고 담긴 cart 행의 `io_price`/`ct_option`/옵션 행을 새 견적에 동기화한다(한정 예외 ⑥). 주문·삭제도 ct_id 단위로 sp-node(`/order`·`DELETE /:id`) 경유 — 코어 `buy`/`seldelete` 는 it_id 단위라 형제 견적을 함께 처리하므로. **(개정 2026-07-03: "수량 변경은 견적관리에서" 링크 → 장바구니에서 직접 변경)** |
| 9 | 코어 "주문하기"(cartupdate act=buy)의 `ct_select` 선택이 **it_id 단위** — 템플릿 공유 시 다른 견적까지 함께 선택됨 | 견적만 체크: sp-node 가 `ct_select`/`ct_select_time` 을 **행(ct_id) 단위로 직접 UPDATE** 후 orderform 직행 (한정 예외 ④). 혼합 카트(일반 상품 체크 포함): 코어 폼으로 보내되 **미체크 견적 ct_id 를 쿠키(`sp_cart_deselect`)로 전달** → orderform 진입 시 `extend/sp_quote_cart.extend.php` 가 ct_select=0 보정(1회용 쿠키). 혼합 선택삭제/비우기도 견적은 sp-node DELETE 선처리 후 일반 상품만 코어 폼 **(개정 2026-07-04: 혼합 카트 경로 보정)** |
| 10 | 장바구니에서 삭제(cartupdate)해도 sp-node 는 알 수 없음 — 훅·트리거는 코어 수정 | **지연 반영(lazy reconcile)** — 관계를 저장하지 않고 파생하는 구조를 역이용, 목록 조회 때 "ctId 있음 + cart 행 없음"이면 status='deleted' 전환. 삭제 신호를 조회가 겸하므로 훅이 필요 없다 |
| 11 | 주문서(`shop/orderform.sub.php`)의 품목 합산(내부 SUM)·옵션 나열(`print_item_options`)이 **ct_select 무필터** — "선택 단위=it_id" 불변식 전제라, ct_id 단위 선택과 만나면 미선택 견적까지 합산·표시되고, 부풀린 `od_price` 가 최종 검증(`orderformupdate.php:222`)에서 `die("Error.")` | **코어 최소 수정 2곳(무수정 원칙의 기록된 예외)** — 내부 SUM 에 `ct_select='1'` 추가, 옵션 나열을 extend 의 `sp_print_item_options_selected()` 로 교체(function_exists 폴백). 스톡은 it_id 전량 선택이라 두 수정 모두 동작 불변(no-op) → subtree pull 충돌 시 같은 취지로 재적용. 원본 print_item_options 는 cart.php(진입 시 ct_select 전체 0 초기화)와 공유 함수라 직접 필터 불가 (2026-07-04) |

## 5. 데이터 소유권 지도 (= sp-node 의 g5 접근 카탈로그)

2026-09-10 카탈로그 ⑤ 확장: 개발의뢰 기본값을 위한 `GET /api/me/contact`는 관리자 권한 없이 **JWT 본인만** 조회한다. `g5-db.ts getMemberContactRow`가 `mb_name·mb_email·mb_hp·mb_tel·mb_2`만 SELECT하며 `mb_id` 바인딩과 탈퇴·차단 제외 조건을 둔다. 회사명은 sp 프로필 → `mb_2`, 전화는 휴대전화 → 일반전화 순서로 응답한다. `Cache-Control: no-store`, 회원정보 쓰기·JWT/DB 구조 변경 없음. 상세 `DEVELOP_FLOW.md` §7.2, HANDOFF 결정 #20.

> **방침(2026-07-04 개정, HANDOFF 결정 로그 #11)**: sp-php(그누보드/영카트)에서 이 프로젝트
> 업무에 필요한 기능은 모노레포로 **점진 마이그레이션**한다(최적화·커스텀 목적). 따라서 아래
> g5_* 행은 "금지의 예외"가 아니라 sp-node 의 **접근 카탈로그**다 — 필요하면 확장하되,
> ① `lib/g5-db.ts` 일원화 ② 함수·컬럼 단위 기록 ③ 코어 병행 동작과의 정합성(부수효과) 확인
> ④ 이 표 + HANDOFF 동시 갱신이 규칙. 민감 컬럼 SELECT 배제·Prisma 의 g5 비편입은 불변.
>
> **⑩ 추가(2026-08-16)**: `getOrderHeadersLite`가 PCB Case의 주문자 요청 표시를 위해
> `g5_shop_order.od_memo`를 read-only로 함께 조회한다. 일반 주문 상세의 `memo`와 같은 값이며,
> 견적 접수 필드 `sp_order_spec.message`와 합치거나 덮어쓰지 않는다.

| 데이터 | 소유 | 접근 규칙 |
|---|---|---|
| 사양·파일연결·견적 (`sp_quote`/`sp_order_spec`/`sp_file`) | **sp-node (Prisma)** | 그누보드/PHP 는 접근하지 않음 |
| SmartBOM 구매·실물 추적 (`sp_bom_quote*`/`sp_bom_rfq*`/`sp_bom_po*`/`sp_bom_shipment*`/`sp_bom_part_package`/`sp_bom_part_event`) | **sp-node (Prisma)** | 견적→RFQ→발주→선적의 업무 원장과 실물 포장 QR를 소유한다. QR 정본은 편집 가능한 Invoice가 아니라 PO 품목이며, 실물 포장 상태 변경은 append-only 이벤트를 함께 기록한다. PHP는 접근하지 않는다. Case 하드 삭제 시 해당 Case의 선적 품목·QR·이벤트도 FK cascade로 제거한다. |
| 수신처 회사명 2층 (`sp_order_spec.companyName` 스냅샷 · `sp_member_profile` 프로필) | **sp-node (Prisma)** | 관리자 견적서 수신처 표기·프리필용(2026-07-04). 스냅샷=문서 박제(견적서에 고정), 프로필=회원 기본값(같은 회원 다음 견적서에 프리필). 표시값 = `스냅샷 ?? (회원이면)프로필`. 그누보드 여분필드(mb_1/mb_2) 대신 sp측 명시 필드 사용 |
| 실파일 | file.samplepcb.kr | sp-node 가 업로드 대행, pathToken 만 보관 (서버 간 인증을 붙인 v2 명세 → `docs/FILE_SERVER_V2.md`) |
| 실파일 삭제 | file.samplepcb.kr | 보관함 영구 삭제 시 sp-node 가 `GET /api/delete/:pathToken` 호출. ⚠ **보안 미처리 과제**: 이 API 는 인증 없이 pathToken 만으로 삭제되는 GET — pathToken 유출 시 임의 파일 삭제 가능. 내부망 제한 또는 서버 간 인증 추가 필요(2026-07 결정: 기능 먼저, 접근 제한은 인프라 트랙에서 후속 처리 → 2027-01-01 v2 명세 `docs/FILE_SERVER_V2.md`) |
| `g5_shop_cart` | 영카트 코어 | sp-node 는 **INSERT · 파생 SELECT · ct_select UPDATE(주문 선택 ④) · 견적 행 UPDATE(재견적 동기화 io_id/io_price/ct_option ⑥) · 견적 행 DELETE(ct_id 단위 빼기 ⑥) · ⑬ 상태 전이 ct_status(change_status 미러)·재고 loop ct_stock_use · ⑮ 카트행 취소/반품/품절(orderformcartupdate.php 이식 — ct_status=취소류·ct_stock_use=0·ct_point_use=0·ct_history CONCAT, 원자 가드 WHERE ct_id AND ct_status; `setOrderItemsStatus`) · ⑯ 임의 상태 변경(orderformcartupdate 정상 분기 — 주문 라인(쇼핑/삭제 제외, **취소류 포함** = un-cancel) ct_status=target·ct_history CONCAT, claim-first 원자 가드; `setOrderForceStatus`) · ⑰ 제작 8단계 전이(⑯ force-status 확장 — ct_status=제작단계(가격확인~A/S), `FORCE_STATUS_LINE_IN` 에 제작 8 포함, 무부수효과) · ⑲ 재능마켓 계약 결제(2026-07-08) — 계약 카트행 INSERT(①insertCartRow 재사용, io_id=contractKey)·멱등 청소 DELETE(`deleteCartRowsByIoId`, '쇼핑' 행만)·버킷 판정 read(`getCartRowByCtId`) · ⑪ SmartBOM 배타 결제 주문 강제삭제 — 프리뷰의 ct_id/it_id/io_id/ct_status 일치+형제 0을 `FOR UPDATE`로 재검증한 정확한 행만 물리 DELETE** (한정 예외, `lib/g5-db.ts` 에 명시) |
| `g5_shop_item_option` (견적 옵션 행) | 영카트 코어 | sp-node 는 견적 옵션 행(io_id=quoteId) **INSERT + 보상 DELETE** (한정 예외 확장, 기법 #3) · ⑬ 배송 전이 재고차감(order_update_delivery 미러 — io_stock_qty-=ct_qty, per-quote 옵션 행이라 9999999 버퍼 감소, 멱등 ct_stock_use 가드) · ⑮ 취소/반품/품절 재고 **복원**(add_io_stock 미러 — io_stock_qty+=ct_qty, ct_stock_use=1 행만) · ⑯ 임의 전이 재고 가감(adjustStock — 배송/완료 진입 -ct_qty·주문 역방향 +ct_qty) · ⑲ 재능마켓 계약 옵션 행(io_id=contractKey) 동일 INSERT/보상·정리 DELETE · ⑪ SmartBOM 결제 주문 강제삭제에서 ct_stock_use=1이면 io_stock_qty+=ct_qty 복원 후 옵션 정리 |
| `g5_shop_item` (템플릿) | 영카트 코어 | sp-node 는 SELECT(배송정책 스냅샷) + ⑬ **UPDATE**: 완료 전이 it_sum_qty(전 주문 '완료' SUM(ct_qty) 판매 통계) · 배송 전이 it_stock_qty 차감(cart 행에 io_id 없을 때만 — 견적 행은 옵션 행 경로) · ⑮ 취소류 it_stock_qty 복원(io_id 없을 때)·it_sum_qty 재계산 · ⑯ 임의 전이 it_stock_qty 가감(io_id 없을 때)·it_sum_qty 재계산(target 주문/완료만, 코어 조건 미러) · ⑲ 마켓 앵커 `sp-market-svc` read-only SELECT(`getMarketAnchorItem` — it_price=0·it_sc_type=1 무료배송 시드 `seed-market-anchor-item.ts`) · ⑪ SmartBOM 결제 주문 강제삭제에서 옵션 없는 차감 재고 복원 및 대상 상품 it_sum_qty 재계산 |
| `g5_shop_order` (주문 헤더) | 영카트 코어 | sp-node 는 **관리자 API 한정**. read-only SELECT: ⑩ 견적 완전삭제 프리뷰(주문됨 견적이 묶인 주문의 결제상태·수납액·PG거래·형제 cart 파악 — od_status·od_receipt_price·od_cart_price·od_settle_case·od_tno·od_pg·od_misu, `getOrderInfoByCtId`) + PCB 관리자 상세 주문 세액 표시(`getOrderHeadersLite`의 od_tax_mny·od_vat_mny·od_free_mny; 견적 역산값이 아닌 주문 저장값) + PCB·SmartBOM Case 주문자 표시(`getOrdererContactByOdId`의 mb_id·od_name·od_email·od_hp·od_tel, 주문 당시 스냅샷) + SmartBOM 배송 워크큐 수신처 표시(`getOrderHeadersLite`의 od_name·od_email·od_tel/od_hp·od_b_name·od_b_tel/od_b_hp·od_b_zip1/2·od_b_addr1~3) · ⑫ 관리자 주문내역(adm/shop_admin/orderlist.php 이식 — 목록/상세/배타 counts/누적주문수, 컬럼 화이트리스트, **민감 컬럼 od_pwd·od_cash·od_cash_info 는 SELECT 자체 배제**, 날짜는 KST native 문자열, WHERE 는 파라미터 바인딩(qField·정렬 컬럼은 화이트리스트 상수), `searchOrders`/`getOrderRow`/`getCartRowsByOdId`/`getMemberOrderCounts`). **UPDATE**: ⑬ 관리자 상태 전이(adm/shop_admin/orderlistupdate.php 이식 — 주문→입금(무통장, od_receipt_price/od_misu/od_receipt_time)→준비→배송(od_delivery_company/od_invoice/od_invoice_time)→완료, 원자 가드 WHERE od_id AND od_status. 전이 후 미수금·과세 재계산 od_misu/od_tax_mny/od_vat_mny/od_free_mny/od_send_cost(get_order_info 산식 미러 — send_cost·쿠폰은 상태 전이 불변이라 저장값 재사용, get_sendcost/쿠폰테이블 포트 미이식 갭). od 단위 독립 처리 processed/skipped. `setOrdersReceipt`/`setOrdersPreparing`/`setOrdersDelivery`/`setOrdersComplete`). **DELETE**: ⑪ 미입금 주문 완전삭제(od_status='주문'만 — 백업(serialize)→cart ct_status='삭제'→order DELETE, 코어 orderlistdelete.php 이식, `deleteUnpaidOrder`/`deleteOrders` 배치). ⑭ 주문 상세 편집(adm/shop_admin/orderformupdate.php·orderformreceiptupdate.php 이식): `updateOrderInfo`(주문자/받는분/배송지/희망일 화이트리스트 동적 SET — jibeon 패스스루, 상태 무관)·`updateOrderShopMemo`(od_shop_memo 평문)·`updateOrderReceipt`(무통장 입금 조정 od_receipt_price/od_receipt_time/od_deposit_name — 원자 가드 WHERE od_settle_case='무통장' + recomputeOrderMoney; 코어 receiptupdate 의 배송/에스크로/재고/상태전이/메일 부수효과는 스코프 밖). ⑮ 카트행 취소/반품/품절 헤더 반영(orderformcartupdate.php 이식 — od_cart_price/od_cart_coupon/od_cancel_price/od_send_cost/od_misu/od_tax_mny/od_vat_mny/od_free_mny 재계산(활성·취소류 카트 집계, **send_cost·od_coupon/od_send_coupon 저장값 재사용** WP3 갭 동일)·전량 취소류면 od_status='취소'+od_mod_history CONCAT. **recomputeOrderMoneyOnItemChange**(WP3 전이 경로 recomputeOrderMoney 와 별개), `setOrderItemsStatus`). ⑯ 임의 상태 변경(orderformcartupdate 정상 분기 — od_status=target·recomputeOrderMoneyOnItemChange 재사용·target='배송'+delivery 시 od_delivery_company/od_invoice/od_invoice_time. **결제수단 가드·od_mod_history append 없음** — 스톡 앵커만 미러. `setOrderForceStatus`; SmartBOM/PCB 배송 화면의 명시적 `sendMail`은 기존 PHP 주문 알림 브리지로 배송 메일을 발송하고 `sp_mail_log`에 기록). 메일/SMS 는 sp-node 가 아니라 **PHP 브리지 재사용**(order-notify.php, 아래 8장). ⑲ 재능마켓 계약 paid 승격 라인 검증 read-only — `getOrderInfoByCtId` additive 확장(자기 카트행 rowCtStatus/rowIoId/rowIoPrice)+`PAID_ORDER_STATUSES` export(ACTIVE−'주문' — '부분취소'는 od_status 값이 아니라 행 단위라 라인 검증이 정본). ⑰ **PCB 제작 8단계 주문 상태**(가격확인·파일검사·EQ·생산시작·생산중·품질시험·생산완료·A/S — 레거시 lib/common.lib.php `get_order_status_list` 이식). od_status=제작단계(신규 컬럼 없음), **선형 전이 편입**(setOrdersStage — 준비→가격확인→…→생산완료→배송→완료)+A/S 는 force-status 전용. 재고차감·운송장·배송알림은 '생산완료→배송' 진입에서만. **`ACTIVE_ORDER_STATUSES`(표준5+제작8) 상수 = 정상합계/부분취소/counts IN절 SSOT**(리터럴 6곳 통합). `OrderTab`/`OrderForceStatusTarget`·counts SQL + 계약 `AdminOrderTab`/`AdminOrderCounts`/force target + FE 탭16·배지·i18n·sp-lite 고객 배지 매핑. `lib/g5-db.ts` |
| `g5_shop_order` SmartBOM 배타 삭제 확장 | 영카트 코어 | ⑪의 일반 관리자 주문 삭제는 계속 `od_status='주문'`만 허용한다. 별도 2차 `forceDeletePaidOrder=true`가 있고 `PAID_ORDER` 외 차단이 없는 SmartBOM 단일 cart 주문에 한해서만 결제 헤더도 로컬 물리 DELETE한다. 주문/cart/보조 원장/포인트/재고를 한 InnoDB 트랜잭션으로 처리하며 외부 PG 승인 취소·환불은 호출하지 않는다. audited는 최신 `g5_shop_order_delete` 1건, reset은 0건을 남긴다. `deleteUnpaidOrder`의 `deleteExclusiveCart`+`allowPaymentEvidence` 경로. |
| 주문 보조 원장 (`g5_shop_order_data`·`g5_shop_coupon_log`·`g5_shop_coupon`·`g5_shop_personalpay`·`g5_shop_order_post_log`·`g5_shop_inicis_log`·`g5_shop_order_delete`) | 영카트 코어 | ⑩ SmartBOM 삭제 프리뷰가 od_id/oid/de_key 직접 연결 건수를 read-only 집계한다. ⑪ 결제 강제삭제 트랜잭션이 해당 주문 연결 행을 DELETE한다. 외부 PG 원장은 대상이 아니다. |
| `g5_point` · `g5_member.mb_point` | 그누보드 | ⑩ 프리뷰는 `주문번호 {odId} 결제`, `@shop_order`+rel_id, `@delivery`+`{odId},ctId` 관계의 포인트 원장 수만 집계한다. ⑪ 결제 강제삭제 시 대상 원장을 DELETE하고 코어 `delete_point` 의미대로 사용분을 남은 적립행에 환원/재배분한 뒤 각 `po_mb_point`와 회원 `mb_point`를 재계산한다. 해당 회원 원장 전체를 `FOR UPDATE`로 잠근 트랜잭션 전용 경로다. |
| `g5_member` (회원 정보·상태) | 그누보드 | sp-node 는 **관리자 API와 JWT 본인 연락처 조회에 한정**. read-only SELECT: ⑤ 견적 신청자 표시(mb_name/nick/email/hp/tel 최소 컬럼, `getMembersByIds`)와 본인 연락처(`getMemberContactRow`, 위 확장 기록) · ⑧ 회원 관리 목록/상세(컬럼 화이트리스트 — 연락처·주소·수신동의·여분필드 mb_1~9 등, 민감 컬럼(mb_password·mb_dupinfo·mb_lost_certify·mb_certify·mb_email_certify2)은 SELECT 자체 배제, `searchMembers`/`getMemberDetailRow`). **UPDATE(화이트리스트)**: ⑨-a 차단/레벨(mb_intercept_date·mb_level — 가드 3종 탈퇴/self/cf_admin 409, `setMemberIntercept`/`setMemberLevel`) · ⑨-b 회원 정보/메모 편집(mb_name·mb_nick·mb_email·mb_hp·mb_tel·mb_zip1/2·mb_addr1~3·mb_addr_jibeon·mb_memo — 가드 2종 미존재 404+탈퇴 409, **self·cf_admin 허용**(권한 공격 벡터 아님), `updateMemberInfo`/`updateMemberMemo`). 코어 정합성(adm/member_form_update.php 이식): 닉/이메일/hp 중복 거부(⑧ COUNT)·hp 하이픈 정규화·zip 3+2 분해·주소 변경 시 mb_addr_jibeon 초기화·mb_nick_date 미갱신. 화이트리스트 밖 컬럼 쓰기 금지. ⑪ SmartBOM 결제 강제삭제에서만 위 포인트 원장 재계산 결과를 mb_point에 반영. `lib/g5-db.ts` |
| `g5_config` (사이트 기본설정) | 그누보드 | sp-node 는 **관리자 회원 관리 한정 read-only SELECT** — cf_admin(최고관리자 mb_id) 1컬럼만, 차단/레벨 변경의 cf_admin 가드용 (한정 예외 ⑧, `lib/g5-db.ts` `getCfAdminId`) |
| `g5_shop_default` (쇼핑몰 기본설정) | 영카트 코어 | sp-node 는 **① 견적서 발신처 read-only SELECT**(de_admin_company_*/de_admin_info_*/de_bank_account, 견적서 발신처 표기용 — 한정 예외 ⑦ `getShopEstimateProfile`) **② 관리자 설정 사업자정보 read/write**(de_admin_* 11컬럼, 영카트 configform.php 이식 — 한정 예외 ⑱ `getBusinessInfo`/`updateBusinessInfo`) **③ 초기 설치 CLI 쓰기**(`seed-initial-data.ts` — 사업자정보 11컬럼+de_bank_use/de_bank_account 2컬럼). ⑱ write 는 11컬럼만 UPDATE(코어는 ~150컬럼 일괄, 무관 설정 미훼손). 초기 시드는 각 필드의 빈 값·영카트 설치 예시값·동일 계좌 비활성만 로컬 정본으로 갱신하고, 다른 운영값은 필드별 기본 보존(`--force-shop-defaults`만 명시적 교체). 저장 규칙(tel 검증·owner 가드·XSS 정제)은 `lib/shop-config.ts`+`routes/admin-settings.ts` |
| 회원/세션 | 그누보드 | sp-node 는 JWT 클레임으로만 **식별** (DB 직접 결합 없음 — 표시용 read-only 예외는 위 `g5_member` 행) |
| cart↔spec 관계 | **저장하지 않음** | `spec.ctId → g5_shop_cart` 조회 시점 조인으로 파생 — 동기화 로직 자체가 없어 불일치 불가능 |

> **2026-09-30 카탈로그 ㉒ — SmartBOM 결제 후 부품 확인 차액 정산(D43, `SMARTBOM_PARTNER_RFQ.md` §6.39)**:
> ① 추가결제 앵커 `sp-bom-extra`(⑲ 마켓 계약과 동형·별개 it_id — `getBomExtraAnchorItem` read-only, 카트행은
> ①② `insertQuoteOption`/`insertCartRow` 재사용, io_id=`bomx-{정산id}`, 결제 확인은 lazy 라인 검증)
> ② `reduceOrderedBomRowAmount` — **결제된 BOM 주문행 `g5_shop_cart.io_price` 감액**(FOR UPDATE: ct_id·od_id·
> io_id·현재 io_price·결제 상태 재검증) + `od_mod_history` append + `recomputeOrderMoneyOnItemChange`.
> "주문행 io_price 불변"의 유일한 명시 예외이며, 감액 → 미수 음수(과입금)가 되어야 영카트 부분취소가 열린다
> ③ `addOrderRefund` — `od_refund_price` 원자 증가 + `od_mod_history` + `recomputeOrderMoney`(⑭ 환불 기록의
> 증분판, 돈은 보내지 않는다). PHP 쪽은 `extend/sp_quote_cart.extend.php` ⑦-2 `sp_bom_extra_it_ids()` 가
> 주문서·주문 메일의 건별 렌더 union(`sp_custom_row_it_ids_in`)에 합류. 운영 반영 시 `smartbom:seed-extra-anchor` 1회.
>
> **2026-08-02 SmartBOM Case 삭제용 카탈로그 보강(HANDOFF #15)**: 위 `g5_shop_cart`
> DELETE 범위에 `deleteCartRowIfUnordered`를 추가했다. 기대한 `ct_id`+BOM `it_id`+
> `bom-{quoteId}` `io_id`와 `ct_status='쇼핑'`이 그대로인 정확한 행만 단일 DELETE로
> 지운다. 쇼핑 cart의 임시 `od_id`는 과거 주문번호와 충돌할 수 있으므로 주문 헤더 존재만으로
> 주문됨을 판정하지 않으며, checkout/연결변경으로 상태가 바뀌면 0행으로 중단한다. ⑩
> 공용 `getOrderInfoByCtId`는 안정적인 기본 주문정보만 읽고, 삭제 전용
> `getOrderDeletionInfoByCtId`가 수납 포인트·쿠폰과 주문 보조 원장/포인트/기존 백업 건수를
> 추가로 읽도록 분리했다. ⑪ `deleteUnpaidOrder`의 일반·관리자 배치 경로는 이전처럼
> `od_status='주문'` + 현금 수납·포인트 사용·쿠폰 적용 0 + `od_tno=''`만 삭제하고 cart를
> soft-delete한다. SmartBOM 배타 하드삭제는 선택적 `exclusiveCart`(ct/상품/옵션/**행 상태**)를
> 받아 주문과 전체 cart를 `FOR UPDATE`로 잠그고 형제 0과 프리뷰 상태 일치를 다시 확인한다.
> 기본은 결제 흔적에서 롤백하며, 2차 경고의 `forceDeletePaidOrder`가 있을 때만 로컬 결제 주문과
> 보조 원장·포인트를 함께 지운다. 차감 재고와 판매수량을 복구하고, audited는 최신 주문 백업
> 1건, reset은 백업 0건을 남긴다. 외부 PG 승인취소/환불은 이 경로의 스코프 밖이다.

## 6. 왜 이 구조인가 (요약된 결정 근거)

- **스냅샷 모델이 열쇠**: 영카트 cart/order 는 담는 시점 값을 복사하고 이후 상품을 다시 보지 않는다
  (`shop/cartupdate.php:291`). 그래서 "임의 가격의 행"을 밀어 넣어도 결제·정산·취소가 전부 정상 —
  인쇄·명함 등 주문제작형 영카트 사이트들의 검증된 패턴
- **cart 삭제는 훅 없이 흡수**: cart 행은 주문되면 삭제가 아니라 `ct_status='주문'` 이 된다.
  관계를 저장하지 않고 파생하므로 동기화 로직이 없고, 사용자가 cart 에서 지운 경우만
  조회 시점 지연 반영으로 보관함에 수거된다(기법 #10) — "삭제해도 견적은 유실되지 않는다"
- **한 건은 한 화면에만 (독립 모델)**: 견적관리 = 순수 견적, 장바구니·주문내역 = 담긴 이후,
  보관함 = 삭제분. 같은 건이 두 화면에 겹쳐 보이면 상태 동기화 문제가 UI 로 번지므로
  소속을 배타적으로 갈랐다. 두 화면의 카드 표현은 통일(공통 해부 + 뱃지/가격 자리만 상태 표현)
- **견적관리는 sp-php**: 사용자 노출 페이지는 결제 연계(세션·orderform)가 있는 PHP 영역이
  자연스러워 sp-vue 안을 폐기하고 `spcb/pages/`(코어 밖 커스텀)로 구현 — 레거시 `estimate_*` 는
  코어가 아닌 레거시 커스텀이라 subtree 에 없고, EAV 전제라 이식 가치도 없음
- 전체 결정 이력(폐기안 포함)은 `HANDOFF.md` 6장 결정 로그

## 7. 현재 상태와 남은 것

**동작 검증 완료 (2026-07-02, 실브라우저)**: 로그인 → 거버 업로드 → [주문하기] →
cart.php 에 "Standard PCB · <파일명>" 행 + 견적가 표시.

**2026-07-03 갱신**:
- 가격 엔진 **라이브 패리티 확립** — 가격 불일치의 원인이 가격표 스냅샷 드리프트로 판명
  (라이브는 관리자가 수시 조정). 라이브 표 동기화 + 실측 47케이스 패리티 테스트로 판매가·
  제작일·무게·eta 전항목 일치. eta 도 레거시 실동작(달력일+주말보정)으로 정정
- spec 파일 개수 키 **differentDesign 통일** — 거버 어댑터(`toProjectPayload.ts`)의
  `differentDesign→diffDesign` 역행 매핑 제거. ⚠ 이 키가 빠지면 "0원 → rfq(견적 대기)"로
  빠진다(실사고 있었음 — `docs/pricing-engine-parity.md` 증상 노트)
- **견적관리 완성** — `/shop/quotes`: cart 카드 문법 통일(썸네일·사양요약 `optionSummary`),
  수량 인라인 재견적, [바로 주문](행 단위 `ct_select`), 툴바 [선택삭제]/[비우기].
  cart 견적 행의 [선택사항수정] 선형 곱 버그는 테마 스킨 분기로 차단(기법 #8)
- **지난 견적 보관함** — `/shop/quotes/archive` + 독립 모델(3장 ⑤): 장바구니 삭제는
  lazy reconcile 로 수거, 보관함 [영구 삭제]는 실파일 선삭제 → DB 파기(멱등 재시도)
- **관리자 견적 관리** — `/app/admin/quotes` (sp-vue 첫 실기능, 기존 "남은 것 ②③" 구현):
  전 사용자 목록(상태 탭+카운트·회원ID/프로젝트명 검색·기간·카테고리·보관함 토글·오프셋
  페이지네이션) + 상세 드로어(사양 전체·거버 원본 다운로드·견적 스냅샷·신청자) +
  **가격 확정 rfq→quoted**(priced 수동 조정·quoted 재확정 포함 — `finalPrice`/`pricedBy`/
  `pricedAt` 기록, 담김(cart)·주문됨(ordered)은 409 거부). 서버 경계는 신규 `requireAdmin`
  데코레이터(JWT `isAdmin` 클레임 — 첫 사용). 확정가는 기존 `finalPrice ?? autoPrice`
  우선순위를 타고 사용자 견적관리·담기·주문 금액에 즉시 반영된다. 신청자 표시를 위해
  g5 한정 예외에 ⑤ `g5_member` read-only SELECT 추가(5장). rfq 대기 수 뱃지는 관리자
  **사이드바**에 구현. 관리자 목록 GET 은 lazy reconcile 을 하지 않는다(읽기가 타 사용자
  데이터를 변경하지 않도록 — 유령 건은 가격 확정 시도 시점에 정리·409).

- **장바구니 인라인 수량변경** — `theme/sp-lite/shop/cart.php`: 견적 행을 건별(ct_id)
  카드로 분리하고 수량 입력 → `PATCH /:id` 서버 재견적 → 담긴 cart 행 동기화(io_price/
  ct_option/옵션 행). 주문·삭제도 ct_id 단위 sp-node(`/order`·`DELETE /:id`). 담긴 상태의
  PATCH/DELETE 거부(IN_CART)는 제거하고 재견적 시 rfq 로 떨어지는 수량만 거부
  (REQUOTE_RFQ_IN_CART). 카드 보강 데이터는 신규 `GET /pcb-projects/cart-items`
  (ct_id별 실수량·projectId·거버 썸네일). g5 쓰기 한정 예외에 ⑥(cart 행 UPDATE/DELETE) 추가.
  ⚠ 실브라우저 end-to-end 재검증 미완(코드/타입체크/lint 통과 기준).

**2026-07-04 갱신**:
- **견적 수신처 회사명 2층 구조** — 관리자 견적서(A4) 수신처 "회사명"이 저장 없는 수기
  입력뿐이던 문제를 2층으로 해결. ① `SpOrderSpec.companyName`(문서 스냅샷 — 견적서에
  박제) ② `SpMemberProfile`(회원별 기본값 — 관리자가 저장하면 기억해 같은 회원의 다음
  견적서에 프리필). 해석 규칙(서버 공통) = `스냅샷 ?? (회원이면)프로필`. 신규 `PATCH
  /api/admin/pcb-projects/:id/company-name`(빈 값=스냅샷 삭제, 값+회원이면 프로필 upsert;
  삭제는 프로필 불변). /price 와 달리 **status/cart 가드 없음**(회사명은 문서 메타데이터라
  담김·주문·보관 무관). 상세·estimate GET 응답에 해석값 `companyName` 추가, 드로어 신청자
  카드에 회사명 저장 UI, 견적서 시트 `recipientCompany` 프리필. 레거시 여분필드(mb_1/mb_2)
  해킹을 반복하지 않기로 한 결정(2026-07-04)의 신규 구현. 마이그레이션은 공유 DB drift 로
  `migrate dev` 가 전체 reset 을 요구하므로 추가 전용 migration.sql + `migrate deploy` 로
  적용(결정 로그 7 관례 — `HANDOFF.md`). ⚠ 사용자측 신청 폼 수집은 다음 단계.
- **관리자 회원 관리** — `/app/admin/members` (sp-vue): 레거시 `/adm/member_list.php` 를 sp-vue
  로 재구성(디자인·노출 필드는 답습하지 않음). 전 회원 목록(상태 탭 **배타 집계**(정상/차단/
  탈퇴)·통합검색(아이디/이름/닉네임/이메일/휴대폰, **LIKE 특수문자 escape**)·가입일 기간·정렬
  (가입일↓/최근접속↓)·오프셋 페이지네이션) + 상세 드로어(연락/주소·수신동의·이메일 인증일·
  **레거시 사업자 정보**(mb_1~9 라벨 복원 read-only)·관리자 메모·최근 견적 5건 + [견적 관리에서
  검색] + [그누보드 관리자에서 열기]) + **sp 프로필 회사명 저장**(2층 구조의 프로필층 — 저장 시
  ['admin','quotes']까지 무효화해 견적 관리 해석값 연동) + **관리 작업 g5 쓰기 2종**: 차단/해제
  (mb_intercept_date=KST 오늘 YYYYMMDD)·레벨 변경(mb_level 1~10). 가드 3종(탈퇴 409 LEFT_MEMBER /
  자기 자신 409 SELF_FORBIDDEN / cf_admin 계정 409 ADMIN_PROTECTED, 이 순서). g5 한정 예외에 ⑧
  (g5_member·g5_config read-only SELECT — 민감 컬럼(비밀번호·dupinfo·인증)은 SELECT 자체 배제)·
  ⑨(g5_member 2컬럼 UPDATE)를 추가(5장). 삭제·본인확인·포인트·엑셀·일괄수정·회원 추가는 그누보드
  관리자(/adm 병행 존속)에 위임(드로어 링크). 운영 커스텀 컬럼(mb_partner_auth, mb_11~20)은 로컬
  신설 DB 에 없어 참조 안 함. 차단 즉시효력: PHP 는 매 요청 intercept 검사로 즉시, sp JWT 는 최대
  10분 잔존 후 me.php 재발급 거부(수용). `kstDateStr` 은 `lib/kst.ts` 로 추출해 견적서 라우트와 공유.

남은 것(우선순위): ① 전 메뉴 실전송 검증(standard 만 완료) ② rfq 대기 수 **사용자측**
sp-php 헤더 뱃지(관리자 사이드바 뱃지는 구현됨) + quoted 견적의 사용자발 재견적 요청
플로우 ③ **사용자측 신청 폼 회사명 수집** — 거버 제출/신청 시 회사명을 받아 `SpMemberProfile`
프로필로 프리필·최종 기억(관리자측 2층은 구현됨, 수집 진입점만 남음) ④ 파일 삭제 API 접근
제한(5장 ⚠) ⑤ 운영 전환(거버 prod 분기·운영 nginx `/api`) — 상세 체크리스트는 `HANDOFF.md` 7장.

## 8. 관련 파일 색인

| 역할 | 위치 |
|---|---|
| 인증 브리지 | `samplepcb-web/spcb/api/me.php` |
| 담기·목록·주문·재견적·삭제 API | `samplepcb-web-mono-app/apps/api/src/routes/pcb-projects.ts` |
| 견적관리 페이지 | `samplepcb-web/spcb/pages/quotes.php` (`/shop/quotes` — 루트 `.htaccess` 라우팅) |
| 지난 견적 보관함 | `samplepcb-web/spcb/pages/quotes-archive.php` (`/shop/quotes/archive`) |
| 장바구니 테마 스킨 | `samplepcb-web/theme/sp-lite/shop/cart.php` (견적 행 분기) · `css/default_shop.css` |
| 가격 엔진 (+골든 테스트) | `…/apps/api/src/pricing/engine.ts` · `engine.test.ts` · `pricing-data.json` |
| 가격 패리티 (실측 대조) | `…/apps/api/src/pricing/legacy-parity.test.ts` · `__fixtures__/legacy-pricing-goldens.json` · `docs/pricing-engine-parity.md` |
| 가격표 동기화·캡처 | `…/apps/api/src/scripts/sync-pricing-data.ts` · `capture-legacy-pricing-goldens.ts` (`pnpm pricing:sync` / `pricing:capture`) |
| 거버 payload 어댑터 | `samplepcb_gerber/apps/view/src/ResultPanel/toProjectPayload.ts` (별도 repo) |
| 파일서버 클라이언트 | `…/apps/api/src/lib/file-server.ts` |
| g5 접근(한정 예외) | `…/apps/api/src/lib/g5-db.ts` |
| 관리자 견적 관리 API | `…/apps/api/src/routes/admin-pcb-projects.ts` (가드: `plugins/auth.ts` `requireAdmin`) |
| 관리자 견적 관리 화면 | `…/apps/web/src/pages/admin/AdminQuotes.vue` · `components/admin/Quote*.vue` · `admin/useAdminQuotes.ts` |
| 관리자 회원 관리 API | `…/apps/api/src/routes/admin-members.ts` (가드: `requireAdmin` · g5 접근: `g5-db.ts` 예외 ⑧⑨) |
| 관리자 회원 관리 화면 | `…/apps/web/src/pages/admin/AdminMembers.vue` · `components/admin/Member*.vue` · `admin/useAdminMembers.ts` |
| 관리자 주문내역 API (읽기+쓰기) | `…/apps/api/src/routes/admin-orders.ts` (가드: `requireAdmin` · g5 접근: `g5-db.ts` 예외 ⑫ 읽기·⑬ 상태 전이/삭제·⑭ 상세 편집 · 순수 로직 테스트 `g5-db.test.ts`·`order-edit.test.ts`: WHERE 빌더·`computeOrderMoney`·`orderTransitionGuard`·`matchDeliveryRows`·`phpRound`·`resolveOrderSort`·`orderInfoBodyToFields`·`resolveItemCancelSkip`·`resolveForceStatusStock`·바디 refine). 엑셀 배송: `GET/POST /orders/delivery-excel`(업로드 파일 파트명 `file` 고정). 상세 편집: `PATCH /orders/:odId/info·/memo·/receipt`(무통장 409), 인쇄 `GET /orders/:odId/print`(상세+발신처). 카트행 취소/반품/품절: `PATCH /orders/:odId/items/status`(무통장 409, ct 단위 processed/skipped, ⑮). 임의 상태 변경: `PATCH /orders/:odId/force-status`(target+delivery?, HAS_POINT 409, ⑯) |
| PCB 주문·결제 워크큐·취소 | 목록 `GET /pcb-orders`는 `od_id` 단위 카운트·페이지네이션 후 같은 주문의 PCB 줄을 펼친다. `g5-db.ts`가 카트 `io_type/io_price/ct_price/ct_qty` 줄 금액과 주문 `od_cart_price/od_cancel_price/쿠폰/배송비/od_receipt_price/od_receipt_point/od_refund_price/od_misu`를 읽어 주문 결제대상·순결제를 파생한다. 취소는 `GET /pcb-orders/:specId/cancel-preview`·`POST /pcb-orders/:specId/cancel`; `lib/pcb-order-cancel.ts`가 결제·발주 정책을 판정하고 ⑮를 `requireUnpaidBankTransfer`·`historyReason` 옵션으로 재사용한다. 화면은 `AdminPcbOrders.vue`·`AdminPcbCase.vue`와 공용 `PcbOrderCancelModal.vue`. PG/수납 주문은 `/adm/shop_admin/orderform.php`로 위임한다. |
| 주문 편집 매퍼(순수) | `…/apps/api/src/lib/order-edit.ts` (`orderInfoBodyToFields` — AdminOrderInfoBody→OrderInfoFields 화이트리스트, jibeon 패스스루) |
| 엑셀 배송처리 (다운로드/업로드) | `…/apps/api/src/lib/delivery-excel.ts` (exceljs — `buildDeliveryWorkbook`/`readDeliverySheet`/`extractDeliveryRowsFromMatrix`·`csvSafeCell`·`printAddress`. 테스트 `delivery-excel.test.ts`: 헬퍼 + build→read→extract 라운드트립) · 대상 조회 `g5-db.ts` `getDeliveryExcelRows`(⑫) |
| 주문 알림 브리지 (PHP) | `samplepcb-web/spcb/api/order-notify.php` (`POST /spcb/api/order-notify` — 서비스 JWT(svc:'sp-node') 검증 후 커스텀 메일 템플릿 `adm/shop_admin/ordermail.inc.php` 재사용·SMS conv_sms_contents 미러. dryRun 프리뷰 지원) · 서명 검증 `spcb/lib/jwt.php` `spcb_jwt_decode` |
| 주문 알림 브리지 클라이언트 (Node) | `…/apps/api/src/lib/php-bridge.ts` (`notifyOrderEvent` — 서비스 JWT `fastify.jwt.sign`, 타임아웃 10s, 실패는 'failed' 로 삼킴 → 전이 성공 불변) |
| KST 날짜 유틸(공유) | `…/apps/api/src/lib/kst.ts` (`kstDateStr` 견적서·`kstTodayYmd` 차단일·`kstDateTimeStr` 배송 시각) |
| 사양 요약 공용 헬퍼 | `…/apps/api/src/lib/option-summary.ts` (`buildOptionSummary` — cart·사용자·관리자 표기 통일) |
| DB 스키마 | `…/apps/api/prisma/schema.prisma` (sp_quote/sp_order_spec/sp_file) |
| 요청 계약 | `…/packages/api-contract/src/schemas/pcb-project.ts` · `auth.ts` · `admin.ts`(견적 관리) · `members.ts`(회원 관리) |
| 필수 초기 데이터 시드 | `…/apps/api/src/scripts/seed-initial-data.ts`(템플릿 5종+사업자정보+무통장 설정) · `seed-template-items.ts`(템플릿 단독 호환) · 판단/테스트 `lib/shop-default-seed.ts`·`shop-default-seed.test.ts` |
| 거버 제출부 | `samplepcb_gerber/apps/view/src/ResultPanel/submit.tsx` (별도 repo) |
