import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  ADMIN_PCB_SHIPMENT_TABS,
  AdminPcbPoCreateBody,
  AdminPcbPoListResponse,
  AdminPcbPoPatchBody,
  AdminPcbPoWorkListQuery,
  AdminPcbPoWorkListResponse,
  AdminPcbShipmentWorkListResponse,
  AdminPcbShipCaseRefBody,
  ApiError,
  BomInvoiceData,
  PCB_PO_STATUS_LABELS,
  PCB_STENCIL_SUBMIT_BLOCKER_MESSAGES,
  PcbShipmentFileType,
  PCB_EQ_FILE_RECORD_MESSAGE,
  PcbEqReopenBody,
  PcbEqRequestBody,
  PcbInvoiceResponse,
  PcbPoActionResponse,
  PcbPoRejectBody,
  PcbShipmentAdvanceBody,
  PcbShipmentReceiveBody,
  asPcbEqFileType,
  PCB_SHIP_CONFIRM_LABEL,
  bomShipmentStatusLabel,
  canEditPcbEqFile,
  pcbEqRejectActionLabel,
  resolvePcbPoTrack,
} from '@sp/api-contract';
import { ADMIN_CASE_ORIGINS } from '@sp/api-contract';
import { matchesOrigin } from '../lib/smartsmt-part-gate';
import { prisma } from '../lib/prisma';
import {
  advancePcbPoEq,
  asPcbPoStatus,
  countPcbEqReplyFiles,
  createAdminPcbPo,
  deletePcbPo,
  deletePcbEqFile,
  isPcbEqFileLocked,
  getPcbEqFileDownload,
  getPcbEqFileType,
  loadAdminPcbPoWorkItems,
  loadAdminPcbPos,
  loadPcbPoWithPartner,
  patchPcbPo,
  pcbEqLockedMessage,
  pcbPoTrackOf,
  rejectPcbPoEq,
  reopenPcbPoEq,
  revertPcbPoEq,
  uploadPcbEqFile,
} from '../lib/pcb-po';
import { loadForwardedAnswerDigest } from '../lib/pcb-eq-review';
import { autoTranslateEqHistoryNote } from '../lib/ai/pcb-eq-translate';
import { loadHousePartnerName } from '../lib/pcb-rfq';
import {
  advancePcbShipment,
  buildPcbInvoiceDraft,
  deletePcbShipmentFile,
  ensurePcbShipment,
  findPcbShipmentByPo,
  getPcbShipmentFileDownload,
  loadAdminPcbShipmentWorkItems,
  loadAdminPcbShipmentsForPoIds,
  cancelPcbShipment,
  countPcbShipmentPos,
  confirmPcbShipmentShip,
  fillPcbShipmentCaseRef,
  receivePcbShipment,
  revertPcbShipment,
  savePcbInvoiceData,
  savePcbShipmentFile,
} from '../lib/pcb-shipment';
import { renderInvoiceXlsx } from '../lib/bom-invoice';
import {
  buildPcbCaseRefFilledEmail,
  buildPcbEqDecisionEmail,
  buildPcbPoIssuedEmail,
  buildPcbShipmentReceivedEmail,
  buildPcbShipmentTurnEmail,
  pcbPartnerPortalUrl,
  pcbPriceText,
  sendPcbMail,
} from '../lib/pcb-rfq-email';
import { collectMultipart } from '../lib/market';
import { downloadFromFileServer } from '../lib/file-server';
import { resolvePcbPortalCta } from '../lib/pcb-portal-cta';
import { autoStartEqAnalysis } from '../lib/ai/pcb-eq-runner';
import { resolvePcbDeliveryDateRange } from '../lib/pcb-delivery-filter';
import { kstDateStr } from '../lib/kst';

// ── PCB 발주서·EQ 관리자 라우트(P2) — docs/PCB_PARTNER_TRACK.md §5.4 ──────────
// 발행(paid 게이트)·조건 수정·삭제 + EQ 승인/반려/되돌리기(관리자=ORDERER, D3) +
// 횡단 워크큐(/pcb-pos). 전 라우트 requireAdmin.

const IdParams = z.object({ id: z.coerce.bigint() });
const PoParams = z.object({ id: z.coerce.bigint(), poId: z.coerce.bigint() });
const PoFileParams = z.object({
  id: z.coerce.bigint(),
  poId: z.coerce.bigint(),
  fileId: z.coerce.bigint(),
});

const CREATE_ERROR_MESSAGES: Record<string, { code: 400 | 409; message: string }> = {
  NOT_ORDERED: { code: 409, message: '고객 주문이 아직 없습니다 — 주문·결제 후 발주할 수 있습니다.' },
  ORDER_CLOSED: { code: 409, message: '완료·취소된 PCB 주문에는 발주서를 발행할 수 없습니다.' },
  NOT_PAID: { code: 409, message: '결제(입금) 확인 전입니다 — 입금 확인 후 발주할 수 있습니다.' },
  ALREADY_ISSUED: { code: 409, message: '이 협력사에게 이미 발주서가 있습니다.' },
  RFQ_MISMATCH: { code: 400, message: '견적행이 이 스펙·협력사와 일치하지 않습니다.' },
  RFQ_NOT_SELECTED: {
    code: 409,
    message: '선정되지 않은 회신입니다 — [선정] 후 발주하거나, 견적행 없이 조건을 직접 입력하세요.',
  },
  PRICE_REQUIRED: { code: 400, message: '발주가를 입력해 주세요(회신 견적이 없는 직접 발주).' },
  EXCHANGE_RATE_REQUIRED: { code: 400, message: '외화 발주에는 KRW 회계 환율이 필요합니다.' },
  REMITTANCE_DUE_REQUIRED: {
    code: 400,
    message: 'CUSTOM PAYMENT DATE에는 송금 예정일이 필요합니다.',
  },
};

export const adminPcbPoRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.requireAdmin);

  // 발주 패널 응답 — 발주서 + 소속 선적(P3 확장)을 함께 싣는다.
  const loadPanel = async (specId: bigint) => {
    const [pos, ids] = await Promise.all([
      loadAdminPcbPos(specId),
      prisma.spPcbPo.findMany({ where: { specId }, select: { id: true } }),
    ]);
    return { pos, shipments: await loadAdminPcbShipmentsForPoIds(ids.map((r) => r.id)) };
  };

  // 포털 CTA 분기(재점검 #15)는 lib/pcb-portal-cta.ts resolvePcbPortalCta 로 승격 —
  // EQ 결정에서 시작해 협력사향 포털 CTA 메일 전수(발주·선적·입고·A/S)가 공유한다.

  // ── GET /pcb-pos — 횡단 워크큐(경유 상위 제외한 실작업 단위) ────────────────
  fastify.get(
    '/pcb-pos',
    {
      schema: {
        querystring: AdminPcbPoWorkListQuery,
        response: { 200: AdminPcbPoWorkListResponse },
      },
    },
    async (request) => {
      // 확정 납기 필터는 발주서 축 DB 조회에서 먼저 적용한다. KST 날짜 양끝 포함이며
      // deliveryDate=null(납기 미정)은 Prisma 범위 조건에서 자연히 제외된다.
      const deliveryRange = resolvePcbDeliveryDateRange(
        request.query.deliveryFrom,
        request.query.deliveryTo,
      );
      const all = await loadAdminPcbPoWorkItems(deliveryRange);
      const q = request.query.q?.toLowerCase() ?? '';
      const filtered = all.filter(
        ({ item }) =>
          // 출처(§13.8) — SMT 메뉴의 탭은 SMT 의뢰의 파트만 본다. counts 도 거른 뒤에 센다.
          matchesOrigin(request.query.origin, item.smt) &&
          (q === '' ||
          item.projectName.toLowerCase().includes(q) ||
          item.partnerName.toLowerCase().includes(q) ||
          item.customerName.toLowerCase().includes(q) ||
          (item.mbId ?? '').toLowerCase().includes(q)),
      );
      const counts = {
        waiting: filtered.filter((r) => r.tabs.includes('waiting')).length,
        eq_pending: filtered.filter((r) => r.tabs.includes('eq_pending')).length,
        producing: filtered.filter((r) => r.tabs.includes('producing')).length,
        produced: filtered.filter((r) => r.tabs.includes('produced')).length,
        to_ship: filtered.filter((r) => r.tabs.includes('to_ship')).length,
        all: filtered.length,
      };
      const tab = request.query.tab;
      const tabbed = tab === 'all' ? filtered : filtered.filter((r) => r.tabs.includes(tab));
      const start = (request.query.page - 1) * request.query.pageSize;
      return {
        result: true as const,
        data: {
          items: tabbed.slice(start, start + request.query.pageSize).map((r) => r.item),
          total: tabbed.length,
          page: request.query.page,
          pageSize: request.query.pageSize,
          counts,
        },
      };
    },
  );

  // ── GET — 스펙별 발주 현황 ──────────────────────────────────────────────────
  fastify.get(
    '/pcb-projects/:id/pos',
    { schema: { params: IdParams, response: { 200: AdminPcbPoListResponse } } },
    async (request, reply) => {
      const spec = await prisma.spOrderSpec.findUnique({ where: { id: request.params.id } });
      if (spec === null) return reply.notFound('프로젝트가 없습니다');
      return { result: true as const, data: await loadPanel(spec.id) };
    },
  );

  // ── POST — 발주서 발행(paid 게이트) + 협력사 메일 ───────────────────────────
  fastify.post(
    '/pcb-projects/:id/pos',
    {
      schema: {
        params: IdParams,
        body: AdminPcbPoCreateBody,
        response: { 200: AdminPcbPoListResponse, 400: ApiError, 409: ApiError },
      },
    },
    async (request, reply) => {
      const created = await createAdminPcbPo(request.params.id, request.body);
      if (!created.ok) {
        if (created.error === 'SPEC_NOT_FOUND') return reply.notFound('프로젝트가 없습니다');
        if (created.error === 'PARTNER_INVALID')
          return reply
            .status(400)
            .send({ error: created.error, message: created.detail ?? '협력사 검증 실패' });
        const mapped = CREATE_ERROR_MESSAGES[created.error];
        if (mapped !== undefined)
          return reply.status(mapped.code).send({ error: created.error, message: mapped.message });
        return reply.status(409).send({ error: created.error, message: '발주할 수 없습니다.' });
      }

      const spec = await prisma.spOrderSpec.findUnique({ where: { id: request.params.id } });
      if (spec !== null) {
        const [requesterName, portalCta] = await Promise.all([
          loadHousePartnerName(),
          resolvePcbPortalCta(created.po.partnerId, created.po.parentPartnerId),
        ]);
        void sendPcbMail(
          request.log,
          created.partner.contactEmail,
          buildPcbPoIssuedEmail({
            partnerName: created.partner.name,
            requesterName,
            projectName: spec.projectName,
            qty: spec.qty,
            priceText: pcbPriceText(
              created.po.currency,
              Number(created.po.priceOriginal),
              created.po.subCurrency,
              created.po.subPriceOriginal === null ? null : Number(created.po.subPriceOriginal),
            ),
            deliveryText: created.po.deliveryDate === null ? null : kstDateStr(created.po.deliveryDate),
            track: resolvePcbPoTrack(spec.category),
            ...portalCta,
          }),
          {
            kind: 'pcb_po_issued',
            refType: 'pcb_spec',
            refId: request.params.id,
            sentBy: request.user.mbId,
            params: { poId: String(created.po.id), partnerName: created.partner.name },
          },
        );
      }
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // ── PATCH — 조건 수정(금액·환율은 issued 에서만) ────────────────────────────
  fastify.patch(
    '/pcb-projects/:id/pos/:poId',
    {
      schema: {
        params: PoParams,
        body: AdminPcbPoPatchBody,
        response: { 200: AdminPcbPoListResponse, 400: ApiError, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await patchPcbPo(po.id, { kind: 'admin' }, request.body);
      if (!res.ok) {
        if (res.error === 'PO_NOT_FOUND' || res.error === 'NOT_ISSUER')
          return reply.notFound('발주서를 찾을 수 없습니다');
        if (res.error === 'EXCHANGE_RATE_REQUIRED')
          return reply
            .status(400)
            .send({ error: res.error, message: '외화 발주에는 KRW 회계 환율이 필요합니다.' });
        if (res.error === 'REMITTANCE_DUE_REQUIRED')
          return reply
            .status(400)
            .send({ error: res.error, message: 'CUSTOM PAYMENT DATE에는 송금 예정일이 필요합니다.' });
        return reply.status(409).send({
          error: res.error,
          message:
            res.error === 'IN_SHIPMENT'
              ? '발송이 만들어진 발주는 직송지를 바꿀 수 없습니다 — 발송을 정리한 뒤 변경하세요.'
              : '발주가는 EQ 시작 전(발주접수)에만 수정할 수 있습니다.',
        });
      }
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // ── DELETE — 발행 취소(issued·하위 없음) ────────────────────────────────────
  fastify.delete(
    '/pcb-projects/:id/pos/:poId',
    { schema: { params: PoParams, response: { 200: AdminPcbPoListResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await deletePcbPo(po.id, { kind: 'admin' });
      if (!res.ok) {
        if (res.error === 'PO_NOT_FOUND' || res.error === 'NOT_ISSUER')
          return reply.notFound('발주서를 찾을 수 없습니다');
        const DELETE_MESSAGES: Record<string, string> = {
          HAS_CHILDREN: '하위(MD) 발주서가 남아 있어 취소할 수 없습니다 — 하위부터 정리하세요.',
          HAS_REMITTANCE:
            '송금 기록이 있는 발주는 취소할 수 없습니다 — 송금 원장을 먼저 정리하세요(돈 기록이 함께 사라지는 것을 막습니다).',
          IN_SHIPMENT: '발송에 담긴 발주는 취소할 수 없습니다 — 보드에서 꺼낸 뒤 취소하세요.',
        };
        const message =
          DELETE_MESSAGES[res.error] ??
          'EQ 진행 중인 발주서는 되돌리기로 발주접수까지 낮춘 뒤 취소할 수 있습니다.';
        return reply.status(409).send({ error: res.error, message });
      }
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // ── EQ 승인/반려/되돌리기 — 관리자=ORDERER(D3) ──────────────────────────────
  fastify.post(
    '/pcb-projects/:id/pos/:poId/eq-approve',
    { schema: { params: PoParams, response: { 200: PcbPoActionResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      // 스펙은 한 번만 읽는다 — 트랙(category)과 메일 제목(projectName)이 같은 행이다.
      const spec = await prisma.spOrderSpec.findUnique({ where: { id: po.specId } });
      const track = resolvePcbPoTrack(spec?.category);
      // 승인한 관리자를 실어 보낸다 — 승인과 함께 전달되는 고객 회신(D20 후속 R-1)의 주체로 남는다.
      const res = await advancePcbPoEq(po.id, { kind: 'admin', mbId: request.user.mbId }, 'eq_requested');
      if (!res.ok)
        return reply.status(409).send({
          error: res.error,
          message:
            res.error === 'ORDER_CANCELED'
              ? '취소된 주문입니다 — 재작업은 A/S 재발주로 진행하세요.'
              : `${PCB_PO_STATUS_LABELS[track].eq_requested} 상태에서만 ${track === 'stencil' ? '확인 완료로 넘길' : '승인할'} 수 있습니다.`,
        });

      // 승인이 고객 회신을 함께 전달했으면(회신이 왔고 아직 전달 전이던 문항형 회차) 승인 메일 **한 통**에
      // 회신 요약을 싣는다 — 전달 메일(pcb_eq_answer_forwarded)을 따로 보내지 않는다.
      const [portalCta, customerAnswers] = await Promise.all([
        resolvePcbPortalCta(po.partnerId, po.parentPartnerId),
        loadForwardedAnswerDigest(po.id, res.forwardedReviewIds),
      ]);
      void sendPcbMail(
        request.log,
        po.partner.contactEmail,
        buildPcbEqDecisionEmail({
          partnerName: po.partner.name,
          projectName: spec?.projectName ?? `Q${po.specId.toString()}`,
          approved: true,
          reason: null,
          poId: String(po.id),
          track,
          ...(customerAnswers === null ? {} : { customerAnswers }),
          ...portalCta,
        }),
        {
          kind: 'pcb_eq_decision',
          refType: 'pcb_spec',
          refId: po.specId,
          sentBy: request.user.mbId,
          params: {
            poId: String(po.id),
            partnerName: po.partner.name,
            approved: true,
            ...(res.forwardedReviewIds.length === 0
              ? {}
              : { forwardedReviewIds: res.forwardedReviewIds.map((id) => String(id)) }),
          },
        },
      );
      return { result: true as const };
    },
  );

  fastify.post(
    '/pcb-projects/:id/pos/:poId/eq-reject',
    {
      schema: {
        params: PoParams,
        body: PcbPoRejectBody,
        response: { 200: PcbPoActionResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      // 스펙은 한 번만 읽는다 — 트랙(category)과 메일 제목(projectName)이 같은 행이다.
      const spec = await prisma.spOrderSpec.findUnique({ where: { id: po.specId } });
      const track = resolvePcbPoTrack(spec?.category);
      const actWord = pcbEqRejectActionLabel(track);
      const res = await rejectPcbPoEq(po.id, request.body.reason);
      if (!res.ok)
        return reply.status(409).send({
          error: res.error,
          message:
            res.error === 'RESERVED_REASON'
              ? `'되돌리기'는 시스템 예약어라 사유로 쓸 수 없습니다 — 다른 문장으로 적어 주세요.`
              : `${PCB_PO_STATUS_LABELS[track].eq_requested} 상태에서만 ${actWord}할 수 있습니다.`,
        });

      const [portalCta, replyFileCount] = await Promise.all([
        resolvePcbPortalCta(po.partnerId, po.parentPartnerId),
        // 회신 첨부는 메일에 붙이지 않는다(포털에서 받는다) — 대신 **있다는 사실**을 알린다.
        // 사유만 오는 반려와 "도면을 봐야 하는" 반려는 협력사가 할 일이 다르다.
        countPcbEqReplyFiles(po.id),
      ]);
      void sendPcbMail(
        request.log,
        po.partner.contactEmail,
        buildPcbEqDecisionEmail({
          partnerName: po.partner.name,
          projectName: spec?.projectName ?? `Q${po.specId.toString()}`,
          approved: false,
          reason: request.body.reason,
          poId: String(po.id),
          replyFileCount,
          track,
          ...portalCta,
        }),
        {
          kind: 'pcb_eq_decision',
          refType: 'pcb_spec',
          refId: po.specId,
          sentBy: request.user.mbId,
          params: { poId: String(po.id), partnerName: po.partner.name, approved: false },
        },
      );
      // 반려 사유는 관리자가 한국어로 쓴다 — 협력사 포털 언어가 영어·중국어면 번역문을 원문과 함께 보이게 뒤에서
      // 번역해 이력에 붙인다(D20 P4). 응답·메일을 기다리게 하지 않고, 실패해도 반려는 그대로다.
      void autoTranslateEqHistoryNote(po.id, request.log);
      return { result: true as const };
    },
  );

  fastify.post(
    '/pcb-projects/:id/pos/:poId/eq-revert',
    { schema: { params: PoParams, response: { 200: PcbPoActionResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await revertPcbPoEq(po.id, { kind: 'admin' });
      if (!res.ok) {
        // 관리자는 **차례와 무관하게** 되돌린다(D11 만능 대행 — revertPcbPoEq 의
        // `actor.kind !== 'admin'` 예외). 그래서 "관리자 차례가 아니다"는 안내는 실제로
        // 일어날 수 없는 이유였고, 진짜 원인(되돌릴 단계 없음 · MD 위임 중)을 가렸다.
        const REVERT_ERROR: Record<string, string> = {
          NOTHING_TO_REVERT: '되돌릴 단계가 없습니다 — 이미 첫 단계(발주접수)입니다.',
          DELEGATED: 'MD 경유 발주입니다 — 진행·되돌리기는 하위 발주에서 합니다.',
          PO_NOT_FOUND: '발주서를 찾을 수 없습니다.',
          // 읽은 뒤에 상태가 바뀌었다(동시 조작) — 아무것도 쓰지 않았다.
          INVALID_STATUS: '다른 처리와 겹쳤습니다 — 새로 고친 뒤 다시 시도해 주세요.',
        };
        return reply.status(409).send({
          error: res.error,
          message: REVERT_ERROR[res.error] ?? '되돌릴 수 없습니다.',
        });
      }
      return { result: true as const };
    },
  );

  // ── EQ·생산 대행 전이(D11) — 협력사 포털 미온보딩(레거시 진행분) 대비 ─────────
  // 선적의 관리자 만능 대행과 같은 원칙. 이력에 byRole 'ADMIN' 으로 남는다.
  const SUBSTITUTE_STEPS = [
    { path: 'eq-request', from: 'issued', label: 'EQ 승인요청' },
    { path: 'production-start', from: 'eq_done', label: '생산 시작' },
    { path: 'production-complete', from: 'producing', label: '생산 완료' },
  ] as const;
  for (const step of SUBSTITUTE_STEPS) {
    fastify.post(
      `/pcb-projects/:id/pos/:poId/${step.path}`,
      {
        // 제출 대행(eq-request)은 협력사 라우트와 **같은 바디**를 받는다 — 스텐실 트랙이면
        // 좌표파일이 필수이고, 대행이라고 그 요건이 빠지지 않는다(빠지면 좌표 없이 확인
        // 완료로 넘어간 건이 나중에 고객 화면에서 빈자리가 된다). 고객문의사항(note)은
        // 선택이다(2026-08-17 필수 해제). 나머지 두 단계에서 바디는 무시된다.
        schema: {
          params: PoParams,
          body: PcbEqRequestBody,
          response: { 200: PcbPoActionResponse, 409: ApiError },
        },
      },
      async (request, reply) => {
        const po = await loadPcbPoWithPartner(request.params.poId);
        if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
        if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
        const res = await advancePcbPoEq(
          po.id,
          { kind: 'admin' },
          step.from,
          step.path === 'eq-request' ? (request.body.note ?? null) : null,
        );
        if (!res.ok) {
          // 제출 대행의 이름은 트랙을 입는다 — 스텐실에 'EQ 승인요청'이라는 단계는 없다.
          const stepLabel =
            step.path === 'eq-request'
              ? PCB_PO_STATUS_LABELS[await pcbPoTrackOf(po.specId)].eq_requested
              : step.label;
          return reply.status(409).send({
            error: res.error,
            message:
              res.error === 'ORDER_CANCELED'
                ? '취소된 주문입니다 — 재작업은 A/S 재발주로 진행하세요.'
                : res.error === 'COORD_FILE_REQUIRED'
                  ? PCB_STENCIL_SUBMIT_BLOCKER_MESSAGES[res.error]
                  : `${stepLabel} 대행을 진행할 수 없는 상태입니다.`,
          });
        }
        // D20 P2 — 대행 승인요청도 협력사가 누른 것과 같다: 승인요청이 들어선 지금 EQ 질의서를 AI 가
        // 분석한다(P2-1). 기다리지 않고, 실패해도 대행 전이는 성공이다.
        if (step.path === 'eq-request') autoStartEqAnalysis(po.id, request.log);
        return { result: true as const };
      },
    );
  }

  // ── 추가 EQ 요청 대행(D20 후속 R-2 · D11) — 포털 미온보딩 협력사 대신 관리자가 누른다 ──
  // 협력사 라우트와 같은 본문(사유 필수)·같은 가드다. 이력에는 byRole 'ADMIN' 으로 남고, 관리자가 직접
  // 누른 것이라 운영자 알림 메일은 보내지 않는다(다른 대행 전이와 같다).
  fastify.post(
    '/pcb-projects/:id/pos/:poId/eq-reopen',
    {
      schema: {
        params: PoParams,
        body: PcbEqReopenBody,
        response: { 200: PcbPoActionResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await reopenPcbPoEq(po.id, { kind: 'admin', mbId: request.user.mbId }, request.body.reason);
      if (!res.ok) {
        const REOPEN_ERROR: Record<string, string> = {
          NOT_EQ_TRACK: '메탈마스크 발주는 추가 확인 요청 대상이 아닙니다 — 좌표를 고쳐야 하면 확인 취소로 되돌리세요.',
          INVALID_STATUS: 'EQ 승인 뒤, 생산 시작 전에만 추가 EQ 를 요청할 수 있습니다.',
          DELEGATED: 'MD 경유 발주입니다 — 추가 EQ 요청은 하위 발주에서 합니다.',
          ORDER_CANCELED: '취소된 주문입니다 — 재작업은 A/S 재발주로 진행하세요.',
          REASON_REQUIRED: '추가로 확인할 내용을 적어 주세요.',
        };
        return reply.status(409).send({
          error: res.error,
          message: REOPEN_ERROR[res.error] ?? '추가 EQ 요청을 진행할 수 없는 상태입니다.',
        });
      }
      // 대행으로 적은 사유도 한국어다 — 협력사 화면에 번역과 함께 보이게 한다(반려 사유와 같은 길).
      void autoTranslateEqHistoryNote(po.id, request.log);
      return { result: true as const };
    },
  );

  // ── EQ 첨부 업로드/삭제 — 두 갈래다 ─────────────────────────────────────────
  // ① eq·working = 협력사 산출물 대행 업로드(D11) — 포털과 같은 잠금(issued 에서만)
  // ② reply = **관리자 회신**(반려하며 돌려보내는 수정지시) — 승인요청을 받은 상태에서도
  //    붙일 수 있다. 판정은 계약의 canEditPcbEqFile 하나(포털과 같은 사전).
  fastify.post(
    '/pcb-projects/:id/pos/:poId/eq-files',
    { schema: { params: PoParams, response: { 200: PcbPoActionResponse, 400: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const { files, fields } = await collectMultipart(request);
      const kind = asPcbEqFileType(fields.fileType);
      const file = files[0];
      if (kind === null || file === undefined) {
        return reply.status(400).send({
          error: 'BAD_UPLOAD',
          message: 'fileType(eq|working|reply|coord|inquiry)과 파일이 필요합니다.',
        });
      }
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      if (!canEditPcbEqFile(kind, asPcbPoStatus(po.status))) {
        return reply.status(409).send({
          error: 'EQ_LOCKED',
          message:
            kind === 'reply'
              ? '생산이 시작된 뒤에는 회신 첨부를 올릴 수 없습니다.'
              : pcbEqLockedMessage(await pcbPoTrackOf(po.specId)),
        });
      }
      await uploadPcbEqFile(po.id, file, kind, 'ADMIN');
      return { result: true as const };
    },
  );

  fastify.delete(
    '/pcb-projects/:id/pos/:poId/eq-files/:fileId',
    { schema: { params: PoFileParams, response: { 200: PcbPoActionResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      // 잠금은 **종류마다 다르다** — 회신(reply)은 승인요청 중에도 붙였다 뗄 수 있어야 한다.
      const kind = await getPcbEqFileType(po.id, request.params.fileId);
      if (kind === null) return reply.notFound('파일을 찾을 수 없습니다');
      if (!canEditPcbEqFile(kind, asPcbPoStatus(po.status))) {
        return reply.status(409).send({
          error: 'EQ_LOCKED',
          message:
            kind === 'reply'
              ? '생산이 시작된 뒤에는 회신 첨부를 지울 수 없습니다.'
              : pcbEqLockedMessage(await pcbPoTrackOf(po.specId)),
        });
      }
      // 대행 삭제도 같은 규칙 — 승인됐거나 고객 확인에 쓰인 협력사 파일은 기록이다.
      if (await isPcbEqFileLocked(po, request.params.fileId)) {
        return reply.status(409).send({ error: 'FILE_RECORD_LOCKED', message: PCB_EQ_FILE_RECORD_MESSAGE });
      }
      const removed = await deletePcbEqFile(po.id, request.params.fileId);
      if (!removed) return reply.notFound('파일을 찾을 수 없습니다');
      return { result: true as const };
    },
  );

  // ── EQ 첨부 다운로드(관리자 열람) ───────────────────────────────────────────
  fastify.get(
    '/pcb-projects/:id/pos/:poId/eq-files/:fileId',
    { schema: { params: PoFileParams } },
    async (request, reply) => {
      const po = await loadPcbPoWithPartner(request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      if (po.specId !== request.params.id) return reply.notFound('발주서를 찾을 수 없습니다');
      const file = await getPcbEqFileDownload(po.id, request.params.fileId);
      if (file === null) return reply.notFound('파일을 찾을 수 없습니다');
      const downloaded = await downloadFromFileServer(file.pathToken);
      if (downloaded === null) return reply.notFound('파일을 찾을 수 없습니다');
      return reply
        .header(
          'content-disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(file.originFileName)}`,
        )
        .header('content-type', downloaded.contentType)
        .send(downloaded.buffer);
    },
  );

  // ═══ P3 선적 — 핑퐁(관리자=받는측/만능 대행)·입고확인·첨부·상업송장·워크큐 ═══

  const SHIP_ERROR_MESSAGES: Record<string, string> = {
    NOT_PRODUCED: '생산완료된 발주서만 발송할 수 있습니다.',
    PARTNER_COUNTRY_REQUIRED: '협력사 소재 국가가 필요합니다 — 파트너 관리에서 설정하세요.',
    OUTBOUND_BLOCKED: '하위(MD) 입고 확인이 끝나야 출고할 수 있습니다.',
    ALREADY_FINAL: '이미 마지막 단계입니다.',
    NOT_YOUR_TURN: '지금은 상대 차례입니다.',
    MISSING_SHIP_DATE: '출고예정일이 필요합니다.',
    MISSING_INVOICE_FILE: 'Invoice 첨부가 필요합니다(상업송장 생성기로 만들 수 있습니다).',
    MISSING_TRACKING: '운송장(택배사·송장번호)이 필요합니다.',
    CASE_REF_REQUIRED:
      'Case ID 발송입니다 — 선적 진행 시 발송 참조번호(Case ID)를 함께 입력하세요.',
    CASE_REF_LOCKED: '이미 발송이 시작되어 참조번호 요청 단계가 지났습니다.',
    SHIP_CONFIRM_UNAVAILABLE: '선적 완료는 국제 발송의 선적 단계에서만 남길 수 있습니다.',
    MISSING_AWB_FILE: 'Case ID 발송은 AWB 첨부가 필수입니다 — 선적 줄 [⬆ AWB]로 첨부 후 진행하세요.',
    // 해상 발송의 운송서류는 B/L 이다(08-16) — 문구가 AWB 로 남으면 없는 버튼을 가리킨다.
    MISSING_BL_FILE: '해상 Case ID 발송은 B/L 첨부가 필수입니다 — 선적 줄 [⬆ B/L]로 첨부 후 진행하세요.',
    NOT_ADMIN_RECEIVER: '자사 수신 발송에서만 쓰는 기능입니다(MD 입고 발송 제외).',
    NOTHING_TO_REVERT: '되돌릴 단계가 없습니다.',
    RECEIVE_LOCKED: '입고확인된 발송은 되돌릴 수 없습니다.',
    RECEIVE_REQUIRED: '국내 입고 완료는 [입고 확인]으로 처리해 주세요 — 검수 시각이 함께 남습니다.',
    ORDER_CANCELED: '취소된 주문입니다 — 재작업은 A/S 재발주로 진행하세요.',
    NOT_SHIPPED: '발송 시작 전에는 입고확인할 수 없습니다.',
    NOT_PREPARING: '발송이 시작된 선적은 취소할 수 없습니다 — 되돌리기로 준비 단계까지 내린 뒤 취소하세요.',
  };
  const shipError = (error: string): { error: string; message: string } => ({
    error,
    message: SHIP_ERROR_MESSAGES[error] ?? '처리할 수 없습니다.',
  });

  const loadPoChecked = async (id: bigint, poId: bigint) => {
    const po = await loadPcbPoWithPartner(poId);
    if (po === null) return null;
    if (po.specId !== id) return null;
    return po;
  };

  fastify.get(
    '/pcb-shipments',
    {
      schema: {
        querystring: z.object({
          tab: z.enum(ADMIN_PCB_SHIPMENT_TABS).default('all'),
          q: z.string().trim().max(100).default(''),
          // 협력사 구간(받는곳=MD) 표시 토글 — 기본 표시. 숨김은 서버에서 걸러야 탭
          // counts 와 목록이 어긋나지 않는다. ⚠ boolean 파라미터 금지 관례:
          // z.coerce.boolean 은 문자열 'false' 도 truthy 다(P3 invoice fresh 실결함).
          mdLegs: z.enum(['show', 'hide']).default('show'),
          // 출처(§13.8) — 묶음에 SMT 의뢰의 파트가 하나라도 있으면 SMT 건으로 본다(다른 고객 것과 한 상자일 수 있다).
          origin: z.enum(ADMIN_CASE_ORIGINS).default('all'),
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(1).max(100).default(20),
        }),
        response: { 200: AdminPcbShipmentWorkListResponse },
      },
    },
    async (request) => {
      const origin = request.query.origin;
      const all = (await loadAdminPcbShipmentWorkItems()).filter(
        ({ item }) => origin === 'all' || (origin === 'smt') === item.members.some((member) => member.smt !== null),
      );
      // 검색 — 전량 로드 후 메모리 페이징 구조라 필터도 메모리(LIKE 이스케이프 함정 없음).
      // 묶음의 **구성원(다른 고객 포함) 필드까지** 훑는다 — 대표만 맞춰 보면 동반 건이
      // 검색으로 영영 안 잡힌다. counts 도 검색을 반영한다(/pcb-pos 워크큐와 같은 규칙).
      const needle = request.query.q.toLowerCase();
      const searched =
        needle === ''
          ? all
          : all.filter(({ item }) =>
              [
                `sh-${String(item.shipmentId)}`,
                item.trackingNumber ?? '',
                item.carrier ?? '',
                item.senderName,
                item.receiverName,
                ...item.members.flatMap((m) => [
                  `po-${String(m.poId)}`,
                  `q${String(m.specId)}`,
                  m.projectName,
                  m.mbId ?? '',
                  m.customerName,
                ]),
              ]
                .join('\n')
                .toLowerCase()
                .includes(needle),
            );
      // 협력사 구간 숨김 — 검색 **뒤**에 걸러 "이 화면 조건에서 안 보이는 수"를 정확히
      // 센다(소실 안내 문구의 근거). counts 는 필터 뒤 계산이라 목록과 자동 일관.
      const hideMd = request.query.mdLegs === 'hide';
      const filtered = hideMd ? searched.filter((r) => r.item.receiverKind !== 'md') : searched;
      const hiddenMdCount = searched.length - filtered.length;
      const counts = {
        pending: filtered.filter((r) => r.tab === 'pending').length,
        active: filtered.filter((r) => r.tab === 'active').length,
        received: filtered.filter((r) => r.tab === 'received').length,
        all: filtered.length,
      };
      const tabbed =
        request.query.tab === 'all' ? filtered : filtered.filter((r) => r.tab === request.query.tab);
      const start = (request.query.page - 1) * request.query.pageSize;
      return {
        result: true as const,
        data: {
          items: tabbed.slice(start, start + request.query.pageSize).map((r) => r.item),
          total: tabbed.length,
          // 행은 구성원(발주) 단위로 펼쳐 보이므로 "박스 N · 발주 M" 병기용 합계.
          poTotal: tabbed.reduce((acc, r) => acc + r.item.poCount, 0),
          page: request.query.page,
          pageSize: request.query.pageSize,
          counts,
          hiddenMdCount,
        },
      };
    },
  );

  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/advance',
    {
      schema: {
        params: PoParams,
        body: PcbShipmentAdvanceBody,
        response: { 200: AdminPcbPoListResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await advancePcbShipment(
        po,
        { kind: 'admin', mbId: request.user.mbId },
        request.body,
      );
      if (!res.ok) return reply.status(409).send(shipError(res.error));

      // 관리자 전이 → 협력사(보내는측) 통지. 국제의 국내도착·통관·완료는 **보내지 않는다**(2026-10-11):
      // 협력사에게 그 단계들은 보여 주기만 하는 것이고(자기 일은 [선적 완료]로 끝났다), 단계마다 오는 메일은
      // 읽을 것이 없었다. 입고 확인 통지(수량 부족·불량 메모)는 따로 그대로 나간다.
      const intl = res.shipment.mode !== 'domestic';
      if (intl && (res.to === 'arrived' || res.to === 'customs' || res.to === 'done'))
        return { result: true as const, data: await loadPanel(request.params.id) };
      const [spec, portalCta, shipPoCount] = await Promise.all([
        prisma.spOrderSpec.findUnique({ where: { id: po.specId } }),
        resolvePcbPortalCta(po.partnerId, po.parentPartnerId),
        countPcbShipmentPos(po.id),
      ]);
      void sendPcbMail(
        request.log,
        po.partner.contactEmail,
        buildPcbShipmentTurnEmail({
          recipientName: po.partner.name,
          projectName: spec?.projectName ?? `Q${po.specId.toString()}`,
          statusLabel: bomShipmentStatusLabel(res.shipment.mode === 'domestic' ? 'domestic' : 'international', res.to),
          // 국제 '선적' 뒤에는 협력사의 [선적 완료] 확인이 남는다 — 메일이 그 일을 말한다.
          nextLabel: intl && res.to === 'shipped' ? PCB_SHIP_CONFIRM_LABEL : null,
          targetUrl: pcbPartnerPortalUrl(),
          targetLabel: '파트너 포털 열기',
          poCount: shipPoCount,
          // Case ID 갈래 — '선적' 통지에 값 자체를 싣는다(협력사가 라벨링·인계에 쓴다).
          caseRef: res.to === 'shipped' ? res.shipment.caseRef : null,
          ...portalCta,
        }),
        {
          kind: 'pcb_shipment_turn',
          refType: 'pcb_spec',
          refId: po.specId,
          sentBy: request.user.mbId,
          params: { poId: String(po.id), partnerName: po.partner.name, status: res.to },
        },
      );
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // 담기(박스 확보만) — 관리자 대행의 **발송 시작점**. advance 가 담기+첫 전이를 겸하지만
  // 첫 전이의 필수값은 모드마다 다르고(국내=운송장 / 국제=출고예정일·Invoice), 그 모드는
  // 담아 봐야 정해진다(발송자국가 vs 수신국가 파생). 그래서 담기를 떼어 둔다 — 담고 나면
  // 선적 줄이 서고, 그 다음은 기존 [~ 진행] 이 모드를 알고 정확한 입력을 묻는다.
  // 협력사에는 같은 일을 하는 /partner/pcb-shipments/box 가 있지만, **연결 계정이 0인
  // 조직은 그 라우트를 부를 주체 자체가 없어** 관리자에게 대응물이 없으면 화면만으로는
  // 발송을 영영 시작할 수 없었다(여정 12호 P5 — D11 "만능 대행"의 구멍).
  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/box',
    { schema: { params: PoParams, response: { 200: AdminPcbPoListResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await ensurePcbShipment(po, {
        type: 'ADMIN',
        mbId: request.user.mbId,
      });
      if (!res.ok) return reply.status(409).send(shipError(res.error));
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // 발송 참조번호(Case ID) 입력 — 협력사 요청에 대한 관리자의 응답(요청 없어도 기록 가능).
  // 입력되면 협력사에게 값 자체를 메일로 안내한다 — 그 값을 기다리며 발송이 멈춰 있다.
  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/case-ref',
    {
      schema: {
        params: PoParams,
        body: AdminPcbShipCaseRefBody,
        response: { 200: AdminPcbPoListResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await fillPcbShipmentCaseRef(po, { kind: 'admin' }, request.body.caseRef);
      if (!res.ok) return reply.status(409).send(shipError(res.error));

      // 통지는 **발송 뒤 정정**일 때만 — Case ID 는 [선적 진행]이 운송장·서류와 함께 한 번에 알린다
      // (사용자 결정 2026-10-11). 예전에는 발송 전 단독 입력에도 "이 번호로 발송을 진행하고 운송장을
      // 입력해 주세요"가 나갔는데, 이 갈래에서 운송장은 관리자 몫이라 협력사가 할 수 없는 일이었다.
      const corrected =
        res.shipment.caseRefRequestedAt !== null &&
        res.shipment.shippedAt !== null &&
        (res.previousCaseRef ?? '') !== request.body.caseRef;
      if (corrected) {
        const [spec, portalCta, shipPoCount] = await Promise.all([
          prisma.spOrderSpec.findUnique({ where: { id: po.specId } }),
          resolvePcbPortalCta(po.partnerId, po.parentPartnerId),
          countPcbShipmentPos(po.id),
        ]);
        void sendPcbMail(
          request.log,
          po.partner.contactEmail,
          buildPcbCaseRefFilledEmail({
            recipientName: po.partner.name,
            projectName: spec?.projectName ?? `Q${po.specId.toString()}`,
            poCount: shipPoCount,
            caseRef: request.body.caseRef,
            targetUrl: pcbPartnerPortalUrl(),
            targetLabel: '파트너 포털 열기',
            ...portalCta,
          }),
          {
            kind: 'pcb_ship_caseref',
            refType: 'pcb_spec',
            refId: po.specId,
            sentBy: request.user.mbId,
            params: { poId: String(po.id), partnerName: po.partner.name },
          },
        );
      }
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // 선적 완료 확인 대행 — 포털 계정이 없는 조직 등 협력사가 누를 수 없을 때. 관리자 스스로 한 일이라 통지는 없다.
  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/ship-confirm',
    { schema: { params: PoParams, response: { 200: AdminPcbPoListResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await confirmPcbShipmentShip(po, { kind: 'admin', mbId: request.user.mbId });
      if (!res.ok) return reply.status(409).send(shipError(res.error));
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/revert',
    { schema: { params: PoParams, response: { 200: AdminPcbPoListResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await revertPcbShipment(po, { kind: 'admin' });
      if (!res.ok) return reply.status(409).send(shipError(res.error));
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // 선적 취소(문서 삭제) — 발송 전(preparing)·입고 전만. 묶음이면 통째로 사라진다.
  // 견적 영구 삭제의 SHIPMENT_EXISTS 차단(D13)을 푸는 유일한 출구다.
  fastify.delete(
    '/pcb-projects/:id/pos/:poId/shipment',
    { schema: { params: PoParams, response: { 200: AdminPcbPoListResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await cancelPcbShipment(po, { kind: 'admin' });
      if (!res.ok) return reply.status(409).send(shipError(res.error));
      request.log.warn(
        {
          audit: 'admin_pcb_shipment_cancel',
          actor: request.user.mbId,
          specId: Number(po.specId),
          poIds: res.poIds.map(Number),
        },
        '관리자 선적 취소',
      );
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/receive',
    {
      schema: {
        params: PoParams,
        body: PcbShipmentReceiveBody,
        response: { 200: AdminPcbPoListResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const res = await receivePcbShipment(
        po,
        { kind: 'admin', mbId: request.user.mbId },
        request.body.note ?? null,
      );
      if (!res.ok) return reply.status(409).send(shipError(res.error));

      const [spec, portalCta, shipPoCount] = await Promise.all([
        prisma.spOrderSpec.findUnique({ where: { id: po.specId } }),
        resolvePcbPortalCta(po.partnerId, po.parentPartnerId),
        countPcbShipmentPos(po.id),
      ]);
      void sendPcbMail(
        request.log,
        po.partner.contactEmail,
        buildPcbShipmentReceivedEmail({
          partnerName: po.partner.name,
          projectName: spec?.projectName ?? `Q${po.specId.toString()}`,
          note: request.body.note ?? null,
          poCount: shipPoCount,
          ...portalCta,
        }),
        {
          kind: 'pcb_shipment_received',
          refType: 'pcb_spec',
          refId: po.specId,
          sentBy: request.user.mbId,
          params: { poId: String(po.id), partnerName: po.partner.name },
        },
      );
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  // 선적 첨부 — multipart(fileType invoice|airwaybill|bill_of_lading|origin_cert|test_report), 종류별 1건 교체.
  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/files',
    { schema: { params: PoParams, response: { 200: AdminPcbPoListResponse, 400: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const { files, fields } = await collectMultipart(request);
      const kind = PcbShipmentFileType.safeParse(fields.fileType);
      const file = files[0];
      if (!kind.success || file === undefined)
        return reply
          .status(400)
          .send({
            error: 'BAD_UPLOAD',
            message: 'fileType(invoice|airwaybill|bill_of_lading|origin_cert|test_report)과 파일이 필요합니다.',
          });
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const shipment = await findPcbShipmentByPo(po.id);
      if (shipment === null) return reply.status(409).send(shipError('NOT_SHIPPED'));
      await savePcbShipmentFile(shipment.id, kind.data, file, 'ADMIN');
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  fastify.delete(
    '/pcb-projects/:id/pos/:poId/shipment/files/:fileId',
    { schema: { params: PoFileParams, response: { 200: AdminPcbPoListResponse, 409: ApiError } } },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const shipment = await findPcbShipmentByPo(po.id);
      if (shipment === null) return reply.notFound('발송이 없습니다');
      // Invoice 는 선적요청 진입의 필수 서류다 — 진입 후 삭제를 허용하면 서류 없는 국제
      // 선적이 그대로 진행된다(재작업 프로브 W7 실증). 되돌려 준비 단계로 내린 뒤에만.
      if (shipment.status !== 'preparing') {
        return reply.status(409).send({
          error: 'DOC_LOCKED',
          message: '발송이 시작된 뒤에는 첨부를 바꿀 수 없습니다 — 되돌린 뒤 교체하세요.',
        });
      }
      const removed = await deletePcbShipmentFile(shipment.id, request.params.fileId);
      if (!removed) return reply.notFound('파일을 찾을 수 없습니다');
      return { result: true as const, data: await loadPanel(request.params.id) };
    },
  );

  fastify.get(
    '/pcb-projects/:id/pos/:poId/shipment/files/:fileId',
    { schema: { params: PoFileParams } },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const shipment = await findPcbShipmentByPo(po.id);
      if (shipment === null) return reply.notFound('발송이 없습니다');
      const file = await getPcbShipmentFileDownload(shipment.id, request.params.fileId);
      if (file === null) return reply.notFound('파일을 찾을 수 없습니다');
      const downloaded = await downloadFromFileServer(file.pathToken);
      if (downloaded === null) return reply.notFound('파일을 찾을 수 없습니다');
      return reply
        .header(
          'content-disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(file.originFileName)}`,
        )
        .header('content-type', downloaded.contentType)
        .send(downloaded.buffer);
    },
  );

  // 상업송장(D23 동형) — 국제 전용, 초안/저장/엑셀.
  fastify.get(
    '/pcb-projects/:id/pos/:poId/shipment/invoice',
    {
      schema: {
        params: PoParams,
        // coerce.boolean 은 'false' 문자열도 true 라 enum→transform 으로 판정한다.
        querystring: z.object({
          fresh: z
            .enum(['true', 'false'])
            .default('false')
            .transform((v) => v === 'true'),
        }),
        response: { 200: PcbInvoiceResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const shipment = await findPcbShipmentByPo(po.id);
      if (shipment === null) return reply.status(409).send(shipError('NOT_SHIPPED'));
      const draft = await buildPcbInvoiceDraft(shipment, request.query.fresh);
      if (!draft.ok)
        return reply
          .status(409)
          .send({ error: draft.error, message: '국내 발송은 상업송장을 사용하지 않습니다.' });
      return { result: true as const, data: draft.data };
    },
  );

  fastify.put(
    '/pcb-projects/:id/pos/:poId/shipment/invoice',
    {
      schema: {
        params: PoParams,
        body: BomInvoiceData,
        response: { 200: PcbPoActionResponse, 409: ApiError },
      },
    },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const shipment = await findPcbShipmentByPo(po.id);
      if (shipment === null) return reply.status(409).send(shipError('NOT_SHIPPED'));
      await savePcbInvoiceData(shipment.id, request.body);
      return { result: true as const };
    },
  );

  fastify.post(
    '/pcb-projects/:id/pos/:poId/shipment/invoice/xlsx',
    { schema: { params: PoParams, body: BomInvoiceData } },
    async (request, reply) => {
      const po = await loadPoChecked(request.params.id, request.params.poId);
      if (po === null) return reply.notFound('발주서를 찾을 수 없습니다');
      const shipment = await findPcbShipmentByPo(po.id);
      if (shipment === null) return reply.notFound('발송이 없습니다');
      await savePcbInvoiceData(shipment.id, request.body); // 엑셀 생성 = 저장 겸행(D23)
      const buffer = await renderInvoiceXlsx(request.body);
      return reply
        .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', `attachment; filename*=UTF-8''invoice-${String(request.params.poId)}.xlsx`)
        .send(buffer);
    },
  );

  done();
};
