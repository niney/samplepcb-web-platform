"""app 계층 엔드투엔드 — 업로드→파싱→결과 표시 경로를 실제로 구동한다.

공급사 검색은 실 API 키/네트워크가 필요해 여기서 라이브로 돌리지 않는다
(엔드포인트 계약/게이팅만 확인). 추출 경로는 인라인 CSV로 완전 검증.
"""

from __future__ import annotations

from copy import deepcopy
import logging
from threading import Lock
import time

from fastapi.testclient import TestClient
import httpx

from parts_engine_app.config import Config
from parts_engine_app.jobs import (
    Job,
    JobError,
    JobService,
    SupplierIdentityOverride,
    SupplierSearchOptions,
    _LiveReadCache,
)
from parts_engine_app.main import create_app
from supplier_search_engine.contract import build_batch_from_result
from supplier_search_engine.matcher import (
    CandidateMatcher,
    finalize_candidate_decisions,
)
from supplier_search_engine.models import (
    BatchSearchResult,
    ComponentSearchResult,
    MatchStatus,
    PlannedQuery,
    ProcurementPolicyInput,
    SearchMode,
    Supplier,
    SupplierOffer,
    SupplierProduct,
    SupplierSearchResult,
)
from supplier_search_engine.planner import QueryPlanner
from supplier_search_engine.service import SearchService
from supplier_search_engine.suppliers import MouserClient

_CSV = (
    "No,Part Number,Manufacturer,Qty,Reference\n"
    "1,RC0402FR-0710KL,Yageo,100,R1 R2\n"
    "2,GRM155R71C104KA88D,Murata,50,C1\n"
    "3,LQG15HS10NJ02D,Murata,20,L1\n"
)
_LEGACY_BOM = (
    "Item\tQuantity\tReference\tPart\tSize\tNotes\n"
    "1\t2\tR1,R2\t10K\tsmd1608\t1%, 도급\n"
    "2\t1\tC1\t100nF\tsmd1608\t50V, X7R, 도급\n"
).encode()


def _client(tmp_path) -> TestClient:
    config = Config(
        data_dir=tmp_path,
        m2v_path="off",  # 오프라인·임베딩 폴백 비활성 → 사전만으로 헤더 탐지
        component_limit=5000,
        max_upload_bytes=30 * 1024 * 1024,
        supplier_max_calls=3_000,
    )
    config.uploads_dir.mkdir(parents=True, exist_ok=True)
    return TestClient(create_app(config))


def _await_completed(client: TestClient, job_id: str, timeout: float = 30.0) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        body = client.get(f"/jobs/{job_id}").json()
        if body["status"] in ("completed", "failed"):
            return body
        time.sleep(0.05)
    raise AssertionError("job did not finish in time")


async def test_supplier_key_in_the_address_is_not_logged(tmp_path, caplog):
    """마우저는 키를 주소에 싣는다 — httpx 가 요청마다 남기는 주소 줄로 키가 새면 안 된다."""

    addresses: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        addresses.append(str(request.url))
        return httpx.Response(200, json={"SearchResults": {"Parts": []}})

    _client(tmp_path)
    caplog.set_level(logging.INFO)
    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as http:
        await MouserClient(api_key="key-that-must-stay-secret", client=http).fetch(
            PlannedQuery(
                component_id="component-1",
                mode=SearchMode.IDENTITY,
                part_number="ABC123",
                keywords="ABC123",
            )
        )

    assert addresses
    assert all("key-that-must-stay-secret" in address for address in addresses)
    assert "key-that-must-stay-secret" not in caplog.text


def test_health(tmp_path):
    assert _client(tmp_path).get("/health").json() == {"status": "ok"}


def test_delete_completed_job_removes_registry_and_upload(tmp_path):
    client = _client(tmp_path)
    created = client.post(
        "/jobs",
        files={"file": ("parts.csv", _CSV.encode(), "text/csv")},
    )
    assert created.status_code == 202
    job_id = created.json()["job_id"]
    completed = _await_completed(client, job_id)
    assert completed["status"] == "completed"
    upload_path = tmp_path / "uploads" / f"{job_id}.csv"
    assert upload_path.exists()

    deleted = client.delete(f"/jobs/{job_id}")

    assert deleted.status_code == 204
    assert not upload_path.exists()
    assert client.get(f"/jobs/{job_id}").status_code == 404
    assert client.delete(f"/jobs/{job_id}").status_code == 404


def test_delete_running_job_is_rejected(tmp_path):
    service = JobService(
        Config(
            data_dir=tmp_path,
            m2v_path="off",
            component_limit=5000,
            max_upload_bytes=30 * 1024 * 1024,
            supplier_max_calls=3_000,
        )
    )
    upload_path = tmp_path / "uploads" / "running.csv"
    upload_path.parent.mkdir(parents=True, exist_ok=True)
    upload_path.write_text(_CSV, encoding="utf-8")
    service._jobs["running"] = Job(
        id="running",
        engine="smartbom",
        filename="parts.csv",
        upload_path=upload_path,
    )

    try:
        service.delete("running")
    except JobError as error:
        assert str(error) == "job_running"
    else:
        raise AssertionError("running job deletion should fail")
    assert upload_path.exists()


def _idle_service(tmp_path, ttl: int = 60) -> JobService:
    return JobService(
        Config(
            data_dir=tmp_path,
            m2v_path="off",
            component_limit=5000,
            max_upload_bytes=30 * 1024 * 1024,
            supplier_max_calls=3_000,
            job_idle_ttl_seconds=ttl,
        )
    )


def _idle_job(tmp_path, job_id: str, *, idle_for: float, **fields) -> Job:
    upload_path = tmp_path / "uploads" / f"{job_id}.csv"
    upload_path.parent.mkdir(parents=True, exist_ok=True)
    upload_path.write_text(_CSV, encoding="utf-8")
    job = Job(
        id=job_id,
        engine="smartbom",
        filename="parts.csv",
        upload_path=upload_path,
        **{"status": "completed", **fields},
    )
    job.touched_at = time.monotonic() - idle_for
    return job


def test_idle_finished_jobs_are_evicted_with_upload(tmp_path):
    service = _idle_service(tmp_path, ttl=60)
    stale = _idle_job(tmp_path, "stale", idle_for=120)
    failed = _idle_job(tmp_path, "failed", idle_for=120, status="failed")
    fresh = _idle_job(tmp_path, "fresh", idle_for=5)
    for job in (stale, failed, fresh):
        service._jobs[job.id] = job

    assert service._sweep_expired(force=True) == 2

    assert set(service._jobs) == {"fresh"}
    assert stale.deleted and not stale.upload_path.exists()
    assert failed.deleted and not failed.upload_path.exists()
    assert fresh.upload_path.exists()
    try:
        service.get("stale")
    except JobError as error:
        assert str(error) == "job_not_found: stale"
    else:
        raise AssertionError("evicted job should be gone")


def test_running_jobs_are_never_evicted(tmp_path):
    service = _idle_service(tmp_path, ttl=60)
    parsing = _idle_job(tmp_path, "parsing", idle_for=10_000, status="running")
    searching = _idle_job(tmp_path, "searching", idle_for=10_000, supplier_status="running")
    for job in (parsing, searching):
        service._jobs[job.id] = job

    assert service._sweep_expired(force=True) == 0
    assert set(service._jobs) == {"parsing", "searching"}
    assert parsing.upload_path.exists() and searching.upload_path.exists()


def test_reading_a_job_keeps_it_alive(tmp_path):
    service = _idle_service(tmp_path, ttl=60)
    job = _idle_job(tmp_path, "polled", idle_for=120)
    service._jobs[job.id] = job

    # 정리보다 먼저 읽힌 잡은 아직 쓰이는 잡이다(첫 조회가 정리도 함께 돈다).
    assert service.get("polled") is job
    assert service._sweep_expired(force=True) == 0
    assert "polled" in service._jobs


def test_zero_ttl_disables_eviction(tmp_path):
    service = _idle_service(tmp_path, ttl=0)
    job = _idle_job(tmp_path, "kept", idle_for=10_000_000)
    service._jobs[job.id] = job

    assert service._sweep_expired(force=True) == 0
    assert "kept" in service._jobs


def test_new_upload_sweeps_idle_jobs(tmp_path):
    config = Config(
        data_dir=tmp_path,
        m2v_path="off",
        component_limit=5000,
        max_upload_bytes=30 * 1024 * 1024,
        supplier_max_calls=3_000,
        job_idle_ttl_seconds=60,
    )
    config.uploads_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(config)
    client = TestClient(app)
    stale = _idle_job(tmp_path, "stale", idle_for=120)
    app.state.jobs._jobs[stale.id] = stale

    created = client.post(
        "/jobs",
        files={"file": ("parts.csv", _CSV.encode(), "text/csv")},
    )

    assert created.status_code == 202
    assert "stale" not in app.state.jobs._jobs
    assert not stale.upload_path.exists()
    assert client.get("/jobs/stale").status_code == 404
    assert _await_completed(client, created.json()["job_id"])["status"] == "completed"


def test_idle_ttl_defaults_to_six_hours(tmp_path, monkeypatch):
    monkeypatch.delenv("JOB_IDLE_TTL_SECONDS", raising=False)
    monkeypatch.setenv("PARTS_ENGINE_DATA_DIR", str(tmp_path))
    assert Config.from_env().job_idle_ttl_seconds == 6 * 3600
    monkeypatch.setenv("JOB_IDLE_TTL_SECONDS", "0")
    assert Config.from_env().job_idle_ttl_seconds == 0


def test_supplier_start_marks_running_before_delete_can_enter(tmp_path, monkeypatch):
    service = JobService(
        Config(
            data_dir=tmp_path,
            m2v_path="off",
            component_limit=5000,
            max_upload_bytes=30 * 1024 * 1024,
            supplier_max_calls=3_000,
        )
    )
    job = Job(
        id="completed",
        engine="smartbom",
        filename="parts.csv",
        upload_path=tmp_path / "missing.csv",
        status="completed",
        result={},
    )
    service._jobs[job.id] = job
    monkeypatch.setattr(service, "preflight_supplier", lambda *_args: {})
    monkeypatch.setattr(service._executor, "submit", lambda *_args: None)

    class DeleteAtLockBoundary:
        """submit_supplier가 상태 락을 놓는 즉시 삭제를 끼워 넣는다."""

        def __init__(self) -> None:
            self.lock = Lock()
            self.armed = True
            self.delete_error: str | None = None

        def __enter__(self):
            self.lock.acquire()
            return self

        def __exit__(self, *_exc) -> None:
            self.lock.release()
            if not self.armed:
                return
            self.armed = False
            try:
                service.delete(job.id)
            except JobError as error:
                self.delete_error = str(error)

    boundary = DeleteAtLockBoundary()
    service._supplier_state_lock = boundary

    submitted = service.submit_supplier(job.id, SupplierSearchOptions(max_calls=1))

    assert boundary.delete_error == "job_running"
    assert submitted.supplier_status == "running"
    assert submitted.deleted is False
    assert service.get(job.id) is submitted


def test_default_supplier_max_calls_is_three_thousand(tmp_path, monkeypatch):
    monkeypatch.setenv("PARTS_ENGINE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SUPPLIER_MAX_CALLS", raising=False)

    assert Config.from_env().supplier_max_calls == 3_000


def test_capabilities_exposes_limits_without_supplier_secrets(tmp_path, monkeypatch):
    monkeypatch.setenv("DIGIKEY_CLIENT_ID", "digikey-client-secret-value")
    monkeypatch.setenv("DIGIKEY_CLIENT_SECRET", "digikey-secret-value")
    monkeypatch.setenv("MOUSER_API_KEY", "mouser-secret-value")
    monkeypatch.delenv("UNIKEYIC_API_KEY", raising=False)

    body = _client(tmp_path).get("/capabilities").json()

    assert body["supplier_search"]["max_calls_per_job"] == 3_000
    assert body["supplier_search"]["cache"]["mode"] == "normal"
    assert body["supplier_search"]["cache"]["entry_count"] == 0
    assert body["supplier_search"]["suppliers"] == [
        {"supplier": "digikey", "configured": True},
        {"supplier": "mouser", "configured": True},
        {"supplier": "unikeyic", "configured": False},
    ]
    serialized = str(body)
    assert "digikey-client-secret-value" not in serialized
    assert "digikey-secret-value" not in serialized
    assert "mouser-secret-value" not in serialized


def test_search_requirement_capabilities_are_engine_owned(tmp_path):
    response = _client(tmp_path).get(
        "/supplier-search/requirements/capabilities"
    )

    assert response.status_code == 200
    body = response.json()
    assert body["policy_version"] == "bom-search-requirement-policy-v1"
    assert body["component_types"]["resistor"]["required_fields"] == [
        "resistance",
        "package",
    ]
    assert body["component_types"]["connector"]["required_fields"] == [
        "pin_count",
        "pitch",
    ]
    assert body["component_types"]["diode"]["conditional_required"] == [
        {
            "when": {"field": "diode_type", "in": ["zener", "tvs"]},
            "required": ["voltage"],
        }
    ]


def test_search_requirement_validation_returns_all_policy_errors(tmp_path):
    response = _client(tmp_path).post(
        "/supplier-search/requirements/validate",
        json={
            "requirements": {
                "version": "bom-user-search-requirements-v2",
                "component_type": "diode",
                "diode_type": "zener",
                "package": "SOD-123",
                "current": "not-current",
            }
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["valid"] is False
    assert {
        (error["field"], error["code"]) for error in body["errors"]
    } == {
        ("voltage", "missing_required"),
        ("current", "invalid_value"),
    }
    assert body["requirements"] is None


def test_search_requirement_validation_normalizes_valid_contract(tmp_path):
    response = _client(tmp_path).post(
        "/supplier-search/requirements/validate",
        json={
            "requirements": {
                "version": "bom-user-search-requirements-v2",
                "component_type": "connector",
                "pin_count": 4,
                "pitch": "2.54mm",
                "mount_style": "through-hole",
            }
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["valid"] is True
    assert body["errors"] == []
    assert body["requirements"]["pin_count"] == 4
    assert body["requirements"]["pitch"] == "2.54mm"


def test_catalog_evaluation_selects_exact_identity_without_fake_commercials(tmp_path):
    response = _client(tmp_path).post(
        "/supplier-search/catalog-evaluate-batch",
        json={
            "items": [
                {
                    "query": {
                        "component_id": "connector-1",
                        "mode": "identity",
                        "part_number": "10038WR-08",
                        "manufacturer": "YEONHO ELECTRONICS",
                        "part_type": "connector",
                        "category_policy": "connector",
                        "quantity": 1,
                    },
                    "products": [
                        {
                            "supplier": "yeonho",
                            "supplier_product_id": "yeonho:10038WR08",
                            "manufacturer_part_number": "10038WR-08",
                            "manufacturer": "YEONHO ELECTRONICS",
                            "description": "Wire to Board Connector",
                            "category": "Wire to Board",
                            "normalized_specs": {
                                "part_type": "connector",
                                "pin_count": 8,
                                "pitch_mm": 2.5,
                            },
                            "offers": [
                                {
                                    "supplier": "yeonho",
                                    "offer_kind": "manufacturer_catalog",
                                    "supplier_sku": "10038WR-08",
                                    "stock": None,
                                    "price_breaks": [],
                                }
                            ],
                        }
                    ],
                }
            ]
        },
    )

    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["component_id"] == "connector-1"
    assert item["candidates"][0]["product"]["supplier"] == "yeonho"
    assert item["candidates"][0]["product"]["manufacturer_part_number"] == (
        "10038WR-08"
    )
    decision = item["procurement_decision"]
    assert decision["status"] == "catalog_selected"
    assert item["procurement_decision"]["selection_application_state"] == (
        "automatic_selected"
    )
    assert decision["confirmation_required"] is False
    assert decision["primary_unavailability_reason"] == "catalog_inquiry"
    assert decision["application_candidate_identity_key"] == (
        decision["technical_preselection_identity_key"]
    )
    assert decision["application_candidate_evidence_key"] == (
        decision["technical_preselection_evidence_key"]
    )
    assert decision["automatic_offer_key"] is None
    assert decision["review_offer_key"] is None
    assert "manufacturer_catalog_candidate_selected" in (
        decision["recommendation_reason_codes"]
    )
    offer = item["candidates"][0]["product"]["offers"][0]
    assert offer["offer_kind"] == "manufacturer_catalog"
    assert offer["procurement_decision"]["purchasable"] is False
    assert offer["procurement_decision"]["recommendation"] == "none"
    assert offer["procurement_decision"]["line_total"] is None
    assert "manufacturer_catalog_offer" in offer["procurement_decision"]["reason_codes"]
    assert "stock_confirmation_required" in offer["procurement_decision"]["reason_codes"]
    assert "price_inquiry_required" in offer["procurement_decision"]["reason_codes"]


def test_catalog_evaluation_keeps_unverified_walsin_identity_unselected(tmp_path):
    response = _client(tmp_path).post(
        "/supplier-search/catalog-evaluate-batch",
        json={
            "items": [
                {
                    "query": {
                        "component_id": "resistor-1",
                        "mode": "identity",
                        "part_number": "WR04X1002FTL",
                        "manufacturer": "Walsin Technology Corporation",
                        "part_type": "resistor",
                        "category_policy": "resistor",
                        "quantity": 1,
                    },
                    "products": [
                        {
                            "supplier": "walsin",
                            "supplier_product_id": "walsin:WR04X1002FTL",
                            "manufacturer_part_number": "WR04X1002FTL",
                            "manufacturer": "Walsin",
                            "description": "Thick Film Chip Resistor",
                            "category": "Chip Resistor",
                            "normalized_specs": {
                                "part_type": "resistor",
                                "resistance_ohm": 10_000,
                                "tolerance_percent": 1,
                                "package": "0402",
                            },
                            "catalog_metadata": {
                                "catalogOnly": True,
                                "generatedMpn": True,
                                "autoQuoteEligible": False,
                                "apiVerificationRequired": True,
                            },
                            "offers": [
                                {
                                    "supplier": "walsin",
                                    "offer_kind": "manufacturer_catalog",
                                    "supplier_sku": "WR04X1002FTL",
                                    "stock": None,
                                    "price_breaks": [],
                                }
                            ],
                        }
                    ],
                }
            ]
        },
    )

    assert response.status_code == 200, response.text
    item = response.json()["items"][0]
    assert item["candidates"][0]["product"]["supplier"] == "walsin"
    assert item["candidates"][0]["decision"]["match_relation"] == "exact"
    assert (
        item["candidates"][0]["product"]["catalog_metadata"]["autoQuoteEligible"]
        is False
    )
    assert item["procurement_decision"]["status"] == "no_recommendation"
    assert item["procurement_decision"]["selection_application_state"] == (
        "not_selected"
    )


def test_upload_parse_and_display(tmp_path):
    client = _client(tmp_path)
    resp = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    assert resp.status_code == 202, resp.text
    job_id = resp.json()["job_id"]

    view = _await_completed(client, job_id)
    assert view["status"] == "completed", view
    assert view["result_available"] is True

    result = client.get(f"/jobs/{job_id}/result")
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["engine"] == "smartbom"  # 계약 식별자 보존 확인
    assert body["summary"]["component_count"] >= 3
    pns = {c.get("part_number") for c in body["components"]}
    assert "RC0402FR-0710KL" in pns


def test_legacy_bom_extension_is_loaded_as_delimited_text(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("legacy.BOM", _LEGACY_BOM, "application/octet-stream")},
        data={"engine": "smartbom"},
    )
    assert upload.status_code == 202, upload.text

    job_id = upload.json()["job_id"]
    view = _await_completed(client, job_id)
    assert view["status"] == "completed", view

    result = client.get(f"/jobs/{job_id}/result")
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["source_file"] == "legacy.BOM"
    assert body["summary"]["component_count"] == 2
    assert {component["component_type"] for component in body["components"]} == {
        "resistor",
        "capacitor",
    }


def test_unsupported_extension_rejected(tmp_path):
    client = _client(tmp_path)
    resp = client.post("/jobs", files={"file": ("bom.txt", b"x", "text/plain")})
    assert resp.status_code == 400
    assert "unsupported_extension" in resp.json()["detail"]


def test_result_before_ready_conflicts(tmp_path):
    client = _client(tmp_path)
    assert client.get("/jobs/does-not-exist").status_code == 404
    assert client.get("/jobs/does-not-exist/result").status_code == 404


def test_supplier_preflight_requires_completed_analysis_and_does_not_call_api(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    assert upload.status_code == 202, upload.text
    job_id = upload.json()["job_id"]
    assert _await_completed(client, job_id)["status"] == "completed"

    response = client.post(
        f"/jobs/{job_id}/supplier-search/preflight",
        json={"max_calls": 5, "cache_only": True, "reset_cache": False},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["analysis_job_id"] == job_id
    assert body["plan"]["component_count"] >= 3
    assert body["plan"]["cache_only"] is True
    assert body["plan"]["estimated_api_calls"] == 0

    live_response = client.post(
        f"/jobs/{job_id}/supplier-search/preflight",
        json={"max_calls": 5, "force_live": True},
    )
    assert live_response.status_code == 200, live_response.text
    assert live_response.json()["force_live"] is True
    assert live_response.json()["plan"]["cache_only"] is False


def test_supplier_job_accepts_persisted_analysis_without_parse_job_dependency(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    analysis["future_engine_field"] = {"preserved": True}

    created = client.post("/supplier-jobs", json={"analysis": analysis})
    assert created.status_code == 201, created.text
    supplier_job_id = created.json()["job_id"]
    assert supplier_job_id != parse_job_id
    assert created.json()["status"] == "completed"

    stored = client.get(f"/jobs/{supplier_job_id}/result")
    assert stored.status_code == 200, stored.text
    assert stored.json()["future_engine_field"] == {"preserved": True}

    preflight = client.post(
        f"/jobs/{supplier_job_id}/supplier-search/preflight",
        json={"max_calls": 5, "cache_only": True, "reset_cache": False},
    )
    assert preflight.status_code == 200, preflight.text
    assert preflight.json()["analysis_job_id"] == supplier_job_id
    assert preflight.json()["plan"]["component_count"] >= 3


def test_persisted_quantities_and_procurement_policy_reach_same_search_batch(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    analysis["components"][0]["quantity_resolution"] = "verified"
    analysis["components"][0]["procurement_disposition"] = "eligible"
    analysis["components"][0]["disposition_reason_codes"] = []
    component_id = build_batch_from_result(analysis).components[0].component_id
    created = client.post(
        "/supplier-jobs",
        json={"analysis": analysis, "required_quantities": {component_id: 321}},
    )
    supplier_job = client.app.state.jobs.get(created.json()["job_id"])
    policy = ProcurementPolicyInput(
        currency_rate_snapshot_id="test-snapshot",
        currency_rate_source="pytest",
    )
    options = SupplierSearchOptions(max_calls=5, procurement_policy=policy)

    preflight_batch = client.app.state.jobs._supplier_batch(supplier_job, options)
    search_batch = client.app.state.jobs._supplier_batch(supplier_job, options)

    assert preflight_batch == search_batch
    assert preflight_batch.components[0].required_quantity == 321
    assert preflight_batch.procurement_policy.currency_rate_snapshot_id == (
        "test-snapshot"
    )


def test_persisted_user_requirements_and_component_filter_reach_search_batch(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    component_id = build_batch_from_result(analysis).components[0].component_id
    requirements = {
        "version": "bom-user-search-requirements-v1",
        "component_type": "resistor",
        "resistance": "10kΩ",
        "package": "0402",
        "tolerance": "1%",
    }

    created = client.post(
        "/supplier-jobs",
        json={
            "analysis": analysis,
            "requirement_overrides": {component_id: requirements},
        },
    )
    assert created.status_code == 201, created.text
    supplier_job = client.app.state.jobs.get(created.json()["job_id"])
    batch = client.app.state.jobs._supplier_batch(
        supplier_job,
        SupplierSearchOptions(max_calls=5, component_ids=(component_id,)),
    )

    assert [component.component_id for component in batch.components] == [component_id]
    assert batch.components[0].user_requirements is not None
    assert batch.components[0].user_requirements.resistance == "10kΩ"
    query = QueryPlanner().plan(batch.components[0])
    assert query.mode == SearchMode.PARAMETRIC
    assert query.requirements["package"].status == "user"


def test_supplier_job_selected_identity_override_plans_exact_mpn_without_mutating_analysis(
    tmp_path,
):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    original_batch = build_batch_from_result(analysis)
    component_id = original_batch.components[0].component_id
    original_part_number = original_batch.components[0].fields["part_number"].value

    created = client.post("/supplier-jobs", json={"analysis": analysis})
    assert created.status_code == 201, created.text
    supplier_job = client.app.state.jobs.get(created.json()["job_id"])
    batch = client.app.state.jobs._supplier_batch(
        supplier_job,
        SupplierSearchOptions(
            max_calls=5,
            component_ids=(component_id,),
            identity_overrides={
                component_id: SupplierIdentityOverride(
                    part_number="KGM05AR71E104KH",
                    manufacturer="KYOCERA AVX",
                )
            },
        ),
    )

    query = QueryPlanner().plan(batch.components[0])
    assert query.part_number == "KGM05AR71E104KH"
    assert query.manufacturer == "KYOCERA AVX"
    assert query.mode in {SearchMode.IDENTITY, SearchMode.HYBRID}
    assert batch.components[0].user_requirements is None
    persisted_batch = build_batch_from_result(supplier_job.result)
    assert persisted_batch.components[0].fields["part_number"].value == original_part_number


def test_supplier_identity_override_requires_matching_component_scope(tmp_path):
    client = _client(tmp_path)
    missing_scope = client.post(
        "/jobs/missing/supplier-search/preflight",
        json={
            "max_calls": 5,
            "identity_overrides": {
                "component-a": {"part_number": "KGM05AR71E104KH"}
            },
        },
    )
    assert missing_scope.status_code == 422

    mismatched_scope = client.post(
        "/jobs/missing/supplier-search/preflight",
        json={
            "max_calls": 5,
            "component_ids": ["component-b"],
            "identity_overrides": {
                "component-a": {"part_number": "KGM05AR71E104KH"}
            },
        },
    )
    assert mismatched_scope.status_code == 422


def test_v2_connector_requirements_reach_preflight_batch(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    component_id = build_batch_from_result(analysis).components[0].component_id

    created = client.post(
        "/supplier-jobs",
        json={
            "analysis": analysis,
            "requirement_overrides": {
                component_id: {
                    "version": "bom-user-search-requirements-v2",
                    "component_type": "connector",
                    "pin_count": 4,
                    "pitch": "2.54mm",
                    "package": None,
                }
            },
        },
    )

    assert created.status_code == 201, created.text
    supplier_job = client.app.state.jobs.get(created.json()["job_id"])
    batch = client.app.state.jobs._supplier_batch(
        supplier_job,
        SupplierSearchOptions(max_calls=5, component_ids=(component_id,)),
    )
    query = QueryPlanner().plan(batch.components[0])
    assert query.mode == SearchMode.PARAMETRIC
    assert query.category_policy == "connector"
    assert query.requirements["pin_count"].normalized_value == 4
    assert query.requirements["pitch_mm"].normalized_value == 2.54


def test_supplier_preflight_accepts_unitless_capacitance_prefix_override(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    component_id = build_batch_from_result(analysis).components[0].component_id

    created = client.post(
        "/supplier-jobs",
        json={
            "analysis": analysis,
            "requirement_overrides": {
                component_id: {
                    "version": "bom-user-search-requirements-v1",
                    "component_type": "capacitor",
                    "capacitor_type": "ceramic",
                    "capacitance": "4.7u",
                    "package": "0603",
                }
            },
        },
    )
    assert created.status_code == 201, created.text

    preflight = client.post(
        f"/jobs/{created.json()['job_id']}/supplier-search/preflight",
        json={
            "max_calls": 5,
            "cache_only": True,
            "reset_cache": False,
            "component_ids": [component_id],
        },
    )

    assert preflight.status_code == 200, preflight.text
    assert preflight.json()["plan"]["component_count"] == 1


def test_approved_passive_defaults_reach_every_search_component(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    defaults = {
        "version": "passive-requirement-defaults-v1",
        "resistor_tolerance": "1%",
        "capacitor_tolerance": "10%",
        "capacitor_voltage": "25V",
        "capacitor_dielectric_policy": "capacitance-aware-conservative",
    }

    created = client.post(
        "/supplier-jobs",
        json={"analysis": analysis, "requirement_defaults": defaults},
    )

    assert created.status_code == 201, created.text
    supplier_job = client.app.state.jobs.get(created.json()["job_id"])
    batch = client.app.state.jobs._supplier_batch(
        supplier_job,
        SupplierSearchOptions(max_calls=5),
    )
    assert batch.components
    assert all(
        component.requirement_defaults is not None
        and component.requirement_defaults.resistor_tolerance == "1%"
        for component in batch.components
    )


def test_persisted_user_requirements_reject_unknown_component(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()

    created = client.post(
        "/supplier-jobs",
        json={
            "analysis": analysis,
            "requirement_overrides": {
                "missing-component": {
                    "component_type": "resistor",
                    "resistance": "10k",
                    "package": "0603",
                },
            },
        },
    )

    assert created.status_code == 422
    assert "analysis_snapshot_requirement_overrides_invalid" in created.text


def test_persisted_quantity_does_not_override_engine_quantity_conflict(tmp_path):
    client = _client(tmp_path)
    upload = client.post(
        "/jobs",
        files={"file": ("bom.csv", _CSV, "text/csv")},
        data={"engine": "smartbom"},
    )
    parse_job_id = upload.json()["job_id"]
    assert _await_completed(client, parse_job_id)["status"] == "completed"
    analysis = client.get(f"/jobs/{parse_job_id}/result").json()
    component = analysis["components"][0]
    component["quantity_resolution"] = "conflict"
    component["procurement_disposition"] = "quantity_confirmation_required"
    component["disposition_reason_codes"] = ["quantity_reference_conflict"]
    component_id = build_batch_from_result(analysis).components[0].component_id

    created = client.post(
        "/supplier-jobs",
        json={"analysis": analysis, "required_quantities": {component_id: 321}},
    )
    supplier_job = client.app.state.jobs.get(created.json()["job_id"])
    batch = client.app.state.jobs._supplier_batch(
        supplier_job,
        SupplierSearchOptions(max_calls=5),
    )

    assert batch.components[0].required_quantity is None
    assert batch.components[0].quantity_resolution.value == "conflict"
    assert (
        batch.components[0].procurement_disposition.value
        == "quantity_confirmation_required"
    )


def _procurement_request() -> dict:
    query = PlannedQuery(
        component_id="api-component",
        mode=SearchMode.IDENTITY,
        part_number="ABC123",
        manufacturer="Acme",
        part_type="resistor",
        quantity=10,
    )
    product = SupplierProduct(
        supplier=Supplier.DIGIKEY,
        supplier_product_id="digikey-product-1",
        manufacturer_part_number="ABC123",
        manufacturer="Acme",
        offers=[
            SupplierOffer(
                supplier=Supplier.DIGIKEY,
                supplier_sku="ABC123-DK",
                stock=1_000,
                moq=1,
                order_multiple=1,
                price_breaks=[
                    {"quantity": 1, "unit_price": 10, "currency": "KRW"},
                    {"quantity": 100, "unit_price": 8, "currency": "KRW"},
                ],
            )
        ],
    )
    matcher = CandidateMatcher()
    candidates = finalize_candidate_decisions(
        query,
        [matcher.evaluate(query, product)],
    )
    candidates = SearchService._add_corroboration(candidates)
    candidates = SearchService._assign_technical_review_ranks(query, candidates)
    candidates = SearchService._assign_selection_recommendations(candidates, query)
    return {
        "contract_version": "supplier-procurement-reevaluation-v1",
        "component_id": query.component_id,
        "candidates": [candidate.model_dump(mode="json") for candidate in candidates],
        "required_quantity": 150,
        "procurement_policy": {
            "procurement_policy_version": "supplier-procurement-decision-v1",
            "target_currency": "KRW",
            "currency_rates": [],
            "currency_rate_snapshot_id": "fixture-2026-07-21",
            "currency_rate_as_of": "2026-07-21T00:00:00+09:00",
            "currency_rate_source": "pytest",
            "allowed_suppliers": ["digikey"],
        },
    }


def test_procurement_reevaluation_api_is_deterministic_and_fails_closed(tmp_path):
    client = _client(tmp_path)
    payload = _procurement_request()

    first = client.post("/supplier-search/procurement/reevaluate", json=payload)
    second = client.post("/supplier-search/procurement/reevaluate", json=payload)

    assert first.status_code == 200, first.text
    assert first.json() == second.json()
    result = first.json()
    offer = result["candidates"][0]["product"]["offers"][0]
    assert offer["procurement_decision"]["order_quantity"] == 150
    assert offer["procurement_decision"]["recommendation"] == "automatic"
    assert result["procurement_decision"]["status"] == "automatic_recommended"
    assert (
        result["procurement_decision"]["selection_application_state"]
        == "automatic_selected"
    )
    assert result["procurement_decision"]["confirmation_required"] is False
    assert (
        result["procurement_decision"]["application_candidate_identity_key"]
        == result["procurement_decision"]["technical_preselection_identity_key"]
    )
    assert result["procurement_decision"]["technical_fallback_used"] is False
    assert result["procurement_decision"]["unavailability_reason_policy_version"] == (
        "supplier-procurement-unavailability-v1"
    )
    assert result["procurement_decision"]["primary_unavailability_reason"] is None

    out_of_stock = deepcopy(payload)
    out_of_stock["candidates"][0]["product"]["offers"][0]["stock"] = 0
    unavailable = client.post(
        "/supplier-search/procurement/reevaluate",
        json=out_of_stock,
    )
    assert unavailable.status_code == 200, unavailable.text
    assert (
        unavailable.json()["procurement_decision"]["primary_unavailability_reason"]
        == "out_of_stock"
    )

    duplicate = deepcopy(payload)
    duplicate_offer = deepcopy(duplicate["candidates"][0]["product"]["offers"][0])
    duplicate["candidates"][0]["product"]["offers"].append(duplicate_offer)
    collapsed = client.post(
        "/supplier-search/procurement/reevaluate",
        json=duplicate,
    )
    assert collapsed.status_code == 200
    assert len(collapsed.json()["candidates"][0]["product"]["offers"]) == 1

    conflicting = deepcopy(duplicate)
    conflicting["candidates"][0]["product"]["offers"][1]["stock"] = 1
    rejected = client.post(
        "/supplier-search/procurement/reevaluate",
        json=conflicting,
    )
    assert rejected.status_code == 422
    assert rejected.json()["detail"]["code"] == "duplicate_offer_key"
    assert rejected.json()["detail"]["context"]["duplicate_policy"] == (
        "fail_closed_conflict"
    )


def test_procurement_reevaluation_batch_api_isolates_component_failures(tmp_path):
    """sp-node 자동저장이 청크 단위로 던지는 벌크 재평가 — 한 컴포넌트 실패가 나머지를 막지 않는다."""
    client = _client(tmp_path)
    base = _procurement_request()

    broken_candidates = [base["candidates"][0], deepcopy(base["candidates"][0])]
    broken_candidates[1]["product"]["offers"][0]["stock"] = 1
    batch_payload = {
        "contract_version": "supplier-procurement-reevaluation-batch-v1",
        "procurement_policy": base["procurement_policy"],
        "components": [
            {
                "component_id": "batch-ok-1",
                "candidates": base["candidates"],
                "required_quantity": base["required_quantity"],
            },
            {
                "component_id": "batch-ok-2",
                "candidates": base["candidates"],
                "required_quantity": base["required_quantity"],
            },
            {
                "component_id": "batch-broken",
                "candidates": broken_candidates,
                "required_quantity": base["required_quantity"],
            },
        ],
    }

    response = client.post(
        "/supplier-search/procurement/reevaluate-batch", json=batch_payload
    )
    assert response.status_code == 200, response.text
    by_id = {item["component_id"]: item for item in response.json()["components"]}

    assert by_id["batch-ok-1"]["status"] == "ok"
    assert (
        by_id["batch-ok-1"]["procurement_decision"]["status"] == "automatic_recommended"
    )
    assert by_id["batch-ok-2"]["status"] == "ok"
    assert by_id["batch-broken"]["status"] == "error"
    assert by_id["batch-broken"]["error_code"] == "duplicate_offer_key"
    assert by_id["batch-broken"]["candidates"] is None
    assert by_id["batch-broken"]["procurement_decision"] is None

    # 결정론 — 같은 입력을 다시 보내도 같은 결과(엔진은 상태를 갖지 않는다).
    replay = client.post(
        "/supplier-search/procurement/reevaluate-batch", json=batch_payload
    )
    assert replay.json() == response.json()


def test_procurement_reevaluation_batch_api_rejects_oversized_batch(tmp_path):
    client = _client(tmp_path)
    base = _procurement_request()
    components = [
        {
            "component_id": f"batch-component-{index}",
            "candidates": base["candidates"],
            "required_quantity": base["required_quantity"],
        }
        for index in range(201)
    ]

    response = client.post(
        "/supplier-search/procurement/reevaluate-batch",
        json={
            "contract_version": "supplier-procurement-reevaluation-batch-v1",
            "procurement_policy": base["procurement_policy"],
            "components": components,
        },
    )
    assert response.status_code == 422


def test_procurement_reevaluation_batch_api_rejects_contract_version_mismatch(tmp_path):
    client = _client(tmp_path)
    base = _procurement_request()

    response = client.post(
        "/supplier-search/procurement/reevaluate-batch",
        json={
            "contract_version": "supplier-procurement-reevaluation-v1",  # 단건 계약 버전 — 배치가 아니다
            "procurement_policy": base["procurement_policy"],
            "components": [
                {
                    "component_id": base["component_id"],
                    "candidates": base["candidates"],
                    "required_quantity": base["required_quantity"],
                }
            ],
        },
    )
    assert response.status_code == 422


def test_supplier_search_rejects_conflicting_cache_modes(tmp_path):
    client = _client(tmp_path)
    response = client.post(
        "/jobs/missing/supplier-search/preflight",
        json={"max_calls": 10, "cache_only": True, "reset_cache": True},
    )
    assert response.status_code == 422

    force_live_conflict = client.post(
        "/jobs/missing/supplier-search/preflight",
        json={"max_calls": 10, "cache_only": True, "force_live": True},
    )
    assert force_live_conflict.status_code == 422


def test_supplier_search_force_live_is_valid_and_reads_cache_as_miss(tmp_path):
    client = _client(tmp_path)
    response = client.post(
        "/jobs/missing/supplier-search/preflight",
        json={"max_calls": 10, "force_live": True},
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "job_not_found: missing"

    cache = _LiveReadCache(tmp_path / "supplier-cache.sqlite3")
    lookup = cache.get("supplier", "cached-key", allow_stale=True)
    assert lookup.state == "miss"
    assert lookup.payload is None


def test_supplier_search_accepts_three_thousand_and_rejects_above_limit(tmp_path):
    client = _client(tmp_path)

    accepted = client.post(
        "/jobs/missing/supplier-search/preflight",
        json={"max_calls": 3_000},
    )
    rejected = client.post(
        "/jobs/missing/supplier-search/preflight",
        json={"max_calls": 3_001},
    )

    assert accepted.status_code == 409
    assert accepted.json()["detail"] == "job_not_found: missing"
    assert rejected.status_code == 422


def test_supplier_search_starts_when_preflight_estimate_exceeds_runtime_budget(
    tmp_path, monkeypatch
):
    service = JobService(
        Config(
            data_dir=tmp_path,
            m2v_path="off",
            component_limit=5000,
            max_upload_bytes=30 * 1024 * 1024,
            supplier_max_calls=700,
        )
    )
    job = Job(
        id="budgeted-job",
        engine="smartbom",
        filename="bom.xlsx",
        upload_path=tmp_path / "bom.xlsx",
        status="completed",
        result={"components": [], "sheets": []},
    )
    service._jobs[job.id] = job
    monkeypatch.setattr(
        service,
        "preflight_supplier",
        lambda _job_id, _options: {
            "plan": {
                "estimated_api_calls": 360,
                "job_call_limit": 300,
                "estimated_within_job_limit": False,
            }
        },
    )
    submitted = []
    monkeypatch.setattr(
        service._executor,
        "submit",
        lambda function, *args: submitted.append((function, args)),
    )

    try:
        started = service.submit_supplier(
            job.id,
            SupplierSearchOptions(max_calls=300),
        )
    finally:
        service.shutdown()

    assert started.supplier_status == "running"
    assert started.supplier_options == SupplierSearchOptions(max_calls=300)
    assert started.supplier_preflight["plan"]["estimated_api_calls"] == 360
    assert len(submitted) == 1


def test_supplier_envelope_counts_identity_and_spec_fallback_attempts(tmp_path):
    service = JobService(
        Config(
            data_dir=tmp_path,
            m2v_path="off",
            component_limit=5000,
            max_upload_bytes=30 * 1024 * 1024,
            supplier_max_calls=700,
        )
    )
    initial_query = PlannedQuery(
        component_id="component-1",
        mode=SearchMode.IDENTITY,
        part_number="0603X03L_C",
        keywords="0603X03L_C",
    )
    fallback_query = PlannedQuery(
        component_id="component-1",
        mode=SearchMode.PARAMETRIC,
        part_type="resistor",
        keywords="1k",
    )
    result = BatchSearchResult(
        source_file="bom.xlsx",
        components=[
            ComponentSearchResult(
                component_id="component-1",
                mode=SearchMode.PARAMETRIC,
                status=MatchStatus.SPEC_COMPATIBLE,
                query=fallback_query,
                initial_query=initial_query,
                initial_supplier_results=[
                    SupplierSearchResult(supplier=Supplier.DIGIKEY, api_calls=1)
                ],
                supplier_results=[
                    SupplierSearchResult(supplier=Supplier.DIGIKEY, api_calls=1)
                ],
                api_calls=2,
            )
        ],
        unique_query_count=1,
        api_calls=2,
        cache_hits=0,
        elapsed_ms=10.0,
    )
    job = Job(
        id="job-1",
        engine="smartbom",
        filename="bom.xlsx",
        upload_path=tmp_path / "bom.xlsx",
        status="completed",
        result={"summary": {"processing_ms": 1.0}},
        supplier_preflight={"preflight_elapsed_ms": 2.0, "plan": {}},
    )

    try:
        envelope = service._supplier_envelope(
            job,
            result,
            cache_entries_cleared=0,
            cache_reset_elapsed_ms=0.0,
            search_elapsed_ms=10.0,
        )
    finally:
        service.shutdown()

    digikey = envelope["timing"]["suppliers"]["digikey"]
    assert digikey["request_count"] == 2
    assert digikey["api_calls"] == 2
    component = envelope["search"]["components"][0]
    assert envelope["supplier_search_schema_version"] == "1.10"
    assert envelope["decision_contract_status"] == "current"
    assert envelope["procurement_decision_contract_status"] == "current"
    assert component["initial_query"]["part_number"] == "0603X03L_C"
    assert component["query"]["keywords"] == "1k"
