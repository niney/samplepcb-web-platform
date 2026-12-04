#!/usr/bin/env bash
#
# samplepcb-web-platform 배포 스크립트 (운영 서버 전용 — centrafab.co.kr)
# 사용: cd /home/samplepcb/samplepcb-web-platform && ./deploy.sh
#       ./deploy.sh 5        # 번호 바로 지정도 가능
#
# 케이스
#   1) sp-api(Node)만          — DB 스키마 변경 없음
#   2) sp-api + DB 마이그레이션
#   3) sp-vue(web)만           — 정적 빌드(서비스 재시작 불필요)
#   4) sp-market만             — 정적 빌드
#   5) 풀 재배포 (api + web + market + develop + DB)
#   6) sp-php(그누보드)만       — git pull + php-fpm reload(opcache 비움)
#   7) nginx 설정 reload
#   8) .env만                  — sp-api 재시작
#   9) sp-develop(개발의뢰)만   — 정적 빌드 (/develop, docs/DEVELOP_FLOW.md)
#  10) sp-engine(Python)만     — uv sync + 재시작 (BOM 추출·공급사 검색)
#
# 전제: 유저 samplepcb 로 실행(코드 소유권), pnpm/node 는 PATH 에 있음.
#   systemctl/nginx/php-fpm 는 sudo 필요(암호 프롬프트 뜰 수 있음).
#   ⚠ 공유 DB 라 prisma 는 'migrate deploy' 만 — reset/dev 금지(g5_* 드랍).
#   DB 마이그레이션(2,5)은 "파괴적 여부"를 물어본다:
#     - 추가형(ADD COLUMN 등) → 무중단(N)  /  파괴적(DROP·NOT NULL·타입변경) → 중단(y)
#   마이그레이션 뒤에는 시드가 따라간다(idempotent — 이미 있으면 skip):
#     - 개발의뢰 영카트 앵커 상품 sp-develop-svc (develop:seed-anchor)
#     - SMT 의뢰 주문 영카트 앵커 상품 sp-smt-assy (smartsmt:seed-anchor)
#   sp-develop 첫 배포 체크리스트(스크립트 밖):
#     - 운영 nginx: 로컬 보관본 ops/nginx-live/sites-enabled/centrafab(gitignore, 2026-09-05 /develop 블록·/rnd 제거 반영)을
#       서버 /etc/nginx/sites-enabled/centrafab 에 그대로 올린 뒤 → 7)
#     - 관리자 > AI 설정에서 develop.dev-review · develop.dev-diagram 유스케이스 켜기(기동 시 행만 자동 생성, 기본 꺼짐)
#     - 파일서버 serviceType 'develop' 수용 확인(안 되면 .env DEVELOP_FILE_SERVICE_TYPE 로 바꾸고 8)
#   R&D(rnd) 앱은 2026-08-28 폐지 — apps/rnd 없음.

set -euo pipefail

ROOT="/home/samplepcb/samplepcb-web-platform"
MONO="$ROOT/samplepcb-web-mono-app"

[[ -d "$MONO" ]] || { echo "경로 없음: $MONO"; exit 1; }
cd "$MONO"
# 자기 갱신 뒤 다시 시작할 때(아래 pull)는 처음 실행 때의 HEAD 를 물려받는다 — DB 원복 백업의 기준 커밋.
PRE_DEPLOY_CODE_REF="${PRE_DEPLOY_CODE_REF:-$(git -C "$ROOT" rev-parse HEAD)}"

# ── 헬퍼 ────────────────────────────────────────────────
step()         { printf '\n\033[1;36m▶ %s\033[0m\n' "$*"; }
# 과거 'vue-tsc -b' 빌드가 src/ 에 emit 한 스테일 .js·tsbuildinfo 제거(untracked 만).
# vite 확장자 해석이 .js > .ts 라 옛 .js 가 .ts 를 가려 MISSING_EXPORT 로 빌드가 깨진다.
# 빌드 스크립트는 --noEmit 으로 교정됐지만(bbc3216bf) 서버 작업트리 잔재는 pull 이 못 지움.
clean_stale()  { step "스테일 emit 정리";
  git -C "$ROOT" status --porcelain | sed -n 's/^?? //p' \
    | grep -E '/src/.*\.js$|\.tsbuildinfo$' \
    | while IFS= read -r f; do rm -f "$ROOT/$f" && echo "  삭제: $f"; done || true; }
# 이 스크립트는 실행 중에 자기 자신을 pull 한다. bash 는 함수를 시작할 때 이미 읽어 두므로, 그대로 가면
# 이번 실행은 옛 단계로 돈다(2026-10-22: 빌드에서 뺀 vue-tsc 가 첫 배포에 그대로 돌았다).
# 받은 deploy.sh 가 바뀌었으면 같은 케이스로 한 번만 다시 시작한다.
pull() {
  step "코드 받기"
  local self="$ROOT/deploy.sh" before
  before="$(sha1sum "$self" | cut -d' ' -f1)"
  git -C "$ROOT" pull --ff-only
  if [[ -z "${DEPLOY_REEXEC:-}" && "$(sha1sum "$self" | cut -d' ' -f1)" != "$before" ]]; then
    printf '\ndeploy.sh 가 갱신됐다 — 새 내용으로 케이스 %s 를 다시 시작한다\n' "$choice"
    DEPLOY_REEXEC=1 PRE_DEPLOY_CODE_REF="$PRE_DEPLOY_CODE_REF" exec bash "$self" "$choice"
  fi
  clean_stale; pnpm install --frozen-lockfile
}
gen()          { step "prisma generate";       pnpm --filter api db:generate; }
migrate()      { step "DB 원복 백업 · 변경 확인 · prisma migrate deploy"; pnpm --filter api db:prepare --always-backup --code-ref "$PRE_DEPLOY_CODE_REF"; }
build_api()    { step "sp-api 빌드";           pnpm --filter api build; }
# 정적 빌드는 타입 검사(vue-tsc) 없이 vite build 만 돈다 — vue-tsc 가 web 하나에 약 3.5GB 를 써서
# 다른 서비스가 같이 도는 운영 서버에서는 스왑까지 다 차 빌드가 멈췄다(2026-10-22). vite build 는 약 1.4GB.
# 타입 검사는 푸시 전에 로컬에서: pnpm --filter web typecheck (market·develop 도 같은 이름).
build_web()    { step "sp-vue(web) 빌드";      pnpm --filter web exec vite build; }
build_market() { step "sp-market 빌드";        pnpm --filter market exec vite build; }
build_develop(){ step "sp-develop 빌드";        pnpm --filter develop exec vite build; }
# 마이그레이션 뒤 시드 — 개발의뢰 영카트 앵커 상품(sp-develop-svc). 있으면 skip 이라 매번 돌려도 된다.
seed_develop() { step "개발의뢰 앵커 시드";     pnpm --filter api run develop:seed-anchor; }
# SMT 의뢰 주문 앵커 상품(sp-smt-assy, docs/SMARTSMT_INTEGRATION.md §13). 있으면 skip 이라 매번 돌려도 된다.
seed_smt()     { step "SMT 주문 앵커 시드";     pnpm --filter api run smartsmt:seed-anchor; }
api_restart()  { step "sp-api 재시작";         sudo systemctl restart sp-api; }
api_stop()     { step "sp-api 중단";           sudo systemctl stop sp-api; }
api_start()    { step "sp-api 기동";           sudo systemctl start sp-api; }
php_reload()   { step "php-fpm reload";        sudo systemctl reload php8.1-fpm; }
engine_sync()  { step "sp-engine uv sync";     (cd "$ROOT/samplepcb-parts-engine" && uv sync --frozen); }
engine_restart(){ step "sp-engine 재시작";      sudo systemctl restart sp-engine
  sleep 1; curl -fsS http://127.0.0.1:8400/health >/dev/null && echo "  health OK" || echo "  ⚠ health 실패 — journalctl -u sp-engine 확인"; }
nginx_reload() { step "nginx 검사+reload";     sudo nginx -t && sudo systemctl reload nginx; }

ask_stop() {
  # 마이그레이션 전 sp-api 중단 여부 (기본 N = 무중단)
  read -rp $'\n파괴적 마이그레이션인가요? sp-api 중단하고 진행할까요? [y/N] ' a
  [[ "${a:-N}" =~ ^[Yy]$ ]]
}

# ── 케이스 실행 ─────────────────────────────────────────
case_1() {  # sp-api 만, DB 변경 없음
  pull; build_api; api_restart
}

case_2() {  # sp-api + DB 마이그레이션
  pull
  if ask_stop; then
    api_stop; gen; migrate; seed_develop; seed_smt; build_api; api_start
  else
    gen; migrate; seed_develop; seed_smt; build_api; api_restart
  fi
}

case_3() {  # sp-vue(web) 만 — 정적(nginx 가 즉시 서빙, 재시작 불필요)
  pull; build_web
}

case_4() {  # sp-market 만 — 정적
  pull; build_market
}

case_5() {  # 풀 재배포 (api + web + market + develop + DB)
  pull
  if ask_stop; then
    api_stop; gen; migrate; seed_develop; seed_smt; build_api; build_web; build_market; build_develop; api_start
  else
    gen; migrate; seed_develop; seed_smt; build_api; build_web; build_market; build_develop; api_restart
  fi
}

case_6() {  # sp-php(그누보드) 만 — 파일은 git pull 로 갱신, opcache 비우려 php-fpm reload
  step "코드 받기"; git -C "$ROOT" pull --ff-only
  php_reload
}

case_7() {  # nginx 설정만 reload
  nginx_reload
}

case_8() {  # .env 만 — systemd 는 시작시점 env 고정이라 재시작 필요
  api_restart
}

case_9() {  # sp-develop(개발의뢰) 만 — 정적(nginx 가 즉시 서빙, 재시작 불필요). API·DB 변경이 있으면 2) 또는 5).
  pull; build_develop
}

case_10() {  # sp-engine(Python) 만 — 최초 설치는 ops/systemd/sp-engine.service 머리말 참고
  step "코드 받기"; git -C "$ROOT" pull --ff-only
  engine_sync; engine_restart
}

# ── 메뉴 ────────────────────────────────────────────────
choice="${1:-}"
if [[ -z "$choice" ]]; then
  cat <<'MENU'

배포 케이스를 선택하세요:
  1) sp-api(Node)만          — DB 스키마 변경 없음
  2) sp-api + DB 마이그레이션
  3) sp-vue(web)만           — 정적 빌드
  4) sp-market만             — 정적 빌드
  5) 풀 재배포 (api + web + market + develop + DB)
  6) sp-php(그누보드)만       — git pull + php-fpm reload
  7) nginx 설정 reload
  8) .env만                  — sp-api 재시작
  9) sp-develop(개발의뢰)만   — 정적 빌드
 10) sp-engine(Python)만     — uv sync + 재시작
MENU
  read -rp "번호 [1-10]: " choice
fi

case "$choice" in
  1) case_1 ;;
  2) case_2 ;;
  3) case_3 ;;
  4) case_4 ;;
  5) case_5 ;;
  6) case_6 ;;
  7) case_7 ;;
  8) case_8 ;;
  9) case_9 ;;
  10) case_10 ;;
  *) echo "잘못된 선택: '$choice' (1-10)"; exit 1 ;;
esac

step "완료 — 서비스 상태"
for u in sp-api sp-engine php8.1-fpm nginx mariadb; do
  printf '  %-10s %s\n' "$u" "$(systemctl is-active "$u" 2>/dev/null || true)"
done
