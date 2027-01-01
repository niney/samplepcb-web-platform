import { z } from 'zod';
import type { FastifyBaseLogger, FastifyReply } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Prisma, SpSmtOrder, SpSmtReview } from '@prisma/client';
import {
  AdminSmtAssemblyBody,
  AdminSmtAssemblyResponse,
  AdminSmtSuppliedBody,
  AdminSmtLinkStatusResponse,
  AdminSmtOrderDeleteBody,
  AdminSmtOrderDeleteResponse,
  AdminSmtOrderListQuery,
  AdminSmtOrderListResponse,
  AdminSmtPartCreateBody,
  AdminSmtBomBuildResponse,
  AdminSmtPartCreateResponse,
  AdminSmtPartKeepBody,
  AdminSmtPaymentListQuery,
  AdminSmtBadgeCountsResponse,
  AdminSmtPaymentListResponse,
  AdminSmtPullBody,
  AdminSmtPullConflict,
  AdminSmtLogiBoardQuery,
  AdminSmtLogiBoardResponse,
  AdminSmtLogiDetailResponse,
  AdminSmtPoBoardQuery,
  AdminSmtPoBoardResponse,
  AdminSmtPoDetailResponse,
  AdminSmtQueueListQuery,
  AdminSmtQueueListResponse,
  AdminSmtPullResponse,
  AdminSmtQuoteDetailResponse,
  AdminSmtReceiveLogQuery,
  AdminSmtReceiveLogResponse,
  AdminSmtReviewBody,
  AdminSmtReviewResponse,
  AdminSmtStaffViewBody,
  AdminSmtStaffViewResponse,
  AdminSmtBomInspectionBody,
  AdminSmtInspectionsResponse,
  AdminSmtPcbaInspectionBody,
  AdminSmtWorkCheckBody,
  AdminSmtWorkOrderResponse,
  AdminSmtWorkPlanBody,
  ApiError,
  SMT_ASSEMBLY_ERROR_LABELS,
  SMT_SUPPLIED_ERROR_LABELS,
  SMT_ORDER_LOCKED,
  SMT_ORDER_LOCKED_MESSAGE,
  SMT_ORDER_PAYING,
  SMT_ORDER_PAYING_MESSAGE,
  SMT_REVIEW_CHANGED,
  SMT_REVIEW_CHANGED_MESSAGE,
  SMT_PART_BLOCK_LABELS,
  SMT_PART_KEEP_ERRORS,
  SMT_PART_KIND_LABELS,
  SMT_INSPECTION_ERROR_LABELS,
  SMT_INSPECTION_KINDS,
  SMT_WORK_CHECK_ERROR_LABELS,
  SmartsmtSheetTotals,
  applySmartsmtTrackAmounts,
  computeSmartsmtSheet,
  confirmedPartsCase,
  smartsmtPartsGap,
  smartsmtPartsGapText,
  smartsmtStencilTwice,
  smartsmtStencilTwiceText,
  smartsmtPartsQtyMismatch,
  smtSetMismatchText,
  smtStaleParts,
  smtStaleText,
  pickSmartsmtSheetEdits,
  readSmartsmtPartLineEdits,
  readSmartsmtSheetInput,
} from '@sp/api-contract';
import type {
  SmartsmtReceiveResult,
  AdminSmtOrderType,
  AdminSmtQuoteFileType,
  AdminSmtQuoteSummaryType,
  AdminSmtReviewType,
  AdminSmtShopOrderType,
  SmartsmtPartsCaseType,
  SmartsmtPcbSpecEditType,
  SmtPartKind,
} from '@sp/api-contract';
import { openFromFileServer } from '../lib/file-server';
import { eqFigureContentType } from '../lib/pcb-eq-items';
import { getMembersByIds } from '../lib/g5-db';
import { prisma } from '../lib/prisma';
import { SMARTSMT_FILE_REF_TYPE, SMARTSMT_FILE_SERVICE_TYPE } from '../lib/smartsmt';
import { loadSmtAssembly, moveSmtAssembly, recordSmtSupplied } from '../lib/smartsmt-assembly';
import { deleteSmartsmtOrders } from '../lib/smartsmt-delete';
import { readSmtRecipient, readSmtSupplier } from '../lib/smartsmt-parties';
import { getSmtBomBuild, startSmtBomBuild } from '../lib/smartsmt-bom-build';
import { smartsmtStaffViewUrl } from '../lib/smartsmt-open';
import { createSmtPart, keepSmtParts, loadSmtParts, settleSmtParts } from '../lib/smartsmt-parts';
import { loadSmtPartsOfCase, smtPartLineRefs } from '../lib/smartsmt-part-selections';
import { readSmtPartsBom } from '../lib/smartsmt-parts-bom';
import { smtSetsOfQuote } from '../lib/smartsmt-quote-sets';
import { confirmedPcbSpecEdits, loadSmtPcbSpecEdits } from '../lib/smartsmt-pcb-spec';
import { loadSmtOrderTracks, loadSmtTrackPrices, smtCasesStamp, smtTrackAmountsOf, smtTrackLineAmountsOf } from '../lib/smartsmt-pricing';
import { SMT_PAYMENT_TAB_FILTERS, countSmtPayments, loadSmtPaymentItems } from '../lib/smartsmt-payments';
import { pullSmartsmtQuote, smartsmtBaseUrl, smartsmtTimeoutMs } from '../lib/smartsmt-pull';
import { fillSmartsmtPulledQuote } from '../lib/smartsmt-replay';
import { countSmtQueue, loadSmtQueueItems, matchesSmtQueueSearch, smtQueueTabItems } from '../lib/smartsmt-queue';
import { SMT_ORDER_TAB_WHERE } from '../lib/smartsmt-order-tabs';
import { buildSmtConfirmedEnvelope, liveSmtOrderRequest, readFrozenEnvelope, smtOrderTitle } from '../lib/smartsmt-orders';
import { countSmtLogiBoard, isSmtLogiInTab, loadSmtLogiBoard, matchesSmtLogiSearch } from '../lib/smartsmt-logistics-board';
import { countSmtPoBoard, isSmtPoInTab, loadSmtPoBoard, matchesSmtPoSearch } from '../lib/smartsmt-po-board';
import { loadSmtPoDetail } from '../lib/smartsmt-po-detail';
import {
  SMT_SUPPLY_SELECT,
  needsSuppliedPartLines,
  orderedSmtProcesses,
  smtSupplyModes,
  suppliedPartLinesFor,
  suppliedPartLinesOf,
} from '../lib/smartsmt-supplied';
import type { SmtOrderRequestRef } from '../lib/smartsmt-orders';
import { loadSmtBadgeCounts } from '../lib/smartsmt-badges';
import { changeSmtReview, isSmtOrderedQuote, loadSmtShopOrders, smtCurrentQuoteOf, smtShopLinkOf } from '../lib/smartsmt-shop-order';
import type { SmtOrderCartRef } from '../lib/smartsmt-shop-order';
import { smartsmtSecret } from '../lib/smartsmt-token';
import {
  addSmtInspectionPhoto,
  getSmtInspectionPhoto,
  issueSmtInspection,
  loadSmtInspectionStates,
  loadSmtInspections,
  removeSmtInspectionPhoto,
  reopenSmtInspection,
  saveSmtInspection,
} from '../lib/smartsmt-inspection';
import type { SmtInspectionResult } from '../lib/smartsmt-inspection';
import { loadSmtWorkOrder, recordSmtWorkChecks, setSmtWorkPlan } from '../lib/smartsmt-work-check';
import { collectMultipart } from '../lib/market';
import type { SmtWorkCheckResult } from '../lib/smartsmt-work-check';
import { loadSmtWorkProgress } from '../lib/smartsmt-work-order';

// ── /api/admin/smt — SmartSMT 모듈의 관리자 API (docs/SMARTSMT_INTEGRATION.md §4.5) ──────────
// 전 라우트 requireAdmin. 견적관리 목록 · 주문 삭제 · 견적 상세 · 동봉 파일 내려받기 · 견적서 가져오기 · 수신 기록 · 연동 상태 ·
// 주문 · 결제 큐(§13).
//
// 여기서 내보내는 견적서(envelope)는 **관리자 전용**이다 — labor_charge · user_edits 처럼 고객에게 보이면 안 되는
// 값이 들어 있다. 고객 화면을 붙일 때는 이 응답을 재사용하지 말고 고객용 응답을 따로 만든다.

const IdParams = z.object({ id: z.coerce.bigint() });

// 목록·이력은 견적서 본문(envelope, MEDIUMTEXT)을 읽지 않는다 — 뽑아 올린 열만.
const QUOTE_SUMMARY_SELECT = {
  id: true,
  quoteId: true,
  source: true,
  madeAt: true,
  receivedAt: true,
  currency: true,
  strategy: true,
  quoteStatus: true,
  quantity: true,
  smtTotal: true,
  finalTotal: true,
  smtEstimatedTotal: true,
  finalEstimatedTotal: true,
  blockedBy: true,
  review: { select: { status: true, total: true, confirmedAt: true, updatedAt: true } },
} satisfies Prisma.SpSmtQuoteSelect;
type QuoteSummaryRow = Prisma.SpSmtQuoteGetPayload<{ select: typeof QUOTE_SUMMARY_SELECT }>;
// 견적관리 목록(§15)이 더 보는 열 — 의뢰 이름(파일 이름) · 조달 방식 · 희망 납기.
const QUOTE_LIST_SELECT = {
  ...QUOTE_SUMMARY_SELECT,
  files: true,
  ...SMT_SUPPLY_SELECT,
  suppliedPartLines: true,
  dueOn: true,
} satisfies Prisma.SpSmtQuoteSelect;

const toNumber = (value: Prisma.Decimal | null): number | null => (value === null ? null : value.toNumber());
const toStrings = (value: Prisma.JsonValue | null): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const toQuoteSummary = (row: QuoteSummaryRow, order: SmtOrderRequestRef): AdminSmtQuoteSummaryType => ({
  id: Number(row.id),
  quoteId: row.quoteId,
  source: row.source,
  madeAt: row.madeAt?.toISOString() ?? null,
  receivedAt: row.receivedAt.toISOString(),
  currency: row.currency,
  strategy: row.strategy,
  quoteStatus: row.quoteStatus,
  quantity: row.quantity,
  smtTotal: toNumber(row.smtTotal),
  finalTotal: toNumber(row.finalTotal),
  smtEstimatedTotal: toNumber(row.smtEstimatedTotal),
  finalEstimatedTotal: toNumber(row.finalEstimatedTotal),
  blockedBy: toStrings(row.blockedBy),
  reviewStatus: row.review?.status ?? null,
  reviewTotal: row.review === null ? null : row.review.total.toNumber(),
  orderRequestedAt: liveSmtOrderRequest(order, row)?.toISOString() ?? null,
});

const toAmounts = (value: Prisma.JsonValue): Record<string, number> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
    : {};

/** 저장된 확정 한 벌. 계산 결과를 읽지 못하면(모양이 바뀜) 없는 것으로 본다 — 화면은 SmartSMT 금액에서 다시 시작한다. */
const toReview = (row: SpSmtReview | null): AdminSmtReviewType | null => {
  if (row === null) return null;
  const totals = SmartsmtSheetTotals.safeParse(row.totals);
  if (!totals.success) return null;
  return {
    status: row.status === 'confirmed' ? 'confirmed' : 'draft',
    lineAmounts: toAmounts(row.lineAmounts),
    blockAmounts: toAmounts(row.blockAmounts),
    partLines: readSmartsmtPartLineEdits(row.partLines),
    customerNote: row.customerNote ?? '',
    totals: totals.data,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
  };
};

const toOrder = (row: SpSmtOrder, members: ReadonlySet<string> | null): AdminSmtOrderType => ({
  id: Number(row.id),
  orderId: row.orderId,
  ownerMbId: row.ownerMbId,
  ownerName: row.ownerName,
  // 아이디가 오지 않았거나 회원 조회를 못 했으면 "모름"(null)으로 둔다 — 아니라고 단정하지 않는다.
  ownerIsMember: row.ownerMbId === null || members === null ? null : members.has(row.ownerMbId),
  quoteCount: row.quoteCount,
  firstReceivedAt: row.firstReceivedAt.toISOString(),
  lastReceivedAt: row.lastReceivedAt.toISOString(),
});

/** 견적서의 owner_mb_id 가 우리 회원인지 한 번에 대조한다. 회원 DB 조회가 실패해도 화면은 뜬다(null = 모름). */
async function existingMemberIds(mbIds: (string | null)[], log: FastifyBaseLogger): Promise<Set<string> | null> {
  const ids = mbIds.filter((id): id is string => id !== null && id !== '');
  if (ids.length === 0) return new Set();
  try {
    return new Set((await getMembersByIds(ids)).keys());
  } catch (err) {
    log.warn({ err }, 'smartsmt: 회원 대조 실패');
    return null;
  }
}

/**
 * 의뢰들의 영카트 주문 상태(§13). 카트(영카트 DB)를 읽지 못해도 화면은 뜨게 null 을 준다 —
 * 잠금은 저장 · 삭제 때 서버가 다시 확인한다.
 */
async function shopOrdersOf(
  orders: readonly SmtOrderCartRef[],
  log: FastifyBaseLogger,
): Promise<Map<bigint, AdminSmtShopOrderType> | null> {
  try {
    return await loadSmtShopOrders(orders);
  } catch (err) {
    log.warn({ err }, 'smartsmt: 주문 상태를 읽지 못했습니다');
    return null;
  }
}

const ORDER_CART_SELECT = { id: true, ctId: true, orderedQuoteId: true } satisfies Prisma.SpSmtOrderSelect;

/** 이 견적으로 주문됐는가 — 그러면 확정을 고칠 수 없다(§13). 주문된 의뢰라도 주문한 견적이 아니면(이력의 옛 견적) 아니다. */
const isOrderedQuoteNow = async (quote: { id: bigint; order: SmtOrderCartRef }): Promise<boolean> =>
  quote.order.ctId !== null && isSmtOrderedQuote(quote.order, quote.id) && (await smtShopLinkOf(quote.order))?.state === 'ordered';

/** 확정을 바꾸지 못한 까닭의 응답 — 이미 주문됐다 · 고객이 결제하는 중이다 · 확정하는 사이 의뢰가 바뀌었다(§29.10). */
const REVIEW_REFUSALS = {
  ORDERED: { error: SMT_ORDER_LOCKED, message: SMT_ORDER_LOCKED_MESSAGE },
  PAYING: { error: SMT_ORDER_PAYING, message: SMT_ORDER_PAYING_MESSAGE },
  CHANGED: { error: SMT_REVIEW_CHANGED, message: SMT_REVIEW_CHANGED_MESSAGE },
} as const;

// 견적관리의 탭 조건 — SMT 메뉴 배지와 같이 쓴다(lib/smartsmt-order-tabs.ts).
const TAB_WHERE = SMT_ORDER_TAB_WHERE;

/** sp_smt_quote.files(대조 결과)에 저장된 파일 행을 이어 붙인다 — 파일 행이 있으면 내려받을 수 있다. */
function toQuoteFiles(
  checks: Prisma.JsonValue | null,
  stored: readonly { id: bigint; slot: string | null }[],
): AdminSmtQuoteFileType[] {
  if (!Array.isArray(checks)) return [];
  return checks.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return [];
    const { part, name, bytes, sha256, check } = entry;
    if (typeof part !== 'string') return [];
    const file = stored.find((row) => row.slot === part);
    return [{
      part,
      name: typeof name === 'string' ? name : null,
      bytes: typeof bytes === 'number' ? bytes : null,
      sha256: typeof sha256 === 'string' ? sha256 : null,
      check: typeof check === 'string' ? check : 'missing',
      fileId: file === undefined ? null : Number(file.id),
    }];
  });
}

const workCheckError = ({ error }: Extract<SmtWorkCheckResult, { ok: false }>): { error: string; message: string } => ({
  error,
  message: SMT_WORK_CHECK_ERROR_LABELS[error],
});

/** 검사성적서의 답 — 없는 의뢰 · 사진은 404, 나머지 거절은 409(발급 점검에 걸리면 까닭을 줄마다 적는다). */
function sendInspection(reply: FastifyReply, result: SmtInspectionResult) {
  if (result.ok) return { result: true as const, data: result.inspections };
  const message = result.message ?? SMT_INSPECTION_ERROR_LABELS[result.error];
  return result.error === 'NOT_FOUND' ? reply.notFound(message) : reply.status(409).send({ error: result.error, message });
}

export const adminSmtRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.requireAdmin);

  // 견적관리 목록(§15) — 주문 단위 한 줄(마지막에 받은 견적 기준). 견적번호는 지난 견적의 것으로도 찾는다(다시 보내면 번호가 바뀐다).
  fastify.get(
    '/smt/orders',
    { schema: { querystring: AdminSmtOrderListQuery, response: { 200: AdminSmtOrderListResponse } } },
    async (request) => {
      const q = request.query;
      const where: Prisma.SpSmtOrderWhereInput = {
        ...TAB_WHERE[q.tab],
        ...(q.search === undefined
          ? {}
          : {
              OR: [
                { quotes: { some: { quoteId: { contains: q.search } } } },
                { title: { contains: q.search } },
                { orderId: { contains: q.search } },
                { ownerMbId: { contains: q.search } },
                { ownerName: { contains: q.search } },
              ],
            }),
      };
      const [rows, total, all, unsent, sent] = await Promise.all([
        prisma.spSmtOrder.findMany({
          where,
          include: { latestQuote: { select: QUOTE_LIST_SELECT } },
          orderBy: [{ lastReceivedAt: 'desc' }, { id: 'desc' }],
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        prisma.spSmtOrder.count({ where }),
        prisma.spSmtOrder.count(),
        prisma.spSmtOrder.count({ where: TAB_WHERE.unsent }),
        prisma.spSmtOrder.count({ where: TAB_WHERE.sent }),
      ]);
      const shopOrders = await shopOrdersOf(rows, request.log);
      // 세트 수는 아직 주문되지 않은 의뢰만 견준다(§29) — 담기만 했거나 취소한 의뢰는 주문된 것이 아니다. 주문 상태를 읽지 못했으면 담은 표시로 본다.
      const isOrdered = (row: SmtOrderCartRef): boolean =>
        shopOrders === null ? row.orderedQuoteId !== null : shopOrders.get(row.id)?.state === 'ordered';
      const [members, tracks, supply] = await Promise.all([
        existingMemberIds(rows.map((row) => row.ownerMbId), request.log),
        loadSmtOrderTracks(
          await Promise.all(
            rows.flatMap((row) =>
              row.latestQuote === null
                ? []
                : [row.latestQuote].map(async (latest) => ({ id: row.id, processes: orderedSmtProcesses(latest), sets: isOrdered(row) ? null : await smtSetsOfQuote(latest) })),
            ),
          ),
        ),
        Promise.all(
          rows.map(async ({ latestQuote }) =>
            latestQuote === null
              ? []
              : smtSupplyModes(
                  orderedSmtProcesses(latestQuote),
                  needsSuppliedPartLines(orderedSmtProcesses(latestQuote)) ? await suppliedPartLinesFor(latestQuote) : 0,
                  latestQuote.metalMaskSupply,
                ),
          ),
        ),
      ]);
      return {
        result: true as const,
        data: {
          items: rows.map((row, index) => ({
            ...toOrder(row, members),
            title: smtOrderTitle(row.title, row.latestQuote?.files ?? null, row.orderId),
            latest: row.latestQuote === null ? null : toQuoteSummary(row.latestQuote, row),
            dueOn: row.latestQuote?.dueOn ?? null,
            supply: supply[index] ?? [],
            tracks: tracks.get(row.id) ?? [],
            shopOrder: shopOrders?.get(row.id) ?? null,
          })),
          total,
          page: q.page,
          pageSize: q.pageSize,
          counts: { all, unsent, sent },
        },
      };
    },
  );

  // 주문 삭제(하드) — 주문 + 견적 · 확정 · 동봉 파일을 통째로 지운다. 확정한 주문도 막지 않는다(화면이 안내한다).
  // 일부만 지워질 수 있다: 이미 없는 주문 · 삭제 금지 주문은 건너뛰고 나머지를 지운 뒤 건수로 알린다.
  fastify.post(
    '/smt/orders/delete',
    { schema: { body: AdminSmtOrderDeleteBody, response: { 200: AdminSmtOrderDeleteResponse } } },
    async (request) => ({
      result: true as const,
      data: await deleteSmartsmtOrders(request.body.ids.map(BigInt), request.user.mbId, request.log),
    }),
  );

  // 고객 화면 보기(§27.5) — 고객이 본 smteyes 화면을 보기 전용으로 여는 주소. 누를 때마다 한 번만 쓰는 2분짜리 주소를 새로 만든다.
  // 고객의 자료를 여는 일이라 누가 어느 의뢰를 열었는지 남긴다. 주소(토큰)는 남기지 않는다.
  fastify.post(
    '/smt/orders/:id/staff-view',
    {
      schema: {
        params: IdParams,
        body: AdminSmtStaffViewBody,
        response: { 200: AdminSmtStaffViewResponse, 404: ApiError, 409: ApiError, 503: ApiError },
      },
    },
    async (request, reply) => {
      const order = await prisma.spSmtOrder.findUnique({
        where: { id: request.params.id },
        select: { orderId: true, ownerMbId: true },
      });
      if (order === null) return reply.notFound('의뢰를 찾을 수 없습니다');
      const owner = order.ownerMbId ?? '';
      if (owner === '') {
        return reply.status(409).send({ error: 'NO_OWNER', message: '의뢰한 회원을 알 수 없어 고객 화면을 열 수 없습니다' });
      }
      const { view } = request.body;
      const url = smartsmtStaffViewUrl({
        orderId: order.orderId,
        owner,
        view,
        staff: { mbId: request.user.mbId, name: request.user.mbNick },
      });
      if (url === null) {
        return reply.status(503).send({ error: 'SMARTSMT_NOT_CONFIGURED', message: 'SmartSMT 주소 또는 공유 비밀이 설정되지 않았습니다' });
      }
      request.log.info({ orderId: order.orderId, view, by: request.user.mbId }, 'smartsmt: 고객 화면 보기(보기 전용) 주소를 만들었습니다');
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: { url } };
    },
  );

  // 이행 파트의 Case 만들기(§13.6) — PCB · 메탈마스크는 PCB 프로젝트(견적 대기), 부품은 BOM 견적의 복제본.
  // 결제된 의뢰에서, 시킨 공정에 한해, 한 번만 된다. 못 만들면 이유를 409 로 알린다.
  fastify.post(
    '/smt/orders/:id/parts',
    {
      schema: {
        params: IdParams,
        body: AdminSmtPartCreateBody,
        response: { 200: AdminSmtPartCreateResponse, 404: ApiError, 409: ApiError, 502: ApiError },
      },
    },
    async (request, reply) => {
      const result = await createSmtPart(request.params.id, request.body.kind, request.user.mbId, request.log, {
        recreate: request.body.recreate === true,
        seen: request.body.seen ?? null,
      });
      if (result.ok) return { result: true as const, data: { part: result.part } };
      if (result.error === 'NOT_FOUND') return reply.notFound('의뢰를 찾을 수 없습니다');
      if (result.error === 'FILE_COPY_FAILED') {
        return reply.status(502).send({ error: result.error, message: '제조 파일의 사본을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.' });
      }
      return reply.status(409).send({ error: result.error, message: SMT_PART_BLOCK_LABELS[result.error] });
    },
  );

  // [지금 부품 유지](§34) — 새 견적에서 부품만 바뀌었을 때, 부품 진행 건을 협력사 견적 · 확정가째 그대로 두고 새 견적에 잇는다.
  fastify.post(
    '/smt/orders/:id/parts/keep',
    { schema: { params: IdParams, body: AdminSmtPartKeepBody, response: { 200: AdminSmtPartCreateResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await keepSmtParts(request.params.id, request.body.seen, request.user.mbId, request.log);
      if (result.ok) return { result: true as const, data: { part: result.part } };
      if (result.error === 'NOT_FOUND') return reply.notFound('의뢰를 찾을 수 없습니다');
      return reply.status(409).send({ error: result.error, message: SMT_PART_KEEP_ERRORS[result.error] });
    },
  );

  // 부품 견적(BOM) 만들기 — 로컬 개발 전용(§13.18). 다른 환경의 SmartSMT 에서 받은 견적서는 부품 견적 번호가 그 환경의 것이라
  // 이 환경에 없다 — 붙어 있는 BOM 파일로 이 환경의 BOM 견적을 만들어 부품 파트에 잇는다. 뒤에서 돌고, 화면이 GET 으로 지켜본다.
  // 되받을 환경이 설정되지 않은 곳(운영 · 개발 서버)에서는 늘 unavailable 이고 POST 도 아무것도 하지 않는다.
  fastify.get(
    '/smt/orders/:id/bom-build',
    { schema: { params: IdParams, response: { 200: AdminSmtBomBuildResponse, 404: ApiError } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const data = await getSmtBomBuild(request.params.id);
      if (data === null) return reply.notFound('의뢰를 찾을 수 없습니다');
      return { result: true as const, data };
    },
  );
  fastify.post(
    '/smt/orders/:id/bom-build',
    { schema: { params: IdParams, response: { 200: AdminSmtBomBuildResponse, 404: ApiError } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      // 이 서버의 /api/svc 를 부른다 — SmartSMT 가 부품 견적을 만들 때 부르는 그 주소다.
      const selfBase = `http://127.0.0.1:${String(process.env.PORT ?? 3333)}`;
      const started = await startSmtBomBuild(request.params.id, request.user.mbId, request.log, { selfBase });
      if (started === null) return reply.notFound('의뢰를 찾을 수 없습니다');
      return { result: true as const, data: started.status };
    },
  );

  // SMT 생산 단계(§13.7 · §23) — 한 칸씩 올리고 내린다. 시작(키팅)은 자재가 모두 입고된 뒤(또는 사유를 적은 강제 시작).
  // 고객 배송은 여기서 하지 않는다 — 검사를 마친 뒤 통합 주문의 PATCH /api/admin/orders/:odId/force-status '배송'.
  fastify.post(
    '/smt/orders/:id/assembly',
    {
      schema: {
        params: IdParams,
        body: AdminSmtAssemblyBody,
        response: { 200: AdminSmtAssemblyResponse, 404: ApiError, 409: ApiError },
      },
    },
    async (request, reply) => {
      const result = await moveSmtAssembly(request.params.id, request.body, request.user.mbId, request.log);
      if (result.ok) return { result: true as const, data: { assembly: result.assembly } };
      if (result.error === 'NOT_FOUND') return reply.notFound(SMT_ASSEMBLY_ERROR_LABELS.NOT_FOUND);
      return reply.status(409).send({ error: result.error, message: SMT_ASSEMBLY_ERROR_LABELS[result.error] });
    },
  );

  // 사급 자재 입고(§13.13) — 고객이 보낸 PCB · 메탈마스크 · 부품이 들어왔는지 적는다(입고 확인 · 받지 않음 · 되돌리기).
  // 조립 시작 게이트가 이 기록을 함께 본다. 응답은 조립 카드다.
  fastify.post(
    '/smt/orders/:id/supplied',
    {
      schema: {
        params: IdParams,
        body: AdminSmtSuppliedBody,
        response: { 200: AdminSmtAssemblyResponse, 404: ApiError, 409: ApiError },
      },
    },
    async (request, reply) => {
      const result = await recordSmtSupplied(request.params.id, request.body, request.user.mbId, request.log);
      if (result.ok) return { result: true as const, data: { assembly: result.assembly } };
      if (result.error === 'NOT_FOUND') return reply.notFound(SMT_SUPPLIED_ERROR_LABELS.NOT_FOUND);
      return reply.status(409).send({ error: result.error, message: SMT_SUPPLIED_ERROR_LABELS[result.error] });
    },
  );

  // 작업지시서(§23.6) — 자재 검수. 줄마다 확인하고, 모두 확인해야 키팅으로 넘어간다(게이트는 moveSmtAssembly).
  fastify.get(
    '/smt/orders/:id/work-order',
    { schema: { params: IdParams, response: { 200: AdminSmtWorkOrderResponse, 404: ApiError } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const data = await loadSmtWorkOrder(request.params.id);
      if (data === null) return reply.notFound('작업지시서가 없는 의뢰입니다 — 결제된, 조립을 시킨 의뢰에만 있습니다');
      return { result: true as const, data };
    },
  );
  fastify.post(
    '/smt/orders/:id/work-order/checks',
    { schema: { params: IdParams, body: AdminSmtWorkCheckBody, response: { 200: AdminSmtWorkOrderResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await recordSmtWorkChecks(request.params.id, request.body, request.user.mbId, request.log);
      if (result.ok) return { result: true as const, data: result.workOrder };
      return result.error === 'NOT_FOUND' ? reply.notFound(SMT_WORK_CHECK_ERROR_LABELS.NOT_FOUND) : reply.status(409).send(workCheckError(result));
    },
  );
  fastify.put(
    '/smt/orders/:id/work-order/plan',
    { schema: { params: IdParams, body: AdminSmtWorkPlanBody, response: { 200: AdminSmtWorkOrderResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await setSmtWorkPlan(request.params.id, request.body.plannedOn, request.user.mbId, request.log);
      if (result.ok) return { result: true as const, data: result.workOrder };
      return result.error === 'NOT_FOUND' ? reply.notFound(SMT_WORK_CHECK_ERROR_LABELS.NOT_FOUND) : reply.status(409).send(workCheckError(result));
    },
  );

  // 검사성적서(§26) — PCBA · BOM 두 장. 채울 수 있는 칸은 채워서 주고, 담당자가 넣은 값을 임시 저장하거나 발급한다.
  const InspectionParams = IdParams.extend({ kind: z.enum(SMT_INSPECTION_KINDS) });
  const InspectionPhotoParams = InspectionParams.extend({ fileId: z.coerce.bigint() });
  const inspectionReplies = { 200: AdminSmtInspectionsResponse, 404: ApiError, 409: ApiError };
  fastify.get(
    '/smt/orders/:id/inspections',
    { schema: { params: IdParams, response: { 200: AdminSmtInspectionsResponse, 404: ApiError } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const data = await loadSmtInspections(request.params.id, request.log);
      if (data === null) return reply.notFound(SMT_INSPECTION_ERROR_LABELS.NOT_AVAILABLE);
      return { result: true as const, data };
    },
  );
  fastify.put(
    '/smt/orders/:id/inspections/pcba',
    { schema: { params: IdParams, body: AdminSmtPcbaInspectionBody, response: inspectionReplies } },
    async (request, reply) => sendInspection(reply, await saveSmtInspection(request.params.id, { kind: 'pcba', body: request.body }, request.user.mbId, request.log)),
  );
  fastify.put(
    '/smt/orders/:id/inspections/bom',
    { schema: { params: IdParams, body: AdminSmtBomInspectionBody, response: inspectionReplies } },
    async (request, reply) => sendInspection(reply, await saveSmtInspection(request.params.id, { kind: 'bom', body: request.body }, request.user.mbId, request.log)),
  );
  fastify.post(
    '/smt/orders/:id/inspections/pcba/issue',
    { schema: { params: IdParams, body: AdminSmtPcbaInspectionBody, response: inspectionReplies } },
    async (request, reply) => sendInspection(reply, await issueSmtInspection(request.params.id, { kind: 'pcba', body: request.body }, request.user.mbId, request.log)),
  );
  fastify.post(
    '/smt/orders/:id/inspections/bom/issue',
    { schema: { params: IdParams, body: AdminSmtBomInspectionBody, response: inspectionReplies } },
    async (request, reply) => sendInspection(reply, await issueSmtInspection(request.params.id, { kind: 'bom', body: request.body }, request.user.mbId, request.log)),
  );
  fastify.post(
    '/smt/orders/:id/inspections/:kind/reopen',
    { schema: { params: InspectionParams, response: inspectionReplies } },
    async (request, reply) => sendInspection(reply, await reopenSmtInspection(request.params.id, request.params.kind, request.user.mbId, request.log)),
  );
  // 사진 — multipart(파일 하나). 설명은 성적서를 저장할 때 함께 적는다.
  fastify.post(
    '/smt/orders/:id/inspections/:kind/photos',
    { schema: { params: InspectionParams, response: { ...inspectionReplies, 400: ApiError } } },
    async (request, reply) => {
      const { files } = await collectMultipart(request);
      const [file] = files;
      if (file === undefined) return reply.status(400).send({ error: 'BAD_FILE', message: SMT_INSPECTION_ERROR_LABELS.BAD_FILE });
      return sendInspection(reply, await addSmtInspectionPhoto(request.params.id, request.params.kind, file, request.user.mbId, request.log));
    },
  );
  fastify.delete(
    '/smt/orders/:id/inspections/:kind/photos/:fileId',
    { schema: { params: InspectionPhotoParams, response: inspectionReplies } },
    async (request, reply) => sendInspection(reply, await removeSmtInspectionPhoto(request.params.id, request.params.kind, request.params.fileId, request.log)),
  );
  fastify.get('/smt/orders/:id/inspections/:kind/photos/:fileId', { schema: { params: InspectionPhotoParams } }, async (request, reply) => {
    const photo = await getSmtInspectionPhoto(request.params.id, request.params.kind, request.params.fileId);
    const downloaded = photo === null ? null : await openFromFileServer(photo.pathToken);
    if (photo === null || downloaded === null) return reply.notFound('사진을 찾을 수 없습니다');
    return reply
      .header('content-type', eqFigureContentType(photo.originFileName))
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(photo.originFileName)}`)
      .header('cache-control', 'private, max-age=300')
      .send(downloaded.stream);
  });

  // 생산 · 납품 목록(§13.9 · §23) — 결제된 의뢰를 할 차례로 가른다. 규모가 작아 전체를 파생한 뒤 메모리에서 쪽을 나눈다. 건수는 검색어를 건 뒤에 센다.
  fastify.get(
    '/smt/assembly-queue',
    { schema: { querystring: AdminSmtQueueListQuery, response: { 200: AdminSmtQueueListResponse } } },
    async (request, reply) => {
      const { page, pageSize, tab, q } = request.query;
      const all = (await loadSmtQueueItems()).filter((item) => matchesSmtQueueSearch(item, q));
      const filtered = smtQueueTabItems(all, tab);
      const shown = filtered.slice((page - 1) * pageSize, page * pageSize);
      // 자재 검수 칸의 줄에는 작업지시서를 어디까지 확인했는지 붙인다(§23.6) — 보이는 쪽만. 읽지 못해도 목록은 뜬다.
      const checks = await loadSmtWorkProgress(shown.filter((item) => item.bucket === 'check').map((item) => BigInt(item.orderRowId))).catch((err: unknown) => {
        request.log.warn({ err }, 'smartsmt: 작업지시서 확인을 읽지 못했습니다');
        return null;
      });
      const inspected = await loadSmtInspectionStates(shown.filter((item) => item.bucket === 'to_ship' && item.assembled).map((item) => BigInt(item.orderRowId))).catch((err: unknown) => {
        request.log.warn({ err }, 'smartsmt: 검사성적서 상태를 읽지 못했습니다');
        return null;
      });
      reply.header('cache-control', 'no-store');
      return {
        result: true as const,
        data: {
          items: shown.map((item) => ({
            ...item,
            workCheck: checks?.get(BigInt(item.orderRowId)) ?? null,
            // 보낼 수 있는, 조립을 시킨 줄에는 검사성적서를 냈는지 붙인다(§26) — 적은 것이 없으면 둘 다 「작성 전」이다.
            inspections: item.bucket === 'to_ship' && item.assembled ? (inspected?.get(BigInt(item.orderRowId)) ?? { pcba: 'none' as const, bom: 'none' as const }) : null,
          })),
          total: filtered.length,
          page,
          pageSize,
          counts: countSmtQueue(all),
        },
      };
    },
  );

  // 발주·EQ 「전체」(§20) — 결제된 의뢰마다 PCB · 부품 · 메탈마스크가 어디까지 왔는가. 건수는 검색어를 건 뒤에 센다.
  fastify.get(
    '/smt/po-board',
    { schema: { querystring: AdminSmtPoBoardQuery, response: { 200: AdminSmtPoBoardResponse } } },
    async (request, reply) => {
      const { page, pageSize, tab, q } = request.query;
      const found = (await loadSmtPoBoard()).filter((item) => matchesSmtPoSearch(item, q));
      const filtered = found.filter((item) => isSmtPoInTab(item, tab));
      reply.header('cache-control', 'no-store');
      return {
        result: true as const,
        data: {
          items: filtered.slice((page - 1) * pageSize, page * pageSize),
          total: filtered.length,
          page,
          pageSize,
          counts: countSmtPoBoard(found),
        },
      };
    },
  );

  // SMT 상세의 「발주·EQ」 탭(§21) — 그 묶음 하나와 발주서 · EQ 의 질문과 회신. 결제된 의뢰에만 있다.
  fastify.get(
    '/smt/orders/:id/po-detail',
    { schema: { params: IdParams, response: { 200: AdminSmtPoDetailResponse, 404: ApiError } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const data = await loadSmtPoDetail(Number(request.params.id));
      if (data === null) return reply.notFound('결제된 의뢰가 아닙니다');
      return { result: true as const, data };
    },
  );

  // 선적·입고 「전체」(§22) — 결제된 의뢰마다 자재가 들어왔는가. 건수는 검색어를 건 뒤에 센다.
  fastify.get(
    '/smt/logistics-board',
    { schema: { querystring: AdminSmtLogiBoardQuery, response: { 200: AdminSmtLogiBoardResponse } } },
    async (request, reply) => {
      const { page, pageSize, tab, q } = request.query;
      const found = (await loadSmtLogiBoard()).filter((item) => matchesSmtLogiSearch(item, q));
      const filtered = found.filter((item) => isSmtLogiInTab(item, tab));
      reply.header('cache-control', 'no-store');
      return {
        result: true as const,
        data: {
          items: filtered.slice((page - 1) * pageSize, page * pageSize),
          total: filtered.length,
          page,
          pageSize,
          counts: countSmtLogiBoard(found),
        },
      };
    },
  );

  // SMT 상세의 「선적·입고」 탭(§22) — 목록의 묶음 하나 그대로. 결제된 의뢰에만 있다.
  fastify.get(
    '/smt/orders/:id/logistics',
    { schema: { params: IdParams, response: { 200: AdminSmtLogiDetailResponse, 404: ApiError } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const data = (await loadSmtLogiBoard({ orderRowId: Number(request.params.id) })).at(0);
      if (data === undefined) return reply.notFound('결제된 의뢰가 아닙니다');
      return { result: true as const, data };
    },
  );

  // 메뉴 배지 · 단계 화면의 탭 건수(§13.20) — 지금 관리자 차례인 일을 화면마다 센다. 숫자는 각 목록 라우트와 같은 조건이다.
  fastify.get('/smt/badge-counts', { schema: { response: { 200: AdminSmtBadgeCountsResponse } } }, async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return { result: true as const, data: await loadSmtBadgeCounts() };
  });

  // 주문 · 결제 큐(§13) — SMT 의뢰가 담긴 영카트 주문. 입금확인은 통합 주문의 PATCH /api/admin/orders/status 를 쓴다.
  fastify.get(
    '/smt/order-payments',
    { schema: { querystring: AdminSmtPaymentListQuery, response: { 200: AdminSmtPaymentListResponse } } },
    async (request, reply) => {
      const { page, pageSize, tab } = request.query;
      const all = await loadSmtPaymentItems();
      const filtered = tab === 'all' ? all : all.filter(SMT_PAYMENT_TAB_FILTERS[tab]);
      reply.header('cache-control', 'no-store');
      return {
        result: true as const,
        data: {
          items: filtered.slice((page - 1) * pageSize, page * pageSize),
          total: filtered.length,
          page,
          pageSize,
          counts: countSmtPayments(all),
        },
      };
    },
  );

  // 견적 상세 — 견적서 전체 + 동봉 파일 + 같은 주문의 견적 이력. :id 는 sp_smt_quote 의 행 번호.
  fastify.get(
    '/smt/quotes/:id',
    { schema: { params: IdParams, response: { 200: AdminSmtQuoteDetailResponse } } },
    async (request, reply) => {
      const quote = await prisma.spSmtQuote.findUnique({
        where: { id: request.params.id },
        include: { order: true, review: true },
      });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');

      // 수신 · 공급자 — 견적서에 없는 통합 견적서 칸(smteyes 와 같은 규칙, lib/smartsmt-parties.ts).
      const [history, stored, members, recipient, supplier, shopOrders, parts, assembly] = await Promise.all([
        prisma.spSmtQuote.findMany({
          where: { orderRefId: quote.orderRefId },
          select: { ...QUOTE_SUMMARY_SELECT, envelopeVersion: true },
          orderBy: { id: 'desc' },
        }),
        prisma.spFile.findMany({
          where: { refType: SMARTSMT_FILE_REF_TYPE, refId: quote.id },
          select: { id: true, slot: true },
        }),
        existingMemberIds([quote.order.ownerMbId], request.log),
        readSmtRecipient(quote.order.ownerMbId, request.log),
        readSmtSupplier(request.log),
        shopOrdersOf([quote.order], request.log),
        // 이행 파트(§13.6) — 읽지 못해도 화면은 뜬다(빈 목록이면 「주요 내용」에 진행 줄을 그리지 않는다).
        loadSmtParts(quote.order.id).catch((err: unknown) => {
          request.log.warn({ err }, 'smartsmt: 이행 파트를 읽지 못했습니다');
          return [];
        }),
        // SMT 조립(§13.7) — 주문된 의뢰에만 있다. 읽지 못해도 화면은 뜬다.
        loadSmtAssembly(quote.order.id).catch((err: unknown) => {
          request.log.warn({ err }, 'smartsmt: 조립 단계를 읽지 못했습니다');
          return null;
        }),
      ]);
      // 잠금은 견적마다 다르다 — 주문된 의뢰라도 주문한 견적이 아니면(이력의 옛 견적) 잠그지 않는다.
      const orderShop = shopOrders?.get(quote.order.id) ?? null;
      const shopOrder: AdminSmtShopOrderType | null =
        orderShop === null ? null : { ...orderShop, locked: orderShop.locked && isSmtOrderedQuote(quote.order, quote.id) };

      // 저장할 때 검증을 통과한 JSON 이지만, 읽지 못하면 빈 객체로 두고 화면은 뜨게 한다.
      let envelope: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(quote.envelope);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          envelope = parsed as Record<string, unknown>;
        }
      } catch (err) {
        request.log.error({ err, quoteId: quote.quoteId }, 'smartsmt: 저장된 견적서를 읽지 못했습니다');
      }

      // 부품 블록이 가리키는 우리 BOM 견적(읽기만 — lib/smartsmt-parts-bom.ts, docs §12.17).
      const partsBom = await readSmtPartsBom(envelope, request.log);
      // 트랙의 금액(§13.8) — 의뢰의 지금 견적일 때만(지난 견적에는 파트가 이어져 있지 않다).
      const isCurrentQuote = smtCurrentQuoteOf(quote.order, orderShop).quoteRowId === quote.id;
      const trackPrices = isCurrentQuote
        ? await loadSmtTrackPrices(quote.order.id).catch((err: unknown) => {
            request.log.warn({ err }, 'smartsmt: 트랙의 금액을 읽지 못했습니다');
            return [];
          })
        : [];
      // 담당자가 PCB 진행 건에서 고친 사양(§27.3) — 확정하면 고객 화면에 전해지는 칸. 읽지 못해도 화면은 뜬다.
      // 결제한 견적은 확정할 때 남긴 저장본의 것이다(§28) — 그 뒤 바뀐 제작 사양은 PCB 진행 건에서 본다.
      const frozen = shopOrder?.locked === true ? readFrozenEnvelope(quote.review?.confirmedEnvelope) : null;
      // 내용은 같은데 앞 견적에 이어진 채인 진행 건(받을 때 잇기에 실패한 것)도 그 값을 읽는다(§29.7) — 확정하면 이어지므로, 읽지 않으면 화면이
      // 없는 차이를 말하며 확정을 막는다. 잇는 일 자체는 확정할 때 한다(settleSmtParts).
      const sameContent = (kind: SmtPartKind): { sameContent: boolean } => ({ sameContent: parts.some((part) => part.kind === kind && part.refId !== null && !part.stale) });
      const livePcbSpecEdits = async (): Promise<SmartsmtPcbSpecEditType[]> => {
        if (!isCurrentQuote) return [];
        return loadSmtPcbSpecEdits(quote.order.id, quote.id, envelope, sameContent('pcb')).catch((err: unknown) => {
          request.log.warn({ err }, 'smartsmt: 고친 PCB 사양을 읽지 못했습니다');
          return [];
        });
      };
      const pcbSpecEdits = frozen === null ? await livePcbSpecEdits() : confirmedPcbSpecEdits(frozen, envelope);
      // 부품 진행 건의 지금 부품 · 구매 값(§29.5) — 화면의 반영본이 고객에게 갈 확정 견적서와 같은 값을 보이게. 규칙은 위 PCB 사양과 같다.
      const livePartsCase = async (): Promise<SmartsmtPartsCaseType | null> => {
        const track = trackPrices.find((price) => price.kind === 'parts' && price.state !== 'unlinked');
        if (track === undefined) return null;
        return loadSmtPartsOfCase(quote.order.id, quote.id, envelope, track.amount, sameContent('parts'));
      };
      const partsCase =
        frozen === null
          ? await livePartsCase().catch((err: unknown) => {
              request.log.warn({ err }, 'smartsmt: 부품 진행 건의 구매 값을 읽지 못했습니다');
              return null;
            })
          : confirmedPartsCase(frozen);

      const latestId = quote.order.latestQuoteId;
      reply.header('cache-control', 'no-store');
      return {
        result: true as const,
        data: {
          order: toOrder(quote.order, members),
          quote: {
            ...toQuoteSummary(quote, quote.order),
            envelopeVersion: quote.envelopeVersion,
            lang: quote.lang,
            finalSupplyPrice: toNumber(quote.finalSupplyPrice),
            finalVat: toNumber(quote.finalVat),
            isLatest: latestId === quote.id,
          },
          envelope,
          files: toQuoteFiles(quote.files, stored),
          review: toReview(quote.review),
          history: history.map((row) => ({
            ...toQuoteSummary(row, quote.order),
            isLatest: latestId === row.id,
            envelopeVersion: row.envelopeVersion,
          })),
          // 조달 방식(§17) — 목록(§15)과 같은 판정. 견적서 본문을 이미 읽었으니 사급 줄 수도 거기서 센다.
          supply: smtSupplyModes(orderedSmtProcesses(quote), suppliedPartLinesOf(envelope), quote.metalMaskSupply),
          recipient,
          supplier,
          partsBom,
          shopOrder,
          parts,
          assembly,
          trackPrices,
          pcbSpecEdits,
          partsCase,
        },
      };
    },
  );

  // 관리자 확정 — 항목(견적 줄 · 블록 · 부품 줄)의 금액을 고쳐 저장한다. 합계는 받지 않는다: 저장된 견적서와 고친 금액으로
  // 서버가 다시 계산한다(직접공정비 → 간접비 → 기업이윤 → 공급가액 → 부가세, 계약 computeSmartsmtSheet).
  // 부품 줄은 수량 · 단가를 받아 부품 금액을 다시 낸다(직접 넣은 부품 금액이 있으면 그 값이 앞선다).
  // confirm=true 는 빈 금액이 하나도 없을 때만 받는다. 견적 하나에 한 벌이라 다시 저장하면 덮어쓴다.
  fastify.put(
    '/smt/quotes/:id/review',
    {
      schema: {
        params: IdParams,
        body: AdminSmtReviewBody,
        response: { 200: AdminSmtReviewResponse, 404: ApiError, 409: ApiError, 503: ApiError },
      },
    },
    async (request, reply) => {
      const quote = await prisma.spSmtQuote.findUnique({
        where: { id: request.params.id },
        select: { id: true, quoteId: true, envelope: true, order: { select: { ...ORDER_CART_SELECT, latestQuoteId: true } } },
      });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      // 주문된 의뢰의 주문한 견적은 고칠 수 없다 — 주문 금액이 이 확정에 묶여 있다(§13).
      if (await isOrderedQuoteNow(quote)) {
        return reply.status(409).send({ error: SMT_ORDER_LOCKED, message: SMT_ORDER_LOCKED_MESSAGE });
      }

      let envelope: unknown = null;
      try {
        envelope = JSON.parse(quote.envelope);
      } catch {
        // 아래에서 "고칠 항목이 없다"로 답한다.
      }
      const received = readSmartsmtSheetInput(envelope);
      if (received.lines.length === 0 && received.blocks.length === 0) {
        return reply.conflict('이 견적서에는 고칠 항목이 없습니다');
      }
      // PCB · 부품 블록은 그 트랙의 확정가다(§13.8) — 화면이 보낸 값이 아니라 트랙에서 읽은 값을 쓴다. 의뢰의 지금 견적에만 해당한다.
      // 메탈마스크 줄(STN-01)도 같다(§19). 다만 확정된 값이 있을 때만이다 — 없으면 화면이 보낸 값 · SmartSMT 금액으로 보낼 수 있다.
      const isCurrentQuote = smtCurrentQuoteOf(quote.order, await smtShopLinkOf(quote.order)).quoteRowId === quote.id;
      // 내용은 같은데 앞 견적에 이어진 채인 진행 건(받을 때 잇지 못한 것)은 여기서 지금 견적으로 잇는다. 이으면서 진행 건의 고친 시각이 오를 수 있어,
      // 바로 아래에서 그 모습을 적기 전에 한다 — 나중에 하면 스스로 올린 시각을 그사이 바뀐 것으로 보고 확정을 거절한다(§35.2).
      if (request.body.confirm && isCurrentQuote) await settleSmtParts(quote.order.id);
      // 진행 건의 지금 모습 — 아래에서 읽은 값으로 확정 견적서를 만드는 사이 바뀌었는지 저장 직전에 견준다(§29.10). 읽기 전에 적어 둔다.
      const casesBefore = request.body.confirm ? await smtCasesStamp(prisma, quote.order.id) : null;
      const trackPrices = isCurrentQuote ? await loadSmtTrackPrices(quote.order.id) : [];
      const trackAmounts = smtTrackAmountsOf(trackPrices);
      // 이 견적에 없는 줄 · 사지 않는 블록 · 없는 부품 줄의 값은 버린다(화면이 옛 견적의 값을 들고 있었을 때).
      const { input, edits } = applySmartsmtTrackAmounts(
        received,
        pickSmartsmtSheetEdits(received, {
          lineAmounts: request.body.lineAmounts,
          blockAmounts: request.body.blockAmounts,
          partLines: request.body.partLines,
        }),
        trackAmounts,
        smtTrackLineAmountsOf(trackPrices),
      );
      const totals = computeSmartsmtSheet(input, edits);
      if (request.body.confirm) {
        // 부품이 다른 세트 수로 계산돼 있으면 확정하지 않는다(§29) — 진행 건이 이어졌으면 그 진행 건의 세트 수를, 아니면 견적서의 표시를 본다.
        const parts = trackPrices.find((price) => price.kind === 'parts' && price.state !== 'unlinked');
        const mismatch = parts === undefined && edits.blockAmounts.PARTS === undefined ? smartsmtPartsQtyMismatch(envelope) : null;
        if (parts?.setMismatch || mismatch !== null) {
          return reply.status(409).send({
            error: 'SMT_SET_MISMATCH',
            message: parts?.setMismatch
              ? smtSetMismatchText(parts.setMismatch)
              : `견적서의 부품 금액이 ${String(mismatch?.source ?? '?')}세트 기준입니다(견적은 ${String(mismatch?.assembled ?? '?')}세트) — 부품의 확정 금액을 직접 넣거나 고객에게 견적을 다시 요청해 주세요`,
          });
        }
      }
      if (request.body.confirm && trackPrices.length > 0) {
        // 새 견적과 달라진 진행 건의 확정가로는 확정하지 않는다(§29.5) — 옛 사양 · 옛 부품의 값이고, 발주도 옛것으로 나간다.
        const stale = smtStaleParts(await loadSmtParts(quote.order.id), trackPrices);
        if (stale.length > 0) return reply.status(409).send({ error: 'SMT_CASE_STALE', message: smtStaleText(stale) });
      }
      // 제작 규격이 STENCIL 인 의뢰 — 메탈마스크 값이 PCB 금액과 메탈마스크 줄에 두 번 들어갔으면 확정하지 않는다(§34.3).
      const twice = request.body.confirm ? smartsmtStencilTwice(envelope, { input, edits }, trackAmounts) : null;
      if (twice !== null) return reply.status(409).send({ error: 'STENCIL_TWICE', message: smartsmtStencilTwiceText(twice) });
      if (request.body.confirm && !totals.complete) {
        // 트랙이 아직 값을 정하지 않은 블록은 어디서 정하는지 알린다.
        const waiting = trackPrices.filter((price) => price.state === 'pending' && price.block !== null && totals.unknownBlocks.includes(price.block));
        if (waiting.length > 0) {
          const names = waiting.map((price) => SMT_PART_KIND_LABELS[price.kind]).join(' · ');
          return reply.status(409).send({
            error: 'TRACK_PRICE_PENDING',
            message: `${names}의 확정가가 아직 없습니다 — 그 진행 건에서 가격을 확정한 뒤 견적을 보내 주세요`,
          });
        }
        const empty = [...totals.unknownLines, ...totals.unknownBlocks].join(', ');
        return reply.conflict(`금액이 비어 있는 항목이 있어 확정할 수 없습니다 (${empty})`);
      }

      const note = request.body.customerNote.trim();
      const data = {
        status: request.body.confirm ? 'confirmed' : 'draft',
        lineAmounts: { ...edits.lineAmounts },
        blockAmounts: { ...edits.blockAmounts },
        partLines: Object.fromEntries(Object.entries(edits.partLines).map(([key, edit]) => [key, { ...edit }])),
        customerNote: note === '' ? null : note,
        directCost: totals.directCost,
        indirectCost: totals.indirectCost,
        profit: totals.profit,
        supplyPrice: totals.supplyPrice,
        vat: totals.vat,
        total: totals.total,
        totals: { ...totals },
        updatedBy: request.user.mbId,
        confirmedAt: request.body.confirm ? new Date() : null,
      };
      // 고객에게 내주는 확정 견적서를 지금 모습으로 만들어(§28), **그것을 검사하고 그대로 저장한다**(§29.6). 진행 건을 읽지 못하면 확정하지 않는다 —
      // 빠진 채로 고객에게 가지 않게.
      let confirmedEnvelope: string | null = null;
      if (data.confirmedAt !== null) {
        const built = await buildSmtConfirmedEnvelope(quote.order.id, quote.id, envelope, { ...data, updatedAt: data.confirmedAt }).catch((err: unknown) => {
          request.log.error({ err, quoteId: quote.quoteId }, 'smartsmt: 확정 견적서를 만들지 못했습니다');
          return null;
        });
        if (built === null) {
          return reply.status(503).send({ error: 'CONFIRM_BUILD_FAILED', message: '진행 건을 읽지 못해 확정 견적서를 만들지 못했습니다 — 확정되지 않았습니다. 잠시 뒤 다시 확정해 주세요' });
        }
        // 부품 금액이 진행 건의 확정가인데 그 구매 값을 줄에 싣지 못했다 — 줄은 받은 값 그대로라 금액과 어긋난다. 줄 번호가 없는 견적서(버전 "14" 이하)는 이을 수 없어 넘긴다.
        const partsTracked = trackPrices.some((price) => price.kind === 'parts' && price.state === 'confirmed');
        if (partsTracked && built.parts.purchase === null && smtPartLineRefs(envelope).size > 0) {
          return reply.status(409).send({ error: 'SMT_CASE_STALE', message: '부품 진행 건의 구매 값을 견적서의 부품 줄에 잇지 못했습니다 — 화면을 새로 고쳐 진행 건의 상태를 확인한 뒤 다시 확정해 주세요' });
        }
        // 부품 금액이 고객에게 보이는 줄 합계와 다르면 까닭을 적게 한다(§29.5).
        const gap = smartsmtPartsGap(built.confirmed, built.parts.purchase?.added);
        if (gap !== null && note === '') return reply.status(409).send({ error: 'PARTS_GAP_NOTE_REQUIRED', message: smartsmtPartsGapText(gap) });
        confirmedEnvelope = JSON.stringify(built.confirmed);
      }
      // 의뢰를 잠그고 저장한다(§29.10) — 견적서를 만드는 사이에 결제됐으면 바꾸지 않고, 고객이 장바구니에 담아 뒀으면 그 카트 줄을 뺀다(옛 금액이나
      // 확정이 풀린 견적으로 주문되지 않게). 확정은 그사이 의뢰가 바뀌지 않았을 때만 한다 — 바뀌기 전의 값으로 확정된 채 남지 않게.
      const saved = await changeSmtReview(quote.order.id, quote.id, request.log, async (tx, order) => {
        if (casesBefore !== null && isCurrentQuote) {
          const changed = order.latestQuoteId !== quote.order.latestQuoteId || (await smtCasesStamp(tx, quote.order.id)) !== casesBefore;
          if (changed) return null;
        }
        return tx.spSmtReview.upsert({
          where: { quoteRefId: quote.id },
          create: { quoteRefId: quote.id, ...data, confirmedEnvelope },
          update: { ...data, confirmedEnvelope },
        });
      });
      if (!saved.ok) {
        return saved.error === 'GONE' ? reply.notFound('견적을 찾을 수 없습니다') : reply.status(409).send(REVIEW_REFUSALS[saved.error]);
      }
      request.log.info(
        { quoteId: quote.quoteId, status: data.status, total: totals.total, by: request.user.mbId },
        'smartsmt: 견적 확정 저장',
      );
      return { result: true as const, data: { review: toReview(saved.value) } };
    },
  );

  // 고친 금액을 버리고 SmartSMT 가 보낸 금액으로 되돌린다. 주문된 의뢰의 주문한 견적은 되돌릴 수 없다(§13).
  fastify.delete(
    '/smt/quotes/:id/review',
    { schema: { params: IdParams, response: { 200: AdminSmtReviewResponse, 409: ApiError } } },
    async (request, reply) => {
      const quote = await prisma.spSmtQuote.findUnique({
        where: { id: request.params.id },
        select: { id: true, order: { select: ORDER_CART_SELECT } },
      });
      // 없는 견적은 되돌릴 것도 없다 — 전과 같이 빈 확정으로 답한다.
      if (quote === null) return { result: true as const, data: { review: null } };
      const removed = await changeSmtReview(quote.order.id, quote.id, request.log, (tx) => tx.spSmtReview.deleteMany({ where: { quoteRefId: quote.id } }));
      if (!removed.ok && removed.error !== 'GONE') return reply.status(409).send(REVIEW_REFUSALS[removed.error]);
      if (removed.ok && removed.value.count > 0) {
        request.log.info({ quoteRowId: Number(request.params.id), by: request.user.mbId }, 'smartsmt: 견적 확정 되돌림');
      }
      return { result: true as const, data: { review: null } };
    },
  );

  // 동봉 파일 내려받기(서버 경유 — pathToken 을 화면에 내보내지 않는다). SmartSMT 견적의 파일만 내준다.
  fastify.get('/smt/files/:id', { schema: { params: IdParams } }, async (request, reply) => {
    const file = await prisma.spFile.findUnique({ where: { id: request.params.id } });
    if (file?.refType !== SMARTSMT_FILE_REF_TYPE) return reply.notFound('파일을 찾을 수 없습니다');
    const downloaded = await openFromFileServer(file.pathToken);
    if (downloaded === null) return reply.notFound('파일서버에서 파일을 찾을 수 없습니다');
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originFileName)}`)
      .header('cache-control', 'no-store')
      .send(downloaded.stream);
  });

  // 견적서 가져오기 — 주문 번호로 SmartSMT 에서 당겨 와 저장한다(파일 없음).
  // 전송을 놓쳤을 때 쓴다. SmartSMT 보관 기간(24시간)이 지나면 404. 담당자가 확정한 의뢰면 먼저 묻는다(409 QUOTE_CONFIRMED → 그 확정의 시각을 replaceConfirmedAt 으로).
  fastify.post(
    '/smt/pull',
    {
      schema: {
        body: AdminSmtPullBody,
        response: { 200: AdminSmtPullResponse, 404: ApiError, 409: AdminSmtPullConflict, 502: ApiError, 503: ApiError },
      },
    },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const { orderId, replaceConfirmedAt } = request.body;
      const result = await pullSmartsmtQuote(orderId, request.log, { replaceConfirmedAt: replaceConfirmedAt === undefined ? null : new Date(replaceConfirmedAt) });
      if (!result.ok) {
        request.log.info({ orderId, error: result.error, by: request.user.mbId }, 'smartsmt: 견적서 가져오기 실패');
        return reply.status(result.status).send({ error: result.error, message: result.message, confirmed: result.confirmed });
      }
      request.log.info({ ...result, by: request.user.mbId }, 'smartsmt: 견적서 가져오기');
      // 되받을 환경이 설정된 로컬 개발기에서만 — 없는 동봉 파일을 그 환경에서 받아 붙인다(§13.17). 실패해도 가져오기는 성공이다.
      const filled = await fillSmartsmtPulledQuote(result.quoteId, request.log).catch((err: unknown) => {
        request.log.warn({ err, orderId: result.orderId }, 'smartsmt: 가져온 견적의 동봉 파일 채우기 실패');
        return null;
      });
      if (filled !== null && !filled.ok) {
        request.log.warn({ orderId: result.orderId, error: filled.error }, `smartsmt: 가져온 견적의 동봉 파일을 받지 못했습니다 — ${filled.message}`);
      }
      const replay =
        filled === null
          ? undefined
          : filled.ok
            ? { host: filled.host, files: filled.files, missing: filled.missing, error: null }
            : { host: filled.host, files: [], missing: [], error: filled.message };
      return {
        result: true as const,
        data: { quoteId: result.quoteId, orderId: result.orderId, duplicate: result.duplicate, ...(replay === undefined ? {} : { replay }) },
      };
    },
  );

  // 수신 기록 — SmartSMT 가 보낸 시도(성공·실패). 보내는 쪽 화면에는 HTTP 코드만 뜨므로 원인은 여기서 찾는다.
  fastify.get(
    '/smt/receive-logs',
    { schema: { querystring: AdminSmtReceiveLogQuery, response: { 200: AdminSmtReceiveLogResponse } } },
    async (request) => {
      const q = request.query;
      const where: Prisma.SpSmtReceiveLogWhereInput = q.result === undefined ? {} : { result: q.result };
      const [rows, total] = await Promise.all([
        prisma.spSmtReceiveLog.findMany({
          where,
          orderBy: { id: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        prisma.spSmtReceiveLog.count({ where }),
      ]);
      return {
        result: true as const,
        data: {
          items: rows.map((row) => ({
            id: Number(row.id),
            result: row.result,
            reason: row.reason,
            httpStatus: row.httpStatus,
            quoteId: row.quoteId,
            orderId: row.orderId,
            bytes: row.bytes === null ? null : Number(row.bytes),
            durationMs: row.durationMs,
            remoteAddr: row.remoteAddr,
            message: row.message,
            createdAt: row.createdAt.toISOString(),
          })),
          total,
          page: q.page,
          pageSize: q.pageSize,
        },
      };
    },
  );

  // 연동 상태 — 설정 여부와 최근 수신 요약. 공유 비밀의 값은 싣지 않는다(설정됐는지만).
  fastify.get(
    '/smt/link-status',
    { schema: { response: { 200: AdminSmtLinkStatusResponse } } },
    async (_request, reply) => {
      const since = new Date(Date.now() - 86_400_000);
      const [grouped, lastQuote] = await Promise.all([
        prisma.spSmtReceiveLog.groupBy({ by: ['result'], where: { createdAt: { gte: since } }, _count: { _all: true } }),
        prisma.spSmtQuote.findFirst({ orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
      ]);
      const countOf = (result: SmartsmtReceiveResult): number =>
        grouped.find((row) => row.result === result)?._count._all ?? 0;
      reply.header('cache-control', 'no-store');
      return {
        result: true as const,
        data: {
          secretConfigured: smartsmtSecret() !== null,
          baseUrl: smartsmtBaseUrl(),
          timeoutMs: smartsmtTimeoutMs(),
          inboundPath: '/api/smartsmt/quotes',
          ssoPath: '/spcb/sso/smartsmt',
          fileServiceType: SMARTSMT_FILE_SERVICE_TYPE,
          lastAcceptedAt: lastQuote?.receivedAt.toISOString() ?? null,
          last24h: {
            accepted: countOf('accepted'),
            duplicate: countOf('duplicate'),
            rejected: countOf('rejected'),
            failed: countOf('failed'),
          },
        },
      };
    },
  );

  done();
};
