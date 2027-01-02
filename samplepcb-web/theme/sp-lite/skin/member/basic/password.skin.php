<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 비밀글을 열거나 비회원이 쓴 글을 고치고 지울 때 나오는 화면. 확인은 코어(password_check.php 등)가 한다.
$delete_str = $w == 'x' ? '댓' : '';
if ($w == 'u') $g5['title'] = $delete_str.'글 수정';
elseif ($w == 'd' || $w == 'x') $g5['title'] = $delete_str.'글 삭제';

add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 0);

$sp_secret = $w == 's' || $w == 'sc';
$sp_by_member = !empty($write['mb_id']);
// 회원이 쓴 비밀글은 로그인한 다른 회원에게 비밀번호를 물어도 소용이 없어 알리기만 한다.
$sp_ask = !($sp_secret && $sp_by_member && $is_member);
if (!$sp_secret) $sp_text = '글을 쓸 때 넣은 비밀번호를 입력해 주세요.';
elseif (!$sp_by_member) $sp_text = '글쓴이와 관리자만 볼 수 있습니다.<br>글을 쓸 때 넣은 비밀번호를 입력해 주세요.';
elseif ($is_member) $sp_text = '글쓴이와 관리자만 볼 수 있습니다.';
else $sp_text = '글쓴이와 관리자만 볼 수 있습니다.<br>내가 쓴 글이면 로그인하거나 비밀번호를 입력해 주세요.';
?>
<div id="pw_confirm" class="sp-pw">
    <div class="pw_card">
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18H31C32.7 18 34 19.3 34 21V32C34 33.7 32.7 35 31 35H9C7.3 35 6 33.7 6 32V21C6 19.3 7.3 18 9 18ZM12 18V12C12 7.6 15.6 4 20 4C24.4 4 28 7.6 28 12V18"/></svg>
        <h1><?php echo $sp_secret ? '비밀글입니다' : $g5['title']; ?></h1>
        <p><?php echo $sp_text; ?></p>
        <?php if ($sp_ask) { ?>
        <form name="fboardpassword" class="pw_row" action="<?php echo $action; ?>" method="post">
            <?php foreach (array('w' => $w, 'bo_table' => $bo_table, 'wr_id' => $wr_id, 'comment_id' => $comment_id, 'sfl' => $sfl, 'stx' => $stx, 'page' => $page) as $sp_k => $sp_v) { ?><input type="hidden" name="<?php echo $sp_k; ?>" value="<?php echo $sp_v; ?>"><?php } ?>
            <input type="password" name="wr_password" required maxlength="20" placeholder="비밀번호" aria-label="비밀번호" autocomplete="current-password">
            <button type="submit">확인</button>
        </form>
        <?php } ?>
        <p class="pw_links">
            <?php if ($sp_secret && $sp_by_member && $is_guest) { ?><a href="<?php echo G5_BBS_URL.'/login.php?url='.urlencode(G5_BBS_URL.'/board.php?bo_table='.$bo_table.'&wr_id='.$wr_id); ?>">로그인</a><?php } ?>
            <a href="<?php echo $return_url; ?>"><?php echo $w == 's' ? '목록으로' : '돌아가기'; ?></a>
        </p>
    </div>
</div>
