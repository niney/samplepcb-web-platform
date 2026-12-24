<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

if (!defined('G5_USE_SHOP') || !G5_USE_SHOP) return;

/*
 * 주문 처리 지킴이 (docs/SMARTSMT_INTEGRATION.md §29.10)
 *
 * 영카트의 주문 처리(orderformupdate.php)는 장바구니 금액을 검사한 뒤 결제 승인(PG) · 주문 저장을 거쳐 마지막에 카트 줄을 주문으로
 * 옮긴다. 그 사이에(무통장 0.1초, 카드 승인은 몇 초) 카트가 바뀌면 금액과 품목이 어긋난 주문이 생긴다 — 담당자가 확정을 풀어 줄이
 * 빠지거나, 고객이 다른 탭에서 다른 견적을 담는 경우다. 코어는 옮긴 줄이 0줄이어도 오류로 보지 않는다.
 * 코어를 고치지 않고 두 가지를 한다.
 *
 * ① 처리하는 동안 그 장바구니를 맡는다 — DB 이름 잠금 `sp-order:{장바구니 번호}`. sp-node 는 그 장바구니의 줄을 바꿀 때 같은 이름을
 *    잡으므로 서로 겹치지 않는다(apps/api/src/lib/g5-db.ts holdCart — 이름 규칙을 함께 고칠 것). 줄을 옮기면 놓고, 그 전에 끝나거나
 *    PHP 가 죽어도 DB 연결과 함께 풀린다.
 *    결제창이 열려 있는 동안은 맡지 않는다 — 그때는 인증만 하고, 승인은 이 요청이 금액을 검사한 뒤에 한다. 그사이 카트가 바뀌었으면
 *    코어가 승인 전에 멈춘다.
 * ② 카트 줄을 주문으로 옮긴 직후, 옮겨진 품목의 합계가 주문 금액과 같은지 본다. 다르면 결제를 취소하고 주문을 접는다 — 코어의
 *    "포인트 잔액 부족" 처리와 같은 차례다(PG 취소 → 카트 되돌리기 → 주문 삭제). 코어의 훅 sql_query_after 로 그 문장을 알아본다:
 *    그누보드를 올린 뒤에는 e2e smt-checkout 으로 여전히 걸리는지 확인할 것.
 */

// 주문을 처리하는 스크립트 — orderformupdate.php(PC · 모바일)와, 결제창에서 돌아와 그것을 include 하는 것들.
function sp_order_guard_is_processing()
{
    $scripts = array(
        'orderformupdate.php',
        'inistdpay_return.php', 'pay_approval.php',        // 이니시스 PC · 모바일
        'inicis_kk_return.php', 'mobile_pay_approval.php', // 카카오페이 PC · 모바일
        'return_url_result.php',                           // 나이스페이 모바일
    );
    return isset($_SERVER['SCRIPT_NAME']) && in_array(basename($_SERVER['SCRIPT_NAME']), $scripts, true);
}

// 이 요청이 주문할 장바구니 번호 — 코어의 $tmp_cart_id 와 같은 규칙. 숫자가 아니면 빈 문자열.
function sp_order_guard_cart_id()
{
    $cart_id = (string) (get_session('ss_direct') ? get_session('ss_cart_direct') : get_session('ss_cart_id'));
    return preg_match('/^\d{1,20}$/', $cart_id) ? $cart_id : '';
}

// ② 의 판정 — 코어가 "카트 줄을 주문으로 옮기는 문장"을 막 끝냈을 때만 본다.
function sp_order_guard_after_query($result, $sql)
{
    global $g5, $od_id, $tmp_cart_id;
    static $checked = false;

    if ($checked || !$result) return; // 문장이 실패한 경우는 코어가 처리한다
    $table = preg_quote($g5['g5_shop_cart_table'], '/');
    if (!preg_match("/^update\s+`?{$table}`?\s+set\s+od_id\s*=\s*'(\d+)'.*\swhere\s+od_id\s*=\s*'(\d+)'\s+and\s+ct_select\s*=\s*'1'\s*$/is", $sql, $found)) return;
    if ($found[1] !== (string) $od_id || $found[2] !== (string) $tmp_cart_id) return;
    $checked = true;

    $order = sql_fetch(" select od_cart_price from {$g5['g5_shop_order_table']} where od_id = '{$found[1]}' ", false);
    // 코어가 주문 금액을 낸 식과 같다(orderformupdate.php 「주문금액이 상이함」).
    $moved = sql_fetch(" select count(*) as cnt, coalesce(sum(if(io_type = 1, io_price * ct_qty, (ct_price + io_price) * ct_qty)), 0) as price
                           from {$g5['g5_shop_cart_table']} where od_id = '{$found[1]}' ", false);
    // 읽지 못했으면 판정하지 않는다 — 멀쩡한 주문을 접는 쪽이 더 나쁘다. 주문 금액 칸은 int 라 그보다 큰 금액은 최댓값으로 저장된다.
    if (isset($order['od_cart_price'], $moved['cnt'], $moved['price'])
        && ((int) $moved['cnt'] === 0 || min((int) $moved['price'], 2147483647) !== (int) $order['od_cart_price'])) {
        sp_order_guard_cancel(sprintf(
            '주문 %s 을 접음 — 처리하는 사이 장바구니가 바뀌어 주문 금액 %s원과 품목 합계 %s원(%s건)이 다릅니다.',
            $found[1], number_format((int) $order['od_cart_price']), number_format((int) $moved['price']), number_format((int) $moved['cnt'])
        ));
    }

    // 줄을 옮겼다 — 뒤이은 메일 · 문자 때문에 기다리지 않게 바로 놓는다.
    sql_query(" do release_lock('sp-order:{$found[2]}') ", false);
}

// 주문을 접는다 — 돌아오지 않는다.
function sp_order_guard_cancel($why)
{
    // 코어의 취소 · 알림 파일은 전역에서 include 되는 것을 전제로 쓰여 있다(PG 모듈의 변수까지) — 같은 것이 보이게 전역을 모두 들인다.
    foreach (array_keys($GLOBALS) as $name) {
        if ($name[0] !== '_' && $name !== 'GLOBALS' && $name !== 'name' && $name !== 'why') global $$name;
    }

    // 이 요청에서 승인된 결제가 있을 때만 취소한다. $od_tno 는 코어가 승인 분기에서만 $tno 로 채운다 — 요청에 실려 온 tno 로는 취소하지 않는다.
    $paid = isset($tno, $od_tno) && is_scalar($tno) && (string) $tno !== '' && (string) $od_tno === (string) $tno;
    if ($paid) {
        $cancel_msg = '주문 처리 중 장바구니 변경';
        // 그누보드 5.6.31 의 cancel_pg.inc.php 는 이 상수를 정의하는 곳이 없어 취소하지 않고 끝난다(원본은 5.6.54 에서 고침).
        if (!defined('G5_IS_SHOP')) define('G5_IS_SHOP', true);
        include G5_SHOP_PATH.'/cancel_pg.inc.php';
    }

    sql_query(" update {$g5['g5_shop_cart_table']} set od_id = '{$tmp_cart_id}', ct_status = '쇼핑' where od_id = '{$od_id}' ", false);
    sql_query(" delete from {$g5['g5_shop_order_table']} where od_id = '{$od_id}' ", false);
    if (function_exists('add_order_post_log')) add_order_post_log($why);

    if ($paid) {
        // 관리자에게 — PG 상점관리자에서 취소됐는지 확인하게(코어의 주문 오류 알림 메일, 오류 내용 칸에 까닭을 싣는다).
        $error = 'status';
        $sql = $why.' 거래번호 '.$tno;
        include G5_SHOP_PATH.'/ordererrormail.php';
    }

    alert(
        '주문하시는 사이 장바구니가 바뀌어 주문을 마치지 못했습니다.'.($paid ? ' 결제하신 금액은 자동으로 취소됩니다.' : '')
            .'\\n\\n장바구니를 확인한 뒤 다시 주문해 주세요.',
        G5_SHOP_URL.'/cart.php'
    );
}

if (sp_order_guard_is_processing()) {
    $sp_order_guard_cart = sp_order_guard_cart_id();
    if ($sp_order_guard_cart !== '') {
        // ① sp-node 가 맡고 있으면(0.1초 안쪽) 끝나기를 기다린다. 그래도 못 맡으면 그대로 진행한다 — ② 가 남는다.
        $sp_order_guard_row = sql_fetch(" select get_lock('sp-order:{$sp_order_guard_cart}', 10) as held ", false);
        if (empty($sp_order_guard_row['held'])) error_log('[sp_order_guard] 장바구니를 맡지 못했습니다: '.$sp_order_guard_cart);
        unset($sp_order_guard_row);
    }
    unset($sp_order_guard_cart);
    add_event('sql_query_after', 'sp_order_guard_after_query', G5_HOOK_DEFAULT_PRIORITY, 2);
}
