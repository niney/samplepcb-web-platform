<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 글쓰기 — 시안이 없어 「A/S 요청 > 문의하기」(2914:159952)의 모양을 따랐다. 값의 이름과 저장은 그누보드 그대로다.
include_once($board_skin_path.'/lib.php');
add_stylesheet('<link rel="stylesheet" href="'.$board_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 10);

$sp_cats   = sp_cs_categories($board);
$sp_back   = $w === '' ? get_pretty_url($bo_table) : get_pretty_url($bo_table, $wr_id, $qstr);
$sp_limit  = (int) $board['bo_upload_size'];
$sp_limit  = $sp_limit >= 1048576 ? round($sp_limit / 1048576).'MB' : number_format($sp_limit / 1024).'KB';
$sp_secret = $w === '' || $secret_checked; // 비밀글을 쓰는 게시판은 처음부터 골라 둔다
if ($w === 'r' && strpos($subject, 'Re:') !== 0) $subject = 'Re: '.$subject;
?>
<div class="sp-cs sp-cs--write">
    <?php echo sp_cs_crumb(); ?>
    <form name="fwrite" id="fwrite" class="sp-cs-body" method="post" action="<?php echo $action_url; ?>" onsubmit="return sp_cs_submit(this);" enctype="multipart/form-data" autocomplete="off">
        <input type="hidden" name="uid" value="<?php echo get_uniqid(); ?>">
        <?php foreach (array('w' => $w, 'bo_table' => $bo_table, 'wr_id' => $wr_id, 'sca' => $sca, 'sfl' => $sfl, 'stx' => $stx, 'spt' => $spt, 'sst' => $sst, 'sod' => $sod, 'page' => $page) as $sp_k => $sp_v) { ?><input type="hidden" name="<?php echo $sp_k; ?>" value="<?php echo $sp_v; ?>"><?php } ?>
        <?php if ($is_dhtml_editor) { ?><input type="hidden" name="html" value="html1"><?php } elseif ($is_html && $html_value && !$is_admin) { ?><input type="hidden" name="html" value="<?php echo $html_value; ?>"><?php } ?>
        <?php if ($is_mail) { ?><input type="hidden" name="mail" value="mail"><?php } ?>
        <?php if ($is_secret == 2 && !$is_admin) { ?><input type="hidden" name="secret" value="secret"><?php } ?>

        <header class="sp-cs-head">
            <h1><a href="<?php echo $sp_back; ?>" aria-label="돌아가기"><?php echo sp_cs_icon('back'); ?></a><?php echo sp_cs_title($board); ?></h1>
            <p class="sp-cs-head__buttons"><a class="sp-cs-btn sp-cs-btn--gray" href="<?php echo $sp_back; ?>">취소</a><button type="submit" class="sp-cs-btn sp-cs-btn--line">저장</button></p>
        </header>

        <?php if ($is_name) { ?>
        <div class="sp-cs-fields">
            <input type="text" name="wr_name" value="<?php echo $name; ?>" required placeholder="이름" aria-label="이름">
            <input type="password" name="wr_password"<?php echo $password_required ? ' required' : ''; ?> placeholder="비밀번호" aria-label="비밀번호" autocomplete="new-password">
            <input type="email" name="wr_email" value="<?php echo $email; ?>" placeholder="이메일" aria-label="이메일">
        </div>
        <?php } ?>
        <?php if ($sp_cats) { ?>
        <div class="sp-cs-fields"><select name="ca_name" required aria-label="분류"><option value="">분류를 선택하세요</option><?php echo $category_option; ?></select></div>
        <?php } elseif ($is_category) { ?><input type="hidden" name="ca_name" value="<?php echo get_text(isset($write['ca_name']) && $write['ca_name'] !== '' ? $write['ca_name'] : trim($board['bo_category_list'], '|')); ?>"><?php } ?>

        <input class="sp-cs-subject" type="text" name="wr_subject" value="<?php echo $subject; ?>" maxlength="255" required placeholder="제목을 입력하세요." aria-label="제목">
        <div class="sp-cs-editor<?php echo $is_dhtml_editor ? ' is-html' : ''; ?>"><?php
            if ($is_dhtml_editor) echo $editor_html;
            else echo '<textarea name="wr_content" id="wr_content" required placeholder="'.($bo_table === 'qa' ? '문의하실 내용을 입력하세요.' : '내용을 입력하세요.').'" aria-label="내용">'.($w === 'r' ? '' : $content).'</textarea>';
        ?></div>

        <ul class="sp-cs-options">
            <?php if ($is_secret && ($is_secret != 2 || $is_admin)) { ?><li><label><input type="checkbox" name="secret" value="secret"<?php echo $sp_secret ? ' checked' : ''; ?>>비밀글 <small>글쓴이와 관리자만 볼 수 있습니다.</small></label></li><?php } ?>
            <?php if ($is_notice) { ?><li><label><input type="checkbox" name="notice" value="1" <?php echo $notice_checked; ?>>공지로 고정</label></li><?php } ?>
            <?php if ($is_html && !$is_dhtml_editor && $is_admin) { ?><li><label><input type="checkbox" name="html" value="<?php echo $html_value ? $html_value : 'html1'; ?>" <?php echo $html_checked; ?>>HTML로 쓰기</label></li><?php } ?>
        </ul>

        <?php if ($is_file) { ?>
        <fieldset class="sp-cs-uploads">
            <legend>첨부 파일 <small><?php echo $file_count; ?>개까지<?php echo $is_admin ? '' : ', 하나에 '.$sp_limit.' 이하'; ?></small></legend>
            <?php for ($i = 0; $i < $file_count; $i++) { ?>
            <div>
                <input type="file" name="bf_file[]" aria-label="첨부 파일 <?php echo $i + 1; ?>"<?php echo $is_admin ? '' : ' data-max="'.(int) $board['bo_upload_size'].'"'; ?>>
                <?php if ($is_file_content) { ?><input type="text" name="bf_content[]" value="<?php echo $w === 'u' ? $file[$i]['bf_content'] : ''; ?>" placeholder="파일 설명" aria-label="파일 설명"><?php } ?>
                <?php if ($w === 'u' && $file[$i]['file']) { ?><label><input type="checkbox" name="bf_file_del[<?php echo $i; ?>]" value="1"><?php echo $file[$i]['source'].' ('.$file[$i]['size'].')'; ?> 지우기</label><?php } ?>
            </div>
            <?php } ?>
        </fieldset>
        <?php } ?>
        <?php for ($i = 1; $is_link && $i <= G5_LINK_COUNT; $i++) { // 링크는 관리자만 새로 넣는다. 이미 있던 링크는 고칠 때 지워지지 않게 보여 준다.
            $sp_v = $w === 'u' ? $write['wr_link'.$i] : '';
            if (!$is_admin && $sp_v === '') continue; ?>
        <div class="sp-cs-fields"><input type="url" name="wr_link<?php echo $i; ?>" value="<?php echo $sp_v; ?>" placeholder="링크 <?php echo $i; ?>" aria-label="링크 <?php echo $i; ?>"></div>
        <?php } ?>
        <?php if ($is_use_captcha) { ?><div class="sp-cs-captcha"><?php echo $captcha_html; ?></div><?php } ?>
    </form>
</div>
<script>
<?php echo sp_cs_draft_js(); ?>
<?php if (!$is_dhtml_editor) echo "sp_cs_draft.load(document.getElementById('fwrite'));\n"; ?>
function sp_cs_submit(f) {
    <?php echo $editor_js; ?>
    var large = Array.prototype.filter.call(f.querySelectorAll('[data-max]'), function (input) { return input.files.length && input.files[0].size > Number(input.dataset.max); });
    if (large.length) { alert('첨부 파일은 하나에 <?php echo $sp_limit; ?> 이하만 올릴 수 있습니다.'); large[0].focus(); return false; }
    var bad = null;
    $.ajax({ url: g5_bbs_url + '/ajax.filter.php', type: 'POST', dataType: 'json', async: false, cache: false, data: { subject: f.wr_subject.value, content: f.wr_content.value }, success: function (data) { bad = data; } });
    if (bad && (bad.subject || bad.content)) { alert((bad.subject ? '제목' : '내용') + "에 쓸 수 없는 말('" + (bad.subject || bad.content) + "')이 있습니다."); return false; }
    <?php echo $captcha_js; ?>
    sp_cs_draft.save(f);
    Array.prototype.forEach.call(f.querySelectorAll('[type=submit]'), function (button) { button.disabled = true; });
    return true;
}
</script>
