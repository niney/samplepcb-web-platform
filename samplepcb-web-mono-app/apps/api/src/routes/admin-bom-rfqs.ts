import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ADMIN_BOM_RFQ_SELECTIONS_REJECTED,
  AdminBomPartnerFxBody,
  AdminBomRfqListResponse,
  AdminBomQuotePartnerStockResponse,
  AdminBomRfqReplyResponse,
  AdminBomRfqSelectionBody,
  AdminBomRfqSelectionResponse,
  AdminBomRfqSelectionsBody,
  AdminBomRfqSelectionsRejected,
  AdminBomRfqSelectionsResponse,
  AdminBomRfqSendBody,
  AdminBomRfqSendResponse,
  AdminBomSupplierRefreshResponse,
  ApiError,
  BomRfqReplyBody,
  BomSupplierView,
  type AdminBomSupplierRefreshViewType,
} from '@sp/api-contract';
import { loadQuoteItemPartnerHolders } from '../lib/partner-parts';
import { prisma } from '../lib/prisma';
import {
  applyAdminRfqSelections,
  applyQuotePartnerFx,
  diffSendRfqs,
  isRfqSendableStatus,
  loadAdminRfqs,
  loadQuotePartnerFx,
  loadRfqScopeItems,
  reissueMagicToken,
  RFQ_QUOTE_CLOSED_MESSAGE,
  RfqExpandConflictError,
  RfqQuoteClosedError,
  saveRfqReply,
  toAdminRfqView,
  validateRfqPartners,
  type AdminRfqSelectionsResult,
} from '../lib/bom-rfq';
import {
  buildBomRfqRequestEmail,
  buildBomRfqScopeAddedEmail,
  magicReplyUrl,
  sendBomRfqMail,
} from '../lib/rfq-email';
import { engineFetch } from '../lib/engine-client';
import {
  getAdminBomSupplierAttemptSummaries,
  getAdminBomSupplierComparisonRows,
  getAdminBomSupplierRefreshTargets,
} from '../lib/bom-quote';
import { statusGuardMessage } from '../lib/bom-quote-cancel';
import { supplierSearchRunPolicyFromOptions } from '../lib/bom-supplier-search-policy';
import { prepareSingleSearchComparisonAnalysis } from '../lib/bom-single-search-comparison';
import { autoEnrichQuote, healEnrichment } from './bom-quotes';

// ── /api/admin/bom-quotes/:id/rfqs — 협력사 RFQ 발송·현황·대리 입력 ──────────
// 설계 docs/SMARTBOM_PARTNER_RFQ.md §2.4·§2.5. 발송은 diff(유지분 보존·신규만 메일),
// 대리 입력은 포털 회신과 같은 코어(saveRfqReply)를 쓴다 — 저장 경로 단일.
// 전 라우트 requireAdmin.

const IdParams = z.object({ id: z.coerce.bigint() });
const RfqParams = z.object({ id: z.coerce.bigint(), rfqId: z.coerce.bigint() });

async function adminRfqListData(quoteId: bigint) {
  const [rfqs, supplierTargets, partnerFx] = await Promise.all([
    loadAdminRfqs(quoteId),
    getAdminBomSupplierRefreshTargets(quoteId),
    loadQuotePartnerFx(quoteId),
  ]);
  return {
    rfqs,
    supplierComparisonTargetCount: supplierTargets?.length ?? 0,
    // 이 견적에 굳힌 협력사 외화 환율 — 비교표의 원화 환산과 고객가가 이 값을 쓴다.
    partnerFx,
  };
}

async function adminSupplierRefreshView(
  quoteId: bigint,
): Promise<AdminBomSupplierRefreshViewType | null> {
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    // 시세 확인 중 2초마다 폴링된다 — preflight(대형 BOM 은 수 MB)는 쓰지 않는다.
    select: {
      activeSupplierSearchRun: {
        select: { id: true, status: true, engineJobId: true, error: true, options: true },
      },
    },
  });
  if (quote === null) return null;
  const activeRun = quote.activeSupplierSearchRun;
  const runPolicy = supplierSearchRunPolicyFromOptions(activeRun?.options);
  const run = runPolicy.purpose === 'admin_rfq_compare' ? activeRun : null;
  const status: AdminBomSupplierRefreshViewType['status'] = run === null
    ? 'idle'
    : run.status === 'completed'
      ? 'completed'
      : run.status === 'failed'
        ? 'failed'
        : 'running';
  let progress = status === 'completed' ? 100 : status === 'running' ? 5 : 0;
  let message = status === 'completed'
    ? '공급사 최신 시세 확인 완료'
    : status === 'failed'
      ? '공급사 최신 시세 확인 실패'
      : status === 'running'
        ? '공급사 최신 시세를 확인하고 있습니다'
        : '최신 시세 조회 전';
  if (status === 'running' && run?.engineJobId !== null && run?.engineJobId !== undefined) {
    try {
      const response = await engineFetch(
        `/jobs/${encodeURIComponent(run.engineJobId)}/supplier-search`,
      );
      if (response.ok) {
        const parsed = BomSupplierView.safeParse(await response.json());
        if (parsed.success) {
          progress = Math.min(95, parsed.data.progress);
          message = parsed.data.message;
        }
      }
    } catch {
      // DB 원장 상태로 축퇴. 후속 poll의 heal 경로가 수렴시킨다.
    }
  }
  const rows = await getAdminBomSupplierComparisonRows(quoteId) ?? [];
  return {
    runId: run === null ? null : String(run.id),
    status,
    progress,
    message,
    error: run?.error ?? null,
    selectedItemCount: rows.length,
    suppliers: await getAdminBomSupplierAttemptSummaries(run?.id ?? null, status, rows),
    rows,
  };
}

export const adminBomRfqRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.requireAdmin);

  // ── GET /bom-quotes/:id/partner-stock — 품목 × 보유 협력사 ────────────────
  // "이 행을 누가 갖고 있나" — 견적요청을 누구에게 보낼지 정하는 근거(docs/PARTNER_PARTS.md).
  // 조직 이름이 들어가므로 관리자 전용이다(고객 DTO 는 곳 수·기준일까지만 본다).
  fastify.get(
    '/bom-quotes/:id/partner-stock',
    { schema: { params: IdParams, response: { 200: AdminBomQuotePartnerStockResponse } } },
    async (request, reply) => {
      const quote = await prisma.spBomQuote.findUnique({
        where: { id: request.params.id },
        select: { id: true },
      });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      const items = await prisma.spBomQuoteItem.findMany({
        where: { quoteId: quote.id, included: true },
        select: { id: true, mpn: true },
      });
      return { result: true as const, data: await loadQuoteItemPartnerHolders(items) };
    },
  );

  // ── GET — RFQ 현황(문서+회신 행) ────────────────────────────────────────────
  fastify.get(
    '/bom-quotes/:id/rfqs',
    { schema: { params: IdParams, response: { 200: AdminBomRfqListResponse } } },
    async (request, reply) => {
      const quote = await prisma.spBomQuote.findUnique({ where: { id: request.params.id } });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      return { result: true as const, data: await adminRfqListData(quote.id) };
    },
  );

  // ── 선정 부품 MPN 3사 강제 최신조회 + 비교 읽기 모델 ────────────────
  fastify.post(
    '/bom-quotes/:id/supplier-offer-refresh',
    {
      schema: {
        params: IdParams,
        response: {
          200: AdminBomSupplierRefreshResponse,
          409: ApiError,
          502: ApiError,
        },
      },
    },
    async (request, reply) => {
      const quote = await prisma.spBomQuote.findUnique({
        where: { id: request.params.id },
        include: { items: true, sheets: true, activeSupplierSearchRun: true },
      });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      if (quote.status !== 'requested' && quote.status !== 'reviewing') {
        return reply.status(409).send({
          error: 'INVALID_QUOTE_STATUS',
          message: statusGuardMessage(
            quote.status,
            '회신 확정 전 검토 중 상태에서만 최신 시세를 조회할 수 있습니다.',
          ),
        });
      }
      if (quote.buildStatus !== 'ready') {
        return reply.status(409).send({
          error: 'QUOTE_NOT_READY',
          message: 'BOM 계산이 완료된 뒤 최신 시세를 조회해 주세요.',
        });
      }
      const activePolicy = supplierSearchRunPolicyFromOptions(
        quote.activeSupplierSearchRun?.options,
      );
      if (
        quote.activeSupplierSearchRun !== null
        && activePolicy.purpose === 'admin_rfq_compare'
        && ['preparing', 'running'].includes(quote.activeSupplierSearchRun.status)
      ) {
        const data = await adminSupplierRefreshView(quote.id);
        if (data === null) return reply.notFound('견적을 찾을 수 없습니다');
        return { result: true as const, data };
      }
      if (quote.enrichStatus === 'searching') {
        return reply.status(409).send({
          error: 'SUPPLIER_SEARCH_RUNNING',
          message: '진행 중인 공급사 확인이 완료된 뒤 다시 시도해 주세요.',
        });
      }
      let targets = await getAdminBomSupplierRefreshTargets(quote.id) ?? [];
      if (
        quote.sourceKind === 'single_search'
        && targets.some((target) => target.candidateKey === null)
      ) {
        await prepareSingleSearchComparisonAnalysis(quote.id);
        targets = await getAdminBomSupplierRefreshTargets(quote.id) ?? [];
      }
      const componentIds = targets.map((target) => target.componentId);
      if (targets.length === 0) {
        const current = await adminSupplierRefreshView(quote.id);
        if (current === null) return reply.notFound('견적을 찾을 수 없습니다');
        return {
          result: true as const,
          data: {
            ...current,
            runId: null,
            status: 'completed' as const,
            progress: 100,
            message: '최신 시세를 조회할 선정 부품 품번이 없습니다.',
            error: null,
            selectedItemCount: 0,
          },
        };
      }
      const runId = await autoEnrichQuote(quote.id, quote.mbId, request.log, {
        force: true,
        componentIds,
        identityOverrides: targets.map((target) => ({
          componentId: target.componentId,
          partNumber: target.partNumber,
          manufacturer: target.manufacturer,
        })),
        bypassLocalCatalog: true,
        forceLive: true,
        purpose: 'admin_rfq_compare',
        allowedStatuses: ['requested', 'reviewing'],
        enforceMemberDailyLimit: false,
        ...(quote.sourceKind === 'single_search' ? { analysisSheetIndexes: [0] } : {}),
      });
      if (runId === null) {
        return reply.status(502).send({
          error: 'SUPPLIER_REFRESH_NOT_STARTED',
          message: '공급사 최신 시세 조회를 시작하지 못했습니다.',
        });
      }
      const data = await adminSupplierRefreshView(quote.id);
      if (data === null) return reply.notFound('견적을 찾을 수 없습니다');
      return {
        result: true as const,
        data: { ...data, runId: String(runId), selectedItemCount: targets.length },
      };
    },
  );

  fastify.get(
    '/bom-quotes/:id/supplier-offer-refresh',
    {
      schema: {
        params: IdParams,
        response: { 200: AdminBomSupplierRefreshResponse },
      },
    },
    async (request, reply) => {
      const quote = await prisma.spBomQuote.findUnique({
        where: { id: request.params.id },
        select: {
          id: true,
          mbId: true,
          activeSupplierSearchRun: { select: { status: true, options: true } },
        },
      });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      const policy = supplierSearchRunPolicyFromOptions(
        quote.activeSupplierSearchRun?.options,
      );
      if (
        quote.activeSupplierSearchRun !== null
        && policy.purpose === 'admin_rfq_compare'
        && ['preparing', 'running'].includes(quote.activeSupplierSearchRun.status)
      ) {
        void healEnrichment(quote.id, quote.mbId, request.log).catch((error: unknown) => {
          request.log.warn(
            { quoteId: String(quote.id), err: String(error) },
            '관리자 공급사 최신조회 치유 실패',
          );
        });
      }
      const data = await adminSupplierRefreshView(quote.id);
      if (data === null) return reply.notFound('견적을 찾을 수 없습니다');
      return { result: true as const, data };
    },
  );

  // ── POST — RFQ diff 발송 ─────────────────────────────────────────────
  fastify.post(
    '/bom-quotes/:id/rfqs',
    {
      schema: {
        params: IdParams,
        body: AdminBomRfqSendBody,
        response: { 200: AdminBomRfqSendResponse, 400: ApiError, 409: ApiError },
      },
    },
    async (request, reply) => {
      const quote = await prisma.spBomQuote.findUnique({ where: { id: request.params.id } });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      if (!isRfqSendableStatus(quote.status)) {
        return reply.status(409).send({
          error: 'INVALID_QUOTE_STATUS',
          message: statusGuardMessage(
            quote.status,
            '검토 중(또는 견적요청) 상태에서만 협력사 견적요청을 보낼 수 있습니다.',
          ),
        });
      }

      const { error } = await validateRfqPartners(request.body.partnerIds);
      if (error !== null) {
        return reply.status(400).send({ error: 'INVALID_PARTNER', message: error });
      }

      // 부분 행 선택(§6.13) — 요청 행은 scope 안에서만. 전체 선택은 null(=전체 파생)로
      // 정규화해 "행이 나중에 추가되면 자동 포함"이라는 전체 발송의 성질을 유지한다.
      const scope = await loadRfqScopeItems(quote.id);
      let requestedItemIds: string[] | null = null;
      if (request.body.itemIds !== undefined) {
        const scopeIds = new Set(scope.map((item) => String(item.id)));
        const outside = request.body.itemIds.find((id) => !scopeIds.has(id));
        if (outside !== undefined) {
          return reply.status(400).send({
            error: 'ITEM_OUT_OF_SCOPE',
            message: '요청 범위에 없는 부품행이 포함되어 있습니다.',
          });
        }
        const unique = [...new Set(request.body.itemIds)];
        requestedItemIds = unique.length === scope.length ? null : unique;
      }

      // 행 추가(§6.13 개정) — 발송 대상에서 빠진 협력사는 회수 대상이라 더할 수 없다.
      const expandPartnerIds = request.body.expandPartnerIds ?? [];
      const keptSet = new Set(request.body.partnerIds);
      if (expandPartnerIds.some((id) => !keptSet.has(id))) {
        return reply.status(400).send({
          error: 'EXPAND_NOT_SELECTED',
          message: '행을 추가할 협력사는 발송 대상에도 선택되어 있어야 합니다.',
        });
      }

      let diff: Awaited<ReturnType<typeof diffSendRfqs>>;
      try {
        diff = await diffSendRfqs(
          quote.id,
          request.body.partnerIds,
          requestedItemIds,
          0n,
          expandPartnerIds.length === 0
            ? null
            : { partnerIds: expandPartnerIds, scopeItemIds: scope.map((item) => String(item.id)) },
        );
      } catch (e) {
        if (e instanceof RfqQuoteClosedError) {
          return reply.status(409).send({ error: 'INVALID_QUOTE_STATUS', message: RFQ_QUOTE_CLOSED_MESSAGE });
        }
        if (!(e instanceof RfqExpandConflictError)) throw e;
        return reply.status(409).send({
          error: 'RFQ_ALREADY_REPLIED',
          message: `'${e.partnerName}' 은(는) 이미 회신해 품목을 추가할 수 없습니다 — 회신 전 요청에만 행을 더할 수 있습니다.`,
        });
      }

      // 알림 메일 — 신규 발송분만, 비차단(실패는 로그). 주 CTA = 매직링크(§6.9).
      if (diff.addedPartners.length > 0) {
        const mailItemCount = requestedItemIds === null ? scope.length : requestedItemIds.length;
        for (const partner of diff.addedPartners) {
          const token = diff.addedTokens.get(partner.id.toString());
          void sendBomRfqMail(
            request.log,
            partner.contactEmail,
            buildBomRfqRequestEmail({
              partnerName: partner.name,
              quoteTitle: quote.title,
              itemCount: mailItemCount,
              magicUrl: token === undefined ? null : magicReplyUrl(token),
            }),
            {
              kind: 'bom_rfq_request',
              refType: 'bom_quote',
              refId: quote.id,
              sentBy: request.user.mbId,
              params: { partnerId: String(partner.id), partnerName: partner.name },
            },
          );
        }
      }
      for (const expansion of diff.expanded) {
        void sendBomRfqMail(
          request.log,
          expansion.partner.contactEmail,
          buildBomRfqScopeAddedEmail({
            partnerName: expansion.partner.name,
            quoteTitle: quote.title,
            addedCount: expansion.addedCount,
            itemCount: expansion.itemCount,
            magicUrl: magicReplyUrl(expansion.magicToken),
          }),
          {
            kind: 'bom_rfq_scope_added',
            refType: 'bom_quote',
            refId: quote.id,
            sentBy: request.user.mbId,
            params: {
              partnerId: String(expansion.partner.id),
              partnerName: expansion.partner.name,
              addedCount: expansion.addedCount,
            },
          },
        );
      }

      return {
        result: true as const,
        data: {
          added: diff.added,
          kept: diff.kept,
          removed: diff.removed,
          expanded: diff.expanded.length,
          rfqs: await loadAdminRfqs(quote.id),
        },
      };
    },
  );

  // ── PUT — 관리자 대리 입력(전화·메일 회신의 기록) ───────────────────────────
  fastify.put(
    '/bom-quotes/:id/rfqs/:rfqId/reply',
    {
      schema: {
        params: RfqParams,
        body: BomRfqReplyBody,
        response: { 200: AdminBomRfqReplyResponse, 400: ApiError, 409: ApiError },
      },
    },
    async (request, reply) => {
      const rfq = await prisma.spBomRfq.findUnique({ where: { id: request.params.rfqId } });
      if (rfq === null) return reply.notFound('RFQ 를 찾을 수 없습니다');
      if (rfq.quoteId !== request.params.id) {
        return reply.notFound('RFQ 를 찾을 수 없습니다');
      }
      const saved = await saveRfqReply(rfq.id, request.body);
      if (!saved.ok) {
        if (saved.error === 'RFQ_CLOSED') {
          return reply
            .status(409)
            .send({ error: saved.error, message: '마감된 RFQ 에는 회신을 저장할 수 없습니다.' });
        }
        return reply
          .status(400)
          .send({ error: saved.error, message: '요청 범위에 없는 부품행이 포함되어 있습니다.' });
      }
      const updated = await prisma.spBomRfq.findUnique({
        where: { id: rfq.id },
        include: { partner: true, items: { orderBy: { id: 'asc' } } },
      });
      if (updated === null) return reply.notFound('RFQ 를 찾을 수 없습니다');
      return {
        result: true as const,
        data: toAdminRfqView(updated, await loadQuotePartnerFx(updated.quoteId)),
      };
    },
  );

  // ── PUT — 협력사 외화 환율을 직접 굳힌다(견적 단위·통화별) ───────────────────
  // 자동 환율원을 못 구했거나 값을 바꿔야 할 때. 이미 그 통화로 선정한 품목은 새 환율로 다시
  // 환산된다 — 그래서 선정을 바꿀 수 있는 동안(검토 중)에만 연다.
  fastify.put(
    '/bom-quotes/:id/partner-fx',
    {
      schema: {
        params: IdParams,
        body: AdminBomPartnerFxBody,
        response: { 200: AdminBomRfqListResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const quote = await prisma.spBomQuote.findUnique({ where: { id: request.params.id } });
      if (quote === null) return reply.notFound('견적을 찾을 수 없습니다');
      if (quote.status !== 'requested' && quote.status !== 'reviewing') {
        return reply.status(409).send({
          error: 'INVALID_QUOTE_STATUS',
          message: statusGuardMessage(
            quote.status,
            '회신 확정 전(검토 중)에만 환율을 바꿀 수 있습니다.',
          ),
        });
      }
      const result = await applyQuotePartnerFx(quote.id, request.body.currency, request.body.rate);
      if (result !== 'ok') return reply.notFound('견적을 찾을 수 없습니다');
      return { result: true as const, data: await adminRfqListData(quote.id) };
    },
  );

  // ── POST — 매직링크 재발급(§6.9) — 구 토큰 즉시 무효(유출 회수·소급 발급 공용) ──
  fastify.post(
    '/bom-quotes/:id/rfqs/:rfqId/magic-link',
    { schema: { params: RfqParams, response: { 200: AdminBomRfqListResponse } } },
    async (request, reply) => {
      const rfq = await prisma.spBomRfq.findUnique({ where: { id: request.params.rfqId } });
      if (rfq === null) return reply.notFound('RFQ 를 찾을 수 없습니다');
      if (rfq.quoteId !== request.params.id) {
        return reply.notFound('RFQ 를 찾을 수 없습니다');
      }
      await reissueMagicToken(rfq.id);
      return { result: true as const, data: await adminRfqListData(rfq.quoteId) };
    },
  );

  // ── POST — 공급사 비교의 선정/해제(스냅샷 박제 + 서버 재계산) ────────────────
  // 일괄(rfq-selections)이 본 경로다 — 비교 화면의 「선정 적용」이 바뀐 행을 한 번에 보낸다.
  // 단건(rfq-selection)은 같은 코어를 한 건짜리로 부른다(판정·저장 경로 단일).
  const selectionGuardReply = (
    outcome: Exclude<AdminRfqSelectionsResult, { result: 'ok' | 'rejected' | 'quote-not-found' }>,
  ) =>
    outcome.result === 'invalid-status'
      ? {
          error: 'INVALID_QUOTE_STATUS',
          message: statusGuardMessage(
            outcome.status,
            '회신 확정 전(검토 중)에만 선정을 변경할 수 있습니다.',
          ),
        }
      : {
          error: 'SUPPLIER_REFRESH_RUNNING',
          message: '공급사 최신 시세 확인이 완료된 뒤 선정해 주세요.',
        };

  fastify.post(
    '/bom-quotes/:id/rfq-selections',
    {
      schema: {
        params: IdParams,
        body: AdminBomRfqSelectionsBody,
        response: {
          200: AdminBomRfqSelectionsResponse,
          409: z.union([AdminBomRfqSelectionsRejected, ApiError]),
        },
      },
    },
    async (request, reply) => {
      const outcome = await applyAdminRfqSelections(
        request.params.id,
        request.body.changes,
        request.user.mbId,
      );
      if (outcome.result === 'quote-not-found') return reply.notFound('견적을 찾을 수 없습니다');
      if (outcome.result === 'rejected') {
        return reply.status(409).send({
          error: ADMIN_BOM_RFQ_SELECTIONS_REJECTED,
          message: `선정할 수 없는 행이 ${String(outcome.failures.length)}개 있어 아무것도 적용하지 않았습니다 — 회신과 공급사 시세를 새로고침해 주세요.`,
          failures: outcome.failures,
        });
      }
      if (outcome.result !== 'ok') return reply.status(409).send(selectionGuardReply(outcome));
      return { result: true as const, data: { applied: outcome.applied } };
    },
  );

  fastify.post(
    '/bom-quotes/:id/rfq-selection',
    {
      schema: {
        params: IdParams,
        body: AdminBomRfqSelectionBody,
        response: { 200: AdminBomRfqSelectionResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const outcome = await applyAdminRfqSelections(
        request.params.id,
        [request.body],
        request.user.mbId,
      );
      if (outcome.result === 'quote-not-found') return reply.notFound('견적을 찾을 수 없습니다');
      if (outcome.result === 'rejected') {
        const reason = outcome.failures[0]?.reason ?? 'item-not-found';
        return reply.status(409).send({
          error: reason.toUpperCase().replaceAll('-', '_'),
          message:
            reason === 'fx-unavailable'
              ? '외화 회신에 쓸 환율을 가져오지 못했습니다 — 비교 화면에서 환율을 입력한 뒤 선정해 주세요.'
              : '선정에 실패했습니다 — 회신과 공급사 시세를 새로고침해 주세요.',
        });
      }
      if (outcome.result !== 'ok') return reply.status(409).send(selectionGuardReply(outcome));
      return { result: true as const };
    },
  );

  done();
};
