<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

// add_stylesheet('css 구문', 출력순서); 숫자가 작을 수록 먼저 출력됨
add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css">', 20);
?>

<!-- 회원가입약관 동의 시작 { -->
<!-- Figma: Samplepcb_Web › 일반고객_회원가입_약관동의 (node 2914:155274) — 시안과 다르게 둔 것은 docs/FIGMA_PAGES.md -->
<div id="mb_register" class="mbskin">
    <div class="mb_reg_card">
        <div class="mb_reg_visual" aria-hidden="true">
            <img class="mb_reg_visual__photo" src="<?php echo $member_skin_url ?>/img/register-hero.webp" alt="">
            <p class="mb_reg_visual__title">회원 가입</p>
        </div>

        <div class="mb_reg_panel">
            <div class="mb_reg_head">
                <h2>회원가입 약관동의</h2>
                <p>샘플피씨비 서비스 이용을 위해 약관에 동의해 주세요.</p>
            </div>

            <form name="fregister" id="fregister" action="<?php echo $register_action_url ?>" onsubmit="return fregister_submit(this);" method="POST" autocomplete="off">
                <?php include __DIR__.'/register_agree.inc.php'; ?>
                <button type="submit" class="mb_reg_submit">다음</button>
            </form>
        </div>
    </div>

    <script>
    function fregister_submit(f)
    {
        return spRegisterAgreed(f);
    }
    </script>
</div>
<!-- } 회원가입 약관 동의 끝 -->
