# 운영 서버 Claude 읽기 접속 (claude 계정)

> 2026-12-17 신설. Claude Code 가 운영 서버(new.samplepcb.co.kr, 175.126.38.180)에 **직접 붙어 조회**하기 위한 상시 환경.
> 원칙: **안전은 서버 권한이 지킨다**(계정에 쓰기 권한이 아예 없다). Claude 의 운영 규칙은 그다음 겹이다.
> 바꾸는 일은 사용자가 허락한 것만 — 하나씩 승인하기 §9, 몇 시간 열어 두기 §10(2026-12-23).
> 설치·해지 = `ops/server/claude-access-setup.sh` · `ops/server/claude-access-revoke.sh`.

## 1. 구조

| 겹 | 내용 |
|---|---|
| SSH | 전용 키 1개(`~/.ssh/claude_samplepcb_ed25519`)만. `authorized_keys` 에 `command="/usr/local/sbin/claude-ssh-exec",restrict` — 셸·pty·포트 포워딩·에이전트 없음, 명령은 한 줄씩, **모든 명령이 journal(`claude-ssh`)에 기록**되고 `nice`·`ionice` 로 낮게 돈다. 비밀번호 로그인 불가(`*`). `authorized_keys`·`.ssh`·홈은 root 소유라 Claude 가 못 바꾼다. |
| 파일 | 리포는 원래 권한대로 **읽기만**. 앱 홈에 claude 의 '지나가기(x)'만 ACL 로 준다. 다음은 claude 에게 `---` ACL: `.env*`(예시 제외)·`secret.php`·`samplepcb-web/data`(업로드·세션·`dbconfig.php`)·덤프/키 파일·`.tmp`·아무나 쓰기 가능한 곳·앱 홈의 리포 밖 항목(점파일 등). 앱 파일 내용·권한 비트는 안 바뀐다. |
| DB | `claude@localhost` — **소켓 인증**(비밀번호 없음, 서버 안의 OS 계정 claude 만), **SELECT 만**, 문장 30초·연결 3개. 열 이름 규칙으로 **비밀번호·비밀·토큰·API/PG 키·연락처(휴대폰·전화·이메일·주소·생년월일·계좌)** 열은 빼고 열 단위로 허용, key/value 표(`sp_config`)는 가린 보기 `claude_ro.sp_config` 로. 뺀 목록 = 서버 `/etc/claude-access/db-excluded.txt`. |
| 로그 | 로그 그룹(adm·systemd-journal)에 넣지 않는다 — 로그엔 매직 링크 토큰·쿠키가 섞인다. 대신 `sudo -n sp-logs` 가 **가린 채** 보여 준다. |
| 비밀값 | 값은 못 본다. `sudo -n sp-secret-fingerprint` 가 키 이름·있음·길이·지문(sha256 앞 8자리)만, 공개 설정(URL·HOST·PORT 등)만 값. JWT 비밀 Node↔PHP·DB 비밀번호 Node↔그누보드 **짝 대조**. |
| sudo | 위 도구 셋만(`sp-secret-fingerprint`·`claude-access-refresh` 인자 없음, `sp-logs` 인자는 도구가 검사). 그 밖의 sudo 없음. cron·at 금지. |

### 서버에 생기는 것

`/etc/claude-access/`(config·deny.list·db-excluded.txt·state) · `/usr/local/sbin/{claude-ssh-exec,claude-access-refresh,sp-secret-fingerprint,sp-logs}` · `/usr/local/bin/claude-selfcheck` · `/etc/sudoers.d/claude-access` · 계정 `claude`(홈 `/home/claude`, 쓰기는 `~/work` 뿐) · DB 계정 `claude@localhost` · DB `claude_ro`(보기 1개). **sshd 설정·서비스·앱 DB 스키마는 건드리지 않는다.**

## 2. OS 가 못 막는 틈 — 규칙으로 지킨다

1. **로컬 HTTP 호출** — claude 도 서버 안에서 `curl 127.0.0.1:3333` 을 할 수 있다(무인증 `/api/svc` 포함). → **GET 만, 그것도 health·조회용만**. POST/PUT/DELETE 금지.
2. **이름 규칙에 안 걸리는 비밀** — JSON 열 안의 값, 이름이 평범한 열. → 고객 데이터는 필요한 열만 고르고, 출력에 개인정보·토큰이 보이면 그 줄을 옮겨 적지 않는다.
3. **비밀 파일을 새로 만들거나 덮어쓰면(rename) ACL 이 사라진다** — `claude-selfcheck` 가 "읽히는 비밀 파일"로 잡는다 → `sudo -n /usr/local/sbin/claude-access-refresh`.
4. **새 마이그레이션 뒤 새 표·열은 권한이 없다** — selfcheck 가 잡는다 → 같은 refresh.
5. nginx 접근 로그의 IP 는 가리지 않는다 → 목록째 옮기지 않는다.

## 3. Claude 운영 규칙

- 접속하면 **먼저 `ssh sp-prod claude-selfcheck`**. ✗ 가 있으면 조회 전에 사용자에게 알린다.
- 조회는 바로 한다. **쓰기(재시작·`migrate deploy`·`git pull`·`.env` 수정·파일 변경)는 명령을 제시하고 사용자가 `samplepcb` 계정으로 실행**한다(계정에 권한 자체가 없다). §9 의 도구가 설치돼 있으면 요청으로 올리고, 사용자가 승인한 것만 실행한다. 사용자가 열어 둔 동안(§10)에는 바로 하되 **중요한 일은 먼저 설명하고 여쭌다**.
- ⚠ 운영 리포는 그대로 서비스 중이다 — `git pull` 은 PHP 를 **즉시 배포**한다. 서버에 파일을 옮길 땐 pull 대신 SFTP·붙여넣기, 또는 `git fetch` 뒤 `git show origin/main:<경로> > /tmp/…`(작업 트리를 안 바꿈).
- 부분 허용 표에는 `SELECT *` 가 안 된다(권한 오류) — 열을 고른다. 뺀 열 목록: `ssh sp-prod cat /etc/claude-access/db-excluded.txt`.
- Claude Code 의 Bash 샌드박스는 바깥 22번을 막는다 → ssh 는 샌드박스 밖에서 실행.

## 4. 자주 쓰는 명령

```bash
ssh sp-prod claude-selfcheck                                    # 자기 점검(배포 커밋·서비스 상태 포함)
ssh sp-prod 'sudo -n /usr/local/sbin/sp-logs api 300 2h'        # sp-api 로그(가림) — api|engine|php|nginx-error|nginx-access|audit
ssh sp-prod 'sudo -n /usr/local/sbin/sp-secret-fingerprint'     # .env·secret.php·dbconfig.php 지문·짝 대조
ssh sp-prod "mysql samplepcb -e \"SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 5\""
ssh sp-prod "mysql -e 'SELECT * FROM claude_ro.sp_config'"      # sp_config(가린 보기)
ssh sp-prod 'git -C /home/samplepcb/samplepcb-web-platform --no-optional-locks log -5 --oneline'
ssh sp-prod 'sudo -n /usr/local/sbin/claude-access-refresh'     # 새 마이그레이션·새 .env 뒤 권한 다시 계산
ssh sp-prod 'sudo -n /usr/local/sbin/sp-logs audit 50'          # Claude 가 실행한 명령 기록
```

## 5. 설치 (사용자, 한 번)

1. 서버로 `ops/server/claude-access-setup.sh` 를 옮긴다(SFTP 등 — `git pull` 금지, §3).
2. 서버에서: `command -v setfacl || sudo NEEDRESTART_MODE=l apt install -y acl` → `sudo bash claude-access-setup.sh '<공개키 한 줄>'`
   - ⚠ `NEEDRESTART_MODE=l` 없이 apt 를 돌리면 needrestart 가 **운영 서비스를 자동 재시작**한다(2026-12-17 실제: mariadb·nginx·php-fpm·sp-engine·elasticsearch·ollama·xpse 재시작 — 안내 누락).
   - 공개키 = 이 PC `~/.ssh/claude_samplepcb_ed25519.pub`.
3. 출력 끝의 **서버 지문**(`ssh-keygen -lf …`)을 Claude 에게 준다 → Claude 가 받은 호스트 키와 대조해 `~/.ssh/known_hosts_sp_prod` 에 고정한다(그 전엔 `StrictHostKeyChecking yes` 라 접속하지 않는다).
4. Claude 가 `claude-selfcheck` 와 쓰기·비밀 읽기 실패를 확인하고 결과를 이 문서 §8 에 적는다.
- 다시 돌려도 된다(키 교체·도구 갱신). 출력의 ⚠ 는 바꾸지 않고 알리기만 한 것이다.

## 6. 해지

서버에서 `sudo bash claude-access-revoke.sh` — 접속 끊기 → claude ACL 걷기 → DB 계정·`claude_ro` 삭제 → sudoers·도구 삭제 → 계정·홈 삭제.
이 PC: `~/.ssh/config` 의 `Host sp-prod` 블록과 `~/.ssh/claude_samplepcb_ed25519*`·`known_hosts_sp_prod` 삭제.

## 7. 서버 SSH 키 교환 (2026-12-17 발견 → 같은 날 사용자 조치, 지금은 최신 방식으로 협상된다)

서버 sshd(OpenSSH 8.9p1 Ubuntu)가 키 교환으로 **`diffie-hellman-group1-sha1` 하나만** 내놓는다(1024비트 DH + SHA-1 — OpenSSH 가 기본으로 끈 약한 방식).
최신 클라이언트는 기본으로 접속을 거절한다(`no matching key exchange method found`). Claude 도 마찬가지.

- 권장: `/etc/ssh/sshd_config`(또는 `sshd_config.d/*.conf`)의 `KexAlgorithms diffie-hellman-group1-sha1` 줄을 지운다(기본값 = curve25519·sntrup761 등).
  예전 클라이언트가 이 방식을 꼭 써야 하면 지우는 대신 `KexAlgorithms +diffie-hellman-group1-sha1` 로 바꾼다(기본값에 덧붙임 — 새 클라이언트도 붙는다).
- 반영: `sudo sshd -t && sudo systemctl reload ssh` — **지금 열린 SSH 창은 닫지 말고** 새 창으로 로그인을 먼저 확인한다.
- 대안(비권장): Claude 쪽 설정에 `KexAlgorithms +diffie-hellman-group1-sha1` — 약한 키 교환을 그대로 쓰게 된다.

## 8. 검증 기록

- 2026-12-17 로컬(MariaDB 10.4, 같은 스키마 174표): 권한 SQL → GRANT 173문(전체 125·열 단위 48), 뺀 표 `sp_config` 1개(가린 보기로 대체).
  임시 계정으로 14항목 확인 — 쓰기·`mb_password`·`od_hp`·`de_kcp_site_key`·`sp_mail_log.body`·원본 `sp_config`·`magicToken`·부분 허용 표 `SELECT *` **거부**,
  `mb_id`·`answerKey`·`sp_ai_job`·`sp_mail_log` 머리·`_prisma_migrations` **허용**, `SHOW GRANTS` 는 SELECT 만. 임시 계정·DB 는 지웠다.
- 같은 날 도구 검증: `sp-secret-fingerprint` 가짜 리포에서 비밀 7종이 출력에 안 나옴·URL 비밀번호 가림·짝 대조 일치, `sp-logs` 가림(쿼리 토큰·Bearer·JWT·쿠키·JSON 비밀·긴 토큰) 확인.
- 2026-12-17 서버 설치(MariaDB 10.6.23): 파일 막은 곳 51개 · DB 표 전체 120 · 열 단위 45 · 뺀 표 1(`sp_config`). 자기 점검 전 항목 ✓.
  호스트 키 ED25519 `SHA256:OgKWEch3uCX7KTIQfcCY+XIP/7nyvlvbeWZPeOLjmOY` 를 설치 출력과 대조해 `~/.ssh/known_hosts_sp_prod` 에 고정.
  바깥에서 확인: 대화형 셸 거부 · `.env`·`dbconfig.php`·`secret.php`·`~samplepcb/.bash_history`·앱 홈 목록 **Permission denied** · `sudo -n cat /etc/shadow` 거부 ·
  DB `DELETE` 1142 · `od_hp` 1143 · 원본 `sp_config` 1142 · 포트 포워딩 `administratively prohibited` · 실행 명령이 `sp-logs audit` 에 남음.

## 9. 승인하면 실행 (claude-ops, 2026-12-23)

Claude 의 계정은 읽기 전용 그대로 두고, **사용자가 서버에서 내용을 보고 승인한 요청만 한 번** 실행한다. Claude Code 의 확인 창에 기대지 않는다 — 확인 없이 도는 모드로도 쓰기 때문에 승인은 서버가 지킨다.

```bash
# ① Claude — 요청(아무것도 실행하지 않는다). 번호를 사용자에게 알린다
ssh sp-prod "sudo -n claude-ops request --title '무엇을 하는지' --backup 표,표 --restart sp-api" < 스크립트.sh
ssh sp-prod "sudo -n claude-ops request --title '무엇을 하는지' --kind sql --backup 고칠표" < 고치기.sql
# ② 사용자 — 서버에서. 전체 내용이 줄 번호와 함께 보이고 y 로 승인한다(번호 없이 부르면 기다리는 목록)
sudo claude-approve 12          # 거절: sudo claude-approve --reject 12
# ③ Claude — 30분 안에 한 번
ssh sp-prod 'sudo -n claude-ops run 12'      # log 12(끊겼을 때 이어 보기) · show 12 · list · cancel 12
```

| | |
|---|---|
| 실행 계정 | 늘 앱 계정(`samplepcb`). sudo 로 올라가지 못한다(no-new-privs). root 가 하는 것은 표 백업 저장과 **정해진 서비스 재시작**뿐 |
| 셸 요청 | 리포에서 `bash -euo pipefail` 로 — 첫 오류에서 멈추고 재시작하지 않는다. PATH 는 앱 계정의 터미널과 같다(pnpm) |
| SQL 요청 | 앱의 DB 계정으로, 한 트랜잭션으로. `--backup` 필수이고 고치는 표가 거기 없으면 받지 않는다. 되돌리기가 안 되는 경우(MyISAM 인 g5_* · ALTER 등)는 승인 화면이 알린다 |
| 승인 | 내용의 해시에 묶인다. 한 번 · 30분. 승인 전 요청은 24시간 뒤 사라진다. claude 는 승인할 수 없다(sudo 권한이 없고, 터미널에서만 된다) |
| 받지 않는 것 | 눈에 보이지 않는 글자(제어 · 폭 없는 글자 · 방향 바꿈), 64KB · 600줄을 넘는 것, mysql 클라이언트 명령 |
| 기록 | journal 태그 `claude-ops`(요청 · 승인 · 실행 · 결과). 내용 · 출력 · 백업은 `/var/lib/claude-ops/jobs/<번호>/`(root 만) |
| 끊김 | 실행은 systemd 단위로 돌아 접속이 끊겨도 끝까지 간다. 30분을 넘으면 끊는다 |

**요청으로 하지 않는 것** — 비밀번호 · 비밀값, sshd · 방화벽 · sudoers, 데이터 대량 삭제, apt, 이 도구의 변경. 사용자가 직접 한다.

**Claude 규칙** — 요청에는 할 일을 모두 적는다(리포의 다른 스크립트를 부르면 승인 화면에 내용이 보이지 않는다). 비밀값을 출력하지 않는다(.env 의 값은 도구가 가리지만 모양을 바꾸면 못 가린다). 실행 뒤에는 결과를 조회로 확인해 보고한다.

**약한 곳** — 승인은 `samplepcb` 비밀번호를 아는 사람이면 누구나 할 수 있다. 앱 계정으로 도는 스크립트는 앱 파일과 비밀 파일을 읽고 쓸 수 있으니 승인할 때 내용을 본다.

**검증(2026-12-23)** — 시험용 Ubuntu 22.04 · MariaDB 10.6 에서 56항목(승인 없이 실행 안 됨 · 바꿔치기 · 기한 · 두 번 실행 · SQL 되돌리기 · 숨은 글자 · 접속 끊김 · 시간 초과 …) 통과. 서버 설치 15:16, 첫 실행 #1(확정 견적서 저장본 채우기) 성공 — 도구 안에서 git · node · pnpm · GitHub 접속 확인.

**설치 · 걷기**(§10 도 함께) — `claude-ops-setup.sh` 와 `claude_ops.py` 를 같은 폴더에 두고 `sudo bash claude-ops-setup.sh`(다시 돌리면 갱신), 걷기는 `--remove`. 읽기 계정까지 모두 걷는 `claude-access-revoke.sh` 도 함께 지운다.

## 10. 몇 시간 열어 두기 (claude-open, 2026-12-23)

일이 이어질 때 요청마다 서버에 들어가 승인하지 않아도 되게, **사용자가 정한 시간 동안만** Claude 가 앱 계정(`samplepcb`)으로 바로 실행한다. 평소에는 닫혀 있고 여는 것은 사용자만 한다. 대신 **중요한 일은 대화에서 먼저 설명하고 답을 받은 것만** 한다.

```bash
# 사용자 — 서버에서
sudo claude-open 4h          # 연다(30m · 2h 처럼, 12시간까지). 시간이 지나거나 서버가 다시 켜지면 저절로 닫힌다
sudo claude-open             # 지금 상태 · 그동안 실행한 것 · 로그인 설정이 바뀌었는지
sudo claude-open --close     # 먼저 닫기
# Claude — 열려 있는 동안
ssh sp-prod 'sudo -n claude-ops status'
ssh sp-prod "sudo -n claude-ops do --title '맛집 서버 로그 보기'" < 내용.sh                    # 바로 해도 되는 일
ssh sp-prod "sudo -n claude-ops do --title '옛 DB 사본 지우기' --asked '진행'" < 내용.sh       # 여쭌 일 — 사용자의 답을 그대로 적는다
ssh sp-prod 'sudo -n claude-ops close'       # 일을 마치면 남은 시간을 열어 두지 않는다
```

### 먼저 여쭐 일 (사용자와 정함)

| 먼저 설명하고 여쭌다 | 바로 하고 결과를 알린다 |
|---|---|
| 파일 · DB 자료를 지우거나 고치기, DB 구조 바꾸기 | 조회 · 로그 보기 · 빌드 · 백업 만들기 |
| samplepcb 를 바꾸는 모든 일(코드 반영 · 재시작 · 설정) | 사용자가 "배포"라고 한 맛집 배포 |
| 설정 · 비밀값 파일, 계정 · 권한 바꾸기 | 멈춘 맛집 다시 켜기 |
| 메일 · 문자 · 결제처럼 밖으로 나가는 일 | |

- 여쭐 때 적는 것 — **무엇을 왜 하는지 · 실행할 명령 그대로 · 잘못되면 생길 일 · 되돌리는 방법**. "진행"이라고 답한 것만 하고, 그 뒤에 명령이 달라지면 다시 여쭌다. 어느 쪽인지 애매하면 여쭌다.
- 사용자가 시킨 일이라도 그 안에 왼쪽 일이 있으면 명령을 보이고 답을 받는다. "배포"는 맛집의 늘 하던 순서(코드 받기 · 빌드 · 다시 켜기)까지다. 다시 여쭙지는 않지만 코드 받기가 들어가므로 도구에는 `--asked '배포'` 로 적는다 — DB 구조나 자료를 바꾸는 단계가 들어가면 그것은 여쭌다.
- 조회는 열려 있어도 읽기 계정으로 한다(비밀값과 연락처가 가려진다).

### 서버가 지키는 것

| | 여쭙지 않은 실행 | 여쭌 실행(`--asked`) |
|---|---|---|
| 고칠 수 있는 곳 | 맛집 폴더와 그 도구(pm2 · pnpm · fnm)의 폴더, 임시 폴더뿐 — 맛집의 `.env` 는 못 고친다. 있는 파일에 `>` 로 덮어쓰지도 못한다 | 앱 계정이 고칠 수 있는 곳에서 로그인 설정(`~/.ssh` · `.bashrc` …)만 빼고 모두. 없던 로그인 설정을 새로 만들면 막지는 못하고 그 실행을 실패로 남겨 알린다 |
| 볼 수 있는 곳 | 읽기 계정이 보는 것 + 맛집 폴더와 도구 폴더 | 앱 계정이 볼 수 있는 곳 모두 |
| SQL · 표 백업 · samplepcb 서비스 재시작 | 안 된다 | 된다(백업과 되돌리기는 §9 와 같다) |
| 지우기 · 덮어쓰기 · `git pull` · DB 스크립트 · 밖으로 보내기처럼 여쭐 일로 보이는 줄 | 그 줄을 보이고 실행하지 않는다 | 된다 |

둘 다 sudo 로 올라가지 못하고, 한 번에 하나만 돌고, 30분을 넘으면 끊기고, 실행 기록의 비밀값(samplepcb · 맛집)이 가려진다. 열기 · 닫기 · 실행 · 사용자의 답은 journal 태그 `claude-ops` 에 남는다. nginx · apt · 방화벽 · sshd · sudoers · 이 도구처럼 root 가 필요한 일은 여전히 사용자가 직접 한다.

### 약한 곳

- **답을 받았는지는 서버가 확인하지 못한다** — `--asked` 는 Claude 가 적는다. 그래서 적은 답과 실행한 내용을 남기고 `sudo claude-open` 이 보여 준다.
- **열어 둔 동안은 Claude 의 접속 열쇠를 가진 사람이면 누구나 같은 일을 할 수 있다**(이 PC 에 암호 없이 있다). 필요한 만큼만 열고 마치면 닫는다.
- 울타리와 줄 검사는 Claude 의 실수를 막는 것이지 작정한 우회까지 막지는 못한다 — 예를 들어 pm2 로 띄운 프로세스나 앱 계정의 다른 프로세스를 거친 길(`/proc/<번호>/root`)은 울타리 밖이다. 로그인 설정이 바뀌면 `sudo claude-open` 이 알리지만 앱 코드에 심은 것은 알지 못한다.
- 실행이 끝나면 그 안에서 뒤에 띄운 프로세스도 꺼진다 — **pm2 자체가 꺼져 있으면 여기서 켤 수 없다**(맛집만 꺼진 것은 켤 수 있다). pm2 를 서비스로 등록하고(`pm2 startup`) 이 도구를 다시 설치하면 `--restart pm2-samplepcb` 로 켠다.

**검증(2026-12-23)** — 시험용 Ubuntu 22.04 · MariaDB 10.6 에서 §9 의 56항목과 새 137항목(닫힘 · 기한 · 걸어 두었다가 닫힌 뒤 풀기 · 잠금을 쥔 채 멈춤 · 끊김 · 여쭐 줄 · 울타리 · 로그인 설정 · 홈의 링크와 이상한 이름 …) 통과. 실제 node · pnpm · pm2 로 여쭙지 않은 실행의 빌드 · 설치 · 다시 켜기 확인. 다른 검토자가 찾은 11건을 고친 판이다.
