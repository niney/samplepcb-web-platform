// 로컬/운영 그누보드(영카트) DB — sp-node 의 모든 g5_* 접근은 이 파일로 일원화한다.
//
// 방침(2026-07-04 개정, HANDOFF 결정 로그 #11): sp-php 에서 이 프로젝트 업무에 필요한
// 기능은 sp-vue/sp-node 모노레포로 **점진 마이그레이션**한다 — g5 읽기/쓰기는 "원칙
// 금지"가 아니라 **규율된 확장** 대상이다. 규율 4가지:
//   (1) 접근 일원화 — g5 는 이 파일의 함수로만(mysql2). Prisma 는 sp_* 전용. sp_* 와 **한 번에** 저장해야 할 때만
//       이 파일의 함수에 Prisma 트랜잭션의 연결(g5ConnOfTx)을 준다 — 문장은 그래도 이 파일에만 둔다(㉓).
//   (2) 아래 접근 카탈로그를 함수·컬럼 단위로 전수 유지(무엇을 읽고 쓰는지 기록).
//   (3) 코어 정합성 — 그누보드/영카트가 병행 동작하므로 쓰기 추가 시 코어 부수효과
//       (회원삭제 8테이블 연쇄·수신동의 agree_log·포인트 g5_point 연동 등)를 확인하고,
//       단순 UPDATE 로 재현 안 되는 도메인은 그 로직까지 이식할 것.
//   (4) 카탈로그 확장 시 HANDOFF 결정 로그 + GERBER_ORDER_FLOW 5장 동시 갱신.
//
// 접근 카탈로그(결정 로그 #6 계열):
// ① g5_shop_cart INSERT ② g5_shop_item_option INSERT(견적 옵션 행)
// ③ 템플릿 상품/카트 파생 SELECT ④ g5_shop_cart ct_select/ct_select_time
// UPDATE(주문 선택 플래그 — 바로 주문) ⑤ g5_member read-only SELECT(관리자
// 견적 관리의 신청자 표시 + 본인 연락처 조회 — 최소 컬럼, 쓰기 절대 금지).
// getMemberContactRow: mb_name·mb_email·mb_hp·mb_tel·mb_2 SELECT, JWT mbId 로 한정하고
// mb_leave_date·mb_intercept_date 로 탈퇴·차단 회원을 제외. ⑥ g5_shop_cart 견적 행
// UPDATE(io_id/io_price/ct_option — 담긴 견적 수량 변경 시 재견적 동기화)·DELETE
// (장바구니에서 견적 행 제거 — ct_id 단위. Case 강제삭제는 ct_id+기대 it_id/io_id+
// ct_status='쇼핑'을 단일 DELETE로 가드. 코어 cartupdate 는 it_id 단위라 같은
// 템플릿 견적이 뭉텅이로 처리되므로 ct_id 정밀 조작이 필요) ⑦ g5_shop_default
// read-only SELECT(관리자 견적서의 발신처 정보 — 회사명·대표·주소·연락처·담당자·
// 결제계좌 컬럼만, 쓰기 절대 금지) ⑧ g5_member·g5_config read-only SELECT(관리자
// 회원 관리의 목록/검색/카운트/상세 — 컬럼 화이트리스트만; mb_password·mb_dupinfo·
// mb_lost_certify·mb_certify·mb_email_certify2 등 인증·비밀번호 컬럼은 SELECT 목록에서도
// 절대 제외, g5_config 는 cf_admin 1컬럼만. 회원 정보 편집의 중복 검사(mb_email·mb_nick·
// mb_hp COUNT)도 ⑧ 범위) ⑨ g5_member UPDATE — (a) 차단/레벨: mb_intercept_date·mb_level
// (가드 3종: 탈퇴 409 / 자기 자신 409 / cf_admin 계정 409) · (b) 회원 정보/메모 편집:
// mb_name·mb_nick·mb_email·mb_hp·mb_tel·mb_zip1·mb_zip2·mb_addr1·mb_addr2·mb_addr3·
// mb_addr_jibeon·mb_memo (가드 2종: 미존재 404 + 탈퇴 409 만 — self·cf_admin 허용, 권한
// 공격 벡터가 아니라 차등). 코어 정합성(adm/member_form_update.php): 닉/이메일/hp 중복
// 거부·hp 하이픈 정규화·zip 3+2 분해·주소 변경 시 mb_addr_jibeon 초기화·mb_nick_date
// 미갱신. 화이트리스트(updateMemberInfo 맵) 밖 컬럼 쓰기 금지.
// ⑩ g5_shop_order·g5_shop_cart 및 주문 보조 원장 read-only SELECT(관리자 견적 삭제 프리뷰 — 주문됨 견적이
// 묶인 주문의 결제상태·수납액·PG거래·같은 주문의 다른 견적 파악: od_status·od_receipt_price·
// od_receipt_point·od_refund_price·od_cart_coupon·od_coupon·od_send_coupon·od_cart_price·
// od_cancel_price·od_send_cost·od_send_cost2·od_settle_case·od_tno·od_pg·od_misu·od_tax_mny·
// od_vat_mny·od_free_mny(`getOrderHeadersLite` 주문 세액·결제대상·순결제 표시) +
// od_memo(`getOrderHeadersLite` PCB Case 주문자 전하실 말씀 표시) +
// od_receipt_time(`getOrderHeadersLite` SMT 작업지시서의 매출일자 = 결제 확인일) +
// od_name·od_email·od_tel·od_hp·mb_id(`getOrdererContactByOdId` PCB·BOM Case 주문자 표시) +
// od_b_name·od_b_tel·od_b_hp·od_b_zip1/2·od_b_addr1~3(`getOrderHeadersLite` SmartBOM
// 고객 배송 워크큐의 주문 시점 수령인·배송지·배송 메일 수신처 표시) +
// cart od_id/ct_status/it_id/it_name/io_id/io_type/io_price/ct_price/ct_qty. 완전삭제 프리뷰에 한해 g5_shop_order_data·
// g5_shop_coupon_log·g5_shop_coupon·g5_shop_personalpay·g5_shop_order_post_log·
// g5_shop_inicis_log·g5_shop_order_delete·g5_point의 od_id/oid/de_key/주문 관계키별 건수도 읽는다).
// ⑪ g5_shop_order 주문 삭제(관리자 견적 완전삭제 — 기본은 코어 adm/shop_admin/orderlistdelete.php
// 이식+레이스 강화: od_status='주문'만, g5_shop_order_delete 백업(serialize) → 보호 WHERE를 둔
// g5_shop_order DELETE → g5_shop_cart ct_status='삭제'. 결제완료(상태 전이·수납액·포인트/쿠폰 수납·PG tno)는 PG환불 취소
// 도메인이라 기본 차단. 단일 Case 전용 명시적 force 경로만 InnoDB 트랜잭션에서 대상
// ct_id+it_id+io_id+ct_status와 형제 부재를 FOR UPDATE로 재검증한 뒤 결제 주문도 물리삭제한다.
// 이때 g5_shop_order_data·coupon_log·coupon·personalpay·order_post_log·inicis_log와 주문 포인트
// 원장을 함께 삭제하고, 포인트 사용 배분/회원 합계·차감 재고·it_sum_qty를 복구한다. 외부 PG
// 거래 취소/환불은 수행하지 않는다. audited면 최신 order_delete 백업 1건, reset이면 백업 0건.
// 코어 정합성(규율 3): 일반 주문 삭제는 미입금·백업·cart 소프트 삭제를 그대로 유지하며,
// 결제 강제삭제는 SmartBOM의 배타 단일 cart에만 별도 허용한다.
// ⑫ g5_shop_order·g5_shop_cart read-only SELECT(관리자 주문내역 — adm/shop_admin/orderlist.php
// 이식. 목록/상세/카운트/누적주문수, **읽기 전용**. 쓰기(상태 전이·삭제)는 별도 WP). 함수:
// searchOrders(목록+배타 counts), getOrderRow(상세 헤더), getCartRowsByOdId(카트 라인),
// getMemberOrderCounts(누적주문수 배치), getDeliveryExcelRows(엑셀 배송처리 대상 —
// orderdeliveryexcel.php 이식: od_status='준비' AND od_misu=0, od_id desc, 받는분 연락처·주소
// 포함). 목록 cartCount는 실제 g5_shop_cart를 일반 상품 distinct it_id + 커스텀 행별로 집계해
// 과거 od_cart_count 오저장을 표시 시 보정한다. WHERE 조립은 순수 함수 buildOrderListWhere/
// buildOrderBaseConds/buildOrderTabCond(파라미터 바인딩, 문자열 보간 없음 — qField·정렬 컬럼은
// 화이트리스트 상수). 컬럼: 목록은 ORDER_LIST_COLUMNS, 상세는 ORDER_DETAIL_COLUMNS(둘 다
// 화이트리스트). **민감 컬럼 od_pwd·od_cash·od_cash_info 는 SELECT 에서 절대 제외**. 날짜는
// KST native 문자열(DATE_FORMAT), zero-date 는 NULLIF→null. 쓰기 없음.
// 운영 전용 커스텀 컬럼(mb_partner_auth, mb_11~mb_20)은 로컬 신설 DB 에 없어 참조 금지.
// ⑬ g5_shop_order·g5_shop_cart·g5_shop_item·g5_shop_item_option 쓰기(관리자 주문 상태 전이·
// 선택삭제 — adm/shop_admin/orderlistupdate.php·orderlistdelete.php 이식). 함수·컬럼·가드:
//   • setOrdersReceipt   주문→입금: change_status(od_status/ct_status='입금' WHERE ='주문') +
//       order_update_receipt(od_receipt_price=od_misu·od_misu=0·od_receipt_time=NOW WHERE od_status
//       ='입금'). 가드: 현재 od_status='주문' AND od_settle_case='무통장'(무통장만 관리자 수동 입금).
//   • setOrdersPreparing 입금→준비: change_status(='준비' WHERE ='입금'). 가드: 현재 '입금'.
//   • setOrdersDelivery  준비→배송: order_update_delivery(od_delivery_company·od_invoice·
//       od_invoice_time UPDATE WHERE od_status='준비' + 카트 행 재고차감 loop: !ct_stock_use 면
//       subtract_io_stock(io_id 있으면 g5_shop_item_option.io_stock_qty-=ct_qty, 없으면 g5_shop_item.
//       it_stock_qty-=ct_qty)·ct_stock_use=1) + change_status(='배송' WHERE ='준비'). 가드: 현재 '준비'
//       + 운송장 3필드(회사·번호·시각). 견적 행은 io_id=quoteId 로 per-quote 옵션 행(9999999)만 감소.
//   • setOrdersComplete  배송→완료: change_status(='완료' WHERE ='배송') + it_sum_qty 갱신(주문의
//       '완료' 카트 각 it_id 에 대해 전 주문 통틀어 SUM(ct_qty) '완료' 를 g5_shop_item.it_sum_qty 에
//       기록 — 판매 통계, 공유 템플릿 무해). 가드: 현재 '배송'.
//   • deleteOrders       미입금 선택삭제: ⑪ deleteUnpaidOrder 배치화(od 루프). 가드: od_status='주문'.
//   • 공통: 전이 성공 후 recomputeOrderMoney(get_order_info :1745-1795 미러) — g5_shop_order
//       od_misu·od_tax_mny·od_vat_mny·od_free_mny·od_send_cost UPDATE. **send_cost·od_coupon·
//       od_send_coupon 은 저장값 재사용**(상태 전이는 get_sendcost/쿠폰 산식의 상태 WHERE 집합
//       쇼핑~완료 내부 이동이라 불변 — get_sendcost/쿠폰테이블 포트는 미이식, 갭 기록). 순수
//       산식은 computeOrderMoney(테스트 대상). 상태·금액 UPDATE 는 전부 WHERE od_id AND od_status
//       (가드 원자성 — 읽고-쓰기 레이스 방지). 시각은 NOW()(기존 파일 관례; DB 세션 tz=KST 면
//       코어 G5_TIME_YMDHIS 와 동등). **코어 change_status 는 od_mod_history 를 append 하지 않는다**
//       (이력은 주문 생성 orderform 에서만 기록 — 상태 전이 흐름엔 이력 append 없음).
// ⑭ g5_shop_order 상세 편집 UPDATE(관리자 주문 편집 — adm/shop_admin/orderformupdate.php·
// orderformreceiptupdate.php 이식). 함수·컬럼:
//   • updateOrderInfo — 주문자/받는분/배송지/희망일 화이트리스트 동적 SET(od_name·od_email·
//       od_tel·od_hp·od_zip1/2·od_addr1~3·od_addr_jibeon·od_b_* 동형·od_deposit_name·od_hope_date).
//       화이트리스트 밖 컬럼 쓰기 불가. jibeon 은 코어처럼 패스스루(⑨-b 회원과 달리 addr 변경 시
//       미초기화). 상태 무관(코어 동일). zip 은 FE 가 zip1/zip2 분리 전송(코어는 합본 분해).
//   • updateOrderShopMemo — od_shop_memo 평문(주문자 요청 od_memo 는 비대상).
//   • updateOrderReceipt — 무통장 입금 조정 od_receipt_price·od_receipt_time·od_deposit_name
//       (원자 가드 WHERE od_settle_case='무통장') + recomputeOrderMoney. 코어 receiptupdate 의
//       배송/에스크로/재고/상태전이/메일 부수효과는 스코프 밖(WP3 전이·배송이 담당 — 갭 기록).
//   • updateOrderRefund — 환불 처리 **기록**(여정 10호) od_refund_price(누계) + od_mod_history
//       append("{KST} {actor} 환불 {금액}원 기록") + recomputeOrderMoney. 컬럼·의미는 코어
//       orderform.php '결제취소/환불 금액' 입력란과 동일(/adm 과 같은 값을 본다). 결제수단
//       가드 없음 — 과입금은 수단을 가리지 않고 생기고, 여기 쓰는 것은 PG 취소 실행이 아니라
//       사실 기록이다. **돈을 보내지 않는다**(실행은 결제사·계좌에서 사람이 한다).
//   • 인쇄(GET .../print)는 읽기 전용 — getOrderRow(⑫)+getShopEstimateProfile(⑦) 조합, 신규 쓰기 없음.
// ⑮ 카트행 단위 취소/반품/품절(관리자 — adm/shop_admin/orderformcartupdate.php 이식, 무통장 한정).
// setOrderItemsStatus(odId, ctIds, target, actor, ip, options?) — ct 단위 독립 처리. 컬럼·부수효과:
//   • g5_shop_cart UPDATE(원자 가드 WHERE ct_id AND ct_status=현재): ct_status=target·ct_stock_use=0·
//       ct_point_use=0·ct_history=CONCAT("\n{target}|{actor}|{KST}|{ip}"). 이미 취소류/미소속/포인트
//       딸린 행은 skip(ALREADY_CANCELLED/NOT_IN_ORDER/HAS_POINT).
//   • 재고 복원(restoreStock=add_io_stock 미러): ct_stock_use=1(배송 후 차감) 행만 — io_id 있으면
//       g5_shop_item_option.io_stock_qty+=ct_qty, 없으면 g5_shop_item.it_stock_qty+=ct_qty. 차감 안 된
//       행(주문/입금/준비)은 복원 없음. **claim-first**(상태 UPDATE 성공 후 복원 — 레이스 이중복원 방지).
//   • g5_shop_item it_sum_qty 재계산(영향 it_id 별 '완료' SUM).
//   • 전량 취소류(총=취소류 카운트) → g5_shop_order od_status='취소' + od_mod_history CONCAT
//       ("{KST} {actor} 주문{target} 처리\n"). **orderformcartupdate 는 od_mod_history 를 append 한다**
//       (WP3 상태전이 change_status 와 다른 지점 — 여기선 append).
//   • 미수금/취소금액 재계산 recomputeOrderMoneyOnItemChange(WP3 recomputeOrderMoney 와 별개 —
//       전이 경로 회귀 방지): 활성/취소류 카트 집계로 od_cart_price(활성+취소)·od_cart_coupon(활성 cp)·
//       od_cancel_price(취소류)·od_misu·od_tax_mny·od_vat_mny·od_free_mny 재계산(computeOrderMoney 재사용).
//       **od_send_cost·od_coupon·od_send_coupon 은 저장값 재사용**(WP3 갭과 동일 — get_sendcost/쿠폰테이블
//       포트 미이식; PCB 는 쿠폰 미사용이라 무영향, 차등배송이면 send_cost 드리프트 가능 — 캐베앗 유지).
//   • PCB 주문·결제 취소는 options.requireUnpaidBankTransfer 로 주문 헤더를 FOR UPDATE 잠근 뒤
//       주문='주문'·수납액=0·무통장을 다시 확인하고 카트·금액·헤더·이력을 한 트랜잭션으로 처리한다.
//       options.historyReason 은 구분자를 정제해 od_mod_history 에 기록(부분취소도 주문 헤더 이력 유지).
//   • **포인트 복원(delete_point) no-op**: PCB 카트행은 ct_point=0(insertCartRow)이라 코어 조건 미발동.
//       g5_point 원장 캐스케이드 포트는 미이식 — ct_point>0 행은 HAS_POINT 로 skip(구주문 유입 안전판,
//       PHP 관리자로 위임). PG 취소 분기(코어 190-336)는 무통장 guard(라우트 409)로 제외.
// ⑯ 주문 임의 상태 변경(관리자 드로어 — orderformcartupdate.php 정상 상태 분기 이식, ⑮ 취소류의 짝).
// setOrderForceStatus(odId, target, delivery?, actor, ip) — 주문 라인(쇼핑/삭제 제외)
// ct_status=target + od_status=target. 대상 라인 집합은 **target 방향으로 갈린다**(여정 10호 X10 교정,
// resolveForceStatusLineStatuses 순수 판정): 역방향 '주문' 은 **취소류 포함** — 취소류 행 → '주문' 이
// **un-cancel**(코어 정상 분기가 담당)이라 전량취소 주문 되살리기·재고 점유 해제(정리 경로)가 이걸 쓴다.
// 전진(입금·준비·제작·배송·완료)은 **취소류 제외** — 부분 취소 주문의 [배송 처리] 한 번에 취소 줄까지
// '배송'이 되어 od_cancel_price 가 0 으로 소멸하던 것을 막는다(그 화면엔 줄 선택이 없어 서버가 가른다).
// 전진 target 인데 대상 라인이 하나도 없으면(=전량 취소 주문) 아무것도 쓰지 않고 NO_ACTIVE_LINES 반환
// (od_status 만 올라가 카트행과 어긋나는 것을 막는다 — 되살리려면 '주문' 으로 먼저 되돌린다).
// 스톡 앵커(resolveForceStatusStock 순수 판정): 배송/완료 진입 시 미차감 행 차감(취소 행은 이제
// 전진 대상이 아니라 애초에 안 건드린다 — 차감·복원이 양쪽 다 없어 대칭)
// (adjustStock -ct_qty)·주문 역방향 시 차감 행 복원(+ct_qty)·그 외 무변화. it_sum_qty 는 코어 조건의
// 정상 부분집합 {주문,완료} 만 재계산. 금액은 recomputeOrderMoneyOnItemChange(⑮) 재사용. od_mod_history
// append 없음(코어 정상 분기 미기록). **결제수단 가드·운송장 요구 없음**(코어 정상 분기 무검사 —
// 임의 변경 허용). delivery 는 target='배송' 제공 시만 운송장 반영(계약 필드 존중). 포인트 딸린 활성
// 행(ct_point>0)은 HAS_POINT 로 전체 거부(⑮와 동일 안전판, PCB 미발생). claim-first 원자 가드.
// ⑱ g5_shop_default 사업자정보 read/write (관리자 설정 > 사업자정보 —
// adm/shop_admin/configform.php·configformupdate.php 의 "사업자정보" 섹션 이식).
// read getBusinessInfo: de_admin_company_name/owner/saupja_no/tel/fax · de_admin_tongsin_no ·
//   de_admin_buga_no · de_admin_company_zip/addr · de_admin_info_name/email 11컬럼 SELECT(LIMIT 1).
// write updateBusinessInfo: 위 11컬럼만 UPDATE(코어 configformupdate.php:273 은 ~150컬럼을 일괄
//   UPDATE 하지만 우리는 11컬럼 한정 — PHP 관리자 병행 시 결제/PG/SMS 무관 설정 미훼손, 코어보다
//   안전). WHERE 없음(g5_shop_default 는 설치 후 항상 1행인 싱글턴).
// 코어 정합성(규율 3): 저장 전 부수 규칙 3종을 라우트(routes/admin-settings.ts)가 강제한다 —
//   (1) de_admin_company_tel 은 isValidCallback(lib/shop-config.ts, check_vaild_callback 이식)
//       통과 필수(SMS 발신번호 겸용), 실패 400. (2) de_admin_company_owner 공백이면 저장 전체
//       거부(코어는 설정유실 방지 silent 리다이렉트 — API 는 400 으로 명시화). (3) 11필드
//       cleanXssTags(lib/shop-config.ts, clean_xss_tags 이식) 정제 후 저장. addslashes/
//       stripslashes 는 mysql2 파라미터 바인딩이 대체하므로 미이식.
// ⑦ getShopEstimateProfile(read-only 발신처, bankAccount 포함 8컬럼)과 컬럼 일부 겹치나
//   목적·쓰기여부가 달라 분리(⑱은 writable, businessNo/fax/mailOrderNo/bugaNo 4컬럼 더 가진 상위집합).
// (번호: ⑰은 2026-07-05 PCB 제작단계 작업이 ACTIVE_ORDER_STATUSES SSOT 로 선점 — GERBER_ORDER_FLOW
//  갱신 로그 참조. 미커밋 병존 작업이라 사업자정보는 ⑱로 매긴다.)
// ⑲ 재능마켓 2차 계약 결제(영카트 재사용) 지원 — g5_shop_item·g5_shop_cart read/write. 함수·컬럼:
//   • MARKET_ANCHOR_IT_ID('sp-market-svc')·getMarketAnchorItem — 계약 결제 카트행이 참조하는 단일
//       용역 앵커 상품 read-only SELECT(getTemplateItem 동형, it_price=0·it_sc_type=1 무료배송·
//       ca_id='10' 노출억제로 시드). 옵션 행/카트 INSERT 는 기존 ①② insertQuoteOption/insertCartRow
//       를 contractKey(io_id)·amount 로 재사용 — 신규 쓰기 함수 없음.
//   • deleteCartRowsByIoId(ioId) — DELETE g5_shop_cart WHERE io_id=? AND ct_status='쇼핑'(⑥ 확장,
//       계약 checkout 멱등 청소). 주문 라인(ct_status≠'쇼핑')은 불변.
//   • getOrderInfoByCtId(⑩) additive 확장 — 자기 카트행의 ct_status·io_id·io_price 를 함께 반환
//       (rowCtStatus/rowIoId/rowIoPrice). 승격 라인 검증(PAID_ORDER_STATUSES∧io_id==contractKey∧
//       io_price==amount)용. 기존 반환 필드·호출부(admin-pcb-projects.ts) 불변, read-only.
//   • getCartRowByCtId(ctId) — 카트행 자체(주문 헤더 유무 무관)의 od_id·ct_status·it_id·io_id·io_price
//       read-only SELECT. getOrderInfoByCtId 는 주문 헤더가 없으면 null 이라 '쇼핑'(담김) 행을
//       구분 못 하므로, checkout 재사용/재주입 판정('쇼핑'∧od_id 버킷 일치 → 재사용)이 이걸 쓴다.
//   • PAID_ORDER_STATUSES export('입금'·'준비'·제작8·'배송'·'완료' = ACTIVE − '주문'). 승격 게이트 SSOT.
//   결제 승격/취소 정리(ensurePaidLazy·updateMany·취소 tx)의 라우트 로직은 W2(market-contracts.ts).
// ⑳ g5_shop_banner 메인 슬라이드 read/write(관리자 메인 슬라이드 — sp-vue /app/admin/slides,
//   홈 브릿지 theme/sp-lite/inc/main_slider.php 소비). 함수: listMainBanners·getMainBannerById·
//   createMainBanner·updateMainBanner·deleteMainBannerRow·reorderMainBanners. 컬럼 INSERT/UPDATE/
//   DELETE: bn_alt·bn_url·bn_new_win·bn_order·bn_begin_time·bn_end_time·bn_time(bn_position='메인'
//   스코프·bn_device='both' 고정·bn_border/bn_hit 상수). 이미지 실파일 data/banner/{bn_id} 는
//   lib/banner-image.ts(삭제 시 행+파일 동반 — 코어 bannerformupdate.php:52 auto_increment=1 리셋
//   대비 고아/부활 방지, 교체 시 bn_time 캐시버스팅). 영카트 배너관리(/adm)와 동일 테이블 공유
//   (점진 이관, 순수 UI 콘텐츠라 코어 부수효과 없음).
// ㉒ SmartBOM 결제 후 부품 확인 차액 정산(D43, docs/SMARTBOM_PARTNER_RFQ.md §6.39) — 쓰기 2 + 앵커 1:
//   • BOM_EXTRA_ANCHOR_IT_ID('sp-bom-extra')·getBomExtraAnchorItem — 추가결제 카트행 앵커(⑲ 동형,
//       read-only SELECT). 카트 INSERT 는 ①② insertQuoteOption/insertCartRow 를 io_id=`bomx-{정산id}` 로 재사용.
//   • reduceOrderedBomRowAmount — 결제된 BOM 주문행 g5_shop_cart.io_price 감액(FOR UPDATE 가드: ct_id·od_id·
//       io_id·결제 상태, 금액은 잠근 뒤 읽은 io_price 에서 뺀다) + g5_shop_order.od_mod_history append(한 번만
//       적용 표식 `[정산#id]` 포함 — 같은 표식이 있으면 무변경 ALREADY_APPLIED) + recomputeOrderMoneyOnItemChange
//       (od_cart_price·od_cancel_price·od_misu·세액). 주문행 io_price 불변 원칙의 유일한 명시 예외.
//   • addOrderRefund — od_refund_price 원자 증가 + od_mod_history append + recomputeOrderMoney(⑭ updateOrderRefund
//       의 증분판 — 정산 원장 한 건씩 닫을 때). 돈은 보내지 않는다(기록만).
//   코어 정합성(규율 3): 영카트 부분취소(orderpartcancel)는 미수 음수일 때만 열리므로 감액이 먼저다.
// ㉓ SmartSMT 의뢰 주문 전환(docs/SMARTSMT_INTEGRATION.md §13) — 앵커 1, 잠금 2(§29.10):
//   • lockCartRow·removeLockedCartRow — 카트 줄 하나를 FOR UPDATE 로 잠그고, 담겨만 있으면 지운다(⑥ deleteCartRowIfUnordered 도 이것을 쓴다).
//       의뢰(sp_smt_order)를 바꾸는 트랜잭션 안에서 부른다(g5ConnOfTx) — 카트와 의뢰가 함께 저장되거나 함께 없던 일이 된다.
//   • holdCarts — 장바구니를 맡는다(DB 이름 잠금, 표를 건드리지 않는다). 영카트가 그 장바구니의 주문을 처리하는 동안 PHP 가 같은 이름을
//       쥔다(samplepcb-web/extend/sp_order_guard.extend.php).
//   • SMT_ANCHOR_IT_ID('sp-smt-assy')·getSmtAnchorItem — 확정한 의뢰의 카트행 앵커(⑲ 동형, read-only SELECT).
//       옵션 행/카트 INSERT·갱신은 ①②⑥ insertQuoteOption/insertCartRow/updateCartQuoteRow 를
//       io_id=`smt-{sp_smt_order.id}` 로 재사용한다. 상태는 getCartOrderLinks·getCartOrderAttemptsByIoIds·getOrderHeadersLite 로 읽는다.
// ㉔ g5_board 게시판 설정 read/write(관리자 게시판 관리 — sp-vue /app/admin/boards, adm/board_form_update.php 이식):
//   • listBoards·listBoardGroups·getBoardTheme·listBoardMenus — read-only SELECT(g5_board 설정 칸 · g5_group · g5_config.cf_theme · g5_menu 이름과 주소).
//   • lastBoardPosts — 게시판마다 g5_write_{bo_table} 의 마지막 글 시각(글 내용은 읽지 않는다). 표 이름은 g5_board 에서 읽은 것만 쓴다.
//   • updateBoard — BOARD_COLUMNS 에 있는 칸 중 바꾼 것만 UPDATE(코어는 80여 칸을 한꺼번에 쓴다). 모바일 짝(bo_mobile_skin · bo_mobile_page_rows)은
//       PC 값과 같이 쓴다 — sp-lite 는 모든 기기에 PC 쪽을 쓰므로 따로 두면 어긋나기만 한다.
//   • setBoardSearchable — bo_use_search(전체검색 · 새글에 나오는가). 「사용 안 함」으로 두는 동안만 0 으로 내린다.
//   코어 정합성(규율 3): 저장 뒤 delete_cache_latest 와 같은 일(data/cache/latest-{bo_table}-*)은 lib/board-files.ts 가 한다.
//   만들기 · 복사 · 삭제(표 만들기 · 지우기)는 이식하지 않는다 — 영카트 관리자에서 한다.
// 초기설치·마이그레이션 one-shot CLI 는 런타임 접근 일원화의 예외다. scripts/seed-initial-data.ts는
// 자체 mysql2 풀을 즉시 닫고 g5_shop_item INSERT + g5_shop_default의 사업자정보 11컬럼과
// de_bank_use/de_bank_account 2컬럼만 UPDATE한다(설치값/빈값만, 다른 운영값은 필드별 보존;
// --force-shop-defaults 명시 시에만 교체).
// 카탈로그 밖 접근을 추가할 때는 위 규율 (3)(4)를 따를 것. 불변 원칙: 민감 컬럼(비밀번호·
// 본인확인·인증 계열) SELECT 배제 · 런타임에서 이 파일 밖의 g5 직접 접근 금지 · Prisma 에 g5 비편입.
//
// LEGACY_DATABASE_URL(운영 읽기 전용, 검증 스크립트용)과 반드시 구분한다.
// 이 모듈은 서비스가 실제로 쓰는 DB(G5_DATABASE_URL — 로컬 개발은 로컬 XAMPP)를 본다.

import { createPool } from 'mysql2/promise';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Prisma } from '@prisma/client';
import { deliveryCompanyForMethod, isParcelDeliveryMethod } from '@sp/api-contract';
import type { AdminPcbCaseOrigin, DeliveryMethodType } from '@sp/api-contract';
import { kstDateStr, kstDateTimeStr } from './kst';

let pool: Pool | null = null;

function createG5Pool(connectionLimit: number): Pool {
  const url = process.env.G5_DATABASE_URL;
  if (!url) {
    throw new Error(
      'G5_DATABASE_URL 이 설정되지 않았습니다. apps/api/.env 에 ' +
        'mysql://user:pass@localhost:3306/<그누보드DB> 형식으로 추가하세요.',
    );
  }
  return createPool({ uri: url.split('?')[0] ?? url, connectionLimit });
}

function getG5Pool(): Pool {
  pool ??= createG5Pool(4);
  return pool;
}

/**
 * 문장을 보낼 연결 — 이 모듈의 풀(기본), 풀에서 뽑은 연결, 또는 Prisma 트랜잭션.
 * g5_* 와 sp_* 는 같은 DB 다(G5_DATABASE_URL 과 DATABASE_URL — 같은 계정). 둘을 한 번에 저장해야 하면 Prisma 트랜잭션의 연결로 보낸다.
 */
export interface G5Conn {
  rows: <T>(sql: string, params: readonly unknown[]) => Promise<T[]>;
  /** 바뀐 줄 수. */
  run: (sql: string, params: readonly unknown[]) => Promise<number>;
  /** 새로 넣은 줄의 번호(AUTO_INCREMENT). */
  insert: (sql: string, params: readonly unknown[]) => Promise<number>;
}

const connOf = (client: Pick<Pool | PoolConnection, 'query'>): G5Conn => {
  const write = async (sql: string, params: readonly unknown[]): Promise<ResultSetHeader> => (await client.query<ResultSetHeader>(sql, [...params]))[0];
  return {
    rows: async <T>(sql: string, params: readonly unknown[]) => (await client.query<RowDataPacket[]>(sql, [...params]))[0] as T[],
    run: async (sql, params) => (await write(sql, params)).affectedRows,
    insert: async (sql, params) => (await write(sql, params)).insertId,
  };
};
const poolConn = (): G5Conn => connOf(getG5Pool());

/** Prisma 트랜잭션의 연결 — 그 트랜잭션이 되돌아가면 이 문장들도 함께 없던 일이 된다. */
export const g5ConnOfTx = (tx: Pick<Prisma.TransactionClient, '$queryRawUnsafe' | '$executeRawUnsafe'>): G5Conn => ({
  rows: (sql, params) => tx.$queryRawUnsafe(sql, ...params),
  run: (sql, params) => tx.$executeRawUnsafe(sql, ...params),
  insert: async (sql, params) => {
    await tx.$executeRawUnsafe(sql, ...params);
    const [row] = await tx.$queryRawUnsafe<{ id: bigint }[]>('SELECT LAST_INSERT_ID() AS id');
    return Number(row?.id ?? 0);
  },
});

/**
 * 서로 기다리다 한쪽이 밀려난 오류(교착) — 그 트랜잭션은 저장되지 않았으므로 처음부터 다시 하면 된다.
 * mysql2 는 errno, Prisma 는 P2034(모델) · P2010 의 meta(직접 쓴 문장)로 알린다.
 */
export const isDbDeadlock = (err: unknown): boolean => {
  const { errno, code, meta } = (err ?? {}) as { errno?: unknown; code?: unknown; meta?: { code?: unknown } };
  return errno === 1213 || code === 'P2034' || (code === 'P2010' && meta?.code === '1213');
};

// ── 템플릿 상품 ─────────────────────────────────────────────────────────────
// category(제품군) → 고정 템플릿 상품 it_id. 상품은 카테고리 앵커일 뿐,
// 가격/사양은 읽지 않는다(스냅샷 모델). 시드: scripts/seed-template-items.ts
export const TEMPLATE_ITEMS: Record<string, string> = {
  standard: 'sp-pcb-std',
  metalmask: 'sp-mask',
  advance: 'sp-pcb-adv',
  flexible: 'sp-pcb-flex',
  // 스마트 BOM 부품 주문 앵커(D16, docs/SMARTBOM_PARTNER_RFQ.md §6) — 확정 견적 1건 = 카트 1행
  bom: 'sp-bom-parts',
};

export interface TemplateItem {
  itId: string;
  itName: string;
  scType: number;
  scMethod: number;
  scPrice: number;
  scMinimum: number;
  scQty: number;
  notax: number;
}

export async function getTemplateItem(category: string): Promise<TemplateItem | null> {
  const itId = TEMPLATE_ITEMS[category.toLowerCase()];
  if (itId === undefined) return null;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT it_id, it_name, it_sc_type, it_sc_method, it_sc_price, it_sc_minimum, it_sc_qty, it_notax
       FROM g5_shop_item WHERE it_id = ?`,
    [itId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    itId: String(row.it_id),
    itName: String(row.it_name),
    scType: Number(row.it_sc_type),
    scMethod: Number(row.it_sc_method),
    scPrice: Number(row.it_sc_price),
    scMinimum: Number(row.it_sc_minimum),
    scQty: Number(row.it_sc_qty),
    notax: Number(row.it_notax),
  };
}

// ── 마켓 앵커 상품(계약 결제 카트행이 참조) ─────────────────────────────────
// 재능마켓 용역 앵커 상품 1종. 템플릿 상품과 동형이나 카테고리별이 아니라 단일 it_id.
// getTemplateItem 과 같은 SELECT(스냅샷 모델 — 가격/사양은 읽지 않음). 시드:
// scripts/seed-market-anchor-item.ts(it_price=0·it_sc_type=1 무료배송·ca_id='10' 노출억제).
export const MARKET_ANCHOR_IT_ID = 'sp-market-svc';
// ㉑ 개발의뢰(sp-develop, docs/DEVELOP_FLOW.md §10) 마일스톤 결제 앵커 — 마켓과 동형·별개 it_id(주문 목록에서 갈린다).
//   시드: scripts/seed-develop-anchor-item.ts. 카트행 io_id = 마일스톤 paymentKey, io_price = 마일스톤 금액(VAT 포함).
//   PHP 쪽 사전: extend/sp_quote_cart.extend.php sp_develop_it_ids() 와 수동 동기.
export const DEVELOP_ANCHOR_IT_ID = 'sp-develop-svc';
// ㉒ SmartBOM 결제 후 부품 확인(D43) 추가결제 앵커 — 마켓·개발의뢰와 동형·별개 it_id. 시드:
//   scripts/seed-bom-extra-anchor-item.ts. 카트행 io_id = `bomx-{정산id}`(계약 bomSettlementChargeKey),
//   io_price = 정산 순액(VAT 포함). PHP 사전 extend/sp_quote_cart.extend.php sp_bom_extra_it_ids() 와 수동 동기.
export const BOM_EXTRA_ANCHOR_IT_ID = 'sp-bom-extra';
// ㉓ SmartSMT 의뢰 주문 앵커(docs/SMARTSMT_INTEGRATION.md §13) — 확정한 의뢰 1건 = 카트 1행. 마켓 · 개발의뢰와 동형 · 별개 it_id.
//   시드: scripts/seed-smt-anchor-item.ts(it_sc_type=1 무료배송 — 확정 합계에 배송 블록이 이미 들어 있다).
//   카트행 io_id = `smt-{sp_smt_order.id}`, io_price = 확정 합계(VAT 포함). PHP 사전 extend/sp_quote_cart.extend.php sp_smt_it_ids() 와 수동 동기.
export const SMT_ANCHOR_IT_ID = 'sp-smt-assy';

export const getMarketAnchorItem = (): Promise<TemplateItem | null> => getAnchorItem(MARKET_ANCHOR_IT_ID);
export const getSmtAnchorItem = (): Promise<TemplateItem | null> => getAnchorItem(SMT_ANCHOR_IT_ID);
export const getDevelopAnchorItem = (): Promise<TemplateItem | null> => getAnchorItem(DEVELOP_ANCHOR_IT_ID);
export const getBomExtraAnchorItem = (): Promise<TemplateItem | null> => getAnchorItem(BOM_EXTRA_ANCHOR_IT_ID);

async function getAnchorItem(itId: string): Promise<TemplateItem | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT it_id, it_name, it_sc_type, it_sc_method, it_sc_price, it_sc_minimum, it_sc_qty, it_notax
       FROM g5_shop_item WHERE it_id = ?`,
    [itId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    itId: String(row.it_id),
    itName: String(row.it_name),
    scType: Number(row.it_sc_type),
    scMethod: Number(row.it_sc_method),
    scPrice: Number(row.it_sc_price),
    scMinimum: Number(row.it_sc_minimum),
    scQty: Number(row.it_sc_qty),
    notax: Number(row.it_notax),
  };
}

// ── 견적 옵션 행 INSERT ──────────────────────────────────────────────────────
// 가격은 ct_price 가 아닌 **io_price(옵션가)** 에 싣는다:
//   영카트 코어 before_check_cart_price(cart.php:22 등)가 매 조회마다
//   ct_price ≠ it_price 면 상품가로 덮어쓴다(레거시는 주문마다 상품을 만들며
//   it_price=견적가로 통과시켰음). io_price 는 g5_shop_item_option 의 같은
//   io_id 행과 비교·재검증되므로, 견적마다 io_id=quoteId 옵션 행을 실등록해
//   두 값을 일치시킨다 → 코어 재검증을 회피가 아니라 정당하게 통과.
//   (미등록 io_id 로 회피하는 방식은 sql_fetch null 로 PHP 8 경고를 유발해 폐기.)
//   행 합계 = (ct_price 0 + io_price 견적가) × ct_qty — 영카트 표준 계산식 그대로.
//   템플릿 상품은 노출 차단(ca_id=10)이라 옵션이 상품 페이지에 보일 일 없음.
//   행은 견적마다 쌓임 — 만료 견적 정리 배치에서 함께 삭제한다.
export async function insertQuoteOption(itId: string, quoteId: string, price: number, conn: G5Conn = poolConn()): Promise<void> {
  await conn.run(
    `INSERT INTO g5_shop_item_option
       (io_id, io_type, it_id, io_price, io_stock_qty, io_noti_qty, io_use)
     VALUES (?, 0, ?, ?, 9999999, 0, 1)`,
    [quoteId, itId, price],
  );
}

export async function deleteQuoteOption(itId: string, quoteId: string, conn: G5Conn = poolConn()): Promise<void> {
  await conn.run(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, [itId, quoteId]);
}

// ── 장바구니 INSERT ─────────────────────────────────────────────────────────
// cartupdate.php:291 의 스냅샷 INSERT 를 재현. od_id = JWT cartId(= PHP 세션 ss_cart_id).
// io_id/io_price 는 위 insertQuoteOption 으로 먼저 등록한 견적 옵션 행과 짝을 이룬다.
//
// ⚠ ct_qty 는 항상 1 — 견적가(io_price)가 이미 "해당 수량 전체의 총액"이라서
//   ct_qty=수량 으로 넣으면 코어 합계식 (가격×ct_qty)이 총액을 수량배 뻥튀기한다.
//   레거시도 동일하게 ct_qty=1 고정(gerber_cart.js:202), PCB 수량은 사양 정보
//   (ct_option 요약 · sp_order_spec.qty)로만 다룬다.
export interface CartInsert {
  odId: string; // JWT cartId (숫자 문자열)
  mbId: string;
  item: TemplateItem;
  itemName: string; // 스냅샷 표시명 (예: "Standard PCB · mood.zip")
  ioId: string; // 견적 옵션 io_id (= quoteId)
  price: number; // 서버 계산 견적 총액 (= 옵션 행 io_price 와 동일해야 함)
  option: string; // 사양 요약 (cart 화면 표시용, 수량 포함)
  ip: string;
}

export async function insertCartRow(c: CartInsert, conn: G5Conn = poolConn()): Promise<number> {
  // 돌려주는 값 = ct_id
  return conn.insert(
    `INSERT INTO g5_shop_cart
       (od_id, mb_id, it_id, it_name, it_sc_type, it_sc_method, it_sc_price, it_sc_minimum, it_sc_qty,
        ct_status, ct_price, ct_point, ct_point_use, ct_stock_use, ct_option, ct_qty, ct_notax,
        io_id, io_type, io_price, ct_time, ct_ip, ct_send_cost, ct_direct, ct_select, ct_select_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?,
             '쇼핑', 0, 0, 0, 0, ?, ?, ?,
             ?, 0, ?, NOW(), ?, 0, 0, 0, '0000-00-00 00:00:00')`,
    [
      c.odId,
      c.mbId,
      c.item.itId,
      c.itemName,
      c.item.scType,
      c.item.scMethod,
      c.item.scPrice,
      c.item.scMinimum,
      c.item.scQty,
      c.option,
      1, // ct_qty — 항상 1 (위 주석 참조)
      c.item.notax,
      c.ioId,
      c.price, // → io_price (위 주석 참조)
      // ct_ip 는 varchar(25) — 실제 방문자 주소(lib/client-ip)가 IPv6 이면 넘칠 수 있다.
      // strict sql_mode 에서 담기가 실패하지 않도록 컬럼 폭으로 자른다(코어도 같은 폭).
      c.ip.slice(0, 25),
    ],
  );
}

// ── 장바구니 견적 행 재견적 동기화 / 제거 (한정 예외 ⑥) ─────────────────────
// 담긴 견적의 수량을 바꾸면 서버가 새 quoteId 로 재견적한다 → cart 행이 새 견적
// (새 io_id·io_price)과 사양요약(ct_option)을 가리키도록 갱신한다. 코어
// before_check_cart_price 는 cart.io_price 를 같은 io_id 의 옵션 행과 대조하므로,
// 호출부는 반드시 "새 옵션 행 등록 → 이 UPDATE → 옛 옵션 행 삭제" 순서를 지켜
// cart 행이 항상 실재하는 옵션 행을 참조하게 한다(g5-db.ts insertQuoteOption 참조).
export async function updateCartQuoteRow(
  ctId: number,
  ioId: string,
  price: number,
  option: string,
  conn: G5Conn = poolConn(),
): Promise<void> {
  await conn.run(
    `UPDATE g5_shop_cart SET io_id = ?, io_price = ?, ct_option = ? WHERE ct_id = ?`,
    [ioId, price, option, ctId],
  );
}

// 주문된 행의 사양 요약(ct_option)만 동기 — 결제 검증 링크(io_id·io_price)와 금액
// (ct_price)은 결제 당시 기록이라 불변. 주문 후 사양 수정(W6, 사용자 결정: 허용)이
// 고객 주문내역 표시를 실제 제작 사양과 일치시키는 데 쓴다. 감사는 sp_quote
// (revisedBy·revisedReason·quoteId 체인)가 정본 — od_mod_history 는 코어 관례상
// 취소·수량변경 블록 전용이라 여기서 append 하지 않는다.
export async function updateOrderedCartOption(ctId: number, option: string): Promise<void> {
  await getG5Pool().query(`UPDATE g5_shop_cart SET ct_option = ? WHERE ct_id = ?`, [option, ctId]);
}

// 장바구니에서 견적 행 한 건 제거 — ct_id 단위(코어 seldelete 는 it_id 단위라
// 같은 템플릿의 다른 견적까지 함께 지운다). 옵션 행 삭제는 deleteQuoteOption 로 별도.
export async function deleteCartRow(ctId: number): Promise<void> {
  await getG5Pool().query(`DELETE FROM g5_shop_cart WHERE ct_id = ?`, [ctId]);
}

// Case 강제삭제 전용 안전 가드 — 영카트의 주문 여부 정본인 ct_status가 여전히 '쇼핑'인
// 정확한 BOM 행만 물리삭제한다. 쇼핑 cart의 임시 od_id는 과거 주문번호와 충돌할 수 있어
// 주문 헤더 존재만으로 차단하지 않는다. checkout이 ct_status를 바꾼 뒤에는 0행으로 중단한다.
// 줄 번호로 바로 지우지 않고 lockCartRow 로 잠근 뒤 지운다 — 바로 지우면 같은 순간의 결제와 교착이 나고, 밀려난 쪽이 결제면 고객의
// 결제가 취소된다(실측, docs/SMARTSMT_INTEGRATION.md §29.9). 이쪽이 밀려나면 다시 한다. 그 줄의 견적 옵션도 함께 지운다.
export async function deleteCartRowIfUnordered(
  ctId: number,
  expectedItId: string,
  expectedIoId: string,
): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    const connection = await getG5Pool().getConnection();
    try {
      // 이 트랜잭션에만 — 줄이 주문으로 옮겨졌을 때 lockCartRow 가 다시 읽으면 새 값이 보이게.
      await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();
      const conn = connOf(connection);
      const removed = (await lockCartRow(conn, ctId)) !== null && (await removeLockedCartRow(conn, ctId, expectedItId, expectedIoId));
      await connection.commit();
      return removed;
    } catch (err) {
      await connection.rollback().catch(() => undefined);
      if (!isDbDeadlock(err) || attempt >= 3) throw err;
    } finally {
      connection.release();
    }
  }
}

// 계약 checkout 멱등 청소 — 같은 io_id(=contractKey)의 '쇼핑' 행만 삭제(더블클릭·우회 담기로
// 생긴 중복 카트 행 제거). 주문 라인(ct_status≠'쇼핑')은 불변. affectedRows 반환.
export async function deleteCartRowsByIoId(ioId: string): Promise<number> {
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `DELETE FROM g5_shop_cart WHERE io_id = ? AND ct_status = '쇼핑'`,
    [ioId],
  );
  return res.affectedRows;
}

// ── 카트 파생 상태 SELECT ───────────────────────────────────────────────────
// HANDOFF 3장: cart 관계는 저장하지 않고 ct_id 조인으로 파생.
//   '쇼핑' = 담김(cart) · 그 외 상태 행 존재 = 주문됨(ordered) · 행 없음 = 견적 보관(none)
//   ※ 운영 커스텀 ct_status(생산완료 등) 매핑은 나중 결정(기록됨) — 현재는 ≠'쇼핑' → ordered.
//
// ⚠ **'삭제' 행은 없는 것으로 본다**(여정 34호). 관리자가 미입금 주문을 지우면 주문 헤더
//   (g5_shop_order)만 사라지고 카트 행은 `ct_status='삭제'` 로 **남는다** — 코어의 이력
//   보존 방식이다. 그 행을 'ordered' 로 세면 주문이 없는데 "주문됨"이 되어 견적이 목록
//   어디에도 안 뜨고 담기도 ALREADY_ORDERED 로 막힌다(= 고객은 거버부터 다시 올려야 한다).
//   여기서 걸러 내면 담기·주문·수량변경이 자연히 열리고, 응답 enum('none'|'cart'|'ordered')
//   도 그대로 지켜진다. 목록이 "주문이 지워진 건"을 따로 알아야 할 때는
//   loadOrderDeletedCartIds 를 쓴다(장바구니에서 뺀 것과 구별해야 하므로).
//   BOM만 취소류를 재주문 가능 상태로 구분하므로 아래 BomCartState/getBomCartStates를 쓴다.
export type CartState = 'none' | 'cart' | 'ordered';
export type BomCartState = CartState | 'canceled';

const CART_CANCELED_STATUSES = new Set(['취소', '반품', '품절', '삭제']);

/** 영카트 카트행 원문을 고객 견적의 주문 상태로 투영한다. */
export function cartStateFromStatus(status: string): Exclude<BomCartState, 'none'> {
  if (status === '쇼핑') return 'cart';
  return CART_CANCELED_STATUSES.has(status) ? 'canceled' : 'ordered';
}

/** 잠근 카트 줄 — 잠근 뒤에 읽은 값이라, 놓을 때까지 바뀌지 않는다. */
export interface LockedCartRow {
  state: Exclude<BomCartState, 'none'>;
  /** 카트 줄의 od_id — 담겨 있으면 장바구니 번호, 그 밖에는 주문 번호. */
  bucket: string;
}

/**
 * 카트 줄 하나를 잠근다 — 그동안 영카트의 주문(orderformupdate.php 의 카트 UPDATE)은 기다린다. 줄이 없으면 null.
 *
 * **영카트와 같은 길로 잠근다** — 그 UPDATE 는 od_id 색인으로 줄을 찾는다(색인 → 줄). 줄 번호로 먼저 잠그면(줄 → 색인) 순서가 엇갈려 지울 때 교착이
 * 나고, 밀려난 쪽이 결제면 고객의 결제가 취소된다(§29.9). 그래서 줄의 od_id 를 읽고 그 색인으로 잠근다. 그사이 주문되면 od_id 가 바뀌므로 다시
 * 읽는다 — 그 값이 보이려면 **READ COMMITTED** 트랜잭션이어야 한다(기본값인 REPEATABLE READ 는 처음 본 값만 준다).
 */
export async function lockCartRow(conn: G5Conn, ctId: number): Promise<LockedCartRow | null> {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const [at] = await conn.rows<{ bucket: string }>(`SELECT CAST(od_id AS CHAR) AS bucket FROM g5_shop_cart WHERE ct_id = ?`, [ctId]);
    if (at === undefined) return null;
    const rows = await conn.rows<{ ct_id: number | bigint; ct_status: string }>(
      `SELECT ct_id, ct_status FROM g5_shop_cart FORCE INDEX (od_id) WHERE od_id = ? FOR UPDATE`,
      [at.bucket],
    );
    const row = rows.find((entry) => Number(entry.ct_id) === ctId);
    if (row !== undefined) return { state: cartStateFromStatus(row.ct_status), bucket: at.bucket };
  }
  throw new Error(`카트 줄 ${String(ctId)} 을 잠그지 못했습니다 — 계속 바뀌고 있습니다`);
}

/** 잠근 카트 줄이 담겨만 있으면(쇼핑) 그 견적 옵션과 함께 지운다. 상품 · 옵션이 다르거나 이미 주문됐으면 그대로 두고 false. */
export async function removeLockedCartRow(conn: G5Conn, ctId: number, itId: string, ioId: string): Promise<boolean> {
  const count = await conn.run(`DELETE FROM g5_shop_cart WHERE ct_id = ? AND it_id = ? AND io_id = ? AND ct_status = '쇼핑'`, [ctId, itId, ioId]);
  if (count === 0) return false;
  await deleteQuoteOption(itId, ioId, conn);
  return true;
}

/** 이름 잠금 전용 풀 — 맡은 채로 다른 g5 함수를 불러도 연결이 모자라 서로 기다리지 않게 따로 둔다. */
let holdPool: Pool | null = null;

/** 풀에서 연결을 얻는다 — seconds 안에 얻지 못하면 null(늦게 온 연결은 바로 돌려준다). mysql2 의 풀은 기다리는 시간을 제한하지 않는다. */
async function connectionWithin(from: Pool, seconds: number): Promise<PoolConnection | null> {
  const pending = from.getConnection();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
    }, seconds * 1000);
  });
  const connection = await Promise.race([pending, late]).finally(() => {
    clearTimeout(timer);
  });
  if (connection === null) {
    void pending.then(
      (unused) => {
        unused.release();
      },
      () => undefined,
    );
  }
  return connection;
}

/**
 * 장바구니를 맡고 일한다(DB 이름 잠금) — 영카트가 그 장바구니의 주문을 처리하는 동안과, 우리가 그 장바구니의 줄을 바꾸는 동안이 겹치지 않게.
 * 영카트는 장바구니의 금액을 검사한 뒤 결제 승인 · 주문 저장을 거쳐 마지막에 줄을 주문으로 옮긴다(카드면 몇 초). 줄 잠금만으로는 그 사이에 줄이
 * 빠지는 것을 막지 못한다. PHP 는 처리를 시작할 때 같은 이름을 쥐고, 줄을 옮기면 놓는다(요청이 끝나거나 죽어도 풀린다 —
 * samplepcb-web/extend/sp_order_guard.extend.php, 이름 규칙을 함께 고칠 것).
 * 연결을 얻는 것까지 합쳐 waitSeconds 쯤 기다려도 다 맡지 못하면 일하지 않고 held: false — 결제를 처리하고 있다.
 *
 * **필요한 장바구니를 한 번에 준다. work 안에서 또 부르지 않는다**(§29.11) — 하나를 쥔 채 다른 연결을 기다리면, 그런 일이 풀의 연결 수만큼 몰렸을 때
 * 서로 기다리며 멈추고 저절로 풀리지 않는다(8건으로 재현). 연결 하나에서 번호순으로 잡으므로 여럿이 겹쳐도 서로 기다리지 않는다.
 */
export async function holdCarts<T>(buckets: readonly string[], waitSeconds: number, work: () => Promise<T>): Promise<{ held: true; value: T } | { held: false }> {
  const until = Date.now() + waitSeconds * 1000;
  holdPool ??= createG5Pool(8);
  const connection = await connectionWithin(holdPool, waitSeconds);
  if (connection === null) return { held: false };
  const taken: string[] = [];
  const lock = { stuck: false };
  try {
    for (const bucket of [...new Set(buckets)].sort()) {
      const name = `sp-order:${bucket}`;
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      const [rows] = await connection.query<RowDataPacket[]>('SELECT GET_LOCK(?, ?) AS held', [name, left]);
      if (Number(rows[0]?.held) !== 1) return { held: false };
      taken.push(name);
    }
    return { held: true, value: await work() };
  } finally {
    for (const name of taken) {
      await connection.query('DO RELEASE_LOCK(?)', [name]).catch(() => {
        lock.stuck = true;
      });
    }
    // 놓지 못한 연결을 돌려주면 그 장바구니가 계속 잠겨 있다 — 끊어서 푼다.
    if (lock.stuck) connection.destroy();
    else connection.release();
  }
}

const CART_STATUS_DELETED = '삭제';

export async function getCartStates(ctIds: number[]): Promise<Map<number, CartState>> {
  const states = new Map<number, CartState>();
  if (ctIds.length === 0) return states;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ct_id, ct_status FROM g5_shop_cart
      WHERE ct_id IN (${ctIds.map(() => '?').join(',')}) AND ct_status <> ?`,
    [...ctIds, CART_STATUS_DELETED],
  );
  for (const row of rows) {
    states.set(Number(row.ct_id), String(row.ct_status) === '쇼핑' ? 'cart' : 'ordered');
  }
  return states;
}

/**
 * 주문이 통째로 지워진 카트 행(ct_status='삭제')의 ct_id 집합(여정 34호).
 *
 * "행이 아예 없다"(사용자가 장바구니에서 뺐다)와 **의미가 다르다**: 전자는 "이 견적 안
 * 살래"라 보관함이 맞지만, 이건 거래만 취소된 것이고 **견적 자체는 여전히 유효**하다.
 * 견적 목록이 둘을 갈라 처리하려면 이 조회가 필요하다.
 */
export async function loadOrderDeletedCartIds(ctIds: number[]): Promise<Set<number>> {
  if (ctIds.length === 0) return new Set();
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ct_id FROM g5_shop_cart
      WHERE ct_id IN (${ctIds.map(() => '?').join(',')}) AND ct_status = ?`,
    [...ctIds, CART_STATUS_DELETED],
  );
  return new Set(rows.map((r) => Number(r.ct_id)));
}

/** BOM 주문 상태용 행 단위 투영. 취소 이력을 보존한 채 새 카트행으로 재주문할 수 있다. */
export async function getBomCartStates(ctIds: number[]): Promise<Map<number, BomCartState>> {
  const states = new Map<number, BomCartState>();
  if (ctIds.length === 0) return states;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ct_id, ct_status FROM g5_shop_cart WHERE ct_id IN (${ctIds.map(() => '?').join(',')})`,
    ctIds,
  );
  for (const row of rows) {
    states.set(Number(row.ct_id), cartStateFromStatus(String(row.ct_status)));
  }
  return states;
}

export interface CartOrderProgress {
  odStatus: string;
  isPaid: boolean;
}

/** 견적 목록의 주문 진행 단계 파생 — 주문된 cart 행만 주문 헤더에 연결한다. */
export async function getCartOrderProgress(
  ctIds: number[],
): Promise<Map<number, CartOrderProgress>> {
  const progress = new Map<number, CartOrderProgress>();
  if (ctIds.length === 0) return progress;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT c.ct_id, c.ct_status, o.od_status
       FROM g5_shop_cart c
       INNER JOIN g5_shop_order o ON o.od_id = c.od_id
      WHERE c.ct_id IN (${ctIds.map(() => '?').join(',')})
        AND c.ct_status <> '쇼핑'`,
    ctIds,
  );
  for (const row of rows) {
    const odStatus = String(row.od_status ?? '');
    const ctStatus = String(row.ct_status ?? '');
    progress.set(Number(row.ct_id), {
      odStatus,
      isPaid: isPaidOrderLineStatus(ctStatus),
    });
  }
  return progress;
}

// ── 회원의 배송·완료 주문행 (A/S 접수 후보 — read-only) ──────────────────────
// 마이페이지 "A/S 접수"가 "접수할 주문"을 세우는 모수다. 회원 한 명이 배송 완료 주문행을
// 4천 건 넘게 가진 경우가 실재해(레거시 이관분), 행마다 판정 함수를 돌리는 대신 **최근
// N 행만** 한 방에 뽑고 트랙별 라우트가 스펙·견적을 배치로 붙인다. 배송·완료 필터를 여기서
// 이미 걸었으므로(주문 헤더·라인 둘 다) 접수 게이트의 NOT_DELIVERED·LINE_CLOSED 는 통과한
// 행만 나온다 — 남는 판정은 활성 클레임 유무뿐이다.
export interface DeliveredCartRow {
  ctId: number;
  odId: string;
  itId: string;
  /** 주문 시각(od_time) ISO — 최근순 정렬의 근거. */
  orderedAt: string;
}

export async function getDeliveredCartRowsByMember(
  mbId: string,
  limit: number,
): Promise<DeliveredCartRow[]> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT c.ct_id, c.od_id, c.it_id, o.od_time
       FROM g5_shop_cart c
       INNER JOIN g5_shop_order o ON o.od_id = c.od_id
      WHERE c.mb_id = ?
        AND o.od_status IN ('배송', '완료')
        AND c.ct_status IN ('배송', '완료')
      ORDER BY o.od_time DESC, c.ct_id DESC
      LIMIT ?`,
    [mbId, limit],
  );
  return rows.map((row) => ({
    ctId: Number(row.ct_id),
    odId: String(row.od_id),
    itId: String(row.it_id ?? ''),
    orderedAt: new Date(row.od_time as string | Date).toISOString(),
  }));
}

// ── 스마트 BOM 주문·결제 목록용 batch 조회 (D19 — read-only, ⑫의 연장) ───────
// BOM 주문 축 파생: sp_bom_quote.ctId → cart(od_id) → od 헤더. 저장 없음.

export interface BomOrderLink {
  odId: string;
  ctStatus: string;
  ordered: boolean; // ct_status ≠ '쇼핑' — 실주문 라인 여부
}

export async function getCartOrderLinks(ctIds: number[]): Promise<Map<number, BomOrderLink>> {
  const links = new Map<number, BomOrderLink>();
  if (ctIds.length === 0) return links;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ct_id, od_id, ct_status FROM g5_shop_cart WHERE ct_id IN (${ctIds.map(() => '?').join(',')})`,
    ctIds,
  );
  for (const row of rows) {
    links.set(Number(row.ct_id), {
      odId: String(row.od_id),
      ctStatus: String(row.ct_status),
      ordered: String(row.ct_status) !== '쇼핑',
    });
  }
  return links;
}

export interface CartOrderAttemptLink extends BomOrderLink {
  ctId: number;
  ioId: string;
}

/**
 * 안정 io_id로 과거 주문 시도까지 읽는다.
 *
 * quote.ctId는 재주문 시 최신 행을 가리키지만 취소된 이전 영카트 행은 감사 원장으로 남는다.
 * Smart BOM 주문 축은 이 조회로 이전 주문의 Case 연결도 잃지 않는다.
 */
export async function getCartOrderAttemptsByIoIds(
  ioIds: string[],
): Promise<Map<string, CartOrderAttemptLink[]>> {
  const attempts = new Map<string, CartOrderAttemptLink[]>();
  if (ioIds.length === 0) return attempts;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ct_id, od_id, io_id, ct_status
       FROM g5_shop_cart
      WHERE io_id IN (${ioIds.map(() => '?').join(',')})
      ORDER BY ct_id ASC`,
    ioIds,
  );
  for (const row of rows) {
    const ioId = String(row.io_id ?? '');
    const ctStatus = String(row.ct_status ?? '');
    const list = attempts.get(ioId) ?? [];
    list.push({
      ctId: Number(row.ct_id),
      odId: String(row.od_id),
      ioId,
      ctStatus,
      ordered: ctStatus !== '쇼핑',
    });
    attempts.set(ioId, list);
  }
  return attempts;
}

export interface OrderHeaderLite {
  odId: string;
  memo: string;
  mbId: string;
  customerName: string;
  customerEmail: string;
  customerTel: string;
  customerHp: string;
  recipientName: string;
  recipientTel: string;
  recipientHp: string;
  recipientZip1: string;
  recipientZip2: string;
  recipientAddr1: string;
  recipientAddr2: string;
  recipientAddr3: string;
  odStatus: string;
  isPaid: boolean; // od_status !== '주문'
  settleCase: string;
  cartPrice: number;
  cancelPrice: number;
  cartCoupon: number;
  orderCoupon: number;
  sendCoupon: number;
  sendCost: number;
  sendCost2: number;
  receiptPrice: number;
  receiptPoint: number;
  /** 결제(입금)를 확인한 때 od_receipt_time(zero-date → null) — SMT 작업지시서의 매출일자. */
  receiptAt: string | null;
  refundPrice: number;
  /** 취소·쿠폰·배송비까지 반영한 현재 주문 결제 대상액. */
  orderPrice: number;
  misu: number;
  taxMny: number;
  vatMny: number;
  freeMny: number;
  orderedAt: string | null; // od_time(zero-date → null)
  /** 배송 처리한 값 — 택배가 아니면 company 가 방법 이름이고 송장이 없다(docs/DELIVERY_METHOD.md). 보내기 전이면 null. */
  deliveryCompany: string | null;
  invoiceNo: string | null;
  shippedAt: string | null; // od_invoice_time(zero-date → null)
}

// 관리자 PCB·SmartBOM Case 상세의 주문 시점 연락처. 현재 g5_member 와 섞지 않고
// g5_shop_order 에 checkout 당시 저장된 od_* 만 최소 컬럼으로 읽는다. 주소·비밀번호·
// 결제 인증정보는 이 조회의 범위가 아니다(접근 카탈로그 ⑩).
export interface G5OrdererContact {
  mbId: string;
  name: string;
  email: string;
  tel: string;
  hp: string;
}

export async function getOrdererContactByOdId(
  odId: string,
): Promise<G5OrdererContact | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT mb_id, od_name, od_email, od_tel, od_hp
       FROM g5_shop_order WHERE od_id = ?`,
    [odId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    mbId: String(row.mb_id ?? ''),
    name: String(row.od_name ?? ''),
    email: String(row.od_email ?? ''),
    tel: String(row.od_tel ?? ''),
    hp: String(row.od_hp ?? ''),
  };
}

export async function getOrderHeadersLite(odIds: string[]): Promise<Map<string, OrderHeaderLite>> {
  const headers = new Map<string, OrderHeaderLite>();
  if (odIds.length === 0) return headers;
  // od_time 은 DATE_FORMAT 필수 — raw 로 받으면 mysql2 가 JS Date 로 돌려주고
  // String() 결과("Wed Jul 30 …")가 정렬·표시를 모두 깨뜨린다(다른 쿼리 관례 동일).
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT od_id, od_memo, mb_id, od_name, od_email, od_tel, od_hp,
            od_b_name, od_b_tel, od_b_hp, od_b_zip1, od_b_zip2, od_b_addr1, od_b_addr2, od_b_addr3,
            od_status, od_settle_case, od_cart_price, od_cancel_price,
            od_cart_coupon, od_coupon, od_send_coupon, od_send_cost, od_send_cost2,
            od_receipt_price, od_receipt_point, od_refund_price, od_misu,
            od_tax_mny, od_vat_mny, od_free_mny, od_delivery_company, od_invoice,
            DATE_FORMAT(NULLIF(od_receipt_time, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i:%s') AS receipt_time,
            DATE_FORMAT(NULLIF(od_invoice_time, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i:%s') AS invoice_time,
            DATE_FORMAT(od_time, '%Y-%m-%d %H:%i:%s') AS od_time
       FROM g5_shop_order WHERE od_id IN (${odIds.map(() => '?').join(',')})`,
    odIds,
  );
  for (const row of rows) {
    const odTime = String(row.od_time ?? '');
    const cartPrice = Number(row.od_cart_price ?? 0);
    const cancelPrice = Number(row.od_cancel_price ?? 0);
    const cartCoupon = Number(row.od_cart_coupon ?? 0);
    const orderCoupon = Number(row.od_coupon ?? 0);
    const sendCoupon = Number(row.od_send_coupon ?? 0);
    const sendCost = Number(row.od_send_cost ?? 0);
    const sendCost2 = Number(row.od_send_cost2 ?? 0);
    headers.set(String(row.od_id), {
      odId: String(row.od_id),
      memo: String(row.od_memo ?? ''),
      mbId: String(row.mb_id ?? ''),
      customerName: String(row.od_name ?? ''),
      customerEmail: String(row.od_email ?? ''),
      customerTel: String(row.od_tel ?? ''),
      customerHp: String(row.od_hp ?? ''),
      recipientName: String(row.od_b_name ?? ''),
      recipientTel: String(row.od_b_tel ?? ''),
      recipientHp: String(row.od_b_hp ?? ''),
      recipientZip1: String(row.od_b_zip1 ?? ''),
      recipientZip2: String(row.od_b_zip2 ?? ''),
      recipientAddr1: String(row.od_b_addr1 ?? ''),
      recipientAddr2: String(row.od_b_addr2 ?? ''),
      recipientAddr3: String(row.od_b_addr3 ?? ''),
      odStatus: String(row.od_status ?? ''),
      isPaid: String(row.od_status) !== '주문',
      settleCase: String(row.od_settle_case ?? ''),
      cartPrice,
      cancelPrice,
      cartCoupon,
      orderCoupon,
      sendCoupon,
      sendCost,
      sendCost2,
      receiptPrice: Number(row.od_receipt_price ?? 0),
      receiptPoint: Number(row.od_receipt_point ?? 0),
      receiptAt: emptyToNull(String(row.receipt_time ?? '')),
      refundPrice: Number(row.od_refund_price ?? 0),
      orderPrice:
        cartPrice + sendCost + sendCost2 - cartCoupon - orderCoupon - sendCoupon - cancelPrice,
      misu: Number(row.od_misu ?? 0),
      taxMny: Number(row.od_tax_mny ?? 0),
      vatMny: Number(row.od_vat_mny ?? 0),
      freeMny: Number(row.od_free_mny ?? 0),
      orderedAt: odTime.startsWith('0000') || odTime === '' ? null : odTime,
      deliveryCompany: emptyToNull(String(row.od_delivery_company ?? '')),
      invoiceNo: emptyToNull(String(row.od_invoice ?? '')),
      shippedAt: emptyToNull(String(row.invoice_time ?? '')),
    });
  }
  return headers;
}

// ── 주문 삭제 프리뷰용 조회 (한정 예외 ⑩) ───────────────────────────────────
// 관리자 견적 완전삭제 프리뷰 — 주문됨(ordered) 견적이 묶인 주문의 결제상태·수납액·
// PG거래 유무와, 같은 주문(od_id)에 함께 묶인 다른 cart 행(다른 견적)을 파악한다.
// 견적↔주문은 1:N(영카트는 order_item 없이 cart 행이 주문 라인) — 이 조회로 "이 견적을
// 지우면 함께 걸리는 것"을 프리뷰가 정직하게 노출한다. isPaid(od_status≠'주문')는 삭제
// 차단(결제완료=PG환불 취소 도메인) 판정에 쓰인다. read-only.
export interface OrderInfo {
  odId: string;
  orderedAt: string | null; // od_time(zero-date → null)
  odStatus: string; // '주문'(미입금)|'입금'|'배송'|'완료'…
  isPaid: boolean; // od_status !== '주문' — 결제완료(삭제 차단 대상) 판정
  receiptPrice: number; // od_receipt_price 수납액
  cartPrice: number; // od_cart_price 주문 상품 합계
  settleCase: string; // od_settle_case 결제수단
  hasPgTransaction: boolean; // od_tno 유무 — PG 거래(대사 근거) 존재 신호
  pg: string; // od_pg PG사
  misu: number; // od_misu 미수금
  siblingCarts: { ctId: number; itName: string; ioId: string; ctStatus: string }[]; // 같은 주문의 다른 cart 행
  // 자기 카트행(ct_id) 파생 — 계약 결제 승격의 라인 검증용(C1: 행 ct_status ∈ PAID_ORDER_STATUSES
  // ∧ io_id==contractKey ∧ io_price==amount. 혼합 주문·행 단위 취소·금액 위변조 커버). additive.
  rowCtStatus: string; // 이 ct_id 의 ct_status(주문 헤더 상태가 아닌 라인 상태)
  rowIoId: string; // io_id(= contractKey 대조)
  rowIoPrice: number; // io_price(= amount 대조)
  /** 이 ct_id에 주문 시점 박제된 줄 총액(io_type·수량 반영, 할인 전). */
  rowLineAmount: number;
}

/** 완전삭제 전용 금전·권리 흔적. 일반 Case 상세와 분리해 삭제 플랜에서만 읽는다. */
export interface OrderDeletionInfo extends OrderInfo {
  receiptPoint: number; // od_receipt_point 사용 포인트
  cartCoupon: number; // od_cart_coupon 상품 쿠폰 합계
  orderCoupon: number; // od_coupon 주문 쿠폰
  sendCoupon: number; // od_send_coupon 배송비 쿠폰
  /** 주문 헤더/cart 외 od_id·oid·관계키로 연결된 로컬 보조 원장 수. */
  relatedRecordCount: number;
}

async function loadOrderInfoByCtId(
  ctId: number,
  includeDeletionEvidence: false,
): Promise<OrderInfo | null>;
async function loadOrderInfoByCtId(
  ctId: number,
  includeDeletionEvidence: true,
): Promise<OrderDeletionInfo | null>;
async function loadOrderInfoByCtId(
  ctId: number,
  includeDeletionEvidence: boolean,
): Promise<OrderInfo | OrderDeletionInfo | null> {
  const pool = getG5Pool();
  const [cartRows] = await pool.query<RowDataPacket[]>(
    `SELECT od_id, ct_status, io_id, io_type, io_price, ct_price, ct_qty
       FROM g5_shop_cart WHERE ct_id = ?`,
    [ctId],
  );
  const cart = cartRows[0];
  if (cart === undefined) return null;
  // 영카트에서 '쇼핑'은 아직 주문으로 승격되지 않은 장바구니 행이다. 이때 od_id는
  // 세션 cart id라 과거 주문 헤더의 od_id와 우연히 같을 수 있으므로 헤더를 조회하지 않는다.
  if (String(cart.ct_status ?? '') === '쇼핑') return null;
  const odId = String(cart.od_id);
  const [orderRows] = includeDeletionEvidence
    ? await pool.query<RowDataPacket[]>(
        `SELECT mb_id, od_status, od_receipt_price, od_receipt_point,
                od_cart_coupon, od_coupon, od_send_coupon,
                od_cart_price, od_settle_case, od_tno, od_pg, od_misu, od_time
           FROM g5_shop_order WHERE od_id = ?`,
        [odId],
      )
    : await pool.query<RowDataPacket[]>(
        `SELECT od_status, od_receipt_price, od_cart_price, od_settle_case, od_tno, od_pg, od_misu, od_time
           FROM g5_shop_order WHERE od_id = ?`,
        [odId],
      );
  const order = orderRows[0];
  if (order === undefined) return null; // 주문 헤더 없음 = 아직 담김(임시 cart_id)
  const [siblings] = await pool.query<RowDataPacket[]>(
    `SELECT ct_id, it_name, io_id, ct_status FROM g5_shop_cart WHERE od_id = ? AND ct_id <> ?`,
    [odId, ctId],
  );
  const odTime = String(order.od_time ?? '');
  const info: OrderInfo = {
    odId,
    orderedAt: odTime.startsWith('0000') || odTime === '' ? null : odTime,
    odStatus: String(order.od_status),
    isPaid: String(order.od_status) !== '주문',
    receiptPrice: Number(order.od_receipt_price ?? 0),
    cartPrice: Number(order.od_cart_price ?? 0),
    settleCase: String(order.od_settle_case ?? ''),
    hasPgTransaction: String(order.od_tno ?? '') !== '',
    pg: String(order.od_pg ?? ''),
    misu: Number(order.od_misu ?? 0),
    siblingCarts: siblings.map((s) => ({
      ctId: Number(s.ct_id),
      itName: String(s.it_name),
      ioId: String(s.io_id),
      ctStatus: String(s.ct_status ?? ''),
    })),
    rowCtStatus: String(cart.ct_status ?? ''),
    rowIoId: String(cart.io_id ?? ''),
    rowIoPrice: Number(cart.io_price ?? 0),
    rowLineAmount:
      Number(cart.io_type ?? 0) === 1
        ? Number(cart.io_price ?? 0) * Number(cart.ct_qty ?? 0)
        : (Number(cart.ct_price ?? 0) + Number(cart.io_price ?? 0)) * Number(cart.ct_qty ?? 0),
  };
  if (!includeDeletionEvidence) return info;
  const memberId = String(order.mb_id ?? '');
  const pointContent = `주문번호 ${odId} 결제`;
  const deliveryPrefix = `${odId},%`;
  const [relatedRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       (SELECT COUNT(*) FROM g5_shop_order_data WHERE od_id = ?) +
       (SELECT COUNT(*) FROM g5_shop_coupon_log WHERE od_id = ?) +
       (SELECT COUNT(*) FROM g5_shop_coupon WHERE od_id = ?) +
       (SELECT COUNT(*) FROM g5_shop_personalpay WHERE od_id = ?) +
       (SELECT COUNT(*) FROM g5_shop_order_post_log WHERE oid = ?) +
       (SELECT COUNT(*) FROM g5_shop_inicis_log WHERE oid = ?) +
       (SELECT COUNT(*) FROM g5_shop_order_delete WHERE de_key = ?) +
       (SELECT COUNT(*) FROM g5_point
         WHERE mb_id = ? AND (
           po_content = ?
           OR (po_rel_table = '@shop_order' AND po_rel_id = ?)
           OR (po_rel_table = '@delivery' AND po_rel_action LIKE ?)
         )) AS related_count`,
    [odId, odId, odId, odId, odId, odId, odId, memberId, pointContent, odId, deliveryPrefix],
  );
  return {
    ...info,
    receiptPoint: Number(order.od_receipt_point ?? 0),
    cartCoupon: Number(order.od_cart_coupon ?? 0),
    orderCoupon: Number(order.od_coupon ?? 0),
    sendCoupon: Number(order.od_send_coupon ?? 0),
    relatedRecordCount: Number(relatedRows[0]?.related_count ?? 0),
  };
}

/** Case 및 계약 일반 조회 — 삭제 전용 포인트·쿠폰 컬럼은 읽지 않는다. */
export async function getOrderInfoByCtId(ctId: number): Promise<OrderInfo | null> {
  return loadOrderInfoByCtId(ctId, false);
}

/** Case 완전삭제 플랜 전용 — 영카트 실제 금액 컬럼으로 보호 흔적을 읽는다. */
export async function getOrderDeletionInfoByCtId(
  ctId: number,
): Promise<OrderDeletionInfo | null> {
  return loadOrderInfoByCtId(ctId, true);
}

// ── 카트행 단독 조회 (한정 예외 ⑲) ──────────────────────────────────────────
// 계약 checkout/취소 분기용 — 주문 헤더 유무와 무관하게 카트행 자체의 od_id·ct_status·io 를
// 읽는다. getOrderInfoByCtId 는 주문 헤더가 없으면 null 을 돌려 '쇼핑'(담김) 행을 구분하지
// 못하므로, "행 od_id == JWT cartId 면 재사용" 버킷 판정은 이 read-only 조회로 한다.
export interface CartRowInfo {
  odId: string;
  ctStatus: string;
  itId: string;
  ioId: string;
  ioPrice: number;
}

export async function getCartRowByCtId(ctId: number): Promise<CartRowInfo | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT od_id, ct_status, it_id, io_id, io_price FROM g5_shop_cart WHERE ct_id = ?`,
    [ctId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    odId: String(row.od_id),
    ctStatus: String(row.ct_status ?? ''),
    itId: String(row.it_id ?? ''),
    ioId: String(row.io_id ?? ''),
    ioPrice: Number(row.io_price ?? 0),
  };
}

// ── 주문 삭제 (한정 예외 ⑪) ───────────────────────────────────────────────
// 관리자 견적 완전삭제가 주문됨 견적을 지울 때, 코어 adm/shop_admin/orderlistdelete.php
// (:29-45)를 이식한다. 미입금(od_status='주문')만 대상 — 결제완료는 PG환불 포함
// 취소 도메인이라 여기서 삭제하지 않는다(반환 'paid' 로 호출부가 차단). 복원 백업을 먼저
// 만들되 주문 DELETE에 상태·수납·PG 조건을 반복해 조회 직후 결제 레이스를 막고, 성공 뒤
// cart를 소프트 삭제한다. 조건 불일치면 방금 만든 백업도 제거한다. SmartBOM 하드 삭제는
// 별도 트랜잭션에서 주문 헤더+정확한 단일 cart 행과 관련 원장을 물리삭제한다.
// 포인트/쿠폰 환급은 하지 않는다. 포인트 사용·쿠폰 적용값이 0인 주문만
// 통과하므로 부수효과가 없다.
// ⚠ 견적↔주문 1:N — exclusiveCart가 없으면 같은 주문의 cart 행도 함께 '삭제' 처리된다.
// 단일 Case 삭제는 ct/상품/옵션 식별자를 함께 넘겨 실행 순간 형제 행 또는 연결 변경이
// 생겨도 shared/stale로 중단한다.
export type OrderDeleteOutcome = 'deleted' | 'paid' | 'shared' | 'stale' | 'not_found';

export interface OrderDeleteExclusiveCart {
  ctId: number;
  itId: string;
  ioId: string;
  /** 프리뷰가 본 행 상태까지 고정해 결제/배송 상태 변경 레이스를 차단한다. */
  ctStatus?: string;
}

export interface OrderDeleteOptions {
  /** 기본 true. false면 g5_shop_order_delete 복원행도 만들지 않는다. */
  retainBackup?: boolean;
  /** exclusiveCart와 함께 쓸 때 주문 헤더와 대상 cart 행을 한 SQL에서 물리삭제한다. */
  deleteExclusiveCart?: boolean;
  /** 2차 강제 확인 전용. 외부 PG 환불 없이 로컬 결제 주문까지 삭제한다. */
  allowPaymentEvidence?: boolean;
  /** 형제 cart 행이 있어도 주문을 통째로 물리삭제한다(PCB 강제 삭제 — 선택하지 않은
   *  형제 견적의 주문까지 사라진다). exclusiveCart 없이도 하드 삭제 경로를 탄다. */
  deleteAllCarts?: boolean;
}

const hasOrderPaymentEvidence = (order: RowDataPacket): boolean =>
  String(order.od_status) !== '주문' ||
  Number(order.od_receipt_price ?? 0) !== 0 ||
  Number(order.od_receipt_point ?? 0) !== 0 ||
  Number(order.od_cart_coupon ?? 0) !== 0 ||
  Number(order.od_coupon ?? 0) !== 0 ||
  Number(order.od_send_coupon ?? 0) !== 0 ||
  String(order.od_tno ?? '') !== '';

interface LockedPointRow extends RowDataPacket {
  po_id: number;
  po_content: string;
  po_point: number;
  po_use_point: number;
  po_expired: number;
  po_expire_date: string | Date;
  po_rel_table: string;
  po_rel_id: string;
  po_rel_action: string;
}

// g5 DATE 컬럼은 KST 달력 날짜다 — mysql2 가 로컬(KST) 자정 Date 로 돌려주므로
// UTC 슬라이스는 전날을 낸다(만료일 비교가 하루 당겨지던 결함, 2026-08-06).
const pointExpireDate = (value: string | Date): string =>
  value instanceof Date ? kstDateStr(value) : value.slice(0, 10);

/**
 * 주문에 의해 생성된 포인트 원장을 지우면서 코어 delete_point의 사용분 재배분과
 * 회원 누적 포인트를 같은 트랜잭션 안에서 재구성한다.
 */
async function deleteExclusiveOrderPoints(
  connection: PoolConnection,
  odId: string,
  mbId: string,
): Promise<void> {
  if (mbId === '') return;

  const [rows] = await connection.query<LockedPointRow[]>(
    `SELECT po_id, po_content, po_point, po_use_point, po_expired, po_expire_date,
            po_rel_table, po_rel_id, po_rel_action
       FROM g5_point
      WHERE mb_id = ?
      ORDER BY po_id ASC
      FOR UPDATE`,
    [mbId],
  );
  const targetRows = rows.filter(
    (row) =>
      row.po_content === `주문번호 ${odId} 결제` ||
      (row.po_rel_table === '@shop_order' && row.po_rel_id === odId) ||
      (row.po_rel_table === '@delivery' && row.po_rel_action.startsWith(`${odId},`)),
  );
  if (targetRows.length === 0) return;

  const targetIds = new Set(targetRows.map((row) => row.po_id));
  const remainingRows = rows
    .filter((row) => !targetIds.has(row.po_id))
    .map((row) => ({ ...row }));
  const today = kstDateTimeStr(new Date()).slice(0, 10);

  // 결제 시 차감된 포인트를 가장 최근에 사용 처리된 비대상 적립행부터 환원한다.
  let release = targetRows.reduce(
    (sum, row) => sum + (row.po_point < 0 ? Math.abs(row.po_point) : 0),
    0,
  );
  for (const row of [...remainingRows].reverse()) {
    if (release === 0) break;
    if (row.po_expired === 1 || row.po_use_point <= 0) continue;
    const restored = Math.min(row.po_use_point, release);
    const restoredExpired =
      row.po_expired === 100 &&
      (pointExpireDate(row.po_expire_date) === '9999-12-31' ||
        pointExpireDate(row.po_expire_date) >= today)
        ? 0
        : row.po_expired;
    await connection.query(
      `UPDATE g5_point
          SET po_use_point = po_use_point - ?, po_expired = ?
        WHERE po_id = ?`,
      [restored, restoredExpired, row.po_id],
    );
    row.po_use_point -= restored;
    row.po_expired = restoredExpired;
    release -= restored;
  }

  // 삭제할 적립행에서 이미 사용된 양은 가장 오래된 다른 적립행에 다시 배분한다.
  let consume = targetRows.reduce(
    (sum, row) => sum + (row.po_point >= 0 ? row.po_use_point : 0),
    0,
  );
  for (const row of remainingRows) {
    if (consume === 0) break;
    if (row.po_expired !== 0 || row.po_point <= row.po_use_point) continue;
    const available = row.po_point - row.po_use_point;
    const used = Math.min(available, consume);
    const nextUsePoint = row.po_use_point + used;
    const nextExpired = nextUsePoint >= row.po_point ? 100 : row.po_expired;
    await connection.query(
      `UPDATE g5_point SET po_use_point = ?, po_expired = ? WHERE po_id = ?`,
      [nextUsePoint, nextExpired, row.po_id],
    );
    row.po_use_point = nextUsePoint;
    row.po_expired = nextExpired;
    consume -= used;
  }

  const targetIdList = [...targetIds];
  const placeholders = targetIdList.map(() => '?').join(', ');
  await connection.query(`DELETE FROM g5_point WHERE po_id IN (${placeholders})`, targetIdList);

  // po_mb_point는 각 시점의 누계이므로 삭제 후 남은 원장을 처음부터 다시 맞춘다.
  let memberPoint = 0;
  for (const row of remainingRows) {
    memberPoint += row.po_point;
    await connection.query(`UPDATE g5_point SET po_mb_point = ? WHERE po_id = ?`, [
      memberPoint,
      row.po_id,
    ]);
  }
  await connection.query(`UPDATE g5_member SET mb_point = ? WHERE mb_id = ?`, [memberPoint, mbId]);
}

/** 주문의 로컬 주문·결제 관련 행을 원자적으로 물리삭제한다(코어 소프트삭제와 다른 경로).
 *
 *  대상 cart 행은 둘 중 하나다:
 *   · exclusiveCart 지정 — 그 행 하나. 형제가 있으면 'shared'로 중단(SmartBOM 단일 Case).
 *   · deleteAllCarts    — 주문에 달린 **모든** cart 행. 형제 견적의 주문까지 지우는
 *                         PCB 강제 삭제 전용이라 호출부가 그 사실을 경고한 뒤에만 쓴다.
 *  결제 흔적(입금·포인트·쿠폰·PG거래)이 있으면 allowPaymentEvidence 없이는 'paid'로 막는다. */
async function purgeOrderRows(
  odId: string,
  actorMbId: string,
  ip: string,
  exclusiveCart: OrderDeleteExclusiveCart | null,
  options: OrderDeleteOptions,
): Promise<OrderDeleteOutcome> {
  const connection = await getG5Pool().getConnection();
  try {
    await connection.beginTransaction();
    const [orderRows] = await connection.query<RowDataPacket[]>(
      {
        sql: `SELECT * FROM g5_shop_order WHERE od_id = ? FOR UPDATE`,
        typeCast: (field: { string: () => string | null }) => field.string(),
      },
      [odId],
    );
    const order = orderRows[0];
    if (order === undefined) {
      await connection.rollback();
      return 'not_found';
    }
    if (hasOrderPaymentEvidence(order) && options.allowPaymentEvidence !== true) {
      await connection.rollback();
      return 'paid';
    }

    const [cartRows] = await connection.query<RowDataPacket[]>(
      `SELECT ct_id, ct_status, ct_stock_use, ct_qty, it_id, io_id
         FROM g5_shop_cart
        WHERE od_id = ?
        ORDER BY ct_id ASC
        FOR UPDATE`,
      [odId],
    );

    // 삭제할 cart 행 확정 — 배타 모드는 프리뷰가 본 그 행만, 전체 모드는 남은 전부.
    let targets: RowDataPacket[];
    if (exclusiveCart === null) {
      targets = cartRows;
    } else {
      const expectedCtStatus = exclusiveCart.ctStatus ?? '주문';
      const target = cartRows.find((row) => Number(row.ct_id) === exclusiveCart.ctId);
      if (
        target === undefined ||
        String(target.it_id) !== exclusiveCart.itId ||
        String(target.io_id) !== exclusiveCart.ioId ||
        String(target.ct_status) !== expectedCtStatus
      ) {
        await connection.rollback();
        return 'stale';
      }
      if (cartRows.length !== 1) {
        await connection.rollback();
        return 'shared';
      }
      targets = [target];
    }

    // reset은 과거 복원 흔적도 없애며, audited는 중복 백업을 지운 뒤 현재 스냅샷 1건만 남긴다.
    await connection.query(`DELETE FROM g5_shop_order_delete WHERE de_key = ?`, [odId]);
    if (options.retainBackup !== false) {
      await connection.query(
        `INSERT INTO g5_shop_order_delete
           SET de_key = ?, de_data = ?, mb_id = ?, de_ip = ?, de_datetime = NOW()`,
        [
          odId,
          phpSerializeAssoc(order as Record<string, string | null>),
          actorMbId,
          ip,
        ],
      );
    }

    const mbId = String(order.mb_id ?? '');
    await deleteExclusiveOrderPoints(connection, odId, mbId);
    await connection.query(`DELETE FROM g5_shop_coupon_log WHERE od_id = ?`, [odId]);
    await connection.query(`DELETE FROM g5_shop_coupon WHERE od_id = ?`, [odId]);
    await connection.query(`DELETE FROM g5_shop_order_data WHERE od_id = ?`, [odId]);
    await connection.query(`DELETE FROM g5_shop_personalpay WHERE od_id = ?`, [odId]);
    await connection.query(`DELETE FROM g5_shop_order_post_log WHERE oid = ?`, [odId]);
    await connection.query(`DELETE FROM g5_shop_inicis_log WHERE oid = ?`, [odId]);

    // 재고 환원 → cart 물리삭제를 행별로. 대상이 여럿이면 상품/옵션마다 각각 되돌린다.
    for (const target of targets) {
      const quantity = Number(target.ct_qty ?? 0);
      if (Number(target.ct_stock_use ?? 0) === 1 && quantity > 0) {
        if (String(target.io_id ?? '') !== '') {
          await connection.query(
            `UPDATE g5_shop_item_option
                SET io_stock_qty = io_stock_qty + ?
              WHERE it_id = ? AND io_id = ?`,
            [quantity, String(target.it_id), String(target.io_id)],
          );
        } else {
          await connection.query(
            `UPDATE g5_shop_item SET it_stock_qty = it_stock_qty + ? WHERE it_id = ?`,
            [quantity, String(target.it_id)],
          );
        }
      }

      const [deletedCart] = await connection.query<ResultSetHeader>(
        `DELETE FROM g5_shop_cart
          WHERE od_id = ? AND ct_id = ? AND it_id = ? AND io_id = ? AND ct_status = ?`,
        [
          odId,
          Number(target.ct_id),
          String(target.it_id),
          String(target.io_id ?? ''),
          String(target.ct_status),
        ],
      );
      if (deletedCart.affectedRows !== 1) throw new Error('order cart changed during delete');
    }

    const [deletedOrder] = await connection.query<ResultSetHeader>(
      `DELETE FROM g5_shop_order WHERE od_id = ?`,
      [odId],
    );
    if (deletedOrder.affectedRows !== 1) throw new Error('order changed during delete');

    for (const itId of new Set(targets.map((t) => String(t.it_id)))) {
      await connection.query(
        `UPDATE g5_shop_item SET it_sum_qty =
           (SELECT COALESCE(SUM(ct_qty), 0) FROM g5_shop_cart
             WHERE it_id = ? AND ct_status = '완료')
         WHERE it_id = ?`,
        [itId, itId],
      );
    }
    await connection.commit();
    return 'deleted';
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function deleteUnpaidOrder(
  odId: string,
  actorMbId: string,
  ip: string,
  exclusiveCart?: OrderDeleteExclusiveCart,
  options?: OrderDeleteOptions,
): Promise<OrderDeleteOutcome> {
  if (exclusiveCart !== undefined && options?.deleteExclusiveCart === true) {
    return purgeOrderRows(odId, actorMbId, ip, exclusiveCart, options);
  }
  // 강제 전체 삭제 — 형제 cart까지 물리삭제하고 포인트·쿠폰·PG 로그도 정리한다.
  // (아래 일반 경로의 DELETE 는 결제 흔적 가드가 SQL 에 박혀 있어 결제 주문을 못 지운다.)
  if (options?.deleteAllCarts === true) {
    return purgeOrderRows(odId, actorMbId, ip, null, options);
  }
  const pool = getG5Pool();
  // 백업 정확도를 위해 모든 컬럼을 DB 문자열 표현 그대로 받는다(PHP sql_fetch 와 동일 —
  // datetime 도 'Y-m-d H:i:s' 문자열). serialize 바이트가 코어와 일치해 복원 UI 와 호환.
  const [rows] = await pool.query<RowDataPacket[]>(
    {
      sql: `SELECT * FROM g5_shop_order WHERE od_id = ?`,
      typeCast: (field: { string: () => string | null }) => field.string(),
    },
    [odId],
  );
  const od = rows[0];
  if (od === undefined) return 'not_found';
  if (hasOrderPaymentEvidence(od)) return 'paid'; // 결제·수납 흔적 — 삭제 금지(호출부 차단)

  if (exclusiveCart !== undefined) {
    const [targetRows] = await pool.query<RowDataPacket[]>(
      `SELECT ct_id FROM g5_shop_cart
        WHERE od_id = ? AND ct_id = ? AND it_id = ? AND io_id = ? AND ct_status = '주문'
        LIMIT 1`,
      [odId, exclusiveCart.ctId, exclusiveCart.itId, exclusiveCart.ioId],
    );
    if (targetRows.length === 0) return 'stale';
    const [siblings] = await pool.query<RowDataPacket[]>(
      `SELECT ct_id FROM g5_shop_cart WHERE od_id = ? AND ct_id <> ? LIMIT 1`,
      [odId, exclusiveCart.ctId],
    );
    if (siblings.length > 0) return 'shared';
  }

  const retainBackup = options?.retainBackup !== false;
  let backupId: number | null = null;
  if (retainBackup) {
    const deData = phpSerializeAssoc(od);
    const [backup] = await pool.query<ResultSetHeader>(
      `INSERT INTO g5_shop_order_delete
         SET de_key = ?, de_data = ?, mb_id = ?, de_ip = ?, de_datetime = NOW()`,
      [odId, deData, actorMbId, ip],
    );
    backupId = backup.insertId;
  }

  const exclusiveGuard =
    exclusiveCart === undefined
      ? ''
      : ` AND EXISTS (
            SELECT 1 FROM g5_shop_cart target
             WHERE target.od_id = ? AND target.ct_id = ?
               AND target.it_id = ? AND target.io_id = ? AND target.ct_status = '주문'
          )
          AND NOT EXISTS (
            SELECT 1 FROM g5_shop_cart c WHERE c.od_id = ? AND c.ct_id <> ?
          )`;
  const deleteParams: (string | number)[] = [odId];
  if (exclusiveCart !== undefined) {
    deleteParams.push(
      odId,
      exclusiveCart.ctId,
      exclusiveCart.itId,
      exclusiveCart.ioId,
      odId,
      exclusiveCart.ctId,
    );
  }
  const [deleted] = await pool.query<ResultSetHeader>(
    `DELETE FROM g5_shop_order
      WHERE od_id = ?
        AND od_status = '주문'
        AND COALESCE(od_receipt_price, 0) = 0
        AND COALESCE(od_receipt_point, 0) = 0
        AND COALESCE(od_cart_coupon, 0) = 0
        AND COALESCE(od_coupon, 0) = 0
        AND COALESCE(od_send_coupon, 0) = 0
        AND COALESCE(od_tno, '') = ''${exclusiveGuard}`,
    deleteParams,
  );
  if (deleted.affectedRows === 0) {
    // 보호 조건이 프리뷰 뒤 바뀐 경우 잘못 남은 복원행까지 제거하고 현재 상태를 분류한다.
    if (backupId !== null) {
      await pool.query(`DELETE FROM g5_shop_order_delete WHERE de_id = ?`, [backupId]);
    }
    const [currentRows] = await pool.query<RowDataPacket[]>(
      `SELECT od_status, od_receipt_price, od_receipt_point,
              od_cart_coupon, od_coupon, od_send_coupon, od_tno
         FROM g5_shop_order WHERE od_id = ?`,
      [odId],
    );
    const current = currentRows[0];
    if (current === undefined) return 'not_found';
    if (exclusiveCart !== undefined) {
      const [targetRows] = await pool.query<RowDataPacket[]>(
        `SELECT ct_id FROM g5_shop_cart
          WHERE od_id = ? AND ct_id = ? AND it_id = ? AND io_id = ? AND ct_status = '주문'
          LIMIT 1`,
        [odId, exclusiveCart.ctId, exclusiveCart.itId, exclusiveCart.ioId],
      );
      if (targetRows.length === 0) return 'stale';
      const [siblings] = await pool.query<RowDataPacket[]>(
        `SELECT ct_id FROM g5_shop_cart WHERE od_id = ? AND ct_id <> ? LIMIT 1`,
        [odId, exclusiveCart.ctId],
      );
      if (siblings.length > 0) return 'shared';
    }
    return 'paid';
  }

  if (exclusiveCart === undefined) {
    await pool.query(
      `UPDATE g5_shop_cart SET ct_status = '삭제' WHERE od_id = ? AND ct_status = '주문'`,
      [odId],
    );
  } else {
    // 단일 Case 경로는 DELETE 가 형제 부재를 확인한 바로 그 행만 바꾼다. 주문 헤더
    // 삭제 직후 새 행이 같은 od_id에 유입되는 극소 경합에서도 타 행을 건드리지 않는다.
    await pool.query(
      `UPDATE g5_shop_cart
          SET ct_status = '삭제'
        WHERE od_id = ? AND ct_id = ? AND it_id = ? AND io_id = ? AND ct_status = '주문'`,
      [odId, exclusiveCart.ctId, exclusiveCart.itId, exclusiveCart.ioId],
    );
  }
  return 'deleted';
}

// PHP serialize() 재현 — g5_shop_order 백업을 코어(orderlistdelete.php)와 동일 형식으로
// 저장하기 위한 최소 구현. 입력은 전 컬럼이 문자열(or NULL)인 assoc(위 typeCast 로 보장).
// 문자열 길이는 PHP strlen 과 같이 UTF-8 바이트 기준.
function phpSerializeAssoc(row: Record<string, string | null>): string {
  const entries = Object.entries(row);
  const phpStr = (s: string): string => `s:${String(Buffer.byteLength(s, 'utf8'))}:"${s}";`;
  let out = `a:${String(entries.length)}:{`;
  for (const [key, val] of entries) {
    out += phpStr(key);
    out += val === null ? 'N;' : phpStr(val);
  }
  out += '}';
  return out;
}

// ── 회원 표시 정보 SELECT (한정 예외 ⑤) ─────────────────────────────────────
// 관리자 견적 관리에서 신청자(이름·연락처·이메일)를 보여주기 위한 read-only 조회.
// sp_order_spec.mbId(JWT 클레임 유래)와 표시 시점에만 조인하며, 이 최소 컬럼
// SELECT 이상으로 스키마 결합을 넓히지 않는다.
export interface G5Member {
  mbId: string;
  name: string;
  nick: string;
  email: string;
  hp: string;
  tel: string;
}

export interface MemberContactRow {
  name: string;
  email: string;
  hp: string;
  tel: string;
  legacyCompany: string;
}

// ⑤ 본인 연락처 — 호출자는 검증된 JWT 의 mbId 만 전달한다. 인증/주소/메모는 읽지 않는다.
export async function getMemberContactRow(mbId: string): Promise<MemberContactRow | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT mb_name, mb_email, mb_hp, mb_tel, mb_2 FROM g5_member
      WHERE mb_id = ? AND mb_leave_date = '' AND mb_intercept_date = '' LIMIT 1`,
    [mbId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    name: String(row.mb_name ?? ''),
    email: String(row.mb_email ?? ''),
    hp: String(row.mb_hp ?? ''),
    tel: String(row.mb_tel ?? ''),
    legacyCompany: String(row.mb_2 ?? ''),
  };
}

export async function getMembersByIds(mbIds: string[]): Promise<Map<string, G5Member>> {
  const map = new Map<string, G5Member>();
  const ids = [...new Set(mbIds)].filter((id) => id !== '');
  if (ids.length === 0) return map;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT mb_id, mb_name, mb_nick, mb_email, mb_hp, mb_tel
       FROM g5_member WHERE mb_id IN (${ids.map(() => '?').join(',')})`,
    ids,
  );
  for (const row of rows) {
    const mbId = String(row.mb_id);
    map.set(mbId, {
      mbId,
      name: String(row.mb_name),
      nick: String(row.mb_nick),
      email: String(row.mb_email),
      hp: String(row.mb_hp),
      tel: String(row.mb_tel),
    });
  }
  return map;
}

// ── 주문자명 배치 조회 (한정 예외 ⑤ 연장) ───────────────────────────────────
// 관리자 PCB 목록의 '고객명' 열은 주문 시점 스냅샷(od_name)을 현재 회원 이름보다
// 우선한다 — Case 상세 카드(toAdminCaseCustomer)와 같은 규칙의 목록 면이다.
// 목록은 한 페이지에 스펙 수십 건을 그리므로 ct_id 를 모아 한 쿼리로 받는다.
// ⚠ 장바구니 행(ct_status='쇼핑')은 주문 전이다 — od_id 컬럼이 있어도 주문자명으로
//   쓰지 않는다(listPcbCaseSpecs 의 '주문됨' 판정과 같은 사전).
export async function getOrderNamesByCtIds(ctIds: number[]): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  const ids = [...new Set(ctIds)];
  if (ids.length === 0) return map;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT c.ct_id, o.od_name
       FROM g5_shop_cart c
       JOIN g5_shop_order o ON o.od_id = c.od_id
      WHERE c.ct_id IN (${ids.map(() => '?').join(',')})
        AND c.ct_status <> '쇼핑'`,
    ids,
  );
  for (const row of rows) {
    const name = String(row.od_name ?? '').trim();
    if (name !== '') map.set(Number(row.ct_id), name);
  }
  return map;
}

// ── 발신처(쇼핑몰) 견적 프로필 SELECT (한정 예외 ⑦) ─────────────────────────
// 관리자 견적서(A4)의 발신(공급자) 정보. 하드코딩 대신 영카트 기본환경설정
// (g5_shop_default)을 재사용한다 — read-only, 아래 컬럼만. 쓰기 절대 금지.
// 로컬 DB 는 설치 더미값("회사명" 등)이 그대로 표시되는 것이 정상(실값은 운영 절차).
export interface ShopEstimateProfile {
  name: string; // de_admin_company_name (상호)
  owner: string; // de_admin_company_owner (대표자)
  tel: string; // de_admin_company_tel
  zip: string; // de_admin_company_zip
  addr: string; // de_admin_company_addr
  managerName: string; // de_admin_info_name (담당자)
  managerEmail: string; // de_admin_info_email
  bankAccount: string; // de_bank_account (결제계좌)
}

export async function getShopEstimateProfile(): Promise<ShopEstimateProfile | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT de_admin_company_name, de_admin_company_owner, de_admin_company_tel,
            de_admin_company_zip, de_admin_company_addr, de_admin_info_name,
            de_admin_info_email, de_bank_account
       FROM g5_shop_default LIMIT 1`,
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    name: String(row.de_admin_company_name ?? ''),
    owner: String(row.de_admin_company_owner ?? ''),
    tel: String(row.de_admin_company_tel ?? ''),
    zip: String(row.de_admin_company_zip ?? ''),
    addr: String(row.de_admin_company_addr ?? ''),
    managerName: String(row.de_admin_info_name ?? ''),
    managerEmail: String(row.de_admin_info_email ?? ''),
    bankAccount: String(row.de_bank_account ?? ''),
  };
}

// ── 사업자정보 read/write (카탈로그 ⑱) ──────────────────────────────────────
// 관리자 설정 > 사업자정보 탭. g5_shop_default 의 de_admin_* 11컬럼(싱글턴 행)을 읽고
// 쓴다. ⑦ getShopEstimateProfile 과 목적·쓰기여부가 달라 분리. 필드명은 api-contract
// BusinessInfo 와 일치시켜 라우트에서 매핑 없이 그대로 응답에 실을 수 있게 한다.
export interface BusinessInfo {
  companyName: string; // de_admin_company_name (회사명)
  ownerName: string; // de_admin_company_owner (대표자명)
  businessNo: string; // de_admin_company_saupja_no (사업자등록번호)
  tel: string; // de_admin_company_tel (대표전화 = SMS 발신번호)
  fax: string; // de_admin_company_fax (팩스)
  mailOrderNo: string; // de_admin_tongsin_no (통신판매업 신고번호)
  bugaNo: string; // de_admin_buga_no (부가통신 사업자번호)
  zip: string; // de_admin_company_zip (사업장우편번호)
  addr: string; // de_admin_company_addr (사업장주소)
  infoManagerName: string; // de_admin_info_name (정보관리책임자명)
  infoManagerEmail: string; // de_admin_info_email (정보책임자 e-mail)
}

export async function getBusinessInfo(): Promise<BusinessInfo | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT de_admin_company_name, de_admin_company_owner, de_admin_company_saupja_no,
            de_admin_company_tel, de_admin_company_fax, de_admin_tongsin_no,
            de_admin_buga_no, de_admin_company_zip, de_admin_company_addr,
            de_admin_info_name, de_admin_info_email
       FROM g5_shop_default LIMIT 1`,
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    companyName: String(row.de_admin_company_name ?? ''),
    ownerName: String(row.de_admin_company_owner ?? ''),
    businessNo: String(row.de_admin_company_saupja_no ?? ''),
    tel: String(row.de_admin_company_tel ?? ''),
    fax: String(row.de_admin_company_fax ?? ''),
    mailOrderNo: String(row.de_admin_tongsin_no ?? ''),
    bugaNo: String(row.de_admin_buga_no ?? ''),
    zip: String(row.de_admin_company_zip ?? ''),
    addr: String(row.de_admin_company_addr ?? ''),
    infoManagerName: String(row.de_admin_info_name ?? ''),
    infoManagerEmail: String(row.de_admin_info_email ?? ''),
  };
}

// 11컬럼 일괄 UPDATE — WHERE 없음(싱글턴 행). fields 는 이미 검증·정제 완료된 값이며
// 도메인 판단(tel 검증·owner 가드·sanitize)은 라우트가 수행한다(updateMemberInfo 철학).
// 코어 configformupdate.php:273-283 미러(단 사업자정보 11컬럼만 SET).
export async function updateBusinessInfo(fields: BusinessInfo): Promise<number> {
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_shop_default SET
        de_admin_company_name = ?, de_admin_company_owner = ?, de_admin_company_saupja_no = ?,
        de_admin_company_tel = ?, de_admin_company_fax = ?, de_admin_tongsin_no = ?,
        de_admin_buga_no = ?, de_admin_company_zip = ?, de_admin_company_addr = ?,
        de_admin_info_name = ?, de_admin_info_email = ?`,
    [
      fields.companyName,
      fields.ownerName,
      fields.businessNo,
      fields.tel,
      fields.fax,
      fields.mailOrderNo,
      fields.bugaNo,
      fields.zip,
      fields.addr,
      fields.infoManagerName,
      fields.infoManagerEmail,
    ],
  );
  return res.affectedRows;
}

// ── ⑳ g5_shop_banner 메인 슬라이드 read/write ───────────────────────────────
// 관리자 메인 슬라이드 관리(sp-vue /app/admin/slides). 홈 브릿지 theme/sp-lite/inc/
// main_slider.php 가 bn_position='메인' 배너를 owlCarousel 로 렌더 → 여기서 그 데이터를
// CRUD 한다. bn_device 는 'both' 고정(브릿지가 pc|both 만 렌더). 날짜는 DATE_FORMAT 문자열
// (⑫ 관례). 코어 정합성(규율 3): 이미지 실파일 data/banner/{bn_id} 는 lib/banner-image.ts
// 가 관리하며 삭제는 행+파일 동반(코어 bannerformupdate.php:52 는 INSERT 전 auto_increment=1
// 리셋이라 bn_id 재사용 가능 → 파일만 남으면 옛 이미지 부활, 이를 방지). 이미지 교체 시
// bn_time 갱신(캐시버스팅 — 브릿지가 ?v=bn_time 로 무효화). 영카트 배너관리(/adm)와 같은
// 테이블 공유(점진 이관, MyISAM last-write-wins).
const MAIN_BANNER_POSITION = '메인';

export interface MainBanner {
  id: number; // bn_id
  title: string; // bn_alt
  linkUrl: string; // bn_url ('' 면 링크 없음)
  newWindow: boolean; // bn_new_win
  order: number; // bn_order
  beginAt: string; // bn_begin_time 'YYYY-MM-DD HH:mm:ss'
  endAt: string; // bn_end_time
  updatedAt: string; // bn_time 'YYYYMMDDHHmmss'(캐시버스팅 토큰)
}

function toMainBanner(row: RowDataPacket): MainBanner {
  return {
    id: Number(row.bn_id ?? 0),
    title: String(row.bn_alt ?? ''),
    linkUrl: String(row.bn_url ?? ''),
    newWindow: Number(row.bn_new_win ?? 0) === 1,
    order: Number(row.bn_order ?? 0),
    beginAt: String(row.bn_begin_time ?? ''),
    endAt: String(row.bn_end_time ?? ''),
    updatedAt: String(row.bn_time ?? ''),
  };
}

const MAIN_BANNER_SELECT = `SELECT bn_id, bn_alt, bn_url, bn_new_win, bn_order,
    DATE_FORMAT(bn_begin_time, '%Y-%m-%d %H:%i:%s') AS bn_begin_time,
    DATE_FORMAT(bn_end_time,   '%Y-%m-%d %H:%i:%s') AS bn_end_time,
    DATE_FORMAT(bn_time,       '%Y%m%d%H%i%s')      AS bn_time
  FROM g5_shop_banner`;

export async function listMainBanners(): Promise<MainBanner[]> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `${MAIN_BANNER_SELECT} WHERE bn_position = ? ORDER BY bn_order, bn_id`,
    [MAIN_BANNER_POSITION],
  );
  return rows.map(toMainBanner);
}

export async function getMainBannerById(id: number): Promise<MainBanner | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `${MAIN_BANNER_SELECT} WHERE bn_id = ? AND bn_position = ?`,
    [id, MAIN_BANNER_POSITION],
  );
  const row = rows[0];
  return row === undefined ? null : toMainBanner(row);
}

export interface MainBannerWrite {
  title: string;
  linkUrl: string;
  newWindow: boolean;
  beginAt: string; // 'YYYY-MM-DD HH:mm:ss'
  endAt: string;
}

export async function createMainBanner(fields: MainBannerWrite): Promise<number> {
  const pool = getG5Pool();
  const [maxRows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(MAX(bn_order), 0) + 1 AS next_order
       FROM g5_shop_banner WHERE bn_position = ?`,
    [MAIN_BANNER_POSITION],
  );
  const nextOrder = Number(maxRows[0]?.next_order ?? 1);
  const now = kstDateTimeStr(new Date());
  const [res] = await pool.query<ResultSetHeader>(
    `INSERT INTO g5_shop_banner
        SET bn_alt = ?, bn_url = ?, bn_device = 'both', bn_position = ?,
            bn_border = '0', bn_new_win = ?, bn_begin_time = ?, bn_end_time = ?,
            bn_time = ?, bn_hit = '0', bn_order = ?`,
    [fields.title, fields.linkUrl, MAIN_BANNER_POSITION, fields.newWindow ? 1 : 0,
     fields.beginAt, fields.endAt, now, nextOrder],
  );
  return res.insertId;
}

// touchImage=true(이미지 교체) 일 때만 bn_time 갱신 → 브릿지 캐시버스팅 무효화.
export async function updateMainBanner(
  id: number,
  fields: MainBannerWrite,
  touchImage: boolean,
): Promise<number> {
  const sets = ['bn_alt = ?', 'bn_url = ?', 'bn_new_win = ?', 'bn_begin_time = ?', 'bn_end_time = ?'];
  const params: (string | number)[] = [
    fields.title, fields.linkUrl, fields.newWindow ? 1 : 0, fields.beginAt, fields.endAt,
  ];
  if (touchImage) {
    sets.push('bn_time = ?');
    params.push(kstDateTimeStr(new Date()));
  }
  params.push(id, MAIN_BANNER_POSITION);
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_shop_banner SET ${sets.join(', ')} WHERE bn_id = ? AND bn_position = ?`,
    params,
  );
  return res.affectedRows;
}

// 행 삭제만 — 이미지 파일 삭제는 라우트가 lib/banner-image 로 동반 수행(디스크 경로 의존).
export async function deleteMainBannerRow(id: number): Promise<boolean> {
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `DELETE FROM g5_shop_banner WHERE bn_id = ? AND bn_position = ?`,
    [id, MAIN_BANNER_POSITION],
  );
  return res.affectedRows > 0;
}

// 표시 순서대로 bn_order 재부여(1..n). 배너 수가 적어 개별 UPDATE 로 충분.
export async function reorderMainBanners(ids: number[]): Promise<void> {
  const pool = getG5Pool();
  for (let i = 0; i < ids.length; i++) {
    await pool.query<ResultSetHeader>(
      `UPDATE g5_shop_banner SET bn_order = ? WHERE bn_id = ? AND bn_position = ?`,
      [i + 1, ids[i], MAIN_BANNER_POSITION],
    );
  }
}

// ── ㉔ 게시판 설정 read/write ────────────────────────────────────────────────
/** 계약의 칸 이름 → g5_board 열. 값의 모양을 바꾸는 일은 routes/admin-boards.ts 가 한다. */
const BOARD_COLUMNS = {
  subject: ['bo_subject'],
  groupId: ['gr_id'],
  order: ['bo_order'],
  useCategory: ['bo_use_category'],
  categoryList: ['bo_category_list'],
  listLevel: ['bo_list_level'],
  readLevel: ['bo_read_level'],
  writeLevel: ['bo_write_level'],
  replyLevel: ['bo_reply_level'],
  commentLevel: ['bo_comment_level'],
  uploadLevel: ['bo_upload_level'],
  downloadLevel: ['bo_download_level'],
  useSecret: ['bo_use_secret'],
  useEditor: ['bo_use_dhtml_editor'],
  useEmail: ['bo_use_email'],
  uploadCount: ['bo_upload_count'],
  uploadSize: ['bo_upload_size'],
  skin: ['bo_skin', 'bo_mobile_skin'],
  pageRows: ['bo_page_rows', 'bo_mobile_page_rows'],
  readPoint: ['bo_read_point'],
  writePoint: ['bo_write_point'],
  commentPoint: ['bo_comment_point'],
  downloadPoint: ['bo_download_point'],
} as const;
type BoardColumnKey = keyof typeof BOARD_COLUMNS;
type BoardTextKey = 'subject' | 'groupId' | 'categoryList' | 'skin';
export type BoardFields = Record<BoardTextKey, string> & Record<Exclude<BoardColumnKey, BoardTextKey>, number>;
export interface BoardRow extends BoardFields {
  boTable: string;
  writeCount: number;
}

export async function listBoards(): Promise<BoardRow[]> {
  const columns = Object.entries(BOARD_COLUMNS).map(([key, [column]]) => `${column} AS \`${key}\``);
  return poolConn().rows<BoardRow>(
    `SELECT bo_table AS boTable, bo_count_write AS writeCount, ${columns.join(', ')} FROM g5_board ORDER BY gr_id, bo_order, bo_table`,
    [],
  );
}

export async function listBoardGroups(): Promise<{ id: string; name: string }[]> {
  return poolConn().rows('SELECT gr_id AS id, gr_subject AS name FROM g5_group ORDER BY gr_order, gr_id', []);
}

export async function getBoardTheme(): Promise<string> {
  const [row] = await poolConn().rows<{ theme: string | null }>('SELECT cf_theme AS theme FROM g5_config LIMIT 1', []);
  return row?.theme ?? '';
}

/** 켜 둔 메뉴 중 게시판으로 가는 것. */
export async function listBoardMenus(): Promise<{ name: string; link: string }[]> {
  return poolConn().rows("SELECT me_name AS name, me_link AS link FROM g5_menu WHERE me_use = 1 AND me_link LIKE '%bo_table=%' ORDER BY me_order, me_code", []);
}

/** 게시판마다 마지막 글(답글 포함, 댓글 제외)의 시각. 표가 없는 게시판은 빠진다. */
export async function lastBoardPosts(boTables: readonly string[]): Promise<Map<string, string>> {
  const conn = poolConn();
  const names = boTables.filter((name) => /^[A-Za-z0-9_]{1,20}$/.test(name));
  const found = await Promise.all(names.map(async (name): Promise<[string, string]> => {
    try {
      const [row] = await conn.rows<{ at: string | null }>(
        `SELECT DATE_FORMAT(MAX(wr_datetime), '%Y-%m-%d %H:%i:%s') AS at FROM \`g5_write_${name}\` WHERE wr_is_comment = 0`, []);
      return [name, row?.at ?? ''];
    } catch {
      return [name, ''];
    }
  }));
  return new Map(found);
}

/** 바꾼 칸만 쓴다. 그런 게시판이 없으면 false. */
export async function updateBoard(boTable: string, patch: Partial<BoardFields>): Promise<boolean> {
  const sets: string[] = [];
  const params: (string | number)[] = [];
  for (const [key, value] of Object.entries(patch) as [BoardColumnKey, string | number][]) {
    for (const column of BOARD_COLUMNS[key]) {
      sets.push(`${column} = ?`);
      params.push(value);
    }
  }
  const conn = poolConn();
  if (sets.length > 0) await conn.run(`UPDATE g5_board SET ${sets.join(', ')} WHERE bo_table = ?`, [...params, boTable]);
  // 같은 값으로 고치면 바뀐 줄이 0 이라 있는지는 따로 본다.
  return (await conn.rows('SELECT 1 FROM g5_board WHERE bo_table = ?', [boTable])).length > 0;
}

/** 전체검색 · 새글에 나오는가. 그런 게시판이 없으면 null. */
export async function getBoardSearchable(conn: G5Conn, boTable: string): Promise<boolean | null> {
  const [row] = await conn.rows<{ searchable: number | bigint }>('SELECT bo_use_search AS searchable FROM g5_board WHERE bo_table = ? FOR UPDATE', [boTable]);
  return row === undefined ? null : Number(row.searchable) === 1;
}
export async function setBoardSearchable(conn: G5Conn, boTable: string, searchable: boolean): Promise<void> {
  await conn.run('UPDATE g5_board SET bo_use_search = ? WHERE bo_table = ?', [searchable ? 1 : 0, boTable]);
}

// ── 주문 선택 플래그 UPDATE ─────────────────────────────────────────────────
// 코어 "주문하기"(cartupdate.php act=buy)를 행 단위로 재현: 버킷 선택 초기화(:45) 후
// 이번 주문 행만 ct_select=1. orderform.sub.php 는 ct_select='1' 행만 주문서에 올린다.
// 코어 경로는 it_id 단위 선택이라 공유 템플릿 상품에서는 견적 행이 뭉텅이로 선택됨 →
// ct_id 단위 정밀 선택이 필요해 sp-node 가 직접 수행(한정 예외 ④).
export async function selectCartRows(odId: string, ctIds: number[]): Promise<void> {
  if (ctIds.length === 0) return;
  const pool = getG5Pool();
  await pool.query(
    `UPDATE g5_shop_cart SET ct_select = '0', ct_select_time = '0000-00-00 00:00:00' WHERE od_id = ?`,
    [odId],
  );
  await pool.query(
    `UPDATE g5_shop_cart SET ct_select = '1', ct_select_time = NOW()
      WHERE ct_id IN (${ctIds.map(() => '?').join(',')})`,
    ctIds,
  );
}

// ── 회원 관리 목록/검색/카운트 (한정 예외 ⑧) ────────────────────────────────
// 관리자 회원 관리(/app/admin/members)의 read-only 조회. WHERE 는 파라미터 바인딩,
// LIKE 특수문자(%,_,\)는 escape(레거시엔 없던 방어). 가입일(from/to)은 g5 가 KST
// native 저장이라 문자열 그대로 비교한다(sp 의 UTC 저장과 다름) — to 는 +1일 미만.
// counts 는 탭 제외 필터만 적용한 단일 쿼리(배타 SUM), total 은 탭 카운트로 파생한다.

export interface MemberListRow {
  mbId: string;
  name: string;
  nick: string;
  email: string;
  hp: string;
  tel: string;
  level: number;
  point: number;
  memberType: string; // mb_1 (회원구분)
  legacyCompany: string; // mb_2 (레거시 회사명)
  interceptDate: string; // mb_intercept_date (YYYYMMDD 또는 '')
  leaveDate: string; // mb_leave_date (YYYYMMDD 또는 '')
  joinedAt: string; // DATE_FORMAT(mb_datetime)
  lastLoginAt: string | null; // NULLIF zero-date → null
}

export interface MemberCounts {
  all: number;
  normal: number;
  intercepted: number;
  left: number;
}

export interface SearchMembersParams {
  tab: 'all' | 'normal' | 'intercepted' | 'left';
  q: string | undefined;
  from: string | undefined; // YYYY-MM-DD
  to: string | undefined; // YYYY-MM-DD
  sort: 'joined' | 'lastLogin';
  page: number;
  pageSize: number;
}

export interface SearchMembersResult {
  rows: MemberListRow[];
  total: number;
  counts: MemberCounts;
}

// 목록/상세 공용 SELECT 컬럼(화이트리스트) — 민감 컬럼(mb_password·mb_dupinfo·
// mb_lost_certify·mb_certify·mb_email_certify2)은 절대 넣지 않는다.
const MEMBER_LIST_COLUMNS = `mb_id, mb_name, mb_nick, mb_email, mb_hp, mb_tel, mb_level, mb_point,
    mb_1, mb_2, mb_leave_date, mb_intercept_date,
    DATE_FORMAT(mb_datetime, '%Y-%m-%d %H:%i') AS joined_at,
    DATE_FORMAT(NULLIF(mb_today_login, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i') AS last_login_at`;

function mapMemberListRow(row: RowDataPacket): MemberListRow {
  return {
    mbId: String(row.mb_id),
    name: String(row.mb_name),
    nick: String(row.mb_nick),
    email: String(row.mb_email),
    hp: String(row.mb_hp),
    tel: String(row.mb_tel),
    level: Number(row.mb_level),
    point: Number(row.mb_point),
    memberType: String(row.mb_1),
    legacyCompany: String(row.mb_2),
    interceptDate: String(row.mb_intercept_date),
    leaveDate: String(row.mb_leave_date),
    joinedAt: String(row.joined_at ?? ''),
    lastLoginAt: row.last_login_at === null ? null : String(row.last_login_at),
  };
}

// 검색어·가입일 필터(탭 제외 — counts 와 목록이 공유). 바인딩 파라미터를 함께 반환.
function memberBaseFilter(params: SearchMembersParams): { conds: string[]; bind: string[] } {
  const conds: string[] = [];
  const bind: string[] = [];
  const q = params.q?.trim() ?? '';
  if (q !== '') {
    // LIKE 특수문자 escape 후 %…% 바인딩(MySQL 기본 escape 문자 = 백슬래시)
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    conds.push(
      '(mb_id LIKE ? OR mb_name LIKE ? OR mb_nick LIKE ? OR mb_email LIKE ? OR mb_hp LIKE ?)',
    );
    bind.push(like, like, like, like, like);
  }
  if (params.from !== undefined) {
    conds.push('mb_datetime >= ?');
    bind.push(`${params.from} 00:00:00`);
  }
  if (params.to !== undefined) {
    // 해당 일 포함 — 다음 날 00:00:00 미만
    conds.push('mb_datetime < DATE_ADD(?, INTERVAL 1 DAY)');
    bind.push(`${params.to} 00:00:00`);
  }
  return { conds, bind };
}

const whereClause = (conds: string[]): string =>
  conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

// 탭 조건(배타식) — 플레이스홀더 없는 상수 SQL.
const MEMBER_TAB_COND: Record<'normal' | 'intercepted' | 'left', string> = {
  normal: "mb_intercept_date = '' AND mb_leave_date = ''",
  intercepted: "mb_intercept_date <> '' AND mb_leave_date = ''",
  left: "mb_leave_date <> ''",
};

const MEMBER_SORT_COLUMN: Record<'joined' | 'lastLogin', string> = {
  joined: 'mb_datetime',
  lastLogin: 'mb_today_login',
};

export async function searchMembers(params: SearchMembersParams): Promise<SearchMembersResult> {
  const pool = getG5Pool();
  const base = memberBaseFilter(params);

  // counts — 탭 제외 필터만. 배타 SUM(mysql2 는 SUM 을 string 으로 줄 수 있어 Number 정규화).
  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS all_count,
            SUM(mb_leave_date <> '') AS left_count,
            SUM(mb_intercept_date <> '' AND mb_leave_date = '') AS intercepted_count
       FROM g5_member ${whereClause(base.conds)}`,
    base.bind,
  );
  const cr = countRows[0];
  const allCount = Number(cr?.all_count ?? 0);
  const leftCount = Number(cr?.left_count ?? 0);
  const interceptedCount = Number(cr?.intercepted_count ?? 0);
  const counts: MemberCounts = {
    all: allCount,
    left: leftCount,
    intercepted: interceptedCount,
    normal: allCount - leftCount - interceptedCount,
  };

  // total = 탭 카운트(배타 집계라 별도 total 쿼리 불필요)
  const total = params.tab === 'all' ? counts.all : counts[params.tab];

  // 목록 — base + 탭 조건. ORDER BY 화이트리스트 + mb_no DESC 타이브레이크.
  const listConds =
    params.tab === 'all' ? base.conds : [...base.conds, MEMBER_TAB_COND[params.tab]];
  const orderBy = `${MEMBER_SORT_COLUMN[params.sort]} DESC, mb_no DESC`;
  const offset = (params.page - 1) * params.pageSize;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${MEMBER_LIST_COLUMNS} FROM g5_member ${whereClause(listConds)}
      ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    [...base.bind, params.pageSize, offset],
  );

  return { rows: rows.map(mapMemberListRow), total, counts };
}

// 상세 — 목록 컬럼 + 주소·수신동의·인증일·메모·사업자 여분필드(mb_3~mb_9).
export interface MemberDetailRow extends MemberListRow {
  zip1: string;
  zip2: string;
  addr1: string;
  addr2: string;
  addr3: string;
  addrJibeon: string; // mb_addr_jibeon (지번 주소 — 주소 검색이 채운 값, '' 가능)
  emailCertifiedAt: string | null; // mb_email_certify, zero-date→null
  mailling: number; // mb_mailling
  sms: number; // mb_sms
  marketingAgree: number; // mb_marketing_agree
  memo: string; // mb_memo (관리자 메모, read-only)
  mb3: string; // 사업자번호
  mb4: string; // 대표자
  mb5: string; // 업태
  mb6: string; // 종목
  mb7: string; // 담당자명
  mb8: string; // 세금계산서 이메일
  mb9: string; // 담당자 전화
}

export async function getMemberDetailRow(mbId: string): Promise<MemberDetailRow | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ${MEMBER_LIST_COLUMNS},
            mb_zip1, mb_zip2, mb_addr1, mb_addr2, mb_addr3, mb_addr_jibeon,
            DATE_FORMAT(NULLIF(mb_email_certify, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i') AS email_certified_at,
            mb_mailling, mb_sms, mb_marketing_agree, mb_memo,
            mb_3, mb_4, mb_5, mb_6, mb_7, mb_8, mb_9
       FROM g5_member WHERE mb_id = ?`,
    [mbId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    ...mapMemberListRow(row),
    zip1: String(row.mb_zip1),
    zip2: String(row.mb_zip2),
    addr1: String(row.mb_addr1),
    addr2: String(row.mb_addr2),
    addr3: String(row.mb_addr3),
    addrJibeon: String(row.mb_addr_jibeon),
    emailCertifiedAt: row.email_certified_at === null ? null : String(row.email_certified_at),
    mailling: Number(row.mb_mailling),
    sms: Number(row.mb_sms),
    marketingAgree: Number(row.mb_marketing_agree),
    memo: String(row.mb_memo),
    mb3: String(row.mb_3),
    mb4: String(row.mb_4),
    mb5: String(row.mb_5),
    mb6: String(row.mb_6),
    mb7: String(row.mb_7),
    mb8: String(row.mb_8),
    mb9: String(row.mb_9),
  };
}

// cf_admin(최고관리자 mb_id) — 차단/레벨 변경 가드용(한정 예외 ⑧, g5_config 1컬럼만).
export async function getCfAdminId(): Promise<string> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(`SELECT cf_admin FROM g5_config LIMIT 1`);
  const row = rows[0];
  return row === undefined ? '' : String(row.cf_admin ?? '');
}

// ── 알림(메일/SMS) 발송 설정 SELECT (한정 예외 ⑧·⑦ — read-only) ────────────────
// 관리자 주문 화면의 메일/SMS 체크박스 노출 게이트. 코어 orderform.php(:717·825·851)의
// 설정 게이트를 sp-vue 목록·상세 공통으로 이식한다. 단 SMS 는 코어 상세(cf_sms_use truthy)
// 보다 좁혀 실발송(spcb/api/order-notify.php:119)과 동일하게 cf_sms_use==='icode' + 전이별
// de_sms_use4(입금)/de_sms_use5(배송) 로 맞춘다(노출-발송 정합). 정책 계산은 여기서 끝내고
// 라우트는 boolean 만 그대로 응답한다. 쓰기 절대 금지.
export interface NotifyConfig {
  mailAvailable: boolean;
  smsDepositAvailable: boolean;
  smsShippingAvailable: boolean;
}

export async function getNotifyConfig(): Promise<NotifyConfig> {
  const [cfgRows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT cf_email_use, cf_sms_use FROM g5_config LIMIT 1`,
  );
  const [defRows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT de_sms_use4, de_sms_use5 FROM g5_shop_default LIMIT 1`,
  );
  const cfg = cfgRows[0];
  const def = defRows[0];
  // cf_sms_use 는 문자열('icode'|''|…), cf_email_use·de_sms_useN 은 0/1(문자열일 수 있어 Number 정규화).
  const smsIcode = cfg !== undefined && String(cfg.cf_sms_use ?? '') === 'icode';
  return {
    mailAvailable: cfg !== undefined && Number(cfg.cf_email_use ?? 0) > 0,
    smsDepositAvailable: smsIcode && def !== undefined && Number(def.de_sms_use4 ?? 0) > 0,
    smsShippingAvailable: smsIcode && def !== undefined && Number(def.de_sms_use5 ?? 0) > 0,
  };
}

// ── 회원 차단/레벨 UPDATE (한정 예외 ⑨ — 2컬럼 한정) ─────────────────────────
// 이 두 함수 외에는 g5_member 를 절대 쓰지 않는다. 가드(탈퇴/self/cf_admin)는 라우트가
// 강제. MyISAM 무트랜잭션이나 단일행·단일컬럼이라 무해. affectedRows 는 반환만 하고 흐름
// 제어에 쓰지 않는다 — 동일값 UPDATE 가 0 을 줄 수 있어 멱등 200 과 충돌하므로, 존재 판정은
// 라우트의 사전 조회 가드(getMemberDetailRow → 404)가 담당한다.

// ymd = KST 오늘 YYYYMMDD(차단) 또는 ''(해제). PHP 는 매 요청 intercept 검사로 즉시 효력,
// sp JWT 는 최대 10분 잔존 후 me.php 재발급 거부 — 수용(주석 기록).
export async function setMemberIntercept(mbId: string, ymd: string): Promise<number> {
  const [result] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_member SET mb_intercept_date = ? WHERE mb_id = ?`,
    [ymd, mbId],
  );
  return result.affectedRows;
}

export async function setMemberLevel(mbId: string, level: number): Promise<number> {
  const [result] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_member SET mb_level = ? WHERE mb_id = ?`,
    [level, mbId],
  );
  return result.affectedRows;
}

// ── 회원 정보/메모 편집 UPDATE (카탈로그 ⑨-b) ────────────────────────────────
// 코어(adm/member_form_update.php) 정합성 이식. 가드 2종(미존재 404·탈퇴 409)은 라우트가
// 강제하며 self·cf_admin 은 허용(차단/레벨과 차등). affectedRows 는 반환만(멱등, ⑨-a 관례).

// 휴대폰 하이픈 정규화 — 코어 hyphen_hp_number(lib/common.lib.php:3419) 취지 이식.
// 숫자만 추출 후 (02|01X|3자리)-(가운데)-(끝 4자리) 하이픈. 휴대폰(01X 10~11자리)은 코어와
// 결과 100% 동일. 단 02 국번은 코어(끝 기준 3-N-4 → "021-234-…")와 달리 02- 로 분리 —
// mb_hp 는 휴대폰 필드라 실사용 무영향이고 오입력엔 우리 쪽이 정확(의도적 미세 개선).
export function hyphenHpNumber(hp: string): string {
  if (hp === '') return '';
  const digits = hp.replace(/[^0-9]/g, '');
  return digits.replace(/(^02.{0}|^01.{1}|[0-9]{3})([0-9]+)([0-9]{4})/, '$1-$2-$3');
}

// 중복 검사(카탈로그 ⑧) — 코어 exist_mb_* 와 동일하게 `= ? AND mb_id <> ?`(utf8 ci).
async function existsMemberColumn(
  column: 'mb_email' | 'mb_nick' | 'mb_hp',
  value: string,
  excludeMbId: string,
): Promise<boolean> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM g5_member WHERE ${column} = ? AND mb_id <> ?`,
    [value, excludeMbId],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}
export const existsMemberEmail = (email: string, excludeMbId: string): Promise<boolean> =>
  existsMemberColumn('mb_email', email, excludeMbId);
export const existsMemberNick = (nick: string, excludeMbId: string): Promise<boolean> =>
  existsMemberColumn('mb_nick', nick, excludeMbId);
export const existsMemberHp = (hp: string, excludeMbId: string): Promise<boolean> =>
  existsMemberColumn('mb_hp', hp, excludeMbId);

// 회원 정보 부분 갱신 — 컬럼 화이트리스트 맵으로 동적 SET(맵 밖 키는 타입 차원에서 불가).
// zip 3+2 분해·주소 변경 시 mb_addr_jibeon 초기화·hp 하이픈 정규화는 라우트가 결정해
// fields 로 전달한다(도메인 판단은 라우트, 이 함수는 화이트리스트 UPDATE 만).
export interface MemberInfoFields {
  mb_name?: string;
  mb_nick?: string;
  mb_email?: string;
  mb_hp?: string;
  mb_tel?: string;
  mb_zip1?: string;
  mb_zip2?: string;
  mb_addr1?: string;
  mb_addr2?: string;
  mb_addr3?: string;
  mb_addr_jibeon?: string;
}

const MEMBER_INFO_COLUMNS = [
  'mb_name',
  'mb_nick',
  'mb_email',
  'mb_hp',
  'mb_tel',
  'mb_zip1',
  'mb_zip2',
  'mb_addr1',
  'mb_addr2',
  'mb_addr3',
  'mb_addr_jibeon',
] as const;

export async function updateMemberInfo(mbId: string, fields: MemberInfoFields): Promise<number> {
  const sets: string[] = [];
  const bind: string[] = [];
  for (const col of MEMBER_INFO_COLUMNS) {
    const v = fields[col];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      bind.push(v);
    }
  }
  if (sets.length === 0) return 0; // 방어 — 라우트가 최소 1개를 보장
  bind.push(mbId);
  const [result] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_member SET ${sets.join(', ')} WHERE mb_id = ?`,
    bind,
  );
  return result.affectedRows;
}

// 관리자 메모 — 평문 저장, 부수효과 없음(코어 :110).
export async function updateMemberMemo(mbId: string, memo: string): Promise<number> {
  const [result] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_member SET mb_memo = ? WHERE mb_id = ?`,
    [memo, mbId],
  );
  return result.affectedRows;
}

// ── 관리자 주문내역 조회 (한정 예외 ⑫ — read-only) ──────────────────────────
// 레거시 adm/shop_admin/orderlist.php 의 필터·컬럼 시맨틱을 이식한다. WHERE 는 전부
// 파라미터 바인딩(스톡 PHP 는 문자열 보간했지만 우리는 금지). qField·정렬 컬럼은 Zod
// enum + 아래 화이트리스트로 이중 고정된 상수라 식별자 위치에 안전하게 놓는다.

export type OrderTab =
  | '전체'
  | '주문'
  | '입금'
  | '준비'
  | '가격확인'
  | '파일검사'
  | 'EQ'
  | '생산시작'
  | '생산중'
  | '품질시험'
  | '생산완료'
  | 'A/S'
  | '배송'
  | '완료'
  | '취소'
  | '부분취소';
export type OrderSortColumn =
  | 'od_id'
  | 'od_cart_price'
  | 'od_receipt_price'
  | 'od_cancel_price'
  | 'od_misu'
  | 'od_time';

export interface SearchOrdersParams {
  tab: OrderTab;
  qField: string | undefined; // 화이트리스트 검색 대상 컬럼
  q: string | undefined; // contains (qField 동반 필수)
  from: string | undefined; // YYYY-MM-DD
  to: string | undefined; // YYYY-MM-DD
  settleCase: string | undefined; // 결제수단('간편결제'는 IN 확장)
  misu: boolean | undefined;
  cancelled: boolean | undefined;
  refund: boolean | undefined;
  point: boolean | undefined;
  coupon: boolean | undefined;
  sort: OrderSortColumn | undefined;
  order: 'asc' | 'desc' | undefined;
  page: number;
  pageSize: number;
}

// LIKE 특수문자 escape(memberBaseFilter 와 동일 — MySQL 기본 escape = 백슬래시).
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

// 검색 대상 컬럼 화이트리스트(계약 enum 과 동일 — 식별자 인라인 방어).
const ORDER_QFIELDS = new Set<string>([
  'od_id',
  'mb_id',
  'od_name',
  'od_tel',
  'od_hp',
  'od_b_name',
  'od_b_tel',
  'od_b_hp',
  'od_deposit_name',
  'od_invoice',
]);
// 정렬 컬럼 화이트리스트.
const ORDER_SORT_COLUMNS = new Set<string>([
  'od_id',
  'od_cart_price',
  'od_receipt_price',
  'od_cancel_price',
  'od_misu',
  'od_time',
]);
// '간편결제' 등호 대신 확장되는 결제수단 집합(코어 orderlist.php:75).
const SETTLE_SIMPLE_PAY = ['간편결제', '삼성페이', 'lpay', 'inicis_kakaopay'];
// PCB 제작 단계(레거시 lib/common.lib.php get_order_status_list 이식) — '준비'와 '배송' 사이 커스텀 상태.
// od_status/ct_status 에 그대로 저장되며 자체 부수 로직은 없다(재고차감·송장은 '배송' 진입에서만).
export const PRODUCTION_STATUSES = [
  '가격확인',
  '파일검사',
  'EQ',
  '생산시작',
  '생산중',
  '품질시험',
  '생산완료',
  'A/S',
] as const;
// '정상 진행 중' 주문 상태(표준 5 + 제작 8). 매출/미수 정상합계·'부분취소' 판정·목록 카운트가 공유한다.
// 취소/반품/품절/쇼핑만 제외 — 리터럴로 흩뿌리면 하나만 빠져도 금액·카운트가 조용히 틀어지므로 이 상수를 참조한다.
const ACTIVE_ORDER_STATUSES = ['주문', '입금', '준비', ...PRODUCTION_STATUSES, '배송', '완료'] as const;
// 계약 결제 승격에 쓰는 "결제 완료(입금 이후)" 상태 집합 — ACTIVE 에서 '주문'(무통장 미입금
// 대기)만 뺀 것. 무통장 부분입금(od '주문' 유지)은 미승격 = 의도와 일치. '취소'·'부분취소'류·
// '쇼핑' 은 애초에 미포함. checkout·ensurePaidLazy(W2)가 라인 ct_status 판정에 참조한다.
export const PAID_ORDER_STATUSES: readonly string[] = [
  '입금',
  '준비',
  ...PRODUCTION_STATUSES,
  '배송',
  '완료',
];
export function isPaidOrderLineStatus(status: string): boolean {
  return PAID_ORDER_STATUSES.includes(status);
}
// SQL IN(...) 리터럴 조립 — 값이 신뢰 가능한 내부 상수라 식별자 위치에 인라인해도 안전.
const sqlStatusList = (arr: readonly string[]): string => arr.map((s) => `'${s}'`).join(', ');
// '부분취소' 판정에 쓰는 진행상태 집합(코어 orderlist.php:50) — 제작 단계도 정상 진행이라 포함한다.
const CANCELABLE_STATUSES = ACTIVE_ORDER_STATUSES;

// 탭 제외 base 조건(검색·기간·결제수단·플래그) — 목록과 counts 가 공유한다.
// PHP 원본과 다른 점: fr_date·to_date 를 BETWEEN(둘 다 필수) 대신 각각 >=,<= 로 분리해
// 한쪽만 줘도 열린 범위로 동작한다(둘 다 주면 BETWEEN 과 동일하므로 상위 호환).
export function buildOrderBaseConds(params: SearchOrdersParams): {
  conds: string[];
  values: (string | number)[];
} {
  const conds: string[] = [];
  const values: (string | number)[] = [];

  const q = params.q?.trim() ?? '';
  if (params.qField !== undefined && ORDER_QFIELDS.has(params.qField) && q !== '') {
    conds.push(`${params.qField} LIKE ?`); // qField 는 화이트리스트 상수(바인딩 불가한 식별자)
    values.push(`%${escapeLike(q)}%`);
  }

  if (params.settleCase !== undefined && params.settleCase !== '') {
    if (params.settleCase === '간편결제') {
      conds.push(`od_settle_case IN (${SETTLE_SIMPLE_PAY.map(() => '?').join(', ')})`);
      values.push(...SETTLE_SIMPLE_PAY);
    } else {
      conds.push('od_settle_case = ?');
      values.push(params.settleCase);
    }
  }

  if (params.misu === true) conds.push('od_misu <> 0');
  if (params.cancelled === true) conds.push('od_cancel_price <> 0');
  if (params.refund === true) conds.push('od_refund_price <> 0');
  if (params.point === true) conds.push('od_receipt_point <> 0');
  if (params.coupon === true) conds.push('(od_cart_coupon + od_coupon + od_send_coupon) > 0');

  if (params.from !== undefined) {
    conds.push('od_time >= ?');
    values.push(`${params.from} 00:00:00`);
  }
  if (params.to !== undefined) {
    conds.push('od_time <= ?');
    values.push(`${params.to} 23:59:59`);
  }

  return { conds, values };
}

// 탭 조건(배타식). '전체'=조건 없음 · '취소'=od_status='취소'(스톡 '전체취소') ·
// '부분취소'=진행상태 IN AND od_cancel_price>0 · 그 외=od_status 등호.
export function buildOrderTabCond(tab: OrderTab): { conds: string[]; values: string[] } {
  switch (tab) {
    case '전체':
      return { conds: [], values: [] };
    case '취소':
      return { conds: ['od_status = ?'], values: ['취소'] };
    case '부분취소':
      return {
        conds: [
          `od_status IN (${CANCELABLE_STATUSES.map(() => '?').join(', ')}) AND od_cancel_price > 0`,
        ],
        values: [...CANCELABLE_STATUSES],
      };
    default:
      return { conds: ['od_status = ?'], values: [tab] };
  }
}

// 목록 WHERE(base + 탭) — 순수 함수(파라미터 바인딩). counts 는 base 만 쓴다.
export function buildOrderListWhere(params: SearchOrdersParams): {
  sql: string;
  values: (string | number)[];
} {
  const base = buildOrderBaseConds(params);
  const tab = buildOrderTabCond(params.tab);
  const conds = [...base.conds, ...tab.conds];
  const values = [...base.values, ...tab.values];
  return { sql: conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '', values };
}

// 정렬 해석 — sort 지정 시 그 컬럼(+order, 기본 desc). 미지정 시 탭별 기본(코어 orderlist.php:57):
//   입금→od_receipt_time desc · 배송→od_invoice_time desc · 그 외→od_id desc.
// 반환 컬럼/방향은 전부 상수(화이트리스트)라 ORDER BY 에 인라인해도 안전하다.
export function resolveOrderSort(params: SearchOrdersParams): {
  column: string;
  direction: 'asc' | 'desc';
} {
  if (params.sort !== undefined && ORDER_SORT_COLUMNS.has(params.sort)) {
    return { column: params.sort, direction: params.order === 'asc' ? 'asc' : 'desc' };
  }
  if (params.tab === '입금') return { column: 'od_receipt_time', direction: 'desc' };
  if (params.tab === '배송') return { column: 'od_invoice_time', direction: 'desc' };
  return { column: 'od_id', direction: 'desc' };
}

export interface OrderListRow {
  odId: string;
  odName: string;
  mbId: string; // '' = 비회원
  odTel: string;
  odHp: string;
  odBName: string;
  status: string;
  settleCase: string;
  orderPrice: number;
  receiptPrice: number;
  cancelPrice: number;
  couponPrice: number;
  misu: number;
  cartCount: number;
  deliveryMethod: string; // od_delivery_method 패스스루('' = 미지정 → 택배 간주)
  deliveryCompany: string | null;
  invoiceNo: string | null;
  invoiceTime: string | null;
  receiptTime: string | null;
  odTime: string;
  isMobile: boolean;
  isTest: boolean;
}

export type OrderCounts = Record<OrderTab, number>;

export interface SearchOrdersResult {
  rows: OrderListRow[];
  total: number;
  counts: OrderCounts;
}

// 목록 SELECT 컬럼(화이트리스트) — 계산 컬럼(order_price·coupon_price)은 SQL 에서.
// 날짜는 KST native 문자열 그대로, zero-date 는 NULLIF→null.
// cart_count는 신규 주문의 저장값만 믿지 않고 PHP sp_order_cart_count()와 같은 규칙으로
// 실제 cart를 센다. 이로써 과거 다건 PCB/BOM/마켓 주문도 통합 관리자에서 소급 보정된다.
const CUSTOM_CART_ROW_IT_IDS_SQL = sqlStatusList([
  ...new Set([...Object.values(TEMPLATE_ITEMS), MARKET_ANCHOR_IT_ID, SMT_ANCHOR_IT_ID]),
]);
const ORDER_LIST_COLUMNS = `od_id, od_name, mb_id, od_tel, od_hp, od_b_name, od_status, od_settle_case,
    (od_cart_price + od_send_cost + od_send_cost2) AS order_price,
    od_receipt_price, od_cancel_price,
    (od_cart_coupon + od_coupon + od_send_coupon) AS coupon_price,
    od_misu,
    COALESCE((SELECT COUNT(DISTINCT IF(c.it_id NOT IN (${CUSTOM_CART_ROW_IT_IDS_SQL}), c.it_id, NULL))
                       + SUM(IF(c.it_id IN (${CUSTOM_CART_ROW_IT_IDS_SQL}), 1, 0))
                FROM g5_shop_cart c WHERE c.od_id = g5_shop_order.od_id), od_cart_count) AS cart_count,
    od_delivery_method, od_delivery_company, od_invoice,
    DATE_FORMAT(NULLIF(od_invoice_time, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i:%s') AS invoice_time,
    DATE_FORMAT(NULLIF(od_receipt_time, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i:%s') AS receipt_time,
    DATE_FORMAT(od_time, '%Y-%m-%d %H:%i:%s') AS od_time,
    od_mobile, od_test`;

// counts — 탭 제외 base 필터만. 배타 SUM(조건부, 상수 SQL). mysql2 는 SUM 을 string 으로
// 줄 수 있어 Number 정규화.
const ORDER_COUNTS_SELECT = `COUNT(*) AS all_count,
    SUM(od_status = '주문') AS s_order,
    SUM(od_status = '입금') AS s_deposit,
    SUM(od_status = '준비') AS s_ready,
    SUM(od_status = '가격확인') AS s_price_check,
    SUM(od_status = '파일검사') AS s_file_check,
    SUM(od_status = 'EQ') AS s_eq,
    SUM(od_status = '생산시작') AS s_prod_start,
    SUM(od_status = '생산중') AS s_producing,
    SUM(od_status = '품질시험') AS s_quality_test,
    SUM(od_status = '생산완료') AS s_prod_done,
    SUM(od_status = 'A/S') AS s_as,
    SUM(od_status = '배송') AS s_ship,
    SUM(od_status = '완료') AS s_done,
    SUM(od_status = '취소') AS s_cancel,
    SUM(od_status IN (${sqlStatusList(ACTIVE_ORDER_STATUSES)}) AND od_cancel_price > 0) AS s_pcancel`;

// '' → null 정규화(빈 문자열 varchar 컬럼). 경계에서 String() 으로 좁힌 뒤 넘긴다.
const emptyToNull = (s: string): string | null => (s === '' ? null : s);

function mapOrderListRow(row: RowDataPacket): OrderListRow {
  return {
    odId: String(row.od_id),
    odName: String(row.od_name ?? ''),
    mbId: String(row.mb_id ?? ''),
    odTel: String(row.od_tel ?? ''),
    odHp: String(row.od_hp ?? ''),
    odBName: String(row.od_b_name ?? ''),
    status: String(row.od_status ?? ''),
    settleCase: String(row.od_settle_case ?? ''),
    orderPrice: Number(row.order_price ?? 0),
    receiptPrice: Number(row.od_receipt_price ?? 0),
    cancelPrice: Number(row.od_cancel_price ?? 0),
    couponPrice: Number(row.coupon_price ?? 0),
    misu: Number(row.od_misu ?? 0),
    cartCount: Number(row.cart_count ?? 0),
    deliveryMethod: String(row.od_delivery_method ?? ''),
    deliveryCompany: emptyToNull(String(row.od_delivery_company ?? '')),
    invoiceNo: emptyToNull(String(row.od_invoice ?? '')),
    invoiceTime: row.invoice_time == null ? null : String(row.invoice_time),
    receiptTime: row.receipt_time == null ? null : String(row.receipt_time),
    odTime: String(row.od_time ?? ''),
    // od_mobile·od_test 는 tinyint(0/1) — 코어 if($row['od_mobile']) truthy 재현.
    isMobile: Number(row.od_mobile ?? 0) > 0,
    isTest: Number(row.od_test ?? 0) > 0,
  };
}

export async function searchOrders(params: SearchOrdersParams): Promise<SearchOrdersResult> {
  const pool = getG5Pool();
  const base = buildOrderBaseConds(params);
  const baseWhere = base.conds.length > 0 ? `WHERE ${base.conds.join(' AND ')}` : '';

  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ORDER_COUNTS_SELECT} FROM g5_shop_order ${baseWhere}`,
    base.values,
  );
  const cr = countRows[0];
  const counts: OrderCounts = {
    전체: Number(cr?.all_count ?? 0),
    주문: Number(cr?.s_order ?? 0),
    입금: Number(cr?.s_deposit ?? 0),
    준비: Number(cr?.s_ready ?? 0),
    가격확인: Number(cr?.s_price_check ?? 0),
    파일검사: Number(cr?.s_file_check ?? 0),
    EQ: Number(cr?.s_eq ?? 0),
    생산시작: Number(cr?.s_prod_start ?? 0),
    생산중: Number(cr?.s_producing ?? 0),
    품질시험: Number(cr?.s_quality_test ?? 0),
    생산완료: Number(cr?.s_prod_done ?? 0),
    'A/S': Number(cr?.s_as ?? 0),
    배송: Number(cr?.s_ship ?? 0),
    완료: Number(cr?.s_done ?? 0),
    취소: Number(cr?.s_cancel ?? 0),
    부분취소: Number(cr?.s_pcancel ?? 0),
  };
  // total = 선택 탭의 카운트(목록 WHERE 술어와 동일 집합이라 별도 total 쿼리 불필요).
  const total = counts[params.tab];

  const where = buildOrderListWhere(params);
  const { column, direction } = resolveOrderSort(params);
  // od_id 가 아닌 정렬이면 od_id desc 타이브레이크(안정 페이지네이션 — 스톡엔 없던 보정).
  const orderBy = column === 'od_id' ? `od_id ${direction}` : `${column} ${direction}, od_id desc`;
  const offset = (params.page - 1) * params.pageSize;

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ORDER_LIST_COLUMNS} FROM g5_shop_order ${where.sql}
      ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    [...where.values, params.pageSize, offset],
  );

  return { rows: rows.map(mapOrderListRow), total, counts };
}

// 상세 헤더 SELECT 컬럼(화이트리스트) — 민감 컬럼(od_pwd·od_cash·od_cash_info) 절대 제외.
const ORDER_DETAIL_COLUMNS = `od_id, od_name, mb_id, od_email, od_tel, od_hp, od_b_name,
    od_zip1, od_zip2, od_addr1, od_addr2, od_addr3, od_addr_jibeon,
    od_b_tel, od_b_hp, od_b_zip1, od_b_zip2, od_b_addr1, od_b_addr2, od_b_addr3, od_b_addr_jibeon,
    od_deposit_name, od_memo, od_shop_memo,
    od_status, od_settle_case,
    (od_cart_price + od_send_cost + od_send_cost2) AS order_price,
    od_receipt_price, od_cancel_price,
    (od_cart_coupon + od_coupon + od_send_coupon) AS coupon_price,
    od_misu, od_cart_count, od_delivery_method, od_delivery_company, od_invoice,
    od_send_cost, od_send_cost2, od_send_coupon, od_cart_coupon, od_coupon,
    od_refund_price, od_receipt_point, od_tax_mny, od_vat_mny, od_free_mny,
    od_pg, od_tno, od_app_no, od_ip,
    DATE_FORMAT(NULLIF(od_hope_date, '0000-00-00'), '%Y-%m-%d') AS hope_date,
    DATE_FORMAT(NULLIF(od_invoice_time, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i:%s') AS invoice_time,
    DATE_FORMAT(NULLIF(od_receipt_time, '0000-00-00 00:00:00'), '%Y-%m-%d %H:%i:%s') AS receipt_time,
    DATE_FORMAT(od_time, '%Y-%m-%d %H:%i:%s') AS od_time,
    od_mobile, od_test`;

export interface OrderDetailRow extends OrderListRow {
  email: string;
  zip1: string;
  zip2: string;
  addr1: string;
  addr2: string;
  addr3: string;
  addrJibeon: string;
  bTel: string;
  bHp: string;
  bZip1: string;
  bZip2: string;
  bAddr1: string;
  bAddr2: string;
  bAddr3: string;
  bAddrJibeon: string;
  depositName: string;
  memo: string;
  shopMemo: string;
  hopeDate: string | null;
  sendCost: number;
  sendCost2: number;
  sendCoupon: number;
  cartCoupon: number;
  coupon: number;
  refundPrice: number;
  receiptPoint: number;
  taxMny: number;
  vatMny: number;
  freeMny: number;
  pg: string;
  tno: string;
  appNo: string;
  ip: string;
}

export async function getOrderRow(odId: string): Promise<OrderDetailRow | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ${ORDER_DETAIL_COLUMNS} FROM g5_shop_order WHERE od_id = ?`,
    [odId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return {
    ...mapOrderListRow(row),
    email: String(row.od_email ?? ''),
    zip1: String(row.od_zip1 ?? ''),
    zip2: String(row.od_zip2 ?? ''),
    addr1: String(row.od_addr1 ?? ''),
    addr2: String(row.od_addr2 ?? ''),
    addr3: String(row.od_addr3 ?? ''),
    addrJibeon: String(row.od_addr_jibeon ?? ''),
    bTel: String(row.od_b_tel ?? ''),
    bHp: String(row.od_b_hp ?? ''),
    bZip1: String(row.od_b_zip1 ?? ''),
    bZip2: String(row.od_b_zip2 ?? ''),
    bAddr1: String(row.od_b_addr1 ?? ''),
    bAddr2: String(row.od_b_addr2 ?? ''),
    bAddr3: String(row.od_b_addr3 ?? ''),
    bAddrJibeon: String(row.od_b_addr_jibeon ?? ''),
    depositName: String(row.od_deposit_name ?? ''),
    memo: String(row.od_memo ?? ''),
    shopMemo: String(row.od_shop_memo ?? ''),
    hopeDate: row.hope_date == null ? null : String(row.hope_date),
    sendCost: Number(row.od_send_cost ?? 0),
    sendCost2: Number(row.od_send_cost2 ?? 0),
    sendCoupon: Number(row.od_send_coupon ?? 0),
    cartCoupon: Number(row.od_cart_coupon ?? 0),
    coupon: Number(row.od_coupon ?? 0),
    refundPrice: Number(row.od_refund_price ?? 0),
    receiptPoint: Number(row.od_receipt_point ?? 0),
    taxMny: Number(row.od_tax_mny ?? 0),
    vatMny: Number(row.od_vat_mny ?? 0),
    freeMny: Number(row.od_free_mny ?? 0),
    pg: String(row.od_pg ?? ''),
    tno: String(row.od_tno ?? ''),
    appNo: String(row.od_app_no ?? ''),
    ip: String(row.od_ip ?? ''),
  };
}

export interface CartRow {
  ctId: number;
  itId: string;
  itName: string;
  ctOption: string;
  ctQty: number;
  ctPrice: number;
  ioId: string;
  ioType: number;
  ioPrice: number;
  ctStatus: string;
  ctSelect: number;
}

// 주문의 카트 라인 — GROUP BY 없이 실물 그대로(ct_id asc, io_type asc).
export async function getCartRowsByOdId(odId: string): Promise<CartRow[]> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT ct_id, it_id, it_name, ct_option, ct_qty, ct_price, io_id, io_type, io_price,
            ct_status, ct_select
       FROM g5_shop_cart WHERE od_id = ? ORDER BY ct_id ASC, io_type ASC`,
    [odId],
  );
  return rows.map((row) => ({
    ctId: Number(row.ct_id),
    itId: String(row.it_id ?? ''),
    itName: String(row.it_name ?? ''),
    ctOption: String(row.ct_option ?? ''),
    ctQty: Number(row.ct_qty ?? 0),
    ctPrice: Number(row.ct_price ?? 0),
    ioId: String(row.io_id ?? ''),
    ioType: Number(row.io_type ?? 0),
    ioPrice: Number(row.io_price ?? 0),
    ctStatus: String(row.ct_status ?? ''),
    ctSelect: Number(row.ct_select ?? 0),
  }));
}

/** 정한 날(YYYYMMDD) 전에 탈퇴한 회원 아이디 — 보존 기간이 지난 회사 정보를 지울 때만 쓴다(read-only). */
export async function getMemberIdsLeftBefore(ymd: string): Promise<string[]> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT mb_id FROM g5_member WHERE mb_leave_date <> '' AND mb_leave_date < ?`,
    [ymd],
  );
  return rows.map((row) => String(row.mb_id));
}

// 회원 누적주문수 배치(코어의 N+1 서브쿼리 대체) — GROUP BY mb_id COUNT. 필터 무관 전체.
export async function getMemberOrderCounts(mbIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const ids = [...new Set(mbIds)].filter((id) => id !== '');
  if (ids.length === 0) return map;
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT mb_id, COUNT(*) AS cnt FROM g5_shop_order
      WHERE mb_id IN (${ids.map(() => '?').join(', ')}) GROUP BY mb_id`,
    ids,
  );
  for (const row of rows) {
    map.set(String(row.mb_id), Number(row.cnt ?? 0));
  }
  return map;
}

// ── 엑셀 배송처리 대상 조회 (⑫ 확장 — read-only) ─────────────────────────────
// 레거시 adm/shop_admin/orderdeliveryexcel.php 의 다운로드 대상. od_status='생산완료' AND od_misu=0
// (미수금 없는 배송 직전 주문)만, od_id desc. 엑셀 10열에 필요한 컬럼만(주문자/받는분 연락처·
// 배송지 주소·현재 운송장). 목록 컬럼셋(ORDER_LIST_COLUMNS)엔 받는분 연락처·주소가 없어 전용.
export interface DeliveryExcelRow {
  odId: string;
  odName: string;
  odTel: string;
  odHp: string;
  bName: string;
  bTel: string;
  bHp: string;
  bAddr1: string;
  bAddr2: string;
  bAddr3: string;
  bAddrJibeon: string;
  deliveryCompany: string;
  invoiceNo: string;
}

export async function getDeliveryExcelRows(): Promise<DeliveryExcelRow[]> {
  // 배송방법 조건 — 엑셀 왕복은 택배(송장) 전용이라 비택배(퀵/방문수령/직배송)를 제외한다.
  // 열 추가는 금지(업로드 파서가 A/I/J 인덱스 고정 — delivery-excel.ts extractDeliveryRowsFromMatrix).
  // ''(미지정)는 택배 간주라 포함 — P1 에선 방법이 배송 처리 시점에 정해지므로 사실상 전 건이다.
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT od_id, od_name, od_tel, od_hp, od_b_name, od_b_tel, od_b_hp,
            od_b_addr1, od_b_addr2, od_b_addr3, od_b_addr_jibeon,
            od_delivery_company, od_invoice
       FROM g5_shop_order
      WHERE od_status = '생산완료' AND od_misu = 0
        AND od_delivery_method IN ('', 'parcel')
      ORDER BY od_id DESC`,
  );
  return rows.map((r) => ({
    odId: String(r.od_id ?? ''),
    odName: String(r.od_name ?? ''),
    odTel: String(r.od_tel ?? ''),
    odHp: String(r.od_hp ?? ''),
    bName: String(r.od_b_name ?? ''),
    bTel: String(r.od_b_tel ?? ''),
    bHp: String(r.od_b_hp ?? ''),
    bAddr1: String(r.od_b_addr1 ?? ''),
    bAddr2: String(r.od_b_addr2 ?? ''),
    bAddr3: String(r.od_b_addr3 ?? ''),
    bAddrJibeon: String(r.od_b_addr_jibeon ?? ''),
    deliveryCompany: String(r.od_delivery_company ?? ''),
    invoiceNo: String(r.od_invoice ?? ''),
  }));
}

// ── 관리자 주문 상태 전이·선택삭제 (카탈로그 ⑬ — 쓰기) ───────────────────────
// 레거시 adm/shop_admin/orderlistupdate.php(일괄 상태 전이)·orderlistdelete.php(미입금 선택삭제)
// 이식. 메일/SMS 는 여기서 하지 않는다(PHP 브리지 spcb/api/order-notify.php 재사용 — 라우트가 호출).

// 선형 전이 target — 표준 흐름 + 제작 7단계(A/S 제외 — A/S 는 사후 단계라 force-status 전용).
// 체인: 주문→입금→준비→가격확인→파일검사→EQ→생산시작→생산중→품질시험→생산완료→배송→완료.
export type OrderTransitionTarget =
  | '입금'
  | '준비'
  | '가격확인'
  | '파일검사'
  | 'EQ'
  | '생산시작'
  | '생산중'
  | '품질시험'
  | '생산완료'
  | '배송'
  | '완료';

export type OrderActionReason =
  | 'NOT_FOUND'
  | 'NOT_ORDER_STATUS'
  | 'NOT_DEPOSIT_STATUS'
  | 'NOT_READY_STATUS'
  | 'NOT_SHIPPING_STATUS'
  | 'NOT_BANK_TRANSFER'
  | 'MISSING_INVOICE'
  | 'NOT_PREV_STAGE' // 제작 단계·배송 전이에서 직전 단계가 아님
  | 'SMT_INSPECTION_HELD'; // SMT 검사 판정이 「적합」이 아님 — 사유를 적는 화면에서 보낸다(라우트가 붙인다)

// od 단위 독립 처리 결과 — 성공(processed)·가드 위반(skipped). 하나 실패해도 나머지 진행.
export interface OrderActionResult {
  processed: string[];
  skipped: { odId: string; reason: OrderActionReason }[];
}

// target(전이 후 상태) → 필요한 현재 상태와 불일치 시 reason. 순수 판정(테스트 대상).
const TRANSITION_REQUIRED_STATUS: Record<
  OrderTransitionTarget,
  { from: string; reason: OrderActionReason }
> = {
  입금: { from: '주문', reason: 'NOT_ORDER_STATUS' },
  준비: { from: '입금', reason: 'NOT_DEPOSIT_STATUS' },
  // 제작 7단계 선형 체인(각 직전 단계에서만) — reason 은 공용 NOT_PREV_STAGE.
  가격확인: { from: '준비', reason: 'NOT_PREV_STAGE' },
  파일검사: { from: '가격확인', reason: 'NOT_PREV_STAGE' },
  EQ: { from: '파일검사', reason: 'NOT_PREV_STAGE' },
  생산시작: { from: 'EQ', reason: 'NOT_PREV_STAGE' },
  생산중: { from: '생산시작', reason: 'NOT_PREV_STAGE' },
  품질시험: { from: '생산중', reason: 'NOT_PREV_STAGE' },
  생산완료: { from: '품질시험', reason: 'NOT_PREV_STAGE' },
  // 배송은 이제 '생산완료' 다음(기존 '준비'에서 이동) — 운송장·재고차감은 여기서.
  배송: { from: '생산완료', reason: 'NOT_PREV_STAGE' },
  완료: { from: '배송', reason: 'NOT_SHIPPING_STATUS' },
};

// 전이 가드 판정(순수). 현재 상태·결제수단으로 진행 여부를 결정한다. 입금 전이는 무통장만 허용
// (코어 orderlistupdate.php:56 — 무통장 외 결제수단은 PG 승인이 입금을 결정하므로 관리자 수동
// 입금 전이 대상이 아니다). 반환 ok=false 면 skipped(reason). 배송의 MISSING_INVOICE 는 여기가
// 아니라 matchDeliveryRows(운송장 필드 유무)가 판정한다.
export function orderTransitionGuard(
  target: OrderTransitionTarget,
  current: string,
  settleCase: string,
): { ok: true } | { ok: false; reason: OrderActionReason } {
  const req = TRANSITION_REQUIRED_STATUS[target];
  if (current !== req.from) return { ok: false, reason: req.reason };
  if (target === '입금' && settleCase !== '무통장') {
    return { ok: false, reason: 'NOT_BANK_TRANSFER' };
  }
  return { ok: true };
}

// 배송 rows 매칭(순수) — 선택 odIds 를 운송장 입력 행과 짝짓는다. 행이 없거나 필수 필드가
// 비면 MISSING_INVOICE 로 skip. 코어 orderlistupdate.php 는 od_id 별 od_invoice/od_invoice_time/
// od_delivery_company 를 폼에서 받으므로, 선택은 odIds·데이터는 delivery 행이 담당한다.
// 필수 필드는 방법별로 갈린다(P1): 택배(''/parcel)=3필드 전부 · 비택배(퀵/방문수령/직배송)=
// 일시만 — 퀵·방문수령은 송장이 존재하지 않는 게 정상이라(운영 실측: 송장 전량 공란) 택배
// 기준을 강요하면 force-status 우회로 몰아낸다. 계약 refine 과 동일 규칙의 서버측 이중 방어.
export interface DeliveryInput {
  odId: string;
  method: DeliveryMethodType; // 계약 default 적용 후 값(구 호출 경로는 'parcel')
  deliveryCompany: string;
  invoiceNo: string;
  invoiceTime: string;
}

export function matchDeliveryRows(
  odIds: string[],
  delivery: DeliveryInput[],
): { rows: DeliveryInput[]; skipped: { odId: string; reason: 'MISSING_INVOICE' }[] } {
  const byId = new Map<string, DeliveryInput>();
  for (const d of delivery) byId.set(d.odId, d);
  const rows: DeliveryInput[] = [];
  const skipped: { odId: string; reason: 'MISSING_INVOICE' }[] = [];
  for (const odId of odIds) {
    const d = byId.get(odId);
    const missing =
      d === undefined ||
      d.invoiceTime.trim() === '' ||
      (isParcelDeliveryMethod(d.method) &&
        (d.deliveryCompany.trim() === '' || d.invoiceNo.trim() === ''));
    if (missing) {
      skipped.push({ odId, reason: 'MISSING_INVOICE' });
      continue;
    }
    rows.push(d);
  }
  return { rows, skipped };
}

// PHP round() 재현 — "0.5 는 0 에서 먼 쪽으로"(round half away from zero). JS Math.round 는
// 0.5 를 +∞ 쪽으로 올려 음수에서 코어와 갈린다(get_order_info 의 od_tax_mny=round(x/1.1)).
export function phpRound(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

// 미수금·과세 재계산 순수 산식 — 코어 get_order_info(lib/shop.lib.php:1745-1795) 미러.
// 카트 집계(cartPrice·cartCoupon·taxMny·freeMny)와 주문 저장 컬럼을 입력받아 od_misu·od_tax_mny·
// od_vat_mny·od_free_mny·od_send_cost 를 낸다. **sendCost·odCoupon·odSendCoupon 은 저장값 그대로**
// (상태 전이는 get_sendcost/쿠폰 산식의 상태 WHERE 집합 내부 이동이라 불변 — 헤더 ⑬ 갭 참조).
export interface OrderMoneyInput {
  taxFlag: boolean; // od_tax_flag
  cartPrice: number; // 카트 SUM(주문금액) — get_order_info:1668 price
  cartCoupon: number; // 카트 SUM(cp_price) — od_cart_coupon 과 동치
  taxMny: number; // 카트 SUM 과세대상 — get_order_info:1670
  freeMny: number; // 카트 SUM 비과세대상 — get_order_info:1671
  sendCost: number; // od_send_cost (저장값 재사용)
  sendCost2: number; // od_send_cost2
  odCoupon: number; // od_coupon (저장값 재사용)
  odSendCoupon: number; // od_send_coupon (저장값 재사용)
  receiptPrice: number; // od_receipt_price (입금 전이에서 변함)
  receiptPoint: number; // od_receipt_point
  refundPrice: number; // od_refund_price
}

export interface OrderMoneyResult {
  odMisu: number;
  odTaxMny: number;
  odVatMny: number;
  odFreeMny: number;
  odSendCost: number;
}

export function computeOrderMoney(input: OrderMoneyInput): OrderMoneyResult {
  const { cartPrice, cartCoupon, taxMny, sendCost, sendCost2, odCoupon, odSendCoupon } = input;
  let freeMny = input.freeMny;
  let totTaxMny: number;
  if (input.taxFlag) {
    totTaxMny = taxMny + sendCost + sendCost2 - (odCoupon + odSendCoupon + input.receiptPoint);
    if (totTaxMny < 0) {
      freeMny += totTaxMny;
      totTaxMny = 0;
    }
  } else {
    totTaxMny =
      taxMny + freeMny + sendCost + sendCost2 - (odCoupon + odSendCoupon + input.receiptPoint);
    freeMny = 0;
  }
  const odTaxMny = phpRound(totTaxMny / 1.1);
  const odVatMny = totTaxMny - odTaxMny;
  const odMisu =
    cartPrice +
    sendCost +
    sendCost2 -
    (cartCoupon + odCoupon + odSendCoupon) -
    (input.receiptPrice + input.receiptPoint - input.refundPrice);
  return { odMisu, odTaxMny, odVatMny, odFreeMny: freeMny, odSendCost: sendCost };
}

// 미수금·과세 재계산 후 g5_shop_order UPDATE(코어 orderlistupdate.php:148-158 미러).
// 카트 집계는 get_order_info 의 SUM(:1668-1674)을 그대로 — 상태 WHERE 집합 동일.
async function recomputeOrderMoney(odId: string): Promise<void> {
  const pool = getG5Pool();
  const [orderRows] = await pool.query<RowDataPacket[]>(
    `SELECT od_tax_flag, od_send_cost, od_send_cost2, od_coupon, od_send_coupon,
            od_receipt_price, od_receipt_point, od_refund_price
       FROM g5_shop_order WHERE od_id = ?`,
    [odId],
  );
  const od = orderRows[0];
  if (od === undefined) return;

  const [aggRows] = await pool.query<RowDataPacket[]>(
    `SELECT
        SUM(IF(io_type = 1, (io_price * ct_qty), ((ct_price + io_price) * ct_qty))) AS price,
        SUM(cp_price) AS coupon,
        SUM(IF(ct_notax = 0, (IF(io_type = 1, (io_price * ct_qty), ((ct_price + io_price) * ct_qty)) - cp_price), 0)) AS tax_mny,
        SUM(IF(ct_notax = 1, (IF(io_type = 1, (io_price * ct_qty), ((ct_price + io_price) * ct_qty)) - cp_price), 0)) AS free_mny
       FROM g5_shop_cart
      WHERE od_id = ? AND ct_status IN (${sqlStatusList(ACTIVE_ORDER_STATUSES)})`,
    [odId],
  );
  const agg = aggRows[0];

  const money = computeOrderMoney({
    taxFlag: Number(od.od_tax_flag ?? 0) > 0,
    cartPrice: Number(agg?.price ?? 0),
    cartCoupon: Number(agg?.coupon ?? 0),
    taxMny: Number(agg?.tax_mny ?? 0),
    freeMny: Number(agg?.free_mny ?? 0),
    sendCost: Number(od.od_send_cost ?? 0),
    sendCost2: Number(od.od_send_cost2 ?? 0),
    odCoupon: Number(od.od_coupon ?? 0),
    odSendCoupon: Number(od.od_send_coupon ?? 0),
    receiptPrice: Number(od.od_receipt_price ?? 0),
    receiptPoint: Number(od.od_receipt_point ?? 0),
    refundPrice: Number(od.od_refund_price ?? 0),
  });

  await pool.query(
    `UPDATE g5_shop_order
        SET od_misu = ?, od_tax_mny = ?, od_vat_mny = ?, od_free_mny = ?, od_send_cost = ?
      WHERE od_id = ?`,
    [money.odMisu, money.odTaxMny, money.odVatMny, money.odFreeMny, money.odSendCost, odId],
  );
}

// change_status 미러(admin.shop.lib.php:84-93) — od_status·ct_status 를 원자 가드 WHERE 로 전이.
// 반환 = 주문 헤더 UPDATE affectedRows(0 이면 레이스로 현재 상태가 이미 바뀐 것 → 호출부 skip).
async function changeStatus(odId: string, from: string, to: string): Promise<number> {
  const pool = getG5Pool();
  const [res] = await pool.query<ResultSetHeader>(
    `UPDATE g5_shop_order SET od_status = ? WHERE od_id = ? AND od_status = ?`,
    [to, odId, from],
  );
  await pool.query(`UPDATE g5_shop_cart SET ct_status = ? WHERE od_id = ? AND ct_status = ?`, [
    to,
    odId,
    from,
  ]);
  return res.affectedRows;
}

// 주문 헤더 1행의 상태·결제수단 조회(전이 가드 판정용). 없으면 null.
async function getOrderStatusRow(
  odId: string,
): Promise<{ status: string; settleCase: string } | null> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT od_status, od_settle_case FROM g5_shop_order WHERE od_id = ?`,
    [odId],
  );
  const row = rows[0];
  if (row === undefined) return null;
  return { status: String(row.od_status ?? ''), settleCase: String(row.od_settle_case ?? '') };
}

// 주문→입금 — change_status + order_update_receipt(od_receipt_price=od_misu·od_misu=0·
// od_receipt_time=NOW WHERE od_status='입금') + 미수금 재계산. 무통장만.
export async function setOrdersReceipt(odIds: string[]): Promise<OrderActionResult> {
  const result: OrderActionResult = { processed: [], skipped: [] };
  for (const odId of [...new Set(odIds)]) {
    const row = await getOrderStatusRow(odId);
    if (row === null) {
      result.skipped.push({ odId, reason: 'NOT_FOUND' });
      continue;
    }
    const guard = orderTransitionGuard('입금', row.status, row.settleCase);
    if (!guard.ok) {
      result.skipped.push({ odId, reason: guard.reason });
      continue;
    }
    const affected = await changeStatus(odId, '주문', '입금');
    if (affected === 0) {
      result.skipped.push({ odId, reason: 'NOT_ORDER_STATUS' }); // 레이스 — 이미 상태 변경됨
      continue;
    }
    await getG5Pool().query(
      `UPDATE g5_shop_order
          SET od_receipt_price = od_misu, od_misu = 0, od_receipt_time = NOW()
        WHERE od_id = ? AND od_status = '입금'`,
      [odId],
    );
    await recomputeOrderMoney(odId);
    result.processed.push(odId);
  }
  return result;
}

// 부수효과 없는 단순 선형 전이(입금→준비, 제작 7단계 간) — guard + changeStatus(직전→target) +
// 미수금 재계산. 부수효과가 있는 전이(입금=수납/배송=운송장·재고/완료=판매통계)는 전용 함수를 쓴다.
// 코어는 이 전이들에서 알림 미발송(라우트가 notify 안 함). 라우트가 준비·제작 7단계만 이 함수로 dispatch.
export async function setOrdersStage(
  odIds: string[],
  target: OrderTransitionTarget,
): Promise<OrderActionResult> {
  const req = TRANSITION_REQUIRED_STATUS[target];
  const result: OrderActionResult = { processed: [], skipped: [] };
  for (const odId of [...new Set(odIds)]) {
    const row = await getOrderStatusRow(odId);
    if (row === null) {
      result.skipped.push({ odId, reason: 'NOT_FOUND' });
      continue;
    }
    const guard = orderTransitionGuard(target, row.status, row.settleCase);
    if (!guard.ok) {
      result.skipped.push({ odId, reason: guard.reason });
      continue;
    }
    const affected = await changeStatus(odId, req.from, target);
    if (affected === 0) {
      result.skipped.push({ odId, reason: req.reason }); // 레이스 — 이미 상태 변경됨
      continue;
    }
    await recomputeOrderMoney(odId);
    result.processed.push(odId);
  }
  return result;
}

// 생산완료→배송 — order_update_delivery(운송장 UPDATE + 카트 재고차감 loop) + change_status + 재계산.
// rows 는 matchDeliveryRows 로 이미 방법별 필수 검증된 것만. 상태 가드는 여기서 재확인(원자 WHERE).
// 배송방법(P1): od_delivery_method 를 함께 기록하고, od_delivery_company 는 병용 규칙 —
// 택배=입력 택배사명 · 비택배=표준 한글 라벨(deliveryCompanyForMethod, 입력 무시). 비택배는
// od_invoice='' 로 강제한다(퀵·방문수령에 송장은 존재하지 않는다 — 운영 관행 미러).
export async function setOrdersDelivery(rows: DeliveryInput[]): Promise<OrderActionResult> {
  const result: OrderActionResult = { processed: [], skipped: [] };
  const pool = getG5Pool();
  for (const d of rows) {
    const row = await getOrderStatusRow(d.odId);
    if (row === null) {
      result.skipped.push({ odId: d.odId, reason: 'NOT_FOUND' });
      continue;
    }
    const guard = orderTransitionGuard('배송', row.status, row.settleCase);
    if (!guard.ok) {
      result.skipped.push({ odId: d.odId, reason: guard.reason });
      continue;
    }
    const isParcel = isParcelDeliveryMethod(d.method);
    // order_update_delivery(admin.shop.lib.php:107-135) — 운송장 UPDATE(원자 가드 생산완료).
    const [upd] = await pool.query<ResultSetHeader>(
      `UPDATE g5_shop_order
          SET od_delivery_method = ?, od_delivery_company = ?, od_invoice = ?, od_invoice_time = ?
        WHERE od_id = ? AND od_status = '생산완료'`,
      [
        d.method,
        deliveryCompanyForMethod(d.method, d.deliveryCompany),
        isParcel ? d.invoiceNo : '',
        d.invoiceTime,
        d.odId,
      ],
    );
    if (upd.affectedRows === 0) {
      result.skipped.push({ odId: d.odId, reason: 'NOT_PREV_STAGE' }); // 레이스
      continue;
    }
    // 재고차감 loop — !ct_stock_use 인 카트 행만. io_id 있으면 per-quote 옵션 행(9999999) 감소,
    // 없으면 상품 재고 감소. 감소 후 ct_stock_use=1(멱등 — 재실행 시 재차감 방지).
    const [cartRows] = await pool.query<RowDataPacket[]>(
      `SELECT ct_id, it_id, ct_qty, io_id, io_type FROM g5_shop_cart
        WHERE od_id = ? AND ct_stock_use = 0`,
      [d.odId],
    );
    for (const c of cartRows) {
      const itId = String(c.it_id ?? '');
      const ioId = String(c.io_id ?? '');
      const ctQty = Number(c.ct_qty ?? 0);
      if (ioId !== '') {
        await pool.query(
          `UPDATE g5_shop_item_option SET io_stock_qty = io_stock_qty - ?
            WHERE it_id = ? AND io_id = ? AND io_type = ?`,
          [ctQty, itId, ioId, Number(c.io_type ?? 0)],
        );
      } else {
        await pool.query(`UPDATE g5_shop_item SET it_stock_qty = it_stock_qty - ? WHERE it_id = ?`, [
          ctQty,
          itId,
        ]);
      }
      await pool.query(`UPDATE g5_shop_cart SET ct_stock_use = 1 WHERE ct_id = ?`, [
        Number(c.ct_id),
      ]);
    }
    await changeStatus(d.odId, '생산완료', '배송');
    await recomputeOrderMoney(d.odId);
    result.processed.push(d.odId);
  }
  return result;
}

// 배송→완료 — change_status + it_sum_qty 갱신(주문의 '완료' 카트 각 it_id 마다 전 주문 통틀어
// SUM(ct_qty) '완료' 를 g5_shop_item.it_sum_qty 에 기록 — 판매 통계) + 재계산.
export async function setOrdersComplete(odIds: string[]): Promise<OrderActionResult> {
  const result: OrderActionResult = { processed: [], skipped: [] };
  const pool = getG5Pool();
  for (const odId of [...new Set(odIds)]) {
    const row = await getOrderStatusRow(odId);
    if (row === null) {
      result.skipped.push({ odId, reason: 'NOT_FOUND' });
      continue;
    }
    const guard = orderTransitionGuard('완료', row.status, row.settleCase);
    if (!guard.ok) {
      result.skipped.push({ odId, reason: guard.reason });
      continue;
    }
    const affected = await changeStatus(odId, '배송', '완료');
    if (affected === 0) {
      result.skipped.push({ odId, reason: 'NOT_SHIPPING_STATUS' });
      continue;
    }
    // it_sum_qty 갱신(orderlistupdate.php:125-133) — 완료 카트의 distinct it_id 별 전 주문 합계.
    const [itemRows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT it_id FROM g5_shop_cart WHERE od_id = ? AND ct_status = '완료'`,
      [odId],
    );
    for (const it of itemRows) {
      const itId = String(it.it_id ?? '');
      await pool.query(
        `UPDATE g5_shop_item SET it_sum_qty =
            (SELECT COALESCE(SUM(ct_qty), 0) FROM g5_shop_cart WHERE it_id = ? AND ct_status = '완료')
          WHERE it_id = ?`,
        [itId, itId],
      );
    }
    await recomputeOrderMoney(odId);
    result.processed.push(odId);
  }
  return result;
}

// 미입금 선택삭제 — ⑪ deleteUnpaidOrder 배치화. od 단위 결과(deleted→processed, paid→
// NOT_ORDER_STATUS, not_found→NOT_FOUND). 백업(serialize)→cart 소프트삭제→order DELETE.
export async function deleteOrders(
  odIds: string[],
  actorMbId: string,
  ip: string,
): Promise<OrderActionResult> {
  const result: OrderActionResult = { processed: [], skipped: [] };
  for (const odId of [...new Set(odIds)]) {
    const outcome = await deleteUnpaidOrder(odId, actorMbId, ip);
    if (outcome === 'deleted') result.processed.push(odId);
    else if (outcome === 'paid' || outcome === 'shared') {
      result.skipped.push({ odId, reason: 'NOT_ORDER_STATUS' });
    } else result.skipped.push({ odId, reason: 'NOT_FOUND' });
  }
  return result;
}

// ── 관리자 주문 상세 편집 (카탈로그 ⑭ — 쓰기) ───────────────────────────────
// 레거시 adm/shop_admin/orderformupdate.php(주문자/받는분/배송지·관리자메모)·
// orderformreceiptupdate.php(입금 조정)의 컬럼·시맨틱 이식. 화이트리스트 동적 SET(⑨-b
// updateMemberInfo 미러). 가드(미존재 404·receipt 무통장 409)는 라우트가 강제하되, receipt
// UPDATE 는 결제수단을 WHERE 에 넣어 원자화. 코어 orderformupdate.php 는 od_addr_jibeon 을
// POST 값 그대로 저장(패스스루) — 회원 ⑨-b 의 "addr 변경 시 초기화"와 달리 초기화하지 않는다.

export interface OrderInfoFields {
  od_name?: string;
  od_email?: string;
  od_tel?: string;
  od_hp?: string;
  od_zip1?: string;
  od_zip2?: string;
  od_addr1?: string;
  od_addr2?: string;
  od_addr3?: string;
  od_addr_jibeon?: string;
  od_b_name?: string;
  od_b_tel?: string;
  od_b_hp?: string;
  od_b_zip1?: string;
  od_b_zip2?: string;
  od_b_addr1?: string;
  od_b_addr2?: string;
  od_b_addr3?: string;
  od_b_addr_jibeon?: string;
  od_deposit_name?: string;
  od_hope_date?: string;
}

const ORDER_INFO_COLUMNS = [
  'od_name',
  'od_email',
  'od_tel',
  'od_hp',
  'od_zip1',
  'od_zip2',
  'od_addr1',
  'od_addr2',
  'od_addr3',
  'od_addr_jibeon',
  'od_b_name',
  'od_b_tel',
  'od_b_hp',
  'od_b_zip1',
  'od_b_zip2',
  'od_b_addr1',
  'od_b_addr2',
  'od_b_addr3',
  'od_b_addr_jibeon',
  'od_deposit_name',
  'od_hope_date',
] as const;

// 주문자/받는분/배송지 부분 갱신 — 화이트리스트 맵 밖 컬럼은 타입 차원에서 불가. 보낸 필드만
// 동적 SET. affectedRows 는 반환만(멱등 — 동일값 UPDATE 0 가능; 존재 판정은 라우트 사전 조회).
export async function updateOrderInfo(odId: string, fields: OrderInfoFields): Promise<number> {
  const sets: string[] = [];
  const bind: string[] = [];
  for (const col of ORDER_INFO_COLUMNS) {
    const v = fields[col];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      bind.push(v);
    }
  }
  if (sets.length === 0) return 0; // 방어 — 라우트/계약 refine 이 최소 1개 보장
  bind.push(odId);
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_shop_order SET ${sets.join(', ')} WHERE od_id = ?`,
    bind,
  );
  return res.affectedRows;
}

// 관리자 메모(od_shop_memo) — 평문, 부수효과 없음(코어 orderformupdate.php else 분기). ''=비움.
export async function updateOrderShopMemo(odId: string, shopMemo: string): Promise<number> {
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_shop_order SET od_shop_memo = ? WHERE od_id = ?`,
    [shopMemo, odId],
  );
  return res.affectedRows;
}

// 무통장 입금 수동 조정 — 3필드(입금액·입금일시·입금자명) 원자 가드 UPDATE(WHERE od_settle_case
// ='무통장') 후 미수금 재계산(recomputeOrderMoney 재사용 — od_receipt_price 반영으로 od_misu 산출).
// 코어 orderformreceiptupdate.php 의 광범위 부수효과(배송/에스크로/재고/상태전이/메일)는 스코프 밖.
export async function updateOrderReceipt(
  odId: string,
  receiptPrice: number,
  receiptTime: string,
  depositName: string,
): Promise<number> {
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_shop_order
        SET od_receipt_price = ?, od_receipt_time = ?, od_deposit_name = ?
      WHERE od_id = ? AND od_settle_case = '무통장'`,
    [receiptPrice, receiptTime, depositName, odId],
  );
  if (res.affectedRows > 0) await recomputeOrderMoney(odId);
  return res.affectedRows;
}

// 환불 처리 기록(여정 10호) — od_refund_price 갱신 + 이력 append + 미수 재계산.
//
// 부분 취소로 이미 받은 돈이 남으면 od_misu 가 **음수**(= 돌려줄 돈)가 된다. 그런데 그것을
// 실제로 돌려줬는지 시스템이 알 길이 없어, 같은 건을 두 번 돌려주거나 영영 안 돌려준다.
// od_refund_price 는 computeOrderMoney 산식에 이미 들어 있으므로(- (receipt + point - refund))
// 여기 적는 순간 음수 미수가 그만큼 0 으로 수렴한다 — 그것이 "정리됨"의 표시다.
//
// ⚠ **돈을 보내지 않는다**. 실제 환불은 결제사·계좌에서 사람이 하고 여기엔 사실만 남는다.
// ⚠ 결제수단 가드 없음 — 입금 조정(updateOrderReceipt)은 무통장 한정이지만, 과입금은
//   결제수단을 가리지 않고 생기고 여기 적는 것은 PG 취소 실행이 아니라 **기록**이다.
//   컬럼·의미는 코어 orderform.php '결제취소/환불 금액' 입력란과 같아 /adm 에서도 보인다.
// ⚠ 금액은 누계다(코어 동일) — 두 번째 환불이면 호출측이 이전 값을 더해 보낸다.
export async function updateOrderRefund(
  odId: string,
  refundPrice: number,
  actorMbId: string,
  note?: string,
): Promise<number> {
  // 이력은 ⑮ 취소 블록의 관례를 그대로 — 금액만 바뀌고 누가·언제가 사라지면 "두 번 줬나"를
  // 되짚을 수 없다(od_refund_price 는 마지막 값 하나만 남는 누계라서 더 그렇다).
  const now = kstDateTimeStr(new Date());
  const noteText = note === undefined || note.trim() === '' ? '' : ` (${note.trim()})`;
  const modHistory = `${now} ${actorMbId} 환불 ${refundPrice.toLocaleString('en-US')}원 기록${noteText}\n`;
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_shop_order
        SET od_refund_price = ?, od_mod_history = CONCAT(od_mod_history, ?)
      WHERE od_id = ?`,
    [refundPrice, modHistory, odId],
  );
  if (res.affectedRows > 0) await recomputeOrderMoney(odId);
  return res.affectedRows;
}

// ── 결제 후 부품 확인 차액 정산(카탈로그 ㉒ — D43-11) ─────────────────────────
// BOM 주문은 견적 통째 1카트행(ct_qty=1·ct_price=0·io_price=확정가×1.1)이라 부품 하나만 줄 상태로
// 취소할 수 없다. 영카트 get_order_info 는 취소 금액을 **줄 상태로 다시 계산**하므로 od_cancel_price 를
// 손으로 고치면 다음 계산에서 지워진다 — 감액은 줄 금액(io_price)으로 해야 장부가 맞는다.
// 감액 → 미수 음수(과입금) → 카드는 영카트 부분취소(미수 음수일 때만 버튼이 뜬다), 무통장은 송금 뒤
// addOrderRefund 로 닫는다. updateOrderedCartOption 의 'io_price 불변' 원칙의 유일한 명시 예외 —
// 고객이 답한 확인 요청 결과에 한해서다(D31-4 개정).

export type BomRowReduceResult =
  | { result: 'ok'; fromPrice: number; toPrice: number }
  | { result: 'ALREADY_APPLIED' | 'ORDER_NOT_FOUND' | 'ROW_CHANGED' | 'AMOUNT_EXCEEDS' };

/**
 * 결제된 BOM 주문행 금액을 amount 만큼 줄인다. 같은 연결 트랜잭션에서 주문 헤더·카트행을 FOR UPDATE 로
 * 잠그고 ct_id·od_id·io_id·결제 상태를 다시 확인한 뒤, **잠근 뒤에 읽은 현재 io_price** 에서 뺀다.
 * 호출부가 미리 읽은 금액은 받지 않는다 — 그 값은 재시도·동시 요청에서 이미 줄어든 금액이라
 * 두 번 감액을 막지 못했다(1000 → 700 → 400).
 * 두 번 감액 방지는 applyOnceKey 가 맡는다: 감액과 **같은 트랜잭션**으로 od_mod_history 에 `[표식]` 을
 * 남기고, 표식이 이미 있으면 아무것도 바꾸지 않고 ALREADY_APPLIED 를 돌려준다(더블클릭, 감액 커밋 뒤
 * 정산 상태 기록이 실패한 요청의 재시도). 이력은 od_mod_history 에 남긴다(⑮ 취소 블록 관례).
 */
export async function reduceOrderedBomRowAmount(input: {
  odId: string;
  ctId: number;
  ioId: string;
  amount: number;
  actorMbId: string;
  note: string;
  /** 이 감액의 고유 표식(예: '정산#12') — 주문당 한 번만 적용된다. */
  applyOnceKey: string;
}): Promise<BomRowReduceResult> {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new Error('reduceOrderedBomRowAmount: amount must be a positive integer');
  }
  const marker = `[${input.applyOnceKey}]`;
  const connection = await getG5Pool().getConnection();
  try {
    await connection.beginTransaction();
    const [orders] = await connection.query<RowDataPacket[]>(
      `SELECT od_id, LOCATE(?, od_mod_history) > 0 AS applied FROM g5_shop_order WHERE od_id = ? FOR UPDATE`,
      [marker, input.odId],
    );
    const order = orders[0];
    if (order === undefined) {
      await connection.rollback();
      return { result: 'ORDER_NOT_FOUND' };
    }
    if (Number(order.applied) === 1) {
      await connection.rollback();
      return { result: 'ALREADY_APPLIED' };
    }
    const [rows] = await connection.query<RowDataPacket[]>(
      `SELECT ct_status, io_id, io_price FROM g5_shop_cart WHERE ct_id = ? AND od_id = ? FOR UPDATE`,
      [input.ctId, input.odId],
    );
    const row = rows[0];
    if (
      row === undefined ||
      String(row.io_id) !== input.ioId ||
      !PAID_ORDER_STATUSES.includes(String(row.ct_status))
    ) {
      await connection.rollback();
      return { result: 'ROW_CHANGED' };
    }
    const fromPrice = Number(row.io_price);
    if (!Number.isInteger(fromPrice) || input.amount > fromPrice) {
      await connection.rollback();
      return { result: 'AMOUNT_EXCEEDS' };
    }
    const toPrice = fromPrice - input.amount;
    await connection.query(`UPDATE g5_shop_cart SET io_price = ? WHERE ct_id = ?`, [toPrice, input.ctId]);
    const note = input.note.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    const history = `${kstDateTimeStr(new Date())} ${input.actorMbId} 부품 확인 차액 감액 `
      + `${fromPrice.toLocaleString('en-US')}→${toPrice.toLocaleString('en-US')}원`
      + `${note === '' ? '' : ` (${note})`} ${marker}\n`;
    await connection.query(
      `UPDATE g5_shop_order SET od_mod_history = CONCAT(od_mod_history, ?) WHERE od_id = ?`,
      [history, input.odId],
    );
    await recomputeOrderMoneyOnItemChange(input.odId, connection);
    await connection.commit();
    return { result: 'ok', fromPrice, toPrice };
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * 환불 사실을 **더해서** 기록한다(updateOrderRefund 는 누계 절대값을 받는 관리자 입력용). 정산 원장에서
 * 한 건의 환불을 닫을 때 쓴다 — 읽고-더해-쓰기 레이스 없이 원자 증가. 돈은 보내지 않는다.
 */
export async function addOrderRefund(
  odId: string,
  amount: number,
  actorMbId: string,
  note: string,
): Promise<number> {
  if (!Number.isInteger(amount) || amount <= 0) throw new Error('addOrderRefund: amount must be a positive integer');
  const cleanNote = note.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const history = `${kstDateTimeStr(new Date())} ${actorMbId} 환불 ${amount.toLocaleString('en-US')}원 기록`
    + `${cleanNote === '' ? '' : ` (${cleanNote})`}\n`;
  const [res] = await getG5Pool().query<ResultSetHeader>(
    `UPDATE g5_shop_order
        SET od_refund_price = od_refund_price + ?, od_mod_history = CONCAT(od_mod_history, ?)
      WHERE od_id = ?`,
    [amount, history, odId],
  );
  if (res.affectedRows > 0) await recomputeOrderMoney(odId);
  return res.affectedRows;
}

// ── 카트행 단위 취소/반품/품절 (카탈로그 ⑮ — 쓰기, 무통장 한정) ──────────────
// 레거시 adm/shop_admin/orderformcartupdate.php 이식. 무통장 guard·PG 제외는 라우트가 강제.

export type OrderItemCancelTarget = '취소' | '반품' | '품절';
export type OrderItemSkipReason =
  | 'NOT_IN_ORDER'
  | 'ALREADY_CANCELLED'
  | 'HAS_POINT'
  | 'ORDER_CHANGED';

export interface OrderItemStatusOptions {
  /** 즉시취소 안전판: 주문 헤더를 잠그고 주문='주문'·수납액=0·무통장·PG 거래 없음일 때만 허용. */
  requireUnpaidBankTransfer?: boolean;
  /** 영카트 ct_history 형식은 유지하고 주문 헤더 변경이력에 별도 사유를 남긴다. */
  historyReason?: string;
}

// 취소류 라인 상태 — ⑮ 취소/반품/품절의 SSOT. 줄 단위 취소 판정이 필요한 곳(⑯ force-status 대상
// 집합·협력 트랙 ORDER_CANCELED 가드·고객 진행 카드)은 리터럴을 다시 쓰지 말고 이걸 참조한다.
export const CANCEL_STATUSES: readonly string[] = ['취소', '반품', '품절'];

/** 카트행이 취소류인가 — 주문 헤더가 아니라 **그 줄**의 상태 판정(부분 취소는 od 가 '입금' 이다). */
export function isCanceledCartStatus(ctStatus: string): boolean {
  return CANCEL_STATUSES.includes(ctStatus);
}
// 카트 라인 금액식(get_order_info 미러) — 상수 SQL 조각(사용자 입력 없음, 컬럼만).
const CART_LINE_VALUE_SQL = `IF(io_type = 1, (io_price * ct_qty), ((ct_price + io_price) * ct_qty))`;

// 카트행 취소 처리 skip 판정(순수) — HAS_POINT(포인트 딸린 행 안전판, PCB 는 ct_point=0 이라 미발생)·
// ALREADY_CANCELLED(이미 취소류). NOT_IN_ORDER(미소속)는 DB 조회 단계라 여기서 다루지 않는다.
// null = 처리 진행. HAS_POINT 를 먼저 — 포인트 원장 미이식이라 그 행은 절대 손대지 않는다.
export function resolveItemCancelSkip(
  currentStatus: string,
  ctPoint: number,
): OrderItemSkipReason | null {
  if (ctPoint > 0) return 'HAS_POINT';
  if (isCanceledCartStatus(currentStatus)) return 'ALREADY_CANCELLED';
  return null;
}

// 재고 가감(add/subtract_io_stock 미러, admin.shop.lib.php:44-80) — io_id 있으면 옵션행, 없으면
// 상품행. delta>0 복원(add)·delta<0 차감(subtract). ⑮ 취소 복원(+)·⑯ 임의 전이 배송 차감(-)/복원(+).
async function adjustStock(
  itId: string,
  ioId: string,
  ioType: number,
  delta: number,
  db: Pool | PoolConnection = getG5Pool(),
): Promise<void> {
  if (ioId !== '') {
    await db.query(
      `UPDATE g5_shop_item_option SET io_stock_qty = io_stock_qty + ?
        WHERE it_id = ? AND io_id = ? AND io_type = ?`,
      [delta, itId, ioId, ioType],
    );
  } else {
    await db.query(`UPDATE g5_shop_item SET it_stock_qty = it_stock_qty + ? WHERE it_id = ?`, [
      delta,
      itId,
    ]);
  }
}

// 취소/반품/품절 후 미수금·취소금액 재계산(orderformcartupdate.php:344-359). WP3 recomputeOrderMoney
// 와 별개 함수(전이 경로 회귀 방지) — 활성/취소류 카트 집계로 재계산, send_cost·쿠폰은 저장값 재사용.
async function recomputeOrderMoneyOnItemChange(
  odId: string,
  db: Pool | PoolConnection = getG5Pool(),
): Promise<void> {
  const [orderRows] = await db.query<RowDataPacket[]>(
    `SELECT od_tax_flag, od_send_cost, od_send_cost2, od_coupon, od_send_coupon,
            od_receipt_price, od_receipt_point, od_refund_price
       FROM g5_shop_order WHERE od_id = ?`,
    [odId],
  );
  const od = orderRows[0];
  if (od === undefined) return;

  // 활성(주문~완료) 집계 + 취소류 집계 — get_order_info(:1668-1674, :1767-1772) 미러(한 쿼리 조건합).
  const [aggRows] = await db.query<RowDataPacket[]>(
    `SELECT
        SUM(IF(ct_status IN (${sqlStatusList(ACTIVE_ORDER_STATUSES)}), ${CART_LINE_VALUE_SQL}, 0)) AS active_price,
        SUM(IF(ct_status IN (${sqlStatusList(ACTIVE_ORDER_STATUSES)}), cp_price, 0)) AS active_coupon,
        SUM(IF(ct_status IN (${sqlStatusList(ACTIVE_ORDER_STATUSES)}) AND ct_notax = 0, ${CART_LINE_VALUE_SQL} - cp_price, 0)) AS tax_mny,
        SUM(IF(ct_status IN (${sqlStatusList(ACTIVE_ORDER_STATUSES)}) AND ct_notax = 1, ${CART_LINE_VALUE_SQL} - cp_price, 0)) AS free_mny,
        SUM(IF(ct_status IN (${sqlStatusList(CANCEL_STATUSES)}), ${CART_LINE_VALUE_SQL}, 0)) AS cancel_price
       FROM g5_shop_cart WHERE od_id = ?`,
    [odId],
  );
  const agg = aggRows[0];
  const cartPrice = Number(agg?.active_price ?? 0);
  const cancelPrice = Number(agg?.cancel_price ?? 0);
  const cartCoupon = Number(agg?.active_coupon ?? 0);

  const money = computeOrderMoney({
    taxFlag: Number(od.od_tax_flag ?? 0) > 0,
    cartPrice,
    cartCoupon,
    taxMny: Number(agg?.tax_mny ?? 0),
    freeMny: Number(agg?.free_mny ?? 0),
    sendCost: Number(od.od_send_cost ?? 0),
    sendCost2: Number(od.od_send_cost2 ?? 0),
    odCoupon: Number(od.od_coupon ?? 0),
    odSendCoupon: Number(od.od_send_coupon ?? 0),
    receiptPrice: Number(od.od_receipt_price ?? 0),
    receiptPoint: Number(od.od_receipt_point ?? 0),
    refundPrice: Number(od.od_refund_price ?? 0),
  });

  // od_cart_price = 활성+취소류(get_order_info:1780). od_cart_coupon = 활성 cp 합. od_coupon/
  // od_send_coupon 은 저장값 재사용이라 미기재(불변). od_send_cost 도 저장값(computeOrderMoney passthrough).
  await db.query(
    `UPDATE g5_shop_order
        SET od_cart_price = ?, od_cart_coupon = ?, od_cancel_price = ?, od_send_cost = ?,
            od_misu = ?, od_tax_mny = ?, od_vat_mny = ?, od_free_mny = ?
      WHERE od_id = ?`,
    [
      cartPrice + cancelPrice,
      cartCoupon,
      cancelPrice,
      money.odSendCost,
      money.odMisu,
      money.odTaxMny,
      money.odVatMny,
      money.odFreeMny,
      odId,
    ],
  );
}

export interface OrderItemActionResult {
  processed: number[];
  skipped: { ctId: number; reason: OrderItemSkipReason }[];
  odStatus: string;
  orderCancelled: boolean;
}

// 카트행 취소/반품/품절 배치 — ct 단위 독립. 재고 복원·ct_history·전량취소 헤더 전환·금액 재계산.
export async function setOrderItemsStatus(
  odId: string,
  ctIds: number[],
  target: OrderItemCancelTarget,
  actorMbId: string,
  ip: string,
  options: OrderItemStatusOptions = {},
): Promise<OrderItemActionResult> {
  const pool = getG5Pool();
  const connection = options.requireUnpaidBankTransfer === true
    ? await pool.getConnection()
    : null;
  const db: Pool | PoolConnection = connection ?? pool;
  const processed: number[] = [];
  const skipped: { ctId: number; reason: OrderItemSkipReason }[] = [];
  const affectedItemIds = new Set<string>();
  const uniqueCtIds = [...new Set(ctIds)];
  const now = kstDateTimeStr(new Date());
  const historyReason = (options.historyReason ?? '')
    .replace(/[\r\n|]+/g, ' ')
    .trim()
    .slice(0, 500);
  const reasonSuffix = historyReason === '' ? '' : ` 사유:${historyReason}`;
  const unpaidBankGuard = options.requireUnpaidBankTransfer === true
    ? ` AND EXISTS (
          SELECT 1 FROM g5_shop_order o
           WHERE o.od_id = g5_shop_cart.od_id
             AND o.od_status = '주문'
             AND o.od_receipt_price = 0
             AND o.od_settle_case = '무통장'
             AND COALESCE(o.od_tno, '') = ''
        )`
    : '';

  try {
    if (connection !== null) {
      await connection.beginTransaction();
      // 주문 헤더를 먼저 잠근 뒤 카트행·금액·헤더를 같은 연결에서 처리한다. 입금확인이나
      // PHP 영카트 상태 변경이 동시에 들어오면 둘 중 하나가 끝난 뒤 최신 상태로 판정된다.
      const [guardRows] = await connection.query<RowDataPacket[]>(
        `SELECT od_status, od_receipt_price, od_settle_case, od_tno
           FROM g5_shop_order
          WHERE od_id = ?
          FOR UPDATE`,
        [odId],
      );
      const guard = guardRows[0];
      if (
        guard === undefined ||
        String(guard.od_status ?? '') !== '주문' ||
        Number(guard.od_receipt_price ?? 0) !== 0 ||
        String(guard.od_settle_case ?? '') !== '무통장' ||
        String(guard.od_tno ?? '') !== ''
      ) {
        await connection.rollback();
        return {
          processed,
          skipped: uniqueCtIds.map((ctId) => ({ ctId, reason: 'ORDER_CHANGED' as const })),
          odStatus: String(guard?.od_status ?? ''),
          orderCancelled: String(guard?.od_status ?? '') === '취소',
        };
      }
    }

    for (const ctId of uniqueCtIds) {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT it_id, io_id, io_type, ct_qty, ct_status, ct_stock_use, ct_point
           FROM g5_shop_cart WHERE od_id = ? AND ct_id = ?`,
        [odId, ctId],
      );
      const ct = rows[0];
      if (ct === undefined) {
        skipped.push({ ctId, reason: 'NOT_IN_ORDER' });
        continue;
      }
      const currentStatus = String(ct.ct_status ?? '');
      if (options.requireUnpaidBankTransfer === true && currentStatus !== '주문') {
        skipped.push({ ctId, reason: 'ORDER_CHANGED' });
        continue;
      }
      const skip = resolveItemCancelSkip(currentStatus, Number(ct.ct_point ?? 0));
      if (skip !== null) {
        skipped.push({ ctId, reason: skip });
        continue;
      }

      // claim-first — 원자 가드(WHERE ct_status=현재) 성공 후에만 재고 복원(레이스 이중복원 방지).
      const history = `\n${target}|${actorMbId}|${now}|${ip}`;
      const [upd] = await db.query<ResultSetHeader>(
        `UPDATE g5_shop_cart
            SET ct_point_use = 0, ct_stock_use = 0, ct_status = ?, ct_history = CONCAT(ct_history, ?)
          WHERE od_id = ? AND ct_id = ? AND ct_status = ?${unpaidBankGuard}`,
        [target, history, odId, ctId, currentStatus],
      );
      if (upd.affectedRows === 0) {
        skipped.push({
          ctId,
          reason: options.requireUnpaidBankTransfer === true ? 'ORDER_CHANGED' : 'ALREADY_CANCELLED',
        });
        continue;
      }

      // 배송 후 차감된 행만 재고 복원(주문/입금/준비 행은 ct_stock_use=0 → 복원 없음). delta=+ct_qty.
      if (Number(ct.ct_stock_use ?? 0) > 0) {
        await adjustStock(
          String(ct.it_id ?? ''),
          String(ct.io_id ?? ''),
          Number(ct.io_type ?? 0),
          Number(ct.ct_qty ?? 0),
          db,
        );
      }
      processed.push(ctId);
      affectedItemIds.add(String(ct.it_id ?? ''));
    }

    let orderCancelled = false;
    if (processed.length > 0) {
      // it_sum_qty 재계산(orderformcartupdate.php:160-171) — 영향 it_id 별 '완료' SUM.
      for (const itId of affectedItemIds) {
        await db.query(
          `UPDATE g5_shop_item SET it_sum_qty =
              (SELECT COALESCE(SUM(ct_qty), 0) FROM g5_shop_cart WHERE it_id = ? AND ct_status = '완료')
            WHERE it_id = ?`,
          [itId, itId],
        );
      }

      await recomputeOrderMoneyOnItemChange(odId, db);

      // 전량 취소류면 od_status='취소' + od_mod_history append(orderformcartupdate.php:173-183,339,360-365).
      const [countRows] = await db.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total,
                SUM(ct_status IN ('취소','반품','품절')) AS cancelled
           FROM g5_shop_cart WHERE od_id = ?`,
        [odId],
      );
      const total = Number(countRows[0]?.total ?? 0);
      const cancelled = Number(countRows[0]?.cancelled ?? 0);
      if (total > 0 && total === cancelled) {
        orderCancelled = true;
        const modHistory = `${now} ${actorMbId} 주문${target} 처리${reasonSuffix}\n`;
        await db.query(
          `UPDATE g5_shop_order SET od_status = '취소', od_mod_history = CONCAT(od_mod_history, ?)
            WHERE od_id = ?`,
          [modHistory, odId],
        );
      } else if (historyReason !== '') {
        const modHistory = `${now} ${actorMbId} 주문항목${target} 처리(ct_id:${processed.join(',')})${reasonSuffix}\n`;
        await db.query(
          `UPDATE g5_shop_order SET od_mod_history = CONCAT(od_mod_history, ?) WHERE od_id = ?`,
          [modHistory, odId],
        );
      }
    }

    const [statusRows] = await db.query<RowDataPacket[]>(
      `SELECT od_status FROM g5_shop_order WHERE od_id = ?`,
      [odId],
    );
    const odStatus = String(statusRows[0]?.od_status ?? '');
    if (connection !== null) await connection.commit();
    return { processed, skipped, odStatus, orderCancelled: orderCancelled || odStatus === '취소' };
  } catch (error) {
    if (connection !== null) await connection.rollback();
    throw error;
  } finally {
    connection?.release();
  }
}

// ── 주문 임의 상태 변경 (카탈로그 ⑯ — 쓰기) ──────────────────────────────────
// 레거시 adm/shop_admin/orderformcartupdate.php 의 **정상 상태 분기** 이식(WP6 취소류의 짝). 드로어에서
// 주문 상태를 임의 값(역방향 포함)으로 점프 — 활성 카트행 ct_status=target + od_status=target 동기.
// 스톡 실동작이 유일한 앵커(코어 정상 분기가 하는 것만): 결제수단 가드 없음·운송장 요구 없음·
// od_mod_history append 없음(mod_history 는 취소 블록·수량변경에서만 채워짐 — 정상 전이는 '').

export type OrderForceStatusTarget =
  | '주문'
  | '입금'
  | '준비'
  | '가격확인'
  | '파일검사'
  | 'EQ'
  | '생산시작'
  | '생산중'
  | '품질시험'
  | '생산완료'
  | 'A/S'
  | '배송'
  | '완료';
export type ForceStockAction = 'subtract' | 'restore' | 'none';

// force-status 스톡 판정(순수, orderformcartupdate.php:78-129 정상 분기 미러). 배송/완료 진입 시
// 미차감 행 차감(-qty), 주문 역방향 시 차감된 행 복원(+qty), 그 외(입금/준비·이미 상태 부합)는 변화 없음.
export function resolveForceStatusStock(
  target: OrderForceStatusTarget,
  stockUsed: boolean,
): { newStockUse: 0 | 1; action: ForceStockAction } {
  if ((target === '배송' || target === '완료') && !stockUsed) {
    return { newStockUse: 1, action: 'subtract' };
  }
  if (target === '주문' && stockUsed) {
    return { newStockUse: 0, action: 'restore' };
  }
  return { newStockUse: stockUsed ? 1 : 0, action: 'none' };
}

export interface ForceStatusDelivery {
  method: DeliveryMethodType; // 계약 default 적용 후 값(구 호출 경로는 'parcel')
  deliveryCompany: string;
  invoiceNo: string;
  invoiceTime: string;
}

export type ForceStatusOutcome =
  | 'ok'
  | 'HAS_POINT'
  | 'NO_ACTIVE_LINES'
  | 'NO_ACTIVE_ITEMS';

// force-status 대상 라인 상태 집합(순수) — 쇼핑/삭제는 항상 제외하고, **취소류는 target 방향으로 갈린다**.
//  • 역방향 '주문' : 취소류 **포함**. 취소류 행에 '주문'을 걸면 코어 정상 분기가 **un-cancel**(행 복귀)
//    역할을 한다 — 전량취소 주문을 되살리고 재고 점유를 푸는 정리 경로(cleanup-probe·여정 10호 X12)의
//    정확한 동작이다. 빼면 od_status 만 '주문'이 되고 카트행은 취소로 남는 불일치가 생긴다.
//  • 전진(입금·준비·제작 8단계·배송·완료) : 취소류 **제외**. PCB 고객 배송은 이 경로 하나뿐인데(줄 선택
//    UI 가 없다) 취소류를 포함하면 살아 있는 줄을 배송하려 누른 [배송 처리] 한 번에 취소 줄까지 '배송'이
//    되고 od_cancel_price 가 0 으로 재계산돼 **취소 이력·금액이 조용히 사라진다**(여정 10호 X10 실증).
//    관리자가 취소를 정말 되돌리려면 '주문'으로 내렸다가(=un-cancel) 다시 올리는 명시 2단계를 밟는다.
export function resolveForceStatusLineStatuses(target: OrderForceStatusTarget): readonly string[] {
  return target === '주문' ? [...ACTIVE_ORDER_STATUSES, ...CANCEL_STATUSES] : ACTIVE_ORDER_STATUSES;
}

const forceStatusLineIn = (target: OrderForceStatusTarget): string =>
  `ct_status IN (${sqlStatusList(resolveForceStatusLineStatuses(target))})`;

// 주문 라인(쇼핑/삭제 제외)을 target 으로 일괄 전이 + od_status=target. HAS_POINT(포인트 딸린 행)면
// 전체 거부(PCB ct_point=0 이라 미발생 — 구주문 유입 안전판, PHP 관리자 위임). 전진 target 인데 대상
// 라인이 0이면(전량 취소 주문) 아무것도 쓰지 않고 NO_ACTIVE_LINES. 미존재 404 는 라우트가 처리.
export async function setOrderForceStatus(
  odId: string,
  target: OrderForceStatusTarget,
  delivery: ForceStatusDelivery | undefined,
  actorMbId: string,
  ip: string,
  options: { preserveCanceled?: boolean | undefined } = {},
): Promise<ForceStatusOutcome> {
  const pool = getG5Pool();
  // 통합 주문관리의 명시적 상태 복구는 취소행까지 대상으로 삼지만, Smart BOM 배송은
  // 과거 부분취소 원장을 그대로 둔 채 현재 활성 행만 배송·완료로 전이해야 한다.
  const lineStatusPredicate =
    options.preserveCanceled === true
      ? `ct_status IN (${sqlStatusList(ACTIVE_ORDER_STATUSES)})`
      : forceStatusLineIn(target);

  const [ptRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM g5_shop_cart WHERE od_id = ? AND ${lineStatusPredicate} AND ct_point > 0`,
    [odId],
  );
  if (Number(ptRows[0]?.n ?? 0) > 0) return 'HAS_POINT';

  const [lines] = await pool.query<RowDataPacket[]>(
    `SELECT ct_id, it_id, io_id, io_type, ct_qty, ct_status, ct_stock_use
       FROM g5_shop_cart WHERE od_id = ? AND ${lineStatusPredicate}`,
    [odId],
  );
  if (lines.length === 0) {
    if (options.preserveCanceled === true) return 'NO_ACTIVE_ITEMS';
    // 전량 취소 주문에 전진 target을 거는 경우 카트행은 못 움직이고
    // od_status만 올라가는 불일치를 쓰기 전에 막는다.
    if (target !== '주문') return 'NO_ACTIVE_LINES';
  }
  const now = kstDateTimeStr(new Date());
  const affectedItemIds = new Set<string>();

  for (const ct of lines) {
    const currentStatus = String(ct.ct_status ?? '');
    const ctQty = Number(ct.ct_qty ?? 0);
    const { newStockUse, action } = resolveForceStatusStock(
      target,
      Number(ct.ct_stock_use ?? 0) > 0,
    );
    // claim-first — 원자 가드(WHERE ct_status=현재) 성공 후에만 재고 가감(레이스 이중반영 방지).
    const history = `\n${target}|${actorMbId}|${now}|${ip}`;
    const [upd] = await pool.query<ResultSetHeader>(
      `UPDATE g5_shop_cart
          SET ct_point_use = 0, ct_stock_use = ?, ct_status = ?, ct_history = CONCAT(ct_history, ?)
        WHERE od_id = ? AND ct_id = ? AND ct_status = ?`,
      [newStockUse, target, history, odId, Number(ct.ct_id), currentStatus],
    );
    if (upd.affectedRows === 0) continue; // 레이스 — 건너뜀
    if (action !== 'none') {
      const delta = action === 'subtract' ? -ctQty : ctQty;
      await adjustStock(String(ct.it_id ?? ''), String(ct.io_id ?? ''), Number(ct.io_type ?? 0), delta);
    }
    affectedItemIds.add(String(ct.it_id ?? ''));
  }

  // it_sum_qty 재계산 — 코어 조건(target ∈ 주문/취소/반품/품절/완료)의 정상 부분집합 {주문,완료}만
  // (코어가 입금/준비/배송 target 에선 재계산 안 함 — 미러, 스톡이 안 하는 부수효과 미창작).
  if (target === '주문' || target === '완료') {
    for (const itId of affectedItemIds) {
      await pool.query(
        `UPDATE g5_shop_item SET it_sum_qty =
            (SELECT COALESCE(SUM(ct_qty), 0) FROM g5_shop_cart WHERE it_id = ? AND ct_status = '완료')
          WHERE it_id = ?`,
        [itId, itId],
      );
    }
  }

  await recomputeOrderMoneyOnItemChange(odId);

  // target='배송' + delivery 제공 시에만 운송장 반영(계약 필드 존중 — 코어 정상 분기엔 없는 확장).
  // 배송방법 병용 규칙은 setOrdersDelivery 와 동일: method 기록 + 비택배는 표준 라벨·송장 ''.
  if (target === '배송' && delivery !== undefined) {
    await pool.query(
      `UPDATE g5_shop_order
          SET od_delivery_method = ?, od_delivery_company = ?, od_invoice = ?, od_invoice_time = ?
        WHERE od_id = ?`,
      [
        delivery.method,
        deliveryCompanyForMethod(delivery.method, delivery.deliveryCompany),
        isParcelDeliveryMethod(delivery.method) ? delivery.invoiceNo : '',
        delivery.invoiceTime,
        odId,
      ],
    );
  }

  // od_status = target(orderformcartupdate.php:367-369). 정상 분기라 od_mod_history append 없음.
  await pool.query(`UPDATE g5_shop_order SET od_status = ? WHERE od_id = ?`, [target, odId]);

  return 'ok';
}

// ── PCB 주문·결제 워크큐 목록 (한정 예외 ⑳ — read-only) ──────────────────────
// sp_order_spec 주문 연결분 × g5_shop_cart × g5_shop_order 조인을 SQL 에서 바로
// 페이지네이션한다. 이관 주문 2만여 건이 모수라 전량 파생 후 메모리 페이지네이션
// (BOM D19 방식)은 쓸 수 없다. sp_* 와 g5_* 는 같은 DB(공유 DB 규율)라 조인 가능.
// 저장 없음 — od 상태·수납액은 표시용 파생일 뿐이다.

export type PcbOrderTab =
  | 'awaiting'
  | 'active'
  | 'done'
  | 'canceled'
  | 'all'
  | 'to_ship'
  | 'shipping';

/** od_delivery_company 정규화 — 코어 기본값 '0' 은 미지정이라 빈 문자열로 접는다. */
const normalizeDeliveryCompany = (raw: unknown): string => {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return v === '0' ? '' : v;
};

export interface PcbOrderSpecRow {
  specId: number;
  odId: string;
  /** od_name 주문자명 — 큐의 '고객' 열은 mb_id(로그인 아이디)만으로는 송장에 못 쓴다. */
  odName: string;
  odStatus: string;
  ctStatus: string;
  settleCase: string;
  /** 이 PCB 카트행의 주문 시점 금액. */
  lineAmount: number;
  /** 취소·쿠폰·배송비를 반영한 주문 전체 결제 대상액. */
  orderAmount: number;
  /** 같은 od_id에 연결된 PCB 스펙 수(취소 행 포함). */
  orderPcbCount: number;
  receiptPrice: number;
  receiptPoint: number;
  refundPrice: number;
  /** 수납액 + 사용 포인트 - 환불 누계. */
  netReceipt: number;
  /** 잔여 미수금. 상태만 올린 주문(force-status)은 수납이 안 잡혀 여기 남는다 — 화면 경고용. */
  misu: number;
  orderedAt: string | null;
  deliveryCompany: string;
  invoiceNo: string;
  /**
   * 이 스펙의 **주문 줄**이 취소류(취소·반품·품절)인가. 영카트는 줄 단위로 취소하고 전량일
   * 때만 od_status 를 '취소'로 내리므로, 부분 취소된 줄은 od 축(odStatus)으로는 살아 있는
   * 줄과 구별되지 않는다 — 서버 가드(isPcbOrderLineCanceled)와 고객 화면은 줄 축을 보는데
   * 관리자 목록만 못 보면, 화면은 진행 중이라 말하고 서버는 막는 어긋남이 생긴다.
   */
  lineCanceled: boolean;
}

// 고객 배송 큐(P4.6) 신호 — 협력 축 입고확인이 정본이다. 관리자 직속 발주(parentPartnerId=0)
// 를 선적 조인으로 따라가 관리자 수신(receiverKind='admin') 입고확인(receivedAt)을 스펙 단위로
// 집계한다. 선적 묶음은 대표 스펙이 다른 스펙의 발주서를 실을 수 있어(cross-spec) sh.specId
// 가 아니라 발주서 축으로 판정한다. 파생 테이블은 소량(선적 문서 수)이라 비용 무시 가능.
// ── 고객명 검색 보조 (한정 예외 ⑤ 연장) ────────────────────────────────────
// 화면의 '고객명' 열은 주문자명(od_name)과 회원 이름(mb_name)에서 오므로 검색도 둘을
// 받아야 한다. 그런데 회원 이름을 **목록 SQL 에 조인**해서 걸러 오면(LEFT JOIN g5_member
// … OR m.mb_name LIKE ?) 옵티마이저가 A/S 파생 테이블과 함께 폭발한다 — 로컬 실측
// 2026-08-12: 검색 counts 가 37ms → **82초**. 그래서 회원 테이블을 먼저 훑어 mb_id 로
// 바꾼 뒤 IN 으로 넘긴다: 같은 결과(4,249건)에 선조회 3ms + counts 64ms.
// g5_member 는 6천 행대라 전체 스캔이 싸고, 매칭 전량을 넘기므로 잘림도 없다.
async function memberIdsByName(keyword: string): Promise<string[]> {
  const [rows] = await getG5Pool().query<RowDataPacket[]>(
    `SELECT mb_id FROM g5_member WHERE mb_name LIKE ?`,
    [`%${escapeLike(keyword)}%`],
  );
  return rows.map((r) => String(r.mb_id));
}

/** 위 mb_id 목록을 검색 OR 절에 붙인다(빈 목록이면 조건 자체를 만들지 않는다). */
const memberIdsCond = (ids: readonly string[]): string =>
  ids.length === 0 ? '' : ` OR s.mbId IN (${ids.map(() => '?').join(',')})`;

const PCB_SHIP_JOIN = `LEFT JOIN (
      SELECT p2.specId,
             MAX(sh2.receiverKind = 'admin' AND sh2.receivedAt IS NOT NULL) AS admin_received,
             COUNT(sp2.id) AS ship_link_cnt
        FROM sp_pcb_po p2
        JOIN sp_pcb_shipment_po sp2 ON sp2.poId = p2.id
        JOIN sp_pcb_shipment sh2 ON sh2.id = sp2.shipmentId
       WHERE p2.parentPartnerId = 0
       GROUP BY p2.specId
    ) sh ON sh.specId = s.id`;

// 배송 처리 대기 = 결제됐고(주문 아님) 아직 배송 전인데 입고확인이 하나라도 끝난 주문.
// 이관·수동 처리 건은 입고확인 자체가 없어 자연히 제외된다(D12 재촉 목록 원칙과 동일 효과).
const PCB_LINE_CANCELED = `c.ct_status IN ('취소', '반품', '품절', '삭제')`;
const PCB_LINE_ACTIVE = `c.ct_status NOT IN ('쇼핑', '취소', '반품', '품절', '삭제')`;
const PCB_TO_SHIP = `${PCB_LINE_ACTIVE} AND o.od_status NOT IN ('주문', '배송', '완료', '취소') AND COALESCE(sh.admin_received, 0) = 1`;
const PCB_SHIPPING = `${PCB_LINE_ACTIVE} AND o.od_status = '배송' AND COALESCE(sh.ship_link_cnt, 0) > 0`;

const PCB_ORDER_TAB_SQL: Record<Exclude<PcbOrderTab, 'all'>, string> = {
  awaiting: `${PCB_LINE_ACTIVE} AND o.od_status = '주문'`,
  active: `${PCB_LINE_ACTIVE} AND o.od_status NOT IN ('주문', '완료', '취소')`,
  done: `${PCB_LINE_ACTIVE} AND o.od_status = '완료'`,
  canceled: `(${PCB_LINE_CANCELED} OR o.od_status = '취소')`,
  to_ship: PCB_TO_SHIP,
  shipping: PCB_SHIPPING,
};

export async function listPcbOrderSpecs(params: {
  tab: PcbOrderTab;
  q: string;
  page: number;
  pageSize: number;
}): Promise<{
  rows: PcbOrderSpecRow[];
  total: number;
  counts: {
    awaiting: number;
    active: number;
    done: number;
    canceled: number;
    all: number;
    toShip: number;
    shipping: number;
  };
}> {
  const pool = getG5Pool();
  const conds = [`s.status = 'active'`, `s.ctId IS NOT NULL`, `c.ct_status <> '쇼핑'`];
  const args: unknown[] = [];
  const keyword = params.q.trim();
  if (keyword !== '') {
    // ⚠ escapeLike 필수(여정 24호) — 안 하면 `%` 한 글자가 **전체를 반환**하고(검색이 아무
    //   일도 안 한 것과 같은데 화면은 "검색 결과"로 보여준다), `_` 는 임의의 한 글자가 된다.
    //   이 트랙의 projectName 은 **업로드 파일명**이라 `_` 가 흔하다(DDC_ESP32.zip 등).
    // 화면이 '고객명'(주문자명 우선)을 보여주므로 **보이는 이름으로도** 찾혀야 한다.
    const like = `%${escapeLike(keyword)}%`;
    const memberIds = await memberIdsByName(keyword);
    conds.push(
      `(s.projectName LIKE ? OR s.mbId LIKE ? OR c.od_id LIKE ? OR o.od_name LIKE ?${memberIdsCond(memberIds)})`,
    );
    args.push(like, like, like, like, ...memberIds);
  }
  const base = `FROM sp_order_spec s
      JOIN g5_shop_cart c ON c.ct_id = s.ctId
      JOIN g5_shop_order o ON o.od_id = c.od_id
      ${PCB_SHIP_JOIN}
     WHERE ${conds.join(' AND ')}`;

  // 워크큐의 조작 단위는 od_id다. 한 주문에 PCB가 여러 줄이어도 탭·사이드바·페이지에서는
  // 주문 1건으로 세고, 선택된 주문의 PCB 줄을 아래 목록에서 함께 펼친다.
  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT
        COUNT(DISTINCT CASE WHEN ${PCB_LINE_ACTIVE} AND o.od_status = '주문' THEN c.od_id END) AS awaiting,
        COUNT(DISTINCT CASE WHEN ${PCB_LINE_ACTIVE} AND o.od_status NOT IN ('주문', '완료', '취소') THEN c.od_id END) AS active,
        COUNT(DISTINCT CASE WHEN ${PCB_LINE_ACTIVE} AND o.od_status = '완료' THEN c.od_id END) AS done,
        COUNT(DISTINCT CASE WHEN ${PCB_LINE_CANCELED} OR o.od_status = '취소' THEN c.od_id END) AS canceled,
        COUNT(DISTINCT c.od_id) AS all_cnt,
        COUNT(DISTINCT CASE WHEN ${PCB_TO_SHIP} THEN c.od_id END) AS to_ship_cnt,
        COUNT(DISTINCT CASE WHEN ${PCB_SHIPPING} THEN c.od_id END) AS shipping_cnt
      ${base}`,
    args,
  );
  const count = countRows[0];
  const counts = {
    awaiting: Number(count?.awaiting ?? 0),
    active: Number(count?.active ?? 0),
    done: Number(count?.done ?? 0),
    canceled: Number(count?.canceled ?? 0),
    all: Number(count?.all_cnt ?? 0),
    toShip: Number(count?.to_ship_cnt ?? 0),
    shipping: Number(count?.shipping_cnt ?? 0),
  };
  const totalByTab: Record<PcbOrderTab, number> = {
    awaiting: counts.awaiting,
    active: counts.active,
    done: counts.done,
    canceled: counts.canceled,
    all: counts.all,
    to_ship: counts.toShip,
    shipping: counts.shipping,
  };

  const tabCond = params.tab === 'all' ? '1=1' : PCB_ORDER_TAB_SQL[params.tab];
  const [pageOrderRows] = await pool.query<RowDataPacket[]>(
    `SELECT c.od_id, MAX(o.od_time) AS order_time
       ${base} AND ${tabCond}
      GROUP BY c.od_id
      ORDER BY order_time DESC, c.od_id DESC
      LIMIT ? OFFSET ?`,
    [...args, params.pageSize, (params.page - 1) * params.pageSize],
  );
  const pageOdIds = pageOrderRows.map((row) => String(row.od_id));
  if (pageOdIds.length === 0) {
    return { rows: [], total: totalByTab[params.tab], counts };
  }
  const orderPlaceholders = pageOdIds.map(() => '?').join(',');
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT s.id AS spec_id, c.od_id, c.ct_status, o.od_name, o.od_status, o.od_settle_case,
            IF(c.io_type = 1, c.io_price * c.ct_qty, (c.ct_price + c.io_price) * c.ct_qty) AS line_amount,
            o.od_cart_price, o.od_cancel_price, o.od_cart_coupon, o.od_coupon, o.od_send_coupon,
            o.od_send_cost, o.od_send_cost2, o.od_receipt_price, o.od_receipt_point,
            o.od_refund_price, o.od_misu,
            (SELECT COUNT(*)
               FROM sp_order_spec s2
               JOIN g5_shop_cart c2 ON c2.ct_id = s2.ctId
              WHERE s2.status = 'active' AND c2.ct_status <> '쇼핑' AND c2.od_id = c.od_id
            ) AS order_pcb_count,
            o.od_delivery_company, o.od_invoice,
            DATE_FORMAT(o.od_time, '%Y-%m-%d %H:%i:%s') AS od_time
       ${base} AND ${tabCond} AND c.od_id IN (${orderPlaceholders})
      ORDER BY FIELD(c.od_id, ${orderPlaceholders}), s.id DESC`,
    [...args, ...pageOdIds, ...pageOdIds],
  );
  return {
    rows: rows.map((row) => {
      const odTime = String(row.od_time ?? '');
      const receiptPrice = Number(row.od_receipt_price ?? 0);
      const receiptPoint = Number(row.od_receipt_point ?? 0);
      const refundPrice = Number(row.od_refund_price ?? 0);
      return {
        specId: Number(row.spec_id),
        odId: String(row.od_id),
        odName: String(row.od_name ?? ''),
        odStatus: String(row.od_status ?? ''),
        ctStatus: String(row.ct_status ?? ''),
        settleCase: String(row.od_settle_case ?? ''),
        lineAmount: Number(row.line_amount ?? 0),
        orderAmount:
          Number(row.od_cart_price ?? 0) +
          Number(row.od_send_cost ?? 0) +
          Number(row.od_send_cost2 ?? 0) -
          Number(row.od_cart_coupon ?? 0) -
          Number(row.od_coupon ?? 0) -
          Number(row.od_send_coupon ?? 0) -
          Number(row.od_cancel_price ?? 0),
        orderPcbCount: Number(row.order_pcb_count ?? 0),
        receiptPrice,
        receiptPoint,
        refundPrice,
        netReceipt: receiptPrice + receiptPoint - refundPrice,
        misu: Number(row.od_misu ?? 0),
        orderedAt: odTime.startsWith('0000') || odTime === '' ? null : odTime,
        // 코어 기본값 '0' 은 "택배사 미지정"이다 — 그대로 흘리면 화면에 택배사가 `0` 으로
        // 찍힌다(2026-08-10 실측: 미배송 주문의 큐 응답이 deliveryCompany:"0").
        deliveryCompany: normalizeDeliveryCompany(row.od_delivery_company),
        invoiceNo: String(row.od_invoice ?? ''),
        // 줄 축 — 가드(isPcbOrderLineCanceled)와 같은 사전을 쓴다.
        lineCanceled: isCanceledCartStatus(String(row.ct_status ?? '')),
      };
    }),
    total: totalByTab[params.tab],
    counts,
  };
}

// ── PCB 진행현황·대기 큐 목록 (한정 예외 ⑳ 연장 — read-only) ────────────────
// 스펙 축 LEFT JOIN 판(주문 전 건도 모수). 주문·결제 워크큐(listPcbOrderSpecs)는
// od 축 INNER JOIN 이라 그대로 두고, 여기서는 "견적건 하나가 전 흐름 중 어디쯤인가"를
// 구간으로 나눈다 + 역할별 대기 큐(todo_*) 를 같은 절단면에서 뽑는다.
//
// ⚠ 대기 큐(todo_rfq·todo_po)에서만 **레거시 이관분을 제외**한다(사용자 결정 2026-08-05).
//   이관 주문은 레거시에서 이미 RFQ·발주가 처리됐는데 그 이력은 이관 대상이 아니었다
//   (§2.4). 제외하지 않으면 요청 대기 324건·발주 대기 190건이 영구히 눌러앉아 실제로
//   해야 할 몇 건이 묻힌다. 제외는 "재촉 목록에서만" — 진행현황·주문·결제에는 그대로
//   보이고 Case 상세 RFQ/발주 패널도 열려 있어(D10) 필요하면 언제든 진행할 수 있다.

export type PcbCaseTab =
  | 'quoting'
  | 'unpaid'
  | 'production'
  | 'closed'
  | 'all'
  | 'todo_rfq'
  | 'todo_po';

export interface PcbCaseSpecRow {
  specId: number;
  isLegacy: boolean;
  odId: string | null;
  odStatus: string | null;
  ctStatus: string | null;
  orderedAt: string | null;
  /** 주문 시점 주문자명(od_name) — 주문 전·장바구니 행이면 ''(고객명 해석의 1순위 재료). */
  odName: string;
}

// 주문 진행 중 = 결제됐고 완료·취소가 아님(D10 원가 소싱 허용 구간과 같은 정의).
const OD_ACTIVE = `o.od_status NOT IN ('주문', '완료', '취소')`;
const NOT_LEGACY = `JSON_EXTRACT(s.specJson, '$._legacy') IS NULL`;
const NO_RFQ = `NOT EXISTS (SELECT 1 FROM sp_pcb_rfq r WHERE r.specId = s.id)`;
const NO_PO = `NOT EXISTS (SELECT 1 FROM sp_pcb_po p WHERE p.specId = s.id AND p.parentPartnerId = 0)`;
// SMT 의뢰의 메탈마스크인데 SMT 상세에서 이미 "받지 않음"(보유한 것 재사용) · 입고 확인으로 적었으면 협력사에 시킬 일이 없다
// (docs/SMARTSMT_INTEGRATION.md §19) — 할 일 큐에서 뺀다. 종류마다 마지막 기록이 지금 상태다(lib/smartsmt-supplied.ts).
const NOT_SETTLED_MASK = `(smp.kind IS NULL OR smp.kind <> 'stencil' OR COALESCE((
      SELECT sup.action FROM sp_smt_supplied sup
       WHERE sup.orderRefId = smp.orderRefId AND sup.kind = 'stencil'
       ORDER BY sup.id DESC LIMIT 1), 'undone') = 'undone')`;
// 미주문 = cart 행 없음(비담김·유령) 또는 장바구니에만 있음.
const NOT_ORDERED = `(c.ct_id IS NULL OR c.ct_status = '쇼핑')`;
// RFQ 게이트(checkPcbRfqSpecGate) 미러 — 담김(IN_CART)·미입금·완료/취소는 시작 불가.
// 주문 헤더 소실은 유령과 동급으로 허용한다(게이트도 그렇게 판정).
const RFQ_STARTABLE = `(c.ct_id IS NULL OR (c.ct_status <> '쇼핑' AND (o.od_id IS NULL OR ${OD_ACTIVE})))`;

// A/S 회차 진행 신호(정책 확정 08-10) — 최상위 발주(parentPartnerId=0)의 **최신 회차**
// (reorderRound max)가 회차(>0)인데 그 발주의 발송이 종결(done/delivered/입고확인) 전이면
// 1. od 가 완료·취소여도 스펙은 '완료·취소' 구간에 묻히지 않고 진행(발주·생산)에 선다.
// 원발주(round 0)뿐인 스펙은 as_open 이 항상 0 — 현행 구간 판정과 완전히 동일하다.
// 판정 규칙은 lib/pcb-case-step(JS 면 — 행 step·배지)과 같은 사전의 SQL 면이다.
// 발송 링크는 발주당 1건(sp_pcb_shipment_po.poId UNIQUE), 관리자 수신만 신호.
const PCB_AS_OPEN_JOIN = `LEFT JOIN (
      SELECT p.specId,
             MAX(p.reorderRound > 0 AND NOT EXISTS (
               SELECT 1
                 FROM sp_pcb_shipment_po sp
                 JOIN sp_pcb_shipment sh ON sh.id = sp.shipmentId
                WHERE sp.poId = p.id
                  AND sh.receiverKind = 'admin'
                  AND (sh.receivedAt IS NOT NULL OR sh.status IN ('done', 'delivered'))
             )) AS as_open
        FROM sp_pcb_po p
       WHERE p.parentPartnerId = 0
         AND p.reorderRound = (SELECT MAX(p2.reorderRound) FROM sp_pcb_po p2
                                WHERE p2.specId = p.specId AND p2.parentPartnerId = 0)
       GROUP BY p.specId
    ) asx ON asx.specId = s.id`;
const AS_OPEN = `COALESCE(asx.as_open, 0) = 1`;

const PCB_CASE_TAB_SQL: Record<Exclude<PcbCaseTab, 'all'>, string> = {
  quoting: NOT_ORDERED,
  unpaid: `c.ct_status <> '쇼핑' AND o.od_status = '주문'`,
  production: `c.ct_status <> '쇼핑' AND (${OD_ACTIVE} OR (o.od_status IN ('완료', '취소') AND ${AS_OPEN}))`,
  closed: `c.ct_status <> '쇼핑' AND o.od_status IN ('완료', '취소') AND NOT (${AS_OPEN})`,
  // 조건 순서가 비용이다 — 값싼 상태 비교를 앞에, specJson 파싱(NOT_LEGACY)을 맨 뒤에 둔다.
  // AND 는 왼쪽부터 끊기므로 JSON 파싱이 active 2만 행 전부가 아니라 앞 조건을 통과한 소수에만
  // 돈다(카운트 쿼리 실측 444ms → 217ms, 결과 동일). 이관분이 99.8% 라 순서 효과가 크다.
  todo_rfq: `${RFQ_STARTABLE} AND ${NO_RFQ} AND ${NOT_SETTLED_MASK} AND ${NOT_LEGACY}`,
  todo_po: `c.ct_status <> '쇼핑' AND ${OD_ACTIVE} AND ${NO_PO} AND ${NOT_SETTLED_MASK} AND ${NOT_LEGACY}`,
};

export async function listPcbCaseSpecs(params: {
  tab: PcbCaseTab;
  q: string;
  page: number;
  pageSize: number;
  /** 출처(docs/SMARTSMT_INTEGRATION.md §13.8 · §19) — 판정은 lib/smartsmt-part-gate.ts 의 matchesOrigin 과 같다. 기본 all. */
  origin?: AdminPcbCaseOrigin;
}): Promise<{
  rows: PcbCaseSpecRow[];
  total: number;
  counts: {
    quoting: number;
    unpaid: number;
    production: number;
    closed: number;
    all: number;
    todoRfq: number;
    todoPo: number;
  };
}> {
  const pool = getG5Pool();
  const conds = [`s.status = 'active'`];
  const args: unknown[] = [];
  const keyword = params.q.trim();
  if (keyword !== '') {
    // 화면이 Q{specId} 를 앞세우므로 견적번호 정확일치도 받는다(숫자 입력 시).
    // ⚠ escapeLike 필수 — 위 listPcbOrderSpecs 와 같은 이유(여정 24호).
    // 고객명(주문자명 우선)도 같은 축 — 화면에 보이는 이름으로 찾을 수 있어야 한다.
    const like = `%${escapeLike(keyword)}%`;
    const memberIds = await memberIdsByName(keyword);
    conds.push(
      `(s.projectName LIKE ? OR s.mbId LIKE ? OR c.od_id LIKE ? OR o.od_name LIKE ?${memberIdsCond(memberIds)} OR s.id = ?)`,
    );
    args.push(like, like, like, like, ...memberIds, /^\d+$/.test(keyword) ? keyword : 0);
  }
  // SMT 의뢰의 메탈마스크는 「메탈마스크」 메뉴(stencil)에만 나온다 — 나머지 출처에서는 뺀다.
  if (params.origin === 'stencil') conds.push(`smp.kind = 'stencil'`);
  else if (params.origin === 'smt') conds.push(`smp.kind = 'pcb'`);
  else if (params.origin === 'direct') conds.push('smp.id IS NULL');
  else conds.push(`(smp.kind IS NULL OR smp.kind <> 'stencil')`);
  // cart/order 는 LEFT — 주문 전 스펙과 유령(cart 행 소실)까지 모수에 남긴다.
  // asx(A/S 회차 진행)는 소량(협력 발주 문서 수) 파생 테이블 — 비용 무시 가능.
  // SMT 의뢰의 파트(§13.8)는 자기 카트 줄이 없다(s.ctId NULL) — 상위 SMT 주문의 카트 줄로 구간(견적 · 결제 · 발주 대기)을 정한다.
  // 고객이 결제한 것은 상위 주문 한 줄이다. sp_smt_part(kind, refId) 색인으로 스펙마다 한 번 찾는다.
  const base = `FROM sp_order_spec s
      LEFT JOIN sp_smt_part smp ON smp.refId = s.id AND smp.kind IN ('pcb', 'stencil') AND s.ctId IS NULL
      LEFT JOIN sp_smt_order smo ON smo.id = smp.orderRefId
      LEFT JOIN g5_shop_cart c ON c.ct_id = COALESCE(s.ctId, smo.ctId)
      LEFT JOIN g5_shop_order o ON o.od_id = c.od_id
      ${PCB_AS_OPEN_JOIN}
     WHERE ${conds.join(' AND ')}`;

  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT
        COALESCE(SUM(${PCB_CASE_TAB_SQL.quoting}), 0) AS quoting,
        COALESCE(SUM(${PCB_CASE_TAB_SQL.unpaid}), 0) AS unpaid,
        COALESCE(SUM(${PCB_CASE_TAB_SQL.production}), 0) AS production,
        COALESCE(SUM(${PCB_CASE_TAB_SQL.closed}), 0) AS closed,
        COUNT(*) AS all_cnt,
        COALESCE(SUM(${PCB_CASE_TAB_SQL.todo_rfq}), 0) AS todo_rfq,
        COALESCE(SUM(${PCB_CASE_TAB_SQL.todo_po}), 0) AS todo_po
      ${base}`,
    args,
  );
  const count = countRows[0];
  const counts = {
    quoting: Number(count?.quoting ?? 0),
    unpaid: Number(count?.unpaid ?? 0),
    production: Number(count?.production ?? 0),
    closed: Number(count?.closed ?? 0),
    all: Number(count?.all_cnt ?? 0),
    todoRfq: Number(count?.todo_rfq ?? 0),
    todoPo: Number(count?.todo_po ?? 0),
  };

  const tabCond = params.tab === 'all' ? '1=1' : PCB_CASE_TAB_SQL[params.tab];
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT s.id AS spec_id,
            JSON_EXTRACT(s.specJson, '$._legacy') IS NOT NULL AS is_legacy,
            c.od_id, c.ct_status, o.od_status, o.od_name,
            DATE_FORMAT(o.od_time, '%Y-%m-%d %H:%i:%s') AS od_time
       ${base} AND (${tabCond})
      ORDER BY s.id DESC
      LIMIT ? OFFSET ?`,
    [...args, params.pageSize, (params.page - 1) * params.pageSize],
  );
  const totalByTab: Record<PcbCaseTab, number> = {
    quoting: counts.quoting,
    unpaid: counts.unpaid,
    production: counts.production,
    closed: counts.closed,
    all: counts.all,
    todo_rfq: counts.todoRfq,
    todo_po: counts.todoPo,
  };
  return {
    rows: rows.map((row) => {
      const odTime = String(row.od_time ?? '');
      const ctStatus = row.ct_status === null || row.ct_status === undefined ? null : String(row.ct_status);
      // 장바구니 행(ct_status='쇼핑')은 주문 전 — od_id 컬럼이 있어도 주문으로 세지 않는다.
      const ordered = ctStatus !== null && ctStatus !== '쇼핑';
      return {
        specId: Number(row.spec_id),
        isLegacy: Number(row.is_legacy ?? 0) === 1,
        odId: ordered && row.od_id !== null ? String(row.od_id) : null,
        odStatus: ordered && row.od_status !== null ? String(row.od_status ?? '') : null,
        ctStatus,
        orderedAt: odTime.startsWith('0000') || odTime === '' ? null : odTime,
        // 주문 전(담김·유령)은 주문자명이 아직 없다 — odId 와 같은 판정으로 막는다.
        odName: ordered ? String(row.od_name ?? '').trim() : '',
      };
    }),
    total: totalByTab[params.tab],
    counts,
  };
}

// (회수 2026-08-05) listGhostActiveSpecIds — 유령 active 스펙(ctId 는 있는데 cart 행이
// 소실)을 id 목록으로 뽑아 prisma where 에 합류시키던 헬퍼. 유일한 소비처였던 견적
// 관리 preorder 탭이 없어지면서 제거했다. 유령 판정은 이제 listPcbCaseSpecs 의
// LEFT JOIN 이 자연히 처리한다(c.ct_id IS NULL → 미주문 구간·요청 대기 큐).

export async function closeG5Pool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
