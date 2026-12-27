<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

/*
 * 로그인하고 돌아갈 주소($urlencode) — G5_DOMAIN 을 채우면(config.php, docs/UPSTREAM_SYNC.md §3) 코어(common.php 「URL ENCODING」)가 이 값을
 * 도메인까지 붙여 다시 만들면서 인코딩을 풀어 놓는다. 그러면 로그인 링크(login.php?url=…)에서 물음표 뒤 두 번째 값부터 잘려, 로그인한 뒤
 * 보던 화면이 아니라 첫 값만 남은 화면으로 돌아온다. G5_DOMAIN 이 비어 있을 때와 같은 값으로 되돌린다.
 */
if (G5_DOMAIN && !isset($_REQUEST['url'])) {
    $urlencode = urlencode($_SERVER['REQUEST_URI']);
}
