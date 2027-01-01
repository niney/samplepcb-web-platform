# 스마트 BOM — 파트너 모델 · 협력사 RFQ · 관리자 모듈 (정본)

작성 2026-07-29. 레거시 SmartBOM(sp-smartbom-web + samplepcb_xpse)의 BOM 트랙 프로세스를
본 플랫폼으로 마이그레이션하기 위한 설계 정본. **레거시 설계를 따르지 않는다 — 돌아가는
프로세스가 정본이고, 구조는 이 프로젝트의 기존 척추와 관례로 재구성한다.**

- 선행 정본: [BOM_QUOTE.md](./BOM_QUOTE.md) (고객 스마트 BOM 견적 — 본 문서는 그 후속 단계)
- 레거시 분석: `D:\work\workspace_other\sp-smartbom-web\sp-smartbom-web-wiki\` · `D:\work\workspace_other\samplepcb_xpse\xpse-wiki\` · 각 `doc/`
- 화면 시안: `.tmp/Sample PCB 관리자 화면 260729.html` (통합 관리자 프로토타입 — §8 채택/조정 기록)

---

## 0. 결정 기록 (2026-07-29 확정)

| # | 결정 | 내용 |
|---|------|------|
| D1 | 문서 척추 | **`sp_bom_quote` 단일 척추.** 별도 "견적서" 엔티티 복제 없음 — 협력사 RFQ·선정·주문 연결을 전부 기존 quote에 얹는다. 레거시의 이중 기록자(qty 의미 분화) 함정 원천 차단 |
| D2 | 수량 의미 | 기존 `bomQty`(1세트당) + `orderQty`(주문수량) 분리가 이미 있으므로 **추가 작업 없음**. orderQty가 정본 |
| D3 | 1차 범위 | **견적 성립까지**: 관리자 검토 → 협력사 RFQ → 비교·선정 → 고객 회신(answered). 2차=주문·결제·발주, 3차=물류 |
| D4 | 파트너 모델 | **`sp_partner` 조직 단일 테이블**(type: partner\|supplier\|house) + `sp_partner_member` 계정 연결(스키마 1:N, 1차 구현은 owner 1계정) + `sp_partner_relation`(마스터딜러 — **스키마만 선반영, 구현 후속**) |
| D5 | partnerAuth | 레거시 등급(A/B/C/부품판매)은 **capabilities**(bom_rfq·pcb_rfq·part_sale)로 재해석 |
| D6 | 공급사 참여 | **RFQ 행으로 물질화하지 않는다.** 공급사 시세는 기존 후보(SpBomQuoteCandidate)·구매 조건 원장(SpPartOffer)에서 파생 표시. **[회신 비교·선정] 클릭 시 정확 MPN 품목을 DigiKey·Mouser·UniKeyIC에 강제 라이브 재조회**하고 결과를 백그라운드 스냅샷으로 갱신한다. `source='manual'` 회신은 자동 동기화가 건드리지 않음 |
| D7 | 통화 | 1차 **KRW 단일**. RFQ 스키마에 currency 컬럼만 선반영(외화 회신은 후속) |
| D8 | 정보 노출 | 협력사에게 **목표단가(현재 선정 단가) 미노출** — 부품행(MPN·제조사·수량)만 |
| D9 | 고객 회신가 | 기존 `confirmed*` **관리자 수동 확정 유지** + 행별 선정가 합계 참고 표시. 마진 자동 계산은 후속 |
| D10 | 상태 모델 | 한글 리터럴 금지 — **`@sp/api-contract` 코드 사전**. g5 미러(it_24류) 없음. `quote.status`는 굵은 단계 유지, RFQ는 자체 status 계층(레거시 '상태 3종 혼동' 해소) |
| D11 | 알림·회신 | 1차 **메일 알림만**(order-notify 브리지·로컬 Mailpit), 회신은 로그인 포털. **관리자 대리 입력 유지**. 매직링크 무로그인 회신은 후속 |
| D12 | 견적서 발행 | **브라우저 인쇄만**(`@media print`) — PDF 파일 생성 없음 |
| D13 | 물류 방향 | 3차 구현 시 **선적 그룹 모델**(레거시 PCB 최종형)로 — 지금은 방향 선언만, 2차 스키마에 선적 참조 금지 |
| D14 | 주문·결제(2차) | 레거시(it_price 전파+영카트) 추종 아님 — **이 프로젝트에 맞게 재구성, BOM 현업 구매 방식 기준**. 거버 주문 패턴(주문 스펙 스냅샷+g5 결제 브리지) 실측 후 2차 진입 전 확정 |
| D15 | 관리자 IA | **모듈 스위처 1차 도입.** 명칭 기반 = **smartbom**. 기존 메뉴는 무수정('통합 관리' 모듈로 래핑) |
| D16 | 주문·결제(2차 확정) | 확정가(confirmedTotal) 있는 answered 견적만, 견적은 통째 1카트행(품목 부분 주문 없음), 카트 금액 = 확정가×1.1(부가세 포함 총액 — 거버 방식). 상세 §6 |
| D17 | 배치 주문·통합 목록(2026-07-30) | **여러 BOM 견적을 한 주문으로 배치 가능**(각 견적은 여전히 통째 — D16-3 유지, 거버와 동일 패턴). 단 **같은 트랙끼리만** — PCB+BOM 혼합 결제 금지(이행·정산 분리). 견적관리는 탭 대신 **단일 통합 목록**(유형 배지+필터) |

---

## 1. 파트너(조직) 모델 — 계정·조직·자동화 3축 분리

레거시 문제: 협력사=g5_member 여분컬럼(mb_1/2/13/14 + 통화/국가), 공급사=가짜 회원 행
(6035/6036/6045/6253 하드코딩). 조직·계정·자동화가 한 덩어리라 공급사 추가=코드 배포,
1계정=1회사 강제, 하이브리드(사람+API) 불가.

신규: **로그인 능력과 자동화 능력을 독립 축으로.**

| 능력 | 판정 근거 | 부여 |
|------|-----------|------|
| 로그인·수동 회신 | `sp_partner_member` 연결 계정 존재 | 정상 가입한 g5_member 계정을 조직에 연결 1행 — 가짜 회원 없음 |
| API 자동화(시세·발주) | `supplierCode` 존재 | 코드값 + env 자격증명 — 공급사 추가=데이터 1행 |

조합: 일반 협력사(계정만) / 순수 공급사(코드만 — 현 Digikey) / **하이브리드**(둘 다 — 예:
UniKeyIC 한국 담당자 로그인) / 자사 house(자체 카탈로그 `offer_kind` 연동).

### 1.1 스키마 (prisma 스케치 — 기존 sp_* 관례: String status + 앱단 유니온, mbId FK 금지)

```prisma
// 협력사·공급사·자사의 조직 정본 — 견적/발주/물류 전 프로세스가 partnerId 하나만 참조.
model SpPartner {
  id              BigInt   @id @default(autoincrement())
  type            String   @db.VarChar(12)        // partner|supplier|house
  name            String   @db.VarChar(191)       // 회사명
  supplierCode    String?  @unique @db.VarChar(32) // supplier·house만 — SpPartOffer.supplier와 동일 사전
  country         String?  @db.VarChar(2)         // ISO alpha-2
  defaultCurrency String   @default("KRW") @db.VarChar(8)
  capabilities    Json     // ["bom_rfq","pcb_rfq","part_sale"] — partnerAuth 재해석(D5)
  status          String   @default("pending") @db.VarChar(20) // pending|approved|suspended (마켓 어휘)
  contactName     String?  @db.VarChar(100)
  contactPhone    String?  @db.VarChar(50)
  contactEmail    String?  @db.VarChar(255)       // RFQ 알림 수신처
  memo            String?  @db.Text
  legacyJson      Json?    // 이관 원본 보존(SpMemberProfile 관례)
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
  @@index([type, status])
  @@map("sp_partner")
}

// 계정 연결 — 로그인 가능 주체. 공급사는 연결 0명이 자연 표현. 1차 운영은 owner 1행.
model SpPartnerMember {
  id        BigInt   @id @default(autoincrement())
  partnerId BigInt
  mbId      String   @db.VarChar(191) // 공유 DB 조인 키 — FK 금지 관례
  role      String   @default("owner") @db.VarChar(12) // owner|staff
  createdAt DateTime @default(now())
  @@unique([partnerId, mbId])
  @@index([mbId])
  @@map("sp_partner_member")
}

// 마스터딜러 2단 중개 — 스키마만 선반영(D4), 구현 후속. 레거시 parent 0-센티넬 척추 승계 예정.
model SpPartnerRelation {
  id                 BigInt  @id @default(autoincrement())
  parentPartnerId    BigInt
  childPartnerId     BigInt
  settlementCurrency String? @db.VarChar(8) // 링크별 결제통화(레거시 최종형)
  createdAt DateTime @default(now())
  @@unique([parentPartnerId, childPartnerId])
  @@map("sp_partner_relation")
}
```

### 1.2 코드 사전·인증

- `supplierCode` 사전은 **`@sp/api-contract` 단일 정본**(예: `PARTNER_SUPPLIER_CODES`) —
  `SpPartOffer.supplier`와 같은 문자열 어휘. 구매 조건↔견적 도메인 이중 식별 금지.
- 인증: `requirePartner` — mbId → `SpPartnerMember` → `status='approved'` **서버 매 요청 판정**
  (JWT에 조직 클레임 없음 — server-single-truth 관례. 연결 변경 시 토큰 재발급 불필요).
- 관리자는 기존 `requireAdmin` 그대로.

### 1.3 마이그레이션·시드

1. `SpMemberProfile.partnerAuth > 0` 회원 → `SpPartner(type='partner')` 생성 +
   `SpPartnerMember(owner)` 연결. companyName/partnerKind/legacyJson 승계, capabilities는
   partnerAuth 재해석 매핑.
2. 공급사·자사 시드 4행: `digikey`·`unikeyic`·`mouser`(type=supplier) + `samplepcb`(type=house).
   1차 RFQ엔 등장하지 않지만 2차 발주 라우팅·설정의 정본 자리(레거시 하드코딩 mbNo의 대체).

---

## 2. RFQ 레이어 (1차 슬라이스)

### 2.1 스키마

레거시 PED/PEI 2계층(문서=조직당 1건 + 부품행)은 비교·선정 FK가 검증된 형태라 유지하되,
참조·상태·source를 개선한다.

```prisma
// 협력사 견적요청 문서 — (quote × 조직 × 트랙) 1건. diff 발송으로 갱신.
model SpBomRfq {
  id              BigInt    @id @default(autoincrement())
  quoteId         BigInt    // → SpBomQuote (단일 척추 D1)
  partnerId       BigInt    // → SpPartner (mb_no 참조 금지)
  parentPartnerId BigInt    @default(0) // 0=관리자 직접(센티넬) — MD 후속 대비 자리만(D4)
  status          String    @db.VarChar(16) // BOM_RFQ_STATUS: requested|quoted|closed
  totalAmount     Int?      // 회신 합계(KRW) — 회신 저장 시 박제
  currency        String    @default("KRW") @db.VarChar(8) // D7 — 1차 KRW 단일
  deliveryDate    DateTime? // 협력사 회신 납기
  memo            String?   @db.Text
  requestedAt     DateTime  @default(now())
  respondedAt     DateTime?
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt
  @@unique([quoteId, partnerId, parentPartnerId])
  @@index([partnerId, status])   // 협력사 포털 워크큐
  @@map("sp_bom_rfq")
}

// 협력사 견적 회신 행 — 부품행(quoteItemId) 단위.
model SpBomRfqItem {
  id          BigInt   @id @default(autoincrement())
  rfqId       BigInt
  quoteItemId BigInt   // → SpBomQuoteItem (안정 ID — rowIdx 아님)
  source      String   @default("manual") @db.VarChar(8) // manual|api — api는 하이브리드 대비(D6)
  unitPrice   Decimal? @db.Decimal(14, 4)
  currency    String   @default("KRW") @db.VarChar(8)
  replyQty    Int?     // 회신 수량(요청수량과 다르게 회신 가능)
  moq         Int?
  stock       Int?
  dateCode    String?  @db.VarChar(100)
  leadTime    String?  @db.VarChar(64)
  memo        String?  @db.VarChar(500)
  offerId     BigInt?  // source=api일 때 근거 SpPartOffer (하이브리드 대비)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  @@unique([rfqId, quoteItemId])
  @@index([quoteItemId])         // 행별 비교 조회
  @@map("sp_bom_rfq_item")
}
```

### 2.2 SpBomQuoteItem 변경 (최소 2필드)

- `selectionSource` 유니온에 **`partner`** 추가 (기존 none|auto|customer|catalog|admin|legacy).
- **`selectedRfqItemId BigInt?`** — 협력사 선정 FK(onDelete SetNull). 선정 확정 시
  `selectedOffer` JSON에 회신 스냅샷 박제(기존 snapshot-freeze 관례 그대로) + 합계는 기존
  서버 재계산 경로.
- 감사는 기존 `SpBomQuoteSelectionEvent` 재사용(source='admin', offerKey 자리에 rfqItem 키).

### 2.3 상태·전이 (코드 사전 — `@sp/api-contract`)

```
BOM_RFQ_STATUS: requested ─(협력사 회신 저장)→ quoted ─(quote answered/closed)→ closed
```
- quote.status(draft|requested|reviewing|answered|closed|canceled)는 **불변** — RFQ는
  reviewing 동안 도는 하위 계층(D10). "선정해야 함" 같은 워크큐 판정은 파생(lazy-derived).

### 2.4 프로세스 (1차 end-to-end)

```
고객 requested → 관리자 reviewing (기존 그대로)
  → [협력사 견적요청] 부품행 선택 × 승인 협력사 선택 → SpBomRfq diff upsert
      (빠진 협력사만 삭제·유지분 보존 — 레거시 PCB 검증 방식) + 메일 알림(신규 추가분만)
  → 협력사 /partner 포털 회신 (행별 단가·재고·D/C·납기, source=manual)
      │ 관리자 대리 입력 가능(같은 저장 경로, actor 기록)
  → [비교·선정] 행별: 현재 선정 구매 조건(후보·원장 파생) vs 협력사 회신들
      → selectionSource='partner' + 스냅샷 박제  또는  기존 구매 조건 유지
  → confirmed* 수동 확정(선정가 합계 참고 표시, D9) + answerNote → answered (기존)
```

공급사 열(파생)의 갱신: **[회신 비교·선정] 클릭을 명시적 최신조회 트리거로 삼는다.**
sp-node가 현재 scope에서 엔진 후보가 선정되어 제조사·MPN identity를 특정할 수 있는 component를
고르고, sp-engine은 그 선정 identity를 exact 질의로 사용한다. 전역 캐시는 지우지 않고 읽기만
miss로 취급하는 `force_live` 잡으로 3사를 모두 시도한다. 원본 BOM과의 기술 관계
(`exact`·`spec-compatible` 등)와 현재 후보 키는 보존하고, 엔진 identityKey가 같은 후보의
구매 조건만 갱신한다.
화면은 이전 스냅샷을 즉시 보이고 공급사별 진행·결과·실패를 폴링한다. 재조회는 현재
선정 값을 자동 교체하지 않고 후보·trace만 갱신하며, 관리자가 [선정 적용]할 때만 박제한다.
동일 MPN 반복 행의 API 요청은 엔진 배치/single-flight가 재사용하고, 행별 실효가는 각
`orderQty`와 저장된 price break로 계산한다. 수량만 변경하는 경로는 기존처럼 외부 재호출 없이
로컬 재계산한다.

상세 패널의 진입 버튼은 **회신 완료 협력사가 1곳 이상이거나 공급사 조회 가능한 선정 부품이
1개 이상이면** 노출한다. 협력사 회신 없이 3사만 비교하는 경우도 있으므로 명칭은
`공급사 비교·선정`으로 통일하고, 실제 공급사 대상 수는 sp-node 계산값을 사용한다.

단일검색에서 `협력사 보유`를 담은 행은 파일 분석 component가 없지만 비교에서 제외하지 않는다.
관리자가 `검토 시작`으로 `requested → reviewing` 전이하면 sp-node가 현재 단일검색 행을 최소
영속 분석 스냅샷으로 박제하고, 해당 협력사 행의 정확 MPN(+제조사)을 sp-engine의 기존
`admin_rfq_compare` 강제 라이브 검색에 태운다. 화면은 검토 전이를 먼저 확정하고 검색을
비동기로 폴링한다. 기존 협력사 선택과 금액 없음 상태는 유지하며, 3사 결과는 비교 후보로만
쌓이고 관리자가 `선정 적용`한 경우에만 구매 조건이 바뀐다. 이미 reviewing인 구형 Case는
`공급사 비교·선정` 진입이 같은 준비·검색을 수행해 게으르게 회복한다.

### 2.5 API 표면 (sp-node — 경로는 구현 시 apiRoutes 관례 확정)

```
POST /api/admin/bom-quotes/:id/rfqs            RFQ diff 발송 (+메일)
GET  /api/admin/bom-quotes/:id/rfqs            회신 현황(문서+행)
POST /api/admin/bom-quotes/:id/select-partner  행별 선정/해제 (+스냅샷·재계산)
POST /api/admin/bom-quotes/:id/supplier-offer-refresh  선정 부품 MPN 3사 강제 라이브 갱신 킥
GET  /api/admin/bom-quotes/:id/supplier-offer-refresh  진행률·공급사별 결과·비교 구매조건

GET  /api/partner/rfqs                         포털 워크큐 (requirePartner)
GET  /api/partner/rfqs/:id                     상세(부품행 — 목표단가 미노출 D8)
PUT  /api/partner/rfqs/:id                     회신 저장(행 일괄) → quoted
GET  /api/partner/access                       상단 메뉴용 승인 파트너 접근 여부·조직명

GET/POST/PUT /api/admin/partners(...)          파트너 CRUD·승인·계정 연결
```

---

## 3. 관리자 화면 — 모듈 스위처 + smartbom 모듈 (D15)

### 3.1 모듈 스위처

```
헤더:  [ 통합 관리 ]  [ 스마트 BOM ]        ← 1차 (2모듈)
       (확장 자리: PCB주문 · PCBA주문 · 기술개발 — 시안의 4영역. placeholder 노출 금지)
```

- **통합 관리 모듈** = 현행 `adminMenu` 전체를 무수정 래핑('core'). 기존 메뉴·라우트 냅둠.
- `admin/menu.ts` → 모듈 인지형: `adminModules = [{ key, labelKey, menu }]`, AdminLayout이
  활성 모듈 menu만 렌더.
- 활성 모듈: localStorage + **라우트 prefix→모듈 자동 동기화(afterEach)** — 레거시
  useAppMode의 "북마크 진입 시 메뉴 어긋남" gotcha를 처음부터 회수.
- 배지: 기존 badge 시스템을 모듈 단위 다중 소스로 확장(스마트 BOM: '선정해야 함' 수,
  파트너 승인 대기 수). 헤더 스위처에도 알림 점.
- 관례: 라우트·메뉴·i18n 동시 추가.

### 3.2 smartbom 모듈 라우트·메뉴 로드맵

```
/admin/smartbom                → 진행현황 (모듈 홈, 신규)          — 1차
/admin/smartbom/cases/:id      → Case 상세 = 기존 AdminBomQuote 재사용(+확장) — 1차
/admin/partners                → 통합 관리·파트너 관리             — 2026-08-06 이동
/admin/smartbom/partners       → /admin/partners 리다이렉트         — 북마크 호환
(2차) + 주문·결제   (3차) + 입고·배송, 완료·클레임                — 등장 시점에 메뉴 추가
```

- 관리자 BOM 업로드·작업 화면(`/admin/bom`·`/admin/bom/:id`)은 BOM 업무 메뉴에 둔다.
  2026-09-16 통합에서 BOM > BOM 업로드로 이동했으며 기존 URL은 유지한다.
  사용 빈도가 낮은 BOM 업로드는 일반 업무 메뉴와 분리해 사이드바의 화면 하단에 배치한다.
  고객 견적요청 검토는 BOM > 견적관리(`/admin/smartbom/quotes`)와 Case 상세로 통일했다.
  중복된 `/admin/bom-quotes` 메뉴·화면·라우트는 2026-09-16 제거했으며 리다이렉트도 두지 않는다.
  공통 `/api/admin/bom-quotes` API와 조회·저장 훅은 BOM 모듈에서 계속 사용한다.
- Case 표시 번호: `CASE-P-YYMMDD-NNN` 형태의 **표시용 파생 채번**(시안 채택 — 저장 키 아님).

### 3.3 진행현황 (신규 — 시안 형식 채택)

- 요약 카드(전체/진행/예외·보류/견적합계) + 검색 + **단계 필터 탭** + Case 목록:
  현재단계(**12단계 파생 타임라인** n/12 프로그레스 — §8 조정 1) · 최근 진행정보 · 상태칩 ·
  **행 인라인 "다음 액션" 버튼**(견적접수/회신확인/견적서 발송…).
- 1차엔 단계가 ①~⑤뿐이므로 시안의 '진행현황'과 '견적관리'를 **이 한 화면에 통합**(요약=관제,
  탭=작업 큐). 2차에 주문·결제 메뉴가 생길 때 분리 재검토.

### 3.4 Case 상세 — AdminBomQuote 확장 4지점

| 지점 | 내용 |
|------|------|
| RFQ 현황 패널 | 기존 요약 패널(quote/order/nostock/ai) 옆 5번째: "협력사 N · 회신 M · 미회신 K" + [협력사 견적요청] |
| 발송 모달 `BomRfqSendModal` | 좌=부품행 선택(included 행), 우=승인 협력사(capability=bom_rfq) 선택. diff 안내 + 메일 |
| 행 Drawer 3번째 뷰 | `CandidateDrawerView = 'candidates'\|'search'\|'rfq'` — 현재 선정 구매 조건 위에 협력사 회신 나열 + 선정 라디오 + 대리 입력 인라인 폼. 행에는 "회신 n · 최저 ₩x" 배지 |
| 매트릭스 비교 모드 | 기존 `BomCompareModal` 확장 — 행=품목 × 열=[현재 선정 구매 조건]+[협력사별 회신가], 품목별 선정 드롭다운 + **[품목별 최저가 일괄 선정]** + 합계 요약(단일 협력사 최저합계 vs 품목별 선정합계). 시안 채택 |

- 부가: 연결 문서 레지스트리(견적서/주문서/발주서/INVOICE/TRACKING — 2·3차 진가, 1차는 자리),
  12단계 타임라인 사이드, 고객 회신·인쇄는 기존 `EstimateModal`/`EstimateSendControl`/
  `EstimateSheet` 재사용(인쇄 `@media print`, D12).

### 3.5 통합 관리 › 파트너 관리 (AdminPartners)

> **2026-08-06 정보구조 변경:** `sp_partner`가 BOM뿐 아니라 PCB RFQ·발주와 부품 판매까지
> 공유하는 조직 정본이 되었으므로 스마트 BOM 모듈에서 통합 관리로 이동했다. 스마트 BOM과
> PCB의 빈 상태 안내는 이 단일 관리 화면으로 연결하며, 양쪽 메뉴에 중복 노출하지 않는다.

- `AdminMarketExperts`(심사) + `MemberStatusTabs·MembersTable·MemberDetailDrawer`(회원) 패턴 조합.
- 상태 탭(승인 대기/승인/정지) × 유형 필터(협력사/공급사·자사). 컬럼: 이름·유형·통화·상태
  (+시안의 **RFQ 응답률**은 파생 지표로 후속).
- 상세 Drawer: 조직 정보(국가·통화·capabilities), **계정 연결**(mbId 검색 — useAdminMembers
  재사용 → owner 지정), supplierCode 읽기 표시.

---

## 4. 협력사 포털 (같은 web 앱, 신규 라우트 그룹)

> ⚠ **IA 개정(2026-08-10)**: 포털은 BOM/PCB **모듈 분리**로 재설계됐다 — 진입 규칙·
> 라우트 맵·셸의 정본은 **[PARTNER_PORTAL.md](PARTNER_PORTAL.md)**. 아래 URL 은 당시
> 설계 기록(현행은 `/partner/bom/...` 프리픽스).

```
/partner            → 받은 견적요청 워크큐 (회신할 것 / 회신한 것 섹션)
/partner/rfqs/:id   → 상세 회신 폼 (행별 단가·재고·D/C·납기·메모, KRW)
```

- `PartnerLayout`(BomLayout급 경량 셸) + `requiresPartner` 가드(기존 requiresMember 패턴 확장).
- 승인된 파트너 계정만 공통 프로필 메뉴와 `/app` 일반 홈 상단에 `파트너 포탈` 링크를
  표시하며, 노출 여부는 `/api/partner/access`가 `sp_partner_member`와 조직 승인 상태를
  서버에서 판정한다. PHP 사이트 홈의 공용 GNB도 같은 승인 상태를 조회해 링크를 표시한다.
- 노출: MPN·제조사·설명·필요수량만(D8). 목표단가·고객정보 미노출.
- 회신 저장 → `quoted` 전환 + 관리자 배지 반영. 재회신 허용(선정 전까지).

---

## 5. 구현 순서 (1차) — ✅ 2026-07-29 전 단계 구현 완료

1. ✅ **스키마 + 계약 사전** — migration `20260729150000_add_smartbom_partner_rfq`(deploy 적용),
   `@sp/api-contract` `partner.ts`·`bom-rfq.ts`(+`BomQuoteSelectionSource`에 'partner').
2. ✅ **파트너 관리** — `admin-partners.ts`(CRUD·상태·계정 연결·1계정=1조직 가드),
   `AdminPartners.vue`, `smartbom:seed-partners` 스크립트(시드 4 + 승격 7 + **가짜 공급사
   계정 4 제외** — 멱등·--dry 지원).
3. ✅ **모듈 스위처 + 진행현황** — `admin/menu.ts` 모듈화(`adminModules`+`resolveAdminModuleKey`
   라우트 파생), AdminLayout 헤더 스위처, `AdminSmartbomCases.vue`(counts 카드·12단계 미니
   타임라인·인라인 검토 시작).
4. ✅ **RFQ 발송** — `admin-bom-rfqs.ts` diff API(+메일 `rfq-email.ts`), `BomRfqSendModal`.
5. ✅ **협력사 포털** — `requirePartner`(auth 플러그인·매 요청 서버 판정), `partner-rfqs.ts`,
   `/partner` 2화면, 대리 입력 = `saveRfqReply` 코어 공유.
6. ✅ **비교·선정** — `rfq-selection` API(`applyPartnerRfqSelection` — computeQuote/
   persistQuoteComputed/SelectionEvent 기존 경로 재사용), `BomRfqCompareModal` 매트릭스
   (+품목별 최저가 일괄 선정).
7. ✅ **회신 연결** — Case 상세 검토 폼에 선정 반영 합계 참고 표시(D9), quote answered/
   closed/canceled 시 `closeRfqsForQuote` 일괄 마감 + 포털 회신 409.
   - 2026-10-05: **고객 취소 경로가 이 마감을 빠뜨리고 있었다**(관리자 PATCH 만 닫았다 — 취소된 견적에
     협력사 회신이 저장됐다). 고객 취소는 상태 전이와 같은 트랜잭션에서 RFQ 를 닫는다. 취소 견적의
     보존·자동 삭제(회신 기록 포함)는 `docs/BOM_QUOTE.md` "취소와 보존 기간".

검증(2026-07-29): typecheck·lint 전체 green, api vitest 557 passed, **API E2E 22 케이스
ALL PASS**(diff 발송·공급사 거부·미회신 삭제·회신 보존·포털 노출 제한·타조직 차단·합계
재계산·선정 박제/해제/재선정·Mailpit 메일 수신·answered→RFQ 마감), 브라우저 실탐방
(진행현황·Case 상세·파트너 관리·모듈 스위처 왕복).

### 5.1 구현 중 확정된 정정(실측 반영 — 본문보다 이 절이 우선)

- **Case 상세 = 신규 `AdminSmartbomCase.vue`** (admin API 기반). §3.4 의 "AdminBomQuote
  재사용"은 실측 결과 부적합 — 그 컴포넌트는 관리자 **자체 업로드** 워크벤치(member API
  `/api/bom` 사용)였다. 확장 4지점의 취지(RFQ 패널·발송 모달·대리 입력·매트릭스)는 신규
  페이지에서 실현. Drawer 'rfq' 뷰는 패널+회신 모달로 대체(후속 여지).
- **RFQ 요청 범위 = included 행 전체 파생**(서버 `loadRfqScopeItems`) — 행 부분 선택
  발송은 후속(§3.4 발송 모달의 "좌=부품행 선택" 조정). 저장하지 않는 파생이라 스키마 무변경.
- **diff 삭제 정책 개선** — 빠진 협력사 중 **미회신(requested)만 삭제**, 회신(quoted)
  문서는 보존(레거시 "빠지면 삭제"의 회신 데이터 유실 방지). UI 도 회신분 해제를 잠근다.
- **SpPartner 에 statusReason·decidedBy·decidedAt 추가**(SpMarketExpert 감사 관례).
- **비교 모달 = 전용 `BomRfqCompareModal` 신규** — BomCompareModal(후보 비교)과 데이터
  소스·선정 API 가 달라 확장 대신 분리.
- **Case 표시 번호 = `CASE-B-YYMMDD-{id}`** (표시용 파생 — B=BOM 트랙, 저장 키 아님).
- 선정 박제 시 `selectedOffer.supplier = 협력사명`(사람 협력사는 공급사 코드 사전과 분리),
  `offerKey = rfq:{rfqItemId}`, 단일가 사다리(`priceBreaks=[{qty:1}]`)로 수량 변경에도
  회신 단가 유지, `pinned=true`.
- **확정가 입력은 체크박스 없이 바로**(2026-10-06 사용자 결정 — 옛 토글식 폐기). 검토 중이고
  저장된 확정가가 없으면 confirmed* 칸을 예상값(부품 합계 + 설정 기본 운송료·관리비)으로 **제안
  채움**하고 "저장하거나 회신 확정하면 이 금액으로 등록" 안내를 띄운다. 관리자가 고치지 않은 동안은
  상세 재조회 때마다 예상값을 따라가고, 고친 뒤에는 고정한 채 "지금 예상 총액과 ±차이"를 보인다.
  [예상값으로]·[비우기] 버튼 — **빈 칸 저장 = 확정 해제(null, 고객에겐 예상 안내)**, 회신 확정
  대화상자의 '확정 총액 없이 회신' 확인은 그대로. 부가세는 여전히 미저장(전 금액 VAT 별도, 참고 표시만).
- **확정가 게이트(D16-1)의 인지 장치** — 확정가 없이 answered 가 되면 [주문하기]가 원천
  숨김이라, 화면이 스스로 이유·필수성을 설명한다: ① 확정가 머리에 "등록 시 고객 주문 가능",
  확정 총액이 비면 경고 박스 상시 표시 ② 관리자 [고객 회신 확정] 클릭 시 확정 총액 없으면 confirm 경고
  (두 검토 화면 공통) ③ 진행현황 목록에 "확정가 미등록" 배지(answered·미주문 건)
  ④ 고객 /app/bom 회신 박스·견적관리 BOM 탭에 "확정가 안내 후 주문 가능" 안내.

## 6. 2차 — 주문·결제 (2026-07-29 확정, D14 이행)

**D16 확정 결정** (사용자 승인):
1. **주문 게이트 = 확정가 필수** — `status='answered'` + `confirmedTotal` 존재 견적만 주문
   가능(예상가 결제 사고 방지 — 확정 없이 주문하려면 관리자가 확정만 찍으면 된다).
2. **VAT = 거버 방식** — 카트/주문서 금액은 **부가세 포함 총액**. 확정 총액은 VAT 별도
   입력이므로 담기 금액 = `round(confirmedTotal × 1.1)`(거버 supply 모드 정규화와 동일 산식).
3. **주문 단위 = 견적 전체 1건**(품목 부분 주문 없음 — 부분 제외는 견적 단계에서).

**거버 주문 패턴 실측 요약(그대로 재사용)** — `pcb-projects.ts`/`g5-db.ts`:
- 템플릿 상품 = 카테고리 앵커(`TEMPLATE_ITEMS` 사전 + `seed-template-items.ts`,
  it_price 0·ca_id 10 — 가격/사양은 안 읽는 스냅샷 모델). **BOM 은 `bom: 'sp-bom-parts'`
  ("부품 BOM 주문") 1종 추가**(SpConfig 등록 대신 기존 사전 관례 유지).
- 담기 = 옵션 행 실등록(io_id=견적 식별자, io_price=총액) → cart INSERT(**ct_qty=1 고정**
  — 총액이 이미 전체 금액, 사양·수량은 sp_* 가 정본) → `sp_bom_quote.ctId` 저장.
  BOM 의 io_id 는 `bom-{quoteId}`.
- 주문 = 담기(기존 ctId 있으면 상태 검사: ordered→거부·cart→재사용·canceled/삭제→새 행 재담기) →
  `ct_select` 세팅 → `/shop/orderform.php` 직행. 이후 결제·주문 관리는 영카트 표준.
- 주문·결제 상태는 저장하지 않고 **ct/od 조인 파생**(거버 sp_order_spec 패턴·g5 미러
  금지 D10 유지) — Case 타임라인 ⑥(주문서 접수)·⑧(결제)이 여기서 계산된다.

**구현 항목 — ✅ 전부 구현 완료(2026-07-29)**:
① `sp_bom_quote.ctId`(migration `20260729210000`) ② 템플릿 상품 `sp-bom-parts` 시드
③ `POST /api/bom/quotes/:id/order`(`lib/bom-order.ts` — 게이트·재담기 시 금액/옵션 행
동기화·`ct_qty=1`) ④ 고객 [주문하기](/app/bom 상세 회신 박스 + 견적관리 BOM 탭)
⑤ 파생 표시 — `orderState`(none|cart|ordered|canceled)를 `BomQuoteSummary` 로 승격(고객·관리자
목록 batch 파생) + 관리자 상세 `orderInfo`(od 헤더 — ⑧ 결제 판정) + 타임라인
`smartbomStepOf(status, orderState, isPaid)` ⑥ 검증 — **주문 API E2E 17케이스 ALL PASS**
(게이트 NOT_CONFIRMED/NOT_ANSWERED·비소유 404·g5 카트 행 실검증(ct_qty=1·66,000=60,000×1.1)·
재사용·확정가 변경 동기화·ordered 파생·ALREADY_ORDERED), vitest 557 회귀 green.

**견적관리 통합(D17, 2026-07-30 — 탭안을 단일 통합 목록으로 대체)**: `/shop/quotes` 는
PCB·부품 BOM 을 **한 리스트**에 유형 배지로 섞어 보여주고 상단 필터([전체]·[PCB]·
[부품 BOM])로 거른다. 체크 선택 → [바로 주문]은 **같은 유형끼리만**(혼합 선택 시 안내) —
PCB 는 기존 `/api/pcb-projects/order`, BOM 은 **배치 API `POST /api/bom/quotes/order`**
(거버 미러: 견적별 카트 1행 담기·재사용, 실패 건은 failed 로 보고하고 진행, ct_select
일괄 → orderform 직행). 삭제 툴바는 PCB 전용(BOM 삭제는 /app/bom 담당). `#bom` 해시 =
부품 필터 딥링크. BOM 행 단건 [주문하기]는 체크+바로 주문 문법으로 통일하며 제거
(/app/bom 상세의 단건 주문은 유지).

### 6.1 협력사 발주 — D18 (2026-07-30 확정)

| # | 결정 | 근거 |
|---|------|------|
| D18-1 | 발주서 단위 = **Case × 협력사 1건**(`sp_bom_po`+`sp_bom_po_item`, UK(quoteId,partnerId)) | RFQ 와 동일 문법 — 협력사가 받는 문서 축이 같다 |
| D18-2 | 발주서 = **박제 문서**(생성 시점의 MPN·수량·단가 스냅샷, 이후 견적 변경과 무관·불변) | snapshot-freeze — 정산·감사 근거 |
| D18-3 | 대상 = included 행 중 **협력사 회신 선정 행**(selectedRfqItemId 보유)만 협력사별 집계. 공급사/카탈로그 선정 행은 발주서 미생성 — 생성 모달에 "외부 구매 목록"으로 요약만(자동화 후속) | 공급사 발주 자동화(Mouser 카트·DigiKey 리스트)는 별도 단계 |
| D18-4 | 게이트 = **결제 확인(od isPaid) 후 발주** | 미결제 선발주 실수 방지 — 급하면 입금확인 먼저 |
| D18-5 | 상태 = `issued → confirmed(협력사 확인) → closed(관리자 마감)`. **issued(미확인)만 삭제 가능**, confirmed 는 불가(협력사가 이미 봄) | 상태 최소 + 재발행 = 미확인 삭제 후 재생성 |
| D18-6 | 단가 = 선정 박제 단가(회신가) × orderQty, KRW 정수 합계, **VAT 별도**(협력사 B2B) | 선정 스냅샷이 단일 진실 |
| D18-7 | **타임라인 순서 조정: ⑦ 결제 → ⑧ 파트너 발주**(시안은 발주→결제였으나 우리 프로세스는 결제 확인 후 발주 — 파생 표시라 라벨 스왑) | stepOf: isPaid→7, 발주 존재→8 |
| D18-8 | 포털에 "받은 발주" 추가(목록·상세·[발주 확인]) + 발행 시 메일 알림 | RFQ 포털과 같은 문법 |

**✅ 구현 완료(2026-07-30)**: migration `20260730100000_add_bom_po`, 계약 `bom-po.ts`
(+`AdminBomQuoteSummary.poCount`), `lib/bom-po.ts`(집계 `collectPoDraftGroups`·생성
`createBomPos` all-or-nothing tx), `admin-bom-pos.ts`(목록/생성+메일/발행 취소/마감),
`partner-pos.ts`(포털 목록/상세/확인), Case 상세 `BomPoPanel`+`BomPoCreateModal`(협력사
그룹 미리보기+외부 구매 요약), 진행현황 "발주 전" 배지·⑧ 파생, 포털 "받은 발주" 섹션
+`PartnerPoDetail`. 검증: **발주 E2E 17케이스 ALL PASS**(NOT_PAID 게이트·NO_ELIGIBLE_ROWS·
스냅샷 금액·중복 발행 거부·poCount·메일·포털 확인·confirmed 삭제 거부·마감·타조직 404),
vitest 557 green.

### 6.2 스마트 BOM 주문·결제 메뉴 — D19 (2026-07-30 확정)

- **주문 축 화면 신설**(`/admin/smartbom/orders`, 메뉴명 "주문·결제" — 시안 명칭): D17 배치
  주문으로 **주문:Case = 1:N** 이 되어 Case 축(진행현황)과 별도의 주문 축 워크큐가 필요하다.
  입금확인 같은 주문 단위 업무를 Case 축 화면에 얹으면 배치 주문에서 파탄.
- **데이터 = 전부 파생**: `sp_bom_quote.ctId → g5_shop_cart(od_id) → g5_shop_order 헤더`
  batch 조회로 BOM 주문만 수집, Case 칩(연결 견적 N개)·poCount 와 결합. 저장 없음.
- **워크큐 탭**: 전체 · 입금 대기(od_status='주문') · 발주 대기(결제완료 + 발주서 없는
  Case 존재) · 완료(그 외). 메뉴 배지 = 입금 대기 수.
- **액션 최소주의(1차)**: [입금확인]은 기존 `PATCH /api/admin/orders/status`(target='입금',
  코어 미러 전이 + 알림 브리지)를 **그대로 재사용** — 화면은 두 곳(통합 주문내역·여기)이지만
  조작 경로는 하나라 정합 안전. 결제 승인 취소·환불과 복잡한 주문 편집은 통합 관리에 남기고,
  미입금 BOM 부분취소·재주문은 D30에서 주문 축에 추가했다. 배송은 D21/D30의 활성 Case 규칙을 쓴다.

**✅ 구현 완료(2026-07-30)**: g5 batch 헬퍼(`getCartOrderLinks`·`getOrderHeadersLite` —
read-only, ⑫ 연장), 계약 `bom-orders.ts`, `admin-bom-orders.ts` 파생 목록(메모리 페이지
네이션 — 규모 커지면 커서 재설계 주석), `AdminSmartbomOrders.vue`(워크큐 4탭·Case 칩·
[입금확인]=기존 전이 API·[통합 주문내역 →] 위임 링크), 메뉴 "주문·결제"+**입금 대기
배지**(60s 갱신, badge 시스템 다중 소스화). 검증: **E2E 10케이스 ALL PASS**(배치 주문
그룹핑=주문 1건·Case 칩 2개·poCount 파생·입금 대기 counts/탭·입금확인 전이 후 수납/미수
반전·발주 대기 탭 이동·Case isPaid 파생), vitest 557 green.

### 6.3 외부공급사 발주 자동화 — D20 (2026-07-30 확정)

- **범위 = "카트/리스트까지"**(레거시 최종형 승계 — Mouser 실주문 코드는 레거시도 보존만·
  미호출): Mouser = 카트 담기(`POST /api/v1/cart/items/insert`, **주문 API 키는 검색 키와
  별개** — 레거시 xpse yaml 에서 승계, `.env MOUSER_ORDER_API_KEY`), DigiKey = third-party
  리스트(`POST digikey.com/mylists/api/thirdparty` — **무인증**, single-use URL). 실결제는
  구매담당이 공급사 사이트에서.
- **실행 주체 = sp-node 직접**: 두 API 모두 판단 없는 실행 1콜이고 Mouser 주문 키가 검색
  키와 별개라 sp-engine 재사용 이점이 없음(판단=엔진 경계 무관, 형제 리포 수정 회피).
- **공급사 발주도 발주서(sp_bom_po)로 기록**: 시드 조직(digikey/mouser 파트너 행)에 발행,
  `externalRef Json`(실행 결과 박제 — cartKey/singleUseUrl/실패)과 행 `supplierSku` 추가.
  같은 워크큐·감사·타임라인에 자동 합류. 공급사 확인(confirmed)은 구매담당 내부 액션.
- **발주서 생성(tx)과 외부 실행을 분리**: 생성 직후 자동 실행하되 실패해도 발주서는 유효 —
  패널에서 [재시도]. DigiKey single-use URL 은 1회용이라 [재발급] 제공.
- 1차 자동 대상 = mouser·digikey 만. 기타 공급사(unikeyic 등)는 발주서만 생성(수동 진행),
  파트너 조직에 매핑 안 되는 supplier(제조사 카탈로그 등)는 대상 외로 안내.

**✅ 구현 완료(2026-07-30)**: migration `20260730150000_add_bom_po_external`
(`externalRef Json`·행 `supplierSku`), `lib/supplier-order.ts`(Mouser cart insert /
DigiKey third-party), 집계 확장(`collectPoDraftGroups` — 공급사 구매 조건 선정 행을
supplierCode→파트너 조직으로 그룹, house·미매핑 제외, 단가=unitPriceKrw 박제),
`executeExternalPo`(생성 직후 자동 실행 + `POST …/pos/:poId/external` 재시도/재발급),
생성 모달 공급사 그룹("발행 시 자동 실행"/"수동 진행" 뱃지·SKU 없음 표시), 패널
externalRef 표시(Mouser 카트 확인 링크·DigiKey 1회용 리스트 열기+재발급·실패 재시도).
검증: **E2E 8케이스 ALL PASS — 실 API 포함**(Mouser 실카트 담김 cartKey·KRW 합계
1,498 정확, DigiKey single-use URL 실발급, 재실행 갱신, 협력사 발주 NOT_AUTOMATED
가드), vitest 557 green. Mouser 주문 키는 레거시 xpse yaml 에서 `.env` 로 승계(미커밋).

### 6.4 3차 물류 — D21 (2026-07-30 확정, 사용자 결정 4건 반영)

| # | 결정 | 근거 |
|---|------|------|
| D21-1 | **경량 선적 모델로 시작**: `sp_bom_shipment` 별도 테이블, 1차는 발주서당 1건(poId UNIQUE) | 사용자: "지금은 발주서 단위, 나중에 부분 입고·발송 가능한지 검토" — **확장 경로 검증됨**: D13(발주 스키마에 선적 참조 금지) 덕에 ①부분 입고 = poId UNIQUE 해제 + 발주 행 배정(레거시 ship_qty 방식)으로 발주서 무변경 확장 ②선적 그룹 = shipmentGroupId 추가(레거시 동일) ③부분 고객 발송 = 영카트 주문이 1건이라 자체 배송 문서 신설이 필요(가장 큰 확장 — 그때 결정) |
| D21-2 | 검수(⑩) = **[입고 확인] + 편차 메모**(receivedAt·receivedNote) — 행별 수량 대사는 안 함 | 실무 부담 최소 |
| D21-3 | 고객 배송(⑪)·완료(⑫) = **영카트 재사용** — 주문·결제 화면에 [배송 처리(송장)]·[완료] 추가(기존 전이 API·알림), 상태는 od 파생 | 추가 모델 없음, 고객은 주문내역 조회 |
| D21-4 | 해외 구간 = **국제 6단계 풀 추적**(레거시 명칭 승계: 선적 준비→선적 요청→선적→국내도착→통관→완료), 국내 3단계(배송 준비→배송 중→입고 완료). 모드는 생성 시 협력사 국가에서 서버가 결정해 박제(D28 정정) | 사용자 선택(권장 2이벤트 대신 풀 추적) |
| D21-5 | 상태는 영문 코드 사전 + 한글 라벨(D10 관례 — 레거시 한글 리터럴 승계 안 함) | preparing→requested→shipped→arrived→customs→done / preparing→shipping→delivered |
| D21-6 | 협력사 포털에 **[발송 처리]**(carrier·송장 입력 — 선적 생성·발송 단계 진입)만 1차 제공, 중간 단계 전이·입고 확인은 관리자 | 송장의 원 주인은 협력사 — 최소로 열고 나머지는 후속 |
| D21-7 | 타임라인: ⑨ 선적 = 선적 존재, ⑩ 검수 = 전 발주 입고 확인, ⑪ 배송 = od '배송', ⑫ 완료 = od '완료' — 전부 파생. 별도 "입고·배송" 메뉴는 물량 생기면 후속(1차는 Case 상세+주문·결제로 커버) | 파생 표시 원칙 유지 |

**후속(범위 밖)**: 부분 입고·선적 그룹·부분 고객 발송(D21-1 확장 경로), 협력사 포털
중간 단계 전이(→ **D22 로 구현됨**, §6.5), 상업송장 생성기(레거시 invoice_data).

**✅ 구현 완료 (2026-07-30)**

- 모델: `sp_bom_shipment`(poId UNIQUE·quoteId 인덱스, mode/status/carrier/trackingNumber/
  trackingUrl/shippedAt/receivedAt/receivedNote/completedAt) — migration `20260730180000`.
- 계약(bom-po.ts): 모드·상태 사전(INTL 6/DOMESTIC 3, 국내 preparing 라벨='배송 준비'),
  `BomShipmentView`, 관리자 upsert/receive body, 포털 `PartnerPoShipBody`;
  `AdminBomPoView.shipment`·`PartnerPoDetail.shipment`(pick)·quote/orders 요약에 `poReceivedCount`.
- 서버(lib/bom-po.ts): `upsertShipment`(mode 생성 시 박제 — 기존 선적>협력사 국가(KR=국내),
  상태 모드 정합 409 INVALID_STATUS, shippedAt 최초 발송 진입 박제·completedAt 최종 단계
  이탈 시 해제), `receiveShipment`(선적 없어도 생성 — 시스템 밖 수령, 최종 단계 마감+
  receivedAt+편차 메모), `partnerShipPo`(소유 검증 → 발송 단계 진입).
  라우트: 관리자 `PUT …/pos/:poId/shipment`·`POST …/shipment/receive`, 포털 `POST /partner/pos/:poId/ship`.
- 화면: Case 상세 발주 패널에 "선적·입고" 열+[선적 관리] 모달(모드 잠금 표시·입고 확인 섹션),
  포털 발주 상세에 발송 정보+발송 처리 폼, 주문·결제에 [배송 처리(송장 다이얼로그·미입고 경고)]
  ·[구매확정]·Case 칩 "입고 완료 / 입고 n/m" 배지. 타임라인 ⑨~⑫ 파생(`smartbomStepOf` derived).
- **D21-3 구현 정정**: 고객 배송·완료 전이는 일괄 전이 API가 아니라 **임의 상태 변경
  (`PATCH /orders/:odId/force-status`)** 사용 — 주문 전이가 PCB 제작 7단계 선형 체인
  (준비→가격확인→…→생산완료→배송)으로 강제되어 있어 부품 주문은 제작 단계를 밟지 않고
  배송으로 직행해야 하기 때문(운송장 반영·재고 앵커는 force-status 가 코어 정상 분기 그대로
  수행). 이 경로는 코어 관례상 **알림 미발송** — 다이얼로그에 명시, 배송 안내가 필요하면
  통합 주문내역(선형 전이+알림 브리지)에서.
- 검증: contract/api/web typecheck·lint green, vitest 557 green, E2E 18케이스 ALL PASS
  (기본 모드·모드 정합 409·mode 박제·shippedAt 유지·completedAt 해제·포털 발송·소유권 404·
  입고 확인(메모/선적 無 생성)·목록 poReceivedCount 집계·bom-orders 케이스 집계·
  force-status 배송(송장 g5 박제)·완료·주문 축 반영).

### 6.5 선적 핑퐁 워크플로우 — D22 (2026-07-31 확정·구현, 레거시 절차 승계)

사용자 결정: "레거시했던 절차대로" + 4건(핑퐁 알림=메일 추가 / 관리자 수신처=영카트
운영자 메일(de_admin_info_email) 승격 / 상업송장 생성기=후속 분리 / 협력사 참여 범위=
레거시 그대로). 레거시 실측 정본: sp-smartbom-web `Shipment.types.ts`(fieldsForTransition·
actorForStatus)·`ShipmentPanel.vue`·doc/shipment*.md.

| # | 결정 | 근거 |
|---|------|------|
| D22-1 | **단계별 진입 주체 승계**(actorForStatus 미러): 국제 — 선적요청=협력사(출고예정일+Invoice 필수)·선적=관리자(AWB+송장)·국내도착=~~협력사(클릭만)~~ **관리자(08-02 정정 ↓)**·통관/완료=관리자 / 국내 — 배송 중=협력사(택배사+송장 필수)·입고 완료=관리자 전용 입고 확인(D28 정정). 사전은 api-contract `BOM_SHIPMENT_ACTORS`+`bomShipmentNextStatus/PrevStatus/ActorOf/StatusLabel`(서버·프론트 공용) | 레거시 절차를 국내 실무에 맞게 정정 |
| D22-2 | **서버 인가 신설**(레거시 취약점 교정 — 레거시는 프론트만 검증, 자기 doc에 "우회 취약점" 명기): 협력사 advance=다음 단계 주체 PARTNER 검증+단계별 필수(MISSING_SHIP_DATE/MISSING_INVOICE_FILE/MISSING_TRACKING), revert=현 단계 진입 주체 PARTNER(직전에 자기가 진행)만 1단계(입력값·첨부 유지). 관리자는 upsert 로 전 단계 임의 조작 유지(레거시도 사실상 동일) — AWB 필수는 관리자에겐 모달 경고로만 | 절차는 승계, 결함은 교정 |
| D22-3 | **첨부 = 기존 sp_file 폴리모픽 재사용**: refType='sp_bom_shipment'·fileType invoice/airwaybill·uploadedBy ADMIN/PARTNER(예약 컬럼 첫 사용)·종류별 1건(재업로드=교체, 새 실파일 성공 후 구 파일 정리)·파일서버 serviceType 'bom_shipment'(env BOM_SHIPMENT_FILE_SERVICE_TYPE, 레거시 버킷명 승계). 다운로드=권한 프록시 스트림(관리자·소유 협력사만 — 레거시 익명 pathToken 노출 교정). **D28에서 Invoice/AWB는 국외 전용으로 정정** | 인프라 관례 재사용 |
| D22-4 | **알림 메일 양방향 신설**(레거시엔 없음 — 폴링 배지뿐이라 멈춤): 협력사 전이→관리자(de_admin_info_email, Case CTA), 관리자 전이로 협력사 차례 도래→협력사(contactEmail, 포털 CTA), 입고 확인→협력사 통지(편차 메모 동봉). rfq-email.ts 셸 재사용, 비차단 | 핑퐁은 상대가 알아야 흐른다 |
| D22-5 | 당시 Case ID는 미승계했으나, **2026-08-19 D40에서 PCB형 샘플피씨비 운송 분기를 BOM에도 승계**했다. 상업송장 생성기(자동 초안+PDF/엑셀)는 D23에서 구현. | 후속 사용자 결정으로 대체(D40) |
| D22-6 | sp_bom_shipment += `shipDate`(출고예정일, UTC 자정 저장 — KST 자정 저장 시 ISO 직렬화에서 하루 밀리는 함정 실측) — migration `20260731090000` | 최소 스키마 |
| D22-7 | 국제 발송이 입고 확인됐거나 최종 `done`에 도달하면 Invoice/AWB 첨부·삭제·교체와 Commercial Invoice 저장·엑셀 생성을 잠근다. 화면은 다운로드만 제공하고 서버도 `SHIPMENT_DOCUMENTS_LOCKED` 409로 재검증한다. | 완료 거래 증빙의 사후 변조 방지 |

**D22-1 정정(2026-08-02) — 국내도착 주체 협력사→관리자**: "협력사가 계속 (도착
추적을) 확인해야 하는 게 부자연스럽다"(사용자). 국제 운송 계약 주체=샘플피씨비
(운송 수배·AWB 발급 모두 관리자)라 도착 정보도 관리자에게 먼저 오는데, 손 떠난
화물의 추적 의무를 협력사에게 지우던 레거시 절차는 승계 가치가 없었다.
`BOM_SHIPMENT_ACTORS.international.arrived: 'ADMIN'` 한 줄 정정 — 서버 인가·내
차례(myTurn)·adminPending 배지·메일 방향·양쪽 화면이 전부 사전 파생이라 자동
반영. 효과: 협력사의 국제 핑퐁은 **선적 요청 한 번으로 끝**(이후 지켜보기만),
관리자는 선적→도착→통관→완료 연속 차례(임의 조작 우회 대신 정식 차례). 운송사
API 도착 자동 감지는 후속 백로그.

**✅ 구현 완료 (2026-07-31)**: 계약(ACTORS 사전·헬퍼·파일 메타·advance body·뷰 확장) /
서버 lib(advance/revert/ensure/파일 save·delete·download·배치 로드) / 라우트(포털
advance·revert·files 3종 + 관리자 files 3종·PUT 알림·receive 통지) / 프론트(포털 상세 =
선적 진행 카드: 스텝 바·내 차례 폼·첨부·되돌리기, 관리자 모달 += 출고예정일·서류 섹션·AWB
경고). 구 `POST /partner/pos/:poId/ship` 은 advance 로 대체(제거). 검증: typecheck·lint·
vitest 557 green, D22 E2E 25케이스 ALL PASS(필수 게이트 2·실 파일서버 업로드/다운로드/
권한 404/삭제·Mailpit 실메일 3종·되돌리기 주체 규칙·국내 흐름), D21 E2E 재정렬 후 회귀 green.

**D22 후속 개선(같은 날) — 관리자 인지 장치 + 모달 핑퐁 위계**: ①메뉴 배지 — 진행현황
메뉴에 "관리자 차례 선적 수"(counts.shipmentPending, badge 소스 `bomShipmentPending` —
D19 입금 대기 배지와 같은 다중 소스 구조) ②Case 목록 행 "선적 처리 필요" 칩
(summary.shipmentAdminPending) — 판정=`isShipmentAdminPending`(다음 단계 주체 ADMIN ∧
검수 전, lib/bom-po `loadShipmentAdminPending` 전역 1스캔) ③선적 모달 — 상단에 "다음
단계: {라벨} — 누구 차례" 안내 + 관리자 차례면 [진행] 주 버튼(선적 진입 시 AWB 부재
confirm), 협력사 차례면 대기 안내 ④입고 확인 위계 — 도착 단계(국제 arrived·국내
shipping) 전엔 흐림+amber 경고("시스템 밖 수령 예외용")+confirm 경고문(조기 입고 확인
기능 자체는 D21-2 유스케이스로 보존). 배지 파생 E2E 5케이스 ALL PASS(없음/requested=
관리자 차례/shipped=협력사 차례 제외/customs/입고 후 제외).

**D22 후속 개선 2 — 협력사 인지 장치(같은 날)**: 갭 = 포털 발주 목록에 선적 정보가 없어
"선적 요청해야 하는 발주"가 구분 안 됨 + **선적 첫 단계(선적 요청)는 협력사가 시작하는
것이라 트리거할 관리자 전이가 없어 메일도 안 옴**. 반영: ①`PartnerPoListItem` +=
shipmentMode/Status(문서 없으면 국가 기본 모드+preparing)·shipmentReceived·
**shipmentMyTurn**(판정 = 발주 확인(issued 아님) ∧ 검수 전 ∧ 다음 단계 주체 PARTNER —
관리자 배지 판정의 협력사 미러, 선적 문서 없어도 첫 전이는 협력사 몫으로 true)
②포털 목록 — "받은 발주 (n · 처리 필요 m)" 헤더, 내 차례 행 상단 정렬+파란 테두리+
"{다음 단계} 필요" 칩+[진행하기] 버튼, 진행 중 선적 요약("선적 {단계}"/"입고 완료")
③발주 발행 메일에 "확인 후 선적 진행(해외는 Invoice 첨부+선적 요청)까지" 안내 한 줄
(첫 단계 메일 갭 보완). 협력사 인지 E2E 5케이스 ALL PASS(issued=확인 우선 false/
confirmed+문서 없음 true/shipped→국내도착 차례 true/customs false/입고 후 false).
④Case 상세 발주 패널(BomPoPanel)에도 동일 판정 적용 — 관리자 차례 행은 상태 파란
볼드+"{다음 단계} 처리 필요" 칩+[선적 관리] solid 버튼, 협력사 차례 행은 "협력사 차례"
회색 힌트, 헤더에 "선적 처리 필요 k" 카운트(사용자 실화면 검수 피드백 — 목록·배지·모달만
있고 정작 상세 패널 행에 신호가 없던 갭).

### 6.6 상업송장 생성기 — D23 (2026-07-31 확정·구현)

사용자 결정 3건: 생성 형식=**PDF+엑셀 둘 다**(레거시 동일) / 사용 주체=**협력사+관리자**
(레거시는 협력사 전용 — 관리자 대리 작성 운영 패턴에 맞게 확대) / 금액·통화=**자유 편집**
(초안은 KRW 발주가 그대로, 통화·단가 수동 — 자동 환산 안 함).

| # | 결정 | 근거 |
|---|------|------|
| D23-1 | 편집본 영속 = `sp_bom_shipment.invoiceData Json`(레거시 invoice_data 미러) — 다음 열기 프리필, 협력사·관리자가 같은 편집본 공유 | migration `20260731150000` |
| D23-2 | 자동 초안: 품목=발주 스냅샷 행(MPN+제조사·수량·단가 — 레거시 PCB 1행과 달리 다행), 수하인=영카트 사업자정보(레거시 거점 하드코딩 제거), 발송인=협력사 기준정보(주소는 직접 입력→저장본 재활용), Invoice No=`SPB-{poId}-{shipmentId}`, 날짜=오늘 KST | 레거시보다 자동화 폭 확대 |
| D23-3 | **fresh 재조립** — `GET …/invoice?fresh=true` 로 저장본 무시하고 발주 데이터 재조립(모달 [발주 데이터로 다시 채우기]). 레거시 "저장본이 자동조립을 영원히 가림" 함정 교정 | 레거시 doc 명기 함정 |
| D23-4 | PDF=프론트 html2canvas-pro+jspdf(레거시 방식 — 미리보기 DOM 캡처·A4 분할·지연 로딩 청크) → **Invoice 자동 첨부**(D22 파일 라우트 재사용) / 엑셀=서버 exceljs(레거시 POI 레이아웃 이식 — 영·简中 병기 통관 양식) → **다운로드**(첨부 슬롯은 PDF 몫 — 레거시는 둘 다 첨부였으나 종류별 1건 모델에 맞게 단순화) | 스택 재사용 |
| D23-5 | 국제 모드 전용 노출(국내 거래명세서는 별개 서식 — §6.18 D27로 구현), HS CODE·중량·주소는 직접 입력(레거시 동일), qty 는 문자열("1 SET" 표기 허용) | 레거시 승계 |
| D23-6 | 엑셀 POST 는 편집본 저장을 겸한다(레거시 POST xlsx 미러) — shared 에 `apiSendBlob`(JSON→Blob) 신설 | 관례 확장 |

**✅ 구현 완료 (2026-07-31)**: 계약 BomInvoiceItem/Data·Draft 응답 / lib/bom-invoice.ts
(초안 조립·저장·exceljs 렌더) / 라우트 — 포털·관리자 각 3종(GET draft(fresh)/PUT save/
POST xlsx) / 프론트 — 공용 InvoiceEditorModal(편집 폼+흰 문서 미리보기+PDF 생성·첨부+
엑셀 다운로드+다시 채우기, API 콜백 주입) + 포털 선적 카드·관리자 선적 모달의 Invoice
행 [🧾 생성](국제만). 검증: typecheck·lint·vitest 557 green, E2E 11케이스 ALL PASS
(초안 자동 채움 3·저장/프리필·fresh 재조립·저장본 보존·관리자 공유·xlsx 바이너리(PK
매직·8KB)·저장 겸행·타 조직 404). PDF 생성은 브라우저 산물이라 화면 검수로 확인.

**§6.6 정정(2026-08-02) — 초안 품목=선적(묶음) 단위**: D23 이 선적 그룹(§6.10)보다
먼저 구현돼 buildInvoiceDraft 가 발주서 1건의 items 만 조립 — 묶음 발송에서 나머지
발주서 품목·금액이 통째로 빠지던 결함(실측: 4건 묶음 28행 중 1행만). 교정: 선적이
있으면 조인(sp_bom_shipment_po) 소속 발주서 전체의 스냅샷을 합산(담은 순, 같은
협력사 묶음이라 발송인 정보는 그대로). 저장 편집본 우선 규칙은 불변 — 기존 저장본
선적은 [다시 채우기](fresh)로 재조립해야 전체 품목이 반영된다. E2E 4케이스(묶음
fresh=전체 28행·합계/비-fresh=저장본 유지) ALL PASS.

### 6.7 고객 회신 알림 메일 (2026-07-31 — 백로그 회수)

인지 장치의 마지막 조각: 관리자(배지·칩)·협력사(칩·메일)는 있는데 **고객만 접속해야
회신 여부를 알 수 있었다**. 관리자 완료 창의 이메일 체크박스는 기본 선택이며, 선택한 경우
견적이 `answered` 로 전이된 뒤 발송한다. 관리자가 해제하면 상태만 확정하고 메일은 보내지 않는다.
수신처 기본값 = `g5_member.mb_email`. 완료·재발송 확인창은 실제 주소를 표시하고 관리자가 이번
발송에만 쓸 주소로 수정할 수 있다. 수정값은 `g5_member`를 갱신하지 않는다. 게이트 = 코어 회원
알림 설정(`cf_email_use` — 운영이 메일을 꺼두면 존중, `getNotifyConfig()`). SMTP 실패도 확정
상태를 되돌리지 않고 화면에 전달 결과를 명시한다. `answered|closed`에서는 상태·`answeredAt`을
바꾸지 않는 전용 재발송 명령 `POST /api/admin/bom-quotes/:id/answer-email`을 제공한다.
내용은 확정가 유무로 분기: 있으면 금액+[견적 확인하고 주문하기](D16 게이트와 정합),
없으면 [회신 내용 확인하기]. CTA `/app/bom/{quoteId}`. E2E 5케이스 ALL PASS
(Mailpit 실수신·재저장 미발송·확정가 분기·게이트 미발송).

**§6.7 정정(2026-08-06) — 고객 회신 확정을 별도 업무 명령으로 분리**: 일반 PATCH는
`answered`를 거부하고 `reviewing` 상태에서만 `POST /api/admin/bom-quotes/:id/complete`가
품목 확인 상태와 낙관적 버전을 다시 검사한다. 따라서 요청 접수에서 고객 회신 확정으로 건너뛸 수
없으며, 확정 직전 저장 값과 이메일 발송 선택이 하나의 관리자 의사결정으로 묶인다. 관리자 화면은
`answered`를 **고객 확인 대기**, `closed`를 **마감**으로 표시한다. `answered → closed`는 기본
완료 순서가 아니라 더 진행하지 않는 견적의 신규 주문만 닫는 보조 작업이므로 **추가 작업 → 견적
마감**으로 분리하고, 주문·결제·발주·배송 완료가 아님을 확인창에서 고지한다.

### 6.8 견적서 열람·인쇄 (2026-07-31 — 백로그 회수)

> **2027-01-01 모양 변경** — Figma 「BOM 견적서」(2482:39281)로 다시 그렸다. 제목 「BOM 견적서」, 수신 5칸(회사명 · 부서 · 이름 · 연락처 ·
> 이메일 — `BomQuotePrint` 에 `customerCompany` · `customerPhone` · `customerEmail` 추가), 여러 쪽이면 쪽마다 여백 · 쪽 번호.
> 시안과 다르게 둔 것은 `docs/FIGMA_PAGES.md`. 아래의 금액 · 유효기간 규칙은 그대로다.

거버 견적서 관례(EstimateSheet/EstimateModal — A4·직인 stamp.jpg·`window.print()`+인쇄
전역 스타일 주입, 브라우저 인쇄에서 PDF 저장 가능) **동형**의 BOM판. 유효기간은 표기
안 함(사용자 결정 — 대신 "시세 변동" 일반 안내문 한 줄).

- 문서: 견적번호=CASE-B 파생 채번·발행일=answeredAt, 수신(고객명 수기 초기화)/공급자
  (영카트 사업자정보+직인), 품목표=included·활성 시트 행(선정 구매 조건 KRW 단가 스냅샷,
  미선정 '—')과 MPN 셀의 참고 이미지, 합계=부품 합계+운송료+관리비=
  **공급가액→부가세(10%)→합계**(D16 주문
  결제액 확정가×1.1 과 일치 — "견적서 합계=실결제액"), 회신 메모·결제계좌.
- 담당자: 관리자 `BOM 견적` 설정의 전용 담당자명·이메일을 고객·관리자 BOM 견적서에만 적용한다.
  두 값이 모두 비어 있으면 영카트 사업자정보의 정보관리책임자를 폴백으로 사용한다. 전용 값은
  `sp_config.bom_estimate_contact` JSON에 저장해 DB 마이그레이션 없이 역할을 분리하며, 회사·대표·
  주소·전화·계좌와 PCB 견적·주문 문서·협력사 메일의 담당자는 변경하지 않는다.
- 서버: 공용 `toBomQuotePrintDto`(합계는 저장 스냅샷 그대로 — 화면·문서 일치),
  이미지 원천은 선정 카탈로그→선정 후보→검증된 정확 일치 후보 순서이며 그 밖의 추측 이미지는
  반환하지 않는다. 이미지 URL은 표시 전용 nullable 계약이라 DB 마이그레이션은 없다.
  관리자 `GET /api/admin/bom-quotes/:id/print`(상태 무관 — 확정 전이면 예상값+**"가안"
  표기**), 고객 `GET /api/bom/quotes/:id/print`(**고객 회신 확정+확정가 시만** — 주문 게이트와
  동일 조건, 미충족·타인은 404 은닉).
- 화면: 공용 BomEstimateSheet/BomEstimateModal(components/smartbom, 로더 콜백 주입) —
  관리자 Case 상세 헤더와 고객 회신 확정 확인창의 [견적서 미리보기]에서 확정 전 **가안**을 확인하고,
  고객 /app/bom/:id 회신 박스 [🧾 견적서 보기·인쇄]는 고객 회신 확정 후에만 표시한다
  (canViewEstimate 조건부). 검토 중 저장한 `confirmed*`·`answerNote`도 고객 상세·목록 DTO에서
  숨겨 완료 전 초안이 새지 않게 한다. 미리보기는 11mm 이미지를 기본 표시하고, 인쇄 도구의
  [부품 이미지 포함]으로 이미지 없는 압축 문서를 선택할 수 있다. 인쇄는 외부 이미지의 로드·실패를
  최대 2.5초 기다린 뒤 진행하며 행 중간 페이지 분할을 피한다.
- 검증: typecheck·lint·vitest 557 green, E2E 9케이스 ALL PASS(관리자 DTO 정합·고객
  200·타인 404·확정가 해제 시 고객 404/관리자 가안·회신 전 상태 게이트).

### 6.9 매직링크 무로그인 회신 (2026-07-31 — D11 후속 회수)

개념: **메일함 소유 = 신원**(RFQ 를 그 조직의 공식 이메일로 보내는 신뢰를 인증에 재사용),
권한은 **그 RFQ 1건의 회신 스코프**로 축소한 교환. 회원가입·계정 연결·로그인이 전부
불필요해져 신규(해외) 협력사도 메일만으로 회신한다 — [대리 입력]으로 우회하던 갭 해소.
범위 결정: 매직링크만(외화 회신은 별도), 메일 주 버튼 = 매직링크(포털은 보조 링크).

- 토큰: `sp_bom_rfq.magicToken`(256bit 랜덤 hex, UNIQUE) + `magicTokenAt` — **발송 시
  자동 발급**(diffSendRfqs), 무효 = 불일치 · 재발급 회전 · 발급 30일 경과. 저장형인
  이유 = 유출 시 [재발급]으로 즉시 끊기 위함(서명형은 회수 불가).
- 무인증 라우트 `GET/PUT /api/rfq-reply/:token` — GET 은 마감돼도 열람 허용(상태를
  화면이 설명), PUT 만 RFQ_CLOSED 409. 상세 DTO 는 포털 것 재사용(고객 정보 없음 보장).
- 공개 페이지 `/app/rfq-reply/:token`(가드 없는 라우트, 독립 경량 셸) — 회신 폼은
  포털·대리 입력과 같은 RfqReplyForm(저장 경로 saveRfqReply 까지 단일). 저장 후에도
  마감 전까지 같은 링크로 재수정.
- 관리자: RFQ 패널 행 [링크 복사](origin 기준 조립·clipboard)/[재발급](confirm — 구
  토큰 즉시 무효, 발급 전 구 데이터 소급 발급 겸용). 메일 CTA: [가입 없이 바로
  회신하기] 주 버튼 + 30일 유효·외부 공유 자제 안내 + 포털 로그인 보조 링크.
- 검증: typecheck·lint·vitest 557 green, E2E 12케이스 ALL PASS(발급 64hex·Mailpit
  메일 CTA·무인증 GET/PUT·관리자 파생 반영·마감 GET 허용/PUT 409·재발급 회전(구 404/
  신 200)·30일 만료 404·무작위 404).

### 6.10 선적 그룹 — 여러 발주서 한 물류 묶기 (2026-08-01 — D21-1 확장 회수)

문제: 한 협력사가 **여러 Case 의 발주서**를 받아 실물은 한 박스로 보내는데(같은 Case
안에서는 협력사당 발주서 1장이라 묶음 수요는 반드시 Case 를 가로지른다), 시스템은
발주서마다 선적을 따로 요구했다(서류 N번·핑퐁 N번·검수 N번). 레거시는 전용 "선적
그룹 보드"(그룹/선적/배정 3층)로 풀었지만 협력사 학습 부담이 컸다 — 사용자 우려에
대한 답으로 **보드 자체를 없애고 발송 시점에 묶는다**.

- UX: 발주서 상세의 최초 발송 전이(선적 요청/배송 중) 폼에 **"함께 발송할 발주서"
  체크 리스트**(같은 협력사·미소속·발주 확인된 것) — 체크하고 진행하면 선적 1건에
  N건 연결. 이후 서류·핑퐁·입고 확인 전부 1번. 새 화면 0개.
- 모델: `sp_bom_shipment_po` 조인(선적:발주서=1:N, poId UNIQUE=발주서는 최대 1선적,
  발주서 스키마에 선적 참조를 넣지 않는 D13 은 조인이라 유지). 기존 `sp_bom_shipment.
  poId/quoteId` 는 **대표(생성 발주서) 의미로 잔존**(migration 이 기존 1:1 을 조인으로
  백필). 소속의 진실 = 조인 — 선적 해석(포털·관리자·파일·인보이스)을 전부 조인
  경유로 통일해 묶음의 어느 발주서로 접근해도 같은 선적을 조작한다.
- 파생 재작성(quoteId 단일 참조 해체): 관리자 차례 배지 byQuote = 소속 발주서들의
  quoteId 전부, 입고 발주서 수(quote 목록·주문 축 poReceivedCount) = 조인 기반
  `loadReceivedPoCounts`, 포털 목록 += `shipmentAttached`(후보 필터).
- 규칙: 묶기 = 최초 발송 전이에서만(`withPoIds` — 소유·미소속 서버 검증, 위반
  INVALID_GROUP_PO 409) / 제외 = 대표 불가(PRIMARY_PO)·발송 준비 단계만
  (NOT_PREPARING) — 협력사·관리자 동일 규칙 / 입고 확인 = 선적 단위(묶음 전체 일괄,
  발주서별 부분 입고는 D21-1 잔여 확장).
- 화면: 포털 상세 — 묶음 카드(목록·기준 표시·[묶음에서 제외])+체크 리스트+버튼에
  "(N건 묶음)" / 관리자 — 발주 패널 "📦 묶음 N건" 배지(hover 목록)·선적 모달 묶음
  목록+[제외].
- 검증: typecheck·lint·vitest 557 green, E2E 13케이스 ALL PASS(타 조직 묶기 409·
  3건 다중 Case 묶음·대표 표시·비대표 상세 공유(파일 포함)·선적 단위 입고→3개 Case
  poReceivedCount 동시 반영·NOT_PREPARING/PRIMARY_PO·비대표 제외·목록 attached·
  preparing 은 관리자 대기 아님), D22 핑퐁 25케이스 회귀 green(조인 전환 무결).

### 6.11 파트너 포털 재구성 — 작업 중심 홈 + [보내기] (2026-08-01, 사용자 피드백)

피드백: "포털을 완전히 바꾸는 게 좋겠다, '함께 발송할' 개념도 쓰기 어렵다". 진단 —
포털이 **문서(발주서) 중심**이라 발주서 상세에 확인·선적 6단계·서류·인보이스·묶음이
전부 쌓였고, 발송(박스 단위 행위)을 발주서 안에서 시키니 "함께 발송할"이라는 역방향
개념이 필요해진 것이 어색함의 뿌리. 재구성 원칙: **작업 중심 + 발송을 1급 개념으로**.

- 홈(/partner) = 오늘 할 일 카드 4개: 회신할 견적 / 확인할 발주 / **📦 보낼 물건**
  ([보내기]로) / 진행 중 발송(**내 차례 n건!** 강조). 아래에 해당 섹션들, 발주서·회신
  완료·완료 발송은 접힘(details) 보조 목록으로 강등.
- **[📦 보내기](/partner/ship)** — 순방향 플로우: ①담기(확인 완료·미담김 발주서를
  박스에 담듯 체크 — 1건이든 N건이든 같은 흐름, "묶음"은 특수 기능이 아니라 자연
  결과. **"함께 발송할" 역방향 개념 소멸**) ②만들어진 발송 카드에서 서류(인보이스
  🧾 만들기/첨부)+출고예정일 ③'선적 요청' 진행. 발송 준비 중(preparing) 박스는
  재진입 시 이어서.
- **PartnerShipmentCard**(공용) — 발송(박스) 단위 진행 카드: 담긴 발주서(빼기 포함)·
  단계 스텝·서류·내 차례 폼·되돌리기·검수 결과. 홈(진행 중/완료)과 [보내기] 공용.
- 발주서 상세 = **문서 열람 전용으로 축소**(품목·금액·[발주 확인]) + 발송 소속 안내
  링크만. 선적 UI 전부 제거(§6.10 의 "함께 발송" 체크 UI 는 이 재구성에서 폐기·흡수).
- 서버 신규 2개뿐(§6.10 모델 전부 재사용): `POST /partner/shipments`(담기 —
  preparing 선적+조인 생성, 첫 선택이 대표, 소유·미담김·확인 완료 검증) +
  `GET /partner/shipments`(발송 목록 — files·groupPos·**myTurn** 포함). 조작은 대표
  poId 경유로 기존 라우트 재사용(신규 표면 최소).
- 검증: typecheck·lint·vitest 557 green, E2E 7케이스 ALL PASS(담기 생성·타 조직/
  중복 409·목록 myTurn·서류 첨부 연동·선적 요청 진행·진행 후 차례 전환).

**§6.11 개정(같은 날) — 두 칸(선반↔박스) 이동 UI**: "여전히 묶고 빼기가 인지되지
않는다"는 피드백. 진단 — 체크박스는 "옮긴다"는 물리 감각이 없고, "기준(대표) 발주서는
못 뺌"이라는 시스템 내부 사정이 규칙으로 노출됐다. 개정:

- [보내기] = **좌(선반: 보낼 물건) ↔ 우(📦 박스: 이번 발송)** 두 칸. [담기 →]를
  누르면 카드가 실제로 오른쪽으로 이동, [← 꺼내기]로 복귀 — 공간이 상태를 말한다.
  박스 = preparing 발송 그 자체(서버 실시간 반영·재진입 유지, 첫 담기=생성·이후=
  attach). 박스 푸터에 담긴 수·합계 + [이 박스로 발송 준비 →](서류 단계로 전환).
- **"기준(대표)" 개념 사용자 은닉**: 어느 발주서든 꺼낼 수 있다 — 대표를 꺼내면
  서버가 남은 발주서로 자동 승계(shipment.poId/quoteId 갱신), 마지막을 꺼내면 발송
  자체를 정리(첨부 실파일 → sp_file → 선적 순 — 고아 방지). 남는 규칙은 **"발송
  누르기 전엔 자유"** 하나. PRIMARY_PO 에러 코드·"기준" 배지·제외 제한 전부 제거
  (관리자 모달 동일).
- 서버 추가: `POST /partner/shipments/:shipmentId/pos`(담기 attach — preparing·소유·
  미담김 검증), detachShipmentPo 개정(승계·소멸). E2E 9케이스 ALL PASS(생성+attach·
  중복 409·대표 꺼내기→승계 실측·마지막 꺼내기→발송 소멸+파일 0건·발송 후 attach/
  detach 409).
- **작업 공간 단일화**(피드백 3건 누적: 카드에 담기가 없다 → 인라인 담기 → "보내기
  화면으로 유도" → "바로 보내기로 가게") — 최종형: **준비 중(preparing) 박스는 홈에
  카드로 노출하지 않는다.** 홈 "진행 중 발송" = 발송된 것(requested~)만, 준비 중
  박스는 할 일 카드 "📦 보낼 물건"에 **"준비 중인 박스 n건 — 계속하기 →"** 로 바로
  [보내기] 화면 유도. 담기·꺼내기·서류·발송은 두 칸 화면 한 곳이 전담하고, 발송
  카드는 편집 UI 없이 진행·핑퐁만(카드 prop showBoxLink 는 보내기 화면 밖 안전판).
- **협력사 관점 상태 번역**(2026-08-02, "마감인데 담기 가능해 헷갈린다" 피드백):
  혼란의 뿌리는 담기 로직이 아니라 관리자 문서 상태(발행됨/협력사 확인/**마감**)를
  협력사에게 그대로 보여준 것. closed=견적 마감≠물류 완료(D22)라 담기 후보 유지가
  맞고, 대신 협력사 화면 배지를 "내가 뭘 해야 하나"로 번역한다 —
  `partnerPoDisplayStatus`(apps/web/src/partner/partnerPoStatus.ts, 홈 목록·상세 공용):
  입고됨=**입고 완료** / issued=**확인 필요** / 미담김=**발송 대기** / 박스 담김
  (preparing)=**발송 준비 중** / 그 외=**발송 중**. '마감'이라는 단어는 협력사
  화면에서 사라지고(마감 발주서는 "발송 대기"로 보임 — 후보인 게 자연), 관리자
  화면은 문서 상태 그대로. 목록의 📦 아이콘은 배지와 중복이라 제거.

### 6.12 관리자 메뉴 재편 — 역할별 워크큐 (2026-08-02, 시안 §8 "업무영역 단순화"의 완성)

"각 파트에 집중하는 메뉴"(사용자 요청) — 시안의 부품 모듈 4메뉴(견적관리/주문·결제/
입고·배송/완료·클레임)를 구체화하되 **발주를 주문·결제에서 분리**(실무 분업: 경리는
돈, 구매는 발주). 원칙: **목록 = 역할별 워크큐(파트 전용 탭·인라인 액션), 상세 =
단일 Case 척추 유지** — 파트별 상세 4벌 금지, 대신 워크큐→Case 진입 시 `?focus=
rfq|po` 로 해당 섹션 자동 스크롤+2.5초 강조(AdminSmartbomCase).

smartbom 모듈 메뉴 5개와 배지(= 각 역할이 "지금 움직여야 하는 수" 하나):

| 메뉴 | 담당 | 워크큐 탭 | 배지 |
|---|---|---|---|
| 진행현황 | 총괄 | 전체 조감(유지 — 액션도 유지, 결정) | — |
| 견적관리 | 견적 | 검토 대기→RFQ 진행→고객 확인 대기→마감 | requested 수 |
| 주문·결제 | 경리 | 입금 대기→결제 완료→완료(입금확인만) | 입금 대기 수 |
| 발주 | 구매 | 발주 대기→확인 대기→진행 중→마감 | 발주 대기 수 |
| 선적·배송 | 물류 | 내 차례→진행 중→입고 완료 + 고객 배송 큐 | 관리자 차례 선적 수(이동) |

- **데이터 = 기존 원장의 새 절단면**(스키마 무변경): `GET /admin/bom-pos`(PO 횡단,
  탭 issued/confirmed/closed — loadAdminPoCrossList), `GET /admin/bom-shipments`
  (선적 횡단, 탭 admin_pending/active/received — loadAdminShipmentCrossList, 대표
  po 경유 협력사·Case 표시+adminPending 파생). 메모리 페이지네이션(admin-bom-orders
  관례). **"발주 대기"는 PO 가 없어 주문 축이 담당** — bom-orders 탭 확장:
  `paid|to_ship|shipping|completed` 추가·`done` 제거(counts 동일 확장).
- **이동 2건**: ①주문·결제의 배송 처리·구매확정(D21-3 force-status)+미입고 경고 →
  선적·배송 하단 "고객 배송" 큐(to_ship/shipping 탭) — 물류가 입고 확인→고객 발송→
  확정을 한 화면에서. ②"발주 대기"(paid_unissued) 탭 → 발주 메뉴 첫 탭.
- **견적관리의 실황**: AdminBomQuoteSummary 에 `rfqTotal/rfqReplied`(spBomRfq
  groupBy 배치) — reviewing 인데 rfqTotal=0 이면 "RFQ 미발송" amber 강조(다음 액션
  가시화), 회신 m/n 표시. 선적·배송의 선적 처리는 BomShipmentModal 재사용(행 →
  대표 poId 를 groupPos.isPrimary 로 찾아 useAdminBomPos(quoteId)에서 매칭).
- **결정 3건**(AskUserQuestion): 발주 대기=발주 메뉴로 이동 / 진행현황=유지+액션도
  유지(전체 조감+급하면 바로 처리, 파트와 중복 허용) / **역할 권한(계정별 메뉴
  제한)은 후속** — 지금은 전 메뉴가 최고관리자에게 보이고, 담당자 계정 허용은
  신뢰 화이트리스트+역할 필드로 별도 작업. 완료·클레임 메뉴(시안 4번)는 백로그.
- E2E 24케이스(PO 횡단 counts=DB 실측·탭 필터/선적 횡단 adminPending·입고 정합/
  주문 신 탭 7counts·구 done 400/RFQ 카운트 DB 대조) ALL PASS, vitest 557 유지.

**§6.11 개정(2026-08-02) — 완료 발송 분리**: 상태가 완료(done|delivered)여도 입고
확인 전이면 "진행 중 발송"에 남던 틈("완료가 왜 진행 중에?") + 완료는 누적되므로
홈 접힘 목록이 부적합. **협력사 관점 완료 = 최종 상태 도달 ∨ 입고 확인**(서버
isShipmentDoneForPartner)으로 정의하고, GET /partner/shipments 에 tab=active|done+
페이지네이션+counts 를 얹어 홈=active 만(진행 중 발송·보내기 박스), 완료=별도
페이지 /partner/shipments/done(조회 전용 아카이브, 10건 페이지). 홈 하단 접힘
목록은 "완료된 발송 n건 보기 →" 링크로 대체. 발주서 배지(partnerPoDisplayStatus)도
최종 상태 발송 소속이면 '발송 중' 대신 **'완료'**. E2E 7케이스 ALL PASS.

**§6.12 개정(2026-08-02) — 진입 파트별 상세 섹션 접힘**: "견적관리로 들어오면 발주
섹션은 안 보여도 된다"(사용자). 완전 숨김은 ①인접 단계 참조(발주↔RFQ 근거 확인)가
잦고 ②같은 URL이 경로 따라 달라 버그로 오인되므로, **무관 섹션 = 한 줄 접힘 바**
(`▸ 협력사 발주 (n건) — 펼치기`, 존재 신호+한 클릭 복원)로 확정. `?focus=` 를
`?from=quotes|orders|pos|logistics` 로 교체 — 초기 접힘: quotes→발주 / orders·pos·
logistics→RFQ+**품목·검토**(가장 큰 몸통도 접음, 결정) / from 없음(진행현황·북마크)
=전체 표시. 초기의 스크롤+2.5초 강조(focus)는 **제거**(사용자 결정) — 접힘만으로
관련 섹션이 상단에 오므로 과잉이었다. 상세는 여전히 단일 척추 — 렌더만 다르다.

### 6.13 RFQ 부분 행 선택 발송 (2026-08-02, 레거시 승계 — 백로그 회수)

협력사 전문 분야만 골라 견적요청(IC는 A사, 수동소자는 B사) — 회신율↑·협력사 부담↓·
고객 BOM 전체 노출 최소화. §5.1 에서 "부분 선택 후속"으로 미뤄뒀던 항목의 회수.

- **저장**: `sp_bom_rfq.requestedItemIds Json`(행 id 문자열 배열, **null=전체** — 기존
  RFQ 하위호환, migration `20260802090000` 추가 전용). 표시·검증 범위 = scope 파생 ∩
  이 집합(`filterScopeForRfq` — 견적 행이 나중에 빠져도 자연 방어).
- **발송(같은 날 개정 — "행 선택은 품목 테이블에서")**: 행 체크는 판단 근거(선정
  구매 조건·매칭·후보)가 있는 **Case 상세 품목 테이블**에서 한다 — 체크 컬럼+툴바(선택
  n행 표시·엔진 `componentType` 기준 [저항]/[캐패시터]/[저항+캐패시터]·[구매 조건 없음]
  퀵 액션·해제), **선택 없음=전체 발송**. 유형 판정은 Vue 문자열 추측 없이 sp-engine
  정규화 결과만 소비하고 미분류 행은 자동 선택에서 제외한다. 0건 퀵 액션은 비활성화+
  기존 선택 유지로 빈 집합이 전체 발송으로 뒤집히는 것을 막는다. 발송 모달은
  요약·확인만(편집 창구 단일 — 모달 내 행 목록은 제거). 부분 선택은 **이번에 새로
  생성되는 RFQ 에만** 적용(유지분 세트 불변 — diff 보존 규칙 동일). 협력사별 다른
  세트 = 발송을 나눠서(행 골라 A사 → 행 바꿔 B사). 전체 선택은 서버가 null 로
  정규화 — "이후 행 추가 자동 포함"이라는 전체 발송의 성질 유지. scope 밖 id 는 400.
- **회신 3경로**(포털·매직링크·관리자 대리)는 saveRfqReply 코어의 범위 검증 하나로
  통제 — 요청하지 않은 행 회신은 ITEM_OUT_OF_SCOPE 400. 포털 목록 품목 수·상세·
  메일 품목 수도 요청 범위 기준.
- **표시**: 품목 테이블에 요청 협력사와 행별 상태(요청중/회신/행 미회신/마감)를 칩으로
  표시하고 클릭하면 해당 회신 창을 연다(발송 체크박스는 **다음 발송 선택**으로 구분).
  RFQ 패널 회신 행 = "m/n + 부분 배지", 비교 매트릭스는 미요청 칸을 "미요청"으로
  구분(미회신 —와 다름 — 회신율 오독 방지).
- **0곳 발송 허용**(같은 날): partnerIds 빈 배열 = diff 수렴으로 **미회신(requested)
  RFQ 전부 회수**(quoted 는 해제 자체가 잠겨 있어 0곳 상황에 없음). confirm 없이
  버튼 라벨 "미회신 요청 회수"가 의미를 말한다 — "1곳 이상" 제한 제거(사용자 요청).
- 행×협력사 매트릭스 발송 UI(레거시식)는 채택 안 함 — 다회 발송으로 충분(범위 통제).
- E2E 11케이스(scope 밖 400/부분 발송 저장·유지분 불변/포털·매직링크 2행 필터/범위
  밖 회신 400·범위 내 200/하위호환 전체/전체 선택 null 정규화/정리) ALL PASS.

**개정 (2026-10-10) — 찾기 쉽게 + 미회신 요청에 행 추가.** 기능이 있는데도 "전체만
된다"로 읽혔다: 발송 버튼(RFQ 패널)과 체크(품목 표)가 떨어져 있고 대화상자는 "전체
N행"만 말했다.

- **표시**: 발송 버튼에 `n행 선택` 배지. 대화상자는 선택이 없으면 "RFQ 칸을 체크하면
  일부만" 안내 + **[품목 표에서 고르기]**, 부분이면 선택 품번 목록(접힘·읽기 전용) +
  [품목 표에서 바꾸기]. 버튼은 대화상자를 닫고 품목 섹션을 펼쳐(§6.12 접힘 해제) 선택
  툴바로 스크롤·포커스·잠깐 테두리. 이동은 **닫힘이 끝난 뒤**(`close-auto-focus`) —
  닫히는 중에 바깥으로 포커스를 옮기면 대화상자 포커스 가둠이 도로 끌어들인다.
  고르는 창구는 여전히 품목 표 하나(대화상자 행 체크는 되살리지 않음).
- **행 추가**: 견적×협력사 RFQ 는 1건(`@@unique`)이고 재발송은 유지분을 건드리지 않아,
  "A사에 IC만 보냈다가 저항도 묻기"가 불가능했다. `POST …/rfqs` 의
  `expandPartnerIds`(partnerIds 안이어야 함 — 아니면 400 `EXPAND_NOT_SELECTED`)로 기존
  요청에 이번 행(itemIds, 생략=전체)을 **합집합**으로 더한다. 줄이지는 않는다(작성 중
  회신과 어긋남). 합집합이 scope 를 덮으면 null(=전체)로 정규화, scope 밖 옛 id 는
  지우지 않는다. 더할 행이 없으면 무동작(메일 없음). 응답 `expanded`=실제로 넓어진 수.
- **회신 후는 잠금**: `requested` 만. 회신한 요청이 하나라도 섞이면 409
  `RFQ_ALREADY_REPLIED` 로 **같은 요청의 다른 변경까지 트랜잭션째 되돌린다**. 검사와
  갱신 사이 회신 경합은 상태 조건부 `updateMany`(0건이면 같은 409)로 막는다. 회신 후 행
  추가(상태 되돌림 vs 추가분 회차)는 회신 저장·비교·발주가 함께 바뀌는 정책 결정이라 보류.
- **링크·알림**: 매직링크는 그대로(죽은 링크 — 없음·30일 경과 — 만 새로 발급),
  `requestedAt` 은 갱신. 협력사에 '품목 추가' 메일(`bom_rfq_scope_added`, params 에
  addedCount) — 기존 링크에서 함께 회신하라고 안내. 포털·매직링크·회신 범위 검증은
  저장된 집합을 읽으므로 따로 손댈 곳 없음.
- **마스터딜러**: 마스터딜러 요청을 넓혀도 그가 이미 보낸 하위 재요청은 박제 집합 그대로다
  (하위 행 추가는 포털 기능 아님 — 새 하위에는 새 행으로 보낼 수 있다).
- 대화상자: 이미 보낸 협력사에 받은 범위 `m/n행` 배지, 일부만 받은 미회신 협력사에
  "[선택 행 중|나머지] k행을 기존 요청에 추가" 체크(기본 꺼짐, 발송 대상에서 빼면 무효),
  회신한 곳은 부분 선택일 때 "행을 더할 수 없습니다" 문구. 옛 화면(/admin/legacy)은 손대지 않음.
- 검증: 단위 `bom-rfq-scope.test.ts`(합집합 규칙 7·메일 1), E2E `bom-rfq-scope-add`
  7/7(S1~S6 API·S7 화면).
- **유형 빠른 선택을 '제외' 방식으로(같은 날, 사용자 요청)**: [저항]/[캐패시터]/[저항+캐패시터]
  → **[저항 제외]/[캐패시터 제외]/[저항+캐패시터 제외]** — 엔진이 그 유형으로 분류한 행만 빼고
  나머지를 고른다(수동소자는 A사, 나머지는 B사). **미분류 행은 남긴다**: 엔진 유형 enum
  (resistor·capacitor·inductor·diode·transistor·led·crystal·connector·switch)에 IC 가 없어
  MCU·레귤레이터가 미분류이므로, 위의 "미분류는 자동 선택에서 제외"를 그대로 두면 '저항+캐패시터
  제외'가 IC 를 전부 놓친다. 툴바 문구도 "분류 미확인 n행 **포함**". 숫자는 누르면 선택되는
  행 수, 뺄 행이 없거나 남는 행이 없으면 비활성. 로컬 실데이터 견적 #1080(32행: 저항 5·
  캐패시터 5·미분류 8)에서 27/27/22행 선택 확인. 옛 화면은 그대로.

### 6.14 관리자 Case 영구 삭제 · 무감사 초기화 (2026-08-02)

잘못 만든 Case를 주문·발주·선적까지 포함해 하드 삭제한다. 타 주문·타 Case 데이터까지
번지지 않도록 Case 상세 위험 구역 또는 관리자 목록의 명시적 체크 선택으로만 진입하며,
서버가 삭제 직전에 각 Case 관계를 다시 읽는다.

- **2단계 레이어**: ① `GET /admin/bom-quotes/:id/force-delete-preview`가 품목·시트·후보·
  선택 이벤트·분석/검색 원장·sp-engine 잡·RFQ/회신·PO/품목·주문·선적·실파일 수와
  차단/경고를 계산한다. ② 복구 불가 확인 체크 후 `POST /admin/bom-quotes/:id/force-delete`를
  호출한다. 확인 문구 직접 입력은 요구하지 않는다. 응답의
  SHA-256 `previewToken`은 Case 수정시각뿐 아니라 PO/선적 소속·주문 수납·영카트
  상품/옵션 연결·엔진 상태를 묶으며 실행 시 서버가 전부 재조회해 달라지면 409로 되돌린다.
- **목록 일괄 삭제**: 진행현황과 견적관리 목록에서 현재 페이지의 Case를 개별/전체 체크한 뒤
  같은 2단계 레이어로 진입한다. 영향 조회는 DB 연결을 몰아치지 않도록 최대 4건씩 수행하고,
  삭제 가능·결제 강제 가능·보호·조회 실패를 Case별로 먼저 보여준다. 결제 외 차단이 있는 Case는
  목록에 남기고, 일반 삭제 대상과 관리자가 결제 강제 체크한 Case만 단건 API로 순차 실행하므로,
  한 Case가 실행 직전 결제·상태 변경으로 409가 되어도 나머지
  삭제를 계속한다. 일반 모드는 공통 삭제 사유, 초기화 모드는 공통 `reset` 선택을 적용하며 완료
  레이어가 삭제/유지 및 Case별 실패 결과를 보고한다. 필터나 페이지를 바꾸면 선택은 초기화된다.
- **일반 영구 삭제(`audited`)**: 사유 필수. 삭제 대상 Case와 FK를 맺지 않은
  `sp_bom_case_delete_audit`에 Case 번호·제목·회원·삭제자/IP·사유·영향 스냅샷만 같은
  DB 트랜잭션으로 보존한다(migration `20260802120000_add_bom_case_delete_audit`).
  단독 미입금 주문은 영카트 코어 호환 복원 백업 후 주문 헤더와 정확한 Case cart 행을
  물리 삭제한다.
- **감사기록 없이 초기화(`reset`)**: 체크를 별도로 켜면 같은 하드 삭제 그래프를 실행하되
  SmartBOM 삭제 감사행과 영카트 `g5_shop_order_delete` 복원행을 만들지 않는다. PO·선적·
  외부 PO 실행 존재는 이 모드를 막지 않고 모두 Case 소유 데이터로 정리한다.
  이 표현은 접속 로그·DB/서버 백업·이미 발송한 메일·외부 공급사 흔적의 소거를 보장하지
  않으며 화면에도 그대로 고지한다.
- **결제 주문 별도 강제 삭제**: 주문 상태 전이 또는 수납액·사용 포인트/쿠폰·PG 거래번호가
  있으면 기본 `PAID_ORDER` 차단으로 두되, 이것이 유일한 차단 사유인 배타 주문은 2차 레이어의
  **`결제 이력·주문까지 강제 삭제`** 체크로만 해제한다. 실행 시 주문·정확한 단일 cart 행을
  다시 `FOR UPDATE`로 잠그고 `g5_shop_order_data`·`g5_shop_coupon_log`·`g5_shop_coupon`·
  `g5_shop_personalpay`·`g5_shop_order_post_log`·`g5_shop_inicis_log`의 주문 연결 행과
  주문 결제/취소/배송 적립 `g5_point` 원장을 같은 InnoDB 트랜잭션에서 삭제한다. 포인트
  사용분을 남은 원장에 재배분하고 `po_mb_point`/`g5_member.mb_point`를 재계산하며,
  `ct_stock_use=1`이면 상품/옵션 재고를 복원하고 `it_sum_qty`도 다시 맞춘다. `audited`는 최신
  `g5_shop_order_delete` 백업 1건을, `reset`은 0건을 남긴다. **로컬 PG 로그만 삭제하며 외부
  결제사의 승인 취소·환불 API는 호출하지 않는다**는 점을 두 경고 레이어와 완료 결과에 표시한다.
- **강제로도 유지되는 공통 차단**: 같은 주문의 다른 cart 행,
  Case의 `ctId`가 기대한 BOM 템플릿/`bom-{quoteId}` 옵션을 가리키지 않는 연결,
  실행 중 분석/검색·결과 반영, 대표 PO/Case와 조인 소속이 어긋난 선적을 차단한다.
  선적은 `preparing`·진행·완료 상태와 관계없이 삭제 대상이다. 영카트 주문 DELETE 자체에도
  같은 수납 조건과 단독 ct/상품/옵션 조건을 넣어 프리뷰 직후 결제/합류/연결변경 레이스를
  다시 막는다. 장바구니는 기대한 ct/상품/옵션과 영카트 주문 여부 정본인 `ct_status='쇼핑'`이
  그대로인 행만 물리삭제한다(임시 `od_id`와 과거 주문번호의 우연한 충돌은 주문으로 보지 않음).
- **정리 그래프**: 영카트 배타 주문(결제 주문은 별도 강제 체크)·장바구니와
  `bom-{quoteId}` 옵션 → sp-engine
  잡(완료/실패만, 업로드 임시 원본 포함; sp-node 결과 폴러/카탈로그 반영 중이면 409) → 상태와
  관계없이 선적의 대상 PO 소속 강제 분리(공유 선적은
  남은 PO로 대표 자동 승계, 마지막 소속이면 첨부 실파일과 선적 삭제) → Case 원본 실파일 →
  느슨한 `sp_file` 행 + `sp_bom_quote` 삭제 순이다. 최종 DB 트랜잭션은 Case 부모 행을
  `FOR UPDATE`로 잠그고 선적 대표/소속이 없는 PO만 먼저 지운 수가 프리뷰와 정확히 같을 때
  감사행(일반 모드)·파일행·Case 삭제를 확정한다. 이 잠금 직전 다른 선적 소속이 끼면 409로
  전체 DB 구간을 롤백하므로 다른 Case의 공유 선적을 cascade하지 않는다. Quote FK cascade가 분석·검색 artifact/
  trace·품목/후보/선택·RFQ/회신을 제거한다. 엔진/파일 404와 앞선 부분 성공은
  멱등 재시도로 취급한다. 공유 파트너·부품 카탈로그·공급사 구매 조건은 Case 소유가 아니므로
  삭제하지 않는다.
- **외부 행위**: 발송 이메일은 회수할 수 없고 외부 공급사 장바구니/단일사용 링크도 외부에
  남을 수 있다. 프리뷰가 `SENT_EMAILS_REMAIN`/`EXTERNAL_ACTIONS_REMAIN`을 명시하며,
  어느 삭제 모드도 외부 시스템의 기록 소거까지 보장하지 않는다.

### 6.15 선적 리스트 · 실물 포장 QR 추적 — D24 (2026-08-02)

협력사가 보내는 부품을 문서에서 끝내지 않고 입고·검수·보관·자재 출고까지 같은 식별자로
추적한다. Commercial Invoice는 통관·금액 문서이고 품목 행을 자유롭게 편집할 수 있으므로,
QR 정본은 Invoice JSON이 아니라 선적에 담긴 불변 발주 품목(`sp_bom_po_item`)이다.

| 결정  | 내용                                                                                                                                                                                                      | 이유                                                                              |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| D24-1 | QR 1개 = 저항 한 알이 아니라 **릴·트레이·튜브·봉투·박스 등 실물 취급 단위 1개**. 발주 품목은 최대 20개 포장으로 나누며 각 포장 수량 합계는 발주 수량과 정확히 같아야 한다.                                | 소형 부품 낱알 라벨은 현실적으로 인쇄·스캔할 수 없고 실제 창고 이동 단위와도 다름 |
| D24-2 | 식별 정본 = `sp_bom_shipment_item`(선적×PO 품목 UNIQUE) + `sp_bom_part_package`. 최초 저장 때 256-bit 불투명 token과 수기 조회용 `PKG-…` labelCode를 발급하고 재인쇄해도 바꾸지 않는다.                   | QR 재인쇄·문서 revision과 실물의 동일성을 유지하고 순번/MPN 재사용 충돌을 제거    |
| D24-3 | `partId`는 최초 선적 리스트 저장 시 명시적으로 연결된 견적 부품 ID만 스냅샷한다. 없으면 MPN으로 추측해 채우지 않는다.                                                                                     | BOM 역할 경계와 잘못된 카탈로그 품목 연결 방지                                    |
| D24-4 | 상태 = `prepared → received → inspected → stored → issued`, 포장 제거는 `voided`. `sp_bom_part_event`에 created/updated/printed/received/inspected/stored/issued/voided를 append-only로 기록한다.         | 현재 위치뿐 아니라 누가 언제 무엇을 처리했는지 추적                               |
| D24-5 | QR URL은 `/app/admin/smartbom/packages/:token`으로 가지만 token은 권한이 아니다. 조회·상태 변경 API는 관리자 JWT를 요구하고, 협력사 Packing List API는 매 요청 서버에서 자기 조직 선적 소유권을 판정한다. | 인쇄물·사진으로 QR이 유출돼도 익명 재고 조회/변조를 허용하지 않음                 |
| D24-6 | 국제·국내 모두 최초 발송 전이 전에 **저장 완료된 Packing List가 필수**다. 선적 소속 전 품목과 수량을 다시 검증한 뒤 진행하며, 진행 후 편집은 잠그고 같은 QR 재인쇄만 허용한다.                            | 문서 누락·부분 저장·발송 후 QR 바꿔치기 방지                                      |

- **데이터**: migration `20260802150000_add_bom_part_package_tracking`이
  `sp_bom_shipment`에 packing revision/수정·확정시각을 추가하고
  `sp_bom_shipment_item` → `sp_bom_part_package` → `sp_bom_part_event` 3단계를 만든다.
  선적 또는 PO 품목 삭제 시 FK cascade로 QR와 이벤트가 함께 제거된다.
- **파트너 흐름**: `/partner/ship` 발송 카드의 [선적 리스트]에서 포장 수량·LOT·DATE CODE를
  나누어 저장 → QR이 포함된 A4 Packing List와 별도 부착 라벨 시트를 인쇄 → 국제는
  Invoice와 출고예정일, 국내는 택배사·송장번호와 함께 다음 단계 진행. 포털은 자기 선적만
  `GET/PUT/POST …/partner/shipments/:shipmentId/packing-list[/print]`로 접근한다.
- **관리자 흐름**: 선적 모달에서 대리 작성·재인쇄할 수 있고, `/app/admin/smartbom/logistics`
  상단에 QR 리더기 키보드 입력 또는 `PKG-…` 수기 조회 진입점을 둔다. 휴대폰 카메라는 QR의
  관리자 상세 URL로 곧바로 이동한다. 상세 화면에서 부품/PO/Case/협력사/LOT/DATE/수량을
  대조하고 입고→검수→위치 저장→자재 출고를 기록한다.
- **기존 입고와 정합**: 선적 단위 [입고 확인]은 아직 `prepared`인 해당 선적 QR 포장만
  `received`로 함께 올리고 이미 검수·보관·출고된 포장은 내리지 않는다. PO를 준비 중 박스에서
  빼면 이미 인쇄한 QR을 `voided` 처리한다.
- **Case 하드 삭제 정합**: §6.14 프리뷰·완료 결과가 선적 품목/QR 포장/추적 이벤트 수를
  별도로 표시하고 이를 previewToken revision에 묶는다. 공유 선적에서 대상 PO만 하드 삭제할
  때는 중간 `voided` 이력을 만들지 않고 PO 품목 cascade로 완전히 제거해 `reset` 의미를 지킨다.

### 6.16 관리자 견적 품목 교체 — D25 (2026-08-02)

관리자 Case 상세의 품목 표에서 엔진 추천 후보와 전체 부품 카탈로그를 검색해 견적 품목을
교체한다. 협력사에 이미 보낸 RFQ가 현재 견적 품목을 ID로 참조하므로 일반 변경은 업무가 갈라지기
전으로 제한하되, 관리자는 영향 범위를 확인하고 기존 회신을 명시적으로 무효화하는 강제 변경을 할 수 있다.

| 결정  | 내용 | 이유 |
| ----- | ---- | ---- |
| D25-1 | 일반 교체는 `requested|reviewing` + build `ready` + enrich 비실행이며 RFQ·장바구니·주문·PO가 없는 품목이다. 관리자는 업무 영향 체크 후 `force=true`로 상태·RFQ·주문·PO 제한을 넘을 수 있다. | 정상 경로는 단순하게, 예외 교정 권한은 관리자에게 제공 |
| D25-2 | 강제 변경은 대상 품목의 `sp_bom_rfq_item` 회신을 무효화하고 영향 RFQ를 `requested`로 되돌린다. RFQ ID·요청 범위·매직링크는 유지해 협력사가 같은 링크에서 새 부품으로 재회신한다. | 옛 회신 가격을 새 부품 가격으로 오인하지 않으면서 요청 연속성 유지 |
| D25-3 | 서버가 견적→품목→RFQ 순서로 잠그고 상태·RFQ·주문·PO·낙관적 버전(`expectedQuoteUpdatedAt`)을 다시 검사한다. stale 화면과 build/enrich 실행 중 상태는 강제로도 우회하지 않는다. RFQ 발송·회신도 같은 부모 견적 잠금으로 직렬화한다. | 새 RFQ/회신과 강제 변경의 경쟁 조건 방지 |
| D25-4 | 요청은 후보 키 또는 영속 `partId`와 공급사·SKU만 받는다. 가격·재고·주문수량·합계는 서버의 후보/카탈로그 원장에서 다시 계산한다. | 클라이언트 표시값 신뢰 금지 |
| D25-5 | 성공 시 `selectionSource=admin`, 선택 이벤트 `source=admin`, 일반 이유 `admin-choice` 또는 강제 이유 `admin-force-choice`를 남긴다. 기존 확정가를 해제하고 완료·고객회신 상태는 `reviewing`으로 되돌린다. 주문·PO 문서는 생성 당시 스냅샷을 보존한다. | 변경 감사·재확정과 과거 거래 문서 불변을 동시에 보장 |

- **화면**: `/app/admin/smartbom/cases/:id` 품목 행의 [부품 검색·변경]은 모든 행에서 검색
  패널을 열며, RFQ·주문·PO가 있어도 추천 후보·전체 카탈로그·구매 조건 비교까지 허용한다. 적용
  가능 행은 기존/신규 품번·구매 조건·행 금액 차이를 2차 레이어로 확인한다. 업무 진행 행도 적용
  CTA를 제공하되 RFQ 수·무효화 회신 수·주문·PO 스냅샷·상태 회귀 영향을 붉은 경고와 체크로 확인한
  뒤 [강제 변경 적용]을 누른다.
- **API**: `POST /api/admin/bom-quotes/:id/items/:itemId/selection`. 후보 선택과 카탈로그
  선택을 판별한 명령 계약이며 성공 시 재계산된 관리자 견적 상세를 반환한다.
- **데이터**: 기존 `sp_bom_quote_item`, `sp_bom_quote_selection_event`와 JSON 근거를 재사용한다.
  신규 테이블·컬럼이 없어 DB 마이그레이션은 없다.
- **검증**: 상태·버전·강제 우회·RFQ 범위·요청 계약 정책 6케이스와 API 전체 601건 통과(통합환경 29건 제외),
  8개 워크스페이스 typecheck/lint 및 sp-node·sp-vue production build 통과. 로컬 Case #537의 RFQ
  포함 `12pF` 행에서 카탈로그 검색→구매 조건→강제 변경 확인 레이어까지 확인했다. 영향 RFQ 2건이
  표시되고 영향 확인 체크 전에는 [강제 변경 적용]이 비활성, 체크 후 활성화됨을 검증했으며 실제
  변경 요청은 전송하지 않았다.

### 6.17 관리자 견적 품목 추가·수동 행 제거 — D26 (2026-08-02)

관리자는 업로드를 다시 하지 않고 Case에 카탈로그 부품을 보충할 수 있다. 원본 BOM 감사성을
유지하기 위해 추가 행은 원본 분석 행과 분리하고, 제거도 관리자가 수동 추가한 행에만 허용한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D26-1 | 추가 명령은 영속 `partId`, 공급사·SKU, 세트당 `bomQty`, `expectedQuoteUpdatedAt`, `force`만 받는다. 서버가 현재 세트·예비 수량, 구매 조건, MOQ·주문배수, 환율을 다시 읽어 주문수량·가격·합계를 계산한다. | 클라이언트 계산값 변조·오래된 가격 적용 방지 |
| D26-2 | 추가 행은 `sourceSheetIndex/sourceSheetName/analysisComponentId=null`, `selectionSource=admin`, 이유 `admin-add`로 저장한다. 원본 분석 행은 제거할 수 없고 수동 행만 하드 제거한다. | 업로드 원본과 운영 보충 행을 명확히 분리 |
| D26-3 | 일반 추가·제거는 D25와 같은 `requested|reviewing`, build ready, enrich 비실행, RFQ·주문·PO 무영향 조건을 사용한다. 관리자는 영향 체크 후 `force=true`로 업무 상태를 우회할 수 있지만 stale 버전과 build/enrich 실행 중 상태는 우회하지 못한다. | 변경 정책·경쟁 조건을 하나의 서버 가드로 유지 |
| D26-4 | 강제 추가 시 `requestedItemIds=null`인 동적 전체 RFQ만 새 행을 자동 포함하고 `requested`로 되돌린다. 기존 행별 회신은 유지하되 문서 합계·납기·메모를 해제한다. ID 배열인 부분 RFQ는 새 행을 자동 포함하지 않는다. | 전체 요청의 의미는 유지하면서 명시적 부분 요청 범위를 몰래 확대하지 않음 |
| D26-5 | 강제 제거 시 영향 RFQ의 해당 `sp_bom_rfq_item`과 부분 범위 ID를 제거한다. 남은 유효 범위가 있으면 `requested`, 없으면 `closed`로 두며 합계·납기·메모를 해제한다. 주문·PO는 발행 당시 스냅샷을 보존한다. | 삭제된 부품의 회신 재사용 방지와 과거 거래 문서 불변 보장 |

- **화면**: `/app/admin/smartbom/cases/:id` 품목 툴바의 [부품 추가]에서 세트당 BOM 수량을
  입력하면 필요수량이 즉시 바뀌고, 기존 카탈로그 검색·포장·공급사 구매 조건 비교가 같은 수량을 쓴다.
  적용 전 2차 레이어가 부품·필요/주문수량·금액과 전체/부분 RFQ 영향을 구분해 보여준다. 수동 행에는
  [수동 행 제거]가 나타나며 영향 RFQ 회신 삭제·주문·PO 스냅샷 보존을 다시 확인한다. 관리자
  카탈로그 검색은 명시 검색마다 정확 MPN도 공급사 추가 확인까지 자동 수행하고 완료 전 선택을
  잠근다. 결과는 해당 검색 전 화면에 있던 부품, 그중 공급사에서 다시 확인된 부품, 새로 노출된
  공급사 후보를 각각 `기존 카탈로그 / 공급사 최신 확인 / 공급사 신규 발견`으로 그룹화한다. 수량
  편집은 외부 검색을 재호출하지 않으며 공급사 실패 시 로컬 결과를 사용할 수 있다.
- **API**: `POST /api/admin/bom-quotes/:id/items`,
  `DELETE /api/admin/bom-quotes/:id/items/:itemId`. 성공 시 모두 재계산된 관리자 견적 상세를 반환한다.
- **데이터**: 기존 nullable `sp_bom_quote_item` 원본 연결 필드와 선택 이벤트·RFQ 관계를 재사용한다.
  신규 테이블·컬럼이 없어 DB 마이그레이션은 없다.
- **검증**: 추가·제거 strict 계약, force 기본값, 동적 전체/부분 RFQ 범위 정책을 포함한 sp-node
  전체 604건 통과(통합환경 29건 제외), 8개 워크스페이스 typecheck/lint와 sp-node·sp-vue
  production build 통과. 공유 로컬 Case 데이터를 보존하기 위해 실제 추가·삭제 요청은 전송하지
  않았으며 브라우저 실화면 E2E는 후속 검증 대상으로 남겼다.

### 6.18 협력사 견적서 · 선적 거래명세서 — D27 (2026-08-02)

파트너 포탈과 관리자 선적·배송이 서로 다른 문서를 만들지 않고 같은 서버 문서 원본을
조회·인쇄한다. 고객에게 SamplePCB가 발행하는 BOM 견적서와 달리 두 문서는 **협력사가 공급자,
SamplePCB가 공급받는 자**다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D27-1 | 협력사 견적서는 `PO 1건당 1건`(`PQT-SPB-{poId}`)이다. 묶음 선적도 포함 PO마다 견적서를 각각 제공하며 선적 기준으로 재합산하지 않는다. | 견적은 선적 전에 수락된 거래 조건이고 PO가 그 불변 경계 |
| D27-2 | 거래명세서는 `선적 1건당 1건`(`STMT-SPB-{shipmentId}-R{packingRevision}`)이다. 묶인 PO·Case를 한 문서에 표시하되 행마다 PO와 Case를 남긴다. | 실제 한 박스에 들어간 물품과 문서 범위를 일치 |
| D27-3 | 견적서 품목·가격·납기·MOQ·재고·Date Code·리드타임·회신 메모는 PO 발행 순간 `sp_bom_po*`에 복사하고 `quotationData` JSON에 발행자·수신자까지 스냅샷한다. 기능 도입 전에 발행된 PO는 GET에서 DB를 바꾸지 않고 불변 PO 거래조건과 현재 조직 사업자정보로 렌더링한다. | 신규 문서는 재회신·기준정보 변경의 소급 영향을 막고, 기존 문서 조회도 무부작용 원칙 유지 |
| D27-4 | 거래명세서 수량은 저장된 Packing List의 활성 포장 수량 합계이며, 없으면 발주수량을 쓰되 `초안`으로 표시한다. Packing List가 확정되면 그 revision·포장·PO 스냅샷이 불변 원본이므로 별도 중복 원장을 만들지 않는다. | QR 추적 원장과 거래 문서 수량 불일치 방지 |
| D27-5 | 협력사 견적서·거래명세서는 국내 협력사(`country=KR`)의 국내 거래 문서이며 공급가액과 VAT 10%를 분리한다. 국제 통관 문서는 D23 Commercial Invoice를 사용한다. | 국내·국제 세금/통관 문서 의미 분리 |
| D27-6 | `sp_partner`에 사업자번호·대표자·우편번호·사업장주소·업태·종목·팩스를 조직 단위로 저장한다. 계정별 회원 프로필에서 임의 추론하지 않는다. | 다계정 조직에서도 공식 발행자정보가 하나여야 함 |

- **화면**: **국내 발송에서만** 파트너 발송 카드와 관리자 선적 모달의 [거래 문서]가
  나타나고 묶음 PO별 [견적서]와 선적별 [거래명세서]를 연다. 공용 A4 컴포넌트를 사용하므로
  양쪽 내용·인쇄 결과가 같다. 두 문서의 인쇄 여부는 발송 필수 조건이 아니다.
- **API**: 다음 조회 API도 국내 거래만 허용한다. 파트너는 소유권을 재검증하는
  `GET /partner/pos/:poId/quotation`, `GET /partner/shipments/:shipmentId/statement`, 관리자는
  `GET /admin/bom-pos/:poId/quotation`, `GET /admin/bom-shipments/:shipmentId/statement`를 쓴다.
- **데이터**: migration `20260802190000_add_bom_trade_documents`. 고객 BOM 견적서 모델·API와
  기존 Commercial Invoice JSON/첨부는 삭제하지 않으며 국외 발송에서만 사용한다.
- **검증**: 로컬 migration 적용, sp-node 608건 통과(통합환경 29건 제외), 공용 계약·sp-node·
  sp-vue typecheck/lint와 production build 통과. 관리자 파트너 사업자정보 모달을 실제 Chrome에서
  확인했고 콘솔 오류가 없었다. 로컬 DB에 선적 fixture가 없어 문서 버튼 실데이터 E2E는 수행하지 않았다.

### 6.19 빠른 메일 보내기 (2026-08-02, 사용자 제안)

진행현황·견적관리 리스트에서 Case 맥락의 수동 CS 메일 — 자동 알림(전이 트리거)만
있던 갭을 메운다. 결정 2건: **발송 이력 저장**(sp_mail_log — CS 기록, Case 상세
'보낸 메일' 표시는 후속) / 수신 대상=**고객만**(mb_email 프리필, 자유 수정 —
협력사 연락은 기존 자동 메일·매직링크가 담당).

- **진입점 3곳**: 진행현황·견적관리 행 [✉] + Case 상세 헤더 [✉ 메일] → **우하단
  도킹 컴포즈 레이어**(Gmail 감성, 화면 이동 없음). 1차는 페이지 내(라우트 이동 시
  닫힘) — 전역 유지·최소화는 후속.
- **템플릿**: sp_mail_template(migration `20260802120000` 추가 전용) — 컴포즈 안에서
  선택 적용·[현재 내용 저장]·삭제(별도 관리 화면 없음). **변수 치환은 클라 몫**:
  {고객명}(mb_name, 없으면 mbId) {Case번호} {Case제목} {확정금액} — 서버는 받은
  그대로 발송.
- **발송**: POST /admin/bom-quotes/:id/quick-mail(multipart: to·subject·body+files)
  — 본문 플레인 텍스트를 기존 알림 메일과 같은 HTML 카드 셸에 담아 SMTP(sendMail
  attachments 확장). 첨부 = 이미지+PDF 화이트리스트, 개당 10MB·합계 20MB(클라 선검증
  +서버 재검증). 프리필 = GET …/quick-mail-context(mb_email·mb_name).
- **이력**: sp_mail_log(quoteId·수신자·제목·본문·첨부 메타·sentBy) — FK 없는 참조
  (Case 삭제 후에도 로그 보존), 실파일은 보관하지 않음(메일로만), 발송 성공 시에만
  기록.
  - **후속 이행(2026-08-07)**: sp_mail_log 를 전 채널(email·alimtalk·sms) 공용 발송
    원장으로 일반화(quoteId→refType/refId, 실패·스킵도 기록으로 정책 변경) + Case 상세
    '보낸 메일' 섹션·전역 [발송 이력] 페이지 추가. 정본은 **docs/MAIL_LOG.md**.
- E2E 11케이스(템플릿 생성·목록·삭제/컨텍스트/발송 200+Mailpit 실수신·첨부·HTML 셸/
  이력 정합/비허용 형식 400/수신자 형식 400) ALL PASS.

### 6.20 국내·국외 발송 프로세스 분리 — D28 (2026-08-02)

파트너 조직의 `country`를 실제 발송 출발국과 같은 개념으로 확정했다. 별도 출발국 필드나
관리자 수동 모드 선택을 두지 않으며, 국내 거래 문서와 국제 통관 문서가 한 화면·API에서
섞이던 D22/D27 초기 구현을 바로잡는다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D28-1 | 서버가 협력사 국가를 정규화해 `KR=domestic`, 그 외 등록 국가=`international`로 결정하고 선적 생성 시 박제한다. 국가 미입력은 국제로 추측하지 않는다. 관리자 요청 계약에서 `mode`를 제거하고 화면은 국가·파생 구분을 읽기 전용으로 표시한다. | 화면 기본값이 서버 결정을 덮던 결함 제거, 서버 단일 진실 유지 |
| D28-2 | 승인된 사람 협력사에는 ISO 2자리 국가가 필수다. 관리자 생성·수정·승인과 PO 발행·신규 발송이 각각 서버에서 재검증한다. 레거시 승격 시드는 국가를 추측하지 않고 `pending`으로 생성한다. | 다음 초기 운영 세팅과 직접 API 호출에서도 누락 차단 |
| D28-3 | 국내는 `배송 준비 → 배송 중 → 입고 완료` 3단계다. 최초 진행에 Packing List·QR, 택배사, 송장번호가 필수이고 견적서·거래명세서는 국내에서만 선택적으로 인쇄한다. Invoice·AWB·출고예정일은 노출하거나 새로 저장하지 않는다. | 국내 택배 실무에 필요한 최소 절차 |
| D28-4 | 국외는 기존 `선적 준비 → 선적 요청 → 선적 → 국내도착 → 통관 → 완료` 6단계를 유지한다. Packing List·QR, 출고예정일, Commercial Invoice, AWB 흐름도 유지하며 국내 견적서·거래명세서는 제공하지 않는다. | 기존 국제 통관 프로세스 회귀 방지 |
| D28-5 | 국내 최종 상태는 일반 상태 저장으로 진입할 수 없고 관리자 [입고 확인] 전용 API만 사용한다. 선적 `delivered`·`receivedAt`과 아직 `prepared`인 QR 포장의 `received` 이벤트를 한 DB 트랜잭션으로 커밋한다. | 파트너 화면 완료와 관리자 입고 큐·실물 추적 원장 불일치 방지 |
| D28-6 | 기존 선적은 기록 보존을 위해 자동 재분류하지 않는다. 감사 스크립트의 `--apply`도 국가가 등록돼 있고, `preparing`이며 발송·Invoice·첨부·Packing List·QR 기록이 전혀 없는 모드 불일치만 변경한다. | 진행 중·완료 물류 기록의 의미를 소급 변경하지 않음 |

- **업무 화면**: 파트너 [보내기]는 국내에 `QR·택배 정보`, 국외에
  `QR·Invoice·출고예정일`을 안내한다. 발송 카드와 관리자 모달은 Packing List를 공통으로,
  국내 거래 문서 또는 국외 Invoice/AWB를 상호 배타적으로 표시한다. 관리자 국내 최종 CTA는
  일반 [진행]이 아니라 [입고 확인]으로 연결된다.
- **API 방어**: 국내 선적의 Invoice/AWB 업로드 및 Commercial Invoice 초안·저장·엑셀을
  거부하고, 국외 PO/선적의 협력사 견적서·거래명세서 조회는 제공하지 않는다. 과거 잘못 첨부된
  실파일·JSON은 하드 삭제하지 않고 현재 응답에서만 숨긴다.
- **기존 데이터 감사**:

  ```bash
  pnpm --filter api run smartbom:audit-shipment-modes
  pnpm --filter api run smartbom:audit-shipment-modes -- --apply
  ```

  첫 명령은 항상 읽기 전용이다. 두 번째도 위 안전 조건을 만족한 불일치만 보정하며 국가 미입력과
  진행 중 선적은 보고만 한다. 2026-08-02 로컬 감사에서는 승인 협력사 국가 누락 7건, 그 조직의
  기존 선적 3건을 확인했고 국가를 추측할 수 없어 **변경 0건**으로 보존했다.
- **데이터 모델**: 기존 `sp_partner.country`, `sp_bom_shipment.mode/receivedAt`, QR 원장을
  재사용하므로 신규 DB 스키마 마이그레이션은 없다.

### 6.21 관리자 견적 품목 확인 대기열 — D29 (2026-08-04)

관리자 Case 상세의 품목 표를 단순 결과 목록이 아니라 회신 전 확인 대기열로 쓴다. 기술적
호환성은 계속 sp-engine 판정이 정본이며, 응용 계층은 저장된 판정 근거와 수량·금액·구매 조건을
관리자 업무 우선순위로만 투영한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D29-1 | 공용 판정은 품목을 `즉시 처리 / 구매 확인 / 기술 검토 / 문의 진행 / 정상 / 제외` 중 하나로 분류하고 세부 사유를 함께 돌려준다. 수량 누락·미매칭을 최우선, 재고 문제·대체품·수명주기·요구조건 충돌·가격/재고 문의를 각각 해당 업무로 구분한다. | 관리자에게 다음 행동을 보여주되 sp-node·sp-vue에서 호환성 판단을 다시 구현하지 않음 |
| D29-2 | 협력사 RFQ 포함 체크와 관리자 확인 완료는 별도 열·별도 상태로 유지한다. 상태별 카운트 필터, MPN·제조사·Excel 위치 검색, 확인 대상 우선 정렬과 표시 목록 일괄 완료를 제공한다. | “협력사에 보낼 품목”과 “관리자가 검토한 품목”의 의미 혼동 방지 |
| D29-3 | 확인/재검토는 `sp_bom_quote_item_review`에 관리자·시각·현재 품목 지문과 함께 append-only로 남긴다. 수량, 매칭 근거, 선정 부품·구매 조건, 금액 또는 원본 위치가 바뀌면 지문이 달라져 이전 확인은 자동으로 `재확인 필요`가 된다. | 단순 불리언의 유실·오래된 확인 재사용 방지와 감사 가능성 확보 |
| D29-4 | 확인 이력 변경은 `requested|reviewing`에서만 허용하고 `answered` 전이는 서버가 미확인 품목 0건을 재검증한다. 기능 도입 전에 이미 회신된 Case는 소급 완료 처리하지 않고 읽기 전용 `확인 기록 없음`으로 표시한다. | 회신 안전장치를 우회하지 않으면서 과거 기록을 거짓으로 보정하지 않음 |
| D29-5 | 미매칭 행은 일반 확인과 구분해 `미매칭 상태 확인`으로 표시하고, 개별·일괄 완료 전에 부품·가격이 생성되지 않으며 고객 회신 게이트만 해제될 수 있음을 명시적으로 확인한다. 완료 후에도 미매칭·금액 미산출 표시는 유지한다. | 확인 완료를 매칭 해결로 오인하거나 미산출 행을 무심코 일괄 승인하는 사고 방지 |
| D29-6 | 엔진이 `automatic_selected`로 확정하고 확인 불필요·선정 구매 조건·금액까지 갖춘 행과 고객·관리자가 명시 선택해 `matchStatus=manual`이 된 행은 보조 누락·충돌·차순위 근거를 참고 정보로만 남기고 관리자 필수 기술확인에서 제외한다. `provisional_selected|confirmationRequired`는 고객 화면부터 Review로 표시하고, 미확정 review·미산출은 계속 확인 대상으로 유지한다. | 고객의 명시 결정과 엔진 자동 확정을 관리자가 반복 심사하지 않으면서 실제 미확정 행은 Matched로 오인하지 않게 함 |

- **API·데이터**: `PUT /admin/bom-quotes/:id/item-reviews`, migration
  `20260804112000_add_bom_quote_item_review`. 품목 변경과의 낙관적 동시성은
  `expectedQuoteUpdatedAt`으로 먼저 검사한다. 확인 이벤트도 같은 quote 버전을 원자적으로 올려
  다른 관리자의 확인·품목 변경·고객 회신과 직렬화하며, 지문 불일치가 최종 안전망이 된다.
- **회신 게이트**: sp-vue가 즉시 확인 필요 필터로 안내하며, 직접 API 호출에도 sp-node가
  `BOM_ITEM_REVIEW_REQUIRED` 409를 반환한다.

### 6.22 묶음 주문 부분취소 · 재주문 — D30 (2026-08-10)

배치 주문은 주문 헤더 하나에 BOM Case 여러 건이 연결된다. 따라서 주문 헤더가 `입금`이어도
개별 Case 행은 이미 `취소`일 수 있고, `quote.ctId`는 재주문 뒤 새 행을 가리킨다. 하류 업무는
헤더 상태만 보지 않고 영카트 카트행과 안정 키 `io_id=bom-{quoteId}`를 함께 사용한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D30-1 | sp-vue 즉시 취소는 대상 행·주문 헤더가 모두 `주문`, 정확한 `무통장`, 수납 0, PG 거래번호 없음, BOM PO 0건일 때만 허용한다. 그 밖의 결제 승인 취소·환불은 영카트 주문관리로 안내한다. | 외부 결제 취소보다 로컬 상태를 먼저 바꾸거나 이미 시작한 조달을 끊는 사고 방지 |
| D30-2 | 묶음에서 선택한 BOM 카트행만 `취소`하고 영카트 원칙으로 `od_cancel_price`·미수금·과세액을 재계산한다. 마지막 활성 행이면 주문 헤더도 `취소`한다. 취소 사유는 주문 변경이력에 남기고 메일은 자동 발송하지 않는다. | 다른 Case의 결제 가능 상태와 금전 정합을 보존하고 CS 안내 여부를 관리자 판단으로 유지 |
| D30-3 | 취소된 Case는 `answered` 확정 견적을 유지하고 고객 화면에 `주문 취소 · 재주문 가능`을 표시한다. 재주문은 옛 행을 수정하지 않고 새 카트행을 만들며 `quote.ctId`만 최신 시도로 옮긴다. | 과거 주문 감사 원장과 재주문 편의 동시 확보 |
| D30-4 | 관리자 주문 축은 현재 `ctId`만 역참조하지 않고 안정 `io_id`로 모든 주문 시도를 읽는다. 현재 활성/현재 취소/이전 주문 칩을 구분하고 배송·입고·발주 큐에는 현재 활성 시도만 참여시킨다. | 재주문 후 옛 주문에서 Case가 사라지거나 취소 이력이 새 주문 물류에 섞이는 문제 방지 |
| D30-5 | 결제·PO 게이트는 주문 헤더가 아니라 대상 행 상태를 쓴다. `취소|반품|품절|삭제|완료` 행은 새 PO를 막고, 배송·구매확정은 `preserveCanceled`로 활성 행만 전이한다. | 부분취소 뒤 동반 Case 결제 시 취소 Case가 발주 가능해지거나 배송으로 되살아나는 문제 방지 |

- **API·화면**: `GET/POST /admin/bom-orders/:quoteId/cancel[-preview]`, 주문·결제 화면의
  Case별 [취소]와 서버 판정 모달, 고객 BOM 상세·통합 견적관리의 [다시 주문하기]. 복잡한 취소는
  기존 영카트 주문관리 링크로 연결한다.
- **데이터**: 신규 테이블·컬럼 없이 `sp_bom_quote.ctId`, `g5_shop_cart.io_id/ct_status`,
  `g5_shop_order` 금액·변경이력을 재사용한다. 옛 카트행은 물리 삭제하거나 재활성화하지 않는다.
- **검증**: `journey-bom-reorder.e2e.test.ts`가 서로 다른 부품 Case 2건의 묶음 주문부터
  부분취소, 잔여 결제, 취소행 PO 409, 새 ct 재주문, 과거 연결 보존, 두 PO 묶음 입고,
  두 주문 배송·완료와 취소행 불변까지 순서대로 검증한다.

### 6.23 결제 후 공급 차질 · 잔량 대체발주 — D31 (2026-08-10)

고객 결제와 PO 발행 뒤 협력사가 일부 수량을 공급하지 못하는 경우를 취소·품목변경으로
되돌리지 않는다. 원 발주 문서와 고객 확정가는 보존하고, 미공급 수량만 다른 협력사의 기존
회신으로 추가 발주해 두 물류를 합쳐 이행한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D31-1 | 확인된 PO가 아직 발송에 담기기 전 협력사가 품목별 부족 수량·사유·메모를 1회 신고한다. 원 `sp_bom_po_item.qty/lineTotal`은 수정하지 않고 `sp_bom_po_shortage`에 별도 기록한다. | 발행 문서 불변과 실제 공급 차질 감사 이력을 함께 보존 |
| D31-2 | 원 PO의 Packing List·QR·Commercial Invoice·거래명세서는 `발주수량-부족수량`만 실제 출고량으로 사용한다. 품목 전량 부족도 허용하되 PO 전체 공급량이 0이 되는 신고는 1차에서 막는다. | 실물 수량과 통관·거래 문서 불일치 방지, 완전 공급불가는 별도 취소 협의로 분리 |
| D31-3 | 관리자는 같은 견적 품목에 회신한 다른 승인 협력사 중 단가>0, 재고·회신수량≥부족수량, 국가 등록, 기존 PO 없음 조건을 만족한 후보만 선택한다. 서버가 부족 수량을 그대로 새 PO 품목으로 박제하고 원 부족 원장과 연결한다. | 임의 수량·가격 조작과 중복·초과 발주 방지 |
| D31-4 | 대체 PO 발행은 `sp_bom_quote.selectedOffer/confirmedTotal`, 영카트 카트행·결제금액, 원 PO를 변경하지 않는다. 대체 단가 차이는 이 시나리오에서 내부 조달 차이로 처리한다. | 결제 후 고객 금액을 소급 변경하지 않는 정책 고정 |
| D31-5 | 미연결 부족분이 하나라도 있거나 현재 활성 Case의 PO 입고가 `n/n`이 아니면 고객 배송 큐를 열지 않는다. 일반 주문 `force-status 배송` 직접 호출도 서버가 현재 BOM Case를 재조회해 409로 막는다. | UI 경고 우회와 원 공급분만 받은 조기 고객 발송 방지 |
| D31-6 | 대체 PO가 발행 취소되면 FK `SET NULL`로 부족 원장이 다시 미복구 상태가 된다. 원 PO→부족 신고→대체 PO 품목 링크는 Case 상세 양쪽에 표시한다. | 실패 복구를 다시 수행할 수 있고 CS가 문서 계보를 추적 가능 |
| D31-7 | 부족 신고는 대체 PO가 연결되지 않았고 원 PO가 발송에 담기기 전까지 협력사가 수정·취소할 수 있다. 두 경로 모두 소유·PO 상태·대체발주·발송 여부를 서버가 다시 검증한다. | 오입력 한 번으로 이후 조달 수량이 고정되는 운영 사고 방지 |
| D31-8 | 대체 후보는 자동 선택하지 않는다. 관리자가 라디오로 명시 선택해야 발행 버튼이 활성화되며, 후보 카드에 출발국·국내 3단계/국외 6단계 물류 방식·대체 발주 금액을 함께 표시한다. | 협력사 선택과 물류 부담을 발행 전에 인지 |
| D31-9 | 원 PO의 박제 `totalAmount`와 부족분을 제외한 서버 계산 `actualSupplyAmount`를 구분해 표시한다. 품목에도 `suppliedQty`와 `suppliedAmount`를 함께 내린다. | 발주 문서 금액을 실제 정산·공급 금액으로 오인하지 않게 함 |

- **화면·API**: 파트너 발주 상세의 [공급 부족 신고], 관리자 Case 발주 패널의
  [잔량 대체발주]. `POST /partner/pos/:poId/shortages`,
  `PATCH|DELETE /partner/pos/:poId/shortages/:shortageId`,
  `GET /admin/bom-quotes/:id/shortages/:shortageId/candidates`,
  `POST /admin/bom-quotes/:id/shortages/:shortageId/recover`.
- **데이터**: 추가형 migration `20260810150000_add_bom_po_shortage_recovery`. 선적 1:PO 1
  제약은 유지한다. 원 협력사의 공급 가능분과 다른 협력사의 잔량이 각각 별도 PO·선적이므로
  D21의 동일 PO 다회 부분 입고 확장과는 다른 문제다.
- **검증**: `journey-bom-shortage-recovery.e2e.test.ts`가 4품목 주문·결제부터 부족 신고
  수정·취소·재등록, 후보 명시 선택과 물류 정보, 원 문서·고객 금액 불변, 정확히 7개
  대체 PO, 실제 13+7 포장 문서, 미복구/입고 1/2 배송 409, 입고 2/2 뒤 배송 완료,
  완료 문서 변경 409와 768/390px 반응형 회귀까지 순서대로 검증한다.

### 6.24 RFQ 미응답 회수·재배정 완주 — D32 (2026-08-11)

견적 검토 중 협력사가 응답하지 않으면 원 Case를 다시 만들거나 수동 대리 회신으로
우회하지 않고, 미응답 RFQ를 회수한 뒤 다른 협력사에 같은 요청을 재배정한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D32-1 | RFQ diff에서 빠진 `requested`만 삭제하고 `quoted`는 보존한다. 회수된 RFQ의 포털 조회와 매직링크는 즉시 404로 끊긴다. | 미응답 요청은 안전하게 회수하되 이미 받은 회신 원장은 유실하지 않음 |
| D32-2 | 재배정 RFQ는 새 256-bit 매직링크를 받고, 재발급하면 구 토큰을 즉시 무효화한다. 관리자 화면은 성공 후 기존 이메일 링크가 무효이며 [링크 복사]로 새 링크를 전달해야 함을 알린다. | 재발급 성공만 표시하고 실제 전달을 빼뜨리는 운영 공백 방지 |
| D32-3 | 무로그인·포털·관리자 대리 회신이 공유하는 품목표에 1280px 미만 가로 이동 안내·좌우 제어를 제공하고, 모든 행 입력에 `품번+필드` 접근성 이름을 부여한다. | 모바일에서 오른쪽 재고·납기·메모 존재를 놓치지 않고 보조기술도 입력 문맥을 구분 |
| D32-4 | 후속 선정·PO는 재배정 협력사의 회신만 참조한다. 회수된 협력사의 RFQ·PO가 0건임을 고객 배송 완료 후에도 재검사한다. | stale 요청이 선정·발주·물류에 재유입되는 것 방지 |
| D32-5 | 공유 회신 폼은 API 계약과 같은 숫자 범위를 전송 전에 검사하고, 오류 품목·필드를 알린 뒤 해당 입력으로 포커스를 이동한다. 공개 링크 조회는 404만 만료로 안내하고 일시 장애는 같은 화면에서 재시도하게 한다. | 입력 오류를 서버 장애로 오인하거나 정상 링크를 만료로 오인하는 복구 실패 방지 |

- **검증**: `journey-bom-rfq-reassignment.e2e.test.ts` 9단계가 요청 스냅샷·검토 시작,
  1차 RFQ 발송·회수, 구 포털/토큰 404, 재배정·토큰 회전, 무로그인 3품목 회신,
  선정·고객 확정, 국제 PO·Invoice/AWB·통관·입고, 고객 배송·완료, stale 참조 0건과
  390px 표 이동·입력 접근성, 잘못된 숫자의 무요청 차단, 503/404 안내 분리를 순서대로 검증한다.

### 6.25 외부공급사 수동 복구·구매 확인 — D33 (2026-08-11)

외부공급사는 사람 협력사처럼 포털에 로그인해 PO를 확인하지 않는다. 자동 실행할 수 없는
발주를 조용히 성공처럼 남기거나, 구매 확인 전 선적을 진행하지 않고 관리자 구매담당자의
명시적 확인으로 복구한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D33-1 | 공급사 PO에 한해 관리자가 실제 주문·결제를 확인한 뒤 `issued → confirmed`로 전이한다. 사람 협력사의 포털 확인 경로는 그대로 유지한다. | 로그인 주체가 없는 공급사 발주를 영원히 발행 상태로 두지 않고 책임 있는 내부 확인 원장을 남김 |
| D33-2 | 실행 가능한 공급사 SKU가 없으면 `NO_SKU_LINES`를 `externalRef` 실패 원장에 실행 시각·건너뛴 품목 수·수동 주문 안내와 함께 저장한다. 재시도는 실제 재실행 가능한 실패에만 제공한다. | 자동 실행 실패를 운영자가 인지하고 불가능한 재시도를 반복하지 않도록 함 |
| D33-3 | 발행 상태의 PO는 관리자 선적 생성·문서 입력·입고를 모두 `PO_NOT_CONFIRMED`로 거절한다. 구매 완료 확인 뒤에만 국제 물류를 열어 준다. | 외부 주문이 없는데 물류와 고객 완료가 앞서가는 상태 모순 방지 |
| D33-4 | 공통 화면은 `조달 발주`·`구매처`처럼 중립 용어를 쓰고, 공급사는 `구매 확인 대기/구매 완료`, 사람 협력사는 기존 확인 상태를 구분해 표시한다. | 공급사 구매와 협력사 회신을 같은 업무로 오해하지 않게 함 |

- **화면·API**: 관리자 Case 조달 발주 패널의 [구매 완료 처리],
  `POST /admin/bom-quotes/:id/pos/:poId/confirm`. 기존 API 계약 스키마와 DB migration은
  변경하지 않고 공급사 PO용 관리자 전이만 추가한다.
- **검증**: `journey-bom-supplier-procurement.e2e.test.ts` 6단계가 공급사 직접 선정·고객 주문,
  결제, SKU 없는 자동 실행 실패 박제, 구매 확인 전 선적 409, 관리자 수동 구매 확인,
  국제 Invoice/AWB·통관·입고와 고객 배송 완료를 순서대로 검증한다. 모든 SKU를 비워 실제
  외부 공급사 API 요청은 발생하지 않으며 390px 조달표도 함께 검사한다.

### 6.26 국내 묶음 거래문서 완주 — D34 (2026-08-11)

D27에서 구현하고 실데이터 검증을 남겼던 협력사 견적서·거래명세서를 국내 묶음 주문의
발주부터 고객 완료까지 연결한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D34-1 | PO별 협력사 견적서는 발행 시점의 협력사·SamplePCB 사업자정보, 품목 거래조건과 금액을 박제하며 관리자와 협력사는 같은 문서 원본을 조회한다. | 기준정보 변경이 이미 발행한 거래문서를 소급 변경하지 않게 함 |
| D34-2 | 묶음 거래명세서는 소속 PO 전체와 Packing List를 조합해 R0 초안→저장 revision→발송 시 확정으로 전이하고, 출고 수량·LOT·Date Code·공급가액·VAT를 실제 포장 기준으로 합산한다. | PO별 주문 조건과 한 박스의 실제 출고 내용을 동시에 추적 |
| D34-3 | 거래문서 레이어는 이름 있는 modal dialog, 포커스 트랩·열기 버튼 복귀·배경 스크롤 잠금을 제공한다. 840px 미만에서는 A4 문서를 왼쪽부터 열고 좌우 안내·버튼을 고정하며 로드 실패 뒤 같은 화면 재시도를 제공한다. | 키보드·보조기술과 모바일에서 문서 일부를 놓치거나 오류 뒤 다시 진입하는 문제 방지 |
| D34-4 | 입고·고객 배송 완료 뒤에도 확정 문서번호·revision·스냅샷은 불변이다. | 종결 후 재조회·재인쇄가 당시 거래 원장과 일치 |

- **화면·API**: 기존 관리자 선적 모달과 협력사 발송 카드의 [견적서]/[거래명세서],
  기존 관리자·협력사 quotation/statement 조회 API를 사용한다. DB schema·migration과 API
  계약 변경은 없다.
- **검증**: `journey-bom-trade-documents.e2e.test.ts` 7단계가 Case 2건 묶음 주문·결제,
  PO 2건 견적서 박제와 역할 간 동일성, 사업자정보 변경 비소급, 국내 묶음 Packing R0→R1,
  출고·입고·고객 완료와 완료 후 문서 불변을 검증한다. 실제 관리자·협력사 화면, 390px
  포커스·좌우 이동, 1회 잘못된 응답 뒤 재시도까지 포함한다.

### 6.27 Case 영구 삭제·초기화 안전 경계 완주 — D35 (2026-08-11)

D14에서 구현한 Case 강제 삭제를 정상 성공만이 아니라 영카트 주문·감사 원장·동시 변경과
접근성 경계까지 실데이터로 검증한다. 삭제 검증용 Case는 주행 중 생성한 대상만 사용한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D35-1 | 삭제 전에 서버가 Case·주문·발주·선적·파일 영향을 다시 계산하고 SHA-256 프리뷰 토큰을 발급한다. 프리뷰 뒤 Case나 연결 원장이 바뀌면 같은 화면 요청도 `STALE_PREVIEW`로 거부한다. | 오래된 화면이 달라진 삭제 범위에 그대로 동의하는 경쟁 조건 방지 |
| D35-2 | `audited`는 관리자·사유·삭제 영향의 최소 SmartBOM 감사행과 단독 주문의 영카트 삭제 백업을 남기며, `reset`은 둘 다 남기지 않는다. 단독 결제 주문은 별도 강제 체크로만 허용하고 공유 주문은 어떤 강제 플래그로도 우회하지 못한다. | 운영 삭제와 테스트·오입력 초기화의 기록 정책을 분리하고 다른 Case 거래 경계를 보존 |
| D35-3 | 삭제 레이어의 영향·최종 확인·결과는 각각 이름 있는 modal dialog이며 단계마다 포커스를 안으로 옮기고 Tab을 가둔다. 배경 스크롤을 잠그고 닫은 뒤 열기 버튼으로 복귀하며, 영향 조회 실패는 같은 화면에서 재시도한다. | 키보드·보조기술 사용자가 위험 범위나 완료 결과를 놓치고 배경을 조작하는 문제 방지 |
| D35-4 | 삭제 성공 시 상세 observer는 즉시 재조회하지 않고 캐시를 stale 처리한다. 결과를 확인하고 목록으로 이동한 뒤 최신 목록을 읽는다. | 정상 삭제 직후 이미 사라진 Case·RFQ·PO를 재조회해 404를 연속 발생시키는 화면 경합 제거 |

- **화면·API**: 기존 `/app/admin/smartbom/cases/:id` 위험 구역과
  `GET /admin/bom-quotes/:id/force-delete-preview`,
  `POST /admin/bom-quotes/:id/force-delete`를 사용한다. API 계약·DB schema·migration 변경은 없다.
- **검증**: `journey-bom-case-deletion.e2e.test.ts` 7단계가 audited 일반 삭제, reset 미입금
  주문 삭제, 결제 주문 이중 확인과 두 감사 원장, 공유 주문 UI/API 차단, stale 프리뷰,
  실패 재시도와 390px 레이어를 검증한다. 최종 주행에서 7/7 통과, 고객·관리자 pageerror와
  예상 밖 HTTP 오류는 모두 0건이었다.

### 6.28 Case 일괄 삭제 혼합 결과 안전 경계 완주 — D36 (2026-08-11)

D35의 단일 Case 삭제 규칙을 진행현황 목록의 혼합 선택으로 확장한다. 일부 Case가 보호되거나
실행 직전에 바뀌어도 삭제 가능한 나머지 작업은 완료하고, 실패 대상의 선택과 원장은 보존한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D36-1 | 일괄 영향 화면은 Case별 결과를 삭제 가능·결제 강제 가능·보호·조회 실패로 나누고, 전체 또는 일부 조회 실패를 같은 레이어에서 다시 확인할 수 있게 한다. | 한 건의 일시적 조회 실패가 전체 선택을 막거나 실패 Case를 삭제 가능 대상으로 오인하는 문제 방지 |
| D36-2 | 결제 주문은 관리자가 별도로 강제 포함하며, 실행 대상 수가 바뀌면 기존 복구 불가 확인을 즉시 해제한다. 공유 주문은 일괄 작업에서도 항상 제외한다. | 확인 당시 범위와 실제 삭제 범위를 일치시키고 다른 Case가 공유하는 거래 원장을 보존 |
| D36-3 | 실행은 Case별 최신 프리뷰 토큰으로 독립 처리한다. 한 Case가 `STALE_PREVIEW`로 실패해도 나머지를 계속 삭제하고 결과에서 성공·실행 실패·사전 제외를 구분한다. | 부분 경합을 전체 실패로 확대하지 않으면서 관리자가 남은 작업을 정확히 재검토하도록 지원 |
| D36-4 | 결과를 닫으면 성공 ID만 목록 선택에서 제거하고 실패·보호 ID는 선택된 채 유지한다. 일괄 레이어도 단계별 이름·포커스 트랩/복귀·배경 스크롤 잠금과 390px 안전 표시를 제공한다. | 재선택 비용과 위험 대상 누락을 줄이고 작은 화면·키보드에서도 작업 맥락을 보존 |

- **화면·API**: 기존 `/app/admin/smartbom` 목록과 Case별
  `GET /admin/bom-quotes/:id/force-delete-preview`,
  `POST /admin/bom-quotes/:id/force-delete`를 재사용한다. API 계약·DB schema·migration 변경은 없다.
- **검증**: `journey-bom-bulk-deletion.e2e.test.ts` 7단계가 일반·결제·stale·조회 재시도·공유
  주문 Case 5건의 혼합 선택, 3건 부분 성공과 2건 유지, 성공 ID만 선택 해제, 감사행 3건,
  결제 주문 백업과 공유 주문 불변, 3단계 접근성 및 390px 표시를 교차 검증한다. 최종 주행에서
  7/7 통과, 고객·관리자 pageerror와 예상 밖 HTTP 오류는 모두 0건이었다.

### 6.29 배송 후 고객 문제 접수·관리자 해결 — D37 (2026-08-11)

영카트 주문 종결과 별개로 누락·파손·오배송·품질 문제를 추적하는 사후 대응 축이다. 고객 접수만으로
주문 취소·환불·재발송을 자동 실행하지 않으며, 관리자가 실제 후속 조치를 별도 운영한 뒤 고객에게
약속한 내용과 상태 전이를 클레임 원장에 남긴다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D37-1 | 고객은 현재 BOM 주문행과 주문 헤더가 모두 `배송` 또는 `완료`이고 행이 취소·반품·품절·삭제가 아닐 때만 접수한다. 서버가 매 요청마다 영카트 상태를 다시 읽고 배송 전 직접 호출도 409로 거부한다. | 부분 상태 변경된 미배송 행의 문의를 배송 사고로 기록하거나 닫힌 주문행을 되살리는 상태 모순 방지 |
| D37-2 | 접수는 Case·주문번호·결제 상태, 선택한 MPN·제조사·주문수량·문제수량을 `sp_bom_claim*`에 박제한다. `activeKey` unique로 같은 현재 주문행에는 `open/reviewing` 한 건만 두고 종결 시 키를 해제한다. | 견적·Case가 이후 바뀌어도 당시 고객 주장과 주문 근거를 보존하고 동시 중복 접수를 DB에서도 차단 |
| D37-3 | 상태는 `접수됨(open) → 검토 중(reviewing) → 해결 완료(resolved) 또는 처리 불가(rejected)` 단방향이다. 관리자 PATCH는 `expectedVersion`을 비교하고 모든 전이를 append-only 이벤트로 남긴다. | 두 관리자의 동시 처리로 답변이 덮이거나 검토 없이 종결되는 사고 방지 |
| D37-4 | 접수와 관리자 답변은 영카트 주문·결제·재고, BOM 확정 견적·PO·선적을 자동 변경하지 않는다. 해결 방식은 대체품 발송·환불 별도 협의·차감/보상 협의·기술 안내라는 운영 약속만 기록한다. | 서비스 응대 기록과 실제 금전·물류 실행의 책임 경계를 분리 |
| D37-5 | 활성 클레임이 있으면 Case 삭제 프리뷰에 `OPEN_CLAIM`을 추가하고 결제 주문 강제 삭제 확인으로도 우회하지 못한다. 종결 클레임은 Case와 FK를 두지 않아 이후 삭제에도 보존한다. | 처리 중 고객 대응 근거 유실 방지와 종결 감사 원장의 독립성 확보 |
| D37-6 | 고객 모바일 하단 진입은 주문 뒤 `주문·문제 접수`로 바꾸고, 접수 모달과 관리자 상세는 이름·포커스 트랩/복귀·배경 스크롤 잠금·390px 안전 표시를 제공한다. 내부 모달 Escape는 바깥 주문 패널을 닫지 않으며, 처리 후 사라지는 버튼 대신 상태 영역으로 포커스를 보낸다. | 사후지원 기능 발견성, 중첩 레이어 키보드 조작, 처리 완료 뒤 포커스 유실 방지 |

- **화면·API**: 고객 `/app/bom/:id`의 배송 후 문제 접수 패널과
  `GET|POST /bom/quotes/:quoteId/claims`, 관리자 `/app/admin/smartbom/claims` 및
  `GET /admin/bom-claims`, `GET|PATCH /admin/bom-claims/:id`를 추가한다. 사이드바 `완료·클레임`
  배지는 새 접수+검토 중 합계이며 Case로 왕복할 수 있다.
- **마이페이지 진입점(2026-08-25)**: sp-php `/shop/as`(문의 > A/S 접수)의 **부품 BOM 탭**이
  `GET /api/bom/claims/mine?scope=open|all`(접수할 주문 = 최근 50 배송·완료 주문행 중 견적
  있고 진행 중 접수 없는 것 + 내 접수 내역 + openCount)을 소비한다. 접수 폼은 여전히
  `/app/bom/:id` 한 곳이라 행은 그리로 보낸다. PCB 탭과 사전을 공유하지 않는다(브리지
  `extend/sp_bom_claim.extend.php` 별도). 정본: docs/PCB_PARTNER_TRACK.md P5-b.
- **DB**: add-only migration `20260811110000_add_bom_claim_workflow`이 `sp_bom_claim`,
  `sp_bom_claim_item`, `sp_bom_claim_event`를 추가한다. 영카트 `g5_*` 변경은 없고 기존
  `getOrderInfoByCtId` 접근 카탈로그만 재사용한다.
- **검증**: `journey-bom-claims.e2e.test.ts` 7단계가 배송 전 차단, 배송·완료 자격, 복수 품목
  390px 접수, 중복·Case 삭제 보호, 관리자 순차 전이·stale version, 해결 답변, 다음 접수 자격과
  주문·결제 불변을 UI/API/DB로 교차 검증한다. 독립 재주행 2회 모두 7/7 통과했고 고객·관리자
  pageerror와 예상 밖 브라우저 HTTP 오류는 모두 0건이었다.

### 6.30 고객 BOM 소유권·직접 URL 복구 경계 — D38 (2026-08-11)

고객 Case의 URL을 알게 된 다른 회원이나 관리자라도 고객 API의 회원 소유권을 우회하지 못하게 하고,
삭제·권한·주소 오류와 일시 장애를 고객이 다음 행동을 선택할 수 있는 화면 상태로 구분한다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D38-1 | 고객 BOM 상세·파일·변경·견적요청·주문·클레임·삭제는 매 요청 `mbId` 소유권을 확인하고 타인과 미기록 ID를 같은 404로 은닉한다. 관리자도 고객 API에서는 예외가 아니며 운영 조회는 `requireAdmin` 전용 API만 사용한다. | URL 추측으로 존재 여부·품목·거래 상태가 노출되거나 관리자 권한이 고객 컨텍스트를 오염시키는 사고 방지 |
| D38-2 | SPA는 양의 signed BIGINT 범위가 아닌 `:id`를 API 호출 전에 영구적인 잘못된 주소로 분류한다. 숫자형 404는 삭제·비소유를 구분하지 않고, 5xx는 같은 화면의 명시적 재시도로만 회복한다. | 깨진 링크를 서버 장애로 오인해 무한 재시도하거나 범위 밖 ID가 API 400/500을 만드는 불필요한 오류 제거 |
| D38-3 | 최초 상세 조회 실패는 빈 본문 대신 이름 있는 alert 카드로 표시하고 카드에 포커스를 보낸다. 404·잘못된 주소의 첫 행동은 `내 BOM 내역`, 5xx의 첫 행동은 `다시 시도`이며 390px에서도 문서 가로 넘침이 없다. | 오류 원인과 복구 경로를 인지하지 못한 채 막히거나 모바일에서 보조 행동을 먼저 선택하는 마찰 방지 |
| D38-4 | 익명 고객은 로그인 URL에 원래 `/app/bom/:id`를 보존하고, 비관리자는 관리자 컴포넌트·API를 호출하기 전에 앱 홈으로 복귀한다. | 인증 후 작업 맥락 보존과 클라이언트 가드 단계의 불필요한 권한 요청 차단 |

- **화면·API·DB**: 고객 `/app/bom/:id`의 최초 조회 오류 상태와 공용 BIGINT 라우트 ID 검증을
  추가한다. 기존 고객/관리자 API 소유권을 그대로 검증하며 계약·DB schema·migration 변경은 없다.
- **검증**: `journey-bom-access-control.e2e.test.ts` 6단계가 소유 고객 조회, 타 회원 8개 단건
  경로와 배치 주문 은닉·DB 불변, 390px 404와 비숫자 무호출, 503 재시도, 익명·비관리자 가드,
  관리자 전용 경계를 UI/API/DB로 교차 검증한다. 최종 독립 주행 2회 모두 6/6 통과했고 세 역할의
  pageerror는 0건이며 HTTP 404·503은 시나리오가 의도적으로 만든 응답만 관측했다.

### 6.31 운송수단(항공/해상) — D39 (2026-08-16)

PCB 트랙에 먼저 세운 축(docs/PCB_PARTNER_TRACK.md)을 BOM 선적에도 옮겼다. **공용 사전**
(`SHIPMENT_TRANSPORTS`)을 `bom-po.ts`에 두고 PCB가 그것을 쓴다 — 같은 실물 축을 두 트랙이
다른 어휘로 부르면 협력사가 화면마다 다른 말을 듣는다.

| 결정 | 내용 | 이유 |
| ---- | ---- | ---- |
| D39-1 | `sp_bom_shipment.transport`(air\|sea, NULL 허용, **컬럼 default 없음**) 신설. 국제 전용이며 국내에서 오면 서버가 버린다(`upsertShipment` 의 `mode === 'international'` 게이트 — 기존 shipDate 관례와 동형). | mode(국경)와 직교하는 축이고, default 를 두면 "명시적 항공"과 "이 축 도입 전 데이터"를 영영 못 가른다 |
| D39-2 | 첨부 사전에 `bill_of_lading`(라벨 `B/L`) 추가. 화면은 사전 전체가 아니라 **인보이스 + 수단이 정한 운송서류 1종**만 줄 세운다(`docKinds`). | 해상 발송에 AWB 줄이 함께 서면 "둘 다 내야 하나"로 읽힌다. 이미 올라온 반대편 서류는 수단을 되돌리면 다시 보인다(삭제하지 않는다) |
| D39-3 | 수단이 바뀌면 서버가 `carrier`·`trackingNumber`·`trackingUrl` 을 함께 비운다. 이 정리 스프레드는 carrier 스프레드보다 **앞**에 둔다. | 항공사명 + 해상 B/L 번호 같은 모순 방지. 수단 변경과 새 운송장 입력이 한 요청에 오면 뒤에 오는 새 값이 이겨야 한다 |
| D39-4 | 협력사는 '선적 요청'에서만 고르고(바꾸려면 되돌리기), 관리자는 선적 모달에서 언제든 고친다. | 협력사 쪽은 전이 게이트가 원칙, 관리자 쪽은 임의 조작이 원칙 — 기존 두 화면의 성격을 그대로 따른다 |

- **동반 교정**: `toShipmentFileMeta` 판정을 손으로 나열한 종류 비교에서 **계약 사전 파싱**으로
  바꿨다(PCB 쪽은 그 방식이라 08-15 신설 종류가 `invoice` 로 접혔다 — 같은 함정을 BOM 이 사전
  확장과 동시에 밟을 뻔했다). 모르는 종류는 접지 말고 뺀다.
- **범위 밖**: 상업송장(`BomInvoiceData`)의 `By Air`/`By Sea` 표기. 엑셀 렌더러·초안 저장까지
  파급되고 두 트랙의 송장 양식 변경은 실무 확인이 필요하다 — 지금은 생성기 밖에서 처리한다.
- **화면**: 협력사 카드는 '선적 요청' 폼 맨 위에 라디오(항공 특송·AWB / 해상 선박·B/L),
  관리자 선적 모달은 국제일 때만 셀렉트, 물류 워크큐·카드 요약에 수단 배지.
- **검증(08-16 실주행)**: `journey-bom-split` 9/9 · `journey-bom-trade-documents` 7/7 ·
  `journey-bom-claims` 7/7 · `journey-bom-domestic` 11/12 — 선적 쓰기 경로(발송 생성·QR
  포장·Invoice·AWB·선적·도착·통관·입고·고객 배송)를 실제로 태웠고 HTTP ≥400 0건·pageerror
  0건. 유일한 실패 `B02`(고객 견적의 세트·예비 수량 반영)는 선적 축과 접점이 없는 별건이었고
  **원인을 규명해 교정했다** — 축퇴 행의 `orderQty` 미갱신(정본 docs/BOM_QUOTE.md 동명 절).
  교정 후 `journey-bom-domestic` 12/12.
- ⚠ **BOM 여정 실행 전제**(08-16 실측, 다음 주행자용): ①`NODE_OPTIONS=--use-system-ca`
  없으면 Node fetch 가 mkcert 인증서를 거부해 `local-web 도달 실패`로 죽는다(package.json
  스크립트엔 이미 있다 — 손으로 vitest 를 부를 때 빠뜨리기 쉽다) ②협력1·협력2 의
  `capabilities` 에 `bom_rfq` 가 있어야 한다(PCB 트랙 작업 중 `pcb_rfq` 만 남아 있었다)
  ③고객 계정 `e2e-customer` 가 g5_member 에 실재해야 한다(부재 시 그누보드 로그인 화면에서
  멈춘다 — 비밀번호는 `.env.e2e` 값으로 `create_hash()`(lib/pbkdf2.compat.php) 해시)
  ④`journey-bom-revision` 은 **부품 카탈로그 전제**가 더 있다: 스펙이 이름으로 집는 5개 MPN이
  `sp_part` 에 색인+유가격 오퍼와 함께 있어야 한다(`catalogFixture`). 카탈로그는 **공급사
  검색된 부품만 쌓이는 캐시**라 한 번도 검색된 적 없는 MPN은 없다 — 정규 경로
  `POST /api/bom/parts-search/supplement {q, waitForCatalog:true}`(부품 변경 화면이 쓰는 그
  API)로 채운다. 직접 INSERT 금지(공급사 원본·가격·스펙이 함께 필요하다). 그리고 ES 유령
  문서가 있으면 검색은 되는데 구매 조건이 안 열린다 — docs/PARTS_SEARCH.md 운영 절차의
  'ES 유령 문서' 항 참조(처방: `parts:reindex --recreate`).

### 6.32 회신 비교 진입 시 3사 최신 시세 재조회 (2026-08-19)

[회신 비교·선정]이 사람 협력사 회신만 비교하던 공백을 닫았다. 진입 클릭 한 번이
관리자의 명시적 최신 확인 의사이며, 정확 품번 품목은 DigiKey·Mouser·UniKeyIC에
모두 강제 라이브 조회한 뒤 사람 회신과 같은 행에서 선정한다.

- **판단 경계**: 대상 행은 sp-engine이 이미 박제한 `selectionMode='exact'`로만 고른다.
  sp-node/sp-vue의 문자열 비교로 exact를 새로 만들지 않는다.
- **캐시 안전**: 새 `force_live` 옵션은 SQLite 캐시를 전역 삭제하지 않고 이 잡의 읽기만
  miss로 보며, 성공 응답은 실캐시에 다시 쓴다. `cache_only`·`reset_cache`·`force_live`는
  서로 배타적이다.
- **스냅샷 보호**: 재조회 완료는 후보·trace만 갱신하고 현재 `selectedOffer`·협력사
  `SpBomRfqItem`을 덮지 않는다. 공급사 선정은 exact + `manualSelectable` + 구매가능
  엔진 조건을 서버가 다시 확인하고 `selectedRfqItemId` 포인터만 해제한다.
- **비교 기준**: 열은 현재 선정 / DigiKey / Mouser / UniKeyIC / 사람 협력사 순.
  [품목별 최저가 일괄 선정]은 단가가 아니라 MOQ·주문배수·수량 price break를 반영한
  실효 행합계를 비교한다.
- **재진입 복원**: 모달을 다시 열면 저장된 `selectedOffer.offerKey`로 협력사 `rfq:*`
  회신을 즉시 체크하고, API 공급사는 최신조회 후 동일 offerKey(없으면
  supplier+SKU+packaging 동일성)를 찾아 해당 공급사 체크박스를 복원한다. 사용자가
  새로 고른 행은 후속 폴링이 덮지 않고, 최신 결과에서 조건이 사라진 행은 `현재 선택
  유지`로 축퇴하며 경고한다. 적용하지 않고 닫은 모달 로컬 선택은 복원하지 않는다.
- **선정 공급사 투명성**: RFQ 패널에 DigiKey·Mouser·UniKeyIC 3사를 항상 카드로 놓고,
  선정된 사람 협력사를 같은 횡에 추가한다. 카드의 품목 수·합계와 상세 모달의 MPN·
  제조사·SKU·포장·주문수량·단가·행 합계는 현재 `selectedOffer`와 RFQ offerKey에서 파생하며
  별도 행을 생성하거나 공급사 API를 호출하지 않는다. 카드·상세 모달은 공용 surface/
  ink 토큰으로 라이트·다크를 같이 지원하고, 품목 보기 카드에 hover 이동·색·그림자 효과를
  두지 않는다.
- **부분 실패**: 어느 한 공급사가 실패해도 나머지 가격과 협력사 회신은 계속 선정할 수
  있고, 헤더와 빈 셀은 `조회 실패` / `해당 품번 결과 없음` / `미실행`을 구분한다.
- **실증(08-19)**: 로컬 관리자 Case #1070의 정확 품번 30행으로 실행해
  DigiKey 33·Mouser 38·UniKeyIC 27 API 호출, 3사 완료 배지, 재고·MOQ·포장·KRW
  실효가 렌더, 빈 품번 셀 71개 구분, 브라우저 error/warn 0건을 확인했다.

### 6.33 BOM 국제 선적의 샘플피씨비 운송(Case ID) — D40 (2026-08-19)

PCB 국제 선적을 기준으로 BOM 국제 선적에도 **누가 운송을 계약하는가**를 분리했다.
협력사는 선적 요청 체크리스트에서 `내 운송 계정으로 직접 발송` 또는
`샘플피씨비 운송 → 발송 참조번호(Case ID) 요청`을 고른다.

- **원장**: `sp_bom_shipment`에 `caseRefRequestedAt`·`caseRefNote`·`caseRef`·
  `caseRefFilledAt`을 추가한다. 상태 사전과 전이 주체는 바꾸지 않는다.
- **게이트**: Case ID 갈래의 국제 실선적은 Case ID, 운송장 번호, 운송수단별 서류
  (항공 AWB / 해상 B/L)를 서버가 모두 강제한다. 직접 발송 갈래는 기존처럼 운송서류와
  운송장 입력이 선택이며, 국내 발송은 갈래 밖이다.
- **화면**: 협력사 카드는 BOM 고유 `선적 리스트·QR`을 첫 단계로 유지하고 Invoice →
  운송수단 → 발송 방식 → 출고예정일 순의 번호 체크리스트를 제공한다. 요청 뒤에는
  `내가 제출한 서류`와 `샘플피씨비 처리·회신`을 분리한다. 관리자 모달에는
  Invoice 확인·수정 → AWB/B/L → Case ID·운송장 처리 스트립을 둔다. Case 상세 발주 패널과
  물류 워크큐는 `Case ID 요청` 배지를 같은 원장에서 파생한다.
- **BOM 고유 불변식**: 부품별 포장 수량·LOT·Date Code·QR 원장, PDF Invoice 자동 첨부와
  XLSX 다운로드, 완료·입고 이후 문서 잠금을 유지한다. PCB 전용 MD 2구간·직송·박스 QR은
  옮기지 않는다.
- **문서 종류**: BOM은 `Invoice`·`AWB`·`B/L`만 허용한다. PCB의 `TEST Report`와
  `원산지증명원`은 계약·API·화면 어느 곳에도 추가하지 않는다.
- **알림**: 요청은 관리자 메일에 Case ID 요청·메모를 싣고, 관리자가 실선적하면 협력사
  메일에 Case ID 값을 동봉한다. 사후 요청·단독 입력 경로도 정정용으로 유지한다.
- **실증(08-19)**: additive migration 적용 후 `bom-caseref.e2e.test.ts` 4/4 통과 — 해상
  요청 박제·관리자 큐 신호·`CASE_REF_REQUIRED`·`MISSING_BL_FILE` 게이트·B/L+Case ID+
  운송장 동시 실선적·배지 해제를 확인했고, 픽스처 잔재는 quote/file 모두 0건이다.

### 6.34 Mouser 카트 인계 보강 — D41 (2026-08-22)

**증상**: 관리자 BOM 발주에서 Mouser 발주가 "카트 담김 · N행"으로 성공 표시되는데, 구매담당이 Mouser 에서
보면 아무것도 없다 — "처음엔 되는 것처럼 보였지만 안 된다".

**원인 규명(실측)** — 플랫폼 코드가 아니라 Mouser 카트 모델 + 인계 UI 의 조합:
- `POST /api/v1/cart/items/insert` 는 정상(PO 154·165 의 externalRef 에 CartKey·행·합계가 정확히 박제, 1행
  테스트 insert→GET 즉시·14분 유지). 주문 키는 `order/options/query` 로 **SAMPLEPCB CO., LTD(KR/KRW) 계정**임을 확인.
- 그러나 **API 카트는 웹의 '현재 장바구니'가 아니라 계정의 별도 카트**(로그인 후 '저장한 장바구니' 영역)이고,
  **하루쯤 지나면 비어 있었다**(08-19·08-21 운영 카트·6월 레거시 카트 4건 모두 0행, 계정 주문 이력엔 해당 품목 없음 =
  주문으로 소진된 것 아님). TTL 인지 웹 로그인 병합/정리인지는 Mouser 내부라 미확정(테스트 카트 `0bbf99c4…` 로 추적).
- `GET /api/v1/cart?cartKey=` 는 **존재하지 않는 임의 키에도 200+빈 카트를 에코** → "빈 카트"는 존재 증명이 아니다.
- `POST /api/v1/cart`(전체 교체)는 **임의·소멸 키에도 그 키로 카트를 (되)살린다** → 발주서당 CartKey 고정이 가능.
- 기존 UI 는 `mouser.kr/Cart/`(현재 장바구니) 링크만 열고 CartKey 를 안 보여줬다(레거시는 토스트에 CartKey 표시).

**결정 — 카트 방식은 유지(D20 범위 불변: 실결제는 구매담당이 Mouser 에서)하고 인계를 4갈래로 보강**:
1. **발주서당 CartKey 고정 + [다시 담기] = 같은 키 전체 교체**(`mouserCartReplace`, POST /cart). 저장한 장바구니에
   카트가 쌓이지 않고, 사라진 키도 같은 키로 되살아난다. 교체가 거부되면 새 카트로 1회 폴백. `refilledCount` 박제.
2. **[카트 상태 확인]** `POST …/pos/:poId/external/check` — Mouser GET 으로 카트 내용을 **발주 품목과 행 단위 대조**
   (`compareMouserCart`: 없음·수량 n→m·발주 외)해 `checkedAt/liveLineCount/liveMerchandiseTotal/liveCurrencyCode/
   liveMatches/liveDiff/checkError` 로 박제. 실행 응답도 그 순간의 카트라 실행 직후 live* 를 함께 채운다. 박제가 따르니
   POST(§7 "조회 무부작용"). Case 진입 시 마지막 확인이 **10분**(`BOM_PO_EXTERNAL_CHECK_STALE_MS`)을 넘긴
   issued Mouser PO 는 자동 재확인(세션당 1회). "담았다(state)"와 "지금도 담겨 있다(live)"를 가른다.
3. **CartKey·담은 시각·안내 노출(접힘 기본)** — 패널 카트 박스는 **한눈 줄**(담김 n행 · 합계 · 시각 · 상태 라벨
   `상태 미확인`/`✓ 일치(오래됨)`/`⚠ 카트 비어 있음`/`⚠ 내용 다름(n행)`/`⚠ 확인 실패`) + **버튼 줄**([카트 상태 확인]·
   [다시 담기]·[Mouser 열기]·[자세히]) 두 줄이 기본이고, [자세히]를 펼치면 CartKey(앞 8자+복사)·다시 담기 횟수·
   확인 시각/불일치 목록/실패 사유·[가져오기 파일(.csv)]·안내("SamplePCB 계정 로그인 → '저장한 장바구니'에서 이
   CartKey 카트 선택")가 나온다 — 내용을 늘리지 않고 필요할 때만 보이게(사용자 요청).
   **DigiKey 리스트 블록도 같은 틀**(한눈 줄 `리스트 생성됨 n행 · 시각 · 1회용 URL` + 버튼 줄 [열기]·[재발급]·[자세히],
   펼치면 listName·재발급 횟수·설명·[가져오기 파일], `digikey-list-box`)로 맞추고 재발급 횟수를 같은 칸(`refilledCount`,
   "재발급 n회")에 박제한다 — 두 공급사 박스가 한 문법으로 읽힌다(e2e 가 골격 클래스·줄 수 동형을 기계 대조).
4. **가져오기 파일** `GET …/pos/:poId/external/import-file` — API 카트와 무관한 우회로. UTF-8 BOM·CRLF csv,
   열 = 공급사 품번(Mouser/Digi-Key/Supplier Part Number)·수량·MPN·제조사·설명, SKU 없는 행은 품번 칸을 비워
   MPN 으로 찾게 한다 → Mouser 장바구니 '스프레드시트 업로드'에 올린다. 공급사 발주서(supplierCode) 전부에 제공.
- 대안으로 검토·보류: Mouser Order API 실주문(`SubmitOrder=true`, 레거시 `placeOrder` 보존) — 회사 카드로 실결제가
  나가는 금전 행위라 사용자 결정 없이는 켜지 않는다. 미리보기(`SubmitOrder=false`)도 호출마다 카트가 쌓여 레거시가 이미 접었다.

**✅ 구현(2026-08-22)**: `lib/supplier-order.ts`(`mouserCartInsert/Replace/Get` + `MouserCartSnapshot`, 0행은 실패로),
`lib/bom-po-external.ts`(순수: `compareMouserCart`·`describeMouserCartDiff`·`buildSupplierImportCsv`),
`lib/bom-po.ts`(`executeExternalPo` 고정 키 재충전·`checkExternalPo`·`loadPoImportFile`), 라우트 2개, 계약
`BomPoExternalRef` live* 확장 + `bomPoExternalCheckStale`, 웹 `useCheckExternalPo`·`downloadBomPoImportFile`·
`BomPoPanel` 카트 박스·Case 페이지 자동 확인/다시 담기 확인창. **검증**: vitest 15(클라이언트 fetch 모킹·순수 함수) +
**e2e `bom-mouser-cart-handoff` 11/11 실 Mouser·DigiKey API**(담기→확인→Mouser 직접 비움→0행 감지→같은 키 재충전→
변조(수량·품번) 감지·복구→csv BOM/헤더/escape→409 경계→Case 화면 박스·[카트 상태 확인] 왕복·비어 있음 경고→
다시 담기 확인창→진입 자동 확인→DigiKey 리스트 박스 동형·재발급), vue-tsc·tsc·eslint green. 옵트인 `MOUSER_E2E=1`(`pnpm -F e2e e2e:mouser`) —
SamplePCB Mouser 계정에 e2e 카트가 하나 생겼다 끝에 비워진다.

**남은 확인(사용자)**: ① Mouser 웹 로그인 후 '저장한 장바구니'에 API 카트가 어떤 이름/키로 보이는지 — 안내 문구를 그
실제 화면에 맞춰 다듬는다. ② 장바구니 '스프레드시트 업로드'가 이 .csv 를 열 매핑 없이 받는지. ③ 테스트 카트
`0bbf99c4-2e4a-490c-b59c-b2ade3e09a99`(08-22 08:16 KST, 1행) 가 다음 날 비면 "API 카트 하루 내 소멸" 확정.

### 6.35 공급사 봉투 라벨 바코드 입고 스캔 — D42 (2026-08-22)

**요구**: DigiKey·Mouser 에서 물건을 받았을 때 봉투 바코드를 찍어 어느 발주 품목이 몇 개 왔는지 추적하고 싶다.

**조사 결과(실측)**:
- **DigiKey** — 공식 Barcoding API v3 있음(`api.digikey.com/Barcoding/v3`): `ProductBarcodes/{1D}`·`Product2DBarcodes/{2D}`
  (DigiKeyPartNumber·MPN·Quantity + 2D 는 SalesorderId·InvoiceId·PurchaseOrder·CountryOfOrigin·LotCode·DateCode)·
  `PackListBarcodes`/`PackList2DBarcodes`(패킹리스트 → 주문 라인 전체). OAuth2 + `X-DIGIKEY-Client-Id`, 2D 의 RS/GS 는
  `\u241E`/`\u241D` 로 인코딩. 우리 파츠엔진의 client_credentials 앱으로 토큰은 나오고 Product Information v4 는 200 이지만 Barcoding 은 **401** —
  공식 페이지 명시 **"Only 3-legged OAuth"**(Product Information 은 "Both 2 and 3-legged"). 즉 앱 권한 문제가 아니라 관리자가
  DigiKey 로그인으로 authorization code 를 한 번 주고 refresh token(90일)을 보관하는 3-legged 연결이 있어야 쓸 수 있다. 당장은 쓰지 않는다.
- **Mouser** — 바코드 API **없음**(스웨거 전수: Search·Cart·Order·Order History). 주문 대조는 `GET /api/v1/order/{orderNumber}`
  (OrderLines 의 MouserPartNumber·Quantity)로 가능.
- **두 곳 봉투 라벨의 2D(Data Matrix/QR)는 ECIA 라벨 규격(EIGP-114, ISO/IEC 15434 Format 06)** — 헤더 `[)>␞06␝`, 구분 ␝,
  식별자 P/30P 공급사 품번·1P MPN·Q 수량·K 고객 주문번호·1K 공급사 주문번호·10K 송장·11K 패킹리스트·4K/14K 주문 행·1T lot·
  9D/10D date code·4L 원산지·1V 제조사(구형 Mouser 는 `>[)>06␝` 헤더, Mouser 는 K 에 자기 주문번호). InvenTree 가 같은 방식으로
  두 공급사 라벨을 **API 없이 로컬 파싱**한다 → 우리도 그렇게 한다.

**결정 — 로컬 파싱 + 별도 입고 원장**:
- `lib/supplier-barcode.ts`(순수): 스캐너 출력 정규화(제어문자 그대로·␞␝␄ 가시 치환·`<RS>`/`<GS>` 토큰·`\x1e` 이스케이프·끝 CR/LF) →
  ECIA 필드 → 공급사 판정(30P/…Z → digikey, `-ND` → digikey, 1V/14K → mouser, 그 외 unknown). 비ECIA(LCSC JSON·TME 텍스트)는 null.
- **원장 `sp_bom_receiving_scan`**(additive migration `20260822120000_add_bom_receiving_scan`): 스캔 1건 = 1행, 매칭된
  발주 품목이 없어도 남기고(미매칭 추적) 잘못 찍은 건 `voidedAt` 로 취소(삭제 아님). **패킹 리스트(D24)에 바로 쓰지 않는 이유** =
  D24-1 이 "포장 수량 합계 = 발주 수량" 을 저장 조건으로 두어 부분 입고를 담을 수 없다. 전량 입고 뒤 패킹 리스트로 옮기는 건 후속.
- 라우트 `/api/admin/bom-receiving`(requireAdmin): `POST scan`(대조만·무부작용 — 열린 공급사 발주 품목과 SKU(우선)/MPN 정규화
  대조, 라벨 공급사와 같은 공급사 발주로 좁힘) · `POST scans`(박제 — 수량은 수기 > 라벨 Q, 없으면 409 QUANTITY_REQUIRED; 마감 PO
  409 PO_CLOSED; 사람 협력사 PO 409 NOT_SUPPLIER_PO) · `GET scans?poId&includeVoided` · `DELETE scans/:id`(void, 재취소 409) ·
  `GET pos/:poId`(품목별 발주/입고/스캔 수, complete·overReceived).
- 화면 = **선적·배송 페이지의 통합 스캔 박스**(별도 메뉴 없음 — 사용자 결정 "수동으로 선적 처리하니 선적·배송에 같이"): 입력 하나가
  우리 포장 QR/라벨(`PKG-…`·64자 토큰·QR URL → 부품 QR 추적 화면)과 공급사 봉투 라벨(`[)>…` ECIA·1D → 같은 페이지의 입고 패널
  `BomReceivingPanel`)을 가른다. 패널 = 라벨 필드·후보 → [입고 기록]/[미매칭으로 기록], "후보가 하나면 바로 기록" 자동 모드(기본 on),
  방금 기록한 발주서 진행 카드(전량/초과 배지·Case 열기), 최근 입고 스캔(접힘·취소 포함 토글·취소), DigiKey 연결 칩. 옛 주소
  `/smartbom/receiving` 은 선적·배송으로 리다이렉트(쿼리 보존 — OAuth 복귀도 선적·배송). 조달 선적 워크큐 행에 **"입고 스캔 n/총"**
  배지(`AdminBomShipmentCrossItem.receiving`, 묶음 전체 공급사 PO 합). 2단계 후보 = 전량 스캔 → 패킹 리스트(D24) 자동 초안 → QR.

**✅ 구현·검증(2026-08-22)**: vitest `supplier-barcode.test` 8(골든 = InvenTree DigiKey/Mouser 라벨 승계) + e2e
`bom-receiving-scan` 6/6(대조 무부작용·Q 박제·complete/overReceived·void·취소 포함 목록·Mouser MPN 대조+lot/dc·미매칭·
QUANTITY_REQUIRED·PO_CLOSED·비ECIA·401·화면: 메뉴·가시 치환 입력·자동 기록·진행 카드·취소), tsc·vue-tsc·eslint green.
**DigiKey 3-legged 연결(같은 날 추가)**: `lib/digikey-oauth.ts` + `/api/admin/digikey`(status·oauth/start·connection 삭제, requireAdmin) +
무인증 콜백 `/api/admin/digikey/oauth/callback`(관리자가 만든 단일 대기 state 10분·일치할 때만 code 교환; 실패는 `?digikey=error&reason=`
로 입고 스캔 화면 복귀) → access·refresh 토큰을 `sp_config(digikey_oauth)` 에 보관, 호출 전 1분 여유로 자동 refresh(회전 반영),
`refresh` 만료 90일. 입고 스캔 화면 상단 칩 [연결]/[해제] + [DigiKey 조회](`POST bom-receiving/digikey-lookup` — 2D 는 RS/GS 를
U+241E/U+241D 로 인코딩해 `Product2DBarcodes`, 1D 는 `ProductBarcodes`; 결과로 후보·수량·lot·dc 채우고 기록 시 `override` 로 박제).
DigiKey 앱은 Redirect URI 를 **하나만** 받으므로 로컬/운영은 환경별로 연결(로컬 콜백 등록 상태에서 개발, 배포 시 운영 콜백으로 교체하거나
로컬용 앱을 하나 더). 검증: vitest `digikey-oauth.test` 4(state·교환·갱신·만료·2D 인코딩) + e2e R07(상태·시작 URL·콜백 state 가드·미연결
조회 409·화면 칩). 실 로그인·승인은 사람 몫 — 연결 뒤 `DIGIKEY_E2E=1` 로 실조회를 건드린다.

**2단계(같은 날) — 입고 스캔으로 입고 완료**(`POST bom-receiving/pos/:poId/complete`, `lib/bom-receiving-complete.ts`): 사용자 결정
"스캔으로 입고했으면 선적 단계는 물어보고 생략" → 생략이 아니라 **스캔으로 자동 채워 닫는다**: 품목별 스캔 수량 = 발주 수량(shortage 제외)
일 때만(부족 409 NOT_COMPLETE·초과 409 OVER_RECEIVED — 초과분 취소 뒤) → 구매 확인 대기면 구매 완료 → 선적 보장(preparing, 국가로 모드) →
패킹 리스트가 비어 있으면(revision 0·단독 선적) 스캔 행 그대로 포장(수량·lot·date code, `packagesFromScans` — 봉투 1=포장 1, 20 초과는
lot/dc 합산·꼬리 합치기)으로 저장·확정 → `receiveShipment`(최종 상태+receivedAt+포장 received, 메모 "입고 스캔 n건으로 완료").
공급사 PO 만(사람 협력사는 핑퐁 유지), 이미 입고면 409 ALREADY_RECEIVED, 국제 Invoice/AWB 문서 게이트는 이 경로에서 요구하지 않는다.
화면: 진행 카드 `전량 입고`일 때 [입고 완료 처리](확인창: 선적 단계 생략·스캔으로 자동 생성·구매 완료 포함 안내) → 결과 줄(선적 #·QR 포장 n개).
검증: vitest `bom-receiving-complete.test` 3 + e2e R08(DigiKey 20/20 → 선적 international·done·receivedAt·패킹 확정·QR 포장 2 received·재완료 409,
Mouser 3/6 NOT_COMPLETE → 8/6 OVER_RECEIVED → 취소·정확 충전 → 구매 완료 포함 완료, 워크큐 입고 완료 탭 배지 20/20).

후속 후보: ① ~~전량 입고 시 패킹 리스트(D24)로 포장 자동 생성~~(2단계로 종결) ② Case 상세 PO 패널에 입고 n/총 표시 ③ DigiKey Barcoding 권한 확보 시
1D 구형 라벨·패킹리스트 일괄 대사 ④ 발주서에 공급사 주문번호 칸(라벨 K/1K 로 PO 특정).

### 6.36 협력사 보유 부품 — 재고표 업로드·BOM 후보 주입 (2026-08-23)

협력사가 갖고 있는 부품을 올려 두면 고객 BOM 분석에서 **기존 공급사와 같은 자리에서
뒤순위 후보로** 뜨고, 관리자가 그 행의 견적요청을 걸기 쉬워진다.

- 정본은 **[PARTNER_PARTS.md](PARTNER_PARTS.md)** — 여기서는 RFQ 트랙과의 접점만 적는다.
- **RFQ 제한은 두지 않는다**(사용자 결정). 매칭 협력사에게만 발송을 강제하면 D32(미응답
  회수·재배정, §6.24)와 충돌하고, 품번 대량 업로드로 RFQ 를 선점하는 인센티브 왜곡이 생긴다.
  대신 행 배지(`협력사 보유`)로 **표시만** 하고 발송 판단은 관리자가 한다.
- 협력사 후보는 **가격을 만들지 않는다**(주입 product 의 `offers` 가 비어 있다). 따라서 어떤
  자동 선정도 금액을 만들지 못하고, 값은 기존대로 RFQ 회신(`selectionSource='partner'`,
  `offerKey='rfq:{rfqItemId}'`)이 정본이다.
- capability 는 기존 `part_sale` 을 살려 쓴다 — 정의·라벨·관리자 체크박스가 있는데 어디서도
  검사되지 않던 능력이었다. 포털에서는 모듈이 아니라 **공통 영역**(`tracks.parts`).
- 후속(미착수): Case 품목 툴바 퀵액션 `[협력사 보유 행 선택]` · 발송 모달의 보유 배지·상단 정렬 ·
  포털 회신 폼의 내 재고 프리필.

### 6.35 전 구간 상태 실측 — 관리자 ↔ 고객 표기 (2026-08-25)

관측 러너 `e2e/specs/status-matrix-bom.e2e.test.ts`(`pnpm -F e2e e2e:status-matrix-bom`, 실흐름 —
업로드 UI + 전이 API, 끝나면 Case 강제 삭제로 정리)로 S01 업로드 → S16 완료까지 16개 관측점을
찍었다(`e2e/output/status-matrix-bom.md`). PCB 의 P4.14 와 같은 구조의 공백이 확정됐다:

- **관리자는 전 구간을 본다** — Case 타임라인 1→12 가 모든 전이(견적요청·검토·RFQ·회신·확정·주문·
  결제·발주·선적·검수·배송·완료)를 따라간다. Case 배지는 S07 부터 '회신 완료' 고정(배지=quote.status,
  타임라인=파생 — 설계대로). 주문·결제 큐 탭: 주문=awaiting_payment · 입금=paid+paid_unissued ·
  발주~발송=paid · 입고=paid+to_ship · 배송=paid+shipping · 완료=paid+completed.
- **고객은 입금 뒤 입고까지 깜깜하다** — `/app/bom/:id` 는 S07 이후 내내 '견적 회신 완료' + "주문 완료
  — 주문내역에서 진행 상황을 확인하세요" 인데, 정작 주문내역은 S09 입금 → S14 입고까지 다섯 단계가
  전부 **'입금완료'** 다. 조달(발주·협력사 확인)·선적(포장·택배)·입고(검수)가 고객 화면 어디에도
  없다(진행 카드는 PCB 전용). 배송(S15)에서야 '상품배송'+운송장, 완료(S16) '배송완료'.
- 고객 라벨 3벌 불일치(관리자 '회신 완료' / 히스토리 '답변 완료' / 상세 '견적 회신 완료')와
  `force-status 완료` 가 배송 게이트(BOM_FULFILLMENT_INCOMPLETE) 없이 통과하는 것은 status-matrix
  (시드 편)에서 이미 확정된 그대로다.

**교정 완료(같은 날, §6.36)** — 아래 참조.

### 6.36 고객 진행 표시 — BOM 조달·물류 파생 + 트랙 공용 스텝퍼 (2026-08-25)

PCB P4.13/P4.14 의 배관을 BOM 까지 넓혔다. od 는 여전히 안 바꾼다(D6).

- **파생**: `lib/bom-customer-progress.ts` — 발주·선적 신호 → 6칸 `procure_pending(입금 뒤 발주 전)
  → procuring(issued) → procure_confirmed(confirmed) → packing(preparing/requested) → inbound(shipping·
  shipped·arrived·customs) → received(delivered/done 또는 receivedAt)`. 여러 발주면 **가장 느린** 것 +
  `partial`('일부 앞서 진행 중'), 국제 선적은 '해외 부품 운송 중'/'해외 운송·통관 중'. 협력사명·수는 없다.
- **트랙 공용 진입점**: `GET /api/order-progress?odId=` · `POST /api/order-progress/batch`
  (`lib/order-progress.ts` — PCB+BOM 합치고 `slowestOrderProgress`). `/pcb-progress` 는 PCB 전용으로
  남겨 기존 여정을 깨지 않는다. PHP 브리지 `sp_pcb_progress()`/`sp_pcb_progress_batch()` 는 공용 라우트로
  갈아탔다. 미입금('주문')이면 발주 전 `procure_pending` 은 내지 않는다(돈이 먼저).
- **고객 화면**: ① 주문내역 목록·줄 배지 — PHP `sp_order_status_customer($status,$progress)` 병합
  그대로(BOM 단계색 `sp_order_progress_cls`) ② 상세 카드 '진행 상황'(BOM 줄이 있으면 제목이 넓어진다)
  ③ **스텝퍼**(Figma 103:4561 골격, `sp_order_customer_steps`) — 트랙별 칸: PCB 8칸 `입금확인→입금완료→
  제조 확인→생산→생산완료→입고 완료→상품배송→배송완료`, BOM 7칸 `입금확인→입금완료→부품 조달→발송·운송→
  입고 완료→상품배송→배송완료`, 일반 5칸. 취소류는 칸 대신 취소 배지. od 축('주문'·배송·완료)이 정본이고
  그 사이는 가장 느린 진행이 칸을 정한다 ④ `/app/bom/:id` "주문 완료" 옆 **진행 칩**(`orderProgress` —
  주문번호 링크) · 히스토리 배지 옆 칩 — `mergedOrderCustomerLabel`(계약, PHP 사전 미러) ⑤ 고객 라벨
  사전 단일화 `BOM_QUOTE_CUSTOMER_STATUS_LABELS`(히스토리·상세 공용, 관리자는 smartbom.ts 어휘 유지).
- **게이트**: `force-status 완료` 도 배송과 같은 BOM 입고 게이트를 탄다(이미 '배송'인 주문만 예외).
- **실측**(status-matrix-bom 재주행): S08 주문 '입금확인중' → S09 '조달 준비' → S10 '조달 중' → S11
  '조달 확정' → S12 '발송 준비' → S13 '입고 중' → S14 '입고 완료' → S15 '상품배송' → S16 '배송완료' — 목록·
  줄·카드·칩·스텝퍼가 같은 축으로 움직인다.

⚠ 계약 드리프트: `POST /rfq-selection` 이 `kind: 'partner'|'supplier'` 판별 union 이 된 뒤에도
`journey-bom-domestic`·`journey-bom-revision` 은 kind 없이 호출하고 있었다(400) — 08-25 교정.

> 후속(2026-08-26): 고객 주문 상세 페이지 자체를 Figma 103:4561 단일 컬럼으로 재편 — BOM 7칸 스텝퍼·트랙별 단계 설명·
> 배송지/결제정보 2열 격자·주문금액 박스. 기록은 `docs/PCB_PARTNER_TRACK.md` P4.16(트랙 공용 페이지라 한 곳에만 적는다).
> 같은 날 견적관리(/shop/quotes, D17 통합 목록)도 Figma 103:2659 로 — 구분선 행(파일명 / 사양[PCB 만] / 유형 | 출고예정 | 접수) +
> 우측 '주문 예상 금액' 패널(주문하기 버튼 포함). VAT포함은 커스텀 툴팁(공급가+부가세), 탭 라벨 `부품`, 날짜 YY.MM.DD, BOM 제목·썸네일이
> /app/bom 링크(PCB 는 고객용 상세가 없어 링크 없음 — 후속). 새 규칙은 `.sp-quotes--fig` 스코프. 보관함(/shop/quotes/archive)도
> 같은 행 문법(`.sp-quotes--archive` = 패널 없이 전폭, 삭제 버튼은 hover 빨강), 탭 줄 오른쪽에 `지난 견적 보관함 ›` 진입 링크.
> 수량 입력(재견적)은 뺐다 — 사양 줄 `Npcs` 가 수량이고 수량이 다르면 새 견적(사용자 결정 08-26). 비우기·담김/주문됨 배지·검토 중 안내는 유지.

### 6.37 사내 서비스용 BOM API — `/api/svc` (2026-08-27)

사내 다른 서비스가 BOM 업로드→분석→견적을 받는 무인증 경로. **호출측에 줄 문서는
`docs/BOM_SERVICE_API.md`**(내부 운영 정보 없음) — 아래는 우리 쪽 기록이다.

- **구조**: `bomRoutes`·`bomQuoteRoutes` 를 `{ prefix: '/api/svc', actor: 'service' }` 로 **한 번 더 등록**한다.
  `fastify.authenticate` 자리에만 `serviceActorHook`(`lib/service-actor.ts`)이 들어간다 — 라우트·계약·테스트 복제 0.
- **소유**: 고정 mbId(env `SVC_BOM_MB_ID`, 기본 `apibot`). `sp_bom_quote.mbId` 는 FK 없는 VarChar 라
  g5 회원 없이도 돌지만(이미 `codex-bom-verify` 등 가상 ID 300건 공존), **ID 선점용으로 회원 하나는 만들 것** —
  누가 그 ID 로 가입하면 그 사람 견적이 서비스 API 에 열린다. RFQ·주문 전환까지 쓰면 회원 계정 필수(메일·카트).
- **격리**: `assertJobAccess`·`loadOwnQuote` 가 그대로 살아 **무인증인데도 고객 견적은 404**(실측). 일일 사용량 원장은
  `mbId_dayKey` 복합키라 회원 한도를 깎지 않는다.
- **비용**: `reserveDailySupplierSearch` 가 `isServiceMbId` 면 상한만 Int32 max 로 올린다(호출처 3곳 무수정, 집계는 적립).
  잡당 `max_calls` 클램프는 유지 — 엔진 상한이 3,000콜이라 이걸 풀면 실 과금이 그대로 샌다.
- ⚠ **접근 통제는 코드가 아니라 nginx** — `location /api/svc/ { allow <호출 서비스 IP>; deny all; proxy_pass http://node_api; }`.
  2026-08-27 현재 **미설정**(다음 작업).
- ⚠ **Fastify 훅을 동기 `void` 로 두면 요청이 영구 hang** 한다(done 미호출·비 thenable). eslint `require-await` 를
  맞추려다 실제로 재현했고 tsc·eslint 는 통과한다 — `Promise<void>` 를 반환할 것.
- **실측**: 3부품 CSV 업로드→`prepare`→`build`→폴링 완주, 자동 선정 3/3·부품합계 ₩2,433(DigiKey·UniKeyIC 실 오퍼).
  같은 파일을 회원 경로로 올린 결과와 동일 — svc ≡ member 동등성 확인. 참조번호 개수 ≠ 수량이면
  `quantityResolution=conflict` 로 자동 선정이 막히고 합계가 0 이 된다(오류 아님).

### 6.38 협력사 회신 — MOQ ↔ 회신수량 동기화·실효 수량 단일 공식 (2026-08-27)

배경: 수량 셋(필요수량 `orderQty`·회신수량 `replyQty`·`moq`)을 소비처마다 다르게 셌다.
협력사 폼 금액과 `sp_bom_rfq.totalAmount` 는 `단가 × (replyQty ?? orderQty)`, 관리자
비교 모달 협력사 칸은 `단가 × orderQty`, 선정 뒤 `computeQuote` 는 `stampOrderQty(needed, moq)`.
필요 100·MOQ 4000 이면 협력사는 100개 금액을 보고 회신하고, 비교표는 3사 오퍼만 MOQ 를
적용해 협력사가 부당하게 최저가로 뽑히며, 발주는 4000 으로 찍혔다.

결정:

| # | 규칙 | 근거 |
|---|---|---|
| 1 | 실효 회신수량 = `effectiveRfqReplyQty(orderQty, replyQty, moq)` = `stampOrderQty(replyQty ?? orderQty, moq, null)` (`@sp/utils`). 폼 금액·RFQ 합계(`bom-rfq.ts`)·비교 모달(`BomRfqCompareModal.vue`)이 모두 이 함수. | 선정 후 주문수량과 회신 시점 금액이 같은 값이 된다. 회신엔 주문배수 필드가 없어 배수 올림은 없다. |
| 2 | 폼(`RfqReplyForm.vue`, 협력사·매직링크·관리자 대리 입력 공용): MOQ 가 필요수량을 넘으면 회신수량을 MOQ 로 채우고 `replyQtyAuto` 로 표시(연한 노랑·툴팁). 사람이 직접 친 회신수량은 덮지 않는다. MOQ 가 필요수량 이하로 내려가면 파생값은 비워 "미입력 = 필요수량" 으로 돌아간다. 회신수량을 손으로 비우면 다시 파생 대상. | 한 방향(MOQ→회신수량)만. 저장된 회신수량이 정확히 MOQ 와 같고 MOQ > 필요수량이면 파생값으로 간주해 재로드 뒤에도 MOQ 를 따라간다. |
| 3 | `replyQty < moq` 는 모순 — 폼 검증과 계약 `BomRfqItemReplyInput.refine` 양쪽에서 거부. | 직접 API 호출자(e2e·`/api/svc`·관리자)도 같은 규칙. 기존 e2e 는 전부 `replyQty ≥ moq`. |
| 4 | 보유 부품 프리필 MOQ 도 같은 파생을 탄다(단가는 여전히 프리필 안 함, §6.36). | 프리필 배지가 이미 "확인하고 고쳐 주세요" 를 안내한다. |

하지 않은 것: 회신수량→MOQ 역방향, MOQ > 재고 차단(선정 시 `stockShort` 가 잡는다),
`breakQty`(`bom-rfq.ts` 선정 오퍼) 변경 — 단일가 회신이라 구간 조회에 영향이 없고
`computeQuote` 가 MOQ 를 다시 적용한다.

### 6.39 결제 후 부품 확인 요청 — D43 (2026-09-30)

배경: 결제 뒤 실제 구매 단계에서 지정 부품의 재고가 소진되거나 공급사 MOQ 가 계약 수량보다
커지는 일이 생긴다. D31 은 **같은 부품을 다른 협력사에서 같은 값에** 받는 경우(고객 결과 불변)를
내부에서 처리하지만, 부품·금액·납기·수량이 바뀌면 고객이 골라야 한다. 관리자가 문제 품목을
지정해 선택지를 보내고, 고객이 마이페이지에서 고르고, 관리자가 그 결과를 적용·정산한다.
원 주문은 1건 그대로 두고 **차액만** 오간다(사용자 결정 — 재견적·전액 재결제 아님).

| # | 결정 | 이유 |
| ---- | ---- | ---- |
| D43-1 | 대상 구간 = 현재 활성 주문행이 **결제 확인 뒤 ~ 고객 배송 전**. 결제 전은 D25/D26 품목 교체+재회신, 배송 뒤는 D37 클레임. | 구간마다 이미 맞는 도구가 있다 |
| D43-2 | 고객 결과(부품·금액·납기·수량)가 바뀔 때만 묻는다. 같은 부품을 다른 협력사로 같은 값에 받는 건 D31 내부 처리. | 불필요한 질문 방지 |
| D43-3 | 확인 요청 1건 = Case 1개 + 문제 품목 N개(이슈). 고객은 한 번에 제출한다. 한 품목에는 열린 이슈 1건(`activeKey` unique). 요청은 `version` 낙관적 잠금. | 메일 폭주·동시 조작 방지 |
| D43-4 | 문제 유형 사전 `stock_out`(재고 소진)·`moq_increase`(MOQ 증가) — **D44(§6.40)에서 11개로 확장**. 선택지 프리셋 — 재고 소진: A `substitute`(대체품 승인)·B `wait_restock`(입고 대기)·C `customer_supply`(고객 사급) / MOQ 증가: A `moq_purchase`(MOQ 구매 승인)·B `alt_supplier`(다른 공급사)·C `customer_supply`(**해당 부품 전량 사급**). `consult`(상담 요청)는 항상 붙는다. 관리자는 프리셋 선택지를 끄고 켤 수 있다(최소 1개 + 상담). | 사용자 확정 형식 |
| D43-5 | 차액 = **선택지별 관리자 입력**(VAT 포함 원, +추가결제·−환불·0=당사 부담). 서버는 참고값(새 라인 − 원 라인, 공급가×1.1)을 함께 박제한다. 사급의 기본 참고값은 −(원 라인×1.1). | 사용자 결정 |
| D43-6 | 근거는 **요청 시점 박제** — 원 부품(MPN·제조사·설명·필요/주문 수량·주문 당시 단가·BOM 위치), 관찰(확인 시각·공급처 표시·재고·MOQ·리드타임·메모), 대체품(부품 정보 + 엔진 필수조건 판정 `requirementAssessments` — 후보 스냅샷에서 고른 경우만. 카탈로그에서 고르면 '엔진 비교 없음'). 협력사명·원가는 고객에게 내리지 않는다(협력사 공급처는 '당사 협력 공급처'). | snapshot-freeze·엔진 단일 판정(AGENTS.md BOM 역할 경계)·여정 43호 |
| D43-7 | 고객 경로: 메일은 링크만(`bom_confirm_request`, 버튼 없음). 목록 `/shop/parts-confirm`(확인 요청 › 부품 확인 — 부품 축 회원에게만), 결정은 주문 상세 한 곳(`#bomc-{요청id}`)에서 POST+CSRF 브리지(`/spcb/api/bom-confirm-answer`) → sp-node. 사이드바·마이페이지 요약 밴드 배지(파랑=고객 차례). | D16·08-25 관례(get-opens-post-decides) |
| D43-8 | 무응답은 자동으로 정하지 않는다. 기한 지남 표시 + 관리자 **대리 회신**(채널 phone·email·other 기록, actorRole admin). | 돈·부품이 걸린 결정 |
| D43-9 | 조달 게이트: 열린 이슈(고객 대기·결정됨 미적용)가 있는 품목이 속한 협력사·공급사 그룹은 발주서 생성 409 `CONFIRM_PENDING`, 그 품목이 든 공급사 발주서의 [구매 완료]도 409. SMT 의뢰의 부품 진행 건은 담당자 확인이 남은 품목도 같은 방식으로 보류한다(409 `ITEM_REVIEW_PENDING` — [SMARTSMT_INTEGRATION.md](SMARTSMT_INTEGRATION.md) §35.2, 2026-12-31). | `sp_bom_po` UK(quoteId,partnerId)라 그룹째 보류해야 나중에 같은 발주서로 낼 수 있다 |
| D43-10 | 적용(관리자): `substitute`·`alt_supplier`·`moq_purchase` = **결제 후 변경** — 그 행만 갱신, 견적 상태·확정가·다른 행 금액 불변, 선택 이벤트 reason `post-order-amend`(D25 강제 교체는 확정가 해제·검토 중 회귀라 결제 후엔 쓰지 않는다). `customer_supply` = 행 `fulfillment=customer_supply`(발주 초안에서 빠짐). `wait_restock` = `fulfillment=backorder` + 예상일. `consult` = 변경 없이 닫고 필요하면 새 요청. 1차 적용은 **그 품목이 아직 발주서에 없을 때만**(발행됨 발주서면 삭제 뒤 적용 안내, 확인된 발주서는 이월). | 결제 후 D25 부작용 회피 |
| D43-11 | 정산 = 요청 단위 **순액**(증액 합 − 감액 합) 1건. 증액 → **추가결제 주문**(앵커 상품 `sp-bom-extra`, io_id `bomx-{정산id}`, 표준 주문서라 무통장 포함). 결제 확인은 lazy(카트행 io_id·io_price·결제 상태). 감액 → 원 BOM 카트행 `io_price` 를 줄이고 영카트 금액 재계산(+`od_mod_history`) → 과입금 → 카드는 영카트 부분취소, 무통장은 송금 후 기존 환불 기록(`PATCH /orders/:odId/refund`). 개인결제는 쓰지 않는다(고객 화면 무통장 없음·관리자 취소 없음·공개 목록). **D31-4 개정**: 고객이 답한 확인 요청 결과에 한해 고객 금액이 바뀐다. | 사용자 결정·영카트 장부 정합(`get_order_info` 는 취소 금액을 줄 상태로 다시 계산하므로 금액 칸 직접 수정은 지워진다) |
| D43-12 | 순액이 추가결제면 **결제 확인 뒤 적용**(관리자 '선적용' 확인으로 예외). 환불·0원이면 바로 적용. | 먼저 사고 돈을 못 받는 사고 방지 |
| D43-13 | 입고 대기: 예상 입고일·근거·최대 대기일을 적는다. 분할 발송을 허용하면 고객이 '모아서 한 번에 / 먼저 온 것 먼저'를 고른다(분할 배송비는 관리자 입력, 0=당사 부담, 정산 순액에 포함). 분할 = **발주서 단위** — 입고 대기 품목이 든 발주서만 뒤로 미루고 나머지로 첫 배송, 두 번째 발송(택배사·송장)은 이슈에 기록해 고객에게 보인다. | 사용자 결정(고객 선택) + 발주서가 입고 단위 |
| D43-14 | 배송 게이트(`BOM_FULFILLMENT_INCOMPLETE`) 확장: 열린 요청·미적용 결정이 있으면 차단, '모아서' 입고 대기 품목은 그 품목이 든 발주서 입고 전 차단, '먼저 온 것 먼저'는 그 발주서만 입고 계산에서 뺀다. 사급 행은 발주가 없으니 대상 밖. | 조기 배송 방지 |
| D43-15 | C(전체 재주문) 확장점: 요청 `settlementMode`(`difference` 고정, 후속 `reorder`), Case 단위 정산 원장, 추가결제 io_id 를 `bom-{id}`와 분리, 적용 모드(결제 후 변경 / 재견적) 분리. | 사용자 요청(나중에 C 를 붙여 골라 쓴다) |

- **데이터**: `sp_bom_confirm_request`(Case·회원·요청 시점 주문행·상태 `requested→answered→resolved | canceled`·기한·정산 방식·version·회신 주체/채널), `sp_bom_confirm_issue`(품목·유형·설명·근거 박제 JSON·선택지 JSON·고객 선택·발송 선호·적용·두 번째 발송·`activeKey`), `sp_bom_confirm_event`(append-only), `sp_bom_settlement`(Case 단위 정산 원장 — FK 없음, Case 가 지워져도 돈 기록은 남긴다), `sp_bom_quote_item.fulfillment`(`normal|customer_supply|backorder`)·`fulfillmentOn`(예상 입고일).
- **API**: 관리자 `GET|POST /api/admin/bom-quotes/:id/confirms`, `…/confirms/:rid/{cancel,answer,resolve}`, `…/issues/:iid/{apply,followup}`, `…/settlements/:sid/{reduce,refund,cancel}`, 워크큐 `GET /api/admin/bom-confirms`. 고객 `GET /api/bom/confirms?odId=`·`/mine?scope=`, `POST /api/bom/confirms/:rid/answer`, `POST /api/bom/confirms/settlements/:sid/checkout`(추가결제 주문서 직행).
- **화면**: sp-vue Case 상세 '부품 확인 요청' 패널(요청 작성·대리 회신·적용·정산) + 스마트 BOM 메뉴 '부품 확인' 워크큐(배지 = 관리자 차례). sp-php 사이드바 '부품 확인'·마이페이지 요약 밴드·목록 `/shop/parts-confirm`·주문 상세 섹션(근거 팝업·선택 폼·추가결제 버튼·두 번째 발송).
- **이월(P2)**: C 모드, 확인된 발주서 품목의 사급·대체(부족 원장 연계), 공급사 재고 감시(엔진 라이브 재조회), 리마인드·기한 경과 자동 2차 요청, 고객 진행 스텝퍼 '부품 확인' 칸, 견적서 인쇄의 변경 이력, 추가결제 주문의 스텝퍼(지금은 일반 주문 칸 — 마켓 계약 주문과 같은 한계).

**구현 기록(2026-09-30)**

- **파일**: 계약 `packages/api-contract/src/schemas/bom-confirm.ts` · 마이그레이션 `20260930120000_add_bom_confirm_request`(추가 전용) ·
  `lib/bom-confirm.ts`(요청·회신·적용·정산·목록) · `lib/bom-confirm-gates.ts`(발주·배송 게이트 — bom-po ↔ bom-case-delete 순환 회피로 분리) ·
  `lib/bom-confirm-email.ts` · `bom-quote.ts resolvePostOrderChange/amendQuoteItemAfterOrder`(결제 후 1행 변경) · 라우트
  `routes/admin-bom-confirms.ts`·`routes/bom-confirms.ts` · 앵커 시드 `scripts/seed-bom-extra-anchor-item.ts`
  (`pnpm --filter api smartbom:seed-extra-anchor`) · sp-vue `BomConfirmPanel.vue`·`BomConfirmComposePanel.vue`(넓은 오른쪽 패널)·`BomConfirmCustomerPreview.vue`·
  `AdminSmartbomConfirms.vue`·`useAdminBomConfirms.ts` · sp-php `extend/sp_bom_confirm.extend.php`(브리지·배지 DB count)·
  `spcb/api/bom-confirm-answer.php`(POST+CSRF)·`spcb/pages/parts-confirm.php`(`/shop/parts-confirm`)·
  `theme/sp-lite/shop/_bom_confirm_section.php`(주문 상세 섹션, `orderinquiryview.php` 가 include)·사이드바/마이페이지 밴드·
  `extend/sp_quote_cart.extend.php` ⑦-2(`sp-bom-extra` 건별 렌더)·`shop.head.php`(VAT 명세).
- **고객 차례 모수(배지)** = 확인 대기(`requested`) + **결제할** 추가결제(대기·요청 살아 있음·주문서 미제출). 무통장 주문서를 이미
  냈으면 `orderPending`(입금 확인 대기)이라 결제 버튼도 배지도 없다. PHP `sp_bom_confirm_open_count`(DB count)와 sp-node
  `/mine` `openCount` 가 같은 모수 — 여정 22호 B04 가 둘의 일치를 어서션한다.
- **고객 진행 캡(여정 22호 실측 교정)**: 보류 품목(열린 이슈·'모아서' 입고 대기)은 발주서가 없어, 발주서만 보는 진행
  파생이 나머지 입고만으로 '입고 완료'를 띄웠다. `bom-customer-progress` 에 hold(`confirm`|`backorder`)를 넣어 '조달 중'으로
  붙잡고 라벨에 사유('확인이 필요한 부품이 있습니다')를 붙인다. '먼저 온 것 먼저'는 첫 배송을 막지 않으니 캡하지 않는다
  (배송 게이트와 같은 기준 — `loadConfirmShippingStates` 공유).
- **관리자 작성 화면 = 넓은 오른쪽 패널**(2026-09-30 사용자 결정 — 가운데 팝업은 늘 창 전체가 스크롤돼 어울리지 않았다): 전체 높이·최대 1200px, 머리·바닥 고정 + 몸통 3열(품목 목록 검색 | 품목별 작성 | 고객 미리보기 — 고객 PHP 4칸 형식)이 각자 스크롤, 1280px 미만은 미리보기를 탭으로, 모바일은 한 열. 대체품 서랍은 패널 위 한 겹. 초안은 닫아도 같은 Case 화면 안에서 유지(버튼 '작성 이어가기'), 화면을 떠날 때만 확인(라우터 가드·beforeunload).
- **추가결제 주문 ↔ 원 주문**: 추가결제 주문 상세에 `#sp_bomc_origin`('원 주문 보기' → `#bomc-{id}`) — 두 주문이 따로
  논다고 느끼지 않게(`sp_bom_confirm_extra_origin`, read-only 조인 cart.io_id = settlement.chargeKey).
- **검증**: e2e 여정 22호 `pnpm -F e2e journey:bom:22`(`specs/journey-bom-confirm.e2e.test.ts`) — NOT_PAID 게이트 → 요청 2건
  (형식·근거 박제·고객 DTO 비노출) → 발주/배송/Case 삭제 게이트 → 고객 PHP 회신(분석근거 팝업·나눠 받기) → 대리 회신 →
  추가결제 주문(무통장 → 입금 확인 대기 → 입금 → paid) → 1행 적용(확정가 불변) → 환불(감액 → 기록, 미수 0) → 첫 배송 →
  ORDER_CLOSED → 두 번째 발송 → 고객·관리자 화면. 여정 23호 `pnpm -F e2e journey:bom:23`
  (`specs/journey-bom-confirm-admin.e2e.test.ts`, Mailpit 필요) — **관리자 화면 조작**(작성 패널: 품목 선택·유형 전환·선택지
  끄기·후보 서랍 대체품·MOQ 수량·입고 근거·지난 기한 / 대리 회신 모달 / 적용·선적용·감액 확인창 / 환불 기록·정산 취소·요청 취소
  입력창 / 업무 목록 탭·검색·Case 열기) + **예외 경로**(발주서 품목: 공급사 [구매 완료] CONFIRM_PENDING → 화면 선차단·API
  ITEM_IN_PO → 발주서 삭제 뒤 적용 → 사급은 발주 초안 제외 / 추가결제 주문 제출 뒤 요청 취소 NOT_CANCELABLE·정산 취소
  CHARGE_ORDER_PLACED → 선적용 → 입금 뒤 자동 완료 / 주문서만 연 추가결제의 정산 취소 = 담긴 카트행 정리 → 당사 부담 적용 /
  '모아서' 입고 대기의 배송·진행 보류 → 입고 뒤 배송 / 상담 = 변경 없이 닫힘 / 다른 고객 404 / 열어 둔 화면의 늦은 제출 NOT_OPEN /
  고객 메일 = 주문 상세 링크 1개, 폼·공급사 SKU 없음). ⚠ e2e 픽스처 규율: Mouser·DigiKey 공급사 발주서 생성은 실제 카트 API 를
  부르므로(`EXTERNAL_AUTOMATED_SUPPLIERS`) 발주서 경로는 자동 실행 대상이 아닌 UniKeyIC 로 연다.
- **운영 반영**: 마이그레이션 적용 + `smartbom:seed-extra-anchor` 1회. PHP 는 `G5_CSS_VER` 갱신분 배포.

### 6.40 부품 확인 요청 유형 확장 — D44 (2026-10-01)

배경: D43 은 재고 소진·MOQ 증가 두 유형만 물었다. 제안 표(재고·납기·가격·구매수량·공급상태·부품변경·사양변경·
제조정보·구매경로·증빙조건·품질문제 11 구분)를 받아 사용자와 정리한 단순 규칙: **고객이 받는 것(부품·금액·수량·도착일)이
바뀌면 묻고, 고른 대로 처리한다 — 오르면 더 받고 내리면 환불한다.** 비전공자용 결정 정리 페이지(Artifact
「부품 확인 요청 결정 가이드」)와 같은 내용이다.

| # | 결정 | 이유 |
| ---- | ---- | ---- |
| D44-1 | 묻는 기준 = 고객이 받는 것(부품·금액·수량·도착일)이 바뀔 때. 포장만 바뀜(릴↔컷테이프 — 단, 양산 주문에서 릴을 원했으면 묻는다)·같은 부품을 같은 값에 다른 공급처(D31)는 묻지 않는다. 자동 검사 불합격 부품·가품 의심 부품은 선택지로 내지 않는다. | 사용자 결정 — 모든 경우를 따로 고려하지 않고 한 규칙으로 |
| D44-2 | 유형 사전 11개(질문 9 + 알림 2): `stock_out` 재고 부족(품절·일부만 있음 — 전량 기준) · `moq_increase` MOQ·주문단위 증가 · `price_increase` 가격 인상 · `part_change` 부품·사양 변경(부품변경+사양변경 통합) · `unofficial_source` 비공식 공급처 · `delivery_delay` 입고 지연 · `quality_issue` 품질 문제(가품 의심 포함) · `manufacturing_info` 제조정보(Date Code·Lot) · `documents` 증빙(서류·원산지) · 알림 `price_decrease` 가격 인하 · `eol_notice` 단종·EOL(재고가 없으면 재고 부족으로 묻는다). | 제안 표 11 구분 → 재고 2갈래·부품/사양 통합 |
| D44-3 | 선택지 = D43 6종 + `price_accept`(오른 가격으로 구매 — 같은 부품, 차액만 정산) + `accept_as_is`(그대로 진행 — 변경 없이 적용) + `notice`(알림의 안내 1개). 기존 종류는 유형별 제목으로 재사용(바뀐 부품으로=substitute, 비공식 공급처에서 구매=alt_supplier, 원래 부품·정식 유통·교체품 기다리기=wait_restock). 프리셋(A·B·C, 질문엔 상담 자동): 가격 인상 = 오른 가격·대체품·사급 / 부품·사양 변경 = 바뀐 부품·원래 부품 기다리기·사급 / 비공식 = 비공식 구매·정식 입고 기다리기·사급 / 입고 지연 = 기다리기(모아서/먼저 받기)·대체품·사급 / 품질 = 교체품 기다리기·대체품·사급(그대로 진행 없음) / 제조정보·증빙 = 그대로 진행·교체품 기다리기·사급. 거절 대비로 모든 질문에 고객 사급(가격에서 빼기)이 있다. | 적용 로직 재사용 + 사용자 확정 표 |
| D44-4 | 대체품·기다리기·가격을 따로 묻지 않고 **한 번에** 묻는다 — 선택지마다 바뀌는 것과 금액을 적어 고르면 그 부품·금액을 함께 승인한 것. 고객이 고른 금액으로 확정하고 이후 차이는 당사 부담(재질문 없음). 가격 유형은 관찰 단가(`observation.unitPriceKrw`)가 필수이고 선택지에 단가 비교(`price` — 주문 당시 → 지금, VAT 별도)를 박제한다. | 여러 번 물으면 답을 기다리는 동안 그 부품 주문이 멈춘다 |
| D44-5 | 알림(가격 인하·단종)은 답을 받지 않는다: 요청을 만들자마자 이슈를 '안내'로 종결(`closed`, activeKey 없음)해 발주·배송 게이트와 고객 차례 배지에 들지 않는다. 가격 인하는 환불 정산을 바로 열고(감액 → 환불 기록 뒤 자동 처리 완료), 돈이 없으면(단종) 바로 `resolved`. 알림과 질문은 한 요청에 섞지 않는다(작성 400). 메일은 별도 문구(`bom_confirm_notice`, "따로 하실 일은 없습니다"). | 고를 게 없는 소식을 질문으로 보내면 답이 없을 때 주문이 멈춘다(D43-8) |
| D44-6 | 산 뒤(발주서에 든 품목)도 같은 유형으로 묻는다. 적용 제약은 D43-10 그대로 — 품목을 바꾸지 않는 선택지(기다리기·그대로 진행·오른 가격으로 구매·상담)는 적용되고, 품목을 바꾸는 선택지(대체·다른 공급처·MOQ·사급)는 `ITEM_IN_PO`(발행됨 발주서는 삭제 뒤 적용, 확인된 발주서는 부족 신고 수동 처리). 고객이 산 부품을 거절하면 그 값은 당사 부담, 남은 부품은 반품 또는 당사 재고 — 반품이 안 되는 비싼 부품은 그 요청에서 '고객 사급'을 끈다. 오른 가격으로 구매는 품목은 그대로지만 추가결제 확인 뒤 적용(D43-12, 선적용 예외). | 사용자 결정(산 전·산 뒤 구분 없이) |

- **구현(1차, 2026-10-01)**: 계약 `bom-confirm.ts` — 유형·선택지 사전·유형별 제목·`bomConfirmKindChangesItem`/`bomConfirmKindNeedsPayment`(적용 게이트 단일 판정, API·관리자 화면 공용)·`isBomConfirmNoticeType`·관찰 단가·`price` 계획(박제 호환: 없으면 null)·`notified` 이벤트·요청 DTO `notice`. lib — 알림 생성(즉시 종결·환불 정산 공용 `createRequestSettlementTx`)·`asIssueType` 폴백 버그(모든 미지 유형을 재고로 보던 것) 교정·알림 메일. 관리자 작성 패널 = 유형 3묶음(사기 전·산 뒤·알림)·지금 공급 단가 입력·알림은 회신 기한 없이 '변동 안내 보내기'. 고객 PHP = 알림 '안내' 배지·'안내 완료'·폼 없음·단가 비교(요약·분석근거). DB 변경 없음(유형 VARCHAR·선택지 JSON). PHP `G5_CSS_VER` 26100101.
- **검증**: 단위 `bom-confirm-types.test.ts` 9 · e2e 여정 24호 `pnpm -F e2e journey:bom:24`(`specs/journey-bom-confirm-types.e2e.test.ts`) 7/7 — 섞기·단가 없는 가격 400 / 가격 인상 참고 차액 = 고객 선택 → 추가결제 → PAYMENT_PENDING → 선적용(품목 불변) / 확인된 발주서 품목 제조정보 그대로 진행 적용·자동 완료, 사급은 ITEM_IN_PO / 알림 = 답 없이 종결·게이트·배지 제외 → 환불 감액·기록 → resolved / 단종만 = 즉시 resolved / 고객 주문 상세 표기. 여정 22·23호 회귀 10/10·10/10(유형 이름 '재고 부족'·'MOQ·주문단위 증가'로 문구 갱신).
- **이월(2차)**: 확인된 발주서 품목에 대체·사급 적용(발주 라인 정리·부족 원장 연계 — D43 이월과 같은 항목), 입고 대기(`backorder`)로 바뀐 품목의 새 요청 허용(지금은 `ITEM_NOT_ELIGIBLE`), 문제 사진 첨부, 리마인드(다시 알림), 비공식 공급처 위험 안내·약관 문구 확정.

### 6.41 협력사 외화 회신 — D45 (2026-10-09)

협력사 견적요청은 처음부터 `currency` 컬럼을 갖고 있었지만 값은 늘 `KRW` 였다(여정 2호가 "협력2(CN·USD)도 KRW 로 회신"을 계약으로 고정해 두었다). PCB 트랙의 통화 규칙(링크 하나 = 결제통화 하나, 협력사는 자기 통화만 말한다)을 BOM 에 가져온다. BOM 마스터딜러(하위 재요청·교차환율)의 선행 단계다.

| 결정 | 내용 | 근거 |
|---|---|---|
| D45-1 | **결제통화 = 링크 통화, 배정 순간에 박제.** 관리자 직접 트랙은 조직의 `defaultCurrency`(KRW·USD·CNY), 마스터딜러↔하위는 관계의 `settlementCurrency`(비면 USD). 견적요청을 만드는 순간 `sp_bom_rfq.currency` 에 적고, 그 뒤 조직·관계 통화를 바꿔도 보낸 견적요청은 그대로다. 회신 행(`sp_bom_rfq_item.currency`)은 헤더 통화를 물려받는다. | PCB D2 와 같은 규칙 — 회신 도중 통화가 바뀌는 일을 막는다 |
| D45-2 | **환율은 견적 단위로 통화별 한 번 굳힌다**(`sp_bom_quote.partnerFxRates` JSON `{USD, CNY}`). 달러는 그 견적이 공급사 가격에 쓰는 환율(`usdKrwRateUsed`)을 그대로 따르고(없으면 실효 환율), 위안은 수출입은행 CNH 고시에 달러와 같은 기준(tts·매매기준율)·같은 안전 마진을 얹는다. 굳히는 시점 = 그 통화의 견적요청을 처음 보낼 때. 환율원을 못 구하면 굳히지 않고 넘어가며(회신은 받을 수 있다) 선정 때 다시 시도한다. | 사용자 결정 1A — PCB 는 선정할 때 행마다 확정하지만 BOM 은 품목이 수십 줄이고 공급사 달러 가격과 같은 표에서 비교한다. 고르는 날마다 환율이 달라지면 같은 견적 안의 비교가 어긋난다 |
| D45-3 | **관리자가 직접 굳힐 수 있다**(`PUT /api/admin/bom-quotes/:id/partner-fx`, `{currency, rate}`). 출처 `manual`, 마진 0. 이미 그 통화로 선정한 품목은 새 환율로 원화 박제를 다시 만든다(한 견적 안에서 한 통화는 한 환율). 선정을 바꿀 수 있는 동안(requested·reviewing)에만 — 고객 회신 뒤에는 409 `INVALID_QUOTE_STATUS`. | 주말·고시 누락 대비 + 환율이 바뀌면 고객가가 바뀌므로 확정 뒤에는 잠근다 |
| D45-4 | **선정 박제는 언제나 원화.** 계산 엔진(`@sp/utils` bom-pricing `toKrw`)은 원화·달러만 알고 웹과 공유한다. 그래서 외화 회신은 선정하는 순간 고정 환율로 환산해 `selectedOffer` 에 원화(`currency:'KRW'`, 단일가 사다리)로 박제하고, 원본을 `selectedOffer.sourcePrice = {currency, unitPrice, rate}` 로 함께 남긴다. 수량이 바뀌어 다시 계산해도 원화 단가와 원본이 유지된다(`recalcItems` 가 박제를 펼쳐 넘긴다). 환율이 없으면 선정을 막는다(409 `FX_UNAVAILABLE`). 결제 후 변경(D43 `resolvePostOrderChange`)도 같은 조립기(`buildPartnerRfqOffer`)를 쓴다. | 엔진에 통화를 늘리면 고객 화면·공급사 비교·재계산 전부가 흔들린다 — 변환점을 선정 한 곳에 둔다 |
| D45-5 | **`sourcePrice` 는 공급망 정보 — 고객 응답에서 지운다**(`toDetailDto` 가 기본으로 비우고 관리자 응답만 남긴다). 고객 라우트는 전부 `toDetailDto` 를 지난다. | 협력사의 결제통화 단가와 적용 환율은 원가다 |
| D45-6 | **발주서의 정본은 결제통화, 원화는 회계값.** 외화 발주는 `sp_bom_po.currency`·`totalOriginal`·`exchangeRate` 와 품목의 `unitPriceOriginal`·`lineTotalOriginal` 을 채운다. 환율은 **발행하는 지금의 실제 환율**(결제통화→KRW, 안전 마진 없음, 고시 캐시가 없으면 견적에 굳힌 값의 마진 전 환율). 금액은 결제통화 금액을 먼저 굳히고(2자리) 그 금액에 환율을 곱해 원화를 만든다 — 단가부터 환산해 곱하면 반올림이 수량만큼 불어난다. 환율을 못 구하면 409 `FX_RATE_UNAVAILABLE`. 원화 발주는 예전 그대로(세 컬럼 null). 부족분 대체발주(D-shortage)도 같은 규칙. | 사용자 결정 2A — 고객에게는 여유 있게 받고(고정 환율+마진) 장부에는 실제로 나갈 돈을 적는다 |
| D45-7 | **보는 쪽에 따라 통화가 갈린다**(`PoMoneyAudience`). 협력사 화면·문서·메일은 결제통화 금액만(원화 회계값·환율은 내보내지 않는다) — 포털 발주서, 선적 묶음, 국내 견적서·거래명세서, 해외 Commercial Invoice 초안, 발주 안내 메일. 관리자 화면은 원화 회계값을 주로, 결제통화 금액·환율을 곁들인다. 견적요청 현황·비교표는 결제통화 단가 옆에 원화 환산(`unitPriceKrw`·`totalAmountKrw`)을 붙이고, 비교·최저가는 원화 환산으로 한다(환율 없는 외화 회신은 후보에서 빠진다). | 협력사는 자기가 회신하고 받는 돈만 본다 |
| D45-8 | 합계 컬럼: `sp_bom_rfq.totalAmount`(Int)는 **원화 회신일 때만** 채우고 외화는 null, 통화와 무관한 정본은 `totalOriginal`(Decimal 15,2). 읽을 때는 `rfqTotalOf`(없으면 `totalAmount`) — 외화 이전에 쌓인 행이 그대로 읽힌다. | 통화가 섞인 정수 합을 만들지 않는다 |

- **구현(2026-10-09)**: 마이그레이션 `20261010120000_bom_partner_fx`(`sp_bom_quote.partnerFxRates` · `sp_bom_rfq.totalOriginal` · `sp_bom_po.totalOriginal/exchangeRate` · `sp_bom_po_item.unitPriceOriginal/lineTotalOriginal`) — 전부 nullable 추가라 기존 행 불변. lib `bom-fx.ts`(통화 해석·고정·환산·발주 금액), `bom-rfq.ts`(발송 시 박제·고정, 회신 합계, 선정 박제, `applyQuotePartnerFx`), `bom-po.ts`(초안에 원본 싣기·발행 금액·`PoMoneyAudience`), `bom-trade-documents.ts`·`bom-invoice.ts`·`rfq-email.ts`. 계약 `BomPartnerFxRate(s)`·`AdminBomPartnerFxBody`·`unitPriceKrw`·`totalAmountKrw`·`sourcePrice`·발주 원본 필드. 화면 — 관리자 비교·선정(옛 화면·`src/next` 둘 다, 공용 `admin/bom-partner-money.ts`·`useBomPartnerFxEditor.ts`): 통화 배지·`≈원`·환율 띠(직접 입력), 견적요청 현황·발주 패널·발주서 생성 미리보기. 포털은 처음부터 통화 표기였고 단가 4자리 표기·선적 묶음 통화·회신 폼 외화 2자리만 보탰다.
- **검증**: 단위 `bom-fx.test.ts` 12(반올림·박제·재계산 보존·발주 금액). e2e `pnpm -F e2e journey:bom:fx`(`specs/journey-bom-partner-fx.e2e.test.ts`) 8/8 — 세 통화 협력사(무대 `e2e해외부품가` USD·`e2e해외부품나` CNY·`e2e국내부품다` KRW): 배정 박제(조직 통화를 바꿔도 불변) → 결제통화 회신·합계 → 위안 직접 입력 → 선정 박제·원본 보존·**고객 응답 미노출** → 환율 변경 시 그 통화 품목만 재환산 → 확정 뒤 변경 409 → 주문·입금 → 외화 발주(실측: 고객가 환율 1,403.48 · 장부 환율 1,352.59) → 발주 메일 통화 표기. 여정 6호(달러 협력사 재배정 → 무로그인 회신 → 국제 발주·Invoice·입고) 9/9.
- **운영 반영 시**: `migrate deploy`. 반영 뒤 **새로 보내는** 견적요청부터 조직의 결제통화를 따른다 — 해외 협력사의 `defaultCurrency` 가 실제 결제통화와 맞는지 먼저 확인할 것(이미 보낸 견적요청은 KRW 로 박제돼 있어 영향 없다).
- **이월**: 발주 뒤 장부 환율 정정 창구. (송금 원장은 §6.44, 마스터딜러 하위 재요청의 교차환율·마진은 §6.42 로 이어졌다.)

### 6.42 마스터딜러 중개 — 견적 단계 — D46 (2026-10-09)

레거시(xpse)에는 부품 조달에도 마스터딜러가 있었다: 받은 견적요청을 하위에 다시 요청하고, 품목마다 하위 회신을 골라 마진을 얹는다(`selected_sub`·`margin_rate`). 플랫폼은 `sp_bom_rfq.parentPartnerId` 자리만 두고 미뤄 왔다(D4). PCB 트랙의 중개(PCB_PARTNER_TRACK D1)를 **품목 단위**로 옮긴다 — PCB 는 사양당 하위 하나지만 BOM 은 품목마다 다른 하위를 고른다. 발주·물류 구간은 다음 단계다.

| 결정 | 내용 | 근거 |
|---|---|---|
| D46-1 | **하위 재요청은 같은 종류의 문서다.** 같은 견적(`quoteId`)에 `parentPartnerId = 마스터딜러 조직`으로 서는 `sp_bom_rfq` 한 건. 회신·매직링크·부분 행 선택·마감(`closeRfqsForQuote`)이 전부 기존 경로를 탄다. 유니크 `(quoteId, partnerId, parentPartnerId)` 라 같은 하위가 샘플피씨비 직접 요청과 마스터딜러 재요청을 함께 받을 수 있다. | 문서 종류를 늘리지 않는다 — 하위는 계정이 없는 경우가 많아 매직링크 동선이 그대로 필요하다 |
| D46-2 | **2단 제한.** 재요청은 샘플피씨비가 직접 보낸 견적요청(parent=0)에서만 열린다. 하위로서 받은 건에는 재요청 화면·발송·하위 선정이 없다(404 · `CHILD_SELECTION_NOT_ALLOWED`). | 조직 구조(PARENT_IS_CHILD)와 같은 제약 |
| D46-3 | **누구에게·무엇을.** 보낼 수 있는 곳 = 내 소속 하위 ∧ 승인 ∧ 부품 조달 트랙(`loadMdChildCandidates`, 그 밖은 400 `NOT_MY_CHILD`). 범위 = 내가 받은 범위의 부분집합(밖이면 400 `ITEM_OUT_OF_SCOPE`; 생략하면 내 범위 그대로 — 내가 일부만 받았으면 그 집합을 박제한다, null 은 "견적 전체"라서). 발송은 관리자와 같은 diff 코어(`diffSendRfqs`)를 발주처만 바꿔 쓴다. | 마스터딜러가 받지 않은 품목을 하위가 볼 수는 없다 |
| D46-4 | **하위 재요청의 통화 = 마스터딜러↔하위 링크 통화**(`sp_partner_relation.settlementCurrency`, 비면 USD — D45-1). 견적 고정 환율(D45-2)은 샘플피씨비↔협력사 변환점의 것이라 하위 링크 통화로는 굳히지 않는다. | 변환점마다 환율의 주인이 다르다 |
| D46-5 | **품목별 선정 = 회신 저장의 일부.** 회신 본문 품목에 `childRfqId`(내가 보낸 재요청)와 `marginRate`(%)를 실으면 서버가 단가를 산출한다: `하위 회신가 × 환율(하위 통화 → 내 통화) × (1 + 마진%)`, 4자리. 클라이언트가 보낸 단가는 무시한다. 품목 행에 근거를 남긴다 — `selectedChildRfqId`·`marginRate`·`sourceCurrency`·`sourceUnitPrice`·`sourceRate`. 별도 선정 API 를 두지 않는다(저장 경로 단일). 마진 없으면 400 `MARGIN_REQUIRED`, 그 품목을 회신하지 않은 하위면 409 `CHILD_NOT_PRICED`, 환율이 없으면 409 `EXCHANGE_RATE_UNAVAILABLE`. | 레거시 승계 + 회신 문서가 replace-all 이라 선정을 따로 저장하면 다음 저장이 지운다 |
| D46-6 | **환율은 고른 순간에 굳는다.** 같은 하위·같은 회신가를 둔 채 다시 저장하면 앞서 굳힌 `sourceRate` 를 물려받는다 — 마진만 고쳐도 값이 환율 때문에 흔들리지 않는다. 하위를 바꾸거나 하위 회신가가 달라졌으면 그때의 환율로 새로 굳힌다. 환율원은 PCB 와 같은 수출입은행 캐시(`getPcbExchangeRate`). | PCB D2 "변환점에서 확정" |
| D46-7 | **참조는 하위의 견적요청 문서(`selectedChildRfqId`)다 — 회신 행이 아니다.** 하위가 다시 회신하면 회신 행이 새로 만들어져 id 가 바뀐다. 품목은 같은 `quoteItemId` 로 찾는다. 선정 뒤 하위 회신가가 달라졌거나 회신이 사라졌으면 `childSelection.stale` — 마스터딜러가 이미 올린 값은 그대로 두고 화면이 알린다(다시 저장하면 새 값·새 환율). | 올린 회신이 남의 수정으로 조용히 바뀌면 안 된다 |
| D46-8 | **하위 선정을 모르는 저장 경로는 근거를 지우지 않는다.** 매직링크·관리자 대리 입력은 `childRfqId` 를 받지 않는다(매직링크로 보내면 400 — 링크 하나로 남의 회신을 끌어오지 못하게). 그 경로가 단가를 **그대로** 저장한 행은 근거를 물려받고, 단가를 고친 행은 직접 회신이 된다. 포털(하위 선정을 아는 화면)은 보낸 그대로가 정본이다. | 모르는 화면이 저장했다고 선정 기록이 사라지면 감사가 끊긴다 |
| D46-9 | **관리자 전권 = 전부 열람 + 대리 접속.** 직접 트랙 목록(`loadAdminRfqs`)에는 하위 재요청을 섞지 않고 마스터딜러 행 아래 `children` 으로 싣는다(조직·통화·상태·회신 품목·매직링크·환산 단가). 마스터딜러 회신 칸에는 근거 한 줄(하위·원가·환율·마진). 대신 처리하려면 그 조직 포털로 대리 접속한다(PARTNER_PORTAL §5.2) — 재요청·선정·마진이 전부 마스터딜러와 같은 화면·같은 API 다. 하위 재요청에 대한 대리 입력·매직링크 재발급도 기존 관리자 API 가 그대로 받는다. | 사용자 결정 — 관리자 전용 중개 화면을 따로 만들지 않는다 |
| D46-10 | **관리자가 고르는 것은 직접 트랙의 회신뿐.** 관리자 선정·결제 후 변경(D43)·부족분 대체발주 후보·회신율 집계는 `parentPartnerId = 0` 만 본다. 하위 회신은 마스터딜러가 골라 자기 회신으로 올린 뒤에야 후보가 된다(직접 고르면 409 `RFQ_ITEM_NOT_FOUND`). | 샘플피씨비의 거래 상대는 마스터딜러다 |
| D46-11 | **회수 연쇄.** 마스터딜러의 미회신 견적요청을 회수하면 그가 보낸 하위 재요청도 함께 지운다(회신이 와 있어도). | 상위 문서가 사라진 하위 재요청은 누구도 열 수 없는 고아가 된다 |
| D46-12 | **하위 등록에 '맡길 일'.** 하위 협력사 직접 관리(PARTNER_PORTAL §5.1)는 PCB 전용이었다 — 견적 트랙이 하나라도 있으면 하위를 둘 수 있게 넓히고, 하위마다 PCB 제작·부품 조달을 고른다(내 트랙 안에서만). | 부품 조달만 하는 마스터딜러도 하위가 필요하다 |

- **구현(2026-10-09)**: 마이그레이션 `20261010130000_bom_md_rfq`(`sp_bom_rfq_item` 근거 5컬럼, nullable 추가). lib `bom-rfq.ts`(`resolveMdChildPricing`·`saveRfqReply` 옵션 `allowChildSelection`·근거 물려받기·`childSelectionOf`·`loadChildRfqViewsByParent`·회수 연쇄·직접 트랙 가드), `bom-rfq-md.ts`(후보·맥락·`sendMdChildRfqs`), `partner-children.ts`(`rfqTracksOf`·`resolveChildCapabilities`). 라우트 `GET|POST /api/partner/rfqs/:rfqId/children`, `PUT /api/partner/rfqs/:rfqId`(하위 선정 수용). 계약 `BomRfqChildSelection`·`BomRfqChildView`·`PartnerRfqChildren*`·회신 입력 `childRfqId/marginRate`·포털 `requesterName/canFanOut/childRfqCount`·`PartnerChildTrack`. 화면 — 포털 견적요청 상세에 재요청 패널(`PartnerBomRfqChildrenPanel`: 체크 집합 diff 발송·회신 현황·회신 링크 복사)과 회신 표 '공급 경로 · 마진' 열(`RfqReplyForm` — 하위를 고르면 그 회신의 수량·재고·D/C·납기를 가져오고 단가는 미리보기), 목록 배지(요청처·하위 회신 n/m), 하위 협력사 화면 '맡길 일'. 관리자 견적요청 현황(옛 화면·`src/next`)에 하위 재요청 줄과 대리 접속 링크, 비교표 칸에 근거 한 줄. 메일은 요청 조직명을 본문에 밝힌다. 포털 문구는 ko/en/zh.
- **검증**: 단위 `bom-rfq-md.test.ts` 8. e2e `pnpm -F e2e journey:bom:md`(`specs/journey-bom-md-rfq.e2e.test.ts`) 7/7 — 무대 `e2e부품중개상사`(USD)·하위 `e2e하위부품가`(CNY)·`e2e하위부품나`(USD, 계정·이메일 없음): 포털 등록(부품 조달만 하는 조직) → 남의 협력사·범위 밖 거절 → 재요청(링크 통화 박제, 메일에 요청 조직명+매직링크) → 하위 무계정 회신·매직링크 하위 선정 거절·하위의 재요청 404 → 품목별 선정(실측 위안→달러 0.149121 로 굳음, 마진만 고쳐도 환율 유지) → 관리자 열람·하위 회신 직접 선정 409·대리 접속으로 발송 → 하위 재회신 시 stale·대리 입력 뒤 근거 유지 → 회수 연쇄. 회귀: 하위 협력사 여정 7/7 · 외화 회신 8/8 · 여정 6호 9/9.
- **이월**: 하위별 부분 행 선택 화면(API 는 받는다), 하위 재요청 리마인드. (발주·물류·송금은 §6.43·§6.44.)

### 6.43 마스터딜러 중개 — 발주·물류 단계 — D47 (2026-10-09)

견적 때 정한 계획(품목마다 고른 하위·그때 굳힌 하위 회신가, §6.42)이 발주 뒤에 문서로 이어진다. 샘플피씨비 → 마스터딜러 발주서는 기존 그대로이고, 마스터딜러가 그 품목을 하위에 다시 발주한다.

| 결정 | 내용 | 근거 |
|---|---|---|
| D47-1 | **하위 발주는 별도 문서다**(`sp_bom_md_po` + `sp_bom_md_po_item`) — `sp_bom_po` 에 `parentPartnerId` 를 더하지 않는다. | PCB 는 한 표에 발주처를 두었지만(사양당 발주 하나, 하위가 직접 EQ·생산), BOM 발주 원장은 입고 스캔·검수·선적 묶음·부족분 복구·고객 진행 파생이 전부 그 표를 읽는다(조회 60여 곳). 한 곳이라도 거르지 못하면 고객 진행·입고 판정이 틀린다. 하위 발주는 마스터딜러의 문서이고 물건도 마스터딜러에게 간다 |
| D47-2 | **계획은 견적 때 이미 정해졌다.** 상위 발주 품목 → 회신 행(`rfqItemId`) → `selectedChildRfqId`·`sourceUnitPrice`·`sourceCurrency`. 하위 발주는 그것을 상위 발주 **수량**으로 문서화할 뿐 새로 흥정하지 않는다. 금액은 하위 통화(링크 통화)가 정본 — 마스터딜러의 마진·환율은 들어가지 않는다. 직접 회신 품목은 하위 발주에 없다(`directItemCount`). | 견적과 발주가 다른 값을 말하지 않게 한다 |
| D47-3 | **상위 발주서 × 하위 1건**(유니크 `(poId, partnerId)`), 상위 발주 품목 하나는 하위 발주 한 건에만(유니크 `poItemId`). 종결된 상위 발주서에서는 못 낸다(409 `PO_CLOSED`), 맡길 품목이 없는 조직에게는 못 낸다(409 `NO_CHILD_ITEMS`), 이미 낸 하위는 다시 못 낸다(409 `ALREADY_ISSUED` — 삭제 뒤 재발행). | 유니크 제약이 동시 발행을 막는다 |
| D47-4 | **상태 4칸 = 물류의 첫 구간**: `issued`(보냄) → `confirmed`(하위 확인) → `shipped`(하위 출고, 택배사·송장) → `received`(마스터딜러 수령). 둘째 구간(마스터딜러 → 샘플피씨비)은 기존 선적 흐름 그대로다. 마스터딜러 발주서 화면이 "아직 받지 않은 하위 발주 n건"을 알린다(막지는 않는다). | 하위 → 마스터딜러 구간은 샘플피씨비 창고를 지나지 않는다 — 포장 QR·Invoice·통관이 필요 없다 |
| D47-5 | **누가 무엇을 누르나**는 계약의 `bomMdPoActionsFor(status, role)` 한 곳(서버 판정 = 화면 버튼). 하위(계정이 있으면)는 확인·출고까지와 자기 단계 되돌리기. 발주처(마스터딜러)는 전부 — **계정 없는 하위를 대신해** 확인·출고를 찍고 수령으로 닫으며, 어느 단계든 한 칸 되돌린다. 수령은 발주처만. 출고 전에는 발주처가 삭제할 수 있다. 전이는 상태를 조건에 건 UPDATE 라 둘이 같이 눌러도 하나만 통한다. | 하위는 계정이 없는 경우가 많다(PARTNER_PORTAL §5.1) |
| D47-6 | **메일은 품목을 본문에 싣는다**(`bom_md_po_issued`) — 발주처 이름·품번·수량·하위 통화 금액. 계정 없는 하위는 포털을 열 수 없다. 문의처는 발주처(마스터딜러)다. | 샘플피씨비는 이 문서의 당사자가 아니다 |
| D47-7 | **관리자 전권 = 열람 + 대리 접속.** 발주 목록은 그대로 샘플피씨비 발주만이고, 마스터딜러 발주 줄 아래에 하위 발주(조직·상태·금액·송장)가 붙는다(`AdminBomPoView.childPos`). 대신 처리하려면 그 조직 포털로 대리 접속한다 — 하위 발주·확인·수령이 마스터딜러와 같은 API 다. | §6.42 D46-9 와 같은 원칙 |
| D47-8 | **상위 발주서 발행 취소와 하위 발주.** 아무도 손대지 않은 하위 발주(확인 대기)는 발주서와 함께 거둔다(FK Cascade). 하위가 이미 확인·출고·납품한 하위 발주가 있으면 발행 취소를 막는다(409 `HAS_ACTIVE_CHILD_POS`) — 마스터딜러가 되돌리거나 지운 뒤에 열린다. | 움직인 문서가 상위 삭제로 조용히 사라지면 하위는 근거 없이 물건을 보낸 셈이 된다 |
| D47-9 | **진행 중이면 하위를 끊지 못한다.** 하위 협력사 삭제·사용 중지(포털)와 소속 해제(관리자)의 "진행 중" 판정에 BOM 문서를 넣는다: 회신 왕복 중인 견적요청(`requested`·`quoted` — 견적이 확정·취소되면 마감된다)과 수령 전 하위 발주(`activeBomPairDocCount`). 하위 재요청을 회수하거나 하위 발주를 끝내면 풀린다. 포털·관리자 화면의 진행 건수도 같은 판정이다. | PCB 판정(RELATION_ACTIVE)만 세면 BOM 거래 도중에 매직링크·후보에서 하위가 빠진다 |

- **구현(2026-10-09)**: 마이그레이션 `20261010140000_bom_md_po`(두 표 신설). lib `bom-md-po.ts`(`loadMdPoPlan`·`issueMdChildPos`·`advanceMdPo`·뷰), 라우트 `partner-md-pos.ts` — `GET|POST /api/partner/pos/:poId/child-pos`(발주처: 계획·발행), `GET /api/partner/md-pos`(하위: 받은 발주), `GET /api/partner/md-pos/:id`·`POST …/advance`·`DELETE …`(당사자만 — 아니면 404). 계약 `bom-md-po.ts`(상태·뷰·진행 규칙). 화면 — 포털 발주서 상세의 '하위 협력사 발주' 영역(`PartnerBomChildPosPanel` — 안 보낸 하위 묶음 + 보낸 발주 카드), 카드(`PartnerBomMdPoCard` — 발주처·하위 공용, 버튼만 역할로 갈린다), 하위의 '발주 관리' 위쪽에 받은 발주 목록, 관리자 발주 줄 아래 덧줄(`BomPoExtrasRow`·`PoExtrasRow`). 포털 문구 ko/en/zh.
- **검증**: e2e `pnpm -F e2e journey:bom:mdpo`(`specs/journey-bom-md-po.e2e.test.ts`) 6/6 중 P01~P05 — 계획(하위별 묶음·견적 때 굳힌 단가·직접 조달 제외·남의 발주서 404) → 발행(금액·메일 본문·중복 409·무관한 조직 409) → 진행(하위는 확인·출고까지, 수령은 발주처 409, 건너뛰기 409, 제3자 404, 출고 뒤 삭제 409, 되돌리기, 계정 없는 하위 대행 확인 → 삭제 → 재발행) → 관리자 열람(발주 원장에 섞이지 않음)·대리 접속 처리.
- **이월**: 하위 → 샘플피씨비 직송(지금은 마스터딜러를 거친다), 미수령 하위 발주가 있을 때 샘플피씨비행 출하를 막을지(지금은 알리기만), 하위 발주의 부분 수량·공급 부족 신고, 마스터딜러 → 하위 지급 기록(마스터딜러의 장부 — 샘플피씨비 돈이 아니라 뒤로 미뤘다).

### 6.44 송금 원장 — D48 (2026-10-09)

외화 발주(§6.41)가 생기면서 "얼마를 발주했고 실제로 얼마가 나갔는가"를 통화별로 남길 자리가 필요해졌다. PCB 송금 원장(PCB_PARTNER_TRACK D15)과 같은 모양·같은 규칙이다(사용자 결정 3A).

| 결정 | 내용 | 근거 |
|---|---|---|
| D48-1 | **발주서 1:N 송금**(`sp_bom_remittance`) — 부분·분할 송금이 실재한다. 사람 협력사 발주만(공급사 발주는 공급사 사이트에서 결제 — 409 `NOT_PARTNER_PO`). | PCB 와 같은 이유 |
| D48-2 | **송금 통화 = 발주 통화**(서버 강제). 지급할 금액 = 결제통화의 **실제 공급 금액**(공급 부족 신고분 제외 — `actualSupplyAmountOf`). 잔액·상태(미지급·일부·완료·초과)는 그 통화로 계산한다. | 잔액을 같은 통화로만 뺀다 |
| D48-3 | **외화는 송금한 날의 실제 환율**과 원화 환산(`krwAmount`)을 박제한다. 환율을 비우면 그날 고시 환율, 없으면 발주서 장부 환율. **환차 = 실제 원화 − 장부 환율로 본 원화**(`fxDiffKrw`) — 양수면 장부보다 더 나갔다. 환율은 세 겹이다: 고객가(견적 고정+마진, D45-2) → 장부(발행일 실제, D45-6) → 지급(송금일 실제). | 발주 환율로 뭉개면 환차손익이 사라진다 |
| D48-4 | **초과 지급을 막지 않는다** — 실제로 일어난 일이면 적혀야 하고 상태가 `over` 로 드러난다. **정정은 삭제 뒤 다시 적는다**(수정 API 없음) — 누가 언제 적었는지가 남는다. | 돈 기록을 조용히 고쳐 쓰지 않는다 |
| D48-5 | **협력사에게는 받은 금액·잔액만**(결제통화) — 환차·원화 환산은 샘플피씨비 회계라 포털 응답에 없다. | 보는 쪽에 따라 통화가 갈린다(D45-7) |
| D48-6 | **송금 기록이 있는 발주서는 발행 취소할 수 없다**(409 `HAS_REMITTANCE`) — 기록을 먼저 지워야 한다. 원장이 발주서에 FK(Cascade)로 붙어 있어 가드가 없으면 발주서 삭제가 돈 기록을 함께 지운다. | PCB 의 같은 가드(HAS_REMITTANCE) |

- **구현(2026-10-09)**: 마이그레이션 `20261010150000_bom_remittance`. lib `bom-remittance.ts`(요약·환차·기록 — 발주 모듈을 읽지 않는다), 라우트 `admin-bom-remittances.ts` — `GET|POST /api/admin/bom-pos/:poId/remittances`, `DELETE …/:id`. 발주 목록에 요약(`AdminBomPoView.remittance`), 포털 발주 상세에 받은 금액·잔액. 화면 — 관리자 발주 줄 아래 송금 요약(상태·지급/잔액·환차)과 펼치는 기록 표·입력(잔액 채우기), 옛 화면·`src/next` 공용 상태 `useBomRemittanceEditor`.
- **검증**: 단위 `bom-remittance.test.ts` 8(상태·원화/외화 요약·분할 환차·진행 규칙). e2e 같은 여정의 P06 — 달러 발주 분할 지급(실측: 40.86달러, 장부 1,352.59 · 실제 1,382.59 → 환차 +1,226원) → 환율 생략 시 고시 환율 → 지급 완료 → 포털에는 환차 없음 → 초과 지급 `over` → 삭제로 복귀 → 남의 발주서 번호 404 → 관리자 화면(요약·환차·기록 2건)·포털 화면(입금·잔액).
- **이월**: 이체증 첨부(PCB 는 `sp_file`), 지급 완료 통지 메일, 협력사별·기간별 송금 집계 화면, 입금 현황 메뉴(지금은 발주서 상세에만 보인다).

### 6.45 외화·마스터딜러 — 상세 검증과 흔적 주행 (2026-10-09)

§6.41~6.44 의 세 여정은 API 로 약속을 확인했다. 사용자 요청으로 **화면 동선을 직접 밟는 상세 여정**과 **칸마다 멈춰 남기는 흔적 주행**을 더했다.

- **흐름 도구** `e2e/helpers/bom-md-flow.ts` — 견적요청 발송부터 송금 완료까지 열세 칸을 한 칸씩 끊어 실행한다(`BomMdCase.advanceTo(n)`). 칸마다 스스로 검증하고 그 칸에서 나온 값을 돌려준다. 이야기는 다섯 품목·세 통화(마스터딜러 USD + 하위 CNY·USD, 직접 협력사 CNY·KRW).
- **상세 여정** `pnpm -F e2e journey:bom:detail`(`specs/journey-bom-md-detail.e2e.test.ts`) 15/15 — 화면: 마스터딜러 포털 재요청(체크→보내기), 품목별 하위 선정·마진(**미리보기 = 서버 저장값**), 관리자 비교표 환율 직접 입력·선정 적용, 새 관리자 화면(`/admin/next`)의 같은 정보, 마스터딜러 하위 발주 대행(확인→송장→출고→수령), 관리자 송금 기록(추가·잔액 채우기·삭제), 포털 영어·중국어. 경계: 조직 통화 변경 뒤에도 박제 유지, 환율 변경 시 그 통화 품목만 재환산, 고객 응답 미노출, 확정 뒤 매직링크·재요청·회신·환율 409, 상위 발주서 삭제 시 하위 발주 연쇄 삭제, 원화 송금(환율 무시)·공급 부족 뒤 지급액 감소·공급사 발주 409·협력사의 관리자 주소 403, 해외 송장 초안(결제통화·부족분 제외), 대리 접속 쓰기 원장·메일 원장, 부분 범위(받은 집합만 하위에), 계정 있는 하위(관리자 연결·원화 → 달러 교차환율).
- **흔적 주행** `pnpm -F e2e demo:bom-md-trail`(`specs/demo-bom-md-trail-keep.e2e.test.ts`, DEMO_KEEP) 13/13 — 칸마다 Case 를 하나씩 새로 만들어 그 칸까지만 올리고 멈춘다(제목 「[BOM 흔적 Txx] …」, 고객은 데모 계정). 대장 `e2e/output/journey/trail-bom-md.html` 에 칸별 한 일·볼 곳 링크(관리자 Case·협력사 포털 대리 접속·하위 회신 페이지·고객 화면)·그 칸의 값·스크린샷이 실린다. 정리는 수동(관리자 [Case 강제 영구 삭제]).
- **상세 여정이 잡은 결함 3건(교정)** — API 여정은 통과하던 것들이다.
  1. **관리자 화면에서 환율·송금 금액을 입력하면 저장이 안 됐다.** 숫자 입력칸(`type=number`)의 `v-model` 은 값을 숫자로 주는데 문자열로 보고 `trim()` 해서 누르는 순간 터졌다(요청이 아예 안 나감). `useBomPartnerFxEditor`·`useBomRemittanceEditor` 가 어느 쪽이 와도 문자열로 읽게 고쳤다.
  2. **마스터딜러 단가 미리보기가 저장값과 달랐다**(0.004 vs 0.0039). 환산 단가(이미 4자리 반올림)에 마진을 곱해 반올림이 두 번 들어갔다. 하위 재요청 뷰에 환율(`rateToParent`)을 실어 화면이 서버와 같은 식(회신가 × 환율 × (1+마진), 끝에서 한 번 반올림)을 쓴다.
  3. **하위의 무로그인 회신 페이지에 누가 요청했는지가 없었다**(API 는 주는데 화면이 안 그렸다). 「요청처 ○○」를 붙였다.
- **재점검에서 더한 가드 2건(같은 날)** — 구현 뒤 "남은 문제"를 다시 훑어 찾았다. 둘 다 PCB 에는 있고 BOM 에는 빠져 있던 것이다: 송금 기록·진행된 하위 발주가 있는 발주서의 발행 취소 차단(D48-6·D47-8), 진행 중 BOM 거래가 있는 하위의 삭제·사용 중지·소속 해제 차단(D47-9). 상세 여정 D07·D16, 단위 `partner-children.test.ts` 가 고정한다(상세 여정 16/16).
- **교훈**: 저장 경로를 API 로만 검증하면 화면의 입력 처리(형 변환·미리보기 계산)는 통째로 비어 있다 — 새 입력 화면은 **실제로 타이핑해 저장하는 케이스**를 하나씩 둔다.

### 6.46 공급사 비교 — 선정을 한 번에 적용 (2026-12-18)

**증상.** 「공급사 비교·선정」에서 「선정 적용」이 행 수만큼 오래 걸렸다. 운영의 선정 이벤트 시각 간격으로 읽은 값: 141행 견적은 한 행에 약 0.45초(137행 62초), 78행 견적은 약 0.27초, 39행 견적은 약 0.14초 — **한 행에 걸리는 시간이 견적 행 수에 비례**했다(약 25ms + 3.1ms × 행 수).

**원인.** 화면이 바뀐 행마다 `POST …/rfq-selection` 을 차례로 보냈고, 서버는 한 행을 고칠 때마다 견적의 모든 행을 읽어 합계를 다시 낸 뒤 **모든 행을 한 줄씩 다시 썼다**(`persistQuoteItemsInTransaction` — 행마다 JSON 열 셋 포함). 일의 양이 (바꾼 행 수 × 견적 행 수)다. 화면도 한 건이 끝날 때마다 견적 상세·회신 목록을 다시 불렀다(부차적).

**바꾼 것.**
- **일괄 주소** `POST /api/admin/bom-quotes/:id/rfq-selections` `{ changes: [...] }` — 협력사 회신(partner)과 공급사 구매 조건(supplier)이 섞여도 된다. 코어는 `applyAdminRfqSelections`(`lib/bom-rfq.ts`).
- **한 트랜잭션**: 견적 행 잠금(`FOR UPDATE` — 회신 저장·견적요청 발송·관리자 부품 교체와 같은 잠금) → 견적·행 한 번 읽기 → 변경을 메모리에서 모두 적용 → `computeQuote` 한 번 → **값이 달라진 행만 UPDATE** → 선정 이벤트는 지금처럼 행마다 한 건(`createMany`).
- **전부 되거나 전부 안 된다**: 한 행이라도 선정할 수 없으면 409 `SELECTIONS_REJECTED` 로 그 행들을 사유와 함께 **모두** 돌려주고 아무것도 쓰지 않는다(그사이 굳힌 환율도 되돌아간다). 화면은 품번·사유 목록과 행의 「선정 불가」 표지로 보여 준다. 예전에는 실패 앞의 행만 반영된 채 멈췄다.
- **판정은 한 벌**: 공급사 쪽 판정을 `stageQuoteCandidateSelection`(메모리 적용)으로 떼어 한 건(`applyQuoteCandidateSelection` — 고객·관리자 부품 교체)과 일괄이 같이 쓴다. 협력사 쪽은 `stagePartnerRfqSelection`. 단건 주소 `…/rfq-selection` 은 같은 코어를 한 건짜리로 부른다(e2e 헬퍼가 쓴다).
- **저장 함수**에는 선택 인자만 더했다 — `persistQuoteComputed` 의 `changedItemIds`(이 행들만 쓴다)·`selectionEvents`. 안 주면 지금까지처럼 모든 행을 쓴다. 다른 호출부 20여 곳은 그대로다. 달라진 행은 `changedQuoteItemIds`(같은 트랜잭션에서 읽은 저장본과 **저장되는 열만, DB 에 적히는 모양으로** 비교)가 고른다 — 환율이 바뀌어 다른 행의 원화 환산이 달라지면 그 행들도 잡힌다.
- **환율**은 한 건씩 고르던 때의 결과와 같다: 공급사 구매 조건이 하나라도 있으면 지금 환율로 모든 달러 행을 다시 환산하고, 협력사 회신뿐이면 견적에 굳은 환율을 쓴다. 같은 묶음에서 협력사 달러 환율을 처음 굳히면 그 지금 환율을 따른다(한 견적 안에서 달러는 한 값 — 예전에는 누른 순서에 따라 갈렸다).

**결과가 같은가(실데이터 대조).** 옛 코드(`git show HEAD:`)로 한 건씩 적용한 결과와 새 코드로 한 번에 적용한 결과를 로컬 실데이터에서 견주었다 — 둘 다 실제 트랜잭션 안에서 돌리고 롤백했다. 견적 22건(최대 940행·366건) + 혼합 묶음 5건(공급사 + 협력사 원화·달러 + 해제, 달러 환율 변경·협력사 환율 처음 굳히기 포함)에서 **모든 행의 값·견적 합계·굳힌 환율·선정 이벤트가 일치**했다. 다른 점은 하나다 — 이벤트의 `previousLineTotalKrw`: 예전에는 같은 적용 안의 앞 건이 환율을 다시 적용한 뒤의 값이 적히기도 했고, 지금은 모두 **적용 직전 저장값**이다(환율이 바뀐 견적에서만 차이).

| 견적(로컬) | 선정 건수 | 예전 | 지금 | 행 UPDATE |
|---|---|---|---|---|
| 141행 | 26 | 2.7초 | 0.08초 | 3,692 → 30 |
| 444행 | 109 | 31.6초 | 0.31초 | 48,505 → 133 |
| 940행 | 366 | 212.6초 | 0.97초 | 344,406 → 465 |

**고정.** 단위 `bom-rfq-selections.test.ts`(달라진 행 판정·저장 인자·일괄 적용·거절·해제·가드). 화면은 상세 여정 D04(옛 화면의 「선정 적용」)가 밟는다.

**남은 것.** 고객 화면의 후보 선택(`applyQuoteCandidateSelection` 단건)과 자동저장은 여전히 행 하나에 모든 행을 다시 쓴다 — 한 번에 한 행이라 체감은 작지만 같은 인자(`changedItemIds`)로 줄일 수 있다. 그 경로는 견적 행 잠금이 없으므로 잠금부터 넣어야 한다(잠금 없이 달라진 행만 쓰면 동시 저장 때 합계와 행이 어긋날 수 있다).

**검증 도구의 교훈.** 롤백되는 트랜잭션 안에 픽스처를 만들 때 **id 를 직접 주지 않는다** — 행은 롤백돼도 InnoDB 의 자동 증가 카운터는 되돌아가지 않아, 그 뒤에 만들어진 실제 행이 그 큰 번호를 이어 받는다.

### 6.47 발주 누락 안내 — 발주서에 들어가지 않는 줄을 사유마다 (2026-12-19)

**증상.** 발주서는 매핑된 구매처의 줄만 담는다(`collectPoDraftGroups`) — 협력사 회신 선정 줄과, `supplierCode` 가 등록된 공급사 조직의 구매 조건 줄. 나머지는 **조용히 빠졌다**. 운영 SMT #38(BOM 1918) 실측: 당사 구매 139줄 가운데 발주서에 든 것은 디지키 45줄. mouser 9 · unikeyic 47 은 공급사 조직이 없어 빠졌고(발행 대화상자에 경고는 있었다), **구매처를 고르지 않은 38줄은 어디에도 안 나왔다**. 빠진 줄은 SMT 자재 검수(§23.6)에서야 드러났다.

**바꾼 것.**
- `planPoRows`(lib/bom-po.ts)가 발주 대상과 빠지는 줄의 사유를 함께 낸다. 발주서 생성과 미리보기·누락 안내(`loadBomPoPlan`)가 같은 판정을 쓴다. 고객 사급(`customer_supply`) · 뺀 줄 · 고르지 않은 시트는 수량과 금액에서 뺀다. 공급사 구매 조건은 승인된 공급사 조직에 연결한다.
- 사유: `no_selection` 구매처 미정 · `unmapped_supplier` 공급사 미등록(공급사 코드마다) · `rfq_missing` 선정한 회신이 지워짐 · `added_after_issue` 그 구매처의 발주서가 이미 나간 뒤 생기거나 바뀐 줄(견적 · 구매처마다 발주서 하나라 다시 낼 수 없다).
- `GET /api/admin/bom-quotes/:id/pos` 응답에 `coverage { total, ordered, waiting, gaps[] }` 를 싣는다 — 발주서에 든 줄 · 낼 수 있지만 아직 안 낸 줄 · 빠지는 줄.
- 같은 응답의 `drafts`에 구매처별 발주 품목과 수량·단가를 담는다. 신규·이전 관리자 화면 모두 이 목록으로 발주 창을 그린다. 발주 생성 요청이 409로 거절되면 그 건의 BOM 상세·협력사 견적·발주서를 다시 읽고, 사라졌거나 발행·보류된 구매처를 선택에서 뺀다. 메모는 유지한다. 다시 선택할 수 있게 된 구매처는 담당자가 직접 고른다.
- 화면: 「조달·발주서」 패널 머리 아래 주의 띠(발행 뒤에도 남는다)와 [발주서 생성] 대화상자가 같은 목록(`po/PoGapList.vue`)을 보인다 — 사유 · 종수, [부품 보기]로 행 · 품번, 사유마다 할 일(구매처 고르기 · 파트너 관리에 공급사 등록 · 발주서 지우고 다시 내기 또는 따로 구매). 예전 대화상자의 「발주 대상 외(미매핑)」 경고는 이것으로 바꿨다.

**고정.** 단위 `bom-po-coverage.test.ts`(사유별 분류 · 발행 전 대기 · 생성 대상 불변). 로컬 BOM 2314 화면 실측: 139줄 · 발주 91 · 구매처 미정 48(대부분 §25 이전 복제라 NC 줄이 그대로인 것).

### 6.48 발주 미리보기와 발행 직전의 품목 대조

발주 창에서 A 구매처의 한 줄만 보고 선택한 뒤, 다른 담당자가 B의 한 줄을 A로 옮길 수 있다. 두 구매처에 모두 품목이 남아 있으면 구매처 번호만으로는 이런 변경을 알 수 없다. 일반 BOM과 SMT 진행 건에 같은 대조 절차를 쓴다.

1. `GET /api/admin/bom-quotes/:id/pos`의 `drafts[]`에 구매처별 `version`을 싣는다. 견적과 구매처, 품목 ID, 품번·제조사, 선택 후보와 회신·공급사 구매 조건, 수량, 단가·통화와 금액을 반영한다. 표시 순서와 발행 시점의 장부 환율은 제외한다.
2. 회신 선정·환율 저장·공급사 조회가 끝나면 해당 견적의 발주 목록도 갱신한다. 두 관리자 화면은 발주 창을 열기 직전에 다시 조회하고, 성공한 경우에만 기본 선택을 만든다. 조회 실패 시 이전 목록으로 창을 열지 않는다. 다른 견적으로 이동하면 늦게 도착한 결과는 무시한다.
3. 구매처를 선택한 시점의 버전을 보관한다. 창을 연 채로 목록이 갱신되면 구매 조건이 달라진 구매처를 선택에서 빼고 알린다. 다른 구매처의 선택과 메모는 유지한다.
4. `POST /api/admin/bom-quotes/:id/pos`에 `partnerIds`, `draftVersions`(구매처 번호별 버전), `memo`를 보낸다. 버전 정보가 전혀 없는 이전 화면에는 409 `PO_PREVIEW_REQUIRED`로 메모 복사와 페이지 새로고침을 안내한다. 선택한 구매처의 버전이 일부 누락되거나 달라졌다면 409 `PO_PREVIEW_CHANGED`로 전체 발행을 거절한다. 대상이 모두 사라진 구매처는 `NO_ELIGIBLE_ROWS`, 이미 발행한 구매처는 `ALREADY_ISSUED`로 안내한다. 하나라도 걸리면 함께 고른 구매처까지 발주하지 않으므로, 안내에 발주하지 않았다는 것과 다음에 할 일을 함께 적는다.
5. 발행 트랜잭션에서 견적을 잠근 뒤 대상 품목을 다시 계산한다. 결제 뒤 사급 전환처럼 상위 견적의 시각을 바꾸지 않는 변경도 걸러낸다. 모든 검사가 끝나야 발주서를 저장하고, 발행에 성공한 뒤에만 메일과 공급사 카트 작업을 실행한다.
6. 트랜잭션 시작 대기는 최대 10초, 시작 후 처리는 행 잠금 대기를 포함해 최대 60초로 설정한다. DB 자체의 잠금 제한이 먼저 적용될 수 있다. 시간이 초과되면 503 `PO_ISSUE_TIMEOUT`으로 안내한다. 화면은 발주 이력을 다시 읽고 메모를 보존하되 선택은 해제한다. 자동 재발행은 하지 않는다.

DB 변경은 없다. API와 관리자 화면을 함께 배포하고, 이전 버전의 화면을 계속 사용하고 있으면 새 화면을 열어 미리보기를 다시 확인한다. 부족분 대체발주와 하위 협력사 발주는 별도 경로다.

회귀 시험은 `bom-po-review-gate.test.ts`, `journey-bom-supplier-procurement` G02a·G02b·G02c, `smt-repicked` ⑬, `smt-po-preflight`, `journey-bom-confirm-admin` C07이다.

**2027-01-01 10:14 배포**(`45ae5ee3f`) — API와 웹만 바꿨다. 운영 화면에서 발주 창을 열어 확인했다(발행하지 않음): #2127은 배포 전과 금액이 같고, #226은 새 화면과 이전 화면의 금액이 같다. 회신 선정 직후와 거절 안내는 시험 환경에서 확인했다.

## 7. 레거시 교훈 승계 가드

- 수동값 보호: `source='manual'` 행은 자동 동기화 불가침(레거시는 24h sync가 대리 입력을 덮음).
- 조회 무부작용: GET이 행 생성/UPDATE를 유발하지 않는다(레거시 비교탭 gotcha). ensure류는 명시 POST.
- 파생 표시 vs 박제 확정 분리(snapshot-freeze): 후보·회신 표시는 원장 파생, 선정 시에만 박제.
- 상태 계층 분리: quote.status ↔ RFQ status ↔ (2차) 발주 status — 같은 문자열 겹침 금지.
- mbId는 문자열 조인 키(FK 금지), 코드 사전은 api-contract 단일 정본, 라우트·메뉴·i18n 동시 추가.

## 8. 시안(.tmp/Sample PCB 관리자 화면 260729.html) 채택/조정 기록

**채택**: Case 단일 척추·12단계 타임라인 표시·운영 메뉴 단순화(업무영역별) — 기존 결정과 동형 /
진행현황 목록 형식(요약 카드+필터 탭+현재단계+인라인 액션) / 품목×파트너 매트릭스 비교 +
[품목별 최저가 일괄 선정] / 파트너 기준정보(유형·통화·상태, 공급사·사람 동거 = sp_partner와 일치) /
연결 문서 레지스트리 / RFQ 응답률 지표(후속) / Case 표시 채번.

**조정**: ① 12단계는 고정 상태머신이 아니라 **파생 표시 타임라인**(상태 계층에서 계산 — 경직 회피)
② 공급사 "회신 등록"은 수동이 아니라 **구매 조건 원장 자동 파생 + [회신 비교·선정] 진입=선정 부품 MPN 3사 백그라운드 최신조회**
③ 모듈 스위처는 **2모듈(통합 관리·스마트 BOM)로 시작**, 4영역(PCB·PCBA·기술개발)은 자리만 —
기존 메뉴 재배치는 각 모듈이 실제로 생길 때.
