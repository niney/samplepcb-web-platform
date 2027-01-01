<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 글쓰기 — 시안이 없다. 고객센터의 색과 글자를 따라 카드 하나에 모았다(사용자 승인 2027-01-01). 값의 이름과 저장은 그누보드 그대로다.
include_once($board_skin_path.'/lib.php');
add_stylesheet('<link rel="stylesheet" href="'.$board_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 10);

$sp_cats   = sp_cs_categories($board);
$sp_back   = $w === '' ? get_pretty_url($bo_table) : get_pretty_url($bo_table, $wr_id, $qstr);
$sp_bytes  = (int) $board['bo_upload_size'];
$sp_limit  = $sp_bytes >= 1048576 ? round($sp_bytes / 1048576).'MB' : number_format($sp_bytes / 1024).'KB';
$sp_secret = $w === '' || $secret_checked; // 비밀글을 쓰는 게시판은 처음부터 켜 둔다
if ($w === 'r' && strpos($subject, 'Re:') !== 0) $subject = 'Re: '.$subject;

$sp_heads = array('qa' => array('문의하기', '문의 등록'), 'review' => array('후기 쓰기', '후기 등록'));
if ($w === 'r') list($sp_head, $sp_save) = array('댓글 쓰기', '등록');
elseif ($w === 'u') list($sp_head, $sp_save) = array($write['wr_reply'] !== '' ? '댓글 수정' : sp_cs_title($board).' 수정', '저장');
else list($sp_head, $sp_save) = isset($sp_heads[$bo_table]) ? $sp_heads[$bo_table] : array(sp_cs_title($board).' 쓰기', '등록');
?>
<div class="sp-cs sp-cs--write">
    <?php echo sp_cs_crumb(); ?>
    <form name="fwrite" id="fwrite" class="sp-cs-write" method="post" action="<?php echo $action_url; ?>" onsubmit="return sp_cs_submit(this);" enctype="multipart/form-data" autocomplete="off">
        <input type="hidden" name="uid" value="<?php echo get_uniqid(); ?>">
        <?php foreach (array('w' => $w, 'bo_table' => $bo_table, 'wr_id' => $wr_id, 'sca' => $sca, 'sfl' => $sfl, 'stx' => $stx, 'spt' => $spt, 'sst' => $sst, 'sod' => $sod, 'page' => $page) as $sp_k => $sp_v) { ?><input type="hidden" name="<?php echo $sp_k; ?>" value="<?php echo $sp_v; ?>"><?php } ?>
        <?php if ($is_dhtml_editor) { ?><input type="hidden" name="html" value="html1"><?php } elseif ($is_html && $html_value && !$is_admin) { ?><input type="hidden" name="html" value="<?php echo $html_value; ?>"><?php } ?>
        <?php if ($is_mail) { ?><input type="hidden" name="mail" value="mail"><?php } ?>
        <?php if ($is_secret == 2 && !$is_admin) { ?><input type="hidden" name="secret" value="secret"><?php } ?>

        <header class="sp-cs-head">
            <h1><a href="<?php echo $sp_back; ?>" aria-label="돌아가기" data-cs-leave><?php echo sp_cs_icon('back'); ?></a><?php echo $sp_head; ?></h1>
        </header>
        <?php if ($bo_table === 'qa' && $w === '' && $is_mail && $is_member) { ?><p class="sp-cs-write__lead">담당자가 답변을 남기면 이메일로 알려 드립니다.</p><?php } ?>

        <div class="sp-cs-write__card">
            <?php if ($is_name) { ?>
            <div class="sp-cs-write__row">
                <label class="sp-cs-field"><span>이름</span><input type="text" name="wr_name" value="<?php echo $name; ?>" required></label>
                <label class="sp-cs-field"><span>비밀번호</span><input type="password" name="wr_password"<?php echo $password_required ? ' required' : ''; ?> autocomplete="new-password"></label>
                <label class="sp-cs-field"><span>이메일 <small>선택</small></span><input type="email" name="wr_email" value="<?php echo $email; ?>"></label>
            </div>
            <?php } ?>
            <?php if ($sp_cats) { ?>
            <label class="sp-cs-field"><span>분류</span><select name="ca_name" required><option value="">분류를 선택하세요</option><?php echo $category_option; ?></select></label>
            <?php } elseif ($is_category) { ?><input type="hidden" name="ca_name" value="<?php echo get_text(isset($write['ca_name']) && $write['ca_name'] !== '' ? $write['ca_name'] : trim($board['bo_category_list'], '|')); ?>"><?php } ?>

            <label class="sp-cs-field"><span>제목</span><input type="text" name="wr_subject" value="<?php echo $subject; ?>" maxlength="255" required placeholder="제목을 입력하세요."></label>
            <?php if ($is_dhtml_editor) { ?>
            <div class="sp-cs-field"><span>내용</span><?php echo $editor_html; ?></div>
            <?php } else { ?>
            <label class="sp-cs-field"><span>내용</span><textarea name="wr_content" id="wr_content" required placeholder="<?php echo $bo_table === 'qa' ? '문의하실 내용을 입력하세요.' : '내용을 입력하세요.'; ?>"><?php echo $w === 'r' ? '' : $content; ?></textarea></label>
            <?php } ?>

            <?php if ($is_file && $file_count) { // 고른 파일은 그누보드의 첨부 칸(bf_file[])에 차례로 나눠 담는다 ?>
            <div class="sp-cs-field sp-cs-upload" data-max="<?php echo $is_admin ? 0 : $sp_bytes; ?>" data-limit="<?php echo $sp_limit; ?>">
                <span id="sp-cs-upload-label">첨부 파일 <small>선택</small></span>
                <label class="sp-cs-drop">
                    <input type="file" multiple aria-labelledby="sp-cs-upload-label sp-cs-upload-hint">
                    <?php echo sp_cs_icon('upload'); ?>
                    <b><span>파일을 끌어다 놓거나 </span><em>눌러서 고르세요</em></b>
                    <small id="sp-cs-upload-hint"><?php echo $file_count; ?>개까지<?php echo $is_admin ? '' : ' · 하나에 '.$sp_limit.' 이하'; ?></small>
                </label>
                <p class="sp-cs-upload__msg" role="alert"></p>
                <ul>
                    <?php for ($i = 0; $i < $file_count; $i++) { $sp_old = $w === 'u' && !empty($file[$i]['file']); ?>
                    <li<?php echo $sp_old ? ' data-old' : ' hidden'; ?>>
                        <?php echo sp_cs_icon('file'); ?>
                        <span><?php echo $sp_old ? $file[$i]['source'] : ''; ?></span><small><?php echo $sp_old ? $file[$i]['size'] : ''; ?></small>
                        <?php if ($is_file_content) { ?><input type="text" name="bf_content[]" value="<?php echo $w === 'u' ? $file[$i]['bf_content'] : ''; ?>" placeholder="파일 설명" aria-label="파일 설명"><?php } ?>
                        <button type="button" aria-label="첨부 지우기"><?php echo sp_cs_icon('close'); ?></button>
                        <input type="file" name="bf_file[]" hidden>
                        <?php if ($sp_old) { ?><input type="checkbox" name="bf_file_del[<?php echo $i; ?>]" value="1" hidden><?php } ?>
                    </li>
                    <?php } ?>
                </ul>
            </div>
            <?php } ?>
            <?php for ($i = 1; $is_link && $i <= G5_LINK_COUNT; $i++) { // 링크는 관리자만 새로 넣는다. 이미 있던 링크는 고칠 때 지워지지 않게 보여 준다.
                $sp_v = $w === 'u' ? $write['wr_link'.$i] : '';
                if (!$is_admin && $sp_v === '') continue; ?>
            <label class="sp-cs-field"><span>링크 <?php echo $i; ?> <small>선택</small></span><input type="url" name="wr_link<?php echo $i; ?>" value="<?php echo $sp_v; ?>" placeholder="https://"></label>
            <?php } ?>

            <?php if ($is_secret && ($is_secret != 2 || $is_admin)) { ?>
            <label class="sp-cs-switch"><?php echo sp_cs_icon('lock'); ?><span><b>비밀글</b><small data-on>글쓴이와 관리자만 볼 수 있습니다.</small><small data-off>누구나 볼 수 있습니다.</small></span><input type="checkbox" role="switch" name="secret" value="secret"<?php echo $sp_secret ? ' checked' : ''; ?>></label>
            <?php } ?>
            <?php if ($is_notice) { ?>
            <label class="sp-cs-switch"><?php echo sp_cs_icon('pin'); ?><span><b>공지로 고정</b><small>목록 맨 위에 늘 보입니다.</small></span><input type="checkbox" role="switch" name="notice" value="1" <?php echo $notice_checked; ?>></label>
            <?php } ?>
            <?php if ($is_html && !$is_dhtml_editor && $is_admin) { ?>
            <label class="sp-cs-switch"><?php echo sp_cs_icon('edit'); ?><span><b>HTML로 쓰기</b><small>내용을 HTML 태그로 읽습니다.</small></span><input type="checkbox" role="switch" name="html" value="<?php echo $html_value ? $html_value : 'html1'; ?>" <?php echo $html_checked; ?>></label>
            <?php } ?>
            <?php if ($is_use_captcha) { ?><div class="sp-cs-field"><?php echo $captcha_html; ?></div><?php } ?>
        </div>
        <p class="sp-cs-write__buttons"><a class="sp-cs-btn sp-cs-btn--gray" href="<?php echo $sp_back; ?>" data-cs-leave>취소</a><button type="submit" class="sp-cs-btn sp-cs-btn--blue"><?php echo $sp_save; ?></button></p>
    </form>
</div>
<script>
<?php echo sp_cs_draft_js(); ?>
(function () {
    var form = document.getElementById('fwrite'), box = form.querySelector('.sp-cs-upload'), subject = form.wr_subject.value, content = form.wr_content ? form.wr_content.value : '';
    var draft = <?php echo $is_dhtml_editor ? 'false' : 'sp_cs_draft.load(form)'; ?>;
    Array.prototype.forEach.call(form.querySelectorAll('[data-cs-leave]'), function (link) {
        link.addEventListener('click', function (event) {
            if ((form.wr_subject.value !== subject || form.wr_content.value !== content) && !confirm('쓰던 내용을 지우고 나갈까요?')) event.preventDefault();
        });
    });
    if (!box) return;
    var slots = Array.prototype.slice.call(box.querySelectorAll('li')), message = box.querySelector('.sp-cs-upload__msg'), drop = box.querySelector('.sp-cs-drop'), picker = drop.querySelector('input'), max = Number(box.dataset.max), depth = 0;
    if (draft && draft.files) message.textContent = '첨부 파일은 다시 골라 주세요.';
    function size(bytes) { return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(bytes / 1024)) + 'KB'; }
    function add(files) {
        var large = [], left = [];
        Array.prototype.forEach.call(files, function (file) {
            if (max && file.size > max) { large.push(file.name); return; }
            var slot = slots.filter(function (item) { return item.hidden; })[0];
            if (!slot) { left.push(file.name); return; }
            var data = new DataTransfer();
            data.items.add(file);
            slot.querySelector('[name="bf_file[]"]').files = data.files;
            slot.querySelector('span').textContent = file.name;
            slot.querySelector('small').textContent = size(file.size);
            slot.hidden = false;
        });
        message.textContent = [
            large.length ? '하나에 ' + box.dataset.limit + '까지 올릴 수 있습니다: ' + large.join(', ') : '',
            left.length ? slots.length + '개까지 올릴 수 있어 넣지 못했습니다: ' + left.join(', ') : ''
        ].filter(Boolean).join(' / ');
        full();
    }
    function full() {
        picker.disabled = slots.every(function (item) { return !item.hidden; });
        drop.hidden = picker.disabled;
    }
    picker.addEventListener('change', function () { add(picker.files); picker.value = ''; });
    slots.forEach(function (slot) {
        slot.querySelector('button').addEventListener('click', function () {
            var remove = slot.querySelector('[type=checkbox]');
            if (remove) remove.checked = true; // 이미 올린 파일은 저장할 때 지워진다
            slot.querySelector('[name="bf_file[]"]').value = '';
            slot.hidden = true;
            message.textContent = '';
            full();
            picker.focus();
        });
    });
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(function (type) {
        box.addEventListener(type, function (event) {
            event.preventDefault();
            if (type === 'dragenter') depth++;
            if (type === 'dragleave') depth--;
            if (type === 'drop') { depth = 0; add(event.dataTransfer.files); }
            drop.classList.toggle('is-over', depth > 0);
        });
    });
    full();
})();
function sp_cs_submit(f) {
    <?php echo $editor_js; ?>
    var bad = null;
    $.ajax({ url: g5_bbs_url + '/ajax.filter.php', type: 'POST', dataType: 'json', async: false, cache: false, data: { subject: f.wr_subject.value, content: f.wr_content.value }, success: function (data) { bad = data; } });
    if (bad && (bad.subject || bad.content)) { alert((bad.subject ? '제목' : '내용') + "에 쓸 수 없는 말('" + (bad.subject || bad.content) + "')이 있습니다."); return false; }
    <?php echo $captcha_js; ?>
    sp_cs_draft.save(f);
    Array.prototype.forEach.call(f.querySelectorAll('[type=submit]'), function (button) { button.disabled = true; });
    return true;
}
</script>
