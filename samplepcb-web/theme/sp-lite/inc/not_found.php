<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 「페이지를 찾을 수 없습니다」 — extend/sp_site_screens.extend.php 의 sp_not_found() 가 부른다. 시안은 없다.
$g5['title'] = '페이지를 찾을 수 없습니다';
include_once(G5_THEME_PATH.'/head.php');
?>
<style>
#wrapper:has(.sp-nf) { max-width: none; padding: 0; }
#wrapper:has(.sp-nf) #container_title { display: none; }
.sp-nf { display: flex; flex-direction: column; align-items: center; justify-content: center; box-sizing: border-box; min-height: 560px; padding: 80px 20px; text-align: center; color: #141e34; }
.sp-nf b { font-size: 88px; font-weight: 700; line-height: 1; letter-spacing: -2px; color: #1e64fd; }
.sp-nf h1 { margin: 24px 0 0; font-size: 30px; font-weight: 600; line-height: 42px; }
.sp-nf p { margin: 10px 0 0; font-size: 16px; line-height: 26px; color: #666; word-break: keep-all; }
.sp-nf div { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 32px; }
.sp-nf a { display: flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 150px; height: 50px; padding: 0 24px; border: 1px solid #1e64fd; border-radius: 10px; background: #1e64fd; font-size: 16px; font-weight: 600; color: #fff; text-decoration: none; }
.sp-nf a:hover { background: #1552da; }
.sp-nf a + a { border-color: #d5dae1; background: #fff; font-weight: 500; color: #141e34; }
.sp-nf a + a:hover { background: #f5f7fa; }
.sp-nf a:focus-visible { outline: 2px solid #1e64fd; outline-offset: 3px; }
@media (max-width: 767px) { .sp-nf { min-height: 440px; padding: 56px 20px; } .sp-nf b { font-size: 64px; } .sp-nf h1 { font-size: 24px; line-height: 34px; } }
</style>
<section class="sp-nf">
    <b aria-hidden="true">404</b>
    <h1>페이지를 찾을 수 없습니다</h1>
    <p>주소가 바뀌었거나 지금은 제공하지 않는 페이지입니다.</p>
    <div><a href="<?php echo G5_URL; ?>/">첫 화면으로</a><a href="<?php echo get_pretty_url('notice'); ?>">고객센터</a></div>
</section>
<?php
include_once(G5_THEME_PATH.'/tail.php');
