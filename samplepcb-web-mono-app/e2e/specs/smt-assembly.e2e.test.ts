// SMT 조립 · 자재 입고 게이트 · 고객 진행 표시 · 고객 배송 (docs/SMARTSMT_INTEGRATION.md §13.7)
//
// 무엇을 지키는가:
//   ① 주문 전에는 조립이 없다. 결제된 의뢰는 '자재 준비' — 고객 주문내역이 파트마다의 단계를 말한다. 미입금이면 진행을 말하지 않는다
//   ② 자재 입고 게이트 — 시킨 파트(PCB)가 입고 확인되기 전에는 조립을 시작할 수 없다(MATERIALS_NOT_READY).
//      먼저 시작하려면 사유가 필요하다(NOTE_REQUIRED). PCB Case 의 입고 확인이 그대로 신호다
//   ②-2 사급 자재 입고(§13.13) — 시키지 않은 메탈마스크 · 부품은 고객이 보낸다. 담당자가 입고 확인(또는 받지 않음 + 사유)을
//      적어야 조립이 열린다. 되돌리면 다시 막힌다. 고객 주문내역이 "보내 주실 자재"를 말한다
//   ③ 조립 단계는 한 칸씩 올리고 내린다(조립 전 → 조립 중 → 검사 중 → 조립 완료) · 기록이 쌓인다
//   ④ 고객 배송 게이트 — 조립이 끝나지 않은 SMT 주문은 통합 주문의 force-status 로도 배송 · 완료할 수 없다
//   ⑤ 고객 주문내역(PHP) — 목록 · 줄 배지, 진행 카드, SMT 스텝퍼가 같은 단계를 보인다
//   ⑥ 관리자 화면 — 「주요 내용」의 PCBA 묶음에서 조립 완료 → 배송 처리 → 배송 완료. 주문 · 결제 큐가 이행 진행을 보인다.
//      배송한 뒤에는 조립 단계를 바꿀 수 없다
//
// 준비: PCB + SMT 만 시킨 견적서 1건을 SmartSMT 처럼 보내고 확정 · 카트에 담는다. 결제는 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮겨 만든다.
// PCB 의 발주 · 선적은 직접 넣는다(협력 트랙의 길은 pcb 여정이 본다) — 여기서는 그 결과를 SMT 가 어떻게 읽는지만 본다.
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-assembly
// 사전: API(3333) · 웹(5173) · nginx · PHP · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품(smartsmt:seed-anchor) · 협력1 조직 · e2e 고객 계정
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  BASE_URL,
  RUN,
  api,
  apiDir,
  cleanupPcbPos,
  cleanupSmtPartCases,
  confirmSmtWorkOrder,
  closeBrowser,
  createG5OrderFixture,
  createPcbPo,
  deleteOrderHard,
  disconnectPrisma,
  getPartner,
  getPrisma,
  gotoApp,
  newPhpSession,
  newSession,
  priceSmtPcbPart,
  requireCustomerCreds,
  signJwt,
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
const ORDER = `${PREFIX}ASM`;
const QUOTE = `Q-E2E-${RUN_TAG}-ASM`;
const TITLE = `E2E-조립-${RUN_TAG}`;
const BUYER = `E2E SMT ASM ${RUN_TAG}`;
const CART_ID = `7${String(Date.now())}`; // 시험용 장바구니 번호(이 실행만 쓴다)
const ANCHOR = 'sp-smt-assy';
const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
const CONFIRM = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 5000 }, customerNote: '', confirm: true };

interface Assembly {
  stage: string;
  materialsReady: boolean;
  waiting: string[];
  supplied: { kind: string; reason: string; lines: number | null; status: string; by: string | null; note: string | null }[];
  waitingSupplied: string[];
  next: string | null;
  prev: string | null;
  blockReason: string | null;
  odId: string | null;
  odStatus: string | null;
  canShip: boolean;
  canComplete: boolean;
  history: { from: string; to: string; by: string; note: string | null; forced: boolean }[];
}
interface Progress {
  track: string;
  ctId: number | null;
  projectName: string;
  stage: string;
  label: string;
  shortLabel: string;
}

let secret = '';
const admin = (): string => signJwt(ADMIN);
const peerToken = (): string => signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
const deleteStoredFile = async (pathToken: string): Promise<void> => {
  await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
};

describe.skipIf(!RUN)('SMT 조립 — 자재 입고 게이트 · 고객 진행 표시 · 고객 배송', () => {
  let session: E2eSession;
  let owner = '';
  let partnerId = 0n;
  let orderRowId = 0n;
  let quoteRowId = 0n;
  let smtCtId = 0;
  let odId = '';
  let specId = 0n;
  let poId = 0n;

  const detail = async (): Promise<{ assembly: Assembly | null; parts: { kind: string; requested: boolean; refId: number | null; received: boolean; summary: string | null }[] }> => {
    const res = await api(admin(), 'GET', `/api/admin/smt/quotes/${String(quoteRowId)}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { assembly: Assembly | null; parts: never[] } }).data;
  };
  const assemblyOf = async (): Promise<Assembly> => {
    const found = (await detail()).assembly;
    if (found === null) throw new Error('조립 카드가 없습니다');
    return found;
  };
  const move = (body: Record<string, unknown>) => api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/assembly`, body);
  const supply = (body: Record<string, unknown>) => api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/supplied`, body);
  /** 고객이 보는 진행 — 주문내역(PHP)이 부르는 그 API. */
  const progressOf = async (): Promise<Progress[]> => {
    const res = await api(signJwt({ mbId: owner }), 'GET', `/api/order-progress?odId=${odId}`);
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: { items: Progress[] } }).data.items;
  };
  const force = (target: string) => api(admin(), 'PATCH', `/api/admin/orders/${odId}/force-status`, { target });
  const setLine = async (ctStatus: string, odStatus: string): Promise<void> => {
    const prisma = getPrisma();
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET ct_status = ? WHERE ct_id = ?`, ctStatus, smtCtId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_order SET od_status = ? WHERE od_id = ?`, odStatus, odId);
  };
  const odStatusOf = async (): Promise<string> => {
    const rows = (await getPrisma().$queryRawUnsafe(`SELECT od_status FROM g5_shop_order WHERE od_id = ?`, odId)) as { od_status: string }[];
    return rows[0]?.od_status ?? '';
  };

  beforeAll(async () => {
    const found = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (found === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    secret = found;
    owner = requireCustomerCreds().id;
    partnerId = (await getPartner('협력1')).id;
    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    const prisma = getPrisma();

    // SmartSMT 처럼 보낸다 — PCB 와 SMT 만 시킨 의뢰(부품 · 메탈마스크는 고객이 보낸다).
    const files = sampleFiles();
    const envelope = buildSampleEnvelope({ review: true, orderId: ORDER, quoteId: QUOTE, ownerMbId: owner, ownerName: 'E2E 고객', files }) as {
      header: Record<string, unknown>;
    };
    envelope.header.title = TITLE;
    envelope.header.processes = ['pcb', 'smt'];
    const { boundary, body } = buildSampleMultipart(envelope, files, { quoteId: QUOTE, orderId: ORDER });
    const sent = await fetch(`${API_URL}/api/smartsmt/quotes`, {
      method: 'POST',
      headers: { authorization: `Bearer ${peerToken()}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: new Uint8Array(body),
    });
    expect(sent.status, await sent.text()).toBe(200);
    const order = (await prisma.spSmtOrder.findUnique({ where: { orderId: ORDER }, select: { id: true, latestQuoteId: true } })) as { id: bigint; latestQuoteId: bigint };
    orderRowId = order.id;
    quoteRowId = order.latestQuoteId;

    // 의뢰를 받을 때 PCB 파트의 Case 가 생긴다(docs §13.8). PCB 프로세스로 확정가를 넣어야 견적을 보낼 수 있다.
    specId = (await priceSmtPcbPart(admin(), ORDER)) ?? 0n;
    expect(specId).not.toBe(0n);
    // 확정 → 카트에 담는다(고객 토큰 + 시험용 장바구니 번호).
    expect((await api(admin(), 'PUT', `/api/admin/smt/quotes/${String(quoteRowId)}/review`, CONFIRM)).status).toBe(200);
    const placed = await api(signJwt({ mbId: owner, cartId: CART_ID }), 'POST', '/api/smt/orders/order', { orderIds: [ORDER] });
    expect(placed.status, JSON.stringify(placed.json)).toBe(200);
    smtCtId = (placed.json as { data: { orderedCtIds: number[] } }).data.orderedCtIds[0] ?? 0;
  });

  afterAll(async () => {
    const prisma = getPrisma();
    try {
      // PCB 파트 — 발주 · 선적(직접 넣은 것) → 프로젝트(스펙 · 견적 · 파일).
      if (poId !== 0n) await cleanupPcbPos([poId]);
      await cleanupSmtPartCases(PREFIX, deleteStoredFile);
      const parts = (await prisma.spSmtPart.findMany({ where: { orderRefId: orderRowId }, select: { kind: true, refId: true } })) as { kind: string; refId: bigint }[];
      for (const id of [...new Set([specId, ...parts.filter((part) => part.kind !== 'parts').map((part) => part.refId)])]) {
        if (id === 0n) continue;
        const spec = (await prisma.spOrderSpec.findUnique({ where: { id }, select: { quoteId: true } })) as { quoteId: string } | null;
        const files = (await prisma.spFile.findMany({ where: { refType: 'sp_order_spec', refId: id }, select: { pathToken: true } })) as { pathToken: string }[];
        for (const file of files) await deleteStoredFile(file.pathToken);
        await prisma.spFile.deleteMany({ where: { refType: 'sp_order_spec', refId: id } });
        await prisma.spOrderSpec.deleteMany({ where: { id, mbId: null } });
        if (spec !== null) await prisma.spQuote.deleteMany({ where: { id: spec.quoteId } });
      }
      // 영카트 — 시험용 주문 · 카트 줄 · 옵션 행.
      if (odId !== '') await deleteOrderHard(odId);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, ANCHOR, `smt-${String(orderRowId)}`);
      // SMT 의뢰 — 동봉 파일 · 의뢰(견적 · 확정 · 파트는 cascade) · 수신 기록.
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

  test('① 주문 전에는 생산이 없다 — 결제되면 자재 준비, 미입금이면 진행을 말하지 않는다', async () => {
    const prisma = getPrisma();
    // 장바구니에만 담긴 의뢰.
    expect((await detail()).assembly).toBeNull();
    expect((await move({ to: 'kitting' })).json).toMatchObject({ error: 'NOT_PAID' });

    // 결제를 만든다 — 시험용 주문 헤더(입금)에 SMT 카트 줄을 옮긴다.
    const fixture = await createG5OrderFixture(owner, BUYER);
    odId = fixture.odId;
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE ct_id = ?`, fixture.ctId);
    await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = '입금' WHERE ct_id = ?`, odId, smtCtId);

    // 시킨 파트는 PCB 뿐이다 — 메탈마스크 · 부품은 고객이 보내는 자재(사급)로 기다린다.
    const { assembly, parts } = await detail();
    expect(parts.map((part) => [part.kind, part.requested, part.received])).toEqual([
      ['pcb', true, false],
      ['stencil', false, false],
      ['parts', false, false],
    ]);
    expect(assembly).toMatchObject({
      stage: 'none', materialsReady: false, waiting: ['pcb'], waitingSupplied: ['stencil', 'parts'], assembled: true, arrived: 0, materialTotal: 3, waitingMates: [], next: 'kitting', prev: null, blockReason: null, odId, odStatus: '입금', canShip: false, canComplete: false, history: [],
    });
    expect(assembly?.supplied.map((item) => [item.kind, item.reason, item.status])).toEqual([
      ['stencil', 'not_ordered', 'waiting'],
      ['parts', 'not_ordered', 'waiting'],
    ]);
    // 고객 주문내역 — SMT 트랙 한 줄. PCB Case 는 있지만 아직 발주 전이다.
    expect(await progressOf()).toEqual([
      expect.objectContaining({ track: 'smt', ctId: smtCtId, projectName: TITLE, stage: 'smt_materials', label: '자재 준비 중 — PCB 발주 준비 · 보내 주실 자재(메탈마스크 · 부품) 입고 대기', shortLabel: '자재 준비' }),
    ]);

    // 미입금 — 생산을 시작할 수 없고, 고객에게 진행을 말하지 않는다(돈이 먼저다).
    await setLine('주문', '주문');
    expect(await assemblyOf()).toMatchObject({ blockReason: 'NOT_PAID', next: null });
    const unpaid = await move({ to: 'kitting', force: true, note: '미입금 강제' });
    expect(unpaid.status).toBe(409);
    expect(unpaid.json).toMatchObject({ error: 'NOT_PAID' });
    expect(await progressOf()).toEqual([]);
    await setLine('입금', '입금');
  });

  test('② 자재 입고 게이트 — PCB 가 입고 확인되기 전에는 생산을 시작할 수 없다', async () => {
    const prisma = getPrisma();
    // PCB Case 는 의뢰를 받을 때 이미 생겼다 — 다시 만들 수 없다.
    const again = await api(admin(), 'POST', `/api/admin/smt/orders/${String(orderRowId)}/parts`, { kind: 'pcb' });
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ error: 'ALREADY_EXISTS' });

    // 발주(생산 중) — 협력 트랙의 단계가 고객 문구에 실린다.
    const po = (await createPcbPo({ specId, partnerId, status: 'producing' })) as { id: bigint };
    poId = po.id;
    expect((await progressOf())[0]).toMatchObject({ stage: 'smt_materials', label: '자재 준비 중 — PCB 생산 중 · 보내 주실 자재(메탈마스크 · 부품) 입고 대기' });
    expect(await assemblyOf()).toMatchObject({ materialsReady: false, waiting: ['pcb'] });

    // 자재 전에는 시작하지 않는다 — 강제는 사유가 있어야 한다.
    const refused = await move({ to: 'kitting' });
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'MATERIALS_NOT_READY' });
    expect((await move({ to: 'kitting', force: true })).json).toMatchObject({ error: 'NOTE_REQUIRED' });
    expect((await assemblyOf()).stage).toBe('none');

    // 생산 완료 → 선적(운송 중) — 아직 입고가 아니다.
    await prisma.spPcbPo.update({ where: { id: poId }, data: { status: 'produced' } });
    const shipment = (await prisma.spPcbShipment.create({
      data: { poId, specId, mode: 'domestic', status: 'shipping', receiverKind: 'admin', shippedAt: new Date(), pos: { create: { poId } } },
      select: { id: true },
    })) as { id: bigint };
    expect((await progressOf())[0]?.label).toBe('자재 준비 중 — PCB 입고 중 · 보내 주실 자재(메탈마스크 · 부품) 입고 대기');
    expect((await move({ to: 'kitting' })).json).toMatchObject({ error: 'MATERIALS_NOT_READY' });

    // 입고 확인 — PCB Case 가 하던 그 확인이 시킨 파트의 신호다. 고객이 보낼 자재가 남아 생산은 아직 열리지 않는다.
    await prisma.spPcbShipment.update({ where: { id: shipment.id }, data: { status: 'delivered', receivedAt: new Date() } });
    const { assembly, parts } = await detail();
    expect(parts[0]).toMatchObject({ kind: 'pcb', received: true });
    expect(parts[0]?.summary).toContain('입고 완료');
    expect(assembly).toMatchObject({ stage: 'none', materialsReady: false, waiting: [], waitingSupplied: ['stencil', 'parts'], arrived: 1, materialTotal: 3, next: 'kitting' });
    expect((await progressOf())[0]).toMatchObject({
      stage: 'smt_materials',
      label: '자재 준비 중 — PCB 입고 완료 · 보내 주실 자재(메탈마스크 · 부품) 입고 대기',
      shortLabel: '자재 준비',
    });
    expect((await move({ to: 'kitting' })).json).toMatchObject({ error: 'MATERIALS_NOT_READY' });
  });

  test('②-2 사급 자재 입고 — 고객이 보낸 자재의 입고를 적어야 생산이 열린다', async () => {
    // 시킨 파트(PCB)는 사급이 아니다 · 모르는 종류는 받지 않는다.
    const notExpected = await supply({ kind: 'pcb', action: 'received' });
    expect(notExpected.status).toBe(409);
    expect(notExpected.json).toMatchObject({ error: 'NOT_EXPECTED' });
    expect((await supply({ kind: 'smt', action: 'received' })).status).toBe(400);
    // 대기 중인 것은 되돌릴 것이 없다.
    expect((await supply({ kind: 'parts', action: 'undone' })).json).toMatchObject({ error: 'INVALID_TRANSITION' });

    // 메탈마스크 — 받지 않는다(보유품 재사용). 사유가 있어야 한다.
    expect((await supply({ kind: 'stencil', action: 'waived' })).json).toMatchObject({ error: 'NOTE_REQUIRED' });
    const waived = await supply({ kind: 'stencil', action: 'waived', note: '보유 메탈마스크 재사용' });
    expect(waived.status, JSON.stringify(waived.json)).toBe(200);
    expect((waived.json as { data: { assembly: Assembly } }).data.assembly).toMatchObject({ materialsReady: false, waitingSupplied: ['parts'] });
    // 받지 않기로 한 자재는 고객에게 말하지 않는다.
    expect((await progressOf())[0]?.label).toBe('자재 준비 중 — PCB 입고 완료 · 보내 주실 자재(부품) 입고 대기');

    // 부품 — 관리자 화면 「주요 내용」의 PARTS 묶음에서 입고 확인을 적는다.
    const page = session.page;
    // 「발주·EQ」 탭(§21)에도 같은 자재가 선다 — 보기만 한다. 사급의 입고와 조립은 「선적·입고」 탭의 일이다(§22).
    await gotoApp(page, `/admin/smt/quotes/${String(quoteRowId)}?view=po`);
    const line = (kind: string) => page.getByTestId(`smt-po-line-${kind}`);
    await line('parts').waitFor();
    expect(await line('parts').getByTestId('smt-po-line-state').innerText()).toBe('고객 제공 · 입고 대기');
    expect(await line('stencil').getByTestId('smt-po-line-state').innerText()).toBe('받지 않음');
    expect(await line('stencil').getByTestId('smt-po-line-partner').innerText(), '적어 둔 사유').toContain('보유 메탈마스크 재사용');
    for (const testId of ['smt-po-line-receive', 'smt-po-line-undo', 'smt-po-line-waive', 'smt-po-assembly']) expect(await page.getByTestId(testId).count(), testId).toBe(0);
    await snap(page, 'smt-po-detail-supplied');
    // 「선적·입고」 탭(§22) — 사급은 여기서 입고를 적는다(대화상자만 열어 보고 닫는다). 다 들어오기 전에는 생산으로 보내지 않는다.
    await page.locator('[data-testid="smt-view-tabs"] [data-tab="logistics"]').click();
    const logi = (key: string) => page.getByTestId(`smt-logi-line-${key}`);
    await logi('parts-customer').waitFor();
    expect((await page.getByTestId('smt-logi-count').innerText()).trim()).toBe('입고 2 / 3');
    expect(await logi('parts-customer').getByTestId('smt-logi-line-supply').innerText()).toBe('사급');
    expect(await logi('parts-customer').getByTestId('smt-logi-line-state').innerText()).toBe('입고 대기');
    expect(await logi('stencil-customer').getByTestId('smt-logi-line-state').innerText()).toBe('받지 않음');
    expect(await logi('stencil-customer').getByTestId('smt-logi-line-note').innerText(), '적어 둔 사유').toBe('보유 메탈마스크 재사용');
    await logi('stencil-customer').getByTestId('smt-logi-line-undo').waitFor();
    expect(await page.getByTestId('smt-logi-ready').count()).toBe(0);
    await snap(page, 'smt-logi-detail-supplied');
    await logi('parts-customer').getByTestId('smt-logi-line-receive').click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    // 「생산·납품」 탭(§23) — 무엇을 기다리는지 말하고, 먼저 시작하려면 사유를 묻는다.
    await page.locator('[data-testid="smt-view-tabs"] [data-tab="production"]').click();
    await page.getByTestId('smt-production').waitFor();
    expect((await page.getByTestId('smt-production-stage').innerText()).trim()).toBe('자재 대기');
    expect((await page.getByTestId('smt-production-lacking').innerText()).trim()).toContain('(입고 2 / 3) — 부품(사급)');
    expect(await page.getByTestId('smt-production-note').count(), '같은 말을 두 번 하지 않는다').toBe(0);
    expect((await page.getByTestId('smt-production-next').innerText()).trim()).toBe('자재 입고 전 시작…');
    await page.getByTestId('smt-production-logistics').click();
    await page.getByTestId('smt-logi-table').waitFor();

    await gotoApp(page, `/admin/smt/quotes/${String(quoteRowId)}?view=quote`);
    const partsRow = page.getByTestId('smt-part-parts');
    await partsRow.waitFor();
    expect((await page.getByTestId('smt-fulfillment-count').innerText()).trim()).toContain('사급 1 / 2');
    // 묶음마다 자기 진행 줄을 가진다(§18).
    for (const kind of ['pcb', 'parts', 'stencil']) {
      expect(await page.getByTestId(`smt-group-${kind}`).getByTestId(`smt-part-${kind}`).count(), kind).toBe(1);
    }
    expect((await page.getByTestId('smt-part-stencil').getByTestId('smt-supplied-status').innerText()).trim()).toBe('받지 않음');
    expect((await page.getByTestId('smt-part-stencil').getByTestId('smt-supplied-text').innerText()).trim()).toContain('보유 메탈마스크 재사용');
    expect((await partsRow.getByTestId('smt-supplied-status').innerText()).trim()).toBe('입고 대기');
    expect((await page.getByTestId('smt-assembly-note').innerText()).trim()).toBe('입고 대기: 부품(사급)');
    await snap(page, 'smt-supplied-waiting');
    await partsRow.getByTestId('smt-supplied-receive').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('textarea').fill('부품 박스 1개 도착, 수량 확인');
    await snap(page, 'smt-supplied-dialog');
    await dialog.getByRole('button', { name: '입고 확인', exact: true }).click();
    await partsRow.getByTestId('smt-supplied-undo').waitFor({ timeout: 30_000 });
    expect((await partsRow.getByTestId('smt-supplied-status').innerText()).trim()).toBe('입고 확인');
    expect((await partsRow.getByTestId('smt-supplied-text').innerText()).trim()).toContain('부품 박스 1개 도착, 수량 확인');
    expect((await page.getByTestId('smt-fulfillment-count').innerText()).trim()).toContain('사급 2 / 2');
    expect((await page.getByTestId('smt-assembly-note').innerText()).trim()).toMatch(/^작업지시서의 남은 \d+줄을 확인하면 검수를 마칠 수 있습니다$/);
    await snap(page, 'smt-supplied-received');

    // 견적서에 메탈마스크가 아예 없어도(줄 · 조달 칸 없음) 고객이 보내는 자재의 입고를 적는 자리라 묶음이 남는다 — 금액은 없다.
    const isDetail = (url: URL): boolean => url.pathname === `/api/admin/smt/quotes/${String(quoteRowId)}`;
    await page.route(isDetail, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: { envelope: { header: Record<string, unknown>; quote: { lines: { code?: string }[] } } } };
      const { header, quote } = body.data.envelope;
      delete header.metal_mask_supply;
      quote.lines = quote.lines.filter((line) => line.code?.startsWith('STN-') !== true);
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await page.getByTestId('smt-group-stencil').getByTestId('smt-part-stencil').waitFor();
    expect(await page.getByTestId('smt-group-stencil').getByTestId('smt-stencil').count()).toBe(0);
    expect((await page.getByTestId('smt-group-stencil-amount').innerText()).trim()).toBe('—');
    await page.unroute(isDetail);

    const ready = await assemblyOf();
    expect(ready).toMatchObject({ stage: 'none', materialsReady: true, waiting: [], waitingSupplied: [], arrived: 3, materialTotal: 3, next: 'kitting' });
    expect(ready.supplied.map((item) => [item.kind, item.status, item.by, item.note])).toEqual([
      ['stencil', 'waived', 'e2e-admin', '보유 메탈마스크 재사용'],
      ['parts', 'received', 'e2e-admin', '부품 박스 1개 도착, 수량 확인'],
    ]);
    expect((await progressOf())[0]).toMatchObject({ stage: 'smt_materials_ready', label: '자재 입고 완료 — 조립 대기', shortLabel: '자재 입고 완료' });

    // 적힌 것은 되돌린 뒤에 다시 적는다 — 되돌리면 생산이 다시 막힌다.
    expect((await supply({ kind: 'parts', action: 'received' })).json).toMatchObject({ error: 'INVALID_TRANSITION' });
    expect((await supply({ kind: 'parts', action: 'undone' })).status).toBe(200);
    expect((await move({ to: 'kitting' })).json).toMatchObject({ error: 'MATERIALS_NOT_READY' });
    expect((await progressOf())[0]?.label).toBe('자재 준비 중 — PCB 입고 완료 · 보내 주실 자재(부품) 입고 대기');
    expect((await supply({ kind: 'parts', action: 'received', note: '다시 셈 — 이상 없음' })).status).toBe(200);
    expect(await assemblyOf()).toMatchObject({ materialsReady: true, waitingSupplied: [] });
    // 기록은 덧붙이기만 한다.
    const events = (await getPrisma().spSmtSupplied.findMany({ where: { orderRefId: orderRowId }, orderBy: { id: 'asc' }, select: { kind: true, action: true } })) as { kind: string; action: string }[];
    expect(events.map((event) => `${event.kind}:${event.action}`)).toEqual(['stencil:waived', 'parts:received', 'parts:undone', 'parts:received']);
  });

  test('③ 생산 단계는 한 칸씩 올리고 내린다 — 기록이 쌓인다', async () => {
    // 자재 검수 — 작업지시서를 모두 확인해야 넘어간다(§23.6).
    expect((await move({ to: 'kitting' })).json).toMatchObject({ error: 'CHECK_INCOMPLETE' });
    await confirmSmtWorkOrder(admin(), orderRowId);
    // 키팅 — 우리 안의 준비라 고객에게는 그대로 자재가 말한다(§23).
    const kitting = await move({ to: 'kitting' });
    expect(kitting.status, JSON.stringify(kitting.json)).toBe(200);
    expect((kitting.json as { data: { assembly: Assembly } }).data.assembly).toMatchObject({ stage: 'kitting', next: 'assembling', prev: 'none', canShip: false });
    expect((await progressOf())[0]).toMatchObject({ stage: 'smt_materials_ready', shortLabel: '자재 입고 완료' });
    const started = await move({ to: 'assembling' });
    expect(started.status, JSON.stringify(started.json)).toBe(200);
    expect((started.json as { data: { assembly: Assembly } }).data.assembly).toMatchObject({ stage: 'assembling', next: 'inspecting', prev: 'kitting', canShip: false });
    expect((await progressOf())[0]).toMatchObject({ stage: 'smt_assembling', label: 'SMT 조립 중', shortLabel: '조립 중' });

    // 두 칸은 안 된다.
    const skipped = await move({ to: 'done' });
    expect(skipped.status).toBe(409);
    expect(skipped.json).toMatchObject({ error: 'INVALID_TRANSITION' });
    expect((await move({ to: 'shipping' })).status).toBe(400);

    expect((await move({ to: 'inspecting', note: '1차 실장 끝' })).status).toBe(200);
    expect((await move({ to: 'done' })).status).toBe(200);
    expect(await assemblyOf()).toMatchObject({ stage: 'done', next: null, prev: 'inspecting', canShip: true, canComplete: false });
    expect((await progressOf())[0]).toMatchObject({ stage: 'smt_assembled', label: '조립 완료 — 배송 준비 중' });

    // 내려서 고친다 — 검사 중으로.
    expect((await move({ to: 'inspecting', note: '재검사' })).status).toBe(200);
    const assembly = await assemblyOf();
    expect(assembly).toMatchObject({ stage: 'inspecting', next: 'done', prev: 'assembling', canShip: false });
    expect(assembly.history.map((event) => [event.from, event.to, event.by, event.note, event.forced])).toEqual([
      ['none', 'kitting', 'e2e-admin', null, false],
      ['kitting', 'assembling', 'e2e-admin', null, false],
      ['assembling', 'inspecting', 'e2e-admin', '1차 실장 끝', false],
      ['inspecting', 'done', 'e2e-admin', null, false],
      ['done', 'inspecting', 'e2e-admin', '재검사', false],
    ]);
    // 주문 상태(od)는 건드리지 않는다.
    expect(await odStatusOf()).toBe('입금');
  });

  test('④ 고객 배송 게이트 — 생산이 끝나지 않은 SMT 주문은 배송 · 완료할 수 없다', async () => {
    for (const target of ['배송', '완료']) {
      const refused = await force(target);
      expect(refused.status, target).toBe(409);
      expect(refused.json).toMatchObject({ error: 'SMT_ASSEMBLY_INCOMPLETE' });
    }
    expect(await odStatusOf()).toBe('입금');
    // 다른 전이는 막지 않는다(준비 등 배송 전 상태).
    expect((await force('준비')).status).toBe(200);
    expect((await force('입금')).status).toBe(200);
  });

  test('⑤ 고객 주문내역 — 목록 · 줄 배지, 진행 카드, SMT 스텝퍼가 같은 단계를 보인다', async () => {
    const customer = await newPhpSession(requireCustomerCreds());
    try {
      const page = customer.page;
      await page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${odId}`, { waitUntil: 'domcontentloaded' });
      const view = await page.evaluate(() => {
        const text = (el: Element | null | undefined): string => (el?.textContent ?? '').trim().replace(/\s+/g, ' ');
        return {
          track: document.querySelector('.sp-steps-wrap')?.getAttribute('data-track') ?? '',
          steps: [...document.querySelectorAll('.sp-steps__item .sp-steps__dot')].map((el) => text(el)),
          current: text(document.querySelector('.sp-steps__item.is-current .sp-steps__dot')),
          line: text(document.querySelector('#sod_fin_list td[headers="th_itst"]')),
          cardQuiet: document.querySelector('#sp_progress_wrap')?.classList.contains('is-quiet') ?? null,
          cardTitle: text(document.querySelector('#sp_progress_wrap h2')),
          card: [...document.querySelectorAll('#sp_progress_wrap .sp_eq_badge')].map((el) => ({ label: text(el), cls: el.className })),
        };
      });
      expect(view.track).toBe('smt');
      expect(view.steps).toEqual(['입금확인', '입금완료', '자재 준비', '자재 입고', '조립 · 검사', '조립 완료', '상품배송', '배송완료']);
      expect(view.current).toBe('조립 · 검사');
      expect(view.line).toBe('검사 중');
      // SMT 주문은 줄이 하나여도 진행 카드를 보인다(긴 문구).
      expect(view.cardQuiet).toBe(false);
      expect(view.cardTitle).toBe('진행 상황');
      expect(view.card).toEqual([{ label: 'SMT 조립 검사 중', cls: expect.stringContaining('sp_stage_smt_inspecting') }]);
      await snap(page, 'smt-assembly-customer-detail');

      // SMT 탭 — 시험용 주문 번호는 자릿수가 달라 첫 쪽에 없을 수 있고, 같은 고객의 SMT 주문(단계 견본 등)이 많으면 뒤로 밀린다. 쪽을 넘겨 찾는다.
      let listed = '';
      for (let at = 1; at <= 10 && listed === ''; at += 1) {
        await page.goto(`${BASE_URL}/shop/orderinquiry.php?track=smt&page=${String(at)}`, { waitUntil: 'domcontentloaded' });
        listed = await page.evaluate((id: string) => {
          const row = [...document.querySelectorAll('tr')].find((tr) => (tr.textContent ?? '').includes(id));
          return (row?.querySelector('.sod_col_status span')?.textContent ?? '').trim();
        }, odId);
      }
      expect(listed).toBe('검사 중');
      await snap(page, 'smt-assembly-customer-list');
    } finally {
      await customer.close();
    }
  });

  test('⑥ 관리자 화면 — 조립 검사 완료 → 배송 처리 → 배송 완료, 배송 뒤에는 단계를 바꿀 수 없다', async () => {
    const page = session.page;
    // 주문 · 결제 큐가 이행 진행을 보인다.
    await gotoApp(page, '/admin/smt/orders?tab=paid');
    const queueRow = page.getByTestId(`smt-payment-${odId}`);
    await queueRow.waitFor();
    expect((await queueRow.getByTestId('smt-payment-progress').innerText()).trim()).toBe('검사 중');
    await snap(page, 'smt-assembly-admin-queue');

    await gotoApp(page, `/admin/smt/quotes/${String(quoteRowId)}`);
    const row = page.getByTestId('smt-assembly-track');
    await row.waitFor();
    expect((await page.getByTestId('smt-fulfillment-count').innerText()).trim()).toContain('파트 1 / 1 · 입고 1 / 1');
    expect(await page.getByTestId('smt-part-pcb').getByTestId('smt-part-received').count()).toBe(1);
    expect((await row.getByTestId('smt-assembly-stage').innerText()).trim()).toBe('조립 검사 중');
    expect(await row.getByTestId('smt-assembly-ship').count()).toBe(0);
    // 「견적」 탭에서는 생산이 PCBA 묶음의 진행 줄이다(§18). 지난 이력은 접혀 있다 — 눌러야 보인다.
    expect(await page.getByTestId('smt-group-pcba').getByTestId('smt-assembly-track').count()).toBe(1);
    expect(await row.getByTestId('smt-assembly-history').count()).toBe(0);
    expect((await row.getByTestId('smt-assembly-history-toggle').innerText()).trim()).toBe('이력 5건');
    await row.getByTestId('smt-assembly-history-toggle').click();
    expect(await row.getByTestId('smt-assembly-history').locator('> li').count()).toBe(5);
    await snap(page, 'smt-assembly-admin-inspecting');

    // 조립 검사 완료 → 배송 처리가 열린다.
    expect((await row.getByTestId('smt-assembly-next').innerText()).trim()).toBe('조립 검사 완료');
    await row.getByTestId('smt-assembly-next').click();
    await row.getByTestId('smt-assembly-ship').waitFor({ timeout: 30_000 });
    expect((await row.getByTestId('smt-assembly-stage').innerText()).trim()).toBe('배송 준비');
    expect(await row.getByTestId('smt-assembly-next').count()).toBe(0);
    await snap(page, 'smt-assembly-admin-done');

    await row.getByTestId('smt-assembly-ship').click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await dialog.locator('#pcb-ship-company').fill('CJ대한통운');
    await dialog.locator('#pcb-ship-invoice').fill(`E2E${RUN_TAG}`);
    await snap(page, 'smt-assembly-admin-ship-dialog');
    await dialog.getByRole('button', { name: '배송 처리', exact: true }).click();
    await row.getByTestId('smt-assembly-complete').waitFor({ timeout: 30_000 });
    expect(await odStatusOf()).toBe('배송');
    // 배송한 뒤에는 조립 단계를 바꿀 수 없다 — 단추가 없고 서버도 거절한다.
    expect(await row.getByTestId('smt-assembly-revert').count()).toBe(0);
    expect(await row.getByTestId('smt-assembly-ship').count()).toBe(0);
    const locked = await move({ to: 'inspecting' });
    expect(locked.status).toBe(409);
    expect(locked.json).toMatchObject({ error: 'ORDER_SHIPPED' });
    expect(await assemblyOf()).toMatchObject({ stage: 'done', blockReason: 'ORDER_SHIPPED', canShip: false, canComplete: true, odStatus: '배송' });
    // 사급 자재 입고도 잠긴다 — 되돌리기 단추가 없고 서버도 거절한다.
    expect(await page.getByTestId('smt-supplied-undo').count()).toBe(0);
    expect((await supply({ kind: 'parts', action: 'undone' })).json).toMatchObject({ error: 'ORDER_SHIPPED' });
    // 배송 뒤에는 주문 상태가 정본 — 진행 카드를 접는다.
    expect(await progressOf()).toEqual([]);
    await snap(page, 'smt-assembly-admin-shipped');

    // 배송 완료.
    await row.getByTestId('smt-assembly-complete').click();
    const confirm = page.getByRole('alertdialog');
    await confirm.waitFor();
    await confirm.getByRole('button', { name: '확인', exact: true }).click();
    await row.getByTestId('smt-assembly-complete').waitFor({ state: 'detached', timeout: 30_000 });
    expect(await odStatusOf()).toBe('완료');
    expect(await assemblyOf()).toMatchObject({ stage: 'done', canShip: false, canComplete: false, odStatus: '완료' });
    await snap(page, 'smt-assembly-admin-completed');
  });
});
