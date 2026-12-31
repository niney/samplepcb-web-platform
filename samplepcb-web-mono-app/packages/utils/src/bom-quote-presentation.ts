import type {
  AdminSmtPickedPartType,
  BomQuoteCandidateOfferType,
  BomQuoteItemType,
  BomQuoteLowerPriceAlternativeType,
} from '@sp/api-contract';
import { isSevereOrderSurplus } from './bom-pricing';

export type BomQuoteItemMatchGroup = 'matched' | 'review' | 'unmatched' | 'nostock' | 'excluded';

/**
 * 관리자 Case 품목 표의 업무 우선순위. 엔진의 기술 판정을 바꾸지 않고, 이미 저장된
 * 판정·구매 근거를 관리자가 처리하기 쉬운 한 가지 대표 상태로 투영한다.
 */
export type BomQuoteAdminAttentionKind =
  | 'blocking'
  | 'procurement'
  | 'technical'
  | 'inquiry'
  | 'ready'
  | 'excluded';

export type BomQuoteAdminAttentionReason =
  | 'quantity_missing'
  | 'unmatched'
  | 'uncosted'
  | 'out_of_stock'
  | 'insufficient_stock'
  | 'stock_unverified'
  | 'selected_stock_short'
  | 'replacement_pending'
  | 'replacement_withheld'
  | 'bulk_vendor_choice'
  | 'quoted_part_missing'
  | 'customer_pick_other_maker'
  | 'customer_pick_unverified'
  | 'confirmation_required'
  | 'engine_review'
  | 'lifecycle_attention'
  | 'requirement_conflict'
  | 'requirement_missing'
  | 'technical_fallback'
  | 'supplier_search_limited'
  | 'catalog_inquiry'
  | 'lower_price_available';

/**
 * 관리자가 품목 확인을 기록하고 부품을 바꿀 수 있는 견적인가 — 서버 가드와 화면이 같은 식을 쓴다.
 * 고객 견적은 견적요청 · 검토 중일 때만. 사내 서비스(/api/svc — SmartSMT)가 만든 견적은 고객이 "견적요청"을 누르는 단계가 없어
 * 늘 작성 중(draft)에 머문다 — 그 견적은 작성 중에도 관리자가 확인 · 변경한다(docs/SMARTSMT_INTEGRATION.md §12.18).
 * 행을 늘리거나 줄이는 일(부품 추가 · 수동 행 제거)과 RFQ 는 여기에 들지 않는다.
 */
export function isBomQuoteAdminEditable(quote: { status: string; serviceOwned?: boolean }): boolean {
  if (quote.status === 'requested' || quote.status === 'reviewing') return true;
  return quote.status === 'draft' && quote.serviceOwned === true;
}

/**
 * 관리자가 품목 확인을 **기록**할 수 있는 견적인가 — 부품을 바꿀 수 있는 견적이면 된다. SMT 의뢰의 부품 진행 건(smtCase)은 회신한 뒤에도 확인은 한다:
 * 확인이 남은 줄은 발주를 막는데(docs/SMARTSMT_INTEGRATION.md §35.2) 회신한 뒤에 확인할 줄이 생기기도 한다. 부품 · 금액 · 회신은 그대로다.
 */
export function isBomQuoteReviewable(quote: { status: string; serviceOwned?: boolean; smtCase?: boolean }): boolean {
  return isBomQuoteAdminEditable(quote) || (quote.smtCase === true && (quote.status === 'answered' || quote.status === 'closed'));
}

/** 안내에 적는 줄 이름 — 'U3 TLV75733PDBVR'(BOM 의 첫 자리와 품번). 자리가 없으면 품번만. */
export function bomQuoteItemRefName(item: Pick<BomQuoteItemType, 'mpn' | 'sourceRow'>): string {
  const refs = item.sourceRow?.referenceDesignators;
  const ref: unknown = Array.isArray(refs) ? refs[0] : null;
  return [typeof ref === 'string' ? ref : '', item.mpn === '' ? '품번 미기재' : item.mpn].filter((text) => text !== '').join(' ');
}

export interface BomQuoteAdminAttention {
  kind: BomQuoteAdminAttentionKind;
  reasons: BomQuoteAdminAttentionReason[];
  /** 제외·정상 외에 관리자가 명시적으로 확인해야 하는 품목인지 여부. */
  reviewRequired: boolean;
}

export interface BomQuotePresentationStats {
  total: number;
  matched: number;
  matchedPct: number;
  nostock: number;
  nostockPct: number;
  review: number;
  unmatched: number;
  excluded: number;
  unresolved: number;
  included: number;
  uncosted: number;
  pendingReview: number;
  itemsTotal: number;
}

/**
 * 후보 카드가 서버의 구매 조건 판정을 다시 만들지 않고, 공급사별 차단 근거를
 * 사용자에게 설명할 수 있도록 저장된 offer 판정 사유를 표시용 건수로 집계한다.
 * 한 구매 조건에 가격·재고·과다수량 문제가 함께 있으면 각 항목에 모두 집계한다.
 */
export interface BomQuoteCandidateOfferIssueCounts {
  priceUnavailable: number;
  outOfStock: number;
  insufficientStock: number;
  stockUnverified: number;
  excessiveOrder: number;
  other: number;
}

/** 서버가 구매 가능으로 판정했고 현재 필요수량에 적용 결과까지 있는 조건만 센다. */
export function hasBomQuotePurchasableOffer(
  offers: readonly BomQuoteCandidateOfferType[],
): boolean {
  return offers.some((offer) => offer.purchasable && offer.applied !== null);
}

export function summarizeBomQuoteCandidateOfferIssues(
  offers: readonly BomQuoteCandidateOfferType[],
  neededQty: number,
): BomQuoteCandidateOfferIssueCounts {
  const counts: BomQuoteCandidateOfferIssueCounts = {
    priceUnavailable: 0,
    outOfStock: 0,
    insufficientStock: 0,
    stockUnverified: 0,
    excessiveOrder: 0,
    other: 0,
  };

  for (const offer of offers) {
    if (offer.offerKind === 'manufacturer_catalog') continue;
    const reasons = new Set(offer.decisionReasonCodes);
    let recognized = false;

    if (
      reasons.has('price_unavailable')
      || reasons.has('price_break_unavailable_for_quantity')
      || reasons.has('currency_rate_missing')
      || offer.priceBreaks.length === 0
      || offer.applied?.unitPriceKrw === null
    ) {
      counts.priceUnavailable += 1;
      recognized = true;
    }

    if (offer.stock === 0) {
      counts.outOfStock += 1;
      recognized = true;
    } else if (
      offer.applied?.stockShort === true
      || reasons.has('stock_short')
      || reasons.has('stock_shortage_not_allowed')
    ) {
      counts.insufficientStock += 1;
      recognized = true;
    } else if (
      offer.stock === null
      || reasons.has('stock_unverified')
      || reasons.has('stock_unverified_not_allowed')
    ) {
      counts.stockUnverified += 1;
      recognized = true;
    }

    if (
      reasons.has('automatic_selection_excessive')
      || (
        offer.applied !== null
        && isSevereOrderSurplus(neededQty, offer.applied.orderQty)
      )
    ) {
      counts.excessiveOrder += 1;
      recognized = true;
    }

    if (!offer.purchasable && !recognized) counts.other += 1;
  }

  return counts;
}

export function hasBomQuoteEngineStockConstraint(item: BomQuoteItemType): boolean {
  const reason = item.matchEvidence?.procurementUnavailabilityReason;
  return reason === 'out_of_stock'
    || reason === 'insufficient_stock'
    || reason === 'stock_unverified';
}

export function isBomQuoteStockShort(item: BomQuoteItemType): boolean {
  const reason = item.matchEvidence?.procurementUnavailabilityReason;
  if (reason === 'out_of_stock' || reason === 'insufficient_stock') return true;
  const offer = item.selectedOffer;
  return offer !== null && offer.stock !== null && offer.stock < item.orderQty;
}

export function isBomQuoteEngineSearchExcluded(item: BomQuoteItemType): boolean {
  return item.matchEvidence?.componentStatus === 'excluded'
    || item.matchEvidence?.searchRequirementGuidance?.readiness === 'excluded';
}

function isBomQuoteReviewPending(
  matchStatus: string,
  matchEvidence: unknown,
): boolean {
  // 고객·관리자가 명시적으로 선택한 행은 임시 엔진 선정을 확정한 것으로 본다.
  // 구버전 저장 근거에 검토 플래그가 남아 있어도 수동 확정을 다시 Review로 되돌리지 않는다.
  if (
    matchStatus === 'manual'
    || typeof matchEvidence !== 'object'
    || matchEvidence === null
    || Array.isArray(matchEvidence)
  ) {
    return false;
  }
  const evidence = matchEvidence as Record<string, unknown>;
  return evidence.confirmationRequired === true
    || evidence.selectionApplicationState === 'provisional_selected';
}

export function isBomQuotePendingReview(item: BomQuoteItemType): boolean {
  return isBomQuoteReviewPending(item.matchStatus, item.matchEvidence);
}

/**
 * 재고 부족 이후 찾은 대체품 중 아직 명시 확정되지 않은 선택인지 구분한다.
 * 일반 임시 선정도 isBomQuotePendingReview에서 Review로 처리하고, 이 함수는 대체품
 * 전용 사유와 화면 안내가 필요한 경우를 식별하는 데 사용한다.
 */
export function isBomQuoteAlternativeReviewPending(
  matchStatus: string,
  matchEvidence: unknown,
): boolean {
  if (!isBomQuoteReviewPending(matchStatus, matchEvidence)) return false;
  const evidence = matchEvidence as Record<string, unknown>;
  const replacementSources = evidence.selectedReplacementSources;
  const replacementForMpn = evidence.selectedReplacementForMpn;
  return (Array.isArray(replacementSources) && replacementSources.length > 0)
    || (typeof replacementForMpn === 'string' && replacementForMpn.trim() !== '');
}

export function isBomQuoteAlternativePendingReview(item: BomQuoteItemType): boolean {
  return isBomQuoteAlternativeReviewPending(item.matchStatus, item.matchEvidence);
}

export function bomQuoteItemMatchGroup(item: BomQuoteItemType): BomQuoteItemMatchGroup {
  if (isBomQuoteEngineSearchExcluded(item)) return 'excluded';
  if (isBomQuoteAlternativePendingReview(item)) return 'review';
  if (hasBomQuoteEngineStockConstraint(item) || isBomQuoteStockShort(item)) return 'nostock';
  if (isBomQuotePendingReview(item)) return 'review';
  if (item.matchStatus !== 'none') return 'matched';
  if (item.matchEvidence?.selectionMode === 'review') return 'review';
  return 'unmatched';
}

const hasReplacementEvidence = (evidence: NonNullable<BomQuoteItemType['matchEvidence']>): boolean =>
  (evidence.selectedReplacementSources?.length ?? 0) > 0
  || (evidence.selectedReplacementForMpn ?? '').trim() !== '';

/**
 * 고객이 SmartSMT 에서 「Any Vendor」로 한꺼번에 바꾼 줄인데 담당자가 확인해야 하는가(docs/BOM_AUTO_SELECTION_REVIEW.md).
 * 줄마다 보고 고른 것이 아니므로 matchStatus=manual 이라도 확인을 끝낸 것으로 보지 않는다. 대체품 · 조건을 다 확인하지 못한
 * 부품 · BOM 이 지정한 회사와 다른 부품 · BOM 의 표기와 어긋나 엔진이 스스로 고르지 못한 부품만 남긴다. 같은 품번의 판매처만
 * 바뀌었거나 조건이 모두 확인된 줄은 묻지 않는다. 담당자가 직접 고르면(selectionSource=admin) 끝난다.
 */
export function isBomQuoteBulkVendorChoicePending(item: BomQuoteItemType): boolean {
  const evidence = item.matchEvidence;
  if (
    item.matchStatus !== 'manual'
    || item.selectionSource !== 'customer'
    || item.sourceRow?.anyVendorAgreed !== true
    || evidence === null
  ) {
    return false;
  }
  const conflicts = Array.isArray(evidence.conflicts) ? evidence.conflicts : [];
  return hasReplacementEvidence(evidence)
    || evidence.selectionMode === 'review'
    || conflicts.includes('manufacturer_mismatch')
    // 품번이 정확히 같은데도 엔진이 자동으로 고르지 않은 줄이다(BOM 의 종류 · 값과 부품이 어긋남). 일괄 변경이 아니었으면
    // 「확인 필요」로 남았을 줄이다. 엔진이 자동으로 골랐을 만큼 가벼운 어긋남은 묻지 않는다.
    || (conflicts.length > 0 && evidence.selectionApplicationState !== 'automatic_selected');
}

/**
 * SMT 의뢰의 부품 진행 건에서 **견적서의 부품을 후보에서 찾지 못해 다른 부품으로 남은 줄**인가(docs/SMARTSMT_INTEGRATION.md §34.2) — 견적서의 부품을 준다.
 * 고객이 본 견적과 다른 부품이라 matchStatus=manual 이어도 담당자가 확인해야 하고, 여러 줄을 한꺼번에 확인할 때 섞이지 않게 한 줄씩만 확인한다.
 * 담당자가 직접 고르거나 협력사 회신을 고르면 끝난다.
 */
export function bomQuoteMissingQuotedPart(
  item: Pick<BomQuoteItemType, 'included' | 'selectionSource' | 'sourceRow'>,
): AdminSmtPickedPartType | null {
  const part = item.sourceRow?.quotedPart as Partial<AdminSmtPickedPartType> | null | undefined;
  if (!part || !item.included || item.selectionSource === 'admin' || item.selectionSource === 'partner') return null;
  return { mpn: part.mpn ?? '', manufacturer: part.manufacturer ?? '', supplier: part.supplier ?? '', supplierSku: part.supplierSku ?? '' };
}

/**
 * SMT 의뢰에서 **고객이 고른 부품인데 엔진이 골라도 된다고 하지 않은 줄**인가(docs/SMARTSMT_INTEGRATION.md §35). SmartSMT 는 「Any Vendor」를 끄기만 해도
 * 가장 싼 후보를 다시 골라 보내고, 그것도 고객이 고른 것으로 온다 — 줄마다 보고 골랐는지 가릴 수 없어 동의 표시와 관계없이 담당자가 확인한다.
 * 담당자가 직접 고르거나 협력사 회신을 고르면 끝난다.
 */
export function isBomQuoteUncheckedCustomerPick(
  item: Pick<BomQuoteItemType, 'included' | 'selectionSource' | 'customerPickUnchecked'>,
): boolean {
  return item.customerPickUnchecked === true && item.included && item.selectionSource === 'customer';
}

/** 여러 줄을 한꺼번에 확인할 때 넣지 않는 줄 — 부품을 보고 한 줄씩 확인한다. 서버와 화면이 같은 식을 쓴다. */
export function isBomQuoteIndividualReview(item: BomQuoteItemType): boolean {
  return bomQuoteMissingQuotedPart(item) !== null || isBomQuoteUncheckedCustomerPick(item);
}

/** 지금 고른 것이 엔진의 추천 그대로일 때만, 그보다 훨씬 싼 후보가 있다는 알림을 준다. 사람이 고른 줄에는 다시 알리지 않는다. */
export function bomQuoteLowerPriceAlternative(
  item: Pick<BomQuoteItemType, 'matchStatus' | 'matchEvidence' | 'selectedCandidateKey' | 'recommendedCandidateKey'>,
): BomQuoteLowerPriceAlternativeType | null {
  return item.matchStatus === 'auto'
    && item.selectedCandidateKey !== null
    && item.selectedCandidateKey === item.recommendedCandidateKey
    ? item.matchEvidence?.lowerPriceAlternative ?? null
    : null;
}

const lifecycleNeedsAdminAttention = (item: BomQuoteItemType): boolean => {
  const requested = item.matchEvidence?.requestedLifecycle?.code;
  const selected = item.matchEvidence?.selectedLifecycle?.code;
  return (requested !== undefined && requested !== 'active' && requested !== 'unknown')
    || (selected !== undefined && selected !== 'active' && selected !== 'unknown');
};

/**
 * 관리자 검토 상태는 sp-engine의 판정을 재계산하지 않는다. 수량·금액처럼 sp-node가
 * 소유하는 업무 상태와 엔진이 내려준 근거를 합쳐 대표 상태와 상세 사유만 만든다.
 */
export function bomQuoteAdminAttention(item: BomQuoteItemType): BomQuoteAdminAttention {
  if (!item.included || isBomQuoteEngineSearchExcluded(item)) {
    return { kind: 'excluded', reasons: [], reviewRequired: false };
  }

  const evidence = item.matchEvidence;
  const reasons: BomQuoteAdminAttentionReason[] = [];
  const group = bomQuoteItemMatchGroup(item);
  const procurementReason = evidence?.procurementUnavailabilityReason;
  // 과거 저장 근거는 최신 계약보다 필드가 적을 수 있으므로 런타임에서도 배열을 확인한다.
  const conflictCount = Array.isArray(evidence?.conflicts) ? evidence.conflicts.length : 0;
  const missingRequirementCount = Array.isArray(evidence?.missingRequirements)
    ? evidence.missingRequirements.length
    : 0;
  // 엔진이 현재 후보를 자동·확정 적용했고 실제 구매 조건과 금액까지 산출했다면,
  // exact MPN의 보조 스펙 누락/불일치는 정보 근거로만 남긴다. 응용 계층이 엔진의
  // automatic_selected 판정을 다시 수동검토로 뒤집지 않는다. 임시 선정·review 관계·
  // 차순위 적용·미산출은 아래 독립 게이트가 계속 확인 대상으로 유지한다.
  const trustedAutomaticSelection = evidence?.selectionApplicationState === 'automatic_selected'
    && evidence.confirmationRequired !== true
    && item.selectedCandidateKey !== null
    && item.selectedOffer !== null
    && item.lineTotalKrw !== null;
  // 고객·관리자가 후보를 명시 선택해 matchStatus=manual 이 된 행은 그 선택 자체가
  // 기술 검토의 완료 행위다. 엔진의 과거 review/누락/차순위 근거는 감사 정보로
  // 보존하되 관리자 대기열에서 같은 결정을 다시 요구하지 않는다.
  // 단, 「Any Vendor」로 한꺼번에 바꾼 줄은 줄마다 고른 것이 아니라 여기에 들지 않는다.
  const bulkVendorChoicePending = isBomQuoteBulkVendorChoicePending(item);
  const explicitTechnicalSelection = item.matchStatus === 'manual' && !bulkVendorChoicePending;
  const technicalDecisionAccepted = !bulkVendorChoicePending
    && (trustedAutomaticSelection || explicitTechnicalSelection);
  const unresolvedRequirementEvidence = (
    conflictCount > 0 || missingRequirementCount > 0
  ) && !technicalDecisionAccepted;

  if (item.quantityState === 'missing') reasons.push('quantity_missing');
  if (group === 'unmatched') reasons.push('unmatched');
  if (item.lineTotalKrw === null) reasons.push('uncosted');
  if (procurementReason === 'out_of_stock') reasons.push('out_of_stock');
  if (procurementReason === 'insufficient_stock') reasons.push('insufficient_stock');
  if (procurementReason === 'stock_unverified') reasons.push('stock_unverified');
  if (
    item.selectedOffer !== null
    && item.selectedOffer.stock !== null
    && item.selectedOffer.stock < item.orderQty
    && !reasons.includes('out_of_stock')
    && !reasons.includes('insufficient_stock')
  ) {
    reasons.push('selected_stock_short');
  }
  if (bulkVendorChoicePending) reasons.push('bulk_vendor_choice');
  if (isBomQuoteAlternativePendingReview(item)) reasons.push('replacement_pending');
  if (
    Array.isArray(evidence?.decisionReasonCodes)
    && evidence.decisionReasonCodes.includes('unverified-replacement-withheld')
  ) {
    reasons.push('replacement_withheld');
  }
  if (isBomQuotePendingReview(item)) reasons.push('confirmation_required');
  if (evidence?.selectionMode === 'review') reasons.push('engine_review');
  if (lifecycleNeedsAdminAttention(item)) reasons.push('lifecycle_attention');
  if (conflictCount > 0) reasons.push('requirement_conflict');
  if (missingRequirementCount > 0) reasons.push('requirement_missing');
  if (evidence?.technicalFallbackUsed === true) reasons.push('technical_fallback');
  if ((evidence?.searchTraceSummary?.limitReasons?.length ?? 0) > 0) {
    reasons.push('supplier_search_limited');
  }
  if (item.catalogInquiry) reasons.push('catalog_inquiry');
  // 알림일 뿐이라 아래의 확인 대상 판정에는 쓰지 않는다. 화면은 앞의 두 사유만 보이므로 맨 앞에 둔다.
  if (bomQuoteLowerPriceAlternative(item) !== null) reasons.unshift('lower_price_available');
  const uncheckedPick = isBomQuoteUncheckedCustomerPick(item);
  if (uncheckedPick) {
    const otherMaker = Array.isArray(evidence?.conflicts) && evidence.conflicts.includes('manufacturer_mismatch');
    reasons.unshift(otherMaker ? 'customer_pick_other_maker' : 'customer_pick_unverified');
  }
  const quotedPartMissing = bomQuoteMissingQuotedPart(item) !== null;
  if (quotedPartMissing) reasons.unshift('quoted_part_missing');

  if (item.quantityState === 'missing' || group === 'unmatched') {
    return { kind: 'blocking', reasons, reviewRequired: true };
  }
  if (item.catalogInquiry) {
    return { kind: 'inquiry', reasons, reviewRequired: true };
  }
  if (group === 'nostock') {
    return { kind: 'procurement', reasons, reviewRequired: true };
  }
  if (
    group === 'review'
    || bulkVendorChoicePending
    || quotedPartMissing
    || uncheckedPick
    || (evidence?.selectionMode === 'review' && !technicalDecisionAccepted)
    || lifecycleNeedsAdminAttention(item)
    || unresolvedRequirementEvidence
    || (evidence?.technicalFallbackUsed === true && !technicalDecisionAccepted)
    || (evidence?.searchTraceSummary?.limitReasons?.length ?? 0) > 0
  ) {
    return { kind: 'technical', reasons, reviewRequired: true };
  }
  if (item.lineTotalKrw === null) {
    return { kind: 'inquiry', reasons, reviewRequired: true };
  }
  return { kind: 'ready', reasons, reviewRequired: false };
}

export function summarizeBomQuoteItems(
  items: readonly BomQuoteItemType[],
): BomQuotePresentationStats {
  let matched = 0;
  let review = 0;
  let unmatched = 0;
  let excluded = 0;
  let nostock = 0;
  let included = 0;
  let uncosted = 0;
  let pendingReview = 0;
  let lineSum = 0;

  for (const item of items) {
    const group = bomQuoteItemMatchGroup(item);
    if (group === 'matched') matched += 1;
    else if (group === 'review') review += 1;
    else if (group === 'unmatched') unmatched += 1;
    else if (group === 'nostock') nostock += 1;
    else excluded += 1;

    if (!item.included) continue;
    included += 1;
    if (isBomQuotePendingReview(item)) {
      pendingReview += 1;
    }
    if (item.lineTotalKrw === null) uncosted += 1;
    else lineSum += item.lineTotalKrw;
  }

  const total = items.length;
  return {
    total,
    matched,
    matchedPct: total === 0 ? 0 : Math.round((matched / total) * 100),
    nostock,
    nostockPct: total === 0 ? 0 : Math.round((nostock / total) * 100),
    review,
    unmatched,
    excluded,
    unresolved: review + unmatched,
    included,
    uncosted,
    pendingReview,
    itemsTotal: Math.round(lineSum),
  };
}
