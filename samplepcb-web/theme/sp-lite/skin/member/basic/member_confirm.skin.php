<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 회원정보를 고치거나 탈퇴하기 전에 비밀번호를 한 번 더 묻는 화면. 모양은 style.css 의 .sp-pw
add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 0);
$sp_leave = $url == 'member_leave.php';
?>
<div id="mb_confirm" class="sp-pw<?php echo $sp_leave ? ' sp-pw--danger' : ''; ?>">
    <div class="pw_card">
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18H31C32.7 18 34 19.3 34 21V32C34 33.7 32.7 35 31 35H9C7.3 35 6 33.7 6 32V21C6 19.3 7.3 18 9 18ZM12 18V12C12 7.6 15.6 4 20 4C24.4 4 28 7.6 28 12V18"/></svg>
        <h1><?php echo $sp_leave ? '회원 탈퇴' : '비밀번호 확인'; ?></h1>
        <p><?php echo $sp_leave ? '비밀번호를 적고 「탈퇴하기」를 누르면 바로 탈퇴됩니다.<br>되돌릴 수 없습니다.' : '회원님의 정보를 지키기 위해 비밀번호를 한 번 더 확인합니다.'; ?></p>
        <form name="fmemberconfirm" class="pw_form" action="<?php echo $url ?>" onsubmit="return fmemberconfirm_submit(this);" method="post">
            <input type="hidden" name="mb_id" value="<?php echo $member['mb_id'] ?>">
            <input type="hidden" name="w" value="u">
            <span class="pw_label">아이디</span>
            <b id="mb_confirm_id"><?php echo $member['mb_id'] ?></b>
            <label for="confirm_mb_password">비밀번호</label>
            <input type="password" name="mb_password" id="confirm_mb_password" required class="required" maxlength="20" autocomplete="current-password">
            <button type="submit" id="btn_submit"><?php echo $sp_leave ? '탈퇴하기' : '확인'; ?></button>
        </form>
        <p class="pw_links"><a href="<?php echo G5_SHOP_URL; ?>/mypage.php">마이페이지로</a></p>
    </div>
</div>
<script>
function fmemberconfirm_submit(f)
{
    document.getElementById("btn_submit").disabled = true;
    return true;
}
</script>
