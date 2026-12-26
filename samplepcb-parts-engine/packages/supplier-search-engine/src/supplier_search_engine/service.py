from __future__ import annotations

import asyncio
import math
import time
from collections.abc import AsyncIterator, Awaitable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from typing import Any, Literal

from .contract import (
    SearchBatchInput,
    SearchComponentInput,
    search_requirement_guidance,
)

from .budget import ApiBudgetManager, QuotaExceeded, SupplierCallBudgetExceeded
from .cache import SQLiteCache, stable_cache_key
from .matcher import (
    CandidateMatcher,
    canonical_manufacturer,
    finalize_candidate_decisions,
    infer_supplier_part_type,
)
from .models import (
    BatchSearchResult,
    BatchPreflight,
    CatalogCandidateEvaluationBatchRequest,
    CatalogCandidateEvaluationBatchResult,
    CatalogCandidateEvaluationResult,
    CandidateMatch,
    ComponentProcurementDecision,
    ComponentSearchTrace,
    ComponentSearchTraceAttempt,
    ComponentSearchResult,
    InputCorrection,
    LifecycleState,
    MatchRelation,
    MatchStatus,
    PlannedQuery,
    ProcurementPolicyInput,
    ProcurementUnavailabilityReason,
    RawSupplierResponse,
    ReplacementSource,
    SearchMode,
    SearchTraceSource,
    SelectionEligibility,
    SelectionRecommendation,
    CatalogSupplier,
    Supplier,
    SupplierIdentity,
    SupplierProduct,
    SupplierSearchTraceAttempt,
    SupplierSearchResult,
    bounded_search_trace_query,
)
from .normalization import compact_mpn
from .planner import QueryPlanner
from .preflight import PreflightAnalyzer
from .procurement import ProcurementReevaluationError, apply_procurement_decisions
from .request_cache import supplier_cache_coordinates
from .routing import suppliers_for_query
from .settings import Settings
from .singleflight import AsyncSingleFlight
from .suppliers import DigiKeyClient, MouserClient, SupplierClient, UniKeyICClient
from .suppliers.digikey import SUBSTITUTE_DETAILS_STRATEGY, SUBSTITUTION_STRATEGY


# These are post-match shortlist limits, not supplier response-size limits.
# Search traces intentionally retain each upstream attempt's response count so
# operators can distinguish API payload size from the final candidate groups.
_CANDIDATE_GROUP_LIMIT_PER_SUPPLIER = 3
_PRICE_GROUP_LIMIT_PER_SUPPLIER = 2

# 후보 정렬의 소스 성향 — 기술 판정·조달 판정이 **완전히 같을 때만** 순서를 가른다.
# 실공급사(가격·재고가 확인된 응답) 0, 로컬 카탈로그 1, 협력사 보유 부품 2.
# 협력사 값은 "갖고 있다"는 주장일 뿐이라 동률이면 뒤에 세운다. 공급사 문자열 알파벳순에
# 맡기면 'partner' 가 'unikeyic' 보다 앞서므로 명시 키가 필요하다.
_SOURCE_RANK_OTHER = 1


def _source_rank(supplier: SupplierIdentity) -> int:
    if isinstance(supplier, Supplier):
        return 0
    if supplier == CatalogSupplier.PARTNER:
        return 2
    return _SOURCE_RANK_OTHER


def normalize_local_product_key(value: object) -> str:
    """로컬 소스 주입 키 — sp-node `normalizeMpn`(NFKC·대문자·영숫자)과 같은 규칙."""
    return compact_mpn(value)


def _local_products_for(
    local_products: Mapping[str, list[SupplierProduct]],
    query: PlannedQuery,
) -> tuple[SupplierProduct, ...]:
    """이 질의의 검색 정체성에 걸린 로컬 후보를 고른다.

    품번이 없는(파라메트릭) 질의에는 주입하지 않는다 — 협력사 원장은 exact 품번
    조회로만 매칭한다(스펙 호환 판정을 협력사 주장에 기대지 않는다).
    """
    if not local_products or query.part_number is None:
        return ()
    key = normalize_local_product_key(query.part_number)
    if key == "":
        return ()
    return tuple(local_products.get(key, ()))


class JobBudgetExceeded(SupplierCallBudgetExceeded):
    pass


@dataclass(slots=True)
class _JobCallBudget:
    maximum: int
    persistent_budget: ApiBudgetManager
    used: int = 0
    _lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    async def reserve(self, supplier: Supplier) -> None:
        async with self._lock:
            if self.used >= self.maximum:
                raise JobBudgetExceeded(f"job API call limit ({self.maximum}) exhausted")
            # This transaction is deliberately inside the same lock: a rejected
            # supplier quota must not consume the per-job allowance.
            self.persistent_budget.reserve(supplier)
            self.used += 1


class SearchService:
    """Cache-first supplier orchestration and deterministic local verification."""

    def __init__(
        self,
        settings: Settings,
        *,
        clients: list[SupplierClient] | None = None,
        cache: SQLiteCache | None = None,
        budget: ApiBudgetManager | None = None,
        allowed_suppliers: set[Supplier] | None = None,
    ) -> None:
        self.settings = settings
        self.cache = cache or SQLiteCache(settings.cache_path)
        self.budget = budget or ApiBudgetManager(settings.cache_path, settings.quotas)
        self.planner = QueryPlanner()
        self.matcher = CandidateMatcher()
        self.singleflight = AsyncSingleFlight()
        self.allowed_suppliers = (
            None if allowed_suppliers is None else set(allowed_suppliers)
        )
        supplied_clients = clients if clients is not None else self._default_clients(settings)
        if allowed_suppliers is not None:
            supplied_clients = [
                client for client in supplied_clients
                if client.supplier in allowed_suppliers
            ]
        self.clients = {client.supplier: client for client in supplied_clients}
        concurrency = {
            Supplier.DIGIKEY: settings.digikey_concurrency,
            Supplier.MOUSER: settings.mouser_concurrency,
            Supplier.UNIKEYIC: settings.unikeyic_concurrency,
        }
        self._semaphores = {
            supplier: asyncio.Semaphore(
                max(1, concurrency.get(supplier) or settings.supplier_concurrency)
            )
            for supplier in self.clients
        }
        digikey_concurrency = max(
            1,
            concurrency[Supplier.DIGIKEY] or settings.supplier_concurrency,
        )
        default_identity_concurrency = max(1, digikey_concurrency // 2)
        self._digikey_lane_semaphores = {
            SearchMode.IDENTITY: asyncio.Semaphore(
                settings.digikey_identity_concurrency or default_identity_concurrency
            ),
            SearchMode.PARAMETRIC: asyncio.Semaphore(
                settings.digikey_parametric_concurrency
                or max(1, digikey_concurrency - default_identity_concurrency)
            ),
        }

    @staticmethod
    def _default_clients(settings: Settings) -> list[SupplierClient]:
        return [
            DigiKeyClient(
                client_id=settings.digikey_client_id,
                client_secret=settings.digikey_client_secret,
                account_id=settings.digikey_account_id,
                base_url=settings.digikey_base_url,
                token_url=settings.digikey_token_url,
                timeout_seconds=settings.request_timeout_seconds,
            ),
            MouserClient(
                api_key=settings.mouser_api_key,
                base_url=settings.mouser_base_url,
                timeout_seconds=settings.request_timeout_seconds,
            ),
            UniKeyICClient(
                api_key=settings.unikeyic_api_key,
                base_url=settings.unikeyic_base_url,
                timeout_seconds=settings.request_timeout_seconds,
            ),
        ]

    async def close(self) -> None:
        await asyncio.gather(*(client.close() for client in self.clients.values()))

    async def __aenter__(self) -> "SearchService":
        return self

    async def __aexit__(self, *_args: object) -> None:
        await self.close()

    def evaluate_catalog_batch(
        self,
        request: CatalogCandidateEvaluationBatchRequest,
    ) -> CatalogCandidateEvaluationBatchResult:
        """Evaluate caller-supplied catalog products without supplier calls.

        sp-node owns the local DB lookup, while technical matching and
        procurement decisions remain in this engine.  Local catalog records
        can establish an exact part identity, but malformed caller commercial
        data is always discarded and can never become a priced supplier offer.
        """

        results: list[CatalogCandidateEvaluationResult] = []
        for item in request.items:
            query = item.query
            candidates = [
                self.matcher.evaluate(
                    query,
                    product.model_copy(
                        update={
                            "offers": [
                                offer.model_copy(
                                    update={
                                        "stock": None,
                                        "moq": None,
                                        "order_multiple": None,
                                        "price_breaks": [],
                                        "procurement_decision": None,
                                    },
                                    deep=True,
                                )
                                for offer in product.offers
                            ]
                        },
                        deep=True,
                    ),
                )
                for product in item.products
            ]
            candidates = finalize_candidate_decisions(query, candidates)
            candidates = self._add_corroboration(candidates)
            candidates = self._assign_technical_review_ranks(query, candidates)
            candidates = self._assign_selection_recommendations(candidates, query)
            candidates, procurement_decision = apply_procurement_decisions(
                query,
                candidates,
                request.procurement_policy,
            )
            candidates, omitted_candidate_count = (
                self._retain_supplier_candidate_groups(
                    query,
                    candidates,
                    procurement_decision,
                )
            )
            candidates.sort(key=self._candidate_sort_key)
            ingested_rc_selected = (
                procurement_decision.status == "catalog_selected"
                and any(
                    candidate.product.catalog_metadata is not None
                    and candidate.product.catalog_metadata.ingested_rc_minimum is True
                    for candidate in candidates
                )
            )
            warnings = [
                (
                    "저장된 저항·캐패시터 후보를 값과 패키지 기준으로 선정했습니다. "
                    "재고·가격이 필요하면 외부 공급사를 추가 검색해야 합니다."
                    if ingested_rc_selected
                    else "검증된 SamplePCB 카탈로그 후보는 부품으로 선정하며 "
                    "재고 확인·가격 문의가 필요합니다."
                    if procurement_decision.status == "catalog_selected"
                    else "저장된 부품 후보를 엔진 기술·조달 정책으로 평가했습니다."
                )
            ]
            if omitted_candidate_count:
                warnings.append(
                    self._candidate_limit_warning(
                        omitted_candidate_count,
                        price_aware=False,
                    )
                )
            results.append(
                CatalogCandidateEvaluationResult(
                    component_id=query.component_id,
                    status=(
                        candidates[0].status
                        if candidates
                        else MatchStatus.NOT_FOUND
                    ),
                    candidates=candidates,
                    procurement_decision=procurement_decision,
                    warnings=warnings,
                )
            )
        return CatalogCandidateEvaluationBatchResult(items=results)

    async def search_batch(self, batch: SearchBatchInput) -> BatchSearchResult:
        started = time.perf_counter()
        plan_sets = [self.planner.plan_variants(component) for component in batch.components]
        flattened_plans = [plan for plans in plan_sets for plan in plans]
        groups: dict[str, list[tuple[int, int, PlannedQuery]]] = {}
        for index, plans in enumerate(plan_sets):
            for branch_index, plan in enumerate(plans):
                key = stable_cache_key(
                    {
                        "supplier_query": plan.cache_payload(),
                        "procurement_disposition": plan.procurement_disposition.value,
                        "quantity_resolution": plan.quantity_resolution.value,
                        "disposition_reason_codes": plan.disposition_reason_codes,
                        "input_source_conflicts": plan.input_source_conflicts,
                        "input_branch_id": plan.input_branch_id,
                        "input_branch_field": plan.input_branch_field,
                        "branch_limit_exceeded": plan.branch_limit_exceeded,
                    }
                )
                groups.setdefault(key, []).append((index, branch_index, plan))

        job_budget = _JobCallBudget(self.settings.max_api_calls_per_job, self.budget)
        mouser_prefetch_queries = self._mouser_prefetch_queries(flattened_plans)
        mouser_prefetch_barriers = {
            cache_key: asyncio.get_running_loop().create_future()
            for cache_key in mouser_prefetch_queries
        }
        mouser_prefetch = asyncio.create_task(
            self._prefetch_mouser_exact(
                list(mouser_prefetch_queries.values()),
                job_budget,
                barriers=mouser_prefetch_barriers,
            )
        )
        tasks: dict[str, asyncio.Task[ComponentSearchResult]] = {}
        for key, items in groups.items():
            query = items[0][2]
            mouser_barrier = self._mouser_prefetch_barrier(
                query,
                mouser_prefetch_barriers,
            )
            tasks[key] = asyncio.create_task(
                self.search_component(
                    query,
                    procurement_policy=batch.procurement_policy,
                    job_budget=job_budget,
                    supplier_barriers=(
                        {Supplier.MOUSER: mouser_barrier}
                        if mouser_barrier is not None
                        else None
                    ),
                    # 그룹은 검색 정체성이 같은 component 묶음이므로 로컬 소스도 같다.
                    local_products=_local_products_for(batch.local_products, query),
                )
            )
        all_tasks = set(tasks.values()) | {mouser_prefetch}
        done, pending = await asyncio.wait(
            all_tasks,
            timeout=self.settings.job_timeout_seconds,
        )
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

        timed_out_queries = {
            key: groups[key][0][2]
            for key, task in tasks.items()
            if task not in done or task.cancelled()
        }
        cached_timeout_results = await self._recover_timed_out_results_from_cache(
            timed_out_queries,
            procurement_policy=batch.procurement_policy,
        )

        unique_results: dict[str, ComponentSearchResult] = {}
        for key, task in tasks.items():
            query = groups[key][0][2]
            if task not in done or task.cancelled():
                cached_result = cached_timeout_results.get(key)
                if cached_result is not None:
                    unique_results[key] = self._compact_component_result(cached_result)
                    continue
                unique_results[key] = self._batch_failure_result(
                    query,
                    procurement_policy=batch.procurement_policy,
                    error_type="job_timeout",
                    message=(
                        f"공급사 검색이 작업 시간 상한 "
                        f"{self.settings.job_timeout_seconds:g}초를 초과했습니다."
                    ),
                )
                continue
            try:
                unique_results[key] = self._compact_component_result(task.result())
            except Exception as exc:  # Batch isolation: preserve every component row.
                unique_results[key] = self._batch_failure_result(
                    query,
                    procurement_policy=batch.procurement_policy,
                    error_type=self._batch_error_type(exc),
                    message="공급사 검색 작업을 완료하지 못했습니다.",
                )

        prefetched_requests = 0
        if mouser_prefetch in done and not mouser_prefetch.cancelled():
            try:
                prefetched_requests = mouser_prefetch.result()
            except Exception:
                prefetched_requests = 0

        branch_results: dict[
            int, list[tuple[int, PlannedQuery, ComponentSearchResult]]
        ] = {index: [] for index in range(len(plan_sets))}
        for key, items in groups.items():
            result = unique_results[key]
            for offset, (index, branch_index, plan) in enumerate(items):
                source_component = batch.components[index]
                warnings = list(result.warnings)
                api_calls = result.api_calls
                final_query = (
                    result.query.model_copy(
                        update={"component_id": plan.component_id},
                        deep=True,
                    )
                    if result.query is not None
                    else plan
                )
                initial_query = (
                    result.initial_query.model_copy(
                        update={"component_id": plan.component_id},
                        deep=True,
                    )
                    if result.initial_query is not None
                    else None
                )
                if offset:
                    warnings.append("동일 검색 조건을 배치 내에서 병합해 공급사 호출을 재사용했습니다.")
                    api_calls = 0
                search_trace = result.search_trace
                if offset and search_trace is not None:
                    search_trace = search_trace.model_copy(
                        update={
                            "attempts": [
                                attempt.model_copy(
                                    update={"source": "batch_reuse", "api_calls": 0},
                                    deep=True,
                                )
                                for attempt in search_trace.attempts
                            ]
                        },
                        deep=True,
                    )
                remapped = result.model_copy(
                    update={
                        "component_id": plan.component_id,
                        "search_disposition": plan.search_disposition,
                        "procurement_disposition": plan.procurement_disposition,
                        "disposition_reason_codes": plan.disposition_reason_codes,
                        "quantity_resolution": plan.quantity_resolution,
                        "reference_designators": source_component.reference_designators,
                        "source_rows_1based": source_component.source_rows_1based,
                        "requirement_guidance": search_requirement_guidance(
                            source_component,
                            final_query,
                        ),
                        "query": final_query,
                        "initial_query": initial_query,
                        "search_trace": search_trace,
                        "api_calls": api_calls,
                        "warnings": warnings,
                    },
                    deep=True,
                )
                branch_results[index].append((branch_index, plan, remapped))

        component_results: list[ComponentSearchResult] = []
        for index, plans in enumerate(plan_sets):
            ordered = sorted(branch_results[index], key=lambda item: item[0])
            results = [item[2] for item in ordered]
            if len(results) == 1:
                component_results.append(results[0])
            else:
                component_results.append(
                    self._merge_conflict_branch_results(
                        batch.components[index],
                        plans,
                        results,
                        batch.procurement_policy,
                    )
                )

        completed = component_results
        cache_hits = sum(
            1
            for result in unique_results.values()
            for supplier_result in (
                *result.initial_supplier_results,
                *result.supplier_results,
            )
            if supplier_result.cache_state in {"fresh", "stale", "coalesced"}
        )
        return BatchSearchResult(
            procurement_policy=batch.procurement_policy,
            source_file=batch.source_file,
            components=completed,
            unique_query_count=len(groups),
            api_calls=job_budget.used,
            cache_hits=cache_hits,
            prefetched_requests=prefetched_requests,
            elapsed_ms=(time.perf_counter() - started) * 1_000,
        )

    @classmethod
    def _compact_component_result(cls, result: ComponentSearchResult) -> ComponentSearchResult:
        """Drop raw product arrays after retaining the decided candidate shortlist."""
        supplier_results = [
            supplier_result.model_copy(update={"products": []}, deep=False)
            for supplier_result in result.supplier_results
        ]
        initial_supplier_results = [
            supplier_result.model_copy(update={"products": []}, deep=False)
            for supplier_result in result.initial_supplier_results
        ]
        return result.model_copy(
            update={
                "supplier_results": supplier_results,
                "initial_supplier_results": initial_supplier_results,
            },
            deep=False,
        )

    def _merge_conflict_branch_results(
        self,
        component: SearchComponentInput,
        plans: list[PlannedQuery],
        results: list[ComponentSearchResult],
        procurement_policy: ProcurementPolicyInput,
    ) -> ComponentSearchResult:
        """Merge bounded alternative searches without combining their evidence."""

        candidates: list[CandidateMatch] = []
        for result in results:
            for candidate in result.candidates:
                decision = candidate.decision
                recommendation = (
                    SelectionRecommendation.EXCLUDE
                    if decision.selection_eligibility == SelectionEligibility.BLOCKED
                    else SelectionRecommendation.CANDIDATE_ONLY
                )
                candidates.append(
                    candidate.model_copy(
                        update={
                            "decision": decision.model_copy(
                                update={
                                    "selection_recommendation": recommendation,
                                    "review_recommended": False,
                                },
                                deep=True,
                            )
                        },
                        deep=True,
                    )
                )
        candidates, omitted_candidate_count = self._retain_supplier_technical_top_groups(
            plans[0], candidates
        )
        _, procurement_decision = apply_procurement_decisions(
            plans[0], [], procurement_policy
        )
        candidates.sort(key=lambda candidate: self._candidate_sort_key(candidate, plans[0]))
        attempts: list[ComponentSearchTraceAttempt] = []
        for plan, result in zip(plans, results, strict=True):
            if result.search_trace is None:
                continue
            for attempt in result.search_trace.attempts:
                attempts.append(
                    attempt.model_copy(
                        update={
                            "sequence": len(attempts) + 1,
                            "stage": "input_conflict_branch",
                            "input_branch_id": plan.input_branch_id,
                        },
                        deep=True,
                    )
                )
        all_supplier_error = all(
            result.status == MatchStatus.SUPPLIER_ERROR for result in results
        )
        return ComponentSearchResult(
            component_id=component.component_id,
            mode=SearchMode.PARAMETRIC,
            status=(
                MatchStatus.SUPPLIER_ERROR
                if all_supplier_error
                else MatchStatus.INPUT_CONFLICT
            ),
            search_disposition=plans[0].search_disposition,
            procurement_disposition=plans[0].procurement_disposition,
            disposition_reason_codes=plans[0].disposition_reason_codes,
            quantity_resolution=plans[0].quantity_resolution,
            reference_designators=component.reference_designators,
            source_rows_1based=component.source_rows_1based,
            query=plans[0],
            conflict_branch_queries=plans,
            search_trace=ComponentSearchTrace(
                primary_query=bounded_search_trace_query(
                    " | ".join(plan.keywords for plan in plans)
                ),
                attempts=attempts,
            ),
            candidates=candidates,
            input_corrections=[
                correction
                for result in results
                for correction in result.input_corrections
            ],
            supplier_results=[
                supplier_result
                for result in results
                for supplier_result in result.supplier_results
            ],
            procurement_decision=procurement_decision,
            api_calls=sum(result.api_calls for result in results),
            elapsed_ms=sum(result.elapsed_ms for result in results),
            warnings=list(
                dict.fromkeys(
                    [
                        "서로 충돌하는 원본 값의 두 검색 분기를 독립적으로 실행했으며 자동선정은 금지됩니다.",
                        *(warning for result in results for warning in result.warnings),
                        *(
                            [self._candidate_limit_warning(omitted_candidate_count)]
                            if omitted_candidate_count
                            else []
                        ),
                    ]
                )
            ),
            requirement_guidance=results[0].requirement_guidance,
        )

    @staticmethod
    def _batch_error_type(error: Exception) -> str:
        if isinstance(error, ProcurementReevaluationError):
            return f"{type(error).__name__}:{error.code}"[:100]
        return type(error).__name__[:100]

    async def _recover_timed_out_results_from_cache(
        self,
        queries: dict[str, PlannedQuery],
        *,
        procurement_policy: ProcurementPolicyInput,
    ) -> dict[str, ComponentSearchResult]:
        if not queries or not self.settings.stale_if_error:
            return {}
        cache_only_service = SearchService(
            replace(self.settings, cache_only=True),
            clients=list(self.clients.values()),
            cache=self.cache,
            budget=self.budget,
        )

        async def recover(
            key: str,
            query: PlannedQuery,
        ) -> tuple[str, ComponentSearchResult | None]:
            result = await cache_only_service.search_component(
                query,
                procurement_policy=procurement_policy,
            )
            supplier_results = [
                *result.initial_supplier_results,
                *result.supplier_results,
            ]
            if not any(
                supplier_result.cache_state in {"fresh", "stale", "coalesced"}
                for supplier_result in supplier_results
            ):
                return key, None
            return (
                key,
                result.model_copy(
                    update={
                        "warnings": [
                            *result.warnings,
                            (
                                "실시간 공급사 갱신이 작업 시간 상한을 초과해 "
                                "사용 가능한 캐시 결과를 사용했습니다."
                            ),
                        ]
                    },
                    deep=True,
                ),
            )

        recovered = await asyncio.gather(
            *(recover(key, query) for key, query in queries.items())
        )
        return {
            key: result
            for key, result in recovered
            if result is not None
        }

    @staticmethod
    def _batch_failure_result(
        query: PlannedQuery,
        *,
        procurement_policy: ProcurementPolicyInput | None = None,
        error_type: str,
        message: str,
    ) -> ComponentSearchResult:
        _, procurement_decision = apply_procurement_decisions(
            query,
            [],
            procurement_policy or ProcurementPolicyInput(),
        )
        supplier_results = [
            SupplierSearchResult(
                supplier=supplier,
                error_type=error_type,
                error_message=message,
            )
            for supplier in suppliers_for_query(query)
        ]
        try:
            search_trace = SearchService._component_search_trace(
                query, supplier_results
            )
        except Exception:
            # Failure isolation must never fail again because optional
            # observability data cannot be assembled.
            search_trace = None
        return ComponentSearchResult(
            component_id=query.component_id,
            mode=query.mode,
            status=MatchStatus.SUPPLIER_ERROR,
            search_disposition=query.search_disposition,
            procurement_disposition=query.procurement_disposition,
            disposition_reason_codes=query.disposition_reason_codes,
            quantity_resolution=query.quantity_resolution,
            query=query,
            supplier_results=supplier_results,
            procurement_decision=procurement_decision,
            search_trace=search_trace,
            warnings=[message],
        )

    def preflight_batch(self, batch: SearchBatchInput) -> BatchPreflight:
        return PreflightAnalyzer(
            self.settings,
            self.cache,
            self.budget,
            self.clients,
            self.planner,
        ).analyze(batch)

    async def search_component(
        self,
        query: PlannedQuery,
        *,
        procurement_policy: ProcurementPolicyInput | None = None,
        job_budget: _JobCallBudget | None = None,
        supplier_barriers: dict[Supplier, Awaitable[object]] | None = None,
        local_products: Sequence[SupplierProduct] = (),
    ) -> ComponentSearchResult:
        started = time.perf_counter()
        result = await self._search_component_impl(
            query,
            procurement_policy=procurement_policy or ProcurementPolicyInput(),
            job_budget=job_budget,
            supplier_barriers=supplier_barriers,
            local_products=local_products,
        )
        return result.model_copy(
            update={"elapsed_ms": (time.perf_counter() - started) * 1_000},
            deep=True,
        )

    async def _search_component_impl(
        self,
        query: PlannedQuery,
        *,
        procurement_policy: ProcurementPolicyInput,
        job_budget: _JobCallBudget | None = None,
        supplier_barriers: dict[Supplier, Awaitable[object]] | None = None,
        recommendation_block_reason: str | None = None,
        local_products: Sequence[SupplierProduct] = (),
    ) -> ComponentSearchResult:
        if query.mode in {SearchMode.INSUFFICIENT, SearchMode.EXCLUDED}:
            _, procurement_decision = apply_procurement_decisions(
                query, [], procurement_policy
            )
            excluded = query.mode == SearchMode.EXCLUDED
            branch_limited = query.branch_limit_exceeded
            return ComponentSearchResult(
                component_id=query.component_id,
                mode=query.mode,
                status=(
                    MatchStatus.EXCLUDED
                    if excluded
                    else MatchStatus.INPUT_CONFLICT
                    if branch_limited
                    else MatchStatus.INSUFFICIENT_INPUT
                ),
                search_disposition=query.search_disposition,
                procurement_disposition=query.procurement_disposition,
                disposition_reason_codes=query.disposition_reason_codes,
                quantity_resolution=query.quantity_resolution,
                query=query,
                search_trace=self._component_search_trace(query, []),
                procurement_decision=procurement_decision,
                warnings=[
                    "엔진 정책에 따라 공급사 검색 및 구매 판단에서 제외했습니다."
                    if excluded
                    else "입력 충돌 분기 상한을 초과해 일부 분기를 실행하지 않았습니다."
                    if branch_limited
                    else "부품 식별자 또는 검증 가능한 스펙이 부족합니다."
                ],
            )

        budget = job_budget or _JobCallBudget(self.settings.max_api_calls_per_job, self.budget)
        suppliers = suppliers_for_query(query)
        if self.allowed_suppliers is not None:
            suppliers = tuple(
                supplier
                for supplier in suppliers
                if supplier in self.allowed_suppliers
            )
        tasks = [
            self._search_supplier_after_barrier(
                supplier,
                query,
                budget,
                (supplier_barriers or {}).get(supplier),
            )
            for supplier in suppliers
        ]
        supplier_results = await asyncio.gather(*tasks)

        candidates, procurement_decision, pool_omitted_candidate_count = (
            self._evaluate_supplier_candidates(
                query,
                supplier_results,
                procurement_policy,
                recommendation_block_reason=recommendation_block_reason,
                extra_products=local_products,
            )
        )
        procurement_replacement_kind = self._procurement_replacement_kind(
            query,
            candidates,
            procurement_decision,
        )
        stock_shortage_detected = procurement_replacement_kind == "stock"
        if stock_shortage_detected:
            enriched_digikey = await self._enrich_digikey_stock_substitutions(
                query,
                supplier_results,
                budget,
            )
            if enriched_digikey is not None:
                supplier_results = [
                    enriched_digikey
                    if result.supplier == Supplier.DIGIKEY
                    else result
                    for result in supplier_results
                ]
                (
                    candidates,
                    procurement_decision,
                    pool_omitted_candidate_count,
                ) = self._evaluate_supplier_candidates(
                    query,
                    supplier_results,
                    procurement_policy,
                    recommendation_block_reason=recommendation_block_reason,
                    extra_products=local_products,
                )
        candidates, omitted_candidate_count = self._retain_supplier_candidate_groups(
            query,
            candidates,
            procurement_decision,
        )
        omitted_candidate_count += pool_omitted_candidate_count
        candidates.sort(key=self._candidate_sort_key)
        input_corrections = self._input_corrections(query, candidates)

        if candidates:
            status = candidates[0].status
        elif any(result.error_type is None for result in supplier_results):
            status = MatchStatus.NOT_FOUND
        else:
            status = MatchStatus.SUPPLIER_ERROR

        warnings: list[str] = []
        for result in supplier_results:
            if result.cache_state == "stale":
                warnings.append(f"{result.supplier.value}: 만료 캐시를 대체 결과로 사용했습니다.")
            if result.error_type:
                warnings.append(f"{result.supplier.value}: {result.error_type}")
        if omitted_candidate_count:
            warnings.append(
                self._candidate_limit_warning(
                    omitted_candidate_count,
                    price_aware=True,
                )
            )
        primary = ComponentSearchResult(
            component_id=query.component_id,
            mode=query.mode,
            status=status,
            search_disposition=query.search_disposition,
            procurement_disposition=query.procurement_disposition,
            disposition_reason_codes=query.disposition_reason_codes,
            quantity_resolution=query.quantity_resolution,
            query=query,
            search_trace=self._component_search_trace(query, supplier_results),
            candidates=candidates,
            input_corrections=input_corrections,
            supplier_results=supplier_results,
            procurement_decision=procurement_decision,
            api_calls=sum(result.api_calls for result in supplier_results),
            warnings=warnings,
        )
        identity_resolved = any(
            candidate.identity_confidence >= 0.9 for candidate in primary.candidates
        )
        procurement_replacement_fallback = bool(
            procurement_replacement_kind is not None
            and primary.procurement_decision is not None
            and primary.procurement_decision.status == "no_recommendation"
        )
        fallback_query = self.planner.parametric_fallback(query)
        mpn_family_fallback = False
        if fallback_query is None and procurement_replacement_fallback:
            fallback_query = self.planner.mpn_family_fallback(
                query,
                manufacturer=self._replacement_manufacturer(query, primary),
            )
            mpn_family_fallback = fallback_query is not None
        if (
            fallback_query is None
            or primary.status == MatchStatus.SUPPLIER_ERROR
            or (identity_resolved and not procurement_replacement_fallback)
        ):
            return primary

        fallback_block_reason = None
        if (
            not procurement_replacement_fallback
            and fallback_query.part_type is None
            and {
                name
                for name, requirement in fallback_query.requirements.items()
                if requirement.hard and requirement.normalized_value is not None
            }
            <= {"package", "mount_style"}
        ):
            fallback_block_reason = "identity_fallback_without_part_type"
        fallback = await self._search_component_impl(
            fallback_query,
            procurement_policy=procurement_policy,
            job_budget=budget,
            recommendation_block_reason=fallback_block_reason,
            # 로컬 소스는 폴백에도 함께 넘긴다. 협력사 보유 부품은 **가격이 없어서**
            # 조달 판정이 no_offer 가 되고, 그 순간 대체 폴백이 켜지면서 1차 결과를
            # 덮어쓴다 — 아무도 안 가진 품번일수록 협력사만 남는데, 넘기지 않으면
            # 바로 그 자리에서 사라진다(폴백 질의는 품번이 달라 재조회로는 못 찾는다).
            local_products=local_products,
        )
        if procurement_replacement_fallback:
            if mpn_family_fallback:
                procurement_triggered = procurement_replacement_kind == "procurement"
                return self._merge_procurement_replacement_fallback(
                    query,
                    primary,
                    fallback_query,
                    fallback,
                    procurement_policy,
                    replacement_source=ReplacementSource.ENGINE_MPN_FALLBACK,
                    replacement_type=(
                        "MpnFamilyProcurementFallback"
                        if procurement_triggered
                        else "MpnFamilyStockFallback"
                    ),
                    warning=(
                        "원품번에 구매 가능한 조건이 없고 검증 스펙도 부족해 "
                        "원품번 계열에서 관리자 검토용 대체 후보를 검색했습니다."
                        if procurement_triggered
                        else "검증 스펙이 부족해 원품번 계열에서 관리자 검토용 "
                        "대체 후보를 검색했습니다."
                    ),
                    fallback_stage="stock_alternative",
                    family_prefix=fallback_query.part_number,
                    manufacturer=fallback_query.manufacturer,
                    local_products=local_products,
                )
            if procurement_replacement_kind == "procurement":
                return self._merge_procurement_replacement_fallback(
                    query,
                    primary,
                    fallback_query,
                    fallback,
                    procurement_policy,
                    replacement_source=ReplacementSource.ENGINE_PROCUREMENT_FALLBACK,
                    replacement_type="ParametricProcurementFallback",
                    warning=(
                        "원품번에 구매 가능한 가격·재고·주문수량 조건이 없어 "
                        "확정 스펙으로 대체 후보를 다시 검색했습니다."
                    ),
                    local_products=local_products,
                )
            return self._merge_procurement_replacement_fallback(
                query,
                primary,
                fallback_query,
                fallback,
                procurement_policy,
                local_products=local_products,
            )
        return fallback.model_copy(
            update={
                "component_id": query.component_id,
                "initial_query": query,
                "identity_fallback": True,
                "search_trace": self._component_search_trace(
                    query,
                    primary.supplier_results,
                    fallback_query=fallback.query or fallback_query,
                    fallback_results=fallback.supplier_results,
                ),
                "initial_supplier_results": primary.supplier_results,
                "api_calls": primary.api_calls + fallback.api_calls,
                "warnings": list(
                    dict.fromkeys(
                        [
                            *primary.warnings,
                            f"품번 '{query.part_number}'과 일치하는 후보가 없어 "
                            "확정 스펙으로 다시 검색했습니다.",
                            *fallback.warnings,
                        ]
                    )
                ),
            },
            deep=True,
        )

    @staticmethod
    def _replacement_manufacturer(
        query: PlannedQuery,
        primary: ComponentSearchResult,
    ) -> str | None:
        if query.manufacturer:
            return query.manufacturer
        original_mpn = compact_mpn(query.part_number or "")
        for candidate in primary.candidates:
            product = candidate.product
            if (
                compact_mpn(product.manufacturer_part_number) == original_mpn
                and product.manufacturer
            ):
                return product.manufacturer
        return None

    def _evaluate_supplier_candidates(
        self,
        query: PlannedQuery,
        supplier_results: list[SupplierSearchResult],
        procurement_policy: ProcurementPolicyInput,
        *,
        recommendation_block_reason: str | None = None,
        extra_products: Sequence[SupplierProduct] = (),
    ) -> tuple[list[CandidateMatch], ComponentProcurementDecision, int]:
        # extra_products = 호출자가 넣어 준 로컬 소스(협력사 보유 부품). 외부 응답이 아니라
        # supplier_results 에 섞지 않는다 — 호출 수·캐시 상태·trace 를 오염시키지 않기 위해서.
        # 매처·후보 판정·조달 정책은 외부 후보와 **완전히 같은 것을 탄다**(뒤순위는 정렬 키가 낸다).
        candidates = [
            self.matcher.evaluate(query, product)
            for product in (
                *(product for result in supplier_results for product in result.products),
                *extra_products,
            )
        ]
        candidates = finalize_candidate_decisions(query, candidates)
        if query.mode == SearchMode.PARAMETRIC:
            candidates, pool_omitted_candidate_count = (
                self._retain_supplier_technical_top_groups(
                    query,
                    candidates,
                    limit=query.limit,
                )
            )
        else:
            pool_omitted_candidate_count = 0
        candidates = self._add_corroboration(candidates)
        candidates = self._assign_technical_review_ranks(query, candidates)
        candidates = self._assign_selection_recommendations(candidates, query)
        candidates, procurement_decision = apply_procurement_decisions(
            query,
            candidates,
            procurement_policy,
            recommendation_block_reason=recommendation_block_reason,
        )
        return candidates, procurement_decision, pool_omitted_candidate_count

    @staticmethod
    def _procurement_replacement_kind(
        query: PlannedQuery,
        candidates: list[CandidateMatch],
        procurement_decision: ComponentProcurementDecision | None,
    ) -> Literal["stock", "procurement"] | None:
        if (
            query.mode not in {SearchMode.IDENTITY, SearchMode.HYBRID}
            or not query.part_number
            or query.quantity is None
            or procurement_decision is None
            or procurement_decision.status != "no_recommendation"
            or not any(
                candidate.identity_confidence >= 0.9
                and candidate.decision.selection_eligibility
                != SelectionEligibility.BLOCKED
                for candidate in candidates
            )
        ):
            return None
        reason = procurement_decision.primary_unavailability_reason
        if reason in {
            ProcurementUnavailabilityReason.OUT_OF_STOCK,
            ProcurementUnavailabilityReason.INSUFFICIENT_STOCK,
        }:
            return "stock"
        if reason in {
            ProcurementUnavailabilityReason.PRICE_UNAVAILABLE,
            ProcurementUnavailabilityReason.NO_OFFER,
            ProcurementUnavailabilityReason.OTHER,
        }:
            return "procurement"
        return None

    async def _enrich_digikey_stock_substitutions(
        self,
        query: PlannedQuery,
        supplier_results: list[SupplierSearchResult],
        job_budget: _JobCallBudget,
    ) -> SupplierSearchResult | None:
        if self.settings.cache_only:
            return None
        client = self.clients.get(Supplier.DIGIKEY)
        if not isinstance(client, DigiKeyClient) or not client.configured:
            return None
        current_result = next(
            (
                result
                for result in supplier_results
                if result.supplier == Supplier.DIGIKEY
            ),
            None,
        )
        if current_result is None or any(
            attempt.strategy == SUBSTITUTION_STRATEGY
            for attempt in current_result.search_attempts
        ):
            return None

        namespace, cache_key = supplier_cache_coordinates(client, query)
        lookup = self.cache.get(namespace, cache_key, allow_stale=True)
        if lookup.payload is None:
            return None
        try:
            cached_raw = RawSupplierResponse.model_validate(lookup.payload)
        except Exception:
            self.cache.delete(namespace, cache_key)
            return None
        if not cached_raw.ok or not isinstance(
            (cached_raw.payload or {}).get("Product"),
            dict,
        ):
            return None

        async def execute() -> tuple[RawSupplierResponse, int, str]:
            latest_lookup = self.cache.get(namespace, cache_key, allow_stale=True)
            latest_raw = cached_raw
            latest_state = lookup.state
            if latest_lookup.payload is not None:
                try:
                    latest_raw = RawSupplierResponse.model_validate(
                        latest_lookup.payload
                    )
                    latest_state = latest_lookup.state
                except Exception:
                    self.cache.delete(namespace, cache_key)
            if any(
                attempt.strategy == SUBSTITUTION_STRATEGY
                for attempt in latest_raw.request_trace
            ):
                return latest_raw, 0, latest_state

            call_count = 0

            async def reserve_call() -> None:
                nonlocal call_count
                await job_budget.reserve(Supplier.DIGIKEY)
                call_count += 1

            started = time.perf_counter()
            try:
                async with self._supplier_slot(Supplier.DIGIKEY, query):
                    enriched = await client.enrich_stock_substitutions(
                        latest_raw,
                        query,
                        reserve_call=reserve_call,
                    )
            except (QuotaExceeded, JobBudgetExceeded):
                return latest_raw, call_count, latest_state
            completed_substitution_attempt = any(
                attempt.strategy == SUBSTITUTION_STRATEGY
                and attempt.outcome in {"results", "empty"}
                for attempt in enriched.request_trace
            )
            if completed_substitution_attempt and latest_state != "stale":
                self.cache.put(
                    namespace,
                    cache_key,
                    enriched.model_dump(mode="json"),
                    ttl_seconds=self._cache_ttl(query, negative=False),
                    stale_ttl_seconds=self.settings.stale_ttl_seconds,
                )
            return (
                enriched.model_copy(
                    update={
                        "latency_ms": max(
                            enriched.latency_ms,
                            (time.perf_counter() - started) * 1_000,
                        )
                    }
                ),
                call_count,
                "miss",
            )

        enrichment_started = time.perf_counter()
        (enriched_raw, call_count, cache_state), joined = await self.singleflight.run(
            f"{namespace}:{cache_key}:stock-substitutions",
            execute,
        )
        enrichment_elapsed_ms = (time.perf_counter() - enrichment_started) * 1_000
        substitution_traces = [
            attempt
            for attempt in enriched_raw.request_trace
            if attempt.strategy
            in {SUBSTITUTION_STRATEGY, SUBSTITUTE_DETAILS_STRATEGY}
        ]
        if not substitution_traces:
            return None
        if joined:
            call_count = 0
            cache_state = "coalesced"

        replacement_payload = {
            "ReplacementProducts": list(
                (enriched_raw.payload or {}).get("ReplacementProducts") or []
            )
        }
        delta_raw = RawSupplierResponse(
            supplier=Supplier.DIGIKEY,
            ok=True,
            status_code=enriched_raw.status_code,
            payload=replacement_payload,
            fetched_at=enriched_raw.fetched_at,
            latency_ms=sum(attempt.elapsed_ms for attempt in substitution_traces),
            http_attempt_count=sum(
                attempt.http_attempt_count for attempt in substitution_traces
            ),
            request_trace=substitution_traces,
        )
        delta_result = self._result_from_raw(
            client,
            delta_raw,
            query,
            cache_state=cache_state,
            cache_age_seconds=0.0,
            api_calls=call_count,
        )
        products = client.normalize(enriched_raw, query)
        return current_result.model_copy(
            update={
                "products": products,
                "cache_state": cache_state if call_count or joined else current_result.cache_state,
                "cache_age_seconds": (
                    0.0 if call_count else current_result.cache_age_seconds
                ),
                "source_latency_ms": enriched_raw.latency_ms,
                "source_fetched_at": enriched_raw.fetched_at,
                "operation_elapsed_ms": (
                    current_result.operation_elapsed_ms
                    + enrichment_elapsed_ms
                ),
                "api_call_performed": (
                    current_result.api_call_performed or call_count > 0
                ),
                "api_calls": current_result.api_calls + call_count,
                "search_attempts": [
                    *current_result.search_attempts,
                    *delta_result.search_attempts,
                ],
            },
            deep=True,
        )

    def _merge_procurement_replacement_fallback(
        self,
        query: PlannedQuery,
        primary: ComponentSearchResult,
        fallback_query: PlannedQuery,
        fallback: ComponentSearchResult,
        procurement_policy: ProcurementPolicyInput,
        *,
        replacement_source: ReplacementSource = ReplacementSource.ENGINE_STOCK_FALLBACK,
        replacement_type: str = "ParametricStockFallback",
        warning: str = (
            "필요 수량을 충족하는 구매 조건이 없어 확정 스펙으로 "
            "대체 후보를 다시 검색했습니다."
        ),
        fallback_stage: Literal["identity_fallback", "stock_alternative"] = (
            "identity_fallback"
        ),
        family_prefix: str | None = None,
        manufacturer: str | None = None,
        local_products: Sequence[SupplierProduct] = (),
    ) -> ComponentSearchResult:
        original_mpn = compact_mpn(query.part_number or "")
        compact_family = compact_mpn(family_prefix or "")
        canonical_family_manufacturer = canonical_manufacturer(manufacturer or "")

        def eligible_product(product: SupplierProduct) -> bool:
            product_mpn = compact_mpn(product.manufacturer_part_number)
            if not product_mpn or product_mpn == original_mpn:
                return False
            if compact_family and not product_mpn.startswith(compact_family):
                return False
            if canonical_family_manufacturer and canonical_manufacturer(
                product.manufacturer or ""
            ) != canonical_family_manufacturer:
                return False
            return True

        tagged_fallback_results: list[SupplierSearchResult] = []
        for result in fallback.supplier_results:
            products = [
                product.model_copy(
                    update={
                        "replacement_for_mpn": query.part_number,
                        "replacement_source": replacement_source,
                        "replacement_type": replacement_type,
                    },
                    deep=True,
                )
                for product in result.products
                if eligible_product(product)
            ]
            tagged_fallback_results.append(
                result.model_copy(update={"products": products}, deep=True)
            )

        supplier_results = self._merge_supplier_results(
            primary.supplier_results,
            tagged_fallback_results,
        )
        candidates, procurement_decision, pool_omitted_candidate_count = (
            self._evaluate_supplier_candidates(
                query,
                supplier_results,
                procurement_policy,
                # 로컬 소스는 supplier_results 밖에 산다. 여기서 다시 안 태우면 1차에서
                # 잡혔던 협력사 보유 후보가 대체 검색을 거치며 통째로 사라진다 —
                # 그리고 대체 검색은 **구매 조건이 없을 때** 켜지므로, 가격을 만들지 않는
                # 협력사 후보는 늘 이 경로를 지난다(즉 항상 사라진다).
                extra_products=local_products,
            )
        )
        candidates, omitted_candidate_count = self._retain_supplier_candidate_groups(
            query,
            candidates,
            procurement_decision,
        )
        omitted_candidate_count += pool_omitted_candidate_count
        candidates.sort(key=self._candidate_sort_key)
        if candidates:
            status = candidates[0].status
        elif any(result.error_type is None for result in supplier_results):
            status = MatchStatus.NOT_FOUND
        else:
            status = MatchStatus.SUPPLIER_ERROR

        warnings = list(
            dict.fromkeys(
                [
                    *primary.warnings,
                    warning,
                    *fallback.warnings,
                ]
            )
        )
        if omitted_candidate_count:
            limit_warning = self._candidate_limit_warning(
                omitted_candidate_count,
                price_aware=True,
            )
            if limit_warning not in warnings:
                warnings.append(limit_warning)
        return primary.model_copy(
            update={
                "status": status,
                "query": query,
                "search_trace": self._component_search_trace(
                    query,
                    primary.supplier_results,
                    fallback_query=fallback_query,
                    fallback_results=fallback.supplier_results,
                    fallback_stage=fallback_stage,
                ),
                "candidates": candidates,
                "input_corrections": self._input_corrections(query, candidates),
                "supplier_results": supplier_results,
                "procurement_decision": procurement_decision,
                "api_calls": primary.api_calls + fallback.api_calls,
                "elapsed_ms": primary.elapsed_ms + fallback.elapsed_ms,
                "warnings": list(dict.fromkeys(warnings)),
            },
            deep=True,
        )

    @staticmethod
    def _merge_supplier_results(
        primary_results: list[SupplierSearchResult],
        fallback_results: list[SupplierSearchResult],
    ) -> list[SupplierSearchResult]:
        merged: dict[Supplier, SupplierSearchResult] = {
            result.supplier: result for result in primary_results
        }
        order = [result.supplier for result in primary_results]
        for fallback in fallback_results:
            current = merged.get(fallback.supplier)
            if current is None:
                merged[fallback.supplier] = fallback
                order.append(fallback.supplier)
                continue
            products = [*current.products, *fallback.products]
            api_calls = current.api_calls + fallback.api_calls
            if api_calls > 0:
                cache_state = "miss"
            elif "stale" in {current.cache_state, fallback.cache_state}:
                cache_state = "stale"
            elif "coalesced" in {current.cache_state, fallback.cache_state}:
                cache_state = "coalesced"
            elif current.cache_state == fallback.cache_state == "fresh":
                cache_state = "fresh"
            else:
                cache_state = current.cache_state
            fetched_at_values = [
                value
                for value in (current.source_fetched_at, fallback.source_fetched_at)
                if value is not None
            ]
            latency_values = [
                value
                for value in (current.source_latency_ms, fallback.source_latency_ms)
                if value is not None
            ]
            age_values = [
                value
                for value in (current.cache_age_seconds, fallback.cache_age_seconds)
                if value is not None
            ]
            merged[fallback.supplier] = current.model_copy(
                update={
                    "products": products,
                    "error_type": None if products else fallback.error_type or current.error_type,
                    "error_message": (
                        None if products else fallback.error_message or current.error_message
                    ),
                    "cache_state": cache_state,
                    "cache_age_seconds": max(age_values) if age_values else None,
                    "source_latency_ms": sum(latency_values) if latency_values else None,
                    "source_fetched_at": max(fetched_at_values) if fetched_at_values else None,
                    "operation_elapsed_ms": (
                        current.operation_elapsed_ms + fallback.operation_elapsed_ms
                    ),
                    "api_call_performed": (
                        current.api_call_performed or fallback.api_call_performed
                    ),
                    "api_calls": api_calls,
                    "search_attempts": [
                        *current.search_attempts,
                        *fallback.search_attempts,
                    ],
                },
                deep=True,
            )
        return [merged[supplier] for supplier in order]

    @staticmethod
    def _query_text(query: PlannedQuery) -> str:
        return bounded_search_trace_query(
            (query.part_number or query.keywords or "").strip()
        )

    @staticmethod
    def _planned_strategy(query: PlannedQuery) -> str:
        if query.mode == SearchMode.IDENTITY:
            return "identity"
        if query.mode == SearchMode.HYBRID:
            return "hybrid"
        if query.mode == SearchMode.PARAMETRIC:
            return "parametric"
        if query.mode == SearchMode.EXCLUDED:
            return "excluded"
        return "insufficient"

    @staticmethod
    def _trace_source(result: SupplierSearchResult) -> SearchTraceSource:
        if result.cache_state == "fresh":
            if any(
                attempt.strategy == "identity_batch_exact"
                for attempt in result.search_attempts
            ):
                return "prefetch_cache"
            return "fresh_cache"
        if result.cache_state == "stale":
            return "stale_cache"
        if result.cache_state == "coalesced":
            return "coalesced"
        return "live_api" if result.api_calls > 0 else "not_executed"

    @classmethod
    def _component_search_trace(
        cls,
        primary_query: PlannedQuery,
        primary_results: list[SupplierSearchResult],
        *,
        fallback_query: PlannedQuery | None = None,
        fallback_results: list[SupplierSearchResult] | None = None,
        fallback_stage: Literal["identity_fallback", "stock_alternative"] = (
            "identity_fallback"
        ),
    ) -> ComponentSearchTrace:
        staged = (
            ("primary", primary_query, primary_results),
            (
                fallback_stage,
                fallback_query,
                fallback_results or [],
            ),
        )
        attempts: list[ComponentSearchTraceAttempt] = []
        for stage, query, results in staged:
            if query is None:
                continue
            for result in results:
                supplier_attempts = result.search_attempts
                if not supplier_attempts:
                    error_type = result.error_type
                    outcome = (
                        "budget_exhausted"
                        if error_type in {
                            "job_call_limit_exhausted",
                            "quota_exhausted",
                        }
                        else "skipped"
                        if error_type in {
                            "cache_miss",
                            "client_unavailable",
                            "not_configured",
                            "unsupported_search_mode",
                        }
                        else "error"
                        if error_type is not None
                        else "results"
                        if result.products
                        else "empty"
                    )
                    supplier_attempts = [
                        SupplierSearchTraceAttempt(
                            supplier=result.supplier,
                            strategy=cls._planned_strategy(query),
                            query=cls._query_text(query),
                            source=cls._trace_source(result),
                            outcome=outcome,
                            result_count=len(result.products),
                            api_calls=result.api_calls,
                            http_attempt_count=result.api_calls,
                            elapsed_ms=result.operation_elapsed_ms,
                            error_type=error_type,
                        )
                    ]
                for attempt in supplier_attempts:
                    attempts.append(
                        ComponentSearchTraceAttempt(
                            **attempt.model_dump(),
                            sequence=len(attempts) + 1,
                            stage=stage,
                        )
                    )
        return ComponentSearchTrace(
            primary_query=cls._query_text(primary_query),
            fallback_query=(
                cls._query_text(fallback_query) if fallback_query is not None else None
            ),
            fallback_used=fallback_query is not None,
            attempts=attempts,
        )

    async def _search_supplier_after_barrier(
        self,
        supplier: Supplier,
        query: PlannedQuery,
        job_budget: _JobCallBudget,
        barrier: Awaitable[object] | None,
    ) -> SupplierSearchResult:
        if barrier is not None:
            await asyncio.shield(barrier)
        return await self._search_supplier(supplier, query, job_budget)

    def _mouser_prefetch_queries(
        self,
        plans: list[PlannedQuery],
    ) -> dict[str, PlannedQuery]:
        client = self.clients.get(Supplier.MOUSER)
        if (
            not isinstance(client, MouserClient)
            or not client.configured
            or self.settings.cache_only
        ):
            return {}
        unique: dict[str, PlannedQuery] = {}
        for query in plans:
            if query.mode != SearchMode.IDENTITY or not query.part_number:
                continue
            namespace, cache_key = supplier_cache_coordinates(client, query)
            if self._cached_result(
                client,
                query,
                namespace,
                cache_key,
                allow_stale=False,
            ) is not None:
                continue
            unique.setdefault(cache_key, query)
        return unique if len(unique) >= 2 else {}

    def _mouser_prefetch_barrier(
        self,
        query: PlannedQuery,
        barriers: dict[str, asyncio.Future[None]],
    ) -> asyncio.Future[None] | None:
        client = self.clients.get(Supplier.MOUSER)
        if (
            not isinstance(client, MouserClient)
            or query.mode != SearchMode.IDENTITY
            or not query.part_number
        ):
            return None
        _, cache_key = supplier_cache_coordinates(client, query)
        return barriers.get(cache_key)

    async def _prefetch_mouser_exact(
        self,
        queries: list[PlannedQuery],
        job_budget: _JobCallBudget,
        *,
        barriers: dict[str, asyncio.Future[None]],
    ) -> int:
        client = self.clients.get(Supplier.MOUSER)
        if not isinstance(client, MouserClient) or not queries:
            return 0

        def release(query: PlannedQuery) -> None:
            _, cache_key = supplier_cache_coordinates(client, query)
            barrier = barriers.get(cache_key)
            if barrier is not None and not barrier.done():
                barrier.set_result(None)

        async def reserve_call() -> None:
            await job_budget.reserve(Supplier.MOUSER)

        async def store(query: PlannedQuery, raw: RawSupplierResponse) -> bool:
            if not raw.ok:
                return False
            namespace, cache_key = supplier_cache_coordinates(client, query)
            result = self._result_from_raw(
                client,
                raw,
                query,
                cache_state="miss",
                cache_age_seconds=0.0,
                api_calls=0,
            )
            if result.error_type is not None:
                return False
            self.cache.put(
                namespace,
                cache_key,
                raw.model_dump(mode="json"),
                ttl_seconds=self._cache_ttl(query, negative=not result.products),
                stale_ttl_seconds=self.settings.stale_ttl_seconds,
            )
            return True

        async def fallback(
            query: PlannedQuery,
            exact: RawSupplierResponse,
        ) -> int:
            try:
                try:
                    async with self._semaphores[Supplier.MOUSER]:
                        raw = await client.fetch_keyword(
                            query,
                            reserve_call=reserve_call,
                            strategy="identity_keyword",
                            fallback_reason="batch_exact_no_result",
                        )
                except (QuotaExceeded, JobBudgetExceeded):
                    return 0
                raw = raw.model_copy(
                    update={
                        "latency_ms": exact.latency_ms + raw.latency_ms,
                        "http_attempt_count": (
                            exact.http_attempt_count + raw.http_attempt_count
                        ),
                        "request_trace": [*exact.request_trace, *raw.request_trace],
                    },
                    deep=True,
                )
                return int(await store(query, raw))
            finally:
                release(query)

        async def fetch_chunk(chunk: list[PlannedQuery]) -> int:
            try:
                try:
                    async with self._semaphores[Supplier.MOUSER]:
                        raw = await client.fetch_exact_batch(
                            chunk,
                            reserve_call=reserve_call,
                        )
                except (QuotaExceeded, JobBudgetExceeded):
                    return 0
                if not raw.ok:
                    return 0
                stored = 0
                missing: list[tuple[PlannedQuery, RawSupplierResponse]] = []
                for query in chunk:
                    filtered = client.exact_batch_result(raw, query)
                    if client.normalize(filtered, query):
                        async with self._semaphores[Supplier.MOUSER]:
                            enriched = await client.enrich_suggested_replacement(
                                query,
                                filtered,
                                reserve_call=reserve_call,
                            )
                        stored += int(await store(query, enriched))
                        release(query)
                    else:
                        missing.append((query, filtered))
                if missing:
                    stored += sum(
                        await asyncio.gather(
                            *(fallback(query, exact) for query, exact in missing)
                        )
                    )
                return stored
            finally:
                for query in chunk:
                    release(query)

        chunks = [queries[index : index + 10] for index in range(0, len(queries), 10)]
        try:
            return sum(await asyncio.gather(*(fetch_chunk(chunk) for chunk in chunks)))
        except Exception:
            # Prefetch is an optimization boundary; normal per-component search remains available.
            return 0
        finally:
            for query in queries:
                release(query)

    async def _search_supplier(
        self,
        supplier: Supplier,
        query: PlannedQuery,
        job_budget: _JobCallBudget,
    ) -> SupplierSearchResult:
        started = time.perf_counter()
        result = await self._search_supplier_impl(supplier, query, job_budget)
        return result.model_copy(
            update={"operation_elapsed_ms": (time.perf_counter() - started) * 1_000},
            deep=True,
        )

    @asynccontextmanager
    async def _supplier_slot(
        self,
        supplier: Supplier,
        query: PlannedQuery,
    ) -> AsyncIterator[None]:
        """Reserve a supplier slot without letting one DigiKey mode starve the other.

        The mode-specific semaphore is deliberately acquired before the global
        DigiKey semaphore. Otherwise queued identity work could occupy every
        global slot while merely waiting for its own lane, recreating the
        head-of-line blocking that the split is intended to remove.
        """

        global_semaphore = self._semaphores[supplier]
        if supplier != Supplier.DIGIKEY:
            async with global_semaphore:
                yield
            return

        lane = (
            SearchMode.IDENTITY
            if query.mode == SearchMode.IDENTITY
            else SearchMode.PARAMETRIC
        )
        async with self._digikey_lane_semaphores[lane]:
            async with global_semaphore:
                yield

    async def _search_supplier_impl(
        self,
        supplier: Supplier,
        query: PlannedQuery,
        job_budget: _JobCallBudget,
    ) -> SupplierSearchResult:
        client = self.clients.get(supplier)
        if client is None:
            return SupplierSearchResult(
                supplier=supplier,
                error_type="client_unavailable",
                error_message="supplier client is unavailable",
            )
        namespace, cache_key = supplier_cache_coordinates(client, query)

        cached = self._cached_result(client, query, namespace, cache_key, allow_stale=False)
        if cached is not None:
            return cached

        async def execute() -> SupplierSearchResult:
            # A second check closes the race between the first lookup and
            # single-flight registration.
            fresh = self._cached_result(client, query, namespace, cache_key, allow_stale=False)
            if fresh is not None:
                return fresh
            stale = self._cached_result(client, query, namespace, cache_key, allow_stale=True)
            if self.settings.cache_only:
                return stale or SupplierSearchResult(
                    supplier=supplier,
                    error_type="cache_miss",
                    error_message="cache-only mode has no usable entry",
                )
            if not client.configured:
                return stale or SupplierSearchResult(
                    supplier=supplier,
                    error_type="not_configured",
                    error_message="supplier credentials are not configured",
                )

            call_count = 0

            async def reserve_call() -> None:
                nonlocal call_count
                await job_budget.reserve(supplier)
                call_count += 1

            try:
                async with self._supplier_slot(supplier, query):
                    raw = await client.fetch(query, reserve_call=reserve_call)
            except (QuotaExceeded, JobBudgetExceeded) as exc:
                error_type = (
                    "job_call_limit_exhausted"
                    if isinstance(exc, JobBudgetExceeded)
                    else "quota_exhausted"
                )
                budget_attempt = SupplierSearchTraceAttempt(
                    supplier=supplier,
                    strategy=self._planned_strategy(query),
                    query=self._query_text(query),
                    source="live_api" if call_count > 0 else "not_executed",
                    outcome="budget_exhausted",
                    api_calls=call_count,
                    http_attempt_count=call_count,
                    fallback_reason="request_budget_exhausted",
                    error_type=error_type,
                )
                if stale is not None:
                    return stale.model_copy(
                        update={
                            "api_call_performed": call_count > 0,
                            "api_calls": call_count,
                            "error_type": error_type,
                            "error_message": str(exc),
                            "search_attempts": [
                                budget_attempt,
                                *stale.search_attempts,
                            ],
                        }
                    )
                return SupplierSearchResult(
                    supplier=supplier,
                    error_type=error_type,
                    error_message=str(exc),
                    api_call_performed=call_count > 0,
                    api_calls=call_count,
                    search_attempts=[budget_attempt],
                )
            except Exception as exc:  # Supplier adapters are isolation boundaries.
                raw = RawSupplierResponse(
                    supplier=supplier,
                    ok=False,
                    error_type=type(exc).__name__,
                    error_message="supplier adapter failed",
                )

            if raw.ok:
                result = self._result_from_raw(
                    client,
                    raw,
                    query,
                    cache_state="miss",
                    cache_age_seconds=0.0,
                    api_calls=call_count,
                )
                if result.error_type is None:
                    ttl = self._cache_ttl(query, negative=not result.products)
                    self.cache.put(
                        namespace,
                        cache_key,
                        raw.model_dump(mode="json"),
                        ttl_seconds=ttl,
                        stale_ttl_seconds=self.settings.stale_ttl_seconds,
                    )
                return result
            if stale is not None and self.settings.stale_if_error:
                failed = self._result_from_raw(
                    client,
                    raw,
                    query,
                    cache_state="miss",
                    cache_age_seconds=0.0,
                    api_calls=call_count,
                )
                return stale.model_copy(
                    update={
                        "api_call_performed": call_count > 0,
                        "api_calls": call_count,
                        "error_type": raw.error_type,
                        "error_message": raw.error_message,
                        "search_attempts": [
                            *failed.search_attempts,
                            *stale.search_attempts,
                        ],
                    }
                )
            return SupplierSearchResult(
                supplier=supplier,
                error_type=raw.error_type or "supplier_error",
                error_message=raw.error_message,
                source_latency_ms=raw.latency_ms,
                source_fetched_at=raw.fetched_at,
                api_call_performed=call_count > 0,
                api_calls=call_count,
            )

        result, joined = await self.singleflight.run(f"{namespace}:{cache_key}", execute)
        if joined:
            state = "coalesced" if result.cache_state in {"miss", "fresh", "coalesced"} else result.cache_state
            search_attempts = result.search_attempts
            if state == "coalesced":
                search_attempts = [
                    attempt.model_copy(
                        update={"source": "coalesced", "api_calls": 0},
                        deep=True,
                    )
                    for attempt in search_attempts
                ]
            return result.model_copy(
                update={
                    "cache_state": state,
                    "api_call_performed": False,
                    "api_calls": 0,
                    "search_attempts": search_attempts,
                },
                deep=True,
            )
        return result

    def _cached_result(
        self,
        client: SupplierClient,
        query: PlannedQuery,
        namespace: str,
        cache_key: str,
        *,
        allow_stale: bool,
    ) -> SupplierSearchResult | None:
        lookup = self.cache.get(namespace, cache_key, allow_stale=allow_stale)
        if lookup.payload is None:
            return None
        try:
            raw = RawSupplierResponse.model_validate(lookup.payload)
            return self._result_from_raw(
                client,
                raw,
                query,
                cache_state=lookup.state,
                cache_age_seconds=lookup.age_seconds,
                api_calls=0,
            )
        except Exception:
            # Schema-corrupt cache entries are discarded, never trusted.
            self.cache.delete(namespace, cache_key)
            return None

    @staticmethod
    def _result_from_raw(
        client: SupplierClient,
        raw: RawSupplierResponse,
        query: PlannedQuery,
        *,
        cache_state: str,
        cache_age_seconds: float | None,
        api_calls: int,
    ) -> SupplierSearchResult:
        if cache_state == "fresh":
            source = (
                "prefetch_cache"
                if any(
                    attempt.strategy == "identity_batch_exact"
                    for attempt in raw.request_trace
                )
                else "fresh_cache"
            )
        elif cache_state == "stale":
            source = "stale_cache"
        elif cache_state == "coalesced":
            source = "coalesced"
        else:
            source = "live_api" if api_calls > 0 else "not_executed"
        search_attempts = [
            SupplierSearchTraceAttempt(
                supplier=client.supplier,
                strategy=attempt.strategy,
                query=attempt.query,
                source=source,
                outcome=attempt.outcome,
                result_count=attempt.result_count,
                api_calls=(attempt.http_attempt_count if source == "live_api" else 0),
                http_attempt_count=attempt.http_attempt_count,
                elapsed_ms=attempt.elapsed_ms,
                fallback_reason=attempt.fallback_reason,
                error_type=attempt.error_type,
            )
            for attempt in raw.request_trace
        ]
        try:
            products = client.normalize(raw, query)
        except Exception as exc:
            return SupplierSearchResult(
                supplier=client.supplier,
                error_type="normalization_error",
                error_message=type(exc).__name__,
                cache_state=cache_state,
                cache_age_seconds=cache_age_seconds,
                source_latency_ms=raw.latency_ms,
                source_fetched_at=raw.fetched_at,
                api_call_performed=api_calls > 0,
                api_calls=api_calls,
                search_attempts=search_attempts,
            )
        return SupplierSearchResult(
            supplier=client.supplier,
            products=products,
            cache_state=cache_state,
            cache_age_seconds=cache_age_seconds,
            source_latency_ms=raw.latency_ms,
            source_fetched_at=raw.fetched_at,
            api_call_performed=api_calls > 0,
            api_calls=api_calls,
            search_attempts=search_attempts,
        )

    def _cache_ttl(self, query: PlannedQuery, *, negative: bool) -> int:
        if negative:
            return (
                self.settings.negative_exact_ttl_seconds
                if query.mode == SearchMode.IDENTITY
                else self.settings.negative_keyword_ttl_seconds
            )
        return (
            self.settings.raw_cache_ttl_seconds
            if query.mode == SearchMode.IDENTITY
            else self.settings.keyword_cache_ttl_seconds
        )

    @classmethod
    def _candidate_sort_key(
        cls,
        candidate: CandidateMatch,
        query: PlannedQuery | None = None,
    ) -> tuple[Any, ...]:
        decision = candidate.decision
        eligibility_order = {
            SelectionEligibility.AUTOMATIC: 0,
            SelectionEligibility.MANUAL_REVIEW: 1,
            SelectionEligibility.BLOCKED: 2,
        }
        relation_order = {
            MatchRelation.EXACT: 0,
            MatchRelation.VARIANT: 1,
            MatchRelation.SPEC_COMPATIBLE: 2,
            MatchRelation.UNRESOLVED: 3,
        }
        lifecycle_order = {
            LifecycleState.ACTIVE: 0,
            LifecycleState.UNKNOWN: 1,
            LifecycleState.CAUTION: 2,
        }
        recommendation_order = {
            SelectionRecommendation.PRESELECT: 0,
            SelectionRecommendation.CANDIDATE_ONLY: 1,
            SelectionRecommendation.EXCLUDE: 2,
        }
        source_conflicts = sum(value.endswith("_source_conflict") for value in candidate.conflicts)
        actual_conflicts = sum(
            not value.endswith("_source_conflict") and value != "manufacturer_mismatch"
            for value in candidate.conflicts
        )
        required = decision.required_requirement_count
        verification_ratio = (
            decision.verified_requirement_count / required if required else 0.0
        )
        if decision.selection_eligibility == SelectionEligibility.MANUAL_REVIEW:
            review_rank = decision.technical_review_rank or 1_000_000
        else:
            review_rank = 0
        supplier_skus = ",".join(
            sorted(
                {
                    offer.supplier_sku
                    for offer in candidate.product.offers
                    if offer.supplier_sku
                }
            )
        )
        return (
            eligibility_order[decision.selection_eligibility],
            recommendation_order[decision.selection_recommendation],
            review_rank,
            relation_order[decision.match_relation],
            actual_conflicts,
            source_conflicts,
            len(candidate.missing_requirements),
            -verification_ratio,
            -decision.verified_requirement_count,
            -cls._exact_requirement_match_count(query, candidate),
            -candidate.identity_confidence,
            -candidate.specification_confidence,
            lifecycle_order[decision.lifecycle_state],
            # 소스 순위 — 기술 판정이 완전히 같을 때만 발동하는 마지막 성향.
            # 협력사 보유 부품은 "있다"는 주장일 뿐 가격·재고가 확인되지 않았으므로
            # 같은 등급이면 실공급사 뒤에 선다. 공급사 문자열 알파벳순(아래 supplier.value)에
            # 기대면 'partner' 가 'unikeyic' 보다 앞서 버린다 — 명시 키가 필요한 이유.
            _source_rank(candidate.product.supplier),
            (
                candidate.product.catalog_metadata.samplepcb_preference_rank
                if candidate.product.catalog_metadata is not None
                and candidate.product.catalog_metadata.samplepcb_preferred is True
                and candidate.product.catalog_metadata.samplepcb_preference_rank
                is not None
                else 1_000_000
            ),
            canonical_manufacturer(candidate.product.manufacturer),
            compact_mpn(candidate.product.manufacturer_part_number),
            candidate.product.supplier.value,
            supplier_skus,
            decision.identity_key,
            decision.technical_evidence_key,
        )

    @classmethod
    def _retain_supplier_technical_top_groups(
        cls,
        query: PlannedQuery,
        candidates: list[CandidateMatch],
        *,
        limit: int = _CANDIDATE_GROUP_LIMIT_PER_SUPPLIER,
    ) -> tuple[list[CandidateMatch], int]:
        """Keep each supplier's best evidence groups and preserve cross-supplier offers."""

        if limit < 1:
            raise ValueError("candidate group limit must be positive")

        supplier_groups: dict[
            SupplierIdentity, dict[tuple[str, str], list[CandidateMatch]]
        ] = {}
        for candidate in candidates:
            decision = candidate.decision
            key = (decision.identity_key, decision.technical_evidence_key)
            groups = supplier_groups.setdefault(candidate.product.supplier, {})
            groups.setdefault(key, []).append(candidate)

        retained_keys: set[tuple[str, str]] = set()
        for groups in supplier_groups.values():
            ordered_keys = sorted(
                groups,
                key=lambda key: min(
                    cls._candidate_sort_key(candidate, query)
                    for candidate in groups[key]
                ),
            )
            retained_keys.update(ordered_keys[:limit])

        retained = [
            candidate
            for candidate in candidates
            if (
                candidate.decision.identity_key,
                candidate.decision.technical_evidence_key,
            )
            in retained_keys
        ]
        return retained, len(candidates) - len(retained)

    @classmethod
    def _retain_supplier_candidate_groups(
        cls,
        query: PlannedQuery,
        candidates: list[CandidateMatch],
        component_decision: ComponentProcurementDecision,
        *,
        technical_limit: int = _CANDIDATE_GROUP_LIMIT_PER_SUPPLIER,
        price_limit: int = _PRICE_GROUP_LIMIT_PER_SUPPLIER,
    ) -> tuple[list[CandidateMatch], int]:
        """Keep technical leaders plus cheap purchasable groups per supplier."""

        if technical_limit < 1 or price_limit < 1:
            raise ValueError("candidate group limits must be positive")

        supplier_groups: dict[
            SupplierIdentity, dict[tuple[str, str], list[CandidateMatch]]
        ] = {}
        for candidate in candidates:
            key = (
                candidate.decision.identity_key,
                candidate.decision.technical_evidence_key,
            )
            groups = supplier_groups.setdefault(candidate.product.supplier, {})
            groups.setdefault(key, []).append(candidate)

        retained_keys: set[tuple[str, str]] = set()
        for groups in supplier_groups.values():
            technical_keys = sorted(
                groups,
                key=lambda key: min(
                    cls._candidate_sort_key(candidate, query)
                    for candidate in groups[key]
                ),
            )
            retained_keys.update(technical_keys[:technical_limit])

            priced_keys: list[tuple[tuple[str, str], tuple[Any, ...]]] = []
            for key, group in groups.items():
                priced_offers = [
                    decision
                    for candidate in group
                    for offer in candidate.product.offers
                    if (decision := offer.procurement_decision) is not None
                    and decision.purchasable
                    and "automatic_selection_excessive"
                    not in decision.reason_codes
                    and decision.line_total is not None
                ]
                if not priced_offers:
                    continue
                priced_keys.append(
                    (
                        key,
                        (
                            min(decision.line_total for decision in priced_offers),
                            min(
                                decision.order_quantity or 2**63
                                for decision in priced_offers
                            ),
                            key,
                        ),
                    )
                )
            retained_keys.update(
                key
                for key, _price_key in sorted(
                    priced_keys,
                    key=lambda item: item[1],
                )[:price_limit]
            )

        for identity_key, evidence_key in (
            (
                component_decision.technical_preselection_identity_key,
                component_decision.technical_preselection_evidence_key,
            ),
            (
                component_decision.application_candidate_identity_key,
                component_decision.application_candidate_evidence_key,
            ),
        ):
            if identity_key is not None and evidence_key is not None:
                retained_keys.add((identity_key, evidence_key))

        retained = [
            candidate
            for candidate in candidates
            if (
                candidate.decision.identity_key,
                candidate.decision.technical_evidence_key,
            )
            in retained_keys
        ]
        return retained, len(candidates) - len(retained)

    @staticmethod
    def _candidate_limit_warning(
        omitted_candidate_count: int,
        *,
        price_aware: bool = False,
    ) -> str:
        preserved = (
            f"기술 상위 {_CANDIDATE_GROUP_LIMIT_PER_SUPPLIER}개와 "
            f"가격 상위 {_PRICE_GROUP_LIMIT_PER_SUPPLIER}개 그룹"
            if price_aware
            else f"기술 상위 {_CANDIDATE_GROUP_LIMIT_PER_SUPPLIER}개 그룹"
        )
        return (
            f"공급사별 {preserved}만 유지해 "
            f"후보 {omitted_candidate_count}개를 생략했습니다."
        )

    @staticmethod
    def _normalized_values_equal(expected: Any, actual: Any) -> bool:
        if isinstance(expected, bool) or isinstance(actual, bool):
            return expected is actual
        if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
            scale = max(abs(float(expected)), abs(float(actual)))
            return math.isclose(
                float(expected),
                float(actual),
                rel_tol=1e-9,
                abs_tol=max(scale * 1e-12, 1e-18),
            )
        if isinstance(expected, list) and isinstance(actual, list):
            return len(expected) == len(actual) and all(
                SearchService._normalized_values_equal(left, right)
                for left, right in zip(expected, actual, strict=True)
            )
        if isinstance(expected, str) and isinstance(actual, str):
            return expected.strip().casefold() == actual.strip().casefold()
        return expected == actual

    @classmethod
    def _exact_requirement_match_count(
        cls,
        query: PlannedQuery | None,
        candidate: CandidateMatch,
    ) -> int:
        if query is None:
            return 0
        exact = 0
        for name, requirement in query.requirements.items():
            if not requirement.hard or requirement.normalized_value is None:
                continue
            if f"{name}_match" not in candidate.reasons:
                continue
            if name == "package":
                if candidate.package_comparison and candidate.package_comparison.relation in {
                    "exact",
                    "alias",
                }:
                    exact += 1
                continue
            comparison = candidate.spec_comparisons.get(name)
            if comparison is not None:
                if comparison.relation in {"exact", "alias"}:
                    exact += 1
                continue
            actual = candidate.product.normalized_specs.get(name)
            if name == "part_type" and actual is None:
                actual = infer_supplier_part_type(candidate.product)
            if cls._normalized_values_equal(requirement.normalized_value, actual):
                exact += 1
        return exact

    @staticmethod
    def _add_corroboration(candidates: list[CandidateMatch]) -> list[CandidateMatch]:
        result: list[CandidateMatch] = []
        for candidate in candidates:
            suppliers = {
                other.product.supplier
                for other in candidates
                if other.decision.identity_key == candidate.decision.identity_key
                and other.decision.technical_evidence_key
                == candidate.decision.technical_evidence_key
            }
            result.append(
                candidate.model_copy(
                    update={"corroborating_suppliers": sorted(suppliers, key=lambda item: item.value)},
                    deep=True,
                )
            )
        return result

    @classmethod
    def _assign_technical_review_ranks(
        cls,
        query: PlannedQuery,
        candidates: list[CandidateMatch],
    ) -> list[CandidateMatch]:
        """Dense-rank manual-review evidence groups by engine-owned technical order."""

        groups: dict[tuple[str, str], list[CandidateMatch]] = {}
        for candidate in candidates:
            decision = candidate.decision
            if not cls._technical_review_rank_eligible(query, candidate):
                continue
            key = (decision.identity_key, decision.technical_evidence_key)
            groups.setdefault(key, []).append(candidate)

        ordered_keys = sorted(
            groups,
            key=lambda key: min(
                cls._candidate_sort_key(candidate, query) for candidate in groups[key]
            ),
        )
        rank_by_key = {key: rank for rank, key in enumerate(ordered_keys, start=1)}

        ranked: list[CandidateMatch] = []
        for candidate in candidates:
            decision = candidate.decision
            key = (decision.identity_key, decision.technical_evidence_key)
            rank = (
                rank_by_key.get(key)
                if decision.selection_eligibility == SelectionEligibility.MANUAL_REVIEW
                else None
            )
            ranked.append(
                candidate.model_copy(
                    update={
                        "decision": decision.model_copy(
                            update={"technical_review_rank": rank},
                            deep=True,
                        )
                    },
                    deep=True,
                )
            )
        return ranked

    @staticmethod
    def _technical_review_rank_eligible(
        query: PlannedQuery,
        candidate: CandidateMatch,
    ) -> bool:
        decision = candidate.decision
        if decision.selection_eligibility != SelectionEligibility.MANUAL_REVIEW:
            return False
        part_type_requirement = query.requirements.get("part_type")
        if (
            "part_type_mismatch" in candidate.conflicts
            or (
                part_type_requirement is not None
                and part_type_requirement.status == "review"
                and "part_type" in candidate.missing_requirements
            )
        ):
            # An F-only fuse hint is useful for retrieval, but a supplier that
            # contradicts or cannot confirm it must never become the provisional
            # recommendation solely because the MPN string is identical.
            return False
        # A full MPN identity is still useful when the BOM's extracted sources
        # disagree.  Preserve the conflict as manual review, but allow a
        # provisional recommendation when the supplier confirms the same
        # manufacturer and every required field is present.  This does not
        # relax manufacturer mismatches, incomplete candidates, or non-identity
        # fallback searches.
        exact_identity_review = (
            decision.match_relation == MatchRelation.EXACT
            and "manufacturer_mismatch" not in candidate.conflicts
            and not candidate.missing_requirements
        )
        # 제조사만 BOM 과 다른 같은 품번. 제조사까지 같았다면 자동으로 골랐을 후보이므로
        # 확인을 붙여 임시로 고를 수 있게 둔다.
        exact_other_manufacturer = (
            decision.match_relation == MatchRelation.EXACT
            and "manufacturer_mismatch" in candidate.conflicts
            and not set(candidate.conflicts) & set(query.input_source_conflicts)
        )
        if query.input_source_conflicts and not (
            exact_identity_review or exact_other_manufacturer
        ):
            return False
        if (
            query.mode == SearchMode.PARAMETRIC
            and (
                query.category_policy in {"led", "connector", "fuse"}
                or (
                    query.category_policy
                    in {
                        "inductor",
                        "ferrite",
                        "diode",
                        "transistor",
                        "crystal",
                        "switch",
                    }
                    and any(
                        requirement.status == "user"
                        for requirement in query.requirements.values()
                    )
                )
            )
        ):
            return False
        source_conflicts = {
            value
            for value in candidate.conflicts
            if value.endswith("_source_conflict")
        }
        if source_conflicts and not (
            exact_identity_review or exact_other_manufacturer
        ):
            return False
        if decision.match_relation in {MatchRelation.EXACT, MatchRelation.VARIANT}:
            return True

        required = {
            name
            for name, requirement in query.requirements.items()
            if requirement.hard and requirement.normalized_value is not None
        }
        verified = {
            reason.removesuffix("_match")
            for reason in candidate.reasons
            if reason.endswith("_match")
            and reason != "manufacturer_match"
            and not reason.startswith("manufacturer_part_number_")
        }
        if "tolerance_not_applicable_for_zero_ohm" in candidate.reasons:
            verified.add("tolerance_percent")
        technical_required = required - {"manufacturer", "part_number", "part_type"}
        return (
            required <= verified
            and technical_required <= verified
            and len(technical_required) >= 2
        )

    @classmethod
    def _assign_selection_recommendations(
        cls,
        candidates: list[CandidateMatch],
        query: PlannedQuery | None = None,
    ) -> list[CandidateMatch]:
        selectable_groups: dict[tuple[str, str], list[CandidateMatch]] = {}
        for candidate in candidates:
            if candidate.decision.selection_eligibility != SelectionEligibility.AUTOMATIC:
                continue
            key = (
                candidate.decision.identity_key,
                candidate.decision.technical_evidence_key,
            )
            selectable_groups.setdefault(key, []).append(candidate)

        if selectable_groups:
            preselected_key = min(
                selectable_groups,
                key=lambda key: min(
                    cls._candidate_sort_key(candidate, query)
                    for candidate in selectable_groups[key]
                ),
            )
        else:
            first_review = min(
                (
                    candidate
                    for candidate in candidates
                    if candidate.decision.technical_review_rank == 1
                ),
                key=lambda candidate: cls._candidate_sort_key(candidate, query),
                default=None,
            )
            preselected_key = (
                (
                    first_review.decision.identity_key,
                    first_review.decision.technical_evidence_key,
                )
                if first_review is not None
                else None
            )

        recommended: list[CandidateMatch] = []
        for candidate in candidates:
            decision = candidate.decision
            key = (decision.identity_key, decision.technical_evidence_key)
            if decision.selection_eligibility == SelectionEligibility.BLOCKED:
                recommendation = SelectionRecommendation.EXCLUDE
            elif key == preselected_key:
                recommendation = SelectionRecommendation.PRESELECT
            else:
                recommendation = SelectionRecommendation.CANDIDATE_ONLY
            review_recommended = (
                recommendation == SelectionRecommendation.PRESELECT
                and decision.selection_eligibility == SelectionEligibility.MANUAL_REVIEW
            )
            recommended.append(
                candidate.model_copy(
                    update={
                        "decision": decision.model_copy(
                            update={
                                "selection_recommendation": recommendation,
                                "review_recommended": review_recommended,
                            },
                            deep=True,
                        )
                    },
                    deep=True,
                )
            )
        return recommended

    @staticmethod
    def _input_corrections(
        query: PlannedQuery,
        candidates: list[CandidateMatch],
    ) -> list[InputCorrection]:
        """Suggest, but never mutate, a BOM value contradicted by supplier consensus."""

        requirement = query.requirements.get("part_type")
        bom_value = str((requirement.normalized_value if requirement else None) or "").casefold()
        if (
            query.mode != SearchMode.IDENTITY
            or not query.part_number
            or requirement is None
            or not requirement.hard
            or not bom_value
        ):
            return []

        by_suggestion: dict[str, dict[SupplierIdentity, CandidateMatch]] = {}
        for candidate in candidates:
            if (
                candidate.identity_confidence < 0.9
                or "part_type_mismatch" not in candidate.conflicts
            ):
                continue
            suggested = infer_supplier_part_type(candidate.product)
            if not suggested or suggested == bom_value:
                continue
            supplier_candidates = by_suggestion.setdefault(suggested, {})
            current = supplier_candidates.get(candidate.product.supplier)
            if current is None or candidate.identity_confidence > current.identity_confidence:
                supplier_candidates[candidate.product.supplier] = candidate

        # Any contradictory supplier taxonomy blocks the correction even when
        # another value has two votes. Unknown/generic categories simply abstain.
        if len(by_suggestion) != 1:
            return []
        suggested_value, supplier_candidates = next(iter(by_suggestion.items()))
        if len(supplier_candidates) < 2:
            return []
        probabilities = [
            0.90 if candidate.identity_confidence >= 1.0 else 0.80
            for candidate in supplier_candidates.values()
        ]
        remaining_probability = 1.0
        for probability in probabilities:
            remaining_probability *= 1.0 - probability
        error_probability = min(0.995, 1.0 - remaining_probability)
        suppliers = sorted(supplier_candidates, key=lambda item: item.value)
        return [
            InputCorrection(
                field="part_type",
                bom_value=bom_value,
                suggested_value=suggested_value,
                bom_error_probability=round(error_probability, 3),
                evidence_suppliers=suppliers,
                evidence_count=len(suppliers),
                reasons=[
                    "bom_value_preserved",
                    "exact_mpn_supplier_consensus",
                    "supplier_category_consensus",
                ],
            )
        ]
