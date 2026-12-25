// 담당자가 고친 값을 고객의 smteyes 화면에 전하기 · 고객 화면 보기 (docs/SMARTSMT_INTEGRATION.md §27)
//
// 무엇을 지키는가:
//   ① 버전 "17" 견적서 — 크기 · 수량이 header.pcb_spec 에만 와도 PCB 진행 건과 관리자 「PCB 제작」에 크기가 있다(§27.2)
//   ② PCB 진행 건에서 사양을 고치면 SMT 상세가 고친 칸을 표시하고(고객 값은 툴팁, 원본으로 보면 없음), 확정하면
//      SmartSMT 읽기 주소의 확정 견적서에 smteyes 의 칸 · 값으로 실리고 staff_edits 에 그 경로가 있다. 받은 견적서는 그대로다(§27.3)
//   ③ 확정한 뒤 고객에게 가는 사양을 고치면 보낸 견적이 풀리고 사양 수정 창이 알린다 — 가지 않는 칸(크기)만 고치면 그대로다
//   ④ 부품을 바꾸면 같은 판매처 안에서라도 네 칸의 경로가 함께 실린다(§27.1). 확정한 뒤 바꾸면 보낸 견적이 풀린다.
//      품명 · 규격도 새 부품의 것이고(§31), 관리자의 「부품 줄」이 그 값을 미리 보인다
//   ⑤ [고객 화면] — 고른 smteyes 화면을 새 창에 보기 전용으로 연다. 못 열면 빈 창을 닫고 까닭을 말한다(§27.5)
//      ⚠ 열람 표는 진짜 비밀로 서명된다 — smteyes 로 나가지 않게 시험이 그 주소를 가로챈다
// 고객 견적관리의 화면 골라 열기(§27.4)는 smt-order-data · smt-order-flow 가 본다.
//
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-sync
// 사전: API(3333) · 웹(5173) · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · SMARTSMT_BASE_URL
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  RUN,
  api,
  apiDir,
  cleanupSmtPartCases,
  closeBrowser,
  confirmSmtBomPart,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  newSession,
  priceSmtPcbPart,
  requireCustomerCreds,
  signJwt,
  smtPartRefs,
  snap,
  type E2eSession,
} from '../helpers';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../../apps/api/src/lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

function readApiEnv(key: string): string | null {
  const text = readFileSync(join(apiDir, '.env'), 'utf8');
  const value = new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  return value === '' ? null : value;
}

const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER = `${PREFIX}SYNC`;
const QUOTE = `Q-E2E-${RUN_TAG}-SYNC`;
const TITLE = `E2E-전달-${RUN_TAG}`;
const SERVICE_MB_ID = process.env.SVC_BOM_MB_ID ?? readApiEnv('SVC_BOM_MB_ID') ?? 'apibot';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', mbNick: 'E2E 담당자', isAdmin: true } as const;
// 부품 총액을 줄 합계와 다르게 확정하는 시험이라 안내 글을 적는다(§29.5).
const REVIEW = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '부품 금액에 관리비가 들어 있습니다.' };
const SPEC_PATH = 'header.user_edits.pcb_spec_inputs';
const LINE_PATH = 'quote.integrated.blocks[block=PARTS].detail.lines';

type Json = Record<string, unknown>;
interface PartLine extends Json {
  refs: string[];
  row_idx?: number;
}
interface Envelope extends Json {
  header: Json & { user_edits: Json & { pcb_spec_inputs: Json } };
  quote: { integrated: { blocks: { block: string; detail: Json & { lines?: PartLine[] } }[] } };
  staff_edits?: { path: string }[];
}
interface PeerDetail {
  review_status: string;
  confirmed_at: string | null;
  envelope: Envelope;
  confirmed_envelope: Envelope | null;
}

let secret = '';
const admin = (): string => signJwt(ADMIN);
const peerToken = (): string => signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};
const blockOf = (envelope: Envelope, name: string) => {
  const found = envelope.quote.integrated.blocks.find((block) => block.block === name);
  if (found === undefined) throw new Error(`견적서에 ${name} 블록이 없습니다`);
  return found;
};

describe.skipIf(!RUN)('SMT — 담당자가 고친 값 전하기 · 고객 화면 보기', () => {
  let session: E2eSession;
  let owner = '';
  let quoteRowId = '';
  let bomFixtureId = 0n;
  let specId = 0n;
  let cloneId = 0n;
  /** 진행 건을 만들 때 생긴 견적(sp_quote) — 사양을 고치면 새 견적으로 바뀌어 스펙에서 찾을 수 없다. */
  let firstQuoteId = '';
  /** 보낸 견적서의 고객 사양 — 크기 · 수량은 없다. */
  let customerSpec: Json = {};

  const readPeer = async (): Promise<PeerDetail> => {
    const res = await fetch(`${API_URL}/api/smartsmt/orders/${encodeURIComponent(ORDER)}?owner=${encodeURIComponent(owner)}`, { headers: { authorization: `Bearer ${peerToken()}` } });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: PeerDetail }).data;
  };
  const reviewStatus = async (): Promise<string | undefined> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/quotes/${quoteRowId}`);
    return (res.json as { data: { review: { status: string } | null } }).data.review?.status;
  };
  const confirmSmt = async (): Promise<void> => {
    const res = await api(admin(), 'PUT', `/api/admin/smt/quotes/${quoteRowId}/review`, { ...REVIEW, confirm: true });
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
  };
  /** PCB 진행 건의 사양 수정 — 지금 사양에 바꿀 칸만 덮어 보낸다(화면의 [사양 수정]과 같은 주소). */
  const reviseSpec = async (patch: Record<string, string>): Promise<Json> => {
    const row = (await getPrisma().spOrderSpec.findUnique({ where: { id: specId }, select: { specJson: true } })) as { specJson: Record<string, string> };
    const res = await api(admin(), 'PATCH', `/api/admin/pcb-projects/${String(specId)}/spec`, { spec: { ...row.specJson, ...patch }, reason: TITLE });
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: Json }).data;
  };
  const openSmt = async (page: Page): Promise<void> => {
    await gotoApp(page, `/admin/smt/quotes/${quoteRowId}?_t=${String(Date.now())}`);
    await page.getByTestId('smt-review-panel').waitFor();
  };

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    owner = requireCustomerCreds().id;
    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    session.page.setDefaultTimeout(15_000);
    const prisma = getPrisma();

    // SmartSMT 가 견적을 낸 BOM 견적(서비스 계정의 초안) — 부품 줄 R1 · C1 과 같은 차례 · 같은 REF.
    const offer = (sku: string, price: number) => ({
      offerKey: `ok2:e2e-${sku}`, supplier: 'digikey', supplierSku: sku, packaging: 'Cut Tape', breakQty: 1, unitPrice: price, currency: 'KRW',
      unitPriceKrw: price, moq: 1, orderMultiple: null, stock: 5000, priceBreaks: [{ qty: 1, price }], fetchedAt: '2026-12-03T20:39:30.000Z', pinned: false,
    });
    const item = (rowIdx: number, ref: string, mpn: string, maker: string, qty: number, price: number) => ({
      rowIdx, mpn, manufacturerName: maker, bomQty: qty / 5, orderQty: qty, matchStatus: 'auto', selectionSource: 'auto', selectedOffer: offer(`${mpn}-ND`, price),
      lineTotalKrw: price * qty, sourceRow: { referenceDesignators: [ref], inputPartNumber: mpn }, sourceSheetIndex: 0, sourceSheetName: 'BOM',
    });
    const bom = (await prisma.spBomQuote.create({
      data: {
        mbId: SERVICE_MB_ID, title: `E2E-전달-BOM-${RUN_TAG}`, fileName: 'bom.xlsx', sourceKind: 'upload', status: 'draft', buildStatus: 'ready', enrichStatus: 'done',
        procurementMode: 'sample', setQty: 5, spareQty: 0, itemsTotal: 3360, shippingFee: 0, managementFee: 0, finalTotal: 3360, usdKrwRateUsed: 1400, uncostedCount: 0,
        sheets: { create: { sheetIndex: 0, sheetName: 'BOM', status: 'parsed', componentCount: 2, selected: true } },
        items: { create: [item(0, 'R1', `E2E-R-${RUN_TAG}`, 'Yageo', 50, 12), item(1, 'C1', `E2E-C-${RUN_TAG}`, 'Samsung', 100, 27.6)] },
      },
      select: { id: true },
    })) as { id: bigint };
    bomFixtureId = bom.id;

    // 버전 "17" 모양 — 고객 사양(pcb_spec_inputs)은 전체가 오지만 크기 · 수량은 header.pcb_spec 에만 있고, Advance 라 잰 크기도 없다.
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({
      review: true, version14: true, orderId: ORDER, quoteId: QUOTE, ownerMbId: owner, ownerName: 'E2E 고객', files, partsQuoteRef: String(bomFixtureId),
    }) as unknown as Envelope;
    const { maxWidth, maxHeight, qty, ...customer } = envelope.header.user_edits.pcb_spec_inputs;
    customerSpec = { ...customer, currentKind: 'Advance' };
    Object.assign(envelope, { envelope_version: '17' });
    Object.assign(envelope.header, { title: TITLE, pcb_spec: { ...customerSpec, maxWidth, maxHeight, qty: Number(qty) } });
    envelope.header.user_edits.pcb_spec_inputs = customerSpec;
    Reflect.deleteProperty(blockOf(envelope, 'PCB').detail, 'width_mm');
    Reflect.deleteProperty(blockOf(envelope, 'PCB').detail, 'height_mm');
    const parts = blockOf(envelope, 'PARTS').detail;
    parts.lines = (parts.lines ?? []).slice(0, 2).map((line, index) => ({
      ...line,
      row_idx: index,
      mpn: index === 0 ? `E2E-R-${RUN_TAG}` : `E2E-C-${RUN_TAG}`,
      manufacturer: index === 0 ? 'Yageo' : 'Samsung',
      supplier: 'digikey',
      supplier_sku: index === 0 ? `E2E-R-${RUN_TAG}-ND` : `E2E-C-${RUN_TAG}-ND`,
    }));
    const { boundary, body } = buildSampleMultipart(envelope, files, { quoteId: QUOTE, orderId: ORDER });
    const sent = await fetch(`${API_URL}/api/smartsmt/quotes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${peerToken()}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: new Uint8Array(body),
    });
    expect(sent.status, await sent.text()).toBe(200);
    const row = (await prisma.spSmtQuote.findUnique({ where: { quoteId: QUOTE }, select: { id: true } })) as { id: bigint } | null;
    if (row === null) throw new Error('보낸 견적이 저장되지 않았습니다');
    quoteRowId = String(row.id);
    const refs = await smtPartRefs(ORDER);
    specId = refs.get('pcb') ?? 0n;
    cloneId = refs.get('parts') ?? 0n;
    firstQuoteId = ((await prisma.spOrderSpec.findUnique({ where: { id: specId }, select: { quoteId: true } })) as { quoteId: string }).quoteId;
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      // 사양을 고칠 때마다 견적(sp_quote)이 새로 생긴다 — 스펙이 마지막에 가리킨 것 말고도 이 시험이 만든 것을 지운다.
      await prisma.spQuote.deleteMany({ where: { OR: [{ revisedBy: ADMIN.mbId, revisedReason: TITLE }, { id: firstQuoteId }] } });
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

  test('① 버전 "17" — 크기가 header.pcb_spec 에만 와도 PCB 진행 건과 「PCB 제작」에 크기가 있다', async () => {
    const spec = (await getPrisma().spOrderSpec.findUnique({ where: { id: specId }, select: { specJson: true } })) as { specJson: Json };
    expect(spec.specJson).toMatchObject({ width: '80.500', length: '40.250', surfaceFinish: 'HASL(lead)', layers: '4' });

    const { page } = session;
    await openSmt(page);
    // 아직 고친 사양이 없다 — 패널에 그 줄이 없다.
    expect(await page.getByTestId('smt-panel-pcb-spec').count()).toBe(0);
    await page.getByTestId('smt-pcb-open').click();
    const text = ((await page.getByTestId('smt-pcb-spec').innerText()) ?? '').replace(/\s+/g, ' ');
    expect(text).toContain('80.5 X 40.25mm');
    expect(await page.getByTestId('smt-pcb-spec-edited').count()).toBe(0);
    expect(session.pageErrors).toEqual([]);
  });

  test('② 고친 사양 — SMT 상세가 표시하고, 확정하면 SmartSMT 읽기 주소에 smteyes 의 칸 · 값으로 실린다', async () => {
    const before = await readPeer();
    const revised = await reviseSpec({ surfaceFinish: 'enig', pcbThickness: '1.2', silkscreen: 'black', impedance: 'yes' });
    // 아직 보내지 않은 견적이라 풀 것이 없다.
    expect(revised).toMatchObject({ smtQuoteReopened: false });
    const detail = await api(admin(), 'GET', `/api/admin/smt/quotes/${quoteRowId}`);
    expect((detail.json as { data: { pcbSpecEdits: unknown } }).data.pcbSpecEdits).toEqual([
      { key: 'pcbThickness', value: '1.2', received: '1.6' },
      { key: 'silkscreen', value: '검정', received: '흰색' },
      { key: 'surfaceFinish', value: 'ENIG', received: 'HASL(lead)' },
    ]);

    const { page } = session;
    await openSmt(page);
    const panel = page.getByTestId('smt-panel-pcb-spec');
    expect((await panel.innerText()).replace(/\s+/g, ' ')).toBe('고친 PCB 사양 — PCB두께 · 실크색상 · 표면마감. 확정하면 고객 화면에도 이 값으로 보입니다.');
    await page.getByTestId('smt-pcb-open').click();
    const edited = page.getByTestId('smt-pcb-spec-edited');
    await edited.first().waitFor();
    expect(await edited.evaluateAll((marks) => marks.map((mark) => mark.getAttribute('title')))).toEqual(['고객이 보낸 값 1.6mm', '고객이 보낸 값 흰색', '고객이 보낸 값 HASL(lead)']);
    const spec = ((await page.getByTestId('smt-pcb-spec').innerText()) ?? '').replace(/\s+/g, ' ');
    for (const text of ['1.2mm', 'ENIG', '검정']) expect(spec).toContain(text);
    await snap(page, 'smt-sync-pcb-edited');
    await page.keyboard.press('Escape');
    // SmartSMT 원본으로 보면 고객이 보낸 사양 그대로다.
    await page.getByTestId('smt-view-source').click();
    await page.getByTestId('smt-pcb-open').click();
    await page.getByTestId('smt-pcb-spec').waitFor();
    expect(await edited.count()).toBe(0);
    expect(((await page.getByTestId('smt-pcb-spec').innerText()) ?? '')).toContain('HASL(lead)');
    await page.keyboard.press('Escape');

    await priceSmtPcbPart(admin(), ORDER);
    await confirmSmtBomPart(admin(), ORDER, 20_000);
    await confirmSmt();
    const after = await readPeer();
    expect(after.review_status).toBe('CONFIRMED');
    // 받은 견적서는 그대로다.
    expect(after.envelope).toEqual(before.envelope);
    const confirmed = after.confirmed_envelope;
    // 고친 칸만 바뀐다 — 수 칸 두께는 글자 칸에 맞추고, 받지 않는 칸(임피던스)은 싣지 않는다.
    expect(confirmed?.header.user_edits.pcb_spec_inputs).toEqual({ ...customerSpec, surfaceFinish: 'ENIG', pcbThickness: '1.2', thickness: 1.2, silkscreen: '검정' });
    expect(confirmed?.header.user_edits).not.toHaveProperty('_source');
    const paths = (confirmed?.staff_edits ?? []).map((edit) => edit.path);
    expect(paths.filter((path) => path.startsWith(SPEC_PATH))).toEqual([`${SPEC_PATH}.pcbThickness`, `${SPEC_PATH}.silkscreen`, `${SPEC_PATH}.surfaceFinish`]);
    // 부품은 바꾸지 않았다.
    expect(paths.filter((path) => path.startsWith(LINE_PATH))).toEqual([]);

    await openSmt(page);
    expect((await page.getByTestId('smt-panel-pcb-spec').innerText()).replace(/\s+/g, ' ')).toContain('고객 화면에도 이 값으로 보입니다.');
  });

  test('③ 확정한 뒤 — 가지 않는 칸은 고쳐도 그대로, 고객에게 가는 칸을 고치면 보낸 견적이 풀린다', async () => {
    expect(await reviseSpec({ width: '81' })).toMatchObject({ smtQuoteReopened: false });
    expect(await reviewStatus()).toBe('confirmed');

    // 화면에서 표면마감을 바꾼다 — 결과 창이 SMT 견적을 되돌렸다고 알린다.
    const { page } = session;
    await gotoApp(page, `/admin/pcb/cases/${String(specId)}?_t=${String(Date.now())}`);
    const edit = page.getByRole('button', { name: '사양 수정', exact: true });
    await page.locator('[data-spec-toggle], button:has-text("사양 수정")').first().waitFor();
    // 사양 표를 접어 둔 화면이면 펴야 단추가 보인다.
    if ((await edit.count()) === 0) await page.locator('[data-spec-toggle]').click();
    await edit.click();
    const dialog = page.getByRole('dialog').filter({ hasText: '제작 사양 수정' });
    await dialog.waitFor();
    // 지금 값(ENIG)이 든 칸이 표면마감이다 — 목록에 없는 값도 적을 수 있는 칸이라 글자로 바꾼다.
    const finish = await dialog.locator('input').evaluateAll((inputs) => inputs.findIndex((input) => /^enig$/i.test((input as HTMLInputElement).value) || /ENIG/.test((input as HTMLInputElement).value)));
    expect(finish, '표면마감 칸').toBeGreaterThanOrEqual(0);
    await dialog.locator('input').nth(finish).fill('osp');
    await page.keyboard.press('Tab');
    await dialog.locator('#spec-edit-reason').fill(TITLE);
    await dialog.getByRole('button', { name: '저장하고 재견적' }).click();
    const reopened = page.getByTestId('spec-smt-reopened');
    await reopened.waitFor();
    expect((await reopened.innerText()).replace(/\s+/g, ' ')).toContain('SMT 견적을 다시 확정해야 바뀐 사양이 고객 화면에 보입니다');
    await snap(page, 'smt-sync-spec-reopened');

    expect(await reviewStatus()).toBe('draft');
    // 고객에게 보이는 것은 검토 중으로 돌아간다 — SmartSMT 는 다시 확정한 뒤에 새 값을 읽는다.
    expect(await readPeer()).toMatchObject({ review_status: 'REVIEWING', confirmed_envelope: null });
    await confirmSmt();
    expect((await readPeer()).confirmed_envelope?.header.user_edits.pcb_spec_inputs).toMatchObject({ surfaceFinish: 'OSP', pcbThickness: '1.2' });
    expect(session.pageErrors).toEqual([]);
  });

  test('④ 부품을 바꾸면 네 칸의 경로가 함께 실린다 — 확정한 뒤 바꾸면 보낸 견적이 풀린다', async () => {
    const prisma = getPrisma();
    const mpn = `E2E-C2-${RUN_TAG}`;
    const candidateKey = `ik1:e2e-sync-${RUN_TAG.toLowerCase()}`;
    const offerKey = `ok2:e2e-sync-${RUN_TAG.toLowerCase()}`;
    const target = (await prisma.spBomQuoteItem.findFirst({ where: { quoteId: cloneId, rowIdx: 1 }, select: { id: true } })) as { id: bigint };
    // C1 의 후보 하나 — 지금과 같은 판매처(digikey)의 다른 품번.
    await prisma.spBomQuoteCandidate.create({
      data: {
        quoteId: cloneId, quoteItemId: target.id, candidateKey, technicalRank: 1, status: 'verified_exact', selectionMode: 'exact', safety: 'safe', autoEligible: true,
        mpn, manufacturerName: 'Samsung',
        payload: {
          candidateKey, identityKey: candidateKey, technicalRank: 1, technicalReviewRank: null, selectionRecommendation: 'preselect', reviewRecommended: false,
          status: 'verified_exact', selectionMode: 'exact', safety: 'safe', selectionEligibility: 'automatic', autoEligible: true, manualSelectable: true,
          selectionReasonCodes: ['verified_exact'], mpn, manufacturerName: 'Samsung', description: 'MLCC (e2e 후보)', category: 'capacitor', packageCode: null,
          lifecycleStatus: 'Active', lifecycleState: 'active', lifecycleCode: 'active', lastBuyDate: null, lifecycleSources: [], replacementSources: [],
          replacementForMpn: null, replacementType: null, datasheetUrl: null, imageUrl: null, identityConfidence: 1, specificationConfidence: 1, conflicts: [],
          missingRequirements: [], reasons: [], corroboratingSuppliers: ['digikey'], verifiedRequirementCount: 1, requiredRequirementCount: 1,
          requirementAssessments: [], verificationComplete: true, strictCategoryCoverage: true, technicalEvidenceKey: candidateKey.replace('ik1:', 'ek1:'),
          normalizedSpecs: {}, specComparisons: {}, packageComparison: { status: 'match' },
          offers: [{
            offerKey, supplier: 'digikey', offerKind: 'supplier_offer', supplierSku: `${mpn}-ND`, packaging: 'Cut Tape', stock: 5000, moq: 1, orderMultiple: 1,
            productUrl: null, leadTime: null, fetchedAt: '2026-08-11T00:00:00.000Z', priceBreaks: [{ qty: 1, price: 0.02, currency: 'USD' }],
            procurementDecision: {
              procurement_policy_version: 'supplier-procurement-decision-v1', procurement_mode: 'sample', offer_key_version: 'supplier-offer-key-v2',
              rank_scope: 'identity_and_technical_evidence', offer_key: offerKey, calculation_status: 'calculated', required_quantity: 100, order_quantity: 100,
              applied_price_break_quantity: 1, source_unit_price: 0.02, source_currency: 'USD', exchange_rate: 1400, target_currency: 'KRW', converted_unit_price: 28,
              line_total: 2800, stock_short: false, stock_short_quantity: 0, surplus_quantity: 0, excessive_order: false, price_rank: 1, purchase_fit_rank: 1,
              purchasable: true, recommendation: 'automatic', reason_codes: [],
            },
          }],
          procurementDecision: {
            procurement_policy_version: 'supplier-procurement-decision-v1', selection_application_policy_version: 'supplier-selection-application-v3',
            status: 'automatic_recommended', selection_application_state: 'automatic_selected', confirmation_required: false,
            unavailability_reason_policy_version: 'supplier-procurement-unavailability-v1', primary_unavailability_reason: null, required_quantity: 100,
            target_currency: 'KRW', currency_rate_snapshot_id: `e2e-sync-${RUN_TAG}`, currency_rate_as_of: '2026-08-11T09:00:00+09:00', currency_rate_source: 'e2e-fixture',
            technical_preselection_identity_key: candidateKey, technical_preselection_evidence_key: candidateKey.replace('ik1:', 'ek1:'),
            application_candidate_identity_key: candidateKey, application_candidate_evidence_key: candidateKey.replace('ik1:', 'ek1:'),
            technical_fallback_used: false, price_optimization_used: false, automatic_offer_key: offerKey, review_offer_key: null,
            recommendation_reason_codes: ['fixture-automatic'],
          },
          engineCandidates: [], procurementDisposition: 'eligible', quantityResolution: 'verified', dispositionReasonCodes: [],
        },
      },
    });
    const { updatedAt } = (await prisma.spBomQuote.findUnique({ where: { id: cloneId }, select: { updatedAt: true } })) as { updatedAt: Date };
    expect(await reviewStatus()).toBe('confirmed');
    // 고객 회신까지 확정한 BOM 이라 강제 변경이다.
    const picked = await api(admin(), 'POST', `/api/admin/bom-quotes/${String(cloneId)}/items/${String(target.id)}/selection`, {
      kind: 'candidate', candidateKey, offerKey, expectedQuoteUpdatedAt: updatedAt.toISOString(), force: true,
    });
    expect(picked.status, JSON.stringify(picked.json).slice(0, 300)).toBe(200);
    expect(await reviewStatus()).toBe('draft');
    expect((await readPeer()).confirmed_envelope).toBeNull();

    await confirmSmtBomPart(admin(), ORDER, 21_000);
    await confirmSmt();
    const { confirmed_envelope: confirmed } = await readPeer();
    if (confirmed === null) throw new Error('확정 견적서가 없습니다');
    const lines = blockOf(confirmed, 'PARTS').detail.lines ?? [];
    expect(lines[1]).toMatchObject({ row_idx: 1, mpn, manufacturer: 'Samsung', supplier: 'digikey', supplier_sku: `${mpn}-ND` });
    expect(lines[0]).toMatchObject({ row_idx: 0, mpn: `E2E-R-${RUN_TAG}`, supplier_sku: `E2E-R-${RUN_TAG}-ND` });
    // 품명 · 규격도 새 부품의 것이다 — 옛 품명이 새 품번 옆에 남지 않는다(§31). 바꾸지 않은 줄은 받은 글 그대로.
    const received = blockOf((await readPeer()).envelope, 'PARTS').detail.lines ?? [];
    expect(lines.map((line) => [line.name, line.spec])).toEqual([[received[0]?.name, received[0]?.spec], [mpn, 'Samsung / MLCC (e2e 후보)']]);
    const { page } = session;
    await openSmt(page);
    await page.getByTestId('smt-panel-sheet').click();
    await page.getByTestId('smt-parts-toggle').click();
    expect((await page.getByTestId('smt-part-1').innerText()).replace(/\s+/g, ' ')).toContain(`${mpn} Samsung / MLCC (e2e 후보)`);
    // 바꾼 부품의 단가 · 금액도 줄에 실린다(§29.4) — 그날 환율로 계산되므로 진행 건의 값과 견준다. 그대로인 줄은 받은 값이다.
    const bought = (await getPrisma().spBomQuoteItem.findFirst({
      where: { quoteId: (await smtPartRefs(ORDER)).get('parts') ?? 0n, rowIdx: 1 }, select: { selectedOffer: true, lineTotalKrw: true },
    })) as { selectedOffer: { unitPriceKrw: number }; lineTotalKrw: unknown };
    expect(bought.selectedOffer.unitPriceKrw).not.toBe(27.6);
    expect(lines.map((line) => [line.qty, line.unit_price, line.amount])).toEqual([[50, 12, 600], [100, bought.selectedOffer.unitPriceKrw, Math.round(Number(bought.lineTotalKrw))]]);
    // 제조사 · 판매처는 그대로지만 네 칸을 다 적는다 — SmartSMT 는 하나라도 빠진 줄을 고객 부품 그대로 둔다.
    const paths = (confirmed.staff_edits ?? []).map((edit) => edit.path).filter((path) => path.startsWith(LINE_PATH));
    expect(paths).toEqual(['unit_price', 'mpn', 'manufacturer', 'supplier', 'supplier_sku'].map((key) => `${LINE_PATH}[row_idx=1].${key}`));
  });

  test('⑤ [고객 화면] — 고른 smteyes 화면을 새 창에 보기 전용으로 연다. 못 열면 까닭을 말한다', async () => {
    const base = readApiEnv('SMARTSMT_BASE_URL');
    if (base === null) throw new Error('apps/api/.env 에 SMARTSMT_BASE_URL 이 없습니다');
    const origin = new URL(base).origin;
    const { context, page } = session;
    const opened: URL[] = [];
    // 진짜 비밀로 서명된 열람 표다 — smteyes 로 보내지 않고 여기서 받는다.
    await context.route((url) => url.origin === origin, async (route) => {
      opened.push(new URL(route.request().url()));
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<title>smteyes</title><h1>가로챈 화면</h1>' });
    });

    await openSmt(page);
    await page.getByTestId('smt-customer-view').click();
    const items = page.getByRole('menuitem');
    await items.first().waitFor();
    expect((await items.allInnerTexts()).map((text) => text.trim())).toEqual(['PCB', 'PART', 'SMT', 'Order', '견적서']);
    await snap(page, 'smt-sync-customer-view');
    const popup = page.waitForEvent('popup');
    await page.getByTestId('smt-customer-view-parts').click();
    const tab = await popup;
    await tab.getByText('가로챈 화면').waitFor();
    expect(opened).toHaveLength(1);
    const url = opened[0];
    if (url === undefined) throw new Error('smteyes 로 간 요청이 없습니다');
    expect(url.pathname).toBe('/auth/samplepcb');
    expect(Buffer.from(url.searchParams.get('state') ?? '', 'base64url').toString('utf8')).toBe(`/open?order=${ORDER}&view=parts`);
    const claims = JSON.parse(Buffer.from((url.searchParams.get('token') ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) as Json;
    expect(claims).toMatchObject({ aud: 'smartsmt-login', sub: ADMIN.mbId, smt_view: 'staff_readonly', order_id: ORDER, order_owner: owner });
    // 연 창은 이 화면을 만질 수 없다.
    expect(await tab.evaluate(() => window.opener === null)).toBe(true);
    await tab.close();

    // 연동이 설정되지 않은 서버 — 빈 창을 닫고 까닭을 말한다.
    const staffView = (target: URL): boolean => target.pathname.endsWith('/staff-view');
    await page.route(staffView, (route) =>
      route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'SMARTSMT_NOT_CONFIGURED', message: 'SmartSMT 주소 또는 공유 비밀이 설정되지 않았습니다' }) }),
    );
    const failed = page.waitForEvent('popup');
    await page.getByTestId('smt-customer-view').click();
    await page.getByTestId('smt-customer-view-quote').click();
    const blank = await failed;
    if (!blank.isClosed()) await blank.waitForEvent('close');
    expect((await page.getByTestId('smt-customer-view-error').innerText()).trim()).toBe('SmartSMT 주소 또는 공유 비밀이 설정되지 않았습니다');
    await page.unroute(staffView);
    expect(opened).toHaveLength(1);
    expect(session.pageErrors).toEqual([]);
  });
});
