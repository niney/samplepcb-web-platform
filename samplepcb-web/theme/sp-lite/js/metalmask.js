/* 메탈마스크 /metalmask — 움직이는 그림 셋(히어로 비교선 · 인쇄 과정 · 레이어)과 영상 안내.
   비교선과 레이어는 css 애니메이션이고, 여기서는 멈춤 단추와 「화면에 보일 때만 돌기」를 맡는다. */
(function () {
    'use strict';
    var root = document.querySelector('.sp-mm');
    if (!root) return;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

    // 화면에 들어오고 나갈 때 알려 준다. 지원하지 않는 브라우저에서는 늘 보이는 것으로 친다.
    function watch(el, margin, onChange) {
        if (!('IntersectionObserver' in window)) { onChange(true); return; }
        new IntersectionObserver(function (entries) {
            onChange(entries[entries.length - 1].isIntersecting);
        }, { rootMargin: margin }).observe(el);
    }
    function bindPause(el, onChange) {
        var button = el.querySelector('[data-mm-pause]');
        if (!button) return;
        button.addEventListener('click', function () {
            var paused = el.classList.toggle('is-paused');
            button.setAttribute('aria-label', paused ? '다시 움직이기' : '움직임 멈추기');
            if (onChange) onChange(paused);
        });
    }

    Array.prototype.forEach.call(root.querySelectorAll('[data-mm-motion]'), function (el) {
        bindPause(el);
        watch(el, '0px', function (visible) { el.classList.toggle('is-away', !visible); });
    });

    // ── 인쇄 과정: 단계마다 18장을 83ms 간격으로 넘기고, 2.875초가 되면 다음 단계로 ──
    (function () {
        var box = root.querySelector('[data-mm-process]');
        if (!box) return;
        var FRAMES = 18, FRAME_MS = 83, STEP_MS = 2875;
        var sheets = box.querySelectorAll('.sp-mm-process__frames');
        var buttons = box.querySelectorAll('.sp-mm-process__steps button');
        var step = 0, elapsed = 0, last = 0, timer = 0, visible = false, paused = false;

        function draw() {
            var frame = Math.min(FRAMES - 1, Math.floor(elapsed / FRAME_MS));
            sheets[step].style.backgroundPosition = (frame % 5) * 25 + '% ' + Math.floor(frame / 5) * (100 / 3) + '%';
        }
        function show(next, atEnd) {
            step = next;
            elapsed = atEnd ? STEP_MS - 1 : 0;
            for (var i = 0; i < sheets.length; i++) {
                sheets[i].classList.toggle('is-active', i === step);
                buttons[i].classList.toggle('is-active', i === step);
                buttons[i].setAttribute('aria-pressed', i === step ? 'true' : 'false');
            }
            draw();
        }
        function tick() {
            var now = performance.now();
            elapsed += Math.min(now - last, 250); // 탭을 오래 떠났다 와도 건너뛰지 않는다
            last = now;
            if (elapsed >= STEP_MS) show((step + 1) % sheets.length);
            else draw();
        }
        function sync() {
            var run = visible && !paused && !reduced.matches;
            if (run && !timer) { last = performance.now(); timer = window.setInterval(tick, FRAME_MS); }
            if (!run && timer) { window.clearInterval(timer); timer = 0; }
        }
        Array.prototype.forEach.call(buttons, function (button, i) {
            button.addEventListener('click', function () {
                box.classList.add('is-ready');
                show(i, paused || reduced.matches); // 멈춘 상태에서 고르면 그 단계가 끝난 모습을 보여 준다
            });
        });
        bindPause(box, function (value) { paused = value; sync(); });
        // 연속 그림(장당 300KB 안팎)은 가까이 왔을 때만 받고, 다 받은 뒤에 넘기기 시작한다.
        watch(box, '400px', function (near) {
            if (!near || box.classList.contains('is-ready') || reduced.matches) return;
            box.classList.add('is-ready');
            var left = sheets.length;
            Array.prototype.forEach.call(sheets, function (sheet) {
                var image = new Image();
                image.onload = image.onerror = function () {
                    if (--left > 0) return;
                    show(0);
                    watch(box, '0px', function (value) { visible = value; sync(); });
                };
                image.src = getComputedStyle(sheet).backgroundImage.replace(/^url\(["']?|["']?\)$/g, '');
            });
        });
        if (reduced.addEventListener) reduced.addEventListener('change', sync);
    })();

    // ── 주문 방법 영상: 원본을 받기 전까지는 준비 중 안내 ──
    var video = root.querySelector('[data-mm-video]');
    if (video) video.addEventListener('click', function () {
        if (window.spDialog) window.spDialog.alert('영상 준비 중입니다.');
        else window.alert('영상 준비 중입니다.');
    });
})();
