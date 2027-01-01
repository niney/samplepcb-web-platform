# SmartSMT 연동 (로그인 인계 · 견적서 수신 · 관리자 화면)

> **1차 구현 완료 (2026-11-14).** 로그인 인계 · 토큰 · 견적서 수신 · 가져오기 · 관리자 화면까지 만들었다(§8).
> 남은 것은 개발 서버 배포와, SmartSMT 회신(로그인 수신 주소 · 실제 견본 견적서)을 받아 맞추는 일.
> 결정 대기 항목은 §7, SmartSMT 에 물어야 할 것은 §6.
> 근거 문서(리포 밖, `.tmp/smt/`): `2026-11-13_smartSMT_API_요청주소.xlsx`(판 0.1),
> `2026-10-20_smartSMT_견적서_포맷_v0.3.xlsx`(판 0.3, 본문 날짜 2026-10-22).
> 다시 읽을 때: `node .tmp/smt-tools/dump-xlsx.cjs <apps/api 절대경로> <xlsx…>`.
>
> **인증은 SmartSMT 원문(`X-API-Key`)을 따르지 않는다(2026-11-13 사용자 결정) — §4.2.**
> SmartSMT 에 보낼 요청서는 `docs/SMARTSMT_AUTH_REQUEST.html`(판 0.1, 아직 전달 전). 인증 규격은 그 문서가 정본이다.

## 1. 한눈에

```
회원 브라우저 ──(A) 로그인 인계: samplepcb 가 로그인 확인 → 2분짜리 토큰을 주소에 실어 SmartSMT 로 ──▶ SmartSMT
SmartSMT 서버 ──(B) 견적서 전송 POST multipart, Authorization: Bearer ──▶ sp-node 수신 주소
                    envelope(JSON) + quote_id + order_id + gerber_archive + bom + cpl
sp-node ──(C) 견적서 가져가기 GET /api/pricing/envelope?orderId= (Bearer, 파일 없음) ──▶ SmartSMT
관리자(/app/admin/smt) ── 받은 견적 목록 · 상세 · 다시 가져오기 · 수신 기록
```

- 지금까지 견적·주문은 이 플랫폼 안에서 만들었다(PCB 거버, 스마트 BOM). SmartSMT 는 **바깥에서 계산을
  끝낸 견적서가 들어오는** 첫 축이다. sp-node 는 계산하지 않고 받은 값을 그대로 보관·표시한다.
- **고객은 우리 로그인으로 SmartSMT 를 쓴다**(2026-11-13 사용자 확인).
- SmartSMT 주소는 `https://smteyes.samplepcb.co.kr`(2026-11-18 부터 — 화면과 API 모두, §8 "SmartSMT 회신과 그 뒤").
  처음에는 개발 서버 `http://1.255.226.33:8090`(평문 HTTP)였다. 2026-11-13 실측: 키 없이
  조회하면 `403 {"detail":{"reason":"BAD_KEY","message":"키가 맞지 않습니다"}}` — 사유는 `detail.reason` 에 있다(문서 미기재).

## 2. SmartSMT 원문이 말하는 것

인증(`X-API-Key`, 견적서 안 `signature`, 서명 확인 호출)은 §4.2 로 대체한다. 나머지는 그대로 따른다.

**전송(SmartSMT → 우리)**: POST, `multipart/form-data`, 타임아웃 10초(보내는 쪽 설정값),
**재시도 없음**(실패하면 담당자가 다시 보냄). 성공 판정은 2xx 뿐이고 본문은 보지 않는다. 실패는 화면에
`HTTP_<코드>` 로 뜬다. 확정되지 않은 견적(`NOT_PUBLISHABLE`)은 보내지 않는다.

| 파트 | 종류 | 내용 |
|---|---|---|
| `envelope` | 값 `application/json` | 견적서 |
| `quote_id` · `order_id` | 값 `text/plain` | 견적 번호 · 주문 번호 |
| `gerber_archive` · `bom` · `cpl` | 파일 | 고객 제조 파일 묶음 · BOM · 금액 계산에 쓴 CPL |

**같은 주문을 다시 보내면** `order_id` 는 같고 `quote_id` · `header.made_at` 은 다르다 → 주문 1 : 견적 N.

**가져가기 응답**: 200 견적서 JSON / 404 주문 없음·만료(**보관 24시간**) /
409 `NO_INPUTS`(담당자 계산 전) · `NOT_PUBLISHABLE`(확정 전).

**견적서 뼈대** (`kind="smartsmt.quote"`, `envelope_version="3"`):
- `header` — 번호·시각(`quote_id`·`order_id`·`made_at`), 통화(`currency`·`fx_rate`·`fx_at`·`lang`), 요율 판
  (`pricing_model_version`·`policy_version`·`catalog_version`·`calculator_version`·`policy_is_default`),
  `controls`(30칸)·`customs`·`disabled`·`volume_factor`, 사람이 정한 값(`strategy`·`order_scenario`·
  `assembly_sides`·`reflow_atmosphere`·`parts_supply`·`metal_mask_*`·`processes` …), `quantities`(7칸),
  고객이 쓴 것(`quote_request`·`due_date`·`remark`·`remark_warn`), `files`(part·name·bytes·sha256).
- `quote` — `quote_status`(`CALCULATED`|`REVIEW_REQUIRED`), 세는 값, 금액(`direct_cost`→`indirect_cost`→
  `profit`→`supply_price`→`vat`→`total`), `lines`(17칸), `subtotals`, `input_warnings`, `integrated`.
- `quote.integrated` — `totals`(supply_price·vat·total), `blocked_by`, `known`, `blocks`(PCB/PARTS/SHIPPING).
- `signature` — `{algorithm:"HMAC-SHA256", value}` 또는 null. **우리는 지금 쓰지 않는다.**

**금액을 읽는 법**
- **최종 금액 = `quote.integrated.totals.total`**. `quote.total` 은 SMT 작업비만(PCB·부품·배송 제외).
- `known_subtotal` · `integrated.known.sum` 은 참고값이다.
- `null` = 미정, `0` = 0원. 화면에서 둘을 섞지 않는다.
- 블록 `reason` 11종은 "합계에 드는가"가 정해져 있다(예: `QTY_UNVERIFIED` 는 금액은 있어도 합계에 안 든다).
- `controls` 의 % 는 숫자 그대로(10 = 10%), 피치는 nm.

**관리자 전용 값** — `labor_charge`(전달 전용 · 고객용 사본 제외), `user_edits`(담당자 메모 · `owner_mb_id`).
나중에 고객 화면을 붙일 때 이 값이 새지 않도록 관리자용 응답과 고객용 응답을 처음부터 나눈다.

## 3. 범위

**P0 (초반 구현)**
1. 로그인 인계 — 우리 로그인으로 SmartSMT 에 들어가는 주소 하나(§4.2).
2. 수신 주소 — 견적서와 파일을 받아 보관한다. 수신 시도는 성공·실패 모두 기록한다.
3. 가져오기 — 관리자가 주문 번호로 견적서를 당겨 온다(파일 없음).
4. 관리자 화면 — 목록, 상세, 연동 상태.

**P0 밖**: 고객 화면 노출(→ §10), 영카트 주문·결제 전환(→ §13 에서 했다), 알림 메일, 요율·제어값 되보내기(API 없음, §6-7),
견적서 서명 확인(§4.2 "나중에").

## 4. 설계 (권장안)

### 4.1 저장 — Prisma 추가형, `migrate deploy` 만

| 표 | 역할 |
|---|---|
| `sp_smt_order` | 주문 1건(`orderId` 유니크). 최신 견적 연결, 주인(`ownerMbId`·`ownerName`), 처음·마지막 수신 시각, 관리자 메모 |
| `sp_smt_quote` | 견적 1건(`quoteId` 유니크). 받은 견적서 JSON(MEDIUMTEXT) + 목록·정렬용 승격 열(`madeAt`·`currency`·`strategy`·`quoteStatus`·수량·`smtTotal`·`finalTotal`·`blockedBy`) + 출처(`push`\|`pull`) + 파일 대조 결과 |
| `sp_smt_receive_log` | 수신 시도 1건. 결과(받음·인증 실패·형식 오류·해시 불일치·파일 저장 실패·중복), 돌려준 HTTP 코드, 걸린 시간, 크기, 보낸 주소 |
| `sp_file`(기존) | 동봉 파일. `refType='sp_smt_quote'`, `fileType`=gerber\|bom\|cpl, 파일서버 serviceType 은 새로 정한다 |

- 목록 조회는 견적서 JSON 열을 읽지 않는다(승격 열만).
- 같은 `quoteId` 가 다시 오면 덮어쓰지 않고 2xx 로 받은 것으로 답한다(기록에는 중복으로 남김).
- `ownerMbId` 는 견적서의 `owner_mb_id`(= 로그인 토큰의 `sub`)에서 온다. 수신 때 우리 회원인지 대조해 표시한다.

### 4.2 인증 — 공유 비밀 하나 + 2분짜리 JWT (HS256)

SmartSMT 에 전달하는 규격은 `docs/SMARTSMT_AUTH_REQUEST.html` 이 정본이다. 여기에는 결정 근거와 우리 쪽 구현 메모를 둔다.

**방식**: 두 서버가 SmartSMT 전용 비밀 문자열 하나를 나눠 갖는다. 비밀을 그대로 보내지 않고, 그것으로 서명한 토큰을 보낸다.

| 쓰임 | `iss` | `aud` | 싣는 곳 |
|---|---|---|---|
| 회원 로그인 인계 | `samplepcb` | `smartsmt-login` | 주소의 `token` 파라미터 |
| 담당자 보기 전용 열람(§27.5) | `samplepcb` | `smartsmt-login` + `smt_view` · `order_id` · `order_owner` · `jti` | 주소의 `token` 파라미터 |
| 우리 → SmartSMT 호출 | `samplepcb` | `smartsmt` | `Authorization: Bearer` |
| SmartSMT → 우리 호출 | `smartsmt` | `samplepcb` | `Authorization: Bearer` |

- 공통 칸 `iss`·`aud`·`iat`·`exp`(= iat + 120). 로그인 토큰만 `sub`(회원 아이디)·`name`.
- 받는 쪽은 자기 자리에 맞는 `aud` 만 받는다 — 로그인 토큰과 호출 토큰이 서로 바뀌어 쓰이지 않는다.
- 넘기는 회원 정보는 아이디·이름(늘) + 회사명·연락처·이메일(값이 있을 때만, 2026-11-18 SmartSMT 요청 — §8 "회신 준비"). 부서·관리자 여부는 넘기지 않는다.

**결정 경과 (2026-11-13)** — 같은 논의를 반복하지 않도록 남긴다.

| 안 | 결과 | 이유 |
|---|---|---|
| ES256 키 쌍 교환 + 본문 해시 | 기각 | 사용자 판단: 지금 단계에 너무 복잡하다 |
| `X-API-Key` 고정 키 + 1회용 코드 교환 | 채택 안 함 | SmartSMT 가 HTTP 라 키가 그대로 드러난다. 로그인에 SmartSMT→우리 서버 호출이 필요해 로컬 개발기로 시험할 수 없다 |
| `JWT_SECRET` 을 SmartSMT 와 공유 | 기각 | 더 단순해지지 않는다(설정 한 줄 차이). 그 값을 가진 쪽은 로그인 없이 관리자 토큰을 만들 수 있고(`plugins/auth.ts` 는 서명만 믿는다), 주문 알림 호출·썸네일 서명도 같은 값이다 |
| **별도 공유 비밀 + HS256 JWT** | **채택** | 비밀이 전송되지 않는다. 로그인에 서버 간 호출이 없다. 양쪽 구현이 몇 줄이다 |

**우리 쪽 구현**
- **인계 주소** `GET /spcb/sso/smartsmt?state=`(sp-php, `spcb/` 아래 — 코어 비수정):
  그누보드 세션 확인 → 비로그인이면 그누보드 로그인 화면을 거쳐 돌아옴 → `spcb_jwt_encode()`(기존 `spcb/lib/jwt.php`)로
  로그인 토큰 발급 → 등록된 로그인 수신 주소로 302. `state` 는 `^[A-Za-z0-9_-]{0,200}$` 만 받고 그대로 돌려준다.
  로그인 수신 주소는 설정값이고 요청 파라미터로 받지 않는다.
- **호출 토큰 검사·발급**(sp-node, `lib/smartsmt-token.ts`): 수신 라우트는 본문을 읽기 전(`onRequest`)에 검사한다.
  `@fastify/jwt` 는 `JWT_SECRET` 으로 등록돼 있으므로 쓰지 않고 `node:crypto` 로 따로 서명·검증한다 — 두 비밀이 한 코드 길에서
  섞일 여지를 없앤다. 요청서 7.3 의 검증 견본을 단위 테스트가 그대로 돌린다.
- **설정**: sp-node `.env` 에 `SMARTSMT_BASE_URL` · `SMARTSMT_SHARED_SECRET` · `SMARTSMT_TIMEOUT_MS`,
  sp-php `spcb/lib/secret.php` 에 같은 비밀과 로그인 수신 주소. **`JWT_SECRET` 과 반드시 다른 값**,
  개발용과 운영용도 다른 값. 비밀은 DB·화면에 두지 않는다.
- **요청서의 견본 토큰**: `.tmp/smt-tools/make-example-token.cjs` 로 만들었다(견본 비밀은 문서 전용).
  요청서를 고친 뒤에는 `.tmp/smt-tools/check-auth-doc.cjs` 로 문서 속 값이 여전히 검증되는지 확인한다.

**감수하는 것**
- 비밀이 새면 교체 전까지 가짜 견적을 넣을 수 있다. P0 는 관리자 화면까지만이라 피해가 한정된다.
- 로그인 토큰이 주소에 실린다. 2분 안에 그 주소를 본 사람은 SmartSMT 에 그 회원으로 들어갈 수 있다.
  HTTP 단계에서는 SmartSMT 세션 쿠키가 어차피 보이므로 추가 위험이 아니다.
- 양쪽 서버 시계가 2분 넘게 어긋나면 실패한다.

**나중에** (구조를 바꾸지 않고 붙일 수 있다)
- HTTPS 전환 — **실제 고객 오픈 전 필수**. 그때 비밀도 새 값으로 바꾼다. 그 전에는 시험 계정·시험 파일만 쓴다.
- 로그인 토큰 1회용 처리, nginx 에서 `/api/smartsmt/` 를 SmartSMT 서버 IP 로 제한.
- 견적서 본문 서명 — 견적을 주문·결제로 잇기 전에 다시 검토한다.

**회원 정보 제공 고지·동의**: 지금은 절차를 두지 않는다. 나중에 고려한다(2026-11-13 사용자 결정).

**개발용 공유 비밀**: 2026-11-13 발급해 `apps/api/.env` 의 `SMARTSMT_SHARED_SECRET` 에 넣었다(64자, `JWT_SECRET` 과 다른 값).
SmartSMT 에는 이 값을 요청서와 별도 경로로 전달한다. sp-php `spcb/lib/secret.php` 에는 인계 주소를 만들 때 같은 값을 넣는다.

### 4.3 계약 — `@sp/api-contract` `smartsmt.ts`

- 받는 스키마는 **느슨하게**. 반드시 검사: `kind`, `envelope_version`, `header.quote_id`, `header.order_id`,
  `header.made_at`, `quote` 존재, multipart 의 `quote_id`·`order_id` 와 `header` 값 일치.
- 코드 값(`basis` 16종, `lines.status`, 블록 `reason` 11종 …)은 `z.enum` 으로 막지 않는다 — 모르는 값은
  코드 그대로 보여 준다. 재시도가 없으므로 "모르는 값이라 거절"은 데이터 유실이다.
- `rates` 는 칸 수가 고정이 아니고 **모르는 키도 보관**한다(문서 명시). 견적서 JSON 을 통째로 보관하면 충족된다.
- 한국어 라벨 사전(basis·status·reason)은 계약 패키지 한 곳에 둔다.

### 4.4 수신 라우트 — `POST /api/smartsmt/quotes`

순서: ① 토큰 검사(본문을 읽기 **전**. 비밀 미설정이면 503) → ② multipart 읽기 → ③ 최소 검증 →
④ 파일별 `bytes`·`sha256` 대조 → ⑤ 파일서버 저장 → ⑥ DB 저장 → ⑦ 2xx.

- **`envelope` 파트는 객체로 온다(확인됨)**: `@fastify/multipart` 10.0.0 은 `application/json` 값 파트를
  `secureJSON.parse` 로 객체로 바꿔 넘긴다(index.js 312–326). 기존 `collectMultipart`(lib/market.ts)는 문자열이
  아닌 값을 버리므로 그대로 쓰면 견적서가 사라진다. 이 라우트는 객체를 받아 `JSON.stringify` 로 보관한다.
  값 파트 기본 한도 1MB 도 함께 올린다.
- **10초 · 재시도 없음**: 파일서버 전송은 파일당 1요청 순차라 큰 거버 묶음은 10초를 넘길 수 있다.
  P0 는 동기 저장으로 가되 걸린 시간을 수신 기록에 남긴다. **타임아웃 상향은 미리 요청하지 않는다 — 실제로
  문제가 보이면 그때 요청한다(2026-11-13 사용자 결정).** 그때의 선택지는 SmartSMT 쪽 상향 또는
  "로컬 임시 보관 → 2xx → 뒤에서 파일서버로 옮김"이다.
- 파일 저장이 실패하면 견적만 반쪽으로 남기지 않고 2xx 가 아닌 코드로 답한다(담당자가 다시 보내도록).
- 실패 응답 본문은 SmartSMT 와 같은 모양 `{"detail":{"reason","message"}}` 으로 맞춘다.

### 4.5 관리자 라우트 — `/api/admin/smt/*` (requireAdmin)

목록 · 상세(견적서 파싱 결과 + 같은 주문의 견적 이력) · 파일 내려받기(서버 경유) · 가져오기 ·
수신 기록 · 연동 상태(주소·비밀 설정 여부만, 값은 내보내지 않음) · 주문 삭제(`POST /orders/delete`, §11).

### 4.6 관리자 화면 — 새 모듈 `smt` (`src/next`, shadcn)

| 화면 | 경로 · 이름 | 내용 |
|---|---|---|
| 견적관리(12-15 전 이름 「받은 견적」) | `/admin/smt/quotes` · `admin-smt-quotes` | 주문 단위 한 줄(최신 견적). 칸 · 탭은 **§15** |
| 견적 상세 | `/admin/smt/quotes/:id` · `admin-smt-quote` | 머리(번호·시각·요율 판) · 수량 · 견적 줄 표(묶음 소계) · 통합 합계(블록별 사유) · 경고 · 동봉 파일 · 견적 이력 · 원문 보기 · 다시 가져오기 |
| 연동 상태 | `/admin/smt/link` · `admin-smt-link` | 설정 여부 · 시험 호출 · 수신 기록 · 우리 수신 주소 표시 |

손댈 곳: `admin/menu.ts`(`AdminModuleKey`·`adminModules`·`resolveAdminModuleKey`), `next/admin-menu.ts`
(`NextModuleKey`·모듈 정의·`resolveNextModuleKey`·`nextModuleOf`), 새 `next/smt-navigation.ts`, `router.ts`,
`i18n/locales/{ko,en}.ts`, `next/pages/smt/*`, `next/components/smt/*`(배지 사전). 화면 규약은 `docs/ADMIN_NEXT_UI.md`.

### 4.7 시험

- **로그인 인계는 로컬 개발기로 바로 시험할 수 있다** — 브라우저만 두 사이트를 오간다.
- **견적서 전송은 SmartSMT 개발 서버가 로컬 개발기를 부를 수 없다** → 보내는 쪽 흉내 스크립트(multipart · 토큰 ·
  파일 3개)를 만든다. 견본 견적서는 SmartSMT 에서 받는다(§6-1).
- 단위·계약: 서버를 띄우지 않는 inject 하네스로 토큰 없음 · 만료 · `aud` 불일치 · 번호 불일치 · 해시 불일치 · 중복.
- 화면: e2e(playwright-core + `/spcb/api/me` 스텁).

## 5. 검토 의견 (위험 순)

1. **HTTP 구간은 인증 방식과 무관하게 다 보인다.** SmartSMT 세션 쿠키와 고객이 올린 거버·BOM 이 해당한다.
   실제 고객 오픈의 조건은 SmartSMT 의 HTTPS 전환이다.
2. **재시도가 없으니 수신은 "가능하면 받는다".** 모르는 코드·모르는 판은 거절하지 않고 받아서 표시를 줄인다.
   거절은 인증·형식·해시 불일치뿐이다(뒤에 둘이 더해졌다 — 이미 주문된 의뢰 §13, 담당자가 확정한 의뢰에 그 확정을 모르고 보낸 것 §33.1). 24시간 안에는 가져오기로 견적서는 되살릴 수 있지만 **파일은 전송으로만 온다**.
3. **10초 타임아웃과 파일서버 순차 전송이 부딪친다**(§4.4). 저장은 됐는데 보내는 쪽이 실패로 보면 담당자가
   다시 보내 견적이 한 벌 더 생긴다. 해롭지는 않지만 수신 기록 없이는 원인을 못 찾는다.
4. **SmartSMT 용 비밀은 `JWT_SECRET` 과 달라야 한다.** 운영에 올릴 때 같은 값을 넣는 실수가 가장 위험하다 —
   설정 이름을 처음부터 따로 둔다.
5. **최종 금액을 잘못 고르기 쉽다.** `quote.total` 이 아니라 `integrated.totals.total`. `blocked_by` 가 비어 있지
   않으면 "합계 미확정"으로 보인다.
6. **문서에 빈 곳이 많다**(§6-2). 전체 예시 JSON 이 없어 지금은 뼈대만 확정할 수 있다. 화면의 세부 칸은 견본을
   받은 뒤 맞춘다.
7. **견적의 주인은 `owner_mb_id` 로만 이어진다.** 로그인 인계가 붙기 전에 만들어진 SmartSMT 주문에는 우리 회원
   아이디가 아닌 값이 들어 있을 수 있다 — 대조에 실패하면 연결하지 않고 글자로만 보인다.

## 6. SmartSMT 에 물어야 할 것

인증 관련 회신 항목(로그인 수신 주소 · 구현 가능 여부 · 회원 정보 항목 · 담당자 로그인 · 운영 환경)은
요청서 10장에 있다. 아래는 견적서 쪽 질문이다.

1. 실제 견적서 JSON 견본 2~3건(정상 · 검토 필요 · 합계 막힘)과 동봉 파일 견본.
2. 문서에 빠진 목록·위치: `lines.group` 값, 블록의 `request_status`·`valuation`·`completeness` 값,
   `input_warnings`·`blockers`·`quote_request` 구조, `files`·`user_edits`·`development_lines`·`rates`·
   `labor_charge` 가 JSON 어디에 있는지.
3. `order_id` 는 무엇을 가리키는가, 로그인 인계 전에 만들어진 주문의 `owner_mb_id` 는 어떤 값인가.
4. 다시 보낼 때 `quote_id` 가 항상 바뀌는가, 최신 판정 기준(`made_at`?), 취소·철회를 알려 주는가.
5. 파일 최대 크기, 파일 없이 보내는 경우가 있는가.
6. `envelope_version` 이 바뀔 때의 호환 규칙. 문서 날짜 불일치(파일명 10-20 · 본문 10-22),
   `policy_is_default` 예시가 문자열 `"false"` 인 점.
7. Rates 시트의 "모르는 키 보관 (되보낼 때 필요)" — 요율·제어값을 되보내는 API 계획이 있는가.
8. 404 의 "보관 24시간"은 언제부터 세는가.

## 7. 결정 (사용자)

**정해진 것 (2026-11-13)**
- 관리자 메뉴는 새 모듈 `SMT` 로 둔다.
- P0 범위는 §3 그대로.
- SmartSMT 고객 화면은 이 프로젝트에 없다 — samplepcb 화면에 SmartSMT 진입 메뉴를 걸지 않는다(SmartSMT 가 인계 주소로 보내는 쪽만 지원).

**남은 것**
- 요청서(`docs/SMARTSMT_AUTH_REQUEST.html`)와 개발용 공유 비밀을 SmartSMT 에 전달하는 시점.
- SmartSMT 가 견적서를 보낼 수 있는 우리 개발 서버 주소(로컬 개발기는 SmartSMT 서버에서 닿지 않는다).

## 8. 구현 현황

| 단계 | 내용 | 상태 |
|---|---|---|
| 1 | 로그인 인계 주소 `GET /spcb/sso/smartsmt` | 완료 |
| 2 | 토큰 만들기·검사 (sp-node) | 완료 |
| 3 | 저장 구조(표 3개) + 견적서 수신 `POST /api/smartsmt/quotes` + 수신 기록 | 완료 |
| 4 | 견적서 가져오기 `POST /api/admin/smt/pull` | API 완료(2026-11-13) — 관리자 화면의 버튼은 5단계와 함께. 실제 견적서 수신은 SmartSMT 가 토큰 검사로 바꾼 뒤 확인 |
| 5 | 관리자 화면(모듈 `SMT`: 받은 견적 · 견적 상세 · 연동 상태) | 완료(2026-11-14) — 칸 구성은 문서로 짠 가짜 견본 기준. 실제 견본이 오면 맞춘다 |

**파일**
- sp-php: `samplepcb-web/spcb/sso/smartsmt.php`, `spcb/lib/secret.php.example`(설정 항목 2개 추가)
- sp-node: `lib/smartsmt-token.ts`(토큰), `lib/smartsmt.ts`(읽기·대조·저장·수신 기록), `routes/smartsmt-inbound.ts`,
  `lib/smartsmt-sample.ts`(문서로 짠 **가짜** 견본), `scripts/smartsmt-send-sample.ts`
- 계약: `packages/api-contract/src/schemas/smartsmt.ts`
- DB: `prisma/migrations/20261113230000_smartsmt_inbound`(추가형 — 표 3개)
- 테스트: `lib/smartsmt-token.test.ts`(14) · `lib/smartsmt.test.ts`(10) · `routes/smartsmt-inbound.test.ts`(25),
  e2e `specs/smartsmt-sso.e2e.test.ts`(4, 실로그인)

**시험하는 법**
```bash
cd samplepcb-web-mono-app/apps/api
pnpm smartsmt:send-sample                       # 정상 견적서 1건 (주문 SIM-0001 에 새 견적)
pnpm smartsmt:send-sample --blocked --status=REVIEW_REQUIRED
pnpm smartsmt:send-sample --bad-hash            # 400 FILE_MISMATCH
pnpm smartsmt:send-sample --bad-token           # 401 BAD_TOKEN
cd ../../e2e && PORTAL_E2E=1 npx vitest run smartsmt-sso   # 로그인 인계 (302 를 따라가지 않는다)
```
흉내 스크립트는 파일 3개를 실제 파일서버에 올리고 `sp_smt_*` 에 행을 만든다. 관리자 화면이 생기기 전에는 치울 화면이 없다.

**실측으로 확인한 것**
- 파일서버가 serviceType `smt` 를 받는다(올리기 · 내려받기 · 지우기, 해시 일치).
- 실제 서버 · DB 로 보낸 여섯 경우가 기대대로 답한다: 정상 200 · 같은 견적 다시 200(duplicate) · 같은 주문의 새 견적 200(최신 견적이 바뀜) ·
  잘못된 토큰 401 · 파일 내용 바뀜 400 · 파일 없이 200. 수신 기록에 일곱 줄이 남았다. 확인 뒤 시험 행과 파일은 지웠다.
- 로그인 인계의 토큰은 SmartSMT 전용 비밀로만 검증되고 `JWT_SECRET` 으로는 검증되지 않는다(e2e 가 지킨다).

**가져오기 (4단계)**
- `POST /api/admin/smt/pull` `{orderId}`(requireAdmin) → sp-node 가 `GET {SMARTSMT_BASE_URL}/api/pricing/envelope?orderId=` 를
  `Authorization: Bearer`(iss=samplepcb, aud=smartsmt)로 부른다. 받은 견적서는 전송과 같은 길로 저장한다(출처 `pull`, 파일은 전부 `missing`,
  견적서는 받은 글자 그대로). 이미 가진 `quote_id` 면 저장하지 않고 `duplicate`.
- 파일: `lib/smartsmt-pull.ts` · `routes/admin-smt.ts` · 테스트 `lib/smartsmt-pull.test.ts`(18) · `routes/admin-smt.test.ts`(8).
- 실패 코드: `SMARTSMT_NOT_CONFIGURED`(503) · `SMARTSMT_UNREACHABLE`(502) · `SMARTSMT_AUTH_REJECTED`(502) ·
  `SMARTSMT_NOT_FOUND`(404, 보관 24시간) · `SMARTSMT_NOT_READY`(409, 계산 전 · 확정 전) · `SMARTSMT_BAD_RESPONSE`(502) ·
  `ORDER_LOCKED`(409, 주문된 의뢰 §13) · `SMARTSMT_RECALCULATING`(409, 다시 계산하는 중 §33.2) · `QUOTE_CONFIRMED`(409, 확정한 의뢰라 먼저 묻는다 §33.3).
- 물어본 주문과 다른 주문의 견적서가 오면 저장하지 않는다. 다른 주소로 넘기는 응답(3xx)은 따라가지 않는다(토큰이 엉뚱한 곳으로 가지 않게).
- 가져오기는 수신 기록(`sp_smt_receive_log`)에 남기지 않는다 — 그 원장은 SmartSMT 가 보낸 시도만 담는다. 결과는 화면 응답과 서버 로그에 남는다.
- 실측(2026-11-13): 실제 SmartSMT 개발 서버를 불렀더니 `403 BAD_KEY` 가 왔고 `502 SMARTSMT_AUTH_REJECTED (HTTP 403 · BAD_KEY)` 로 답했다.
  SmartSMT 가 아직 `X-API-Key` 방식이라서다 — 요청서대로 토큰 검사로 바뀌면 통한다.
- 설정: `SMARTSMT_BASE_URL`(비우면 503), `SMARTSMT_TIMEOUT_MS`(기본 10000).

**관리자 화면 (5단계)** — `/app/admin/smt/*`, 리뉴얼 셸(`src/next`)에만 있다(옛 화면 없음).
- API(`routes/admin-smt.ts`, 전부 requireAdmin): `GET /smt/orders`(탭 · 검색 · 탭별 건수) · `GET /smt/quotes/:id`(견적서 전체 + 파일 + 이력) ·
  `GET /smt/files/:id`(서버 경유 내려받기 — SmartSMT 견적의 파일만) · `GET /smt/receive-logs` · `GET /smt/link-status` · `POST /smt/pull`.
  계약과 **라벨 사전**은 `packages/api-contract/src/schemas/smartsmt.ts`. 테스트 `routes/admin-smt.test.ts`(25).
- 화면: `next/pages/smt/SmtQuotesPage.vue`(받은 견적) · `SmtQuotePage.vue`(견적 상세) · `SmtLinkPage.vue`(연동 상태 + 수신 기록),
  조각 `next/components/smt/*`(`smt-envelope.ts` = 견적서를 타입 가드로 읽는 곳, `smt-badges.ts` = 배지 색, `useAdminSmt.ts` = 서버 상태 훅),
  배선 `next/smt-navigation.ts` · `next/admin-menu.ts` · `admin/menu.ts` · `router.ts` · i18n.
- e2e `specs/admin-smt.e2e.test.ts`(8, `PORTAL_E2E=1`): 견적 4건을 수신 주소로 넣고 목록 · 상세 · 파일 내려받기 · 이력 · 연동 상태 · 가져오기 실패 문장을 보고,
  끝나면 자기가 만든 것만 지운다. 스크린샷은 `e2e/output/admin-smt-*.png`. 가져오기 단언은 실제 SmartSMT 개발 서버를 1회 부른다.
- 화면에서 정한 것:
  - 목록의 한 줄은 주문 1건, 금액 · 상태는 마지막에 받은 견적. 탭은 전체 / 검토 필요(`REVIEW_REQUIRED`) / **합계 미확정**(최종 금액이 null).
  - 최종 금액이 미정이면 "미정"이라 쓰고 SMT 작업비를 이름을 붙여 보조로 보인다(최종 금액으로 읽히지 않게).
  - 견적서의 `owner_mb_id` 가 우리 회원이 아니면 "회원 아님" 표지. 아이디가 없거나 회원 조회에 실패하면 표지를 달지 않는다(모름).
  - 상세의 칸 이름은 SmartSMT 「견적서 전송 양식」의 "뜻" 칸을 따른다. 사전에 없는 코드는 코드 그대로 보인다.
    블록의 `request_status` · `valuation` · `completeness` 는 값 목록을 받지 못해 코드 그대로다(§6-2).
  - 요율 · 제어값과 원문 JSON 은 접힌 채로 둔다(**12-15 부터는 숨김** — 주소에 `?debug=1`, §17). 원문에는 관리자 전용 값(`labor_charge` · `user_edits`)이 들어 있다.
  - 관리자 메모(`sp_smt_order.adminMemo`) 편집은 아직 없다.
- 견본 데이터로 화면 보기: `pnpm smartsmt:send-sample`(apps/api) 뒤 `/app/admin/smt/quotes`.

**구현하며 정한 것**
- 인증 실패 기록은 시간당 30건까지만 원장에 남긴다 — 바깥에서 얼마든지 만들 수 있는 요청이라서다.
- 같은 새 주문의 서로 다른 견적 두 건이 동시에 오면 주문 행에서 유니크 충돌이 난다. 중복으로 답하면 견적을 잃으므로 한 번 더 쓴다.
- 보낸 서버의 주소는 `X-Real-IP` 에서 읽는다(`lib/client-ip.ts`) — nginx 뒤라 `request.ip` 는 언제나 127.0.0.1 이다.
- 로그인 수신 주소는 우리가 정해서 알렸고(2026-11-14), SmartSMT 가 고객 화면 주소로 바꿔 달라고 회신했다(2026-11-18):
  **`https://smteyes.samplepcb.co.kr/auth/samplepcb`**. 수신 주소는 고객 화면과 같은 주소여야 세션 쿠키가 실린다.
- 요청서의 회신 항목은 셋으로 줄였다(2026-11-14): 보내 줄 것 = 실제 견적서 견본 하나, 다르면 알려 줄 것 = 로그인 수신 주소 · 회원 정보 항목.
  뺀 것 — 구현 가능 여부(어려우면 알려 올 내용), 운영 환경(오픈 전에 다시 묻는다), 담당자 로그인(권한은 SmartSMT 가 직접 관리한다고 요청서 4.4 에 적음).
- 요청서 5.1 "견적서 보내는 법"을 넣었다 — 보낼 주소 · 인증 헤더 · 파트 표 · 규칙 · curl 예시(로컬 서버로 실제 실행해 확인).

**SmartSMT 회신과 그 뒤 (2026-11-18)**
- SmartSMT 가 요청서대로 구현을 마쳤다. 화면과 API 가 **`https://smteyes.samplepcb.co.kr`** 로 옮겨졌다(옛 `http://1.255.226.33:8090` 도 같은 서버).
  실측: 로그인 수신 주소는 토큰이 없으면 `/?login_error=NO_TOKEN` 으로 돌려보내고, API 는 `X-API-Key` 대신 토큰을 검사한다 —
  우리 비밀로 만든 토큰은 통하고(없는 주문 → 404), 쓰임이 다른 토큰은 `WRONG_AUDIENCE`, 다른 비밀은 `BAD_TOKEN`.
  로컬 sp-node 에서 `POST /api/admin/smt/pull` 을 불러 `404 SMARTSMT_NOT_FOUND` 까지 확인했다(인증 통과).
  SmartSMT 의 404 본문은 `{"detail":"…"}`(글자)라서 `detail.reason` 이 없다 — 우리 쪽은 상태 코드로 가르므로 문제없다.
- **서버 설정 스크립트** `ops/scripts/smartsmt-server-config.mjs` — 서버의 `.env` · `secret.php` 는 git 이 추적하지 않아 손으로 고쳐야 했고,
  그 과정에서 서버 `.env` 의 `JWT_SECRET` 이 로컬 개발용 값으로 바뀌어 로그인한 모든 API 가 401 이 됐다(2026-11-17).
  스크립트가 두 파일을 한 번에 맞춘다: 로그인 토큰 비밀(두 파일이 같게), SmartSMT 공유 비밀(같게), 로그인 수신 주소, SmartSMT 주소.
  비밀 값은 찍지 않고 백업은 웹 밖(`~/samplepcb-config-backups`)에 둔다. 서버에서:
  ```bash
  cd /home/samplepcb/samplepcb-web-platform && git pull
  node ops/scripts/smartsmt-server-config.mjs            # 점검만
  node ops/scripts/smartsmt-server-config.mjs --apply    # 고친다
  sudo systemctl restart sp-api && sudo systemctl reload php8.1-fpm
  ```
  로그인 토큰 비밀이 둘 다 실제 값이거나 둘 다 개발용 자리표시 값이면 자동으로 고르지 않는다(`--jwt-from=php|env` · `--new-jwt-secret`).
- **`/spcb/api/me` 는 SmartSMT 화면에 토큰을 주지 않는다.** 이 주소는 `https://*.samplepcb.co.kr` 전체에 열려 있었는데(거버 뷰어용),
  `smteyes` 도 하위 도메인이라 그 화면의 스크립트가 로그인한 회원(관리자 포함)의 우리 토큰을 받을 수 있었다 — SmartSMT 용 비밀을 따로 둔
  취지가 무너진다. `me.php` 에서 `https://smteyes.samplepcb.co.kr` 만 막았다(e2e `smartsmt-sso` 가 지킨다). 허용 목록으로 바꾸려면
  거버 뷰어의 운영 주소를 알아야 한다(이 리포에 없다).
- SmartSMT 세션 쿠키는 `smteyes` 주소에만, 이름은 `PHPSESSID` 가 아닌 것으로 — 요청서 4.4 에 한 줄 넣었다(판 0.2).
  상위 도메인 전체에 같은 이름으로 심으면 우리 로그인이 풀린다(예전 사이트와 겪은 문제 — `spcb/lib/legacy-session-pick.php`).

**운영에 올릴 때**
1. `prisma migrate deploy`(표 3개).
2. 운영용 공유 비밀을 새로 만들어 `apps/api/.env` 의 `SMARTSMT_SHARED_SECRET` 과 `spcb/lib/secret.php` 의 `SPCB_SMARTSMT_SECRET` 에 같은 값으로 넣는다.
   개발용 값을 그대로 쓰지 않는다. `JWT_SECRET` 과 같은 값이면 두 주소 모두 503 으로 닫힌다.
3. `secret.php` 의 `SPCB_SMARTSMT_LOGIN_URL` 에 SmartSMT 운영 로그인 수신 주소를 넣는다.
4. `.env` 의 `SMARTSMT_BASE_URL` 에 SmartSMT 운영 주소를 넣는다(가져오기가 부른다).
5. SmartSMT 가 HTTPS 로 바뀌었는지 확인한다(§4.2 "나중에").

**개발 단계 배포 (2026-11-13 사용자 결정)** — `new.samplepcb.co.kr` · `centrafab.co.kr`(같은 서버, 아직 오픈 전)에 그대로 올려
SmartSMT 개발 서버와 맞춰 본다. 오픈 전이라 개발용 **SmartSMT 공유 비밀**을 그대로 쓴다: 위 1번을 한 뒤 서버에서
`node ops/scripts/smartsmt-server-config.mjs --apply` 를 돌린다(위 "서버 설정 스크립트").
⚠ **로컬 `.env` · `secret.php` 를 서버에 통째로 올리지 말 것** — 로그인 토큰 비밀(`JWT_SECRET`) · DB 주소 · 경로가 로컬 값으로 바뀐다.
**실제 오픈 전에는 2~5번을 다시 한다.**

### 실제 견적서에서 알게 된 것 (2026-11-18)

SmartSMT 가 서버(`new.samplepcb.co.kr`)로 실제 견적서를 보냈다 — 17:10 · 20:50 · 22:41 세 건, 모두 200 으로 받았고 저장한 파일의 sha256 이 견적서 값과 같다.
받은 견적서는 `envelope_version` **9** 로, 「견적서 전송 양식 0.3」과 다른 곳이 있다.

| 무엇 | 실제 견적서(판 9) | 우리 쪽 대응 |
|---|---|---|
| 확정 금액 | 세 건 모두 `REVIEW_REQUIRED` — `quote.total` · `integrated.totals.total` 이 전부 `null` | 그대로 "미정" |
| 추정 금액 | `quote.estimated_total`(SMT 작업비) · `integrated.totals.estimated_total`(통합) · `estimated_blocks` 가 따로 온다. 고객 화면의 "최종합계"가 이 값 | 열 2개 추가(`smtEstimatedTotal` · `finalEstimatedTotal`, 마이그레이션 `20261118230000_smartsmt_estimated_totals` — 이미 받은 견적도 채운다). 목록 · 상세 · 이력에 **"추정"** 이라고 이름 붙여 보인다 |
| 블록 | `blocks` 는 PCB · PARTS · SHIPPING. `DETAIL` 은 줄이 없고 SMT 작업비 자신을 가리킨다(`blocked_by` · `known.blocks` · `estimated_blocks`) | 블록 · 출처 · 요청 상태 · 금액 성격 · 완전성 · 공정 묶음에 한국어 이름(계약 사전) |
| 수량 | `quantities` 의 칸이 `make_set_qty` · `spare_set_qty` · `total_set_qty` · `price_set_qty` · `order_type` | 온 칸을 온 순서대로 보인다(양식 0.3 의 이름도 사전에 남김) |
| 주문 공정 | `header.processes` = `["pcb","parts","stencil","smt"]` 또는 `["smt"]` | 조건 맨 앞에 "주문 공정" |
| 고객 요청 | `quote_request` 가 `{text, mb_id, mb_name, updated_at}` 객체, `user_edits.preorder`(긴급 · 추가 요청 · 부품 형태) | 글(`text`)만 보이고 긴급 제작 · 추가 요청을 함께 |
| PCB 사양 | `user_edits.pcb_spec_inputs`(고객이 넣은 값, PCB 를 시켰을 때) | 주문 정보에 "PCB 사양 (고객 입력)" — 칸 이름은 SmartSMT 것 그대로 |
| 그 밖 | 파일 목록은 `header.files`, 맨 위 `signature` 는 `null`, `lang` 없음 | 변경 없음 |

⚠ **새 코드 값의 한국어 이름은 우리가 붙였다** — 양식 0.3 에 값 목록이 없다(`packages/api-contract` `smartsmt.ts` 의 "실제 견적서에서 본 코드").
SmartSMT 가 값 목록을 주면 그 뜻으로 고친다. 사전에 없는 값은 화면에 코드 그대로 나온다.

**SmartSMT 에 알리거나 물을 것**

1. 첨부는 세 번 모두 `gerber_archive` · `bom` **2개**였다. `cpl` 은 파트도 없고 `header.files` 에도 없다(고객이 파일 3개를 올린 주문 포함).
2. `GET /api/pricing/envelope` 는 **부를 때마다 견적번호(`quote_id`) · `made_at` 을 새로 만든다**(13초 간격 3번 = 번호 3개).
   우리는 `quote_id` 로 중복을 가리므로 "가져오기"를 누를 때마다 이력이 한 줄씩 는다. 내용이 같으면 같은 번호가 필요하다.
3. 주문이 금방 사라진다 — 17:10 에 보낸 주문을 21:40 에 가져오니 404 "세션이 없거나 만료"(안내는 24시간). 실패 본문도 `{"detail":"글자"}` 모양이다.
4. 2026-11-18 「확인 및 요청 사항 0.1」(로그인 토큰에 회사 · 부서 · 연락처 · 이메일 추가, 담당자 확정 견적을 `POST /api/pricing/received` 로 되돌려 보내기,
   `packing` · `stackup` · `report` 파트)은 **아직 결정 · 구현 전**이다. 담당자 확정은 "수정"이 아니라 미정 블록(부품 · 배송 · SMT 작업비)을 채우는 일이라
   범위(어느 칸을 우리가 바꾸는가)를 SmartSMT 와 먼저 맞춘다.

**서버 로그인이 30분쯤에 풀리던 것** — 연동과 무관한 서버 설정이다. `/etc/php/8.1/fpm/php.ini` 의 `session.gc_maxlifetime = 1440` 을
Ubuntu 세션 청소 타이머(매시 9 · 39분)가 그대로 써서, 24분 넘게 안 쓴 세션을 지운다(그누보드의 3시간 설정은 요청 처리 중에만 적용).
`10800` 으로 바꾸고 `php8.1-fpm` 을 다시 읽힌다. smteyes 로그인은 인계 뒤 SmartSMT 자체 세션이라 samplepcb 세션이 끝나도 남는다.

**운영 반영** — `prisma migrate deploy`(열 2개 추가 + 기존 견적 채우기) 뒤 API · 웹을 다시 올린다.

### 회신 준비 (2026-11-18 밤)

SmartSMT 「확인 및 요청 사항 0.1」에 답하면서 우리 쪽에서 할 수 있는 것을 먼저 했다. 전달 문서는 두 개다 —
`docs/SMARTSMT_REPLY.html`(회신, 판 0.1) · `docs/SMARTSMT_AUTH_REQUEST.html`(요청서, 판 0.3).
(회신문은 그 뒤 요청서 한 파일 `docs/SMARTSMT_DATA_REQUEST.html` 로 바꿨다 — §10.)

**사용자 결정**

| 건 | 결정 |
|---|---|
| 주문이 4시간 반 만에 사라진 것 | 일단 넘어간다(더 보고 판단). 회신에 넣지 않는다 |
| 견적서 양식(판 9) | 값 목록을 요구하지 않고 **받은 것을 보고 맞춘다** |
| 좌표 파일(`cpl`) | 수정을 요청한다 |
| 견적번호 | 고정을 요청하고, 어려우면 **samplepcb 가 관리**하자고 제안한다(양쪽 공통 열쇠는 주문 번호) |

**구현한 것**

- **파일 파트를 이름 규칙으로 받는다** — `gerber_archive` · `bom` · `cpl` 세 이름만 받던 것을 규칙으로 바꿨다:
  소문자로 시작 · 소문자·숫자·밑줄 · 32자(`SMARTSMT_FILE_PART_PATTERN`), 견적서 하나에 12개(`SMARTSMT_MAX_FILE_PARTS`).
  `packing` · `stackup` · `report` 는 견본이 없어 형식을 묻는 대신 이렇게 열어 두었다. 규칙에 맞지 않는 이름과 모르는 글자 파트는
  읽지 않고 수신 기록에 남긴다(200). 보관 종류(`sp_file.fileType`)는 `gerber_archive` 만 `gerber`, 나머지는 파트 이름 그대로.
- **형식 실측** — SmartSMT 화면이 받는 형식(7z · rar · tar · zip · xls · xlsx · csv · txt · pos)과 실제 좌표 파일(74,025바이트, CP949)을
  로컬 수신 주소로 보내 파일서버에서 되받아 해시를 대조했다(11개 모두 같음, `.tmp/smt-tools/ext-test.cjs`). 요청 전체 한도는 nginx 100MB.
- **로그인 토큰의 회원 정보** — `company`(회원 프로필 → 옛 `mb_2`, sp-node `member-company.ts` 와 같은 순서) · `phone`(`mb_hp` → `mb_tel`) ·
  `email`(아이디와 다를 때만). 값이 없으면 칸을 넣지 않는다. 부서는 저장하는 곳이 없어 넘기지 않는다.
  SmartSMT 는 저장하지 않고, 토큰이 주소에 실리므로 접속 기록에 남기지 않는다는 조건을 두 문서에 적었다.
  **실제 오픈 전에는 개인정보처리방침에 SmartSMT 로 넘기는 항목을 적어야 한다.**

**아직 만들지 않은 것 — 담당자 견적 전송**

회신에 보낼 모양을 제안해 두었다: `POST {SmartSMT}/api/pricing/received`, 토큰은 `iss=samplepcb` · `aud=smartsmt`, 본문은 받은 견적서 JSON 에
`quote.integrated.totals`(공급가 · 부가세 · 합계)와 정한 블록의 `amount` 를 채우고 맨 위에 `review_status`(`CONFIRMED` · `HOLD`) ·
`customer_note` · `reviewed_at`. `stored: true` 만 성공으로 본다. SmartSMT 의 답(고객 화면이 읽는 칸 · `aud` · 다시 보낼 때)을 받은 뒤 만든다.
견적번호가 "나"(samplepcb 관리)로 정해지면 가져오기의 중복 판별을 견적번호 대신 주문 번호 + 내용으로 바꾼다.

**운영 반영 순서** — 푸시 → 서버에서 `git pull` · `prisma migrate deploy` · API·웹 재배포 → 그 뒤에 두 문서를 전달한다
(회신 5장 · 7장이 "반영돼 있습니다"라고 적혀 있다).

## 9. 관리자 확정 — 항목별 가격 수정 (2026-11-19)

> **2026-12-04 — 수정 · 확정 화면을 걷어냈다가(§12.16) 같은 날 다시 넣었다(§12.21).** 저장 API · 계산 · `sp_smt_review` · 읽기 주소(§10)는 그동안 그대로였다.
> 지금의 화면: 오른쪽 **「견적 확정」 패널**(SmartSMT 금액 ↔ 확정 금액, [되돌리기] [임시 저장] [확정]) + **「견적 확정」 표**(아래 9.2 의 견적서 표 · 9.6 의 부품 줄 — 접혀 있다가 편다).
> 표 말고도 「추가 작업 · 검사」 카드의 체크와 「부품 구매」 카드의 [BOM 단가 가져오기]가 같은 금액을 고친다 — §12.21.

**사용자 결정** — SmartSMT 주문 화면의 결과가 최종 가격의 바탕이다. 관리자는 그 결과를 놓고 **항목별로** 금액을 고친다.
총액을 직접 고치지 않는다 — 항목을 고치면 간접비 · 기업이윤 · 배송 · 부가세가 계산돼 총액이 나온다.
(블록 단위로만 입력하자는 안은 쓰지 않는다.) 배송비는 samplepcb 가 정한다.

### 9.1 SmartSMT 화면 실측 (주문 `a49af3b5fa9f`)

- **주문 화면** — PCB 제작 61,000 · 부품 구매 845,485 · SMT 조립 790,000(확인 필요 2건) · 메탈마스크 0 · 수삽 83,750 · 추가 작업 0
  → 공급가액 1,944,500 · 부가세 194,450 · 최종합계 2,138,950. "상세보기"는 그 자리에서 펼쳐진다.
- **견적 확인** — 「견적 미리보기」 대화상자: 통합 견적서 + 별첨 4종(PCB · BOM · 메탈마스크 · SMT 견적서) + 인쇄. "세부 견적서"는 비활성.
- **통합 견적서의 줄 = 견적서 JSON 의 `quote.lines`** (39줄. 수량이 0 인 "미적용" 줄은 화면에 나오지 않는다).
  묶음은 `quote.subtotals[]` 의 `label` · `codes`(메탈마스크 / SMT / 수삽 및 후공정 / 검사 · 시험 · 프로그램 / 완제품 조립 · 포장),
  맨 끝이 "기타: 간접비 · 기업이윤 · 배송". PCB · 부품 · 배송은 `quote.integrated.blocks[]`.
- **계산식** — 실제 견적 3건이 원 단위까지 맞는다(`.tmp/smt-tools/verify-math.cjs`):

  | 단계 | 식 |
  |---|---|
  | 직접공정비 | 견적 줄 금액의 합 |
  | 간접비 | round(직접공정비 × `markup.indirect_cost_rate`%) |
  | 기업이윤 | round((직접공정비 + 간접비) × `markup.profit_rate`%) |
  | 공급가액 | 직접공정비 + 간접비 + 기업이윤 + 이 주문에서 사는 블록(PCB · 부품 · 배송) |
  | 부가세 · 합계 | round(공급가액 × `policy.vat_rate`%), 공급가액 + 부가세 |

- ⚠ **줄에는 "—"인데 합계에는 들어 있다** — 견적서의 간접비 · 기업이윤 줄은 "—"로 나오지만, 공급가액에는 기본 요율(8% · 10%)로 계산한
  164,265원이 이미 들어 있다(줄 합 1,780,235 ≠ 공급가액 1,944,500). 견적서 머리의 `policy_is_default: true` 가 "기본 요율"이라는 표시다.
  SmartSMT 가 요율을 정하면 견적서의 `header.controls` 값이 바뀌고, 우리 계산은 그 값을 그대로 쓴다.
- 견적서에만 있고 JSON 에 없는 것: 프로젝트 이름 · 유효기간 · 납기 일수 · 결제계좌 · 공급자 정보 · 수신(회사명 · 부서 · 연락처 · 이메일).

### 9.2 구현

- **계산** — `packages/api-contract` `smartsmt-review.ts` 의 `computeSmartsmtSheet`. 화면(입력하는 동안)과 서버(저장할 때)가 같은 함수를 쓴다.
  빈 금액은 0 으로 세고 `complete: false` — 빈 금액이 하나도 없어야 확정할 수 있다(0원은 정한 금액).
- **저장** — `sp_smt_review`(마이그레이션 `20261119010000_smartsmt_review`, 추가 전용). 견적 하나에 한 벌: 고친 줄 금액 · 블록 금액 · 고객 안내 글 ·
  계산 결과 · 상태(`draft` 임시 저장 / `confirmed` 확정) · 누가 · 언제. 고치지 않은 항목은 저장하지 않는다(SmartSMT 금액 그대로).
- **API** — `PUT /api/admin/smt/quotes/:id/review`(항목 금액만 받고 합계는 서버가 계산, 확정은 빈 금액이 있으면 409) ·
  `DELETE …/review`(SmartSMT 금액으로 되돌림). 상세 응답에 `review`, 목록 · 이력에 `reviewStatus` · `reviewTotal`.
- **화면** — 견적 상세의 "견적서" 구획(`SmtQuoteSheet.vue`): 통합 견적서와 같은 순서의 표, 줄마다 SmartSMT 금액과 확정 금액 입력칸,
  묶음 소계, 기타(간접비 · 기업이윤은 자동 계산, 배송은 입력), 합계는 SmartSMT 금액과 확정 금액을 나란히. 수량 0 인 줄은 접어 둔다.
  임시 저장 · 확정 · SmartSMT 금액으로 되돌리기, 고객 안내 글. 목록은 확정한 견적에 "확정 314,116원"처럼 보인다.
- 줄끼리 물린 식(예: 샘플 최소작업비 조정 = 300,000 − 실장 소계)은 다시 계산하지 않는다 — 줄마다 관리자가 정한다.

### 9.3 아직 없는 것

- **확정 견적을 SmartSMT 에 알리기** — 우리가 보내지 않는다(`POST /api/pricing/received` 는 쓰지 않기로 했다).
  SmartSMT 가 우리 쪽에서 읽어 간다 — §10. 읽기 주소를 만들기 전까지 확정은 우리 쪽 기록이다.
- 고객에게 메일로 알리기, 확정 견적서 출력(통합 견적서 모양)은 정하지 않았다.

**운영 반영** — `prisma migrate deploy`(표 1개 추가) 뒤 API · 웹 재배포.

### 9.6 부품 줄 — 부품별 수량 · 단가 (2026-12-01)

판 11 부터 `PARTS` 블록에 부품 줄(`detail.lines[]`, 부품 하나에 한 줄)이 온다. 관리자는 부품 금액 한 칸 대신 **부품별 수량 · 단가**를 고칠 수 있다.

**실측** (주문 `8f02810503a5`, 73줄)

- 줄 금액 = `round(수량 × 단가)` — 가격 있는 11줄 전부 맞음. 단가는 소수(원), 수량은 총 구매 수량(정수).
- 줄의 합 = `detail.items_total_krw` = 블록 금액(13,337). 블록에는 `management_fee_krw` · `shipping_fee_krw` 칸도 있다(이 견본은 0).
- 가격 없는 줄 34개(`unit_price` · `amount` 가 null), 싣지 않는 자리(`mount: NC`) 28개는 수량 0 · 금액 0. 줄에 고유 번호가 없다 — **줄 번호(0부터)** 를 키로 쓴다(보관한 견적서는 바뀌지 않는다).

**계산** (계약 `smartsmt-review.ts` — `smartsmtPartLineAmount` · `computeSmartsmtParts`)

- 줄 금액 = `round(수량 × 단가)`. 비운 칸은 SmartSMT 값. 수량 0 은 0원, 수량만 바꿨는데 단가가 없으면 가격 없음.
- 부품 금액 = 받은 부품 금액 + (고친 뒤 줄의 합 − 받은 줄의 합) — 줄에 없는 금액(관리비 · 부품 배송비)은 그대로 남는다.
- 부품 금액 칸에 직접 넣은 값(`blockAmounts.PARTS`)이 있으면 **그 값이 앞선다**(화면이 그렇다고 알린다).
- 부품은 블록이라 직접공정비에 들지 않는다 — 간접비 · 기업이윤은 바뀌지 않고 공급가액 · 부가세만 바뀐다.
- 가격 없는 줄은 부품 금액에 들어 있지 않다. 확정을 막지 않는다(부품 금액 자체가 미정일 때만 막는다).

**구현**

- 저장 — `sp_smt_review.partLines`(JSON, NULL 허용 · 마이그레이션 `20261201100000_smartsmt_review_part_lines`): `{ 줄 번호: { qty, unitPrice } }`, 고친 줄만.
- API — `PUT …/review` 본문에 `partLines`(수량 0 이상 정수 · 단가 0 이상 숫자 · 키는 줄 번호). 없는 줄 · 빈 고침은 버린다.
- 확정 견적서(`applySmartsmtReview`) — 고친 줄의 `qty` · `unit_price` · `amount`, `detail.items_total_krw`(줄의 차액만큼), 블록 `amount`,
  그리고 블록 금액이 바뀌면 `display_only_unit_price`(금액 ÷ 수량)도 맞춘다(PCB 등 다른 블록도 같다).
- 화면 — 견적서 표 아래 「부품 줄」(`SmtPartLines.vue`): 접혀 있다가 펼친다. 자리 · 부품 · 실장/조달 · 검색 결과 · 수량 · 단가 · SmartSMT 금액 · 확정 금액.
  미실장 · 수량 0 인 줄은 접어 두고, "가격 없는 줄만" 보기가 있다. 고치면 위 표의 부품 칸에 "부품 줄 반영"이 붙고 합계가 따라 바뀐다.

**하지 않는 것** — NC ↔ 실장 · 사급 ↔ 도급 전환, 제작 수량(SET) 변경. 이것들은 실장점 · 피더 수가 바뀌어 SMT 줄까지 다시 계산해야 하므로
SmartSMT 에서 다시 견적 요청한다. `uncosted_*` 칸(가격 없는 부품 목록)은 뜻을 확인하지 못해 건드리지 않는다.

**운영 반영** — `prisma migrate deploy`(열 1개 추가) 뒤 API · 웹 재배포.

**운영 확인 (2026-12-01, 배포 직후)** — 시험 의뢰 `8f02810503a5`(견적 16)에서 부품 줄 둘을 고쳐 다시 확정했다.

| 본 곳 | 결과 |
| --- | --- |
| 관리자 화면 | D5 수량 6→12(834→1,668) · C1 단가 100(18개, 가격 없음→1,800) → 부품 13,338 → **15,972**, 공급가액 1,386,898 · 부가세 138,690 · 합계 **1,525,588**. 새로 불러와도 남는다 |
| 읽기 주소 → SmartSMT `/api/orders/{id}` | 확정 견적서의 부품 블록 `amount` 15,972 · `display_only_unit_price` 2,662 · `items_total_krw` 15,972, 고친 두 줄의 `qty` · `unit_price` · `amount` 가 그대로 간다 |
| SmartSMT 통합 견적서 | 부품 "도급 · 6 SET · 2,662원 · 15,972원", 공급가액 · 부가세 · 총합계 일치. 내 의뢰 목록의 확정 금액도 1,525,588 |
| 견적관리(sp-php) | "1,525,588원 · 견적 확정", 링크는 `/open?order=` |

**SmartSMT 화면에 안 나오는 것** — 부품 **별첨의 표가 비어 있다**("—" 한 줄, 합계 15,972 · 부가세 1,597 만 나온다). 고친 줄 때문이 아니다:
보관한 의뢰를 여는 「견적서 확인」은 부품 표를 SmartSMT 의 작업 자료(`parts`)로만 그리는데 그 자리에 `null` 을 넣고(화면 스크립트 `source: { board: null, parts: null … }`),
견적서의 `PARTS.detail.lines` 는 읽지 않는다. 같은 이유로 통합 견적서의 "부품 구성" 줄도 종수 · 총 수량 없이 "1세트"로 나온다.
→ 고객은 부품 총액만 보고 **어느 부품이 얼마인지는 못 본다**. SmartSMT 에 요청할 것: 보관한 의뢰의 부품 별첨을 `PARTS.detail.lines`(자리 · 품명 · 규격 · 수량 · 단가 · 금액)로 그리기
— **요청서 판 0.2 의 6장에 넣었다**(12-01, 전달은 사용자). 시험 의뢰의 고친 부품 줄은 SmartSMT 가 볼 견본이라 그대로 둔다.

시험 흔적: 그 견적의 확정에 고친 부품 줄 둘(D5 · C1)이 남아 있다 — 관리자 화면에서 두 칸을 비우고 확정하거나 "SmartSMT 금액으로 되돌리기".

### 9.7 반영 금액으로 보기 — 상세의 카드 · 창 · 머리가 한 기준 (2026-12-05)

사용자 지적(12-05, 의뢰 `662263c9c000` 견적 559): 빈 줄(피더 작업비 · 사급 컷테이프)을 채우고 확정까지 했는데 머리는 "검토 필요 · 합계 막힘", 분석 카드는 "확정 금액이 정해지지 않았습니다",
SMT 조립 카드는 "확인 필요 2건"이었다. 확정은 됐는데 화면 대부분이 SmartSMT 가 보낸 견적서만 읽어서다. 사용자 결정: **기본은 수정된 금액으로 보이고, SmartSMT 원본은 따로 볼 수 있게.**

- **반영본** — 계약 `applySmartsmtDraft`(smartsmt-review.ts): 받은 견적서 사본에 견적 확정 표의 지금 값(고친 줄 · 블록 · 부품 줄, PCB · 부품은 트랙의 확정가 13.8)을 넣는다.
  확정 견적서(`applySmartsmtReview`)와 같은 규칙이되 ① 아직 정하지 않은 금액은 미정으로 두고 합계는 추정으로(SmartSMT 가 추정을 안 줬으면 추정도 미정) ② 바꾼 칸에 SmartSMT 값을 `_source` 로 남긴다
  ③ 바꾸지 않은 줄의 상태(피치 추정 등)는 둔다 ④ 고친 줄의 식은 "담당자 확정 금액"(견적서의 식이 그 금액을 설명하지 않는다). 아직 저장하지 않은 입력도 바로 반영한다.
- **스위치** — 상세 머리 `[반영 금액 | SmartSMT 원본]`, 기본 반영 금액. 카드(PCB · NC · 부품 · SMT 조립 · 메탈마스크 · 수삽 · 추가 작업) · 분석 카드 · 창 셋(PCBA Details · 예상 견적 · 검토서)이 따른다.
  견적 확정 표 · 패널은 원래부터 SmartSMT 금액과 확정 금액을 나란히 보여 그대로다. 「고객 요청」 · 「통합 합계 블록」 · 원문 JSON 은 받은 견적서다.
- **머리 배지** — 반영 금액: "담당자 확정 2,779,469원" · "임시 저장" · "저장하지 않은 변경" · "담당자 확정 전" + 빈 항목이 있으면 "미정 N건". SmartSMT 원본: 지금까지의 견적 상태 · 합계 막힘.
- **카드 표시** — 바뀐 금액 옆에 "고침"(SmartSMT 금액이 있던 줄) · "담당자 입력"(없던 줄) · "PCB 확정가 / 확정 전" · "BOM 확정가 / 확정 전", 툴팁에 SmartSMT 금액. 원본으로 보면 표시가 없다.
- **원본 보기** — "SmartSMT 가 보낸 견적서 그대로" 띠, 추가 작업 카드의 체크 · 금액은 잠근다(고치는 것은 반영 금액에서).
- 분석 카드의 smteyes 가견적 안내 세 줄은 합계가 확정일 때(반영 금액으로 다 정해졌을 때) 빼고, 금액 없는 SMT 줄을 채웠으면 경고 대신 "담당자가 금액 입력 N건"(알림).
- 고칠 것이 없고 트랙에 이어진 블록도 없으면 반영본 = 받은 견적서.

559 실측: 반영 금액 — PCB 118,182 · 부품 644,702 · SMT 조립 1,140,060(피더 10,000 · 사급 컷테이프 20,000 담당자 입력, QFN · BGA 고침) · 공급가액 2,526,790 · 최종합계 2,779,469,
SmartSMT 원본 — 담당자 견적 · 681,853 · 확인 필요 2건 + 1,110,000 · 추정 2,651,052. 시험: API 단위(`smartsmt-review.test.ts` 반영본 3건), e2e `admin-smt`(입력 중 · 확정 뒤 머리 배지, 원본 전환, 트랙 확정 전 부품 · PCB).

## 10. 의뢰 데이터는 samplepcb 가 보관한다 (2026-11-19)

**결정(사용자) · SmartSMT 동의** — 의뢰 데이터를 양쪽이 따로 갖지 않는다. samplepcb 가 보관하고 SmartSMT 는 읽어 간다.
담당자 견적 전송(우리 → SmartSMT)은 만들지 않는다. SmartSMT 가 고칠 것은 SmartSMT 에 요청하고, 금액은 우리 관리자가 항목별로 고친다(§9).
SmartSMT 에 전달하는 규격은 `docs/SMARTSMT_DATA_REQUEST.html`(의뢰 데이터 연동 요청서, **판 0.2** — 12-01 에 여섯 가지 반영 확인과 새 요청 하나를 더함)이다(이 절은 그 배경과 우리 쪽 할 일).

**전달 문서는 이 한 파일이다(사용자 결정 11-19)** — 처음에는 "확인 요청 회신"(`SMARTSMT_REPLY.html`) 10개 장 안에 요청이 섞여 있어 받는 쪽이
무엇을 해야 하는지 찾기 어려웠다. 요청서로 다시 짰다: 1장 해 주실 일(여섯 가지 · 순서 그림 · 회신 항목) → 2장 보낼 때 → 3장 읽어 가는 주소 →
4장 화면 · 열기 주소 → 5장 부품 줄 → 6장 부품 별첨 표 그리기(판 0.2 에서 더함) → 7장 보내 준 요청에 대한 답(표 하나). 인증 요청서(`SMARTSMT_AUTH_REQUEST.html`)는 SmartSMT 가 이미
구현한 문서라 다시 보내지 않는다 — 판 0.3 에서 바뀐 두 가지(로그인 토큰 칸 · 파일 파트)는 새 요청서 6장에 들어 있다.
만드는 법: `.tmp/smt-tools/data-request-body.html` → `build-data-request.cjs`(인증 요청서의 style 을 쓴다).

### 10.1 실측 — 왜 필요한가

- SmartSMT 의 "내 의뢰" 목록과 원본 파일은 **고객 브라우저의 IndexedDB**(`SmartsmtHistoryDB` — quotes · payloads · sources, 10건 · 200MB 한도)에 있다.
  계정이 아니라 브라우저에 묶여 다른 PC · 브라우저에서는 보이지 않는다. "진행 상태" 버튼이 다시 부르기(그 저장분으로 주문을 다시 연다)다.
- 주소로 주문을 여는 길은 `/quote?order={주문 번호}`(견적서 화면)뿐이고, SmartSMT 서버에 주문이 살아 있을 때만 된다(4시간 반 뒤 404 를 본 적이 있다).
- 받는 견적서에는 부품 줄이 없다 — `PARTS` 블록의 합계 · 장당 금액 · PartsEyes 견적 번호뿐. 수량 · NC · 사급을 바꾸면 SMT 줄이 함께 바뀌어 SmartSMT 재계산이 필요하다.
- 견적관리(`spcb/pages/quotes.php`)는 `/api/pcb-projects` · `/api/bom/quotes` 두 목록을 합쳐 그린다 — SMT 는 세 번째 출처로 넣는다.
- 살펴본 방법: 공개 스크립트를 받아 낱말로 찾는다(`.tmp/smt-tools/scan-smteyes3.cjs` · `grep-bundle.cjs`). 화면에서 "진행 상태"는 누르지 않는다(의뢰가 다시 열린다).

### 10.2 규격 요약 (요청서 2장 ~ 5장)

| 방향 | 무엇 |
|---|---|
| SmartSMT → samplepcb | `POST /api/smartsmt/quotes` 에 `state` 값 파트(작업 상태 JSON, 8MB, 우리는 뜻을 보지 않고 보관), 원본 파일 전부, 같은 `order_id`, `header.title`(선택) |
| SmartSMT → samplepcb (읽기) | `GET /api/smartsmt/orders?owner=` 목록 · `GET /api/smartsmt/orders/{order_id}?owner=` 한 건 · `GET …/files/{part}?owner=` 파일. 토큰은 견적서 전송과 같다(`aud=samplepcb`). 주인이 다르면 404 |
| 한 건 응답 | `envelope`(받은 그대로) · `confirmed_envelope`(확정 금액을 채운 견적서, 확정 전 null) · `state` · `files` · `review_status`(REVIEWING · CONFIRMED) · `customer_note` |
| 고객 → SmartSMT | 견적관리의 SMT 행 → 열기 주소(제안 `https://smteyes.samplepcb.co.kr/open?order=`) — SmartSMT 가 만들고 주소를 알려 준다 |
| 견적서의 부품 줄 | `PARTS` 블록 `detail.lines[]`(refs · name · spec · mount · supply · qty · unit_price · amount · match), 줄 합 = 블록 금액 |

- 견적번호는 고객이 "견적 요청"으로 보낸 번호를 우리가 보관해 돌려준다 — SmartSMT 에 번호 고정을 요구하지 않는다.
  그래서 **가져오기의 중복 판별을 견적번호 대신 주문 번호 + 내용으로** 바꿔야 한다.
- 읽기 응답의 칸 이름은 견적서와 같은 밑줄 표기(`order_id` …)다. 견적서 전송의 응답(`data.quoteId`)은 그대로 둔다.
- 저장만 한("보내기 전") 의뢰는 1차에서 SmartSMT 브라우저에 그대로 둔다.

### 10.3 우리 쪽 구현 (2026-11-19, 1~4 완료)

1. **수신** — `state` 값 파트를 뜻을 보지 않고 보관한다(`sp_smt_quote.state`, 8MB 를 넘으면 받지 않는다 — 413 또는 400).
   `header.title` 은 주문 이름(`sp_smt_order.title`), `header.processes` 는 `sp_smt_quote.processes`(목록이 견적서 본문을 읽지 않게).
   마이그레이션 `20261119210000_smartsmt_order_data`(추가 전용 3열 + 받은 견적의 공정 채우기).
2. **읽기 주소 세 개** — `routes/smartsmt-orders.ts`(SmartSMT 전용 토큰, 실패 본문은 견적서 전송과 같은 모양) · 조회는 `lib/smartsmt-orders.ts`.
   기준은 그 주문의 **마지막 견적**(관리자가 확정하는 견적)이고, 원본 파일 · 작업 상태는 거기 없으면 같은 주문의 앞선 견적에서 찾는다
   (가져온 견적에는 둘 다 없다). 확정한 것만 내보낸다 — 임시 저장은 "검토중"이고 금액 · 안내 글을 싣지 않는다.
   확정 금액을 채운 견적서는 계약의 `applySmartsmtReview`(§9 의 계산을 받은 견적서 모양에 적용, 받은 견적서는 바꾸지 않는다).
3. **가져오기 중복 판별** — `findSmartsmtSameContent`: 그 주문의 마지막 견적과 **견적번호 · 만든 시각을 뺀 내용**이 같으면 저장하지 않고
   우리가 보관한 견적번호를 돌려준다(키 순서는 상관없다 — 보낼 때와 가져올 때의 키 순서가 다르다).
   실제 SmartSMT 로 확인: 고객이 고친 주문은 새 견적으로 저장되고, 바로 다시 가져오면 `duplicate: true`.
4. **고객 화면** — `GET /api/smt/orders`(회원 JWT, 본인 것만, 견적서 본문은 싣지 않는다) + 견적관리(`spcb/pages/quotes.php`)의 SMT 행:
   이름 · 공정 · 접수일, 확정이면 확정 금액 · "견적 확정", 아니면 가견적 · "검토 중". 제목이 SmartSMT 화면으로 가는 링크(새 창)이고
   주문 · 삭제 대상이 아니라 체크는 잠근다(→ 확정된 의뢰는 §13 부터 주문할 수 있다). 의뢰가 없으면 [SMT] 필터를 보이지 않는다. CSS 를 고쳐 `G5_CSS_VER` 를 올렸다.
   링크 주소는 `SMARTSMT_OPEN_URL_TEMPLATE`(`{order_id}` 자리), 없으면 `{SMARTSMT_BASE_URL}/quote?order=…` — SmartSMT 가 열기 주소를 알려 주면 설정만 바꾼다.
   (→ 지금 기본값은 `/open?order=…`. 화면을 골라 여는 링크는 §27.4)
- 검증: API 테스트(수신 · 조회 · 읽기 주소 · 가져오기 · 확정 견적서) + e2e `smt-order-data`(보내기 → 읽기 주소 → 견적관리 → 확정 → 다시 읽기).
- **운영 반영**: `prisma migrate deploy` → API · 웹 · sp-php 재배포(CSS 버전 포함). 그 뒤에 요청서(`SMARTSMT_DATA_REQUEST.html`)를 전달한다.

남은 것:

5. **SmartSMT 반영 뒤** — 실제 작업 상태로 왕복 시험, 부품 줄이 오면 관리자 견적서 표에 부품 묶음(부품별 수량 · 단가).
6. **다음 단계** — 저장만 한 의뢰, 확정 알림 메일, 요청서(판 0.4)에 6장 내용 합치기.

### 10.4 SmartSMT 구현 실측 (2026-11-19 밤)

요청서를 보내기 전에 SmartSMT 가 어디까지 만들었는지 바깥에서 재 보았다(`.tmp/smt-tools/probe-auth-live.cjs` · `apidoc-from-bundle.cjs` · Aside).
인증 연동 요청서(판 0.2)의 내용은 사실상 다 구현돼 있다. 새 요청(§10.2)은 아직 하나도 반영되지 않았다 — 문서 전달 전이라 당연하다.

| 항목 | 실측 |
|---|---|
| 로그인 시작 | `GET /api/auth/start?next=` → 302 `https://new.samplepcb.co.kr/spcb/sso/smartsmt?state=…`. `state` 는 돌아갈 화면 경로(base64url, `/` → `Lw`). 바깥 주소를 `next` 로 줘도 `/` 로 바꾼다 |
| 로그인 수신 | `GET /auth/samplepcb?token&state` — 토큰 없음 · 읽을 수 없음 · 다른 비밀 · 다른 `aud`/`iss` · 만료 · `sub` 없음을 모두 거절(`/?login_error=NO_TOKEN\|BAD_TOKEN\|WRONG_AUDIENCE\|EXPIRED`) |
| 세션 쿠키 | `smartsmt_user` — HttpOnly · Secure · SameSite=Lax · 호스트 전용(요청서 4.4 대로). 돌아온 주소에 토큰이 남지 않는다 |
| `state` 대조 | **하지 않는다** — 올바른 토큰이면 `state` 가 엉뚱해도 세션을 만든다(돌아갈 경로로만 쓴다). 요청서는 "보냈다면 확인"이라 어긴 것은 아니다. 로그인 토큰 1회용 처리와 함께 오픈 전 검토 항목 |
| 서버 간 토큰 | `GET /api/pricing/envelope` — 토큰 없음 · 다른 `aud` · 만료를 거절, 옛 `X-API-Key` 는 통하지 않는다. 없는 주문의 404 본문은 `{"detail":"글자"}` 모양 |
| 연동 토큰을 받는 주소 | 자체 API 목록(공개 스크립트)에 `GET /api/pricing/envelope` · `POST /api/pricing/received` 둘뿐. `/api/staff-quotes` 는 로그인 세션(권한 `quote_publish`)이 있어야 한다 |
| 회원 정보(company · phone · email) | 우리 서버의 토큰에는 들어간다(배포됨). SmartSMT 는 **아직 쓰지 않는다** — `/api/user` 에 칸이 없고 견적서 수신란이 빈 칸으로 고정돼 있다 |
| 좌표 파일 | 11-19 에 새로 받은 3건도 2개(`gerber_archive` · `bom`)뿐. `state` 파트 · `header.title` · 부품 줄도 없다 |
| 주문 보관 | 11-18 22시 주문이 11-19 21시에도 가져와졌다(23시간) — "4시간 반 뒤 404"는 고정 규칙이 아니다 |

우리 서버(`new.samplepcb.co.kr`)에는 읽기 주소 · 고객 목록 · 로그인 토큰의 새 칸이 올라가 있다(같은 날 확인).

⚠ 실측 중 **가짜 회원 아이디(`probe-auth-check`)로 SmartSMT 세션이 한 번 만들어졌다** — "올바른 토큰 + 틀린 state"가 거절될 줄 알고 보냈는데 받아들여졌다.
쿠키는 버렸지만 SmartSMT 쪽에 그 아이디의 사용자 기록이 남았을 수 있다. 다음에 인증을 재 볼 때는 올바른 로그인 토큰을 보내지 않는다.

### 10.5 SmartSMT 반영 뒤 왕복 시험 (2026-12-01)

SmartSMT 가 요청서(`SMARTSMT_DATA_REQUEST.html`)를 반영했다. 운영(`new.samplepcb.co.kr` ↔ `smteyes.samplepcb.co.kr`)에서
시험 의뢰 `8f02810503a5`(관리자 계정)로 처음부터 끝까지 돌려 보았다 — 여섯 가지 요청이 모두 동작한다.

| 요청 | 확인한 것 |
|---|---|
| 1 파일 전부 | 11-22 견적부터 `cpl` 이 온다(올린 주문에 한해). 해시 일치 |
| 2 작업 상태 · 이름 | `state` 파트(약 17KB, 맨 위 10칸) · `header.title` 이 온다. 견적서는 **판 11** |
| 3 주문 번호 유지 | 열기 주소로 다시 불러 견적 요청 → 우리 서버에 **같은 주문의 두 번째 견적**으로 쌓였다(파일 3개 · 작업 상태 포함) |
| 4 samplepcb 에서 읽기 | SmartSMT `GET /api/orders`(목록) · `/api/orders/{id}`(한 건) 가 우리 읽기 주소의 내용을 그대로 낸다. 내 의뢰 화면은 이 목록 + 브라우저에 저장만 한 의뢰를 함께 보인다. 복원(`POST /api/orders/{id}/restore`)은 약 30초 |
| 5 열기 주소 | `/open?order=` — 검토 중이면 복원해 작업 화면으로, 확정이면 "견적서 확인"(확정 금액)으로 간다 |
| 6 부품 줄 | `PARTS` 블록 `detail.lines` — 칸 이름이 제안 그대로, 줄 합 = 블록 금액 |
| 회원 정보 | 견적서 수신란에 회사명 · 이름 · 연락처 · 이메일이 채워진다(부서는 빈 칸) |
| 가견적 안내 | "확정 견적은 담당자 검토 후 안내됩니다" — 확정 견적서에는 나오지 않는다 |

**확정 왕복** — 운영 관리자 화면에서 빈 항목 둘(피더 작업비 10,000 · 사급 컷테이프 0)을 채워 확정했다. 가견적 1,509,622 → 확정 1,522,690
(직접 1,039,500 · 간접 83,160 · 이윤 112,266 · 공급가액 1,384,264 · 부가세 138,426).
SmartSMT 는 목록에 `CONFIRMED` · 확정 합계를, 견적서에 **우리가 보관한 견적번호** · 확정 금액 · 채운 줄 · 간접비/기업이윤 금액 · 고객 안내 글을 보였다.
samplepcb 견적관리의 그 줄도 확정 금액 · "견적 확정"으로 바뀌었다. 판 11 에서도 계산식은 원 단위까지 맞는다.

**판 11 에서 달라진 것**(판 9 대비): `header.title` · `PARTS.detail.lines` · `signature{algorithm:"HMAC-SHA256", value}`(서명을 붙이기 시작했다 — 우리는 아직 검증하지 않는다).
SmartSMT 가 요율(`policy_is_default=false`)과 배송비(5,000, `MANUAL` · `CONFIRMED`)를 설정했다. 담당자 견적 전송(`/api/pricing/received`) · `/api/staff-quotes` 는 없어졌다.

**알아 둘 것**

- 다시 부르면 SmartSMT 가 처음부터 다시 계산한다 — 부품 금액이 1원 달라졌다(13,337 → 13,338, 환율). 재요청한 견적은 새 견적이라 **확정은 새 견적에서 다시** 한다.
- 견적 미리보기 버튼 이름이 "견적 확인" → "예상 견적"으로 바뀌었다. 작업 중 미리보기의 견적번호는 그때 새로 만든 번호다(확정 견적서는 우리가 보관한 번호).
- 시험 흔적: 그 의뢰에 두 번째 견적 1건, 요청사항 "[연동 시험] …", 확정(안내 글 "[연동 시험] … 실제 견적이 아닙니다")이 남아 있다. 확정은 관리자 화면의 "SmartSMT 금액으로 되돌리기"로 푼다.
- 보지 못한 것: 우리 서버가 답하지 않을 때의 안내(502 `SAMPLEPCB_UNAVAILABLE`) · `stackup`/`packing` 파일 · 내 의뢰의 "검토서" 버튼.

**우리 쪽 남은 일**

1. ~~서버 `.env` 에 열기 주소 설정~~ → **기본값을 열기 주소(`/open?order=`)로 바꿨다**(12-01). 설정 없이 배포만 하면 견적관리의 링크가 열기 주소로 간다.
2. ~~부품 줄을 관리자 견적서 표에(부품별 수량 · 단가)~~ → **완료 · 운영 확인**(12-01, §9.6). 금액은 SmartSMT 통합 견적서까지 맞게 간다.
   남은 것은 SmartSMT 쪽 — 보관한 의뢰의 부품 별첨 표가 비어 있다(§9.6 운영 확인).
3. 견적서 서명 검증은 선택(무엇을 어떤 키로 서명하는지 SmartSMT 에 확인한 뒤).
4. 다음 단계: 저장만 한 의뢰 · 확정 알림 메일.

## 11. 주문 삭제 — 관리자 하드 삭제 (2026-12-04)

**결정(사용자)** — ① 주문 **전체** 삭제(견적 이력 한 건씩은 지우지 않는다) ② **강제 삭제** — 확정한 주문도 막지 않고 화면이 안내만 한다
③ **하드 삭제**(숨김 플래그 없음 → 마이그레이션 없음). 개발서버에 쌓인 시험 주문 정리가 목적이다.

| | |
|---|---|
| API | `POST /api/admin/smt/orders/delete` `{ids: number[] (1~100, 주문 행 번호)}` → `{requestedCount, deletedCount, retainedCount, deletedIds, skipped[{id,orderId,reason}], quoteCount, fileCount}` |
| 계약 | `smartsmt.ts` — `AdminSmtOrderDeleteBody/Response` · `SMARTSMT_PROTECTED_ORDER_IDS` · `isSmartsmtProtectedOrder` · `ADMIN_SMT_ORDER_DELETE_MAX` |
| 구현 | `apps/api/src/lib/smartsmt-delete.ts`(주문마다 따로) · 라우트 `routes/admin-smt.ts` |
| 화면 | 목록 — 체크박스 + `SelectionBar`(현재 쪽만 선택) · 상세 — 머리의 [주문 삭제](지우면 목록으로) · 확인문 `components/smt/smt-delete.ts` |

**순서(바꾸지 말 것)** — ① `sp_file` 행 조회 → ② 한 트랜잭션에서 `sp_file` 삭제 → 견적 삭제(`sp_smt_review` 는 cascade) → 주문 삭제 → ③ DB 가 끝난 **뒤** 파일서버 삭제.

- `sp_file` 은 FK 가 없는 느슨한 참조(`refType='sp_smt_quote'`, `refId`=견적 행 번호)라 cascade 가 닿지 않는다 — 직접 지운다(안 지우면 고아 행 + 파일서버에 파일이 남는다).
- `sp_smt_order.latestQuoteId` ↔ `sp_smt_quote.orderRefId` 가 서로를 가리킨다. 견적을 먼저 지워 `latestQuoteId` 를 SET NULL 로 만든 뒤 주문을 지운다.
- 파일서버는 DB 뒤에 지운다(BOM 일괄 삭제와 같은 방식 — 동시 5건, 실패는 건수를 경고 로그로만 남기고 흐름을 막지 않는다).
  실패하면 그 파일은 파일서버에 고아로 남는다(`pathToken` 은 DB 에서 이미 사라졌다). `deleteFromFileServer` 의 "DB 보다 먼저" 권고와 **반대로 택한 것**이다 —
  파일을 먼저 지우면 DB 삭제가 실패했을 때 파일 없는 반쪽 주문이 남기 때문이다.
- 일부만 지워질 수 있다 — `skipped` 이유: `not_found`(이미 없음) · `protected`(삭제 금지 주문). 전체를 되돌리지 않고 건수로 알린다(BOM 일괄 삭제와 같은 모양).

**삭제 금지 주문** — `SMARTSMT_PROTECTED_ORDER_IDS = ['8f02810503a5']`. §10.5 의 왕복 시험 의뢰(고친 부품 줄을 SmartSMT 반영 확인용으로 유지)이다.
서버가 건너뛰고(`protected`) 화면은 체크 · 삭제 버튼을 잠근다. 보존이 끝나면 계약의 배열에서 빼면 된다.

**알아 둘 부작용**

- 고객 견적관리의 SMT 행(`GET /api/smt/orders`)이 사라진다 — 고객이 본 확정 금액도 함께. 확인창이 "확정한 견적이 있는 주문 N건"을 알린다. 고객에게 알림은 가지 않는다.
- SmartSMT 의 읽기 주소(`/api/smartsmt/orders…`)는 지운 주문에 404 를 준다.
- **되살아난다** — SmartSMT 가 같은 주문을 다시 보내거나 관리자가 "견적서 가져오기"를 하면 새 주문으로 다시 생긴다(견적 번호 · 내용 중복 판별도 지워진 행에 의존하므로 막지 못한다). 막으려면 숨김/차단 목록이 필요하다 — 하드 삭제를 택한 이상 하지 않는다.
- 하드 삭제는 `envelope` 까지 사라진다. 감사는 서버 로그(`smartsmt: 주문 삭제` — 주문 번호 · 견적 수 · 파일 수 · 확정 여부 · 지운 관리자)뿐이다.
- `sp_smt_receive_log` 는 주문 번호 문자열로만 묶여 있어 남긴다(수신 감사 기록).

**시험** — API `admin-smt.test.ts`(권한 · cascade 순서 · 파일 행 · 파일서버 호출 순서 · 삭제 금지 · 이미 없음 · 중복 번호 · 파일서버 실패 · 본문 검증) ·
e2e `admin-smt`(선택 삭제: 취소하면 그대로 · 확인하면 확정한 주문과 파일서버 파일까지 사라짐 / 상세 삭제 → 목록 복귀).
운영 반영은 API · 웹 재배포만(마이그레이션 없음).

## 12. smteyes 화면 항목을 관리자 상세에 그대로 (2026-12-04 ~)

**목표(사용자)** — 고객이 smteyes Order 화면에서 보는 항목을 관리자 SMT 상세(`/app/admin/smt/quotes/:id`)에도 그대로 보인다.
항목이 많아 **카드 하나씩** 진행한다(아래 12.1 순서, PCB 제작부터).

근거 실측(2026-12-04) — 주문 `56c4b6aaddc0`(MULTI_MAIN_REV0, 6층, 견적 18 · 19, **견적서 판 13**, 두 견적은 번호 · 시각 · 서명만 다르고 내용이 같다).
Aside 로 Order 화면 · 상세 펼침 · PCB Spec · PCBA Details · 예상 견적(통합 · BOM 견적서)을 읽고, SmartSMT 제조분석 검토서(PDF 13쪽)와
SmartSMT API 문서(`.tmp/smt-sync/2026-12-01_smartSMT_API_Document.html`)를 대조했다. 원자료 `.tmp/smteyes/`
(`q19.json` 서버 저장본 · `out*.txt` 화면 글 · `report/report-pdfjs.txt` 검토서 · `analyze.mjs` 집계).

### 12.1 진행표 — smteyes 화면 순서

> **2026-12-15 부터 1~8 은 「주요 내용」 네 묶음과 팝업이다(§16)** — 아래 12.3~12.10 의 "카드"는 팝업 본문(`Smt○○Detail.vue`), "머리"는 묶음 표의 줄로 읽는다.
>
> 2026-12-04 화면 정리(12.16) 뒤의 자리 — 1~8 은 왼쪽 주문 내용 카드(머리만 보이고 [상세보기]), 9 는 오른쪽 분석 결과 패널, 10 · 11 · 12 는 머리의 단추 [PCBA Details] · [예상 견적] · [검토서]가 여는 창. 분석 결과 위에 「견적 확정」 패널, 카드 아래에 「견적 확정」 표(12.21).

| # | smteyes 카드 | 화면에 보이는 것 | 견적서 칸 | 관리자 상세 지금 |
|---|---|---|---|---|
| 1 | PCB 제작 | 등급(Advance) · 한 줄 요약 · 금액("담당자 견적") · 제작 사양 20칸 · Inner Copper · "6세트 → 가격 10장" | `user_edits.pcb_spec_inputs` · PCB 블록(`detail.price_basis/price_inputs/width_mm/height_mm/copper_count/size_*`) · `quantities.price_set_qty` | **✅ 12-04 「PCB 제작」 카드**(12.3) |
| 2 | NC | 15줄 74개 — REF · 품번 · 제조사 | `PARTS.detail.lines`(mount=NC) · `input_warnings` | **✅ 12-04 「NC」 카드**(12.5) |
| 3 | 부품 구매 | 종 · 개수 · 금액, 도급/사급/예비품, **승인 대체품**(LF1 · LF3 · T3) | PARTS 블록 · `detail` | **✅ 12-04 「부품 구매」 카드**(12.6). 대체품은 견적서 버전 "14" 부터 온다 — 표로 보인다(12.22). 고객 승인 여부는 오지 않는다 |
| 4 | SMT 조립 | 실장 분류표(분류 · BOM 수량 · 세트 · 총 실장 · 단가 · 금액) · 작업 준비 · 소계 3개 | `quote.lines` · `part_counts` · `subtotals` | **✅ 12-04 「SMT 조립」 카드**(12.7) |
| 5 | 메탈마스크 | TOP/BOTTOM 2개 · 금액 | `metal_mask_supply/sets` · `STN-01` | **✅ 12-04 「메탈마스크」 카드**(12.8) |
| 6 | 수삽 | 12 EA · 총 핀 · 부품별 핀 수 | `POST-01`(부품별 핀은 칸 없음) | **✅ 12-04 「수삽」 카드**(12.9). 부품별 핀 수는 견적서 버전 "14" 부터 온다(12.22) — 그 앞 견적서는 "—" |
| 7 | 추가 작업 · 검사 | 체크 10개(육안 검사만 켜짐) | 요청의 `selected` → 줄 `formula` "선택 안 함" | **✅ 12-04 「추가 작업 · 검사」 카드**(12.10 · 12.19) — 담당자가 smteyes 처럼 체크로 켜고 끈다(12.21) |
| 8 | 기본 제공 작업 | PCB 분할 · 세척 · 완충 및 외부포장 = 조립비 포함 0원 | 칸 없음 | **✅ 12-04 고정 문구 카드**(12.10) |
| 9 | 분석 결과 · 확인 필요 | PCB 담당자 견적 / 부품 확인 41종 · 가격 없음 35종 / SMT 이상 없음 | `blocked_by` · 부품 줄 `match` · `checks` | **✅ 12-04 「분석 결과」 카드**(12.11) — 금액 바로 아래. "부품 확인 41종"은 검색 결과 건수로 |
| 10 | PCBA Details | 제작 5 + 예비 1 · 전체 핀 1,408(핀 수 모름 21줄) · 수삽 67핀 · Lead Time | `quantities`(전체 핀 · Lead Time 칸 없음) | **✅ 12-04 「PCBA Details」 카드**(12.12) — 전체 핀 · Lead Time 은 "견적서에 없음" |
| 11 | 예상 견적 | 통합 · PCB · BOM · 메탈마스크 · SMT 견적서, 수신 · 공급자 · 유효기간 · 결제계좌 | 수신 · 유효기간 등은 칸 없음 | **✅ 12-04 「예상 견적 — 통합 견적서」 카드**(12.13) — 수신 · 공급자 · 결제계좌는 우리 쪽 값(상세 API), 표는 견적서 표 |
| 12 | 검토서(PDF) | 판정 "조건부 주문 가능" · 고객 확인 2건 · Gerber 실측(최소 홀 0.25mm 918개 · 드릴 1,861개) | **칸 없음** | **✅ 12-04 「검토서」 대화상자**(12.15) — 받은 견적서로 만든 관리자 검토서(A4 6쪽, 인쇄 · PDF). 대조는 12.14, 검토서에만 있는 것은 12.4 |

### 12.2 실견적에서 찾은 결함 — 고칠 곳별 (하나씩 처리하며 지운다)

**SmartSMT 계산 · 분류** (SmartSMT 에 요청)

- 릴 연장 125릴 = 실장 줄 전부(수삽 10줄 포함). SMT 줄은 115 → 50,000원 과다. 같은 견적서의 `header.reel_extension_count` 는 0.
- `SMT-P04` 사급 컷테이프가 사급 0종(`parts_supply=TURNKEY`, `customer_line_count=0`)인데 `UNKNOWN_INPUT` — 확인 필요 1건이 거짓.
- 실장 점수 621 에 수삽 12개 포함(SMT 609). 이번엔 샘플 최소작업비에 묻혀 0원이지만 최소작업비를 넘는 주문은 이중 청구.
- 메탈마스크 값이 네 곳에서 다르다 — 견적서 `TURNKEY`·2세트 / 검토서 "제조 대행 2 SET" / 통합 견적서 "고객 제공" / 금액 "안 시킨 공정" 0원.
- `SMT-M01Q`(QFN) · `SMT-M01C`(BGA) 의 `refs` 가 둘 다 `[U2,U8,U1]`(피치 미확인 합집합). U8 풋프린트에 0.4mm 피치가 있는데 "미확인".
- NC 를 "가격 없음"으로 센다 — `uncosted_count` 39 = 가격 없는 실장 35줄 + NC 4줄, 검토서 "40종 금액 미반영"도 NC 를 고객 확인 대상에 넣는다.
  `uncosted_line_count` 36 = 35줄 + PCB 행. 화면의 "가격 없음 35종"과 다르다.
  (12.20 정정 — `uncosted_count` 는 **우리 BOM 견적의 `uncostedCount` 를 그대로 옮긴 값**이다(BOM 1741: 40). SmartSMT 에 요청할 것이 아니다.)
- 부품 35줄(65개, U1 STM32H747 포함)이 가격 없음인데 부품 금액에 "미정" 표시가 없다(SMT 는 "미정 +"). (12.20 — 「확인 필요」 탭에는 "가격 없음 36종"이 나온다. 요청에서 뺐다.)
- PARTS `fx_rate` 1352.62 에 `fx_at` null. `made_at` 이 우리 수신 시각보다 늦다(06:01:42.597 > .458).

**SmartSMT 화면 · 문서 표기**

- 검토서 "공급가(배송비 미포함) 2,123,802원" — 배송 5,000원이 들어 있다. "조립: 수동 검토 금액 제외"인데 뺀 것은 미정 줄(P03 · P04).
- BGA — 검토서 2 · 11쪽 "수동 검토" ↔ 1쪽 "그중 수동 검토 0건" ↔ 견적서 `bga_review` 0.
- 부품 종수 — 검토서 1쪽 125종(실장 기준, 맞음) / 4쪽 140종(NC 포함) / 화면 141종(PCB 행 포함) / 통합 견적서 "총 3,805EA"(어느 합과도 안 맞음).
- 오른쪽 패널 "추가 작업 · 검사 100,500원"은 실제 수삽. 항목 합 ≠ 공급가액(배송 · 간접비 · 이윤 줄 없음).
- PCBA Details 표 — SMT 묶음 합계(1,110,000)를 Placement 한 줄에 넣고 Program / Setup · Stencil · Double Side / Fine Pitch 금액은 빈칸.
  양면 가산 45,000 · 제조자료 검토 40,000 · 실장 프로그램 50,000 · 샘플 최소작업비 56,892 가 어느 줄에도 이름이 없다(Program / Setup 식은 티칭 · 피더 · 릴 연장 셋뿐).
- BOM 견적서가 NC 15줄을 수량 · 금액과 함께 나열, 가격 없는 줄은 1장분 · 있는 줄은 6세트 수량.
- PCB Spec "PCB 예상 견적 0 원"(담당자 견적인데).
- 통합 견적서 · BOM 견적서 머리의 이름 "NM-CTRL-V2" 가 이 주문 것이 아니다 — 견적서 `title` · 검토서는 MULTI_MAIN_REV0. 견적서 어디에도 없는 값(견본 값이 남은 것으로 보임).
- 검토서 견적번호는 **내려받을 때마다 새로 매긴다**(06:00 `Q-261204-055907` · 08:05 `Q-261204-080507` — 내려받은 시각, 내용은 같다) — 받은 견적(054123 · 060142)과 번호로 잇지 못한다.
- 검토서 PCB 수량이 "-장"(3쪽 사양 · 4쪽 "제작 예상 - 원 -장" · 7쪽 "6층, -장") — 사양 수량 10 · `price_set_qty` 10.
- 검토서 BOM "품번 확인 필요 21종"인데 나열은 20묶음 — 40종 = 실장 줄 35 + NC 줄 4(GND1 · GND2 / H1~H6 / FB65 / U4) + 1(나열 안 됨, 검색 제외 TP 줄로 보임).
- 검토서 주문 조건 "검사, 추가 공정: 수삽 및 수동 납땜" — 고른 육안검사(QA-00, smteyes 추가 작업 카드에서 켜짐)가 빠졌다. 반홀 가공만 "no"(원값 그대로, 다른 칸은 No).
- 추가 작업 · 검사 카드의 "* 추가 작업은 요청 사항으로 반영되며, 비용은 별도 견적입니다." — 실제로는 체크를 켜면 단가 × 세트 수가 바로 계산돼 합계에 든다(12.19 실측: 프로그램 입력 +18,000원 → 최종합계 +23,523원).
- 「특수 분할 · 세척」을 켜면 PCB 분할(POST-02) 6,000원이 합계에는 드는데 카드에는 줄도 금액도 없다(카드 금액 140,400원 그대로, 최종합계 +7,841원). 세척(POST-05)은 요율이 없어 `UNKNOWN_RATE` — SMT 합계를 막는데(`unknown_lines`) 카드에는 "확인 필요"뿐.
- 카드 금액에 질소 리플로우 가산(SMT-M03, SMT 묶음)을 넣는다 — SMT 조립 카드와 두 번 센다. 반대로 「지그 제작비」(JIG-01 250,000원)는 X-ray · FCT 아래의 체크인데 카드 금액에 없다.
- (화면 코드에서 읽음 — 재지 못함) 「개별 맞춤 포장」을 켰다 끄면 표준 포장 줄(PACK-01 · PACK-02, 5,000원/EA)이 **켜진다** — 처음 상태(체크 꺼짐 · 포장 줄 꺼짐)로 돌아가지 않는다(`pack.esd` · `pack.outer` = !checked).

**고객 데이터** (고객 확인)

- P2 — BOM(수삽 구획, 140행)은 `TSW-103-07-G-S`, 좌표 파일(CPL)은 `TSW-103-07-G-S_NI`. 두 파일이 다르다 — SmartSMT 는 BOM 을 따라 실장 · 구매 · 수삽으로 센다(처음엔 SmartSMT 판정 결함으로 적었으나 12.20 에서 원본 파일을 보고 정정). 우리 카드의 "BOM 값에 미실장 표기가 있는데 실장 — P2" 알림은 그대로 둔다.
- CON1(MSD-1-A) · CON2(USB4105) — 설명은 표면 실장인데 고객 BOM 이 **수삽 구획**에 넣었다. smteyes 는 관통 다리(2핀씩)만 수삽으로 센다 — SmartSMT 결함이 아니다(12.20).
- 납기 2026-11-27 이 견적일보다 7일 앞(검토서 "희망 수령일" ↔ 견적서 "출고예정일 (-7일)" — 같은 값에 다른 뜻).
- PCB 사양 HASL(lead) · 내층 0.5oz ↔ BOM 의 PCB 행 ENIG · 내층 1 Oz. 0.8mm BGA 2개.
- 최소 홀: 사양 0.3mm ↔ Gerber 실측 0.25mm(918개).
- BOM 안의 모순 — TC1 4.7uF/25V ↔ 설명 100uF/6.3V, C144~147 22uF/10V ↔ 설명 50V, T3 TVS → 제너 승인 대체.

**우리 쪽**

- **품번이 `/` `,` 에서 잘린다 — 우리 BOM 엔진(sp-engine)의 품번 추출**(12.20 에서 귀속 정정 — 처음엔 SmartSMT 결함으로 적었다). SmartSMT 는 BOM 원본을 그대로 `/api/svc` 에 올리고(`bom.xlsx`, 행 번호가 원본과 같다), 우리 BOM 견적 1741 의 `sourceRow` 에서 `valueRaw` "SS26-E3/5BT" → `inputPartNumber` "5BT"(D7), "DF2B5M4CT,L3F" → "SOD-882-2"(T1 외 14 — 설명 칸의 패키지 이름을 품번으로 집었다), "LED/GRN/1608" → "GRN/1608"(LD3~LD7). 같은 꼴의 "LED/BLUE/1608" · "12pF/50V/1005" 는 안 잘린다. 가격 없는 36종 중 3종(한 장 21개). **엔진에서 고칠 것**(미착수).
- SmartSMT 가 같은 내용을 다시 보내면(push) 새 견적으로 쌓인다(가져오기만 내용 중복을 가린다, §10.3).
- 쇼핑몰 기본환경설정의 대표 전화(`de_admin_company_tel`)가 "02-123-4567"(자리표시로 보임) — smteyes 통합 견적서 공급자 연락처도 같은 값이다(처음엔 SmartSMT 쪽 값으로 적었으나 12.13 에서 우리 설정 값임을 확인). 관리자 설정 > 사업자정보에서 고칠 것.

**견적서에 없는 값** — 카드를 만들며 나오는 것을 12.4 에 모은다.

### 12.3 PCB 제작 — 「PCB 제작」 카드 (2026-12-04 구현)

**결정(사용자, 권장안)** — ① 칸 이름 · 순서는 smteyes 카드 20칸 그대로(우리 거버 사전 세트가 아니라) ② 견적서 표 위에 "주문 내용" 카드 자리를 새로 두고
PCB 를 첫 카드로 ③ 사양 층수 ↔ 거버에서 잰 구리층이 다르면 경고(BOM 의 PCB 행 대조는 나중) ④ 거버 실측(최소 홀 · 드릴)은 보류 — 12.4 로.

| | |
|---|---|
| 읽기 | `apps/web/src/next/components/smt/smt-pcb.ts` `readSmtPcb(envelope)` — 사양은 `pcb_spec_inputs`, 없으면 `price_inputs`, 거기 없는 칸은 `header.pcb_spec`(→ §27.2, 계약 `readSmartsmtPcbSpec`). PCB 블록도 사양도 없으면 null(카드 없음). 담당자가 고친 칸은 「고침」(→ §27.3) |
| 카드 | `SmtPcbCard.vue` — 머리: 등급 · 장 수 · 요약 · 금액(없으면 `KIND_NOT_PRICED` 는 "담당자 견적", 그 밖은 "미정") / 띠: 경고 / 본문: 근거(장당 × 장 수 또는 사유) · "조립 N세트 (제작 + 예비) → PCB 가격 N장" · 제작 사양 2열 · 거버에서 잰 값(금액이 나온 견적만) · 가격 근거 · 사양 출처 · 제조 파일. 시키지 않은 주문은 머리 한 줄("이 주문에서 시키지 않음") |
| 견적서 표 | PCB 줄 = "PCB 제작" · 적용 "6층 · FR-4 · 1.6mm · …" · 수량 N장(블록이 센 수, 없으면 `price_set_qty`). smteyes 통합 견적서의 "1세트"는 따르지 않았다 |
| 계약 | 사유 `KIND_NOT_PRICED`("자동 가격 없는 종류 — 담당자 견적", 합계에 안 든다) · 요청 상태 `NOT_PRICED`("가격 안 냄") · `SMARTSMT_PCB_PRICE_BASIS_LABELS`(USER_SPEC · DEFAULT_SPEC) — **우리가 붙인 이름**, 표시 전용(계산과 무관) |
| 뺀 것 | 주문 정보의 "PCB 사양 (고객 입력)"(거버 원키 가나다순) — 카드로 옮겼고 원값은 원문(JSON)에 있다 |
| 시험 | e2e `admin-smt`(판 9 견본에 거버 키 사양 + 측정 구리층 6 ↔ 사양 4층: 이름 · 표시값 · 경고 · 원키가 표에 안 나옴 · 견적서 PCB 줄) · `smt-order-data` · API smartsmt 181. 실견적 4모양은 `.tmp/smt-tools/shot-pcb-real.cjs`(상세 응답의 envelope 만 바꿔 끼움, DB 무접촉)로 확인 — 판 13 Advance · 판 9 1층(경고) · 판 11 사양 없음 · 시키지 않음 |

표시 규칙(바꿀 때 주의):

- 값은 받은 글자 그대로 — smteyes 가 바꿔 보이는 것만 우리 `pcb-spec.ts` 값 사전으로(`solderMask` green → 녹색, `halfHole` no → No 등, 키는 거버 `SPEC_KEY_MAP` 대로).
  `traceSpace`(mm) 는 mil 로 딱 떨어지면 "6/6 mil", 아니면 mm. 두께 · 최소홀 · 동박은 숫자면 단위를 붙인다. `differentDesign`(파일갯수)은 사전을 쓰지 않는다(1 → Yes 둔갑).
- 20칸 밖의 칸도 버리지 않는다 — 원래 키 이름으로 뒤에 붙인다. `currentKind` · `currentOrderType` 은 머리에만.
- 경고 셋 — 사양 층수 ↔ 거버에서 잰 구리층 / 가격을 물은 값(`price_inputs`) ↔ 고객 사양(둘 다 있는 칸) / 사양 수량 ↔ PCB 가격 수량.

#### 실측 메모

- **사양 칸은 거버 앱의 상태 키다** — `kindpcb` · `edgerail` · `goldfingers` · `traceSpace`(mm 숫자) · `maxWidth/maxHeight` · `currentKind`(Standard/Advance) ·
  `currentOrderType`(sample/mass). 우리 `apps/web/src/lib/pcb-spec.ts`(거버 정본에서 자동 생성) 는 프로젝트 저장 키(`kindPcb` · `edgeRail` · `goldFingers` ·
  `minTraceSpacing` · `width/length`)를 쓴다 — 거버 `toProjectPayload.ts` 의 `SPEC_KEY_MAP` 과 같은 이름 바꾸기로 값 사전(green → 녹색, no → No)은 그대로 쓸 수 있다.
  `traceSpace` 0.1524(mm) → "6/6 mil", `finishedCopperAdvance` = Inner Copper(내층 동박).
- **smteyes 카드의 칸 이름 · 순서는 거버 세트와 다르다** — Advance 인데도 고정 20칸(2열, 행 순서: 크기 · PCB층수 / PCB두께 · PCB재료 / 배열 · 패턴폭/간격 /
  최소홀크기 · PCB색상 / 실크색상 · 표면마감 / VIA가공 · 동박두께 / PCB선택 · 골드핑거 / 파일갯수 · E-Test / 반홀가공 · 자삽바 / 컷팅 · 수량).
  거버 `sampleAdvanceFR4` 는 "최소트랙간격" · 임피던스 · 내부동박두께가 있고 반홀가공이 없다. 카드에 없는 Inner Copper 는 PCB Spec 대화상자에만 나온다.
- `pcb_spec_inputs`(머리)와 PCB 블록 `price_inputs`(거버에 보낸 값)는 거의 같다 — 크기는 `price_inputs` 에 없다(API 문서: "사용자 수정 시만").
- 견적서마다 모양이 다르다(`.tmp/smt/real/`): 금액 있음(판 9 · 11, `width_mm` · `height_mm` · `copper_count` · `size_unconfirmed`) /
  `KIND_NOT_PRICED`(판 13, Advance — 금액 · 측정값 없음) / `NOT_ORDERED`(PCB 안 시킴). `pcb_spec_inputs` 가 없는 견적도 있다(판 11 의 8f02810503a5).
- ⚠ 주문 `a49af3b5fa9f`(판 9)는 같은 보드(175.997 × 94.996, 구리 6층 측정)를 `layers: 1`, Standard 로 61,000원에 값을 냈다 — 사양 층수와 측정 구리층이 다르면 알려야 한다.

### 12.4 SmartSMT 에 전달할 것 — 모아 둠 (카드를 다 맞춘 뒤 한 번에 전달)

12.2 의 "SmartSMT 계산 · 분류" · "화면 · 문서 표기"에 더해, 카드를 만들며 **견적서에 없어서 관리자 화면에 못 보인 값**을 여기 모은다.

> **전달 문서는 둘이다**(2026-12-04, 12.20) — 꼭 필요한 **6건**만 싣는다. **기준(사용자): 받은 견적서(API)가 잘못된 것만 요청한다 — smteyes 화면 표시만 틀린 것은 넘어간다.** 아래 표와 12.2 의 나머지는 **보내지 않고 우리 기록으로만 둔다**(판 0.1 은 63건이라 사용자가 "너무 복잡하다"고 물렸다 — 보낸 적 없음).
> ① 요청 `docs/SMARTSMT_SCREEN_REQUEST.html` **판 0.7** — 견적서에 새로 실어 달라는 값 둘: 1 수삽 부품별 핀 수 · 2 대체품의 고객 승인 여부. "고쳐 달라"는 것은 없다(견적서에서 틀렸다고 단정할 값이 없었다).
> ② 물음 `docs/SMARTSMT_SCREEN_QUESTIONS.html` **판 0.3** — Q1(릴 연장 · 실장 점수에 수삽 줄 — 의도한 계산인지) · Q2(메탈마스크 안 시킨 주문) · Q3(견적 요청 뒤 BOM 견적) · Q4(P03/P04 늘 미정 — 누가 넣는 값인지). 수삽 건은 사용자 판단으로 "고쳐 달라"가 아니라 **먼저 묻는다**.
> 본문은 `.tmp/smt-tools/screen-request-body.html`(옛 판은 `-01` ~ `-06`) · `screen-questions-body.html`(옛 판은 `-01` · `-02`), 만들기 `node .tmp/smt-tools/build-screen-request.cjs <리포 루트>`(둘 다 만든다 — 모양은 인증 요청서의 style).

| 카드 | 견적서에 없는 값 · 요청 | 왜 |
|---|---|---|
| PCB | 거버 실측 — 최소 홀 지름 · 지름별 개수 · 드릴 총수(검토서 "0.25mm 918개 · 1,861개"), 외곽 | 사양 0.3mm 인데 0.25mm 가 있다 — PCB 단가 · 공법이 바뀐다. 검토서에만 있다 |
| PCB | 값을 안 낸 견적(`KIND_NOT_PRICED`)에도 거버에서 잰 크기 · 구리층(`width_mm` · `height_mm` · `copper_count`) | 지금은 금액이 나온 견적에만 온다 — 사양 층수 ↔ 구리층 대조를 Advance 에서 못 한다 |
| PCB | 제작기간 · 도착 예정(`/api/gerber/board` 의 `build_time` · `eta`) | smteyes PCB Spec 의 Build Time · PCBA Details 의 Lead Time 이 "—" |
| PCB | 검토서의 PCB 판정 · 고객 확인 항목("PCB 외곽 및 0.25mm 홀 공법 확인") | 검토서(PDF)에만 있다 — 견적서 `blockers` 는 [] |
| 검토서 | **검토서 PDF 를 견적서 전송 때 파일 파트(예: `report`)로 함께** 보내 줄 것 | 지금은 smteyes 에서 내려받을 때마다 새 견적번호로 만들어져 받은 견적과 잇지 못한다. 우리는 동봉 파일로 저장 · 내려받기가 이미 된다(파트 이름 규칙만 맞으면 받는다) |
| 검토서 | **검토서 그림 8장을 파일 파트로** — 파트 이름 `report_gerber_top` · `report_gerber_bottom` · `report_board_top` · `report_board_bottom` · `report_nc_top` · `report_nc_bottom` · `report_tht_top` · `report_tht_bottom`(PNG · JPG) | 이 이름으로 오면 관리자 검토서가 그 자리에 자동으로 보인다(계약 `SMARTSMT_REPORT_IMAGE_PARTS`, 12.15). 지금은 smteyes 검토서(PDF)에만 있다. ⚠ 파일 파트는 견적 하나에 12개까지 — 원본 3~4개 + 그림 8장이면 꽉 찬다. 검토서 PDF(`report`)까지 받으려면 우리 쪽 한도(`SMARTSMT_MAX_FILE_PARTS`)를 올린다 |
| 검토서 | 판정("조건부 주문 가능") · 고객 확인 항목(글 2건) · 요약 숫자(실장점 · 부품 종수 · 고객 확인 · 그중 수동 검토) | 견적서에는 `quote_status` REVIEW_REQUIRED 뿐 — 판정과 확인 항목을 칸으로 |
| 검토서 | 부품 줄의 선정 방식 5분류(사양 선정 67 · 품번 일치 29 · 선정 부품 확인 4 · 품번 확인 필요 21 · 가격 없음 19)와 선정 부품 확인 사유(CON1 부품 종류 · CON2 실장 방식 · T3 · T4 부품 종류) | 부품 줄 `match` 로는 못 가른다 — REVIEW 가 다섯 분류에 다 걸친다(사양 선정 4 · 품번 일치 1 · 선정 부품 확인 3 · 품번 확인 필요 10 · 가격 없음 19). 관리자 「분석 결과」의 "검토 필요 33종"은 그래서 검토서 수와 다르다 |
| 검토서 | 실장 면별 점수(Top 373 · Bottom 248) · NC 면별(57 · 17) · REF 마다의 면 | `people_mark_keys` 는 [REF, 풋프린트, 값] — 면이 없다 |
| 검토서 | Any Vendor 지정 1종이 어느 부품인지 | 검토서에도 REF 가 없다 |
| 검토서 | Gerber 분석 — 파일 27개 · Drill 1 · 동박층 이름(GTL · G1~G4 · GBL) · 지름별 드릴 수 · 관통/비관통(1,861 / 0) | 위 PCB "거버 실측" 줄과 함께 |
| PCB | 사유 `KIND_NOT_PRICED` · 요청 상태 `NOT_PRICED` · `price_basis` 값 목록의 정의 | API 문서에 없다 — 우리가 붙인 이름으로 보이는 중 |
| PCB | smteyes 카드 요약 "10pcs FR-4 · 1.6mm · HASL(lead) · 1oz · No · No" 의 뒤 두 칸이 무엇인지 | 우리 카드는 "6층 · FR-4 · 1.6mm · HASL(lead) · 1oz" 로 보인다 |
| PCB | 통합 견적서 PCB 줄 "1세트"(실제 10장) · PCB Spec "PCB 예상 견적 0 원"(담당자 견적) | 표기 오류 |
| 부품 | 승인 대체품(LF1 · LF3 · T3) — 원래 품번 · 고객 승인 여부 | 부품 줄에는 `match: REVIEW` 뿐 |
| 부품 | 「확인 필요」 탭의 "부품 확인 41종"이 무엇을 센 것인지 | 부품 줄로 세면 검토 필요 33 + 못 찾음 9 = 42 — 맞출 수 없어 관리자 카드는 검색 결과 건수를 그대로 보인다 |
| 부품 | 부품 금액에 "미정 · 가격 없음 N종" 표시(고객 화면) | smteyes 는 680,728원만 — 35줄(65개, U1 STM32H747 포함)이 빠진 금액이다(12.2) |
| 부품 | 판 11 의 `match: EXCLUDED` 인 SMT 줄(8f02810503a5 의 C1 · U3 등 16줄, 수량 있음 · 금액 없음)은 누가 사는가 | NC 도 사급도 아닌데 부품비에 없다 |
| 부품 | `fx_at`(환율 기준 시각) | 판 13 실견적은 null |
| 부품 | **부품 줄마다 BOM 견적의 행 번호**(사내 BOM API 의 `items[].id`)를 실어 줄 것 | 지금은 블록의 `quote_ref`(BOM 견적 번호)만 온다 — 줄 ↔ 행을 순서 · REF 로 맞춘다(12.17). 행 번호가 오면 BOM 견적이 바뀐 뒤에도 줄을 이을 수 있다 |
| 부품 | 견적서를 보낸 뒤에도 smteyes 가 그 BOM 견적(`/api/svc/bom/quotes/:id`)을 고치는지 — 판매처 선택 · Any Vendor · 수량 · BOM 다시 올리기(번호가 바뀐다) | 관리자가 같은 BOM 견적에서 품목 확인 · 부품 변경을 하려면(12.17 의 다음 단계) 어느 한쪽이 잠겨야 한다 |
| 부품 | BOM 견적이 바뀐 뒤(관리자가 가격 없는 줄의 부품을 고른 뒤) 견적서를 다시 계산해 보내는 길 | 받은 견적서의 부품 금액은 견적 시점의 값이다 — 지금은 smteyes 화면에서 사람이 다시 요청해야 바뀐다 |
| SMT | 릴 연장 릴 수를 세는 규칙 — NC 가 아니고 REF 가 있는 부품 줄 전부(수삽 · 검색 제외 줄까지: 판 13 은 125 = 구매 125, 판 11 은 45 = 구매 29 + 검색 제외 16). 머리의 `reel_extension_count` 는 0 | 수삽 줄은 릴이 없다 — 이 주문 50,000원 과다(12.2). 관리자 카드가 경고한다 |
| SMT | 실장 점수(`part_counts.total`)에 수삽 부품이 들어간다(판 13 621 = SMT 609 + 수삽 12, 판 11 45 = SMT 35 + 수삽 10) | 최소작업비를 넘는 주문은 수삽비와 겹친다. 관리자 카드가 경고한다 |
| SMT | smteyes "그 밖의 비용 소계"가 미정 줄(사급 컷테이프)을 세지 않는다(합계는 "확인 필요 2건"인데 소계는 1건뿐) · 그 밖의 비용 줄은 "견적 미리보기 확인" | 관리자 카드는 미정을 세고 줄도 보인다 |
| SMT | 분류 표에서 IC = 일반 IC + QFN 으로 합친다 — LGA 는 어디로 가는지 | 실견적에 LGA 가 없어 확인 못 함(관리자 카드는 IC 에 넣었다) |
| 메탈마스크 | 메탈마스크를 시키지 않은 주문(주문 공정에 `stencil` 없음)도 `metal_mask_supply` 가 `TURNKEY` 로 온다 — 실견적 5건 모두. smteyes 통합 견적서는 같은 주문을 "고객 제공"으로 보인다 | 조달 값이 "안 시킴 / 고객 제공"을 뜻하지 못한다 — `CUSTOMER` 또는 null 로 보내 달라고 할 것 |
| 메탈마스크 | 스텐실 면 · 두께(검토서 3쪽 "스텐실 면 - 기본값 · 스텐실 두께 - 기본값") | 견적서에 칸이 없다 |
| 수삽 | 부품별 핀 수 · 전체 핀 수 · 핀 수 모름 줄 | `POST-01` 한 줄뿐 — `refs` · `breakdown` 이 빈 배열. 관리자 카드의 핀 수 칸은 "—"(smteyes: CON1 2 · CN3 6 · P4 20 …) |
| 수삽 | 설명이 표면 실장인데 수삽으로 잡힌 부품 — CON1 MSD-1-A("표면 실장 직각") | 핀 2개로 수삽비가 붙는다. 관리자 카드가 경고한다 |
| 수삽 | 머리 "12 EA"(한 장) · "총 Pin 수 402개"(6세트) — 단위가 섞였다 | 관리자 카드는 본문에 "장당 67핀 × 6세트 = 402핀"으로 나눠 적는다 |
| 추가 작업 | 고객이 고른 목록(견적 요청 본문의 `selected` — `{"qa.visual": true, "post.wash": false …}` 14칸)을 견적서에 실어 줄 것 | 지금은 줄의 식("선택 안 함")으로 가린다 — 요율이 없는 세척(POST-05, 식이 늘 "필요 여부 · 적용 공정 확인 후 산정")은 골랐는지 알 수 없다 |
| 추가 작업 | ~~smteyes 체크 10개와 견적 줄의 짝~~ → 12.19 에서 재서 맞췄다(X-ray · FCT 는 둘 중 하나 · 개별 맞춤 포장은 `packing_mode=CUSTOM` · 지그 제작비 = JIG-01). 남은 물음: 육안 검사 옆 "확인 필요"의 뜻 · 표준 포장 줄(PACK-01 · 02)은 언제 켜지는가 | 화면에 표준 포장을 고르는 체크가 없다 |
| 추가 작업 | **우리 서버가 주문의 추가 작업 선택을 바꾸는 API**(우리 토큰 — `selected` · 포장 방식 · 리플로우 · 지그 수량을 지정하고 다시 계산 · 다시 보내기) | 관리자가 추가 작업을 켜고 끄려면 지금은 우리 확정 금액으로만 반영할 수 있다(12.19) — smteyes 화면의 체크와 어긋난다 |
| 추가 작업 | 세척(`post.wash`) 요율 — 없어서 고르면 SMT 합계가 미정이 된다 | 켠 견적서: 금액 null · `UNKNOWN_RATE` · "요율 미정 (post.wash)" |
| 기본 제공 | "PCB 분할 · 세척 · 완충 및 외부포장 — 조립비에 포함"과 선택 줄 PCB 분할(1,000원/EA) · 세척 · 완충 및 외부포장(3,000원/EA)의 관계 | 같은 이름이 기본 제공 0원이면서 고르면 따로 값이 붙는다 |
| 분석 결과 | 「확인 필요(3개)」의 3 이 무엇을 센 것인지 | SMT 확인이 "오류 없음. 정상"인데도 3 — 묶음 수인지 확인할 것 수인지 모른다. 관리자 카드는 확인할 것이 있는 묶음 수 · 건수("확인 필요 3곳 · 5건")를 보인다 |
| 분석 결과 | 문서 확인 목록(`checks` 25칸)을 smteyes 가 PCB · BOM · SMT 확인 중 어디에 보이는지, 알림 칸(`placeholder_refs` · `cpl_panel_copies` · `bom_dnp_marked` · `nested_*`)도 "확인 필요"로 세는지 | 실견적(판 13)은 전부 비어 있어 확인 못 함 — 관리자 카드는 거버 · 압축 칸 = PCB, BOM 칸 = BOM, 나머지 = SMT 로 나눴다(우리 판단) |
| 분석 결과 | SMT 확인이 금액 없는 SMT 줄(피더 작업비 · 사급 컷테이프 — 같은 화면 SMT 조립 카드의 "확인 필요 2건")을 세지 않는다 | 왼쪽은 "확인 필요 2건", 오른쪽은 "오류 없음. 정상". 관리자 카드는 SMT 확인에 넣는다. 견적 확정에서 금액을 넣은 줄은 경고에서 빼고 "담당자가 금액 입력 N건"(알림)으로 보인다 — 확정 표의 상태 칸도 SmartSMT 상태 대신 "담당자 입력"(SmartSMT 금액이 있던 줄은 "고침"), SmartSMT 상태는 툴팁 (12-05) |
| 분석 결과 | `handoff`(CPL 없는 주문) · `small_chip`(소형 칩 검사 권장)이 smteyes 오른쪽 패널에 어떻게 보이는지 | API 문서에만 있고 실견적에는 없었다(handoff 없음 · 권장 false). 관리자 카드는 SMT 확인에 보인다 |
| NC | (없음 — smteyes NC 카드의 내용은 견적서로 다 맞춘다) 결함만: P2 의 `_NI` 미인식 · NC 를 "가격 없음"에 셈(12.2) | — |
| PCBA | PCBA Details 의 전체 핀 수(1,408핀 · 1장) · 핀 수 모름(21줄 · 22개) | 견적서에 없다 — 관리자 카드는 "견적서에 없음" |
| PCBA | PCBA 표의 줄(Placement · Program / Setup · Stencil · Double Side / Fine Pitch · 검사비 · 그 밖 후공정)이 어느 견적 줄 코드인지 · 미세피치 단가가 Placement 인지 Fine Pitch 인지 | smteyes 는 SMT 합계를 Placement 에 넣고 나머지를 비운다(12.2). 관리자 카드는 코드로 나눴다(우리 판단, 12.12) |
| 예상 견적 | 유효기간(smteyes 는 견적일 + 1개월 — 2026-12-04 → 2027-01-04) | 견적서에 칸이 없다 — 관리자 카드는 "견적서에 없음" |
| 예상 견적 | `due_date`(API 문서 "사용자 희망 납품일")를 smteyes 는 「출고예정일 (-7일)」 · 「납기 : -7일」, 검토서는 「희망 수령일」로 보인다 | 같은 값에 뜻이 셋 — 관리자 카드는 API 문서대로 "희망 납품일"(견적일보다 앞이면 경고) |
| 예상 견적 | 통합 견적서의 수신 · 공급자를 어디서 읽는지(수신 = 로그인 인계 토큰의 회사명 · 연락처 · 이메일로 보임, 공급자 = ?) · 수신의 "부서" 칸 출처 | 견적서에 없다 — 관리자 카드는 수신 = 지금 회원 정보(로그인 인계와 같은 규칙), 공급자 = 쇼핑몰 기본환경설정으로 채운다. 로그인 뒤 회원 정보가 바뀌면 둘이 다를 수 있다 |
| 그 밖 | Lead Time · 검토서 판정 · 검토서 견적번호와 받은 견적번호의 연결 | 견적서(화면)에만 있다 |

### 12.5 NC — 「NC」 카드 (2026-12-04 구현)

smteyes NC 카드: 머리 "C12, C128, C41 외 71개(구매 · 실장비 제외)", 펼치면 `PARTS (NC · NOT MOUNTED)` 표 — REF(앞 셋 + "외 N개") · 품번 + 제조사. 금액 없음.

| | |
|---|---|
| 읽기 | `smt-nc.ts` `readSmtNc(envelope)` — PARTS `detail.lines` 의 `mount=NC`(판 11~). 줄이 없는 판 9 는 `input_warnings` 의 `PART_NC_NOT_BOUGHT` 묶음(REF 만, 품번 모름). NC 가 없으면 카드 없음 |
| 제조사 | `spec` 의 `' / '` 앞(smteyes 와 같은 규칙 — `'Walsin Technology Corporation / 0.1 µF …'`). 없으면 비움(HOLE_3.2PI · U4 처럼) |
| 카드 | `SmtNcCard.vue` — 머리 smteyes 그대로 + "N줄 · N개", 표 REF(마우스 올리면 전부) · 품번 · 제조사 |
| smteyes 보다 더 | ① 부품비에서 뺀 금액 — `PART_NC_PRICED_BY_SUPPLIER.items[].was_krw` 를 REF 묶음으로 줄에 붙이고(반올림), 합 · "부품비 690,191원 → 680,728원"(`detail.items_total_krw` → 블록 금액) ② **미실장 표기인데 실장으로 잡힌 부품** — `people_mark_keys` 값 끝이 `_ni`·`_nc`·`_dnp`·`_dni`·`_nm` 인데 NC 가 아닌 REF(이 주문의 P2 `tsw-103-07-g-s_ni` → 수삽 · 구매로 잡힘) |
| 시험 | e2e `admin-smt`(판 9 견본의 R9 묶음을 4개 + 제조사로, NC 경고 두 묶음 · `people_mark_keys` J1 `_ni`) · 실견적 판 13 · 판 11(NC 28줄) · 판 9(경고 묶음) 을 `shot-pcb-real.cjs`(`CARDS=nc`)로 확인 |

- 판 9 의 NC 뺀 금액은 판 13 과 다르다(같은 보드 8,039원 ↔ 9,463원) — 공급처 시세가 바뀐 것. 금액은 견적서 값 그대로 보인다.

### 12.6 부품 구매 — 「부품 구매」 카드 (2026-12-04 구현)

smteyes 부품 구매 카드: 머리 "141종 · 695개 부품 가격도급 (샘플피씨비 구매) - C1, C2 외 140종" · 680,728원, 펼치면 "부품 조달 방식 및 예비품" —
승인 대체품(LF1, LF3, T3 · 2종 고객 승인) + 표(도급 141종 · 695개 680,728원 / 사급 없음 · 구매비 제외 · 조립비 적용 / 예비품 · 품목별 산출 후 반영 · 현재 합계 미포함).

| | |
|---|---|
| 읽기 | `smt-parts.ts` `readSmtPartsCard(envelope)` — PARTS 블록 · `detail`. 머리 숫자 = `turnkey_line_count`(없으면 줄 수) · 줄의 REF 합(없으면 `people_mark_keys` 수) — smteyes 와 같다. 판 9(줄 없음)는 `uncosted_*` 집계만 |
| 카드 | `SmtPartsCard.vue` — 머리 · 금액 · 조달 방식 표(smteyes 문구 그대로). 사지 않는 주문(`included=false`)은 머리 한 줄("이 주문에서 사지 않음 — 사유") |
| smteyes 보다 더 | ① **가격 없는 줄** — "35종(65개)은 부품 금액에 들어 있지 않습니다 — 품번 몇 개" 띠 + 금액 옆 "가격 없음 35종 별도" ② 머리 숫자의 내역 "141종 · 695개 = 구매 125종 · 621개 + NC 15종 · 74개 + 검색 제외 1줄" ③ 부품 검색 건수(찾음 · 검토 필요 · 못 찾음 · 재고 없음, 실장 줄만) ④ 금액 근거(PartsEyes 견적 번호 · 세트 × 세트당 · 부품값 합 − NC · 배송 · 관리비 · 환율과 기준 시각 · 금액 성격 · 사유 · 부품 형태) |
| 부품 줄로 | 띠의 [부품 줄에서 단가 넣기] → 견적서 표의 「부품 줄」을 펴고 그 자리로 옮긴다(`SmtQuoteSheet` 의 `openPartsSignal` — 숫자가 바뀔 때마다. 컴포넌트 인스턴스 타입을 쓰지 않으려고 신호 숫자로) |
| 승인 대체품 | 견적서에 칸이 없다 — 카드에 "보이지 않습니다"라고 적고 12.4 에 올렸다 |
| 시험 | e2e `admin-smt`(판 9 견본: 머리 "5종 · 8개 — R1 외 4종" · 가격 없음 J1 · 내역 · 검색 건수 · 세트당 · [부품 줄에서 단가 넣기]가 부품 줄을 편다) · 실견적 판 13 · 판 11 · 판 9 · 사지 않음을 `shot-pcb-real.cjs`(`CARDS=parts-card`)로 확인 |

- BOM 견적 연결(12.17 · 12.18) — 카드의 「BOM 견적 (PartsEyes)」가 그 견적으로 가는 링크이고, 가격 없는 줄마다 BOM 쪽의 검토 상태 · 후보 수 · [후보·근거]가 붙는다. 「BOM 품목 확인」 줄의 [품목 확인 열기]가 화면 아래에 BOM 상세와 같은 품목 표를 편다.
- "검색 제외" — 부품 줄의 `match=EXCLUDED` 인 실장 줄(판 13 은 PCB 행 하나, 판 11 의 8f02810503a5 는 SMT 부품 16줄). 사지 않는 줄로 센다.

### 12.7 SMT 조립 — 「SMT 조립」 카드 (2026-12-04 구현)

smteyes SMT 조립 카드: 머리 "부품별 실장 비용 + 작업 준비 비용(수량에 따라 자동 계산)" · 1,110,000원, 펼치면 "SMT 산출 상세내역" —
부품 실장 비용 표(칩자재 일반 587 · 6 · 3,522점 · 58원 · 204,276원 / 이형자재 / IC 12 · 72 · — · 20,376원 / BGA(일반) / BGA(Fine 피치) 0),
작업 준비 비용 표(티칭 및 초도품 확인 · 피더 작업비 "확인 필요" · 릴 연장 작업), 소계 넷(부품 실장 243,108 / 작업 준비 "확인 필요 1건 + 675,000" /
그 밖의 비용 191,892 "(비용 상세는 견적 미리보기 확인)" / SMT 조립 합계 "확인 필요 2건 + 1,110,000").

| | |
|---|---|
| 읽기 | `smt-assembly.ts` `readSmtAssembly(envelope)` — `quote.subtotals` 의 label `SMT` 묶음 코드(없으면 `SMT-` · `JIG-` 줄). 실견적 판 13 의 숫자가 smteyes 와 원 단위까지 같다 |
| 분류 표 | 칩자재 일반 `SMT-M01A` · 소형 칩 `M01S` · 이형자재 `M01E` · IC `M01B`+`M01Q`+`M01QF`+`M01L`+`M01LF` · BGA(일반) `M01C` · BGA(Fine 피치) `M01F` · BGA(마이크로) `M01U` · BGA 수동 검토 `M01R` · 타입 미확인 `M01X`. smteyes 가 0 이어도 보이는 다섯(칩 · 이형 · IC · BGA 일반 · Fine)은 늘, 나머지는 수량이 있을 때만. 총 실장 = BOM 수 × 세트(`quote.quantity`), 단위는 줄의 `count_unit`(섞이면 비움), 단가는 수량이 있는 줄이 하나거나 같을 때만(아니면 "—") |
| 작업 준비 | `SMT-P05` · `SMT-P03` · `SMT-P06` — smteyes 의 세 줄. 나머지 SMT 줄은 "그 밖의 비용"(0원 줄은 뺀다) |
| smteyes 보다 더 | ① 그 밖의 비용의 줄(제조자료 검토 · 실장 프로그램 · 사급 컷테이프 · 샘플 최소작업비 · 양면) ② 합친 줄의 내역(IC = 일반 IC 9점 · QFN 3개) ③ 그 밖의 비용 소계가 미정 줄도 센다 ④ 피치를 모르는 줄과 REF ⑤ 어긋남 셋 — 릴 연장이 부품 줄 수와 같고 수삽 줄이 들었을 때 · 실장 점수에 수삽 부품 · 사급이 없는데(`parts_supply=TURNKEY` · 사급 0줄) 사급 컷테이프 미정("0원으로 넣으면 됩니다") ⑥ 양면 · 장당 점수 · 세트 |
| 시험 | e2e `admin-smt` 새 시험(견본 `smtLines` 옵션 — 판 13 모양 SMT 줄을 부품 줄과 맞춘 것: 분류 표 · 작업 준비 · 그 밖 · 소계 넷 · 어긋남 셋 · 피치) · 실견적 판 13 · 판 9 를 `shot-pcb-real.cjs`(`CARDS=assembly`)로 확인 |

### 12.8 메탈마스크 — 「메탈마스크」 카드 (2026-12-04 구현)

smteyes 메탈마스크 카드: 머리 "TOP/BOTTOM 2개 미적용 (안 시킨 공정)" · 0원, 펼치면 "재료비" 표 한 줄(메탈마스크 제작 · TOP/BOTTOM · — · — · 0원).

| | |
|---|---|
| 읽기 | `smt-stencil.ts` `readSmtStencil(envelope)` — 머리의 `metal_mask_supply` · `metal_mask_sets` · `assembly_sides` · `processes` · 요율 `stencil.fixed`, 견적 줄 `STN-*` |
| 시켰는가 | `processes` 에 `stencil` 이 있거나 `processes` 가 null(전부). 실견적 5건 모두 `stencil` 이 없으면 `STN-01` 이 "미적용 (안 시킨 공정)" 0원 — 조달은 그래도 `TURNKEY` |
| 카드 | `SmtStencilCard.vue` — 머리 "TOP/BOTTOM(양면) · TOP(단면) N개 · 줄의 식" · 금액, 재료비 표(수량이 없으면 수량 · 단가 "—", smteyes 와 같다) |
| smteyes 보다 더 | ① 주문 공정에 있는지 · 조달 · SET 수 · 실장 면 · 요율 ② 경고 — SMT 를 시켰는데 메탈마스크를 안 시킴("고객이 직접 주는지 확인 · 시킨다면 2 SET × 요율 = 금액 · 조달 값은 TURNKEY 로 와 있음"), 양면인데 1 SET |
| 시험 | e2e `admin-smt` — 판 9 견본(시킴, 양면 1 SET 경고 · 재료비 줄) · `smtLines` 견본(안 시킴 경고 · 240,000원 · "— — 0원"). 실견적 판 13 · 판 11(시킴 2 SET 240,000원) · 판 9 를 `shot-pcb-real.cjs`(`CARDS=stencil`)로 확인 |

### 12.9 수삽 — 「수삽」 카드 (2026-12-04 구현)

smteyes 수삽 카드: 머리 "12 EA · CON1, CON2 외 8종 · 총 Pin 수 402개" · 100,500원, 펼치면 "수삽 부품" 표(REF · 부품 · 핀 수 — CON1 MSD-1-A 2 …).

| | |
|---|---|
| 읽기 | `smt-handsolder.ts` `readSmtHandSolder(envelope)` — 부품은 PARTS 부품 줄의 `mount=THT`(판 11~), 금액 · 장당 핀 · 단가 · 식은 견적 줄 `POST-01`, 사람이 넣은 핀 수는 머리의 `hand_solder_pins`(null = 라이브러리 추정) |
| 카드 | `SmtHandSolderCard.vue` — 머리 smteyes 그대로("N EA" = 한 장의 수삽 부품 수, "앞 두 줄 REF 외 N종", "총 Pin 수" = 장당 핀 × 세트), 본문 "장당 67핀 × 6세트 = 402핀 (라이브러리 추정) · 250원/핀", 수삽 부품 표(핀 수 "—" + 안내). 판 9 처럼 부품 줄이 없으면 합만 |
| smteyes 보다 더 | 설명(spec)에 '표면 실장' · Surface Mount · SMD 가 있고 스루홀 · Through Hole · THT · DIP 가 없는데 수삽으로 잡힌 부품 경고(실견적 CON1 MSD-1-A — CON2 USB4105 는 "표면 장착 · 스루홀" 혼합이라 뺀다) |
| 시험 | e2e `admin-smt` `smtLines` 견본(POST-01 16핀 × 250원 × 5세트, J1 설명 "… 표면 실장": 머리 · 장당 핀 · "—" · 경고) · 실견적 판 13 · 판 11 · 판 9 를 `shot-pcb-real.cjs`(`CARDS=handsolder`)로 확인 — 판 13 머리가 smteyes 와 같다 |

### 12.10 추가 작업 · 검사 / 기본 제공 작업 — 카드 둘 (2026-12-04 구현)

smteyes 추가 작업 · 검사 카드: 머리 "육안 검사" · 0원, 펼치면 "작업 선택 및 상세내역" — 체크 10개(육안 검사 ✓ / 프로그램 입력 · X-ray · FCT · AOI(양산 시) · SPI(양산 시) ·
케이스 조립·배선 연결 · 코팅·마스킹 · 특수 분할·세척 · 개별 맞춤 포장 · 질소 리플로우) + "* 추가 작업은 요청 사항으로 반영되며, 비용은 별도 견적입니다.".
기본 제공 작업: "PCB 분할 · 세척 · 완충 및 외부포장 — 조립비에 포함 — 0원"(고정 문구).

| | |
|---|---|
| 읽기 | `smt-addons.ts` `readSmtAddons(envelope)` — 체크 10개 ↔ 견적 줄(육안 QA-00 · 프로그램 QA-03 · X-ray·FCT QA-02+QA-04 · AOI QA-01 · SPI QA-SPI · 케이스·배선 ASSY-01+02 · 코팅·마스킹 POST-03+04 · 특수 분할·세척 POST-02+05 · 개별 포장 PACK-01+02 · 질소 SMT-M03) |
| 고른 것 | **고객이 고른 목록(`selected`)은 견적서에 없다** — 줄과 머리로 가린다(12.19 실측으로 고침): 식 "선택 안 함" → 안 고름, 세척은 금액이 비고 `UNKNOWN_RATE` 면 고름 · 0원에 설명뿐이면 안 고름, 질소는 머리의 `reflow_atmosphere=N2`, 개별 맞춤 포장은 머리의 `packing_mode=CUSTOM`, 지그 제작비는 JIG-01 금액 |
| 카드 | `SmtAddonsCard.vue` — 머리 = 고른 것의 이름 · 금액(고른 줄의 합, 질소는 SMT 조립 묶음이라 뺀다), 표(작업 · 선택 배지 · 견적 줄 · 금액). 안 고른 작업은 단가("MCU 프로그램 3,000원/EA" — 골랐다면 얼마인지). smteyes 문구 + 가리는 법 안내 |
| 기본 제공 | `SmtBasicWorkCard.vue` — smteyes 문구 그대로, SMT 를 시킨 주문에만 |
| 시험 | e2e `admin-smt` `smtLines` 견본(육안 · AOI 고름 · 프로그램 안 고름 · 세척 알 수 없음 · N2) · 실견적 판 13 · 판 9 를 `shot-pcb-real.cjs`(`CARDS=addons,basic-work`)로 확인 — 실견적 5건 모두 육안 검사만 골랐다 |

### 12.11 분석 결과 · 확인 필요 — 「분석 결과」 카드 (2026-12-04 구현)

smteyes 오른쪽 패널 「분석 결과」 — 탭 둘. 주문 정보: PCB 제작 "담당자 견적" · 부품 구매 (141종 · 695개) 680,728원 · SMT 조립 "미정 +1,110,000원" · 메탈마스크 0원 ·
추가 작업 · 검사 100,500원 / 공급가액 2,123,802원 · 부가세 212,380원 · 최종합계 2,336,182원 / 안내 세 줄. 확인 필요(3개): PCB 확인 "제작규격 · Advance — 담당자 견적" ·
BOM 확인 "부품 확인 41종 · 가격 없음 35종" · SMT 확인 "오류 없음. 정상 — SMT 내용 분석 결과 발견된 이상이 없습니다.".

| | |
|---|---|
| 읽기 | `smt-analysis.ts` `readSmtAnalysis(envelope)` — 주문 정보 줄은 블록(PCB · PARTS · SHIPPING)과 견적 줄 코드(SMT- · JIG- = SMT 조립, STN- = 메탈마스크, POST-01 = 수삽, 나머지 = 추가 작업 · 검사) + 간접비 · 기업이윤(`indirect_cost` · `profit`, 없으면 `estimated_*`). 합계는 `integrated.totals`(확정, 없으면 추정 — "(추정)" 표지) |
| smteyes 보다 더 | ① 수삽을 「추가 작업 · 검사」에서 떼고(smteyes 의 100,500원은 수삽, 12.2) 배송 · 간접비 · 기업이윤 줄을 더해 **줄의 합 = 공급가액** — 어긋나면 띠로 알린다 ② 부품 "가격 없음 35종 별도" · SMT "금액 없는 줄 2건" ③ BOM 확인은 "41종" 대신 검색 결과 건수(검토 필요 33 · 못 찾음 9, 12.4) + 가격 없음 35종(65개) + 미실장 표기인데 실장(P2, 12.5) ④ PCB 확인에 PCB 카드의 어긋남(층수 ↔ 구리층 등), SMT 확인에 금액 없는 SMT 줄 · CPL 없는 주문(`handoff`) · 소형 칩 검사 권장(`small_chip`) · 분석 실패(`checks.load_failed`) |
| checks | 판 12~ 의 문서 확인 목록 25칸 — 이름표는 계약 `SMARTSMT_CHECK_LABELS`(API 문서 뜻 그대로, 알림 칸은 `info` — 건수에 안 셈) · `SMARTSMT_LOAD_FAILED_LABELS`. 빈 목록 · false · 낱장(`cpl_panel_copies` 1)은 안 보인다. 묶음은 우리 판단(12.4). SMT 묶음의 checks 에 걸린 것이 없으면 smteyes 문구 "오류 없음. 정상", checks 가 없는 견적서(판 9 · 11)는 그렇다고 |
| 카드 | `SmtAnalysisCard.vue` — 금액 카드 바로 아래(smteyes 도 늘 보이는 패널). 왼쪽 주문 정보 · 오른쪽 확인 필요(묶음마다 건수 배지), 머리 "확인 필요 N곳 · N건". smteyes 안내 세 줄 그대로 |
| 실견적 | 판 13(q19) · 판 11(8f02810503a5) · 판 9(9cea45ca1704) 모두 줄의 합 = 공급가액(2,123,802 · 1,372,383 · 1,038,015원) |
| 시험 | e2e `admin-smt` — 판 9 견본(지어낸 합계라 어긋남 띠 · checks 없음), `smtLines` 견본(줄의 합 636,960 = 공급가액, checks 의 극성 반대 D1 · 수량 ≠ REF C1 · 알림 TP1 · TP2, 소형 칩 권장) · 실견적 세 건을 `shot-pcb-real.cjs`(`CARDS=analysis`)로 확인 |

### 12.12 PCBA Details — 「PCBA Details」 카드 (2026-12-04 구현)

smteyes [PCBA Details] 창 — 주문 정보: 제작 형태(샘플 · 양산) · 제작 수량 "5세트 · 총 6세트 (제작 5 + 예비 1)" · 전체 핀 수 "1,408핀 · 1장"(21줄 (22개) 모름) ·
수삽 핀 수 "자동 · 67핀 · 1장" / 예상 견적: Lead Time "—" · 합계 (VAT 별도) 참고값 2,123,802원 / PCBA 표(항목 · 식 · 근거 · 금액, 13줄 + 합계) / "NC 74개 · SMT 에서 고치기 →".

| | |
|---|---|
| 읽기 | `smt-pcba.ts` `readSmtPcba(envelope)` — 제작 형태 = `quantities.order_type`(없으면 `strategy`), 제작 수량 = `make/spare/total_set_qty`, 수삽 핀 = POST-01 `count` + `hand_solder_pins`(null = 자동). PCB · 부품 · 운송비 · 간접비 · 이윤 · 합계는 `readSmtAnalysis`(12.11)를 그대로 쓴다 |
| 표 나눔 | Placement = SMT-M01* + SMT-MIN · Program / Setup = SMT-P* · Stencil = STN- + JIG- · Double Side / Fine Pitch = SMT-M02(양면 가산, 미세피치 단가는 Placement 의 미세피치 줄) · Hand Solder = POST-01(식 그대로) · 검사비 = QA- · 그 밖 후공정 = 나머지. 식 · 근거는 금액이 0 이 아닌 줄 이름(다 0 이면 전부) 앞 셋 + "외 N" — 검사비 · 그 밖 후공정은 smteyes 와 같은 글이 된다 |
| smteyes 보다 더 | ① SMT 금액을 묶음별로(smteyes 는 Placement 에 몰아 넣음, 12.2) — 줄의 합 = 공급가액, 어긋나면 띠 ② 간접비 · 이윤 식에 숫자(공정 직접비 1,210,500원 × 간접비율 8% — `known_subtotal` · `controls.markup.*`) ③ 금액 없는 줄 "확인 필요 N건" · 부품 "가격 없음 N종 별도" |
| 없는 값 | 전체 핀 수 · 핀 수 모름 줄 · Lead Time — "견적서에 없음"(12.4) |
| 카드 | `SmtPcbaCard.vue` — 주문 내용 카드 끝(견적서 표 바로 위). 머리 = 제작 형태 · 수량 · 합계 참고값 |
| 실견적 · 시험 | 판 13(q19) · 판 11 · 판 9 줄의 합 = 공급가액. e2e `admin-smt` `smtLines` 견본 표 13줄 + 합계, 판 9 견본 합계 |

### 12.13 예상 견적 — 「예상 견적 — 통합 견적서」 카드 (2026-12-04 구현)

smteyes [예상 견적] 창 — 통합 견적서 · 세부 견적서(PCB · BOM · 메탈마스크 · SMT). 통합 견적서 머리: "확정 견적은 담당자 검토 후 안내됩니다" · 이름 · 견적번호 · 견적일자 · 유효기간 /
수신(회사명 · 부서 · 이름 · 연락처 · E-mail) · 공급자(상호 · 대표자 · 주소 · 연락처 · 담당자 · E-mail) / 표(구분 · 항목 · 적용 수량 · 단가 · 금액 · 비고) /
Remark(납기 · 비고 · 출고예정일 · 결제계좌) · 공급가액 · 부가세 · 총합계. BOM 견적서는 No · 품명 · 규격 · 수량 · 단가 · 금액(부품 줄).

| | |
|---|---|
| 견적서에서 | `smt-document.ts` `readSmtDocument(envelope)` — 의뢰 이름 `title` · 견적번호 `quote_id` · 견적일자 `made_at`(한국 날짜) · 희망 납품일 `due_date`(견적일과의 차) · 비고 `remark` · 주의 문구 `remark_warn` |
| 우리 쪽 값(API) | 상세 응답에 `recipient` · `supplier` 를 더했다(`lib/smartsmt-parties.ts`). 수신 = 견적서 주인(`owner_mb_id`)의 지금 회원 정보 — SmartSMT 로그인 인계(`spcb/sso/smartsmt.php`)와 같은 규칙(회사명 = 회원 프로필 → mb_2, 연락처 = 휴대폰 → 일반전화, 아이디와 같은 이메일은 뺌, 탈퇴 · 차단 회원은 null)이라 smteyes 수신 칸과 같은 값. 공급자 · 결제계좌 = 쇼핑몰 기본환경설정(`getShopEstimateProfile`, 관리자 PCB · BOM 견적서와 같은 값). 계약은 기존 `AdminCaseCustomer` · `AdminEstimateCompany` 를 그대로 쓴다 |
| 카드 | `SmtDocumentCard.vue` — 견적서 표 바로 위(둘이 한 장의 통합 견적서). 머리 4칸 · 수신 · 공급자 · Remark 세 칸. 유효기간은 "견적서에 없음", 희망 납품일이 견적일보다 앞이면 경고 색 |
| 세부 견적서 | 새 카드 없음 — 통합 견적서 표 = 아래 견적서 표(같은 순서, 수량 0 줄은 접힘), BOM 견적서 = 견적서 표의 부품 줄(수량 · 단가 · 금액), PCB · 메탈마스크 · SMT 견적서 = PCB 제작 · 메탈마스크 · SMT 조립 카드와 견적서 표 |
| 찾은 것 | 공급자 연락처 "02-123-4567" 은 우리 쇼핑몰 기본환경설정 값(12.2 우리 쪽) · 이름 "NM-CTRL-V2" 는 견적서에 없는 값(12.2) |
| 시험 | API `smartsmt-parties.test.ts`(로그인 인계 규칙 · null · 읽기 실패) · `admin-smt.test.ts`(상세에 recipient · supplier). e2e `admin-smt` `smtLines` 견본 — 머리 · 수신 · 공급자 칸(값은 DB 마다 달라 칸만) · 희망 납품일 · 비고 · 결제계좌. 실견적 판 13 을 `shot-pcb-real.cjs`(`CARDS=document`)로 확인 |

### 12.14 검토서(PDF) — 견적서와 대조 (2026-12-04)

대상: smteyes 에서 받은 「SMT_EYES_제조분석리포트_MULTI_MAIN_REV0_20261204.pdf」(13쪽, `.tmp/smt-sync/`) — 06:00 에 받은 것(`.tmp/smteyes/report/`)과 **견적번호만 다르고 글이 같다**.
견적서는 판 13 `q19.json`(받은 견적 Q-261204-060142). 글 뽑기 `.tmp/smteyes/pdftext.mjs`, 부품 분류 대조는 REF 묶음 → 부품 줄로 맞춤.

| 검토서 | 값 | 견적서 · 관리자 카드 | 결과 |
|---|---|---|---|
| 1쪽 요약 | 621점 · 125종 · 고객 확인 2건 · 그중 수동 검토 0건, 합계 2,336,182 (공급가 2,123,802 + VAT 212,380) | `part_counts.total` 621 · 구매 줄 125 · `integrated.totals.estimated_*` — SMT 조립 · 부품 구매 · 분석 결과 카드 | 맞음. 621 에 수삽 12 포함(12.2), "수동 검토 0건" ↔ 11쪽 BGA "수동 검토"(12.2) |
| 2쪽 주문 내역 | 6세트(여분 1) · PCB + 부품 + SMT · 희망 수령일 2026-11-27 | `quantities` · `processes` · `due_date` — PCBA Details · 예상 견적 카드 | 맞음. 희망 수령일 = 견적일보다 7일 앞(같은 값에 이름 셋, 12.4) |
| 2쪽 견적 상태 | PCB 조건부(176.0 × 95.0 · 최소 홀 0.25) · 자재 40종 미반영 · SMT 621점 BGA 2 소형 칩 0 · 데이터 확인 0항목 NC 74 | 사양 175.997 × 94.996 · 가격 없음 35종 · `small_chip` 0 · `checks` 전부 빔 · NC 74 | 크기 · SMT · 데이터는 맞음. 40 = 실장 35 + NC 4 + 1(12.2). 0.25mm 는 견적서에 없다 |
| 2~3쪽 주문 조건 · PCB 사양 | 도급 · 양면 Top 373/Bottom 248 · Air · 기본 포장 / 20칸 + 스텐실 면 · 두께 | `parts_supply` · `assembly_sides` · `reflow_atmosphere` AIR · `packing_mode` STANDARD · `pcb_spec_inputs` — PCB 제작 카드 | 맞음. 면별 점수 · 스텐실 칸은 없음(12.4). PCB 수량 "-장" · 육안검사 빠짐 · 반홀 "no"(12.2) |
| 4쪽 Gerber | 6층 · 드릴 1,861(지름별) · 관통 1,861 / 비관통 0 · 제작 예상 "-" | 없음(KIND_NOT_PRICED 라 크기 · 구리층도 안 옴) | 견적서에 없다(12.4) |
| 4~7쪽 BOM | 140종 = 반영 100(사양 선정 67 · 품번 일치 29 · 선정 부품 확인 4) + 미반영 40(품번 확인 필요 21 · 가격 없음 19) | 부품 줄 141(PCB 행 포함) · `match` MATCHED 92 / REVIEW 37 / UNMATCHED 9 / EXCLUDED 2 / NOSTOCK 1 | 140 = 141 − PCB 행. 다섯 분류는 `match` 로 못 가른다(12.4). 미반영의 실장 줄 35 = 관리자 "가격 없음 35종(65개)" 과 같다 |
| 7~8쪽 공급 · 정합 | 도급 140 · 사급 0 · BOM 695 = 실장 621 + NC 74 · CPL 695 = Top 373 + Bottom 248 + NC 74 · 미확인 0 · 미일치 0 | `customer_line_count` 0 · REF 695 · `checks` bom_only · cpl_only · footprint_mismatch 빔 | 맞음. "메탈마스크 2 SET"(안 시킴, 12.2) |
| 9~11쪽 NC · 수삽 · 실장 분류 | NC Top 57 · Bottom 17(15 품번) · 수삽 12(Top) · 칩 587 · IC 9 · QFN 3(피치 모름 1) · BGA 2 · 이형 20 | NC 카드 15줄 74개 · 수삽 카드 12 EA · `part_counts.buckets` | 맞음. 면별은 없음. P2(_NI)가 수삽에 있음(12.2) |
| 12~13쪽 산출 · 합계 | 줄 12개 · 직접비 1,210,500 · 간접비 96,840 · 이윤 130,734 · 조립 1,438,074 · 자재 680,728 · 공급가 2,123,802 | `quote.lines` · `known_subtotal` · `estimated_*` — 견적서 표 · PCBA Details | 원 단위로 맞음. 미정 줄(P03 · P04) · 0원 줄 생략. 최종 표에 배송 줄이 없어 줄의 합 2,118,802 ≠ 공급가("배송비 미포함"인데 배송 5,000 포함, 12.2) |

**결론** — 검토서의 숫자는 견적서와 다 맞는다(어긋남은 SmartSMT 쪽 표기 · 분류 문제로 12.2). 관리자 카드가 이미 보이는 것: 요약 숫자 · 주문 내역 · PCB 사양 · NC · 수삽 · 실장 분류 · 산출 · 합계.
검토서에만 있는 것(판정 · 고객 확인 항목 · Gerber 실측 · BOM 다섯 분류와 사유 · 면별 수 · Any Vendor)은 견적서에 칸이 없어 화면에 못 맞춘다 — 12.4 에 모았고,
가장 싼 길은 **검토서 PDF 를 전송 때 파일로 함께 받는 것**(동봉 파일로 저장 · 내려받기가 이미 된다).

### 12.15 관리자 검토서 — 「검토서」 대화상자 (2026-12-04 구현)

**결정(사용자)** — "일단 검토서를 만들고 써 보고 판단한다". SmartSMT 에 요청할 것은 12.4 에 적어 두고, 받은 견적서만으로 만든다(권장안 5가지):
① 판정 문구는 SmartSMT 것("조건부 주문 가능 / 주문 가능")을 쓰되 규칙은 「분석 결과」(12.11)의 확인 필요 건수(0건 = 주문 가능) ② 숫자는 바로잡은 것 — 금액 미반영은 실장 줄만(NC 별도),
최종 금액에 배송 줄 ③ 금액은 받은 견적서 값, 관리자가 확정했으면 표지에 확정 합계 한 줄 ④ 관리자 내부용(고객 전달용 여부는 써 본 뒤) ⑤ 그림은 없이 — SmartSMT 가 파일로 보내면 자동으로 들어가게 자리만.

| | |
|---|---|
| 여는 곳 | 견적 상세 머리의 [검토서] 버튼 → 미리보기 대화상자 → [인쇄](PDF 저장은 인쇄 창에서). 주문서 · 견적서 인쇄와 같은 틀(`usePrintIsolation` + `print/` 문서) |
| 내용 | `smt-report.ts` `readSmtReport(envelope)` — 주문 내용 카드의 읽기 모듈(PCB · NC · 부품 · SMT 조립 · 메탈마스크 · 수삽 · 추가 작업 · 분석 결과 · PCBA · 견적서 머리)을 그대로 조합한다(숫자가 화면 카드와 같다). 표는 `{ head, rows }` 꼴이라 문서는 그리기만 한다 |
| 짜임 | smteyes 검토서와 같은 순서: 표지(판정 · 예상 합계 · 숫자 4개 · 확인할 것) → 주문 · 견적 요약 → 1 주문 및 PCB → 2 BOM → 3 공급 · 정합 → 4 SMT 데이터(NC · 수삽 · 실장 분류 · 정합성) → 5 확인 필요 부품 → 6 산출 근거 · 합계 → 맺음(SmartSMT 검토서와 다른 곳 · 견적서에 없어 싣지 못한 것). smteyes 13쪽 → 6쪽(그림 없음 · PCB 사양 두 칸씩) |
| 문서 | `print/SmtReportDoc.vue`(A4, 인라인 스타일 — 인쇄 문서 예외) · `SmtReportDialog.vue`. 여러 쪽으로 흐른다: 쪽 여백 · 쪽 번호는 `@page`, 표의 줄은 쪽 사이에서 안 잘림, 표 머리는 쪽마다 반복, 바탕색은 `print-color-adjust: exact` |
| 견적서에 없는 것 | 그 자리에 "견적서에 없음" — Gerber 실측(드릴 · 최소 홀 · 관통/비관통) · 면별(Top · Bottom) 수 · Any Vendor · 스텐실 면/두께 · 부품 선정 5분류(검색 결과 4분류로 대신) · 분류별 종수 · 부품 확대 그림. 맺음에 목록으로도 적는다 |
| 그림 자리 | 동봉 파일 가운데 계약 `SMARTSMT_REPORT_IMAGE_PARTS` 의 이름(8개)으로 온 것을 불러 표지(Gerber 2D · 보드)와 4장(NC · 수삽)에 보인다(`fetchAdminSmtImageUrl` — 저장 파일은 종류가 octet-stream 이라 확장자로 그림 종류를 붙인다). 지금 SmartSMT 는 보내지 않는다(12.4) |
| 실견적 | 판 13(q19) · 판 11 · 판 9 모두 6쪽, 화면 오류 없음. q19: 조건부 주문 가능(확인 5건) · 2,336,182원 · 621점 · 125종 · 금액 미반영 35종 · NC 15줄 74개 · 최종 금액 줄의 합 = 공급가 |
| 시험 | e2e `admin-smt` `smtLines` 견본 — 표지 · 요약 · PCB · BOM · 확인 필요 · 산출 · 맺음의 글, 그림 한 장(`report_board_top` 1×1 PNG 를 파일 파트로 보내 표지에 보이는지), 닫기. 도구 `.tmp/smt-tools/shot-report.cjs`(실견적을 끼워 대화상자를 찍고 인쇄 PDF 를 뽑음) + `.tmp/deck/pdf-pages.mjs`(쪽마다 PNG) |
| 써 보고 정할 것 | 고객 전달용으로 쓸지(쓰면 견적 줄 코드 · 내부 경고를 뺀다) · 관리자 확정 금액을 본문 표에도 반영할지 · 판정 규칙 · SmartSMT 에 무엇을 요청할지(12.4) |

### 12.16 화면 정리 — smteyes Order 화면과 같은 짜임 · 「예상 견적」 창 (2026-12-04 구현)

**결정(사용자)** — "수정 기능은 일단 없애고 다시 넣을 예정, 목적은 화면 정리와 smt 사이트와 맞추기." 권장안으로: ① 수정 표는 화면에서만 걷어낸다(§9 알림) ② 상세 화면을 smteyes Order 화면과 같은 짜임으로
③ 견적서는 smteyes 처럼 팝업([예상 견적] → 통합 견적서 → 「별첨」 → 세부 견적서) ④ 주문 내용 카드는 접어 두고 경고 배지 + [모두 펼치기].

**smteyes 실측(Aside, 2026-12-04, `.tmp/smteyes/qout2.txt` · `qout3.txt` · `qshots/`)** — 창 「견적 미리보기」: 단추 [통합 견적서] [세부 견적서(처음엔 꺼짐)] [이 견적서 인쇄].
통합 견적서 표의 비고 칸 「별첨」 4개(PCB · PARTS · 메탈마스크 · PCBA)를 누르면 둘째 단추가 그 이름(PCB · BOM · 메탈마스크 · SMT 견적서)으로 켜지며 그 견적서로 바뀐다.
PCB 견적서 = 표 1줄(파일 이름 · "TG130-140 / 6L / 10pcs") + PCB 사양 20칸 · BOM 견적서 = 부품 141줄(No · 품명 · 규격 · 수량 · 단가 · 금액, 가격 없는 줄 "1장분") ·
메탈마스크 견적서 = 1줄 + 소계 · SMT 견적서 = 35줄(SMT 준비 · SMT 실장 · 후공정 · 검사 · 프로그램 · 조립 · 포장, 묶음마다 소계, 원가 · 이윤) + 바닥에 확인 필요 줄.
미리보기의 견적번호는 열 때마다 새로 매긴다(Q-261204-072541 …). 통합 견적서는 수량 0 인 미적용 줄을 뺀다.

| | |
|---|---|
| 화면 짜임(**12-15 에 순서가 바뀜, §17**) | 머리(주문 번호 · 상태 · 단추 [PCBA Details] [예상 견적] [검토서] · 다시 가져오기 · 주문 삭제) → **왼쪽** 주문 내용 카드 8개 + **오른쪽** 분석 결과 패널(큰 화면에서 머리 띠 아래에 붙어 따라온다, 좁으면 위로) → 고객 요청 · 동봉 파일 · 견적 이력 → 접힘: 견적서 정보(옛 주문 정보) · 통합 합계 블록 · 경고 · 요율 · 원문. 20개 구획 → 접힌 상태 1,938px(q19, 다 펴면 5,600px) |
| 없앤 구획 | 금액 카드(→ 분석 결과 패널: 합계 막힘 · 예시 요율 띠, 확정/추정 합계, 추정에 든 블록) · PCBA Details 카드(→ 창 `SmtPcbaDialog.vue`) · 예상 견적 머리 카드 `SmtDocumentCard.vue`(→ 예상 견적 창) · 견적서 수정 표 `SmtQuoteSheet.vue` · `SmtPartLines.vue`(→ 걷어냄, §9) |
| 카드 접기(**12-15 에 팝업으로 바뀜, §16** — 「견적 확정」 표만 접힘을 쓴다) | 키트 `SectionCard` 에 `foldable` — 머리(제목 · 요약 · 금액)는 늘 보이고 안내 띠 · 본문만 [상세보기]/[접기]로(옛 `collapsible` 의 점선 한 줄과 다르다). 카드 7개가 `v-model:open`(기본 접힘), 화면의 [모두 펼치기]. 접혀도 보이게 머리에 경고 배지 "확인 N"(PCB · NC · SMT 조립 · 메탈마스크 · 수삽 — 부품은 "가격 없음 N종 별도") |
| 예상 견적 창(**2027-01-01 에 모양이 바뀜** — Figma 통합 견적서, `docs/FIGMA_PAGES.md`. 통합의 PCBA 는 작업 단계마다 한 줄, 「선택 안 함」 줄은 안 실음, 유효기간 = 견적일자 + 30일) | `smt-estimate.ts` `readSmtEstimate(envelope)` → `print/SmtEstimateDoc.vue`(A4) · `SmtEstimateDialog.vue`. smteyes 와 같은 동작: 통합 견적서 → 「별첨」 → 세부 견적서(둘째 단추가 그 이름으로 켜짐) → [통합 견적서] · [이 견적서 인쇄](지금 보이는 한 장). 줄의 순서 · 묶음은 `readSmtSheet`(소계 label · codes), 머리 · 수신 · 공급자 · Remark 는 12.13 의 것 |
| 바로잡은 표기 | PCB 수량 "1세트" → 장 수 · 메탈마스크 "고객 제공" → 안 시킴 · 간접비 · 기업이윤 "—" → 금액(줄의 합 = 공급가액) · 이름 "NM-CTRL-V2" → 의뢰 이름 · 견적번호는 받은 견적의 번호 · BOM 견적서는 NC · 합계 제외 줄에 표지(가격 없는 줄 "가격 없음"). 유효기간은 "견적서에 없음" |
| 금액 | 받은 견적서 값. 확정한 견적은 통합 견적서 바닥에 "관리자 확정 합계" 한 줄(검토서 표지와 같은 방식). 확정 금액이 없으면 머리에 "확정 견적은 담당자 검토 후 안내됩니다" |
| 인쇄 | 검토서와 같은 틀(`usePrintIsolation`, `@page` 여백 · 쪽 번호). 구분 칸을 아래로 합친(rowspan) 표라 줄에 `break-inside: avoid` 를 걸지 않는다 — 걸면 묶음 전체가 다음 쪽으로 밀린다. q19: 통합 3쪽 · PCB 1 · BOM 9 · 메탈마스크 1 · SMT 2 |
| 시험 | e2e `admin-smt` — 새 화면 기준으로 다시 씀: 분석 결과 패널의 합계 · 막힘 띠, 접힌 카드 · 경고 배지 · [모두 펼치기], PCBA Details 창, 예상 견적 창(통합 → 별첨 BOM · SMT · PCB, 줄 · 소계 · 합계 · 확인 필요, 입력칸 없음), 확정은 API 로 하고 목록 · 예상 견적 · 검토서의 확정 합계를 본다. 화면으로 금액을 고치던 구간은 걷어냈다. 도구 `.tmp/smt-tools/shot-page.cjs` |

### 12.17 부품 블록 ↔ 우리 BOM 견적 — 1단계: 읽기만 (2026-12-04 구현)

**찾은 것** — 견적서 PARTS 블록의 `quote_ref`("PartsEyes 견적" 번호)는 **우리 BOM 견적 번호**다. SmartSMT 는 부품 견적을 사내 BOM API(`/api/svc`, docs/BOM_SERVICE_API.md)로 내고 그 번호를 싣는다.
실견적 q19(판 13) ↔ 개발 서버 BOM 견적 1740 대조: 서비스 계정(`apibot`) 소유 · 초안(`draft`) · 141행 = 부품 줄 141줄(**순서 · 품번 129/129 · REF 141/141 일치**) · 부품값 합 690,191원 = `detail.items_total_krw`.
견적서에는 품명 · 규격 · 수량 · 단가 · 금액 · 검색 결과만 오고, 공급사 · 재고 · 가격 구간 · 후보 · 선정 근거는 BOM 견적에만 있다. 가격 없는 실장 줄 35종은 전부 BOM 에 후보가 있었다(1~12개, 검토 상태: 기술 검토 26 · 구매 확인 9).

**결정(사용자, 2026-12-04)** — 관리자 BOM 상세의 「관리자 품목 확인」을 SMT 부품 구매에 접목한다. 단계로 나눠 1단계(읽기만)부터: ① 연결 · 읽기 ② SMT 상세 안에서 품목 확인 · 부품 변경 ③ BOM 단가를 확정(§9.6 부품 줄)으로 가져오기.

| | |
|---|---|
| 연결 규칙 | `lib/smartsmt-parts-bom.ts` `readSmtPartsBom(envelope)` — `quote_ref`(숫자)로 `sp_bom_quote` 를 찾아 세 가지를 다 확인한 뒤에만 잇는다: ① 견적이 있다 ② **서비스 계정의 견적이다**(`isServiceMbId` — 다른 환경의 번호가 이 환경의 고객 견적과 겹칠 수 있다. 실제로 로컬 DB 에는 1740 이 없다) ③ 행 수 = 부품 줄 수이고, REF 가 양쪽에 있는 줄은 REF 가 같다 |
| 상태(`partsBom.state`) | `linked` 이어짐(줄 순서대로 `rows`) · `line_mismatch` 견적은 있는데 행 수 · REF 가 다르다(견적서 뒤에 BOM 견적이 바뀜 — 견적만 잇고 줄 대조 안 함) · `not_found` 없음(지워졌거나 다른 환경) · `not_service` 서비스 계정 것이 아님(그 견적의 내용은 싣지 않는다). 번호가 없으면 `partsBom` 이 null. 부품 줄이 없는 옛 견적서(판 10 까지)는 견적만 잇는다(`rows` 빔). 읽기에 실패하면 null — 화면은 뜬다 |
| 줄별 요약(`rows[]`) | 줄 번호 · BOM 행 번호 · 품번 · 선정 구매 조건(공급사 · 원화 단가 · 구간 · 재고) · 후보 수(공급사 중복을 묶은 `groupedCandidateCount` — 후보 서랍에 보이는 수와 같다) · **검토 상태**(관리자 BOM 상세와 같은 판정 `bomQuoteAdminAttention` — 즉시 처리 · 구매 확인 · 기술 검토 …) · 사유. q19: 141행 42KB |
| 응답 | `GET /api/admin/smt/quotes/:id` 의 `data.partsBom`(계약 `AdminSmtPartsBom`). DB 변경 없음 · BOM 견적에 쓰지 않는다 |
| 카드 | `SmtPartsCard.vue` — ① 근거 줄의 「BOM 견적 (PartsEyes)」 = `#번호` 링크(새 탭, `/app/admin/smartbom/cases/:id`) + 견적 상태 ② **가격 없는 부품 표**(REF · 부품 · 실장 · 수량 · 부품 검색 · BOM 검토 상태 배지 + 사유 · BOM 후보 수 · [후보·근거]) + "BOM 견적 기준 — 후보 있음 N종 · 후보 없음 N종" ③ 띠: 연결 안 됨(없음 · 서비스 계정 아님 · 줄 어긋남) · **부품값 합이 견적서 뒤에 바뀜**(견적서 `items_total_krw` ≠ BOM `itemsTotal`). 번호가 없는 견적서는 표만(BOM 칸 없이) 보인다 |
| 후보 서랍 | [후보·근거] → BOM 의 후보 서랍. 1단계에서는 읽기 전용이었고, 2단계(12.18)부터 「부품 품목 확인」의 서랍을 열어 **고를 수 있다** |
| 읽기(웹) | `smt-parts.ts` `readSmtPartsBom(envelope, partsBom)` — 가격 없는 실장 줄(NC · 제외 줄을 뺀 것)에 같은 줄 번호의 BOM 행을 붙인다. 배지 · 사유 글은 SmartBOM 사전(`smartbom-badges.ts`)을 그대로(`smt-badges.ts` `smtBomAttentionBadge` · `smtBomAttentionReasons`) |
| 지금 안 되는 것 | RFQ · 부품 추가 · 수동 행 제거(12.18 에서도 막아 둔다). 「확인 완료」 기록 · 부품 변경은 2단계(12.18)에서 열었다. BOM 에서 부품을 바꿔도 **받은 견적서의 금액은 그대로**다(3단계) |
| 다음 단계의 결정 | 초안 견적을 어떻게 다룰지 → **(가) 초안 그대로 두고 서비스 계정 견적만 품목 확인 · 변경 허용**으로 결정(사용자, 2026-12-04 "권장안으로 진행") — 12.18. (나) 검토 중으로 올려 BOM 전체 흐름(RFQ 포함)은 하지 않는다 |
| 시험 | 단위 `smartsmt-parts-bom.test.ts` 14 · `admin-smt.test.ts`(응답에 `partsBom`). e2e `admin-smt` ⑦ — 서비스 계정 BOM 견적 픽스처(견본 견적서의 부품 줄과 같은 순서 · REF, J1 가격 없음)로: 링크 · 상태 · 가격 없는 줄의 검토 상태 · 후보 수, [후보·근거] 서랍(후보 조회 200 · 읽기 전용 · BOM 행 그대로), 부품값 합 바뀜 띠, REF 어긋남 · 서비스 계정 아님 · 견적 없음. 견본 견적서 옵션 `partsQuoteRef`. 실견적 대조 도구 `.tmp/smteyes/try-partsbom.ts`(q19 + BOM 1740 응답) |

> ⚠ 확인하다 본 것 — 개발 서버의 `/api/svc` 가 바깥(이 개발 PC)에서 인증 없이 읽힌다(2026-12-04). 접근 통제는 nginx `allow/deny` 로 하기로 한 자리다(docs/BOM_SERVICE_API.md). 허용 목록에 넣은 것이 아니라면 아직 열려 있는 것이다.

### 12.18 부품 품목 확인 — 2단계: SMT 상세에서 확인 기록 · 부품 변경 (2026-12-04 구현)

**결정(사용자)** — 초안(`draft`) BOM 견적을 그대로 두고, **서비스 계정(SmartSMT)의 견적만** 작성 중에도 관리자가 품목을 확인 · 변경한다. 견적을 검토 중으로 올리지 않는다(RFQ · 회신 흐름은 쓰지 않는다).

| | |
|---|---|
| 규칙 | `@sp/utils` `isBomQuoteAdminEditable({ status, serviceOwned })` — 견적요청 · 검토 중이면 참, **작성 중은 서비스 계정의 견적일 때만 참**. 서버 가드와 화면이 같은 식을 쓴다. 고객의 작성 중 견적은 지금처럼 막힌다(409 `INVALID_QUOTE_STATUS`) |
| 서버 | ① 품목 확인 저장 `PUT /api/admin/bom-quotes/:id/item-reviews` — 상태 가드를 위 식으로 ② 부품 변경 `POST …/items/:itemId/selection` — 정책 `adminQuoteSelectionBlockReason` 에 `serviceOwned`(부품 변경만 넘긴다) ③ 관리자 BOM 상세 응답에 `serviceOwned` ④ SMT 상세 `partsBom` — `bom.editable`, 행마다 `review { required, completed, stale }`(관리자 BOM 상세와 같은 조회 `loadBomQuoteItemReviewStates`). DB 변경 없음 |
| 왜 강제 변경이 아닌가 | 강제(`force`) 경로는 견적요청 · 검토 중이 아닌 견적을 **검토 중으로 되돌린다**(`status: reviewing`, 회신 문구 해제) — 초안 견적에 쓰면 상태가 바뀌어 smteyes 쪽 흐름을 건드린다. 그래서 서비스 계정의 초안은 보통 경로로 받는다(e2e 가 상태가 `draft` 그대로인지 본다) |
| 막아 둔 것 | **부품 추가 · 수동 행 제거**(행 수가 바뀌면 견적서 부품 줄과 어긋나 12.17 의 `line_mismatch` 가 된다 — 정책에 `serviceOwned` 를 넘기지 않아 작성 중에는 계속 막힌다) · **RFQ**(발송은 검토 중 상태에서만) · 회신 확정 |
| 화면 — 구획 | `pages/smt/quote/SmtPartsReview.vue` 「부품 품목 확인」 — 주문 내용 카드 묶음 아래. **BOM Case 상세의 상태 묶음을 그대로 쓴다**: `provideSmartbomCase({ quoteId })`(주소 대신 받은 견적 번호) → 품목 표 `ItemsSection`(`parts-only`) · 후보 서랍 `CaseCandidateDrawer`(Case 상세의 `CaseExternals` 에서 떼어 냄) · 부품 변경 확인 창 `PartSelectionConfirmDialog`. 열 때만 마운트한다(BOM 견적 전체 — q19 는 450KB — 를 읽는다) |
| 화면 — 품목 표 | 관리자 BOM 상세의 「관리자 품목 확인」과 같은 표: 필터(확인 필요 · 즉시 처리 · 구매 확인 · 기술 검토 …) · 검색 · [표시된 N건 확인 완료] · 행의 [확인 완료]/[재검토] · [후보·근거]/[검토하기] · [부품 검색·변경]. `parts-only` 는 RFQ 행 선택 줄 · 협력사 RFQ 열 · 부품 추가 · 수동 행 제거를 감추고 부품 칸에 REF 를 보인다 |
| 화면 — 카드 | 부품 구매 카드: 머리 배지 "확인 N"(접혀 있어도 보인다) · 「BOM 품목 확인」 줄("N건 남음 · 확인 대상 N건 중 M건 확인" + [품목 확인 열기]) · 가격 없는 부품 표의 배지가 확인 기록을 반영(확인 완료 · 미매칭 확인 · 재확인 필요). [후보·근거]는 구획을 펴면서 그 행의 후보 서랍을 바로 띄운다 |
| 다시 읽기 | 구획이 본 BOM 견적의 판(`updatedAt`)이 SMT 상세가 아는 판과 다르면 SMT 상세를 다시 읽는다 — 확인 · 부품 변경 뒤, 또는 그사이 SmartSMT 가 고쳤을 때. 저장은 `expectedQuoteUpdatedAt` 으로 맞물려 오래된 화면은 409 `STALE_QUOTE` |
| 부품을 고르면 | BOM 견적의 그 행이 `selectionSource: admin` · `matchStatus: manual` 로 바뀌고 **견적 전체를 지금 환율로 다시 계산**한다(고객 선택 경로 — SmartSMT 가 쓰는 `/api/svc` 선택 — 와 같은 계산). 그래서 부품값 합이 견적서 때와 달라지고 카드에 "부품값 합이 견적서를 만든 뒤 바뀌었습니다" 띠가 뜬다. **받은 견적서의 부품 금액은 그대로**다 — 금액 반영은 3단계 |
| BOM 상세에서도 | `/app/admin/smartbom/cases/:id` 로 연 서비스 계정 견적도 같은 식이라 품목 확인 · 부품 변경이 된다(강제 변경 안내 없이). 고객의 작성 중 견적의 강제 변경 안내 글은 "고객이 아직 작성 중인 견적입니다"로 바로잡았다(전에는 "이미 고객 회신 확정 …") |
| 남은 것(3단계) | ~~BOM 에서 고른 단가를 우리 확정 금액(§9.6 부품 줄 덮어쓰기)으로 가져오기~~ → **12.21 에서 했다**(「부품 구매」 카드의 [BOM 단가 가져오기]). SmartSMT 에 물을 것(12.4): 줄에 BOM 행 번호 · 견적서를 보낸 뒤 BOM 견적을 고치는지 · BOM 변경 뒤 재계산 길 |
| 시험 | 단위 — 정책(서비스 계정 초안만 허용, 주문 · RFQ 연결은 그대로 막음) · `isBomQuoteAdminEditable` · `partsBom` 의 `review` · `editable`. e2e `admin-smt` ⑦ — 카드 "확인 2 · 2건 남음" → [품목 확인 열기] 표(RFQ · 부품 추가 없음, REF) → U1 [확인 완료](기록 1행, "1건 확인") → 카드 [후보·근거] → 후보 서랍(잠금 · 강제 안내 없음) → [구매 조건으로 선택] → 확인 창 → [변경 적용] → BOM 행 `admin` · `manual`, **견적은 `draft` 그대로**, 카드에 고른 구매 조건 · 부품값 합 바뀜 띠 · 견적서 금액 그대로. 고객(서비스 계정 아님)의 초안은 확인 기록 · 부품 변경 모두 409. 회귀: e2e `bom-rfq-scope-add`(BOM 상세 품목 표 · RFQ 행 선택) 통과. BOM 상세 쪽 후보 서랍 회귀는 같은 시험이 본다 — 그 BOM 견적을 Case 상세(`/app/admin/smartbom/cases/:id`)로 열어 품목 표가 온전한 모양(RFQ 행 선택 · 부품 추가 포함)인지, [검토하기] 후보 서랍과 [부품 검색·변경](전체 부품 검색 탭)이 강제 변경 안내 없이 열리는지. ⚠ `journey:bom:3`(journey-bom-revision)은 회귀 확인에 쓸 수 없다 — 엔진을 켜고 돌려 보니 D02 에서 멈춘다: 10-10 관리자 화면 교체 뒤의 옛 선택자(RFQ 발송 창 `label input[type=checkbox]`, 단추 이름 "＋ 부품 추가")에 묶여 있다(이번 변경과 무관, 옛 선택자 e2e 를 새 화면에 맞추는 남은 일의 하나) |

### 12.19 추가 작업 · 검사 — smteyes 에서 켜 보고 맞춤 · 관리자 반영 방향 (2026-12-04)

**물음(사용자)** — smteyes 의 추가 작업 · 검사는 고칠 수 있는데 관리자에 반영할 수 있는가. **답** — 관리자가 켜고 끄는 것은 우리 확정(§9)의 줄 금액 덮어쓰기로 계산 · 저장이 지금도 된다(화면만 없다). smteyes 주문 자체의 체크를 우리가 바꾸는 길은 없다(우리 토큰으로는 견적서 읽기뿐 — 12.4 에 요청).

**실측(Aside, 사용자 승인 "aside 직접 확인")** — 주문 `56c4b6aaddc0`(q19 의 주문, 세트 6)에서 체크를 하나씩 켜고, 그때마다 `GET {SMARTSMT}/api/pricing/envelope` 를 우리 토큰으로 읽었다(우리 DB 에 저장하지 않음 — `.tmp/smteyes/fetch-envelope.ts`, 받은 것 `addon-0-base` · `addon-1-program` · `addon-2-all` · `addon-3-fct-jig.json`). 저장 · 견적 요청은 누르지 않았다. **체크만 바꿔도 SmartSMT 서버의 주문 상태가 바뀐다**(견적서가 곧바로 달라진다).

| smteyes 체크 | 견적서에서 바뀌는 것 | 금액(6세트) |
|---|---|---|
| 프로그램 입력 | QA-03 "1회/EA × 3,000원 × 6 EA" | 18,000 |
| X-ray · FCT | 라디오(X-ray 기본 · FCT) — **둘 중 하나**: QA-02 30,000 또는 QA-04 36,000. 딸린 체크 「지그 제작비」 = JIG-01 "1SET × 250,000원 × 1회"(`fixture_quantity` 1) | 30,000 / 36,000 (+250,000) |
| AOI · SPI (양산 시) | QA-01 4,000원/EA · QA-SPI 3,000원/EA. 기본 켜짐: 샘플은 육안만, 양산은 육안 · SPI · AOI(`/api/pricing/selection-defaults`) | 24,000 · 18,000 |
| 케이스 조립 · 배선 연결 | ASSY-01 4,000원/EA + ASSY-02 2,000원/EA (둘 다) | 36,000 |
| 코팅 · 마스킹 | POST-03 1,400원/EA + POST-04 1,000원/EA (둘 다) | 14,400 |
| 특수 분할 · 세척 | POST-02 1,000원/EA + POST-05 — **요율 없음**: 금액 null · `UNKNOWN_RATE` · "요율 미정 (post.wash)" → `unknown_lines` 에 들어 SMT 합계 미정 | 6,000 + 미정 |
| 개별 맞춤 포장 | 머리 `packing_mode` STANDARD → **CUSTOM**. 표준 포장 줄(PACK-01 · 02)은 꺼진 채 — 비용 줄이 없다 | 0 |
| 질소 리플로우 | 머리 `reflow_atmosphere` AIR → N2, SMT-M03 "MAX(6 EA × 1,500원, 최소 50,000원)" | 50,000 |

- 켠 줄 = 수량 × 단가 × 세트 수, 끈 줄 = 0원 · "선택 안 함". **끈 줄에도 단가가 실려 온다** — 관리자가 "골랐다면 얼마"를 낼 수 있다(세척 · 질소 · 지그만 예외: 세척은 요율 없음, 질소는 식이 MAX(…, 최소), 지그는 꺼져 있으면 단가가 안 온다).
- 합계는 간접비 8% · 기업이윤 10% · 부가세 10% 를 거친다 — 프로그램 입력 18,000원 → 최종합계 +23,523원(2,336,182 → 2,359,705).
- smteyes 화면의 결함 넷은 12.2 에 적었다(문구 "비용은 별도 견적" · 특수 분할이 카드에 없음 · 카드 금액의 질소/지그 · 포장 체크를 껐을 때).

**카드 수정(2026-12-04)** — `smt-addons.ts` 를 실측 규칙으로 다시 썼다.

| | 전 | 뒤 |
|---|---|---|
| 세척 | 요율이 없어 "알 수 없음" | 금액이 비고 `UNKNOWN_RATE` 면 선택(금액 미정), 0원에 설명뿐이면 선택 안 함 — "알 수 없음" 상태를 없앴다 |
| 개별 맞춤 포장 | 포장 줄(PACK-01 · 02)이 켜졌는가로 봄 — **반대로 읽었다** | 머리의 `packing_mode=CUSTOM` 이면 선택("고객 지정 포장 — 표준 포장 줄은 꺼지고 비용은 따로 정한다"). 체크가 꺼졌는데 포장 줄이 켜져 있으면 그 금액을 세고 알린다 |
| X-ray · FCT | 두 줄을 한 체크로만 | "둘 중 하나 — X-ray" 처럼 무엇을 골랐는지, 딸린 줄 지그 제작비(JIG-01 — SMT 조립에 든 금액이라 카드 금액에서 뺀다) |
| 카드 문구 | smteyes 문구("비용은 별도 견적") 그대로 | "고른 작업은 단가 × 세트 수로 계산돼 합계에 듭니다 — smteyes 문구와 달리 금액이 붙습니다" |

질소 리플로우는 지금처럼 SMT 조립 묶음으로 세고 이 카드 금액에서 뺀다(smteyes 는 두 번 센다 — 따라 하지 않는다). 검토서의 "검사 · 추가 공정" 비고도 같이 고쳤다. 확인: 받은 견적서 넷으로 `.tmp/smteyes/try-addons2.ts`, e2e `admin-smt`(견본의 세척 = 선택 안 함).

**관리자 반영 — 방향(사용자 "나머지 권장 진행")**

| | |
|---|---|
| 하는 것 | **관리자 확정에 반영**: 카드에서 작업을 켜면 금액 기본값(단가 × 세트 수, 고칠 수 있음)이 들어가고 확정(§9 `lineAmounts`)으로 저장 — 간접비 · 이윤 · 부가세까지 다시 계산되고 SmartSMT · 고객 견적관리에 확정 금액으로 보인다. SmartSMT 개발이 필요 없다 |
| 언제 | 걷어낸 수정 · 확정 화면을 다시 넣을 때 — BOM 단가를 확정으로 가져오기(12.18 의 3단계)와 **같은 저장 틀**([임시 저장] · [확정])이라 묶어서 한다. → **같은 날 했다(12.21)** |
| 그때 고칠 것 | ① 확정 견적서의 줄 설명 — 지금 `applySmartsmtReview` 는 금액만 바꿔 "선택 안 함" 글이 남는다(식을 "1회/EA × 단가 × N EA (담당자 적용)"처럼 고쳐 써야 우리 카드와 smteyes 가 고른 것으로 읽는다) ② 세척 · 질소 · 지그는 금액을 직접 넣는다 ③ 개별 맞춤 포장 · 질소는 줄이 아니라 머리 값(`packing_mode` · `reflow_atmosphere`)이다 — 확정 견적서에서 머리도 같이 고칠지 정한다 |
| 한계 | smteyes 화면의 체크는 그대로다(금액만 확정 견적으로 반영). 체크까지 맞추려면 SmartSMT 가 선택 변경 API 를 열어야 한다(12.4) |

> ⚠ 실측 중 일어난 일 — 켠 체크를 다 끄는 도중(14:52 KST 무렵) smteyes 서버에서 **주문 세션과 로그인 세션이 함께 사라졌다**(`세션이 없거나 만료되었습니다` · `NOT_LOGGED_IN`). 탭의 체크는 처음 상태(육안 검사만)로 돌아갔지만 합계가 "—"이다. 원인은 확인하지 못했다 — 로그인까지 같이 풀린 것으로 보아 서버 재시작으로 보이나, 체크 조작이 원인일 가능성을 배제하지 못한다. 저장 · 견적 요청을 누르지 않았으므로 samplepcb 에 보관된 의뢰는 그대로다 — 다시 로그인해 내 의뢰 목록에서 열면 보관된 상태로 돌아온다. 되돌린 뒤의 견적서(특히 포장 체크를 껐을 때)는 그래서 재지 못했다.

### 12.20 두 화면 재대조 · 요청 추림 — 전달 문서 요청 판 0.7 · 물음 판 0.3 (2026-12-04)

사용자 "요청할 것이 너무 복잡하다 — 두 탭을 다시 정밀하게 비교 · 실측해서 꼭 고쳐야 할 것만". 판 0.1(63건)을 물리고 7건으로 줄였다(판 0.2). 이어서 사용자 "수삽 건은 물어보는 게 좋겠다 — 물어볼 문서를 하나 더" → **요청(4건)과 물음(3건) 두 문서로 나눴다**(요청 판 0.3 · 물음 판 0.1). 이어 통합 견적서 이름 건을 뺐고(요청 판 0.4) — 사용자 "API 가 잘못된 게 아니면 패스" — 끝으로 사용자 "남은 3건도 API 데이터 누락이 맞는가"에 견적서 전체를 키 · 값으로 훑고 API 문서와 맞춰(`.tmp/smteyes/cmp-missing.cjs`) **P03/P04 는 누락이 아니라 입력 칸이 빈 것**임을 확인해 물음(Q4)으로 옮겼다(요청 판 0.5 · 물음 판 0.2).

**잰 것** — Aside 의 두 탭: smteyes 주문 `003a1d926598`(MULTI_MAIN_REV0, 6세트) ↔ dev 서버 관리자 견적 20(`Q-261204-151921-003a1d`, 판 13).
주문 화면 카드 8개 · 분석 결과 · 확인 필요 탭 · PCBA Details · 예상 견적(통합 견적서 38줄)을 읽어 줄마다 맞췄고(열고 닫기만 — 체크 · 저장 · 견적 요청 · 검토서는 누르지 않았다),
보관된 견적서를 SmartSMT 에서 다시 읽은 견적서(15:23)와 견줬다(견적번호 · 시각만 다름). BOM 원본(`MULTI_MAIN_REV0.4_BOM_260812.xlsx`, 44,210바이트 — 견적서의 파일 크기와 같다) · 좌표 파일 · 우리 BOM 견적 1741 과도 REF 로 짝지었다.
dev 서버의 받은 견적 15건도 같은 칸으로 셌다. 도구: `.tmp/smteyes/b-*.js`(Aside) · `cmp-analyze.cjs` · `cmp-bom.cjs`.

**결과 — 두 화면의 금액은 원 단위까지 같다**: 부품 561,597 · SMT 미정 + 1,110,000(실장 243,108 · 작업 준비 675,000 · 그 밖 191,892) · 메탈마스크 0 · 수삽 100,500 · 추가 작업 0 · 배송 5,000 · 간접비 96,840 · 기업이윤 130,734 → 공급가액 2,004,671 · 부가세 200,467 · 최종합계 2,205,138.
smteyes 에만 있는 값: 수삽 부품별 핀 수 · 승인 대체품(LF1 · LF3 · T3) · 전체 핀 수(1,408핀) · 유효기간(2027-01-04). 가격 없음은 양쪽 36종.

**실은 6건** — 번호는 문서의 것(요청 1~2 · 물음 Q1~Q4)

| 문서 · 번호 | 무엇 | 실측 |
|---|---|---|
| 물음 Q1 | 릴 연장 · 실장 점수에 수삽 줄 — 의도한 계산인지 묻는다(릴 수가 무엇을 세는지 · 실장 점수 · 검색 제외 줄 · 머리 `reel_extension_count`) | 부품 141줄 = SMT 115 + 수삽 10 + NC 15 + PCB 행 1. `SMT-P06` 125릴 = 115 + 10 → 50,000원 과다. `points_per_pcba` 621 = 609 + 12(샘플 최소작업비에 묻힘). 판 11 주문 `8f02810503a5` 는 45 = SMT 19 + 수삽 10 + 검색 제외 16 |
| 물음 Q4 | 피더 작업비 · 사급 컷테이프가 늘 미정 — 누가 넣는 값인지 묻는다. API 문서의 견적 조건 칸: `feeder_slots` "장비에 실제로 건 피더 슬롯 수, null = 미지정" · `cut_tape_types` "0 = 없음, null = 미정" — **문서대로 동작한 것**이다 | SMT 줄이 있는 받은 견적 **7건 모두**(판 9 다섯 · 11 · 13) `unknown_lines` = `SMT-P03` · `SMT-P04`, `total` null. `feeder_slots` · `cut_tape_types` null, 요율은 있음(슬롯당 500원 · 종당 2,000원). 세척(`post.wash` null)도 같은 종류 |
| 요청 1 | 수삽 부품별 핀 수 — API 문서에 없는 칸(`breakdown` 은 소형 칩 줄의 크기별 쪼갬). `/api/parts/placement` 에는 부품별 `pin_count` · `thru_pad_count` 가 있다(우리 토큰으로는 못 읽는다) | smteyes 10줄 합 67핀 ↔ `POST-01` 의 `refs` · `breakdown` 빈 배열, `hand_solder_pins` null |
| 요청 2 | 대체품의 **고객 승인 여부**만 — 원래 품번은 우리 BOM 견적에 있다(`sourceRow.inputPartNumber` ACM2520-301-2P ↔ 행의 `mpn` ACM2520-301-2P-T002). 견적서에는 원래 품번 · 승인 낱말이 0회 | smteyes "LF1, LF3, T3 (2종 고객 승인)" ↔ 부품 줄에는 바뀐 품번만(`match` REVIEW) |
| 물음 Q2 | 메탈마스크 안 시킨 SMT 주문 — 누가 준비하나 | `STN-01` "미적용" 0원 · 머리 TURNKEY · 2 · 통합 견적서 "고객 제공" · 검토서 "제조 대행 2 SET". 시킨 주문은 240,000원 |
| 물음 Q3 | 견적 요청 뒤 BOM 견적은 누가 고치나 | 12.18 의 품목 확인이 dev 서버에 올라가 있다 — 물음 셋(요청 뒤 smteyes 수정 여부 · 다시 올리면 번호 · 덮어쓰기) |

**판 0.1 에서 뺀 것과 까닭**

| 뺀 것 | 까닭 |
|---|---|
| 품번 잘림(A-4) | **우리 BOM 엔진 문제였다**(12.2 「우리 쪽」으로 옮김). 문서 6장에 "samplepcb 가 고칠 것"으로 한 줄만 알린다 |
| P2 `_NI`(A-5) · CON1 수삽(A-10) | 고객 파일이 그렇다 — BOM 과 CPL 이 다르고, CON1 은 BOM 의 수삽 구획에 있다(12.2 「고객 데이터」로 옮김) |
| 가격 없음 건수(A-7) · 부품 금액 미정 표시(A-8) | `uncosted_count` 는 우리 BOM 견적 값이고, smteyes 「확인 필요」 탭에 "가격 없음 36종"이 나온다 |
| QFN · BGA `refs`(A-6) | 피치 미확인 REF 의 합집합이 두 줄에 실린 것 — 금액 영향이 확인되지 않는다 |
| 개별 맞춤 포장 켰다 끄기(A-12) | 재지 못했다(체크를 눌러야 한다) |
| 견적서에 실을 값 B-1~B-16 중 14건 | 견적 줄 · 머리로 읽어 내고 있거나(추가 작업 선택 · BOM 행 짝), 확정에 필요하지 않다(검토서 PDF · 그림 · 거버 실측 · 면별 점수 · 유효기간 · `fx_at` …) |
| API C-1 · C-2 | 추가 작업 적용 · 부품 단가 반영은 우리 확정(§9)으로 한다(12.18 3단계 · 12.19) — SmartSMT API 없이 된다 |
| 화면 · 검토서 표기 D-1~D-19 전부 | 금액은 맞고 표기만 다르다. 통합 견적서 머리 이름 "NM-CTRL-V2"(D-3)도 뺐다 — 견적서의 `title` 은 맞고(MULTI_MAIN_REV0), smteyes 화면 스크립트에 고정 값으로 박혀 있는 것(12-01 번들 `.tmp/smt-ui/bundle.txt` 에 상수 1회, 공급자 정보 상수 옆 — 전화 `02-123-4567` 도 같은 자리에 박혀 있다)이라 API 문제가 아니다 |
| 물음 Q-1~Q-13 | 짐작으로 맞춘 규칙이 실견적과 맞아 돌아간다 — 틀린 것이 드러나면 그때 묻는다. 세션 소실(Q-13)은 다시 나면 묻는다 |

Q1 의 답이 "의도한 계산"이면 SMT 조립 카드의 알림(릴 연장 · 실장 점수에 수삽 — `smt-assembly.ts`)을 내린다. 그때까지 관리자 화면은 SmartSMT 금액(125릴 625,000원)을 그대로 보이고 알림만 띄운다.

**마무리 — 두 문서를 각각 머리말 + 표 하나로**(요청 판 0.7 · 물음 판 0.3, 한 화면씩. 사용자 "대조 결과는 요청이 아닌데 왜 넣었나" · "간단 명료한지 다시 검토"). 문서에서 뺀 것: 대조 결과 장 · 한눈에 표 · 「samplepcb 가 고칠 것」(요청이 아니다), Q1 의 딸린 물음(검색 제외 줄을 릴로 세는지 · 머리 `reel_extension_count` 0 · 판 11 주문 근거), Q4 의 딸린 물음(슬롯 수를 SMT 부품 종수로 잡는 제안 · 세척 요율 `post.wash` null). 답이 오면 그때 이어서 묻는다 — 근거는 이 절과 12.2 에 있다.

**우리 쪽 할 일(미착수)** — ① 관리자 부품 카드에 대체품(원래 품번 → 선정 품번)을 우리 BOM 견적으로 표시: `partsBom` 행에 원래 품번(`sourceRow.inputPartNumber`)을 싣고 "승인 대체품 — 견적서에 칸이 없어…" 문구를 바꾼다(승인 여부는 요청 2 가 오면) ② sp-engine 품번 추출(12.2 「우리 쪽」) ③ ~~Q4 의 답이 "samplepcb 담당자가 넣는다"면 확정 화면을 다시 넣을 때 P03 · P04 금액 입력을 기본 흐름으로~~ → 확정 화면을 다시 넣었다(12.21): P03 · P04 는 「견적 확정」 패널이 "금액이 비어 있는 항목"으로 알리고 표에서 금액을 넣는다. 답이 "SmartSMT 가 넣는다"면 그대로 두면 된다.

뺀 것은 12.2 · 12.4 에 그대로 남긴다(우리 기록). SmartSMT 가 7건을 반영하면 실견적으로 다시 확인하고 이 표에서 지운다.

### 12.21 견적 확정 화면 복원 · 추가 작업 체크 · BOM 단가 가져오기 (2026-12-04 구현)

**물음(사용자)** — "추가 작업 · 검사 화면이 smt 처럼 동작하게 구현된 게 맞는가." → 아니었다(목록 · 금액만 같고 켜고 끄지 못했다). "구현에 문제가 없다면 진행."
세 가지가 같은 저장 틀(§9 의 [임시 저장] · [확정])이라 한 번에 했다: ① 걷어낸 수정 · 확정 화면 복원 ② 추가 작업을 smteyes 처럼 켜고 끄기(12.19 의 방향) ③ BOM 단가를 확정으로 가져오기(12.18 의 3단계).
**DB · API 주소는 그대로**다(저장은 전부터 있던 `PUT …/review`) — 운영은 API · 웹 재배포만.

| | |
|---|---|
| 입력 상태 한 벌 | `smt-review-draft.ts` `useSmtReviewDraft` — 걷어내기 전 `SmtQuoteSheet` 가 안에 들고 있던 입력(글자 · 계산 · 변경 감지 · 저장)을 화면(`SmtQuotePage`)이 한 벌 들고 내려 준다. 표 · 추가 작업 카드 · BOM 단가 가져오기가 **같은 칸**을 고친다(줄 `line:코드` · 블록 `block:이름` · 부품 줄 `part:번호:qty/price`). 계산은 계약 `computeSmartsmtSheet` 그대로 |
| 「견적 확정」 패널 | `SmtReviewPanel.vue` — 오른쪽 패널 맨 위(분석 결과보다 위 — 스크롤을 따라온다). 상태(고치지 않음 · 임시 저장 · 확정) · 공급가액/부가세/최종합계를 **SmartSMT 금액 ↔ 확정 금액** 두 줄로 · 금액이 비어 있는 항목 · [견적서 표] [되돌리기] [임시 저장] [확정]. smteyes 오른쪽 패널처럼 왼쪽에서 체크를 켜면 여기 합계가 바로 바뀐다. 아래 「분석 결과」의 금액은 받은 견적서 값 그대로다 |
| 「견적 확정」 표 | `SmtQuoteSheet.vue` · `SmtPartLines.vue`(커밋 `4817fd214` 의 것을 되살림) — 카드 묶음 아래. 머리(상태 · 확정 합계)만 보이고 [상세보기]로 편다. 내용은 §9.2 · §9.6 그대로(줄마다 SmartSMT 금액 · 확정 금액 칸, 소계, 간접비 · 기업이윤 자동, 부품 줄의 수량 · 단가, 고객 안내 글). 단추는 패널과 같은 것(`SmtReviewActions.vue`) |
| 추가 작업 · 검사 카드 | 작업마다 **체크**(smteyes 의 체크 10개). 값은 확정의 줄 금액이다 — **0 보다 크면 켠 것, 0 이면 끈 것, 넣지 않았으면 받은 그대로**(`readSmtAddons(envelope, lineAmounts)`). 켜면 그 줄에 기본 금액을 넣고(받은 견적서에서 켜져 있던 줄은 넣은 금액을 지워 받은 값으로), 끄면 0원(받은 견적서에서 켜져 있던 줄) 또는 넣은 금액을 지운다(`smtAddonTogglePatch`). 켠 줄 옆의 금액 칸은 표의 그 줄 칸과 같은 칸이다. X-ray · FCT 는 라디오(둘 중 하나 — 켜면 받은 선택, 없으면 X-ray) + 딸린 체크 「지그 제작비」. 머리에 "담당자 변경 N", 고친 작업에 "고침" |
| 기본 금액 | 계약 `smartsmtAddonDefault(envelope, code)` — 견적서에 실려 온 단가 · 요율로 SmartSMT 와 같은 식: 수량 × 단가 × 세트 수(`quote.quantity`), 질소 `MAX(세트 수 × reflow.nitrogen_per_ea, reflow.nitrogen_minimum)`, 지그 `tooling.fixture_unit_price` × 1 SET. **요율이 없으면 null**(세척 `post.wash`, 요율 표가 없는 옛 견적서) — 금액 칸이 "금액 입력"으로 비어 뜨고 넣어야 켜진다 |
| 확정 견적서 | `applySmartsmtReview` — 추가 작업 줄(`SMARTSMT_ADDON_LINE_CODES` 15개)을 금액으로 켜거나 껐으면(0 ↔ 금액, 금액 없이 켜져 온 세척에 금액) **식도 바꾼다**: 켠 줄은 기본 금액과 같으면 SmartSMT 의 식, 다르면 "담당자 확정 금액", 끈 줄은 "선택 안 함". `per_pcba_amount` 를 맞추고 지그는 `count` 1 · `unit_price`. 12.19 의 「그때 고칠 것」 ① — SmartSMT 통합 견적서에 "선택 안 함 · 18,000원"으로 나오지 않게. 추가 작업이 아닌 줄 · 금액만 고친 줄의 식은 전처럼 건드리지 않는다 |
| BOM 단가 가져오기 | 「부품 구매」 카드의 「확정 금액 — 부품 줄」 줄: "BOM 견적과 다른 줄 N줄(가격이 붙은 줄 a · 수량 · 단가가 바뀐 줄 b)" + [부품 줄 열기] [BOM 단가 가져오기]. `smt-parts.ts` `readSmtBomPriceImports` 가 BOM 견적의 지금 값(행의 주문 수량 · 선정 구매 조건의 원화 단가)이 견적서 부품 줄과 다른 줄을 찾고, 누르면 확정의 부품 줄(§9.6 `partLines`)에 넣고 표의 부품 줄을 편다. **사지 않는 줄(NC · 검색 제외 · 수량 0)은 BOM 에 가격이 있어도 가져오지 않는다**(SmartSMT 가 부품비에서 뺀 줄). 견적서와 같은 칸은 비워 둔다. 단가 칸은 소수 여섯째 자리까지 받게 넓혔다(BOM 의 원화 단가가 그렇다 — 0.808452) |
| 왜 다른 줄만 | 받은 견적서의 부품 줄은 견적서를 만들 때의 BOM 견적 값이다 — 실견적(견적 20 ↔ BOM 1741) 141줄 대조: 가격 있는 89줄이 수량 · 단가 모두 소수 자리까지 같고, 다른 것은 NC 10줄(견적서 수량 0, BOM 에는 가격)뿐. 그래서 "다르다" = 견적서를 만든 뒤 BOM 에서 바뀐 것이다 |
| 바꿀 수 없는 것 | **육안 검사**(0원 줄 — 금액으로 가를 수 없다) · **개별 맞춤 포장**(줄이 아니라 머리 `packing_mode` — 비용 줄이 없다)은 체크가 잠겨 있다(smteyes 주문에서만 바뀐다). 포장비를 받으려면 표의 포장 줄(PACK-01 · 02)에 금액을 넣는다 |
| 한계 | ① smteyes 주문의 체크는 그대로다 — 금액만 확정 견적으로 간다(체크까지 맞추려면 SmartSMT 가 선택 변경 API 를 열어야 한다, 12.4 — 전달 문서에서는 뺐다) ② 확정 견적서의 **머리 값**(`reflow_atmosphere` · `packing_mode` · `fixture_quantity`)은 받은 값 그대로 둔다 — 질소를 금액으로 켜도 머리는 AIR 다(12.19 의 ③: 줄 금액 · 식만 맞추기로) ③ 주문 내용 카드의 나머지(SMT 조립 · 분석 결과 …)는 받은 견적서를 보인다 — 지그 · 질소를 켜도 SMT 조립 카드의 금액은 그대로이고 「견적 확정」 패널 · 표에서 바뀐다 ④ 양산(`volume_factor`)에서 추가 작업 금액이 어떻게 줄어드는지는 재지 않았다 — 기본 금액은 칸에서 고칠 수 있다 |
| 확인 — 실견적 | `.tmp/smteyes/try-addon-toggle.ts`: 12.19 에서 받은 견적서 넷으로, 바탕 견적서에 **관리자 체크를 넣어 계산한 합계 = smteyes 가 같은 체크로 낸 합계**(고치지 않음 2,336,182 · 프로그램 입력 2,359,705 · 전부(X-ray) 2,592,838 · 전부(FCT + 지그) 2,927,378 — 넷 다 원 단위까지 같다). 확정 견적서의 켠 줄 11개도 smteyes 가 낸 줄과 금액 · 식이 같다 |
| 시험 | 단위 `smartsmt-review.test.ts`(기본 금액 · 확정 견적서의 식 3건 추가, 26). e2e `admin-smt` 14건 — ⑧ 판 9 견적: 패널 · 표로 빈 금액 채우기 → 임시 저장 → 새로 불러오기 → 확정 → 예상 견적 · 검토서 · 목록의 확정 합계 → 되돌리기, 부품 줄 수량 · 단가. 새 시험 「추가 작업 · 검사」: 체크마다 패널 합계, 금액 칸, X-ray ↔ FCT, 지그, 요율 없는 세척, 임시 저장 뒤 다시 읽기, 확정 뒤 **읽기 주소의 확정 견적서**(줄의 식). ⑦ BOM 연결: 부품을 고른 뒤 [BOM 단가 가져오기] → 부품 줄 · 저장된 `partLines`. 견본 견적서 옵션 `addons`(X-ray · FCT 줄 + 질소 · 지그 요율). 회귀 e2e `smt-order-data` · SmartSMT 단위 205건 통과 |

**구현하며 본 것**

- 키트 `SectionCard` 는 `#notice` 슬롯이 있는지를 **처음 한 번만** 본다(`useSlots()` 를 computed 로 읽는다 — 슬롯은 반응형이 아니다). `<template v-if="…" #notice>` 로 나중에 생기는 띠는 그려지지 않는다 → 슬롯은 늘 두고 안에서 가린다(`SmtReviewPanel.vue`).
- 오른쪽 패널(`aside`)을 세로 flex 로 바꾸면 카드가 **잘린다**(`max-h-svh` 안에서 카드가 줄어들고 `SectionCard` 가 `overflow-hidden`) → `*:shrink-0`.
- 추가 작업 표는 칸이 `whitespace-nowrap` 이라 금액 칸이 카드 밖으로 밀린다 → 견적 줄 칸에 `whitespace-normal`.

### 12.22 SmartSMT 회신 — 「API 추가 사항 0.2」(견적서 버전 "14") · 확인 (2026-12-04)

요청 판 0.7(12.20)에 SmartSMT 가 "처리했다"며 `2026-12-03_smartSMT_API_추가사항.xlsx`(문서 판 0.2, 2026-12-04 — `.tmp/smt-sync/`)를 보냈다.

| 칸 | 자리 | 내용 | 우리 요청과 |
|---|---|---|---|
| `pins_by_ref` | 견적 줄(`quote.lines`) — 수삽 줄 `POST-01` 에만 값, 그 밖은 빈 목록. 버전 "14" | `[{ ref, pins }]` — PCBA 1세트당 그 부품의 핀 수. `pins` null = 담당자가 수삽으로 정했으나 핀 수 모름. **합계는 줄의 `count` 가 기준**(담당자가 핀 수를 고친 견적서는 목록의 합과 다를 수 있다) | 요청 1 그대로 |
| `substitute` | 부품 줄(`PARTS.detail.lines`). 버전 "14" | `"APPLIED"` BOM 견적에서 대체품으로 바뀐 부품 · `"STAFF_EDIT"` 담당자가 대체품으로 정한 부품 · `""` 대체품 아님 | 요청 2 는 **고객 승인 여부**였다 — 답은 "칸 없음(고객 승인 절차 없음, 최종 견적은 담당자 확인)". 대체품인지만 온다 |
| `send_stage` | 견적서 맨 위. 버전 "13" | `"REQUESTED"` 고객이 요청한 견적 · `"REVIEWING"` CPL 없는 주문의 자동 전달(금액 미확정, `handoff` 묶음과 함께). 가져오기(`/api/pricing/envelope`) 응답에는 없다 | 요청하지 않은 것 |
| 서명 | | `handoff` 가 든 견적서는 버전 "8"~"12" 에서 서명이 안 맞았다(DIFFERENT) → "13" 부터 맞는다 | 우리는 견적서 서명을 검사하지 않는다 |
| `quote.checks.placement_mark_not_applied` | | 2026-12-02 부터 늘 빈 배열 | 받는 쪽 변경 없음 |

**확인 ① — 2026-12-04 16:58 · 16:59 KST: 아직 반영 전**

| 본 것 | 결과 |
|---|---|
| SmartSMT 의 지금 견적서 — `GET {smteyes}/api/pricing/envelope?orderId=003a1d926598`(우리 토큰, 저장 안 함 — `.tmp/smteyes/check-v14.ts`) | **아직 버전 "13"**. 견적 줄 39줄 어디에도 `pins_by_ref` 칸이 없고(POST-01 은 전처럼 `refs` · `breakdown` 빈 배열), 부품 줄 141줄 어디에도 `substitute` 칸이 없다. 두 번 읽어 같았다(견적번호만 새로 매겨진다). 주문 `56c4b6aaddc0` · `8f02810503a5` 는 세션 만료(404) |
| 개발 서버가 받은 견적 15건(`.tmp/smteyes/b-v14.js`) | 버전 "14" 는 없다. 마지막이 견적 20(버전 "13") — 여기에는 `send_stage: "REQUESTED"` 가 와 있다(문서의 "13" = send_stage 와 맞다). 그 뒤로 받은 견적이 없다 |
| 버전 "14" 모양이 오면 — 실견적에 문서의 칸을 얹어 수신 검증 · 화면 읽기 함수에 넣어 봄(`.tmp/smteyes/try-v14-shape.ts`) | 수신 검증 통과(모르는 칸은 그대로 보관), 합계 같음(2,205,138), 카드 · 견적 확정 표 · 예상 견적 모두 읽힌다 — **받는 쪽은 고칠 것이 없다** |

→ 이때까지는 문서만 왔고 smteyes 서버에는 반영 전이었다.

**확인 ② — 17:14 KST: 반영됐다**(사용자 "새 SMT 견적 올렸다" — smteyes 의 새 주문 `78c74200f339`, 같은 보드 MULTI_MAIN_REV0)

| 본 것 | 결과 |
|---|---|
| 지금 견적서(`check-v14.ts`, 저장 안 함 — 받은 것 `.tmp/smteyes/v14-78c74200f339.json`) | **버전 "14"** |
| `pins_by_ref` | 견적 줄 39줄 모두에 칸이 있고 값은 `POST-01` 에만 — **12개, 합 67 = 줄의 `count` 67Pin**: CON1 2 · CON2 2 · CN3 6 · CN4 4 · CN5 3 · CN8 2 · P1 7 · P2 3 · P3 6 · P5 6 · P6 6 · P4 20. smteyes 수삽 카드에서 읽었던 값(12.20)과 같다. 핀 수 모름(null)은 없다 |
| `substitute` | 부품 줄 141줄 모두에 칸 — `"APPLIED"` 2줄(LF1 · LF3 = ACM2520-301-2P-T002, T3 = BZX384C20-HE3_A08 — 둘 다 `match` REVIEW), 나머지 139줄 `""`. smteyes 의 "승인 대체품 LF1, LF3, T3 (2종)"과 같은 줄이다 |
| `send_stage` | 가져오기 응답이라 없다(문서대로). 보낸 견적서에는 버전 "13" 때부터 왔다(확인 ①의 견적 20) |
| 합계 | 추정 최종합계 2,649,631 = smteyes 화면의 최종합계. 우리 계산(`computeSmartsmtSheet`)도 같다 |
| 우리 수신 · 화면(`.tmp/smteyes/try-v14-real.ts` — 실제 버전 "14" 견적서) | 수신 검증 통과(새 칸이 그대로 남는다) · 수삽 · 부품 구매 · 추가 작업 · SMT 조립 · 분석 결과 · 견적 확정 표 · 예상 견적 모두 읽힌다 |

아직 못 본 것 — **보낸(push) 버전 "14" 견적서**: 17:14 까지 개발 서버가 받은 견적이 없다(새 주문에서 [견적 요청]을 누르면 온다). 수신 기록에는 17:04 에 주문 `003a1d926598` 의 새 견적(`Q-261204-170420-003a1d`)이 받아진 것으로 남아 있는데, 17:13 에 그 주문은 개발 서버에 없었다(견적 20 도 404 — 그 사이 주문이 삭제된 것이다. SMT 주문 삭제는 삭제 기록을 남기지 않아 누가 · 언제인지는 서버 로그로만 알 수 있다).

**관리자 화면 반영(2026-12-04 구현 — 사용자 "진행")** — DB · API 주소 변경 없음(상세 응답의 BOM 행 요약에 칸 하나). 운영은 API · 웹 재배포만.

| | |
|---|---|
| 수삽 카드 — 부품별 핀 수 | `smt-handsolder.ts` 가 `POST-01` 의 `pins_by_ref` 를 REF 로 수삽 부품 줄에 붙인다. 표의 「핀 수」 칸 = 줄의 합(REF 가 여럿이면 아래에 "P3 6 · P5 6 · P6 6"), 바닥에 "합 67핀 — 금액은 견적 줄의 핀 수로 계산". 실견적: CON1 2 … P3, P5, P6 18 · P4 20 — smteyes 수삽 카드와 같다 |
| 수삽 카드 — 알림 | ① **목록의 합 ≠ 견적 줄의 핀 수**(담당자가 핀 수를 고친 견적서 — 금액은 줄의 핀 수가 기준) ② **핀 수 모름**(`pins` null, 또는 수삽 줄인데 목록에 없는 REF) ③ 목록에는 있는데 부품 줄에서 수삽(THT)이 아닌 REF 는 따로 줄을 만들고 "부품 줄의 실장 방식은 SMT — 핀 수 목록에만 있습니다". ① · ② 는 머리의 "확인 N"에 든다 |
| 부품 구매 카드 — 대체품 | `smt-parts.ts` `readSmtPartsBom` 의 `substitutes` — 부품 줄의 `substitute` 가 빈 글자가 아닌 줄. 표: REF · 바뀐 부품 · **원래 품번** · 구분(대체품 적용 / 담당자 수정 — 계약 `SMARTSMT_SUBSTITUTE_LABELS`) · 부품 검색. 머리에 "대체품 N종". 옛 "승인 대체품 — 견적서에 칸이 없어…" 문구는 지웠다 |
| 원래 품번 | 견적서에는 바뀐 품번만 온다 — 우리 BOM 견적 원본의 품번(`sourceRow.inputPartNumber`)을 상세 응답 `partsBom.rows[].inputMpn` 으로 싣고, 지금 품번과 다를 때 보인다(12.17 의 줄 대조가 된 견적만 — 아니면 "BOM 견적이 이어지지 않아 모름") |
| 고객 승인 | **보이지 않는다** — 칸이 없다. 카드에 "고객 승인 여부는 견적서에 오지 않습니다(SmartSMT: 고객 승인 절차가 없고 최종 견적은 담당자가 확인한다) — smteyes 화면의 '고객 승인' 표기를 승인으로 읽지 마세요" |
| 견적 단계 | 상세 머리의 배지 — `send_stage` "REQUESTED" → 「고객 견적 요청」, "REVIEWING" → 「견적 확인 중(자동 전달)」(계약 `SMARTSMT_SEND_STAGE_LABELS`). 칸이 없는 견적서(가져온 것 · 버전 "12" 까지)에는 배지가 없다. **목록에는 아직 없다** — 목록은 견적서를 읽지 않고 표의 열만 쓴다(`sp_smt_quote` 에 열을 더해야 한다) |
| 옛 견적서 | 수삽 "부품별 핀 수는 견적서 버전 14 부터 옵니다", 대체품 "대체품 표시는 견적서 버전 14 부터 옵니다" |
| 확인 | 실견적(버전 "14")을 화면에 끼워 두 카드를 찍음(`.tmp/smt-tools/shot-v14.cjs` · 읽기 `.tmp/smteyes/try-v14-cards.ts`). 단위 — BOM 행의 원래 품번(`smartsmt-parts-bom.test.ts`), SmartSMT 단위 206건. e2e `admin-smt` 14건 — ⑨: 버전 "14" 견본(옵션 `version14`)으로 머리 배지 · 수삽 핀 수 · 대체품(BOM 연결 없음 → "모름"), BOM 연결 시험에서 U1 의 원래 품번, 옛 견적서의 안내 문구 |

**남은 것** — ① 새 주문에서 [견적 요청]을 눌러 **보낸** 견적서(버전 "14" · `send_stage`)가 개발 서버에 오는지 확인 ② 목록의 견적 단계(열 추가 — 마이그레이션) ③ smteyes 화면의 "승인 대체품 … (2종 고객 승인)" 문구는 "고객 승인 절차 없음"이라는 답과 맞지 않는다 — SmartSMT 에 물어볼 만하다.

## 13. PCB · BOM 프로세스와 통합 — SMT 의뢰를 상위 주문으로 (2026-12-05 ~)

**방향(사용자, 2026-12-04)** — "PCB · BOM 프로세스를 살펴보고, SMT 도 파트만 나뉜 것이지 통합적으로 프로세스가 이루어지게 한다."
SMT 의뢰 하나가 PCB · 부품 · SMT 조립 파트로 나뉜 것이므로, PCB · 부품 파트는 **하던 프로세스 그대로**(협력사 견적 → 발주 → 제작 · 조달 → 입고) 타고,
SMT 조립은 **samplepcb 가 직접** 한다. 고객에게는 한 주문이다.

> **12-15 부터 「이행」 카드는 없다** — 「주요 내용」의 묶음마다 서는 진행 줄로 합쳤다(§18). 아래에서 「이행」 카드라고 한 것은 그 진행 줄로 읽는다(하는 일은 같다).

### 13.1 살펴본 것 — 세 축의 지금 (2026-12-04)

| 단계 | PCB | BOM | SMT (13.4 앞) |
|---|---|---|---|
| 견적 | 거버 → `sp_order_spec` + `sp_quote` | 업로드 → `sp_bom_quote` | smteyes → 견적서 수신 `sp_smt_quote` |
| 관리자 확정 | 확정가(`finalPrice`) | 확정가(`confirmedTotal`) · 회신 | 항목별 확정(`sp_smt_review`, §9) |
| 주문 · 결제 | 카트 담기 → 영카트(`ctId`) | 확정 견적 1건 = 카트 1행(`ctId`) | **없음**(견적관리 체크 잠금) |
| 협력사 견적 · 발주 | `sp_pcb_rfq` → `sp_pcb_po`(결제 뒤) | `sp_bom_rfq` → `sp_bom_po`(결제 뒤) | 없음 |
| 제작 · 입고 · 선적 | EQ → 생산 → `sp_pcb_shipment` | 조달 → 입고 → `sp_bom_shipment` | 없음 |
| 고객 배송 · 진행 표시 | 고객 배송 큐 · `/api/order-progress`(pcb) | 같음(bom) | 없음 |

- **부품 파트**만 이어져 있었다 — 견적서 PARTS 블록의 `quote_ref` = 우리 BOM 견적(§12.17, 서비스 계정의 초안이라 RFQ · 발주는 막혀 있다).
- **PCB 파트**는 `source: GERBEREYE` · `quote_ref: null` — 우리 PCB 프로젝트(`sp_order_spec`)와 연결이 없다. 거버 파일과 사양(`pcb_spec_inputs`)은 받아 둔다.
- 메탈마스크는 PCB 트랙의 스텐실 갈래(category `metalmask`)가 이미 있고, SMT 조립은 대응하는 트랙이 없다.
- PCB · BOM 코드는 **한 주문에 트랙이 섞이지 않는다**(D17)는 전제로 짜여 있고, 고객 쪽 일을 자기 카트 줄에 묶어 둔다:
  발주 게이트(`pcb-po.ts` `spec.ctId === null → NOT_ORDERED` · `bom-po.ts` `quote.ctId === null → NOT_PAID`) · 주문 · 배송 큐(`s.ctId` 로 카트 조인) ·
  EQ 고객 확인 · 진행 표시 · 클레임(od → ct → `spec.ctId` + `spec.mbId`). `.ctId` 참조는 PCB 103곳 · BOM 87곳.

### 13.2 결정 (사용자, 2026-12-04 ~ 05)

| | 결정 |
|---|---|
| 구조 | **SMT 의뢰 = 상위 주문.** PCB · 메탈마스크 · 부품은 하위 파트로 기존 트랙을 그대로 타고, SMT 조립만 새 트랙으로 만든다 |
| 결제 단위 | **카트 1행(통합 금액)** — 간접비 · 이윤이 블록별로 나뉘지 않고, 한 주문에 트랙을 섞지 않는 전제(D17)와 부딪치지 않는다 |
| SMT 조립 | **samplepcb 가 직접 한다** — 협력사 포털 · RFQ · 발주 · 송금이 없다. 관리자 단계 전이와 작업 지시만 |
| 자재 도착지 | **samplepcb** — PCB · 부품 트랙의 끝점(입고 확인)이 그대로 조립 시작 조건이 된다. 직송은 만들지 않는다 |
| 결제 뒤 재견적 | 주문된 의뢰는 **확정본을 동결**한다. 수량 · 사양이 바뀌면 새 의뢰로 받는다 |
| 부품 견적 | BOM 견적을 **복제**해 SMT 의뢰 소유로 둔다(서비스 계정의 초안은 smteyes 가 계속 고칠 수 있다 — `/api/svc` 는 초안만 고친다). 시점은 주문이 아니라 **견적서를 받을 때**(13.8) |
| 판매가 | 고객이 내는 금액의 정본은 **SMT 확정 견적서 하나**(카트 1행). ⚠ 13.8 에서 바뀜 — PCB · 부품 금액은 그 트랙의 **확정가**를 읽어 온다(전에는 "하위 트랙의 확정가 칸은 쓰지 않는다"였다) |
| 진행 | 브랜치 `feat/smt-order-flow` 에서 단계별로 |

**단계** — ① 주문 · 결제(13.4, 구현) ② 파트 잇기(13.6, 구현 — PCB 스펙 생성 · BOM 복제 · 하위 발주 게이트에 "상위 SMT 주문 결제" 갈래) ③ SMT 조립 트랙 · 입고 게이트 · 고객 진행 표시(`order-progress` 에 smt) · 고객 배송(13.7, 구현)
④ 클레임 · A/S · 사급 부품 입고. **⚠ 12-05 방향 교정 — 13.8**: PCB · 부품은 견적부터 그 트랙의 메뉴에서 하고, 같은 건이 양쪽 메뉴에 보인다(연계). 자동 가격이 없는 PCB(Advance)가 잦으면 ②의 PCB 연결을 먼저 당긴다.

### 13.3 "하던 대로"의 경계

- **그대로 되는 것**(협력사 쪽) — RFQ → 발주 → EQ · 생산 / 조달 → 선적 → 입고 확인, 송금 원장, 스텐실 갈래. PCB RFQ 는 담기 전 스펙에도 지금 된다(`checkPcbRfqSpecGate`).
- **상위 SMT 주문이 대신해야 하는 것**(고객 쪽) — 발주 게이트(필수) · 입고 뒤 갈 곳(고객 배송 큐 → 조립 대기) · EQ 고객 확인 / BOM 부품 확인 요청 · 진행 표시 · 취소 · 클레임.
  하위 파트는 카트 줄이 없고 고객 견적관리에 보이면 안 된다(따로 주문될 수 있다 — 내부 소유로 만든다).
- 1행 결제라 **부분 취소는 없다** — 전체 취소만.

### 13.4 1단계 — 주문 · 결제 (2026-12-05 구현)

담당자가 확정한 의뢰를 고객이 견적관리에서 주문한다. 부품 BOM 주문(D16 · D17, `lib/bom-order.ts`)과 같은 방식이다.

| | |
|---|---|
| DB | `sp_smt_order.ctId`(카트 줄 번호) · `orderedQuoteId`(담은 견적 — 느슨한 참조) + 색인. 마이그레이션 `20261204230000_smartsmt_order_cart`(추가 전용). 주문 · 결제 상태는 **저장하지 않는다** — 카트 줄로 조인해 읽는다 |
| 결제용 상품 | `sp-smt-assy`("SMT 조립 주문", `g5-db.ts` `SMT_ANCHOR_IT_ID`, 시드 `pnpm --filter api run smartsmt:seed-anchor`) — **무료배송**(`it_sc_type=1`): 확정 합계에 배송 블록이 이미 들어 있다. PHP 사전 `sp_smt_it_ids()` 와 수동 동기 |
| 카트 줄 | 의뢰 하나 = 1행. `io_id = smt-{sp_smt_order.id}`(의뢰마다 고정 — 다시 주문해도 같다) · `io_price` = **확정 합계(`sp_smt_review.total`, 부가세 포함)** · `ct_qty` 1 · 상품명 "SMT 조립 주문 · {의뢰 이름}" · 요약 "공정 PCB · 부품 · 메탈마스크 · SMT · 5세트 · VAT 포함" |
| 주문할 수 있는 의뢰 | 마지막 견적이 **확정**(임시 저장은 아니다) · 합계 > 0 · 원화(통화 칸이 없으면 원화로 본다) · 아직 주문되지 않음. 주문이 취소된 의뢰는 다시 주문할 수 있다(옛 카트 줄은 기록으로 남고 새 줄을 만든다) |
| 고객 API | `GET /api/smt/orders` 에 `orderState`(none · cart · ordered · canceled) · `orderable` · `odId` / `POST /api/smt/orders/order { orderIds }`(여러 건을 한 주문으로 — 못 담은 의뢰는 `failed`, 전부 실패면 409) → 주문서 주소. 본인 의뢰만 |
| **주문된 의뢰의 잠금** | ① 주문한 견적의 확정을 고치거나 되돌릴 수 없다 — `PUT · DELETE …/review` 409 `ORDER_LOCKED`(같은 의뢰의 옛 견적은 잠그지 않는다) ② **새 견적을 받지 않는다** — 전송 `POST /api/smartsmt/quotes` 409 `ORDER_LOCKED`(수신 기록에 남는다) · 가져오기 409 `ORDER_LOCKED`. 같은 견적을 다시 보낸 것은 전처럼 duplicate 200 ③ 주문을 지울 수 없다 — 삭제가 `ordered` 로 건너뛴다. **주문을 취소하면 풀린다**(영카트 카트 줄이 취소 · 삭제 상태). 영카트가 주문을 처리하는 몇 초 동안도 바꾸지 않는다 — 409 `ORDER_PAYING`(§29.10) |
| 카트에만 담긴 의뢰 | 잠그지 않는다 — 확정이 바뀌거나(임시 저장 · 다시 확정 · 되돌리기) 새 견적이 오면 **담아 둔 카트 줄을 뺀다**(`releaseSmtCart` — 옛 금액으로 주문되지 않게). 고객이 다시 담으면 지금 확정 금액으로 담긴다 |
| 코드 | 계약 `smartsmt-shop-order.ts`(상태 · 오류 코드 · 큐) / `lib/smartsmt-shop-order.ts`(담기 `orderSmtOrder` · 상태 `loadSmtShopLinks` · 잠그고 바꾸기 `withSmtOrder` · `changeSmtCart`(§29.10) · 빼기 `releaseSmtCart`) · `lib/smartsmt-payments.ts`(큐) / 라우트 `smt-orders.ts`(고객) · `admin-smt.ts`(관리자) · `smartsmt.ts` `saveSmartsmtQuote`(수신 · 가져오기 공용 잠금) |
| 관리자 — 주문 · 결제 큐 | SMT 모듈 메뉴 「주문·결제」(`/app/admin/smt/orders`, `GET /api/admin/smt/order-payments`) — 영카트 주문 한 건이 한 줄, 탭 전체 · 입금 대기 · 결제 완료 · 완료, 메뉴 배지 = 입금 대기 수. **[입금확인]** 은 통합 주문의 `PATCH /api/admin/orders/status` 를 그대로 쓴다. 취소 · 환불은 통합 주문내역에서 |
| 관리자 — 받은 견적 | 목록 · 상세에 주문 상태 배지(장바구니 담김 · 주문됨 · 입금 대기 / 결제 완료 · 주문 취소). 주문된 견적의 「견적 확정」 패널은 잠기고 "고객이 이 견적으로 주문했습니다 …"를 알린다. 주문된 의뢰는 삭제 체크 · 단추가 잠긴다 |
| 고객 화면(sp-php) | 견적관리 — 확정된 SMT 행의 체크가 열리고 [주문하기]로 주문서에 간다(PCB · 부품 · SMT 는 같은 유형끼리만). 주문된 행은 "주문됨" + [주문내역 보기]. 주문서 · 주문 메일은 건별 줄로 그린다(`sp_custom_row_it_ids_in`). 주문서에 부가세 명세가 뜬다. 주문내역에 [SMT] 탭(SMT 주문이 있는 회원에게만). 장바구니에서는 "SMT 확정 견적" 표지 |
| 배포 | `deploy.sh` 가 마이그레이션 뒤 `smartsmt:seed-anchor` 를 돌린다(있으면 건너뜀) |
| 시험 | 단위 — `smartsmt-shop-order.test.ts` 32 · `smartsmt-payments.test.ts` 6 · 수신 · 가져오기 · 관리자 · 고객 라우트 보강(SmartSMT 관련 279). e2e `smt-order-flow` 6 — 확정 전 거절 → 견적관리에서 주문(카트 1행 · 확정 합계 · 배송비 0 · 실제 주문서 제출) → 잠금(다시 주문 · 확정 · 새 견적 · 삭제) → 큐에서 입금확인 → 카트만 담긴 의뢰의 카트 줄 빼기 → 취소 뒤 풀림. 회귀 `admin-smt` 14 · `smt-order-data` 4 · `smartsmt-sso` 5 |

**운영 반영** — `prisma migrate deploy`(열 2개 + 색인) → `smartsmt:seed-anchor` → API · 웹 · sp-php 재배포. CSS 는 바꾸지 않았다(`G5_CSS_VER` 그대로).

### 13.5 알아 둘 것

- **주문 뒤** — PCB · 부품의 발주 · 입고는 13.6(2단계), 조립 · 고객 배송 · 고객 진행 표시는 13.7(3단계)에서 이었다.
- **smteyes 는 주문 여부를 모른다** — 읽기 주소(§10) 응답에 주문 상태를 싣지 않았다. 주문된 의뢰를 smteyes 에서 다시 [견적 요청] 하면 화면에 `HTTP_409` 만 뜬다.
  SmartSMT 에 알릴 것: 409 `ORDER_LOCKED` 의 뜻, 그리고 원하면 읽기 주소에 주문 상태를 실어 줄 수 있다는 것(전달 문서는 아직 없다).
- 주문된 견적의 금액 입력칸 · 추가 작업 체크는 화면에서 만져지지만 저장되지 않는다(단추가 잠기고 패널이 알린다).
- 주문서의 그 줄 「배송비」 칸은 "선불"로 보인다(코어 표기 — 카트 줄의 `ct_send_cost`). 금액은 0원이다. 계약 · 개발의뢰 줄과 같다.
- 관리자가 통합 주문내역에서 미입금 주문을 **지우면** 카트 줄이 `삭제` 상태로 남는다 — 주문 취소와 같이 풀린 것으로 본다(큐에서는 사라진다).
- 장바구니 화면에서 SMT 줄이 둘 이상이면 코어의 it_id 묶음 때문에 한 줄로 합쳐 보인다(부품 BOM 줄과 같다). 견적관리 → 주문서 길에서는 건별로 보인다.

### 13.6 2단계 — 파트 잇기 (2026-12-05 구현)

> ⚠ **13.8 에서 바뀐 것이 있다** — 파트는 결제 뒤가 아니라 견적서를 받을 때 생기고, 그 Case 에서 확정가도 정한다. 아래는 그때의 기록이다(연결 표 · 사양 옮기기 · 제조 파일 사본 · 발주 게이트는 그대로 쓴다).

결제된 SMT 의뢰의 PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다. 관리자가 SMT 상세의 「이행」 카드에서 파트마다 [Case 만들기]를 누르면
그 트랙의 Case 하나가 생기고, 그 Case 에서 **하던 대로** 협력사 견적 → 발주 → (EQ · 생산) → 선적 → 입고를 한다.

| | |
|---|---|
| 언제 만드나 | **결제(입금 확인) 뒤**, 시킨 공정(`header.processes` — 목록이 없으면 전부)에 한해, 파트마다 한 번. 관리자가 누른다(자동 생성 아님 — 결제 순간에 걸 훅이 없다) |
| 연결 표 | `sp_smt_part`(orderRefId · kind `pcb`·`stencil`·`parts` · refId · quoteRefId, 의뢰 × 종류 유일) — 마이그레이션 `20261205010000_smartsmt_part`(새 표 1개). refId 는 FK 없는 느슨한 참조: 그 트랙에서 Case 를 지우면(스펙 삭제 · 견적 취소) 파트가 없는 것으로 보고 다시 만들 수 있다 |
| PCB · 메탈마스크 | PCB 프로젝트(`sp_quote` + `sp_order_spec`)를 **견적 대기(`rfq`) · 고객 없이(`mbId` null) · 카트 줄 없이** 만든다. 이름 `[SMT] {의뢰 이름}`, 요청사항에 "SMT 의뢰 … 의 파트 — 판매가는 SMT 확정 견적서에" 를 적는다. 자동 견적가는 내지 않는다(`autoPrice` null, `priceVersion` `smt-part`). 메탈마스크는 category `metalMask`(스텐실 갈래) (13.16 에서 Case 를 없앴다가 **§19 에서 되살렸다**) |
| PCB 사양 | 견적서의 사양(`header.user_edits.pcb_spec_inputs`, 없으면 PCB 블록 `price_inputs` + 거버에서 잰 크기)은 거버 앱의 상태 키다 — 프로젝트 키로 옮긴다(`smtPcbSpecOf`: `kindpcb`→`kindPcb` · `goldfingers`→`goldFingers` · `edgerail`→`edgeRail` …, `maxWidth/maxHeight`→`width/length`, `traceSpace` mm→"6/6mil", `minHole`→"0.3mm"). 값은 읽는 글자 그대로(이 사양으로 가격을 내지 않는다). 종류 = `currentKind`(Standard/Advance/Flexible), 수량 = PCB 블록이 센 장 수 → 사양 수량 → 가격 수량 → 세트 수. 메탈마스크는 조립 면과 SET 수뿐 |
| 제조 파일 | 보관한 `gerber_archive` 의 **사본**을 파일서버에 새로 올려 붙인다 — 같은 파일을 가리키면 한쪽(의뢰 · Case)을 지울 때 다른 쪽의 파일까지 사라진다. 가져온(pull) 견적만 있는 의뢰는 파일이 없어 만들 수 없다(`NO_GERBER`) |
| 부품 | 견적서 PARTS 블록의 `quote_ref`(서비스 계정의 BOM 견적, §12.17)를 **복제**한다 — 견적 한 줄 + **고른 시트의 줄만**. 소유자 `smt-order`(회원 아이디가 될 수 없는 모양 — 고객 · 서비스 계정 어디에도 안 보인다), 상태 `reviewing`(RFQ 를 바로 보낼 수 있게), 이름 `[SMT] {의뢰 이름}`. 원본은 손대지 않는다(smteyes 가 계속 고칠 수 있다) |
| 복제하지 않는 것 | 시트 · 후보(`sp_bom_quote_candidate`) · 분석 · 공급사 검색 기록 · 원본 파일 · 확인 기록. 그래서 복제본에서는 **후보 서랍 · 부품 다시 고르기가 안 된다** — 부품을 바꾸려면 협력사 RFQ 회신으로 고른다. 협력사 회신 선정(`selectedRfqItemId`)은 비운다(원본의 RFQ 를 가리킨다) |
| **발주 게이트** | 파트의 Case 는 자기 카트 줄이 없다 → `lib/smartsmt-part-gate.ts` `orderGateCtId(track, 자기 ctId, refId)` 가 **상위 SMT 주문의 카트 줄**을 준다. 고친 곳: PCB `createAdminPcbPo`(발주) · `isPcbOrderLineCanceled`(EQ 전진 · 하위 발주 · 담기 · A/S 의 취소 가드), BOM `createBomPos` · `recoverPoShortage`. 미입금 `NOT_PAID` · 취소 `ORDER_CLOSED` 는 전과 같은 코드다. ⚠ 이 카트 줄은 **읽기 게이트 전용** — 금액 · 요약을 고치는 데 쓰지 않는다(SMT 주문의 줄이다) |
| 스마트 BOM Case | 관리자 상세에 `smtParent`(상위 의뢰 · 주문 상태 · 결제 여부, `orderInfo` 는 null 그대로). 화면: 머리에 "SMT 의뢰 … 의 부품 파트입니다" 안내 + [SMT 견적 열기], [발주서 생성]은 상위 주문이 결제됐을 때 열리고, **「검토·고객 회신」 패널은 감춘다**(고객 회신 · 확정가는 SMT 쪽의 일) · 결제 후 부품 확인 요청 패널도 없다 |
| SMT 상세 | 「이행」 카드(주문된 의뢰에만) — 파트마다 Case 번호 · 진행 한 줄("협력사 견적 N건 · 발주 N건 (생산 중)") · [Case 열기], 없으면 [Case 만들기] 또는 못 만드는 이유. 응답 `data.parts` · `POST /api/admin/smt/orders/:id/parts { kind }` |
| 삭제 | 파트가 있는 의뢰는 지우지 않는다(`in_fulfillment`) — 지우면 그 Case 가 상위 주문을 잃어 발주가 막힌다 |
| 코드 | 계약 `smartsmt-shop-order.ts`(파트 종류 · 이유 · `AdminSmtPart` · `AdminSmtParent`) / `lib/smartsmt-parts.ts`(재료 · 요약 · 만들기) · `lib/smartsmt-part-gate.ts`(게이트 · 상위 의뢰) / 화면 `SmtFulfillmentCard.vue` · `SmartbomCasePage.vue` · `case-po.ts` |
| 시험 | 단위 — `smartsmt-parts.test.ts` 21(사양 옮기기 · 만들 수 있는가 · 만들기 · 경합 · 되돌리기) · `smartsmt-part-gate.test.ts` 6 · 관리자 라우트 보강. API 전체 1,754. e2e `smt-fulfillment` 6 — 결제 전 거절 → PCB · 메탈마스크 · 부품 만들기(고객 · 서비스 계정에 안 보임, 파일 사본, 원본 그대로) → 발주 게이트(미입금 · 취소 · 결제) → 삭제 건너뜀 → 화면. 회귀 `smt-order-flow` · `admin-smt` · `smt-order-data` · `bom-rfq-scope-add` · `pcb-po-selection-guide` |

**운영 반영** — `prisma migrate deploy`(새 표 1개) → API · 웹 재배포. sp-php 변경 없음.

**알아 둘 것**

- **PCB 협력 목록의 자리** — 파트의 스펙은 주문이 없어 「견적」 탭에 남고 "발주할 것"(`todo_po`) · 주문·결제 큐에는 뜨지 않는다. 진행 단계도 12(배송)까지 가지 않는다. SMT 상세의 「이행」 카드가 가는 길이다. PCB Case 화면에는 아직 "SMT 의뢰의 파트" 안내가 없다(이름 `[SMT] …` 과 요청사항으로만 알 수 있다 — 발주를 누르면 서버가 결제를 본다).
- **스마트 BOM 목록** — 복제본은 「견적관리」 검토 중 줄에 `[SMT] …` 이름 · 고객 `smt-order` 로 보인다. 주문·결제 큐에는 뜨지 않는다.
- **복제본을 완료 · 취소하지 말 것** — 관리자가 상태를 `answered`/`closed`/`canceled` 로 바꾸면 그 RFQ 가 닫히고, 취소는 보존 기간 뒤 발주서째 지워진다(서버 가드 없음 — 화면에서 회신 패널만 감췄다).
- **입고 뒤** — PCB 는 입고확인이 끝점(고객 배송 큐에 안 뜬다), BOM 도 같다. 그 신호가 조립을 연다(13.7).
- EQ 고객 확인 · 결제 후 부품 확인 요청처럼 **고객에게 묻는 절차는 파트의 Case 에서 닿지 않는다**(자기 주문이 없다) — 3단계에서도 붙이지 않았다(13.7).
- 주문 전에 PCB 협력사 견적이 필요한 경우(자동 가격이 없는 Advance)는 아직 플랫폼 밖이다 — 파트는 결제 뒤에만 만든다.

### 13.7 3단계 — SMT 조립 · 입고 게이트 · 고객 진행 표시 · 고객 배송 (2026-12-05 구현)

> **단계와 문구는 §23(12-16 · 12-17)이 정본이다** — 자재 검수 → 키팅 → SMT 작업 → 조립 검사 → 배송 준비. 조립을 시키지 않은 의뢰에는 단계가 없고, 한 주문에 의뢰가 여럿이면 모두 끝나야 배송한다.

자재(PCB · 메탈마스크 · 부품)가 samplepcb 에 모이면 직접 조립하고, 조립이 끝나면 고객에게 보낸다. 그사이 고객 주문내역은 SMT 주문의 단계를 보인다.
주문 상태(od)는 배송 전까지 건드리지 않는다(PCB · BOM 과 같은 규칙 — 진행은 파생으로 보인다).

| | |
|---|---|
| 조립 단계 | 의뢰에 직접 적는다 — `sp_smt_order.assemblyStatus`(null 조립 전 · `assembling` 조립 중 · `inspecting` 검사 중 · `done` 조립 완료)와 `assemblyHistory`(`[{from,to,at,by,note,forced}]`, 최근 50건). 마이그레이션 `20261205020000_smartsmt_assembly`(null 허용 칸 2개). 협력 트랙이 없는 우리 손의 일이라 파생할 데가 없다 |
| 전이 | **한 칸씩** 올리고 내린다(실수는 내려서 고친다). `POST /api/admin/smt/orders/:id/assembly { to, force?, note? }` — 계약의 단계 이름은 `none`·`assembling`·`inspecting`·`done`. 읽은 단계 그대로일 때만 쓴다(두 사람이 같이 눌러 두 칸 가는 일을 막는다 → `INVALID_TRANSITION`) |
| 바꿀 수 있는 때 | **결제된 · 아직 배송하지 않은** 주문. 미입금 `NOT_PAID` · 주문 취소 `ORDER_CLOSED` · 배송/완료 뒤 `ORDER_SHIPPED`. 취소 뒤 다시 주문하면 조립 전에서 시작한다(기록은 남는다) |
| 자재 입고 판정 | **따로 적지 않는다** — 파트의 Case 가 자기 트랙에서 한 입고 확인을 읽는다(`lib/smartsmt-materials.ts`). PCB · 메탈마스크 = 최상위 발주(최신 회차)의 관리자향 선적이 입고 확인됨(고객 진행 카드와 같은 판정 — `loadPcbSpecStage`). 부품 = 발주서가 있고 · 모든 발주서가 입고 확인됐고 · 풀리지 않은 공급 부족이 없다(스마트 BOM 고객 배송 게이트와 같은 판정). **시킨 파트만** 센다(견적서의 공정). Case 가 없거나 지워졌으면 '준비 중' 메탈마스크도 같다(§19). Case 가 없는 메탈마스크만 담당자가 적는다(`in_house`) |
| **입고 게이트** | 조립 **시작**(조립 전 → 조립 중)만 자재를 본다 — 시킨 파트가 모두 입고돼야 한다(`MATERIALS_NOT_READY`). 부분 입고처럼 먼저 시작해야 하면 `force: true` + 사유(`NOTE_REQUIRED`) — 기록에 `forced` 로 남는다. 시작한 뒤에는 자재를 다시 묻지 않는다. ~~시킨 파트가 없는 의뢰(조립만)는 게이트가 없다~~ → 고객이 보내는 자재(사급)의 입고도 함께 본다(13.13) |
| 고객 진행 | `/api/order-progress`(목록은 `/batch`)에 **smt 트랙**이 합류한다 — 카트 줄 → 의뢰(주인 대조) → 단계. 계약 `SMT_PROGRESS_STAGES`: `smt_materials` 자재 준비 중 · `smt_materials_ready` 자재 입고 완료 — 조립 대기 · `smt_assembling` SMT 조립 중 · `smt_inspecting` SMT 조립 검사 중 · `smt_assembled` 조립 완료 — 배송 준비 중. 자재 준비 중에는 긴 문구가 파트마다의 단계를 말한다("자재 준비 중 — PCB 생산 중 · 부품 조달 중" — 협력 트랙의 짧은 문구를 그대로 쓴다, 협력사 이름 · 건수는 없다). 시킨 파트가 없으면 "조립 준비 중". 미입금이면 싣지 않고, 배송 · 완료 · 취소 뒤에는 접는다(기존 규칙) |
| 주문내역(PHP) | `extend/sp_order_status.extend.php` — `sp_order_track` 이 `sp-smt-assy` 를 `smt` 로, 스텝퍼 여덟 칸(입금확인 · 입금완료 · 자재 준비 · 자재 입고 · 조립 · 검사 · 조립 완료 · 상품배송 · 배송완료), 단계 설명, 배지 색, 느린 줄 순서표. 상세의 진행 카드는 SMT 주문이면 줄이 하나여도 보인다(긴 문구가 거기에만 있다). CSS `sp_stage_smt_*` · `G5_CSS_VER` 26120501 |
| 고객 배송 | 조립 완료 뒤 「이행」 카드의 [배송 처리] → PCB 고객 배송과 같은 대화상자(통합 주문의 `force-status` '배송' — 방법 · 택배사 · 송장) → [배송 완료 처리]('완료'). **서버 게이트**: SMT 의뢰가 담긴 주문은 조립이 모두 `done` 이어야 배송 · (배송을 건너뛴) 완료가 된다 — 아니면 409 `SMT_ASSEMBLY_INCOMPLETE`(`loadSmtOrderShippingReadiness`, 스마트 BOM 의 입고 게이트와 같은 자리). 알림 메일은 PCB 와 같이 보내지 않는다(통합 주문내역에서 보낸다) |
| 관리자 화면 | 「이행」 카드 — 머리에 "파트 n / m · 입고 n / m", 파트 줄에 [입고 완료] 배지, **SMT 조립 줄**(단계 배지 · 입고 대기 파트 · [조립 시작] → [검사 시작] → [조립 완료] · 자재 전이면 [자재 입고 전 시작…](사유 입력) · [되돌리기] · [배송 처리] · [배송 완료 처리] · 기록 — 12-15 부터 「이력 N건」으로 접어 두고 모두 보인다). 주문 · 결제 큐의 줄에 이행 진행 배지(자재 준비 · 조립 중 …). 상세 응답 `data.assembly` · 파트 `received` · 큐 줄 `progress` |
| 코드 | 계약 `order-progress.ts`(smt 트랙 · 단계) · `smartsmt-shop-order.ts`(조립 단계 · 오류 · `AdminSmtAssembly`) / `lib/smartsmt-materials.ts`(자재) · `lib/smartsmt-assembly.ts`(전이 · 고객 진행 · 배송 게이트) · `lib/order-progress.ts`(합류) · `routes/admin-smt.ts` · `routes/admin-orders.ts`(게이트) / 화면 `SmtFulfillmentCard.vue` · `SmtOrdersPage.vue` |
| 시험 | 단위 — `smartsmt-materials.test.ts` 11 · `smartsmt-assembly.test.ts` 26 · `order-progress.test.ts` 3 · 파트 · 큐 · 관리자 라우트 보강. API 전체 1,808. e2e `smt-assembly` 6 — 결제 전후 → 자재 게이트(발주 · 선적 · 입고 확인) → 한 칸씩 전이 · 기록 → 배송 게이트 → 고객 주문내역(스텝퍼 · 배지 · 카드) → 관리자 화면(조립 완료 → 배송 처리 → 배송 완료, 배송 뒤 잠금). 회귀 `smt-order-flow` · `smt-fulfillment` · `smt-order-data` · `delivery-method` · `status-matrix` |

**운영 반영** — `prisma migrate deploy`(칸 2개) → API · 웹 · sp-php(`extend/` 2 · 테마 2 — CSS 버전을 올렸다).
⚠ 조립 칸 두 개는 2단계 커밋(`21d026a46`)의 스키마에 먼저 들어갔고 마이그레이션은 이 단계에 있다 — 두 단계를 **같이** 배포한다.

**알아 둘 것**

- **주문 상태는 '입금'에 머문다** — 조립 중에도 od 는 그대로다. 통합 주문내역(관리자)의 드로어는 SMT 진행을 보이지 않는다(PCB 진행만 싣는다). SMT 의 진행은 SMT 주문 · 결제 큐와 상세의 「이행」 카드에서 본다.
- ~~**사급 자재(고객이 보내는 PCB · 부품)의 입고는 적지 않는다**~~ → 13.13 에서 적는다(「이행」 카드의 사급 줄). 조립 시작 게이트와 고객 문구가 함께 본다.
- 조립을 시작한 뒤 파트의 Case 에서 A/S 재발주가 생기면 그 파트는 다시 '입고 전'으로 보이지만 조립 단계는 그대로다 — 필요하면 관리자가 내린다.
- 조립 완료 · 검사 통과를 고객에게 따로 알리지 않는다(메일 없음) — 주문내역의 단계로만 보인다.
- EQ 고객 확인 · 결제 후 부품 확인 요청은 여전히 파트의 Case 에서 고객에게 닿지 않는다(13.6) — 물을 일이 생기면 담당자가 직접 연락한다.
- ~~클레임 · A/S(조립 불량 · 재작업)는 4단계다.~~ → 13.14 에서 했다.

### 13.8 재편 — PCB · 스마트 BOM 메뉴와 연계 (2026-12-05 방향 교정 · 구현)

**무엇이 달랐나** — 13.4 ~ 13.7 은 "하던 대로"를 결제 뒤의 발주 · 입고로만 읽었다: PCB · 부품 금액을 SMT 상세의 「견적 확정」에서 손으로 넣고,
결제 뒤에 관리자가 [Case 만들기]를 눌러 파트를 만들고, 그 Case 는 원가만 다뤘다. 사용자 방향(12-05): **PCB 에 하는 일은 PCB 메뉴의 프로세스대로,
BOM 도 그대로** — 견적부터다. SMT 메뉴는 그것을 묶어 보는 통합 창이다. SMT 상세에서 PCB · 부품 금액을 손으로 넣는 방식은 쓰지 않는다.

**결정 (사용자, 2026-12-05)**

| | |
|---|---|
| 연계 | **연계한다** — 같은 건이 PCB · 스마트 BOM 메뉴와 SMT 메뉴 양쪽에 보인다. 자료 · 규칙 · 작업 화면은 하나, 들어가는 문만 둘. [SMT] 표지로 구분하고 링크로 오간다 |
| 값이 정해지는 자리 | PCB = PCB 견적요청(협력사 견적 → 확정가), 부품 = 스마트 BOM 견적관리(검토 → 고객 회신 확정). 그 값이 SMT 합계로 들어온다 |
| 조립비 · 메탈마스크 | SMT 담당자가 확인한다(SmartSMT 계산값이 기본값) |
| 합계 · 결제 | 지금 산식(간접비 · 기업이윤 · 부가세) 유지 + PCB · 부품 금액 자동. 결제는 카트 1행 그대로 |
| 담당자 배정 | 만들지 않는다 — 나중에 파트별 담당자를 나눌 수 있게 구조만 맞춘다(일은 그 파트의 메뉴가 소유) |
| 브랜치 | 폐기하지 않고 그 위에서 고친다 — 카트 1행 · 연결 표 · 결제 게이트 · 입고 판정 · 조립 · 고객 진행 · 배송 게이트는 그대로 쓴다 |

**13.6 · 13.7 에서 바뀐 것**

| 전 | 지금 |
|---|---|
| 파트는 결제 뒤 관리자가 [Case 만들기] | **견적서를 받을 때 자동으로** 만든다(전송 · 가져오기 모두). [Case 만들기]는 그때 못 만든 것(파일 사본 실패 등)의 뒷문 |
| 파트의 Case 는 원가만 · 판매가는 SMT 확정 견적서 하나 | PCB · 부품의 **확정가를 그 Case 에서 정하고**, 그 값이 SMT 견적의 블록 금액이 된다 |
| 부품 복제본은 '검토 중'으로 만들고 「검토·고객 회신」 패널을 감춘다 · 완료하지 말 것 | '요청'으로 만든다. BOM 견적관리에서 [검토 시작] → 협력사 견적 → **고객 회신 확정**이 곧 부품 금액 확정이다(패널을 다시 보인다) |
| 파트가 있는 의뢰는 지우지 않는다 | **발주가 있는** 의뢰만 지우지 않는다. 그 밖에는 파트의 Case 째 지운다 |
| SMT 상세 「견적 확정」에서 PCB · 부품 금액을 넣는다 | 그 두 칸은 잠긴다 — 트랙의 확정가를 보인다. SMT 담당자는 조립비 · 메탈마스크 · 배송 · 추가 작업만 확인하고 보낸다 |

**구현한 것 (1 — 연결을 앞당기고 양쪽에 보이게)**

| | |
|---|---|
| 수신 때 맞추기 | `syncSmtParts`(`lib/smartsmt-parts.ts`) — 견적서 저장 뒤에 부른다(실패해도 수신은 성공). 시킨 공정인데 Case 가 없으면 만든다 · 새 견적과 내용이 같으면 그 견적으로 이어 둔다(`quoteRefId`) · 내용이 달라졌고 **손대지 않은** Case(협력사 견적 · 확정가 · 발주 없음, BOM 은 [검토 시작] 전)면 다시 만든다 · 손댄 Case 는 그대로 두고 `stale`("새 견적과 다름")로 알린다 |
| 내용 견주기 | 파트가 쓰는 내용만 — PCB = 옮긴 사양 · 수량 · 제조 파일 해시, 메탈마스크 = 조립 면 · SET 수 · 해시, 부품 = BOM 견적 번호 · 부품 줄의 자리 · 품명 · 수량. 금액 · 재고는 보지 않는다. 가져온(pull) 견적은 파일이 없어 해시를 견주지 않는다 |
| 다시 만들기 | `POST /api/admin/smt/orders/:id/parts { kind, recreate: true, seen: { refId, quoteRowId } }` — 지금 견적으로 새 Case 를 만든 뒤 옛 Case 를 협력사 견적 · 확정가째 지운다(만들지 못하면 옛 Case 가 남는다, §29.6). 주문된 의뢰 · 발주가 있는 Case 는 안 되고(`IN_PROGRESS`), 화면을 연 뒤나 만드는 사이 의뢰가 바뀌었거나 이미 지금 견적에 맞으면 멈춘다(`CHANGED`, §29.7 · §29.9). 고객이 담아 둔 의뢰도 안 된다(`IN_CART`). 보낸 SMT 견적이 있으면 푼다 |
| [SMT] 표지 | 계약 `AdminSmtTag`(의뢰 · 견적 행 번호 · 의뢰한 고객). 싣는 목록 — PCB: 진행현황 · 견적요청 · 발주·EQ · 송금 · 선적(묶음의 구성원마다), BOM: 견적관리 · 진행현황 · 발주 · 선적. 한 번의 조회(`loadSmtTags`). 고객 칸은 의뢰한 고객의 이름(`lib/pcb-customer` 사전에 SMT 갈래) |
| 출처 거르기 | `origin=all|direct|smt` — PCB 진행현황 · 발주·EQ · 선적, BOM 견적관리(소유자 `smt-order` 로 가른다) · 발주 · 선적 목록. 탭의 건수도 거른 뒤에 센다. SMT 메뉴의 단계 화면이 `smt` 로 부른다(아래 3) |
| 진행현황의 자리 | PCB 진행현황 SQL 이 파트의 스펙을 **상위 SMT 주문의 카트 줄**로 읽는다(`COALESCE(s.ctId, 상위.ctId)`) — 고객이 결제하면 "발주 대기"(`todo_po`)에 뜬다. BOM 목록도 주문 · 결제 단계를 상위 주문으로 읽는다 |
| Case 상세 | PCB Case 에 `smtParent`(BOM 은 13.6 부터) — 머리에 "SMT 의뢰 …(고객) 의 PCB 파트입니다 — 여기서 확정한 가격이 SMT 견적의 PCB 금액이 됩니다" + [SMT 의뢰 열기](`SmtParentNotice.vue`) |
| 오가기 | 표지 · 안내를 누르면 지금 주소를 실어 건너간다 — SMT 상세의 돌아가기는 "PCB 로 돌아가기" · "스마트 BOM 으로 돌아가기", PCB · BOM Case 의 돌아가기는 "SMT 의뢰"(`smt-navigation.ts` `smtCrossQuery` · `safeSmtCrossReturnTo`) |

**구현한 것 (2 — 값은 트랙에서)**

| | |
|---|---|
| 트랙의 금액 | `lib/smartsmt-pricing.ts` `loadSmtTrackPrices` — 저장하지 않고 읽는다. PCB 블록 ← 확정가(`finalPrice`, **부가세 포함**)의 공급가(÷1.1), 부품 블록 ← BOM 견적이 `answered` 일 때의 `confirmedTotal`(부가세 별도). 메탈마스크는 트랙이 정하지 않는다. 상태 `confirmed`·`pending`·`unlinked`(이어진 Case 없음 — 전처럼 직접 넣는다) |
| 계산 | 계약 `applySmartsmtTrackAmounts` — 트랙이 정하는 블록은 트랙의 값만 쓴다(화면이 보낸 값 · 부품 줄 고침은 버린다). 확정 전이면 그 블록은 **금액 없음**이다 — SmartSMT 의 자동 금액으로 대신하지 않는다. 서버(저장)와 화면(미리 보기)이 같은 함수 |
| 견적 보내기 | `PUT /api/admin/smt/quotes/:id/review` 가 의뢰의 지금 견적에 트랙을 끼운다. 트랙이 값을 안 정했으면 409 `TRACK_PRICE_PENDING`("PCB 제작의 확정가가 아직 없습니다 — 그 Case 에서 …"). 저장된 확정에는 그때의 트랙 금액이 박힌다 |
| 값이 바뀌면 | PCB 확정가를 다시 넣으면(가격 등록 · 선정과 함께 등록) 보낸 SMT 견적을 **임시 저장으로 되돌리고** 담아 둔 카트 줄을 뺀다(`unconfirmSmtQuoteOfPart`). 고객이 담았거나 주문한 뒤에는 PCB 확정가를 고칠 수 없다(`IN_CART` · `ALREADY_ORDERED` — 일반 견적과 같은 규칙). BOM 은 회신 확정 뒤에도 **강제 변경**(부품 교체 · 추가 · 제거)으로 검토 중으로 돌아가고 확정 합계가 비워진다 — 그때도, 고객에게 가는 PCB 사양을 고쳤을 때도 푼다(12-22, §27.3) |
| 주문 직전 | 고객 `POST /api/smt/orders/order` 가 박힌 금액과 지금 트랙의 값을 한 번 더 견준다 — 다르면 `NOT_CONFIRMED` |
| 화면 | SMT 상세 오른쪽 패널에 트랙 줄(PCB 제작 · 부품 구매 — 확정/확정 전/연결 없음 · 금액 · [Case 열기]). 견적서 표의 그 두 줄은 입력칸 대신 트랙의 값("확정 전")과 [PCB 확정가] · [BOM 확정가] 표지. 부품이 트랙에 있으면 [BOM 단가 가져오기](12.21)는 뜨지 않는다 |
| 삭제 | 의뢰 삭제가 파트의 Case 를 함께 지운다(`discardSmtParts`). 발주가 있으면 `in_fulfillment` 로 건너뛴다 |
| 시험 | 단위 — `smartsmt-pricing.test.ts` 13 · `smartsmt-parts.test.ts` 31(수신 때 맞추기 · 내용 견주기 · 다시 만들기) · 관리자 · 고객 라우트 보강. API 전체 1,835. e2e `smt-linked` 7(자동 생성 → 표지 · 출처 → 트랙 확정가로 견적 보내기 → 값이 바뀌면 풀림 · 담은 뒤 잠김 → 화면 왕복 → 새 견적 · 다시 만들기 → 삭제). 옛 `smt-fulfillment` 는 전제가 바뀌어 지웠다. `smt-linked` 는 단계 화면(탭 · 거른 목록)도 본다. 회귀 `smt-order-flow` 6 · `smt-assembly` 6 · `smt-order-data` 4 · `admin-smt` 14 · `pcb-po-selection-guide` · `bom-rfq-scope-add` · `delivery-method` · `smartsmt-sso` · `status-matrix`. e2e 도우미 `e2e/helpers/smt.ts` |

**구현한 것 (3 — SMT 메뉴의 단계 화면)**

| | |
|---|---|
| 메뉴 | ~~받은 견적 → **견적**~~ **견적관리**(§15 — 12-15 에 하나로 합쳤다) → 주문·결제 → **발주·EQ** → **선적·입고** → 조립·배송(13.9) → 연동 상태. 단계 화면은 발주·EQ · 선적·입고 둘이다(`/admin/smt/pos` · `logistics`, `SmtTrackPage.vue`) |
| 탭 | ~~견적 = [SMT 견적 \| PCB \| 부품]~~(§15 에서 없앰), 발주·EQ = [PCB \| 부품 \| SMT 확인 요청(13.9)], 선적·입고 = [PCB \| 부품]. 주소의 `track` 이 탭이다. **그 트랙의 목록 화면을 그대로** 띄운다 — PCB 탭은 PCB 진행현황 · 발주·EQ · 선적·배송, 부품 탭은 BOM 견적관리 · 발주 · 선적·배송. 화면 · 규칙을 두 벌 만들지 않는다 |
| SMT 건만 | 단계 화면이 출처를 내려 주면(`provide`) 목록 훅이 요청에 `origin=smt` 를 붙인다(`next/lib/admin-origin.ts` — `useAdminPcbCases` · `useAdminPcbPoWork` · `useAdminPcbShipmentWork` · `useAdminBomQuotes` · `useAdminBomPoCross` · `useAdminBomShipmentCross`). 같은 화면을 그 트랙의 메뉴에서 열면 전부 보인다 |
| SMT 견적 탭 | 견적관리 목록의 탭 — 「견적 보내기 전」(`unsent`, 처음 열림) · 「견적 보냄」(`sent`) · 전체(§15) |
| 돌아가기 | 단계 화면의 탭에서 Case 를 열면 그 Case 의 돌아가기가 "SMT 메뉴"로 그 탭에 온다(PCB). 스마트 BOM 의 목록은 돌아올 주소를 싣지 않아 진행현황으로 간다 — 안내의 [SMT 의뢰 열기]로 돌아온다 |

**운영 반영** — DB 변경 없음(13.7 의 마이그레이션까지). API · 웹. ⚠ 이미 받은 의뢰에는 파트가 없다 — 다음 견적을 받을 때 생기고, 그 전에는 SMT 상세의 [Case 만들기]로 만든다.

**아직 안 한 것**

- ~~메뉴의 나머지(EQ · 조립 · 배송 큐 · 출처 단추) · 고객 확인(EQ)~~ → 13.9 에서 했다.
- ~~BOM 발주 화면의 "발주 대기" 구간 · PCB 주문·결제 큐는 자기 주문이 있는 건만 센다~~ → 13.12: 발주 대기에는 부품 파트를 끼웠고, 주문·결제 큐에는 넣지 않기로 했다.
- ~~부품 복제본에는 후보(다른 공급 조건)가 없다~~ → 13.12: 후보도 옮긴다.
- BOM 회신 확정은 고객 메일을 보내려 하지만 소유자가 회원이 아니라 건너뛴다(`missing_recipient`). 견적서(PDF) 보내기 · 알림은 SMT 쪽의 일로 남는다.
- 메탈마스크는 SMT 담당자가 금액을 확인한다 — PCB 트랙의 메탈마스크 Case 확정가는 SMT 합계에 들어가지 않는다(발주 · 입고용). → ⚠ §19 에서 바뀜: 메탈마스크 Case 의 공급가가 견적 줄 `STN-01` 에 들어간다.
- smteyes 는 여전히 주문 · 견적 상태를 모른다(13.5).

### 13.9 고객 확인 요청 · 조립 · 배송 큐 · 출처 단추 (2026-12-05 구현)

> 「조립·배송」 메뉴는 **「생산·납품」**이 됐다(§23, 12-16) — 탭 · 칸 · 목록의 모양은 거기가 정본이다. 주소(`/admin/smt/assembly`)와 API(`/smt/assembly-queue`)는 그대로다.

13.8 의 남은 것 가운데 "고객에게 묻는 길"과 "조립 담당의 큐"다. 사용자 「이어서 진행」(12-05)에 따라 13.8 보고의 권고대로 정했다 — 아래 결정은 내 판단이다.

**결정 (권고대로 진행)**

| | |
|---|---|
| PCB 제조 확인 | **PCB 트랙의 것을 그대로 쓴다.** 파트의 스펙은 고객이 없어(`mbId` null) 닿지 않던 것을, 의뢰의 주인(`sp_smt_order.ownerMbId`)과 상위 SMT 주문의 카트 줄로 읽게 했다. 화면 · 규칙 · 메일은 PCB 것 그대로 — 고객은 **SMT 주문의 주문내역**에서 답한다 |
| 조립 확인 | 새 표 `sp_smt_eq` — **한 회차형**: 담당자가 적어 보냄(`requested`) → 고객이 항목마다 회신(`answered`) → 담당자가 확인 완료(`closed`). 회신 전에는 취소(`canceled`). 더 물을 것이 있으면 새 요청을 만든다(회차 · 반려 없음) |
| 부품 확인 | 스마트 BOM 의 「결제 후 부품 확인」(D43 · D44)은 **SMT 건에 쓰지 않는다** — 추가 결제가 딸려 있는데 고객이 결제한 것은 SMT 주문 한 줄이고(결정 ①) 결제 뒤에는 금액을 바꾸지 않는다(결정 ④). 대신 같은 표에 주제 `parts` 로 **질문 · 회신만** 한다. 금액이 바뀌어야 하면 새 의뢰다 |
| 조립 게이트 | 끝나지 않은 요청(회신 대기 · 회신 옴)이 있으면 조립 단계를 **올릴 수 없다**(`EQ_OPEN`). 사유를 적으면 먼저 올릴 수 있고 강제로 기록된다(자재 게이트와 같은 방식). 내리는 것은 막지 않는다 |
| 넣지 않은 것 | 회신 기한 · 첨부 파일 · 고객 진행 표시의 새 단계("확인 대기") · 조립 담당자 배정. 필요해지면 더한다 |

**구현한 것 (1 — PCB 제조 확인이 SMT 고객에게)**

| | |
|---|---|
| 주인 판정 | `lib/pcb-eq-review.ts` `isSpecCustomer` — 스펙의 고객, 없으면 그 스펙을 파트로 가진 SMT 의뢰의 주인(`smtPartOwnerMbId`). 결정 · 회신 · 첨부 내려받기가 같은 판정을 쓴다 |
| 목록 | 주문내역(`?odId=`) — 그 주문의 카트 줄에 담긴 SMT 의뢰의 파트 스펙도 싣는다(`loadSmtPartRefsOfOwner`). 마이페이지(`/mine`) — 내 SMT 의뢰의 파트까지. 카트 줄 · 주문 번호는 상위 SMT 주문의 것 |
| 알림 | 관리자 요청 메일이 의뢰의 주인에게, 링크는 SMT 주문의 주문내역으로 |
| 건수 | 고객 사이드바 「제조 확인」 건수(`sp_pcb_eq_open_count`)가 SMT 파트의 요청도 센다 |

**구현한 것 (2 — SMT 확인 요청)**

| | |
|---|---|
| 표 | `sp_smt_eq`(마이그레이션 `20261205030000_smartsmt_eq`) — 의뢰(`orderRefId`, cascade) · 주제(`assembly`\|`parts`) · 상태 · 머리말 · 항목(`[{ question, answer }]`) · 보낸/회신/마친 사람과 시각 · 확인 메모 · 판본. 계약 `schemas/smartsmt-eq.ts` |
| 만들 수 있는 때 | 주문된 의뢰만(`NOT_ORDERED` — 카트에 담기만 한 것 포함) · 취소된 주문은 안 됨(`ORDER_CLOSED`) · 주인을 모르면 안 됨(`NO_OWNER`). 항목 1 ~ 20개 |
| 관리자 API | `GET /api/admin/smt/eqs?tab=`(회신 옴 · 회신 대기 · 끝남 · 전체) · `GET/POST /api/admin/smt/orders/:id/eqs`(`?topic=`) · `POST /api/admin/smt/eqs/:id/close`(`{ note? }` — 회신 없이 마치려면 메모 필수 `NOTE_REQUIRED`) · `POST …/cancel`(회신 전만) |
| 고객 API | `GET /api/smt/eqs?odId=` · `GET /api/smt/eqs/mine?scope=` · `POST /api/smt/eqs/:id/answer`(`{ expectedVersion, answers[] }` — 모든 항목에 한 번만. 남의 것 404 · 항목 수 · 빈 회신 400 · 이미 회신/닫힘/판본 어긋남 409). 보낸 사람 · 확인 메모는 고객에게 주지 않는다 |
| 메일 | 요청 → 고객(`smt_eq_customer_request`), 회신 → 자사(`house` 협력사의 연락 메일, `smt_eq_customer_answer`). 발송 원장에 `refType=smt_order`. 메일의 링크는 화면만 연다 |
| 관리자 화면 | 「고객 확인 요청」 카드(`SmtEqCard.vue`) — SMT 상세의 「견적 확정」 표 아래(12-15 까지는 「이행」 아래, §17 · 주제와 상관없이 모두 · 조립으로 만든다), 스마트 BOM Case(부품 요청만 · 부품으로 만든다 — 「결제 후 부품 확인」 패널 자리). **한 줄에 하나씩** 적으면 줄마다 항목이 된다. 목록은 SMT 「발주·EQ」의 셋째 탭 「SMT 확인 요청」(`SmtEqsPage.vue`, 기본 탭 = 회신 옴) |
| 고객 화면(sp-php) | 주문내역 상세에 「SMT 확인 요청」 구간(`theme/sp-lite/shop/_smt_eq_section.php`, 자리 `#smt-eq-{id}`) — 항목마다 회신을 적고 한 번 더 확인한 뒤 보낸다. 브리지 `spcb/api/smt-eq-answer`(POST 전용 · CSRF · 거절되면 적은 값을 세션에 남긴다). `/shop/eq` 목록에 SMT 요청을 함께 싣고("SMT 조립/부품") 사이드바 · 마이페이지 건수에 더한다(`extend/sp_smt_eq.extend.php`). `G5_CSS_VER` 26120502 |
| 조립 | `AdminSmtAssembly.openEqs` · `moveSmtAssembly` 의 게이트에 `EQ_OPEN`. 「이행」 카드에 "확인 요청 N건 진행 중" 표지, 올리는 단추가 사유를 묻는다 |

**구현한 것 (3 — 조립 · 배송 큐, 출처 단추)**

| | |
|---|---|
| 조립·배송 메뉴 | `/admin/smt/assembly`(`SmtQueuePage.vue`) — 결제된 의뢰를 할 차례로 가른다: 자재 대기 · 조립 대기 · 조립 · 검사 중 · 배송 대기 · 배송함. **저장하지 않고 읽는다**(`lib/smartsmt-queue.ts` — 주문 · 결제 큐의 결제된 지금 줄 + 조립 상태). 기다리는 자재 · 확인 요청 건수를 보인다. 찾는 화면이다 — 조립 단계 · 배송 처리는 SMT 상세의 「이행」 카드에서 한다 |
| API | `GET /api/admin/smt/assembly-queue?tab=` |
| 출처 단추 | PCB 진행현황 · 스마트 BOM 견적관리에 [전체 \| 일반 \| SMT](`OriginFilter.vue`). 고른 값은 주소의 `?origin=` 에 두고 목록 훅이 읽는다(`useListOrigin`). SMT 메뉴의 탭 안에서는 늘 SMT 건만이라 단추가 없다. 발주 · 선적 목록에는 두지 않았다 — 한 화면에 주문 축 탭("발주 대기")이 섞여 있어 그 탭에는 걸리지 않는다 |

**시험** — 단위: `smartsmt-eq.test.ts` 19 · `routes/smt-eqs.test.ts` 25 · `pcb-eq-smt-owner.test.ts` 6 · `smartsmt-queue.test.ts` 2 · `smartsmt-assembly.test.ts` 27(`EQ_OPEN`) · `smartsmt-part-gate.test.ts` 8 · `admin-smt.test.ts` 97. e2e `smt-eq` 8(주문 전 거절 → PCB 제조 확인이 의뢰의 주인에게 → 화면에서 적어 보내기 · 원장 → 게이트 · 큐 → 고객이 주문내역에서 회신 · 건수 → 탭 · 확인 완료 · 조립 열림 → 취소 · 메모 · 부품 주제 · 강제 → 출처 단추).

**운영 반영** — `pnpm --filter @sp/api exec prisma migrate deploy`: 13.4 ~ 13.7 의 셋에 **`20261205030000_smartsmt_eq`** 까지 **4본**. API · 웹 · sp-php(`extend/sp_smt_eq.extend.php` · `extend/sp_pcb_eq.extend.php` · `spcb/api/smt-eq-answer.php` · `spcb/pages/eq.php` · 테마 `shop/_smt_eq_section.php` · `orderinquiryview.php` · `_account_nav.php` · `mypage.php` · `css/default_shop.css` · `extend/version.extend.php`).

**아직 안 한 것**

- 스마트 BOM Case 의 부품 확인 카드는 화면 시험(e2e)이 없다 — 같은 컴포넌트 · 같은 API 를 주제만 달리 부른다(API 는 e2e ⑦이 본다).
- 조립 · 배송 큐에서 바로 단계를 올리는 조작, 조립 담당자 배정.
- 4단계 — ~~사급 자재 입고~~(13.13) · ~~클레임 · A/S~~(13.14).

### 13.10 가져온 견적에 파일 붙이기 — 로컬에서 파트 잇기 (2026-12-05)

**왜** — SmartSMT 개발 서버는 로컬 개발기로 견적서를 보낼 수 없어 로컬에서는 [가져오기]로 받는다. 가져온 견적은 두 가지가 비어 파트가 이어지지 않는다.

| 빈 것 | 결과 |
|---|---|
| 동봉 파일 — 견적서의 파일 목록(이름 · 크기 · 해시)만 오고 전부 `missing` | 제조 파일이 없어 PCB · 메탈마스크 Case 를 못 만든다(`NO_GERBER`) |
| BOM 견적 — 견적서가 가리키는 번호(`quote_ref`)는 **SmartSMT 가 붙은 환경**의 것 | 이 환경에 그 번호가 없어 부품 Case 를 못 만든다(`NO_BOM_QUOTE`) |

운영에서는 SmartSMT 가 파일과 함께 보내고(전송) 같은 환경의 `/api/svc` 로 BOM 견적을 만들므로 생기지 않는다. 그래서 화면 기능이 아니라 **개발용 스크립트**로 뒀다.

**잇는 법**

```
# 1) 고객이 올린 원본 파일을 한 폴더에 둔다(제조 파일 묶음 · BOM · 좌표 파일)
# 2) 부품이 있으면 — BOM 을 이 환경의 서비스 계정 견적으로 올린다(부품 엔진 8400 필요, 공급사 조회가 나간다)
pnpm --dir samplepcb-web-mono-app/apps/api bom:verify <BOM 파일> --allow-local-token --local-member-id apibot
#    세트 수량을 견적서(header.quantities 의 make_set_qty · spare_set_qty)와 같게
curl -X PATCH http://127.0.0.1:3333/api/svc/bom/quotes/<번호> -H "content-type: application/json" -d '{"setQty":5,"spareQty":1}'
# 3) 붙이고 잇는다
pnpm --dir samplepcb-web-mono-app/apps/api smartsmt:attach-files <주문 번호> <폴더> --bom-quote=<번호>
```

| | |
|---|---|
| 파일 대조 | `lib/smartsmt-attach.ts` — 견적서가 적어 둔 **해시와 같은 파일만** 받는다(이름은 보지 않는다). 그래서 틀린 파일이 붙을 수 없고 전송으로 받은 것과 같은 상태(`match`)가 된다. 목록에 없는 파일 · 해시가 없는 항목은 받지 않는다. 이미 있는 파트는 건드리지 않는다(다시 돌려도 된다) |
| 저장 | 파일서버(`smt`) → `sp_file`(`refType=sp_smt_quote`, `slot`=파트, 이름은 견적서의 것) → 견적의 파일 목록 `check` 를 `match` 로. DB 가 실패하면 올린 파일을 되돌린다 |
| PCB · 메탈마스크 | 붙인 뒤 `syncSmtParts` — 견적서를 받을 때와 같은 길로 Case 가 생긴다 |
| 부품 | `createSmtPart(…, { bomQuoteId })` — 견적서의 번호 대신 지정한 **서비스 계정**의 BOM 견적을 복제한다(13.6 과 같은 복제). 견적서(envelope)는 고치지 않는다 |

**알아 둘 것**

- 부품 Case 의 금액 · 후보는 **이 환경에서 다시 조회한 값**이다 — 견적서의 부품 금액(SmartSMT 가 붙은 환경의 BOM 견적)과 다르다. 부품 줄 수는 같아야 한다(같은 BOM 파일).
- 같은 의뢰를 다시 가져와 부품 내용이 바뀌면 그 Case 는 "새 견적과 다름"으로 남는다 — 견적서의 번호가 이 환경에 없어 자동으로 다시 만들지 못한다. 위 2) · 3)을 다시 한다.
- SMT 상세의 부품 블록 대조(12.17)는 견적서의 번호로 읽으므로 이 환경에서는 원본을 찾지 못한다.
- 붙이기를 관리자 화면(「동봉 파일」 카드)에 두는 것은 하지 않았다 — 운영에서 가져오기로만 받은 의뢰가 생기면 그때 붙인다(같은 `attachSmartsmtFiles`).

**적용 (로컬, 2026-12-05)** — 의뢰 `662263c9c000`(MULTI_MAIN_REV0, 견적 행 558)에 `.tmp/smt/exam1` 의 세 파일을 붙였다(해시 셋 다 일치). PCB Case #21838(6층 · 175.997×94.996) · 메탈마스크 Case #21839(양면 2 SET) · 부품 Case #2277(로컬 BOM 견적 #2276 의 복제본, 141줄 · 5+1 세트).

**시험** — 단위 `smartsmt-attach.test.ts` 8(해시 대조 · 이미 있는 파트 · 파일서버 · DB 실패 때 되돌리기).

### 13.11 전송분 되받기 — 로컬에서 SmartSMT 의 견적 요청 받기 (2026-12-05)

**왜** — smteyes 에서 견적을 요청하면 SmartSMT 는 개발 서버(new.samplepcb.co.kr) 한 곳으로 보낸다. 로컬 개발기는 바깥에서 닿지 않고(2026-12-01 부터 nginx 가 로컬만 받는다), 고칠 때마다 개발 서버에 올려 확인하기는 번거롭다. [가져오기](13.10)는 파일 · 작업 상태가 오지 않는다.

**검토한 길**

| 방식 | 필요한 것 | 판단 |
|---|---|---|
| **개발 서버가 받은 것을 로컬이 되받는다** | 로컬 코드만 | **채택** |
| 개발 서버가 로컬로 실시간 전달(nginx mirror 등) | 서버 설정 + 이 PC 의 한 경로를 서버에 개방 | 12-01 차단을 되돌리는 일 — 하지 않는다 |
| 터널 + SmartSMT 의 대상을 로컬로 | SmartSMT 쪽 설정 변경 | 개발 서버 수신이 끊기고 남의 설정에 기댄다 — 하지 않는다 |

되받기가 되는 까닭: 개발 서버는 받은 견적서 · 작업 상태 · 원본 파일을 **읽기 주소(10장)로 그대로 내주고**, 그 주소의 토큰(iss=smartsmt, aud=samplepcb)은 공유 비밀로 만든다 — 로컬과 개발 서버의 공유 비밀이 같아 로컬이 만들 수 있다(2026-12-05 실측: 목록 200 · 한 건 200 · 파일 해시 일치).

**쓰는 법** — 로컬 `apps/api/.env`

```
SMARTSMT_REPLAY_SOURCE_URL=https://new.samplepcb.co.kr   # 되받을 환경(https 만)
SMARTSMT_REPLAY_OWNERS=<회원 아이디>[,<회원 아이디>]        # 살펴볼 회원 — 읽기 주소가 회원 단위다
SMARTSMT_REPLAY_POLL=1                                   # API 서버가 20초마다 알아서 받는다
#SMARTSMT_REPLAY_POLL_SECONDS=20                         # 10~3600
#SMARTSMT_REPLAY_LOOKBACK_HOURS=24                       # 이 시간 안에 요청된 의뢰만
```

- **자동** — API 서버를 띄워 두면 smteyes 에서 견적을 요청한 뒤 20초쯤 안에 로컬 「받은 견적」에 들어온다(시작 로그 `smartsmt: 되받기 폴러 켜짐`).
- **손으로**

```
pnpm --dir samplepcb-web-mono-app/apps/api smartsmt:replay --list            # 되받을 환경의 최근 의뢰와 이 환경에 있는지
pnpm --dir samplepcb-web-mono-app/apps/api smartsmt:replay <주문 번호>         # 그 한 건(오래된 것 · 지웠던 것도)
pnpm --dir samplepcb-web-mono-app/apps/api smartsmt:replay --recent          # 폴러의 한 바퀴
```

**동작** — `lib/smartsmt-replay.ts`

| 경우 | 하는 일 |
|---|---|
| 처음 보는 견적 | 원본 파일을 받아 견적서의 크기 · 해시와 대조 → 전송과 같은 길로 저장(`saveSmartsmtQuote`, 출처 `replay` = 「되받기」) → 파트 잇기(`syncSmtParts`). 작업 상태(state)도 함께 |
| 같은 견적번호가 이미 있다 | 아무것도 하지 않는다 |
| 마지막 견적과 내용이 같다(가져온 것 — 번호만 다르다) | 견적을 더 만들지 않고 그 견적에 **없는 파일 · 작업 상태만 채운다**(13.10 의 `attachSmartsmtFiles`) |
| 이 환경에서 이미 주문된 의뢰 | 받지 않는다(`ORDER_LOCKED` — 전송과 같다) |

- 폴러는 **견적번호마다 한 번만** 다룬다 — 그 번호의 견적이 있거나 수신 기록(`sp_smt_receive_log`, 보낸 곳 `replay:<호스트>`)에 있으면 건너뛴다. 그래서 되받은 의뢰를 로컬에서 지워도 다시 생기지 않는다(다시 받으려면 스크립트로 주문 번호를 준다).
- 접속 · 파일 실패는 견적마다 세 번까지만 다시 해 본다(프로세스 수명 동안). 되받을 환경이 내려가 있으면 사유가 바뀔 때만 로그에 적는다.
- 「연동」 화면의 수신 기록에 되받은 것이 보인다(보낸 곳 `replay:new.samplepcb.co.kr`).

**한계**

- **부품 Case 는 이어지지 않는다** — 견적서의 `quote_ref` 는 개발 서버의 BOM 견적 번호다. 13.10 의 2) · 3)(`--bom-quote`)으로 잇는다. 개발 서버의 BOM 견적을 로컬로 복제하는 것은 하지 않았다(읽기는 열려 있다 — `/api/svc/bom/quotes/:id`).
- **역방향은 개발 서버다** — SmartSMT 가 확정 금액 · 작업 상태를 읽어 가는 곳, 로그인 인계는 개발 서버다. 로컬에서 확정한 금액은 smteyes 화면에 나오지 않는다.
- **개발 서버가 먼저 받아야 한다** — 개발 서버의 수신 코드가 거절한 요청은 로컬에도 오지 않는다. 견적서 형식이 바뀌는 변경은 개발 서버 배포가 먼저다.
- 의뢰마다 **마지막 견적 한 건**만 온다(읽기 주소가 그것만 내준다).
- 올린 쪽의 파일 형식(mimetype)은 오지 않아 `application/octet-stream` 으로 둔다 — 내용은 해시로 대조한다.

**운영 · 개발 서버에는 `SMARTSMT_REPLAY_*` 를 넣지 않는다** — 넣지 않으면 타이머도 만들지 않는다. 로컬이 SmartSMT 의 토큰을 만들 수 있는 것은 개발용 공유 비밀을 함께 쓰기 때문이다(운영 비밀은 다른 값 — 4.2).

**함께 고친 것 — 같은 내용 판별** (`smartsmtContentKey` · `isSameSmartsmtContent`) — 버전 14 견적서는 `signature`(번호 · 시각을 넣어 만든 서명)가 읽을 때마다 달라 [가져오기]의 중복 판별이 듣지 않았다(같은 주문을 두 번 가져오면 견적이 두 건). 서명을 내용에서 빼고, 전송에만 실리는 `send_stage` 는 한쪽에만 있으면 따지지 않는다(2026-12-05 실측: 같은 의뢰의 전송분과 가져온 것의 차이가 `quote_id` · `made_at` · `signature.value` · `send_stage` 넷).

**적용 (로컬, 2026-12-05)** — `662263c9c000` 을 되받아 견적 `Q-261205-082013-662263`(출처 되받기, 작업 상태 63KB · 파일 셋)이 마지막 견적이 됐다(내용 판별을 고치기 전이라 새 견적으로 들어갔다 — Case #21838 · #21839 · #2277 은 그대로 이어졌다). `78c74200f339` 는 폴러 한 바퀴로 새로 들어와 PCB Case #21840 · 메탈마스크 Case #21841 이 생겼다.

**시험** — 단위 `smartsmt-replay.test.ts` 16(설정 · 토큰 · 새 견적 · 중복 · 가져온 견적 채우기 · 해시 불일치 · 주문 잠금 · 폴러의 건너뛰기와 재시도 한도), `smartsmt.test.ts` 내용 비교 2건 추가. 실제 개발 서버를 상대로 `--list` · 한 건 · `--recent` 두 바퀴(둘째 바퀴는 "새로 받을 것이 없습니다").

### 13.12 연계의 남은 구멍 — 발주 대기의 부품 파트 · 복제본의 후보 (2026-12-05)

13.8 의 "아직 안 한 것" 셋을 정리했다. 사용자 「권장 진행」(12-05) — 아래 판단은 내 것이다.

**기준 하나** — **결제 · 고객 배송은 SMT 메뉴의 일이고, 견적 · 발주 · 입고는 그 트랙의 메뉴에도 보인다.** 고객이 결제한 것은 SMT 주문 한 줄(결정 ①)이라 입금확인 · 취소 · 고객 배송의 자리는 SMT 「주문·결제」 · 「조립·배송」 하나다. 트랙의 주문 축 화면(스마트 BOM 「주문·결제」 · PCB 「주문·결제」 · 고객 배송 큐)에 SMT 파트를 싣지 않는다.

| 항목 | 한 일 |
|---|---|
| 스마트 BOM 「발주」의 발주 대기 | **고쳤다.** 이 칸은 주문 축(`/api/admin/bom-orders?tab=paid_unissued` — 발주서가 아직 없어 주문으로 센다)이라 자기 카트 줄이 없는 부품 파트가 빠져 있었다. 상위 SMT 주문이 결제됐고 그 견적에 발주서가 없는 파트를 **발주 대기에만** 끼운다(`lib/smartsmt-part-gate.ts` `loadSmtPaidParts`). 줄의 주문 칸(주문번호 · 고객 · 금액)은 SMT 주문의 것이고 `smt` 표지로 의뢰에 간다. 다른 탭(전체 · 입금 대기 · 결제 완료 · 배송)과 그 건수에는 없다 |
| 같은 화면의 출처 거르기 | **고쳤다.** SMT 메뉴 「발주·EQ」의 부품 탭은 이 화면을 `origin=smt` 로 끼우는데, 발주 대기 칸은 출처를 받지 않아 **일반 주문이 그대로 보였다**. `/bom-orders` 가 `origin` 을 받는다(`smt` = SMT 파트만 · `direct` = 일반 주문만, 건수도 거른 뒤에 센다). 메뉴 배지(발주 대기 수)는 둘을 합친 수다 |
| 부품 복제본의 후보 | **고쳤다.** 복제본이 견적 줄만 가져와 후보 서랍이 비어 있었다(다른 공급 조건으로 바꾸려면 협력사 회신뿐). `cloneBomPart` 가 고른 줄의 후보(`sp_bom_quote_candidate`)를 복제본의 줄 번호로 옮긴다 — 20줄씩(payload 가 커서 한 INSERT 로 보내면 `max_allowed_packet` 을 넘는다), 트랜잭션 제한 60초. 줄의 짝(순서 · rowIdx · 시트 · MPN)이 맞지 않으면 옮기지 않는다(줄은 그대로 — 협력사 견적 · 발주는 된다). 분석 · 원본 파일은 여전히 옮기지 않는다 |
| PCB 「주문·결제」 큐 | **넣지 않는다**(위 기준). 이 큐는 경리의 입금 대기 → 진행 → 완료와 **고객 배송 큐**(`to_ship` · `shipping`)가 한 SQL 을 쓰고, 줄의 금액 · 취소가 자기 카트 줄에 묶여 있다. SMT 파트를 넣으면 같은 주문이 세 메뉴의 입금 대기에 뜨고, PCB 를 고객에게 배송하는 큐에 조립 전의 판이 섞인다. PCB 파트의 결제 여부는 진행현황(상위 주문으로 읽는다 — 13.8) · Case 상세의 상위 의뢰 띠 · SMT 「주문·결제」가 말한다 |

**이미 만든 복제본** — 후보는 만들 때 옮긴다. 이미 있는 복제본에는 들어가지 않는다 — 다시 만들어야 한다(`POST /api/admin/smt/orders/:id/parts` `{ kind: 'parts', recreate: true }`). 화면의 [다시 만들기]는 "새 견적과 다름"일 때만 뜬다. 협력사 견적 · 발주가 있는 Case 는 다시 만들지 않는다(그 Case 째 지워진다).

**적용 (로컬)** — `662263c9c000` 의 부품 Case #2277(후보 0)을 다시 만들어 **#2280**: 줄 141 · 후보 719(원본 #2276 과 같다 — 후보가 있는 줄 112, 고른 후보가 제 줄의 후보에 있는 줄 94/94), 1.2초. 관리자 상세 · 후보 서랍 API 200.

**시험** — 단위 `smartsmt-part-gate.test.ts` +1(입금 단계의 파트만) · `smartsmt-parts.test.ts` +1(후보 옮기기 · 짝이 안 맞으면 옮기지 않음, 기존 복제 시험에 후보 대조 추가). e2e `smt-linked` ④-2(담기만 한 의뢰는 없다 → 결제하면 발주 대기에 [SMT] 표지와 함께 → 출처 `smt` · `direct` · 건수 → 다른 탭에는 없다 → 스마트 BOM 「발주」 · SMT 메뉴 부품 탭 화면) — 8 통과. API 단위 1,920.

### 13.13 4단계 ① — 사급 자재 입고 (2026-12-05 구현)

사용자 「권장 진행」(12-05) — 4단계(클레임 · A/S · 사급 자재 입고)에서 사급 입고를 먼저 했다(순서와 아래 판단은 내 것이다).

**무엇이 비어 있었나** — 조립 시작 게이트는 **시킨 파트**의 입고만 봤다(13.7). 고객이 보내는 자재(사급)는 읽을 데가 없어, 조립만 시킨 의뢰는 게이트가 없었고(자재가 왔는지 시스템이 모른다) 시킨 파트와 사급이 섞인 의뢰는 사유를 적고 강제로 시작해야 했다. 고객 화면도 "조립 준비 중"뿐이었다 — 우리가 고객의 자재를 기다린다는 말이 없었다.

**무엇이 사급인가** — 견적서가 말한다(`lib/smartsmt-supplied.ts` `expectedSmtSupplied`).

| 사유 | 조건 | 받을 자재 |
|---|---|---|
| `not_ordered` | 조립(`smt`)은 시켰는데 공정 목록(`header.processes`)에 그 파트가 없다 | PCB · 메탈마스크 · 부품 — 없는 것마다 |
| `customer_lines` | 부품을 시켰지만 PARTS 블록의 `detail.customer_line_count` 가 1 이상 | 부품(사급 줄 n종) — 시킨 부품(Case)과 **따로** 들어온다 |

- 공정 목록이 없는 견적서는 전부 시킨 것(견적서의 규칙). 조립을 시키지 않은 의뢰에는 받을 자재가 없다.
- 주문한 견적(없으면 마지막 견적)으로 본다 — 시킨 파트를 보는 것과 같은 견적.
- 사급 줄 수는 견적의 칸(`sp_smt_quote.suppliedPartLines`)에 뽑아 둔다(받을 때). 칸이 생기기 전에 받은 견적은 처음 읽을 때 견적서에서 뽑아 채운다(부품을 시킨 견적만).
- ⚠ 메탈마스크를 시키지 않은 조립 의뢰 — 고객이 주는지 보유품을 다시 쓰는지 견적서로는 알 수 없다(`metal_mask_supply` 는 시키지 않아도 TURNKEY 로 온다). 그래서 **받지 않음**이 있다.

**기록** — `sp_smt_supplied`(마이그레이션 `20261205040000_smartsmt_supplied` — 새 표 하나 · `sp_smt_quote` 에 null 허용 칸 하나). 덧붙이기만 한다. 종류마다 **마지막 줄이 지금 상태**다.

| 적는 일(`action`) | 뜻 | 상태 |
|---|---|---|
| `received` | 자재가 들어와 수량 · 상태를 확인했다(메모 선택) | 입고 확인 |
| `waived` | 받을 것이 없다(보유 메탈마스크 재사용 등) — **사유 필수** | 받지 않음 |
| `undone` | 적은 것을 되돌린다 | 입고 대기 |

- `POST /api/admin/smt/orders/:id/supplied { kind, action, note? }` — 응답은 조립 카드(`data.assembly`).
- 적을 수 있는 때 — **주문된 · 아직 배송하지 않은** 의뢰. **결제 전에도 적는다**(자재가 입금보다 먼저 올 수 있다). 조립을 시작한 뒤에도 적는다(강제로 시작한 뒤 자재가 온 경우).
- 적힌 것은 되돌린 뒤에 다시 적는다(입고 확인을 받지 않음으로 덮어쓰지 않게) — `INVALID_TRANSITION`. 그 밖의 거절: `NOT_ORDERED` · `ORDER_CLOSED` · `ORDER_SHIPPED` · `NOT_EXPECTED`(이 의뢰에서 고객이 보낼 자재가 아니다) · `NOTE_REQUIRED`.

**게이트 · 고객 진행** — `lib/smartsmt-assembly.ts`

- `materialsReady` = 시킨 파트가 모두 입고 확인 **그리고** 사급 자재가 모두 입고 확인 또는 받지 않음. 조립 시작(`MATERIALS_NOT_READY`) · 조립 · 배송 큐의 칸(자재 대기 ↔ 조립 대기)이 이 값 하나를 쓴다. 강제 시작(사유)은 그대로 있다 — 부분 입고용이다.
- 조립 카드에 `supplied`(자재마다 사유 · 상태 · 적은 시각 · 사람 · 메모) · `waitingSupplied`, 큐 줄에 `waitingSupplied`.
- 고객 주문내역 — 단계는 그대로(`smt_materials` → `smt_materials_ready`)고 긴 문구가 사급을 말한다: "자재 준비 중 — PCB 생산 중 · **보내 주실 자재(메탈마스크 · 부품) 입고 대기**", 들어온 것은 "보내 주신 자재(부품) 입고 완료". 받지 않기로 한 자재는 말하지 않는다. PHP 는 바꾸지 않았다(문구는 API 가 준다).

**화면** — 「이행」 카드(12-15 부터 「주요 내용」의 진행 줄 `SmtGroupProgress.vue`, §18 · `SmtSuppliedRow.vue`)

- 시키지 않은 파트의 줄이 "이 의뢰에서 시키지 않음" 대신 **[사급] [입고 대기] … [받지 않음…] [입고 확인…]** 이 된다. 적으면 [입고 확인] · 시각 · 사람 · 메모와 [되돌리기]. 사급 줄이 있는 부품은 Case 줄 아래에 "부품 [사급]" 줄이 하나 더 선다.
- 머리 "파트 n / m · 입고 n / m · **사급 n / m**", 조립 줄의 "입고 대기: PCB 제작 · 부품(사급)". 큐의 다음 할 일도 같다.
- 주문 전(담지 않음 · 장바구니)에는 조립 카드가 없어 예전대로 "이 의뢰에서 시키지 않음"이다.

**바뀐 동작** — 조립만 시킨 의뢰 · 일부만 시킨 의뢰는 이제 **사급 입고를 적어야 조립이 열린다**(전에는 게이트가 없거나 시킨 파트만 봤다). 이미 조립을 시작한 주문은 영향이 없다(시작한 뒤에는 자재를 다시 묻지 않는다).

**하지 않은 것**

- 고객이 "보냈다"고 알리는 화면(송장 번호) — 담당자가 받는 것만 적는다. 보낼 곳 안내도 주문내역에 없다(담당자가 안내).
- 줄 단위 검수(사급 부품의 품목 · 수량 대조) — 메모로 적는다. 모자라면 고객 확인 요청(13.9)으로 묻는다.
- 입고 알림 메일.

**운영 반영** — `prisma migrate deploy`(새 표 1 · 칸 1) → API · 웹. sp-php 변경 없음.

**시험** — 단위 `smartsmt-supplied.test.ts` 11(무엇이 사급인가 · 기록에서 지금 상태 · 칸 채우기) · `smartsmt-assembly.test.ts` +7(고객 문구 · 게이트 · 적기 · 되돌리기 · 거절) · `admin-smt.test.ts` +2. API 단위 1,940. e2e `smt-assembly` ②-2(PCB + SMT 만 시킨 의뢰 — PCB 입고 뒤에도 조립이 막힌다 → 메탈마스크 받지 않음(사유) → 화면에서 부품 입고 확인 → 조립이 열린다 → 되돌리면 다시 막힌다 → 고객 문구 → 배송 뒤 잠금) — 7 통과.

### 13.14 4단계 ② — 클레임 · A/S (2026-12-05 구현)

사용자 「권장 진행」(12-05)의 마지막 — 배송한 SMT 주문의 문제(조립 불량 · 부품 · PCB · 파손 · 수량)를 접수 · 판정 · 재작업까지 적는다. 범위와 아래 판단은 내 것이다.

**틀** — PCB 클레임(P5)과 같은 모양을 SMT 말로 옮겼다. 축은 **고객 ↔ samplepcb** 하나다.

```
접수(고객이 주문내역에서 · 담당자가 대신) → 검토 시작 → 처리 완료(재작업 · 환불 협의 · 안내) 또는 처리 불가
                                                       └ 재작업이면: 회수 대기 → 회수 입고 → 재작업 중 → 재발송 완료
```

- **접수할 수 있는 때** — 주문 · 카트 줄이 모두 `배송` 또는 `완료`. 그 전은 `NO_ORDER` · `NOT_DELIVERED`, 취소된 주문은 `LINE_CLOSED`. 기한은 두지 않았다(PCB 와 같다 — 판정으로 거른다).
- **의뢰마다 열린 접수는 1건** — `activeKey`(`smt:{의뢰 행}`) UNIQUE. 종결하면 비워 다시 접수할 수 있다. 검사와 생성 사이의 경합은 UNIQUE 가 잡는다(`ACTIVE_CLAIM`).
- **판정과 기록이다** — 접수 · 처리 완료가 주문 취소 · 환불 · 청구를 실행하지 않는다. 유상 청구 · 환불 협의 금액은 적어 두는 값이고 실행은 통합 주문에서 따로 한다.
- **재작업은 클레임에 적는다** — 배송한 뒤에는 의뢰의 조립 단계(`assemblyStatus`)가 잠겨 있어(13.7) 건드리지 않는다. 한 칸씩 올리고 내린다(`INVALID_TRANSITION`). 재발송 전까지는 "할 일"로 남는다.
- **겹쳐 쓰기 방지** — 판정 · 재작업은 `expectedVersion` 을 받는다. 그사이 바뀌었으면 `STALE_CLAIM`.
- 문제 수량은 주문 수량(주문한 견적의 수량)을 넘지 못한다(`QTY_EXCEEDS_ORDER`) — 수량 칸이 빈 견적은 상한이 없다.

**표** — 마이그레이션 `20261205050000_smartsmt_claim`(새 표 2 · 기존 표 변경 없음).

| 표 | 무엇 |
|---|---|
| `sp_smt_claim` | 접수 한 건 — 의뢰 · 주문(`odId` · `ctId`) · 상태 · 유형 · 증상 · 수량(주문 수량 박제) · 희망 처리 · 판정(회신 · 귀책 · 처리 방식 · 금액) · 재작업 단계 · `version` |
| `sp_smt_claim_event` | 기록 — 접수 · 검토 시작 · 처리 완료 · 처리 불가 · 재작업 이동(메모) |

사진은 `sp_file`(`refType = sp_smt_claim`) — 파일서버 구분은 PCB 클레임과 같은 통(`pcb_claim`)을 쓴다(새 구분은 파일서버 등록이 필요해서). 의뢰를 지우면(§11) 클레임은 cascade 로, 사진은 `deleteSmtClaimFilesOfOrders` 가 먼저 지운다.

**사전** — 계약 `packages/api-contract/src/schemas/smartsmt-claim.ts`. PCB 것과 값이 같아도 따로 둔다(트랙 간 어휘 격리).

| 무엇 | 값 |
|---|---|
| 상태 | `open` 접수됨 · `reviewing` 검토 중 · `resolved` 처리 완료 · `rejected` 처리 불가 |
| 유형 | `assembly` 조립 불량 · `part` 부품 문제 · `pcb` PCB 불량 · `damaged` 파손 · `shortage` 수량 부족 · `other` |
| 희망 처리(고객) | `rework` 재작업 · 수리 · `refund` 환불 · `consult` 상담 |
| 귀책(담당자) | `assembly` 조립 과실 · `material` 자재 불량 · `customer` 고객 자료 · 사급 자재 · `shipping_damage` · `unknown` |
| 처리 방식 | `rework` 재작업(A/S) · `refund_coordination` 환불 협의 · `guidance` 안내 · 상담 종결 |
| 재작업 단계 | `waiting_return` → `returned` → `reworking` → `shipped` |

**API**

| 누구 | 주소 | 무엇 |
|---|---|---|
| 고객 | `GET /api/smt/claims?odId=` | 그 주문의 내 SMT 의뢰마다 접수 자격 · 내역 |
| 고객 | `GET /api/smt/claims/mine?scope=open\|all` | 주문을 가로지르는 내 A/S |
| 고객 | `POST /api/smt/claims` (multipart) | 접수 — 필드 + 사진 최대 10장. 접수 확인 메일(`smt_claim_received`) |
| 관리자 | `GET /api/admin/smt/claims?tab=` | 큐 — `pending`(접수됨 + 검토 중 + 재작업 진행 중) · `open` · `reviewing` · `rework` · `closed` · `all` |
| 관리자 | `GET /api/admin/smt/orders/:id/claims` | 그 의뢰의 접수 자격 · 주문 수량 · 내역 |
| 관리자 | `POST /api/admin/smt/orders/:id/claims` | 대리 접수(전화 · 메일로 받은 것) — 고객에게 접수 확인 메일 |
| 관리자 | `PATCH /api/admin/smt/claims/:id` | `start_review` · `resolve` · `reject` — 종결하면 회신 메일(`smt_claim_decided`) |
| 관리자 | `POST /api/admin/smt/claims/:id/rework` | 재작업 단계를 한 칸 올리거나 내린다(메모) |
| 관리자 | `GET /api/admin/smt/claims/:id/files/:fileId` | 사진 내려받기 |

- 고객 응답에는 **담당자 아이디 · 귀책 판정 · 담당자의 기록 메모 · 담당자가 올린 파일**이 가지 않는다(`toCustomerSmtClaim`). 고객이 보는 판정은 회신 · 처리 방식 · 금액 · 재작업 단계다.
- 남의 의뢰는 404(있다는 것도 알리지 않는다).

**화면**

- 관리자 — SMT 상세의 **「클레임 · A/S」 카드**(`SmtClaimCard.vue`, 「고객 확인 요청」 아래): 대리 접수 · 검토 시작 · 처리 완료… · 처리 불가… · 재작업 다음 칸 / 되돌리기 · 사진 · 기록. 접수할 수도 없고 내역도 없으면(배송 전) 카드가 없다.
- 관리자 — SMT 메뉴 **「클레임·A/S」**(`/admin/smt/claims`, `SmtClaimsPage.vue`): 탭 할 일 · 접수됨 · 검토 중 · 재작업 중 · 끝남 · 전체. 찾는 곳이고 조작은 줄을 눌러 상세에서 한다. 메뉴 배지 = 할 일 수.
- 고객 — 주문내역 상세의 **「SMT A/S 접수」**(`theme/sp-lite/shop/_smt_claim_section.php`, SMT 확인 요청 아래): 내역(상태 · 답변 · 재작업 단계와 안내)과 접수 폼(유형 · 수량 · 희망 처리 · 증상 · 사진 · 자동 환불 아님 확인). 접수는 `spcb/api/smt-claim-create.php`(POST + CSRF, multipart 중계). 메일의 링크는 `#smt-as-{접수 번호}` 로 온다. 모양은 PCB A/S 섹션의 것을 빌렸다(CSS 는 선택자에 `#sp_smt_as_wrap` 을 보탠 것뿐 — `G5_CSS_VER` 올림).

**하지 않은 것**

- **협력사 쪽 A/S** — 원인이 PCB · 부품 협력사에 있어도 이 클레임은 협력사로 이어지지 않는다. 그 파트의 Case 에서 그 트랙의 방식(PCB A/S 재발주 · BOM 클레임)으로 따로 다룬다. 귀책을 `자재 불량`으로 적어 두는 데까지다.
- 환불 · 추가 청구의 실행(영카트 부분취소 · 추가결제 줄) — 금액 기록만.
- 마이페이지 「A/S 접수」 목록(`/shop/as`)의 SMT 탭 · 사이드바 건수 — 읽기 주소(`/mine`)와 세는 함수(`sp_smt_claim_active_count`)는 만들어 두었고 화면에 걸지 않았다. 지금은 주문내역 상세와 메일로 닿는다.
- 재작업 단계가 바뀔 때의 고객 메일 — 주문내역에만 보인다.
- 담당자의 파일 첨부(재작업 사진 등), 재작업품의 송장 번호 칸 — 메모로 적는다.

**운영 반영** — `prisma migrate deploy`(13.13 의 것과 함께 2본) → API · 웹 → sp-php(새 파일 3 · `orderinquiryview.php` · `default_shop.css` · `version.extend.php`).

**시험** — 단위 `smartsmt-claim.test.ts` 18(접수 자격 · 접수 · 판정 전이 · 재작업 · 수 세기 · 고객 모양 · 사진 정리). API 단위 1,958. e2e `smt-claim` 5(① 주문 전 · 배송 전 거절, 카드 없음 → ② 고객이 주문내역에서 사진과 함께 접수 · 남의 의뢰 · 중복 접수 거절 → ③ 큐에서 찾아 검토 · 재작업으로 종결 · 사진 내려받기 → ④ 재작업 한 칸씩 · 판 불일치 · 고객 화면의 답변과 단계 · 내부 값 비노출 → ⑤ 대리 접수 · 수량 초과 · 처리 불가).

### 13.15 부품 복제본의 분석 — 공급사 비교·선정이 시작되게 (2026-12-05)

사용자 질문(12-05): 부품 Case(`/app/admin/smartbom/cases/2280`)의 「공급사 비교·선정」에 고를 공급사가 하나도 안 나온다.

- **원인**: 대화상자를 열면 선정 부품 MPN 의 3사 최신 시세를 새로 조회한다(`POST /api/admin/bom-quotes/:id/supplier-offer-refresh` → `autoEnrichQuote`). 이 조회는 견적 자신의 **활성 분석**(`activeAnalysisRunId`)과 **고른 시트**를 엔진에 넘겨야 시작되는데, `cloneBomPart` 가 견적 줄과 후보만 옮기고 분석 · 시트는 옮기지 않았다. 그래서 `autoEnrichQuote` 가 바로 `null` → 502 `SUPPLIER_REFRESH_NOT_STARTED` → 세 공급사 모두 「미실행 · 해당 품번 결과 없음」. 로컬 한 건이 아니라 **SMT 의뢰로 만든 모든 부품 Case** 에 해당했다(부품 복제는 §13.8 부터 이 브랜치에만 있어 운영에는 아직 없다).
- **고침**(`lib/smartsmt-parts.ts` `copyBomAnalysis`): 복제할 때 원본의 견적 시트(고름째)와 활성 분석 실행(분석 시트 · 분석 행)을 복제본 것으로 새로 만들고 `activeAnalysisRunId` 로 삼는다. 견적 줄의 `analysisComponentId` 는 엔진 부품 id 로 짝지어 복제본의 분석 행으로 바꾼다(옮기지 못한 행은 원본 것을 그대로 둔다). 엔진 잡 번호는 원본의 것이라 비운다. DB 구조 변경 없음.
- **이미 만든 Case**: 고친 뒤에 만든 Case 만 분석을 가진다. 로컬에서 그 전에 만든 부품 Case 는 다시 만들어야 한다 — 「이행」 카드의 [다시 만들기]는 「새 견적과 다름」일 때만 보이므로 `createSmtPart(…, { recreate: true })` 를 직접 부른다(협력사 견적 · 발주가 없을 때만 된다).
- **확인**: 로컬 의뢰 `662263c9c000` 의 부품 Case 를 다시 만들었다(#2280 → **#2289**, 분석 행 141 · 견적 줄 141 이 모두 복제본 분석에 이어짐, 후보 719). [검토 시작] 뒤 「공급사 비교·선정」을 열자 선정 부품 94행의 3사 시세 조회가 끝까지 돌았다(DigiKey 95회 · Mouser 110회(일부 실패) · UniKeyIC 95회, 「결과 없음」 0). 단위 시험 1건 추가(전체 1,959 통과), e2e `smt-linked` · `smt-order-flow` 14건 통과.

### 13.16 메탈마스크 — PCB 트랙에 잇지 않고 직접 주문 (2026-12-05 · ⚠ 2026-12-15 §19 로 뒤집음)

> ⚠ **지금은 §19 를 따른다.** 메탈마스크도 협력사 견적 · 발주로 운영하기로 해, Case 를 다시 만들고 「메탈마스크」 메뉴에서 다룬다. 아래에서 지금도 맞는 것은 Case 가 **없는** 메탈마스크의 입고 기록(`in_house`)뿐이다.

사용자 결정(12-05, B안): SMT 견적의 메탈마스크는 PCB 트랙과 잇지 않는다. samplepcb 가 국내 업체에 직접 주문하고 SMT 「이행」 카드에서 입고를 적는다.

**왜**

- 금액이 트랙에서 오지 않는다 — SMT 담당자가 견적 확정에서 정한다(`smartsmt-pricing.ts` `BLOCK_OF.stencil = null`, 13.8). 메탈마스크 Case 의 확정가는 처음부터 쓰이지 않았다.
- 견적서를 받을 때 PCB 「견적요청」 큐에 메탈마스크 Case 가 생겨, PCB 담당이 확정가를 넣어야 하는 건처럼 보였다. [확정가 수정] · [보내기]도 살아 있었다.
- 그 Case 의 머리 안내가 "PCB 파트입니다 — 여기서 확정한 가격이 SMT 견적의 PCB 금액이 됩니다"라고 틀리게 말했다(`SmtParentNotice` 가 PCB · 부품 두 갈래뿐). 바로 아래 문단("판매가는 SMT 확정 견적서")과 어긋났다.
- 그 Case 의 확정가를 고치면 보낸 SMT 견적이 임시 저장으로 풀리고 카트 줄이 빠졌다(`TRACK_KINDS.pcb` 에 `stencil`). 금액에 쓰이지 않는 값 때문이었다.
- PCB 트랙의 스텐실 갈래로 협력사 발주를 한 실적이 없다 — 로컬 DB(운영 sync 본)의 메탈마스크 스펙 1,290건 중 협력사 발주는 시험 협력사 1건뿐.

**바꾼 것**

| | 전 | 지금 |
|---|---|---|
| 견적서를 받을 때 | PCB · 메탈마스크 · 부품 Case 자동 생성 | PCB · 부품만(`syncSmtParts` 가 `SMT_TRACKED_PART_KINDS` 만 만든다) |
| [Case 만들기] | 메탈마스크도 | 계약이 받지 않는다(`AdminSmtPartCreateBody.kind` = `pcb` · `parts`, 메탈마스크는 400) |
| 파트 목록(`data.parts`) | 메탈마스크 줄에 Case 번호 | 메탈마스크 줄은 늘 Case 없음(`refId` null · `creatable` false · `blockReason` null) — 시켰는지만 싣는다 |
| 입고 판정 | Case 의 관리자향 선적 입고 확인 | 「이행」 카드에서 담당자가 적는다 — 사급(13.13)과 같은 기록 `sp_smt_supplied`, 이유 `in_house` |
| 조립 게이트 | Case 입고 | `in_house` 가 입고 확인 또는 받지 않음(사유)이어야 조립이 열린다 |
| 대기 목록 | `waiting` 에 Case 의 파트 | `waiting` = 트랙의 파트 + 직접 주문 메탈마스크, `waitingSupplied` = 고객이 보내는 것만(큐의 "(사급)" 표시가 맞게) |
| 고객 문구 | "메탈마스크 생산 중" 등 PCB 트랙의 짧은 문구 | "메탈마스크 준비 중" → "메탈마스크 입고 완료". "보내 주실 자재"에는 들지 않는다 |
| PCB 트랙의 SMT 파트 | `pcb` · `stencil` | `pcb` 만 — 발주 게이트(`smartsmt-part-gate.ts`) · 보낸 견적 풀기(`smartsmt-pricing.ts`) · 진행현황 SQL(`g5-db.ts`) |

- 메탈마스크는 시켰거나(`in_house`) 안 시켰거나(`not_ordered`, 사급) 둘 중 하나라 같은 종류(`stencil`)의 기록이 섞이지 않는다. 시킨 메탈마스크는 조립을 시키지 않은 의뢰에도 싣는다(만들어 들여야 하는 것은 같다).
- 「이행」 카드의 메탈마스크 줄: 머리표 「직접 주문」 · 입고 대기 → [입고 확인…](메모 — 업체 · 원가) · [받지 않음…](사유 — 예: 지난 주문의 메탈마스크 재사용) · [되돌리기]. 주문 전에는 "업체에 직접 주문합니다 — 주문된 뒤 여기서 입고를 적습니다". 카드 머리 수 = `파트 {Case}/{트랙 파트} · 입고 {트랙 파트 입고 + 메탈마스크 끝남}/{트랙 파트 + 메탈마스크} · 사급 {끝남}/{고객이 보내는 것}`.
- 지운 코드: `smtStencilSpecOf`(메탈마스크 프로젝트 사양), 메탈마스크의 내용 견주기(새 견적과 다름).
- 예전에 만든 메탈마스크 파트 줄(`sp_smt_part` kind `stencil`)은 읽지 않는다. 의뢰를 지울 때만 함께 치운다(`discardSmtParts`). 로컬에 하나 남아 있던 것(의뢰 `662263c9c000` 의 PCB Case #21839, 협력사 견적 · 발주 없음, 확정가 20,000원)은 지웠다. new 서버에는 이 브랜치가 아직 올라가지 않아 없다.

**하지 않은 것**

- 업체 · 원가를 칸으로 두지 않았다 — 입고 확인 메모에 적는다. 원가 집계가 필요해지면 칸을 따로 둔다.
- "주문함"(입고 전) 단계 — 메탈마스크는 하루 이틀 걸리는 국내 주문이라 입고만 적는다.
- PCB 트랙의 메탈마스크 단독 주문(category `metalMask`, 스텐실 갈래)은 그대로다 — 이 결정은 SMT 의뢰의 메탈마스크에만 해당한다.

**운영 반영** — DB 변경 없음(이유 `in_house` 는 글자 값). API · 웹만.

**시험** — 단위: `smartsmt-supplied.test.ts`(시킨 메탈마스크 = `in_house`, 조립을 안 시켜도), `smartsmt-assembly.test.ts`(고객 문구 · 대기 목록 · 입고 기록), `smartsmt-parts.test.ts`(Case 를 만들지 않음 · 옛 파트 줄 무시), `smartsmt-materials` · `pricing` · `part-gate`. API 단위 1,961. e2e: `smt-linked` ①(메탈마스크 Case 없음 · [Case 만들기] 400) · ⑥ · ⑦, `smt-order-flow` ④(결제 뒤 「직접 주문」 줄에서 입고 확인).

### 13.17 [가져오기]에 동봉 파일 채우기 — 로컬 개발기에서만 (2026-12-05)

**왜** — 로컬에서 [가져오기]로 받은 견적에는 파일이 없다. SmartSMT 의 가져오기 주소(`GET /api/pricing/envelope`)는 견적서 JSON 하나만 주고(파일은 이름 · 크기 · 해시 목록뿐), SmartSMT 에는 원본을 내주는 주소가 없다 — 원본은 [견적 요청] 때의 전송에만 실려 개발 서버로 간다. 폴러(13.11)가 되받은 의뢰를 로컬에서 지우면 폴러는 다시 가져오지 않으므로(수신 기록으로 "다룬 견적"을 기억한다), 그 뒤 [가져오기]는 파일 없는 견적만 만들었다(실측: 주문 `62ff87972330`).

**무엇을** — 되받을 환경(`SMARTSMT_REPLAY_SOURCE_URL`)이 설정된 곳에서는 [가져오기] · [다시 가져오기]가 끝난 뒤 **그 환경에서 없는 동봉 파일을 받아 붙인다**(`fillSmartsmtPulledQuote`, `smartsmt-replay.ts`). 설정이 없는 운영 · 개발 서버는 예전 그대로다(아무것도 부르지 않는다).

| 항목 | 규칙 |
|---|---|
| 받는 파일 | 그 견적의 목록에서 `missing` 인 파트만. 읽는 주소는 13.11 과 같다(의뢰한 회원의 `owner`) |
| 대조 | 견적서가 적어 둔 **해시와 같은 파일만** 붙는다(`attachSmartsmtFiles`). 그 환경이 해시를 알려 주는데 다르면 받지도 않는다 |
| 작업 상태 | 견적 내용이 그 환경의 견적과 같을 때만 채운다(`isSameSmartsmtContent`) — 다르면 그 상태는 다른 계산의 것이다 |
| 파트 | 파일이 붙으면 `syncSmtParts` — PCB Case 가 생긴다 |
| 수신 기록 | 그 환경의 견적번호로 `duplicate` 한 줄("가져오기 — 견적 … 에 채움") — 폴러가 같은 의뢰를 새 견적으로 또 받지 않는다 |
| 실패 | 가져오기는 성공으로 답하고, 사유를 응답 `data.replay.error` 와 서버 로그에 남긴다 |

- 응답 `AdminSmtPullResponse.data.replay`(선택): `{host, files, missing, error}`. 화면은 가져오기 알림 끝에 한 줄을 덧붙인다(`smtPullReplayNote`) — "동봉 파일 3개를 new.samplepcb.co.kr 에서 받아 붙였습니다".
- 새 견적으로 받으면 화면이 바로 견적 상세로 넘어가므로 알림 대신 「동봉 파일」 카드의 "일치"로 보인다.
- 한계: 그 환경이 전송을 받은 적 없는 의뢰(SmartSMT 에서 [견적 요청]을 누르지 않은 주문)는 채울 파일이 없다. 부품 Case 는 「이행」 카드의 [BOM 견적 만들기]로 잇는다(13.18).

**시험** — 단위: `smartsmt-replay.test.ts`(없는 파트만 · 내용이 다르면 상태 제외 · 해시 다름 · 설정 없음 · 실패), `admin-smt.test.ts`(응답의 `replay` · 채우기 실패에도 200). 실측: 로컬 서버의 `POST /api/admin/smt/pull` 로 `62ff87972330` — 파일 3개 `match` · 작업 상태 · PCB Case 생성.

### 13.18 부품 견적(BOM) 만들기 — 로컬 개발기에서만 (2026-12-05)

**왜** — 되받기 · 가져오기(13.11 · 13.17)로 받은 의뢰의 「이행」 카드에 "부품 구매: 견적서의 부품 견적(BOM)을 찾을 수 없습니다"가 남는다. SmartSMT 는 부품 견적을 **자기가 붙은 환경**(개발 서버)의 BOM API(`/api/svc`)로 만들고 그 번호만 견적서에 싣는다(PARTS 블록 `quote_ref`). 로컬에는 그 번호의 견적이 없다(실측: 주문 `62ff87972330` 의 `quote_ref` 1752 — 로컬에 없음, 개발 서버에는 141줄 · 6세트).

**검토한 길**

| 방식 | 판단 |
|---|---|
| 개발 서버의 BOM 견적을 읽어 로컬에 복사 | 하지 않는다 — 읽기 주소가 주는 것은 화면용 모양이라 분석(시트 · 추출 근거)이 빠지고, 부품 번호(`partId`)가 로컬 카탈로그와 어긋난다 |
| **붙어 있는 BOM 파일로 로컬 견적을 만든다** | **채택** — SmartSMT 가 개발 서버에 한 호출을 로컬에 되풀이한다. 금액은 로컬에서 다시 조회한 값이라 견적서와 다를 수 있다 |

**무엇을** — 「이행」 카드의 부품 줄에 [BOM 견적 만들기]가 생긴다(`SmtBomBuild.vue`). 서버가 뒤에서 만들고(`smartsmt-bom-build.ts`) 화면은 3초마다 지켜본다. 끝나면 그 줄이 「BOM Case #…」로 바뀐다.

| 단계 | 하는 일 |
|---|---|
| 견적 구하기 | 같은 파일(sha256 = `contentHash`)로 만든 이 환경의 서비스 계정 초안이 있으면 그것을 쓴다. 없으면 붙어 있는 BOM 파일을 `POST /api/svc/bom/quotes` 로 올린다 |
| 다 될 때까지 | 분석(`/bom/jobs/:id`) → `prepare` → `build`(인식된 시트 전부) → 공급사 확인이 끝날 때까지 |
| 수량 | 견적서와 같게 `PATCH` — `setQty` = PARTS 블록 `source_qty`(없으면 `quantities.total_set_qty` → `quote.quantity`), `spareQty` 0, 조달 모드 = `quantities.order_type`. SmartSMT 가 넣는 값과 같다(실측: make 5 + spare 1 → setQty 6 · spareQty 0) |
| 잇기 | `createSmtPart(…, { bomQuoteId })` — 그 견적의 복제본이 부품 Case 가 된다(13.6 과 같은 길) |

- **단추가 나오는 조건**: 되받을 환경(`SMARTSMT_REPLAY_SOURCE_URL`)이 설정돼 있고, 부품을 시켰고, 이 환경에 견적서의 BOM 견적이 없고(`NO_BOM_QUOTE`), BOM 파일이 붙어 있을 때. 운영 · 개발 서버는 늘 `unavailable` 이라 아무것도 나오지 않는다. 파일이 없으면 단추 대신 "[다시 가져오기]로 먼저 받으라"는 한 줄.
- **자동이 아니라 단추인 까닭**: 새로 만들면 부품 엔진(8400)이 떠 있어야 하고, 부품 줄 수만큼 공급사 API 조회가 나가며 몇 분 걸린다. 같은 파일의 견적이 있으면 조회 없이 몇 초다.
- **엔진이 꺼져 있으면**: 올리지 못하거나, 수량이 다른 기존 견적을 고치지 못한다(수량을 바꾸면 줄마다 단가를 다시 고르는데, 엔진이 꺼져 있으면 줄이 낡은 값으로 주저앉는다 — 그래서 고치기 전에 엔진을 확인한다). 사유가 줄 아래에 뜨고 [다시 만들기]가 된다.
- **서버가 다시 뜨면**: 작업은 프로세스 안에서 돌아 잊는다. 다시 누르면 만들던 견적(15분 안)을 이어받는다. 분석에서 멈춘 견적은 `buildStatus` 를 `failed` 로 적어 다음에 쓰지 않는다.
- API: `GET · POST /api/admin/smt/orders/:id/bom-build` → `{state, step, message, bomQuoteId}`, `state` = `unavailable · idle · running · failed · linked`.

**시험** — 단위: `smartsmt-bom-build.test.ts` 16건(수량 읽기 · 상태 · 새로 만들기의 호출 순서 · 재사용 · 엔진 꺼짐 · 분석 실패 · 이어받기 기한 · 겹쳐 누르기), `admin-smt.test.ts`(라우트). e2e: `smt-bom-build` 4건 — **고른 사람만 돈다**(`SMT_BOM_BUILD_E2E=1`, 엔진 · 공급사 조회 2줄). 실측: `62ff87972330` 을 로컬 견적 #2276(같은 파일)으로 이어 BOM Case 생성.

### 13.19 e2e — 한 건을 처음부터 끝까지 (2026-12-05)

**왜** — 구간별 스펙(`smt-order-flow` · `smt-linked` · `smt-eq` · `smt-assembly` · `smt-claim`)은 앞 단계를 DB 로 건너뛴다. 그래서 "PCB 트랙이 실제로 만든 입고가 SMT 조립을 여는가", "주문서로 낸 주문이 트랙의 발주 게이트를 여는가" 같은 **이음매**와, 부품 발주 → 입고 → 조립 게이트 구간은 시험이 없었다.

**무엇을**

| 파일 | 내용 |
|---|---|
| `e2e/helpers/smt-journey.ts` | 단계 도구 — 각 단계를 트랙의 **실제 API** 로 밟는다(DB 로 상태를 꽂지 않는다). 수신 `receiveSmtQuote` · 견적 `quotePcbPartByPartner` `quoteBomPartByPartner` · 확정 `confirmSmtReview` · 주문 `orderSmtViaShop`(주문서) `orderSmtByFixture`(지름길) · PCB `fulfillPcbPart`(발주→EQ→생산→선적→입고) · 부품 `fulfillBomPart`(발주→확인→발송→입고) · 사급 `recordSmtSupplied` · 조립 `moveSmtAssembly` · 배송 `shipSmtOrder` `completeSmtOrder` · 정리 `cleanupSmtJourney`(남은 행 수를 돌려준다) |
| `specs/smt-lifecycle-turnkey` | 턴키 한 건, 13단계 — 수신 → 두 트랙 견적 → SMT 확정 → **고객 주문서(무통장)** → 입금 전 게이트 → **관리자 입금확인** → PCB 이행(고객 제조 확인은 **SMT 주문의 주문내역에서 승인**) → 부품 이행 → 메탈마스크 입고 → 고객 확인 요청 한 회차 → 조립 → 배송 → A/S 재작업 → 끝 상태. 고객(영카트 화면) · 관리자(/app/admin) · 협력사(포털 API) · SmartSMT(수신 주소)가 번갈아 움직인다 |
| `specs/smt-lifecycle-combos` | 공정 조합 5개 × 5단계 — 자재 게이트가 조합마다 무엇을 기다리는지 |

| 조합 | 공정 | 기다리는 자재 | 사급 |
|---|---|---|---|
| KITL | 턴키 + 고객이 보내는 부품 줄 3 | PCB · 메탈마스크 · 부품 | 메탈마스크 `in_house` · 부품 `customer_lines` |
| PCBA | PCB + 조립 | PCB | 메탈마스크 · 부품 `not_ordered` |
| NOST | PCB + 부품 + 조립 | PCB · 부품 | 메탈마스크 `not_ordered` |
| ASSY | 조립만 | (Case 없음) | 전부 `not_ordered` |
| NOAS | PCB + 부품 + 메탈마스크(조립 안 시킴) | PCB · 메탈마스크 · 부품 | 메탈마스크 `in_house` 뿐 |

- **견본의 조합** — 공정 목록(`header.processes`)만 줄이면 안 시킨 블록의 금액이 합계에 남는다. 실제 견적서처럼 그 블록을 `included=false` + 사유(`CUSTOMER_SUPPLIED` · `NOT_ORDERED`)로 싣는다.
- **협력사 경로만** — 견적 · 발주는 협력사(`협력1`)로 간다. 공급사(Mouser · DigiKey) 발주서는 실제 카트 API 를 부르므로 타지 않는다.
- **범위 밖** — smteyes 화면(수신 주소부터 시작) · 카드 결제(무통장만) · 실제 전송분 회귀(견적서 판이 바뀔 때 `smartsmt:replay` 로 따로).
- **정리** — 조합의 주문 번호는 `SIM-E2E-<실행>-<조합>`. `cleanupSmtPartCases` 가 번호의 앞머리로 거르므로 조합 이름이 서로의 앞머리가 되면 안 된다.

**실행** — `cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-lifecycle`. 턴키 13건 약 17초, 조합 25건 약 10초. 두 스펙 모두 끝에서 잔재 0 을 단언한다.

**시험하다 본 것**(→ §23 에서 고쳤다) — 조립을 시키지 않은 의뢰(NOAS)도 조립 단계(조립 중 → 검사 중 → 조립 완료)를 밟아야 [배송 처리]가 열린다(`canShip` = 단계가 `done`). 조립 없는 의뢰가 실제로 들어오기 시작하면 단계를 건너뛰게 할지 정한다 — 지금은 스펙이 있는 그대로를 고정한다.

**단계 견본(12-16, 사용자 요청 "각 메뉴별 단계별 흔적을 남겨 줘")** — `specs/smt-showcase.e2e.test.ts`. 다른 스펙과 달리 **지우지 않고 남긴다**: 메뉴마다 · 단계마다 의뢰 하나(22건 — 견적 보내기 전 · 임시 저장 · 견적 보냄 · 입금 대기 · 발주 전 · EQ 승인 대기 · 생산 중 · 운송 중 · 일부 입고 · 생산 대기 · 키팅(먼저 시작) · SMT 작업 · 검사(확인 요청 회신 옴) · 배송 준비 · 배송 중 · 배송 완료 · 클레임 접수 · 재작업 중 · 조립 안 함 · 한 주문에 의뢰 둘 · 조립만(사급 일부))를 만든다. 견적은 서명해 보내고, 트랙은 실제 API, 주문은 고객 주문서(무통장) → 입금확인으로 탄다. 이름은 실제 같은 보드 이름, 희망 납기는 오늘 기준으로 흩는다.
- 실행 `PORTAL_E2E=1 SHOWCASE=1 … npx vitest run smt-showcase`(약 50초) — 옵트인이다(돌릴 때마다 22건이 늘어 메뉴 배지가 커진다). 남긴 목록은 `e2e/output/smt-showcase/<실행>.md`(단계 · 의뢰 · 주문번호 · 상세 주소).
- 지우기 `SHOWCASE_CLEAN=1` — 같은 폴더의 `<실행>.json` 에 적힌 것을 모두 지운다(파일을 지우면 지울 수 없다).
- 같은 이름이 실행마다 겹치므로 고객 견적관리에서 줄은 **의뢰 번호**로 고른다(`orderSmtViaShop`, 한 주문에 여럿 담기 `also`).

### 13.20 메뉴 배지 · 탭 숫자 — 한 정의로 (2026-12-05)

**왜** — 전수 점검에서 SMT 메뉴의 숫자가 네 군데 틀렸고(아래 표), 단계 화면(견적 · 발주·EQ · 선적·입고 · 조립·배송)은 메뉴 배지가 아예 없었다. 숫자를 화면마다 따로 세니 같은 일을 두고 메뉴 · 바깥 탭 · 안쪽 탭이 서로 다른 수를 말했다.

**규칙**

- 바깥 탭 [SMT | PCB | 부품] 의 건수 = 그 탭 안 화면의 **강조 칸**(지금 관리자 차례) 건수 — SMT 건만.
- 왼쪽 메뉴 배지 = 바깥 탭 건수의 합(**발주·EQ 는 §20, 선적·입고는 §22 부터 「전체」 탭의 할 일 — 의뢰 수**). 단계 화면이 아닌 메뉴(주문·결제 · 조립·배송 · 클레임·A/S)는 그 화면의 강조 칸 합.
- 숫자는 서버 한 곳 `GET /api/admin/smt/badge-counts`(`lib/smartsmt-badges.ts`)가 **각 목록과 같은 조건으로** 센다. 메뉴 배지와 단계 화면의 탭이 같은 응답(60초마다)을 쓴다.
- 메뉴를 열면 강조 칸이 먼저 열린다 — 주문·결제는 입금 대기, 생산·납품(§23)은 자재 검수, SMT 탭 안의 PCB 선적은 입고·처리 대기.
- 같은 건이 PCB · 스마트 BOM 메뉴 배지에도 든다(그 트랙의 일이므로). 두 메뉴의 배지를 더하면 겹친다.

| 메뉴 | 배지 = | 서버가 세는 것 |
|---|---|---|
| 견적관리 | 견적 보내기 전 | `sp_smt_order` 확정 안 된 지금 견적. 부품 검토 대기는 더하지 않는다 — 같은 의뢰가 두 번 세어진다(§15) |
| 주문·결제 | 입금 대기 | 주문 · 결제 큐 `awaitingPayment` |
| 발주·EQ | 할 일이 있는 의뢰 수(§20). 탭은 PCB 발주 대기 + EQ 승인 대기 · 부품 발주 대기 + 구매 확인 대기 · SMT 확인 요청 회신 옴 | `po-board` `todo`. 탭은 PCB Case `todo_po`(origin=smt) + 발주 `eq_pending`(SMT 건) · 결제됐는데 발주서 없는 SMT 부품 + 공급사 발주서 `issued` · `sp_smt_eq` `answered` |
| 선적·입고 | PCB 입고·처리 대기 · 부품 내 차례 | 상자 구성원 중 SMT 건이 있는 `pending` · SMT 건의 `adminPending` |
| 생산·납품(§23) | 자재 검수 + 배송 준비 | 조립 큐 `check` + `to_ship` (열린 확인 요청이 있어도 자재 검수 칸에 있으므로 센다). 배송 탭은 기다리는 것 · 보낸 것도 함께 있어 노란 숫자(`toShip`)만 센다 |
| 클레임·A/S | 할 일 | 접수됨 + 검토 중 + 재작업 진행 중 |

**고친 숫자**

| # | 어디 | 틀린 것 | 고침 |
|---|---|---|---|
| 1 | 발주·EQ → PCB 「발주 대기」 (PCB 견적요청 화면의 「요청 대기」도 같은 질의) | 건수가 출처를 무시했다(로컬 실측 전체 14 · SMT 1) | 할 일 건수 질의에 출처를 싣는다(`useAdminPcbTodoCounts(…, useListOrigin())`) |
| 2 | 견적 → 부품 탭 | 목록은 SMT 건만인데 탭 숫자는 전체 BOM 견적(검토 대기 4 · 전체 175 대 SMT 3) | `groupBy` 에도 출처 조건 |
| 3 | 선적·입고 → PCB · 부품 탭 안의 「고객 배송」 칸 | 그 칸의 주문 축은 출처로 거를 수 없어 다른 고객의 주문 수가 섞였다(로컬 배송 처리 대기 33 · 배송 중 1, SMT 건 0) | SMT 탭 안에서는 그 칸을 그리지 않는다 — SMT 의뢰의 고객 배송은 「조립·배송」에서 한다 |
| 4 | 받은 견적 「검토 필요」 · 「금액 미정」 | 이미 확정한 의뢰도 셌다(로컬 6 중 3이 확정) | 확정 안 된 것만(`SMT_ORDER_TAB_WHERE`, `lib/smartsmt-order-tabs.ts`) |

- 고르는 규칙은 목록과 배지가 같은 함수를 쓴다 — SMT 부품 발주 대기 `loadSmtBomAwaiting`, 선적 상자의 출처 `matchesBundleOrigin`(구성원 중 하나라도 SMT 면 SMT 상자), 받은 견적 탭 `SMT_ORDER_TAB_WHERE`, 확인 요청 탭 `SMT_EQ_TAB_WHERE`.
- 견적에서 강조하는 칸은 「견적 보내기 전」 하나다. 「검토 필요」 · 「금액 미정」 탭은 §15 에서 없앴다.

**결정(내 판단)** — 견적 배지는 「견적 보내기 전」(확정 안 된 지금 견적)으로 셌다. 고객이 안 쓰고 버린 견적도 확정 전이면 계속 남는다 — 쌓이면 보관 · 닫기 상태를 따로 둘지 정한다.

**시험**

- 단위: `lib/smartsmt-badges.test.ts`(SMT 건만 · 어느 칸 · 결제 큐 한 번 읽기) · `routes/admin-smt.test.ts`(권한 · `no-store` · 확정 제외 조건).
- e2e `specs/smt-badges.e2e.test.ts` 13건(약 16초) — 지금 DB 그대로 배지 = 각 목록의 강조 칸, 의뢰 한 건이 수신 → 확정 → 주문 → 입금확인 → PCB · 부품 발주 · 선적 · 입고 → 메탈마스크 → 확인 요청 → 조립 · 배송 → 클레임을 지날 때마다 그 칸에 들고 나며 매번 배지 = 목록, 화면에서 메뉴 배지 = 바깥 탭 = 안쪽 강조 탭 합 · 처음 열린 탭이 강조 칸. 전후 차이(+1 · −1)는 다른 건이 움직일 수 있어 단언하지 않는다 — "이 건이 그 칸에 있다" + "배지 = 목록"으로 대신한다.
- 화면 대조용 표식: 워크큐 탭(`QueueTabs`)의 `data-tab` · `data-count` · `data-attention`, 메뉴 링크의 `data-menu` · `data-badge`.

## 14. SmartSMT 회신 「API 추가 사항 · 확인 요청」(견적서 버전 "15") — 확인 · 구현 (2026-12-12)

SmartSMT 가 "담당자가 재전달하는 견적서 부분을 수정했다"며 `2026-12-11_smartSMT_API_추가사항_확인요청.xlsx`(`.tmp/smt-sync/`)를 보냈다. 시트 둘 — **「API 추가 사항」**(통보: 견적서 버전 "15")과 **「확인 요청」**(우리에게 묻는 것 다섯 절).

### 14.0 통보 — 버전 "15" · 실물 확인

| 바뀐 것 | 내용 | 받는 쪽 |
|---|---|---|
| `quote_id` 꼴 | `Q-yymmdd-HHMMSS-{주문 앞 6}-{8hex}`(31자). 가져오기(`/api/pricing/envelope`) 응답은 꼬리 없는 임시 번호(22자) | `quoteId` VARCHAR(100) · 계약 max 100, 꼴을 가정한 코드 없음 — **변경 없음** |
| header 새 칸 | `selected`(고객이 켠 작업) · `inspection_qty` · `shipping_krw` · `legacy` | 모르는 칸은 그대로 보관 — 변경 없음 |
| 부품 줄 새 칸 | `row_idx` · `mpn` · `manufacturer` · `supplier` · `supplier_sku` · `any_vendor_agreed` | 변경 없음(14.2 가 `row_idx` 를 쓴다) |
| 가져오기 409 | `ORDER_CHANGING` — 주문을 고치는 중 | 일반 문구로 안내된다(따로 문구를 두지 않았다) |
| state | `report_facts`(검토서의 사실 묶음) | state 한도 8MiB — 변경 없음 |

**실물(2026-12-12, 주문 `85ad48652b3e` — 사용자가 올린 새 주문)**

| 본 것 | 결과 |
|---|---|
| 가져오기(`.tmp/smteyes/check-v15.ts`, 저장 안 함) | 버전 "15" · 임시 번호 22자 · header 4칸 · 부품 줄 6칸(141줄 모두) |
| 우리 수신 · 화면(`try-v15-shape.ts`) | 수신 검증 통과 · 합계 2,923,039 = 추정 합계 · 확정 견적서 · 카드 10종 모두 읽힌다 |
| 부품 줄 ↔ 우리 BOM 견적(`cmp-v15-bom.cjs`, 견적 1845) | `row_idx` = `sp_bom_quote_item.rowIdx` 141/141, REF · `mpn` · `manufacturer` · `supplier` · `supplier_sku` 도 141/141 일치(판매처 = `selectedOffer.supplier` · `supplierSku`) |
| 전송(사용자 승인 뒤 [견적 요청] 1회, 22:16) | new 가 받음 — `Q-261212-221624-85ad48-5874c738`(31자), `send_stage REQUESTED`, 파일 3, state 약 162KB(`report_facts` 약 95KB). 읽기 주소는 REVIEWING |

- `header.selected` 의 열쇠는 줄 코드가 아니라 줄의 **`rate_key`**(`qa.visual` …)다 — 문서의 "줄 코드"와 다르다(회신에 적었다).
- 못 본 것: 같은 번호 재전송(duplicate) · `ORDER_CHANGING`(일부러 만들 수 없다).
- 시험 의뢰 `85ad48652b3e` 가 new 에 남아 있다(관리자 SMT 주문 삭제로 지울 수 있다).

### 14.1 `staff_edits` — 담당자가 고친 칸 (확인 요청 2절 · 구현)

확정 견적서(`confirmed_envelope`) 맨 위에 **담당자가 직접 고친 칸의 경로 목록**을 싣는다. SmartSMT 가 견적서 화면에서 그 칸을 표시한다.

```json
"staff_edits": [
  { "path": "quote.lines[code=POST-01].amount", "note": null },
  { "path": "quote.integrated.blocks[block=PCB].amount", "note": null },
  { "path": "quote.integrated.blocks[block=PARTS].detail.lines[row_idx=12].unit_price", "note": null }
]
```

| 규칙 | |
|---|---|
| 싣는 칸(부품 줄의 수량 · 단가는 §29.4) | **받은 값과 달라진, 직접 고친 칸**만 — 줄 금액 `quote.lines[code=…].amount` · 블록 금액 `quote.integrated.blocks[block=…].amount` · 부품 줄 `…lines[row_idx=…].qty` / `.unit_price` · 바꾼 부품의 네 칸(14.2 — 한 칸만 달라졌어도 넷 다, §27.1) · 고친 PCB 사양 `header.user_edits.pcb_spec_inputs.{키}`(§27.3) |
| 트랙 확정가 | PCB · 부품 트랙의 확정가로 채운 블록 금액(§13.8)도 받은 값과 다르면 싣는다 — 고객 눈에는 "samplepcb 가 정한 금액"이다(사용자 결정) |
| 안 싣는 칸 | 따라 바뀐 값 — 소계 · 합계 · 부품 줄 금액 · 블록 단가. 같은 값을 다시 넣은 칸 |
| 고친 것이 없으면 | 빈 목록(칸은 언제나 있다) |
| `note` | 언제나 null — 칸마다 메모를 받지 않는다. 전체 안내 글은 `customer_note` |
| 부품 줄 고르기 | `row_idx`. `row_idx` 가 없는 견적서(버전 "14" 이하)는 값은 고치되 부품 줄 경로는 싣지 않는다 |
| SmartSMT 예시와 다른 점 | 우리는 금액을 고친다 — 수량 칸(`header.quantities.*` · 줄의 `count`)은 고치지 않으므로 그 경로는 오지 않는다 |

구현 — 계약 `applySmartsmtReview`(`smartsmt-review.ts`)가 금액을 채우면서 함께 만든다. DB 변경 없음.

### 14.2 부품 줄 네 칸 — 담당자가 부품을 바꾸면 (확인 요청 3절 · 구현)

담당자가 그 의뢰의 **부품 파트**(BOM 견적의 복제본, §13.8)에서 하던 대로 부품을 바꾸면, 확정 견적서의 그 부품 줄 `mpn` · `manufacturer` · `supplier` · `supplier_sku` 가 지금 고른 부품으로 바뀌고 `staff_edits` 에 그 경로가 실린다.
**네 칸의 경로를 함께 싣는다**(12-22, §27.1) — 처음에는 달라진 칸만 실어, 같은 판매처 안에서 바꾼 부품이 SmartSMT 의 작업 화면에 얹히지 않았다.

- 잇는 열쇠 = `row_idx`(= BOM 견적의 줄 차례). 복제본은 원본 줄을 그대로 옮기므로(`cloneBomPart`) 바꾸지 않은 줄은 받은 값과 같다 — 실견적 141줄로 확인(바꾸지 않으면 0건, 한 줄을 바꾸면 그 줄의 네 경로만).
- 후보를 바꾸면 BOM 줄의 `mpn` · `manufacturerName` · `selectedOffer` 가 함께 바뀐다(`bom-quote.ts` 의 후보 선택) — 그 값을 읽는다(`lib/smartsmt-part-selections.ts`).
- 가드 — 하나라도 어긋나면 아무것도 싣지 않는다(부품 줄은 받은 값 그대로): 부품 파트가 **이 견적**의 것이 아니다(`quoteRefId`) · 같은 줄 차례의 REF 가 견적서와 다르다 · 줄 차례가 겹친다. 읽기에 실패해도 확정 견적서는 내준다.
- ~~부품을 바꾼 것만으로 견적서의 줄 금액은 바뀌지 않는다~~ → 12-24 부터 부품 금액이 그 파트의 확정가면 **줄의 수량 · 단가 · 금액도 파트의 값**으로 바뀐다(§29.4). 파트의 확정가가 아닌 금액(직접 넣은 값)이면 전처럼 부품 블록 금액과 부품 줄 고침(§9.6)이 정한다.
- 담당자가 더한 줄(견적서에 없는 줄 차례)은 싣지 않는다 — 견적서에 줄을 더하지 않는다.
- 판매처가 없으면 `supplier` · `supplier_sku` 는 null, 품번 · 제조사가 없으면 빈 글자(버전 "15" 의 표기).

### 14.3 주문 요청 — 고객이 SmartSMT 화면에서 "이대로 주문" (확인 요청 4절 · 구현)

**결정(사용자, 2026-12-12 — 권장안)** — samplepcb 는 "고객이 그 확정을 확인했다"는 **기록만** 받는다. 결제는 지금처럼 고객이 samplepcb 견적관리(`/shop/quotes`)에서 한다(§13). 주문 요청이 카트에 담거나 주문을 만들지 않는다.

`POST /api/smartsmt/orders/{order_id}/order-request` — 인증은 읽기 주소와 같은 토큰. JSON.

```json
{
  "order_id": "85ad48652b3e",
  "quote_id": "Q-261212-221624-85ad48-5874c738",
  "confirmed_at": "2026-12-12T13:30:00.000Z",
  "send_stage": "ORDER_REQUESTED",
  "customer_confirm": { "mb_id": "…", "at": "2026-12-12T14:00:00.000Z" }
}
```

- `quote_id` · `confirmed_at` 은 한 건 조회에서 받은 값을 **그대로** 돌려보낸다 — 고객이 본 확정이 무엇인지 가리킨다. 시각은 같은 순간이면 표기(시간대)가 달라도 된다.
- `customer_confirm.mb_id` 는 그 의뢰의 주인이어야 한다(아니면 없는 의뢰와 같은 404).

| 응답 | 언제 |
|---|---|
| 200 `{ result: true, data: { order_id, quote_id, order_requested_at, duplicate: false } }` | 받았다 |
| 200 … `duplicate: true` | 같은 확정에 대한 요청을 이미 받았다 — `order_requested_at` 은 처음 받은 시각 |
| 409 `NOT_CONFIRMED` | 담당자가 확정하지 않았다(임시 저장 포함) |
| 409 `CONFIRM_CHANGED` | 고객이 본 뒤 확정이 바뀌었다(새 견적 · 다시 확정) — 다시 읽어 보여 준 뒤 보내야 한다 |
| 409 `ORDER_LOCKED` | 이미 주문(결제 진행)된 의뢰 |
| 404 `NOT_FOUND` · 400 `INVALID_REQUEST` · 401 · 503 | 읽기 주소와 같다 |

거절 본문은 견적서 전송과 같은 모양(`{"detail":{"reason","message"}}`).

**읽기 주소에 더한 칸**(목록 · 한 건)

| 칸 | 값 |
|---|---|
| `order_requested_at` | 지금 확정에 대한 주문 요청을 받은 시각. 없거나 **요청 뒤 확정이 바뀌었으면 null** |
| `order_state` | samplepcb 의 주문 상태 — `NONE` · `CART`(장바구니) · `ORDERED`(주문됨 — 새 견적 · 주문 요청을 받지 않는다) · `CANCELED` |

- `review_status` 는 주문 요청 뒤에도 `CONFIRMED` 그대로다 — 값을 더하지 않았다(주문 요청은 `order_requested_at`, 결제는 `order_state` 가 말한다).
- 요청은 **그때의 견적 + 확정 시각**에 묶인다(`sp_smt_order.orderRequestedAt` · `orderRequestedQuoteId` · `orderRequestedConfirmedAt` · `orderRequestedBy`). 담당자가 다시 확정하거나 풀거나 새 견적이 오면 지난 요청이 된다 — 지우지 않고, 읽을 때 견준다(`liveSmtOrderRequest`).
- 관리자 화면 — SMT 받은 견적 목록의 「주문 요청」 배지, 상세 머리의 「고객 주문 요청」 배지(받은 시각은 툴팁). 요청이 있다고 관리자 흐름이 달라지지는 않는다.
- 되받기(§13.11)는 이 계약으로 다른 환경의 읽기 주소를 읽는다 — 옛 판이 두 칸을 안 실어도 읽히게 기본값(null · `NONE`)을 뒀다.

### 14.4 그 밖의 답 (확인 요청 1 · 5절) · 시험 · 운영

| 물음 | 답 |
|---|---|
| 1절 `review_status` 값 | `REVIEWING` · `CONFIRMED` 둘. 임시 저장은 `REVIEWING` |
| 1절 다시 견적 요청하면 | 새 견적이 마지막 견적이 된다 → `REVIEWING` · `confirmed_envelope` null(담당자가 다시 확정할 때까지). 확정한 의뢰는 지금 확정을 읽고 보낸 것만 받고(아니면 409 `CONFIRM_CHANGED`, §33.1), 주문된 의뢰는 전송이 409 `ORDER_LOCKED` |
| 1절 `confirmed_envelope` 의 `quote_id` | 받은 견적서의 번호 그대로(= 한 건 조회의 `quote_id`) |
| 5절 `quote_id` 31자 | 100자까지 그대로 보관. 실물로 확인(14.0) |

**시험** — 단위: `lib/smartsmt-review.test.ts`(staff_edits · 바꾼 부품 8건) · `lib/smartsmt-part-selections.test.ts`(8건) · `lib/smartsmt-orders.test.ts`(주문 요청 판정 · 기록 · 부품 싣기) · `routes/smartsmt-orders.test.ts`(새 칸 · 주문 요청 주소). API 단위 전체 2,031건 통과. 실견적 141줄 — `.tmp/smteyes/try-v15-selections.ts`. e2e 는 아직 안 돌렸다(로컬 DB · API 꺼짐) — 대신 아래 실측.

**운영** — `prisma migrate deploy` 1본(`20261212230000_smartsmt_order_request` — `sp_smt_order` 에 열 4개, 모두 NULL 허용) + API · 웹 재배포. 배포 뒤 SmartSMT 에 회신 문서 `docs/SMARTSMT_CONFIRM_REPLY.html`(판 0.1 — 본문 `.tmp/smt-tools/confirm-reply-body.html`, 빌드 `build-confirm-reply.cjs`)을 전달한다.

**배포 뒤 실측(2026-12-12 밤, new — 시험 의뢰 `85ad48652b3e`, 사용자 "배포했으니 실측")**

관리자 화면은 Aside 로 눌렀고(스크립트 `.tmp/smteyes/d-*.js`), 읽기 주소 · 주문 요청은 SmartSMT 서버처럼 불렀다(`.tmp/smteyes/check-v15-order.ts`).

| 본 것 | 결과 |
|---|---|
| 읽기 주소의 새 칸(확정 전) | 목록 · 한 건에 `order_requested_at: null` · `order_state: "NONE"` |
| 주문 요청 — 확정 전 | 409 `NOT_CONFIRMED` |
| 주문 요청 — 잘못된 요청 | `send_stage` 틀림 400 · 주소 ≠ 본문 `order_id` 400 · 남의 회원 404 |
| 확정까지 — 화면에서 | PCB Case #21415 [확정가 등록] 330,000원 → 부품 Case #1846 [검토 시작] · BOM 10행을 Walsin `0402X104K500CT` → Murata `GRM155R61H104KE14D` 로 변경 · 품목 확인 49건 · [고객 회신 확정](이메일 끔) 932,465원 → SMT 견적의 「견적 확정」에 PCB 300,000원 · 부품 932,465원이 트랙 확정가로 들어옴 → 빈 줄 SMT-P03 30,000 · SMT-P04 0, SMT-P01 40,000→45,000 넣고 [확정] = 3,302,463원 |
| `staff_edits`(한 건 조회) | **8건** — `quote.lines[code=SMT-P01|SMT-P03|SMT-P04].amount` · `blocks[block=PCB].amount` · `blocks[block=PARTS].amount` · `…lines[row_idx=1].mpn` · `.manufacturer` · `.supplier_sku`(판매처는 같은 digikey 라 안 실림). 확정 합계 = 관리자 화면의 합계 |
| 주문 요청 — 확정 뒤 | 확정 시각 1초 앞 · 다른 견적번호 → 409 `CONFIRM_CHANGED` / 그대로 → 200 `duplicate: false` / 한 번 더 → 200 `duplicate: true`(처음 받은 시각) |
| 읽기 주소 · 관리자 화면 | `order_requested_at` 에 받은 시각. 목록 「주문 요청」 · 상세 머리 「고객 주문 요청」 배지(툴팁에 시각) |
| 다시 확정(SMT-P01 46,000 → 3,303,770원) | `order_requested_at` 이 null 로 돌아가고 배지가 사라짐. 예전 확정 시각으로 보낸 요청 → 409 `CONFIRM_CHANGED` |
| SmartSMT 쪽(`smteyes /api/orders/{id}`, GET 만) | `CONFIRMED` · 확정 합계 3,303,770 · 바꾼 부품(Murata)이 이미 전달된다. 다만 확정 견적서에서 `quote` 만 꺼내 `confirmed_quote` 로 넘기고 있어 **맨 위 `staff_edits` 는 아직 넘어가지 않는다** — 회신 문서 4장에 적었다 |

- 못 본 것: `ORDER_LOCKED`(시험 의뢰를 주문하지 않았다) · `order_state` 의 CART · ORDERED · CANCELED.
- **new 에 남긴 시험 상태** — 의뢰 `85ad48652b3e`: PCB Case 확정가 330,000원(시험 값) · 부품 Case 회신 완료(메일 미발송, 미매칭 8건 예외 수용) · SMT 견적 확정 3,303,770원 · 주문 요청은 지난 요청(지금 null). 그 회원(관리자 계정)의 견적관리에 주문 가능으로 보인다. SmartSMT 가 붙여 볼 견본으로 남겨 둔다 — 지우려면 관리자 SMT 주문 삭제.

**남은 것** — ① SmartSMT 가 주문 요청 · `staff_edits` 를 붙인 뒤 왕복 확인 ② 가져오기 409 `ORDER_CHANGING` 의 안내 문구("잠시 뒤 다시") ③ `header.selected`(rate_key)를 관리자 화면에서 쓸지.

## 15. 견적관리 — 「받은 견적」과 「견적」을 하나로 (2026-12-15 구현)

**왜** — 두 메뉴가 같은 의뢰 목록을 보였다. 「견적」의 [SMT 견적 | PCB | 부품] 가운데 SMT 견적 탭은 「받은 견적」과 같은 화면이었고, PCB · 부품 탭은 그 트랙의 메뉴(PCB 진행현황 · BOM 견적관리)에서 출처를 SMT 로 거른 것과 같았다.

**사용자 결정(12-15)** — 「견적」 메뉴를 없애고 「받은 견적」을 「견적관리」로 부른다. 칸은 견적번호 · 고객 · 요청 조달 방식 · 견적 검토 상태 · 희망 납기 · 수량 · 금액(참고 `SMT_Eyes_Admin_R43.html` 견적접수 목록의 칸 이름만). 의뢰 이름은 견적번호 아래 작게, 처음 여는 탭은 「견적 보내기 전」, 탭은 셋.

| 칸 | 보이는 것 |
|---|---|
| 견적번호 | 마지막 견적의 번호 + 의뢰 이름(`header.title`, 없으면 제조 파일 이름). 주문 번호 · 받은 견적 수는 툴팁 |
| 고객 | 이름 · 아이디, 회원 대조에 실패하면 「회원 아님」 |
| 요청 조달 방식 | PCB · 전자부품 · 메탈마스크마다 **도급 / 일부 사급 / 사급 / 해당 없음**. 셋이 같으면 「전체 · 도급」. 시킨 공정이면 도급(부품은 사급 줄이 섞이면 일부 사급), 안 시켰는데 조립은 시켰으면 사급, 조립도 안 시켰으면 해당 없음(`smtSupplyModes`) |
| 견적 검토 상태 | 보내기 전 — 시킨 PCB · 부품과 SMT 가 저마다 **대기 / 검토 중 / 확정 / 연결 없음**. PCB · 부품 표지를 누르면 그 Case 로 간다. 보낸 뒤 — 「견적 보냄」 + 주문 상태 · 「주문 요청」(§14.3) |
| 희망 납기 | `header.due_date`. 없으면 「미지정」 |
| 수량 | 세트 수 |
| 금액 (VAT 포함) | 확정해 보낸 합계. 그 전은 SmartSMT 의 계산이라 「추정」, 그것도 없으면 「미정」 |

- **뺀 칸** — 주문 번호 · 샘플/양산 · 견적 수 · 받은 시각 · SMT 작업비 · 「합계 막힘」 · 「검토 필요」 · 「가져오기」 표지. 모두 견적 상세에 있다.
- **탭** — 전체 / 견적 보내기 전(강조 · 처음 열림) / 견적 보냄. 「검토 필요」(`review`) · 「합계 미확정」(`undetermined`)은 계약에서도 없앴다.
- **찾기** — 견적번호(지난 견적의 번호도) · 의뢰 이름 · 주문 번호 · 고객 이름 · 아이디. 연동 상태의 주문 번호 링크는 「전체」 탭으로 연다(보낸 견적일 수 있다).
- **트랙의 상태**는 상세의 금액과 같은 판정을 쓴다(`pcbTrackValue` · `bomTrackValue`, `lib/smartsmt-pricing.ts`) — 목록용 `loadSmtOrderTracks` 가 한 쪽의 의뢰를 한 번에 읽는다. 확정 전의 「검토 중」은 PCB 는 협력사 견적요청을 보냈을 때, 부품은 검토를 시작했을 때다.
- **배지** — 「견적 보내기 전」 하나(`badge-counts` 의 `quotes`, 옛 `pricing`). PCB · 부품의 할 일은 그 트랙의 메뉴 배지에 그대로 든다.
- **옛 주소** — `/admin/smt/pricing` 은 견적관리로 넘긴다(SMT 탭의 검색 · 탭은 지키고, PCB · 부품 탭의 것은 버린다). 발주·EQ · 선적·입고의 [PCB | 부품] 탭은 그대로다.

**시험** — 단위: `smartsmt-supplied.test.ts`(조달 방식) · `smartsmt-pricing.test.ts`(트랙 상태) · `smartsmt.test.ts`(납기 날짜) · `smartsmt-badges.test.ts` · `routes/admin-smt.test.ts`(목록의 새 칸 · 검색 조건). e2e: `admin-smt`(칸 · 탭 · 지난 번호로 찾기 · PCB Case 왕복 · 옛 주소) · `smt-badges` · `smt-linked` · `smt-eq` · `smt-order-flow`.

**운영** — `prisma migrate deploy` 1본(`20261215170000_smartsmt_due_on` — `sp_smt_quote.dueOn` 추가 + 이미 받은 견적을 견적서 원문에서 채움) + API · 웹 함께 재배포(배지 응답 모양이 바뀌었다).

## 16. 상세의 「주요 내용」 — 예상 견적과 같은 네 묶음, 상세는 팝업 (2026-12-15 구현)

**왜** — 견적 상세의 「주문 내용」은 카드 여덟 장이 한 줄로 늘어서 있어 예상 견적(통합 견적서)의 묶음과 맞춰 보기 어려웠고, 펼치면 화면이 길어졌다(부품 카드 하나가 2,800px).

**사용자 결정(12-15)** — 예상 견적처럼 PCB · PARTS · 메탈마스크 · PCBA 로 묶고, [상세보기]는 펼침이 아니라 팝업으로. 견적서에 없는 NC 는 PARTS 에 둔다. 나머지는 권장안대로.

| 묶음 | 항목 | 묶음 합계 |
|---|---|---|
| PCB | PCB 제작 | PCB 금액 |
| PARTS | 부품 구매 · NC | **부품 구매만** — NC 는 0원이 아니라 「금액 제외」 |
| 메탈마스크 | 메탈마스크 | 메탈마스크 금액 |
| PCBA | SMT 조립 · 수삽 · 추가 작업 · 검사 · 기본 제공 작업 | 더한 값. 미정 줄이 있으면 「확인 필요 N건 + 금액」 |

- **줄에 남긴 것** — 요약 · 금액 · 「확인 N」 · 「가격 없음 N종」 · 「대체품 N종」 · 「담당자 변경 N」 · 확정가 표지. 팝업을 열지 않아도 볼 것이 있는지 안다.
- **간접비 · 기업이윤 · 배송은 넣지 않는다** — 오른쪽 「분석 결과」에 있다. 그래서 네 묶음의 합은 공급가액이 아니다(표 머리에 적었다).
- **팝업은 묶음마다 하나** — 자세히 볼 항목이 둘 이상이면 탭으로 옮겨 다닌다(PARTS: 부품 구매 | NC, PCBA: SMT 조립 | 수삽 | 추가 작업 · 검사). 줄의 [상세보기]가 그 항목의 탭으로 연다. 시키지 않은 공정과 기본 제공 작업은 줄이 전부라 단추가 없다. [모두 펼치기]는 없앴다.
- **확정 금액을 고칠 수 있는 팝업**(추가 작업이 있는 PCBA, BOM 단가를 가져올 수 있는 PARTS)은 아래에 **확정 합계**를 늘 보인다 — 팝업이 오른쪽 「견적 확정」 패널을 가리기 때문이다. 저장은 전처럼 [임시 저장] · [확정]이고, 닫아도 입력이 남는다(켜 두고 금액을 안 넣은 줄까지 — `smt-addon-picks.ts`). SmartSMT 원본으로 보면 합계 대신 고칠 수 없는 까닭을 적는다.
- **부품 구매에서 옮겨 가는 것** — [품목 확인 열기] · [부품 줄 열기]는 팝업을 닫고 그 자리로 옮긴다. [후보·근거]는 팝업을 둔 채 후보 서랍을 위에 띄운다(BOM 견적을 읽지 못하면 팝업을 닫고 오류가 있는 「부품 품목 확인」으로). [BOM 단가 가져오기]는 팝업을 둔 채 가져온 줄 수와 확정 합계가 바로 바뀐다(전에는 견적 확정 표를 폈다).
- 「견적 확정」 표는 전처럼 그 자리에서 편다.

| 부분 | 내용 |
|---|---|
| 묶음 · 줄 | `smt-order-items.ts` `readSmtOrderGroups` — 항목마다의 요약 · 금액 · 확인 건수와 묶음 합계. 읽기 모듈(`smt-pcb` …)은 그대로다 |
| 화면 | `SmtOrderItems.vue`(표) · `SmtOrderItemDialog.vue`(팝업 틀 · 탭 · 확정 합계) · `SmtItemDetail.vue`(본문 틀) · `Smt○○Detail.vue` 일곱(옛 `Smt○○Card.vue` 의 본문). `SmtBasicWorkCard.vue` 는 없앴다 |
| 겹침 | 창은 body 에 붙은 순서로 쌓인다(모두 z-50) — 「부품 품목 확인」이 팝업보다 먼저 떠 있으면 후보 서랍이 팝업 아래에 깔린다. `SmtPartsReview.vue` 가 서랍을 부를 때마다 새로 붙인다(`layerKey`) |

**시험** — e2e `admin-smt`: 묶음 순서 · 합계 · 금액 제외, 탭 이동, 추가 작업의 확정 합계 · 닫았다 열기 · 원본 보기 잠금, [부품 줄 열기] · [품목 확인 열기]의 이동, 팝업 위 후보 서랍(Esc 는 서랍만 닫는다) · 부품 변경, BOM 읽기 실패, BOM 단가 가져오기.

**운영** — 웹만 다시 배포하면 된다(계약 · API · DB 변경 없음).

## 17. 상세의 순서 정리 — 「고객 요청」을 맨 위로 (2026-12-15 구현)

**왜** — 고객이 무엇을 요청했는지가 화면 아래의 「고객 요청」(글)과 접힌 「견적서 정보」(수량 · 조건 · 납기)에 흩어져 있었다. 주문된 의뢰는 「고객 확인 요청」 · 「클레임 · A/S」가 먼저 나와 「주요 내용」이 더 밀렸다.

**사용자 결정(12-15)** — 참고 `SMT_Eyes_Admin_R43.html` 접수 상세의 「고객 요청」 카드를 맨 위에 둔다. 「고객 확인 요청」은 정리하고 「클레임 · A/S」와 함께 아래로, 「견적서 정보」는 없애고 필요한 것만 고객 요청에, 「요율 · 제어값」 · 「원문」은 숨긴다. 나머지는 권장안대로.

**순서** — 머리 → **고객 요청** → 주요 내용(「이행」 카드는 여기에 합쳤다, §18 · 오른쪽은 견적 확정 · 분석 결과) → 견적 확정 표 → **고객 확인 요청** → **클레임 · A/S** → 동봉 파일 → 견적 이력 → 통합 합계 블록 → 경고.

| 「고객 요청」의 칸 | 값 |
|---|---|
| 고객사 | 회원 정보의 회사명, 없으면 견적서의 이름 · 아이디. 회원 대조에 실패하면 「회원 아님」 |
| 고객 담당자 | 회원 정보의 이름 · 연락처 · 이메일(`recipient`, 예상 견적의 수신과 같은 값) |
| 조립 수량 | 합계 세트 · 샘플/양산, 아래 작게 「제작 5 + 예비 1 · PCB 가격 기준 10장」. 합계 칸이 없는 옛 양식(0.3)은 온 칸을 이름과 함께 |
| 희망 납기 | `header.due_date`, 없으면 「미지정」. 긴급 요청(`preorder.rush`)이면 「긴급 제작」 |
| 부품 공급 형태 | 릴 · 컷테이프(`preorder.parts_form`), 컷테이프 종수 |
| 조립 조건 | 실장 면 · 리플로우 · 포장. 조립을 시키지 않았으면 그렇게 적는다 |
| 조달 방식 | PCB · 전자부품 · 메탈마스크마다 — 견적관리 목록(§15)과 같은 판정. 상세 응답의 `supply` |
| 값이 있을 때만 | 주문 유형(재주문) · 메탈마스크 재사용 · 수삽 핀 수 · 피더 칸 수 · 고정지그 · 검사 수량 · 지역 |
| 글 | 고객 요청사항 · 추가 요청 · 추가 작업 — 있을 때만 |

- **시안에서 안 가져온 칸** — 「통합 담당자」(우리 쪽에 담당자 배정이 없다). **뺀 칸** — 견적서 비고 · 주의 문구(고객이 쓴 글이 아니다, 예상 견적 창에 있다).
- **고객 확인 요청** — 보낸 요청이 없으면 한 줄과 [확인 요청 쓰기]만. 없애지 않은 까닭은 끝나지 않은 요청이 조립 단계를 막기 때문이다(§13.9).
- **아래로 내린 것을 놓치지 않게** — 할 일이 남았으면 머리에 「확인 요청 N건(· 회신 옴)」 · 「클레임 N건 처리 중」 배지. 누르면 그 자리로 내려간다. 「SMT 확인 요청」 · 「클레임·A/S」 목록과 회신 알림 메일의 링크는 주소 끝의 `#eq` · `#claims` 로 그 카드에서 연다. 클레임의 「할 일」은 큐와 같은 뜻이다(계약 `isSmtClaimPending` — 접수됨 · 검토 중 · 재발송 전 재작업).
- **「견적서 정보」의 나머지** — 견적서 판은 「견적 이력」의 칸으로(만든 · 받은 시각은 원래 있다), 요율 판은 「요율 · 제어값」 안으로.
- **점검용 구획** — 상세 주소에 `?debug=1` 을 붙이면 「요율 · 제어값」 · 「원문 (견적서 JSON)」이 맨 아래에 접힌 채로 나온다. SmartSMT 와 값이 다를 때 원인을 찾는 자리다. 이력의 다른 견적으로 옮겨 가도 유지된다.

| 부분 | 내용 |
|---|---|
| 화면 | `SmtRequestCard.vue` · `smt-request.ts`(`readSmtRequest` — `smt-envelope.ts` 의 조건 · 수량 · 요청을 옮겨 왔다) · `SmtQuotePage.vue`(순서 · 배지 · 바로가기 · `?debug=1`) · `SmtEqCard.vue`(한 줄 모양) · `smt-navigation.ts`(`smtQuoteTo` 의 `section` · `debug`) |
| 계약 · API | 상세 응답에 `supply` · 이력의 `envelopeVersion`. `SMARTSMT_PARTS_FORM_LABELS` · `isSmtClaimPending` |

**시험** — 단위 `routes/admin-smt.test.ts`(조달 방식 · 이력의 판). e2e: `admin-smt`(카드의 칸 · 순서 · 숨김과 `?debug=1`) · `smt-eq`(한 줄 모양 · 배지 · `#eq`) · `smt-claim`(배지 · `#claims`).

**운영** — API · 웹 함께 재배포(상세 응답 모양이 바뀌었다). DB 변경 없음.

## 18. 「이행」을 「주요 내용」에 합치기 — 묶음마다 진행 줄 (2026-12-15 구현)

**왜** — 「이행」 카드(PCB · 부품 · 메탈마스크 · SMT 조립의 진행)와 「주요 내용」 카드(같은 네 가지의 내용 · 금액)가 위아래로 따로 있어, 한 공정을 보려면 두 카드를 오가야 했다. 「이행」이라는 이름도 뜻이 잘 전해지지 않았다.

**사용자 결정(12-15)** — 두 카드를 합치고 [Case 열기]와 [상세보기]는 둘 다 남긴다. 나머지는 권장안대로.

**짜임** — 묶음 머리 = 이름 · 금액 + **진행 줄**, 그 아래 항목 줄. [Case 열기]는 묶음에 하나(진행 줄), [상세보기]는 항목마다 하나(§16).

| 묶음 | 진행 줄 |
|---|---|
| PCB · PARTS | Case 번호 · 입고 완료 · 새 견적과 다름 · 진행 한 줄 + [다시 만들기] · [Case 열기]. Case 가 없으면 까닭과 [Case 만들기](로컬은 [BOM 견적 만들기], §13.18). 시키지 않았으면 고객이 보내는 자재의 입고(§13.13). 부품을 시켰지만 일부가 사급이면 줄이 하나 더 선다 |
| 메탈마스크 | PCB 와 같은 Case 진행 줄(§19 — 발주 전이면 [받지 않음…]). Case 가 없거나 사급이면 입고 상태 + [받지 않음…] · [입고 확인…] · [되돌리기] |
| PCBA | 조립 단계 · 배송 중/완료 · 확인 요청 N건 진행 중 · 안내 + 「이력 N건」 · [되돌리기] · [조립 시작] … · [배송 처리] · [배송 완료 처리] |

- **카드 머리** — 「파트 2 / 2 · 입고 1 / 3 · 사급 0 / 1」(세는 법은 §13.16 그대로).
- **시키지 않은 공정의 묶음** — 주문된 뒤에는 고객이 보내는 자재의 입고를 적어야 하므로, 견적서에 항목이 없어도 묶음이 남는다(금액은 「—」). 주문 전이라 할 일이 없으면 진행 줄도 묶음도 없다.
- **조립 이력은 접는다** — 「이력 N건」을 누르면 모두 보인다(전에는 최근 5건이 늘 펼쳐져 있었다).
- **SmartSMT 원본으로 볼 때** — 금액만 원본으로 바뀐다. 진행 줄은 견적서가 아니라 의뢰의 것이라 그대로 보이고 단추도 움직인다.
- **실패 알림** — 누른 묶음의 진행 줄 아래에 적는다. 카드가 길어 머리에 두면 보이지 않는다.
- **오른쪽 「견적 확정」 패널의 [Case 열기]는 뺐다** — 확정 상태와 금액만 남는다. 가는 길은 진행 줄 하나다.

| 부분 | 내용 |
|---|---|
| 상태 · 동작 | `smt-fulfillment.ts` `useSmtFulfillment` — 옛 `SmtFulfillmentCard.vue` 의 로직을 옮긴 것(Case 만들기 · 입고 적기 · 조립 단계 · 배송) |
| 화면 | `SmtGroupProgress.vue`(진행 줄) · `SmtOrderItems.vue`(묶음 머리에 끼운다 · 배송 대화상자) · `SmtReviewPanel.vue`(링크 제거). `SmtFulfillmentCard.vue` 는 없앴다 |
| 묶음 | `readSmtOrderGroups` 의 `progressGroups` — 진행 줄이 있는 묶음은 항목이 없어도 남긴다 |
| 계약 | 배송을 막는 문구(`SMT_ASSEMBLY_INCOMPLETE_MESSAGE`)가 「주요 내용」의 PCBA 묶음을 가리킨다 |

**시험** — e2e: `smt-assembly`(이력 접기 · 시키지 않은 메탈마스크의 묶음 · 조립 · 배송) · `smt-linked`(진행 줄의 [Case 열기] · 패널에 링크 없음) · `admin-smt`(원본 보기에서도 진행 줄 유지) · `smt-order-flow` · `smt-eq` · `smt-lifecycle-turnkey`(진행 줄의 단추).

**운영** — API · 웹 함께 재배포(배송을 막는 문구가 API 에서 나온다). DB 변경 없음.

## 19. 「메탈마스크」 메뉴 — SMT 의뢰의 메탈마스크를 PCB 와 같은 프로세스로 (2026-12-15 구현)

§13.16(직접 주문)을 뒤집는다. SMT 의뢰의 메탈마스크도 협력사 견적요청 → 회신 → 선정 → 가격 → 발주 → 확인 → 생산 → 선적 → 입고 · 송금을 거치고, 주문 · 결제 · 고객 배송 · 클레임은 SMT 메뉴에서 한다.

**사용자 결정(12-15)**

1. 협력사 견적 · 발주로 실제 운영한다 — PCB 와 같은 프로세스.
2. SMT 견적에 들어가는 금액은 Case 의 **공급가**(부가세 · 마진 전). 메탈마스크는 직접비라 간접비 · 이윤이 SMT 견적에서 따로 붙는다.
3. 메탈마스크 가격이 확정되지 않아도 SMT 견적을 보낼 수 있다(SmartSMT 금액 그대로). 확정되면 그 값을 쓴다.
4. 제작 사양은 기본값으로 채우고 담당자가 고친다. 협력사의 좌표파일은 SMT 건에서 선택이다.
5. 단독 주문 메탈마스크(category `metalMask`)는 지금처럼 PCB 메뉴에 둔다. 새 메뉴는 SMT 의뢰의 것만 본다.

### 19.1 메뉴와 화면

- PCB 와 같은 레벨의 「메탈마스크」 — 진행현황 · 견적요청 · 발주 · 확인 · 송금 · 선적 · 입고(`/admin/metalmask/*`, 라우트 `admin-mask-*`).
- **화면을 따로 만들지 않는다.** `MaskScope.vue` 가 출처 `stencil` 을 내려 주면 그 안의 PCB 화면이 목록을 거르고, 이름 · 길 · 금액 표기를 바꾼다(`next/lib/pcb-track.ts` `usePcbTrack`). SMT 메뉴의 발주 · EQ / 선적 · 입고에도 같은 방법으로 메탈마스크 탭을 둔다.
- **출처**(`ADMIN_PCB_CASE_ORIGINS`) — `stencil` 은 SMT 의뢰의 메탈마스크만, `all` · `direct` · `smt` 는 그것을 뺀다. 그래서 한 건이 PCB 메뉴와 메탈마스크 메뉴에 함께 서지 않는다. 송금도 같이 갈린다.
- **Case 주소** — 메탈마스크 Case 를 PCB 주소로 열면 메탈마스크 주소로 바로잡는다(반대도 같다).
- Case 에는 견적서 발송 · 고객 주문 칸이 없다. 금액은 공급가로 적고 보인다(저장은 다른 Case 와 같은 부가세 포함 `finalPrice`).

### 19.2 규칙

| 때 | 규칙 |
|---|---|
| 견적서를 받을 때 | 메탈마스크를 시켰고 제조 파일(거버)이 있으면 Case 를 만든다(`[SMT 메탈마스크] …`, 고객 없음 · 카트 줄 없음). 기존 것을 다시 쓰는 의뢰(`metal_mask_supply = REUSE`)는 자동으로 만들지 않는다 — SMT 상세의 [Case 만들기]로는 된다 |
| 제작 사양 | 자사 주문에서 가장 흔한 값 — Non Framework · 300x400 · 0.12mm. 면은 조립 면, 수량은 세트 수. 협력사 요청 글에는 "제작 사양과 제조 파일을 확인해 주세요"를 적는다 |
| SMT 견적 | 공급가가 정해지면 견적 줄 `STN-01` 에 들어가 잠긴다. 정해지기 전에는 잠그지 않는다 |
| 보낸 견적 | 메탈마스크의 공급가가 바뀌어도 **풀지 않는다**. 다시 보낼 때 그 값이 들어간다(PCB · 부품은 풀린다, §13.8) |
| 주문된 뒤 | 공급가를 고칠 수 없다(`ALREADY_ORDERED`). 확정가 대기에도 서지 않는다 |
| 발주 | SMT 주문이 결제된 뒤에만(PCB 파트와 같은 게이트) |
| 좌표파일 | 선택 — 고객이 내려받을 화면이 없다(`pcbCoordRequired`, 단독 주문은 그대로 필수) |
| 입고 | Case 의 선적에서 확인하면 조립 게이트가 열린다. SMT 상세에서는 따로 적지 않는다(`TRACKED`) |
| [받지 않음…] | 보유한 것을 쓰기로 했을 때. **발주 전에만**(발주한 뒤는 `PO_ISSUED`). 적으면 메탈마스크 메뉴의 할 일에서 빠지고 Case 를 새로 만들지 않는다(`SETTLED`) |
| Case 가 없는 메탈마스크 | 제조 파일이 없거나 재사용이거나 옛 의뢰 — 담당자가 SMT 상세에서 입고를 적는다(`in_house`, §13.16 그대로). 12-31 부터 PCB 도 같다(§34.4) |
| 배지 | `GET /api/admin/smt/badge-counts` 의 `mask`(견적요청 · 발주 · 송금 · 선적) — PCB 배지와 같은 조건을 출처만 바꿔 센다(§13.20) |

### 19.3 알아 둘 것

- **이미 받은 의뢰에는 Case 가 없다** — SMT 상세 메탈마스크 묶음의 [Case 만들기]로 만든다. 일괄로 만들지 않는다.
- **운영** — DB 변경 없음. API · 웹을 함께 재배포한다(응답 모양이 바뀌었다).

**시험** — 단위: `smartsmt-{part-gate,badges,materials,supplied,assembly,pricing,parts}` · `pcb-stencil-track` · `admin-smt`. e2e: `smt-mask`(M01~M08 — 수신부터 입고 · 조립 게이트까지, 두 메뉴가 갈리는 것 포함) · `smt-linked` · `smt-badges` · `smt-lifecycle-combos` · `smt-lifecycle-turnkey` · `smt-order-flow` · `smt-assembly`.

## 20. 발주·EQ 「전체」 — 의뢰 하나를 한 묶음으로 (2026-12-15 구현)

**왜** — 발주·EQ 가 [PCB | 메탈마스크 | 부품 | SMT 확인 요청]으로만 갈려 있어 한 의뢰가 어디까지 왔는지 한눈에 볼 곳이 없었다. 부품 탭은 발주서 단위라 같은 이름의 의뢰가 섞이면 구분되지 않았고, **Case 가 없는 메탈마스크**(제조 파일 없음 · 재사용 · 옛 의뢰, §19.2)는 어느 탭에도 나오지 않았다.

**사용자 결정(12-15)** — 「전체」 탭을 더해 견적(의뢰) 하나를 묶어 보인다. 참고는 `SMT_Eyes_Admin_R43.html` 의 발주·EQ 목록(느낌만). 목록부터 하고 상세(SMT 상세의 진행 줄 보강)는 따로 정한다.

### 20.1 화면

- 탭 순서 — **전체(처음 열림)** · PCB · 부품 · 메탈마스크 · SMT 확인 요청. 견적서 · SMT 상세의 「주요 내용」과 같은 순서이고, 선적·입고의 탭도 같이 맞췄다.
- 왼쪽 칸(의뢰 · 고객명 · 희망 납기)은 의뢰마다 한 번(rowspan), 오른쪽은 항목마다 한 줄 — 진행 · 업체 · 발주가 · 업체 납기 · EQ·확인 · 단추.
- 부품 발주서가 여럿이면 「DigiKey 외 2곳」과 합계로 줄인다. 목록에서는 펼치지 않는다.
- 단추는 그 일을 하는 곳으로 간다 — 그 트랙의 Case, Case 없는 줄은 SMT 상세, 고객 확인 요청의 회신은 SMT 상세의 `#eq`. 돌아가기는 이 목록의 같은 자리(탭 · 쪽 · 검색어)다.
- **관리자 차례인 줄만 파란 단추**, 나머지는 [보기]. 배송한 의뢰는 흐리게 보인다.
- 희망 납기가 빠른 순(없는 것은 뒤에 먼저 주문한 순), 한 쪽에 의뢰 10건. 사흘 안이거나 지났으면 붉게 적는다.

| 칸 | 들어가는 의뢰 |
|---|---|
| 할 일(처음 열림) | 한 줄이라도 관리자 차례 |
| 진행 중 | 관리자 차례는 없고 협력사 · 고객을 기다린다 |
| 발주 끝 | 발주 쪽 일이 끝났다 — 입고는 「선적·입고」가 본다 |
| 전체 | 배송한 의뢰까지 |

### 20.2 규칙

- **모수는 의뢰**다 — 결제된 지금 줄(`paidSmtLines`, 조립·배송 큐와 같은 함수). 저장하지 않고 각 트랙에서 읽는다(`lib/smartsmt-po-board.ts`, `GET /api/admin/smt/po-board`).
- **줄의 상태와 차례는 계약 하나** — `SMT_PO_ROW_STATES` · `SMT_PO_STATE_TURNS` · `smtPoRowTurn`(`schemas/smartsmt-po-board.ts`). 파란 단추와 「할 일」 칸이 같은 함수를 쓴다.

| 차례 | 상태 |
|---|---|
| 관리자 | Case 없음 · 견적요청 전 · 협력사 선정 필요 · 발주 전 · 구매 확인 · EQ(확인) 승인 대기 · 부족분 발주 필요 · 확인 요청 회신 옴 |
| 기다림 | 협력사 회신 대기 · 협력사 확인 중 · 고객 회신 대기 · 생산 중 |
| 끝 | 생산 완료 · 구매 완료 · 선적 중 · 입고 완료 · 고객 제공 · 받지 않음 |

- 업체 · 발주가 · 납기는 **우리가 낸 발주서**(최상위, 최신 회차)의 것이다 — 마스터딜러를 거쳐도 우리 원가다. EQ 의 차례 · 회차는 실제로 EQ 가 도는 발주서(위임하면 하위)에서 읽는다.
- 시킨 메탈마스크를 이미 적었으면(입고 · 받지 않음) 그 기록이 Case 보다 앞선다(§19).
- 조립에 대한 고객 확인 요청이 열려 있으면 「SMT 조립」 줄이 하나 더 선다. 부품 확인 요청은 부품 줄의 EQ·확인 칸에 보인다.
- **메뉴 배지는 「전체」의 할 일(의뢰 수)** 이다(선적·입고도 같다, §22) — 탭은 Case · 발주서를 세어 더하면 한 의뢰가 여러 번 세어지고 Case 없는 자재는 빠진다. 「전체 2 · 부품 6」처럼 탭마다 단위가 다르다.
- 「할 일」과 트랙 탭의 강조 칸이 늘 같지는 않다 — 트랙 탭은 발주 전이면 모두 발주 대기로 세지만, 「전체」는 협력사 견적이나 고객의 EQ 회신을 기다리는 것을 「진행 중」에 둔다.

### 20.3 함께 고친 것

| # | 어디 | 틀린 것 | 고침 |
|---|---|---|---|
| 1 | PCB · 메탈마스크 발주 대기 · 요청 대기(`TodoQueue.vue`) | SMT 의뢰의 고객이 「비회원」으로 보였다 | 행에 [SMT] 표지를 넘겨 의뢰한 고객의 아이디를 쓴다 |
| 2 | 부품 발주 | 공급사 발주서의 구매 확인(관리자 차례)이 「확인 대기」에 섞여 배지에 잡히지 않았다(로컬 실측 6건인데 0) | 「구매 확인 대기」(공급사) · 「확인 대기」(협력사)로 가르고 앞의 것을 강조한다. `bom-pos` 의 `tab=purchase` · `reply`(`issued` 는 둘의 합, 옛 화면이 쓴다). **스마트 BOM 메뉴의 발주 화면 · 배지도 같이 바뀐다** |
| 3 | 부품 발주 | 발주서 줄에 의뢰 번호 · 고객이 없었다 | SMT 건은 이름 아래에 적는다 |
| 4 | 부품 발주 · 선적 | SMT 메뉴에서 연 BOM Case 의 돌아가기가 BOM 진행현황으로 갔다 | 지금 주소를 실어 보낸다(`smartbomCaseTo` 의 `returnTo`) |
| 5 | PCB · 메탈마스크 Case 삭제 | 결제된 SMT 의뢰의 파트가 발주 전이면 「결제된 주문」으로 막히지 않았다(자기 카트 줄이 없어서) | 상위 SMT 주문의 결제를 본다(`loadSmtPaidRefIds` → `smtOrderPaid`). 강제 삭제는 전처럼 되고, 상위 주문은 건드리지 않는다 |

- 선적·입고 탭에서 SMT 상세로 갔을 때도 그 목록으로 돌아온다(`SMT_RETURN_PATHS`).

**남은 것**

- 부품 Case 삭제(스마트 BOM)에도 5와 같은 구멍이 있다 — 강제 삭제의 안내가 "주문 · 결제 기록까지 삭제"라 SMT 파트에 맞는 글과 함께 고쳐야 한다.
- 상세는 §21 에서 했다.

**시험** — 단위: `smartsmt-po-board` 24 · `pcb-case-delete` 3 · `smartsmt-badges` · `smartsmt-part-gate` · `admin-smt`. e2e: `smt-badges`(한 건이 수신에서 클레임까지 가는 동안 「전체」의 줄과 칸 · 삭제가 막히는지 · 단추의 왕복). 회귀: `smt-eq` · `smt-assembly` · `smt-order-flow` · `smt-linked` · `smt-mask` · `smt-claim` · `smt-lifecycle-*` · `admin-smt`.

**운영** — DB 변경 없음. API · 웹을 함께 재배포한다(배지 응답 모양이 바뀌었다).

## 21. SMT 상세 「발주·EQ」 탭 — 결제된 의뢰를 발주 담당자의 눈으로 (2026-12-15 구현)

**왜** — 「발주·EQ」에서 의뢰를 열면 견적 검토 화면이 나왔다. 업체 · 발주일 · 납기 · 발주가 · EQ 의 질문과 회신이 한 곳에 없어 Case 셋을 열어야 했고, 왼쪽 메뉴도 「견적관리」로 옮겨 갔다.

**사용자 결정(12-15)** — 새 페이지를 만들지 않고 같은 상세에 **[견적 | 발주·EQ] 탭**을 둔다. 견적 탭은 §16~§18 의 화면 그대로다(예시 그림을 보고 "권장 진행").

### 21.1 화면

| 자리 | 보이는 것 |
|---|---|
| 머리 | 의뢰 이름 → 번호 · 주문 상태 · 확인 요청 · 클레임 배지 · [PCBA Details] [예상 견적] [검토서]. 견적을 고치는 일(보기 기준 · 다시 가져오기 · 주문 삭제)은 견적 탭에만 |
| 탭 | 「발주·EQ」 옆 숫자 = 이 의뢰에서 관리자 차례인 줄 수. 없으면 숫자도 없다 |
| 단계 줄 | 주문·결제 → 발주·EQ → 입고 → 조립 → 배송(「선적·입고」 탭에도 같은 줄이 선다). 끝나지 않은 첫 단계가 「지금」, 자재가 덜 왔는데 조립을 시작했으면 조립도 함께 |
| 고객 요청 | 한 줄(고객 · 수량 · 희망 납기와 남은 날 · 조립 · 조달). [상세보기]로 편다 |
| 발주 현황 | 항목마다 진행 · 업체와 발주서 번호 · 발주일 · 업체 납기 · EQ·확인 · 입고 · 발주가 · 판매가 · 단추. 부품은 업체별 발주서를 펴 보인다. 자재 합계. ~~SMT 조립 줄~~ → 「선적·입고」 탭(§22) |
| EQ · 확인 요청 | PCB EQ · 메탈마스크 확인의 시각 · 첨부 수 · 고객에게 물은 질문과 회신, 이어서 고객 확인 요청(§13.9)과 [확인 요청 쓰기] |
| 발주 자료 | 제조 파일 · BOM · 좌표 파일 받기. 대조 결과와 나머지 파일은 견적 탭의 「동봉 파일」 |

### 21.2 규칙

- **탭은 결제된 의뢰에만** 선다. 결제 전이면 탭 줄 없이 지금까지의 화면이다.
- **어느 탭이 열리나** — 주소의 `view`(`quote` · `po`)가 먼저, 없으면 떠나온 곳(`returnTo`)이 「발주·EQ」일 때만 발주·EQ 탭. 판정은 `smtQuoteViewOf` 하나고 왼쪽 메뉴(`effectiveMenuRouteName`)가 같은 함수를 쓴다. 탭을 누르면 `view` 가 주소에 남아 Case 에 갔다 와도, 새로 불러와도 그 탭이다.
- 발주는 의뢰의 것이라 **주문한 견적**에서만 발주·EQ 탭을 그린다. 이력의 다른 견적에서 누르면 주문한 견적으로 옮겨 간다(판매가가 그 견적의 것이다).
- 줄의 상태 · 차례 · 단추는 §20 의 목록과 같은 함수다(`loadSmtPoBoard({ orderRowId })` · `smtPoRowTurn` · `smtPoAction`). 새로 읽는 것은 발주서 한 장씩과 EQ 의 질문 · 회신뿐이다 — `GET /api/admin/smt/orders/:id/po-detail`(`lib/smartsmt-po-detail.ts`), 결제된 의뢰가 아니면 404.
- 업체 · 발주가 · 입고는 우리가 낸 발주서, EQ 는 실제로 도는 발주서(마스터딜러가 위임하면 하위)의 것이다.
- **일하는 곳은 늘리지 않았다** — 발주 · EQ 승인 · 협력사 전달 · 구매 확인은 그 Case 에서 한다. 여기서 하는 것은 Case 만들기, 시킨 메탈마스크의 [받지 않음…], 고객 확인 요청뿐이고 견적 탭의 진행 줄과 같은 함수(`useSmtFulfillment` · `SmtEqCard`)를 쓴다. 자재의 입고와 조립 · 배송은 「선적·입고」 탭에서 적는다(§22 — 처음에는 여기 있었다).
- 판매가는 「주요 내용」의 묶음 합계(반영 금액 · 공급가)다. **자재 합계의 두 값을 빼면 남는 돈이 아니다** — 아직 발주하지 않았거나 직접 구매한 자재는 발주가에 없고, 합계 줄이 무엇이 빠졌는지 적는다.
- `#eq` 는 열린 탭의 확인 요청 카드로, `#claims` 는 견적 탭으로 간다(클레임 카드는 거기에만 있다).

**시험** — 단위: `smartsmt-po-detail` 10 · `smartsmt-po-board` 25 · `admin-smt`. e2e: `smt-badges`(B06b 탭 · 메뉴 · 왕복 · 판매가, B07 EQ 질문과 회신, B10~B12 단계 줄) · `smt-assembly`(사급 자재). 회귀: `smt-eq` · `smt-linked` · `smt-mask` · `smt-order-flow` · `smt-claim` · `smt-lifecycle-*` · `admin-smt`.

**운영** — DB 변경 없음. API · 웹을 함께 재배포한다.

## 22. 선적·입고 「전체」와 상세 탭 — 의뢰 하나의 자재가 들어왔는가 (2026-12-16 구현)

**왜** — 선적·입고의 탭 [PCB | 부품 | 메탈마스크]는 **선적 문서**를 센다. 그래서 조립을 막고 있는 자재가 정작 어디에도 나오지 않았다: 구매만 끝나고 선적을 등록하지 않은 공급사 부품, 고객이 보내는 자재, Case 없는 메탈마스크. 납기가 지나도 생산만 끝났으면 늦은 표시가 사라져, 늦게 오는 자재를 알 수 없었다.

**사용자 결정(12-16)** — 발주·EQ(§20 · §21)와 같은 방식으로 한다. `SMT_Eyes_Admin_R43.html` 의 선적·입고는 참고만 — 지연 표시 · 도급/사급 구분 · "입고 n / m"은 가져오고, 모든 자재를 이 화면에서 입고 확인하는 것 · 선적자 이름 · 검수/키팅 단계는 가져오지 않는다.

1. 사급 · Case 없는 자재의 입고 단추(와 조립 줄 — §23 에서 다시 옮김)는 「선적·입고」 탭으로 옮긴다. 발주·EQ 탭에는 입고일만 남긴다.
2. 업체 납기가 지났는데 안 들어온 자재는 「할 일」이다.
3. 공급사 부품과 사급 자재의 도착 예정일을 적는 칸은 2차로 미룬다(DB 변경이 필요하다).

### 22.1 목록 — 「전체」 탭

- 탭 순서 — **전체(처음 열림)** · PCB · 부품 · 메탈마스크. 짜임은 §20 과 같다: 왼쪽 칸은 의뢰마다 한 번(`SmtBoardOrderCells.vue` — 두 목록이 함께 쓴다), 오른쪽은 항목마다 한 줄 — 입고 상태 · 보내는 곳 · 운송(운송사 · 송장 · 국내/국외 · 출고예정) · 업체 납기 · 입고일 · 단추.
- 항목 아래에 **도급 · 사급**을 적는다. 부품을 시켰지만 일부가 사급이면 두 줄이다.
- 부품이 여러 업체에서 오면 "3 / 4곳 입고"로 줄이고, 보내는 곳 · 운송은 할 일에 가장 가까운 업체의 것이다.
- 송장으로도 찾는다.

| 칸 | 들어가는 의뢰 |
|---|---|
| 할 일(처음 열림) | 한 줄이라도 관리자 차례 — 선적 처리 · 도착 · 통관 · 입고 확인 · 발송 참조번호, 그리고 **납기 지남** |
| 진행 중 | 협력사 · 공급사 · 고객이 보내기를 기다린다 |
| 입고 끝 | 받을 것이 다 들어왔다(받지 않기로 한 것 포함) — 생산은 「생산·납품」(§23)이 본다 |
| 전체 | 아직 아무것도 발주하지 않은 의뢰 · 배송한 의뢰까지 |

### 22.2 상세 — [견적 | 발주·EQ | 선적·입고]

> 조립 · 배송 줄은 §23(12-16)에서 새 탭 「생산·납품」으로 옮겼다. 이 탭은 자재가 다 들어오면 그렇다고 알리고 그리로 보낸다.

- 「선적·입고」에서 열면 이 탭이 먼저고, 왼쪽 메뉴도 선적·입고가 켜진다(`smtQuoteViewOf`). 탭 옆 숫자는 관리자 차례인 줄 수다.
- 단계 줄 → 고객 요청 한 줄 → **입고 현황** 표. 금액은 없다. 부품은 업체별로 펴서 품목 수 · 라벨 스캔 누적 · 부족 품목 · 검수 메모까지 보인다.
- **여기서 적는 것** — 사급 자재의 입고 확인 · 받지 않음 · 되돌리기, Case 없는 메탈마스크와 PCB(§34.4)의 입고 확인. 트랙에 맡긴 자재의 선적 처리와 입고 확인은 그 Case 에서 한다(통관 · 포장 · 수량 스캔 · 부족분이 거기 있다).
- **시킨 메탈마스크의 [받지 않음…]은 「발주·EQ」 탭에 남겼다** — 입고가 아니라 "만들지 않고 보유한 것을 쓴다"는, 발주 대신 하는 결정이다. 되돌리기도 거기 있다. Case 없는 메탈마스크에는 이 탭으로 오는 [입고 적기]가 있다.

### 22.3 규칙

- 모수 · 견적 · 사급 판정 · 정렬 · 찾기는 §20 과 한 함수다(`lib/smartsmt-board-base.ts` `loadSmtBoardOrders` — 두 화면의 공통 바탕을 뽑았다).
- 줄의 상태와 차례는 계약 하나 — `SMT_LOGI_STATES` · `SMT_LOGI_STATE_TURNS` · `smtLogiRowTurn`(`schemas/smartsmt-logistics-board.ts`). 목록 · 상세 · 배지가 같은 묶음을 쓴다: `GET /api/admin/smt/logistics-board` · `GET /api/admin/smt/orders/:id/logistics`(`lib/smartsmt-logistics-board.ts`, 저장 없음).

| 차례 | 상태 |
|---|---|
| 관리자 | 발송 참조번호 필요 · 선적 요청 옴 · 운송 중(국내는 배송 중) · 국내 도착 · 통관 중 · 입고 확인 필요 · **납기 지남**(상태와 상관없이) |
| 기다림 | 제조 중 · 협력사 확인 중 · 발송 대기 · 공급사 배송 대기 · 부족분 대기 · 사급 입고 대기 |
| 발주 쪽 일 | 발주 전 · 구매 확인 전 · Case 없는 메탈마스크와 PCB |
| 끝 | 입고 완료 · 사급 입고 완료 · 받지 않음 |

- **운송 중이 관리자 차례인 것**은 각 트랙의 선적 목록(PCB 「입고·처리 대기」 · 부품 「내 차례」)과 같은 판정이다 — 다음 단계를 올리는 사람이 우리다.
- **납기 지남** — 업체 납기(PCB · 메탈마스크는 발주서의 확정 납기, 부품은 협력사 견적의 납기)를 한국 날짜로 견준다. 들어온 것 · 배송한 의뢰는 말하지 않는다. **공급사(Mouser · DigiKey …) 부품과 사급 자재는 저장된 납기가 없어 늦어도 알지 못한다**(2차).
- 발주·EQ 의 「납기 초과」(§20)와 다르다 — 그쪽은 생산을 마치면 끝이고, 여기는 들어와야 끝이다.
- PCB 의 선적은 관리자가 받는 것만 본다. 마스터딜러가 받는 구간은 아직 우리에게 온 것이 아니다.
- **메뉴 배지는 「전체」의 할 일(의뢰 수)** — 전에는 바깥 탭 건수의 합이었다.

### 22.4 함께 고친 것

| 어디 | 틀린 것 | 고침 |
|---|---|---|
| 부품 선적 「내 차례」(`isShipmentAdminPending`) | 선적을 마지막 단계(완료)까지 올렸는데 입고 확인을 안 한 건이 빠졌다 — PCB 는 잡고 있었다 | 같은 판정으로 맞췄다. **스마트 BOM 메뉴의 선적 목록 · 배지 · Case 의 「처리 필요」 표지도 같이 바뀐다** |

**남은 것** — 공급사 부품과 사급 자재의 도착 예정일 · 운송사를 적는 칸(2차).

**시험** — 단위: `smartsmt-logistics-board` · `smartsmt-po-board`(바탕을 옮긴 뒤 그대로) · `smartsmt-badges` · `admin-smt`. e2e: `smt-badges`(B05~B12 — 한 건이 발주 전 → 제조 → 오는 중 → 입고로 가는 동안의 줄과 칸, B07a 지연 · 목록과 Case 의 왕복 · 상세 탭, 공급사 구매만 끝난 부품, 입고 확인만 남은 선적) · `smt-assembly`(사급 자재) · `smt-linked`.

**운영** — DB 변경 없음. API · 웹을 함께 재배포한다(배지 응답 모양이 바뀌었다).

## 23. 「생산·납품」 — 만들어 고객에게 보내기까지 (2026-12-16 구현)

**왜** — 「조립·배송」 메뉴는 옛 모양 그대로였다: 자재를 기다리는 의뢰가 첫 탭이라 앞 메뉴(선적·입고)와 겹쳤고, 찾기 · 희망 납기 · 수량 · 송장이 없었다. 단계를 올리는 단추는 「선적·입고」 탭에 얹혀 있었고, 언제 누가 무엇을 끝냈는지는 이력을 펴야 알 수 있었다. 배송을 잘못 막거나 열던 자리도 둘 있었다(23.4).

**사용자 결정(12-16)** — 메뉴 이름을 「생산·납품」으로 바꾼다. `SMT_Eyes_Admin_R43.html` 은 참고만 한다.

1. 상태 · 단추의 말은 「배송」 그대로 둔다 — 고객 주문내역과 같은 말이어야 한다. 「납품」은 메뉴 이름에만 쓴다.
2. 새 단계는 **키팅** 하나다. 시안의 검수 단계 · "○○ 완료" 상태 · 단계마다의 담당자/날짜 입력은 가져오지 않는다 — 검수는 선적·입고의 입고 확인이고, 누른 사람과 시각은 저절로 적힌다.
3. **선적 · 입고 단계는 넣지 않는다** — 앞 메뉴가 있다. 자재가 모두 들어오면 저절로 「자재 검수」가 된다.
4. 생산 일정(담당자 · 시작일 · 완료 예정일)은 **보류**.

**12-17 에 바꾼 것(사용자 결정)** — 목록의 탭을 단계 그대로 나누고(23.2), 첫 단계를 「생산 대기」에서 **「자재 검수」** 로 바꿨다. 위 2 의 "검수 단계는 가져오지 않는다"는 뒤집혔다 — 검수는 **작업지시서를 줄마다 확인하는 일**이고, 다 확인해야 키팅으로 넘어간다(23.6). 생산 일정 가운데 **작업예정일 하나만** 넣었다.

### 23.1 단계

| 단계 | 저장 | 고객 주문내역 |
|---|---|---|
| 자재 검수 | `assemblyStatus` null + 자재가 다 들어옴 | 자재 입고 완료 — 조립 대기 (그대로 — 우리 안의 준비라 보이지 않는다) |
| 키팅 | `kitting` | (그대로 — 우리 안의 준비라 보이지 않는다) |
| SMT 작업 | `assembling` | SMT 조립 중 |
| 조립 검사 | `inspecting` | SMT 조립 검사 중 |
| 배송 준비 | `done` | 조립 완료 — 배송 준비 중 |
| 배송 중 · 배송 완료 | 주문 상태(od) '배송' · '완료' | 상품배송 · 배송완료 |

- 한 칸씩 올리고 내린다. 단추는 [검수 완료] → [SMT 작업 시작] → [조립 검사 시작] → [조립 검사 완료] → [배송 처리] → [배송 완료 처리].
- **먼저 시작하기** — 자재가 덜 왔으면 사유를 적어야 키팅을 시작한다. 그때는 오지 않은 것을 확인할 수 없으므로 작업지시서를 묻지 않는다. 시작한 뒤에는 다시 묻지 않고, 화면이 덜 들어온 자재를 계속 말한다. 끝나지 않은 고객 확인 요청이 있으면 올릴 때마다 사유를 묻는다(§13.9 그대로).
- 12-16 전에 `none → assembling` 으로 시작한 의뢰는 키팅 기록이 없다 — 「끝」이고 시각은 "—"다. DB 변경은 없다(`assemblyStatus` 는 글자 칸이다).

### 23.2 목록 — 자재 검수 · 키팅 · SMT 작업 · 조립 검사 · 배송 · 전체 (12-17)

- 의뢰마다 한 줄, **희망 납기가 빠른 순**(보낸 의뢰는 뒤, 끝난 의뢰는 맨 뒤). 의뢰 · 고객 · 희망 납기 · 수량 · 자재 입고 n / m · 단계 · 바뀐 때(사람) · 송장. 의뢰 · 고객 · 주문번호 · 송장으로 찾는다.

| 탭 | 들어가는 의뢰 |
|---|---|
| **자재 검수**(처음 열림) | 자재가 다 들어왔고 키팅으로 넘기지 않았다 — 작업지시서를 어디까지 확인했는지 함께 적는다(23.6) |
| 키팅 · SMT 작업 · 조립 검사 | 그 단계에 있다(자재가 덜 왔는데 먼저 시작한 것도) |
| **배송** | 지금 보낼 수 있다(조립 검사를 마쳤거나, 조립을 시키지 않았고 다 들어왔다) → 끝났지만 **같은 주문의 다른 의뢰를 기다린다** → 주문이 '배송' 순. "배송·4 ②"처럼 노란 숫자가 지금 보낼 수 있는 것이다 |
| 전체 | 위의 것 + 자재가 덜 들어온 의뢰 + 배송이 끝난 의뢰(둘은 흐리게) |

- **자재가 덜 들어온 의뢰는 탭이 없다** — 「전체」에서 흐리게 "자재 대기 · 입고 1 / 3"으로 보이고, 누르면 그 의뢰의 「선적·입고」 탭으로 간다. 다른 탭에서 찾으면 「전체」에 몇 건 있다고 알린다.
- 메뉴 배지 = 노란 숫자의 합(자재 검수 + 지금 보낼 수 있는 것 — 전과 같은 뜻). 칸의 일부만 할 일인 탭은 `QueueTab.todo`(`data-todo`)로 적는다.
- 줄의 단추는 다음에 할 일을 적는다 — 자재 검수 / 검수 완료 · SMT 작업 시작 · 조립 검사 시작 · 조립 검사 완료 · 배송 처리 · 배송 완료.
- 여기서는 단계를 바꾸지 않는다 — 단추는 상세의 「생산·납품」 탭으로 보낸다.

### 23.3 상세 — [견적 | 발주·EQ | 선적·입고 | 생산·납품]

- 「생산·납품」에서 열면 이 탭이 먼저고 왼쪽 메뉴도 그것이 켜진다(`smtQuoteViewOf`). 탭 옆 숫자는 자재를 검수할 차례이거나 보낼 수 있으면 1.
- 단계 줄(주문·결제 → 발주·EQ → 입고 → **생산** → 배송) → 고객 요청 한 줄 → 카드 다섯(`SmtProductionCard.vue`):
  - **생산 현황** — 자재 검수 · 키팅 · SMT 작업 · 조립 검사 · 배송마다 상태 · 시작 · 끝(시각과 사람) · 메모, 다음 단계 단추. 되돌리면 그 단계의 시각은 지워지고 되돌린 일은 「변경 이력」에 남는다.
  - **작업지시서** — 자재 검수가 하는 일(23.6). 검수를 마치면 접혀 있다.
  - **검사성적서** — PCBA · BOM 자재 두 장을 적고 발급하고 인쇄한다(§26). 발급하지 않아도 배송은 되고, 「보류」 · 「부적합」이면 사유를 적고 배송한다.
  - **작업 내용** — 수량 · 조립 조건 · 실장 점수 · 수삽 · 부품 공급 형태 · 추가 작업 · 고객 요청사항(견적서의 값).
  - **배송 정보** — 받는 분 · 주소 · 배송 방법 · 송장(주문의 값).
- 조립 · 배송 단추는 「선적·입고」 탭에서 여기로 옮겼다. 그 탭은 자재가 다 들어오면 알리고 이리로 보낸다. 「견적」 탭의 PCBA 진행 줄(§18)에는 같은 단추가 그대로 있다 — 같은 함수다(`smt-fulfillment.ts`).
- 확인 요청은 「발주·EQ」, 덜 들어온 자재는 「선적·입고」 탭으로 보낸다.

### 23.4 함께 고친 것

| 어디 | 틀린 것 | 고침 |
|---|---|---|
| **조립을 시키지 않은 의뢰** | 하지도 않는 조립 중 → 검사 → 완료를 눌러야 [배송 처리]가 열렸다(§13.19 에서 본 것) | 생산 단계가 없다(`assembled=false`) — 시킨 것이 다 들어오면 바로 배송 준비다. 단계를 올리려 하면 `NOT_ASSEMBLED`. 고객에게도 "조립 대기"가 아니라 "배송 준비 중"이라고 말한다 |
| **한 주문에 의뢰가 둘 이상** | 하나만 끝나도 [배송 처리]가 보이고, 누르면 서버가 409 로 거절했다 | 배송은 주문 하나로 나간다 — 다른 의뢰가 끝날 때까지 단추를 두지 않고 무엇을 기다리는지 알린다(`waitingMates`) |
| 고객 주문내역 스텝퍼(12-16 뒤) | 조립을 시키지 않은 주문에도 「조립 · 검사」 · 「조립 완료」 칸이 있었다 | 진행 항목에 `noAssembly` 를 싣고, 주문의 SMT 의뢰가 **모두** 조립을 시키지 않았으면 칸 세트 `smt_parts`(입금확인 · 입금완료 · 자재 준비 · 자재 입고 · 상품배송 · 배송완료). 하나라도 조립하면 그대로(`extend/sp_order_status.extend.php` `sp_order_steps_track`, `data-track` 은 그대로 `smt`) |
| 스마트 BOM Case 삭제(12-16 뒤) | 결제된 SMT 의뢰의 부품 Case 를 막지 않았다(PCB · 메탈마스크 Case 는 §20 에서 막았다) | 같은 판정(`loadSmtPaidRefIds`)으로 `PAID_ORDER` 차단 — 강제로 지울 수는 있고, 그때도 SMT 주문은 남는다. 안내 글에 그렇다고 적었다 |
| 발주·EQ 전체 목록(12-16 뒤) | 1440 화면에서 오른쪽 EQ · 확인 칸과 단추가 잘렸다 | 「선적·입고 전체」처럼 1440 기준 폭 + 넓으면 늘림. 긴 의뢰 번호는 칸 안에서 말줄임 |

### 23.5 규칙

- **끝났는가는 판정 하나**(`isSmtFinished`, `lib/smartsmt-assembly.ts`) — 상세의 `canShip` · 목록의 칸 · 통합 주문의 배송 게이트(`loadSmtOrderShippingReadiness`)가 같이 쓴다.
- 조립을 시켰는가는 견적서의 공정 목록에 `smt` 가 있는가다(`isSmtAssembled`, 목록이 없으면 전부 시킨 것) — 사급 판정과 같은 규칙.
- 입고 n / m 은 「선적·입고」의 줄 수와 같다 — Case 가 말하는 메탈마스크의 기록 줄은 두 번 세지 않고, 받지 않기로 한 것은 끝난 것으로 센다.
- 송장은 **보낸 주문에서만** 읽는다(`lib/smartsmt-delivery.ts`) — 배송을 되돌린 주문에 옛 송장이 남아 있고, 영카트의 택배사 칸은 기본값이 '0' 이다.
- 메뉴 이름만 바꿨다 — 라우트 이름 · 주소 · API · 저장 칸은 옛 이름(assembly)이다.

### 23.6 자재 검수 = 작업지시서 확인 (12-17)

**왜** — 사용자: "작업 지시서처럼 확인에 있는 체크가 완료되고 나면 키팅을 할 수 있는 부분이 필요하다". 게다가 「모두 입고」는 **발주한 것**이 다 왔다는 뜻이지 BOM 의 부품이 다 있다는 뜻이 아니다 — 실견적(부품 125종)에서 발주하지 않은 것이 34종, 모자란 것이 1종 있었는데 어느 화면도 말하지 않았다.

**사용자 결정(12-17, "권장 진행")** — ① 모자라거나 발주하지 않은 줄은 **사유를 적으면 통과** ② **작업예정일** 칸을 넣는다 ③ 「매출일자」 = **결제 확인일**(`od_receipt_time`).

**양식** — SmartSMT 의 「작업지시서 양식 0.1」(2026-12-16). 칸마다 어디서 오는가:

| 칸 | 값 |
|---|---|
| 견적일자 · 작업수량 · 작업면수 · 제목 | 견적서 `header.made_at` · `quantities.total_set_qty` · `assembly_sides` · `{샘플/양산}보드제작({거버 파일 이름}) {수량}` |
| 고객명 · 매출일자 · 작업예정일자 | 주문자 · 결제 확인일 · 담당자가 적는 날짜(`sp_smt_order.workPlannedOn`) |
| 부품 도급/사급 | 부품 Case 의 확정가, 없으면 견적서 금액. 부품이 모두 사급이면 「사급」 |
| SMT 부품종수 · 실장점수 · 수삽종수 · 수삽핀총수 | 부품 줄의 `mount` · `refs` · POST-01 의 `pins_by_ref`(하나라도 모르면 「핀 수 모름」) |
| P/N | 산 품번 → Case 에서 고른 품번 → 견적서 품번 → BOM 표기 |
| REF · 세트수량 · 소요수량 | 견적서 부품 줄의 `refs` 에서 고객이 미실장으로 바꾼 자리를 뺀 것 · 개수 · 개수 × 작업수량. 줄의 `qty` 는 최소 주문 수량이 섞여 쓰지 않는다 |
| PKG | 부품 Case 행의 `packageCode` |
| 구매수량 · 잔여수량 · 구매처 · 단가 | 부품 Case 의 발주 품목(협력사가 신고한 부족 수량은 뺀다). 발주가 없으면 단가만 견적 단가 |

- **줄** — 실장하는 부품 전부(BOM 의 빈 줄은 뺀다) + 양식에는 없는 **PCB · 메탈마스크 두 줄**. 견적서의 부품 줄과 부품 Case 의 행은 차례로 잇고, 수가 다르면 첫 REF 로 찾는다.
- **미실장(NC)** — 있으면 표 끝에 흐리게 잇는다(사용자 요청, 12-17). 어느 자리를 비우는지 알리는 줄이라 REF 를 줄이지 않고, 챙길 자재가 없어 **확인하지 않는다** — 확인 수 · 종수 · 실장점수에 들지 않는다(`ncLines`). 인쇄에도 회색 줄로 나온다. **한 줄에서 일부 자리만 미실장**이면(고객이 Pick Place 에서 U20 만 NC 로 바꾼 것) 줄의 `mount` · `refs` 는 그대로고 `header.user_edits.nc_overrides` 에만 남는다 — 그 자리를 빼고 세고, 뺀 자리를 미실장 줄로 따로 적는다(12-23, §28.2).
- **확인** — 줄마다 체크한다. 누가 · 언제는 저절로 적힌다. 거르기(전체 · 남은 것 · 부족 · 발주 없음 · 확인함 · 미실장)와 [보이는 줄 모두 확인]이 있고, 모자라거나 발주하지 않은 줄은 거기서 빠진다 — 「부족 · 발주 없음」에서 한 줄씩 또는 같은 사유로 한 번에 적는다.
- **게이트** — 자재가 다 들어왔는데 확인하지 않은 줄이 있으면 키팅으로 올리지 못한다(`CHECK_INCOMPLETE`). 사유(force)로도 넘기지 않는다 — 모자란 줄은 그 줄에 사유를 적고 확인하면 된다. 자재가 덜 온 채 사유를 적고 먼저 시작하는 길은 그대로다.
- **확인은 그때의 품번 · 소요수량에 묶인다** — 바뀌면 확인하지 않은 것으로 읽는다(지우지는 않는다). 사유 없이 확인한 줄이 나중에 모자라게 돼도(발주 취소 · 부족 신고) 다시 확인한다. 화면이 본 값과 다르면 서버가 받지 않는다(`LINE_CHANGED`).
- **보낸 뒤에도 이력으로 남는다(12-19)** — 주문을 배송 처리하면 생산 카드가 작업지시서 진행을 읽지 않아 「자재 검수」 줄의 「작업지시서 확인 127/127」이 사라졌다(기록 `sp_smt_work_check` 는 그대로였다). 이제 보낸 의뢰(`ORDER_SHIPPED`)도 진행을 읽고(움직일 수는 없다), 사유를 적고 확인한 줄 수를 함께 적는다 — 「작업지시서 확인 127 / 127 · 사유 84건」(`progress.noted`). 미입금 · 취소된 의뢰는 지금처럼 읽지 않는다.
- **발주 안 된 줄은 BOM 진행 건에서 먼저 보인다** — 자재 검수에서야 드러나던 발주 누락(#38 의 94줄)은 BOM 「조달·발주서」 패널이 사유마다 미리 알린다(docs/SMARTBOM_PARTNER_RFQ.md §6.47).
- 결제한 뒤면 자재가 오기 전에도 보고 인쇄하고 확인할 수 있다 — 상자가 나뉘어 오면 온 것부터 확인한다. 배송한 뒤에는 보기만 한다. 조립을 시키지 않은 의뢰에는 작업지시서가 없다.
- **「발주·EQ」 탭에서 미리 알린다** — 부품 발주서가 있고 키팅 전이면 "발주하지 않은 부품 N종 · 모자란 부품 N종".
- **인쇄** — [작업지시서 인쇄] → 양식 칸 그대로 A4 가로(`print/SmtWorkOrderDoc.vue`). 지금까지의 확인이 ☑/☐ 로 찍히고, PCB · 메탈마스크와 적은 사유는 부품 표 아래에 적는다. REF 는 줄이지 않는다.
- 고객 화면은 그대로다.

**코드** — 줄 만들기 · 세기 `lib/smartsmt-work-order.ts`(생산 게이트 · 목록 · 화면이 같은 함수) · 머리 값과 저장 `lib/smartsmt-work-check.ts` · 계약 `schemas/smartsmt-work-order.ts`. 주소 `GET /smt/orders/:id/work-order` · `POST …/checks` · `PUT …/plan`. 저장은 `sp_smt_work_check`(의뢰 · 줄마다 하나). 목록은 보이는 쪽의 자재 검수 줄에만 확인 수를 붙인다 — 견적서를 통째로 읽는 일이라 60초마다 세는 배지는 하지 않는다.

**다음에** — 공급사 라벨을 스캔하면(§22) 그 줄을 저절로 확인하기, 입고한 뒤 부족분을 관리자가 등록하기(지금은 협력사가 보내기 전에만 신고한다).

**남은 것** — 생산 일정(담당자 · 시작일)과 생산 완료가 희망 납기를 넘길 것 같은 의뢰 알림(보류).

**시험** — 단위: `smartsmt-assembly`(키팅 · 조립 안 시킨 의뢰 · 다른 의뢰 기다림) · `smartsmt-queue` · `smartsmt-delivery` · `smartsmt-badges` · `admin-smt`. e2e: `smt-production`(새로 — 한 주문에 의뢰 둘을 담아 먼저 시작 · 되돌리기 · 기다림 · 배송 · 송장 찾기까지 화면으로) · `smt-assembly` · `smt-eq` · `smt-badges` · `smt-lifecycle-combos`(조립을 시키지 않은 조합은 단계 없이 배송) · `smt-lifecycle-turnkey`. 작업지시서(12-17): 단위 `smartsmt-work-order` · `smartsmt-work-check`, e2e 는 `smt-lifecycle-turnkey` T08-2 가 화면으로(한 줄 확인 · 풀기 · 사유 · 모두 확인 · 작업예정일 · 인쇄), 나머지 여정은 `confirmSmtWorkOrder` 로 지나간다.

**운영** — 12-16 분은 DB 변경 없음. **12-17 분은 `prisma migrate deploy` 1본**(`20261217120000_smartsmt_work_check` — 표 하나 · NULL 허용 열 하나). API · 웹을 함께 재배포한다(목록 · 배지의 칸 이름이 바뀌었다). 배포 때 이미 자재가 다 들어와 있던 의뢰는 자재 검수에서 시작한다.

## 24. PCB 사양이 오지 않는 견적 — SmartSMT 요청 (2026-12-16)

**실측** — 같은 계정(admin)으로 smteyes 에서 두 주문을 견적 요청해 개발 서버가 받은 견적서(버전 "15")와 읽기 주소의 `state` 를 견줬다(요청사항 "[연동 시험] …").

| | `e4266a928ff2` (Advance, 「PCB Spec」을 고쳐 저장) | `16707cdbf1b2` (Standard, 고치지 않음 · 143,000원) |
|---|---|---|
| `header.user_edits.pcb_spec_inputs` | 26칸 | **키가 없다** |
| PCB 블록 `detail.price_inputs` | 24칸 | `currentOrderType` · `layers` · `qty` 3칸 |
| `state.user_edits.pcb_spec_inputs` | 있음 | 없음 |
| 관리자 SMT 상세 「PCB 제작」 | 사양 21칸 | 층수 · 수량 · 거버에서 잰 크기만, 출처 "고객 입력이 오지 않음" |
| 자동으로 만든 PCB Case | #21419 사양 전부 | #21421 층수 · 크기만 — 협력사에 견적을 물을 수 없다 |

- smteyes 「PCB Spec」 창은 값을 바꾸기 전에는 **Save 가 꺼져 있다** — 기본값을 그대로 쓰면 사양이 `user_edits` 에 남지 않고 견적서 · `state` 어디에도 실리지 않는다. 화면에는 20칸이 다 보인다.
- 고치지 않았는데 `price_basis` 는 `USER_SPEC` 이다 — 143,000원이 어떤 사양으로 나온 값인지 우리 쪽에서 확인할 수 없다.
- **우리 쪽 처리는 맞다** — `readSmtPcb` · `smtPcbSpecOf` 는 `pcb_spec_inputs` → `price_inputs` 순으로 읽고, 받은 것은 빠짐없이 보인다(§12.3 의 "사양 없는 견적도 있다"가 이 경우).
- 관리자 상세의 PCB 금액 「미정」은 별개 — PCB 금액은 PCB Case 확정가에서 온다(§13.8). SmartSMT 금액은 「SmartSMT 원본」 보기에 있다.

**요청서** — `docs/SMARTSMT_PCB_SPEC_REQUEST.html`(판 0.1, 전달 전). 요청 1: PCB 를 시킨 견적서에는 `pcb_spec_inputs` 를 항상(기본값 포함 · `currentKind` 포함, 칸 모양은 지금과 같게 — 받는 쪽 변경 없음). 요청 2: `detail.price_inputs` 에 가격을 물은 값 전부. 물음 2: 기본값 = GerberEye 가 값을 낸 사양인가 · `price_basis` 기준.
만드는 법: `.tmp/smt-tools/pcb-spec-request-body.html` → `node .tmp/smt-tools/build-pcb-spec-request.cjs <리포 루트>`(인증 요청서의 style).

**시험 흔적(개발 서버)** — 위 두 의뢰와 함께 생긴 PCB Case #21419 · #21421, BOM Case #1874 · #1876, 메탈마스크 Case #21420 · #21422. SmartSMT 가 재현해 볼 수 있게 회신 전까지 두는 것이 낫다.

**결과(12-16 · 12-18 SmartSMT 반영)** — 버전 "16" 부터 `header.pcb_spec`(가격에 쓴 값 · 화면 기본값 · 보드 크기), 버전 "17" 부터 `pcb_spec_inputs` 가 늘 사양 전체다(고치지 않은 의뢰 포함, PCB 를 시킨 견적서만). 고객이 저장한 칸은 `pcb_spec_stored_keys` 로 따로 온다. 다만 버전 "17" 부터 크기 · 수량이 `pcb_spec_inputs` 에서 빠져 우리 쪽을 고쳤다(§27.2).

## 25. 고객이 보내는 자재 · 부품 줄 맞추기 — 옵션 시험의 받는 쪽 결함 (2026-12-18 구현)

**계기** — 12-18 smteyes 옵션 전수 시험(T01~T10 · P01~P10, 보고서 `docs/SAMPLEPCB_SMT_OPTION_TEST_REPORT.html`)에서 받는 쪽 결함 ①②③⑤를 고쳤다. ④(후보 없는 BOM 줄의 세트 수량)와 ⑥(사소한 화면)은 이번에 하지 않았다(사용자 결정).

**① ② 고객이 통째로 보내는 품목은 시킨 것이 아니다**
- smteyes 는 메탈마스크 「고객 제공」(`metal_mask_supply: CUSTOMER`)이나 부품 줄 전부 고객 제공(PARTS 블록 `reason: CUSTOMER_SUPPLIED`)이어도 `processes` 에서 그 품목을 빼지 않는다. 받는 쪽은 `processes` 만 보고 메탈마스크 Case · 부품 BOM Case(141줄 전부 일반 구매, 1,471만 원)를 만들었다.
- `sp_smt_quote` 에 두 칸을 더했다(마이그레이션 `20261218120000_smartsmt_customer_supply`, 받은 견적은 견적서에서 채움): `metalMaskSupply`(헤더 값 그대로) · `partsCustomerAll`.
- 공정 목록을 읽는 곳은 모두 `orderedSmtProcesses(quote)`(lib/smartsmt-supplied.ts)를 거친다 — 고객 제공 메탈마스크 · 부품을 뺀 "우리가 맡을 공정". 파트 만들기 · 자재 · 사급 입고 · 트랙 금액 · 조달 방식 · 작업지시서 · 생산 보드가 같은 판정을 쓴다. 결과: Case 를 만들지 않고, 그 품목은 사급(`not_ordered`)으로 입고를 기다리며, 조달 방식은 「사급」.
- SmartSMT 에 돌려주는 `processes`(읽기 주소 · 고객 목록)는 받은 그대로 둔다.
- 기존 것 재사용(REUSE)은 빼지 않는다 — 시킨 메탈마스크로 두고 「받지 않음」으로 닫는다(§19). 조달 방식에는 새 값 `reuse`(「기존 것 재사용」)로 보인다(전에는 「도급」).
- 새 견적에서 그 품목을 더는 시키지 않으면(고객 제공으로 바꿈 · 공정을 뺌) **손대지 않은 Case**(협력사 견적 · 확정가 · 발주 없음, 주문 전)는 `syncSmtParts` 가 치운다. 손댄 Case 는 그대로 둔다.

**③ 부품 Case 의 줄을 견적서의 부품 줄에 맞춘다** (lib/smartsmt-parts-lines.ts)
- smteyes 의 줄 단위 고침(고객 제공 · 수량 · NC)은 견적서 `detail.lines` 에는 들어오지만 SmartSMT 가 만든 BOM 견적(서비스 계정 초안)에는 들어가지 않는다(`user_edits` 에만). 게다가 그 초안은 세트 수가 바뀌어도 고객이 고른 줄의 `orderQty` 가 옛 세트 수 그대로다(실측: 101세트 의뢰인데 6세트 수량).
- 복제할 때 `row_idx` = 원본 `rowIdx` 로 줄을 맞춘다: 고객 제공 → `included false` + `fulfillment customer_supply` · NC/수량 0 → `included false` · 그 밖에는 주문 수량 = 견적서 줄 수량(MOQ · 배수로 올림, 가격 구간 다시 찍음) · 한 세트 수량은 `parts_qty_overrides`(원본 행 번호 키), 없으면 NC 로 뺀 자리만큼 줄임. 합계(itemsTotal · finalTotal · 미산정 수)를 다시 센다. 견적서에 없는 행 · 원래 뺀 행은 그대로.
- 관리자 메모에 "견적서의 부품 줄에 맞춰 N행을 고쳤습니다"를 남긴다.
- 이미 만든 Case 는 바꾸지 않는다 — 새 견적이 오거나(손대지 않은 Case 는 다시 만든다, §13.8) 담당자가 다시 만들 때 적용된다.

**⑤ 관리자 「고객 요청」** — 부품 공급 형태 `tape` → 「컷테이프」 · `reel` → 「릴 · 트레이」, 지역 `kr`/`cn` → 「한국」/「중국」, 포장 `CUSTOM` → 「개별 맞춤 포장」, 메탈마스크 고객 제공 → 「고객 제공(사급)」, 부품 메모(`user_edits.memos`, 자리마다 한 줄)를 「부품 메모」로 보인다.

**운영** — `migrate deploy` 1본(칸 둘 + 받은 견적 채우기). 서버의 시험 의뢰에 이미 생긴 Case(메탈마스크 #21450 · #21454 · #21459, BOM #1935 · #1939 · #1946 · #1954 등)는 다음 견적이 오거나 담당자가 지울 때 정리된다 — 자동으로 지우지 않는다.

**운영 실측(12-20, new 서버 `6cabaf86`)** — 옵션 시험 의뢰로 확인했다.
- QA19 의뢰 `75e605c6abc3`(견적 108): C4·C5·C121 고객 제공 → BOM #1996 에서 제외·사급, C7 1→2 → 세트당 2·12개, U20 미실장 → U16·U20 줄 6개, NC 15줄 제외, 부품 합계 826,448원 = 견적서 PARTS 금액. 메탈마스크 재사용 → 진행 건 없음 · 조달 「기존 것 재사용」, 부품 메모 T32 표시.
- `3689449c823a`: 견적 109(부품 전부 · 메탈마스크 고객 제공) → 남아 있던 BOM #1955 · 메탈마스크 #21461 을 저절로 치움, 조달 「전자부품 · 사급 / 메탈마스크 · 사급」. 견적 110(부품 도급으로 되돌림) → BOM #1998 새로 생성(101세트 기준 C7 202 · U16 101, 합계 = PARTS 금액). #1998 에 [검토 시작] 뒤 견적 111(C7 2→3) → #1998 은 그대로, 상세에 「새 견적과 다름 · 다시 만들기」.
- 정리: 새 견적이 오지 않는 시험 의뢰 9건의 §25 이전 진행 건(BOM #1935 · #1939 · #1946 · #1974 · #1976 · #1983, 메탈마스크 #21450 · #21455 · #21465 · #21471 · #21479 — 모두 주문 전 · 협력사 견적 · 발주 없음)은 관리자 화면에서 감사기록을 남기고 지웠다.
- 운영 설정: 공급사 조직 마우저(#8, `mouser`) · 유니키IC(#9, `unikeyic`)를 디지키(#2)와 같은 모양(국가 KR · 원화)으로 등록, 참여 트랙은 부품 판매만 — 이제 그 공급사로 고른 줄도 발주서에 든다(마우저는 발행 때 Mouser API 카트에 담긴다).

## 26. 검사성적서 — PCBA · BOM 자재 두 장을 적고 발급하고 인쇄한다 (2026-12-20 구현, 1단계)

**왜** — 사용자: "검사성적서가 있는데 SMT 관리자 > 생산, 납품 > 배송 전 단계에서 볼 수 있게 … 자동으로 채울 수 있는 부분은 채우고 관리자가 넣어야 하는 부분은 넣게 하고 인쇄/PDF 지원". 양식은 사내 HTML 두 장(`PCBA_SMT_Inspection.html` QC-01 · `BOM_Inspection.html` BOM-QC, Rev. 1.0)이고, 지금까지는 그 HTML 을 열어 손으로 채웠다.

**사용자 결정(12-20, "권장 진행")** — ① 발급하지 않아도 **배송을 막지 않고 알리기만** 한다 ② 성적서 번호는 **자동**(발급일 + 의뢰 번호) ③ **1단계**(두 장의 본문 · 사진 · 인쇄)부터 — CoC 원본 등록 · 묶음 내려받기와 고객 화면은 2단계. 출고 수량의 기본값은 답을 받지 못해 **작업수량(예비 포함, `total_set_qty`)** 으로 두었다(고칠 수 있다).

**어디에** — 상세 「생산·납품」 탭, 작업지시서 아래 **검사성적서** 카드(`SmtInspectionCard.vue`). 두 줄(문서 · 상태 · 성적서 번호 · 판정 · 발급/저장 · 열기)이고, 적고 · 발급하고 · 인쇄하는 일은 창(`SmtInspectionDialog.vue`)에서 한다.

| | PCBA 검사성적서 | BOM 자재 검사성적서 |
|---|---|---|
| 무엇의 결과 | 조립 검사 | 자재 검수 |
| 언제부터 | 조립 검사 단계(`inspecting`)부터 | 검수를 마친 뒤(`none` 이 아니면) |
| 번호 | `QC-YYMMDD-의뢰번호` | `BQ-YYMMDD-의뢰번호` |
| 사진 | 대표 사진 2장까지(선택) | 별첨 A 입고사진 40장까지(한 장 이상) |

배송한 뒤에도 적고 발급할 수 있다(보낸 뒤에 달라는 고객이 있다). 조립을 시키지 않은 의뢰에는 없다.

**종이가 곧 입력 화면** — `print/SmtInspectionPcbaDoc.vue` · `SmtInspectionBomDoc.vue` 가 양식의 칸과 차례 그대로다. 적는 동안에는 칸이 입력칸이고(`InspectField` · `InspectChoice` · `InspectPhoto`), 보는 동안 · 인쇄할 때는 글이다(입력칸째 인쇄하면 긴 글이 잘린다). 옅은 초록 칸은 자동으로 채운 값 그대로라는 뜻이다.

**자동으로 채우는 칸** (`lib/smartsmt-inspection.ts` 의 순수 함수 `smtPcbaInspectionAuto` · `smtBomInspectionAuto` · `smtBomRowDefaults`)

| 칸 | 값 |
|---|---|
| 고객사 · 주문번호 · 제품명 | 회원의 회사명(없으면 이름, 그것도 없으면 주문자) · 영카트 주문번호 · 의뢰 제목 |
| 검사일(PCBA) | 조립 검사를 마친 날, 아직이면 시작한 날 |
| 검사일(BOM) · 입고일 | 자재 검수를 마친 날 · 자재가 마지막으로 들어온 날(`smtLogiArrivedAt`) |
| 출고 수량 | 견적서 `quantities.total_set_qty` |
| 검사면 | 양면 조립이면 「양면」(단면은 고른다) |
| PCB 성적서 | 협력사 선적에 시험 성적서(`test_report`)가 붙어 있으면 「별첨」 |
| 부품 줄(BOM) | 작업지시서의 부품 줄(미실장 제외) — 품번 · REF · PKG · 공급 · 세트당 · 소요 · 구매는 고치지 않는다 |
| 실입고 · 확인(BOM) | 작업지시서에서 **사유 없이 확인한 도급 줄**만 구매 수량 · 「양호」. 사급은 몇 개 왔는지 적힌 곳이 없어 비운다 |
| 특이사항(BOM) | 작업지시서에 적은 사유를 묶어 `사유 — No. 3, 4` |

- **실입고는 저장된 곳이 없다** — 공급사 라벨 스캔(§22)에만 있고 대부분의 의뢰는 0건이다. 그래서 기본값은 위와 같고 담당자가 고친다. 보유 재고를 쓴 줄은 "준비된 수량(보유 포함)"을 적는다. 도구 둘: [빈 실입고를 소요 수량으로] · [빈 확인을 양호로] — 빈 칸만 채운다.
- **검사 범위(전수 · 표본)는 고르지 않는다** — 검사 수량이 출고 수량과 같으면 전수, 적으면 표본(`smtInspectScope`).
- **검사자 · 승인자는 이름을 적는다** — 관리자 계정이 하나라 로그인한 사람으로 가를 수 없다. 이 브라우저에서 마지막으로 발급한 이름을 다음 성적서에 채워 준다(localStorage).
- **담당자가 적은 값만 저장한다** — 자동 값과 같은 칸은 저장하지 않아(null) 발급 전까지는 원본을 따라간다(주문 · 발주가 바뀌면 초안도 바뀐다).

**임시 저장 ↔ 발급**
- 발급하려면 빈 칸 · 맞지 않는 칸이 없어야 한다 — 양식이 인쇄 전에 보던 점검이다(계약의 `smtPcbaInspectionProblems` · `smtBomInspectionProblems`, 화면과 서버가 같은 함수). 보기: 미수령인 PCB 성적서 · 이상/미검사 항목 · 부족한 줄이 있으면 「적합」으로 낼 수 없다, 붙인 사진에는 설명을 적는다, 없는 사진 번호를 적은 줄.
- 발급하면 번호가 붙고 **그때의 값 전체가 굳는다**(`snapshot`) — 뒤에 발주 · 견적 · 작업지시서가 바뀌어도 발급본은 그대로다.
- 고치려면 [수정]으로 다시 연다 → 초안으로 돌아가고, 다시 발급하면 번호는 그대로이고 **개정 차수**가 오른다(`QC-261220-0602-R1`).
- 발급본의 사진은 다시 연 뒤에만 붙이고 뗀다.

**알리되 막지 않는다** — 보낼 수 있는데 발급하지 않은 성적서가 있으면 생산 현황에 띠("검사성적서를 발급하지 않았습니다(PCBA · BOM) — 그대로 배송할 수도 있습니다"), 「생산·납품」 목록의 배송 준비 줄에 메모("검사성적서 미발급: PCBA")가 선다. [배송 처리]는 그대로 된다.

**「보류」 · 「부적합」이면 사유를 적고 배송한다 (12-22)** — QA21 재검증에서 BOM 「보류」 · PCBA 「부적합」인 의뢰가 아무것도 묻지 않고 배송 완료까지 갔다(견적 #144 · #145). 위의 결정은 **미발급**만 정한 것이었다. 사용자 결정: 막지 않고 **사유를 적으면 배송할 수 있다**.
- **마지막으로 발급한 판정**(`snapshot.decision`)으로 본다 — [수정]으로 다시 연 동안에도 다시 발급하기 전까지는 그 판정이 남는다(열어 두기만 해서 피해 가지 못한다). 한 번도 발급하지 않은 것은 지금처럼 알리기만 한다.
- 배송은 주문 하나로 나가므로 **같은 주문의 다른 의뢰** 것도 함께 본다(`assembly.inspectionHolds`).
- 화면 — 생산 현황의 띠("검사 판정이 「적합」이 아닙니다(…) — 배송하려면 사유를 적어야 합니다"), 목록의 메모("검사 판정: BOM 보류"), [배송 처리] 창의 「그대로 배송하는 사유」(필수, 500자). PCB 화면에서 연 배송 창은 서버가 거절하면 그때 사유를 묻는다.
- 서버 — 통합 주문의 `PATCH /orders/:odId/force-status` 가 다시 본다: 배송 전 주문을 '배송' · '완료'로 올릴 때 `inspectionNote` 가 없으면 409 `SMT_INSPECTION_HELD`. 이미 보낸 주문(송장 고치기 · 배송 → 완료)에는 묻지 않는다. 일괄 배송 · 엑셀 배송은 적을 자리가 없어 그 주문만 건너뛴다(같은 코드).
- 기록 — **배송할 때마다** 그 주문의 의뢰마다 생산 이력(`assemblyHistory`)에 한 줄(`shipped`, 단계는 그대로)을 남긴다. 걸린 의뢰의 줄에는 그때의 판정(`shippedHeld`)과 사유가 함께 있다. 「배송」 줄의 메모는 **마지막 배송의 것만** 말한다 — 적합한 배송도 적어야, 되돌려 다시 보냈을 때 지난번의 사유가 이번 것으로 보이지 않는다. DB 변경 없음.
- 배송이 실패하면 — 기록을 배송보다 먼저 적고(사유 없이 나간 배송이 생기지 않게), 거절되면 방금 적은 것만 지운다. 예외가 나면 주문 상태를 다시 읽어 배송되지 않은 것이 확실할 때만 지운다. 적을 때 오래된 기록을 버리지 않는다(50건은 다음에 단계를 바꿀 때 맞춘다). 주문(g5)과 의뢰(sp_*)는 DB 연결이 달라 한 트랜잭션으로 묶지 않았다. 일괄 · 엑셀 배송은 남길 사유가 없어 배송한 뒤에 적고, 적지 못해도 배송을 실패로 만들지 않는다.
- 걸린 성적서가 같은 주문의 다른 의뢰 것이면 띠에서 그 의뢰로 건너간다(「…」 열기).
- 영카트 관리자(/adm)에서 직접 바꾸는 것은 지금까지처럼 보지 않는다 — 배송 기록도 남지 않는다.

**부품 줄이 없는 의뢰 (12-22)** — 부품을 시키지 않은 의뢰에 SmartSMT 가 부품 줄을 보내지 않으면(PARTS `NOT_ORDERED`, 0줄 — 견적 #146) BOM 성적서는 적을 것이 없다. 「해당 없음」으로 두고(`meta.applicable`) 미발급이라고 말하지 않는다. 전에 적어 둔 초안이 있으면 [초안 보기]로 볼 수만 있다.

**실장 여부 확인 (12-22)** — SmartSMT 가 구매에서 뺐는데(`match: EXCLUDED`) 미실장으로 보내지 않은(`mount` 가 NC 가 아닌) 줄에 「실장 여부 확인」을 붙인다(`checkMount`) — 작업지시서 화면 · 인쇄, BOM 성적서를 적는 동안(발급본 · 인쇄에는 없다 — 고객에게 가는 문서다). BOM 의 NC · DNP 표시가 이렇게 오는데(C14 「NC」 · AE1 · TP1~5 「DNP」), 소켓 · 나사 · 핀헤더처럼 정말 끼우는 것도 섞여 있어 **수량에서 빼지 않는다**. 전체 도급이면 이 줄은 BOM 진행 건에서 이미 빠져 있어 사지 않는다.

**SmartSMT 에 요청할 것** — ① BOM 의 NC · DNP 를 `mount: NC` 로(`checks.bom_dnp_marked` 에 DNP 를 적고도 SMT 로 보냈고, 값 칸의 「NC」는 적히지도 않았다) ② 부품을 시키지 않은 의뢰에도 부품 줄을.

**인쇄 / PDF** — 창의 [인쇄 / PDF 저장] → 성적서만 A4 세로(PCBA 한 쪽, BOM 은 줄 수만큼 + 별첨 A). 발급 전에 [미리보기 · 인쇄]를 누르면 글로 그린 보기로 바뀌고 번호 자리에 「미발급 초안」이 찍힌다.
- **함정 둘(같은 날 고침, 작업지시서 창에도)** — shadcn 창의 여닫는 효과(`duration-200`)가 인쇄로 바뀌는 순간의 여백 · 폭에도 걸려 화면의 값에서 시작하고(→ `transition: none`), 창을 가운데 두던 `place-items-center` 가 블록이 된 뒤에도 걸려 문서가 내용 폭으로 줄어 가운데에 놓였다(→ `justify-self: stretch`). 쪽 가장자리에 딱 붙은 0.25mm 테두리는 잘려 나가므로 좌우 0.4mm 를 둔다.
- **빈 쪽(12-22)** — 창이 나타나는 중(배경의 fade-in)에 인쇄하면 전체가 투명해 빈 쪽이 나왔다(QA21: 자동 출력 28회 중 14회). 인쇄에서는 그 효과를 끈다(작업지시서 창도). [인쇄]는 사진을 다 받아 그릴 수 있게 된 뒤에 부르고, 받지 못했거나 깨진 사진이 있으면 그대로 인쇄할지 묻는다. 기다리는 동안 창을 닫으면 그만둔다. 단추를 거치지 않고 브라우저에서 바로 인쇄하면(Ctrl+P) 아직 받지 못한 사진은 빠진다.

**저장** — `sp_smt_inspection`(의뢰 × `kind` 한 줄: `status` draft/issued · `docNo` · `revision` · `input`(담당자가 적은 값) · `snapshot`(발급본) · 발급 · 저장한 사람과 때). 사진은 `sp_file`(refType `sp_smt_inspection`, refId = 성적서 행), 파일서버는 클레임 사진과 같은 곳. 의뢰를 지우면 성적서 행은 cascade, 사진은 `deleteSmtInspectionFilesOfOrders` 가 치운다.

**주소** (관리자) — `GET /smt/orders/:id/inspections` · `PUT …/inspections/pcba|bom`(임시 저장) · `POST …/pcba|bom/issue` · `POST …/:kind/reopen` · `POST|DELETE|GET …/:kind/photos[/:fileId]`. 거절은 409 + `NOT_AVAILABLE`(조립 없음 · 결제 전) · `NOT_READY`(아직 그 단계가 아님) · `ISSUED` · `NOT_ISSUED` · `INVALID`(점검에 걸린 까닭을 줄마다) · `PHOTO_LIMIT` · `BAD_FILE`. 목록(`assembly-queue`)의 배송 준비 줄에는 `inspections { pcba, bom }` 상태가 붙는다.

**코드** — 서버 `lib/smartsmt-inspection.ts` · 계약 `schemas/smartsmt-inspection.ts`(칸 · 고르는 값 · 양식의 글 · 발급 점검) · 웹 `smt-inspection.ts` · `SmtInspectionCard.vue` · `SmtInspectionDialog.vue` · `print/SmtInspection*Doc.vue` · `print/inspection-style.ts`.

**시험** — 단위 `smartsmt-inspection`(자동 값 · 합치기/가르기 · 번호 · 막힘) · `admin-smt`(주소 · 목록). e2e `smt-inspection`(새로 — 막힘 → BOM 작성 · 점검 · 빈 칸 채우기 · 사진 · 임시 저장 · 발급 → PCBA 작성 · 전수/표본 · 미리보기 → 배송 준비의 띠 · 메모 → 수정 · 개정 발급 · A4 한 쪽 → 배송 뒤 보기). 12-22: 단위 `admin-orders.ship`(새로 — 묻는 때 · 차례 · 되돌리기 · 예외 · 일괄 건너뛰기) · `smartsmt-assembly`(판정 · 이력 · 가득 찬 이력 · 적다 실패) · `smartsmt-work-order`, e2e `smt-inspection` ⑥(보류 → 사유 → 배송 → 되돌려 적합으로 재배송) · ⑦(깨진 사진 · 기다리다 닫기) · ⑧(부품 줄 없는 의뢰) · ⑨(한 주문의 다른 의뢰가 부적합).

**운영** — `prisma migrate deploy` 1본(`20261220120000_smartsmt_inspection` — 표 하나). API · 웹을 함께 재배포한다(목록 줄에 칸이 하나 늘었다).  12-22 분은 DB 변경 없음 — API · 웹을 함께 재배포한다.

**2단계(남은 것)** — CoC 원본(PDF) 등록과 별첨 B · 성적서 + 첨부 묶음(ZIP) 내려받기 · 고객 주문내역에서 발급본 내려받기 · 실입고를 라벨 스캔(§22)에서 채우기.

## 27. 담당자가 고친 값을 고객의 smteyes 화면에 · 화면 골라 열기 · 고객 화면 보기 (2026-12-22 구현)

**계기** — 우리 협의 요청(12-18, "담당자가 고친 것이 고객의 smteyes 화면에 보이게")에 SmartSMT 가 12-21 회신했다(문서 판 0.2, 사본 `.tmp/smt-sync/2026-12-21_smartSMT_reply_all.xlsx`). 전달 방식은 지금 것 그대로 — 확정 견적서(`confirmed_envelope`) + `staff_edits`. SmartSMT 쪽은 12-18 · 12-19 부터 적용돼 있다. 맞춰 보니 우리 쪽에 고칠 것 둘(27.1 · 27.2)과 새로 만들 것 셋(27.3 ~ 27.5)이 있었다. DB 변경 없음.

**SmartSMT 가 받는 규칙** — 어기면 조용히 버려지므로 바꿀 때 먼저 볼 것.

| 무엇 | 규칙 |
|---|---|
| 얹는 때 | 작업 세션을 **새로 만들 때** `staff_edits` 에 적힌 칸만 얹는다. 적지 않은 칸은 값이 달라도 얹지 않는다 |
| 세션을 새로 만드는 때 | `quote_id` · `confirmed_at` 이 세션이 받은 값과 달라졌을 때(12-18~). 고객이 고치고 보내지 않은 값은 그때 사라진다 |
| PCB 사양 | `header.user_edits.pcb_spec_inputs.{키}` 로만(`header.pcb_spec` 을 고쳐도 얹지 않는다). 키 30개, 값은 글자(64자 이하) 또는 수. **모르는 키나 꼴이 틀린 값이 하나라도 있으면 그 의뢰의 담당자 값 전체를 얹지 않는다**(null · 참거짓 · 목록 불가) |
| 두께 · 내층 동박 | 두께는 `pcbThickness` 만 고치면 `thickness` 는 SmartSMT 가 맞춘다. 층수를 4 이상으로 바꾸고 `finishedCopperAdvance` 가 없으면 0.5oz 로 채운다 |
| 크기 · 수량 · 샘플/양산 | 사양 칸으로 바꿔도 SmartSMT 값을 쓴다. 수량은 `header.quantities.make_set_qty` · `spare_set_qty`, 샘플/양산은 `header.quantities.order_type` 으로(우리는 고치지 않는다) |
| 부품 | `mpn` · `manufacturer` · `supplier` · `supplier_sku` 경로가 **넷 다** 있어야 한다. `row_idx` 가 없는 줄과, 고객이 판매처 무관(`any_vendor_agreed`)으로 보낸 줄은 고객 부품 그대로다 |
| 금액 | 확정 견적서의 값을 그대로 보인다 — 화면 입력으로 다시 셈하지 않는다 |

**화면별로 보이는 것** — 사양은 PCB · Order · 견적서, 부품은 Part · SMT · Order · 견적서(Order 와 견적서에는 판매처 칸이 없다), 금액은 모두 확정 값. 고객에게 보이지 않는 것: 안내 글은 견적서에서만(내 의뢰에서 열 때), 부품 **수량**은 Part · Order 화면에서 고객 값 그대로(단가 · 줄 금액만 확정 값). 담당자가 고친 칸은 노랑, 고객이 확정 뒤 고친 칸은 빨강. 주문된 의뢰는 다시 열기와 수정을 막는다.

### 27.1 부품 — 네 칸을 함께 (결함)

바꾼 부품에서 **달라진 칸만** `staff_edits` 에 실었다. 같은 판매처 안에서 품번을 바꾸면 `supplier` 가 빠져 SmartSMT 가 그 줄을 고객 부품 그대로 두었다 — 확정 견적서에는 새 부품, 고객의 작업 화면에는 옛 부품이 보인다. 이제 한 칸이라도 다르면 네 칸의 값과 경로를 함께 싣는다(계약 `applySmartsmtReview`). 네 칸이 다 같은 줄은 전처럼 싣지 않는다. 12-25 부터는 품명 · 규격도 새 부품의 것으로 바꾼다(§31.1).

### 27.2 PCB 크기 — 버전 "17" 부터 `header.pcb_spec` 에만 (결함)

버전 "17" 부터 `pcb_spec_inputs` 에는 `maxWidth` · `maxHeight` · `qty` 가 없다. Standard 는 PCB 블록의 잰 크기(`width_mm`)로 채워졌지만 **Advance 는 금액을 내지 않아 그것도 없어** 크기가 빈 PCB 진행 건이 만들어졌다(12-22 개발 서버 조회: 버전 17 · 18 의 Advance 진행 건 전부).

- 견적서의 사양 읽기를 계약 한 곳으로 모았다 — `readSmartsmtPcbSpec(envelope)`: `pcb_spec_inputs` → 없으면 PCB 블록 `price_inputs`, 거기 없는 칸은 `header.pcb_spec`. 진행 건 만들기(`smtPcbSpecOf`)와 관리자 「PCB 제작」(`readSmtPcb`)이 함께 쓴다.
- 저장해 둔 견적서 52건으로 확인 — 고치기 전과 견줘 달라진 것은 버전 "17" Advance 29건의 크기뿐이고(나머지 23건은 같다), 관리자 화면에 없던 경고가 새로 생기지 않는다.
- **이미 만든 진행 건은 바뀌지 않는다**(개발 서버에 22건, 12-22) — 크기를 [사양 수정]으로 넣는다. [다시 만들기]는 새 견적과 내용이 다를 때만 나오고, 새 견적이 와도 사양이 같으면 옛 진행 건이 그대로 이어진다.

### 27.3 담당자가 고친 PCB 사양 전하기

담당자는 하던 대로 그 의뢰의 PCB 진행 건에서 [사양 수정]을 한다. 확정하면 고친 칸이 확정 견적서의 `pcb_spec_inputs` 와 `staff_edits` 에 실린다.

- **저장하지 않고 읽는다** — 부품(§14.2)처럼 진행 건의 지금 사양을 읽는다. `lib/smartsmt-pcb-spec.ts` 가 우리 사양(거버 앱의 저장 칸 · 값 — `surfaceFinish: enig` · `minTraceSpacing: 6/6mil`)을 smteyes 의 칸 · 값(`ENIG` · `traceSpace: 0.1524`)으로 옮겨 고객이 보낸 값과 다른 칸만 준다. 받을 때 옮기는 표(`smtPcbSpecOf`)의 반대라 **한쪽을 고치면 다른 쪽도** 고친다.
- **확실히 옮길 수 있는 값만 싣는다** — 하나라도 틀리면 금액 · 부품까지 그 의뢰의 담당자 값 전체가 버려지기 때문이다. 싣지 않는 것: 받는 키에 없는 칸(임피던스 …), 적어도 쓰지 않는 칸(크기 · 수량), 수로 읽히지 않는 층수 · 두께 · 홀 · 패턴(5/6mil 처럼 폭과 간격이 다른 것 포함), 지운 칸(비우기를 전할 길이 없다), 64자를 넘는 글자. smteyes 의 선택지에 없는 값(yellow · Hard Gold …)은 적은 글자 그대로 싣는다.
- 배포 전 확인(12-22) — 개발 서버의 PCB 진행 건 58건을 읽어 대 보니, 고치지 않은 사양이 고친 것으로 잡힌 건은 없다.
- 동박은 글자(`copperWeights`)와 수(`copper`) 두 칸을 함께, 두께는 `pcbThickness` 만 경로로 싣는다(확정 견적서의 `thickness` 값은 맞춰 둔다).
- 가드(부품과 같다) — 그 진행 건이 **이 견적**의 것이 아니면(`quoteRefId`) 아무것도 싣지 않는다(12-24 부터는 「새 견적과 다름」이면 확정 자체를 막는다 — §29.5). 그래서 「새 견적과 다름」인 진행 건을 [다시 만들기] 대신 손으로 맞추면 고친 사양이 고객에게 가지 않는다. 읽기에 실패해도 확정 견적서는 내준다.
- **확정한 뒤 고치면 보낸 견적을 푼다** — SmartSMT 는 `confirmed_at` 이 달라져야 새로 읽는다. 풀지 않으면 고친 사양이 고객 화면에 가지 않고, 고객이 본 것과 만드는 것이 어긋난 채 주문된다. 고객에게 가는 칸이 바뀌었을 때만 푼다(`sameSmtPeerSpec` — 크기 · 임피던스만 고치면 그대로). 고객이 담아 둔 카트 줄도 빠진다(§13.8). 사양 수정 창이 "고객에게 보낸 SMT 견적을 임시 저장으로 되돌렸습니다"를 알린다. 주문된 의뢰는 풀지 않는다.
- BOM 진행 건의 **강제 변경**(부품 교체 · 추가 · 제거)도 같다 — 그 변경은 BOM 의 회신 확정까지 되돌리는데 SMT 의 보낸 견적은 옛 금액 · 옛 부품으로 남아 있었다.
- 화면 — SMT 상세 「PCB 제작」의 고친 칸에 「고침」(툴팁에 고객이 보낸 값), 견적 확정 패널에 "고친 PCB 사양 — 표면마감 · …". [SmartSMT 원본]으로 보면 고객이 보낸 사양 그대로다. 예상 견적 · 검토서도 고친 값으로 나온다.
- 메탈마스크의 제작 사양은 싣지 않는다 — 견적서에 없는 값을 우리가 기본값으로 채운 것이라(§19) 고친 것과 가를 수 없다.

### 27.4 고객 견적관리 — 화면 골라 열기

SMT 행의 메타 줄 아래에 「화면 열기 [PCB] [PART] [SMT] [Order] [견적서]」. 주소는 `{SMARTSMT_BASE_URL}/open?order=…&view=pcb|parts|smt|order|quote`, 목록 응답의 `views`(서버 `smartsmtViewLinks`)로 온다. 제목 · 썸네일의 링크(`openUrl`)는 전과 같다.

- 확정 전 의뢰는 고른 화면이 바로 열린다(견적서 = Order 화면의 예상 견적서). **확정된 의뢰는 확정 견적서가 먼저 열리고 [수정]을 누르면 고른 화면으로 간다** — 링크의 툴팁이 그렇게 말한다.
- 주문된 의뢰에는 두지 않는다 — SmartSMT 가 다시 열기를 막는다.
- `SMARTSMT_OPEN_URL_TEMPLATE` 로 주소를 덮어쓴 환경은 그 주소에 `{view}` 자리가 있어야 보인다.

### 27.5 관리자 — 고객 화면 보기(보기 전용)

SMT 상세 머리의 **[고객 화면 ▾]** — 화면을 고르면 고객이 **마지막으로 보낸** 견적을 새 창에 보기 전용으로 연다. 저장 · 견적 요청 · 주문 요청은 SmartSMT 가 막는다. 확정된 의뢰면 담당자 값을 얹어 보인다. 고객이 지금 고치고 있는 화면은 아니다.

| | |
|---|---|
| 주소 | `POST /api/admin/smt/orders/:id/staff-view {view}` → `{url}`. 누를 때마다 새로 만든다. 없는 의뢰 404 · 고객을 모르는 의뢰 409 `NO_OWNER` · 미설정 503 `SMARTSMT_NOT_CONFIGURED` |
| url | `{SMARTSMT_BASE_URL}/auth/samplepcb?token=…&state=…` — 로그인 인계(§4.2)와 같은 자리 |
| 토큰 | 로그인 토큰(`aud smartsmt-login`, 120초)에 `sub` = 담당자 · `smt_view: staff_readonly` · `order_id` · `order_owner` = 고객 아이디 · `jti` = 한 번만 쓰는 번호. SmartSMT 는 모르는 `smt_view`, `order_id` · `jti` 없음, 같은 `jti` 두 번, 120초 초과를 거절하고 돌아가는 주소에 `login_error` 를 붙인다 |
| `state` | 돌아갈 경로 `/open?order=…&view=…` 의 base64url(§10.4 에서 확인한 꼴). 의뢰 번호는 토큰의 `order_id` 를 쓴다 |
| 기록 | 누가 어느 의뢰를 열었는지 서버 로그에 남긴다. **주소는 남기지 않는다** — 주소가 곧 열람 권한이고 고객 아이디가 그대로 보인다(서명일 뿐 암호화가 아니다) |

- 창은 누른 그 순간에 빈 창으로 먼저 열고 주소가 오면 옮긴다(기다렸다 열면 브라우저가 막는다). 못 만들면 빈 창을 닫고 까닭을 말한다.
- ⚠ **실제 smteyes 에서는 아직 열어 보지 않았다** — SmartSMT 가 "인계 표를 보내 주시면 실제 서버에서 같이 확인하겠다"고 했다. 배포한 뒤 [고객 화면]을 눌러 함께 확인한다: 고른 화면이 열리는가 · 저장과 견적 요청이 막히는가 · 확정된 의뢰에 담당자 값이 보이는가 · 주문된 의뢰도 열리는가 · 같은 브라우저에서 쓰던 smteyes 로그인이 어떻게 되는가.

### 27.6 시험 · 운영 · 남은 것

- 단위 — `smartsmt-pcb-spec`(새로: 사양 읽기 · 값 옮기기 · 싣지 않는 값 · 가드) · `smartsmt-open`(새로: 화면별 주소 · 열람 표) · `smartsmt-review` · `smartsmt-orders` · `smartsmt-parts` · `smartsmt-pricing` · `smartsmt-token` · 라우트 `admin-smt` · `smartsmt-orders`.
- e2e — `smt-sync`(새로: 버전 "17" 크기 → 사양 수정 → 「고침」 표시 → 확정 → 읽기 주소 → 다시 고쳐 풀림 → 부품 네 칸 → 고객 화면 열기) · `smt-order-data`(화면 열기 링크) · `smt-order-flow`(주문된 의뢰에는 없음). ⚠ 열람 표는 진짜 비밀로 서명되므로 e2e 는 smteyes 로 가는 요청을 가로챈다.
- **운영** — `migrate deploy` 없음. API · 웹 · sp-php 를 함께 재배포한다(목록 응답에 `views` 가 늘고, `G5_CSS_VER` 를 올렸다).
- (12-23 부터는 확정할 때 남긴 저장본을 준다 — §28. 아래는 저장본이 없는 확정의 이야기다) 새 의뢰부터가 아니라 **읽을 때 만드는 값**이라, 이미 확정된 의뢰도 배포하면 고친 사양 · 부품 네 칸이 실린다. 다만 SmartSMT 는 `confirmed_at` 이 같으면 살아 있는 세션을 그대로 쓴다 — 바로 보이게 하려면 다시 확정한다.
- 하지 않은 것 — 면적배열 부품 개수 직접 입력(버전 "18" `header.user_edits.manual_counts`)의 담당자 수정 화면. 받는 쪽에 꼭 필요한 변경은 없다.

## 28. 결제한 견적서는 그대로 · 한 자리만 미실장으로 바꾼 부품 (2026-12-23 구현)

**계기** — SmartSMT 에 보낼 회신을 검토하다 우리 쪽 결함 둘을 찾았다. ① 확정 견적서를 읽을 때마다 진행 건의 지금 값으로 만들어, 결제한 뒤 EQ 로 PCB 사양을 고치면 고객이 결제한 견적서의 내용도 바뀌었다. ② 고객이 자리 하나만 미실장으로 바꾼 것을 작업지시서가 읽지 않았다.

### 28.1 확정 견적서의 저장본

**결정(사용자, 12-23)** — 결제한 견적서는 결제한 시점의 내용으로 고정한다.

- **확정할 때 만들어 확정과 함께 남긴다** — `sp_smt_review.confirmedEnvelope`(`freezeSmtConfirmedEnvelope`). 확정이 살아 있는 동안 읽기 주소는 이 값을 그대로 준다. 확정한 뒤 주문 전에 고객에게 가는 것을 고치면 확정이 풀리므로(§13.8 · §27.3), 확정할 때의 내용이 곧 결제한 내용이다. 주문은 영카트(PHP)에서 이루어져 결제 순간에 끼어들 자리가 없는 것도 까닭이다.
- 확정이 풀리거나 임시 저장하면 비운다. 다시 확정하면 새로 만든다.
- **프로그램이 바뀌어도 그대로다** — 견적서를 만드는 규칙을 고쳐 배포해도 이미 확정한 견적서는 달라지지 않는다.
- 진행 건을 읽지 못하면 **확정하지 않는다**(12-24, §29.6 — 전에는 저장본을 비운 채 확정됐다). 저장본이 없는 옛 확정은 전처럼 읽을 때 만든다.
- **관리자 「견적」 탭** — 주문된 견적의 「고친 PCB 사양」은 저장본에서 읽는다(`confirmedPcbSpecEdits`). 예상 견적 · 검토서도 결제한 내용이다. 주문 뒤 바뀐 제작 사양은 PCB 진행 건에서 본다.
- 바뀌지 않는 것 — 주문 뒤에도 PCB 사양 · 부품은 고칠 수 있고(EQ 합의 반영), 발주 · 생산 · 주문내역의 사양 표기는 바뀐 값을 따른다.

### 28.2 한 자리만 미실장으로 바꾼 부품

고객이 smteyes 의 Pick Place 에서 U20 만 NC 로 바꾸면 견적서의 그 줄은 `refs: [U16, U20]` · `mount: SMT` 그대로고 `qty` 만 준다. 어느 자리인지는 `header.user_edits.nc_overrides` 에만 있다. 부품 진행 건을 만드는 쪽(§25)은 읽었지만 작업지시서는 읽지 않아, U20 이 실장할 자리로 나가고 소요가 12개로 잡혀 제대로 산 6개가 「모자람」으로 보였다. 검사성적서도 작업지시서의 줄을 쓰므로 같았다.

- 실장하는 자리 = `refs` − `nc_overrides` 가 `true` 인 자리(판 19 부터는 줄의 `nc_refs` — §29.2). 소요 = 그 개수 × 작업수량. 줄의 `qty` 로 세지 않는다 — 최소 주문 수량이 섞여 12개가 필요한 줄이 50개로 오기도 한다.
- 뺀 자리는 미실장 줄로 따로 적는다(`l110-nc`). 자리가 모두 빠진 줄은 통째로 미실장이다.
- 부품 진행 건의 행과 잇는 데는 **빼기 전의 `refs`** 를 쓴다 — BOM 의 자리와 견주기 때문이다. 같은 까닭으로 SmartSMT 가 `refs` 에서 미실장 자리를 지우면 바꾼 부품(§14.2)이 통째로 실리지 않는다. 회신에 `refs` 는 그대로 두고 미실장 자리를 따로 알려 달라고 적었다.
- 12-23 개발 서버 조회 — 해당하는 견적은 시험 의뢰 4건이고 주문된 것은 없다.

### 28.3 협력사 실명은 내보내지 않는다 (사용자 결정, 12-23)

부품을 협력사 회신으로 선정하면 그 줄의 판매처가 협력사 이름이 되어 확정 견적서에 실명이 실려 나갔다(개발 서버의 확정 23건 가운데 3건, 107줄). smteyes 는 다른 회사의 시스템이다.

- **읽기 주소가 내보내기 직전에** 「당사 협력 공급처」로 바꾸고 판매처 번호는 비운다(`hidePartnerNames`). 스마트 BOM 의 부품 확인 화면이 쓰는 말과 같다(`PARTNER_SUPPLIER_LABEL`). 저장본(§28.1)에는 실명이 남고, 전에 굳힌 것도 함께 가려진다.
- 그대로 내보내는 것 — 공개된 유통사(DigiKey · Mouser · UniKeyIC · LCSC)와 자사, 고객이 고른 판매처(받은 값 그대로인 줄). 모르는 이름은 협력사로 보고 가린다.
- **판매처 번호를 품번으로 채우지 않는다** — 실제 번호가 아니다. 그래서 이 줄들은 네 칸이 다 차지 않아 SmartSMT 의 작업 화면에 얹히지 않는다(§27 규칙). 107줄 모두 품번 · 제조사는 그대로라 지금 어긋나 보이는 것은 판매처뿐이지만, 협력사가 대체품을 내면 고객에게 옛 부품이 보인다 — 빈 칸이 있어도 얹어 달라고 회신에서 물었다.
- 스마트 BOM 의 기존 정책(선정 뒤 협력사명 노출, docs/PARTNER_PARTS.md §5)과 관리자 화면은 그대로다.

### 28.4 시험 · 운영

- 단위 — `smartsmt-orders`(저장본 = 읽을 때 만든 것 · 결제 뒤 바꿔도 그대로 · 깨진 저장본) · `smartsmt-work-order` · `smartsmt-pcb-spec` · 라우트 `admin-smt`. e2e — `smt-paid-quote`(새로: 확정 → 결제 → 사양 · 부품 변경 → 읽기 주소 · 관리자 화면 → 작업지시서 · 검사성적서).
- **운영** — `migrate deploy` 1본(`20261223150000_smartsmt_confirmed_envelope`, 열 하나 추가)과 API 재배포. 웹 · sp-php 변경 없음. 12-23 배포 · 저장본 23건 채움. §28.3 은 그 뒤의 API 재배포(DB 변경 없음).
- **이미 확정한 의뢰** — 저장본이 없어 전처럼 읽을 때 만든다. 배포한 뒤 `pnpm --filter api smartsmt:freeze-confirmed` 로 무엇을 채울지 보고 `--apply` 로 한 번 채운다. 지금 읽기 주소가 주는 것과 같은 내용을 굳히고, 확정 시각은 바꾸지 않는다.

## 29. 세트 수가 어긋난 견적서 · 판 19 의 미실장 자리 (2026-12-24 구현)

**계기** — SmartSMT 가 12-24 에 판 19 를 냈다. BOM 에 NC · DNP 로 적힌 부품이 `mount: "NC"` 와 `nc_refs` 로 오고, 전자부품을 시키지 않아도 부품 줄이 온다(실측 확인). 같은 날 실측(견적 #175)에서 고객이 **수량을 바꾼 직후**에 요청하면 부품이 바꾸기 전 세트 수로 계산돼 오는 것을 찾았다. 조립은 101세트인데 부품은 6세트다. 견적서는 13:12:19 에 만들어졌고 SmartSMT 가 쓰는 BOM 견적은 2.7초 뒤에야 101세트로 바뀌었다. 우리 쪽도 부품 줄만 견주어 "내용이 같다"고 보고 6세트짜리 진행 건을 그대로 이어, 확정하고 발주했다면 125종이 모두 모자랐다.

### 29.1 세트 수

- **알아보는 법** — 견적서의 PARTS 블록 `reason: "QTY_MISMATCH"` 와 `detail.qty_mismatch {assembled_qty, source_qty}`(계약 `smartsmtPartsQtyMismatch`). `QTY_UNVERIFIED` 는 다르다 — 세트 수는 맞고 몇 줄의 수량을 확인하지 못했다는 뜻이라 막지 않는다(#159 는 이 값으로 왔지만 101세트로 맞았다). 부품을 사지 않는 견적은 묻지 않는다.
- **진행 건의 세트 수 = 견적의 세트 수.** 복제할 때 `setQty` 를 견적의 수량으로 적는다. 어긋난 견적서면 줄의 `qty` 를 쓰지 않고 한 세트 수량 × 견적의 세트 수로 다시 세고, 그 수량의 가격 구간으로 단가를 다시 찍는다. **재고가 모자란 부품은 가격을 비운다** — BOM 엔진이 수량을 늘릴 때와 같다. #175 로 견주면 이렇게 낸 부품 금액이 smteyes 가 나중에 보인 2,278,542원과 원 단위까지 같다(재고를 묻지 않으면 528만원이 된다). 재고는 주문 수량이 그대로일 때도 본다 — 최소 주문 수량이 커서 6세트나 101세트나 500개인 부품도 재고가 300개면 비운다.
- **진행 건과 견적의 세트 수가 다르면 달라진 진행 건이다**(`stale`) — 부품 줄이 같아도, 이미 그 견적으로 이어 둔 것이어도 알린다. 손대지 않은 진행 건은 견적서를 받을 때 저절로 다시 만들고, 손댄 것은 두고 [다시 만들기]를 보인다.
- **막는 자리 둘** — BOM 확정(`POST /bom-quotes/:id/complete`)과 SMT 견적 확정(`PUT /smt/quotes/:id/review`)이 409 `SMT_SET_MISMATCH` 로 까닭을 말한다. 어긋난 진행 건의 확정가는 트랙 금액으로 쓰지 않는다(`trackPrices[].setMismatch`, state 는 pending) — 그래서 이미 보낸 견적으로 주문하는 길도 막힌다. 진행 건이 없는 견적은 견적서의 표시를 보고, 담당자가 부품 금액을 직접 넣으면 확정할 수 있다.
- **실제로 주문된** 의뢰는 묻지 않는다 — 금액이 정해졌다. 담은 표시(`orderedQuoteId`)가 아니라 영카트의 주문 상태로 본다(§29.4). 12-24 서버 조회: 어긋난 의뢰는 부품 진행 건 59건 가운데 시험 의뢰 `662bbf5ceb3d` 하나다.

### 29.2 미실장 자리

- **판 19 부터 줄의 `nc_refs` 가 최종 값이다** — BOM 의 표기와 고객이 바꾼 것을 합쳤다. 칸이 있으면 비어 있어도 그것만 본다. 판 18 까지는 줄의 `mount` 와 `nc_overrides` 로 센다. 판정은 계약 `smartsmtLineNcRefs` 하나이고 부품 진행 건 · 작업지시서(검사성적서) · 관리자 「NC」 · 「부품 구매」 카드 · 실장 점수 견주기가 함께 쓴다.
- 「견적」 탭의 NC 는 줄이 통째로 미실장인 것만 셌다 — 한 자리만 미실장인 것까지 센다(#179: 10줄 17개 → 12줄 19개). 그 줄에는 "같은 줄의 나머지 N자리는 실장"을 적는다.
- **SmartSMT 가 미실장으로 읽는 글** — 값 칸 전체 또는 끝 괄호, DNP 칸의 `NC` · `N.C` · `DNP` · `DNF` · `DNI`(대소문자 무관). DNP 칸의 다른 글(`X` · `1`)은 실장으로 온다. 견적서에는 글만 있고 어느 줄인지 없어, 「분석 결과」에 "미실장으로 읽지 못한 DNP 칸의 글"을 확인 필요로 띄운다. 이름이 `NC/22uF…` 꼴인 것만으로는 미실장이 아니다.
- 구매에서 뺀 줄의 「실장 여부 확인」(§23.6)은 그대로 둔다 — 판 18 견적과, 이름에만 NC 가 적힌 줄이 남아 있다.

### 29.3 시험 · 운영(1차)

- 단위 — `smartsmt-part-lines`(계약의 판정) · `smartsmt-parts-lines` · `smartsmt-parts` · `smartsmt-pricing` · `smartsmt-part-gate` · `smartsmt-work-order` · 라우트 `admin-smt`. e2e — `smt-set-mismatch`(새로).
- **운영** — API · 웹 재배포. DB 변경 없음.

### 29.4 고객에게 가는 부품 줄 · 주문 상태 · 세트 수 읽기 (2026-12-24, 배포 전 검토에서 찾은 것)

29.1 로 우리 구매 BOM 은 101세트가 되지만, 배포 전에 #175 로 확정본을 만들어 보니 넷이 더 있었다.

**① 확정 견적서의 부품 줄** — 부품 금액은 2,278,542원인데 줄은 6세트 그대로라 줄 합계가 405,536원이었다(산 125줄 모두 수량이 틀리고, 재고가 모자라 비운 13줄에도 옛 금액이 남았다). 세트당 단가도 6으로 나눠 379,757원이었다.

- 부품 금액이 그 의뢰의 **부품 진행 건의 확정가일 때**, 확정 견적서의 PARTS 블록을 그 진행 건이 지금 사는 값으로 적는다 — 줄마다 `qty` · `unit_price` · `amount`, 블록의 `source_qty`(진행 건의 세트 수) · `display_only_unit_price`, `detail` 의 `items_total_krw` · `shipping_fee_krw` · `management_fee_krw` · `uncosted_*`. `qty_mismatch` 는 지운다. 읽는 곳 `lib/smartsmt-part-selections.ts`(`loadSmtPartsOfCase`), 적는 곳 계약 `applySmartsmtReview`(`partsPurchase`).
- 세트 수가 어긋난 견적만이 아니다 — 담당자가 부품을 바꾸거나 협력사 회신을 골라 단가가 달라진 견적도 줄 합계가 부품 금액과 맞게 된다. 협력사 부품의 줄 단가도 싣는다(사용자 결정 12-24). 협력사 **이름**은 전처럼 가린다(§28.3).
- 값이 같은 줄은 받은 숫자를 그대로 둔다. 바꾼 줄은 원 단위로 끊고, 끊으면서 생긴 몇 원은 오차가 큰 줄부터 1원씩 나눠 줄 합계를 진행 건의 부품값과 맞춘다.
- 진행 건에서 사지 않기로 한 줄은 가격을 비운다. 고객 제공 · 미실장 · 원래 값이 없던 줄은 그대로다.
- `staff_edits` — 달라진 줄의 `qty` · `unit_price` 경로를 싣는다. 다만 세트 수가 어긋나 온 견적은 싣지 않는다 — 모든 줄이 달라지지만 담당자가 고친 것이 아니라 세트 수를 따라 바뀐 값이다.
- 적지 않는 때 — 담당자가 부품 금액을 직접 넣었다 · 진행 건이 다른 견적의 것이다 · REF 가 다르다 · 견적서에 `row_idx` 가 없다(버전 "14" 이하). 확정 총액을 예상 총액과 다르게 적으면 줄 합계와의 차이는 남는다 — BOM 확정 화면이 알리고, SMT 확정에는 고객 안내 글이 필요하다(§29.5).
- 이미 확정한 견적서는 저장본(§28)이라 바뀌지 않는다. 확정된 11건으로 견주면 §25 뒤에 만든 #112 · #179 는 달라지는 줄이 없다.

**② 주문된 의뢰인가** — `orderedQuoteId` 는 **장바구니에 담을 때** 적히고, 고객이 장바구니에서 빼거나 주문을 취소해도 남는다. 그 칸으로 "주문됨"을 가려 그 뒤에 온 견적의 세트 수를 보지 않았고, 트랙 금액도 옛 견적의 것으로 읽었다.

- 지금 견적과 주문 여부는 영카트의 상태로 가른다 — `smtCurrentQuoteOf(order, link)`: 실제로 주문된 의뢰는 주문한 견적, 그 밖에는 마지막 견적.
- 취소했거나 장바구니에서 뺀 의뢰에 새 견적이 오면 담은 표시를 지운다(`saveSmartsmtQuote`). 그사이 다시 담았으면 건드리지 않는다. 장바구니에 담긴 의뢰는 전처럼 카트 줄을 빼면서 지운다.

**③ 세트 수** — SmartSMT 가 SMT 작업비를 셈하지 못한 견적서에는 `quote.quantity` 가 없다(12-24 서버: 167건 가운데 18건, 모두 부품이 들어 있다). 계약 `smartsmtQuoteSets` 하나로 읽는다 — `quote.quantity` → 없으면 `header.quantities.total_set_qty`. 받을 때 이 값을 저장하므로 목록 · 게이트가 같은 수를 본다. 이미 저장된 18건은 채우지 않았다(진행 건이 있는 5건은 세트 수가 맞다) — 확정 검사는 칸이 비면 견적서에서 읽는다(`smtSetsOfQuote`).

**④ 후보를 다시 계산하지 않는다** — 복제한 후보는 앞 수량으로 판정한 값이라 진행 건에서 바로 고를 수 있는 것이 없었다. 29.8 에서 고쳤다.

- 시험 — 단위: `smartsmt-review` · `smartsmt-part-selections` · `smartsmt-pricing` · `smartsmt-parts` · `smartsmt-parts-lines` · `smartsmt-part-gate` · `smartsmt-shop-order` · `smartsmt-part-lines` · 라우트 `smartsmt-inbound` · `admin-smt`. e2e: `smt-set-mismatch` 가 고객에게 가는 견적서의 줄 합계, 장바구니에서 뺀 뒤 · 주문을 취소한 뒤의 새 견적까지 본다.
- **운영** — 1차와 함께 배포한다. API · 웹 재배포, DB 변경 없음.

### 29.5 달라진 진행 건 · 줄 합계와의 차이 · 관리자 미리보기 (2026-12-24, 배포 전 두 번째 검토)

29.4 를 넣은 뒤에도 **정상이 아닌 경로**에서 부품 금액과 고객의 줄이 어긋난 채 확정됐다. 로컬 API 로 재현하고 고쳤다. DB 변경 없음.

**① 「새 견적과 다름」이면 확정을 막는다** — 세트 수는 같고 사양 · 제조 파일 · 부품 줄이 바뀐 새 견적이 오면, 이미 손댄 진행 건은 그대로 남는다(§13.8). 그 확정가가 새 견적의 금액으로 들어가 확정됐다(재현: 부품 금액 5,200원 · 줄 합계 15,250원, 발주는 옛 부품. PCB 도 같아서 층수를 바꾼 견적이 옛 확정가로 확정됐다). 화면에 배지는 떴지만 확정 단추가 눌렸다.

- SMT 확정(`PUT /smt/quotes/:id/review`, confirm)이 409 `SMT_CASE_STALE`. 판정은 진행 카드의 배지와 같은 `stale` 이고, 서버와 화면이 계약 `smtStaleKinds` · `smtStaleText` 를 함께 쓴다. 임시 저장은 된다.
- PCB · 부품은 확정가를 정하기 전에도 막는다(옛 진행 건에 값을 정하지 않게). 메탈마스크는 공급가를 등록했을 때만 — 등록 전이면 SmartSMT 금액으로 보낸다(§19).
- 푸는 길은 [다시 만들기]다. 그 진행 건의 협력사 견적 · 확정가가 지워진다 — 주문 전이라 발주는 없다.
- 이 견적의 진행 건인데 자리(REF)가 견적서와 다른 경우도 `stale` 이다(줄을 이을 수 없다) — 배지와 [다시 만들기]가 함께 보인다(§29.6). 12-24 서버에는 없다. 다시 만들어도 다르면 견적서와 SmartSMT 의 BOM 이 어긋난 것이라 고객에게 견적을 다시 요청한다. 줄 번호가 없는 견적서(버전 "14" 이하)는 견줄 수 없으므로 막지 않는다.

**② 부품 금액이 고객의 줄 합계와 다르면 고객 안내 글이 있어야 한다** — 담당자가 진행 건에 부품을 더하면 부품 금액에는 들고 고객의 줄에는 없다(견적서에 줄을 더하지 않는다, §14.2). 확정 총액을 예상 총액과 다르게 적어도 차이가 난다. 막으면 부품을 더한 의뢰는 견적을 보낼 수 없으므로, **차액과 더한 부품 수를 보이고 안내 글(`customerNote`)을 적으면 확정된다**(사용자 결정 12-24). 비어 있으면 409 `PARTS_GAP_NOTE_REQUIRED`. 차액 = 부품 금액 − (줄 합계 + 운송료 + 관리비), 계약 `smartsmtPartsGap`(보낼 견적서 자체로 센다, §29.6).

**③ 관리자 미리보기 = 고객에게 갈 견적서** — [반영 금액]의 카드 · 「예상 견적」 · 「검토서」 인쇄물이 부품 줄을 받은 값으로 그렸다(#175: 6세트 · U16·U20 12개 · 세트당 379,757원). 상세 응답의 `partsCase`(진행 건의 지금 부품 · 구매 값)를 반영본(`applySmartsmtDraft`)이 확정 견적서와 **같은 함수**로 적는다. 주문된 견적이면 저장본(§28)에서 읽는다(`confirmedPartsCase`).

- 「견적 확정」 표의 **부품 줄**은 스마트 BOM 진행 건이 금액을 정하는 견적이면 읽기 전용이다 — 전에는 입력칸이 열려 있었지만 서버가 버렸다. 고객에게 갈 수량 · 단가 · 금액을 보이고, 고치는 일은 그 진행 건에서 한다.

**④ 취소한 주문의 PCB 확정가** — 주문을 취소한 의뢰에 새 견적이 와도 PCB 확정가를 넣을 수 없었다(`ALREADY_ORDERED`). 일반 PCB 견적의 카트 판정(취소도 주문됨으로 센다)을 그대로 써서다. SMT 의뢰는 취소 뒤 새 카트 줄로 다시 주문하므로, `lib/pcb-price.ts` 가 취소한 줄을 주문으로 보지 않는다. e2e 를 넓히다 찾았다.

**⑤ 작은 것** — 가격 없는 부품 수는 두 칸이 다르다: `uncosted_count` 는 진행 건에서 사는 부품 수, `uncosted_line_count` 는 금액이 빈 견적서 줄 수(구매에서 뺀 줄도 든다. #175 28 · 29, #179 2 · 3). 줄 합계의 1원 차이는 단가가 조금만 바뀐 줄도 다시 끊고, 모자라면 그대로인 줄에서도 나눠 맞춘다.

- 시험 — 단위: `smartsmt-review` · `smartsmt-part-selections` · `smartsmt-pricing` · `smartsmt-part-gate` · `pcb-price`(새로) · 라우트 `admin-smt`. e2e: `smt-set-mismatch` ④(미리보기) ⑦(달라진 진행 건) ⑧(더한 부품과 안내 글).
- **운영** — 29.1 ~ 29.4 와 함께 배포한다. API · 웹 재배포, DB 변경 없음. 배포 뒤 시험 의뢰 `3689449c823a`(견적 #111)는 확정이 막혀야 맞다 — 부품이 바뀐 새 견적인데 옛 진행 건(#1998)이 남아 있다.

### 29.6 평소 길이 아닐 때 (2026-12-24, 배포 전 세 번째 검토)

29.5 의 검사는 진행 건을 제대로 읽었을 때만 돌았고, 막은 뒤에 눌러야 하는 [다시 만들기]가 실패하면 옛것을 잃었다. 로컬 API 로 재현하고 고쳤다. DB 변경 없음.

**① 다시 만들기 — 만들고, 옮기고, 지운다** — 전에는 옛 진행 건을 먼저 지웠다. 제조 파일의 사본을 만들지 못하면(재현: 파일서버에 파일 없음, 502 `FILE_COPY_FAILED`) 협력사 견적과 확정가가 사라지고 새 진행 건도 없었다.

- 새 진행 건을 만든 뒤 파트 줄(`sp_smt_part`)을 그리로 옮기고 옛것을 지운다(`movePartTo`). 만들지 못하면 옛 진행 건 · 확정가 · 보낸 견적이 그대로다.
- 만드는 동안(몇 초) 의뢰가 바뀌면 새것을 되돌린다 — 무엇을 다시 보는가는 29.7 ①.
- 협력사 회신을 이력으로 남기는 것은 하지 않았다 — 저장 구조를 새로 정해야 한다(후속).

**② 확정 검사 = 보낼 견적서를 검사하고 그대로 저장** — 전에는 진행 건을 따로 두 번 읽었고(검사 · 저장본), 진행 건을 줄에 잇지 못하면 검사를 건너뛰었다.

- 확정하면 고객에게 갈 견적서를 먼저 만들고(`buildSmtConfirmedEnvelope`), **그 견적서의** 부품 금액과 줄 합계를 견준 뒤 그것을 저장한다. 만들지 못하면 503 `CONFIRM_BUILD_FAILED` 이고 확정되지 않는다.
- 그래서 줄 번호가 없는 견적서(버전 "14" 이하)와 부품 금액을 직접 넣은 견적도 차이가 있으면 안내 글이 필요하다. 받은 견적서가 잘못 걸릴 일은 없다 — 12-24 서버의 부품 줄이 있는 113건 모두 금액 = 줄 합계 + 운송료 + 관리비다.
- 부품 금액이 진행 건의 확정가인데 그 구매 값을 줄에 싣지 못했으면 안내 글이 있어도 막는다(409 `SMT_CASE_STALE`).
- 내용은 같은데 앞 견적에 이어진 채인 진행 건(견적서를 받을 때 잇기에 실패한 것)은 확정할 때 잇는다(`settleSmtParts` — 진행 건의 모습을 적기 전에 한다, §35.2). 12-24 서버에는 없다.

**③ 작은 것** — 부품 줄 표의 「가격 없음」 수를 「부품 구매」 카드와 같게: 구매에서 뺀 줄(`match EXCLUDED`)은 세지 않는다(#175 28 · #179 2). 원 단위 차이를 나눌 때 0원인 줄은 건드리지 않는다(#179 에서 한 줄을 0원으로 고르면 −1원이 되던 것).

**관리비 · 운송료에 적은 금액은 고객 데이터에 이름 그대로 나간다**(`management_fee_krw` · `shipping_fee_krw`) — 고객에게 보여도 되는 비용만 적는다. 12-24 까지 적은 진행 건은 없다.

- 시험 — 단위: `smartsmt-parts`(만들지 못함 · 만드는 사이 주문 · 잇기 · REF) · `smartsmt-review` · `smartsmt-part-selections` · 라우트 `admin-smt`. e2e: `smt-set-mismatch` ⑨.
- **운영** — 29.1 ~ 29.5 와 함께 배포한다. API · 웹 재배포, DB 변경 없음.

### 29.7 다시 만드는 사이에 바뀐 의뢰 · 이어지지 않은 진행 건의 화면 (2026-12-24, 배포 전 네 번째 검토)

진짜 로컬 DB 에서, 다시 만들기가 제조 파일의 사본을 올리는 순간에 멈춰 두고 그사이 다른 일을 일으켜 재현했다. DB 변경 없음.

**① 옮기기 직전에 지금 값으로 다시 본다** — 전에는 처음 읽은 장바구니 번호로 주문 여부를 다시 물었다. 그사이 **새로 담아** 결제하면 번호가 달라 주문을 알아채지 못했고, 결제된 의뢰의 진행 건이 확정가(95,700원) 없는 새것으로 바뀌었다. 그사이 온 새 견적도 몰라 앞 견적에 이었다.

- 의뢰 행(`sp_smt_order`)을 잠그고 장바구니 번호 · 담은 견적 · 최신 견적을 처음 읽은 값과 견준다. 하나라도 다르거나 파트의 연결이 바뀌었으면 새로 만든 것만 지우고 `CHANGED`(「만드는 사이 의뢰가 바뀌었습니다」). 주문됐거나 발주가 있으면 전처럼 `IN_PROGRESS`.
- 결제는 이 잠금을 모른다고 보고 옮긴 뒤에 한 번 더 확인했으나, 그것으로는 모자랐다 — 29.9 에서 카트 줄을 잠그는 것으로, 29.10 에서 의뢰 행 → 카트 줄 차례로 잠그는 것으로 바꿨다.

**② 화면도 내용이 같은 진행 건이면 읽는다** — 내용은 같은데 앞 견적에 이어진 채인 진행 건은 확정할 때 잇는다(29.6 ②). 그런데 화면은 이어지지 않았다고 값을 읽지 않아, 5,000원의 거짓 차이를 알리고 [확정]을 잠갔다 — 서버는 그대로 확정해 주는 견적이었다.

- 견적 상세가 달라지지 않은(`stale` 이 아닌) 진행 건이면 연결이 늦었어도 부품 줄 · 구매 금액 · 고친 PCB 사양을 읽는다(`sameContent`). 보기만 하고 잇지는 않는다. 고객에게 갈 저장본은 전처럼 이어진 진행 건만 읽는다.

- 시험 — 단위: `smartsmt-parts`(새로 담음 · 새 견적 · 연결 바뀜 · 옮긴 뒤 주문) · `smartsmt-part-selections` · `smartsmt-pcb-spec` · 라우트 `admin-smt`. e2e: `smt-set-mismatch` ⑨ ㉯. ①은 위의 방법으로 고친 뒤에 다시 재현해 진행 건 · 확정가 · 주문이 그대로인 것을 확인했다(e2e 로는 남기지 않았다 — 도중에 멈출 자리가 제품 코드에 없다).
- **운영** — 29.1 ~ 29.6 과 함께 배포했다(12-24 21:52, `3a8a4c73b`). DB 변경 없음. 서버에서 확인: #175 [다시 만들기] → BOM 진행 건 #2156, 101세트 · U16·U20 202개 · 2,278,542원. #179 NC 12줄 19개. #111 은 확정이 막힌다.

### 29.8 복제한 후보를 진행 건의 수량으로 다시 판정 (2026-12-24)

부품 후보에는 엔진이 매긴 판정(주문 수량 · 적용 단가 · 살 수 있는가)이 붙어 있고, 판정은 **그것을 받은 필요 수량에서만** 쓸 수 있다. 복제하면서 수량이 바뀐 줄은 후보가 모두 옛 수량의 판정이라, 후보 서랍에 가격이 없고 고르면 409 `OFFER_NOT_PRICED` 였다.

- **실제로 어디에 있나(12-24 서버, 부품 진행 건 59개)** — 5개 진행 건의 9줄. 모두 고객이 한 세트 수량을 고쳤거나 한 자리만 미실장으로 바꾼 줄이다(#179 의 C19 · 저항 줄 등). 세트 수가 어긋난 견적서(29.1)를 받아 자동으로 만든 진행 건이면 모든 줄이 그렇게 된다. #175 는 견적서를 받고 1분쯤 뒤 SmartSMT 가 원본 BOM 견적을 101세트로 고쳐, [다시 만들기]로 새로 복제한 #2156 의 후보는 이미 101세트 판정이다.
- **고친 것** — 진행 건을 만든 뒤, 필요 수량이 원본과 달라진 줄의 후보만 부품 엔진에 다시 판정시켜 갈아 끼운다(`reevaluateQuoteCandidates`, 고객이 BOM 견적의 수량을 바꿀 때 쓰는 `reevaluate-batch` 와 같은 길). 저장된 시세로 계산만 한다 — 공급사에 조회가 나가지 않는다.
- **고른 부품 · 주문 수량 · 가격은 바꾸지 않는다.** 재고가 모자라 가격을 비운 줄도 그대로 둔다(29.1) — 담당자가 후보를 고른다. 줄에는 추천 표시만 새로 적고, 앞 수량으로 견준 절감액은 지운다.
- 엔진이 꺼져 있거나 일부 줄을 답하지 못해도 진행 건은 만들어진다. 그 줄의 후보는 옛 판정으로 남고 로그에 적힌다. [공급사 비교]에서 다시 조회하거나, 발주 전이면 [다시 만들기]를 누른다.
- **실측** — #2156 의 실제 후보 972개(138줄)로 101세트 → 6세트 → 101세트를 돌려 처음 판정과 값이 모두 같았다. 다시 판정하기 전에는 고를 수 있는 후보가 0개, 뒤에는 749개. 2.3 ~ 2.8초(전체 줄), 두 줄이면 0.2초 — 어긋난 견적서를 받을 때만 응답이 그만큼 늦어진다.
- 시험 — 단위: `bom-quote-reprice`(후보만 바꿈 · 묻지 않음 · 일부 실패 · 엔진 꺼짐) · `smartsmt-parts`(어느 줄을 맡기는가). 부품 엔진이 있어야 해서 e2e 로는 남기지 않았고, 실제 후보로 견적 수신 → 후보 고르기(200) · 엔진 꺼짐까지 한 번 돌려 확인했다.
- **운영** — API 만 재배포. DB 변경 없음(12-24 22:20 배포, `2067c0318`). 이미 있는 5개 진행 건은 저절로 바뀌지 않는다.

### 29.9 겹쳐도 확정과 진행 건을 잃지 않게 (2026-12-24, 배포 뒤 다섯 번째 검토)

29.7 을 배포한 뒤의 검토를 진짜 로컬 DB 와 화면으로 재현했다. DB 변경 없음. 서버에서 장바구니 · 주문 상태인 21건은 모두 확정과 저장본이 온전했다.

**재현한 것**

| | 결과 |
|---|---|
| 담당자 A 가 「새 견적과 다름」 화면을 열어 둔 사이 B 가 다시 만들고 값을 확정해 견적을 보냈다. A 가 [다시 만들기]를 누른다 | B 의 진행 건과 확정가(95,700원)가 지워지고 보낸 견적이 임시 저장이 됐다. 결제와 겹치지 않아도 된다. 탭을 오가면 화면이 새로 읽히지만, 각자 띄워 둔 화면은 그대로다 |
| 확정을 푸는 도중(약 0.01초)에 결제된다 | 결제한 의뢰인데 고객에게 확정 견적서가 없다(「검토 중」). 주문 잠금(`ORDER_LOCKED`) 때문에 다시 확정할 수도 없다 |
| 파트를 옮긴 뒤의 처리가 DB 오류로 실패한다 | 값 없는 새 진행 건으로 바뀐 채, 옛것이 주인 없이 남았다 |

**① 화면에서 본 것을 함께 보낸다** — [다시 만들기]는 그 순간 화면에 있던 진행 건 번호와 견적(`seen`, 상세의 `parts[].refId` · `quoteRowId`)을 보낸다. 지금 것과 다르거나 보내지 않으면(배포 전부터 열어 둔 화면) `CHANGED`. **지금 견적에 맞는 진행 건은 다시 만들지 않는다** — 화면에도 단추가 없다. 거절되면 화면을 새로 읽는다.

**② 담아 둔 의뢰는 다시 만들지 않는다**(`IN_CART`) — 담은 금액에 그 진행 건의 확정가가 들어 있다. PCB 확정가를 고칠 때와 같은 규칙이다. 새 견적이 오면 카트에서 빠지므로 정상적인 다시 만들기는 걸리지 않는다. 메탈마스크는 보낸 견적을 묶지 않아 담겨 있어도 된다(§19).

**③ 카트 줄을 잠근 채 바꾼다** — 이 절의 함수와 잠그는 차례는 29.10 에서 바꿨다(`withSmtOrder` · `changeSmtCart`, 의뢰 행 → 카트 줄). 29.7 에서 "결제는 PHP 가 해서 잠글 수 없다"고 한 것은 틀렸다. `g5_shop_cart` 는 InnoDB 라, 그 줄을 `FOR UPDATE` 로 잠그면 영카트의 주문(카트 UPDATE)이 기다린다(실측: 1.5초 잠그면 1.5초 뒤에 끝난다).

- 다시 만들기 — 주문 여부를 보고, 파트를 옮기고, 보낸 견적을 푸는 것까지 한 번에 한다. 중간에 실패하면 셋 다 없던 일이 되고 새로 만든 것만 지운다. 지우다 끊어진 연결에 걸리면 한 번 더 한다.
- 보낸 견적 풀기(`unconfirmSmtQuote`) · 확정 고치기 · 되돌리기 — 주문 여부를 보고, 담아 둔 줄을 빼고, 바꾸는 셋 사이에 결제가 끼어들지 못한다. 먼저 결제됐으면 아무것도 바뀌지 않고, 나중이면 담긴 줄이 없어 주문에 들지 않는다. 확정 견적서를 만드는 사이에 결제된 것도 여기서 걸린다(409 `ORDER_LOCKED`).
- **영카트와 같은 길로 잠근다**(`od_id` 색인 → 줄). 영카트의 주문 문장은 장바구니 번호(`od_id`)로 줄을 찾는다. 줄 번호로 먼저 잠그고 지우면 순서가 엇갈려 교착이 나는데, 밀려난 쪽이 결제면 고객의 결제가 취소된다. 처음 만든 판이 그랬고(200회 중 31회), 담아 둔 줄을 빼는 기존 함수(`deleteCartRowIfUnordered` — 새 견적 받기 · 의뢰 삭제 · 다른 장바구니에 다시 담기 · BOM 진행 건 삭제)도 그랬다(600회 중 14회, 모두 결제 쪽 오류). 둘 다 이 길로 바꿨다. 이쪽이 밀려나면 아직 바꾼 것이 없으므로 처음부터 다시 한다(세 번까지).
- 실측 — 확정 풀기 300회 · 줄 빼기 900회를 영카트의 문장과 겹쳤다: 어긋남 0, 결제 오류 0, 이쪽 오류 0, 가장 오래 걸린 것 22ms.

**남는 것** — 카트 줄의 잠금은 영카트가 그 줄을 주문으로 옮기는 순간만 막는다. 주문을 처리하는 나머지 시간은 29.10 에서 막았다. (처음에는 "결제창을 띄워 둔 동안"이 위험하다고 적었는데 틀렸다 — 그때 바뀌면 영카트가 승인을 부르기 전에 멈춘다. 29.10 에서 실측.)

- 시험 — 단위: `g5-db-cart-lock` · `smartsmt-shop-order` · `smartsmt-pricing` · `smartsmt-parts` · 라우트 `admin-smt`. e2e: `smt-set-mismatch` ⑩(오래 열어 둔 화면 · 담아 둔 의뢰 · 확정을 푸는 도중의 결제는 기다렸다가 0행) · `smt-linked` ⑥(`seen` 없는 요청).
- **운영** — API · 웹 재배포. DB 변경 없음. 배포 전부터 열어 둔 화면의 [다시 만들기]는 「그사이 의뢰가 바뀌어…」로 멈춘다 — 새로 고치면 된다.

### 29.10 결제 · 담기 · 확정 · 새 견적이 겹쳐도 어긋나지 않게 (2026-12-25, 여섯 번째 검토)

29.9 를 배포한 뒤의 검토를 로컬 DB 와 **진짜 주문서**(`/shop/orderform.php`)로 재현했다. DB 변경 없음. PHP 파일이 하나 늘었다.

**재현한 것**

| | 결과 |
|---|---|
| 새 견적의 파일을 올리는 동안(운영 180건: 평균 1.6초, 최대 5.7초) 고객이 담거나 결제한다 | 결제한 의뢰의 마지막 견적이 새 견적으로 바뀌어, 고객에게 「검토 중」으로 보이고 확정 견적서가 사라진다 |
| 담당자가 금액을 고쳐 확정하는 사이(약 0.03초) 고객이 처음으로 담는다 | 302,940원으로 담겼는데 확정은 313,394원이 됐다. 결제하지 않아도 옛 금액이 담긴 채 남는다 |
| 다시 만들기 · 확정 풀기의 마지막 저장에서 연결이 끊긴다 | 카트 쪽과 의뢰 쪽을 다른 연결로 저장해 반만 남는다 — 파트가 지워진 진행 건을 가리키거나, 확정은 풀렸는데 옛 금액의 카트 줄이 남는다 |
| 영카트가 주문을 저장하는 사이(무통장 0.04초, 카드 승인이면 몇 초)에 카트 줄이 빠진다 | 314,116원짜리 주문에 품목이 0개다. 2건 중 1건이 빠지면 628,232원 주문에 314,116원어치만 붙는다. 영카트는 옮긴 줄이 0줄이어도 오류로 보지 않는다 |

**① 의뢰 → 카트 줄 차례로 잠그고 한 번에 저장한다**(`withSmtOrder`, `lib/smartsmt-shop-order.ts`) — 확정 · 임시 저장 · 되돌리기 · 다시 만들기 · 담기 · 새 견적 저장 · 의뢰 삭제 · PCB 나 부품이 바뀌어 보낸 견적이 풀리는 것이 모두 이 길로 간다.

- 의뢰 행(`sp_smt_order`)을 잠그고, 카트 줄을 영카트와 같은 길(`od_id` 색인)로 잠그고, **그때의 값**을 보고 바꾼다. 그누보드와 우리 표가 같은 DB 라 카트 줄까지 한 트랜잭션이다 — 중간에 실패하면 모두 없던 일이 된다.
- 담는 금액은 화면을 열 때가 아니라 잠근 뒤에 읽은 확정 금액이다. 확정하는 사이에 담으면 고친 금액으로 담기고, 확정을 푸는 사이면 담기지 않는다.
- 확정은 견적서를 만드는 사이 새 견적이 오거나 진행 건(가격 · 사양 · 부품)이 바뀌었으면 하지 않는다 — 409 `SMT_REVIEW_CHANGED`(`smtCasesStamp`). 임시 저장은 견주지 않는다.
- **차례를 섞지 않는다.** 카트 줄을 먼저 잠그는 곳이 하나라도 있으면 서로 기다리다 한쪽이 밀려난다(실측 600회에 68번). 의뢰의 견적 · 확정 · 카트 줄을 바꾸는 코드는 새로 만들지 말고 `withSmtOrder` · `changeSmtCart` 를 쓴다. 그 안의 쓰기는 모두 받은 `tx` 로 한다.
- 의뢰 삭제 — 파일과 진행 건은 DB 삭제가 저장된 **뒤**에 지운다. 먼저 지우면 삭제가 실패했을 때 반쪽 의뢰가 남는다.

**② 영카트가 주문을 처리하는 동안에는 바꾸지 않는다**(`changeSmtCart` · `holdCarts`) — PHP 는 주문 처리를 시작할 때 DB 이름 잠금 `sp-order:{장바구니 번호}` 를 쥐고, 카트 줄을 주문으로 옮기면 놓는다(`samplepcb-web/extend/sp_order_guard.extend.php`, 코어 비수정). 요청이 끝나거나 PHP 가 죽으면 DB 연결과 함께 저절로 풀린다 — 시간이 지난 표시를 치우는 일이 없다.

- 그 장바구니에 담긴 의뢰를 바꾸려면 같은 이름을 잡아야 한다. 최대 3초(새 견적은 10초) 기다려, 끝났으면 결과를 보고 409 `ORDER_LOCKED`, 끝나지 않으면 409 `ORDER_PAYING`(「고객이 결제를 진행하고 있습니다」). 의뢰 삭제는 주문된 것으로 보고 건너뛴다. 새 견적은 10초가 지나도 끝나지 않으면 주문된 것으로 본다 — SmartSMT 는 다시 보내지 않는다.
- 다른 탭에서 의뢰를 더 담는 것도 같다 — 처리하는 중인 주문에 섞인다. 고객 화면에 「지금 결제를 처리하고 있습니다」.
- 두 쪽의 이름 규칙은 함께 고친다.

**③ 주문을 저장한 직후 품목과 금액을 견준다**(같은 PHP 파일) — 코어의 훅(`sql_query_after`)으로 "카트 줄을 주문으로 옮기는 문장"이 끝난 때를 알아, 옮겨진 줄의 합계가 주문 금액과 다르면 주문을 접는다: 결제 취소 → 카트 되돌리기 → 주문 삭제 → 장바구니로(코어의 「포인트 잔액 부족」 처리와 같은 차례). 까닭은 `g5_shop_order_post_log` 에 남는다. **모든 상품의 주문에 적용된다**(PCB · 부품 · 개발의뢰 · 재능마켓) — 이름 잠금을 모르는 길(PCB · 부품 진행 건 삭제 등)이 남아 있어 필요하다. 줄 수가 아니라 합계를 본다: 2건 중 1건이 빠지면 옮긴 줄은 0이 아니다. 금액이 같은 다른 품목으로 바뀐 것은 합계로 알 수 없어, 29.11 에서 품목까지 견준다.

**④ 주문된 의뢰는 주문한 견적을 보인다** — 고객 견적관리(`GET /api/smt/orders`)와 SmartSMT 의 읽기 주소가 마지막 견적 대신 **주문한 견적**의 확정 · 금액 · 확정 견적서를 준다. 원본 파일과 작업 상태도 그 견적까지의 것이다. 보통은 둘이 같아 아무것도 더 읽지 않는다.

**결제창을 띄워 둔 동안은 막지 않는다** — KCP 는 그때 인증만 하고, 승인은 돌아온 요청에서 영카트가 장바구니 금액을 검사한 **뒤**에 부른다. 그사이 확정이 풀렸으면 승인을 부르기 전에 멈춘다(실측: 카드 1건 · 2건 중 1건 모두 주문 0). 창을 닫고 떠난 고객 때문에 담당자가 막히는 쪽이 더 나쁘다. 이니시스 모바일처럼 승인이 검사보다 먼저인 방식으로 바꾸면 다시 봐야 한다.

**실측**(로컬, 고친 뒤)

- 영카트의 주문 처리와 확정 · 풀기 · 담기 · 새 견적 · 삭제를 1,200회 겹쳤다: 담긴 금액과 확정 금액이 다른 의뢰 0, 품목이 어긋난 주문 0, 오류 0, 가장 오래 걸린 것 113ms. 같은 일을 이름 잠금 없이 하면 250회에 98번 주문의 품목이 어긋난다 — 줄 잠금만으로는 모자란다.
- 무통장 주문에서 표시가 걸려 있는 시간 39ms.
- ③의 식이 멀쩡한 주문을 접지 않는가 — 로컬에 있는 주문 15,970건(대부분 옛 사이트에서 옮겨 온 것 — PCB · 부품 · 메탈마스크 · 개발의뢰 · 재능마켓 · 일반 상품, 취소한 줄이 있는 주문은 뺐다)에서 품목 합계와 주문 금액이 모두 같다. PCB · 부품 여정(e2e `journey-money-race` · `journey-bom-reorder` · `journey-bom-case-deletion`)의 진짜 주문서도 그대로 통과한다.

**시험** — 단위: `g5-db-cart-lock` · `smartsmt-shop-order` · `smartsmt-pricing` · `smartsmt-parts` · `smartsmt-orders` · 라우트 `admin-smt` · `smartsmt-orders` · `smartsmt-inbound`. e2e: **`smt-checkout`**(7건, 진짜 주문서 — 결제창이 열린 동안 풀기 · 처리하는 동안의 확정 · 담기 · 삭제 · 새 견적 · PHP 가 죽은 때 · 줄이 빠진 주문 접기 · 확정하는 사이 담기 · 저장하다 끊긴 때 · 주문한 견적 보이기 · 거절된 까닭이 담당자 화면과 고객 화면에 보이는지). 주문 저장을 세워 두므로 **혼자 돌린다**. PHP 파일을 빼면 실패하는 것을 확인했다.

**시험하지 못한 것** — 실제 카드 승인과, 승인된 결제의 자동 취소. 아래를 볼 것.

> **⚠ 카드 결제를 켜기 전에** — 지금 그누보드(5.6.31)는 결제 자동 취소가 **동작하지 않는다**. `shop/cancel_pg.inc.php` 가 `G5_IS_SHOP` 상수가 없으면 바로 끝나는데 그 상수를 정의하는 곳이 없다. 포인트 부족 · 금액 불일치 · 주문 저장 실패로 접히는 주문의 카드 승인이 취소되지 않은 채 남고, 화면도 그 자리에서 멈춘다. 원본은 5.6.54 에서 고쳤고 그 뒤에 보안 수정(승인된 거래번호와 같을 때만 취소, KVE-2026-3784)이 더 있다. 서버는 무통장만 켜져 있어(`de_card_use=0`) 지금은 해가 없다. 켜기 전에 그누보드를 올리고, KCP 시험 결제로 승인과 자동 취소를 확인한다(`docs/UPSTREAM_SYNC.md` §6). 우리 PHP 파일(③)은 이번 요청에서 승인된 결제일 때만 그 상수를 정의하고 취소를 부른다.

**운영** — API · 웹 재배포 + PHP 파일 둘(`extend/sp_order_guard.extend.php` 새로 · `spcb/pages/quotes.php`). DB 변경 없음. PHP 만, 또는 API 만 먼저 나가도 주문은 전처럼 된다 — 서로 기다리지 않을 뿐이다. 되돌릴 때는 `extend/sp_order_guard.extend.php` 를 지우면 PHP 쪽이 꺼진다. 12-25 01:30 배포(`dd800ba1c`). 서버에서 확인: 의뢰 105건(주문 20 · 담김 2)을 새 길로 잠그고 읽어 가장 느린 것이 26ms, 주문한 견적과 마지막 견적이 다른 의뢰 0건, 주문 처리 페이지 · #175 · #179 · #111 · 고객 견적관리 정상. 서버에서 실제 주문도 확인했다(#179, 무통장): 주문서를 띄워 둔 동안 확정을 풀면 주문이 만들어지지 않는다 · 주문하는 순간(0.15초 뒤) 확정을 풀면 409 `ORDER_LOCKED` 이고 주문은 913,802원 · 품목 1건으로 온전하다(2026122501462965) · 담당자 화면이 잠긴다 · 고객이 주문을 취소하면 풀린다. 시험 주문은 취소해 두었고 #179 는 같은 값으로 확정된 채다.
- **알아 둘 것** — 주문서를 띄워 둔 동안 확정이 풀리면 고객에게 「주문 요청 때까지 3시간 이상 경과되어 주문 상품이 초기화 됐습니다. 장바구니에서 … 다시 확인해 주십시오」가 뜬다(장바구니에 고르지 않은 다른 줄이 있을 때 — `shop/ajax.orderstock.php`, 코어의 글). 주문은 막히지만 까닭은 맞지 않는다.

### 29.11 주문서에 보인 것만 주문된다 · 장바구니를 한 번에 맡기 (2026-12-25, 배포 뒤 일곱 번째 검토)

29.10 을 배포한 뒤의 검토를 진짜 주문서와 로컬 DB 로 재현했다. DB 변경 없음.

**재현한 것**

| | 결과 |
|---|---|
| A 의 주문서를 열어 둔 채 다른 탭에서 **금액이 같은** B 의 주문서를 열고, 먼저 연 A 의 주문서를 낸다 | **B 가 주문된다.** 아무 안내도 없다. PCB 견적 두 건으로 해도 같다. 금액이 다르면 흰 화면에 「Error.」 |
| 다른 장바구니(다른 로그인)에 담겨 있던 의뢰를 옮겨 담는 주문이 한꺼번에 몰린다 | 7건은 바로 끝나고 **8건이면 모두 멈춘다.** 그 뒤의 보통 주문도 멈추고, API 를 다시 켜야 풀린다 |
| 다른 쪽이 장바구니를 13초 쥐고 있다 | PHP 는 10.2초 기다린 뒤 그대로 주문한다. 금액과 품목은 맞다 |

첫 번째는 29.10 이 만든 것이 아니라 영카트가 원래 그렇다 — "이번에 주문할 줄"을 장바구니마다 한 벌인 표시(`ct_select`)로만 기억하고, 낼 때 금액만 견준다. 드문 금액이 아니다: 로컬에 있는 지난 견적 주문 18,689줄 가운데 1,708줄(9%)은 같은 회원이 하루 안팎에 같은 금액의 다른 견적을 따로 주문한 것이다(34,100원 · 33,000원 · 38,500원이 가장 흔하다). 걸리면 다른 보드를 만든다.

**① 주문서에 보인 품목과 견준다**(`samplepcb-web/extend/sp_order_guard.extend.php`, 코어 비수정 · 모든 상품)

- 주문서를 그릴 때 그 품목의 지문(카트 줄 번호 · 상품 · 견적 번호 · 금액 · 수량)을 숨은 칸 `sp_order_items` 로 싣는다. 그리기 전과 다 그린 뒤에 한 번씩 읽어, 그리는 사이에 바뀌었으면 낼 때 걸리게 한다.
- 낼 때 지금 고른 줄의 지문과 다르면 아무것도 하기 전에 멈춘다 — 「주문서를 연 뒤 주문할 상품이 바뀌어 주문하지 않았습니다」, 장바구니로 보낸다. 금액이 달라졌을 때의 흰 화면(「Error.」)도 이 안내로 바뀌었다. 고른 것이 아예 없으면 전처럼 코어가 「장바구니가 비어 있습니다」로 알린다.
- 줄을 주문으로 옮긴 직후에도 합계(29.10 ③)와 함께 지문을 견준다 — 다른 상품의 [바로 주문]은 이 장바구니를 맡지 않고 표시를 옮기므로, 처리하는 사이에 금액이 같은 다른 견적으로 바뀔 수 있다. 다르면 접는다.
- 지문 없이 온 요청(배포 전에 연 주문서 · 결제창에서 돌아온 것)은 첫 번째 견주기만 건너뛴다.

**② 필요한 장바구니를 한 번에 맡는다**(`holdCarts`, `lib/g5-db.ts`) — 전에는 지금 장바구니를 쥔 채 옛 장바구니를 또 맡아 주문 하나가 연결을 둘씩 썼다. 이름 잠금의 연결은 8개라 8건이면 모두 두 번째를 기다리며 멈췄다.

- 고객 주문 라우트가 의뢰들이 담겨 있는 장바구니를 먼저 읽어(`loadSmtCarts`) 지금 장바구니와 함께 맡는다. 연결 하나에서 번호순으로 잡는다. 60건을 한꺼번에 옮겨도 바로 끝난다.
- 기다리는 시간(3초 · 새 견적은 10초)에 연결을 얻는 시간도 넣었다 — mysql2 의 풀은 기다리는 시간을 제한하지 않는다.
- **`holdCarts` 의 일 안에서 또 맡지 않는다.** 맡지 않은 장바구니로 그사이 옮겨진 의뢰는 담지 않고 `ORDER_PAYING` 으로 답한다. 견적관리 화면이 토큰을 받을 때마다 회원의 장바구니가 하나로 합쳐지므로(`spcb/api/me.php` → `set_cart_id`) 평소에는 생기지 않는다.

**③ 주문을 접을 때** — 카트 되돌리기와 주문 삭제를 한 트랜잭션으로 한다(전에는 되돌리기가 실패해도 주문이 지워질 수 있었다). 되돌리지 못하면 고객에게 다시 주문하지 말고 문의하라고 알리고, 관리자에게 코어의 주문 오류 메일을 보낸다. 품목을 읽지 못해 견주지 못한 주문은 그대로 두고 기록을 남긴다(서버 오류 로그 · `g5_shop_order_post_log`).

**하지 않은 것** — PHP 가 10초를 기다려도 장바구니를 맡지 못했을 때 주문을 멈추는 것. 그사이 줄이 바뀌었으면 ①의 두 번째 견주기가 접으므로 잘못된 주문은 생기지 않는다. 멈추게 하면 잠금에 문제가 생겼을 때 멀쩡한 주문까지 막힌다.

- 시험 — 단위: `g5-db-cart-lock`(번호순 · 하나라도 못 맡으면 놓기 · 연결을 기다리는 시간) · `smartsmt-shop-order` · 라우트 `smartsmt-orders`. e2e: `smt-checkout` ⑧(SMT · 처리하는 사이 · PCB) · ⑨(20건을 한꺼번에 옮기기) · ①(달라진 안내). 옛 PHP 파일로는 ① · ⑧ 이 실패하고, 고치기 전의 코드에서는 ⑨ 와 같은 일을 하는 재현이 8건에서 멈추는 것을 확인했다. 되돌리기가 실패하는 경우는 코어 함수를 흉내 내어 순서만 확인했다(e2e 로는 일으킬 수 없다). 멀쩡한 주문을 막지 않는지: SMT e2e 전체 163건 · PCB · 부품 여정 20건의 진짜 주문서, 그리고 임시 상품으로 일반 상품의 바로구매 · 선택옵션 + 추가옵션 · 견적과 섞인 장바구니까지 주문해 보았다(상설 시험으로는 남기지 않았다 — 팔고 있는 일반 상품이 없다). 겹치기 600회: 어긋남 0 · 오류 0.
- **운영** — API 재배포 + PHP 파일 하나(`extend/sp_order_guard.extend.php`). DB 변경 없음. 웹은 바뀌지 않는다. 12-25 02:16 배포(`d04756f83`). 서버에서 확인(주문은 만들지 않았다): #179 의 주문서를 띄운 뒤 다른 의뢰를 고르고 내면 새 안내가 뜨고 장바구니로 간다 · 고른 것이 그대로면 이 검사를 지나 코어의 금액 검사까지 간다(금액 칸을 일부러 틀리게 냈다). ⑨ 의 몰림은 서버에서 일으켜 보지 않았다.

## 30. 고친 금액에 맞는 단가 · 식 (2026-12-24 구현)

담당자가 견적 줄의 금액을 고치면 고객 견적서에는 **금액만** 바뀌고 단가와 식은 받은 값이 남았다. 고객 화면(#179)에 「메탈마스크 제작 · 120,000원 × 1 SET · 120,000원 · **127,000원**」, 「피더 작업비 · **피더 슬롯 수 미입력** · — · **35,000원**」으로 보였다. 합계는 맞다.

**실측(12-24 서버, 확정 견적 24건)** — 받은 금액이 있던 줄을 고친 것 77줄 / 15건(그중 0원으로 59줄, 메탈마스크 6건), 비어 온 금액을 채운 것 72줄 / 24건. 관리자 미리보기는 식을 「담당자 확정 금액」으로 바꿔 보였지만 단가는 옛 값이었다. 고치지 않은 메탈마스크 줄은 모두 단가 × 수량 = 금액이다(101줄).

### 30.1 규칙(`explainEditedLine`, 계약 `smartsmt-review.ts`)

| 고친 줄 | 단가 | 식 |
|---|---|---|
| 세트 · 1회로 세는 줄(`basis` PER_SET · FIXED — 메탈마스크 · 제조자료 검토 …)이고 새 금액이 수량으로 나누어떨어진다 | 금액 ÷ 수량 | 받은 식에서 단가만 바꾼다 — 「99,000원 × 2 SET」 「1LOT × 46,000원 × 1회」 |
| 추가 작업 · 검사 줄 | SmartSMT 의 금액과 같으면 그대로, 다르면 비움(지그는 그 금액) | 그 식 · 「담당자 확정 금액」 · 끄면 「선택 안 함」 |
| 그 밖(점 · 핀 · 릴 단가 줄, 나누어떨어지지 않는 금액, 0원, 비어 온 줄) | 비움(「—」) | 「담당자 확정 금액」 |

- PCBA 당 금액(`per_pcba_amount`)은 새 금액으로 다시 나누고, 크기별 내역(`breakdown`)은 합이 달라져 비운다.
- 고치지 않은 줄은 한 칸도 바뀌지 않는다. `staff_edits` 에는 전처럼 금액 칸만 싣는다 — 단가와 식은 따라 바뀐 값이다.
- **관리자 반영본과 고객 견적서가 같은 함수를 쓴다** — 담당자가 보는 카드 · 인쇄물과 고객이 보는 줄이 같다.
- 이미 확정한 견적은 바꾸지 않는다(저장본 고정, §28). 다시 확정하면 새 규칙으로 저장된다.

### 30.2 시험 · 운영

- 실측 — 확정 24건의 받은 견적서와 담당자가 넣은 금액으로 다시 만들어, 고친 149줄에 어긋난 단가가 없고 · 합계가 저장본과 같고 · 고치지 않은 줄이 그대로이고 · 반영본과 같은 것을 확인했다.
- 단위 `smartsmt-review`(서버 견적의 줄 모양으로). e2e `smt-mask` M03 · M04(고객 견적서의 단가 · 식, 관리자 카드).
- **운영** — API · 웹 재배포. DB 변경 없음.

## 31. 견적서 버전 "20" — 놓치기 쉬운 값을 알리기 · 바꾼 부품의 품명 (2026-12-25 구현)

SmartSMT 12-24 회신(견적서 버전 "20")을 서버에 온 견적 27건(#181 ~ #207)으로 대 보고, 우리 화면이 놓치거나 틀리게 보이던 여섯 가지를 고쳤다. 모두 **알리거나 바로 보이게 하는 것**이고 확정을 막지 않는다.

| 무엇 | 전에는 | 지금은 |
|---|---|---|
| 바꾼 부품의 품명 · 규격 | 확정 견적서에 새 품번 옆에 옛 품명 · 옛 제조사가 나갔다(#31 의 1줄) | 품명 · 규격도 새 부품의 것 |
| 급행 PCB 제작기간 | 견적서에 실려 와도(`header.pcb_lead_time`) 어디에도 보이지 않았다 | 「고객 요청」 · 「주요 내용」 · 「견적 확정」 · PCB 진행 건 · 검토서에 보이고, 표준 가격임을 알린다 |
| 다른 세트 수로 계산돼 온 부품(§29) | 진행 건을 새 세트 수로 다시 센 뒤에는 어긋났다는 말이 접힌 표에만 있었다 | SmartSMT 가 새 수량으로 다시 고른 부품과 몇 줄이 다른지 알리고, [다시 만들기]로 새 부품을 가져온다 |
| 검토서의 「부품 공급」 | 부품을 고객이 모두 보내도 「도급 (구매 대행)」(#185 · #198), 일부만 보내도 같은 말(#183 · #196) | 상세의 「조달 방식」과 같은 말 |
| 검토서의 부품 종수 | 「도급」에 싣지 않는 부품(NC)까지, 「금액 반영」에 고객이 보내는 부품까지 셌다(#207 도급 140종, #196 은 17종) | 당사 구매 · 고객 사급 · NC · 검색 제외를 따로 센다(#207 도급 125종, #196 은 7종) |
| 컷테이프 종수 | 비어 오는 칸(`cut_tape_types`)만 읽어 나오지 않았다 | `SMT-P04` 줄의 수량 — 「컷테이프 2종」 |

[다시 만들기]가 전보다 자주 쓰이게 되어, 만드는 몇 초 사이에 다른 담당자가 옛 진행 건에 한 일이 사라지지 않게 함께 고쳤다(§31.4).

### 31.1 바꾼 부품의 품명 · 규격

- SmartSMT 의 확정 견적서 창은 품명에 `name`, 규격에 `spec` 을 쓴다. 이 두 칸은 그 창에만 쓰여 `staff_edits` 에 경로를 적지 않는다(회신 12-24).
- **받는 글과 같은 모양으로 적는다** — 품명 = 품번, 규격 = 「제조사 / 설명」. SmartSMT 는 이 글을 우리 BOM 견적의 제조사 · 설명으로 만든다: 서버의 12개 견적에서 부품이 그대로인 1,253줄이 모두 이 모양이었다(12-25). 그래서 진행 건 줄의 `mpn` · `manufacturerName` · `description` 으로 같은 글이 된다(`pickSmtPartSelections`).
- 품번이나 제조사가 바뀐 줄에만 쓴다. **판매처만 바뀐 줄은 고객이 본 글 그대로다** — 같은 부품인데 판매처마다 설명이 달라 글만 바뀌는 것을 막는다. 고른 부품이 없는 줄(품번이 빔)도 받은 글을 둔다.
- 관리자의 「부품 줄」 · 예상 견적의 BOM 견적서도 같은 글을 보인다. 단, 진행 건이 부품 금액을 **확정하기 전에는 줄을 받은 값 그대로 둔다** — 새 품명 옆에 옛 부품의 단가가 서지 않게(`applySmartsmtDraft`).
- 이미 확정한 견적은 바뀌지 않는다(저장본 고정, §28). 다시 확정하면 새 글로 나간다.

### 31.2 급행 PCB 제작기간

- `header.pcb_lead_time` = `{ days, urgent }`. PCB 를 시켰고 제작 규격이 Standard 일 때만 온다(Advance · 층수나 규격을 바꾼 뒤에는 null). 읽는 곳은 계약의 `smartsmtPcbLeadTime` 하나다.
- **PCB 금액은 급행이어도 표준 가격으로 온다** — 급행 금액은 담당자가 정한다. 그래서 확정하기 전까지 「견적 확정」 패널과 표가 알린다. PCB 확정가를 넣은 뒤에도 「확정가가 급행 금액인지 확인해 주세요」로 남는다: 고객이 제작기간만 바꿔 다시 요청하면 PCB 사양이 같아 앞서 넣은 확정가가 그대로 이어지기 때문이다. 견적을 확정하면 사라진다.
- PCB 진행 건의 머리에는 제작기간이 늘 보인다(주문된 뒤에도 — 발주할 때 본다). 급행 가격을 정하라는 띠는 주문되기 전까지만.
- 「발주·EQ」 · 「선적·입고」 · 「생산·납품」 탭의 고객 요청 한 줄에는 급행일 때만 붙는다.

### 31.3 옛 수량 때 고른 부품

고객이 수량을 바꾼 직후에 요청한 견적은 부품이 바꾸기 전 세트 수로 온다(§29). 진행 건의 세트 수 · 금액은 견적에 맞춰 다시 세지만(§29.1), **어느 부품을 고르는가**는 수량에 따라 다르다.

**실측(12-25 서버)** — SmartSMT 는 견적을 보낸 뒤 원본 BOM 견적을 새 수량으로 다시 고른다. #207 은 0.8초, #175 는 1.5초 뒤였다. 우리는 받자마자 복제하므로 둘 중 어느 쪽이 먼저일지 때마다 다르다.

- #207 — 우리가 뒤였다. 진행 건 141줄이 다시 고른 원본과 모두 같고, 금액도 SmartSMT 가 251세트로 계산해 보낸 #187 과 같다(14,223,021원). **알릴 것이 없다.**
- #193 — 우리가 먼저였다. 251세트로 고른 부품이 101세트의 진행 건에 남았다(7,227,031원, SmartSMT 가 101세트로 고른 값은 9,576,733원).

판정은 `lib/smartsmt-old-parts.ts` 의 `loadSmtOldParts` 하나다(견적 상세 · BOM 진행 건 · 다시 만들기가 함께 쓴다). 사는 줄 가운데 **원본에서 옮겨 온 줄만** 본다 — 담당자가 진행 건에서 고르거나 더한 줄(`selectionSource` 가 `admin` · `partner` · `catalog`)은 일부러 다르게 고른 것이다.

| 옮겨 온 부품 | 화면 |
|---|---|
| 견적서에 적힌 부품과 하나라도 다르다 | 알리지 않는다 — 견적서에는 옛 수량 때 고른 부품이 적혀 오므로, 다르면 다시 고른 **뒤에** 복제한 것이다 |
| 견적서와 모두 같고, 원본이 진행 건을 만든 뒤로 그대로이거나 지금 고른 부품도 같다 | 알리지 않는다 |
| 견적서와 모두 같은데, 원본은 견적의 세트 수로 다른 부품을 골랐다 | 「SmartSMT 가 N세트로 다시 고른 부품과 M줄이 다릅니다」 + 배지 「다시 고른 부품과 M줄 다름」 + **[다시 만들기]** |
| 견적서와 모두 같은데, 원본의 세트 수가 견적과 다르다(아직 다시 고르지 않았거나 고객이 또 바꿨다) · 원본을 못 찾는다 | 「…옛 수량 때의 것일 수 있습니다」 + 배지 「부품 확인 필요」 — 다시 만들어도 나아지지 않아 단추는 없다 |

- **부품으로 가리는 까닭** — 원본의 고친 시각은 부품이 같아도 저장만 하면 바뀐다. 처음에는 시각과 줄 비교만 써서, 맞게 복제한 건에서 담당자가 한 줄을 바꾸고 고객이 원본을 저장하자 「1줄 다름」으로 잘못 알렸다(12-25 리뷰, 재현). 새 규칙을 서버의 12건에 대 보면 어긋나지 않은 견적 11건은 옮겨 온 줄이 견적서와 모두 같고, 다시 고른 뒤에 복제한 #207 만 125줄 가운데 5줄이 다르다.
- **다시 만들면 정말 달라질 줄만** 센다. 수량이 늘어 재고가 모자라면 진행 건도 원본도 구매 조건을 비운다 — 둘 다 비웠으면 같은 줄이고(#175 의 13줄), 원본이 견적서에 적힌 부품을 그대로 갖고 있으면 다시 복제해도 또 비운다.
- 배포할 때 서버에서 여기 해당하는 의뢰는 둘(#175 · #207)이고 둘 다 알릴 것이 없다(12-25 확인).
- 글은 무엇이 다른지만 말하고 까닭은 단정하지 않는다. 다시 만들 때는 「담당자가 바꾼 부품 N줄, 받은 협력사 견적과 확정가도 함께 지워집니다」라고 묻는다.
- 진행 건을 만든 시각(`createdAt`)은 **원본을 읽기 직전**의 시각으로 남긴다. 읽고 저장하는 사이에 원본이 바뀐 것도 놓치지 않는다.
- [다시 만들기]는 지금 견적에 맞는 진행 건에는 열리지 않는 단추였다(§29.9). 가져올 새 부품이 있을 때만 열고, 발주 · 장바구니 · 다른 담당자와 겹치는 검사는 그대로다.
- 부품 금액을 진행 건에서 확정하면 사라진다. 세트 수가 아직 어긋났거나 「새 견적과 다름」이면 그 말이 먼저다(§29).
- 수신 중에 원본이 바뀌기를 **기다리지 않는다** — SmartSMT 는 10초 안에 응답을 받아야 하고 다시 보내지 않는다(§4.4). 근본은 SmartSMT 가 계산하는 동안 요청을 막는 것이다.

### 31.4 다시 만드는 사이 옛 진행 건에 손대면

다시 만들기는 새 진행 건을 먼저 만들고(제조 파일 사본 · BOM 복제) 파트를 옮긴 뒤 옛것을 지운다(§29.6). 서버에서 1.6 ~ 2.7초가 걸린다. 옮기기 직전에 의뢰 · 견적 · 장바구니 · 발주는 다시 보았지만(§29.7 ~ §29.10) **옛 진행 건 자신은 보지 않았다** — 그 몇 초 사이에 다른 담당자가 65만원에 확정하면 그 담당자는 성공(200)을 보고, 바로 뒤에 그 진행 건이 지워졌다(12-25 리뷰, 로컬 DB 에서 재현). 협력사 견적요청도 같다.

확인하고 지우는 사이에도 틈은 있으므로, 직전에 한 번 더 보는 것이 아니라 **닫은 다음에 지운다**(`movePartTo`):

1. 만들기 전에 옛 진행 건의 모습을 적어 둔다 — 상태, 마지막으로 고친 시각, 협력사 견적요청의 수와 마지막으로 바뀐 시각. 견적요청은 보내거나 회신이 와도 진행 건의 고친 시각이 바뀌지 않아 따로 본다. **화면도 이 모습을 받아 두었다가**(`AdminSmtPart.stamp`) 누를 때 되돌려 보낸다: 화면을 연 뒤로 달라졌으면 만들지도 않는다 — 오래 열어 둔 화면이 그사이 보낸 견적요청을 모르고 지우지 않게.
2. 의뢰를 잠근 채(§29.10) 옛 진행 건의 행도 잠그고 견준다. 하나라도 다르면 409 `CHANGED` — 옛것은 그대로 두고 새로 만든 것을 지운다. 화면은 까닭을 말하고 새로 읽는다.
3. 같으면 파트를 옮기면서 옛것을 닫는다(부품 = 취소, PCB · 메탈마스크 = 지움). 이 순간을 기다리던 일은 닫힌 것을 보고 거절된다 — 확정은 `STALE_QUOTE`, PCB 확정가는 `NOT_ACTIVE`, 견적요청은 부품 `INVALID_QUOTE_STATUS` · PCB `NOT_ACTIVE` 이고 협력사에 메일이 가지 않는다(`diffSendRfqs` · `diffSendPcbRfqs` 가 그 행을 잠근 뒤에 상태를 다시 본다). 부품은 견적요청까지 닫아, 회신을 저장하던 협력사도 저장됐다는 답을 받지 않는다.
4. 저장이 끝난 다음에 지운다. 지우지 못하고 남아도 취소된 견적이라 정리 작업이 지운다.

- 옛 수량의 부품이라 다시 만든 것이면(§31.3) 새로 만든 것도 한 번 본다 — 만드는 사이 고객이 수량을 또 바꿨으면 새것도 맞지 않아 옮기지 않는다.
- 견적서를 받을 때 서버가 스스로 다시 만드는 길도 같다. 손대지 않은 진행 건인지는 1 을 적은 다음에 본다.
- 이미 받아 둔 협력사 견적이나 확정가가 있는 진행 건을 **알고** 다시 만드는 것은 막지 않는다 — 함께 지워진다고 묻는다. 멈춘 뒤에는 화면이 새로 읽히므로 다시 누르면 된다.

### 31.5 검토서의 「부품 공급」과 종수

견적서의 `parts_supply` 는 주문 단위 값이라 고객이 줄마다 사급으로 바꿔도 「TURNKEY」 그대로다. 검토서도 상세와 **같은 판정**(서버의 `smtSupplyModes` — 공정 · 줄 수 · PARTS 블록의 사유)을 받아 쓴다. 버전 "20" 에 생긴 `parts_supply_lines` 는 쓰지 않는다 — 옛 견적서에는 없고, 판정이 둘이 되면 두 화면이 갈릴 수 있다. 「자재 조달」 · 「전자부품」 칸도 고객이 모두 보내면 「안 시킴」이 아니라 「사급」이다.

**종수**는 부품 줄을 넷으로 갈라 센다(`splitSmtPartLines` — 「부품 구매」 상세의 내역도 같은 함수를 쓴다). 넷의 합이 부품 줄 전부다:

| | 무엇 | #183 | #196 | #207 |
|---|---|---|---|---|
| 당사 구매(「도급」) | 우리가 사서 싣는 줄 — 금액 반영 · 미반영 | 14 (12 · 2) | 7 (5 · 2) | 125 (91 · 34) |
| 고객 사급 | 고객이 보내 싣는 줄 | 2 | 2 | — |
| NC | 싣지 않는 줄 | 2 | 10 | 15 |
| 검색 제외 | SmartSMT 가 구매에서 뺀 줄(`match EXCLUDED`) — PCB 행, 또는 값에 NC 라고 적혔지만 미실장으로는 오지 않은 줄(#196 의 C16 · C17 — 실장하는지 확인하라고 적는다) | — | 1 | 1 |
| 부품 줄 | | 18 | 20 | 141 |

- 전에는 「도급」이 싣는 줄 + NC 였고(NC 줄에도 조달 값이 「도급」으로 적혀 온다), 「금액 반영」에 금액이 0원으로 오는 고객 사급 줄이 섞였다. 부품을 시킨 버전 "20" 견적 23건이 모두 그랬다.
- SmartSMT 의 검토서는 도급에 NC 를 넣어 센다(140 = 125 + 15). 우리 것과 다른 까닭을 문서 끝의 「다르게 센 것」에 적는다.
- 「부품 구매」 상세 창도 같다 — 「도급 부품」은 사서 싣는 줄만 세고, 머리 숫자의 내역에 사급을 따로 적는다.
- 「주요 내용」 줄의 종수(`turnkey_line_count` — NC 까지 센 수)는 smteyes 화면과 같은 수라 그대로 둔다. 무엇이 들었는지는 상세 창이 말한다.

### 31.6 시험 · 운영

- 실측 — 서버의 버전 "20" 견적 9건과 확정 견적 5건을 새 코드로 다시 읽어, 위 표의 값이 모두 맞고 바뀐 줄이 의도한 줄뿐인 것을 확인했다(#31 1줄, 판매처만 바뀐 50 · 68줄은 그대로).
- 단위 `smartsmt-review` · `smartsmt-part-selections` · `smartsmt-part-lines` · `smartsmt-part-gate` · `smartsmt-old-parts`(새로) · `smartsmt-parts` · `bom-rfq-send`(새로). e2e `smt-quote-notices`(새로) · `smt-sync` ④ · `admin-smt` 의 검토서.
- §31.4 는 e2e `smt-recreate-overlap`(새로)이 진짜 DB 의 잠금으로 그 순간에 세워 놓고 본다 — 만드는 사이의 견적요청 · 확정 · PCB 확정가, 닫은 뒤의 확정 · 견적요청 · 협력사 회신 · 확정가, 오래 열어 둔 화면. 고치기 전의 코드로 돌리면 모두 실패한다. 진짜 단추로는 `smt-quote-notices` ④ 가 본다. 다른 시험과 나란히 돌리지 않는다.
- 견적요청 보내기를 고쳤으므로 일반 PCB · BOM 여정도 함께 본다 — PCB 4 · 16 · 20 · 27 · 40 · 41호, BOM 견적요청 다섯 묶음(취소 · 재배정 · 마스터딜러 · 외화 · 상세).
- **운영** — API · 웹 재배포. DB 변경 없음. 12-25 12:43 배포(`bc9718fd7`). 서버 화면에서 확인(읽기만 했다): #183 · #185 · #196 의 급행 제작기간 · 조달 방식 · 컷테이프 2종 · 종수가 위 표와 같고, #207 · #175 에는 옛 부품 알림이 없으며, #185 의 PCB 진행 건 머리에 급행 제작기간이 보인다.
- **따로 찾은 것(고치지 않음)** — 주문 완료 처리(`g5-db.ts` 의 `setOrderForceStatus`)는 판매 수량(`it_sum_qty`)을 다시 세며 그 상품의 카트 줄을 모두 잠근다. SMT 의뢰는 상품 하나(`sp-smt-assy`)를 같이 써서, 같은 순간에 다른 의뢰가 담기거나 확정이 바뀌면 교착으로 500 이 날 수 있다(시험 두 묶음을 나란히 돌리다 두 번). 다시 누르면 된다. SMT e2e 는 그래서 차례로 돌린다.

## 32. 「Any Vendor」로 바뀐 줄의 담당자 확인 (2026-12-26 구현, 12-27 12:37 배포 · 같은 날 18:36 보완 배포)

- 고객이 smteyes 에서 「Any Vendor」를 켜면 부품 줄이 한꺼번에 바뀌고, 우리 BOM 에는 고객이 직접 고른 것(`customer` / `manual`)으로 저장된다. 그래서 확인되지 않은 대체품까지 담당자 확인에서 빠졌다(견적 #206 — 119줄 모두).
- 부품 진행 건을 만들 때 견적서 줄의 `any_vendor_agreed` 를 그 줄의 `sourceRow.anyVendorAgreed` 로 남긴다. 표시가 있는 줄은 대체품이거나 조건을 다 확인하지 못했거나 지정한 회사와 다르거나, 품번이 같아도 BOM 의 표기와 어긋나 엔진이 스스로 고르지 못했으면 확인 대상이고(「Any Vendor 일괄 변경 확인」), 확인하기 전에는 BOM 을 확정하지 못한다. 119줄 가운데 32줄이 여기에 든다.
- 고객이 고른 부품 · 금액은 그대로다. 동의가 바뀐 새 견적이 오면 이미 만든 진행 건의 표시도 맞춘다(§34, 12-30 — 그 전에는 다시 만들어야 생겼다).
- **옛 디지키 대체품 단가는 옮기지 않는다** — 2026-12-27 12:37 전에 찾은 디지키 대체품의 단가는 달러 한 개 값이 원화로 적힌 것이다(#2244 의 LF1 · LF3 는 202개가 143원, 실제로는 13만원대). 진행 건을 만들 때 세트 수와 상관없이 가격을 비우고(`smtOldSubstitutePrice`), 그 줄의 후보를 다시 판정해 담당자가 그 단가를 다시 고르지 못하게 한다. 줄은 가격 없음으로 담당자 확인에 남고, 진행 건의 메모에 몇 줄인지 적힌다. 새로 찾은 견적에는 이런 단가가 없다.
- 자동 선정 규칙도 함께 바뀐다: [BOM_AUTO_SELECTION_REVIEW.md](BOM_AUTO_SELECTION_REVIEW.md). e2e `smt-bom-review`. DB 변경 없음.
- **SmartSMT 에 물을 것** — 고객이 「Any Vendor」에 동의할 때 판매처만인지, 제조사 · 품번까지인지. #203 → #206 에서 119줄 중 75줄은 품번이, 12줄은 제조사가 바뀌었다. 12-29 의 새 의뢰(`312154f74728`)에서는 121줄 중 74줄의 품번이 바뀌었고, 38줄은 우리가 `autoEligible: false` 로 준 후보다 — U7 · U18 은 절연 RS-485 칩이 8채널 버퍼가 됐다(우리 엔진의 7번째 후보). 이 표시의 뜻을 SmartSMT 에 알린 적이 없어 [BOM_SERVICE_API.md](BOM_SERVICE_API.md) 에 적고 답장에도 넣었다. 어디까지 고를지는 SmartSMT 가 정한다. **12-30 회신으로 정해졌다** — 판매처와, `autoEligible: true` 인 대체품까지. 새 의뢰(#260 → #261)로 재니 동의한 100줄 중 바뀐 59줄이 모두 그랬고, U7 · U18 은 그대로였다.

## 33. 확정 견적 지키기 · 가져오기 보호 · 견적서 버전 "21" (2026-12-28 ~ 29 구현)

SmartSMT 12-27 회신(우리 문서 판 1 의 10항목을 모두 반영했다고 함, 견적서 버전 "21")을 12-28 에 smteyes 화면에서 재어 보다가 찾은 우리 쪽 다섯 가지를 고쳤다. 앞의 셋은 **담당자가 확정한 견적이 말없이 바뀌는 것**이다.

| 무엇 | 전에는 | 지금은 |
|---|---|---|
| 확정한 의뢰에 온 새 견적 | 언제나 받아 확정이 풀렸다. SmartSMT 가 확정 여부를 읽지 못하고 보내거나, 읽은 직후에 담당자가 확정해도 그랬다 | **고객이 본 확정**이 지금 확정일 때만 받는다. 아니면 409 `CONFIRM_CHANGED` |
| 수량을 바꾼 직후의 [가져오기] | 바꾸기 전 세트 수의 부품 금액이 지금 견적이 됐다(#245 — 253세트에 606세트 부품 10,796,012원) | 받지 않고, 잠시 뒤 다시 가져오라고 한다 |
| 확정한 의뢰의 [다시 가져오기] | 묻지 않고 바꿔 확정이 풀렸다. 고객이 고치기만 하고 요청하지 않은 내용이 지금 견적이 됐다(`8b49776598ec`) | 무엇이 풀리는지(금액 · 확정 시각) 보이며 먼저 묻는다 — 「확정 풀고 가져오기」를 누르면 **그 확정만** 푼다 |
| 비어 온 공정 목록(`processes: []`) | 「시킨 것이 없다」로 읽었다(12-28 까지 온 적은 없다) | 네 공정 모두 — SmartSMT 의 뜻이 그렇다 |
| 부품 견적을 받은 방식(샘플 · 양산) | 어디에도 보이지 않았다 | 「부품 구매」 상세에 적고, 생산 유형과 다르면 「주요 내용」에서부터 알린다 |

### 33.1 지금 확정을 보고 보낸 견적만 받는다

- SmartSMT 는 견적을 보내기 직전에 그 의뢰를 읽어(`GET /api/smartsmt/orders/:id`) 고객이 본 확정과 다르면 보내지 않는다. 새는 자리가 둘 남는다 — 읽지 못하거나 「없는 의뢰」라는 답을 받으면 그대로 보내고(회신 8번), 읽은 뒤에 담당자가 확정하면 모르고 보낸다.
- 그래서 우리도 견준다. 확정한 의뢰(주문 전)에 견적이 오면 **고객이 본 확정**이 지금 확정과 같을 때만 받는다. 파일을 올리기 전에 한 번, 의뢰를 잠근 뒤에 한 번 더 본다(`saveSmartsmtQuote` 의 `knownConfirm`). 고객이 본 확정은 다음 가운데 먼저 있는 것이다(`routes/smartsmt-inbound.ts` · `lib/smartsmt-confirm.ts`).
  1. 견적에 함께 온 값 파트 **`confirmed`** — `{"quote_id", "confirmed_at"}`(의뢰를 읽을 때 준 그대로), 확정을 보지 않은 창이면 `null`. smteyes 화면이 SmartSMT 서버에 이미 싣는 값이라, 우리에게도 실어 달라고 답장(문서 판 2, 1장 2번)에서 부탁했다. **12-30 부터 온다**(그 날 15:46 에 나온 smteyes 새 판으로 확인). 견적번호와 시각이 **둘 다** 지금 확정과 같아야 한다(주문 요청 주소와 같다, 12-29) — 견적번호가 빠졌으면 시각만 본다. 읽을 수 없는 값은 오지 않은 것으로 보고, 받은 견적이면 수신 기록에 「읽지 않은 파트: confirmed」를 남긴다.
  2. 없으면 견적이 온 때까지 **30초 안에** 마지막으로 읽어 간 확정. 물음에 답할 때마다 알려 준 확정 시각을 적어 둔다.
- ⚠ **2 로는 가리지 못하는 순서가 하나 있다**(12-29 재현) — SmartSMT 서버가 확정 여부를 읽지 못했는데, 바로 그 30초 안에 다른 창이 같은 의뢰를 열어 새 확정을 읽어 갔으면 옛 확정을 본 창의 견적도 받는다. SmartSMT 가 읽은 때는 스스로 막는다(12-28 실측 3회). 같은 순서라도 `confirmed` 가 함께 오면 거절한다 — **12-30 에 이 순서를 그대로 겹쳐 보아 409 로 막히는 것을 확인했다**(수신 기록 276). 따로 「확인 대기」 상태는 만들지 않기로 했다.
- 30초인 까닭(12-28 서버) — 받은 견적 10건 모두 저장 0.1 ~ 2.2초 앞에 그 의뢰를 읽어 갔고, 보내는 쪽은 10초까지만 기다린다. 그 조회 말고 다른 조회가 섞여 있던 것은 2분 안이면 10건 중 7건, 30초 안이면 2건이다. 확정한 의뢰를 고객이 고쳐 다시 요청한 둘(#241 · #242)은 지금 확정을 읽어 갔다. 우리 응답은 가운데 18ms, 가장 길어 51ms.
- **전과 같은 것** — 확정 전 · 임시 저장 중인 의뢰, 처음 온 의뢰는 묻지 않고 받는다. 이미 받은 견적번호는 200 `duplicate`, 주문된 의뢰는 409 `ORDER_LOCKED` 가 먼저다. 되받기(§13.11)는 묻지 않는다.
- **거절됐을 때** — SmartSMT 화면은 이 사유를 「확정 견적 바뀜」으로 보이고 [확정 견적 보기]로 다시 읽게 한다. 우리 쪽은 「연동 상태」의 수신 기록에 남는다: 「…보내기 직전에 의뢰를 다시 읽고 보내 주십시오」는 본 확정도 30초 안에 읽어 간 기록도 없는 것, 「확정 견적이 바뀌었습니다…」는 본 확정이 지금 확정과 다른 것이다. 담당자가 새 견적을 받아야 하면 확정을 푼다([되돌리기] · [임시 저장]).
- `confirmed` 가 늘 오면 2 는 필요 없다. 며칠 지켜본 뒤 2 를 없애고, 확정한 의뢰인데 `confirmed` 가 없는 견적을 거절하는 것이 남은 일이다. 그 전에 SmartSMT 가 `confirmed` 를 빼고 이 읽기까지 없애면 재요청이 모두 막힌다 — 수신 기록에 「다시 읽고 보내 주십시오」가 잇달아 쌓이면 이것부터 볼 것.
- 기록은 메모리에만 있다. sp-node 를 재시작한 순간에 걸친 재요청은 한 번 거절되고, 다시 누르면 된다. **sp-node 를 여러 프로세스로 띄우게 되면** 읽어 간 곳과 받는 곳이 갈리므로 DB 로 옮겨야 한다.
- 되받기 도구도 같은 주소를 읽으므로 머리글 `x-samplepcb-replay` 로 가른다 — 견적을 보내려고 읽은 것이 아니다.

### 33.2 다시 계산하는 중이면 가져오지 않는다

- SmartSMT 의 가져오기 주소가 주는 것은 고객이 마지막으로 **요청한** 견적서가 아니라 **지금 있는 내용**이다. 수량을 바꾼 직후에는 부품 금액이 바꾸기 전 세트 수의 것이다(회신 1번 — 가져오기는 막지 않는다).
- PARTS 블록에 두 세트 수(`detail.qty_mismatch`)나 `QTY_MISMATCH` 가 있으면 409 `SMARTSMT_RECALCULATING` 으로 답하고 저장하지 않는다. 판정은 §29 와 같은 `smartsmtPartsQtyMismatch` 하나다 — 단위 · 환율 사유가 함께 있으면 `reason` 에는 그 사유가 오므로 칸으로 본다.
- **전송은 막지 않는다** — SmartSMT 가 스스로 막고(409 `RECALCULATING` · `PARTS_QTY_MISMATCH`), 그래도 오면 받아서 알리고 확정을 막는다(§29). 재시도가 없는 전송을 거절하면 견적을 잃는다.
- 두 표시가 모두 없는데 세트 수만 다른 견적은 따로 견주지 않는다. 12-28 서버의 부품을 사는 견적 186건에 그런 것이 없었다(표시 있음 9 · 세트 수 같음 173 · 빈 칸 4).

### 33.3 확정한 의뢰의 가져오기는 먼저 묻는다

- 담당자가 확정한 의뢰면 409 `QUOTE_CONFIRMED` 와 함께 **풀리는 확정**(견적번호 · 확정 시각 · 합계)을 준다. 화면(견적 상세의 [다시 가져오기], 목록의 [견적서 가져오기])이 그 금액과 시각을 보이며 묻고, 풀겠다고 하면 그 시각을 `replaceConfirmedAt` 으로 다시 부른다. 그만두면 아무것도 바뀌지 않는다.
- **묻는 사이 다시 확정했으면 다시 묻는다.** 지금 확정의 시각이 `replaceConfirmedAt` 과 다르면 저장하지 않고(33.1 과 같은 검사라 의뢰를 잠근 뒤에도 본다), 화면이 「그사이 다시 확정했습니다」와 새 금액을 보인다. 처음 만든 것은 한 번 풀겠다고 하면 그 뒤에 확정한 것까지 풀었다(12-29 리뷰에서 재현 — 배포하기 전이다).
- 가져온 내용이 지금 견적과 같으면 묻지 않는다 — 바뀌는 것이 없다. 물을 때의 내용을 붙들어 두지는 않는다: 풀겠다고 한 뒤에 가져오는 것도 그때 SmartSMT 에 있는 내용이다.

### 33.4 비어 온 공정 목록

- `header.processes` 는 null 이든 빈 목록이든 네 공정 모두다(회신 2번). 견적서에서는 계약의 `smartsmtProcessesOf` 로만 읽는다 — 저장할 때 빈 목록은 null 이 되고, 고객 요청 · 메탈마스크 · 검토서도 이 함수를 쓴다.
- `sp_smt_quote.processes` 를 읽어 고객이 보내는 품목을 뺀 목록(`orderedSmtProcesses`, §25)은 다르다. 거기서 빈 목록은 「우리가 맡을 것이 없다」다.

### 33.5 부품 견적을 받은 방식 (버전 "21")

- `header.parts_procurement_mode` = `sample` · `mass` · null(아직 못 받음). 12-27 까지는 샘플 의뢰도 모두 양산 방식으로 견적했다. 생산 유형(`quantities.order_type`)과 다를 수 있다 — 고객이 부품 줄을 고친 뒤 생산 유형을 바꾸면 고친 값을 지키려고 처음 방식 그대로 둔다(#239). 이 칸은 고쳐 보내도 반영되지 않는다.
- 양산 방식은 릴을 먼저 고르고(한도 안에서, [BOM_AUTO_SELECTION_REVIEW.md](BOM_AUTO_SELECTION_REVIEW.md) ⑦) 샘플 방식은 포장을 보지 않는다. 같은 의뢰의 금액 차는 0.37%(101세트) · 0.48%(505세트)라 **확정을 막지 않고 알리기만 한다**.
- 우리 부품 진행 건은 원본 견적의 방식을 그대로 이어받는다. 로컬에서 BOM 견적을 다시 만들 때(§13.18)도 이 값을 먼저 본다.

### 33.6 시험 · 운영

- 단위 `smartsmt-confirm`(새로) · `smartsmt-inbound` · `smartsmt-orders` · `smartsmt-pull` · `smartsmt-replay` · `smartsmt` · `smartsmt-part-lines` · `smartsmt-bom-build` · `admin-smt`. 고친 줄을 하나씩 되돌리면 36곳 모두 시험이 잡는다.
- e2e `smt-confirm-guard`(새로) — 읽지 않고 보낸 것 · 읽은 뒤에 다시 확정한 것 · 되받기 도구만 읽은 것 · 다른 창이 읽어 갔어도 함께 온 `confirmed` 가 옛것인 것은 받지 않는다. 지금 확정을 읽고 보낸 것, 읽지 못했어도 지금 확정을 본 것은 받는다. [다시 가져오기]가 묻고, 그사이 다시 확정하면 다시 묻는 창도 본다. `smt-quote-notices` ⑥ ⑦ 이 33.4 · 33.5 를 본다. 시험이 견적을 보낼 때는 SmartSMT 처럼 먼저 읽는다(`askSmtOrder`) — 확정한 의뢰에 다시 보내는 스펙을 새로 쓸 때도 그렇게 할 것.
- **운영** — API · 웹 재배포. DB 변경 없음. **12-29 19:10 배포**(20ba402ad). 배포 뒤 `1a5483479a7c` 로 SmartSMT 가 읽은 직후에 다시 확정되게 겹쳐 보았다 — 우리 409 가 smteyes 에 「전송에 실패하였습니다(확정 견적 바뀜)」로 보이고 확정은 그대로다(수신 기록 270). 이때는 [확인]만 있고, 한 번 더 요청하면 SmartSMT 가 스스로 막으며 [확정 견적 보기]를 보인다.

## 34. 새 견적에서 부품만 바뀌었을 때 · STENCIL · FPCB 로 온 의뢰 (2026-12-30 ~ 31 구현)

12-30 의 실서버 실측 리뷰(견적 #266 ~ #279)에서 찾은 우리 쪽 결함을 고쳤다. 가장 급한 것은 첫 줄이다 — **고객이 고른 부품이 말없이 옛 부품으로 되돌아갔다.**

| 무엇 | 전에는 | 지금은 |
|---|---|---|
| 품번은 같고 제조사 · 판매처만 바뀐 새 견적 | 「같은 내용」으로 보고 부품 진행 건을 그대로 이었다. 확정하면 고객이 고른 VCC · 유니키(800원)가 TI · 마우저(2,874원)로 되돌아갔다(U15, #284 → #285) | 다르다고 본다. 손대지 않은 진행 건은 새 부품으로 다시 만들고, 손댄 진행 건은 담당자가 고르기 전에는 확정하지 못한다 |
| 「Any Vendor」 동의만 바뀐 새 견적 | 진행 건의 표시가 옛 견적의 것이었다(#271 · #272 — 91 · 92줄 / 97줄) | 묻지 않고 표시만 맞춘다 |
| 제작 규격 STENCIL | PCB 를 만드는 의뢰로 보고 일반 PCB 진행 건을 만들었다 | PCB 진행 건을 자동으로 만들지 않고 까닭을 알린다 |
| 제작 규격 FPCB | 일반 PCB(Standard · FR-4 · TG130-140)로 만들었다 | FPCB · POLYAMIDE 로 만들고, 두께가 일반 PCB 의 것이면 알린다 |

**12-31 — 구현을 다시 리뷰받아 다섯 가지를 더 고쳤다**(모두 실측으로 확인한 뒤).

| 무엇 | 고치기 전 | 지금은 |
|---|---|---|
| 진행 건을 만들 때 옮기는 부품 | 원본 BOM 의 **지금** 부품. 고객이 견적을 요청한 뒤 원본에서 바꾸고 다시 요청하지 않은 것까지 들어왔다(`593859892ca3` — 받고 14분 뒤 C7 이 디지키 → 유니키) | 받은 견적서의 부품(34.2) |
| 필요한 수량 | 줄의 주문 수량이 같으면 같은 줄로 보았다 — 필요한 수량이 24 → 30 으로 늘어도 최소 수량 50 이면 몰랐다 | 필요한 수량을 정하는 것을 늘 견준다(34.1) |
| STENCIL 의 금액 | 메탈마스크 공급가를 등록하면 받은 PCB 금액과 두 번 들어간 채 확정됐다(#279 — 783,509 → 888,053원) | 확정을 막는다(34.3) |
| 진행 건 없는 PCB | 입고를 적을 데가 없어 끝까지 「진행 건 없음」으로 남고, 생산을 사유로 넘겨야 했다 | 메탈마스크처럼 입고 확인 · 받지 않음을 적는다(34.4) |
| 늦게 끝난 옛 견적의 일 | 새 견적에 맞춘 연결과 「Any Vendor」 표시를 옛 견적의 것으로 덮었다 | 의뢰를 잠근 뒤 아직 그 견적이 지금 견적일 때만 고친다(34.5) |

### 34.1 부품 진행 건이 새 견적과 다른가 (`lib/smartsmt-part-changes.ts`)

- 진행 건을 만든 견적과 새 견적의 부품 줄을 차례대로 견준다.
  - **줄 자체** — 자리 · 필요한 수량 · 고객 제공 · 실장. 하나라도 다르면 [다시 만들기]뿐이다(전과 같다).
  - **고른 부품** — 품명 · 품번 · 제조사 · 판매처 · 판매처 번호. 이것만 다르면 담당자가 고른다(34.2). 한쪽 견적서에만 있는 칸은 견주지 않는다.
  - 단가 · 금액 · 재고는 보지 않는다.
- ⚠ **줄의 수량(`qty`)은 주문 수량이다** — 고른 부품의 최소 수량 · 배수로 올린 값이라 필요한 수량을 말해 주지 않는다. 부품이 바뀌면 필요한 수량이 같아도 달라지고(#266 → #268 의 32줄: 50 → 48 · 6 → 10), 필요한 수량이 늘어도 최소 수량 안이면 그대로다. 그래서 **필요한 수량을 정하는 것 — 세트 수 · 고객이 고친 한 세트 수량(`parts_qty_overrides`) · 미실장 자리 수 — 을 늘 견주고**, 주문 수량은 부품이 그대로인 줄에서만 견준다.
  - 고친 수량의 키는 원본 BOM 의 행 번호다. 원본이 바뀌면 같은 줄도 번호가 다르고, 원래 수량으로 되돌려 적기도 한다 — 다르게 적혀 왔을 때만 원본의 행을 읽어 줄마다 한 세트에 몇 개가 필요한지로 견준다. 원본을 읽을 수 없으면 다른 것으로 본다.
  - 서버의 잇달아 온 견적으로 전 · 후 규칙을 견주면 판정이 달라지는 것은 세트 수가 실제로 바뀐 5쌍뿐이다.
- 진행 건이 **이미 새 견적의 부품을 갖고 있는 줄은 뺀다** — 고객과 통화하고 담당자가 먼저 바꿨거나, 고객이 바꾼 뒤에 만든 진행 건이다. 남는 줄이 없으면 같은 것이다.
- 잘못 알릴 염려 — 서버의 잇달아 온 견적 121쌍 가운데 전에 「같은 내용」이던 51쌍에서 제조사 · 판매처 · 번호 · 동의가 다른 것은 리뷰어가 일부러 바꾼 4쌍뿐이었다. 다시 만들면 고객의 부품이 온다: 원본 BOM 견적(#2414 · #2405)은 견적서와 141줄이 모두 같다.
- 「손대지 않은 진행 건」의 뜻을 좁혔다. 담당자는 [검토 시작] 전에도 부품을 바꾸거나 줄을 확인할 수 있다 — 그 기록(`sp_bom_quote_selection_event` · `sp_bom_quote_item_review`, 복제할 때 옮기지 않는다)이 하나라도 있으면 손댄 것이라 말없이 지우지 않는다.

### 34.2 다시 만들기 · 지금 부품 유지

- 「주요 내용」의 부품에 바뀐 줄이 「진행 건의 지금 부품 → 새 견적의 부품」으로 보이고, 단추가 둘이다. 고르기 전에는 확정을 409 `SMT_CASE_STALE` 로 막는다. 스마트 BOM 진행 건에도 같은 안내가 뜬다(`AdminSmtParent.newQuote`).
  - **[다시 만들기]** — **받은 견적서의 부품으로** 새 진행 건을 만든다. 받은 협력사 견적과 확정가는 지워진다(§29.6 과 같다).
  - **[지금 부품 유지]** — 진행 건을 협력사 견적 · 확정가째 그대로 두고 새 견적에 잇는다(`POST /api/admin/smt/orders/:id/parts/keep`, `keepSmtParts`). 확정하면 그 줄은 **담당자가 바꾼 부품**(`staff_edits`)으로 고객에게 보인다. 줄 자체가 달라졌으면 안 된다(`LINES_CHANGED`).
- 유지한 뒤 같은 부품으로 다시 온 견적은 또 묻지 않는다. 고객이 다른 줄을 바꾸면 그 줄만 묻는다.
- 누른 사람이 본 진행 건 · 견적 · 모습(`seen`)이 지금 것이 아니면 멈춘다 — [다시 만들기]와 같은 규칙이고(§31.4), 의뢰와 진행 건을 잠근 뒤에도 한 번 더 본다.
- 「Any Vendor」 표시가 바뀐 줄은 담당자 확인의 지문이 달라진다 — 새로 동의한 줄이 확인 대상이면 「재확인 필요」가 된다. 진행 건의 고친 시각도 올라 그 전에 연 화면의 확인은 받지 않는다(§35.2). 부품과 금액은 그대로라 이미 확정한 진행 건은 풀지 않는다 — 확정한 채로 확인할 수 있고, 확인하기 전에는 그 부품을 발주하지 못한다(§35.2).

**진행 건의 부품은 견적서의 것이다**(처음 만들 때도 같다 — `alignToQuote` · `selectQuotedParts`). 원본 BOM(서비스 계정의 초안)은 고객이 견적을 요청한 뒤에도 바꿀 수 있고, 다시 요청하지 않은 변경은 우리가 받은 것이 아니다.

- 원본의 지금 부품이 견적서와 다른 줄은 그 줄의 **후보에서** 견적서의 부품(품번 · 제조사 · 판매처 · 판매처 번호)을 찾아 되돌린다. 지금 재고가 모자라도 되돌린다 — 화면이 알린다. 구매 조건 없이 온 줄은 고르지 않은 줄로 되돌린다.
- 고객이 직접 고른 부품은 기록(`sp_bom_quote_selection_event`)이 남는다. 기록이 없으면 그때의 자동 선정으로 남긴다 — 고객이 고른 것으로 바뀌면 담당자 확인이 빠진다. 엔진의 지금 추천과 다른 자동 선정(견적 뒤에 시세나 수량이 바뀌었다)은 담당자가 확인하게 둔다.
- **후보에서 찾지 못한 줄은 원본의 부품으로 두되, 담당자가 그 줄을 확인해야 BOM 을 확정할 수 있다**(12-31 배포 뒤 보완). 고객이 본 견적과 다른 부품이라, 전에는 관리자 메모에만 적혀 모르고 지나갈 수 있었다.
  - 줄에 견적서의 부품을 남기고(`sourceRow.quotedPart`), 그 줄은 「견적서의 부품을 찾지 못함」으로 확인 대상이 된다(`@sp/utils` `bomQuoteMissingQuotedPart`). BOM 진행 건이 견적서의 부품과 지금 부품을 나란히 보인다.
  - **[표시된 N건 확인 완료]에는 들어가지 않는다** — 한 줄씩 [확인 완료]한다. 서버도 그 줄이 든 여러 줄 요청은 409 `INDIVIDUAL_REVIEW_REQUIRED` 로 받지 않는다 — 함께 온 것이 확인할 것 없는 줄이어도 그렇다(**요청한** 줄 수로 본다. 기록할 줄 수로 보면 정상 줄 · 사지 않는 줄과 섞은 요청이 지나간다). 이전 화면(`/admin/legacy/smartbom/cases/:id`)도 똑같이 빼고 같은 안내를 보인다 — 그 줄 하나만 남은 채 일괄 확인을 누르면 한 줄짜리 요청이라 서버가 가릴 수 없다. 담당자가 부품을 다시 고르거나 협력사 회신을 고르면 끝난다. 사유 칸은 두지 않았다 — 확인한 사람과 시각이 남는다.
  - 새 견적이 와도 견적서의 부품이 그대로면 표시가 남고, 견적서의 부품이 바뀌었으면 뗀다(진행 건의 것과 같아졌거나, 담당자가 바뀐 줄을 보고 [지금 부품 유지]로 정했다).
  - 견적서의 주문 수량은 쓰지 않는다. **사라진 부품을** 최소 수량으로 올린 값이라(최소 5,000개짜리면 5,000), 다른 부품은 필요한 수에서 다시 센다.
  - 얼마나 생기나 — 견적 224건 가운데 받은 뒤 원본의 후보가 다시 만들어진 것이 49건이고, 그중 세트 수가 맞는 40건(원본 13개)의 산 줄 2,987에서 견적서의 부품이 사라진 것은 0이었다.
- **담당자가 SMT 상세의 「부품 품목 확인」(§12.18)에서 원본의 부품을 바꾼 줄은 되돌리지 않는다** — 담당자가 정한 것이다. 12-31 배포판은 이것도 견적서의 부품으로 되돌렸다(서버에 그런 줄은 없었다).
- 되돌린 줄과 찾지 못한 줄은 진행 건의 관리자 메모에도 적는다.
- 바뀐 부품의 앞뒤를 보일 때 **판매처의 상품번호만 다르면 번호까지** 적는다(`smtPickChangeTexts`) — 포장 단위만 바뀐 줄(C6, DigiKey …DKR-ND → …TR-ND)은 번호를 빼면 앞뒤가 같은 글이다.
- **부품 줄이 다른 세트 수로 계산돼 온 견적(`QTY_MISMATCH`, §29)만 예외다** — SmartSMT 가 새 수량으로 다시 고른 원본이 맞다.
- 견주지 않는 것 — 사지 않는 줄(고객 제공 · 미실장 · 빼 둔 줄), 품번 · 판매처 칸이 없던 견적서(판 14 이하), 원본도 견적서도 구매 조건이 없는 줄(품번 칸의 글은 보지 않는다 — 견적마다 십여 줄이 빈 품번으로 온다).
- 서버의 원본 셋(#2399 · #2405 · #2414, 302줄)에서 줄마다 다른 부품으로 바꿔 놓고 되돌리면, 견적 뒤에 정말 바뀐 두 줄만 견적서의 부품이 되고 나머지는 원래 행과 부품 · 금액 · 선정 출처 · 확인 여부가 같다.

### 34.3 제작 규격 STENCIL

- SmartSMT 는 메탈마스크 값을 **PCB 금액에 넣고** 메탈마스크 줄(STN-01)은 0원으로 보낸다(#279 — PCB 80,000원 · 1매, 식 「PCB(메탈마스크) 블록이 이미 셈」). 공정 목록에는 PCB 가 그대로 있어, PCB 를 따로 만드는 의뢰인지는 견적서로 알 수 없다. SmartSMT 에 묻는 중이다(문서 판 3).
- PCB 진행 건을 자동으로 만들지 않는다(`AdminSmtPart.holdReason` = `STENCIL_BOARD`). 까닭이 「주요 내용」의 PCB 에 보이고, PCB 제작이 맞으면 담당자가 [진행 건 만들기]를 누른다. 메탈마스크 진행 건은 전처럼 만든다.
- **메탈마스크 값이 두 번 들어간 채로는 확정하지 못한다**(409 `STENCIL_TWICE`, 화면도 같은 판정 — 계약 `smartsmtStencilTwice`). 메탈마스크 진행 건에 공급가를 등록하거나 STN-01 에 금액을 넣으면 그 값이 더해지는데 PCB 금액은 받은 그대로이기 때문이다. 막는 것은 셋이 모두일 때다: STN-01 이 0원으로 왔고, STN-01 에 금액이 들어갔고, PCB 금액이 **받은 그대로**다.
  - 푸는 길은 PCB 금액을 정하는 것이다 — PCB 를 만들지 않으면 0원, 만들면 그 금액을 견적서 표에 넣거나 PCB 진행 건에서 확정한다. 담당자가 정한 금액은 메탈마스크와 함께 있어도 막지 않는다.
  - **받은 것과 똑같은 금액을 직접 넣은 것은 정한 것이 아니다**(12-31 배포 뒤 보완) — 메탈마스크 값이 그대로 두 번 들어 있다. PCB 진행 건에서 확정한 금액이면 받은 것과 같아도 된다: 금액만으로는 둘이 갈리지 않아 트랙이 정한 블록인지를 따로 넘긴다.
  - PCB 를 만드는 의뢰인지 묻는 단계는 만들지 않았다 — STENCIL 의 뜻을 SmartSMT 에 묻는 중이라 답을 보고 정한다.
  - 메탈마스크 금액을 따로 넣지 않으면 받은 대로 확정된다(한 번만 들어 있다). PCB 제작이 필요한지 고객에게 확인하라는 안내는 확정할 때까지 뜬다.
- 일반 PCB 이던 의뢰가 STENCIL 로 바뀌어 오면 손대지 않은 PCB 진행 건은 치운다. 담당자가 STENCIL 견적으로 만든 것은 두고, 사양이 바뀌면 다른 건처럼 다시 만든다.

### 34.4 진행 건 없는 PCB 의 입고

- 시켰는데 PCB 협력 Case 가 없는 의뢰 — 제작 규격이 STENCIL 이라 만들지 않았거나, 제조 파일이 없거나, Case 를 지웠다 — 의 PCB 도 메탈마스크(§19)처럼 **담당자가 입고 확인 · 받지 않음(사유)을 적는다**. 같은 기록(`sp_smt_supplied`, 이유 `in_house`)이라 DB 변경은 없다.
- 자리도 메탈마스크와 같다: 「발주·EQ」 탭의 PCB 줄에 [받지 않음…] · [입고 적기] · [진행 건 만들기], 「선적·입고」 탭에 [입고 확인…] · [되돌리기], 「견적」 탭의 PCB 진행 줄. 왜 진행 건이 없는지도 함께 보인다.
- 적으면 「할 일」에서 빠지고 생산이 사유 없이 열린다. 고객 주문내역에는 「PCB 준비 중」 → 「PCB 입고 완료」로 보인다. 어디서 왔는지는 단정하지 않는다(고객이 보낸 것일 수 있다) — 「진행 건 없이 입고」라 적고 메모가 말한다.
- **살아 있는 Case 가 있으면 여기 적지 않는다** — 그 Case 의 입고 확인만 본다. 이미 적었으면 진행 건을 만들 수 없다(`SETTLED`, 되돌리면 된다).

### 34.5 늦게 끝난 옛 견적의 일

- 견적서를 받을 때마다 파트를 맞춘다(`syncSmtParts`). 부품 복제 · 파일 사본에 몇 초가 걸려, 앞 견적의 일이 새 견적의 일보다 늦게 끝날 수 있다. 12-31 에 앞 견적(#71)의 일을 새 견적(#72) 뒤에 돌리자 진행 건이 #71 에 이어지고 동의 표시가 되돌아갔다.
- 파트를 잇고(`relinkSamePart` · `linkNewPart`) 치우는 일(`discardUnrequestedPart`)은 모두 **의뢰를 잠그고, 판정한 견적이 아직 지금 견적일 때만** 한다. 아니면 두고 끝낸다 — 새 견적의 것은 새 견적이 맞춘다. 고객이 그사이 장바구니에 담은 것은 새 견적이 아니라 그대로 잇는다.
- 시키지 않게 된 Case 를 치울 때도 [다시 만들기]처럼 누가 손댔는지 한 번 더 보고, 닫은 다음에 지운다(§31.4).

### 34.6 제작 규격 FPCB · 목록에 없는 두께

- SmartSMT 는 FPCB 에도 일반 PCB 의 기본값(FR-4 · TG130-140 · 1.6mm · HASL · 녹색)을 보낸다. 종류와 재질은 FPCB · POLYAMIDE 로 바꾸고(우리 FPCB 의 재질은 하나다), 두께 · 표면처리 · 색상은 받은 대로 둔다 — 고객에게 물어야 안다. 두께가 우리 FPCB 목록(0.08 · 0.1 · 0.13 · 0.15 · 0.22)에 없으면 PCB 진행 건이 알리고, 맞는 값을 넣으면 사라진다.
- 확정하면 FPCB · POLYAMIDE 가 「고친 PCB 사양」으로 실린다. SmartSMT 의 목록에 없는 값이지만 다른 담당자 값까지 버려지지는 않는다(12-30 실측 `93f2d4cef9b9` — 거절 없음, 4건 반영. 그 두 칸은 smteyes 화면에 아직 FR-4 · TG130-140 으로 보인다).
- SMT 의뢰의 [사양 수정]에서 그 제작 규격의 목록에 없는 두께를 적으면 알린다 — Standard 2.4 를 확정하자 고객 화면에는 2.0 으로 보였다(`1a5483479a7c`). 막지는 않는다.

### 34.7 시험 · 운영

- 단위 `smartsmt-part-changes`(새로) · `smartsmt-parts` · `smartsmt-part-gate` · `smartsmt-parts-lines` · `bom-quote-reprice` · `smartsmt-supplied` · `smartsmt-review` · `admin-smt` · `admin-bom-item-reviews`(새로 — 섞은 요청을 거절하면 확인이 남지 않고 확정도 막힌 채인지) 등. 고친 줄을 하나씩 되돌리면 모두 시험이 잡는다(12-30 의 37곳, 12-31 의 72곳, 배포 뒤 보완 36곳). 12-30 에 받은 견적서(#250 ~ #281)로도 재었다.
- e2e `smt-repicked`(새로, 11개) — 바뀐 줄과 두 단추 · 유지한 뒤의 확정 견적서 · 동의만 바뀐 견적 · 겹쳐 누르기와 견적서의 부품으로 다시 만들기 · 손대지 않은 진행 건 · STENCIL · FPCB · 한 세트 수량만 바뀐 견적 · 두 번 든 메탈마스크 금액 · 진행 건 없는 PCB 의 입고부터 생산 문턱까지 · 견적서의 부품을 찾지 못한 줄.
- **운영** — API · 웹 재배포. DB 변경 없음. **12-31 02:26 배포**(4ef78aaa1), 배포 뒤 보완(34.2 · 34.3)은 **12-31 13:44 배포**(8adcbae9f). 배포 전에 온 견적의 진행 건은 그대로다 — 다음 견적이 올 때부터 새 규칙으로 견준다.
- **배포 뒤 실서버 확인**(12-31, 새 의뢰) — `22b0d635f771`: 동의만 바뀐 것(#290)은 표시만 맞추고, 판매처만 바꾼 것(#291)과 주문 수량은 100개 그대로인 채 한 세트 수량만 바꾼 것(#292)은 새로 만들어 견적서와 20줄이 모두 같다. 담당자가 부품을 확정한 뒤 판매처를 바꾼 것(#293)은 고르기 전까지 확정이 막히고, [지금 부품 유지] 뒤 확정하면 그 줄이 담당자가 바꾼 부품으로 나간다. 견적을 받은 뒤 원본의 C7 이 바뀐 #262 는 견적서의 부품으로 만들어졌다. STENCIL(`bbefe924dc17`)과 FPCB(`d88b14027f4a`)도 맞다. 진행 건 없는 PCB 의 입고(34.4)는 실제 주문이 있어야 하고 늦게 끝난 옛 견적(34.5)은 때를 맞출 수 없어 실서버에서 재지 않았다.

## 35. 고객이 고른 부품을 사람이 확인해야 하는 줄 · 발주 보류 (2026-12-31 구현)

SmartSMT 는 고객이 「Any Vendor」를 **끄기만 해도** 같은 품번의 가장 싼 후보를 사내 BOM API 로 다시 골랐다(12-31 15시 실측 `3c4bac2e7067`, 6세트 — U3 Texas Instruments 2,820원 → 켬 그대로 → 끔 HJKE 399원, U2 → VCC, D3 Littelfuse → BORN). 그 줄은 고객이 직접 고른 것(`customer` · `manual`)으로 저장되고 「Any Vendor」 동의 표시도 없다. BOM 에 적힌 제조사와 다른 부품인데 진행 건에는 「정상」에 참고 사유로만 보여, 담당자가 모르고 지나갈 수 있었다. 한 줄씩 보고 고른 것인지 끄면서 바뀐 것인지는 기록으로 가릴 수 없다.

**SmartSMT 는 12-31 18:14 판에서 이것을 고쳤다** — 끄면 제조사 · 판매처 · 금액이 모두 돌아온다. 고객이 직접 고른 판매처도 그렇다(새 의뢰 `265f1e76048f` · `ddb3b3270ad7` 로 잼). 그 전에 온 의뢰에는 남아 있고 고객이 그런 부품을 직접 고를 수도 있어, 아래 규칙은 그대로 둔다.

### 35.1 어느 줄을 어떻게 확인하나

SMT 의뢰의 BOM 에서 고객이 고른 부품이 **엔진이 자동으로 골라도 된다고 한 후보가 아니면**, 「Any Vendor」 동의가 있든 없든 담당자가 확인해야 한다. 사람이 확인하고 골라야 한다고 한 후보(`selectionEligibility` = `manual_review`)가 그렇고, 후보 기록이 없어 판정을 모르는 줄도 같다. [BOM_SERVICE_API.md](BOM_SERVICE_API.md) 에 적어 둔 약속(「담당자가 확정하기 전에 확인한다」)대로다.

- **어디에** — 부품 진행 건과, SmartSMT 가 만든 원본 BOM(SMT 상세의 「부품 품목 확인」 — 「부품 구매」의 「확인 N」에도 든다). 고객이 직접 올린 BOM 과 담당자 · 협력사가 고른 줄은 전과 같다.
- **한 줄씩** — §34.2 의 줄과 같다. [표시된 N건 확인 완료]에 들어가지 않고, 그 줄이 든 여러 줄 요청은 서버가 409 `INDIVIDUAL_REVIEW_REQUIRED` 로 받지 않는다(이전 화면도 같다). 두 줄을 가리는 식은 하나다 — `@sp/utils` `isBomQuoteIndividualReview`.
- **끝나는 때** — 담당자가 [확인 완료]하거나, 부품을 다시 고르거나, 협력사 회신을 고르면. 사유 칸은 없다.
- **보이는 것** — 까닭 「BOM 과 제조사가 다름」(그 밖에는 「고객이 고른 부품 확인 필요」), 부품 아래 「BOM 에 적힌 제조사: …」.
- **판정은 후보에 있다** — 줄이 아니라 `sp_bom_quote_candidate.autoEligible` 에 있어, 저장하지 않고 관리자가 읽을 때마다 본다(`lib/bom-admin-review.ts` `markUncheckedCustomerPicks` → 계약 `BomQuoteItem.customerPickUnchecked`). 그래서 이미 있는 진행 건에도 듣는다. 고객 화면과 `/api/svc` 의 응답에는 싣지 않는다.
  - 골라도 되는 후보를 찾아 거기 없는 줄에 표시를 단다. 거꾸로 「확인하라고 한 후보」를 찾으면, 후보가 지워진 줄이 「정상」으로 지나간다. 서버에는 그런 줄이 아직 없다(진행 건 832줄 · 원본 2,581줄).
  - 줄에 남은 근거(충돌 · 누락)로 가르지 않은 까닭 — 서버의 고객 선택 832줄로 견주면 159줄은 같지만 26줄을 놓치고, 옛 자료 15줄은 엔진이 믿는 후보인데 묻는다.
- **얼마나** — 서버의 SMT 진행 건 17개에서 고객이 고른 916줄 가운데 185줄이고, 한 건에 많게는 34줄이다(그 916줄에서 확인할 줄은 83 → 213줄). 12-30 뒤에 동의 표시 없이 지나갈 뻔한 다섯 줄(#2445 · #2449 의 U14, #2455 의 U2 · U3 · D3)이 모두 잡히고, 다른 줄의 판정은 바뀌지 않는다.
- **이미 한 확인은 인정한다** — 한꺼번에 확인한 36줄(#2339 · #2398)도 다시 묻지 않는다. 그 부품으로 확인한 기록이 있고, 둘 다 주문이 없는 시험 의뢰다.

### 35.2 확인이 남은 부품은 발주하지 않는다

부품 진행 건은 확인이 모두 끝나야 확정되고, SMT 견적 확정은 이어진 부품 진행 건의 확정을 기다린다(409 `TRACK_PRICE_PENDING`). 그런데 발주서 생성(`createBomPos`)은 결제만 봐서, 다음 세 길로는 확인이 남은 부품이 발주될 수 있었다.

1. 이 규칙이 생기기 전에 확정한 진행 건(#2339 — 34줄 가운데 5줄은 확인한 기록이 없다)
2. 확정한 뒤에 온 새 견적이 「Any Vendor」 표시만 바꿔 「재확인 필요」가 된 줄(§34.2)
3. 진행 건 없이 SMT 견적을 확정하고 결제한 뒤에 만든 진행 건

- **구매처마다 막는다** — SMT 의뢰의 진행 건이면 구매처마다 확인이 남은 부품이 들었는지 보고, 들었으면 409 `ITEM_REVIEW_PENDING` 으로 「UniKeyIC(U3 TLV75733PDBVR)」처럼 구매처와 부품을 알린다. 다른 구매처는 따로 발주할 수 있다. 확인이 남았는지는 BOM 을 확정할 때와 같은 함수로 본다(`lib/bom-review-gate.ts`).
- **그사이 바뀌면 내지 않는다** — 확인을 본 뒤 발주서를 쓰기 전에 누가 진행 건을 고쳤으면 409 `STALE_QUOTE` 다(진행 건을 잠그고 고친 시각을 견준다).
- **회신한 뒤에도 확인은 한다** — 「회신 완료」 · 「종료」인 SMT 진행 건에서도 [확인 완료]와 되돌리기가 된다(`@sp/utils` `isBomQuoteReviewable`). 부품 · 금액 · 고객에게 보낸 견적은 그대로다. 부품을 바꾸려면 전처럼 강제 변경이다 — 검토 중으로 돌아가고 보낸 SMT 견적도 풀린다.
- **바뀌기 전에 연 화면의 확인은 받지 않는다** — 새 견적이 「Any Vendor」 동의만 바꿔도 진행 건의 고친 시각을 올린다(`syncRowMarks`). 전에는 시각이 그대로라, 그 앞에 연 화면에서 누른 [확인 완료]가 바뀐 동의까지 본 것으로 남았다. 이제 409 `STALE_QUOTE` 로 돌려보내고 화면은 지금 상태를 다시 읽어 보인다(이전 화면도 같다). 표시가 바뀌지 않은 견적은 시각을 그대로 둔다.
  - 품목 확인과 동의 변경은 `nextBomReviewTimestamp`로 수정 시각을 정한다. 같은 밀리초에 두 번 저장해도 구분할 수 있도록, 잠근 진행 건의 직전 수정 시각보다 최소 1밀리초 늦은 값을 기록한다. 여러 줄의 동의가 달라져도 한 번만 갱신한다.
  - ⚠ SMT 견적을 확정할 때는 잇는 일(`settleSmtParts`)을 진행 건의 모습을 적기(`smtCasesStamp`) **전에** 한다. 나중에 하면 스스로 올린 시각을 그사이 바뀐 것으로 보고 첫 확정을 409 `SMT_REVIEW_CHANGED` 로 거절한다(시험 서버에서 재현).
- **화면** — [발주서 생성] 창에서 그 구매처에는 「확인 남음 N건」과 부품 이름이 보이고 고를 수 없다. 창을 연 사이 발주할 수 없게 된 구매처(확인이 되돌려졌거나 다른 담당자가 먼저 발주함)는 고른 것에서 빠진다 — 잠긴 채 남으면 풀 수도 없고, 함께 고른 구매처까지 거절된다. 다시 발주할 수 있게 되어도 저절로 고르지는 않는다. 이전 화면은 전부터 SMT 진행 건의 발주서를 만들 수 없어 확인만 된다.
  - 발주 생성 요청이 409로 거절되면 사유와 관계없이 해당 BOM 상세·협력사 견적·발주서 목록을 다시 읽는다. 메모와 구매 조건이 그대로인 발주 가능 구매처의 선택은 유지한다. 발행 요청을 자동으로 재시도하지 않는다. 선택한 뒤 품목이나 구매 조건이 달라지면 발행 전에 다시 확인한다([발주 미리보기 대조](SMARTBOM_PARTNER_RFQ.md) §6.48).
- **그대로 둔 것** — 고객이 직접 올린 BOM(회신을 확정해야 주문할 수 있다)과 부족분 대체발주(담당자가 협력사 회신을 직접 고른다).

### 35.3 시험 · 운영

- 단위 `bom-quote-presentation` · `bom-admin-review` · `admin-bom-item-reviews` · `smartsmt-parts-bom` · `bom-po-review-gate`(새로). e2e `smt-repicked` ⑫(SmartSMT 처럼 `/api/svc/…/selection` 으로 고르고 받은 뒤 SMT 상세 · 진행 건 · 이전 화면) · ⑬(회신하고 결제한 진행 건 — 발주 창에서 막히고, 확인만 하면 발주서가 나온다). 고친 줄 46곳을 하나씩 되돌리면 모두 시험이 잡는다.
- 배포한 날 저녁 리뷰에서 나온 두 가지(바뀌기 전에 연 화면의 확인 · 발주 창에 남은 선택)는 실제 서버 · DB · 브라우저로 재현한 뒤 고쳤다. 단위 `smartsmt-parts` · `admin-smt`, e2e `smt-repicked` ③(받을 때 잇지 못한 견적의 확정) · ⑫(옛 화면의 확인) · ⑬(발주 창을 연 사이). 고친 줄 13곳을 하나씩 되돌리면 모두 시험이 잡는다. DB 변경 없음 — API · 웹만. **2027-01-01 10:14 배포**(45ae5ee3f).
- **운영** — **12-31 19:13 배포**(6856d32fa). DB 변경 없음 — API · 웹만. 배포 뒤 서버 화면으로 확인: #2455 는 3줄, 이미 회신한 #2339 는 5줄이 한 줄씩 확인할 줄로 나오고 [확인 완료]가 켜져 있다. 여러 줄로 확인했던 #2398 은 다시 묻지 않는다. 결제된 SMT 의뢰 가운데 이 규칙으로 발주가 막히는 건은 없었다.
