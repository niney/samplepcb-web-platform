import type { Prisma } from '@prisma/client';
import { SMT_CLAIM_STATUSES, SMT_REWORK_STAGES, SmtClaimView } from '@sp/api-contract';
import type {
  AdminSmtClaimCountsType,
  AdminSmtClaimReworkBodyType,
  AdminSmtClaimTab,
  AdminSmtClaimTransitionBodyType,
  SmtClaimEligibilityReason,
  SmtClaimEligibilityType,
  SmtClaimError,
  SmtClaimFileType,
  SmtClaimStatus,
  SmtClaimViewType,
  SmtReworkStage,
} from '@sp/api-contract';
import { deleteFromFileServer, uploadToFileServer } from './file-server';
import type { UploadTarget } from './file-server';
import { getOrderInfoByCtId } from './g5-db';
import { prisma } from './prisma';
import { smtOrderTitle } from './smartsmt-orders';

// ── SMT 의뢰의 클레임 · A/S (docs/SMARTSMT_INTEGRATION.md §13.14) ─────────────────────────────
// PCB 클레임(lib/pcb-claim.ts)의 SMT 판이다. 값이 같아도 함수를 나눈다 — 한 트랙의 정책 변경이 다른 트랙에 새지 않게.
//   · 클레임은 고객 ↔ samplepcb 축의 접수 · 검토 · 판정 원장이다. 주문 취소 · 환불을 자동으로 실행하지 않는다.
//   · 접수는 배송이 시작된 SMT 주문에서만. 의뢰마다 열린 클레임은 1건(activeKey UNIQUE 가 경합까지 막는다).
//   · 재작업으로 종결하면 재작업 진행(회수 대기 → 회수 입고 → 재작업 중 → 재발송)을 한 칸씩 적는다.
//     주문의 조립 단계(assemblyStatus)는 건드리지 않는다 — 배송한 뒤에는 잠겨 있고, 재작업은 그 주문의 뒷일이다.

export const SMT_CLAIM_FILE_REF = 'sp_smt_claim';
/** 파일서버 구분 — PCB 클레임 사진과 같은 통을 쓴다(새 구분은 파일서버 등록이 필요하다). */
const CLAIM_UPLOAD_SERVICE_TYPE = 'pcb_claim';

const CLOSED_LINE_STATUSES = new Set(['취소', '반품', '품절', '삭제']);
const CLAIMABLE_STATUSES = new Set(['배송', '완료']);

export interface SmtClaimEligibilityInput {
  ctId: number | null;
  order: { odStatus: string; ctStatus: string } | null;
  hasActiveClaim: boolean;
}

/** 순수 — 배송이 시작된 살아 있는 주문 줄만 접수할 수 있다. 기한은 두지 않는다(PCB 와 같다 — 판정으로 거른다). */
export function resolveSmtClaimEligibilityReason(input: SmtClaimEligibilityInput): SmtClaimEligibilityReason | null {
  if (input.ctId === null || input.order === null) return 'NO_ORDER';
  if (CLOSED_LINE_STATUSES.has(input.order.ctStatus) || input.order.odStatus === '취소') return 'LINE_CLOSED';
  if (!CLAIMABLE_STATUSES.has(input.order.odStatus) || !CLAIMABLE_STATUSES.has(input.order.ctStatus)) return 'NOT_DELIVERED';
  if (input.hasActiveClaim) return 'ACTIVE_CLAIM';
  return null;
}

export type SmtClaimAdminAction = 'review_started' | 'resolved' | 'rejected';

const TRANSITIONS: Readonly<Record<SmtClaimAdminAction, { from: SmtClaimStatus; to: SmtClaimStatus }>> = {
  review_started: { from: 'open', to: 'reviewing' },
  resolved: { from: 'reviewing', to: 'resolved' },
  rejected: { from: 'reviewing', to: 'rejected' },
};

/** 순수 — 접수됨 → 검토 중 → 처리 완료 / 처리 불가. 한 방향이다. */
export function resolveSmtClaimTransition(status: SmtClaimStatus, action: SmtClaimAdminAction): SmtClaimStatus | null {
  const transition = TRANSITIONS[action];
  return transition.from === status ? transition.to : null;
}

/** 순수 — 재작업 단계는 한 칸씩 올리고 내린다. */
export function canMoveSmtRework(from: SmtReworkStage, to: SmtReworkStage): boolean {
  return Math.abs(SMT_REWORK_STAGES.indexOf(to) - SMT_REWORK_STAGES.indexOf(from)) === 1;
}

export const smtClaimActiveKey = (orderRowId: bigint): string => `smt:${orderRowId.toString()}`;

const statusOf = (value: string): SmtClaimStatus | null => SMT_CLAIM_STATUSES.find((status) => status === value) ?? null;
const reworkOf = (value: string | null): SmtReworkStage | null => SMT_REWORK_STAGES.find((stage) => stage === value) ?? null;

// ── 직렬화 ───────────────────────────────────────────────────────────────────────────

const CLAIM_INCLUDE = {
  events: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  order: {
    select: { orderId: true, title: true, orderedQuoteId: true, latestQuoteId: true, latestQuote: { select: { files: true } } },
  },
} satisfies Prisma.SpSmtClaimInclude;
type ClaimRow = Prisma.SpSmtClaimGetPayload<{ include: typeof CLAIM_INCLUDE }>;

async function loadFilesMap(claimIds: readonly bigint[]): Promise<Map<bigint, SmtClaimFileType[]>> {
  const map = new Map<bigint, SmtClaimFileType[]>();
  if (claimIds.length === 0) return map;
  const rows = await prisma.spFile.findMany({ where: { refType: SMT_CLAIM_FILE_REF, refId: { in: [...claimIds] } }, orderBy: { id: 'asc' } });
  for (const file of rows) {
    const list = map.get(file.refId) ?? [];
    list.push({
      fileId: Number(file.id),
      name: file.originFileName,
      size: Number(file.size),
      uploadedBy: file.uploadedBy,
      uploadedAt: file.writeDate.toISOString(),
    });
    map.set(file.refId, list);
  }
  return map;
}

/** DB 의 글자 상태도 계약을 통과한 뒤에만 응답한다 — 모르는 값이 섞이면 여기서 드러난다. */
function toView(claim: ClaimRow, files: SmtClaimFileType[]): SmtClaimViewType {
  const quoteRowId = claim.order.orderedQuoteId ?? claim.order.latestQuoteId;
  return SmtClaimView.parse({
    id: Number(claim.id),
    orderRowId: Number(claim.orderRefId),
    orderId: claim.order.orderId,
    title: smtOrderTitle(claim.order.title, claim.order.latestQuote?.files ?? null, claim.order.orderId),
    quoteRowId: quoteRowId === null ? null : Number(quoteRowId),
    mbId: claim.mbId,
    odId: claim.odId,
    status: claim.status,
    kind: claim.kind,
    description: claim.description,
    orderedQty: claim.orderedQty,
    affectedQty: claim.affectedQty,
    requestedRemedy: claim.requestedRemedy,
    version: claim.version,
    createdByRole: claim.createdByRole,
    adminResponse: claim.adminResponse,
    faultType: claim.faultType,
    resolutionKind: claim.resolutionKind,
    chargeAmount: claim.chargeAmount,
    refundAmount: claim.refundAmount,
    reworkStatus: claim.reworkStatus,
    submittedAt: claim.submittedAt.toISOString(),
    reviewStartedAt: claim.reviewStartedAt?.toISOString() ?? null,
    closedAt: claim.closedAt?.toISOString() ?? null,
    files,
    events: claim.events.map((event) => ({
      id: Number(event.id),
      action: event.action,
      actorRole: event.actorRole,
      actorMbId: event.actorMbId,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      note: event.note,
      createdAt: event.createdAt.toISOString(),
    })),
  });
}

/**
 * 고객에게 보이는 모양 — 담당자가 누구인지 · 귀책 판정 · 담당자의 기록 메모(재작업 메모 등)는 뺀다.
 * 고객이 보는 판정은 회신(adminResponse) · 처리 방식 · 금액 · 재작업 단계다.
 */
export function toCustomerSmtClaim(view: SmtClaimViewType): SmtClaimViewType {
  return {
    ...view,
    quoteRowId: null,
    faultType: null,
    files: view.files.filter((file) => file.uploadedBy !== 'ADMIN'),
    events: view.events.map((event) => (event.actorRole === 'admin' ? { ...event, actorMbId: '', note: null } : event)),
  };
}

async function serialize(rows: readonly ClaimRow[]): Promise<SmtClaimViewType[]> {
  const files = await loadFilesMap(rows.map((row) => row.id));
  return rows.map((row) => toView(row, files.get(row.id) ?? []));
}

async function serializeOne(id: bigint): Promise<SmtClaimViewType | null> {
  const row = await prisma.spSmtClaim.findUnique({ where: { id }, include: CLAIM_INCLUDE });
  return row === null ? null : ((await serialize([row]))[0] ?? null);
}

const ORDER_BY = [{ submittedAt: 'desc' }, { id: 'desc' }] satisfies Prisma.SpSmtClaimOrderByWithRelationInput[];

// ── 접수 자격 ─────────────────────────────────────────────────────────────────────────

const ORDER_SELECT = {
  id: true,
  orderId: true,
  title: true,
  ownerMbId: true,
  ctId: true,
  orderedQuoteId: true,
  latestQuote: { select: { files: true } },
} satisfies Prisma.SpSmtOrderSelect;
type OrderRow = Prisma.SpSmtOrderGetPayload<{ select: typeof ORDER_SELECT }>;

interface OrderContext {
  eligibility: SmtClaimEligibilityType;
  /** 주문 수량 — 주문한 견적의 수량. 모르면 0. */
  qty: number;
  odId: string | null;
}

async function loadContext(order: OrderRow): Promise<OrderContext> {
  const [info, active, quote] = await Promise.all([
    order.ctId === null ? null : getOrderInfoByCtId(order.ctId),
    prisma.spSmtClaim.findFirst({ where: { orderRefId: order.id, activeKey: { not: null } }, select: { id: true } }),
    order.orderedQuoteId === null ? null : prisma.spSmtQuote.findUnique({ where: { id: order.orderedQuoteId }, select: { quantity: true } }),
  ]);
  const reason = resolveSmtClaimEligibilityReason({
    ctId: order.ctId,
    order: info === null ? null : { odStatus: info.odStatus, ctStatus: info.rowCtStatus },
    hasActiveClaim: active !== null,
  });
  return { eligibility: { canSubmit: reason === null, reason }, qty: quote?.quantity ?? 0, odId: info?.odId ?? null };
}

// ── 읽기 ─────────────────────────────────────────────────────────────────────────────

export interface CustomerSmtClaimOrderRow {
  orderRowId: number;
  title: string;
  qty: number;
  eligibility: SmtClaimEligibilityType;
  claims: SmtClaimViewType[];
}

/** 고객 — 그 주문(카트 줄들)의 내 SMT 의뢰마다 접수 자격과 내역. 남의 의뢰는 나오지 않는다. */
export async function listCustomerSmtClaims(ctIds: readonly number[], mbId: string): Promise<CustomerSmtClaimOrderRow[]> {
  if (ctIds.length === 0) return [];
  const orders = await prisma.spSmtOrder.findMany({ where: { ctId: { in: [...ctIds] }, ownerMbId: mbId }, select: ORDER_SELECT, orderBy: { id: 'asc' } });
  const out: CustomerSmtClaimOrderRow[] = [];
  for (const order of orders) {
    const [context, claims] = await Promise.all([
      loadContext(order),
      prisma.spSmtClaim.findMany({ where: { orderRefId: order.id }, include: CLAIM_INCLUDE, orderBy: ORDER_BY }),
    ]);
    out.push({
      orderRowId: Number(order.id),
      title: smtOrderTitle(order.title, order.latestQuote?.files ?? null, order.orderId),
      qty: context.qty,
      eligibility: context.eligibility,
      claims: (await serialize(claims)).map(toCustomerSmtClaim),
    });
  }
  return out;
}

const MY_CLAIMS_TAKE = 200;

/** 고객 — 주문을 가로지르는 내 SMT A/S 내역. */
export async function listMySmtClaims(mbId: string, scope: 'open' | 'all'): Promise<{ claims: SmtClaimViewType[]; openCount: number }> {
  const [claims, openCount] = await Promise.all([
    prisma.spSmtClaim.findMany({
      where: scope === 'open' ? { mbId, status: { in: ['open', 'reviewing'] } } : { mbId },
      include: CLAIM_INCLUDE,
      orderBy: ORDER_BY,
      take: MY_CLAIMS_TAKE,
    }),
    prisma.spSmtClaim.count({ where: { mbId, status: { in: ['open', 'reviewing'] } } }),
  ]);
  return { claims: (await serialize(claims)).map(toCustomerSmtClaim), openCount };
}

/** 관리자 — 그 의뢰의 클레임과 접수 자격. 없는 의뢰는 null. */
export async function loadSmtClaimsOfOrder(
  orderRowId: bigint,
): Promise<{ eligibility: SmtClaimEligibilityType; qty: number; claims: SmtClaimViewType[] } | null> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null) return null;
  const [context, claims] = await Promise.all([
    loadContext(order),
    prisma.spSmtClaim.findMany({ where: { orderRefId: order.id }, include: CLAIM_INCLUDE, orderBy: ORDER_BY }),
  ]);
  return { eligibility: context.eligibility, qty: context.qty, claims: await serialize(claims) };
}

/** 재작업으로 종결했고 아직 재발송 전 — 할 일이 남은 처리 완료. */
const REWORK_OPEN: Prisma.SpSmtClaimWhereInput = { status: 'resolved', resolutionKind: 'rework', reworkStatus: { not: 'shipped' } };

const TAB_WHERE: Readonly<Record<AdminSmtClaimTab, Prisma.SpSmtClaimWhereInput>> = {
  pending: { OR: [{ status: { in: ['open', 'reviewing'] } }, REWORK_OPEN] },
  open: { status: 'open' },
  reviewing: { status: 'reviewing' },
  rework: REWORK_OPEN,
  closed: { OR: [{ status: 'rejected' }, { status: 'resolved', NOT: REWORK_OPEN }] },
  all: {},
};

export async function countAdminSmtClaims(): Promise<AdminSmtClaimCountsType> {
  const [open, reviewing, rework, all] = await Promise.all([
    prisma.spSmtClaim.count({ where: TAB_WHERE.open }),
    prisma.spSmtClaim.count({ where: TAB_WHERE.reviewing }),
    prisma.spSmtClaim.count({ where: TAB_WHERE.rework }),
    prisma.spSmtClaim.count(),
  ]);
  const pending = open + reviewing + rework;
  return { pending, open, reviewing, rework, closed: all - pending, all };
}

/** 관리자 — 의뢰를 가로지르는 목록(SMT 메뉴 「클레임」). */
export async function listAdminSmtClaims(
  tab: AdminSmtClaimTab,
  page: number,
  pageSize: number,
): Promise<{ items: SmtClaimViewType[]; total: number; counts: AdminSmtClaimCountsType }> {
  const where = TAB_WHERE[tab];
  const [rows, total, counts] = await Promise.all([
    prisma.spSmtClaim.findMany({ where, include: CLAIM_INCLUDE, orderBy: ORDER_BY, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.spSmtClaim.count({ where }),
    countAdminSmtClaims(),
  ]);
  return { items: await serialize(rows), total, counts };
}

// ── 접수 ─────────────────────────────────────────────────────────────────────────────

export interface CreateSmtClaimInput {
  kind: string;
  affectedQty: number;
  description: string;
  requestedRemedy: string;
  createdByRole: 'customer' | 'admin';
  createdBy: string;
}

export type SmtClaimResult = { ok: true; claim: SmtClaimViewType } | { ok: false; error: SmtClaimError };

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';

/**
 * 접수 — 고객과 관리자 대리가 함께 쓴다. `ownerMbId` 를 주면 그 회원의 의뢰일 때만 받는다(남의 의뢰는 없는 것으로 답한다).
 * 자격 검사와 activeKey UNIQUE 가 겹으로 막는다 — 검사와 생성 사이의 경합은 UNIQUE 가 잡는다.
 */
export async function createSmtClaim(orderRowId: bigint, input: CreateSmtClaimInput, ownerMbId: string | null): Promise<SmtClaimResult> {
  const order = await prisma.spSmtOrder.findUnique({ where: { id: orderRowId }, select: ORDER_SELECT });
  if (order === null || (ownerMbId !== null && order.ownerMbId !== ownerMbId)) return { ok: false, error: 'NOT_FOUND' };
  const context = await loadContext(order);
  if (context.eligibility.reason !== null) return { ok: false, error: context.eligibility.reason };
  if (order.ctId === null || context.odId === null) return { ok: false, error: 'NO_ORDER' };
  // 주문 수량을 모르는 견적(수량 칸이 빈 견적서)에는 상한을 두지 않는다.
  if (context.qty > 0 && input.affectedQty > context.qty) return { ok: false, error: 'QTY_EXCEEDS_ORDER' };

  try {
    const created = await prisma.spSmtClaim.create({
      data: {
        orderRefId: order.id,
        mbId: order.ownerMbId ?? '',
        odId: context.odId,
        ctId: order.ctId,
        activeKey: smtClaimActiveKey(order.id),
        kind: input.kind,
        description: input.description,
        orderedQty: context.qty,
        affectedQty: input.affectedQty,
        requestedRemedy: input.requestedRemedy,
        createdByRole: input.createdByRole,
        createdBy: input.createdBy,
        events: { create: { action: 'submitted', actorRole: input.createdByRole, actorMbId: input.createdBy, fromStatus: null, toStatus: 'open' } },
      },
      select: { id: true },
    });
    const claim = await serializeOne(created.id);
    return claim === null ? { ok: false, error: 'NOT_FOUND' } : { ok: true, claim };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: 'ACTIVE_CLAIM' };
    throw error;
  }
}

// ── 판정 전이 · 재작업 진행 ────────────────────────────────────────────────────────────

/** 접수됨 → 검토 중 → 처리 완료 / 처리 불가. 읽은 판(expectedVersion) 그대로일 때만 쓴다. */
export async function transitionSmtClaim(id: bigint, body: AdminSmtClaimTransitionBodyType, actor: string): Promise<SmtClaimResult> {
  const current = await prisma.spSmtClaim.findUnique({ where: { id } });
  if (current === null) return { ok: false, error: 'NOT_FOUND' };
  if (current.version !== body.expectedVersion) return { ok: false, error: 'STALE_CLAIM' };
  const status = statusOf(current.status);
  const action: SmtClaimAdminAction = body.action === 'start_review' ? 'review_started' : body.action === 'resolve' ? 'resolved' : 'rejected';
  const target = status === null ? null : resolveSmtClaimTransition(status, action);
  if (target === null) return { ok: false, error: 'INVALID_TRANSITION' };

  const now = new Date();
  const data: Prisma.SpSmtClaimUpdateManyMutationInput = {
    status: target,
    version: { increment: 1 },
    adminMbId: actor,
    ...(body.action === 'start_review' ? { reviewStartedAt: now } : { closedAt: now, activeKey: null, adminResponse: body.response }),
    ...(body.action === 'resolve'
      ? {
          resolutionKind: body.resolutionKind,
          faultType: body.faultType,
          chargeAmount: body.chargeAmount ?? null,
          refundAmount: body.refundAmount ?? null,
          // 재작업은 고객이 물건을 보내는 것부터다.
          reworkStatus: body.resolutionKind === 'rework' ? 'waiting_return' : null,
        }
      : {}),
    ...(body.action === 'reject' ? { faultType: body.faultType ?? null } : {}),
  };
  const done = await prisma.$transaction(async (tx) => {
    const updated = await tx.spSmtClaim.updateMany({ where: { id, version: body.expectedVersion, status: current.status }, data });
    if (updated.count === 0) return false;
    await tx.spSmtClaimEvent.create({
      data: {
        claimId: id,
        action,
        actorRole: 'admin',
        actorMbId: actor,
        fromStatus: current.status,
        toStatus: target,
        note: body.action === 'start_review' ? null : body.response,
      },
    });
    return true;
  });
  if (!done) return { ok: false, error: 'STALE_CLAIM' };
  const claim = await serializeOne(id);
  return claim === null ? { ok: false, error: 'NOT_FOUND' } : { ok: true, claim };
}

/** 재작업 진행 — 재작업으로 종결한 클레임에서만, 한 칸씩 올리고 내린다. */
export async function moveSmtClaimRework(id: bigint, body: AdminSmtClaimReworkBodyType, actor: string): Promise<SmtClaimResult> {
  const current = await prisma.spSmtClaim.findUnique({ where: { id } });
  if (current === null) return { ok: false, error: 'NOT_FOUND' };
  if (current.version !== body.expectedVersion) return { ok: false, error: 'STALE_CLAIM' };
  const from = reworkOf(current.reworkStatus);
  if (current.status !== 'resolved' || current.resolutionKind !== 'rework' || from === null) return { ok: false, error: 'NOT_REWORK' };
  if (!canMoveSmtRework(from, body.to)) return { ok: false, error: 'INVALID_TRANSITION' };

  const note = body.note === undefined || body.note === '' ? null : body.note;
  const done = await prisma.$transaction(async (tx) => {
    const updated = await tx.spSmtClaim.updateMany({
      where: { id, version: body.expectedVersion, reworkStatus: current.reworkStatus },
      data: { reworkStatus: body.to, version: { increment: 1 } },
    });
    if (updated.count === 0) return false;
    await tx.spSmtClaimEvent.create({
      data: { claimId: id, action: 'rework', actorRole: 'admin', actorMbId: actor, fromStatus: from, toStatus: body.to, note },
    });
    return true;
  });
  if (!done) return { ok: false, error: 'STALE_CLAIM' };
  const claim = await serializeOne(id);
  return claim === null ? { ok: false, error: 'NOT_FOUND' } : { ok: true, claim };
}

// ── 첨부(고객 사진) ───────────────────────────────────────────────────────────────────

export async function uploadSmtClaimFile(claimId: bigint, file: UploadTarget, uploadedBy: 'CUSTOMER' | 'ADMIN'): Promise<void> {
  const [uploaded] = await uploadToFileServer([file], CLAIM_UPLOAD_SERVICE_TYPE);
  if (uploaded === undefined) throw new Error('클레임 파일 업로드에 실패했습니다');
  await prisma.spFile.create({
    data: {
      refType: SMT_CLAIM_FILE_REF,
      refId: claimId,
      uploadFileName: uploaded.uploadFileName,
      originFileName: file.filename,
      pathToken: uploaded.pathToken,
      size: BigInt(file.buffer.length),
      writeDate: new Date(),
      fileType: null,
      uploadedBy,
    },
  });
}

export async function getSmtClaimFileDownload(claimId: bigint, fileId: bigint): Promise<{ pathToken: string; originFileName: string } | null> {
  const row = await prisma.spFile.findUnique({ where: { id: fileId } });
  if (row?.refType !== SMT_CLAIM_FILE_REF || row.refId !== claimId) return null;
  return { pathToken: row.pathToken, originFileName: row.originFileName };
}

/** 의뢰들의 클레임 첨부를 모두 지운다(실파일 먼저 → DB). 의뢰를 지우기 전에 부른다 — sp_file 은 cascade 가 닿지 않는다. */
export async function deleteSmtClaimFilesOfOrders(orderRowIds: readonly bigint[]): Promise<void> {
  if (orderRowIds.length === 0) return;
  const claims = await prisma.spSmtClaim.findMany({ where: { orderRefId: { in: [...orderRowIds] } }, select: { id: true } });
  if (claims.length === 0) return;
  const files = await prisma.spFile.findMany({ where: { refType: SMT_CLAIM_FILE_REF, refId: { in: claims.map((claim) => claim.id) } } });
  for (const file of files) {
    await deleteFromFileServer(file.pathToken).catch(() => undefined);
    await prisma.spFile.delete({ where: { id: file.id } });
  }
}

/** 방금 읽은 클레임 한 건 — 라우트가 메일 · 응답에 쓴다. */
export const loadSmtClaim = serializeOne;
