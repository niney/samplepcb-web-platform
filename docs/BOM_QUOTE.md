# 고객 스마트 BOM 견적 (BOM Quote)

> 정본 설계 문서 (2026-07-19). 레거시 vueline `spSmartBomV2`(고객 BOM 업로드 페이지)의
> **재설계 재구현** — 동일 이식이 아니라 레거시 결함을 교정한 새 구현이다.
> 관련: `docs/PARTS_SEARCH.md`(부품 카탈로그 — 매칭·구매 조건의 원천), `AGENTS.md`.

## 한눈에

```
고객(/app/bom, 회원 전용)                sp-node(/api/bom)                sp-engine(:8400)
 업로드(xlsx/xls/csv/…) ───────────▶ POST /quotes(원본 파일서버 보존) ──▶ 전체 시트 파싱 잡
 시트 분석 완료 ──────────────────▶ 분석 원문 JSON을 append-only 스냅샷으로 즉시 박제
 시트 선택(다중 선택) → build ─────▶ 스냅샷에서 안정 ID 라인 + 필요수량 생성
 검토(수량·구매 조건·포함) → 1s 자동저장 ─▶ PATCH(draft, ID 기반 수정 명령)
 (버튼 없음 — 조용한 자동 보강) ◀──── 영속 분석으로 독립 검색 실행 ─▶ Mouser/DigiKey/UniKeyIC
   "가격·재고 확인 중…" 라벨만        └ 자동 인제스트 → 엔진 기술·구매 조건 판단 반영
 견적요청(제목 입력) ───────────────▶ POST /request(서버 재계산·동결)
관리자(/app/admin/smartbom/cases/:id) 순차 검토·견적 가안·선택적 회신 메일·재발송
```

- **상태**: `draft → requested → reviewing → answered → closed` (+ requested/reviewing의
  `canceled` — 취소·삭제·보존 기간 규칙은 아래 "취소와 보존 기간"). 관리자 기본 흐름은 `검토 시작 → 품목 확인 → 고객 회신 확정`이며,
  `answered`는 화면에서 **고객 확인 대기**로 표시한다. `answered` 전이는 전용 완료 API가
  순서와 품목 확인을 다시 검증한다. 더 진행하지 않는 견적만 보조 메뉴의 **견적 마감**으로
  `closed`(화면 표기 **마감**) 처리한다. 마감은 신규 고객 주문을 막는 견적 문서 조치일 뿐
  주문·결제·발주·배송까지 끝났다는 뜻이 아니다. 전이는 서버 검증
  (`lib/bom-quote.ts QUOTE_TRANSITIONS`), requested 이후 고객 수정 불가(409).
- **회신 공개 경계**: 검토 중 저장한 확정가·고객 회신 메모는 관리자 초안이다. 고객 DTO에는
  `answered|closed` 이후에만 공개하며, 고객 회신 확정 시 기본 선택된 이메일을 해제할 수 있고 확정
  뒤에는 같은 내용으로 이메일만 다시 보낼 수 있다. 받는 주소는 회원 이메일을 기본으로
  표시하되 관리자가 발송별로 수정할 수 있으며, 수정 주소는 회원정보에 저장하지 않는다.
- **견적서 참고 이미지**: 화면 미리보기에는 선정 카탈로그→선정 후보→엔진이 검증한 정확 일치
  순서의 부품 이미지를 MPN과 함께 표시한다. 인쇄/PDF에서는 관리자가 이미지 포함 여부를 선택할 수
  있고, 이미지가 공급 부품의 정본으로 오인되지 않도록 제조사·MPN이 실제 공급 기준임을 명시한다.
- **견적서 전용 담당자**: 관리자 `BOM 견적` 설정의 담당자명·이메일을 고객·관리자 BOM 견적서에만
  사용한다. 전용 값이 빈 쌍이면 사업자정보의 정보관리책임자를 폴백으로 사용하며, PCB 견적·주문
  문서·협력사 알림에는 적용하지 않는다. 회사·대표·주소·전화·계좌는 계속 영카트 사업자정보가 정본이다.
- **1차 종점 = 견적요청(RFQ)**. 결제 연계(거버식 카트 스냅샷→orderform)는 2차.
- **회원 전용**(비로그인 → 그누보드 로그인 왕복). 데이터 흐름은 sp-node 신규 소유 —
  xpse(sp_estimate_document) 브릿지 안 함(2026-07-19 사용자 결정).

## 데이터 모델 (Prisma, 공유 DB — 추가형 `migrate deploy`만)

- `sp_bom_quote`(SpBomQuote): mbId·title·status·fileName·contentHash(SHA-256)·
  engineJobId(최초 파싱 잡 추적용)·**activeAnalysisRunId(현재 분석 정본)**·
  **activeSupplierSearchRunId(현재 공급사 검색 실행)**·**buildStatus(파싱·선택·계산 생명주기)**·
  setQty/spareQty·
  **예상 스냅샷**(itemsTotal/shippingFee/managementFee/finalTotal/usdKrwRateUsed/uncostedCount)·
  **enrichStatus/enrichedAt(자동 보강 생명주기 — 서버 영속 단일 진실)**·
  customerMemo·adminMemo(내부)·answerNote(고객 노출)·confirmed*(관리자 확정)·requestedAt/answeredAt·
  **canceledAt/purgeAfter(취소 시각 · 고객에게 고지한 자동 삭제 예정 시각, 2026-10-05)**
- `sp_bom_analysis_run/sheet/component`: 엔진 분석 1회를 append-only로 보존한다. component의
  `payload`는 엔진 `ComponentRecord` JSON을 변환 없이 그대로 박제하고, componentId·시트·원본 행·
  상태·검색 텍스트처럼 정렬/조인에 필요한 안정 필드만 열로 승격한다. 알 수 없는 신규 엔진 필드도
  런타임에서 보존되며, 조회 계층이 늦게 따라가도 원본 데이터는 유실되지 않는다. 추출 계약 1.3의
  가변 폭 CSV 복구 계보(`row_shape`: 원본/복구 셀·병합 열)도 같은 payload에 보존하고,
  `row_shape_recovered|row_shape_invalid` 검토 신호는 화면에서 쉬운 한국어 문구로 표시한다.
- `sp_bom_supplier_search_run`: 어떤 분석 run과 옵션으로 독립 공급사 검색을 실행했는지,
  엔진 jobId·preflight·상태·오류·시각과 완료 시 실제 API 호출·캐시 적중·소요시간·한도 소진
  요약을 영속한다. 엔진 재시작으로 잡이 사라지면 같은 분석 스냅샷에서 새 실행을 만들 수 있다.
- `sp_bom_supplier_search_trace`: 공급사 검색 실행별·엔진 componentId별 `supplier-search-trace-v1`
  원본 JSON을 박제하고 rowIdx·최초/fallback 검색어·시도 수만 열로 승격한다. 후보/구매 조건마다 중복하지
  않으며 실행 삭제 시 함께 삭제된다. BOM 목록 폴링에는 compact 요약만 포함하고 전체 시도 이력은
  후보 상세 API에서 지연 조회한다. trace 도입 전 실행은 실제 과정을 역산하지 않고 이력 없음으로 둔다.
- `sp_bom_supplier_daily_usage`: 회원별 KST 일자 검색 횟수. 기존 프로세스 메모리 카운터와 달리
  sp-node 재시작·다중 인스턴스에서도 일일 한도가 유지되며 조건부 원자 증가로 동시 요청을 제한한다.
- `sp_bom_quote_item`(SpBomQuoteItem): **id(영속 행 식별자)**·rowIdx(표시 순서)·
  analysisComponentId(추출 정본 연결)·included·mpn·bomQty·**orderQty(박제 수량 = 단일 진실)**·
  matchStatus(auto|manual|none)·**matchEvidence Json(엔진 판정·안전 후보·선정 정책 스냅샷)**·
  **recommendedCandidateKey/selectedCandidateKey/selectionSource**(자동 추천과 실제 선택 분리)·
  partId(sp_part 느슨한 참조, FK 없음)·
  **selectedOffer Json(구매 조건 스냅샷 박제 — 가격구간 사다리 포함·pinned)**·lineTotalKrw·sourceRow(원본 근거)·
  sourceSheetIndex/sourceSheetName
- `sp_bom_quote_candidate`(SpBomQuoteCandidate): quoteItemId로 안정 행에 연결하며 엔진의 `identity_key`가 묶은
  부품 후보의 견적 문맥 스냅샷. 엔진 선택 자격·기술 순위·구매 조건/가격구간·검증 근거를 보존해 엔진 인메모리 잡이
  사라져도 고객과 관리자가 동일한 후보를 비교한다. 스펙은 기술 순위 최상 후보를 정본으로 삼고
  공급사별 값의 임의 필드 병합은 하지 않으며, 동일 부품의 공급사 구매 조건만 한 후보 아래 통합한다. 신규
  검색은 sp-engine이 기술 판정 후 공급사별 기술 상위 3개와 가격 상위 2개 그룹의 합집합으로 제한하고
  행당 최대 10개 그룹을 저장한다. sp-node도 구형·과대 응답을 10개로 방어 제한하되 현재 명시 선택,
  엔진 적용·추천·기술 사전선정 후보는 상한 안에서 우선 보존한다.
- `sp_bom_quote_selection_event`(SpBomQuoteSelectionEvent): quoteItemId 기준으로 고객 명시 선택의
  이전/선택 후보·MPN·구매 조건·행 금액·이유를 누적한다. 행 갱신과 분리되어 선택 감사 이력이 보존된다.
- `sp_bom_quote_sheet`(SpBomQuoteSheet): 엔진이 분석한 전체 시트의 index/name/status/componentCount·
  failureReason/warnings와 고객의 selected 스냅샷. 견적·관리자 상세에서 동일하게 조회한다.
- 원본 파일: 파일서버(serviceType `bom`) + `sp_file`(refType `sp_bom_quote`) —
  관리자 다운로드는 서버 경유 스트리밍(pathToken 클라 미노출).
- xpse 의 `sp_bom_document`/`sp_estimate_document` 는 **별도 DB**(이름 충돌 없음 확인) — 무관.

## 가격·수량 규칙 (@sp/utils bom-pricing — 서버·FE 동일 함수, 골든 테스트 14)

| 규칙 | 레거시 대비 |
|---|---|
| 가격구간: 주문수량 이상 구간 중 최대, 최소구간 미달 시 최소구간 단가 | 보존 |
| 수량 박제: `orderQty = max(BOM수량×(세트+예비), MOQ)` → **주문배수 올림** | 배수 보정 신규(레거시 죽은 필드) |
| 합계: `Σ(단가×orderQty, included 라인) + 운송료 + 관리비`, VAT 별도 | items=합계 기준 통일(레거시 불일치 결함 교정) |
| 현재 엔진 결과: sp-engine이 기술 1순위를 감사 근거로 보존한다. 저항·커패시터 동급 안전 후보 및 제조사 미기재 정확 MPN 검토 후보는 **실효 총액 최저**를 적용하고, 그 밖에는 기술 1순위를 유지한다. 기술 1순위가 구매 불가하면 다음 안전 후보군을 실제 적용 후보로 분리한다. 각 후보군 안에서는 **구매 가능성→과다주문 위험→실효 총액→주문수량**으로 구매 조건을 정한다. sp-node는 적용 후보 키와 안정 `offer_key`, 주문수량·가격구간·환산단가를 검증 후 그대로 저장 | 신규 — 기술·구매 판단을 엔진으로 일원화 |
| `pickDefaultOffer`: 엔진 후보가 아닌 카탈로그 직접 선택·구매 조건 갱신에만 사용 | 추천 판단과 분리 |
| `pinned`(사용자 명시 선택): 수량·환율 변경 시 저장한 엔진 후보를 무호출 재평가 API로 다시 계산하고, 요청 구매 조건이 여전히 허용될 때 유지 | 레거시 "선택 pkg 내 탐색" 일반화 |
| 통화: 구매 조건 원통화 보존. USD는 한국수출입은행 자동 환율(매매기준율/TTS 선택)+안전계수로 KRW 예상 환산. 장애 시 수동값→마지막 정상 캐시 순 폴백, 모두 없으면 uncosted 경고 | 신규 |
| samplepcb 파생 구매 조건은 견적 선정 후보 제외(자기 선택 순환 방지) | — |
| 납기: "확정 시 안내" 문구 | '2주' 하드코딩 제거 |

**서버 재계산 원칙**: 합계는 항상 서버가 스냅샷에서 재계산(클라 금액 불신). 검색 완료 후
스냅샷 구매 조건·주문수량·적용 가격은 엔진 결정을 서버가 검증해 저장하며, sp-node는 저장 스냅샷의
라인·견적 합계만 재계산한다. 최종 확정가는 관리자 검토가 결정하는 RFQ 모델.

## 조용한 자동 보강 (2026-07-20 — 고객에게 "공급사 검색" 개념 비노출)

build 직후 서버(`routes/bom-quotes.ts autoEnrichQuote`)가 판단·실행하고 FE 는 상태 라벨만:
- **필요 조건**: 엔진 판정(`matchEvidence`)이 없는 업로드 라인 OR included 미매칭 라인 존재
  OR 구매 조건 갱신 후 경과 시간 > `freshnessHours`(기본 24h). 카탈로그가 신선해도 최초 업로드는 반드시 엔진
  검증을 거쳐 느슨한 MPN 존재 여부가 관리자 수준 판정을 대신하지 못하게 한다.
- **비용 게이트**: preflight 예상 호출은 관측·경고용이다. 예상치가 작업 한도를 넘어도
  검색을 시작하고 sp-engine이 실제 호출 시점의 원자적 job budget으로 `max_calls`를 강제한다.
  실제 한도에 도달한 요청은 `job_call_limit_exhausted`로 구분한다. 회원 일일 한도 소진은
  캐시 전용으로 조용히 축퇴하지 않고 검색 실행 실패 사유로 영속한다.
  활성 검색의 실제 `budget_exhausted` 부품 수는 견적 상세에도 전달하며, 1건 이상이면 고객 결과
  상단에 강조 경고를 지속 표시한다. 작업 호출 상한과 공급사 자체 쿼터를 구분하고 실제 호출 수·상한,
  영향 행 필터를 제공하며 각 행에도 `호출 상한 미검색` 배지를 표시한다. 이미 확인된 후보·금액은
  그대로 사용할 수 있게 하고, 구형 요약의 오집계는 영속 search trace로 복구한다.
- **관리자 운영 화면(2026-07-21)**: `/app/admin/settings`의 `BOM 견적` 탭에서 관리자 설정
  `supplierSearchMaxCalls`와 sp-engine `/capabilities`가 알리는 런타임 안전 상한을 함께 보여주고,
  둘 중 작은 값을 실제 적용 한도로 표시한다. 엔진 연결·공급사 자격증명 준비 여부·캐시 모드/건수와
  오늘 회원 검색 횟수, 최근 10개 실행의 예상/실제 호출·캐시·소요시간·실패를 한 화면에서 확인한다.
  엔진 상한을 넘는 설정은 sp-vue와 sp-node 양쪽에서 저장을 차단한다. `/capabilities`에는 키·경로를
  포함하지 않고 비밀이 아닌 운영 메타데이터만 노출한다.
- **품번 미검색 시 스펙 재검색(2026-07-21)**: `identity`/`hybrid` 품번 검색에서 신뢰할 수 있는
  동일 품번 후보가 없고 BOM의 확정 스펙이 충분하면, 엔진이 품번·제조사를 제거한 `parametric`
  질의로 DigiKey·Mouser를 한 번 더 검색한다. 최초 품번 질의와 응답도 결과에 함께 보존하며,
  preflight·실행 집계는 조건부 2차 호출까지 포함한다. sp-engine은 이 전환을
  `identity_fallback=true`로 명시하고 sp-node는 그대로 투영한다. 이 경우에는
  원본 문자열이 있어도 스펙 후보를 안전성 검증 대상으로 포함하되, 충돌·필수값 누락·물리조건
  불일치 후보는 계속 차단한다. 계보가 없는 일반 MPN 행의 다른 MPN 자동선정도 기존대로 금지한다.
- **검색 범위 provenance(2026-08-04)**: sp-engine 1.10은 실제 최종 질의를 `search_scope`로
  구분한다. MPN과 제조사를 제한하지 않은 스펙 검색은 `any_vendor_spec`이다. 품절 원품번 결과와
  스펙 대체 후보가 합쳐진 경우에는 선정 후보의 `engine_stock_fallback` 또는
  `engine_procurement_fallback` 출처까지 함께 사용해 sp-node가 `matchEvidence.anyVendorSpecSearch`로
  스냅샷에 보존한다. 전자는 재고 부족, 후자는 가격 없음·혼합 조달 실패·과다 주문수량 때문에 실행한
  스펙 검색이다. sp-vue는 선정된 행의 실제 MPN·제조사와 기존 상태 표시를 유지하면서 MPN 위에
  `Any Vendor` 배지와 스펙 검색 툴팁을 추가한다. 과거 견적이나 엔진 필드가 없는 결과를 매칭 점수만으로
  Any Vendor라고 추측하지 않는다.
- **실제 검색 과정 provenance(2026-07-21)**: sp-engine 1.5는 component마다 최초 검색어와
  조건부 스펙 fallback 검색어, 공급사별 논리 시도 순서·전략·API/캐시 출처·결과 수·HTTP 재시도 수·
  소요시간·fallback 사유를 구조화한다. API 키·헤더·원본 요청 body·URL은 기록하지 않는다.
  sp-node는 이를 실행 스냅샷으로 저장하고 판단을 재구성하지 않으며, sp-vue는 결과 행에 최초 검색어와
  fallback 여부만 한 줄로 표시하고 후보 비교의 접힌 `검색 과정`에서 전체 이력을 보여준다. 오염된
  BOM 셀의 긴 품번도 검색 자체는 바꾸지 않고 trace 표기만 500자로 제한한다. trace 조립·파싱 실패는
  검색 배치나 견적 판정 실패로 승격하지 않으며, sp-node는 componentId와 계약 경로를 경고한 뒤 해당
  trace만 생략한다. 조달 결정 계약의 엄격 검증은 이 관측 데이터 축퇴와 무관하게 그대로 유지한다.
  검색 단계(`stage`)는 `primary`·`identity_fallback`·`stock_alternative`에 더해, BOM의 칸끼리 값이 어긋난
  부품을 값마다 따로 찾은 `input_conflict_branch`(화면 「어긋난 값별 검색」)가 있다(2026-12-24부터 받는다 — 그 전
  실행은 이 부품의 trace가 생략돼 있다). 엔진이 값을 늘리면 계약 `BomQuoteSearchTraceStage`와 화면 말도 늘린다.
- **부품 유형별 자체 카탈로그 우선 조회 provenance(2026-07-26)**: R/C는 SamplePCB 스펙
  카탈로그를, connector는 exact MPN 자체 커넥터 카탈로그를 외부 공급사 검색 전에 조회한다.
  공급사명이 아니라 sp-engine의 부품 유형 판정을 기준으로 하며, 로컬 후보가 엔진의
  `automatic_selected`를 통과한 행만 외부 검색에서 제외한다. 이 단계는 외부 공급사 trace로
  위장하지 않고 검색 실행의 `preflight` JSON에 카탈로그 유형·정규 검색어·로컬 후보 수·엔진
  판정 수·선정 결과·소요시간을 별도 저장한다.
  후보 비교의 `검색 과정`에서는 항상 첫 단계로 표시하고 `API 0회`를 명시하며, 이후 실제
  DigiKey·Mouser·UniKeyIC 시도는 기존 순서대로 이어서 보여준다. 구형 실행에는 이 기록이 없어
  `localCatalogTrace=null`로 읽기 호환하고 SamplePCB 전용 v1 기록은 현재 v2 계약으로 투영한다.
- **생명주기 상태 기계(2026-07-19 정석화)**: `sp_bom_quote.enrichStatus`
  (`idle|searching|done|failed`) + `enrichedAt` — **서버 영속 단일 진실**. 전이:
  build 가 보강 필요를 동기 선판정해 **items 와 `searching` 을 함께 커밋**("items 는 있는데
  idle" 창 제거 — 그 창에서 조회되면 전 라인이 빨간 미매칭으로 렌더됐다, 실측 ~1.2s) 후
  검색 개시를 확정(실패 시 failed·불필요 시 idle 로 되돌림) → 반영(`refreshQuoteFromSupplierResult`)이 매칭 라인과
  `done`+`enrichedAt` 을 **한 저장으로 커밋**(상태·데이터 원자성 — "검색 완료 후 빨간
  미매칭 깜빡임"이 불가능해짐) → 시작 실패·잡 소실은 `failed`(최종 판정 표시).
- **검색 입력과 실행 분리**: build는 원본 파싱 잡을 다시 읽지 않고 `activeAnalysisRunId`의
  선택 시트 JSON으로 `/supplier-jobs`를 생성한다. 검색 실행은 `sp_bom_supplier_search_run`에
  기록되므로 분석 정본과 실행 상태를 혼합하지 않는다.
- **저항·커패시터 행 검색조건 보완(2026-07-24)**: 후보 상세에서 원본 추출값을 수정하지 않고
  `sp_bom_quote_item.search_requirements`에 사용자 조건과 수정자·시각을 별도 저장한다. 저항은
  저항값+패키지, 커패시터는 정전용량+패키지+종류가 검색 최소조건이며, 공차·전압·전력·유전체를
  모르면 비워 둔 채 후보 검색을 진행할 수 있다. 다만 저항 공차, 커패시터 공차·전압, MLCC 유전체처럼
  자동선정에 필요한 조건이 비어 있으면 기본적으로 후보를 수동검토로 유지한다. 사용자는 견적 단위
  확인 창에서 저항 공차와 MLCC 공차·최소 정격전압을 한 번 승인할 수 있고, 유전체는 1nF 이하 C0G·
  초과 X7R 보수 정책으로 적용한다. 승인 기본값은 누락 필드에만 적용하고 BOM·행별 명시값을 덮지
  않으며, 전해·탄탈·필름 커패시터에는 적용하지 않는다. 엔진은 이 값도 hard requirement로
  품번 대체·파라메트릭 후보의 실제 사양과 검증해, 미기재·불일치 후보는 계속 검토/차단한다.
  승인값은 공급사 실행 옵션에 저장되어
  이후 행 재검색에도 상속된다. 정격전력은 사용자가 지정한 저항에서만 필수 비교하고, TCR은 이 계약
  범위에서 제외한다. 행별 변경 시 해당 component만 별도 공급사 실행으로 재검색하고 그 행의 기존
  명시 선택도 새 조건으로 다시 판정하며, 다른 행의 후보·선택·검색 trace는 보존한다.
- **입력 충돌·조달 가능 상태 보존(2026-07-22)**: sp-engine 추출 계약 1.2·검색 계약 1.2는 값·패키지·
  풋프린트·설명의 충돌 대안을 원본 셀 계보와 함께 보존하고, 제한된 분기별로 검색하되 서로 다른 분기의
  검증 근거를 합쳐 자동 선정을 만들지 않는다. DNP·PCB feature·고객지급품은 분석 행을 삭제하지 않고
  `procurement_disposition=excluded`로 남기며, sp-node는 이를 `included=false`로 투영해 검색·합계에서
  제외한다. `PCB/FPCB`와 층수·두께가 함께 명시된 강한 기판 제작 행은 `RING_REV01` 같은 보드 리비전
  식별값이 품번 열에 있어도 전자부품 identity로 승격하지 않고 `pcb_feature`로 제외한다. 참조번호 개수와
  선언 수량이 다르거나 수량이 없으면 기술 후보 검색은 가능하지만
  `quantity_confirmation_required`로 자동 구매 추천을 막는다. 이 상태와 사유는 저장 후보 및 무호출
  조달 재평가에도 그대로 전달하며, 응용 계층은 이를 기본 `eligible`로 되돌리거나 자체 추론하지 않는다.
- **정확 MPN 우선 자동 선정(2026-07-22)**: `supplier-candidate-decision-v3`는 정규화 제조사 품번이
  정확히 일치하면 필수조건 불일치와 항목별 기대값·실제값을 그대로 보존한 채 `automatic` 후보로
  선정한다. 견적 금액에 즉시 반영하고 별도의 검토 확인을 요구하지 않으며, 불일치 정보는 후보 비교의
  필수조건 배지·툴팁과 충돌 상세에 계속 표시한다. 워크벤치 행에서는 일반 `Matched`와 같은 중립 배경을
  사용하고 별도 정보 확인 배지를 표시하지 않는다. 포장 접미사 등 변형 품번과 파라메트릭 후보의 실제
  조건 불일치는 계속 차단한다. 제조사가 비어 있는 원본 품번이 여러 구조화 제조사에서 동시에 발견되어도
  제조사별 identity는 분리하되 공급사 간 제조사 표기 차이를 충돌이나 수동검토 사유로 만들지 않는다.
  sp-node는 현재 v3와 저장된 v1·v2 결정을 모두 수신하고 이 정책을 재추론하지 않는다.
- **완료 반영과 카탈로그 분리(2026-07-21, 무인 복구 2026-07-23)**: 폴러는 엔진 결과를 한 번 읽어 견적 후보·선정
  구매 조건·가격 스냅샷과 `done`을 먼저 커밋한다. 사용자가 기다리지 않아도 되는 전역 카탈로그 DB/ES
  동기화는 그 뒤 백그라운드에서 수행한다. 공급사 원문은 gzip 영속 작업으로 먼저 보존하며 30초
  복구 워커가 연결 종료·DB 경합·ES 장애·프로세스 재시작 후에도 자동으로 이어간다. 원문이 없는
  기존 견적의 명시적 재시도는 영속 분석에서 공급사 검색을 다시 시작한다. 새 부품의 `partId`는 잠시 null일 수 있지만 후보 비교·
  선정·가격은 엔진 스냅샷만으로 완전하며, 인제스트 완료 뒤 **자동 선정 행의 partId만 조건부
  backfill**한다. 이때 후보·구매 조건·가격·사용자 선택은 변경하지 않으며, 제조사가 확인된 행은
  exact(mpn+제조사)만·제조사 미상 행만 mpn 단독으로 연결해 다른 제조사 부품과 교차 연결하지 않는다.
- **완료 반영 경로 3중**: ① 결과 폴러의 견적 우선 반영 ② 결과 조회 카탈로그 백업 훅 ③ **게으른 치유** —
  `searching` 견적의 상세 GET 이 활성 검색 실행과 엔진 상태를 확인해
  completed 면 엔진 판정 반영을 즉발하고 카탈로그는 영속 백그라운드 작업으로 넘긴다(고객의 3초 폴링이 곧
  치유 트리거 — 갭 단축 겸용). `done` 상세 조회도 누락 partId를 다시 조건부 보강하며,
  잡 소실이면 기존 실행을 failed로 닫고 **영속 분석에서 새 검색 실행을 생성**한다. 결과를
  견적에 적용할 수 없는 경우도 실행과 견적을 failed로 닫아 `searching` 고착을 막는다.
  반영 자체는 `componentId`로 원본 행과 엔진 결과를 조인한다. 수동/pinned 행은 보존하고,
  나머지는 엔진의 안전 후보 판정과 선택 구매 조건을 한 저장으로 교체한다.
- **엔진 조달 판단 투영(`engine-procurement-projection-v13`, 2026-07-28)**:
  sp-node는 실제 필요수량과 환율 스냅샷을 검색 입력에 전달한다. sp-engine은 기술 사전 선정 후보군을
  바꾸지 않은 채 안정 `offer_key`, MOQ·주문배수 반영 주문수량, 가격구간, 환산단가, 재고 부족·과다주문,
  구매 적합 순위와 `automatic|manual_review|none` 추천을 계산한다. 기술 1순위에 적용 가능한 구매 조건이 없으면
  차단되지 않은 다음 기술 후보군을 `application_candidate_*`로 지정하고 `technical_fallback_used=true`를
  명시한다. 저항·커패시터 파라메트릭 후보와 제조사 미기재 정확 MPN 검토 후보는 선택 자격·매칭 관계·
  필수조건 판정·충돌·누락·수명주기 상태가 모두 같은 안전 밴드에서 실효 총액 최저 그룹을 적용하고
  `price_optimization_used=true`를 명시한다. 정확한 제조사+MPN과 안전 밴드가 다른 후보는 가격으로
  교체하지 않으며, 가격 최적과 구매 불가 기술 fallback 사유는 동시에 참일 수 없다.
  필요수량 대비 절대 초과량(기본 100개)과 초과비율(기본 50%)이 **모두** 한도를 넘는 구매 조건은 구매 가능·
  사용자 수동 선택 상태는 유지하되 추천 대상에서는 제외한다. 이 때문에 기술 사전 선정 그룹이
  1→5,000 같은 과다수량 구매 조건만 가지면 다음 구매 가능 기술 그룹을 평가하고, 대안이 없으면 미선정으로
  남긴다. sp-vue는 선택된 레거시/수동 구매 조건도 같은 기준으로 `필요/주문/초과/배율` 경고를 표시한다.
  기술 순위·`preselect`는 감사 근거로 그대로 남고 실제 선정·금액만 적용 후보를 따른다.
  sp-node는 1.4 계약의 기술/적용 후보군·구매 조건 키·
  수량·금액 불변식을 검증해 그대로 투영하며 자체 가격·재고 정렬로 덮어쓰지 않는다. 수량·환율이 바뀌면
  저장된 원본 엔진 후보를 재평가해 공급사 API·캐시·쿼터 호출 없이 재판정하고 같은 트랜잭션에 후보·라인·
  합계를 갱신한다(자동저장 PATCH가 쓰는 배치 재평가 메커니즘은 아래 항목 참조). 엔진 응답 자체의
  계약 누락·중복 키·수량 불일치는 fail-closed다.
  - **샘플/양산 조달 모드**: 견적은 `procurementMode=sample|mass`를 저장한다. `sample`은 기존처럼
    안전하게 적용 가능한 구매 조건 중 실효 총액을 우선하고, `mass`는 같은 기술 판단·재고·과다주문 게이트를
    유지한 채 명확한 제조사 Reel(`Tape & Reel` 포함)→재포장 서비스(`Digi-Reel`/`MouseReel`)→
    기타 포장 순으로 구매 적합도를 정한다. `Reel, Cut Tape, MouseReel`처럼 한 레코드에 여러 선택지가
    섞인 값은 Reel로 단정하지 않는다. 안전한 Reel이 없으면 기존 적용 가능한 구매 조건으로 축퇴하고
    `mass-production-reel-unavailable` 근거를 남긴다. 모드 전환은 공급사 API를 다시 호출하지 않고
    저장 후보를 `supplier-selection-application-v4`로 배치 재평가한다. 고객이 직접 고정한 후보·구매 조건은
    바꾸지 않으며 기술 사전 선정의 의미(MPN·제조사·기술 근거)도 불변이다. 구버전 후보 키는 현재
    정규화 규칙으로 바뀔 수 있으므로 검증기는 원시 키 변경과 기술 의미 변경을 구분한다.
  - **구매 불가·문의 대표 사유(2026-07-22, 카탈로그 선정 2026-07-26)**: sp-engine은 구매
    구매 조건을 선정하지 못한 컴포넌트에
    `supplier-procurement-unavailability-v1`과 `primary_unavailability_reason`을 함께 반환한다. 관련
    후보에 속한 구매 조건의 재고가 전부 0이면 `out_of_stock`, 모두 필요수량 미만이면 `insufficient_stock`으로
    가격·기술 불가보다 우선 판정한다. 재고 미확인은 `stock_unverified`로 분리하고, 가격·실재고가 없는
    제조사 카탈로그 취급 후보는 `catalog_inquiry`로 분리한다. 정확 MPN·제조사와 자동선정
    안전등급을 통과하면 `catalog_selected`로 부품 identity만 선정하되 구매 조건·가격·재고는
    만들지 않는다. sp-node는 후보 키와 문의 상태 불변식만 검증해 partId와
    `matchEvidence.procurementUnavailabilityReason`을 저장하고
    재고·필수조건을 다시 조합해 사유를 추론하지 않는다. sp-vue는 `재고 없음/부족/확인 필요`와
    카탈로그 문의 상태의 `선정됨 · 재고/가격 문의` / `문의 견적`을
    `검토 필요`보다 먼저 표시하고 해당 행을 선정으로 집계한다. 이 중 확인된
    `out_of_stock`·`insufficient_stock`만 독립 NOSTOCK 집계에도 포함한다.
    항목별 필수조건 불일치와 기대값·실제값은 후보 비교 근거에 계속 표시한다. 이 필드가 없는 기존
    저장 결과는 종전 상태 표시를 유지하며, 버전과 값 중 하나만 온 결과는 fail-closed 처리한다.
  - **구매 불가 대체품 2차 검색(재고 2026-08-04, 혼합 조달 2026-08-19)**: 정확/변형 품번 후보가
    존재하지만 추천 가능한 구매조건이 하나도 없을 때만 실행한다. 대표 사유가
    `out_of_stock|insufficient_stock`이면 DigiKey Substitutions를 먼저 추가 호출하고, 그래도 구매 가능한
    검토 후보가 없으면 검증된 BOM 스펙으로 DigiKey·Mouser·UniKeyIC 파라메트릭 검색을 실행해
    `engine_stock_fallback`으로 표시한다. 대표 사유가 `price_unavailable|other|no_offer`이면 공급사
    대체품 API를 거치지 않고 같은 스펙 검색을 실행해 `engine_procurement_fallback`으로 분리한다. 이
    경로는 재고 있는 조건의 가격 없음, 가격 있는 조건의 재고 부족, 환율 누락, 과다 MOQ/주문배수가
    섞여 최종 구매조건을 고르지 못한 경우를 포함한다. `stock_unverified`·`catalog_inquiry`·입력 불완전·
    기술 차단·허용 공급사 없음은 계속 제외한다. 원품번 후보는 보존하고 대체 후보는 엄격 스펙 검증과
    관리자 확인을 요구하며 자동 교체하지 않는다. 호출은 기존 잡/공급사 예산, single-flight, raw cache를
    그대로 적용한다. 검증 스펙이 부족해 파라메트릭 검색을 만들 수 없는 경우에는 명시적 구분자 앞의
    제한된 영숫자 MPN 계열로 검색하며, 같은 계열·같은 제조사의 다른 품번만 `engine_mpn_fallback`
    관리자 검토 후보로 남긴다. 이 단계는 trace의 `stock_alternative`로 구분한다. 구매 가능한 후보는
    가견적 계산을 위한
    `provisional_selected`가 될 수 있지만 반드시 `confirmation_required=true`로 저장하며, 관리자
    확인 전에는 확정 선택으로 취급하지 않는다. 화면의 `Review` 경계는 명시적 수동 확정 행을 제외하고,
    이 두 필드 중 하나가 검토 상태이면서 `selectedReplacementSources`가 비어 있지 않거나
    `selectedReplacementForMpn`이 있는 **실제 대체품 선정**으로 한정한다. 원본에 MPN이 없어 일반 스펙 검색으로
    선정한 `spec_compatible`은 후보 패널의 검토 권장은 유지하되 기존처럼 `Matched`로 집계한다. 대체품은
    `matchStatus`와 재고 상태보다 `Review`를 우선한다. 따라서 AI 분석 카드·행 상태·필터와
    BOM 비교의 `attention`이 같은 기준을 사용하며, 임시 후보 금액은 유지하되 `Matched` 수에는
    포함하지 않는다. 고객·관리자 견적 목록은 대용량 근거 JSON을 전수 로드하지 않고 기존
    `matchedCount`를 선정된 부품 수로 유지하므로, 표시 명칭을 `매칭`이 아닌 `선정`으로 구분한다.
- **저장 후보 재평가 배치화 + 행 단위 축퇴(2026-07-21)**: 자동저장 PATCH(`repriceCandidateSelections`)가
  수량·환율 드리프트로 재평가가 필요한 행을 모아 `POST /supplier-search/procurement/reevaluate-batch`
  (`supplier-procurement-reevaluation-batch-v1`)를 **50컴포넌트 청크**로 순차 호출한다(청크당 타임아웃
  15초, 배치 상한 200 — sp-engine이 초과 시 422). 응답은 컴포넌트별 `ok|error`로 격리되어 한 컴포넌트의
  실패가 배치 전체를 막지 않는다. **서킷브레이커**: 청크 "요청 자체"가 실패(네트워크 예외·타임아웃·
  비200·파싱 실패)하면 엔진이 죽었거나 행업 상태일 가능성이 커 잔여 청크는 호출하지 않고 즉시 전부
  축퇴시킨다(2,000행 상한에서 청크마다 타임아웃을 소진하는 최악 지연을 방지). 컴포넌트별 `error`는
  엔진이 응답한 상태이므로 서킷브레이커를 열지 않고 그 컴포넌트만 격리한 채 다음 청크를 계속 시도한다.
  청크 실패·컴포넌트별 오류·componentId 누락으로 재평가할 수 없는 행은 예외를 던지지 않고 **행 단위
  stale 축퇴**로 빠진다 — `selectedCandidateKey`/`selectedOffer`/`matchStatus`/`selectionSource`는
  그대로 두고(자동 선정·가격이 조용히 소거되던 구결함 재현을 차단), `orderQty`만 새 필요수량으로 로컬
  재도장하며 `matchEvidence.decisionReasonCodes`에 `engine-procurement-unavailable`을 추가한다.
  다음 저장에서 엔진이 살아 있으면 자동으로 재시도된다. 이 덕분에 PATCH는 **엔진이 완전히 죽어 있어도
  항상 200**을 반환한다(이전엔 409로 자동저장 전체를 막았다). `items`/`setQty`/`spareQty`를 하나도
  건드리지 않는 제목·메모 전용 PATCH는 재평가 자체를 건너뛴다(엔진 호출 0회). 후보 스냅샷도 실제로
  재평가에 성공한 행만 `quoteItemId` 단위로 부분 교체한다(`candidateSnapshotScope:'partial'`) —
  공급사 검색 완료 반영(`refreshQuoteFromSupplierResult`)은 전 행이 실제로 갱신되므로 기존처럼
  quoteId 전체 교체를 유지한다.
- **판단 단일 설명 원본(2026-07-21)**: 후보의 관계·선택 자격·기술/검토 순위·사전 선정과
  구매 조건의 가격/구매적합 순위·자동/검토 추천은 모두 sp-engine이 결정한다. sp-node는 정책 버전,
  identity/evidence/offer key, 필요수량·금액 불변식을 검증하고 DB·ES에 저장할 뿐 후보를 재정렬하거나
  가격·재고·수명주기로 다른 후보를 고르지 않는다. sp-vue도 엔진 순서를 기본으로 고정하며
  엔진이 기술 1순위와 별도의 실제 적용 후보, `automatic_selected|provisional_selected|not_selected`
  적용 상태와 사용자 확인 필요 여부를
  명시한다. `provisional_selected`도 엔진이 지정한 후보·구매 조건을 `selectedCandidateKey`와 예상금액에
  반영하지만 `selectionSource=auto`인 동안은 결과 집계부터 `Review`와 `선정됨 · 검토 대기`로 표시한다. 사용자가 확인하면
  기존 명시 선택 API가 같은 후보·구매 조건을 `selectionSource=customer`로 기록하며, sp-node가
  `manual_review` 조합을 보고 임시 선정을 자체 추론하지 않는다.
  - **후보 shortlist(2026-07-24)**: 스펙 검색은 DigiKey·Mouser에 10건을 요청하고, 크기를 지정할 수
    없는 UniKeyIC 응답은 전체 기술 판정 후 상위 10개 그룹만 조달 판단에 사용한다. 정확 MPN 경로의
    기존 20건 상한은 유지한다. sp-engine은 조달 판단 후
    공급사별 기술 상위 3개와 실효 총액 상위 2개 identity/evidence 그룹의 합집합을 전달한다.
    기술 사전 선정·실제 적용 그룹과 한 공급사가 선택한 동일 그룹의 타 공급사 구매 조건을 함께 남겨
    교차 가격 비교를 보존하고, 원본 결과 수는 trace에 유지한다. sp-node의
    행당 10개 영속 상한은 구형·비정상 과대 결과에 대한 저장 안전장치이며 별도 기술 판단은 아니다.
  - **구매 조건 키 v2(2026-07-21)**: 검색 스키마 1.6부터 신규 공급사 구매 조건은
    `supplier-offer-key-v2`(`ok2:`)를 사용한다. SKU의 점·하이픈을 제거하던 v1은
    `P1.00K`/`P10.0K`/`P100K`처럼 서로 다른 DigiKey SKU를 같은 키로 축약할 수 있었으므로,
    v2는 NFKC·양끝 공백만 정규화하고 대소문자와 식별 구두점을 보존한다. 기존 충돌 없는 v1
    후보는 무호출 재평가 시 v1 계산을 유지하며, v1 내부에 실제 중복 키가 있는 행만 격리한다.
  - **구버전 결과 처리**: 1.3 조달 결정이 없거나 v1/v2 적용 계약인 저장 후보는
  sp-node의 옛 구매 규칙으로 복원하지 않는다. 원본 엔진 후보가 있으면 위 배치 재평가로 현재 v4
  적용 후보 정책을 적용하고, 재평가할 수 없으면(청크 실패·컴포넌트별 오류·componentId 누락)
  선택은 그대로 둔 채 stale 축퇴한다. 결정 계약이 없거나
  모순된 후보를 자체 규칙으로 복원하지 않는 fail-closed 원칙은 동일하다.
- **검토 표현**: 엔진의 `automatic_selected`는 바로 선정 완료, `provisional_selected`는 후보·구매 조건·
  예상금액까지 적용된 검토 대기 선정, `not_selected`는 미선정이다. 임시 선정을 사용자가 확인하면
  선택 이벤트를 남기고 검토 완료로 전환한다. `candidate_only`는 일반 검토 후보, `exclude`는 선택
  불가로 표시한다. 기술 1순위와 구매 적용 후보가 다르면 후보 패널과 결과 행에
  `기술 1순위 구매 불가 · 구매 가능 차순위`를 함께 표시한다. 후보 패널의 검증률은 confidence를 그대로 `100%`로 표시하지
  않고 실제 확인 필수조건 수로 계산한다. sp-engine은 같은 분모의 항목별 요구값·후보값·판정을
  `requirement_assessments`로 함께 반환하며, sp-node와 sp-vue는 이를 추정 없이 저장·표시한다.
- **접미사 변형 매칭**: 포장 접미사형(…DBVR/…DBVT)의 기술적 동일성은 sp-engine의
  `verified_variant`/결정 계약만 인정한다. sp-node의 프리픽스 카탈로그 자동 매칭 경로는 제거했다.
- **"확인 중" UI**: `enrichStatus==='searching'` 이면 미매칭 라인은 빨간 "미매칭" 대신 파란
  "확인 중"(펄스, 중립 행) — 빨간 미매칭은 `done/failed` 후의 **최종 판정**에만. 진행 배너
  (검색 중엔 엔진 progress %, 엔진 완료 후엔 "결과를 반영하고 있습니다" 100%)·우측 통계
  "확인 중" 카드·합계 노트·견적요청 비활성("가격 확인 중…"). searching 동안 견적 3초 폴링,
  searching→done 전환 토스트. searching 동안 FE와 PATCH를 모두 잠가 검색 결과 적용과 사용자
  수정 명령의 경합을 막는다.
  done 뒤 카탈로그 재매칭은 엔진의 검토/충돌 판정을 덮어쓰므로 호출하지 않는다.
- 라인 구매 조건에 "기준 N일 전" 나이 배지(데이터 정직성 — 방금 조회처럼 보이지 않게).
- 라이브 검증: 카탈로그 미보유 STM32F030F4P6 업로드 → build 미매칭 → 고객 개입 0으로
  자동 검색→적재→실 Mouser 구매 조건(₩3,042) 매칭·합계 갱신 확인. 2026-07-19 초기화 상태
  (카탈로그 3건)에서 3부품 CSV 재검증 — 업로드 즉시 "확인 중" 모드, 완료 후 3/3 매칭
  (Mouser·Digikey 실구매 조건)·합계 갱신·버튼 활성.

## 비용 정책 (sp_config `bom_quote` — 관리자 설정 승격)

`/app/admin` 설정 → BOM 견적 탭: BOM 견적서 전용 담당자(빈 쌍이면 정보관리책임자 폴백)·
기본 운송료(30,000)·기본 관리비(25,000)·USD→KRW 적용 방식
(수출입은행 자동/관리자 수동)·자동 기준(매매기준율/TTS)·안전계수(기본 2%)·최대 경과일(7일)·
수동/장애 폴백값·검색 1회 최대 API 호출(300)·회원별 일일 검색 한도(20)·데이터 신선 임계(24h).
레거시·구 관리자 콘솔 모두 계산 로직 없이 상수/수동 입력이던 것을 설정으로 승격.
고객 화면 표기: **"예상 견적 — 확정 시 변동" + VAT 별도**. 확정가는 관리자 검토(confirmed*)가 정본.
담당자 전용 값은 비용·검색 설정과 분리된 `sp_config.bom_estimate_contact` JSON에 저장하므로
스키마 마이그레이션이 없고, 사업자정보의 개인정보 보호책임자 값도 변경하지 않는다.

자동 환율은 sp-node의 `KOREAEXIM_API_KEY`(공공데이터포털 발급, 서버 환경변수 전용)를 사용해
`oapi.koreaexim.go.kr`에서 서버 시작 시와 매일 12:10 KST에 갱신한다. 당일 고시 전·주말·공휴일은
최근 10일을 역탐색하며 마지막 정상 응답을 `sp_config.bom_quote_exchange_rate_usd`에 캐시한다.
역탐색은 전체 예산 15초(호출당 10초) 내에서만 수행해 API 행업이 관리자 [지금 갱신]을 붙잡지 못하게
하고, 수출입은행 result 코드(2=요청 형식·3=인증 실패·4=일일 한도)는 "고시 없음"으로 오진하지 않고
전용 메시지로 구분한다. 외부 호출 실패는 캐시를 삭제하지 않는다. 관리자는 같은 탭의 **지금 갱신**으로
상태를 확인할 수 있다.
draft는 재계산 시 최신 실효 환율을 적용하고, `sp_bom_quote.usdKrwRateUsed`와
`exchangeRateSnapshot`(출처·기준일·기준 환율·안전계수)을 함께 갱신한다. RFQ 요청 후에는 이 값을
그대로 동결하므로 이후 환율 갱신이 기존 견적 금액을 바꾸지 않는다.

## API

**회원 `/api/bom`** (`routes/bom.ts`·`bom-quotes.ts`, `authenticate`):
- `POST /quotes`(multipart) 업로드→견적+엔진 잡 · `GET /quotes`(내 목록) · `GET/PATCH /quotes/:id`.
  PATCH는 draft 한정이며 `{id,included,orderQty,catalogSelection?}` 수정 명령만 받는다. 기존 행은
  id로 제자리 갱신하고, 서버 소유 추출·판정·후보 필드는 클라이언트 왕복 대상이 아니다.
- `POST /quotes/:id/prepare`: 파싱 결과 전체를 분석 run/sheet/component에 먼저 박제한다. →
  `POST /quotes/:id/build {sheetIndexes}`: 영속 분석의 선택 시트로 라인+필요수량 생성(최대 2,000라인) ·
  `PUT /quotes/:id/sheets {sheetIndexes}`: 계산 완료된 draft의 기존 구성 시트를 제외·복원(최소 1개,
  원본 라인·후보·선택 이력 보존, 복원 시 현재 수량·가격으로 재계산) ·
  `GET /quotes/:id/items/:itemId/candidates`(영속 후보·현재 수량 가격·선택 이력·활성 검색 실행 trace) ·
  `POST /quotes/:id/items/:itemId/selection {candidateKey,offerKey}`(draft 전용, 가격은 서버 재계산) ·
  `GET /quotes/:id/comparison?page&pageSize&search&status&sheet`(원본 추출+후보의 페이지 조회) ·
  `GET /quotes/:id/supplier-search`(이 견적의 활성 검색 실행 상태) ·
  `/request`(재계산·동결) · `/cancel`(requested/reviewing — RFQ 마감·삭제 예정 시각 기록) ·
  `DELETE`(draft 만 — 취소 견적은 2026-10-05 부터 고객이 지울 수 없다)
- 잡 프록시: `GET /jobs/:id[/result]`, 공급사 검색 `POST /jobs/:id/supplier-search[/preflight]`
  — **소유 회원만**(타인·미기록 404 은닉), 일일 한도 초과 429 `SEARCH_DAILY_LIMIT`,
  max_calls 는 sp_config 와 sp-engine 안전 상한(기본 3,000회) 중 작은 값으로 클램프.
  자동 인제스트(폴러+백업 훅)는 관리자 플로우와 동일.
- 카탈로그: `GET /parts-search`(교체·추가 모달, admin-parts 쿼리 빌더 재사용) · `GET /parts/:id`

**관리자 `/api/admin/bom-quotes`** (`routes/admin-bom-quotes.ts`, `requireAdmin`):
목록(기본 draft 제외)·상세·`PATCH`(상태 전이 검증+확정가+메모)·`GET /:id/file`(원본 스트리밍)·
`GET /:id/items/:itemId/candidates`(고객과 같은 후보·선정 근거·이력, 읽기 전용) ·
`GET /:id/comparison`(고객과 같은 페이지형 원본 추출+후보 읽기 모델).

## 화면

- 고객: `/app/bom`(업로드), `/app/bom/history`(내 견적 전체 목록), `/app/bom/:id`(워크벤치 —
  좌 결과 테이블+우 주문 패널, 레거시 기본 구조). sp-vue 에 **일반(회원) 라우트 그룹 신설** — "sp-vue=관리자 전용"
  전제 공식 변경(router.ts 주석). `meta.requiresMember` 가드 = 그누보드 로그인 왕복.
- 업로드 분석 견적과 단일검색 견적은 `BomQuoteRequestModal` 하나로 **견적명 확인 → 요청 중 →
  접수 완료 선택**을 공유한다. 단일검색도 요청 성공 직후 상세로 강제 이동하지 않고 `부품 검색
  계속하기 / 견적관리에서 보기` 중 다음 행선지를 고른다. 요청한 quoteId는
  활성 검색 바구니가 무효화된 뒤에도 완료 모달이 보존하며, 서버 요청 실패는 같은 자리에서 재시도한다.
- 관리자 BOM: BOM > BOM 업로드 메뉴에 배치하며 업로드·상세 모두 BOM 업무 영역을 활성화한다.
  `/app/admin/bom`과 `/app/admin/bom/:id`는 2026-07-28 시점 고객 업로드·
  워크벤치를 페이지·표시 컴포넌트·에셋·라우트까지 별도로 복제한 독립 스냅샷이다. 기존
  `AdminLayout`의 왼쪽 관리자 패널은 유지하되 고객 `BomLayout`의 BOM·검색·최근 파일
  사이드바는 사용하지 않으므로, 일반 화면의 후속 UI 변경이 관리자 작업 화면에 전파되지
  않는다. API 계약·저장 훅은 같은 견적 원본을 다루기 위해 공통으로 유지하며, 업로드는 같은
  `POST /api/bom/quotes`로 관리자 계정 소유 draft를 만든 뒤 `/app/admin/bom/:id`로 이동한다.
  기존 관리자 원시 잡 UI는 제거했다. 고객 요청 검토는 BOM 모듈의
  `/app/admin/smartbom/quotes`와 `/app/admin/smartbom/cases/:id`에서 처리한다.
  통합의 별도 BOM 견적요청 메뉴·화면·라우트는 2026-09-16 제거했다.
- 워크북에 BOM으로 인식된 시트가 하나면 자동 선택하고, 둘 이상이면 계산 전 체크박스
  다중 선택 단계를 표시한다. `not_bom`·`error` 시트는 사유와 함께 비활성화한다. 선택값은
  `sp_bom_quote_sheet`, 전체 추출 정본은 분석 run/sheet/component에 영속한다.
  생명주기는 `buildStatus`(`parsing→selecting→building→ready`, 실패=`failed`)로 판정하며
  `items.length===0`을 분석 중 신호로 사용하지 않는다.
- 결과 화면은 선택 시트가 둘 이상이거나 수동 추가 행이 있으면 `전체 / 시트별 / 직접 추가` 탭을
  표시한다. 탭은 원본 라인의 표시 범위만 바꾸고 매칭·검토·재고 필터와 교차 적용한다. 우측 분석
  통계는 현재 탭 기준으로 계산하지만 예상 금액·미산정·검토 대기·견적요청 가능 여부는 항상 전체
  견적 기준을 유지해 탭 이동이 업무 상태나 합계를 바꾸지 않게 한다.
- 계산을 끝낸 draft에서는 상단의 `시트 N/M` 관리로 이미 구성한 시트를 견적에서 제외하거나
  다시 포함할 수 있다. `sp_bom_quote_sheet.selected`가 활성 시트의 단일 진실이며, 제외한 시트의
  라인·후보·선택 이력은 삭제하지 않는다. 상세·목록 집계·합계·후보 조회·BOM 비교·견적요청은
  활성 시트와 직접 추가 라인만 대상으로 하고, 복원한 시트는 기존 라인 ID를 유지한 채 현재 주문수량과
  가격 기준으로 재계산한다. 공급사 검색 중이거나 견적요청 후에는 구성을 바꾸지 못한다.
- 선택 시트에서 엔진이 컴포넌트로 판정한 행은 MPN 유무와 관계없이 모두 라인으로 보존한다.
  표시·저장 순서는 워크북 시트 순서→Excel 원본 행 번호이며, MPN이 없는 행은 `value_raw`를
  화면 대표값으로만 표시하고 빈 MPN으로 저장해 카탈로그 품번으로 오인하지 않는다. 고객 결과
  표의 별도 `Excel 위치` 열은 제거하고 체크박스 아래에 1-based 행 번호를 작게 표시해 너비를
  절약한다. 정확한 시트·행·근거 셀과 전체 추출 필드는 BOM 비교에서 확인한다.
- 공급사 검색에도 선택한 `sheet_indexes`를 전달한다. 따라서 선택되지 않은 시트는 외부 API
  호출·카탈로그 인제스트·견적 합계 모두에서 제외된다. 여러 선택 시트의 동일 품번은 감사 가능한
  원본 라인으로 각각 유지하고, 동일 검색 조건의 공급사 호출만 엔진 배치에서 재사용한다.
- 고객 결과는 `매칭 / 가격 확인 필요 / 검토 필요 / 미매칭`과 함께 적용 단가·선택 출처·선정
  이유·대체 후보 수를 표시한다. 기존 [변경]+[상세]+가격구간 확장을 **[후보 비교] 우측 패널**로
  통합했다. 패널은 현재 선택과 금액, 자동 추천 이유, 기술/가격 순위, 검증 수, 차액, 공급사별
  MOQ·재고·적용 단가·행 총액을 함께 보여주며 안전 후보와 특정 공급사 구매 조건을 명시 선택할 수 있다.
  엔진 대표 사유가 `out_of_stock|insufficient_stock|stock_unverified|catalog_inquiry`이면 후보 영역 상단에 필요수량과
  함께 `재고 없음/부족/확인 필요` 경고를 표시한다. 각 후보의 모든 구매 조건이 같은 재고 제약이면 최적
  구매 조건 요약도 구체적인 재고 문구로 바꾸며, 펼친 공급사 구매 조건은 재고 0을 `재고 없음`, 양수지만
  주문수량 미달을 `재고 부족 · 보유/주문`, 미확인을 `재고 확인 필요`, 선정된 제조사 카탈로그
  identity를 `선정됨 · 재고/가격 문의`와 `문의 견적`으로 구분하고 행 배경에도 반영한다.
  컴포넌트 대표 사유는 후보 API가 `matchEvidence.procurementUnavailabilityReason`을 그대로 투영해
  sp-vue가 다시 판정하지 않는다. 구매 조건별 배지는 엔진 `stock_short` 근거와 원본 재고 0/미확인 사실만
  구체적인 문구로 표현한다.
  적용 가능한 최적 구매 조건이 없는 후보는 후보 단위 선택 버튼도 비활성화하고 같은 사유를 버튼에 표시해,
  구매 조건별 `선택 불가` 판정과 후보 선택 동작이 어긋나지 않게 한다. 대표 사유가 혼합형 `other`이면
  포괄적인 "구매 조건 확인 필요" 대신 저장된 구매 조건 판정 코드를 가격/환율 없음·재고 없음/부족/미확인·
  주문수량 과다 건수로 집계해 보여주며, 모든 집계 숫자에는 `건` 단위를 붙인다. 현재 선정 구매 조건이
  정상이라면 후보 카드 대표값은 그 선정 단가·합계·MOQ를 우선 표시하고, 다른 포장 조건의 과다 주문은
  후보 전체 오류로 올리지 않고 펼친 해당 공급사 조건에서만 구체적인 필요/주문/초과 수량으로 표시한다.
  후보 필터는 기술상 직접 선택 가능한 `기술 후보`, 서버가 `purchasable`이고 필요수량 적용 결과도 있는
  `구매 가능`, 전체, `검토 후보`를 분리해 기술 후보 수를 실제 구매 가능 수로 오해하지 않게 한다.
  저항 검색조건은 저항값·패키지·허용오차·전력뿐 아니라 원본에 정격전압이 있으면 이를 이상(≥) 조건으로
  보존한다. 구형 저장 조건에 전압 필드가 없으면 원본 추출값을 다시 채워 스펙 재검색이 50V 같은 BOM
  요구조건을 조용히 버리지 않게 한다.
  후보 카드의 검증 수·비율은 단일 배지로 압축하고, 마우스오버·키보드 포커스·터치 시 지연 없이
  항목/BOM 요구값/후보값/판정을 보여주는 커스텀 툴팁을 연다(닫힘만 100ms 유예).
  패널 상단의 **원본 BOM**은 영속 ComponentRecord가 있으면 일부 고정 필드가 아니라 실제로 값이
  추출된 `field_states`·`raw_fields`·`attributes` 전체를 중복 없이 요약한다. 원문을 주값으로,
  공학 단위 정규화값을 보조로 표시하며 필드마다 근거 셀과 `근거 셀 확인/원문 해석/규칙 추론/
  검토 필요`를 붙인다. 기본 화면은 MPN·제조사·원본 값·패키지/풋프린트·설명·핵심 사양만
  컴팩트하게 보여주고, 전체 추출값·정규화값·근거 셀은 명시적 확장 토글로 제공한다. 근거가 확실한
  값은 외곽 색칠 대신 `✓ 확인` 표식과 굵은 값으로 강조하며 검토 신호는 접힌 상태에서도 숨기지 않는다. 구 견적과 수동
  행은 기존 시트·행·MPN/값·제조사·패키지·REFDES로 축퇴한다.
  이로써 `원본 → 현재 선정 → 다른 후보`의 판단 흐름을 보존한다. BOM 비교는 5행씩 서버 페이지네이션하고
  검색·판정·시트 필터를 서버에 적용한다. 후보가 없는 추출 행도 빠뜨리지 않으며, 엔진 payload의
  field_states/raw_fields/attributes를 동적으로 모두 표시한다. 원문 값을 우선하고 정규화 값은
  보조로 사용한다. `col/text/infer/미상` 근거를 구분하고, 근거 셀이 확실한 값은 시각적으로 강조한다.
  엔진 후보 밖의 카탈로그 직접 검색/구매 조건 선택은 같은 패널의 보조 경로로 유지한다.
- 관리자는 견적 라인의 [후보·근거]에서 고객과 동일한 후보 스냅샷·현재 선택·변경 이력을 확인해,
  고객 선택이 자동 추천과 달라진 이유를 추적한다. SmartBOM Case 상세의 검색·후보·구매 조건 비교는
  RFQ·주문·PO 여부와 관계없이 항상 열어 둔다. `requested|reviewing`, build `ready`, 공급사 검색
  비실행, 장바구니·주문·PO 없음이며 해당 품목이 어느 RFQ에도 포함되지 않은 일반 변경은 바로
  적용한다. 업무가 진행된 품목도 관리자가 영향 경고와 체크를 확인하면 강제 변경할 수 있다.
- 관리자 교체 API는 클라이언트의 가격·재고·합계를 받지 않는다. 후보 키 또는 영속 `partId`와
  공급사·SKU 정체성만 받고 부모 견적을 잠근 트랜잭션에서 상태·RFQ·주문·PO와 `updatedAt`을 다시
  검사한 뒤 서버 스냅샷으로 재계산한다. 일반 선택 이벤트는 `source=admin`/`admin-choice`, 강제
  변경은 `admin-force-choice`로 구분한다. 강제 변경 시 해당 품목의 기존 RFQ 회신 행은 삭제하고
  RFQ를 `requested`로 되돌리되 문서·요청 범위·매직링크는 유지해 새 부품으로 다시 회신받는다.
  고객 확인 대기·마감 견적(`answered|closed`)은 `reviewing`으로 되돌리고, 기존 주문·PO는
  발행 당시 스냅샷을 보존한다.
  모든 변경은 확정 운송료·관리비·총액을 해제하며 원본 BOM과 선택 이력을 유지한다. 기존 JSON/문자열
  필드를 사용하므로 DB 마이그레이션은 없다.
- 관리자는 SmartBOM Case 품목 툴바의 [부품 추가]에서 세트당 BOM 수량을 입력하고 카탈로그
  부품·공급사 구매 조건을 선택해 `sourceSheetIndex=null`인 수동 행을 추가할 수 있다. 클라이언트는
  `partId`, 공급사·SKU, BOM 수량만 보내며 서버가 현재 세트·예비 수량과 구매 조건 원장으로 필요수량,
  MOQ·주문배수, 환율, 행·견적 합계를 다시 계산한다. 수동 행은 업로드 원본과 구분해 표시하고 그
  행만 제거할 수 있으며, 원본 분석 행 제거 요청은 서버가 차단한다.
- 관리자 카탈로그 검색은 로컬 결과를 먼저 보여준 뒤 정확 MPN을 포함해 공급사 캐시/API 추가
  확인을 기본 1회 실행하고, 카탈로그 반영이 끝나기 전에는 선택을 잠근다. 명시 검색어가 바뀔 때만
  실행하며 세트당 수량 편집은 이미 확인한 구매 조건에 MOQ·주문배수를 다시 적용할 뿐 외부 호출을
  반복하지 않는다. 실패·일일 한도 초과 시 경고를 남기고 기존 카탈로그 선택은 계속 허용한다.
  결과는 현재 검색 세션 기준 `기존 카탈로그 / 공급사 최신 확인 / 공급사 신규 발견`으로 그룹화한다.
  이는 발견 경로이며 카드의 `구매 채널`(Mouser·DigiKey 등)과 별도 개념이다.
- 일반 추가·제거는 교체와 같은 최신 버전·build/enrich·업무 상태 게이트를 사용한다. 관리자가
  강제 추가하면 `requestedItemIds=null`인 전체 범위 RFQ만 새 행을 자동 포함해 `requested`로
  되돌리고 문서 합계·납기·메모를 해제한다. 기존 행별 회신은 보존한다. 명시 ID 배열인 부분 RFQ는
  범위를 몰래 넓히지 않으며 관리자가 필요 시 별도 발송한다. 강제 제거는 영향 RFQ에서 해당 회신과
  명시 범위 ID를 제거하고, 남은 범위가 있으면 재요청·없으면 마감한다. 기존 주문·PO는 생성 당시
  스냅샷을 보존한다. `admin-add` 선택 이유와 기존 nullable 행 필드를 재사용하므로 DB 마이그레이션은 없다.
- 관리자: BOM > 견적관리(`/app/admin/smartbom/quotes`) → Case 상세(`/app/admin/smartbom/cases/:id`) + 설정 탭.

## 검증 기록 (2026-07-20)

- **분석 정본·안정 ID 전환**: 실제 엔진 adapter 출력과 공유하는 골든 JSON을 Python에서 생성·
  exact 비교하고 Node에서 strict 파싱한다. 운영 수신은 passthrough로 미래 필드를 보존한다.
  Python 엔진/앱 선택 테스트 13건, Node 관련 테스트 22건과 api/api-contract/sp-vue typecheck 통과.
  기존 DB 273개 견적 행·798개 후보를 `quoteItemId`로 전부 백필했으며 orphan 0, 후보 유실 0을
  마이그레이션 전후 SQL로 확인했다. DB 저장→미래 필드 복원→cascade 정리와 실행 중 엔진의
  `/supplier-jobs` 등록→1개 component cache-only preflight(예상 외부 호출 0)도 통과했다.
- **페이지형 BOM 비교 실화면**: 기존 20행 견적에서 첫 페이지 5행, 2/4 페이지 이동 시 원본 행
  14~18로 교체, `검색 결과 없음` 필터 6건·1/2페이지·표시 5건을 Chrome에서 확인했다.
- **후보 패널 전체 원본 실화면**: 영속 분석 견적 #85의 10행에서 추출값 11개·근거 확인 9개·
  규칙 추론 1개를 표시하고, 원문 정전용량·허용오차·전압과 정규화 공학 단위 및
  F10/G10/C10/E10/I10 근거 셀이 확장 상태에서 함께 노출되는 것을 확인했다. 기본 접힘 상태에서는
  원본 영역을 약 170px로 줄여 현재 선택과 후보 목록이 같은 1080p 화면 안에 들어오는 것도 확인했다.
- API 전체 283/283 통과(통합 환경 플래그 29건 제외) · 신규 BOM 정책 11/11 ·
  api-contract/API/sp-vue typecheck · API lint · 변경 sp-vue 파일 lint · API/sp-vue production build 통과.
- **후보 패널 실데이터 E2E**: `(박용한정렬)EnvMainV5_BOM241209.xlsx` 첫 시트 108행 견적(#63)의
  기존 엔진 결과를 재적용해 제조사+MPN 후보 440건을 DB에 영속했다. 기술 1위와 가격 1위가 다른
  행에서 차순위 부품 선택→현재 선택/차액/이유 갱신→특정 DigiKey 구매 조건 고정→동일 부품 최저
  실효가 Mouser 구매 조건 복원→선택 이력 누적을 Chrome 실화면으로 확인했다. 콘솔 경고·오류 0건.
  동일 `EEE-1HA221P`의 `Panasonic`/`Panasonic Industry` 표기를 별칭으로 통합해 후보 2개→1개,
  공급사 구매 조건 4개가 한 카드에 표시되는 것도 확인했다.
- **대형 후보 저장 내성**: 후보/스펙 JSON 443건의 단일 `createMany`가 MariaDB 패킷 한도로
  연결을 끊는 것을 실측하고 20건 단위 트랜잭션 배치로 교정했다. 같은 데이터 440건 저장 345ms,
  엔진 재반영 뒤 고객 명시 선택 후보 키·구매 조건 키가 새 그룹 키로 재연결되는 것까지 확인했다.
- **관리자/고객 판정 일치 실증**: `(박용한정렬)EnvMainV5_BOM241209.xlsx` 첫 시트 108행을
  `componentId`로 대조. `spec_compatible 33 + verified_exact 26 = 자동 선정 59`(구매 조건 57,
  가격 없는 정확 일치 2), `ambiguous 15 + input_conflict 6 + insufficient_input 18 = 검토 39`,
  `not_found 10 = 미매칭`으로 엔진 판정과 정확히 일치. 기존 일반 결과(auto 36/none 72)에서
  상단 스펙 기반 33행이 안전 후보를 확보했다. 판정 분포는 v2에서도 같고, 실제 선정은 위의
  v3 정책에 따라 정확 제조사+MPN은 기술 1순위를 유지하고, 저항·커패시터 동급 안전 밴드에서는
  실효 총액 최저 후보를 적용한다.
- **선택 시트 엔진 실증**: 동일 2시트/216행 파일을 `sheet_indexes:[0]`으로 실행해 preflight와
  supplier result 모두 108행, 판정 분포도 위 첫 시트 수치와 일치(선택 전 전체 검색 결함 교정).
- **라이브 e2e(이전 카탈로그 경로 역사 기록)**: CSV 업로드→파싱→build(카탈로그 자동 매칭,
  실 KRW 단가)→공급사 검색(preflight 클램프 500→60 확인·202→완료·자동 인제스트)→전체 재매칭(세트 10 → 주문수량
  40/100 박제·가격구간 하락 25→9.4KRW 반영)→견적요청(동결·이후 PATCH 409)→관리자
  목록·회신(answered·확정 45,000·잘못된 전이 409)→고객 회신 확인→원본 다운로드 전부 통과.
  인증 경계: 비로그인 401·회원의 admin 403·타인 잡 404. 현재 v6은 build의 카탈로그
  자동매칭·재매칭을 제거했으므로 해당 구간은 현행 동작 증명이 아닌 회귀 역사로만 유지한다.
- **렌더 최적화 실측(2026-07-20, 견적 #66 108행 Chrome)**: 수량 편집 1회의 Vue 패치 비용
  12~16ms(전 행 재렌더) → 행 컴포넌트 격리 후 0.6~3ms. 편집→1s 디바운스 저장→응답 반영
  전 과정에서 DOM 변형이 편집한 행 1개에 국한됨을 MutationObserver 로 확인. 자동저장 PATCH
  후 상세 GET 리페치가 사라진 것을 네트워크로 확인. 세트 수량 변경(전 행 재박제)은 9~11ms.
  수량·제외/복원·후보 드로어·BOM 비교 모달·관리자 목록/상세/읽기 전용 드로어 실화면 확인,
  콘솔 오류 0건.

## 알려진 한계(1차 허용, 문서화)

> 2026-07-19 코드 리뷰에서 확인한 후속 보완 항목과 재현 근거는
> [`bom-quote-code-review-2026-07-19.md`](./bom-quote-code-review-2026-07-19.md)에 기록한다.

- 최초 파일 파싱 잡·잡 소유·일일 검색 카운터는 인메모리(단일 인스턴스) — `prepare` 전에
  재시작한 파싱 중 견적은 "재업로드 안내"가 필요하다. `prepare`가 끝난 분석과 이후 공급사 검색은
  DB 정본에서 복구 가능하다.
- 이 구조 도입 전에 만들어진 견적은 분석 component 정본이 없어 BOM 비교가 기존 `sourceRow`로
  축퇴한다. 원본 파일 재분석과 전 행 componentId 대조가 모두 성공한 견적만 선택적으로 백필해야
  하며, 기존 견적을 자동 재해석하는 데이터 변경은 이번 전환에 포함하지 않는다.
- 카탈로그 직접 검색의 selectedOffer 스냅샷은 클라 제출값(조작 가능하나 RFQ 모델이라 이득 없음 —
  관리자 확정가가 정본). 엔진 후보 선택은 후보/구매 조건 키만 받아 DB 스냅샷으로 서버 재계산한다.
  결제 연계 시 카탈로그 선택도 동일한 서버 선택 API로 통합해야 한다.
- 견적요청 접수 관리자 알림(메일)은 미구현 — `spcb/api/order-notify.php` 확장으로 후속.

## 축퇴 행의 필요수량 — 수량 부족 주문 교정 (2026-08-16)

엔진 재평가가 실패한 행은 `degradeStaleRow`로 **stale 유지 축퇴**한다(선정·가격을 소거하지
않는 fail-safe). 그런데 구 코드는 `selectedOffer`가 있을 때만 `orderQty`를 다시 도장해서,
**구매 조건을 모르는 축퇴 행은 세트·예비 수량을 올려도 옛 수량이 그대로 남았다.**

- **증상**: 고객이 세트 3·예비 1로 올려도 그 행만 `orderQty=1` — 견적서·발주·입고까지
  수량 부족인 채로 흘러간다. 나머지 행은 정상이라 화면에서 눈에 띄지 않는다.
- **원인**: 축퇴는 "구매 조건(MOQ·배수)을 모른다"는 뜻이지 "필요수량을 모른다"가 아니다.
  필요수량은 `neededQty(bomQty, setQty, spareQty)`로 **엔진 없이 확정**된다.
- **교정**: 축퇴 시 `selectedOffer`가 없으면 `needed` 그대로, 있으면 기존대로 MOQ·배수를
  얹는다. 다른 미선정 경로(`orderQty = needed`)와 같은 규칙이 된다.
- **실측 경로**: 자체 카탈로그(`samplepcb`) 파생 오퍼만 가진 행이 이 조건에 걸렸다 —
  저장된 `procurementDecision`이 `required_quantity=1, order_quantity=1`로 박제돼 있고
  엔진이 그 오퍼를 재평가하지 못해 축퇴한다.
- **회귀선**: `bom-quote-reprice.test.ts` "선정 오퍼가 없는 축퇴 행도 새 필요수량으로
  orderQty 를 갱신한다" + `journey-bom-domestic` B02. 기존 축퇴 테스트는 `selectedOffer`가
  **있는** 경우만 덮고 있어 이 구멍이 새어나갔다.
- **남은 구멍(미교정)**: `repriceCandidateSelections`는 후보 스냅샷이 아예 없는 행
  (`rowCandidates === undefined`)과 선정 후보를 스냅샷에서 못 찾는 행을 `continue`로
  건너뛴다 — 그 행들도 `orderQty`가 갱신되지 않는다. 실사용에서 재현되지 않아 이번엔
  건드리지 않았고, 근본 교정은 호출부에서 필요수량을 선반영하는 쪽(드래프트 복원 경로가
  이미 쓰는 방식)이다.

## 오류 응답이 500으로 뒤바뀌던 결함 (2026-08-16)

고객 BOM 라우트는 같은 상태 코드로 **두 형태**의 오류를 낸다.

| 형태 | 예 | 내는 방법 |
| --- | --- | --- |
| 봉투형 | `{result:false, error:'INVALID_SHEET_SELECTION'}` | `reply.status(409).send(...)` — 화면이 **코드로 분기**하는 자리 |
| sensible 표준형 | `{statusCode, error, message}` | `reply.conflict('…')` — 안내 문구를 그대로 전달 |

응답 스키마(`BizError`)가 **봉투형만** 선언하고 있어서, `reply.conflict()`로 내는 409가
전부 직렬화에서 막혀 **500으로 뒤바뀌었다**.

- **증상**: 고객이 "견적요청 후에는 시트를 변경할 수 없습니다"·"공급사 확인이 완료된 후
  변경할 수 있습니다" 같은 정상 안내 대신 **500 Internal Server Error** 를 본다.
  서버 로그에는 `ResponseSerializationError: expected result=false` 또는
  `FST_ERR_FAILED_ERROR_SERIALIZATION` 이 남는다.
- **드러난 경위**: BOM 여정 21편을 연속 주행할 때만 재현됐다. 부하가 높으면 공급사 검색이
  오래 걸려 `enrichStatus === 'searching'` 분기가 열리기 때문이다 — **부하는 트리거였을 뿐
  결함은 상시 존재**했다(견적요청 후 시트 변경은 언제든 이 경로다).
- **교정**: `BizError` 를 두 형태의 union 으로 확장했다. 클라이언트
  (`@sp/shared` `toApiErrorPayload`)가 이미 두 형태를 모두 정규화하므로 화면은 무변경이고,
  정의 한 곳을 고치면 이 파일의 라우트 10개가 함께 해결된다.
- **범위 확인**: 봉투형 스키마를 쓰는 다른 라우트 파일(`admin-parts.ts`·`bom.ts`)은
  `reply.conflict()` 를 쓰지 않아 같은 결함이 없다.
- **회귀선**: `bom-quotes.biz-error.test.ts` — 두 형태를 모두 받는지 + 아무거나 통과시키지는
  않는지. 교정 전 상태로 되돌리면 sensible 케이스가 실패한다(양방향 확인 완료).

⚠ **시트 변경은 재계산·재검색을 유발한다**. 그 사이클이 끝나기 전 다음 변경은 서버가
정당하게 409로 막으므로, 연속 조작하는 쪽(e2e 포함)은 `buildStatus==='ready' &&
enrichStatus!=='searching'` 를 기다려야 한다.

## 취소와 보존 기간 (2026-10-05)

원칙: **취소된 견적은 아무 일도 하지 않는 기록이다.** 정리 수단은 상태마다 하나다 — 작성 중은 고객
삭제, 요청·검토 중은 고객 취소, 영구 삭제는 관리자 강제 삭제와 보존 기간 자동 정리. 화면 버튼과 서버
가드는 계약 사전 하나(`BOM_QUOTE_CUSTOMER_DELETABLE_STATUSES`·`BOM_QUOTE_CUSTOMER_CANCELABLE_STATUSES`)를 본다.

- **고객 취소** `POST /api/bom/quotes/:id/cancel` — `requested`·`reviewing` 에서만. 상세 화면의
  [요청 취소]는 확인창을 거친다(되돌릴 수 없음 · 검토 중이면 중단되는 일 · 며칠 뒤 삭제되는지).
  `lib/bom-quote-cancel.ts` 가 한 트랜잭션으로 ① 상태 조건부 전이(관리자 회신 확정과 겹치면 뒤쪽이 409)
  ② `canceledAt`·`purgeAfter` 기록 ③ 협력사 RFQ 마감 ④ 검색 흔적 종결(`enrichStatus searching→failed`,
  미종결 search run `failed/quote_canceled`)을 한다. 관리자 경로(`PATCH status=canceled`)도 같은 값을 남긴다.
  취소 알림은 보내지 않는다 — 협력사는 포털의 '마감', 관리자는 Case 의 '취소'와 상태 가드 문구
  ("취소된 견적입니다…")로 안다.
- **고객 삭제 불가** — 취소 견적은 `DELETE`·일괄 삭제 대상이 아니다(단건 409, 일괄은 보호 건수로 집계).
  협력사 회신 같은 업무 기록이 cascade 로 함께 사라지기 때문이다. `answered` 는 취소할 수 없다 —
  주문하지 않으면 그대로이고, 견적이 장바구니·주문에 걸려 있어도 status 는 `answered` 로 남아 따로
  판정해야 한다.
- **삭제 예정 고지** — `purgeAfter` = 취소 시각 + 보존 기간(sp_config `bom_canceled_quote_retention_days`,
  기본 30일, 0 = 자동 삭제 끔 → `purgeAfter` null). **취소 때 찍어 둔 값을 그대로 지킨다** — 나중에 설정을
  줄여도 고지한 날보다 먼저 지우지 않는다. 고객 화면 세 곳(상세·내역 목록·PHP 견적관리)에 날짜가 뜬다.
  응답 필드: `BomQuoteSummary.canceledAt`·`purgeAfter`, 상세 `cancelRetentionDays`(확인창용 — 취소할 수
  있는 상태에서만 채운다).
- **자동 정리** `lib/bom-quote-retention.ts` — API 서버 시작 때 한 번 + 6시간마다(`server.ts`, 발송 이력
  정리와 같은 틀). `status='canceled' AND purgeAfter <= now` 를 오래된 순으로 최대 50건 골라, 건마다
  검색 흔적을 다시 종결한 뒤 `loadBomCaseDeletePlan` → `purgeBomCase(mode 'audited')` 를 실행자
  `system:retention` 으로 부른다. **관리자 "Case 강제 영구 삭제"와 같은 경로**라 순서(엔진 잡 → 파일서버 →
  DB 트랜잭션)·범위·감사 기록(`sp_delete_audit`)이 같다. 차단 사유(진행 중인 작업 등)나 주문 연결
  흔적(`ctId`)이 있으면 건너뛰고, 한 건의 실패는 다음 주기로 넘긴다. 엔진 잡이 딸린 견적은 sp-engine 이
  꺼져 있으면 그 주기에 실패한다.
- **마이그레이션** `20261005120000_bom_quote_cancel_retention` — 이미 취소돼 있던 견적은
  `canceledAt = updatedAt`, `purgeAfter = 적용 시각 + 30일`(고지를 받지 못한 고객의 견적이 배포 직후
  지워지지 않게 한다).
- **관리자 화면** `/app/admin/delete-audits`(통합 메뉴 "삭제 기록") — `sp_delete_audit` 목록(자동 정리/관리자
  삭제 · BOM/PCB · 검색 · 기간)과 자동 정리 상태 패널([지금 실행] 포함). 대시보드에도 상태 위젯이 있다.
  API: `GET /api/admin/delete-audits`, `GET /api/admin/bom-quote-retention`, `POST /api/admin/bom-quote-retention/run`.
  - 정상 판정(`health`): `ok` · `stale`(마지막 실행이 없거나 두 주기=12시간보다 오래됨) · `backlog`(삭제 예정
    시각이 한 주기 넘게 지났는데 남아 있는 취소 견적이 있음 — **실행 기록이 아니라 데이터에서 센다**) · `disabled`.
  - 실행 이력 테이블은 없다. 마지막 실행 요약만 sp_config `bom_canceled_quote_cleanup_last_run` 에 덮어쓴다 —
    성공은 감사 원장에, 못 지운 건은 해결될 때까지 "기한 경과 미삭제" 목록(사유 포함)에 남는다.
- **검증** — 단위 `bom-quote-cancel.test.ts`·`bom-quote-retention.test.ts`, e2e 여정 25호
  `journey-bom-quote-cancel`(12장면: 확인창·RFQ 마감·삭제 거절·검토 중 취소·검색 중 취소·확정과의 경합·
  자동 정리·삭제 기록 화면·PHP 고지), 여정 13호(내역: 취소 견적 보호).
- **알려진 한계** — 취소 직전에 시작된 관리자 시세 확인이 취소 직후 `searching` 을 다시 쓸 수 있다
  (수 ms 창). 화면은 취소 견적을 폴링하지 않고, 자동 정리가 삭제 전에 다시 풀어 지운다.

## 2차+ 로드맵 (범위 밖 기록)

결제 연계(거버식 `g5_shop_cart` 스냅샷→orderform.php — 확정가 기반) · 관리자 풀 워크벤치
(협력사 RFQ·발주·선적 — sp-smartbom-web/xpse 의 재설계, 이 데이터 모델 위에서) ·
비회원 체험+IP rate limit · 운임 규칙 엔진 · Part Finder 컬렉션 ·
관리자 접수 알림 · 잡 스토어 영속화(다중 인스턴스).

## Parts Eyes 셸 — Figma 업로드 페이지 이식 (2026-07-19)

Figma "Smart BOM_Web 2.0 / 01 BOM 업로드"(node 87:9037)를 픽셀 충실도 중심으로 이식.
**다크 배경(상단바·사이드바)은 사용자 결정으로 라이트 모드 치환**, 구조·치수·중앙 콘텐츠는 시안 그대로.

- `layouts/BomLayout.vue`: 상단바(로고·견적별 샘플/양산 조달 모드·테마·프로필 메뉴) + 좌측(BOM 분석/단일 검색
  /Recent file=남은 브라우저 높이에 맞춘 최신 견적, 데이터 수와 무관하게 [모두 보기] 상시 노출) + 중앙 흰 패널 +
  우측 프로모 카드 2종. /bom 라우트 전용 셸(DefaultLayout에서 분리).
- `components/AppProfileMenu.vue`: BOM·관리자·일반 홈·파트너 포탈이 공유하는 프로필 어코디언. 닉네임·회원 ID·관리자
  배지를 보여주고 회원정보 수정, 화면 이동, 그누보드 세션 로그아웃을 제공한다. 일반 홈·사이트 홈은 메뉴에서
  제외하고 `components/AppSiteHomeButton.vue`로 각 상단바에 아이콘을 배치한다. BOM 상단의 별도 홈·관리자
  링크와 중앙 타이틀, 관리자 상단의 중앙 인사말·사이트로 링크는 셸 목적에 맞게 정리했다.
- `pages/bom/BomHistory.vue`: 파일·견적명 검색, 상태 필터, 페이지 이동, 현재 페이지 선택,
  개별/선택/전체 삭제. 삭제는 서버에서도 본인 `draft`로 제한하며(2026-10-05 — 취소 견적 제외)
  요청·검토·고객 확인 대기·마감·취소 이력은
  전체 삭제에서도 보존한다. 취소 견적 행에는 선택 칸·삭제 버튼 대신 자동 삭제 예정일이 뜬다. `POST /api/bom/quotes/delete`가 최대 200개 선택 또는 전체 범위를 처리한다.
  실행은 트랜잭션 없이 20건 청크의 가드된 DELETE 문장별 autocommit(2026-07-24) — cascade
  자식(후보 스냅샷 등)이 견적당 수천 행이라 5초 인터랙티브 트랜잭션은 P2028로 전멸했다.
  status 가드가 문장 WHERE에 있어 draft→requested 경쟁에 안전하고, 중단돼도 진행분은 남는다.
  DB 인프라 레버(buffer pool 증설·운영 배포 체크리스트)는 docs/DB_TUNING.md.
- `pages/bom/BomHome.vue`: 토글 · 드래그&드롭 카드(그라데이션+글로우+로고+Select file,
  선택 즉시 업로드→분석 이동 — 시안에 시작 버튼 없음) · 헤드라인 · 공급사 필 3종
  (사용자 지시: UNIKEY·DigiKey·MOUSER만).
- `pages/admin/AdminBomUpload.vue`, `AdminBomQuote.vue`: 위 고객 업로드·워크벤치 화면의
  2026-07-28 관리자 전용 스냅샷. `components/admin/bom/`과 `assets/admin/bom/`도 분리해
  이후 고객 UI 개편이 관리자 BOM 화면에 전파되지 않는다.
- 에셋: `assets/bom/`(Figma 익스포트 커밋 — 아이콘 SVG는 라이트용 재색상, 로고는 그라데이션
  베이크드 크롭(블렌드모드가 img 내 검은 backdrop과 합성되는 문제 회피), 공급사 필은 합성 렌더 2x).
- 업로드 한도 30MB→50MB(시안 카피 정합, 서버 동기).
- **시안 대비 미구현(표시만) 리스트**: 프로모 카드 링크(튜토리얼/Gerber Eyes) — 표시 요소는 존재,
  동작은 후속.

### 단일 검색 `/bom/search` (2026-07-20, 2026-07-23 하이브리드 개편)

사이드바 메뉴·홈 토글의 "단일 검색"을 실라우트로 활성화. 결과는 **BOM 분석 결과 표와
같은 시각 언어의 테이블**(사용자 지시 — 카탈로그 열람 전용, `?q=` 초기 질의 지원).

- **하이브리드 검색**: `GET /api/bom/parts-search` 로 DB/ES의 로컬 결과를 조회한다. 단일 검색은
  정확 MPN을 포함한 모든 확정 검색어에서 `POST /parts-search/supplement`를 기본 1회 자동 호출해
  sp-engine의 공급사 캐시/API 최신 후보까지 확인한다. sp-vue→sp-engine 직접 연결은 없고 인증·일일
  한도·계약 경계는 계속 sp-node가 소유한다.
- **완료 후 최종 목록(2026-09-17)**: 단일 검색·상세 견적 추가 작업대는 `waitForCatalog=true`로 공급사
  확인과 카탈로그 반영까지 기다린다. 로컬에 가격 있는 부품이 있어도 완료 전에는 진행 상태를 표시한다.
  sp-node는 공급사 후보 자체의 품번·제조사 키로 실제 `partId`를 연결하고 구매 조건·엔진의 `searchMatch`
  판정을 반환한다. 원래 검색어로 재조회한 결과가 0건이어도 다른 품번 후보를 버리지 않는다.
  sp-vue는 공급사 후보와 로컬 결과를 부품 ID 기준으로 합치고 최종 목록과 완료 문구에 같은 개수를 쓴다.
  구매 조건이 없고 협력사 보유도 없는 후보는 목록과 개수에서 제외한다(2026-10-01). 카탈로그 검색은
  ES 결과 중 DB에 없는 부품을 내보내지 않는다. 일부 공급사 조회 실패는 별도
  안내하고, 전체 공급사 확인 실패 시에는 실패 안내와 함께 저장된 카탈로그 결과를 제공한다.
  같은 검색어의 재검색도 새 확인을 수행하며, 이전 검색의 늦은 응답은 현재 결과를 바꾸지 않는다.
  회귀 검증: `e2e/specs/bom-single-search-results.e2e.test.ts`(API 대체, 공유 DB·공급사 호출 없음).
- **수량·환율 단일 문맥**: sp-node가 요청마다 기존 BOM 실효 환율 스냅샷을 한 번 확정해
  `needed`와 조달 정책으로 sp-engine에 전달한다. 엔진이 MOQ·주문배수·재고·원화 환산 구매 순위를
  계산하며, 응답은 원통화 단가와 `unitPriceKrw/lineTotalKrw`를 함께 제공한다. 공급사 원가격은
  사실값으로 저장하고 원화 가격은 검색 시점 파생값으로만 취급한다. 환율이 없으면 서로 다른
  미환산 통화를 숫자만으로 비교하지 않는다.
- **FE 테이블**: `BomSearch.vue`(풀폭, 검색+필요수량 폼) + `BomSearchRow.vue` — BomQuoteRow
  와 시각 언어 공유(공급사 배지+이미지 76px·가격구간 셀·초록 합계·재고 부족 노랑 행,
  BOM 문맥 배지는 없음). [구매 조건] 클릭 시 행 확장으로 전체 구매 조건·공급 포장 비교.
- **공용 조각 추출**(시각 일관성의 구조적 보장): `bom/supplier-meta.ts`(배지 메타),
  `BomPriceBreaks.vue`(가격구간 4행+적용 강조+확장+데이터 나이 — BomQuoteRow 와 공유),
  `bom/format.ts`(fmtAge), `BomPartOfferOptions.vue`(부품 1건 구매 조건·포장 비교 —
  BomPartSearchPanel 상세부 추출, browse=열람 전용/select=부품 변경 문맥 공용).
- **상세 견적 추가 작업대(2026-08-05)**: 상세 화면의 `[+ 추가]`는 단일 검색과 같은
  `BomPartSearchWorkspace`·공급사 구매 조건 표를 전체 화면으로 열며, 별도 검색 바구니가 아니라 현재
  견적의 수동 품목에 바로 저장한다. 여러 부품을 연속으로 추가하고 수량 변경·삭제할 수 있으며,
  데스크톱은 우측 패널, 작은 화면은 하단 시트로 추가 목록을 확인한다.
- 저장은 `POST /api/bom/quotes/:id/manual-items`, 삭제는
  `DELETE /api/bom/quotes/:id/manual-items/:itemId`가 담당한다. sp-node가 견적 소유권과
  `draft`·분석 완료 상태를 확인하고 part/offer를 DB에서 다시 읽어 세트+예비 수량, 공급사 스냅샷,
  합계를 계산한다. 같은 카탈로그 부품의 **수동 행만** upsert하며, 원본 분석 행
  (`sourceSheetIndex` 또는 `analysisComponentId`가 있는 행)은 덮어쓰거나 삭제하지 않는다. 구버전에
  중복 수동 행이 있으면 가장 오래된 행을 유지하고 나머지를 정리한다.
- 후속(범위 밖): 고객 노출 가격 정책(samplepcb 파생 구매 조건) 결정.

### 상세 페이지(87:12875) 이식 (2026-07-19)

Figma "02 BOM 파일 분석_검색 결과" 레이아웃에 기존 기능 병합(사용자 지시: 채팅·가격순 정렬
제외, Found 대신 기존 매칭 배지, 공급사 배지는 vueline 방식 파비콘 정적 커밋):
- 테이블: 공급사 배지(라이트 필+파비콘+이름, 로고·이미지 열 76px 정사각 정렬)·구간가(상위 4+
  가격 상세 확장·활성 파랑)에서 시작했으며, 2026-07-20 하이브리드 개편 후에는 적용 단가·
  기준 나이·패키지·수량/재고·매칭 배지+초록 합계·선택 출처/이유·[후보 비교/제외↔복원]으로
  단순화했다. 리스트에서는 정상 `선정품 생산 중`과 `스펙 대체 후보` 배지를 숨기고, EOL·단종·NRND
  같은 수명주기 주의만 유지한다. 전체 대체 근거·가격구간·부품 변경·공급사 구매 조건 상세는 후보 비교
  패널에서 처리한다.
  미매칭 행 분홍·재고 부족 노랑·제외 흐림은 유지한다.
- 우측 패널: AI 분석결과(TOTAL/MATCHED %/NOSTOCK/REVIEW/UNMATCHED)·주문 정보(세트/예비 스테퍼·
  납기 "확정 시 안내")·예상 견적(최종합계 파랑 강조·VAT 별도·가견적 각주)·[견적요청]. 상세 패널의
  [견적 삭제]는 제거하고 삭제 진입점을 Recent file과 BOM 이력으로 일원화한다.
- 좌측 Recent file은 작성 중 견적에 한해 hover/키보드 focus 시 삭제 버튼을 노출하고, 모바일
  드로어에서는 항상 보이게 한다. 원본 파일·분석 결과가 함께 지워지는 확인창을 거치며 현재 보고 있는
  견적을 삭제하면 BOM 업로드 화면으로 이동한다. 요청 이후 업무 상태는 삭제 액션 자체를 노출하지 않는다.
  분석 카드는 결과 표 필터로도 동작한다. MATCHED/REVIEW/UNMATCHED는 단일 상태 필터,
  NOSTOCK은 상태와 조합 가능한 독립 재고 필터, TOTAL은 전체 필터 해제다.
  — BomLayout 프로모 aside 는 홈에서만 표시
- 공급사 검색 적용: 엔진이 기술적으로 허용한 후보의 제조사·설명을 선택 스냅샷에 함께 박제
- 작성 중 삭제 정책(2026-08-04, 진입점 2026-08-19, 취소 제외 2026-10-05): Recent file·BOM 이력의
  확인창에서 `DELETE /quotes/:id` 하드 삭제(항목 cascade·원본 파일 정리)를 실행한다. 요청한 뒤
  (requested·reviewing)는 상세의 [요청 취소](확인창)로 취소하고, 취소한 견적은 고객이 지울 수 없다 —
  아래 "취소와 보존 기간". 단건은 무트랜잭션 가드 문장
  (`deleteMany({id, mbId, status:{in:['draft']}})`, 0건이면 409)으로 상태 경쟁을 막는다.
- 부품 이미지(2026-07-20): 라인 `partImageUrl` = 카탈로그 `sp_part.imageUrl` 을 응답 시
  `toDetailDto` 가 일괄 조회해 채움(스냅샷 아님 — 항상 현재 카탈로그, PATCH 왕복 없는
  서버 계산 필드). 행 76px 정사각 `<img>`(no-referrer·onerror 시 플레이스홀더 축퇴),
  부품 검색 모달·관리자 카탈로그 목록에도 표시. 후보 비교 데이터(`BomQuoteCandidate.imageUrl`)
  는 엔진 `image_url` 스냅샷. 상세: docs/PARTS_SEARCH.md 이미지 절.
- 워크벤치 결과 테이블의 미구현(디자인만): 행 정렬 핸들

### 렌더 성능 구조 (2026-07-20)

수백 행에서 수량 타이핑·폴링마다 테이블 전체가 재렌더되는 버벅임을 행 단위 격리로 교정:

- **`BomQuoteRow.vue`**: 행 표시(배지·선정 이유·가격 포맷)를 행별 computed 로 갖는 컴포넌트.
  item 은 부모 소유 객체를 그대로 받고(변경은 emit — `qty-change`/`toggle-include`/
  `open-candidates`), props 참조가 안 바뀐 행은 Vue 가 patch 를 건너뛴다.
- **참조 안정 동기화**: `watch(detail)` 가 vue-query structural sharing 이 유지해 준 서버 항목
  참조를 `lastServerItems` 로 추적해, 내용이 안 바뀐 행은 기존 로컬 클론을 재사용한다.
  폴링(자동 보강 3s)·저장 응답이 와도 실제 바뀐 행만 재렌더된다.
- **자동저장 경로**: `usePatchBomQuote` 는 `['bom']` 전체 무효화 대신 PATCH 응답(서버 재계산
  포함)을 `setQueryData` 로 상세 캐시에 직접 반영 — 저장마다 따라오던 GET 리페치 제거.
  목록·후보 캐시만 무효화(비활성이면 비용 0).
- 통계·합계(`stats`)는 한 번의 순회로 계산(행 속성 변경마다 5~7회 전 행 filter 제거).
- 2026-08-02에는 가변 높이 행을 실측하는 가상 스크롤(`@tanstack/vue-virtual`, overscan 6)을
  적용해 표시 구간만 DOM에 둔다. 이에 따라 브라우저 찾기가 아직 렌더되지 않은 행을 찾지 못하므로
  매칭 결과 헤더에 `현재 BOM에서 찾기`를 제공한다. MPN·원본값·제조사·설명·REFDES·시트/행·
  현재 공급사/SKU를 전체 클라이언트 품목에서 먼저 검색하고, 시트·판정·재고·검색 한도 필터와
  교차 적용한 결과만 가상 스크롤에 전달한다. 공급사 API나 DB 검색은 호출하지 않는다.

### BOM 비교 모달 (2026-07-19, 영속 스냅샷 전환 2026-07-20)

상세 헤더 [BOM 비교]: Excel 원본과 공급사 후보를 부품 단위로 대조하는 전체 화면 모달
(`components/bom/BomCompareModal.vue`). 결과는 모달을 열 때 quote 소유권을 검증한 뒤 지연 조회한다
(`GET /api/bom/quotes/:id/comparison` — 분석 component와 후보 payload의 영속 스냅샷).

초기 구현은 `/jobs/:id/supplier-search/result`를 다시 조회해 엔진 재시작으로 인메모리 잡이 사라지면
이미 DB에 후보가 박제된 완료 견적도 비교만 404가 났다. 비교 경로를 quoteId 기반 DB 읽기로 전환해
엔진 가동 여부·잡 생존 여부와 분리했으며, 손상된 구버전 후보는 해당 후보만 격리한다.

- 조인: 분석 component→quoteItem→candidate를 각각 영속 ID로 연결한다. `rowIdx`는 표시 순서일 뿐
  관계 키로 쓰지 않으며, 엔진 component 배열 순서나 원본 행·REFDES의 우연한 일치에 의존하지 않는다.
- 판정: 박제한 엔진 검증 결과 그대로 — status 요약 카드(검증·호환/확인 필요/결과 없음)+행 칩,
  셀 색은 `specComparisons`·`packageComparison` state(일치/불일치/확인 불가), relation 칩
  (정확·별칭·호환·범위 충족 등)
- 열: 항목·Excel 원본(sticky) + 공급사 열(Mouser/DigiKey/UniKeyIC 고정 + 발견 공급사) —
  같은 제조사+MPN 후보 아래 통합한 공급사 구매 조건에서 재고·MOQ·최저 단가·수명주기 표시
- 필터: 검색어·판정·시트는 서버 적용, 공급사 열은 현재 페이지 표시 제어. 페이지당 5부품 ·
  로딩/실패(재시도)/결과 없음 상태 패널. 후보가 없어도 분석에서 추출된 행은 모두 반환하며,
  raw value와 전체 동적 필드·근거 셀·추출 방식을 함께 표시한다.
