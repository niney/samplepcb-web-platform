<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

if (!defined('G5_USE_SHOP') || !G5_USE_SHOP) return;

/*
 * sp 견적 장바구니 보정 — 코어 "선택(ct_select) 최소 단위 = it_id" 불변식 깨짐 대응.
 *
 * 거버 견적 행은 템플릿 상품 4종의 it_id 를 공유한 채 ct_id 단위로 선택된다
 * (sp-node selectCartRows, 테마 sp-lite/shop/cart.php). 코어는 선택이 it_id 단위
 * (cartupdate.php act=buy)라는 전제로 짜여 있어 두 군데가 어긋난다:
 *
 * ① 주문서(orderform.sub.php)의 옵션 나열 — 원본 print_item_options() 는 ct_select
 *    를 안 보므로 같은 템플릿의 미선택 견적까지 나열된다. 원본은 cart.php(진입 시
 *    ct_select 전체 0 초기화)와 공유 함수라 필터를 넣을 수 없어, 주문서 전용 대체
 *    함수를 여기 둔다. 호출부 교체는 orderform.sub.php 의 sp 커스텀 2곳 중 하나.
 *
 * ② 혼합 카트(일반 상품+견적) 주문 — 테마 cart.php 가 코어 폼(cartupdate)으로
 *    주문하면 it_id 단위 UPDATE 라 같은 템플릿의 미체크 견적까지 ct_select=1 이
 *    된다. 테마 JS 가 미체크 견적 ct_id 를 쿠키(sp_cart_deselect)에 실어 보내면,
 *    orderform.php 진입 시(extend 는 _common.php 말미 로드 → 본문보다 먼저 실행)
 *    세션 카트(od_id) 소유 행에 한해 ct_select=0 으로 되돌린다.
 *
 * ③ 견적·계약 앵커 it_id 목록 — 주문서(pc·mobile orderform.sub.php)와 주문 메일이
 *    "일반 상품 = it_id 집계 / 스냅샷 가격 행 = 건별(ct_id)" 이원 렌더를 하도록 공유한다.
 */

// ③ 거버 견적 템플릿 상품 it_id — sp-node g5-db.ts TEMPLATE_ITEMS 와 동일하게 유지.
function sp_quote_it_ids()
{
    return array('sp-pcb-std', 'sp-mask', 'sp-pcb-adv', 'sp-pcb-flex');
}

// ③ SQL IN 절용 목록 — "'sp-pcb-std','sp-mask',..."
function sp_quote_it_ids_in()
{
    return implode(',', array_map(function ($x) {
        return "'" . sql_real_escape_string($x) . "'";
    }, sp_quote_it_ids()));
}

// ⑥ 재능마켓 계약 앵커 상품 it_id — sp-node seed-market-anchor-item.ts·g5-db
//    MARKET_ANCHOR_IT_ID 와 수동 동기화. 계약 결제는 이 앵커 상품의 카트행
//    (io_id=계약 uuid, io_price=계약총액, ct_price=0, ct_qty=1)으로 주입되고
//    사용자는 /shop/orderform.php 에서 결제한다. 거버 견적과 동형이나 sp_quote 목록엔
//    합치지 않는다 — 테마 cart.php 가 sp_quote 를 견적 카드·JS enrich(/cart-items)로
//    처리하는데 계약 행은 sp_order_spec 이 없어 파손된다(견적 조회 실패·삭제 불가).
function sp_market_it_ids()
{
    return array('sp-market-svc');
}

// ⑥ SQL IN 절용 목록 — sp_quote_it_ids_in() 과 동형.
function sp_market_it_ids_in()
{
    return implode(',', array_map(function ($x) {
        return "'" . sql_real_escape_string($x) . "'";
    }, sp_market_it_ids()));
}

// ⑥-2 개발의뢰(sp-develop, docs/DEVELOP_FLOW.md §10) 마일스톤 결제 앵커 상품 it_id — sp-node
//    seed-develop-anchor-item.ts·g5-db DEVELOP_ANCHOR_IT_ID 와 수동 동기화. 카트행은 마켓 계약과
//    동형(io_id=마일스톤 uuid, io_price=결제액, ct_price=0, ct_qty=1). sp_quote 목록에 합치지 않는다(⑥ 같은 이유).
function sp_develop_it_ids()
{
    return array('sp-develop-svc');
}

function sp_develop_it_ids_in()
{
    return implode(',', array_map(function ($x) {
        return "'" . sql_real_escape_string($x) . "'";
    }, sp_develop_it_ids()));
}

// ⑦ 스마트 BOM 주문 앵커 상품 it_id — sp-node TEMPLATE_ITEMS.bom과 동일하게 유지.
//    확정 견적 전체 금액은 io_price에 박제되고 ct_price=0·ct_qty=1이므로 일반상품
//    판매가 칸을 쓰면 0원으로 보인다. 주문서·주문 메일에서는 건별 총액으로 렌더한다.
function sp_bom_it_ids()
{
    return array('sp-bom-parts');
}

function sp_bom_it_ids_in()
{
    return implode(',', array_map(function ($x) {
        return "'" . sql_real_escape_string($x) . "'";
    }, sp_bom_it_ids()));
}

// ⑦-2 스마트 BOM 추가결제 앵커 상품 it_id(결제 후 부품 확인 D43, docs/SMARTBOM_PARTNER_RFQ.md §6.39)
//    — sp-node g5-db BOM_EXTRA_ANCHOR_IT_ID·seed-bom-extra-anchor-item.ts 와 수동 동기화. 원 주문은
//    그대로 두고 차액만 별도 주문으로 받는다. 카트행은 마켓 계약과 동형(io_id=bomx-{정산 id},
//    io_price=차액(VAT 포함), ct_price=0, ct_qty=1). sp_bom_it_ids 에 합치지 않는다 — 그 목록은
//    '부품 BOM 주문 = 한 Case' 판정(주문 트랙·수량 표시·주문내역 탭)에 쓰여 추가결제를 새 주문으로 오인한다.
function sp_bom_extra_it_ids()
{
    return array('sp-bom-extra');
}

// ⑧ SmartSMT 의뢰 주문 앵커 상품 it_id(docs/SMARTSMT_INTEGRATION.md §13) — sp-node g5-db SMT_ANCHOR_IT_ID·
//    seed-smt-anchor-item.ts 와 수동 동기화. 담당자가 확정한 SMT 의뢰 1건 = 카트 1행(io_id=smt-{의뢰 번호},
//    io_price=확정 합계(VAT 포함), ct_price=0, ct_qty=1). 확정 합계에 배송 블록이 들어 있어 앵커 상품은 무료배송이다.
//    sp_quote 목록(거버 견적 카드)에 합치지 않는다 — 그 카드는 sp_order_spec 을 읽는다(⑥ 같은 이유).
function sp_smt_it_ids()
{
    return array('sp-smt-assy');
}

function sp_smt_it_ids_in()
{
    return implode(',', array_map(function ($x) {
        return "'" . sql_real_escape_string($x) . "'";
    }, sp_smt_it_ids()));
}

// 스마트 BOM 주문서 수량 표시 — 영카트 안에서는 "확정 견적 1건" 스냅샷이라
// ct_qty=1을 유지해야 금액·재고·PG 계산이 맞다. 고객에게는 ct_option에 박제된
// 제작+예비 수량을 "적용 N세트"로 표시하고, 내부 견적 건수는 보조 문구로만 남긴다.
function sp_custom_order_quantity_html($it_id, $ct_option, $ct_qty)
{
    if (!in_array((string) $it_id, sp_bom_it_ids(), true)) {
        return number_format((int) $ct_qty);
    }

    $set_qty = 0;
    $spare_qty = 0;
    if (preg_match('/세트\s*([0-9,]+)/u', (string) $ct_option, $set_match)) {
        $set_qty = (int) str_replace(',', '', $set_match[1]);
    }
    if (preg_match('/예비\s*([0-9,]+)/u', (string) $ct_option, $spare_match)) {
        $spare_qty = (int) str_replace(',', '', $spare_match[1]);
    }
    if ($set_qty <= 0) {
        return number_format((int) $ct_qty);
    }

    $applied_qty = $set_qty + max(0, $spare_qty);
    $detail = '제작 '.number_format($set_qty);
    if ($spare_qty > 0) $detail .= ' + 예비 '.number_format($spare_qty);
    $detail .= ' · 견적 '.number_format((int) $ct_qty).'건';

    return '<span class="sp-bom-order-qty" title="'.$detail.'">'
        .'<strong>적용 '.number_format($applied_qty).'세트</strong>'
        .'<small>'.$detail.'</small>'
        .'</span>';
}

// ⑥⑦⑧ 건별(ct_id) 렌더 대상 전체 = 거버 견적 ∪ 재능마켓 계약 ∪ 개발의뢰 마일스톤 ∪ 스마트 BOM ∪ SMT 의뢰 — 주문서(pc·mobile
//    orderform.sub.php)의 "일반 상품 = it_id 집계 / 커스텀 행 = 건별(ct_id)" 이원
//    렌더에서 '커스텀 행 전체'를 가리키는 IN 문자열. 일반 루프의 제외 조건과 건별
//    루프의 포함 조건이 반드시 이 같은 union 을 써야 이중 렌더/누락이 없다.
function sp_custom_row_it_ids_in()
{
    return implode(',', array_map(function ($x) {
        return "'" . sql_real_escape_string($x) . "'";
    }, array_merge(sp_quote_it_ids(), sp_market_it_ids(), sp_develop_it_ids(), sp_bom_it_ids(), sp_bom_extra_it_ids(), sp_smt_it_ids())));
}

// 주문 헤더 od_cart_count 용 집계식. 영카트 기본 COUNT(DISTINCT it_id)는 같은 템플릿
// 상품을 공유하는 PCB·BOM·마켓 행 여러 개를 1건으로 접는다. 주문서 렌더 단위와 똑같이
// 일반 상품은 it_id별 1건, 커스텀 스냅샷은 실제 ct_id 행마다 1건으로 센다.
// 호출부가 select 목록에 그대로 넣는 고정 SQL 조각이라 외부 입력은 받지 않는다.
function sp_order_cart_count_sql()
{
    $in = sp_custom_row_it_ids_in();

    return "COUNT(DISTINCT IF(it_id NOT IN ($in), it_id, NULL))"
        ." + SUM(IF(it_id IN ($in), 1, 0))";
}

// 기존 주문 표시용 실시간 보정. 이미 od_cart_count=1로 저장된 다건 커스텀 주문도 DB
// 일괄 UPDATE 없이 고객 주문목록에서 정확히 보이게 한다. 주문당 카트 행은 소수이고
// 목록 페이지 범위에서만 호출된다.
function sp_order_cart_count($od_id)
{
    global $g5;

    $od_id = sql_real_escape_string(trim((string) $od_id));
    if ($od_id === '') return 0;

    $count_sql = sp_order_cart_count_sql();
    $row = sql_fetch(" select ($count_sql) as cnt
                         from {$g5['g5_shop_cart_table']}
                        where od_id = '$od_id' ");

    return $row ? (int) $row['cnt'] : 0;
}

// ④ 견적 행 거버 썸네일 서명 URL — sp-node lib/thumb-url.ts signedThumbUrl() 의 PHP 미러.
//    시크릿(SPCB_JWT_SECRET = node JWT_SECRET) 공유라 서명을 PHP 가 직접 발급하고,
//    바이트 서빙은 node(/api/pcb-thumbs)가 전담한다(파일서버·pathToken 경계 불변).
//    주문서(pc·mobile orderform.sub.php) 견적 행이 견적관리·장바구니와 같은 그림을
//    첫 페인트부터 서버 렌더로 보이게 한다(클라 img.src 교체 없이).
//    폴백(썸네일 없음·시크릿 미배치)은 '' 반환 → 호출부가 템플릿 상품 이미지로 대체.
function sp_quote_thumb_url($ct_id)
{
    $ct_id = (int) $ct_id;
    if ($ct_id <= 0) return '';

    // ct_id → sp_order_spec → sp_file(thumbnail). node /cart-items 와 동일하게
    // id 오름차순 첫 건(= 같은 그림)을 고른다. sp_* 는 g5 와 동거 DB.
    // ⚠ sp_order_spec 은 prisma @map 없음 → 실물 컬럼이 camelCase `ctId`
    //    (sp_file 만 snake_case ref_type/ref_id/file_type). snake_case 로 되돌리지 말 것.
    $row = sql_fetch(" select f.id
                         from sp_order_spec s
                         join sp_file f
                           on f.ref_type  = 'sp_order_spec'
                          and f.ref_id    = s.id
                          and f.file_type = 'thumbnail'
                        where s.`ctId` = '$ct_id'
                        order by f.id asc
                        limit 1 ");
    if (empty($row['id'])) return '';

    // secret.php 는 gitignore 대상 — 미배치 환경에서 require 가 Fatal(주문서 전체 다운)
    // 나지 않게 존재 확인 후에만 로드해 폴백이 실제로 작동하도록 한다.
    if (!defined('SPCB_JWT_SECRET')) {
        $jwt_lib     = G5_PATH . '/spcb/lib/jwt.php';
        $secret_file = G5_PATH . '/spcb/lib/secret.php';
        if (!is_file($jwt_lib) || !is_file($secret_file)) return '';
        require_once $jwt_lib; // SPCB_JWT_SECRET + spcb_base64url_encode()
    }
    if (!defined('SPCB_JWT_SECRET') || !function_exists('spcb_base64url_encode')) return '';

    $file_id = (string) $row['id'];
    $exp = time() + 15 * 60; // node THUMB_TTL_SECONDS 와 동일
    $sig = spcb_base64url_encode(
        hash_hmac('sha256', "thumb:{$file_id}:{$exp}", SPCB_JWT_SECRET, true)
    );
    return "/api/pcb-thumbs/{$file_id}?exp={$exp}&sig={$sig}";
}

// ⑤ 헤더 유틸 뱃지 카운트 — 테마 inc/header.php 의 장바구니·견적관리 아이콘 뱃지.
//
// 장바구니: 코어 get_boxcart_datas_count() 는 전 행을 it_id 로 묶어, 같은 템플릿
//   it_id 를 공유하는 견적 여러 건을 1 로 접는다(테마 cart.php 는 견적을 ct_id
//   건별 카드로 렌더) → 뱃지가 실제 카트 건수보다 적게 나온다. 여기서 일반 상품은
//   distinct it_id, 견적 템플릿 행은 ct_id 건별로 세어 cart.php 표시 건수와 일치시킨다.
function sp_cart_badge_count()
{
    global $g5;

    $cart_id = get_session('ss_cart_id');
    if (!$cart_id) return 0;
    $cart_id = sql_real_escape_string($cart_id);
    $in = sp_quote_it_ids_in();

    // 일반 상품 = distinct it_id(코어·cart.php 집계와 동일) + 견적 템플릿 = 건별(ct_id)
    $row = sql_fetch(" select
                (select count(distinct it_id) from {$g5['g5_shop_cart_table']}
                  where od_id = '$cart_id' and it_id not in ($in)) +
                (select count(*) from {$g5['g5_shop_cart_table']}
                  where od_id = '$cart_id' and it_id in ($in)) as cnt ");

    return $row ? (int) $row['cnt'] : 0;
}

// ⑤ 견적관리 뱃지 — 순수 견적(장바구니 미담김·미주문·미삭제) 건수.
//   GET /api/pcb-projects?status=active 의 visible(ctId IS NULL) 필터와 동일 결과.
//   sp_order_spec 은 prisma @map 없음 → 실물 컬럼 camelCase(`mbId`·`ctId`·status),
//   sp_* 는 g5 동거 DB. 헤더는 전 페이지에서 렌더되므로, sp-node 미배치(테이블
//   부재) 환경에서도 사이트가 죽지 않게 sql_fetch 2번째 인자 false 로 비치명 처리.
function sp_quote_badge_count()
{
    global $member;

    $mb_id = isset($member['mb_id']) ? trim($member['mb_id']) : '';
    if ($mb_id === '') return 0;
    $mb_id = sql_real_escape_string($mb_id);

    $row = sql_fetch(" select count(*) as cnt
                         from sp_order_spec
                        where `mbId` = '$mb_id'
                          and status = 'active'
                          and `ctId` is null ", false);

    return $row ? (int) $row['cnt'] : 0;
}

// ① 주문서용 옵션 나열 — 선택행(ct_select=1)만. lib/shop.lib.php print_item_options 복제+필터.
function sp_print_item_options_selected($it_id, $cart_id)
{
    global $g5;

    $sql = " select ct_option, ct_qty, io_price
                from {$g5['g5_shop_cart_table']}
                where it_id = '$it_id'
                  and od_id = '$cart_id'
                  and ct_select = '1'
                order by io_type asc, ct_id asc ";
    $result = sql_query($sql);

    $str = '';
    for($i=0; $row=sql_fetch_array($result); $i++) {
        if($i == 0)
            $str .= '<ul>'.PHP_EOL;
        $price_plus = '';
        if($row['io_price'] >= 0)
            $price_plus = '+';
        $str .= '<li>'.get_text($row['ct_option']).' '.$row['ct_qty'].'개 ('.$price_plus.display_price($row['io_price']).')</li>'.PHP_EOL;
    }

    if($i > 0)
        $str .= '</ul>';

    return $str;
}

// ② 혼합 카트 주문 보정 — orderform 진입 시 쿠키의 미체크 견적 ct_id 선택 해제(1회용).
function sp_cart_deselect_from_cookie()
{
    global $g5;

    if (!isset($_COOKIE['sp_cart_deselect'])) return;
    if (!isset($_SERVER['SCRIPT_NAME']) || basename($_SERVER['SCRIPT_NAME']) !== 'orderform.php') return;
    if (!empty($_REQUEST['sw_direct'])) return; // 바로구매 카트(ss_cart_direct)엔 견적 행이 없다

    $raw = (string) $_COOKIE['sp_cart_deselect'];
    setcookie('sp_cart_deselect', '', time() - 3600, '/'); // 적용 여부와 무관하게 즉시 만료

    $od_id = get_session('ss_cart_id');
    if (!$od_id || $raw === '') return;

    // 값 형식: ct_id 를 '-' 로 이은 목록 (테마 cart.php setDeselectCookie)
    $ct_ids = array();
    foreach (explode('-', $raw) as $tok) {
        if (preg_match('/^\d+$/', $tok)) $ct_ids[] = (int) $tok;
    }
    if (!count($ct_ids)) return;

    // 세션 카트 소유 행에 한정 — 쿠키를 위조해도 제 카트의 선택만 풀 수 있다
    $od_id = preg_replace('/[^a-z0-9_\-]/i', '', $od_id);
    sql_query(" update {$g5['g5_shop_cart_table']}
                   set ct_select = '0',
                       ct_select_time = '0000-00-00 00:00:00'
                 where od_id = '$od_id'
                   and ct_id in (".implode(',', $ct_ids).") ");
}
sp_cart_deselect_from_cookie();
