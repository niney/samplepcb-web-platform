<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 본인인증으로 찾은 뒤 새 비밀번호를 정하는 화면. 모양은 style.css 의 .sp-pw
add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 0);
?>
<div id="pw_reset" class="sp-pw sp-pw--page">
    <div class="pw_card">
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18H31C32.7 18 34 19.3 34 21V32C34 33.7 32.7 35 31 35H9C7.3 35 6 33.7 6 32V21C6 19.3 7.3 18 9 18ZM12 18V12C12 7.6 15.6 4 20 4C24.4 4 28 7.6 28 12V18"/></svg>
        <h1>새 비밀번호 만들기</h1>
        <p><?php echo get_text($_POST['mb_id']); ?> 회원님, 새로 쓸 비밀번호를 적어 주세요.</p>
        <form name="fpasswordreset" class="pw_form" action="<?php echo $action_url; ?>" onsubmit="return fpasswordreset_submit(this);" method="post" autocomplete="off">
            <input type="hidden" name="token" value="<?php echo isset($password_reset_token) ? $password_reset_token : ''; ?>">
            <label for="mb_pw">새 비밀번호</label>
            <input type="password" name="mb_password" id="mb_pw" required class="required" autocomplete="new-password">
            <label for="mb_pw2">새 비밀번호 확인</label>
            <input type="password" name="mb_password_re" id="mb_pw2" required class="required" autocomplete="new-password">
            <button type="submit">비밀번호 바꾸기</button>
        </form>
    </div>
</div>
<script>
function fpasswordreset_submit(f) {
    if (f.mb_password.value !== f.mb_password_re.value) {
        alert("새 비밀번호와 비밀번호 확인이 일치하지 않습니다.");
        f.mb_password_re.focus();
        return false;
    }
    alert("비밀번호가 변경되었습니다. 다시 로그인해 주세요.");
    return true;
}
</script>
