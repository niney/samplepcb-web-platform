<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

/*
 * 이관 회원의 옛 비밀번호 — 맞게 넣으면 로그인 검사 직전에 새 방식으로 바꿔 저장한다 (docs/LEGACY_DB_MIGRATION.md §8).
 *
 * 이관 회원의 비밀번호는 옛 사이트의 MySQL PASSWORD() 값(41자)이다. 그누보드 5.6.36 까지는 로그인이 이 값을 알아보고 새 방식(pbkdf2)
 * 으로 바꿔 주었는데 5.6.37 이 그 부분을 없앴다(lib/common.lib.php login_password_check). 그대로 두면 맞는 비밀번호를 넣어도 로그인할 수
 * 없으므로, 코어를 고치지 않고 훅에서 같은 일을 한다. 코어는 이 훅 다음에 회원을 다시 읽어(bbs/login_check.php) 새 값으로 검사한다.
 * 훅이 사라지면 조용히 로그인이 막힌다 — ops/scripts/check-core-patches.sh 가 훅이 남아 있는지 본다.
 */
add_event('member_login_check_before', 'sp_legacy_password_upgrade', G5_HOOK_DEFAULT_PRIORITY, 1);

function sp_legacy_password_upgrade($mb_id)
{
    global $g5;

    // 코어가 검사할 때 쓰는 값과 같아야 한다(bbs/login_check.php).
    $password = isset($_POST['mb_password']) && is_string($_POST['mb_password']) ? trim($_POST['mb_password']) : '';
    if (!is_string($mb_id) || $mb_id === '' || $password === '' || G5_STRING_ENCRYPT_FUNCTION !== 'create_hash') return;

    $mb = get_member($mb_id);
    $hash = isset($mb['mb_password']) ? (string) $mb['mb_password'] : '';
    if (strlen($hash) !== G5_MYSQL_PASSWORD_LENGTH || $hash[0] !== '*' || sql_password($password) !== $hash) return;

    // 옛 값은 mb_password2 에 남긴다 — 이관 동기화가 "이미 새 방식으로 바뀐 회원"을 이 칸으로 가린다(migrate/lib/member-policy.ts).
    $keep = array_key_exists('mb_password2', $mb) ? ", mb_password2 = '{$hash}'" : '';
    sql_query(" update {$g5['member_table']} set mb_password = '".create_hash($password)."'{$keep} where mb_id = '{$mb['mb_id']}' and mb_password = '{$hash}' ");
}
