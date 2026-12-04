import { z } from 'zod';
import type { FastifyBaseLogger } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import {
  AdminSmtEqCloseBody,
  AdminSmtEqCreateBody,
  AdminSmtEqListQuery,
  AdminSmtEqListResponse,
  AdminSmtEqOrderQuery,
  AdminSmtEqOrderResponse,
  AdminSmtEqResponse,
  ApiError,
  SMT_EQ_ERROR_LABELS,
} from '@sp/api-contract';
import type { AdminSmtEqType, SmtEqError } from '@sp/api-contract';
import { getMembersByIds } from '../lib/g5-db';
import { recordMailLog } from '../lib/mail-log';
import type { MailLogMeta } from '../lib/mail-log';
import { sendPcbMail } from '../lib/pcb-rfq-email';
import { cancelSmtEq, closeSmtEq, createSmtEq, listAdminSmtEqs, loadSmtEqsOfOrder } from '../lib/smartsmt-eq';
import { buildSmtEqCustomerRequestEmail } from '../lib/smartsmt-eq-email';

// ── /api/admin/smt — SMT 의뢰의 고객 확인 요청 (docs/SMARTSMT_INTEGRATION.md §13.9) ──────────────
// 한 회차형: 적어 보내기 → 고객 회신 → 확인 완료. 조립은 SMT 상세에서, 부품은 스마트 BOM 의 Case 에서 같은 라우트로 만든다
// (topic 이 가른다). PCB 제조 확인은 PCB 트랙의 라우트(admin-pcb-eq-reviews.ts)가 그대로 맡는다.

const IdParams = z.object({ id: z.coerce.bigint() });

const NOT_FOUND: readonly SmtEqError[] = ['NOT_FOUND'];

/**
 * 고객에게 알린다 — 의뢰의 주인(회원)의 메일 주소로. 주소를 모르면 건너뛰고 원장에 남긴다("알림이 왜 안 갔나"를 찾을 수 있게).
 * 발송은 응답을 기다리게 하지 않는다.
 */
async function notifyCustomer(log: FastifyBaseLogger, eq: AdminSmtEqType, odId: string | null, sentBy: string): Promise<void> {
  const meta: MailLogMeta = {
    kind: 'smt_eq_customer_request',
    refType: 'smt_order',
    refId: eq.orderRowId,
    sentBy,
    toMbId: eq.ownerMbId,
    params: { eqId: String(eq.id), topic: eq.topic, itemCount: eq.items.length },
  };
  let to = '';
  try {
    to = eq.ownerMbId === null ? '' : ((await getMembersByIds([eq.ownerMbId])).get(eq.ownerMbId)?.email ?? '');
  } catch (err) {
    log.warn({ err }, 'smartsmt: 확인 요청 메일 — 회원 조회 실패');
  }
  if (odId === null || to === '') {
    void recordMailLog(log, meta, {
      channel: 'email',
      status: 'skipped',
      reason: odId === null ? 'missing_order' : 'missing_recipient',
      recipient: to,
    });
    return;
  }
  void sendPcbMail(
    log,
    to,
    buildSmtEqCustomerRequestEmail({
      projectName: eq.title,
      odId,
      eqId: eq.id,
      topic: eq.topic,
      message: eq.message,
      itemCount: eq.items.length,
    }),
    meta,
  );
}

export const adminSmtEqRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.requireAdmin);

  // 의뢰를 가로지르는 목록 — SMT 메뉴 「발주·EQ」의 확인 요청 탭.
  fastify.get(
    '/smt/eqs',
    { schema: { querystring: AdminSmtEqListQuery, response: { 200: AdminSmtEqListResponse } } },
    async (request, reply) => {
      const { page, pageSize, tab } = request.query;
      const { items, total, counts } = await listAdminSmtEqs(tab, page, pageSize);
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: { items, total, page, pageSize, counts } };
    },
  );

  // 그 의뢰의 확인 요청 — SMT 상세의 카드(전부)와 스마트 BOM Case 의 카드(topic=parts)가 읽는다.
  fastify.get(
    '/smt/orders/:id/eqs',
    { schema: { params: IdParams, querystring: AdminSmtEqOrderQuery, response: { 200: AdminSmtEqOrderResponse, 404: ApiError } } },
    async (request, reply) => {
      const view = await loadSmtEqsOfOrder(request.params.id, request.query.topic);
      if (view === null) return reply.notFound(SMT_EQ_ERROR_LABELS.NOT_FOUND);
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: view };
    },
  );

  // 확인할 것을 적어 보낸다 — 만들면 곧 고객에게 나간다(메일 + 주문내역).
  fastify.post(
    '/smt/orders/:id/eqs',
    { schema: { params: IdParams, body: AdminSmtEqCreateBody, response: { 200: AdminSmtEqResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await createSmtEq(request.params.id, request.body, request.user.mbId, request.log);
      if (!result.ok) {
        if (NOT_FOUND.includes(result.error)) return reply.notFound(SMT_EQ_ERROR_LABELS.NOT_FOUND);
        return reply.status(409).send({ error: result.error, message: SMT_EQ_ERROR_LABELS[result.error] });
      }
      await notifyCustomer(request.log, result.eq, result.odId, request.user.mbId);
      return { result: true as const, data: { eq: result.eq } };
    },
  );

  // 확인을 마친다 — 회신 없이 마치면 메모가 필요하다(전화로 확인한 내용).
  fastify.post(
    '/smt/eqs/:id/close',
    { schema: { params: IdParams, body: AdminSmtEqCloseBody, response: { 200: AdminSmtEqResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await closeSmtEq(request.params.id, request.body.note, request.user.mbId, request.log);
      if (result.ok) return { result: true as const, data: { eq: result.eq } };
      if (NOT_FOUND.includes(result.error)) return reply.notFound(SMT_EQ_ERROR_LABELS.NOT_FOUND);
      return reply.status(409).send({ error: result.error, message: SMT_EQ_ERROR_LABELS[result.error] });
    },
  );

  // 요청을 거둔다 — 회신 대기일 때만.
  fastify.post(
    '/smt/eqs/:id/cancel',
    { schema: { params: IdParams, response: { 200: AdminSmtEqResponse, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const result = await cancelSmtEq(request.params.id, request.user.mbId, request.log);
      if (result.ok) return { result: true as const, data: { eq: result.eq } };
      if (NOT_FOUND.includes(result.error)) return reply.notFound(SMT_EQ_ERROR_LABELS.NOT_FOUND);
      return reply.status(409).send({ error: result.error, message: SMT_EQ_ERROR_LABELS[result.error] });
    },
  );

  done();
};
