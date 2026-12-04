<?php
if (!defined('_GNUBOARD_')) exit;

// ── SMT 의뢰의 고객 확인 요청 — 고객 화면 브리지 (docs/SMARTSMT_INTEGRATION.md §13.9) ─────────────
// 판정·저장은 전부 sp-node(/api/smt/eqs*)가 하고 여기서는 부르고 그리기만 한다(PHP 는 sp_* 에 쓰지 않는다).
// 전송은 sp_pcb_eq.extend.php 의 sp_pcb_node_call(2분 회원 JWT → 127.0.0.1:3333 직결)을 빌린다 —
// **함수 안에서만** 부르고 function_exists 로 가드한다(sp_bom_confirm 관례).
// 한 회차형이다: 담당자가 확인할 것을 적어 보낸다 → 고객이 주문내역 상세에서 항목마다 회신한다 → 담당자가 확인을 마친다.
// 조립(assembly)과 부품(parts) 두 주제가 있다. PCB 제조 확인은 PCB 쪽 브리지(sp_pcb_eq)가 그대로 맡는다 —
// SMT 주문이면 sp-node 가 그 의뢰의 PCB 파트 요청을 같은 주문에 실어 준다.

// 주문 상세 — 이 주문의 확인 요청(최신 먼저). 실패하면 빈 배열(섹션을 감춘다).
function sp_smt_eqs($od_id)
{
    if (!function_exists('sp_pcb_node_call')) return array();
    $res = sp_pcb_node_call('GET', '/api/smt/eqs?odId=' . rawurlencode((string) $od_id));
    if ($res === null || $res['status'] !== 200 || !isset($res['json']['data']['eqs'])) return array();
    return $res['json']['data']['eqs'];
}

// 마이페이지 목록(/shop/eq) — scope=open(회신할 것만) | all. 회신 UI 는 없다(주문 상세 한 곳).
function sp_smt_eqs_mine($scope = 'open')
{
    $empty = array('eqs' => array(), 'openCount' => 0);
    if (!function_exists('sp_pcb_node_call')) return $empty;
    $scope = $scope === 'all' ? 'all' : 'open';
    $res = sp_pcb_node_call('GET', '/api/smt/eqs/mine?scope=' . $scope);
    if ($res === null || $res['status'] !== 200 || !isset($res['json']['data'])) return $empty;
    $data = $res['json']['data'];
    return array(
        'eqs'       => isset($data['eqs']) && is_array($data['eqs']) ? $data['eqs'] : array(),
        'openCount' => isset($data['openCount']) ? (int) $data['openCount'] : 0,
    );
}

// 사이드바·요약 배지 — 회신할 것(requested) 수. 모든 계정 페이지에서 그려지므로 API 대신 DB 직접 count
// (sp_pcb_eq_open_count 관례). sp-node 의 openCount 와 같은 모수다: 의뢰의 주인(ownerMbId)이 나인 회신 대기.
function sp_smt_eq_open_count($mb_id)
{
    if ($mb_id === '' || $mb_id === null) return 0;
    $esc = function_exists('sql_real_escape_string') ? sql_real_escape_string($mb_id) : addslashes($mb_id);
    $row = sql_fetch(" select count(*) as cnt
                         from sp_smt_eq e
                         join sp_smt_order o on o.id = e.orderRefId
                        where o.ownerMbId = '{$esc}' and e.status = 'requested' ", false);
    return ($row === false || $row === null) ? 0 : (int) $row['cnt'];
}

// 상태 라벨 — 계약 SMT_EQ_CUSTOMER_STATUS_LABELS 와 수동 동기(배지 클래스는 제조 확인 문법 재사용).
function sp_smt_eq_status_label($status)
{
    switch ((string) $status) {
        case 'answered': return array('label' => '회신 완료', 'cls' => 'sp_eq_wait');
        case 'closed':   return array('label' => '확인 완료', 'cls' => 'sp_eq_ok');
        case 'canceled': return array('label' => '요청 취소', 'cls' => 'sp_eq_off');
        default:         return array('label' => '확인 대기', 'cls' => 'sp_eq_no');
    }
}

// 주제 라벨 — 계약 SMT_EQ_TOPIC_LABELS 와 수동 동기.
function sp_smt_eq_topic_label($topic)
{
    return (string) $topic === 'parts' ? '부품' : '조립';
}

// 회신이 거절돼 되돌아올 때 고객이 적은 값을 **한 번** 되살린다(세션 플래시, sp_pcb_eq_answer_draft_* 와 같은 생각).
function sp_smt_eq_draft_save($eq_id, $answers)
{
    $all = get_session('sp_smt_eq_draft');
    if (!is_array($all)) $all = array();
    $all[(int) $eq_id] = array('answers' => $answers, 'at' => time());
    set_session('sp_smt_eq_draft', $all);
}

// 위에서 남긴 값을 꺼내고 지운다. 30분 지난 것은 버린다. 없으면 빈 배열.
function sp_smt_eq_draft_take($eq_id)
{
    $all = get_session('sp_smt_eq_draft');
    $eq_id = (int) $eq_id;
    if (!is_array($all) || !isset($all[$eq_id])) return array();
    $draft = $all[$eq_id];
    unset($all[$eq_id]);
    set_session('sp_smt_eq_draft', $all);
    if (!is_array($draft) || !isset($draft['at']) || time() - (int) $draft['at'] > 1800) return array();
    return isset($draft['answers']) && is_array($draft['answers']) ? $draft['answers'] : array();
}
