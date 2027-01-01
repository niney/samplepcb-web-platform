import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import {
  ADMIN_BOM_LIVE_SUPPLIERS,
  BomQuoteDecisionReason,
  BomQuoteExchangeRateSnapshot,
  BomQuoteSearchTraceStage,
  BomQuoteMatchEvidence,
  BomQuoteRequirementAssessment,
  BomQuoteSearchRequirements,
  BomQuoteSelectionSource,
  BomQuoteSelectedOffer,
  bomRequirementLabel,
  isCustomerCancelableBomQuoteStatus,
  type BomConfirmEngineVerdictType,
  type AdminBomQuoteDetailType,
  type AdminBomQuoteItemAddBodyType,
  type AdminBomQuoteItemRemoveBodyType,
  type AdminBomQuoteItemSelectionBodyType,
  type AdminBomQuoteSummaryType,
  type AdminBomSupplierAttemptSummaryType,
  type AdminBomSupplierComparisonRowType,
  type BomQuoteDetailType,
  type BomQuoteCandidateOfferType,
  type BomQuoteCandidateSafetyType,
  type BomQuoteCandidateType,
  type BomQuoteComparisonRowType,
  type BomQuoteComparisonType,
  type BomQuoteDecisionReasonType,
  type BomQuoteExchangeRateSnapshotType,
  type BomQuoteExtractionSourceType,
  type BomQuoteItemCandidatesType,
  type BomQuoteIdentityPreviewType,
  type BomQuoteItemInputType,
  type BomQuoteItemType,
  type BomQuoteLifecycleCodeType,
  type BomQuoteLifecycleSummaryType,
  type BomQuoteLocalCatalogTraceType,
  type BomQuoteLowerPriceAlternativeType,
  type BomQuoteMatchEvidenceType,
  type BomQuotePatchBodyType,
  type BomQuotePrintType,
  type BomQuoteProcurementModeType,
  type BomQuoteRecommendationTypeType,
  type BomQuoteReplacementSourceType,
  type BomQuoteRequirementAssessmentType,
  type BomQuoteSearchRequirementGuidanceType,
  type BomQuoteSelectionEventType,
  type BomQuoteSelectionSourceType,
  type BomQuoteSearchTraceSummaryType,
  type BomQuoteSearchTraceType,
  type BomQuoteSheetType,
  type BomQuoteSelectedOfferType,
  type BomQuoteSourceKindType,
  type BomQuoteStatusType,
  type BomQuoteSummaryType,
  type BomPartHitType,
  type BomSearchCartAddBodyType,
  type BomSearchCartItemPatchBodyType,
} from '@sp/api-contract';
import {
  applyQtyToOffer,
  bomQuoteLowerPriceAlternative,
  computeTotals,
  effectiveRfqReplyQty,
  isBomQuoteAlternativeReviewPending,
  neededQty,
  orderQtyForSets,
  normalizeMpn,
  pickBreak,
  pickDefaultOffer,
  stampOrderQty,
  toKrw,
  type BomOfferInput,
  type OfferPick,
  isBomQuoteAdminEditable,
} from '@sp/utils';
import { isServiceMbId } from './service-actor';
import { prisma } from './prisma';
import { getCanceledQuoteRetentionDays } from './bom-quote-retention-config';
import { deriveBomQuoteOrderProgress } from './order-progress';
import { engineFetch } from './engine-client';
import {
  getBomCartStates,
  getMembersByIds,
  getOrdererContactByOdId,
  getOrderInfoByCtId,
  isPaidOrderLineStatus,
  type G5Member,
} from './g5-db';
import { loadSmtParent } from './smartsmt-part-gate';
import {
  toAdminCaseCustomer,
  trimmedOrNull,
  type CaseOrdererInput,
} from './admin-case-customer';
import { buildEngineProcurementPolicy } from './bom-procurement-policy';
import { resolveManufacturer } from './manufacturer-alias';
import { PARTNER_SUPPLIER, SAMPLEPCB_SUPPLIER } from './parts-facts';
import { isCatalogInquiryOffer, partOffersForDisplay } from './parts-offer-kind';
import { getBomQuoteRuntimeConfig } from './exchange-rate';
import { asBomPartnerCurrency, buildPartnerRfqOffer, ensureQuotePartnerFx } from './bom-fx';
import { normalizeSupplierPackaging } from './supplier-packaging';
import {
  supplierRunLimitedComponentCount,
  supplierRunLimitSummary,
  supplierSearchLimitReasons,
} from './bom-supplier-operations';
import { applyLocalCatalogFallback } from './bom-local-catalog';
import { loadBomQuoteItemReviewStates, markUncheckedCustomerPicks } from './bom-admin-review';
import { singleSearchPartnerComparisonTarget } from './bom-single-search-comparison';

// 고객 BOM 견적 핵심 로직 — 회원/관리자 라우트가 공유. 설계: docs/BOM_QUOTE.md.
// 원칙: 수량·구매 조건은 스냅샷 박제가 단일 진실, 금액은 항상 서버가 스냅샷에서 재계산
// (클라 금액 불신 — 단 스냅샷 단가 자체는 엔진 공급사 검색을 서버가 기록한 값이고,
//  최종 확정가는 관리자 검토가 결정하는 RFQ 모델이라 조작 이득이 없다).

export type QuoteRow = Prisma.SpBomQuoteGetPayload<object>;
export type QuoteItemRow = Prisma.SpBomQuoteItemGetPayload<object>;
export type QuoteSheetRow = Prisma.SpBomQuoteSheetGetPayload<object>;
export type QuoteCandidateRow = Prisma.SpBomQuoteCandidateGetPayload<object>;
export type QuoteSelectionEventRow = Prisma.SpBomQuoteSelectionEventGetPayload<object>;

/**
 * 견적 화면·계산에 활성인 라인만 고른다. 수동 추가 행은 항상 활성이고, 업로드 행은
 * sp_bom_quote_sheet.selected가 단일 진실이다. 시트 스냅샷이 없는 구형 견적은 전 행을
 * 유지해 읽기 호환한다.
 */
export function filterActiveQuoteItems<
  TItem extends { sourceSheetIndex: number | null },
>(items: readonly TItem[], sheets: readonly { sheetIndex: number; selected: boolean }[]): TItem[] {
  if (sheets.length === 0) return [...items];
  const selected = new Set(sheets.filter((sheet) => sheet.selected).map((sheet) => sheet.sheetIndex));
  return items.filter((item) => item.sourceSheetIndex === null || selected.has(item.sourceSheetIndex));
}

/**
 * 현재 행의 기술 identity 후보 키. 협력사 구매조건을 선택하면 DB 포인터는 null이 되지만
 * 기술 판정 스냅샷은 유지되므로 matchEvidence의 선정 키를 안전한 폴백으로 사용한다.
 */
export function selectedTechnicalCandidateKey(item: {
  selectedCandidateKey: string | null;
  matchEvidence: unknown;
}): string | null {
  if (item.selectedCandidateKey !== null && item.selectedCandidateKey !== '') {
    return item.selectedCandidateKey;
  }
  const evidence = BomQuoteMatchEvidence.safeParse(item.matchEvidence);
  const key = evidence.success ? evidence.data.selectedCandidateKey : null;
  return key === null || key === '' ? null : key;
}

/**
 * 자체·외부 카탈로그 보강이 필요한지 판정한다.
 *
 * 수량 미입력 행은 견적 합계에서는 제외하지만, 기술 후보를 미리 선정하려면 최초 검색은
 * 필요하다. 이미 기술 선정된 수량 미입력 행은 다시 검색하지 않는다.
 */
export function quoteNeedsEnrichment(
  items: readonly {
    included: boolean;
    matchStatus: string;
    matchEvidence: unknown;
    sourceRow: Record<string, unknown> | null;
    selectedOffer: { fetchedAt: string } | null;
  }[],
  freshnessHours: number,
): boolean {
  const now = Date.now();
  const freshMs = freshnessHours * 3_600_000;
  return items.some((item) => {
    const quantityDeferredNeedsTechnicalSelection =
      item.sourceRow?.procurementDisposition === 'quantity_confirmation_required'
      && item.sourceRow.quantityConfirmed !== true
      && (item.matchEvidence === null || item.matchStatus === 'none');
    return quantityDeferredNeedsTechnicalSelection
      || (
        item.included
        && (
          item.matchEvidence === null
          || item.matchStatus === 'none'
          || (
            item.selectedOffer !== null
            && now - new Date(item.selectedOffer.fetchedAt).getTime() > freshMs
          )
        )
      );
  });
}

// ── 상태 전이 ────────────────────────────────────────────────────────────────
export const QUOTE_TRANSITIONS: Record<string, BomQuoteStatusType[]> = {
  draft: ['requested', 'canceled'],
  requested: ['reviewing', 'canceled'],
  reviewing: ['answered', 'canceled'],
  answered: ['closed'],
  closed: [],
  canceled: [],
};

export function canTransition(from: string, to: BomQuoteStatusType): boolean {
  return (QUOTE_TRANSITIONS[from] ?? []).includes(to);
}

/** 고객에게는 관리자가 회신을 확정한 뒤에만 회신 초안과 확정가를 공개한다. */
export function customerCanViewQuoteAnswer(status: string): boolean {
  return status === 'answered' || status === 'closed';
}

/** 선정 협력사가 여러 곳이면 전체 조달이 끝나는 가장 늦은 납기를 고객 납기로 사용한다. */
export function latestBomQuoteDeliveryDate(
  dates: readonly (Date | null)[],
): string | null {
  const latest = dates.reduce<Date | null>((current, date) => {
    if (date === null || Number.isNaN(date.getTime())) return current;
    return current === null || date.getTime() > current.getTime() ? date : current;
  }, null);
  return latest?.toISOString() ?? null;
}

// ── 엔진 파싱 결과 → 라인 초안 ───────────────────────────────────────────────
const EngineComponentLoose = z
  .object({
    part_number: z.string().nullish(),
    manufacturer: z.string().nullish(),
    description: z.string().nullish(),
    quantity: z.number().int().nullish(),
    procurement_disposition: z.enum(['eligible', 'excluded', 'quantity_confirmation_required']).optional(),
    reference_designators: z.array(z.string()).optional(),
    package: z.string().nullish(),
    value_raw: z.string().nullish(),
    sheet_name: z.string().optional(),
    sheet_index_0based: z.number().int().min(0),
    source_rows_1based: z.array(z.number().int()).optional(),
  })
  .passthrough();

const EngineSheetLoose = z
  .object({
    sheet_index_0based: z.number().int().min(0),
    sheet_name: z.string(),
    status: z.string(),
    component_count: z.number().int().min(0).default(0),
    warnings: z.array(z.string()).default([]),
    unparsed_reason: z.string().nullish(),
  })
  .passthrough();

const EngineResultLoose = z
  .object({
    components: z.array(EngineComponentLoose).default([]),
    sheets: z.array(EngineSheetLoose).default([]),
    source_file: z.string().default(''),
  })
  .passthrough();

const EnginePositiveDecimal = z.coerce.number().positive();

const EngineOfferProcurementDecision = z
  .object({
    procurement_policy_version: z.literal('supplier-procurement-decision-v1'),
    procurement_mode: z.enum(['sample', 'mass']).default('sample'),
    offer_key_version: z.enum(['supplier-offer-key-v1', 'supplier-offer-key-v2']),
    rank_scope: z.literal('identity_and_technical_evidence'),
    offer_key: z.string().regex(/^ok[12]:/).nullable(),
    calculation_status: z.enum(['calculated', 'unavailable', 'supplier_not_allowed']),
    required_quantity: z.number().int().positive().nullish(),
    order_quantity: z.number().int().positive().nullish(),
    applied_price_break_quantity: z.number().int().positive().nullish(),
    source_unit_price: EnginePositiveDecimal.nullish(),
    source_currency: z.string().nullish(),
    exchange_rate: EnginePositiveDecimal.nullish(),
    target_currency: z.string(),
    converted_unit_price: EnginePositiveDecimal.nullish(),
    line_total: EnginePositiveDecimal.nullish(),
    stock_short: z.boolean().nullish(),
    stock_short_quantity: z.number().int().min(0).nullish(),
    surplus_quantity: z.number().int().min(0).nullish(),
    excessive_order: z.boolean().nullish(),
    price_rank: z.number().int().positive().nullish(),
    purchase_fit_rank: z.number().int().positive().nullish(),
    purchasable: z.boolean(),
    recommendation: z.enum(['automatic', 'manual_review', 'none']),
    reason_codes: z.array(z.string()).default([]),
  })
  .passthrough()
  .superRefine((decision, ctx) => {
    const expectedPrefix = decision.offer_key_version === 'supplier-offer-key-v1' ? 'ok1:' : 'ok2:';
    if (decision.offer_key !== null && !decision.offer_key.startsWith(expectedPrefix)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['offer_key'],
        message: 'offer_key must match offer_key_version',
      });
    }
  });

const EngineSupplierOffer = z
  .object({
    supplier: z.string(),
    offer_kind: z.enum(['supplier_offer', 'manufacturer_catalog']).default('supplier_offer'),
    supplier_sku: z.string().nullish(),
    packaging: z.string().nullish(),
    stock: z.number().int().nullish(),
    moq: z.number().int().nullish(),
    order_multiple: z.number().int().nullish(),
    product_url: z.string().nullish(),
    lead_time: z.string().nullish(),
    price_breaks: z
      .array(
        z.object({
          quantity: z.number().int().positive(),
          unit_price: z.number().positive(),
          currency: z.string(),
        }),
      )
      .default([]),
    fetched_at: z.string(),
    procurement_decision: EngineOfferProcurementDecision.nullish(),
  })
  .passthrough();

const EngineLegacyCandidateDecision = z
  .object({
    policy_version: z.string(),
    selection_eligibility: z.enum(['automatic', 'manual_review', 'blocked']),
    selection_mode: z.enum(['exact', 'variant', 'spec-compatible', 'review']),
    auto_eligible: z.boolean(),
    manual_selectable: z.boolean(),
    reason_codes: z.array(z.string()).default([]),
    identity_key: z.string(),
    technical_evidence_key: z.string(),
    verified_requirement_count: z.number().int().min(0),
    required_requirement_count: z.number().int().min(0),
    verification_complete: z.boolean(),
    strict_category_coverage: z.boolean(),
    lifecycle_state: z.enum(['active', 'caution', 'unknown']),
    lifecycle_code: z.enum([
      'active',
      'nrnd',
      'eol',
      'discontinued',
      'obsolete',
      'inactive',
      'unknown',
    ]).optional(),
  })
  .passthrough();

const EngineRequirementAssessment = z.object({
  key: z.string(),
  comparison: z.enum(['eq', 'gte', 'lte', 'contains', 'category']),
  state: z.enum(['match', 'mismatch', 'missing', 'not_applicable', 'unverified']),
  verified: z.boolean(),
  source: z.enum(['bom', 'user', 'policy_default', 'unknown']).default('unknown'),
  expected_display: z.string().nullable(),
  actual_display: z.string().nullable(),
});

const EngineCandidateDecisionV1 = z
  .object({
    decision_policy_version: z.string(),
    category_policy_version: z.string(),
    identity_key_version: z.string(),
    evidence_key_version: z.string(),
    selection_recommendation_policy_version: z.string().optional(),
    match_relation: z.enum(['exact', 'variant', 'spec-compatible', 'unresolved']),
    selection_eligibility: z.enum(['automatic', 'manual_review', 'blocked']),
    auto_eligible: z.boolean(),
    manual_selectable: z.boolean(),
    reason_codes: z.array(z.string()).default([]),
    identity_key: z.string(),
    technical_evidence_key: z.string(),
    verified_requirement_count: z.number().int().min(0),
    required_requirement_count: z.number().int().min(0),
    requirement_assessments: z.array(EngineRequirementAssessment).default([]),
    verification_complete: z.boolean(),
    strict_category_coverage: z.boolean(),
    lifecycle_state: z.enum(['active', 'caution', 'unknown']),
    lifecycle_code: z.enum([
      'active',
      'nrnd',
      'eol',
      'discontinued',
      'obsolete',
      'inactive',
      'unknown',
    ]).optional(),
    technical_review_rank: z.number().int().min(1).nullish(),
    selection_recommendation: z.enum(['preselect', 'candidate_only', 'exclude']).optional(),
    review_recommended: z.boolean().optional(),
  })
  .passthrough();

const EngineCandidateDecision = z.union([
  EngineCandidateDecisionV1,
  EngineLegacyCandidateDecision,
]);

const EngineSupplierCandidate = z
  .object({
    status: z.string(),
    identity_confidence: z.number().default(0),
    specification_confidence: z.number().default(0),
    conflicts: z.array(z.string()).default([]),
    missing_requirements: z.array(z.string()).default([]),
    reasons: z.array(z.string()).default([]),
    corroborating_suppliers: z.array(z.string()).default([]),
    product: z
      .object({
        supplier: z.string(),
        supplier_product_id: z.string().nullish(),
        manufacturer_part_number: z.string(),
        manufacturer: z.string().nullish(),
        description: z.string().nullish(),
        category: z.string().nullish(),
        package: z.string().nullish(),
        lifecycle_status: z.string().nullish(),
        discontinued: z.boolean().nullish(),
        end_of_life: z.boolean().nullish(),
        last_buy_date: z.string().nullish(),
        replacement_for_mpn: z.string().nullish(),
        replacement_source: z.enum([
          'digikey_substitution',
          'mouser_suggested',
          'engine_stock_fallback',
          'engine_procurement_fallback',
          'engine_mpn_fallback',
        ]).nullish(),
        replacement_type: z.string().nullish(),
        datasheet_url: z.string().nullish(),
        image_url: z.string().nullish(),
        normalized_specs: z.record(z.string(), z.unknown()).default({}),
        attributes: z.record(z.string(), z.unknown()).default({}),
        offers: z.array(EngineSupplierOffer).default([]),
      })
      .passthrough(),
    package_comparison: z.record(z.string(), z.unknown()).nullish(),
    spec_comparisons: z.record(z.string(), z.unknown()).default({}),
    // 순차 배포 중 이전 엔진 결과도 읽되 자체 규칙으로 복원하지 않고 차단한다.
    decision: EngineCandidateDecision.nullish(),
  })
  .passthrough();

const EngineSupplierQuery = z
  .object({
    mode: z.string(),
    part_number: z.string().nullish(),
  })
  .passthrough();

const EngineSupplierSearchTraceAttempt = z.object({
  sequence: z.number().int().min(1),
  stage: BomQuoteSearchTraceStage,
  supplier: z.string(),
  strategy: z.string(),
  query: z.string(),
  source: z.enum([
    'live_api',
    'fresh_cache',
    'stale_cache',
    'coalesced',
    'prefetch_cache',
    'batch_reuse',
    'not_executed',
  ]),
  outcome: z.enum(['results', 'empty', 'error', 'skipped', 'budget_exhausted']),
  result_count: z.number().int().min(0),
  api_calls: z.number().int().min(0),
  http_attempt_count: z.number().int().min(0),
  elapsed_ms: z.number().min(0),
  fallback_reason: z.string().nullish(),
  error_type: z.string().nullish(),
});

const EngineSupplierSearchTrace = z.object({
  version: z.literal('supplier-search-trace-v1'),
  primary_query: z.string(),
  fallback_query: z.string().nullish(),
  fallback_used: z.boolean(),
  attempts: z.array(EngineSupplierSearchTraceAttempt),
});

const StoredPreferredLocalCatalogDecisionSummary = z.object({
  component_status: z.string(),
  procurement_status: z.string().nullish(),
  selection_application_state: z
    .enum(['automatic_selected', 'provisional_selected', 'not_selected'])
    .nullish(),
  primary_unavailability_reason: z.string().nullish(),
  recommendation_reason_codes: z.array(z.string()).default([]),
  automatic_candidate_count: z.number().int().min(0),
  review_candidate_count: z.number().int().min(0),
  blocked_candidate_count: z.number().int().min(0),
  unclassified_candidate_count: z.number().int().min(0),
  reason_counts: z.array(z.object({
    kind: z.enum(['conflict', 'missing_requirement', 'decision']),
    code: z.string(),
    count: z.number().int().min(1),
  })).default([]),
  representative_candidate: z.object({
    mpn: z.string(),
    manufacturer_name: z.string().nullish(),
    status: z.string(),
    selection_eligibility: z.enum(['automatic', 'manual_review', 'blocked']).nullish(),
    verified_requirement_count: z.number().int().min(0),
    required_requirement_count: z.number().int().min(0),
    conflicts: z.array(z.string()).default([]),
    missing_requirements: z.array(z.string()).default([]),
    reason_codes: z.array(z.string()).default([]),
    requirement_assessments: z.array(EngineRequirementAssessment).default([]),
  }).nullish(),
});

const StoredPreferredLocalCatalogPreflight = z
  .object({
    local_catalog: z.object({
      version: z.enum([
        'samplepcb-local-catalog-trace-v1',
        'local-catalog-trace-v2',
        'local-catalog-trace-v3',
      ]),
      components: z.array(
        z.object({
          component_id: z.string(),
          catalog_type: z.enum([
            'samplepcb_rc',
            'connector',
            'ingested_rc',
          ]).optional(),
          query: z.string(),
          outcome: z.enum([
            'selected',
            'no_candidates',
            'rejected',
            'skipped',
            'error',
          ]),
          candidate_count: z.number().int().min(0),
          evaluated_candidate_count: z.number().int().min(0),
          selected_candidate_count: z.number().int().min(0),
          api_calls: z.literal(0),
          elapsed_ms: z.number().min(0),
          reason: z.string().nullish(),
          decision_summary: StoredPreferredLocalCatalogDecisionSummary.nullish(),
        }),
      ),
    }),
  })
  .passthrough();

const EngineProcurementUnavailabilityReason = z.enum([
  'out_of_stock',
  'insufficient_stock',
  'stock_unverified',
  'catalog_inquiry',
  'price_unavailable',
  'technical_unavailable',
  'supplier_unavailable',
  'no_offer',
  'input_incomplete',
  'other',
]);
type EngineProcurementUnavailabilityReasonType = z.infer<
  typeof EngineProcurementUnavailabilityReason
>;

const EngineComponentProcurementDecisionV1 = z
  .object({
    procurement_policy_version: z.literal('supplier-procurement-decision-v1'),
    selection_application_policy_version: z.literal('supplier-selection-application-v1'),
    status: z.enum([
      'automatic_recommended',
      'review_recommended',
      'no_recommendation',
      'input_incomplete',
    ]),
    selection_application_state: z.enum([
      'automatic_selected',
      'provisional_selected',
      'not_selected',
    ]),
    confirmation_required: z.boolean(),
    unavailability_reason_policy_version: z
      .literal('supplier-procurement-unavailability-v1')
      .optional(),
    primary_unavailability_reason: EngineProcurementUnavailabilityReason.nullish(),
    required_quantity: z.number().int().positive().nullish(),
    target_currency: z.string(),
    currency_rate_snapshot_id: z.string().min(1),
    currency_rate_as_of: z.string().datetime({ offset: true }),
    currency_rate_source: z.string().min(1),
    technical_preselection_identity_key: z.string().startsWith('ik1:').nullish(),
    technical_preselection_evidence_key: z.string().startsWith('ek1:').nullish(),
    automatic_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    review_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    recommendation_reason_codes: z.array(z.string()).default([]),
  })
  .passthrough();

const EngineComponentProcurementDecisionV2 = z
  .object({
    procurement_policy_version: z.literal('supplier-procurement-decision-v1'),
    selection_application_policy_version: z.literal('supplier-selection-application-v2'),
    status: z.enum([
      'automatic_recommended',
      'review_recommended',
      'no_recommendation',
      'input_incomplete',
    ]),
    selection_application_state: z.enum([
      'automatic_selected',
      'provisional_selected',
      'not_selected',
    ]),
    confirmation_required: z.boolean(),
    unavailability_reason_policy_version: z
      .literal('supplier-procurement-unavailability-v1')
      .optional(),
    primary_unavailability_reason: EngineProcurementUnavailabilityReason.nullish(),
    required_quantity: z.number().int().positive().nullish(),
    target_currency: z.string(),
    currency_rate_snapshot_id: z.string().min(1),
    currency_rate_as_of: z.string().datetime({ offset: true }),
    currency_rate_source: z.string().min(1),
    technical_preselection_identity_key: z.string().startsWith('ik1:').nullish(),
    technical_preselection_evidence_key: z.string().startsWith('ek1:').nullish(),
    application_candidate_identity_key: z.string().startsWith('ik1:').nullish(),
    application_candidate_evidence_key: z.string().startsWith('ek1:').nullish(),
    technical_fallback_used: z.boolean(),
    automatic_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    review_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    recommendation_reason_codes: z.array(z.string()).default([]),
  })
  .passthrough();

const EngineComponentProcurementDecisionV3 = z
  .object({
    procurement_policy_version: z.literal('supplier-procurement-decision-v1'),
    selection_application_policy_version: z.literal('supplier-selection-application-v3'),
    status: z.enum([
      'automatic_recommended',
      'review_recommended',
      'catalog_selected',
      'no_recommendation',
      'input_incomplete',
    ]),
    selection_application_state: z.enum([
      'automatic_selected',
      'provisional_selected',
      'not_selected',
    ]),
    confirmation_required: z.boolean(),
    unavailability_reason_policy_version: z
      .literal('supplier-procurement-unavailability-v1')
      .optional(),
    primary_unavailability_reason: EngineProcurementUnavailabilityReason.nullish(),
    required_quantity: z.number().int().positive().nullish(),
    target_currency: z.string(),
    currency_rate_snapshot_id: z.string().min(1),
    currency_rate_as_of: z.string().datetime({ offset: true }),
    currency_rate_source: z.string().min(1),
    technical_preselection_identity_key: z.string().startsWith('ik1:').nullish(),
    technical_preselection_evidence_key: z.string().startsWith('ek1:').nullish(),
    application_candidate_identity_key: z.string().startsWith('ik1:').nullish(),
    application_candidate_evidence_key: z.string().startsWith('ek1:').nullish(),
    technical_fallback_used: z.boolean(),
    price_optimization_used: z.boolean(),
    automatic_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    review_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    recommendation_reason_codes: z.array(z.string()).default([]),
  })
  .passthrough();

const EngineComponentProcurementDecisionV4 = z
  .object({
    procurement_policy_version: z.literal('supplier-procurement-decision-v1'),
    selection_application_policy_version: z.literal('supplier-selection-application-v4'),
    procurement_mode: z.enum(['sample', 'mass']),
    status: z.enum([
      'automatic_recommended',
      'review_recommended',
      'catalog_selected',
      'no_recommendation',
      'input_incomplete',
    ]),
    selection_application_state: z.enum([
      'automatic_selected',
      'provisional_selected',
      'not_selected',
    ]),
    confirmation_required: z.boolean(),
    unavailability_reason_policy_version: z
      .literal('supplier-procurement-unavailability-v1')
      .optional(),
    primary_unavailability_reason: EngineProcurementUnavailabilityReason.nullish(),
    required_quantity: z.number().int().positive().nullish(),
    target_currency: z.string(),
    currency_rate_snapshot_id: z.string().min(1),
    currency_rate_as_of: z.string().datetime({ offset: true }),
    currency_rate_source: z.string().min(1),
    technical_preselection_identity_key: z.string().startsWith('ik1:').nullish(),
    technical_preselection_evidence_key: z.string().startsWith('ek1:').nullish(),
    application_candidate_identity_key: z.string().startsWith('ik1:').nullish(),
    application_candidate_evidence_key: z.string().startsWith('ek1:').nullish(),
    technical_fallback_used: z.boolean(),
    price_optimization_used: z.boolean(),
    packaging_preference_used: z.boolean(),
    automatic_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    review_offer_key: z.string().regex(/^ok[12]:/).nullish(),
    recommendation_reason_codes: z.array(z.string()).default([]),
    /** 고른 것보다 훨씬 싼데 수명 정보만 없는 후보가 있다는 알림. 선정은 바꾸지 않는다. */
    lower_price_notice: z
      .object({ offer_key: z.string(), line_total: EnginePositiveDecimal })
      .passthrough()
      .nullish(),
  })
  .passthrough();

const EngineComponentProcurementDecision = z.discriminatedUnion(
  'selection_application_policy_version',
  [
    EngineComponentProcurementDecisionV1,
    EngineComponentProcurementDecisionV2,
    EngineComponentProcurementDecisionV3,
    EngineComponentProcurementDecisionV4,
  ],
);

const EngineSupplierComponent = z
  .object({
    component_id: z.string(),
    mode: z.string().optional(),
    status: z.string(),
    procurement_disposition: z.enum(['eligible', 'excluded', 'quantity_confirmation_required']).default('eligible'),
    quantity_resolution: z.enum(['verified', 'conflict', 'missing']).default('verified'),
    disposition_reason_codes: z.array(z.string()).default([]),
    query: EngineSupplierQuery.nullish(),
    initial_query: EngineSupplierQuery.nullish(),
    identity_fallback: z.boolean().default(false),
    search_scope: z.enum([
      'part_number',
      'manufacturer_spec',
      'any_vendor_spec',
      'not_searchable',
    ]).default('not_searchable'),
    requirement_guidance: z.object({
      policy_version: z.literal('bom-search-requirement-policy-v1'),
      component_type: z.enum([
        'resistor',
        'capacitor',
        'inductor',
        'diode',
        'transistor',
        'led',
        'crystal',
        'connector',
        'switch',
      ]).nullable(),
      readiness: z.enum(['searchable', 'needs_user_input', 'excluded']),
      required_fields: z.array(z.string()).default([]),
      missing_fields: z.array(z.string()).default([]),
      values: z.record(z.string(), z.unknown()).default({}),
    }).nullish(),
    // trace는 관측 전용이다. 엔진이 enum을 확장해도 후보·조달 계약 파싱을 막지 않도록
    // component 본체와 분리해 아래에서 독립적으로 검증한다.
    search_trace: z.unknown().nullish(),
    candidates: z.array(EngineSupplierCandidate).default([]),
    procurement_decision: EngineComponentProcurementDecision.nullish(),
    warnings: z.array(z.string()).default([]),
  })
  .passthrough();

const EngineSupplierEnvelope = z
  .object({
    supplier_search_schema_version: z.string().optional(),
    procurement_decision_contract_status: z.string().optional(),
    search: z
      .object({
        search_schema_version: z.string().optional(),
        components: z.array(EngineSupplierComponent).default([]),
        api_calls: z.number().int().min(0).default(0),
        cache_hits: z.number().int().min(0).default(0),
      })
      .passthrough(),
  })
  .passthrough();

// 벌크 재평가 응답 — 컴포넌트별로 ok/error 가 격리되어 온다(한 컴포넌트 실패가 배치 전체를
// 실패시키지 않는다). requested_offer 는 Node 선정 경로가 쓰지 않아 느슨하게 통과시킨다.
const EngineProcurementReevaluationBatchItem = z.discriminatedUnion('status', [
  z
    .object({
      component_id: z.string(),
      status: z.literal('ok'),
      candidates: z.array(EngineSupplierCandidate),
      procurement_decision: EngineComponentProcurementDecision,
    })
    .passthrough(),
  z
    .object({
      component_id: z.string(),
      status: z.literal('error'),
      error_code: z.string().nullish(),
    })
    .passthrough(),
]);

const EngineProcurementReevaluationBatchResponse = z
  .object({
    components: z.array(EngineProcurementReevaluationBatchItem),
  })
  .passthrough();

type EngineSupplierCandidateType = z.infer<typeof EngineSupplierCandidate>;
type EngineSupplierComponentType = z.infer<typeof EngineSupplierComponent>;
type EngineCandidateDecisionType = z.infer<typeof EngineCandidateDecision>;
type EngineSupplierSearchTraceType = z.infer<typeof EngineSupplierSearchTrace>;

interface ParsedEngineSearchTrace {
  trace: EngineSupplierSearchTraceType | null;
  issues: { code: string; path: string }[];
}

function parseEngineSearchTrace(value: unknown): ParsedEngineSearchTrace {
  if (value === null || value === undefined) return { trace: null, issues: [] };
  const parsed = EngineSupplierSearchTrace.safeParse(value);
  if (parsed.success) return { trace: parsed.data, issues: [] };
  return {
    trace: null,
    issues: parsed.error.issues.map((issue) => ({
      code: issue.code,
      path: issue.path.join('.'),
    })),
  };
}

function quoteSearchTrace(trace: EngineSupplierSearchTraceType): BomQuoteSearchTraceType {
  return {
    version: trace.version,
    primaryQuery: trace.primary_query,
    fallbackQuery: trace.fallback_query ?? null,
    fallbackUsed: trace.fallback_used,
    attemptCount: trace.attempts.length,
    attempts: trace.attempts.map((attempt) => ({
      sequence: attempt.sequence,
      stage: attempt.stage,
      supplier: attempt.supplier,
      strategy: attempt.strategy,
      query: attempt.query,
      source: attempt.source,
      outcome: attempt.outcome,
      resultCount: attempt.result_count,
      apiCalls: attempt.api_calls,
      httpAttemptCount: attempt.http_attempt_count,
      elapsedMs: attempt.elapsed_ms,
      fallbackReason: attempt.fallback_reason ?? null,
      errorType: attempt.error_type ?? null,
    })),
  };
}

export function quoteLocalCatalogTrace(
  preflight: unknown,
  componentId: string,
): BomQuoteLocalCatalogTraceType | null {
  const parsed = StoredPreferredLocalCatalogPreflight.safeParse(preflight);
  if (!parsed.success) return null;
  const trace = parsed.data.local_catalog.components.find(
    (component) => component.component_id === componentId,
  );
  if (trace === undefined) return null;
  const catalogType = parsed.data.local_catalog.version === 'samplepcb-local-catalog-trace-v1'
    ? 'samplepcb_rc'
    : trace.catalog_type;
  if (catalogType === undefined) return null;
  const decisionSummary = trace.decision_summary;
  const representative = decisionSummary?.representative_candidate;
  return {
    version: 'local-catalog-trace-v3',
    catalogType,
    query: trace.query,
    outcome: trace.outcome,
    candidateCount: trace.candidate_count,
    evaluatedCandidateCount: trace.evaluated_candidate_count,
    selectedCandidateCount: trace.selected_candidate_count,
    apiCalls: trace.api_calls,
    elapsedMs: trace.elapsed_ms,
    reason: trace.reason ?? null,
    decisionSummary: decisionSummary === null || decisionSummary === undefined
      ? null
      : {
          componentStatus: decisionSummary.component_status,
          procurementStatus: decisionSummary.procurement_status ?? null,
          selectionApplicationState:
            decisionSummary.selection_application_state ?? null,
          primaryUnavailabilityReason:
            decisionSummary.primary_unavailability_reason ?? null,
          recommendationReasonCodes:
            decisionSummary.recommendation_reason_codes,
          automaticCandidateCount: decisionSummary.automatic_candidate_count,
          reviewCandidateCount: decisionSummary.review_candidate_count,
          blockedCandidateCount: decisionSummary.blocked_candidate_count,
          unclassifiedCandidateCount:
            decisionSummary.unclassified_candidate_count,
          reasonCounts: decisionSummary.reason_counts,
          representativeCandidate: representative === null || representative === undefined
            ? null
            : {
                mpn: representative.mpn,
                manufacturerName: representative.manufacturer_name ?? null,
                status: representative.status,
                selectionEligibility:
                  representative.selection_eligibility ?? null,
                verifiedRequirementCount:
                  representative.verified_requirement_count,
                requiredRequirementCount:
                  representative.required_requirement_count,
                conflicts: representative.conflicts,
                missingRequirements: representative.missing_requirements,
                reasonCodes: representative.reason_codes,
                requirementAssessments:
                  representative.requirement_assessments.map((assessment) => ({
                    key: assessment.key,
                    comparison: assessment.comparison,
                    state: assessment.state,
                    verified: assessment.verified,
                    expectedDisplay: assessment.expected_display ?? null,
                    actualDisplay: assessment.actual_display ?? null,
                    source: assessment.source,
                  })),
              },
        },
  };
}

function supplierSearchRunTargetsComponent(
  options: Prisma.JsonValue,
  componentId: string,
): boolean {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    return true;
  }
  const componentIds = options.component_ids;
  if (!Array.isArray(componentIds) || componentIds.length === 0) return true;
  return componentIds.some((value) => value === componentId);
}

function supplierSearchRunBypassesLocalCatalog(
  options: Prisma.JsonValue,
): boolean {
  return options !== null
    && typeof options === 'object'
    && !Array.isArray(options)
    && options.local_catalog_bypass === true;
}

/**
 * 다른 행의 후속 재검색이 active run을 바꿔도 이 행의 실험 출처를 잃지 않도록
 * 가장 최근에 이 component를 대상으로 한 실행을 찾는다. 명시적 외부 검색 실행은
 * 이전 로컬 trace를 가려 버튼이 반복 노출되지 않게 한다.
 */
export async function loadLatestQuoteLocalCatalogTrace(
  quoteId: bigint,
  componentId: string,
): Promise<BomQuoteLocalCatalogTraceType | null> {
  // 답은 대개 가장 최근 실행에 있다. 실행 행의 preflight 는 대형 BOM 에서 수 MB 라, 한 번에
  // 많이 끌어오면 후보 패널을 열 때마다 수십 MB 를 읽는다 — 작은 페이지로 필요한 데까지만 간다.
  const pageSize = 3;
  let cursorId: bigint | null = null;
  for (;;) {
    const runs: {
      id: bigint;
      status: string;
      options: Prisma.JsonValue;
      preflight: Prisma.JsonValue | null;
    }[] = await prisma.spBomSupplierSearchRun.findMany({
      where: { quoteId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: pageSize,
      ...(cursorId === null ? {} : { cursor: { id: cursorId }, skip: 1 }),
      select: { id: true, status: true, options: true, preflight: true },
    });
    for (const run of runs) {
      // 로컬 선정 행은 이후 외부 검색 대상에서 제거되므로 persisted
      // options.component_ids에는 포함되지 않는다. preflight에 이 행의 로컬
      // trace가 있으면 해당 실행이 실제로 평가한 것이므로 이를 먼저 신뢰한다.
      const localTrace = quoteLocalCatalogTrace(run.preflight, componentId);
      if (localTrace !== null) {
        if (run.status === 'failed' && localTrace.outcome !== 'selected') {
          continue;
        }
        return localTrace;
      }
      if (!supplierSearchRunTargetsComponent(run.options, componentId)) {
        continue;
      }
      if (run.status === 'failed') {
        continue;
      }
      if (supplierSearchRunBypassesLocalCatalog(run.options)) return null;
      return null;
    }
    if (runs.length < pageSize) return null;
    cursorId = runs.at(-1)?.id ?? null;
    if (cursorId === null) return null;
  }
}

function searchTraceSummary(
  trace: EngineSupplierSearchTraceType | null | undefined,
  warnings: readonly string[] = [],
): BomQuoteSearchTraceSummaryType | null {
  if (trace === null || trace === undefined) return null;
  const projected = quoteSearchTrace(trace);
  const limitReasons = supplierSearchLimitReasons(trace, warnings);
  return {
    version: projected.version,
    primaryQuery: projected.primaryQuery,
    fallbackQuery: projected.fallbackQuery,
    fallbackUsed: projected.fallbackUsed,
    attemptCount: projected.attemptCount,
    ...(limitReasons.length > 0 ? { limitReasons } : {}),
  };
}

export const BOM_ENGINE_SELECTION_POLICY_VERSION = 'engine-procurement-projection-v14';
const SUPPORTED_ENGINE_CANDIDATE_POLICY_VERSIONS: ReadonlySet<string> = new Set([
  'supplier-candidate-decision-v1',
  'supplier-candidate-decision-v2',
  'supplier-candidate-decision-v3',
  'supplier-candidate-decision-v4',
]);
const SUPPORTED_ENGINE_LEGACY_CANDIDATE_POLICY_VERSION = 'supplier-candidate-decision-v1';
const SUPPORTED_ENGINE_CATEGORY_POLICY_VERSIONS: ReadonlySet<string> = new Set([
  'candidate-category-policy-v1',
  'candidate-category-policy-v2',
]);
const SUPPORTED_ENGINE_IDENTITY_KEY_VERSION = 'candidate-identity-key-v1';
const SUPPORTED_ENGINE_EVIDENCE_KEY_VERSION = 'candidate-evidence-key-v1';
const SUPPORTED_ENGINE_SELECTION_RECOMMENDATION_POLICY_VERSION = 'candidate-selection-recommendation-v1';

/** 엔진 시트 결과를 고객·관리자 공용 선택 스냅샷으로 축약한다. */
export function extractEngineSheets(result: unknown): BomQuoteSheetType[] {
  const parsed = EngineResultLoose.safeParse(result);
  if (!parsed.success) return [];
  return parsed.data.sheets.map((sheet) => ({
    sheetIndex: sheet.sheet_index_0based,
    sheetName: sheet.sheet_name.slice(0, 191),
    status: sheet.status === 'parsed' ? 'parsed' : sheet.status === 'not_bom' ? 'not_bom' : 'error',
    componentCount: sheet.component_count,
    selected: false,
    hasItems: false,
    failureReason: sheet.unparsed_reason?.slice(0, 500) ?? null,
    warnings: sheet.warnings,
  }));
}

/**
 * G-shape 파싱 결과에서 견적 라인 초안 생성.
 *
 * 선택한 시트에서 엔진이 컴포넌트로 판정한 행은 MPN 유무와 관계없이 모두 보존한다.
 * 순서는 워크북 시트 순서 → 원본 행 번호 → 엔진 입력 순서로 고정한다. MPN이 없는
 * 행은 빈 문자열로 두어 value_raw를 MPN처럼 카탈로그에 오매칭하지 않는다.
 */
export function buildItemsFromEngineResult(
  result: unknown,
  selectedSheetIndexes: readonly number[],
): BomQuoteItemInputType[] {
  const parsed = EngineResultLoose.safeParse(result);
  if (!parsed.success) return [];
  const selected = new Set(selectedSheetIndexes);
  const components = parsed.data.components
    .map((component, inputIndex) => ({ component, inputIndex }))
    .filter(({ component }) => selected.has(component.sheet_index_0based))
    .sort((a, b) => {
      const sheetOrder = a.component.sheet_index_0based - b.component.sheet_index_0based;
      if (sheetOrder !== 0) return sheetOrder;
      const aRow = Math.min(...(a.component.source_rows_1based ?? []), Number.MAX_SAFE_INTEGER);
      const bRow = Math.min(...(b.component.source_rows_1based ?? []), Number.MAX_SAFE_INTEGER);
      return aRow - bRow || a.inputIndex - b.inputIndex;
    });
  const items: BomQuoteItemInputType[] = [];
  for (const { component: c } of components) {
    const mpn = (c.part_number ?? '').trim();
    const sourceRows = c.source_rows_1based ?? [];
    const componentId = createHash('sha256')
      .update(`${parsed.data.source_file}\0${String(c.sheet_index_0based)}\0${sourceRows.join(',')}`)
      .digest('hex')
      .slice(0, 24);
    items.push({
      rowIdx: items.length,
      included: c.procurement_disposition === 'eligible',
      mpn: mpn.slice(0, 191),
      manufacturerName: c.manufacturer?.trim().slice(0, 191) ?? null,
      description: c.description?.trim().slice(0, 1000) ?? null,
      bomQty: Math.max(1, c.quantity ?? 1),
      orderQty: 0, // 매칭 전 — 세트·여분을 반영한 필요수량은 sp-node가 채운다
      matchStatus: 'none',
      matchEvidence: null,
      recommendedCandidateKey: null,
      selectedCandidateKey: null,
      selectionSource: 'none',
      partId: null,
      selectedOffer: null,
      sourceSheetIndex: c.sheet_index_0based,
      sourceSheetName: c.sheet_name?.slice(0, 191) ?? null,
      sourceRow: {
        sheetName: c.sheet_name ?? null,
        sourceRows,
        componentId,
        referenceDesignators: c.reference_designators ?? [],
        packageCode: c.package ?? null,
        valueRaw: c.value_raw ?? null,
        inputPartNumber: mpn === '' ? null : mpn,
        inputManufacturer: c.manufacturer ?? null,
        procurementDisposition: c.procurement_disposition,
        quantityResolution: c.quantity_resolution,
        quantityConfirmed: false,
      },
    });
  }
  return items;
}

// ── 공급사 구매 조건 변환 + 재계산 ───────────────────────────────────────────────

export type PartWithOffers = Prisma.SpPartGetPayload<{ include: { offers: { include: { priceBreaks: true } } } }>;

// 단일 검색 라우트(bom.ts)도 대표 구매 조건 계산에 재사용한다.
export function toOfferInputs(part: PartWithOffers): BomOfferInput[] {
  return part.offers
    .filter((o) => o.supplier !== SAMPLEPCB_SUPPLIER)
    .map((o) => ({
      supplier: o.supplier,
      supplierSku: o.supplierSku,
      packaging: normalizeSupplierPackaging(o.supplier, o.packaging),
      currency: o.currency,
      stock: o.stock,
      moq: o.moq,
      orderMultiple: o.orderMultiple,
      fetchedAt: o.fetchedAt.toISOString(),
      priceBreaks: o.priceBreaks.map((pb) => ({ qty: pb.qty, price: Number(pb.price), currency: pb.currency })),
    }));
}

function snapshotFromPick(pick: OfferPick, pinned: boolean, offerKey: string | null = null): BomQuoteSelectedOfferType {
  return {
    offerKey,
    supplier: pick.offer.supplier,
    supplierSku: pick.offer.supplierSku,
    packaging: pick.offer.packaging,
    breakQty: pick.breakQty,
    unitPrice: pick.unitPrice,
    currency: pick.currency,
    unitPriceKrw: pick.unitPriceKrw,
    moq: pick.offer.moq,
    orderMultiple: pick.offer.orderMultiple,
    stock: pick.offer.stock,
    priceBreaks: pick.offer.priceBreaks.map((pb) => ({ qty: pb.qty, price: pb.price })),
    fetchedAt: pick.offer.fetchedAt,
    pinned,
  };
}

type SelectionMode = BomQuoteMatchEvidenceType['selectionMode'];

const StoredCandidateOffer = z.object({
  offerKey: z.string(),
  supplier: z.string(),
  offerKind: z.enum(['supplier_offer', 'manufacturer_catalog']).default('supplier_offer'),
  supplierSku: z.string(),
  packaging: z.string().nullable(),
  stock: z.number().int().nullable(),
  moq: z.number().int().nullable(),
  orderMultiple: z.number().int().nullable(),
  productUrl: z.string().nullable(),
  leadTime: z.string().nullable(),
  fetchedAt: z.string(),
  priceBreaks: z.array(z.object({ qty: z.number().int().positive(), price: z.number().positive(), currency: z.string() })),
  procurementDecision: EngineOfferProcurementDecision.nullable().catch(null),
});

const StoredRequirementAssessment = BomQuoteRequirementAssessment.extend({
  source: z.enum(['bom', 'user', 'policy_default', 'unknown']).default('unknown'),
});

const StoredCandidate = z.object({
  candidateKey: z.string(),
  identityKey: z.string().catch(''),
  technicalRank: z.number().int().positive(),
  technicalReviewRank: z.number().int().positive().nullable().catch(null),
  selectionRecommendation: z.enum(['preselect', 'candidate_only', 'exclude']).nullable().catch(null),
  reviewRecommended: z.boolean().catch(false),
  status: z.string(),
  selectionMode: z.enum(['exact', 'variant', 'spec-compatible', 'review']),
  safety: z.enum(['safe', 'caution', 'blocked']),
  selectionEligibility: z.enum(['automatic', 'manual_review', 'blocked']).catch('blocked'),
  autoEligible: z.boolean(),
  manualSelectable: z.boolean().catch(false),
  selectionReasonCodes: z.array(z.string()).catch([]),
  mpn: z.string(),
  manufacturerName: z.string().nullable(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  packageCode: z.string().nullable(),
  lifecycleStatus: z.string().nullable(),
  lifecycleState: z.enum(['active', 'caution', 'unknown']).catch('unknown'),
  lifecycleCode: z.enum([
    'active',
    'nrnd',
    'eol',
    'discontinued',
    'obsolete',
    'inactive',
    'unknown',
  ]).catch('unknown'),
  lastBuyDate: z.string().nullable().catch(null),
  lifecycleSources: z.array(z.object({
    supplier: z.string(),
    code: z.enum([
      'active',
      'nrnd',
      'eol',
      'discontinued',
      'obsolete',
      'inactive',
      'unknown',
    ]),
    status: z.string().nullable(),
    lastBuyDate: z.string().nullable(),
    fetchedAt: z.string().nullable(),
  })).catch([]),
  replacementSources: z.array(z.enum([
    'digikey_substitution',
    'mouser_suggested',
    'engine_stock_fallback',
    'engine_procurement_fallback',
    'engine_mpn_fallback',
  ])).catch([]),
  replacementForMpn: z.string().nullable().catch(null),
  replacementType: z.string().nullable().catch(null),
  datasheetUrl: z.string().nullable(),
  imageUrl: z.string().nullable().catch(null), // 도입 전 저장 스냅샷 호환
  identityConfidence: z.number(),
  specificationConfidence: z.number(),
  conflicts: z.array(z.string()),
  missingRequirements: z.array(z.string()),
  reasons: z.array(z.string()),
  corroboratingSuppliers: z.array(z.string()),
  verifiedRequirementCount: z.number().int().min(0),
  requiredRequirementCount: z.number().int().min(0),
  requirementAssessments: z.array(StoredRequirementAssessment).catch([]),
  verificationComplete: z.boolean().catch(false),
  strictCategoryCoverage: z.boolean().catch(false),
  technicalEvidenceKey: z.string().catch(''),
  normalizedSpecs: z.record(z.string(), z.unknown()),
  specComparisons: z.record(z.string(), z.unknown()),
  packageComparison: z.record(z.string(), z.unknown()).nullable(),
  offers: z.array(StoredCandidateOffer),
  procurementDecision: EngineComponentProcurementDecision.nullable().catch(null),
  engineCandidates: z.array(EngineSupplierCandidate).catch([]),
  procurementDisposition: z.enum(['eligible', 'excluded', 'quantity_confirmation_required']).catch('eligible'),
  quantityResolution: z.enum(['verified', 'conflict', 'missing']).catch('verified'),
  dispositionReasonCodes: z.array(z.string()).catch([]),
});

type StoredCandidateType = z.infer<typeof StoredCandidate>;
type StoredCandidateOfferType = z.infer<typeof StoredCandidateOffer>;
const MAX_STORED_CANDIDATES_PER_ITEM = 10;

type StoredCandidateIdentity = Pick<StoredCandidateType, 'mpn' | 'manufacturerName'>;

interface NormalizedStoredCandidateIdentity {
  mpnNorm: string;
  manufacturerNorm: string;
}

function normalizedStoredCandidateIdentity(
  candidate: StoredCandidateIdentity,
): NormalizedStoredCandidateIdentity | null {
  const mpnNorm = normalizeMpn(candidate.mpn);
  if (mpnNorm === '') return null;
  return { mpnNorm, manufacturerNorm: resolveManufacturer(candidate.manufacturerName).norm };
}

function resolvedStoredCandidatePart<T>(
  identity: NormalizedStoredCandidateIdentity,
  exact: T | null | undefined,
  byMpn: T | null | undefined,
): T | null {
  return exact ?? (identity.manufacturerNorm === 'unknown' ? (byMpn ?? null) : null);
}

/** 영속 후보는 기술 순위 상위 10개로 제한하되 현재·추천 후보는 상한 안에서 보존한다. */
export function retainQuoteCandidateSnapshots(
  snapshots: readonly StoredCandidateType[],
  preserveCandidateKeys: readonly (string | null | undefined)[] = [],
): StoredCandidateType[] {
  const ordered = [...snapshots].sort((left, right) => left.technicalRank - right.technicalRank);
  if (ordered.length <= MAX_STORED_CANDIDATES_PER_ITEM) return ordered;

  const preserveKeys = new Set(
    preserveCandidateKeys.filter((key): key is string => typeof key === 'string' && key !== ''),
  );
  const preserved = ordered
    .filter((candidate) => preserveKeys.has(candidate.candidateKey))
    .slice(0, MAX_STORED_CANDIDATES_PER_ITEM);
  const retainedKeys = new Set(preserved.map((candidate) => candidate.candidateKey));
  const remaining = ordered
    .filter((candidate) => !retainedKeys.has(candidate.candidateKey))
    .slice(0, MAX_STORED_CANDIDATES_PER_ITEM - preserved.length);
  return [...preserved, ...remaining]
    .sort((left, right) => left.technicalRank - right.technicalRank);
}

export interface QuoteComparisonCandidateSnapshotRow {
  itemId: string;
  payload: Prisma.JsonValue;
}

export interface QuoteComparisonSourceRow {
  itemId: string;
  rowIdx: number;
  extraction: BomQuoteExtractionSourceType | null;
}

interface AnalysisComponentExtractionRow {
  id: bigint;
  engineComponentId: string;
  reviewStatus: string;
  confidence: number | null;
  payload: Prisma.JsonValue;
}

/** 비교 모달과 후보 패널이 같은 영속 ComponentRecord를 읽도록 응답 변환을 일원화한다. */
export function toBomExtractionSource(
  component: AnalysisComponentExtractionRow | null,
): BomQuoteExtractionSourceType | null {
  if (component === null) return null;
  if (
    component.payload === null
    || typeof component.payload !== 'object'
    || Array.isArray(component.payload)
  ) return null;
  return {
    analysisComponentId: String(component.id),
    engineComponentId: component.engineComponentId,
    reviewStatus: component.reviewStatus === 'review' ? 'review' : 'extracted',
    confidence: component.confidence,
    payload: component.payload,
  };
}

/**
 * 전체 BOM 비교용 영속 뷰. 엔진 잡은 재시작 시 소멸하므로 이미 박제한 후보 payload만
 * 사용하고, 손상되거나 구버전인 개별 후보는 해당 행 전체가 아니라 그 후보만 격리한다.
 */
export function buildQuoteComparisonRows(
  rows: readonly QuoteComparisonCandidateSnapshotRow[],
  sources: readonly QuoteComparisonSourceRow[],
): BomQuoteComparisonRowType[] {
  const byItem = new Map<string, BomQuoteComparisonRowType['candidates']>();
  for (const row of rows) {
    const parsed = StoredCandidate.safeParse(row.payload);
    if (!parsed.success) continue;
    const candidate = parsed.data;
    const candidates = byItem.get(row.itemId) ?? [];
    candidates.push({
      candidateKey: candidate.candidateKey,
      technicalRank: candidate.technicalRank,
      technicalReviewRank: candidate.technicalReviewRank,
      selectionRecommendation: candidate.selectionRecommendation,
      reviewRecommended: candidate.reviewRecommended,
      status: candidate.status,
      safety: candidate.safety,
      selectionEligibility: candidate.selectionEligibility,
      manualSelectable: candidate.manualSelectable,
      selectionReasonCodes: candidate.selectionReasonCodes,
      mpn: candidate.mpn,
      manufacturerName: candidate.manufacturerName,
      description: candidate.description,
      category: candidate.category,
      packageCode: candidate.packageCode,
      lifecycleStatus: candidate.lifecycleStatus,
      lifecycleCode: candidate.lifecycleCode,
      lastBuyDate: candidate.lastBuyDate,
      lifecycleSources: candidate.lifecycleSources,
      replacementSources: candidate.replacementSources,
      replacementForMpn: candidate.replacementForMpn,
      replacementType: candidate.replacementType,
      identityConfidence: candidate.identityConfidence,
      specificationConfidence: candidate.specificationConfidence,
      conflicts: candidate.conflicts,
      missingRequirements: candidate.missingRequirements,
      reasons: candidate.reasons,
      requirementAssessments: candidate.requirementAssessments,
      normalizedSpecs: candidate.normalizedSpecs,
      specComparisons: candidate.specComparisons,
      packageComparison: candidate.packageComparison,
      offers: candidate.offers.map((offer) => ({
        offerKey: offer.offerKey,
        supplier: offer.supplier,
        offerKind: offer.offerKind,
        supplierSku: offer.supplierSku,
        packaging: normalizeSupplierPackaging(offer.supplier, offer.packaging),
        stock: offer.stock,
        moq: offer.moq,
        orderMultiple: offer.orderMultiple,
        productUrl: offer.productUrl,
        fetchedAt: offer.fetchedAt,
        priceBreaks: offer.priceBreaks,
        priceRank: offer.procurementDecision?.price_rank ?? null,
        purchaseFitRank: offer.procurementDecision?.purchase_fit_rank ?? null,
        purchasable: offer.procurementDecision?.purchasable ?? false,
        recommendation: offer.procurementDecision?.recommendation ?? 'none',
        decisionReasonCodes: offer.procurementDecision?.reason_codes ?? [],
      })),
    });
    byItem.set(row.itemId, candidates);
  }
  return [...sources]
    .sort((left, right) => left.rowIdx - right.rowIdx)
    .map((source) => ({
      itemId: source.itemId,
      rowIdx: source.rowIdx,
      extraction: source.extraction,
      candidates: (byItem.get(source.itemId) ?? [])
        .sort((left, right) => left.technicalRank - right.technicalRank),
    }));
}

export interface QuoteComparisonPageQuery {
  page: number;
  pageSize: number;
  search?: string | undefined;
  sheet?: string | undefined;
  status?: 'matched' | 'attention' | 'not_found' | undefined;
}

const COMPARISON_MATCHED_STATUSES = new Set(['verified_exact', 'verified_variant', 'spec_compatible']);

export function comparisonStatus(matchStatus: string, matchEvidence: Prisma.JsonValue | null): 'matched' | 'attention' | 'not_found' {
  if (isBomQuoteAlternativeReviewPending(matchStatus, matchEvidence)) return 'attention';
  const componentStatus = typeof matchEvidence === 'object' && matchEvidence !== null && !Array.isArray(matchEvidence)
    ? matchEvidence.componentStatus
    : null;
  if (typeof componentStatus === 'string') {
    if (COMPARISON_MATCHED_STATUSES.has(componentStatus)) return 'matched';
    if (componentStatus === 'not_found') return 'not_found';
    return 'attention';
  }
  return matchStatus === 'none' ? 'not_found' : 'matched';
}

/** 고객/관리자가 공유하는 페이지 단위 비교 읽기 모델. 후보가 없어도 원본 추출행을 반환한다. */
export async function loadQuoteComparisonPage(
  quoteId: bigint,
  query: QuoteComparisonPageQuery,
): Promise<BomQuoteComparisonType | null> {
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    select: {
      id: true,
      sheets: {
        orderBy: { sheetIndex: 'asc' },
        select: { sheetIndex: true, sheetName: true, selected: true },
      },
    },
  });
  if (quote === null) return null;
  const search = query.search?.trim() ?? '';
  const selectedSheetIndexes = quote.sheets.filter((sheet) => sheet.selected).map((sheet) => sheet.sheetIndex);
  const activeWhere: Prisma.SpBomQuoteItemWhereInput = quote.sheets.length === 0
    ? {}
    : {
        OR: [
          { sourceSheetIndex: null },
          { sourceSheetIndex: { in: selectedSheetIndexes } },
        ],
      };
  const itemRows = await prisma.spBomQuoteItem.findMany({
    where: {
      quoteId,
      ...activeWhere,
      ...(query.sheet === undefined ? {} : { sourceSheetName: query.sheet }),
      ...(search === ''
        ? {}
        : {
            OR: [
              { mpn: { contains: search } },
              { manufacturerName: { contains: search } },
              { description: { contains: search } },
              { sourceSheetName: { contains: search } },
              { analysisComponent: { is: { searchText: { contains: search } } } },
            ],
          }),
    },
    orderBy: { rowIdx: 'asc' },
    select: {
      id: true,
      rowIdx: true,
      matchStatus: true,
      matchEvidence: true,
      sourceSheetName: true,
      analysisComponent: {
        select: {
          id: true,
          engineComponentId: true,
          reviewStatus: true,
          confidence: true,
          payload: true,
        },
      },
    },
  });
  const categorized = itemRows.map((item) => ({
    item,
    status: comparisonStatus(item.matchStatus, item.matchEvidence),
  }));
  const summary = categorized.reduce(
    (counts, entry) => ({ ...counts, [entry.status]: counts[entry.status] + 1 }),
    { matched: 0, attention: 0, not_found: 0 },
  );
  const filtered = query.status === undefined
    ? categorized
    : categorized.filter((entry) => entry.status === query.status);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(query.page, totalPages);
  const pageItems = filtered.slice((page - 1) * query.pageSize, page * query.pageSize).map((entry) => entry.item);
  const pageItemIds = pageItems.map((item) => item.id);
  const candidateRows = pageItemIds.length === 0
    ? []
    : await prisma.spBomQuoteCandidate.findMany({
        where: { quoteId, quoteItemId: { in: pageItemIds } },
        orderBy: [{ quoteItemId: 'asc' }, { technicalRank: 'asc' }],
        select: { quoteItemId: true, payload: true },
      });
  const sources: QuoteComparisonSourceRow[] = pageItems.map((item) => {
    const extraction = toBomExtractionSource(item.analysisComponent);
    return { itemId: String(item.id), rowIdx: item.rowIdx, extraction };
  });
  return {
    quoteId: String(quoteId),
    page,
    pageSize: query.pageSize,
    total,
    totalPages,
    summary: { matched: summary.matched, attention: summary.attention, notFound: summary.not_found },
    sheets: [...new Set(
      quote.sheets.filter((sheet) => sheet.selected).map((sheet) => sheet.sheetName),
    )],
    rows: buildQuoteComparisonRows(
      candidateRows.map((row) => ({ itemId: String(row.quoteItemId), payload: row.payload })),
      sources,
    ),
  };
}

export interface QuoteCandidateSnapshotInput {
  rowIdx: number;
  candidate: StoredCandidateType;
}

interface CandidateGroup {
  snapshot: StoredCandidateType;
  representative: EngineSupplierCandidateType;
  offerInputs: Map<string, BomOfferInput>;
}

interface EngineMatchDecision {
  evidence: BomQuoteMatchEvidenceType;
  candidate: EngineSupplierCandidateType | null;
  candidateKey: string | null;
  recommendedCandidateKey: string | null;
  offerKey: string | null;
  pick: OfferPick | null;
  snapshots: StoredCandidateType[];
}

interface NormalizedEngineCandidateDecision {
  policyVersion: string;
  selectionEligibility: 'automatic' | 'manual_review' | 'blocked';
  selectionMode: 'exact' | 'variant' | 'spec-compatible' | 'review';
  autoEligible: boolean;
  manualSelectable: boolean;
  reasonCodes: string[];
  identityKey: string;
  technicalEvidenceKey: string;
  verifiedRequirementCount: number;
  requiredRequirementCount: number;
  requirementAssessments: BomQuoteRequirementAssessmentType[];
  verificationComplete: boolean;
  strictCategoryCoverage: boolean;
  lifecycleState: 'active' | 'caution' | 'unknown';
  lifecycleCode: BomQuoteLifecycleCodeType;
  technicalReviewRank: number | null;
  selectionRecommendation: 'preselect' | 'candidate_only' | 'exclude' | null;
  reviewRecommended: boolean;
}

function normalizeEngineDecision(
  decision: EngineCandidateDecisionType | null | undefined,
): NormalizedEngineCandidateDecision | null {
  if (decision === null || decision === undefined) return null;
  const expectedPermissions = {
    automatic: { autoEligible: true, manualSelectable: true },
    manual_review: { autoEligible: false, manualSelectable: true },
    blocked: { autoEligible: false, manualSelectable: false },
  } as const;
  const expected = expectedPermissions[decision.selection_eligibility];
  if (
    decision.auto_eligible !== expected.autoEligible
    || decision.manual_selectable !== expected.manualSelectable
    || decision.identity_key.trim() === ''
    || decision.technical_evidence_key.trim() === ''
  ) return null;

  const current = EngineCandidateDecisionV1.safeParse(decision);
  if (current.success) {
    const currentDecision = current.data;
    const recommendationFields = [
      currentDecision.selection_recommendation_policy_version,
      currentDecision.selection_recommendation,
      currentDecision.review_recommended,
    ];
    const hasRecommendationContract = recommendationFields.every((value) => value !== undefined);
    const hasPartialRecommendationContract = recommendationFields.some((value) => value !== undefined)
      && !hasRecommendationContract;
    const recommendation = hasRecommendationContract
      ? currentDecision.selection_recommendation ?? null
      : null;
    const reviewRecommended = hasRecommendationContract
      ? currentDecision.review_recommended === true
      : false;
    if (
      !SUPPORTED_ENGINE_CANDIDATE_POLICY_VERSIONS.has(currentDecision.decision_policy_version)
      || !SUPPORTED_ENGINE_CATEGORY_POLICY_VERSIONS.has(currentDecision.category_policy_version)
      || currentDecision.identity_key_version !== SUPPORTED_ENGINE_IDENTITY_KEY_VERSION
      || currentDecision.evidence_key_version !== SUPPORTED_ENGINE_EVIDENCE_KEY_VERSION
      || (currentDecision.selection_eligibility === 'automatic' && currentDecision.match_relation === 'unresolved')
      || (currentDecision.technical_review_rank != null && currentDecision.selection_eligibility !== 'manual_review')
      || !currentDecision.identity_key.startsWith('ik1:')
      || !currentDecision.technical_evidence_key.startsWith('ek1:')
      || hasPartialRecommendationContract
      || (hasRecommendationContract
        && currentDecision.selection_recommendation_policy_version
          !== SUPPORTED_ENGINE_SELECTION_RECOMMENDATION_POLICY_VERSION)
      || (recommendation === 'exclude' && currentDecision.selection_eligibility !== 'blocked')
      || (currentDecision.selection_eligibility === 'blocked' && recommendation !== 'exclude')
      || (recommendation === 'preselect' && !currentDecision.manual_selectable)
      || reviewRecommended !== (
        recommendation === 'preselect'
        && currentDecision.selection_eligibility === 'manual_review'
      )
    ) return null;
    return {
      policyVersion: currentDecision.decision_policy_version,
      selectionEligibility: currentDecision.selection_eligibility,
      selectionMode: currentDecision.match_relation === 'unresolved' ? 'review' : currentDecision.match_relation,
      autoEligible: currentDecision.auto_eligible,
      manualSelectable: currentDecision.manual_selectable,
      reasonCodes: currentDecision.reason_codes,
      identityKey: currentDecision.identity_key.trim(),
      technicalEvidenceKey: currentDecision.technical_evidence_key.trim(),
      verifiedRequirementCount: currentDecision.verified_requirement_count,
      requiredRequirementCount: currentDecision.required_requirement_count,
      requirementAssessments: currentDecision.requirement_assessments.map((assessment) => ({
        key: assessment.key,
        comparison: assessment.comparison,
        state: assessment.state,
        verified: assessment.verified,
        source: assessment.source,
        expectedDisplay: assessment.expected_display,
        actualDisplay: assessment.actual_display,
      })),
      verificationComplete: currentDecision.verification_complete,
      strictCategoryCoverage: currentDecision.strict_category_coverage,
      lifecycleState: currentDecision.lifecycle_state,
      lifecycleCode: currentDecision.lifecycle_code ?? (
        currentDecision.lifecycle_state === 'active' ? 'active' : 'unknown'
      ),
      technicalReviewRank: currentDecision.technical_review_rank ?? null,
      selectionRecommendation: recommendation,
      reviewRecommended,
    };
  }

  const legacy = EngineLegacyCandidateDecision.safeParse(decision);
  if (
    !legacy.success
    || legacy.data.policy_version !== SUPPORTED_ENGINE_LEGACY_CANDIDATE_POLICY_VERSION
  ) return null;
  const legacyDecision = legacy.data;
  return {
    policyVersion: legacyDecision.policy_version,
    selectionEligibility: legacyDecision.selection_eligibility,
    selectionMode: legacyDecision.selection_mode,
    autoEligible: legacyDecision.auto_eligible,
    manualSelectable: legacyDecision.manual_selectable,
    reasonCodes: legacyDecision.reason_codes,
    identityKey: legacyDecision.identity_key.trim(),
    technicalEvidenceKey: legacyDecision.technical_evidence_key.trim(),
    verifiedRequirementCount: legacyDecision.verified_requirement_count,
    requiredRequirementCount: legacyDecision.required_requirement_count,
    requirementAssessments: [],
    verificationComplete: legacyDecision.verification_complete,
    strictCategoryCoverage: legacyDecision.strict_category_coverage,
    lifecycleState: legacyDecision.lifecycle_state,
    lifecycleCode: legacyDecision.lifecycle_state === 'active' ? 'active' : 'unknown',
    technicalReviewRank: null,
    selectionRecommendation: null,
    reviewRecommended: false,
  };
}

const LIFECYCLE_SEVERITY: Record<BomQuoteLifecycleCodeType, number> = {
  active: 0,
  unknown: 1,
  inactive: 2,
  nrnd: 3,
  obsolete: 4,
  discontinued: 5,
  eol: 6,
};

function lifecycleStateForCode(
  code: BomQuoteLifecycleCodeType,
): 'active' | 'caution' | 'unknown' {
  if (code === 'active') return 'active';
  if (code === 'unknown') return 'unknown';
  return 'caution';
}

function latestOfferFetchedAt(candidate: EngineSupplierCandidateType): string | null {
  const values = candidate.product.offers
    .map((offer) => offer.fetched_at)
    .filter((value) => value.trim() !== '')
    .sort();
  return values.at(-1) ?? null;
}

function candidateLifecycleSnapshot(
  members: readonly EngineSupplierCandidateType[],
): Pick<
  StoredCandidateType,
  'lifecycleStatus' | 'lifecycleState' | 'lifecycleCode' | 'lastBuyDate' | 'lifecycleSources'
> {
  const sources = members.map((member) => {
    const decision = normalizeEngineDecision(member.decision);
    const code = decision?.lifecycleCode ?? 'unknown';
    return {
      supplier: member.product.supplier,
      code,
      status: member.product.lifecycle_status?.trim().slice(0, 64) ?? null,
      lastBuyDate: member.product.last_buy_date?.trim().slice(0, 40) ?? null,
      fetchedAt: latestOfferFetchedAt(member),
    };
  });
  const uniqueSources = [...new Map(
    sources.map((source) => [
      `${source.supplier}\u0000${source.code}\u0000${source.status ?? ''}\u0000${source.lastBuyDate ?? ''}`,
      source,
    ]),
  ).values()];
  const primary = [...uniqueSources].sort((left, right) =>
    LIFECYCLE_SEVERITY[right.code] - LIFECYCLE_SEVERITY[left.code]
    || left.supplier.localeCompare(right.supplier))[0] ?? null;
  const code = primary?.code ?? 'unknown';
  const lastBuyDates = uniqueSources
    .flatMap((source) => source.lastBuyDate === null ? [] : [source.lastBuyDate])
    .sort();
  return {
    lifecycleStatus: primary?.status ?? null,
    lifecycleState: lifecycleStateForCode(code),
    lifecycleCode: code,
    lastBuyDate: lastBuyDates[0] ?? null,
    lifecycleSources: uniqueSources,
  };
}

function storedLifecycleSummary(
  candidates: readonly StoredCandidateType[],
): BomQuoteLifecycleSummaryType | null {
  if (candidates.length === 0) return null;
  const primary = [...candidates].sort((left, right) =>
    LIFECYCLE_SEVERITY[right.lifecycleCode] - LIFECYCLE_SEVERITY[left.lifecycleCode]
    || left.technicalRank - right.technicalRank)[0];
  if (primary === undefined) return null;
  const sources = [...new Map(
    candidates.flatMap((candidate) => candidate.lifecycleSources).map((source) => [
      `${source.supplier}\u0000${source.code}\u0000${source.status ?? ''}\u0000${source.lastBuyDate ?? ''}`,
      source,
    ]),
  ).values()];
  const lastBuyDates = candidates
    .flatMap((candidate) => candidate.lastBuyDate === null ? [] : [candidate.lastBuyDate])
    .sort();
  return {
    state: primary.lifecycleState,
    code: primary.lifecycleCode,
    status: primary.lifecycleStatus,
    lastBuyDate: lastBuyDates[0] ?? primary.lastBuyDate,
    sources,
  };
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function engineOfferInput(offer: z.infer<typeof EngineSupplierOffer>): BomOfferInput {
  return {
    supplier: offer.supplier,
    supplierSku: (offer.supplier_sku ?? '').slice(0, 191),
    packaging: normalizeSupplierPackaging(offer.supplier, offer.packaging),
    currency: offer.price_breaks[0]?.currency ?? null,
    stock: offer.stock ?? null,
    moq: offer.moq ?? null,
    orderMultiple: offer.order_multiple ?? null,
    fetchedAt: offer.fetched_at,
    priceBreaks: offer.price_breaks.map((step) => ({
      qty: step.quantity,
      price: step.unit_price,
      currency: step.currency,
    })),
  };
}

function offerKey(candidateKey: string, offer: z.infer<typeof EngineSupplierOffer>): string {
  return createHash('sha256')
    .update(`${candidateKey}\0${offer.supplier.toLocaleLowerCase()}\0${offer.supplier_sku ?? ''}\0${offer.packaging ?? ''}`)
    .digest('hex')
    .slice(0, 32);
}

function buildCandidateGroups(
  component: EngineSupplierComponentType,
  useProcurementContract: boolean,
): CandidateGroup[] {
  const grouped = new Map<string, EngineSupplierCandidateType[]>();
  component.candidates.forEach((candidate, index) => {
    if (candidate.product.manufacturer_part_number.trim() === '') return;
    // 그룹 정체성은 엔진 결정만 사용한다. 결정이 없는 이전/손상 결과는 서로 합치지 않는다.
    const candidateDecision = normalizeEngineDecision(candidate.decision);
    const engineIdentityKey = candidateDecision?.identityKey ?? '';
    const technicalEvidenceKey = candidateDecision?.technicalEvidenceKey ?? '';
    const groupKey = engineIdentityKey === ''
      ? `untrusted:${component.component_id}:${String(index)}`
      : useProcurementContract
        ? `${engineIdentityKey}\0${technicalEvidenceKey}`
        : engineIdentityKey;
    const members = grouped.get(groupKey);
    if (members === undefined) grouped.set(groupKey, [candidate]);
    else members.push(candidate);
  });

  const identityOccurrences = new Map<string, number>();
  for (const members of grouped.values()) {
    const identityKey = normalizeEngineDecision(members[0]?.decision)?.identityKey ?? '';
    identityOccurrences.set(identityKey, (identityOccurrences.get(identityKey) ?? 0) + 1);
  }

  return [...grouped.entries()].map(([groupKey, members], index) => {
    const representative = members[0];
    if (representative === undefined) throw new Error('BOM candidate group invariant');
    const decision = normalizeEngineDecision(representative.decision);
    const technicalEvidenceKey = decision?.technicalEvidenceKey ?? '';
    // 같은 identity_key라도 공급사별 스펙 근거가 다를 수 있다. 엔진이 가격·재고
    // 비교를 허용한 동일 technical_evidence_key 행의 구매 조건만 한 후보에 합친다.
    const evidenceMembers = decision === null || technicalEvidenceKey === ''
      ? [representative]
      : members.filter((member) => {
        const memberDecision = normalizeEngineDecision(member.decision);
        return memberDecision?.policyVersion === decision.policyVersion
          && memberDecision.technicalEvidenceKey === technicalEvidenceKey
          && memberDecision.selectionEligibility === decision.selectionEligibility
          && memberDecision.selectionMode === decision.selectionMode
          && memberDecision.autoEligible === decision.autoEligible
          && memberDecision.manualSelectable === decision.manualSelectable
          && memberDecision.selectionRecommendation === decision.selectionRecommendation
          && memberDecision.reviewRecommended === decision.reviewRecommended;
      });
    const engineCandidateKey = decision?.identityKey ?? '';
    const candidateKey = engineCandidateKey === ''
      ? createHash('sha256').update(groupKey).digest('hex').slice(0, 32)
      : useProcurementContract && (identityOccurrences.get(engineCandidateKey) ?? 0) > 1
        ? createHash('sha256')
          .update(`${engineCandidateKey}\0${technicalEvidenceKey}`)
          .digest('hex')
          .slice(0, 32)
        : engineCandidateKey;
    const offers: StoredCandidateOfferType[] = [];
    const offerInputs = new Map<string, BomOfferInput>();
    const seenOffers = new Set<string>();
    for (const member of evidenceMembers) {
      for (const offer of member.product.offers) {
        const engineOfferKey = offer.procurement_decision?.offer_key;
        const key = useProcurementContract && engineOfferKey !== null && engineOfferKey !== undefined
          ? engineOfferKey
          : offerKey(candidateKey, offer);
        if (seenOffers.has(key)) continue;
        seenOffers.add(key);
        const input = engineOfferInput(offer);
        offerInputs.set(key, input);
        offers.push({
          offerKey: key,
          supplier: input.supplier,
          offerKind: offer.offer_kind,
          supplierSku: input.supplierSku,
          packaging: input.packaging,
          stock: input.stock,
          moq: input.moq,
          orderMultiple: input.orderMultiple,
          productUrl: offer.product_url ?? null,
          leadTime: offer.lead_time ?? null,
          fetchedAt: input.fetchedAt,
          priceBreaks: input.priceBreaks.map((step) => ({
            qty: step.qty,
            price: step.price,
            currency: step.currency ?? input.currency ?? '',
          })),
          procurementDecision: offer.procurement_decision ?? null,
        });
      }
    }
    const metadataMember = evidenceMembers.find((member) => Object.keys(member.product.attributes).length > 0)
      ?? representative;
    const lifecycle = candidateLifecycleSnapshot(evidenceMembers);
    const replacementSources = uniqueStrings(
      evidenceMembers.flatMap((member) =>
        member.product.replacement_source === null
        || member.product.replacement_source === undefined
          ? []
          : [member.product.replacement_source]),
    ) as BomQuoteReplacementSourceType[];
    const replacementForMpn = evidenceMembers
      .map((member) => member.product.replacement_for_mpn?.trim() ?? '')
      .find((value) => value !== '') ?? null;
    const replacementType = evidenceMembers
      .map((member) => member.product.replacement_type?.trim() ?? '')
      .find((value) => value !== '') ?? null;
    const selectionEligibility = decision?.selectionEligibility ?? 'blocked';
    const autoEligible = selectionEligibility === 'automatic' && decision?.autoEligible === true;
    const manualSelectable = selectionEligibility !== 'blocked' && decision?.manualSelectable === true;
    const hasTechnicalWarning = representative.conflicts.length > 0
      || representative.missing_requirements.length > 0;
    const safety: BomQuoteCandidateSafetyType = selectionEligibility === 'blocked'
      ? 'blocked'
      : selectionEligibility === 'manual_review'
        || decision?.lifecycleState === 'caution'
        || hasTechnicalWarning
        ? 'caution'
        : 'safe';
    const corroborating = new Set<string>();
    for (const member of evidenceMembers) {
      corroborating.add(member.product.supplier);
    }
    return {
      representative,
      offerInputs,
      snapshot: {
        candidateKey,
        identityKey: decision?.identityKey ?? '',
        technicalRank: index + 1,
        technicalReviewRank: decision?.technicalReviewRank ?? null,
        selectionRecommendation: decision?.selectionRecommendation ?? null,
        reviewRecommended: decision?.reviewRecommended ?? false,
        status: representative.status,
        selectionMode: decision?.selectionMode ?? 'review',
        safety,
        selectionEligibility,
        autoEligible,
        manualSelectable,
        selectionReasonCodes: decision?.reasonCodes ?? ['decision_unavailable'],
        mpn: representative.product.manufacturer_part_number.trim().slice(0, 191),
        manufacturerName: metadataMember.product.manufacturer?.trim().slice(0, 191) ?? null,
        description: metadataMember.product.description?.trim().slice(0, 1000) ?? null,
        category: metadataMember.product.category?.trim().slice(0, 191) ?? null,
        packageCode: metadataMember.product.package?.trim().slice(0, 64) ?? null,
        ...lifecycle,
        replacementSources,
        replacementForMpn,
        replacementType,
        datasheetUrl: metadataMember.product.datasheet_url?.trim().slice(0, 500) ?? null,
        imageUrl: metadataMember.product.image_url?.trim().slice(0, 500) ?? null,
        identityConfidence: representative.identity_confidence,
        specificationConfidence: representative.specification_confidence,
        conflicts: representative.conflicts,
        missingRequirements: representative.missing_requirements,
        reasons: representative.reasons,
        corroboratingSuppliers: [...corroborating].sort(),
        verifiedRequirementCount: decision?.verifiedRequirementCount ?? 0,
        requiredRequirementCount: decision?.requiredRequirementCount ?? 0,
        requirementAssessments: decision?.requirementAssessments ?? [],
        verificationComplete: decision?.verificationComplete ?? false,
        strictCategoryCoverage: decision?.strictCategoryCoverage ?? false,
        technicalEvidenceKey,
        normalizedSpecs: metadataMember.product.normalized_specs,
        specComparisons: representative.spec_comparisons,
        packageComparison: representative.package_comparison ?? null,
        offers,
        procurementDecision: component.procurement_decision ?? null,
        engineCandidates: evidenceMembers,
        procurementDisposition: component.procurement_disposition,
        quantityResolution: component.quantity_resolution,
        dispositionReasonCodes: component.disposition_reason_codes,
      },
    };
  });
}

interface EngineProcurementProjection {
  valid: boolean;
  technicalTop: CandidateGroup | null;
  selected: CandidateGroup | null;
  recommended: CandidateGroup | null;
  offerKey: string | null;
  pick: OfferPick | null;
  applicationState: 'automatic_selected' | 'provisional_selected' | 'not_selected';
  confirmationRequired: boolean;
  technicalFallbackUsed: boolean;
  priceOptimizationUsed: boolean;
  packagingPreferenceUsed: boolean;
  primaryUnavailabilityReason: EngineProcurementUnavailabilityReasonType | null;
}

function storedEngineDecisionPick(
  storedOffer: StoredCandidateOfferType,
  needed: number,
  options: {
    recommendation?: 'automatic' | 'manual_review' | 'none';
    requireTop: boolean;
    requirePurchasable: boolean;
  },
): OfferPick | null {
  const decision = storedOffer.procurementDecision;
  if (
    decision?.offer_key !== storedOffer.offerKey
    || decision.calculation_status !== 'calculated'
    || decision.required_quantity !== needed
    || decision.order_quantity === null
    || decision.order_quantity === undefined
    || decision.applied_price_break_quantity === null
    || decision.applied_price_break_quantity === undefined
    || decision.source_unit_price === null
    || decision.source_unit_price === undefined
    || decision.source_currency === null
    || decision.source_currency === undefined
    || decision.converted_unit_price === null
    || decision.converted_unit_price === undefined
    || decision.line_total === null
    || decision.line_total === undefined
    || decision.stock_short === null
    || decision.stock_short === undefined
    || decision.target_currency.toUpperCase() !== 'KRW'
    || (options.requirePurchasable && !decision.purchasable)
    || (options.requireTop && decision.purchase_fit_rank !== 1)
    || (options.recommendation !== undefined
      && decision.recommendation !== options.recommendation)
    || Math.abs(
      decision.line_total - decision.converted_unit_price * decision.order_quantity
    ) > 0.02
  ) return null;
  return {
    offer: storedOfferInput(storedOffer),
    orderQty: decision.order_quantity,
    breakQty: decision.applied_price_break_quantity,
    unitPrice: decision.source_unit_price,
    currency: decision.source_currency.toUpperCase(),
    unitPriceKrw: decision.converted_unit_price,
    stockShort: decision.stock_short,
  };
}

function engineDecisionPick(
  group: CandidateGroup,
  storedOffer: StoredCandidateOfferType,
  needed: number,
  recommendation: 'automatic' | 'manual_review',
): OfferPick | null {
  const input = group.offerInputs.get(storedOffer.offerKey);
  const pick = storedEngineDecisionPick(storedOffer, needed, {
    recommendation,
    requireTop: true,
    requirePurchasable: true,
  });
  return pick === null || input === undefined ? null : { ...pick, offer: input };
}

/** 현재 엔진의 조달 결정을 검증해 그대로 투영한다. 로컬 가격 정렬은 수행하지 않는다. */
function projectEngineProcurement(
  component: EngineSupplierComponentType,
  groups: CandidateGroup[],
  needed: number,
): EngineProcurementProjection {
  const decision = component.procurement_decision;
  const invalid: EngineProcurementProjection = {
    valid: false,
    technicalTop: null,
    selected: null,
    recommended: null,
    offerKey: null,
    pick: null,
    applicationState: 'not_selected',
    confirmationRequired: false,
    technicalFallbackUsed: false,
    priceOptimizationUsed: false,
    packagingPreferenceUsed: false,
    primaryUnavailabilityReason: null,
  };
  const currentApplicationPolicy = (
    decision?.selection_application_policy_version === 'supplier-selection-application-v2'
    || decision?.selection_application_policy_version === 'supplier-selection-application-v3'
    || decision?.selection_application_policy_version === 'supplier-selection-application-v4'
  );
  const quantityDeferred = component.procurement_disposition === 'quantity_confirmation_required'
    && component.quantity_resolution === 'missing'
    && decision?.required_quantity === null;
  if (
    (decision?.required_quantity !== needed && !quantityDeferred)
    || !currentApplicationPolicy
    || decision.target_currency.toUpperCase() !== 'KRW'
  ) return invalid;
  const priceOptimizationUsed = (
    (
      decision.selection_application_policy_version === 'supplier-selection-application-v3'
      || decision.selection_application_policy_version === 'supplier-selection-application-v4'
    )
    && decision.price_optimization_used
  );
  const packagingPreferenceUsed = (
    decision.selection_application_policy_version === 'supplier-selection-application-v4'
    && decision.packaging_preference_used
  );
  const commercialOptimizationUsed = priceOptimizationUsed || packagingPreferenceUsed;
  if (
    decision.selection_application_policy_version === 'supplier-selection-application-v4'
    && groups.some((group) => group.snapshot.offers.some((offer) =>
      offer.procurementDecision?.procurement_mode !== decision.procurement_mode))
  ) return invalid;

  const hasUnavailabilityPolicy = decision.unavailability_reason_policy_version !== undefined;
  const hasUnavailabilityReason = decision.primary_unavailability_reason !== undefined;
  if (hasUnavailabilityPolicy !== hasUnavailabilityReason) return invalid;
  const primaryUnavailabilityReason = hasUnavailabilityPolicy
    ? decision.primary_unavailability_reason ?? null
    : null;
  const hasRecommendation = decision.status === 'automatic_recommended'
    || decision.status === 'review_recommended';
  if (
    hasUnavailabilityPolicy
    && hasRecommendation !== (primaryUnavailabilityReason === null)
  ) return invalid;

  const identityKey = decision.technical_preselection_identity_key ?? null;
  const evidenceKey = decision.technical_preselection_evidence_key ?? null;
  if ((identityKey === null) !== (evidenceKey === null)) return invalid;
  const technicalGroup = identityKey === null || evidenceKey === null
    ? null
    : groups.find((group) =>
      group.snapshot.identityKey === identityKey
      && group.snapshot.technicalEvidenceKey === evidenceKey)
      ?? null;
  if (identityKey !== null && technicalGroup === null) return invalid;
  if (
    technicalGroup !== null
    && technicalGroup.snapshot.selectionRecommendation !== 'preselect'
  ) return invalid;

  const applicationIdentityKey = decision.application_candidate_identity_key ?? null;
  const applicationEvidenceKey = decision.application_candidate_evidence_key ?? null;
  if ((applicationIdentityKey === null) !== (applicationEvidenceKey === null)) return invalid;
  const applicationGroup = applicationIdentityKey === null || applicationEvidenceKey === null
    ? null
    : groups.find((group) =>
      group.snapshot.identityKey === applicationIdentityKey
      && group.snapshot.technicalEvidenceKey === applicationEvidenceKey)
      ?? null;
  if (applicationIdentityKey !== null && applicationGroup === null) return invalid;
  const applicationDiffers = applicationGroup !== null && applicationGroup !== technicalGroup;
  if (
    decision.selection_application_policy_version === 'supplier-selection-application-v2'
      ? decision.technical_fallback_used !== applicationDiffers
      : applicationDiffers
        ? Number(decision.technical_fallback_used)
          + Number(priceOptimizationUsed)
          + Number(packagingPreferenceUsed) !== 1
        : decision.technical_fallback_used || priceOptimizationUsed
  ) return invalid;

  const recommendedOffers = groups.flatMap((group) =>
    group.snapshot.offers.flatMap((offer) =>
      offer.procurementDecision?.recommendation === 'none'
        || offer.procurementDecision === null
        ? []
        : [{ group, offer }]),
  );
  if (
    decision.status === 'no_recommendation'
    || decision.status === 'input_incomplete'
  ) {
    return recommendedOffers.length === 0
      && decision.selection_application_state === 'not_selected'
      && !decision.confirmation_required
      && applicationGroup === null
      && !decision.technical_fallback_used
      && !commercialOptimizationUsed
      ? {
          valid: true,
          technicalTop: technicalGroup,
          selected: null,
          recommended: null,
          offerKey: null,
          pick: null,
          applicationState: 'not_selected',
          confirmationRequired: false,
          technicalFallbackUsed: false,
          priceOptimizationUsed: false,
          packagingPreferenceUsed: false,
          primaryUnavailabilityReason,
        }
      : invalid;
  }
  if (decision.status === 'catalog_selected') {
    const catalogOffers = applicationGroup?.snapshot.offers ?? [];
    return (
      primaryUnavailabilityReason === 'catalog_inquiry'
      && technicalGroup !== null
      && applicationGroup === technicalGroup
      && applicationGroup.snapshot.selectionEligibility === 'automatic'
      && applicationGroup.snapshot.selectionRecommendation === 'preselect'
      && catalogOffers.length > 0
      && catalogOffers.every((offer) => offer.offerKind === 'manufacturer_catalog')
      && recommendedOffers.length === 0
      && decision.selection_application_state === 'automatic_selected'
      && !decision.confirmation_required
      && (decision.automatic_offer_key ?? null) === null
      && (decision.review_offer_key ?? null) === null
      && !decision.technical_fallback_used
      && !commercialOptimizationUsed
    )
      ? {
          valid: true,
          technicalTop: technicalGroup,
          selected: applicationGroup,
          recommended: applicationGroup,
          offerKey: null,
          pick: null,
          applicationState: 'automatic_selected',
          confirmationRequired: false,
          technicalFallbackUsed: false,
          priceOptimizationUsed: false,
          packagingPreferenceUsed: false,
          primaryUnavailabilityReason,
        }
      : invalid;
  }
  if (
    technicalGroup === null
    || applicationGroup === null
  ) return invalid;

  const automatic = decision.status === 'automatic_recommended';
  const expectedApplicationState = automatic
    ? 'automatic_selected'
    : 'provisional_selected';
  if (
    decision.selection_application_state !== expectedApplicationState
    || decision.confirmation_required !== !automatic
  ) return invalid;
  const expectedOfferKey = automatic
    ? decision.automatic_offer_key ?? null
    : decision.review_offer_key ?? null;
  const expectedRecommendation = automatic ? 'automatic' : 'manual_review';
  const matching = recommendedOffers.filter(({ group, offer }) =>
    group === applicationGroup
    && offer.offerKey === expectedOfferKey
    && offer.procurementDecision?.recommendation === expectedRecommendation);
  if (recommendedOffers.length !== 1 || matching.length !== 1) return invalid;
  const selectedOffer = matching[0]?.offer;
  if (selectedOffer === undefined) return invalid;
  const expectedEligibility = automatic ? 'automatic' : 'manual_review';
  if (
    applicationGroup.snapshot.selectionEligibility !== expectedEligibility
    || applicationGroup.snapshot.selectionRecommendation === 'exclude'
    || (
      !decision.technical_fallback_used
      && !commercialOptimizationUsed
      && applicationGroup.snapshot.selectionRecommendation !== 'preselect'
    )
  ) return invalid;
  const pick = engineDecisionPick(
    applicationGroup,
    selectedOffer,
    needed,
    expectedRecommendation,
  );
  if (pick === null) return invalid;
  return {
    valid: true,
    technicalTop: technicalGroup,
    selected: applicationGroup,
    recommended: applicationGroup,
    offerKey: selectedOffer.offerKey,
    pick,
    applicationState: expectedApplicationState,
    confirmationRequired: !automatic,
    technicalFallbackUsed: decision.technical_fallback_used,
    priceOptimizationUsed,
    packagingPreferenceUsed,
    primaryUnavailabilityReason,
  };
}

function pickLineTotal(pick: OfferPick | null): number | null {
  if (pick?.unitPriceKrw == null) return null;
  return Math.round(pick.unitPriceKrw * pick.orderQty * 100) / 100;
}

export function partAppliedOffer(pick: OfferPick | null) {
  if (pick === null) return null;
  return {
    supplier: pick.offer.supplier,
    supplierSku: pick.offer.supplierSku,
    packaging: pick.offer.packaging,
    currency: pick.currency,
    stock: pick.offer.stock,
    moq: pick.offer.moq,
    orderMultiple: pick.offer.orderMultiple,
    fetchedAt: pick.offer.fetchedAt,
    priceBreaks: pick.offer.priceBreaks.map((priceBreak) => ({
      qty: priceBreak.qty,
      price: priceBreak.price,
    })),
    unitPrice: pick.unitPrice,
    unitPriceKrw: pick.unitPriceKrw,
    lineTotalKrw: pickLineTotal(pick),
    breakQty: pick.breakQty,
    orderQty: pick.orderQty,
    stockShort: pick.stockShort,
  };
}

function massPackagingReasonCodes(
  decision: z.infer<typeof EngineComponentProcurementDecision> | null | undefined,
): BomQuoteDecisionReasonType[] {
  if (decision?.selection_application_policy_version !== 'supplier-selection-application-v4') {
    return [];
  }
  if (decision.recommendation_reason_codes.includes('mass_production_reel_preferred')) {
    return ['mass-production-reel-preferred'];
  }
  if (decision.recommendation_reason_codes.includes('mass_production_reel_unavailable')) {
    return ['mass-production-reel-unavailable'];
  }
  if (decision.recommendation_reason_codes.includes('mass_production_reel_premium_exceeded')) {
    return ['mass-production-reel-premium-exceeded'];
  }
  return [];
}

/** 엔진의 「더 싼 후보」 알림을 그 후보의 품번 · 제조사와 함께 옮긴다. 금액을 다시 견주지 않는다. */
function lowerPriceAlternativeOf(
  decision: z.infer<typeof EngineComponentProcurementDecision> | null | undefined,
  candidates: readonly StoredCandidateType[],
): BomQuoteLowerPriceAlternativeType | null {
  if (decision?.selection_application_policy_version !== 'supplier-selection-application-v4') {
    return null;
  }
  const notice = decision.lower_price_notice;
  if (notice === null || notice === undefined) return null;
  for (const candidate of candidates) {
    const offer = candidate.offers.find((entry) => entry.offerKey === notice.offer_key);
    if (offer === undefined) continue;
    return {
      candidateKey: candidate.candidateKey,
      mpn: candidate.mpn,
      manufacturerName: candidate.manufacturerName,
      supplier: offer.supplier,
      lineTotalKrw: Math.round(notice.line_total * 100) / 100,
    };
  }
  return null;
}

export interface ProjectEnginePartSearchResult {
  items: BomPartHitType[];
  total: number;
  apiCalls: number;
  cacheHits: number;
  warnings: string[];
  incompleteSuppliers: string[];
  /** 표시용 제조사 대체 문구를 정체성 키로 사용하지 않도록 원본에서 보존한다. */
  catalogIdentities: (NormalizedStoredCandidateIdentity & { candidateKey: string })[];
}

/**
 * 단일 검색의 현재 엔진 후보를 DB/ES 반영과 독립된 화면 계약으로 투영한다.
 * 후보 관계·구매 순위는 엔진 결정을 검증해 사용하고 sp-node가 다시 추측하지 않는다.
 */
export function projectEnginePartSearchResult(
  envelopeValue: unknown,
  needed: number,
  usdKrwRate: number | null = null,
): ProjectEnginePartSearchResult | null {
  const parsed = EngineSupplierEnvelope.safeParse(envelopeValue);
  if (
    !parsed.success
    || parsed.data.procurement_decision_contract_status !== 'current'
  ) return null;
  const component = parsed.data.search.components[0];
  if (component === undefined) {
    return {
      items: [],
      total: 0,
      apiCalls: parsed.data.search.api_calls,
      cacheHits: parsed.data.search.cache_hits,
      warnings: [],
      incompleteSuppliers: [],
      catalogIdentities: [],
    };
  }
  if (component.procurement_decision === null || component.procurement_decision === undefined) return null;

  const groups = buildCandidateGroups(component, true);
  const procurement = projectEngineProcurement(component, groups, needed);
  const prioritizedGroups = procurement.valid && procurement.selected !== null
    ? [
        procurement.selected,
        ...groups.filter((group) => group !== procurement.selected),
      ]
    : groups;
  const visibleGroups = prioritizedGroups.slice(0, MAX_STORED_CANDIDATES_PER_ITEM);
  const items = visibleGroups.map(({ snapshot }) => {
    const { pick } = storedCandidatePick(snapshot, needed, usdKrwRate);
    const inlineOffers = snapshot.offers.map((offer) => ({
      supplier: offer.supplier,
      offerKind: offer.offerKind,
      supplierSku: offer.supplierSku,
      productUrl: offer.productUrl,
      stock: offer.stock,
      moq: offer.moq,
      orderMultiple: offer.orderMultiple,
      packaging: normalizeSupplierPackaging(offer.supplier, offer.packaging),
      leadTime: offer.leadTime,
      currency: offer.priceBreaks[0]?.currency ?? null,
      priceBreaks: offer.priceBreaks.map((priceBreak) => ({
        qty: priceBreak.qty,
        price: priceBreak.price,
      })),
      fetchedAt: offer.fetchedAt,
      derivedFrom: null,
    }));
    const offerOptions = inlineOffers.map((offer, index) => {
      const source = snapshot.offers[index];
      const optionPick = source === undefined || offer.offerKind === 'manufacturer_catalog'
        ? null
        : applyQtyToOffer({
            supplier: offer.supplier,
            supplierSku: offer.supplierSku,
            packaging: offer.packaging,
            currency: offer.currency,
            stock: offer.stock,
            moq: offer.moq,
            orderMultiple: offer.orderMultiple,
            fetchedAt: offer.fetchedAt,
            priceBreaks: source.priceBreaks.map((priceBreak) => ({
              qty: priceBreak.qty,
              price: priceBreak.price,
              currency: priceBreak.currency,
            })),
          }, needed, usdKrwRate);
      return { ...offer, applied: partAppliedOffer(optionPick) };
    });
    const numericSpecs = Object.fromEntries(
      Object.entries(snapshot.normalizedSpecs).flatMap(([key, value]) =>
        typeof value === 'number' && Number.isFinite(value) ? [[key, value] as const] : []),
    );
    const fetchedAt = inlineOffers
      .map((offer) => offer.fetchedAt)
      .sort()
      .at(-1) ?? null;
    return {
      id: snapshot.candidateKey,
      mpn: snapshot.mpn,
      manufacturerName: snapshot.manufacturerName ?? '제조사 미확인',
      description: snapshot.description,
      category: snapshot.category,
      packageCode: snapshot.packageCode,
      lifecycle: snapshot.lifecycleStatus,
      imageUrl: snapshot.imageUrl,
      specsSi: numericSpecs,
      suppliers: uniqueStrings(inlineOffers.map((offer) => offer.supplier)),
      offerCount: inlineOffers.length,
      minPrice: pick?.unitPrice ?? null,
      minPriceCurrency: pick?.currency ?? null,
      totalStock: inlineOffers.reduce((sum, offer) => sum + Math.max(0, offer.stock ?? 0), 0),
      offersFetchedAt: fetchedAt,
      hasSpecConflict: false,
      hasCatalogInquiryOffer: inlineOffers.some(
        (offer) => offer.offerKind === 'manufacturer_catalog',
      ),
      // 공급사 즉시 결과에는 협력사 보유가 실리지 않는다 — 그 사실은 카탈로그 색인 경로만 안다.
      hasPartnerStock: false,
      partnerStock: null,
      score: snapshot.specificationConfidence,
      source: 'supplier' as const,
      searchMatch: snapshot.selectionMode,
      inlineOffers,
      offerOptions,
      applied: partAppliedOffer(pick),
    } satisfies BomPartHitType;
  });

  return {
    items,
    total: groups.length,
    apiCalls: parsed.data.search.api_calls,
    cacheHits: parsed.data.search.cache_hits,
    warnings: component.warnings,
    incompleteSuppliers: uniqueStrings(
      (parseEngineSearchTrace(component.search_trace).trace?.attempts ?? [])
        .filter((attempt) => attempt.outcome === 'error'
          || attempt.outcome === 'budget_exhausted'
          || attempt.outcome === 'skipped'
          || attempt.source === 'stale_cache')
        .map((attempt) => attempt.supplier),
    ),
    catalogIdentities: visibleGroups.map(({ snapshot }) => ({
      candidateKey: snapshot.candidateKey,
      mpnNorm: normalizeMpn(snapshot.mpn),
      manufacturerNorm: resolveManufacturer(snapshot.manufacturerName).norm,
    })),
  };
}

/** 인제스트 완료 후 후보 자체의 정체성으로 연결한다. 원래 검색어로 재검색하면 다른 품번 후보가 사라진다. */
export async function resolvePartSearchCatalogItems(
  result: ProjectEnginePartSearchResult,
): Promise<BomPartHitType[]> {
  if (result.items.length === 0) return [];
  const parts = await prisma.spPart.findMany({
    where: { OR: result.catalogIdentities.map(({ mpnNorm, manufacturerNorm }) => ({ mpnNorm, manufacturerNorm })) },
    select: { id: true, mpnNorm: true, manufacturerNorm: true },
  });
  const partsByIdentity = new Map(parts.map((part) => [
    `${part.mpnNorm}\u0000${part.manufacturerNorm}`, String(part.id),
  ]));
  const identities = new Map(result.catalogIdentities.map((identity) => [identity.candidateKey, identity]));
  return result.items.map((item) => {
    const identity = identities.get(item.id);
    const partId = identity === undefined ? undefined
      : partsByIdentity.get(`${identity.mpnNorm}\u0000${identity.manufacturerNorm}`);
    // 구매 조건 없는 후보는 카탈로그에 저장되지 않아도 열람할 수 있다. 담기 동작은 없다.
    if (partId === undefined) {
      if (item.offerOptions.length === 0) return item;
      throw new Error(`supplier search candidate is missing from catalog: ${item.mpn}`);
    }
    return { ...item, id: partId };
  });
}

function publicRequirementFieldName(field: string): string {
  if (field === 'package') return 'packageCode';
  return field.replaceAll(/_([a-z])/g, (_match, letter: string) =>
    letter.toLocaleUpperCase('en-US'));
}

function publicSearchRequirementGuidance(
  guidance: EngineSupplierComponentType['requirement_guidance'],
): BomQuoteSearchRequirementGuidanceType | null {
  if (guidance === null || guidance === undefined) return null;
  return {
    policyVersion: guidance.policy_version,
    componentType: guidance.component_type,
    readiness: guidance.readiness,
    requiredFields: guidance.required_fields.map(publicRequirementFieldName),
    missingFields: guidance.missing_fields.map(publicRequirementFieldName),
    values: Object.fromEntries(
      Object.entries(guidance.values).map(([field, value]) => [
        publicRequirementFieldName(field),
        value,
      ]),
    ),
  };
}

/**
 * 협력사 보유 부품 요약(docs/PARTNER_PARTS.md) — 후보 목록에서 파생한다.
 *
 * 이 행에 "가진 협력사가 있다"는 사실만 만든다. 가격을 만들지 않고 선정에도 관여하지
 * 않는다(엔진이 뒤순위 후보로만 둔다) — 관리자가 견적요청을 걸기 쉽도록 하는 표시다.
 * 재고 합계는 협력사의 주장이므로 판단이 아니라 참고로만 쓴다.
 */
function partnerStockEvidence(
  candidates: EngineSupplierComponentType['candidates'],
): BomQuoteMatchEvidenceType['partnerStock'] {
  const partnerIds = new Set<number>();
  let totalStockQty: number | null = null;
  let latestUploadedAt: string | null = null;
  for (const candidate of candidates) {
    const product = candidate.product as unknown as {
      supplier?: unknown;
      catalog_metadata?: Record<string, unknown> | null;
    };
    if (product.supplier !== 'partner') continue;
    // ⚠ 보낼 때는 camelCase 로 보냈어도 **돌아올 때는 snake_case** 다 — 엔진 pydantic
    // 모델이 별칭을 입력에서만 받고 직렬화는 필드명으로 하기 때문(로컬 카탈로그 메타와 같다).
    // 여기서 camelCase 로 읽으면 협력사 후보가 붙어 있는데도 근거가 조용히 null 이 된다.
    const meta = product.catalog_metadata ?? {};
    const partnerId = meta.partner_id;
    if (typeof partnerId === 'number' && Number.isInteger(partnerId) && partnerId > 0) {
      partnerIds.add(partnerId);
    }
    const stock = meta.partner_stock_qty;
    if (typeof stock === 'number' && Number.isFinite(stock) && stock >= 0) {
      totalStockQty = (totalStockQty ?? 0) + Math.trunc(stock);
    }
    const uploadedAt = meta.partner_uploaded_at;
    if (typeof uploadedAt === 'string' && (latestUploadedAt === null || uploadedAt > latestUploadedAt)) {
      latestUploadedAt = uploadedAt;
    }
  }
  if (partnerIds.size === 0) return null;
  return {
    partnerCount: partnerIds.size,
    totalStockQty,
    latestUploadedAt,
    partnerIds: [...partnerIds].sort((a, b) => a - b),
  };
}

function evidenceFromDecision(
  component: EngineSupplierComponentType,
  identityFallback: boolean,
  selectionApplicationState: 'automatic_selected' | 'provisional_selected' | 'not_selected',
  confirmationRequired: boolean,
  procurementUnavailabilityReason: EngineProcurementUnavailabilityReasonType | null,
  groups: CandidateGroup[],
  eligible: CandidateGroup[],
  selected: CandidateGroup | null,
  technicalTop: CandidateGroup | null,
  technicalFallbackUsed: boolean,
  recommendedCandidateKey: string | null,
  pick: OfferPick | null,
  mode: SelectionMode,
  recommendationType: BomQuoteRecommendationTypeType,
  reasonCodes: BomQuoteDecisionReasonType[],
  needed: number,
  technicalTopPick: OfferPick | null,
  policyVersion: string,
): BomQuoteMatchEvidenceType {
  const reviewGroup = selected ?? groups[0] ?? null;
  const reviewCandidate = reviewGroup?.representative ?? component.candidates[0] ?? null;
  const evidenceSnapshot = reviewGroup?.snapshot ?? null;
  const selectedTotal = pickLineTotal(pick);
  const technicalTotal = pickLineTotal(technicalTopPick);
  const savings = selectedTotal === null || technicalTotal === null ? null : Math.round((technicalTotal - selectedTotal) * 100) / 100;
  const savingsRate = savings === null || technicalTotal === null || technicalTotal <= 0 ? null : savings / technicalTotal;
  const exactRequested = groups.filter((group) =>
    group.snapshot.selectionMode === 'exact'
    && group.snapshot.replacementSources.length === 0);
  const variantRequested = groups.filter((group) =>
    group.snapshot.selectionMode === 'variant'
    && group.snapshot.replacementSources.length === 0);
  const requestedGroups = exactRequested.length > 0 ? exactRequested : variantRequested;
  return {
    policyVersion,
    componentId: component.component_id,
    componentStatus: component.status,
    selectionApplicationState,
    confirmationRequired,
    procurementUnavailabilityReason,
    technicalPreselectionCandidateKey: technicalTop?.snapshot.candidateKey ?? null,
    technicalFallbackUsed,
    identityFallback,
    anyVendorSpecSearch:
      component.search_scope === 'any_vendor_spec'
      || selected?.snapshot.replacementSources.includes('engine_stock_fallback') === true
      || selected?.snapshot.replacementSources.includes('engine_procurement_fallback') === true,
    partnerStock: partnerStockEvidence(component.candidates),
    searchRequirementGuidance: publicSearchRequirementGuidance(
      component.requirement_guidance,
    ),
    searchTraceSummary: searchTraceSummary(
      parseEngineSearchTrace(component.search_trace).trace,
      component.warnings,
    ),
    candidateStatus: evidenceSnapshot?.status ?? reviewCandidate?.status ?? null,
    selectionMode: mode,
    candidateCount: component.candidates.length,
    eligibleCandidateCount: eligible.length,
    selectedMpn: selected?.snapshot.mpn ?? null,
    selectedManufacturer: selected?.snapshot.manufacturerName ?? null,
    selectedSupplier: pick?.offer.supplier ?? null,
    selectedSupplierSku: pick?.offer.supplierSku ?? null,
    requestedLifecycle: storedLifecycleSummary(
      requestedGroups.map((group) => group.snapshot),
    ),
    selectedLifecycle: selected === null
      ? null
      : storedLifecycleSummary([selected.snapshot]),
    selectedReplacementSources: selected?.snapshot.replacementSources ?? [],
    selectedReplacementForMpn: selected?.snapshot.replacementForMpn ?? null,
    identityConfidence: reviewCandidate?.identity_confidence ?? null,
    specificationConfidence: reviewCandidate?.specification_confidence ?? null,
    conflicts: evidenceSnapshot?.conflicts ?? reviewCandidate?.conflicts ?? [],
    missingRequirements: evidenceSnapshot?.missingRequirements ?? reviewCandidate?.missing_requirements ?? [],
    reasons: evidenceSnapshot?.reasons ?? reviewCandidate?.reasons ?? [],
    corroboratingSuppliers: evidenceSnapshot?.corroboratingSuppliers ?? reviewCandidate?.corroborating_suppliers ?? [],
    groupedCandidateCount: groups.length,
    alternativeCandidateCount: Math.max(0, eligible.length - (selected === null ? 0 : 1)),
    recommendedCandidateKey,
    selectedCandidateKey: selected?.snapshot.candidateKey ?? null,
    selectedTechnicalRank: selected?.snapshot.technicalRank ?? null,
    recommendationType,
    decisionReasonCodes: reasonCodes,
    verifiedRequirementCount: evidenceSnapshot?.verifiedRequirementCount ?? 0,
    requiredRequirementCount: evidenceSnapshot?.requiredRequirementCount ?? 0,
    priceEvidence:
      pick === null
        ? null
        : {
            neededQty: needed,
            orderQty: pick.orderQty,
            lineTotalKrw: selectedTotal,
            technicalTopLineTotalKrw: technicalTotal,
            savingsKrw: savings,
            savingsRate,
          },
    lowerPriceAlternative: pick === null
      ? null
      : lowerPriceAlternativeOf(
          component.procurement_decision,
          groups.map((group) => group.snapshot),
        ),
  };
}

/** 엔진의 기술·구매 결정을 검증해 그대로 투영한다. 조달 계약이 없으면 선정하지 않는다. */
export function selectEngineMatch(
  componentValue: unknown,
  needed: number,
  _usdKrwRate: number | null,
): EngineMatchDecision | null {
  const parsed = EngineSupplierComponent.safeParse(componentValue);
  if (!parsed.success) return null;
  const component = parsed.data;
  const identityFallback = component.identity_fallback;
  const usesProcurementContract = component.procurement_decision !== null
    && component.procurement_decision !== undefined;
  const groups = buildCandidateGroups(component, usesProcurementContract);
  const eligible = groups.filter((group) => group.snapshot.autoEligible);
  if (usesProcurementContract) {
    const procurement = projectEngineProcurement(component, groups, needed);
    const quantityDeferredSelection = procurement.valid
      && component.procurement_disposition === 'quantity_confirmation_required'
      && component.quantity_resolution === 'missing'
      && procurement.applicationState === 'not_selected'
      && procurement.primaryUnavailabilityReason === 'input_incomplete'
      && procurement.technicalTop?.snapshot.autoEligible === true
      && procurement.technicalTop.snapshot.selectionRecommendation === 'preselect'
      ? procurement.technicalTop
      : null;
    const selected = procurement.valid
      ? procurement.selected ?? quantityDeferredSelection
      : null;
    const recommended = procurement.valid
      ? procurement.recommended ?? quantityDeferredSelection
      : null;
    const selectedMode = selected?.snapshot.selectionMode
      ?? recommended?.snapshot.selectionMode
      ?? (component.status === 'not_found' ? 'unmatched' : 'review');
    const recommendationType: BomQuoteRecommendationTypeType = selected === null
      ? 'none'
      : procurement.packagingPreferenceUsed
        ? 'purchase-fit'
        : procurement.priceOptimizationUsed
        ? 'price'
        : selectedMode === 'spec-compatible'
        ? 'technical'
        : 'identity';
    const applicationReasonCodes: BomQuoteDecisionReasonType[] = procurement.valid
      ? quantityDeferredSelection !== null
        ? ['quantity-confirmation-required']
        : procurement.applicationState === 'provisional_selected'
          ? ['engine-manual-review']
          : procurement.applicationState === 'automatic_selected'
            ? procurement.primaryUnavailabilityReason === 'catalog_inquiry'
              ? ['engine-catalog-selection']
              : ['engine-procurement-recommendation']
            : ['engine-procurement-unavailable']
      : ['no-safe-candidate'];
    const reasonCodes: BomQuoteDecisionReasonType[] = [
      ...applicationReasonCodes,
      ...(procurement.technicalFallbackUsed
        ? ['engine-technical-fallback'] as const
        : []),
      ...(procurement.priceOptimizationUsed
        ? ['strict-spec-price-saving'] as const
        : []),
      ...massPackagingReasonCodes(component.procurement_decision),
      ...(procurement.valid
        && component.procurement_decision?.recommendation_reason_codes.includes(
          'unverified_replacement_withheld',
        ) === true
        ? ['unverified-replacement-withheld'] as const
        : []),
    ];
    const recommendedCandidateKey = recommended?.snapshot.candidateKey ?? null;
    const technicalTopPick = procurement.technicalTop === null
      ? null
      : storedCandidatePick(procurement.technicalTop.snapshot, needed, null).pick;
    return {
      evidence: evidenceFromDecision(
        component,
        identityFallback,
        procurement.applicationState,
        procurement.confirmationRequired,
        procurement.primaryUnavailabilityReason,
        groups,
        eligible,
        selected,
        procurement.technicalTop,
        procurement.technicalFallbackUsed,
        recommendedCandidateKey,
        procurement.pick,
        selectedMode,
        recommendationType,
        reasonCodes,
        needed,
        technicalTopPick,
        BOM_ENGINE_SELECTION_POLICY_VERSION,
      ),
      candidate: selected?.representative ?? null,
      candidateKey: selected?.snapshot.candidateKey ?? null,
      recommendedCandidateKey,
      offerKey: selected === null ? null : procurement.offerKey,
      pick: procurement.pick,
      snapshots: groups.map((group) => group.snapshot),
    };
  }
  const selectedMode = component.status === 'not_found'
    ? 'unmatched'
    : groups[0]?.snapshot.selectionMode ?? 'review';
  return {
    evidence: evidenceFromDecision(
      component,
      identityFallback,
      'not_selected',
      false,
      null,
      groups,
      eligible,
      null,
      groups[0] ?? null,
      false,
      null,
      null,
      selectedMode,
      'none',
      ['engine-procurement-unavailable'],
      needed,
      null,
      BOM_ENGINE_SELECTION_POLICY_VERSION,
    ),
    candidate: null,
    candidateKey: null,
    recommendedCandidateKey: null,
    offerKey: null,
    pick: null,
    snapshots: groups.map((group) => group.snapshot),
  };
}

function remapExplicitCandidate(
  item: BomQuoteItemInputType,
  snapshots: StoredCandidateType[],
): StoredCandidateType | null {
  const byEngineKey = snapshots.find((candidate) => candidate.candidateKey === item.selectedCandidateKey);
  if (byEngineKey !== undefined) return byEngineKey;
  const currentOffer = item.selectedOffer;
  if (currentOffer !== null) {
    const byOffer = snapshots.find((candidate) => candidate.offers.some((offer) =>
      offer.supplier.toLocaleLowerCase() === currentOffer.supplier.toLocaleLowerCase() &&
      offer.supplierSku === currentOffer.supplierSku &&
      offer.packaging === currentOffer.packaging,
    ));
    if (byOffer !== undefined) return byOffer;
  }
  return null;
}

function remappedPinnedOfferKey(
  item: BomQuoteItemInputType,
  candidate: StoredCandidateType,
): string | null {
  const current = item.selectedOffer;
  if (current?.pinned !== true) return null;
  return candidate.offers.find((offer) =>
    offer.supplier.toLocaleLowerCase() === current.supplier.toLocaleLowerCase() &&
    offer.supplierSku === current.supplierSku &&
    offer.packaging === current.packaging,
  )?.offerKey ?? null;
}

async function partIdForCandidate(candidate: EngineSupplierCandidateType): Promise<string | null> {
  const mpnNorm = normalizeMpn(candidate.product.manufacturer_part_number);
  if (mpnNorm === '') return null;
  const manufacturer = resolveManufacturer(candidate.product.manufacturer);
  const exact = await prisma.spPart.findUnique({
    where: { mpnNorm_manufacturerNorm: { mpnNorm, manufacturerNorm: manufacturer.norm } },
    select: { id: true },
  });
  if (exact !== null) return String(exact.id);
  // 공급사별 제조사 표기가 아직 별칭 사전에 없더라도 같은 MPN 인제스트 행을 연결한다.
  const byMpn = await prisma.spPart.findFirst({ where: { mpnNorm }, orderBy: { lastSeenAt: 'desc' }, select: { id: true } });
  return byMpn === null ? null : String(byMpn.id);
}

export interface ApplyEngineSupplierResult {
  applied: boolean;
  candidateSnapshots: QuoteCandidateSnapshotInput[];
  searchTraceSnapshots: QuoteSearchTraceSnapshotInput[];
  processedRowIndexes: number[];
}

export interface QuoteSearchTraceSnapshotInput {
  rowIdx: number;
  componentId: string;
  trace: EngineSupplierSearchTraceType;
}

/** 관리자와 동일한 공급사 검색 결과를 견적 행에 직접 반영한다. */
export async function applyEngineSupplierResult(
  items: BomQuoteItemInputType[],
  envelopeValue: unknown,
  setQty: number,
  spareQty: number,
  usdKrwRate: number | null,
  log?: Pick<FastifyBaseLogger, 'warn'>,
  preserveExplicitSelections = true,
): Promise<ApplyEngineSupplierResult> {
  const parsed = EngineSupplierEnvelope.safeParse(envelopeValue);
  if (!parsed.success) {
    return {
      applied: false,
      candidateSnapshots: [],
      searchTraceSnapshots: [],
      processedRowIndexes: [],
    };
  }
  if (
    parsed.data.procurement_decision_contract_status !== 'current'
    || parsed.data.search.components.some((component) =>
      component.procurement_decision === null
      || component.procurement_decision === undefined)
  ) {
    return {
      applied: false,
      candidateSnapshots: [],
      searchTraceSnapshots: [],
      processedRowIndexes: [],
    };
  }
  const components = new Map(parsed.data.search.components.map((component) => [component.component_id, component]));
  const candidateSnapshots: QuoteCandidateSnapshotInput[] = [];
  const searchTraceSnapshots: QuoteSearchTraceSnapshotInput[] = [];
  const processedRowIndexes: number[] = [];
  const searchTraceParseFailures: { componentId: string; issues: ParsedEngineSearchTrace['issues'] }[] = [];

  for (const item of items) {
    const componentId = item.sourceRow?.componentId;
    if (typeof componentId !== 'string') continue; // 수동 추가 행은 카탈로그/사용자 선택을 유지
    const component = components.get(componentId);
    if (component === undefined) continue;
    processedRowIndexes.push(item.rowIdx);

    const sourcePartNumber = item.sourceRow?.inputPartNumber;
    const inputPartNumber = typeof sourcePartNumber === 'string' ? sourcePartNumber.trim() : '';
    const needed = neededQty(item.bomQty, setQty, spareQty);
    const parsedTrace = parseEngineSearchTrace(component.search_trace);
    if (parsedTrace.issues.length > 0) {
      searchTraceParseFailures.push({ componentId, issues: parsedTrace.issues });
    }
    if (parsedTrace.trace !== null) {
      searchTraceSnapshots.push({
        rowIdx: item.rowIdx,
        componentId,
        trace: parsedTrace.trace,
      });
    }
    const decision = selectEngineMatch(component, needed, usdKrwRate);
    if (decision === null) continue;

    // 고객/관리자의 명시 선택은 후보 목록·자동 추천만 최신화하고 현재 선택은 보존한다.
    // 후보 키는 제조사 별칭/그룹화 정책이 바뀌면 달라질 수 있어 현재 MPN·제조사·구매 조건으로 재연결한다.
    const explicitSelection = preserveExplicitSelections && (
      item.matchStatus === 'manual' ||
      ['customer', 'catalog', 'admin'].includes(item.selectionSource) ||
      item.selectedOffer?.pinned === true
    );
    const remappedExplicit = explicitSelection && item.selectedCandidateKey !== null
      ? remapExplicitCandidate(item, decision.snapshots)
      : null;
    const retainedSnapshots = retainQuoteCandidateSnapshots(decision.snapshots, [
      item.selectedCandidateKey,
      remappedExplicit?.candidateKey,
      decision.candidateKey,
      decision.recommendedCandidateKey,
      decision.evidence.technicalPreselectionCandidateKey,
      decision.evidence.lowerPriceAlternative?.candidateKey,
    ]);
    candidateSnapshots.push(
      ...retainedSnapshots.map((candidate) => ({ rowIdx: item.rowIdx, candidate })),
    );
    if (explicitSelection) {
      item.recommendedCandidateKey = decision.recommendedCandidateKey;
      const currentReasons = item.matchEvidence?.decisionReasonCodes ?? (
        item.selectionSource === 'catalog' ? ['catalog-choice'] as const : ['customer-choice'] as const
      );
      const remapped = remappedExplicit;
      if (remapped === null) {
        item.selectedCandidateKey = null;
        item.matchEvidence = {
          ...decision.evidence,
          selectedCandidateKey: null,
          selectedTechnicalRank: null,
          selectedMpn: item.mpn === '' ? null : item.mpn,
          selectedManufacturer: item.manufacturerName,
          selectedSupplier: item.selectedOffer?.supplier ?? null,
          selectedSupplierSku: item.selectedOffer?.supplierSku ?? null,
          decisionReasonCodes: [...currentReasons],
          priceEvidence: null,
        };
        continue;
      }
      const pinnedOfferKey = remappedPinnedOfferKey(item, remapped);
      const pinnedOfferMissing = item.selectedOffer?.pinned === true && pinnedOfferKey === null;
      const remappedPick = pinnedOfferMissing
        ? { pick: null, offerKey: null }
        : storedCandidatePick(remapped, needed, usdKrwRate, pinnedOfferKey);
      item.selectedCandidateKey = remapped.candidateKey;
      if (remappedPick.pick !== null) {
        item.selectedOffer = snapshotFromPick(
          remappedPick.pick,
          item.selectedOffer?.pinned === true,
          remappedPick.offerKey,
        );
        item.orderQty = remappedPick.pick.orderQty;
      } else if (item.selectedOffer !== null) {
        item.selectedOffer = { ...item.selectedOffer, offerKey: null };
      }
      item.matchEvidence = selectedEvidence(
        decision.evidence,
        remapped,
        remappedPick.pick,
        needed,
        decision.evidence.priceEvidence?.technicalTopLineTotalKrw ?? null,
        [...currentReasons],
      );
      continue;
    }
    item.matchEvidence = decision.evidence;
    item.recommendedCandidateKey = decision.recommendedCandidateKey;
    item.selectedCandidateKey = decision.candidateKey;

    if (decision.candidate === null) {
      item.mpn = inputPartNumber.slice(0, 191);
      item.partId = null;
      item.matchStatus = 'none';
      item.selectedOffer = null;
      item.orderQty = needed;
      item.selectionSource = 'none';
      continue;
    }

    const product = decision.candidate.product;
    item.mpn = product.manufacturer_part_number.trim().slice(0, 191);
    if (product.manufacturer !== null && product.manufacturer !== undefined && product.manufacturer.trim() !== '') {
      item.manufacturerName = product.manufacturer.trim().slice(0, 191);
    }
    if (product.description !== null && product.description !== undefined && product.description.trim() !== '') {
      item.description = product.description.trim().slice(0, 1000);
    }
    item.partId = await partIdForCandidate(decision.candidate);
    item.matchStatus = 'auto';
    item.selectionSource = 'auto';
    item.selectedOffer = decision.pick === null ? null : snapshotFromPick(decision.pick, false, decision.offerKey);
    item.orderQty = decision.pick?.orderQty ?? needed;
  }
  if (searchTraceParseFailures.length > 0) {
    log?.warn(
      {
        traceFailureCount: searchTraceParseFailures.length,
        traceFailures: searchTraceParseFailures.slice(0, 20),
        omittedTraceFailureCount: Math.max(0, searchTraceParseFailures.length - 20),
      },
      'BOM 공급사 검색 trace 계약 불일치 — 후보 판정은 유지하고 trace만 생략합니다',
    );
  }
  return {
    applied: true,
    candidateSnapshots,
    searchTraceSnapshots,
    processedRowIndexes,
  };
}

/**
 * 관리자 회신 비교의 선정 부품 MPN 최신조회 결과를 기존 기술 후보에 병합한다.
 *
 * 엔진은 선정 MPN을 exact 질의로 조회해 구매 조건의 재고·MOQ·가격·추천을 판정한다.
 * 그러나 그 exact는 "선정 identity에 대한 조회 관계"이지 원본 BOM과의 기술 관계가
 * 아니다. 따라서 기존 후보의 spec-compatible/exact 판정과 candidateKey는 보존하고,
 * 같은 엔진 identityKey의 3사 supplier_offer만 교체한다.
 */
export function applyEngineSelectedIdentityOfferResult(
  items: BomQuoteItemInputType[],
  existingCandidateSnapshots: readonly QuoteCandidateSnapshotInput[],
  envelopeValue: unknown,
  log?: Pick<FastifyBaseLogger, 'warn'>,
  quoteContext: {
    setQty: number;
    spareQty: number;
    usdKrwRate: number | null;
  } = { setQty: 1, spareQty: 0, usdKrwRate: null },
): ApplyEngineSupplierResult {
  const parsed = EngineSupplierEnvelope.safeParse(envelopeValue);
  if (
    !parsed.success
    || parsed.data.procurement_decision_contract_status !== 'current'
    || parsed.data.search.components.some((component) =>
      component.procurement_decision === null
      || component.procurement_decision === undefined)
  ) {
    return {
      applied: false,
      candidateSnapshots: [],
      searchTraceSnapshots: [],
      processedRowIndexes: [],
    };
  }

  const components = new Map(
    parsed.data.search.components.map((component) => [component.component_id, component]),
  );
  const candidatesByRowIdx = new Map<number, StoredCandidateType[]>();
  for (const snapshot of existingCandidateSnapshots) {
    const candidates = candidatesByRowIdx.get(snapshot.rowIdx) ?? [];
    candidates.push(snapshot.candidate);
    candidatesByRowIdx.set(snapshot.rowIdx, candidates);
  }
  const liveSuppliers = new Set<string>(ADMIN_BOM_LIVE_SUPPLIERS);
  const candidateSnapshots: QuoteCandidateSnapshotInput[] = [];
  const searchTraceSnapshots: QuoteSearchTraceSnapshotInput[] = [];
  const processedRowIndexes: number[] = [];
  const searchTraceParseFailures: { componentId: string; issues: ParsedEngineSearchTrace['issues'] }[] = [];

  for (const item of items) {
    const componentId = item.sourceRow?.componentId;
    if (typeof componentId !== 'string' || componentId === '') continue;
    const component = components.get(componentId);
    if (component === undefined) continue;
    const selectedKey = selectedTechnicalCandidateKey(item);
    const currentCandidates = candidatesByRowIdx.get(item.rowIdx) ?? [];
    const current = selectedKey === null
      ? undefined
      : currentCandidates.find((candidate) => candidate.candidateKey === selectedKey);
    const currentIsValid = current !== undefined
      && current.manualSelectable
      && current.identityKey !== ''
      && current.mpn.trim() !== ''
      && normalizeMpn(current.mpn) === normalizeMpn(item.mpn);
    const manualComparisonBootstrap = item.selectionSource === 'partner'
      && item.sourceRow?.manualSupplierComparison === true
      && !currentIsValid;
    if (!manualComparisonBootstrap && !currentIsValid) continue;

    const parsedTrace = parseEngineSearchTrace(component.search_trace);
    if (parsedTrace.issues.length > 0) {
      searchTraceParseFailures.push({ componentId, issues: parsedTrace.issues });
    }
    if (parsedTrace.trace !== null) {
      searchTraceSnapshots.push({
        rowIdx: item.rowIdx,
        componentId,
        trace: parsedTrace.trace,
      });
    }

    if (manualComparisonBootstrap) {
      const needed = neededQty(item.bomQty, quoteContext.setQty, quoteContext.spareQty);
      const decision = selectEngineMatch(component, needed, quoteContext.usdKrwRate);
      const selected = decision?.snapshots.find((candidate) =>
        candidate.selectionMode === 'exact'
        && candidate.manualSelectable
        && candidate.identityKey !== ''
        && normalizeMpn(candidate.mpn) === normalizeMpn(item.mpn));
      processedRowIndexes.push(item.rowIdx);
      if (decision === null || selected === undefined) continue;
      const retainedSnapshots = retainQuoteCandidateSnapshots(decision.snapshots, [
        selected.candidateKey,
        decision.recommendedCandidateKey,
        decision.evidence.technicalPreselectionCandidateKey,
      ]);
      candidateSnapshots.push(...retainedSnapshots.map((candidate) => ({
        rowIdx: item.rowIdx,
        candidate,
      })));
      item.recommendedCandidateKey = decision.recommendedCandidateKey;
      item.selectedCandidateKey = selected.candidateKey;
      item.matchEvidence = selectedEvidence(
        {
          ...decision.evidence,
          selectionApplicationState: 'not_selected',
          confirmationRequired: false,
        },
        selected,
        null,
        needed,
        decision.evidence.priceEvidence?.technicalTopLineTotalKrw ?? null,
        item.matchEvidence?.decisionReasonCodes ?? ['customer-choice'],
      );
      continue;
    }
    if (current === undefined) continue;

    const refreshedOffers = new Map<string, StoredCandidateOfferType>();
    for (const group of buildCandidateGroups(component, true)) {
      if (
        group.snapshot.identityKey !== current.identityKey
        || group.snapshot.selectionMode !== 'exact'
        || !group.snapshot.manualSelectable
      ) continue;
      for (const offer of group.snapshot.offers) {
        if (
          offer.offerKind === 'supplier_offer'
          && liveSuppliers.has(offer.supplier.toLocaleLowerCase())
        ) refreshedOffers.set(offer.offerKey, offer);
      }
    }

    const retainedOffers = current.offers.filter((offer) =>
      offer.offerKind !== 'supplier_offer'
      || !liveSuppliers.has(offer.supplier.toLocaleLowerCase()));
    const refreshedCurrent: StoredCandidateType = {
      ...current,
      offers: [
        ...retainedOffers,
        ...[...refreshedOffers.values()].sort((left, right) =>
          left.supplier.localeCompare(right.supplier)
          || left.offerKey.localeCompare(right.offerKey)),
      ],
    };
    candidateSnapshots.push(...currentCandidates.map((candidate) => ({
      rowIdx: item.rowIdx,
      candidate: candidate.candidateKey === current.candidateKey ? refreshedCurrent : candidate,
    })));
    processedRowIndexes.push(item.rowIdx);
  }

  if (searchTraceParseFailures.length > 0) {
    log?.warn(
      {
        traceFailureCount: searchTraceParseFailures.length,
        traceFailures: searchTraceParseFailures.slice(0, 20),
        omittedTraceFailureCount: Math.max(0, searchTraceParseFailures.length - 20),
      },
      '선정 부품 공급사 최신조회 trace 계약 불일치 — 구매 조건만 생략합니다',
    );
  }
  return {
    applied: true,
    candidateSnapshots,
    searchTraceSnapshots,
    processedRowIndexes,
  };
}

function storedOfferInput(offer: StoredCandidateOfferType): BomOfferInput {
  return {
    supplier: offer.supplier,
    supplierSku: offer.supplierSku,
    packaging: normalizeSupplierPackaging(offer.supplier, offer.packaging),
    currency: offer.priceBreaks[0]?.currency ?? null,
    stock: offer.stock,
    moq: offer.moq,
    orderMultiple: offer.orderMultiple,
    fetchedAt: offer.fetchedAt,
    priceBreaks: offer.priceBreaks,
  };
}

function storedCandidatePick(
  candidate: StoredCandidateType,
  needed: number,
  _usdKrwRate: number | null,
  requestedOfferKey: string | null = null,
): { pick: OfferPick | null; offerKey: string | null } {
  if (candidate.procurementDecision === null) return { pick: null, offerKey: null };
  const eligibleOffers = requestedOfferKey === null
    ? candidate.offers.filter((offer) =>
      offer.procurementDecision?.purchase_fit_rank === 1
      && offer.procurementDecision.purchasable)
    : candidate.offers.filter((offer) => offer.offerKey === requestedOfferKey);
  if (eligibleOffers.length !== 1) return { pick: null, offerKey: null };
  const engineOffer = eligibleOffers[0];
  if (engineOffer === undefined) return { pick: null, offerKey: null };
  const pick = storedEngineDecisionPick(engineOffer, needed, {
    requireTop: requestedOfferKey === null,
    requirePurchasable: true,
  });
  return pick === null
    ? { pick: null, offerKey: null }
    : { pick, offerKey: engineOffer.offerKey };
}

type PartLookupClient = Pick<Prisma.TransactionClient, 'spPart'>;

async function partIdForStoredCandidate(
  candidate: StoredCandidateType,
  db: PartLookupClient = prisma,
): Promise<string | null> {
  const identity = normalizedStoredCandidateIdentity(candidate);
  if (identity === null) return null;
  const exact = await db.spPart.findUnique({
    where: {
      mpnNorm_manufacturerNorm: {
        mpnNorm: identity.mpnNorm,
        manufacturerNorm: identity.manufacturerNorm,
      },
    },
    select: { id: true },
  });
  const byMpn = exact === null && identity.manufacturerNorm === 'unknown'
    ? await db.spPart.findFirst({
        where: { mpnNorm: identity.mpnNorm },
        orderBy: { lastSeenAt: 'desc' },
        select: { id: true },
      })
    : null;
  const part = resolvedStoredCandidatePart(identity, exact, byMpn);
  return part === null ? null : String(part.id);
}

/** 견적에 박제된 모든 후보가 현재 검색 색인에 반영됐는지 확인한다. 후보가 없으면 판정하지 않는다. */
export async function quoteCandidatePartsSearchable(quoteId: bigint): Promise<boolean | null> {
  const candidates = await prisma.spBomQuoteCandidate.findMany({
    where: { quoteId },
    select: { mpn: true, manufacturerName: true },
  });
  if (candidates.length === 0) return null;

  const identities: NormalizedStoredCandidateIdentity[] = [];
  for (const candidate of candidates) {
    const identity = normalizedStoredCandidateIdentity(candidate);
    if (identity === null) return false;
    identities.push(identity);
  }
  const mpnNorms = [...new Set(identities.map((identity) => identity.mpnNorm))];
  const parts = await prisma.spPart.findMany({
    where: { mpnNorm: { in: mpnNorms } },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true, mpnNorm: true, manufacturerNorm: true, indexedAt: true },
  });
  const exact = new Map(parts.map((part) => [`${part.mpnNorm}\u0000${part.manufacturerNorm}`, part] as const));
  const byMpn = new Map<string, (typeof parts)[number]>();
  for (const part of parts) if (!byMpn.has(part.mpnNorm)) byMpn.set(part.mpnNorm, part);

  return identities.every((identity) => {
    const part = resolvedStoredCandidatePart(
      identity,
      exact.get(`${identity.mpnNorm}\u0000${identity.manufacturerNorm}`),
      byMpn.get(identity.mpnNorm),
    );
    return part !== null && part.indexedAt !== null;
  });
}

interface StoredRecommendation {
  applicationState: 'automatic_selected' | 'provisional_selected' | 'not_selected';
  confirmationRequired: boolean;
  procurementUnavailabilityReason: EngineProcurementUnavailabilityReasonType | null;
  candidate: StoredCandidateType;
  pick: OfferPick | null;
  offerKey: string | null;
  technicalPreselectionCandidateKey: string;
  technicalFallbackUsed: boolean;
  technicalTopLineTotalKrw: number | null;
  recommendationType: BomQuoteRecommendationTypeType;
  reasonCodes: BomQuoteDecisionReasonType[];
  lowerPriceAlternative: BomQuoteLowerPriceAlternativeType | null;
}

function hasConsistentProcurementDecision(candidates: StoredCandidateType[]): boolean {
  const first = candidates[0]?.procurementDecision;
  if (first === null || first === undefined) return false;
  const expected = JSON.stringify(first);
  return candidates.every((candidate) =>
    candidate.procurementDecision !== null
    && JSON.stringify(candidate.procurementDecision) === expected);
}

/** 저장된 최신 엔진 조달 결정을 검증해 투영한다. 후보·구매 조건 순위는 재계산하지 않는다. */
function recommendStoredCandidate(
  candidates: StoredCandidateType[],
  needed: number,
  procurementMode: BomQuoteProcurementModeType,
): StoredRecommendation | null {
  if (!hasConsistentProcurementDecision(candidates)) return null;
  const componentDecision = candidates[0]?.procurementDecision;
  if (componentDecision === null || componentDecision === undefined) return null;
  const currentApplicationPolicy = (
    componentDecision.selection_application_policy_version
      === 'supplier-selection-application-v2'
    || componentDecision.selection_application_policy_version
      === 'supplier-selection-application-v3'
    || componentDecision.selection_application_policy_version
      === 'supplier-selection-application-v4'
  );
  if (
    componentDecision.selection_application_policy_version
      === 'supplier-selection-application-v4'
    && componentDecision.procurement_mode !== procurementMode
  ) return null;
  if (
    componentDecision.selection_application_policy_version
      !== 'supplier-selection-application-v4'
    && procurementMode !== 'sample'
  ) return null;
  const quantityDeferred = currentApplicationPolicy
    && componentDecision.required_quantity === needed
    && componentDecision.target_currency.toUpperCase() === 'KRW'
    && componentDecision.status === 'input_incomplete'
    && componentDecision.selection_application_state === 'not_selected'
    && !componentDecision.confirmation_required
    && componentDecision.unavailability_reason_policy_version
      === 'supplier-procurement-unavailability-v1'
    && componentDecision.primary_unavailability_reason === 'input_incomplete'
    && componentDecision.application_candidate_identity_key === null
    && componentDecision.application_candidate_evidence_key === null
    && (componentDecision.automatic_offer_key ?? null) === null
    && (componentDecision.review_offer_key ?? null) === null
    && candidates.every((candidate) =>
      candidate.procurementDisposition === 'quantity_confirmation_required'
      && candidate.quantityResolution === 'missing');
  if (quantityDeferred) {
    const technicalIdentityKey = componentDecision.technical_preselection_identity_key;
    const technicalEvidenceKey = componentDecision.technical_preselection_evidence_key;
    if (technicalIdentityKey === null || technicalEvidenceKey === null) return null;
    const technicalTopCandidates = candidates.filter((candidate) =>
      candidate.identityKey === technicalIdentityKey
      && candidate.technicalEvidenceKey === technicalEvidenceKey
      && candidate.selectionRecommendation === 'preselect'
      && candidate.selectionEligibility === 'automatic'
      && candidate.autoEligible);
    if (technicalTopCandidates.length !== 1) return null;
    const technicalTop = technicalTopCandidates[0];
    if (technicalTop === undefined) return null;
    return {
      applicationState: 'not_selected',
      confirmationRequired: false,
      procurementUnavailabilityReason: 'input_incomplete',
      candidate: technicalTop,
      pick: null,
      offerKey: null,
      technicalPreselectionCandidateKey: technicalTop.candidateKey,
      technicalFallbackUsed: false,
      technicalTopLineTotalKrw: null,
      recommendationType:
        technicalTop.selectionMode === 'spec-compatible' ? 'technical' : 'identity',
      reasonCodes: ['quantity-confirmation-required'],
      lowerPriceAlternative: null,
    };
  }
  if (
    !currentApplicationPolicy
    || componentDecision.required_quantity !== needed
    || componentDecision.target_currency.toUpperCase() !== 'KRW'
    || (componentDecision.status !== 'automatic_recommended'
      && componentDecision.status !== 'review_recommended'
      && componentDecision.status !== 'catalog_selected')
  ) return null;
  const catalogSelected = componentDecision.status === 'catalog_selected';
  const automatic = componentDecision.status === 'automatic_recommended'
    || catalogSelected;
  const applicationState = componentDecision.selection_application_state;
  if (
    applicationState !== (automatic ? 'automatic_selected' : 'provisional_selected')
    || componentDecision.confirmation_required !== !automatic
  ) return null;
  const technicalIdentityKey = componentDecision.technical_preselection_identity_key;
  const technicalEvidenceKey = componentDecision.technical_preselection_evidence_key;
  const identityKey = componentDecision.application_candidate_identity_key;
  const evidenceKey = componentDecision.application_candidate_evidence_key;
  if (
    technicalIdentityKey === null
    || technicalEvidenceKey === null
    || identityKey === null
    || evidenceKey === null
  ) return null;
  const fallbackUsed = identityKey !== technicalIdentityKey || evidenceKey !== technicalEvidenceKey;
  const priceOptimizationUsed = (
    (
      componentDecision.selection_application_policy_version
        === 'supplier-selection-application-v3'
      || componentDecision.selection_application_policy_version
        === 'supplier-selection-application-v4'
    )
    && componentDecision.price_optimization_used
  );
  const packagingPreferenceUsed = (
    componentDecision.selection_application_policy_version
      === 'supplier-selection-application-v4'
    && componentDecision.packaging_preference_used
  );
  if (
    componentDecision.selection_application_policy_version
      === 'supplier-selection-application-v2'
      ? componentDecision.technical_fallback_used !== fallbackUsed
      : fallbackUsed
        ? Number(componentDecision.technical_fallback_used)
          + Number(priceOptimizationUsed)
          + Number(packagingPreferenceUsed) !== 1
        : componentDecision.technical_fallback_used || priceOptimizationUsed
  ) return null;
  const technicalTopCandidates = candidates.filter((candidate) =>
    candidate.identityKey === technicalIdentityKey
    && candidate.technicalEvidenceKey === technicalEvidenceKey
    && candidate.selectionRecommendation === 'preselect');
  if (technicalTopCandidates.length !== 1) return null;
  const technicalTop = technicalTopCandidates[0];
  if (technicalTop === undefined) return null;
  const selected = candidates.filter((candidate) =>
    candidate.identityKey === identityKey
    && candidate.technicalEvidenceKey === evidenceKey
    && candidate.selectionRecommendation !== 'exclude');
  if (selected.length !== 1) return null;
  const candidate = selected[0];
  if (
    candidate?.selectionEligibility !== (automatic ? 'automatic' : 'manual_review')
  ) return null;
  if (catalogSelected) {
    if (
      componentDecision.unavailability_reason_policy_version
        !== 'supplier-procurement-unavailability-v1'
      || componentDecision.primary_unavailability_reason !== 'catalog_inquiry'
      || candidate !== technicalTop
      || candidate.selectionRecommendation !== 'preselect'
      || candidate.offers.length === 0
      || candidate.offers.some((offer) =>
        offer.offerKind !== 'manufacturer_catalog'
        || offer.procurementDecision?.recommendation !== 'none')
      || (componentDecision.automatic_offer_key ?? null) !== null
      || (componentDecision.review_offer_key ?? null) !== null
    ) return null;
    return {
      applicationState,
      confirmationRequired: false,
      procurementUnavailabilityReason: 'catalog_inquiry',
      candidate,
      pick: null,
      offerKey: null,
      technicalPreselectionCandidateKey: technicalTop.candidateKey,
      technicalFallbackUsed: false,
      technicalTopLineTotalKrw: null,
      recommendationType: 'identity',
      reasonCodes: ['engine-catalog-selection'],
      lowerPriceAlternative: null,
    };
  }
  const offerKey = automatic
    ? componentDecision.automatic_offer_key
    : componentDecision.review_offer_key;
  if (offerKey === null || offerKey === undefined) return null;
  const offer = candidate.offers.find((entry) => entry.offerKey === offerKey);
  if (offer === undefined) return null;
  const pick = storedEngineDecisionPick(offer, needed, {
    recommendation: automatic ? 'automatic' : 'manual_review',
    requireTop: true,
    requirePurchasable: true,
  });
  if (pick === null) return null;
  const technicalTopPick = storedCandidatePick(technicalTop, needed, null).pick;
  const recommendationType: BomQuoteRecommendationTypeType = packagingPreferenceUsed
    ? 'purchase-fit'
    : priceOptimizationUsed
      ? 'price'
    : automatic
      ? candidate.selectionMode === 'spec-compatible' ? 'technical' : 'identity'
      : 'none';
  const reasonCodes: BomQuoteDecisionReasonType[] = [
    automatic ? 'engine-procurement-recommendation' : 'engine-manual-review',
    ...(componentDecision.technical_fallback_used
      ? ['engine-technical-fallback'] as const
      : []),
    ...(priceOptimizationUsed ? ['strict-spec-price-saving'] as const : []),
    ...massPackagingReasonCodes(componentDecision),
  ];
  return {
    applicationState,
    confirmationRequired: componentDecision.confirmation_required,
    procurementUnavailabilityReason: null,
    candidate,
    pick,
    offerKey,
    technicalPreselectionCandidateKey: technicalTop.candidateKey,
    technicalFallbackUsed: componentDecision.technical_fallback_used,
    technicalTopLineTotalKrw: pickLineTotal(technicalTopPick),
    recommendationType,
    reasonCodes,
    lowerPriceAlternative: lowerPriceAlternativeOf(componentDecision, candidates),
  };
}

function selectedEvidence(
  previous: BomQuoteMatchEvidenceType | null,
  candidate: StoredCandidateType,
  pick: OfferPick | null,
  needed: number,
  technicalTopLineTotalKrw: number | null,
  reasonCodes: BomQuoteDecisionReasonType[],
  recommendation?: StoredRecommendation | null,
): BomQuoteMatchEvidenceType | null {
  if (previous === null) return null;
  const lineTotal = pickLineTotal(pick);
  const savings = lineTotal === null || technicalTopLineTotalKrw === null
    ? null
    : Math.round((technicalTopLineTotalKrw - lineTotal) * 100) / 100;
  return {
    ...previous,
    procurementUnavailabilityReason:
      recommendation?.procurementUnavailabilityReason ?? null,
    candidateStatus: candidate.status,
    selectionMode: candidate.selectionMode,
    selectedMpn: candidate.mpn,
    selectedManufacturer: candidate.manufacturerName,
    selectedSupplier: pick?.offer.supplier ?? null,
    selectedSupplierSku: pick?.offer.supplierSku ?? null,
    selectedLifecycle: storedLifecycleSummary([candidate]),
    selectedReplacementSources: candidate.replacementSources,
    selectedReplacementForMpn: candidate.replacementForMpn,
    identityConfidence: candidate.identityConfidence,
    specificationConfidence: candidate.specificationConfidence,
    conflicts: candidate.conflicts,
    missingRequirements: candidate.missingRequirements,
    reasons: candidate.reasons,
    corroboratingSuppliers: candidate.corroboratingSuppliers,
    ...(recommendation === undefined
      ? {}
      : {
          recommendedCandidateKey: recommendation?.candidate.candidateKey ?? null,
          recommendationType: recommendation?.recommendationType ?? 'none',
          technicalPreselectionCandidateKey:
            recommendation?.technicalPreselectionCandidateKey
            ?? previous.technicalPreselectionCandidateKey
            ?? null,
          technicalFallbackUsed: recommendation?.technicalFallbackUsed ?? false,
        }),
    selectedCandidateKey: candidate.candidateKey,
    selectedTechnicalRank: candidate.technicalRank,
    decisionReasonCodes: reasonCodes,
    verifiedRequirementCount: candidate.verifiedRequirementCount,
    requiredRequirementCount: candidate.requiredRequirementCount,
    priceEvidence:
      pick === null
        ? null
        : {
            neededQty: needed,
            orderQty: pick.orderQty,
            lineTotalKrw: lineTotal,
            technicalTopLineTotalKrw,
            savingsKrw: savings,
            savingsRate:
              savings === null || technicalTopLineTotalKrw === null || technicalTopLineTotalKrw <= 0
                ? null
                : savings / technicalTopLineTotalKrw,
          },
  };
}

/** 고른 것이 없는 행의 근거 — 앞에 고른 부품의 흔적을 지운다. */
const withoutSelection = (evidence: BomQuoteMatchEvidenceType | null): BomQuoteMatchEvidenceType | null =>
  evidence === null
    ? null
    : {
        ...evidence,
        selectedCandidateKey: null,
        selectedTechnicalRank: null,
        selectedMpn: null,
        selectedManufacturer: null,
        selectedSupplier: null,
        selectedSupplierSku: null,
        priceEvidence: null,
      };

function needsEngineProcurementReevaluation(
  candidates: StoredCandidateType[],
  needed: number,
  usdKrwRate: number | null,
  procurementMode: BomQuoteProcurementModeType,
): boolean {
  if (candidates.length === 0) return false;
  if (!hasConsistentProcurementDecision(candidates)) {
    return candidates.some((candidate) => candidate.engineCandidates.length > 0);
  }
  const applicationPolicy =
    candidates[0]?.procurementDecision?.selection_application_policy_version;
  if (
    applicationPolicy !== 'supplier-selection-application-v4'
    && (applicationPolicy !== 'supplier-selection-application-v3'
      || procurementMode !== 'sample')
  ) return candidates.some((candidate) => candidate.engineCandidates.length > 0);
  return candidates.some((candidate) =>
    (
      candidate.procurementDecision?.selection_application_policy_version
        === 'supplier-selection-application-v4'
      && candidate.procurementDecision.procurement_mode !== procurementMode
    )
    || candidate.procurementDecision?.required_quantity !== needed
    || candidate.offers.some((offer) => {
      const decision = offer.procurementDecision;
      if (decision?.source_currency?.toUpperCase() !== 'USD') return false;
      return usdKrwRate === null
        ? decision.exchange_rate !== null && decision.exchange_rate !== undefined
        : decision.exchange_rate === null
          || decision.exchange_rate === undefined
          || Math.abs(decision.exchange_rate - usdKrwRate) > 0.000001;
    }),
  );
}

const BATCH_REEVALUATION_CHUNK_SIZE = 50;
const BATCH_REEVALUATION_TIMEOUT_MS = 15_000;

function collectUniqueEngineCandidates(candidates: StoredCandidateType[]): EngineSupplierCandidateType[] {
  const unique = new Map<string, EngineSupplierCandidateType>();
  for (const candidate of candidates) {
    for (const engineCandidate of candidate.engineCandidates) {
      unique.set(JSON.stringify(engineCandidate), engineCandidate);
    }
  }
  return [...unique.values()];
}

function decisionFromBatchCandidates(
  componentId: string,
  candidates: EngineSupplierCandidateType[],
  procurementDecision: z.infer<typeof EngineComponentProcurementDecision>,
  identityFallback: boolean,
  procurementDisposition: StoredCandidateType['procurementDisposition'],
  quantityResolution: StoredCandidateType['quantityResolution'],
  dispositionReasonCodes: string[],
  needed: number,
  usdKrwRate: number | null,
): EngineMatchDecision | null {
  return selectEngineMatch(
    {
      component_id: componentId,
      status: candidates[0]?.status ?? 'not_found',
      identity_fallback: identityFallback,
      procurement_disposition: procurementDisposition,
      quantity_resolution: quantityResolution,
      disposition_reason_codes: dispositionReasonCodes,
      candidates,
      procurement_decision: procurementDecision,
    },
    needed,
    usdKrwRate,
  );
}

interface PendingBatchReevaluation {
  itemId: string;
  componentId: string;
  needed: number;
  requestedOfferKey: string | null;
  identityFallback: boolean;
  engineCandidates: EngineSupplierCandidateType[];
  procurementDisposition: StoredCandidateType['procurementDisposition'];
  quantityResolution: StoredCandidateType['quantityResolution'];
  dispositionReasonCodes: string[];
}

interface BatchReevaluationOutcome {
  succeeded: Map<string, EngineMatchDecision>;
  degradedItemIds: Set<string>;
  errorCodes: Set<string>;
}

/**
 * 저장 후보를 컴포넌트 50개 청크로 묶어 sp-engine 벌크 재평가를 호출한다 — 행별 순차 호출을
 * 제거해 자동저장 지연을 없앤다. 청크 요청 실패·타임아웃·컴포넌트별 오류는 예외를 던지지
 * 않고 degradedItemIds 에만 표시한다(호출부가 해당 행을 stale 유지로 축퇴시킬 신호).
 *
 * 서킷브레이커: 청크 "요청 자체"가 실패(네트워크 예외·타임아웃·비200·파싱 실패)하면 엔진이
 * 완전히 죽었거나 행업 상태일 가능성이 크므로, 잔여 청크는 호출하지 않고 즉시 전부 축퇴시킨
 * 뒤 중단한다(2,000행 상한에서 청크당 15초 타임아웃을 전부 소진하는 최악의 지연을 방지).
 * 컴포넌트별 status:'error'는 엔진이 응답했다는(=살아있다는) 뜻이라 서킷브레이커를 열지
 * 않고 그 컴포넌트만 격리한 채 다음 청크를 계속 시도한다.
 */
async function batchReevaluateStoredProcurement(
  pending: PendingBatchReevaluation[],
  usdKrwRate: number | null,
  exchangeRateSnapshot: BomQuoteExchangeRateSnapshotType | null,
  procurementMode: BomQuoteProcurementModeType,
): Promise<BatchReevaluationOutcome> {
  const succeeded = new Map<string, EngineMatchDecision>();
  const degradedItemIds = new Set<string>();
  const errorCodes = new Set<string>();
  const procurementPolicy = buildEngineProcurementPolicy(
    usdKrwRate,
    exchangeRateSnapshot,
    procurementMode,
  );

  for (let offset = 0; offset < pending.length; offset += BATCH_REEVALUATION_CHUNK_SIZE) {
    const chunk = pending.slice(offset, offset + BATCH_REEVALUATION_CHUNK_SIZE);
    let parsed: z.infer<typeof EngineProcurementReevaluationBatchResponse> | null = null;
    try {
      const response = await engineFetch(
        '/supplier-search/procurement/reevaluate-batch',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contract_version: 'supplier-procurement-reevaluation-batch-v1',
            procurement_policy: procurementPolicy,
            components: chunk.map((entry) => ({
              component_id: entry.componentId,
              candidates: entry.engineCandidates,
              required_quantity: entry.needed,
              requested_offer_key: entry.requestedOfferKey,
              procurement_disposition: entry.procurementDisposition,
              quantity_resolution: entry.quantityResolution,
              disposition_reason_codes: entry.dispositionReasonCodes,
            })),
          }),
        },
        BATCH_REEVALUATION_TIMEOUT_MS,
      );
      if (response.ok) {
        const result = EngineProcurementReevaluationBatchResponse.safeParse(await response.json());
        if (result.success) parsed = result.data;
      }
    } catch {
      parsed = null;
    }
    if (parsed === null) {
      for (const entry of chunk) degradedItemIds.add(entry.itemId);
      errorCodes.add('batch-request-failed');
      // 서킷브레이커 — 남은 청크는 호출을 시도조차 하지 않고 곧바로 축퇴시킨다.
      const remaining = pending.slice(offset + BATCH_REEVALUATION_CHUNK_SIZE);
      if (remaining.length > 0) {
        for (const entry of remaining) degradedItemIds.add(entry.itemId);
        errorCodes.add('batch-circuit-open');
      }
      break;
    }
    const byComponentId = new Map(parsed.components.map((entry) => [entry.component_id, entry] as const));
    for (const entry of chunk) {
      const result = byComponentId.get(entry.componentId);
      if (result === undefined) {
        degradedItemIds.add(entry.itemId);
        errorCodes.add('component-result-missing');
        continue;
      }
      if (result.status === 'error') {
        degradedItemIds.add(entry.itemId);
        errorCodes.add(result.error_code ?? 'unknown-error');
        continue;
      }
      const decision = decisionFromBatchCandidates(
        entry.componentId,
        result.candidates,
        result.procurement_decision,
        entry.identityFallback,
        entry.procurementDisposition,
        entry.quantityResolution,
        entry.dispositionReasonCodes,
        entry.needed,
        usdKrwRate,
      );
      if (decision === null) {
        degradedItemIds.add(entry.itemId);
        errorCodes.add('local-projection-rejected');
        continue;
      }
      succeeded.set(entry.itemId, decision);
    }
  }
  return { succeeded, degradedItemIds, errorCodes };
}

/**
 * 배치 재평가가 실패한 행은 recommendStoredCandidate/재선정 경로에 들어가지 않고 현재 선택을
 * 그대로 둔다(selectedCandidateKey/selectedOffer/matchStatus/selectionSource/matchEvidence
 * 는 아래 reason 코드 추가 외엔 불변). 선택된 구매 조건이 있으면 주문수량만 FE restampAll과 같은
 * 산수로 로컬 재도장한다 — 후보·구매 조건 재순위는 하지 않고, 가격은 이후 computeQuote의 스냅샷
 * 재계산(recalcItems)이 이 orderQty 기준으로 채운다.
 */
function degradeStaleRow(item: BomQuoteItemInputType, needed: number): void {
  // 축퇴는 **구매 조건을 모른다**는 뜻이지 필요수량을 모른다는 뜻이 아니다 — 필요수량은
  // 세트·예비의 함수(neededQty)라 엔진 없이도 확정된다. 구 코드는 selectedOffer 가 있을
  // 때만 갱신해서, 선정 오퍼가 없는 축퇴 행은 세트 수량을 올려도 옛 수량이 그대로 남았다
  // (BOM 여정 1호 B02 실측: 세트 3+예비 1 인데 그 행만 orderQty=1 → **수량 부족 주문**이
  // 견적서·발주까지 흘러간다). MOQ·배수는 있을 때만 얹고, 없으면 필요수량 그대로.
  item.orderQty = item.selectedOffer === null
    ? needed
    : stampOrderQty(needed, item.selectedOffer.moq, item.selectedOffer.orderMultiple);
  if (
    item.matchEvidence !== null
    && !item.matchEvidence.decisionReasonCodes.includes('engine-procurement-unavailable')
  ) {
    item.matchEvidence = {
      ...item.matchEvidence,
      decisionReasonCodes: [...item.matchEvidence.decisionReasonCodes, 'engine-procurement-unavailable'],
    };
  }
}

/**
 * 구매 조건을 고르지 않은 줄의 주문수량을 지금 세트 수에 맞춘다. 후보가 없는 줄 · 후보는 있지만 고르지 못한 줄은 재평가가 지나쳐서,
 * 여기서 맞추지 않으면 앞 세트 수의 수량으로 협력사 견적요청 · 회신 선정 · 발주까지 간다.
 * 원본 줄 정보가 없는 줄(요청에 수량을 적어 새로 더한 줄)은 한 세트 수량을 몰라 그대로 둔다.
 */
export function stampUnselectedOrderQty(
  items: readonly BomQuoteItemInputType[],
  setQty: number,
  spareQty: number,
): void {
  for (const item of items) {
    if (item.selectedOffer !== null || item.sourceRow === null) continue;
    item.orderQty = orderQtyForSets(item.bomQty, null, setQty, spareQty);
  }
}

export function isEngineManagedQuoteSelection(
  item: Pick<BomQuoteItemInputType, 'selectionSource' | 'selectedCandidateKey' | 'selectedOffer'>,
): boolean {
  return item.selectionSource === 'auto'
    || (
      item.selectionSource === 'none'
      && item.selectedCandidateKey === null
      && item.selectedOffer === null
    );
}

/** PATCH 바디가 재평가 트리거 필드(items/setQty/spareQty)를 하나도 포함하지 않으면 호출부가
 *  repriceCandidateSelections 자체를 건너뛸 수 있다 — 제목·메모 전용 자동저장이 매번 엔진을
 *  때리던 낭비 제거. computeQuote+persist(저렴한 재계산)는 이 판단과 무관하게 항상 수행한다. */
export function patchNeedsCandidateReprice(
  body: Pick<BomQuotePatchBodyType, 'items' | 'setQty' | 'spareQty' | 'procurementMode'>,
): boolean {
  return body.items !== undefined
    || body.setQty !== undefined
    || body.spareQty !== undefined
    || body.procurementMode !== undefined;
}

/**
 * 순수 — 저장 후보를 지금 수량으로 다시 판정해야 하는 행이면(always 면 수량이 같아도) 엔진에 보낼 한 줄. 지금 판정이 그대로 맞으면 'current',
 * 엔진에 물을 재료(componentId · 원본 후보)가 없으면 'unavailable'.
 */
function reevaluationOf(
  item: Pick<BomQuoteItemInputType, 'sourceRow' | 'matchEvidence' | 'selectedOffer'> & { id: string },
  rowCandidates: StoredCandidateType[],
  needed: number,
  usdKrwRate: number | null,
  procurementMode: BomQuoteProcurementModeType,
  always = false,
): PendingBatchReevaluation | 'current' | 'unavailable' {
  const quantityConfirmed = item.sourceRow?.quantityConfirmed === true
    && rowCandidates.some((candidate) =>
      candidate.procurementDisposition === 'quantity_confirmation_required'
      || candidate.quantityResolution === 'missing');
  if (
    !always
    && !quantityConfirmed
    && !needsEngineProcurementReevaluation(
      rowCandidates,
      needed,
      usdKrwRate,
      procurementMode,
    )
  ) return 'current';
  const componentId = item.matchEvidence?.componentId
    ?? (typeof item.sourceRow?.componentId === 'string' ? item.sourceRow.componentId : null);
  const engineCandidates = collectUniqueEngineCandidates(rowCandidates);
  if (componentId === null || engineCandidates.length === 0) return 'unavailable';
  return {
    itemId: item.id,
    componentId,
    needed,
    requestedOfferKey: item.selectedOffer?.pinned === true ? item.selectedOffer.offerKey : null,
    identityFallback: item.matchEvidence?.identityFallback ?? false,
    engineCandidates,
    procurementDisposition: quantityConfirmed
      ? 'eligible'
      : rowCandidates[0]?.procurementDisposition ?? 'eligible',
    quantityResolution: quantityConfirmed
      ? 'verified'
      : rowCandidates[0]?.quantityResolution ?? 'verified',
    dispositionReasonCodes: quantityConfirmed
      ? (rowCandidates[0]?.dispositionReasonCodes ?? []).filter(
          (code) => code !== 'quantity_missing',
        )
      : rowCandidates[0]?.dispositionReasonCodes ?? [],
  };
}

/** 저장 후보 행 → 견적 행 번호별 후보(기술 순위 순서 그대로). 읽지 못하는 후보는 뺀다. */
function storedCandidatesByItem(
  rows: readonly Pick<QuoteCandidateRow, 'quoteItemId' | 'payload'>[],
): Map<string, StoredCandidateType[]> {
  const candidates = new Map<string, StoredCandidateType[]>();
  for (const row of rows) {
    const parsed = StoredCandidate.safeParse(row.payload);
    if (!parsed.success) continue;
    const itemId = String(row.quoteItemId);
    const current = candidates.get(itemId) ?? [];
    current.push(parsed.data);
    candidates.set(itemId, current);
  }
  return candidates;
}

/**
 * 저장 후보만 지금 필요 수량으로 다시 판정한다 — 행의 선정 · 주문 수량 · 가격은 건드리지 않는다(SMT 부품 진행 건의 복제,
 * docs/SMARTSMT_INTEGRATION.md §29.8). 후보의 판정은 그것을 받은 수량에서만 쓸 수 있어서(storedEngineDecisionPick), 수량이 바뀐 행은
 * 후보 서랍에서 고를 수 있는 것이 없다. 공급사에 다시 묻지 않는다 — 저장된 시세로 엔진이 계산만 한다.
 * 엔진이 답하지 못한 행은 옛 판정 그대로 둔다. 다시 판정이 필요했던 행 수와 고친 행 수를 준다.
 * alwaysRowIndexes — 수량이 같아도 다시 판정할 행(지금은 쓰지 않는 단가가 후보에 남은 행).
 */
export async function reevaluateQuoteCandidates(
  quoteId: bigint,
  rowIndexes: readonly number[],
  alwaysRowIndexes: readonly number[] = [],
): Promise<{ needed: number; updated: number; errorCodes: string[] }> {
  const none = { needed: 0, updated: 0, errorCodes: [] };
  const always = new Set(alwaysRowIndexes);
  const wanted = [...new Set([...rowIndexes, ...always])];
  if (wanted.length === 0) return none;
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    include: { items: { where: { rowIdx: { in: wanted } }, orderBy: { rowIdx: 'asc' } } },
  });
  if (quote === null || quote.items.length === 0) return none;
  const candidates = storedCandidatesByItem(await prisma.spBomQuoteCandidate.findMany({
    where: { quoteId, quoteItemId: { in: quote.items.map((item) => item.id) } },
    orderBy: [{ quoteItemId: 'asc' }, { technicalRank: 'asc' }],
    select: { quoteItemId: true, payload: true },
  }));
  const usdKrwRate = quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed);
  const rateSnapshot = BomQuoteExchangeRateSnapshot.safeParse(quote.exchangeRateSnapshot);
  const procurementMode = quote.procurementMode as BomQuoteProcurementModeType;
  const pending: PendingBatchReevaluation[] = [];
  const evidenceOf = new Map<string, BomQuoteMatchEvidenceType | null>();
  let unavailable = 0;
  for (const row of quote.items) {
    const item = toItemDto(row);
    const rowCandidates = candidates.get(item.id);
    if (rowCandidates === undefined) continue;
    const asked = reevaluationOf(item, rowCandidates, neededQty(item.bomQty, quote.setQty, quote.spareQty), usdKrwRate, procurementMode, always.has(row.rowIdx));
    if (asked === 'current') continue;
    if (asked === 'unavailable') {
      unavailable += 1;
      continue;
    }
    pending.push(asked);
    evidenceOf.set(item.id, item.matchEvidence);
  }
  if (pending.length === 0) return { ...none, needed: unavailable };
  const outcome = await batchReevaluateStoredProcurement(pending, usdKrwRate, rateSnapshot.success ? rateSnapshot.data : null, procurementMode);
  const done = pending.flatMap((entry) => {
    const decision = outcome.succeeded.get(entry.itemId);
    return decision === undefined ? [] : [{ entry, snapshots: decision.snapshots }];
  });
  if (done.length > 0) {
    await prisma.$transaction(async (tx) => {
      await tx.spBomQuoteCandidate.deleteMany({ where: { quoteId, quoteItemId: { in: done.map(({ entry }) => BigInt(entry.itemId)) } } });
      const rows = done.flatMap(({ entry, snapshots }) => snapshots.map((candidate) => candidateRowData(quoteId, BigInt(entry.itemId), candidate)));
      for (let offset = 0; offset < rows.length; offset += CANDIDATE_INSERT_BATCH_SIZE) {
        await tx.spBomQuoteCandidate.createMany({ data: rows.slice(offset, offset + CANDIDATE_INSERT_BATCH_SIZE) });
      }
      for (const { entry, snapshots } of done) {
        const recommendation = recommendStoredCandidate(snapshots, entry.needed, procurementMode);
        const recommendedCandidateKey = recommendation?.candidate.candidateKey ?? null;
        const evidence = evidenceOf.get(entry.itemId) ?? null;
        await tx.spBomQuoteItem.update({
          where: { id: BigInt(entry.itemId) },
          data: {
            recommendedCandidateKey,
            ...(evidence === null
              ? {}
              : {
                  matchEvidence: {
                    ...evidence,
                    selectionApplicationState: recommendation?.applicationState ?? 'not_selected',
                    confirmationRequired: recommendation?.confirmationRequired ?? false,
                    recommendedCandidateKey,
                    recommendationType: recommendation?.recommendationType ?? 'none',
                    lowerPriceAlternative: recommendation?.lowerPriceAlternative ?? null,
                    // 앞 수량으로 견준 절감액 · 필요 수량이다 — 지금 수량의 값이 아니라 지운다.
                    priceEvidence: null,
                  } as unknown as Prisma.InputJsonValue,
                }),
          },
        });
      }
    }, { maxWait: 10_000, timeout: 60_000 });
  }
  return { needed: pending.length + unavailable, updated: done.length, errorCodes: [...outcome.errorCodes] };
}

/**
 * 수량·환율 변경 시 저장 후보를 sp-engine에서 재평가해 클라이언트 단가 변조를 차단한다.
 * 엔진이 부분/전체로 죽어 있어도(청크 실패·타임아웃·컴포넌트별 오류) 예외를 던지지 않는다 —
 * 실패한 행만 degradeStaleRow로 축퇴시키고 나머지 행 저장은 항상 진행한다(PATCH는 항상 200).
 */
export async function repriceCandidateSelections(
  quoteId: bigint,
  items: (BomQuoteItemInputType & { id?: string })[],
  setQty: number,
  spareQty: number,
  usdKrwRate: number | null,
  exchangeRateSnapshot: BomQuoteExchangeRateSnapshotType | null,
  log: FastifyBaseLogger,
  procurementMode: BomQuoteProcurementModeType = 'sample',
): Promise<QuoteCandidateSnapshotInput[] | undefined> {
  stampUnselectedOrderQty(items, setQty, spareQty);
  const candidateItemIds = items.flatMap((item) =>
    item.id === undefined ? [] : [BigInt(item.id)],
  );
  if (candidateItemIds.length === 0) return undefined;
  const rows = await prisma.spBomQuoteCandidate.findMany({
    where: { quoteId, quoteItemId: { in: candidateItemIds } },
    orderBy: [{ quoteItemId: 'asc' }, { technicalRank: 'asc' }],
  });
  const candidates = storedCandidatesByItem(rows);

  // 1단계 — 재평가가 필요한 행만 모은다. componentId가 없어 애초에 배치에 실을 수 없으면
  // 엔진 호출 없이 바로 축퇴 대상으로 표시한다.
  const itemsNeedingReevaluation = new Set<string>();
  const pending: PendingBatchReevaluation[] = [];
  const degradedItemIds = new Set<string>();
  for (const item of items) {
    if (item.id === undefined) continue;
    const rowCandidates = candidates.get(item.id);
    if (rowCandidates === undefined) continue;
    const asked = reevaluationOf(
      { ...item, id: item.id },
      rowCandidates,
      neededQty(item.bomQty, setQty, spareQty),
      usdKrwRate,
      procurementMode,
    );
    if (asked === 'current') continue;
    itemsNeedingReevaluation.add(item.id);
    if (asked === 'unavailable') degradedItemIds.add(item.id);
    else pending.push(asked);
  }

  // 2단계 — 50개 컴포넌트 청크로 벌크 재평가(실패는 예외 없이 degradedItemIds 로만 표시).
  const missingComponentIdCount = degradedItemIds.size;
  const batchOutcome = pending.length === 0
    ? { succeeded: new Map<string, EngineMatchDecision>(), degradedItemIds: new Set<string>(), errorCodes: new Set<string>() }
    : await batchReevaluateStoredProcurement(
        pending,
        usdKrwRate,
        exchangeRateSnapshot,
        procurementMode,
      );
  for (const itemId of batchOutcome.degradedItemIds) degradedItemIds.add(itemId);

  // 3단계 — 결과를 행에 반영한다. 축퇴 행은 recommendStoredCandidate/재선정 경로로 절대
  // 진입시키지 않는다(여기로 새면 selectedCandidateKey=null && selectionSource==='auto'
  // 리셋 분기가 재현되어 자동 선정·가격이 조용히 소거된다).
  let snapshotsChanged = false;
  const candidateSnapshots: QuoteCandidateSnapshotInput[] = [];
  for (const item of items) {
    if (item.id === undefined) continue;
    let rowCandidates = candidates.get(item.id);
    if (rowCandidates === undefined) continue;
    const needed = neededQty(item.bomQty, setQty, spareQty);
    let reevaluatedEvidence: BomQuoteMatchEvidenceType | null = null;

    if (itemsNeedingReevaluation.has(item.id)) {
      if (degradedItemIds.has(item.id)) {
        degradeStaleRow(item, needed);
        continue;
      }
      const decision = batchOutcome.succeeded.get(item.id);
      if (decision === undefined) {
        // 배치 결과 어디에도 없는 예상 밖 상태 — fail-safe로 축퇴(리셋 분기 진입 차단).
        degradedItemIds.add(item.id);
        batchOutcome.errorCodes.add('missing-batch-result');
        degradeStaleRow(item, needed);
        continue;
      }
      rowCandidates = decision.snapshots;
      reevaluatedEvidence = decision.evidence;
      candidates.set(item.id, rowCandidates);
      // 재평가에 실제로 성공한 행의 스냅샷만 반환한다 — persistQuoteComputed가 이 목록으로
      // quoteItemId 단위 부분 교체를 할 수 있도록(전 행 재삽입 방지).
      candidateSnapshots.push(
        ...rowCandidates.map((candidate) => ({ rowIdx: item.rowIdx, candidate })),
      );
      snapshotsChanged = true;
    }

    const recommendation = recommendStoredCandidate(
      rowCandidates,
      needed,
      procurementMode,
    );
    item.recommendedCandidateKey = recommendation?.candidate.candidateKey ?? null;
    const currentEvidence = reevaluatedEvidence ?? item.matchEvidence;
    if (currentEvidence !== null) {
      item.matchEvidence = {
        ...currentEvidence,
        selectionApplicationState: recommendation?.applicationState ?? 'not_selected',
        confirmationRequired: recommendation?.confirmationRequired ?? false,
        recommendedCandidateKey: item.recommendedCandidateKey,
        recommendationType: recommendation?.recommendationType ?? 'none',
        lowerPriceAlternative: recommendation?.lowerPriceAlternative ?? null,
      };
    }
    const engineManagedSelection = isEngineManagedQuoteSelection(item);
    const selectedCandidateKey = engineManagedSelection
      ? (recommendation?.candidate.candidateKey ?? null)
      : item.selectedCandidateKey;
    if (selectedCandidateKey === null) {
      if (item.selectionSource === 'auto') {
        const inputPartNumber = item.sourceRow?.inputPartNumber;
        const inputManufacturer = item.sourceRow?.inputManufacturer;
        item.mpn = typeof inputPartNumber === 'string' ? inputPartNumber.trim().slice(0, 191) : '';
        item.manufacturerName = typeof inputManufacturer === 'string'
          ? inputManufacturer.trim().slice(0, 191) || null
          : null;
        item.partId = null;
        item.selectedCandidateKey = null;
        item.selectedOffer = null;
        item.matchStatus = 'none';
        item.selectionSource = 'none';
        item.orderQty = needed;
        item.matchEvidence = withoutSelection(item.matchEvidence);
      }
      continue;
    }
    const candidate = rowCandidates.find((entry) => entry.candidateKey === selectedCandidateKey);
    if (candidate === undefined) continue;
    const requestedOfferKey = item.selectedOffer?.pinned === true ? item.selectedOffer.offerKey : null;
    const selected = engineManagedSelection
      && recommendation?.candidate.candidateKey === candidate.candidateKey
      ? { pick: recommendation.pick, offerKey: recommendation.offerKey }
      : storedCandidatePick(candidate, needed, usdKrwRate, requestedOfferKey);
    const candidateChanged = item.selectedCandidateKey !== candidate.candidateKey;
    item.mpn = candidate.mpn;
    item.manufacturerName = candidate.manufacturerName;
    item.description = candidate.description;
    item.selectedCandidateKey = candidate.candidateKey;
    if (engineManagedSelection) {
      item.matchStatus = 'auto';
      item.selectionSource = 'auto';
    }
    if (candidateChanged) item.partId = await partIdForStoredCandidate(candidate);
    item.orderQty = selected.pick?.orderQty ?? needed;
    item.selectedOffer = selected.pick === null
      ? null
      : snapshotFromPick(selected.pick, requestedOfferKey !== null, selected.offerKey);
    item.matchEvidence = selectedEvidence(
      item.matchEvidence,
      candidate,
      selected.pick,
      needed,
      recommendation?.technicalTopLineTotalKrw ?? null,
      item.selectionSource === 'customer'
        ? ['customer-choice', ...(requestedOfferKey === null ? [] : ['offer-choice'] as const)]
        : (recommendation?.reasonCodes ?? item.matchEvidence?.decisionReasonCodes ?? []),
      engineManagedSelection ? recommendation : undefined,
    );
  }

  if (degradedItemIds.size > 0) {
    log.warn(
      {
        quoteId: String(quoteId),
        degradedRowCount: degradedItemIds.size,
        missingComponentIdCount,
        engineErrorCodes: [...batchOutcome.errorCodes],
      },
      'BOM 견적 자동저장: sp-engine 재평가 실패로 일부 행을 stale 유지로 축퇴했습니다',
    );
  }

  return snapshotsChanged ? candidateSnapshots : undefined;
}

function candidateOfferView(
  offer: StoredCandidateOfferType,
  needed: number,
  _usdKrwRate: number | null,
): BomQuoteCandidateOfferType {
  const pick = offer.procurementDecision === null
    ? null
    : storedEngineDecisionPick(offer, needed, {
      requireTop: false,
      requirePurchasable: false,
    });
  return {
    offerKey: offer.offerKey,
    supplier: offer.supplier,
    offerKind: offer.offerKind,
    supplierSku: offer.supplierSku,
    packaging: normalizeSupplierPackaging(offer.supplier, offer.packaging),
    stock: offer.stock,
    moq: offer.moq,
    orderMultiple: offer.orderMultiple,
    productUrl: offer.productUrl,
    fetchedAt: offer.fetchedAt,
    priceBreaks: offer.priceBreaks,
    priceRank: offer.procurementDecision?.price_rank ?? null,
    purchaseFitRank: offer.procurementDecision?.purchase_fit_rank ?? null,
    purchasable: offer.procurementDecision?.purchasable ?? false,
    recommendation: offer.procurementDecision?.recommendation ?? 'none',
    decisionReasonCodes: offer.procurementDecision?.reason_codes ?? [],
    applied:
      pick === null
        ? null
        : {
            orderQty: pick.orderQty,
            breakQty: pick.breakQty,
            unitPrice: pick.unitPrice,
            currency: pick.currency,
            unitPriceKrw: pick.unitPriceKrw,
            lineTotalKrw: pickLineTotal(pick),
            stockShort: pick.stockShort,
          },
  };
}

function selectionEventDto(row: QuoteSelectionEventRow): BomQuoteSelectionEventType {
  const source = BomQuoteSelectionSource.safeParse(row.source);
  const rawCodes = Array.isArray(row.reasonCodes) ? row.reasonCodes : [];
  return {
    id: String(row.id),
    source: source.success ? source.data : 'legacy',
    actorId: row.actorId,
    previousCandidateKey: row.previousCandidateKey,
    selectedCandidateKey: row.selectedCandidateKey,
    previousMpn: row.previousMpn,
    selectedMpn: row.selectedMpn,
    previousOfferKey: row.previousOfferKey,
    selectedOfferKey: row.selectedOfferKey,
    previousLineTotalKrw: row.previousLineTotalKrw === null ? null : Number(row.previousLineTotalKrw),
    selectedLineTotalKrw: row.selectedLineTotalKrw === null ? null : Number(row.selectedLineTotalKrw),
    reasonCodes: rawCodes.flatMap((code) => {
      const parsed = BomQuoteDecisionReason.safeParse(code);
      return parsed.success ? [parsed.data] : [];
    }),
    createdAt: row.createdAt.toISOString(),
  };
}

/** 엔진 재시작과 무관한 DB 후보 비교 응답 — 고객/관리자가 같은 함수를 사용한다. */
export async function getQuoteItemCandidates(
  quoteId: bigint,
  itemId: bigint,
): Promise<BomQuoteItemCandidatesType | null> {
  const quote = await prisma.spBomQuote.findUnique({ where: { id: quoteId } });
  if (quote === null) return null;
  const [itemRow, candidateRows, eventRows] = await Promise.all([
    prisma.spBomQuoteItem.findFirst({
      where: { id: itemId, quoteId },
      include: {
        analysisComponent: {
          select: {
            id: true,
            engineComponentId: true,
            reviewStatus: true,
            confidence: true,
            payload: true,
          },
        },
      },
    }),
    prisma.spBomQuoteCandidate.findMany({ where: { quoteId, quoteItemId: itemId }, orderBy: { technicalRank: 'asc' } }),
    prisma.spBomQuoteSelectionEvent.findMany({ where: { quoteId, quoteItemId: itemId }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ]);
  if (itemRow === null) return null;
  const engineComponentId = itemRow.analysisComponent?.engineComponentId;
  const [searchTraceRow, localCatalogTrace] = engineComponentId === undefined
    ? [null, null]
    : await Promise.all([
        prisma.spBomSupplierSearchTrace.findFirst({
          where: {
            supplierSearchRun: { quoteId },
            engineComponentId,
          },
          orderBy: { createdAt: 'desc' },
          select: { payload: true },
        }),
        loadLatestQuoteLocalCatalogTrace(quoteId, engineComponentId),
      ]);
  const storedSearchTrace = searchTraceRow === null
    ? null
    : EngineSupplierSearchTrace.safeParse(searchTraceRow.payload);
  const searchTrace = storedSearchTrace?.success === true
    ? quoteSearchTrace(storedSearchTrace.data)
    : null;
  const storedSearchRequirements = BomQuoteSearchRequirements.safeParse(
    itemRow.searchRequirements,
  );
  const item = toItemDto(itemRow);
  const needed = neededQty(item.bomQty, quote.setQty, quote.spareQty);
  const stored = candidateRows.flatMap((row) => {
    const parsed = StoredCandidate.safeParse(row.payload);
    return parsed.success ? [parsed.data] : [];
  });
  // 후보 imageUrl 은 검색 당시 스냅샷이므로 도입 전 후보에는 비어 있을 수 있다.
  // 선택 여부와 무관하게 MPN+제조사 정본(없으면 최신 MPN 정본)으로 표시만 보완한다.
  const candidateMpnNorms = uniqueStrings(stored.map((candidate) => normalizeMpn(candidate.mpn))).filter((value) => value !== '');
  const catalogParts = candidateMpnNorms.length === 0
    ? []
    : await prisma.spPart.findMany({
        where: { mpnNorm: { in: candidateMpnNorms } },
        orderBy: { lastSeenAt: 'desc' },
        select: { mpnNorm: true, manufacturerNorm: true, imageUrl: true },
      });
  const catalogImageByExact = new Map<string, string | null>();
  const catalogImageByMpn = new Map<string, string | null>();
  for (const part of catalogParts) {
    catalogImageByExact.set(`${part.mpnNorm}\u0000${part.manufacturerNorm}`, part.imageUrl);
    if (!catalogImageByMpn.has(part.mpnNorm)) catalogImageByMpn.set(part.mpnNorm, part.imageUrl);
  }
  const catalogImageByCandidate = new Map<string, string>();
  for (const candidate of stored) {
    const mpnNorm = normalizeMpn(candidate.mpn);
    if (mpnNorm === '') continue;
    const manufacturerNorm = resolveManufacturer(candidate.manufacturerName).norm;
    const exactKey = `${mpnNorm}\u0000${manufacturerNorm}`;
    const imageUrl = catalogImageByExact.has(exactKey)
      ? (catalogImageByExact.get(exactKey) ?? null)
      : (catalogImageByMpn.get(mpnNorm) ?? null);
    if (imageUrl !== null) catalogImageByCandidate.set(candidate.candidateKey, imageUrl);
  }
  const picks = new Map<string, { pick: OfferPick | null; offerKey: string | null }>();
  for (const candidate of stored) picks.set(candidate.candidateKey, storedCandidatePick(candidate, needed, quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed)));
  const technicalTop = stored
    .filter((candidate) => candidate.selectionRecommendation === 'preselect')
    .sort((a, b) => a.technicalRank - b.technicalRank)[0] ?? null;
  const technicalTopTotal = technicalTop === null ? null : pickLineTotal(picks.get(technicalTop.candidateKey)?.pick ?? null);
  const currentTotal = item.lineTotalKrw;
  const rate = quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed);
  const candidates: BomQuoteCandidateType[] = stored.map((candidate) => {
    const result = picks.get(candidate.candidateKey) ?? { pick: null, offerKey: null };
    const bestTotal = pickLineTotal(result.pick);
    const savings = bestTotal === null || technicalTopTotal === null ? null : Math.round((technicalTopTotal - bestTotal) * 100) / 100;
    const selected = candidate.candidateKey === item.selectedCandidateKey;
    return {
      candidateKey: candidate.candidateKey,
      technicalRank: candidate.technicalRank,
      technicalReviewRank: candidate.technicalReviewRank,
      selectionRecommendation: candidate.selectionRecommendation,
      reviewRecommended: candidate.reviewRecommended,
      priceRank: result.offerKey === null
        ? null
        : candidate.offers.find((offer) => offer.offerKey === result.offerKey)?.procurementDecision?.price_rank ?? null,
      status: candidate.status,
      selectionMode: candidate.selectionMode,
      safety: candidate.safety,
      selectionEligibility: candidate.selectionEligibility,
      autoEligible: candidate.autoEligible,
      manualSelectable: candidate.manualSelectable,
      selectionReasonCodes: candidate.selectionReasonCodes,
      selected,
      recommended: candidate.candidateKey === item.recommendedCandidateKey,
      mpn: candidate.mpn,
      manufacturerName: candidate.manufacturerName,
      description: candidate.description,
      category: candidate.category,
      packageCode: candidate.packageCode,
      lifecycleStatus: candidate.lifecycleStatus,
      lifecycleState: candidate.lifecycleState,
      lifecycleCode: candidate.lifecycleCode,
      lastBuyDate: candidate.lastBuyDate,
      lifecycleSources: candidate.lifecycleSources,
      replacementSources: candidate.replacementSources,
      replacementForMpn: candidate.replacementForMpn,
      replacementType: candidate.replacementType,
      datasheetUrl: candidate.datasheetUrl,
      imageUrl: candidate.imageUrl ?? catalogImageByCandidate.get(candidate.candidateKey) ?? null,
      identityConfidence: candidate.identityConfidence,
      specificationConfidence: candidate.specificationConfidence,
      conflicts: candidate.conflicts,
      missingRequirements: candidate.missingRequirements,
      reasons: candidate.reasons,
      corroboratingSuppliers: candidate.corroboratingSuppliers,
      verifiedRequirementCount: candidate.verifiedRequirementCount,
      requiredRequirementCount: candidate.requiredRequirementCount,
      requirementAssessments: candidate.requirementAssessments,
      verificationComplete: candidate.verificationComplete,
      strictCategoryCoverage: candidate.strictCategoryCoverage,
      technicalEvidenceKey: candidate.technicalEvidenceKey,
      normalizedSpecs: candidate.normalizedSpecs,
      specComparisons: candidate.specComparisons,
      packageComparison: candidate.packageComparison,
      offers: candidate.offers
        .map((offer) => candidateOfferView(offer, needed, rate))
        .sort((a, b) =>
          (a.purchaseFitRank ?? Number.MAX_SAFE_INTEGER) - (b.purchaseFitRank ?? Number.MAX_SAFE_INTEGER)
          || (a.priceRank ?? Number.MAX_SAFE_INTEGER) - (b.priceRank ?? Number.MAX_SAFE_INTEGER)
          || a.offerKey.localeCompare(b.offerKey)),
      bestOfferKey: result.offerKey,
      bestLineTotalKrw: bestTotal,
      lineDeltaKrw: bestTotal === null || currentTotal === null ? null : Math.round((bestTotal - currentTotal) * 100) / 100,
      savingsVsTechnicalKrw: savings,
      savingsVsTechnicalRate:
        savings === null || technicalTopTotal === null || technicalTopTotal <= 0 ? null : savings / technicalTopTotal,
    };
  });
  const originalMpnRaw = item.sourceRow?.inputPartNumber;
  const originalValueRaw = item.sourceRow?.valueRaw;
  const originalRowsRaw = item.sourceRow?.sourceRows;
  const originalRefsRaw = item.sourceRow?.referenceDesignators;
  const originalManufacturerRaw = item.sourceRow?.inputManufacturer;
  const originalPackageCodeRaw = item.sourceRow?.packageCode;
  return {
    quoteId: String(quoteId),
    itemId: String(itemRow.id),
    rowIdx: item.rowIdx,
    extraction: toBomExtractionSource(itemRow.analysisComponent),
    searchRequirements: storedSearchRequirements.success
      ? storedSearchRequirements.data
      : null,
    searchRequirementGuidance:
      item.matchEvidence?.searchRequirementGuidance ?? null,
    originalMpn: typeof originalMpnRaw === 'string' && originalMpnRaw.trim() !== '' ? originalMpnRaw : null,
    originalValue: typeof originalValueRaw === 'string' && originalValueRaw.trim() !== '' ? originalValueRaw : null,
    originalSheetName: item.sourceSheetName,
    originalRows: Array.isArray(originalRowsRaw)
      ? originalRowsRaw.filter((row): row is number => typeof row === 'number' && Number.isInteger(row) && row > 0)
      : [],
    originalReferenceDesignators: Array.isArray(originalRefsRaw)
      ? originalRefsRaw.filter((ref): ref is string => typeof ref === 'string' && ref.trim() !== '').map((ref) => ref.trim())
      : [],
    originalManufacturer:
      typeof originalManufacturerRaw === 'string' && originalManufacturerRaw.trim() !== ''
        ? originalManufacturerRaw
        : null,
    originalPackageCode:
      typeof originalPackageCodeRaw === 'string' && originalPackageCodeRaw.trim() !== ''
        ? originalPackageCodeRaw
        : null,
    bomQty: item.bomQty,
    neededQty: needed,
    currentMpn: item.mpn,
    currentLineTotalKrw: item.lineTotalKrw,
    selectionSource: item.selectionSource,
    selectionApplicationState: item.matchEvidence?.selectionApplicationState ?? 'not_selected',
    confirmationRequired: item.matchEvidence?.confirmationRequired ?? false,
    selectedCandidateKey: item.selectedCandidateKey,
    selectedOfferKey: item.selectedOffer?.offerKey ?? null,
    recommendedCandidateKey: item.recommendedCandidateKey,
    technicalTopCandidateKey: technicalTop?.candidateKey ?? null,
    technicalTopLineTotalKrw: technicalTopTotal,
    technicalFallbackUsed: item.matchEvidence?.technicalFallbackUsed ?? false,
    procurementUnavailabilityReason:
      item.matchEvidence?.procurementUnavailabilityReason ?? null,
    decisionReasonCodes: item.matchEvidence?.decisionReasonCodes ?? [],
    lowerPriceAlternative: bomQuoteLowerPriceAlternative(item),
    localCatalogTrace,
    searchTrace,
    candidates,
    events: eventRows.map(selectionEventDto),
  };
}

const ADMIN_LIVE_SUPPLIER_ORDER = new Map<string, number>(
  ADMIN_BOM_LIVE_SUPPLIERS.map((supplier, index) => [supplier, index] as const),
);

function selectedCandidateForSupplierRefresh(
  item: { selectedCandidateKey: string | null; matchEvidence: unknown; mpn: string },
  candidates: readonly StoredCandidateType[],
): StoredCandidateType | null {
  const selectedKey = selectedTechnicalCandidateKey(item);
  if (selectedKey === null) return null;
  const candidate = candidates.find((entry) => entry.candidateKey === selectedKey) ?? null;
  return candidate !== null
    && candidate.manualSelectable
    && candidate.identityKey !== ''
    && candidate.mpn.trim() !== ''
    && normalizeMpn(candidate.mpn) === normalizeMpn(item.mpn)
    ? candidate
    : null;
}

/**
 * 행별 "선정된 기술 후보" 한 건만 읽는다. 시세 비교는 행마다 선정 후보 하나만 쓰는데, 견적의 모든
 * 후보 payload(행당 ~10건 × ~10KB)를 읽으면 시세 확인 중 2초 폴링마다 수십 MB 가 된다.
 * (quoteItemId, candidateKey) 유니크 인덱스로 필요한 행만 집는다 — candidateKey 컬럼은 저장 시
 * payload.candidateKey 를 그대로 옮긴 값이다(persistQuoteComputed).
 */
async function loadSelectedTechnicalCandidates(
  quoteId: bigint,
  items: readonly { id: bigint; selectedCandidateKey: string | null; matchEvidence: unknown }[],
): Promise<Map<bigint, StoredCandidateType>> {
  const keyByItemId = new Map<bigint, string>();
  for (const item of items) {
    const key = selectedTechnicalCandidateKey(item);
    if (key !== null) keyByItemId.set(item.id, key);
  }
  if (keyByItemId.size === 0) return new Map();
  const rows = await prisma.spBomQuoteCandidate.findMany({
    where: {
      quoteId,
      quoteItemId: { in: [...keyByItemId.keys()] },
      candidateKey: { in: [...new Set(keyByItemId.values())] },
    },
    select: { quoteItemId: true, candidateKey: true, payload: true },
  });
  const selected = new Map<bigint, StoredCandidateType>();
  for (const row of rows) {
    // IN×IN 은 (행, 키) 쌍의 상위집합이다 — 다른 행의 선정 키와 겹친 후보는 버린다.
    if (keyByItemId.get(row.quoteItemId) !== row.candidateKey) continue;
    const parsed = StoredCandidate.safeParse(row.payload);
    if (parsed.success) selected.set(row.quoteItemId, parsed.data);
  }
  return selected;
}

export interface AdminBomSupplierRefreshTarget {
  itemId: string;
  componentId: string;
  candidateKey: string | null;
  identityKey: string | null;
  partNumber: string;
  manufacturer: string | null;
}

/**
 * 선정된 기술 후보 또는 단일검색의 명시적 협력사 선택에서 exact 조회 identity를 만든다.
 * 후자는 아직 엔진 후보가 없으므로 검토 시작 시 분석 스냅샷을 준비한 뒤 엔진 판정을 받는다.
 */
export async function getAdminBomSupplierRefreshTargets(
  quoteId: bigint,
): Promise<AdminBomSupplierRefreshTarget[] | null> {
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    select: {
      sourceKind: true,
      sheets: { select: { sheetIndex: true, selected: true } },
      items: {
        orderBy: { rowIdx: 'asc' },
        select: {
          id: true,
          rowIdx: true,
          included: true,
          sourceSheetIndex: true,
          sourceRow: true,
          mpn: true,
          manufacturerName: true,
          description: true,
          bomQty: true,
          selectionSource: true,
          selectedCandidateKey: true,
          matchEvidence: true,
        },
      },
    },
  });
  if (quote === null) return null;
  const activeItems = filterActiveQuoteItems(quote.items, quote.sheets);
  const selectedByItemId = await loadSelectedTechnicalCandidates(
    quoteId,
    activeItems.filter((item) => item.included),
  );
  const targets = activeItems
    .flatMap<AdminBomSupplierRefreshTarget>((item) => {
      if (!item.included) return [];
      const sourceRow = item.sourceRow !== null
        && typeof item.sourceRow === 'object'
        && !Array.isArray(item.sourceRow)
        ? item.sourceRow
        : null;
      const componentId = sourceRow?.componentId;
      const candidate = selectedByItemId.get(item.id);
      const selected = selectedCandidateForSupplierRefresh(item, candidate === undefined ? [] : [candidate]);
      if (selected !== null && typeof componentId === 'string' && componentId !== '') {
        return [{
          itemId: String(item.id),
          componentId,
          candidateKey: selected.candidateKey,
          identityKey: selected.identityKey,
          partNumber: selected.mpn,
          manufacturer: selected.manufacturerName,
        }];
      }
      if (quote.sourceKind !== 'single_search') return [];
      const manual = singleSearchPartnerComparisonTarget(quoteId, item);
      return manual === null
        ? []
        : [{
          itemId: manual.itemId,
          componentId: manual.componentId,
          candidateKey: null,
          identityKey: null,
          partNumber: manual.partNumber,
          manufacturer: manual.manufacturer,
        }];
    });
  return [...new Map(targets.map((target) => [target.componentId, target] as const)).values()];
}

/**
 * RFQ 비교 모달용 선정 부품 공급사 구매조건 읽기 모델.
 * 공급사 재조회 결과는 기존 후보 스냅샷에 박제되므로 엔진 잡의 수명과
 * 무관하게 재현한다. 선정 가능 여부·수량 적용가는 저장된 엔진 판정을 그대로
 * 투영하고 Node에서 재판정하지 않는다.
 */
export async function getAdminBomSupplierComparisonRows(
  quoteId: bigint,
): Promise<AdminBomSupplierComparisonRowType[] | null> {
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    select: {
      setQty: true,
      spareQty: true,
      usdKrwRateUsed: true,
      sheets: { select: { sheetIndex: true, selected: true } },
      items: {
        orderBy: { rowIdx: 'asc' },
        select: {
          id: true,
          included: true,
          sourceSheetIndex: true,
          bomQty: true,
          mpn: true,
          selectedCandidateKey: true,
          matchEvidence: true,
        },
      },
    },
  });
  if (quote === null) return null;
  const rate = quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed);
  const activeItems = filterActiveQuoteItems(quote.items, quote.sheets)
    .filter((item) => item.included);
  const selectedByItemId = await loadSelectedTechnicalCandidates(quoteId, activeItems);

  return activeItems.flatMap((item) => {
    const candidate = selectedByItemId.get(item.id);
    const selected = selectedCandidateForSupplierRefresh(item, candidate === undefined ? [] : [candidate]);
    if (selected === null) return [];
    const needed = neededQty(item.bomQty, quote.setQty, quote.spareQty);
    const offers = selected.offers.flatMap((offer) => {
      const supplier = offer.supplier.toLocaleLowerCase();
      if (!ADMIN_LIVE_SUPPLIER_ORDER.has(supplier) || offer.offerKind !== 'supplier_offer') {
        return [];
      }
      return [{
        candidateKey: selected.candidateKey,
        candidateMpn: selected.mpn,
        candidateManufacturerName: selected.manufacturerName,
        candidateManualSelectable: selected.manualSelectable,
        offer: candidateOfferView(offer, needed, rate),
      }];
    }).sort((left, right) =>
      (ADMIN_LIVE_SUPPLIER_ORDER.get(left.offer.supplier.toLocaleLowerCase()) ?? 99)
        - (ADMIN_LIVE_SUPPLIER_ORDER.get(right.offer.supplier.toLocaleLowerCase()) ?? 99)
      || (left.offer.applied?.lineTotalKrw ?? Number.MAX_SAFE_INTEGER)
        - (right.offer.applied?.lineTotalKrw ?? Number.MAX_SAFE_INTEGER)
      || left.offer.offerKey.localeCompare(right.offer.offerKey));
    return [{ itemId: String(item.id), offers }];
  });
}

/** 강제 최신조회 trace를 3개 공급사 헤더 상태로 요약한다. */
export async function getAdminBomSupplierAttemptSummaries(
  supplierSearchRunId: bigint | null,
  runStatus: 'idle' | 'running' | 'completed' | 'failed',
  rows: readonly AdminBomSupplierComparisonRowType[],
): Promise<AdminBomSupplierAttemptSummaryType[]> {
  const traces = supplierSearchRunId === null
    ? []
    : await prisma.spBomSupplierSearchTrace.findMany({
        where: { supplierSearchRunId },
        select: { payload: true },
      });
  const attempts = traces.flatMap((row) => {
    const parsed = EngineSupplierSearchTrace.safeParse(row.payload);
    return parsed.success ? parsed.data.attempts : [];
  });
  return ADMIN_BOM_LIVE_SUPPLIERS.map((supplier) => {
    const supplierAttempts = attempts.filter(
      (attempt) => attempt.supplier.toLocaleLowerCase() === supplier,
    );
    const offerCount = rows.reduce(
      (count, row) => count + row.offers.filter(
        (entry) => entry.offer.supplier.toLocaleLowerCase() === supplier,
      ).length,
      0,
    );
    const apiCalls = supplierAttempts.reduce((sum, attempt) => sum + attempt.api_calls, 0);
    const resultCount = supplierAttempts.reduce(
      (sum, attempt) => sum + attempt.result_count,
      0,
    );
    const errorCount = supplierAttempts.filter((attempt) => attempt.outcome === 'error').length;
    const nonExecuted = supplierAttempts.length > 0 && supplierAttempts.every(
      (attempt) => attempt.outcome === 'skipped' || attempt.outcome === 'budget_exhausted',
    );
    const outcome: AdminBomSupplierAttemptSummaryType['outcome'] = runStatus === 'running'
      ? 'pending'
      : runStatus === 'failed'
        ? 'error'
        : runStatus === 'idle'
          ? 'skipped'
          : (offerCount > 0 || resultCount > 0) && errorCount > 0
            ? 'partial_error'
            : offerCount > 0 || resultCount > 0
              ? 'results'
              : errorCount > 0
                ? 'error'
                : nonExecuted || supplierAttempts.length === 0
                  ? 'skipped'
                  : 'empty';
    return { supplier, outcome, apiCalls, resultCount, errorCount };
  });
}

export type QuoteCandidateSelectionResult =
  | 'ok'
  | 'quote-not-found'
  | 'item-not-found'
  | 'candidate-not-found'
  | 'candidate-blocked'
  | 'candidate-not-exact'
  | 'candidate-not-current'
  | 'offer-not-found'
  | 'supplier-not-allowed'
  | 'offer-not-priced';

interface QuoteCandidateSelectionOptions {
  source?: 'customer' | 'admin';
  force?: boolean;
  requireExactMatch?: boolean;
  requireCurrentSelection?: boolean;
  allowedSuppliers?: readonly string[];
  transaction?: Prisma.TransactionClient;
  runtimeConfig?: Awaited<ReturnType<typeof getBomQuoteRuntimeConfig>>;
}

/** 선정 감사 이벤트 초안 — 합계를 다시 낸 뒤 selectedLineTotalKrw 를 채워 완성한다. */
export type QuoteSelectionEventDraft = Omit<QuoteSelectionEventInput, 'selectedLineTotalKrw'>;

export type QuoteCandidateSelectionStageFailure = Exclude<
  QuoteCandidateSelectionResult,
  'ok' | 'quote-not-found' | 'item-not-found'
>;

export type QuoteCandidateSelectionStageResult =
  | QuoteCandidateSelectionStageFailure
  | QuoteSelectionEventDraft;

/**
 * 명시 선택의 메모리 적용 — 후보·구매 조건을 검증해 `item`(DTO)을 고치고 감사 이벤트 초안을 돌려준다.
 * 실패하면 `item` 은 그대로다. 합계 재계산·저장은 호출부 몫이라, 한 건(applyQuoteCandidateSelection)과
 * 여러 건(관리자 공급사 비교의 일괄 선정)이 같은 판정을 쓴다.
 */
export async function stageQuoteCandidateSelection(input: {
  db: Pick<Prisma.TransactionClient, 'spBomQuoteCandidate' | 'spPart'>;
  quote: { id: bigint; setQty: number; spareQty: number };
  /** 저장본 행 — "지금 선정된 기술 후보인가"는 고치기 전 값으로 본다. */
  itemRow: QuoteItemRow;
  /** 고칠 DTO(itemRow 의 toItemDto). */
  item: BomQuoteItemType;
  candidateKey: string;
  requestedOfferKey: string | null;
  actorId: string;
  usdKrwRate: number | null;
  options?: Pick<
    QuoteCandidateSelectionOptions,
    'source' | 'force' | 'requireExactMatch' | 'requireCurrentSelection' | 'allowedSuppliers'
  >;
}): Promise<QuoteCandidateSelectionStageResult> {
  const { db, quote, itemRow, item, requestedOfferKey, actorId, options } = input;
  const candidateKeyValue = input.candidateKey;
  const itemId = itemRow.id;
  const quoteId = quote.id;
  const source = options?.source ?? 'customer';
  if (
    options?.requireCurrentSelection === true
    && selectedTechnicalCandidateKey(itemRow) !== candidateKeyValue
  ) return 'candidate-not-current';
  const candidateRow = await db.spBomQuoteCandidate.findUnique({
    where: { quoteItemId_candidateKey: { quoteItemId: itemId, candidateKey: candidateKeyValue } },
  });
  if (candidateRow === null) return 'candidate-not-found';
  const parsed = StoredCandidate.safeParse(candidateRow.payload);
  if (!parsed.success) return 'candidate-not-found';
  const candidate = parsed.data;
  if (!candidate.manualSelectable) return 'candidate-blocked';
  if (options?.requireExactMatch === true && candidate.selectionMode !== 'exact') {
    return 'candidate-not-exact';
  }
  const requestedOffer = requestedOfferKey === null
    ? null
    : candidate.offers.find((offer) => offer.offerKey === requestedOfferKey);
  if (requestedOfferKey !== null && requestedOffer === undefined) {
    return 'offer-not-found';
  }
  if (
    requestedOffer !== null
    && requestedOffer !== undefined
    && options?.allowedSuppliers !== undefined
    && !options.allowedSuppliers.some(
      (supplier) => supplier.toLocaleLowerCase() === requestedOffer.supplier.toLocaleLowerCase(),
    )
  ) return 'supplier-not-allowed';
  const needed = neededQty(item.bomQty, quote.setQty, quote.spareQty);
  const selected = storedCandidatePick(candidate, needed, input.usdKrwRate, requestedOfferKey);
  if (requestedOfferKey !== null && selected.pick === null) return 'offer-not-priced';
  const technicalTop = await db.spBomQuoteCandidate.findFirst({
    where: { quoteId, quoteItemId: itemId, autoEligible: true },
    orderBy: { technicalRank: 'asc' },
  });
  const technicalParsed = technicalTop === null ? null : StoredCandidate.safeParse(technicalTop.payload);
  const technicalPick = technicalParsed?.success === true
    ? storedCandidatePick(technicalParsed.data, needed, input.usdKrwRate).pick
    : null;
  const previous = {
    candidateKey: item.selectedCandidateKey,
    mpn: item.mpn,
    offerKey: item.selectedOffer?.offerKey ?? null,
    lineTotalKrw: item.lineTotalKrw,
  };
  const reasonCodes: BomQuoteDecisionReasonType[] = [
    source === 'admin'
      ? options?.force === true ? 'admin-force-choice' : 'admin-choice'
      : 'customer-choice',
    ...(requestedOfferKey === null ? [] : ['offer-choice'] as const),
  ];
  item.mpn = candidate.mpn;
  item.manufacturerName = candidate.manufacturerName;
  item.description = candidate.description;
  item.partId = await partIdForStoredCandidate(candidate, db);
  item.matchStatus = 'manual';
  item.selectedCandidateKey = candidate.candidateKey;
  item.selectionSource = source;
  item.selectedOffer = selected.pick === null
    ? null
    : snapshotFromPick(selected.pick, requestedOfferKey !== null, selected.offerKey);
  item.orderQty = selected.pick?.orderQty ?? needed;
  item.matchEvidence = selectedEvidence(
    item.matchEvidence,
    candidate,
    selected.pick,
    needed,
    pickLineTotal(technicalPick),
    reasonCodes,
  );
  return {
    itemId: String(itemId),
    source,
    actorId,
    previousCandidateKey: previous.candidateKey,
    selectedCandidateKey: candidate.candidateKey,
    previousMpn: previous.mpn,
    selectedMpn: candidate.mpn,
    previousOfferKey: previous.offerKey,
    selectedOfferKey: selected.offerKey,
    previousLineTotalKrw: previous.lineTotalKrw,
    reasonCodes,
  };
}

/** 명시 선택 — 후보/구매 조건 키만 신뢰하고 가격·합계는 서버 스냅샷에서 재계산한다. */
export async function applyQuoteCandidateSelection(
  quoteId: bigint,
  itemId: bigint,
  candidateKeyValue: string,
  requestedOfferKey: string | null,
  actorId: string,
  options?: QuoteCandidateSelectionOptions,
): Promise<QuoteCandidateSelectionResult> {
  const db: Pick<Prisma.TransactionClient, 'spBomQuote' | 'spBomQuoteCandidate' | 'spPart'> =
    options?.transaction ?? prisma;
  const quote = await db.spBomQuote.findUnique({ where: { id: quoteId }, include: { items: true, sheets: true } });
  if (quote === null) return 'quote-not-found';
  const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
  const itemRow = activeRows.find((row) => row.id === itemId);
  if (itemRow === undefined) return 'item-not-found';
  const config = options?.runtimeConfig ?? await getBomQuoteRuntimeConfig();
  const items = activeRows.map((row) => toItemDto(row));
  const item = items.find((entry) => entry.id === String(itemId));
  if (item === undefined) return 'item-not-found';
  const staged = await stageQuoteCandidateSelection({
    db,
    quote,
    itemRow,
    item,
    candidateKey: candidateKeyValue,
    requestedOfferKey,
    actorId,
    usdKrwRate: config.usdKrwRate,
    ...(options === undefined ? {} : { options }),
  });
  if (typeof staged === 'string') return staged;
  const computed = computeQuote(items, config.usdKrwRate, quote.shippingFee, quote.managementFee);
  const selectedComputed = computed.items.find((entry) => entry.id === String(itemId));
  await persistQuoteComputed(quoteId, computed, config.usdKrwRate, {
    exchangeRateSnapshot: config.exchangeRateSnapshot,
    selectionEvent: { ...staged, selectedLineTotalKrw: selectedComputed?.lineTotalKrw ?? null },
  }, options?.transaction);
  return 'ok';
}

/** 견적서에 적힌 부품 — 판매처가 빈 글자면 구매 조건 없이 온 줄이다. */
export interface QuotedPart {
  mpn: string;
  manufacturer: string;
  supplier: string;
  supplierSku: string;
}

/**
 * 견적의 행을 견적서에 적힌 부품으로 고른 모습 — 저장하지 않는다. SMT 부품 진행 건을 받은 견적서대로 복제할 때 쓴다(docs/SMARTSMT_INTEGRATION.md §34.2).
 * 그 행에 저장된 후보에서 같은 부품 · 같은 구매 조건을 찾아 이 견적의 수량 · 환율로 고른다. 지금 살 수 있는가는 묻지 않는다 — 재고가 모자라면 화면이
 * 알린다. 구매 조건 없이 온 줄은 고르지 않은 행이다. 후보에서 찾지 못한 행은 결과에 없다.
 * 고객이 직접 고른 것은 기록이 남는다 — 기록이 없으면 그때의 자동 선정이다: 고객이 고른 것으로 적으면 담당자 확인이 빠지고, 직접 고른 것을 자동 선정으로
 * 적으면 이미 정한 것을 또 묻는다. 엔진의 지금 추천과 다른 자동 선정(그 뒤에 시세나 수량이 바뀌었다)은 담당자가 확인하게 둔다.
 */
export async function selectQuotedParts(
  quote: Pick<Prisma.SpBomQuoteGetPayload<object>, 'id' | 'setQty' | 'spareQty' | 'procurementMode' | 'usdKrwRateUsed'>,
  wanted: readonly { row: QuoteItemRow; part: QuotedPart }[],
): Promise<Map<bigint, QuoteItemRow>> {
  const out = new Map<bigint, QuoteItemRow>();
  if (wanted.length === 0) return out;
  const where = { quoteId: quote.id, quoteItemId: { in: wanted.map(({ row }) => row.id) } };
  const [stored, events] = await Promise.all([
    prisma.spBomQuoteCandidate.findMany({ where, orderBy: [{ quoteItemId: 'asc' }, { technicalRank: 'asc' }], select: { quoteItemId: true, payload: true } }),
    prisma.spBomQuoteSelectionEvent.findMany({ where, select: { quoteItemId: true, selectedCandidateKey: true, selectedOfferKey: true } }),
  ]);
  const candidates = storedCandidatesByItem(stored);
  const choiceKey = (itemId: bigint, candidateKey: string | null, offerKey: string | null): string => JSON.stringify([String(itemId), candidateKey, offerKey]);
  const chosenByHand = new Set(events.map((event) => choiceKey(event.quoteItemId, event.selectedCandidateKey, event.selectedOfferKey)));
  const usdKrwRate = quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed);
  const isSame = (a: string | null, b: string): boolean => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();
  for (const { row, part } of wanted) {
    const needed = neededQty(row.bomQty, quote.setQty, quote.spareQty);
    const evidence = toItemDto(row).matchEvidence;
    if (part.supplier === '') {
      out.set(row.id, {
        ...row,
        mpn: part.mpn,
        manufacturerName: part.manufacturer === '' ? null : part.manufacturer,
        partId: null,
        matchStatus: 'none',
        selectionSource: 'none',
        selectedCandidateKey: null,
        selectedOffer: null,
        orderQty: needed,
        lineTotalKrw: null,
        matchEvidence: withoutSelection(evidence) as Prisma.JsonValue,
      });
      continue;
    }
    const rowCandidates = candidates.get(String(row.id)) ?? [];
    const recommendation = recommendStoredCandidate(rowCandidates, needed, quote.procurementMode as BomQuoteProcurementModeType);
    const options = rowCandidates
      .filter((candidate) => isSame(candidate.mpn, part.mpn) && isSame(candidate.manufacturerName, part.manufacturer))
      .flatMap((candidate) =>
        candidate.offers
          .filter((offer) => isSame(offer.supplier, part.supplier) && isSame(offer.supplierSku, part.supplierSku))
          .map((offer) => {
            const byHand = chosenByHand.has(choiceKey(row.id, candidate.candidateKey, offer.offerKey));
            const isRecommended = candidate.candidateKey === recommendation?.candidate.candidateKey && offer.offerKey === recommendation.offerKey;
            return { candidate, offer, byHand, recommended: isRecommended ? recommendation : null };
          }));
    // 포장만 다른 같은 번호가 여럿이면 고객이 고른 기록이 있는 것, 엔진이 추천한 것 순이다.
    const chosen = options.find(({ byHand }) => byHand) ?? options.find(({ recommended }) => recommended !== null) ?? options[0];
    const pick = chosen === undefined
      ? null
      : storedEngineDecisionPick(chosen.offer, needed, { requireTop: false, requirePurchasable: false })
        ?? applyQtyToOffer(storedOfferInput(chosen.offer), needed, usdKrwRate);
    if (chosen === undefined || pick === null) continue;
    const { candidate, offer, byHand } = chosen;
    const recommended = byHand ? null : chosen.recommended;
    const technicalTop = rowCandidates.find((entry) => entry.autoEligible);
    const selected = selectedEvidence(
      evidence,
      candidate,
      pick,
      needed,
      recommended?.technicalTopLineTotalKrw
        ?? (technicalTop === undefined ? null : pickLineTotal(storedCandidatePick(technicalTop, needed, usdKrwRate).pick)),
      byHand ? ['customer-choice', 'offer-choice'] : (recommended?.reasonCodes ?? ['engine-manual-review']),
      recommended ?? undefined,
    );
    const partId = await partIdForStoredCandidate(candidate);
    const lineTotalKrw = pickLineTotal(pick);
    out.set(row.id, {
      ...row,
      mpn: candidate.mpn,
      manufacturerName: candidate.manufacturerName,
      description: candidate.description,
      partId: partId === null ? null : BigInt(partId),
      matchStatus: byHand ? 'manual' : 'auto',
      selectionSource: byHand ? 'customer' : 'auto',
      selectedCandidateKey: candidate.candidateKey,
      selectedOffer: snapshotFromPick(pick, byHand, offer.offerKey),
      orderQty: pick.orderQty,
      lineTotalKrw: lineTotalKrw === null ? null : new Prisma.Decimal(lineTotalKrw),
      matchEvidence: (selected === null || byHand
        ? selected
        : {
            ...selected,
            selectionApplicationState: recommended?.applicationState ?? 'provisional_selected',
            confirmationRequired: recommended?.confirmationRequired ?? true,
          }) as Prisma.JsonValue,
    });
  }
  return out;
}

// 저장되는 견적 행 열(persistQuoteItemsInTransaction 의 dataFor 와 같은 집합).
const PERSISTED_QUOTE_ITEM_FIELDS = [
  'rowIdx',
  'included',
  'mpn',
  'manufacturerName',
  'description',
  'bomQty',
  'orderQty',
  'matchStatus',
  'matchEvidence',
  'recommendedCandidateKey',
  'selectedCandidateKey',
  'selectionSource',
  'partId',
  'selectedOffer',
  'lineTotalKrw',
  'sourceRow',
  'sourceSheetIndex',
  'sourceSheetName',
] as const satisfies readonly (keyof BomQuoteItemInputType | 'lineTotalKrw')[];

// DB 에 적히는 모양으로 본다 — undefined 키는 JSON 에 없고 키 순서는 뜻이 없다.
const asStoredJson = (value: unknown): unknown =>
  value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);

/**
 * 계산 결과가 저장본과 달라진 행의 id — persistQuoteComputed 의 `changedItemIds` 로 넘긴다.
 * `baseline` 은 같은 트랜잭션에서 읽은 저장본 행의 `toItemDto` 다(고치지 않은 사본). 저장되는 열만
 * 비교하므로, 환율이 바뀌어 다른 행의 원화 환산이 달라진 경우도 그 행들이 그대로 잡힌다.
 * 저장본에 짝이 없는 행은 달라진 것으로 본다.
 */
export function changedQuoteItemIds(
  baseline: readonly BomQuoteItemType[],
  computed: readonly QuoteComputedItem<BomQuoteItemType>[],
): Set<string> {
  const baselineById = new Map(baseline.map((item) => [item.id, item] as const));
  const changed = new Set<string>();
  for (const item of computed) {
    const before = baselineById.get(item.id);
    if (
      before === undefined
      || PERSISTED_QUOTE_ITEM_FIELDS.some(
        (field) => !isDeepStrictEqual(asStoredJson(before[field]), asStoredJson(item[field])),
      )
    ) changed.add(item.id);
  }
  return changed;
}

export type AdminQuoteItemSelectionResult =
  | QuoteCandidateSelectionResult
  | 'part-not-found'
  | 'catalog-offer-not-found'
  | 'stale-quote'
  | 'invalid-status'
  | 'quote-busy'
  | 'order-started'
  | 'po-issued'
  | 'rfq-sent';

export interface AdminQuoteSelectionPolicyInput {
  status: string;
  buildStatus: string;
  enrichStatus: string;
  ctId: number | null;
  poCount: number;
  rfqTargetsItem: boolean;
  quoteUpdatedAt: string;
  expectedQuoteUpdatedAt: string;
  force: boolean;
  /**
   * 서비스 계정(/api/svc — SmartSMT)의 견적인가 — 그 견적은 작성 중(draft)에도 부품을 바꿀 수 있다(§12.18).
   * 부품 변경만 넘긴다: 행을 늘리거나 줄이는 추가 · 제거는 넘기지 않아 작성 중에는 계속 막힌다(견적서 부품 줄과 행 순서가 맞아야 한다).
   */
  serviceOwned?: boolean;
}

export type AdminQuoteMutationBlockReason =
  | 'stale-quote'
  | 'invalid-status'
  | 'quote-busy'
  | 'order-started'
  | 'po-issued'
  | 'rfq-sent';

/** 화면 상태와 무관하게 서버가 최종 적용 직전에 재검사하는 관리자 품목 변경 정책. */
export function adminQuoteSelectionBlockReason(
  input: AdminQuoteSelectionPolicyInput,
): AdminQuoteMutationBlockReason | null {
  if (input.quoteUpdatedAt !== input.expectedQuoteUpdatedAt) return 'stale-quote';
  if (input.buildStatus !== 'ready' || input.enrichStatus === 'searching') return 'quote-busy';
  if (input.force) return null;
  if (!isBomQuoteAdminEditable({ status: input.status, serviceOwned: input.serviceOwned === true })) return 'invalid-status';
  if (input.ctId !== null) return 'order-started';
  if (input.poCount > 0) return 'po-issued';
  if (input.rfqTargetsItem) return 'rfq-sent';
  return null;
}

/** requestedItemIds=null은 발송 당시 전체 scope를 뜻한다. */
export function rfqRequestsQuoteItem(
  requestedItemIds: Prisma.JsonValue,
  itemId: string,
  itemIncluded: boolean,
): boolean {
  if (!Array.isArray(requestedItemIds)) return itemIncluded;
  return requestedItemIds.some((value) => value === itemId);
}

/** null·구형 비배열 값은 현재 included 전체를 따라가는 동적 전체 범위다. */
export function rfqUsesDynamicFullScope(requestedItemIds: Prisma.JsonValue): boolean {
  return !Array.isArray(requestedItemIds);
}

/** 업로드 분석 원본과 연결되지 않은 행만 관리자 수동 제거 대상으로 본다. */
export function isManualQuoteItemRow(
  row: Pick<QuoteItemRow, 'sourceSheetIndex' | 'analysisComponentId'>,
): boolean {
  return row.sourceSheetIndex === null && row.analysisComponentId === null;
}

type QuoteCatalogSelectionResult =
  | 'ok'
  | 'quote-not-found'
  | 'item-not-found'
  | 'part-not-found'
  | 'catalog-offer-not-found'
  | 'offer-not-priced';

interface QuoteCatalogSelectionOptions {
  transaction: Prisma.TransactionClient;
  runtimeConfig: Awaited<ReturnType<typeof getBomQuoteRuntimeConfig>>;
  force: boolean;
}

function catalogOfferAuditKey(
  partId: string,
  supplier: string,
  supplierSku: string,
): string {
  const digest = createHash('sha256')
    .update(`${partId}\u0000${supplier}\u0000${supplierSku}`)
    .digest('hex');
  return `catalog:${digest.slice(0, 56)}`;
}

function selectedOfferAuditKey(item: BomQuoteItemType): string | null {
  const offer = item.selectedOffer;
  if (offer === null) return null;
  if (offer.offerKey !== null) return offer.offerKey;
  if (item.partId === null) return null;
  return catalogOfferAuditKey(item.partId, offer.supplier, offer.supplierSku);
}

/** 카탈로그 정체성만 받아 현재 원장의 부품·구매 조건과 수량 적용 결과를 확정한다. */
async function resolveAdminCatalogSelection(
  tx: Pick<Prisma.TransactionClient, 'spPart'>,
  partId: bigint,
  requestedOffer: { supplier: string; supplierSku: string } | null,
  needed: number,
  usdKrwRate: number | null,
) {
  const part = await tx.spPart.findUnique({
    where: { id: partId },
    include: { offers: { include: { priceBreaks: true } } },
  });
  if (part === null) return { result: 'part-not-found' as const };

  const offerInputs = toOfferInputs(part);
  const selectedInput = requestedOffer === null
    ? null
    : offerInputs.find((offer) =>
        offer.supplier === requestedOffer.supplier
        && offer.supplierSku === requestedOffer.supplierSku);
  if (requestedOffer !== null && selectedInput === undefined) {
    return { result: 'catalog-offer-not-found' as const };
  }
  const pick = selectedInput === undefined || selectedInput === null
    ? pickDefaultOffer(offerInputs, needed, usdKrwRate)
    : applyQtyToOffer(selectedInput, needed, usdKrwRate);
  if (requestedOffer !== null && pick === null) return { result: 'offer-not-priced' as const };
  return { result: 'ok' as const, part, pick };
}

/** 관리자 카탈로그 선택 — 영속 부품/구매 조건만 다시 읽어 선택 스냅샷과 합계를 만든다. */
async function applyQuoteCatalogSelection(
  quoteId: bigint,
  itemId: bigint,
  partId: bigint,
  requestedOffer: { supplier: string; supplierSku: string } | null,
  actorId: string,
  options: QuoteCatalogSelectionOptions,
): Promise<QuoteCatalogSelectionResult> {
  const tx = options.transaction;
  const quote = await tx.spBomQuote.findUnique({
    where: { id: quoteId },
    include: { items: true, sheets: true },
  });
  if (quote === null) return 'quote-not-found';
  const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
  const targetRow = activeRows.find((row) => row.id === itemId);
  if (targetRow === undefined) return 'item-not-found';

  const items = activeRows.map((row) => toItemDto(row));
  const item = items.find((entry) => entry.id === String(itemId));
  if (item === undefined) return 'item-not-found';
  const previous = {
    candidateKey: item.selectedCandidateKey,
    mpn: item.mpn,
    offerKey: selectedOfferAuditKey(item),
    lineTotalKrw: item.lineTotalKrw,
  };
  const needed = neededQty(item.bomQty, quote.setQty, quote.spareQty);
  const resolved = await resolveAdminCatalogSelection(
    tx,
    partId,
    requestedOffer,
    needed,
    options.runtimeConfig.usdKrwRate,
  );
  if (resolved.result !== 'ok') return resolved.result;
  const { part, pick } = resolved;

  const reasonCodes: BomQuoteDecisionReasonType[] = [
    options.force ? 'admin-force-choice' : 'admin-choice',
    'catalog-choice',
    ...(requestedOffer === null ? [] : ['offer-choice'] as const),
  ];
  item.mpn = part.mpn;
  item.manufacturerName = part.manufacturerName;
  item.description = part.description;
  item.partId = String(part.id);
  item.matchStatus = 'manual';
  item.selectedCandidateKey = null;
  item.selectionSource = 'admin';
  item.selectedOffer = pick === null
    ? null
    : snapshotFromPick(pick, requestedOffer !== null, null);
  item.orderQty = pick?.orderQty ?? needed;
  item.matchEvidence = item.matchEvidence === null
    ? null
    : {
        ...item.matchEvidence,
        procurementUnavailabilityReason: null,
        candidateStatus: null,
        selectionMode: 'review',
        selectedMpn: part.mpn,
        selectedManufacturer: part.manufacturerName,
        selectedSupplier: pick?.offer.supplier ?? null,
        selectedSupplierSku: pick?.offer.supplierSku ?? null,
        selectedLifecycle: null,
        selectedReplacementSources: [],
        selectedReplacementForMpn: null,
        identityConfidence: null,
        specificationConfidence: null,
        conflicts: [],
        missingRequirements: [],
        reasons: [],
        corroboratingSuppliers: [],
        selectedCandidateKey: null,
        selectedTechnicalRank: null,
        decisionReasonCodes: reasonCodes,
        priceEvidence: null,
      };

  const computed = computeQuote(
    items,
    options.runtimeConfig.usdKrwRate,
    quote.shippingFee,
    quote.managementFee,
  );
  const selectedComputed = computed.items.find((entry) => entry.id === String(itemId));
  const selectedOfferKey = pick === null
    ? null
    : catalogOfferAuditKey(String(part.id), pick.offer.supplier, pick.offer.supplierSku);
  await persistQuoteComputed(quoteId, computed, options.runtimeConfig.usdKrwRate, {
    exchangeRateSnapshot: options.runtimeConfig.exchangeRateSnapshot,
    selectionEvent: {
      itemId: String(itemId),
      source: 'admin',
      actorId,
      previousCandidateKey: previous.candidateKey,
      selectedCandidateKey: null,
      previousMpn: previous.mpn,
      selectedMpn: part.mpn,
      previousOfferKey: previous.offerKey,
      selectedOfferKey,
      previousLineTotalKrw: previous.lineTotalKrw,
      selectedLineTotalKrw: selectedComputed?.lineTotalKrw ?? null,
      reasonCodes,
    },
  }, tx);
  return 'ok';
}

/**
 * SmartBOM 관리자 부품 교체. 부모 견적 행을 잠근 뒤 RFQ·주문·발주 경계를 재검사해
 * 교체와 새 RFQ 발송이 서로 엇갈려 과거 요청 의미를 바꾸지 않게 한다.
 */
export async function applyAdminQuoteItemSelection(
  quoteId: bigint,
  itemId: bigint,
  body: AdminBomQuoteItemSelectionBodyType,
  actorId: string,
): Promise<AdminQuoteItemSelectionResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  return prisma.$transaction(async (tx): Promise<AdminQuoteItemSelectionResult> => {
    const locked = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id
      FROM sp_bom_quote
      WHERE id = ${quoteId}
      FOR UPDATE
    `);
    if (locked.length === 0) return 'quote-not-found';

    const lockedItem = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id
      FROM sp_bom_quote_item
      WHERE id = ${itemId} AND quoteId = ${quoteId}
      FOR UPDATE
    `);
    if (lockedItem.length === 0) return 'item-not-found';
    // 협력사 회신 저장과 강제 변경이 엇갈리지 않도록 같은 잠금 순서(견적→품목→RFQ)를 잡는다.
    await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id
      FROM sp_bom_rfq
      WHERE quoteId = ${quoteId}
      ORDER BY id
      FOR UPDATE
    `);

    const quote = await tx.spBomQuote.findUnique({
      where: { id: quoteId },
      include: { items: true, sheets: true },
    });
    if (quote === null) return 'quote-not-found';
    const target = filterActiveQuoteItems(quote.items, quote.sheets)
      .find((item) => item.id === itemId);
    if (target === undefined) return 'item-not-found';

    const rfqs = await tx.spBomRfq.findMany({
      where: { quoteId },
      select: { id: true, requestedItemIds: true },
    });
    const rfqItems = await tx.spBomRfqItem.findMany({
      where: { quoteItemId: itemId },
      select: { rfqId: true },
    });
    const poCount = await tx.spBomPo.count({ where: { quoteId } });
    const itemIdText = String(itemId);
    const quoteRfqIds = new Set(rfqs.map((rfq) => rfq.id));
    // 데이터 이상이 있더라도 다른 견적의 RFQ까지 초기화하지 않도록 현재 견적 ID로 한 번 더 제한한다.
    const affectedRfqIds = new Set(
      rfqItems.map((item) => item.rfqId).filter((rfqId) => quoteRfqIds.has(rfqId)),
    );
    for (const rfq of rfqs) {
      if (rfqRequestsQuoteItem(rfq.requestedItemIds, itemIdText, target.included)) {
        affectedRfqIds.add(rfq.id);
      }
    }
    const rfqTargetsItem = affectedRfqIds.size > 0;
    const blocked = adminQuoteSelectionBlockReason({
      status: quote.status,
      buildStatus: quote.buildStatus,
      enrichStatus: quote.enrichStatus,
      ctId: quote.ctId,
      poCount,
      rfqTargetsItem,
      quoteUpdatedAt: quote.updatedAt.toISOString(),
      expectedQuoteUpdatedAt: body.expectedQuoteUpdatedAt,
      force: body.force,
      serviceOwned: isServiceMbId(quote.mbId),
    });
    if (blocked !== null) return blocked;

    const selected = body.kind === 'candidate'
      ? await applyQuoteCandidateSelection(
          quoteId,
          itemId,
          body.candidateKey,
          body.offerKey,
          actorId,
          { source: 'admin', force: body.force, transaction: tx, runtimeConfig },
        )
      : await applyQuoteCatalogSelection(
          quoteId,
          itemId,
          BigInt(body.partId),
          body.offer,
          actorId,
          { transaction: tx, runtimeConfig, force: body.force },
        );
    if (selected !== 'ok') return selected;

    // 선택 검증과 저장이 모두 성공한 뒤에만 현재 품목의 기존 협력사 회신을 무효화한다.
    // RFQ 문서·매직링크·요청 범위는 유지해 협력사가 같은 링크에서 새 부품으로 다시 회신한다.
    if (body.force && affectedRfqIds.size > 0) {
      const ids = [...affectedRfqIds];
      await tx.spBomRfqItem.deleteMany({
        where: { quoteItemId: itemId, rfqId: { in: ids } },
      });
      await tx.spBomRfq.updateMany({
        where: { id: { in: ids } },
        data: {
          status: 'requested',
          totalAmount: null,
          deliveryDate: null,
          memo: null,
          respondedAt: null,
          requestedAt: new Date(),
        },
      });
    }

    const pointerReset = await tx.spBomQuoteItem.updateMany({
      where: { id: itemId, quoteId },
      data: { selectedRfqItemId: null },
    });
    if (pointerReset.count !== 1) throw new Error(`BOM quote item ${itemIdText} selection pointer reset lost`);
    await tx.spBomQuote.update({
      where: { id: quoteId },
      data: {
        confirmedShippingFee: null,
        confirmedManagementFee: null,
        confirmedTotal: null,
        ...(body.force && quote.status !== 'requested' && quote.status !== 'reviewing'
          ? { status: 'reviewing', answeredAt: null, answerNote: null }
          : {}),
      },
    });
    return 'ok';
  }, { maxWait: 10_000, timeout: 60_000 });
}

// ── 결제 후 부품 확인 요청(D43) — 대체품 해석 · 결제 후 단일 행 변경 ───────────────────
// D25 관리자 교체(applyAdminQuoteItemSelection)는 견적 전 행을 현재 환율로 다시 계산하고 force 면
// 확정가를 비우고 검토 중으로 되돌린다 — 결제 뒤엔 고객 주문을 흔드는 부작용이다(docs §6.39 D43-10).
// 여기는 **그 행만** 해석·갱신한다. 견적 상태·확정가·다른 행 금액·환율 스냅샷은 건드리지 않는다.
// 해석(resolvePostOrderChange)은 요청 작성 때 근거 박제에도 쓰여, 고객이 본 대체품과 적용되는 행이 같은
// 규칙에서 나온다(가격·재고는 그사이 바뀔 수 있어 적용 때 다시 해석한다).

export type PostOrderReplacementPick =
  | { source: 'candidate'; candidateKey: string; offerKey: string | null }
  | { source: 'catalog'; partId: bigint; offer: { supplier: string; supplierSku: string } | null }
  | { source: 'rfq'; rfqItemId: bigint };

export type PostOrderChange = PostOrderReplacementPick | { source: 'qty'; orderQty: number };

export type PostOrderResolveError =
  | 'quote-not-found'
  | 'item-not-found'
  | 'candidate-not-found'
  | 'candidate-blocked'
  | 'offer-not-found'
  | 'offer-not-priced'
  | 'part-not-found'
  | 'catalog-offer-not-found'
  | 'rfq-item-not-found'
  | 'not-priced'
  // 외화 회신인데 이 견적에 그 통화의 환율이 없다(관리자가 입력해야 한다).
  | 'fx-unavailable'
  | 'no-offer'
  | 'qty-below-needed';

export interface PostOrderResolvedDisplay {
  packageCode: string | null;
  lifecycleCode: string | null;
  datasheetUrl: string | null;
  leadTime: string | null;
  /** 후보 스냅샷에서 고른 대체품만 엔진 판정이 있다. 카탈로그·협력사 회신·수량 변경은 null. */
  engine: BomConfirmEngineVerdictType | null;
}

export interface PostOrderResolvedItem {
  /** 갱신될 행 — recalcItems 로 금액까지 계산된 상태. */
  item: QuoteComputedItem<BomQuoteItemType>;
  previous: {
    mpn: string;
    candidateKey: string | null;
    offerKey: string | null;
    lineTotalKrw: number | null;
    orderQty: number;
  };
  neededQty: number;
  selectedRfqItemId: bigint | null;
  selectedOfferKey: string | null;
  display: PostOrderResolvedDisplay;
  reasonCodes: BomQuoteDecisionReasonType[];
}

type PostOrderDb = Pick<
  Prisma.TransactionClient,
  'spBomQuote' | 'spBomQuoteCandidate' | 'spPart' | 'spBomRfqItem'
>;

const EMPTY_POST_ORDER_DISPLAY: PostOrderResolvedDisplay = {
  packageCode: null,
  lifecycleCode: null,
  datasheetUrl: null,
  leadTime: null,
  engine: null,
};

/** 결제 후 변경을 **계산만** 한다(저장 없음). 요청 작성의 근거 박제와 적용이 같이 쓴다. */
export async function resolvePostOrderChange(
  db: PostOrderDb,
  quoteId: bigint,
  itemId: bigint,
  change: PostOrderChange,
  usdKrwRate: number | null,
): Promise<PostOrderResolvedItem | PostOrderResolveError> {
  const quote = await db.spBomQuote.findUnique({
    where: { id: quoteId },
    include: { items: true, sheets: true },
  });
  if (quote === null) return 'quote-not-found';
  const row = filterActiveQuoteItems(quote.items, quote.sheets).find((entry) => entry.id === itemId);
  if (row === undefined) return 'item-not-found';
  const item = toItemDto(row);
  const needed = neededQty(item.bomQty, quote.setQty, quote.spareQty);
  const previous = {
    mpn: item.mpn,
    candidateKey: item.selectedCandidateKey,
    offerKey: selectedOfferAuditKey(item),
    lineTotalKrw: item.lineTotalKrw,
    orderQty: item.orderQty,
  };
  const reasonCodes: BomQuoteDecisionReasonType[] = ['post-order-amend', 'admin-choice'];
  let selectedRfqItemId: bigint | null = row.selectedRfqItemId;
  let selectedOfferKey: string | null = previous.offerKey;
  let display: PostOrderResolvedDisplay = EMPTY_POST_ORDER_DISPLAY;

  switch (change.source) {
    case 'candidate': {
      const candidateRow = await db.spBomQuoteCandidate.findUnique({
        where: { quoteItemId_candidateKey: { quoteItemId: itemId, candidateKey: change.candidateKey } },
      });
      if (candidateRow === null) return 'candidate-not-found';
      const parsed = StoredCandidate.safeParse(candidateRow.payload);
      if (!parsed.success) return 'candidate-not-found';
      const candidate = parsed.data;
      if (!candidate.manualSelectable) return 'candidate-blocked';
      if (change.offerKey !== null && !candidate.offers.some((offer) => offer.offerKey === change.offerKey)) {
        return 'offer-not-found';
      }
      const selected = storedCandidatePick(candidate, needed, usdKrwRate, change.offerKey);
      if (selected.pick === null) return 'offer-not-priced';
      const technicalTop = await db.spBomQuoteCandidate.findFirst({
        where: { quoteId, quoteItemId: itemId, autoEligible: true },
        orderBy: { technicalRank: 'asc' },
      });
      const technicalParsed = technicalTop === null ? null : StoredCandidate.safeParse(technicalTop.payload);
      const technicalPick = technicalParsed?.success === true
        ? storedCandidatePick(technicalParsed.data, needed, usdKrwRate).pick
        : null;
      if (change.offerKey !== null) reasonCodes.push('offer-choice');
      item.mpn = candidate.mpn;
      item.manufacturerName = candidate.manufacturerName;
      item.description = candidate.description;
      item.partId = await partIdForStoredCandidate(candidate, db);
      item.matchStatus = 'manual';
      item.selectedCandidateKey = candidate.candidateKey;
      item.selectionSource = 'admin';
      item.selectedOffer = snapshotFromPick(selected.pick, true, selected.offerKey);
      item.orderQty = selected.pick.orderQty;
      item.matchEvidence = selectedEvidence(
        item.matchEvidence,
        candidate,
        selected.pick,
        needed,
        pickLineTotal(technicalPick),
        reasonCodes,
      );
      selectedRfqItemId = null;
      selectedOfferKey = selected.offerKey;
      const offer = candidate.offers.find((entry) => entry.offerKey === selected.offerKey);
      display = {
        packageCode: candidate.packageCode,
        lifecycleCode: candidate.lifecycleCode,
        datasheetUrl: candidate.datasheetUrl,
        leadTime: offer?.leadTime ?? null,
        engine: {
          selectionMode: candidate.selectionMode,
          safety: candidate.safety,
          requirements: candidate.requirementAssessments
            .filter((assessment) => assessment.state !== 'not_applicable')
            .map((assessment) => ({
              key: assessment.key,
              label: bomRequirementLabel(assessment.key),
              expected: assessment.expectedDisplay,
              actual: assessment.actualDisplay,
              state: assessment.state,
            })),
          conflicts: candidate.conflicts,
        },
      };
      break;
    }
    case 'catalog': {
      const resolved = await resolveAdminCatalogSelection(db, change.partId, change.offer, needed, usdKrwRate);
      if (resolved.result !== 'ok') return resolved.result;
      const { part, pick } = resolved;
      if (pick === null) return 'no-offer';
      reasonCodes.push('catalog-choice');
      if (change.offer !== null) reasonCodes.push('offer-choice');
      item.mpn = part.mpn;
      item.manufacturerName = part.manufacturerName;
      item.description = part.description;
      item.partId = String(part.id);
      item.matchStatus = 'manual';
      item.selectedCandidateKey = null;
      item.selectionSource = 'admin';
      item.selectedOffer = snapshotFromPick(pick, true, null);
      item.orderQty = pick.orderQty;
      item.matchEvidence = item.matchEvidence === null
        ? null
        : {
            ...item.matchEvidence,
            procurementUnavailabilityReason: null,
            candidateStatus: null,
            selectionMode: 'review',
            selectedMpn: part.mpn,
            selectedManufacturer: part.manufacturerName,
            selectedSupplier: pick.offer.supplier,
            selectedSupplierSku: pick.offer.supplierSku,
            selectedLifecycle: null,
            selectedReplacementSources: [],
            selectedReplacementForMpn: null,
            identityConfidence: null,
            specificationConfidence: null,
            conflicts: [],
            missingRequirements: [],
            reasons: [],
            corroboratingSuppliers: [],
            selectedCandidateKey: null,
            selectedTechnicalRank: null,
            decisionReasonCodes: reasonCodes,
            priceEvidence: null,
          };
      selectedRfqItemId = null;
      selectedOfferKey = catalogOfferAuditKey(String(part.id), pick.offer.supplier, pick.offer.supplierSku);
      display = {
        ...EMPTY_POST_ORDER_DISPLAY,
        packageCode: part.packageCode,
        lifecycleCode: part.lifecycle,
        datasheetUrl: part.datasheetUrl,
      };
      break;
    }
    case 'rfq': {
      const rfqItem = await db.spBomRfqItem.findUnique({
        where: { id: change.rfqItemId },
        include: { rfq: { include: { partner: true } } },
      });
      // 직접 트랙(parent=0)의 회신만 — 마스터딜러의 하위 회신은 관리자 선정 대상이 아니다.
      if (
        rfqItem?.rfq.quoteId !== quoteId ||
        rfqItem.quoteItemId !== itemId ||
        rfqItem.rfq.parentPartnerId !== 0n
      ) {
        return 'rfq-item-not-found';
      }
      if (rfqItem.unitPrice === null) return 'not-priced';
      const orderQty = effectiveRfqReplyQty(needed, rfqItem.replyQty, rfqItem.moq);
      // 외화 회신은 견적 고정 환율로 원화 환산해 박제한다 — 견적 단계 선정(applyPartnerRfqSelection)과
      // 같은 조립기를 쓴다. 이 함수는 계산만 하지만 환율 고정은 예외로 여기서 일어날 수 있다:
      // 굳힌 값이 없으면 지금 굳혀야 요청 작성과 적용이 같은 환율을 본다(품목은 건드리지 않는다).
      const rfqCurrency = asBomPartnerCurrency(rfqItem.currency);
      const partnerOffer = buildPartnerRfqOffer(
        {
          rfqItemId: rfqItem.id,
          partnerName: rfqItem.rfq.partner.name, // 표시 어휘 — 협력사명(고객 박제에선 '당사 협력 공급처'로 바꾼다)
          unitPrice: Number(rfqItem.unitPrice),
          currency: rfqItem.currency,
          replyQty: rfqItem.replyQty,
          moq: rfqItem.moq,
          stock: rfqItem.stock,
          respondedAt: rfqItem.rfq.respondedAt,
        },
        needed,
        rfqCurrency === 'KRW' ? null : await ensureQuotePartnerFx(quoteId, rfqCurrency, db),
      );
      if (partnerOffer === null) return 'fx-unavailable';
      item.selectedOffer = partnerOffer;
      item.selectionSource = 'partner';
      item.selectedCandidateKey = null;
      item.orderQty = orderQty;
      selectedRfqItemId = rfqItem.id;
      selectedOfferKey = `rfq:${String(rfqItem.id)}`;
      display = { ...EMPTY_POST_ORDER_DISPLAY, leadTime: rfqItem.leadTime };
      break;
    }
    case 'qty': {
      if (item.selectedOffer === null) return 'no-offer';
      if (change.orderQty < needed) return 'qty-below-needed';
      item.orderQty = change.orderQty;
      break;
    }
  }

  const [computed] = recalcItems([item], usdKrwRate);
  if (computed === undefined) return 'item-not-found';
  return {
    item: computed,
    previous,
    neededQty: needed,
    selectedRfqItemId,
    selectedOfferKey,
    display,
    reasonCodes,
  };
}

export type PostOrderAmendResult =
  | { result: 'ok'; resolved: PostOrderResolvedItem }
  | { result: PostOrderResolveError };

/**
 * 결제 후 변경 **적용** — 호출측 트랜잭션 안에서 그 행 하나와 선택 이벤트만 쓴다. 호출측이 견적 행을
 * 먼저 잠그고(부품 확인 적용은 요청 행 FOR UPDATE 뒤) 발주 여부를 확인한 뒤 부른다.
 */
export async function amendQuoteItemAfterOrder(
  tx: Prisma.TransactionClient,
  quoteId: bigint,
  itemId: bigint,
  change: PostOrderChange,
  actorId: string,
  usdKrwRate: number | null,
): Promise<PostOrderAmendResult> {
  const resolved = await resolvePostOrderChange(tx, quoteId, itemId, change, usdKrwRate);
  if (typeof resolved === 'string') return { result: resolved };
  const item = resolved.item;
  const updated = await tx.spBomQuoteItem.updateMany({
    where: { id: itemId, quoteId },
    data: {
      mpn: item.mpn,
      manufacturerName: item.manufacturerName,
      description: item.description,
      orderQty: item.orderQty,
      matchStatus: item.matchStatus,
      matchEvidence: item.matchEvidence === null
        ? Prisma.DbNull
        : (item.matchEvidence as Prisma.InputJsonValue),
      selectedCandidateKey: item.selectedCandidateKey,
      selectionSource: item.selectionSource,
      partId: item.partId === null ? null : BigInt(item.partId),
      selectedOffer: item.selectedOffer === null
        ? Prisma.DbNull
        : (item.selectedOffer as Prisma.InputJsonValue),
      lineTotalKrw: item.lineTotalKrw,
      selectedRfqItemId: resolved.selectedRfqItemId,
    },
  });
  if (updated.count !== 1) throw new Error(`BOM quote item ${String(itemId)} post-order amend lost`);
  await tx.spBomQuoteSelectionEvent.create({
    data: {
      quoteId,
      quoteItemId: itemId,
      source: 'admin',
      actorId,
      previousCandidateKey: resolved.previous.candidateKey,
      selectedCandidateKey: item.selectedCandidateKey,
      previousMpn: resolved.previous.mpn,
      selectedMpn: item.mpn,
      previousOfferKey: resolved.previous.offerKey,
      selectedOfferKey: resolved.selectedOfferKey,
      previousLineTotalKrw: resolved.previous.lineTotalKrw,
      selectedLineTotalKrw: item.lineTotalKrw,
      reasonCodes: resolved.reasonCodes,
    },
  });
  return { result: 'ok', resolved };
}

export type AdminQuoteItemAddResult =
  | 'ok'
  | 'quote-not-found'
  | 'part-not-found'
  | 'catalog-offer-not-found'
  | 'offer-not-priced'
  | 'item-limit'
  | 'quantity-too-large'
  | AdminQuoteMutationBlockReason;

export type AdminQuoteItemRemoveResult =
  | 'ok'
  | 'quote-not-found'
  | 'item-not-found'
  | 'original-item'
  | AdminQuoteMutationBlockReason;

const MAX_ACTIVE_BOM_QUOTE_ITEMS = 2000;
const MAX_DATABASE_INT = 2_147_483_647;

export type BomSearchCartMutationResult =
  | 'ok'
  | 'cart-not-found'
  | 'item-not-found'
  | 'part-not-found'
  | 'catalog-offer-not-found'
  | 'offer-not-priced'
  | 'catalog-inquiry-not-found'
  | 'item-limit'
  | 'quantity-too-large';

export type BomQuoteManualItemMutationResult = BomSearchCartMutationResult
  | 'quote-not-found'
  | 'quote-immutable'
  | 'quote-not-ready'
  | 'quote-searching';

/** 회원별 활성 단일검색 draft. 첫 담기 전에는 행을 만들지 않아 견적 이력을 오염시키지 않는다. */
export async function loadActiveBomSearchCart(mbId: string) {
  const quote = await prisma.spBomQuote.findUnique({
    where: { activeSearchCartKey: mbId },
    include: { items: true, sheets: true },
  });
  if (
    quote?.mbId !== mbId
    || quote.sourceKind !== 'single_search'
    || quote.status !== 'draft'
  ) return null;
  return quote;
}

async function lockActiveBomSearchCart(
  tx: Prisma.TransactionClient,
  mbId: string,
) {
  const existing = await tx.spBomQuote.findUnique({
    where: { activeSearchCartKey: mbId },
    select: { id: true },
  });
  if (existing === null) return null;
  await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
    SELECT id FROM sp_bom_quote WHERE id = ${existing.id} FOR UPDATE
  `);
  return tx.spBomQuote.findUnique({
    where: { id: existing.id },
    include: { items: true, sheets: true },
  });
}

type LockedBomSearchCart = NonNullable<Awaited<ReturnType<typeof lockActiveBomSearchCart>>>;

function validSearchCart(
  quote: Awaited<ReturnType<typeof lockActiveBomSearchCart>>,
  mbId: string,
): quote is LockedBomSearchCart {
  return quote !== null
    && quote.mbId === mbId
    && quote.sourceKind === 'single_search'
    && quote.status === 'draft'
    && quote.activeSearchCartKey === mbId;
}

/** 단일검색 품목 담기/구매 조건 변경. 가격은 partId+구매 조건 키로 DB를 다시 읽어 확정한다. */
export async function addBomSearchCartItem(
  mbId: string,
  body: BomSearchCartAddBodyType,
): Promise<BomSearchCartMutationResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  const execute = () => prisma.$transaction(async (tx): Promise<BomSearchCartMutationResult> => {
    let quote = await lockActiveBomSearchCart(tx, mbId);
    quote ??= await tx.spBomQuote.create({
        data: {
          mbId,
          title: '단일검색 견적 바구니',
          sourceKind: 'single_search',
          activeSearchCartKey: mbId,
          buildStatus: 'ready',
          procurementMode: 'sample',
          shippingFee: runtimeConfig.defaultShippingFee,
          managementFee: runtimeConfig.defaultManagementFee,
          finalTotal: runtimeConfig.defaultShippingFee + runtimeConfig.defaultManagementFee,
          usdKrwRateUsed: runtimeConfig.usdKrwRate,
          exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot === null
            ? Prisma.DbNull
            : (runtimeConfig.exchangeRateSnapshot as Prisma.InputJsonValue),
        },
        include: { items: true, sheets: true },
      });
    if (!validSearchCart(quote, mbId)) return 'cart-not-found';
    const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
    const existing = activeRows.find((item) => item.partId === BigInt(body.partId));
    if (existing === undefined && activeRows.length >= MAX_ACTIVE_BOM_QUOTE_ITEMS) return 'item-limit';

    const part = await tx.spPart.findUnique({
      where: { id: BigInt(body.partId) },
      include: { offers: { include: { priceBreaks: true } } },
    });
    if (part === null) return 'part-not-found';

    const needed = neededQty(body.bomQty, quote.setQty, quote.spareQty);
    let pick: OfferPick | null = null;
    const selection = body.selection;
    if (selection.kind === 'manufacturer_catalog') {
      const inquiryExists = partOffersForDisplay(part.offers).some((offer) =>
        offer.supplier === SAMPLEPCB_SUPPLIER && isCatalogInquiryOffer(offer.rawJson));
      if (!inquiryExists) return 'catalog-inquiry-not-found';
    } else if (selection.kind === 'partner_stock') {
      // 협력사 보유는 가격을 만들지 않는다 — pick 을 비운 채 담고 `문의`로 세운다.
      if (!part.offers.some((offer) => offer.supplier === PARTNER_SUPPLIER)) {
        return 'catalog-offer-not-found';
      }
    } else {
      const selectedInput = toOfferInputs(part).find((offer) =>
        offer.supplier === selection.supplier
        && offer.supplierSku === selection.supplierSku);
      if (selectedInput === undefined) return 'catalog-offer-not-found';
      pick = applyQtyToOffer(selectedInput, needed, runtimeConfig.usdKrwRate);
      if (pick === null) return 'offer-not-priced';
    }
    const orderQty = pick?.orderQty ?? needed;
    if (orderQty > MAX_DATABASE_INT) return 'quantity-too-large';

    const now = new Date();
    const rowIdx = existing?.rowIdx
      ?? quote.items.reduce((max, item) => Math.max(max, item.rowIdx), -1) + 1;
    const nextItem: BomQuoteItemInputType = {
      rowIdx,
      included: true,
      mpn: part.mpn,
      manufacturerName: part.manufacturerName,
      description: part.description,
      bomQty: body.bomQty,
      orderQty,
      matchStatus: 'manual',
      matchEvidence: null,
      recommendedCandidateKey: null,
      selectedCandidateKey: null,
      selectionSource: selection.kind === 'partner_stock' ? 'partner' : 'catalog',
      partId: String(part.id),
      selectedOffer: pick === null ? null : snapshotFromPick(pick, true, null),
      sourceRow: {
        manualAdded: true,
        singleSearch: true,
        addedBy: mbId,
        addedAt: existing?.createdAt.toISOString() ?? now.toISOString(),
        updatedAt: now.toISOString(),
      },
      sourceSheetIndex: null,
      sourceSheetName: null,
    };
    const currentDtos = activeRows.map((row) => toItemDto(row));
    const nextItems = existing === undefined
      ? [...currentDtos, nextItem]
      : currentDtos.map((item) => item.id === String(existing.id)
          ? { ...item, ...nextItem }
          : item);
    const computed = computeQuote(
      nextItems,
      runtimeConfig.usdKrwRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quote.id, computed, runtimeConfig.usdKrwRate, {
      exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot,
    }, tx);
    return 'ok';
  }, { maxWait: 10_000, timeout: 60_000 });

  try {
    return await execute();
  } catch (error: unknown) {
    // 여러 탭의 첫 담기가 겹치면 활성 키 unique가 한 건만 승리한다. 패자는 그 행을 다시 잠근다.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return execute();
    }
    throw error;
  }
}

/** 카트 수량 변경 — 선택한 구매 조건의 서버 저장 스냅샷 안에서 MOQ·배수·구간을 다시 계산한다. */
export async function patchBomSearchCartItem(
  mbId: string,
  itemId: bigint,
  body: BomSearchCartItemPatchBodyType,
): Promise<BomSearchCartMutationResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  return prisma.$transaction(async (tx): Promise<BomSearchCartMutationResult> => {
    const quote = await lockActiveBomSearchCart(tx, mbId);
    if (!validSearchCart(quote, mbId)) return 'cart-not-found';
    const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
    const target = activeRows.find((item) => item.id === itemId);
    if (target === undefined) return 'item-not-found';
    const targetDto = toItemDto(target);
    const needed = neededQty(body.bomQty, quote.setQty, quote.spareQty);
    const pick = targetDto.selectedOffer === null
      ? null
      : applyQtyToOffer({
          supplier: targetDto.selectedOffer.supplier,
          supplierSku: targetDto.selectedOffer.supplierSku,
          packaging: targetDto.selectedOffer.packaging,
          currency: targetDto.selectedOffer.currency,
          stock: targetDto.selectedOffer.stock,
          moq: targetDto.selectedOffer.moq,
          orderMultiple: targetDto.selectedOffer.orderMultiple,
          fetchedAt: targetDto.selectedOffer.fetchedAt,
          priceBreaks: targetDto.selectedOffer.priceBreaks.map((priceBreak) => ({
            ...priceBreak,
            currency: targetDto.selectedOffer?.currency ?? '',
          })),
        }, needed, runtimeConfig.usdKrwRate);
    if (targetDto.selectedOffer !== null && pick === null) return 'offer-not-priced';
    const orderQty = pick?.orderQty ?? needed;
    if (orderQty > MAX_DATABASE_INT) return 'quantity-too-large';

    const nextItems = activeRows.map((row) => {
      const item = toItemDto(row);
      if (row.id !== itemId) return item;
      return {
        ...item,
        bomQty: body.bomQty,
        orderQty,
        selectedOffer: pick === null
          ? null
          : snapshotFromPick(pick, true, targetDto.selectedOffer?.offerKey ?? null),
      };
    });
    const computed = computeQuote(
      nextItems,
      runtimeConfig.usdKrwRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quote.id, computed, runtimeConfig.usdKrwRate, {
      exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot,
    }, tx);
    return 'ok';
  }, { maxWait: 10_000, timeout: 60_000 });
}

export async function removeBomSearchCartItem(
  mbId: string,
  itemId: bigint,
): Promise<BomSearchCartMutationResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  return prisma.$transaction(async (tx): Promise<BomSearchCartMutationResult> => {
    const quote = await lockActiveBomSearchCart(tx, mbId);
    if (!validSearchCart(quote, mbId)) return 'cart-not-found';
    const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
    if (!activeRows.some((item) => item.id === itemId)) return 'item-not-found';
    const remaining = activeRows
      .filter((item) => item.id !== itemId)
      .map((item) => toItemDto(item));
    if (remaining.length === 0) {
      // 마지막 품목을 지운 단일검색 바구니는 견적 이력에도 빈 draft를 남기지 않는다.
      // quote 삭제가 품목과 부속 스냅샷을 cascade 정리한다.
      await tx.spBomQuote.delete({ where: { id: quote.id } });
      return 'ok';
    }
    const computed = computeQuote(
      remaining,
      runtimeConfig.usdKrwRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quote.id, computed, runtimeConfig.usdKrwRate, {
      exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot,
    }, tx);
    const removed = await tx.spBomQuoteItem.deleteMany({ where: { id: itemId, quoteId: quote.id } });
    if (removed.count !== 1) return 'item-not-found';
    return 'ok';
  }, { maxWait: 10_000, timeout: 60_000 });
}

async function lockOwnedBomQuote(
  tx: Prisma.TransactionClient,
  quoteId: bigint,
  mbId: string,
) {
  const existing = await tx.spBomQuote.findFirst({
    where: { id: quoteId, mbId },
    select: { id: true },
  });
  if (existing === null) return null;
  await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
    SELECT id FROM sp_bom_quote WHERE id = ${existing.id} FOR UPDATE
  `);
  return tx.spBomQuote.findUnique({
    where: { id: existing.id },
    include: { items: true, sheets: true },
  });
}

function manualCatalogMutationBlock(
  quote: NonNullable<Awaited<ReturnType<typeof lockOwnedBomQuote>>>,
  mbId: string,
): BomQuoteManualItemMutationResult | null {
  if (quote.mbId !== mbId) return 'quote-not-found';
  if (quote.status !== 'draft') return 'quote-immutable';
  if (quote.buildStatus !== 'ready') return 'quote-not-ready';
  if (quote.enrichStatus === 'searching') return 'quote-searching';
  return null;
}

function manualSourceRow(
  existing: QuoteItemRow | undefined,
  mbId: string,
  now: Date,
): Record<string, unknown> {
  const raw = existing?.sourceRow;
  const existingAddedAt = raw !== null
    && typeof raw === 'object'
    && !Array.isArray(raw)
    && typeof raw.addedAt === 'string'
    ? raw.addedAt
    : null;
  return {
    manualAdded: true,
    addedBy: mbId,
    addedAt: existingAddedAt ?? existing?.createdAt.toISOString() ?? now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

/** 같은 partId의 원본 분석 행은 제외하고, 가장 오래된 수동 행 하나만 갱신 대상으로 고른다. */
export function planManualCatalogRows<
  T extends {
    id: bigint;
    rowIdx: number;
    partId: bigint | null;
    sourceSheetIndex: number | null;
    analysisComponentId: bigint | null;
  },
>(items: readonly T[], partId: bigint): { existing: T | undefined; duplicateIds: bigint[] } {
  const matches = items
    .filter((item) => isManualQuoteItemRow(item) && item.partId === partId)
    .sort((a, b) => a.rowIdx - b.rowIdx);
  return {
    existing: matches[0],
    duplicateIds: matches.slice(1).map((item) => item.id),
  };
}

/** 업로드 BOM의 수동 추가 행만 partId 기준으로 upsert한다. 원본 분석 행은 절대 덮지 않는다. */
export async function upsertBomQuoteManualItem(
  mbId: string,
  quoteId: bigint,
  body: BomSearchCartAddBodyType,
): Promise<BomQuoteManualItemMutationResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  return prisma.$transaction(async (tx): Promise<BomQuoteManualItemMutationResult> => {
    const quote = await lockOwnedBomQuote(tx, quoteId, mbId);
    if (quote === null) return 'quote-not-found';
    const blocked = manualCatalogMutationBlock(quote, mbId);
    if (blocked !== null) return blocked;

    const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
    const manualPlan = planManualCatalogRows(activeRows, BigInt(body.partId));
    const existing = manualPlan.existing;
    if (existing === undefined && activeRows.length >= MAX_ACTIVE_BOM_QUOTE_ITEMS) return 'item-limit';

    const part = await tx.spPart.findUnique({
      where: { id: BigInt(body.partId) },
      include: { offers: { include: { priceBreaks: true } } },
    });
    if (part === null) return 'part-not-found';

    const needed = neededQty(body.bomQty, quote.setQty, quote.spareQty);
    let pick: OfferPick | null = null;
    const selection = body.selection;
    if (selection.kind === 'manufacturer_catalog') {
      const inquiryExists = partOffersForDisplay(part.offers).some((offer) =>
        offer.supplier === SAMPLEPCB_SUPPLIER && isCatalogInquiryOffer(offer.rawJson));
      if (!inquiryExists) return 'catalog-inquiry-not-found';
    } else if (selection.kind === 'partner_stock') {
      // 협력사 보유는 가격을 만들지 않는다 — pick 을 비운 채 담고 `문의`로 세운다.
      if (!part.offers.some((offer) => offer.supplier === PARTNER_SUPPLIER)) {
        return 'catalog-offer-not-found';
      }
    } else {
      const selectedInput = toOfferInputs(part).find((offer) =>
        offer.supplier === selection.supplier
        && offer.supplierSku === selection.supplierSku);
      if (selectedInput === undefined) return 'catalog-offer-not-found';
      pick = applyQtyToOffer(selectedInput, needed, runtimeConfig.usdKrwRate);
      if (pick === null) return 'offer-not-priced';
    }
    const orderQty = pick?.orderQty ?? needed;
    if (orderQty > MAX_DATABASE_INT) return 'quantity-too-large';

    const now = new Date();
    const rowIdx = existing?.rowIdx
      ?? quote.items.reduce((max, item) => Math.max(max, item.rowIdx), -1) + 1;
    const nextItem: BomQuoteItemInputType = {
      rowIdx,
      included: true,
      mpn: part.mpn,
      manufacturerName: part.manufacturerName,
      description: part.description,
      bomQty: body.bomQty,
      orderQty,
      matchStatus: 'manual',
      matchEvidence: null,
      recommendedCandidateKey: null,
      selectedCandidateKey: null,
      selectionSource: selection.kind === 'partner_stock' ? 'partner' : 'catalog',
      partId: String(part.id),
      selectedOffer: pick === null ? null : snapshotFromPick(pick, true, null),
      sourceRow: manualSourceRow(existing, mbId, now),
      sourceSheetIndex: null,
      sourceSheetName: null,
    };
    const duplicateIds = manualPlan.duplicateIds;
    const currentDtos = activeRows
      .filter((row) => !duplicateIds.includes(row.id))
      .map((row) => toItemDto(row));
    const nextItems = existing === undefined
      ? [...currentDtos, nextItem]
      : currentDtos.map((item) => item.id === String(existing.id)
          ? { ...item, ...nextItem }
          : item);
    const computed = computeQuote(
      nextItems,
      runtimeConfig.usdKrwRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quote.id, computed, runtimeConfig.usdKrwRate, {
      exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot,
    }, tx);
    if (duplicateIds.length > 0) {
      await tx.spBomQuoteItem.deleteMany({
        where: { quoteId: quote.id, id: { in: duplicateIds } },
      });
    }
    return 'ok';
  }, { maxWait: 10_000, timeout: 60_000 });
}

/** 고객이 수동 추가한 행만 제거한다. 업로드 원본 행은 같은 API로 제거할 수 없다. */
export async function removeBomQuoteManualItem(
  mbId: string,
  quoteId: bigint,
  itemId: bigint,
): Promise<BomQuoteManualItemMutationResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  return prisma.$transaction(async (tx): Promise<BomQuoteManualItemMutationResult> => {
    const quote = await lockOwnedBomQuote(tx, quoteId, mbId);
    if (quote === null) return 'quote-not-found';
    const blocked = manualCatalogMutationBlock(quote, mbId);
    if (blocked !== null) return blocked;

    const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
    const target = activeRows.find((item) => item.id === itemId);
    if (target === undefined || !isManualQuoteItemRow(target)) return 'item-not-found';
    const remaining = activeRows
      .filter((item) => item.id !== itemId)
      .map((item) => toItemDto(item));
    const computed = computeQuote(
      remaining,
      runtimeConfig.usdKrwRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quote.id, computed, runtimeConfig.usdKrwRate, {
      exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot,
    }, tx);
    const removed = await tx.spBomQuoteItem.deleteMany({
      where: { id: itemId, quoteId: quote.id, sourceSheetIndex: null, analysisComponentId: null },
    });
    return removed.count === 1 ? 'ok' : 'item-not-found';
  }, { maxWait: 10_000, timeout: 60_000 });
}

function adminQuoteMutationResetData(force: boolean, status: string) {
  return {
    confirmedShippingFee: null,
    confirmedManagementFee: null,
    confirmedTotal: null,
    ...(force && status !== 'requested' && status !== 'reviewing'
      ? { status: 'reviewing', answeredAt: null, answerNote: null }
      : {}),
  };
}

/**
 * 관리자 카탈로그 수동 행 추가. 업로드 원본은 건드리지 않고 sourceSheetIndex=null 행을
 * 생성하며, 동적 전체 범위 RFQ만 새 행을 자동 승계해 재회신 상태로 되돌린다.
 */
export async function addAdminQuoteItem(
  quoteId: bigint,
  body: AdminBomQuoteItemAddBodyType,
  actorId: string,
): Promise<AdminQuoteItemAddResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  return prisma.$transaction(async (tx): Promise<AdminQuoteItemAddResult> => {
    const locked = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id FROM sp_bom_quote WHERE id = ${quoteId} FOR UPDATE
    `);
    if (locked.length === 0) return 'quote-not-found';
    await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id FROM sp_bom_rfq WHERE quoteId = ${quoteId} ORDER BY id FOR UPDATE
    `);

    const quote = await tx.spBomQuote.findUnique({
      where: { id: quoteId },
      include: { items: true, sheets: true },
    });
    if (quote === null) return 'quote-not-found';
    const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
    if (activeRows.length >= MAX_ACTIVE_BOM_QUOTE_ITEMS) return 'item-limit';

    const rfqs = await tx.spBomRfq.findMany({
      where: { quoteId },
      select: { id: true, requestedItemIds: true },
    });
    const poCount = await tx.spBomPo.count({ where: { quoteId } });
    const blocked = adminQuoteSelectionBlockReason({
      status: quote.status,
      buildStatus: quote.buildStatus,
      enrichStatus: quote.enrichStatus,
      ctId: quote.ctId,
      poCount,
      // 부분 RFQ도 새 행을 자동 포함하지 않는다는 영향 확인이 필요하므로 발송 이력 전체를 본다.
      rfqTargetsItem: rfqs.length > 0,
      quoteUpdatedAt: quote.updatedAt.toISOString(),
      expectedQuoteUpdatedAt: body.expectedQuoteUpdatedAt,
      force: body.force,
    });
    if (blocked !== null) return blocked;

    const needed = neededQty(body.bomQty, quote.setQty, quote.spareQty);
    const resolved = await resolveAdminCatalogSelection(
      tx,
      BigInt(body.partId),
      body.offer,
      needed,
      runtimeConfig.usdKrwRate,
    );
    if (resolved.result !== 'ok') return resolved.result;
    const { part, pick } = resolved;
    const orderQty = pick?.orderQty ?? needed;
    if (orderQty > MAX_DATABASE_INT) return 'quantity-too-large';

    const now = new Date();
    const rowIdx = quote.items.reduce((max, item) => Math.max(max, item.rowIdx), -1) + 1;
    const addedItem: BomQuoteItemInputType = {
      rowIdx,
      included: true,
      mpn: part.mpn,
      manufacturerName: part.manufacturerName,
      description: part.description,
      bomQty: body.bomQty,
      orderQty,
      matchStatus: 'manual',
      matchEvidence: null,
      recommendedCandidateKey: null,
      selectedCandidateKey: null,
      selectionSource: 'admin',
      partId: String(part.id),
      selectedOffer: pick === null ? null : snapshotFromPick(pick, body.offer !== null, null),
      sourceRow: {
        manualAdded: true,
        addedBy: actorId,
        addedAt: now.toISOString(),
      },
      sourceSheetIndex: null,
      sourceSheetName: null,
    };
    const computed = computeQuote(
      [...activeRows.map((row) => toItemDto(row)), addedItem],
      runtimeConfig.usdKrwRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quoteId, computed, runtimeConfig.usdKrwRate, {
      exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot,
    }, tx);

    const created = await tx.spBomQuoteItem.findUnique({
      where: { quoteId_rowIdx: { quoteId, rowIdx } },
      select: { id: true },
    });
    if (created === null) throw new Error(`BOM quote ${String(quoteId)} manual item create lost`);
    const computedAdded = computed.items.find((item) => item.rowIdx === rowIdx);
    const reasonCodes: BomQuoteDecisionReasonType[] = [
      body.force ? 'admin-force-choice' : 'admin-choice',
      'admin-add',
      'catalog-choice',
      ...(body.offer === null ? [] : ['offer-choice'] as const),
    ];
    await tx.spBomQuoteSelectionEvent.create({
      data: {
        quoteId,
        quoteItemId: created.id,
        source: 'admin',
        actorId,
        previousCandidateKey: null,
        selectedCandidateKey: null,
        previousMpn: null,
        selectedMpn: part.mpn,
        previousOfferKey: null,
        selectedOfferKey: pick === null
          ? null
          : catalogOfferAuditKey(String(part.id), pick.offer.supplier, pick.offer.supplierSku),
        previousLineTotalKrw: null,
        selectedLineTotalKrw: computedAdded?.lineTotalKrw ?? null,
        reasonCodes,
      },
    });

    // null=전체 RFQ는 현재 included 범위를 따르므로 새 행을 포함한다. 기존 회신 행은
    // 같은 부품에 대한 유효 정보로 보존하되 문서 합계·납기·메모를 해제해 재회신받는다.
    const dynamicRfqIds = rfqs
      .filter((rfq) => rfqUsesDynamicFullScope(rfq.requestedItemIds))
      .map((rfq) => rfq.id);
    if (body.force && dynamicRfqIds.length > 0) {
      await tx.spBomRfq.updateMany({
        where: { id: { in: dynamicRfqIds } },
        data: {
          status: 'requested',
          totalAmount: null,
          deliveryDate: null,
          memo: null,
          respondedAt: null,
          requestedAt: now,
        },
      });
    }
    await tx.spBomQuote.update({
      where: { id: quoteId },
      data: adminQuoteMutationResetData(body.force, quote.status),
    });
    return 'ok';
  }, { maxWait: 10_000, timeout: 60_000 });
}

/**
 * 관리자 수동 추가 행 제거. 원본 분석 행은 보호하고, 영향 RFQ의 대상 회신만 제거한 뒤
 * 남은 범위가 있으면 재요청·없으면 마감한다. 주문·PO 스냅샷은 소급 변경하지 않는다.
 */
export async function removeAdminQuoteItem(
  quoteId: bigint,
  itemId: bigint,
  body: AdminBomQuoteItemRemoveBodyType,
): Promise<AdminQuoteItemRemoveResult> {
  const runtimeConfig = await getBomQuoteRuntimeConfig();
  return prisma.$transaction(async (tx): Promise<AdminQuoteItemRemoveResult> => {
    const locked = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id FROM sp_bom_quote WHERE id = ${quoteId} FOR UPDATE
    `);
    if (locked.length === 0) return 'quote-not-found';
    const lockedItem = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id FROM sp_bom_quote_item
      WHERE id = ${itemId} AND quoteId = ${quoteId}
      FOR UPDATE
    `);
    if (lockedItem.length === 0) return 'item-not-found';
    await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      SELECT id FROM sp_bom_rfq WHERE quoteId = ${quoteId} ORDER BY id FOR UPDATE
    `);

    const quote = await tx.spBomQuote.findUnique({
      where: { id: quoteId },
      include: { items: true, sheets: true },
    });
    if (quote === null) return 'quote-not-found';
    const target = quote.items.find((item) => item.id === itemId);
    if (target === undefined) return 'item-not-found';
    if (!isManualQuoteItemRow(target)) return 'original-item';

    const rfqs = await tx.spBomRfq.findMany({
      where: { quoteId },
      select: { id: true, requestedItemIds: true },
    });
    const rfqItems = await tx.spBomRfqItem.findMany({
      where: { quoteItemId: itemId },
      select: { rfqId: true },
    });
    const quoteRfqIds = new Set(rfqs.map((rfq) => rfq.id));
    const affectedRfqIds = new Set(
      rfqItems.map((item) => item.rfqId).filter((rfqId) => quoteRfqIds.has(rfqId)),
    );
    const itemIdText = String(itemId);
    for (const rfq of rfqs) {
      if (rfqRequestsQuoteItem(rfq.requestedItemIds, itemIdText, target.included)) {
        affectedRfqIds.add(rfq.id);
      }
    }
    const poCount = await tx.spBomPo.count({ where: { quoteId } });
    const blocked = adminQuoteSelectionBlockReason({
      status: quote.status,
      buildStatus: quote.buildStatus,
      enrichStatus: quote.enrichStatus,
      ctId: quote.ctId,
      poCount,
      rfqTargetsItem: affectedRfqIds.size > 0,
      quoteUpdatedAt: quote.updatedAt.toISOString(),
      expectedQuoteUpdatedAt: body.expectedQuoteUpdatedAt,
      force: body.force,
    });
    if (blocked !== null) return blocked;

    const remainingRows = filterActiveQuoteItems(quote.items, quote.sheets)
      .filter((item) => item.id !== itemId);
    const computed = computeQuote(
      remainingRows.map((row) => toItemDto(row)),
      runtimeConfig.usdKrwRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quoteId, computed, runtimeConfig.usdKrwRate, {
      exchangeRateSnapshot: runtimeConfig.exchangeRateSnapshot,
    }, tx);

    if (affectedRfqIds.size > 0) {
      const affectedIds = [...affectedRfqIds];
      await tx.spBomRfqItem.deleteMany({
        where: { quoteItemId: itemId, rfqId: { in: affectedIds } },
      });
      const remainingIncludedIds = new Set(
        remainingRows.filter((item) => item.included).map((item) => String(item.id)),
      );
      const now = new Date();
      for (const rfq of rfqs) {
        if (!affectedRfqIds.has(rfq.id)) continue;
        const requestedIds = Array.isArray(rfq.requestedItemIds)
          ? rfq.requestedItemIds.filter(
              (value): value is string => typeof value === 'string' && value !== itemIdText,
            )
          : null;
        const remainingScopeCount = requestedIds === null
          ? remainingIncludedIds.size
          : requestedIds.filter((id) => remainingIncludedIds.has(id)).length;
        await tx.spBomRfq.update({
          where: { id: rfq.id },
          data: {
            status: remainingScopeCount === 0 ? 'closed' : 'requested',
            totalAmount: null,
            deliveryDate: null,
            memo: null,
            respondedAt: null,
            ...(remainingScopeCount === 0 ? {} : { requestedAt: now }),
            ...(requestedIds === null ? {} : { requestedItemIds: requestedIds }),
          },
        });
      }
    }

    const removed = await tx.spBomQuoteItem.deleteMany({ where: { id: itemId, quoteId } });
    if (removed.count !== 1) throw new Error(`BOM quote item ${itemIdText} removal lost`);
    await tx.spBomQuote.update({
      where: { id: quoteId },
      data: adminQuoteMutationResetData(body.force, quote.status),
    });
    return 'ok';
  }, { maxWait: 10_000, timeout: 60_000 });
}

/**
 * 스냅샷 구매 조건을 카탈로그 최신 데이터로 갱신 — 구매 조건 정체성(공급사+SKU)은 보존하고
 * 가격구간·재고·fetchedAt 만 최신화(pinned 포함 — 고정은 구매 조건 선택이지 옛 숫자가 아니다).
 * 원 구매 조건이 카탈로그에서 사라졌으면 비고정 라인만 재선정한다. orderQty 는 보존하되
 * 갱신된 MOQ·배수는 재적용(발주 정합).
 */
export async function refreshOfferSnapshots(items: BomQuoteItemInputType[], usdKrwRate: number | null): Promise<void> {
  for (const item of items) {
    // 엔진 후보의 구매 조건은 반드시 procurement reevaluation 경로를 사용한다.
    if (item.selectedCandidateKey !== null) continue;
    if (item.partId === null || item.selectedOffer === null) continue;
    const part = await prisma.spPart.findUnique({
      where: { id: BigInt(item.partId) },
      include: { offers: { include: { priceBreaks: true } } },
    });
    if (part === null) continue;
    const offers = toOfferInputs(part);
    const current = item.selectedOffer;
    const same = offers.find((o) => o.supplier === current.supplier && o.supplierSku === current.supplierSku);
    if (same !== undefined) {
      const pick = applyQtyToOffer(same, Math.max(1, item.orderQty), usdKrwRate);
      if (pick !== null) {
        item.selectedOffer = snapshotFromPick(pick, current.pinned, current.offerKey);
        item.orderQty = pick.orderQty;
        continue;
      }
    }
    if (!current.pinned) {
      const pick = pickDefaultOffer(offers, Math.max(1, item.orderQty), usdKrwRate);
      if (pick !== null) {
        item.selectedOffer = snapshotFromPick(pick, false);
        item.orderQty = pick.orderQty;
      }
    }
  }
}

/** 활성 행의 저장 후보 전부 — 행 순서(입력 순)·기술 순위 순으로 편다. */
async function loadExistingCandidateSnapshots(
  quoteId: bigint,
  activeRows: readonly { id: bigint; rowIdx: number }[],
): Promise<QuoteCandidateSnapshotInput[]> {
  if (activeRows.length === 0) return [];
  const rows = await prisma.spBomQuoteCandidate.findMany({
    where: { quoteId, quoteItemId: { in: activeRows.map((row) => row.id) } },
    orderBy: [{ quoteItemId: 'asc' }, { technicalRank: 'asc' }],
    select: { quoteItemId: true, payload: true },
  });
  const byItemId = new Map<bigint, StoredCandidateType[]>();
  for (const row of rows) {
    const candidate = StoredCandidate.safeParse(row.payload);
    if (!candidate.success) continue;
    const list = byItemId.get(row.quoteItemId) ?? [];
    list.push(candidate.data);
    byItemId.set(row.quoteItemId, list);
  }
  return activeRows.flatMap((row) =>
    (byItemId.get(row.id) ?? []).map((candidate) => ({ rowIdx: row.rowIdx, candidate })));
}

const engineRefreshInFlight = new Map<string, Promise<boolean>>();

/**
 * 검색 완료 결과를 componentId로 견적에 직접 반영한다. 카탈로그 동기화와 독립적으로
 * 먼저 저장하며, 아직 없는 partId는 후속 backfillQuotePartIds가 조건부 연결한다.
 * 매칭 판정과 구매 조건 선택의 진실원본은 이 엔진 봉투다.
 */
export async function refreshQuoteFromSupplierResult(
  quoteId: bigint,
  envelope: unknown,
  supplierSearchRunId?: bigint,
  log?: Pick<FastifyBaseLogger, 'warn'>,
  options: {
    targeted?: boolean;
    allowedStatuses?: readonly string[];
    preserveCurrentSelections?: boolean;
    selectedIdentityOfferRefresh?: boolean;
  } = {},
): Promise<boolean> {
  const key = `${String(quoteId)}:${supplierSearchRunId === undefined ? 'legacy' : String(supplierSearchRunId)}`;
  const inFlight = engineRefreshInFlight.get(key);
  if (inFlight !== undefined) return inFlight;
  const run = (async (): Promise<boolean> => {
    const quote = await prisma.spBomQuote.findUnique({
      where: { id: quoteId },
      include: { items: true, sheets: true },
    });
    const allowedStatuses = options.allowedStatuses ?? ['draft'];
    if (quote === null || !allowedStatuses.includes(quote.status)) return false;
    const config = await getBomQuoteRuntimeConfig();
    const activeRows = filterActiveQuoteItems(quote.items, quote.sheets);
    const currentItems = activeRows.map((row) => toItemDto(row));
    const evaluatedItems = activeRows.map((row) => toItemDto(row));
    const resolvedEnvelope = await applyLocalCatalogFallback(envelope, log);
    // 기존 후보 스냅샷은 선정 identity 시세 갱신(관리자 비교)에서만 쓴다. 일반 검색 결과 반영은
    // 후보를 새로 만들므로 읽지 않는다 — 견적의 후보 payload 전체(수십 MB)를 읽고 파싱하던
    // 것이 한 행 재검색에도 매번 돌았다.
    const existingCandidateSnapshots = options.selectedIdentityOfferRefresh === true
      ? await loadExistingCandidateSnapshots(quoteId, activeRows)
      : [];
    const preserveCurrentSelections = options.preserveCurrentSelections === true;
    const appliedRate = preserveCurrentSelections
      ? (quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed))
      : config.usdKrwRate;
    const applied = options.selectedIdentityOfferRefresh === true
      ? applyEngineSelectedIdentityOfferResult(
          currentItems,
          existingCandidateSnapshots,
          resolvedEnvelope,
          log,
          {
            setQty: quote.setQty,
            spareQty: quote.spareQty,
            usdKrwRate: appliedRate,
          },
        )
      : await applyEngineSupplierResult(
          evaluatedItems,
          resolvedEnvelope,
          quote.setQty,
          quote.spareQty,
          config.usdKrwRate,
          log,
          options.targeted !== true,
        );
    if (!applied.applied) return false;
    const result = computeQuote(
      preserveCurrentSelections ? currentItems : evaluatedItems,
      appliedRate,
      quote.shippingFee,
      quote.managementFee,
    );
    await persistQuoteComputed(quoteId, result, appliedRate, {
      ...(preserveCurrentSelections
        ? {}
        : { exchangeRateSnapshot: config.exchangeRateSnapshot }),
      enrichStatus: 'done',
      enrichedAt: new Date(),
      candidateSnapshots: applied.candidateSnapshots,
      candidateSnapshotScope: options.targeted === true ? 'partial' : 'full',
      candidateSnapshotRowIndexes: applied.processedRowIndexes,
      ...(supplierSearchRunId === undefined
        ? {}
        : {
            supplierSearchRunId,
            searchTraceSnapshots: applied.searchTraceSnapshots,
          }),
    });
    return true;
  })();
  engineRefreshInFlight.set(key, run);
  try {
    return await run;
  } finally {
    engineRefreshInFlight.delete(key);
  }
}

/**
 * 백그라운드 카탈로그 인제스트 뒤 자동 선정 행의 느슨한 partId 참조만 채운다.
 * 후보·구매 조건·가격·사용자 선택에는 손대지 않고, 조회한 스냅샷이 그대로인 행만 갱신한다.
 * 느슨한 참조지만 제조사 교차 연결은 하지 않는다 — 제조사가 확인된 행은 exact(mpn+제조사)만,
 * 제조사 미상 행만 mpn 단독으로 매칭한다(같은 MPN을 여러 제조사가 쓸 때 오연결 방지).
 */
export async function backfillQuotePartIds(quoteId: bigint): Promise<number> {
  const items = await prisma.spBomQuoteItem.findMany({
    where: { quoteId, partId: null, selectionSource: 'auto', selectedCandidateKey: { not: null } },
    select: { id: true, mpn: true, manufacturerName: true, selectedCandidateKey: true },
  });
  const mpnNorms = [...new Set(items.map((item) => normalizeMpn(item.mpn)).filter((value) => value !== ''))];
  if (mpnNorms.length === 0) return 0;
  const parts = await prisma.spPart.findMany({
    where: { mpnNorm: { in: mpnNorms } },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true, mpnNorm: true, manufacturerNorm: true },
  });
  const exact = new Map(parts.map((part) => [`${part.mpnNorm}\u0000${part.manufacturerNorm}`, part.id]));
  const byMpn = new Map<string, bigint>();
  for (const part of parts) if (!byMpn.has(part.mpnNorm)) byMpn.set(part.mpnNorm, part.id);

  let updated = 0;
  for (const item of items) {
    const mpnNorm = normalizeMpn(item.mpn);
    if (mpnNorm === '') continue;
    const manufacturerNorm = resolveManufacturer(item.manufacturerName).norm;
    // 제조사가 확인되면 exact(mpn+제조사)만 — 미상 행만 mpn 단독 fallback 을 허용한다.
    const partId =
      exact.get(`${mpnNorm}\u0000${manufacturerNorm}`) ??
      (manufacturerNorm === 'unknown' ? byMpn.get(mpnNorm) : undefined);
    if (partId === undefined) continue;
    const result = await prisma.spBomQuoteItem.updateMany({
      where: {
        id: item.id,
        quoteId,
        partId: null,
        selectionSource: 'auto',
        selectedCandidateKey: item.selectedCandidateKey,
        mpn: item.mpn,
        manufacturerName: item.manufacturerName,
      },
      data: { partId },
    });
    updated += result.count;
  }
  return updated;
}

/**
 * 잡의 검색 결과가 (백업 훅 등으로) 인제스트된 뒤, 그 잡에 연결된 draft 견적을 재매칭.
 * sp-node 재시작으로 인제스트 폴러(onDone)가 유실됐을 때의 내성 — "카탈로그엔 있는데
 * 견적은 미매칭" 고착 방지. 미매칭 라인이 없으면 건드리지 않는다.
 */
export async function refreshQuotesForJob(
  jobId: string,
  log?: Pick<FastifyBaseLogger, 'warn'>,
): Promise<void> {
  const response = await engineFetch(`/jobs/${encodeURIComponent(jobId)}/supplier-search/result`);
  if (!response.ok) return;
  const envelope: unknown = await response.json();
  const quotes = await prisma.spBomQuote.findMany({
    where: { engineJobId: jobId, status: 'draft' },
    select: {
      id: true,
      enrichStatus: true,
      activeSupplierSearchRunId: true,
      sheets: { select: { sheetIndex: true, selected: true } },
      items: { select: { included: true, matchStatus: true, sourceSheetIndex: true } },
    },
  });
  for (const quote of quotes) {
    const activeItems = filterActiveQuoteItems(quote.items, quote.sheets);
    const hasUnmatched = activeItems.some((i) => i.included && i.matchStatus === 'none');
    // searching 은 미매칭이 없어도 최신 엔진 판정·가격을 반영해 done 으로 종결시킨다.
    if (quote.enrichStatus !== 'searching' && !hasUnmatched) continue;
    await refreshQuoteFromSupplierResult(
      quote.id,
      envelope,
      quote.activeSupplierSearchRunId ?? undefined,
      log,
    );
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type QuoteComputedItem<T extends BomQuoteItemInputType = BomQuoteItemInputType> = T & {
  lineTotalKrw: number | null;
};

/** 스냅샷 기준 라인 재계산 — 입력의 안정 ID를 보존하면서 금액만 서버에서 다시 계산한다. */
export function recalcItems<T extends BomQuoteItemInputType>(
  items: T[],
  usdKrwRate: number | null,
): QuoteComputedItem<T>[] {
  return items.map((item) => {
    const offer = item.selectedOffer;
    // partImageUrl·partDatasheetUrl 은 응답 시 toDetailDto 가 카탈로그에서 채운다(여긴 계산 전용)
    if (offer === null) return { ...item, lineTotalKrw: null, partImageUrl: null, partDatasheetUrl: null };
    const orderQty = Math.max(1, item.orderQty);
    const step = pickBreak(offer.priceBreaks, orderQty);
    const unitPrice = step === null ? offer.unitPrice : step.price;
    const breakQty = step === null ? offer.breakQty : step.qty;
    const unitPriceKrw = toKrw(unitPrice, offer.currency, usdKrwRate);
    return {
      ...item,
      orderQty,
      selectedOffer: { ...offer, breakQty, unitPrice, unitPriceKrw },
      lineTotalKrw: unitPriceKrw === null ? null : round2(unitPriceKrw * orderQty),
    };
  });
}

// ── 영속화 ──────────────────────────────────────────────────────────────────

/** 기존 영속 ID를 유지하며 계산 결과를 갱신한다. 최초 build의 신규 행만 INSERT한다. */
export async function replaceQuoteItems(
  quoteId: bigint,
  items: QuoteComputedItem<BomQuoteItemType>[],
): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      await persistQuoteItemsInTransaction(tx, quoteId, items);
    },
    // 라인을 한 건씩 순차 갱신한다 — 대형 BOM 은 Prisma 기본 5초를 넘는다(persistQuoteComputed 와 같은 여유).
    { maxWait: 10_000, timeout: 60_000 },
  );
}

/** 분석 component 조회 조건을 Prisma 실제 필드명으로 고정하는 회귀 방어선. */
export function analysisComponentLookupWhere(
  analysisRunId: bigint,
  engineComponentIds: readonly string[],
): Prisma.SpBomAnalysisComponentWhereInput {
  return {
    analysisRunId,
    engineComponentId: { in: [...engineComponentIds] },
  };
}

async function persistQuoteItemsInTransaction<T extends BomQuoteItemInputType>(
  tx: Prisma.TransactionClient,
  quoteId: bigint,
  items: QuoteComputedItem<T>[],
  changedItemIds?: ReadonlySet<string>,
): Promise<void> {
  if (items.length === 0) return;

  const quote = await tx.spBomQuote.findUnique({
    where: { id: quoteId },
    select: {
      activeAnalysisRunId: true,
      items: { select: { id: true } },
    },
  });
  if (quote === null) throw new Error(`BOM quote ${String(quoteId)} not found`);

  const existingIds = new Set(quote.items.map((item) => String(item.id)));
  const suppliedIds = items.flatMap((item) => {
    const id = 'id' in item && typeof item.id === 'string' ? item.id : null;
    return id === null ? [] : [id];
  });
  if (new Set(suppliedIds).size !== suppliedIds.length) {
    throw new Error(`Duplicate BOM quote item id for quote ${String(quoteId)}`);
  }
  for (const id of suppliedIds) {
    if (!existingIds.has(id)) throw new Error(`BOM quote item ${id} does not belong to quote ${String(quoteId)}`);
  }

  const componentIds = items.flatMap((item) => {
    const source = item.sourceRow;
    const componentId = source !== null && typeof source.componentId === 'string' ? source.componentId : null;
    return componentId === null ? [] : [componentId];
  });
  const analysisComponents = quote.activeAnalysisRunId === null || componentIds.length === 0
    ? []
    : await tx.spBomAnalysisComponent.findMany({
        where: analysisComponentLookupWhere(quote.activeAnalysisRunId, [...new Set(componentIds)]),
        select: { id: true, engineComponentId: true },
      });
  const analysisComponentByEngineId = new Map(
    analysisComponents.map((component) => [component.engineComponentId, component.id] as const),
  );

  const dataFor = (item: QuoteComputedItem<T>) => {
    const source = item.sourceRow;
    const componentId = source !== null && typeof source.componentId === 'string' ? source.componentId : null;
    // 단일검색 비교용 componentId는 공급사 결과 조인 키일 뿐 업로드 원본 연결이 아니다.
    // analysisComponentId를 채우면 수동 행 제거·표시 계약이 원본 분석 행으로 바뀌므로 null을 유지한다.
    const manualSupplierComparison = source !== null
      && source.manualSupplierComparison === true;
    return {
      quoteId,
      analysisComponentId: componentId === null || manualSupplierComparison
        ? null
        : (analysisComponentByEngineId.get(componentId) ?? null),
      rowIdx: item.rowIdx,
      included: item.included,
      mpn: item.mpn,
      manufacturerName: item.manufacturerName,
      description: item.description,
      bomQty: item.bomQty,
      orderQty: item.orderQty,
      matchStatus: item.matchStatus,
      matchEvidence: item.matchEvidence === null ? Prisma.DbNull : (item.matchEvidence as Prisma.InputJsonValue),
      recommendedCandidateKey: item.recommendedCandidateKey,
      selectedCandidateKey: item.selectedCandidateKey,
      selectionSource: item.selectionSource,
      partId: item.partId === null ? null : BigInt(item.partId),
      selectedOffer: item.selectedOffer === null ? Prisma.DbNull : (item.selectedOffer as Prisma.InputJsonValue),
      lineTotalKrw: item.lineTotalKrw,
      sourceRow: item.sourceRow === null ? Prisma.DbNull : (item.sourceRow as Prisma.InputJsonValue),
      sourceSheetIndex: item.sourceSheetIndex,
      sourceSheetName: item.sourceSheetName,
    };
  };

  const creates: Prisma.SpBomQuoteItemCreateManyInput[] = [];
  for (const item of items) {
    const id = 'id' in item && typeof item.id === 'string' ? item.id : null;
    const data = dataFor(item);
    if (id === null) {
      creates.push(data);
      continue;
    }
    // 호출부가 "이 행들만 값이 달라졌다"고 보증한 경우 나머지는 건드리지 않는다(QuotePersistenceExtra.changedItemIds).
    if (changedItemIds !== undefined && !changedItemIds.has(id)) continue;
    const { quoteId: _quoteId, ...updateData } = data;
    void _quoteId;
    const updated = await tx.spBomQuoteItem.updateMany({
      where: { id: BigInt(id), quoteId },
      data: updateData,
    });
    if (updated.count !== 1) throw new Error(`BOM quote item ${id} update lost`);
  }
  if (creates.length > 0) await tx.spBomQuoteItem.createMany({ data: creates });
}

export interface QuoteComputed<T extends BomQuoteItemInputType = BomQuoteItemInputType> {
  items: QuoteComputedItem<T>[];
  itemsTotal: number;
  finalTotal: number;
  uncostedCount: number;
}

export interface QuotePersistenceExtra {
  title?: string;
  procurementMode?: BomQuoteProcurementModeType;
  setQty?: number;
  spareQty?: number;
  customerMemo?: string | null;
  enrichStatus?: string;
  enrichedAt?: Date | null;
  buildStatus?: string;
  selectedSheetIndexes?: number[];
  candidateSnapshots?: QuoteCandidateSnapshotInput[];
  /**
   * candidateSnapshots 저장 범위. 'full'(기본) = quoteId 전체 후보 교체(공급사 검색 완료
   * 반영처럼 모든 행이 실제로 갱신되는 경로). 'partial' = candidateSnapshots에 등장하는
   * quoteItemId만 교체 — PATCH 자동저장이 실제로 재평가에 성공한 행만 스냅샷을 반환할 때,
   * 무관한 나머지 행의 후보를 지웠다 다시 넣는 전량 재삽입을 피한다.
   */
  candidateSnapshotScope?: 'full' | 'partial';
  /** 후보가 0건인 부분 검색 행도 기존 스냅샷을 정확히 제거하기 위한 대상 목록. */
  candidateSnapshotRowIndexes?: number[];
  supplierSearchRunId?: bigint;
  searchTraceSnapshots?: QuoteSearchTraceSnapshotInput[];
  exchangeRateSnapshot?: BomQuoteExchangeRateSnapshotType | null;
  selectionEvent?: QuoteSelectionEventInput;
  /** 여러 행을 한 번에 선정할 때의 감사 이벤트 — 행마다 한 건(관리자 일괄 선정). */
  selectionEvents?: QuoteSelectionEventInput[];
  /**
   * 값이 실제로 달라진 행의 id. 주면 그 행들만 UPDATE 한다 — 행 하나를 고칠 때마다 견적의 모든
   * 행(JSON 열 포함)을 다시 쓰던 비용을 없앤다. 나머지 행이 저장본과 같다는 것은 호출부가 보증해야
   * 하므로, 견적 행을 잠그고 같은 트랜잭션에서 읽은 값과 비교한 경우에만 쓴다(changedQuoteItemIds).
   * 안 주면 지금까지처럼 모든 행을 쓴다.
   */
  changedItemIds?: ReadonlySet<string>;
}

/** 선정 한 건의 감사 이벤트(sp_bom_quote_selection_event). */
export interface QuoteSelectionEventInput {
  itemId: string;
  source: 'customer' | 'catalog' | 'admin';
  actorId: string | null;
  previousCandidateKey: string | null;
  selectedCandidateKey: string | null;
  previousMpn: string | null;
  selectedMpn: string | null;
  previousOfferKey: string | null;
  selectedOfferKey: string | null;
  previousLineTotalKrw: number | null;
  selectedLineTotalKrw: number | null;
  reasonCodes: BomQuoteDecisionReasonType[];
}

// 후보 payload에는 정규화 스펙·비교 근거·가격구간이 포함된다. 대형 BOM을 한 INSERT로
// 보내면 MariaDB max_allowed_packet을 넘겨 연결이 끊길 수 있어 작은 배치로 나눈다.
const CANDIDATE_INSERT_BATCH_SIZE = 20;

/** 후보 스냅샷 하나 → 저장할 행. */
const candidateRowData = (quoteId: bigint, quoteItemId: bigint, candidate: StoredCandidateType): Prisma.SpBomQuoteCandidateCreateManyInput => ({
  quoteId,
  quoteItemId,
  candidateKey: candidate.candidateKey,
  technicalRank: candidate.technicalRank,
  status: candidate.status,
  selectionMode: candidate.selectionMode,
  safety: candidate.safety,
  autoEligible: candidate.autoEligible,
  mpn: candidate.mpn,
  manufacturerName: candidate.manufacturerName,
  payload: candidate as Prisma.InputJsonValue,
});

/** 계산 라인과 견적 합계·보강 상태를 한 트랜잭션으로 영속화한다. */
export async function persistQuoteComputed<T extends BomQuoteItemInputType>(
  quoteId: bigint,
  computed: QuoteComputed<T>,
  usdKrwRate: number | null,
  extra?: QuotePersistenceExtra,
  transaction?: Prisma.TransactionClient,
): Promise<void> {
  const persist = async (tx: Prisma.TransactionClient): Promise<void> => {
    await persistQuoteItemsInTransaction(tx, quoteId, computed.items, extra?.changedItemIds);
    if (extra?.candidateSnapshots !== undefined) {
      const scope = extra.candidateSnapshotScope ?? 'full';
      const snapshotRowIndexes = [...new Set(
        extra.candidateSnapshotRowIndexes
        ?? extra.candidateSnapshots.map((snapshot) => snapshot.rowIdx),
      )];
      const quoteItemIdByRowIdx = snapshotRowIndexes.length === 0
        ? new Map<number, bigint>()
        : new Map((await tx.spBomQuoteItem.findMany({
            where: { quoteId, rowIdx: { in: snapshotRowIndexes } },
            select: { id: true, rowIdx: true },
          })).map((item) => [item.rowIdx, item.id] as const));
      if (scope === 'full') {
        await tx.spBomQuoteCandidate.deleteMany({ where: { quoteId } });
      } else {
        const targetItemIds = snapshotRowIndexes.map((rowIdx) => quoteItemIdByRowIdx.get(rowIdx) ?? (() => {
          throw new Error(`BOM quote candidate row ${String(rowIdx)} has no persisted item`);
        })());
        if (targetItemIds.length > 0) {
          await tx.spBomQuoteCandidate.deleteMany({ where: { quoteId, quoteItemId: { in: targetItemIds } } });
        }
      }
      if (extra.candidateSnapshots.length > 0) {
        const candidateRows = extra.candidateSnapshots.map(({ rowIdx, candidate }) => candidateRowData(
          quoteId,
          quoteItemIdByRowIdx.get(rowIdx) ?? (() => {
            throw new Error(`BOM quote candidate row ${String(rowIdx)} has no persisted item`);
          })(),
          candidate,
        ));
        for (let offset = 0; offset < candidateRows.length; offset += CANDIDATE_INSERT_BATCH_SIZE) {
          await tx.spBomQuoteCandidate.createMany({
            data: candidateRows.slice(offset, offset + CANDIDATE_INSERT_BATCH_SIZE),
          });
        }
      }
    }
    if (
      extra?.supplierSearchRunId !== undefined
      && extra.searchTraceSnapshots !== undefined
    ) {
      const supplierSearchRunId = extra.supplierSearchRunId;
      const run = await tx.spBomSupplierSearchRun.findFirst({
        where: { id: supplierSearchRunId, quoteId },
        select: { id: true },
      });
      if (run === null) {
        throw new Error(`BOM supplier search run ${String(supplierSearchRunId)} does not belong to quote ${String(quoteId)}`);
      }
      const componentIds = extra.searchTraceSnapshots.map((snapshot) => snapshot.componentId);
      if (new Set(componentIds).size !== componentIds.length) {
        throw new Error(`Duplicate BOM supplier search trace component for run ${String(supplierSearchRunId)}`);
      }
      await tx.spBomSupplierSearchTrace.deleteMany({
        where: { supplierSearchRunId },
      });
      const traceRows = extra.searchTraceSnapshots.map(({ rowIdx, componentId, trace }) => ({
        supplierSearchRunId,
        engineComponentId: componentId,
        rowIdx,
        traceVersion: trace.version,
        primaryQuery: trace.primary_query.slice(0, 500),
        fallbackQuery: trace.fallback_query?.slice(0, 500) ?? null,
        fallbackUsed: trace.fallback_used,
        attemptCount: trace.attempts.length,
        payload: trace,
      }));
      for (let offset = 0; offset < traceRows.length; offset += CANDIDATE_INSERT_BATCH_SIZE) {
        await tx.spBomSupplierSearchTrace.createMany({
          data: traceRows.slice(offset, offset + CANDIDATE_INSERT_BATCH_SIZE),
        });
      }
    }
    if (extra?.selectedSheetIndexes !== undefined) {
      await tx.spBomQuoteSheet.updateMany({ where: { quoteId }, data: { selected: false } });
      await tx.spBomQuoteSheet.updateMany({
        where: { quoteId, sheetIndex: { in: extra.selectedSheetIndexes } },
        data: { selected: true },
      });
    }
    await tx.spBomQuote.update({
      where: { id: quoteId },
      data: {
        itemsTotal: computed.itemsTotal,
        finalTotal: computed.finalTotal,
        uncostedCount: computed.uncostedCount,
        usdKrwRateUsed: usdKrwRate,
        ...(extra?.exchangeRateSnapshot !== undefined
          ? {
              exchangeRateSnapshot: extra.exchangeRateSnapshot === null
                ? Prisma.DbNull
                : (extra.exchangeRateSnapshot as Prisma.InputJsonValue),
            }
          : {}),
        ...(extra?.title !== undefined ? { title: extra.title } : {}),
        ...(extra?.procurementMode !== undefined
          ? { procurementMode: extra.procurementMode }
          : {}),
        ...(extra?.setQty !== undefined ? { setQty: extra.setQty } : {}),
        ...(extra?.spareQty !== undefined ? { spareQty: extra.spareQty } : {}),
        ...(extra?.customerMemo !== undefined ? { customerMemo: extra.customerMemo } : {}),
        ...(extra?.enrichStatus !== undefined ? { enrichStatus: extra.enrichStatus } : {}),
        ...(extra?.enrichedAt !== undefined ? { enrichedAt: extra.enrichedAt } : {}),
        ...(extra?.buildStatus !== undefined ? { buildStatus: extra.buildStatus } : {}),
      },
    });
    const selectionEventData = (event: QuoteSelectionEventInput) => ({
      quoteId,
      quoteItemId: BigInt(event.itemId),
      source: event.source,
      actorId: event.actorId,
      previousCandidateKey: event.previousCandidateKey,
      selectedCandidateKey: event.selectedCandidateKey,
      previousMpn: event.previousMpn,
      selectedMpn: event.selectedMpn,
      previousOfferKey: event.previousOfferKey,
      selectedOfferKey: event.selectedOfferKey,
      previousLineTotalKrw: event.previousLineTotalKrw,
      selectedLineTotalKrw: event.selectedLineTotalKrw,
      reasonCodes: event.reasonCodes,
    });
    if (extra?.selectionEvent !== undefined) {
      await tx.spBomQuoteSelectionEvent.create({ data: selectionEventData(extra.selectionEvent) });
    }
    if (extra?.selectionEvents !== undefined && extra.selectionEvents.length > 0) {
      await tx.spBomQuoteSelectionEvent.createMany({
        data: extra.selectionEvents.map(selectionEventData),
      });
    }
  };
  if (transaction !== undefined) {
    await persist(transaction);
    return;
  }
  await prisma.$transaction(
    persist,
    // 후보·검색 trace JSON을 배치 저장하는 경로는 운영 DB 부하에서 Prisma 기본 5초를
    // 넘을 수 있다. 카탈로그 인제스트 트랜잭션과 같은 대기 여유를 두되, 대형 BOM의
    // 순차 라인 갱신까지 원자적으로 끝낼 수 있도록 실행 제한은 60초로 둔다.
    { maxWait: 10_000, timeout: 60_000 },
  );
}

/** 라인 재계산 + 합계(운송료·관리비 포함, VAT 별도) — 저장 전 단일 경로. */
export function computeQuote<T extends BomQuoteItemInputType>(
  items: T[],
  usdKrwRate: number | null,
  shippingFee: number,
  managementFee: number,
): QuoteComputed<T> {
  const computed = recalcItems(items, usdKrwRate);
  const totals = computeTotals(
    computed.map((i) => ({ included: i.included, lineTotalKrw: i.lineTotalKrw })),
    shippingFee,
    managementFee,
  );
  return { items: computed, ...totals };
}

// ── DTO 매핑 ────────────────────────────────────────────────────────────────

function legacyCompatibleOffer(value: Prisma.JsonValue | null): Prisma.JsonValue | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return { offerKey: null, ...value };
}

function legacyCompatibleEvidence(value: Prisma.JsonValue | null): Prisma.JsonValue | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return {
    identityFallback: false,
    groupedCandidateCount: 0,
    alternativeCandidateCount: 0,
    recommendedCandidateKey: null,
    selectedCandidateKey: null,
    selectedTechnicalRank: null,
    recommendationType: 'none',
    decisionReasonCodes: [],
    verifiedRequirementCount: 0,
    requiredRequirementCount: 0,
    priceEvidence: null,
    ...value,
  };
}

/**
 * 협력사 신원 가림(docs/PARTNER_PARTS.md) — 견적 행 DTO 는 고객·관리자가 공유하므로
 * **기본을 안전한 쪽으로** 둔다: 곳 수·재고 합계·기준일은 남기고 조직 식별자는 지운다.
 * 관리자가 "어느 협력사인지"를 알아야 할 때는 관리자 전용 화면(협력사 보유 부품 검색)에서
 * 품번으로 찾는다 — 고객 화면에 공급망을 노출하지 않는 원칙(PCB 여정 43호)과 같은 결.
 */
function maskPartnerIdentity(evidence: BomQuoteMatchEvidenceType): BomQuoteMatchEvidenceType {
  const partnerStock = evidence.partnerStock;
  if (partnerStock === null || partnerStock === undefined) return evidence;
  return { ...evidence, partnerStock: { ...partnerStock, partnerIds: [] } };
}

export function toItemDto(
  row: QuoteItemRow,
  partImageUrl: string | null = null,
  partDatasheetUrl: string | null = null,
  catalogInquiry = false,
  identityPreview: BomQuoteIdentityPreviewType | null = null,
): BomQuoteItemType {
  const offer = BomQuoteSelectedOffer.safeParse(legacyCompatibleOffer(row.selectedOffer));
  const evidence = BomQuoteMatchEvidence.safeParse(legacyCompatibleEvidence(row.matchEvidence));
  const selectedOffer = offer.success
    ? { ...offer.data, packaging: normalizeSupplierPackaging(offer.data.supplier, offer.data.packaging) }
    : null;
  const sourceRow =
    typeof row.sourceRow === 'object' && row.sourceRow !== null && !Array.isArray(row.sourceRow)
      ? row.sourceRow
      : null;
  const quantityState: BomQuoteItemType['quantityState'] =
    sourceRow?.procurementDisposition === 'excluded'
      ? 'excluded'
      : sourceRow?.quantityConfirmed === true
        ? 'confirmed'
        : sourceRow?.quantityResolution === 'missing'
          ? 'missing'
          : 'verified';
  return {
    id: String(row.id),
    rowIdx: row.rowIdx,
    included: row.included,
    mpn: row.mpn,
    manufacturerName: row.manufacturerName,
    description: row.description,
    bomQty: row.bomQty,
    orderQty: row.orderQty,
    matchStatus: row.matchStatus as BomQuoteItemType['matchStatus'],
    matchEvidence: evidence.success ? maskPartnerIdentity(evidence.data) : null,
    recommendedCandidateKey: row.recommendedCandidateKey,
    selectedCandidateKey: row.selectedCandidateKey,
    selectionSource: row.selectionSource as BomQuoteSelectionSourceType,
    partId: row.partId === null ? null : String(row.partId),
    selectedOffer,
    sourceSheetIndex: row.sourceSheetIndex,
    sourceSheetName: row.sourceSheetName,
    sourceRow,
    lineTotalKrw: row.lineTotalKrw === null ? null : Number(row.lineTotalKrw),
    partImageUrl,
    partDatasheetUrl,
    catalogInquiry,
    quantityState,
    identityPreview,
    manualEntry: isManualQuoteItemRow(row),
  };
}

interface QuotePartMeta {
  imageUrl: string | null;
  datasheetUrl: string | null;
  catalogInquiry: boolean;
}

/**
 * 라인 partId → 카탈로그 이미지·데이터시트·문의 상태 일괄 조회 — 항상 현재 카탈로그를 따른다.
 *
 * 문의 상태(catalogInquiry)는 구매 조건이 없는 행(selectedOffer === null)에서만 쓰인다. 판정에
 * 필요한 offer.rawJson 은 공급사 원문이라 부품 하나에 수~수십 KB 다 — 견적의 모든 부품에서
 * 읽으면 상세 조회(검색 중 3초 폴링)마다 수 MB 를 끌어온다. 그래서 그 행들의 부품에서만 읽고,
 * 문의 상태를 안 쓰는 호출부(인쇄)는 catalogInquiry: false 로 아예 건너뛴다.
 */
async function loadPartMetaMap(
  items: QuoteItemRow[],
  options: { catalogInquiry?: boolean } = {},
): Promise<Map<bigint, QuotePartMeta>> {
  const partIds = [...new Set(items.flatMap((i) => (i.partId === null ? [] : [i.partId])))];
  if (partIds.length === 0) return new Map();
  const inquiryPartIds = options.catalogInquiry === false
    ? []
    : [...new Set(items.flatMap((i) => (i.partId !== null && i.selectedOffer === null ? [i.partId] : [])))];
  const [parts, inquiryParts] = await Promise.all([
    prisma.spPart.findMany({
      where: { id: { in: partIds } },
      select: { id: true, imageUrl: true, datasheetUrl: true },
    }),
    inquiryPartIds.length === 0
      ? Promise.resolve([])
      : prisma.spPart.findMany({
          where: { id: { in: inquiryPartIds } },
          select: { id: true, offers: { select: { rawJson: true } } },
        }),
  ]);
  const inquiryIds = new Set(
    inquiryParts
      .filter((part) => part.offers.some((offer) => isCatalogInquiryOffer(offer.rawJson)))
      .map((part) => part.id),
  );
  return new Map(parts.map((part) => [
    part.id,
    {
      imageUrl: part.imageUrl,
      datasheetUrl: part.datasheetUrl,
      catalogInquiry: inquiryIds.has(part.id),
    },
  ] as const));
}

interface QuoteIdentityPreviewInput {
  mpn: string;
  selectionSource: string;
  selectedCandidateKey: string | null;
  evidence: BomQuoteMatchEvidenceType | null;
}

export interface QuoteIdentityCandidate {
  candidateKey: string;
  status: string;
  selectionMode: StoredCandidateType['selectionMode'];
  selectionEligibility: StoredCandidateType['selectionEligibility'];
  identityConfidence: number;
  conflicts: readonly string[];
  mpn: string;
  manufacturerName: string | null;
  description: string | null;
  imageUrl: string | null;
  datasheetUrl: string | null;
}

/**
 * 엔진이 정확 일치·자동선정 가능으로 판정한 기술 사전선정 후보만 표시용 정보로 승격한다.
 * Node가 새 임계값을 만들지 않고 엔진의 status/eligibility/key를 교차 확인하며, 실제 선정은 바꾸지 않는다.
 */
export function resolveQuoteIdentityPreview(
  item: QuoteIdentityPreviewInput,
  candidates: QuoteIdentityCandidate[],
): BomQuoteIdentityPreviewType | null {
  if (item.selectionSource !== 'none' || item.selectedCandidateKey !== null) return null;
  // 행 selectionMode는 재고·가격을 적용하지 못하면 review일 수 있으므로 정체성 판정과 섞지 않는다.
  if (item.evidence?.candidateStatus !== 'verified_exact' || item.evidence.identityConfidence !== 1) return null;

  const eligible = candidates.filter((candidate) =>
    candidate.status === 'verified_exact'
    && candidate.selectionMode === 'exact'
    && candidate.selectionEligibility === 'automatic'
    && candidate.identityConfidence === 1
    && candidate.conflicts.length === 0
    && normalizeMpn(candidate.mpn) === normalizeMpn(item.mpn),
  );
  const preferredKey = item.evidence.technicalPreselectionCandidateKey;
  const candidate = preferredKey !== null && preferredKey !== undefined
    ? eligible.find((entry) => entry.candidateKey === preferredKey) ?? null
    : eligible.length === 1 ? eligible[0] ?? null : null;
  if (candidate === null) return null;
  if (
    candidate.manufacturerName === null
    && candidate.description === null
    && candidate.imageUrl === null
    && candidate.datasheetUrl === null
  ) return null;

  return {
    source: 'verified_exact_candidate',
    candidateKey: candidate.candidateKey,
    mpn: candidate.mpn,
    manufacturerName: candidate.manufacturerName,
    description: candidate.description,
    imageUrl: candidate.imageUrl,
    datasheetUrl: candidate.datasheetUrl,
    procurementUnavailabilityReason: item.evidence.procurementUnavailabilityReason ?? null,
  };
}

interface CandidateDisplayMeta {
  selectedDatasheetByRowIdx: Map<number, string>;
  selectedImageByRowIdx: Map<number, string>;
  identityPreviewByRowIdx: Map<number, BomQuoteIdentityPreviewType>;
}

/** 선정 후보 데이터시트와 미선정 정확 일치 후보의 표시 정보를 한 번의 후보 조회로 투영한다. */
async function loadCandidateDisplayMeta(quoteId: bigint, items: QuoteItemRow[]): Promise<CandidateDisplayMeta> {
  const evidenceByItem = new Map<bigint, BomQuoteMatchEvidenceType>();
  for (const item of items) {
    if (item.selectionSource !== 'none' || item.selectedCandidateKey !== null) continue;
    const parsed = BomQuoteMatchEvidence.safeParse(legacyCompatibleEvidence(item.matchEvidence));
    if (
      !parsed.success
      || parsed.data.candidateStatus !== 'verified_exact'
      || parsed.data.identityConfidence !== 1
    ) continue;
    evidenceByItem.set(item.id, parsed.data);
  }
  const selectedItemIds = items
    .filter((item) => item.partId === null && item.selectedCandidateKey !== null)
    .map((item) => item.id);
  const itemIds = [...new Set([...selectedItemIds, ...evidenceByItem.keys()])];
  if (itemIds.length === 0) {
    return {
      selectedDatasheetByRowIdx: new Map(),
      selectedImageByRowIdx: new Map(),
      identityPreviewByRowIdx: new Map(),
    };
  }

  const rows = await prisma.spBomQuoteCandidate.findMany({
    where: { quoteId, quoteItemId: { in: itemIds } },
    orderBy: [{ quoteItemId: 'asc' }, { technicalRank: 'asc' }],
    select: { quoteItemId: true, payload: true },
  });
  const candidatesByItem = new Map<bigint, StoredCandidateType[]>();
  for (const row of rows) {
    const parsed = StoredCandidate.safeParse(row.payload);
    if (!parsed.success) continue;
    const candidates = candidatesByItem.get(row.quoteItemId) ?? [];
    candidates.push(parsed.data);
    candidatesByItem.set(row.quoteItemId, candidates);
  }

  const selectedDatasheetByRowIdx = new Map<number, string>();
  const selectedImageByRowIdx = new Map<number, string>();
  const identityPreviewByRowIdx = new Map<number, BomQuoteIdentityPreviewType>();
  for (const item of items) {
    const candidates = candidatesByItem.get(item.id) ?? [];
    if (item.selectedCandidateKey !== null) {
      const selected = candidates.find((candidate) => candidate.candidateKey === item.selectedCandidateKey);
      if (selected?.imageUrl !== null && selected?.imageUrl !== undefined) {
        selectedImageByRowIdx.set(item.rowIdx, selected.imageUrl);
      }
      if (selected?.datasheetUrl !== null && selected?.datasheetUrl !== undefined) {
        selectedDatasheetByRowIdx.set(item.rowIdx, selected.datasheetUrl);
      }
    }
    const evidence = evidenceByItem.get(item.id) ?? null;
    const preview = resolveQuoteIdentityPreview({
      mpn: item.mpn,
      selectionSource: item.selectionSource,
      selectedCandidateKey: item.selectedCandidateKey,
      evidence,
    }, candidates);
    if (preview !== null) identityPreviewByRowIdx.set(item.rowIdx, preview);
  }
  return { selectedDatasheetByRowIdx, selectedImageByRowIdx, identityPreviewByRowIdx };
}

/** 문서 이미지는 실제 선정 정보를 우선하고, 미선정이면 엔진이 검증한 정확 일치만 허용한다. */
export function resolveBomQuoteItemImageUrl(
  catalogImageUrl: string | null | undefined,
  selectedCandidateImageUrl: string | null | undefined,
  identityPreviewImageUrl: string | null | undefined,
): string | null {
  for (const imageUrl of [catalogImageUrl, selectedCandidateImageUrl, identityPreviewImageUrl]) {
    const normalized = imageUrl?.trim();
    if (normalized !== undefined && normalized !== '') return normalized;
  }
  return null;
}

type SummaryItemRow = Pick<QuoteItemRow, 'included' | 'matchStatus'>;
export interface BomQuoteSummaryCounts {
  itemCount: number;
  includedCount: number;
  matchedCount: number;
}

function summaryCounts(items: SummaryItemRow[]): BomQuoteSummaryCounts {
  return {
    itemCount: items.length,
    includedCount: items.filter((i) => i.included).length,
    matchedCount: items.filter((i) => i.matchStatus !== 'none').length,
  };
}

export function toSummaryDto(
  quote: QuoteRow,
  counts: BomQuoteSummaryCounts,
  orderState: BomQuoteSummaryType['orderState'] = 'none',
  orderProgress: BomQuoteSummaryType['orderProgress'] = null,
): BomQuoteSummaryType {
  return {
    id: String(quote.id),
    title: quote.title,
    sourceKind: quote.sourceKind as BomQuoteSourceKindType,
    status: quote.status as BomQuoteStatusType,
    fileName: quote.fileName,
    ...counts,
    finalTotal: quote.finalTotal,
    createdAt: quote.createdAt.toISOString(),
    updatedAt: quote.updatedAt.toISOString(),
    requestedAt: quote.requestedAt?.toISOString() ?? null,
    answeredAt: quote.answeredAt?.toISOString() ?? null,
    // 취소가 아닌 견적에는 싣지 않는다 — 삭제 예정일은 "취소된 견적"에만 뜻이 있는 고지값이다.
    canceledAt: quote.status === 'canceled' ? (quote.canceledAt?.toISOString() ?? null) : null,
    purgeAfter: quote.status === 'canceled' ? (quote.purgeAfter?.toISOString() ?? null) : null,
    confirmedTotal: customerCanViewQuoteAnswer(quote.status) ? quote.confirmedTotal : null,
    orderState,
    orderProgress,
  };
}

function toSheetDto(row: QuoteSheetRow, hasItems: boolean): BomQuoteSheetType {
  return {
    sheetIndex: row.sheetIndex,
    sheetName: row.sheetName,
    status: row.status as BomQuoteSheetType['status'],
    componentCount: row.componentCount,
    selected: row.selected,
    hasItems,
    failureReason: row.failureReason,
    warnings: Array.isArray(row.warnings) ? row.warnings.filter((value): value is string => typeof value === 'string') : [],
  };
}

type PartDataStatus = BomQuoteDetailType['partDataStatus'];
type PartDataFailureReason = BomQuoteDetailType['partDataFailureReason'];

function catalogPreparationStatus(value: Prisma.JsonValue | null): PartDataStatus | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const status = (value as Record<string, Prisma.JsonValue>).catalogStatus;
  return status === 'preparing' || status === 'ready' || status === 'failed' ? status : null;
}

function catalogPreparationFailureReason(value: Prisma.JsonValue | null): PartDataFailureReason {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, Prisma.JsonValue>;
  if (record.catalogStatus !== 'failed') return null;
  return typeof record.catalogError === 'string' && record.catalogError.includes('supplier_result_gone')
    ? 'result-gone'
    : 'preparation-failed';
}

export function catalogIngestRunReady(
  run: { status: string; stats: Prisma.JsonValue | null } | null,
): boolean {
  if (run?.status !== 'completed') return false;
  if (run.stats === null || typeof run.stats !== 'object' || Array.isArray(run.stats)) return true;
  const queued = (run.stats as Record<string, Prisma.JsonValue>).queued;
  return typeof queued !== 'number' || queued === 0;
}

export function resolvePartDataStatus({
  storedStatus,
  runReady,
  candidatesSearchable,
}: {
  storedStatus: PartDataStatus | null;
  runReady: boolean;
  candidatesSearchable: boolean | null;
}): PartDataStatus {
  if (storedStatus === 'ready') return 'ready';
  if (runReady) return 'ready';
  if (candidatesSearchable === true) return 'ready';
  if (storedStatus === 'failed') return 'failed';
  return 'preparing';
}

function jsonObject(value: Prisma.JsonValue | null): Prisma.JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function stampCandidatePartsReady(
  quoteId: bigint,
  supplierSearchRunId: bigint,
  resultSummary: Prisma.JsonValue | null,
): Promise<void> {
  await backfillQuotePartIds(quoteId);
  const prior = jsonObject(resultSummary);
  await prisma.spBomSupplierSearchRun.updateMany({
    where: { id: supplierSearchRunId, quoteId },
    data: {
      resultSummary: {
        ...prior,
        catalogStatus: 'ready',
        catalogReadyAt: new Date().toISOString(),
        catalogScope: 'candidates',
        catalogRetryAt: null,
        catalogError: null,
      },
    },
  });
}

export async function loadSupplierSearchSummary(
  supplierSearchRunId: bigint | null,
  enrichStatus: string,
): Promise<{
  supplierSearchLimitedCount: number;
  supplierSearchLimitSummary: BomQuoteDetailType['supplierSearchLimitSummary'];
  partDataStatus: PartDataStatus;
  partDataFailureReason: PartDataFailureReason;
}> {
  if (enrichStatus === 'searching') {
    return {
      supplierSearchLimitedCount: 0,
      supplierSearchLimitSummary: null,
      partDataStatus: 'preparing',
      partDataFailureReason: null,
    };
  }
  if (enrichStatus === 'failed') {
    return {
      supplierSearchLimitedCount: 0,
      supplierSearchLimitSummary: null,
      partDataStatus: 'failed',
      partDataFailureReason: 'preparation-failed',
    };
  }
  // 공급사 보강이 필요 없었던 견적과 활성 실행 기록이 없는 구형 견적은 즉시 조회 가능하다.
  if (enrichStatus === 'idle' || supplierSearchRunId === null) {
    return {
      supplierSearchLimitedCount: 0,
      supplierSearchLimitSummary: null,
      partDataStatus: 'ready',
      partDataFailureReason: null,
    };
  }
  const run = await prisma.spBomSupplierSearchRun.findUnique({
    where: { id: supplierSearchRunId },
    select: {
      quoteId: true,
      resultSummary: true,
      options: true,
      catalogIngestRun: { select: { status: true, stats: true } },
    },
  });
  if (run === null) {
    return {
      supplierSearchLimitedCount: 0,
      supplierSearchLimitSummary: null,
      partDataStatus: 'failed',
      partDataFailureReason: 'result-gone',
    };
  }
  const storedStatus = catalogPreparationStatus(run.resultSummary);
  const runReady = catalogIngestRunReady(run.catalogIngestRun);
  let candidatesSearchable: boolean | null = null;
  if (storedStatus !== 'ready' && !runReady) {
    candidatesSearchable = await quoteCandidatePartsSearchable(run.quoteId);
    if (candidatesSearchable === true) {
      await stampCandidatePartsReady(run.quoteId, supplierSearchRunId, run.resultSummary);
    }
  }
  const partDataStatus = resolvePartDataStatus({ storedStatus, runReady, candidatesSearchable });
  const partDataFailureReason = partDataStatus === 'failed'
    ? catalogPreparationFailureReason(run.resultSummary)
    : null;
  const supplierSearchLimitSummary = supplierRunLimitSummary(run.resultSummary, run.options);
  const currentCount = supplierRunLimitedComponentCount(run.resultSummary);
  if (currentCount !== null) {
    return {
      supplierSearchLimitedCount: currentCount,
      supplierSearchLimitSummary,
      partDataStatus,
      partDataFailureReason,
    };
  }
  const searchTraces = await prisma.spBomSupplierSearchTrace.findMany({
    where: { supplierSearchRunId },
    select: { payload: true },
  });
  const supplierSearchLimitedCount = supplierRunLimitedComponentCount(
    run.resultSummary,
    searchTraces.map((trace) => trace.payload),
  ) ?? 0;
  return {
    supplierSearchLimitedCount,
    supplierSearchLimitSummary,
    partDataStatus,
    partDataFailureReason,
  };
}

export async function toDetailDto(
  quote: QuoteRow,
  items: QuoteItemRow[],
  sheets: QuoteSheetRow[] = [],
  /** 관리자 응답만 true — 협력사 외화 회신의 원본(결제통화 단가·환율)을 남긴다. 고객에게는 지운다. */
  keepPartnerCost = false,
): Promise<BomQuoteDetailType> {
  const activeItems = filterActiveQuoteItems(items, sheets);
  const customerAnswerVisible = customerCanViewQuoteAnswer(quote.status);
  const itemSheetIndexes = new Set(items.flatMap((item) => item.sourceSheetIndex === null ? [] : [item.sourceSheetIndex]));
  const selectedRfqItemIds = activeItems.flatMap((item) =>
    item.included && item.selectedRfqItemId !== null ? [item.selectedRfqItemId] : [],
  );
  const [partMetaMap, candidateDisplayMeta, supplierSearchSummary, orderState, selectedRfqItems, orderProgress, cancelRetentionDays] = await Promise.all([
    loadPartMetaMap(activeItems),
    loadCandidateDisplayMeta(quote.id, activeItems),
    loadSupplierSearchSummary(quote.activeSupplierSearchRunId, quote.enrichStatus),
    deriveQuoteOrderState(quote.ctId),
    customerAnswerVisible && selectedRfqItemIds.length > 0
      ? prisma.spBomRfqItem.findMany({
          where: { id: { in: selectedRfqItemIds } },
          select: { rfq: { select: { deliveryDate: true } } },
        })
      : Promise.resolve([]),
    // 주문 뒤 진행(조달·물류 파생) — "주문내역에서 확인하세요" 대신 실제 단계(08-25 §6.35).
    deriveBomQuoteOrderProgress(quote.ctId, quote.mbId),
    // 취소 확인창의 고지용 — 취소할 수 있는 상태에서만 읽는다(작성 중의 3초 폴링에는 얹지 않는다).
    isCustomerCancelableBomQuoteStatus(quote.status)
      ? getCanceledQuoteRetentionDays()
      : Promise.resolve(null),
  ]);
  const itemDtos = [...activeItems]
    .sort((a, b) => a.rowIdx - b.rowIdx)
    .map((row) => {
      const meta = row.partId === null ? null : (partMetaMap.get(row.partId) ?? null);
      const identityPreview = candidateDisplayMeta.identityPreviewByRowIdx.get(row.rowIdx) ?? null;
      const dto = toItemDto(
        row,
        resolveBomQuoteItemImageUrl(
          meta?.imageUrl,
          candidateDisplayMeta.selectedImageByRowIdx.get(row.rowIdx),
          identityPreview?.imageUrl,
        ),
        meta?.datasheetUrl
          ?? candidateDisplayMeta.selectedDatasheetByRowIdx.get(row.rowIdx)
          ?? identityPreview?.datasheetUrl
          ?? null,
        row.selectedOffer === null && (meta?.catalogInquiry ?? false),
        identityPreview,
      );
      // 협력사의 결제통화 단가와 적용 환율은 공급망 정보다 — 고객 화면에 내보내지 않는다.
      if (!keepPartnerCost && dto.selectedOffer?.sourcePrice != null) {
        dto.selectedOffer = { ...dto.selectedOffer, sourcePrice: null };
      }
      return dto;
    });
  const rowLimitCounts = itemDtos.reduce(
    (counts, item) => {
      const reasons = item.matchEvidence?.searchTraceSummary?.limitReasons ?? [];
      if (reasons.length === 0) return counts;
      counts.affected += 1;
      if (reasons.includes('job_call_limit')) counts.jobCallLimit += 1;
      if (reasons.includes('supplier_quota')) counts.supplierQuota += 1;
      return counts;
    },
    { affected: 0, jobCallLimit: 0, supplierQuota: 0 },
  );
  // 행 단위 재검색이 활성 실행을 교체해도, 다시 검색하지 않은 다른 행의 최신 제한 근거는
  // matchEvidence에 남는다. 실행 요약이 0건이면 이 행 스냅샷으로 상단 경고를 유지한다.
  const supplierSearchLimitSummary = supplierSearchSummary.supplierSearchLimitSummary
    ?? (rowLimitCounts.affected === 0
      ? null
      : {
          affectedComponentCount: rowLimitCounts.affected,
          jobCallLimitComponentCount: rowLimitCounts.jobCallLimit,
          supplierQuotaComponentCount: rowLimitCounts.supplierQuota,
          actualApiCalls: null,
          maxCalls: null,
        });
  const supplierSearchLimitedCount = Math.max(
    supplierSearchSummary.supplierSearchLimitedCount,
    rowLimitCounts.affected,
  );
  return {
    ...toSummaryDto(quote, summaryCounts(activeItems)),
    cancelRetentionDays,
    engineJobId: quote.engineJobId,
    buildStatus: quote.buildStatus as BomQuoteDetailType['buildStatus'],
    procurementMode: quote.procurementMode as BomQuoteProcurementModeType,
    sheets: [...sheets]
      .sort((a, b) => a.sheetIndex - b.sheetIndex)
      .map((sheet) => toSheetDto(sheet, itemSheetIndexes.has(sheet.sheetIndex))),
    enrichStatus: quote.enrichStatus as BomQuoteDetailType['enrichStatus'],
    enrichedAt: quote.enrichedAt?.toISOString() ?? null,
    supplierSearchLimitedCount,
    supplierSearchLimitSummary,
    partDataStatus: supplierSearchSummary.partDataStatus,
    partDataFailureReason: supplierSearchSummary.partDataFailureReason,
    setQty: quote.setQty,
    spareQty: quote.spareQty,
    itemsTotal: quote.itemsTotal,
    shippingFee: quote.shippingFee,
    managementFee: quote.managementFee,
    finalTotal: quote.finalTotal,
    usdKrwRateUsed: quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed),
    exchangeRateSnapshot: (() => {
      const parsed = BomQuoteExchangeRateSnapshot.safeParse(quote.exchangeRateSnapshot);
      return parsed.success ? parsed.data : null;
    })(),
    uncostedCount: quote.uncostedCount,
    customerMemo: quote.customerMemo,
    confirmedShippingFee: customerAnswerVisible ? quote.confirmedShippingFee : null,
    confirmedManagementFee: customerAnswerVisible ? quote.confirmedManagementFee : null,
    confirmedTotal: customerAnswerVisible ? quote.confirmedTotal : null,
    confirmedDeliveryDate: customerAnswerVisible
      ? latestBomQuoteDeliveryDate(selectedRfqItems.map((item) => item.rfq.deliveryDate))
      : null,
    answerNote: customerAnswerVisible ? quote.answerNote : null,
    orderState,
    orderProgress,
    items: itemDtos,
  };
}

// 영카트 주문 전환 파생 상태(D16) — ctId 없으면 g5 접근 없이 'none'(draft 대다수 경로 무비용).
export async function deriveQuoteOrderState(
  ctId: number | null,
): Promise<BomQuoteDetailType['orderState']> {
  if (ctId === null) return 'none';
  return (await getBomCartStates([ctId])).get(ctId) ?? 'none';
}

export function toAdminSummaryDto(
  quote: QuoteRow,
  items: SummaryItemRow[],
  orderState: AdminBomQuoteSummaryType['orderState'] = 'none',
  poCount = 0,
  poReceivedCount = 0,
  shipmentAdminPending = false,
  rfq: { total: number; replied: number } = { total: 0, replied: 0 },
  orderProgress: { isPaid: boolean; odStatus: string } | null = null,
  hasShipment = false,
): AdminBomQuoteSummaryType {
  return {
    ...toSummaryDto(quote, summaryCounts(items), orderState),
    // 관리자 목록에는 검토 중 저장한 확정가 초안도 그대로 보여 준다.
    confirmedTotal: quote.confirmedTotal,
    mbId: quote.mbId,
    // SMT 의뢰의 파트 표지(§13.8)는 목록 라우트가 한 번에 조회해 덮는다.
    smt: null,
    orderIsPaid: orderProgress?.isPaid ?? null,
    orderStatus: orderProgress?.odStatus ?? null,
    poCount,
    poReceivedCount,
    hasShipment,
    shipmentAdminPending,
    rfqTotal: rfq.total,
    rfqReplied: rfq.replied,
  };
}

// 견적서 인쇄 DTO(§6.8) — 품목=included·활성 시트 행(고객 화면과 동일 규율), 단가=선정
// 구매 조건 KRW 스냅샷, 합계=저장 스냅샷 그대로(화면·문서 일치). seller 는 라우트가 주입.
export async function toBomQuotePrintDto(
  quote: QuoteRow,
  items: QuoteItemRow[],
  sheets: QuoteSheetRow[],
  member: G5Member | undefined,
  seller: BomQuotePrintType['seller'],
): Promise<BomQuotePrintType> {
  const activeRows = filterActiveQuoteItems(items, sheets).filter((row) => row.included);
  const [partMetaMap, candidateDisplayMeta, memberProfile] = await Promise.all([
    loadPartMetaMap(activeRows, { catalogInquiry: false }), // 인쇄는 이미지만 쓴다
    loadCandidateDisplayMeta(quote.id, activeRows),
    prisma.spMemberProfile.findUnique({ where: { mbId: quote.mbId }, select: { companyName: true } }),
  ]);
  return {
    quoteId: String(quote.id),
    title: quote.title,
    requestedAt: quote.requestedAt?.toISOString() ?? null,
    createdAt: quote.createdAt.toISOString(),
    answeredAt: quote.answeredAt?.toISOString() ?? null,
    customerName: trimmedOrNull(member?.name) ?? quote.mbId,
    customerCompany: trimmedOrNull(memberProfile?.companyName) ?? '',
    customerPhone: trimmedOrNull(member?.hp) ?? trimmedOrNull(member?.tel) ?? '',
    customerEmail: trimmedOrNull(member?.email) ?? '',
    seller,
    uncostedCount: quote.uncostedCount,
    items: activeRows.map((row) => {
      const dto = toItemDto(row);
      const partMeta = row.partId === null ? null : (partMetaMap.get(row.partId) ?? null);
      const identityPreview = candidateDisplayMeta.identityPreviewByRowIdx.get(row.rowIdx) ?? null;
      return {
        mpn: dto.mpn,
        manufacturerName: dto.manufacturerName,
        description: dto.description,
        imageUrl: resolveBomQuoteItemImageUrl(
          partMeta?.imageUrl,
          candidateDisplayMeta.selectedImageByRowIdx.get(row.rowIdx),
          identityPreview?.imageUrl,
        ),
        qty: dto.orderQty,
        unitPriceKrw: dto.selectedOffer?.unitPriceKrw ?? null,
        lineTotalKrw: dto.lineTotalKrw,
      };
    }),
    itemsTotal: quote.itemsTotal,
    estimatedShippingFee: quote.shippingFee,
    estimatedManagementFee: quote.managementFee,
    estimatedTotal: quote.finalTotal,
    confirmedShippingFee: quote.confirmedShippingFee,
    confirmedManagementFee: quote.confirmedManagementFee,
    confirmedTotal: quote.confirmedTotal,
    answerNote: quote.answerNote,
  };
}

export async function toAdminDetailDto(
  quote: QuoteRow,
  items: QuoteItemRow[],
  sheets: QuoteSheetRow[],
  fileUrl: string | null,
): Promise<AdminBomQuoteDetailType> {
  // 주문 헤더 파생(⑧ 결제 판정) — 담김 상태(주문 헤더 없음)면 getOrderInfoByCtId 가 null.
  const [info, smtParent, detail, members, memberProfile] = await Promise.all([
    quote.ctId === null ? Promise.resolve(null) : getOrderInfoByCtId(quote.ctId),
    // SMT 의뢰의 이행 파트(복제본)는 자기 주문이 없다 — 상위 의뢰와 그 결제 상태를 따로 싣는다(docs/SMARTSMT_INTEGRATION.md §13.6).
    quote.ctId === null ? loadSmtParent('bom', quote.id) : Promise.resolve(null),
    toDetailDto(quote, items, sheets, true),
    getMembersByIds([quote.mbId]),
    prisma.spMemberProfile.findUnique({
      where: { mbId: quote.mbId },
      select: { companyName: true },
    }),
  ]);
  const applicantMember = members.get(quote.mbId);
  const applicantCompanyName = trimmedOrNull(memberProfile?.companyName);
  const customerEmail = trimmedOrNull(applicantMember?.email);
  let orderer: CaseOrdererInput | null = null;
  if (info !== null) {
    const [ordererContact, orderBizInfo] = await Promise.all([
      getOrdererContactByOdId(info.odId),
      prisma.spOrderBizInfo.findUnique({
        where: { odId: info.odId },
        select: { companyName: true },
      }),
    ]);
    if (ordererContact !== null) {
      const orderBizCompanyName = trimmedOrNull(orderBizInfo?.companyName);
      const ordererProfile =
        orderBizCompanyName === null &&
        ordererContact.mbId !== '' &&
        ordererContact.mbId !== quote.mbId
          ? await prisma.spMemberProfile.findUnique({
              where: { mbId: ordererContact.mbId },
              select: { companyName: true },
            })
          : null;
      orderer = {
        ...ordererContact,
        companyName:
          orderBizCompanyName ??
          trimmedOrNull(ordererProfile?.companyName) ??
          applicantCompanyName,
      };
    }
  }
  const customer = toAdminCaseCustomer({
    applicant: {
      mbId: quote.mbId,
      companyName: applicantCompanyName,
      member: applicantMember,
    },
    orderer,
  });
  const activeRows = filterActiveQuoteItems(items, sheets);
  const detailItems = await markUncheckedCustomerPicks(quote, detail.items);
  const reviewStates = await loadBomQuoteItemReviewStates(activeRows, detailItems);
  return {
    ...detail,
    serviceOwned: isServiceMbId(quote.mbId),
    smtParent,
    // 관리자는 검토 중 저장한 고객 회신 초안과 확정가를 계속 편집할 수 있어야 한다.
    confirmedShippingFee: quote.confirmedShippingFee,
    confirmedManagementFee: quote.confirmedManagementFee,
    confirmedTotal: quote.confirmedTotal,
    answerNote: quote.answerNote,
    items: detailItems.map((item) => ({
      ...item,
      adminReview: reviewStates.get(item.id) ?? {
        required: false,
        completed: true,
        stale: false,
        reviewedBy: null,
        reviewedAt: null,
        reason: null,
      },
    })),
    mbId: quote.mbId,
    customer,
    customerEmail,
    adminMemo: quote.adminMemo,
    fileUrl,
    orderInfo:
      info === null
        ? null
        : {
            odId: info.odId,
            odStatus: info.odStatus,
            ctStatus: info.rowCtStatus,
            isPaid: isPaidOrderLineStatus(info.rowCtStatus),
            receiptPrice: info.receiptPrice,
            settleCase: info.settleCase,
            orderedAt: info.orderedAt,
            lineAmount: info.rowLineAmount,
          },
  };
}
