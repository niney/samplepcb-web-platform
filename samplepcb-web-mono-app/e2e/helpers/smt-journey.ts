// SMT 의뢰 한 건을 처음부터 끝까지 흘리는 단계 도구 (docs/SMARTSMT_INTEGRATION.md §13.19)
//
// 구간별 SMT 스펙(smt-order-flow · smt-assembly · smt-eq · smt-claim …)은 그 구간만 보려고 앞 단계를 지름길로 건넌다 —
// 주문은 시험용 헤더에 카트 줄을 옮겨 만들고, PCB 의 발주 · 선적은 DB 에 직접 넣는다. 그래서 "PCB 트랙이 실제로 만든 입고가
// SMT 조립을 여는가" 같은 이음매는 아무도 보지 않았다. 여기의 단계는 **그 트랙의 실제 API** 를 탄다:
//
//   수신(서명한 견본 견적서)                    receiveSmtQuote
//   PCB 견적 — 협력사 견적요청 → 회신 → 선정+확정가   quotePcbPartByPartner
//   부품 견적 — 검토 → 협력사 견적요청 → 회신 → 선정 → 고객 회신 확정   quoteBomPartByPartner
//   SMT 견적 확정                              confirmSmtReview
//   주문 · 결제                                orderSmtByFixture(지름길) — 실제 주문서는 스펙이 PHP 화면으로 탄다
//   PCB 이행 — 발주 → EQ 승인요청 → 승인 → 생산 → 선적 → 입고 확인   issuePcbPo … receivePcbShipment
//   메탈마스크(§19) — 견적(선택) → 발주 → 확인 → 생산 → 선적 → 입고 확인      quoteMaskByPartner · fulfillMaskPart
//   부품 이행 — 발주 → 협력사 확인 → 포장 · 발송 → 입고 확인          issueBomPo … receiveBomShipment
//   사급 자재 입고 · 메탈마스크 받지 않음         recordSmtSupplied
//   자재 검수(작업지시서 확인, §23.6) → 생산 → 고객 배송 → 완료   confirmSmtWorkOrder · moveSmtAssembly · shipSmtOrder · completeSmtOrder
//
// 각 단계는 스스로 200 을 확인하고 다음 단계가 쓸 번호를 여정(SmtJourney)에 적는다. 정리(cleanupSmtJourney)는
// 이 여정이 만든 것만 지우고 남은 행 수를 돌려준다 — 스펙은 0 을 단언한다.
//
// 범위 밖: smteyes 화면(파일 업로드 → 견적 요청)은 외부 서비스라 수신 주소부터 시작한다. 결제는 무통장뿐이다.
// 협력사는 협력1(KR · KRW)만 쓴다 — 공급사(Mouser · DigiKey) 발주는 실제 카트 API 를 부르므로 타지 않는다.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { issueBomPosFromPreview, api, type ApiResult } from './api';
import { getPrisma, num } from './db';
import { API_URL, apiDir, requireCustomerCreds } from './env';
import { deleteOrderHard } from './g5';
import { signJwt } from './jwt';
import { cleanupPcbPos, createG5OrderFixture, getPartner, type PartnerFixture } from './seed';
import { askSmtOrder, cleanupSmtPartCases, smtPartRefs } from './smt';
import { buildSampleEnvelope, buildSampleMultipart, sampleFiles } from '../../apps/api/src/lib/smartsmt-sample';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

export const SMT_ANCHOR_ITEM = 'sp-smt-assy';
export const SMT_BOM_OWNER = 'smt-order';
export const SMT_JOURNEY_ADMIN = { mbId: 'e2e-admin', isAdmin: true } as const;
const OWNER_NAME = 'E2E 고객';

/** apps/api/.env 의 값 — 없으면 null. */
export function readSmtApiEnv(key: string): string | null {
  const text = readFileSync(join(apiDir, '.env'), 'utf8');
  const value = new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1]?.trim().replace(/^"|"$/g, '') ?? '';
  return value === '' ? null : value;
}

export type SmtProcess = 'pcb' | 'parts' | 'stencil' | 'smt';
export const SMT_TURNKEY: readonly SmtProcess[] = ['pcb', 'parts', 'stencil', 'smt'];

export interface SmtJourneyInit {
  /** 이 실행의 꼬리 — 주문 번호 접두(SIM-E2E-<꼬리>-)에 든다. */
  tag: string;
  /** 의뢰 표지 — 주문 번호의 끝. 한 실행 안에서 겹치지 않게. */
  key: string;
  title: string;
  /** 시킨 공정. 없으면 견본 그대로(턴키 — PCB · 부품 · 메탈마스크 · SMT). */
  processes?: readonly SmtProcess[];
  /** 부품을 시켰어도 고객이 따로 보내는 부품 줄 수(견적서 PARTS 블록의 customer_line_count). */
  customerPartLines?: number;
  /** 협력사 — 기본 협력1(KR · KRW, PCB · 부품 견적 둘 다 받는다). */
  partnerName?: string;
}

export interface SmtJourney {
  readonly tag: string;
  readonly prefix: string;
  readonly orderId: string;
  readonly title: string;
  readonly processes: readonly SmtProcess[];
  readonly customerPartLines: number;
  readonly owner: string;
  readonly partner: PartnerFixture;
  readonly secret: string;
  readonly fileServerUrl: string;
  readonly serviceMbId: string;
  /** 관리자 · 협력사 · 고객 토큰 — 부를 때마다 새로 만든다(긴 여정에서 만료되지 않게). */
  readonly A: () => string;
  readonly P: () => string;
  readonly C: () => string;
  // ── 단계가 채우는 번호 ──
  quoteSeq: number;
  orderRowId: bigint;
  quoteRowId: bigint;
  bomFixtureId: bigint;
  specId: bigint | null;
  cloneId: bigint | null;
  pcbRfqId: number | null;
  pcbPoId: number | null;
  /** 메탈마스크 Case 와 그 견적요청 · 발주서(§19). */
  maskSpecId: bigint | null;
  maskRfqId: number | null;
  maskPoId: number | null;
  bomRfqId: number | null;
  bomPoId: number | null;
  bomShipmentId: number | null;
  smtCtId: number;
  odId: string;
  /** 주문서에 적은 주문자 이름 — 실제 주문서로 만든 주문을 정리할 때의 표식. */
  buyer: string;
}

const need = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new Error(`${what} 이(가) 아직 없습니다 — 앞 단계를 먼저 밟아야 합니다`);
  return value;
};
const ok = (res: ApiResult, what: string): any => {
  expect(res.status, `${what}: ${JSON.stringify(res.json).slice(0, 400)}`).toBe(200);
  return res.json?.data;
};
/** 오늘부터 days 일 뒤(서울) — YYYY-MM-DD. */
export const smtFutureDate = (days: number): string =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date(Date.now() + days * 86_400_000));
const nowKst = (): string =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'medium' }).format(new Date());

/** multipart 업로드 — api() 는 JSON 전용이다. */
async function apiForm(token: string, path: string, fields: Record<string, string>, fileName: string, bytes: Uint8Array<ArrayBuffer>, type = 'application/zip'): Promise<ApiResult> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  form.set('file', new File([bytes], fileName, { type }));
  const res = await fetch(`${API_URL}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** 여정을 연다 — 비밀 · 고객 · 협력사를 읽는다. 아무것도 만들지 않는다. */
export async function openSmtJourney(init: SmtJourneyInit): Promise<SmtJourney> {
  const secret = readSmtApiEnv('SMARTSMT_SHARED_SECRET');
  if (secret === null) throw new Error('apps/api/.env 에 SMARTSMT_SHARED_SECRET 이 없습니다');
  const partner = await getPartner(init.partnerName ?? '협력1');
  if (partner.mbId === null) throw new Error(`${partner.name} 에 연결된 계정이 없습니다`);
  const partnerMbId = partner.mbId;
  const owner = requireCustomerCreds().id;
  const prefix = `SIM-E2E-${init.tag}-`;
  return {
    tag: init.tag,
    prefix,
    orderId: `${prefix}${init.key}`,
    title: init.title,
    processes: init.processes ?? SMT_TURNKEY,
    customerPartLines: init.customerPartLines ?? 0,
    owner,
    partner,
    secret,
    fileServerUrl: process.env.FILE_SERVER_URL ?? readSmtApiEnv('FILE_SERVER_URL') ?? 'https://file.samplepcb.kr',
    serviceMbId: process.env.SVC_BOM_MB_ID ?? readSmtApiEnv('SVC_BOM_MB_ID') ?? 'apibot',
    A: () => signJwt({ ...SMT_JOURNEY_ADMIN, ttlSec: 3_600 }),
    P: () => signJwt({ mbId: partnerMbId, ttlSec: 3_600 }),
    C: () => signJwt({ mbId: owner }),
    quoteSeq: 0,
    orderRowId: 0n,
    quoteRowId: 0n,
    bomFixtureId: 0n,
    specId: null,
    cloneId: null,
    pcbRfqId: null,
    pcbPoId: null,
    maskSpecId: null,
    maskRfqId: null,
    maskPoId: null,
    bomRfqId: null,
    bomPoId: null,
    bomShipmentId: null,
    smtCtId: 0,
    odId: '',
    buyer: '',
  };
}

// ── 수신 ────────────────────────────────────────────────────────────────────────────────────────────

/**
 * 서비스 계정의 BOM 견적 — SmartSMT 가 사내 BOM API 로 낸 견적 자리. 부품 엔진 없이 줄을 직접 심는다
 * (엔진을 타면 공급사 조회가 실제로 나간다). 두 줄 · 세트 5.
 */
async function seedServiceBomQuote(j: SmtJourney): Promise<bigint> {
  const offer = (sku: string, price: number) => ({
    offerKey: `ok2:e2e-${sku}`, supplier: 'digikey', supplierSku: sku, packaging: 'Cut Tape', breakQty: 1, unitPrice: price, currency: 'KRW',
    unitPriceKrw: price, moq: 1, orderMultiple: null, stock: 5000, priceBreaks: [{ qty: 1, price }], fetchedAt: '2026-12-03T20:39:30.000Z', pinned: false,
  });
  const item = (rowIdx: number, mpn: string, price: number) => ({
    rowIdx, mpn, bomQty: 1, orderQty: 5, matchStatus: 'auto', selectionSource: 'auto', selectedOffer: offer(`${mpn}-ND`, price),
    lineTotalKrw: price * 5, sourceRow: { referenceDesignators: [`R${String(rowIdx)}`], inputPartNumber: mpn }, sourceSheetIndex: 0, sourceSheetName: 'S0',
  });
  const key = j.orderId.slice(j.prefix.length);
  const bom = await getPrisma().spBomQuote.create({
    data: {
      mbId: j.serviceMbId, title: `E2E-SMT-BOM-${j.tag}-${key}`, fileName: 'bom.xlsx', sourceKind: 'upload', status: 'draft', buildStatus: 'ready', enrichStatus: 'done',
      procurementMode: 'sample', setQty: 5, spareQty: 0, itemsTotal: 660, shippingFee: 0, managementFee: 0, finalTotal: 660, uncostedCount: 0,
      sheets: { create: [{ sheetIndex: 0, sheetName: 'S0', status: 'parsed', componentCount: 2, selected: true }] },
      items: { create: [item(0, `E2E-R-${j.tag}-${key}`, 12), item(1, `E2E-C-${j.tag}-${key}`, 120)] },
    },
    select: { id: true },
  });
  return bom.id as bigint;
}

/**
 * SmartSMT 처럼 견적서를 보낸다(서명한 견본, 수신 주소 `POST /api/smartsmt/quotes`) — 공정 목록 · 사급 부품 줄 수를 여정대로 싣는다.
 * 응답을 그대로 돌려준다 — 받지 않는 것(주문된 의뢰 등)을 볼 때. `edit` 로 견적서를 더 고칠 수 있다(사양 변경 등).
 * 보내기 직전에 그 의뢰를 읽는다 — SmartSMT 가 언제나 하는 일이다(§33.1). 읽지 않고 보내는 것을 보려면 ask 를 false 로.
 * `seen` 은 보낸 창이 본 확정(confirmed 파트) — 의뢰를 읽어 받은 값 그대로, 확정을 보지 않은 창이면 null. 주지 않으면 싣지 않는다.
 */
export async function sendSmtQuote(
  j: SmtJourney,
  edit?: (envelope: any) => void,
  ask = true,
  seen?: { quote_id: string; confirmed_at: string } | null,
): Promise<ApiResult> {
  const wantsParts = j.processes.includes('parts');
  if (wantsParts && j.bomFixtureId === 0n) j.bomFixtureId = await seedServiceBomQuote(j);
  j.quoteSeq += 1;
  const quoteId = `Q-E2E-${j.tag}-${j.orderId.slice(j.prefix.length)}-${String(j.quoteSeq)}`;
  const files = sampleFiles();
  const envelope = buildSampleEnvelope({
    review: true, orderId: j.orderId, quoteId, ownerMbId: j.owner, ownerName: OWNER_NAME, files,
    ...(wantsParts ? { partsQuoteRef: String(j.bomFixtureId) } : {}),
  }) as any;
  envelope.header.title = j.title;
  envelope.header.processes = [...j.processes];
  const blocks: any[] = envelope.quote?.integrated?.blocks ?? [];
  // 시키지 않은 PCB · 부품의 블록은 실제 견적서처럼 "이 주문에서 사지 않음"으로 싣는다(included=false) — 견본은 턴키라
  // 공정 목록만 줄이면 사지 않는 블록의 금액이 합계에 남는다.
  const assembled = j.processes.includes('smt');
  for (const [process, name] of [['pcb', 'PCB'], ['parts', 'PARTS']] as const) {
    if (j.processes.includes(process)) continue;
    const block = blocks.find((entry) => entry?.block === name);
    if (block === undefined) continue;
    Object.assign(block, { included: false, reason: assembled ? 'CUSTOMER_SUPPLIED' : 'NOT_ORDERED', amount: null, quote_ref: null, valuation: 'NA', completeness: 'NA' });
  }
  if (j.customerPartLines > 0) {
    const parts = blocks.find((block) => block?.block === 'PARTS');
    if (parts === undefined) throw new Error('견본 견적서에 PARTS 블록이 없습니다');
    parts.detail = { ...(parts.detail ?? {}), customer_line_count: j.customerPartLines };
  }
  edit?.(envelope);
  const { boundary, body } = buildSampleMultipart(envelope, files, { quoteId, orderId: j.orderId }, seen === undefined ? {} : { confirmed: JSON.stringify(seen) });
  if (ask) await askSmtOrder(j.secret, j.orderId, j.owner);
  const sent = await fetch(`${API_URL}/api/smartsmt/quotes`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${signSmartsmtToken(j.secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF })}`,
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    body: new Uint8Array(body),
  });
  return { status: sent.status, json: await sent.json().catch(() => null) };
}

/**
 * 견적서를 보내 받게 한다. 받으면 시킨 파트의 Case 가 자동으로 생긴다: 그 번호를 여정에 적는다. 다시 부르면 같은 주문의 새 견적이 된다.
 */
export async function receiveSmtQuote(j: SmtJourney, edit?: (envelope: any) => void): Promise<void> {
  const prisma = getPrisma();
  ok(await sendSmtQuote(j, edit), '견적서 수신');
  const order = await prisma.spSmtOrder.findUnique({ where: { orderId: j.orderId }, select: { id: true, latestQuoteId: true } });
  if (order === null) throw new Error(`의뢰 ${j.orderId} 가 저장되지 않았습니다`);
  j.orderRowId = order.id as bigint;
  j.quoteRowId = order.latestQuoteId as bigint;
  const refs = await smtPartRefs(j.orderId);
  j.specId = refs.get('pcb') ?? null;
  j.maskSpecId = refs.get('stencil') ?? null;
  j.cloneId = refs.get('parts') ?? null;
}

// ── SMT 쪽 읽기 ─────────────────────────────────────────────────────────────────────────────────────

export interface SmtJourneyAssembly {
  stage: string;
  /** 조립을 시킨 의뢰인가 — 아니면 생산 단계가 없다(§23). */
  assembled: boolean;
  arrived: number;
  materialTotal: number;
  /** 같은 주문의 아직 끝나지 않은 다른 의뢰. */
  waitingMates: { orderRowId: number; title: string }[];
  delivery: { recipientName: string; company: string | null; invoiceNo: string | null; shippedAt: string | null } | null;
  materialsReady: boolean;
  waiting: string[];
  supplied: { kind: string; reason: string; lines: number | null; status: string; by: string | null; note: string | null; tracked: boolean; waivable: boolean }[];
  waitingSupplied: string[];
  openEqs: number;
  next: string | null;
  prev: string | null;
  blockReason: string | null;
  odId: string | null;
  odStatus: string | null;
  canShip: boolean;
  /** 「적합」이 아닌 검사성적서(§26) — 있으면 사유를 적어야 배송한다. */
  inspectionHolds: { orderRowId: number; title: string; quoteRowId: number | null; kind: string; decision: string }[];
  canComplete: boolean;
  history: { from: string; to: string; by: string; note: string | null; forced: boolean; shipped: boolean; shippedHeld: string | null }[];
}
export interface SmtJourneyDetail {
  parts: { kind: string; requested: boolean; refId: number | null; creatable: boolean; blockReason: string | null; received: boolean; summary: string | null; stale: boolean }[];
  trackPrices: { kind: string; block: string | null; line: string | null; refId: number | null; state: string; amount: number | null; trackPrice: number | null }[];
  assembly: SmtJourneyAssembly | null;
  review: { status: string; totals: { total: number | null } } | null;
}

/** 관리자 상세(지금 견적) — 파트 · 트랙의 금액 · 조립 카드. */
export async function smtDetail(j: SmtJourney): Promise<SmtJourneyDetail> {
  return ok(await api(j.A(), 'GET', `/api/admin/smt/quotes/${String(j.quoteRowId)}`), 'SMT 상세') as SmtJourneyDetail;
}
/** 조립 카드 — 주문 전이면 던진다. */
export async function smtAssembly(j: SmtJourney): Promise<SmtJourneyAssembly> {
  const found = (await smtDetail(j)).assembly;
  if (found === null) throw new Error('조립 카드가 없습니다(주문 전)');
  return found;
}
export interface SmtJourneyProgress {
  track: string;
  /** smt 만 — 조립을 시키지 않은 의뢰(§23). */
  noAssembly?: boolean;
  ctId: number | null;
  projectName: string;
  stage: string;
  label: string;
  shortLabel: string;
}
/** 고객이 보는 진행 — 주문내역(PHP)이 부르는 그 API. */
export async function smtCustomerProgress(j: SmtJourney): Promise<SmtJourneyProgress[]> {
  return (ok(await api(j.C(), 'GET', `/api/order-progress?odId=${j.odId}`), '고객 진행') as { items: SmtJourneyProgress[] }).items;
}
/** 「생산·납품」 목록에서 이 의뢰가 어느 칸에 있는가 — 없으면 null. */
export async function smtQueueBucket(j: SmtJourney): Promise<string | null> {
  const data = ok(await api(j.A(), 'GET', '/api/admin/smt/assembly-queue?tab=all&pageSize=100'), '생산·납품 목록') as { items: { orderRowId: number; bucket: string }[] };
  return data.items.find((item) => item.orderRowId === Number(j.orderRowId))?.bucket ?? null;
}

// ── 견적 — 트랙의 실제 경로 ─────────────────────────────────────────────────────────────────────────

/** PCB 파트의 견적: 관리자 견적요청 → 협력사 회신 → 관리자 선정 + 확정가(부가세 포함). 확정가가 SMT 견적의 PCB 금액이 된다. */
export async function quotePcbPartByPartner(j: SmtJourney, opts: { partnerPrice?: number; finalPrice?: number } = {}): Promise<{ partnerPrice: number; finalPrice: number }> {
  const specId = String(need(j.specId, 'PCB Case'));
  const partnerPrice = opts.partnerPrice ?? 61_000;
  const finalPrice = opts.finalPrice ?? 95_700;
  const sent = ok(await api(j.A(), 'POST', `/api/admin/pcb-projects/${specId}/rfqs`, { partnerIds: [num(j.partner.id)] }), 'PCB 견적요청');
  const row = (sent.rfqs as any[]).find((rfq) => rfq.partnerId === num(j.partner.id));
  if (row === undefined) throw new Error('PCB 견적요청 응답에 협력사 줄이 없습니다');
  j.pcbRfqId = row.rfqId as number;
  ok(
    await api(j.P(), 'PUT', `/api/partner/pcb-rfqs/${String(j.pcbRfqId)}`, { price: partnerPrice, quotedDeliveryDate: smtFutureDate(10), memo: `[SMT 여정 ${j.tag}] 회신` }),
    'PCB 협력사 회신',
  );
  ok(await api(j.A(), 'POST', `/api/admin/pcb-projects/${specId}/rfqs/${String(j.pcbRfqId)}/select`, { finalPrice }), 'PCB 선정+확정가');
  return { partnerPrice, finalPrice };
}

/**
 * 부품 파트의 견적: [검토 시작] → 협력사 견적요청 → 품목마다 회신 → 품목마다 선정 → 관리자 품목 확인 → 고객 회신 확정.
 * 확정 합계(부가세 별도)가 SMT 견적의 부품 금액이 된다. 회신 메일은 보내지 않는다(SMT 견적이 고객에게 간다).
 */
export async function quoteBomPartByPartner(j: SmtJourney, opts: { unitPrice?: number; confirmedTotal?: number } = {}): Promise<{ partnerTotal: number; confirmedTotal: number; lines: number }> {
  const quoteId = String(need(j.cloneId, '부품 Case'));
  const unitPrice = opts.unitPrice ?? 100;
  ok(await api(j.A(), 'PATCH', `/api/admin/bom-quotes/${quoteId}`, { status: 'reviewing' }), 'BOM 검토 시작');
  ok(await api(j.A(), 'POST', `/api/admin/bom-quotes/${quoteId}/rfqs`, { partnerIds: [num(j.partner.id)] }), 'BOM 견적요청');
  const listed = ok(await api(j.A(), 'GET', `/api/admin/bom-quotes/${quoteId}/rfqs`), 'BOM 견적요청 현황');
  const rfq = (listed.rfqs as any[]).find((entry) => entry.partnerId === num(j.partner.id));
  if (rfq === undefined) throw new Error('BOM 견적요청 현황에 협력사 줄이 없습니다');
  j.bomRfqId = rfq.rfqId as number;

  const detail = ok(await api(j.P(), 'GET', `/api/partner/rfqs/${String(j.bomRfqId)}`), '협력사 BOM 견적요청 상세');
  const asked = detail.items as { quoteItemId: string; orderQty: number }[];
  expect(asked.length, '견적요청 품목 수').toBeGreaterThan(0);
  let partnerTotal = 0;
  const items = asked.map((item, index) => {
    const price = unitPrice + index * 10;
    partnerTotal += price * item.orderQty;
    return { quoteItemId: item.quoteItemId, unitPrice: price, replyQty: item.orderQty, moq: 1, stock: item.orderQty + 100, dateCode: '25+', leadTime: '재고 보유', memo: null };
  });
  const replied = ok(
    await api(j.P(), 'PUT', `/api/partner/rfqs/${String(j.bomRfqId)}`, { items, deliveryDate: smtFutureDate(7), memo: `[SMT 여정 ${j.tag}] 전 품목 회신` }),
    '협력사 BOM 회신',
  );
  expect(replied.status, '회신 뒤 견적요청 상태').toBe('quoted');

  const after = ok(await api(j.A(), 'GET', `/api/admin/bom-quotes/${quoteId}/rfqs`), 'BOM 회신 현황');
  const quoted = (after.rfqs as any[]).find((entry) => entry.rfqId === j.bomRfqId);
  for (const item of quoted.items as { quoteItemId: string; rfqItemId: number }[]) {
    ok(await api(j.A(), 'POST', `/api/admin/bom-quotes/${quoteId}/rfq-selection`, { kind: 'partner', itemId: item.quoteItemId, rfqItemId: item.rfqItemId }), `품목 ${item.quoteItemId} 선정`);
  }
  const reviewing = ok(await api(j.A(), 'GET', `/api/admin/bom-quotes/${quoteId}`), 'BOM 상세');
  const pending = (reviewing.items as any[]).filter((item) => item.adminReview?.required === true && item.adminReview?.completed !== true);
  if (pending.length > 0) {
    ok(
      await api(j.A(), 'PUT', `/api/admin/bom-quotes/${quoteId}/item-reviews`, {
        itemIds: pending.map((item) => item.id), completed: true, expectedQuoteUpdatedAt: reviewing.updatedAt, reason: `[SMT 여정 ${j.tag}] 협력사 회신 확인`,
      }),
      'BOM 품목 확인',
    );
  }
  const confirmedTotal = opts.confirmedTotal ?? Math.ceil((partnerTotal * 1.2) / 1_000) * 1_000;
  ok(await api(j.A(), 'POST', `/api/admin/bom-quotes/${quoteId}/complete`, { confirmedTotal, sendEmail: false }), 'BOM 고객 회신 확정');
  return { partnerTotal, confirmedTotal, lines: asked.length };
}

/** SMT 견적 확정 본문의 기본 — 견본(판 9)의 빈 항목 둘: 피더 작업비 · 배송. */
/** 부품 총액을 줄 합계와 다르게 확정하는 여정이라 안내 글을 적는다 — 비우면 확정되지 않는다(docs §29.5). */
const REVIEW_NOTE = '시험 견적입니다 — 부품 금액에 관리비가 들어 있습니다.';
export const SMT_REVIEW_BASE = { lineAmounts: { 'SMT-P03': 30_000 }, blockAmounts: { SHIPPING: 5_000 }, customerNote: REVIEW_NOTE } as const;

/** SMT 견적을 저장 · 확정한다 — 결과를 그대로 돌려준다(막히는 것을 볼 수 있게). */
export function saveSmtReview(j: SmtJourney, confirm: boolean, over: { lineAmounts?: Record<string, number>; blockAmounts?: Record<string, number> } = {}): Promise<ApiResult> {
  return api(j.A(), 'PUT', `/api/admin/smt/quotes/${String(j.quoteRowId)}/review`, {
    lineAmounts: { ...SMT_REVIEW_BASE.lineAmounts, ...over.lineAmounts },
    blockAmounts: { ...SMT_REVIEW_BASE.blockAmounts, ...over.blockAmounts },
    customerNote: REVIEW_NOTE,
    confirm,
  });
}
/** 확정하고 확정 합계(부가세 포함)를 돌려준다. */
export async function confirmSmtReview(j: SmtJourney, over: { lineAmounts?: Record<string, number>; blockAmounts?: Record<string, number> } = {}): Promise<number> {
  ok(await saveSmtReview(j, true, over), 'SMT 견적 확정');
  const mine = ok(await api(j.C(), 'GET', '/api/smt/orders?pageSize=100'), '고객의 SMT 의뢰 목록') as { items: { orderId: string; confirmedTotal: number | null; orderable: boolean }[] };
  const row = mine.items.find((item) => item.orderId === j.orderId);
  expect(row, '고객 목록의 의뢰').toMatchObject({ orderable: true });
  return row?.confirmedTotal ?? 0;
}

// ── 주문 · 결제 ─────────────────────────────────────────────────────────────────────────────────────

/**
 * 지름길 — 고객 API 로 카트에 담고, 시험용 주문 헤더(입금)에 그 줄을 옮겨 "결제된 주문"을 만든다.
 * 실제 주문서 · 입금확인은 통합 여정 스펙이 화면으로 탄다. 조합 변형은 이 길로 빨리 건넌다.
 */
export async function orderSmtByFixture(j: SmtJourney, buyer: string): Promise<void> {
  const prisma = getPrisma();
  const cartId = `7${String(Date.now())}`;
  const placed = ok(await api(signJwt({ mbId: j.owner, cartId }), 'POST', '/api/smt/orders/order', { orderIds: [j.orderId] }), 'SMT 주문 담기') as { orderedCtIds: number[] };
  j.smtCtId = placed.orderedCtIds[0] ?? 0;
  expect(j.smtCtId, 'SMT 카트 줄').toBeGreaterThan(0);
  const fixture = await createG5OrderFixture(j.owner, buyer);
  j.odId = fixture.odId;
  j.buyer = buyer;
  await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE ct_id = ?`, fixture.ctId);
  await prisma.$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = '입금' WHERE ct_id = ?`, j.odId, j.smtCtId);
}

/** 다른 여정의 주문에 함께 담는다 — 한 주문에 SMT 의뢰가 둘. 정리는 이 여정부터 한다(주문은 host 가 지운다). */
export async function orderSmtInto(j: SmtJourney, host: SmtJourney): Promise<void> {
  const cartId = `7${String(Date.now())}`;
  const placed = ok(await api(signJwt({ mbId: j.owner, cartId }), 'POST', '/api/smt/orders/order', { orderIds: [j.orderId] }), 'SMT 주문 담기') as { orderedCtIds: number[] };
  j.smtCtId = placed.orderedCtIds[0] ?? 0;
  expect(j.smtCtId, 'SMT 카트 줄').toBeGreaterThan(0);
  await getPrisma().$executeRawUnsafe(`UPDATE g5_shop_cart SET od_id = ?, ct_status = '입금' WHERE ct_id = ?`, host.odId, j.smtCtId);
}

/** 주문서(/shop/orderform.php)를 채운다 — 무통장, 받는 사람은 주문자와 같게, 약관 동의까지. 내지는 않는다. */
export async function fillShopOrderForm(page: any, buyer: string): Promise<void> {
  const fill = async (selector: string, value: string): Promise<void> => {
    const input = page.locator(selector).first();
    if ((await input.count()) > 0) await input.fill(value);
  };
  await fill('input[name="od_name"]', buyer);
  await fill('input[name="od_tel"]', '02-000-0000');
  await fill('input[name="od_hp"]', '010-0000-0000');
  await fill('input[name="od_zip"]', '06236');
  await fill('input[name="od_addr1"]', '서울 강남구 테헤란로 1');
  await fill('input[name="od_addr2"]', 'e2e');
  await page.waitForTimeout(600); // '주문자와 동일'이 주문자 입력을 따라 받는분을 채운다(300ms 디바운스)
  if ((await page.locator('input[name="od_b_name"]').inputValue().catch(() => '')) === '') {
    await fill('input[name="od_b_name"]', buyer);
    await fill('input[name="od_b_hp"]', '010-0000-0000');
    await fill('input[name="od_b_zip"]', '06236');
    await fill('input[name="od_b_addr1"]', '서울 강남구 테헤란로 1');
  }
  const bank = page.locator('input[name="od_settle_case"][value*="무통장"]');
  if ((await bank.count()) > 0 && !(await bank.first().isChecked())) await bank.first().check({ force: true });
  const account = page.locator('select[name="od_bank_account"]');
  if ((await account.count()) > 0 && (await account.first().inputValue().catch(() => '')) === '') await account.first().selectOption({ index: 0 });
  await fill('input[name="od_deposit_name"]', buyer);
  for (const box of await page.locator('input[type=checkbox][name*="agree"]').all()) await box.check().catch(() => undefined);
}

/**
 * 실제 길 — 고객이 견적관리(/shop/quotes)에서 그 SMT 줄을 골라 [바로 주문] → 주문서를 채워 무통장으로 낸다.
 * `page` 는 고객의 진짜 로그인 세션(newPhpSession)이다. 끝나면 '주문'(미입금) 상태의 영카트 주문이 있다.
 * `also` 를 주면 그 의뢰들도 함께 골라 한 주문으로 낸다 — 주문을 지우는 일은 `j` 가 맡는다(`also` 에는 주문자를 적지 않는다).
 */
export async function orderSmtViaShop(j: SmtJourney, page: any, buyer: string, also: readonly SmtJourney[] = []): Promise<void> {
  const prisma = getPrisma();
  await page.goto(`/shop/quotes?_t=${String(Date.now())}`);
  for (const picked of [j, ...also]) {
    // 줄은 의뢰 번호(체크 값)로 고른다 — 이름은 겹칠 수 있다(같은 보드를 다시 주문 · 견본을 여러 번 만든다).
    const row = page.locator('#sp-quotes-rows li[data-type="smt"]').filter({ has: page.locator(`input.sp-smt__check[value="${picked.orderId}"]`) });
    await row.waitFor();
    const check = row.locator('input.sp-smt__check');
    expect(await check.isDisabled(), `확정된 의뢰의 체크(${picked.title})`).toBe(false);
    await row.locator('label[for^="sp-smt-check-"]').click();
    expect(await check.isChecked()).toBe(true);
  }
  await page.locator('.js-sp-quotes-direct:visible').first().click();
  await page.waitForURL('**/shop/orderform*', { timeout: 30_000 });
  await page.locator('#sod_list tbody tr').filter({ hasText: j.title }).first().waitFor({ state: 'visible', timeout: 15_000 });
  await fillShopOrderForm(page, buyer);
  page.once('dialog', (dialog: any) => void dialog.accept());
  await page.getByText(/주문하기|결제하기/).last().click();

  for (const placed of [j, ...also]) {
    const ctId = async (): Promise<number> => Number(((await prisma.spSmtOrder.findUnique({ where: { orderId: placed.orderId }, select: { ctId: true } })) as { ctId: number | null } | null)?.ctId ?? 0);
    const cart = async (): Promise<{ od_id: string; ct_status: string } | undefined> =>
      ((await prisma.$queryRawUnsafe(`SELECT od_id, ct_status FROM g5_shop_cart WHERE ct_id = ?`, await ctId())) as { od_id: string | bigint; ct_status: string }[]).map((found) => ({
        od_id: String(found.od_id),
        ct_status: found.ct_status,
      }))[0];
    await expect.poll(async () => (await cart())?.ct_status ?? '', { timeout: 30_000, message: '주문서를 냈는데 카트 줄이 주문으로 바뀌지 않았습니다' }).toBe('주문');
    placed.smtCtId = await ctId();
    placed.odId = (await cart())?.od_id ?? '';
    expect(placed.odId, '영카트 주문 번호').toMatch(/^\d{10,}$/);
  }
  j.buyer = buyer;
  for (const placed of also) expect(placed.odId, '한 주문').toBe(j.odId);
}

// ── PCB 이행 — 협력 트랙의 실제 경로 ────────────────────────────────────────────────────────────────

/** 관리자가 PCB 발주서를 낸다 — 결과를 그대로 돌려준다(입금 전에는 막힌다). */
export function tryIssuePcbPo(j: SmtJourney): Promise<ApiResult> {
  return api(j.A(), 'POST', `/api/admin/pcb-projects/${String(need(j.specId, 'PCB Case'))}/pos`, { partnerId: num(j.partner.id), rfqId: need(j.pcbRfqId, 'PCB 견적요청') });
}
export async function issuePcbPo(j: SmtJourney): Promise<number> {
  const data = ok(await tryIssuePcbPo(j), 'PCB 발주');
  const po = (data.pos as any[]).find((entry) => entry.partnerId === num(j.partner.id));
  if (po === undefined) throw new Error('PCB 발주 응답에 협력사 발주서가 없습니다');
  j.pcbPoId = po.poId as number;
  return j.pcbPoId;
}
/** 협력사: EQ · Working 파일을 올리고 승인을 요청한다. */
export async function requestPcbEq(j: SmtJourney): Promise<void> {
  const poId = String(need(j.pcbPoId, 'PCB 발주서'));
  const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]); // 최소 zip 머리
  for (const fileType of ['eq', 'working']) {
    const up = await apiForm(j.P(), `/api/partner/pcb-pos/${poId}/eq-files`, { fileType }, `${fileType}-smt-${j.tag}.zip`, bytes);
    expect(up.status, `${fileType} 업로드: ${JSON.stringify(up.json).slice(0, 300)}`).toBe(200);
  }
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${poId}/eq-request`, {}), 'EQ 승인요청');
}
/** 관리자: EQ 를 승인한다. */
export async function approvePcbEq(j: SmtJourney): Promise<void> {
  ok(await api(j.A(), 'POST', `/api/admin/pcb-projects/${String(need(j.specId, 'PCB Case'))}/pos/${String(need(j.pcbPoId, 'PCB 발주서'))}/eq-approve`, {}), 'EQ 승인');
}
/** 협력사: 생산 시작 → 생산 완료. */
export async function producePcb(j: SmtJourney, upTo: 'producing' | 'produced' = 'produced'): Promise<void> {
  const poId = String(need(j.pcbPoId, 'PCB 발주서'));
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${poId}/production-start`, {}), '생산 시작');
  if (upTo === 'produced') ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${poId}/production-complete`, {}), '생산 완료');
}
export async function completePcbProduction(j: SmtJourney): Promise<void> {
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${String(need(j.pcbPoId, 'PCB 발주서'))}/production-complete`, {}), '생산 완료');
}
/** 협력사: 보드를 담고 국내 택배로 보낸다(운송 중). */
export async function shipPcb(j: SmtJourney): Promise<void> {
  const poId = need(j.pcbPoId, 'PCB 발주서');
  ok(await api(j.P(), 'POST', '/api/partner/pcb-shipments/box', { poId }), 'PCB 선적 담기');
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${String(poId)}/shipment/advance`, { carrier: 'CJ대한통운', trackingNumber: `SMT-PCB-${j.tag}` }), 'PCB 발송');
}
/** 관리자: 입고 확인 — SMT 조립 게이트의 PCB 신호다. */
export async function receivePcbShipment(j: SmtJourney): Promise<void> {
  ok(
    await api(j.A(), 'POST', `/api/admin/pcb-projects/${String(need(j.specId, 'PCB Case'))}/pos/${String(need(j.pcbPoId, 'PCB 발주서'))}/shipment/receive`, { note: `[SMT 여정 ${j.tag}] PCB 입고` }),
    'PCB 입고 확인',
  );
}
/** PCB 이행을 한 번에 — 발주부터 입고 확인까지. */
export async function fulfillPcbPart(j: SmtJourney): Promise<void> {
  await issuePcbPo(j);
  await requestPcbEq(j);
  await approvePcbEq(j);
  await producePcb(j);
  await shipPcb(j);
  await receivePcbShipment(j);
}

// ── 메탈마스크(§19) — PCB 협력 트랙의 스텐실 갈래, 실제 경로 ──────────────────────────────────────────

/**
 * 메탈마스크의 견적: 관리자 견적요청 → 협력사 회신 → 선정. `supply` 를 주면 공급가도 함께 등록한다(저장은 부가세 포함 —
 * 화면이 하는 환산과 같다). 주문된 뒤에는 공급가를 등록할 수 없으므로 주지 않는다.
 */
export async function quoteMaskByPartner(j: SmtJourney, opts: { partnerPrice?: number; supply?: number } = {}): Promise<void> {
  const specId = String(need(j.maskSpecId, '메탈마스크 Case'));
  const sent = ok(await api(j.A(), 'POST', `/api/admin/pcb-projects/${specId}/rfqs`, { partnerIds: [num(j.partner.id)] }), '메탈마스크 견적요청');
  const row = (sent.rfqs as any[]).find((rfq) => rfq.partnerId === num(j.partner.id));
  if (row === undefined) throw new Error('메탈마스크 견적요청 응답에 협력사 줄이 없습니다');
  j.maskRfqId = row.rfqId as number;
  ok(
    await api(j.P(), 'PUT', `/api/partner/pcb-rfqs/${String(j.maskRfqId)}`, { price: opts.partnerPrice ?? 70_000, quotedDeliveryDate: smtFutureDate(5), memo: `[SMT 여정 ${j.tag}] 메탈마스크 회신` }),
    '메탈마스크 협력사 회신',
  );
  ok(
    await api(j.A(), 'POST', `/api/admin/pcb-projects/${specId}/rfqs/${String(j.maskRfqId)}/select`, opts.supply === undefined ? {} : { finalPrice: opts.supply + Math.round(opts.supply * 0.1) }),
    '메탈마스크 선정',
  );
}
/** 관리자가 메탈마스크 발주서를 낸다 — 결과를 그대로 돌려준다(입금 전에는 막힌다). */
export function tryIssueMaskPo(j: SmtJourney): Promise<ApiResult> {
  return api(j.A(), 'POST', `/api/admin/pcb-projects/${String(need(j.maskSpecId, '메탈마스크 Case'))}/pos`, {
    partnerId: num(j.partner.id),
    // 견적요청 없이도 발주가를 직접 넣어 낼 수 있다.
    ...(j.maskRfqId === null ? { priceOriginal: 70_000 } : { rfqId: j.maskRfqId }),
  });
}
export async function issueMaskPo(j: SmtJourney): Promise<number> {
  const data = ok(await tryIssueMaskPo(j), '메탈마스크 발주');
  const po = (data.pos as any[]).find((entry) => entry.partnerId === num(j.partner.id));
  if (po === undefined) throw new Error('메탈마스크 발주 응답에 협력사 발주서가 없습니다');
  j.maskPoId = po.poId as number;
  return j.maskPoId;
}
/** 협력사: 좌표파일 없이 확인을 요청한다 — SMT 의뢰의 메탈마스크는 좌표파일이 선택이다. */
export async function requestMaskReview(j: SmtJourney, note = ''): Promise<void> {
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${String(need(j.maskPoId, '메탈마스크 발주서'))}/eq-request`, note === '' ? {} : { note }), '메탈마스크 확인 요청');
}
/** 관리자 확인 → 협력사 생산 시작 · 완료. */
export async function approveAndProduceMask(j: SmtJourney): Promise<void> {
  const poId = String(need(j.maskPoId, '메탈마스크 발주서'));
  ok(await api(j.A(), 'POST', `/api/admin/pcb-projects/${String(need(j.maskSpecId, '메탈마스크 Case'))}/pos/${poId}/eq-approve`, {}), '메탈마스크 확인');
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${poId}/production-start`, {}), '메탈마스크 생산 시작');
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${poId}/production-complete`, {}), '메탈마스크 생산 완료');
}
/** 협력사: 담고 국내 택배로 보낸다. */
export async function shipMask(j: SmtJourney): Promise<void> {
  const poId = need(j.maskPoId, '메탈마스크 발주서');
  ok(await api(j.P(), 'POST', '/api/partner/pcb-shipments/box', { poId }), '메탈마스크 선적 담기');
  ok(await api(j.P(), 'POST', `/api/partner/pcb-pos/${String(poId)}/shipment/advance`, { carrier: 'CJ대한통운', trackingNumber: `SMT-MASK-${j.tag}` }), '메탈마스크 발송');
}
/** 관리자: 입고 확인 — SMT 조립 게이트의 메탈마스크 신호다. */
export async function receiveMask(j: SmtJourney): Promise<void> {
  ok(
    await api(j.A(), 'POST', `/api/admin/pcb-projects/${String(need(j.maskSpecId, '메탈마스크 Case'))}/pos/${String(need(j.maskPoId, '메탈마스크 발주서'))}/shipment/receive`, { note: `[SMT 여정 ${j.tag}] 메탈마스크 입고` }),
    '메탈마스크 입고 확인',
  );
}
/** 메탈마스크 이행을 한 번에 — 발주부터 입고 확인까지. */
export async function fulfillMaskPart(j: SmtJourney): Promise<void> {
  await issueMaskPo(j);
  await requestMaskReview(j);
  await approveAndProduceMask(j);
  await shipMask(j);
  await receiveMask(j);
}

// ── 부품 이행 — 스마트 BOM 트랙의 실제 경로 ─────────────────────────────────────────────────────────

/** 관리자가 부품 발주서를 낸다 — 결과를 그대로 돌려준다(입금 전에는 막힌다). */
export function tryIssueBomPo(j: SmtJourney): Promise<ApiResult> {
  return issueBomPosFromPreview(j.A(), `/api/admin/bom-quotes/${String(need(j.cloneId, '부품 Case'))}/pos`, { partnerIds: [num(j.partner.id)], memo: `[SMT 여정 ${j.tag}] 부품 발주` });
}
/** 발주 → 협력사 발주 확인. */
export async function issueBomPo(j: SmtJourney): Promise<number> {
  const data = ok(await tryIssueBomPo(j), '부품 발주');
  const po = (data.pos as any[]).find((entry) => entry.partnerId === num(j.partner.id));
  if (po === undefined) throw new Error('부품 발주 응답에 협력사 발주서가 없습니다');
  j.bomPoId = po.poId as number;
  const confirmed = ok(await api(j.P(), 'POST', `/api/partner/pos/${String(j.bomPoId)}/confirm`), '협력사 발주 확인');
  expect(confirmed.status, '발주 확인 뒤 상태').toBe('confirmed');
  return j.bomPoId;
}
/** 협력사: 발송을 만들고, 품목마다 한 포장으로 담아, 국내 택배로 보낸다(운송 중). */
export async function shipBom(j: SmtJourney): Promise<void> {
  const poId = need(j.bomPoId, '부품 발주서');
  const created = ok(await api(j.P(), 'POST', '/api/partner/shipments', { poIds: [poId] }), '부품 발송 생성');
  j.bomShipmentId = created.shipmentId as number;
  const base = `/api/partner/shipments/${String(j.bomShipmentId)}/packing-list`;
  const draft = ok(await api(j.P(), 'GET', base), '선적 리스트 초안');
  ok(
    await api(j.P(), 'PUT', base, {
      items: (draft.items as { poItemId: number; expectedQty: number }[]).map((item, index) => ({
        poItemId: item.poItemId,
        packages: [{ packageId: null, quantity: item.expectedQty, lotNo: `LOT-${j.tag}-${String(index + 1)}`, dateCode: '25+' }],
      })),
    }),
    '선적 리스트 저장',
  );
  ok(await api(j.P(), 'POST', `${base}/print`), '선적 리스트 확정');
  const tracking = `SMT-BOM-${j.tag}`;
  ok(
    await api(j.P(), 'POST', `/api/partner/pos/${String(poId)}/shipment/advance`, { carrier: 'CJ대한통운', trackingNumber: tracking, trackingUrl: `https://example.test/track/${tracking}` }),
    '부품 발송',
  );
}
/** 관리자: 입고 확인 — SMT 조립 게이트의 부품 신호다. */
export async function receiveBomShipment(j: SmtJourney): Promise<void> {
  ok(
    await api(j.A(), 'POST', `/api/admin/bom-quotes/${String(need(j.cloneId, '부품 Case'))}/pos/${String(need(j.bomPoId, '부품 발주서'))}/shipment/receive`, { note: `[SMT 여정 ${j.tag}] 부품 입고` }),
    '부품 입고 확인',
  );
}
/** 부품 이행을 한 번에 — 발주부터 입고 확인까지. */
export async function fulfillBomPart(j: SmtJourney): Promise<void> {
  await issueBomPo(j);
  await shipBom(j);
  await receiveBomShipment(j);
}

// ── SMT 이행 ────────────────────────────────────────────────────────────────────────────────────────

/** 사급 자재의 입고 · 메탈마스크의 받지 않음 기록 — 결과를 그대로 돌려준다. */
export function recordSmtSupplied(j: SmtJourney, kind: string, action: 'received' | 'waived' | 'undone', note?: string): Promise<ApiResult> {
  return api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/supplied`, { kind, action, ...(note === undefined ? {} : { note }) });
}
export interface SmtJourneyWorkLine {
  key: string;
  kind: string;
  partNo: string;
  needQty: number;
  state: string;
  basis: string;
  check: { at: string; by: string; note: string | null } | null;
}
export interface SmtJourneyWorkOrder {
  lines: SmtJourneyWorkLine[];
  /** 미실장(NC) — 확인할 줄이 아니다. */
  ncLines: { key: string; partNo: string; refs: string[] }[];
  progress: { done: number; total: number; unordered: number; short: number };
  plannedOn: string | null;
  editable: boolean;
}
/** 작업지시서(§23.6) — 결제된, 조립을 시킨 의뢰에만 있다. */
export async function smtWorkOrder(token: string, orderRowId: bigint | number): Promise<SmtJourneyWorkOrder> {
  return ok(await api(token, 'GET', `/api/admin/smt/orders/${String(orderRowId)}/work-order`), '작업지시서') as SmtJourneyWorkOrder;
}
/** 작업지시서의 남은 줄을 모두 확인한다 — 모자라거나 발주하지 않은 줄은 사유를 함께 적는다. 확인해야 키팅으로 넘어간다. */
export async function confirmSmtWorkOrder(token: string, orderRowId: bigint | number): Promise<SmtJourneyWorkOrder> {
  const path = `/api/admin/smt/orders/${String(orderRowId)}/work-order/checks`;
  const open = (await smtWorkOrder(token, orderRowId)).lines.filter((line) => line.check === null);
  const problem = (line: SmtJourneyWorkLine): boolean => line.state === 'short' || line.state === 'unordered';
  const pick = (lines: SmtJourneyWorkLine[]) => lines.map(({ key, basis }) => ({ key, basis }));
  const plain = open.filter((line) => !problem(line));
  const noted = open.filter(problem);
  if (plain.length > 0) ok(await api(token, 'POST', path, { lines: pick(plain), checked: true }), '작업지시서 확인');
  if (noted.length > 0) ok(await api(token, 'POST', path, { lines: pick(noted), checked: true, note: '보유 재고 사용' }), '작업지시서 확인(사유)');
  const done = await smtWorkOrder(token, orderRowId);
  if (done.progress.done !== done.progress.total) throw new Error(`작업지시서에 남은 줄이 있습니다: ${JSON.stringify(done.progress)}`);
  return done;
}
export interface SmtJourneyInspection {
  meta: { status: string; docNo: string | null; revision: number; writable: boolean; blockedText: string | null; applicable: boolean; issuedBy: string | null };
  sheet: Record<string, unknown> & { photos: { fileId: number }[] };
  auto: Record<string, unknown>;
}
/** 검사성적서 두 장(§26) — 결제된, 조립을 시킨 의뢰에만 있다. */
export async function smtInspections(token: string, orderRowId: bigint | number): Promise<{ pcba: SmtJourneyInspection; bom: SmtJourneyInspection & { sheet: { rows: { key: string; no: number; needQty: number; received: number | null; status: string | null }[] } } }> {
  return ok(await api(token, 'GET', `/api/admin/smt/orders/${String(orderRowId)}/inspections`), '검사성적서') as never;
}
/** 검사성적서에 사진 한 장을 올린다(PNG) — 결과를 그대로 돌려준다. 적을 수 없는 때의 거절을 볼 때 쓴다. */
export function tryAddSmtInspectionPhoto(token: string, orderRowId: bigint | number, kind: 'pcba' | 'bom', bytes: Uint8Array<ArrayBuffer>): Promise<ApiResult> {
  return apiForm(token, `/api/admin/smt/orders/${String(orderRowId)}/inspections/${kind}/photos`, {}, 'photo.png', bytes, 'image/png');
}
/** 생산 단계 이동 — 결과를 그대로 돌려준다. 키팅으로 올리려면 먼저 confirmSmtWorkOrder 로 확인한다. */
export function moveSmtAssembly(j: SmtJourney, to: string, extra: { force?: boolean; note?: string } = {}): Promise<ApiResult> {
  return api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/assembly`, { to, ...extra });
}
/** 고객 배송 처리(택배) — 화면의 [배송 처리]가 부르는 그 주소. */
export function shipSmtOrder(j: SmtJourney, invoiceNo: string): Promise<ApiResult> {
  return api(j.A(), 'PATCH', `/api/admin/orders/${j.odId}/force-status`, {
    target: '배송',
    delivery: { method: 'parcel', deliveryCompany: 'CJ대한통운', invoiceNo, invoiceTime: nowKst() },
    sendMail: false,
    preserveCanceled: true,
  });
}
/** 배송 완료 처리. */
export function completeSmtOrder(j: SmtJourney): Promise<ApiResult> {
  return api(j.A(), 'PATCH', `/api/admin/orders/${j.odId}/force-status`, { target: '완료', preserveCanceled: true });
}
/** 영카트 주문의 상태 — 없으면 ''. */
export async function smtOdStatus(j: SmtJourney): Promise<string> {
  const rows = (await getPrisma().$queryRawUnsafe(`SELECT od_status FROM g5_shop_order WHERE od_id = ?`, j.odId)) as { od_status: string }[];
  return rows[0]?.od_status ?? '';
}

// ── 정리 ────────────────────────────────────────────────────────────────────────────────────────────

export interface SmtJourneyResidue {
  smtOrders: number;
  specs: number;
  bomQuotes: number;
  pcbPos: number;
  pcbRfqs: number;
  bomPos: number;
  cartRows: number;
  g5Orders: number;
}
export const smtResidueTotal = (left: SmtJourneyResidue): number => Object.values(left).reduce((sum, count) => sum + count, 0);

/**
 * 이 여정이 만든 것만 지우고 남은 행 수를 센다 — 협력사 조직 · 고객 계정 · 고정 상품은 건드리지 않는다. 다시 불러도 된다.
 * 순서: 발송 원장 → 클레임 · 검사성적서 사진 → PCB 발주(파일 · 선적) → 부품 발송 파일 → 파트의 Case → BOM 견본 → 영카트 → SMT 의뢰.
 */
export async function cleanupSmtJourney(j: SmtJourney): Promise<SmtJourneyResidue> {
  const prisma = getPrisma();
  const deleteStoredFile = async (pathToken: string): Promise<void> => {
    await fetch(`${j.fileServerUrl}/api/delete/${encodeURIComponent(pathToken)}`).catch(() => null);
  };
  const dropFiles = async (refType: string, refIds: bigint[]): Promise<void> => {
    if (refIds.length === 0) return;
    const files = (await prisma.spFile.findMany({ where: { refType, refId: { in: refIds } }, select: { id: true, pathToken: true } })) as { id: bigint; pathToken: string }[];
    for (const file of files) await deleteStoredFile(file.pathToken);
    if (files.length > 0) await prisma.spFile.deleteMany({ where: { id: { in: files.map((file) => file.id) } } });
  };

  const order = (await prisma.spSmtOrder.findUnique({ where: { orderId: j.orderId }, select: { id: true } })) as { id: bigint } | null;
  const orderRowId = order?.id ?? j.orderRowId;
  const refs = await smtPartRefs(j.orderId);
  const specIds = [refs.get('pcb') ?? j.specId, refs.get('stencil') ?? j.maskSpecId].filter((id): id is bigint => id !== null);
  const cloneId = refs.get('parts') ?? j.cloneId;

  const pcbPos = specIds.length === 0 ? [] : ((await prisma.spPcbPo.findMany({ where: { specId: { in: specIds } }, select: { id: true } })) as { id: bigint }[]).map((po) => po.id);
  const pcbShipments = pcbPos.length === 0 ? [] : ((await prisma.spPcbShipmentPo.findMany({ where: { poId: { in: pcbPos } }, select: { shipmentId: true } })) as { shipmentId: bigint }[]).map((row) => row.shipmentId);
  const bomPos = cloneId === null ? [] : ((await prisma.spBomPo.findMany({ where: { quoteId: cloneId }, select: { id: true } })) as { id: bigint }[]).map((po) => po.id);
  const bomShipments = bomPos.length === 0 ? [] : ((await prisma.spBomShipmentPo.findMany({ where: { poId: { in: bomPos } }, select: { shipmentId: true } })) as { shipmentId: bigint }[]).map((row) => row.shipmentId);

  // 발송 원장 — 이 여정의 문서에 묶인 것만.
  const mailRefs: { refType: string; refId: string }[] = [];
  if (orderRowId !== 0n) mailRefs.push({ refType: 'smt_order', refId: String(orderRowId) });
  for (const specId of specIds) mailRefs.push({ refType: 'pcb_spec', refId: String(specId) });
  if (cloneId !== null) mailRefs.push({ refType: 'bom_quote', refId: String(cloneId) });
  for (const poId of pcbPos) mailRefs.push({ refType: 'pcb_po', refId: String(poId) });
  if (j.odId !== '') mailRefs.push({ refType: 'order', refId: j.odId });
  if (mailRefs.length > 0) await prisma.spMailLog.deleteMany({ where: { OR: mailRefs } });

  // 클레임 사진(클레임 행은 의뢰와 함께 사라진다).
  if (orderRowId !== 0n) {
    const claims = (await prisma.spSmtClaim.findMany({ where: { orderRefId: orderRowId }, select: { id: true } })) as { id: bigint }[];
    await dropFiles('sp_smt_claim', claims.map((claim) => claim.id));
    // 검사성적서 사진(성적서 행은 의뢰와 함께 사라진다).
    const sheets = (await prisma.spSmtInspection.findMany({ where: { orderRefId: orderRowId }, select: { id: true } })) as { id: bigint }[];
    await dropFiles('sp_smt_inspection', sheets.map((sheet) => sheet.id));
  }
  // PCB — EQ · Working 파일, 선적 파일, 발주(선적 · 분석 잡 포함).
  await dropFiles('sp_pcb_po_eq', pcbPos);
  await dropFiles('sp_pcb_shipment', pcbShipments);
  if (pcbShipments.length > 0) await prisma.spPcbShipment.deleteMany({ where: { id: { in: pcbShipments } } });
  await cleanupPcbPos(pcbPos);
  // 부품 — 발송 파일 · 발송(발주 · 견적요청은 견적과 함께 사라진다).
  await dropFiles('sp_bom_shipment', bomShipments);
  if (bomShipments.length > 0) await prisma.spBomShipment.deleteMany({ where: { id: { in: bomShipments } } });
  // 파트의 Case — PCB 프로젝트(견적요청 · 제조 파일 사본) · BOM 복제본. 의뢰를 지우기 전에.
  await cleanupSmtPartCases(j.orderId, deleteStoredFile);
  if (j.bomFixtureId !== 0n) await prisma.spBomQuote.deleteMany({ where: { id: j.bomFixtureId, mbId: j.serviceMbId } });

  // 영카트 — 주문(이 여정의 것만) · 카트 줄 · 옵션 행.
  const ioId = `smt-${String(orderRowId)}`;
  if (j.odId !== '') {
    const mine = (await prisma.$queryRawUnsafe(`SELECT od_id FROM g5_shop_order WHERE od_id = ? AND od_name = ?`, j.odId, j.buyer)) as unknown[];
    if (mine.length > 0) await deleteOrderHard(j.odId);
  }
  if (orderRowId !== 0n) {
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, SMT_ANCHOR_ITEM, ioId);
    await prisma.$executeRawUnsafe(`DELETE FROM g5_shop_item_option WHERE it_id = ? AND io_id = ?`, SMT_ANCHOR_ITEM, ioId);
  }

  // SMT 의뢰 — 동봉 파일 · 의뢰(견적 · 확정 · 파트 · 확인 요청 · 사급 · 클레임은 cascade) · 수신 기록.
  const quotes = (await prisma.spSmtQuote.findMany({ where: { orderId: j.orderId }, select: { id: true } })) as { id: bigint }[];
  await dropFiles('sp_smt_quote', quotes.map((quote) => quote.id));
  await prisma.spSmtOrder.deleteMany({ where: { orderId: j.orderId } });
  await prisma.spSmtReceiveLog.deleteMany({ where: { orderId: j.orderId } });

  const count = async (query: Promise<unknown>): Promise<number> => Number(await query);
  const cart = (await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS c FROM g5_shop_cart WHERE it_id = ? AND io_id = ?`, SMT_ANCHOR_ITEM, ioId)) as { c: bigint | number }[];
  const orders = j.odId === '' ? [{ c: 0 }] : ((await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS c FROM g5_shop_order WHERE od_id = ?`, j.odId)) as { c: bigint | number }[]);
  return {
    smtOrders: await count(prisma.spSmtOrder.count({ where: { orderId: j.orderId } })),
    specs: await count(prisma.spOrderSpec.count({ where: { mbId: null, projectName: { in: [`[SMT] ${j.title}`, `[SMT 메탈마스크] ${j.title}`] } } })),
    bomQuotes: await count(prisma.spBomQuote.count({ where: { OR: [{ mbId: SMT_BOM_OWNER, title: `[SMT] ${j.title}` }, ...(j.bomFixtureId === 0n ? [] : [{ id: j.bomFixtureId }])] } })),
    pcbPos: pcbPos.length === 0 ? 0 : await count(prisma.spPcbPo.count({ where: { id: { in: pcbPos } } })),
    pcbRfqs: specIds.length === 0 ? 0 : await count(prisma.spPcbRfq.count({ where: { specId: { in: specIds } } })),
    bomPos: bomPos.length === 0 ? 0 : await count(prisma.spBomPo.count({ where: { id: { in: bomPos } } })),
    cartRows: Number(cart[0]?.c ?? 0),
    g5Orders: Number(orders[0]?.c ?? 0),
  };
}
