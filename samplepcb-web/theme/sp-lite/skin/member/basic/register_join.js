// 회원가입 정보 입력(개인 · 기업) 화면 동작 — register_join.skin.php
// 여기 검사는 안내용이다. 저장 전 검사는 서버(extend/sp_register_join.extend.php)가 다시 한다.
var spJoin = (function ($) {
    'use strict';

    var root, form, checkedId = '';
    var FILE_MAX = 10 * 1024 * 1024;

    // ── 안내 문구 ──────────────────────────────────────────────────────────
    function message(input, text, tone) {
        var box = document.getElementById(input.getAttribute('aria-describedby'));
        box.textContent = text || box.getAttribute('data-hint');
        box.className = 'sp-field__msg' + (text && tone ? ' is-' + tone : '');
        if (text && tone === 'error') input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
    }

    // ── 칸 검사 — 통과하면 '' ──────────────────────────────────────────────
    function digits(value) { return value.replace(/[^0-9]/g, ''); }
    function isEmail(value) { return /^[0-9a-z_.\-]+@[0-9a-z\-]+(\.[0-9a-z\-]+)+$/i.test(value); }
    function isPhone(value) { return /^[0-9+\-() ]+$/.test(value) && digits(value).length >= 7 && digits(value).length <= 15; }

    var rules = {
        password: function (v) { return /^(?=.*[a-z])(?=.*[0-9])\S{8,20}$/i.test(v) ? '' : '영문과 숫자를 포함해 8~20자로 입력해 주세요.'; },
        password_re: function (v) { return v === form.mb_password.value ? '' : '비밀번호가 서로 다릅니다.'; },
        // 0 으로 시작하면 국내 휴대전화, 아니면 국가번호를 붙인 해외 번호로 본다
        mobile: function (v) { return isPhone(v) && (digits(v)[0] !== '0' || /^01[0-9]{8,9}$/.test(digits(v))) ? '' : '휴대전화 번호를 올바르게 입력해 주세요.'; },
        phone: function (v) { return isPhone(v) ? '' : '전화번호를 올바르게 입력해 주세요.'; },
        email: function (v) { return isEmail(v) ? '' : '이메일 주소를 올바르게 입력해 주세요.'; },
        biz_no: function (v) { return form.biz_addr_type.value === 'overseas' || /^[0-9]{10}$/.test(v.replace(/-/g, '')) ? '' : '사업자 등록번호 10자리를 입력해 주세요.'; }
    };

    function problem(input) {
        if (input.type === 'file') return fileProblem(input);
        var value = input.value.trim(), rule = rules[input.getAttribute('data-rule')];
        if (value === '') return input.getAttribute('data-required') || '';
        return rule ? rule(value) : '';
    }
    function fileProblem(input) {
        var file = input.files[0];
        if (!file) return input.getAttribute('data-required') || '';
        if (file.size > FILE_MAX) return '10MB 이하 파일을 올려 주세요.';
        return /\.(jpe?g|png|pdf)$/i.test(file.name) ? '' : 'JPG · PNG · PDF 파일만 올릴 수 있습니다.';
    }

    /** 한 단계를 검사한다. 잘못된 칸마다 안내를 띄우고 첫 칸으로 옮긴다. */
    function validStep(step) {
        var first = null;
        $('[data-join-step="' + step + '"]', root).find('[aria-describedby]').each(function () {
            if (this === form.mb_id) return;
            var text = problem(this);
            message(this, text, 'error');
            if (text && !first) first = this;
        });
        if (step === 1 && !checkId()) first = form.mb_id;
        if (first) first.focus();
        return !first;
    }

    // ── 아이디 중복 확인 — 코어의 확인 표식(세션)은 아이디와 이메일이 따로라 둘 다 부른다 ──
    function ask(page, data) {
        var result = '확인하지 못했습니다. 잠시 후 다시 시도해 주세요.';
        $.ajax({ type: 'POST', url: g5_bbs_url + '/' + page, data: data, cache: false, async: false, success: function (text) { result = text.trim(); } });
        return result;
    }
    function checkId() {
        var input = form.mb_id, id = input.value = input.value.trim().toLowerCase();
        if (id !== '' && id === checkedId) return true;

        var text = id === '' ? input.getAttribute('data-required')
            : !isEmail(id) ? '이메일 주소를 올바르게 입력해 주세요.'
            : ask('ajax.mb_id.php', { reg_mb_id: id }) || ask('ajax.mb_email.php', { reg_mb_email: id, reg_mb_id: id });
        if (/^이미 사용/.test(text)) text = '입력하신 아이디는 이미 가입되어 있습니다.';
        checkedId = text ? '' : id;
        message(input, text || '사용할 수 있는 아이디입니다.', text ? 'error' : 'ok');
        return !text;
    }

    // ── 화면 상태 ──────────────────────────────────────────────────────────
    function show(type, step) {
        root.setAttribute('data-type', type);
        root.setAttribute('data-step', step);
    }
    function isCorporate() { return form.member_type.value === 'corporate'; }
    function toTop() { root.scrollIntoView({ block: 'start' }); }

    function syncFile(input) {
        var file = input.files[0], text = file ? fileProblem(input) : '';
        $(input).closest('.sp-attach').toggleClass('is-done', !!file && !text).find('.sp-attach__label').text(file && !text ? '완료' : '첨부');
        message(input, text || (file ? file.name : ''), text ? 'error' : file ? 'ok' : '');
    }
    function syncAddress(fieldset) {
        var picked = $(fieldset).find('.sp-radios input:checked').val();
        $(fieldset).find('[data-address-type]').each(function () { this.hidden = this.getAttribute('data-address-type') !== picked; });
    }
    function busy(on) {
        var button = document.getElementById('btn_submit');
        button.disabled = on;
        button.textContent = on ? '가입하는 중…' : '가입하기';
    }
    function fail(text) {
        busy(false);
        document.getElementById('sp_join_error').textContent = text;
    }

    /** 뒤로 가기로 돌아오면 브라우저가 입력을 되살린다 — 화면을 그 값에 맞춘다. */
    function sync() {
        checkedId = '';
        busy(false);
        show(form.member_type.value, 1);
        $('.sp-attach input', root).each(function () { syncFile(this); });
        $('[data-address]', root).each(function () { syncAddress(this); });
    }

    $(function () {
        root = document.getElementById('mb_register');
        form = document.fregisterform;

        // 코어 공통 검사(wrest.js)가 이 칸만 먼저 막아 다른 안내가 안 보인다 — 빈 값은 ready() 가 본다
        $(form.captcha_key).prop('required', false).removeClass('required');

        $(form.member_type).on('change', function () { show(this.value, 1); });
        $('#sp_id_check').on('click', checkId);
        $(form.mb_id).on('input', function () { checkedId = ''; message(this, '', ''); });
        // 틀렸다고 알린 칸은 고치는 대로, 나머지는 칸을 떠날 때 본다
        $(form).on('input', '[aria-invalid=true]', function () { if (this !== form.mb_id) message(this, problem(this), 'error'); });
        $(form).on('change', '[data-rule]', function () { if (this.value.trim() !== '') message(this, problem(this), 'error'); });
        $(form.mb_password).on('change', function () { if (form.mb_password_re.value !== '') message(form.mb_password_re, problem(form.mb_password_re), 'error'); });
        $(form.biz_no).on('change', function () {
            if (/^[0-9]{10}$/.test(digits(this.value))) this.value = digits(this.value).replace(/^(.{3})(.{2})(.{5})$/, '$1-$2-$3');
        });
        $('.sp-attach input', root).on('change', function () { syncFile(this); });
        $('[data-address] .sp-radios input', root).on('change', function () { syncAddress($(this).closest('[data-address]')[0]); });

        $('#sp_join_next').on('click', function () {
            if (!validStep(1)) return;
            show('corporate', 2);
            toTop();
            document.getElementById('sp_join_company').focus({ preventScroll: true });
        });
        $('#sp_join_prev').on('click', function () {
            if (root.getAttribute('data-step') === '2') { show('corporate', 1); toTop(); }
            else location.href = g5_bbs_url + '/register.php';
        });
        // 기업 1단계에서 Enter 를 치면 보내지 않고 다음 단계로
        $(form).on('keydown', 'input', function (e) {
            if (e.key !== 'Enter' || !isCorporate() || root.getAttribute('data-step') === '2') return;
            e.preventDefault();
            $('#sp_join_next').trigger('click');
        });

        sync();
        window.addEventListener('pageshow', sync);
    });

    return {
        /** 보내기 직전 검사. 기업은 앞 단계가 틀렸으면 그 단계로 돌아간다. */
        ready: function () {
            document.getElementById('sp_join_error').textContent = '';
            if (isCorporate() && !validStep(2)) return false;
            if (!validStep(1)) {
                show(form.member_type.value, 1);
                validStep(1);
                return false;
            }
            var key = form.captcha_key;
            if (!key || key.value.trim() !== '') return true;
            fail('자동등록방지 숫자를 입력해 주세요.');
            key.focus();
            return false;
        },

        /**
         * 화면을 떠나지 않고 보낸다 — 서버가 거절해도 입력한 내용과 첨부가 남는다.
         * 처리기는 코어라 성공이면 완료 화면으로 넘기고, 거절이면 alert("…") 이 든 화면을 준다.
         */
        send: function () {
            busy(true);
            fetch(form.action, { method: 'POST', body: new FormData(form), credentials: 'same-origin' }).then(function (res) {
                return res.text().then(function (html) {
                    if (res.ok && /\/register_result\.php/.test(res.url)) { location.href = res.url; return; }
                    var found = html.match(/^\s*alert\(("(?:[^"\\]|\\.)*")\);/m);
                    fail(found ? JSON.parse(found[1]) : '가입을 마치지 못했습니다. 잠시 후 다시 시도해 주세요.');
                });
            }).catch(function () { fail('서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'); });
            return false;
        }
    };
})(jQuery);
