<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css?ver='.G5_CSS_VER.'">', 0);

if($config['cf_cert_use'] && ($config['cf_cert_simple'] || $config['cf_cert_hp'])) { ?>
    <script src="<?php echo get_versioned_asset_url(G5_JS_URL.'/certify.js'); ?>"></script>
<?php } ?>

<!-- 회원정보 찾기 시작 { -->
<!-- 시안은 없다. 비밀글 확인(password.skin.php)과 같은 카드 — 모양은 style.css 의 .sp-pw -->
<div id="find_info" class="sp-pw sp-pw--page">
    <div class="pw_card">
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 8H32C34.2 8 36 9.8 36 12V28C36 30.2 34.2 32 32 32H8C5.8 32 4 30.2 4 28V12C4 9.8 5.8 8 8 8ZM5 11L20 22L35 11"/></svg>
        <h1>비밀번호 찾기</h1>
        <p>가입할 때 쓴 이메일 주소를 적어 주세요.<br>아이디와 새 비밀번호를 메일로 보내 드립니다.</p>
        <form name="fpasswordlost" class="pw_form" action="<?php echo $action_url ?>" onsubmit="return fpasswordlost_submit(this);" method="post" autocomplete="off">
            <input type="hidden" name="cert_no" value="">
            <label for="mb_email">이메일</label>
            <input type="email" name="mb_email" id="mb_email" required class="required" placeholder="name@example.com" autocomplete="email">
            <?php echo captcha_html(); ?>
            <button type="submit">메일 보내기</button>
        </form>
        <?php if($config['cf_cert_use'] != 0 && $config['cf_cert_find'] != 0) { ?>
        <div class="pw_form">
            <span class="pw_or">또는</span>
            <?php if(!empty($config['cf_cert_simple'])) { ?>
            <button type="button" id="win_sa_kakao_cert" class="pw_line win_sa_cert" data-type="">간편인증으로 찾기</button>
            <?php } if(!empty($config['cf_cert_hp'])) { ?>
            <button type="button" id="win_hp_cert" class="pw_line">휴대폰 본인확인으로 찾기</button>
            <?php } ?>
        </div>
        <?php } ?>
        <p class="pw_links"><a href="<?php echo G5_BBS_URL; ?>/login.php">로그인</a><a href="<?php echo G5_BBS_URL; ?>/register.php">회원가입</a></p>
    </div>
</div>
<script>    
$(function() {
    $("#reg_zip_find").css("display", "inline-block");
    var pageTypeParam = "pageType=find";

	<?php if($config['cf_cert_use'] && $config['cf_cert_simple']) { ?>
	// TOSS 간편인증
	var url = "<?php echo G5_INICERT_URL; ?>/ini_request.php";
	var type = "";    
    var params = "";
    var request_url = "";
    
	
	$(".win_sa_cert").click(function() {
		type = $(this).data("type");
		params = "?directAgency=" + type + "&" + pageTypeParam;
        request_url = url + params;
        call_sa(request_url);
	});
    <?php } ?>
    <?php if($config['cf_cert_use'] && $config['cf_cert_hp']) { ?>
    // 휴대폰인증
    var params = "";
    $("#win_hp_cert").click(function() {
        params = "?" + pageTypeParam;
        <?php     
        switch($config['cf_cert_hp']) {
            case 'kcp':
                $cert_url = G5_KCPCERT_URL.'/kcpcert_form.php';
                $cert_type = 'kcp-hp';
                break;
            case 'kcp_v2':
                $cert_url = G5_KCPCERT_V2_URL.'/kcpcert_form.php';
                $cert_type = 'kcp_v2-hp';
                break;
            case 'lg':
                $cert_url = G5_LGXPAY_URL.'/AuthOnlyReq.php';
                $cert_type = 'lg-hp';
                break;
            default:
                echo 'alert("기본환경설정에서 휴대폰 본인확인 설정을 해주십시오");';
                echo 'return false;';
                break;
        }
        ?>
        
        certify_win_open("<?php echo $cert_type; ?>", "<?php echo $cert_url; ?>"+params);
        return;
    });
    <?php } ?>
});
function fpasswordlost_submit(f)
{
    <?php echo chk_captcha_js();  ?>

    return true;
}
</script>
<!-- } 회원정보 찾기 끝 -->