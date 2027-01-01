#!/usr/bin/env bash
#
# 그누보드 코어 "최소 수정(기록된 예외)"이 살아있는지 검사하는 가드.
#
# 왜 필요한가: samplepcb-web/ 은 그누보드 subtree(원본 복사본)라 `git subtree pull` 이
#   원본으로 덮어쓴다. 우리가 부득이 코어에 넣은 한 줄 수정이 **충돌 경고 없이 조용히
#   되돌려질 수 있고**, 그러면 대형 장애(예: 이메일 아이디 회원 전원 로그인 불가)가
#   나는데도 아무도 즉시 알아채지 못한다. 이 스크립트가 그 "조용한 되돌림"을 잡는다.
#
# 언제 실행: `git subtree pull` 직후 반드시. (CI/pre-commit 에 걸어두면 더 안전)
# 실패(exit 1) = 코어 수정이 사라짐 → 아래 안내대로 재적용 후 재실행.
#
# 배경: docs/UPSTREAM_SYNC.md · docs/LEGACY_DB_MIGRATION.md §8
#
set -euo pipefail
cd "$(dirname "$0")/../.."   # 플랫폼 루트

FAIL=0

# assert_contains <설명> <파일(루트 기준)> <있어야 할 고정문자열> <복구 안내>
assert_contains() {
  local desc="$1" file="$2" needle="$3" fix="$4"
  if [ ! -f "$file" ]; then
    echo "  ❌ $desc — 파일 없음: $file"
    FAIL=1
    return
  fi
  if grep -qF -- "$needle" "$file"; then
    echo "  ✅ $desc"
  else
    echo "  ❌ $desc"
    echo "       파일: $file"
    echo "       조치: $fix"
    FAIL=1
  fi
}

echo "── 그누보드 코어 최소 수정 가드 ──"

# ① 이메일 형식 mb_id 로그인: get_member() 문자 필터에 @ . - 허용
#    원본 코어는 [^0-9a-z_] → 이메일 아이디(@·.)를 "없는 회원"으로 거부한다.
#    이 수정이 없으면 레거시 이관 이메일 아이디 회원(수천 명)이 전원 로그인 불가.
assert_contains \
  "get_member 이메일 아이디 허용 (필터 [^0-9a-z_@.\\-])" \
  "samplepcb-web/lib/common.lib.php" \
  '0-9a-z_@' \
  "get_member() 의 mb_id 필터를 [^0-9a-z_] → [^0-9a-z_@.\\-] 로 재적용 (docs/LEGACY_DB_MIGRATION.md §8). 근처에 '[samplepcb 코어 최소 수정]' 주석."

# ② 주문서 전 기기 pc 폼 통일: orderform.php 의 raw is_mobile() → G5_IS_MOBILE
#    sp-lite 테마가 전 기기 pc 를 강제하므로, 원본대로면 실제 폰이 mobile 주문폼으로
#    갈라져 반응형 재디자인(d65e8c689)이 무력화된다.
assert_contains \
  "orderform 전 기기 pc 폼 (is_mobile→G5_IS_MOBILE)" \
  "samplepcb-web/shop/orderform.php" \
  '$is_mobile_order = G5_IS_MOBILE;' \
  "shop/orderform.php 의 \$is_mobile_order 를 is_mobile() → G5_IS_MOBILE 로 재적용 (커밋 d65e8c689 참고)."

# ③ 주문서 본문 sp 커스텀: orderform.sub.php 의 거버 견적·마켓·스마트BOM 건별 렌더
#    (sp_custom_row_it_ids_in seam). 사라지면 견적 주문서가 일반 상품 GROUP BY 로 뭉개져
#    금액·품목 표시가 전부 어긋난다. 상세: extend/sp_quote_cart.extend.php.
assert_contains \
  "orderform.sub sp 커스텀 행 렌더 (sp_custom_row_it_ids_in)" \
  "samplepcb-web/shop/orderform.sub.php" \
  'sp_custom_row_it_ids_in' \
  "shop/orderform.sub.php 의 sp 커스텀 블록(sp_custom_row_it_ids_in 분기 렌더)을 재적용 — git log -p 로 이전 버전 복원."

# ④ 주문 저장 금액 검증 seam: orderformupdate.php 의 sp_order_cart_count_sql
#    (다중 PCB 주문 결제 금액 일치 — 커밋 de6c73599). 사라지면 다중 견적 주문이
#    "주문금액이 상이함" 으로 전부 결제 실패한다. pc·mobile 두 파일 모두.
assert_contains \
  "orderformupdate 금액 검증 seam (sp_order_cart_count_sql, pc)" \
  "samplepcb-web/shop/orderformupdate.php" \
  'sp_order_cart_count_sql' \
  "shop/orderformupdate.php 의 sp_order_cart_count_sql seam 을 재적용 (커밋 de6c73599 참고)."

assert_contains \
  "orderformupdate 금액 검증 seam (sp_order_cart_count_sql, mobile)" \
  "samplepcb-web/mobile/shop/orderformupdate.php" \
  'sp_order_cart_count_sql' \
  "mobile/shop/orderformupdate.php 의 sp_order_cart_count_sql seam 을 재적용 (커밋 de6c73599 참고)."

# ⑤ 이관 회원의 옛 비밀번호: 코어의 로그인 훅과 거기에 건 우리 파일
#    5.6.37 이 코어의 옛 MySQL 해시 처리를 없앴다. 훅이나 파일이 사라지면 이관 회원이 전원 로그인 불가.
assert_contains \
  "로그인 직전 훅 (member_login_check_before)" \
  "samplepcb-web/bbs/login_check.php" \
  "run_event('member_login_check_before', \$mb_id);" \
  "코어가 훅을 없앴다면 extend/sp_legacy_password.extend.php 를 다른 훅(login_check_need_not_password 등)으로 옮길 것 (docs/LEGACY_DB_MIGRATION.md §8)."

assert_contains \
  "옛 비밀번호 바꿔 저장 (sp_legacy_password_upgrade)" \
  "samplepcb-web/extend/sp_legacy_password.extend.php" \
  "add_event('member_login_check_before', 'sp_legacy_password_upgrade'" \
  "extend/sp_legacy_password.extend.php 를 git log 에서 되살릴 것."

# ⑥ G5_DOMAIN: 웹서버가 사이트마다 넘기는 값을 읽는 한 줄. 사라지면 비밀번호 찾기 · 인증 메일이 조용히 나가지 않는다.
assert_contains \
  "config.php G5_DOMAIN 이 SP_G5_DOMAIN 을 읽음" \
  "samplepcb-web/config.php" \
  "define('G5_DOMAIN', isset(\$_SERVER['SP_G5_DOMAIN'])" \
  "config.php 의 G5_DOMAIN 줄을 재적용 (docs/UPSTREAM_SYNC.md §3)."

# ⑦ css · js 버전 값: 원본은 5.6.36 에서 이 파일을 없앴다. 우리 테마 · spcb/pages 가 쓰므로 없으면 PHP 8 에서 전 화면이 오류로 멈춘다.
assert_contains \
  "G5_CSS_VER · G5_JS_VER 정의 (version.extend.php)" \
  "samplepcb-web/extend/version.extend.php" \
  "define('G5_CSS_VER'" \
  "extend/version.extend.php 를 우리 것으로 되살릴 것(subtree pull 충돌 때 삭제를 고르지 말 것)."

# ⑧ 이메일 아이디 가입 · 정보 수정: valid_mb_id() 문자 필터에 @ . - 허용. 원본이면 신규 가입이 막히고
#    이메일 아이디 회원이 회원정보를 수정하지 못한다.
assert_contains \
  "valid_mb_id 이메일 아이디 허용 (필터 [^0-9a-z_@.\\-])" \
  "samplepcb-web/lib/register.lib.php" \
  '0-9a-z_@' \
  "valid_mb_id() 의 필터를 [^0-9a-z_] → [^0-9a-z_@.\\-] 로 재적용 (docs/LEGACY_DB_MIGRATION.md §8). 근처에 '[samplepcb 코어 최소 수정]' 주석."

# ⑨ 가입 처리기의 훅: 이메일 아이디 · 회사 정보 · 서류를 검사하고 저장한다(extend/sp_register_join.extend.php).
#    사라지면 회사 정보와 서류가 저장되지 않은 채 가입된다.
for hook in register_form_update_before register_form_update_valid register_form_update_after; do
  assert_contains \
    "회원가입 처리 훅 ($hook)" \
    "samplepcb-web/bbs/register_form_update.php" \
    "run_event('$hook'" \
    "코어가 훅을 없앴다면 extend/sp_register_join.extend.php 를 다른 훅으로 옮길 것 (docs/FIGMA_PAGES.md 회원가입 정보 입력)."
done

# ⑩ 만 14세 이상 확인: 약관동의 다음 화면으로 넘기기 전에 서버가 본다. 훅이 사라지면 확인 없이 조용히 넘어간다.
assert_contains \
  "회원가입 정보 입력 앞 훅 (register_form_before)" \
  "samplepcb-web/bbs/register_form.php" \
  "run_event('register_form_before');" \
  "코어가 훅을 없앴다면 extend/sp_register_agree.extend.php 를 다른 훅으로 옮길 것 (docs/FIGMA_PAGES.md 회원가입 약관동의)."

# (앞으로 다른 코어 최소 수정이 생기면 위 형식으로 assert_contains 를 추가한다.)

if [ "$FAIL" -ne 0 ]; then
  echo "── ❌ 가드 실패: 위 코어 수정이 사라졌습니다. 재적용 후 다시 실행하세요. ──" >&2
  exit 1
fi
echo "── ✅ 전부 통과 ──"
echo "다음: ops/scripts/theme-upstream-gap.sh 로 테마가 받지 못한 원본 수정을 찾는다 (docs/UPSTREAM_SYNC.md §2)"
