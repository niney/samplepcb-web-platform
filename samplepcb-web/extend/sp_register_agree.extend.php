<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

/*
 * 회원가입 약관동의의 「만 14세 이상」 확인을 서버에서도 본다.
 *
 * 코어(bbs/register_form.php)는 agree · agree2 만 검사한다. 만 14세 미만은 법정대리인 동의가 있어야 개인정보를 받을 수 있는데 그 절차가
 * 없으므로, 확인하지 않은 요청은 정보 입력 화면으로 넘기지 않는다. 화면은 theme/sp-lite/skin/member/basic/register_agree.inc.php.
 */
add_event('register_form_before', 'sp_register_require_age', G5_HOOK_DEFAULT_PRIORITY, 0);

function sp_register_require_age()
{
    global $w, $is_member;

    if ($w != '' || $is_member) return; // 회원정보 수정
    if (empty($_POST['agree']) || empty($_POST['agree2'])) return; // 코어가 제 문구로 돌려보낸다
    if (empty($_POST['agree_age'])) alert('만 14세 이상만 회원가입 하실 수 있습니다.', G5_BBS_URL.'/register.php');
}
