// SMT 부품 진행 건에서 담당자가 확인할 줄 (docs/BOM_AUTO_SELECTION_REVIEW.md)
//
// 고객이 smteyes 에서 「Any Vendor」를 켜면 줄이 한꺼번에 바뀌고, 우리 BOM 에는 고객이 직접 고른 것으로 저장된다. 줄마다 보고 고른 것이
// 아니므로 대체품 · 조건을 다 확인하지 못한 부품은 담당자 확인으로 남아야 한다(12-24 실측 견적 #206 — 119줄이 모두 확인에서 빠졌다).
// 무엇을 지키는가:
//   ① 견적서에 any_vendor_agreed 가 켜진 줄 — 대체품은 확인 대상으로 남고, 조건이 모두 확인된 줄은 묻지 않는다.
//      고객이 그 줄만 골라 바꾼 것(any_vendor_agreed 꺼짐)도 엔진이 골라도 된다고 한 후보가 아니면 남는다(docs/SMARTSMT_INTEGRATION.md §35)
//   ② 확인하기 전에는 BOM 을 확정하지 못하고, 한 줄씩 확인하면 풀린다
//   ③ 「훨씬 싼 후보 있음」은 알리기만 한다 — 확인 대상 수에 들지 않고, 화면에 「참고」로 보인다
//   ④ 품번이 같아도 엔진이 확인을 요구한 줄은 남는다 — 그 줄만 빼고 확인하면 확정되지 않는다
//   ⑤ 2026-12-27 전에 찾은 디지키 대체품의 단가(달러 한 개 값이 원화로 적힌 것)는 진행 건에 옮기지 않는다
//
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-bom-review
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { API_URL, RUN, api, apiDir, cleanupSmtPartCases, closeBrowser, disconnectPrisma, getPrisma, gotoApp, newSession, requireCustomerCreds, signJwt, smtPartRefs, snap, type E2eSession } from '../helpers';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../../apps/api/src/lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

function readApiEnv(key: string): string | null {
  const text = readFileSync(join(apiDir, '.env'), 'utf8');
  const value = new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  return value === '' ? null : value;
}

const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER = `${PREFIX}REV`;
const TITLE = `E2E-부품확인-${RUN_TAG}`;
const SERVICE_MB_ID = process.env.SVC_BOM_MB_ID ?? readApiEnv('SVC_BOM_MB_ID') ?? 'apibot';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
const admin = (): string => signJwt(ADMIN);
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};
const SETS = 5;
/** 진행 건에서 담당자가 확인해야 하는 줄. */
const PENDING = ['SN74HCT244NSR', 'PE4320CS', 'STS321120B301', 'ACM2520-301-2P-T002'];

/** 줄 — 고객이 고른 방식과 그 부품의 판정 근거. trusted 는 엔진이 자동으로 골라도 된다고 한 후보. */
const LINES = [
  { ref: 'U1', mpn: 'SN74HCT244NSR', price: 1000, anyVendor: true, manual: true, trusted: false, evidence: { selectionMode: 'review', selectedReplacementSources: ['engine_stock_fallback'], selectedReplacementForMpn: 'ADM2587EBRWZ' } },
  { ref: 'R1', mpn: 'RC0402FR-0710KL', price: 10, anyVendor: true, manual: true, trusted: true, evidence: { selectionMode: 'spec-compatible' } },
  { ref: 'D1', mpn: 'PE4320CS', price: 100, anyVendor: false, manual: true, trusted: false, evidence: { selectionMode: 'review', selectedReplacementSources: ['mouser_suggested'] } },
  {
    ref: 'C1', mpn: '600L200FT200T4K', price: 4000, anyVendor: false, manual: false, trusted: true,
    evidence: {
      selectionMode: 'spec-compatible', selectionApplicationState: 'automatic_selected', confirmationRequired: false,
      lowerPriceAlternative: { candidateKey: 'ik1:cheap', mpn: 'TCC0402COG200J500AT', manufacturerName: 'CCTC', supplier: 'unikeyic', lineTotalKrw: 164 },
    },
  },
  {
    ref: 'T5', mpn: 'STS321120B301', price: 240, anyVendor: true, manual: true, trusted: false,
    evidence: { selectionMode: 'exact', conflicts: ['capacitance_f_mismatch', 'part_type_source_conflict'], selectionApplicationState: 'provisional_selected', confirmationRequired: true },
  },
  {
    ref: 'LF1', mpn: 'ACM2520-301-2P-T002', price: 0.8, anyVendor: true, manual: true, trusted: false, oldPrice: true,
    evidence: { selectionMode: 'review', selectedReplacementSources: ['digikey_substitution'], selectedReplacementForMpn: 'ACM2520-301-2P' },
  },
];

interface CaseItem {
  id: string;
  mpn: string;
  matchStatus: string;
  selectionSource: string;
  adminReview: { required: boolean; completed: boolean };
}

describe.skipIf(!RUN)('SMT 부품 진행 건 — 담당자가 확인할 줄', () => {
  let session: E2eSession;
  let bomFixtureId = 0n;

  const caseId = async (): Promise<string> => String((await smtPartRefs(ORDER)).get('parts') ?? 0n);
  const items = async (): Promise<Map<string, CaseItem>> => {
    const res = await api(admin(), 'GET', `/api/admin/bom-quotes/${await caseId()}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return new Map((res.json as { data: { items: CaseItem[] } }).data.items.map((item) => [item.mpn, item]));
  };
  const complete = async () => api(admin(), 'POST', `/api/admin/bom-quotes/${await caseId()}/complete`, { confirmedTotal: 25_550, sendEmail: false });

  beforeAll(async () => {
    const secret = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (secret === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    const total = LINES.reduce((sum, line) => sum + line.price * SETS, 0);
    const bom = (await getPrisma().spBomQuote.create({
      data: {
        mbId: SERVICE_MB_ID, title: `E2E-SMT-REV-${RUN_TAG}`, fileName: 'bom.xlsx', sourceKind: 'upload', status: 'draft', buildStatus: 'ready', enrichStatus: 'done',
        procurementMode: 'mass', setQty: SETS, spareQty: 0, itemsTotal: total, shippingFee: 0, managementFee: 0, finalTotal: total, uncostedCount: 0,
        sheets: { create: [{ sheetIndex: 0, sheetName: 'S0', status: 'parsed', componentCount: LINES.length, selected: true }] },
        items: {
          create: LINES.map((line, rowIdx) => {
            const key = `ik1:e2e-${String(rowIdx)}`;
            return {
              rowIdx, mpn: line.mpn, bomQty: 1, orderQty: SETS,
              matchStatus: line.manual ? 'manual' : 'auto', selectionSource: line.manual ? 'customer' : 'auto',
              selectedCandidateKey: key, recommendedCandidateKey: line.manual ? 'ik1:engine' : key,
              matchEvidence: {
                policyVersion: 'engine-procurement-projection-v14', componentId: `e2e-${String(rowIdx)}`, componentStatus: 'verified_exact', identityFallback: false, candidateStatus: null,
                candidateCount: 2, eligibleCandidateCount: 1, selectedMpn: line.mpn, selectedManufacturer: null, selectedSupplier: 'digikey', selectedSupplierSku: `${line.mpn}-ND`,
                identityConfidence: null, specificationConfidence: null, conflicts: [], missingRequirements: [], reasons: [], corroboratingSuppliers: [], groupedCandidateCount: 2, alternativeCandidateCount: 1,
                recommendedCandidateKey: line.manual ? 'ik1:engine' : key, selectedCandidateKey: key, selectedTechnicalRank: 1, recommendationType: 'technical',
                decisionReasonCodes: line.manual ? ['customer-choice'] : ['engine-procurement-recommendation'], verifiedRequirementCount: 1, requiredRequirementCount: 1, priceEvidence: null, ...line.evidence,
              },
              selectedOffer: {
                offerKey: `ok2:e2e-rev-${String(rowIdx)}`, supplier: 'digikey', supplierSku: `${line.mpn}-ND`, packaging: 'oldPrice' in line ? null : 'Cut Tape', breakQty: 1, unitPrice: line.price, currency: 'KRW',
                unitPriceKrw: line.price, moq: 'oldPrice' in line ? null : 1, orderMultiple: null, stock: 5000, priceBreaks: [{ qty: 1, price: line.price }], fetchedAt: '2026-12-26T00:00:00.000Z', pinned: false,
              },
              lineTotalKrw: line.price * SETS, sourceRow: { referenceDesignators: [line.ref], inputPartNumber: line.mpn }, sourceSheetIndex: 0, sourceSheetName: 'S0',
            };
          }),
        },
      },
      select: { id: true, items: { select: { id: true, rowIdx: true } } },
    })) as { id: bigint; items: { id: bigint; rowIdx: number }[] };
    bomFixtureId = bom.id;
    // 고른 후보 — 엔진이 골라도 된다고 했는지는 줄이 아니라 후보에 있다.
    await getPrisma().spBomQuoteCandidate.createMany({
      data: bom.items.flatMap(({ id, rowIdx }) => {
        const line = LINES[rowIdx];
        if (line === undefined) return [];
        const shared = { candidateKey: `ik1:e2e-${String(rowIdx)}`, technicalRank: 1, status: 'verified_exact', selectionMode: line.evidence.selectionMode, safety: line.trusted ? 'safe' : 'caution', autoEligible: line.trusted, mpn: line.mpn, manufacturerName: null };
        return [{ ...shared, quoteId: bom.id, quoteItemId: id, payload: { ...shared, offers: [] } }];
      }),
    });

    // SmartSMT 처럼 견적서를 보낸다 — 부품 줄에 고객의 Any Vendor 동의가 실려 온다.
    const quoteId = `Q-E2E-${RUN_TAG}-REV`;
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({ review: true, orderId: ORDER, quoteId, ownerMbId: requireCustomerCreds().id, ownerName: 'E2E 고객', files, partsQuoteRef: String(bomFixtureId) }) as unknown as {
      envelope_version: string; header: { title?: string; quantities: Record<string, unknown> }; quote: { quantity: number; integrated: { blocks: (Record<string, unknown> & { block: string })[] } };
    };
    envelope.envelope_version = '19';
    envelope.header.title = TITLE;
    envelope.header.quantities = { ...envelope.header.quantities, make_set_qty: SETS, total_set_qty: SETS };
    envelope.quote.quantity = SETS;
    const block = envelope.quote.integrated.blocks.find((row) => row.block === 'PARTS');
    if (block === undefined) throw new Error('견본 견적서에 부품 블록이 없습니다');
    Object.assign(block, {
      source_qty: SETS, amount: total,
      detail: {
        items_total_krw: total, management_fee_krw: 0, shipping_fee_krw: 0,
        lines: LINES.map((line, index) => ({
          row_idx: index, refs: [line.ref], nc_refs: [], name: line.mpn, mpn: line.mpn, spec: '', mount: 'SMT', supply: 'TURNKEY', match: 'MATCHED', any_vendor_agreed: line.anyVendor,
          qty: SETS, unit_price: line.price, amount: SETS * line.price,
        })),
      },
    });
    const { boundary, body } = buildSampleMultipart(envelope as unknown as Record<string, unknown>, files, { quoteId, orderId: ORDER });
    const sent = await fetch(`${API_URL}/api/smartsmt/quotes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF })}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: new Uint8Array(body),
    });
    expect(sent.status, await sent.text()).toBe(200);
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      await prisma.spBomQuote.deleteMany({ where: { mbId: 'smt-order', title: `[SMT] ${TITLE}` } });
      if (bomFixtureId !== 0n) await prisma.spBomQuote.deleteMany({ where: { id: bomFixtureId, mbId: SERVICE_MB_ID } });
      const quotes = (await prisma.spSmtQuote.findMany({ where: { orderId: { startsWith: PREFIX } }, select: { id: true } })) as { id: bigint }[];
      const stored = (await prisma.spFile.findMany({ where: { refType: 'sp_smt_quote', refId: { in: quotes.map((quote) => quote.id) } }, select: { id: true, pathToken: true } })) as { id: bigint; pathToken: string }[];
      for (const file of stored) await deleteStoredFile(file.pathToken);
      if (stored.length > 0) await prisma.spFile.deleteMany({ where: { id: { in: stored.map((file) => file.id) } } });
      await prisma.spSmtOrder.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
      await prisma.spSmtReceiveLog.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  });

  test('① Any Vendor 로 바뀐 대체품만 확인 대상으로 남는다 — 고른 부품과 금액은 그대로다', async () => {
    const made = await items();
    expect([...made.values()].map((item) => [item.mpn, item.adminReview.required])).toEqual([
      ['SN74HCT244NSR', true],
      ['RC0402FR-0710KL', false],
      ['PE4320CS', true],
      ['600L200FT200T4K', false],
      ['STS321120B301', true],
      ['ACM2520-301-2P-T002', true],
    ]);
    expect(made.get('SN74HCT244NSR')).toMatchObject({ matchStatus: 'manual', selectionSource: 'customer' });
    // SMT 견적 상세의 부품 줄도 같은 판정이다 — 두 화면이 다르게 말하지 않는다.
    const order = (await getPrisma().spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { latestQuoteId: true } })) as { latestQuoteId: bigint };
    const detail = (await api(admin(), 'GET', `/api/admin/smt/quotes/${String(order.latestQuoteId)}`)).json as { data: { partsBom: { rows: { review: { required: boolean } }[] } } };
    expect(detail.data.partsBom.rows.map((row) => row.review.required)).toEqual([true, false, true, false, true, true]);
  });

  test('⑤ 옛 디지키 대체품 단가는 비우고, 합계에서도 뺀다 — 나머지 줄은 그대로다', async () => {
    const made = (await getPrisma().spBomQuote.findUnique({
      where: { id: BigInt(await caseId()) },
      select: { itemsTotal: true, uncostedCount: true, adminMemo: true, items: { select: { mpn: true, orderQty: true, lineTotalKrw: true, selectedOffer: true }, orderBy: { rowIdx: 'asc' } } },
    })) as { itemsTotal: unknown; uncostedCount: number; adminMemo: string; items: { mpn: string; orderQty: number; lineTotalKrw: unknown; selectedOffer: unknown }[] };
    const old = made.items.find((item) => item.mpn === 'ACM2520-301-2P-T002');
    expect(old).toMatchObject({ orderQty: SETS, lineTotalKrw: null, selectedOffer: null });
    expect(made.items.filter((item) => item !== old).every((item) => item.lineTotalKrw !== null)).toBe(true);
    expect([Number(made.itemsTotal), made.uncostedCount]).toEqual([LINES.reduce((sum, line) => sum + ('oldPrice' in line ? 0 : line.price * SETS), 0), 1]);
    expect(made.adminMemo).toContain('디지키 대체품 1행은 옛 방식으로 받은 단가');
    expect(made.adminMemo, '견적서에 맞추느라 고친 줄은 없다').not.toContain('행을 고쳤습니다');
  });

  test('② 화면이 까닭을 말한다 — 더 싼 후보는 「참고」다', async () => {
    const page = session.page;
    const made = await items();
    await gotoApp(page, `/admin/smartbom/cases/${await caseId()}`);
    const row = (mpn: string) => page.getByTestId(`bom-item-${made.get(mpn)?.id ?? ''}`);
    await row('SN74HCT244NSR').waitFor();
    expect(await row('SN74HCT244NSR').innerText()).toContain('Any Vendor 일괄 변경 확인');
    expect(await row('RC0402FR-0710KL').innerText()).not.toContain('Any Vendor');
    expect(await row('PE4320CS').innerText()).toContain('고객이 고른 부품 확인 필요');
    const notice = row('600L200FT200T4K').getByText('참고 · 훨씬 싼 후보 있음');
    await notice.waitFor();
    expect(await notice.getAttribute('title')).toContain('TCC0402COG200J500AT(CCTC) 164원 · 지금보다 19,836원 저렴');
    await snap(page, 'smt-bom-review-rows');
  });

  test('③ 확인하기 전에는 확정하지 못하고, 확인하면 풀린다', async () => {
    const started = await api(admin(), 'PATCH', `/api/admin/bom-quotes/${await caseId()}`, { status: 'reviewing' });
    expect(started.status, JSON.stringify(started.json)).toBe(200);
    const refused = await complete();
    expect(refused.status, JSON.stringify(refused.json)).toBe(409);
    expect(refused.json).toMatchObject({ error: 'BOM_ITEM_REVIEW_REQUIRED', message: expect.stringContaining('품목이 4개') as string });

    const review = async (mpns: readonly string[]) => {
      const rows = await items();
      const now = (await api(admin(), 'GET', `/api/admin/bom-quotes/${await caseId()}`)).json as { data: { updatedAt: string } };
      const reviewed = await api(admin(), 'PUT', `/api/admin/bom-quotes/${await caseId()}/item-reviews`, { itemIds: mpns.map((mpn) => rows.get(mpn)?.id), completed: true, expectedQuoteUpdatedAt: now.data.updatedAt });
      return { status: reviewed.status, error: (reviewed.json as { error?: string }).error };
    };
    expect(await review(PENDING), '고객이 고른 부품은 한 줄씩 확인한다').toEqual({ status: 409, error: 'INDIVIDUAL_REVIEW_REQUIRED' });
    for (const mpn of PENDING.filter((row) => row !== 'STS321120B301')) expect((await review([mpn])).status, mpn).toBe(200);
    expect((await complete()).status, '품번이 같아도 엔진이 확인을 요구한 줄이 남아 있다').toBe(409);
    expect((await review(['STS321120B301'])).status).toBe(200);
    const done = await complete();
    expect(done.status, JSON.stringify(done.json)).toBe(200);
  });
});
