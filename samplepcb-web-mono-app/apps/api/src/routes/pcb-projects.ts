import { createHash } from 'node:crypto';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Prisma, SpOrderSpec } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import {
  KNOWN_SPEC_KEYS,
  PcbProjectOrderRequest,
  PcbProjectPayload,
  PcbProjectQtyPatch,
  clampPcbProjectName,
} from '@sp/api-contract';
import type { PcbProjectPayloadType } from '@sp/api-contract';
import { calculateQuote } from '../pricing/engine';
import { displayEta } from '../pricing/metal-mask-eta';
import { getFreshPricingData } from '../pricing/live-pricing';
import { applyGerberPriceMode } from '../pricing/gerber-price-mode';
import { clientIp } from '../lib/client-ip';
import { buildOptionSummary } from '../lib/option-summary';
import { uploadToFileServer } from '../lib/file-server';
import type { UploadTarget } from '../lib/file-server';
import {
  TEMPLATE_ITEMS,
  deleteQuoteOption,
  getCartStates,
  loadOrderDeletedCartIds,
  getTemplateItem,
  insertCartRow,
  insertQuoteOption,
  selectCartRows,
  updateCartQuoteRow,
} from '../lib/g5-db';
import type { CartState } from '../lib/g5-db';
import { prisma } from '../lib/prisma';
import { getGerberPriceMode } from '../lib/sp-config';
import { loadPcbTrackFacts } from '../lib/pcb-case-delete';
import { purgeQuoteData, removeCartRow } from '../lib/quote-delete';
import { signedThumbUrl } from '../lib/thumb-url';

// ── POST /api/pcb-projects — 거버 담기 API (단일 multipart 호출) ────────────
// 거버 뷰어가 FormData(gerber + thumbnail + payload JSON)를 보내면:
//   ① payload Zod 검증  ② 견적 계산 + sp_quote 저장(가격은 서버만 계산)
//   ③ 파일서버 업로드 대행(pathToken 클라이언트 미노출)  ④ sp_order_spec + sp_file 저장
//   ⑤ flow=order & 가격 확정이면 g5_shop_cart INSERT — od_id 는 인증 브리지 JWT 의
//      cartId(= PHP 세션 ss_cart_id) 클레임 사용. cart.php 는 무변경으로 행이 보인다.
// 인증: 회원 전용(JWT 필수). 비회원 주문은 현재 미사용 — 확장 시 HANDOFF "비회원" 참고.

const FILE_SERVICE_TYPE = process.env.FILE_SERVICE_TYPE ?? 'gerber';
const QUOTE_TTL_HOURS = 72;

interface ReceivedFile extends UploadTarget {
  field: string;
}

const findUnknownSpecKeys = (spec: PcbProjectPayloadType['spec']): string[] => {
  const known = new Set<string>(KNOWN_SPEC_KEYS);
  return Object.keys(spec).filter((key) => !known.has(key));
};

const ProjectIdParams = z.object({ id: z.string().regex(/^\d+$/) });

// spec 을 장바구니에 담는 공통 경로(옵션 행 실등록 + cart INSERT + spec.ctId 갱신).
// /:id/cart(장바구니 담기)와 /order(바로 주문)가 공유한다.
const addSpecToCart = async (
  spec: SpOrderSpec,
  price: number,
  cartId: string,
  ip: string,
  log: FastifyBaseLogger,
): Promise<{ ctId: number } | { error: 'TEMPLATE_ITEM_MISSING' | 'CART_INSERT_FAILED' }> => {
  const item = await getTemplateItem(spec.category);
  if (item === null) {
    log.error({ category: spec.category }, '템플릿 상품 없음 — seed-template-items 실행 필요');
    return { error: 'TEMPLATE_ITEM_MISSING' };
  }
  // 이전 담기의 잔존 옵션 행이 있을 수 있어(카트 행만 삭제된 경우) 선삭제로 멱등 보장
  await deleteQuoteOption(item.itId, spec.quoteId);
  await insertQuoteOption(item.itId, spec.quoteId, price);
  let ctId: number;
  try {
    ctId = await insertCartRow({
      odId: cartId,
      mbId: spec.mbId ?? '',
      item,
      itemName: `${item.itName} · ${spec.projectName}`,
      ioId: spec.quoteId,
      price,
      option: buildOptionSummary(spec.specJson as PcbProjectPayloadType['spec'], spec.qty),
      ip,
    });
  } catch (err) {
    await deleteQuoteOption(item.itId, spec.quoteId).catch(() => undefined);
    log.error({ err }, 'g5_shop_cart INSERT 실패 (견적관리 담기)');
    return { error: 'CART_INSERT_FAILED' };
  }
  await prisma.spOrderSpec.update({ where: { id: spec.id }, data: { ctId } });
  return { ctId };
};

export const pcbProjectRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.post('/pcb-projects', async (request, reply) => {
    if (!request.isMultipart()) {
      return reply.badRequest('multipart/form-data 요청이어야 합니다');
    }

    // ── 회원 인증(필수) — 비회원 미사용 결정(2026-07-02). 거버는 제출 전
    //    GET /spcb/api/me 로 토큰을 받아 Authorization 헤더로 전달한다.
    //    본문(거버 최대 100MB)을 메모리에 올리기 전에 토큰부터 본다(헤더만 읽는다).
    try {
      await request.jwtVerify();
    } catch {
      return reply.unauthorized('로그인이 필요합니다');
    }

    // ── multipart 수신 ──
    const files: ReceivedFile[] = [];
    let rawPayload: string | undefined;
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        files.push({
          field: part.fieldname,
          filename: part.filename,
          mimetype: part.mimetype,
          buffer: await part.toBuffer(),
        });
      } else if (part.fieldname === 'payload' && typeof part.value === 'string') {
        rawPayload = part.value;
      }
    }
    const gerber = files.find((f) => f.field === 'gerber');
    if (rawPayload === undefined) return reply.badRequest('payload 파트가 없습니다');
    if (gerber === undefined) return reply.badRequest('gerber 파일 파트가 없습니다');

    // ── payload 검증 ──
    let payloadJson: unknown;
    try {
      payloadJson = JSON.parse(rawPayload);
    } catch {
      return reply.badRequest('payload 가 유효한 JSON 이 아닙니다');
    }
    const parsed = PcbProjectPayload.safeParse(payloadJson);
    if (!parsed.success) {
      return reply.status(400).send({
        result: false,
        error: 'PAYLOAD_SCHEMA_MISMATCH',
        issues: parsed.error.issues,
      });
    }
    const payload = parsed.data;
    const unknownSpecKeys = findUnknownSpecKeys(payload.spec);

    const mbId = request.user.mbId;
    const cartId = request.user.cartId;

    // ── 견적 계산 (가격은 서버 재계산이 유일한 진실 — 클라이언트 가격 미수신) ──
    // 가격표는 라이브 pricing_data.json — 거버 뷰어가 방금 보여준 가격과 같은 표.
    const rawQuote = calculateQuote(
      {
        category: payload.category,
        orderCategory: payload.orderCategory,
        qty: payload.qty,
        spec: payload.spec,
      },
      await getFreshPricingData(request.log),
    );
    // 거버 가격 해석 모드 정규화 — supply 면 부가세 10% 를 얹어 포함 총액으로(이후 하류 정합).
    const quote = {
      ...rawQuote,
      listPrice: applyGerberPriceMode(rawQuote.listPrice, await getGerberPriceMode()),
    };
    const quoteStatus = payload.flow === 'rfq' || quote.listPrice === null ? 'rfq' : 'priced';

    // ── 파일서버 업로드 대행 — 실패 시 프로젝트를 만들지 않고 중단 ──
    const targets: UploadTarget[] = files.map((f) => ({
      buffer: f.buffer,
      filename: f.filename,
      mimetype: f.mimetype,
    }));
    let uploaded;
    try {
      uploaded = await uploadToFileServer(targets, FILE_SERVICE_TYPE);
    } catch (err) {
      request.log.error({ err }, 'file server upload failed');
      return reply.status(502).send({ result: false, error: 'FILE_UPLOAD_FAILED' });
    }

    // ── sp_quote + sp_order_spec + sp_file 저장 (한 트랜잭션) ──
    const specJson = payload.spec as Prisma.InputJsonValue;
    const specHash = createHash('sha256').update(JSON.stringify(payload.spec)).digest('hex');
    const now = new Date();
    const project = await prisma.$transaction(async (tx) => {
      const q = await tx.spQuote.create({
        data: {
          category: payload.category,
          orderCategory: payload.orderCategory,
          qty: payload.qty,
          specJson,
          specHash,
          autoPrice: quote.listPrice,
          eta: quote.eta === '' ? null : quote.eta,
          priceVersion: quote.priceVersion,
          expiresAt: new Date(now.getTime() + QUOTE_TTL_HOURS * 3600 * 1000),
        },
      });
      const spec = await tx.spOrderSpec.create({
        data: {
          mbId,
          quoteId: q.id,
          // 파일명이 컬럼 한계를 넘으면 **우리가 명시적으로** 자른다(여정 36호) — DB 에
          // 맡기면 환경에 따라 조용히 잘리거나 500 으로 터진다.
          projectName: clampPcbProjectName(payload.projectName),
          category: payload.category,
          orderCategory: payload.orderCategory,
          qty: payload.qty,
          message: payload.message === '' ? null : payload.message,
          specJson,
          quoteStatus,
        },
      });
      await tx.spFile.createMany({
        data: uploaded.map((u, i) => ({
          refType: 'sp_order_spec',
          refId: spec.id,
          uploadFileName: u.uploadFileName,
          originFileName: u.originFileName,
          pathToken: u.pathToken,
          size: BigInt(u.size),
          writeDate: now,
          fileType: files[i]?.field ?? null, // gerber | thumbnail
        })),
      });
      return { quote: q, spec };
    });

    // ── g5_shop_cart INSERT (flow=order & 가격 확정일 때만) ──
    // od_id = JWT cartId. 실패해도 프로젝트는 유효("견적 보관 중")하므로 요청을 죽이지 않고
    // cartAdded=false 로 알린다 — 파생 상태 설계 덕에 데이터 오염이 없다(HANDOFF 2장).
    let cartAdded = false;
    if (payload.flow === 'order' && quote.listPrice !== null) {
      if (cartId === undefined || cartId === '') {
        request.log.error({ mbId }, 'JWT 에 cartId 클레임이 없음 — me.php 브리지 확인 필요');
      } else {
        try {
          const item = await getTemplateItem(payload.category);
          if (item === null) {
            request.log.error({ category: payload.category }, '템플릿 상품 없음 — seed-template-items 실행 필요');
          } else {
            // 견적 옵션 행을 먼저 등록해야 코어 before_check_cart_price 의
            // 옵션가 재검증(shop.lib.php:2616~)이 정당하게 통과한다(g5-db.ts 참조).
            await insertQuoteOption(item.itId, project.quote.id, quote.listPrice);
            let ctId: number;
            try {
              ctId = await insertCartRow({
                odId: cartId,
                mbId,
                item,
                itemName: `${item.itName} · ${payload.projectName}`,
                ioId: project.quote.id,
                price: quote.listPrice,
                option: buildOptionSummary(payload.spec, payload.qty),
                ip: clientIp(request),
              });
            } catch (err) {
              // 카트 실패 시 고아 옵션 행 보상 삭제(실패해도 정리 배치가 수거)
              await deleteQuoteOption(item.itId, project.quote.id).catch(() => undefined);
              throw err;
            }
            await prisma.spOrderSpec.update({ where: { id: project.spec.id }, data: { ctId } });
            cartAdded = true;
          }
        } catch (err) {
          request.log.error({ err }, 'g5_shop_cart INSERT 실패 — 프로젝트는 견적 보관 상태로 유지');
        }
      }
    }

    request.log.info(
      {
        projectId: Number(project.spec.id),
        quoteId: project.quote.id,
        quoteStatus,
        price: quote.listPrice,
        mbId,
        cartAdded,
      },
      'pcb-project created',
    );

    return {
      result: true as const,
      data: {
        projectId: Number(project.spec.id),
        quoteId: project.quote.id,
        quoteStatus,
        price: quote.listPrice,
        eta: quote.eta,
        cartAdded,
        // 담기 성공 → 장바구니, 그 외(rfq/실패)는 견적관리(/shop/quotes)
        redirectUrl: cartAdded ? '/shop/cart.php' : '/shop/quotes',
        ...(unknownSpecKeys.length > 0 ? { unknownSpecKeys } : {}),
      },
    };
  });

  // ── GET /api/pcb-projects — 견적관리(/quotes)·보관함(/quotes-archive) 목록 ──
  // 본인(mbId) 프로젝트만. cartState 는 저장 안 하고 ct_id 조인 파생(HANDOFF 3장).
  //
  // 독립 모델: 한 건은 한 화면에만 보인다.
  //   ctId 없음(active)          → 견적관리
  //   cart 행 존재(쇼핑/주문)     → 장바구니·주문내역 소관 (견적관리 미노출)
  //   status='deleted'           → 보관함(지난 견적)
  // ctId 가 찍혔는데 cart 행이 없다 = 사용자가 코어 cartupdate 로 장바구니에서 삭제한 것
  // → 목록 조회 시점에 status='deleted' 로 지연 반영(lazy reconcile)해 보관함으로 보낸다.
  // (PHP 코어는 비수정 — 파생 조회가 삭제 신호를 겸하므로 훅이 필요 없다.)
  // ※ 주문 완료 건의 cart 행은 코어가 주문 아이템으로 보존하므로 여기 걸리는 건
  //   사용자 삭제가 전부다. 운영자가 주문 cart 행을 지우는 예외가 있어도 소실되지 않고
  //   보관함에 남는다.
  fastify.get(
    '/pcb-projects',
    {
      schema: {
        querystring: z.object({
          status: z.enum(['active', 'deleted']).default('active'),
          quoteStatus: z.enum(['priced', 'rfq', 'quoted']).optional(),
        }),
      },
    },
    async (request, reply) => {
      try {
        await request.jwtVerify();
      } catch {
        return reply.unauthorized('로그인이 필요합니다');
      }
      const specs = await prisma.spOrderSpec.findMany({
        where: {
          mbId: request.user.mbId,
          status: request.query.status,
          ...(request.query.quoteStatus !== undefined
            ? { quoteStatus: request.query.quoteStatus }
            : {}),
        },
        orderBy: { id: 'desc' },
      });
      const cartStates = await getCartStates(
        specs.map((s) => s.ctId).filter((id): id is number => id !== null),
      );

      let visible = specs;
      if (request.query.status === 'active') {
        // 주문이 통째로 지워진 건(ct_status='삭제') → **견적으로 되돌린다**(여정 34호).
        // 장바구니에서 뺀 것(행 자체가 사라짐)과 구별해야 한다: 그건 "이 견적 안 살래"라
        // 보관함이 맞지만, 이건 거래만 취소된 것이고 견적은 여전히 유효하다. 앵커(ctId)를
        // 비워야 견적관리에 다시 서고 담기·주문도 열린다 — 안 그러면 견적이 목록 어디에도
        // 없이 사라져 고객은 거버 업로드부터 전부 다시 해야 한다.
        const orderDeleted = await loadOrderDeletedCartIds(
          specs.map((s) => s.ctId).filter((id): id is number => id !== null),
        );
        const revived = specs.filter((s) => s.ctId !== null && orderDeleted.has(s.ctId));
        if (revived.length > 0) {
          await prisma.spOrderSpec.updateMany({
            where: { id: { in: revived.map((s) => s.id) } },
            data: { ctId: null },
          });
        }
        const revivedIds = new Set(revived.map((s) => s.id.toString()));

        // 장바구니에서 삭제된 건 → 보관함으로 지연 반영 (ctId 는 이력으로 보존)
        const removedFromCart = specs.filter(
          (s) => s.ctId !== null && !cartStates.has(s.ctId) && !revivedIds.has(s.id.toString()),
        );
        if (removedFromCart.length > 0) {
          await prisma.spOrderSpec.updateMany({
            where: { id: { in: removedFromCart.map((s) => s.id) } },
            data: { status: 'deleted' },
          });
        }
        // 견적관리에는 순수 견적(ctId 없음)만 — 담김/주문됨은 장바구니·주문내역에서.
        // 방금 되살린 건은 메모리상 ctId 가 옛값이라 함께 세운다.
        visible = specs.filter((s) => s.ctId === null || revivedIds.has(s.id.toString()));
      }

      const quotes = await prisma.spQuote.findMany({
        where: { id: { in: visible.map((s) => s.quoteId) } },
        select: { id: true, autoPrice: true, eta: true },
      });
      const quoteById = new Map(quotes.map((q) => [q.id, q]));
      // 거버 썸네일 — pathToken 미노출 원칙에 따라 서명 프록시 URL 로 발급(lib/thumb-url.ts)
      const thumbs = await prisma.spFile.findMany({
        where: {
          refType: 'sp_order_spec',
          refId: { in: visible.map((s) => s.id) },
          fileType: 'thumbnail',
        },
        orderBy: { id: 'asc' },
        select: { id: true, refId: true },
      });
      const thumbByRef = new Map<string, bigint>();
      for (const t of thumbs) {
        if (!thumbByRef.has(t.refId.toString())) thumbByRef.set(t.refId.toString(), t.id);
      }
      return {
        result: true as const,
        data: {
          items: visible.map((s) => {
            const quote = quoteById.get(s.quoteId);
            const cartState: CartState =
              s.ctId !== null ? (cartStates.get(s.ctId) ?? 'none') : 'none';
            const thumbId = thumbByRef.get(s.id.toString());
            return {
              thumbnailUrl: thumbId !== undefined ? signedThumbUrl(thumbId) : null,
              projectId: Number(s.id),
              quoteId: s.quoteId,
              projectName: s.projectName,
              category: s.category,
              orderCategory: s.orderCategory,
              qty: s.qty,
              optionSummary: buildOptionSummary(
                s.specJson as PcbProjectPayloadType['spec'],
                s.qty,
              ),
              message: s.message,
              quoteStatus: s.quoteStatus,
              price: s.finalPrice ?? quote?.autoPrice ?? null,
              // 보관함(지난 견적)은 기록이라 저장값 그대로 둔다.
              eta:
                s.status === 'active'
                  ? displayEta({ ...s, eta: quote?.eta ?? null })
                  : (quote?.eta ?? null),
              cartState,
              createdAt: s.createdAt.toISOString(),
            };
          }),
        },
      };
    },
  );

  // ── GET /api/pcb-projects/cart-thumbs — 장바구니 카드 대표 썸네일 ───────────
  // cart.php 는 GROUP BY it_id 집계 카드(코어 삭제/수정이 it_id 단위라 못 푼다)여서
  // 견적과 1:1 매핑이 없다 → 템플릿(it_id)별 첫 담김 견적(ctId 오름차순)의 거버
  // 썸네일을 대표로 내려주고, cart.php 의 JS 가 템플릿 이미지를 이걸로 교체한다.
  // (Fastify 는 정적 세그먼트가 :id 파라미터 라우트보다 우선 매칭된다.)
  fastify.get('/pcb-projects/cart-thumbs', async (request, reply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.unauthorized('로그인이 필요합니다');
    }
    const specs = await prisma.spOrderSpec.findMany({
      where: { mbId: request.user.mbId, status: 'active', ctId: { not: null } },
      orderBy: { ctId: 'asc' },
      select: { id: true, ctId: true, category: true },
    });
    const states = await getCartStates(
      specs.map((s) => s.ctId).filter((id): id is number => id !== null),
    );
    const inCart = specs.filter((s) => s.ctId !== null && states.get(s.ctId) === 'cart');
    const thumbs = await prisma.spFile.findMany({
      where: {
        refType: 'sp_order_spec',
        refId: { in: inCart.map((s) => s.id) },
        fileType: 'thumbnail',
      },
      orderBy: { id: 'asc' },
      select: { id: true, refId: true },
    });
    const thumbByRef = new Map<string, bigint>();
    for (const t of thumbs) {
      if (!thumbByRef.has(t.refId.toString())) thumbByRef.set(t.refId.toString(), t.id);
    }
    const byItId: Record<string, string> = {};
    for (const s of inCart) {
      const itId = TEMPLATE_ITEMS[s.category.toLowerCase()];
      if (itId === undefined || byItId[itId] !== undefined) continue;
      const thumbId = thumbByRef.get(s.id.toString());
      if (thumbId !== undefined) byItId[itId] = signedThumbUrl(thumbId);
    }
    return { result: true as const, data: { thumbs: byItId } };
  });

  // ── GET /api/pcb-projects/cart-items — 장바구니 견적 카드 보강 데이터 ────────
  // cart.php(테마)는 g5_shop_cart 만 알아 실수량·projectId·견적상태를 모른다.
  // ct_id 별로 이 값을 내려주면 장바구니 JS 가 견적 카드에 수량 입력(→PATCH 재견적)·
  // 주문(→/order)·삭제(→DELETE)·거버 썸네일을 ct_id 단위로 붙인다.
  // (정적 세그먼트라 Fastify 가 :id 파라미터 라우트보다 먼저 매칭.)
  fastify.get('/pcb-projects/cart-items', async (request, reply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.unauthorized('로그인이 필요합니다');
    }
    const specs = await prisma.spOrderSpec.findMany({
      where: { mbId: request.user.mbId, status: 'active', ctId: { not: null } },
      orderBy: { ctId: 'asc' },
    });
    const states = await getCartStates(
      specs.map((s) => s.ctId).filter((id): id is number => id !== null),
    );
    const inCart = specs.filter((s) => s.ctId !== null && states.get(s.ctId) === 'cart');
    const quotes = await prisma.spQuote.findMany({
      where: { id: { in: inCart.map((s) => s.quoteId) } },
      select: { id: true, autoPrice: true, eta: true },
    });
    const quoteById = new Map(quotes.map((q) => [q.id, q]));
    const thumbs = await prisma.spFile.findMany({
      where: {
        refType: 'sp_order_spec',
        refId: { in: inCart.map((s) => s.id) },
        fileType: 'thumbnail',
      },
      orderBy: { id: 'asc' },
      select: { id: true, refId: true },
    });
    const thumbByRef = new Map<string, bigint>();
    for (const t of thumbs) {
      if (!thumbByRef.has(t.refId.toString())) thumbByRef.set(t.refId.toString(), t.id);
    }
    return {
      result: true as const,
      data: {
        items: inCart.map((s) => {
          const quote = quoteById.get(s.quoteId);
          const thumbId = thumbByRef.get(s.id.toString());
          return {
            ctId: s.ctId,
            projectId: Number(s.id),
            projectName: s.projectName,
            category: s.category,
            qty: s.qty,
            quoteStatus: s.quoteStatus,
            price: s.finalPrice ?? quote?.autoPrice ?? null,
            eta: displayEta({ ...s, eta: quote?.eta ?? null }),
            optionSummary: buildOptionSummary(s.specJson as PcbProjectPayloadType['spec'], s.qty),
            thumbnailUrl: thumbId !== undefined ? signedThumbUrl(thumbId) : null,
          };
        }),
      },
    };
  });

  // ── POST /api/pcb-projects/:id/cart — [주문하기] 장바구니 담기 ──────────────
  // 가격 있는 프로젝트(자동견적 priced / 관리자 확정 quoted)만. 거버 직주문과 같은
  // INSERT 경로(io_price + 옵션 행 실등록) 재사용.
  fastify.post(
    '/pcb-projects/:id/cart',
    { schema: { params: ProjectIdParams } },
    async (request, reply) => {
      try {
        await request.jwtVerify();
      } catch {
        return reply.unauthorized('로그인이 필요합니다');
      }
      const cartId = request.user.cartId;
      if (cartId === undefined || cartId === '') {
        return reply.status(409).send({ result: false, error: 'NO_CART_ID' });
      }
      const spec = await prisma.spOrderSpec.findFirst({
        where: { id: BigInt(request.params.id), mbId: request.user.mbId, status: 'active' },
      });
      if (spec === null) return reply.notFound('프로젝트가 없습니다');

      const quote = await prisma.spQuote.findUnique({ where: { id: spec.quoteId } });
      const price = spec.finalPrice ?? quote?.autoPrice ?? null;
      if (price === null) {
        return reply.status(409).send({ result: false, error: 'NOT_PRICED' });
      }
      if (spec.ctId !== null) {
        const state = (await getCartStates([spec.ctId])).get(spec.ctId);
        if (state === 'cart') {
          return reply.status(409).send({ result: false, error: 'ALREADY_IN_CART' });
        }
        if (state === 'ordered') {
          // 재주문 흐름은 추후 결정 — 뼈대에서는 거부
          return reply.status(409).send({ result: false, error: 'ALREADY_ORDERED' });
        }
      }
      const added = await addSpecToCart(spec, price, cartId, clientIp(request), request.log);
      if ('error' in added) {
        const status = added.error === 'TEMPLATE_ITEM_MISSING' ? 500 : 502;
        return reply.status(status).send({ result: false, error: added.error });
      }
      return {
        result: true as const,
        data: { ctId: added.ctId, redirectUrl: '/shop/cart.php' },
      };
    },
  );

  // ── POST /api/pcb-projects/order — [바로 주문] 담기+선택 후 주문서 직행 ─────
  // 코어 "주문하기"(cartupdate act=buy: ct_select 세팅 → orderform.php)를 행 단위로
  // 재현한다. 이미 담긴 건은 그 행을 재사용하고, 부분 실패는 failed 로 보고하며 진행.
  fastify.post(
    '/pcb-projects/order',
    { schema: { body: PcbProjectOrderRequest } },
    async (request, reply) => {
      try {
        await request.jwtVerify();
      } catch {
        return reply.unauthorized('로그인이 필요합니다');
      }
      const cartId = request.user.cartId;
      if (cartId === undefined || cartId === '') {
        return reply.status(409).send({ result: false, error: 'NO_CART_ID' });
      }

      const failed: { projectId: number; error: string }[] = [];
      const ctIds: number[] = [];
      for (const id of request.body.ids) {
        const spec = await prisma.spOrderSpec.findFirst({
          where: { id: BigInt(id), mbId: request.user.mbId, status: 'active' },
        });
        if (spec === null) {
          failed.push({ projectId: id, error: 'NOT_FOUND' });
          continue;
        }
        const quote = await prisma.spQuote.findUnique({ where: { id: spec.quoteId } });
        const price = spec.finalPrice ?? quote?.autoPrice ?? null;
        if (price === null) {
          failed.push({ projectId: id, error: 'NOT_PRICED' });
          continue;
        }
        if (spec.ctId !== null) {
          const state = (await getCartStates([spec.ctId])).get(spec.ctId);
          if (state === 'ordered') {
            failed.push({ projectId: id, error: 'ALREADY_ORDERED' });
            continue;
          }
          if (state === 'cart') {
            ctIds.push(spec.ctId); // 이미 담긴 행 재사용
            continue;
          }
        }
        const added = await addSpecToCart(spec, price, cartId, clientIp(request), request.log);
        if ('error' in added) {
          failed.push({ projectId: id, error: added.error });
          continue;
        }
        ctIds.push(added.ctId);
      }

      if (ctIds.length === 0) {
        return reply.status(409).send({ result: false, error: 'NO_ORDERABLE_ITEMS', failed });
      }
      await selectCartRows(cartId, ctIds);
      return {
        result: true as const,
        data: {
          orderedCtIds: ctIds,
          redirectUrl: '/shop/orderform.php',
          ...(failed.length > 0 ? { failed } : {}),
        },
      };
    },
  );

  // ── PATCH /api/pcb-projects/:id — 수량 수정(서버 재견적) ────────────────────
  // 관리자 확정(quoted)은 수량 변경 시 확정가 의미가 사라지므로 거부(재확정 플로우는 2차).
  // 담김(cart)이면 재견적 후 cart 행(io_id/io_price/ct_option)까지 새 견적에 맞춰
  //   동기화한다 — 장바구니에서 바로 수량을 바꿀 수 있게(코어 수량변경은 io_price 를
  //   선형(×수량)으로 다뤄 PCB 비선형 가격과 어긋나므로 서버 재견적만이 정답). ct_id
  //   단위로 직접 조작(한정 예외 ⑥, g5-db.ts). 주문됨(ordered)은 주문 기록이라 거부.
  fastify.patch(
    '/pcb-projects/:id',
    { schema: { params: ProjectIdParams, body: PcbProjectQtyPatch } },
    async (request, reply) => {
      try {
        await request.jwtVerify();
      } catch {
        return reply.unauthorized('로그인이 필요합니다');
      }
      const spec = await prisma.spOrderSpec.findFirst({
        where: { id: BigInt(request.params.id), mbId: request.user.mbId, status: 'active' },
      });
      if (spec === null) return reply.notFound('프로젝트가 없습니다');
      if (spec.quoteStatus === 'quoted') {
        return reply.status(409).send({ result: false, error: 'QUOTE_FINALIZED' });
      }
      // 담김 상태 확인 — cart 는 재견적 후 행 동기화, ordered 는 거부.
      let cartState: CartState = 'none';
      if (spec.ctId !== null) {
        cartState = (await getCartStates([spec.ctId])).get(spec.ctId) ?? 'none';
        if (cartState === 'ordered') {
          return reply.status(409).send({ result: false, error: 'ALREADY_ORDERED' });
        }
      }

      const qty = request.body.qty;
      const rawRequote = calculateQuote(
        {
          category: spec.category,
          orderCategory: spec.orderCategory,
          qty,
          spec: spec.specJson as PcbProjectPayloadType['spec'],
        },
        await getFreshPricingData(request.log),
      );
      // 거버 가격 해석 모드 정규화(생성과 동일 규칙) — 재견적도 동일 모드로 부가세 처리.
      const requote = {
        ...rawRequote,
        listPrice: applyGerberPriceMode(rawRequote.listPrice, await getGerberPriceMode()),
      };
      // 담긴 견적을 자동견적 불가(rfq) 수량으로 바꾸면 cart 행 금액을 유지할 수 없다 → 거부.
      if (cartState === 'cart' && requote.listPrice === null) {
        return reply.status(409).send({ result: false, error: 'REQUOTE_RFQ_IN_CART' });
      }
      const quoteStatus = requote.listPrice === null ? 'rfq' : 'priced';
      const oldQuoteId = spec.quoteId;
      const specJson = spec.specJson as Prisma.InputJsonValue;
      const updated = await prisma.$transaction(async (tx) => {
        // 견적 스냅샷은 불변 — 재견적은 새 quoteId 발급으로 기록을 남긴다
        const q = await tx.spQuote.create({
          data: {
            category: spec.category,
            orderCategory: spec.orderCategory,
            qty,
            specJson,
            specHash: createHash('sha256').update(JSON.stringify(spec.specJson)).digest('hex'),
            autoPrice: requote.listPrice,
            eta: requote.eta === '' ? null : requote.eta,
            priceVersion: requote.priceVersion,
            expiresAt: new Date(Date.now() + QUOTE_TTL_HOURS * 3600 * 1000),
          },
        });
        await tx.spOrderSpec.update({
          where: { id: spec.id },
          data: { qty, quoteId: q.id, quoteStatus },
        });
        return q;
      });

      // 담긴 견적이면 cart 행·옵션 행을 새 견적(새 quoteId)에 맞춰 동기화.
      // 순서: 새 옵션 행 등록 → cart 행이 새 옵션을 가리키도록 UPDATE → 옛 옵션 행 삭제
      //       (cart 행이 항상 실재하는 옵션 행을 참조 → 코어 재검증 통과).
      if (cartState === 'cart' && spec.ctId !== null && requote.listPrice !== null) {
        const item = await getTemplateItem(spec.category);
        if (item !== null) {
          try {
            await insertQuoteOption(item.itId, updated.id, requote.listPrice);
            await updateCartQuoteRow(
              spec.ctId,
              updated.id,
              requote.listPrice,
              buildOptionSummary(spec.specJson as PcbProjectPayloadType['spec'], qty),
            );
            await deleteQuoteOption(item.itId, oldQuoteId);
          } catch (err) {
            request.log.error({ err, projectId: Number(spec.id) }, 'cart 행 재견적 동기화 실패');
            return reply.status(502).send({ result: false, error: 'CART_SYNC_FAILED' });
          }
        }
      }

      return {
        result: true as const,
        data: {
          qty,
          quoteId: updated.id,
          quoteStatus,
          price: requote.listPrice,
          eta: requote.eta === '' ? null : requote.eta,
          cartState,
        },
      };
    },
  );

  // ── DELETE /api/pcb-projects/:id — 견적 삭제 (2단계) ────────────────────────
  // active  → 소프트: status='deleted' 전환. 데이터·파일 보존, 보관함("지난 견적")에 노출.
  //           담김(cart)이면 cart 행·옵션 행을 ct_id 단위로 먼저 제거(장바구니에서 빼기)
  //           후 보관함으로 — 코어 seldelete 는 it_id 단위라 같은 템플릿 견적을 함께
  //           지우므로 sp-node 가 정밀 삭제(한정 예외 ⑥). 주문됨(ordered)은 거부.
  // deleted → 하드(보관함 [영구 삭제], 복원 없음): 관련 데이터 전부 파기.
  //           순서가 핵심 — 실파일(파일서버) 먼저, 전부 성공했을 때만 DB 삭제.
  //           반대로 하면 실패 시 pathToken 이 사라져 고아 파일이 영구히 남는다.
  //           실패 시 spec 을 건드리지 않고 502 → 사용자가 다시 누르면 그대로 재시도(멱등).
  //           과거 재견적 sp_quote 스냅샷은 역참조가 없어 여기서 못 지운다(만료분 정리는 별도 과제).
  fastify.delete(
    '/pcb-projects/:id',
    { schema: { params: ProjectIdParams } },
    async (request, reply) => {
      try {
        await request.jwtVerify();
      } catch {
        return reply.unauthorized('로그인이 필요합니다');
      }
      const spec = await prisma.spOrderSpec.findFirst({
        where: {
          id: BigInt(request.params.id),
          mbId: request.user.mbId,
          status: { in: ['active', 'deleted'] },
        },
      });
      if (spec === null) return reply.notFound('프로젝트가 없습니다');

      if (spec.status === 'active') {
        if (spec.ctId !== null) {
          const state = (await getCartStates([spec.ctId])).get(spec.ctId);
          if (state === 'ordered') {
            return reply.status(409).send({ result: false, error: 'ALREADY_ORDERED' });
          }
          if (state === 'cart') {
            // 장바구니에서 빼기 = cart 행·옵션 행 제거(ct_id 단위) 후 보관함으로.
            try {
              await removeCartRow(spec);
            } catch (err) {
              request.log.error({ err, projectId: Number(spec.id) }, '장바구니 견적 행 삭제 실패');
              return reply.status(502).send({ result: false, error: 'CART_DELETE_FAILED' });
            }
          }
        }
        await prisma.spOrderSpec.update({ where: { id: spec.id }, data: { status: 'deleted' } });
        return {
          result: true as const,
          data: { projectId: Number(spec.id), status: 'deleted' as const },
        };
      }

      // ⚠ 협력 트랙 가드 — 보관함 건이라도 관리자가 협력사 RFQ·발주를 진행했다면 영구
      //   삭제는 막는다. RFQ 는 주문 전(비담김) 스펙에도 보낼 수 있어(D10 게이트) 고객이
      //   보관함에서 한 번 더 지우면 협력사에 메일이 나간 견적요청이 통째로 cascade 로
      //   사라졌다(2026-08-06 실측). 관리자 삭제의 PO_ISSUED·SHIPMENT_EXISTS 차단과 같은
      //   위계 — 상대가 있는 기록은 고객 단독으로 없앨 수 없다.
      const track = (await loadPcbTrackFacts([spec.id])).get(spec.id.toString());
      if (track !== undefined && track.rfqs + track.pos + track.shipments > 0) {
        return reply
          .status(409)
          .send({ result: false, error: 'PARTNER_TRACK_ACTIVE' });
      }

      // 하드 삭제 — 실파일 먼저 → 전부 성공 시에만 DB(순서 불변식은 purgeQuoteData 캡슐화).
      try {
        await purgeQuoteData(spec);
      } catch (err) {
        request.log.error({ err, projectId: Number(spec.id) }, '영구 삭제 실패 — spec 보존(재시도 가능)');
        return reply.status(502).send({ result: false, error: 'FILE_DELETE_FAILED' });
      }
      return {
        result: true as const,
        data: { projectId: Number(spec.id), status: 'purged' as const },
      };
    },
  );

  done();
};
