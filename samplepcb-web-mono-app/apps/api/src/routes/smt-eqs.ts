import { z } from 'zod';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import {
  ApiError,
  CustomerSmtEqAnswerBody,
  CustomerSmtEqAnswerResponse,
  CustomerSmtEqListQuery,
  CustomerSmtEqListResponse,
  CustomerSmtEqMineQuery,
  CustomerSmtEqMineResponse,
  SMT_EQ_ERROR_LABELS,
} from '@sp/api-contract';
import type { SmtEqError } from '@sp/api-contract';
import { getCartRowsByOdId } from '../lib/g5-db';
import { sendPcbMail } from '../lib/pcb-rfq-email';
import { prisma } from '../lib/prisma';
import { answerSmtEq, listCustomerSmtEqs, listMySmtEqs } from '../lib/smartsmt-eq';
import { buildSmtEqCustomerAnswerEmail, smtAdminQuoteUrl } from '../lib/smartsmt-eq-email';

// ── /api/smt/eqs — 고객 본인의 SMT 확인 요청 (docs/SMARTSMT_INTEGRATION.md §13.9) ───────────────
// 소비처는 sp-php 다 — 주문내역 상세(theme/sp-lite/shop/_smt_eq_section.php)와 마이페이지 「제조 확인」(spcb/pages/eq.php).
// 회원 JWT 의 mbId 로만 찾는다(의뢰의 주인). 회신은 주문내역 화면의 POST+CSRF 브리지(spcb/api/smt-eq-answer.php)가 부른다 —
// 메일 링크가 이 라우트를 직접 부르는 일은 없다(링크 프리페치로 회신이 자동 제출되는 사고를 막는 규칙, PCB D16 과 같다).

const IdParams = z.object({ id: z.coerce.bigint() });

/** 고객 어휘로 덮는다 — 남의 요청은 404 로 존재를 알리지 않는다. */
const customerError = (error: SmtEqError): { code: 400 | 404 | 409; message: string } => {
  switch (error) {
    case 'NOT_FOUND':
      return { code: 404, message: '확인 요청을 찾을 수 없습니다.' };
    case 'BAD_ANSWERS':
      return { code: 400, message: '모든 항목에 회신을 적어 주세요.' };
    case 'VERSION_CONFLICT':
      return { code: 409, message: '그사이 확인 내용이 바뀌었습니다 — 화면을 새로고침한 뒤 다시 적어 주세요.' };
    case 'ORDER_CLOSED':
      return { code: 409, message: '취소된 주문의 확인 요청입니다.' };
    default:
      return { code: 409, message: '이미 처리된 확인 요청입니다 — 화면을 새로고침해 주세요.' };
  }
};

export const smtEqRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.authenticate);

  // 그 주문의 확인 요청 — od_id → ct_id 는 g5 영역, 소유는 의뢰의 주인으로 다시 본다.
  fastify.get(
    '/smt/eqs',
    { schema: { querystring: CustomerSmtEqListQuery, response: { 200: CustomerSmtEqListResponse } } },
    async (request, reply) => {
      const rows = await getCartRowsByOdId(request.query.odId);
      const eqs = await listCustomerSmtEqs(
        rows.map((row) => row.ctId),
        request.user.mbId,
        request.query.odId,
      );
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: { eqs } };
    },
  );

  // 주문을 가로지르는 내 확인 요청 — 마이페이지. 회신은 여기서 하지 않는다(행은 주문 상세로 보낸다).
  fastify.get(
    '/smt/eqs/mine',
    { schema: { querystring: CustomerSmtEqMineQuery, response: { 200: CustomerSmtEqMineResponse } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: await listMySmtEqs(request.user.mbId, request.query.scope) };
    },
  );

  // 회신 — 항목마다 하나씩, 한 번만.
  fastify.post(
    '/smt/eqs/:id/answer',
    {
      schema: {
        params: IdParams,
        body: CustomerSmtEqAnswerBody,
        response: { 200: CustomerSmtEqAnswerResponse, 400: ApiError, 404: ApiError, 409: ApiError },
      },
    },
    async (request, reply) => {
      const result = await answerSmtEq(request.params.id, request.user.mbId, request.body);
      if (!result.ok) {
        const mapped = customerError(result.error);
        return reply.status(mapped.code).send({ error: result.error, message: mapped.message || SMT_EQ_ERROR_LABELS[result.error] });
      }

      // 담당자에게 알린다 — 회신을 놓치면 조립이 멈춘다. 수신처는 PCB 제조 확인의 회신 알림과 같다(자사 조직 메일).
      // 비어 있어도 발송 래퍼에 넘긴다 — 원장에 skipped 로 남는다.
      const adminEmail = (await prisma.spPartner.findFirst({ where: { type: 'house' } }))?.contactEmail;
      void sendPcbMail(
        request.log,
        adminEmail,
        buildSmtEqCustomerAnswerEmail({
          projectName: result.admin.title,
          customerId: request.user.mbId,
          topic: result.admin.topic,
          items: result.admin.items,
          adminUrl: result.admin.quoteRowId === null ? null : smtAdminQuoteUrl(result.admin.quoteRowId),
        }),
        {
          kind: 'smt_eq_customer_answer',
          refType: 'smt_order',
          refId: result.admin.orderRowId,
          sentBy: request.user.mbId,
          params: { eqId: String(result.admin.id), topic: result.admin.topic },
        },
      );
      return { result: true as const, data: { eq: result.eq } };
    },
  );

  done();
};
