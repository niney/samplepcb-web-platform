<?php
// SMT 확인 요청 — 고객 회신 브리지 (sp-php → sp-node)
// URL: POST /spcb/api/smt-eq-answer   (spcb/.htaccess 가 무확장 → .php 라우팅)
//
// 주문내역 상세(theme/sp-lite/shop/_smt_eq_section.php)의 회신 폼이 여기로 POST 하고, 이 파일이 회원 JWT 를 만들어
// sp-node(POST /api/smt/eqs/:id/answer)로 넘긴 뒤 원래 화면(#smt-eq-{id})으로 되돌린다.
// 정본 docs/SMARTSMT_INTEGRATION.md §13.9. PCB 제조 확인의 eq-answer.php 와 같은 짜임이다.
//
// ⚠ **POST 전용**이다 — 메일 보안 게이트웨이가 링크를 자동 GET 하므로 GET 으로는 아무것도 하지 않는다.
// ⚠ 판정(소유 · 판본 · 전 항목 회신)은 전부 sp-node 가 한다. 여기서는 CSRF 와 형식만 본다.
// ⚠ 거절되면 고객이 적은 값을 세션에 한 번 남긴다(sp_smt_eq_draft_save) — 처음부터 다시 적게 하지 않으려고.
// ※ spcb/ 밖 PHP 는 include(재사용)만 하고 수정하지 않는다.

include_once __DIR__ . '/../../common.php';
include_once G5_PATH . '/extend/sp_pcb_eq.extend.php'; // sp_pcb_node_call(), sp_pcb_check_token(), sp_bridge_text_map()
include_once G5_PATH . '/extend/sp_smt_eq.extend.php'; // sp_smt_eq_draft_save()

/** 원래 주문내역의 그 요청 자리로 되돌리며 결과 문구를 실어 보낸다(sp-dialog.js 가 모달로 표시). */
function sp_smt_eq_back($msg, $tone = 'default', $anchor = '')
{
    $od_id = isset($_POST['od_id']) ? $_POST['od_id'] : '';
    $url = G5_SHOP_URL . '/orderinquiryview.php?od_id=' . urlencode((string) $od_id)
         . '&sp_msg=' . urlencode((string) $msg)
         . '&sp_tone=' . urlencode((string) $tone)
         . ($anchor !== '' ? '#' . $anchor : '');
    goto_url($url);
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    sp_smt_eq_back('잘못된 접근입니다.', 'danger');
}
if (empty($is_member)) {
    goto_url(G5_BBS_URL . '/login.php');
}
if (!sp_pcb_check_token()) {
    sp_smt_eq_back('보안 토큰이 만료되었습니다. 새로고침 후 다시 시도해 주세요.', 'danger');
}

$eq_id   = isset($_POST['eq_id']) ? (int) $_POST['eq_id'] : 0;
$version = isset($_POST['version']) ? (int) $_POST['version'] : 0;
if ($eq_id <= 0 || $version <= 0) {
    sp_smt_eq_back('확인 요청을 찾을 수 없습니다.', 'danger');
}
$anchor = 'smt-eq-' . $eq_id;

// ⚠ common.php 가 $_POST 전체에 addslashes 를 건다 — 회신은 원문으로 읽는다(sp_bridge_text_map).
//   항목 순서(0,1,2…)대로 다시 세운다 — 계약 CustomerSmtEqAnswerBody.answers 는 물은 순서의 배열이다.
$answer_in = sp_bridge_text_map('answer', 2000);
ksort($answer_in, SORT_NUMERIC);
$answers = array();
foreach ($answer_in as $index => $text) {
    $index = (int) preg_replace('/[^0-9]/', '', (string) $index);
    $answers[$index] = $text;
}
$answers = array_values($answers);

if (empty($answers) || in_array('', $answers, true)) {
    sp_smt_eq_draft_save($eq_id, $answers);
    sp_smt_eq_back('모든 항목에 회신을 적어 주세요.', 'danger', $anchor);
}

$res = sp_pcb_node_call('POST', '/api/smt/eqs/' . $eq_id . '/answer', array(
    'expectedVersion' => $version,
    'answers'         => $answers,
));

if ($res === null) {
    sp_smt_eq_draft_save($eq_id, $answers);
    sp_smt_eq_back('처리에 실패했습니다. 잠시 후 다시 시도해 주세요.', 'danger', $anchor);
}
if ($res['status'] !== 200) {
    // 400 = 빈 회신 · 항목 수 어긋남, 409 = 이미 회신/닫힘/판본 어긋남, 404 = 남의 것 · 없음. 문구는 sp-node 가 고객 어휘로 준다.
    $msg = isset($res['json']['message']) ? $res['json']['message'] : '처리에 실패했습니다.';
    sp_smt_eq_draft_save($eq_id, $answers);
    sp_smt_eq_back($msg, 'danger', $anchor);
}

sp_smt_eq_back("회신을 보냈습니다.\n담당자가 확인해 조립을 이어 가겠습니다.", 'success', $anchor);
