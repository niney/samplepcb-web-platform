<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가
/*
 * 주문 상세 — SMT 확인 요청(조립 · 부품). 정본 docs/SMARTSMT_INTEGRATION.md §13.9.
 * orderinquiryview.php 가 부품 확인 섹션 다음에 include 한다($od_id 전제).
 *
 * 메일·마이페이지 목록(/shop/eq)의 링크가 모두 여기(#smt-eq-{요청 id})로 온다 — 회신 UI 는 이 한 곳.
 * 판정·저장은 전부 sp-node 가 하고 여기서는 그린다:
 *   · 회신 = POST+CSRF 브리지(spcb/api/smt-eq-answer.php → POST /api/smt/eqs/:id/answer)
 * 한 회차형이다 — 항목마다 회신을 적어 한 번에 보낸다. 금액이 바뀌는 일은 없다.
 * ⚠ 누가 물었는지(담당자 아이디) · 내부 확인 메모는 없다 — 서버가 고객 DTO 에서 이미 뺐다.
 */

$sp_smt_eq_list = function_exists('sp_smt_eqs') ? sp_smt_eqs($od_id) : array();
if (!$sp_smt_eq_list) return;

$sp_smt_eq_has_open = false;
foreach ($sp_smt_eq_list as $sp_smt_eq_row) {
    if ($sp_smt_eq_row['status'] === 'requested') { $sp_smt_eq_has_open = true; break; }
}
?>
<section id="sp_smt_eq_wrap">
    <h2><?php echo $sp_smt_eq_has_open ? 'SMT 확인 요청' : 'SMT 확인 이력'; ?></h2>
    <p class="sp_eq_intro">
        <?php if ($sp_smt_eq_has_open): ?>
            조립을 진행하기 전에 확인이 필요한 사항입니다. 항목마다 회신을 적어 보내 주세요.
        <?php else: ?>
            지난 확인 내역입니다 — 지금 회신하실 것은 없습니다.
        <?php endif; ?>
    </p>

    <?php foreach ($sp_smt_eq_list as $eq):
        $st    = sp_smt_eq_status_label($eq['status']);
        $open  = ($eq['status'] === 'requested');
        $eid   = (int) $eq['id'];
        $items = isset($eq['items']) && is_array($eq['items']) ? $eq['items'] : array();
        // 회신이 거절돼 돌아왔으면 적었던 값을 한 번 되살린다.
        $draft = $open ? sp_smt_eq_draft_take($eid) : array();
    ?>
    <div class="sp_eq_item <?php echo $open ? 'sp_eq_open' : ''; ?>" id="smt-eq-<?php echo $eid; ?>">
        <div class="sp_eq_head">
            <span class="sp_eq_badge <?php echo $st['cls']; ?>"><?php echo $st['label']; ?></span>
            <strong class="sp_eq_proj"><?php echo get_text($eq['projectName']); ?></strong>
            <span class="sp_smt_eq_topic"><?php echo sp_smt_eq_topic_label($eq['topic']); ?></span>
            <span class="sp_eq_due">요청 <?php echo date('Y-m-d', strtotime($eq['requestedAt'])); ?></span>
        </div>

        <?php if (trim((string) $eq['message']) !== ''): ?>
        <div class="sp_eq_msg"><?php echo nl2br(get_text($eq['message'])); ?></div>
        <?php endif; ?>

        <?php if ($open): ?>
        <form method="post" action="<?php echo G5_URL; ?>/spcb/api/smt-eq-answer" class="sp_smt_eq_form">
            <!-- get_token() 은 값만 반환한다(hidden 을 출력하지 않는다). -->
            <input type="hidden" name="token" value="<?php echo get_token(); ?>">
            <input type="hidden" name="od_id" value="<?php echo get_text($od_id); ?>">
            <input type="hidden" name="eq_id" value="<?php echo $eid; ?>">
            <input type="hidden" name="version" value="<?php echo (int) $eq['version']; ?>">
            <ol class="sp_smt_eq_list">
                <?php foreach ($items as $n => $item): ?>
                <li class="sp_smt_eq_q">
                    <div class="sp_smt_eq_qh">
                        <span class="sp_eqi_no"><?php echo $n + 1; ?></span>
                        <div class="sp_smt_eq_qt"><?php echo nl2br(get_text($item['question'])); ?></div>
                    </div>
                    <label class="sp_eq_note_label">
                        회신
                        <textarea name="answer[<?php echo $n; ?>]" rows="2" maxlength="2000" required
                                  placeholder="예) 거버 기준으로 진행해 주세요."><?php echo isset($draft[$n]) ? get_text($draft[$n]) : ''; ?></textarea>
                    </label>
                </li>
                <?php endforeach; ?>
            </ol>
            <div class="sp_eq_btns">
                <button type="submit" class="sp_eq_approve">회신 보내기</button>
            </div>
        </form>
        <?php else: ?>
        <ol class="sp_smt_eq_list">
            <?php foreach ($items as $n => $item): ?>
            <li class="sp_smt_eq_q is-readonly">
                <div class="sp_smt_eq_qh">
                    <span class="sp_eqi_no"><?php echo $n + 1; ?></span>
                    <div class="sp_smt_eq_qt"><?php echo nl2br(get_text($item['question'])); ?></div>
                </div>
                <?php if (isset($item['answer']) && $item['answer'] !== null && $item['answer'] !== ''): ?>
                <div class="sp_smt_eq_a"><b>회신</b> <?php echo nl2br(get_text($item['answer'])); ?></div>
                <?php endif; ?>
            </li>
            <?php endforeach; ?>
        </ol>
        <p class="sp_eq_done">
            <?php echo $st['label']; ?>
            <?php if (!empty($eq['answeredAt'])): ?>
                · 회신 <?php echo date('Y-m-d', strtotime($eq['answeredAt'])); ?>
            <?php endif; ?>
            <?php if ($eq['status'] === 'answered'): ?>
                <span class="sp_eq_note">담당자가 회신을 확인하고 있습니다 — 따로 하실 일은 없습니다.</span>
            <?php elseif ($eq['status'] === 'closed' && empty($eq['answeredAt'])): ?>
                <span class="sp_eq_note">담당자가 따로 연락드려 확인을 마쳤습니다 — 따로 하실 일은 없습니다.</span>
            <?php elseif ($eq['status'] === 'canceled'): ?>
                <span class="sp_eq_note">회신 요청이 취소되었습니다 — 따로 하실 일은 없습니다.</span>
            <?php endif; ?>
        </p>
        <?php endif; ?>
    </div>
    <?php endforeach; ?>
</section>
<script>
// 한 번 보내면 고칠 수 없어 한 번 더 묻는다(공용 팝업 theme/sp-lite/js/sp-dialog.js — 제조 확인과 같은 방식).
document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form.classList || !form.classList.contains('sp_smt_eq_form')) return;
    if (form.dataset.spConfirmed === '1') return; // 승낙 후 재제출 — 그대로 통과
    e.preventDefault();
    var empty = Array.prototype.some.call(form.querySelectorAll('textarea'), function (t) { return t.value.trim() === ''; });
    if (empty) {
        window.spDialog.alert('모든 항목에 회신을 적어 주세요.', { tone: 'danger' });
        return;
    }
    window.spDialog
        .confirm('이 내용으로 회신을 보내시겠습니까?\n보낸 뒤에는 고칠 수 없습니다.', { title: 'SMT 확인 회신', tone: 'success', okText: '회신 보내기' })
        .then(function (ok) {
            if (!ok) return;
            form.dataset.spConfirmed = '1';
            form.submit();
        });
});
</script>
