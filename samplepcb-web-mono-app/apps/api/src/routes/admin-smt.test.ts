import { Readable } from 'node:stream';
import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import auth from '../plugins/auth';
import { deleteFromFileServer, openFromFileServer } from '../lib/file-server';
import type { AdminSmtAssemblyType, AdminSmtLogiItemType, AdminSmtOrderTrackType, AdminSmtPoBoardItemType, AdminSmtQueueItemType, AdminSmtShopOrderType, AdminSmtWorkOrderType, SmtQueueBucket } from '@sp/api-contract';
import { getMembersByIds } from '../lib/g5-db';
import type * as G5Db from '../lib/g5-db';
import { buildSampleEnvelope } from '../lib/smartsmt-sample';
import { loadSmtAssembly, moveSmtAssembly, recordSmtSupplied } from '../lib/smartsmt-assembly';
import { readSmtRecipient, readSmtSupplier } from '../lib/smartsmt-parties';
import { readSmtPartsBom } from '../lib/smartsmt-parts-bom';
import { loadSmtPartsOfCase } from '../lib/smartsmt-part-selections';
import { createSmtPart, discardSmtCases, keepSmtParts, loadSmtParts, settleSmtParts, smtPartsHavePo } from '../lib/smartsmt-parts';
import { loadSmtPcbSpecEdits } from '../lib/smartsmt-pcb-spec';
import { loadSmtOrderTracks, loadSmtTrackPrices, smtCasesStamp } from '../lib/smartsmt-pricing';
import type * as SmartsmtPricing from '../lib/smartsmt-pricing';
import { loadSmtPaymentItems } from '../lib/smartsmt-payments';
import type * as SmartsmtPayments from '../lib/smartsmt-payments';
import { pullSmartsmtQuote } from '../lib/smartsmt-pull';
import { fillSmartsmtPulledQuote } from '../lib/smartsmt-replay';
import { getSmtBomBuild, startSmtBomBuild } from '../lib/smartsmt-bom-build';
import { loadSmtQueueItems } from '../lib/smartsmt-queue';
import { loadSmtBadgeCounts } from '../lib/smartsmt-badges';
import { loadSmtLogiBoard } from '../lib/smartsmt-logistics-board';
import type * as SmartsmtLogiBoard from '../lib/smartsmt-logistics-board';
import type * as SmartsmtPartSelections from '../lib/smartsmt-part-selections';
import type * as SmartsmtPcbSpec from '../lib/smartsmt-pcb-spec';
import { loadSmtPoBoard } from '../lib/smartsmt-po-board';
import type * as SmartsmtPoBoard from '../lib/smartsmt-po-board';
import { loadSmtPoDetail } from '../lib/smartsmt-po-detail';
import { loadSmtWorkOrder, recordSmtWorkChecks, setSmtWorkPlan } from '../lib/smartsmt-work-check';
import { loadSmtWorkProgress } from '../lib/smartsmt-work-order';
import { issueSmtInspection, loadSmtInspectionStates, loadSmtInspections, reopenSmtInspection, saveSmtInspection } from '../lib/smartsmt-inspection';
import type * as SmartsmtQueue from '../lib/smartsmt-queue';
import type * as SmartsmtPull from '../lib/smartsmt-pull';
import { changeSmtCart, changeSmtReview, loadSmtShopOrders, releaseSmtCart, smtShopLinkOf } from '../lib/smartsmt-shop-order';
import type * as SmartsmtShopOrder from '../lib/smartsmt-shop-order';
import type { LockedSmtOrder, SmtShopLink } from '../lib/smartsmt-shop-order';
import { takeSmtClaimFiles } from '../lib/smartsmt-claim';
import { takeSmtInspectionFiles } from '../lib/smartsmt-inspection';
import { adminSmtRoutes } from './admin-smt';

const { db } = vi.hoisted(() => ({
  db: {
    spSmtOrder: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(), deleteMany: vi.fn() },
    spSmtQuote: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), deleteMany: vi.fn() },
    spFile: { findMany: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
    spSmtReceiveLog: { findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    spSmtReview: { upsert: vi.fn(), deleteMany: vi.fn() },
    spSmtPart: { count: vi.fn(), findMany: vi.fn() },
  },
}));
vi.mock('../lib/prisma', () => ({ prisma: db }));
// 회원 조회만 흉내로 바꾼다 — 주문 상태 판정(isPaidOrderLineStatus 등 순수 함수)은 진짜를 쓴다.
vi.mock('../lib/g5-db', async (original) => ({ ...(await original<typeof G5Db>()), getMembersByIds: vi.fn() }));
vi.mock('../lib/smartsmt-parties', () => ({ readSmtRecipient: vi.fn(), readSmtSupplier: vi.fn() }));
vi.mock('../lib/smartsmt-parts-bom', () => ({ readSmtPartsBom: vi.fn() }));
vi.mock('../lib/smartsmt-part-selections', async (original) => ({ ...(await original<typeof SmartsmtPartSelections>()), loadSmtPartsOfCase: vi.fn() }));
vi.mock('../lib/file-server', () => ({ openFromFileServer: vi.fn(), uploadToFileServer: vi.fn(), deleteFromFileServer: vi.fn() }));
// 부품 견적(BOM) 만들기(§13.18) — 만들기 자체는 smartsmt-bom-build 시험이 지킨다.
vi.mock('../lib/smartsmt-bom-build', () => ({ getSmtBomBuild: vi.fn(), startSmtBomBuild: vi.fn() }));
// 가져온 견적의 동봉 파일 채우기(§13.17) — 채우기 자체는 smartsmt-replay 시험이 지킨다.
vi.mock('../lib/smartsmt-replay', () => ({ fillSmartsmtPulledQuote: vi.fn(() => Promise.resolve(null)) }));
vi.mock('../lib/smartsmt-pull', async (original) => ({
  ...(await original<typeof SmartsmtPull>()),
  pullSmartsmtQuote: vi.fn(),
}));
// 영카트 주문 상태(docs §13) — 카트 · 주문 헤더 조회는 흉내로 바꾼다. 판정 함수(isSmtOrderedQuote 등)는 진짜를 쓴다.
vi.mock('../lib/smartsmt-shop-order', async (original) => ({
  ...(await original<typeof SmartsmtShopOrder>()),
  loadSmtShopOrders: vi.fn(),
  smtShopLinkOf: vi.fn(),
  releaseSmtCart: vi.fn(),
  changeSmtCart: vi.fn(),
  changeSmtReview: vi.fn(),
}));
vi.mock('../lib/smartsmt-payments', async (original) => ({
  ...(await original<typeof SmartsmtPayments>()),
  loadSmtPaymentItems: vi.fn(),
}));
// 이행 파트(docs §13.6) — 만들기 · 요약은 lib/smartsmt-parts.test.ts 가 본다. 여기서는 라우트의 연결만.
vi.mock('../lib/smartsmt-parts', () => ({ loadSmtParts: vi.fn(), settleSmtParts: vi.fn(), createSmtPart: vi.fn(), keepSmtParts: vi.fn(), smtPartsHavePo: vi.fn(), discardSmtCases: vi.fn() }));
// 담당자가 고친 PCB 사양(docs §27.3) — 옮기는 규칙은 lib/smartsmt-pcb-spec.test.ts 가 본다. 여기서는 라우트의 연결만.
vi.mock('../lib/smartsmt-pcb-spec', async (original) => ({ ...(await original<typeof SmartsmtPcbSpec>()), loadSmtPcbSpecEdits: vi.fn() }));
// 트랙의 금액(docs §13.8) — 읽기는 lib/smartsmt-pricing.test.ts 가 본다. 블록 맵은 진짜 함수를 쓴다.
vi.mock('../lib/smartsmt-pricing', async (original) => ({
  ...(await original<typeof SmartsmtPricing>()),
  loadSmtTrackPrices: vi.fn(),
  loadSmtOrderTracks: vi.fn(),
  smtCasesStamp: vi.fn(),
}));
// SMT 조립(docs §13.7) — 전이 규칙은 lib/smartsmt-assembly.test.ts 가 본다. 여기서는 라우트의 연결만.
vi.mock('../lib/smartsmt-assembly', () => ({ loadSmtAssembly: vi.fn(), moveSmtAssembly: vi.fn(), recordSmtSupplied: vi.fn() }));
// 클레임 사진 정리(§13.14) — 의뢰를 지울 때 함께 부른다. 정리 자체는 smartsmt-claim 이 지킨다.
vi.mock('../lib/smartsmt-claim', () => ({ takeSmtClaimFiles: vi.fn() }));
// 생산 · 납품 목록 — 줄을 만드는 일은 lib 시험이 본다. 칸 세기(countSmtQueue)는 진짜를 쓴다.
vi.mock('../lib/smartsmt-queue', async (original) => ({ ...(await original<typeof SmartsmtQueue>()), loadSmtQueueItems: vi.fn() }));
// 발주·EQ 「전체」(§20) — 묶음을 만드는 일은 lib/smartsmt-po-board.test.ts 가 본다. 거르기 · 세기는 진짜를 쓴다.
vi.mock('../lib/smartsmt-po-board', async (original) => ({ ...(await original<typeof SmartsmtPoBoard>()), loadSmtPoBoard: vi.fn() }));
vi.mock('../lib/smartsmt-po-detail', () => ({ loadSmtPoDetail: vi.fn() }));
// 작업지시서(§23.6) — 줄과 저장은 lib/smartsmt-work-order · work-check 시험이 본다. 여기서는 라우트의 연결만.
vi.mock('../lib/smartsmt-work-check', () => ({ loadSmtWorkOrder: vi.fn(), recordSmtWorkChecks: vi.fn(), setSmtWorkPlan: vi.fn() }));
vi.mock('../lib/smartsmt-work-order', () => ({ loadSmtWorkProgress: vi.fn() }));
// 검사성적서(§26) — 채우기 · 발급 점검 · 저장은 lib/smartsmt-inspection.test.ts 가 본다. 여기서는 라우트의 연결만.
vi.mock('../lib/smartsmt-inspection', () => ({
  loadSmtInspections: vi.fn(),
  loadSmtInspectionStates: vi.fn(() => Promise.resolve(new Map())),
  saveSmtInspection: vi.fn(),
  issueSmtInspection: vi.fn(),
  reopenSmtInspection: vi.fn(),
  addSmtInspectionPhoto: vi.fn(),
  removeSmtInspectionPhoto: vi.fn(),
  getSmtInspectionPhoto: vi.fn(),
  takeSmtInspectionFiles: vi.fn(),
}));
// 선적·입고 「전체」(§22) — 같은 방식. 묶음은 lib/smartsmt-logistics-board.test.ts 가 본다.
vi.mock('../lib/smartsmt-logistics-board', async (original) => ({ ...(await original<typeof SmartsmtLogiBoard>()), loadSmtLogiBoard: vi.fn() }));
// 메뉴 배지(§13.20) — 세는 규칙은 lib/smartsmt-badges.test.ts 가 본다. 여기서는 라우트의 연결만.
vi.mock('../lib/smartsmt-badges', () => ({ loadSmtBadgeCounts: vi.fn() }));

const partsOf = vi.mocked(loadSmtParts);
const partsCaseOf = vi.mocked(loadSmtPartsOfCase);
const settleParts = vi.mocked(settleSmtParts);
const makePart = vi.mocked(createSmtPart);
const keepParts = vi.mocked(keepSmtParts);
const partsHavePo = vi.mocked(smtPartsHavePo);
const discardCases = vi.mocked(discardSmtCases);
const casesStamp = vi.mocked(smtCasesStamp);
const claimFiles = vi.mocked(takeSmtClaimFiles);
const inspectionFiles = vi.mocked(takeSmtInspectionFiles);
const pcbSpecEditsOf = vi.mocked(loadSmtPcbSpecEdits);
const trackPrices = vi.mocked(loadSmtTrackPrices);
const orderTracks = vi.mocked(loadSmtOrderTracks);
const assemblyOf = vi.mocked(loadSmtAssembly);
const moveAssembly = vi.mocked(moveSmtAssembly);
const recordSupplied = vi.mocked(recordSmtSupplied);
const shopOrders = vi.mocked(loadSmtShopOrders);
const shopLink = vi.mocked(smtShopLinkOf);
const releaseCart = vi.mocked(releaseSmtCart);
const changeCart = vi.mocked(changeSmtCart);
const changeReview = vi.mocked(changeSmtReview);
/** 잠근 의뢰의 흉내 — 의뢰 7, 담은 적 없음, 마지막 견적 70. */
const locked = (over: Partial<LockedSmtOrder> = {}): LockedSmtOrder => ({
  id: 7n, orderId: 'O-1', ctId: null, orderedQuoteId: null, latestQuoteId: 70n, state: 'none', bucket: null, ...over,
});
/** 잠그고 바꾸기(docs §29.10)는 lib/smartsmt-shop-order.test.ts 가 본다 — 여기서는 그 의뢰를 잠근 것으로 치고 일만 시킨다. */
const lockAs = (order: LockedSmtOrder | null): void => {
  changeCart.mockImplementation(async (_key, work) => ({ paying: false, value: await work(db as unknown as Prisma.TransactionClient, order) }));
  changeReview.mockImplementation(async (_order, _quote, _log, change) => {
    if (order === null) return { ok: false, error: 'GONE' };
    const value = await change(db as unknown as Prisma.TransactionClient, order);
    return value === null ? { ok: false, error: 'CHANGED' } : { ok: true, value };
  });
};
const paymentItems = vi.mocked(loadSmtPaymentItems);
const queueItems = vi.mocked(loadSmtQueueItems);
const badgeCounts = vi.mocked(loadSmtBadgeCounts);
const poBoard = vi.mocked(loadSmtPoBoard);
const poDetail = vi.mocked(loadSmtPoDetail);
const workOrderOf = vi.mocked(loadSmtWorkOrder);
const recordChecks = vi.mocked(recordSmtWorkChecks);
const setPlan = vi.mocked(setSmtWorkPlan);
const workProgress = vi.mocked(loadSmtWorkProgress);
const inspectionsOf = vi.mocked(loadSmtInspections);
const inspectionStates = vi.mocked(loadSmtInspectionStates);
const saveInspection = vi.mocked(saveSmtInspection);
const issueInspection = vi.mocked(issueSmtInspection);
const reopenInspection = vi.mocked(reopenSmtInspection);
const logiBoard = vi.mocked(loadSmtLogiBoard);
/** 카트 줄의 상태 흉내 — 줄 번호 501. */
const cartLink = (state: SmtShopLink['state']): SmtShopLink => ({
  state,
  ctId: 501,
  ctStatus: state === 'cart' ? '쇼핑' : state === 'ordered' ? '주문' : '취소',
  bucket: '2026120512345678',
  odId: state === 'cart' ? null : '2026120512345678',
});
const pull = vi.mocked(pullSmartsmtQuote);
const fill = vi.mocked(fillSmartsmtPulledQuote);
const bomBuild = vi.mocked(getSmtBomBuild);
const bomBuildStart = vi.mocked(startSmtBomBuild);
const members = vi.mocked(getMembersByIds);
const recipientOf = vi.mocked(readSmtRecipient);
const supplierOf = vi.mocked(readSmtSupplier);
const partsBomOf = vi.mocked(readSmtPartsBom);
const download = vi.mocked(openFromFileServer);
const removeStored = vi.mocked(deleteFromFileServer);
const app = Fastify();
const admin = { mbId: 'admin', mbNick: '관리자', level: 10, isAdmin: true };
const member = { mbId: 'hong123', mbNick: '홍길동', level: 2, isAdmin: false };
const JWT_SECRET = 'admin-smt-unit-test-secret-0123456789abcdef';
const SHARED = 'admin-smt-shared-secret-0123456789abcdefghijklmn';

/** 응답 본문의 느슨한 모양 — 단언에 필요한 칸만. */
interface Body {
  data: Record<string, unknown> & { items: Record<string, unknown>[]; total: number; counts: unknown };
}

const at = (iso: string): Date => new Date(iso);
const quoteRow = (over: Record<string, unknown> = {}) => ({
  id: 70n,
  quoteId: 'Q-1',
  source: 'push',
  madeAt: at('2026-11-13T03:00:00Z'),
  receivedAt: at('2026-11-13T03:00:05Z'),
  currency: 'KRW',
  strategy: 'SAMPLE',
  quoteStatus: 'CALCULATED',
  quantity: 20,
  smtTotal: new Prisma.Decimal(1042826),
  finalTotal: new Prisma.Decimal(1186232),
  smtEstimatedTotal: null,
  finalEstimatedTotal: null,
  blockedBy: [],
  review: null,
  files: null,
  processes: ['pcb', 'parts', 'stencil', 'smt'],
  suppliedPartLines: 0,
  dueOn: null,
  envelopeVersion: '14',
  ...over,
});
const orderRow = (over: Record<string, unknown> = {}) => ({
  id: 7n,
  orderId: 'O-1',
  ownerMbId: 'hong123',
  ownerName: '홍길동',
  title: null,
  latestQuoteId: 70n,
  quoteCount: 2,
  adminMemo: null,
  ctId: null,
  orderedQuoteId: null,
  firstReceivedAt: at('2026-11-12T01:00:00Z'),
  lastReceivedAt: at('2026-11-13T03:00:05Z'),
  createdAt: at('2026-11-12T01:00:00Z'),
  updatedAt: at('2026-11-13T03:00:05Z'),
  ...over,
});

beforeAll(async () => {
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  await app.register(sensible);
  await app.register(auth);
  await app.register(adminSmtRoutes, { prefix: '/api/admin' });
  await app.ready();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('JWT_SECRET', JWT_SECRET);
  vi.stubEnv('SMARTSMT_SHARED_SECRET', SHARED);
  vi.stubEnv('SMARTSMT_BASE_URL', 'http://smartsmt.test:8090/');
  members.mockResolvedValue(new Map());
  recipientOf.mockResolvedValue(null);
  supplierOf.mockResolvedValue(null);
  partsBomOf.mockResolvedValue(null);
  shopOrders.mockResolvedValue(new Map());
  shopLink.mockResolvedValue(null);
  releaseCart.mockResolvedValue(true);
  lockAs(locked());
  casesStamp.mockResolvedValue('v1');
  paymentItems.mockResolvedValue([]);
  queueItems.mockResolvedValue([]);
  partsOf.mockResolvedValue([]);
  partsCaseOf.mockResolvedValue({ selections: [], purchase: null });
  settleParts.mockResolvedValue(undefined);
  assemblyOf.mockResolvedValue(null);
  pcbSpecEditsOf.mockResolvedValue([]);
  trackPrices.mockResolvedValue([]);
  orderTracks.mockResolvedValue(new Map());
  partsHavePo.mockResolvedValue(false);
  discardCases.mockResolvedValue(undefined);
  claimFiles.mockResolvedValue([]);
  inspectionFiles.mockResolvedValue([]);
  db.spSmtPart.count.mockResolvedValue(0);
  db.spSmtPart.findMany.mockResolvedValue([]);
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, options: { identity?: typeof admin | null; body?: unknown } = {}) => {
  const identity = options.identity === undefined ? admin : options.identity;
  return app.inject({
    method,
    url: `/api/admin${url}`,
    headers: identity === null ? {} : { authorization: `Bearer ${app.jwt.sign(identity, { expiresIn: '10m' })}` },
    ...(options.body === undefined ? {} : { payload: options.body as Record<string, unknown> }),
  });
};

describe('SmartSMT 관리자 API — 권한', () => {
  it.each([
    ['GET', '/smt/orders'],
    ['GET', '/smt/quotes/70'],
    ['GET', '/smt/files/5'],
    ['GET', '/smt/receive-logs'],
    ['GET', '/smt/link-status'],
    ['POST', '/smt/pull'],
    ['PUT', '/smt/quotes/70/review'],
    ['DELETE', '/smt/quotes/70/review'],
    ['POST', '/smt/orders/delete'],
    ['GET', '/smt/order-payments'],
    ['GET', '/smt/assembly-queue'],
    ['GET', '/smt/badge-counts'],
    ['POST', '/smt/orders/7/parts'],
    ['GET', '/smt/orders/7/bom-build'],
    ['POST', '/smt/orders/7/bom-build'],
    ['POST', '/smt/orders/7/staff-view'],
  ] as const)('%s %s — 비로그인 401, 일반 회원 403, 아무것도 조회하지 않는다', async (method, url) => {
    // 본문 검증은 권한 검사(preHandler)보다 먼저 돈다 — 올바른 모양을 보내야 401·403 까지 닿는다.
    const body =
      url === '/smt/orders/delete'
        ? { ids: [7] }
        : url === '/smt/orders/7/parts'
          ? { kind: 'pcb' }
          : url === '/smt/orders/7/staff-view'
            ? { view: 'pcb' }
            : method === 'POST'
              ? { orderId: 'O-1' }
              : method === 'PUT'
                ? { lineAmounts: {} }
                : undefined;
    expect((await call(method, url, { identity: null, body })).statusCode).toBe(401);
    expect((await call(method, url, { identity: member, body })).statusCode).toBe(403);
    for (const model of Object.values(db)) {
      if (typeof model === 'function') expect(model).not.toHaveBeenCalled();
      else for (const fn of Object.values(model)) expect(fn).not.toHaveBeenCalled();
    }
    expect(pull).not.toHaveBeenCalled();
    expect(badgeCounts).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(removeStored).not.toHaveBeenCalled();
  });
});

describe('SmartSMT 관리자 API — 견적관리 목록', () => {
  beforeEach(() => {
    db.spSmtOrder.count.mockResolvedValue(0);
    db.spSmtOrder.findMany.mockResolvedValue([]);
  });

  it('주문 한 줄에 마지막 견적을 붙여 준다 — 금액은 숫자, 미정은 null', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([
      { ...orderRow(), latestQuote: quoteRow() },
      { ...orderRow({ id: 8n, orderId: 'O-2', ownerMbId: 'ghost', latestQuoteId: 80n }), latestQuote: quoteRow({ id: 80n, quoteId: 'Q-2', finalTotal: null, blockedBy: ['PCB'], quoteStatus: 'REVIEW_REQUIRED' }) },
      { ...orderRow({ id: 9n, orderId: 'O-3', ownerMbId: null, ownerName: null, latestQuoteId: null }), latestQuote: null },
    ]);
    db.spSmtOrder.count.mockResolvedValueOnce(3).mockResolvedValueOnce(3).mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    members.mockResolvedValue(new Map([['hong123', {} as never]]));

    const res = await call('GET', '/smt/orders');
    expect(res.statusCode).toBe(200);
    const data = res.json<Body>().data;
    expect(data.total).toBe(3);
    // unsent · sent — 지금 견적을 고객에게 보냈는가(docs §13.8).
    expect(data.counts).toEqual({ all: 3, unsent: 2, sent: 1 });
    expect(data.items[0]).toMatchObject({
      id: 7,
      orderId: 'O-1',
      ownerIsMember: true,
      quoteCount: 2,
      latest: { id: 70, quoteId: 'Q-1', smtTotal: 1042826, finalTotal: 1186232, blockedBy: [], madeAt: '2026-11-13T03:00:00.000Z' },
    });
    // 우리 회원이 아닌 아이디는 false, 아이디가 오지 않았으면 null(모름).
    expect(data.items[1]).toMatchObject({ ownerIsMember: false, latest: { finalTotal: null, blockedBy: ['PCB'] } });
    expect(data.items[2]).toMatchObject({ ownerIsMember: null, latest: null, title: 'O-3', dueOn: null, supply: [], tracks: [] });
    expect(members).toHaveBeenCalledWith(['hong123', 'ghost']);
    // 목록은 견적서 본문을 읽지 않는다.
    const args = db.spSmtOrder.findMany.mock.calls[0]?.[0] as { include: { latestQuote: { select: Record<string, unknown> } } };
    expect(args.include.latestQuote.select).not.toHaveProperty('envelope');
  });

  it('확정 금액이 미정인 견적은 추정 금액을 따로 준다 — 확정 자리에 넣지 않는다', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([
      {
        ...orderRow(),
        latestQuote: quoteRow({
          smtTotal: null,
          finalTotal: null,
          smtEstimatedTotal: new Prisma.Decimal(396979),
          finalEstimatedTotal: new Prisma.Decimal(509575),
          blockedBy: ['PARTS', 'SHIPPING', 'DETAIL'],
          quoteStatus: 'REVIEW_REQUIRED',
        }),
      },
    ]);
    const res = await call('GET', '/smt/orders');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.items[0]?.latest).toMatchObject({
      smtTotal: null,
      finalTotal: null,
      smtEstimatedTotal: 396979,
      finalEstimatedTotal: 509575,
    });
  });

  it('의뢰 이름 · 희망 납기 · 조달 방식 · 트랙 진행을 함께 준다(§15)', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([
      { ...orderRow({ title: 'MULTI_MAIN' }), latestQuote: quoteRow({ dueOn: '2026-12-31', processes: ['pcb', 'parts', 'smt'], suppliedPartLines: 3 }) },
      // 의뢰 이름이 오지 않았으면 제조 파일 이름으로 부른다.
      { ...orderRow({ id: 8n, orderId: 'O-2', latestQuoteId: 80n }), latestQuote: quoteRow({ id: 80n, quoteId: 'Q-2', files: [{ part: 'gerber_archive', name: 'board_v2.zip' }] }) },
    ]);
    const tracks: AdminSmtOrderTrackType[] = [{ kind: 'pcb', step: 'confirmed', refId: 21 }, { kind: 'parts', step: 'working', refId: 88 }];
    orderTracks.mockResolvedValue(new Map([[7n, tracks]]));
    const items = (await call('GET', '/smt/orders')).json<Body>().data.items;
    expect(items[0]).toMatchObject({
      title: 'MULTI_MAIN',
      dueOn: '2026-12-31',
      supply: [
        { kind: 'pcb', mode: 'turnkey', customerLines: null },
        { kind: 'parts', mode: 'partial', customerLines: 3 },
        { kind: 'stencil', mode: 'customer', customerLines: null },
      ],
      tracks,
    });
    expect(items[1]).toMatchObject({ title: 'board_v2', dueOn: null, tracks: [] });
    expect(orderTracks).toHaveBeenCalledWith([
      { id: 7n, processes: ['pcb', 'parts', 'smt'], sets: 20 },
      { id: 8n, processes: ['pcb', 'parts', 'stencil', 'smt'], sets: 20 },
    ]);
  });

  it('탭과 검색어가 조건으로 들어간다 — 견적번호는 지난 견적의 것으로도 찾는다(§15)', async () => {
    const notConfirmed = { OR: [{ review: { is: null } }, { review: { is: { status: { not: 'confirmed' } } } }] };
    await call('GET', '/smt/orders?tab=sent');
    expect((db.spSmtOrder.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({
      latestQuote: { is: { review: { is: { status: 'confirmed' } } } },
    });
    await call('GET', '/smt/orders?tab=unsent&search=hong&page=2&pageSize=10');
    const args = db.spSmtOrder.findMany.mock.calls[1]?.[0] as { where: Record<string, unknown>; skip: number; take: number };
    expect(args.where).toEqual({
      latestQuote: { is: notConfirmed },
      OR: [
        { quotes: { some: { quoteId: { contains: 'hong' } } } },
        { title: { contains: 'hong' } },
        { orderId: { contains: 'hong' } },
        { ownerMbId: { contains: 'hong' } },
        { ownerName: { contains: 'hong' } },
      ],
    });
    expect(args).toMatchObject({ skip: 10, take: 10 });
    expect((await call('GET', '/smt/orders?tab=nope')).statusCode).toBe(400);
  });

  it('회원 조회가 실패해도 목록은 뜬다 — 회원 여부는 모름(null)', async () => {
    db.spSmtOrder.findMany.mockResolvedValue([{ ...orderRow(), latestQuote: quoteRow() }]);
    members.mockRejectedValue(new Error('g5 down'));
    const res = await call('GET', '/smt/orders');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.items[0]?.ownerIsMember).toBeNull();
  });

  it('의뢰마다 영카트 주문 상태를 붙인다 — 카트를 읽지 못하면 null 로 두고 목록은 뜬다', async () => {
    const rows = [
      { ...orderRow({ ctId: 501, orderedQuoteId: 70n }), latestQuote: quoteRow() },
      { ...orderRow({ id: 8n, orderId: 'O-2', latestQuoteId: 80n }), latestQuote: quoteRow({ id: 80n, quoteId: 'Q-2' }) },
    ];
    db.spSmtOrder.findMany.mockResolvedValue(rows);
    const ordered: AdminSmtShopOrderType = { state: 'ordered', quoteRowId: 70, ctId: 501, odId: '2026120512345678', odStatus: '주문', isPaid: false, locked: true };
    const none: AdminSmtShopOrderType = { state: 'none', quoteRowId: null, ctId: null, odId: null, odStatus: null, isPaid: false, locked: false };
    shopOrders.mockResolvedValue(new Map([[7n, ordered], [8n, none]]));
    const items = (await call('GET', '/smt/orders')).json<Body>().data.items;
    expect(items.map((item) => item.shopOrder)).toEqual([ordered, none]);
    expect(shopOrders).toHaveBeenCalledWith(rows);
    // 세트 수는 주문되지 않은 의뢰만 견준다(§29) — 담은 표시가 아니라 주문 상태로 가른다.
    const setsAsked = (): unknown[] => (orderTracks.mock.calls.at(-1)?.[0] ?? []).map((row) => row.sets);
    expect(setsAsked()).toEqual([null, quoteRow().quantity]);
    shopOrders.mockResolvedValue(new Map([[7n, { ...ordered, state: 'canceled', locked: false }], [8n, none]]));
    await call('GET', '/smt/orders');
    expect(setsAsked()).toEqual([quoteRow().quantity, quoteRow().quantity]);

    shopOrders.mockRejectedValue(new Error('g5 down'));
    const res = await call('GET', '/smt/orders');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.items.map((item) => item.shopOrder)).toEqual([null, null]);
  });
});

describe('SmartSMT 관리자 API — 이행 파트 (docs §13.6)', () => {
  const part = (over: Record<string, unknown> = {}) => ({
    kind: 'pcb' as const,
    requested: true,
    refId: 21800 as number | null,
    quoteRowId: 70 as number | null,
    creatable: false,
    blockReason: null as string | null,
    summary: '협력사 견적 0건 · 발주 전' as string | null,
    received: false,
    stale: false,
    changedParts: null,
    oldParts: null,
    holdReason: null,
    stamp: null,
    ...over,
  });
  const make = (kind: unknown, id = '7') => call('POST', `/smt/orders/${id}/parts`, { body: { kind } });

  it('만든 파트를 돌려준다 — 의뢰 행 번호 · 종류 · 누가 눌렀는지를 넘긴다', async () => {
    makePart.mockResolvedValue({ ok: true, part: part() });
    const res = await make('pcb');
    expect(res.statusCode).toBe(200);
    expect(res.json<{ data: { part: unknown } }>().data.part).toEqual(part());
    expect(makePart).toHaveBeenCalledWith(7n, 'pcb', 'admin', expect.anything(), { recreate: false, seen: null });
    // 다시 만들기 — 화면에서 본 진행 건과 견적을 넘긴다. 보내지 않은 옛 화면은 null 이라 CHANGED 가 된다(§29.9).
    const seen = { refId: 21800, quoteRowId: 70 };
    await call('POST', '/smt/orders/7/parts', { body: { kind: 'pcb', recreate: true, seen } });
    expect(makePart).toHaveBeenLastCalledWith(7n, 'pcb', 'admin', expect.anything(), { recreate: true, seen });
  });

  it.each([
    ['NOT_PAID', 409, '결제'],
    ['NOT_REQUESTED', 409, '시키지 않은'],
    ['ALREADY_EXISTS', 409, '이미'],
    ['ORDER_CLOSED', 409, '취소'],
    ['NO_GERBER', 409, '제조 파일'],
    ['NO_BOM_QUOTE', 409, 'BOM'],
    ['CHANGED', 409, '그사이'],
    ['IN_CART', 409, '장바구니'],
    ['FILE_COPY_FAILED', 502, '사본'],
  ] as const)('못 만들면 이유를 알린다 — %s → %d', async (error, status, word) => {
    makePart.mockResolvedValue({ ok: false, error });
    const res = await make('parts');
    expect(res.statusCode).toBe(status);
    expect(res.json()).toMatchObject({ error });
    expect(res.json<{ message: string }>().message).toContain(word);
  });

  it('없는 의뢰는 404, 모르는 종류 · 숫자가 아닌 번호는 400 — 만들지 않는다', async () => {
    makePart.mockResolvedValue({ ok: false, error: 'NOT_FOUND' });
    expect((await make('pcb', '999')).statusCode).toBe(404);
    makePart.mockClear();
    expect((await make('smt')).statusCode).toBe(400);
    expect((await make('pcb', 'abc')).statusCode).toBe(400);
    expect(makePart).not.toHaveBeenCalled();
  });

  it('[지금 부품 유지] — 본 진행 건 · 견적과 누가 눌렀는지를 넘기고 파트를 돌려준다. 못 하면 이유를 알린다(§34)', async () => {
    const seen = { refId: 1800, quoteRowId: 71, stamp: '["reviewing"]' };
    const keep = (body: unknown = { seen }) => call('POST', '/smt/orders/7/parts/keep', { body });
    const picked = { mpn: 'TLV75718PDBVR', manufacturer: 'TI', supplier: 'mouser', supplierSku: 'M-1' };
    const kept = part({ kind: 'parts', refId: 1800, changedParts: [{ refs: ['U15'], mine: picked, quoted: { ...picked, manufacturer: 'VCC' } }] });
    keepParts.mockResolvedValue({ ok: true, part: kept });
    const res = await keep();
    expect([res.statusCode, res.json<{ data: { part: unknown } }>().data.part]).toEqual([200, kept]);
    expect(keepParts).toHaveBeenCalledExactlyOnceWith(7n, seen, 'admin', expect.anything());
    for (const [error, word] of [['CHANGED', '그사이'], ['LINES_CHANGED', '다시 만들기']] as const) {
      keepParts.mockResolvedValue({ ok: false, error });
      const refused = await keep();
      expect([refused.statusCode, refused.json<{ error: string }>().error]).toEqual([409, error]);
      expect(refused.json<{ message: string }>().message).toContain(word);
    }
    keepParts.mockResolvedValue({ ok: false, error: 'NOT_FOUND' });
    expect((await keep()).statusCode).toBe(404);
    // 무엇을 보고 눌렀는지 모르면 하지 않는다.
    keepParts.mockClear();
    expect((await keep({ seen: { refId: 1800, quoteRowId: 71 } })).statusCode).toBe(400);
    expect((await keep({})).statusCode).toBe(400);
    expect(keepParts).not.toHaveBeenCalled();
  });

  it('견적 상세가 파트 목록을 함께 준다 — 읽지 못하면 빈 목록으로 화면은 뜬다', async () => {
    const detailRow = { ...quoteRow(), orderRefId: 7n, orderId: 'O-1', envelopeVersion: '14', lang: 'ko', finalSupplyPrice: null, finalVat: null, files: null, envelope: '{}', order: orderRow() };
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow);
    db.spSmtQuote.findMany.mockResolvedValue([]);
    db.spFile.findMany.mockResolvedValue([]);
    const parts = [part(), part({ kind: 'stencil', requested: false, refId: null, blockReason: 'NOT_REQUESTED', summary: null }), part({ kind: 'parts', refId: null, creatable: true, summary: null })];
    partsOf.mockResolvedValue(parts);
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.parts).toEqual(parts);
    expect(partsOf).toHaveBeenCalledWith(7n);

    partsOf.mockRejectedValue(new Error('g5 down'));
    const res = await call('GET', '/smt/quotes/70');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.parts).toEqual([]);
  });
});

describe('SmartSMT 관리자 API — 생산 · 납품 목록 (docs §13.9 · §23)', () => {
  const row = (orderRowId: number, bucket: SmtQueueBucket): AdminSmtQueueItemType => ({
    orderRowId,
    orderId: `O-${String(orderRowId)}`,
    title: `의뢰 ${String(orderRowId)}`,
    quoteRowId: 70,
    odId: '2026120512345678',
    odStatus: bucket === 'shipping' ? '배송' : bucket === 'closed' ? '완료' : '입금',
    orderedAt: '2026-12-05 10:00:00',
    mbId: 'hong123',
    customerName: '홍길동',
    dueOn: null,
    quantity: 20,
    stage: bucket === 'materials' || bucket === 'check' ? 'none' : bucket === 'kitting' || bucket === 'assembling' || bucket === 'inspecting' ? bucket : 'done',
    stageAt: null,
    stageBy: null,
    assembled: true,
    materialsReady: bucket !== 'materials',
    arrived: bucket === 'materials' ? 2 : 3,
    materialTotal: 3,
    waiting: bucket === 'materials' ? ['pcb'] : [],
    waitingSupplied: [],
    openEqs: 0,
    workCheck: null,
    inspections: null,
    waitingMates: [],
    delivery: null,
    bucket,
  });

  it('칸으로 거르고 칸마다 수를 준다 — 거르기 전 전체에서 센다', async () => {
    workProgress.mockResolvedValue(new Map());
    queueItems.mockResolvedValue([row(1, 'materials'), row(2, 'check'), row(3, 'check'), row(4, 'shipping'), row(5, 'to_ship'), row(6, 'kitting')]);
    const all = await call('GET', '/smt/assembly-queue');
    expect(all.statusCode).toBe(200);
    expect(all.json<Body>().data).toMatchObject({ total: 6, counts: { check: 2, kitting: 1, assembling: 0, inspecting: 0, delivery: 2, toShip: 1, all: 6 } });
    const check = await call('GET', '/smt/assembly-queue?tab=check&pageSize=1&page=2');
    expect(check.json<Body>().data).toMatchObject({ total: 2, page: 2, counts: { check: 2, all: 6 } });
    expect(check.json<Body>().data.items).toEqual([expect.objectContaining({ orderRowId: 3, bucket: 'check' })]);
    // 배송 탭에는 보낼 것과 보낸 것이 함께 있다 — 보낼 것이 앞이다.
    const delivery = await call('GET', '/smt/assembly-queue?tab=delivery');
    expect(delivery.json<Body>().data.items).toEqual([expect.objectContaining({ orderRowId: 5 }), expect.objectContaining({ orderRowId: 4 })]);
    // 자재가 덜 들어온 의뢰는 「전체」에만 있다 — 「선적·입고」의 일이라 탭이 없다(§23).
    expect((await call('GET', '/smt/assembly-queue?tab=materials')).statusCode).toBe(400);
    // 건수는 검색어를 건 뒤에 센다.
    expect((await call('GET', `/smt/assembly-queue?q=${encodeURIComponent('의뢰 4')}`)).json<Body>().data).toMatchObject({ total: 1, counts: { check: 0, delivery: 1, toShip: 0, all: 1 } });
  });

  it('보낼 수 있는, 조립을 시킨 줄에만 검사성적서 상태를 붙인다 — 적은 것이 없으면 둘 다 작성 전 (§26)', async () => {
    workProgress.mockResolvedValue(new Map());
    const held = { pcba: 'issued' as const, bom: 'draft' as const, pcbaDecision: 'pass' as const, bomDecision: 'hold' as const, bomApplicable: true };
    inspectionStates.mockResolvedValue(new Map([[2n, held]]));
    queueItems.mockResolvedValue([row(1, 'check'), row(2, 'to_ship'), row(3, 'to_ship'), { ...row(4, 'to_ship'), assembled: false }, row(5, 'mates')]);
    const res = await call('GET', '/smt/assembly-queue?tab=all');
    expect(inspectionStates).toHaveBeenLastCalledWith([2n, 3n]);
    expect(res.json<Body>().data.items.map((item) => item.inspections)).toEqual([null, held, { pcba: 'none', bom: 'none', pcbaDecision: null, bomDecision: null, bomApplicable: true }, null, null]);
    inspectionStates.mockRejectedValue(new Error('db down'));
    expect((await call('GET', '/smt/assembly-queue?tab=delivery')).statusCode).toBe(200);
    inspectionStates.mockResolvedValue(new Map());
  });

  it('자재 검수 칸의 보이는 줄에만 작업지시서 확인을 붙인다 — 읽지 못해도 목록은 뜬다 (§23.6)', async () => {
    const progress = { done: 3, total: 47, unordered: 2, short: 1, noted: 0 };
    workProgress.mockResolvedValue(new Map([[2n, progress]]));
    queueItems.mockResolvedValue([row(1, 'materials'), row(2, 'check'), row(3, 'kitting'), row(4, 'check')]);
    const first = await call('GET', '/smt/assembly-queue?pageSize=3');
    expect(workProgress).toHaveBeenLastCalledWith([2n]);
    expect(first.json<Body>().data.items).toEqual([
      expect.objectContaining({ orderRowId: 1, workCheck: null }),
      expect.objectContaining({ orderRowId: 2, workCheck: progress }),
      expect.objectContaining({ orderRowId: 3, workCheck: null }),
    ]);
    workProgress.mockRejectedValue(new Error('db down'));
    const broken = await call('GET', '/smt/assembly-queue?tab=check');
    expect(broken.statusCode).toBe(200);
    expect(broken.json<Body>().data).toMatchObject({ total: 2, items: [{ workCheck: null }, { workCheck: null }] });
  });
});

describe('SmartSMT 관리자 API — 발주·EQ 「전체」 (docs §20)', () => {
  const item = (orderRowId: number, bucket: AdminSmtPoBoardItemType['bucket'], customerName = '홍길동'): AdminSmtPoBoardItemType => ({
    orderRowId,
    orderId: `o${String(orderRowId)}`,
    title: `의뢰 ${String(orderRowId)}`,
    quoteRowId: 70,
    odId: '2026120512345678',
    odStatus: '입금',
    orderedAt: '2026-12-05 10:00:00',
    mbId: 'hong123',
    customerName,
    dueOn: null,
    bucket,
    rows: [],
  });

  it('처음은 할 일 — 칸으로 거르고 쪽을 나누며, 건수는 검색어를 건 뒤에 센다', async () => {
    poBoard.mockResolvedValue([item(1, 'todo'), item(2, 'todo', '김고객'), item(3, 'doing'), item(4, 'closed')]);
    const first = await call('GET', '/smt/po-board');
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json<Body>().data).toMatchObject({ total: 2, page: 1, pageSize: 10, counts: { todo: 2, doing: 1, ordered: 0, all: 4 } });
    const second = await call('GET', '/smt/po-board?tab=all&pageSize=3&page=2');
    expect(second.json<Body>().data.items).toEqual([expect.objectContaining({ orderRowId: 4 })]);
    const found = await call('GET', `/smt/po-board?q=${encodeURIComponent('김고객')}`);
    expect(found.json<Body>().data).toMatchObject({ total: 1, counts: { todo: 1, doing: 0, ordered: 0, all: 1 } });
    expect((await call('GET', '/smt/po-board?tab=nope')).statusCode).toBe(400);
  });

  it('의뢰 하나의 발주 상세(§21) — 결제된 의뢰가 아니면 404', async () => {
    poDetail.mockResolvedValue({ item: item(7, 'todo'), orders: [], eqs: [] });
    const res = await call('GET', '/smt/orders/7/po-detail');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json<Body>().data).toMatchObject({ item: { orderRowId: 7 }, orders: [], eqs: [] });
    expect(poDetail).toHaveBeenCalledWith(7);
    poDetail.mockResolvedValue(null);
    expect((await call('GET', '/smt/orders/7/po-detail')).statusCode).toBe(404);
  });
});

describe('SmartSMT 관리자 API — 선적·입고 「전체」 (docs §22)', () => {
  const item = (orderRowId: number, bucket: AdminSmtLogiItemType['bucket']): AdminSmtLogiItemType => ({
    orderRowId,
    orderId: `o${String(orderRowId)}`,
    title: `의뢰 ${String(orderRowId)}`,
    quoteRowId: 70,
    odId: '2026120512345678',
    odStatus: '입금',
    orderedAt: '2026-12-05 10:00:00',
    mbId: 'hong123',
    customerName: '홍길동',
    dueOn: null,
    bucket,
    rows: [],
  });

  it('처음은 할 일 — 아직 발주하지 않은 의뢰는 전체에만 있다', async () => {
    logiBoard.mockResolvedValue([item(1, 'todo'), item(2, 'doing'), item(3, 'before'), item(4, 'arrived')]);
    const first = await call('GET', '/smt/logistics-board');
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json<Body>().data).toMatchObject({ total: 1, page: 1, pageSize: 10, counts: { todo: 1, doing: 1, arrived: 1, all: 4 } });
    const second = await call('GET', '/smt/logistics-board?tab=all&pageSize=3&page=2');
    expect(second.json<Body>().data.items).toEqual([expect.objectContaining({ orderRowId: 4 })]);
    expect((await call('GET', '/smt/logistics-board?tab=nope')).statusCode).toBe(400);
  });

  it('의뢰 하나 — 결제된 의뢰가 아니면 404', async () => {
    logiBoard.mockResolvedValue([item(7, 'todo')]);
    const res = await call('GET', '/smt/orders/7/logistics');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({ orderRowId: 7, bucket: 'todo' });
    expect(logiBoard).toHaveBeenCalledWith({ orderRowId: 7 });
    logiBoard.mockResolvedValue([]);
    expect((await call('GET', '/smt/orders/7/logistics')).statusCode).toBe(404);
  });
});

describe('SmartSMT 관리자 API — 작업지시서 (docs §23.6)', () => {
  const sheet = (over: Partial<AdminSmtWorkOrderType> = {}): AdminSmtWorkOrderType => ({
    orderRowId: 7,
    orderId: 'O-1',
    heading: '샘플보드제작(MAIN) 6pcs',
    madeOn: '2026-12-01',
    customerName: '홍길동',
    paidOn: '2026-12-05',
    plannedOn: null,
    sets: 6,
    sides: 'SINGLE',
    partsAmount: 1000,
    partsSupplied: false,
    smtKinds: 1,
    points: 2,
    thtKinds: 0,
    pins: 0,
    lines: [],
    ncLines: [],
    progress: { done: 0, total: 3, unordered: 0, short: 0, noted: 0 },
    editable: true,
    ...over,
  });
  const check = (body: unknown, id = '7') => call('POST', `/smt/orders/${id}/work-order/checks`, { body });
  const plan = (body: unknown, id = '7') => call('PUT', `/smt/orders/${id}/work-order/plan`, { body });

  it('작업지시서를 준다 — 없는 의뢰면 404', async () => {
    workOrderOf.mockResolvedValue(sheet());
    const res = await call('GET', '/smt/orders/7/work-order');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json<Body>().data).toEqual(sheet());
    expect(workOrderOf).toHaveBeenCalledWith(7n);
    workOrderOf.mockResolvedValue(null);
    expect((await call('GET', '/smt/orders/7/work-order')).statusCode).toBe(404);
  });

  it('확인을 적고 새 작업지시서를 돌려준다 — 받을 수 없는 이유는 409, 없는 의뢰는 404', async () => {
    recordChecks.mockResolvedValue({ ok: true, workOrder: sheet({ progress: { done: 1, total: 3, unordered: 0, short: 0, noted: 0 } }) });
    const res = await check({ lines: [{ key: 'l0', basis: 'R1|6' }], checked: true, note: ' 보유 재고 ' });
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({ progress: { done: 1 } });
    expect(recordChecks).toHaveBeenCalledWith(7n, { lines: [{ key: 'l0', basis: 'R1|6' }], checked: true, note: '보유 재고' }, 'admin', expect.anything());
    for (const error of ['NOT_PAID', 'NOT_ASSEMBLED', 'ORDER_SHIPPED', 'LINE_CHANGED', 'NOTE_REQUIRED'] as const) {
      recordChecks.mockResolvedValue({ ok: false, error });
      const refused = await check({ lines: [{ key: 'l0', basis: 'R1|6' }], checked: true });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ error });
    }
    recordChecks.mockResolvedValue({ ok: false, error: 'NOT_FOUND' });
    expect((await check({ lines: [{ key: 'l0', basis: 'R1|6' }], checked: true })).statusCode).toBe(404);
    recordChecks.mockClear();
    expect((await check({ lines: [], checked: true })).statusCode).toBe(400);
    expect(recordChecks).not.toHaveBeenCalled();
  });

  it('작업예정일 — 날짜이거나 비운다', async () => {
    setPlan.mockResolvedValue({ ok: true, workOrder: sheet({ plannedOn: '2026-12-21' }) });
    expect((await plan({ plannedOn: '2026-12-21' })).json<Body>().data).toMatchObject({ plannedOn: '2026-12-21' });
    expect(setPlan).toHaveBeenCalledWith(7n, '2026-12-21', 'admin', expect.anything());
    expect((await plan({ plannedOn: null })).statusCode).toBe(200);
    for (const plannedOn of ['2026-02-30', '12/21', '']) expect((await plan({ plannedOn })).statusCode).toBe(400);
    setPlan.mockResolvedValue({ ok: false, error: 'ORDER_SHIPPED' });
    expect((await plan({ plannedOn: '2026-12-21' })).statusCode).toBe(409);
  });
});

describe('SmartSMT 관리자 API — 검사성적서 (docs §26)', () => {
  const meta = { status: 'none' as const, docNo: null, revision: 0, issuedAt: null, issuedBy: null, savedAt: null, savedBy: null, writable: true, blockedText: null, applicable: true };
  const results = [null, null, null, null, null];
  const pcbaSheet = { inspectedOn: '2026-12-14', customer: '샘플전자', orderNo: 'OD-1', product: 'MAIN', revLot: '', shipQty: 5, inspectQty: null, side: 'both' as const, pcbReport: null, pcbLot: '', results, notes: '', decision: null, inspector: '', approver: '', photos: [] };
  const bomSheet = { inspectedOn: '', customer: '샘플전자', orderNo: 'OD-1', product: 'MAIN', bomRev: '', sets: 5, arrivedOn: '', rows: [], results, coc: { requested: false, total: 0, done: 0 }, notes: '', decision: null, inspector: '', approver: '', photos: [] };
  const inspections = {
    orderRowId: 7,
    orderId: 'O-1',
    pcba: { meta, sheet: pcbaSheet, auto: { inspectedOn: '2026-12-14', customer: '샘플전자', orderNo: 'OD-1', product: 'MAIN', shipQty: 5, side: 'both' as const, pcbReport: null } },
    bom: { meta, sheet: bomSheet, auto: { inspectedOn: '', customer: '샘플전자', orderNo: 'OD-1', product: 'MAIN', arrivedOn: '', notes: '' } },
  };

  const pcbaBody = { ...pcbaSheet, photos: [{ fileId: 9, caption: ' 상면 ' }] };

  it('두 장을 준다 — 없는 의뢰면 404', async () => {
    inspectionsOf.mockResolvedValue(inspections);
    const res = await call('GET', '/smt/orders/7/inspections');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json<Body>().data).toEqual(inspections);
    expect(inspectionsOf).toHaveBeenCalledWith(7n, expect.anything());
    inspectionsOf.mockResolvedValue(null);
    expect((await call('GET', '/smt/orders/7/inspections')).statusCode).toBe(404);
  });

  it('임시 저장 · 발급 — 종류마다 주소가 따로다. 거절은 409, 발급 점검에 걸리면 까닭을 그대로 준다', async () => {
    saveInspection.mockResolvedValue({ ok: true, inspections });
    const saved = await call('PUT', '/smt/orders/7/inspections/pcba', { body: pcbaBody });
    expect(saved.statusCode).toBe(200);
    expect(saveInspection).toHaveBeenCalledWith(7n, { kind: 'pcba', body: { ...pcbaBody, photos: [{ fileId: 9, caption: '상면' }] } }, 'admin', expect.anything());
    // 날짜 모양이 아니거나 판정 칸 수가 다르면 받지 않는다.
    saveInspection.mockClear();
    expect((await call('PUT', '/smt/orders/7/inspections/pcba', { body: { ...pcbaBody, inspectedOn: '12/14' } })).statusCode).toBe(400);
    expect((await call('PUT', '/smt/orders/7/inspections/pcba', { body: { ...pcbaBody, results: [null] } })).statusCode).toBe(400);
    expect((await call('PUT', '/smt/orders/7/inspections/bom', { body: pcbaBody })).statusCode).toBe(400);
    expect(saveInspection).not.toHaveBeenCalled();

    issueInspection.mockResolvedValue({ ok: false, error: 'INVALID', message: '비어 있는 칸: Rev. / LOT\n검사 수량이 출고 수량보다 많습니다' });
    const refused = await call('POST', '/smt/orders/7/inspections/pcba/issue', { body: pcbaBody });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'INVALID', message: '비어 있는 칸: Rev. / LOT\n검사 수량이 출고 수량보다 많습니다' });
    issueInspection.mockResolvedValue({ ok: false, error: 'ISSUED' });
    expect((await call('POST', '/smt/orders/7/inspections/pcba/issue', { body: pcbaBody })).json<{ message: string }>().message).toContain('[수정]');
  });

  it('다시 열기 — 없는 의뢰는 404, 모르는 종류는 400', async () => {
    reopenInspection.mockResolvedValue({ ok: true, inspections });
    expect((await call('POST', '/smt/orders/7/inspections/bom/reopen')).statusCode).toBe(200);
    expect(reopenInspection).toHaveBeenCalledWith(7n, 'bom', 'admin', expect.anything());
    reopenInspection.mockResolvedValue({ ok: false, error: 'NOT_FOUND' });
    expect((await call('POST', '/smt/orders/7/inspections/bom/reopen')).statusCode).toBe(404);
    reopenInspection.mockResolvedValue({ ok: false, error: 'NOT_ISSUED' });
    expect((await call('POST', '/smt/orders/7/inspections/bom/reopen')).statusCode).toBe(409);
    expect((await call('POST', '/smt/orders/7/inspections/nope/reopen')).statusCode).toBe(400);
  });
});

describe('SmartSMT 관리자 API — 메뉴 배지 (docs §13.20)', () => {
  it('세어 둔 수를 그대로 준다 — 저장하지 않는다(no-store)', async () => {
    const counts = {
      quotes: 3,
      pos: { all: 2, pcb: 2, stencil: 1, parts: 1, smt: 0 },
      logistics: { all: 1, pcb: 0, stencil: 0, parts: 1 },
      orders: 1,
      assembly: 2,
      claims: 0,
      mask: { rfqs: 1, pos: 1, remittances: 0, shipments: 0 },
    };
    badgeCounts.mockResolvedValue(counts);
    const res = await call('GET', '/smt/badge-counts');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json<{ data: unknown }>().data).toEqual(counts);
    expect(badgeCounts).toHaveBeenCalledTimes(1);
  });
});

describe('SmartSMT 관리자 API — SMT 조립 (docs §13.7)', () => {
  const assembly = (over: Partial<AdminSmtAssemblyType> = {}): AdminSmtAssemblyType => ({
    stage: 'none',
    assembled: true,
    arrived: 0,
    materialTotal: 0,
    materialsReady: true,
    waiting: [],
    supplied: [],
    waitingSupplied: [],
    openEqs: 0,
    workCheck: null,
    waitingMates: [],
    delivery: null,
    next: 'kitting',
    prev: null,
    blockReason: null,
    odId: '2026120512345678',
    odStatus: '입금',
    canShip: false,
    inspectionHolds: [],
    canComplete: false,
    history: [],
    ...over,
  });
  const move = (body: unknown, id = '7') => call('POST', `/smt/orders/${id}/assembly`, { body });
  const supply = (body: unknown, id = '7') => call('POST', `/smt/orders/${id}/supplied`, { body });

  it('사급 자재 입고를 적고 새 조립 카드를 돌려준다 (§13.13)', async () => {
    const next = assembly({
      supplied: [{ kind: 'pcb', reason: 'not_ordered', lines: null, status: 'received', at: '2026-12-05T01:00:00.000Z', by: 'admin', note: '22장', tracked: false, waivable: false }],
    });
    recordSupplied.mockResolvedValue({ ok: true, assembly: next });
    const res = await supply({ kind: 'pcb', action: 'received', note: ' 22장 ' });
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.assembly).toMatchObject({ supplied: [{ kind: 'pcb', status: 'received', note: '22장' }] });
    expect(recordSupplied).toHaveBeenCalledWith(7n, { kind: 'pcb', action: 'received', note: '22장' }, 'admin', expect.anything());
  });

  it('사급 자재 — 없는 의뢰는 404, 적을 수 없는 이유는 409, 모르는 종류 · 일은 400', async () => {
    recordSupplied.mockResolvedValue({ ok: false, error: 'NOT_FOUND' });
    expect((await supply({ kind: 'pcb', action: 'received' })).statusCode).toBe(404);
    for (const error of ['NOT_ORDERED', 'ORDER_CLOSED', 'ORDER_SHIPPED', 'NOT_EXPECTED', 'INVALID_TRANSITION', 'NOTE_REQUIRED'] as const) {
      recordSupplied.mockResolvedValue({ ok: false, error });
      const res = await supply({ kind: 'parts', action: 'waived' });
      expect(res.statusCode).toBe(409);
      expect(res.json<{ error: string; message: string }>()).toMatchObject({ error });
    }
    recordSupplied.mockClear();
    expect((await supply({ kind: 'smt', action: 'received' })).statusCode).toBe(400);
    expect((await supply({ kind: 'pcb', action: 'lost' })).statusCode).toBe(400);
    expect(recordSupplied).not.toHaveBeenCalled();
  });

  it('단계를 바꾸고 새 조립 카드를 돌려준다 — 의뢰 행 번호 · 요청 · 누가 눌렀는지를 넘긴다', async () => {
    const next = assembly({ stage: 'assembling', next: 'inspecting', prev: 'none' });
    moveAssembly.mockResolvedValue({ ok: true, assembly: next });
    const res = await move({ to: 'assembling' });
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.assembly).toEqual(next);
    expect(moveAssembly).toHaveBeenCalledWith(7n, { to: 'assembling' }, 'admin', expect.anything());
  });

  it('강제 시작은 사유와 함께 넘긴다', async () => {
    moveAssembly.mockResolvedValue({ ok: true, assembly: assembly({ stage: 'assembling' }) });
    await move({ to: 'assembling', force: true, note: ' 사급 자재 도착 ' });
    expect(moveAssembly.mock.calls[0]?.[1]).toEqual({ to: 'assembling', force: true, note: '사급 자재 도착' });
  });

  it.each([
    ['NOT_PAID', 409],
    ['ORDER_CLOSED', 409],
    ['ORDER_SHIPPED', 409],
    ['INVALID_TRANSITION', 409],
    ['MATERIALS_NOT_READY', 409],
    ['NOTE_REQUIRED', 409],
    ['NOT_FOUND', 404],
  ] as const)('바꿀 수 없으면 이유를 알린다 — %s → %i', async (error, status) => {
    moveAssembly.mockResolvedValue({ ok: false, error });
    const res = await move({ to: 'assembling' });
    expect(res.statusCode).toBe(status);
    if (status === 409) expect(res.json<{ error: string; message: string }>()).toMatchObject({ error });
    expect(res.json<{ message: string }>().message).not.toBe('');
  });

  it('모르는 단계 · 긴 사유는 400 — 관리자만 부른다', async () => {
    expect((await move({ to: 'shipping' })).statusCode).toBe(400);
    expect((await move({ to: 'assembling', note: 'x'.repeat(501) })).statusCode).toBe(400);
    expect(moveAssembly).not.toHaveBeenCalled();
    expect((await call('POST', '/smt/orders/7/assembly', { identity: null, body: { to: 'assembling' } })).statusCode).toBe(401);
  });

  it('견적 상세가 조립 카드를 함께 준다 — 주문되지 않았거나 읽지 못하면 null', async () => {
    const detailRow = { ...quoteRow(), orderRefId: 7n, orderId: 'O-1', envelopeVersion: '14', lang: 'ko', finalSupplyPrice: null, finalVat: null, files: null, envelope: '{}', order: orderRow() };
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow);
    db.spSmtQuote.findMany.mockResolvedValue([]);
    db.spFile.findMany.mockResolvedValue([]);
    partsOf.mockResolvedValue([]);
    const card = assembly({ stage: 'done', next: null, prev: 'inspecting', canShip: true });
    assemblyOf.mockResolvedValue(card);
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.assembly).toEqual(card);
    expect(assemblyOf).toHaveBeenCalledWith(7n);

    assemblyOf.mockResolvedValue(null);
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.assembly).toBeNull();
    assemblyOf.mockRejectedValue(new Error('g5 down'));
    const res = await call('GET', '/smt/quotes/70');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.assembly).toBeNull();
  });
});

describe('SmartSMT 관리자 API — 주문 · 결제 큐', () => {
  const line = (over: Record<string, unknown> = {}) => ({
    orderRowId: 7,
    orderId: 'O-1',
    title: '의뢰 1',
    quoteRowId: 70,
    ctId: 501,
    ctStatus: '주문',
    isCurrentAttempt: true,
    isCanceled: false,
    progress: null as string | null,
    ...over,
  });
  const item = (odId: string, odStatus: string, lines: ReturnType<typeof line>[], over: Record<string, unknown> = {}) => ({
    odId,
    orderedAt: '2026-12-05 10:00:00',
    mbId: 'hong123',
    customerName: '홍길동',
    odStatus,
    isPaid: lines.some((entry) => entry.ctStatus !== '주문' && !entry.isCanceled),
    settleCase: '무통장',
    orderPrice: 314116,
    receiptPrice: 0,
    misu: 314116,
    lines,
    ...over,
  });
  // 입금 대기 1 · 결제 완료 2(그중 하나는 완료) · 전부 취소된 주문 1.
  const all = () => [
    item('A', '주문', [line()]),
    item('B', '입금', [line({ ctId: 502, ctStatus: '입금' })]),
    item('C', '완료', [line({ ctId: 503, ctStatus: '완료' })]),
    item('D', '취소', [line({ ctId: 504, ctStatus: '취소', isCanceled: true })]),
  ];

  it('영카트 주문 한 건이 한 줄 — 탭 수는 전체에서 센다', async () => {
    paymentItems.mockResolvedValue(all());
    const res = await call('GET', '/smt/order-payments');
    expect(res.statusCode).toBe(200);
    const data = res.json<Body>().data;
    expect(data.items.map((entry) => entry.odId)).toEqual(['A', 'B', 'C', 'D']);
    expect(data.counts).toEqual({ all: 4, awaitingPayment: 1, paid: 2, completed: 1 });
    expect(data.total).toBe(4);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it.each([
    ['awaiting_payment', ['A']],
    ['paid', ['B', 'C']],
    ['completed', ['C']],
  ])('탭 %s — 그 상태의 주문만, 수는 그대로', async (tab, expected) => {
    paymentItems.mockResolvedValue(all());
    const data = (await call('GET', `/smt/order-payments?tab=${tab}`)).json<Body>().data;
    expect(data.items.map((entry) => entry.odId)).toEqual(expected);
    expect(data.total).toBe(expected.length);
    expect(data.counts).toEqual({ all: 4, awaitingPayment: 1, paid: 2, completed: 1 });
  });

  it('지난 주문 시도(취소 뒤 다시 주문한 옛 줄)는 지금 상태로 세지 않는다', async () => {
    // 같은 주문에 옛 줄(지금 가리키는 줄이 아님)만 입금 상태 — 결제 완료로 세지 않는다.
    paymentItems.mockResolvedValue([item('E', '입금', [line({ ctStatus: '입금', isCurrentAttempt: false })])] as never);
    const data = (await call('GET', '/smt/order-payments')).json<Body>().data;
    expect(data.counts).toEqual({ all: 1, awaitingPayment: 0, paid: 0, completed: 0 });
  });

  it('쪽을 나눈다 — 틀린 탭은 400', async () => {
    paymentItems.mockResolvedValue(all());
    const data = (await call('GET', '/smt/order-payments?page=2&pageSize=3')).json<Body>().data;
    expect(data.items.map((entry) => entry.odId)).toEqual(['D']);
    expect(data).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect((await call('GET', '/smt/order-payments?tab=nope')).statusCode).toBe(400);
  });
});

describe('SmartSMT 관리자 API — 견적 상세', () => {
  const envelope = { kind: 'smartsmt.quote', header: { quote_id: 'Q-1', labor_charge: { placement: { seconds: 3, krw: 5 } } }, quote: {} };
  const detailRow = (over: Record<string, unknown> = {}) => ({
    ...quoteRow(),
    orderRefId: 7n,
    orderId: 'O-1',
    envelopeVersion: '3',
    lang: 'ko',
    finalSupplyPrice: new Prisma.Decimal(1078393),
    finalVat: new Prisma.Decimal(107839),
    files: [
      { part: 'gerber_archive', name: 'board.zip', bytes: 24, sha256: 'a'.repeat(64), check: 'match' },
      { part: 'bom', name: 'bom.csv', bytes: 33, sha256: 'b'.repeat(64), check: 'missing' },
    ],
    envelope: JSON.stringify(envelope),
    order: orderRow(),
    ...over,
  });

  it('견적서 전체 · 파일 · 이력을 준다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow());
    db.spSmtQuote.findMany.mockResolvedValue([quoteRow({ envelopeVersion: '3' }), quoteRow({ id: 60n, quoteId: 'Q-0', envelopeVersion: '2' })]);
    db.spFile.findMany.mockResolvedValue([{ id: 5n, slot: 'gerber_archive' }]);
    members.mockResolvedValue(new Map([['hong123', {} as never]]));
    const recipient = { source: 'applicant' as const, mbId: 'hong123', companyName: '홍 상사', name: '홍길동', email: 'hong@example.com', phone: '010-0000-0000' };
    const supplier = { name: '샘플', owner: '대표', tel: '02', zip: '12345', addr: '주소', managerName: '담당', managerEmail: 'm@example.com', bankAccount: '은행 1' };
    recipientOf.mockResolvedValue(recipient);
    supplierOf.mockResolvedValue(supplier);
    const partsBom = { quoteRef: '1740', state: 'not_found' as const, bom: null, rows: [] };
    partsBomOf.mockResolvedValue(partsBom);

    const res = await call('GET', '/smt/quotes/70');
    expect(res.statusCode).toBe(200);
    const data = res.json<Body>().data;
    expect(data.order).toMatchObject({ orderId: 'O-1', ownerIsMember: true });
    expect(data.quote).toMatchObject({ id: 70, envelopeVersion: '3', finalSupplyPrice: 1078393, finalVat: 107839, isLatest: true });
    expect(data.envelope).toEqual(envelope);
    // 저장된 파일만 내려받을 수 있다(fileId). 경로 토큰은 어디에도 없다.
    expect(data.files).toEqual([
      { part: 'gerber_archive', name: 'board.zip', bytes: 24, sha256: 'a'.repeat(64), check: 'match', fileId: 5 },
      { part: 'bom', name: 'bom.csv', bytes: 33, sha256: 'b'.repeat(64), check: 'missing', fileId: null },
    ]);
    expect(res.body).not.toContain('pathToken');
    expect(data.history).toMatchObject([
      { id: 70, isLatest: true, envelopeVersion: '3' },
      { id: 60, quoteId: 'Q-0', isLatest: false, envelopeVersion: '2' },
    ]);
    expect(db.spFile.findMany).toHaveBeenCalledWith({ where: { refType: 'sp_smt_quote', refId: 70n }, select: { id: true, slot: true } });
    // 통합 견적서의 수신(견적서 주인의 회원 정보) · 공급자(쇼핑몰 기본환경설정) — 견적서에 없는 칸.
    expect(data.recipient).toEqual(recipient);
    expect(data.supplier).toEqual(supplier);
    expect(recipientOf).toHaveBeenCalledWith('hong123', expect.anything());
    // 부품 블록이 가리키는 BOM 견적 — 저장된 견적서로 찾는다(§12.17).
    expect(data.partsBom).toEqual(partsBom);
    expect(partsBomOf).toHaveBeenCalledWith(envelope, expect.anything());
  });

  it('담당자가 고친 PCB 사양을 함께 준다 — 읽지 못하면 빈 목록, 지난 견적에는 끼우지 않는다(§27.3)', async () => {
    const edits = [{ key: 'surfaceFinish', value: 'ENIG', received: 'HASL(lead)' }];
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow());
    pcbSpecEditsOf.mockResolvedValue(edits);
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.pcbSpecEdits).toEqual(edits);
    expect(pcbSpecEditsOf).toHaveBeenCalledWith(7n, 70n, envelope, expect.anything());

    pcbSpecEditsOf.mockRejectedValue(new Error('db down'));
    const failed = await call('GET', '/smt/quotes/70');
    expect(failed.statusCode).toBe(200);
    expect(failed.json<Body>().data.pcbSpecEdits).toEqual([]);

    pcbSpecEditsOf.mockClear();
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow({ id: 60n, quoteId: 'Q-0' }));
    expect((await call('GET', '/smt/quotes/60')).json<Body>().data.pcbSpecEdits).toEqual([]);
    expect(pcbSpecEditsOf).not.toHaveBeenCalled();
  });

  it('결제한 견적의 고친 PCB 사양은 확정할 때의 저장본에서 — 그 뒤 바뀐 진행 건의 사양을 끼우지 않는다(§28)', async () => {
    const kept = { header: { user_edits: { pcb_spec_inputs: { surfaceFinish: 'ENIG' } } }, staff_edits: [{ path: 'header.user_edits.pcb_spec_inputs.surfaceFinish', note: null }] };
    const row = (confirmedEnvelope: string | null) => {
      const base = detailRow();
      return { ...base, order: { ...base.order, ctId: 501, orderedQuoteId: 70n }, review: { status: 'confirmed', total: new Prisma.Decimal(308616), totals: null, confirmedAt: new Date(), updatedAt: new Date(), confirmedEnvelope } };
    };
    const live = [{ key: 'surfaceFinish', value: 'OSP', received: null }];
    pcbSpecEditsOf.mockResolvedValue(live);
    const editsWhen = async (state: 'ordered' | 'cart', text: string | null): Promise<unknown> => {
      db.spSmtQuote.findUnique.mockResolvedValue(row(text));
      shopOrders.mockResolvedValue(new Map([[7n, { state, quoteRowId: 70, ctId: 501, odId: state === 'ordered' ? '2026122312345678' : null, odStatus: null, isPaid: false, locked: state === 'ordered' }]]));
      const res = await call('GET', '/smt/quotes/70');
      expect(res.statusCode, res.body).toBe(200);
      return res.json<Body>().data.pcbSpecEdits;
    };
    expect(await editsWhen('ordered', JSON.stringify(kept))).toEqual([{ key: 'surfaceFinish', value: 'ENIG', received: null }]);
    expect(pcbSpecEditsOf).not.toHaveBeenCalled();
    expect(await editsWhen('ordered', null), '저장본이 없는 옛 확정').toEqual(live);
    expect(await editsWhen('cart', JSON.stringify(kept)), '결제 전').toEqual(live);
  });

  it('부품 진행 건의 구매 값 — 지금 견적에만, 결제한 견적은 저장본의 것. 읽지 못해도 화면은 뜬다(§29.5)', async () => {
    const purchase = { sets: 101, itemsTotal: 20000, shippingFee: 0, managementFee: 0, uncostedCount: 0, added: { count: 0, amount: 0 }, lines: [] };
    const parts = { kind: 'parts' as const, block: 'PARTS', line: null, refId: 88, state: 'confirmed' as const, amount: 20000, trackPrice: 20000, setMismatch: null };
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow());
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.partsCase, '진행 건 없음').toBeNull();
    expect(partsCaseOf).not.toHaveBeenCalled();
    trackPrices.mockResolvedValue([parts]);
    partsCaseOf.mockResolvedValue({ selections: [], purchase });
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.partsCase).toEqual({ selections: [], purchase });
    // 내용이 같은 진행 건이면 앞 견적에 이어진 채여도 읽는다 — 달라진 진행 건은 아니다(§29.7).
    const shownPart = (stale: boolean) => ({ kind: 'parts' as const, requested: true, refId: 88, quoteRowId: 70, creatable: false, blockReason: null, summary: '', received: false, stale, changedParts: null, oldParts: null, holdReason: null, stamp: null });
    for (const stale of [false, true]) {
      partsOf.mockResolvedValue([shownPart(stale), { ...shownPart(stale), kind: 'pcb' }]);
      await call('GET', '/smt/quotes/70');
      expect(partsCaseOf.mock.calls.at(-1)?.[4]).toEqual({ sameContent: !stale });
      expect(pcbSpecEditsOf.mock.calls.at(-1)?.[3]).toEqual({ sameContent: !stale });
    }
    partsCaseOf.mockRejectedValue(new Error('db down'));
    const failed = await call('GET', '/smt/quotes/70');
    expect([failed.statusCode, failed.json<Body>().data.partsCase]).toEqual([200, null]);
    // 결제한 견적 — 저장본에서 읽는다.
    partsCaseOf.mockClear();
    const kept = { quote: { integrated: { blocks: [{ block: 'PARTS', included: true, source_qty: 6, detail: { items_total_krw: 600, lines: [{ row_idx: 0, mpn: 'KEPT', qty: 6, unit_price: 100, amount: 600 }] } }] } } };
    const base = detailRow();
    db.spSmtQuote.findUnique.mockResolvedValue({
      ...base, order: { ...base.order, ctId: 501, orderedQuoteId: 70n },
      review: { status: 'confirmed', total: new Prisma.Decimal(308616), totals: null, confirmedAt: new Date(), updatedAt: new Date(), confirmedEnvelope: JSON.stringify(kept) },
    });
    shopOrders.mockResolvedValue(new Map([[7n, { state: 'ordered', quoteRowId: 70, ctId: 501, odId: '2026122312345678', odStatus: null, isPaid: true, locked: true }]]));
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.partsCase).toMatchObject({ selections: [{ mpn: 'KEPT' }], purchase: { sets: 6, lines: [{ rowIdx: 0, qty: 6, unitPrice: 100, amount: 600 }] } });
    expect(partsCaseOf).not.toHaveBeenCalled();
  });

  it('조달 방식 — 목록과 같은 판정이고, 사급 줄 수는 견적서에서 센다(§17)', async () => {
    const withLines = { ...envelope, quote: { integrated: { blocks: [{ block: 'PARTS', detail: { customer_line_count: 2 } }] } } };
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow({ processes: ['parts', 'smt'], envelope: JSON.stringify(withLines) }));
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.supply).toEqual([
      { kind: 'pcb', mode: 'customer', customerLines: null },
      { kind: 'parts', mode: 'partial', customerLines: 2 },
      { kind: 'stencil', mode: 'customer', customerLines: null },
    ]);
  });

  it('없는 견적은 404, 번호가 숫자가 아니면 400', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(null);
    expect((await call('GET', '/smt/quotes/999')).statusCode).toBe(404);
    expect((await call('GET', '/smt/quotes/abc')).statusCode).toBe(400);
  });

  it('영카트 주문 상태를 함께 준다 — 잠금은 주문한 견적에만 걸린다', async () => {
    const ordered: AdminSmtShopOrderType = { state: 'ordered', quoteRowId: 70, ctId: 501, odId: '2026120512345678', odStatus: '입금', isPaid: true, locked: true };
    shopOrders.mockResolvedValue(new Map([[7n, ordered]]));
    db.spSmtQuote.findMany.mockResolvedValue([]);
    db.spFile.findMany.mockResolvedValue([]);

    // 주문한 견적(70) — 잠긴다.
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow({ order: orderRow({ ctId: 501, orderedQuoteId: 70n }) }));
    expect((await call('GET', '/smt/quotes/70')).json<Body>().data.shopOrder).toEqual(ordered);

    // 같은 의뢰의 옛 견적(60) — 주문 상태는 같지만 잠기지 않는다.
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow({ id: 60n, quoteId: 'Q-0', order: orderRow({ ctId: 501, orderedQuoteId: 70n }) }));
    expect((await call('GET', '/smt/quotes/60')).json<Body>().data.shopOrder).toEqual({ ...ordered, locked: false });

    // 카트를 읽지 못하면 null — 화면은 뜬다.
    shopOrders.mockRejectedValue(new Error('g5 down'));
    const res = await call('GET', '/smt/quotes/60');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.shopOrder).toBeNull();
  });

  it('저장된 견적서를 읽지 못해도 화면은 뜬다 (빈 견적서)', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(detailRow({ envelope: '{broken', files: null }));
    db.spSmtQuote.findMany.mockResolvedValue([]);
    db.spFile.findMany.mockResolvedValue([]);
    const res = await call('GET', '/smt/quotes/70');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({ envelope: {}, files: [] });
  });
});

describe('SmartSMT 관리자 API — 고객 화면 보기(보기 전용, §27.5)', () => {
  const open = (body: unknown = { view: 'parts' }, id = '7') => call('POST', `/smt/orders/${id}/staff-view`, { body });
  /** 주소에 실린 토큰의 내용 — 규격 자체는 lib/smartsmt-open.test.ts 가 본다. */
  const claimsOf = (url: string): Record<string, unknown> =>
    JSON.parse(Buffer.from((new URL(url).searchParams.get('token') ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;

  it('그 의뢰 · 그 고객 · 로그인한 담당자로 주소를 만든다 — 저장하지 않는 응답이다', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue({ orderId: 'O-1', ownerMbId: 'hong123' });
    const res = await open();
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const url = String(res.json<Body>().data.url);
    expect(url.startsWith('http://smartsmt.test:8090/auth/samplepcb?token=')).toBe(true);
    expect(claimsOf(url)).toMatchObject({ aud: 'smartsmt-login', sub: 'admin', name: '관리자', smt_view: 'staff_readonly', order_id: 'O-1', order_owner: 'hong123' });
    expect(Buffer.from(new URL(url).searchParams.get('state') ?? '', 'base64url').toString('utf8')).toBe('/open?order=O-1&view=parts');
    expect(db.spSmtOrder.findUnique).toHaveBeenCalledWith({ where: { id: 7n }, select: { orderId: true, ownerMbId: true } });
  });

  it('없는 의뢰는 404, 고객을 모르는 의뢰는 409, 모르는 화면 · 숫자가 아닌 번호는 400', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue(null);
    expect((await open()).statusCode).toBe(404);
    for (const ownerMbId of [null, '']) {
      db.spSmtOrder.findUnique.mockResolvedValue({ orderId: 'O-1', ownerMbId });
      const res = await open();
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'NO_OWNER' });
    }
    db.spSmtOrder.findUnique.mockClear();
    expect((await open({ view: 'PCB' })).statusCode).toBe(400);
    expect((await open({})).statusCode).toBe(400);
    expect((await open({ view: 'pcb' }, 'abc')).statusCode).toBe(400);
    expect(db.spSmtOrder.findUnique).not.toHaveBeenCalled();
  });

  it('SmartSMT 주소나 공유 비밀이 없으면 503', async () => {
    db.spSmtOrder.findUnique.mockResolvedValue({ orderId: 'O-1', ownerMbId: 'hong123' });
    vi.stubEnv('SMARTSMT_SHARED_SECRET', '');
    const res = await open();
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'SMARTSMT_NOT_CONFIGURED' });
  });
});

describe('SmartSMT 관리자 API — 동봉 파일 내려받기', () => {
  const file = { id: 5n, refType: 'sp_smt_quote', refId: 70n, originFileName: '보드 A.zip', pathToken: 'secret-token' };

  it('SmartSMT 견적의 파일을 서버 경유로 내준다', async () => {
    db.spFile.findUnique.mockResolvedValue(file);
    download.mockResolvedValue({ stream: Readable.from([Buffer.from('PK')]), contentType: 'application/zip' });
    const res = await call('GET', '/smt/files/5');
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.toString()).toBe('PK');
    expect(res.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('보드 A.zip')}`);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(download).toHaveBeenCalledWith('secret-token');
  });

  it('다른 모듈의 파일 번호로는 내려받을 수 없다 (404, 파일서버를 부르지 않는다)', async () => {
    db.spFile.findUnique.mockResolvedValue({ ...file, refType: 'sp_bom_quote' });
    expect((await call('GET', '/smt/files/5')).statusCode).toBe(404);
    db.spFile.findUnique.mockResolvedValue(null);
    expect((await call('GET', '/smt/files/5')).statusCode).toBe(404);
    expect(download).not.toHaveBeenCalled();
  });

  it('파일서버에 파일이 없으면 404', async () => {
    db.spFile.findUnique.mockResolvedValue(file);
    download.mockResolvedValue(null);
    expect((await call('GET', '/smt/files/5')).statusCode).toBe(404);
  });
});

describe('SmartSMT 관리자 API — 수신 기록 · 연동 상태', () => {
  it('수신 기록을 최근 것부터 준다', async () => {
    db.spSmtReceiveLog.findMany.mockResolvedValue([
      { id: 3n, result: 'rejected', reason: 'BAD_TOKEN', httpStatus: 401, quoteId: null, orderId: null, bytes: 3861n, durationMs: 1, remoteAddr: '1.2.3.4', message: '토큰', createdAt: at('2026-11-13T04:00:00Z') },
    ]);
    db.spSmtReceiveLog.count.mockResolvedValue(1);
    const res = await call('GET', '/smt/receive-logs?result=rejected');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.items).toEqual([
      { id: 3, result: 'rejected', reason: 'BAD_TOKEN', httpStatus: 401, quoteId: null, orderId: null, bytes: 3861, durationMs: 1, remoteAddr: '1.2.3.4', message: '토큰', createdAt: '2026-11-13T04:00:00.000Z' },
    ]);
    expect((db.spSmtReceiveLog.findMany.mock.calls[0]?.[0] as { where: unknown }).where).toEqual({ result: 'rejected' });
    expect((await call('GET', '/smt/receive-logs?result=nope')).statusCode).toBe(400);
  });

  it('연동 상태는 설정 여부만 알린다 — 비밀 값은 응답에 없다', async () => {
    db.spSmtReceiveLog.groupBy.mockResolvedValue([
      { result: 'accepted', _count: { _all: 4 } },
      { result: 'rejected', _count: { _all: 2 } },
    ]);
    db.spSmtQuote.findFirst.mockResolvedValue({ receivedAt: at('2026-11-13T03:00:05Z') });
    const res = await call('GET', '/smt/link-status');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toEqual({
      secretConfigured: true,
      baseUrl: 'http://smartsmt.test:8090',
      timeoutMs: 10000,
      inboundPath: '/api/smartsmt/quotes',
      ssoPath: '/spcb/sso/smartsmt',
      fileServiceType: 'smt',
      lastAcceptedAt: '2026-11-13T03:00:05.000Z',
      last24h: { accepted: 4, duplicate: 0, rejected: 2, failed: 0 },
    });
    expect(res.body).not.toContain(SHARED);
    expect(res.body).not.toContain(JWT_SECRET);
  });

  it('비밀이 없거나 JWT_SECRET 과 같으면 미설정으로 알린다', async () => {
    db.spSmtReceiveLog.groupBy.mockResolvedValue([]);
    db.spSmtQuote.findFirst.mockResolvedValue(null);
    vi.stubEnv('SMARTSMT_SHARED_SECRET', JWT_SECRET);
    vi.stubEnv('SMARTSMT_BASE_URL', '');
    const data = (await call('GET', '/smt/link-status')).json<Body>().data;
    expect(data).toMatchObject({ secretConfigured: false, baseUrl: null, lastAcceptedAt: null });
  });
});

describe('SmartSMT 관리자 API — 견적서 가져오기', () => {
  it('가져온 결과를 그대로 돌려준다', async () => {
    pull.mockResolvedValue({ ok: true, quoteId: 'Q-1', orderId: 'O-1', duplicate: false });
    const res = await call('POST', '/smt/pull', { body: { orderId: '  O-1  ' } });
    expect(res.statusCode).toBe(200);
    // 되받을 환경이 없으면(운영 · 개발 서버) 파일 채우기 결과는 실리지 않는다.
    expect(res.json()).toEqual({ result: true, data: { quoteId: 'Q-1', orderId: 'O-1', duplicate: false } });
    // 앞뒤 공백을 뗀 주문 번호로 부른다.
    expect(pull.mock.calls[0]?.[0]).toBe('O-1');
    // 확정한 견적을 푸는 것은 담당자가 그 확정을 풀겠다고 할 때만이다(§33.3).
    expect(pull.mock.calls[0]?.[2]).toEqual({ replaceConfirmedAt: null });
    await call('POST', '/smt/pull', { body: { orderId: 'O-1', replaceConfirmedAt: '2026-12-28T05:48:14.123Z' } });
    expect(pull.mock.calls[1]?.[2]).toEqual({ replaceConfirmedAt: new Date('2026-12-28T05:48:14.123Z') });
    expect((await call('POST', '/smt/pull', { body: { orderId: 'O-1', replaceConfirmedAt: '어제' } })).statusCode).toBe(400);
    expect(pull).toHaveBeenCalledTimes(2);
    expect(fill).toHaveBeenCalledWith('Q-1', expect.anything());
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('되받을 환경에서 동봉 파일을 채운 결과를 함께 돌려준다 — 채우지 못해도 가져오기는 성공이다(§13.17)', async () => {
    pull.mockResolvedValue({ ok: true, quoteId: 'Q-1', orderId: 'O-1', duplicate: true });
    fill.mockResolvedValueOnce({ ok: true, host: 'source.test', files: ['gerber_archive'], missing: ['cpl'] });
    expect((await call('POST', '/smt/pull', { body: { orderId: 'O-1' } })).json()).toEqual({
      result: true,
      data: { quoteId: 'Q-1', orderId: 'O-1', duplicate: true, replay: { host: 'source.test', files: ['gerber_archive'], missing: ['cpl'], error: null } },
    });

    fill.mockResolvedValueOnce({ ok: false, host: 'source.test', error: 'UNREACHABLE', message: '접속하지 못했습니다', transient: true });
    const failed = await call('POST', '/smt/pull', { body: { orderId: 'O-1' } });
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ data: { replay: { host: 'source.test', files: [], missing: [], error: '접속하지 못했습니다' } } });

    fill.mockRejectedValueOnce(new Error('boom'));
    const thrown = await call('POST', '/smt/pull', { body: { orderId: 'O-1' } });
    expect(thrown.statusCode).toBe(200);
    expect(thrown.json()).toEqual({ result: true, data: { quoteId: 'Q-1', orderId: 'O-1', duplicate: true } });
  });

  it.each([
    [404, 'SMARTSMT_NOT_FOUND'],
    [409, 'SMARTSMT_NOT_READY'],
    [409, 'SMARTSMT_RECALCULATING'],
    [409, 'QUOTE_CONFIRMED'],
    [502, 'SMARTSMT_AUTH_REJECTED'],
    [502, 'SMARTSMT_UNREACHABLE'],
    [503, 'SMARTSMT_NOT_CONFIGURED'],
  ] as const)('실패는 상태 코드 %i 와 코드 %s 로 답한다', async (status, error) => {
    pull.mockResolvedValue({ ok: false, status, error, message: '사유' });
    const res = await call('POST', '/smt/pull', { body: { orderId: 'O-1' } });
    expect(res.statusCode).toBe(status);
    expect(res.json()).toEqual({ error, message: '사유' });
  });

  it('확정한 의뢰면 무엇이 풀리는지 함께 답한다 — 화면이 그것을 보이며 묻는다(§33.3)', async () => {
    const confirmed = { quoteId: 'Q-KEPT', confirmedAt: '2026-12-28T05:48:14.123Z', total: 849_327, currency: 'KRW' };
    pull.mockResolvedValue({ ok: false, status: 409, error: 'QUOTE_CONFIRMED', message: '사유', confirmed });
    const res = await call('POST', '/smt/pull', { body: { orderId: 'O-1' } });
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'QUOTE_CONFIRMED', message: '사유', confirmed }]);
  });

  it('주문 번호가 비어 있거나 너무 길면 400, SmartSMT 를 부르지 않는다', async () => {
    expect((await call('POST', '/smt/pull', { body: { orderId: '   ' } })).statusCode).toBe(400);
    expect((await call('POST', '/smt/pull', { body: {} })).statusCode).toBe(400);
    expect((await call('POST', '/smt/pull', { body: { orderId: 'x'.repeat(101) } })).statusCode).toBe(400);
    expect(pull).not.toHaveBeenCalled();
  });
});

describe('SmartSMT 관리자 API — 부품 견적(BOM) 만들기(로컬 개발 전용, §13.18)', () => {
  const idle = { state: 'idle' as const, step: null, message: '같은 BOM 파일로 만든 이 환경의 견적 #2276 을 씁니다', bomQuoteId: '2276' };

  it('상태를 그대로 돌려준다 — 없는 의뢰는 404', async () => {
    bomBuild.mockResolvedValueOnce(idle);
    const res = await call('GET', '/smt/orders/7/bom-build');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: true, data: idle });
    expect(bomBuild).toHaveBeenCalledWith(7n);
    expect(res.headers['cache-control']).toBe('no-store');

    bomBuild.mockResolvedValueOnce(null);
    expect((await call('GET', '/smt/orders/7/bom-build')).statusCode).toBe(404);
  });

  it('시작은 이 서버의 /api/svc 주소와 누른 사람을 넘기고, 시작한 뒤의 상태를 준다', async () => {
    const running = { state: 'running' as const, step: '준비하는 중', message: null, bomQuoteId: null };
    bomBuildStart.mockResolvedValueOnce({ status: running, done: Promise.resolve() });
    const res = await call('POST', '/smt/orders/7/bom-build');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ result: true, data: running });
    expect(bomBuildStart).toHaveBeenCalledWith(7n, expect.any(String), expect.anything(), { selfBase: expect.stringContaining('http://127.0.0.1:') as string });

    bomBuildStart.mockResolvedValueOnce(null);
    expect((await call('POST', '/smt/orders/7/bom-build')).statusCode).toBe(404);
  });
});

describe('SmartSMT 관리자 API — 견적 확정(항목별 가격 수정)', () => {
  // 실제로 받은 모양(판 9)의 견본: 줄 STN-01 120,000 · SMT-P03 미정, 블록 PCB 87,000 · 부품 15,360 · 배송 미정, 요율 8 · 10 · 10.
  const cartRef = (over: Record<string, unknown> = {}) => ({ id: 7n, ctId: null, orderedQuoteId: null, latestQuoteId: 70n, ...over });
  const stored = (order: Record<string, unknown> = cartRef()) => ({
    id: 70n,
    quoteId: 'Q-1',
    envelope: JSON.stringify(buildSampleEnvelope({ review: true })),
    order,
  });
  const now = new Date('2026-11-19T01:00:00Z');
  beforeEach(() => {
    db.spSmtQuote.findUnique.mockResolvedValue(stored());
    db.spSmtReview.upsert.mockImplementation(({ create }: { create: Record<string, unknown> }) =>
      Promise.resolve({ id: 1n, ...create, createdAt: now, updatedAt: now }),
    );
    db.spSmtReview.deleteMany.mockResolvedValue({ count: 1 });
  });
  const saved = (): Record<string, unknown> =>
    (db.spSmtReview.upsert.mock.calls[0]?.[0] as { create: Record<string, unknown> }).create;

  it('항목 금액만 받고 합계는 서버가 계산해 저장한다 — 임시 저장', async () => {
    const res = await call('PUT', '/smt/quotes/70/review', {
      body: { lineAmounts: { 'STN-01': 100000 }, blockAmounts: {}, customerNote: '  피더 수량 확인 중입니다  ' },
    });
    expect(res.statusCode).toBe(200);
    expect(saved().confirmedEnvelope, '임시 저장에는 저장본이 없다').toBeNull();
    expect(saved()).toMatchObject({
      quoteRefId: 70n,
      status: 'draft',
      lineAmounts: { 'STN-01': 100000 },
      blockAmounts: {},
      customerNote: '피더 수량 확인 중입니다',
      directCost: 100000,
      indirectCost: 8000,
      profit: 10800,
      supplyPrice: 221160, // 118,800 + PCB 87,000 + 부품 15,360
      vat: 22116,
      total: 243276,
      updatedBy: 'admin',
      confirmedAt: null,
    });
    const review = res.json<Body>().data.review as { status: string; totals: Record<string, unknown>; confirmedAt: unknown };
    expect(review.status).toBe('draft');
    expect(review.totals).toMatchObject({ total: 243276, unknownLines: ['SMT-P03'], unknownBlocks: ['SHIPPING'], complete: false });
    expect(review.confirmedAt).toBeNull();
  });

  it('확정하면 고객에게 내줄 확정 견적서를 함께 남긴다 — 고친 PCB 사양도 실린다. 진행 건을 읽지 못하면 확정하지 않는다 (§28 · §29.6)', async () => {
    const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 }, customerNote: '안내', confirm: true };
    pcbSpecEditsOf.mockResolvedValue([{ key: 'surfaceFinish', value: 'ENIG', received: 'HASL(lead)' }]);
    expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
    const row = saved() as { confirmedEnvelope: string; confirmedAt: Date };
    const kept = JSON.parse(row.confirmedEnvelope) as { staff_edits: { path: string }[] };
    expect(kept).toMatchObject({
      review_status: 'CONFIRMED',
      customer_note: '안내',
      reviewed_at: row.confirmedAt.toISOString(),
      header: { user_edits: { pcb_spec_inputs: { surfaceFinish: 'ENIG' } } },
    });
    expect(kept.staff_edits.map((edit) => edit.path)).toContain('header.user_edits.pcb_spec_inputs.surfaceFinish');

    pcbSpecEditsOf.mockRejectedValue(new Error('db down'));
    db.spSmtReview.upsert.mockClear();
    const failed = await call('PUT', '/smt/quotes/70/review', { body });
    expect([failed.statusCode, failed.json<{ error: string }>().error], '만들지 못하면 확정하지 않는다(§29.6)').toEqual([503, 'CONFIRM_BUILD_FAILED']);
    expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
    // 임시 저장에는 필요 없다.
    expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: false } })).statusCode).toBe(200);
  });

  it('빈 금액이 남아 있으면 확정하지 않는다 (409, 저장하지 않는다)', async () => {
    const res = await call('PUT', '/smt/quotes/70/review', { body: { lineAmounts: { 'SMT-P03': 30000 }, confirm: true } });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ message: string }>().message).toContain('SHIPPING');
    expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
  });

  describe('트랙이 정하는 블록 (docs §13.8)', () => {
    const track = (kind: 'pcb' | 'parts', amount: number | null) => ({
      kind,
      block: kind === 'pcb' ? 'PCB' : 'PARTS',
      line: null,
      refId: kind === 'pcb' ? 21 : 88,
      state: amount === null ? ('pending' as const) : ('confirmed' as const),
      amount,
      trackPrice: amount,
      setMismatch: null,
    });
    beforeEach(() => {
      // 이 견적이 의뢰의 지금 견적이다.
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ latestQuoteId: 70n })));
    });

    it('PCB · 부품 블록은 그 트랙의 확정가를 쓴다 — 화면이 보낸 값은 버린다', async () => {
      trackPrices.mockResolvedValue([track('pcb', 90000), track('parts', 20000)]);
      const res = await call('PUT', '/smt/quotes/70/review', {
        body: { customerNote: '안내', lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { PCB: 1, PARTS: 2, SHIPPING: 0 }, partLines: { '0': { qty: 80, unitPrice: null } }, confirm: true },
      });
      expect(res.statusCode).toBe(200);
      expect(trackPrices).toHaveBeenCalledWith(7n);
      expect(saved()).toMatchObject({ status: 'confirmed', blockAmounts: { PCB: 90000, PARTS: 20000, SHIPPING: 0 }, partLines: {} });
    });

    it('트랙이 아직 값을 정하지 않았으면 보내지 않는다 — 어디서 정하는지 알린다(409). 임시 저장은 된다', async () => {
      trackPrices.mockResolvedValue([track('pcb', null), track('parts', 20000)]);
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 } };
      const refused = await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: true } });
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ error: string; message: string }>()).toMatchObject({ error: 'TRACK_PRICE_PENDING' });
      expect(refused.json<{ message: string }>().message).toContain('PCB 제작');
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
      // SmartSMT 가 낸 PCB 자동 금액(87,000)으로 대신하지 않는다 — 금액 없음으로 남는다.
      const draft = await call('PUT', '/smt/quotes/70/review', { body });
      expect(draft.statusCode).toBe(200);
      expect((draft.json<Body>().data.review as { totals: { unknownBlocks: string[] } }).totals.unknownBlocks).toEqual(['PCB']);
    });

    it('부품 진행 건의 세트 수가 견적과 다르면 확정하지 않는다 — 까닭을 말한다(409, §29). 임시 저장은 된다', async () => {
      const setMismatch = { caseSets: 6, quoteSets: 101 };
      trackPrices.mockResolvedValue([track('pcb', 90000), { ...track('parts', null), setMismatch }]);
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0, PARTS: 1 } };
      const refused = await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: true } });
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ error: string }>().error).toBe('SMT_SET_MISMATCH');
      expect(refused.json<{ message: string }>().message).toMatch(/6세트.*101세트/);
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
    });

    const stalePart = (kind: 'pcb' | 'stencil' | 'parts') => ({ kind, requested: true, refId: 1, quoteRowId: 70, creatable: false, blockReason: null, summary: '', received: false, stale: true, changedParts: null, oldParts: null, holdReason: null, stamp: null });

    it('지금 견적과 달라진 진행 건의 확정가로는 확정하지 않는다 — PCB · 부품 모두(409, §29.5). 임시 저장은 된다', async () => {
      trackPrices.mockResolvedValue([track('pcb', 90000), track('parts', 20000)]);
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 } };
      partsOf.mockResolvedValue([stalePart('pcb'), stalePart('parts')]);
      const refused = await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: true } });
      expect([refused.statusCode, refused.json<{ error: string }>().error]).toEqual([409, 'SMT_CASE_STALE']);
      expect(refused.json<{ message: string }>().message).toMatch(/PCB 제작 · .*다시 만들기/);
      expect(refused.json<{ message: string }>().message).not.toContain('지금 부품 유지');
      // 부품만 바뀐 새 견적 — 담당자가 고를 것이 둘이다(§34).
      const pick = { mpn: 'A', manufacturer: 'TI', supplier: 'mouser', supplierSku: '' };
      partsOf.mockResolvedValue([{ ...stalePart('parts'), changedParts: [{ refs: ['U15'], mine: pick, quoted: { ...pick, manufacturer: 'VCC' } }] }]);
      const either = await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: true } });
      expect([either.statusCode, either.json<{ error: string }>().error]).toEqual([409, 'SMT_CASE_STALE']);
      expect(either.json<{ message: string }>().message).toMatch(/^새 견적에서 부품 1줄이 바뀌었습니다 .*\[다시 만들기\]나 \[지금 부품 유지\]/);
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
      // 가격을 등록하지 않은 메탈마스크는 SmartSMT 금액으로 보낸다 — 달라졌어도 막지 않는다.
      partsOf.mockResolvedValue([stalePart('stencil')]);
      trackPrices.mockResolvedValue([track('pcb', 90000), { ...track('parts', null), kind: 'stencil', block: null, line: 'STN-01' }, track('parts', 15360)]);
      expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: true } })).statusCode).toBe(200);
    });

    it('진행 건의 구매 값을 부품 줄에 잇지 못하면 안내 글이 있어도 확정하지 않는다 — 줄 번호가 없는 견적서는 넘긴다(§29.6)', async () => {
      trackPrices.mockResolvedValue([track('pcb', 90000), track('parts', 20000)]);
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 }, customerNote: '안내', confirm: true };
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode, '줄 번호 없는 견적서').toBe(200);
      const numbered = buildSampleEnvelope({ review: true }) as unknown as { quote: { integrated: { blocks: { block: string; detail?: { lines?: Record<string, unknown>[] } }[] } } };
      numbered.quote.integrated.blocks.find((block) => block.block === 'PARTS')?.detail?.lines?.forEach((line, index) => { line.row_idx = index; });
      db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n, quoteId: 'Q-1', envelope: JSON.stringify(numbered), order: { id: 7n, ctId: null, orderedQuoteId: null, latestQuoteId: 70n } });
      db.spSmtReview.upsert.mockClear();
      const refused = await call('PUT', '/smt/quotes/70/review', { body });
      expect([refused.statusCode, refused.json<{ error: string }>().error]).toEqual([409, 'SMT_CASE_STALE']);
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
    });

    it('부품 금액이 고객에게 보이는 줄 합계와 다르면 고객 안내 글을 적어야 확정된다(409, §29.5)', async () => {
      trackPrices.mockResolvedValue([track('pcb', 90000), track('parts', 20000)]);
      const purchase = { sets: 5, itemsTotal: 20000, shippingFee: 0, managementFee: 0, uncostedCount: 0, added: { count: 1, amount: 4640 }, lines: [] };
      partsCaseOf.mockResolvedValue({ selections: [], purchase });
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 }, confirm: true };
      const refused = await call('PUT', '/smt/quotes/70/review', { body: { ...body, customerNote: '  ' } });
      expect([refused.statusCode, refused.json<{ error: string }>().error]).toEqual([409, 'PARTS_GAP_NOTE_REQUIRED']);
      expect(refused.json<{ message: string }>().message).toMatch(/4,640원 많습니다.*더한 부품 1종/);
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
      expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, customerNote: '커넥터 1종을 더했습니다.' } })).statusCode).toBe(200);
      expect(partsCaseOf.mock.calls[0]?.slice(0, 2)).toEqual([7n, 70n]);
      expect(partsCaseOf.mock.calls[0]?.[3]).toBe(20000);
      // 검사한 것과 저장한 것이 같은 한 벌이다 — 진행 건을 한 번만 읽는다(§29.6).
      expect(partsCaseOf).toHaveBeenCalledTimes(2);
    });

    it('진행 건이 없는 견적도 부품 금액을 직접 다르게 넣으면 안내 글이 있어야 한다(§29.6)', async () => {
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0, PARTS: 16000 }, confirm: true };
      const refused = await call('PUT', '/smt/quotes/70/review', { body });
      expect([refused.statusCode, refused.json<{ error: string }>().error]).toEqual([409, 'PARTS_GAP_NOTE_REQUIRED']);
      expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, customerNote: '포장비를 더했습니다.' } })).statusCode).toBe(200);
    });

    it('메탈마스크는 확정 전이어도 보낼 수 있다 — 확정되면 그 줄(STN-01)에 그 값을 쓴다(§19)', async () => {
      const mask = (amount: number | null) => ({
        kind: 'stencil' as const,
        block: null,
        line: 'STN-01',
        refId: 22,
        state: amount === null ? ('pending' as const) : ('confirmed' as const),
        amount,
        trackPrice: amount === null ? null : Math.round(amount * 1.1),
        setMismatch: null,
      });
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 }, customerNote: '안내', confirm: true };
      trackPrices.mockResolvedValue([track('pcb', 90000), mask(null), track('parts', 20000)]);
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
      expect(saved()).toMatchObject({ status: 'confirmed', lineAmounts: { 'SMT-P03': 30000 } });
      trackPrices.mockResolvedValue([track('pcb', 90000), mask(100000), track('parts', 20000)]);
      expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, lineAmounts: { 'SMT-P03': 30000, 'STN-01': 1 } } })).statusCode).toBe(200);
      const last = db.spSmtReview.upsert.mock.calls.at(-1)?.[0] as { update: { lineAmounts: unknown } };
      expect(last.update.lineAmounts).toEqual({ 'SMT-P03': 30000, 'STN-01': 100000 });
    });

    it('제작 규격이 STENCIL 인데 메탈마스크 값이 두 번 들어갔으면 확정하지 않는다 — PCB 금액을 정하면 된다. 임시 저장은 된다(409, §34.3)', async () => {
      const stencilBoard = buildSampleEnvelope({ review: true }) as unknown as { header: Record<string, unknown>; quote: { lines: Record<string, unknown>[] } };
      stencilBoard.header.user_edits = { pcb_spec_inputs: { currentKind: 'Stencil' } };
      for (const line of stencilBoard.quote.lines) if (line.code === 'STN-01') line.amount = 0;
      db.spSmtQuote.findUnique.mockResolvedValue({ ...stored(), envelope: JSON.stringify(stencilBoard) });
      const mask = { kind: 'stencil' as const, block: null, line: 'STN-01', refId: 22, state: 'confirmed' as const, amount: 100000, trackPrice: 110000, setMismatch: null };
      trackPrices.mockResolvedValue([mask]);
      const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 }, customerNote: '안내' };
      const refused = await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: true } });
      expect([refused.statusCode, refused.json<{ error: string }>().error]).toEqual([409, 'STENCIL_TWICE']);
      expect(refused.json<{ message: string }>().message).toMatch(/87,000원을 PCB 금액으로 .*메탈마스크 줄에도 100,000원/);
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
      expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, blockAmounts: { SHIPPING: 0, PCB: 0 }, confirm: true } })).statusCode).toBe(200);
      expect(saved()).toMatchObject({ status: 'draft' });
      expect(db.spSmtReview.upsert).toHaveBeenCalledTimes(2);
      // 받은 것과 똑같은 금액은 정한 것이 아니다. PCB 진행 건에서 확정한 금액이면 받은 것과 같아도 된다.
      const same = { ...body, blockAmounts: { SHIPPING: 0, PCB: 87000 }, confirm: true };
      expect((await call('PUT', '/smt/quotes/70/review', { body: same })).json<{ error: string }>().error).toBe('STENCIL_TWICE');
      trackPrices.mockResolvedValue([track('pcb', 87000), mask]);
      expect((await call('PUT', '/smt/quotes/70/review', { body: same })).statusCode).toBe(200);
    });

    it('지난 견적에는 트랙을 끼우지 않는다 — 파트는 의뢰의 지금 견적에 이어져 있다', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ latestQuoteId: 99n })));
      const res = await call('PUT', '/smt/quotes/70/review', { body: { blockAmounts: { PCB: 50000 } } });
      expect(res.statusCode).toBe(200);
      expect(trackPrices).not.toHaveBeenCalled();
      expect(saved()).toMatchObject({ blockAmounts: { PCB: 50000 } });
    });
  });

  it('빈 항목을 모두 채우면 확정한다 — 0원도 정한 금액이다', async () => {
    const res = await call('PUT', '/smt/quotes/70/review', {
      body: { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 }, confirm: true },
    });
    expect(res.statusCode).toBe(200);
    expect(saved()).toMatchObject({ status: 'confirmed', directCost: 150000, indirectCost: 12000, profit: 16200, supplyPrice: 280560, vat: 28056, total: 308616 });
    expect(saved().confirmedAt).toBeInstanceOf(Date);
    expect((res.json<Body>().data.review as { totals: { complete: boolean } }).totals.complete).toBe(true);
  });

  it('이 견적에 없는 줄 · 사지 않는 블록의 금액은 버린다', async () => {
    const res = await call('PUT', '/smt/quotes/70/review', {
      body: { lineAmounts: { 'NO-SUCH': 5 }, blockAmounts: { GHOST: 7 } },
    });
    expect(res.statusCode).toBe(200);
    expect(saved()).toMatchObject({ lineAmounts: {}, blockAmounts: {} });
  });

  it('부품 줄의 수량 · 단가를 받아 부품 금액을 다시 낸다 — 없는 줄 · 빈 고침은 버린다', async () => {
    // 견본의 부품 줄: R1 50×12 · C1 100×27.6 · U1 5×2,400 · J1 가격 없음 · R9 미실장. R1 50→60(+120), J1 단가 800(+4,000).
    const res = await call('PUT', '/smt/quotes/70/review', {
      body: {
        partLines: { 0: { qty: 60 }, 3: { unitPrice: 800 }, 1: {}, 77: { qty: 1, unitPrice: 1 } },
      },
    });
    expect(res.statusCode).toBe(200);
    expect(saved()).toMatchObject({
      partLines: { 0: { qty: 60, unitPrice: null }, 3: { qty: null, unitPrice: 800 } },
      blockAmounts: {},
      directCost: 120000,
      supplyPrice: 142560 + 87000 + 19480, // SMT 공급가 + PCB + 부품(15,360 + 4,120)
    });
    expect(Object.keys(saved().partLines as object)).toEqual(['0', '3']);
    const review = res.json<Body>().data.review as { partLines: Record<string, unknown>; totals: { blockSum: number } };
    expect(review.partLines).toEqual({ 0: { qty: 60, unitPrice: null }, 3: { qty: null, unitPrice: 800 } });
    expect(review.totals.blockSum).toBe(106480);
  });

  it('부품 금액을 직접 넣으면 부품 줄에서 계산한 값보다 앞선다', async () => {
    const res = await call('PUT', '/smt/quotes/70/review', {
      body: { partLines: { 0: { qty: 60 } }, blockAmounts: { PARTS: 20000 } },
    });
    expect(res.statusCode).toBe(200);
    expect(saved()).toMatchObject({ partLines: { 0: { qty: 60, unitPrice: null } }, supplyPrice: 142560 + 87000 + 20000 });
  });

  it('부품 줄의 수량은 0 이상의 정수, 단가는 0 이상의 숫자, 키는 줄 번호만 받는다 (400)', async () => {
    for (const bad of [{ 0: { qty: -1 } }, { 0: { qty: 1.5 } }, { 0: { unitPrice: -0.1 } }, { 0: { unitPrice: '12' } }, { R1: { qty: 1 } }, { '01': { qty: 1 } }]) {
      const res = await call('PUT', '/smt/quotes/70/review', { body: { partLines: bad } });
      expect(res.statusCode).toBe(400);
    }
    expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
  });

  it('부품 줄을 고치지 않은 옛 확정(열이 비어 있음)은 빈 고침으로 읽는다', async () => {
    db.spSmtReview.upsert.mockImplementation(({ create }: { create: Record<string, unknown> }) =>
      Promise.resolve({ id: 1n, ...create, partLines: null, createdAt: now, updatedAt: now }),
    );
    const res = await call('PUT', '/smt/quotes/70/review', { body: {} });
    expect((res.json<Body>().data.review as { partLines: unknown }).partLines).toEqual({});
  });

  it('금액은 0 이상의 정수만 받는다 (400)', async () => {
    for (const bad of [-1, 1.5, '1000', null]) {
      const res = await call('PUT', '/smt/quotes/70/review', { body: { lineAmounts: { 'STN-01': bad } } });
      expect(res.statusCode).toBe(400);
    }
    expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
  });

  it('없는 견적은 404, 견적서를 읽을 수 없으면 409', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(null);
    expect((await call('PUT', '/smt/quotes/70/review', { body: {} })).statusCode).toBe(404);
    db.spSmtQuote.findUnique.mockResolvedValue({ id: 70n, quoteId: 'Q-1', envelope: '{broken', order: cartRef() });
    expect((await call('PUT', '/smt/quotes/70/review', { body: {} })).statusCode).toBe(409);
    expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
  });

  it('되돌리기 — 고친 금액을 지운다', async () => {
    const res = await call('DELETE', '/smt/quotes/70/review');
    expect(res.statusCode).toBe(200);
    expect(db.spSmtReview.deleteMany).toHaveBeenCalledWith({ where: { quoteRefId: 70n } });
    expect(res.json<Body>().data.review).toBeNull();
    // 카트에 담은 적이 없는 의뢰는 카트를 읽지 않는다.
    expect(shopLink).not.toHaveBeenCalled();
  });

  it('없는 견적의 되돌리기는 전처럼 빈 확정으로 답한다', async () => {
    db.spSmtQuote.findUnique.mockResolvedValue(null);
    db.spSmtReview.deleteMany.mockResolvedValue({ count: 0 });
    const res = await call('DELETE', '/smt/quotes/999/review');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.review).toBeNull();
  });

  describe('영카트에서 주문된 의뢰 (docs §13)', () => {
    const body = { lineAmounts: { 'SMT-P03': 30000 }, blockAmounts: { SHIPPING: 0 }, confirm: true };

    it('주문한 견적의 확정은 고칠 수도 되돌릴 수도 없다 (409 ORDER_LOCKED, 저장하지 않는다)', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ ctId: 501, orderedQuoteId: 70n })));
      shopLink.mockResolvedValue(cartLink('ordered'));
      changeReview.mockResolvedValue({ ok: false, error: 'ORDERED' });
      const put = await call('PUT', '/smt/quotes/70/review', { body });
      expect(put.statusCode).toBe(409);
      expect(put.json()).toMatchObject({ error: 'ORDER_LOCKED' });
      const del = await call('DELETE', '/smt/quotes/70/review');
      expect(del.statusCode).toBe(409);
      expect(del.json()).toMatchObject({ error: 'ORDER_LOCKED' });
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
      expect(db.spSmtReview.deleteMany).not.toHaveBeenCalled();
    });

    it('담겨 있던 의뢰가 견적서를 만드는 사이에 결제됐으면 저장하지 않는다 — 잠근 뒤의 상태로 본다(§29.10)', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ ctId: 501, orderedQuoteId: 70n })));
      shopLink.mockResolvedValue(cartLink('cart'));
      changeReview.mockResolvedValue({ ok: false, error: 'ORDERED' });
      const put = await call('PUT', '/smt/quotes/70/review', { body });
      expect([put.statusCode, put.json<{ error: string }>().error]).toEqual([409, 'ORDER_LOCKED']);
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
    });

    it('고객이 결제하는 중이면 확정 · 임시 저장 · 되돌리기 모두 409 ORDER_PAYING — 다시 시도하라고 알린다(§29.10)', async () => {
      changeReview.mockResolvedValue({ ok: false, error: 'PAYING' });
      const refused = [
        await call('PUT', '/smt/quotes/70/review', { body }),
        await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: false } }),
        await call('DELETE', '/smt/quotes/70/review'),
      ];
      for (const res of refused) {
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({ error: 'ORDER_PAYING', message: expect.stringContaining('결제') as unknown });
      }
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
      expect(db.spSmtReview.deleteMany).not.toHaveBeenCalled();
    });

    it('견적서를 만드는 사이 새 견적이 왔거나 진행 건이 바뀌었으면 확정하지 않는다 (409 SMT_REVIEW_CHANGED) — 임시 저장은 된다(§29.10)', async () => {
      lockAs(locked({ latestQuoteId: 71n }));
      const newQuote = await call('PUT', '/smt/quotes/70/review', { body });
      expect([newQuote.statusCode, newQuote.json<{ error: string }>().error]).toEqual([409, 'SMT_REVIEW_CHANGED']);

      lockAs(locked());
      casesStamp.mockResolvedValueOnce('v1').mockResolvedValueOnce('v2');
      const newPrice = await call('PUT', '/smt/quotes/70/review', { body });
      expect([newPrice.statusCode, newPrice.json<{ error: string }>().error]).toEqual([409, 'SMT_REVIEW_CHANGED']);
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();

      casesStamp.mockClear();
      expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: false } })).statusCode).toBe(200);
      expect(casesStamp, '임시 저장은 견주지 않는다').not.toHaveBeenCalled();
    });

    it('받을 때 잇지 못한 진행 건은 그 모습을 적기 전에 잇는다 — 이으면서 오른 고친 시각을 그사이 바뀐 것으로 보지 않는다(§35.2)', async () => {
      let version = 'v1';
      settleParts.mockImplementation(() => {
        version = 'v2';
        return Promise.resolve();
      });
      casesStamp.mockImplementation(() => Promise.resolve(version));
      const res = await call('PUT', '/smt/quotes/70/review', { body });
      expect(res.statusCode, res.body).toBe(200);
      expect(settleParts).toHaveBeenCalledExactlyOnceWith(7n);
      // 임시 저장과 지금 견적이 아닌 견적은 잇지 않는다.
      settleParts.mockClear();
      expect((await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: false } })).statusCode).toBe(200);
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ latestQuoteId: 71n })));
      lockAs(locked({ latestQuoteId: 71n }));
      await call('PUT', '/smt/quotes/70/review', { body });
      expect(settleParts).not.toHaveBeenCalled();
    });

    it('진행 건의 모습은 그 값을 읽기 전에 적어 둔다 — 읽는 사이의 변경도 걸린다', async () => {
      trackPrices.mockResolvedValue([{ kind: 'pcb', block: 'PCB', line: null, refId: 21, state: 'confirmed', amount: 90000, trackPrice: 90000, setMismatch: null }]);
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
      const order = (fn: { mock: { invocationCallOrder: number[] } }, index = 0): number => fn.mock.invocationCallOrder[index] ?? -1;
      expect(casesStamp).toHaveBeenCalledTimes(2);
      expect(order(partsOf), '새 견적과 다른지도 적어 둔 뒤에 본다').toBeGreaterThan(order(casesStamp));
      expect(order(casesStamp)).toBeLessThan(order(trackPrices));
      expect(order(trackPrices)).toBeLessThan(order(casesStamp, 1));
      expect(order(casesStamp, 1)).toBeLessThan(order(db.spSmtReview.upsert));
    });

    it('저장하는 사이 의뢰가 지워졌으면 404, 되돌리기는 빈 확정으로 답한다', async () => {
      lockAs(null);
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(404);
      const del = await call('DELETE', '/smt/quotes/70/review');
      expect([del.statusCode, del.json<Body>().data.review]).toEqual([200, null]);
    });

    it('담은 견적 번호가 비어 있는 주문된 의뢰도 잠근다', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ ctId: 501 })));
      shopLink.mockResolvedValue(cartLink('ordered'));
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(409);
    });

    it('주문된 의뢰라도 주문한 견적이 아니면(이력의 옛 견적) 고칠 수 있다 — 의뢰가 바뀌었는지도 견주지 않는다', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ ctId: 501, orderedQuoteId: 99n, latestQuoteId: 99n })));
      shopLink.mockResolvedValue(cartLink('ordered'));
      lockAs(locked({ ctId: 501, orderedQuoteId: 99n, latestQuoteId: 100n, state: 'ordered' }));
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
    });

    // 담은 표시는 장바구니에서 빼거나 주문을 취소해도 남는다 — 그 뒤에 온 견적이 지금 견적이다(§29.4).
    it('취소했거나 장바구니에서 뺀 의뢰의 마지막 견적은 지금 견적이다 — 트랙의 값과 세트 수를 본다', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ ctId: 501, orderedQuoteId: 60n, latestQuoteId: 70n })));
      trackPrices.mockResolvedValue([{ kind: 'parts', block: 'PARTS', line: null, refId: 88, state: 'pending', amount: null, trackPrice: null, setMismatch: { caseSets: 6, quoteSets: 101 } }]);
      for (const link of [cartLink('canceled'), null]) {
        shopLink.mockResolvedValue(link);
        const res = await call('PUT', '/smt/quotes/70/review', { body: { ...body, confirm: true } });
        expect([res.statusCode, res.json<{ error: string }>().error]).toEqual([409, 'SMT_SET_MISMATCH']);
      }
      expect(db.spSmtReview.upsert).not.toHaveBeenCalled();
    });

    it('장바구니에만 담긴 견적은 고치고 되돌릴 수 있다 — 의뢰를 잠근 채 저장한다(담은 줄은 그 안에서 뺀다)', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ ctId: 501, orderedQuoteId: 70n })));
      shopLink.mockResolvedValue(cartLink('cart'));
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
      expect(db.spSmtReview.upsert).toHaveBeenCalledTimes(1);
      expect(changeReview).toHaveBeenCalledExactlyOnceWith(7n, 70n, expect.anything(), expect.any(Function));
      // 되돌리기도 같다.
      expect((await call('DELETE', '/smt/quotes/70/review')).statusCode).toBe(200);
      expect(changeReview).toHaveBeenCalledTimes(2);
      expect(db.spSmtReview.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('주문이 취소된 의뢰는 다시 고칠 수 있다', async () => {
      db.spSmtQuote.findUnique.mockResolvedValue(stored(cartRef({ ctId: 501, orderedQuoteId: 70n })));
      shopLink.mockResolvedValue(cartLink('canceled'));
      expect((await call('PUT', '/smt/quotes/70/review', { body })).statusCode).toBe(200);
    });
  });

  it('목록은 확정 상태와 그때의 합계를 함께 준다', async () => {
    db.spSmtOrder.count.mockResolvedValue(1);
    db.spSmtOrder.findMany.mockResolvedValue([
      { ...orderRow(), latestQuote: quoteRow({ finalTotal: null, review: { status: 'confirmed', total: new Prisma.Decimal(308616) } }) },
    ]);
    const res = await call('GET', '/smt/orders');
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data.items[0]?.latest).toMatchObject({ reviewStatus: 'confirmed', reviewTotal: 308616, finalTotal: null });
  });
});

describe('SmartSMT 관리자 API — 주문 삭제(하드)', () => {
  // 주문 7: 견적 70(확정) · 71, 동봉 파일 2개. 삭제는 파일 행 → 견적 → 주문 순이고, 파일서버와 파트의 진행 건은 DB 커밋 뒤에 지운다.
  const remove = (ids: number[]) => call('POST', '/smt/orders/delete', { body: { ids } });

  beforeEach(() => {
    db.spSmtQuote.findMany.mockResolvedValue([{ id: 70n, review: { status: 'confirmed' } }, { id: 71n, review: null }]);
    db.spFile.findMany.mockResolvedValue([{ pathToken: 'tok-a' }, { pathToken: 'tok-b' }]);
    db.spFile.deleteMany.mockResolvedValue({ count: 2 });
    db.spSmtQuote.deleteMany.mockResolvedValue({ count: 2 });
    db.spSmtOrder.deleteMany.mockResolvedValue({ count: 1 });
    removeStored.mockResolvedValue(undefined);
  });

  it('주문 · 견적 · 확정 · 파일을 통째로 지운다 — 확정한 주문도 막지 않는다', async () => {
    const res = await remove([7]);
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({
      requestedCount: 1,
      deletedCount: 1,
      retainedCount: 0,
      deletedIds: [7],
      skipped: [],
      quoteCount: 2,
      fileCount: 2,
    });
    // sp_file 은 FK 가 없는 느슨한 참조 — 견적 행 번호로 직접 지운다.
    expect(db.spFile.findMany).toHaveBeenCalledWith({
      where: { refType: 'sp_smt_quote', refId: { in: [70n, 71n] } },
      select: { pathToken: true },
    });
    expect(db.spFile.deleteMany).toHaveBeenCalledWith({ where: { refType: 'sp_smt_quote', refId: { in: [70n, 71n] } } });
    expect(db.spSmtQuote.deleteMany).toHaveBeenCalledWith({ where: { orderRefId: 7n } });
    expect(db.spSmtOrder.deleteMany).toHaveBeenCalledWith({ where: { id: 7n } });
  });

  it('견적을 먼저 지우고 주문을 지우며, 파일서버는 DB 가 끝난 뒤 지운다', async () => {
    await remove([7]);
    const order = (fn: { mock: { invocationCallOrder: number[] } }): number => fn.mock.invocationCallOrder[0] ?? -1;
    expect(order(db.spFile.deleteMany)).toBeLessThan(order(db.spSmtQuote.deleteMany));
    expect(order(db.spSmtQuote.deleteMany)).toBeLessThan(order(db.spSmtOrder.deleteMany));
    expect(order(db.spSmtOrder.deleteMany)).toBeLessThan(order(removeStored));
    expect(removeStored).toHaveBeenCalledTimes(2);
    expect(removeStored).toHaveBeenCalledWith('tok-a');
    expect(removeStored).toHaveBeenCalledWith('tok-b');
  });

  it('DB 삭제가 되돌아가면 파일도 진행 건도 지우지 않는다 — 반쪽 의뢰가 남지 않게(§29.10)', async () => {
    db.spSmtPart.findMany.mockResolvedValue([{ kind: 'pcb', refId: 900n }]);
    changeCart.mockImplementation(async (_key, work) => {
      await work(db as unknown as Prisma.TransactionClient, locked());
      throw new Error('commit 실패');
    });
    expect((await remove([7])).statusCode).toBe(500);
    expect(removeStored).not.toHaveBeenCalled();
    expect(discardCases).not.toHaveBeenCalled();
  });

  it('클레임 · 성적서의 사진도 함께 거둔다', async () => {
    claimFiles.mockResolvedValue(['tok-claim']);
    inspectionFiles.mockResolvedValue(['tok-sheet']);
    await remove([7]);
    expect(claimFiles).toHaveBeenCalledWith(db, 7n);
    expect(removeStored.mock.calls.map(([token]) => token)).toEqual(['tok-claim', 'tok-sheet', 'tok-a', 'tok-b']);
  });

  it('삭제 금지 주문은 건너뛰고 아무것도 지우지 않는다', async () => {
    lockAs(locked({ orderId: '8f02810503a5' }));
    const res = await remove([7]);
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({
      deletedCount: 0,
      retainedCount: 1,
      deletedIds: [],
      skipped: [{ id: 7, orderId: '8f02810503a5', reason: 'protected' }],
    });
    expect(db.spFile.deleteMany).not.toHaveBeenCalled();
    expect(db.spSmtOrder.deleteMany).not.toHaveBeenCalled();
    expect(removeStored).not.toHaveBeenCalled();
  });

  it('영카트에서 주문된 의뢰는 건너뛰고 아무것도 지우지 않는다 (docs §13)', async () => {
    lockAs(locked({ ctId: 501, orderedQuoteId: 70n, state: 'ordered' }));
    const res = await remove([7]);
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({ deletedCount: 0, retainedCount: 1, skipped: [{ id: 7, orderId: 'O-1', reason: 'ordered' }] });
    expect(db.spSmtOrder.deleteMany).not.toHaveBeenCalled();
    expect(releaseCart).not.toHaveBeenCalled();
    expect(removeStored).not.toHaveBeenCalled();
  });

  it('고객이 결제하는 중이면 건너뛴다 — 곧 주문된 의뢰다(§29.10)', async () => {
    changeCart.mockResolvedValue({ paying: true });
    const res = await remove([7]);
    expect(res.json<Body>().data).toMatchObject({ deletedCount: 0, retainedCount: 1, skipped: [{ id: 7, orderId: null, reason: 'ordered' }] });
    expect(removeStored).not.toHaveBeenCalled();
  });

  it('장바구니에만 담긴 의뢰는 카트 줄을 빼고 지운다 — 같은 트랜잭션에서, 의뢰보다 먼저', async () => {
    const carted = locked({ ctId: 501, orderedQuoteId: 70n, state: 'cart', bucket: '2026120512345678' });
    lockAs(carted);
    expect((await remove([7])).json<Body>().data).toMatchObject({ deletedCount: 1, skipped: [] });
    expect(releaseCart).toHaveBeenCalledExactlyOnceWith(db, carted);
    expect(releaseCart.mock.invocationCallOrder[0] ?? -1).toBeLessThan(db.spSmtOrder.deleteMany.mock.invocationCallOrder[0] ?? -1);
  });

  it('주문이 취소된 의뢰는 지울 수 있다', async () => {
    lockAs(locked({ ctId: 501, orderedQuoteId: 70n, state: 'canceled' }));
    expect((await remove([7])).json<Body>().data).toMatchObject({ deletedCount: 1, skipped: [] });
  });

  it('파트의 Case 에 발주가 있는 의뢰는 건너뛴다 — 발주서가 상위 주문을 잃지 않게 (docs §13.6)', async () => {
    const parts = [{ kind: 'pcb', refId: 900n }];
    db.spSmtPart.findMany.mockResolvedValue(parts);
    partsHavePo.mockResolvedValue(true);
    const res = await remove([7]);
    expect(res.json<Body>().data).toMatchObject({ deletedCount: 0, skipped: [{ id: 7, orderId: 'O-1', reason: 'in_fulfillment' }] });
    expect(partsHavePo).toHaveBeenCalledWith(parts);
    expect(discardCases).not.toHaveBeenCalled();
    expect(db.spSmtOrder.deleteMany).not.toHaveBeenCalled();
    expect(releaseCart).not.toHaveBeenCalled();
  });

  it('발주가 없는 파트의 진행 건은 의뢰를 지운 뒤에 지운다 — 파트는 견적서를 받을 때 생긴다 (docs §13.8)', async () => {
    const parts = [{ kind: 'pcb', refId: 900n }, { kind: 'parts', refId: 901n }];
    db.spSmtPart.findMany.mockResolvedValue(parts);
    const res = await remove([7]);
    expect(res.json<Body>().data).toMatchObject({ deletedCount: 1, skipped: [] });
    expect(discardCases).toHaveBeenCalledExactlyOnceWith(parts, expect.anything());
    expect(db.spSmtOrder.deleteMany.mock.invocationCallOrder[0] ?? -1).toBeLessThan(discardCases.mock.invocationCallOrder[0] ?? -1);
  });

  it('이미 없는 주문은 건너뛰고 나머지는 지운다 — 전체를 되돌리지 않는다', async () => {
    const tx = db as unknown as Prisma.TransactionClient;
    changeCart.mockImplementation(async (key, work) => ({
      paying: false,
      value: await work(tx, 'id' in key && key.id === 8n ? locked({ id: 8n, orderId: 'O-2' }) : null),
    }));
    const res = await remove([9, 8]);
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({
      requestedCount: 2,
      deletedCount: 1,
      retainedCount: 1,
      deletedIds: [8],
      skipped: [{ id: 9, orderId: null, reason: 'not_found' }],
    });
    expect(db.spSmtOrder.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.spSmtOrder.deleteMany).toHaveBeenCalledWith({ where: { id: 8n } });
  });

  it('같은 번호를 여러 번 보내도 한 번만 처리한다', async () => {
    const res = await remove([7, 7, 7]);
    expect(res.json<Body>().data).toMatchObject({ requestedCount: 1, deletedCount: 1 });
    expect(changeCart).toHaveBeenCalledTimes(1);
  });

  it('파일서버 삭제가 실패해도 DB 삭제는 그대로 성공한다', async () => {
    removeStored.mockRejectedValue(new Error('file server down'));
    const res = await remove([7]);
    expect(res.statusCode).toBe(200);
    expect(res.json<Body>().data).toMatchObject({ deletedCount: 1, fileCount: 2 });
  });

  it('파일이 없는 주문(가져온 견적)도 지운다', async () => {
    db.spFile.findMany.mockResolvedValue([]);
    db.spFile.deleteMany.mockResolvedValue({ count: 0 });
    const res = await remove([7]);
    expect(res.json<Body>().data).toMatchObject({ deletedCount: 1, fileCount: 0 });
    expect(removeStored).not.toHaveBeenCalled();
  });

  it('본문이 틀리면 400 — 빈 목록 · 100건 초과 · 숫자 아님, 아무것도 조회하지 않는다', async () => {
    expect((await remove([])).statusCode).toBe(400);
    expect((await remove(Array.from({ length: 101 }, (_, i) => i + 1))).statusCode).toBe(400);
    expect((await call('POST', '/smt/orders/delete', { body: { ids: ['x'] } })).statusCode).toBe(400);
    expect((await call('POST', '/smt/orders/delete', { body: {} })).statusCode).toBe(400);
    expect(changeCart).not.toHaveBeenCalled();
  });
});
