<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
// 다른 회원의 자기소개(작은 창). 정보공개를 켠 회원끼리만 열린다(코어 bbs/profile.php).
// 포인트 · 회원등급 · 최종접속일은 다른 회원이 볼 이유가 없어 보여 주지 않는다(사용자 결정 2027-01-02). 모양은 style.css 의 .sp-win
add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 0);
$sp_nick = get_text($mb['mb_nick']);
$sp_self = $member['mb_id'] === $mb['mb_id'];
?>
<div class="sp-win sp-win--profile">
    <header>
        <?php echo get_member_profile_img($mb['mb_id']); ?>
        <div><h1><?php echo $sp_nick; ?></h1><p><?php echo str_replace('-', '.', substr($mb['mb_datetime'], 0, 10)); ?> 가입</p></div>
    </header>
    <section aria-label="자기소개"><?php echo $mb['mb_profile'] ? $mb_profile : '<p class="sp-win__none">아직 소개 글이 없습니다.</p>'; ?></section>
    <?php if ($mb_homepage) { ?><p class="sp-win__link"><b>홈페이지</b><a href="<?php echo $mb_homepage; ?>" target="_blank" rel="noopener nofollow"><?php echo $mb_homepage; ?></a></p><?php } ?>
    <p class="sp-win__buttons">
        <button type="button" onclick="window.close();">닫기</button>
        <?php if (!$sp_self && !sp_site_hidden('screen', 'memo')) { ?><a href="<?php echo G5_BBS_URL.'/memo_form.php?me_recv_mb_id='.$mb['mb_id']; ?>">쪽지 보내기</a><?php } ?>
        <?php if (!$sp_self) { ?><a class="is-main" href="<?php echo G5_BBS_URL.'/formmail.php?mb_id='.$mb['mb_id'].'&amp;name='.urlencode($mb['mb_nick']); ?>">메일 보내기</a><?php } ?>
    </p>
</div>
