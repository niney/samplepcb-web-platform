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
$sp_agree_rows = array(); // [목적, 항목, 탈퇴 뒤에도 남는 것] — 지우는 곳은 extend/sp_register_join.extend.php 와 sp-node lib/member-profile.ts
$sp_agree_id_note = '아이디는 중복 가입 방지와 거래 기록 확인을 위해 탈퇴 후에도 보관';
$sp_agree_trade_note = '거래한 적이 있으면 탈퇴 후 5년';
$sp_agree_cert = $config['cf_cert_use'] ? ', 생년월일, 휴대전화번호, 암호화된 개인식별부호(CI)(본인확인을 할 때만)' : '';
$sp_agree_optional_note = ' — 입력하지 않아도 가입할 수 있습니다.';
if (!empty($sp_agree_social)) {
    // 휴대폰번호 칸은 기본환경설정을 따른다(skin/social/social_register_member.skin.php)
    $sp_agree_rows[] = array('이용자 식별 및 본인여부 확인', '이름, 닉네임, SNS 계정 정보(식별값, 표시 이름, 프로필·사진 주소)'.$sp_agree_cert, '가입할 때 만든 회원 아이디는 거래 기록 확인을 위해 탈퇴 후에도 보관');
    $sp_agree_rows[] = array('고객서비스 이용에 관한 통지, CS 대응을 위한 이용자 식별', '이메일'.($config['cf_req_hp'] ? ', 휴대전화번호' : ''));
    if ($config['cf_use_hp'] && !$config['cf_req_hp'])
        $sp_agree_rows[] = array('고객서비스 이용에 관한 통지 (선택)', '휴대전화번호'.$sp_agree_optional_note);
} else {
    // register_join.skin.php 가 받는 칸
    $sp_agree_rows[] = array('이용자 식별 및 본인여부 확인', '아이디(이메일), 비밀번호, 성명'.$sp_agree_cert, $sp_agree_id_note);
    $sp_agree_rows[] = array('고객서비스 이용에 관한 통지, CS 대응을 위한 이용자 식별', '이메일, 휴대전화번호');
    $sp_agree_rows[] = array('기업회원 확인, 세금계산서 발행, 거래 연락 (기업회원만)', '회사명, 사업자등록번호, 사업자등록증, 대표자 성명, 회사 전화번호, 담당자 성명·연락처·이메일', '회사명·사업자등록번호·대표자 성명·회사 전화번호는 '.$sp_agree_trade_note);
    $sp_agree_rows[] = array('배송·환불 등 거래 편의 (선택)', '영문 이름, 성별, 주소 / 기업회원: 담당자 부서, 세금계산서 이메일, 홈페이지, 사업장 주소, 환불 계좌, 통장사본'.$sp_agree_optional_note, '사업장 주소는 '.$sp_agree_trade_note);
}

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
                    <tr><td><?php echo $sp_row[0]; ?></td><td><?php echo $sp_row[1]; ?></td><td>회원 탈퇴 시까지<?php if (!empty($sp_row[2])) { ?><small>(<?php echo $sp_row[2]; ?>)</small><?php } ?></td></tr>
                    <?php } ?>
                </tbody>
            </table>
            <ul class="sp-agree__notes">
                <li>주문·결제·배송 기록은 전자상거래법에 따라 5년, 소비자 불만·분쟁 처리 기록은 3년 동안 보관합니다.</li>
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
