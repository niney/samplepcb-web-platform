<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

/*
 * 회원가입 동의 묶음 — 일반 가입(register.skin.php)과 SNS 가입(skin/social/social_register_member.skin.php)이 같이 쓴다.
 * SNS 가입은 부르기 전에 $sp_agree_social = true 로 둔다(받는 항목이 다르다).
 *
 * 이용약관 본문은 관리자 > 환경설정 > 기본환경설정 > 회원가입약관(cf_stipulation).
 * 개인정보 표는 가입 화면이 실제로 받는 칸을 적는다 — 가입 화면에 칸을 더하거나 빼면 여기도 같이 고친다.
 * 체크박스 이름 agree · agree2 는 코어(bbs/register_form.php)가, agree_age 는 extend/sp_register_agree.extend.php 가 검사한다.
 */
$sp_agree_social = !empty($sp_agree_social);

// 기본환경설정에서 켠 칸 — 필수면 필수 항목에, 아니면 선택 항목에 적는다. SNS 가입 화면에는 휴대폰번호 칸만 있다.
$sp_agree_contact  = array('이메일');
$sp_agree_optional = array();
$sp_agree_fields   = array('hp' => '휴대전화번호');
if (!$sp_agree_social)
    $sp_agree_fields += array('tel' => '전화번호', 'addr' => '주소', 'homepage' => '홈페이지', 'signature' => '서명', 'profile' => '자기소개', 'recommend' => '추천인 아이디');
foreach ($sp_agree_fields as $sp_key => $sp_label) {
    if (!empty($config['cf_req_'.$sp_key])) $sp_agree_contact[] = $sp_label;
    else if (!empty($config['cf_use_'.$sp_key])) $sp_agree_optional[] = $sp_label;
}

$sp_agree_identity = $sp_agree_social
    ? '이름, 닉네임, SNS 계정 정보(식별값, 표시 이름, 프로필·사진 주소)'
    : '아이디, 이름, 비밀번호, 닉네임';
if ($config['cf_cert_use'])
    $sp_agree_identity .= ', 생년월일, 휴대전화번호, 암호화된 개인식별부호(CI)(본인확인을 할 때만)';

$sp_agree_rows = array(
    array('이용자 식별 및 본인여부 확인', $sp_agree_identity),
    array('고객서비스 이용에 관한 통지, CS 대응을 위한 이용자 식별', implode(', ', $sp_agree_contact)),
);
if ($sp_agree_optional)
    $sp_agree_rows[] = array('회원 정보 관리 (선택)', implode(', ', $sp_agree_optional).' — 입력하지 않아도 가입할 수 있습니다.');

// 약관 본문은 글만 저장돼 있다 — 조 제목만 굵게 보인다.
$sp_stipulation = preg_replace('/^(제\s*\d+\s*조\s*\([^)\n]*\)|부칙)/mu', '<b>$1</b>', get_text(trim($config['cf_stipulation'])));
?>
<div class="sp-agree" id="sp_agree">
    <label class="sp-agree__all">
        <input type="checkbox" name="chk_all" value="1" id="chk_all">
        <span>모두 동의하기</span>
    </label>

    <div class="sp-agree__item">
        <div class="sp-agree__head">
            <h3 id="sp_agree_term">(필수) 이용약관</h3>
            <label class="sp-agree__check">
                <input type="checkbox" name="agree" value="1" id="agree11" aria-describedby="sp_agree_term_err">
                <span><span class="sound_only">이용약관에 </span>동의하기</span>
            </label>
        </div>
        <div class="sp-agree__error" id="sp_agree_term_err" role="alert" data-message="이용약관에 동의해 주세요."></div>
        <div class="sp-agree__box sp-agree__box--scroll" role="region" aria-labelledby="sp_agree_term" tabindex="0">
            <h4>샘플피씨비 이용약관</h4>
            <div class="sp-agree__terms"><?php echo $sp_stipulation; ?></div>
        </div>
    </div>

    <div class="sp-agree__item">
        <div class="sp-agree__head">
            <h3 id="sp_agree_private">(필수) 개인정보 수집 및 이용</h3>
            <label class="sp-agree__check">
                <input type="checkbox" name="agree2" value="1" id="agree21" aria-describedby="sp_agree_private_err">
                <span><span class="sound_only">개인정보 수집 및 이용에 </span>동의하기</span>
            </label>
        </div>
        <div class="sp-agree__error" id="sp_agree_private_err" role="alert" data-message="개인정보 수집 및 이용에 동의해 주세요."></div>
        <div class="sp-agree__box">
            <h4>개인정보 수집 및 이용 안내</h4>
            <table class="sp-agree__table">
                <caption class="sound_only">개인정보 수집 및 이용 목적, 항목, 보유기간</caption>
                <thead>
                    <tr><th scope="col">목적</th><th scope="col">항목</th><th scope="col">보유기간</th></tr>
                </thead>
                <tbody>
                    <?php foreach ($sp_agree_rows as $sp_row) { ?>
                    <tr><td><?php echo $sp_row[0]; ?></td><td><?php echo $sp_row[1]; ?></td><td>회원 탈퇴 시까지</td></tr>
                    <?php } ?>
                </tbody>
            </table>
            <ul class="sp-agree__notes">
                <li>관계 법령에 따라 보존해야 하는 정보는 법령이 정한 기간 동안 보관합니다.</li>
                <li>동의를 거부할 권리가 있습니다. 다만 필수 항목에 동의하지 않으면 회원가입을 할 수 없습니다.</li>
            </ul>
        </div>
    </div>

    <div class="sp-agree__item">
        <div class="sp-agree__head">
            <h3>(필수) 만 14세 이상입니다</h3>
            <label class="sp-agree__check">
                <input type="checkbox" name="agree_age" value="1" id="agree_age" aria-describedby="sp_agree_age_err">
                <span><span class="sound_only">만 14세 이상임을 </span>확인하기</span>
            </label>
        </div>
        <div class="sp-agree__error" id="sp_agree_age_err" role="alert" data-message="만 14세 이상만 가입할 수 있습니다. 확인해 주세요."></div>
    </div>
</div>

<script>
(function () {
    var all = document.getElementById('chk_all');
    var items = Array.prototype.slice.call(document.querySelectorAll('#sp_agree .sp-agree__item input[type=checkbox]'));

    function showError(box, on) {
        var error = document.getElementById(box.getAttribute('aria-describedby'));
        error.textContent = on ? error.getAttribute('data-message') : '';
        if (on) box.setAttribute('aria-invalid', 'true');
        else box.removeAttribute('aria-invalid');
    }
    function syncAll() {
        all.checked = items.every(function (box) { return box.checked; });
    }

    all.addEventListener('change', function () {
        items.forEach(function (box) {
            box.checked = all.checked;
            if (box.checked) showError(box, false);
        });
    });
    items.forEach(function (box) {
        box.addEventListener('change', function () {
            if (box.checked) showError(box, false);
            syncAll();
        });
    });
    window.addEventListener('pageshow', syncAll); // 뒤로 가기로 돌아오면 브라우저가 체크를 되살린다

    // 빠진 항목마다 안내를 띄우고 첫 항목으로 옮긴다
    window.spRegisterAgreed = function () {
        var missing = items.filter(function (box) {
            showError(box, !box.checked);
            return !box.checked;
        });
        if (missing.length) missing[0].focus();
        return missing.length === 0;
    };
})();
</script>
