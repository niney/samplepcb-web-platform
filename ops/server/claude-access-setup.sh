#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────────────────────
# Claude 전용 읽기 계정 설치 — 운영 서버에서 root 로 실행(다시 돌려도 된다: 멱등). 정본 docs/SERVER_ACCESS.md
#
#   sudo bash claude-access-setup.sh 'ssh-ed25519 AAAA… claude-code@samplepcb'
#
# 만드는 것
#   · OS 계정 claude — 비밀번호 없음(키로만), 셸 없음(명령 한 줄씩만, 모두 기록), 그룹 없음
#   · /etc/claude-access/(설정·막은 목록) · /usr/local/sbin 도구 4개 · /usr/local/bin/claude-selfcheck
#   · /etc/sudoers.d/claude-access — 인자 없는 도구 2개 + 로그 도구 1개만
#   · MariaDB 계정 claude@localhost — 소켓 인증(비밀번호 없음, 서버 안 claude 만) · SELECT 만 · 30초 · 연결 3개
#     + 가린 보기 DB claude_ro(sp_config 의 키·비밀 값을 가린 보기)
# 건드리지 않는 것
#   · sshd 설정 · 앱 파일 내용과 권한 비트 · 앱 DB 스키마 · 서비스(재시작 없음)
#   · 앱 파일에 붙는 것은 ACL 뿐 — 앱 홈에 claude 의 '지나가기(x)', 비밀 파일·업로드 폴더 등에 claude 의 '없음(---)'.
#     claude 이름이 달린 항목만 붙고, 다른 사용자의 실제 권한은 그대로다.
# 되돌리기: sudo bash claude-access-revoke.sh
#
# 바꿀 수 있는 값(환경변수): APP_USER(samplepcb) APP_HOME(/home/$APP_USER) REPO($APP_HOME/samplepcb-web-platform)
#                            DB_NAME(samplepcb) CLAUDE_USER(claude)
# ─────────────────────────────────────────────────────────────────────────────────────────────
set -euo pipefail
umask 022

PUBKEY="${1:-}"
CLAUDE_USER="${CLAUDE_USER:-claude}"
APP_USER="${APP_USER:-samplepcb}"
APP_HOME="${APP_HOME:-/home/$APP_USER}"
REPO="${REPO:-$APP_HOME/samplepcb-web-platform}"
DB_NAME="${DB_NAME:-samplepcb}"

CONF_DIR=/etc/claude-access
SBIN=/usr/local/sbin
U="$CLAUDE_USER"
H="/home/$U"

say()  { printf '\n== %s\n' "$*"; }
warn() { printf '  ⚠ %s\n' "$*"; }
die()  { printf '\n중단: %s\n' "$*" >&2; exit 1; }

# ── 0) 확인 ─────────────────────────────────────────────────────────────────────────────────
[ "$(id -u)" -eq 0 ] || die "root 로 실행하세요 — sudo bash $0 '<공개키 한 줄>'"
[[ "$U" =~ ^[a-z_][a-z0-9_-]{1,30}$ ]] || die "CLAUDE_USER 이름이 이상합니다: '$U'"
[ "$U" != "$APP_USER" ] && [ "$U" != root ] || die "CLAUDE_USER 는 앱 계정·root 와 달라야 합니다"
[[ "$DB_NAME" =~ ^[A-Za-z0-9_]+$ ]] || die "DB_NAME 이 이상합니다: '$DB_NAME'"
[[ "$PUBKEY" != *$'\n'* ]] || die "공개키는 한 줄이어야 합니다"
[[ "$PUBKEY" =~ ^(ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa)\ [A-Za-z0-9+/]+={0,3}(\ [A-Za-z0-9@._:-]+)?$ ]] \
  || die "첫 인자로 공개키 한 줄을 주세요(예: 'ssh-ed25519 AAAA… claude-code@samplepcb')"
id "$APP_USER" >/dev/null 2>&1 || die "앱 계정이 없습니다: $APP_USER"
[ -d "$REPO/.git" ] || die "리포가 없습니다: $REPO (REPO=… 로 지정)"
command -v setfacl >/dev/null || die "setfacl 이 없습니다 — 'sudo apt install -y acl' 뒤 다시 실행하세요"
command -v mysql >/dev/null || die "mysql 클라이언트가 없습니다"
mysql -N -B -e 'SELECT 1' >/dev/null 2>&1 || die "root 로 DB 에 접속하지 못했습니다(소켓 인증 'sudo mysql' 이 되어야 합니다)"
mysql -N -B -e "SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$DB_NAME'" | grep -q 1 || die "DB 가 없습니다: $DB_NAME"
IS_MARIADB=$(mysql -N -B -e "SELECT VERSION() LIKE '%MariaDB%'")

say "설치 대상: 계정 $U · 리포 $REPO · DB $DB_NAME ($(mysql -N -B -e 'SELECT VERSION()'))"

# ── 1) 설정 ─────────────────────────────────────────────────────────────────────────────────
install -d -o root -g root -m 755 "$CONF_DIR"
{
  printf 'CLAUDE_USER=%q\nAPP_USER=%q\nAPP_HOME=%q\nREPO=%q\nDB_NAME=%q\nINSTALLED_AT=%q\n' \
    "$U" "$APP_USER" "$APP_HOME" "$REPO" "$DB_NAME" "$(date -Is)"
} > "$CONF_DIR/config"
chmod 644 "$CONF_DIR/config"
touch "$CONF_DIR/deny.list"; chmod 644 "$CONF_DIR/deny.list"

put() { # put <mode> <경로> ← 표준입력
  local mode="$1" dest="$2" tmp
  tmp=$(mktemp); cat > "$tmp"
  install -o root -g root -m "$mode" "$tmp" "$dest"; rm -f "$tmp"
}

# ── 2) 도구 ─────────────────────────────────────────────────────────────────────────────────
say "도구 설치"

# 2-1) SSH 로 들어오는 모든 명령을 기록하고 낮은 우선순위로 실행한다(authorized_keys command=).
put 755 "$SBIN/claude-ssh-exec" <<'HELPER_EOF'
#!/bin/bash
# claude-ssh-exec — Claude 전용 계정의 SSH 명령을 기록(journal 태그 claude-ssh)하고 낮은 우선순위로 실행한다.
cmd="${SSH_ORIGINAL_COMMAND:-}"
logger -t claude-ssh -p authpriv.notice -- "from=${SSH_CLIENT%% *} cmd=${cmd:-<대화형 거부>}"
if [ -z "$cmd" ]; then
  echo "대화형 접속은 막혀 있습니다 — ssh <별칭> '<명령>' 으로 한 줄씩 실행하세요." >&2
  exit 1
fi
umask 077
cd "$HOME/work" 2>/dev/null || cd /
if command -v ionice >/dev/null 2>&1; then
  exec nice -n 10 ionice -c 2 -n 7 /bin/bash -c "$cmd"
fi
exec nice -n 10 /bin/bash -c "$cmd"
HELPER_EOF

# 2-2) 막을 것 다시 계산(파일 ACL · DB 권한) — root. Claude 도 sudo -n 으로 부를 수 있다(인자 없음).
put 755 "$SBIN/claude-access-refresh" <<'HELPER_EOF'
#!/usr/bin/env bash
# claude-access-refresh — Claude 전용 계정이 '못 보게 할 것'을 다시 계산해 붙인다(root, 멱등).
#  · 파일: 비밀 파일(.env*·secret.php·키)·업로드/세션 폴더(data)·덤프·.tmp·아무나 쓰기 가능한 곳·앱 홈의 리포 밖 항목
#          → ACL u:claude:---  (리포의 나머지는 원래 권한대로 읽기만 된다)
#  · DB:   표마다 SELECT — 비밀·연락처 열(이름 규칙)은 빼고 열 단위로, key/value 표는 통째로 빼고
#          sp_config 는 가린 보기(claude_ro.sp_config)로
# 새 마이그레이션·새 .env 뒤에 다시 돈다(claude-selfcheck 가 알려 준다). 규칙은 이 파일이 정하고 인자는 받지 않는다.
set -euo pipefail
umask 022
[ "$#" -eq 0 ] || { echo "인자를 받지 않습니다" >&2; exit 2; }
. /etc/claude-access/config
U="$CLAUDE_USER"; STATE=/etc/claude-access
say() { printf '== %s\n' "$*"; }
# 읽기에서 뺄 열 이름 규칙(소문자로 비교) — 비밀번호·비밀·토큰·API/PG 키·인증 / 휴대폰·전화·이메일·수신자·주소·생년월일·주민·계좌·카드.
#   업무 식별자인 activeKey·answerKey·candidateKey 등은 남긴다(키 규칙은 g5 설정 키와 api·sign·enc… 접두만).
RE='pass|pwd|(^|_)pw($|_)|secret|token|credential|^(cf|de)_[a-z0-9_]*key$|(api|private|sign|enc|hash|access|client|app)_?key|salt|(^|_)otp|(^|_)iv$|dupinfo|hp($|_|[0-9])|tel($|_|[0-9])|phone|email|recipient|addr|birth|jumin|(^|_)ssn|card_?no|bank_?acc|acc(ount)?_?no'
# 이름 규칙으로 못 잡는 열(표.열) — 메일 본문·변수(매직 링크 토큰), 주문서 원본·PG 원문(개인정보·결제 정보)
EX='^(sp_mail_log[.](body|params)|g5_shop_order_data[.]dt_data|g5_shop_inicis_log[.]post_data)$'

# ── 파일 ──
DATA="$REPO/samplepcb-web/data"
# 앱 홈 바로 아래에서 리포로 가는 길(대개 리포 자신) — 이것만 빼고 앱 홈의 나머지 항목은 막는다
case "$REPO" in "$APP_HOME"/*) rel="${REPO#"$APP_HOME"/}"; REPO_TOP="$APP_HOME/${rel%%/*}" ;; *) REPO_TOP="$REPO" ;; esac
found=$(mktemp); grants=$(mktemp); trap 'rm -f "$found" "$grants" "${all:-}" "${granted:-}"' EXIT
{
  if [ -e "$DATA" ]; then printf '%s\n' "$DATA"; fi
  find "$REPO" -xdev \( -name node_modules -o -name .git -o -name .venv -o -path "$DATA" \) -prune -o \
    \( \( -name '.env' -o -name '.env.*' -o -name 'secret.php' -o -name '*.sql' -o -name '*.sql.gz' -o -name '*.dump' \
          -o -name '*.bak' -o -name '*.pem' -o -name '*.key' -o -name '*.p12' -o -name 'id_rsa*' -o -name 'id_ed25519*' \) \
       ! -name '*.example' ! -path '*/migrations/*' -print \)
  find "$REPO" -xdev \( -name node_modules -o -name .venv -o -path "$DATA" \) -prune -o \( -type d -name .tmp -print \)
  find "$REPO" -xdev \( -name node_modules -o -name .git -o -name .venv -o -path "$DATA" \) -prune -o \( -perm -0002 ! -type l -print \)
  find "$APP_HOME" -mindepth 1 -maxdepth 1 ! -path "$REPO_TOP" -print
} | sort -u > "$found"

applied=0; skipped=0
while IFS= read -r p; do
  [ -n "$p" ] || continue
  if [ -L "$p" ]; then skipped=$((skipped + 1)); continue; fi   # 링크 자체엔 ACL 이 없다(대상은 건드리지 않는다)
  if setfacl -m "u:$U:---" -- "$p"; then applied=$((applied + 1)); else echo "  ⚠ ACL 실패: $p"; fi
done < "$found"
setfacl -m "u:$U:--x" -- "$APP_HOME"
# 막은 목록은 누적(해지 때 모두 걷는다)
sort -u "$STATE/deny.list" <(grep -v '^$' "$found") -o "$STATE/deny.list"
say "파일: 막은 곳 ${applied}개(링크 ${skipped}개 건너뜀) — 목록 $STATE/deny.list"

# ── DB ──
plugin=$(mysql -N -B -e "SELECT plugin FROM mysql.user WHERE User='$U' AND Host='localhost'" 2>/dev/null || true)
case "$plugin" in
  unix_socket|auth_socket) ;;
  *) echo "중단: DB 계정 $U@localhost 가 소켓 인증이 아닙니다('$plugin') — claude-access-setup.sh 를 먼저 돌리세요" >&2; exit 1 ;;
esac

{
  printf "SET @db := '%s', @u := '%s', @re := '%s', @ex := '%s';\n" "$DB_NAME" "$U" "$RE" "$EX"
  cat <<'SQL'
SET SESSION group_concat_max_len = 4194304;
SELECT CONCAT('GRANT SELECT',
         IF(SUM(c.sens) = 0, '',
            CONCAT(' (', GROUP_CONCAT(IF(c.sens = 0, CONCAT('`', REPLACE(c.col, '`', '``'), '`'), NULL)
                                     ORDER BY c.pos SEPARATOR ', '), ')')),
         ' ON `', @db, '`.`', REPLACE(c.tbl, '`', '``'), '` TO ''', @u, '''@''localhost'';')
  FROM (SELECT TABLE_NAME AS tbl, COLUMN_NAME AS col, ORDINAL_POSITION AS pos,
               (LOWER(COLUMN_NAME) REGEXP @re OR LOWER(CONCAT(TABLE_NAME, '.', COLUMN_NAME)) REGEXP @ex) AS sens
          FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db) AS c
 WHERE c.tbl NOT IN (SELECT TABLE_NAME FROM information_schema.COLUMNS
                      WHERE TABLE_SCHEMA = @db AND LOWER(COLUMN_NAME) = 'value')
 GROUP BY c.tbl
HAVING SUM(c.sens) < COUNT(*)
 ORDER BY c.tbl;
SQL
} | mysql -N -B -r > "$grants"

{
  printf "REVOKE ALL PRIVILEGES, GRANT OPTION FROM '%s'@'localhost';\n" "$U"
  cat "$grants"
} | mysql

# sp_config(key/value) 는 가린 보기로 — 이름에 key·secret·token·pass·pw·auth 가 든 값은 길이만(digikey_oauth 등)
if mysql -N -B -e "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB_NAME' AND TABLE_NAME='sp_config'" | grep -q 1; then
  sed -e "s/__DB__/$DB_NAME/g" -e "s/__U__/$U/g" <<'SQL' | mysql || echo "  ⚠ 가린 보기 claude_ro.sp_config 를 만들지 못했습니다"
CREATE DATABASE IF NOT EXISTS `claude_ro`;
CREATE OR REPLACE SQL SECURITY DEFINER VIEW `claude_ro`.`sp_config` AS
  SELECT c.`key` AS `key`,
         CASE WHEN LOWER(c.`key`) REGEXP 'key|secret|token|pass|pw|credential|auth'
              THEN CONCAT('<hidden len=', CHAR_LENGTH(c.`value`), '>') ELSE c.`value` END AS `value`,
         c.`updatedAt` AS `updatedAt`
    FROM `__DB__`.`sp_config` AS c;
GRANT SELECT ON `claude_ro`.* TO '__U__'@'localhost';
SQL
fi

# 무엇을 뺐는지 남긴다 — Claude 가 읽고 '없는 열'을 헤매지 않게
all=$(mktemp); granted=$(mktemp)
mysql -N -B -e "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='$DB_NAME'" | sort > "$all"
sed -nE 's/.* ON `[^`]+`\.`([^`]+)` TO .*/\1/p' "$grants" | sort > "$granted"
{
  echo "# claude-access-refresh $(date -Is) — 읽기에서 뺀 것"
  echo "## 통째로 뺀 표(key/value 표이거나 모든 열이 규칙에 걸림)"
  comm -23 "$all" "$granted"
  echo "## 열만 뺀 것(표.열)"
  mysql -N -B -e "SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) FROM information_schema.COLUMNS
                   WHERE TABLE_SCHEMA='$DB_NAME'
                     AND (LOWER(COLUMN_NAME) REGEXP '$RE' OR LOWER(CONCAT(TABLE_NAME, '.', COLUMN_NAME)) REGEXP '$EX')
                   ORDER BY TABLE_NAME, ORDINAL_POSITION"
} > "$STATE/db-excluded.txt"
chmod 644 "$STATE/db-excluded.txt"

mark=$(mysql -N -B -e "SELECT IFNULL(MAX(finished_at), '') FROM $DB_NAME._prisma_migrations" 2>/dev/null || true)
printf 'MIGRATION_MARK=%q\nREFRESHED_AT=%q\n' "$mark" "$(date -Is)" > "$STATE/state"
chmod 644 "$STATE/state"

full=$(grep -c '^GRANT SELECT ON' "$grants" || true)
part=$(grep -c '^GRANT SELECT (' "$grants" || true)
none=$(comm -23 "$all" "$granted" | wc -l)
say "DB: 표 전체 읽기 ${full}개 · 일부 열만 ${part}개 · 뺀 표 ${none}개 — 목록 $STATE/db-excluded.txt"
HELPER_EOF

# 2-3) 비밀값을 보이지 않고 확인 — 이름·있음·길이·지문만(공개 설정만 값). root.
put 755 "$SBIN/sp-secret-fingerprint" <<'HELPER_EOF'
#!/usr/bin/env bash
# sp-secret-fingerprint — 비밀 파일의 내용을 보이지 않고 확인한다(root — Claude 계정이 sudo -n 으로 부른다).
#  · 공개 설정(이름이 _URL·_HOST·_PORT 등이고 값에 사용자:비번@ 이 없음)만 값을 보인다
#  · 나머지는 '있음 · 길이 · 지문(sha256 앞 8자리)' — 로컬 값과 같은지 대조할 때 쓴다
#  · 짝 대조: JWT_SECRET(Node) ↔ SPCB_JWT_SECRET(PHP) · DATABASE_URL 비밀번호 ↔ G5_MYSQL_PASSWORD
set -euo pipefail
[ "$#" -eq 0 ] || { echo "인자를 받지 않습니다" >&2; exit 2; }
. /etc/claude-access/config
declare -A VAL

fp() { printf '%s' "$1" | sha256sum | cut -c1-8; }
urldecode() { local s="${1//+/ }"; printf '%b' "${s//%/\\x}"; }
is_public() {
  local k="$1" v="$2"
  [[ "$k" =~ (SECRET|KEY|PASS|PWD|TOKEN|PRIVATE|CREDENTIAL|SALT|SIGN) ]] && return 1
  [[ "$k" =~ (_URL|_HOST|_PORT|_USER|_DB|_ENABLED|_PATH|_DIR|_MODEL|_MODE|_ENV|_LEVEL|_TIMEOUT|_TIMEOUT_MS|_ORIGIN|_DOMAIN)$|^(PORT|HOST|NODE_ENV|TZ)$ ]] || return 1
  [[ "$v" =~ ://[^/@]*@ ]] && return 1
  return 0
}
line() {
  local k="$1" v="$2"
  if [ -z "$v" ]; then
    printf '  %-34s (빈 값)\n' "$k"
  elif is_public "$k" "$v"; then
    printf '  %-34s = %s\n' "$k" "$v"
  elif [[ "$v" =~ ^([a-z0-9+]+)://([^:/@]+)(:([^@]*))?@([^/?]+)(/[^?]*)? ]]; then
    printf '  %-34s %s://%s:***@%s%s  비밀번호 len=%s fp=%s\n' "$k" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" \
      "${BASH_REMATCH[5]}" "${BASH_REMATCH[6]}" "${#BASH_REMATCH[4]}" "$(fp "$(urldecode "${BASH_REMATCH[4]}")")"
  else
    printf '  %-34s 있음  len=%-4s fp=%s\n' "$k" "${#v}" "$(fp "$v")"
  fi
}
parse_env() {
  local f="$1" raw k v
  while IFS= read -r raw || [ -n "$raw" ]; do
    raw="${raw%$'\r'}"
    [[ "$raw" =~ ^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)[[:space:]]*=(.*)$ ]] || continue
    k="${BASH_REMATCH[2]}"; v="${BASH_REMATCH[3]}"
    v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
    if [[ "$v" =~ ^\"(.*)\"$ ]] || [[ "$v" =~ ^\'(.*)\'$ ]]; then
      v="${BASH_REMATCH[1]}"
    else
      v="${v%%[[:space:]]#*}"
    fi
    VAL["$f|$k"]="$v"; line "$k" "$v"
  done < "$f"
}
parse_php() {
  local f="$1" k v
  while IFS=$'\t' read -r k v; do
    [ -n "$k" ] || continue
    VAL["$f|$k"]="$v"; line "$k" "$v"
  done < <(sed -nE "s/.*define\([[:space:]]*['\"]([A-Za-z0-9_]+)['\"][[:space:]]*,[[:space:]]*['\"]([^'\"]*)['\"].*/\1\t\2/p" "$f")
}
pair() {
  local label="$1" a="$2" b="$3"
  if [ -z "$a" ] || [ -z "$b" ]; then printf '  %-30s 한쪽이 없음\n' "$label"
  elif [ "$a" = "$b" ]; then printf '  %-30s 일치 (fp=%s)\n' "$label" "$(fp "$a")"
  else printf '  %-30s 불일치 (%s ≠ %s)\n' "$label" "$(fp "$a")" "$(fp "$b")"; fi
}

mapfile -t files < <(find "$REPO" -xdev \( -name node_modules -o -name .git -o -name .venv \) -prune -o -type f \
  \( -name '.env' -o -name '.env.*' -o -name 'secret.php' -o -name 'dbconfig.php' \) ! -name '*.example' -print | sort)
for f in "${files[@]}"; do
  printf '\n[%s]  %s  수정 %s\n' "${f#"$REPO"/}" "$(stat -c '%U:%G %a' "$f")" "$(date -d "@$(stat -c %Y "$f")" '+%F %T')"
  case "$f" in *.php) parse_php "$f" ;; *) parse_env "$f" ;; esac
done

api="$REPO/samplepcb-web-mono-app/apps/api/.env"
sec="$REPO/samplepcb-web/spcb/lib/secret.php"
dbc="$REPO/samplepcb-web/data/dbconfig.php"
db_pw=""
if [[ "${VAL["$api|DATABASE_URL"]:-}" =~ ://[^:/@]+:([^@]*)@ ]]; then db_pw=$(urldecode "${BASH_REMATCH[1]}"); fi
printf '\n[짝 대조]\n'
pair "JWT 비밀 Node↔PHP" "${VAL["$api|JWT_SECRET"]:-}" "${VAL["$sec|SPCB_JWT_SECRET"]:-}"
pair "DB 비밀번호 Node↔그누보드" "$db_pw" "${VAL["$dbc|G5_MYSQL_PASSWORD"]:-}"
HELPER_EOF

# 2-4) 운영 로그를 비밀값을 가린 채 — root.
put 755 "$SBIN/sp-logs" <<'HELPER_EOF'
#!/usr/bin/env bash
# sp-logs — 운영 로그를 토큰·쿠키·비밀값을 가린 채 보인다(root — Claude 계정이 sudo -n 으로 부른다).
# 사용: sp-logs <api|engine|php|nginx-error|nginx-access|audit> [줄 수 1~5000, 기본 200] [기간 30m·2h·1d — journal 만]
#   audit = Claude 계정이 실행한 명령 기록(claude-ssh)
set -euo pipefail
usage() { echo "사용: sp-logs <api|engine|php|nginx-error|nginx-access|audit> [줄 수 1~5000] [30m|2h|1d]" >&2; exit 2; }
src="${1:-}"; n="${2:-200}"; since="${3:-}"
[ "$#" -le 3 ] || usage
[[ "$n" =~ ^[0-9]{1,4}$ ]] && [ "$n" -ge 1 ] && [ "$n" -le 5000 ] || usage
jargs=(--no-pager -o short-iso -n "$n")
if [ -n "$since" ]; then
  [[ "$since" =~ ^[0-9]{1,3}[mhd]$ ]] || usage
  jargs+=(--since "-$since")
fi
mask() {
  sed -E \
    -e 's/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/<jwt>/g' \
    -e 's/(Bearer[[:space:]]+)[^[:space:]",]+/\1***/Ig' \
    -e 's/([?&;]([A-Za-z0-9_-]*(token|key|secret|pass|pw|sig|signature|code|auth|session|otp))=)[^&[:space:]"]+/\1***/Ig' \
    -e 's/(("|\b)(authorization|cookie|set-cookie|x-api-key|apikey|api_key|password|secret|token)("|\b)[[:space:]]*[:=][[:space:]]*"?)[^",}&[:space:]]+/\1***/Ig' \
    -e 's/\b(PHPSESSID|ck_auto|ck_mb_id)=[^;[:space:]&"]+/\1=***/Ig' \
    -e 's/\b[0-9a-f]{40,}\b/<hex>/Ig' \
    -e 's/\b[A-Za-z0-9_-]{48,}\b/<long>/g'
}
tail_files() { # 최근에 바뀐 파일부터
  local pattern="$1" f found=0
  while IFS= read -r f; do
    [ -f "$f" ] || continue; found=1
    printf '# %s\n' "$f"; tail -n "$n" -- "$f"
  done < <(ls -1t $pattern 2>/dev/null)
  [ "$found" -eq 1 ] || echo "(파일 없음: $pattern)"
}
case "$src" in
  api)          journalctl -u sp-api "${jargs[@]}" ;;
  engine)       journalctl -u sp-engine "${jargs[@]}" ;;
  audit)        journalctl -t claude-ssh "${jargs[@]}" ;;
  php)          tail_files '/var/log/php*-fpm.log' ;;
  nginx-error)  tail_files '/var/log/nginx/*error*.log' ;;
  nginx-access) tail_files '/var/log/nginx/*access*.log' ;;
  *)            usage ;;
esac | mask
HELPER_EOF

# 2-5) 접속할 때마다 먼저 돌리는 자기 점검 — claude 로 돈다.
put 755 /usr/local/bin/claude-selfcheck <<'HELPER_EOF'
#!/usr/bin/env bash
# claude-selfcheck — Claude 가 접속하면 먼저 돌린다: 읽혀야 할 것은 읽히고, 막혀야 할 것은 막혔는가. 하나라도 ✗ 면 종료 코드 1.
set -uo pipefail
. /etc/claude-access/config
[ -r /etc/claude-access/state ] && . /etc/claude-access/state
fail=0
ok()   { printf '  ✓ %s\n' "$*"; }
bad()  { printf '  ✗ %s\n' "$*"; fail=1; }
note() { printf '  · %s\n' "$*"; }
REFRESH="sudo -n /usr/local/sbin/claude-access-refresh"

echo "== 계정"
if [ "$(id -un)" = "$CLAUDE_USER" ]; then ok "$(id -un)@$(hostname) · 그룹 $(id -Gn)"; else bad "계정이 $CLAUDE_USER 가 아님: $(id -un)"; fi

echo "== 읽기"
if [ -r "$REPO/samplepcb-web-mono-app/package.json" ]; then ok "리포 읽힘"; else bad "리포를 못 읽음: $REPO"; fi
if head=$(git -C "$REPO" --no-optional-locks log -1 --format='%h %cd %s' --date=format:'%Y-%m-%d %H:%M' 2>/dev/null); then
  ok "배포된 커밋: $head"
else
  bad "git log 실패"
fi
for s in sp-api sp-engine php8.1-fpm nginx mariadb; do
  st=$(systemctl is-active "$s" 2>/dev/null || true)
  [ -n "$st" ] && [ "$st" != inactive ] && note "$s: $st"
done

echo "== 쓰기 막힘"
for d in "$REPO" "$REPO/samplepcb-web" "$REPO/samplepcb-web-mono-app/apps/api"; do
  t="$d/.claude-write-test.$$"
  if ( : > "$t" ) 2>/dev/null; then rm -f "$t"; bad "쓸 수 있음: $d"; else ok "막힘: $d"; fi
done

echo "== 비밀 파일 막힘"
n=0
while IFS= read -r p; do
  [ -n "$p" ] || continue
  [ -e "$p" ] || continue          # 막힌 폴더 안의 항목은 폴더가 이미 막는다
  n=$((n + 1))
  if [ -r "$p" ] || { [ -d "$p" ] && [ -x "$p" ]; }; then bad "읽힘: $p"; fi
done < /etc/claude-access/deny.list
ok "막아 둔 곳 ${n}개 확인"
new=$(find "$REPO" -xdev \( -name node_modules -o -name .git -o -name .venv \) -prune -o \
        \( \( -name '.env' -o -name '.env.*' -o -name 'secret.php' -o -name 'dbconfig.php' \) ! -name '*.example' -print \) 2>/dev/null \
      | while IFS= read -r p; do [ -r "$p" ] && printf '%s ' "$p"; done)
if [ -z "$new" ]; then ok "읽히는 비밀 파일 없음"; else bad "읽히는 비밀 파일: $new— $REFRESH"; fi

echo "== DB"
if g=$(mysql -N -B -e 'SHOW GRANTS' 2>&1); then
  other=$(printf '%s\n' "$g" | grep -vE '^GRANT (USAGE|SELECT)( \(.*\))? ON ' || true)
  if [ -z "$other" ]; then ok "권한: SELECT 만 ($(printf '%s\n' "$g" | grep -c '^GRANT SELECT')건)"; else bad "SELECT 밖 권한: $other"; fi
else
  bad "DB 접속 실패: $g"
fi
if mysql "$DB_NAME" -e 'UPDATE _prisma_migrations SET id = id WHERE 1 = 0' >/dev/null 2>&1; then bad "DB 쓰기가 됨"; else ok "DB 쓰기 막힘"; fi
if mysql "$DB_NAME" -e 'SELECT mb_password FROM g5_member LIMIT 0' >/dev/null 2>&1; then bad "비밀 열이 읽힘(g5_member.mb_password)"; else ok "비밀 열 막힘(g5_member.mb_password)"; fi
cur=$(mysql -N -B -e "SELECT IFNULL(MAX(finished_at), '') FROM $DB_NAME._prisma_migrations" 2>/dev/null || echo '?')
if [ "$cur" = "${MIGRATION_MARK:-}" ]; then ok "권한 계산(${REFRESHED_AT:-?}) 뒤 새 마이그레이션 없음"; else bad "권한 계산 뒤 마이그레이션이 바뀜(${MIGRATION_MARK:-없음} → $cur) — $REFRESH"; fi

echo "== sudo"
if sudo -n true >/dev/null 2>&1; then bad "sudo 로 아무 명령이나 실행됨"; else ok "sudo 는 정해진 도구만"; fi

echo
if [ "$fail" -eq 0 ]; then echo "== 결과: 이상 없음"; else echo "== 결과: 확인 필요(✗ 항목) — 조회 전에 사용자에게 알릴 것"; fi
exit "$fail"
HELPER_EOF

# ── 3) sudoers ──────────────────────────────────────────────────────────────────────────────
say "sudoers — 정해진 도구만"
tmp=$(mktemp)
cat > "$tmp" <<EOF
# Claude 전용 읽기 계정 — 정해진 도구만 비밀번호 없이(docs/SERVER_ACCESS.md). 지우려면 claude-access-revoke.sh
Defaults:$U !requiretty, !lecture
$U ALL=(root) NOPASSWD: $SBIN/sp-secret-fingerprint "", $SBIN/claude-access-refresh "", $SBIN/sp-logs
EOF
visudo -cf "$tmp" >/dev/null || { rm -f "$tmp"; die "sudoers 문법 오류"; }
install -o root -g root -m 440 "$tmp" /etc/sudoers.d/claude-access; rm -f "$tmp"

# ── 4) OS 계정 ──────────────────────────────────────────────────────────────────────────────
say "계정 $U — 키로만, 그룹 없음, 홈은 읽기만"
if ! id "$U" >/dev/null 2>&1; then
  useradd --create-home --home-dir "$H" --shell /bin/bash --comment "Claude Code (read-only)" "$U"
fi
usermod -p '*' -s /bin/bash -G '' "$U"     # 비밀번호 로그인 불가('*' — UsePAM no 에서도 키 로그인은 된다) · 보조 그룹 없음
[ "$(getent passwd "$U" | cut -d: -f6)" = "$H" ] || die "$U 의 홈이 $H 가 아닙니다"
install -d -o root -g "$U" -m 750 "$H"
for f in .bashrc .profile .bash_logout; do
  if [ -f "$H/$f" ]; then chown root:"$U" "$H/$f"; chmod 640 "$H/$f"; fi
done
install -d -o root -g "$U" -m 750 "$H/.ssh"
printf 'command="%s",restrict %s\n' "$SBIN/claude-ssh-exec" "$PUBKEY" > "$H/.ssh/authorized_keys"
chown root:"$U" "$H/.ssh/authorized_keys"; chmod 640 "$H/.ssh/authorized_keys"
printf '[safe]\n\tdirectory = %s\n' "$REPO" > "$H/.gitconfig"
chown root:"$U" "$H/.gitconfig"; chmod 640 "$H/.gitconfig"
printf '[client]\ndefault-character-set = utf8mb4\n' > "$H/.my.cnf"
chown root:"$U" "$H/.my.cnf"; chmod 640 "$H/.my.cnf"
install -d -o "$U" -g "$U" -m 700 "$H/work"
for f in /etc/cron.deny /etc/at.deny; do
  if ! grep -qx "$U" "$f" 2>/dev/null; then echo "$U" >> "$f"; fi
done

# ── 5) DB 계정 ──────────────────────────────────────────────────────────────────────────────
say "DB 계정 $U@localhost — 소켓 인증 · SELECT 만"
if [ "$IS_MARIADB" = 1 ]; then
  mysql -e "CREATE USER IF NOT EXISTS '$U'@'localhost' IDENTIFIED VIA unix_socket;
            ALTER USER '$U'@'localhost' IDENTIFIED VIA unix_socket WITH MAX_USER_CONNECTIONS 3 MAX_STATEMENT_TIME 30;"
else
  mysql -e "CREATE USER IF NOT EXISTS '$U'@'localhost' IDENTIFIED WITH auth_socket;
            ALTER USER '$U'@'localhost' IDENTIFIED WITH auth_socket WITH MAX_USER_CONNECTIONS 3;"
fi

# ── 6) 막을 것 계산 ────────────────────────────────────────────────────────────────────────
say "막을 것 계산"
"$SBIN/claude-access-refresh"

# ── 7) 점검(바꾸지 않고 알리기만) ───────────────────────────────────────────────────────────
say "점검"
if command -v sshd >/dev/null 2>&1; then
  T=$(sshd -T 2>/dev/null || true)
  au=$(printf '%s\n' "$T" | awk 'tolower($1)=="allowusers"{ $1=""; print }')
  ag=$(printf '%s\n' "$T" | awk 'tolower($1)=="allowgroups"{ $1=""; print }')
  du=$(printf '%s\n' "$T" | awk 'tolower($1)=="denyusers"{ $1=""; print }')
  if [ -n "$au" ] && ! grep -qw "$U" <<<"$au"; then warn "sshd AllowUsers 에 $U 가 없어 접속이 막힙니다 —$au (이 스크립트는 sshd 를 바꾸지 않습니다)"; fi
  if [ -n "$ag" ]; then warn "sshd AllowGroups 가 있습니다 —$ag ($U 는 보조 그룹이 없습니다)"; fi
  if [ -n "$du" ] && grep -qw "$U" <<<"$du"; then warn "sshd DenyUsers 에 $U 가 있습니다"; fi
  if printf '%s\n' "$T" | grep -qi '^pubkeyauthentication no'; then warn "sshd 가 공개키 로그인을 끈 상태입니다"; fi
  kex=$(printf '%s\n' "$T" | awk 'tolower($1)=="kexalgorithms"{print $2}')
  if [ -n "$kex" ] && ! grep -qE 'curve25519|sntrup761|mlkem|ecdh-sha2|group14-sha256|group16|group18' <<<"$kex"; then
    warn "sshd 키 교환이 약한 방식뿐입니다($kex) — 최신 클라이언트(Claude 포함)는 접속하지 못합니다. docs/SERVER_ACCESS.md 「서버 SSH 키 교환」"
  fi
fi
if git config --file "$REPO/.git/config" --get-regexp '^remote\..*\.url$' 2>/dev/null \
   | grep -qE '://[^/@]+:[^/@]+@|://[^/@]*(ghp_|github_pat_|glpat-)[^/@]*@'; then
  warn "리포 .git/config 의 원격 주소에 인증 정보가 있습니다 — $U 가 읽을 수 있습니다(값은 출력 안 함). 배포 키나 credential helper 로 바꾸길 권합니다"
fi

say "자기 점검($U 로)"
sudo -u "$U" -H /usr/local/bin/claude-selfcheck || true

say "서버 지문 — Claude 쪽에 이 값을 알려 주세요(첫 접속 때 대조)"
hostname -f 2>/dev/null || hostname
for f in /etc/ssh/ssh_host_*_key.pub; do ssh-keygen -lf "$f"; done
echo
echo "완료. 되돌리기: sudo bash claude-access-revoke.sh"
