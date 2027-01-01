<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

/*
 * 회원가입 정보 입력(개인 · 기업) — register_form.skin.php 가 새로 가입할 때(w='') 부른다.
 * Figma: Samplepcb_Web › 일반고객_회원가입_개인(2914:154763 · 155165) · 기업(2914:154882 · 155022)
 *
 * 개인은 한 화면, 기업은 기본 정보 → 회사 정보 두 단계다. 단계는 화면에서만 나누고 한 번에 보낸다.
 * 저장은 코어(bbs/register_form_update.php) + extend/sp_register_join.extend.php — 칸 이름을 바꾸면 거기도 같이 고친다.
 * 받는 칸을 더하거나 빼면 약관동의 화면의 개인정보 표(register_agree.inc.php)도 고친다.
 * 시안과 다르게 둔 것은 docs/FIGMA_PAGES.md.
 */
add_stylesheet('<link rel="stylesheet" href="'.$member_skin_url.'/style.css">', 20);
add_javascript('<script src="'.$member_skin_url.'/register_join.js"></script>', 20);
add_javascript(G5_POSTCODE_JS, 0);

// 글 입력 칸 하나. $rule = register_join.js 의 검사 이름, $required = 비었을 때 안내(없으면 선택 칸)
$sp_field = function ($name, $label, $placeholder, $required = '', $attrs = '', $hint = '') {
    ?>
    <div class="sp-field">
        <label for="sp_<?php echo $name; ?>"><?php echo $label; ?><?php if ($required === '') { ?> <small>(선택)</small><?php } ?></label>
        <input id="sp_<?php echo $name; ?>" name="<?php echo $name; ?>" placeholder="<?php echo $placeholder; ?>" aria-describedby="sp_<?php echo $name; ?>_msg"<?php if ($required !== '') { ?> data-required="<?php echo $required; ?>"<?php } ?> <?php echo strpos($attrs, 'type=') === false ? 'type="text" ' : ''; ?><?php echo strpos($attrs, 'maxlength=') === false ? 'maxlength="100" ' : ''; ?><?php echo $attrs; ?>>
        <p class="sp-field__msg" id="sp_<?php echo $name; ?>_msg" data-hint="<?php echo $hint; ?>"><?php echo $hint; ?></p>
    </div>
    <?php
};

// 글 입력 칸 + 첨부 단추
$sp_attach = function ($name, $label, $placeholder, $required, $attrs, $file, $file_required, $hint) {
    ?>
    <div class="sp-field sp-field--attach">
        <label for="sp_<?php echo $name; ?>"><?php echo $label; ?><?php if ($required === '') { ?> <small>(선택)</small><?php } ?></label>
        <div class="sp-field__row">
            <input type="text" id="sp_<?php echo $name; ?>" name="<?php echo $name; ?>" placeholder="<?php echo $placeholder; ?>" aria-describedby="sp_<?php echo $name; ?>_msg"<?php if ($required !== '') { ?> data-required="<?php echo $required; ?>"<?php } ?> <?php echo $attrs; ?>>
            <label class="sp-attach">
                <input type="file" id="sp_<?php echo $file; ?>" name="<?php echo $file; ?>" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf" aria-describedby="sp_<?php echo $file; ?>_msg"<?php if ($file_required !== '') { ?> data-required="<?php echo $file_required; ?>"<?php } ?>>
                <span class="sound_only"><?php echo $label; ?> 서류 </span><span class="sp-attach__label">첨부</span>
            </label>
        </div>
        <p class="sp-field__msg" id="sp_<?php echo $name; ?>_msg" data-hint=""></p>
        <p class="sp-field__msg" id="sp_<?php echo $file; ?>_msg" data-hint="<?php echo $hint; ?>"><?php echo $hint; ?></p>
    </div>
    <?php
};

// 국내(우편번호 검색) · 해외(직접 입력) 주소. $zip~$jibeon 은 win_zip() 이 채우는 칸 이름
$sp_address = function ($legend, $type, $zip, $addr, $jibeon, $overseas) {
    ?>
    <fieldset class="sp-field sp-address" data-address>
        <legend><?php echo $legend; ?> <small>(선택)</small></legend>
        <div class="sp-radios">
            <label><input type="radio" name="<?php echo $type; ?>" value="domestic"> 국내</label>
            <label><input type="radio" name="<?php echo $type; ?>" value="overseas"> 해외</label>
        </div>
        <div class="sp-address__fields" data-address-type="domestic" hidden>
            <div class="sp-field__row">
                <input type="text" name="<?php echo $zip; ?>" placeholder="우편번호" aria-label="우편번호" maxlength="6" readonly>
                <button type="button" class="sp-btn-sm" onclick="win_zip('fregisterform', '<?php echo $zip; ?>', '<?php echo $addr; ?>1', '<?php echo $addr; ?>2', '<?php echo $addr; ?>3', '<?php echo $jibeon; ?>');">주소 검색</button>
            </div>
            <input type="text" name="<?php echo $addr; ?>1" placeholder="기본 주소" aria-label="기본 주소" maxlength="200" readonly>
            <input type="text" name="<?php echo $addr; ?>2" placeholder="상세 주소" aria-label="상세 주소" maxlength="100">
            <input type="hidden" name="<?php echo $addr; ?>3">
            <input type="hidden" name="<?php echo $jibeon; ?>">
        </div>
        <div class="sp-address__fields" data-address-type="overseas" hidden>
            <input type="text" name="<?php echo $overseas; ?>addr" placeholder="Address" aria-label="Address" maxlength="200">
            <div class="sp-address__cols">
                <input type="text" name="<?php echo $overseas; ?>city" placeholder="City" aria-label="City" maxlength="80">
                <input type="text" name="<?php echo $overseas; ?>state" placeholder="State" aria-label="State" maxlength="80">
                <input type="text" name="<?php echo $overseas; ?>zip" placeholder="ZIP Code" aria-label="ZIP Code" maxlength="20">
            </div>
            <input type="text" name="<?php echo $overseas; ?>country" placeholder="Country" aria-label="Country" maxlength="80">
        </div>
    </fieldset>
    <?php
};
?>

<!-- 회원가입 정보 입력 시작 { -->
<div id="mb_register" class="mbskin sp-join" data-type="personal" data-step="1">
    <div class="mb_reg_card">
        <div class="mb_reg_visual" aria-hidden="true">
            <img class="mb_reg_visual__photo" src="<?php echo $member_skin_url ?>/img/register-hero.webp" alt="">
            <p class="mb_reg_visual__title">회원 가입</p>
            <div class="sp-steps">
                <p class="sp-steps__type"><img src="<?php echo $member_skin_url ?>/img/type-corporate-on.png" width="20" height="20" alt="">기업</p>
                <ol>
                    <li><span class="sp-steps__no">1</span><small>STEP 1</small>기본 정보</li>
                    <li><span class="sp-steps__no">2</span><small>STEP 2</small>회사 정보</li>
                </ol>
            </div>
        </div>

        <div class="mb_reg_panel">
            <h2 class="sound_only">회원가입 정보 입력</h2>

            <form name="fregisterform" id="fregisterform" action="<?php echo $register_action_url ?>" onsubmit="return fregisterform_submit(this);" method="post" enctype="multipart/form-data" novalidate>
                <input type="hidden" name="w" value="">
                <input type="hidden" name="url" value="<?php echo $urlencode ?>">
                <input type="hidden" name="agree" value="<?php echo $agree ?>">
                <input type="hidden" name="agree2" value="<?php echo $agree2 ?>">
                <input type="hidden" name="cert_type" value="">
                <input type="hidden" name="cert_no" value="">

                <div class="sp-join__step" data-join-step="1">
                    <fieldset class="sp-types">
                        <legend class="sound_only">회원 구분</legend>
                        <label><input type="radio" name="member_type" value="personal" checked><i class="sp-types__ico sp-types__ico--personal" aria-hidden="true"></i>개인</label>
                        <label><input type="radio" name="member_type" value="corporate"><i class="sp-types__ico sp-types__ico--corporate" aria-hidden="true"></i>기업</label>
                    </fieldset>

                    <div class="sp-field">
                        <label for="reg_mb_id">아이디</label>
                        <div class="sp-field__row">
                            <input type="email" name="mb_id" id="reg_mb_id" maxlength="100" placeholder="이메일 주소를 입력하세요." autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="reg_mb_id_msg" data-required="아이디로 쓸 이메일 주소를 입력해 주세요.">
                            <button type="button" class="sp-btn-sm" id="sp_id_check">중복 확인</button>
                        </div>
                        <p class="sp-field__msg" id="reg_mb_id_msg" data-hint=""></p>
                    </div>

                    <div class="sp-cols">
                        <?php
                        $sp_field('mb_password', '비밀번호', '비밀번호를 입력하세요.', '비밀번호를 입력해 주세요.', 'type="password" maxlength="20" autocomplete="new-password" data-rule="password"', '영문과 숫자를 포함해 8~20자로 입력해 주세요.');
                        $sp_field('mb_password_re', '비밀번호 확인', '비밀번호를 다시 입력해 주세요.', '비밀번호를 한 번 더 입력해 주세요.', 'type="password" maxlength="20" autocomplete="new-password" data-rule="password_re"');
                        ?>
                    </div>

                    <?php $sp_field('mb_name', '성명', '성명을 입력하세요.', '성명을 입력해 주세요.', 'maxlength="50" autocomplete="name"'); ?>

                    <div class="sp-cols">
                        <?php
                        $sp_field('name_en_first', '영문 이름', '영문 이름을 입력하세요.', '', 'autocomplete="given-name"');
                        $sp_field('name_en_last', '성', '성을 입력하세요.', '', 'autocomplete="family-name"');
                        ?>
                    </div>

                    <div class="sp-cols sp-cols--phone">
                        <?php $sp_field('mb_hp', '휴대전화', '전화번호를 입력하세요.', '휴대전화 번호를 입력해 주세요.', 'type="tel" maxlength="20" autocomplete="tel" data-rule="mobile"'); ?>
                        <fieldset class="sp-field">
                            <legend>성별 <small>(선택)</small></legend>
                            <div class="sp-radios">
                                <label><input type="radio" name="sex" value="F"> 여성</label>
                                <label><input type="radio" name="sex" value="M"> 남성</label>
                            </div>
                        </fieldset>
                    </div>

                    <?php $sp_address('주소', 'addr_type', 'mb_zip', 'mb_addr', 'mb_addr_jibeon', 'mb_ov_'); ?>
                </div>

                <div class="sp-join__step" data-join-step="2">
                    <h3 class="sound_only" tabindex="-1" id="sp_join_company">회사 정보</h3>
                    <?php
                    $sp_field('company_name', '회사명', '회사명을 입력하세요.', '회사명을 입력해 주세요.', 'autocomplete="organization"');
                    $sp_attach('biz_no', '사업자 등록번호', '000-00-00000', '사업자 등록번호를 입력해 주세요.', 'maxlength="30" data-rule="biz_no"', 'biz_license', '사업자등록증을 첨부해 주세요.', '사업자등록증 이미지나 PDF를 첨부하세요. (10MB 이하)');
                    $sp_attach('bank_account', '환불 계좌', '은행명과 계좌번호를 입력하세요.', '', 'maxlength="200"', 'bankbook', '', '통장사본 이미지나 PDF를 첨부하세요. (10MB 이하)');
                    ?>
                    <div class="sp-cols">
                        <?php
                        $sp_field('ceo_name', '대표자 성명', '대표자명을 입력하세요.', '대표자 성명을 입력해 주세요.');
                        $sp_field('company_phone', '회사 전화번호', '회사 전화번호를 입력하세요.', '회사 전화번호를 입력해 주세요.', 'type="tel" maxlength="30" data-rule="phone"');
                        $sp_field('manager_name', '담당자명', '담당자명을 입력하세요.', '담당자명을 입력해 주세요.');
                        $sp_field('manager_dept', '담당자 부서명', '담당자 부서명을 입력하세요.');
                        $sp_field('manager_phone', '담당자 연락처', '담당자 연락처를 입력하세요.', '담당자 연락처를 입력해 주세요.', 'type="tel" maxlength="30" data-rule="phone"');
                        $sp_field('manager_email', '담당자 이메일', '담당자 이메일을 입력하세요.', '담당자 이메일을 입력해 주세요.', 'type="email" data-rule="email"');
                        $sp_field('tax_email', '세금계산서 이메일', '세금계산서 이메일을 입력하세요.', '', 'type="email" data-rule="email"');
                        $sp_field('homepage', '홈페이지 URL', '홈페이지 주소를 입력하세요.', '', 'maxlength="200" inputmode="url"');
                        ?>
                    </div>
                    <?php $sp_address('사업장 주소', 'biz_addr_type', 'biz_zip', 'biz_addr', 'biz_addr_jibeon', 'biz_ov_'); ?>
                </div>

                <div class="sp-join__captcha is_captcha_use"><?php echo captcha_html(); ?></div>

                <p class="sp-join__error" id="sp_join_error" role="alert"></p>
                <div class="sp-join__btns">
                    <button type="button" class="mb_reg_submit sp-join__prev" id="sp_join_prev">이전</button>
                    <button type="button" class="mb_reg_submit sp-join__next" id="sp_join_next">다음</button>
                    <button type="submit" class="mb_reg_submit sp-join__submit" id="btn_submit" accesskey="s">가입하기</button>
                </div>
            </form>
        </div>
    </div>

    <script>
    function fregisterform_submit(f)
    {
        if (!spJoin.ready()) return false;
        <?php echo chk_captcha_js(); // 자동등록방지 확인 ?>
        return spJoin.send();
    }
    </script>
</div>
<!-- } 회원가입 정보 입력 끝 -->
