<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
/*
 * 주문 상세 — SMT A/S 접수. 정본 docs/SMARTSMT_INTEGRATION.md §13.14.
 * orderinquiryview.php 가 SMT 확인 요청 섹션 다음에 include 한다($od_id 전제).
 *
 * 메일의 링크가 여기(#smt-as-{접수 id})로 온다 — 접수 UI 는 이 한 곳.
 * 판정·저장은 전부 sp-node 가 하고 여기서는 그린다:
 *   · 접수 = multipart POST+CSRF 브리지(spcb/api/smt-claim-create.php → POST /api/smt/claims, 사진 동반 1회 제출)
 *   · 접수할 수 있는가(배송 뒤 · 진행 중인 접수 없음)도 서버 판정을 그대로 보인다.
 * 모양은 PCB A/S 섹션(.sp_as_*)을 그대로 빌린다 — 새 CSS 가 없다.
 * ⚠ 담당자 아이디 · 귀책 판정 · 담당자의 기록 메모는 없다 — 서버가 고객 DTO 에서 이미 뺐다.
 */

$sp_smt_claim_orders = function_exists('sp_smt_claims') ? sp_smt_claims($od_id) : array();
// 접수할 수 있는 의뢰도, 내역도 없으면 섹션을 내지 않는다(빈 제목 방지).
$sp_smt_claim_visible = false;
foreach ($sp_smt_claim_orders as $sp_smt_co) {
    if (!empty($sp_smt_co['eligibility']['canSubmit']) || !empty($sp_smt_co['claims'])) {
        $sp_smt_claim_visible = true;
        break;
    }
}
if (!$sp_smt_claim_visible) return;

$sp_smt_claim_kinds    = sp_smt_claim_kinds();
$sp_smt_claim_remedies = sp_smt_claim_remedies();
?>
<section id="sp_smt_as_wrap">
    <h2>SMT A/S 접수</h2>
    <p class="sp_eq_intro">받으신 조립품에 문제가 있으면 접수해 주세요. 담당자가 검토 후 처리 방안을 안내드립니다.</p>

    <?php foreach ($sp_smt_claim_orders as $co):
        if (empty($co['eligibility']['canSubmit']) && empty($co['claims'])) continue;
        $co_qty = isset($co['qty']) ? (int) $co['qty'] : 0;
    ?>
    <div class="sp_eq_item">
        <div class="sp_eq_head">
            <strong class="sp_eq_proj"><?php echo get_text($co['title']); ?></strong>
            <?php if ($co_qty > 0): ?>
            <span class="sp_eq_due">주문 수량 <?php echo $co_qty; ?></span>
            <?php endif; ?>
        </div>

        <?php foreach ($co['claims'] as $cl):
            $st     = sp_smt_claim_status_label($cl['status']);
            $rework = sp_smt_claim_rework_label(isset($cl['reworkStatus']) ? $cl['reworkStatus'] : '');
        ?>
        <?php /* 행 앵커 — 접수 · 판정 메일의 링크가 여기로 온다. */ ?>
        <div class="sp_as_claim" id="smt-as-<?php echo (int) $cl['id']; ?>">
            <div class="sp_eq_head">
                <span class="sp_eq_badge <?php echo $st['cls']; ?>"><?php echo $st['label']; ?></span>
                <span class="sp_as_meta">
                    <?php echo isset($sp_smt_claim_kinds[$cl['kind']]) ? $sp_smt_claim_kinds[$cl['kind']] : get_text($cl['kind']); ?>
                    · 문제 수량 <?php echo (int) $cl['affectedQty']; ?><?php if ((int) $cl['orderedQty'] > 0) echo '/' . (int) $cl['orderedQty']; ?>
                    · <?php echo date('Y-m-d', strtotime($cl['submittedAt'])); ?>
                </span>
            </div>
            <div class="sp_eq_msg"><?php echo nl2br(get_text($cl['description'])); ?></div>
            <?php if (!empty($cl['adminResponse'])): ?>
            <p class="sp_as_reply">
                <b>답변<?php
                    $sp_smt_res_label = sp_smt_claim_resolution_label(isset($cl['resolutionKind']) ? $cl['resolutionKind'] : '');
                    if ($sp_smt_res_label !== '') echo ' · ' . $sp_smt_res_label;
                ?></b> — <?php echo nl2br(get_text($cl['adminResponse'])); ?>
            </p>
            <?php if ($rework !== null): ?>
            <p class="sp_eq_done sp_smt_as_rework">
                재작업 진행: <b><?php echo $rework['label']; ?></b>
                <span class="sp_eq_note"><?php echo $rework['note']; ?></span>
            </p>
            <?php endif; ?>
            <?php elseif ($cl['status'] === 'open' || $cl['status'] === 'reviewing'): ?>
            <p class="sp_eq_done">담당자가 확인하고 있습니다 — 결과는 이메일과 이 화면에서 안내됩니다.</p>
            <?php endif; ?>
        </div>
        <?php endforeach; ?>

        <?php if (!empty($co['eligibility']['canSubmit'])): ?>
        <details class="sp_as_form_wrap">
            <summary>A/S 접수하기</summary>
            <form method="post" action="<?php echo G5_URL; ?>/spcb/api/smt-claim-create" enctype="multipart/form-data" class="sp_as_form sp_smt_as_form">
                <!-- get_token() 은 값만 반환한다(hidden 을 출력하지 않는다). -->
                <input type="hidden" name="token" value="<?php echo get_token(); ?>">
                <input type="hidden" name="od_id" value="<?php echo get_text($od_id); ?>">
                <input type="hidden" name="order_row_id" value="<?php echo (int) $co['orderRowId']; ?>">
                <div class="sp_as_grid">
                    <label>문제 유형
                        <select name="kind" required>
                            <?php foreach ($sp_smt_claim_kinds as $k => $lb): ?>
                            <option value="<?php echo $k; ?>"><?php echo $lb; ?></option>
                            <?php endforeach; ?>
                        </select>
                    </label>
                    <label>문제 수량
                        <input type="number" name="affected_qty" min="1" <?php if ($co_qty > 0) echo 'max="' . $co_qty . '"'; ?> value="<?php echo $co_qty > 0 ? $co_qty : 1; ?>" required>
                    </label>
                    <label>희망 처리
                        <select name="requested_remedy" required>
                            <?php foreach ($sp_smt_claim_remedies as $k => $lb): ?>
                            <option value="<?php echo $k; ?>"><?php echo $lb; ?></option>
                            <?php endforeach; ?>
                        </select>
                    </label>
                </div>
                <label class="sp_eq_note_label">증상 설명 <span>(어떤 문제인지 구체적으로 적어 주세요)</span>
                    <textarea name="description" rows="3" maxlength="2000" required placeholder="예) 10장 중 3장에서 U3 주변 납땜 브리지로 전원이 들어오지 않습니다."></textarea>
                </label>
                <label class="sp_eq_note_label">사진·자료 <span>(불량 부위 사진이 있으면 처리가 빨라집니다)</span>
                    <input type="file" name="photos[]" multiple accept="image/*,.pdf,.zip">
                </label>
                <label class="sp_as_ack">
                    <input type="checkbox" name="acknowledge" value="1" required>
                    접수만으로 주문 취소·환불이 자동 진행되지 않음을 확인했습니다.
                </label>
                <div class="sp_eq_btns">
                    <button type="submit" class="sp_eq_approve">A/S 접수</button>
                </div>
            </form>
        </details>
        <?php elseif (!empty($co['eligibility']['reason']) && $co['eligibility']['reason'] === 'ACTIVE_CLAIM'): ?>
        <p class="sp_eq_done">처리 중인 접수가 있어 새 접수는 잠시 닫혀 있습니다.</p>
        <?php endif; ?>
    </div>
    <?php endforeach; ?>
</section>
