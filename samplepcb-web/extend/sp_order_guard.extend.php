<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

if (!defined('G5_USE_SHOP') || !G5_USE_SHOP) return;

/*
 * 주문 지킴이 (docs/SMARTSMT_INTEGRATION.md §29.10 · §29.11) — 모든 상품의 주문에 적용된다.
 *
 * 영카트는 "이번에 주문할 줄"을 카트 줄의 표시(ct_select)로만 기억한다. 표시는 장바구니마다 한 벌이라, 주문서를 연 뒤에 다른 창에서 다른
 * 견적을 고르거나 견적이 바뀌면 먼저 연 주문서가 주문하는 것도 따라 바뀐다. 코어는 낼 때 금액만 견주므로, 금액이 같은 다른 견적이면
 * 화면에 보인 것과 다른 것이 주문된다. 또 금액을 검사한 뒤 결제 승인(PG) · 주문 저장을 거쳐 마지막에 줄을 주문으로 옮기는데, 그 사이에
 * 카트가 바뀌면 금액과 품목이 어긋난 주문이 생긴다(옮긴 줄이 0줄이어도 오류로 보지 않는다).
 * 코어를 고치지 않고 세 가지를 한다.
 *
 * ① 주문서에 보인 품목과 견준다 — 주문서를 그릴 때 그 품목의 지문(줄 번호 · 상품 · 견적 번호 · 금액 · 수량)을 숨은 칸으로 싣고, 낼 때
 *    지금 고른 줄과 다르면 아무것도 하기 전에 멈춘다.
 * ② 처리하는 동안 그 장바구니를 맡는다 — DB 이름 잠금 `sp-order:{장바구니 번호}`. sp-node 는 그 장바구니의 줄을 바꿀 때 같은 이름을
 *    잡으므로 서로 겹치지 않는다(apps/api/src/lib/g5-db.ts holdCarts — 이름 규칙을 함께 고칠 것). 줄을 옮기면 놓고, 그 전에 끝나거나
 *    PHP 가 죽어도 DB 연결과 함께 풀린다.
 *    결제창이 열려 있는 동안은 맡지 않는다 — 그때는 인증만 하고, 승인은 이 요청이 ① 과 금액을 검사한 뒤에 한다.
 * ③ 줄을 주문으로 옮긴 직후, 옮겨진 줄이 처리를 시작할 때 고른 그 줄인지(지문)와 합계가 주문 금액과 같은지 본다. 다르면 결제를
 *    취소하고 주문을 접는다 — 코어의 "포인트 잔액 부족" 처리와 같은 차례다(PG 취소 → 카트 되돌리기 → 주문 삭제). 코어의 훅
 *    sql_query_after 로 그 문장을 알아본다: 그누보드를 올린 뒤에는 e2e smt-checkout 으로 여전히 걸리는지 확인할 것.
 */

// 장바구니 번호 — 코어의 $tmp_cart_id 와 같은 규칙($direct = 바로구매). 숫자가 아니면 빈 문자열.
function sp_order_guard_cart_id($direct)
{
    $cart_id = (string) get_session($direct ? 'ss_cart_direct' : 'ss_cart_id');
    return preg_match('/^\d{1,20}$/', $cart_id) ? $cart_id : '';
}

// 그 장바구니에서 고른 줄($selected) 또는 그 주문의 줄 — 지문 · 건수 · 합계(코어가 주문 금액을 내는 식). 읽지 못하면 null.
function sp_order_guard_items($od_id, $selected)
{
    global $g5;

    $result = sql_query(" select ct_id, it_id, io_id, io_type, ct_price, io_price, ct_qty from {$g5['g5_shop_cart_table']}
                           where od_id = '{$od_id}' ".($selected ? "and ct_select = '1'" : '')." order by ct_id ", false);
    if (!$result) return null;

    $lines = array();
    $price = 0;
    while ($row = sql_fetch_array($result)) {
        $lines[] = implode('|', $row);
        $price += (((int) $row['io_type'] === 1 ? 0 : (int) $row['ct_price']) + (int) $row['io_price']) * (int) $row['ct_qty'];
    }
    return array('sign' => sha1(implode("\n", $lines)), 'count' => count($lines), 'price' => $price);
}

// ── ① 주문서(orderform.php) ─────────────────────────────────────────────────────────

// 그리기 전과 다 그린 뒤에 한 번씩 읽는다 — 그리는 사이에 바뀌었으면 화면에 보인 것이 어느 쪽인지 모르므로 낼 때 걸리게 한다.
function sp_order_guard_form_open()
{
    global $sp_order_guard_shown;
    $cart_id = sp_order_guard_cart_id(!empty($_REQUEST['sw_direct']));
    $sp_order_guard_shown = $cart_id === '' ? null : sp_order_guard_items($cart_id, true);
}

function sp_order_guard_form_close()
{
    global $sp_order_guard_shown;
    $cart_id = sp_order_guard_cart_id(get_session('ss_direct'));
    $now = $cart_id === '' ? null : sp_order_guard_items($cart_id, true);
    if (!isset($sp_order_guard_shown) || $now === null) return; // 읽지 못했으면 싣지 않는다 — 낼 때 ③ 만 본다
    echo '<input type="hidden" name="sp_order_items" form="forderform" value="'
        .($now['sign'] === $sp_order_guard_shown['sign'] ? $now['sign'] : 'changed').'">';
}

// ── ② 주문 처리 시작 ────────────────────────────────────────────────────────────────

function sp_order_guard_start()
{
    global $sp_order_guard_picked;

    $cart_id = sp_order_guard_cart_id(get_session('ss_direct'));
    if ($cart_id === '') return;

    // sp-node 가 맡고 있으면(0.1초 안쪽) 끝나기를 기다린다. 그래도 못 맡으면 그대로 진행한다 — 그사이 줄이 바뀌면 ③ 이 접는다.
    $lock = sql_fetch(" select get_lock('sp-order:{$cart_id}', 10) as held ", false);
    if (empty($lock['held'])) error_log('[sp_order_guard] 장바구니를 맡지 못했습니다: '.$cart_id);

    $sp_order_guard_picked = sp_order_guard_items($cart_id, true);
    $shown = isset($_POST['sp_order_items']) && is_string($_POST['sp_order_items']) ? $_POST['sp_order_items'] : '';
    // 견줄 수 없다 — 지문 없이 온 요청(이 검사가 생기기 전에 연 주문서 · 결제창에서 돌아온 것) · 읽지 못함 · 고른 것이 없음(코어가 "장바구니가
    // 비어 있습니다"로 알린다).
    if ($shown === '' || $sp_order_guard_picked === null || $sp_order_guard_picked['count'] === 0) return;
    if ($shown === $sp_order_guard_picked['sign']) return;

    if (function_exists('add_order_post_log')) {
        add_order_post_log('주문서에 보인 품목과 지금 고른 품목이 달라 주문하지 않음 — 지금 고른 것은 '
            .number_format($sp_order_guard_picked['count']).'건 '.number_format($sp_order_guard_picked['price']).'원.');
    }
    alert(
        '주문서를 연 뒤 주문할 상품이 바뀌어 주문하지 않았습니다.'
            .'\\n\\n다른 창에서 다른 견적을 주문하려고 하셨거나 견적이 바뀐 경우입니다. 장바구니에서 확인한 뒤 다시 주문해 주세요.',
        G5_SHOP_URL.'/cart.php'
    );
}

// ── ③ 줄을 주문으로 옮긴 직후 ───────────────────────────────────────────────────────

function sp_order_guard_after_query($result, $sql)
{
    global $g5, $od_id, $tmp_cart_id, $sp_order_guard_picked;
    static $checked = false;

    if ($checked || !$result) return; // 문장이 실패한 경우는 코어가 처리한다
    $table = preg_quote($g5['g5_shop_cart_table'], '/');
    if (!preg_match("/^update\s+`?{$table}`?\s+set\s+od_id\s*=\s*'(\d+)'.*\swhere\s+od_id\s*=\s*'(\d+)'\s+and\s+ct_select\s*=\s*'1'\s*$/is", $sql, $found)) return;
    if ($found[1] !== (string) $od_id || $found[2] !== (string) $tmp_cart_id) return;
    $checked = true;

    $order = sql_fetch(" select od_cart_price from {$g5['g5_shop_order_table']} where od_id = '{$found[1]}' ", false);
    $moved = sp_order_guard_items($found[1], false);
    if ($moved === null || !isset($order['od_cart_price'])) {
        // 읽지 못했으면 판정하지 않는다 — 멀쩡한 주문을 접는 쪽이 더 나쁘다. 기록은 남긴다.
        sp_order_guard_record('주문 '.$found[1].' 의 품목을 확인하지 못했습니다 — 품목과 금액을 직접 확인해 주세요.');
    } else {
        $changed = isset($sp_order_guard_picked) && $sp_order_guard_picked['sign'] !== $moved['sign'];
        // 주문 금액 칸은 int 라 그보다 큰 금액은 최댓값으로 저장된다.
        if ($moved['count'] === 0 || $changed || min($moved['price'], 2147483647) !== (int) $order['od_cart_price']) {
            sp_order_guard_cancel(sprintf(
                '주문 %s 을 접음 — 처리하는 사이 장바구니가 바뀌었습니다. 주문 금액 %s원, 품목 합계 %s원(%s건).',
                $found[1], number_format((int) $order['od_cart_price']), number_format($moved['price']), number_format($moved['count'])
            ));
        }
    }

    // 줄을 옮겼다 — 뒤이은 메일 · 문자 때문에 기다리지 않게 바로 놓는다.
    sql_query(" do release_lock('sp-order:{$found[2]}') ", false);
}

// 담당자가 볼 기록 — 서버 오류 로그와 영카트의 주문 요청 기록.
function sp_order_guard_record($what)
{
    error_log('[sp_order_guard] '.$what);
    if (function_exists('add_order_post_log')) add_order_post_log($what);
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

    // 카트 되돌리기와 주문 삭제는 함께 되거나 함께 안 된다 — 하나만 되면 품목이 없는 주문이나, 없는 주문을 가리키는 품목이 남는다.
    $undone = sql_query(' start transaction ', false)
        && sql_query(" update {$g5['g5_shop_cart_table']} set od_id = '{$tmp_cart_id}', ct_status = '쇼핑' where od_id = '{$od_id}' ", false)
        && sql_query(" delete from {$g5['g5_shop_order_table']} where od_id = '{$od_id}' ", false)
        && sql_query(' commit ', false);
    if (!$undone) {
        sql_query(' rollback ', false);
        $why .= ' 되돌리지 못했습니다 — 이 주문이 남아 있으니 직접 확인해 주세요.';
    }
    sp_order_guard_record($why);

    if ($paid || !$undone) {
        // 관리자에게 — PG 상점관리자에서 취소됐는지, 남은 주문이 있는지 확인하게(코어의 주문 오류 알림 메일, 오류 내용 칸에 까닭을 싣는다).
        $error = 'status';
        $sql = $why.($paid ? ' 거래번호 '.$tno : '');
        include G5_SHOP_PATH.'/ordererrormail.php';
    }

    if (!$undone) {
        alert('주문을 저장하는 중 문제가 생겼습니다.\\n\\n다시 주문하지 마시고, 주문내역을 확인한 뒤 고객센터로 문의해 주세요.', G5_SHOP_URL.'/orderinquiry.php');
    }
    alert(
        '주문하시는 사이 장바구니가 바뀌어 주문을 마치지 못했습니다.'.($paid ? ' 결제하신 금액은 자동으로 취소됩니다.' : '')
            .'\\n\\n장바구니를 확인한 뒤 다시 주문해 주세요.',
        G5_SHOP_URL.'/cart.php'
    );
}

// ── 거는 자리 ───────────────────────────────────────────────────────────────────────
// common_header 는 extend 를 모두 읽은 뒤, 화면이 시작되기 전이다 — 고른 줄을 바로잡는 sp_quote_cart.extend.php 보다 나중이어야 한다.

$sp_order_guard_script = isset($_SERVER['SCRIPT_NAME']) ? basename($_SERVER['SCRIPT_NAME']) : '';
if ($sp_order_guard_script === 'orderform.php') {
    add_event('common_header', 'sp_order_guard_form_open');
    add_event('tail_sub', 'sp_order_guard_form_close');
} else if (in_array($sp_order_guard_script, array(
    'orderformupdate.php',
    // 결제창에서 돌아와 orderformupdate.php 를 include 하는 것들
    'inistdpay_return.php', 'pay_approval.php',        // 이니시스 PC · 모바일
    'inicis_kk_return.php', 'mobile_pay_approval.php', // 카카오페이 PC · 모바일
    'return_url_result.php',                           // 나이스페이 모바일
), true)) {
    add_event('common_header', 'sp_order_guard_start');
    add_event('sql_query_after', 'sp_order_guard_after_query', G5_HOOK_DEFAULT_PRIORITY, 2);
}
unset($sp_order_guard_script);
