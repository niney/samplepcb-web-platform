<?php
// 메탈마스크 /metalmask — Figma 2914:172104(「GNB > 메탈마스크」), 2027-01-01.
// 가격은 자동견적(sp-node pricing/engine.ts calcMetalMask)과 같은 값이며 부가세 포함이다. 한쪽을 바꾸면 같이 바꿀 것.
// 「당일 발송 · 오후 1시」는 견적의 출고예정일 계산(pricing/metal-mask-eta.ts)과 같은 기준이다.
// 시안과 다르게 둔 것은 docs/FIGMA_PAGES.md 에 있다.
include_once __DIR__ . '/../../common.php';

$g5['title'] = '메탈마스크';
add_stylesheet('<link rel="stylesheet" href="'.G5_THEME_CSS_URL.'/metalmask.css?ver='.G5_CSS_VER.'">', 10);
add_javascript('<script src="'.G5_THEME_URL.'/js/sp-dialog.js?ver='.G5_JS_VER.'" defer></script>', 10);
add_javascript('<script src="'.G5_THEME_URL.'/js/metalmask.js?ver='.G5_JS_VER.'" defer></script>', 11);
include_once(G5_THEME_PATH.'/head.php');

$img = G5_THEME_URL.'/img/metalmask';

// 주문하기 = 상단 「PCB」 메뉴와 같은 주소(사용자 결정). 주소는 로컬·운영이 다르므로 메뉴 설정에서 읽는다.
$sp_mm_order = G5_URL.'/';
foreach (get_menu_db(0, true) as $sp_row) {
    if (!empty($sp_row) && in_array(trim($sp_row['me_name']), array('PCB 주문', 'PCB'), true)) {
        $sp_mm_order = $sp_row['me_link'];
        break;
    }
}
// 견적·제작 문의, 조립 문의 = 고객센터 Q&A 글쓰기(회원 전용) — 비회원은 로그인한 뒤 글쓰기로 돌아온다.
$sp_mm_ask = G5_BBS_URL.'/write.php?bo_table=qa';
if (!$is_member) $sp_mm_ask = G5_BBS_URL.'/login.php?url='.urlencode($sp_mm_ask);

$sp_mm_order = get_text($sp_mm_order);
$sp_mm_ask   = get_text($sp_mm_ask);
$sp_mm_mail  = '<a href="mailto:info@samplepcb.co.kr">info@samplepcb.co.kr</a>';

$sp_mm_stats = array(
    array('ico-price.svg',   '가격',      '80,000원~',   '프레임리스 기준, 부가세 포함', ''),
    array('ico-truck.svg',   '출고',      '당일 발송',   '오후 1시 이전 주문 시', '무료배송'),
    array('ico-size.svg',    '기준 크기', '300 × 400mm', '국내 제작 프레임리스', ''),
    array('ico-archive.svg', '보관',      '최대 3년',    '제작한 메탈마스크', ''),
);
$sp_mm_steps = array(
    array('Align',   '정렬',            '메탈마스크의 구멍이 PCB 패드 위에 오도록 맞춥니다.'),
    array('Print',   '솔더크림 도포',   '스퀴지로 솔더크림을 밀어 구멍을 채웁니다.'),
    array('Release', '메탈마스크 분리', '판을 들어 올리면 솔더크림이 패드 위에만 남습니다.'),
    array('Reflow',  '부품 실장과 납땜', '부품을 올리고 가열해 납땜합니다.'),
);
$sp_mm_types = array(
    array('name' => 'Frameless', 'ko' => '프레임리스', 'image' => 'frameless.webp', 'alt' => '프레임 없이 판만 있는 메탈마스크', 'price' => '80,000원', 'rows' => array(
        '구조' => '스테인리스 판 단독', '용도' => '수작업 인쇄, 시제품·소량', '크기' => '300 × 400mm', '취급' => '가볍고 보관 공간이 적음')),
    array('name' => 'Framed', 'ko' => '프레임형', 'image' => 'framed.webp', 'alt' => '알루미늄 프레임에 고정한 메탈마스크', 'price' => '100,000원~', 'rows' => array(
        '구조' => '알루미늄 프레임에 팽팽하게 고정', '용도' => 'SMT 작업 시 필수, 자동 프린터·반복 생산', '크기' => '320 × 320mm ~ 800 × 736mm', '취급' => '부피가 크지만 휘지 않음')),
);
$sp_mm_notes = array(
    array('ico-thickness.svg',  '0.12mm',    '두께',      '변경 시 추가 비용 없음', ''),
    array('ico-size-sm.svg',    '+5,000원',  '크기 변경', '프레임리스 기준', ''),
    array('ico-layers.svg',     '+10,000원', '양면 제작', 'Top·Bottom을 한 장에 제작', ''),
    array('ico-truck-sm.svg',   '당일',      '발송',      '오후 1시 이후 주문은 익일', '무료배송'),
    array('ico-archive-sm.svg', '최대 3년',  '보관',      '별도 요청이 없으면 이후 폐기', ''),
);
// 외곽 크기, 사용 영역, 가격
$sp_mm_frames = array(
    array('400x320', '280 × 190mm', '100,000원'),
    array('450x320', '320 × 190mm', '100,000원'),
    array('370x470', '250 × 350mm', '100,000원'),
    array('650x550', '430 × 340mm', '100,000원'),
    array('736x736', '590 × 420mm', '110,000원'),
    array('800x736', '660 × 420mm', '120,000원'),
    array('320x320', '190 × 190mm', '100,000원'),
);
$sp_mm_video = array(
    array('PCB 주문 메뉴 선택', '0:04'), array('거버 파일 업로드', '0:08'), array('METAL MASK 탭 선택', '0:13'),
    array('메탈마스크 사양 선택', '0:19'), array('가격 확인 및 주문', '0:43'), array('주문 요청사항', '0:46'),
    array('장바구니', '0:50'), array('주문서 작성·결제', '0:54'), array('주문 완료', '1:02'),
);
$sp_mm_checks = array(
    '단면·양면 여부'         => '한쪽 면만 필요한지, 양쪽 면 모두 필요한지 알려주세요.',
    '보드 외곽선과 배열 정보' => '여러 장을 배열(패널)해 제작하면 추가 비용이 발생합니다.',
    '두께와 개구부 요청사항' => '원하는 두께나 따로 조정할 개구부가 있으면 적어주세요.',
);
// 첫 답만 시안에 있고 나머지 셋은 새로 썼다(2027-01-01 사용자 확인).
$sp_mm_faq = array(
    'DXF 파일로도 주문할 수 있나요?' => '네. DXF 파일로 주실 경우에는 '.$sp_mm_mail.'로 파일을 전달해 주세요.',
    'PCB와 함께 주문하면 좋은가요?' => '네. 표면실장(SMD) 부품이 있는 PCB라면 함께 주문하시는 것이 편리합니다. 같은 Gerber 파일로 제작해 패드 위치가 맞고, PCB를 받은 뒤 바로 솔더크림을 바를 수 있습니다.',
    'SMT 장비 없이도 사용할 수 있나요?' => '네. PCB 위에 메탈마스크를 맞춰 올리고 솔더크림을 밀어 바른 뒤, 부품을 올려 열풍기나 리플로우 오븐으로 가열하면 됩니다. 수작업에는 프레임리스가 알맞습니다.',
    '제작한 메탈마스크는 얼마나 보관되나요?' => '최대 3년간 보관하며, 이후에는 별도 요청이 없으면 폐기합니다. 보관 연장이나 반출이 필요하면 기한 전에 문의해 주세요.',
);
$sp_mm_next = array(
    array('gerber', 'card-gerber-eyes.webp', 'Gerber Eyes 화면', 'Gerber Eyes 4.0', '', '주문 전에 Gerber 파일을 열어 보고 DFM 분석으로 오류를 확인합니다.', '파일 확인하기', $sp_mm_order),
    array('pcb',    'card-pcb.webp',         '부품을 올리기 전의 PCB', 'PCB', '제작', '시제품부터 소량·양산까지, 다양한 두께와 표면처리를 선택할 수 있습니다.', 'PCB 주문하기', $sp_mm_order),
    array('pcba',   'card-pcba.webp',        '부품을 실장한 PCB', 'PCBA', '조립', 'SMT·DIP·수삽 공정을 지원하고 단면·양면 실장에 대응합니다.', '조립 문의하기', $sp_mm_ask),
);

/** 움직임 멈춤 단추 — 그림마다 하나씩. 동작은 js/metalmask.js */
function sp_mm_pause_button($img, $class = '') {
    return '<button type="button" class="sp-mm-pause'.($class ? ' '.$class : '').'" data-mm-pause aria-label="움직임 멈추기">'
        .'<img class="sp-mm-pause__on" src="'.$img.'/ico-pause.svg" width="28" height="28" alt="">'
        .'<img class="sp-mm-pause__off" src="'.$img.'/ico-resume.svg" width="28" height="28" alt=""></button>';
}
?>
<div class="sp-mm">
    <section class="sp-mm-hero" aria-labelledby="sp-mm-title" data-mm-motion>
        <div class="sp-mm-hero__compare">
            <picture>
                <source media="(max-width: 767px)" srcset="<?php echo $img; ?>/hero-metal-s.webp">
                <img class="sp-mm-hero__metal" src="<?php echo $img; ?>/hero-metal.webp" width="2880" height="1290" alt="PCB 위에 놓인 메탈마스크">
            </picture>
            <picture class="sp-mm-hero__gerber">
                <source media="(max-width: 767px)" srcset="<?php echo $img; ?>/hero-gerber-s.webp">
                <img src="<?php echo $img; ?>/hero-gerber.webp" width="2880" height="1290" alt="같은 자리에 겹친 Gerber 도면">
            </picture>
            <span class="sp-mm-hero__line" aria-hidden="true"></span>
            <div class="sp-mm-hero__tags">
                <span class="sp-mm-hero__tag sp-mm-hero__tag--gerber">Gerber</span>
                <span class="sp-mm-hero__tag sp-mm-hero__tag--metal">Metal Mask</span>
                <?php echo sp_mm_pause_button($img); ?>
            </div>
        </div>
        <div class="sp-inner sp-mm-hero__inner">
            <ol class="sp-mm-crumb" aria-label="현재 위치">
                <li><a href="<?php echo G5_URL; ?>/">Home</a></li>
                <li aria-hidden="true"><img src="<?php echo G5_THEME_URL; ?>/img/about/ico-chevron.svg" width="4" height="8" alt=""></li>
                <li aria-current="page">Metal mask</li>
            </ol>
            <div class="sp-mm-hero__text">
                <h1 id="sp-mm-title">Metal Mask<b>Laser-Cut Stencil</b></h1>
                <p>Gerber 파일을 올리고 바로 주문하세요.<br>정밀한 레이저 가공으로 당일 발송합니다.</p>
                <div class="sp-mm-hero__buttons">
                    <a class="sp-mm-btn sp-mm-btn--indigo" href="<?php echo $sp_mm_order; ?>">주문하기</a>
                    <a class="sp-mm-btn sp-mm-btn--white" href="#metalmask-spec">제작 사양 보기</a>
                </div>
            </div>
        </div>
    </section>

    <div class="sp-inner">
        <dl class="sp-mm-stats">
            <?php foreach ($sp_mm_stats as $sp_row) { ?>
            <div class="sp-mm-stats__item">
                <img class="sp-mm-stats__ico" src="<?php echo $img.'/'.$sp_row[0]; ?>" width="26" height="26" alt="">
                <dt><?php echo $sp_row[1]; ?></dt>
                <dd class="sp-mm-stats__value"><?php echo $sp_row[2]; ?><?php if ($sp_row[4]) { ?><span class="sp-mm-chip"><?php echo $sp_row[4]; ?></span><?php } ?></dd>
                <dd><?php echo $sp_row[3]; ?></dd>
            </div>
            <?php } ?>
        </dl>
    </div>

    <section class="sp-mm-process" aria-labelledby="sp-mm-process-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-mm-process-title">Metal Mask Printing Process</h2>
            <p class="sp-mm-sub">솔더크림이 패드에만 남는 과정</p>
            <div class="sp-mm-process__body" data-mm-process>
                <div class="sp-mm-process__view">
                    <img src="<?php echo $img; ?>/process-base.webp" width="900" height="576" loading="lazy" alt="스퀴지로 솔더크림을 밀어 메탈마스크의 구멍을 채우는 모습">
                    <?php for ($sp_i = 1; $sp_i <= 4; $sp_i++) { ?><span class="sp-mm-process__frames sp-mm-process__frames--<?php echo $sp_i; ?>" aria-hidden="true"></span><?php } ?>
                    <?php echo sp_mm_pause_button($img); ?>
                </div>
                <ol class="sp-mm-process__steps">
                    <?php foreach ($sp_mm_steps as $sp_i => $sp_row) { ?>
                    <li><button type="button" class="<?php echo $sp_i === 1 ? 'is-active' : ''; ?>" aria-pressed="<?php echo $sp_i === 1 ? 'true' : 'false'; ?>">
                        <span class="sp-mm-process__no"><?php echo sprintf('%02d', $sp_i + 1); ?></span>
                        <span class="sp-mm-process__name"><b><?php echo $sp_row[0]; ?></b> <?php echo $sp_row[1]; ?></span>
                        <span class="sp-mm-process__desc"><?php echo $sp_row[2]; ?></span>
                    </button></li>
                    <?php } ?>
                </ol>
            </div>
        </div>
    </section>

    <section class="sp-mm-spec" id="metalmask-spec" aria-labelledby="sp-mm-spec-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-mm-spec-title">Specifications</h2>
            <p class="sp-mm-sub">제작 사양</p>

            <div class="sp-mm-types">
                <?php foreach ($sp_mm_types as $sp_row) { ?>
                <article class="sp-mm-type">
                    <img src="<?php echo $img.'/'.$sp_row['image']; ?>" width="1152" height="678" loading="lazy" alt="<?php echo $sp_row['alt']; ?>">
                    <h3><?php echo $sp_row['name']; ?> <small><?php echo $sp_row['ko']; ?></small></h3>
                    <dl>
                        <?php foreach ($sp_row['rows'] as $sp_k => $sp_v) { ?><div><dt><?php echo $sp_k; ?></dt><dd><?php echo $sp_v; ?></dd></div><?php } ?>
                    </dl>
                    <div class="sp-mm-type__foot">
                        <strong><?php echo $sp_row['price']; ?></strong>
                        <a class="sp-mm-btn sp-mm-btn--indigo" href="<?php echo $sp_mm_order; ?>" aria-label="<?php echo $sp_row['ko']; ?> 주문하기">주문하기</a>
                    </div>
                </article>
                <?php } ?>
            </div>

            <h3 class="sp-mm-h3">주문 시 안내 사항</h3>
            <ul class="sp-mm-notes">
                <?php foreach ($sp_mm_notes as $sp_row) { ?>
                <li>
                    <p class="sp-mm-notes__value"><img src="<?php echo $img.'/'.$sp_row[0]; ?>" width="22" height="22" alt=""><b><?php echo $sp_row[1]; ?></b><?php if ($sp_row[4]) { ?><span class="sp-mm-chip"><?php echo $sp_row[4]; ?></span><?php } ?></p>
                    <p class="sp-mm-notes__name"><?php echo $sp_row[2]; ?> :</p>
                    <p><?php echo $sp_row[3]; ?></p>
                </li>
                <?php } ?>
            </ul>
            <p class="sp-mm-foot">- Gerber 파일 1개 기준, 부가세 포함. 여러 모델이 담긴 파일은 확인 후 안내드립니다.<br>- 주말·공휴일 주문은 다음 영업일에 발송합니다.</p>

            <h3 class="sp-mm-h3" id="sp-mm-frames-title">프레임형 크기와 사용 가능 영역</h3>
            <div class="sp-mm-frames" role="region" aria-labelledby="sp-mm-frames-title" tabindex="0">
                <table>
                    <thead>
                        <tr>
                            <td class="sp-mm-frames__legend"><span>프레임</span><span class="is-area">사용 영역</span></td>
                            <?php foreach ($sp_mm_frames as $sp_row) { ?><td><img src="<?php echo $img.'/frame-'.$sp_row[0]; ?>.svg" width="112" height="103" alt=""></td><?php } ?>
                        </tr>
                        <tr><th scope="row">외곽 크기</th><?php foreach ($sp_mm_frames as $sp_row) { ?><th scope="col"><?php echo str_replace('x', ' × ', $sp_row[0]); ?>mm</th><?php } ?></tr>
                    </thead>
                    <tbody>
                        <tr class="is-area"><th scope="row">사용 영역</th><?php foreach ($sp_mm_frames as $sp_row) { ?><td><?php echo $sp_row[1]; ?></td><?php } ?></tr>
                        <tr><th scope="row">가격</th><?php foreach ($sp_mm_frames as $sp_row) { ?><td><?php echo $sp_row[2]; ?></td><?php } ?></tr>
                    </tbody>
                </table>
            </div>
            <p class="sp-mm-foot">- 보드나 패널이 사용 영역 안에 들어가는지, 사용하는 프린터에 맞는 프레임 크기인지 확인해 주세요.<br>- 두께 0.12mm, 부가세 포함 가격입니다.</p>
        </div>
    </section>

    <section class="sp-mm-video" aria-labelledby="sp-mm-video-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-mm-video-title">영상으로 보는 주문 방법</h2>
            <div class="sp-mm-video__body">
                <?php // 영상 원본을 받으면 이 단추를 영상으로 바꾼다. 지금은 누르면 준비 중 안내가 뜬다(js/metalmask.js). ?>
                <button type="button" class="sp-mm-video__still" data-mm-video aria-label="메탈마스크 주문 방법 영상 재생">
                    <img class="sp-mm-video__img" src="<?php echo $img; ?>/video-still.webp" width="1880" height="1058" loading="lazy" alt="">
                    <img class="sp-mm-video__play" src="<?php echo $img; ?>/ico-play.svg" width="76" height="76" alt="">
                </button>
                <div class="sp-mm-video__side">
                    <ol>
                        <?php foreach ($sp_mm_video as $sp_i => $sp_row) { ?><li<?php echo $sp_i === 0 ? ' class="is-active"' : ''; ?>><i aria-hidden="true"><?php echo $sp_i + 1; ?></i><span><?php echo $sp_row[0]; ?></span><time><?php echo $sp_row[1]; ?></time></li><?php } ?>
                    </ol>
                    <a class="sp-mm-btn sp-mm-btn--blue" href="<?php echo $sp_mm_order; ?>">주문하기</a>
                </div>
            </div>
        </div>
    </section>

    <section class="sp-mm-check" aria-labelledby="sp-mm-check-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-mm-check-title">주문 문의 시 확인 하세요</h2>
            <div class="sp-mm-check__body">
                <div class="sp-mm-check__cards">
                    <div class="sp-mm-check__card">
                        <h3>Gerber 파일 구성</h3>
                        <p>Gerber 파일 내 솔더페이스트(Paste) 레이어가 없어도 제작할 수 있습니다.</p>
                    </div>
                    <div class="sp-mm-check__card sp-mm-check__card--list">
                        <h3>메탈마스크 구성 확인</h3>
                        <ul>
                            <?php foreach ($sp_mm_checks as $sp_k => $sp_v) { ?><li><b><?php echo $sp_k; ?></b><?php echo $sp_v; ?></li><?php } ?>
                        </ul>
                    </div>
                    <div class="sp-mm-check__card">
                        <h3>DXF 파일 형식으로 보내실 경우</h3>
                        <p><?php echo $sp_mm_mail; ?>로 파일을 전달해 주세요.</p>
                    </div>
                </div>
                <div class="sp-mm-layers" data-mm-motion>
                    <div class="sp-mm-layers__stack" role="img" aria-label="위에서부터 Top Paste, 보드 외곽선, Bottom Paste 순으로 겹친 레이어">
                        <img class="sp-mm-layers__plate sp-mm-layers__plate--bottom" src="<?php echo $img; ?>/layer-bottom.svg" width="426" height="214" loading="lazy" alt="">
                        <img class="sp-mm-layers__plate sp-mm-layers__plate--board" src="<?php echo $img; ?>/layer-board.svg" width="426" height="214" loading="lazy" alt="">
                        <img class="sp-mm-layers__plate sp-mm-layers__plate--top" src="<?php echo $img; ?>/layer-top.svg" width="426" height="214" loading="lazy" alt="">
                        <span class="sp-mm-layers__label sp-mm-layers__label--top">Top Paste</span>
                        <span class="sp-mm-layers__label sp-mm-layers__label--board">보드 외곽선</span>
                        <span class="sp-mm-layers__label sp-mm-layers__label--bottom">Bottom Paste</span>
                    </div>
                    <?php echo sp_mm_pause_button($img); ?>
                </div>
            </div>
        </div>
    </section>

    <section class="sp-mm-faq" aria-labelledby="sp-mm-faq-title">
        <div class="sp-inner">
            <div class="sp-mm-faq__head">
                <h2 class="sp-mm-h2" id="sp-mm-faq-title">FAQ</h2>
                <p class="sp-mm-sub">자주 묻는 질문</p>
                <a class="sp-mm-btn sp-mm-btn--blue" href="<?php echo $sp_mm_ask; ?>">견적·제작 문의</a>
            </div>
            <div class="sp-mm-faq__list">
                <?php $sp_i = 0; foreach ($sp_mm_faq as $sp_k => $sp_v) { ?>
                <details<?php echo $sp_i++ === 0 ? ' open' : ''; ?>>
                    <summary><?php echo $sp_k; ?></summary>
                    <p><?php echo $sp_v; ?></p>
                </details>
                <?php } ?>
            </div>
        </div>
    </section>

    <section class="sp-mm-next" aria-labelledby="sp-mm-next-title">
        <div class="sp-inner">
            <h2 class="sp-mm-h2" id="sp-mm-next-title">From PCB to Assembly</h2>
            <p class="sp-mm-next__sub">PCB 제작부터 조립까지 이어집니다</p>
            <div class="sp-mm-next__cards">
                <?php foreach ($sp_mm_next as $sp_row) { ?>
                <article class="sp-mm-next__card sp-mm-next__card--<?php echo $sp_row[0]; ?>">
                    <div class="sp-mm-next__img"><img src="<?php echo $img.'/'.$sp_row[1]; ?>" loading="lazy" alt="<?php echo $sp_row[2]; ?>"></div>
                    <h3><?php echo $sp_row[3]; ?><?php if ($sp_row[4]) { ?> <small><?php echo $sp_row[4]; ?></small><?php } ?></h3>
                    <p><?php echo $sp_row[5]; ?></p>
                    <a href="<?php echo $sp_row[7]; ?>"><?php echo $sp_row[6]; ?></a>
                </article>
                <?php } ?>
            </div>
        </div>
    </section>
</div>
<?php
include_once(G5_THEME_PATH.'/tail.php');
