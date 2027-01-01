/* PCBA /pcba — 눌러서 바뀌는 것: 보드의 점 · 부품 맡기기 탭 · 견적 예시 · 조립비 계산 · 리포트 넘기기 · 주문 단계.
   히어로와 BOM 대조의 멈춤 단추는 js/metalmask.js 가 맡는다. */
(function () {
    'use strict';
    var root = document.querySelector('.sp-pa');
    if (!root) return;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

    function all(el, selector) { return Array.prototype.slice.call(el.querySelectorAll(selector)); }
    function won(value) { return value.toLocaleString('ko-KR') + '원'; }
    function press(buttons, index) {
        buttons.forEach(function (button, i) { button.setAttribute('aria-pressed', i === index ? 'true' : 'false'); });
    }
    function only(items, index) { items.forEach(function (item, i) { item.hidden = i !== index; }); }

    // 화면에 보이는 동안만 일정한 간격으로 부른다. hold() 로 잠깐 세우고 stop() 으로 아주 끈다.
    function autoplay(el, ms, next) {
        var timer = 0, visible = false, held = false, stopped = false;
        function sync() {
            var run = visible && !held && !stopped && !reduced.matches;
            if (run && !timer) timer = window.setInterval(next, ms);
            if (!run && timer) { window.clearInterval(timer); timer = 0; }
        }
        if ('IntersectionObserver' in window) {
            new IntersectionObserver(function (entries) { visible = entries[entries.length - 1].isIntersecting; sync(); }, { threshold: 0.3 }).observe(el);
        }
        if (reduced.addEventListener) reduced.addEventListener('change', sync);
        return {
            hold: function (value) { held = value; sync(); },
            stop: function (value) { stopped = value !== false; sync(); },
            restart: function () { if (timer) { window.clearInterval(timer); timer = 0; } sync(); }
        };
    }

    // ── 보드의 점: 누른 부품과 설명을 선으로 잇는다 ──
    (function () {
        var box = root.querySelector('[data-pa-spots]');
        if (!box) return;
        var buttons = all(box, 'button'), cards = all(box, '.sp-pa-spots__card'), line = box.querySelector('line'), index = 0;
        function draw() {
            var base = box.getBoundingClientRect(), from = buttons[index].getBoundingClientRect(), to = cards[index].getBoundingClientRect();
            line.setAttribute('x1', from.left + from.width / 2 - base.left);
            line.setAttribute('y1', from.top + from.height / 2 - base.top);
            line.setAttribute('x2', to.left - base.left);
            line.setAttribute('y2', to.top + to.height / 2 - base.top);
        }
        buttons.forEach(function (button, i) {
            button.addEventListener('click', function () { index = i; press(buttons, i); only(cards, i); draw(); });
        });
        if ('ResizeObserver' in window) new ResizeObserver(draw).observe(box);
        else window.addEventListener('resize', draw);
        draw();
    })();

    // ── 도급 · 사급 · 혼합 ──
    (function () {
        var box = root.querySelector('[data-pa-tabs]');
        if (!box) return;
        var buttons = all(box, '.sp-pa-tabs button');
        var groups = [all(box, '.sp-pa-way__text [data-pa-panel]'), all(box, '.sp-pa-way__who [data-pa-panel]')];
        buttons.forEach(function (button, i) {
            button.addEventListener('click', function () {
                press(buttons, i);
                groups.forEach(function (items) { only(items, i); });
            });
        });
    })();

    // ── 견적 예시: 한 줄씩 저절로 펼치고, 손을 대면 그때부터 고른 대로 둔다 ──
    (function () {
        var box = root.querySelector('[data-pa-quote]');
        if (!box) return;
        var rows = all(box, '[data-row]'), lines = all(box, '[data-line]'), total = box.querySelector('[data-total]');
        var turn = ['pcb', 'part', 'smt'], at = 0;

        function open(key) {
            rows.forEach(function (row) { row.classList.toggle('is-open', row.dataset.row === key); });
            lines.forEach(function (row) { row.classList.toggle('is-active', row.dataset.line === key); });
        }
        function sum() {
            var value = 0, more = false;
            rows.forEach(function (row) {
                if (row.hasAttribute('data-option') && !row.classList.contains('is-added')) return;
                value += Number(row.dataset.won);
                if (row.dataset.won === '0') more = true;
            });
            total.textContent = won(value) + (more ? '~' : '');
        }
        var player = autoplay(box, 2800, function () { at = (at + 1) % turn.length; open(turn[at]); });
        box.addEventListener('mouseenter', function () { player.hold(true); });
        box.addEventListener('mouseleave', function () { player.hold(false); });
        box.addEventListener('focusin', function () { player.stop(); });
        rows.forEach(function (row) {
            var key = row.dataset.row, button = row.querySelector('button'), name = row.querySelector('b').textContent;
            row.querySelector('.sp-pa-row__head').addEventListener('click', function (event) {
                player.stop();
                if (row.hasAttribute('data-option')) {
                    // 더하는 항목은 단추로만 넣고 뺀다. 이미 넣은 줄은 눌러서 펼칠 수 있다.
                    if (event.target === button) {
                        var added = row.classList.toggle('is-added');
                        button.textContent = added ? '빼기' : '추가';
                        button.setAttribute('aria-label', name + (added ? ' 빼기' : ' 추가'));
                        lines.forEach(function (item) { if (item.dataset.line === key) item.hidden = !added; });
                        sum();
                        open(added ? key : 'pcb');
                        return;
                    }
                    if (!row.classList.contains('is-added')) return;
                }
                open(row.classList.contains('is-open') ? '' : key);
            });
        });
    })();

    // ── 조립비 계산: 단가는 아래 단가표(data-price)에서 읽는다 ──
    (function () {
        var box = root.querySelector('[data-pa-calc]');
        if (!box) return;
        var DIP_WON = 150;
        var rows = all(box, '[data-price]'), range = box.querySelector('#sp-pa-tier'), sets = box.querySelector('#sp-pa-sets'), dip = box.querySelector('#sp-pa-dip');
        var options = all(box, '.sp-pa-opts input'), parts = box.querySelector('[data-parts]');
        function text(name, value) { box.querySelector('[data-' + name + ']').textContent = value; }
        function number(input) {
            var value = Math.floor(Number(input.value)) || 0;
            return Math.min(Number(input.max), Math.max(Number(input.min), value));
        }

        // 보드 그림: 규모가 커질수록 작은 부품을 더 얹는다(값과 상관없는 그림). 가운데 IC 자리는 비운다.
        var COUNTS = [0, 10, 22, 30, 44, 54, 72, 90, 106, 122, 136];
        (function () {
            // 18 × 19 칸에 하나씩 놓고 순서를 섞는다. 늘 같은 그림이 나오도록 난수 대신 정해진 식을 쓴다.
            var cells = [], seed = 7;
            function random() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
            for (var x = 20; x < 314; x += 18) for (var y = 20; y < 222; y += 19) {
                if (x > 112 && x < 200 && y > 56 && y < 146) continue;
                if ((x < 34 || x > 298) && (y < 34 || y > 204)) continue;
                cells.push([x + Math.round(random() * 8), y + Math.round(random() * 9), random()]);
            }
            cells.sort(function (one, other) { return one[2] - other[2]; });
            var html = cells.map(function (cell, i) {
                return '<g transform="translate(' + cell[0] + ' ' + cell[1] + ')' + (i % 4 ? '' : ' rotate(90 3.5 1.8)') + '"><path fill="#e9dfc8" d="M0 0h7v3.6H0z"/><path fill="' + (i % 3 ? '#26262b' : '#c48b55') + '" d="M1.8 0h3.4v3.6H1.8z"/></g>';
            }).join('');
            parts.innerHTML = html;
        })();

        function draw() {
            var tier = Number(range.value), side = Number(box.querySelector('[name=sp_pa_side]:checked').value);
            var price = rows[tier].dataset.price.split(',').map(Number), setup = price[side * 2], unit = price[side * 2 + 1];
            var count = number(sets), make = unit * count, solder = DIP_WON * number(dip);
            var picked = options.filter(function (input) { return input.checked; });
            var extra = picked.reduce(function (value, input) { return value + Number(input.value); }, 0);
            var ask = '별도 협의';

            rows.forEach(function (row, i) { row.classList.toggle('is-active', i === tier); });
            range.style.setProperty('--at', tier / (rows.length - 1) * 100 + '%');
            var name = rows[tier].children[0].textContent + ', ' + rows[tier].children[1].textContent;
            text('tier', name);
            range.setAttribute('aria-valuetext', name);
            all(parts, 'g').forEach(function (part, i) { part.style.display = i < COUNTS[tier] ? '' : 'none'; });

            text('setup', setup ? won(setup) : ask);
            text('unit', setup ? won(unit) + ' × ' + count.toLocaleString('ko-KR') + '세트' : count.toLocaleString('ko-KR') + '세트');
            text('make', setup ? won(make) : ask);
            text('dip', won(solder));
            text('picked', picked.length ? picked.map(function (input) { return input.dataset.name; }).join(', ') : '선택 없음');
            text('extra', !picked.length ? '0원' : extra ? won(extra) + '~' : '확인 후 안내');
            text('sum', setup ? won(setup + make + solder + extra) + (picked.length ? '~' : '') : ask);
        }
        box.addEventListener('input', draw);
        box.addEventListener('change', function (event) {
            if (event.target.type === 'number') event.target.value = number(event.target);
            draw();
        });
        all(box, '[data-step]').forEach(function (button) {
            button.addEventListener('click', function () {
                var input = button.parentNode.querySelector('input');
                input.value = number(input) + Number(button.dataset.step);
                input.value = number(input);
                draw();
            });
        });
        draw();
    })();

    // ── SMT Report 넘기기 ──
    (function () {
        var box = root.querySelector('[data-pa-report]');
        if (!box) return;
        var sheets = all(box, '[data-at]'), pages = all(box, '[data-page]'), at = 0;
        var pause = box.querySelector('[data-mm-pause]'), dialog = box.querySelector('dialog'), stack = box.querySelector('.sp-pa-report__stack');
        function show(next) {
            at = (next + pages.length) % pages.length;
            sheets.forEach(function (sheet, i) { sheet.dataset.at = (i - at + sheets.length) % sheets.length; });
            only(pages, at);
            box.querySelector('[data-name]:not([data-page])').textContent = pages[at].dataset.name;
            box.querySelector('[data-no]').textContent = at + 1;
        }
        var player = autoplay(box, 3500, function () { show(at + 1); });
        pause.addEventListener('click', function () {
            var paused = box.classList.toggle('is-paused');
            pause.setAttribute('aria-label', paused ? '자동으로 다시 넘기기' : '자동으로 넘기기 멈추기');
            player.stop(paused);
        });
        all(box, '[data-move]').forEach(function (button) {
            button.addEventListener('click', function () { show(at + Number(button.dataset.move)); player.restart(); });
        });
        stack.addEventListener('click', function () {
            if (!dialog.showModal) return;
            var image = dialog.querySelector('img');
            image.src = sheets[at].querySelector('img').src;
            image.alt = 'SMT Report 예시, ' + pages[at].dataset.name;
            player.hold(true);
            dialog.showModal();
            dialog.scrollTop = 0;
        });
        dialog.addEventListener('close', function () { player.hold(false); });
        dialog.addEventListener('click', function (event) { if (event.target === dialog) dialog.close(); });
    })();

    // ── 주문 단계: 누른 칸을 크게 ──
    (function () {
        var box = root.querySelector('[data-pa-steps]');
        if (!box) return;
        var items = all(box, 'li'), buttons = all(box, 'button');
        buttons.forEach(function (button, i) {
            button.addEventListener('click', function () {
                press(buttons, i);
                items.forEach(function (item, k) { item.classList.toggle('is-active', k === i); });
            });
        });
    })();
})();
