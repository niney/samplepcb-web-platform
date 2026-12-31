import { describe, expect, it } from 'vitest';
import type { BomQuoteCandidateOfferType, BomQuoteItemType } from '@sp/api-contract';
import {
  bomQuoteAdminAttention,
  bomQuoteItemMatchGroup,
  bomQuoteItemRefName,
  bomQuoteLowerPriceAlternative,
  bomQuoteMissingQuotedPart,
  hasBomQuotePurchasableOffer,
  isBomQuoteAdminEditable,
  isBomQuoteAlternativePendingReview,
  isBomQuoteBulkVendorChoicePending,
  isBomQuoteIndividualReview,
  isBomQuotePendingReview,
  isBomQuoteReviewable,
  isBomQuoteStockShort,
  isBomQuoteUncheckedCustomerPick,
  summarizeBomQuoteCandidateOfferIssues,
  summarizeBomQuoteItems,
} from './bom-quote-presentation';

function offer(
  overrides: Partial<BomQuoteCandidateOfferType> = {},
): BomQuoteCandidateOfferType {
  return {
    offerKey: 'offer-1',
    supplier: 'digikey',
    offerKind: 'supplier_offer',
    supplierSku: 'SKU-1',
    packaging: 'Cut Tape',
    stock: 100,
    moq: 1,
    orderMultiple: 1,
    productUrl: null,
    fetchedAt: '2026-08-18T00:00:00.000Z',
    priceBreaks: [{ qty: 1, price: 100, currency: 'KRW' }],
    priceRank: null,
    purchaseFitRank: null,
    purchasable: false,
    recommendation: 'none',
    decisionReasonCodes: [],
    applied: {
      orderQty: 2,
      breakQty: 1,
      unitPrice: 100,
      currency: 'KRW',
      unitPriceKrw: 100,
      lineTotalKrw: 200,
      stockShort: false,
    },
    ...overrides,
  };
}

function item(overrides: Partial<BomQuoteItemType> = {}): BomQuoteItemType {
  return {
    id: '1',
    rowIdx: 0,
    included: true,
    mpn: 'PART-1',
    manufacturerName: null,
    description: null,
    bomQty: 1,
    orderQty: 1,
    matchStatus: 'none',
    matchEvidence: null,
    recommendedCandidateKey: null,
    selectedCandidateKey: null,
    selectionSource: 'none',
    partId: null,
    selectedOffer: null,
    sourceRow: null,
    sourceSheetIndex: 0,
    sourceSheetName: 'BOM',
    lineTotalKrw: null,
    partImageUrl: null,
    partDatasheetUrl: null,
    catalogInquiry: false,
    quantityState: 'verified',
    identityPreview: null,
    ...overrides,
  };
}

describe('BOM 견적 화면 표시 집계', () => {
  it('서버 구매 가능 판정과 적용 결과가 모두 있는 구매 조건만 선택 가능으로 센다', () => {
    expect(hasBomQuotePurchasableOffer([
      offer({ purchasable: true }),
    ])).toBe(true);
    expect(hasBomQuotePurchasableOffer([
      offer({ purchasable: true, applied: null }),
      offer({ purchasable: false }),
    ])).toBe(false);
  });

  it('혼합 구매 불가 사유를 공급사 조건별 표시 건수로 집계한다', () => {
    const issues = summarizeBomQuoteCandidateOfferIssues([
      offer({
        offerKey: 'unikey-no-price',
        supplier: 'unikeyic',
        stock: 362,
        moq: 100,
        priceBreaks: [],
        decisionReasonCodes: ['price_unavailable', 'price_break_unavailable_for_quantity'],
        applied: null,
      }),
      offer({
        offerKey: 'mouser-no-stock',
        supplier: 'mouser',
        stock: 0,
        decisionReasonCodes: ['stock_short', 'stock_shortage_not_allowed'],
        applied: {
          orderQty: 2,
          breakQty: 1,
          unitPrice: 156,
          currency: 'KRW',
          unitPriceKrw: 156,
          lineTotalKrw: 312,
          stockShort: true,
        },
      }),
      offer({
        offerKey: 'digikey-excessive',
        stock: 0,
        moq: 10_000,
        decisionReasonCodes: [
          'stock_short',
          'stock_shortage_not_allowed',
          'automatic_selection_excessive',
        ],
        applied: {
          orderQty: 10_000,
          breakQty: 1,
          unitPrice: 2,
          currency: 'KRW',
          unitPriceKrw: 2,
          lineTotalKrw: 20_000,
          stockShort: true,
        },
      }),
    ], 2);

    expect(issues).toEqual({
      priceUnavailable: 1,
      outOfStock: 2,
      insufficientStock: 0,
      stockUnverified: 0,
      excessiveOrder: 1,
      other: 0,
    });
  });

  it('판정 근거가 없는 구버전 구매 조건과 제조사 문의 조건을 구분한다', () => {
    expect(summarizeBomQuoteCandidateOfferIssues([
      offer({ applied: null, priceBreaks: [{ qty: 1, price: 100, currency: 'KRW' }] }),
      offer({
        offerKey: 'catalog-inquiry',
        offerKind: 'manufacturer_catalog',
        applied: null,
        priceBreaks: [],
      }),
    ], 2)).toMatchObject({ other: 1, priceUnavailable: 0 });
  });

  it('엔진 제외, 재고, 선정, 검토, 미선정을 화면과 같은 우선순위로 분류한다', () => {
    expect(bomQuoteItemMatchGroup(item({
      matchEvidence: {
        componentStatus: 'excluded',
      } as BomQuoteItemType['matchEvidence'],
    }))).toBe('excluded');
    expect(bomQuoteItemMatchGroup(item({ matchStatus: 'auto' }))).toBe('matched');
    expect(bomQuoteItemMatchGroup(item({
      matchEvidence: {
        selectionMode: 'review',
      } as BomQuoteItemType['matchEvidence'],
    }))).toBe('review');
    expect(bomQuoteItemMatchGroup(item())).toBe('unmatched');
  });

  it.each(['out_of_stock', 'insufficient_stock', 'stock_unverified'] as const)(
    '%s 재고 제약은 검토나 미선정보다 재고 상태를 우선한다',
    (reason) => {
      expect(bomQuoteItemMatchGroup(item({
        matchEvidence: {
          selectionMode: 'review',
          procurementUnavailabilityReason: reason,
        } as BomQuoteItemType['matchEvidence'],
      }))).toBe('nostock');
    },
  );

  it('선정 구매 조건의 수량 부족도 재고 부족으로 집계한다', () => {
    const stockShortItem = item({
      matchStatus: 'auto',
      orderQty: 5,
      selectedOffer: {
        stock: 4,
      } as BomQuoteItemType['selectedOffer'],
    });

    expect(isBomQuoteStockShort(stockShortItem)).toBe(true);
    expect(bomQuoteItemMatchGroup(stockShortItem)).toBe('nostock');
  });

  it.each([
    ['confirmationRequired', { confirmationRequired: true }],
    ['provisional_selected', { selectionApplicationState: 'provisional_selected' }],
  ] as const)('%s 플래그가 남은 자동 선정은 명시 확인 전 Review로 표시한다', (_label, evidence) => {
    const pending = item({
      matchStatus: 'auto',
      matchEvidence: evidence as BomQuoteItemType['matchEvidence'],
    });

    expect(isBomQuotePendingReview(pending)).toBe(true);
    expect(isBomQuoteAlternativePendingReview(pending)).toBe(false);
    expect(bomQuoteItemMatchGroup(pending)).toBe('review');
  });

  it.each([
    'digikey_substitution',
    'mouser_suggested',
    'engine_stock_fallback',
    'engine_procurement_fallback',
    'engine_mpn_fallback',
  ] as const)('%s 대체품 임시 선정만 재고 상태보다 Review를 우선한다', (source) => {
    const alternative = item({
      matchStatus: 'auto',
      orderQty: 5,
      selectedOffer: { stock: 0 } as BomQuoteItemType['selectedOffer'],
      matchEvidence: {
        selectionApplicationState: 'provisional_selected',
        confirmationRequired: true,
        selectedReplacementSources: [source],
        selectedReplacementForMpn: 'ORIGINAL-PART',
      } as BomQuoteItemType['matchEvidence'],
    });

    expect(isBomQuoteAlternativePendingReview(alternative)).toBe(true);
    expect(bomQuoteItemMatchGroup(alternative)).toBe('review');
  });

  it('대체 출처가 없는 구버전 근거도 원품번이 있으면 Review로 분류한다', () => {
    const alternative = item({
      matchStatus: 'auto',
      matchEvidence: {
        confirmationRequired: true,
        selectedReplacementSources: [],
        selectedReplacementForMpn: 'ORIGINAL-PART',
      } as unknown as BomQuoteItemType['matchEvidence'],
    });

    expect(isBomQuoteAlternativePendingReview(alternative)).toBe(true);
    expect(bomQuoteItemMatchGroup(alternative)).toBe('review');
  });

  it('빈 대체 원품번이어도 일반 검토 플래그는 명시 확인 전 Review로 유지한다', () => {
    const pending = item({
      matchStatus: 'auto',
      matchEvidence: {
        confirmationRequired: true,
        selectedReplacementSources: [],
        selectedReplacementForMpn: '  ',
      } as unknown as BomQuoteItemType['matchEvidence'],
    });

    expect(isBomQuoteAlternativePendingReview(pending)).toBe(false);
    expect(bomQuoteItemMatchGroup(pending)).toBe('review');
  });

  it('명시적 수동 선택은 구버전 검토 플래그가 남아도 확정 매칭으로 본다', () => {
    const confirmed = item({
      matchStatus: 'manual',
      selectionSource: 'admin',
      matchEvidence: {
        selectionApplicationState: 'provisional_selected',
        confirmationRequired: true,
        selectedReplacementSources: ['engine_stock_fallback'],
        selectedReplacementForMpn: 'ORIGINAL-PART',
      } as BomQuoteItemType['matchEvidence'],
    });

    expect(isBomQuotePendingReview(confirmed)).toBe(false);
    expect(isBomQuoteAlternativePendingReview(confirmed)).toBe(false);
    expect(bomQuoteItemMatchGroup(confirmed)).toBe('matched');
  });

  it('재고 상태는 미선정과 중복 집계하지 않는다', () => {
    const stats = summarizeBomQuoteItems([
      item({
        matchEvidence: {
          selectionMode: 'review',
          procurementUnavailabilityReason: 'stock_unverified',
        } as BomQuoteItemType['matchEvidence'],
      }),
    ]);

    expect(stats.nostock).toBe(1);
    expect(stats.review).toBe(0);
    expect(stats.unmatched).toBe(0);
  });

  it('화면 카드 수치와 금액을 한 번에 집계한다', () => {
    const stats = summarizeBomQuoteItems([
      item({
        id: '1',
        matchStatus: 'auto',
        lineTotalKrw: 100.4,
        selectionSource: 'auto',
        matchEvidence: {
          selectionApplicationState: 'provisional_selected',
          confirmationRequired: true,
        } as BomQuoteItemType['matchEvidence'],
      }),
      item({
        id: '2',
        matchEvidence: {
          selectionMode: 'review',
        } as BomQuoteItemType['matchEvidence'],
      }),
      item({
        id: '3',
        included: false,
        matchEvidence: {
          componentStatus: 'excluded',
        } as BomQuoteItemType['matchEvidence'],
      }),
    ]);

    expect(stats).toEqual({
      total: 3,
      matched: 0,
      matchedPct: 0,
      nostock: 0,
      nostockPct: 0,
      review: 2,
      unmatched: 0,
      excluded: 1,
      unresolved: 2,
      included: 2,
      uncosted: 1,
      pendingReview: 1,
      itemsTotal: 100,
    });
  });

  it('관리자 상태는 수량 누락과 미매칭을 즉시 처리로 우선한다', () => {
    expect(bomQuoteAdminAttention(item({ quantityState: 'missing' }))).toMatchObject({
      kind: 'blocking',
      reviewRequired: true,
    });
    const unmatched = bomQuoteAdminAttention(item());
    expect(unmatched.kind).toBe('blocking');
    expect(unmatched.reasons).toContain('unmatched');
    expect(unmatched.reasons).toContain('uncosted');
  });

  it('재고·문의·대체품을 서로 다른 관리자 업무로 구분한다', () => {
    expect(bomQuoteAdminAttention(item({
      matchStatus: 'auto',
      matchEvidence: {
        procurementUnavailabilityReason: 'out_of_stock',
      } as BomQuoteItemType['matchEvidence'],
    })).kind).toBe('procurement');
    expect(bomQuoteAdminAttention(item({
      matchStatus: 'auto',
      catalogInquiry: true,
    })).kind).toBe('inquiry');
    expect(bomQuoteAdminAttention(item({
      matchStatus: 'auto',
      lineTotalKrw: 100,
      matchEvidence: {
        confirmationRequired: true,
        selectedReplacementSources: ['engine_stock_fallback'],
        selectedReplacementForMpn: 'ORIGINAL',
      } as BomQuoteItemType['matchEvidence'],
    })).kind).toBe('technical');
  });

  it('엔진 review 후보도 고객·관리자가 명시 선택하면 기술 확인 완료로 본다', () => {
    expect(bomQuoteAdminAttention(item({
      matchStatus: 'manual',
      lineTotalKrw: 100,
      selectionSource: 'admin',
      selectedCandidateKey: 'candidate-1',
      selectedOffer: { supplier: 'digikey' } as BomQuoteItemType['selectedOffer'],
      matchEvidence: {
        selectionMode: 'review',
        missingRequirements: ['package'],
        technicalFallbackUsed: true,
      } as BomQuoteItemType['matchEvidence'],
    }))).toEqual({
      kind: 'ready',
      reasons: ['engine_review', 'requirement_missing', 'technical_fallback'],
      reviewRequired: false,
    });
  });

  it('엔진 자동 확정·가격 산출 품목의 보조 스펙 누락과 불일치는 정보로만 유지한다', () => {
    const attention = bomQuoteAdminAttention(item({
      matchStatus: 'auto',
      lineTotalKrw: 100,
      selectedCandidateKey: 'candidate-1',
      selectedOffer: { supplier: 'digikey' } as BomQuoteItemType['selectedOffer'],
      matchEvidence: {
        selectionMode: 'exact',
        selectionApplicationState: 'automatic_selected',
        confirmationRequired: false,
        technicalFallbackUsed: true,
        conflicts: ['package_mismatch'],
        missingRequirements: ['voltage_v'],
      } as BomQuoteItemType['matchEvidence'],
    }));

    expect(attention).toEqual({
      kind: 'ready',
      reasons: ['requirement_conflict', 'requirement_missing', 'technical_fallback'],
      reviewRequired: false,
    });
  });

  it.each([
    ['임시 선정', { selectionApplicationState: 'provisional_selected', confirmationRequired: true }],
    ['엔진 review', { selectionMode: 'review', selectionApplicationState: 'not_selected' }],
  ] as const)('%s의 누락 근거는 계속 관리자 확인 대상으로 유지한다', (_label, evidence) => {
    expect(bomQuoteAdminAttention(item({
      matchStatus: 'auto',
      lineTotalKrw: 100,
      selectedCandidateKey: 'candidate-1',
      selectedOffer: { supplier: 'digikey' } as BomQuoteItemType['selectedOffer'],
      matchEvidence: {
        ...evidence,
        missingRequirements: ['package'],
      } as BomQuoteItemType['matchEvidence'],
    }))).toMatchObject({ kind: 'technical', reviewRequired: true });
  });

  it('「더 싼 후보」는 알리기만 한다 — 확인 대상으로 만들지 않고, 사람이 고른 줄에는 보이지 않는다', () => {
    const lowerPriceAlternative = {
      candidateKey: 'cheap', mpn: 'TCC0402COG200J500AT', manufacturerName: 'CCTC', supplier: 'unikeyic', lineTotalKrw: 164,
    };
    const chosen = item({
      matchStatus: 'auto',
      lineTotalKrw: 448_422,
      selectedCandidateKey: 'expensive',
      recommendedCandidateKey: 'expensive',
      selectedOffer: { supplier: 'digikey' } as BomQuoteItemType['selectedOffer'],
      matchEvidence: {
        selectionMode: 'spec-compatible', selectionApplicationState: 'automatic_selected', confirmationRequired: false, lowerPriceAlternative,
      } as BomQuoteItemType['matchEvidence'],
    });
    expect(bomQuoteAdminAttention(chosen)).toEqual({ kind: 'ready', reasons: ['lower_price_available'], reviewRequired: false });
    expect(bomQuoteLowerPriceAlternative(chosen)).toEqual(lowerPriceAlternative);
    expect(bomQuoteLowerPriceAlternative({ ...chosen, matchStatus: 'manual' })).toBeNull();
    expect(bomQuoteLowerPriceAlternative({ ...chosen, selectedCandidateKey: 'cheap' })).toBeNull();
  });

  it('확인되지 않은 대체품만 남아 비워 둔 줄은 그 까닭을 함께 보인다', () => {
    expect(bomQuoteAdminAttention(item({
      matchEvidence: {
        procurementUnavailabilityReason: 'out_of_stock',
        decisionReasonCodes: ['engine-procurement-unavailable', 'unverified-replacement-withheld'],
      } as BomQuoteItemType['matchEvidence'],
    }))).toMatchObject({ kind: 'procurement', reviewRequired: true, reasons: ['uncosted', 'out_of_stock', 'replacement_withheld'] });
  });

  // 견적 #2176 의 119줄 — 32줄만 남고 87줄은 묻지 않는다.
  describe('고객이 「Any Vendor」로 한꺼번에 바꾼 줄', () => {
    const bulk = (evidence: Record<string, unknown>, overrides: Partial<BomQuoteItemType> = {}) => item({
      matchStatus: 'manual',
      selectionSource: 'customer',
      lineTotalKrw: 100,
      selectedCandidateKey: 'chosen',
      recommendedCandidateKey: 'engine',
      selectedOffer: { supplier: 'digikey' } as BomQuoteItemType['selectedOffer'],
      sourceRow: { anyVendorAgreed: true },
      matchEvidence: { selectionApplicationState: 'automatic_selected', confirmationRequired: false, conflicts: [], ...evidence } as unknown as BomQuoteItemType['matchEvidence'],
      ...overrides,
    });

    it.each([
      ['대체품', { selectionMode: 'exact', selectedReplacementSources: ['digikey_substitution'] }],
      ['조건을 다 확인하지 못한 부품', { selectionMode: 'review', missingRequirements: ['package'] }],
      ['BOM 이 지정한 회사와 다른 부품', { selectionMode: 'exact', conflicts: ['manufacturer_mismatch'] }],
      // #2176 의 T5 — BOM 에 적힌 품번 그대로인데 종류 · 값이 어긋나 엔진이 확인을 요구했다. 고객이 다른 판매처를 골라도 같다.
      ['품번은 같지만 엔진이 확인을 요구한 부품', { selectionMode: 'exact', conflicts: ['capacitance_f_mismatch', 'part_type_source_conflict'], selectionApplicationState: 'provisional_selected', confirmationRequired: true }],
      ['품번은 같지만 엔진이 고르지 못한 부품', { selectionMode: 'exact', conflicts: ['part_type_source_conflict'], selectionApplicationState: 'not_selected' }],
    ])('%s은 담당자 확인으로 남긴다', (_label, evidence) => {
      const attention = bomQuoteAdminAttention(bulk(evidence));
      expect(attention).toMatchObject({ kind: 'technical', reviewRequired: true });
      expect(attention.reasons).toContain('bulk_vendor_choice');
    });

    it.each([
      ['판매처만 바뀐 같은 품번', { selectionMode: 'exact', missingRequirements: ['voltage_v'] }],
      ['조건이 모두 확인된 부품', { selectionMode: 'spec-compatible' }],
      ['어긋남이 가벼워 엔진이 자동으로 고른 같은 품번', { selectionMode: 'exact', conflicts: ['package_mismatch'] }],
    ])('%s은 묻지 않는다', (_label, evidence) => {
      expect(bomQuoteAdminAttention(bulk(evidence))).toMatchObject({ kind: 'ready', reviewRequired: false });
    });

    it('담당자가 직접 고르면 끝난다 · 줄마다 고른 것(표시 없음)은 원래대로 묻지 않는다', () => {
      const risky = { selectionMode: 'review' };
      expect(isBomQuoteBulkVendorChoicePending(bulk(risky))).toBe(true);
      expect(isBomQuoteBulkVendorChoicePending(bulk(risky, { selectionSource: 'admin' }))).toBe(false);
      expect(bomQuoteAdminAttention(bulk(risky, { sourceRow: {} }))).toMatchObject({ kind: 'ready', reviewRequired: false });
    });
  });

  // docs/SMARTSMT_INTEGRATION.md §34.2 — 견적서의 부품을 후보에서 찾지 못해 원본의 부품으로 남은 줄.
  describe('SMT 견적서의 부품을 찾지 못한 줄', () => {
    const quotedPart = { mpn: 'TLV75718PDBVR', manufacturer: 'TI', supplier: 'digikey', supplierSku: '497-6934-1-ND' };
    const left = (overrides: Partial<BomQuoteItemType> = {}) => item({
      matchStatus: 'manual',
      selectionSource: 'customer',
      lineTotalKrw: 2985,
      selectedCandidateKey: 'chosen',
      selectedOffer: { supplier: 'unikeyic' } as BomQuoteItemType['selectedOffer'],
      sourceRow: { quotedPart },
      ...overrides,
    });

    it.each(['customer', 'auto', 'catalog', 'none'] as const)('%s 로 남은 줄은 담당자가 확인해야 하고 까닭을 맨 앞에 보인다', (selectionSource) => {
      const row = left({ selectionSource, matchStatus: selectionSource === 'auto' ? 'auto' : 'manual' });
      expect(bomQuoteMissingQuotedPart(row)).toEqual(quotedPart);
      expect(bomQuoteAdminAttention(row)).toMatchObject({ kind: 'technical', reviewRequired: true });
      expect(bomQuoteAdminAttention(row).reasons[0]).toBe('quoted_part_missing');
    });

    it('더 급한 상태는 그대로 두고 까닭만 앞에 더한다', () => {
      expect(bomQuoteAdminAttention(left({ matchStatus: 'none', selectionSource: 'none', selectedOffer: null, lineTotalKrw: null }))).toMatchObject({
        kind: 'blocking', reviewRequired: true, reasons: ['quoted_part_missing', 'unmatched', 'uncosted'],
      });
      expect(bomQuoteAdminAttention(left({ lineTotalKrw: null }))).toMatchObject({ kind: 'technical', reasons: ['quoted_part_missing', 'uncosted'] });
    });

    it('담당자가 직접 고르거나 협력사 회신을 고르면 끝난다. 사지 않는 줄 · 표시가 없는 줄은 묻지 않는다', () => {
      for (const over of [{ selectionSource: 'admin' as const }, { selectionSource: 'partner' as const }, { sourceRow: {} }, { sourceRow: null }, { sourceRow: { quotedPart: null } }]) {
        expect(bomQuoteMissingQuotedPart(left(over)), JSON.stringify(over)).toBeNull();
        expect(bomQuoteAdminAttention(left(over)), JSON.stringify(over)).toMatchObject({ kind: 'ready', reviewRequired: false });
      }
      expect(bomQuoteMissingQuotedPart(left({ included: false }))).toBeNull();
      expect(bomQuoteAdminAttention(left({ included: false }))).toEqual({ kind: 'excluded', reasons: [], reviewRequired: false });
      expect(bomQuoteMissingQuotedPart(left({ sourceRow: { quotedPart: { mpn: 'X' } } }))).toEqual({ mpn: 'X', manufacturer: '', supplier: '', supplierSku: '' });
    });
  });

  // docs/SMARTSMT_INTEGRATION.md §35 — 고객이 고른 것으로 왔는데 엔진은 사람이 확인하라고 한 후보(서버가 customerPickUnchecked 로 알린다).
  describe('SMT — 고객이 고른 부품을 사람이 확인해야 하는 줄', () => {
    const evidence = (over: Record<string, unknown> = {}) =>
      ({ selectionMode: 'exact', selectionApplicationState: 'automatic_selected', confirmationRequired: false, conflicts: ['manufacturer_mismatch'], ...over }) as unknown as BomQuoteItemType['matchEvidence'];
    // 진행 건 #2455 의 U3 — BOM 은 TI 인데 「Any Vendor」를 껐더니 HJKE 로 왔다. 동의 표시는 없다.
    const picked = (overrides: Partial<BomQuoteItemType> = {}) => item({
      matchStatus: 'manual',
      selectionSource: 'customer',
      lineTotalKrw: 399,
      selectedCandidateKey: 'chosen',
      selectedOffer: { supplier: 'unikeyic' } as BomQuoteItemType['selectedOffer'],
      sourceRow: { inputManufacturer: 'TI' },
      matchEvidence: evidence(),
      customerPickUnchecked: true,
      ...overrides,
    });

    it('「Any Vendor」 동의가 있든 없든 담당자가 한 줄씩 확인한다 — 까닭을 맨 앞에 보인다', () => {
      for (const sourceRow of [{ inputManufacturer: 'TI' }, { anyVendorAgreed: true }, null]) {
        const row = picked({ sourceRow });
        expect(isBomQuoteUncheckedCustomerPick(row)).toBe(true);
        expect(isBomQuoteIndividualReview(row)).toBe(true);
        expect(bomQuoteAdminAttention(row)).toMatchObject({ kind: 'technical', reviewRequired: true });
        expect(bomQuoteAdminAttention(row).reasons[0]).toBe('customer_pick_other_maker');
      }
    });

    it('제조사가 같으면 「고객이 고른 부품 확인 필요」다 — 근거가 없는 줄도', () => {
      for (const matchEvidence of [evidence({ conflicts: [], missingRequirements: ['voltage_v'] }), evidence({ conflicts: ['package_mismatch'] }), evidence({ conflicts: undefined }), null]) {
        const attention = bomQuoteAdminAttention(picked({ matchEvidence }));
        expect(attention).toMatchObject({ kind: 'technical', reviewRequired: true });
        expect(attention.reasons[0]).toBe('customer_pick_unverified');
      }
    });

    it('담당자가 다시 고르거나 협력사 회신을 고르면 끝난다. 엔진이 믿는 후보 · 사지 않는 줄은 묻지 않는다', () => {
      const ready: Partial<BomQuoteItemType>[] = [
        { selectionSource: 'admin' }, { selectionSource: 'partner' }, { selectionSource: 'catalog' }, { selectionSource: 'auto', matchStatus: 'auto' }, { customerPickUnchecked: false },
      ];
      for (const over of ready) {
        expect(isBomQuoteIndividualReview(picked(over)), JSON.stringify(over)).toBe(false);
        expect(bomQuoteAdminAttention(picked(over)), JSON.stringify(over)).toMatchObject({ kind: 'ready', reviewRequired: false });
      }
      // 서버가 표시를 주지 않은 줄(일반 BOM · 자동으로 믿는 후보)은 전과 같다.
      const unmarked = picked();
      delete unmarked.customerPickUnchecked;
      expect(isBomQuoteUncheckedCustomerPick(unmarked)).toBe(false);
      expect(bomQuoteAdminAttention(unmarked)).toMatchObject({ kind: 'ready', reviewRequired: false });
      expect(isBomQuoteIndividualReview(picked({ included: false }))).toBe(false);
      expect(bomQuoteAdminAttention(picked({ included: false }))).toEqual({ kind: 'excluded', reasons: [], reviewRequired: false });
    });

    it('더 급한 상태는 그대로 두고 까닭만 앞에 더한다 — 견적서의 부품을 찾지 못한 까닭이 먼저다', () => {
      expect(bomQuoteAdminAttention(picked({ quantityState: 'missing' }))).toMatchObject({ kind: 'blocking', reviewRequired: true });
      const both = picked({ sourceRow: { quotedPart: { mpn: 'X', manufacturer: 'TI', supplier: 'digikey', supplierSku: 'X-ND' } } });
      expect(bomQuoteAdminAttention(both).reasons.slice(0, 2)).toEqual(['quoted_part_missing', 'customer_pick_other_maker']);
    });

    it('한 줄씩만 확인하는 것은 이 줄과 견적서의 부품을 찾지 못한 줄뿐이다 — 다른 확인은 전처럼 한꺼번에 할 수 있다', () => {
      const agreed = picked({ customerPickUnchecked: false, sourceRow: { anyVendorAgreed: true } });
      expect(bomQuoteAdminAttention(agreed)).toMatchObject({ kind: 'technical', reviewRequired: true });
      expect(isBomQuoteIndividualReview(agreed)).toBe(false);
      expect(isBomQuoteIndividualReview(item({ lineTotalKrw: null }))).toBe(false);
      expect(isBomQuoteIndividualReview(picked({ customerPickUnchecked: false, sourceRow: { quotedPart: { mpn: 'X' } } }))).toBe(true);
    });
  });

  it('정상 산출 품목과 제외 품목은 관리자 확인 대상이 아니다', () => {
    expect(bomQuoteAdminAttention(item({
      matchStatus: 'auto',
      lineTotalKrw: 100,
    }))).toEqual({ kind: 'ready', reasons: [], reviewRequired: false });
    expect(bomQuoteAdminAttention(item({ included: false }))).toEqual({
      kind: 'excluded',
      reasons: [],
      reviewRequired: false,
    });
  });
});

// 서버 가드(품목 확인 저장 · 부품 변경)와 화면이 같은 식을 쓴다 — docs/SMARTSMT_INTEGRATION.md §12.18.
describe('isBomQuoteAdminEditable — 관리자가 품목을 확인 · 변경할 수 있는 견적', () => {
  it('고객 견적은 견적요청 · 검토 중일 때만', () => {
    expect(isBomQuoteAdminEditable({ status: 'requested' })).toBe(true);
    expect(isBomQuoteAdminEditable({ status: 'reviewing', serviceOwned: false })).toBe(true);
    for (const status of ['draft', 'answered', 'closed', 'canceled']) {
      expect(isBomQuoteAdminEditable({ status, serviceOwned: false })).toBe(false);
    }
  });

  it('사내 서비스(SmartSMT)의 견적은 작성 중에도 — 회신 뒤 상태는 그대로 막는다', () => {
    expect(isBomQuoteAdminEditable({ status: 'draft', serviceOwned: true })).toBe(true);
    expect(isBomQuoteAdminEditable({ status: 'answered', serviceOwned: true })).toBe(false);
    expect(isBomQuoteAdminEditable({ status: 'canceled', serviceOwned: true })).toBe(false);
  });
});

// docs/SMARTSMT_INTEGRATION.md §35.2 — 확인이 남은 줄이 발주를 막으므로, 회신한 뒤에도 확인만은 할 수 있어야 한다.
describe('isBomQuoteReviewable — 품목 확인을 기록할 수 있는 견적', () => {
  it('부품을 바꿀 수 있는 견적이면 확인도 한다', () => {
    for (const quote of [{ status: 'requested' }, { status: 'reviewing' }, { status: 'draft', serviceOwned: true }]) expect(isBomQuoteReviewable(quote)).toBe(true);
    for (const status of ['draft', 'answered', 'closed', 'canceled']) expect(isBomQuoteReviewable({ status, smtCase: false }), status).toBe(false);
  });

  it('SMT 의뢰의 부품 진행 건은 회신한 뒤에도 확인은 한다 — 취소한 건은 아니다', () => {
    expect(isBomQuoteReviewable({ status: 'answered', smtCase: true })).toBe(true);
    expect(isBomQuoteReviewable({ status: 'closed', smtCase: true })).toBe(true);
    expect(isBomQuoteReviewable({ status: 'canceled', smtCase: true })).toBe(false);
    expect(isBomQuoteAdminEditable({ status: 'answered' })).toBe(false);
  });
});

describe('bomQuoteItemRefName — 안내에 적는 줄 이름', () => {
  it('첫 자리와 품번을 잇는다 — 없는 것은 뺀다', () => {
    expect(bomQuoteItemRefName({ mpn: 'TLV75733PDBVR', sourceRow: { referenceDesignators: ['U3', 'U4'] } })).toBe('U3 TLV75733PDBVR');
    expect(bomQuoteItemRefName({ mpn: 'TLV75733PDBVR', sourceRow: null })).toBe('TLV75733PDBVR');
    expect(bomQuoteItemRefName({ mpn: '', sourceRow: { referenceDesignators: ['U3'] } })).toBe('U3 품번 미기재');
    expect(bomQuoteItemRefName({ mpn: 'X', sourceRow: { referenceDesignators: [] } })).toBe('X');
  });
});
