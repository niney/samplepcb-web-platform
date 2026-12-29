// 담당자가 놓치기 쉬운 견적서의 값을 관리자 화면이 알린다 (docs/SMARTSMT_INTEGRATION.md §31)
//
// 버전 "20" 견적서가 실어 온 것 가운데, 모르고 확정하면 금액이나 부품이 틀리는 것들이다. 막지는 않는다 — 알리기만 한다.
// 무엇을 지키는가:
//   ① 급행 PCB 제작기간 — SmartSMT 의 PCB 금액은 급행이어도 표준 가격이다. 「고객 요청」 · 「주요 내용」 · 「견적 확정」 · PCB 진행 건이 알리고,
//      PCB 확정가를 넣은 뒤에도 견적을 확정할 때까지 확인하라고 한다. 확정하면 알림은 사라지고 제작기간만 남는다
//   ② 검토서의 「부품 공급」은 상세의 「조달 방식」과 같다 — 견적서의 parts_supply 는 줄을 사급으로 바꿔도 '도급' 그대로다. 「도급」 종수는 우리가
//      사서 싣는 줄만이고, 고객 사급 · NC · 검색 제외는 따로 센다(「부품 구매」 상세도 같다). 컷테이프 종수는 SMT-P04 줄의 수량이다(cut_tape_types 는 비어 온다)
//   ③ 표준 제작기간이면 날짜만 보인다. 부품을 고객이 모두 보내면 검토서도 「사급」이다
//   ④ 부품이 다른 세트 수로 계산돼 온 견적 — SmartSMT 는 보낸 뒤 1초 남짓에 원본 BOM 견적을 새 수량으로 다시 고른다. 우리가 그 전에 복제해
//      부품이 다르면 몇 줄이 다른지 알리고 [다시 만들기]로 가져온다. 아직 다시 고르지 않았으면 확인하라고만 하고, 부품이 같으면 알리지 않는다.
//      담당자가 진행 건에서 바꾼 줄은 세지 않고, 다시 만들면 그것도 지워진다고 묻는다
//   ⑤ 주문된 뒤 — 「발주·EQ」의 고객 요청 한 줄과 PCB 진행 건에 제작기간이 남는다. 가격을 정하라는 알림은 없다
//   ⑥ 부품 견적을 받은 방식(버전 "21", §33.5) — 「부품 구매」 상세에 샘플 · 양산을 보이고, 생산 유형과 다르면 「주요 내용」에서부터 알린다(④ 의 견적)
//   ⑦ 공정 목록이 비어 온 견적서 = 네 공정 모두(§33.4) — ④ 의 견적이 그렇다. 그 뒤의 확정 · 주문까지 빠지는 공정이 없다
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-quote-notices
// ⚠ ⑤ 가 고객의 장바구니를 쓴다 — 장바구니를 쓰는 다른 스펙(smt-order-flow · smt-lifecycle-combos …)과 다른 프로세스에서 동시에 돌리면 교착이 난다.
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
  getPrisma,
  gotoApp,
  newSession,
  num,
  openSmtJourney,
  orderSmtByFixture,
  priceSmtPcbPart,
  receiveSmtQuote,
  smtPartRefs,
  smtResidueTotal,
  snap,
  SMT_JOURNEY_ADMIN,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const TAG = Date.now().toString(36).toUpperCase();

interface Block {
  block: string;
  included: boolean;
  [key: string]: unknown;
}
interface Envelope {
  envelope_version: string;
  header: Record<string, unknown> & { quantities: Record<string, unknown> };
  quote: { quantity: number; lines: Record<string, unknown>[]; integrated: { blocks: Block[] } };
}
interface Shape {
  /** 조립할 세트 수 · 부품을 계산한 세트 수. */
  sets: number;
  partSets: number;
  lead: { days: number; urgent: boolean };
  /** 고객이 보내는 부품 줄 — 없음 · 둘째 줄만 · 전부. */
  customer: 'none' | 'some' | 'all';
  /** 사지 않는 줄을 더 싣는다 — 미실장 하나 · 부품 검색에서 뺀 PCB 행 하나. */
  extras?: boolean;
  /** 부품 견적을 받은 방식 · 고객이 고른 생산 유형 — 주면 버전 "21" 견적서다. */
  quotedAs?: { mode: 'sample' | 'mass'; orderType: 'sample' | 'mass' };
  /** 공정 목록을 비워 보낸다 — 네 공정 모두라는 뜻이다. */
  allProcesses?: boolean;
}

/** 여정의 BOM 견적(seedServiceBomQuote)이 고른 부품 — SmartSMT 는 그 견적의 줄로 견적서를 만든다. */
const MPNS = [`E2E-R-${TAG}-NOTICE`, `E2E-C-${TAG}-NOTICE`] as const;

/** 버전 "20" 견적서 — 부품 두 줄(여정의 BOM 견적과 같은 차례 · 자리 · 부품). */
const v20 = ({ sets, partSets, lead, customer, extras = false, quotedAs, allProcesses = false }: Shape) => (envelope: Envelope): void => {
  envelope.envelope_version = quotedAs === undefined ? '20' : '21';
  Object.assign(envelope.header, { pcb_lead_time: lead, parts_supply: 'TURNKEY', cut_tape_types: null });
  envelope.header.quantities = { ...envelope.header.quantities, make_set_qty: sets, total_set_qty: sets };
  if (quotedAs !== undefined) {
    envelope.header.parts_procurement_mode = quotedAs.mode;
    envelope.header.quantities.order_type = quotedAs.orderType;
  }
  if (allProcesses) envelope.header.processes = [];
  envelope.quote.quantity = sets;
  const lines: { row_idx: number; refs: string[]; supply: string; amount: number | null; [key: string]: unknown }[] = MPNS.map((mpn, index) => {
    const mine = !(customer === 'all' || (customer === 'some' && index === 1));
    return {
      row_idx: index, refs: [`R${String(index)}`], nc_refs: [], name: mpn, mpn, spec: '', mount: 'SMT', match: 'MATCHED', supplier: 'digikey', supplier_sku: `${mpn}-ND`,
      supply: mine ? 'TURNKEY' : 'CUSTOMER', qty: partSets, unit_price: 12, amount: mine ? 12 * partSets : 0,
    };
  });
  if (extras) {
    const off = { name: '', mpn: '', supplier: null, supplier_sku: null, supply: 'TURNKEY', match: 'EXCLUDED', unit_price: null };
    lines.push({ ...off, row_idx: 2, refs: ['C90', 'C91'], nc_refs: ['C90', 'C91'], spec: '', mount: 'NC', qty: 0, amount: 0 });
    lines.push({ ...off, row_idx: 3, refs: [], nc_refs: [], spec: '6 Layer, FR4, 1.6T', mount: 'SMT', qty: partSets, amount: null });
  }
  const supplied = lines.filter((line) => line.supply === 'CUSTOMER');
  // 고객이 사급 줄에서 컷자재를 체크하면 SMT-P04 의 수량으로 온다.
  if (supplied.length > 0) {
    envelope.quote.lines = envelope.quote.lines.filter((line) => line.code !== 'SMT-P04');
    envelope.quote.lines.push({
      code: 'SMT-P04', item: '사급 컷테이프 피더 추가작업비', group: 'PLACEMENT', basis: 'PER_TYPE', formula: '', status: '', count: 2, count_unit: '종',
      unit_price: 15_000, amount: 30_000, per_pcba_amount: null, is_custom: false, supply: '', refs: [], breakdown: [],
    });
  }
  const parts = envelope.quote.integrated.blocks.find((block) => block.block === 'PARTS');
  if (parts === undefined) throw new Error('견본 견적서에 부품 블록이 없습니다');
  const amount = lines.reduce((sum, line) => sum + (line.amount ?? 0), 0);
  Object.assign(parts, {
    source_qty: partSets, amount, reason: sets === partSets ? null : 'QTY_MISMATCH',
    ...(customer === 'all' ? { included: false, reason: 'CUSTOMER_SUPPLIED', amount: null } : {}),
    detail: {
      items_total_krw: amount, management_fee_krw: 0, shipping_fee_krw: 0, lines, customer_line_count: supplied.length, customer_refs: supplied.flatMap((line) => line.refs),
      ...(sets === partSets ? {} : { qty_mismatch: { assembled_qty: sets, source_qty: partSets } }),
    },
  });
};

describe.skipIf(!RUN)('견적서의 값을 놓치지 않게 알린다', () => {
  let session: E2eSession;
  let journey: SmtJourney;

  const textOf = async (testId: string): Promise<string> => (await session.page.getByTestId(testId).innerText()).replace(/\s+/g, ' ').trim();
  const countOf = (testId: string): Promise<number> => session.page.getByTestId(testId).count();
  const openQuote = async (quoteRowId: bigint = journey.quoteRowId): Promise<void> => {
    await gotoApp(session.page, `/admin/smt/quotes/${String(quoteRowId)}?_t=${String(Date.now())}`);
    await session.page.getByTestId('smt-review-panel').waitFor();
    await session.page.getByTestId('smt-pcb').waitFor();
  };
  const openPcbCase = async (): Promise<void> => {
    await gotoApp(session.page, `/admin/pcb/cases/${String(journey.specId)}?_t=${String(Date.now())}`);
    await session.page.getByTestId('smt-parent-notice').waitFor();
  };
  const openBomCase = async (): Promise<void> => {
    await gotoApp(session.page, `/admin/smartbom/cases/${String(journey.cloneId)}?_t=${String(Date.now())}`);
    await session.page.getByTestId('smt-parent-notice').waitFor();
  };
  /** 검토서의 한 부분 — 다 읽고 닫는다. shot 을 주면 부품을 센 곳(2장 · 3장)을 찍어 둔다. */
  const reportSections = async (keys: readonly string[], shot?: string): Promise<string[]> => {
    await session.page.getByTestId('smt-report-open').click();
    const report = session.page.getByTestId('smt-report-dialog');
    await report.waitFor();
    const texts: string[] = [];
    for (const key of keys) texts.push((await report.getByTestId(`smt-report-${key}`).innerText()).replace(/\s+/g, ' '));
    if (shot !== undefined) {
      await report.getByTestId('smt-report-bom').evaluate((section) => {
        section.scrollIntoView({ block: 'start' });
      });
      await snap(session.page, shot);
    }
    await report.getByTestId('smt-report-close').click();
    await report.waitFor({ state: 'detached' });
    return texts;
  };

  beforeAll(async () => {
    session = await newSession(SMT_JOURNEY_ADMIN, { localStorage: { 'sp-theme': 'light' } });
    session.page.setDefaultTimeout(15_000);
    journey = await openSmtJourney({ tag: TAG, key: 'NOTICE', title: `E2E-알림-${TAG}` });
  });

  afterAll(async () => {
    try {
      const left = await cleanupSmtJourney(journey);
      expect(smtResidueTotal(left), JSON.stringify(left)).toBe(0);
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  });

  test('① 급행 제작기간 — 견적 상세와 PCB 진행 건이 표준 가격임을 알린다', async () => {
    await receiveSmtQuote(journey, v20({ sets: 5, partSets: 5, lead: { days: 3, urgent: true }, customer: 'some', extras: true, quotedAs: { mode: 'sample', orderType: 'sample' } }));
    await openQuote();
    expect(await textOf('smt-request-pcb_lead_time')).toBe('PCB 제작기간 3일 급행');
    expect(await textOf('smt-pcb-lead')).toBe('제작기간 3일 · 급행');
    expect(await textOf('smt-panel-lead-time')).toBe('고객이 급행 PCB 제작기간(3일)을 골랐습니다. SmartSMT 의 PCB 금액은 표준 가격입니다 — PCB 진행 건에서 급행 금액으로 확정해 주세요.');
    expect(await countOf('smt-panel-old-parts')).toBe(0);
    await snap(session.page, 'smt-notice-lead');
    await session.page.getByTestId('smt-pcb-open').click();
    expect(await textOf('smt-pcb-spec')).toContain('제작기간 3일 · 급행');
    await session.page.keyboard.press('Escape');

    await openPcbCase();
    expect(await textOf('smt-parent-caution')).toBe('고객이 급행 제작기간(3일)을 골랐습니다. SmartSMT 의 PCB 금액은 표준 가격입니다 — 협력사 견적과 확정가를 급행 기준으로 정해 주세요.');
    expect(await textOf('smt-parent-lead')).toBe('고객이 고른 제작기간 3일 · 급행.');
    await snap(session.page, 'smt-notice-lead-pcb');
    // 부품 진행 건에는 PCB 이야기를 하지 않는다.
    await openBomCase();
    expect(await countOf('smt-parent-caution')).toBe(0);
    expect(await countOf('smt-parent-lead')).toBe(0);
    expect(session.pageErrors).toEqual([]);
  });

  test('② 검토서의 「부품 공급」은 상세의 조달 방식과 같다 — 도급은 우리가 사서 싣는 줄만, 컷테이프는 SMT-P04 의 수량', async () => {
    await openQuote();
    expect(await textOf('smt-request-supply')).toContain('전자부품 · 일부 사급');
    expect(await textOf('smt-request-preorder.parts_form')).toContain('컷테이프 2종');
    const [stats, summary, conditions, bom, supply] = await reportSections(['stats', 'summary', 'pcb', 'bom', 'supply'], 'smt-notice-report');
    expect(conditions).toContain('부품 공급 일부 사급 (고객 제공 1종)');
    expect(conditions).toContain('제작기간 3일 · 급행');
    // 부품 줄 넷 — 당사 구매 1 · 고객 사급 1 · 미실장 1 · 부품 검색에서 뺀 PCB 행 1. 넷을 섞지 않는다.
    expect(stats).toContain('2종 부품 종수 (실장)');
    expect(summary).toContain('당사 구매 1종 중 0종 금액 미반영 · 고객 사급 1종 · NC 1종 별도');
    for (const text of ['4종 BOM 줄', '1종 당사 구매 · 금액 반영', '0종 당사 구매 · 금액 미반영', '1종 고객 사급', '1종 NC (구매 제외)', '1종 검색 제외']) expect(bom).toContain(text);
    expect(supply).toContain('1종 도급 (구매 대행) 1종 사급 (고객 지급)');
    expect(supply).toContain('전자부품 도급 1종 전체 4종 · 당사 구매 1종(금액 반영 1 · 미반영 0) · 고객 사급 1종 · NC 1종 · 검색 제외 1종');
    expect(supply).toContain('고객 지급자재 사급 1종 R1');
    expect(supply).toContain('실장 대상 2개 + NC/DNP 2개');
    // 「부품 구매」 상세의 내역도 같은 수다.
    await session.page.getByTestId('smt-parts-card-open').click();
    expect(await textOf('smt-parts-card-detail')).toContain('부품 줄 4종 · 4개 = 구매 1종 · 1개 + 사급 1종 · 1개 + NC 1종 · 2개(구매 안 함) + 검색 제외 1줄');
    expect(await textOf('smt-parts-turnkey')).toBe('1종 · 1개');
    // ⑥ 부품 견적을 받은 방식 — 생산 유형과 같으면 적어 두기만 한다.
    expect(await textOf('smt-parts-quoted-as-basis')).toBe('견적 방식 샘플');
    expect(await countOf('smt-parts-quoted-as-notice')).toBe(0);
    await session.page.keyboard.press('Escape');
    expect(await countOf('smt-parts-quoted-as')).toBe(0);
  });

  test('③ 표준 제작기간 · 부품은 모두 고객이 보냄 — 날짜만 보이고, 검토서는 「사급」이다', async () => {
    await receiveSmtQuote(journey, v20({ sets: 100, partSets: 100, lead: { days: 8, urgent: false }, customer: 'all' }));
    await openQuote();
    expect(await textOf('smt-request-pcb_lead_time')).toBe('PCB 제작기간 8일');
    expect(await countOf('smt-pcb-lead')).toBe(0);
    expect(await countOf('smt-panel-lead-time')).toBe(0);
    expect(await countOf('smt-panel-old-parts')).toBe(0);
    expect(await textOf('smt-request-supply')).toContain('전자부품 · 사급');
    const [summary, conditions, supply] = await reportSections(['summary', 'pcb', 'supply']);
    expect(summary).toContain('자재 조달 사급');
    expect(conditions).toContain('부품 공급 사급');
    expect(conditions).not.toContain('구매 대행');
    expect(supply).toContain('전자부품 사급 고객이 모두 보냄');
    expect(supply).toContain('0종 도급 (구매 대행) 2종 사급 (고객 지급)');

    await openPcbCase();
    expect(await textOf('smt-parent-lead')).toBe('고객이 고른 제작기간 8일.');
    expect(await countOf('smt-parent-caution')).toBe(0);
    expect(session.pageErrors).toEqual([]);
    // 표준 가격으로 PCB 를 확정해 둔다 — 고객이 제작기간만 바꿔 다시 요청하면 이 확정가가 그대로 이어진다(④).
    await priceSmtPcbPart(journey.A(), journey.orderId);
  });

  test('④ 부품이 다른 세트 수로 계산돼 온 견적 — SmartSMT 가 다시 고르기 전에 복제했을 때만 알리고, 다시 고른 뒤에는 [다시 만들기]로 가져온다', async () => {
    const prisma = getPrisma();
    const earlier = journey.quoteRowId;
    await receiveSmtQuote(journey, v20({ sets: 100, partSets: 5, lead: { days: 3, urgent: true }, customer: 'none', quotedAs: { mode: 'sample', orderType: 'mass' }, allProcesses: true }));
    // 진행 건은 견적의 세트 수로 만들어진다(§29) — 그래서 막는 띠는 없다. 원본(SmartSMT 의 BOM 견적)은 아직 5세트다.
    const mine = (await prisma.spBomQuote.findUnique({ where: { id: journey.cloneId ?? 0n }, select: { setQty: true } })) as { setQty: number };
    expect(mine.setQty).toBe(100);
    const came = '견적서의 부품이 5세트 기준으로 왔습니다(견적은 100세트).';
    const maybe = `${came} 진행 건의 수량과 금액은 100세트로 다시 셌지만, 고른 부품은 5세트 때의 것일 수 있습니다`;
    await openQuote();
    expect(await textOf('smt-panel-old-parts')).toBe(`${maybe} — 스마트 BOM 진행 건에서 부품과 금액을 확인해 주세요.`);
    expect(await textOf('smt-part-old')).toBe('부품 확인 필요');
    expect(await countOf('smt-panel-set-mismatch')).toBe(0);
    // ⑥ 생산은 양산인데 부품은 샘플 방식으로 견적했다.
    expect(await textOf('smt-parts-quoted-as')).toBe('샘플 방식 견적');
    await session.page.getByTestId('smt-parts-card-open').click();
    expect(await textOf('smt-parts-quoted-as-notice')).toContain('생산 유형은 양산인데 부품은 샘플 방식으로 견적했습니다');
    expect(await textOf('smt-parts-quoted-as-basis')).toBe('견적 방식 샘플');
    await snap(session.page, 'smt-notice-quoted-as');
    await session.page.keyboard.press('Escape');
    // ⑦ 공정 목록이 비어 왔다 — 네 공정을 모두 시킨 것이다.
    expect((await prisma.spSmtQuote.findUnique({ where: { id: journey.quoteRowId }, select: { processes: true } })) as { processes: unknown }).toEqual({ processes: null });
    expect(await textOf('smt-request-supply')).toContain('전체 · 도급');
    expect(await textOf('smt-request-assembly')).not.toContain('조립을 시키지 않음');
    await session.page.getByTestId('smt-stencil-open').click();
    expect(await textOf('smt-stencil-detail')).not.toContain('시키지 않았습니다');
    await session.page.keyboard.press('Escape');
    const [ordered] = await reportSections(['summary']);
    expect(ordered).toContain('전부 (PCB + 부품 + 메탈마스크 + SMT)');
    // 이력에서 지난 견적을 볼 때는 말하지 않는다 — 진행 건은 지금 견적의 것이다.
    await openQuote(earlier);
    expect(await countOf('smt-panel-old-parts')).toBe(0);
    await openQuote();
    // 다시 만들어도 같은 부품이다 — 단추가 없다. PCB 는 ③ 에서 넣은 확정가가 그대로 이어져, 급행 금액인지 확인하라고 한다.
    expect(await countOf('smt-part-recreate')).toBe(0);
    expect(await textOf('smt-panel-lead-time')).toContain('PCB 확정가가 급행 금액인지 확인해 주세요.');
    await openBomCase();
    expect(await textOf('smt-parent-caution')).toBe(`${maybe} — 부품과 금액을 확인해 주세요.`);

    // 담당자가 진행 건의 첫 줄을 다른 부품으로 바꿨다 — 일부러 고른 것이라 세지 않는다.
    await prisma.spBomQuoteItem.updateMany({ where: { quoteId: journey.cloneId ?? 0n, rowIdx: 0 }, data: { mpn: `E2E-STAFF-${TAG}`, selectionSource: 'admin' } });
    // SmartSMT 가 원본을 100세트로 다시 골랐다 — 한 줄은 다른 부품이 됐다(서버에서는 견적을 보낸 뒤 1초 남짓).
    const line = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: journey.bomFixtureId, rowIdx: 1 }, select: { id: true, selectedOffer: true } })) as { id: bigint; selectedOffer: Record<string, unknown> };
    const better = `E2E-BETTER-${TAG}`;
    await prisma.spBomQuoteItem.update({ where: { id: line.id }, data: { mpn: better, selectedOffer: { ...line.selectedOffer, supplierSku: `${better}-ND` } } });
    await prisma.spBomQuote.update({ where: { id: journey.bomFixtureId }, data: { setQty: 100 } });
    await openBomCase();
    const differs = `${came} SmartSMT 가 100세트로 다시 고른 부품과 1줄이 다릅니다(담당자가 바꾼 1줄은 뺀 수)`;
    expect(await textOf('smt-parent-caution')).toBe(`${differs} — SMT 의뢰에서 부품을 [다시 만들기]하면 그 부품으로 바뀝니다.`);
    await snap(session.page, 'smt-notice-old-parts-bom');
    await openQuote();
    expect(await textOf('smt-panel-old-parts')).toBe(`${differs} — 「주요 내용」의 부품에서 [다시 만들기]를 누르면 그 부품으로 바뀝니다.`);
    expect(await textOf('smt-part-old')).toBe('다시 고른 부품과 1줄 다름');
    await snap(session.page, 'smt-notice-old-parts');
    // 화면을 연 뒤에 다른 담당자가 옛 진행 건에 견적요청을 보냈다 — 모르고 지우지 않는다. 까닭을 말하고 새로 읽는다(§31.4).
    const dialog = session.page.getByRole('alertdialog').or(session.page.getByRole('dialog'));
    expect(await textOf('smt-part-parts')).toContain('협력사 견적 0건');
    expect((await api(journey.A(), 'POST', `/api/admin/bom-quotes/${String(journey.cloneId)}/rfqs`, { partnerIds: [num(journey.partner.id)] })).status).toBe(200);
    await session.page.getByTestId('smt-part-recreate').click();
    await dialog.getByRole('button', { name: '다시 만들기' }).click();
    await session.page.getByText('그사이 의뢰가 바뀌어 다시 만들지 않았습니다').waitFor();
    await expect.poll(() => textOf('smt-part-parts')).toContain('협력사 견적 1건');
    expect((await smtPartRefs(journey.orderId)).get('parts')).toBe(journey.cloneId);
    // 알고 다시 누르면 된다.
    await session.page.getByTestId('smt-part-recreate').click();
    expect(await dialog.innerText()).toContain('새 수량의 부품으로 다시 만들기');
    expect(await dialog.innerText()).toContain('담당자가 바꾼 부품 1줄, 받은 협력사 견적과 확정가도 함께 지워집니다');
    await dialog.getByRole('button', { name: '다시 만들기' }).click();
    await session.page.getByTestId('smt-panel-old-parts').waitFor({ state: 'detached' });
    const remade = (await smtPartRefs(journey.orderId)).get('parts') ?? 0n;
    expect(remade).not.toBe(journey.cloneId);
    journey.cloneId = remade;
    const rows = (await prisma.spBomQuoteItem.findMany({ where: { quoteId: remade }, orderBy: { rowIdx: 'asc' }, select: { mpn: true, orderQty: true } })) as { mpn: string; orderQty: number }[];
    expect(rows[1]).toEqual({ mpn: better, orderQty: 100 });
    expect(await countOf('smt-part-old')).toBe(0);
    expect(await countOf('smt-part-recreate')).toBe(0);
    await openBomCase();
    expect(await countOf('smt-parent-caution')).toBe(0);
    // 그 뒤에 담당자가 한 줄을 바꾸고 원본이 저장됐어도(고객이 smteyes 를 열어 둔 채 저장했다) 옛 부품이 아니다 — 다시 알리지 않는다.
    await prisma.spBomQuoteItem.updateMany({ where: { quoteId: remade, rowIdx: 0 }, data: { mpn: `E2E-STAFF-${TAG}`, selectionSource: 'admin' } });
    await prisma.spBomQuote.update({ where: { id: journey.bomFixtureId }, data: { fileName: 'bom-2.xlsx' } });
    await openQuote();
    expect(await countOf('smt-panel-old-parts')).toBe(0);

    await confirmSmtBomPart(journey.A(), journey.orderId, 20_000);
    await confirmSmtReview(journey);
    await openQuote();
    expect(await textOf('smt-panel-status')).toBe('확정');
    expect(await countOf('smt-panel-lead-time')).toBe(0);
    expect(await textOf('smt-request-pcb_lead_time')).toBe('PCB 제작기간 3일 급행');
    expect(session.pageErrors).toEqual([]);
  });

  test('⑤ 주문된 뒤 — 발주할 때 보도록 제작기간은 남고, 가격을 정하라는 알림은 거둔다', async () => {
    await orderSmtByFixture(journey, `E2E알림${TAG}`);
    const { page } = session;
    await gotoApp(page, `/admin/smt/quotes/${String(journey.quoteRowId)}?view=po&_t=${String(Date.now())}`);
    await page.getByTestId('smt-request-brief').waitFor();
    expect(await textOf('smt-request-brief')).toContain('PCB 제작기간 3일 · 급행');
    await openPcbCase();
    expect(await textOf('smt-parent-lead')).toBe('고객이 고른 제작기간 3일 · 급행.');
    expect(await countOf('smt-parent-caution')).toBe(0);
    await openBomCase();
    expect(await countOf('smt-parent-caution')).toBe(0);
    expect(session.pageErrors).toEqual([]);
  });
});
