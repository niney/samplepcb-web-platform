# 순정(그누보드5/영카트) 갱신 — subtree 방식

이 프로젝트는 **단일 repo**(`samplepcb-web-platform`)이고, 그누보드5/영카트 코어는 `samplepcb-web/` 에 **git subtree** 로 들어와 있다. 코어를 직접 수정하지 않고(커스텀은 `extend/`·별도 모노레포), 공식 패치를 subtree 로 받아 최신 유지한다.

---

## 1. 구조 / 리모트

```
samplepcb-web-platform/          ← 단일 git repo
├── samplepcb-web/               ← gnuboard5 subtree (prefix)
├── samplepcb-web-mono-app/      ← Vue+Node 모노레포 (일반 서브폴더)
└── ops/

remotes:
  origin   = github.com/niney/samplepcb-web-platform   (push 대상)
  gnuboard = github.com/gnuboard/gnuboard5  (subtree 소스, push 차단)
```

- 그누보드 코어는 `samplepcb-web/` 아래에만 있다. `master`(5.6.x 보안 라인)를 추적한다.
- 구 `youngcart5`(2021 archived)는 사용 금지.

## 2. 패치 받기 (최신 유지)

```bash
cd samplepcb-web-platform               # 단일 repo 루트
git fetch gnuboard master
git subtree pull --prefix=samplepcb-web gnuboard master --squash
```

**⚠ pull 직후 필수 — 코어 최소 수정 가드 실행:**

```bash
ops/scripts/check-core-patches.sh
```

subtree pull 은 우리가 코어에 넣은 "기록된 예외" 한 줄 수정을 **충돌 경고 없이 조용히 되돌릴 수 있다**(그누보드가 그 줄 근처를 안 건드리면 충돌이 안 나고 그냥 원본으로 덮어써짐). 이 가드가 그 "조용한 되돌림"을 잡는다. 실패(exit 1) 하면 안내대로 재적용 후 재실행하라. 배경: `docs/LEGACY_DB_MIGRATION.md §8` — 이 수정이 없으면 이메일 형식 아이디로 이관된 회원 수천 명이 **전원 로그인 불가**가 된다.

**⚠ 그다음 — 테마가 받지 못한 원본 수정 찾기:**

```bash
ops/scripts/theme-upstream-gap.sh
```

`theme/sp-lite` 는 원본 화면을 복사해 고친 것이라 pull 이 새 원본을 받아도 **우리 사본은 그대로다.** 원본이 처리 페이지에 토큰 검사를 더하면(회원정보 수정 · 스크랩 · 비밀번호 재설정) 우리 화면에서만 막힌다. 「덮기」는 새 원본을 그대로 복사하고, 「손으로」는 원본의 바뀐 부분을 우리 화면에 옮긴다.

**⚠ DB 가 함께 바뀐다** — 5.6.37 부터 원본은 DB 변경을 `migrations/*.sql` 로 준다. 배포하면 관리자 「환경설정 → DB업그레이드」에서 **[전체 마이그레이션 실행]** 을 누른다(최고관리자). 되돌리기가 없으므로 백업이 먼저다. 이력은 `g5_migrations` 표에 남는다.

- 작업은 **별도 작업 폴더**(`git worktree add .tmp/g5-sync/wt -b chore/gnuboard-x.y.z`)에서 한다 — 로컬 사이트가 이 폴더를 그대로 보여 주므로, main 에서 바로 받으면 DB 를 올리기 전까지 로컬 주문이 멈춘다.
- `--squash`: 그누보드 전체 이력을 끌어오지 않고 변경분만 1커밋으로 압축 병합.
- **충돌은 `samplepcb-web/` 안에서 내가 코어를 직접 수정한 파일에서만** 발생한다(= 코어 비수정 원칙을 지키면 거의 무충돌).
- 작업 트리가 깨끗해야 한다(uncommitted 변경 없을 것).

## 3. 절대 규칙

- ❌ `gnuboard` 리모트로 **push 금지**(no_push + pre-push 훅 3중 차단). 그누보드 갱신은 오직 `subtree pull`.
- ❌ `samplepcb-web/` 코어(`bbs/`,`lib/`,`adm/`,`shop/`, 루트 `*.php`) 직접 수정 최소화. 수정 시 `// [samplepcb]` 주석 **+ `ops/scripts/check-core-patches.sh` 가드에 검사 한 줄 등록**(pull 때 조용히 사라지는 것 방지).
- ❌ `samplepcb-web/config.php` 수정 금지. https 는 `proxy_fix.php`(auto_prepend)로. **예외 한 줄 — `G5_DOMAIN`**: 5.6.37 부터 비밀번호 찾기 · 인증 메일은 이 값이 있어야 나간다. 한 폴더를 여러 주소(new · centrafab · www)가 같이 쓰므로 주소를 적지 않고, 웹서버가 사이트마다 넘기는 `SP_G5_DOMAIN` 을 읽는다.
  - 운영: nginx 의 PHP location 두 곳(`/spcb/` 안 · 일반)에 `fastcgi_param SP_G5_DOMAIN https://주소;`. 주소가 여럿인 사이트는 `map $host` 로 **아는 주소만** 넘긴다(Host 를 그대로 쓰면 메일 링크를 남이 바꿀 수 있다). 로컬: `samplepcb-web/.htaccess` 의 `SetEnvIf Host`.
  - 값이 없으면 전과 같다(화면은 되고 메일만 안 나간다 — PHP 오류 로그에 `[g5 security mail]`). **새 주소로 사이트를 열 때 이 줄을 같이 넣는다.**
- ✅ 커스텀: `samplepcb-web/extend/`·`plugin/`·별도 스킨/테마, 신규 기능은 `samplepcb-web-mono-app`.
- ✅ 비밀값은 `samplepcb-web/data/dbconfig.php`(gitignore).

## 4. 충돌/롤백

```bash
# subtree pull 중 충돌: 해당 파일 수동 병합 후
git add <파일> && git commit
# 잘못됐으면(머지 전 상태로)
git reset --hard ORIG_HEAD
```

## 5. 올린 뒤 확인할 것 — 코어의 훅에 기대는 파일

- `samplepcb-web/extend/sp_legacy_password.extend.php` — 이관 회원(옛 MySQL 해시)의 첫 로그인. 코어의 `member_login_check_before` 훅(bbs/login_check.php)에 건다. 훅이 사라지면 **이관 회원이 아무도 로그인하지 못한다**(5.6.37 이 코어의 옛 해시 처리를 없앴다). 가드가 훅과 파일을 본다.
- `samplepcb-web/extend/sp_site_domain.extend.php` — `G5_DOMAIN` 을 채우면 로그인 링크의 돌아갈 주소가 두 번째 값부터 잘리는 것을 되돌린다(common.php 의 `$urlencode`).

`samplepcb-web/extend/sp_order_guard.extend.php`(주문의 품목 · 금액 검사, `docs/SMARTSMT_INTEGRATION.md` §29.10 · §29.11)는 코어의 훅 `sql_query_after` 로 `shop/orderformupdate.php` 의 "카트 줄을 주문으로 옮기는 문장"을 알아보고, `common_header` · `tail_sub` 훅으로 주문서(`form id="forderform"`)에 숨은 칸을 싣는다. 코어가 이것들을 바꾸면 **조용히 걸리지 않는다**(주문은 그대로 된다). 올린 뒤 `cd samplepcb-web-mono-app/e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-checkout` 가 통과하는지 본다.

## 6. 카드 결제를 켜기 전에 — 5.6.54 이상으로 올린다

5.6.53 까지의 `shop/cancel_pg.inc.php` 는 첫 줄이 `if (!defined('G5_IS_SHOP')) exit;` 인데 그 상수를 정의하는 곳이 없다. 그래서 **승인된 결제의 자동 취소가 한 번도 불리지 않는다** — 포인트 부족 · 금액 불일치 · 주문 저장 실패로 접히는 주문의 카드 승인이 그대로 남는다(2026-12-25 실측). 원본은 5.6.54 에서 고쳤고, 그 뒤 승인된 거래번호와 같을 때만 취소하는 보안 수정(KVE-2026-3784)이 더 있다. 운영은 무통장만 켜져 있어(`de_card_use=0`) 지금은 해가 없다.

1. 운영이 5.6.54 이상인지 본다(`samplepcb-web/version.php`) — 5.6.68 로 올리는 작업은 §9.
2. KCP 시험 결제(`de_card_test=1`)로 ① 승인된 주문 ② 승인 뒤 접힌 주문의 자동 취소를 PG 상점관리자에서 확인한다.
3. 그다음에 `de_card_use` 를 켠다.

## 7. 새 클론에서 1회 셋업

```bash
git remote add gnuboard https://github.com/gnuboard/gnuboard5.git
git remote set-url --push gnuboard no_push
git config core.hooksPath .githooks
```

## 8. 새 버전 확인

- sir.kr 자료실(`https://sir.kr/boards/g5_pds`) / GitHub `gnuboard/gnuboard5` master.
- 받을 게 있는지: `git fetch gnuboard master && git log --oneline samplepcb-web..gnuboard/master`  *(주: subtree 라 직접 비교는 제한적 — 보통 그냥 subtree pull 후 충돌로 판단)*

## 9. 5.6.31 → 5.6.68 (2026-12-27) — 우리에게 걸린 것과 배포 순서

원본 커밋 259개 · 파일 805개, 보안 수정이 수십 건이다. 충돌은 `extend/version.extend.php` 하나였지만(원본이 5.6.36 에서 없앤 파일 — 우리 것을 남겼다) **받기만 하면 조용히 깨지는 것**이 더 많았다.

| 깨지던 것 | 까닭 | 처리 |
|---|---|---|
| 이관 회원 로그인 | 코어가 옛 MySQL 해시를 더는 받지 않는다(로컬 6,402명 중 6,310명) | `extend/sp_legacy_password.extend.php` |
| 모든 주문 저장 | `g5_shop_order` 의 새 칸 `od_kcp_site_cd` · `od_lg_mid` 가 없으면 실패 | 배포 전에 두 칸만 미리 넣는다(아래 2) |
| 비밀번호 찾기 · 인증 메일 | `G5_DOMAIN` 이 비면 보내지 않는다 | `SP_G5_DOMAIN`(§3) |
| 회원정보 수정 · 비밀번호 재설정 · 스크랩 | 테마 사본에 새 토큰이 없다 | 테마 55개를 맞췄다(35개 덮기 · 20개 손으로) |
| `tests/` `docs/` `migrations/` `tools/` 가 웹에 열림 | 원본은 Apache `.htaccess` 로만 막는다 | nginx `deny` |

없어진 기능: 현재접속자 화면 · KCB 본인확인 · 네이버 신디케이션 · 네이버페이 직접 연동 · 관리자 phpinfo. 우리가 쓰던 것은 플로팅 패널의 현재접속자 링크뿐이라 지웠다. 세션 쿠키 기본값이 `SameSite=Lax` 가 됐다 — 우리 연동(거버 뷰어 · SmartSMT)은 모두 같은 `samplepcb.co.kr` 이라 그대로 된다.

### 배포 순서 (서버)

**2026-12-27 20:26 배포했다**(`7d05b6e32`). DB업그레이드는 20:27:02 에 39건 모두 성공. 배포 직전의 `g5_*` 표 67개 백업은 `/var/lib/claude-ops/jobs/138/backup.sql.gz`(root 만), 고치기 전 nginx 파일은 `/etc/nginx/backup-g5-5668-*/`. 손님 화면 49개(new · centrafab)와 관리자 · 회원 화면 73개를 열어 오류가 없는 것을 확인했다.

0. **메일인증 사용 여부를 먼저 본다** — 관리자 「환경설정 → 기본환경설정」의 **메일인증 사용**. 켜져 있으면 새 판은 최고관리자가 처음 접속한 날 **인증하지 않은 회원을 자동 탈퇴 처리**하고 「회원탈퇴후 삭제일」(서버 30일) 뒤에 지운다. 켜져 있으면 끄고 진행한다. **2026-12-27 확인: 운영은 꺼져 있다**(배포가 늦어지면 다시 볼 것).
1. **백업** — `g5_*` 표 전부. DB업그레이드는 되돌릴 수 없다.
2. **두 칸을 미리 넣는다** — 코드를 올린 뒤 DB업그레이드를 누르기까지 주문이 멈추지 않게. 옛 코드는 이 칸이 있어도 그대로 돈다. DB업그레이드는 "없을 때만" 넣으므로 겹치지 않는다.
   ```sql
   SET SESSION sql_mode='';   -- 이 줄이 없으면 옛 날짜 기본값(0000-00-00) 때문에 거절되는 서버가 있다
   ALTER TABLE g5_shop_order
     ADD COLUMN IF NOT EXISTS od_kcp_site_cd varchar(5) NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS od_lg_mid varchar(104) NOT NULL DEFAULT '';
   ```
3. **nginx** — 서버에서 `ops/server/nginx-g5-5668.sh` 를 sudo 로 실행한다(세 사이트에 줄을 더하고 검사 → 다시 읽기, 검사에 실패하면 되돌린다). 코드보다 먼저 해도 해가 없다. 코드를 받기 전이라 원격에서 꺼내 실행한다:
   ```bash
   cd /home/samplepcb/samplepcb-web-platform && git fetch -q && git show origin/main:ops/server/nginx-g5-5668.sh | sudo bash
   ```
4. **`git pull`** — PHP 는 그 순간 배포된다. sp-node · Vue 는 바뀐 것이 없어 빌드하지 않는다.
5. **곧바로** 관리자 「환경설정 → DB업그레이드 → [전체 마이그레이션 실행]」. 39건, 로컬 실데이터로 2초가 걸렸고 기존 값은 `g5_content.co_seo_title` 말고 바뀌지 않았다.
6. **확인** — ① 이관 회원 로그인 ② 비밀번호 찾기 메일의 링크 ③ 견적 → 주문 → 관리자 입금확인 ④ SmartSMT 로그인 연동.

**네이버 로그인은 콜백 주소를 등록한 뒤 기존 회원 계정으로 한 번 볼 것** — 2026-12-27 현재 `new.samplepcb.co.kr` 에서는 네이버 · 구글 로그인이 원래 되지 않는다(두 곳에 이 주소의 콜백이 등록돼 있지 않아 첫 화면에서 막힌다). 그래서 이번 배포로 나빠질 것은 없다. **`www.samplepcb.co.kr` 로 전환하면 따로 등록하지 않아도 된다** — 옛 사이트와 앱 번호(client id)가 같고 콜백 주소도 같은 모양(`https://www.samplepcb.co.kr/plugin/social/?hauth.done=naver`)이며, 그 주소는 이미 등록돼 있다(2026-12-27 네이버 · 구글 로그인 화면까지 열어 확인). 전환 날의 확인 항목은 `docs/LEGACY_DB_MIGRATION.md` §7-B. 전환 날 볼 것은 이것이다: 원본이 회원 정보를 받는 주소를 `nidlogin/nid/getUserProfile.xml` 에서 `openapi.naver.com/v1/nid/me` 로 바꿨고 원본도 실제 로그인은 시험하지 않았다. 우리 네이버 회원(약 3천 명)은 옛 주소가 준 숫자 `id` 로 이어져 있어, 새 주소가 다른 값을 주면 기존 회원이 새 가입 화면으로 간다. 그러면 `plugin/social/Hybrid/Providers/Naver.php` 의 주소만 옛 것으로 되돌린다. 카카오 · 구글은 받는 주소와 식별값이 그대로다.

**되돌리기** — 코드만 배포 전 커밋으로 되돌리면 된다. DB 는 올린 채 두어도 옛 코드의 주문 · 로그인 · 관리자 화면이 그대로 돌았다(2026-12-27 로컬 실데이터 사본으로 확인).

### 시험한 것 (2026-12-27, 로컬 실데이터 사본 · 분리 환경)

옛 판과 새 판에 같은 데이터를 물려 손님 · 회원 · 관리자로 주소 251개를 열어 견줬다(새 PHP 오류 0). 가입 · 정보 수정 · 비밀번호 찾기 메일 · 스크랩 · 글 · 1:1 문의 · 쪽지 · 배송지 · 탈퇴 · 관리자 주문 상태 변경은 실제로 내 봤다. 새 장바구니 검증은 옵션 16,945행인 `sp-pcb-std` 에서도 28ms · 22MB 다. 관리자(`/adm`) 화면은 최고관리자일 때 저장소 점검 조회가 하나 늘어 서버 기준 약 30ms 길어진다.

**원래 느린 두 화면** — `/shop/list.php` · `/shop/search.php` 는 운영에서 8초쯤 걸린다. 코어 `is_soldout()` 이 `sp-pcb-std` 의 옵션 17,071개를 하나씩 조회해서이고 5.6.31 과 같은 코드다. 고객은 장바구니의 「쇼핑 계속하기」로 앞 화면에 들어갈 수 있다(theme/sp-lite/shop/cart.php). 고치지 않았다.
