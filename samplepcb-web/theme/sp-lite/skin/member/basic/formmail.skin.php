<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 회원에게 메일 보내기(작은 창). 칸과 첨부 상자는 고객센터 글쓰기와 같은 모양을 쓴다. 보내는 일 · 횟수 제한은 코어(formmail_send.php)가 한다.
// 본문 형식(TEXT · HTML)은 고르지 않고 글로만 보낸다(사용자 결정 2027-01-02).
include_once(G5_THEME_PATH.'/skin/board/customer/lib.php'); // sp_cs_icon
add_stylesheet('<link rel="stylesheet" href="'.G5_THEME_URL.'/skin/board/customer/style.css?ver='.G5_CSS_VER.'">', 0);
add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 1);
?>
<div class="sp-win sp-cs sp-win--mail">
    <h1><?php echo $name; ?>님에게 메일 보내기</h1>
    <p class="sp-win__lead"><?php echo $is_member ? '받는 분에게 내 닉네임과 이메일 주소('.get_text($member['mb_email']).')가 함께 전달됩니다.' : '답장을 받을 이메일 주소를 적어 주세요.'; ?></p>
    <form name="fformmail" action="./formmail_send.php" onsubmit="return fformmail_submit(this);" method="post" enctype="multipart/form-data">
        <input type="hidden" name="to" value="<?php echo $email ?>">
        <input type="hidden" name="attach" value="2">
        <input type="hidden" name="type" value="0">
        <?php if ($is_member) { ?>
        <input type="hidden" name="fnick" value="<?php echo get_text($member['mb_nick']) ?>">
        <input type="hidden" name="fmail" value="<?php echo $member['mb_email'] ?>">
        <?php } else { ?>
        <label class="sp-cs-field"><span>이름</span><input type="text" name="fnick" required></label>
        <label class="sp-cs-field"><span>이메일</span><input type="email" name="fmail" required></label>
        <?php } ?>
        <label class="sp-cs-field"><span>제목</span><input type="text" name="subject" required maxlength="255" placeholder="제목을 입력하세요."></label>
        <label class="sp-cs-field"><span>내용</span><textarea name="content" required placeholder="내용을 입력하세요."></textarea></label>
        <div class="sp-cs-field sp-cs-upload" data-max="10485760" data-limit="10MB">
            <span id="sp-mail-file">첨부 파일 <small>선택</small></span>
            <label class="sp-cs-drop">
                <input type="file" multiple aria-labelledby="sp-mail-file sp-mail-file-hint">
                <?php echo sp_cs_icon('upload'); ?>
                <b><span>파일을 끌어다 놓거나 </span><em>눌러서 고르세요</em></b>
                <small id="sp-mail-file-hint">2개까지 · 하나에 10MB 이하</small>
            </label>
            <p class="sp-cs-upload__msg" role="alert"></p>
            <ul>
                <?php for ($i = 1; $i <= 2; $i++) { ?>
                <li hidden><?php echo sp_cs_icon('file'); ?><span></span><small></small><button type="button" aria-label="첨부 지우기"><?php echo sp_cs_icon('close'); ?></button><input type="file" name="file<?php echo $i; ?>" hidden></li>
                <?php } ?>
            </ul>
        </div>
        <?php echo captcha_html(); ?>
        <p class="sp-win__buttons"><button type="button" onclick="window.close();">닫기</button><button type="submit" class="is-main" id="btn_submit">메일 보내기</button></p>
    </form>
</div>
<script src="<?php echo G5_THEME_URL; ?>/js/file-slots.js?ver=<?php echo G5_JS_VER; ?>"></script>
<script>
spFileSlots(document.querySelector('.sp-cs-upload'));
document.fformmail.subject.focus();
function fformmail_submit(f)
{
    <?php echo chk_captcha_js(); ?>
    document.getElementById('btn_submit').disabled = true;
    return true;
}
</script>
