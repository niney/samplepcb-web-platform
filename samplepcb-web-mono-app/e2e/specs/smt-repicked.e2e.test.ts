// 새 견적에서 부품만 바뀌었을 때 · 제작 규격이 STENCIL · FPCB 로 온 의뢰 (docs/SMARTSMT_INTEGRATION.md §34)
//
// 12-30 까지는 부품 진행 건이 새 견적과 같은지를 품명으로만 견주었다. 고객이 같은 품번의 다른 제조사 · 판매처를 고르면 진행 건에는 옛 부품이 남고,
// 확정하면 고객이 고른 것이 옛 부품으로 되돌아갔다(서버 실측 U15). 무엇을 지키는가:
//   ① 손댄 진행 건 — 바뀐 줄을 보이고, [다시 만들기]나 [지금 부품 유지]를 고르기 전에는 확정하지 못한다. BOM 진행 건도 알린다
//   ② [지금 부품 유지] — 진행 건(확정가까지)은 그대로이고, 확정 견적서에는 담당자가 바꾼 부품으로 실린다. 같은 부품으로 다시 온 견적은 또 묻지 않는다
//   ③ 「Any Vendor」 동의만 바뀐 견적 — 묻지 않고 진행 건의 표시만 맞춘다
//   ④ [다시 만들기] — **받은 견적서의** 부품으로 만든다: 고객이 그 뒤로 원본 BOM 에서 바꾼 것은 다시 요청하기 전까지 들어오지 않는다. 화면을 연 뒤 다른
//      담당자가 손댔으면 [지금 부품 유지]도 멈춘다
//   ⑤ 손대지 않은 진행 건은 말없이 새 부품으로 다시 만든다 — 담당자가 줄을 확인한 흔적이 있으면 손댄 것이다
//   ⑥ 제작 규격 STENCIL — PCB 진행 건을 자동으로 만들지 않고 까닭을 알린다. 담당자는 만들 수 있다
//   ⑦ 제작 규격 FPCB — PCB 진행 건이 FPCB 로 만들어지고, 일반 PCB 의 두께가 남아 있다고 알린다. [사양 수정]은 목록에 없는 두께를 알린다
//   ⑧ 줄의 수량(주문 수량)이 그대로여도 고객이 한 세트 수량을 고쳤으면 다시 만들어야 한다 — 원래 수량으로 되돌려 적은 것은 다르지 않다
//   ⑨ 제작 규격 STENCIL — 받은 PCB 금액을 그대로 둔 채 메탈마스크 공급가까지 들어가면 확정하지 못한다. PCB 금액을 정하면 된다
//   ⑩ 진행 건 없는 PCB — 주문된 뒤 담당자가 입고를 적는다. 적으면 할 일에서 빠지고 생산이 사유 없이 열린다
//   ⑪ 견적서의 부품을 후보에서 찾지 못한 줄 — 일괄 확인에 들어가지 않고, 그 줄을 확인해야 BOM 을 확정한다. 상품번호만 바뀐 줄은 번호를 보인다
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-repicked
// 사전: API(3333) · 웹(5173) · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 협력1 조직 · e2e 고객 계정
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  api,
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
  /** 원본의 그 줄에 이 부품을 후보로 심고, 고객이 직접 고른 기록을 남긴다 — SmartSMT 가 찾아 둔 다른 공급 조건이다(엔진 판정은 없다). */
  const offerInSource = async (rowIdx: 0 | 1, pick: Pick, unitPrice: number): Promise<void> => {
    const row = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: journey.bomFixtureId, rowIdx }, select: { id: true } })) as { id: bigint };
    const [candidateKey, mpn] = [`e2e-${pick.sku}`, MPNS[rowIdx]];
    const shared = { candidateKey, technicalRank: 1, status: 'verified_exact', selectionMode: 'exact', safety: 'safe', autoEligible: true, mpn, manufacturerName: pick.manufacturer };
    await prisma.spBomQuoteCandidate.create({
      data: {
        ...shared, quoteId: journey.bomFixtureId, quoteItemId: row.id,
        payload: {
          ...shared, manualSelectable: true, description: '고객이 고른 부품', category: null, packageCode: null, lifecycleStatus: null, datasheetUrl: null, identityConfidence: 1, specificationConfidence: 1,
          conflicts: [], missingRequirements: [], reasons: [], corroboratingSuppliers: [], verifiedRequirementCount: 0, requiredRequirementCount: 0, normalizedSpecs: {}, specComparisons: {}, packageComparison: null,
          offers: [{
            offerKey: `ok2:${candidateKey}`, supplier: pick.supplier, supplierSku: pick.sku, packaging: null, stock: 5000, moq: 1, orderMultiple: null, productUrl: null, leadTime: null,
            fetchedAt: '2026-12-31T00:00:00.000Z', priceBreaks: [{ qty: 1, price: unitPrice, currency: 'KRW' }],
          }],
        },
      },
    });
    await prisma.spBomQuoteSelectionEvent.create({
      data: { quoteId: journey.bomFixtureId, quoteItemId: row.id, source: 'customer', selectedCandidateKey: candidateKey, selectedMpn: mpn, selectedOfferKey: `ok2:${candidateKey}` },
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
});
