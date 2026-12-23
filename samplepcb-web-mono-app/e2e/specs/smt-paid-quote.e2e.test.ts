// SMT — 결제한 견적서는 그대로 · 한 자리만 미실장으로 바꾼 부품 (docs/SMARTSMT_INTEGRATION.md §28 · §23.6)
//
//   ① 확정할 때 고친 PCB 사양이 실린 확정 견적서가 저장본으로 남고, 읽기 주소가 그것을 준다 — 협력사 실명은 가린다
//   ② 결제한 뒤 PCB 사양 · 부품을 바꿔도 고객이 결제한 견적서(읽기 주소 · 관리자 「견적」 탭)는 그대로다 — 제작 사양은 진행 건에서 바뀐다
//   ③ 고객이 한 자리(R9)만 미실장으로 바꾼 줄 — 작업지시서 · 검사성적서가 그 자리를 빼고 세고, 뺀 자리는 미실장 줄로 적는다
// 끝나면 만든 것을 지우고 잔재 0 을 확인한다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-paid-quote
// 사전: smt-production 과 같다(웹 5173 · 파일서버)
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken } from '../../apps/api/src/lib/smartsmt-token';
import {
  API_URL,
  RUN,
  api,
  cleanupSmtJourney,
  closeBrowser,
  confirmSmtReview,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  newSession,
  openSmtJourney,
  orderSmtByFixture,
  quoteBomPartByPartner,
  quoteMaskByPartner,
  quotePcbPartByPartner,
  receiveSmtQuote,
  smtInspections,
  smtResidueTotal,
  smtWorkOrder,
  snap,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

type Json = Record<string, unknown>;
interface Confirmed {
  header: { user_edits: { pcb_spec_inputs: Json } };
  staff_edits: { path: string }[];
}

const RUN_TAG = Date.now().toString(36).toUpperCase();
const TITLE = `E2E-결제견적-${RUN_TAG}`;
const BUYER = `E2E SMT PAID ${RUN_TAG}`;
const SPEC_PATH = 'header.user_edits.pcb_spec_inputs';

describe.skipIf(!RUN)('SMT — 결제한 견적서 고정 · 한 자리 미실장', () => {
  let j: SmtJourney;
  let admin: E2eSession;
  let paid: Confirmed;

  const readPeer = async (): Promise<{ confirmed_at: string | null; confirmed_envelope: Confirmed | null }> => {
    const token = signSmartsmtToken(j.secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF });
    const res = await fetch(`${API_URL}/api/smartsmt/orders/${encodeURIComponent(j.orderId)}?owner=${encodeURIComponent(j.owner)}`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: { confirmed_at: string | null; confirmed_envelope: Confirmed | null } }).data;
  };
  const reviseSpec = async (patch: Record<string, string>): Promise<Json> => {
    const row = (await getPrisma().spOrderSpec.findUnique({ where: { id: j.specId ?? 0n }, select: { specJson: true } })) as { specJson: Record<string, string> };
    const res = await api(j.A(), 'PATCH', `/api/admin/pcb-projects/${String(j.specId)}/spec`, { spec: { ...row.specJson, ...patch }, reason: TITLE });
    expect(res.status, JSON.stringify(res.json).slice(0, 300)).toBe(200);
    return (res.json as { data: Json }).data;
  };
  const adminEdits = async (): Promise<{ key: string; value: unknown }[]> => {
    const res = await api(j.A(), 'GET', `/api/admin/smt/quotes/${String(j.quoteRowId)}`);
    return (res.json as { data: { pcbSpecEdits: { key: string; value: unknown }[] } }).data.pcbSpecEdits;
  };

  beforeAll(async () => {
    j = await openSmtJourney({ tag: RUN_TAG, key: 'PAID', title: TITLE });
    admin = await newSession({ mbId: 'e2e-admin', isAdmin: true }, { localStorage: { 'sp-theme': 'light' } });
    await receiveSmtQuote(j, (envelope) => {
      const parts = envelope.quote.integrated.blocks.find((block: { block: string }) => block.block === 'PARTS');
      // BOM 의 자리는 R1 · R9 둘인데 고객이 Pick Place 에서 R9 를 미실장으로 바꿨다 — 줄의 refs 는 그대로고 qty 만 줄어 온다.
      parts.detail.lines = parts.detail.lines.slice(0, 2).map((line: Json, index: number) => ({
        ...line, row_idx: index, mount: 'SMT', match: 'MATCHED', supply: 'TURNKEY', refs: index === 0 ? ['R0'] : ['R1', 'R9'], name: index === 0 ? '10K' : 'LDO',
      }));
      envelope.header.user_edits = { ...envelope.header.user_edits, nc_overrides: { R9: true, R0: false } };
    });
    // 부품 Case 의 행에는 BOM 의 자리가 모두 있다.
    const item = (await getPrisma().spBomQuoteItem.findFirst({ where: { quoteId: j.cloneId ?? 0n, rowIdx: 1 }, select: { id: true, sourceRow: true } })) as { id: bigint; sourceRow: Json };
    await getPrisma().spBomQuoteItem.update({ where: { id: item.id }, data: { sourceRow: { ...item.sourceRow, referenceDesignators: ['R1', 'R9'] } } });
    await reviseSpec({ surfaceFinish: 'enig' });
    await quotePcbPartByPartner(j);
    await quoteMaskByPartner(j);
    await quoteBomPartByPartner(j);
  }, 180_000);

  afterAll(async () => {
    try {
      if (j !== undefined) {
        const left = await cleanupSmtJourney(j);
        await getPrisma().spQuote.deleteMany({ where: { revisedReason: TITLE } });
        expect(smtResidueTotal(left), JSON.stringify(left)).toBe(0);
      }
    } finally {
      await admin?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  }, 120_000);

  test('① 확정하면 그때의 확정 견적서가 저장본으로 남고, 읽기 주소가 그것을 준다', async () => {
    await confirmSmtReview(j);
    const review = (await getPrisma().spSmtReview.findUnique({ where: { quoteRefId: j.quoteRowId }, select: { confirmedEnvelope: true } })) as { confirmedEnvelope: string | null };
    const { confirmed_envelope: confirmed } = await readPeer();
    if (confirmed === null || review.confirmedEnvelope === null) throw new Error('확정 견적서가 없습니다');
    // 저장본 = 읽기 주소가 주는 것. 다른 것은 협력사 실명을 가린 것뿐이다(§28.3).
    expect(review.confirmedEnvelope).toContain(JSON.stringify(j.partner.name));
    expect(JSON.stringify(confirmed)).not.toContain(j.partner.name);
    expect(JSON.parse(review.confirmedEnvelope.replaceAll(JSON.stringify(j.partner.name), JSON.stringify('당사 협력 공급처')))).toEqual(confirmed);
    expect(confirmed.header.user_edits.pcb_spec_inputs).toMatchObject({ surfaceFinish: 'ENIG' });
    expect(confirmed.staff_edits.map((edit) => edit.path)).toContain(`${SPEC_PATH}.surfaceFinish`);
    paid = confirmed;
  });

  test('② 결제한 뒤 사양 · 부품을 바꿔도 결제한 견적서는 그대로다', async () => {
    const confirmedAt = (await readPeer()).confirmed_at;
    await orderSmtByFixture(j, BUYER);
    // EQ 로 합의한 변경을 반영하는 자리 — 주문된 건도 사양은 고칠 수 있다. 보낸 견적은 풀리지 않는다.
    expect(await reviseSpec({ surfaceFinish: 'osp', silkscreen: 'black' })).toMatchObject({ smtQuoteReopened: false });
    await getPrisma().spBomQuoteItem.updateMany({ where: { quoteId: j.cloneId ?? 0n, rowIdx: 0 }, data: { mpn: `AFTER-${RUN_TAG}` } });

    const after = await readPeer();
    expect(after.confirmed_envelope).toEqual(paid);
    expect(after.confirmed_at).toBe(confirmedAt);
    // 관리자의 「견적」 탭도 결제한 내용이다 — 바뀐 제작 사양은 PCB 진행 건에 있다.
    expect(await adminEdits()).toEqual([expect.objectContaining({ key: 'surfaceFinish', value: 'ENIG' })]);
    const spec = (await getPrisma().spOrderSpec.findUnique({ where: { id: j.specId ?? 0n }, select: { specJson: true } })) as { specJson: Json };
    expect(spec.specJson).toMatchObject({ surfaceFinish: 'osp', silkscreen: 'black' });
  });

  test('③ 한 자리만 미실장 — 작업지시서와 검사성적서가 그 자리를 빼고 센다', async () => {
    const work = (await smtWorkOrder(j.A(), j.orderRowId)) as unknown as {
      lines: { key: string; refs: string[]; setQty: number; needQty: number }[];
      ncLines: { key: string; refs: string[]; partNo: string }[];
    };
    const [first, second] = work.lines.filter((line) => line.key.startsWith('l'));
    if (first === undefined || second === undefined) throw new Error('부품 줄이 둘이어야 합니다');
    expect(second).toMatchObject({ key: 'l1', refs: ['R1'], setQty: 1 });
    expect(second.needQty, '자리가 하나인 줄과 같은 소요').toBe(first.needQty);
    expect(work.ncLines).toEqual([expect.objectContaining({ key: 'l1-nc', refs: ['R9'], partNo: 'LDO' })]);
    const { bom } = await smtInspections(j.A(), j.orderRowId);
    expect((bom.sheet.rows as unknown as { key: string; refs: string[] }[]).find((row) => row.key === 'l1')?.refs).toEqual(['R1']);

    const { page } = admin;
    await gotoApp(page, `/admin/smt/quotes/${String(j.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/assembly?tab=inspecting')}&_t=${String(Date.now())}`);
    const card = page.getByTestId('smt-work-order');
    await card.waitFor();
    await card.locator('[role="tab"][data-tab="nc"]').click();
    const nc = card.locator('tbody tr', { hasText: 'R9' });
    await nc.waitFor();
    expect(await card.locator('tbody tr').count(), '미실장 줄 하나').toBe(1);
    await snap(page, 'smt-paid-quote-nc');
    expect(admin.pageErrors).toEqual([]);
  });
});
