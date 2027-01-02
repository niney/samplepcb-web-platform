<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
include_once($board_skin_path.'/lib.php');
add_stylesheet('<link rel="stylesheet" href="'.$board_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 10);

// 코어가 만든 $list 는 답글도 한 줄로 세므로 쓰지 않고 원글만 다시 읽는다.
$sp_cs    = sp_cs_list($board, $write_table, $page, $sql_search);
$sp_cats  = sp_cs_categories($board);
$sp_write = sp_cs_write_href($board, $write_href);
$sp_sfl   = in_array($sfl, array('wr_content', 'wr_subject||wr_content'), true) ? $sfl : 'wr_subject';
$sp_url   = function ($wr_id) use ($bo_table, $qstr, $sp_cs) { return get_pretty_url($bo_table, $wr_id, $qstr.($sp_cs['page'] > 1 ? '&amp;page='.$sp_cs['page'] : '')); };
?>
<div class="sp-cs">
    <?php echo sp_cs_crumb(); ?>
    <div class="sp-cs-body">
        <h1 class="sp-cs-title">고객센터</h1>
        <nav class="sp-cs-tabs" aria-label="고객센터">
            <?php foreach (sp_cs_tabs() as $sp_k => $sp_v) { if (sp_site_hidden('board', $sp_k)) continue; ?><a href="<?php echo get_pretty_url($sp_k); ?>"<?php echo $sp_k === $bo_table ? ' class="is-active" aria-current="page"' : ''; ?>><?php echo $sp_v; ?></a><?php } ?>
        </nav>

        <div class="sp-cs-tools">
            <?php if ($sp_cats) { ?>
            <nav class="sp-cs-cats" aria-label="분류">
                <a href="<?php echo get_pretty_url($bo_table); ?>"<?php echo $sca === '' ? ' class="is-active"' : ''; ?>>전체</a>
                <?php foreach ($sp_cats as $sp_v) { ?><a href="<?php echo get_pretty_url($bo_table, '', 'sca='.urlencode($sp_v)); ?>"<?php echo $sca === $sp_v ? ' class="is-active"' : ''; ?>><?php echo get_text($sp_v); ?></a><?php } ?>
            </nav>
            <?php } ?>
            <form class="sp-cs-search" method="get" action="<?php echo G5_BBS_URL; ?>/board.php" role="search">
                <input type="hidden" name="bo_table" value="<?php echo $bo_table; ?>">
                <?php if ($sca !== '') { ?><input type="hidden" name="sca" value="<?php echo get_text($sca); ?>"><?php } ?>
                <input type="hidden" name="sop" value="and">
                <select name="sfl" aria-label="찾을 곳"><?php foreach (array('wr_subject' => '제목', 'wr_content' => '내용', 'wr_subject||wr_content' => '제목+내용') as $sp_k => $sp_v) { ?><option value="<?php echo $sp_k; ?>"<?php echo $sp_sfl === $sp_k ? ' selected' : ''; ?>><?php echo $sp_v; ?></option><?php } ?></select>
                <span class="sp-cs-search__box"><input type="search" name="stx" value="<?php echo $stx; ?>" maxlength="40" placeholder="검색어를 입력해 주세요" aria-label="검색어"><button type="submit" aria-label="찾기"><?php echo sp_cs_icon('search'); ?></button></span>
            </form>
            <?php if ($sp_write || $admin_href) { ?>
            <p class="sp-cs-tools__right">
                <?php if ($admin_href) { ?><a class="sp-cs-btn" href="<?php echo $admin_href; ?>">게시판 설정</a><?php } ?>
                <?php if ($sp_write) { ?><a class="sp-cs-btn sp-cs-btn--blue" href="<?php echo $sp_write; ?>">글쓰기</a><?php } ?>
            </p>
            <?php } ?>
        </div>

        <table class="sp-cs-table">
            <caption class="sound_only"><?php echo sp_cs_title($board); ?> 목록</caption>
            <thead><tr><th scope="col">번호</th><th scope="col">제목</th><th scope="col">작성자</th><th scope="col">조회</th><th scope="col">날짜</th></tr></thead>
            <tbody>
                <?php foreach ($sp_cs['list'] as $sp_row) { $sp_secret = strpos($sp_row['wr_option'], 'secret') !== false; ?>
                <tr>
                    <td class="sp-cs-table__no"><?php echo $sp_row['is_notice'] ? '<b class="sp-cs-badge">공지</b>' : $sp_row['num']; ?></td>
                    <td class="sp-cs-table__subject"><a href="<?php echo $sp_url($sp_row['wr_id']); ?>">
                        <?php if ($sp_row['is_notice']) echo sp_cs_icon('pin'); if ($sp_secret) echo sp_cs_icon('lock').'<span class="sound_only">비밀글</span>'; ?>
                        <span class="sp-cs-table__text"><?php if ($sp_cats && $sp_row['ca_name'] !== '') echo '['.get_text($sp_row['ca_name']).'] '; echo get_text($sp_row['wr_subject']); ?></span>
                        <?php if ($sp_row['wr_file']) echo sp_cs_icon('file').'<span class="sound_only">첨부 파일 있음</span>'; if ($sp_row['wr_link1'] || $sp_row['wr_link2']) echo sp_cs_icon('link').'<span class="sound_only">링크 있음</span>'; ?>
                        <?php if ($sp_row['reply_count']) { ?><em><span class="sound_only">댓글 </span>[<?php echo $sp_row['reply_count']; ?>]</em><?php } ?>
                    </a></td>
                    <td class="sp-cs-table__name"><?php echo sp_cs_name($sp_row); ?></td>
                    <td class="sp-cs-table__hit"><span>조회 </span><?php echo $sp_row['wr_hit']; ?></td>
                    <td class="sp-cs-table__date"><?php echo str_replace('-', '.', substr($sp_row['wr_datetime'], 0, 10)); ?></td>
                </tr>
                <?php } ?>
                <?php if (!$sp_cs['list']) { ?><tr><td colspan="5" class="sp-cs-table__empty"><?php echo ($stx !== '' || $sca !== '') ? '찾는 글이 없습니다.' : '등록된 글이 없습니다.'; ?></td></tr><?php } ?>
            </tbody>
        </table>
        <?php echo sp_cs_paging($sp_cs['page'], $sp_cs['total_page'], get_pretty_url($bo_table, '', $qstr.'&amp;page=')); ?>
    </div>
</div>
