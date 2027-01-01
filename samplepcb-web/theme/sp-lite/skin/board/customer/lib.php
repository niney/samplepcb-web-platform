<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 고객센터 스킨 — Figma 2914:185209~187941, 2027-01-01. 게시판 다섯을 탭 하나로 묶어 보여 준다.
// 글쓰기 · 답글 · 비밀글 권한은 관리자 게시판 설정을 그대로 따른다(그누보드 저장 처리를 그대로 쓴다).
// 시안의 「댓글」은 그누보드의 답글(wr_reply)이다 — 목록에서는 질문에 묶어 [1] 로 세고, 상세에서는 질문 아래에 편다.
// 시안과 다르게 둔 것은 docs/FIGMA_PAGES.md 에 있다.
include_once(G5_THEME_PATH.'/inc/reviews_lib.php'); // sp_review_mask

// 탭에 쓰는 이름. 여기 없는 게시판에 이 스킨을 걸면 게시판 제목을 쓰고 탭은 그대로 보여 준다.
function sp_cs_tabs()
{
    return array('notice' => '공지사항', 'qa' => 'Q&amp;A', 'review' => '사용 후기', 'data' => '자료실', 'faq' => 'FAQ');
}

function sp_cs_title($board)
{
    $tabs = sp_cs_tabs();
    return isset($tabs[$board['bo_table']]) ? $tabs[$board['bo_table']] : get_text($board['bo_subject']);
}

function sp_cs_icon($name)
{
    $icons = array(
        'back'  => array(22, 27, 4, 'M16 3.5L6 13.5L16 23.5'),
        'edit'  => array(16, 16, 1.5, 'M7.5 2.6H3.4C3.1 2.6 2.8 2.7 2.6 2.9C2.4 3.1 2.3 3.4 2.3 3.7V11.9C2.3 12.2 2.4 12.5 2.6 12.7C2.8 12.9 3.1 13.1 3.4 13.1H11.6C11.9 13.1 12.2 12.9 12.4 12.7C12.6 12.5 12.8 12.2 12.8 11.9V7.8M11.2 2.3C11.5 2.1 11.8 2 12.1 2C12.4 2 12.7 2.1 13 2.3C13.2 2.6 13.3 2.9 13.3 3.2C13.3 3.5 13.2 3.9 13 4.1L7.7 9.3C7.6 9.5 7.4 9.6 7.2 9.6L5.3 10.1L5.7 8.1C5.7 7.9 5.8 7.7 6 7.6L11.2 2.3Z'),
        'eye'   => array(18, 18, 1.5, 'M1.6 9.3C1.5 9.1 1.5 8.9 1.6 8.7C2.2 7.3 3.2 6 4.5 5.1C5.8 4.2 7.4 3.8 9 3.8C10.6 3.8 12.2 4.2 13.5 5.1C14.8 6 15.9 7.3 16.5 8.7C16.5 8.9 16.5 9.1 16.5 9.3C15.9 10.7 14.8 12 13.5 12.9C12.2 13.8 10.6 14.3 9 14.3C7.4 14.3 5.8 13.8 4.5 12.9C3.2 12 2.2 10.7 1.6 9.3ZM11.3 9C11.3 10.2 10.2 11.3 9 11.3C7.8 11.3 6.8 10.2 6.8 9C6.8 7.8 7.8 6.8 9 6.8C10.2 6.8 11.3 7.8 11.3 9Z'),
        'file'  => array(18, 18, 1.5, 'M14.3 4.3C14.7 4.3 15 4.5 15.3 4.7C15.5 5 15.7 5.3 15.7 5.7V10.3C15.7 10.7 15.5 11 15.3 11.3C15 11.5 14.7 11.7 14.3 11.7H7C6.6 11.7 6.3 11.5 6.1 11.3C5.8 11 5.7 10.7 5.7 10.3V4.3C5.7 4 5.8 3.6 6.1 3.4C6.3 3.1 6.6 3 7 3H8.7C8.8 3 9 3 9.1 3.1C9.3 3.2 9.4 3.3 9.5 3.4L9.9 3.9C10 4.1 10.1 4.2 10.2 4.2C10.4 4.3 10.5 4.3 10.7 4.3H14.3ZM3 6.5C2.8 6.6 2.6 6.8 2.5 7C2.4 7.2 2.3 7.4 2.3 7.7V13.7C2.3 14 2.5 14.4 2.7 14.6C3 14.9 3.3 15 3.7 15H11C11.2 15 11.5 14.9 11.7 14.8C11.9 14.7 12 14.5 12.1 14.3'),
        'link'  => array(18, 18, 1.5, 'M7.3 5L8.3 4C8.8 3.6 9.4 3.3 10 3.1C10.6 3 11.3 3.1 11.9 3.4C12.5 3.6 13 4 13.4 4.5C13.7 5.1 13.9 5.7 13.9 6.3C13.9 7.2 13.6 8 13 8.7L12 9.7M8.7 13L7.7 14C7.2 14.4 6.6 14.7 6 14.9C5.4 15 4.7 14.9 4.1 14.6C3.5 14.4 3 14 2.6 13.5C2.3 12.9 2.1 12.3 2.1 11.7C2.1 10.8 2.4 10 3 9.3L4 8.3M6 11L10 7'),
        'lock'  => array(16, 16, 1.5, 'M3.3 7.8H12.7C13.4 7.8 14 8.4 14 9.2V13.8C14 14.6 13.4 15.2 12.7 15.2H3.3C2.6 15.2 2 14.6 2 13.8V9.2C2 8.4 2.6 7.8 3.3 7.8ZM4.7 7.8V5.2C4.7 4.3 5 3.4 5.6 2.8C6.3 2.2 7.1 1.8 8 1.8C8.9 1.8 9.7 2.2 10.4 2.8C11 3.4 11.3 4.3 11.3 5.2V7.8'),
        'pin'   => array(16, 20, 1.5, 'M6 10.6C6 10.9 5.9 11.1 5.8 11.3C5.7 11.5 5.5 11.7 5.3 11.8L4.1 12.4C3.8 12.5 3.7 12.7 3.5 12.9C3.4 13.1 3.3 13.4 3.3 13.6V14.1C3.3 14.3 3.4 14.5 3.5 14.6C3.7 14.7 3.8 14.8 4 14.8H12C12.2 14.8 12.3 14.7 12.5 14.6C12.6 14.5 12.7 14.3 12.7 14.1V13.6C12.7 13.4 12.6 13.1 12.5 12.9C12.3 12.7 12.2 12.5 11.9 12.4L10.7 11.8C10.5 11.7 10.3 11.5 10.2 11.3C10.1 11.1 10 10.9 10 10.6V8.1C10 7.9 10.1 7.8 10.2 7.6C10.3 7.5 10.5 7.4 10.7 7.4C11 7.4 11.4 7.3 11.6 7.1C11.9 6.8 12 6.5 12 6.1C12 5.8 11.9 5.4 11.6 5.2C11.4 4.9 11 4.8 10.7 4.8H5.3C5 4.8 4.6 4.9 4.4 5.2C4.1 5.4 4 5.8 4 6.1C4 6.5 4.1 6.8 4.4 7.1C4.6 7.3 5 7.4 5.3 7.4C5.5 7.4 5.7 7.5 5.8 7.6C5.9 7.8 6 7.9 6 8.1V10.6ZM8 14.8V18.1'),
        'reply' => array(18, 18, 2, 'M11.5 7.8L15.7 12L11.5 16.2M2.3 2.8V8.7C2.3 9.5 2.7 10.4 3.3 11C3.9 11.6 4.8 12 5.7 12H15.7'),
        'search' => array(20, 20, 2, 'M14.6 8.8A5.8 5.8 0 1 1 3 8.8A5.8 5.8 0 0 1 14.6 8.8ZM17.5 17.5L12.9 12.9'),
        'prev'  => array(18, 18, 1.5, 'M8.1 2.6L1.7 9L8.1 15.4M1.7 9H14.5'),
        'upload' => array(28, 28, 1.75, 'M14 18.5V4.5M8.5 9.5L14 4L19.5 9.5M4 18V21.5C4 22.9 5.1 24 6.5 24H21.5C22.9 24 24 22.9 24 21.5V18'),
        'close' => array(16, 16, 1.5, 'M4 4L12 12M12 4L4 12'),
        'next'  => array(18, 18, 1.5, 'M9.9 2.6L16.3 9L9.9 15.4M16.3 9H3.5'),
    );
    list($w, $h, $stroke, $path) = $icons[$name];
    return '<svg class="sp-cs-ico sp-cs-ico--'.$name.'" width="'.$w.'" height="'.$h.'" viewBox="0 0 '.$w.' '.$h.'" fill="none" stroke="currentColor" stroke-width="'.$stroke.'" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'.$path.'"/></svg>';
}

// 사이트 · 그룹 · 게시판 관리자가 쓴 글인가
function sp_cs_is_staff($row)
{
    global $config, $group, $board;
    return $row['mb_id'] !== '' && in_array($row['mb_id'], array($config['cf_admin'], $group['gr_admin'] ?? '', $board['bo_admin']), true);
}

// 작성자 이름: 관리자와 본인 글은 그대로, 나머지는 가운데를 가린다(별점 후기 /reviews 와 같은 규칙).
function sp_cs_name($row)
{
    global $member, $is_admin;
    $name = trim((string) $row['wr_name']);
    if ($name === '') $name = '고객';
    $open = $is_admin || sp_cs_is_staff($row) || ($row['mb_id'] !== '' && $row['mb_id'] === $member['mb_id']);
    return get_text($open ? $name : sp_review_mask($name));
}

// 분류가 둘 이상일 때만 고르는 줄과 제목 앞 [분류] 를 보여 준다(자료실은 분류가 하나뿐이다).
function sp_cs_categories($board)
{
    if (!$board['bo_use_category']) return array();
    $names = array_values(array_filter(array_map('trim', explode('|', (string) $board['bo_category_list'])), 'strlen'));
    return count($names) > 1 ? $names : array();
}

// 비회원이 쓸 수 없는 게시판이면 로그인으로 보냈다가 글쓰기로 돌아오게 한다. 회원도 못 쓰면 빈 값(단추 없음).
function sp_cs_write_href($board, $write_href)
{
    global $is_guest, $config;
    if ($write_href) return $write_href;
    if ($is_guest && $board['bo_write_level'] <= max(2, (int) $config['cf_register_level']))
        return G5_BBS_URL.'/login.php?url='.urlencode(G5_BBS_URL.'/write.php?bo_table='.$board['bo_table']);
    return '';
}

// 목록: 원글만 센다. 고정한 공지를 맨 앞에 두고 이어서 쪽을 나눈다(그누보드와 같은 순서).
// $search 는 코어 list.php 가 만든 찾기 조건이다(비밀글의 본문은 빠져 있다). 답글에 걸려도 그 질문을 보여 준다.
function sp_cs_list($board, $write_table, $page, $search)
{
    $rows = max(1, (int) $board['bo_page_rows']);
    $roots = "wr_is_comment = 0 and wr_reply = ''";
    $notices = array();

    if ($search) {
        $where = "{$roots} and wr_num in (select wr_num from {$write_table} where wr_is_comment = 0 and {$search})";
    } else {
        $ids = array_filter(array_map('intval', explode(',', (string) $board['bo_notice'])));
        if ($ids) {
            $in = implode(',', $ids);
            $result = sql_query(" select * from {$write_table} where wr_id in ({$in}) and {$roots} order by field(wr_id, {$in}) ");
            while ($row = sql_fetch_array($result)) $notices[] = $row;
        }
        $where = $roots;
        if ($notices) $where .= ' and wr_id not in ('.implode(',', array_column($notices, 'wr_id')).')';
    }

    $count = sql_fetch(" select count(*) as cnt from {$write_table} where {$where} ");
    $normal = (int) $count['cnt'];
    $total_page = max(1, (int) ceil((count($notices) + $normal) / $rows));
    $page = min(max(1, (int) $page), $total_page);
    $from = ($page - 1) * $rows;

    $list = array();
    foreach (array_slice($notices, $from, $rows) as $row) $list[] = $row + array('is_notice' => true);
    $left = $rows - count($list);
    if ($left > 0) {
        $skip = max(0, $from - count($notices));
        $result = sql_query(" select * from {$write_table} where {$where} order by wr_num, wr_reply limit {$skip}, {$left} ");
        for ($i = 0; $row = sql_fetch_array($result); $i++) $list[] = $row + array('is_notice' => false, 'num' => $normal - $skip - $i);
    }

    // 답글 수
    $replies = array();
    if ($list) {
        $nums = implode(',', array_map('intval', array_column($list, 'wr_num')));
        $result = sql_query(" select wr_num, count(*) as cnt from {$write_table} where wr_num in ({$nums}) and wr_is_comment = 0 and wr_reply <> '' group by wr_num ");
        while ($row = sql_fetch_array($result)) $replies[$row['wr_num']] = (int) $row['cnt'];
    }
    foreach ($list as &$row) $row['reply_count'] = isset($replies[$row['wr_num']]) ? $replies[$row['wr_num']] : 0;
    unset($row);

    return array('list' => $list, 'page' => $page, 'total_page' => $total_page);
}

// 쪽 번호: 다섯씩 보여 주고 화살표는 앞 · 뒤 쪽으로 간다.
function sp_cs_paging($page, $total_page, $url)
{
    if ($total_page < 2) return '';
    $start = max(1, min($page - 2, $total_page - 4));
    $arrow = function ($to, $label, $on) use ($url) {
        $svg = '<svg width="10" height="14" viewBox="0 0 10 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'.($label === '이전 쪽' ? 'M8 2L2 7L8 12' : 'M2 2L8 7L2 12').'"/></svg>';
        return $on ? '<a href="'.$url.$to.'" aria-label="'.$label.'">'.$svg.'</a>' : '<span class="is-off" aria-hidden="true">'.$svg.'</span>';
    };
    $html = $arrow($page - 1, '이전 쪽', $page > 1);
    for ($i = $start; $i <= min($total_page, $start + 4); $i++)
        $html .= $i === $page ? '<strong aria-current="page">'.$i.'</strong>' : '<a href="'.$url.$i.'">'.$i.'</a>';
    $html .= $arrow($page + 1, '다음 쪽', $page < $total_page);
    return '<nav class="sp-cs-paging" aria-label="쪽 번호">'.$html.'</nav>';
}

// 질문에 달린 답글을 쓴 차례대로
function sp_cs_replies($write, $write_table)
{
    $list = array();
    $num = (int) $write['wr_num'];
    $result = sql_query(" select * from {$write_table} where wr_num = '{$num}' and wr_is_comment = 0 and wr_reply <> '' order by wr_datetime, wr_id ");
    while ($row = sql_fetch_array($result)) $list[] = $row;
    return $list;
}

function sp_cs_content($row)
{
    $html = strpos($row['wr_option'], 'html1') !== false ? 1 : (strpos($row['wr_option'], 'html2') !== false ? 2 : 0);
    return get_view_thumbnail(conv_content($row['wr_content'], $html));
}

function sp_cs_date($datetime)
{
    return str_replace('-', '.', substr($datetime, 0, 10)).'&nbsp; '.substr($datetime, 11, 8);
}

// 첨부한 그림은 본문 위에 보여 준다
function sp_cs_images($files)
{
    $html = '';
    foreach ($files as $key => $file) if (is_int($key) && !empty($file['view'])) $html .= '<p>'.get_file_thumbnail($file).'</p>';
    return $html;
}

// 첨부 파일(그림은 본문에 보이므로 뺀다)과 링크
function sp_cs_attachments($files, $links = array())
{
    $html = '';
    foreach ($files as $key => $file) {
        if (!is_int($key) || empty($file['source']) || !empty($file['view'])) continue;
        $html .= '<li><a href="'.$file['href'].'">'.sp_cs_icon('file').'<span>'.$file['source'].' ('.$file['size'].')</span></a>'
            .'<small>'.number_format($file['download']).'회 다운로드 <i>'.sp_cs_date($file['datetime']).'</i></small></li>';
    }
    foreach ($links as $link) $html .= '<li><a href="'.$link['href'].'" target="_blank" rel="noopener nofollow">'.sp_cs_icon('link').'<span>'.$link['text'].'</span></a></li>';
    return $html ? '<ul class="sp-cs-files">'.$html.'</ul>' : '';
}

// 저장이 막히면(연속 쓰기 등) 그누보드가 쓰던 화면을 새로 열어 글이 사라진다. 저장할 때 적어 두었다가 되돌아오면 다시 넣는다.
function sp_cs_draft_js()
{
    return <<<'JS'
var sp_cs_draft = {
    id: function (f) { return [f.bo_table.value, f.w.value, f.wr_id.value].join(':'); },
    save: function (f) {
        var files = Array.prototype.filter.call(f.querySelectorAll('[name="bf_file[]"]'), function (input) { return input.files.length; }).length;
        try { sessionStorage.setItem('sp-cs-draft', JSON.stringify([this.id(f), f.wr_subject.value, f.wr_content.value, files])); } catch (e) {}
    },
    load: function (f) {
        try {
            var draft = JSON.parse(sessionStorage.getItem('sp-cs-draft'));
            sessionStorage.removeItem('sp-cs-draft');
            if (!f || !draft || draft[0] !== this.id(f) || location.hash) return false;
            f.wr_subject.value = draft[1];
            f.wr_content.value = draft[2];
            return { files: draft[3] };
        } catch (e) { return false; }
    }
};

JS;
}

function sp_cs_crumb()
{
    return '<ol class="sp-cs-crumb"><li><a href="'.G5_URL.'/">Home</a></li><li><a href="'.get_pretty_url('notice').'">고객센터</a></li></ol>';
}
