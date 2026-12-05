<?php
if (!defined('_GNUBOARD_')) exit;

// ── SMT 의뢰의 클레임 · A/S — 고객 화면 브리지 (docs/SMARTSMT_INTEGRATION.md §13.14) ─────────────
// 판정·저장은 전부 sp-node(/api/smt/claims*)가 하고 여기서는 부르고 그리기만 한다(PHP 는 sp_* 에 쓰지 않는다).
// 전송은 sp_pcb_eq.extend.php 의 sp_pcb_node_call(2분 회원 JWT → 127.0.0.1:3333 직결)을 빌린다 —
// **함수 안에서만** 부르고 function_exists 로 가드한다(sp_smt_eq 관례).
// 접수(사진 동반 POST)는 spcb/api/smt-claim-create 브리지가 multipart 로 중계한다.
// PCB A/S(sp_pcb_claim.extend.php)와 같은 틀이다 — 사전은 SMT 것을 따로 둔다(유형 · 희망 처리 · 처리 방식 · 재작업 단계).

// 주문 상세 — 이 주문의 SMT 의뢰마다 접수 자격과 내역. 실패·비로그인·없음은 빈 배열(섹션을 감춘다).
function sp_smt_claims($od_id)
{
    if (!function_exists('sp_pcb_node_call')) return array();
    $res = sp_pcb_node_call('GET', '/api/smt/claims?odId=' . rawurlencode((string) $od_id));
    if ($res === null || $res['status'] !== 200) return array();
    if (!isset($res['json']['data']['orders']) || !is_array($res['json']['data']['orders'])) return array();
    return $res['json']['data']['orders'];
}

// 마이페이지 — 주문을 가로지르는 내 SMT A/S. scope=open(진행 중) | all. 접수 UI 는 없다(주문 상세 한 곳).
function sp_smt_claims_mine($scope = 'open')
{
    $empty = array('claims' => array(), 'openCount' => 0);
    if (!function_exists('sp_pcb_node_call')) return $empty;
    $scope = $scope === 'all' ? 'all' : 'open';
    $res = sp_pcb_node_call('GET', '/api/smt/claims/mine?scope=' . $scope);
    if ($res === null || $res['status'] !== 200 || !isset($res['json']['data'])) return $empty;
    $data = $res['json']['data'];
    return array(
        'claims'    => isset($data['claims']) && is_array($data['claims']) ? $data['claims'] : array(),
        'openCount' => isset($data['openCount']) ? (int) $data['openCount'] : 0,
    );
}

// 사이드바 배지 — 진행 중(접수됨 · 검토 중) 건수. 모든 계정 페이지에서 그려지므로 API 대신 DB 직접 count
// (sp_pcb_claim_active_count 관례). ⚠ 판정이 아니라 세기다.
function sp_smt_claim_active_count($mb_id)
{
    if ($mb_id === '' || $mb_id === null) return 0;
    $esc = function_exists('sql_real_escape_string') ? sql_real_escape_string($mb_id) : addslashes($mb_id);
    $row = sql_fetch(" select count(*) as cnt from sp_smt_claim
                        where mbId = '{$esc}' and status in ('open', 'reviewing') ", false);
    return ($row === false || $row === null || !isset($row['cnt'])) ? 0 : (int) $row['cnt'];
}

// 상태 라벨 — 계약 SMT_CLAIM_STATUS_LABELS 와 수동 동기. 배지 클래스는 제조 확인 문법 재사용.
function sp_smt_claim_status_label($status)
{
    switch ((string) $status) {
        case 'reviewing': return array('label' => '검토 중',   'cls' => 'sp_eq_wait');
        case 'resolved':  return array('label' => '처리 완료', 'cls' => 'sp_eq_ok');
        case 'rejected':  return array('label' => '처리 불가', 'cls' => 'sp_eq_no');
        default:          return array('label' => '접수됨',   'cls' => 'sp_eq_wait');
    }
}

// 유형 라벨 — 계약 SMT_CLAIM_KIND_LABELS 와 수동 동기. 폼 select 와 내역 표기가 같이 쓴다.
function sp_smt_claim_kinds()
{
    return array(
        'assembly' => '조립 불량(납땜 · 미실장 · 틀어짐)',
        'part'     => '부품 문제(오삽 · 누락 · 불량)',
        'pcb'      => 'PCB 불량',
        'damaged'  => '파손',
        'shortage' => '수량 부족',
        'other'    => '기타',
    );
}

// 희망 처리 라벨 — 계약 SMT_CLAIM_REMEDY_LABELS 와 수동 동기.
function sp_smt_claim_remedies()
{
    return array(
        'rework'  => '재작업 · 수리 희망',
        'refund'  => '환불 희망',
        'consult' => '상담 요청',
    );
}

// 처리 방식 라벨 — 계약 SMT_CLAIM_RESOLUTION_LABELS 와 수동 동기.
function sp_smt_claim_resolution_label($kind)
{
    switch ((string) $kind) {
        case 'rework':              return '재작업(A/S)';
        case 'refund_coordination': return '환불 협의';
        case 'guidance':            return '안내 · 상담 종결';
        default:                    return '';
    }
}

// 재작업 진행 — 계약 SMT_REWORK_STAGE_LABELS 와 수동 동기. 고객에게는 "지금 무엇을 기다리는가"로 풀어 말한다.
function sp_smt_claim_rework_label($stage)
{
    switch ((string) $stage) {
        case 'waiting_return': return array('label' => '회수 대기',   'note' => '안내드린 주소로 제품을 보내 주세요.');
        case 'returned':       return array('label' => '회수 입고',   'note' => '보내 주신 제품이 도착했습니다 — 곧 재작업을 시작합니다.');
        case 'reworking':      return array('label' => '재작업 중',   'note' => '재작업을 진행하고 있습니다.');
        case 'shipped':        return array('label' => '재발송 완료', 'note' => '재작업한 제품을 다시 보내 드렸습니다.');
        default:               return null;
    }
}
