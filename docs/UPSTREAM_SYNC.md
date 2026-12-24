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

- `--squash`: 그누보드 전체 이력을 끌어오지 않고 변경분만 1커밋으로 압축 병합.
- **충돌은 `samplepcb-web/` 안에서 내가 코어를 직접 수정한 파일에서만** 발생한다(= 코어 비수정 원칙을 지키면 거의 무충돌).
- 작업 트리가 깨끗해야 한다(uncommitted 변경 없을 것).

## 3. 절대 규칙

- ❌ `gnuboard` 리모트로 **push 금지**(no_push + pre-push 훅 3중 차단). 그누보드 갱신은 오직 `subtree pull`.
- ❌ `samplepcb-web/` 코어(`bbs/`,`lib/`,`adm/`,`shop/`, 루트 `*.php`) 직접 수정 최소화. 수정 시 `// [samplepcb]` 주석 **+ `ops/scripts/check-core-patches.sh` 가드에 검사 한 줄 등록**(pull 때 조용히 사라지는 것 방지).
- ❌ `samplepcb-web/config.php` 수정 금지(`G5_DOMAIN=''` 유지). https 는 `proxy_fix.php`(auto_prepend)로.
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

`samplepcb-web/extend/sp_order_guard.extend.php`(주문의 품목 · 금액 검사, `docs/SMARTSMT_INTEGRATION.md` §29.10 · §29.11)는 코어의 훅 `sql_query_after` 로 `shop/orderformupdate.php` 의 "카트 줄을 주문으로 옮기는 문장"을 알아보고, `common_header` · `tail_sub` 훅으로 주문서(`form id="forderform"`)에 숨은 칸을 싣는다. 코어가 이것들을 바꾸면 **조용히 걸리지 않는다**(주문은 그대로 된다). 올린 뒤 `cd samplepcb-web-mono-app/e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-checkout` 가 통과하는지 본다.

## 6. 카드 결제를 켜기 전에 — 5.6.54 이상으로 올린다

지금 판(5.6.31)의 `shop/cancel_pg.inc.php` 는 첫 줄이 `if (!defined('G5_IS_SHOP')) exit;` 인데 그 상수를 정의하는 곳이 없다. 그래서 **승인된 결제의 자동 취소가 한 번도 불리지 않는다** — 포인트 부족 · 금액 불일치 · 주문 저장 실패로 접히는 주문의 카드 승인이 그대로 남는다(2026-12-25 실측). 원본은 5.6.54 에서 고쳤고, 그 뒤 승인된 거래번호와 같을 때만 취소하는 보안 수정(KVE-2026-3784)이 더 있다. 운영은 무통장만 켜져 있어(`de_card_use=0`) 지금은 해가 없다.

1. §2 대로 그누보드를 올린다(2026-12-25 원본은 5.6.68).
2. KCP 시험 결제(`de_card_test=1`)로 ① 승인된 주문 ② 승인 뒤 접힌 주문의 자동 취소를 PG 상점관리자에서 확인한다.
3. 그다음에 `de_card_use` 를 켠다.

## 7. 새 클론에서 1회 셋업

```bash
git remote add gnuboard https://github.com/gnuboard/gnuboard5.git
git remote set-url --push gnuboard no_push
git config core.hooksPath .githooks
```

## 6. 새 버전 확인

- sir.kr 자료실(`https://sir.kr/boards/g5_pds`) / GitHub `gnuboard/gnuboard5` master.
- 받을 게 있는지: `git fetch gnuboard master && git log --oneline samplepcb-web..gnuboard/master`  *(주: subtree 라 직접 비교는 제한적 — 보통 그냥 subtree pull 후 충돌로 판단)*
