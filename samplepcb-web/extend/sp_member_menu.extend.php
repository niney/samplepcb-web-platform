<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

// 회원끼리 쓰는 화면을 정리한다 — 이름 메뉴와 회원 메일.
//
// 회원 이름을 누르면 나오는 메뉴(쪽지보내기 · 메일보내기 · 자기소개 …)를 정리한다.
// - 정보공개를 켠 회원끼리만 보여 준다. 코어는 누구에게나 보여 주고, 누르면 「정보공개를 하지 않았습니다」로 거절한다.
// - 「사용 안 함」 화면(게시판 관리)으로 가는 항목은 뺀다.
// 최고관리자가 보는 것은 그대로 둔다. 모양은 theme/sp-lite/css/default.css 의 .sv_wrap.
function sp_member_menu($items, $data)
{
    global $member, $is_admin;
    if ($is_admin === 'super') return $items;

    $id = isset($data['mb_id']) ? (string) $data['mb_id'] : '';
    $target = $id !== '' && !empty($member['mb_id']) && $member['mb_id'] !== $id && !empty($member['mb_open']) ? get_member($id, 'mb_id, mb_open, mb_leave_date, mb_intercept_date', true) : array();
    $open = !empty($target['mb_open']) && empty($target['mb_leave_date']) && empty($target['mb_intercept_date']);

    $menus = $open ? $items['menus'] : array();
    if (sp_site_is_off('screen', 'memo')) unset($menus['memo']);
    if (sp_site_is_off('screen', 'member-mail')) unset($menus['email'], $menus['profile']);
    if (sp_site_is_off('screen', 'new-posts')) unset($menus['search_all']);
    $items['menus'] = $menus;
    unset($items['name_tag']['profile_image']); // 쪽지 화면은 사진을 따로 보여 준다
    if (!$menus) { // 누를 것이 없으면 이름만
        $items['name_tag_open'] = '<span>';
        $items['name_tag_close'] = '</span>';
    }
    if (!$items['name_tag']) $items['name_tag'] = array('name' => $data['name']);
    return $items;
}
add_replace('member_sideview_items', 'sp_member_menu', G5_HOOK_DEFAULT_PRIORITY, 2);

// 회원 메일은 글로만 보낸다 — 화면에서 형식 고르기를 뺐고(formmail.skin.php), 여기서는 직접 보낸 요청도 글로 바꾼다.
// 코어는 글 형식이어도 태그를 그대로 실어, 본문의 <…> 가 사라지거나 꾸민 메일이 된다.
function sp_member_mail_text()
{
    global $content, $type;
    if (basename($_SERVER['SCRIPT_NAME']) !== 'formmail_send.php') return;
    $type = 0;
    $content = is_string($content) ? htmlspecialchars($content, ENT_NOQUOTES, 'UTF-8') : '';
    // 첨부를 잠시 두는 폴더 — 없으면 코어가 알리지 않고 첨부를 뺀 채 보낸다.
    if (!is_dir(G5_DATA_PATH.'/tmp')) { @mkdir(G5_DATA_PATH.'/tmp', G5_DIR_PERMISSION); @chmod(G5_DATA_PATH.'/tmp', G5_DIR_PERMISSION); }
}
add_event('common_header', 'sp_member_mail_text');
