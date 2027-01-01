<?php
// 전자 부품 /parts — Figma 2914:163890(「GNB > 전자부품」, Parts Eyes 소개), 2027-01-01.
// 로그인 없이 보는 소개 페이지다. 실제 BOM 분석(/app/bom)과 단일 검색(/app/bom/search?q=)은 회원 전용이라
// 비회원이 단추를 누르면 그쪽에서 로그인으로 보냈다가 되돌린다.
// 제목 · 단추 · 영상 · FAQ 모양은 메탈마스크와 같아 css/metalmask.css · js/metalmask.js 를 함께 쓴다.
// 시안과 다르게 둔 것은 docs/FIGMA_PAGES.md 에 있다.
include_once __DIR__ . '/../../common.php';

$g5['title'] = '전자 부품';
add_stylesheet('<link rel="stylesheet" href="'.G5_THEME_CSS_URL.'/metalmask.css?ver='.G5_CSS_VER.'">', 10);
add_stylesheet('<link rel="stylesheet" href="'.G5_THEME_CSS_URL.'/parts.css?ver='.G5_CSS_VER.'">', 11);
add_javascript('<script src="'.G5_THEME_URL.'/js/sp-dialog.js?ver='.G5_JS_VER.'" defer></script>', 10);
add_javascript('<script src="'.G5_THEME_URL.'/js/metalmask.js?ver='.G5_JS_VER.'" defer></script>', 11);
include_once(G5_THEME_PATH.'/head.php');

$img       = G5_THEME_URL.'/img/parts';
$sp_bom    = G5_URL.'/app/bom';
$sp_search = G5_URL.'/app/bom/search';

$sp_pt_steps = array(
    array('Upload', 'BOM 엑셀 파일 업로드'),
    array('AI Matching', '품번과 사양으로 매칭'),
    array('Review', '후보 비교 후 변경·제외'),
    array('Quote', '수량 설정 후 견적요청'),
);
$sp_pt_old = array('유통사 사이트별 개별 검색', '가격·재고를 엑셀로 옮겨 비교', '대체 부품마다 같은 작업 반복', '긴 작업 시간과 인건비 부담');
$sp_pt_new = array('BOM 파일 하나로 전체 부품 검색', '가격·재고를 한 화면에서 비교', '대체 후보까지 함께 확인', '부품 검색 시간과 인건비 절감');
// 예시 창에 쓰는 부품. 값은 모두 시안의 예시다.
$sp_pt_parts = array(
    'usb' => array('USB4105-GF-A', 'GCT', 'part-conn.webp', array('1+' => '1,105원', '10+' => '933.6원', '25+' => '875.08원', '50+' => '833.36원')),
    'cap' => array('GMK325AB7106KMHP', 'Taiyo Yuden', 'part-cap.webp', array('1+' => '1,133원', '10+' => '712.7원', '50+' => '546.1원', '100+' => '494.72원')),
    'ldo' => array('TLV75733PDBVR', 'Texas Instruments', 'part-ic.webp', array('1+' => '470원', '10+' => '325.9원', '25+' => '288.92원', '100+' => '249.15원')),
);
// 상태, 부품(그림), 설명, 단가, 포장, 수량, 재고, 상태 글, 금액
$sp_pt_rows = array(
    array('matched',   $sp_pt_parts['usb'], 'USB-C 리셉터클<br>커넥터', 'Digi-Reel®', '1', '285,520', 'Matched', '1,105원'),
    array('review',    $sp_pt_parts['cap'], '10 µF ±10% 35V<br>X7R 1210', 'Digi-Reel®', '4', '2,243', 'Review', '4,532원'),
    array('unmatched', array('SamplePCB_Rev01', '—', '', array()), 'PCB', '구매 조건 없음', '—', '—', 'Unmatched', '—'),
    array('nostock',   array('PMEG4015EPK', 'Nexperia', 'part-ic.webp', array()), '쇼트키 다이오드', '구매 조건 없음', '—', '—', 'No Stock', '—'),
);
$sp_pt_stats = array(
    array('',     'TOTAL LINES', '전체 부품', '108', '',    '≡'),
    array('is-m', 'MATCHED',     '매칭 완료', '37',  '34%', '✓'),
    array('is-r', 'REVIEW',      '확인 필요', '41',  '38%', '!'),
    array('is-u', 'UNMATCHED',   '미매칭',    '1',   '1%',  '✕'),
    array('is-n', 'NOSTOCK',     '재고 없음', '8',   '7%',  '⚠'),
    array('is-x', 'EXCLUDED',    '제외',      '21',  '',    '−'),
);
// 시안은 3~9 가 메탈마스크 주문 순서를 복사한 것이라 BOM 주문 순서로 새로 썼다. 시각은 영상이 생기면 넣는다.
$sp_pt_video = array('BOM 업로드 / 전자부품 검색', 'AI 분석결과 확인', '후보 비교·부품 변경', '세트 수량 입력', '견적요청', '견적관리에서 확정 견적 확인', '주문서 작성·결제', '주문 완료');
// 첫 답만 시안에 있고 나머지 둘은 새로 썼다.
$sp_pt_faq = array(
    'BOM이 없어도 사용할 수 있나요?' => '네. 단일 검색에서 품번이나 부품명으로 찾을 수 있습니다.',
    '맞는 부품을 찾지 못하면 어떻게 하나요?' => '분석결과에 「미매칭」으로 표시됩니다. 「부품 변경」에서 직접 찾아 바꾸거나 목록에서 제외할 수 있습니다. 그대로 견적을 요청하시면 담당자가 확인해 안내해 드립니다.',
    '표시된 견적이 최종 금액인가요?' => '아닙니다. 화면의 금액은 선택한 부품으로 계산한 예상 견적이며 부가세는 별도입니다. 견적을 요청하시면 담당자가 가격과 재고, 납기를 확인해 최종 금액을 안내해 드립니다.',
);

function sp_pt_bar($img) {
    return '<div class="sp-pt-bar"><img src="'.$img.'/logo-partseyes.svg" width="150" height="26" alt="Parts Eyes">'
        .'<span class="sp-pt-bar__mode"><b>샘플</b>양산</span>';
}
function sp_pt_price($prices) {
    if (!$prices) return '<span class="sp-pt-price">—</span>';
    $html = '';
    foreach ($prices as $qty => $won) $html .= '<span><i>'.$qty.'</i>'.$won.'</span>';
    return '<span class="sp-pt-price">'.$html.'</span>';
}
$sp_pt_act  = '<span class="sp-pt-act"><span>후보 비교</span><span>부품 변경</span><span>제외</span></span>';
$sp_pt_lens = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.6"/><path d="m13 13 4 4"/></svg>';
$sp_pt_go   = '<svg viewBox="0 0 44 44" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="22" cy="22" r="21.5"/><path d="M14 22h16m-6-6 6 6-6 6" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
?>
<div class="sp-mm sp-pt">
    <section class="sp-pt-hero" aria-labelledby="sp-pt-title">
        <div class="sp-inner sp-pt-hero__text">
            <h1 id="sp-pt-title">One BOM. <b>Every Part.</b></h1>
            <p>AI 전자부품 검색과 자동 견적 서비스</p>
            <a class="sp-mm-btn sp-pt-hero__cta" href="<?php echo $sp_bom; ?>">BOM 분석 시작하기</a>
        </div>
        <div class="sp-pt-hero__wide">
            <div class="sp-pt-stage">
                <div class="sp-pt-side sp-pt-side--left" aria-hidden="true">
                    <?php echo sp_pt_bar($img); ?></div>
                    <p class="sp-pt-side__file">SamplePCB_BOM.xlsx</p>
                    <p class="sp-pt-side__count">108개 부품 <i>BOM</i></p>
                    <div class="sp-pt-side__table">
                        <div class="sp-pt-side__row"><span class="sp-pt-side__check">−</span><span>전체 선택</span><span>MPN</span></div>
                        <?php foreach (array('cap', 'usb', 'ldo') as $sp_k) { $sp_p = $sp_pt_parts[$sp_k]; ?>
                        <div class="sp-pt-side__row<?php echo $sp_k === 'cap' ? ' is-review' : ''; ?>"><span class="sp-pt-side__check">✓</span><span class="sp-pt-side__part"><b>Digikey</b><img src="<?php echo $img.'/'.$sp_p[2]; ?>" width="43" height="43" alt=""></span><span class="sp-pt-side__mpn"><b><?php echo $sp_p[0]; ?></b><?php echo $sp_p[1]; ?><br><i>Datasheet</i></span></div>
                        <?php } ?>
                    </div>
                </div>
                <div class="sp-pt-side sp-pt-side--right" aria-hidden="true">
                    <div class="sp-pt-bar"></div>
                    <div class="sp-pt-side__tools"><span>BOM 비교</span><span>+ 추가</span></div>
                    <div class="sp-pt-side__table">
                        <div class="sp-pt-side__row"><span></span><span>UNIT PRICE</span><span>작업</span></div>
                        <?php foreach (array('cap', 'usb', 'ldo') as $sp_k) { ?>
                        <div class="sp-pt-side__row<?php echo $sp_k === 'cap' ? ' is-review' : ''; ?>"><span></span><?php echo sp_pt_price($sp_pt_parts[$sp_k][3]).$sp_pt_act; ?></div>
                        <?php } ?>
                    </div>
                </div>
                <div class="sp-pt-app">
                    <?php echo sp_pt_bar($img); ?><span class="sp-pt-bar__title">AI 기반 전자부품 검색 엔진</span></div>
                    <div class="sp-pt-tabs"><a href="<?php echo $sp_bom; ?>">BOM 분석</a><a href="<?php echo $sp_search; ?>">단일 검색</a></div>
                    <div class="sp-pt-drop">
                        <img class="sp-pt-drop__logo" src="<?php echo $img; ?>/logo-partseyes.svg" width="150" height="26" alt="">
                        <p class="sp-pt-drop__title">One BOM. Every Part.</p>
                        <p class="sp-pt-drop__sub">BOM 파일을 올려 주세요 (XLSX, XLS, CSV)</p>
                        <a class="sp-pt-drop__btn" href="<?php echo $sp_bom; ?>"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8V1.5M3.5 4 6 1.5 8.5 4M1 8v2.5h10V8"/></svg>Select file</a>
                        <img class="sp-pt-drop__tree" src="<?php echo $img; ?>/bom-tree.webp" width="1720" height="799" alt="">
                    </div>
                </div>
            </div>
            <ol class="sp-pt-steps">
                <?php foreach ($sp_pt_steps as $sp_i => $sp_row) { ?>
                <li><i aria-hidden="true"><?php echo $sp_i + 1; ?></i><b><?php echo $sp_row[0]; ?></b><span><?php echo $sp_row[1]; ?></span></li>
                <?php } ?>
            </ol>
            <p class="sp-pt-note">※ 화면의 부품과 금액은 예시입니다.</p>
        </div>
    </section>

    <section class="sp-pt-compare" aria-labelledby="sp-pt-compare-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2 sp-pt-head" id="sp-pt-compare-title">Smarter Parts Sourcing</h2>
            <p class="sp-mm-sub sp-pt-head">유통사마다 반복하던 부품 검색과 비교, 이제 AI가 처리합니다.</p>
            <div class="sp-pt-vs">
                <div class="sp-pt-vs__card sp-pt-vs__old">
                    <div class="sp-pt-vs__sites" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
                    <h3>Manual Search<small>기존 방식</small></h3>
                    <ul><?php foreach ($sp_pt_old as $sp_row) { ?><li><?php echo $sp_row; ?></li><?php } ?></ul>
                </div>
                <div class="sp-pt-vs__card sp-pt-vs__new">
                    <div class="sp-pt-vs__view" aria-hidden="true">
                        <div class="sp-pt-match">
                            <span>SamplePCB_BOM.xlsx</span>
                            <?php foreach (array(array('part-conn', 'USB4105-GF-A'), array('part-conn', 'FH35C-13S-0.3SHW(50)'), array('part-relay', '2452796-1')) as $sp_row) { ?>
                            <div><img src="<?php echo $img.'/'.$sp_row[0]; ?>.webp" width="47" height="47" loading="lazy" alt=""><?php echo $sp_row[1]; ?><em>Matched</em></div>
                            <?php } ?>
                        </div>
                    </div>
                    <h3>Parts Eyes<small>AI 매칭</small></h3>
                    <ul><?php foreach ($sp_pt_new as $sp_row) { ?><li><?php echo $sp_row; ?></li><?php } ?></ul>
                </div>
            </div>
            <div class="sp-pt-saving">
                <h3>Parts Eyes 이용 후 비용 절감 효과</h3>
                <div class="sp-pt-saving__box">
                    <?php foreach (array(array('Time Saved 시간 예시', '7시간 40분', '8시간 20분', '40분'), array('Cost Saved 인건비 예시', '230,000원', '250,000원', '20,000원')) as $sp_row) { ?>
                    <div class="sp-pt-saving__item">
                        <p><?php echo $sp_row[0]; ?><strong><?php echo $sp_row[1]; ?></strong></p>
                        <div class="sp-pt-saving__bars"><span>기존 방식</span><i></i><b><?php echo $sp_row[2]; ?></b><span class="is-new">Parts Eyes</span><i class="is-new"></i><b class="is-new"><?php echo $sp_row[3]; ?></b></div>
                    </div>
                    <?php } ?>
                </div>
                <p class="sp-pt-note">※ 이해를 돕기 위한 예시 계산입니다. 부품 100개, 인건비 시간당 30,000원 기준. 기존 방식은 부품마다 5분씩, Parts Eyes는 확인이 필요한 40개만 1분씩 확인한 경우입니다.</p>
            </div>
        </div>
    </section>

    <section class="sp-pt-search" aria-labelledby="sp-pt-search-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2 sp-pt-head" id="sp-pt-search-title">20M+ Parts, One Search</h2>
            <p class="sp-mm-sub sp-pt-head">제조사 부품 2,000만+를 공인 유통사 정보 기준으로 한 번에 비교합니다.</p>
            <div class="sp-pt-search__box">
                <form class="sp-pt-search__form" action="<?php echo $sp_search; ?>" method="get" role="search">
                    <?php echo $sp_pt_lens; ?>
                    <input type="search" name="q" required maxlength="100" autocomplete="off" placeholder="품번이나 부품명으로 검색" aria-label="품번이나 부품명으로 검색">
                    <button type="submit">검색</button>
                </form>
                <img class="sp-pt-search__tree" src="<?php echo $img; ?>/bom-tree.webp" width="1720" height="799" loading="lazy" alt="BOM 파일 하나에서 여러 전자부품으로 이어지는 그림">
            </div>
            <ul class="sp-pt-suppliers">
                <?php foreach (array('unikey' => 'UNIKEY Electronics', 'digikey' => 'DigiKey', 'mouser' => 'Mouser Electronics') as $sp_k => $sp_v) { ?>
                <li><img src="<?php echo $img.'/pill-'.$sp_k; ?>.webp" width="280" height="116" loading="lazy" alt="<?php echo $sp_v; ?>"></li>
                <?php } ?>
            </ul>
        </div>
    </section>

    <section class="sp-pt-review" aria-labelledby="sp-pt-review-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2 sp-pt-head" id="sp-pt-review-title">Review Only What Matters</h2>
            <p class="sp-pt-review__sub sp-pt-head">AI 분석결과에서 상태를 누르면 해당하는 부품만 볼 수 있습니다.</p>
            <div class="sp-pt-review__wrap">
                <div class="sp-pt-window" role="img" aria-label="Parts Eyes 분석 결과 화면 예시. 부품 108개 가운데 매칭 완료 37개, 확인 필요 41개, 미매칭 1개, 재고 없음 8개, 제외 21개입니다.">
                    <?php echo sp_pt_bar($img); ?><span class="sp-pt-bar__title">AI 기반 전자부품 검색 엔진</span></div>
                    <div class="sp-pt-window__body">
                        <div class="sp-pt-window__main">
                            <div class="sp-pt-window__top"><p><b>SamplePCB_BOM.xlsx</b>108개 부품</p><span>BOM 비교</span><span>+ 추가</span></div>
                            <div class="sp-pt-list">
                                <div class="sp-pt-list__row"><span></span><span>MPN</span><span>DESCRIPTION</span><span>UNIT PRICE</span><span>QUANTITY / STOCK</span><span>TOTAL PRICE</span><span></span></div>
                                <?php foreach ($sp_pt_rows as $sp_row) { $sp_p = $sp_row[1]; ?>
                                <div class="sp-pt-list__row is-<?php echo $sp_row[0]; ?>">
                                    <span class="sp-pt-list__pic"><?php if ($sp_p[3]) { ?><b>Digikey</b><?php } ?><img<?php echo $sp_p[2] ? '' : ' class="is-logo"'; ?> src="<?php echo $img.'/'.($sp_p[2] ? $sp_p[2] : 'logo-partseyes-stack.webp'); ?>" width="48" height="48" loading="lazy" alt=""></span>
                                    <span class="sp-pt-list__mpn"><b><?php echo $sp_p[0]; ?></b><?php echo $sp_p[1]; ?></span>
                                    <span class="sp-pt-list__desc"><?php echo $sp_row[2]; ?></span>
                                    <?php echo sp_pt_price($sp_p[3]); ?>
                                    <span class="sp-pt-list__qty"><span><?php echo $sp_row[3]; ?></span><span><b><?php echo $sp_row[4]; ?></b>/ <?php echo $sp_row[5]; ?></span></span>
                                    <span class="sp-pt-list__state"><i><?php echo $sp_row[6]; ?></i><?php echo $sp_row[7]; ?></span>
                                    <?php echo $sp_pt_act; ?>
                                </div>
                                <?php } ?>
                            </div>
                            <p class="sp-pt-window__more">108개 중 4개 예시</p>
                        </div>
                        <div class="sp-pt-panel">
                            <h4>AI 분석결과</h4>
                            <div class="sp-pt-stat">
                                <?php foreach ($sp_pt_stats as $sp_row) { ?><div class="<?php echo $sp_row[0]; ?>"><span><?php echo $sp_row[1]; ?></span><?php echo $sp_row[2]; ?><b><?php echo $sp_row[3]; ?><?php if ($sp_row[4]) { ?> <small><?php echo $sp_row[4]; ?></small><?php } ?></b><i><?php echo $sp_row[5]; ?></i></div><?php } ?>
                            </div>
                            <div class="sp-pt-panel__more">
                                <h4>주문 정보</h4>
                                <dl><div><dt>세트 수량</dt><dd class="is-num"><i>−</i>1<i>+</i></dd></div><div><dt>예비 수량</dt><dd class="is-num"><i>−</i>0<i>+</i></dd></div><div><dt>예상 납기</dt><dd class="is-soon">확정 시 안내</dd></div></dl>
                                <h4>예상 견적</h4>
                                <dl><div><dt>단가</dt><dd>85,574원</dd></div><div><dt>부품 합계</dt><dd>85,574원</dd></div><div><dt>운송료</dt><dd>0원</dd></div><div><dt>관리비</dt><dd>0원</dd></div></dl>
                                <p class="sp-pt-panel__total"><span>최종합계 <small>(VAT 별도)</small></span><b>85,574원</b></p>
                                <p class="sp-pt-panel__btn">견적요청</p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
            <p class="sp-pt-note">※ 화면의 부품과 금액은 예시입니다.</p>
        </div>
    </section>

    <section class="sp-mm-video sp-pt-video" aria-labelledby="sp-pt-video-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pt-video-title">영상으로 보는 주문 방법</h2>
            <div class="sp-mm-video__body">
                <?php // 영상 원본을 받으면 이 단추를 영상으로 바꾼다. 지금은 누르면 준비 중 안내가 뜬다(js/metalmask.js). ?>
                <button type="button" class="sp-mm-video__still" data-mm-video aria-label="Parts Eyes 사용 방법 영상 재생">
                    <img class="sp-mm-video__img" src="<?php echo $img; ?>/video-cover.webp" width="1880" height="1058" loading="lazy" alt="">
                    <img class="sp-mm-video__play" src="<?php echo $img; ?>/ico-play.svg" width="76" height="76" alt="">
                </button>
                <div class="sp-mm-video__side">
                    <ol>
                        <?php foreach ($sp_pt_video as $sp_i => $sp_row) { ?><li<?php echo $sp_i === 0 ? ' class="is-active"' : ''; ?>><i aria-hidden="true"><?php echo $sp_i + 1; ?></i><span><?php echo $sp_row; ?></span></li><?php } ?>
                    </ol>
                    <a class="sp-mm-btn sp-mm-btn--blue" href="<?php echo $sp_bom; ?>">주문하기</a>
                </div>
            </div>
        </div>
    </section>

    <section class="sp-pt-start" aria-labelledby="sp-pt-start-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-pt-start-title">빠르게 주문하세요</h2>
            <p class="sp-pt-start__sub">BOM 파일 / 전자부품 검색 - 원하는 형태로 간편하게 주문 가능</p>
            <div class="sp-pt-start__cards">
                <a class="sp-pt-start__card sp-pt-start__card--bom" href="<?php echo $sp_bom; ?>">
                    <span>BOM이 있다면</span><strong>BOM Analysis</strong><span>여러 부품을 한 번에 분석하기</span>
                    <?php echo $sp_pt_go; ?>
                    <div class="sp-pt-start__demo" aria-hidden="true">
                        <em>SamplePCB_BOM.xlsx</em>
                        <div class="sp-pt-start__parts"><?php foreach (array('xtal', 'cap', 'res', 'conn', 'ic', 'relay') as $sp_k) { ?><img src="<?php echo $img.'/part-'.$sp_k; ?>.webp" width="74" height="74" loading="lazy" alt=""><?php } ?></div>
                    </div>
                </a>
                <a class="sp-pt-start__card sp-pt-start__card--find" href="<?php echo $sp_search; ?>">
                    <span>부품 하나만 필요하다면</span><strong>Part Search</strong><span>품번이나 부품명으로 검색하기</span>
                    <?php echo $sp_pt_go; ?>
                    <div class="sp-pt-start__demo" aria-hidden="true">
                        <div class="sp-pt-start__query"><?php echo $sp_pt_lens; ?>USB4105-GF-A</div>
                        <div class="sp-pt-start__hit"><img src="<?php echo $img; ?>/part-conn.webp" width="56" height="56" loading="lazy" alt=""><span><b>USB4105-GF-A</b>GCT</span><b>1,105원</b></div>
                    </div>
                </a>
            </div>
        </div>
    </section>

    <section class="sp-mm-faq" aria-labelledby="sp-pt-faq-title">
        <div class="sp-inner">
            <div class="sp-mm-faq__head">
                <h2 class="sp-mm-h2" id="sp-pt-faq-title">FAQ</h2>
                <p class="sp-mm-sub">자주 묻는 질문</p>
            </div>
            <div class="sp-mm-faq__list">
                <?php $sp_i = 0; foreach ($sp_pt_faq as $sp_k => $sp_v) { ?>
                <details<?php echo $sp_i++ === 0 ? ' open' : ''; ?>>
                    <summary><?php echo $sp_k; ?></summary>
                    <p><?php echo $sp_v; ?></p>
                </details>
                <?php } ?>
            </div>
        </div>
    </section>
</div>
<?php
include_once(G5_THEME_PATH.'/tail.php');
