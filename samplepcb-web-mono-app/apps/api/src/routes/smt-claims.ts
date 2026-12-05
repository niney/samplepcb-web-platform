import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import {
  ApiError,
  CustomerSmtClaimListQuery,
  CustomerSmtClaimListResponse,
  CustomerSmtClaimMineQuery,
  CustomerSmtClaimMineResponse,
  SMT_CLAIM_ERROR_LABELS,
  SmtClaimCreateFields,
  SmtClaimResponse,
} from '@sp/api-contract';
import { getCartRowsByOdId, getOrdererContactByOdId } from '../lib/g5-db';
import { collectMultipart } from '../lib/market';
import { sendPcbMail } from '../lib/pcb-rfq-email';
import { createSmtClaim, listCustomerSmtClaims, listMySmtClaims, loadSmtClaim, toCustomerSmtClaim, uploadSmtClaimFile } from '../lib/smartsmt-claim';
import { buildSmtClaimReceivedEmail } from '../lib/smartsmt-claim-email';

// ── /api/smt/claims — 고객 본인의 SMT A/S 접수 (docs/SMARTSMT_INTEGRATION.md §13.14) ─────────────
// 소비처는 sp-php 다 — 주문내역 상세(theme/sp-lite/shop/_smt_claim_section.php)가 서버사이드로 읽고,
// 접수는 그 화면의 POST+CSRF 브리지(spcb/api/smt-claim-create.php)가 사진과 함께 multipart 로 넘긴다.
// 회원 JWT 의 mbId 로만 찾는다(의뢰의 주인). 남의 의뢰는 404 로 존재를 알리지 않는다.

/** 사진은 접수에 10장이면 충분하다 — 브리지도 같은 수에서 끊는다. */
const MAX_CLAIM_FILES = 10;

export const smtClaimRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.authenticate);

  // 그 주문의 SMT 의뢰마다 — 접수할 수 있는가와 접수 내역.
  fastify.get(
    '/smt/claims',
    { schema: { querystring: CustomerSmtClaimListQuery, response: { 200: CustomerSmtClaimListResponse } } },
    async (request, reply) => {
      const rows = await getCartRowsByOdId(request.query.odId);
      const orders = await listCustomerSmtClaims(
        rows.map((row) => row.ctId),
        request.user.mbId,
      );
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: { orders } };
    },
  );

  // 주문을 가로지르는 내 SMT A/S — 마이페이지. 접수는 여기서 하지 않는다(주문 상세로 보낸다).
  fastify.get(
    '/smt/claims/mine',
    { schema: { querystring: CustomerSmtClaimMineQuery, response: { 200: CustomerSmtClaimMineResponse } } },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      return { result: true as const, data: await listMySmtClaims(request.user.mbId, request.query.scope) };
    },
  );

  // 접수 — multipart(필드 + 사진 여러 장, 한 번에).
  fastify.post(
    '/smt/claims',
    { schema: { response: { 200: SmtClaimResponse, 400: ApiError, 404: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const { files, fields } = await collectMultipart(request);
      const parsed = SmtClaimCreateFields.safeParse(fields);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'BAD_CLAIM', message: '접수 내용을 확인해 주세요 — 유형 · 수량 · 증상 설명이 필요합니다.' });
      }
      const result = await createSmtClaim(
        parsed.data.orderRowId,
        {
          kind: parsed.data.kind,
          affectedQty: parsed.data.affectedQty,
          description: parsed.data.description,
          requestedRemedy: parsed.data.requestedRemedy,
          createdByRole: 'customer',
          createdBy: request.user.mbId,
        },
        request.user.mbId,
      );
      if (!result.ok) {
        if (result.error === 'NOT_FOUND') return reply.notFound('주문 건을 찾을 수 없습니다');
        return reply.status(409).send({ error: result.error, message: SMT_CLAIM_ERROR_LABELS[result.error] });
      }
      for (const file of files.slice(0, MAX_CLAIM_FILES)) {
        await uploadSmtClaimFile(BigInt(result.claim.id), file, 'CUSTOMER');
      }
      const claim = (await loadSmtClaim(BigInt(result.claim.id))) ?? result.claim;

      // 접수 확인 메일 — 수신처는 주문할 때의 메일(od_email). 실패해도 접수는 성립한다.
      const contact = await getOrdererContactByOdId(claim.odId);
      void sendPcbMail(
        request.log,
        contact?.email,
        buildSmtClaimReceivedEmail({
          customerName: contact?.name ?? request.user.mbId,
          projectName: claim.title,
          odId: claim.odId,
          claimId: claim.id,
          kind: claim.kind,
          affectedQty: claim.affectedQty,
          orderedQty: claim.orderedQty,
          byAdmin: false,
        }),
        {
          kind: 'smt_claim_received',
          refType: 'smt_order',
          refId: BigInt(claim.orderRowId),
          sentBy: request.user.mbId,
          params: { claimId: String(claim.id), odId: claim.odId },
        },
      );
      return { result: true as const, data: { claim: toCustomerSmtClaim(claim) } };
    },
  );

  done();
};
