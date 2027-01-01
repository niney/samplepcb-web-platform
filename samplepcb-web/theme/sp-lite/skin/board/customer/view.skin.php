<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
include_once(G5_LIB_PATH.'/thumbnail.lib.php');
include_once($board_skin_path.'/lib.php');

// 답글 주소로 들어오면(알림 메일 · 옛 링크) 질문으로 보낸다.
if ($write['wr_reply'] !== '') {
    $sp_root = sql_fetch(" select wr_id from {$write_table} where wr_num = '".(int) $write['wr_num']."' and wr_reply = '' and wr_is_comment = 0 ");
    if (!empty($sp_root['wr_id'])) goto_url(get_pretty_url($bo_table, $sp_root['wr_id']).'#reply-'.$write['wr_id']);
}
add_stylesheet('<link rel="stylesheet" href="'.$board_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 10);

$sp_notice  = in_array((string) $wr_id, array_map('trim', explode(',', (string) $board['bo_notice'])), true);
$sp_secret  = strpos($write['wr_option'], 'secret') !== false;
$sp_news    = $bo_table === 'notice'; // 공지사항만 흰 바탕 · 큰 제목 · 이전/다음
$sp_replies = sp_cs_replies($write, $write_table);
$sp_mine    = $is_member && $write['mb_id'] === $member['mb_id'];
// 답글 권한은 게시판 설정(bo_reply_level)이고, 비밀글은 그누보드가 글쓴이와 관리자에게만 허락한다.
$sp_reply   = $reply_href && !$sp_notice && (!$sp_secret || $is_admin || $sp_mine);
$sp_subject = get_text($write['wr_subject']);
$sp_cats    = sp_cs_categories($board);
$sp_links   = array();
foreach ($view['link'] as $sp_i => $sp_v) if ($sp_v) $sp_links[] = array('href' => $view['link_href'][$sp_i], 'text' => get_text(cut_str($sp_v, 70)));
// 답글이 달린 글은 그누보드가 글쓴이의 수정 · 삭제를 막으므로 단추도 보여 주지 않는다.
$sp_edit    = $update_href && ($is_admin || !$sp_replies);
if (!isset($token) || !$token) set_session('ss_delete_token', $token = uniqid(time()));
?>
<div class="sp-cs sp-cs--view">
    <?php echo sp_cs_crumb(); ?>
    <article class="sp-cs-body">
        <header class="sp-cs-head">
            <h1><a href="<?php echo $list_href; ?>" aria-label="목록으로"><?php echo sp_cs_icon('back'); ?></a><?php echo sp_cs_title($board); ?></h1>
            <p class="sp-cs-head__buttons">
                <?php if ($copy_href) { ?><a class="sp-cs-btn" href="<?php echo $copy_href; ?>" data-cs-move>복사</a><a class="sp-cs-btn" href="<?php echo $move_href; ?>" data-cs-move>이동</a><?php } ?>
                <?php if ($sp_edit) { ?><a class="sp-cs-btn" href="<?php echo $update_href; ?>">수정</a><a class="sp-cs-btn" href="<?php echo $delete_href; ?>"<?php echo $is_member ? ' onclick="del(this.href); return false;"' : ''; ?>>삭제</a><?php } ?>
                <?php if ($sp_reply) { ?><a class="sp-cs-btn sp-cs-btn--soft" href="<?php echo $reply_href; ?>"<?php echo $is_member ? ' data-cs-reply' : ''; ?>><?php echo sp_cs_icon('edit'); ?>댓글달기</a><?php } ?>
            </p>
        </header>
        <div class="sp-cs-info<?php echo $sp_news ? ' sp-cs-info--news' : ''; ?>">
            <h2><?php
                if ($sp_news && $sp_notice) echo '<b class="sp-cs-badge">공지</b>';
                elseif ($sp_notice) echo sp_cs_icon('pin');
                if ($sp_secret) echo sp_cs_icon('lock').'<span class="sound_only">비밀글</span>';
            ?><span><?php if ($sp_cats && $write['ca_name'] !== '') echo '['.get_text($write['ca_name']).'] '; echo $sp_subject; ?></span></h2>
            <p><span class="sound_only">작성자</span><?php echo sp_cs_name($write); if ($is_admin) echo ' ('.$ip.')'; ?><span><span class="sound_only">조회</span><?php echo sp_cs_icon('eye').$view['wr_hit']; ?></span><time><?php echo sp_cs_date($write['wr_datetime']); ?></time></p>
        </div>
        <div class="sp-cs-content<?php echo $sp_news ? ' sp-cs-content--news' : ''; ?>">
            <?php echo sp_cs_images($view['file']); ?>
            <div class="sp-cs-text"><?php echo get_view_thumbnail($view['content']); ?></div>
            <?php echo sp_cs_attachments($view['file'], $sp_links); ?>
        </div>

        <?php foreach ($sp_replies as $sp_row) {
            $sp_open = g5_can_read_secret($board, $sp_row);
            // 코어는 글을 연 기록이 있어야 첨부 파일을 내려 준다. 여기서 펴 보이는 답글도 연 것으로 적는다.
            if ($sp_open) set_session('ss_view_'.$bo_table.'_'.$sp_row['wr_id'], true);
            $sp_row_files = $sp_open && $sp_row['wr_file'] ? get_file($bo_table, $sp_row['wr_id']) : array();
            $sp_row_links = array();
            for ($sp_i = 1; $sp_i <= G5_LINK_COUNT; $sp_i++) if (trim($sp_row['wr_link'.$sp_i]) !== '') $sp_row_links[] = array('href' => G5_BBS_URL.'/link.php?bo_table='.$bo_table.'&amp;wr_id='.$sp_row['wr_id'].'&amp;no='.$sp_i, 'text' => get_text(cut_str($sp_row['wr_link'.$sp_i], 70)));
        ?>
        <section class="sp-cs-reply" id="reply-<?php echo $sp_row['wr_id']; ?>">
            <header><?php echo sp_cs_icon('reply'); ?>
                <h3><?php echo $sp_open ? get_text($sp_row['wr_subject']) : '비밀글입니다.'; ?></h3>
                <p><?php if (!sp_cs_is_staff($sp_row)) echo sp_cs_name($sp_row).'&nbsp; '; echo sp_cs_date($sp_row['wr_datetime']); ?></p>
                <?php if ($is_admin || ($is_member && $sp_row['mb_id'] === $member['mb_id'])) { ?><p class="sp-cs-reply__buttons"><a href="<?php echo G5_BBS_URL.'/write.php?w=u&amp;bo_table='.$bo_table.'&amp;wr_id='.$sp_row['wr_id']; ?>">수정</a><a href="<?php echo G5_BBS_URL.'/delete.php?bo_table='.$bo_table.'&amp;wr_id='.$sp_row['wr_id'].'&amp;token='.$token; ?>" onclick="del(this.href); return false;">삭제</a></p><?php } ?>
            </header>
            <?php if ($sp_open) { ?><div class="sp-cs-reply__body"><?php echo sp_cs_images($sp_row_files); ?><div class="sp-cs-text"><?php echo sp_cs_content($sp_row); ?></div><?php echo sp_cs_attachments($sp_row_files, $sp_row_links); ?></div><?php } ?>
        </section>
        <?php } ?>

        <?php if ($sp_reply && $is_member) { // 저장은 그누보드의 답글 저장을 그대로 쓴다. name="fwrite" 는 js/common.js 가 토큰을 넣는 이름이다. ?>
        <form name="fwrite" class="sp-cs-answer" method="post" action="<?php echo https_url(G5_BBS_DIR).'/write_update.php'; ?>" enctype="multipart/form-data" autocomplete="off" hidden>
            <input type="hidden" name="uid" value="<?php echo get_uniqid(); ?>">
            <input type="hidden" name="w" value="r">
            <input type="hidden" name="bo_table" value="<?php echo $bo_table; ?>">
            <input type="hidden" name="wr_id" value="<?php echo $wr_id; ?>">
            <?php if ($sp_secret) { ?><input type="hidden" name="secret" value="secret"><?php } ?>
            <?php if ($write['ca_name'] !== '') { ?><input type="hidden" name="ca_name" value="<?php echo get_text($write['ca_name']); ?>"><?php } ?>
            <div class="sp-cs-reply">
                <header><?php echo sp_cs_icon('reply'); ?><input type="text" name="wr_subject" value="Re: <?php echo str_replace('"', '&#034;', get_text(cut_str($write['wr_subject'], 240), 0)); ?>" maxlength="255" required aria-label="댓글 제목"></header>
                <textarea name="wr_content" required placeholder="<?php echo $bo_table === 'qa' ? '문의하실 내용을 입력하세요.' : '내용을 입력하세요.'; ?>" aria-label="댓글 내용"></textarea>
            </div>
            <p class="sp-cs-actions"><button type="button" class="sp-cs-btn sp-cs-btn--gray" data-cs-cancel>취소</button><button type="submit" class="sp-cs-btn sp-cs-btn--line">저장</button></p>
        </form>
        <?php } ?>

        <div class="sp-cs-nav">
            <?php if ($sp_news && $prev_href) { ?><a href="<?php echo $prev_href; ?>" title="<?php echo $prev_wr_subject; ?>"><?php echo sp_cs_icon('prev'); ?>이전</a><?php } ?>
            <a class="sp-cs-btn sp-cs-btn--list" href="<?php echo $list_href; ?>">목록</a>
            <?php if ($sp_news && $next_href) { ?><a href="<?php echo $next_href; ?>" title="<?php echo $next_wr_subject; ?>">다음<?php echo sp_cs_icon('next'); ?></a><?php } ?>
        </div>
    </article>
</div>
<script>
<?php echo sp_cs_draft_js(); ?>
(function () {
    var view = document.querySelector('.sp-cs--view'), form = view.querySelector('.sp-cs-answer'), open = view.querySelector('[data-cs-reply]');
    function toggle(show) {
        form.hidden = !show;
        view.querySelector('.sp-cs-nav').hidden = show;
        if (show) { form.scrollIntoView({ block: 'center' }); form.wr_content.focus({ preventScroll: true }); }
    }
    var draft = sp_cs_draft.load(form);
    if (form && open) {
        open.addEventListener('click', function (event) { event.preventDefault(); toggle(form.hidden); });
        form.querySelector('[data-cs-cancel]').addEventListener('click', function () {
            if (form.wr_content.value.trim() && !confirm('쓰던 내용을 지우고 닫을까요?')) return;
            form.reset();
            toggle(false);
        });
        form.addEventListener('submit', function () { sp_cs_draft.save(form); form.querySelector('[type=submit]').disabled = true; });
        if (draft) toggle(true);
    }
    Array.prototype.forEach.call(view.querySelectorAll('[data-cs-move]'), function (link) {
        link.addEventListener('click', function (event) { event.preventDefault(); window.open(link.href, 'boardmove', 'left=50, top=50, width=500, height=550, scrollbars=1'); });
    });
    Array.prototype.forEach.call(view.querySelectorAll('a.view_image'), function (link) { link.target = '_blank'; });
})();
</script>
