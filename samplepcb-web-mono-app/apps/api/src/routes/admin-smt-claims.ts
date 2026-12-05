import { z } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import {
  AdminSmtClaimCreateBody,
  AdminSmtClaimListQuery,
  AdminSmtClaimListResponse,
  AdminSmtClaimOrderResponse,
  AdminSmtClaimReworkBody,
  AdminSmtClaimTransitionBody,
  ApiError,
  SMT_CLAIM_ERROR_LABELS,
  SmtClaimResponse,
} from '@sp/api-contract';
import type { SmtClaimError, SmtClaimViewType } from '@sp/api-contract';
import { downloadFromFileServer } from '../lib/file-server';
import { getOrdererContactByOdId } from '../lib/g5-db';
import { sendPcbMail } from '../lib/pcb-rfq-email';
import {
  createSmtClaim,
  getSmtClaimFileDownload,
  listAdminSmtClaims,
  loadSmtClaimsOfOrder,
  moveSmtClaimRework,
  transitionSmtClaim,
} from '../lib/smartsmt-claim';
import { buildSmtClaimDecidedEmail, buildSmtClaimReceivedEmail } from '../lib/smartsmt-claim-email';

// ── /api/admin/smt — SMT 의뢰의 클레임 · A/S (docs/SMARTSMT_INTEGRATION.md §13.14) ───────────────
// 접수(고객 · 대리) → 검토 시작 → 종결(재작업 · 환불 협의 · 안내) 또는 처리 불가 → 재작업이면 진행을 한 칸씩 적는다.
// 주문 취소 · 환불은 여기서 실행하지 않는다 — 판정과 기록이다(실행은 통합 주문에서).

const IdParams = z.object({ id: z.coerce.bigint() });
const FileParams = z.object({ id: z.coerce.bigint(), fileId: z.coerce.bigint() });

const failStatus = (error: SmtClaimError): 404 | 409 => (error === 'NOT_FOUND' ? 404 : 409);

/** 고객에게 알린다 — 수신처는 주문할 때의 메일(od_email). 실패해도 처리는 성립한다(원장에 남는다). */
function notify(log: FastifyBaseLogger, claim: SmtClaimViewType, kind: 'received' | 'decided', sentBy: string): void {
  void (async () => {
    const contact = await getOrdererContactByOdId(claim.odId);
    const customerName = contact?.name ?? '고객';
    const mail =
      kind === 'received'
        ? buildSmtClaimReceivedEmail({
            customerName,
            projectName: claim.title,
            odId: claim.odId,
            claimId: claim.id,
            kind: claim.kind,
            affectedQty: claim.affectedQty,
            orderedQty: claim.orderedQty,
            byAdmin: true,
          })
        : buildSmtClaimDecidedEmail({
            customerName,
            projectName: claim.title,
            odId: claim.odId,
            claimId: claim.id,
            resolved: claim.status === 'resolved',
            resolutionKind: claim.resolutionKind,
            response: claim.adminResponse ?? '',
          });
    await sendPcbMail(log, contact?.email, mail, {
      kind: kind === 'received' ? 'smt_claim_received' : 'smt_claim_decided',
      refType: 'smt_order',
      refId: BigInt(claim.orderRowId),
      sentBy,
      params: { claimId: String(claim.id), status: claim.status },
    });
  })().catch((err: unknown) => {
    log.warn({ err }, 'smartsmt: 클레임 메일을 보내지 못했습니다');
  });
}

export const adminSmtClaimRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.requireAdmin);

  // 의뢰를 가로지르는 목록 — SMT 메뉴 「클레임」.
  fastify.get(
    '/smt/claims',
    { schema: { querystring: AdminSmtClaimListQuery, response: { 200: AdminSmtClaimListResponse } } },
    async (request, reply) => {
      const { page, pageSize, tab } = request.query;
      const { items, total, counts } = await listAdminSmtClaims(tab, page, pageSize);
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: { items, total, page, pageSize, counts } };
    },
  );

  // 그 의뢰의 클레임 — SMT 상세의 카드.
  fastify.get(
    '/smt/orders/:id/claims',
    { schema: { params: IdParams, response: { 200: AdminSmtClaimOrderResponse, 404: ApiError } } },
    async (request, reply) => {
      const view = await loadSmtClaimsOfOrder(request.params.id);
      if (view === null) return reply.notFound(SMT_CLAIM_ERROR_LABELS.NOT_FOUND);
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: view };
    },
  );

  // 대리 접수 — 전화 · 메일로 받은 것을 담당자가 적는다. 고객에게 접수 확인 메일이 간다.
  fastify.post(
    '/smt/orders/:id/claims',
    { schema: { params: IdParams, body: AdminSmtClaimCreateBody, response: { 200: SmtClaimResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await createSmtClaim(request.params.id, { ...request.body, createdByRole: 'admin', createdBy: request.user.mbId }, null);
      if (!result.ok) return reply.status(failStatus(result.error)).send({ error: result.error, message: SMT_CLAIM_ERROR_LABELS[result.error] });
      notify(request.log, result.claim, 'received', request.user.mbId);
      return { result: true as const, data: { claim: result.claim } };
    },
  );

  // 판정 전이 — 검토 시작 · 처리 완료(재작업 · 환불 협의 · 안내) · 처리 불가. 종결하면 고객에게 회신 메일이 간다.
  fastify.patch(
    '/smt/claims/:id',
    { schema: { params: IdParams, body: AdminSmtClaimTransitionBody, response: { 200: SmtClaimResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await transitionSmtClaim(request.params.id, request.body, request.user.mbId);
      if (!result.ok) return reply.status(failStatus(result.error)).send({ error: result.error, message: SMT_CLAIM_ERROR_LABELS[result.error] });
      if (request.body.action !== 'start_review') notify(request.log, result.claim, 'decided', request.user.mbId);
      request.log.info({ claimId: result.claim.id, action: request.body.action, by: request.user.mbId }, 'smartsmt: 클레임 판정');
      return { result: true as const, data: { claim: result.claim } };
    },
  );

  // 재작업 진행 — 회수 대기 → 회수 입고 → 재작업 중 → 재발송. 한 칸씩 올리고 내린다.
  fastify.post(
    '/smt/claims/:id/rework',
    { schema: { params: IdParams, body: AdminSmtClaimReworkBody, response: { 200: SmtClaimResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await moveSmtClaimRework(request.params.id, request.body, request.user.mbId);
      if (!result.ok) return reply.status(failStatus(result.error)).send({ error: result.error, message: SMT_CLAIM_ERROR_LABELS[result.error] });
      request.log.info({ claimId: result.claim.id, to: request.body.to, by: request.user.mbId }, 'smartsmt: 재작업 진행');
      return { result: true as const, data: { claim: result.claim } };
    },
  );

  // 고객이 올린 사진.
  fastify.get('/smt/claims/:id/files/:fileId', { schema: { params: FileParams } }, async (request, reply) => {
    const file = await getSmtClaimFileDownload(request.params.id, request.params.fileId);
    if (file === null) return reply.notFound('파일을 찾을 수 없습니다');
    const downloaded = await downloadFromFileServer(file.pathToken);
    if (downloaded === null) return reply.notFound('파일을 찾을 수 없습니다');
    return reply
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.originFileName)}`)
      .header('content-type', downloaded.contentType)
      .send(downloaded.buffer);
  });

  done();
};
