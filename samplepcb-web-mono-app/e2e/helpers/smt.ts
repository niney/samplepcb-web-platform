// SMT 의뢰 e2e 공용 도우미 (docs/SMARTSMT_INTEGRATION.md §13.8)
//
// 의뢰(견적서)를 받으면 PCB · 메탈마스크 · 부품이 그 트랙의 Case 로 자동으로 이어진다. 그래서
//   · 견적을 보내려면(확정) 먼저 PCB Case 에서 확정가를 넣어야 한다 → priceSmtPcbPart
//   · 시험이 끝나면 그 Case(PCB 프로젝트 · 제조 파일 사본 · BOM 복제본)도 지워야 한다 → cleanupSmtPartCases
//   · 확정한 의뢰에 새 견적을 보내려면 SmartSMT 처럼 보내기 직전에 그 의뢰를 읽어야 한다(§33.1) → askSmtOrder
/* eslint-disable @typescript-eslint/no-explicit-any */
import { expect } from 'vitest';
import { api, type ApiResult } from './api';
import { getPrisma } from './db';
import { API_URL } from './env';
import { cleanupPcbPos } from './seed';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';

/** 견본 견적서의 PCB 금액(공급가 87,000원)과 같은 확정가 — 부가세 포함 95,700원. 합계가 견본과 같게 나온다. */
export const SMT_E2E_PCB_FINAL_PRICE = 95_700;

/**
 * SmartSMT 처럼 의뢰 한 건을 읽는다(GET /api/smartsmt/orders/:id) — SmartSMT 는 견적을 보내기 직전에 언제나 이것을 하고, 우리는 그때 알려 준 확정을
 * 알고 보낸 견적만 확정한 의뢰에 받는다(§33.1). 처음 보내는 의뢰면 404 다.
 */
export async function askSmtOrder(secret: string, orderId: string, owner: string, headers: Record<string, string> = {}): Promise<ApiResult> {
  const res = await fetch(`${API_URL}/api/smartsmt/orders/${encodeURIComponent(orderId)}?owner=${encodeURIComponent(owner)}`, {
    headers: { authorization: `Bearer ${signSmartsmtToken(secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF })}`, ...headers },
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** 그 의뢰(주문 번호)의 파트 — kind → 그 트랙의 Case 번호. 의뢰가 없으면 빈 맵. */
export async function smtPartRefs(orderId: string): Promise<Map<string, bigint>> {
  const prisma = getPrisma();
  const order: any = await prisma.spSmtOrder.findUnique({
    where: { orderId },
    select: { parts: { select: { kind: true, refId: true } } },
  });
  return new Map<string, bigint>((order?.parts ?? []).map((part: any) => [String(part.kind), part.refId as bigint]));
}

/**
 * PCB 파트의 확정가를 PCB 프로세스로 넣는다(PATCH /api/admin/pcb-projects/:id/price) — SMT 견적의 PCB 금액이 된다.
 * 파트가 없으면(제조 파일 없이 받은 견적) null.
 */
export async function priceSmtPcbPart(
  adminToken: string,
  orderId: string,
  finalPrice: number = SMT_E2E_PCB_FINAL_PRICE,
): Promise<bigint | null> {
  const specId = (await smtPartRefs(orderId)).get('pcb');
  if (specId === undefined) return null;
  // 이미 그 값으로 확정돼 있으면 다시 넣지 않는다 — 고객이 담은 뒤에는 PCB 확정가를 고칠 수 없다(IN_CART).
  const spec: any = await getPrisma().spOrderSpec.findUnique({ where: { id: specId }, select: { quoteStatus: true, finalPrice: true } });
  if (spec?.quoteStatus === 'quoted' && spec.finalPrice === finalPrice) return specId;
  const res = await api(adminToken, 'PATCH', `/api/admin/pcb-projects/${String(specId)}/price`, { finalPrice });
  expect(res.status, `PCB 확정가 등록: ${JSON.stringify(res.json)}`).toBe(200);
  return specId;
}

/**
 * 부품 파트(BOM 복제본)를 BOM 프로세스로 확정한다 — [검토 시작] → 고객 회신 확정(확정 합계).
 * 확정 합계(부가세 별도)가 SMT 견적의 부품 금액이 된다. 파트가 없으면 null.
 */
export async function confirmSmtBomPart(adminToken: string, orderId: string, confirmedTotal: number): Promise<bigint | null> {
  const quoteId = (await smtPartRefs(orderId)).get('parts');
  if (quoteId === undefined) return null;
  const started = await api(adminToken, 'PATCH', `/api/admin/bom-quotes/${String(quoteId)}`, { status: 'reviewing' });
  expect(started.status, `BOM 검토 시작: ${JSON.stringify(started.json)}`).toBe(200);
  const done = await api(adminToken, 'POST', `/api/admin/bom-quotes/${String(quoteId)}/complete`, { confirmedTotal, sendEmail: false });
  expect(done.status, `BOM 회신 확정: ${JSON.stringify(done.json)}`).toBe(200);
  return quoteId;
}

/**
 * 그 접두로 시작하는 주문 번호의 의뢰들에 이어진 파트의 Case 를 지운다 — PCB 프로젝트(발주 · 스펙 · 견적 · 제조 파일 사본)와
 * BOM 복제본. 의뢰를 지우기 **전에** 부른다(의뢰를 지우면 파트 줄이 사라져 Case 를 찾을 수 없다). 다시 불러도 된다.
 */
export async function cleanupSmtPartCases(prefix: string, deleteStoredFile: (pathToken: string) => Promise<void>): Promise<void> {
  const prisma = getPrisma();
  const parts: any[] = await prisma.spSmtPart.findMany({
    where: { order: { orderId: { startsWith: prefix } } },
    select: { kind: true, refId: true },
  });
  for (const part of parts) {
    const refId = part.refId as bigint;
    if (part.kind === 'parts') {
      await prisma.spBomQuote.deleteMany({ where: { id: refId, mbId: 'smt-order' } });
      continue;
    }
    const pos: any[] = await prisma.spPcbPo.findMany({ where: { specId: refId }, select: { id: true } });
    await cleanupPcbPos(pos.map((po) => po.id as bigint));
    const spec: any = await prisma.spOrderSpec.findUnique({ where: { id: refId }, select: { quoteId: true } });
    const files: any[] = await prisma.spFile.findMany({ where: { refType: 'sp_order_spec', refId }, select: { pathToken: true } });
    for (const file of files) await deleteStoredFile(String(file.pathToken));
    await prisma.spFile.deleteMany({ where: { refType: 'sp_order_spec', refId } });
    // 고객 없는 스펙만 지운다 — 파트의 스펙은 mbId 가 없다(다른 건을 건드리지 않게).
    await prisma.spOrderSpec.deleteMany({ where: { id: refId, mbId: null } });
    if (spec !== null) await prisma.spQuote.deleteMany({ where: { id: String(spec.quoteId) } });
  }
  await prisma.spSmtPart.deleteMany({ where: { order: { orderId: { startsWith: prefix } } } });
}
