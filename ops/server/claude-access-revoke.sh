#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────────────────────
# Claude 전용 읽기 계정 해지 — claude-access-setup.sh 가 만든 것을 모두 걷는다(root). 정본 docs/SERVER_ACCESS.md
#
#   sudo bash claude-access-revoke.sh
#
# 순서: 접속 끊기 → 앱 파일의 claude ACL 걷기 → DB 계정·가린 보기 DB 삭제 → sudoers·도구 삭제 → OS 계정·홈 삭제 → 설정 삭제
# 앱 파일 내용·권한 비트·앱 DB 는 건드리지 않는다(claude 이름이 달린 ACL 항목만 지운다).
# ─────────────────────────────────────────────────────────────────────────────────────────────
set -euo pipefail

CONF_DIR=/etc/claude-access
[ "$(id -u)" -eq 0 ] || { echo "root 로 실행하세요 — sudo bash $0" >&2; exit 1; }

CLAUDE_USER=claude APP_USER=samplepcb APP_HOME=/home/samplepcb
# shellcheck disable=SC1091
[ -r "$CONF_DIR/config" ] && . "$CONF_DIR/config"
U="$CLAUDE_USER"
[[ "$U" =~ ^[a-z_][a-z0-9_-]{1,30}$ ]] || { echo "계정 이름이 이상합니다: '$U'" >&2; exit 1; }
if [ "$U" = "$APP_USER" ] || [ "$U" = root ]; then echo "앱 계정·root 는 지우지 않습니다" >&2; exit 1; fi
H="/home/$U"

echo "== 접속 끊기"
pkill -KILL -u "$U" 2>/dev/null || true

echo "== 앱 파일의 $U ACL 걷기"
if id "$U" >/dev/null 2>&1; then
  if [ -r "$CONF_DIR/deny.list" ]; then
    while IFS= read -r p; do
      [ -n "$p" ] || continue
      if [ -e "$p" ] && [ ! -L "$p" ]; then setfacl -x "u:$U" -- "$p" 2>/dev/null || true; fi
    done < "$CONF_DIR/deny.list"
  fi
  [ -d "$APP_HOME" ] && setfacl -x "u:$U" -- "$APP_HOME" 2>/dev/null || true
else
  echo "  (계정이 이미 없음 — ACL 은 숫자 uid 로 남았을 수 있습니다: getfacl $APP_HOME)"
fi

echo "== DB 계정·가린 보기 DB 삭제"
if command -v mysql >/dev/null 2>&1; then
  mysql -e "DROP USER IF EXISTS '$U'@'localhost'; DROP DATABASE IF EXISTS \`claude_ro\`;" || echo "  ⚠ DB 정리 실패 — sudo mysql 로 직접 확인"
fi

echo "== sudoers·도구 삭제"
rm -f /etc/sudoers.d/claude-access \
      /usr/local/sbin/claude-ssh-exec /usr/local/sbin/claude-access-refresh \
      /usr/local/sbin/sp-secret-fingerprint /usr/local/sbin/sp-logs /usr/local/bin/claude-selfcheck
# 「승인하면 실행」 · 「몇 시간 열어 두기」 도구(claude-ops-setup.sh) — 요청 기록 · DB 백업(/var/lib/claude-ops)은 남긴다.
rm -f /etc/sudoers.d/claude-ops /usr/local/sbin/claude-ops /usr/local/sbin/claude-approve /usr/local/sbin/claude-open /run/claude-ops-open.json
rm -rf -- /usr/local/lib/claude-ops /run/claude-ops
for f in /etc/cron.deny /etc/at.deny; do
  if [ -f "$f" ]; then sed -i "/^${U}\$/d" "$f"; fi
done

echo "== OS 계정·홈 삭제"
if id "$U" >/dev/null 2>&1; then userdel "$U"; fi
if [ -d "$H" ] && [ "$H" = "/home/$U" ] && [ -n "$U" ]; then rm -rf -- "$H"; fi
getent group "$U" >/dev/null 2>&1 && groupdel "$U" 2>/dev/null || true

rm -rf -- "$CONF_DIR"
echo
echo "해지 완료. 남은 것 확인: id $U · ls /etc/sudoers.d · sudo mysql -e \"SELECT User FROM mysql.user WHERE User='$U'\""
