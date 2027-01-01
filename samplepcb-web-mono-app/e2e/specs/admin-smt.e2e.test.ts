// SMT 관리자 화면 — 견적관리 목록 · 견적 상세 · 연동 상태 (docs/SMARTSMT_INTEGRATION.md §4.6 · §15)
//
// 무엇을 지키는가:
//   ① 목록(§15): 주문 단위 한 줄 · 처음 여는 탭은 「견적 보내기 전」 · 조달 방식 · 트랙마다의 검토 상태 · 희망 납기 ·
//      확정 전 금액은 '추정', 추정도 없으면 '미정'(0원이 아니다) · 지난 견적번호로 찾기 · 옛 주소(/smt/pricing) 넘김
//   ② 상세: 금액(통합 합계) · 견적 줄 · 블록 사유("합계에 드는가") · 동봉 파일 · 이력, 파일 내려받기가 실제 내용을 준다
//   ③ 이력에서 이전 견적으로 옮겨 가고 '최신 견적 아님'이 붙는다, 목록 복귀가 검색을 지킨다
//   ④ 연동 상태에 수신 기록이 보인다(SmartSMT 가 보낸 시도)
//   ⑤ 가져오기 대화상자가 실패하면 입력을 둔 채 서버 문장을 보인다
//   ⑦ 부품 블록 ↔ BOM 견적(§12.17 · §12.18): 견적서의 부품 견적 번호가 서비스 계정의 BOM 견적이면 부품 구매 카드가 그 견적으로 잇고,
//      가격 없는 줄에 BOM 의 검토 상태 · 후보 수를 붙인다. 「부품 품목 확인」(BOM 상세와 같은 표 · 후보 서랍)에서 확인을 기록하고 부품을 고른다 —
//      작성 중(draft)인 서비스 계정 견적이라도 되고 상태는 그대로다. 고객의 작성 중 견적은 막힌다. 줄이 어긋나거나 견적이 없으면 알린다
//   ⑧ 견적 확정(§9 · §12.21): 화면에서 항목 금액을 고쳐 임시 저장 · 확정 · 되돌리기(총액은 계산돼 나온다), 부품 줄의 수량 · 단가,
//      「추가 작업 · 검사」 카드의 체크(켜면 단가 × 세트 수가 확정 금액에 든다 — X-ray · FCT 는 둘 중 하나 · 지그 제작비 · 요율 없는 세척은 금액 입력),
//      「부품 구매」 카드의 [BOM 단가 가져오기](BOM 에서 고른 수량 · 단가를 확정의 부품 줄로)
//   ⑨ 견적서 버전 "14"(§12.22): 수삽 카드의 부품별 핀 수(pins_by_ref), 부품 구매 카드의 대체품(substitute — 원래 품번은 BOM 견적 원본),
//      상세 머리의 견적 단계(send_stage). 옛 견적서에는 그 칸이 없다고 알린다
//   ⑥ 주문 삭제(하드, §11): 목록의 선택 삭제 · 상세의 한 건 삭제 — 확정한 주문도 안내만 하고 지운다,
//      견적 · 확정 · sp_file 행 · 파일서버 파일까지 사라진다(취소하면 그대로)
//
// 준비: 수신 주소(POST /api/smartsmt/quotes)에 견적 4건을 SmartSMT 처럼 보낸다(가짜 견본 + SmartSMT 전용 토큰).
//   (a) 주문 A 정상  (b) 주문 A 두 번째 견적 — 검토 필요 + 합계 막힘  (c) 주문 C 파일 없이  (d) 주문 D 우리 회원이 아닌 주인
// 주문 번호는 SIM-E2E-<실행 꼬리>- 로 시작한다. 정리(afterAll)는 실패해도 돌고, 이 실행이 만든 것만 지운다:
//   파일서버 파일 → sp_file(refType sp_smt_quote) → sp_smt_order(견적은 cascade) → sp_smt_receive_log(이 주문 번호).
//
// ⚠ 가져오기 시험(⑤)은 실제 SmartSMT 개발 서버로 나간다 — 한 번만 부른다. 2026-11-13 현재 SmartSMT 가 아직
//   X-API-Key 방식이라 SMARTSMT_AUTH_REJECTED 가 온다(토큰 방식으로 바뀌면 404 NOT_FOUND 가 온다 — 둘 다 실패 문장).
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run admin-smt
// 사전: API(3333) · 웹(5173, nginx local-web) · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 파일서버
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Page } from 'playwright-core';
import {
  API_URL,
  BASE_URL,
  RUN,
  api,
  apiDir,
  closeBrowser,
  disconnectPrisma,
  getPrisma,
  newSession,
  cleanupSmtPartCases,
  priceSmtPcbPart,
  signJwt,
  snap,
  type E2eSession,
} from '../helpers';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../../apps/api/src/lib/smartsmt-sample';
import type { SmartsmtSampleOptions } from '../../apps/api/src/lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

/** apps/api/.env 의 값 하나 — 비밀은 로그·단언 메시지에 싣지 않는다. */
function readApiEnv(key: string): string | null {
  const text = readFileSync(join(apiDir, '.env'), 'utf8');
  const value = new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  return value === '' ? null : value;
}

const RUN_TAG = Date.now().toString(36).toUpperCase();
const PREFIX = `SIM-E2E-${RUN_TAG}-`;
const ORDER_A = `${PREFIX}A`;
const ORDER_C = `${PREFIX}C`;
const ORDER_D = `${PREFIX}D`;
const ORDER_E = `${PREFIX}E`;
const ORDER_F = `${PREFIX}F`;
const ORDER_G = `${PREFIX}G`;
const ORDER_H = `${PREFIX}H`;
const ORDER_I = `${PREFIX}I`;
const ORDER_J = `${PREFIX}J`;
const ORDER_K = `${PREFIX}K`;
const QUOTE_A1 = `Q-E2E-${RUN_TAG}-A1`;
const QUOTE_A2 = `Q-E2E-${RUN_TAG}-A2`;
const QUOTE_C1 = `Q-E2E-${RUN_TAG}-C1`;
const QUOTE_D1 = `Q-E2E-${RUN_TAG}-D1`;
const QUOTE_E1 = `Q-E2E-${RUN_TAG}-E1`;
const QUOTE_F1 = `Q-E2E-${RUN_TAG}-F1`;
const QUOTE_G1 = `Q-E2E-${RUN_TAG}-G1`;
const QUOTE_H1 = `Q-E2E-${RUN_TAG}-H1`;
const QUOTE_I1 = `Q-E2E-${RUN_TAG}-I1`;
const QUOTE_J1 = `Q-E2E-${RUN_TAG}-J1`;
const QUOTE_K1 = `Q-E2E-${RUN_TAG}-K1`;
// 부품 블록이 가리킬 BOM 견적(서비스 계정 소유) — 이 실행이 만들고 지운다.
const BOM_TITLE = `[SMT e2e] 부품 견적 ${RUN_TAG}`;
const SERVICE_MB_ID = process.env.SVC_BOM_MB_ID ?? readApiEnv('SVC_BOM_MB_ID') ?? 'apibot';
const NON_MEMBER = `sim-e2e-nobody-${RUN_TAG.toLowerCase()}`;

const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? readApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr';
const ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;

interface Counts {
  all: number;
  unsent: number;
  sent: number;
}
interface FileRow {
  id: bigint;
  pathToken: string;
}
interface OrderRow {
  quotes: { id: bigint }[];
}

async function mustReach(url: string, hint: string): Promise<void> {
  try {
    const res = await fetch(url);
    if (res.status >= 500) throw new Error(`HTTP ${String(res.status)}`);
  } catch (e) {
    throw new Error(`${url} 도달 실패 — ${hint}\n(${e instanceof Error ? e.message : String(e)})`);
  }
}

async function adminCounts(): Promise<Counts> {
  const r = await api(signJwt(ADMIN), 'GET', '/api/admin/smt/orders?page=1&pageSize=1');
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const counts = r.json?.data?.counts as Counts | undefined;
  if (counts === undefined) throw new Error('목록 응답에 counts 가 없습니다');
  return counts;
}

interface SendOptions {
  orderId: string;
  quoteId: string;
  madeAt: string;
  owner: { mbId: string; name: string };
  withFiles: boolean;
  review?: boolean;
  blocked?: boolean;
  /** 실제로 받은 모양(envelope_version 9) — 확정 금액 미정 + 추정 금액. */
  version9?: boolean;
  /** 판 13 모양의 SMT 줄(「SMT 조립」 카드). version9 와 함께. */
  smtLines?: boolean;
  /** 추가 작업을 켜고 끄는 시험용 줄 · 요율(X-ray · FCT 줄, 질소 · 지그 요율). smtLines 와 함께(§12.21). */
  addons?: boolean;
  /** 견적서 버전 "14" 모양 — send_stage · 수삽 줄의 pins_by_ref · 부품 줄의 substitute(§12.22). version9 와 함께. */
  version14?: boolean;
  /** 검토서 그림 한 장(report_board_top, 1×1 PNG)을 파일 파트로 함께 보낸다 — 검토서의 그림 자리(§12.15). */
  reportImage?: boolean;
  /** 부품 블록의 quote_ref — SmartSMT 가 사내 BOM API 로 낸 견적의 번호(§12.17). version9 와 함께. */
  partsQuoteRef?: string;
}

// 1×1 PNG — 검토서 그림 파일 파트의 견본.
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** SmartSMT 처럼 견적서를 보낸다 — multipart(envelope + 번호 + 파일) + SmartSMT 전용 토큰(iss=smartsmt, aud=samplepcb). */
async function sendQuote(secret: string, o: SendOptions): Promise<void> {
  const files = [
    ...(o.withFiles ? sampleFiles() : []),
    ...(o.reportImage === true ? [{ part: 'report_board_top', filename: 'board-top.png', mimetype: 'image/png', buffer: TINY_PNG }] : []),
  ];
  const options: SmartsmtSampleOptions = {
    orderId: o.orderId,
    quoteId: o.quoteId,
    madeAt: o.madeAt,
    ownerMbId: o.owner.mbId,
    ownerName: o.owner.name,
    files,
    blocked: o.blocked === true,
    quoteStatus: o.review === true ? 'REVIEW_REQUIRED' : 'CALCULATED',
    review: o.version9 === true,
    smtLines: o.smtLines === true,
    addons: o.addons === true,
    version14: o.version14 === true,
    ...(o.partsQuoteRef === undefined ? {} : { partsQuoteRef: o.partsQuoteRef }),
  };
  const { boundary, body } = buildSampleMultipart(buildSampleEnvelope(options), files, {
    quoteId: o.quoteId,
    orderId: o.orderId,
  });
  const token = signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
  const res = await fetch(`${API_URL}/api/smartsmt/quotes`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: new Uint8Array(body),
  });
  const text = await res.text();
  expect(res.status, `${o.quoteId}: ${text}`).toBe(200);
  expect((JSON.parse(text) as { data: { duplicate: boolean } }).data.duplicate).toBe(false);
}

/** 이 실행이 만든 것만 지운다 — 파일서버 → sp_file → 주문(견적 cascade) → 수신 기록. 남은 행 수를 돌려준다. */
async function cleanup(): Promise<number> {
  const prisma = getPrisma();
  // 의뢰에 이어진 파트의 Case(docs §13.8 — 견적서를 받을 때 생긴다)를 먼저 지운다. 의뢰를 지우면 찾을 길이 없다.
  await cleanupSmtPartCases(PREFIX, async (pathToken) => {
    await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
  });
  const orders = (await prisma.spSmtOrder.findMany({
    where: { orderId: { startsWith: PREFIX } },
    select: { quotes: { select: { id: true } } },
  })) as OrderRow[];
  const quoteIds = orders.flatMap((order) => order.quotes.map((quote) => quote.id));
  const files =
    quoteIds.length === 0
      ? []
      : ((await prisma.spFile.findMany({
          where: { refType: 'sp_smt_quote', refId: { in: quoteIds } },
          select: { id: true, pathToken: true },
        })) as FileRow[]);
  for (const file of files) {
    const res = await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(file.pathToken)}`).catch(() => null);
    if (res === null || (!res.ok && res.status !== 404)) {
      console.warn(`[admin-smt] 파일서버 삭제 실패 sp_file#${String(file.id)} http=${String(res?.status ?? 'network')}`);
    }
  }
  if (files.length > 0) await prisma.spFile.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
  await prisma.spSmtOrder.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
  await prisma.spSmtReceiveLog.deleteMany({ where: { orderId: { startsWith: PREFIX } } });
  await prisma.spBomQuote.deleteMany({ where: { title: BOM_TITLE } });

  const left =
    ((await prisma.spBomQuote.count({ where: { title: BOM_TITLE } })) as number) +
    ((await prisma.spSmtOrder.count({ where: { orderId: { startsWith: PREFIX } } })) as number) +
    ((await prisma.spSmtQuote.count({ where: { quoteId: { startsWith: `Q-E2E-${RUN_TAG}-` } } })) as number) +
    ((await prisma.spSmtReceiveLog.count({ where: { orderId: { startsWith: PREFIX } } })) as number) +
    (quoteIds.length === 0
      ? 0
      : ((await prisma.spFile.count({ where: { refType: 'sp_smt_quote', refId: { in: quoteIds } } })) as number));
  return left;
}

const tabText = async (page: Page, name: string): Promise<string> =>
  ((await page.getByRole('tab', { name: new RegExp(`^${name}`) }).textContent()) ?? '').replace(/\s+/g, '');

const orderRow = (page: Page, orderId: string) => page.getByTestId(`smt-order-${orderId}`);
/** 줄을 눌러 상세로 — 줄 한가운데는 트랙 표지(그 Case 로 가는 링크)일 수 있어 제목을 누른다. */
const openOrder = (page: Page, orderId: string): Promise<void> => orderRow(page, orderId).getByTestId('smt-row-title').click();

/** 「주요 내용」(docs/SMARTSMT_INTEGRATION.md §16) 줄의 [상세보기] — 그 묶음의 팝업을 그 항목의 탭으로 열고 본문을 돌려준다. */
async function openItem(page: Page, row: string): Promise<ReturnType<Page['getByTestId']>> {
  await page.getByTestId(`${row}-open`).click();
  const body = page.getByTestId(`${row}-detail`);
  await body.waitFor();
  return body;
}
async function closeItem(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.getByTestId('smt-item-dialog').waitFor({ state: 'detached' });
}

/** 전체 쪽 스크린샷 — 맨 위로 올린 뒤 찍는다(고정 사이드바·머리가 스크롤 자리에 찍혀 본문을 가리지 않게). */
async function snapTop(page: Page, name: string): Promise<void> {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await snap(page, name);
}

describe.skipIf(!RUN)('SMT 관리자 화면 — 견적관리 · 상세 · 연동 상태', () => {
  let baseline: Counts;
  let member: string;
  let session: E2eSession;
  let detailA2Url = '';
  let sharedSecret = '';

  beforeAll(async () => {
    await mustReach(`${API_URL}/api/health`, 'API 서버를 켜세요 (127.0.0.1:3333)');
    await mustReach(`${BASE_URL}/app/`, 'nginx 와 웹(5173)을 확인하세요');
    const secret = readApiEnv('SMARTSMT_SHARED_SECRET');
    if (secret === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
    sharedSecret = secret;

    // 회원 대조에 쓸 실제 회원 하나(dev 상비 계정 tester 우선).
    const rows = (await getPrisma().$queryRawUnsafe(
      `SELECT mb_id FROM g5_member ORDER BY (mb_id = 'tester') DESC, mb_no ASC LIMIT 1`,
    )) as { mb_id: string }[];
    const found = rows[0]?.mb_id;
    if (found === undefined) throw new Error('g5_member 에 회원이 없습니다');
    member = found;

    baseline = await adminCounts();
    const now = Date.now();
    const at = (minutesAgo: number): string => new Date(now - minutesAgo * 60_000).toISOString();
    const owner = { mbId: member, name: 'E2E 고객' };
    await sendQuote(secret, { orderId: ORDER_A, quoteId: QUOTE_A1, madeAt: at(120), owner, withFiles: true });
    await sendQuote(secret, {
      orderId: ORDER_A,
      quoteId: QUOTE_A2,
      madeAt: at(60),
      owner,
      withFiles: true,
      review: true,
      blocked: true,
    });
    await sendQuote(secret, { orderId: ORDER_C, quoteId: QUOTE_C1, madeAt: at(30), owner, withFiles: false });
    await sendQuote(secret, {
      orderId: ORDER_D,
      quoteId: QUOTE_D1,
      madeAt: at(20),
      owner: { mbId: NON_MEMBER, name: '외부 고객' },
      withFiles: false,
    });

    session = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
  });

  afterAll(async () => {
    let left = -1;
    try {
      left = await cleanup();
    } finally {
      await session?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
    if (left !== 0) throw new Error(`정리 뒤 ${PREFIX} 잔재 ${String(left)}행`);
  });

  test('목록 — 주문 한 줄 · 탭 건수 · 조달 방식 · 검토 상태 · 금액', async () => {
    const { page } = session;
    await page.goto(`/app/admin/smt/quotes?q=${encodeURIComponent(PREFIX)}`);
    await orderRow(page, ORDER_A).waitFor();
    expect(await page.locator(`[data-testid^="smt-order-${PREFIX}"]`).count()).toBe(3);

    await page.getByRole('heading', { level: 1, name: '견적관리' }).waitFor();
    expect((await page.locator('thead th').allTextContents()).map((text) => text.trim())).toEqual([
      '', '견적번호', '고객', '요청 조달 방식', '견적 검토 상태', '희망 납기', '수량', '금액 (VAT 포함)',
    ]);

    // 처음 여는 탭은 「견적 보내기 전」. 탭 건수는 검색어를 뺀 전체 기준 — 이 실행이 더한 만큼 늘었다.
    expect(await tabText(page, '전체')).toBe(`전체${String(baseline.all + 3)}`);
    expect(await tabText(page, '견적 보내기 전')).toBe(`견적보내기전${String(baseline.unsent + 3)}`);
    expect(await tabText(page, '견적 보냄')).toBe(`견적보냄${String(baseline.sent)}`);
    expect(await page.getByRole('tab', { name: /^견적 보내기 전/ }).getAttribute('data-state')).toBe('active');

    /** 한 칸의 글 — 빈칸을 하나로. */
    const cell = async (orderId: string, testid: string): Promise<string> =>
      ((await orderRow(page, orderId).getByTestId(testid).innerText()) ?? '').replace(/\s+/g, ' ').trim();

    // 주문 A — 마지막 견적(A2)이 대표. 합계가 막혀 추정도 없으니 금액은 미정이다.
    expect(await cell(ORDER_A, 'smt-row-quote')).toBe(QUOTE_A2);
    expect(await cell(ORDER_A, 'smt-row-supply')).toBe('전체 · 도급');
    expect(await cell(ORDER_A, 'smt-row-due')).toBe('미지정'); // 이 견본은 납기를 적지 않았다(있는 쪽은 주문 E)
    expect(await cell(ORDER_A, 'smt-row-amount')).toBe('미정');
    // 거버를 함께 받아 PCB Case 가 생겼다 — 아직 손대지 않았으니 대기. SMT 도 검토 전이다.
    expect(await cell(ORDER_A, 'smt-row-track-pcb')).toBe('PCB 대기');
    expect(await cell(ORDER_A, 'smt-row-track-smt')).toBe('SMT 대기');
    const rowA = (await orderRow(page, ORDER_A).textContent()) ?? '';
    expect(rowA).toContain(member);
    expect(rowA).not.toContain('회원 아님');

    // 주문 C — SmartSMT 가 낸 합계가 있어도 우리가 보내기 전이면 '추정'이다. 파일이 없어 PCB Case 도 없다.
    expect(await cell(ORDER_C, 'smt-row-amount')).toBe('추정 1,186,232원');
    expect(await cell(ORDER_C, 'smt-row-track-pcb')).toBe('PCB 연결 없음');

    // 주문 D — 우리 회원이 아닌 주인.
    const rowD = (await orderRow(page, ORDER_D).textContent()) ?? '';
    expect(rowD).toContain('회원 아님');
    expect(rowD).toContain(NON_MEMBER);

    // 모듈 배선 — 스위처의 SMT 가 켜지고, 옛 화면이 없으니 '이전 화면'이 없다.
    expect(await page.locator('nav[aria-label="업무 모듈"] a[aria-current="page"]').textContent()).toContain('SMT');
    expect(await page.getByRole('link', { name: /이전 화면/ }).count()).toBe(0);

    await snapTop(page, 'admin-smt-list');

    // 탭 — 아직 아무것도 보내지 않았으니 「견적 보냄」에는 없다.
    await page.getByRole('tab', { name: /^견적 보냄/ }).click();
    await page.waitForURL(/tab=sent/);
    await expect.poll(() => page.locator(`[data-testid^="smt-order-${PREFIX}"]`).count()).toBe(0);
    await page.getByText('이 탭에는 검색 결과가 없습니다 — 「전체」 탭에서도 찾아보세요.').waitFor();
    await page.getByRole('tab', { name: /^전체/ }).click();
    await expect.poll(() => page.locator(`[data-testid^="smt-order-${PREFIX}"]`).count()).toBe(3);
  });

  test('목록 — 지난 견적번호로도 찾고, PCB 표지는 그 Case 로 간다', async () => {
    const { page } = session;
    // A1 은 지난 견적이다 — 그 번호로 찾아도 주문 A 가 나오고, 줄은 마지막 견적(A2)을 보인다.
    await page.goto(`/app/admin/smt/quotes?q=${encodeURIComponent(QUOTE_A1)}`);
    await orderRow(page, ORDER_A).waitFor();
    expect(await page.locator('[data-testid^="smt-order-"]').count()).toBe(1);
    expect(((await orderRow(page, ORDER_A).getByTestId('smt-row-quote').textContent()) ?? '').trim()).toBe(QUOTE_A2);
    // 표지를 누르면 상세가 아니라 PCB Case 로 — 돌아가기는 견적관리를 말한다.
    await orderRow(page, ORDER_A).getByTestId('smt-row-track-pcb').click();
    await page.waitForURL(/\/app\/admin\/pcb\/cases\/\d+/);
    await page.getByRole('link', { name: 'SMT 견적관리', exact: true }).waitFor();
  });

  test('옛 단계 화면 주소(/smt/pricing)는 견적관리로 넘긴다', async () => {
    const { page } = session;
    await page.goto(`/app/admin/smt/pricing?track=smt&tab=all&q=${encodeURIComponent(ORDER_A)}`);
    await page.waitForURL(/\/app\/admin\/smt\/quotes\?/);
    expect(new URL(page.url()).searchParams.get('q')).toBe(ORDER_A);
    await orderRow(page, ORDER_A).waitFor();
    // PCB · 부품 탭의 쪽 · 탭 이름은 견적관리의 것이 아니라 버린다.
    await page.goto('/app/admin/smt/pricing?track=pcb&tab=todo_po&page=3');
    await page.waitForURL(/\/app\/admin\/smt\/quotes/);
    expect(new URL(page.url()).searchParams.get('track')).toBeNull();
    await expect.poll(() => page.getByRole('tab', { name: /^견적 보내기 전/ }).getAttribute('data-state')).toBe('active');
    // 왼쪽 메뉴 — 견적관리 하나다.
    expect(await page.locator('a[data-menu="smt-quotes"]').count()).toBe(1);
    expect(await page.locator('a[data-menu="smt-pricing"]').count()).toBe(0);
    // 뒤 시험이 이어 쓰는 목록으로 돌려 둔다.
    await page.goto(`/app/admin/smt/quotes?tab=all&q=${encodeURIComponent(PREFIX)}`);
    await orderRow(page, ORDER_A).waitFor();
  });

  test('줄을 눌러 상세 — 분석 결과 · 예상 견적 · 블록 사유 · 파일 · 이력', async () => {
    const { page } = session;
    await openOrder(page, ORDER_A);
    await page.waitForURL(/\/app\/admin\/smt\/quotes\/\d+/);
    await page.getByTestId('smt-analysis').waitFor();
    detailA2Url = page.url();

    const heading = (await page.getByRole('heading', { level: 1 }).textContent()) ?? '';
    expect(heading).toContain(ORDER_A);
    expect(heading).toContain(QUOTE_A2);

    // 분석 결과 패널(§12.16) — 옛 금액 카드의 일을 한다: 합계 막힘 띠, 확정 합계(막혔고 추정도 없으니 미정).
    await page.getByText('합계가 막혔습니다: PCB').waitFor();
    expect((await page.getByTestId('smt-analysis-totals').innerText()).replace(/\s+/g, ' ')).toContain('최종합계 미정');
    expect((await page.getByTestId('smt-analysis-order').innerText()).replace(/\s+/g, ' ')).toContain('메탈마스크 120,000원');

    // 고객 요청(§17) — 맨 위 카드. 옛 양식(0.3)이라 합계 칸이 없어 온 수량 칸을 이름과 함께 보인다. 공정 목록이 없으면 전부 도급이다.
    // 고객사 · 담당자는 견적서에 적힌 이름(E2E 고객)이 아니라 그 회원의 지금 정보다.
    const requestA2 = (await page.getByTestId('smt-request').innerText()).replace(/\s+/g, ' ');
    for (const text of ['고객사', member, '고객 담당자', '조립 수량 20세트 · 샘플', '조립 보드 수 20', '희망 납기 미지정', '조립 조건 양면 · 일반 Air', '조달 방식 전체 · 도급', '피더 칸 수 96칸']) {
      expect(requestA2).toContain(text);
    }
    // 값이 없는 칸(수삽 핀 0 · 지그 0)과 글 자리는 그리지 않는다. 「견적서 정보」는 없어졌다.
    for (const text of ['E2E 고객', '수삽 핀 수', '고정지그', '긴급 제작']) expect(requestA2).not.toContain(text);
    expect(await page.getByTestId('smt-request-notes').count()).toBe(0);
    expect(await page.getByText('견적서 정보').count()).toBe(0);

    // 예상 견적 창 — 통합 견적서(보기만 한다, 입력칸 없음). 줄 120,000 · 간접비 63,840 · 기업이윤 86,184(받은 값 그대로).
    // 이 견적은 PCB 가 트랙에 이어져 있어 반영 금액(기본, §9.7)은 다시 계산한다 — 받은 값은 SmartSMT 원본으로 본다.
    await page.getByTestId('smt-view-source').click();
    await page.getByTestId('smt-view-source-notice').waitFor();
    await page.getByTestId('smt-estimate-open').click();
    const estimateA2 = page.getByTestId('smt-estimate-dialog');
    await estimateA2.waitFor();
    const tableA2 = (await estimateA2.getByTestId('smt-estimate-table').innerText()).replace(/\s+/g, ' ');
    for (const text of ['메탈마스크 제작', '120,000원 × 1 SET', '간접비', '63,840원', '기업이윤', '86,184원']) expect(tableA2).toContain(text);
    expect(await estimateA2.getByRole('textbox').count()).toBe(0);
    await estimateA2.getByTestId('smt-estimate-close').click();
    await estimateA2.waitFor({ state: 'detached' });
    // 반영 금액 — 트랙의 PCB 가 확정 전이라 PCB 는 미정, 간접비 · 이윤은 줄에서 다시 낸다(120,000 × 8% = 9,600).
    await page.getByTestId('smt-view-applied').click();
    expect(await page.getByTestId('smt-view-source-notice').count()).toBe(0);
    await page.getByTestId('smt-estimate-open').click();
    await estimateA2.waitFor();
    const appliedA2 = (await estimateA2.getByTestId('smt-estimate-table').innerText()).replace(/\s+/g, ' ');
    for (const text of ['PCB 금액 미정', '9,600원', '12,960원']) expect(appliedA2).toContain(text);
    await estimateA2.getByTestId('smt-estimate-close').click();
    await estimateA2.waitFor({ state: 'detached' });

    // 통합 합계 블록(접힘) — 블록별 금액 · 출처 · 사유.
    await page.getByRole('button', { name: /통합 합계 블록/ }).click();
    const blocks = (await page.getByTestId('smt-blocks').textContent()) ?? '';
    for (const text of ['PCB', 'GerberEye', '몇 장분인지 확인되지 않음', 'QTY_UNVERIFIED', '금액은 있지만 안 든다']) {
      expect(blocks).toContain(text);
    }

    const files = page.getByTestId('smt-files');
    expect(await files.locator('tbody tr').count()).toBe(3);
    const filesText = (await files.textContent()) ?? '';
    for (const text of ['sample-board.zip', 'sample-bom.csv', 'sample-cpl.csv', '제조 파일 묶음', 'BOM', 'CPL']) {
      expect(filesText).toContain(text);
    }
    expect(await files.getByText('일치').count()).toBe(3);

    const history = page.getByTestId('smt-history');
    expect(await history.locator('tbody tr').count()).toBe(2);
    const historyText = (await history.textContent()) ?? '';
    expect(historyText).toContain(QUOTE_A1);
    expect(historyText).toContain(QUOTE_A2);
    expect(historyText).toContain('최신');
    expect((await history.locator('thead').innerText()).replace(/\s+/g, ' ')).toContain('견적서 판');

    // 처음 연 모양 그대로 한 장 — 요율 · 원문은 점검용이라 평소에는 없고, 주소에 ?debug=1 을 붙이면 접힌 채로 나온다(§17).
    await snapTop(page, 'admin-smt-detail');
    expect(await page.getByRole('button', { name: /요율 · 제어값|원문/ }).count()).toBe(0);
    const debugUrl = new URL(page.url());
    debugUrl.searchParams.set('debug', '1');
    await page.goto(debugUrl.href);
    await page.getByTestId('smt-analysis').waitFor();
    await page.getByRole('button', { name: /요율 · 제어값/ }).click();
    const settings = await page.locator('body').innerText();
    for (const text of ['PRICING_V1', 'policy.vat_rate', 'stencil.fixed', '120000']) expect(settings).toContain(text);
    await page.getByRole('button', { name: /원문/ }).click();
    expect((await page.getByTestId('smt-raw').textContent()) ?? '').toContain(`"order_id": "${ORDER_A}"`);
    await snapTop(page, 'admin-smt-detail-expanded');
  });

  test('동봉 파일 내려받기 — 실제 내용을 준다', async () => {
    const { page } = session;
    const expected = sampleFiles().find((file) => file.part === 'bom')?.buffer.toString('utf8');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'sample-bom.csv 내려받기' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('sample-bom.csv');
    expect(readFileSync(await download.path(), 'utf8')).toBe(expected);
  });

  test('이력에서 이전 견적으로 — 최신 견적 아님, 목록 복귀는 검색을 지킨다', async () => {
    const { page } = session;
    await page.getByTestId('smt-history').locator('tbody tr').filter({ hasText: QUOTE_A1 }).click();
    await page.getByRole('heading', { level: 1, name: new RegExp(QUOTE_A1) }).waitFor();
    expect(page.url()).not.toBe(detailA2Url);
    await page.getByText('최신 견적 아님').waitFor();
    const totalsA1 = (await page.getByTestId('smt-analysis-totals').innerText()).replace(/\s+/g, ' ');
    expect(totalsA1).toContain('최종합계 1,186,232원');
    expect(totalsA1).not.toContain('미정');
    expect(await page.getByText('합계가 막혔습니다').count()).toBe(0);

    await page.getByRole('link', { name: '견적관리로' }).click();
    await page.waitForURL(/\/app\/admin\/smt\/quotes\?/);
    expect(new URL(page.url()).searchParams.get('q')).toBe(PREFIX);
    await orderRow(page, ORDER_A).waitFor();
  });

  test('어두운 테마의 상세 한 장', async () => {
    const dark = await newSession(ADMIN, { localStorage: { 'sp-theme': 'dark' } });
    try {
      await dark.page.goto(detailA2Url);
      await dark.page.getByTestId('smt-analysis').waitFor();
      expect(await dark.page.locator('html').getAttribute('data-theme')).toBe('dark');
      await snapTop(dark.page, 'admin-smt-detail-dark');
      expect(dark.pageErrors).toEqual([]);
    } finally {
      await dark.close();
    }
  });

  test('연동 상태 — 설정과 수신 기록', async () => {
    const { page } = session;
    await page.locator('[data-sidebar="sidebar"] a[href="/app/admin/smt/link"]').click();
    await page.getByTestId('smt-link-settings').waitFor();
    const settings = (await page.getByTestId('smt-link-settings').textContent()) ?? '';
    expect(settings).toContain('/api/smartsmt/quotes');
    expect(settings).toContain('/spcb/sso/smartsmt');
    expect(settings).toContain('설정됨');

    await page.getByTestId('smt-log-filter').selectOption('accepted');
    const logs = page.getByTestId('smt-receive-logs');
    await expect.poll(async () => logs.locator('tbody tr').filter({ hasText: PREFIX }).count()).toBe(4);
    for (const quoteId of [QUOTE_A1, QUOTE_A2, QUOTE_C1, QUOTE_D1]) {
      const row = logs.locator('tbody tr').filter({ hasText: quoteId });
      expect((await row.textContent()) ?? '').toContain('받음');
    }
    await snapTop(page, 'admin-smt-link');

    // 주문 번호 → 견적관리 검색(보낸 견적일 수 있어 「전체」 탭).
    await logs.getByRole('link', { name: ORDER_C }).click();
    await page.waitForURL(/\/app\/admin\/smt\/quotes\?/);
    expect(new URL(page.url()).searchParams.get('tab')).toBe('all');
    await orderRow(page, ORDER_C).waitFor();
  });

  test('옛 셸의 모듈 스위처도 SMT 를 리뉴얼 화면으로 건다(옛 SMT 화면은 없다)', async () => {
    // 옛 화면 안에서 스위처는 이름을 'admin-legacy-*' 로 바꿔 건다 — SMT 는 옛 이름이 없으니 그대로 둬야 한다
    // (바꾸면 없는 라우트라 옛 셸 머리가 그려지지 않는다). 옛 대시보드는 이 시험의 대상이 아니라 별도 세션으로 연다.
    const legacy = await newSession(ADMIN, { localStorage: { 'sp-theme': 'light' } });
    try {
      await legacy.page.goto('/app/admin/legacy');
      const link = legacy.page.locator('header nav a', { hasText: 'SMT' });
      await link.waitFor();
      expect(await link.getAttribute('href')).toBe('/app/admin/smt/quotes');
      await link.click();
      await legacy.page.getByRole('heading', { level: 1, name: '견적관리' }).waitFor();
    } finally {
      await legacy.close();
    }
  });

  test('가져오기 대화상자 — 실패하면 입력을 둔 채 서버 문장을 보인다 (실제 SmartSMT 1회)', async () => {
    const { page } = session;
    const pullOrder = `${PREFIX}PULL`;
    await page.getByRole('button', { name: '견적서 가져오기' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const input = dialog.getByRole('textbox');
    await input.fill(pullOrder);
    await dialog.getByRole('button', { name: '가져오기', exact: true }).click();

    const alert = dialog.getByRole('alert');
    await alert.waitFor({ timeout: 30_000 });
    const message = (await alert.textContent()) ?? '';
    console.log(`[admin-smt] 가져오기 실패 문장: ${message}`);
    expect(message).toMatch(/SmartSMT/);
    expect(await input.inputValue()).toBe(pullOrder);
    expect(await dialog.isVisible()).toBe(true);

    await dialog.getByRole('button', { name: '취소' }).click();
    await dialog.waitFor({ state: 'hidden' });
    expect(session.pageErrors).toEqual([]);
  });

  // 2026-11-18 에 실제로 받은 견적서의 모양 — 확정 금액은 전부 미정이고 추정 금액이 따로 온다.
  // 앞의 건수 검증이 끝난 뒤에 보낸다(탭 건수를 흔들지 않게). 정리는 PREFIX 로 함께 된다.
  test('실제로 받은 모양(판 9) — 확정은 미정, 추정 금액 · 수량 · 공정 · 블록 이름을 읽는다', async () => {
    const { page } = session;
    await sendQuote(sharedSecret, {
      orderId: ORDER_E,
      quoteId: QUOTE_E1,
      madeAt: new Date().toISOString(),
      owner: { mbId: member, name: 'E2E 고객' },
      withFiles: false,
      version9: true,
    });

    await page.goto(`/app/admin/smt/quotes?q=${encodeURIComponent(ORDER_E)}`);
    await orderRow(page, ORDER_E).waitFor();
    expect(((await orderRow(page, ORDER_E).getByTestId('smt-row-amount').textContent()) ?? '').trim()).toBe('추정 509,575원');
    expect(((await orderRow(page, ORDER_E).getByTestId('smt-row-due').textContent()) ?? '').trim()).toBe('2026-11-20');

    await openOrder(page, ORDER_E);
    await page.waitForURL(/\/app\/admin\/smt\/quotes\/\d+/);
    await page.getByTestId('smt-analysis').waitFor();

    // 확정 금액은 미정 — 분석 결과 패널이 추정 합계를 "(추정)"으로, 추정에 든 블록을 함께 보인다.
    const totalsE = (await page.getByTestId('smt-analysis-totals').innerText()).replace(/\s+/g, ' ');
    for (const text of ['공급가액 (추정) 463,250원', '부가세 (추정) 46,325원', '최종합계 (추정) 509,575원']) expect(totalsE).toContain(text);
    const estimateNote = (await page.getByTestId('smt-analysis-estimate').textContent()) ?? '';
    for (const text of ['확정 금액이 아닙니다', '추정에 든 블록: PCB, 부품, SMT 작업비']) expect(estimateNote).toContain(text);
    await page.getByText('합계가 막혔습니다: 부품, 배송, SMT 작업비').waitFor();

    // 분석 결과(§12.11) — 이 견본은 줄과 합계를 맞추지 않고 지어낸 값이라 어긋남 띠가 뜬다. 판 9 라 문서 확인 목록(checks)이 없다.
    const analysisE = (await page.getByTestId('smt-analysis').innerText()).replace(/\s+/g, ' ');
    expect(analysisE).toContain('줄의 합 279,470원이 공급가액 463,250원과 다릅니다');
    expect(analysisE).toContain('문서 확인 목록(checks)이 없는 견적서입니다');
    // PCBA Details 는 창으로 — 머리의 단추가 연다.
    await page.getByTestId('smt-pcba-open').click();
    expect((await page.getByTestId('smt-pcba-supply').textContent()) ?? '').toContain('463,250원');
    await page.keyboard.press('Escape');
    await page.getByTestId('smt-pcba-dialog').waitFor({ state: 'detached' });

    // 주요 내용(§16) — 예상 견적과 같은 네 묶음. NC 는 PARTS 에 있되 금액에서 빠지고, 자세한 것은 팝업을 열 때만 그린다.
    const groupText = async (key: string): Promise<string> => (await page.getByTestId(`smt-group-${key}`).innerText()).replace(/\s+/g, ' ');
    const groupAmount = async (key: string): Promise<string> => ((await page.getByTestId(`smt-group-${key}-amount`).textContent()) ?? '').trim();
    expect(await page.getByTestId('smt-order-items').locator('section h3').allTextContents()).toEqual(['PCB', 'PARTS', '메탈마스크', 'PCBA']);
    expect(await groupAmount('parts')).toBe('15,360원');
    expect(await groupAmount('stencil')).toBe('120,000원');
    for (const text of ['부품 구매', 'NC', '금액 제외']) expect(await groupText('parts')).toContain(text);
    expect(await page.getByTestId('smt-nc-amount').textContent()).toBe('금액 제외');
    expect(await page.getByTestId('smt-basic-work-open').count()).toBe(0); // 줄이 전부인 항목은 [상세보기]가 없다
    expect(await page.getByTestId('smt-pcb-spec').count()).toBe(0);
    expect((await page.getByTestId('smt-pcb-warn').textContent()) ?? '').toContain('확인');

    // 고객 요청(§17) — 「주요 내용」보다 위에 있다. 수량 · 납기 · 공급 형태 · 조립 조건과 고객이 쓴 글, 긴급 요청 표지.
    const request = page.getByTestId('smt-request');
    const requestText = (await request.innerText()).replace(/\s+/g, ' ');
    for (const text of [
      '조립 수량 5세트 · 샘플 제작 5, 예비 없음 · PCB 가격 기준 5장',
      '희망 납기 2026-11-20 긴급 제작',
      '부품 공급 형태 릴',
      '조립 조건 양면 · 일반 Air · 기본 포장',
      '조달 방식 전체 · 도급',
      '고객 요청사항 [긴급 제작 요청] 긴급 제작 테스트입니다',
    ]) {
      expect(requestText).toContain(text);
    }
    const [requestBox, itemsBox] = [await request.boundingBox(), await page.getByTestId('smt-order-items').boundingBox()];
    expect(requestBox?.y ?? 0).toBeLessThan(itemsBox?.y ?? 0);
    const body = await page.locator('body').innerText();
    // PCB 제작 카드(§12.3) — smteyes 카드와 같은 이름 · 순서 · 표시값(거버 키 → 이름, mm → mil, green → 녹색),
    // 금액 · 장당 · 조립 세트 → PCB 장 수, 사양 층수(4) ↔ 거버에서 잰 구리층(6) 경고. 거버 원키는 표에 나오지 않는다.
    const pcbRow = (await page.getByTestId('smt-pcb').textContent()) ?? '';
    for (const text of ['PCB 제작', 'Standard', '5장 · 4층 · FR-4 · 1.6mm · HASL(lead) · 1oz', '87,000원']) expect(pcbRow).toContain(text);
    const pcbText = (await (await openItem(page, 'smt-pcb')).textContent()) ?? '';
    // 항목이 하나뿐인 묶음 — 탭 없이 항목 이름이 제목이고, 고칠 것이 없어 확정 합계도 없다.
    expect(await page.getByRole('dialog', { name: 'PCB 제작', exact: true }).count()).toBe(1);
    expect(await page.getByTestId('smt-item-dialog').getByRole('tab').count()).toBe(0);
    expect(await page.getByTestId('smt-item-total').count()).toBe(0);
    for (const text of [
      '장당 17,400원 × 5장',
      '조립 5세트 → PCB 가격 5장', '사양 층수 4층 ↔ 거버에서 잰 구리층 6층', '80.5 X 40.25mm', '패턴폭/간격', '6/6 mil',
      'PCB색상', '녹색', '반홀가공', '고객이 고른 사양',
    ]) {
      expect(pcbText).toContain(text);
    }
    const specText = (await page.getByTestId('smt-pcb-spec').textContent()) ?? '';
    for (const raw of ['traceSpace', 'kindpcb', 'green', '0.1524']) expect(specText).not.toContain(raw);
    await closeItem(page);

    // NC 카드(§12.5) — smteyes 와 같은 머리(앞 셋 + 외 N개) · REF · 품번 + 제조사(spec 의 ' / ' 앞),
    // 공급처 견적이 있어 뺀 금액(반올림), 값 끝에 _ni 인데 실장으로 잡힌 J1 경고.
    const ncRow = (await page.getByTestId('smt-nc').textContent()) ?? '';
    for (const text of ['R9, R10, R11 외 1개 (구매 · 실장비 제외)', '1줄 · 4개', '확인 1']) expect(ncRow).toContain(text);
    const ncText = (await (await openItem(page, 'smt-nc')).textContent()) ?? '';
    for (const text of ['0R (1608)', 'Yageo', '부품비에서 뺀 금액', '48원']) {
      expect(ncText).toContain(text);
    }
    const marked = (await page.getByTestId('smt-nc-marked').textContent()) ?? '';
    for (const text of ['J1', 'USB-C 16P', '수삽', 'usb-c-16p_ni']) expect(marked).toContain(text);
    expect(marked).not.toContain('R9');

    // 부품 구매 카드(§12.6) — smteyes 머리 숫자(줄 · REF 전부) · 조달 방식 표, 가격 없는 줄(J1) 경고 · 머리 숫자의 내역,
    // 부품 검색 건수 · 세트당 금액. 부품 줄은 예상 견적 창의 BOM 견적서가 보이고, 수량 · 단가는 「견적 확정」 표의 부품 줄에서 고친다.
    const partsRow = (await page.getByTestId('smt-parts-card').textContent()) ?? '';
    for (const text of ['5종 · 8개 · 도급 (샘플피씨비 구매) — R1 외 4종', '가격 없음 1종 별도', '15,360원']) expect(partsRow).toContain(text);
    // 같은 묶음(PARTS)의 팝업이라 탭으로 옮겨 간다.
    const partsDialog = page.getByRole('dialog', { name: 'PARTS', exact: true });
    expect((await partsDialog.getByRole('tab').allTextContents()).map((text) => text.replace(/\s+/g, ''))).toEqual(['부품구매', 'NC1']);
    await partsDialog.getByRole('tab', { name: '부품 구매' }).click();
    const partsText = (await page.getByTestId('smt-parts-card-detail').textContent()) ?? '';
    expect(await page.getByTestId('smt-nc-detail').count()).toBe(0);
    expect((await page.getByTestId('smt-item-meta').textContent()) ?? '').toContain('5종 · 8개');
    for (const text of [
      'USB-C 16P',
      '구매 4종 · 4개 + NC 1종 · 4개(구매 안 함)', '사급 부품', '예비품', '품목별 산출 후 반영 · 현재 합계 미포함',
      '찾음 2 · 검토 필요 1 · 재고 없음 1', '5 × 세트당 3,072원', '몇 장분인지 확인되지 않음',
    ]) {
      expect(partsText).toContain(text);
    }
    // 부품 줄은 「견적 확정」 표에서 고친다 — BOM 견적 번호가 없는 견적서라 [BOM 단가 가져오기]는 없다.
    expect((await page.getByTestId('smt-parts-import-text').textContent()) ?? '').toContain('「견적 확정」의 부품 줄에서 고칩니다');
    expect(await page.getByTestId('smt-parts-import').count()).toBe(0);
    await closeItem(page);

    // 메탈마스크(§12.8) — 시킨 주문: 줄 "TOP/BOTTOM 1개 · 식" · 재료비 한 줄, 양면인데 1 SET 이면 경고.
    expect((await page.getByTestId('smt-stencil').textContent()) ?? '').toContain('TOP/BOTTOM 1개 · 120,000원 × 1 SET');
    const stencilText = (await (await openItem(page, 'smt-stencil')).textContent()) ?? '';
    for (const text of ['양면 실장인데 메탈마스크가 1 SET 입니다', '메탈마스크 있음', '도급']) {
      expect(stencilText).toContain(text);
    }
    expect((await page.getByTestId('smt-stencil-row').innerText()).replace(/\s+/g, ' ')).toContain('메탈마스크 제작 TOP/BOTTOM 1 SET 120,000원 120,000원');
    await closeItem(page);

    // 고객 요청은 글만 — 쓴 사람 정보(JSON)를 그대로 쏟지 않는다.
    expect(body).not.toContain('"mb_id"');

    // 예상 견적 창(§12.16) — smteyes 와 같은 동작: 통합 견적서 → 표의 「별첨」 → 세부 견적서(둘째 단추가 그 이름으로 켜진다) → 통합으로.
    await page.getByTestId('smt-estimate-open').click();
    const estimateE = page.getByTestId('smt-estimate-dialog');
    await estimateE.waitFor();
    expect((await estimateE.getByTestId('smt-estimate-title').textContent()) ?? '').toContain('통합 견적서');
    expect(await estimateE.getByTestId('smt-estimate-tab-detail').isDisabled()).toBe(true);
    const totalTable = (await estimateE.getByTestId('smt-estimate-table').innerText()).replace(/\s+/g, ' ');
    for (const text of ['메탈마스크', 'SMT 준비 금액 미정', '피더 작업비', '배송', '간접비', '기업이윤']) expect(totalTable).toContain(text);
    await estimateE.getByTestId('smt-estimate-attach-bom').click();
    expect((await estimateE.getByTestId('smt-estimate-title').textContent()) ?? '').toContain('BOM 견적서');
    expect(((await estimateE.getByTestId('smt-estimate-tab-detail').textContent()) ?? '').trim()).toBe('BOM 견적서');
    const bomTable = estimateE.getByTestId('smt-estimate-table');
    expect(await bomTable.locator('tbody tr').count()).toBe(5);
    const bomText = (await bomTable.innerText()).replace(/\s+/g, ' ');
    for (const text of ['USB-C 16P 가격 없음', '0R (1608) NC · 구매 제외 합계 제외', '10k 1% (1608)', '600원']) expect(bomText).toContain(text);
    expect((await estimateE.getByTestId('smt-estimate-totals').innerText()).replace(/\s+/g, ' ')).toContain('공급가액 15,360원 부가세 1,536원 총합계 (VAT 포함) 16,896원');
    await estimateE.getByTestId('smt-estimate-tab-total').click();
    expect((await estimateE.getByTestId('smt-estimate-title').textContent()) ?? '').toContain('통합 견적서');
    await estimateE.getByTestId('smt-estimate-close').click();
    await estimateE.waitFor({ state: 'detached' });

    await page.getByRole('button', { name: /통합 합계 블록/ }).click();
    const blocks = (await page.getByTestId('smt-blocks').textContent()) ?? '';
    for (const text of ['부품', '배송', 'GerberEye', 'PartsEyes', '사람이 입력', '입력 대기', '추정', '일부', '사람이 적을 값이 오지 않음']) {
      expect(blocks).toContain(text);
    }
    expect(blocks).not.toContain('WAITING_INPUT');

    await snapTop(page, 'admin-smt-detail-v9');

    // ── 견적 확정(§9 · §12.21) — 항목별로 금액을 고친다. 총액은 입력하지 않고 계산돼 나온다 ─────────────────────────
    // 오른쪽 「견적 확정」 패널이 SmartSMT 금액과 확정 금액을 나란히 보인다(스크롤을 따라온다). 표는 접혀 있다 — 패널의 [견적서 표]가 편다.
    const panelTotal = async (): Promise<string> => ((await page.getByTestId('smt-panel-total').textContent()) ?? '').trim();
    const panelStatus = async (): Promise<string> => (await page.getByTestId('smt-panel-status').textContent()) ?? '';
    // SmartSMT 금액 그대로: 줄 120,000 → 간접비 9,600 · 이윤 12,960, + PCB 87,000 + 부품 15,360 = 244,920 → 합계 269,412.
    expect(await panelTotal()).toBe('269,412원');
    expect(await panelStatus()).toContain('고치지 않음');
    const emptyE = (await page.getByTestId('smt-panel-empty').textContent()) ?? '';
    for (const text of ['2건', '피더 작업비', '배송']) expect(emptyE).toContain(text);
    expect(await page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    expect(await page.getByTestId('smt-lines').count()).toBe(0);
    await page.getByTestId('smt-panel-sheet').click();
    await page.getByTestId('smt-lines').waitFor();
    const lines = (await page.getByTestId('smt-lines').textContent()) ?? '';
    for (const text of ['메탈마스크', 'SMT', '피더 작업비', '입력값 없음', '배송', '관리자가 정합니다']) expect(lines).toContain(text);
    const totalText = async (): Promise<string> => ((await page.getByTestId('smt-review-total').textContent()) ?? '').trim();
    const confirm = page.getByTestId('smt-review-confirm');
    expect(await totalText()).toBe('269,412원');
    expect(await confirm.isDisabled()).toBe(true);

    // 빈 항목 둘을 채운다 — 피더 작업비 30,000 · 배송 5,000. 패널의 합계가 같이 바뀐다.
    const smtCheckText = async (): Promise<string> => (await page.getByTestId('smt-analysis-SMT').innerText()).replace(/\s+/g, ' ');
    expect((await page.getByTestId('smt-row-SMT-P03').textContent()) ?? '').toContain('입력값 없음');
    expect(await smtCheckText()).toContain('금액 없는 SMT 줄');
    await page.getByTestId('smt-row-SMT-P03').getByRole('textbox').fill('30,000');
    await expect.poll(totalText).toBe('308,616원');
    // 금액을 넣은 줄은 SmartSMT 의 "입력값 없음"이 아니라 "담당자 입력"이다 — 분석 카드의 경고에서도 빠진다.
    expect((await page.getByTestId('smt-row-state-SMT-P03').textContent()) ?? '').toContain('담당자 입력');
    expect((await page.getByTestId('smt-row-SMT-P03').textContent()) ?? '').not.toContain('입력값 없음');
    expect(await smtCheckText()).toContain('담당자가 금액 입력 1건 — 피더 작업비');
    expect(await smtCheckText()).not.toMatch(/금액 없는 SMT 줄 \d+건 — [^—]*피더 작업비/);
    await page.getByTestId('smt-row-SHIPPING').getByRole('textbox').fill('5000');
    // 줄 150,000 → 간접비 12,000 · 이윤 16,200, + 87,000 + 15,360 + 5,000 = 285,560 → 부가세 28,556 → 314,116.
    await expect.poll(totalText).toBe('314,116원');
    expect(await panelTotal()).toBe('314,116원');
    expect((await page.getByTestId('smt-row-indirect').textContent()) ?? '').toContain('12,000원');
    expect((await page.getByTestId('smt-row-profit').textContent()) ?? '').toContain('16,200원');
    expect(await page.getByTestId('smt-sheet-empty').count()).toBe(0);
    expect(await page.getByTestId('smt-panel-empty').count()).toBe(0);
    expect(await confirm.isDisabled()).toBe(false);
    expect((await page.getByTestId('smt-panel-state').textContent()) ?? '').toContain('저장하지 않은 변경');
    // 머리 · 카드도 반영 금액이다(§9.7) — SmartSMT 의 검토 필요 · 합계 막힘 대신 담당자 쪽 상태, SMT 조립 카드에 넣은 금액.
    expect((await page.getByTestId('smt-review-badge').textContent()) ?? '').toContain('저장하지 않은 변경');
    expect(await page.getByTestId('smt-empty-badge').count()).toBe(0);
    expect(((await page.getByTestId('smt-assembly-amount').textContent()) ?? '').trim()).toBe('30,000원');
    await page.getByTestId('smt-view-source').click();
    expect((await page.getByTestId('smt-assembly-amount').textContent()) ?? '').toContain('확인 필요 1건');
    expect(await page.getByTestId('smt-review-badge').count()).toBe(0);
    await page.getByTestId('smt-view-applied').click();
    await page.getByTestId('smt-row-STN-01').getByRole('textbox').fill('십만원');
    await page.getByText('0 이상의 숫자로 넣어 주세요').waitFor();
    expect(await page.getByTestId('smt-review-save').isDisabled()).toBe(true);
    expect(await page.getByTestId('smt-panel-save').isDisabled()).toBe(true);
    await page.getByTestId('smt-row-STN-01').getByRole('textbox').fill('');

    // 임시 저장 → 새로 불러와도 남아 있다. 접힌 표의 머리에도 상태와 확정 합계가 보인다.
    await page.locator('#smt-review-note').fill('피더 작업비와 배송비를 반영했습니다.');
    await page.getByTestId('smt-review-save').click();
    await expect.poll(async () => (await page.getByTestId('smt-review-status').textContent()) ?? '').toContain('임시 저장');
    expect((await page.getByTestId('smt-panel-notice').textContent()) ?? '').toContain('임시 저장했습니다.');
    await page.reload();
    await page.getByTestId('smt-review-panel').waitFor();
    expect(await panelTotal()).toBe('314,116원');
    expect(await panelStatus()).toContain('임시 저장');
    expect(((await page.getByTestId('smt-sheet-total').textContent()) ?? '').trim()).toBe('314,116원');
    expect((await page.getByTestId('smt-review-status').textContent()) ?? '').toContain('임시 저장');
    await page.getByTestId('smt-panel-sheet').click();
    await page.getByTestId('smt-lines').waitFor();
    expect(await page.getByTestId('smt-row-SMT-P03').getByRole('textbox').inputValue()).toBe('30000');
    expect(await page.getByTestId('smt-row-SHIPPING').getByRole('textbox').inputValue()).toBe('5000');
    expect(await page.locator('#smt-review-note').inputValue()).toBe('피더 작업비와 배송비를 반영했습니다.');
    expect(await totalText()).toBe('314,116원');

    // 확정(패널의 단추) → 예상 견적 · 검토서 · 목록에 확정 합계가 보인다.
    await page.getByTestId('smt-panel-confirm').click();
    await expect.poll(panelStatus).toContain('확정');
    expect((await page.getByTestId('smt-panel-notice').textContent()) ?? '').toContain('확정했습니다.');
    expect(await page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true); // 확정한 그대로면 다시 누를 것이 없다
    expect((await page.getByTestId('smt-review-badge').textContent()) ?? '').toContain('담당자 확정 314,116원');
    await page.getByTestId('smt-estimate-open').click();
    expect((await page.getByTestId('smt-estimate-confirmed').innerText()).replace(/\s+/g, ' ')).toContain('관리자 확정 합계 314,116원');
    await page.getByTestId('smt-estimate-close').click();
    await page.getByTestId('smt-estimate-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('smt-report-open').click();
    expect((await page.getByTestId('smt-report-confirmed').textContent()) ?? '').toContain('314,116원');
    await page.getByTestId('smt-report-close').click();
    await page.getByTestId('smt-report-dialog').waitFor({ state: 'detached' });
    await page.goto(`/app/admin/smt/quotes?tab=sent&q=${encodeURIComponent(ORDER_E)}`);
    await orderRow(page, ORDER_E).waitFor();
    expect(((await orderRow(page, ORDER_E).getByTestId('smt-row-amount').textContent()) ?? '').trim()).toBe('314,116원');
    expect(((await orderRow(page, ORDER_E).getByTestId('smt-row-sent').textContent()) ?? '').trim()).toBe('견적 보냄');
    expect(await orderRow(page, ORDER_E).getByTestId('smt-row-track-pcb').count()).toBe(0);

    // 되돌리기 → SmartSMT 금액으로.
    await openOrder(page, ORDER_E);
    await page.getByTestId('smt-review-panel').waitFor();
    await page.getByTestId('smt-panel-revert').click();
    await expect.poll(panelStatus).toContain('고치지 않음');
    expect((await page.getByTestId('smt-panel-notice').textContent()) ?? '').toContain('SmartSMT 가 보낸 금액으로 되돌렸습니다.');
    await expect.poll(panelTotal).toBe('269,412원');

    // ── 부품 줄 — 부품별 수량 · 단가를 고치면 부품 금액과 합계가 따라 바뀐다(§9.6) ─────────────────────────────
    // 견본의 부품 줄: R1 50×12=600 · C1 100×27.6=2,760 · U1 5×2,400=12,000 · J1 가격 없음 · R9 미실장(접어 둠).
    // 「부품 구매」 상세의 [부품 줄 열기]가 팝업을 닫고 표를 펴 부품 줄로 옮긴다.
    const partsBox = page.getByTestId('smt-row-PARTS').getByRole('textbox');
    const summary = async (): Promise<string> => ((await page.getByTestId('smt-parts-summary').textContent()) ?? '').replace(/\s+/g, ' ');
    expect(await page.getByTestId('smt-part-lines').count()).toBe(0);
    await openItem(page, 'smt-parts-card');
    await page.getByTestId('smt-parts-lines-open').click();
    await page.getByTestId('smt-item-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('smt-part-lines').waitFor();
    await expect.poll(() => page.getByTestId('smt-part-lines').evaluate((el) => el.getBoundingClientRect().top < window.innerHeight)).toBe(true);
    expect(await summary()).toContain('5종 · 가격 없음 1종 · 고친 줄 0');
    expect(await page.getByTestId('smt-part-0').count()).toBe(1);
    expect(await page.getByTestId('smt-part-4').count()).toBe(0);
    expect((await page.getByTestId('smt-part-amount-3').textContent()) ?? '').toContain('가격 없음');

    // R1 수량 50 → 60(+120), J1 단가 800(+4,000) → 부품 15,360 → 19,480.
    await page.getByTestId('smt-part-qty-0').fill('60');
    await expect.poll(async () => (await page.getByTestId('smt-part-amount-0').textContent()) ?? '').toContain('720원');
    await page.getByTestId('smt-part-price-3').fill('800');
    await expect.poll(async () => (await page.getByTestId('smt-part-amount-3').textContent()) ?? '').toContain('4,000원');
    // 공급가액 244,920 + 4,120 = 249,040 → 부가세 24,904 → 273,944. 간접비 · 기업이윤은 그대로(부품은 직접공정비가 아니다).
    await expect.poll(totalText).toBe('273,944원');
    expect(await panelTotal()).toBe('273,944원');
    expect((await page.getByTestId('smt-row-indirect').textContent()) ?? '').toContain('9,600원');
    expect(await partsBox.getAttribute('placeholder')).toBe('19,480원');
    expect(await page.getByTestId('smt-parts-applied').count()).toBe(1);
    expect(await summary()).toContain('가격 없음 0종 · 고친 줄 2');

    // 부품 금액을 직접 넣으면 그 값이 앞선다 — 244,920 − 15,360 + 20,000 = 249,560 → 274,516. 비우면 줄에서 계산한 값으로 돌아온다.
    await partsBox.fill('20000');
    await expect.poll(totalText).toBe('274,516원');
    await page.getByTestId('smt-parts-overridden').waitFor();
    await partsBox.fill('');
    await expect.poll(totalText).toBe('273,944원');
    expect(await page.getByTestId('smt-parts-overridden').count()).toBe(0);

    // 단가가 숫자가 아니면 저장할 수 없다.
    await page.getByTestId('smt-part-price-0').fill('십원');
    await page.getByText('0 이상의 숫자로 넣어 주세요').waitFor();
    expect(await page.getByTestId('smt-review-save').isDisabled()).toBe(true);
    await page.getByTestId('smt-part-price-0').fill('');

    // 임시 저장 → 새로 불러와도 남아 있고, 표를 펴면 고친 부품 줄이 펼쳐져 있다.
    await page.getByTestId('smt-review-save').click();
    await expect.poll(panelStatus).toContain('임시 저장');
    await page.reload();
    await page.getByTestId('smt-review-panel').waitFor();
    await page.getByTestId('smt-panel-sheet').click();
    await page.getByTestId('smt-part-lines').waitFor();
    expect(await page.getByTestId('smt-part-qty-0').inputValue()).toBe('60');
    expect(await page.getByTestId('smt-part-price-3').inputValue()).toBe('800');
    expect(await totalText()).toBe('273,944원');
    await snapTop(page, 'admin-smt-detail-parts');

    // 되돌리기 → 부품 줄도 SmartSMT 값으로. 목록에서도 「견적 보내기 전」으로 돌아간다.
    await page.getByTestId('smt-review-revert').click();
    await expect.poll(panelStatus).toContain('고치지 않음');
    await expect.poll(async () => page.getByTestId('smt-part-qty-0').inputValue()).toBe('');
    await expect.poll(totalText).toBe('269,412원');
    await page.goto(`/app/admin/smt/quotes?q=${encodeURIComponent(ORDER_E)}`);
    await orderRow(page, ORDER_E).waitFor();
    expect(await orderRow(page, ORDER_E).getByTestId('smt-row-sent').count()).toBe(0);
    expect(((await orderRow(page, ORDER_E).getByTestId('smt-row-amount').textContent()) ?? '').trim()).toBe('추정 509,575원');
    expect(session.pageErrors).toEqual([]);
  });

  // ── 주문 삭제(하드) — §11 ───────────────────────────────────────────────────────────────────────
  // 확정한 주문도 막지 않고 확인창이 안내한다. 지워지는 것: 주문 · 견적 · 확정 · sp_file 행 · 파일서버 파일.
  // ── 추가 작업 · 검사 — 체크를 켜고 끄면 확정 금액에 든다(§12.21) ───────────────────────────────────────────────
  // smteyes 카드처럼 켜면 단가 × 세트 수가 바로 합계에 든다. 값은 우리 확정(§9)의 줄 금액이다 — smteyes 주문의 체크는 바뀌지 않는다.
  // 견본(5세트): 프로그램 입력 끔(3,000원) · AOI 켬(20,000) · X-ray/FCT 끔(5,000 · 6,000원) · 분할 끔(1,000원) · 세척 끔(요율 없음) ·
  // 질소 켬(머리 N2, 가산 0원) · 지그 0 SET(250,000원). SmartSMT 금액: 줄 450,000 → 간접비 36,000 · 이윤 48,600,
  // + PCB 87,000 + 부품 15,360 = 636,960 → 부가세 63,696 → 700,656(피더 · 컷테이프 · 배송은 미정).
  test('추가 작업 · 검사 — 체크를 켜고 끄면 단가 × 세트 수가 확정 금액에 들고, 저장 · 확정된다', async () => {
    const { page } = session;
    await sendQuote(sharedSecret, {
      orderId: ORDER_K,
      quoteId: QUOTE_K1,
      madeAt: new Date().toISOString(),
      owner: { mbId: member, name: 'E2E 고객' },
      withFiles: false,
      version9: true,
      smtLines: true,
      addons: true,
      version14: true,
    });
    await page.goto(`/app/admin/smt/quotes?q=${encodeURIComponent(ORDER_K)}`);
    await openOrder(page, ORDER_K);
    await page.getByTestId('smt-review-panel').waitFor();

    // 견적서 버전 "14"(§12.22) — 머리의 견적 단계, 수삽 카드의 부품별 핀 수, 부품 구매 카드의 대체품.
    expect(((await page.getByTestId('smt-send-stage').textContent()) ?? '').trim()).toBe('고객 견적 요청');
    await openItem(page, 'smt-handsolder');
    expect((await page.getByTestId('smt-handsolder-rows').innerText()).replace(/\s+/g, ' ')).toContain('J1 USB-C 16P 16');
    expect((await page.getByTestId('smt-handsolder-pins-note').textContent()) ?? '').toContain('합 16핀');
    expect(await page.getByTestId('smt-handsolder-mismatch').count()).toBe(0); // 목록의 합 = 견적 줄의 핀 수(16)
    await closeItem(page);
    expect(((await page.getByTestId('smt-parts-substitute-count').textContent()) ?? '').trim()).toBe('대체품 1종');
    await openItem(page, 'smt-parts-card');
    const substitutes = (await page.getByTestId('smt-parts-substitutes').innerText()).replace(/\s+/g, ' ');
    // BOM 견적 번호가 없는 견적서라 원래 품번은 모른다 — 고객 승인으로 읽지 말라는 안내가 붙는다.
    for (const text of ['U1', 'STM32G030F6P6', 'BOM 견적이 이어지지 않아 모름', '대체품 적용', '검토 필요']) expect(substitutes).toContain(text);
    expect((await page.getByTestId('smt-parts-card-detail').textContent()) ?? '').toContain('고객 승인 여부는 견적서에 오지 않습니다');
    await closeItem(page);
    const panelTotal = async (): Promise<string> => ((await page.getByTestId('smt-panel-total').textContent()) ?? '').trim();
    const panelStatus = async (): Promise<string> => (await page.getByTestId('smt-panel-status').textContent()) ?? '';
    const check = (key: string) => page.getByTestId(`smt-addon-check-${key}`);
    const row = async (key: string): Promise<string> => ((await page.getByTestId(`smt-addon-${key}`).innerText()) ?? '').replace(/\s+/g, ' ');
    const cardAmount = async (): Promise<string> => ((await page.getByTestId('smt-addons-amount').textContent()) ?? '').trim();
    const openCard = async (): Promise<void> => {
      await openItem(page, 'smt-addons');
    };
    /** 팝업 아래의 확정 합계 — 팝업이 가린 패널과 늘 같다. */
    const dialogTotal = async (): Promise<string> => ((await page.getByTestId('smt-item-total').textContent()) ?? '').trim();

    expect(await panelTotal()).toBe('700,656원');
    await openCard();
    expect(await page.getByRole('dialog', { name: 'PCBA', exact: true }).getByRole('tab', { name: '추가 작업 · 검사' }).getAttribute('data-state')).toBe('active');
    expect(await dialogTotal()).toBe('700,656원');
    expect((await page.getByTestId('smt-item-state').textContent()) ?? '').toContain('고친 항목 없음');
    expect(await cardAmount()).toBe('20,000원');
    expect(await page.getByTestId('smt-addons-edited').count()).toBe(0);
    // 금액 줄이 없는 선택(육안 검사 0원)은 여기서 바꿀 수 없다 — 켜진 채 잠겨 있다.
    expect(await check('visual').isDisabled()).toBe(true);
    expect(await check('visual').getAttribute('data-state')).toBe('checked');
    expect(await check('program').getAttribute('data-state')).toBe('unchecked');
    expect(await check('aoi').getAttribute('data-state')).toBe('checked');

    // ① 프로그램 입력을 켠다 — 3,000원 × 5 = 15,000. 줄 465,000 → 간접비 37,200 · 이윤 50,220 → 654,780 → 720,258.
    await check('program').click();
    await expect.poll(panelTotal).toBe('720,258원');
    expect(await dialogTotal()).toBe('720,258원');
    expect((await page.getByTestId('smt-item-state').textContent()) ?? '').toContain('저장하지 않은 변경');
    expect(await cardAmount()).toBe('35,000원');
    const program = await row('program');
    for (const text of ['선택', '고침', 'MCU 프로그램 — 1회/EA × 3,000원 × 5 EA', '15,000원']) expect(program).toContain(text);
    expect(program).not.toContain('선택 안 함');
    expect(await page.getByTestId('smt-addon-amount-QA-03').inputValue()).toBe('15000');
    expect(((await page.getByTestId('smt-addons-edited').textContent()) ?? '').trim()).toBe('담당자 변경 1');
    expect((await page.getByTestId('smt-addons').textContent()) ?? '').toContain('육안 검사 · 프로그램 입력 · AOI · 질소 리플로우');
    // 금액은 줄 옆 칸에서 고칠 수 있다 — 기본 금액과 다르면 식 대신 "담당자 확정 금액". 줄 468,000 → 724,178.
    await page.getByTestId('smt-addon-amount-QA-03').fill('18000');
    await expect.poll(panelTotal).toBe('724,178원');
    expect(await row('program')).toContain('MCU 프로그램 — 담당자 확정 금액');
    await page.getByTestId('smt-addon-amount-QA-03').fill('15000');
    await expect.poll(panelTotal).toBe('720,258원');

    // ② 받은 견적서에서 켜져 있던 AOI 를 끈다 — 0원. 줄 445,000 → 694,122. 다시 켜면 받은 값으로 돌아간다(고친 것이 없다).
    await check('aoi').click();
    await expect.poll(panelTotal).toBe('694,122원');
    for (const text of ['선택 안 함', '고침', 'AOI 4,000원/EA']) expect(await row('aoi')).toContain(text);
    expect(await cardAmount()).toBe('15,000원');
    await check('aoi').click();
    await expect.poll(panelTotal).toBe('720,258원');
    expect(await row('aoi')).not.toContain('고침');

    // ③ X-ray · FCT — 켜면 X-ray(5,000 × 5 = 25,000 → 752,928), 둘 중 하나라 FCT 를 고르면 X-ray 가 꺼진다(6,000 × 5 = 30,000 → 759,462).
    await check('exam').click();
    await expect.poll(panelTotal).toBe('752,928원');
    expect(await page.getByTestId('smt-addon-pick-QA-02').getAttribute('data-state')).toBe('checked');
    await page.getByTestId('smt-addon-pick-QA-04').click();
    await expect.poll(panelTotal).toBe('759,462원');
    const exam = await row('exam');
    for (const text of ['둘 중 하나 — 기능시험 FCT', '기능시험 FCT — 1회/EA × 6,000원 × 5 EA', 'X-ray 5,000원/EA', '30,000원']) expect(exam).toContain(text);
    // 딸린 체크 「지그 제작비」 — 250,000원 × 1 SET(→ 1,086,162). SMT 조립 몫이라 이 카드 금액에는 안 든다.
    await page.getByTestId('smt-addon-extra-exam').click();
    await expect.poll(panelTotal).toBe('1,086,162원');
    expect(await cardAmount()).toBe('65,000원');
    expect(await row('exam')).toContain('SMT 고정지그 제작 — 1SET × 250,000원 × 1회 = 250,000원 (SMT 조립에 포함)');

    // ④ 특수 분할 · 세척 — 분할은 1,000 × 5 = 5,000(→ 1,092,696), 세척은 요율이 없어 금액을 넣어야 켜진다(7,000 → 1,101,844).
    await check('depanel').click();
    await expect.poll(panelTotal).toBe('1,092,696원');
    // 탭을 옮기거나 닫았다 열어도 켜 둔 것 · 넣은 금액 · 금액을 기다리는 칸이 남아 있다.
    await page.getByTestId('smt-item-dialog').getByRole('tab', { name: 'SMT 조립' }).click();
    await page.getByTestId('smt-assembly-detail').waitFor();
    expect(await dialogTotal()).toBe('1,092,696원');
    await closeItem(page);
    expect(await panelTotal()).toBe('1,092,696원');
    await openCard();
    expect(await check('depanel').getAttribute('data-state')).toBe('checked');
    expect(await page.getByTestId('smt-addon-amount-QA-03').inputValue()).toBe('15000');
    expect(await page.getByTestId('smt-addon-amount-POST-05').getAttribute('placeholder')).toBe('금액 입력');
    await page.getByTestId('smt-addon-amount-POST-05').fill('7000');
    await expect.poll(panelTotal).toBe('1,101,844원');
    const depanel = await row('depanel');
    for (const text of ['PCB 분할 — 1회/EA × 1,000원 × 5 EA', '세척 — 담당자 확정 금액', '12,000원']) expect(depanel).toContain(text);

    // ⑤ 질소 리플로우 — 머리(N2)로 켜져 온 것을 끄면 0원으로 적힌다(이 견본은 가산이 0원이라 합계는 그대로). 다시 켠다.
    await check('reflow').click();
    await expect.poll(() => row('reflow')).toContain('선택 안 함');
    await check('reflow').click();
    await expect.poll(() => row('reflow')).not.toContain('선택 안 함');
    expect(await panelTotal()).toBe('1,101,844원');
    await snap(page, 'smt-addons-edit');
    await closeItem(page);

    // 임시 저장(패널) — 켠 줄만 금액으로 저장된다. 피더 · 컷테이프 · 배송이 비어 있어 확정은 아직 못 한다.
    expect(await page.getByTestId('smt-panel-confirm').isDisabled()).toBe(true);
    await page.getByTestId('smt-panel-save').click();
    await expect.poll(panelStatus).toContain('임시 저장');
    const quoteK = (await getPrisma().spSmtQuote.findUnique({ where: { quoteId: QUOTE_K1 }, select: { id: true } })) as { id: bigint } | null;
    if (quoteK === null) throw new Error('견적 K1 이 저장되지 않았습니다');
    const savedK = await api(signJwt(ADMIN), 'GET', `/api/admin/smt/quotes/${String(quoteK.id)}`);
    expect(savedK.json?.data?.review?.lineAmounts).toEqual({ 'QA-03': 15000, 'QA-04': 30000, 'JIG-01': 250000, 'POST-02': 5000, 'POST-05': 7000 });

    // 새로 불러와도 같은 모양이다 — 줄의 고른 것 · 금액 · 담당자 변경 수, 팝업의 체크 · 고른 검사 · 금액 칸.
    await page.reload();
    await page.getByTestId('smt-review-panel').waitFor();
    expect(await panelTotal()).toBe('1,101,844원');
    expect((await page.getByTestId('smt-addons').textContent()) ?? '').toContain(
      '육안 검사 · 프로그램 입력 · X-ray · FCT · AOI · 특수 분할 · 세척 · 질소 리플로우',
    );
    expect(await cardAmount()).toBe('77,000원');
    expect(((await page.getByTestId('smt-addons-edited').textContent()) ?? '').trim()).toBe('담당자 변경 3');
    await openCard();
    for (const key of ['program', 'exam', 'aoi', 'depanel', 'reflow']) expect(await check(key).getAttribute('data-state'), key).toBe('checked');
    expect(await page.getByTestId('smt-addon-pick-QA-04').getAttribute('data-state')).toBe('checked');
    expect(await page.getByTestId('smt-addon-extra-exam').getAttribute('data-state')).toBe('checked');
    expect(await page.getByTestId('smt-addon-amount-QA-04').inputValue()).toBe('30000');
    await closeItem(page);
    // SmartSMT 원본으로 보면 체크가 잠기고, 팝업 아래에는 합계 대신 그 까닭을 적는다.
    await page.getByTestId('smt-view-source').click();
    await openCard();
    expect(await check('program').isDisabled()).toBe(true);
    expect(await page.getByTestId('smt-item-total').count()).toBe(0);
    await page.getByTestId('smt-item-readonly').waitFor();
    await closeItem(page);
    await page.getByTestId('smt-view-applied').click();

    // 빈 금액을 표에서 채우고 확정한다 — 피더 0 · 컷테이프 0 · 배송 5,000. 1,001,676 + 5,000 = 1,006,676 → 부가세 100,668 → 1,107,344.
    // 표의 추가 작업 줄 칸은 카드의 칸과 같은 값이다.
    await page.getByTestId('smt-panel-sheet').click();
    await page.getByTestId('smt-lines').waitFor();
    expect(await page.getByTestId('smt-row-QA-03').getByRole('textbox').inputValue()).toBe('15000');
    await page.getByTestId('smt-row-SMT-P03').getByRole('textbox').fill('0');
    await page.getByTestId('smt-row-SMT-P04').getByRole('textbox').fill('0');
    await page.getByTestId('smt-row-SHIPPING').getByRole('textbox').fill('5000');
    await expect.poll(panelTotal).toBe('1,107,344원');
    await page.getByTestId('smt-panel-confirm').click();
    await expect.poll(panelStatus).toContain('확정');

    // SmartSMT 가 읽어 가는 확정 견적서 — 켠 줄에는 식이 실린다("선택 안 함"이 남지 않는다). 받은 견적서는 그대로다.
    const token = signSmartsmtToken(sharedSecret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
    const read = await fetch(`${API_URL}/api/smartsmt/orders/${encodeURIComponent(ORDER_K)}?owner=${encodeURIComponent(member)}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(read.status).toBe(200);
    interface Line { code: string; amount: number | null; formula: string; count: number | null }
    const body = (await read.json()) as {
      data: { review_status: string; envelope: { quote: { lines: Line[] } }; confirmed_envelope: { quote: { lines: Line[]; integrated: { totals: { total: number } } } } };
    };
    expect(body.data.review_status).toBe('CONFIRMED');
    const confirmedLine = (code: string): Line | undefined => body.data.confirmed_envelope.quote.lines.find((line) => line.code === code);
    expect(confirmedLine('QA-03')).toMatchObject({ amount: 15000, formula: '1회/EA × 3,000원 × 5 EA' });
    expect(confirmedLine('QA-04')).toMatchObject({ amount: 30000, formula: '1회/EA × 6,000원 × 5 EA' });
    expect(confirmedLine('QA-02')).toMatchObject({ amount: 0, formula: '선택 안 함' });
    expect(confirmedLine('JIG-01')).toMatchObject({ amount: 250000, formula: '1SET × 250,000원 × 1회', count: 1 });
    expect(confirmedLine('POST-05')).toMatchObject({ amount: 7000, formula: '담당자 확정 금액' });
    expect(body.data.confirmed_envelope.quote.integrated.totals.total).toBe(1107344);
    expect(body.data.envelope.quote.lines.find((line) => line.code === 'QA-03')).toMatchObject({ amount: 0, formula: '선택 안 함' });

    // 되돌리기 → 추가 작업도 받은 견적서 그대로.
    await page.getByTestId('smt-panel-revert').click();
    await expect.poll(panelStatus).toContain('고치지 않음');
    await expect.poll(panelTotal).toBe('700,656원');
    expect(await cardAmount()).toBe('20,000원');
    expect(await page.getByTestId('smt-addons-edited').count()).toBe(0);
    await openCard();
    expect(await check('program').getAttribute('data-state')).toBe('unchecked');
    await closeItem(page);
    expect(session.pageErrors).toEqual([]);
  });

  test('주요 내용 PCBA — SMT 조립 smteyes 분류 표 · 작업 준비 · 소계 넷, 견적서로 셀 수 있는 어긋남', async () => {
    const { page } = session;
    await sendQuote(sharedSecret, {
      orderId: ORDER_I,
      quoteId: QUOTE_I1,
      madeAt: new Date().toISOString(),
      owner: { mbId: member, name: 'E2E 고객' },
      withFiles: false,
      version9: true,
      smtLines: true,
      reportImage: true,
    });
    await page.goto(`/app/admin/smt/quotes?q=${encodeURIComponent(ORDER_I)}`);
    await openOrder(page, ORDER_I);
    await page.getByTestId('smt-assembly').waitFor();
    // 줄의 경고 배지(확인 N)를 보고 팝업을 연다.
    expect((await page.getByTestId('smt-assembly-warn').textContent()) ?? '').toContain('확인 3');
    expect(await page.getByTestId('smt-assembly-placement').count()).toBe(0);
    expect((await page.getByTestId('smt-assembly').textContent()) ?? '').toContain('양면 · 장당 4점 · 5세트');
    // 묶음 합계 — 조립의 미정 두 줄 + (조립 410,000 + 수삽 20,000 + 추가 작업 20,000).
    expect((await page.getByTestId('smt-group-pcba-amount').textContent()) ?? '').toContain('확인 필요 2건 + 450,000원');
    await openItem(page, 'smt-assembly');

    // 머리 — 미정 줄 둘(피더 · 사급 컷테이프)과 금액이 있는 줄의 합. 0원 줄(지그 · 질소)은 그 밖의 비용에서 뺀다.
    expect((await page.getByTestId('smt-assembly-amount').textContent()) ?? '').toContain('확인 필요 2건 + 410,000원');
    const placement = (await page.getByTestId('smt-assembly-placement').innerText()).replace(/\s+/g, ' ');
    for (const text of ['칩자재 일반 2 5 10점 58원 580원', '이형자재 1 5 5점 58원 290원', 'IC 1 5 5개 958원 4,790원', 'BGA(일반) 0 5 0개 — 0원', 'BGA(Fine 피치) 0 5 0개 — 0원']) {
      expect(placement).toContain(text);
    }
    const prep = (await page.getByTestId('smt-assembly-prep').innerText()).replace(/\s+/g, ' ');
    for (const text of ['티칭 및 초도품 확인 1LOT 50,000원 50,000원', '피더 작업비 — — 확인 필요', '릴 연장 작업 4릴 5,000원 20,000원']) expect(prep).toContain(text);
    const others = (await page.getByTestId('smt-assembly-others').innerText()).replace(/\s+/g, ' ');
    for (const text of ['제조자료 검토 40,000원', '사급 컷테이프 피더 추가작업비 확인 필요', '샘플 최소작업비 조정 294,340원']) expect(others).toContain(text);
    expect(others).not.toContain('고정지그');
    const sums = (await page.getByTestId('smt-assembly-sums').innerText()).replace(/\s+/g, ' ');
    for (const text of ['부품 실장 소계 5,660원', '작업 준비 소계 확인 필요 1건 + 70,000원', '그 밖의 비용 소계 확인 필요 1건 + 334,340원', 'SMT 조립 합계 확인 필요 2건 + 410,000원']) {
      expect(sums).toContain(text);
    }
    // 어긋남 — 릴 연장 · 실장 점수에 수삽 줄(J1)이 들어 있다, 사급이 없는데 사급 컷테이프가 미정. 피치를 모르는 줄은 따로.
    const card = (await page.getByTestId('smt-assembly-detail').textContent()) ?? '';
    for (const text of [
      '릴 연장 4릴은 부품 줄 수와 같습니다 — 수삽 줄 1줄이 들어 있습니다(SMT 줄 3)',
      '실장 점수 4점에 수삽 부품 1개가 들어 있습니다(SMT 3점)',
      '사급 부품이 없는데(도급만) 사급 컷테이프 피더 추가작업비가 미정입니다',
      '피치를 모르는 줄(QFN 표준피치)은 표준 단가로 계산했습니다 — 피치 미확인 REF U1.',
    ]) {
      expect(card).toContain(text);
    }
    await closeItem(page);

    // 메탈마스크를 시키지 않은 주문(판 13 실견적 그대로) — 0원 · 수량 · 단가 "—", 조립에 필요하다는 경고와 시킬 때의 금액.
    expect((await page.getByTestId('smt-stencil').textContent()) ?? '').toContain('TOP/BOTTOM 2개 · 미적용 (안 시킨 공정)');
    const stencil = (await (await openItem(page, 'smt-stencil')).textContent()) ?? '';
    for (const text of [
      '메탈마스크를 시키지 않았습니다(주문 공정에 없음)',
      '시킨다면 2 SET × 요율 120,000원 = 240,000원',
      '견적서의 조달 값은 도급(TURNKEY)으로 와 있습니다',
      '메탈마스크 없음',
    ]) {
      expect(stencil).toContain(text);
    }
    expect((await page.getByTestId('smt-stencil-row').innerText()).replace(/\s+/g, ' ')).toContain('메탈마스크 제작 TOP/BOTTOM — — 0원');
    await closeItem(page);

    // 수삽 카드(§12.9) — smteyes 머리 "N EA · REF · 총 Pin 수(세트 전부)", 장당 핀 × 세트, 부품별 핀은 견적서에 없어 "—",
    // 설명에 '표면 실장'이 있는 수삽 부품(J1) 경고.
    const solderRow = (await page.getByTestId('smt-handsolder').textContent()) ?? '';
    for (const text of ['1 EA · J1 · 총 Pin 수 80개', '20,000원']) expect(solderRow).toContain(text);
    const solder = (await (await openItem(page, 'smt-handsolder')).textContent()) ?? '';
    for (const text of ['장당 16핀 × 5세트 = 80핀 (라이브러리 추정)', '250원/핀', '부품별 핀 수는 견적서 버전 14 부터 옵니다']) {
      expect(solder).toContain(text);
    }
    expect((await page.getByTestId('smt-handsolder-surface').textContent()) ?? '').toContain('J1 USB-C 16P');
    expect((await page.getByTestId('smt-handsolder-rows').innerText()).replace(/\s+/g, ' ')).toContain('J1 USB-C 16P —');
    await closeItem(page);
    // 옛 견적서 — 대체품 표시 · 견적 단계 칸도 없다.
    await openItem(page, 'smt-parts-card');
    expect((await page.getByTestId('smt-parts-substitutes-none').textContent()) ?? '').toContain('견적서 버전 14 부터 옵니다');
    await closeItem(page);
    expect(await page.getByTestId('smt-parts-substitute-count').count()).toBe(0);
    expect(await page.getByTestId('smt-send-stage').count()).toBe(0);

    // 추가 작업 · 검사 카드(§12.10) — 고른 것은 줄의 식으로(고객이 고른 목록은 견적서에 없다): 육안 · AOI 고름, 프로그램 안 고름(단가),
    // 세척은 요율이 없어 끄면 0원에 설명만(§12.19 실측 — 켜면 금액이 비고 UNKNOWN_RATE), 질소는 머리의 N2. 카드 금액은 고른 줄의 합(질소는 SMT 조립 몫이라 뺀다).
    expect((await page.getByTestId('smt-addons').textContent()) ?? '').toContain('육안 검사 · AOI · 질소 리플로우');
    expect((await page.getByTestId('smt-addons-amount').textContent()) ?? '').toContain('20,000원');
    await openItem(page, 'smt-addons');
    const addonRows = (await page.getByTestId('smt-addons-rows').innerText()).replace(/\s+/g, ' ');
    for (const text of [
      '선택 육안검사 — 1회/EA × 0원 × 5 EA 0원',
      '선택 AOI — 1회/EA × 4,000원 × 5 EA 20,000원',
      '프로그램 입력 선택 안 함 MCU 프로그램 3,000원/EA —',
      '특수 분할 · 세척 선택 안 함 PCB 분할 1,000원/EA 세척 —',
      '질소 리플로우 선택',
      'SMT 조립에 포함',
    ]) {
      expect(addonRows).toContain(text);
    }
    await closeItem(page);
    expect((await page.getByTestId('smt-basic-work').textContent()) ?? '').toContain('PCB 분할 · 세척 · 완충 및 외부포장 — 조립비에 포함');

    // 분석 결과(§12.11) — smteyes 오른쪽 패널. 주문 정보는 수삽을 떼고 배송 · 간접비 · 이윤을 더해 줄의 합 = 공급가액(어긋남 띠 없음).
    const analysis = page.getByTestId('smt-analysis');
    expect((await analysis.textContent()) ?? '').toContain('확인 필요 3곳 · 7건');
    expect((await analysis.textContent()) ?? '').not.toContain('다릅니다');
    const orderInfo = (await page.getByTestId('smt-analysis-order').innerText()).replace(/\s+/g, ' ');
    for (const text of [
      'PCB 제작 87,000원',
      '부품 구매 (5종 · 8개) 15,360원 가격 없음 1종 별도',
      'SMT 조립 미정 +410,000원 금액 없는 줄 2건',
      '메탈마스크 0원',
      '수삽 20,000원',
      '추가 작업 · 검사 20,000원',
      '배송 미정',
      '간접비 36,000원',
      '기업이윤 48,600원',
      '공급가액 (추정) 636,960원',
      '부가세 (추정) 63,696원',
      '최종합계 (추정) 700,656원',
    ]) {
      expect(orderInfo).toContain(text);
    }
    // 확인 필요 — PCB(층수 어긋남) · BOM(검색 결과 · 가격 없음 · 미실장 표기 · checks 의 수량 ≠ REF) · SMT(checks 의 극성 반대 · 금액 없는 줄,
    // 알림: 테스트 포인트 · 소형 칩). SMT 의 checks 에 걸린 것이 있으니 smteyes 의 "오류 없음. 정상"은 없다.
    const pcbCheck = (await page.getByTestId('smt-analysis-PCB').innerText()).replace(/\s+/g, ' ');
    for (const text of ['PCB 확인 1건', '제작규격 · Standard — 87,000원', '사양 층수 4층 ↔ 거버에서 잰 구리층 6층']) expect(pcbCheck).toContain(text);
    const bomCheck = (await page.getByTestId('smt-analysis-BOM').innerText()).replace(/\s+/g, ' ');
    for (const text of [
      'BOM 확인 4건',
      '부품 확인 — 검토 필요 1종 · 재고 없음 1종',
      '가격 없음 — 1종 (1개)',
      'BOM 값에 미실장 표기가 있는데 실장 — J1',
      'BOM 수량과 REF 수가 다름 — C1',
    ]) {
      expect(bomCheck).toContain(text);
    }
    const smtCheck = (await page.getByTestId('smt-analysis-SMT').innerText()).replace(/\s+/g, ' ');
    for (const text of [
      'SMT 확인 2건',
      '테스트 포인트 · 패드 · 점퍼 · 실드캔 · 나사구멍 — TP1, TP2',
      '극성 표시가 거버 실크와 반대로 보이는 부품 — D1',
      '금액 없는 SMT 줄 2건 — 피더 작업비 · 사급 컷테이프 피더 추가작업비',
      '소형 칩 검사 권장 — 소형칩(metric 0201, 03015, 0402) 2개 = 검사 권장',
    ]) {
      expect(smtCheck).toContain(text);
    }
    expect(smtCheck).not.toContain('오류 없음');

    // PCBA Details(§12.12) — smteyes 창. 전체 핀 수 · Lead Time 은 견적서에 없다. 표는 SMT 를 견적 줄 코드로 나눠 줄의 합 = 공급가액
    // (smteyes 는 SMT 합계를 Placement 한 줄에 넣는다). 양면 가산 줄이 없으면 Double Side 는 "—".
    await page.getByTestId('smt-pcba-open').click();
    await page.getByTestId('smt-pcba-dialog').waitFor();
    const pcbaInfo = (await page.getByTestId('smt-pcba-info').innerText()).replace(/\s+/g, ' ');
    for (const text of ['제작 형태 샘플', '제작 수량 5세트 · 총 5세트', '전체 핀 수 견적서에 없음', '수삽 핀 수 자동 · 16핀 · 1장', 'Lead Time 견적서에 없음']) {
      expect(pcbaInfo).toContain(text);
    }
    const pcbaRows = (await page.getByTestId('smt-pcba-rows').innerText()).replace(/\s+/g, ' ');
    for (const text of [
      'PCB 제작 87,000원',
      '부품 구매 5종 · 8개 15,360원 가격 없음 1종 별도',
      'Placement 칩 수동소자 · QFN 표준피치 · 이형부품 외 1 300,000원',
      'Program / Setup 제조자료 검토 · 피더 작업비 · 사급 컷테이프 피더 추가작업비 외 2 110,000원 확인 필요 2건',
      'Stencil 메탈마스크 제작 · SMT 고정지그 제작 0원',
      'Double Side / Fine Pitch —',
      'Hand Solder 16Pin × 250원 × 5 EA (라이브러리 추정) 20,000원',
      '검사비 AOI 20,000원',
      '그 밖 후공정 질소(N₂) 리플로우 가산 · PCB 분할 · 세척 0원',
      '운송비 미정',
      '간접비 공정 직접비 450,000원 × 간접비율 8% 36,000원',
      '기업이윤 (공정 직접비 + 간접비) × 기업이윤율 10% 48,600원',
      '합계 (VAT 별도) 줄의 합 636,960원 636,960원',
    ]) {
      expect(pcbaRows).toContain(text);
    }

    await page.keyboard.press('Escape');
    await page.getByTestId('smt-pcba-dialog').waitFor({ state: 'detached' });

    // 예상 견적 창(§12.13 · §12.16) — 통합 견적서: 머리(견적번호 · 유효기간 = 견적일자 + 30일) · 수신(견적서 주인의 회원 정보) ·
    // 공급자 · 결제계좌(쇼핑몰 기본환경설정 — 값은 DB 마다 달라 칸만 본다) · 표 · Remark · 합계. 별첨 → SMT · PCB 견적서.
    await page.getByTestId('smt-estimate-open').click();
    const estimate = page.getByTestId('smt-estimate-dialog');
    await estimate.waitFor();
    const part = async (id: string): Promise<string> => (await estimate.getByTestId(`smt-estimate-${id}`).innerText()).replace(/\s+/g, ' ');
    const metaText = await part('meta');
    expect(metaText).toContain(`견적번호 ${QUOTE_I1}`);
    const dates = /견적일자 (\d{4}-\d{2}-\d{2}) 유효기간 (\d{4}-\d{2}-\d{2})/.exec(metaText);
    expect(dates, metaText).not.toBeNull();
    expect(Date.parse(dates?.[2] ?? '') - Date.parse(dates?.[1] ?? '')).toBe(30 * 86_400_000);
    for (const text of ['회사명', '이름', '연락처', '이메일']) expect(await part('recipient')).toContain(text);
    for (const text of ['상호', '대표자', '주소', '담당자']) expect(await part('supplier')).toContain(text);
    expect(await part('supplier')).not.toContain('읽지 못했습니다');
    const totalRows = await part('table');
    for (const text of [
      'PCB PCB 제작 4층 · FR-4 · 1.6mm · HASL(lead) · 1oz 당사 구매 5장 17,400원 87,000원 별첨',
      '도급 당사 구매 가격 없음 1종은 금액에 없음 5 SET 3,072원 15,360원',
      '고객 제공 NO — 0원',
      '메탈마스크 제작 안 시킴',
      // 조립은 작업 단계마다 한 줄(줄마다의 식은 별첨 SMT 견적서), 고르지 않은 추가 작업은 싣지 않는다.
      'SMT 준비 금액 미정 2건 제조자료 검토',
      'SMT 실장 칩 수동소자',
      '간접비 직접공정비 × 간접비율 8% 1회 — 36,000원',
      '기업이윤 (직접공정비 + 간접비) × 기업이윤율 10% 1회 — 48,600원',
      '배송 1회 — 미정',
    ]) {
      expect(totalRows).toContain(text);
    }
    expect(totalRows).not.toContain('선택 안 함');
    for (const text of ['희망 납품일 2026-11-20 (견적일보다', '결제계좌', '확인 필요 부품, 배송, SMT 작업비', '제작에 들어가면 PCB / SMT는 작업 취소가 불가합니다']) expect(await part('foot')).toContain(text);
    expect(await part('totals')).toContain('공급가액 (추정) 636,960원 부가세 63,696원 총합계 (VAT 포함) 700,656원');
    // 별첨 → SMT 견적서: 묶음마다 소계, 합계는 SMT 작업비(조립 공급가 + 부가세), 바닥에 금액 없는 줄.
    await estimate.getByTestId('smt-estimate-attach-smt').click();
    expect(await part('title')).toBe('SMT 견적서');
    expect(((await estimate.getByTestId('smt-estimate-tab-detail').textContent()) ?? '').trim()).toBe('SMT 견적서');
    const smtRows = await part('table');
    for (const text of [
      'PCBA SMT 준비 제조자료 검토',
      '피더 작업비 입력값 없음',
      'SMT 실장 칩 수동소자',
      'SMT 소계 확인 필요 2건 + 410,000원',
      '수삽 및 후공정 소계 20,000원',
      '검사 · 시험 · 프로그램 소계 20,000원',
      '기타 원가 · 이윤 간접비',
    ]) {
      expect(smtRows).toContain(text);
    }
    expect(await part('totals')).toContain('공급가액 534,600원 부가세 53,460원 총합계 (VAT 포함) 588,060원');
    expect(await part('pending')).toContain('피더 작업비 · 사급 컷테이프 피더 추가작업비');
    // 통합으로 돌아가 → PCB 견적서: 표 한 줄 + PCB 사양.
    await estimate.getByTestId('smt-estimate-tab-total').click();
    await estimate.getByTestId('smt-estimate-attach-pcb').click();
    expect(await part('title')).toBe('PCB 견적서');
    expect(await part('table')).toContain('TG130-140 / 4L / 5pcs 5 17,400원 87,000원');
    for (const text of ['PCB 사양', '패턴폭/간격 6/6 mil', 'PCB색상 녹색']) expect(await part('specs')).toContain(text);
    expect(await part('totals')).toContain('공급가액 87,000원 부가세 8,700원 총합계 (VAT 포함) 95,700원');
    await estimate.getByTestId('smt-estimate-close').click();
    await estimate.waitFor({ state: 'detached' });

    // 검토서(§12.15) — 머리의 [검토서] 가 A4 문서를 연다. 받은 견적서만으로 만든다: 판정은 확인 필요 건수(0건 = 주문 가능),
    // 금액 미반영 부품은 실장 줄만(NC 별도), 최종 금액은 배송 줄까지 줄의 합 = 공급가. 견적서에 없는 것은 "견적서에 없음".
    await page.getByTestId('smt-report-open').click();
    const report = page.getByTestId('smt-report-dialog');
    await report.waitFor();
    const section = async (key: string): Promise<string> => (await report.getByTestId(`smt-report-${key}`).innerText()).replace(/\s+/g, ' ');
    const cover = await section('cover');
    for (const text of ['조건부 주문 가능', '확인 7건(PCB 확인 · BOM 확인 · SMT 확인)', '현재 예상 합계 (추정) 700,656원', '공급가 636,960원 + VAT 63,696원']) {
      expect(cover).toContain(text);
    }
    const reportStats = await section('stats');
    for (const text of ['4점 실장점 / 세트', '4종 부품 종수 (실장)', '7건 확인 필요']) expect(reportStats).toContain(text);
    expect(await section('confirm')).toContain('BOM 확인: 가격 없음 — 1종 (1개)');
    const reportSummary = await section('summary');
    for (const text of [
      'PCB 제작 조건부',
      '자재 조달 확인 필요 실장 4종 중 1종 금액 미반영 · NC 1종 별도',
      'SMT 실장 확인 필요 4점, BGA 0개, 소형 칩 2점',
      '데이터 정합성 확인 필요 확인 필요 2항목 / NC 4개',
    ]) {
      expect(reportSummary).toContain(text);
    }
    const reportPcb = await section('pcb');
    for (const text of ['실장 면 양면 면별(Top · Bottom) 점수는 견적서에 없음', '검사 · 추가 공정 수삽 및 수동 납땜 · 육안 검사 · AOI', '드릴 합계 · 지름별 수 · 최소 홀 견적서에 없음']) {
      expect(reportPcb).toContain(text);
    }
    const reportBom = await section('bom');
    for (const text of ['5종 BOM 줄', '3종 당사 구매 · 금액 반영', '1종 당사 구매 · 금액 미반영', '1종 NC (구매 제외)', '재고 없음 1종 0종 1종 J1']) expect(reportBom).toContain(text);
    const reportChecks = await section('checks');
    for (const text of ['확인 극성 표시가 거버 실크와 반대로 보이는 부품 D1', '알림 테스트 포인트 · 패드 · 점퍼 · 실드캔 · 나사구멍 TP1, TP2']) expect(reportChecks).toContain(text);
    const reportCost = await section('cost');
    for (const text of [
      '피더 작업비 작업 준비 — 미정',
      '조립 공급가 (미정 줄 제외) 534,600원',
      '자재 금액 미반영 1종 제외 15,360원',
      '조립 미정 줄 2건 제외 534,600원',
      '배송 미정 —',
      '공급가 (추정) 위 줄의 합 636,960원',
      '현재 예상 합계 (추정) 확인 항목 반영 후 확정 700,656원',
    ]) {
      expect(reportCost).toContain(text);
    }
    expect(await section('notes')).toContain('「도급」과 금액 미반영 부품은 샘플피씨비가 사서 싣는 줄만 셉니다');
    // 그림 — 약속한 이름(report_board_top)으로 온 동봉 파일이 표지에 보인다. 다른 그림은 오지 않았으니 한 장뿐.
    const reportImages = report.getByTestId('smt-report-images').locator('img');
    await reportImages.first().waitFor();
    expect(await reportImages.count()).toBe(1);
    expect(await reportImages.first().getAttribute('alt')).toBe('보드 (TOP)');
    expect(await reportImages.first().evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await report.getByTestId('smt-report-close').click();
    await report.waitFor({ state: 'detached' });
  });

  test('부품 블록 ↔ BOM 견적 — 링크 · 검토 상태, 품목 확인 기록 · 후보 선택(작성 중인 서비스 견적), 어긋나면 알린다', async () => {
    const { page } = session;
    const prisma = getPrisma();
    const admin = signJwt(ADMIN);
    // 서비스 계정의 BOM 견적 — 견본 견적서(review 모양)의 부품 줄 R1 · C1 · U1 · J1 · R9~R12 와 같은 순서 · 같은 REF.
    // J1 은 가격이 없다(후보는 찾았지만 자동 선정이 안 됨 — 실견적 BOM 1740 의 근거를 줄인 것), U1 은 가격은 있지만 엔진이 확인을 요구한다.
    const evidence = {
      policyVersion: 'engine-procurement-projection-v13', componentId: 'e2e-usb', componentStatus: 'spec_partial',
      selectionApplicationState: 'not_selected', confirmationRequired: false, procurementUnavailabilityReason: 'other',
      identityFallback: true, candidateStatus: 'spec_partial', selectionMode: 'review', candidateCount: 5, eligibleCandidateCount: 0,
      selectedMpn: null, selectedManufacturer: null, selectedSupplier: null, selectedSupplierSku: null,
      identityConfidence: 0, specificationConfidence: 0.75, conflicts: [], missingRequirements: ['mount_style'], reasons: ['part_type_match'],
      corroboratingSuppliers: ['mouser'], groupedCandidateCount: 4, alternativeCandidateCount: 0, recommendedCandidateKey: null,
      selectedCandidateKey: null, selectedTechnicalRank: null, recommendationType: 'none', decisionReasonCodes: ['engine-procurement-unavailable'],
      verifiedRequirementCount: 3, requiredRequirementCount: 7, priceEvidence: null,
    };
    const reviewEvidence = {
      ...evidence, componentId: 'e2e-mcu', componentStatus: 'spec_compatible', selectionApplicationState: 'provisional_selected',
      confirmationRequired: true, procurementUnavailabilityReason: null, identityFallback: false, candidateStatus: 'spec_compatible',
      candidateCount: 2, eligibleCandidateCount: 1, groupedCandidateCount: 2, selectedMpn: 'STM32G030F6P6', selectedManufacturer: 'ST',
      selectedSupplier: 'digikey', selectedSupplierSku: 'U1-ND', missingRequirements: [], decisionReasonCodes: [],
    };
    const offer = (sku: string, unitPrice: number, breakQty: number) => ({
      offerKey: `ok2:e2e-${sku}`, supplier: 'digikey', supplierSku: sku, packaging: 'Cut Tape', breakQty, unitPrice, currency: 'KRW',
      unitPriceKrw: unitPrice, moq: 1, orderMultiple: null, stock: 5000, priceBreaks: [{ qty: 1, price: unitPrice }],
      fetchedAt: '2026-12-03T20:39:30.000Z', pinned: false,
    });
    const source = (refs: string[], mpn: string) => ({
      sheetName: 'BOM', sourceRows: [2], referenceDesignators: refs, valueRaw: mpn, inputPartNumber: mpn, inputManufacturer: null,
      packageCode: null, procurementDisposition: 'eligible', quantityResolution: 'verified', quantityConfirmed: false,
    });
    const bom = (await prisma.spBomQuote.create({
      data: {
        mbId: SERVICE_MB_ID, title: BOM_TITLE, fileName: 'bom.xlsx', sourceKind: 'upload', status: 'draft', buildStatus: 'ready',
        enrichStatus: 'done', procurementMode: 'mass', setQty: 5, spareQty: 0, itemsTotal: 15360, shippingFee: 0, managementFee: 0,
        finalTotal: 15360, usdKrwRateUsed: 1352.62, uncostedCount: 1,
        sheets: { create: { sheetIndex: 0, sheetName: 'BOM', status: 'parsed', componentCount: 5, selected: true } },
        items: {
          create: [
            { rowIdx: 0, mpn: 'RC0603FR-0710KL', manufacturerName: 'Yageo', bomQty: 10, orderQty: 50, matchStatus: 'auto', selectionSource: 'auto',
              selectedOffer: offer('R1-ND', 12, 50), lineTotalKrw: 600, sourceRow: source(['R1'], 'RC0603FR-0710KL'), sourceSheetIndex: 0, sourceSheetName: 'BOM' },
            { rowIdx: 1, mpn: 'CL10B104KB8NNNC', manufacturerName: 'Samsung', bomQty: 20, orderQty: 100, matchStatus: 'auto', selectionSource: 'auto',
              selectedOffer: offer('C1-ND', 27.6, 100), lineTotalKrw: 2760, sourceRow: source(['C1'], 'CL10B104KB8NNNC'), sourceSheetIndex: 0, sourceSheetName: 'BOM' },
            { rowIdx: 2, mpn: 'STM32G030F6P6', manufacturerName: 'ST', bomQty: 1, orderQty: 5, matchStatus: 'auto', selectionSource: 'auto',
              matchEvidence: reviewEvidence, selectedOffer: offer('U1-ND', 2400, 1), lineTotalKrw: 12000, sourceRow: source(['U1'], 'STM32G030F6'),
              sourceSheetIndex: 0, sourceSheetName: 'BOM' },
            { rowIdx: 3, mpn: 'USB-C-16P-E2E', manufacturerName: null, bomQty: 1, orderQty: 1, matchStatus: 'none', selectionSource: 'none',
              matchEvidence: evidence, sourceRow: source(['J1'], 'USB-C-16P-E2E'), sourceSheetIndex: 0, sourceSheetName: 'BOM' },
            { rowIdx: 4, mpn: 'RC0603JR-070RL', manufacturerName: 'Yageo', bomQty: 4, orderQty: 0, matchStatus: 'auto', selectionSource: 'auto',
              selectedOffer: offer('R9-ND', 12.1, 1), lineTotalKrw: 0, sourceRow: source(['R9', 'R10', 'R11', 'R12'], 'RC0603JR-070RL'), sourceSheetIndex: 0, sourceSheetName: 'BOM' },
          ],
        },
      },
      include: { items: { orderBy: { rowIdx: 'asc' } } },
    })) as { id: bigint; items: { id: bigint }[] };
    const bomId = String(bom.id);
    const [, c1, u1, j1] = bom.items;
    if (c1 === undefined || u1 === undefined || j1 === undefined) throw new Error('BOM 견적의 행이 모자랍니다');

    // J1 의 엔진 후보 하나 — 관리자가 고를 수 있는 후보(구매 조건 1개, 필요 수량 5).
    const candMpn = `E2E-USBC-${RUN_TAG}`;
    const candKey = `ik1:e2e-smt-${RUN_TAG.toLowerCase()}`;
    const candOfferKey = `ok2:e2e-smt-${RUN_TAG.toLowerCase()}`;
    const componentDecision = {
      procurement_policy_version: 'supplier-procurement-decision-v1', selection_application_policy_version: 'supplier-selection-application-v3',
      status: 'automatic_recommended', selection_application_state: 'automatic_selected', confirmation_required: false,
      unavailability_reason_policy_version: 'supplier-procurement-unavailability-v1', primary_unavailability_reason: null,
      required_quantity: 5, target_currency: 'KRW', currency_rate_snapshot_id: `e2e-smt-${RUN_TAG}`,
      currency_rate_as_of: '2026-08-11T09:00:00+09:00', currency_rate_source: 'e2e-fixture',
      technical_preselection_identity_key: candKey, technical_preselection_evidence_key: candKey.replace('ik1:', 'ek1:'),
      application_candidate_identity_key: candKey, application_candidate_evidence_key: candKey.replace('ik1:', 'ek1:'),
      technical_fallback_used: false, price_optimization_used: false, automatic_offer_key: candOfferKey, review_offer_key: null,
      recommendation_reason_codes: ['fixture-automatic'],
    };
    const candidatePayload = {
      candidateKey: candKey, identityKey: candKey, technicalRank: 1, technicalReviewRank: null, selectionRecommendation: 'preselect',
      reviewRecommended: false, status: 'verified_exact', selectionMode: 'exact', safety: 'safe', selectionEligibility: 'automatic',
      autoEligible: true, manualSelectable: true, selectionReasonCodes: ['verified_exact'], mpn: candMpn, manufacturerName: 'E2E Molex',
      description: 'USB-C 리셉터클 16P (e2e 후보)', category: 'connector', packageCode: null, lifecycleStatus: 'Active', lifecycleState: 'active',
      lifecycleCode: 'active', lastBuyDate: null,
      lifecycleSources: [{ supplier: 'mouser', code: 'active', status: 'Active', lastBuyDate: null, fetchedAt: '2026-08-11T00:00:00.000Z' }],
      replacementSources: [], replacementForMpn: null, replacementType: null, datasheetUrl: null, imageUrl: null,
      identityConfidence: 1, specificationConfidence: 1, conflicts: [], missingRequirements: [], reasons: ['품번과 제조사가 정확히 일치합니다.'],
      corroboratingSuppliers: ['mouser'], verifiedRequirementCount: 3, requiredRequirementCount: 3, requirementAssessments: [],
      verificationComplete: true, strictCategoryCoverage: true, technicalEvidenceKey: candKey.replace('ik1:', 'ek1:'),
      normalizedSpecs: {}, specComparisons: {}, packageComparison: { status: 'match' },
      offers: [
        {
          offerKey: candOfferKey, supplier: 'mouser', offerKind: 'supplier_offer', supplierSku: `E2E-SMT-${RUN_TAG}`, packaging: 'Cut Tape',
          stock: 5000, moq: 1, orderMultiple: 1, productUrl: null, leadTime: null, fetchedAt: '2026-08-11T00:00:00.000Z',
          priceBreaks: [{ qty: 1, price: 0.5, currency: 'USD' }],
          procurementDecision: {
            procurement_policy_version: 'supplier-procurement-decision-v1', procurement_mode: 'sample', offer_key_version: 'supplier-offer-key-v2',
            rank_scope: 'identity_and_technical_evidence', offer_key: candOfferKey, calculation_status: 'calculated', required_quantity: 5,
            order_quantity: 5, applied_price_break_quantity: 1, source_unit_price: 0.5, source_currency: 'USD', exchange_rate: 1400,
            target_currency: 'KRW', converted_unit_price: 700, line_total: 3500, stock_short: false, stock_short_quantity: 0, surplus_quantity: 0,
            excessive_order: false, price_rank: 1, purchase_fit_rank: 1, purchasable: true, recommendation: 'automatic', reason_codes: [],
          },
        },
      ],
      procurementDecision: componentDecision, engineCandidates: [], procurementDisposition: 'eligible', quantityResolution: 'verified',
      dispositionReasonCodes: [],
    };
    await prisma.spBomQuoteCandidate.create({
      data: {
        quoteId: bom.id, quoteItemId: j1.id, candidateKey: candKey, technicalRank: 1, status: 'verified_exact', selectionMode: 'exact',
        safety: 'safe', autoEligible: true, mpn: candMpn, manufacturerName: 'E2E Molex', payload: candidatePayload,
      },
    });

    await sendQuote(sharedSecret, {
      orderId: ORDER_J,
      quoteId: QUOTE_J1,
      madeAt: new Date().toISOString(),
      owner: { mbId: member, name: 'E2E 고객' },
      withFiles: false,
      version9: true,
      version14: true,
      partsQuoteRef: bomId,
    });
    const quoteJ = (await prisma.spSmtQuote.findUnique({ where: { quoteId: QUOTE_J1 }, select: { id: true } })) as { id: bigint } | null;
    if (quoteJ === null) throw new Error('견적 J 가 저장되지 않았습니다');
    const detailUrl = `/app/admin/smt/quotes/${String(quoteJ.id)}`;
    const openParts = async (stamp: string): Promise<void> => {
      await page.goto(`${detailUrl}?_t=${stamp}`);
      await page.getByTestId('smt-analysis').waitFor();
      await openItem(page, 'smt-parts-card');
      await page.getByTestId('smt-parts-unpriced').waitFor();
    };
    const flat = async (testId: string): Promise<string> => ((await page.getByTestId(testId).innerText()) ?? '').replace(/\s+/g, ' ');
    interface PartsBom {
      state: string;
      bom: Record<string, unknown> | null;
      rows: { line: number; itemId: string; candidateCount: number; offer: unknown; review: { required: boolean; completed: boolean; stale: boolean } }[];
    }
    const readPartsBom = async (): Promise<PartsBom> => {
      const res = await api(admin, 'GET', `/api/admin/smt/quotes/${String(quoteJ.id)}`);
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      return res.json?.data?.partsBom as PartsBom;
    };

    // 상세 API — 연결 상태와 줄별 요약. 후보 수는 공급사 중복을 묶은 수(근거의 groupedCandidateCount 4 — 묶기 전은 5).
    // 서비스 계정의 견적이라 작성 중에도 관리자가 고칠 수 있다(editable). 확인 대상은 U1(엔진 확인 요구) · J1(가격 없음) 둘.
    const before = await readPartsBom();
    expect(before.state).toBe('linked');
    expect(before.bom).toMatchObject({ id: bomId, itemCount: 5, status: 'draft', itemsTotal: 15360, editable: true });
    expect(before.rows.map((row) => row.line)).toEqual([0, 1, 2, 3, 4]);
    expect(before.rows[3]).toMatchObject({ itemId: String(j1.id), candidateCount: 4, offer: null, review: { required: true, completed: false } });
    expect(before.rows.filter((row) => row.review.required).map((row) => row.line)).toEqual([2, 3]);

    // BOM 상세에서도 — 같은 견적을 Case 상세로 열면 품목 표가 온전한 모양(RFQ 행 선택 · 부품 추가 포함, REF 없음)으로 뜨고,
    // 서비스 계정의 작성 중 견적이라 확인 대상이 "남음"으로 세어지며, 후보 서랍 · 부품 검색이 강제 변경 안내 없이 열린다.
    // (후보 서랍은 CaseExternals 에서 CaseCandidateDrawer 로 떼어 냈다 — Case 상세 쪽이 그대로인지 본다.)
    await page.goto(`/app/admin/smartbom/cases/${bomId}`);
    const caseItems = page.getByTestId('bom-items-section');
    await caseItems.waitFor();
    const caseText = ((await caseItems.innerText()) ?? '').replace(/s+/g, ' ');
    for (const text of ['관리자 품목 확인', '2건 남음', '다음 RFQ 발송 행 선택', '협력사 RFQ', '부품 추가']) expect(caseText).toContain(text);
    expect(caseText).not.toContain('REF U1');
    const caseRow = caseItems.getByTestId(`bom-item-${String(j1.id)}`);
    const caseDrawer = page.getByRole('dialog', { name: '부품 선택', exact: true });
    await caseRow.getByRole('button', { name: '검토하기', exact: true }).click();
    await caseDrawer.waitFor();
    await caseDrawer.locator('article').filter({ hasText: candMpn }).first().getByRole('button', { name: '구매 조건으로 선택', exact: true }).waitFor();
    const caseDrawerText = ((await caseDrawer.innerText()) ?? '').replace(/s+/g, ' ');
    for (const text of ['현재 견적에는 적용할 수 없습니다', '관리자 강제 변경']) expect(caseDrawerText).not.toContain(text);
    await page.keyboard.press('Escape');
    await caseDrawer.waitFor({ state: 'detached' });
    await caseRow.getByRole('button', { name: '부품 검색·변경', exact: true }).click();
    await caseDrawer.waitFor();
    expect(await caseDrawer.getByRole('tab', { name: '전체 부품 검색' }).getAttribute('data-state')).toBe('active');
    await page.keyboard.press('Escape');
    await caseDrawer.waitFor({ state: 'detached' });
    await snapTop(page, 'smt-parts-bom-case');

    // BOM 견적을 읽지 못하면 — 서랍이 뜨지 않으니 팝업을 닫고 오류가 있는 「부품 품목 확인」으로 옮긴다.
    const bomDetail = (url: URL): boolean => url.pathname === `/api/admin/bom-quotes/${bomId}`;
    await page.route(bomDetail, (route) =>
      route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ result: false, error: 'NOT_FOUND', message: '없음' }) }),
    );
    await openParts('bom-failed');
    await page.getByTestId('smt-parts-candidates-3').click();
    await page.getByTestId('smt-item-dialog').waitFor({ state: 'detached' });
    await page.getByTestId('smt-parts-review').getByText('BOM 견적을 찾을 수 없습니다').waitFor();
    await page.unroute(bomDetail);

    // 화면 — BOM 견적으로 가는 링크(새 탭) · 상태, 가격 없는 줄에 BOM 의 검토 상태 · 후보 수, 품목 확인 요약.
    await openParts('linked');
    const link = page.getByTestId('smt-parts-bom-link');
    expect(((await link.textContent()) ?? '').trim()).toBe(`#${bomId}`);
    expect(await link.getAttribute('href')).toContain(`/app/admin/smartbom/cases/${bomId}`);
    expect(await link.getAttribute('target')).toBe('_blank');
    expect((await page.getByTestId('smt-parts-bom-status').textContent()) ?? '').toContain('작성 중');
    expect(await page.getByTestId('smt-parts-bom-notice').count()).toBe(0);
    expect(await page.getByTestId('smt-parts-bom-drift').count()).toBe(0);
    expect(await flat('smt-parts-bom-summary')).toContain('후보 있음 1종 · 후보 없음 0종');
    const rowJ1 = await flat('smt-parts-unpriced-3');
    for (const text of ['J1', 'USB-C 16P', 'THT', '재고 없음', '기술 검토', '금액 미산출', '후보 4개', '후보·근거']) expect(rowJ1).toContain(text);
    expect(await page.getByTestId('smt-parts-unpriced-0').count()).toBe(0); // 가격 있는 줄은 이 표에 없다
    expect(((await page.getByTestId('smt-parts-card-warn').textContent()) ?? '').trim()).toBe('확인 2');
    for (const text of ['2건 남음', '확인 대상 2건 중 0건 확인']) expect(await flat('smt-parts-review-bar')).toContain(text);
    expect(await page.getByTestId('smt-parts-review').count()).toBe(0); // 열기 전에는 BOM 견적 전체를 읽지 않는다
    // 대체품(§12.22) — 견적서가 대체품으로 표시한 U1 에 BOM 견적 원본의 품번(원래 품번)을 붙인다.
    const substituteU1 = await flat('smt-parts-substitute-2');
    for (const text of ['U1', 'STM32G030F6P6', 'STM32G030F6 ', '대체품 적용']) expect(substituteU1).toContain(text);
    expect(substituteU1).not.toContain('이어지지 않아');
    await snap(page, 'smt-parts-bom-linked');

    // [품목 확인 열기] — 팝업이 닫히고 그 자리로 옮겨 간다. BOM 상세와 같은 품목 표가 뜬다. RFQ 행 선택 · 협력사 RFQ 열 · 부품 추가는 없고 부품 칸에 REF 가 보인다.
    await page.getByTestId('smt-parts-review-open').click();
    await page.getByTestId('smt-item-dialog').waitFor({ state: 'detached' });
    const review = page.getByTestId('smt-parts-review');
    const items = review.getByTestId('bom-items-section');
    await items.waitFor();
    const itemsText = ((await items.innerText()) ?? '').replace(/\s+/g, ' ');
    for (const text of ['품목 확인 · 부품 변경', '2건 남음', '확인 필요 2', 'STM32G030F6P6', 'REF U1', 'REF R9, R10, R11, R12', '후보·근거', '부품 검색·변경']) {
      expect(itemsText).toContain(text);
    }
    for (const text of ['다음 RFQ 발송 행 선택', '협력사 RFQ', '부품 추가', '수동 행 제거']) expect(itemsText).not.toContain(text);
    expect((await review.getByTestId('smt-parts-review-bom').getAttribute('href')) ?? '').toContain(`/app/admin/smartbom/cases/${bomId}`);
    await snapTop(page, 'smt-parts-review');

    // U1 [확인 완료] — 작성 중인 서비스 견적에 확인 기록이 남고, 부품 구매의 남은 건수가 줄어든다.
    const reviewed = page.waitForResponse(
      (response) => response.request().method() === 'PUT' && response.url().endsWith(`/api/admin/bom-quotes/${bomId}/item-reviews`),
    );
    await review.getByTestId(`bom-item-${String(u1.id)}`).getByRole('button', { name: '확인 완료', exact: true }).click();
    expect((await reviewed).status(), '품목 확인 저장').toBe(200);
    await expect.poll(async () => ((await page.getByTestId('smt-parts-card-warn').textContent()) ?? '').trim()).toBe('확인 1');
    await openItem(page, 'smt-parts-card');
    expect(await flat('smt-parts-review-bar')).toContain('확인 대상 2건 중 1건 확인');
    const records = (await prisma.spBomQuoteItemReview.findMany({ where: { quoteId: bom.id }, select: { quoteItemId: true, action: true, actorMbId: true } })) as {
      quoteItemId: bigint;
      action: string;
      actorMbId: string;
    }[];
    expect(records).toEqual([{ quoteItemId: u1.id, action: 'confirmed', actorMbId: ADMIN.mbId }]);

    // [후보·근거] — 팝업을 둔 채 그 행의 후보 서랍이 위에 뜬다(잠금 · 강제 변경 안내 없이 고를 수 있다). 서랍만 닫히고 팝업은 남는다.
    const candidates = page.waitForResponse(
      (response) => response.request().method() === 'GET' && response.url().endsWith(`/api/admin/bom-quotes/${bomId}/items/${String(j1.id)}/candidates`),
    );
    await page.getByTestId('smt-parts-candidates-3').click();
    expect((await candidates).status(), '후보 조회').toBe(200);
    const drawer = page.getByRole('dialog', { name: '부품 선택', exact: true });
    await drawer.waitFor();
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'detached' });
    expect(await page.getByTestId('smt-parts-card-detail').count()).toBe(1);
    await page.getByTestId('smt-parts-candidates-3').click();
    await drawer.waitFor();
    const candidateCard = drawer.locator('article').filter({ hasText: candMpn }).first();
    await candidateCard.waitFor();
    const drawerText = ((await drawer.innerText()) ?? '').replace(/\s+/g, ' ');
    expect(drawerText).toContain('Excel 원본 USB-C-16P-E2E');
    for (const text of ['현재 견적에는 적용할 수 없습니다', '관리자 강제 변경']) expect(drawerText).not.toContain(text);
    await snap(page, 'smt-parts-bom-drawer');

    // 후보를 고른다 — 확인 창(강제 변경 아님) → 저장. BOM 견적의 행이 바뀌고 견적은 작성 중 그대로다.
    await candidateCard.getByRole('button', { name: '구매 조건으로 선택', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: '이 부품으로 변경할까요?', exact: true });
    await confirm.waitFor();
    const confirmText = ((await confirm.innerText()) ?? '').replace(/\s+/g, ' ');
    for (const text of ['USB-C-16P-E2E', candMpn, 'E2E Molex', '5개']) expect(confirmText).toContain(text);
    expect(confirmText).not.toContain('관리자 강제 변경');
    const selected = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith(`/api/admin/bom-quotes/${bomId}/items/${String(j1.id)}/selection`),
    );
    await confirm.getByRole('button', { name: '변경 적용', exact: true }).click();
    expect((await selected).status(), '부품 변경').toBe(200);
    await drawer.waitFor({ state: 'detached' });
    const picked = (await prisma.spBomQuoteItem.findUnique({
      where: { id: j1.id },
      select: { mpn: true, matchStatus: true, selectionSource: true, selectedCandidateKey: true, selectedOffer: true, lineTotalKrw: true },
    })) as { mpn: string; matchStatus: string; selectionSource: string; selectedCandidateKey: string | null; selectedOffer: unknown; lineTotalKrw: unknown };
    expect(picked).toMatchObject({ mpn: candMpn, matchStatus: 'manual', selectionSource: 'admin', selectedCandidateKey: candKey });
    expect(picked.selectedOffer).not.toBeNull();
    expect(picked.lineTotalKrw).not.toBeNull();
    const quoteAfter = (await prisma.spBomQuote.findUnique({ where: { id: bom.id }, select: { status: true, mbId: true, itemsTotal: true } })) as {
      status: string;
      mbId: string;
      itemsTotal: number;
    };
    expect(quoteAfter).toMatchObject({ status: 'draft', mbId: SERVICE_MB_ID }); // 검토 중으로 넘어가지 않는다(강제 변경이 아니다)
    expect(quoteAfter.itemsTotal).toBeGreaterThan(15360);

    // 팝업은 그대로 열려 있고, SMT 상세가 다시 읽는다 — 가격 없는 줄에 BOM 에서 고른 구매 조건, 부품값 합이 견적서 뒤에 바뀌었다는 알림(견적서 금액은 그대로).
    await expect.poll(() => flat('smt-parts-unpriced-3')).toContain('견적서를 만든 뒤 BOM 에서 고른 것');
    expect(await flat('smt-parts-unpriced-3')).toContain('mouser');
    expect(await flat('smt-parts-bom-summary')).toContain('BOM 에서는 가격이 붙음 1종');
    const drift = await flat('smt-parts-bom-drift');
    for (const text of ['부품값 합이 견적서를 만든 뒤 바뀌었습니다', '15,360원']) expect(drift).toContain(text);
    await snap(page, 'smt-parts-dialog-picked');
    // 부품 금액은 스마트 BOM Case 의 확정 합계로 받는다(§13.8) — 그래서 [BOM 단가 가져오기](§12.21)도, 팝업 아래의 확정 합계도 없다.
    expect(await page.getByTestId('smt-parts-import').count()).toBe(0);
    expect(await page.getByTestId('smt-item-total').count()).toBe(0);
    await closeItem(page);
    // 반영 금액(기본, §9.7) — 이어진 BOM 견적의 확정가가 부품 금액이다. 아직 확정 전이라 미정이고, 견적서 금액은 원본으로 보면 그대로다.
    expect((await page.getByTestId('smt-parts-card-amount').textContent()) ?? '').toContain('미정');
    expect((await page.getByTestId('smt-parts-card').getByTestId('smt-source-mark').textContent()) ?? '').toContain('BOM 확정 전');
    await page.getByTestId('smt-view-source').click();
    expect((await page.getByTestId('smt-parts-card-amount').textContent()) ?? '').toContain('15,360원');
    expect(await page.getByTestId('smt-parts-card').getByTestId('smt-source-mark').count()).toBe(0);
    // 진행 줄은 견적서가 아니라 의뢰의 것이라 원본으로 봐도 그대로다(§18).
    expect(await page.getByTestId('smt-group-parts').getByTestId('smt-part-open').count()).toBe(1);
    await page.getByTestId('smt-view-applied').click();
    const after = await readPartsBom();
    expect(after.state).toBe('linked');
    expect(after.rows[3]?.offer).not.toBeNull();
    expect(after.rows[2]?.review).toMatchObject({ required: true, completed: true });
    await snapTop(page, 'smt-parts-review-picked');

    // 견적서를 받을 때 이 BOM 견적의 복제본이 BOM 견적관리에 올라갔다 — 오른쪽 패널의 부품 줄이 "확정 전"이고,
    // 그 Case 로 가는 길은 「주요 내용」 PARTS 묶음의 진행 줄에 하나만 있다(§18).
    const partsTrack = page.getByTestId('smt-track-parts');
    expect((await partsTrack.getByTestId('smt-track-state').innerText()).trim()).toBe('확정 전');
    expect(await partsTrack.getByRole('link').count()).toBe(0);
    expect(await page.getByTestId('smt-group-parts').getByTestId('smt-part-open').count()).toBe(1);
    await snapTop(page, 'smt-parts-bom-track');

    // 구획의 닫기 — 구획이 사라진다.
    await review.getByTestId('smt-parts-review-close').click();
    await review.waitFor({ state: 'detached' });

    // 이어진 Case 가 없는 견적(트랙 이전의 지난 견적)이면 [BOM 단가 가져오기]가 있다 — 팝업을 둔 채 확정 합계가 바로 바뀐다.
    const smtDetail = (url: URL): boolean => url.pathname === `/api/admin/smt/quotes/${String(quoteJ.id)}`;
    await page.route(smtDetail, async (route) => {
      const response = await route.fetch();
      const json = (await response.json()) as { data: { trackPrices: unknown[] } };
      json.data.trackPrices = [];
      await route.fulfill({ response, json });
    });
    await openParts('import');
    expect(await flat('smt-parts-import-text')).toContain('가격이 붙은 줄 1');
    const importBefore = await flat('smt-item-total');
    await page.getByTestId('smt-parts-import').click();
    await expect.poll(() => flat('smt-parts-import-text')).toContain('확정 금액에 넣었습니다');
    expect(await page.getByTestId('smt-parts-import').isDisabled()).toBe(true);
    expect(await flat('smt-item-total')).not.toBe(importBefore);
    expect(await flat('smt-item-total')).toBe(await flat('smt-panel-total'));
    expect(await page.getByTestId('smt-item-dialog').count()).toBe(1);
    await closeItem(page);
    await page.unroute(smtDetail);

    // REF 가 어긋나면 견적은 잇되 줄 대조는 하지 않는다 — 표에 BOM 칸이 없다(품목 확인은 BOM 견적으로 열 수 있다).
    await prisma.spBomQuoteItem.update({ where: { id: c1.id }, data: { sourceRow: source(['C7'], 'CL10B104KB8NNNC') } });
    await openParts('mismatch');
    expect((await page.getByTestId('smt-parts-bom-notice').textContent()) ?? '').toContain('줄별 대조는 하지 않습니다');
    expect(await page.getByTestId('smt-parts-bom-link').count()).toBe(1);
    expect(await page.getByTestId('smt-parts-candidates-3').count()).toBe(0);
    expect(await page.getByTestId('smt-parts-bom-summary').count()).toBe(0);
    expect(await page.getByTestId('smt-parts-card-warn').count()).toBe(0);
    expect(await page.getByTestId('smt-parts-review-open').count()).toBe(1);
    expect((await page.getByTestId('smt-parts-unpriced-3').textContent()) ?? '').toContain('USB-C 16P');

    // 서비스 계정의 견적이 아니면(다른 환경의 번호가 남의 견적과 겹친 것) 잇지 않는다 — 그 견적의 내용도, 품목 확인도 없다.
    await prisma.spBomQuote.update({ where: { id: bom.id }, data: { mbId: `sim-e2e-other-${RUN_TAG.toLowerCase()}` } });
    await openParts('not-service');
    expect((await page.getByTestId('smt-parts-bom-notice').textContent()) ?? '').toContain('서비스 계정의 견적이 아닙니다');
    expect(await page.getByTestId('smt-parts-bom-link').count()).toBe(0);
    expect(await page.getByTestId('smt-parts-bom-status').count()).toBe(0);
    expect(await page.getByTestId('smt-parts-review-bar').count()).toBe(0);
    // 고객(서비스 계정이 아닌 회원)의 작성 중 견적은 관리자 API 가 그대로 막는다 — 확인 기록도, 부품 변경도.
    const stamp = ((await prisma.spBomQuote.findUnique({ where: { id: bom.id }, select: { updatedAt: true } })) as { updatedAt: Date }).updatedAt.toISOString();
    const blockedReview = await api(admin, 'PUT', `/api/admin/bom-quotes/${bomId}/item-reviews`, {
      itemIds: [String(u1.id)],
      completed: false,
      expectedQuoteUpdatedAt: stamp,
    });
    expect(blockedReview.status, JSON.stringify(blockedReview.json)).toBe(409);
    expect(blockedReview.json?.error).toBe('INVALID_QUOTE_STATUS');
    const blockedSelection = await api(admin, 'POST', `/api/admin/bom-quotes/${bomId}/items/${String(j1.id)}/selection`, {
      kind: 'candidate',
      candidateKey: candKey,
      offerKey: null,
      expectedQuoteUpdatedAt: stamp,
      force: false,
    });
    expect(blockedSelection.status, JSON.stringify(blockedSelection.json)).toBe(409);
    expect(blockedSelection.json?.error).toBe('INVALID_QUOTE_STATUS');

    // BOM 견적이 없으면(지워짐) 알린다 — 카드의 나머지는 그대로 뜬다.
    await prisma.spBomQuote.deleteMany({ where: { id: bom.id } });
    await openParts('not-found');
    expect((await page.getByTestId('smt-parts-bom-notice').textContent()) ?? '').toContain('찾을 수 없습니다');
    expect(await page.getByTestId('smt-parts-bom-link').count()).toBe(0);
    expect((await page.getByTestId('smt-parts-basis').textContent()) ?? '').toContain(bomId);
  });

  test('선택 삭제 — 취소하면 그대로, 확인하면 확정한 주문까지 견적 · 파일 행 · 파일서버 파일이 사라진다', async () => {
    const { page } = session;
    const prisma = getPrisma();
    const owner = { mbId: member, name: 'E2E 고객' };
    const madeAt = new Date().toISOString();
    await sendQuote(sharedSecret, { orderId: ORDER_F, quoteId: QUOTE_F1, madeAt, owner, withFiles: true, version9: true });
    await sendQuote(sharedSecret, { orderId: ORDER_G, quoteId: QUOTE_G1, madeAt, owner, withFiles: false });

    // PCB 금액은 PCB Case 의 확정가다(§13.8) — 견적을 보내기 전에 PCB 프로세스로 넣는다.
    await priceSmtPcbPart(signJwt(ADMIN), ORDER_F);
    // F 는 확정까지 해 둔다(고객 견적관리에 확정 금액으로 보이는 상태).
    const quoteF = (await prisma.spSmtQuote.findUnique({ where: { quoteId: QUOTE_F1 }, select: { id: true } })) as {
      id: bigint;
    } | null;
    if (quoteF === null) throw new Error('견적 F1 이 저장되지 않았습니다');
    const confirmed = await api(signJwt(ADMIN), 'PUT', `/api/admin/smt/quotes/${String(quoteF.id)}/review`, {
      lineAmounts: { 'SMT-P03': 30000 },
      blockAmounts: { SHIPPING: 5000 },
      confirm: true,
    });
    expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
    const stored = (await prisma.spFile.findMany({
      where: { refType: 'sp_smt_quote', refId: quoteF.id },
      select: { pathToken: true },
    })) as { pathToken: string }[];
    expect(stored.length).toBeGreaterThan(0);
    const fileStatus = async (token: string): Promise<number> =>
      (await fetch(`${FILE_SERVER_URL}/api/download/${encodeURIComponent(token)}`)).status;
    expect(await fileStatus(stored[0]?.pathToken ?? '')).toBe(200);

    await page.goto(`/app/admin/smt/quotes?tab=all&q=${encodeURIComponent(PREFIX)}`);
    await orderRow(page, ORDER_F).waitFor();
    await orderRow(page, ORDER_G).waitFor();
    expect(await page.getByRole('button', { name: /^선택 \d+건 영구 삭제$/ }).isDisabled()).toBe(true);

    await page.getByRole('checkbox', { name: `${ORDER_F} 선택` }).click();
    await page.getByRole('checkbox', { name: `${ORDER_G} 선택` }).click();
    await page.getByRole('button', { name: '선택 2건 영구 삭제', exact: true }).click();

    // 안내: 건수 · 확정한 주문이 포함됨 · 되돌릴 수 없음 — 취소하면 아무것도 지우지 않는다.
    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    const text = (await dialog.textContent()) ?? '';
    expect(text).toContain('선택한 주문 2건을 삭제합니다');
    expect(text).toContain('확정한 견적이 있는 주문 1건이 포함돼 있습니다');
    expect(text).toContain('되돌릴 수 없습니다');
    await dialog.getByRole('button', { name: '취소' }).click();
    await dialog.waitFor({ state: 'detached' });
    expect(await orderRow(page, ORDER_F).count()).toBe(1);
    expect((await prisma.spSmtOrder.count({ where: { orderId: { in: [ORDER_F, ORDER_G] } } })) as number).toBe(2);

    // 확인 — 목록에서 사라지고 결과가 건수로 온다.
    await page.getByRole('button', { name: '선택 2건 영구 삭제', exact: true }).click();
    await dialog.waitFor();
    await dialog.getByRole('button', { name: '2건 영구 삭제', exact: true }).click();
    const notice = page.getByTestId('smt-delete-notice');
    await notice.waitFor();
    expect((await notice.textContent()) ?? '').toContain('주문 2건을 삭제했습니다 (견적 2건 · 파일 ');
    await expect.poll(() => orderRow(page, ORDER_F).count()).toBe(0);
    expect(await orderRow(page, ORDER_G).count()).toBe(0);
    expect(await orderRow(page, ORDER_A).count()).toBe(1); // 고르지 않은 주문은 그대로
    await dialog.waitFor({ state: 'detached' }); // 닫히는 애니메이션이 사진에 찍히지 않게
    await snapTop(page, 'admin-smt-list-deleted');

    // DB 와 파일서버 — 주문 · 견적(확정 포함) · 파일 행 · 실제 파일이 모두 없다.
    expect((await prisma.spSmtOrder.count({ where: { orderId: { in: [ORDER_F, ORDER_G] } } })) as number).toBe(0);
    expect((await prisma.spSmtQuote.count({ where: { quoteId: { in: [QUOTE_F1, QUOTE_G1] } } })) as number).toBe(0);
    expect((await prisma.spSmtReview.count({ where: { quoteRefId: quoteF.id } })) as number).toBe(0);
    expect((await prisma.spFile.count({ where: { refType: 'sp_smt_quote', refId: quoteF.id } })) as number).toBe(0);
    for (const file of stored) expect(await fileStatus(file.pathToken)).toBe(404);
    expect(session.pageErrors).toEqual([]);
  });

  test('상세의 주문 삭제 — 확인하면 지우고 목록으로 돌아간다', async () => {
    const { page } = session;
    const prisma = getPrisma();
    await sendQuote(sharedSecret, {
      orderId: ORDER_H,
      quoteId: QUOTE_H1,
      madeAt: new Date().toISOString(),
      owner: { mbId: member, name: 'E2E 고객' },
      withFiles: false,
    });

    await page.goto(`/app/admin/smt/quotes?q=${encodeURIComponent(ORDER_H)}`);
    await openOrder(page, ORDER_H);
    await page.waitForURL(/\/app\/admin\/smt\/quotes\/\d+/);
    await page.getByTestId('smt-analysis').waitFor();
    await page.getByTestId('smt-delete-order').click();

    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    expect((await dialog.textContent()) ?? '').toContain(`주문 ${ORDER_H} 을(를) 삭제합니다`);
    await dialog.getByRole('button', { name: '영구 삭제', exact: true }).click();

    // 목록으로 돌아가고, 주문은 없다.
    await page.waitForURL(/\/app\/admin\/smt\/quotes(\?|$)/);
    expect(await orderRow(page, ORDER_H).count()).toBe(0);
    expect((await prisma.spSmtOrder.count({ where: { orderId: ORDER_H } })) as number).toBe(0);
    expect((await prisma.spSmtQuote.count({ where: { quoteId: QUOTE_H1 } })) as number).toBe(0);
  });
});
