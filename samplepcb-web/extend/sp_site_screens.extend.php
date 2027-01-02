<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

// 「사용 안 함」으로 둔 게시판과 기본 화면, 그리고 없는 주소를 404 안내로 막는다.
// 무엇을 끌지는 여기가 아니라 관리자 > 통합 > 게시판 관리(/app/admin/boards)에서 정한다.
//   sp_config 의 줄: site.off.board.{bo_table} · site.off.screen.{화면 열쇠} — 줄이 있으면 꺼진 것(쓰는 쪽 apps/api/src/lib/site-screens.ts)
// 최고관리자에게는 그대로 열고 화면 아래에 알린다. 글과 설정은 건드리지 않는다.

// 화면 열쇠 → 그 화면의 PHP 파일. 열쇠는 packages/api-contract/src/schemas/boards.ts 의 SITE_SCREEN_KEYS 와 같아야 한다(시험이 대조한다).
// 화면만 막는다 — 장바구니 · 주문 · 결제와 결제사가 부르는 주소는 넣지 않는다.
function sp_site_screen_scripts()
{
    return array(
        'board-group'  => array('bbs/group.php'),
        'new-posts'    => array('bbs/new.php'),
        'search'       => array('bbs/search.php'),
        'faq'          => array('bbs/faq.php'),
        'company-page' => array('bbs/content.php?co_id=company'), // 내용 화면은 한 파일이 여러 글을 보여 준다 — 약관 · 개인정보처리방침은 막지 않는다
        'memo'         => array('bbs/memo.php', 'bbs/memo_view.php', 'bbs/memo_form.php', 'bbs/memo_form_update.php', 'bbs/memo_delete.php'),
        'scrap'        => array('bbs/scrap.php', 'bbs/scrap_popin.php', 'bbs/scrap_popin_update.php', 'bbs/scrap_delete.php'),
        'member-mail'  => array('bbs/profile.php', 'bbs/formmail.php', 'bbs/formmail_send.php'),
        'shop-home'    => array('shop/index.php'),
        'shop-list'    => array('shop/list.php', 'shop/listtype.php', 'shop/ajax.list.php'),
        'shop-search'  => array('shop/search.php'),
        'shop-item'    => array('shop/item.php', 'shop/iteminfo.php', 'shop/largeimage.php', 'shop/itemrecommend.php', 'shop/itemrecommendmail.php', 'shop/itemstocksms.php', 'shop/itemstocksmsupdate.php'),
        'shop-qa'      => array('shop/itemqalist.php', 'shop/itemqa.php', 'shop/itemqaform.php', 'shop/itemqaformupdate.php'),
        'shop-review'  => array('shop/itemuselist.php', 'shop/itemuse.php', 'shop/itemuseform.php', 'shop/itemuseformupdate.php'),
        'personal-pay' => array('shop/personalpay.php', 'shop/personalpayform.php'),
        'coupon-zone'  => array('shop/couponzone.php', 'shop/ajax.coupondownload.php'),
        'shop-event'   => array('shop/event.php'),
        'wishlist'     => array('shop/wishlist.php', 'shop/wishupdate.php'),
    );
}

// 고객센터에 묶은 게시판과 탭 이름(스킨 theme/sp-lite/skin/board/customer 가 쓴다)
function sp_customer_boards()
{
    return array('notice' => '공지사항', 'qa' => 'Q&amp;A', 'review' => '사용 후기', 'data' => '자료실', 'faq' => 'FAQ');
}

// $kind 는 board 또는 screen
function sp_site_is_off($kind, $name)
{
    static $off = null;
    if ($off === null) {
        $off = array();
        $result = sql_query(" select `key` from sp_config where `key` like 'site.off.%' ", false);
        while ($result && $row = sql_fetch_array($result)) $off[$row['key']] = true;
    }
    return isset($off['site.off.'.$kind.'.'.$name]);
}

// 이 사람에게 보여 주지 않아야 하는가 — 링크와 탭을 뺄 때 쓴다.
function sp_site_hidden($kind, $name)
{
    global $is_admin;
    return $is_admin !== 'super' && sp_site_is_off($kind, $name);
}

function sp_site_screens_guard()
{
    global $board, $is_admin, $wr_id;

    $script = ltrim(preg_replace('#/+#', '/', str_replace('\\', '/', (string) $_SERVER['SCRIPT_NAME'])), '/');
    // 없는 주소는 웹서버가 index.php 로 넘긴다(nginx try_files). 첫 화면을 보여 주지 않고 없다고 답한다.
    $path = (string) parse_url(preg_replace('#^/+#', '/', (string) $_SERVER['REQUEST_URI']), PHP_URL_PATH);
    if ($script === 'index.php' && $path !== '/' && $path !== '/index.php') sp_not_found();

    $screen = '';
    if ($script === 'bbs/content.php' && isset($_GET['co_id']) && is_string($_GET['co_id'])) $script .= '?co_id='.strtolower(preg_replace('/[^a-z0-9_]/i', '', $_GET['co_id']));
    if (strpos($script, 'bbs/') === 0 && !empty($board['bo_table']) && !in_array($script, array('bbs/login.php', 'bbs/login_check.php', 'bbs/logout.php'), true)) {
        // 주소에 적힌 이름이 아니라 DB 의 이름으로 본다 — MySQL 은 대소문자를 가리지 않는다.
        $off = sp_site_is_off('board', $board['bo_table']);
    } else {
        foreach (sp_site_screen_scripts() as $key => $scripts) if (in_array($script, $scripts, true)) $screen = $key;
        $off = $screen !== '' && sp_site_is_off('screen', $screen);
    }
    if (!$off) return;

    if ($is_admin === 'super') {
        add_event('tail_sub', 'sp_site_screens_notice');
        return;
    }
    // 결제 · 장바구니의 안내가 쇼핑몰 첫 화면으로 보내는 곳이 많아 막지 않고 사이트 첫 화면으로 넘긴다.
    if ($screen === 'shop-home') goto_url(G5_URL.'/');
    // 주문 메일의 상품 이름이 상품 상세로 간다 — 산 것을 볼 수 있는 주문내역으로 넘긴다(비회원은 로그인 · 주문번호 조회 화면).
    if ($script === 'shop/item.php') goto_url(G5_SHOP_URL.'/orderinquiry.php');
    // 상단 메뉴 「고객센터」는 공지사항으로 간다 — 그 게시판을 꺼도 남은 탭은 열리게 한다.
    if ($script === 'bbs/board.php' && !$wr_id && isset(sp_customer_boards()[$board['bo_table']])) {
        foreach (sp_customer_boards() as $name => $label) if (!sp_site_is_off('board', $name)) goto_url(get_pretty_url($name));
    }
    sp_not_found();
}
add_event('common_header', 'sp_site_screens_guard');

function sp_site_screens_notice()
{
    echo '<p style="position:fixed;left:16px;bottom:16px;z-index:1000;margin:0;padding:10px 16px;border-radius:8px;background:#202a37;color:#fff;font-size:14px;line-height:20px">「사용 안 함」 화면입니다. 관리자에게만 보입니다.</p>';
}

// 「페이지를 찾을 수 없습니다」를 보여 주고 끝낸다. 검색 엔진이 주소를 거두도록 404 로 답한다.
function sp_not_found()
{
    extract($GLOBALS, EXTR_SKIP | EXTR_REFS); // 머리글 · 바닥글은 전역 변수를 쓴다
    http_response_code(404);
    include(G5_THEME_PATH.'/inc/not_found.php');
    exit;
}
