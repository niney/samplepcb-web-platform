<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 비밀번호 찾기의 결과 안내 — extend/sp_password_lost.extend.php 가 부른다. $title · $lines · $retry 를 받는다.
include_once(G5_THEME_PATH.'/head.php');
add_stylesheet('<link rel="stylesheet" href="'.G5_THEME_URL.'/skin/member/basic/style.css?ver='.G5_CSS_VER.'">', 0);
?>
<div class="sp-pw sp-pw--page">
    <div class="pw_card">
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 8H32C34.2 8 36 9.8 36 12V28C36 30.2 34.2 32 32 32H8C5.8 32 4 30.2 4 28V12C4 9.8 5.8 8 8 8ZM5 11L20 22L35 11"/></svg>
        <h1><?php echo get_text($title); ?></h1>
        <p><?php echo implode('<br>', array_map('get_text', $lines)); ?></p>
        <a class="pw_go" href="<?php echo G5_BBS_URL.($retry ? '/password_lost.php' : '/login.php'); ?>"><?php echo $retry ? '다시 요청하기' : '로그인하기'; ?></a>
        <p class="pw_links"><a href="<?php echo G5_BBS_URL.($retry ? '/login.php' : '/password_lost.php'); ?>"><?php echo $retry ? '로그인' : '메일이 오지 않으면 다시 요청하기'; ?></a></p>
    </div>
</div>
<?php
include_once(G5_THEME_PATH.'/tail.php');
