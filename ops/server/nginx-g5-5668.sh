#!/usr/bin/env bash
#
# 그누보드 5.6.68 — 운영 nginx 세 사이트에 필요한 줄을 더한다(docs/UPSTREAM_SYNC.md §3 · §9).
#   · SP_G5_DOMAIN: 사이트마다 제 주소를 PHP 에 넘긴다 — 없으면 비밀번호 찾기 · 인증 메일이 나가지 않는다
#   · tests · docs · migrations · tools 폴더 막기 — 그누보드 원본이 함께 주는 폴더다(원본은 Apache 만 막는다)
#   · data/ 에 nosniff — 올린 파일을 브라우저가 다른 종류로 추측해 실행하지 않게
#
# 서버에서 sudo 로 실행한다. 코드(git pull)보다 먼저. 여러 번 돌려도 같다.
#   고치기 전 파일은 /etc/nginx/backup-g5-5668-<시각>/ 에 남기고, nginx -t 가 실패하면 되돌린 뒤 멈춘다(그동안 사이트는 그대로다).
#
set -euo pipefail

SITES="${SITES:-/etc/nginx/sites-enabled}"
[ "$(id -u)" = 0 ] || [ -n "${DRY:-}" ] || { echo "sudo 로 실행하세요" >&2; exit 1; }
BAK="${BAK:-/etc/nginx/backup-g5-5668-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$BAK"

SITES="$SITES" BAK="$BAK" python3 - <<'PY'
import os, shutil, sys
sites, bak = os.environ['SITES'], os.environ['BAK']
targets = {
    'new-samplepcb': 'https://new.samplepcb.co.kr',
    'centrafab-main': '$centrafab_main_g5_domain',   # 주소가 둘이라 아는 것만 넘긴다
    'centrafab': 'https://dev.centrafab.co.kr',
}
MAP = ('# 그누보드 메일에 적을 이 사이트의 주소(config.php G5_DOMAIN) — 아는 주소만 넘긴다. 모르는 Host 는 빈 값이라 메일이 나가지 않는다.\n'
       'map $host $centrafab_main_g5_domain {\n    default             "";\n'
       '    centrafab.co.kr     https://centrafab.co.kr;\n    www.centrafab.co.kr https://www.centrafab.co.kr;\n}\n\n')
DENY = ('    # 그누보드 원본이 함께 주는 개발 · 운영자용 폴더 — 웹에서 열 일이 없다(원본은 Apache .htaccess 로만 막는다).\n'
        '    location ^~ /tests/      { deny all; }\n    location ^~ /docs/       { deny all; }\n'
        '    location ^~ /migrations/ { deny all; }\n    location ^~ /tools/      { deny all; }\n')
NOSNIFF = '        add_header X-Content-Type-Options nosniff always;   # 올린 파일을 브라우저가 다른 종류로 추측해 실행하지 않게(그누보드 5.6.61 안내)\n'

def after(text, line, more, count, name):
    if text.count(line) != count:
        sys.exit(f'{name}: 「{line.strip()}」 이 {text.count(line)}곳입니다(기대 {count}) — 아무것도 고치지 않았습니다')
    return text.replace(line, line + more)

out = {}
for name, domain in targets.items():
    path = os.path.realpath(os.path.join(sites, name))
    with open(path, encoding='utf-8', newline='') as f:
        text = f.read()
    if 'SP_G5_DOMAIN' in text:
        print(f'  {name}: 이미 되어 있음'); continue
    if '\r\n' in text:
        sys.exit(f'{name}: 줄 끝이 CRLF 입니다 — 아무것도 고치지 않았습니다')
    if name == 'centrafab-main':
        head = 'upstream centrafab_main_php {\n'
        if text.count(head) != 1: sys.exit(f'{name}: upstream 자리를 찾지 못했습니다')
        text = text.replace(head, MAP + head)
    text = after(text, '        location ~  ^/data/session/                    { deny all; }\n', NOSNIFF, 1, name)
    text = after(text, '    location ^~ /plugin/okname/key/ { deny all; }\n', DENY, 1, name)
    for pad in ('            ', '        '):   # /spcb/ 안의 PHP · 일반 PHP
        line = f'\n{pad}fastcgi_param HTTP_AUTHORIZATION $http_authorization;\n'
        text = after(text, line, f'{pad}fastcgi_param SP_G5_DOMAIN {domain};\n', 1, name)
    out[path] = (name, text)
for path, (name, text) in out.items():   # 셋 다 맞을 때만 쓴다
    shutil.copy2(path, os.path.join(bak, name))
    with open(path, 'w', encoding='utf-8', newline='') as f:
        f.write(text)
    print(f'  {name}: 고침')
PY

[ -n "${DRY:-}" ] && exit 0
if ! nginx -t; then
  for f in "$BAK"/*; do [ -f "$f" ] && cp -a "$f" "$(realpath "$SITES/$(basename "$f")")"; done
  echo "── ❌ nginx 설정 검사 실패 — 고치기 전으로 되돌렸습니다. 사이트는 그대로입니다. ──" >&2
  exit 1
fi
systemctl reload nginx
sleep 1
echo "── ✅ 반영했습니다. 고치기 전 파일: $BAK ──"
for p in /tests/ /docs/ /migrations/ /tools/ /bbs/login.php; do
  echo "  https://new.samplepcb.co.kr$p → $(curl -s -k -o /dev/null -w '%{http_code}' --resolve new.samplepcb.co.kr:443:127.0.0.1 "https://new.samplepcb.co.kr$p")"
done
