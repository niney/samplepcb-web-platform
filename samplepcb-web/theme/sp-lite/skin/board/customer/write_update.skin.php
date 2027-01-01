<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 답글을 저장하면 답글 혼자 있는 화면이 아니라 질문으로 돌아간다(코어 write_update.php 가 저장 뒤에 부른다).
function sp_cs_move_url($url, $board, $wr_id)
{
    global $g5;
    $table = $g5['write_prefix'].$board['bo_table'];
    $row = sql_fetch(" select wr_num, wr_reply from {$table} where wr_id = '".(int) $wr_id."' ");
    if (empty($row['wr_reply'])) return $url;
    $root = sql_fetch(" select wr_id from {$table} where wr_num = '".(int) $row['wr_num']."' and wr_reply = '' and wr_is_comment = 0 ");
    return empty($root['wr_id']) ? $url : get_pretty_url($board['bo_table'], $root['wr_id']).'#reply-'.(int) $wr_id;
}
add_replace('write_update_move_url', 'sp_cs_move_url', G5_HOOK_DEFAULT_PRIORITY, 3);
