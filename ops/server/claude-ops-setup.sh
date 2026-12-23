#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────────────────────
# 「승인하면 실행」 도구 설치 — 운영 서버에서 root 로 실행(다시 돌려도 된다: 멱등). 정본 docs/SERVER_ACCESS.md §9
#
#   sudo bash claude-ops-setup.sh            설치 · 갱신(claude_ops.py 가 같은 폴더에 있어야 한다)
#   sudo bash claude-ops-setup.sh --remove   걷기(요청 기록 · 백업은 남긴다)
#
# 만드는 것
#   · /usr/local/lib/claude-ops/claude_ops.py · /usr/local/sbin/claude-ops · /usr/local/sbin/claude-approve
#   · /etc/sudoers.d/claude-ops — claude 는 claude-ops 하나만. 승인(claude-approve)은 줄 수 없다
#   · /etc/claude-access/ops.json(설정) · /var/lib/claude-ops(요청 · 기록 · 백업, root 만)
# 건드리지 않는 것
#   · 앱 파일 · DB · 서비스 · sshd · 기존 읽기 도구(claude-access-setup.sh 가 만든 것)
# ─────────────────────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 022

SBIN=/usr/local/sbin
LIB_DIR=/usr/local/lib/claude-ops
STATE=/var/lib/claude-ops
CONF_DIR=/etc/claude-access

say()  { printf '\n== %s\n' "$*"; }
warn() { printf '  ⚠ %s\n' "$*"; }
die()  { printf '\n중단: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "root 로 실행하세요 — sudo bash $0"

if [ "${1:-}" = --remove ]; then
  rm -f /etc/sudoers.d/claude-ops "$SBIN/claude-ops" "$SBIN/claude-approve" "$CONF_DIR/ops.json"
  rm -rf -- "$LIB_DIR" /run/claude-ops
  say "걷었습니다 — claude 는 다시 읽기만 합니다"
  if [ -d "$STATE" ]; then echo "  요청 기록 · DB 백업은 $STATE 에 남겨 두었습니다"; fi
  exit 0
fi
[ $# -eq 0 ] || die "쓰는 법: sudo bash $0 [--remove]"

# ── 0) 확인 ─────────────────────────────────────────────────────────────────────────────────
[ -r "$CONF_DIR/config" ] || die "읽기 계정이 먼저입니다 — claude-access-setup.sh"
CLAUDE_USER='' APP_USER='' APP_HOME='' REPO='' DB_NAME=''
# shellcheck disable=SC1091
. "$CONF_DIR/config"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/claude_ops.py"
[ -r "$SRC" ] || die "claude_ops.py 가 같은 폴더에 없습니다"
id "$CLAUDE_USER" >/dev/null 2>&1 || die "계정이 없습니다: $CLAUDE_USER"
id "$APP_USER" >/dev/null 2>&1 || die "계정이 없습니다: $APP_USER"
[ -d "$REPO/.git" ] || die "리포가 없습니다: $REPO"
ENV_FILE="$REPO/samplepcb-web-mono-app/apps/api/.env"
[ -r "$ENV_FILE" ] || die "앱 설정이 없습니다: $ENV_FILE"
for bin in /usr/bin/python3 /usr/bin/setpriv /usr/bin/systemd-run /usr/bin/mysql /usr/bin/mysqldump; do
  [ -x "$bin" ] || die "$bin 이 없습니다"
done
if id -nG "$CLAUDE_USER" | tr ' ' '\n' | grep -qxE 'sudo|admin|wheel|root'; then die "$CLAUDE_USER 가 관리자 그룹에 있습니다 — 승인을 혼자 할 수 있게 됩니다"; fi

# 앱 계정이 터미널에서 쓰는 PATH(pnpm 이 .bashrc 에만 있는 경우가 있다) — 그 PATH 로 배포 명령을 돌린다.
# setsid — 터미널에 붙은 채로 대화형 bash 를 띄우면 그 터미널을 잡으려다 멈춘다.
APP_PATH=$(setsid -w timeout -k 5 20 runuser -u "$APP_USER" -- env -i HOME="$APP_HOME" USER="$APP_USER" LOGNAME="$APP_USER" TERM=dumb \
  bash -ilc 'printf "\n@@PATH@@%s\n" "$PATH"' </dev/null 2>/dev/null | sed -n 's/^@@PATH@@//p' | tail -1 || true)
# fnm 은 터미널마다 임시 링크를 PATH 에 넣는다 — 링크가 가리키는 실제 폴더로 바꿔 적는다(node 판을 바꾸면 다시 설치한다).
APP_PATH=$(tr ':' '\n' <<<"$APP_PATH" | while IFS= read -r dir; do case "$dir" in */fnm_multishells/*) readlink -f -- "$dir" || true ;; *) printf '%s\n' "$dir" ;; esac; done | paste -sd: -)
APP_PATH=$(printf '%s:/usr/local/bin:/usr/bin:/bin' "$APP_PATH" | tr ':' '\n' | grep -E '^/[^[:cntrl:]]*$' | awk '!seen[$0]++' | paste -sd: -)

# ── 1) 도구 ─────────────────────────────────────────────────────────────────────────────────
say "도구 설치"
install -d -o root -g root -m 755 "$LIB_DIR"
install -o root -g root -m 644 "$SRC" "$LIB_DIR/claude_ops.py"
/usr/bin/python3 -I -c "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read())" "$LIB_DIR/claude_ops.py" || die "claude_ops.py 가 깨졌습니다"
wrapper() { # wrapper <이름> <갈래>
  local tmp; tmp=$(mktemp)
  printf '#!/bin/sh\n# 설치: ops/server/claude-ops-setup.sh\nexec /usr/bin/python3 -I %s/claude_ops.py %s "$@"\n' "$LIB_DIR" "$2" > "$tmp"
  install -o root -g root -m 755 "$tmp" "$SBIN/$1"; rm -f "$tmp"
}
wrapper claude-ops client
wrapper claude-approve approve
install -d -o root -g root -m 700 "$STATE" "$STATE/jobs"

# ── 2) 설정 ─────────────────────────────────────────────────────────────────────────────────
say "설정"
SERVICES=()
for name in sp-api sp-engine sp-api-dev sp-engine-dev xpse elasticsearch php8.1-fpm php8.4-fpm; do
  if systemctl cat "$name.service" >/dev/null 2>&1; then SERVICES+=("${name}"); fi
done
APP_PATH="$APP_PATH" CLAUDE_USER="$CLAUDE_USER" APP_USER="$APP_USER" REPO="$REPO" DB_NAME="$DB_NAME" ENV_FILE="$ENV_FILE" \
  /usr/bin/python3 -I - "$CONF_DIR/ops.json" "${SERVICES[@]}" <<'PY'
import json, os, sys
env = os.environ
repo = env['REPO']
config = {
    'claude_user': env['CLAUDE_USER'], 'app_user': env['APP_USER'], 'repo': repo, 'db_name': env['DB_NAME'], 'app_path': env['APP_PATH'],
    'env_file': env['ENV_FILE'],
    # 실행 기록을 보여 줄 때 가릴 비밀값이 든 파일
    'secret_files': [env['ENV_FILE'], repo + '/samplepcb-web/spcb/lib/secret.php', repo + '/samplepcb-web/data/dbconfig.php', repo + '/samplepcb-parts-engine/.env'],
    # 요청이 재시작할 수 있는 서비스
    'services': sys.argv[2:],
    'approve_minutes': 30, 'pending_hours': 24, 'run_minutes': 30,
}
with open(sys.argv[1], 'w', encoding='utf-8') as f:
    json.dump(config, f, ensure_ascii=False, indent=1)
PY
chown root:root "$CONF_DIR/ops.json"; chmod 644 "$CONF_DIR/ops.json"
echo "  재시작할 수 있는 서비스: ${SERVICES[*]:-없음}"
for bin in git node pnpm; do
  if ! runuser -u "$APP_USER" -- env -i PATH="$APP_PATH" HOME="$APP_HOME" bash -c "command -v $bin" >/dev/null 2>&1; then
    warn "$APP_USER 의 PATH 에서 $bin 을 찾지 못했습니다 — 배포 요청이 실패할 수 있습니다"
  fi
done

# ── 3) sudoers — 마지막에(도구가 다 놓인 뒤) ────────────────────────────────────────────────
say "sudoers — $CLAUDE_USER 는 claude-ops 하나만"
tmp=$(mktemp)
cat > "$tmp" <<SUDO
# Claude — 승인된 요청만 실행하는 도구(docs/SERVER_ACCESS.md §9). 승인은 사용자가 sudo claude-approve 로 한다.
$CLAUDE_USER ALL=(root) NOPASSWD: $SBIN/claude-ops
SUDO
visudo -cf "$tmp" >/dev/null || { rm -f "$tmp"; die "sudoers 문법 오류"; }
install -o root -g root -m 440 "$tmp" /etc/sudoers.d/claude-ops; rm -f "$tmp"

# ── 4) 점검 ─────────────────────────────────────────────────────────────────────────────────
say "점검"
if sudo -u "$CLAUDE_USER" -H sudo -n "$SBIN/claude-ops" list >/dev/null 2>&1; then echo "  ✓ $CLAUDE_USER 가 요청을 낼 수 있음"; else warn "$CLAUDE_USER 가 claude-ops 를 쓰지 못합니다"; fi
if sudo -u "$CLAUDE_USER" -H sudo -n -l "$SBIN/claude-approve" >/dev/null 2>&1; then die "$CLAUDE_USER 가 승인할 수 있습니다 — sudoers 를 확인하세요"; else echo "  ✓ $CLAUDE_USER 는 승인할 수 없음"; fi
if sudo -u "$CLAUDE_USER" -H sudo -n true >/dev/null 2>&1; then warn "$CLAUDE_USER 가 sudo 로 아무 명령이나 실행합니다"; else echo "  ✓ 그 밖의 sudo 없음"; fi

say "설치 끝"
echo "  승인을 기다리는 요청 보기: sudo claude-approve"
echo "  걷기:                      sudo bash $0 --remove"
