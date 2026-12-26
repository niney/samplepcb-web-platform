# samplepcb-parts-engine (sp-engine)

PCB 부품 **BOM 추출 + 공급사 검색** Python 엔진. `samplepcb-web-platform` 단일 repo의
형제 서브폴더이며(폴리글랏 우산: `samplepcb-web/`=PHP, `samplepcb-web-mono-app/`=Vue+Node,
`samplepcb-parts-engine/`=Python), nginx `/engine` 프록시 + sp-node 게이트웨이로 합류한다.

## 출처

`sp-smartbom-eye/bom_probing_web`의 실험용 웹앱에서 **두 엔진을 프로덕션으로 이식**한 것.
실험용 스캐폴딩(멀티에이전트 소유규칙, `/g` local_fusion·`/c` verify, editable 연구 의존)은 버림.

- `packages/bom-extraction-engine/` — 구 `smartbom_engine` (bom_probing_claude 규칙 파이프라인).
  스프레드시트 → 헤더 탐지 → 열 역할 분류 → 행별 구조화 컴포넌트(출처·근거셀·confidence·정규화). 100% 규칙, 네트워크 없음.
- `packages/supplier-search-engine/` — `search_probing_gpt` 계보 동기화 이식본. 공급사 API(Mouser/Digikey/UniKeyIC)
  검색 → 공통 모델 정규화 + 매칭, SQLite 캐시·쿼터. httpx+pydantic 만 의존. **연구 계보 재-sync 대상 → 리팩토링은 seam에 국한.**

## 구조

```
samplepcb-parts-engine/          ← uv workspace 루트 (aggregator, 비패키지)
├── pyproject.toml
├── packages/
│   ├── bom-extraction-engine/   (module: bom_extraction_engine)
│   └── supplier-search-engine/  (module: supplier_search_engine)
└── app/                         ← Phase 2: FastAPI 오케스트레이션 (예정)
```

## 개발

```bash
uv sync            # 워크스페이스 전체 설치(공유 .venv)
uv run pytest      # 파리티 테스트 (bom·supplier·app)
uv run ruff check

# 엔진 서버 실행 — 스크립트 (uv 확인 + .env 부트스트랩 + uv sync + uvicorn)
./run.sh                      # macOS / Linux  (포트 인자: ./run.sh 8500)
.\run.ps1                     # Windows PowerShell  (.\run.ps1 -Port 8500)

# 또는 직접
uv run uvicorn parts_engine_app.main:app --host 127.0.0.1 --port 8400 --reload
# → http://127.0.0.1:8400/health, /capabilities, /jobs, /docs (Swagger)
```

`DELETE /jobs/{job_id}`는 sp-node의 SmartBOM Case 영구 삭제 전용 수명주기 계약이다.
완료·실패 잡은 인메모리 결과와 `uploads/` 임시 원본을 함께 지우고 204를 반환한다.
이미 없는 잡은 404(호출부가 멱등 성공으로 처리), 파싱·공급사 검색 실행 중 잡은 취소를
지원하지 않으므로 409로 거부한다.

끝난 잡은 `JOB_IDLE_TTL_SECONDS`(기본 6시간, `0`=끄기) 동안 아무도 읽지 않으면 같은 방식으로
메모리와 `uploads/` 원본에서 지운다(2026-10-22 — 그전에는 만료가 없어 운영 프로세스가 4.6GB까지
자랐다). 결과는 sp-node 가 끝나는 즉시 DB 원장으로 옮기므로 보통은 영향이 없고, 그보다 늦게
찾으면 sp-node 가 엔진 재시작 때와 같은 `ENGINE_JOB_GONE`·영속 스냅샷 재개 경로를 탄다.
실행 중인 잡은 지우지 않는다. 정리는 새 잡 등록 때와 조회 때(1분 간격) 돈다.

`.env`(공급사 키)는 `main.py`가 `load_dotenv()`로 자동 로드한다. BOM 추출은 키 불요,
공급사 검색만 Mouser/DigiKey/UniKeyIC 키 필요.

포트 8400 기본값 주의: Windows 개발기에서 8100 대는 Hyper-V/WSL 예약 범위(8089–8188)에
걸릴 수 있어 8400 을 기본으로 쓴다. 예약 범위는 `netsh interface ipv4 show excludedportrange
protocol=tcp` 로 확인. 다른 포트를 쓰면 sp-node 의 `BOM_ENGINE_URL` 도 맞춰야 한다.

공급사 검색은 `.env`(=`.env.example` 복사)에 자격증명 필요. 추출 엔진은 자격증명 불필요.

`GET /capabilities`는 sp-node 관리자 화면용 읽기 전용 운영 계약이다. 작업별 실제 안전 상한
(`SUPPLIER_MAX_CALLS`, 기본 3,000회), 공급사별 자격증명 설정 여부, 캐시 모드·항목 수·TTL만 반환하며 API 키와
캐시 파일 경로는 반환하지 않는다. 이 값은 관리자 업무 한도를 대체하지 않고, sp-node가 둘 중
작은 값을 실효 한도로 설명하고 잘못된 상향 설정을 차단하는 데 사용한다.

### 관계 기반 BOM 추출

헤더 이름이 잘못됐거나 `Value`처럼 의미가 뒤바뀐 열은 참조번호 개수와 수량의 반복 일치 관계로
복구한다. 이 관계는 별도의 부품값·패키지·종류 근거가 함께 있을 때만 사용해 일반 표의 오탐을
피한다. Protel의 `PCB DECAL`은 원시 footprint로 보존하고 검증 가능한 패키지만 검색 조건으로
승격한다. `C2012_0.47uF` 같은 복합 표기는 부품 종류·전기값·패키지로 분리한다. 추출 결과에는
DNP·DNI·미삽 행과 OPEN PCB 테스트패드를 감사 목적으로 남기되, 공급사 검색 입력에서는 제외한다.
`R23,24,25`처럼 접두어가 생략된 참조번호는 허용 목록 안에서만 복원하고, 품번 열의 수동소자
혼합 스펙은 전기값·허용오차·패키지로 분리해 identity 검색을 막는다. 부품 유형·참조번호·수량
근거가 충돌하면 자동 은폐하지 않고 검토 플래그로 보존한다. 시트 전체의 반복 패턴으로 제목·푸터·
다중 헤더와 짧은 품번을 판정하며, 수량 0은 DNP로 취급하고 `total:` 같은 합계 행은 부품에서 제외한다.

추출 계약 1.4는 제조사 MPN과 공급사·사내 품번, CAD 라이브러리 식별자를 별도 네임스페이스로
보존한다. 값·설명·풋프린트에 흩어진 수치 근거와 부품 종류가 충돌하면 계보와 검토 플래그를 남기고,
서로 다른 부품이 같은 참조번호를 점유하면 수량·구매 적용을 fail-closed 처리한다. PCB 구조물은
검색에서 제외하며 전해 커패시터 몸체 치수와 커넥터 핀·행·피치를 문맥 안에서만 추출한다.

추출 계약 1.3은 `Value/Part`·`Part/Value`·`규격/품번`처럼 값과 품번 의미가 섞인 열을 셀별로
분류한다. 단위 문자가 생략된 수동소자 값과 실제 MPN을 구분하고, 동일 풋프린트에서 참조번호와 함께
반복되는 회로 인스턴스 라벨은 품번으로 오인하지 않는다. CSV 행에 따옴표 없는 구분자가 들어가 열 수가
달라졌을 때는 수량·참조번호 앵커가 모두 확인되는 좁은 경우만 복구한다. 원본 셀·복구 셀·병합 열은
`row_shape`에 보존하며, 결정할 수 없는 행은 `row_shape_invalid`로 검토 상태에 남긴다.

값·패키지·풋프린트·설명의 독립 원본이 충돌하면 `input_alternatives`에 셀·역할·정규값 계보를 모두
남긴다. 참조번호 개수와 선언 수량이 다르면 `quantity_resolution=conflict`와
`procurement_disposition=quantity_confirmation_required`로 기술 검색은 허용하되 자동 구매 추천은
막는다. Ferrite bead의 임피던스·측정 주파수·DCR, 인덕터 절대 공차, LED 색상, 커넥터 핀/열/피치,
부품 몸체 치수도 일반 저항값·백분율·패키지와 구분해 구조화한다.

추출 계약 1.2는 커넥터의 명시적 핀·배열·피치 문법과 일반 몸체 치수를 분리하고, `NC`·DNP 표기를
부품 식별값에서 제거하되 품번 접미나 부분 지시자 표기를 행 전체 제외 근거로 오인하지 않는다. 실제
BOM MPN은 CAD library reference보다 우선하며 서로 다른 유효값은 `part_number`·`library_reference`
원본 대안으로 남긴다. `kR`·`MR`·`mR`, 접두 패키지, 인덕터 중복 EIA 값과 LED 색상 약어도 부품
문맥 안에서만 정규화한다.

### 품번 미검색 시 스펙 재검색

품번이 있는 `identity`/`hybrid` 질의에서 신뢰할 수 있는 동일 품번 후보를 찾지 못하면,
엔진은 BOM에서 확정(`hard`)된 스펙으로 `parametric` 질의를 만들어 한 번 더 검색한다.
일반 무품번 검색은 hard spec 두 개가 필요하지만, 이 2차 검색은 저항값·커패시턴스·인덕턴스·
주파수처럼 부품 종류별 핵심 전기값이 확정되면 한 개로도 허용한다.

- 최초 품번 질의·공급사 응답은 `initial_query`·`initial_supplier_results`에 보존하고,
  최종 `query`·`supplier_results`에는 스펙 검색 결과를 둔다.
- 품번 없는 저항·커패시터·인덕터·크리스털 스펙 검색은 DigiKey·Mouser와 UniKeyIC를 사용한다.
  UniKeyIC는 전체 스펙 검색에서 검증 후보가 없을 때 핵심 스펙으로 한 번 더 검색한다.
- 검색 계약 1.2는 추출 엔진의 정규화 수치값과 원본 대안 계보를 검색 계획에 직접 전달한다. 충돌한
  값·패키지는 제한된 독립 분기로 검색하되 분기 근거를 합쳐 자동 검증하지 않고, 모든 충돌 분기 후보는
  검토 대상으로 유지한다. 공급사별 실제 검색어는
  DigiKey의 영문 단위 파서와 Mouser·UniKeyIC 특성에 맞게 생성하고 캐시 키에도 포함한다.
- 수동소자 패키지 약어와 전해콘덴서의 기구 치수를 문맥으로 구분하고, 다중 제조사 표기는 검색
  제한에서 제외한다. 다이오드는 순방향 전압보다 역방향·항복 전압을 우선한다.
- `user_requirements`가 있으면 원본 추출값·계보는 그대로 보존하고 사용자 조건을 마지막에 적용해
  해당 component를 파라메트릭 검색한다. 저항은 저항값+패키지, 커패시터는 정전용량+패키지+종류가
  최소조건이다. 저항 정격전력은 지정한 경우만 비교하며 TCR은 계약에서 제외한다. 기본적으로 비워 둔
  공차·전압·유전체는 임의로 채우지 않고 자동선정 핵심조건이 부족하면 후보를 수동검토로 유지한다.
  다만 사용자가 견적 단위 `requirement_defaults`를 승인한 실행은 누락된 저항 공차와 세라믹 커패시터
  공차·최소 정격전압을 채우고, 유전체는 1nF 이하 C0G·초과 X7R로 적용한다. 명시 BOM/사용자 값이
  우선하며 전해·탄탈·필름에는 적용하지 않는다. 기본값도 `policy_default` hard requirement로 남겨
  품번 대체·파라메트릭 후보의 공급사 실제 사양이 없거나 충족하지 못하면 자동선정하지 않는다.
  전해 커패시터의 `8x10.2mm` 같은 기구 패키지는 직경 조건으로 변환한다.
- preflight는 조건부 2차 검색의 예상·최악 호출량까지 선반영해 잡 호출 한도를 과소 계산하지 않는다.
- FastAPI 집계는 최초·최종 검색의 API 호출·캐시·시간을 모두 합산하되, 배치에서 공유한 동일
  공급사 질의는 한 번만 계산한다.

동기화 기준: `sp-smartbom-eye` `62d3bab`(`BOM 의미 추출과 충돌 검증 일반화`,
직전 `24134ef` 혼합 의미·손상 CSV 규칙과 플랫폼 판단 정책 역동기화 `2503163` 포함).
대상 프로젝트 고유 기능(이미지·UniKeyIC 패키징 정규화·선택 시트·영속 공급사 잡)은 유지했다.

### 기술 순위와 구매 적용 후보

공급사 검색 스키마 1.10과 `supplier-selection-application-v4`는 기술 판단과 실제 구매 적용을
분리한다. 엔진은 기존 `preselect`와 기술/검토 순위를 감사 근거로 보존한다. 기술 1순위 후보군에
현재 필요수량을 충족하는 재고·유효 가격 조건이 없으면, 차단되지 않은 다음 기술 후보군 중
구매 가능한 그룹을 `application_candidate_identity_key`와
`application_candidate_evidence_key`로 지정한다. 선택한 그룹 안에서는 MOQ·주문배수·재고·
실효 총액을 반영한 구매적합 1위 구매 조건을 적용하며, 안전성·기술 근거가 동급인 차순위 그룹끼리는
실효 총액이 낮은 그룹을 우선한다. 필수조건을 다 확인하지 못해 검토 순위가 없는 후보는 확인된 후보 뒤에
두고, 저항값·용량 같은 대표 값이 확인되지 않은 후보로는 넘어가지 않는다.

각 컴포넌트 결과의 `search_scope`는 실제 실행한 최종 질의를 `part_number`,
`manufacturer_spec`, `any_vendor_spec`, `not_searchable`로 구분한다. 특히 제조사와 MPN을
제한하지 않은 스펙 검색은 `any_vendor_spec`으로 명시하므로 응용 계층이 매칭 점수나 문구로
검색 방식을 다시 추측하지 않는다. 품절 원품번과 스펙 대체 후보를 함께 반환하는 경우에는 주 질의의
`part_number` 범위를 유지하고, 선정 후보의 `engine_stock_fallback` 또는
`engine_procurement_fallback` 출처로 Any Vendor 경로를 구분한다.

정확 품번의 전체 공급사 구매 조건이 `out_of_stock` 또는 `insufficient_stock`이면 엔진은 DigiKey의
Substitutions API를 조건부로 한 번 더 조회한다. 여기서 구매 가능한 대체품을 확보하지 못하고 BOM에
검증 가능한 핵심 스펙이 있으면, 기존 파라메트릭 공급사 검색을 2차로 실행해
`engine_stock_fallback` 후보로 합친다. 다른 공급사가 필요수량을 충족하거나 재고가 단지
`stock_unverified`인 경우에는 이 2차 검색을 실행하지 않는다. 정확/변형 품번은 확인됐지만 가격 없음,
가격·재고 혼합 실패, 환율 누락 또는 과다 MOQ/주문배수로 추천 가능한 조건이 없으면 DigiKey
Substitutions를 건너뛰고 같은 파라메트릭 검색을 실행해 `engine_procurement_fallback`으로 구분한다.
`catalog_inquiry`·입력 불완전·기술 차단·허용 공급사 없음은 이 경로에서도 제외한다. 두 경로의 대체
후보는 원품번과 구분해 엄격한 스펙 검증을 거치며 확정 자동 교체하지 않고 수동 확인 대상으로만 추천한다.
DigiKey Substitutions 응답의 단가는 요청 통화와 상관없이 달러로 적힌 한 개 값이다. 그래서 대체품은 최대
3개까지 `/productdetails`로 가격·재고·최소수량을 다시 받고, 받지 못하면 가격 없이 후보로만 남긴다.

추천할 수 있는 대체품은 `replacements.py`가 정한다(공급사가 추천한 것과 엔진이 찾은 것 모두). 종류·패키지·대표
값이 모두 확인된 저항·커패시터·인덕터·크리스털이거나, 포장만 다른 같은 부품이어야 한다. 나머지는 후보로만
남기고 `unverified_replacement_withheld`를 남긴다. 근거와 사례는 플랫폼 `docs/BOM_AUTO_SELECTION_REVIEW.md`.
검증 스펙이 부족해 파라메트릭 검색을 만들 수 없으면 명시적 구분자 앞의 제한된 MPN 계열
토큰으로 한 번 더 검색한다. 이 경로는 원품번과 다른 MPN이면서 같은 계열·같은 제조사인 결과만
`engine_mpn_fallback`으로 남기고, 검색 trace에 `stock_alternative`로 기록한다. 계열 유사성만으로
호환성을 확정하지 않는다. 구매 가능한 후보 하나를 가격 계산용 `provisional_selected`로 표시할
수는 있지만 `confirmation_required=true`이므로 관리자 확인 전에는 확정 선택으로 전환되지 않는다.

v4는 v3의 가격 최적화에 견적별 `procurement_mode=sample|mass`를 추가한다. `sample`은 기존
실효 총액 순위를 유지하고, `mass`는 동일한 기술 안전 밴드와 재고·MOQ·과다주문 제한 안에서
명확한 제조사 Reel을 먼저, Digi-Reel/MouseReel 재포장 서비스를 다음으로 선호한다. 혼합 포장
문자열은 Reel로 단정하지 않고, 구매 가능한 Reel이 없으면 일반 포장을 유지한다. Reel은 견주는 후보군 전체의
최저 실효 총액보다 10% 이내이거나 3,000원 이내로 비쌀 때만 선호하고, 넘으면 총액으로 고르며
`mass_production_reel_premium_exceeded`를 남긴다.
`packaging_preference_used`와 `mass_production_reel_preferred|unavailable` 근거가 응용 계층에
전달되며 기술 사전 선정은 바뀌지 않는다.

v3부터 저항·커패시터 파라메트릭 후보와 제조사 미기재 정확 MPN 검토 후보에 한해, 기술 1순위와
선택 자격·매칭 관계·필수조건 판정·충돌·누락·수명주기 상태가 같은 후보군 전체에서 실효 총액
최저 그룹을 적용한다. 정확한 제조사+MPN 후보와 안전 밴드가 다른 후보는 가격으로 교체하지 않는다.
가격으로 동급 후보가 바뀌면 `price_optimization_used=true`, 기술 1순위가 구매 불가해 차순위로
내려가면 기존대로 `technical_fallback_used=true`이며 두 사유는 동시에 참일 수 없다. 근거가 모두 같고 수명
정보만 없는 후보가 2배 이상이면서 5만원 이상 싸면 `lower_price_notice`로 알린다(선정은 바꾸지 않는다).

제조사 카탈로그 원천 정보는 실제 가격·재고·MOQ를 제공하지 않는다. 정확 MPN·제조사이며 자동선정
안전등급인 기술 사전 선정 후보는 `catalog_selected`로 identity만 적용한다. 이 상태는
`selection_application_state=automatic_selected`와 candidate 키를 제공하지만 offer 키와 추천 구매 조건,
가격·재고는 만들지 않고 `primary_unavailability_reason=catalog_inquiry`를 함께 반환한다. 충돌이나
수동검토가 필요한 카탈로그 후보는 이 경로로 선정하지 않는다.

`supplier-candidate-decision-v3`부터 제조사 품번이 정확히 일치하면 필수조건 불일치 내역과
세부 평가를 그대로 보존하면서 자동 선정한다. 단, BOM 원본끼리 충돌한 입력 플래그가 있거나
제조사 미기재 품번이 여러 구조화 제조사에 걸쳐 발견되면 정확 MPN도 자동 확정하지 않고 검토 대상으로
유지한다. 일반 불일치는 화면 검증 정보로 계속 노출하되 검토 확인을 요구하지 않는다. 포장 접미사 등
품번 변형과 파라메트릭 후보의 조건 불일치는 기존처럼 차단한다. 저장된 v1~v3 후보는 무호출 조달
재평가에서 계속 지원한다.

`supplier-candidate-decision-v4`는 BOM이 제조사를 지정했으면 다른 회사의 같은 품번을 자동 확정하지 않는다.
지정한 회사 것을 살 수 없을 때만 확인 대상으로 임시 추천한다. 회사 이름의 다른 표기는 `matcher.py`의 별칭 표로
맞춘다. 제조사와 품번이 같은 후보는 수명주기 정보를 나눠 쓴다 — 단종·신규 설계 비권장을 한 곳이라도 알리면
그것을, 아니면 생산 중을 따른다.

저항·커패시터·인덕터의 크기를 1005·1608처럼 미터법 숫자로만 적은 BOM이면 홀로 적힌 0603·0402도 미터법으로
읽는다(`contract.py`). 둘을 함께 적은 줄, 회로 라이브러리 이름, 인치 크기를 말하는 품번이 있으면 인치로 읽는다.

필요수량 대비 절대 초과량과 초과비율이 정책 한도를 모두 넘는 구매 조건은 구매 가능 상태와 수동 선택은
유지하되 자동·검토 추천에서는 제외한다. 기술 사전 선정 그룹의 구매 조건이 이 조건에 걸리면 다음 구매
가능 기술 그룹을 평가하며, 대안이 없으면 과다수량 구매 조건을 조용히 견적에 넣지 않고 미선정으로 남긴다.

`technical_fallback_used=true`는 기술 1순위가 구매 불가해 적용 후보가 달라졌음을 뜻한다.
`price_optimization_used=true`는 기술 동급 후보 중 실효 총액 최저 후보를 적용했음을 뜻한다.
응용 계층은 이 결정을
재정렬하지 않고 키·수량·금액 불변식만 검증해 저장하며, 수량·환율 변경 시 엔진의 무호출 재평가
API로 같은 정책을 다시 적용한다.

구매 조건을 적용하지 못하면 `supplier-procurement-unavailability-v1`의
`primary_unavailability_reason`으로 대표 구매 불가·문의 사유를 함께 반환한다. 차단되지 않은 후보의 구매 조건이
모두 재고 0이면 `out_of_stock`, 재고가 양수지만 필요수량보다 작으면 `insufficient_stock`을 가격·기술
불가보다 우선한다. 일반 공급사 재고를 확인할 수 없으면 `stock_unverified`, 제조사 카탈로그의
상업 조건 문의는 `catalog_inquiry`, 재고가 있는 구매 조건이 있으나 기술 조건으로
막히면 `technical_unavailable`이다. 필수조건 불일치가 함께 있더라도 모든 관련 구매 조건의 재고가 부족하면
화면의 대표 상태는 재고 사유이며, 항목별 기술 불일치 근거는 후보 결정에 그대로 남는다.

스펙 검색은 DigiKey·Mouser에 공급사별 10건을 요청한다. 조회 크기를 지정할 수 없는 UniKeyIC도
응답 순서로 먼저 자르지 않고 모든 응답을 정규화·기술 판정한 뒤 공급사별 기술 상위 10개 그룹만
조달 판단에 사용한다. 정확 MPN 경로의 기존 20건 상한은 유지한다. 조달 판단을
마친 뒤 공급사마다 기술 상위 3개와 실효 총액 상위 2개
`identity_key`+`technical_evidence_key` 그룹의 합집합을 남긴다. 기술 사전 선정·실제 적용 그룹은
항상 보존하고, 합집합에 든 동일 부품의 타 공급사 구매 조건도 함께 남겨 가격 비교 근거가 사라지지 않는다.
원본 응답 건수는 `search_trace`에 남으며, 자동 선정이 없는 입력 충돌 분기는 기존 기술 상위 3개
상한을 사용한다.

검색 스키마 1.6의 신규 구매 조건은 `supplier-offer-key-v2`를 사용한다. 공급사 SKU의 점·하이픈은
부품 값을 구분하는 식별 정보이므로 제거하지 않는다. 저장된 충돌 없는 v1 구매 조건은 무호출 재평가에서
v1 키를 그대로 보존한다. 동일 키의 구매 조건이 반복되면 구매 안전 관련 데이터가 완전히 같은 경우만
결정적으로 하나로 병합하고, 가격·재고·MOQ·제품·기술 근거가 다르면 fail-closed로 격리한다.
`N/A`·`null`·`unknown` 같은 공급사 placeholder 식별자는 유효한 구매 조건 키로 취급하지 않는다.

검색 스키마 1.5부터 각 컴포넌트의 `search_trace`가 실제 공급사 검색어와 논리적 시도 순서를
`supplier-search-trace-v1` 계약으로 반환한다. 품번→키워드·품번→스펙·전체 스펙→핵심 스펙
전환 사유와 캐시/API 출처를 포함하되 URL·인증 헤더·자격증명·원본 요청 본문은 기록하지 않는다.

## 마이그레이션 원칙

**패리티 우선 → 리팩토링 나중.** 이식은 변경 계보 대조 + 테스트 그린으로 동작 동일성을 먼저 증명했고
(현재 437 passed, 1 skipped), 리팩토링은 그린을 유지하며 단계적으로. 엔진 로직은 "다시 쓰는 코드"가 아니라
"연구 계보에서 re-sync 하는 vendored 코드"로 취급 — 리팩토링 에너지는 신규 `app/` 계층에 집중한다.

## 계약 식별자 보존

결과의 `"engine": "smartbom"`, `parser_version="smartbom-rules/1.6"` 등 식별자는 프론트/저장 호환을 위해
당장 보존한다(패키지명만 bom-extraction-engine 으로 변경). 정리는 이후 별도 결정.
