<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

// add_stylesheet('css 구문', 출력순서); 숫자가 작을 수록 먼저 출력됨
add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css">', 20);
?>

<!-- 회원가입결과 시작 { -->
<div id="mb_register" class="mbskin sp-done">
    <div class="mb_reg_card">
        <div class="mb_reg_visual" aria-hidden="true">
            <img class="mb_reg_visual__photo" src="<?php echo $member_skin_url ?>/img/register-hero.webp" alt="">
            <p class="mb_reg_visual__title">회원 가입</p>
        </div>

        <div class="mb_reg_panel">
            <div class="mb_reg_head">
                <h2>회원가입이 완료되었습니다</h2>
                <p><strong><?php echo get_text($mb['mb_name']); ?></strong>님, 샘플피씨비에 가입해 주셔서 감사합니다.</p>
            </div>

            <dl class="sp-done__info">
                <div><dt>아이디</dt><dd><?php echo get_text($mb['mb_id']); ?></dd></div>
                <?php if ($mb['mb_email'] !== $mb['mb_id']) { ?>
                <div><dt>이메일</dt><dd><?php echo get_text($mb['mb_email']); ?></dd></div>
                <?php } ?>
            </dl>

            <?php if (is_use_email_certify()) { ?>
            <p class="sp-done__note">위 이메일 주소로 인증메일을 보냈습니다. 메일의 안내에 따라 인증을 마치면 사이트를 이용할 수 있습니다. 메일이 오지 않으면 고객센터로 문의해 주세요.</p>
            <?php } ?>
            <p class="sp-done__note">비밀번호는 암호화해 저장하므로 아무도 알 수 없습니다. 잊으셨다면 로그인 화면의 「비밀번호 초기화」로 다시 정할 수 있습니다.</p>

            <a href="<?php echo G5_URL ?>/" class="mb_reg_submit">메인으로</a>
        </div>
    </div>
</div>
<!-- } 회원가입결과 끝 -->
