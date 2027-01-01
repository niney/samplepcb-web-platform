<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

/*
 * 회원가입(개인 · 기업) 정보 입력 처리 — 화면은 theme/sp-lite/skin/member/basic/register_join.skin.php.
 *
 * 코어 가입 처리기(bbs/register_form_update.php)는 고치지 않고 훅에서 모자란 일을 한다.
 *   ① 아이디는 이메일 주소만 받고, 연락 이메일도 같은 값으로 둔다. 닉네임은 화면에서 받지 않고 이름으로 만든다.
 *   ② 코어가 보지 않는 칸(비밀번호 규칙 · 휴대전화 · 회사 정보 · 서류)을 검사한다.
 *   ③ 회원을 만들기 직전에 영문 이름 · 회사 정보 · 서류를 sp-node 에 저장한다(sp_member_profile). 저장하지 못하면 가입도 멈춘다 —
 *      회원만 생기고 회사 정보가 사라지는 일을 막는다.
 *   ④ 코어는 본인확인이 없는 회원의 성별을 비우므로 저장한 뒤 넣는다.
 * 거절은 코어 alert() 으로 한다 — 화면(register_join.js)이 응답에서 그 문구를 꺼내 입력한 내용을 둔 채 보여 준다.
 * 회원정보 수정에서는 화면에 없는 칸을 지키는 일만 한다(sp_join_keep_hidden).
 * 탈퇴 · 삭제한 회원의 개인정보와 서류도 여기서 지운다(가입 화면의 보유기간 표와 맞출 것 — register_agree.inc.php).
 * SNS 가입(plugin/social)은 다른 처리기라 ①~④ 가 걸리지 않는다.
 */
add_event('register_form_update_before', 'sp_join_check', G5_HOOK_DEFAULT_PRIORITY, 2);
add_event('register_form_update_valid', 'sp_join_save_profile', G5_HOOK_DEFAULT_PRIORITY, 4);
add_event('register_form_update_after', 'sp_join_save_sex', G5_HOOK_DEFAULT_PRIORITY, 2);
add_event('member_leave', 'sp_join_erase_left_member', G5_HOOK_DEFAULT_PRIORITY, 1);
add_event('member_delete_after', 'sp_join_erase_left_member', G5_HOOK_DEFAULT_PRIORITY, 1);

define('SP_JOIN_FILE_MAX', 10 * 1024 * 1024);

/** 입력한 글 그대로(common.php 가 붙인 역슬래시를 뗀다). */
function sp_join_input($key)
{
    return isset($_POST[$key]) && is_string($_POST[$key]) ? trim(stripslashes($_POST[$key])) : '';
}

/** 전화번호 — 국내 휴대전화는 코어 규칙, 그 밖(해외 · 회사 전화)은 자릿수만 본다. */
function sp_join_valid_phone($value, $mobile = false)
{
    if (!preg_match('/^[0-9+\-() ]+$/', $value)) return false;
    $digits = preg_replace('/[^0-9]/', '', $value);
    if ($mobile && $digits !== '' && $digits[0] === '0') return valid_mb_hp($digits) === '';
    return strlen($digits) >= 7 && strlen($digits) <= 15;
}

/** 화면에서 받지 않는 닉네임 — 이름에서 만들고, 겹치거나 예약된 말이면 숫자를 붙인다. */
function sp_join_nick($name)
{
    $base = mb_substr(preg_replace('/[^0-9a-zA-Z가-힣]/u', '', $name), 0, 12, 'UTF-8');
    if ($base === '') $base = '회원';
    $nick = $base;
    while (valid_mb_nick($nick) || reserve_mb_nick($nick) || exist_mb_nick($nick, '')) $nick = $base.random_int(1000, 999999);
    return $nick;
}

/** 올린 서류 — 없으면 null. 확장자가 아니라 내용으로 종류를 가린다. */
function sp_join_file($key, $label)
{
    if (empty($_FILES[$key]) || !is_string($_FILES[$key]['name']) || $_FILES[$key]['error'] === UPLOAD_ERR_NO_FILE) return null;
    $file = $_FILES[$key];
    if ($file['error'] === UPLOAD_ERR_INI_SIZE || $file['error'] === UPLOAD_ERR_FORM_SIZE || $file['size'] > SP_JOIN_FILE_MAX)
        alert($label.' 파일은 10MB 이하로 올려 주십시오.');
    if ($file['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($file['tmp_name']))
        alert($label.' 파일을 올리지 못했습니다. 다시 첨부해 주십시오.');
    $info = new finfo(FILEINFO_MIME_TYPE);
    $type = $info->file($file['tmp_name']);
    if (!in_array($type, array('image/jpeg', 'image/png', 'application/pdf'), true))
        alert($label.' 파일은 JPG · PNG · PDF 만 올릴 수 있습니다.');
    return new CURLFile($file['tmp_name'], $type, stripslashes($file['name']));
}

function sp_join_is_corporate()
{
    return sp_join_input('member_type') === 'corporate';
}

/** ① · ② — 코어 검사보다 먼저 돈다. 코어가 이어서 쓰는 값(전역)을 맞춰 둔다. */
function sp_join_check($mb_id, $w)
{
    global $mb_email, $mb_nick, $mb_name, $mb_zip1, $mb_zip2, $mb_addr1, $mb_addr2, $mb_addr3, $mb_addr_jibeon;

    if ($w !== '') {
        sp_join_keep_hidden();
        return;
    }

    if (strlen($mb_id) > 100 || preg_match('/[^0-9a-z_@.\-]/i', $mb_id) || !filter_var($mb_id, FILTER_VALIDATE_EMAIL))
        alert('아이디는 이메일 주소로 입력해 주십시오.');
    if (!preg_match('/^(?=.*[a-z])(?=.*[0-9])\S{8,20}$/i', sp_join_input('mb_password')))
        alert('비밀번호는 영문과 숫자를 포함해 8~20자로 입력해 주십시오.');
    if (!sp_join_valid_phone(sp_join_input('mb_hp'), true))
        alert('휴대전화 번호를 올바르게 입력해 주십시오.');

    if (sp_join_is_corporate()) {
        foreach (array('company_name' => '회사명', 'biz_no' => '사업자 등록번호', 'ceo_name' => '대표자 성명', 'company_phone' => '회사 전화번호', 'manager_name' => '담당자명', 'manager_phone' => '담당자 연락처', 'manager_email' => '담당자 이메일') as $key => $label) {
            if (sp_join_input($key) === '') alert($label.'을(를) 입력해 주십시오.');
        }
        // 해외 사업장은 나라마다 번호 모양이 달라 자릿수를 보지 않는다.
        if (sp_join_input('biz_addr_type') !== 'overseas' && !preg_match('/^[0-9]{10}$/', str_replace('-', '', sp_join_input('biz_no'))))
            alert('사업자 등록번호 10자리를 입력해 주십시오.');
        foreach (array('company_phone' => '회사 전화번호', 'manager_phone' => '담당자 연락처') as $key => $label) {
            if (!sp_join_valid_phone(sp_join_input($key))) alert($label.'를 올바르게 입력해 주십시오.');
        }
        foreach (array('manager_email' => '담당자 이메일', 'tax_email' => '세금계산서 이메일') as $key => $label) {
            $value = sp_join_input($key);
            if ($value !== '' && !filter_var($value, FILTER_VALIDATE_EMAIL)) alert($label.'을 올바르게 입력해 주십시오.');
        }
        if (sp_join_file('biz_license', '사업자등록증') === null) alert('사업자등록증을 첨부해 주십시오.');
        sp_join_file('bankbook', '통장사본');
    }

    // 연락 이메일 = 아이디. 코어의 중복 확인 표식(ss_check_mb_email)은 [중복 확인]이 같은 값으로 남긴다.
    $mb_email = $mb_id;
    $mb_nick = sp_join_nick(stripslashes($mb_name));
    set_session('ss_check_mb_nick', $mb_nick);

    // 해외 주소는 회원 표에 칸이 없어 한글 주소 세 칸에 나눠 적는다(우편번호 칸은 국내 숫자 여섯 자리뿐이다).
    $type = sp_join_input('addr_type');
    if ($type !== 'domestic') $mb_zip1 = $mb_zip2 = $mb_addr1 = $mb_addr2 = $mb_addr3 = $mb_addr_jibeon = '';
    if ($type === 'overseas') {
        list($mb_addr1, $mb_addr2, $mb_addr3) = array_map(
            function ($value) { return addslashes(clean_xss_tags($value, 1, 1)); },
            sp_join_overseas_address('mb_ov_')
        );
    }
}

/** 회원정보 수정 — 코어는 화면이 보내지 않은 칸을 빈 값으로 덮어쓴다. 기본환경설정에서 꺼 둔 칸(전화 · 홈페이지 등)이 사라지지 않게 있던 값을 둔다. */
function sp_join_keep_hidden()
{
    global $member;

    $fields = array('mb_hp', 'mb_tel', 'mb_homepage', 'mb_signature', 'mb_profile');
    for ($i = 1; $i <= 10; $i++) $fields[] = 'mb_'.$i;
    if (!isset($_POST['mb_zip'])) array_push($fields, 'mb_zip1', 'mb_zip2', 'mb_addr1', 'mb_addr2', 'mb_addr3', 'mb_addr_jibeon');
    foreach ($fields as $field) {
        if (!isset($_POST[$field])) $GLOBALS[$field] = addslashes($member[$field]);
    }
}

/** 해외 주소 입력 다섯 칸 → [주소, "도시, 주 우편번호", 국가] */
function sp_join_overseas_address($prefix)
{
    $city = implode(', ', array_filter(array(sp_join_input($prefix.'city'), sp_join_input($prefix.'state')), 'strlen'));
    return array(sp_join_input($prefix.'addr'), trim($city.' '.sp_join_input($prefix.'zip')), sp_join_input($prefix.'country'));
}

/** ③ — 코어 검사를 모두 지난 뒤, 회원을 만들기 직전. */
function sp_join_save_profile($w, $mb_id, $mb_nick, $mb_email)
{
    if ($w !== '') return;
    if (exist_mb_nick($mb_nick, $mb_id) || exist_mb_email($mb_email, $mb_id)) return; // 바로 다음에 코어가 제 문구로 돌려보낸다

    $profile = array(
        'memberType'  => sp_join_is_corporate() ? 'corporate' : 'personal',
        'nameEnFirst' => sp_join_input('name_en_first'),
        'nameEnLast'  => sp_join_input('name_en_last'),
    );
    $files = array();
    if (sp_join_is_corporate()) {
        foreach (array('companyName' => 'company_name', 'bizNo' => 'biz_no', 'ceoName' => 'ceo_name', 'companyPhone' => 'company_phone', 'managerName' => 'manager_name', 'managerDept' => 'manager_dept', 'managerPhone' => 'manager_phone', 'managerEmail' => 'manager_email', 'taxEmail' => 'tax_email', 'homepage' => 'homepage', 'bankAccount' => 'bank_account') as $to => $from)
            $profile[$to] = sp_join_input($from);
        if (sp_join_input('biz_addr_type') === 'domestic') {
            $profile['bizZip'] = sp_join_input('biz_zip');
            $profile['bizAddr1'] = sp_join_input('biz_addr1');
            $profile['bizAddr2'] = trim(sp_join_input('biz_addr2').' '.sp_join_input('biz_addr3'));
        } else if (sp_join_input('biz_addr_type') === 'overseas') {
            list($profile['bizAddr1'], $profile['bizAddr2'], $profile['bizCountry']) = sp_join_overseas_address('biz_ov_');
        }
        $files['bizLicense'] = sp_join_file('biz_license', '사업자등록증');
        $files['bankbook'] = sp_join_file('bankbook', '통장사본');
    } else if ($profile['nameEnFirst'] === '' && $profile['nameEnLast'] === '') {
        return; // 개인회원이 영문 이름을 안 적으면 저장할 것이 없다
    }

    $body = array('payload' => json_encode($profile, JSON_UNESCAPED_UNICODE)) + array_filter($files);
    if (!sp_join_node('/api/member-signup/profile', $mb_id, 'signup', $body))
        alert('회원 정보를 저장하지 못해 가입을 마치지 못했습니다. 잠시 후 다시 시도해 주십시오.');
}

/** ④ */
function sp_join_save_sex($mb_id, $w)
{
    global $g5, $member;

    $sex = $w === '' ? sp_join_input('sex') : $member['mb_sex']; // 수정은 이름이나 휴대전화가 바뀌면 코어가 비운다
    if ($sex !== 'F' && $sex !== 'M') return;
    sql_query(" update {$g5['member_table']} set mb_sex = '{$sex}' where mb_id = '".sql_real_escape_string($mb_id)."' and mb_certify = '' ");
}

/** 탈퇴(회원 배열) · 삭제(아이디) 훅이 같이 쓴다. 실패해도 탈퇴는 막지 않고 기록만 남긴다. */
/**
 * 탈퇴 · 삭제한 회원의 개인정보를 바로 지운다. 코어는 30일 뒤에야 비우고 이름 · 닉네임은 끝까지 남긴다.
 * 아이디는 중복 가입을 막고 주문과 이어 주므로 남는다. 주문서에 적힌 이름 · 주소는 거래 기록이라 건드리지 않는다.
 */
function sp_join_erase_left_member($mb)
{
    global $g5;

    $mb_id = is_array($mb) ? $mb['mb_id'] : $mb;
    $id = sql_real_escape_string($mb_id);
    $row = sql_fetch(" select * from {$g5['member_table']} where mb_id = '{$id}' ");
    $legacy = is_array($row) && array_key_exists('mb_password2', $row) ? ", mb_password2 = ''" : ''; // 이관이 더한 칸
    sql_query(" update {$g5['member_table']}
                   set mb_password = '', mb_name = '탈퇴회원', mb_nick = '탈퇴회원', mb_email = '', mb_homepage = '',
                       mb_tel = '', mb_hp = '', mb_zip1 = '', mb_zip2 = '', mb_addr1 = '', mb_addr2 = '', mb_addr3 = '', mb_addr_jibeon = '',
                       mb_birth = '', mb_sex = '', mb_signature = '', mb_profile = '', mb_mailling = 0, mb_sms = 0 {$legacy}
                 where mb_id = '{$id}' ");
    if (isset($g5['g5_shop_order_address_table']))
        sql_query(" delete from {$g5['g5_shop_order_address_table']} where mb_id = '{$id}' ");

    if (!sp_join_node('/api/member-signup/erase', $mb_id, 'leave', '{}'))
        error_log('[sp_register_join] 탈퇴 회원의 프로필 · 서류를 지우지 못했습니다: '.$mb_id);
}

/** sp-node 내부 호출 — 이 일에만 쓰는 1분짜리 토큰을 싣는다(회원 JWT 가 아니다, routes/member-signup.ts). */
function sp_join_node($path, $mb_id, $purpose, $body)
{
    if (!defined('SPCB_JWT_SECRET')) {
        // secret.php 는 서버마다 따로 둔다 — 없을 때 Fatal 로 죽지 않게 본다(sp_pcb_eq.extend.php 와 같은 방어).
        if (!is_file(G5_PATH.'/spcb/lib/secret.php')) return false;
        require_once G5_PATH.'/spcb/lib/jwt.php';
    }
    $now = time();
    $token = spcb_jwt_encode(array('mbId' => (string) $mb_id, 'purpose' => $purpose, 'iat' => $now, 'exp' => $now + 60), SPCB_JWT_SECRET);

    $headers = array('Authorization: Bearer '.$token);
    if (is_string($body)) $headers[] = 'Content-Type: application/json'; // 배열이면 curl 이 multipart 로 보낸다

    $ch = curl_init(SPCB_NODE_BASE.$path);
    curl_setopt_array($ch, array(
        CURLOPT_POST           => true,
        CURLOPT_POSTFIELDS     => $body,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT        => 30,
        CURLOPT_HTTPHEADER     => $headers,
    ));
    $response = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($status === 200) return true;
    error_log('[sp_register_join] '.$path.' '.$status.' '.substr((string) $response, 0, 300));
    return false;
}
