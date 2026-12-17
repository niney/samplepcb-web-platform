# ops — 통합 운영층

두 코드 repo(`samplepcb-web`, `samplepcb-web-mono-app`)를 같은 도메인에서 함께 돌리는 인프라 설정. 이 폴더는 메타 repo(`samplepcb-web-platform`)가 추적한다.

## 현재

- **실제 구동 nginx = `D:\nginx\conf\nginx.conf`** (repo 밖, 로컬 머신). `nginx/local-web.conf`는 이 repo가 추적하는 **통합 호스트 레퍼런스 스니펫**(라이브에 동일 반영).
- 통합 호스트 `local-web.samplepcb.co.kr`: `/api`→Node 3333 · `/app`→Vue 5173 · `/market`→Vue 5176(재능마켓) · `/`→PHP 8888. **모노레포 가동 중이라 4경로 모두 동작**(/market 은 2026-07-08 라이브 반영 완료).
- 라이브 nginx는 **Windows 서비스('nginx', 자동 시작)** — `nginx -s reload` 신호는 서비스 컨텍스트라 관리자 권한으로도 Access denied. 설정 반영은 관리자 `net stop nginx & net start nginx`(순단 ~1초).
- 라이브엔 개발용 부가 호스트도 있음: `local`·`local-www`→5173(Vue 단독 프리뷰), `local2`·`local3`→5174·5175(git worktree 병렬 dev). 통합 라우팅은 `local-web` 하나뿐, 나머지는 `/` 전체가 Vue.

## 예정

- `docker-compose.yml` — `web`(php+apache) · `api`(node/fastify) · `db`(mariadb) · `edge`(nginx). 운영 host nginx 뒤 단일 포트로 노출.
  - **영속 볼륨 필수**: 그누보드 `data/`(업로드·세션·`dbconfig.php`), mariadb 데이터.
  - PHP 이미지: `gd`(jpeg/freetype)·`mysqli`·`mbstring`·`exif`·`fileinfo`·`curl`·`openssl`·`zip`.
  - `proxy_fix.php` → 컨테이너 `php.ini` `auto_prepend_file` (https 인식).
- `dev.sh` — 로컬 전체 스택 기동(turbo dev + apache + nginx).
- `deploy.sh` — 빌드/배포. 운영 R&D 앱은 `./deploy.sh 9`, 풀 배포는 `./deploy.sh 5`로 `apps/rnd/dist`까지 갱신한다.

## 운영(centrafab.co.kr)

- `nginx-live/` — **운영 서버 nginx 실설정 스냅샷**(서버에서 복사해온 참고용). gitignore 대상 — 커밋 금지. 정본은 서버 `/etc/nginx/`.
- `systemd/sp-engine.service` — sp-engine(Python, 127.0.0.1:8400) 유닛 초안. 최초 설치 절차는 파일 머리말 주석 참고. 이후 갱신은 `./deploy.sh 10`.
- sp-engine 은 nginx 노출 없음(sp-node 가 내부 프록시) — centrafab nginx 설정 변경 불필요.
- `server/claude-access-setup.sh`·`claude-access-revoke.sh` — Claude 전용 **읽기 계정** 설치·해지(root, 멱등). 정본 `../docs/SERVER_ACCESS.md`.

## 참고

- 예약 경로 `/app`·`/market`·`/rnd`·`/api`는 그누보드가 쓰지 않는다.
- DB charset = `utf8`(utf8mb4 아님).
- 상세: 상위 `../AGENTS.md`.
