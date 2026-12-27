import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { FastifyBaseLogger, FastifyReply } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  BizError,
  BomQuoteCandidateSelectionBody,
  BomQuoteBuildBody,
  BomQuoteComparisonResponse,
  BomQuoteCreateResponse,
  BomQuoteDeleteManyBody,
  BomQuoteDeleteManyResponse,
  BomQuoteDetailResponse,
  BomQuoteItemCandidatesResponse,
  BomQuoteListResponse,
  BomQuoteOrderBatchBody,
  BomQuoteOrderBatchError,
  BomQuoteOrderBatchResponse,
  BomQuoteOrderResponse,
  BomQuotePatchBody,
  BomQuotePassiveDefaultsBody,
  BomQuotePrintResponse,
  BomQuoteProcurementMode,
  BomQuoteRequestBody,
  BomQuoteSearchRequirements,
  BomQuoteSearchRequirementsBody,
  BomQuoteSheetSelectionBody,
  BomQuoteStatus,
  BomSearchCartAddBody,
  BomSearchCartItemPatchBody,
  BomSearchCartResponse,
  BomSupplierStartResponse,
  BomSupplierView,
  type BomQuoteItemInputType,
  type BomQuoteItemType,
  type BomQuoteMatchEvidenceType,
  type BomQuotePassiveDefaultsBodyType,
  type BomQuoteProcurementModeType,
  type BomQuoteSearchRequirementsType,
  isCustomerCancelableBomQuoteStatus,
} from '@sp/api-contract';
import { neededQty, orderQtyForSets } from '@sp/utils';
import { cancelBomQuoteByCustomer } from '../lib/bom-quote-cancel';
import { clientIp } from '../lib/client-ip';
import { prisma } from '../lib/prisma';
import { serviceActorHook, type ActorRouteOptions } from '../lib/service-actor';
import { bomOrderformUrl, orderBomQuote } from '../lib/bom-order';
import {
  getBomCartStates,
  getMembersByIds,
  selectCartRows,
} from '../lib/g5-db';
import { getBomEstimateSellerProfile } from '../lib/bom-estimate-profile';
import { collectMultipart } from '../lib/market';
import { deleteFromFileServer, downloadFromFileServer, uploadToFileServer } from '../lib/file-server';
import { engineFetch } from '../lib/engine-client';
import {
  decideAutomaticSupplierSearch,
  supplierSearchRunPolicyFromOptions,
} from '../lib/bom-supplier-search-policy';
import {
  evaluateIngestedRcCatalog,
  evaluatePreferredLocalCatalog,
  mergeLocalCatalogResults,
  type PreferredLocalCatalogResult,
} from '../lib/bom-local-catalog';
import { loadPartnerLocalProductsForPreflight } from '../lib/partner-parts';
import { getBomQuoteRuntimeConfig } from '../lib/exchange-rate';
import { buildEngineProcurementPolicy } from '../lib/bom-procurement-policy';
import {
  toEngineSearchRequirements,
  validateEngineSearchRequirements,
} from '../lib/bom-search-requirements';
import {
  fetchSupplierSearchResult,
  ingestSupplierEnvelopeForJob,
  recordJobOwner,
  startIngestPoller,
} from '../lib/bom-engine-jobs';
import {
  completeCatalogIngest,
  hasSupplierResultArtifact,
  markCatalogPreparation,
  markSupplierResultArtifactCompleted,
  markSupplierResultArtifactRunning,
  persistSupplierResultArtifact,
  retrySupplierResultArtifactNow,
  scheduleSupplierResultArtifactRetry,
} from '../lib/bom-part-data';
import {
  inputJson,
  reserveDailySupplierSearch,
  supplierRunSummarySnapshot,
} from '../lib/bom-supplier-operations';
import {
  BomAnalysisContractError,
  loadActiveBomAnalysisResult,
  persistBomAnalysisResult,
} from '../lib/bom-analysis';
import {
  bomQuoteDeleteCounts,
  chunkBomQuoteDeletionIds,
  CUSTOMER_DELETABLE_BOM_QUOTE_STATUSES,
  deleteBomFiles,
  isCustomerDeletableBomQuoteStatus,
  planBomQuoteDeletion,
  resolveDeletedBomQuoteIds,
} from '../lib/bom-quote-delete';
import {
  buildItemsFromEngineResult,
  addBomSearchCartItem,
  backfillQuotePartIds,
  applyQuoteCandidateSelection,
  canTransition,
  catalogIngestRunReady,
  computeQuote,
  filterActiveQuoteItems,
  getQuoteItemCandidates,
  loadLatestQuoteLocalCatalogTrace,
  loadActiveBomSearchCart,
  loadQuoteComparisonPage,
  loadSupplierSearchSummary,
  patchNeedsCandidateReprice,
  persistQuoteComputed,
  quoteNeedsEnrichment,
  refreshQuoteFromSupplierResult,
  removeBomQuoteManualItem,
  removeBomSearchCartItem,
  repriceCandidateSelections,
  replaceQuoteItems,
  stampUnselectedOrderQty,
  patchBomSearchCartItem,
  toBomQuotePrintDto,
  toDetailDto,
  toItemDto,
  toSummaryDto,
  upsertBomQuoteManualItem,
} from '../lib/bom-quote';
import { deriveBomQuoteOrderProgress } from '../lib/order-progress';

// ── /api/bom/quotes — 고객(회원) BOM 견적 CRUD (설계: docs/BOM_QUOTE.md) ─────
// 업로드(견적+엔진 잡 생성) → build(파싱 결과→라인+필요수량) → 공급사 검색
// 결과 반영(엔진 기술·구매 조건 판단) → 검토(PATCH 자동저장) → request(동결).
// 원본 파일은 파일서버(serviceType 'bom')+sp_file 로 보존 — 고객 본인과 관리자 다운로드용.

const IdParams = z.object({ id: z.coerce.bigint() });
const ItemParams = IdParams.extend({ itemId: z.coerce.bigint() });
const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  search: z.string().trim().max(191).optional(),
  status: BomQuoteStatus.optional(),
});
const ComparisonQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(5),
  search: z.string().trim().max(191).optional(),
  sheet: z.string().trim().min(1).max(191).optional(),
  status: z.enum(['matched', 'attention', 'not_found']).optional(),
});

const ALLOWED_EXT = new Set(['xlsx', 'xlsm', 'xls', 'csv', 'tsv', 'bom']);
const MAX_FILE_BYTES = 50 * 1024 * 1024; // 시안 카피("up to 50 MB")와 정합

const FILE_REF_TYPE = 'sp_bom_quote';
// 취소 견적을 지우려는 요청에도 같은 문구를 쓴다 — 왜 못 지우는지와 언제 사라지는지를 함께 말한다.
const CUSTOMER_DELETE_REFUSED_MESSAGE =
  '작성 중인 견적만 삭제할 수 있습니다. 취소한 견적은 보존 기간이 지나면 자동으로 삭제됩니다.';
// 같은 상태 코드로 **두 형태**가 나간다: 화면이 코드로 분기하는 봉투형
// `{result:false, error:'INVALID_SHEET_SELECTION'}` 과 @fastify/sensible 표준형
// `{statusCode, error, message}`(= `reply.conflict('…')`). 한 쪽만 선언하면 다른 쪽이
// **응답 직렬화에서 막혀 500 으로 뒤바뀐다** — 2026-08-16 실측: 공급사 확인 중 시트를
// 바꾸면 "공급사 확인이 완료된 후 변경할 수 있습니다"(409) 대신 500 이 나갔다
// (ResponseSerializationError: expected result=false). 클라이언트
// (@sp/shared toApiErrorPayload)는 두 형태를 모두 정규화하므로 둘 다 허용한다.
// 정의는 @sp/api-contract 로 승격(협력사 부품 라우트 등도 같은 형태를 쓴다) — 여기서는
// 기존 임포트 경로 호환을 위해 재수출만 한다.
export { BizError };

const EnginePassiveDefaults = z.object({
  version: z.literal('passive-requirement-defaults-v1'),
  resistor_tolerance: z.string(),
  capacitor_tolerance: z.string(),
  capacitor_voltage: z.string(),
  capacitor_dielectric_policy: z.literal('capacitance-aware-conservative'),
}).strict();

const EngineSupplierIdentityOverride = z.object({
  part_number: z.string().min(1).max(191),
  manufacturer: z.string().max(191).nullable(),
}).strict();

export interface BomSupplierIdentityOverrideInput {
  componentId: string;
  partNumber: string;
  manufacturer: string | null;
}

function enginePassiveDefaults(
  defaults: BomQuotePassiveDefaultsBodyType,
): z.infer<typeof EnginePassiveDefaults> {
  return {
    version: 'passive-requirement-defaults-v1',
    resistor_tolerance: defaults.resistorTolerance,
    capacitor_tolerance: defaults.capacitorTolerance,
    capacitor_voltage: defaults.capacitorVoltage,
    capacitor_dielectric_policy: defaults.capacitorDielectricPolicy,
  };
}

function passiveDefaultsFromSearchOptions(
  options: Prisma.JsonValue | undefined,
): BomQuotePassiveDefaultsBodyType | null {
  if (options === undefined || options === null || typeof options !== 'object' || Array.isArray(options)) {
    return null;
  }
  const parsed = EnginePassiveDefaults.safeParse(options.passive_defaults);
  return parsed.success
    ? {
        resistorTolerance: parsed.data.resistor_tolerance,
        capacitorTolerance: parsed.data.capacitor_tolerance,
        capacitorVoltage: parsed.data.capacitor_voltage,
        capacitorDielectricPolicy: parsed.data.capacitor_dielectric_policy,
      }
    : null;
}

function componentIdsFromSearchOptions(
  options: Prisma.JsonValue | undefined,
): string[] {
  if (
    options === undefined
    || options === null
    || typeof options !== 'object'
    || Array.isArray(options)
    || !Array.isArray(options.component_ids)
  ) return [];
  return options.component_ids.filter(
    (componentId): componentId is string =>
      typeof componentId === 'string' && componentId !== '',
  );
}

function identityOverridesFromSearchOptions(
  options: Prisma.JsonValue | undefined,
): BomSupplierIdentityOverrideInput[] {
  if (
    options === undefined
    || options === null
    || typeof options !== 'object'
    || Array.isArray(options)
    || options.identity_overrides === null
    || typeof options.identity_overrides !== 'object'
    || Array.isArray(options.identity_overrides)
  ) return [];
  return Object.entries(options.identity_overrides).flatMap(([componentId, value]) => {
    const parsed = EngineSupplierIdentityOverride.safeParse(value);
    return componentId !== '' && parsed.success
      ? [{
          componentId,
          partNumber: parsed.data.part_number,
          manufacturer: parsed.data.manufacturer,
        }]
      : [];
  });
}

function persistedSearchOptions(
  engineOptions: Prisma.InputJsonObject,
  bypassLocalCatalog: boolean,
  storedPartPrioritySearchEnabled: boolean,
  purpose: 'admin_rfq_compare' | null = null,
): Prisma.InputJsonObject {
  return {
    ...engineOptions,
    stored_part_priority_search_enabled: storedPartPrioritySearchEnabled,
    ...(bypassLocalCatalog ? { local_catalog_bypass: true } : {}),
    ...(purpose === null ? {} : { purpose }),
  };
}

function supplierRunIsTargeted(options: Prisma.JsonValue): boolean {
  return componentIdsFromSearchOptions(options).length > 0;
}

function prismaJsonObject(value: unknown): Prisma.JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : null;
}

function preferredLocalCatalogPreflight(
  result: PreferredLocalCatalogResult,
  appliedResolvedComponentIds: readonly string[],
  externalComponentCount: number,
): Prisma.InputJsonObject {
  const appliedResolved = new Set(appliedResolvedComponentIds);
  return {
    version: 'local-catalog-trace-v3',
    evaluated_components: result.evaluatedComponentIds.length,
    resolved_components: appliedResolvedComponentIds.length,
    external_components: externalComponentCount,
    components: result.traces.map((trace) => {
      const applyFailed = trace.outcome === 'selected' && !appliedResolved.has(trace.componentId);
      return {
        component_id: trace.componentId,
        catalog_type: trace.catalogType,
        query: trace.query,
        outcome: applyFailed ? 'error' : trace.outcome,
        candidate_count: trace.candidateCount,
        evaluated_candidate_count: trace.evaluatedCandidateCount,
        selected_candidate_count: applyFailed ? 0 : trace.selectedCandidateCount,
        api_calls: 0,
        elapsed_ms: trace.elapsedMs,
        reason: applyFailed ? 'quote_apply_failed' : trace.reason,
        decision_summary: trace.decisionSummary === null
          ? null
          : {
              component_status: trace.decisionSummary.componentStatus,
              procurement_status: trace.decisionSummary.procurementStatus,
              selection_application_state:
                trace.decisionSummary.selectionApplicationState,
              primary_unavailability_reason:
                trace.decisionSummary.primaryUnavailabilityReason,
              recommendation_reason_codes:
                trace.decisionSummary.recommendationReasonCodes,
              automatic_candidate_count:
                trace.decisionSummary.automaticCandidateCount,
              review_candidate_count: trace.decisionSummary.reviewCandidateCount,
              blocked_candidate_count: trace.decisionSummary.blockedCandidateCount,
              unclassified_candidate_count:
                trace.decisionSummary.unclassifiedCandidateCount,
              reason_counts: trace.decisionSummary.reasonCounts,
              representative_candidate:
                trace.decisionSummary.representativeCandidate === null
                  ? null
                  : {
                      mpn: trace.decisionSummary.representativeCandidate.mpn,
                      manufacturer_name:
                        trace.decisionSummary.representativeCandidate.manufacturerName,
                      status:
                        trace.decisionSummary.representativeCandidate.status,
                      selection_eligibility:
                        trace.decisionSummary.representativeCandidate.selectionEligibility,
                      verified_requirement_count:
                        trace.decisionSummary.representativeCandidate
                          .verifiedRequirementCount,
                      required_requirement_count:
                        trace.decisionSummary.representativeCandidate
                          .requiredRequirementCount,
                      conflicts:
                        trace.decisionSummary.representativeCandidate.conflicts,
                      missing_requirements:
                        trace.decisionSummary.representativeCandidate
                          .missingRequirements,
                      reason_codes:
                        trace.decisionSummary.representativeCandidate.reasonCodes,
                      requirement_assessments:
                        trace.decisionSummary.representativeCandidate
                          .requirementAssessments
                          .map((assessment) => ({
                            key: assessment.key,
                            comparison: assessment.comparison,
                            state: assessment.state,
                            verified: assessment.verified,
                            expected_display: assessment.expectedDisplay,
                            actual_display: assessment.actualDisplay,
                            source: assessment.source,
                          })),
                    },
            },
      };
    }),
  };
}

async function loadOwnQuote(id: bigint, mbId: string) {
  const quote = await prisma.spBomQuote.findUnique({ where: { id }, include: { items: true, sheets: true } });
  if (quote?.mbId !== mbId) return null; // 타인 견적은 404 로 은닉
  return quote;
}

// ── 조용한 자동 보강 — build 가 "시작"까지 동기 확정(응답 enriching 플래그) ─────
// 필요 조건: 수량 미입력 기술 미선정 OR included 미매칭 OR 오래된 구매 조건.
// 비용 게이트: preflight 예상치는 관측·경고용이며 실제 호출 상한은 엔진 job budget이
// 강제한다. 회원 일일 한도 소진은 명시 실패로 남기고 cache_only로 의미를 바꾸지 않는다.
// 검색 시작을 응답 전에 확정하므로 FE 첫 상태 폴이 반드시 running
// 을 관측한다(폴링 경합 원천 제거). 완료 결과는 엔진 결정 그대로 반영한다.
// 반환: 검색을 실제로 시작했는지.
async function applyCompletedSupplierResult(
  quoteId: bigint,
  searchRunId: bigint,
  envelope: unknown,
  log: FastifyBaseLogger,
): Promise<boolean> {
  const run = await prisma.spBomSupplierSearchRun.findUnique({
    where: { id: searchRunId },
    select: { startedAt: true, options: true },
  });
  const runPolicy = supplierSearchRunPolicyFromOptions(run?.options);
  const adminComparison = runPolicy.purpose === 'admin_rfq_compare';
  const applyStartedAt = performance.now();
  const applied = await refreshQuoteFromSupplierResult(
    quoteId,
    envelope,
    searchRunId,
    log,
    {
      targeted: run !== null && supplierRunIsTargeted(run.options),
      ...(adminComparison
        ? {
            allowedStatuses: ['requested', 'reviewing'],
            preserveCurrentSelections: true,
            selectedIdentityOfferRefresh: true,
          }
        : {}),
    },
  );
  const completedAt = new Date();
  const baseSummary = supplierRunSummarySnapshot(envelope);
  const summary = baseSummary === null
    ? null
    : {
        ...baseSummary,
        quoteApplyMs: Math.max(0, Math.round(performance.now() - applyStartedAt)),
        wallElapsedMs: run?.startedAt === null || run?.startedAt === undefined
          ? baseSummary.elapsedMs
          : Math.max(0, completedAt.getTime() - run.startedAt.getTime()),
      };
  if (applied) {
    await prisma.spBomSupplierSearchRun.updateMany({
      where: { id: searchRunId, quoteId },
      data: {
        status: 'completed',
        completedAt,
        error: null,
        ...(summary === null ? {} : { resultSummary: inputJson(summary) }),
      },
    });
  } else {
    await prisma.$transaction([
      prisma.spBomSupplierSearchRun.updateMany({
        where: { id: searchRunId, quoteId },
        data: {
          status: 'failed',
          completedAt,
          error: 'supplier_result_not_applied',
          ...(summary === null ? {} : { resultSummary: inputJson(summary) }),
        },
      }),
      prisma.spBomQuote.updateMany({
        where: {
          id: quoteId,
          status: adminComparison ? { in: ['requested', 'reviewing'] } : 'draft',
          enrichStatus: 'searching',
        },
        data: { enrichStatus: 'failed' },
      }),
    ]);
  }
  return applied;
}

export async function autoEnrichQuote(
  quoteId: bigint,
  mbId: string,
  log: Parameters<typeof startIngestPoller>[1],
  options: {
    force?: boolean;
    componentIds?: readonly string[];
    passiveDefaults?: BomQuotePassiveDefaultsBodyType;
    bypassLocalCatalog?: boolean;
    storedPartPrioritySearchEnabled?: boolean;
    procurementMode?: BomQuoteProcurementModeType;
    forceLive?: boolean;
    identityOverrides?: readonly BomSupplierIdentityOverrideInput[];
    purpose?: 'admin_rfq_compare';
    allowedStatuses?: readonly ('draft' | 'requested' | 'reviewing')[];
    enforceMemberDailyLimit?: boolean;
    /** 파일 시트가 없는 단일검색의 영속 비교 분석을 명시적으로 선택한다. */
    analysisSheetIndexes?: readonly number[];
  } = {},
): Promise<bigint | null> {
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    include: {
      items: true,
      sheets: true,
      activeSupplierSearchRun: { select: { options: true } },
    },
  });
  const allowedStatuses = options.allowedStatuses ?? ['draft'];
  if (
    quote === null
    || !allowedStatuses.includes(quote.status as 'draft' | 'requested' | 'reviewing')
    || quote.activeAnalysisRunId === null
  ) return null;
  const config = await getBomQuoteRuntimeConfig();
  const sheetIndexes = options.analysisSheetIndexes === undefined
    ? quote.sheets.filter((sheet) => sheet.selected).map((sheet) => sheet.sheetIndex)
    : [...options.analysisSheetIndexes];
  if (sheetIndexes.length === 0) return null;
  const procurement = buildEngineProcurementPolicy(
    config.usdKrwRate,
    config.exchangeRateSnapshot,
    options.procurementMode ?? (quote.procurementMode as BomQuoteProcurementModeType),
  );
  const passiveDefaults = options.passiveDefaults
    ?? passiveDefaultsFromSearchOptions(quote.activeSupplierSearchRun?.options);
  const passiveDefaultsPayload = passiveDefaults === null
    ? null
    : enginePassiveDefaults(passiveDefaults);
  const bypassLocalCatalog = options.bypassLocalCatalog === true;
  const storedPartPrioritySearchEnabled =
    options.storedPartPrioritySearchEnabled
    ?? config.storedPartPrioritySearchEnabled;
  const identityOverrides = Object.fromEntries(
    (options.identityOverrides ?? []).map((identity) => [
      identity.componentId,
      {
        part_number: identity.partNumber,
        manufacturer: identity.manufacturer,
      } satisfies Prisma.InputJsonObject,
    ]),
  ) satisfies Prisma.InputJsonObject;
  const baseSearchOptions = {
    max_calls: config.supplierSearchMaxCalls,
    cache_only: false,
    reset_cache: false,
    force_live: options.forceLive === true,
    sheet_indexes: sheetIndexes,
    component_ids: [...(options.componentIds ?? [])],
    ...(Object.keys(identityOverrides).length === 0
      ? {}
      : { identity_overrides: identityOverrides }),
    ...(passiveDefaultsPayload === null
      ? {}
      : { passive_defaults: passiveDefaultsPayload }),
    procurement: {
      ...procurement,
      currency_rates: procurement.currency_rates.map((rate) => ({ ...rate })),
      allowed_suppliers: [...procurement.allowed_suppliers],
    },
  } satisfies Prisma.InputJsonObject;
  // 협력사 보유 부품 주입(docs/PARTNER_PARTS.md)은 preflight 뒤에 붙으므로 옵션 타입이
  // 그 자리를 미리 열어 둔다(있을 때만 실린다).
  let searchOptions: Prisma.InputJsonObject = baseSearchOptions;

  const items = filterActiveQuoteItems(quote.items, quote.sheets).map((row) => toItemDto(row));
  if (options.force !== true && !quoteNeedsEnrichment(items, config.freshnessHours)) {
    // 전부 신선 — 0콜로 끝. build 가 선점해 둔 searching 이 있으면 idle 로 되돌린다.
    if (quote.enrichStatus === 'searching') {
      await prisma.spBomQuote.update({ where: { id: quoteId }, data: { enrichStatus: 'idle' } }).catch(() => undefined);
    }
    return null;
  }

  const searchRun = await prisma.spBomSupplierSearchRun.create({
    data: {
      quoteId,
      analysisRunId: quote.activeAnalysisRunId,
      status: 'preparing',
      options: persistedSearchOptions(
        searchOptions,
        bypassLocalCatalog,
        storedPartPrioritySearchEnabled,
        options.purpose ?? null,
      ),
    },
  });
  const markFailed = async (error: string): Promise<null> => {
    await prisma.spBomSupplierSearchRun.update({
      where: { id: searchRun.id },
      data: { status: 'failed', error: error.slice(0, 500), completedAt: new Date() },
    }).catch(() => undefined);
    await prisma.spBomQuote.update({ where: { id: quoteId }, data: { enrichStatus: 'failed' } }).catch(() => undefined);
    return null;
  };

  const analysis = await loadActiveBomAnalysisResult(quoteId, sheetIndexes);
  if (analysis === null) return markFailed('analysis_snapshot_not_found');
  const requiredQuantities = Object.fromEntries(items.flatMap((item) => {
    const componentId = item.sourceRow?.componentId;
    return typeof componentId === 'string' && componentId !== ''
      ? [[componentId, neededQty(item.bomQty, quote.setQty, quote.spareQty)] as const]
      : [];
  }));
  const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
  const requirementOverrides = Object.fromEntries(activeRows.flatMap((item) => {
    const componentId = toItemDto(item).sourceRow?.componentId;
    if (typeof componentId !== 'string' || componentId === '') return [];
    const parsed = BomQuoteSearchRequirements.safeParse(item.searchRequirements);
    return parsed.success
      ? [[componentId, toEngineSearchRequirements(parsed.data)] as const]
      : [];
  }));

  let jobId: string;
  try {
    const registered = await engineFetch('/supplier-jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        analysis,
        required_quantities: requiredQuantities,
        requirement_overrides: requirementOverrides,
        requirement_defaults: passiveDefaultsPayload,
      }),
    });
    if (!registered.ok) return await markFailed(`supplier_job_registration_${String(registered.status)}`);
    const body = (await registered.json()) as { job_id?: unknown };
    if (typeof body.job_id !== 'string' || body.job_id === '') return await markFailed('supplier_job_id_missing');
    jobId = body.job_id;
    await prisma.spBomSupplierSearchRun.update({ where: { id: searchRun.id }, data: { engineJobId: jobId } });
  } catch (error) {
    return markFailed(`supplier_job_registration_failed: ${String(error)}`);
  }

  let fullPreflight: Prisma.JsonObject;
  try {
    const pfRes = await engineFetch(`/jobs/${encodeURIComponent(jobId)}/supplier-search/preflight`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(baseSearchOptions),
    });
    if (!pfRes.ok) return await markFailed(`supplier_preflight_${String(pfRes.status)}`);
    const body = prismaJsonObject(await pfRes.json());
    if (body === null) return await markFailed('supplier_preflight_invalid_response');
    fullPreflight = body;
  } catch {
    return await markFailed('supplier_preflight_unreachable');
  }

  const emptyLocalCatalog: PreferredLocalCatalogResult = {
    envelope: null,
    resolvedComponentIds: [],
    unresolvedComponentIds: [],
    evaluatedComponentIds: [],
    traces: [],
  };
  const preferredLocalCatalog = bypassLocalCatalog
    ? emptyLocalCatalog
    : await evaluatePreferredLocalCatalog(
        fullPreflight,
        baseSearchOptions.procurement,
        log,
      );
  let preferredResolved = preferredLocalCatalog.resolvedComponentIds;
  if (
    preferredLocalCatalog.envelope !== null
    && preferredResolved.length > 0
  ) {
    const applied = await refreshQuoteFromSupplierResult(
      quoteId,
      preferredLocalCatalog.envelope,
      searchRun.id,
      log,
      { targeted: true },
    );
    if (!applied) preferredResolved = [];
  }
  const ingestedRcCatalog = bypassLocalCatalog
    ? emptyLocalCatalog
    : await evaluateIngestedRcCatalog(
        fullPreflight,
        baseSearchOptions.procurement,
        {
          enabled: storedPartPrioritySearchEnabled,
          excludedComponentIds: preferredResolved,
          log,
        },
      );
  let ingestedResolved = ingestedRcCatalog.resolvedComponentIds;
  if (ingestedRcCatalog.envelope !== null && ingestedResolved.length > 0) {
    const applied = await refreshQuoteFromSupplierResult(
      quoteId,
      ingestedRcCatalog.envelope,
      searchRun.id,
      log,
      { targeted: true },
    );
    if (!applied) ingestedResolved = [];
  }
  const localCatalog = mergeLocalCatalogResults(
    preferredLocalCatalog,
    ingestedRcCatalog,
  );
  const localResolved = [
    ...new Set([...preferredResolved, ...ingestedResolved]),
  ];
  const fullPlan = prismaJsonObject(fullPreflight.plan);
  const fullComponents = Array.isArray(fullPlan?.components) ? fullPlan.components : [];
  const fullComponentIds = fullComponents.flatMap((component) => {
    if (component === null || typeof component !== 'object' || Array.isArray(component)) return [];
    const componentId = (component as Record<string, unknown>).component_id;
    return typeof componentId === 'string' && componentId !== '' ? [componentId] : [];
  });
  const localResolvedSet = new Set(localResolved);
  const unresolvedComponentIds = localResolved.length === 0
    ? fullComponentIds
    : fullComponentIds.filter((componentId) => !localResolvedSet.has(componentId));

  if (fullComponentIds.length > 0 && unresolvedComponentIds.length === 0) {
    const completedAt = new Date();
    const localCatalogPreflight = preferredLocalCatalogPreflight(
      localCatalog,
      localResolved,
      0,
    );
    await prisma.$transaction([
      prisma.spBomSupplierSearchRun.update({
        where: { id: searchRun.id },
        data: {
          status: 'completed',
          options: persistedSearchOptions(
            baseSearchOptions,
            bypassLocalCatalog,
            storedPartPrioritySearchEnabled,
            options.purpose ?? null,
          ),
          preflight: {
            ...fullPreflight,
            local_catalog: localCatalogPreflight,
          },
          startedAt: completedAt,
          completedAt,
          error: null,
          resultSummary: {
            componentCount: fullComponentIds.length,
            apiCalls: 0,
            cacheHits: 0,
            budgetExhaustedCount: 0,
            budgetExhaustedDetectionVersion: 3,
            jobCallLimitExhaustedCount: 0,
            supplierQuotaExhaustedCount: 0,
            elapsedMs: 0,
            statusCounts: { catalog_selected: localResolved.length },
            localCatalogEvaluated: localCatalog.evaluatedComponentIds.length,
            localCatalogResolved: localResolved.length,
            catalogStatus: 'ready',
            catalogScope: 'local-candidates',
            catalogReadyAt: completedAt.toISOString(),
            catalogRetryAt: null,
            catalogError: null,
          },
        },
      }),
      prisma.spBomQuote.update({
        where: { id: quoteId },
        data: {
          enrichStatus: 'done',
          enrichedAt: completedAt,
          activeSupplierSearchRunId: searchRun.id,
        },
      }),
    ]);
    log.info({
      quoteId: String(quoteId),
      searchRunId: String(searchRun.id),
      jobId,
      localCatalogResolved: localResolved.length,
    }, '부품 유형별 로컬 카탈로그만으로 자동 보강 완료');
    return searchRun.id;
  }

  let pf: Prisma.JsonObject = fullPreflight;
  if (localResolved.length > 0) {
    searchOptions = {
      ...baseSearchOptions,
      component_ids: unresolvedComponentIds,
    };
    try {
      const pfRes = await engineFetch(`/jobs/${encodeURIComponent(jobId)}/supplier-search/preflight`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(searchOptions),
      });
      if (!pfRes.ok) return await markFailed(`supplier_preflight_${String(pfRes.status)}`);
      const body = prismaJsonObject(await pfRes.json());
      if (body === null) return await markFailed('supplier_preflight_invalid_response');
      pf = body;
    } catch {
      return await markFailed('supplier_preflight_unreachable');
    }
  }
  // 협력사 보유 부품(docs/PARTNER_PARTS.md) — 별도 폴백 티어가 아니라 **같은 판정에
  // 함께 태우는 로컬 소스**다. 외부 API 를 부르지 않으므로 예산·캐시·trace 에 섞이지
  // 않고, 순서는 엔진 소스 순위가 뒤로 민다("기존 공급사와 같은 개념, 다만 뒤순위").
  const partnerLocal = await loadPartnerLocalProductsForPreflight(pf, log);
  if (partnerLocal.matchedKeyCount > 0) {
    searchOptions = {
      ...searchOptions,
      local_products: partnerLocal.products as unknown as Prisma.InputJsonObject,
    };
  }

  const localCatalogPreflight = preferredLocalCatalogPreflight(
    localCatalog,
    localResolved,
    unresolvedComponentIds.length,
  );
  await prisma.spBomSupplierSearchRun.update({
    where: { id: searchRun.id },
    data: {
      options: persistedSearchOptions(
        searchOptions,
        bypassLocalCatalog,
        storedPartPrioritySearchEnabled,
        options.purpose ?? null,
      ),
      preflight: {
        ...pf,
        local_catalog: localCatalogPreflight,
      },
    },
  });

  let estimatedApiCalls: number;
  let estimateExceedsJobLimit: boolean;
  try {
    const plan = prismaJsonObject(pf.plan);
    const estimated = typeof plan?.estimated_api_calls === 'number'
      ? plan.estimated_api_calls
      : 0;
    const liveCalls = estimated > 0;
    const dailySlotAvailable = options.enforceMemberDailyLimit === false || !liveCalls
      || await reserveDailySupplierSearch(mbId, config.memberDailySearchLimit);
    const decision = decideAutomaticSupplierSearch(plan ?? undefined, dailySlotAvailable);
    estimatedApiCalls = decision.estimatedApiCalls;
    estimateExceedsJobLimit = decision.estimateExceedsJobLimit;
    if (!decision.start) {
      return await markFailed(decision.blockedReason ?? 'supplier_search_policy_blocked');
    }
    if (decision.estimateExceedsJobLimit) {
      log.warn({
        quoteId: String(quoteId),
        searchRunId: String(searchRun.id),
        estimatedApiCalls: decision.estimatedApiCalls,
        maxCalls: searchOptions.max_calls,
      }, '공급사 예상 호출이 작업 한도를 초과하지만 실제 엔진 예산으로 검색을 계속합니다');
    }
  } catch {
    return await markFailed('supplier_preflight_policy_failed');
  }

  try {
    const res = await engineFetch(`/jobs/${encodeURIComponent(jobId)}/supplier-search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(searchOptions),
    });
    if (res.status !== 202 && !res.ok) return await markFailed(`supplier_start_${String(res.status)}`);
  } catch (error) {
    return markFailed(`supplier_start_failed: ${String(error)}`);
  }
  // 응답 전에 searching 을 영속 — 이후 어떤 조회(새로고침·타기기)든 같은 진실을 본다
  await prisma.$transaction([
    prisma.spBomSupplierSearchRun.update({
      where: { id: searchRun.id },
      data: {
        status: 'running',
        options: persistedSearchOptions(
          searchOptions,
          bypassLocalCatalog,
          storedPartPrioritySearchEnabled,
          options.purpose ?? null,
        ),
        startedAt: new Date(),
      },
    }),
    prisma.spBomQuote.update({
      where: { id: quoteId },
      data: { enrichStatus: 'searching', activeSupplierSearchRunId: searchRun.id },
    }),
  ]);
  log.info({
    quoteId: String(quoteId),
    searchRunId: String(searchRun.id),
    jobId,
    estimatedApiCalls,
    estimateExceedsJobLimit,
    maxCalls: searchOptions.max_calls,
    storedPartPrioritySearchEnabled,
  }, '영속 분석 기반 자동 보강 검색 시작');
  startIngestPoller(jobId, log, {
    onResult: async (envelope) => {
      await persistSupplierResultArtifact(searchRun.id, envelope);
      await applyCompletedSupplierResult(quoteId, searchRun.id, envelope, log);
    },
    onCatalogStarted: async () => {
      await markSupplierResultArtifactRunning(searchRun.id);
    },
    onCatalogIngested: async (result) => {
      const backfilled = await completeCatalogIngest(quoteId, searchRun.id, result);
      await markSupplierResultArtifactCompleted(searchRun.id);
      log.info({ quoteId: String(quoteId), searchRunId: String(searchRun.id), backfilled }, '견적 카탈로그 참조 보강 완료');
    },
    onCatalogIngestFailed: async (error) => {
      const scheduled = await scheduleSupplierResultArtifactRetry(searchRun.id, error);
      await markCatalogPreparation(quoteId, searchRun.id, scheduled ? 'preparing' : 'failed', error);
    },
  });
  return searchRun.id;
}

// ── 게으른 치유 — searching 견적 조회 시 상태를 수렴시킨다(재시작·폴러 유실 내성) ──
// 엔진 running → 유지 · completed → 견적 반영(done)+백그라운드 인제스트 · 잡 소멸/엔진 다운 → failed.
// fire-and-forget: 고객의 3초 폴링이 곧 치유 트리거 — 다음 폴이 수렴된 상태를 받는다.
const healInFlight = new Set<string>();
const catalogHealInFlight = new Set<string>();

export async function healEnrichment(
  quoteId: bigint,
  mbId: string,
  log: Parameters<typeof startIngestPoller>[1],
): Promise<void> {
  const key = String(quoteId);
  if (healInFlight.has(key)) return;
  healInFlight.add(key);
  try {
    const quote = await prisma.spBomQuote.findUnique({
      where: { id: quoteId },
      // 검색 중 상세 폴링(3초)마다 돈다 — preflight(대형 BOM 은 수 MB)는 쓰지 않는다.
      select: { activeSupplierSearchRun: { select: { id: true, engineJobId: true, options: true } } },
    });
    const run = quote?.activeSupplierSearchRun;
    if (run?.engineJobId === null || run?.engineJobId === undefined) {
      await prisma.spBomQuote.update({ where: { id: quoteId }, data: { enrichStatus: 'failed' } });
      return;
    }
    const jobId = run.engineJobId;
    let status: string;
    try {
      const res = await engineFetch(`/jobs/${encodeURIComponent(jobId)}/supplier-search`);
      if (res.ok) {
        const body = (await res.json()) as { status?: string };
        status = typeof body.status === 'string' ? body.status : 'unknown';
      } else {
        status = 'gone'; // 404 등 — 엔진 재시작으로 인메모리 잡 소실
      }
    } catch {
      status = 'gone'; // 엔진 다운
    }
    if (status === 'running' || status === 'unknown') return;
    if (status === 'completed') {
      const envelope = await fetchSupplierSearchResult(jobId);
      if (envelope === null) return; // 결과 준비 지연 — searching 유지, 다음 조회가 재시도
      await persistSupplierResultArtifact(run.id, envelope);
      await applyCompletedSupplierResult(quoteId, run.id, envelope, log);
      await markSupplierResultArtifactRunning(run.id);
      void ingestSupplierEnvelopeForJob(jobId, envelope, log).then(async (result) => {
        if (result === null) {
          await scheduleSupplierResultArtifactRetry(run.id);
          await markCatalogPreparation(quoteId, run.id, 'preparing');
          return;
        }
        const backfilled = await completeCatalogIngest(quoteId, run.id, result);
        await markSupplierResultArtifactCompleted(run.id);
        log.info({ quoteId: key, searchRunId: String(run.id), backfilled }, '치유 경로 카탈로그 참조 보강 완료');
      }).catch((error: unknown) => {
        void (async () => {
          const scheduled = await scheduleSupplierResultArtifactRetry(run.id, error);
          await markCatalogPreparation(quoteId, run.id, scheduled ? 'preparing' : 'failed', error);
        })().catch((recoveryError: unknown) => {
          log.warn({ quoteId: key, searchRunId: String(run.id), err: String(recoveryError) }, '치유 경로 자동 재시도 예약 실패');
        });
        log.warn({ quoteId: key, searchRunId: String(run.id), err: String(error) }, '치유 경로 카탈로그 후처리 실패');
      });
      return;
    }
    await prisma.spBomSupplierSearchRun.update({
      where: { id: run.id },
      data: { status: 'failed', error: `engine_${status}`, completedAt: new Date() },
    });
    if (status === 'gone') {
      log.warn({ quoteId: key, searchRunId: String(run.id), jobId }, '엔진 잡 소멸 — 영속 분석으로 공급사 검색 재시작');
      const passiveDefaults = passiveDefaultsFromSearchOptions(run.options);
      const runPolicy = supplierSearchRunPolicyFromOptions(run.options);
      const identityOverrides = identityOverridesFromSearchOptions(run.options);
      await autoEnrichQuote(quoteId, mbId, log, {
        force: true,
        componentIds: componentIdsFromSearchOptions(run.options),
        ...(identityOverrides.length === 0
          ? {}
          : { identityOverrides }),
        ...(passiveDefaults === null ? {} : { passiveDefaults }),
        ...(runPolicy.localCatalogBypass
          ? { bypassLocalCatalog: true }
          : {}),
        ...(runPolicy.storedPartPrioritySearchEnabled === null
          ? {}
          : {
              storedPartPrioritySearchEnabled:
                runPolicy.storedPartPrioritySearchEnabled,
            }),
        ...(runPolicy.forceLive ? { forceLive: true } : {}),
        ...(runPolicy.purpose === 'admin_rfq_compare'
          ? {
              purpose: 'admin_rfq_compare' as const,
              allowedStatuses: ['requested', 'reviewing'] as const,
              enforceMemberDailyLimit: false,
            }
          : {}),
      });
      return;
    }
    await prisma.spBomQuote.update({ where: { id: quoteId }, data: { enrichStatus: 'failed' } });
    log.warn({ quoteId: key, searchRunId: String(run.id), jobId, engineStatus: status }, '자동 보강 치유 — failed 로 종결');
  } finally {
    healInFlight.delete(key);
  }
}

async function healCatalogPreparation(
  quoteId: bigint,
  searchRunId: bigint | null,
  log: Parameters<typeof startIngestPoller>[1],
): Promise<void> {
  if (searchRunId === null) return;
  const key = String(searchRunId);
  if (catalogHealInFlight.has(key)) return;
  catalogHealInFlight.add(key);
  try {
    const run = await prisma.spBomSupplierSearchRun.findUnique({
      where: { id: searchRunId },
      select: {
        engineJobId: true,
        catalogIngestRun: { select: { status: true, stats: true } },
        resultSummary: true,
      },
    });
    if (run === null || catalogIngestRunReady(run.catalogIngestRun)) return;
    // 영속 결과가 있으면 서버 주기 복구 워커가 소유한다. 상세 3초 폴링이 같은 작업을
    // 중복 실행하지 않게 하고, 사용자는 상태만 실시간으로 받는다.
    if (await hasSupplierResultArtifact(searchRunId)) return;
    const storedStatus = run.resultSummary !== null
      && typeof run.resultSummary === 'object'
      && !Array.isArray(run.resultSummary)
      ? run.resultSummary.catalogStatus
      : null;
    if (storedStatus === 'failed') return; // 명시적인 사용자 재시도 전에는 반복 부하를 만들지 않는다.
    if (run.engineJobId === null) {
      await markCatalogPreparation(quoteId, searchRunId, 'failed', 'supplier_result_gone');
      return;
    }
    const envelope = await fetchSupplierSearchResult(run.engineJobId);
    if (envelope === null) {
      await markCatalogPreparation(quoteId, searchRunId, 'failed', 'supplier_result_gone');
      return;
    }
    await persistSupplierResultArtifact(searchRunId, envelope);
    await markSupplierResultArtifactRunning(searchRunId);
    const result = await ingestSupplierEnvelopeForJob(run.engineJobId, envelope, log);
    if (result === null) {
      await scheduleSupplierResultArtifactRetry(searchRunId);
      await markCatalogPreparation(quoteId, searchRunId, 'preparing');
      return;
    }
    const backfilled = await completeCatalogIngest(quoteId, searchRunId, result);
    await markSupplierResultArtifactCompleted(searchRunId);
    log.info({ quoteId: String(quoteId), searchRunId: key, backfilled }, '부품 정보 준비 치유 완료');
  } catch (error) {
    const scheduled = await scheduleSupplierResultArtifactRetry(searchRunId, error).catch(() => false);
    await markCatalogPreparation(quoteId, searchRunId, scheduled ? 'preparing' : 'failed', error).catch(() => undefined);
    log.warn({ quoteId: String(quoteId), searchRunId: key, err: String(error) }, '부품 정보 준비 치유 실패');
  } finally {
    catalogHealInFlight.delete(key);
  }
}

export const bomQuoteRoutes: FastifyPluginCallbackZod<ActorRouteOptions> = (fastify, opts, done) => {
  fastify.addHook('preHandler', opts.actor === 'service' ? serviceActorHook : fastify.authenticate);

  const activeSearchCartResponse = async (mbId: string) => {
    const quote = await loadActiveBomSearchCart(mbId);
    return {
      result: true as const,
      data: quote === null ? null : await toDetailDto(quote, quote.items, quote.sheets),
    };
  };

  const sendSearchCartMutationError = (
    reply: FastifyReply,
    result: Exclude<Awaited<ReturnType<typeof addBomSearchCartItem>>, 'ok'>,
  ) => {
    if (result === 'cart-not-found' || result === 'item-not-found' || result === 'part-not-found') {
      return reply.notFound('단일검색 견적 품목을 찾을 수 없습니다');
    }
    if (result === 'item-limit' || result === 'quantity-too-large') {
      return reply.badRequest(result === 'item-limit'
        ? '견적 바구니에 더 이상 품목을 담을 수 없습니다'
        : '수량이 너무 큽니다');
    }
    return reply.conflict(
      result === 'catalog-inquiry-not-found'
        ? '문의 가능한 제조사 카탈로그 정보가 없습니다'
        : result === 'catalog-offer-not-found'
          ? '선택한 공급사 구매 조건이 더 이상 없습니다'
          : '선택한 공급사 구매 조건에 적용 가능한 가격이 없습니다',
    );
  };

  const sendManualItemMutationError = (
    reply: FastifyReply,
    result: Exclude<Awaited<ReturnType<typeof upsertBomQuoteManualItem>>, 'ok'>,
  ) => {
    if (
      result === 'quote-not-found'
      || result === 'cart-not-found'
      || result === 'item-not-found'
      || result === 'part-not-found'
    ) {
      return reply.notFound('견적 또는 수동 추가 품목을 찾을 수 없습니다');
    }
    if (result === 'item-limit' || result === 'quantity-too-large') {
      return reply.badRequest(result === 'item-limit'
        ? '견적에 더 이상 품목을 추가할 수 없습니다'
        : '수량이 너무 큽니다');
    }
    const message = result === 'quote-immutable'
      ? '견적요청 후에는 부품을 추가하거나 제거할 수 없습니다'
      : result === 'quote-not-ready'
        ? '시트 계산이 완료된 후 부품을 추가할 수 있습니다'
        : result === 'quote-searching'
          ? '공급사 확인이 완료된 후 부품을 추가할 수 있습니다'
          : result === 'catalog-inquiry-not-found'
            ? '문의 가능한 제조사 카탈로그 정보가 없습니다'
            : result === 'catalog-offer-not-found'
              ? '선택한 공급사 구매 조건이 더 이상 없습니다'
              : '선택한 공급사 구매 조건에 적용 가능한 가격이 없습니다';
    return reply.conflict(message);
  };

  // 단일검색 견적 바구니 — 첫 담기 전에는 null이며, 모든 금액은 서버 저장 구매 조건으로 계산한다.
  fastify.get('/bom/search-cart', {
    schema: { response: { 200: BomSearchCartResponse } },
  }, async (request) => activeSearchCartResponse(request.user.mbId));

  fastify.post('/bom/search-cart/items', {
    schema: { body: BomSearchCartAddBody, response: { 200: BomSearchCartResponse } },
  }, async (request, reply) => {
    const result = await addBomSearchCartItem(request.user.mbId, request.body);
    if (result !== 'ok') return sendSearchCartMutationError(reply, result);
    return activeSearchCartResponse(request.user.mbId);
  });

  fastify.patch('/bom/search-cart/items/:itemId', {
    schema: {
      params: z.object({ itemId: z.coerce.bigint() }),
      body: BomSearchCartItemPatchBody,
      response: { 200: BomSearchCartResponse },
    },
  }, async (request, reply) => {
    const result = await patchBomSearchCartItem(
      request.user.mbId,
      request.params.itemId,
      request.body,
    );
    if (result !== 'ok') return sendSearchCartMutationError(reply, result);
    return activeSearchCartResponse(request.user.mbId);
  });

  fastify.delete('/bom/search-cart/items/:itemId', {
    schema: {
      params: z.object({ itemId: z.coerce.bigint() }),
      response: { 200: BomSearchCartResponse },
    },
  }, async (request, reply) => {
    const result = await removeBomSearchCartItem(request.user.mbId, request.params.itemId);
    if (result !== 'ok') return sendSearchCartMutationError(reply, result);
    return activeSearchCartResponse(request.user.mbId);
  });

  // 분석 상세의 전체 화면 검색 작업대 — 원본 분석 행은 보존하고 수동 추가 행만 upsert/remove.
  fastify.post('/bom/quotes/:id/manual-items', {
    schema: {
      params: IdParams,
      body: BomSearchCartAddBody,
      response: { 200: BomQuoteDetailResponse },
    },
  }, async (request, reply) => {
    const result = await upsertBomQuoteManualItem(
      request.user.mbId,
      request.params.id,
      request.body,
    );
    if (result !== 'ok') return sendManualItemMutationError(reply, result);
    const fresh = await loadOwnQuote(request.params.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  fastify.delete('/bom/quotes/:id/manual-items/:itemId', {
    schema: {
      params: ItemParams,
      response: { 200: BomQuoteDetailResponse },
    },
  }, async (request, reply) => {
    const result = await removeBomQuoteManualItem(
      request.user.mbId,
      request.params.id,
      request.params.itemId,
    );
    if (result !== 'ok') return sendManualItemMutationError(reply, result);
    const fresh = await loadOwnQuote(request.params.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 업로드 → 견적(draft) + 엔진 파싱 잡 생성
  fastify.post('/bom/quotes', { schema: { response: { 201: BomQuoteCreateResponse, 502: BizError } } }, async (request, reply) => {
    if (!request.isMultipart()) return reply.badRequest('multipart/form-data 요청이어야 합니다');
    const { files, fields } = await collectMultipart(request);
    const file = files.find((f) => f.field === 'file') ?? files[0];
    if (file === undefined) return reply.badRequest('file 파트가 없습니다');
    const procurementMode = BomQuoteProcurementMode.safeParse(
      fields.procurementMode ?? 'sample',
    );
    if (!procurementMode.success) return reply.badRequest('조달 모드가 올바르지 않습니다');
    const ext = file.filename.split('.').pop()?.toLowerCase() ?? '';
    if (!ALLOWED_EXT.has(ext)) return reply.badRequest('지원하지 않는 파일 형식입니다 (xlsx/xlsm/xls/csv/tsv/bom)');
    if (file.buffer.length > MAX_FILE_BYTES) return reply.badRequest('파일이 50MB 를 초과합니다');

    // 1) 엔진 파싱 잡 — 엔진 다운이면 여기서 즉시 실패(잔여물 없음)
    let jobId: string;
    try {
      const form = new FormData();
      form.append('file', new File([new Uint8Array(file.buffer)], file.filename, { type: file.mimetype }));
      form.append('engine', 'smartbom');
      const res = await engineFetch('/jobs', { method: 'POST', body: form });
      if (!res.ok) return await reply.status(502).send({ result: false, error: 'BOM_ENGINE_ERROR' });
      const body = (await res.json()) as { job_id?: string };
      if (typeof body.job_id !== 'string' || body.job_id === '') {
        return await reply.status(502).send({ result: false, error: 'BOM_ENGINE_ERROR' });
      }
      jobId = body.job_id;
    } catch {
      return reply.status(502).send({ result: false, error: 'BOM_ENGINE_UNREACHABLE' });
    }
    recordJobOwner(jobId, request.user.mbId);

    // 2) 원본 보존(파일서버) — 실패 시 견적 생성 중단(관리자 원본 접근 보장)
    const uploaded = await uploadToFileServer(
      [{ buffer: file.buffer, filename: file.filename, mimetype: file.mimetype }],
      'bom',
    );
    const stored = uploaded[0];
    if (stored === undefined) return reply.status(502).send({ result: false, error: 'FILE_SERVER_ERROR' });

    // 3) 견적 생성 — 비용은 sp_config 기본값 스냅샷("예상 — 확정 시 변동")
    const config = await getBomQuoteRuntimeConfig();
    const contentHash = createHash('sha256').update(file.buffer).digest('hex');
    const quote = await prisma.$transaction(async (tx) => {
      const q = await tx.spBomQuote.create({
        data: {
          mbId: request.user.mbId,
          title: file.filename.slice(0, 191),
          fileName: file.filename.slice(0, 255),
          contentHash,
          engineJobId: jobId,
          buildStatus: 'parsing',
          procurementMode: procurementMode.data,
          shippingFee: config.defaultShippingFee,
          managementFee: config.defaultManagementFee,
          finalTotal: config.defaultShippingFee + config.defaultManagementFee,
          usdKrwRateUsed: config.usdKrwRate,
          exchangeRateSnapshot: config.exchangeRateSnapshot === null
            ? Prisma.DbNull
            : (config.exchangeRateSnapshot as Prisma.InputJsonValue),
        },
        select: { id: true },
      });
      await tx.spFile.create({
        data: {
          refType: FILE_REF_TYPE,
          refId: q.id,
          uploadFileName: stored.uploadFileName,
          originFileName: stored.originFileName,
          pathToken: stored.pathToken,
          size: BigInt(stored.size),
          writeDate: new Date(),
          fileType: 'bom',
        },
      });
      return q;
    });

    return reply.status(201).send({ result: true as const, data: { quoteId: String(quote.id), jobId } });
  });

  // 내 견적 목록
  fastify.get('/bom/quotes', { schema: { querystring: ListQuery, response: { 200: BomQuoteListResponse } } }, async (request) => {
    const { page, pageSize, search, status } = request.query;
    const where: Prisma.SpBomQuoteWhereInput = {
      mbId: request.user.mbId,
      ...(status === undefined ? {} : { status }),
      ...(search === undefined || search === ''
        ? {}
        : { OR: [{ title: { contains: search } }, { fileName: { contains: search } }] }),
    };
    const [rows, total, deletableCount] = await Promise.all([
      prisma.spBomQuote.findMany({
        where,
        include: {
          sheets: { select: { sheetIndex: true, selected: true } },
          items: { select: { sourceSheetIndex: true, included: true, matchStatus: true } },
        },
        orderBy: { updatedAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.spBomQuote.count({ where }),
      prisma.spBomQuote.count({
        where: {
          mbId: request.user.mbId,
          status: { in: [...CUSTOMER_DELETABLE_BOM_QUOTE_STATUSES] },
        },
      }),
    ]);
    // 주문 전환 파생 상태(D16) — ctId 있는 행만 g5 카트 batch 1회 조회.
    const ctIds = rows.flatMap((row) => (row.ctId === null ? [] : [row.ctId]));
    const cartStates = await getBomCartStates(ctIds);
    return {
      result: true as const,
      data: {
        items: await Promise.all(rows.map(async (row) => {
          const activeItems = filterActiveQuoteItems(row.items, row.sheets);
          const orderState = row.ctId === null ? 'none' : (cartStates.get(row.ctId) ?? 'none');
          return toSummaryDto(
            row,
            {
              itemCount: activeItems.length,
              includedCount: activeItems.filter((item) => item.included).length,
              matchedCount: activeItems.filter((item) => item.matchStatus !== 'none').length,
            },
            orderState,
            // 주문된 행만 진행을 붙인다(히스토리 칩) — 나머지는 g5 접근 없음.
            orderState === 'ordered' ? await deriveBomQuoteOrderProgress(row.ctId, request.user.mbId) : null,
          );
        })),
        total,
        deletableCount,
        page,
        pageSize,
      },
    };
  });

  // 목록 일괄 삭제 — 본인 작성 중 견적만 삭제한다. 요청 이후(취소 포함) 업무 이력은 보존한다.
  fastify.post('/bom/quotes/delete', {
    schema: { body: BomQuoteDeleteManyBody, response: { 200: BomQuoteDeleteManyResponse } },
  }, async (request) => {
    const selectedIds = request.body.scope === 'selected'
      ? request.body.quoteIds.map((id) => BigInt(id))
      : null;

    const rows = await prisma.spBomQuote.findMany({
      where: {
        mbId: request.user.mbId,
        ...(selectedIds === null ? {} : { id: { in: selectedIds } }),
      },
      select: { id: true, mbId: true, status: true },
    });
    const { targets, deletableIds } = planBomQuoteDeletion(rows, request.user.mbId);
    const pathTokens: string[] = [];
    let deletedCount = 0;

    // cascade 자식(후보 스냅샷 등)이 견적당 수천 행이라 인터랙티브 트랜잭션(기본 5초)은
    // 규모에 따라 P2028로 전멸한다. 삭제 문장 자체가 원자적이고 status 가드도 WHERE에
    // 있으므로 트랜잭션 없이 청크별 autocommit으로 진행을 확정한다 — 중단돼도 재시도가 이어간다.
    for (const ids of chunkBomQuoteDeletionIds(deletableIds)) {
      await prisma.spBomQuote.deleteMany({
        where: {
          id: { in: ids },
          mbId: request.user.mbId,
          status: { in: [...CUSTOMER_DELETABLE_BOM_QUOTE_STATUSES] },
        },
      });
      const survivors = await prisma.spBomQuote.findMany({
        where: { id: { in: ids } },
        select: { id: true },
      });
      const deletedIds = resolveDeletedBomQuoteIds(ids, survivors.map((quote) => quote.id));
      deletedCount += deletedIds.length;
      if (deletedIds.length === 0) continue;

      // sp_file은 FK 없는 느슨한 참조라 견적 삭제 후에도 남는다 — 삭제 확정분만 정리한다.
      const files = await prisma.spFile.findMany({
        where: { refType: FILE_REF_TYPE, refId: { in: deletedIds } },
        select: { pathToken: true },
      });
      await prisma.spFile.deleteMany({ where: { refType: FILE_REF_TYPE, refId: { in: deletedIds } } });
      pathTokens.push(...files.map((file) => file.pathToken));
    }

    const deleted = bomQuoteDeleteCounts(selectedIds?.length ?? targets.length, targets.length, deletedCount);
    void deleteBomFiles(pathTokens);

    return {
      result: true as const,
      data: {
        requestedCount: deleted.requestedCount,
        deletedCount: deleted.deletedCount,
        retainedCount: deleted.retainedCount,
      },
    };
  });

  // 엔진 잡은 재시작 시 소멸한다. 전체 비교는 quoteId에 박제한 후보 스냅샷만 사용한다.
  fastify.get('/bom/quotes/:id/comparison', {
    schema: { params: IdParams, querystring: ComparisonQuery, response: { 200: BomQuoteComparisonResponse } },
  }, async (request, reply) => {
    const quote = await prisma.spBomQuote.findUnique({
      where: { id: request.params.id },
      select: { mbId: true },
    });
    if (quote?.mbId !== request.user.mbId) return reply.notFound('견적을 찾을 수 없습니다');
    const data = await loadQuoteComparisonPage(request.params.id, request.query);
    if (data === null) return reply.notFound('견적을 찾을 수 없습니다');
    return {
      result: true as const,
      data,
    };
  });

  fastify.get('/bom/quotes/:id/supplier-search', {
    schema: { params: IdParams, response: { 200: BomSupplierStartResponse } },
  }, async (request, reply) => {
    const quote = await prisma.spBomQuote.findUnique({
      where: { id: request.params.id },
      // 2초마다 폴링된다 — run 행의 preflight(대형 BOM 은 수 MB)를 끌어오지 않는다.
      select: {
        mbId: true,
        activeSupplierSearchRun: { select: { status: true, engineJobId: true, error: true } },
      },
    });
    if (quote?.mbId !== request.user.mbId) return reply.notFound('견적을 찾을 수 없습니다');
    const run = quote.activeSupplierSearchRun;
    if (run === null) {
      return {
        result: true as const,
        data: { status: null, progress: 0, message: '', error: null, result_available: false },
      };
    }
    if (run.status === 'running' && run.engineJobId !== null) {
      try {
        const response = await engineFetch(`/jobs/${encodeURIComponent(run.engineJobId)}/supplier-search`);
        if (response.ok) {
          const parsed = BomSupplierView.safeParse(await response.json());
          if (parsed.success) return { result: true as const, data: parsed.data };
        }
      } catch {
        // 영속 상태로 축퇴하고 상세 조회의 heal 경로가 재시작을 담당한다.
      }
    }
    return {
      result: true as const,
      data: {
        status: run.status === 'completed' ? 'completed' as const : run.status === 'failed' ? 'failed' as const : 'running' as const,
        progress: run.status === 'completed' ? 100 : run.status === 'failed' ? 0 : 5,
        message: run.status === 'completed' ? '공급사 검색 완료' : run.status === 'failed' ? '공급사 검색 실패' : '공급사 검색 준비 중',
        error: run.error,
        result_available: run.status === 'completed',
      },
    };
  });

  // 견적서 인쇄 데이터(§6.8) — 회신 완료+확정가 등록 시에만(주문 게이트와 동일 조건).
  // 조건 미충족은 404 로 은닉(버튼도 같은 조건으로만 노출).
  fastify.get(
    '/bom/quotes/:id/print',
    { schema: { params: IdParams, response: { 200: BomQuotePrintResponse } } },
    async (request, reply) => {
      const quote = await loadOwnQuote(request.params.id, request.user.mbId);
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      if (
        (quote.status !== 'answered' && quote.status !== 'closed') ||
        quote.confirmedTotal === null
      ) {
        return reply.notFound('견적서를 찾을 수 없습니다');
      }
      const [profile, members] = await Promise.all([
        getBomEstimateSellerProfile(),
        getMembersByIds([quote.mbId]),
      ]);
      return {
        result: true as const,
        data: await toBomQuotePrintDto(
          quote,
          quote.items,
          quote.sheets,
          members.get(quote.mbId)?.name ?? quote.mbId,
          profile,
        ),
      };
    },
  );

  fastify.get('/bom/quotes/:id', { schema: { params: IdParams, response: { 200: BomQuoteDetailResponse } } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    // 게으른 치유 — searching 견적은 조회가 곧 수렴 트리거(고객 폴링이 갭도 단축)
    if (quote.status === 'draft' && quote.enrichStatus === 'searching') {
      void healEnrichment(quote.id, request.user.mbId, request.log).catch((error: unknown) => {
        request.log.warn({ quoteId: String(quote.id), err: String(error) }, '자동 보강 치유 실패');
      });
    } else if (quote.status === 'draft' && quote.enrichStatus === 'done') {
      // 백그라운드 인제스트 직후 프로세스가 재시작돼도 다음 상세 조회에서 partId가 수렴한다.
      void backfillQuotePartIds(quote.id).catch((error: unknown) => {
        request.log.warn({ quoteId: String(quote.id), err: String(error) }, '견적 카탈로그 참조 지연 보강 실패');
      });
      // 공급사 결과 저장 뒤 프로세스가 재시작된 경우에도 DB·검색 준비를 다시 이어간다.
      void healCatalogPreparation(quote.id, quote.activeSupplierSearchRunId, request.log);
    }
    return { result: true as const, data: await toDetailDto(quote, quote.items, quote.sheets) };
  });

  // 원본 BOM 다운로드 — 견적 소유권을 먼저 확인하고 pathToken은 클라이언트에 노출하지 않는다.
  fastify.get('/bom/quotes/:id/file', { schema: { params: IdParams } }, async (request, reply) => {
    const quote = await prisma.spBomQuote.findUnique({
      where: { id: request.params.id },
      select: { id: true, mbId: true },
    });
    if (quote?.mbId !== request.user.mbId) return reply.notFound('견적을 찾을 수 없습니다');
    const file = await prisma.spFile.findFirst({
      where: { refType: FILE_REF_TYPE, refId: quote.id },
    });
    if (file === null) return reply.notFound('원본 파일이 없습니다');
    const downloaded = await downloadFromFileServer(file.pathToken);
    if (downloaded === null) return reply.notFound('파일서버에서 파일을 찾을 수 없습니다');
    return reply
      .header('content-type', downloaded.contentType)
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originFileName)}`)
      .send(downloaded.buffer);
  });

  // 후보 비교·부품 변경용 DB/검색 색인 준비 재시도. 사용자 화면에서는 내부 용어 대신
  // "부품 정보 준비"로 표현하며, 완료 응답 전에는 패널을 열지 않는다.
  fastify.post('/bom/quotes/:id/part-data/prepare', {
    schema: { params: IdParams, response: { 200: BomQuoteDetailResponse, 409: BizError, 502: BizError } },
  }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    const run = await prisma.spBomSupplierSearchRun.findUnique({
      where: { id: quote.activeSupplierSearchRunId ?? -1n },
      select: {
        id: true,
        engineJobId: true,
      },
    });
    if (run === null) return await reply.status(409).send({ result: false, error: 'PART_DATA_RESULT_GONE' });
    const partData = await loadSupplierSearchSummary(run.id, quote.enrichStatus);
    if (partData.partDataStatus === 'ready') {
      return { result: true as const, data: await toDetailDto(quote, quote.items, quote.sheets) };
    }

    await markCatalogPreparation(quote.id, run.id, 'preparing');
    try {
      let outcome = await retrySupplierResultArtifactNow(run.id, request.log);
      if (outcome === null) {
        if (run.engineJobId === null) {
          const restarted = await autoEnrichQuote(quote.id, request.user.mbId, request.log, { force: true });
          if (restarted) {
            const fresh = await loadOwnQuote(quote.id, request.user.mbId);
            if (fresh === null) return await reply.notFound('견적을 찾을 수 없습니다');
            return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
          }
          await markCatalogPreparation(quote.id, run.id, 'failed', 'supplier_result_gone');
          return await reply.status(409).send({ result: false, error: 'PART_DATA_RESULT_GONE' });
        }
        const envelope = await fetchSupplierSearchResult(run.engineJobId);
        if (envelope === null) {
          const restarted = await autoEnrichQuote(quote.id, request.user.mbId, request.log, { force: true });
          if (restarted) {
            const fresh = await loadOwnQuote(quote.id, request.user.mbId);
            if (fresh === null) return await reply.notFound('견적을 찾을 수 없습니다');
            return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
          }
          await markCatalogPreparation(quote.id, run.id, 'failed', 'supplier_result_gone');
          return await reply.status(409).send({ result: false, error: 'PART_DATA_RESULT_GONE' });
        }
        await persistSupplierResultArtifact(run.id, envelope);
        outcome = await retrySupplierResultArtifactNow(run.id, request.log);
      }
      if (outcome === null || outcome === 'dead') {
        await markCatalogPreparation(quote.id, run.id, 'failed', 'catalog_recovery_exhausted');
        return await reply.status(502).send({ result: false, error: 'PART_DATA_PREPARATION_FAILED' });
      }
      const fresh = await loadOwnQuote(quote.id, request.user.mbId);
      if (fresh === null) return await reply.notFound('견적을 찾을 수 없습니다');
      return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
    } catch (error) {
      await markCatalogPreparation(quote.id, run.id, 'failed', error).catch(() => undefined);
      request.log.warn({ quoteId: String(quote.id), searchRunId: String(run.id), err: String(error) }, '부품 정보 준비 재시도 실패');
      return await reply.status(502).send({ result: false, error: 'PART_DATA_PREPARATION_FAILED' });
    }
  });

  // 엔진 잡과 무관한 영속 후보 비교 — 요청 후에도 고객이 자신의 선정 근거를 조회할 수 있다.
  fastify.get('/bom/quotes/:id/items/:itemId/candidates', {
    schema: { params: ItemParams, response: { 200: BomQuoteItemCandidatesResponse } },
  }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (!filterActiveQuoteItems(quote.items, quote.sheets).some((item) => item.id === request.params.itemId)) {
      return reply.notFound('견적 항목을 찾을 수 없습니다');
    }
    const data = await getQuoteItemCandidates(quote.id, request.params.itemId);
    if (data === null) return reply.notFound('견적 항목을 찾을 수 없습니다');
    return { result: true as const, data };
  });

  // 원본 추출값은 불변으로 두고 사용자가 보완한 유형별 조건으로 해당 행만 재검색한다.
  fastify.put('/bom/quotes/:id/items/:itemId/search-requirements', {
    schema: {
      params: ItemParams,
      body: BomQuoteSearchRequirementsBody,
      response: { 200: BomQuoteDetailResponse, 409: BizError, 502: BizError },
    },
  }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') {
      return reply.conflict('견적요청 후에는 검색조건을 변경할 수 없습니다');
    }
    if (quote.buildStatus !== 'ready') {
      return reply.conflict('시트 계산이 완료된 후 검색조건을 변경할 수 있습니다');
    }
    if (quote.enrichStatus === 'searching') {
      return reply.conflict('공급사 확인이 완료된 후 검색조건을 변경할 수 있습니다');
    }
    const item = filterActiveQuoteItems(quote.items, quote.sheets).find(
      (row) => row.id === request.params.itemId,
    );
    if (item === undefined) return reply.notFound('견적 항목을 찾을 수 없습니다');
    const componentId = toItemDto(item).sourceRow?.componentId;
    if (typeof componentId !== 'string' || componentId === '') {
      return reply.status(409).send({ result: false, error: 'SEARCH_COMPONENT_NOT_FOUND' });
    }

    const storedRequirements: BomQuoteSearchRequirementsType = {
      ...request.body,
      version: 'bom-user-search-requirements-v2',
      updatedAt: new Date().toISOString(),
      updatedBy: request.user.mbId,
    };
    const engineValidation = await validateEngineSearchRequirements(storedRequirements);
    if (engineValidation.status === 'invalid') {
      request.log.info({
        quoteId: String(quote.id),
        itemId: String(item.id),
        errors: engineValidation.errors,
      }, 'sp-engine 검색조건 정책 검증 실패');
      return reply.status(409).send({
        result: false,
        error: 'SEARCH_REQUIREMENTS_INVALID',
      });
    }
    if (engineValidation.status === 'unavailable') {
      request.log.warn({
        quoteId: String(quote.id),
        itemId: String(item.id),
        err: engineValidation.error,
      }, 'sp-engine 검색조건 정책 검증 호출 실패');
      return reply.status(502).send({
        result: false,
        error: 'SEARCH_REQUIREMENTS_VALIDATION_FAILED',
      });
    }
    const updated = await prisma.spBomQuoteItem.updateMany({
      where: { id: item.id, quoteId: quote.id },
      data: { searchRequirements: storedRequirements },
    });
    if (updated.count !== 1) {
      return reply.status(409).send({ result: false, error: 'SEARCH_REQUIREMENTS_UPDATE_LOST' });
    }

    try {
      const started = await autoEnrichQuote(
        quote.id,
        request.user.mbId,
        request.log,
        { force: true, componentIds: [componentId] },
      );
      if (!started) {
        return await reply.status(409).send({ result: false, error: 'SUPPLIER_SEARCH_NOT_STARTED' });
      }
    } catch (error) {
      request.log.warn({
        quoteId: String(quote.id),
        itemId: String(item.id),
        err: String(error),
      }, '사용자 검색조건 행 재검색 시작 실패');
      return reply.status(502).send({ result: false, error: 'SUPPLIER_SEARCH_FAILED' });
    }

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 인제스트 R/C 최소조건 후보로 외부 호출을 생략한 행에서만 사용자가 명시적으로
  // 기존 공급사 검색+인제스트 경로를 실행할 수 있다.
  fastify.post('/bom/quotes/:id/items/:itemId/supplier-search/external', {
    schema: {
      params: ItemParams,
      response: { 200: BomQuoteDetailResponse, 409: BizError, 502: BizError },
    },
  }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') {
      return reply.conflict('견적요청 후에는 공급사 추가 검색을 실행할 수 없습니다');
    }
    if (quote.buildStatus !== 'ready') {
      return reply.conflict('시트 계산이 완료된 후 공급사 추가 검색을 실행할 수 있습니다');
    }
    if (quote.enrichStatus === 'searching') {
      return reply.conflict('진행 중인 공급사 확인이 완료된 후 다시 시도해 주세요');
    }
    const item = filterActiveQuoteItems(quote.items, quote.sheets).find(
      (row) => row.id === request.params.itemId,
    );
    if (item === undefined) return reply.notFound('견적 항목을 찾을 수 없습니다');
    const componentId = toItemDto(item).sourceRow?.componentId;
    if (typeof componentId !== 'string' || componentId === '') {
      return reply.status(409).send({
        result: false,
        error: 'SEARCH_COMPONENT_NOT_FOUND',
      });
    }
    const localTrace = await loadLatestQuoteLocalCatalogTrace(
      quote.id,
      componentId,
    );
    if (
      localTrace?.catalogType !== 'ingested_rc'
      || localTrace.outcome !== 'selected'
    ) {
      return reply.status(409).send({
        result: false,
        error: 'EXTERNAL_SUPPLIER_SEARCH_NOT_AVAILABLE',
      });
    }

    try {
      const started = await autoEnrichQuote(
        quote.id,
        request.user.mbId,
        request.log,
        {
          force: true,
          componentIds: [componentId],
          bypassLocalCatalog: true,
        },
      );
      if (!started) {
        return await reply.status(409).send({
          result: false,
          error: 'SUPPLIER_SEARCH_NOT_STARTED',
        });
      }
    } catch (error) {
      request.log.warn({
        quoteId: String(quote.id),
        itemId: String(item.id),
        err: String(error),
      }, '인제스트 R/C 행 외부 공급사 추가 검색 시작 실패');
      return reply.status(502).send({
        result: false,
        error: 'SUPPLIER_SEARCH_FAILED',
      });
    }

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return {
      result: true as const,
      data: await toDetailDto(fresh, fresh.items, fresh.sheets),
    };
  });

  // 누락 수동소자 조건을 견적 단위로 한 번 승인하고 전체 공급사 판단을 다시 실행한다.
  fastify.put('/bom/quotes/:id/passive-defaults', {
    schema: {
      params: IdParams,
      body: BomQuotePassiveDefaultsBody,
      response: { 200: BomQuoteDetailResponse, 409: BizError, 502: BizError },
    },
  }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') {
      return reply.conflict('견적요청 후에는 기본 검색조건을 변경할 수 없습니다');
    }
    if (quote.buildStatus !== 'ready') {
      return reply.conflict('시트 계산이 완료된 후 기본 검색조건을 적용할 수 있습니다');
    }
    if (quote.enrichStatus === 'searching') {
      return reply.conflict('공급사 확인이 완료된 후 기본 검색조건을 적용할 수 있습니다');
    }

    try {
      const started = await autoEnrichQuote(
        quote.id,
        request.user.mbId,
        request.log,
        { force: true, passiveDefaults: request.body },
      );
      if (!started) {
        return await reply.status(409).send({
          result: false,
          error: 'SUPPLIER_SEARCH_NOT_STARTED',
        });
      }
    } catch (error) {
      request.log.warn({
        quoteId: String(quote.id),
        err: String(error),
      }, '견적 누락 수동소자 기본조건 검색 시작 실패');
      return reply.status(502).send({
        result: false,
        error: 'SUPPLIER_SEARCH_FAILED',
      });
    }

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return {
      result: true as const,
      data: await toDetailDto(fresh, fresh.items, fresh.sheets),
    };
  });

  // 후보/구매 조건 명시 선택 — 클라이언트 가격은 받지 않고 서버 스냅샷에서 합계를 재계산한다.
  fastify.post('/bom/quotes/:id/items/:itemId/selection', {
    schema: {
      params: ItemParams,
      body: BomQuoteCandidateSelectionBody,
      response: { 200: BomQuoteDetailResponse, 409: BizError },
    },
  }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') return reply.conflict('견적요청 후에는 후보를 변경할 수 없습니다');
    if (quote.buildStatus !== 'ready') return reply.conflict('시트 계산이 완료된 후 후보를 변경할 수 있습니다');
    if (quote.enrichStatus === 'searching') return reply.conflict('공급사 확인이 완료된 후 후보를 변경할 수 있습니다');
    const result = await applyQuoteCandidateSelection(
      quote.id,
      request.params.itemId,
      request.body.candidateKey,
      request.body.offerKey,
      request.user.mbId,
    );
    if (result !== 'ok') {
      const error = result === 'candidate-blocked'
        ? 'CANDIDATE_BLOCKED'
        : result === 'offer-not-found'
          ? 'OFFER_NOT_FOUND'
          : result === 'offer-not-priced'
            ? 'OFFER_NOT_PRICED'
            : 'CANDIDATE_NOT_FOUND';
      return reply.status(409).send({ result: false, error });
    }
    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 파싱 완료 결과 전체를 불변 AnalysisRun/Sheet/Component로 영속한다.
  // 이후 시트 선택·라인 생성은 엔진 인메모리 잡이 아니라 활성 분석 실행을 읽는다.
  fastify.post('/bom/quotes/:id/prepare', { schema: { params: IdParams, response: { 200: BomQuoteDetailResponse, 409: BizError, 502: BizError } } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') return reply.conflict('draft 상태에서만 가능합니다');
    if (quote.buildStatus !== 'parsing') {
      return { result: true as const, data: await toDetailDto(quote, quote.items, quote.sheets) };
    }
    if (quote.engineJobId === null) return reply.conflict('파싱 잡이 없습니다 — 다시 업로드해 주세요');

    let engineResult: unknown;
    try {
      const res = await engineFetch(`/jobs/${encodeURIComponent(quote.engineJobId)}/result`);
      if (!res.ok) {
        return await reply.status(409).send({ result: false, error: 'ENGINE_JOB_GONE' }); // 엔진 재시작 등 — 재업로드 안내
      }
      engineResult = await res.json();
    } catch {
      return reply.status(502).send({ result: false, error: 'BOM_ENGINE_UNREACHABLE' });
    }

    try {
      await persistBomAnalysisResult(quote.id, quote.engineJobId, engineResult);
    } catch (error) {
      if (error instanceof BomAnalysisContractError || (
        error instanceof Error && error.message.startsWith('ENGINE_')
      )) {
        request.log.error({ quoteId: String(quote.id), err: error }, 'BOM 분석 결과 계약 검증 실패');
        await prisma.spBomQuote.update({ where: { id: quote.id }, data: { buildStatus: 'failed' } });
        return reply.status(409).send({ result: false, error: 'INVALID_ENGINE_RESULT' });
      }
      throw error;
    }

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 고객이 선택한 시트만 라인·필요수량을 생성하고 공급사 검색을 시작한다.
  fastify.post('/bom/quotes/:id/build', { schema: { params: IdParams, body: BomQuoteBuildBody, response: { 200: BomQuoteDetailResponse, 409: BizError, 502: BizError } } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') return reply.conflict('draft 상태에서만 가능합니다');
    if (quote.buildStatus === 'ready') {
      return { result: true as const, data: await toDetailDto(quote, quote.items, quote.sheets) };
    }
    if (quote.buildStatus !== 'selecting') return reply.conflict('시트 분석 또는 다른 계산이 진행 중입니다');
    const requestedIndexes = request.body.sheetIndexes;
    const selectable = new Set(quote.sheets.filter((sheet) => sheet.status === 'parsed').map((sheet) => sheet.sheetIndex));
    if (requestedIndexes.some((index) => !selectable.has(index))) {
      return reply.status(409).send({ result: false, error: 'INVALID_SHEET_SELECTION' });
    }

    const engineResult = await loadActiveBomAnalysisResult(quote.id, requestedIndexes);
    if (engineResult === null) {
      return reply.status(409).send({ result: false, error: 'ANALYSIS_NOT_PERSISTED' });
    }

    const items = buildItemsFromEngineResult(engineResult, requestedIndexes);
    if (items.length === 0) {
      return reply.status(409).send({ result: false, error: 'NO_COMPONENTS_IN_SELECTED_SHEETS' });
    }
    if (items.length > 2_000) {
      return reply.status(409).send({ result: false, error: 'SELECTED_SHEETS_ITEM_LIMIT' });
    }
    const claimed = await prisma.spBomQuote.updateMany({
      where: { id: quote.id, buildStatus: 'selecting' },
      data: { buildStatus: 'building' },
    });
    if (claimed.count !== 1) return reply.conflict('다른 시트 계산이 진행 중입니다');

    const config = await getBomQuoteRuntimeConfig();
    try {
      for (const item of items) item.orderQty = neededQty(item.bomQty, quote.setQty, quote.spareQty);
      const computed = computeQuote(items, config.usdKrwRate, quote.shippingFee, quote.managementFee);
      // 라인·선택 시트·ready를 한 트랜잭션으로 공개한다.
      const willEnrich = quoteNeedsEnrichment(computed.items, config.freshnessHours);
      await persistQuoteComputed(quote.id, computed, config.usdKrwRate, {
        exchangeRateSnapshot: config.exchangeRateSnapshot,
        enrichStatus: willEnrich ? 'searching' : 'idle',
        buildStatus: 'ready',
        selectedSheetIndexes: requestedIndexes,
      });
    } catch (error) {
      await prisma.spBomQuote.updateMany({
        where: { id: quote.id, buildStatus: 'building' },
        data: { buildStatus: 'selecting' },
      });
      throw error;
    }

    // 조용한 자동 보강 — 검색 "시작"까지만 동기(수백 ms)로 확정. enrichStatus=searching 이
    // 응답에 실려 FE 가 즉시 "확인 중" 모드로 들어간다. 완료·결과 반영은 백그라운드.
    try {
      await autoEnrichQuote(quote.id, request.user.mbId, request.log);
    } catch (error: unknown) {
      request.log.warn({ quoteId: String(quote.id), err: String(error) }, '자동 보강 실패');
    }

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 계산 완료 후 기존 구성 시트를 제외·복원한다. 원본 분석, 라인 ID, 후보와 선택 이력은
  // 삭제하지 않고 selected만 바꿔 draft 안에서 되돌릴 수 있게 한다.
  fastify.put('/bom/quotes/:id/sheets', {
    schema: {
      params: IdParams,
      body: BomQuoteSheetSelectionBody,
      response: { 200: BomQuoteDetailResponse, 409: BizError },
    },
  }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') return reply.conflict('견적요청 후에는 시트를 변경할 수 없습니다');
    if (quote.buildStatus !== 'ready') return reply.conflict('시트 계산이 완료된 후 변경할 수 있습니다');
    if (quote.enrichStatus === 'searching') return reply.conflict('공급사 확인이 완료된 후 변경할 수 있습니다');

    const builtSheetIndexes = new Set(
      quote.items.flatMap((item) => item.sourceSheetIndex === null ? [] : [item.sourceSheetIndex]),
    );
    const selectableSheetIndexes = new Set(
      quote.sheets
        .filter((sheet) => sheet.status === 'parsed' && builtSheetIndexes.has(sheet.sheetIndex))
        .map((sheet) => sheet.sheetIndex),
    );
    const requestedIndexes = [...request.body.sheetIndexes].sort((left, right) => left - right);
    if (requestedIndexes.some((index) => !selectableSheetIndexes.has(index))) {
      return reply.status(409).send({ result: false, error: 'INVALID_SHEET_SELECTION' });
    }

    const currentIndexes = quote.sheets
      .filter((sheet) => sheet.selected)
      .map((sheet) => sheet.sheetIndex)
      .sort((left, right) => left - right);
    if (
      currentIndexes.length === requestedIndexes.length
      && currentIndexes.every((index, position) => index === requestedIndexes[position])
    ) {
      return { result: true as const, data: await toDetailDto(quote, quote.items, quote.sheets) };
    }

    const requested = new Set(requestedIndexes);
    const restored = new Set(requestedIndexes.filter((index) => !currentIndexes.includes(index)));
    const items = quote.items
      .filter((item) => item.sourceSheetIndex === null || requested.has(item.sourceSheetIndex))
      .map((row) => toItemDto(row));
    if (items.length === 0) {
      return reply.status(409).send({ result: false, error: 'NO_COMPONENTS_IN_SELECTED_SHEETS' });
    }

    // draft 재계산은 일반 PATCH와 같이 현재 실효 환율 스냅샷을 사용한다.
    const config = await getBomQuoteRuntimeConfig();
    const rate = config.usdKrwRate;
    let candidateSnapshots: Awaited<ReturnType<typeof repriceCandidateSelections>> = undefined;
    if (restored.size > 0) {
      for (const item of items) {
        if (item.sourceSheetIndex === null || !restored.has(item.sourceSheetIndex)) continue;
        item.orderQty = orderQtyForSets(item.bomQty, item.selectedOffer, quote.setQty, quote.spareQty);
      }
      candidateSnapshots = await repriceCandidateSelections(
        quote.id,
        items,
        quote.setQty,
        quote.spareQty,
        rate,
        config.exchangeRateSnapshot,
        request.log,
        quote.procurementMode as BomQuoteProcurementModeType,
      );
    }

    const computed = computeQuote(items, rate, quote.shippingFee, quote.managementFee);
    await persistQuoteComputed(quote.id, computed, rate, {
      exchangeRateSnapshot: config.exchangeRateSnapshot,
      selectedSheetIndexes: requestedIndexes,
      ...(candidateSnapshots === undefined
        ? {}
        : { candidateSnapshots, candidateSnapshotScope: 'partial' as const }),
    });

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 자동저장(디바운스) — 안정 itemId 기반 부분 갱신. 원본·엔진 판정은 서버에서만 보존한다.
  fastify.patch('/bom/quotes/:id', { schema: { params: IdParams, body: BomQuotePatchBody, response: { 200: BomQuoteDetailResponse } } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (quote.status !== 'draft') return reply.conflict('견적요청 후에는 수정할 수 없습니다');
    if (quote.buildStatus !== 'ready') return reply.conflict('시트 계산이 완료된 후 수정할 수 있습니다');
    if (quote.enrichStatus === 'searching') return reply.conflict('공급사 확인이 완료된 후 수정할 수 있습니다');

    const config = await getBomQuoteRuntimeConfig();
    const persistedItems = filterActiveQuoteItems(quote.items, quote.sheets).map((row) => toItemDto(row));
    const existingById = new Map(persistedItems.map((item) => [item.id, item] as const));
    const items: (BomQuoteItemType | BomQuoteItemInputType)[] = [...persistedItems];
    let confirmedQuantityNeedsInitialSearch = false;

    if (request.body.items !== undefined) {
      const seenIds = new Set<string>();
      // 선택 해제된 시트의 행도 (quoteId,rowIdx) 유니크를 차지한다 — 활성 행만 보면 번호가 겹쳐
      // P2002 로 자동저장이 계속 실패한다. 다른 추가 경로와 같이 저장된 전체 행을 기준으로 한다.
      let nextRowIdx = quote.items.reduce((max, item) => Math.max(max, item.rowIdx), -1) + 1;
      for (const edit of request.body.items) {
        if (edit.id === null) {
          const catalog = edit.catalogSelection;
          if (catalog === undefined) return reply.badRequest('신규 견적 행의 카탈로그 선택 정보가 없습니다');
          items.push({
            rowIdx: nextRowIdx,
            included: edit.included,
            mpn: catalog.mpn,
            manufacturerName: catalog.manufacturerName,
            description: catalog.description,
            bomQty: 1,
            orderQty: edit.orderQty,
            matchStatus: 'manual',
            matchEvidence: null,
            recommendedCandidateKey: null,
            selectedCandidateKey: null,
            selectionSource: 'catalog',
            partId: catalog.partId,
            selectedOffer: catalog.selectedOffer,
            sourceRow: null,
            sourceSheetIndex: null,
            sourceSheetName: null,
          });
          nextRowIdx += 1;
          continue;
        }

        if (seenIds.has(edit.id)) return reply.badRequest('중복된 견적 행 ID가 있습니다');
        seenIds.add(edit.id);
        const current = existingById.get(edit.id);
        if (current === undefined) return reply.badRequest('견적에 속하지 않은 행이 포함되어 있습니다');
        if (edit.confirmedBomQty !== undefined) {
          if (current.quantityState !== 'missing' && current.quantityState !== 'confirmed') {
            return reply.badRequest('수량 확인 대상이 아닌 견적 행입니다');
          }
          const confirmingMissingQuantity = current.quantityState === 'missing';
          if (
            quote.activeSupplierSearchRunId === null
            && current.matchStatus === 'none'
          ) {
            confirmedQuantityNeedsInitialSearch = true;
          }
          current.bomQty = edit.confirmedBomQty;
          // 최초 누락 수량 확인만 자동 포함한다. 이미 확인된 행의 후속 저장에서는 사용자가
          // 선택한 제외·복원 값을 존중해야 `제외`가 다음 PATCH 응답에서 되돌아가지 않는다.
          current.included = confirmingMissingQuantity ? true : edit.included;
          current.sourceRow = {
            ...(current.sourceRow ?? {}),
            quantityConfirmed: true,
          };
          current.quantityState = 'confirmed';
        } else {
          current.included = current.quantityState === 'missing'
            ? false
            : edit.included;
        }
        current.orderQty = edit.orderQty;

        const catalog = edit.catalogSelection;
        if (catalog === undefined) continue;
        const catalogChanged =
          catalog.partId !== current.partId ||
          catalog.selectedOffer?.supplier !== current.selectedOffer?.supplier ||
          catalog.selectedOffer?.supplierSku !== current.selectedOffer?.supplierSku ||
          catalog.selectedOffer?.packaging !== current.selectedOffer?.packaging;
        current.mpn = catalog.mpn;
        current.manufacturerName = catalog.manufacturerName;
        current.description = catalog.description;
        current.partId = catalog.partId;
        current.selectedOffer = catalog.selectedOffer;
        current.matchStatus = 'manual';
        current.selectionSource = 'catalog';
        if (!catalogChanged) continue;
        current.selectedCandidateKey = null;
        const evidence = current.matchEvidence;
        const nextEvidence: BomQuoteMatchEvidenceType | null = evidence === null
          ? null
          : {
              ...evidence,
              selectedCandidateKey: null,
              selectedTechnicalRank: null,
              selectedMpn: catalog.mpn,
              selectedManufacturer: catalog.manufacturerName,
              selectedSupplier: catalog.selectedOffer?.supplier ?? null,
              selectedSupplierSku: catalog.selectedOffer?.supplierSku ?? null,
              decisionReasonCodes: ['catalog-choice'],
              priceEvidence: null,
            };
        current.matchEvidence = nextEvidence;
      }
    }
    const nextSetQty = request.body.setQty ?? quote.setQty;
    const nextSpareQty = request.body.spareQty ?? quote.spareQty;
    const nextProcurementMode = request.body.procurementMode
      ?? (quote.procurementMode as BomQuoteProcurementModeType);
    // 구버전 빌드 또는 엔진 장애로 후보 스냅샷이 없는 견적은 먼저 최초 검색을 수행한다.
    // DB의 원본 수량은 아직 missing이어도 quoteNeedsEnrichment가 기술 검색 대상으로 보며,
    // 바로 아래 재평가가 새 후보를 confirmed 수량으로 다시 판정한 뒤 한 번에 저장한다.
    if (confirmedQuantityNeedsInitialSearch) {
      try {
        await autoEnrichQuote(
          quote.id,
          request.user.mbId,
          request.log,
          { procurementMode: nextProcurementMode },
        );
      } catch (error: unknown) {
        request.log.warn(
          { quoteId: String(quote.id), err: String(error) },
          'BOM 수량 확인 후 최초 자동 보강 실패',
        );
      }
    }
    // items/setQty/spareQty 를 하나도 건드리지 않는 PATCH(제목·메모 전용)는 재평가 대상 자체가
    // 없다 — 엔진 호출 없이 스킵한다. 엔진이 완전히 죽어 있어도 repriceCandidateSelections는
    // 더 이상 예외를 던지지 않으므로(실패 행은 stale 축퇴) 이 PATCH는 항상 200을 반환한다.
    const candidateSnapshots = patchNeedsCandidateReprice(request.body)
      ? await repriceCandidateSelections(
          quote.id,
          items,
          nextSetQty,
          nextSpareQty,
          config.usdKrwRate,
          config.exchangeRateSnapshot,
          request.log,
          nextProcurementMode,
        )
      : undefined;
    const computed = computeQuote(items, config.usdKrwRate, quote.shippingFee, quote.managementFee);
    await persistQuoteComputed(quote.id, computed, config.usdKrwRate, {
      exchangeRateSnapshot: config.exchangeRateSnapshot,
      ...(candidateSnapshots === undefined ? {} : { candidateSnapshots, candidateSnapshotScope: 'partial' as const }),
      ...(request.body.title !== undefined ? { title: request.body.title } : {}),
      ...(request.body.procurementMode !== undefined
        ? { procurementMode: request.body.procurementMode }
        : {}),
      ...(request.body.setQty !== undefined ? { setQty: request.body.setQty } : {}),
      ...(request.body.spareQty !== undefined ? { spareQty: request.body.spareQty } : {}),
      ...(request.body.customerMemo !== undefined ? { customerMemo: request.body.customerMemo } : {}),
    });

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 견적요청(RFQ) — 서버 재계산 후 동결(draft→requested)
  fastify.post('/bom/quotes/:id/request', { schema: { params: IdParams, body: BomQuoteRequestBody, response: { 200: BomQuoteDetailResponse } } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (!canTransition(quote.status, 'requested')) return reply.conflict('견적요청할 수 없는 상태입니다');
    if (quote.buildStatus !== 'ready') return reply.conflict('시트 계산이 완료된 후 견적요청할 수 있습니다');

    const items = filterActiveQuoteItems(quote.items, quote.sheets).map((row) => toItemDto(row));
    if (!items.some((i) => i.included)) return reply.badRequest('견적요청에 포함된 라인이 없습니다');

    // 요청한 뒤에는 고객이 고칠 수 없다. 세트 수를 바꾸던 때 수량이 남은 옛 초안도 여기서 맞춘다.
    stampUnselectedOrderQty(items, quote.setQty, quote.spareQty);
    const rate = quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed);
    const computed = computeQuote(items, rate, quote.shippingFee, quote.managementFee);
    await replaceQuoteItems(quote.id, computed.items);
    await prisma.spBomQuote.update({
      where: { id: quote.id },
      data: {
        title: request.body.title,
        status: 'requested',
        activeSearchCartKey: null,
        requestedAt: new Date(),
        itemsTotal: computed.itemsTotal,
        finalTotal: computed.finalTotal,
        uncostedCount: computed.uncostedCount,
      },
    });

    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // ── 주문 전환(D16, docs/SMARTBOM_PARTNER_RFQ.md §6) — 확정 견적 → 영카트 주문서 ──
  // 게이트: answered + confirmedTotal(관리자 확정가) 필수. 견적 전체 1건 = 카트 1행.
  // 이미 담긴 건 재사용(금액 동기화), 주문된 건 거부 — 상태는 ct/od 조인 파생.
  fastify.post('/bom/quotes/:id/order', { schema: { params: IdParams, response: { 200: BomQuoteOrderResponse, 409: BizError } } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    const cartId = request.user.cartId;
    if (cartId === undefined || cartId === '') {
      return reply.status(409).send({ result: false, error: 'NO_CART_ID' });
    }
    const result = await orderBomQuote(quote, cartId, clientIp(request), request.log);
    if (!result.ok) return reply.status(409).send({ result: false, error: result.error });
    await selectCartRows(cartId, [result.ctId]);
    return { result: true as const, data: { ctId: result.ctId, redirectUrl: result.redirectUrl } };
  });

  // ── 배치 주문(D17) — 여러 확정 견적을 한 주문으로(거버 /pcb-projects/order 미러) ──
  // 각 견적은 통째 카트 1행(D16-3 유지). 실패 건은 failed 로 보고하고 가능한 건만 진행,
  // 전부 실패면 409. ct_select 는 성공분 전체를 한 번에 세팅 → 주문서 직행.
  fastify.post('/bom/quotes/order', { schema: { body: BomQuoteOrderBatchBody, response: { 200: BomQuoteOrderBatchResponse, 409: BomQuoteOrderBatchError } } }, async (request, reply) => {
    const cartId = request.user.cartId;
    if (cartId === undefined || cartId === '') {
      return reply.status(409).send({ result: false as const, error: 'NO_CART_ID' });
    }
    const failed: { quoteId: string; error: string }[] = [];
    const ctIds: number[] = [];
    for (const id of request.body.ids) {
      const quote = await loadOwnQuote(BigInt(id), request.user.mbId);
      if (quote === null) {
        failed.push({ quoteId: id, error: 'NOT_FOUND' });
        continue;
      }
      const result = await orderBomQuote(quote, cartId, clientIp(request), request.log);
      if (!result.ok) {
        failed.push({ quoteId: id, error: result.error });
        continue;
      }
      ctIds.push(result.ctId);
    }
    if (ctIds.length === 0) {
      return reply.status(409).send({
        result: false as const,
        error: 'NO_ORDERABLE_ITEMS',
        ...(failed.length > 0 ? { failed } : {}),
      });
    }
    await selectCartRows(cartId, ctIds);
    return {
      result: true as const,
      data: {
        orderedCtIds: ctIds,
        redirectUrl: bomOrderformUrl,
        ...(failed.length > 0 ? { failed } : {}),
      },
    };
  });

  // 취소 — 요청·검토 중에서만(고객). 취소된 견적은 아무 일도 하지 않는 기록으로 남는다.
  fastify.post('/bom/quotes/:id/cancel', { schema: { params: IdParams, response: { 200: BomQuoteDetailResponse } } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    // 작성 중은 삭제로 정리한다 — 취소는 요청한 뒤(요청·검토 중)의 일이다. 화면 버튼과 같은 사전.
    if (!isCustomerCancelableBomQuoteStatus(quote.status)) {
      return reply.conflict('취소할 수 없는 상태입니다');
    }
    // 상태 조건부 전이 + RFQ 마감 + 검색 흔적 종결을 한 트랜잭션으로(lib/bom-quote-cancel.ts).
    // 관리자 회신 확정이 먼저 끝났다면 여기서 진다 — 둘 다 성공하던 겹침을 막는다.
    const outcome = await cancelBomQuoteByCustomer(quote.id);
    if (outcome === 'stale') {
      return reply.conflict('견적 상태가 바뀌어 취소하지 못했습니다. 화면을 새로 고쳐 확인해 주세요.');
    }
    const fresh = await loadOwnQuote(quote.id, request.user.mbId);
    if (fresh === null) return reply.notFound('견적을 찾을 수 없습니다');
    return { result: true as const, data: await toDetailDto(fresh, fresh.items, fresh.sheets) };
  });

  // 삭제 — 작성 중 한정(하드 삭제, 원본 파일도 정리). 취소 견적은 고객이 지울 수 없다:
  // 협력사 회신 같은 업무 기록이 함께 사라지므로 고지한 보존 기간 뒤 자동 정리가 지운다.
  fastify.delete('/bom/quotes/:id', { schema: { params: IdParams } }, async (request, reply) => {
    const quote = await loadOwnQuote(request.params.id, request.user.mbId);
    if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
    if (!isCustomerDeletableBomQuoteStatus(quote.status)) {
      return reply.conflict(CUSTOMER_DELETE_REFUSED_MESSAGE);
    }

    const files = await prisma.spFile.findMany({ where: { refType: FILE_REF_TYPE, refId: quote.id } });
    // 대형 견적은 cascade 자식이 수만 행이라 인터랙티브 트랜잭션(기본 5초)을 넘을 수 있다.
    // 문장 WHERE의 status 가드가 조회 후 상태 전이(draft→requested) 경쟁도 함께 막는다.
    const removed = await prisma.spBomQuote.deleteMany({
      where: {
        id: quote.id,
        mbId: request.user.mbId,
        status: { in: [...CUSTOMER_DELETABLE_BOM_QUOTE_STATUSES] },
      },
    });
    if (removed.count === 0) {
      return reply.conflict(CUSTOMER_DELETE_REFUSED_MESSAGE);
    }
    await prisma.spFile.deleteMany({ where: { refType: FILE_REF_TYPE, refId: quote.id } });
    for (const f of files) {
      void deleteFromFileServer(f.pathToken).catch(() => undefined); // 정리 실패는 무해(고아 파일)
    }
    return { result: true as const };
  });

  done();
};
