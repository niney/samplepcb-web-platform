# 파일 서버 API v2 명세

> 상태: **운영 적용됨** (2027-01-01 — 새 파일은 모두 v2, 새 사이트의 기존 파일도 v2 로 옮김, v1 원본은 지우지 않고 둠) · 이 문서가 정본이다.
> 구현하는 곳은 두 군데다 — 파일 서버 `niney-file`(§2~§7), 새 사이트 `samplepcb-web-platform`(§8~§10).

## 1. 왜, 무엇을

`file.samplepcb.kr`(소스 `D:\work\workspace_other\niney-file`)의 지금 API(v1)는 로그인 확인이 없다. 위치 값 `pathToken` 은 암호가 아니라 저장 경로의 base64 라서 파일명과 올린 시각을 알면 만들 수 있고, 그 값 하나로 받기와 삭제가 모두 된다.

v1 은 레거시(www · sp-smartbom-web · vueline)가 **브라우저에서 직접** 부르므로 지금 닫을 수 없다. 그래서 v1 은 그대로 두고, 저장 폴더부터 분리된 v2 를 옆에 만든다.

```
브라우저 ──로그인──▶ sp-node (누구 것인지·누가 볼 수 있는지 확인) ──서명 토큰──▶ 파일 서버 v2
```

| 정한 것 | 내용 |
|---|---|
| 사용자 인증 | sp-node 가 맡는다. 파일 서버는 회원을 모르고 sp-node 의 서명만 확인한다 |
| 키 | sp-node 만 개인 키로 서명하고, 파일 서버는 공개 키만 갖는다(Ed25519) |
| 주소 | `files` 하나, 동작은 HTTP 메서드로 구분 |
| 파일 번호 | 경로와 무관한 무작위 `fileId`(UUID v4) |
| 저장 위치 | v1 의 `BASE_PATH` **밖**의 별도 폴더. v1 API 로는 닿지 않는다 |
| 파일 정보 | 파일 옆의 JSON. 별도 DB 를 두지 않는다 |
| 브라우저 직접 접근 | 하지 않는다. CORS 헤더를 내지 않는다 |

**하지 않는 것** — 회원 단위 권한, 공개 주소, 썸네일 만들기, 목록 조회, 이어 올리기. 운영 파일이 평균 0.23MB, 최대 20MB(3,480행, 2027-01-01)라서 sp-node 를 거쳐도 충분하다.

## 2. 주소

| 메서드 · 주소 | 하는 일 | 토큰 `act` | 성공 |
|---|---|---|---|
| `POST /api/v2/files` | 올리기 | `create` | 201 + 파일 정보 |
| `GET /api/v2/files/{fileId}` | 파일 정보 | `stat` | 200 + 파일 정보 |
| `GET /api/v2/files/{fileId}/content` | 파일 내용 | `read` | 200 + 바이트 |
| `DELETE /api/v2/files/{fileId}` | 삭제 | `delete` | 204 |
| `POST /api/v2/files/{fileId}/restore` | 보관 기간 안에 되살리기 | `restore` | 200 + 파일 정보 |

### 파일 정보

```json
{
  "fileId": "3f9c2b7e-8a41-4d06-9e5b-2c71d0a4f836",
  "purpose": "gerber",
  "originalName": "보드_v2.zip",
  "size": 1048576,
  "contentType": "application/zip",
  "sha256": "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  "createdAt": "2027-01-01T05:30:00.000Z"
}
```

저장 경로와 `client`(§3)는 응답에 넣지 않는다. `contentType` 은 v1 처럼 확장자로 정하고, 모르는 확장자일 때만 보낸 쪽의 값을 쓴다.

### 올리기

`multipart/form-data`, 한 요청에 파일 하나. `purpose` 와 `sha256` 은 **`file` 보다 먼저** 보낸다 — 쓰기 전에 확장자와 한도를 알아야 한다.

| 칸 | 필수 | 내용 |
|---|---|---|
| `purpose` | ○ | 용도(§5). 등록되지 않은 값은 거절 |
| `file` | ○ | 파일 하나. 이름은 UTF-8 |
| `sha256` | | 보내는 쪽이 계산한 해시. 있으면 저장 전에 대조하고 다르면 저장하지 않는다 |

- `sp-node` 는 올리기를 자동으로 다시 시도하지 않는다. 응답만 놓친 경우 같은 파일이 두 번 저장된다.
- 0바이트 파일은 거절한다.

### 내용 받기

- 헤더: `Content-Type`(저장된 값) · `Content-Length` · `Content-Disposition: attachment` · `X-Content-Type-Options: nosniff` · `Cache-Control: private, no-store`.
- 보기(inline)와 저장(attachment), 원래 이름은 **sp-node 가** 브라우저에 줄 때 정한다. 그래서 v1 의 `host`/`download` 구분이 없다.

### 오류

성공 여부는 HTTP 상태 코드로만 판단한다. 본문은 `{ "error": "코드" }`.

| 상태 | `error` | 언제 |
|---|---|---|
| 400 | `INVALID_REQUEST` | 칸이 빠졌거나 파일이 0개·2개 이상·0바이트 |
| 400 | `INVALID_PURPOSE` | 등록되지 않은 용도 |
| 401 | `UNAUTHORIZED` | 토큰 없음·서명 틀림·만료·모르는 `kid` |
| 403 | `FORBIDDEN` | 토큰은 맞지만 `act` 나 `fid` 가 이 요청과 다름 |
| 404 | `FILE_NOT_FOUND` | 없음, UUID 모양이 아님, **다른 client 의 파일** |
| 409 | `NOT_DELETED` | 지우지 않은 파일을 되살리려 함 |
| 410 | `FILE_DELETED` | 삭제되어 보관 중(정보·내용·삭제 요청 모두) |
| 413 | `FILE_TOO_LARGE` | 용도별 한도 초과 |
| 415 | `UNSUPPORTED_FILE_TYPE` | 용도에서 받지 않는 확장자 |
| 422 | `HASH_MISMATCH` | 보낸 `sha256` 과 다름 |
| 500 | `STORAGE_ERROR` | 저장·읽기 실패 |
| 503 | `NOT_CONFIGURED` | 키 파일이나 저장 폴더 설정이 없거나 잘못됨 |

401 의 자세한 까닭은 응답에 넣지 않고 서버 기록에만 남긴다. 예외 메시지와 서버 경로도 응답에 넣지 않는다.

## 3. 인증

`Authorization: Bearer <토큰>`. 토큰은 sp-node 가 **요청마다 새로** 만드는 1분짜리 JWT(EdDSA, Ed25519)다. 구현은 `apps/api/src/lib/file-token.ts`(서명) · `niney-file/src/v2/token.ts`(확인).

처음에는 SmartSMT 연동처럼 두 서버가 비밀 하나를 나눠 갖는 방식(HS256)으로 적었다가 공개 키 방식으로 바꿨다. 두 서버가 모두 우리 것이라 어렵지 않고, **비밀을 옮길 일이 없으며 파일 서버가 뚫려도 토큰을 만들 수 없다.**

```
머리  { "alg": "EdDSA", "typ": "JWT", "kid": "samplepcb-2701" }
내용  { "aud": "niney-file", "iat": …, "exp": iat + 60, "act": "read", "fid": "<fileId>" }
```

- `fid` 는 올리기(`create`)를 뺀 모든 요청에 필수이고 주소의 `fileId` 와 같아야 한다. 새어 나간 토큰으로 다른 파일을 열거나 지울 수 없게 한다.
- 검사 순서: 모양 → `alg` 가 `EdDSA` 인지 → `kid` 로 공개 키 찾기 → 서명 → `aud` → 수명·만료 → `act`·`fid`. 누가 불렀는지(client)는 `kid` 가 정한다.
- 시계 오차 30초까지 봐준다. `exp - iat` 이 120초를 넘는 토큰은 거절한다.
- 만료는 요청을 **받기 시작할 때** 한 번만 본다. 오래 걸리는 올리기가 중간에 끊기지 않는다.
- **본문을 읽기 전에 검사한다.** 인증 없는 요청이 디스크에 아무것도 쓰지 못해야 한다.

### 키

| | 두는 곳 | 비밀인가 |
|---|---|---|
| 개인 키 | sp-node 의 `.env` — `FILE_API_PRIVATE_KEY`(PKCS8 DER 의 base64), 이름은 `FILE_API_KEY_ID` | **비밀.** 만든 서버 밖으로 내보내지 않는다 |
| 공개 키 | `niney-file/src/v2/clients.ts` — `kid` 마다 공개 키와 주인(client) | 비밀 아님. git 에 둔다 |

- 파일마다 올린 client 가 기록되고, **다른 client 의 파일은 404** 다. 개발 PC 의 키(`samplepcb-dev`)로는 운영 파일을 읽거나 지울 수 없다.
- 키 만들기: 키를 쓸 서버에서 `node --import tsx src/scripts/file-key.ts <kid>`(`apps/api`). `.env` 에 개인 키를 넣고 화면에는 공개 키만 보인다.
- 키 바꾸기: 새 `kid` 의 공개 키를 추가해 배포 → sp-node 를 새 키로 → 옛 `kid` 를 지워 배포. 끊김이 없다.
- 급하게 막아야 하면 파일 서버에 `FILE_API_CLIENTS_FILE`(같은 모양의 JSON)을 두고 다시 시작한다. 이 파일이 있으면 코드의 표를 쓰지 않는다.

### 대조용 예시

두 쪽 구현이 같은지 아래 값으로 시험한다. 공개된 시험 벡터(RFC 8032 §7.1 TEST 1)의 키라서 실제로는 쓰지 않는다.

```
개인 키  MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g
공개 키  MCowBQYDK2VwAyEA11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=
iat      1798761600 (2027-01-01T00:00:00Z) · exp 1798761660
act      read · fid 3f9c2b7e-8a41-4d06-9e5b-2c71d0a4f836 · kid example-2701
토큰     eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCIsImtpZCI6ImV4YW1wbGUtMjcwMSJ9.eyJhdWQiOiJuaW5leS1maWxlIiwiaWF0IjoxNzk4NzYxNjAwLCJleHAiOjE3OTg3NjE2NjAsImFjdCI6InJlYWQiLCJmaWQiOiIzZjljMmI3ZS04YTQxLTRkMDYtOWU1Yi0yYzcxZDBhNGY4MzYifQ.clymZrIO3w8xkWTReGF3soQWv-Y2jWQTBV9QEnvcPV5Qsedtj7Zb3Q96MZzK0mWF4Dy3FgHSt979mZtW3dJ5Cw
```

## 4. 저장

```
<BASE_PATH>-private/                 ← PRIVATE_PATH 를 비웠을 때의 자리 (폴더 700, 파일 600)
  3f/9c/3f9c2b7e-….bin               ← 내용
  3f/9c/3f9c2b7e-….json              ← 파일 정보 + client + deletedAt
  tmp/                               ← 올리는 중
```

- 운영(sp01)은 v1 이 `/home/hosting_users/samplepcb/data`, v2 가 `/home/hosting_users/samplepcb/data-private` 다. 폴더는 서버가 기동하며 만든다.
- 위치는 `fileId` 만으로 정한다(앞 두 글자 / 다음 두 글자). JSON 에는 경로를 적지 않는다. 폴더를 다른 디스크로 옮겨도 고칠 것이 없다.
- `fileId` 는 `crypto.randomUUID()` 로 만들고, 받을 때는 **소문자 UUID 정규식을 통과한 값만** 경로에 쓴다. 이것이 폴더 밖 접근을 막는 근거다.
- 사용자가 보낸 이름은 디스크 경로에 쓰지 않는다. JSON 의 `originalName` 에만 둔다(255자까지, 제어 문자와 경로 구분자 제거).
- 쓰는 순서: `tmp/` 에 저장 → 크기·확장자·해시 확인 → `.bin` 이동 → `.json` 을 임시 이름으로 쓰고 이동. **`.json` 이 있어야 저장된 파일**로 본다. `tmp/` 가 같은 파티션에 있어야 이동이 한 번에 끝난다.
- 기동할 때 `PRIVATE_PATH` 와 `BASE_PATH` 가 서로의 안에 있으면 v2 를 켜지 않는다(503). v1 로 읽히는 사고를 막는다. v1 은 그대로 돈다.

### 삭제와 정리

- 삭제는 JSON 에 `deletedAt` 을 적는 것이다. 보관 기간(§5)이 지나면 정리 작업이 `.bin` 과 `.json` 을 지운다.
- **보관 기간이 0일인 용도는 그 자리에서 지운다.** 회원 서류는 탈퇴하면 바로 없어져야 하므로 `member` 가 여기에 해당한다.
- 정리 작업은 기동 직후와 24시간마다 돈다: 보관이 끝난 파일, 24시간 넘은 `tmp/`, 24시간 넘게 `.json` 이 없는 `.bin`.

## 5. 용도(`purpose`)

새 사이트가 지금 쓰는 `serviceType` 을 그대로 이어받는다. 규칙은 코드의 표 하나로 둔다.

| 용도 | 쓰는 곳 | 확장자 | 한도 | 삭제 뒤 보관 |
|---|---|---|---|---|
| `member` | 사업자등록증·통장사본 | jpg jpeg png pdf | 10MB | **0일** |
| `bom` | BOM 견적 원본, 협력사 재고표 | xlsx xlsm xls csv tsv bom | 50MB | 30일 |
| `gerber` | PCB 거버, 썸네일 | 실행 파일만 거절 | 100MB | 30일 |
| `smt` | SmartSMT 거버·BOM·좌표 | 〃 | 100MB | 30일 |
| `develop` | 개발의뢰 첨부 | 〃 | 100MB | 30일 |
| `market` | 재능마켓 첨부 | 〃 | 100MB | 30일 |
| `bom_shipment` | BOM 선적 서류 | 〃 | 100MB | 30일 |
| `pcb_eq` | PCB EQ 파일·그림 | 〃 | 100MB | 30일 |
| `pcb_shipment` | PCB 선적 서류 | 〃 | 100MB | 30일 |
| `pcb_remittance` | 송금 증빙 | 〃 | 100MB | 30일 |
| `pcb_claim` | 클레임 첨부, SMT 검사 사진 | 〃 | 100MB | 30일 |
| `pcb_as_case` | A/S 첨부 | 〃 | 100MB | 30일 |
| `demo` | 시험 | 〃 | 100MB | 0일 |

- **실행 파일**: `exe dll msi com scr bat cmd ps1 vbs jar sh php phtml phar`. 확장자는 소문자로 바꿔 비교한다(운영에 `.Zip` 이 있다).
- `member`·`bom` 의 확장자와 한도는 지금 sp-node 규칙과 같다. 나머지는 지금 sp-node 에 확장자 제한이 없어, 고객이 지금 올리는 파일이 막히지 않도록 실행 파일만 거절한다. 운영에 실제로 있는 확장자: zip xlsx xls csv pos txt pdf docx pptx step jpg png html.
- 100MB 는 sp-node 와 nginx 의 현재 한도다.
- 내용이 확장자와 맞는지는 sp-node 가 본다(회원 서류는 이미 본다). 파일 서버는 확장자와 크기까지만 본다.

## 6. 기록

요청마다 JSON 한 줄(`v2-access.log`, 20MB 씩 5개): 시각 · `client` · `act` · `fileId` · `purpose` · 크기 · 상태 · 걸린 시간 · 거절한 까닭 · `X-Request-Id`(보냈을 때만).

- **토큰과 원래 파일 이름은 남기지 않는다.** 파일 이름에 고객 이름이 들어가는 일이 많다.
- 어느 회원이 받았는지는 sp-node 의 요청 기록에 있다. 지금 sp-node 는 `X-Request-Id` 를 보내지 않아 시각과 파일 번호로 맞춰 본다.

## 7. `niney-file` 쪽

`src/v2/` — `router.ts`(주소·기록) · `token.ts`(토큰) · `clients.ts`(공개 키) · `receive.ts`(올리기) · `store.ts`(저장·정리) · `purposes.ts`(용도 규칙). 시험은 `test/v2.test.js`(100건)이고 `npm test` 와 `npm run deploy` 가 v1 시험과 함께 돌린다.

- 서버는 **Node 17.9.1, Express 4.18.2** 다. `npm run deploy` 는 `dist` 만 바꾸므로 서버에 없는 패키지를 쓰면 안 된다. 올리기에 쓰는 `busboy` 는 `express-fileupload` 가 이미 깔아 둔 것이다.
- v2 라우터는 `compression()`·`cors()`·`fileUpload()` **보다 먼저** 붙어 있어야 한다. 순서가 바뀌면 토큰을 보기 전에 본문을 메모리로 읽고 CORS 가 열린다.
- v1 의 주소·응답·동작은 바꾸지 않았다.
- nginx 는 전역 `client_max_body_size 100M` 이라 그대로 쓴다. multipart 머리말이 더해지므로 실제로는 100MB 에 조금 못 미치는 파일까지 올라간다.

## 8. 새 사이트(sp-node) 쪽

`lib/file-server.ts`(올리기·읽기·삭제) · `lib/file-token.ts`(서명).

- **DB 구조를 바꾸지 않는다.** v2 파일은 `path_token` 칸에 `v2:<fileId>` 로 넣는다. base64 에는 `:` 가 없어 예전 값과 섞이지 않는다. 읽기와 삭제는 앞머리로 v1·v2 를 가른다.
- 이름 주의: sp-node 주소의 `:fileId` 는 `sp_file.id`(숫자)다. 파일 서버의 UUID 와 다르다. `v2:` 값도 `pathToken` 처럼 **브라우저에 내보내지 않는다.**
- 환경변수: `FILE_API_KEY_ID` · `FILE_API_PRIVATE_KEY`(있으면 v2 를 읽을 수 있다) · `FILE_UPLOAD_API`(새 파일을 올릴 곳).

  | `FILE_UPLOAD_API` | 새 파일 |
  |---|---|
  | `v1` 또는 비움 | 모두 v1 |
  | `v2:member,bom` | 적은 용도만 v2 |
  | `v2` | 모두 v2 |

  `v1` 로 되돌려도 이미 v2 에 올린 파일은 계속 열린다. v2 로 정했는데 키가 없으면 v1 로 넘기지 않고 실패한다.
- 그대로 내려보내는 라우트는 `openFromFileServer`(스트림), 내용을 서버가 읽는 곳(분석·미리보기·메일)은 `downloadFromFileServer` 를 쓴다.
- 시간 제한: 올리기와 통째로 읽기는 전체 120초, 스트림은 답이 시작될 때까지 15초.

### 내려받기 권한 점검 (2027-01-01)

파일을 내보내는 라우트를 모두 대조했다. 남의 `fileId` 를 끼워 받는 구멍은 없었다. 나온 것:

| | 상태 |
|---|---|
| 썸네일로 HTML 을 올리면 우리 도메인에서 실행됨(`/api/pcb-thumbs`) | 고침 — 늘 그림 형식으로 내보낸다 |
| A/S 첨부 내려받기 두 곳이 파일 대신 JSON 을 보냄 | 고침 |
| 협력사 하나가 마스터딜러 둘의 직송 발주를 한 박스에 담으면, 서로 상대 건의 선적 서류·금액을 볼 수 있음(`partner-pcb-pos.ts` 의 `shipment/*`) | **미결** — 박스를 묶는 규칙을 정해야 한다 |
| `/api/svc` 는 호출자 확인이 없음 | 사용자가 보류(2026-10-05) |

## 9. 배포와 되돌리기

2027-01-01 에 5번까지 마쳤다. 키는 운영 `samplepcb-2701`, 개발 `samplepcb-dev-2701`.

| | 하는 일 | 되돌리기 |
|---|---|---|
| 1 | 키 만들기 | 공개 키를 지워 배포 |
| 2 | 파일 서버 배포: `niney-file` 에서 `npm run deploy`(samplepcb 비밀번호 필요) | `npm run deploy -- --rollback` |
| 3 | sp-node 배포. `FILE_UPLOAD_API` 가 없으면 예전처럼 v1 로 올린다 | 코드 되돌리기 |
| 4 | 운영 `.env` 에 `FILE_UPLOAD_API=v2:member` → 확인 → `v2` | `v1` 로 바꾸고 재시작 |
| 5 | 기존 파일 이전(§10) | `--rollback` |
| 6 | v1 원본 지우기 — **하지 않기로 함**(2027-01-01 사용자 결정) | **되돌릴 수 없음** |
| 7 | www 운영 전환: 레거시 파일 이전 → v1 닫기 | v1 다시 열기 |

파일 서버의 `data-private` 를 **백업 대상에 넣어야 한다.**

## 10. 파일 옮기기

### 새 사이트의 기존 파일

운영 `sp_file` 은 3,480행(파일 3,479개, 약 790MB)이고 모두 새 사이트에서 올린 것이었다. 2027-01-01 15:20 에 74초 걸려 모두 옮겼고, v1 원본과 내용을 전부 대조해 같았다. 회원 서류는 0건이었다. 도구는 `apps/api/src/scripts/file-v2-migrate.ts`.

```bash
node --env-file=.env --import tsx src/scripts/file-v2-migrate.ts               # 무엇을 옮길지 보기만 한다
… --apply [--purpose=member,bom] [--limit=100]                                  # 복사하고 DB 값을 바꾼다
… --rollback                                                                    # DB 값을 v1 로 되돌린다
… --delete-v1                                                                   # v1 원본을 지운다(되돌릴 수 없다)
```

- **폴더째 옮기지 않는다.** `bom`·`bom_shipment`·`pcb_as_case` 는 레거시 계열도 같은 폴더를 쓴다. DB 에 있는 값만 옮긴다.
- **행이 아니라 `pathToken` 값 단위로 옮긴다.** PCB EQ 는 회차를 개정할 때 그림 행을 같은 `pathToken` 으로 복제한다. 그 값을 쓰는 행을 한 트랜잭션으로 함께 바꾼다.
- 올린 쪽과 파일 서버가 각각 계산한 해시가 같아야 DB 를 바꾼다.
- 대조표(`samplepcb-web-mono-app/.tmp/file-v2/ledger.jsonl`)에 먼저 적는다. 멈추면 다시 돌려 이어 가고, 되돌리기와 원본 지우기도 이 표를 쓴다. **지우지 말 것.**
- v1 원본을 지우기 전까지 그 파일은 계속 무인증으로 열린다.

### www 운영 전환 때

- 이관 도구 `scripts/migrate/upload-files.ts` 의 `--sideload` 는 `pathToken` 을 직접 계산한다. v2 에서는 계산할 수 없으므로, 파일 서버에 폴더를 읽어 `fileId` 목록을 내주는 가져오기 명령을 만들고 그 결과를 쓰게 바꾼다.
- 레거시 회원 서류(www `data/member_image/{아이디}/mb_img_1.gif`·`mb_img_2.gif`)도 이때 `member` 로 옮긴다. 확장자는 늘 `.gif` 지만 실제 형식은 jpg·png·gif 이므로 내용으로 판별하고, 축소 전 원본(`_ori`)이 있으면 그것을 쓴다. gif 는 `member` 가 받지 않으므로 png 로 바꾼다.
- v1 을 닫기 전에 파일 서버 접속 기록으로 남은 사용처를 확인한다. www 외에 `sp-smartbom-web`·`vueline` 이 v1 에 직접 올리고, `samplepcb_xpse` 는 DB 에 `pathToken` 을 저장한다.

## 11. 남은 것

- **v1 원본은 지우지 않기로 했다**(2027-01-01 사용자 결정). 그래서 옮긴 3,479개는 v1 을 닫을 때까지 예전 주소로 로그인 없이 열린다. 화면에서 지워도 v2 사본만 지워지고 원본은 남는다. `--delete-v1` 은 사용자가 다시 정하기 전에는 돌리지 않는다.
- 파일 서버의 `data-private` 를 백업 대상에 넣기.
- 로컬 e2e 는 파일을 v1 주소로 직접 지우는 곳이 있다(`e2e/specs/*smt*` 등). 로컬의 `FILE_UPLOAD_API` 를 `v2` 로 바꾸기 전에 그 정리 코드를 고친다.
- 개발 PC 는 `samplepcb-dev` 키로 운영 파일 서버의 v2 를 쓸 수 있다. 운영 파일은 보이지 않는다.
