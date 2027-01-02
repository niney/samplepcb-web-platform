<?php
if (!defined("_GNUBOARD_")) exit; // 개별 페이지 접근 불가

$g5['title'] = '상세주문내역';
include_once('./_head.php');

// LG 현금영수증 JS
if($od['od_pg'] == 'lg') {
    if($default['de_card_test']) {
    echo '<script language="JavaScript" src="'.SHOP_TOSSPAYMENTS_CASHRECEIPT_TEST_JS.'"></script>'.PHP_EOL;
    } else {
        echo '<script language="JavaScript" src="'.SHOP_TOSSPAYMENTS_CASHRECEIPT_REAL_JS.'"></script>'.PHP_EOL;
    }
}
?>

<!-- 주문상세내역 시작 { -->
<div id="sod_fin" class="sp-od">
    <?php
    // ── 머리줄(Figma 103:4561) — 제목 아래 '주문일자 : YYYY.MM.DD  주문번호 : …'. 시안의 '2026.0801' 은
    // 오타로 보고 Y.m.d 로 찍는다(사용자 결정 08-25). 주문번호 파랑은 링크가 아니라 강조색.
    $sp_od_date = ($od['od_time'] && $od['od_time'] !== '0000-00-00 00:00:00') ? date('Y.m.d', strtotime($od['od_time'])) : '';
    ?>
    <div id="sod_fin_no" class="sp-od__meta">
        <?php if ($sp_od_date !== ''): ?><span class="sp-od__meta-item"><span class="sp-od__meta-k">주문일자 :</span> <span class="sp-od__meta-v"><?php echo $sp_od_date; ?></span></span><?php endif; ?>
        <span class="sp-od__meta-item"><span class="sp-od__meta-k">주문번호 :</span> <strong class="sp-od__meta-no"><?php echo $od_id; ?></strong></span>
    </div>

    <?php
    // 무통장 입금 안내 — 주문 직후 고객이 도착하는 화면이 여기다(orderformupdate.php 가 전용
    // 완료 페이지 없이 이리로 보낸다). 그런데 정작 "얼마를 어디로" 는 페이지 한참 아래 결제정보
    // 안에 흩어져 있고, 결제금액 칸은 미입금이면 '아직 입금되지 않았거나…' 로 뜬다. 선입금 후
    // 제조인 PCB 에서 가장 비싼 마찰이라 상단에 못박는다. 계산식은 아래 결제정보 블록과 동일.
    $sp_notice_misu = ($od['od_cart_price'] + $od['od_send_cost'] + $od['od_send_cost2']
                        - $od['od_cart_coupon'] - $od['od_coupon'] - $od['od_send_coupon']
                        - $od['od_cancel_price'])
                    - ($od['od_receipt_price'] + $od['od_receipt_point']);
    $sp_show_deposit_notice = ($od['od_settle_case'] === '무통장')
                            && $sp_notice_misu > 0
                            && !in_array($od['od_status'], array('취소', '반품', '품절'), true);
    if ($sp_show_deposit_notice):
    ?>
    <div class="sp-deposit-notice">
        <div class="sp-deposit-notice__head">
            <b>입금 안내</b>
            <?php if ($od['od_status'] === '주문'): ?>
            <span>아직 입금이 확인되지 않았습니다 — 아래 계좌로 입금해 주시면 제작이 시작됩니다.</span>
            <?php else: ?>
            <?php // od 는 입금 이후인데 미수가 남은 경우(일부 입금·조정) — "확인되지 않았다"는 배지 '입금완료'와 딴말이다(08-25 실측). ?>
            <span>입금이 일부 확인되었습니다 — 남은 금액을 아래 계좌로 입금해 주세요.</span>
            <?php endif; ?>
        </div>
        <dl class="sp-deposit-notice__list">
            <div>
                <dt>입금하실 금액</dt>
                <dd class="sp-deposit-notice__amount"><?php echo display_price($sp_notice_misu); ?></dd>
            </div>
            <?php if ($od['od_bank_account']): ?>
            <div>
                <dt>입금 계좌</dt>
                <dd>
                    <span id="sp-deposit-account"><?php echo get_text($od['od_bank_account']); ?></span>
                    <button type="button" class="sp-deposit-notice__copy" onclick="spCopyDepositAccount(this)">복사</button>
                </dd>
            </div>
            <?php endif; ?>
            <?php if ($od['od_deposit_name']): ?>
            <div>
                <dt>입금자명</dt>
                <dd><?php echo get_text($od['od_deposit_name']); ?></dd>
            </div>
            <?php endif; ?>
        </dl>
        <p class="sp-deposit-notice__note">입금자명이 다르면 확인이 늦어질 수 있습니다. 입금이 확인되면 메일로 알려드립니다.</p>
    </div>
    <script>
    function spCopyDepositAccount(btn) {
        var el = document.getElementById('sp-deposit-account');
        if (!el) return;
        var text = el.textContent.trim();
        var done = function () {
            var prev = btn.textContent;
            btn.textContent = '복사됨';
            setTimeout(function () { btn.textContent = prev; }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, function () {});
            return;
        }
        // 구형 브라우저·비 HTTPS 폴백
        var ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) {}
        document.body.removeChild(ta);
    }
    </script>
    <?php endif; ?>
    <?php
    // ── 주문 진행(트랙 공용, od 무접촉) — 줄 배지·진행 카드·스텝퍼가 **같은 응답**을 쓴다(한 번만 부른다).
    // 결제 뒤·배송 전 구간의 줄은 od 라벨 대신 이 진행이 배지다(08-25 교정 — 그전엔 카드만 움직이고
    // 줄·목록은 '입금완료'였다). PCB 는 협력 트랙, BOM 은 조달·물류(§6.35) 파생. ctId 로 줄에 붙인다.
    $sp_progress = function_exists('sp_pcb_progress') ? sp_pcb_progress($od_id) : array();
    $sp_progress_by_ct = array();
    $sp_progress_has_bom = false;
    $sp_progress_has_smt = false;
    $sp_progress_has_file = false;
    foreach ($sp_progress as $sp_pg) {
        if (isset($sp_pg['ctId']) && $sp_pg['ctId'] !== null) $sp_progress_by_ct[(int) $sp_pg['ctId']] = $sp_pg;
        if (isset($sp_pg['track']) && $sp_pg['track'] === 'bom') $sp_progress_has_bom = true;
        if (isset($sp_pg['track']) && $sp_pg['track'] === 'smt') $sp_progress_has_smt = true;
        if (!empty($sp_pg['coordFile'])) $sp_progress_has_file = true;
    }
    // 진행 카드 표시 규칙(08-25 보류 결정 ⑩ — 두 변형을 보고 고른다) — 줄 배지·스텝퍼가 같은 진행을 보이므로
    // 카드는 **더 말할 게 있을 때만**: 좌표파일 링크가 있거나, 줄이 둘 이상이라 줄마다 단계가 다를 수 있을 때.
    // SMT 조립 주문은 줄이 하나여도 보인다 — 긴 문구가 자재마다의 단계를 말한다(배지의 짧은 문구에는 없다).
    // 'always' 로 바꾸면 예전처럼 진행이 있으면 항상 보인다.
    $sp_progress_card_mode = 'auto';
    $sp_progress_card = $sp_progress && ($sp_progress_card_mode === 'always' || $sp_progress_has_file || $sp_progress_has_smt || count($sp_progress) >= 2);
    // 스텝퍼(Figma 103:4561) — 트랙별 칸 세트 + od 축 + 가장 느린 진행. 지난 칸·앞 칸은 같은 회색, 현재 칸만 검정(시안대로).
    if (function_exists('sp_order_customer_steps')):
        $sp_track = sp_order_track($od_id);
        // 칸 세트는 트랙과 같되, 조립을 시키지 않은 SMT 주문은 조립 칸이 없다(§23). data-track 은 트랙 그대로 둔다.
        $sp_steps_track = function_exists('sp_order_steps_track') ? sp_order_steps_track($sp_track, $sp_progress) : $sp_track;
        $sp_slowest = sp_order_slowest_progress($sp_progress);
        $sp_steps = sp_order_customer_steps($od['od_status'], $sp_steps_track, $sp_slowest ? $sp_slowest['stage'] : null);
        // 단계 설명(옛 '상태설명보기' 재배치 — 기능은 남기고 자리만 옮겼다) — 트랙별 문구(PCB/부품이 다르다).
        // 취소 주문은 칸이 없으니 트랙의 전체 칸을 빌려 설명만 보인다.
        $sp_step_notes = function_exists('sp_order_customer_step_notes') ? sp_order_customer_step_notes($sp_steps_track) : array();
        $sp_step_labels = $sp_steps['mode'] === 'steps' ? $sp_steps['steps'] : sp_order_customer_steps('입금', $sp_steps_track, null)['steps'];
    ?>
    <section class="sp-steps-wrap" aria-label="주문 진행 단계" data-track="<?php echo $sp_track; ?>" data-steps="<?php echo $sp_steps_track; ?>">
        <?php if ($sp_steps['mode'] === 'cancel'): ?>
        <div class="sp-steps__cancel"><span class="status_06 sp-steps__cancel-badge"><?php echo $sp_steps['label']; ?></span> <span class="sp-steps__note">이 주문은 종료되었습니다. 아래 내역은 참고용입니다.</span></div>
        <?php else: $sp_step_last = count($sp_steps['steps']) - 1; ?>
        <ol class="sp-steps">
            <?php foreach ($sp_steps['steps'] as $sp_i => $sp_label):
                $sp_cls = $sp_i < $sp_steps['current'] ? 'is-done' : ($sp_i === $sp_steps['current'] ? 'is-current' : 'is-todo'); ?>
            <li class="sp-steps__item <?php echo $sp_cls; ?>"<?php echo $sp_i === $sp_steps['current'] ? ' aria-current="step"' : ''; ?>><span class="sp-steps__dot"><?php echo $sp_label; ?></span></li>
            <?php if ($sp_i < $sp_step_last): ?><li class="sp-steps__sep" aria-hidden="true">›</li><?php endif; ?>
            <?php endforeach; ?>
        </ol>
        <?php if ($sp_steps['note'] !== ''): ?><p class="sp-steps__note"><?php echo $sp_steps['note']; ?></p><?php endif; ?>
        <?php endif; ?>
        <?php if ($sp_step_notes): ?>
        <div id="sod_sts_wrap">
            <span class="sound_only">주문 단계 설명</span>
            <button type="button" id="sod_sts_explan_open" class="sp-steps__help">단계 설명 보기</button>
            <div id="sod_sts_explan">
                <dl id="sod_fin_legend">
                    <?php foreach ($sp_step_labels as $sp_lb): if (!isset($sp_step_notes[$sp_lb])) continue; ?>
                    <dt><?php echo $sp_lb; ?></dt>
                    <dd><?php echo $sp_step_notes[$sp_lb]; ?></dd>
                    <?php endforeach; ?>
                    <?php foreach ($sp_step_notes as $sp_lb => $sp_desc): if (in_array($sp_lb, $sp_step_labels, true)) continue; ?>
                    <dt><?php echo $sp_lb; ?></dt>
                    <dd><?php echo $sp_desc; ?></dd>
                    <?php endforeach; ?>
                </dl>
                <button type="button" id="sod_sts_explan_close" class="sp-steps__help">설명 닫기</button>
            </div>
        </div>
        <?php endif; ?>
    </section>
    <?php endif; ?>

    <?php
    // 줄 수(옵션 줄 포함) — 시안 '주문 상품 N개'. 아래 표 루프가 세기 전에 제목이 먼저 나오므로 따로 센다.
    $sp_line_sum = function_exists('sp_order_line_status_summary') ? sp_order_line_status_summary($od_id) : array('total' => 0);
    ?>
    <section id="sod_fin_list">
        <h2>주문 상품 <b><?php echo number_format((int) $sp_line_sum['total']); ?></b>개</h2>

        <?php
        $st_count1 = $st_count2 = 0;
        $custom_cancel = false;

        $sql = " select it_id, it_name, ct_send_cost, it_sc_type
                    from {$g5['g5_shop_cart_table']}
                    where od_id = '$od_id'
                    group by it_id
                    order by ct_id ";
        $result = sql_query($sql);
        ?>
        
        <div class="tbl_head03 tbl_wrap">
			<table>
	            <thead>
	            <tr class="th_line">
	            	<th scope="col" id="th_itname">상품명</th>
	                <th scope="col" id="th_itqty">총수량</th>
	                <th scope="col" id="th_itprice">판매가</th>
	                <th scope="col" id="th_itpt">포인트</th>
	                <th scope="col" id="th_itsd">배송비</th>
	                <th scope="col" id="th_itsum">소계</th>
	                <th scope="col" id="th_itst">상태</th>
	            </tr>
	            </thead>
	            <tbody>
	            <?php
	            for($i=0; $row=sql_fetch_array($result); $i++) {
	                $image = get_it_image($row['it_id'], 74, 74);
	
	                $sql = " select ct_id, it_name, ct_option, ct_qty, ct_price, ct_point, ct_status, io_type, io_price
	                            from {$g5['g5_shop_cart_table']}
	                            where od_id = '$od_id'
	                              and it_id = '{$row['it_id']}'
	                            order by io_type asc, ct_id asc ";
	                $res = sql_query($sql);
	                $rowspan = sql_num_rows($res) + 1;
	
	                // 합계금액 계산
	                $sql = " select SUM(IF(io_type = 1, (io_price * ct_qty), ((ct_price + io_price) * ct_qty))) as price,
	                                SUM(ct_qty) as qty
	                            from {$g5['g5_shop_cart_table']}
	                            where it_id = '{$row['it_id']}'
	                              and od_id = '$od_id' ";
	                $sum = sql_fetch($sql);
	
	                // 배송비
	                switch($row['ct_send_cost'])
	                {
	                    case 1:
	                        $ct_send_cost = '착불';
	                        break;
	                    case 2:
	                        $ct_send_cost = '무료';
	                        break;
	                    default:
	                        $ct_send_cost = '선불';
	                        break;
	                }
	
	                // 조건부무료
	                if($row['it_sc_type'] == 2) {
	                    $sendcost = get_item_sendcost($row['it_id'], $sum['price'], $sum['qty'], $od_id);
	
	                    if($sendcost == 0)
	                        $ct_send_cost = '무료';
	                }
	
	                for($k=0; $opt=sql_fetch_array($res); $k++) {
	                    if($opt['io_type'])
	                        $opt_price = $opt['io_price'];
	                    else
	                        $opt_price = $opt['ct_price'] + $opt['io_price'];
	
	                    $sell_price = $opt_price * $opt['ct_qty'];
	                    $point = $opt['ct_point'] * $opt['ct_qty'];

                    // 견적 행: 거버 썸네일 우선(서버 서명 URL), 없으면 위 템플릿 이미지 폴백.
                    // extend/sp_quote_cart.extend.php sp_quote_thumb_url() ④ 참조. 주문완료 후에도
                    // 카트 행(ct_id)이 od_id=주문번호로 살아있어 그대로 해석된다.
                    // 이름은 **줄(ct_id)별**로 찍는다 — 위 그룹 SELECT 는 it_id 로 묶여 있어
                    // $row['it_name'] 은 그룹 대표 하나뿐이다. PCB 견적은 전부 같은 템플릿
                    // 상품이라 한 주문서의 여러 줄이 통째로 같은 이름으로 보였다(여정 10호 X7):
                    // 어느 줄이 취소됐는지 고객이 화면에서 구별할 수 없었다. 줄별 이름은 이미
                    // 안쪽 SELECT 가 가져와 있다(it_name → $opt['it_name']).
                    $opt_it_name = isset($opt['it_name']) ? $opt['it_name'] : $row['it_name'];
                    $thumb = function_exists('sp_quote_thumb_url') ? sp_quote_thumb_url($opt['ct_id']) : '';
                    $row_image = $thumb !== ''
                        ? '<img src="'.$thumb.'" alt="'.get_text($opt_it_name).'" width="74" height="74">'
                        : $image;
	
	                    if($k == 0) {
	            ?>
	            <?php } ?>
	            <tr>
	                <td headers="th_itopt" class="td_prd">
	                	<div class="sod_img"><?php echo $row_image; ?></div>
	                	<div class="sod_name">
		                	<a<?php if (!sp_site_hidden('screen', 'shop-item')) { ?> href="<?php echo shop_item_url($row['it_id']); ?>"<?php } ?>><?php echo get_text($opt_it_name); ?></a><br>
		                	<div class="sod_opt"><?php echo get_text($opt['ct_option']); ?></div>
	                	</div>
	                </td>
	                <td headers="th_itqty" class="td_mngsmall"><?php echo number_format($opt['ct_qty']); ?></td>
	                <td headers="th_itprice" class="td_numbig text_right"><?php echo display_price($opt_price); ?></td>
	                <td headers="th_itpt" class="td_numbig text_right"><?php echo number_format($point); ?></td>
	                <td headers="th_itsd" class="td_dvr"><?php echo $ct_send_cost; ?></td>
	                <td headers="th_itsum" class="td_numbig text_right"><?php echo display_price($sell_price); ?></td>
	                <td headers="th_itst" class="td_mngsmall"><?php
	                    if (function_exists('sp_order_status_customer')) {
	                        $sp_sc = sp_order_status_customer(
	                            $opt['ct_status'],
	                            isset($sp_progress_by_ct[(int) $opt['ct_id']]) ? $sp_progress_by_ct[(int) $opt['ct_id']] : null
	                        );
	                        echo '<span class="'.$sp_sc['cls'].' sp_line_status">'.$sp_sc['label'].'</span>';
	                    } else {
	                        echo $opt['ct_status'];
	                    }
	                ?></td>
	            </tr>
	            <?php
	                    $tot_point       += $point;
	
	                    $st_count1++;
	                    if($opt['ct_status'] == '주문')
	                        $st_count2++;
	                }
	            }
	
	            // 주문 상품의 상태가 모두 주문이면 고객 취소 가능
	            if($st_count1 > 0 && $st_count1 == $st_count2)
	                $custom_cancel = true;
	            ?>
	            </tbody>
            </table>
        </div>

        <?php
        // ── PCB 제작 진행 단계(P4.13) — od 상태('입금' 등)와 별개로 실제 제작이
        // 어디까지 왔는지 보여준다(sp 축 파생, od 무접촉 — D6 수동 유지). 발주 전이면
        // 항목이 없어 섹션 자체가 나오지 않는다. 응답은 위(상품 표 앞)에서 한 번 받았다.
        // 카드는 항상 렌더하고 auto 규칙으로 숨길 땐 is-quiet — 두 변형(⑩)을 CSS 한 줄로 오갈 수 있게.
        if ($sp_progress):
        ?>
        <section id="sp_progress_wrap"<?php echo $sp_progress_card ? '' : ' class="is-quiet"'; ?>>
            <h2><?php echo ($sp_progress_has_bom || $sp_progress_has_smt) ? '진행 상황' : '제작 진행 상황'; ?></h2>
            <ul class="sp_progress_list">
                <?php foreach ($sp_progress as $pg): ?>
                <li class="sp_progress_item">
                    <?php // 단계별 색(08-25) — 그전엔 입고만 초록, 나머지는 전부 같은 대기색이었다. ?>
                    <span class="sp_eq_badge sp_stage_<?php echo preg_replace('/[^a-z_]/', '', (string) $pg['stage']); ?>">
                        <?php echo get_text($pg['label']); ?>
                    </span>
                    <strong class="sp_progress_proj"><?php echo get_text($pg['projectName']); ?></strong>
                    <?php
                    // 좌표파일(메탈마스크) — **통보 없는 열람**. 요청도 결정도 없이 그냥 놓아 둔다
                    // (요청하는 고객이 있어서다 — 사용자 결정 2026-08-16). 공개 여부·파일명 중립화는
                    // 전부 sp-node 판정이라 여기서는 있으면 링크만 건다.
                    if (!empty($pg['coordFile'])):
                    ?>
                    <a class="sp_progress_file" href="<?php echo sp_pcb_coord_file_url($pg['coordFile']['fileId']); ?>">
                        ⬇ <?php echo get_text($pg['coordFile']['name']); ?>
                    </a>
                    <?php endif; ?>
                </li>
                <?php endforeach; ?>
            </ul>
        </section>
        <?php endif; ?>

        <?php
        // ── PCB 제조 확인 요청(P4.1, docs/PCB_PARTNER_TRACK.md D16) ──────────────
        // 협력사 EQ 를 관리자가 고객에게 물어본 건. 판정·저장은 sp-node 가 하고 여기서는
        // 화면만 그린다. 메일의 [주문내역에서 확인하기] 는 이 섹션(#eq-{id})으로 온다.
        // ⚠ 협력사명·발주서 정보는 노출하지 않는다 — 고객에게 공급망을 드러내지 않는다.
        $sp_eq_reviews = function_exists('sp_pcb_eq_reviews') ? sp_pcb_eq_reviews($od_id) : array();
        // 작성 중(draft) 회차는 sp-node 가 고객 응답에서 뺀다(D20-1 관리자 검토 필수) — 혹시 새어
        // 들어와도 그리지 않는다(빈 폼·'준비 중' 줄이 고객에게 보이면 받은 적 없는 요청이 된다).
        $sp_eq_reviews = array_values(array_filter($sp_eq_reviews, function ($r) {
            return isset($r['status']) && $r['status'] !== 'draft';
        }));
        // 열린(회신 대기) 요청이 하나라도 있는지 — 안내문을 무조건 "승인 또는 반려해
        // 주세요"로 띄우면, 이미 끝났거나 취소된 이력만 남은 화면에서 없는 버튼을
        // 찾게 된다(2026-08-10 실측: 관리자 EQ 승인이 열린 요청을 자동 취소한 뒤
        // 완료된 주문에서도 이 문장이 그대로 떴다). 형식별로 따로 센다 — 문항형(D20)에는
        // 승인·반려가 없고 항목마다 고른다.
        $sp_eq_open_msg = false;
        $sp_eq_open_items = false;
        foreach ($sp_eq_reviews as $sp_eq_rv) {
            if ($sp_eq_rv['status'] !== 'requested') continue;
            if (isset($sp_eq_rv['format']) && $sp_eq_rv['format'] === 'items') $sp_eq_open_items = true;
            else $sp_eq_open_msg = true;
        }
        $sp_eq_has_open = $sp_eq_open_msg || $sp_eq_open_items;
        if ($sp_eq_reviews):
        ?>
        <section id="sp_eq_wrap">
            <h2><?php echo $sp_eq_has_open ? '제조 확인 요청' : '제조 확인 이력'; ?></h2>
            <p class="sp_eq_intro">
                <?php if ($sp_eq_open_msg && $sp_eq_open_items): ?>
                    제조 전 확인이 필요한 사항입니다. 요청마다 내용을 보시고 회신해 주세요.
                <?php elseif ($sp_eq_open_items): ?>
                    제조 전 확인이 필요한 사항입니다. 항목마다 원하시는 처리 방법을 골라 회신해 주세요.
                <?php elseif ($sp_eq_open_msg): ?>
                    제조 전 확인이 필요한 사항입니다. 내용을 보시고 승인 또는 반려해 주세요.
                <?php else: ?>
                    지난 제조 확인 내역입니다 — 지금 회신하실 것은 없습니다.
                <?php endif; ?>
            </p>

            <?php foreach ($sp_eq_reviews as $rv):
                // 문항형 회차(D20) — 항목 카드·선택지·회신 폼은 별도 파일(문구형 폼과 섞지 않는다).
                if (isset($rv['format']) && $rv['format'] === 'items') {
                    include G5_THEME_SHOP_PATH . '/_pcb_eq_items_round.php';
                    continue;
                }
                $st  = sp_pcb_eq_status_label($rv['status']);
                $open = ($rv['status'] === 'requested');
            ?>
            <div class="sp_eq_item <?php echo $open ? 'sp_eq_open' : ''; ?>" id="eq-<?php echo (int) $rv['id']; ?>">
                <div class="sp_eq_head">
                    <span class="sp_eq_badge <?php echo $st['cls']; ?>"><?php echo $st['label']; ?></span>
                    <strong class="sp_eq_proj"><?php echo get_text($rv['projectName']); ?></strong>
                    <?php if ($open && !empty($rv['overdue'])): ?>
                        <span class="sp_eq_badge sp_eq_no">회신 기한 지남</span>
                    <?php elseif ($open && !empty($rv['dueOn'])): ?>
                        <span class="sp_eq_due">회신 기한 <?php echo date('Y-m-d', strtotime($rv['dueOn'])); ?></span>
                    <?php endif; ?>
                </div>

                <div class="sp_eq_msg"><?php echo nl2br(get_text($rv['message'])); ?></div>

                <?php if (!empty($rv['files'])): ?>
                <ul class="sp_eq_files">
                    <?php foreach ($rv['files'] as $f): ?>
                    <li>
                        <a href="<?php echo sp_pcb_eq_file_url($rv['id'], $f['fileId']); ?>">
                            ⬇ <?php echo get_text($f['name']); ?>
                        </a>
                    </li>
                    <?php endforeach; ?>
                </ul>
                <?php endif; ?>

                <?php if ($open): ?>
                <form method="post" action="<?php echo G5_URL; ?>/spcb/api/eq-decide" class="sp_eq_form">
                    <!-- get_token() 은 hidden 을 출력하지 않고 **값만 반환**한다 —
                         그냥 echo 하면 토큰이 화면에 그대로 찍힌다(2026-08-07 실측). -->
                    <input type="hidden" name="token" value="<?php echo get_token(); ?>">
                    <input type="hidden" name="od_id" value="<?php echo get_text($od_id); ?>">
                    <input type="hidden" name="review_id" value="<?php echo (int) $rv['id']; ?>">
                    <input type="hidden" name="decision" value="approve" class="sp_eq_decision">
                    <label class="sp_eq_note_label">
                        의견 <span>(반려할 때는 사유를 꼭 적어 주세요)</span>
                        <textarea name="note" rows="2" maxlength="2000" placeholder="예) 0.35mm 로 변경해 주세요."></textarea>
                    </label>
                    <div class="sp_eq_btns">
                        <button type="submit" class="sp_eq_approve" data-decision="approve">승인</button>
                        <button type="submit" class="sp_eq_reject" data-decision="reject">반려</button>
                    </div>
                </form>
                <?php else: ?>
                <p class="sp_eq_done">
                    <?php echo $st['label']; ?>
                    <?php if (!empty($rv['decidedAt'])): ?>
                        · <?php echo date('Y-m-d', strtotime($rv['decidedAt'])); ?>
                    <?php endif; ?>
                    <?php if ($rv['status'] === 'canceled'): ?>
                        <?php // 사유 없이 '요청 취소'만 뜨면 고객은 무슨 일이 있었는지 알 수 없다. ?>
                        <span class="sp_eq_note">담당자가 확인을 마쳐 회신 요청이 취소되었습니다 — 따로 하실 일은 없습니다.</span>
                    <?php endif; ?>
                    <?php if (!empty($rv['decisionNote'])): ?>
                        <span class="sp_eq_note">의견: <?php echo get_text($rv['decisionNote']); ?></span>
                    <?php endif; ?>
                </p>
                <?php endif; ?>
            </div>
            <?php endforeach; ?>
        </section>
        <script>
        // 되돌릴 수 없는 결정이라 한 번 더 묻는다. 네이티브 confirm 대신 공용 커스텀 팝업
        // (theme/sp-lite/js/sp-dialog.js) — 브라우저마다 모양이 다르고 사이트 톤과 따로 논다.
        // spDialog 가 Promise 라 submit 을 일단 막고, 승낙을 받은 뒤 프로그램적으로 제출한다.
        document.addEventListener('click', function (e) {
            // ⚠ A/S 접수 폼(.sp_as_form)도 .sp_eq_btns·.sp_eq_approve 를 시각 문법으로 빌려 쓴다 —
            //   EQ 폼(.sp_eq_form)으로 좁히지 않으면 A/S 접수 버튼에서 .sp_eq_decision 이 null 이라
            //   TypeError 가 난다(여정 44호 pageerror 실측 2026-08-25 — 제출은 되지만 콘솔 오류).
            var btn = e.target.closest ? e.target.closest('.sp_eq_form .sp_eq_btns button') : null;
            if (!btn || !btn.form) return;
            btn.form.querySelector('.sp_eq_decision').value = btn.getAttribute('data-decision');
        });
        document.addEventListener('submit', function (e) {
            var form = e.target;
            if (!form.classList || !form.classList.contains('sp_eq_form')) return;
            if (form.dataset.spConfirmed === '1') return; // 승낙 후 재제출 — 그대로 통과
            e.preventDefault();

            var approve = form.querySelector('.sp_eq_decision').value === 'approve';
            var note = form.querySelector('textarea[name=note]').value.trim();
            if (!approve && note.length < 2) {
                window.spDialog.alert('반려 사유를 입력해 주세요.', { tone: 'danger' });
                return;
            }
            window.spDialog
                .confirm(
                    approve
                        ? '이 내용으로 승인하시겠습니까?\n승인 후에는 그대로 제조가 진행됩니다.'
                        : '반려하시겠습니까?\n담당자가 사유를 확인해 다시 연락드립니다.',
                    {
                        title: approve ? '제조 확인 승인' : '제조 확인 반려',
                        tone: approve ? 'success' : 'danger',
                        okText: approve ? '승인' : '반려',
                    },
                )
                .then(function (ok) {
                    if (!ok) return;
                    form.dataset.spConfirmed = '1';
                    form.submit();
                });
        });
        </script>
        <?php endif; ?>

        <?php
        // ── 부품 확인 요청(결제 후 재고 소진·MOQ 증가, D43 — docs/SMARTBOM_PARTNER_RFQ.md §6.39) ──
        // 요청이 없으면 아무것도 그리지 않는다. 추가결제 주문이면 원 주문 링크만 선다.
        include G5_THEME_SHOP_PATH . '/_bom_confirm_section.php';
        ?>

        <?php
        // ── SMT 확인 요청(조립 · 부품, docs/SMARTSMT_INTEGRATION.md §13.9) ───────────────
        // SMT 주문에서 담당자가 물은 것. 요청이 없으면 아무것도 그리지 않는다. 그 의뢰의 PCB 제조 확인은 위 섹션에 함께 나온다.
        include G5_THEME_SHOP_PATH . '/_smt_eq_section.php';
        ?>

        <?php
        // ── SMT A/S 접수(docs/SMARTSMT_INTEGRATION.md §13.14) ─────────────────────────
        // 배송한 SMT 의뢰의 문제 접수와 처리 내역. 접수할 것도 내역도 없으면 아무것도 그리지 않는다.
        include G5_THEME_SHOP_PATH . '/_smt_claim_section.php';
        ?>

        <?php
        // ── PCB A/S 접수(P5, docs/PCB_PARTNER_TRACK.md §9 A/S) ──────────────────
        // 배송·완료 후 제품 문제 접수. 판정·저장은 sp-node 가 하고 여기서는 화면만
        // 그린다 — 접수 가능 여부(eligibility)도 서버 판정을 그대로 표시한다.
        // 접수 폼은 spcb/api/claim-create 브리지로 multipart POST(사진 동반 1회 제출).
        // ⚠ 협력사명·발주 정보는 노출하지 않는다(EQ 와 같은 규칙).
        $sp_claim_specs = function_exists('sp_pcb_claims') ? sp_pcb_claims($od_id) : array();
        // 접수 가능한 스펙도, 이력도 없으면 섹션 자체를 내지 않는다(빈 제목 방지).
        $sp_claim_visible = false;
        foreach ($sp_claim_specs as $sp_cs) {
            if (!empty($sp_cs['eligibility']['canSubmit']) || !empty($sp_cs['claims'])) {
                $sp_claim_visible = true;
                break;
            }
        }
        if ($sp_claim_visible):
            $sp_claim_kinds    = sp_pcb_claim_kinds();
            $sp_claim_remedies = sp_pcb_claim_remedies();
        ?>
        <section id="sp_as_wrap">
            <?php /* 'PCB A/S' 였다 — 메탈마스크 주문에도 같은 섹션이 서므로 트랙 중립어로. */ ?>
            <h2>A/S 접수</h2>
            <p class="sp_eq_intro">받으신 제품에 문제가 있으면 접수해 주세요. 담당자가 검토 후 처리 방안을 안내드립니다.</p>

            <?php foreach ($sp_claim_specs as $cs):
                if (empty($cs['eligibility']['canSubmit']) && empty($cs['claims'])) continue;
            ?>
            <div class="sp_eq_item">
                <div class="sp_eq_head">
                    <strong class="sp_eq_proj"><?php echo get_text($cs['projectName']); ?></strong>
                    <span class="sp_eq_due">주문 수량 <?php echo (int) $cs['qty']; ?></span>
                </div>

                <?php foreach ($cs['claims'] as $cl):
                    $st = sp_pcb_claim_status_label($cl['status']);
                ?>
                <?php /* 행 앵커 — 마이페이지 A/S 접수 목록(/shop/as)의 '내용 보기'가 여기로 온다. */ ?>
                <div class="sp_as_claim" id="as-<?php echo (int) $cl['id']; ?>">
                    <div class="sp_eq_head">
                        <span class="sp_eq_badge <?php echo $st['cls']; ?>"><?php echo $st['label']; ?></span>
                        <span class="sp_as_meta">
                            <?php echo isset($sp_claim_kinds[$cl['kind']]) ? $sp_claim_kinds[$cl['kind']] : get_text($cl['kind']); ?>
                            · 문제 수량 <?php echo (int) $cl['affectedQty']; ?>/<?php echo (int) $cl['orderedQty']; ?>
                            · <?php echo date('Y-m-d', strtotime($cl['submittedAt'])); ?>
                        </span>
                    </div>
                    <div class="sp_eq_msg"><?php echo nl2br(get_text($cl['description'])); ?></div>
                    <?php if (!empty($cl['adminResponse'])): ?>
                    <p class="sp_as_reply">
                        <b>답변<?php
                            $sp_res_label = sp_pcb_claim_resolution_label(isset($cl['resolutionKind']) ? $cl['resolutionKind'] : '');
                            if ($sp_res_label !== '') echo ' · ' . $sp_res_label;
                        ?></b> — <?php echo nl2br(get_text($cl['adminResponse'])); ?>
                    </p>
                    <?php elseif ($cl['status'] === 'open' || $cl['status'] === 'reviewing'): ?>
                    <p class="sp_eq_done">담당자가 확인하고 있습니다 — 결과는 이메일과 이 화면에서 안내됩니다.</p>
                    <?php endif; ?>
                </div>
                <?php endforeach; ?>

                <?php if (!empty($cs['eligibility']['canSubmit'])): ?>
                <details class="sp_as_form_wrap">
                    <summary>A/S 접수하기</summary>
                    <form method="post" action="<?php echo G5_URL; ?>/spcb/api/claim-create" enctype="multipart/form-data" class="sp_as_form">
                        <!-- get_token() 은 값만 반환한다(hidden 미출력 — EQ 폼과 같은 함정 주의). -->
                        <input type="hidden" name="token" value="<?php echo get_token(); ?>">
                        <input type="hidden" name="od_id" value="<?php echo get_text($od_id); ?>">
                        <input type="hidden" name="spec_id" value="<?php echo (int) $cs['specId']; ?>">
                        <div class="sp_as_grid">
                            <label>문제 유형
                                <select name="kind" required>
                                    <?php foreach ($sp_claim_kinds as $k => $lb): ?>
                                    <option value="<?php echo $k; ?>"><?php echo $lb; ?></option>
                                    <?php endforeach; ?>
                                </select>
                            </label>
                            <label>문제 수량
                                <input type="number" name="affected_qty" min="1" max="<?php echo (int) $cs['qty']; ?>" value="<?php echo (int) $cs['qty']; ?>" required>
                            </label>
                            <label>희망 처리
                                <select name="requested_remedy" required>
                                    <?php foreach ($sp_claim_remedies as $k => $lb): ?>
                                    <option value="<?php echo $k; ?>"><?php echo $lb; ?></option>
                                    <?php endforeach; ?>
                                </select>
                            </label>
                        </div>
                        <label class="sp_eq_note_label">증상 설명 <span>(어떤 문제인지 구체적으로 적어 주세요)</span>
                            <textarea name="description" rows="3" maxlength="2000" required placeholder="예) 10장 중 3장이 전원 인가 시 동작하지 않습니다."></textarea>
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
                <?php elseif (!empty($cs['eligibility']['reason']) && $cs['eligibility']['reason'] === 'ACTIVE_CLAIM'): ?>
                <p class="sp_eq_done">처리 중인 접수가 있어 새 접수는 잠시 닫혀 있습니다.</p>
                <?php endif; ?>
            </div>
            <?php endforeach; ?>
        </section>
        <?php endif; ?>

    </section>

    <?php
    // 총계 = 주문상품금액합계 + 배송비 - 상품할인 - 결제할인 - 배송비할인
    $tot_price = $od['od_cart_price'] + $od['od_send_cost'] + $od['od_send_cost2']
                    - $od['od_cart_coupon'] - $od['od_coupon'] - $od['od_send_coupon']
                    - $od['od_cancel_price'];

    $receipt_price  = $od['od_receipt_price']
                    + $od['od_receipt_point'];
    $cancel_price   = $od['od_cancel_price'];

    $misu = true;
    // 결제·부분취소·환불 이후의 정본은 주문 상태 변경 경로가 재계산해 저장한 od_misu다.
    // 화면에서 총액-수납액만 다시 계산하면 od_refund_price가 빠져, 환불 완료 주문도
    // 음수 미수로 남고 완불·현금영수증 판정이 DB와 어긋난다.
    $misu_price = (int) $od['od_misu'];

    if ($misu_price == 0 && ($od['od_cart_price'] > $od['od_cancel_price'])) {
        $wanbul = " (완불)";
        $misu = false; // 미수금 없음
    }
    else
    {
        $wanbul = display_price($receipt_price);
    }

    // 결제정보처리
    if($od['od_receipt_price'] > 0)
        $od_receipt_price = display_price($od['od_receipt_price']);
    else
        $od_receipt_price = '아직 입금되지 않았거나 입금정보를 입력하지 못하였습니다.';

    $app_no_subj = '';
    $disp_bank = true;
    $disp_receipt = false;
    if($od['od_settle_case'] == '신용카드' || $od['od_settle_case'] == 'KAKAOPAY' || is_inicis_order_pay($od['od_settle_case']) ) {
        $app_no_subj = '승인번호';
        $app_no = $od['od_app_no'];
        $disp_bank = false;
        $disp_receipt = true;
    } else if($od['od_settle_case'] == '간편결제') {
        $app_no_subj = '승인번호';
        $app_no = $od['od_app_no'];
        $disp_bank = false;
        $disp_receipt = true;
    } else if($od['od_settle_case'] == '휴대폰') {
        $app_no_subj = '휴대폰번호';
        $app_no = $od['od_bank_account'];
        $disp_bank = false;
        $disp_receipt = true;
    } else if($od['od_settle_case'] == '가상계좌' || $od['od_settle_case'] == '계좌이체') {
        $app_no_subj = '거래번호';
        $app_no = $od['od_tno'];

			if( function_exists('shop_is_taxsave') && $misu_price == 0 && shop_is_taxsave($od, true) === 2 ){
				$disp_receipt = true;
			}
    }
    ?>

    <?php
    // ── 배송지정보(Figma 103:4561) — 주문하신 분 | 받으시는 분 2열 격자. 수령자 E-mail 은 영카트 주문에 필드가
    // 없어(od_b_* 에 email 없음) 행을 두지 않는다(사용자 결정 08-25); 라벨은 시안의 '전화번호/전화번호' 대신
    // 실제 값대로 '전화번호/휴대폰'. 시안에 없는 희망배송일·전하실 말씀·배송정보(택배사·운송장)는 기능이라
    // 빼지 않고 격자 아래 전폭 행으로(운송장은 배송 시작 뒤에만 — 그 전 상태는 스텝퍼가 말한다).
    $sp_addr_o = get_text(sprintf("(%s%s)", $od['od_zip1'], $od['od_zip2']).' '.print_address($od['od_addr1'], $od['od_addr2'], $od['od_addr3'], $od['od_addr_jibeon']));
    $sp_addr_b = get_text(sprintf("(%s%s)", $od['od_b_zip1'], $od['od_b_zip2']).' '.print_address($od['od_b_addr1'], $od['od_b_addr2'], $od['od_b_addr3'], $od['od_b_addr_jibeon']));
    $sp_hope = ($default['de_hope_date_use'] && $od['od_hope_date'] && $od['od_hope_date'] !== '0000-00-00')
        ? substr($od['od_hope_date'], 0, 10).' ('.get_yoil($od['od_hope_date']).')' : '';
    ?>
    <section id="sod_fin_addr">
        <h2>배송지정보</h2>
        <ul class="sp-od-grid">
            <li class="sp-od-cell sp-od-cell--l"><span class="sp-od-k">주문하신 분</span><span class="sp-od-v"><?php echo get_text($od['od_name']); ?></span></li>
            <li class="sp-od-cell sp-od-cell--r"><span class="sp-od-k">받으시는 분</span><span class="sp-od-v"><?php echo get_text($od['od_b_name']); ?></span></li>
            <li class="sp-od-cell sp-od-cell--l sp-od-cell--pair">
                <span class="sp-od-half"><span class="sp-od-k">전화번호</span><span class="sp-od-v"><?php echo get_text($od['od_tel']); ?></span></span>
                <span class="sp-od-half"><span class="sp-od-k">휴대폰</span><span class="sp-od-v"><?php echo get_text($od['od_hp']); ?></span></span>
            </li>
            <li class="sp-od-cell sp-od-cell--r sp-od-cell--pair">
                <span class="sp-od-half"><span class="sp-od-k">전화번호</span><span class="sp-od-v"><?php echo get_text($od['od_b_tel']); ?></span></span>
                <span class="sp-od-half"><span class="sp-od-k">휴대폰</span><span class="sp-od-v"><?php echo get_text($od['od_b_hp']); ?></span></span>
            </li>
            <li class="sp-od-cell sp-od-cell--l"><span class="sp-od-k">주소</span><span class="sp-od-v"><?php echo $sp_addr_o; ?></span></li>
            <li class="sp-od-cell sp-od-cell--r"><span class="sp-od-k">주소</span><span class="sp-od-v"><?php echo $sp_addr_b; ?></span></li>
            <li class="sp-od-cell sp-od-cell--l"><span class="sp-od-k">E-mail</span><span class="sp-od-v"><?php echo get_text($od['od_email']); ?></span></li>
            <?php if ($sp_hope !== ''): ?>
            <li class="sp-od-cell sp-od-cell--r"><span class="sp-od-k">희망배송일</span><span class="sp-od-v"><?php echo $sp_hope; ?></span></li>
            <?php else: ?>
            <li class="sp-od-cell sp-od-cell--r sp-od-cell--blank" aria-hidden="true"></li>
            <?php endif; ?>
            <?php if ($od['od_memo']): ?>
            <li class="sp-od-cell sp-od-cell--full"><span class="sp-od-k">전하실 말씀</span><span class="sp-od-v"><?php echo conv_content($od['od_memo'], 0); ?></span></li>
            <?php endif; ?>
            <?php if ($od['od_invoice'] && $od['od_delivery_company']): ?>
            <li class="sp-od-cell sp-od-cell--full" id="sod_fin_dvr">
                <span class="sp-od-k">배송정보</span>
                <span class="sp-od-v"><?php echo get_text($od['od_delivery_company']); ?> <b><?php echo get_text($od['od_invoice']); ?></b>
                    <?php echo get_delivery_inquiry($od['od_delivery_company'], $od['od_invoice'], 'dvr_link'); ?>
                    <?php if ($od['od_invoice_time'] && $od['od_invoice_time'] !== '0000-00-00 00:00:00'): ?><em class="sp-od-dim">· <?php echo $od['od_invoice_time']; ?> 발송</em><?php endif; ?>
                </span>
            </li>
            <?php endif; ?>
        </ul>
    </section>

    <?php
    // ── 결제정보(Figma 103:4561) — 2열 격자: 주문번호|주문일시 · 결제방식|결제일시 · 결제금액 · 입금자명|입금계좌.
    // 시안에 없는 승인번호·영수증·현금영수증·포인트사용·환불 금액은 같은 격자에 이어 붙인다(기능은 빼지 않는다).
    // 결제일시는 코어가 미입금이면 행을 숨기지만 격자라 구멍이 생겨 '—' 로 채운다. 짝수 칸(--r)에 세로 구분선.
    $sp_pay_extra = array();
    if ($od['od_receipt_point'] > 0) $sp_pay_extra[] = array('포인트사용', display_point($od['od_receipt_point']));
    if ($od['od_refund_price'] > 0) $sp_pay_extra[] = array('환불 금액', display_price($od['od_refund_price']));
    $sp_receipt_time = ($od['od_receipt_price'] > 0 && $od['od_receipt_time'] && $od['od_receipt_time'] !== '0000-00-00 00:00:00') ? $od['od_receipt_time'] : '—';
    ?>
    <section id="sod_fin_pay">
        <h2>결제정보</h2>
        <ul class="sp-od-grid">
            <li class="sp-od-cell sp-od-cell--l"><span class="sp-od-k">주문번호</span><span class="sp-od-v"><?php echo $od_id; ?></span></li>
            <li class="sp-od-cell sp-od-cell--r"><span class="sp-od-k">주문일시</span><span class="sp-od-v"><?php echo $od['od_time']; ?></span></li>
            <li class="sp-od-cell sp-od-cell--l"><span class="sp-od-k">결제방식</span><span class="sp-od-v"><?php echo get_text(check_pay_name_replace($od['od_settle_case'], $od, 1)); ?></span></li>
            <li class="sp-od-cell sp-od-cell--r"><span class="sp-od-k">결제일시</span><span class="sp-od-v"><?php echo $sp_receipt_time; ?></span></li>
            <li class="sp-od-cell sp-od-cell--full"><span class="sp-od-k">결제금액</span><span class="sp-od-v sp-od-v--strong"><?php echo $od_receipt_price; ?></span></li>
            <?php if($app_no_subj && $app_no) { ?>
            <li class="sp-od-cell sp-od-cell--full"><span class="sp-od-k"><?php echo $app_no_subj; ?></span><span class="sp-od-v"><?php echo $app_no; ?></span></li>
            <?php } ?>
            <?php if($disp_bank) { ?>
            <li class="sp-od-cell sp-od-cell--l"><span class="sp-od-k">입금자명</span><span class="sp-od-v"><?php echo get_text($od['od_deposit_name']); ?></span></li>
            <li class="sp-od-cell sp-od-cell--r"><span class="sp-od-k">입금계좌</span><span class="sp-od-v"><?php echo get_text($od['od_bank_account']); ?></span></li>
            <?php } ?>
            <?php
            // 영수증 출력(코어 로직 그대로 — PG 별 창 열기)
	            if($disp_receipt) {
	            ?>
	            <li class="sp-od-cell sp-od-cell--full">
	                <span class="sp-od-k">영수증</span>
	                <span class="sp-od-v">
	                    <?php
	                    if($od['od_settle_case'] == '휴대폰')
	                    {
	                        if($od['od_pg'] == 'lg') {
	                            require_once G5_SHOP_PATH.'/settle_lg.inc.php';
	                            $LGD_TID      = $od['od_tno'];
	                            $LGD_MERTKEY  = $config['cf_lg_mert_key'];
	                            $LGD_HASHDATA = md5($LGD_MID.$LGD_TID.$LGD_MERTKEY);
	
	                            $hp_receipt_script = shop_lg_receipt_onclick($LGD_MID, $LGD_TID, $LGD_HASHDATA);
	                        } else if($od['od_pg'] == 'toss') {
	                            $hp_receipt_script = 'window.open(\'https://dashboard.tosspayments.com/receipt/phone?transactionId='.rawurlencode($od['od_tno']).'&ref=PX\',\'receipt\',\'width=430,height=700\');';
                            } else if($od['od_pg'] == 'inicis') {
	                            $hp_receipt_script = 'window.open(\'https://iniweb.inicis.com/DefaultWebApp/mall/cr/cm/mCmReceipt_head.jsp?noTid='.$od['od_tno'].'&noMethod=1\',\'receipt\',\'width=430,height=700\');';
	                        } else if($od['od_pg'] == 'nicepay') {
                                $hp_receipt_script = 'window.open(\'https://npg.nicepay.co.kr/issue/IssueLoader.do?type=0&TID='.$od['od_tno'].'&noMethod=1\',\'receipt\',\'width=430,height=700\');';
                            } else {
	                            $hp_receipt_script = 'window.open(\''.G5_BILL_RECEIPT_URL.'mcash_bill&tno='.$od['od_tno'].'&order_no='.$od['od_id'].'&trade_mony='.$od['od_receipt_price'].'\', \'winreceipt\', \'width=500,height=690,scrollbars=yes,resizable=yes\');';
	                        }
	                    ?>
	                    <a href="javascript:;" onclick="<?php echo $hp_receipt_script; ?>">영수증 출력</a>
	                    <?php
	                    }
	
	                    if($od['od_settle_case'] == '신용카드' || $od['od_settle_case'] == '간편결제' || is_inicis_order_pay($od['od_settle_case']) || (shop_is_taxsave($od, true) && $misu_price == 0) )
	                    {
	                        if($od['od_pg'] == 'lg') {
	                            require_once G5_SHOP_PATH.'/settle_lg.inc.php';
	                            $LGD_TID      = $od['od_tno'];
	                            $LGD_MERTKEY  = $config['cf_lg_mert_key'];
	                            $LGD_HASHDATA = md5($LGD_MID.$LGD_TID.$LGD_MERTKEY);
	
	                            $card_receipt_script = shop_lg_receipt_onclick($LGD_MID, $LGD_TID, $LGD_HASHDATA);
	                        } else if($od['od_pg'] == 'toss') {
	                            $card_receipt_script = 'window.open(\'https://dashboard.tosspayments.com/receipt/redirection?transactionId='.rawurlencode($od['od_tno']).'&ref=PX\',\'receipt\',\'width=430,height=700\');';
                            } else if($od['od_pg'] == 'inicis') {
	                            $card_receipt_script = 'window.open(\'https://iniweb.inicis.com/DefaultWebApp/mall/cr/cm/mCmReceipt_head.jsp?noTid='.$od['od_tno'].'&noMethod=1\',\'receipt\',\'width=430,height=700\');';
	                        } else if($od['od_pg'] == 'nicepay') {
                                $card_receipt_script = 'window.open(\'https://npg.nicepay.co.kr/issue/IssueLoader.do?type=0&TID='.$od['od_tno'].'&noMethod=1\',\'receipt\',\'width=430,height=700\');';
                            } else {
	                            $card_receipt_script = 'window.open(\''.G5_BILL_RECEIPT_URL.'card_bill&tno='.$od['od_tno'].'&order_no='.$od['od_id'].'&trade_mony='.$od['od_receipt_price'].'\', \'winreceipt\', \'width=470,height=815,scrollbars=yes,resizable=yes\');';
	                        }
	                    ?>
	                    <a href="javascript:;" onclick="<?php echo $card_receipt_script; ?>">영수증 출력</a>
	                    <?php
	                    }
	
	                    if($od['od_settle_case'] == 'KAKAOPAY')
	                    {
	                        //$card_receipt_script = 'window.open(\'https://mms.cnspay.co.kr/trans/retrieveIssueLoader.do?TID='.$od['od_tno'].'&type=0\', \'popupIssue\', \'toolbar=no,location=no,directories=no,status=yes,menubar=no,scrollbars=yes,resizable=yes,width=420,height=540\');';
                            $card_receipt_script = 'window.open(\'https://iniweb.inicis.com/DefaultWebApp/mall/cr/cm/mCmReceipt_head.jsp?noTid='.$od['od_tno'].'&noMethod=1\',\'receipt\',\'width=430,height=700\');';
	                    ?>
	                    <a href="javascript:;" onclick="<?php echo $card_receipt_script; ?>">영수증 출력</a>
	                    <?php
	                    }
	                    ?>
	                </span>
	            </li>
	            <?php
	            }
	
            ?>
            <?php foreach ($sp_pay_extra as $sp_i => $sp_x): ?>
            <li class="sp-od-cell <?php echo $sp_i % 2 ? 'sp-od-cell--r' : 'sp-od-cell--l'; ?>"><span class="sp-od-k"><?php echo $sp_x[0]; ?></span><span class="sp-od-v"><?php echo $sp_x[1]; ?></span></li>
            <?php endforeach; ?>
            <?php
                // 현금영수증 발급을 사용하는 경우 또는 현금영수증 발급을 한 주문건이면
	            if ((function_exists('shop_is_taxsave') && shop_is_taxsave($od)) || (function_exists('is_order_cashreceipt') && is_order_cashreceipt($od))) {
	                // 미수금이 없고 현금일 경우에만 현금영수증을 발급 할 수 있습니다.
	                if ($misu_price == 0) {
	            ?>
	            <li class="sp-od-cell sp-od-cell--full">
	                <span class="sp-od-k">현금영수증</span>
	                <span class="sp-od-v">
	                <?php
	                if ($od['od_cash'] && is_order_cashreceipt($od))
	                {
	                    if($od['od_pg'] == 'lg') {
	                        require_once G5_SHOP_PATH.'/settle_lg.inc.php';
	
	                        switch($od['od_settle_case']) {
	                            case '계좌이체':
	                                $trade_type = 'BANK';
	                                break;
	                            case '가상계좌':
	                                $trade_type = 'CAS';
	                                break;
	                            default:
	                                $trade_type = 'CR';
	                                break;
	                        }
	                        $cash_receipt_script = 'javascript:showCashReceipts(\''.$LGD_MID.'\',\''.$od['od_id'].'\',\''.$od['od_casseqno'].'\',\''.$trade_type.'\',\''.$CST_PLATFORM.'\');';
	                    } else if($od['od_pg'] == 'toss') {
                            $cash_receipt_script = 'window.open(\'https://dashboard.tosspayments.com/receipt/mids/si_'.$config['cf_lg_mid'].'/orders/'.$od['od_id'].'/cash-receipt?ref=dashboard\',\'receipt\',\'width=430,height=700\');';
                        } else if($od['od_pg'] == 'inicis') {
	                        $cash = unserialize($od['od_cash_info']);
	                        $cash_receipt_script = 'window.open(\'https://iniweb.inicis.com/DefaultWebApp/mall/cr/cm/Cash_mCmReceipt.jsp?noTid='.$cash['TID'].'&clpaymethod=22\',\'showreceipt\',\'width=380,height=540,scrollbars=no,resizable=no\');';
	                    } else if($od['od_pg'] == 'nicepay') {
                            $cash_receipt_script = 'window.open(\'https://npg.nicepay.co.kr/issue/IssueLoader.do?type=1&TID='.$od['od_tno'].'&noMethod=1\',\'receipt\',\'width=430,height=700\');';
                        } else {
	                        require_once G5_SHOP_PATH.'/settle_kcp.inc.php';
	
	                        $cash = unserialize($od['od_cash_info']);
	                        $cash_receipt_script = 'window.open(\''.G5_CASH_RECEIPT_URL.$default['de_kcp_mid'].'&orderid='.$od_id.'&bill_yn=Y&authno='.$cash['receipt_no'].'\', \'taxsave_receipt\', \'width=360,height=647,scrollbars=0,menus=0\');';
	                    }
	                ?>
	                    <a href="javascript:;" onclick="<?php echo $cash_receipt_script; ?>" class="btn_frmline">현금영수증 확인하기</a>
	                <?php
	                }
	                else if (shop_is_taxsave($od))
	                {
	                ?>
	                    <a href="javascript:;" onclick="window.open('<?php echo G5_SHOP_URL; ?>/taxsave.php?od_id=<?php echo $od_id; ?>', 'taxsave', 'width=550,height=400,scrollbars=1,menus=0');" class="btn_frmline is-long-text">현금영수증을 발급하시려면 클릭하십시오.</a>
	                <?php } ?>
	                </span>
	            </li>
            <?php
                }
            }
            ?>
        </ul>
    </section>

    <section id="sod_fin_total">
        <h2>주문금액</h2>
        <?php
        // ── 주문금액 박스(Figma 103:4561 — 검정 테두리 522px): 주문총액 → [들여쓰기] 총계·적립포인트 → 총 구매액 → 결제액.
        // 시안에 없는 배송비·쿠폰·취소금액 행은 계산이 읽히도록 주문총액과 총계 사이(들여쓰기 블록)에 둔다.
        // 결제액은 코어 로직대로 — 완불이면 '(완불)', 아니면 수납액; 미수가 있으면 '미결제액' 행(사용자 결정 08-25).
        ?>
        <div class="sp-od-total">
        <ul id="sod_bsk_tot2">
            <li class="sod_bsk_sum"><span>주문총액</span><strong><?php echo display_price($od['od_cart_price']); ?></strong></li>
            <li class="sod_bsk_sub">
                <ul>
                    <?php if($od['od_cart_coupon'] > 0) { ?><li class="sod_bsk_dvr"><span>개별상품 쿠폰할인</span><strong>-<?php echo display_price($od['od_cart_coupon']); ?></strong></li><?php } ?>
                    <?php if($od['od_coupon'] > 0) { ?><li class="sod_bsk_dvr"><span>주문금액 쿠폰할인</span><strong>-<?php echo display_price($od['od_coupon']); ?></strong></li><?php } ?>
                    <?php if ($od['od_send_cost'] > 0) { ?><li class="sod_bsk_dvr"><span>배송비</span><strong><?php echo display_price($od['od_send_cost']); ?></strong></li><?php } ?>
                    <?php if($od['od_send_coupon'] > 0) { ?><li class="sod_bsk_dvr"><span>배송비 쿠폰할인</span><strong>-<?php echo display_price($od['od_send_coupon']); ?></strong></li><?php } ?>
                    <?php if ($od['od_send_cost2'] > 0) { ?><li class="sod_bsk_dvr"><span>추가배송비</span><strong><?php echo display_price($od['od_send_cost2']); ?></strong></li><?php } ?>
                    <?php if ($od['od_cancel_price'] > 0) { ?><li class="sod_bsk_dvr"><span>취소금액</span><strong>-<?php echo display_price($od['od_cancel_price']); ?></strong></li><?php } ?>
                    <li class="sod_bsk_cnt"><span>총계</span><strong><?php echo display_price($tot_price); ?></strong></li>
                    <li class="sod_bsk_point"><span>적립포인트</span><strong><?php echo number_format($tot_point); ?>P</strong></li>
                </ul>
            </li>
            <li class="sod_fin_tot"><span>총 구매액</span><strong><?php echo display_price($tot_price); ?></strong></li>
            <?php if ($misu_price > 0) { ?>
            <li class="sod_fin_tot sod_fin_misu"><span>미결제액</span><strong><?php echo display_price($misu_price); ?></strong></li>
            <?php } ?>
            <li id="alrdy" class="sod_fin_tot">
                <span>결제액</span>
                <strong><?php echo $wanbul; ?></strong>
                <?php if( $od['od_receipt_point'] ){    //포인트로 결제한 내용이 있으면 ?>
                <div>
                    <p><span class="title">포인트 결제</span><?php echo number_format($od['od_receipt_point']); ?>점</p>
                    <p><span class="title">실결제</span><?php echo number_format($od['od_receipt_price']); ?>원</p>
                </div>
                <?php } ?>
            </li>
        </ul>
        </div>
        <div id="sod_fin_cancel">
            <?php
            // 취소한 내역이 없다면
            if ($cancel_price == 0) {
                if ($od['od_pg'] === 'KAKAOPAY') {
                    echo '<p>이 주문의 취소·환불은 쇼핑몰 고객센터에 문의해 주십시오.</p>';
                } elseif ($custom_cancel) {
            ?>
            <button type="button" class="sod_fin_c_btn">주문 취소하기</button>
			<div id="sod_cancel_pop">	
	            <div id="sod_fin_cancelfrm">
	            	<h2>주문취소</h2>
	                <form method="post" action="./orderinquirycancel.php" onsubmit="return fcancel_check(this);">
	                <input type="hidden" name="od_id" value="<?php echo $od['od_id']; ?>">
	                <input type="hidden" name="token" value="<?php echo $token; ?>">
	
	                <label for="cancel_memo" class="sound_only">취소사유</label>
	                <input type="text" name="cancel_memo" id="cancel_memo" required class="frm_input required" size="40" maxlength="100" placeholder="취소사유">
	                <input type="submit" value="확인" class="btn_frmline">
	                </form>
	                <button class="sod_cls_btn"><span class="sound_only">닫기</span><i class="fa fa-times" aria-hidden="true"></i></button>
		        </div>
		        <div class="sod_fin_bg"></div>
			</div>
			<script>
			$(function (){
				// sticky 주문 요약의 stacking context를 벗어나 모달이 페이지 전체를 덮도록 한다.
				var $cancel_pop = $("#sod_cancel_pop").appendTo(document.body);

				$(".sod_fin_c_btn").on("click", function() {
					$cancel_pop.show();
				});
				$(".sod_cls_btn").on("click", function() {
					$cancel_pop.hide();
				});
			});
			</script>

            <?php
                }
            } else {
            ?>
            <p>주문 취소, 반품, 품절된 내역이 있습니다.</p>
            <?php } ?>
        </div>
    </section>

    <?php if ($od['od_settle_case'] == '가상계좌' && $od['od_misu'] > 0 && $default['de_card_test'] && $is_admin && $od['od_pg'] == 'kcp') {
    preg_match("/\s{1}([^\s]+)\s?/", $od['od_bank_account'], $matchs);
    $deposit_no = trim($matchs[1]);
    ?>
    <p>관리자가 가상계좌 테스트를 한 경우에만 보입니다.</p>
    <div class="tbl_frm01 tbl_wrap">
        <form method="post" action="https://testadmin.kcp.co.kr/Modules/Noti/TEST_Vcnt_Noti.jsp" target="_blank">
        <table>
        <caption>모의입금처리</caption>
        <colgroup>
            <col class="grid_3">
            <col>
        </colgroup>
        <tbody>
        <tr>
            <th scope="col"><label for="e_trade_no">KCP 거래번호</label></th>
            <td><input type="text" name="e_trade_no" value="<?php echo htmlspecialchars($od['od_tno'], ENT_QUOTES, 'UTF-8'); ?>"></td>
        </tr>
        <tr>
            <th scope="col"><label for="deposit_no">입금계좌</label></th>
            <td><input type="text" name="deposit_no" value="<?php echo $deposit_no; ?>"></td>
        </tr>
        <tr>
            <th scope="col"><label for="req_name">입금자명</label></th>
            <td><input type="text" name="req_name" value="<?php echo get_text($od['od_deposit_name']); ?>"></td>
        </tr>
        <tr>
            <th scope="col"><label for="noti_url">입금통보 URL</label></th>
            <td><input type="text" name="noti_url" value="<?php echo G5_SHOP_URL; ?>/settle_kcp_common.php"></td>
        </tr>
        </tbody>
        </table>
        <div id="sod_fin_test" class="btn_confirm">
            <input type="submit" value="입금통보 테스트" class="btn_submit">
        </div>
        </form>
    </div>
    <?php } ?>

</div>
<!-- } 주문상세내역 끝 -->

<script>
$(function() {
    $("#sod_sts_explan_open").on("click", function() {
        var $explan = $("#sod_sts_explan");
        if($explan.is(":animated"))
            return false;

        if($explan.is(":visible")) {
            $explan.slideUp(200);
            $("#sod_sts_explan_open").text("단계 설명 보기");
        } else {
            $explan.slideDown(200);
            $("#sod_sts_explan_open").text("단계 설명 닫기");
        }
    });

    $("#sod_sts_explan_close").on("click", function() {
        var $explan = $("#sod_sts_explan");
        if($explan.is(":animated"))
            return false;

        $explan.slideUp(200);
        $("#sod_sts_explan_open").text("단계 설명 보기");
    });
});

function fcancel_check(f)
{
    if(!confirm("주문을 정말 취소하시겠습니까?"))
        return false;

    var memo = f.cancel_memo.value;
    if(memo == "") {
        alert("취소사유를 입력해 주십시오.");
        return false;
    }

    return true;
}		
</script>

<?php
include_once('./_tail.php');
