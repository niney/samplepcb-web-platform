<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

// 비밀번호 찾기의 안내를 화면으로 보여 준다.
// 코어는 메일을 보낸 뒤 알림을 띄우고 창을 닫는다(alert_close). 팝업으로 열던 때의 방식이라 지금은 빈 화면이 남는다.
// 지난 링크를 눌렀을 때도 「Error」 글자만 나온다. 회원이 있는지 드러내지 않도록 문구는 코어가 정한 것을 그대로 쓴다.

function sp_password_lost_page($title, $lines, $retry)
{
    extract($GLOBALS, EXTR_SKIP | EXTR_REFS); // 머리글 · 바닥글은 전역 변수를 쓴다
    $g5['title'] = $title;
    include(G5_THEME_PATH.'/skin/member/basic/password_lost_result.inc.php');
    exit;
}

function sp_password_lost_alert($msg, $error = true)
{
    if (basename($_SERVER['SCRIPT_NAME']) !== 'password_lost2.php') return;
    $lines = array_filter(array_map('trim', explode("\n", str_replace(array('\\n', '<br>'), "\n", strip_tags((string) $msg, '<br>')))), 'strlen');
    $sent = strpos((string) $msg, '메일함') !== false;
    sp_password_lost_page($sent ? '메일함을 확인해 주세요' : '메일을 보내지 못했습니다', $lines, !$sent);
}
add_event('alert_close', 'sp_password_lost_alert', G5_HOOK_DEFAULT_PRIORITY, 2);

// 코어(password_lost_certify.php)와 같은 조건으로 먼저 본다 — 맞으면 그대로 넘겨 코어가 비밀번호를 바꾼다.
function sp_password_lost_link()
{
    global $g5;
    $no = isset($_GET['mb_no']) && is_string($_GET['mb_no']) ? preg_replace('#[^0-9]#', '', $_GET['mb_no']) : '0';
    $nonce = isset($_GET['mb_nonce']) && is_string($_GET['mb_nonce']) ? trim($_GET['mb_nonce']) : '';
    $mb = sql_fetch(" select mb_lost_certify from {$g5['member_table']} where mb_no = '{$no}' ");
    $certify = isset($mb['mb_lost_certify']) ? (string) $mb['mb_lost_certify'] : '';
    if (strlen($certify) >= 33 && $nonce === substr($certify, 0, 32)) return;
    sp_password_lost_page('쓸 수 없는 링크입니다', array('이미 쓴 링크이거나 그 뒤에 메일을 다시 받으셨습니다.', '가장 나중에 받은 메일의 링크를 누르거나 다시 요청해 주세요.'), true);
}
add_event('password_lost_certify_before', 'sp_password_lost_link');
