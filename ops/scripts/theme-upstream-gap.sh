#!/usr/bin/env bash
#
# 그누보드를 올린 뒤 테마(sp-lite)가 받지 못한 원본 수정을 찾는다 — 읽기만 한다.
#
# 왜 필요한가: theme/sp-lite 는 원본 theme/basic(일부는 코어 shop · skin)의 화면을 복사해 고친 것이라, `git subtree pull` 이
#   원본을 새로 받아도 우리 사본은 그대로다. 원본이 화면에 토큰을 더하면(회원정보 수정 · 스크랩 …) 우리 화면에서만 처리가 막힌다.
#
# 언제 실행: `git subtree pull` 직후. 결과의 두 묶음을 처리한다(docs/UPSTREAM_SYNC.md §2).
#   덮기   우리 사본이 옛 원본과 같다 → 새 원본을 그대로 복사
#   손으로 우리가 고친 파일이다 → 원본의 바뀐 부분을 옮긴다(git diff <옛> <새> -- <원본 경로>)
# 사용법: ops/scripts/theme-upstream-gap.sh [옛 원본 커밋] [새 원본 커밋]
#         없으면 가장 최근 두 번의 subtree pull 이 받은 원본(커밋 글의 git-subtree-split)을 견준다. gnuboard 리모트를 fetch 해 둬야 한다.
#
set -euo pipefail
cd "$(dirname "$0")/../.."   # 플랫폼 루트

THEME=samplepcb-web/theme/sp-lite
mapfile -t SPLIT < <(git log --format=%B --grep='^git-subtree-dir: samplepcb-web/*$' -2 | sed -n 's/^git-subtree-split: *//p')
OLD="${1:-${SPLIT[1]:?subtree pull 기록이 둘 이상 있어야 합니다}}"
NEW="${2:-${SPLIT[0]}}"
echo "── 원본 $(git log -1 --format='%h' "$OLD") → $(git log -1 --format='%h' "$NEW") 에서 바뀌었는데 테마가 받지 못한 파일 ──"

copy=0; hand=0
while IFS=$'\t' read -r status src; do
  case "$src" in
    theme/basic/*) rel="${src#theme/basic/}" ;;
    # 코어를 바로 복사해 온 화면 — theme/basic 에도 같은 파일이 있으면 그쪽이 원본이다
    shop/*|skin/*|mobile/skin/*) rel="$src"; ! git cat-file -e "$OLD:theme/basic/$src" 2>/dev/null || continue ;;
    *) continue ;;
  esac
  [ -f "$THEME/$rel" ] || continue
  ours="$(tr -d '\r' < "$THEME/$rel" | sha1sum)"
  if [ "$status" != D ] && [ "$ours" = "$(git show "$NEW:$src" | tr -d '\r' | sha1sum)" ]; then continue; fi   # 이미 맞췄다
  note=""; [ "$status" = D ] && note="  (원본은 지웠다)"
  if [ "$ours" = "$(git show "$OLD:$src" | tr -d '\r' | sha1sum)" ]; then echo "  덮기    $rel$note"; copy=$((copy + 1))
  else echo "  손으로  $rel  ← $src$note"; hand=$((hand + 1)); fi
done < <(git -c core.quotepath=false diff --no-renames --name-status --diff-filter=MD "$OLD" "$NEW" -- theme/basic shop skin mobile/skin)
echo "── 덮기 $copy · 손으로 $hand (손으로 옮긴 파일은 계속 나온다 — 옮겼는지는 git diff 로 확인) ──"
