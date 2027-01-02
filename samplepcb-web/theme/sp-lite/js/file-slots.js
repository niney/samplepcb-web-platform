// 첨부 상자 — 끌어다 놓거나 고른 파일을 목록의 첨부 칸(li 안의 input[type=file])에 차례로 나눠 담는다.
// 쓰는 곳: 고객센터 글쓰기(bf_file[]) · 회원에게 메일 보내기(file1 · file2). 모양은 skin/board/customer/style.css 의 .sp-cs-upload.
// box 의 data-max = 파일 하나의 상한(바이트, 0 이면 없음), data-limit = 그것을 읽는 말.
function spFileSlots(box, restored) {
    var slots = Array.prototype.slice.call(box.querySelectorAll('li')), message = box.querySelector('.sp-cs-upload__msg'), drop = box.querySelector('.sp-cs-drop'), picker = drop.querySelector('input'), max = Number(box.dataset.max), depth = 0;
    if (restored) message.textContent = '첨부 파일은 다시 골라 주세요.';
    function size(bytes) { return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(bytes / 1024)) + 'KB'; }
    function add(files) {
        var large = [], left = [];
        Array.prototype.forEach.call(files, function (file) {
            if (max && file.size > max) { large.push(file.name); return; }
            var slot = slots.filter(function (item) { return item.hidden; })[0];
            if (!slot) { left.push(file.name); return; }
            var data = new DataTransfer();
            data.items.add(file);
            slot.querySelector('[type=file]').files = data.files;
            slot.querySelector('span').textContent = file.name;
            slot.querySelector('small').textContent = size(file.size);
            slot.hidden = false;
        });
        message.textContent = [
            large.length ? '하나에 ' + box.dataset.limit + '까지 올릴 수 있습니다: ' + large.join(', ') : '',
            left.length ? slots.length + '개까지 올릴 수 있어 넣지 못했습니다: ' + left.join(', ') : ''
        ].filter(Boolean).join(' / ');
        full();
    }
    function full() {
        picker.disabled = slots.every(function (item) { return !item.hidden; });
        drop.hidden = picker.disabled;
    }
    picker.addEventListener('change', function () { add(picker.files); picker.value = ''; });
    slots.forEach(function (slot) {
        slot.querySelector('button').addEventListener('click', function () {
            var remove = slot.querySelector('[type=checkbox]');
            if (remove) remove.checked = true; // 이미 올린 파일은 저장할 때 지워진다
            slot.querySelector('[type=file]').value = '';
            slot.hidden = true;
            message.textContent = '';
            full();
            picker.focus();
        });
    });
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(function (type) {
        box.addEventListener(type, function (event) {
            event.preventDefault();
            if (type === 'dragenter') depth++;
            if (type === 'dragleave') depth--;
            if (type === 'drop') { depth = 0; add(event.dataTransfer.files); }
            drop.classList.toggle('is-over', depth > 0);
        });
    });
    full();
}
