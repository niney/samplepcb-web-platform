import type { FastifyRequest } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { SmartsmtEnvelope, SmartsmtErrorBody, SmartsmtInboundAccepted } from '@sp/api-contract';
import type { SmartsmtErrorBodyType, SmartsmtInboundReason } from '@sp/api-contract';
import { clientIp } from '../lib/client-ip';
import { recentSmtConfirmTold } from '../lib/smartsmt-confirm';
import { syncSmtPartsByOrderId } from '../lib/smartsmt-parts';
import {
  SMARTSMT_REASON_MESSAGES as MESSAGES,
  checkSmartsmtFiles,
  collectSmartsmtParts,
  recordSmartsmtReceive,
  saveSmartsmtQuote,
  smartsmtQuoteExists,
  summarizeSmartsmtEnvelope,
} from '../lib/smartsmt';
import type { SmartsmtParts, SmartsmtReceiveEntry } from '../lib/smartsmt';
import {
  SMARTSMT_PEER,
  SMARTSMT_SELF,
  readBearerToken,
  smartsmtSecret,
  verifySmartsmtToken,
} from '../lib/smartsmt-token';

// ── /api/smartsmt — SmartSMT 서버가 부르는 주소 (docs/SMARTSMT_INTEGRATION.md §4.4) ───────────
// 회원·관리자 JWT 가 아니라 SmartSMT 전용 토큰(Authorization: Bearer, HS256 2분)으로 인증한다.
// 인터넷에 열린 주소이므로 **본문을 읽기 전에**(onRequest) 인증을 끝낸다 — 인증되지 않은 요청이
// 큰 파일을 메모리에 올리지 못한다.
//
// 보내는 쪽은 재시도가 없고 2xx 만 성공으로 본다. 그래서:
//  · 거절은 인증·형식·번호 불일치·파일 대조 실패, 그리고 이미 주문된 의뢰(409 ORDER_LOCKED, docs §13)와 담당자가 확정한 의뢰에
//    그 확정을 보지 않고 보낸 것(409 CONFIRM_CHANGED, §33.1)뿐이다. 모르는 코드나 모르는 칸으로는 거절하지 않는다.
//  · 같은 quote_id 가 다시 오면 덮어쓰지 않고 2xx 로 답한다.
//  · 수신 시도는 성공·실패 모두 sp_smt_receive_log 에 남긴다(보내는 쪽 화면에는 HTTP_<코드> 만 뜬다).

/** 확정한 의뢰인데 본 확정(confirmed)도, 보내기 직전에 읽어 간 기록도 없다 — 수신 기록에서 "본 확정이 지금 확정과 다름"과 가려 본다. */
const CONFIRM_NOT_READ = '담당자가 확정한 의뢰입니다. 보내기 직전에 의뢰를 다시 읽고 보내 주십시오';

/** 요청이 온 때 — at 은 확정을 알려 준 기록과 견줄 시각, tick 은 걸린 시간을 재는 값이다. */
const arrivals = new WeakMap<object, { at: number; tick: number }>();
const arrivalOf = (request: FastifyRequest): { at: number; tick: number } => arrivals.get(request) ?? { at: Date.now(), tick: performance.now() };

const requestMeta = (request: FastifyRequest): Pick<SmartsmtReceiveEntry, 'bytes' | 'durationMs' | 'remoteAddr'> => {
  const length = Number(request.headers['content-length']);
  return {
    bytes: Number.isFinite(length) && length >= 0 ? length : null,
    durationMs: performance.now() - arrivalOf(request).tick,
    // nginx 뒤라 request.ip 는 언제나 127.0.0.1 이다 — 보낸 서버의 주소는 X-Real-IP 에서 읽는다.
    remoteAddr: clientIp(request),
  };
};

/** JSON 값 파트(envelope · state · confirmed)를 읽지 못했는가 — JSON 이 아니거나 한도(8MB)에서 잘렸다. */
const isBadJsonField = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'FST_INVALID_JSON_FIELD_ERROR';

/** multipart 한도 초과(파일·값·파트 수)인가. */
const isTooLarge = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const { code, statusCode } = error as { code?: unknown; statusCode?: unknown };
  return statusCode === 413 || (typeof code === 'string' && /_LIMIT$|TOO_LARGE/.test(code));
};

export const smartsmtInboundRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  /** 실패를 수신 기록에 남기고 응답 본문을 만든다. */
  const failure = async (
    request: FastifyRequest,
    httpStatus: number,
    reason: SmartsmtInboundReason,
    extra: { message?: string; quoteId?: string | null; orderId?: string | null; unauthenticated?: boolean } = {},
  ): Promise<SmartsmtErrorBodyType> => {
    const message = extra.message ?? MESSAGES[reason];
    await recordSmartsmtReceive(
      {
        result: httpStatus >= 500 ? 'failed' : 'rejected',
        reason,
        httpStatus,
        quoteId: extra.quoteId ?? null,
        orderId: extra.orderId ?? null,
        message,
        ...(extra.unauthenticated === true ? { unauthenticated: true } : {}),
        ...requestMeta(request),
      },
      request.log,
    );
    return { detail: { reason, message } };
  };

  // 견적서 전송 — envelope(JSON) + quote_id + order_id + state(작업 상태, 선택) + confirmed(보낸 창이 본 확정, 선택) + 파일(gerber_archive · bom · cpl …)
  fastify.post(
    '/smartsmt/quotes',
    {
      schema: {
        response: {
          200: SmartsmtInboundAccepted,
          400: SmartsmtErrorBody,
          401: SmartsmtErrorBody,
          409: SmartsmtErrorBody,
          413: SmartsmtErrorBody,
          502: SmartsmtErrorBody,
          503: SmartsmtErrorBody,
        },
      },
      // 인증은 본문보다 먼저. 비밀이 설정되지 않았으면 닫아 둔다(열어 두지 않는다).
      onRequest: async (request, reply) => {
        arrivals.set(request, { at: Date.now(), tick: performance.now() });
        const secret = smartsmtSecret();
        if (secret === null) {
          return reply.status(503).send(await failure(request, 503, 'NOT_CONFIGURED', { unauthenticated: true }));
        }
        const checked = verifySmartsmtToken(readBearerToken(request.headers.authorization), secret, {
          iss: SMARTSMT_PEER,
          aud: SMARTSMT_SELF,
        });
        if (!checked.ok) {
          return reply.status(401).send(await failure(request, 401, checked.reason, { unauthenticated: true }));
        }
        return undefined;
      },
    },
    async (request, reply) => {
      try {
        if (!request.isMultipart()) {
          return await reply.status(400).send(await failure(request, 400, 'INVALID_REQUEST'));
        }

        let parts: SmartsmtParts;
        try {
          parts = await collectSmartsmtParts(request);
        } catch (err) {
          request.log.warn({ err }, 'smartsmt: multipart 를 읽지 못했습니다');
          if (isTooLarge(err)) return await reply.status(413).send(await failure(request, 413, 'TOO_LARGE'));
          return await reply.status(400).send(
            await failure(
              request,
              400,
              'INVALID_REQUEST',
              isBadJsonField(err)
                ? { message: 'JSON 값 파트(envelope · state · confirmed)를 읽을 수 없습니다 — JSON 이 아니거나 8MB 를 넘습니다' }
                : {},
            ),
          );
        }
        if (parts.stateTooLarge) {
          return await reply.status(413).send(
            await failure(request, 413, 'TOO_LARGE', {
              message: '작업 상태(state)가 8MB 를 넘습니다',
              quoteId: parts.quoteId,
              orderId: parts.orderId,
            }),
          );
        }

        const parsed = SmartsmtEnvelope.safeParse(parts.envelope);
        if (!parsed.success) {
          const where = parsed.error.issues[0]?.path.join('.') ?? '';
          return await reply.status(400).send(
            await failure(request, 400, 'INVALID_ENVELOPE', {
              message: where === '' ? MESSAGES.INVALID_ENVELOPE : `${MESSAGES.INVALID_ENVELOPE} (${where})`,
              quoteId: parts.quoteId,
              orderId: parts.orderId,
            }),
          );
        }

        const summary = summarizeSmartsmtEnvelope(parsed.data);
        const ids = { quoteId: summary.quoteId, orderId: summary.orderId };
        if (
          (parts.quoteId !== null && parts.quoteId !== summary.quoteId) ||
          (parts.orderId !== null && parts.orderId !== summary.orderId)
        ) {
          return await reply.status(400).send(await failure(request, 400, 'ID_MISMATCH', ids));
        }

        const duplicate = async () => {
          await recordSmartsmtReceive(
            { result: 'duplicate', reason: null, httpStatus: 200, ...ids, message: null, ...requestMeta(request) },
            request.log,
          );
          return reply.status(200).send({ result: true as const, data: { ...ids, duplicate: true } });
        };
        // 이미 받은 견적 — 파일을 다시 올리지 않고 받은 것으로 답한다.
        if (await smartsmtQuoteExists(summary.quoteId)) return await duplicate();

        const files = checkSmartsmtFiles(summary.manifest, parts.files);
        if (!files.ok) {
          return await reply.status(400).send(await failure(request, 400, 'FILE_MISMATCH', { ...ids, message: files.message }));
        }

        // 고객이 본 확정 — 함께 왔으면 그것, 아니면 보내기 직전에 읽어 간 것(§33.1).
        if (parts.seenConfirm !== null) request.log.info({ ...ids, seen: parts.seenConfirm }, 'smartsmt: 견적에 본 확정이 함께 왔습니다');
        const seen = parts.seenConfirm ?? recentSmtConfirmTold(summary.orderId, arrivalOf(request).at);
        const saved = await saveSmartsmtQuote(
          {
            summary,
            // 글자로 왔으면 받은 글자 그대로, 객체로 왔으면(application/json 파트) 그 객체를 다시 글자로.
            envelopeText: parts.envelopeText ?? JSON.stringify(parts.envelope),
            source: 'push',
            files: parts.files,
            fileChecks: files.files,
            knownConfirm: seen,
            stateText: parts.stateText,
            receivedAt: new Date(),
          },
          request.log,
        );
        // 의뢰의 PCB · 메탈마스크 · 부품을 그 트랙의 Case 로 잇는다(§13.8). 못 이어도 수신은 성공이다.
        if (saved.saved) await syncSmtPartsByOrderId(summary.orderId, request.log);
        if (!saved.saved) {
          if (saved.reason === 'duplicate') return await duplicate();
          // 이미 주문된 의뢰 — 받지 않는다(docs §13). 보내는 쪽 화면에는 HTTP_409 가 뜬다.
          if (saved.reason === 'order_locked') {
            return await reply.status(409).send(await failure(request, 409, 'ORDER_LOCKED', ids));
          }
          // 담당자가 확정한 의뢰 — 확정을 그대로 둔다(§33.1). SmartSMT 화면은 이 사유를 「확정 견적 바뀜」으로 보인다.
          if (saved.reason === 'confirm_changed') {
            return await reply.status(409).send(
              await failure(request, 409, 'CONFIRM_CHANGED', seen === null ? { ...ids, message: CONFIRM_NOT_READ } : ids),
            );
          }
          return await reply.status(502).send(await failure(request, 502, 'FILE_STORE_FAILED', ids));
        }

        await recordSmartsmtReceive(
          {
            result: 'accepted',
            reason: null,
            httpStatus: 200,
            ...ids,
            message: parts.ignored.length === 0 ? null : `읽지 않은 파트: ${parts.ignored.join(', ')}`,
            ...requestMeta(request),
          },
          request.log,
        );
        return await reply.status(200).send({ result: true as const, data: { ...ids, duplicate: false } });
      } catch (err) {
        // 예상하지 못한 오류도 원장에 남긴다 — 보내는 쪽 화면에는 HTTP_500 만 뜬다. 본문은 전역 핸들러가 정한다.
        await recordSmartsmtReceive(
          { result: 'failed', reason: null, httpStatus: 500, message: '예상하지 못한 오류', ...requestMeta(request) },
          request.log,
        );
        throw err;
      }
    },
  );

  done();
};
