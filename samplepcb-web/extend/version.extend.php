<?php
if (!defined('_GNUBOARD_')) exit; // 개별 페이지 접근 불가

// 자바스크립트와 CSS 파일을 새로 다운로드 하도록 파일의 끝에 년월일 지정
// 예) https://도메인/css/default.css?ver=220620
// 예) https://도메인/js/common.js?ver=220620
// [samplepcb] 원본은 5.6.36 에서 이 파일을 없애고 수정 시간으로 버전을 붙인다. 우리 테마 · spcb/pages 가 두 값을 쓰므로 남긴다.
// add_stylesheet · add_javascript 로 싣는 css · js 는 코어가 ?ver= 를 파일 수정 시간으로 바꾸므로, 이 값은 직접 출력하는 링크에만 듣는다.
define('G5_CSS_VER', '27010103');
define('G5_JS_VER',  '27010102');
