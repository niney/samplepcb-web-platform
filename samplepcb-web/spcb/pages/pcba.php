<?php
// PCBA /pcba — Figma 2914:175811(「GNB > PCBA」, SMT Eyes 소개), 2027-01-01.
// 로그인 없이 보는 소개 페이지다. 실제 분석과 견적은 SMT Eyes(별도 사이트)에서 한다.
// 제목 · 단추 · FAQ · 멈춤 단추는 메탈마스크와 같아 css/metalmask.css · js/metalmask.js 를 함께 쓴다.
// 조립비 단가($sp_pa_tiers)는 옛 사이트 shop/estimate_intro/assembly.php 와 같은 값이다.
// 시안과 다르게 둔 것은 docs/FIGMA_PAGES.md 에 있다.
include_once __DIR__ . '/../../common.php';

$g5['title'] = 'PCBA';
add_stylesheet('<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lexend:wght@500&display=swap">', 9);
add_stylesheet('<link rel="stylesheet" href="'.G5_THEME_CSS_URL.'/metalmask.css?ver='.G5_CSS_VER.'">', 10);
add_stylesheet('<link rel="stylesheet" href="'.G5_THEME_CSS_URL.'/pcba.css?ver='.G5_CSS_VER.'">', 11);
add_javascript('<script src="'.G5_THEME_URL.'/js/metalmask.js?ver='.G5_JS_VER.'" defer></script>', 11);
add_javascript('<script src="'.G5_THEME_URL.'/js/pcba.js?ver='.G5_JS_VER.'" defer></script>', 12);
include_once(G5_THEME_PATH.'/head.php');

$img  = G5_THEME_URL.'/img/pcba';
$mm   = G5_THEME_URL.'/img/metalmask';
$eyes = 'https://smteyes.samplepcb.co.kr/';
$sp_pa_eyes = 'href="'.$eyes.'" target="_blank" rel="noopener"';

// Gerber Eyes 카드 = 상단 「PCB」 메뉴와 같은 주소. 주소는 로컬·운영이 다르므로 메뉴 설정에서 읽는다.
$sp_pa_pcb = G5_URL.'/';
foreach (get_menu_db(0, true) as $sp_row) {
    if (!empty($sp_row) && in_array(trim($sp_row['me_name']), array('PCB 주문', 'PCB'), true)) {
        $sp_pa_pcb = $sp_row['me_link'];
        break;
    }
}
// 견적 문의 · 견적·제작 문의 = 고객센터 Q&A 글쓰기(회원 전용) — 비회원은 로그인한 뒤 글쓰기로 돌아온다.
$sp_pa_ask = G5_BBS_URL.'/write.php?bo_table=qa';
if (!$is_member) $sp_pa_ask = G5_BBS_URL.'/login.php?url='.urlencode($sp_pa_ask);
$sp_pa_pcb = get_text($sp_pa_pcb);
$sp_pa_ask = get_text($sp_pa_ask);

// REF, PART, PKG, 실장 방식
$sp_pa_parts = array(
    array('C1', '100uF', 'CAP-SMD_L3.5-W2.8', 'SMT'),
    array('DC1', 'DC-005-20A_C1319', 'DC-IN-TH_DC-005', 'SMT'),
    array('SW1', 'K2-1102DPC5SW', 'KEY-TH_4P-L6.0', '수삽'),
    array('U1', 'Header-Female-2.54', 'DIP-28_L34.6-W7.6', 'SMT'),
    array('USB1', '670688000', 'Inspection', 'NC'),
    array('R5, R6', '15K', 'R0603', 'NC'),
);
$sp_pa_detail = array('Status' => 'SMT', 'Supplier' => 'Digikey', 'Manufacturer' => 'Panduit Corp', 'Size' => '7.00 × 6.00 × 3.50 mm', 'Unit price' => '1pc 1,268원');
// 보드에서 누르는 점. 가로·세로(%), 이름, 설명. 시안에는 IC 만 있고 나머지 둘은 새로 썼다.
$sp_pa_spots = array(
    array(56, 36.9, 'IC', array('극성' => '1번 핀 위치', '패키지' => 'BGA, QFN 구분', '부품 정보' => '사양, 단가, 데이터시트')),
    array(13, 46.5, '카드 소켓', array('방향' => '카드를 넣는 쪽', '실장 방식' => 'SMT, 수삽 구분', '부품 정보' => '사양, 단가, 데이터시트')),
    array(22, 12.1, 'USB 커넥터', array('방향' => '케이블을 꽂는 쪽', '실장 방식' => 'SMT, 수삽 구분', '부품 정보' => '사양, 단가, 데이터시트')),
);
$sp_pa_checks = array(
    array('check-gap.webp',     '부품 간격 확인', '부품 사이 거리와 배치를 조립 전에 살펴봅니다.'),
    array('check-comment.webp', '부품별 코멘트',  '확인이 필요한 부품에 의견을 남겨 전달합니다.'),
    array('check-mount.webp',   '실장 방식 구분', 'SMT, 수삽, NC를 보드와 목록에서 함께 확인합니다.'),
);
$sp_pa_also = array(
    array('also-polarity.svg', 140, '극성 표시', '1번 핀과 극성 방향'),
    array('also-size.svg',     160, '부품 크기', '풋프린트와 실제 크기'),
    array('also-mount.svg',    160, '실장 방식', 'SMT, 수삽 미지정'),
    array('also-nc.svg',       160, '미실장',    'NC, DNP 분류'),
    array('also-stock.svg',    160, '재고',      '재고 없음, 미매칭'),
);
// 도급만 시안에 있고 사급 · 혼합은 새로 썼다. 부품 검색, 부품 구매, 입고 확인, 조립 순서이고 s = 샘플피씨비, c = 고객.
$sp_pa_ways = array(
    array('도급', '전부 맡기기',   '부품 검색부터 구매, 조립까지 샘플피씨비가 진행합니다.', array('s', 's', 's', 's')),
    array('사급', '직접 준비하기', '준비한 부품을 보내 주시면 샘플피씨비가 확인하고 조립합니다.', array('c', 'c', 's', 's')),
    array('혼합', '나눠서 준비하기', '가지고 있는 부품은 보내 주시고, 나머지는 샘플피씨비가 구매합니다.', array('s', 'cs', 's', 's')),
);
$sp_pa_who = array('s' => '<b>샘플피씨비</b>', 'c' => '<b class="is-you">고객</b>');
// 견적 화면의 예시. 이름, 요약, 금액, 펼친 내용, 고르는 항목인지
$sp_pa_rows = array(
    'pcb'  => array('PCB 제작', '10장 · FR-4 · 1.6T · ENIG', 120000, array('층수' => '4층', '두께' => '1.6T', '재질' => 'FR-4', '표면처리' => 'ENIG'), false),
    'part' => array('부품 구매', '9종 · 샘플피씨비가 구매', 168000, array('부품 종류' => '9종', '수량' => '10세트', '도급 부품' => '샘플피씨비가 구매', '사급 부품' => '없음'), false),
    'smt'  => array('SMT 조립', '단면 · 10세트', 300000, array('셋업' => '200,000원', '생산비' => '10,000원 × 10세트'), false),
    'mask' => array('메탈마스크', 'TOP 1개', 110000, array('작업 면' => 'TOP', '수량' => '1개'), true),
    'jig'  => array('지그 제작', '필요한 경우에만', 0, array('비용' => '작업 내용 확인 후 안내'), true),
);
// 부품 종류, 실장 점수, 단면 셋업, 단면 개당, 양면 셋업, 양면 개당. 0 = 별도 협의
$sp_pa_tiers = array(
    array('10종 미만',  '25점 미만',  180000, 10000, 250000, 15000),
    array('10종 미만',  '50점 미만',  200000, 10000, 300000, 17000),
    array('20종 미만',  '100점 미만', 250000, 13000, 350000, 18000),
    array('30종 미만',  '100점 미만', 300000, 15000, 400000, 20000),
    array('40종 미만',  '200점 미만', 350000, 20000, 500000, 25000),
    array('50종 미만',  '200점 미만', 400000, 25000, 600000, 30000),
    array('70종 미만',  '300점 미만', 700000, 27000, 900000, 37000),
    array('100종 미만', '400점 미만', 900000, 35000, 1050000, 40000),
    array('130종 미만', '500점 미만', 1100000, 40000, 1400000, 50000),
    array('150종 미만', '600점 미만', 1300000, 50000, 1600000, 60000),
    array('150종 이상', '601점 이상', 0, 0, 0, 0),
);
$sp_pa_options = array(
    array('opt-mask.svg',   '메탈마스크',    '두께, 크기에 따라 변동', 110000),
    array('opt-feeder.svg', '피더 작업',     'L/C/R CUT TYPE 사급 시', 0),
    array('opt-bga.svg',    'BGA 부품 작업', 'BGA 부품 종류 및 수량', 0),
    array('opt-n2.svg',     '질소라인 작업', '난이도 높은 작업 시', 0),
    array('opt-ic.svg',     'IC 프로그래밍', 'FPGA, 마이컴, 메모리', 0),
    array('opt-test.svg',   '시험검사',      'X-RAY, BBT, ICB, FCT', 0),
);
// 이름, 제목, 설명, 종이 위 표시 네모(왼쪽·위·폭·높이 %, 종이 429 × 607 기준)
$sp_pa_report = array(
    array('요약', '주문 가능 여부', '바로 진행할 수 있는지, 먼저 확인할 항목이 있는지 알려 드립니다.', '6.18 9.8 43.7 15.4'),
    array('주문·PCB 분석', '주문 조건', '수량과 구성, 희망 수령일을 한곳에 정리합니다.', '6.18 11.4 43.7 15.4'),
    array('공급·정합 분석', 'BOM, CPL 대조 결과', '한쪽에만 있는 부품과 미실장 부품을 나눠 표시합니다.', '6.83 55.24 62 21.9'),
    array('견적 산출 근거', '견적 산출 근거', '공정별 수량과 단가로 금액이 나온 과정을 확인합니다.', '44.15 11.76 49.6 17.5'),
);
// 첫 답만 시안에 있고 나머지 일곱은 새로 썼다.
$sp_pa_faq = array(
    '어떤 파일이 필요한가요?' => 'Gerber, BOM, CPL(부품 좌표) 파일이 필요합니다.',
    'CPL 파일이 없어도 되나요?' => '네. CPL이 없으면 담당자가 파일을 확인한 뒤 금액을 안내해 드립니다. CPL이 있으면 분석 결과와 예상 견적을 바로 볼 수 있습니다.',
    '분석은 얼마나 걸리나요?' => '보통 5분에서 10분 정도 걸립니다. 부품 수와 파일 크기에 따라 더 걸릴 수 있습니다.',
    '화면에 나온 금액이 최종 금액인가요?' => '아닙니다. 화면의 금액은 올린 파일로 계산한 예상 견적입니다. 견적을 요청하시면 담당자가 부품 재고와 제작 조건을 확인해 최종 금액을 안내해 드립니다.',
    '오류가 있으면 견적을 받을 수 없나요?' => '받을 수 있습니다. 확인이 필요한 항목이 있어도 견적은 요청할 수 있으며, 담당자가 함께 확인해 드립니다.',
    '가지고 있는 부품으로 조립할 수 있나요?' => '네. 자재를 「사급」으로 고르면 가지고 있는 부품으로 조립합니다. 일부만 가지고 있다면 「혼합」을 골라 주세요. 나머지 부품은 샘플피씨비가 구매합니다.',
    '소량도 가능한가요?' => '네. 샘플 수량으로도 조립합니다. SMT 셋업 비용은 주문마다 한 번 들어가므로 수량이 적을수록 한 세트당 금액이 높아집니다.',
    '급하게 필요한데 가능한가요?' => '제작 정보에서 희망 납기를 골라 주세요. 부품 재고와 제작 일정에 따라 달라질 수 있어 담당자가 가능한 날짜를 안내해 드립니다.',
);
function sp_pa_pause($mm, $label, $class = '') {
    return '<button type="button" class="sp-mm-pause'.$class.'" data-mm-pause aria-label="'.$label.'">'
        .'<img class="sp-mm-pause__on" src="'.$mm.'/ico-pause.svg" width="28" height="28" alt="">'
        .'<img class="sp-mm-pause__off" src="'.$mm.'/ico-resume.svg" width="28" height="28" alt=""></button>';
}
function sp_pa_nav($img, $active) {
    $html = '';
    foreach (array('pcb' => 'PCB', 'part' => 'PART', 'smt' => 'SMT', 'order' => 'Order') as $key => $name)
        $html .= '<span'.($key === $active ? ' class="is-active"' : '').'><i style="--ico:url('.$img.'/nav-'.$key.'.svg)"></i>'.$name.'</span>';
    return '<div class="sp-pa-nav" aria-hidden="true">'.$html.'</div>';
}
?>
<div class="sp-mm sp-pa">
    <section class="sp-pa-hero" aria-labelledby="sp-pa-title" data-mm-motion>
        <div class="sp-inner">
            <div class="sp-pa-hero__text">
                <p class="sp-pa-hero__brand"><img src="<?php echo $img; ?>/logo-smteyes.svg" width="32" height="32" alt="">SMT Eyes</p>
                <h1 id="sp-pa-title"><span>See It.</span> Before You Build.</h1>
                <p class="sp-pa-hero__sub">조립 전, 완성될 보드를 3D로 확인하세요.</p>
                <div class="sp-pa-hero__buttons">
                    <a class="sp-mm-btn sp-pa-btn" <?php echo $sp_pa_eyes; ?>>SMT Eyes 바로가기</a>
                    <a class="sp-mm-btn sp-mm-btn--white" href="#sp-pa-screen">기능 보기</a>
                </div>
            </div>
            <img class="sp-pa-hero__board" src="<?php echo $img; ?>/hero-board.webp" width="1392" height="1114" alt="부품을 모두 올린 초록색 보드를 비스듬히 본 3D 그림">
            <?php echo sp_pa_pause($mm, '움직임 멈추기'); ?>
        </div>
    </section>

    <section class="sp-pa-screen" id="sp-pa-screen" aria-labelledby="sp-pa-screen-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-screen-title">One Screen, Every Check</h2>
            <p class="sp-mm-sub">따로 열어 보던 설계 파일과 BOM을 한 화면에서 확인합니다.</p>
            <div class="sp-pa-change">
                <div class="sp-pa-change__before"><em>Before</em><p><b>기존 방식</b>파일과 데이터시트, 견적서를 하나씩 열어 대조합니다.</p></div>
                <img class="sp-pa-change__beam" src="<?php echo $img; ?>/arrow-beam.svg" width="82" height="308" alt="">
                <img class="sp-pa-change__arrow" src="<?php echo $img; ?>/arrow-after.svg" width="136" height="56" alt="">
                <div class="sp-pa-change__after"><em>After</em><p><b>SMT Eyes</b>보드, 부품 목록, 사양과 단가를 한 화면에서 봅니다.</p></div>
            </div>
            <div class="sp-pa-stage" role="img" aria-label="SMT Eyes 화면 예시. 왼쪽에 부품 목록, 가운데에 3D 보드, 오른쪽에 고른 부품의 사양과 단가가 보입니다.">
                <div class="sp-pa-app" aria-hidden="true">
                    <div class="sp-pa-app__bar"><img src="<?php echo $img; ?>/logo-smteyes.svg" width="26" height="26" alt=""><b>SMT Eyes</b><span>SMT</span><span>#20561</span><strong>NEXT →</strong></div>
                    <?php echo sp_pa_nav($img, 'smt'); ?>
                    <div class="sp-pa-app__list">
                        <p class="sp-pa-app__file">Pick Place for NX15E32.xlsx</p>
                        <p class="sp-pa-app__filter"><span class="is-active">전체</span><span>SMT</span><span>수삽</span><span>NC</span></p>
                        <div class="sp-pa-app__table">
                            <div><span>REF</span><span>PART</span><span>PKG</span><span>STATUS</span><span>SIDE</span></div>
                            <?php foreach ($sp_pa_parts as $sp_i => $sp_row) { ?>
                            <div<?php echo $sp_i === count($sp_pa_parts) - 1 ? ' class="is-active"' : ''; ?>><span><?php echo $sp_row[0]; ?></span><span><?php echo $sp_row[1]; ?></span><span><?php echo $sp_row[2]; ?></span><span><i class="<?php echo $sp_row[3] === 'SMT' ? 'is-smt' : ($sp_row[3] === 'NC' ? 'is-nc' : ''); ?>"><?php echo $sp_row[3]; ?></i></span><span>TOP</span></div>
                            <?php } ?>
                        </div>
                    </div>
                    <div class="sp-pa-app__view"><span><b>3D</b> | 2.5D</span><img src="<?php echo $img; ?>/board.webp" width="1120" height="628" loading="lazy" alt=""></div>
                    <div class="sp-pa-app__detail">
                        <p>PARTS Details</p>
                        <img src="<?php echo G5_THEME_URL; ?>/img/parts/part-conn.webp" width="92" height="64" loading="lazy" alt="">
                        <dl><?php foreach ($sp_pa_detail as $sp_k => $sp_v) { ?><div><dt><?php echo $sp_k; ?></dt><dd><?php echo $sp_v; ?></dd></div><?php } ?></dl>
                    </div>
                </div>
            </div>
            <p class="sp-mm-foot">※ 이해를 돕기 위한 예시 화면입니다.</p>
        </div>
    </section>

    <section class="sp-pa-click" aria-labelledby="sp-pa-click-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-click-title">Every Part, One Click</h2>
            <p class="sp-mm-sub">보드 위 부품을 누르면 사양과 가격이 바로 보입니다.</p>
            <div class="sp-pa-spots" data-pa-spots>
                <div class="sp-pa-spots__board">
                    <img src="<?php echo $img; ?>/board-select.webp" width="1440" height="808" loading="lazy" alt="여러 부품이 올라간 초록색 보드">
                    <?php foreach ($sp_pa_spots as $sp_i => $sp_row) { ?>
                    <button type="button" style="left:<?php echo $sp_row[0]; ?>%;top:<?php echo $sp_row[1]; ?>%" aria-pressed="<?php echo $sp_i === 0 ? 'true' : 'false'; ?>" aria-label="<?php echo $sp_row[2]; ?> 정보 보기"></button>
                    <?php } ?>
                </div>
                <svg class="sp-pa-spots__line" aria-hidden="true"><line stroke="#1d4ed8" stroke-width="1.5"/></svg>
                <div class="sp-pa-spots__cards" aria-live="polite">
                    <?php foreach ($sp_pa_spots as $sp_i => $sp_row) { ?>
                    <div class="sp-pa-spots__card"<?php echo $sp_i === 0 ? '' : ' hidden'; ?>>
                        <h3><?php echo $sp_row[2]; ?></h3>
                        <dl><?php foreach ($sp_row[3] as $sp_k => $sp_v) { ?><div><dt><?php echo $sp_k; ?></dt><dd><?php echo $sp_v; ?></dd></div><?php } ?></dl>
                    </div>
                    <?php } ?>
                </div>
            </div>
            <ul class="sp-pa-checks">
                <?php foreach ($sp_pa_checks as $sp_row) { ?>
                <li><img src="<?php echo $img.'/'.$sp_row[0]; ?>" width="818" height="448" loading="lazy" alt=""><h3><?php echo $sp_row[1]; ?></h3><p><?php echo $sp_row[2]; ?></p></li>
                <?php } ?>
            </ul>
        </div>
    </section>

    <section class="sp-pa-bom" aria-labelledby="sp-pa-bom-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-bom-title">Catch BOM Errors Early</h2>
            <p class="sp-mm-sub">BOM과 좌표 파일(CPL)을 대조해 서로 다른 부품을 찾아냅니다.</p>
            <div data-mm-motion>
                <div class="sp-pa-match">
                    <figure><img src="<?php echo $img; ?>/bom-gerber.webp" width="930" height="920" loading="lazy" alt="설계 도면에서 U4 자리를 빨간 네모로 표시한 그림"><figcaption><b>Gerber</b> 설계 도면</figcaption></figure>
                    <div class="sp-pa-match__mid">
                        <div><p><b>BOM</b> 부품 목록</p><strong>없음</strong><p class="sp-pa-match__none">부품 정보 없음</p></div>
                        <span class="sp-pa-match__line" aria-hidden="true"><i></i></span>
                        <div><p><b>CPL</b> 좌표 파일</p><dl><div><dt>X</dt><dd><b>96.00</b> mm</dd></div><div><dt>Y</dt><dd><b>53.50</b> mm</dd></div></dl></div>
                    </div>
                    <figure><img src="<?php echo $img; ?>/bom-board.webp" width="930" height="920" loading="lazy" alt="완성될 보드에서 같은 자리에 U4 부품이 보이는 그림"><figcaption><b>대조 결과</b> <em>U4, BOM에 없음</em></figcaption></figure>
                </div>
                <div class="sp-pa-match__foot">
                    <p class="sp-mm-foot">※ 이해를 돕기 위한 예시입니다. 확인이 필요한 항목이 있어도 견적은 요청할 수 있습니다.</p>
                    <?php echo sp_pa_pause($mm, '움직임 멈추기'); ?>
                </div>
            </div>
            <h3 class="sp-pa-also__title">이런 항목도 함께 확인합니다.</h3>
            <ul class="sp-pa-also">
                <?php foreach ($sp_pa_also as $sp_row) { ?>
                <li><img src="<?php echo $img.'/'.$sp_row[0]; ?>" width="<?php echo $sp_row[1]; ?>" height="96" loading="lazy" alt=""><b><?php echo $sp_row[2]; ?></b><?php echo $sp_row[3]; ?></li>
                <?php } ?>
            </ul>
        </div>
    </section>

    <section class="sp-pa-way" aria-labelledby="sp-pa-way-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-way-title">Parts, Your Way</h2>
            <p class="sp-mm-sub">어디까지 맡길지 고르면, 할 일이 바로 보입니다.</p>
            <div data-pa-tabs>
                <div class="sp-pa-tabs">
                    <?php foreach ($sp_pa_ways as $sp_i => $sp_row) { ?><button type="button" aria-pressed="<?php echo $sp_i === 0 ? 'true' : 'false'; ?>"><?php echo $sp_row[0]; ?></button><?php } ?>
                </div>
                <div class="sp-pa-way__body">
                    <div class="sp-pa-way__text" aria-live="polite">
                        <?php foreach ($sp_pa_ways as $sp_i => $sp_row) { ?><div data-pa-panel<?php echo $sp_i === 0 ? '' : ' hidden'; ?>><h3><?php echo $sp_row[1]; ?></h3><p><?php echo $sp_row[2]; ?></p></div><?php } ?>
                    </div>
                    <div class="sp-pa-way__img"><img src="<?php echo $img; ?>/reel.webp" width="1780" height="686" loading="lazy" alt="부품 릴 두 묶음"></div>
                    <div class="sp-pa-way__who">
                        <?php foreach ($sp_pa_ways as $sp_i => $sp_row) { ?>
                        <ol data-pa-panel<?php echo $sp_i === 0 ? '' : ' hidden'; ?>><?php foreach (array('부품 검색', '부품 구매', '입고 확인', '조립') as $sp_k => $sp_v) { ?><li><span><?php echo $sp_v; ?></span><?php foreach (str_split($sp_row[3][$sp_k]) as $sp_w) echo $sp_pa_who[$sp_w]; ?></li><?php } ?></ol>
                        <?php } ?>
                    </div>
                </div>
            </div>
            <div class="sp-pa-alt">
                <div><h3>재고가 없으면 대체 부품으로</h3><p>대체할 부품과 판매처를 비교하고 바로 바꿀 수 있습니다.</p></div>
                <img src="<?php echo $img; ?>/arrow-alt.svg" width="84" height="56" alt="">
                <ul>
                    <li><b>GRM033R71A103KA01J</b><span>Murata Electronics</span><span>10nF · X7R · 10V · 0201</span><i>Cut</i></li>
                    <li><b>CL03B103KP3NNNC</b><span>Samsung Electro-Mechanics</span><span>10nF · X7R · 10V · 0201</span><i>Reel</i></li>
                </ul>
            </div>
            <p class="sp-mm-foot">※ 컷 테이프 부품은 피더 준비비가 추가될 수 있습니다.</p>
        </div>
    </section>

    <section class="sp-pa-quote" aria-labelledby="sp-pa-quote-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-quote-title">Every Quote in One Place</h2>
            <p class="sp-mm-sub">PCB 제작부터 부품, 조립까지 모든 견적을 SMT Eyes에서 한 번에 확인합니다.</p>
            <div class="sp-pa-order" data-pa-quote>
                <div class="sp-pa-app__bar"><img src="<?php echo $img; ?>/logo-smteyes.svg" width="26" height="26" alt=""><b>SMT Eyes</b><span>Order</span><strong>모든 견적을 한 화면에서 확인하세요.</strong></div>
                <?php echo sp_pa_nav($img, 'order'); ?>
                <div class="sp-pa-order__main">
                    <h3>주문 내용 확인</h3>
                    <?php foreach ($sp_pa_rows as $sp_k => $sp_row) { ?>
                    <div class="sp-pa-row<?php echo $sp_k === 'pcb' ? ' is-open' : ''; ?>" data-row="<?php echo $sp_k; ?>" data-won="<?php echo $sp_row[2]; ?>"<?php echo $sp_row[4] ? ' data-option' : ''; ?>>
                        <div class="sp-pa-row__head">
                            <b><?php echo $sp_row[0]; ?></b><span><?php echo $sp_row[1]; ?></span>
                            <button type="button"<?php echo $sp_row[4] ? ' class="is-option"' : ''; ?> aria-label="<?php echo $sp_row[0].($sp_row[4] ? ' 추가' : ' 상세보기'); ?>"><?php echo $sp_row[4] ? '추가' : '상세보기'; ?></button>
                            <strong><?php echo $sp_row[2] ? number_format($sp_row[2]).'원' : '확인 후 견적'; ?></strong>
                        </div>
                        <div class="sp-pa-row__body"><dl><?php foreach ($sp_row[3] as $sp_n => $sp_v) { ?><div><dt><?php echo $sp_n; ?></dt><dd><?php echo $sp_v; ?></dd></div><?php } ?></dl></div>
                    </div>
                    <?php } ?>
                </div>
                <div class="sp-pa-order__side">
                    <h3>주문 정보</h3>
                    <dl>
                        <?php foreach ($sp_pa_rows as $sp_k => $sp_row) { ?><div data-line="<?php echo $sp_k; ?>"<?php echo $sp_k === 'pcb' ? ' class="is-active"' : ''; echo $sp_row[4] ? ' hidden' : ''; ?>><dt><?php echo $sp_row[0]; ?></dt><dd><?php echo $sp_row[2] ? number_format($sp_row[2]).'원' : '확인 후 견적'; ?></dd></div><?php } ?>
                    </dl>
                    <p class="sp-pa-order__total">예상 합계 <b data-total aria-live="polite">588,000원</b></p>
                    <a class="sp-mm-btn sp-pa-btn" <?php echo $sp_pa_eyes; ?>>SMT Eyes에서 견적 보기</a>
                    <a class="sp-mm-btn sp-pa-btn--line" href="<?php echo $sp_pa_ask; ?>">견적 문의</a>
                </div>
            </div>
            <p class="sp-mm-foot">※ 화면의 주문 내용과 금액은 예시입니다.</p>

            <details class="sp-pa-calc" data-pa-calc>
                <summary>내 보드의 SMT 조립비 계산해 보기</summary>
                <div class="sp-pa-calc__body">
                    <div class="sp-pa-calc__board">
                        <div class="sp-pa-calc__pic" aria-hidden="true"><img src="<?php echo $img; ?>/calc-board.svg" width="340" height="243" loading="lazy" alt=""><svg viewBox="0 0 340 243" data-parts></svg></div>
                        <p class="sp-pa-calc__scale"><label for="sp-pa-tier">부품 규모</label><output data-tier for="sp-pa-tier">10종 미만, 25점 미만</output></p>
                        <input type="range" id="sp-pa-tier" min="0" max="<?php echo count($sp_pa_tiers) - 1; ?>" value="0" autocomplete="off">
                        <p class="sp-pa-calc__ends"><span>작은 보드</span><span>큰 보드</span></p>
                    </div>
                    <div class="sp-pa-calc__form">
                        <div class="sp-pa-calc__inputs">
                            <fieldset><legend>작업 면</legend><div class="sp-pa-seg"><label><input type="radio" name="sp_pa_side" value="0" checked autocomplete="off"><span>단면</span></label><label><input type="radio" name="sp_pa_side" value="1" autocomplete="off"><span>양면</span></label></div></fieldset>
                            <div><label for="sp-pa-sets">세트 수</label><div class="sp-pa-num"><button type="button" data-step="-1" aria-label="세트 수 줄이기">−</button><input type="number" id="sp-pa-sets" min="1" max="9999" value="5" inputmode="numeric" autocomplete="off"><button type="button" data-step="1" aria-label="세트 수 늘리기">+</button></div></div>
                            <div><label for="sp-pa-dip">수땜 포인트</label><div class="sp-pa-num"><button type="button" data-step="-1" aria-label="수땜 포인트 줄이기">−</button><input type="number" id="sp-pa-dip" min="0" max="99999" value="0" inputmode="numeric" autocomplete="off"><button type="button" data-step="1" aria-label="수땜 포인트 늘리기">+</button></div></div>
                        </div>
                        <dl>
                            <div><dt>SMT 셋업</dt><dd><span>주문마다 한 번</span><b data-setup>180,000원</b></dd></div>
                            <div><dt>생산비</dt><dd><span data-unit>10,000원 × 5세트</span><b data-make>50,000원</b></dd></div>
                            <div><dt>DIP 수땜</dt><dd><span>150원/Point</span><b data-dip>0원</b></dd></div>
                            <div><dt>추가 옵션</dt><dd><span data-picked>선택 없음</span><b data-extra>0원</b></dd></div>
                        </dl>
                        <p class="sp-pa-calc__total">예상 조립비 <b data-sum aria-live="polite">230,000원</b></p>
                        <p class="sp-pa-calc__memo"><b>세척, 기본 포장, 육안검사</b>가 포함된 금액입니다.<br>PCB 제작과 부품 비용은 SMT Eyes 견적에 함께 나옵니다.</p>
                    </div>
                </div>
                <fieldset class="sp-pa-opts">
                    <legend>추가 옵션</legend>
                    <p>필요한 작업을 고르면 예상 조립비에 함께 표시됩니다.</p>
                    <div>
                        <?php foreach ($sp_pa_options as $sp_row) { ?>
                        <label><input type="checkbox" value="<?php echo $sp_row[3]; ?>" data-name="<?php echo $sp_row[1]; ?>" autocomplete="off"><img src="<?php echo $img.'/'.$sp_row[0]; ?>" width="84" height="61" loading="lazy" alt=""><b><?php echo $sp_row[1]; ?></b><span><?php echo $sp_row[2]; ?></span><span class="sp-pa-opts__foot"><?php echo $sp_row[3] ? '<b>'.($sp_row[3] / 10000).'만원~</b>' : '<em>확인 후 안내</em>'; ?><i></i></span></label>
                        <?php } ?>
                    </div>
                </fieldset>
                <details class="sp-pa-price">
                    <summary>전체 단가표 보기</summary>
                    <div class="sp-pa-price__scroll" tabindex="0" role="region" aria-label="SMT 조립비 단가표">
                        <table>
                            <thead><tr><th scope="col">부품 종류</th><th scope="col">실장 점수</th><th scope="col">단면 셋업</th><th scope="col">단면 개당</th><th scope="col">양면 셋업</th><th scope="col">양면 개당</th></tr></thead>
                            <tbody>
                                <?php foreach ($sp_pa_tiers as $sp_i => $sp_row) { ?>
                                <tr data-price="<?php echo implode(',', array_slice($sp_row, 2)); ?>"<?php echo $sp_i === 0 ? ' class="is-active"' : ''; ?>><th scope="row"><?php echo $sp_row[0]; ?></th><td><?php echo $sp_row[1]; ?></td><?php
                                    if (!$sp_row[2]) echo '<td colspan="4">별도 협의</td>';
                                    else foreach (array_slice($sp_row, 2) as $sp_v) echo '<td>'.number_format($sp_v).'</td>';
                                ?></tr>
                                <?php } ?>
                            </tbody>
                        </table>
                    </div>
                    <p>※ 부품은 릴 부품 기준입니다. 양산과 샘플 제작은 별도로 문의해 주세요. 보드 그림은 이해를 돕기 위한 예시입니다.</p>
                </details>
            </details>
        </div>
    </section>

    <section class="sp-pa-report" aria-labelledby="sp-pa-report-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-report-title">A Report You Can Share</h2>
            <p class="sp-mm-sub">분석 결과를 SMT Report로 정리해 드립니다.</p>
            <div class="sp-pa-report__body" data-pa-report>
                <div class="sp-pa-report__left">
                    <button type="button" class="sp-pa-report__stack" aria-label="SMT Report 크게 보기">
                        <?php foreach ($sp_pa_report as $sp_i => $sp_row) { $sp_b = explode(' ', $sp_row[3]); ?>
                        <span data-at="<?php echo $sp_i; ?>"><img src="<?php echo $img.'/report-'.($sp_i + 1); ?>.webp" width="1190" height="1684" loading="lazy" alt=""><i style="left:<?php echo $sp_b[0]; ?>%;top:<?php echo $sp_b[1]; ?>%;width:<?php echo $sp_b[2]; ?>%;height:<?php echo $sp_b[3]; ?>%"></i></span>
                        <?php } ?>
                    </button>
                    <div class="sp-pa-report__nav">
                        <button type="button" data-move="-1" aria-label="이전 쪽"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg></button>
                        <p><b data-name>요약</b> <span data-no>1</span> / <?php echo count($sp_pa_report); ?></p>
                        <button type="button" data-move="1" aria-label="다음 쪽"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg></button>
                        <?php echo sp_pa_pause($mm, '자동으로 넘기기 멈추기'); ?>
                    </div>
                    <p class="sp-pa-report__note">이해를 돕기 위한 예시입니다.</p>
                </div>
                <div class="sp-pa-report__right">
                    <?php foreach ($sp_pa_report as $sp_i => $sp_row) { ?>
                    <div data-page data-name="<?php echo $sp_row[0]; ?>"<?php echo $sp_i === 0 ? '' : ' hidden'; ?>><img src="<?php echo $img.'/report-zoom-'.($sp_i + 1); ?>.webp" width="920" height="456" loading="lazy" alt=""><h3><?php echo $sp_row[1]; ?></h3><p><?php echo $sp_row[2]; ?></p></div>
                    <?php } ?>
                </div>
                <dialog class="sp-pa-sheet" aria-label="SMT Report 크게 보기"><form method="dialog"><button aria-label="닫기">✕</button></form><img width="1190" height="1684" alt=""></dialog>
            </div>
        </div>
    </section>

    <section class="sp-pa-steps" aria-labelledby="sp-pa-steps-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-steps-title">From Files to Quote</h2>
            <p class="sp-mm-sub">제작 정보, 자재, 납기를 고르고 파일을 올리면 분석과 견적이 시작됩니다.</p>
            <ol data-pa-steps>
                <li class="is-active"><button type="button" aria-pressed="true">
                    <span class="sp-pa-demo sp-pa-demo--info" aria-hidden="true"><span>생산<i><b>샘플</b>양산</i></span><span>수량<strong>5세트</strong></span><span>자재<i><b>도급</b>사급 <u>혼합</u></i></span></span>
                    <strong>제작 정보 선택</strong><span>생산 구분과 수량, 자재, 납기를 고릅니다.</span></button></li>
                <li><button type="button" aria-pressed="false">
                    <span class="sp-pa-demo sp-pa-demo--file" aria-hidden="true"><?php foreach (array('Gerber' => 'ZIP, TAR', 'BOM' => 'XLSX, XLS, CSV', 'CPL' => 'XLSX, XLS, CSV') as $sp_k => $sp_v) { ?><span><svg viewBox="0 0 18 22" fill="none" stroke="#828ca2" stroke-width="1.6" stroke-linejoin="round"><path d="M11 1H2a1 1 0 0 0-1 1v18a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V7l-6-6v6h6"/></svg><b><?php echo $sp_k; ?></b><i><?php echo $sp_v; ?></i></span><?php } ?></span>
                    <strong>파일 업로드</strong><span>Gerber, BOM, CPL을 올립니다. Gerber는 최대 50MB입니다.</span></button></li>
                <li><button type="button" aria-pressed="false">
                    <span class="sp-pa-demo sp-pa-demo--scan" aria-hidden="true"><span>Gerber<i></i></span><span>BOM<i></i></span><span>CPL<i></i></span><strong>5분~10분</strong></span>
                    <strong>자동 분석</strong><span>올린 파일을 서로 대조하고 부품을 확인합니다.</span></button></li>
                <li><button type="button" aria-pressed="false">
                    <span class="sp-pa-demo sp-pa-demo--sum" aria-hidden="true"><span>PCB 제작<b>120,000원</b></span><span>부품 구매<b>168,000원</b></span><span>부품 실장<b>300,000원</b></span><strong>예상 견적<b>588,000원</b></strong></span>
                    <strong>견적 확인</strong><span>분석 결과와 예상 견적을 확인합니다. 금액은 예시입니다.</span></button></li>
            </ol>
            <p class="sp-pa-steps__note">※ CPL 파일이 있으면 샘플피씨비에 <a <?php echo $sp_pa_eyes; ?>>직접 의뢰</a>할 수 있습니다.</p>
        </div>
    </section>

    <section class="sp-mm-faq sp-pa-faq" aria-labelledby="sp-pa-faq-title">
        <div class="sp-inner">
            <div class="sp-mm-faq__head">
                <h2 class="sp-mm-h2" id="sp-pa-faq-title">FAQ</h2>
                <p class="sp-mm-sub">자주 묻는 질문</p>
                <a class="sp-mm-btn sp-mm-btn--blue" href="<?php echo $sp_pa_ask; ?>">견적·제작 문의</a>
            </div>
            <div class="sp-mm-faq__list">
                <?php $sp_i = 0; foreach ($sp_pa_faq as $sp_k => $sp_v) { ?>
                <details<?php echo $sp_i++ === 0 ? ' open' : ''; ?>>
                    <summary><?php echo $sp_k; ?></summary>
                    <p><?php echo $sp_v; ?></p>
                </details>
                <?php } ?>
            </div>
        </div>
    </section>

    <section class="sp-pa-next" aria-labelledby="sp-pa-next-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pa-next-title">From Parts to Production</h2>
            <p class="sp-mm-sub">PCB 제작과 부품 조달, 조립까지 샘플피씨비가 지원합니다.</p>
            <ul>
                <li><a href="<?php echo $sp_pa_pcb; ?>"><img src="<?php echo $img; ?>/card-gerber.svg" width="300" height="200" loading="lazy" alt=""><b>Gerber Eyes 4.0</b><span>PCB 제작 전 Gerber 파일 확인</span></a></li>
                <li><a href="<?php echo G5_URL; ?>/parts"><img src="<?php echo $img; ?>/card-parts.svg" width="300" height="200" loading="lazy" alt=""><b>Parts Eyes 2.0</b><span>AI 전자부품 검색과 견적</span></a></li>
                <li class="is-active"><div aria-current="page"><img src="<?php echo $img; ?>/card-smt.svg" width="300" height="200" loading="lazy" alt=""><b>SMT Eyes</b><span>PCBA 조립, SMT·DIP·수삽 공정 지원</span></div></li>
            </ul>
        </div>
    </section>
</div>
<?php
include_once(G5_THEME_PATH.'/tail.php');
