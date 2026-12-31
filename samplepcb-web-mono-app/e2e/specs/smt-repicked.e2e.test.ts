// 새 견적에서 부품만 바뀌었을 때 · 제작 규격이 STENCIL · FPCB 로 온 의뢰 (docs/SMARTSMT_INTEGRATION.md §34)
//
// 12-30 까지는 부품 진행 건이 새 견적과 같은지를 품명으로만 견주었다. 고객이 같은 품번의 다른 제조사 · 판매처를 고르면 진행 건에는 옛 부품이 남고,
// 확정하면 고객이 고른 것이 옛 부품으로 되돌아갔다(서버 실측 U15). 무엇을 지키는가:
//   ① 손댄 진행 건 — 바뀐 줄을 보이고, [다시 만들기]나 [지금 부품 유지]를 고르기 전에는 확정하지 못한다. BOM 진행 건도 알린다
//   ② [지금 부품 유지] — 진행 건(확정가까지)은 그대로이고, 확정 견적서에는 담당자가 바꾼 부품으로 실린다. 같은 부품으로 다시 온 견적은 또 묻지 않는다
//   ③ 「Any Vendor」 동의만 바뀐 견적 — 묻지 않고 진행 건의 표시만 맞춘다. 받을 때 잇지 못했으면 확정하면서 잇는다
//   ④ [다시 만들기] — **받은 견적서의** 부품으로 만든다: 고객이 그 뒤로 원본 BOM 에서 바꾼 것은 다시 요청하기 전까지 들어오지 않는다. 화면을 연 뒤 다른
//      담당자가 손댔으면 [지금 부품 유지]도 멈춘다
//   ⑤ 손대지 않은 진행 건은 말없이 새 부품으로 다시 만든다 — 담당자가 줄을 확인한 흔적이 있으면 손댄 것이다
//   ⑥ 제작 규격 STENCIL — PCB 진행 건을 자동으로 만들지 않고 까닭을 알린다. 담당자는 만들 수 있다
//   ⑦ 제작 규격 FPCB — PCB 진행 건이 FPCB 로 만들어지고, 일반 PCB 의 두께가 남아 있다고 알린다. [사양 수정]은 목록에 없는 두께를 알린다
//   ⑧ 줄의 수량(주문 수량)이 그대로여도 고객이 한 세트 수량을 고쳤으면 다시 만들어야 한다 — 원래 수량으로 되돌려 적은 것은 다르지 않다
//   ⑨ 제작 규격 STENCIL — 받은 PCB 금액을 그대로 둔 채 메탈마스크 공급가까지 들어가면 확정하지 못한다. PCB 금액을 정하면 된다
//   ⑩ 진행 건 없는 PCB — 주문된 뒤 담당자가 입고를 적는다. 적으면 할 일에서 빠지고 생산이 사유 없이 열린다
//   ⑪ 견적서의 부품을 후보에서 찾지 못한 줄 — 일괄 확인에 들어가지 않고, 그 줄을 확인해야 BOM 을 확정한다. 상품번호만 바뀐 줄은 번호를 보인다
//   ⑫ 고객이 고른 부품을 사람이 확인해야 하는 줄(§35) — 「Any Vendor」 동의 표시가 없어도 담당자가 한 줄씩 확인한다. SMT 상세도 확인할 줄로 센다.
//      동의가 바뀌기 전에 연 화면의 확인은 받지 않는다(§35.2)
//   ⑬ 확인이 남은 줄이 든 구매처에는 발주하지 못한다(§35.2) — 회신하고 결제한 뒤에도 확인만 하면 낼 수 있다. 발주 창을 연 사이
//      보류된 구매처는 고른 것에서 빠진다
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-repicked
// 사전: API(3333) · 웹(5173) · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 협력1 조직 · e2e 고객 계정
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  api,
  issueBomPosFromPreview,
  cleanupSmtJourney,
  closeBrowser,
  confirmSmtBomPart,
  confirmSmtReview,
  disconnectPrisma,
  fulfillMaskPart,
  getPrisma,
  gotoApp,
  moveSmtAssembly,
  newSession,
  openSmtJourney,
  orderSmtByFixture,
  priceSmtPcbPart,
  quoteMaskByPartner,
  receiveSmtQuote,
  recordSmtSupplied,
  saveSmtReview,
  smtAssembly,
  smtCustomerProgress,
  smtDetail,
  smtPartRefs,
  smtResidueTotal,
  snap,
  SMT_JOURNEY_ADMIN,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const TAG = Date.now().toString(36).toUpperCase();
const MPNS = [`E2E-R-${TAG}-REPICK`, `E2E-C-${TAG}-REPICK`] as const;

interface Pick {
  manufacturer: string;
  supplier: string;
  sku: string;
  agreed?: boolean;
}
interface Envelope {
  envelope_version: string;
  header: { user_edits: { pcb_spec_inputs: Record<string, unknown>; parts_qty_overrides?: Record<string, number> } };
  quote: { lines: { code: string; amount: number | null }[]; integrated: { blocks: { block: string; [key: string]: unknown }[] } };
}
const TI: Pick = { manufacturer: 'TI', supplier: 'digikey', sku: 'TI-1' };
const VCC: Pick = { manufacturer: 'VCC', supplier: 'unikeyic', sku: 'VCC-1' };
const UTC: Pick = { manufacturer: 'UTC', supplier: 'mouser', sku: 'UTC-1' };
const HJKE: Pick = { manufacturer: 'HJKE', supplier: 'unikeyic', sku: 'HJKE-1' };
/** 원본 줄의 선정 근거 — 고르면 고른 후보의 것(제조사가 다르다 등)이 여기에 얹힌다. */
const EVIDENCE = {
  policyVersion: 'engine-procurement-projection-v13', componentId: 'e2e-maker', componentStatus: 'verified_exact', selectionApplicationState: 'automatic_selected', confirmationRequired: false, identityFallback: false,
  candidateStatus: 'verified_exact', selectionMode: 'exact', candidateCount: 2, eligibleCandidateCount: 1, selectedMpn: null, selectedManufacturer: null, selectedSupplier: null, selectedSupplierSku: null,
  identityConfidence: 1, specificationConfidence: 1, conflicts: [], missingRequirements: [], reasons: [], corroboratingSuppliers: [], groupedCandidateCount: 2, alternativeCandidateCount: 1,
  recommendedCandidateKey: null, selectedCandidateKey: null, selectedTechnicalRank: null, recommendationType: 'none', decisionReasonCodes: [], verifiedRequirementCount: 0, requiredRequirementCount: 0, priceEvidence: null,
};

/** 버전 "21" 견적서 — 부품 두 줄이 이 부품이다(자리 · 수량은 늘 같다). */
const quoted = (picks: readonly [Pick, Pick]) => (envelope: Envelope): void => {
  envelope.envelope_version = '21';
  const parts = envelope.quote.integrated.blocks.find((block) => block.block === 'PARTS');
  if (parts === undefined) throw new Error('견본 견적서에 부품 블록이 없습니다');
  const lines = picks.map((pick, index) => ({
    row_idx: index, refs: [`R${String(index)}`], nc_refs: [], name: MPNS[index], mpn: MPNS[index], manufacturer: pick.manufacturer, supplier: pick.supplier, supplier_sku: pick.sku,
    any_vendor_agreed: pick.agreed === true, spec: pick.manufacturer, mount: 'SMT', match: 'MATCHED', supply: 'TURNKEY', qty: 5, unit_price: 12, amount: 60,
  }));
  Object.assign(parts, { source_qty: 5, amount: 120, reason: null, detail: { items_total_krw: 120, management_fee_krw: 0, shipping_fee_krw: 0, lines, customer_line_count: 0 } });
};
/** 엔진의 구매 판정 — 필요한 5개를 그대로 사고 그 부품에서 추천하는 조건이다. 사내 BOM API 의 선정은 이 판정이 있는 조건만 받는다. */
const DECISION = {
  component: {
    procurement_policy_version: 'supplier-procurement-decision-v1', selection_application_policy_version: 'supplier-selection-application-v1', status: 'automatic_recommended', selection_application_state: 'automatic_selected',
    confirmation_required: false, required_quantity: 5, target_currency: 'KRW', currency_rate_snapshot_id: 'e2e', currency_rate_as_of: '2026-12-31T00:00:00+00:00', currency_rate_source: 'e2e',
  },
  offer: (offerKey: string, unitPrice: number) => ({
    procurement_policy_version: 'supplier-procurement-decision-v1', procurement_mode: 'sample', offer_key_version: 'supplier-offer-key-v2', rank_scope: 'identity_and_technical_evidence', offer_key: offerKey,
    calculation_status: 'calculated', required_quantity: 5, order_quantity: 5, applied_price_break_quantity: 1, source_unit_price: unitPrice, source_currency: 'KRW', target_currency: 'KRW', converted_unit_price: unitPrice,
    line_total: unitPrice * 5, stock_short: false, price_rank: 1, purchase_fit_rank: 1, purchasable: true, recommendation: 'none',
  }),
};
/** 제작 규격이 이것인 견적서 — STENCIL 이면 SmartSMT 는 메탈마스크 값을 PCB 금액에 넣고 메탈마스크 줄은 0원으로 보낸다(12-30 실측 #279). */
const board = (currentKind: 'Standard' | 'FPCB' | 'Stencil') => (envelope: Envelope): void => {
  envelope.envelope_version = '21';
  envelope.header.user_edits.pcb_spec_inputs.currentKind = currentKind;
  const mask = envelope.quote.lines.find((line) => line.code === 'STN-01');
  if (currentKind === 'Stencil' && mask !== undefined) mask.amount = 0;
};

describe.skipIf(!RUN)('새 견적에서 부품만 바뀌었다', () => {
  const prisma = getPrisma();
  let session: E2eSession;
  let journey: SmtJourney;
  let boards: SmtJourney;
  /** ⑬ 이 만든 유니키IC 조직 — 시험 DB 에 없을 때만 만들고 끝나면 지운다. */
  let madeOrg: bigint | null = null;

  const textOf = async (testId: string): Promise<string> => (await session.page.getByTestId(testId).innerText()).replace(/\s+/g, ' ').trim();
  const countOf = (testId: string): Promise<number> => session.page.getByTestId(testId).count();
  const openQuote = async (j: SmtJourney = journey): Promise<void> => {
    await gotoApp(session.page, `/admin/smt/quotes/${String(j.quoteRowId)}?_t=${String(Date.now())}`);
    await session.page.getByTestId('smt-review-panel').waitFor();
    await session.page.getByTestId('smt-pcb').waitFor();
  };
  const dialog = () => session.page.getByRole('alertdialog').or(session.page.getByRole('dialog'));

  /** 고객이 SmartSMT 에서 부품을 고르고 견적을 다시 요청했다 — SmartSMT 는 원본 BOM 견적부터 고친다. */
  const ask = async (picks: readonly [Pick, Pick]): Promise<void> => {
    if (journey.bomFixtureId !== 0n) await pickInSource(picks);
    await receiveSmtQuote(journey, quoted(picks));
  };
  const pickInSource = async (picks: readonly [Pick, Pick]): Promise<void> => {
    for (const [rowIdx, pick] of picks.entries()) {
      const row = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: journey.bomFixtureId, rowIdx }, select: { id: true, selectedOffer: true } })) as { id: bigint; selectedOffer: Record<string, unknown> };
      await prisma.spBomQuoteItem.update({
        where: { id: row.id },
        data: { manufacturerName: pick.manufacturer, selectedOffer: { ...row.selectedOffer, supplier: pick.supplier, supplierSku: pick.sku } },
      });
    }
  };
  /** 원본의 그 줄에 이 부품을 후보로 심는다 — SmartSMT 가 찾아 둔 다른 공급 조건이다. manual 은 BOM 의 제조사와 달라 엔진이 자동으로 고르지 않는 후보. */
  const candidateInSource = async (rowIdx: 0 | 1, pick: Pick, unitPrice: number, manual: boolean): Promise<{ itemId: bigint; candidateKey: string }> => {
    const row = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: journey.bomFixtureId, rowIdx }, select: { id: true } })) as { id: bigint };
    const [candidateKey, mpn] = [`e2e-${pick.sku}`, MPNS[rowIdx]];
    const shared = { candidateKey, technicalRank: manual ? 2 : 1, status: 'verified_exact', selectionMode: 'exact', safety: manual ? 'caution' : 'safe', autoEligible: !manual, mpn, manufacturerName: pick.manufacturer };
    await prisma.spBomQuoteCandidate.create({
      data: {
        ...shared, quoteId: journey.bomFixtureId, quoteItemId: row.id,
        payload: {
          ...shared, manualSelectable: true, description: '고객이 고른 부품', category: null, packageCode: null, lifecycleStatus: null, datasheetUrl: null, identityConfidence: 1, specificationConfidence: 1,
          conflicts: manual ? ['manufacturer_mismatch'] : [], missingRequirements: [], reasons: [], corroboratingSuppliers: [], verifiedRequirementCount: 0, requiredRequirementCount: 0, normalizedSpecs: {}, specComparisons: {}, packageComparison: null,
          offers: [{
            offerKey: `ok2:${candidateKey}`, supplier: pick.supplier, supplierSku: pick.sku, packaging: null, stock: 5000, moq: 1, orderMultiple: null, productUrl: null, leadTime: null,
            fetchedAt: '2026-12-31T00:00:00.000Z', priceBreaks: [{ qty: 1, price: unitPrice, currency: 'KRW' }],
            ...(manual ? { procurementDecision: DECISION.offer(`ok2:${candidateKey}`, unitPrice) } : {}),
          }],
          ...(manual ? { procurementDecision: DECISION.component } : {}),
        },
      },
    });
    return { itemId: row.id, candidateKey };
  };
  /** 그 후보에 고객이 직접 고른 기록까지 남긴다(엔진 판정은 없다). */
  const offerInSource = async (rowIdx: 0 | 1, pick: Pick, unitPrice: number): Promise<void> => {
    const { itemId, candidateKey } = await candidateInSource(rowIdx, pick, unitPrice, false);
    await prisma.spBomQuoteSelectionEvent.create({
      data: { quoteId: journey.bomFixtureId, quoteItemId: itemId, source: 'customer', selectedCandidateKey: candidateKey, selectedMpn: MPNS[rowIdx], selectedOfferKey: `ok2:${candidateKey}` },
    });
  };
  interface Row {
    manufacturerName: string | null;
    selectedOffer: { supplier: string };
    sourceRow: { anyVendorAgreed?: boolean };
  }
  const caseRows = async (id: bigint | null = journey.cloneId): Promise<{ makers: (string | null)[]; suppliers: string[]; agreed: boolean[] }> => {
    const rows = (await prisma.spBomQuoteItem.findMany({
      where: { quoteId: id ?? 0n },
      orderBy: { rowIdx: 'asc' },
      select: { manufacturerName: true, selectedOffer: true, sourceRow: true },
    })) as Row[];
    return {
      makers: rows.map((row) => row.manufacturerName),
      suppliers: rows.map((row) => row.selectedOffer.supplier),
      agreed: rows.map((row) => row.sourceRow.anyVendorAgreed === true),
    };
  };
  const partOf = async (kind: string, j: SmtJourney = journey) => (await smtDetail(j)).parts.find((part) => part.kind === kind);
  const stale = async (): Promise<boolean | undefined> => (await partOf('parts'))?.stale;

  beforeAll(async () => {
    session = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
    session.page.setDefaultTimeout(15_000);
    journey = await openSmtJourney({ tag: TAG, key: 'REPICK', title: `E2E-부품바뀜-${TAG}` });
    boards = await openSmtJourney({ tag: TAG, key: 'BOARD', title: `E2E-규격-${TAG}`, processes: ['pcb', 'stencil', 'smt'] });
  });

  afterAll(async () => {
    try {
      for (const j of [journey, boards]) {
        const left = await cleanupSmtJourney(j);
        expect(smtResidueTotal(left), JSON.stringify(left)).toBe(0);
      }
      if (madeOrg !== null) await prisma.spPartner.deleteMany({ where: { id: madeOrg } });
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  });

  test('① 손댄 진행 건 — 바뀐 줄을 보이고, 고르기 전에는 확정하지 못한다', async () => {
    // 첫 견적(견본의 BOM 견적이 이때 생긴다) → 고객이 두 줄을 TI 로 골라 다시 요청했다. 손대지 않은 진행 건이라 말없이 다시 만들어진다.
    await receiveSmtQuote(journey, quoted([{ ...TI, manufacturer: '' }, { ...TI, manufacturer: '' }]));
    await ask([TI, TI]);
    expect((await caseRows()).makers).toEqual(['TI', 'TI']);
    await priceSmtPcbPart(journey.A(), journey.orderId);
    await confirmSmtBomPart(journey.A(), journey.orderId, 20_000);

    // 고객이 둘째 줄을 같은 품번의 VCC 로 바꿨다.
    const kept = journey.cloneId;
    await ask([TI, VCC]);
    expect(journey.cloneId).toBe(kept);
    const refused = await saveSmtReview(journey, true);
    expect([refused.status, (refused.json as { error: string }).error]).toEqual([409, 'SMT_CASE_STALE']);

    await openQuote();
    expect(await textOf('smt-part-stale')).toBe('새 견적과 다름');
    expect(await textOf('smt-changed-parts')).toBe(`새 견적에서 부품 1줄이 바뀌었습니다 — 이 진행 건에는 아직 들어 있지 않습니다. R1 TI ${MPNS[1]} · DigiKey VCC ${MPNS[1]} · UniKeyIC`);
    expect(await textOf('smt-panel-stale')).toBe('새 견적에서 부품 1줄이 바뀌었습니다 — 「주요 내용」의 부품에서 [다시 만들기]나 [지금 부품 유지]를 골라 주세요.');
    expect((await session.page.getByTestId('smt-track-parts').innerText()).replace(/\s+/g, ' ')).toContain('새 견적과 다름 새 견적에서 부품 1줄이 바뀌었습니다 — 다시 만들기나 지금 부품 유지를 골라 주세요');
    await snap(session.page, 'smt-repicked');
    await gotoApp(session.page, `/admin/smartbom/cases/${String(kept)}?_t=${String(Date.now())}`);
    await session.page.getByTestId('smt-parent-notice').waitFor();
    expect(await textOf('smt-parent-caution')).toBe('새 견적에서 부품 1줄이 바뀌었습니다 — SMT 의뢰에서 부품을 [다시 만들기]하거나 [지금 부품 유지]를 골라 주세요. 그 전에는 견적을 확정할 수 없습니다.');
    await snap(session.page, 'smt-repicked-bom');
    expect(session.pageErrors).toEqual([]);
  });

  test('② [지금 부품 유지] — 진행 건은 그대로이고 확정 견적서에는 담당자가 바꾼 부품으로 실린다. 같은 부품의 새 견적은 또 묻지 않는다', async () => {
    const kept = journey.cloneId;
    await openQuote();
    await session.page.getByTestId('smt-part-keep').click();
    expect(await dialog().innerText()).toContain('그 1줄은 담당자가 바꾼 부품으로 고객에게 보입니다');
    await dialog().getByRole('button', { name: '지금 부품 유지' }).click();
    await session.page.getByTestId('smt-part-stale').waitFor({ state: 'detached' });
    expect(await countOf('smt-changed-parts')).toBe(0);
    expect((await smtPartRefs(journey.orderId)).get('parts')).toBe(kept);
    expect(await prisma.spBomQuote.findUnique({ where: { id: kept ?? 0n }, select: { status: true, confirmedTotal: true } })).toEqual({ status: 'answered', confirmedTotal: 20_000 });

    await confirmSmtReview(journey);
    const saved = (await prisma.spSmtReview.findUnique({ where: { quoteRefId: journey.quoteRowId }, select: { confirmedEnvelope: true } })) as { confirmedEnvelope: string };
    const confirmed = JSON.parse(saved.confirmedEnvelope) as { quote: { integrated: { blocks: { block: string; detail: { lines: { manufacturer: string; supplier: string }[] } }[] } }; staff_edits: { path: string }[] };
    expect(confirmed.quote.integrated.blocks.find((block) => block.block === 'PARTS')?.detail.lines.map((line) => [line.manufacturer, line.supplier])).toEqual([['TI', 'digikey'], ['TI', 'digikey']]);
    expect(confirmed.staff_edits.some((edit) => edit.path.includes('lines') && edit.path.endsWith('manufacturer')), JSON.stringify(confirmed.staff_edits)).toBe(true);

    // 고객이 부품은 그대로 두고 다시 요청했다 — 담당자가 이미 고른 것이라 묻지 않는다.
    await ask([TI, VCC]);
    expect([await stale(), journey.cloneId]).toEqual([false, kept]);
    // 고객이 원래 부품으로 되돌렸다 — 진행 건은 이미 그 부품이다.
    await ask([TI, TI]);
    expect([await stale(), journey.cloneId]).toEqual([false, kept]);
  });

  test('③ 「Any Vendor」 동의만 바뀐 견적 — 묻지 않고 진행 건의 표시만 맞춘다', async () => {
    const kept = journey.cloneId;
    await ask([{ ...TI, agreed: true }, TI]);
    expect([await stale(), journey.cloneId, (await caseRows()).agreed]).toEqual([false, kept, [true, false]]);
    await ask([TI, { ...TI, agreed: true }]);
    expect([await stale(), journey.cloneId, (await caseRows()).agreed]).toEqual([false, kept, [false, true]]);
    expect(await prisma.spBomQuote.findUnique({ where: { id: kept ?? 0n }, select: { status: true, confirmedTotal: true } })).toEqual({ status: 'answered', confirmedTotal: 20_000 });
    await confirmSmtReview(journey);

    // 견적서를 받을 때 잇지 못했다 — 진행 건이 앞 견적에 이어진 채이고 줄 표시도 옛것이다. 확정하면서 이으며, 그때 오른 고친 시각 때문에 거절하지 않는다.
    const part = (await prisma.spSmtPart.findFirst({ where: { kind: 'parts', refId: kept ?? 0n }, select: { id: true, quoteRefId: true } })) as { id: bigint; quoteRefId: bigint };
    const rows = (await prisma.spBomQuoteItem.findMany({ where: { quoteId: kept ?? 0n }, select: { id: true, sourceRow: true } })) as { id: bigint; sourceRow: Record<string, unknown> }[];
    await ask([{ ...TI, agreed: true }, TI]);
    await prisma.spSmtPart.update({ where: { id: part.id }, data: { quoteRefId: part.quoteRefId } });
    for (const row of rows) await prisma.spBomQuoteItem.update({ where: { id: row.id }, data: { sourceRow: row.sourceRow } });
    const confirmed = await saveSmtReview(journey, true);
    expect(confirmed.status, JSON.stringify(confirmed.json).slice(0, 300)).toBe(200);
    expect((await caseRows()).agreed).toEqual([true, false]);
  });

  test('④ [다시 만들기]는 새 부품을 가져온다 — 화면을 연 뒤 다른 담당자가 손댔으면 [지금 부품 유지]도 멈춘다', async () => {
    const old = journey.cloneId;
    await ask([UTC, TI]);
    await openQuote();
    expect(await textOf('smt-changed-parts')).toContain(`R0 TI ${MPNS[0]} · DigiKey UTC ${MPNS[0]} · Mouser`);
    // 다른 담당자가 그 진행 건을 다시 검토 중으로 되돌렸다.
    await prisma.spBomQuote.update({ where: { id: old ?? 0n }, data: { status: 'reviewing' } });
    await session.page.getByTestId('smt-part-keep').click();
    await dialog().getByRole('button', { name: '지금 부품 유지' }).click();
    await session.page.getByText('그사이 의뢰가 바뀌어 잇지 않았습니다').waitFor();
    expect(await stale()).toBe(true);
    // 고객이 그 뒤로 SmartSMT 에서 두 줄을 또 바꿨지만 다시 요청하지 않았다 — 견적서의 부품이 첫 줄은 후보에 있고 둘째 줄은 없다.
    await offerInSource(0, UTC, 15);
    await pickInSource([VCC, VCC]);
    await session.page.getByTestId('smt-part-recreate').click();
    await dialog().getByRole('button', { name: '다시 만들기' }).click();
    await session.page.getByTestId('smt-part-stale').waitFor({ state: 'detached' });
    const remade = (await smtPartRefs(journey.orderId)).get('parts') ?? 0n;
    expect(remade).not.toBe(old);
    journey.cloneId = remade;
    expect(await caseRows()).toEqual({ makers: ['UTC', 'VCC'], suppliers: ['mouser', 'unikeyic'], agreed: [false, false] });
    const made = (await prisma.spBomQuote.findUnique({
      where: { id: remade },
      select: { itemsTotal: true, adminMemo: true, items: { orderBy: { rowIdx: 'asc' }, select: { selectionSource: true, orderQty: true, lineTotalKrw: true } } },
    })) as { itemsTotal: number; adminMemo: string; items: { selectionSource: string; orderQty: number; lineTotalKrw: unknown }[] };
    expect(made.items.map((row) => [row.selectionSource, row.orderQty, Number(row.lineTotalKrw)])).toEqual([['customer', 5, 75], ['auto', 5, 600]]);
    expect(made.itemsTotal).toBe(675);
    expect(made.adminMemo).toContain('견적을 받은 뒤 원본에서 바뀐 1줄(R0)은 견적서의 부품으로 되돌렸습니다');
    expect(made.adminMemo).toContain('1줄(R1)은 견적서의 부품을 후보에서 찾지 못해 원본대로입니다');
    expect(session.pageErrors).toEqual([]);
  });

  test('⑤ 손대지 않은 진행 건은 말없이 새 부품으로 다시 만든다 — 담당자가 줄을 확인한 흔적이 있으면 묻는다', async () => {
    const first = journey.cloneId;
    await ask([VCC, TI]);
    const second = journey.cloneId;
    expect(second).not.toBe(first);
    expect([await stale(), (await caseRows()).makers]).toEqual([false, ['VCC', 'TI']]);
    expect(await prisma.spBomQuote.count({ where: { id: first ?? 0n } })).toBe(0);
    // 담당자가 [검토 시작] 전에 한 줄을 확인했다.
    const row = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: second ?? 0n, rowIdx: 0 }, select: { id: true } })) as { id: bigint };
    await prisma.spBomQuoteItemReview.create({ data: { quoteId: second ?? 0n, quoteItemId: row.id, action: 'confirmed', fingerprint: '0'.repeat(64), actorMbId: 'e2e-admin' } });
    await ask([UTC, TI]);
    expect([await stale(), journey.cloneId]).toEqual([true, second]);
  });

  test('⑥ 제작 규격 STENCIL — PCB 진행 건을 자동으로 만들지 않고 까닭을 알린다. 담당자는 만들 수 있다', async () => {
    await receiveSmtQuote(boards, board('Stencil'));
    expect([boards.specId, boards.maskSpecId === null]).toEqual([null, false]);
    await openQuote(boards);
    expect(await textOf('smt-part-reason')).toBe('제작 규격이 STENCIL 인 의뢰라 PCB 진행 건을 자동으로 만들지 않았습니다 — PCB 제작이 필요한지 고객에게 확인해 주세요');
    expect(await textOf('smt-panel-stencil-board')).toBe(
      '제작 규격이 STENCIL 인 의뢰입니다 — PCB 제작이 필요한지 고객에게 확인해 주세요. SmartSMT 는 메탈마스크 값을 PCB 금액에 넣고 메탈마스크 줄은 0원으로 보냈습니다 — 두 번 들어가지 않게 맞춰 주세요.',
    );
    await snap(session.page, 'smt-stencil-board');
    await session.page.getByTestId('smt-part-pcb').getByTestId('smt-part-create').click();
    await expect.poll(async () => (await smtPartRefs(boards.orderId)).has('pcb')).toBe(true);
    // 담당자가 만든 것은 같은 규격의 다음 견적이 와도 남는다.
    await receiveSmtQuote(boards, board('Stencil'));
    const made = boards.specId;
    expect(made).not.toBeNull();
    // 고객이 일반 PCB 로 바로잡았다 — 손대지 않은 진행 건이라 새 사양으로 다시 만든다. STENCIL 로 되돌리면 치운다.
    await receiveSmtQuote(boards, board('Standard'));
    expect(boards.specId).not.toBe(made);
    expect(boards.specId).not.toBeNull();
    await receiveSmtQuote(boards, board('Stencil'));
    expect(boards.specId).toBeNull();
    expect(session.pageErrors).toEqual([]);
  });

  test('⑦ 제작 규격 FPCB — FPCB 진행 건이 되고 일반 PCB 의 두께가 남아 있다고 알린다. [사양 수정]은 목록에 없는 두께를 알린다', async () => {
    await receiveSmtQuote(boards, board('FPCB'));
    const spec = (await prisma.spOrderSpec.findUnique({ where: { id: boards.specId ?? 0n }, select: { category: true, specJson: true } })) as { category: string; specJson: Record<string, string> };
    expect(spec.category).toBe('flexible');
    expect(spec.specJson).toMatchObject({ kindPcb: 'FPCB', material: 'POLYAMIDE', pcbThickness: '1.6' });
    await openQuote(boards);
    expect(await countOf('smt-panel-stencil-board')).toBe(0);
    expect(await textOf('smt-panel-pcb-spec')).toContain('고친 PCB 사양');

    const { page } = session;
    await gotoApp(page, `/admin/pcb/cases/${String(boards.specId)}?_t=${String(Date.now())}`);
    await page.getByTestId('smt-parent-notice').waitFor();
    expect(await textOf('smt-parent-caution')).toContain('FPCB 의뢰인데 두께가 1.6mm 입니다. SmartSMT 는 FPCB 에도 일반 PCB 의 기본값');
    await snap(page, 'smt-fpcb-case');
    const openSpec = async (): Promise<void> => {
      if ((await page.getByRole('button', { name: '사양 수정' }).count()) === 0) await page.locator('[data-spec-toggle]').click();
      await page.getByRole('button', { name: '사양 수정' }).click();
      await dialog().getByText('PCB두께').waitFor();
    };
    const thickness = () => dialog().locator('xpath=(.//span[starts-with(normalize-space(.), "PCB두께")]/following::input)[1]');
    await openSpec();
    // 지금 값을 그대로 두면 말하지 않는다. 목록에 없는 값을 적으면 알리고, 목록의 값이면 거둔다.
    expect(await countOf('spec-smt-thickness')).toBe(0);
    await thickness().fill('0.3');
    expect(await textOf('spec-smt-thickness')).toContain('이 제작 규격의 목록에 없는 두께(0.3mm)입니다');
    await snap(page, 'smt-fpcb-spec');
    await thickness().fill('0.13');
    await page.getByTestId('spec-smt-thickness').waitFor({ state: 'detached' });
    await dialog().getByRole('button', { name: '저장하고 재견적' }).click();
    await dialog().getByText('사양을 수정했습니다').waitFor();
    await dialog().getByRole('button', { name: '닫기' }).first().click();
    await expect.poll(() => countOf('smt-parent-caution')).toBe(0);
    expect(((await prisma.spOrderSpec.findUnique({ where: { id: boards.specId ?? 0n }, select: { specJson: true } })) as { specJson: Record<string, string> }).specJson.pcbThickness).toBe('0.13');
    expect(session.pageErrors).toEqual([]);
  });

  test('⑧ 줄의 수량이 그대로여도 고객이 한 세트 수량을 고쳤으면 다시 만들어야 한다 — 원래 수량으로 되돌려 적은 것은 다르지 않다', async () => {
    await prisma.spBomQuoteItemReview.deleteMany({ where: { quoteId: journey.cloneId ?? 0n } });
    await ask([UTC, TI]);
    await confirmSmtBomPart(journey.A(), journey.orderId, 20_000);
    const touched = journey.cloneId;
    const { id } = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: journey.bomFixtureId, rowIdx: 0 }, select: { id: true } })) as { id: bigint };
    const askPerSet = (perSet: number): Promise<void> =>
      receiveSmtQuote(journey, (envelope: Envelope) => {
        quoted([UTC, TI])(envelope);
        envelope.header.user_edits.parts_qty_overrides = { [String(id)]: perSet };
      });
    await askPerSet(1);
    expect([await stale(), journey.cloneId], '원본의 수량 그대로').toEqual([false, touched]);
    await askPerSet(2);
    expect([await stale(), journey.cloneId]).toEqual([true, touched]);
    await openQuote();
    expect(await textOf('smt-panel-stale')).toContain('부품 구매 진행 건이 지금 견적과 다릅니다');
    expect([await countOf('smt-part-keep'), await countOf('smt-changed-parts'), await countOf('smt-part-recreate')]).toEqual([0, 0, 1]);
    await session.page.getByTestId('smt-part-recreate').click();
    await dialog().getByRole('button', { name: '다시 만들기' }).click();
    await session.page.getByTestId('smt-part-stale').waitFor({ state: 'detached' });
    journey.cloneId = (await smtPartRefs(journey.orderId)).get('parts') ?? null;
    const rows = (await prisma.spBomQuoteItem.findMany({ where: { quoteId: journey.cloneId ?? 0n }, orderBy: { rowIdx: 'asc' }, select: { bomQty: true } })) as { bomQty: number }[];
    expect(rows.map((row) => row.bomQty)).toEqual([2, 1]);
  });

  test('⑨ 제작 규격 STENCIL — 받은 PCB 금액을 그대로 둔 채 메탈마스크 공급가까지 들어가면 확정하지 못한다. PCB 금액을 정하면 된다', async () => {
    await receiveSmtQuote(boards, board('Stencil'));
    expect(boards.specId).toBeNull();
    await openQuote(boards);
    expect(await textOf('smt-panel-stencil-board')).toContain('제작 규격이 STENCIL 인 의뢰입니다');
    await quoteMaskByPartner(boards, { supply: 80_000 });
    const refused = await saveSmtReview(boards, true);
    expect([refused.status, (refused.json as { error: string }).error]).toEqual([409, 'STENCIL_TWICE']);
    // 받은 것과 똑같은 금액을 직접 넣은 것은 정한 것이 아니다.
    const received = Number(/메탈마스크 값 ([\d,]+)원을/.exec((refused.json as { message: string }).message)?.[1]?.replaceAll(',', ''));
    const same = await saveSmtReview(boards, true, { blockAmounts: { PCB: received } });
    expect([received > 0, same.status, (same.json as { error: string }).error]).toEqual([true, 409, 'STENCIL_TWICE']);

    await openQuote(boards);
    expect(await textOf('smt-panel-stencil-board')).toMatch(/^메탈마스크 금액이 두 번 들어갑니다 — .* PCB 금액으로 보냈는데, 메탈마스크 줄에도 80,000원이 들어 있습니다\. PCB 를 만들지 않으면 PCB 금액을 0원으로 넣고, PCB 도 만들면 PCB 진행 건에서 가격을 확정해 주세요\.$/);
    expect(await session.page.getByTestId('smt-panel-confirm').getAttribute('title')).toContain('메탈마스크 금액이 두 번 들어갑니다');
    expect(await session.page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    await snap(session.page, 'smt-stencil-twice');
    await confirmSmtReview(boards, { blockAmounts: { PCB: 0 } });
    await openQuote(boards);
    expect(await countOf('smt-panel-stencil-board')).toBe(0);
    expect(session.pageErrors).toEqual([]);
  });

  test('⑩ 진행 건 없는 PCB — 주문된 뒤 담당자가 입고를 적으면 할 일에서 빠지고 생산이 사유 없이 열린다', async () => {
    const { page } = session;
    await orderSmtByFixture(boards, `E2E SMT BOARD ${TAG}`);
    expect(await smtAssembly(boards)).toMatchObject({ materialsReady: false, waiting: ['pcb', 'stencil'], waitingSupplied: ['parts'] });
    expect((await smtAssembly(boards)).supplied[0]).toMatchObject({ kind: 'pcb', reason: 'in_house', status: 'waiting', tracked: false, waivable: true });
    expect((await smtCustomerProgress(boards))[0]?.label).toContain('PCB 준비 중');

    // 「발주·EQ」 — 왜 진행 건이 없는지와 할 수 있는 일을 보인다.
    const openView = async (view: 'po' | 'logistics', table: string): Promise<void> => {
      await gotoApp(page, `/admin/smt/quotes/${String(boards.quoteRowId)}?view=${view}&_t=${String(Date.now())}`);
      await page.getByTestId(table).waitFor();
    };
    const poLine = () => page.getByTestId('smt-po-line-pcb');
    await openView('po', 'smt-po-table');
    expect(await poLine().getByTestId('smt-po-line-state').innerText()).toBe('진행 건 없음');
    expect(await poLine().getByTestId('smt-po-line-partner').innerText()).toContain('제작 규격이 STENCIL 인 의뢰라 PCB 진행 건을 자동으로 만들지 않았습니다');
    for (const control of ['smt-po-line-waive', 'smt-po-line-create']) expect(await poLine().getByTestId(control).count(), control).toBe(1);
    await snap(page, 'smt-stencil-po');
    await poLine().getByTestId('smt-po-line-to-receive').click();

    // 「선적·입고」 — 고객이 보낸 PCB 가 왔다.
    const logiLine = () => page.getByTestId('smt-logi-line-pcb-order');
    await logiLine().waitFor();
    expect(await logiLine().getByTestId('smt-logi-line-state').innerText()).toBe('입고 대기');
    await logiLine().getByTestId('smt-logi-line-receive').click();
    expect(await dialog().innerText()).toContain('진행 건 없이 들인 PCB 가 들어왔을 때 적어 주세요');
    await dialog().getByRole('textbox').fill('고객이 보낸 PCB 5장 도착');
    await dialog().getByRole('button', { name: '입고 확인' }).click();
    await expect.poll(() => logiLine().getByTestId('smt-logi-line-state').innerText()).toBe('입고 완료');
    expect(await logiLine().getByTestId('smt-logi-line-sender').innerText()).toBe('진행 건 없이 입고');
    expect(await logiLine().getByTestId('smt-logi-line-note').innerText()).toBe('고객이 보낸 PCB 5장 도착');
    await snap(page, 'smt-stencil-received');
    await openView('po', 'smt-po-table');
    expect(await poLine().getByTestId('smt-po-line-state').innerText()).toBe('입고 완료');
    expect(await poLine().getByTestId('smt-po-line-create').count()).toBe(0);
    expect(await partOf('pcb', boards)).toMatchObject({ refId: null, creatable: false, blockReason: 'SETTLED' });
    const made = await api(boards.A(), 'POST', `/api/admin/smt/orders/${String(boards.orderRowId)}/parts`, { kind: 'pcb' });
    expect([made.status, (made.json as { error: string }).error]).toEqual([409, 'SETTLED']);

    // 되돌리면 다시 대기 — 받지 않음은 사유가 있어야 한다.
    expect((await recordSmtSupplied(boards, 'pcb', 'undone')).status).toBe(200);
    expect(await partOf('pcb', boards)).toMatchObject({ creatable: true });
    expect((await recordSmtSupplied(boards, 'pcb', 'waived')).json).toMatchObject({ error: 'NOTE_REQUIRED' });
    expect((await recordSmtSupplied(boards, 'pcb', 'waived', '메탈마스크만 만드는 의뢰입니다')).status).toBe(200);
    expect(await smtAssembly(boards)).toMatchObject({ waiting: ['stencil'], materialsReady: false });
    await fulfillMaskPart(boards);
    expect((await recordSmtSupplied(boards, 'parts', 'received')).status).toBe(200);
    expect(await smtAssembly(boards)).toMatchObject({ waiting: [], waitingSupplied: [], materialsReady: true, arrived: 3, materialTotal: 3 });
    // 생산 — 사유로 넘길 것이 없다. 남은 것은 작업지시서 확인이다.
    expect((await moveSmtAssembly(boards, 'kitting')).json).toMatchObject({ error: 'CHECK_INCOMPLETE' });
    expect(session.pageErrors).toEqual([]);
  });

  test('⑪ 견적서의 부품을 찾지 못한 줄 — 일괄 확인에 들어가지 않고, 그 줄을 확인해야 BOM 을 확정한다. 상품번호만 바뀐 줄은 번호를 보인다', async () => {
    const { page } = session;
    // 고객이 견적을 요청한 뒤 원본을 또 바꿨다 — 견적서의 첫 줄(UTC)은 후보에 있고 둘째 줄(TI)은 없다. 손대지 않은 진행 건이라 말없이 다시 만든다.
    await pickInSource([VCC, VCC]);
    await receiveSmtQuote(journey, quoted([UTC, TI]));
    const id = journey.cloneId ?? 0n;
    expect((await caseRows(id)).makers).toEqual(['UTC', 'VCC']);
    // 다른 까닭으로 확인할 줄도 하나 있다(금액 없음).
    const first = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: id, rowIdx: 0 }, select: { id: true } })) as { id: bigint };
    await prisma.spBomQuoteItem.update({ where: { id: first.id }, data: { lineTotalKrw: null } });
    const at = `/api/admin/bom-quotes/${String(id)}`;
    expect((await api(journey.A(), 'PATCH', at, { status: 'reviewing' })).status).toBe(200);
    const complete = () => api(journey.A(), 'POST', `${at}/complete`, { confirmedTotal: 20_000, sendEmail: false });
    const detail = async () =>
      (await api(journey.A(), 'GET', at)).json.data as { updatedAt: string; items: { id: string; adminReview: { required: boolean; completed: boolean } }[] };

    await gotoApp(page, `/admin/smartbom/cases/${String(id)}?_t=${String(Date.now())}`);
    await page.getByTestId('bom-quoted-part-missing').waitFor();
    expect(await textOf('bom-quoted-part-missing')).toContain('견적서의 부품을 후보에서 찾지 못해 다른 부품으로 둔 품목이 1건 있습니다');
    expect(await textOf('bom-item-quoted-part')).toBe(`견적서: TI ${MPNS[1]} · DigiKey 지금: VCC ${MPNS[1]} · UniKeyIC`);
    await snap(page, 'smt-quoted-part-missing');

    const before = await detail();
    expect(before.items.map((item) => item.adminReview.required)).toEqual([true, true]);
    const both = await api(journey.A(), 'PUT', `${at}/item-reviews`, { itemIds: before.items.map((item) => item.id), completed: true, expectedQuoteUpdatedAt: before.updatedAt });
    expect([both.status, (both.json as { error: string }).error]).toEqual([409, 'INDIVIDUAL_REVIEW_REQUIRED']);
    await page.getByRole('button', { name: '표시된 1건 확인 완료' }).click();
    await page.getByRole('button', { name: /표시된 \d+건 확인 완료/ }).waitFor({ state: 'detached' });
    expect((await detail()).items.map((item) => item.adminReview.completed)).toEqual([true, false]);
    const early = await complete();
    expect([early.status, (early.json as { error: string }).error]).toEqual([409, 'BOM_ITEM_REVIEW_REQUIRED']);
    // 이전 화면도 같다 — 그 줄만 남으면 일괄 확인 단추가 없고, 견적서의 부품과 지금 부품을 보인다.
    await gotoApp(page, `/admin/legacy/smartbom/cases/${String(id)}?_t=${String(Date.now())}`);
    await page.getByTestId('bom-quoted-part-missing').waitFor();
    expect(await textOf('bom-quoted-part-missing')).toContain('다른 부품으로 둔 품목이 1건 있습니다');
    expect(await textOf('bom-item-quoted-part')).toBe(`견적서: TI ${MPNS[1]} · DigiKey 지금: VCC ${MPNS[1]} · UniKeyIC`);
    expect(await page.getByRole('button', { name: /표시된 \d+건 확인 완료/ }).count()).toBe(0);
    expect(await page.getByRole('button', { name: '확인 완료', exact: true }).count()).toBe(1);
    await snap(page, 'smt-quoted-part-missing-old');
    await gotoApp(page, `/admin/smartbom/cases/${String(id)}?_t=${String(Date.now())}`);
    await page.getByTestId('bom-quoted-part-missing').waitFor();
    await page.getByRole('button', { name: '확인 완료', exact: true }).click();
    await page.getByTestId('bom-quoted-part-missing').waitFor({ state: 'detached' });
    expect((await complete()).status).toBe(200);

    // 고객이 둘째 줄을 같은 판매처의 다른 상품번호(포장 단위)로 바꿨다. 유지하면 담당자가 정한 것이라 「찾지 못한 부품」 표시도 떨어진다.
    await receiveSmtQuote(journey, quoted([UTC, { ...VCC, sku: 'VCC-2' }]));
    expect([await stale(), journey.cloneId]).toEqual([true, id]);
    await openQuote();
    expect(await textOf('smt-changed-parts')).toContain(`R1 VCC ${MPNS[1]} · UniKeyIC VCC-1 VCC ${MPNS[1]} · UniKeyIC VCC-2`);
    await snap(page, 'smt-changed-sku');
    await page.getByTestId('smt-part-keep').click();
    await dialog().getByRole('button', { name: '지금 부품 유지' }).click();
    await page.getByTestId('smt-part-stale').waitFor({ state: 'detached' });
    const kept = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: id, rowIdx: 1 }, select: { sourceRow: true } })) as { sourceRow: Record<string, unknown> };
    expect('quotedPart' in kept.sourceRow).toBe(false);
    expect(session.pageErrors).toEqual([]);
  });

  test('⑫ 고객이 고른 부품을 사람이 확인해야 하는 줄 — 「Any Vendor」 동의가 없어도 한 줄씩 확인하고, SMT 상세도 확인할 줄로 센다', async () => {
    const { page } = session;
    // BOM 의 둘째 줄에는 TI 라고 적혀 있다. 고객이 「Any Vendor」를 켰다 끄면 SmartSMT 는 같은 품번의 가장 싼 후보를 다시 고른다 — 사내 BOM API 로 고르고, 동의 표시 없이 보낸다.
    const { itemId, candidateKey } = await candidateInSource(1, HJKE, 80, true);
    const source = (await prisma.spBomQuoteItem.findUnique({ where: { id: itemId }, select: { sourceRow: true } })) as { sourceRow: Record<string, unknown> };
    await prisma.spBomQuoteItem.update({ where: { id: itemId }, data: { matchEvidence: EVIDENCE, sourceRow: { ...source.sourceRow, inputManufacturer: 'TI' } } });
    const picked = await api(null, 'POST', `/api/svc/bom/quotes/${String(journey.bomFixtureId)}/items/${String(itemId)}/selection`, { candidateKey, offerKey: null });
    expect(picked.status, JSON.stringify(picked.json)).toBe(200);
    // 고객이 보는 견적에는 이 표시가 없다 — 관리자 화면의 것이다.
    expect(JSON.stringify(picked.json)).not.toContain('customerPickUnchecked');
    await receiveSmtQuote(journey, quoted([UTC, HJKE]));

    // SMT 상세 — 부품 줄에 「확인 1」이 뜨고, 부품 품목 확인에서도 한 줄씩만 확인한다.
    await openQuote();
    expect(await textOf('smt-parts-card-warn')).toBe('확인 1');
    await page.getByTestId('smt-parts-card-open').click();
    await page.getByTestId('smt-parts-review-open').click();
    const review = page.getByTestId('smt-parts-review');
    await review.getByTestId('bom-unchecked-pick').waitFor();
    expect(await textOf('bom-unchecked-pick')).toContain('고객이 고른 부품 가운데 사람이 확인해야 하는 품목이 1건 있습니다');
    expect(await textOf('bom-item-bom-maker')).toBe('BOM 에 적힌 제조사: TI');
    expect(await review.getByRole('button', { name: /표시된 \d+건 확인 완료/ }).count()).toBe(0);
    await snap(page, 'smt-unchecked-pick-source');

    // 부품 진행 건을 새 견적으로 다시 만든다.
    await page.getByTestId('smt-part-recreate').click();
    await dialog().getByRole('button', { name: '다시 만들기' }).click();
    await page.getByTestId('smt-part-stale').waitFor({ state: 'detached' });
    const id = (await smtPartRefs(journey.orderId)).get('parts') ?? 0n;
    journey.cloneId = id;
    expect(await caseRows(id)).toEqual({ makers: ['UTC', 'HJKE'], suppliers: ['mouser', 'unikeyic'], agreed: [false, false] });
    // 고객이 고른 것으로 온다 — 자동 선정이 아니라서 전에는 묻지 않고 지나갔다.
    expect(await prisma.spBomQuoteItem.findFirst({ where: { quoteId: id, rowIdx: 1 }, select: { selectionSource: true, matchStatus: true, selectedCandidateKey: true } }))
      .toEqual({ selectionSource: 'customer', matchStatus: 'manual', selectedCandidateKey: candidateKey });
    const first = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: id, rowIdx: 0 }, select: { id: true } })) as { id: bigint };
    await prisma.spBomQuoteItem.update({ where: { id: first.id }, data: { lineTotalKrw: null } });
    const at = `/api/admin/bom-quotes/${String(id)}`;
    expect((await api(journey.A(), 'PATCH', at, { status: 'reviewing' })).status).toBe(200);
    const complete = () => api(journey.A(), 'POST', `${at}/complete`, { confirmedTotal: 20_000, sendEmail: false });
    const detail = async () =>
      (await api(journey.A(), 'GET', at)).json.data as { updatedAt: string; items: { id: string; customerPickUnchecked?: boolean; adminReview: { required: boolean; completed: boolean } }[] };
    const before = await detail();
    expect(before.items.map((item) => [item.customerPickUnchecked === true, item.adminReview.required])).toEqual([[false, true], [true, true]]);
    const both = await api(journey.A(), 'PUT', `${at}/item-reviews`, { itemIds: before.items.map((item) => item.id), completed: true, expectedQuoteUpdatedAt: before.updatedAt });
    expect([both.status, (both.json as { error: string }).error]).toEqual([409, 'INDIVIDUAL_REVIEW_REQUIRED']);

    // BOM 진행 건 — 일괄 확인은 금액 없는 줄만 확인하고, 남은 줄이 확정을 막는다. 이전 화면도 같다.
    await gotoApp(page, `/admin/smartbom/cases/${String(id)}?_t=${String(Date.now())}`);
    await page.getByTestId('bom-unchecked-pick').waitFor();
    expect(await textOf('bom-item-bom-maker')).toBe('BOM 에 적힌 제조사: TI');
    expect(await page.getByTestId('bom-quoted-part-missing').count()).toBe(0);
    await snap(page, 'smt-unchecked-pick');
    // 화면을 연 사이 고객이 부품은 그대로 두고 「Any Vendor」 동의만 켜서 다시 요청했다 — 바뀐 것을 보지 못한 확인은 받지 않고, 지금 상태를 다시 읽어 보인다.
    await receiveSmtQuote(journey, quoted([UTC, { ...HJKE, agreed: true }]));
    expect([(await smtPartRefs(journey.orderId)).get('parts'), (await caseRows(id)).agreed]).toEqual([id, [false, true]]);
    const secondRow = page.getByTestId(`bom-item-${before.items[1]?.id ?? ''}`);
    expect(await secondRow.innerText()).not.toContain('Any Vendor');
    await page.getByRole('button', { name: '표시된 1건 확인 완료' }).click();
    await page.getByText('견적 내용이 변경되었습니다').waitFor();
    await secondRow.getByText('Any Vendor 일괄 변경 확인').waitFor();
    expect((await detail()).items.map((item) => item.adminReview.completed)).toEqual([false, false]);
    await page.getByRole('button', { name: '표시된 1건 확인 완료' }).click();
    await page.getByRole('button', { name: /표시된 \d+건 확인 완료/ }).waitFor({ state: 'detached' });
    expect((await detail()).items.map((item) => item.adminReview.completed)).toEqual([true, false]);
    const early = await complete();
    expect([early.status, (early.json as { error: string }).error]).toEqual([409, 'BOM_ITEM_REVIEW_REQUIRED']);
    await gotoApp(page, `/admin/legacy/smartbom/cases/${String(id)}?_t=${String(Date.now())}`);
    await page.getByTestId('bom-unchecked-pick').waitFor();
    expect(await textOf('bom-unchecked-pick')).toContain('품목이 1건 있습니다');
    expect(await textOf('bom-item-bom-maker')).toBe('BOM 에 적힌 제조사: TI');
    expect(await page.getByRole('button', { name: /표시된 \d+건 확인 완료/ }).count()).toBe(0);
    await snap(page, 'smt-unchecked-pick-old');
    await receiveSmtQuote(journey, quoted([UTC, HJKE]));
    await page.getByRole('button', { name: '확인 완료', exact: true }).click();
    await page.getByText('견적 내용이 변경되었습니다').waitFor();
    expect((await detail()).items.map((item) => item.adminReview.completed)).toEqual([true, false]);
    await page.getByRole('button', { name: '확인 완료', exact: true }).click();
    await page.getByTestId('bom-unchecked-pick').waitFor({ state: 'detached' });
    expect((await complete()).status).toBe(200);

    // 담당자가 SMT 상세의 원본에서 부품을 직접 고르면 그 줄은 묻지 않는다.
    const sourceAt = `/api/admin/bom-quotes/${String(journey.bomFixtureId)}`;
    const { updatedAt } = (await api(journey.A(), 'GET', sourceAt)).json.data as { updatedAt: string };
    const chosen = await api(journey.A(), 'POST', `${sourceAt}/items/${String(itemId)}/selection`, { kind: 'candidate', candidateKey, offerKey: null, expectedQuoteUpdatedAt: updatedAt });
    expect(chosen.status, JSON.stringify(chosen.json).slice(0, 300)).toBe(200);
    await openQuote();
    expect(await countOf('smt-parts-card-warn')).toBe(0);
    expect(session.pageErrors).toEqual([]);
  });

  test('⑬ 확인이 남은 줄이 든 구매처에는 발주하지 못한다 — 회신하고 결제한 뒤에도 확인만 하면 낼 수 있다', async () => {
    const { page } = session;
    const id = journey.cloneId ?? 0n;
    const at = `/api/admin/bom-quotes/${String(id)}`;
    // 발주서만 내는 공급사로 본다 — 마우저 · 디지키는 발주서를 내면 실제 카트에 담는다.
    const found = (await prisma.spPartner.findUnique({ where: { supplierCode: 'unikeyic' }, select: { id: true } })) as { id: bigint } | null;
    if (found === null) {
      const made = await prisma.spPartner.create({ data: { type: 'supplier', name: `E2E-유니키-${TAG}`, supplierCode: 'unikeyic', country: 'HK', capabilities: [], status: 'approved' }, select: { id: true } });
      madeOrg = made.id as bigint;
    }
    const orgId = Number(found?.id ?? madeOrg);
    await confirmSmtReview(journey);
    await orderSmtByFixture(journey, `E2E-발주-${TAG}`);
    const quoteOf = async () =>
      (await prisma.spBomQuote.findUnique({ where: { id }, select: { status: true, confirmedTotal: true, itemsTotal: true, answeredAt: true } })) as Record<string, unknown>;
    const answered = await quoteOf();
    expect(answered.status).toBe('answered');
    const row = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: id, rowIdx: 1 }, select: { id: true } })) as { id: bigint };
    const openCase = async (legacy = false): Promise<void> => {
      await gotoApp(page, `/admin/${legacy ? 'legacy/' : ''}smartbom/cases/${String(id)}?_t=${String(Date.now())}`);
      await page.getByText(MPNS[1]).first().waitFor();
    };
    const group = () => page.getByTestId(`bom-po-group-${String(orgId)}`);

    // 회신하고 결제까지 끝난 진행 건 — 담당자가 확인을 되돌리면 그 구매처의 발주가 막힌다. 상태 · 금액은 그대로다.
    await openCase();
    await page.getByTestId(`bom-item-${String(row.id)}`).getByRole('button', { name: '재검토', exact: true }).click();
    await page.getByTestId('bom-unchecked-pick').waitFor();
    expect(await quoteOf()).toEqual(answered);
    await page.getByRole('button', { name: '발주서 생성' }).click();
    await group().waitFor();
    expect((await group().innerText()).replace(/\s+/g, ' ')).toContain('확인 남음 1건');
    expect(await textOf('bom-po-held')).toBe(`담당자 확인이 남은 품목 — R1 ${MPNS[1]}. 「관리자 품목 확인」에서 확인하면 발주할 수 있습니다.`);
    // 고를 수 없는 구매처가 미리 골라져 있으면 다른 구매처까지 409 로 막힌다.
    expect([await group().getByRole('checkbox').isDisabled(), await group().getByRole('checkbox').isChecked()]).toEqual([true, false]);
    await snap(page, 'smt-po-held');
    const issue = () => issueBomPosFromPreview(journey.A(), `${at}/pos`, { partnerIds: [orgId] });
    const held = await issue();
    expect([held.status, (held.json as { error: string }).error]).toEqual([409, 'ITEM_REVIEW_PENDING']);
    expect((held.json as { message: string }).message).toContain(`(R1 ${MPNS[1]})`);
    expect(await prisma.spBomPo.count({ where: { quoteId: id } })).toBe(0);

    // 확인만 하면 발주할 수 있다 — 회신한 진행 건의 확인은 이전 화면에서도 된다(SMT 부품의 발주는 새 화면에서만 낸다).
    await openCase(true);
    await page.getByTestId('bom-unchecked-pick').waitFor();
    await page.getByRole('button', { name: '확인 완료', exact: true }).click();
    await page.getByTestId('bom-unchecked-pick').waitFor({ state: 'detached' });
    expect(await quoteOf()).toEqual(answered);
    await openCase();
    await page.getByRole('button', { name: '발주서 생성' }).click();
    await group().waitFor();
    expect(await group().getByTestId('bom-po-held').count()).toBe(0);
    const picked = async () => Number(/\((\d+)곳\)/.exec(await page.getByRole('button', { name: /발주서 발행/ }).innerText())?.[1] ?? -1);
    const state = async () => [await group().getByRole('checkbox').isDisabled(), await group().getByRole('checkbox').isChecked(), await picked()];
    const all = await picked();
    expect(await state()).toEqual([false, true, all]);
    // 창을 연 사이 다른 담당자가 확인을 되돌렸다. 다른 창을 보다 돌아오면 화면이 다시 읽는다 — 보류된 구매처는 고른 것에서 빠진다. 남아 있으면 풀 수도 없고,
    // 함께 고른 구매처까지 거절된다. 다시 확인되면 고를 수 있지만 저절로 고르지는 않는다.
    const review = async (completed: boolean, refocus = true): Promise<void> => {
      const { updatedAt } = (await api(journey.A(), 'GET', at)).json.data as { updatedAt: string };
      const saved = await api(journey.A(), 'PUT', `${at}/item-reviews`, { itemIds: [String(row.id)], completed, expectedQuoteUpdatedAt: updatedAt });
      expect(saved.status, JSON.stringify(saved.json).slice(0, 300)).toBe(200);
      if (refocus) await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    };
    await review(false);
    await page.getByTestId('bom-po-held').waitFor();
    expect(await state()).toEqual([true, false, all - 1]);
    await review(true);
    await page.getByTestId('bom-po-held').waitFor({ state: 'detached' });
    expect(await state()).toEqual([false, false, all - 1]);
    await group().getByRole('checkbox').click();
    expect(await state()).toEqual([false, true, all]);

    // 창을 전환하지 않아 서버가 먼저 변경을 알린다. 발행 POST만 가로채고, 상세와 발주서는 시험 DB에서 다시 읽는다.
    const memo = page.locator('#next-po-create-memo');
    await memo.fill('충돌 후에도 유지할 메모');
    const conflict = async (error: string): Promise<void> => {
      const url = `**${at}/pos`;
      let attempts = 0;
      await page.route(url, async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        attempts += 1;
        await route.fulfill({ status: 409, json: { error, message: error } });
      });
      try {
        const refreshed = (path: string) => page.waitForResponse(
          (res) => res.request().method() === 'GET' && res.url().endsWith(path) && res.ok(),
        );
        await Promise.all([
          refreshed(at), refreshed(`${at}/rfqs`), refreshed(`${at}/pos`),
          page.getByRole('button', { name: /발주서 발행/ }).click(),
        ]);
        await page.getByText(error, { exact: true }).waitFor();
        expect(attempts).toBe(1);
        expect(await memo.inputValue()).toBe('충돌 후에도 유지할 메모');
      } finally {
        await page.unroute(url);
      }
    };
    await review(false, false);
    await conflict('ITEM_REVIEW_PENDING');
    expect(await state()).toEqual([true, false, all - 1]);
    await review(true);
    await page.getByTestId('bom-po-held').waitFor({ state: 'detached' });
    await group().getByRole('checkbox').click();
    await conflict('STALE_QUOTE');
    await conflict('NO_ELIGIBLE_ROWS');
    expect(await state()).toEqual([false, true, all]);

    // 다른 담당자가 이 구매처의 발주를 먼저 마친 경우도 선택에서 빠진다.
    const issued = await issue();
    expect(issued.status, JSON.stringify(issued.json).slice(0, 300)).toBe(200);
    await conflict('ALREADY_ISSUED');
    expect(await state()).toEqual([true, false, all - 1]);
    expect(await prisma.spBomPo.count({ where: { quoteId: id, partnerId: BigInt(orgId) } })).toBe(1);
    expect(session.pageErrors).toEqual([]);
  });
});
