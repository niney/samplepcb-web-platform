import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import {
  SmtMyOrderListQuery,
  SmtMyOrderListResponse,
  SmtOrderBatchBody,
  SmtOrderBatchError,
  SmtOrderBatchResponse,
} from '@sp/api-contract';
import type { SmtOrderBatchFailedType, SmtShopOrderState } from '@sp/api-contract';
import { clientIp } from '../lib/client-ip';
import { holdCarts, selectCartRows } from '../lib/g5-db';
import { smartsmtOpenUrl, smartsmtViewLinks } from '../lib/smartsmt-open';
import { listSmtOrdersOf, loadSmtOrderForCart } from '../lib/smartsmt-orders';
import { smtQuoteMatchesTracks } from '../lib/smartsmt-pricing';
import { SMT_PAYING_WAIT_SECONDS, loadSmtCarts, loadSmtShopLinks, orderSmtOrder, smtOrderformUrl } from '../lib/smartsmt-shop-order';
import type { SmtShopLink } from '../lib/smartsmt-shop-order';

// ── /api/smt/orders — 고객 본인의 SMT 의뢰 (docs/SMARTSMT_INTEGRATION.md §10 · §13) ───────────────
// 마이페이지 견적관리(sp-php /shop/quotes)가 PCB · 부품 견적과 함께 SMT 의뢰를 보이고, 확정된 의뢰를 주문하려고 부른다.
// 회원 JWT 의 mbId 로만 찾는다 — 다른 회원의 의뢰는 나오지 않는다. 금액은 부가세 포함 합계다.
// 견적서 본문은 싣지 않는다(관리자 전용 값이 들어 있다). 자세한 내용은 SmartSMT 화면(openUrl)에서 본다.

export const smtOrderRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.authenticate);

  fastify.get(
    '/smt/orders',
    { schema: { querystring: SmtMyOrderListQuery, response: { 200: SmtMyOrderListResponse } } },
    async (request, reply) => {
      const { total, items } = await listSmtOrdersOf(request.user.mbId, request.query.page, request.query.pageSize);
      // 주문 상태는 카트 줄에서 읽는다. 카트(영카트 DB)를 못 읽어도 목록은 뜨게 한다 — 그때는 '담지 않음'으로 보이고,
      // 주문을 누르면 서버가 다시 확인한다.
      let links = new Map<number, SmtShopLink>();
      try {
        links = await loadSmtShopLinks(items.flatMap((row) => (row.ctId === null ? [] : [row.ctId])));
      } catch (err) {
        request.log.warn({ err }, 'smt: 주문 상태를 읽지 못했습니다');
      }
      reply.header('cache-control', 'no-store');
      return {
        result: true as const,
        data: {
          total,
          items: items.map((row) => {
            const link = row.ctId === null ? undefined : links.get(row.ctId);
            const orderState: SmtShopOrderState = link?.state ?? 'none';
            return {
              orderId: row.orderId,
              title: row.title,
              processes: row.processes,
              quoteId: row.quoteId,
              requestedAt: row.requestedAt.toISOString(),
              reviewStatus: row.confirmed ? ('confirmed' as const) : ('reviewing' as const),
              estimatedTotal: row.estimatedTotal,
              confirmedTotal: row.confirmedTotal,
              currency: row.currency,
              openUrl: smartsmtOpenUrl(row.orderId),
              // 주문된 의뢰는 SmartSMT 가 작업 화면을 다시 열지 않는다(회신 12-21) — 확정 견적서(openUrl)만 남긴다.
              views: orderState === 'ordered' ? [] : smartsmtViewLinks(row.orderId),
              orderState,
              orderable: row.orderBlock === null && orderState !== 'ordered',
              odId: link?.odId ?? null,
            };
          }),
        },
      };
    },
  );

  // 주문 — 확정된 의뢰를 카트에 담고 주문서로 보낸다(부품 BOM 배치 주문과 같은 모양). 의뢰 하나 = 카트 1행.
  // 못 담은 의뢰는 failed 로 알리고 담긴 것만 진행한다. 전부 실패면 409. ct_select 는 담긴 줄 전체를 한 번에 고른다.
  // 그 장바구니를 맡고 한다(§29.10) — 다른 탭에서 결제를 처리하는 중에 줄을 더하거나 고르면 그 주문에 섞인다. 의뢰가 다른 장바구니(다른 로그인)에
  // 담겨 있으면 그것까지 **한 번에** 맡는다(§29.11).
  fastify.post(
    '/smt/orders/order',
    { schema: { body: SmtOrderBatchBody, response: { 200: SmtOrderBatchResponse, 409: SmtOrderBatchError } } },
    async (request, reply) => {
      const cartId = request.user.cartId;
      if (cartId === undefined || cartId === '') {
        return reply.status(409).send({ result: false as const, error: 'NO_CART_ID' });
      }
      const failed: SmtOrderBatchFailedType[] = [];
      const ctIds: number[] = [];
      const orderIds = [...new Set(request.body.orderIds)];
      const heldCarts = [cartId, ...(await loadSmtCarts(request.user.mbId, orderIds))];
      const placed = await holdCarts(heldCarts, SMT_PAYING_WAIT_SECONDS, async () => {
        for (const orderId of orderIds) {
          const found = await loadSmtOrderForCart(request.user.mbId, orderId);
          if (found === null) {
            failed.push({ orderId, error: 'NOT_FOUND' });
            continue;
          }
          // 보낸 견적에 박힌 PCB · 부품 금액이 지금 그 트랙의 확정가와 같은가(§13.8) — 다르면 확정 전으로 본다(담당자가 다시 보낸다).
          if (found.latestQuoteId !== null && !(await smtQuoteMatchesTracks(found.id, found.latestQuoteId))) {
            failed.push({ orderId, error: 'NOT_CONFIRMED' });
            continue;
          }
          const result = await orderSmtOrder(found.id, { title: found.title, mbId: request.user.mbId, cartId, ip: clientIp(request), heldCarts }, request.log);
          if (result.ok) ctIds.push(result.ctId);
          else failed.push({ orderId, error: result.error });
        }
        if (ctIds.length > 0) await selectCartRows(cartId, ctIds);
      });
      if (!placed.held) return reply.status(409).send({ result: false as const, error: 'ORDER_PAYING' });
      if (ctIds.length === 0) {
        return reply.status(409).send({
          result: false as const,
          error: 'NO_ORDERABLE_ITEMS',
          ...(failed.length > 0 ? { failed } : {}),
        });
      }
      request.log.info({ by: request.user.mbId, ctIds, failed: failed.length }, 'smt: 의뢰 주문 담기');
      return {
        result: true as const,
        data: { orderedCtIds: ctIds, redirectUrl: smtOrderformUrl, ...(failed.length > 0 ? { failed } : {}) },
      };
    },
  );

  done();
};
