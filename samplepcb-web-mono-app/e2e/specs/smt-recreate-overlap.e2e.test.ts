// 진행 건을 다시 만드는 사이 다른 담당자가 옛 진행 건에 손대면 (docs/SMARTSMT_INTEGRATION.md §31.4)
//
// 다시 만들기는 새 진행 건을 먼저 만들고(제조 파일 사본 · BOM 복제 — 서버에서 1.6 ~ 2.7초) 파트를 옮긴 뒤 옛것을 지운다. 그 몇 초 사이에
// 다른 담당자가 옛것을 확정하거나 협력사에 견적요청을 보내면, 고치기 전에는 성공했다고 답한 뒤 지워졌다(12-25 리뷰, 이 DB 에서 재현).
// 진짜 DB 의 잠금으로 그 순간에 세워 둔 채 겹쳐 본다. 무엇을 지키는가:
//   ① 만드는 사이 옛것에 견적요청을 보냈으면 — 옮기지 않고 409 CHANGED. 견적요청은 남고, 새로 만든 것은 지워진다
//   ② 만드는 사이 옛것을 확정했으면 — 같다. 확정가가 남는다
//   ③ 옛것을 닫은 뒤에 온 확정 · 견적요청 · 협력사 회신은 거절된다 — 성공했다고 답한 뒤 사라지지 않는다. 협력사에 메일이 가지 않는다
//   ④ PCB 도 같다 — 만드는 사이 넣은 확정가 · 견적요청은 남고, 닫은 뒤에 온 것은 거절된다
//   ⑤ 오래 열어 둔 화면 — 화면을 연 뒤에 보낸 견적요청을 모르고 누르면 멈춘다. 새로 읽고 누르면 된다
//
// ⚠ 다른 스펙과 나란히 돌리지 말 것 — 잠금을 기다리는 연결을 문장으로 찾는다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-recreate-overlap
// 사전: API(3333) · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 협력1 조직 · e2e 고객 계정(화면은 쓰지 않는다)
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  api,
  cleanupSmtJourney,
  disconnectPrisma,
  getPrisma,
  num,
  openSmtJourney,
  priceSmtPcbPart,
  receiveSmtQuote,
  saveSmtReview,
  smtFutureDate,
  smtPartRefs,
  smtResidueTotal,
  type ApiResult,
  type SmtJourney,
} from '../helpers';

const TAG = `${Date.now().toString(36).toUpperCase()}M`;
const SETS = 100;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const refusal = (res: ApiResult): [number, unknown] => [res.status, (res.json as { error?: string } | null)?.error];

interface Block {
  block: string;
  [key: string]: unknown;
}
interface Envelope {
  envelope_version: string;
  header: { quantities: Record<string, unknown>; user_edits: { pcb_spec_inputs: Record<string, unknown> } };
  quote: { quantity: number; integrated: { blocks: Block[] } };
}

describe.skipIf(!RUN)('진행 건을 다시 만드는 사이', () => {
  let j: SmtJourney;
  const mpns = (): [string, string] => [`E2E-R-${TAG}-REMAKE`, `E2E-C-${TAG}-REMAKE`];

  /** 100세트를 조립하는데 부품은 5세트로 계산해 온 견적 — 부품 줄에는 5세트 때 고른 부품이 적혀 있다. */
  const quoted = (layers: string) => (envelope: Envelope): void => {
    envelope.envelope_version = '20';
    envelope.header.quantities = { ...envelope.header.quantities, make_set_qty: SETS, total_set_qty: SETS };
    envelope.header.user_edits.pcb_spec_inputs.layers = layers;
    envelope.quote.quantity = SETS;
    const lines = mpns().map((mpn, index) => ({
      row_idx: index, refs: [`R${String(index)}`], nc_refs: [], name: mpn, mpn, spec: '', mount: 'SMT', match: 'MATCHED', supply: 'TURNKEY',
      supplier: 'digikey', supplier_sku: `${mpn}-ND`, qty: 5, unit_price: 12, amount: 60,
    }));
    const parts = envelope.quote.integrated.blocks.find((block) => block.block === 'PARTS');
    if (parts === undefined) throw new Error('견본 견적서에 부품 블록이 없습니다');
    Object.assign(parts, { source_qty: 5, amount: 120, reason: 'QTY_MISMATCH', detail: { items_total_krw: 120, lines, qty_mismatch: { assembled_qty: SETS, source_qty: 5 } } });
  };
  /** SmartSMT 가 원본 BOM 을 100세트로 다시 골랐다 — 둘째 줄이 다른 부품이 된다. 그래야 [다시 만들기]가 열린다(§31.3). */
  const repick = async (mark: string): Promise<void> => {
    const line = (await getPrisma().spBomQuoteItem.findFirst({ where: { quoteId: j.bomFixtureId, rowIdx: 1 }, select: { id: true, selectedOffer: true } })) as { id: bigint; selectedOffer: Record<string, unknown> };
    const mpn = `E2E-${mark}-${TAG}`;
    await getPrisma().spBomQuoteItem.update({ where: { id: line.id }, data: { mpn, selectedOffer: { ...line.selectedOffer, supplierSku: `${mpn}-ND` } } });
    await getPrisma().spBomQuote.update({ where: { id: j.bomFixtureId }, data: { setQty: SETS } });
  };

  // ── 읽기 ──
  const refOf = async (kind: 'pcb' | 'parts'): Promise<bigint> => (await smtPartRefs(j.orderId)).get(kind) ?? 0n;
  const boms = (): Promise<{ id: bigint; status: string; confirmedTotal: number | null; _count: { rfqs: number } }[]> =>
    getPrisma().spBomQuote.findMany({
      where: { mbId: 'smt-order', title: `[SMT] ${j.title}` },
      select: { id: true, status: true, confirmedTotal: true, _count: { select: { rfqs: true } } },
    }) as never;
  const specs = async (): Promise<{ id: bigint; status: string; finalPrice: number | null; rfqs: number }[]> => {
    const rows = (await getPrisma().spOrderSpec.findMany({ where: { mbId: null, projectName: `[SMT] ${j.title}` }, select: { id: true, status: true, finalPrice: true } })) as { id: bigint; status: string; finalPrice: number | null }[];
    return Promise.all(rows.map(async (row) => ({ ...row, rfqs: (await getPrisma().spPcbRfq.count({ where: { specId: row.id } })) as number })));
  };
  /** 그 진행 건의 견적요청 메일 — 발송 원장에 남은 것. */
  /** 그 진행 건으로 나간 견적요청 메일 — PCB 와 BOM 은 번호를 따로 매겨 겹칠 수 있으므로 종류로 가른다. */
  const rfqMails = (kind: 'pcb' | 'bom', refId: bigint): Promise<number> =>
    getPrisma().spMailLog.count({ where: { refId: String(refId), kind: `${kind}_rfq_request` } }) as Promise<number>;

  // ── 하기 ──
  /** 화면이 지금 보는 진행 건 · 견적. */
  const look = async (kind: 'pcb' | 'parts'): Promise<{ refId: number; quoteRowId: number; stamp: string }> => {
    const detail = (await api(j.A(), 'GET', `/api/admin/smt/quotes/${String(j.quoteRowId)}`)).json as { data: { parts: { kind: string; refId: number; quoteRowId: number; stamp: string }[] } };
    const { refId, quoteRowId, stamp } = detail.data.parts.find((part) => part.kind === kind) ?? { refId: 0, quoteRowId: 0, stamp: '' };
    return { refId, quoteRowId, stamp };
  };
  /** 화면에서 본 것을 실어 다시 만든다 — 담당자 A. */
  const recreateSeen = (kind: 'pcb' | 'parts', seen: object): Promise<ApiResult> =>
    api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/parts`, { kind, recreate: true, seen });
  const recreate = async (kind: 'pcb' | 'parts'): Promise<ApiResult> => recreateSeen(kind, await look(kind));
  /** 담당자 B — 옛 부품 진행 건의 확정 · 견적요청, 옛 PCB 진행 건의 확정가. */
  const complete = (quoteId: bigint): Promise<ApiResult> => api(j.A(), 'POST', `/api/admin/bom-quotes/${String(quoteId)}/complete`, { confirmedTotal: 650_000, sendEmail: false });
  const ask = (quoteId: bigint): Promise<ApiResult> => api(j.A(), 'POST', `/api/admin/bom-quotes/${String(quoteId)}/rfqs`, { partnerIds: [num(j.partner.id)] });
  const price = (specId: bigint, finalPrice: number): Promise<ApiResult> => api(j.A(), 'PATCH', `/api/admin/pcb-projects/${String(specId)}/price`, { finalPrice });
  const askPcb = (specId: bigint): Promise<ApiResult> => api(j.A(), 'POST', `/api/admin/pcb-projects/${String(specId)}/rfqs`, { partnerIds: [num(j.partner.id)] });

  /** 그 문장에서 멈춰 있는 연결이 나타날 때까지 기다린다. */
  const waitingAt = async (like: string): Promise<void> => {
    for (let tries = 0; tries < 300; tries += 1) {
      const found = (await getPrisma().$queryRawUnsafe(`SELECT ID AS id FROM information_schema.PROCESSLIST WHERE ID <> CONNECTION_ID() AND INFO LIKE ?`, like)) as unknown[];
      if (found.length > 0) return;
      await sleep(40);
    }
    throw new Error(`「${like}」에서 기다리는 연결이 없습니다`);
  };
  /** 그 행을 잠가 두고 다시 만들기를 시작한다 — 그 행에 닿으면 meanwhile 을 하고 놓는다. */
  const recreateHeldAt = async (lock: string, id: bigint, like: string, kind: 'pcb' | 'parts', meanwhile: () => Promise<void>): Promise<ApiResult> => {
    const box: { working: Promise<ApiResult> | null } = { working: null };
    await getPrisma().$transaction(
      async (tx: ReturnType<typeof getPrisma>) => {
        await tx.$queryRawUnsafe(lock, id);
        box.working = recreate(kind);
        await waitingAt(like);
        await meanwhile();
      },
      { timeout: 30_000 },
    );
    if (box.working === null) throw new Error('시작하지 못했습니다');
    return box.working;
  };
  /** 새것을 다 만들고 옮기기 직전 — 의뢰를 잠그려는 순간. */
  const beforeMove = (kind: 'pcb' | 'parts', meanwhile: () => Promise<void>): Promise<ApiResult> =>
    recreateHeldAt('SELECT id FROM sp_smt_order WHERE id = ? FOR UPDATE', j.orderRowId, '%FROM sp_smt_order WHERE%FOR UPDATE%', kind, meanwhile);
  /** 옛것을 잠그고 옮기는 중 — 보낸 견적을 푸는 순간. */
  const whileMoving = (kind: 'pcb' | 'parts', meanwhile: () => Promise<void>): Promise<ApiResult> =>
    recreateHeldAt('SELECT id FROM sp_smt_review WHERE quoteRefId = ? FOR UPDATE', j.quoteRowId, '%UPDATE%sp_smt_review%', kind, meanwhile);

  beforeAll(async () => {
    j = await openSmtJourney({ tag: TAG, key: 'REMAKE', title: `E2E-다시만들기-${TAG}`, processes: ['pcb', 'parts', 'smt'] });
    await receiveSmtQuote(j, quoted('4'));
    expect((await saveSmtReview(j, false)).status).toBe(200);
    await repick('A');
  });

  afterAll(async () => {
    try {
      const left = await cleanupSmtJourney(j);
      expect(smtResidueTotal(left), JSON.stringify(left)).toBe(0);
    } finally {
      await disconnectPrisma();
    }
  });

  test('① 만드는 사이 옛 부품 진행 건에 견적요청을 보냈으면 — 지우지 않는다', async () => {
    const old = await refOf('parts');
    const sent: ApiResult[] = [];
    const result = await beforeMove('parts', async () => {
      expect(await boms(), '새것은 이미 만들었다').toHaveLength(2);
      sent.push(await ask(old));
    });
    expect(sent.map((res) => res.status)).toEqual([200]);
    expect(refusal(result)).toEqual([409, 'CHANGED']);
    expect(await refOf('parts')).toBe(old);
    expect(await boms()).toEqual([{ id: old, status: 'requested', confirmedTotal: null, _count: { rfqs: 1 } }]);
  });

  test('② 만드는 사이 옛 부품 진행 건을 확정했으면 — 확정가가 남는다', async () => {
    const old = await refOf('parts');
    expect((await api(j.A(), 'PATCH', `/api/admin/bom-quotes/${String(old)}`, { status: 'reviewing' })).status).toBe(200);
    const box: { done: Promise<ApiResult> | null } = { done: null };
    const result = await beforeMove('parts', async () => {
      // 확정은 저장한 뒤 보낸 SMT 견적을 풀려고 의뢰를 기다린다 — 저장된 것만 보고 놓는다.
      box.done = complete(old);
      await expect.poll(async () => (await boms()).find((row) => row.id === old)?.status, { timeout: 10_000 }).toBe('answered');
    });
    expect((await (box.done ?? complete(old))).status).toBe(200);
    expect(refusal(result)).toEqual([409, 'CHANGED']);
    expect(await refOf('parts')).toBe(old);
    expect(await boms()).toEqual([{ id: old, status: 'answered', confirmedTotal: 650_000, _count: { rfqs: 1 } }]);
  });

  test('③ 옛것을 닫은 뒤에 온 확정 · 견적요청은 거절된다', async () => {
    // 새 견적 — 부품은 확정한 채로 두고 세트 수만 어긋난 견적을 다시 받는다. 원본을 5세트로 되돌려 두면 새로 만든 건이 다시 옛 부품을 갖는다.
    await getPrisma().spBomQuote.deleteMany({ where: { id: await refOf('parts'), mbId: 'smt-order' } });
    await getPrisma().spBomQuoteItem.updateMany({ where: { quoteId: j.bomFixtureId, rowIdx: 1 }, data: { mpn: mpns()[1] } });
    const line = (await getPrisma().spBomQuoteItem.findFirst({ where: { quoteId: j.bomFixtureId, rowIdx: 1 }, select: { id: true, selectedOffer: true } })) as { id: bigint; selectedOffer: Record<string, unknown> };
    await getPrisma().spBomQuoteItem.update({ where: { id: line.id }, data: { selectedOffer: { ...line.selectedOffer, supplierSku: `${mpns()[1]}-ND` } } });
    await getPrisma().spBomQuote.update({ where: { id: j.bomFixtureId }, data: { setQty: 5 } });
    await receiveSmtQuote(j, quoted('4'));
    expect((await saveSmtReview(j, false)).status).toBe(200);
    await repick('B');
    const old = await refOf('parts');
    expect((await api(j.A(), 'PATCH', `/api/admin/bom-quotes/${String(old)}`, { status: 'reviewing' })).status).toBe(200);
    // 미리 보내 둔 견적요청 — 담당자가 알고 다시 만드는 것은 막지 않는다. 협력사는 회신을 쓰고 있다.
    expect((await ask(old)).status).toBe(200);
    const rfq = (await getPrisma().spBomRfq.findFirst({ where: { quoteId: old }, select: { id: true } })) as { id: bigint };
    const { items } = ((await api(j.P(), 'GET', `/api/partner/rfqs/${String(rfq.id)}`)).json as { data: { items: { quoteItemId: string; orderQty: number }[] } }).data;
    const answer = {
      items: items.map((item) => ({ quoteItemId: item.quoteItemId, unitPrice: 100, replyQty: item.orderQty, moq: 1, stock: 1_000, dateCode: null, leadTime: null, memo: null })),
      deliveryDate: smtFutureDate(7),
      memo: null,
    };
    const mailed = await rfqMails('bom', old);

    const late: Promise<ApiResult>[] = [];
    const result = await whileMoving('parts', async () => {
      late.push(complete(old));
      await waitingAt('%UPDATE%sp_bom_quote%');
      late.push(ask(old));
      await waitingAt('%SELECT status FROM sp_bom_quote%FOR UPDATE%');
      late.push(api(j.P(), 'PUT', `/api/partner/rfqs/${String(rfq.id)}`, answer));
      await sleep(400);
    });
    expect(result.status, JSON.stringify(result.json)).toBe(200);
    const [completed, asked, replied] = await Promise.all(late);
    expect((replied as ApiResult).status, JSON.stringify((replied as ApiResult).json)).toBeGreaterThanOrEqual(400);
    expect((replied as ApiResult).status).toBeLessThan(500);
    expect(refusal(completed as ApiResult)).toEqual([409, 'STALE_QUOTE']);
    expect(refusal(asked as ApiResult)).toEqual([409, 'INVALID_QUOTE_STATUS']);
    expect((asked as ApiResult).json).toMatchObject({ message: expect.stringContaining('보내는 사이 견적이 닫혔거나 지워졌습니다') as string });
    const fresh = await refOf('parts');
    expect(fresh).not.toBe(old);
    expect(await boms()).toEqual([{ id: fresh, status: 'requested', confirmedTotal: null, _count: { rfqs: 0 } }]);
    expect([await rfqMails('bom', old), await rfqMails('bom', fresh)]).toEqual([mailed, 0]);
  });

  test('④ PCB — 만드는 사이 넣은 확정가 · 견적요청은 남고, 닫은 뒤에 온 것은 거절된다', async () => {
    await priceSmtPcbPart(j.A(), j.orderId);
    await receiveSmtQuote(j, quoted('6')); // 층수가 바뀌었다 — 확정가를 넣은 건이라 그대로 두고 「새 견적과 다름」을 알린다
    expect((await saveSmtReview(j, false)).status).toBe(200);
    const old = await refOf('pcb');
    const box: { done: Promise<ApiResult> | null } = { done: null };
    const stopped = await beforeMove('pcb', async () => {
      box.done = price(old, 123_000);
      await expect.poll(async () => (await specs()).find((row) => row.id === old)?.finalPrice, { timeout: 10_000 }).toBe(123_000);
    });
    expect((await (box.done ?? price(old, 123_000))).status).toBe(200);
    expect(refusal(stopped)).toEqual([409, 'CHANGED']);
    expect(await specs()).toEqual([{ id: old, status: 'active', finalPrice: 123_000, rfqs: 0 }]);
    const sent: ApiResult[] = [];
    const again = await beforeMove('pcb', async () => {
      sent.push(await askPcb(old));
    });
    expect(sent.map((res) => res.status)).toEqual([200]);
    expect(refusal(again)).toEqual([409, 'CHANGED']);
    expect(await specs()).toEqual([{ id: old, status: 'active', finalPrice: 123_000, rfqs: 1 }]);

    // 아직 보내지 않은 것으로 되돌리고, 닫은 뒤에 보낸다. 메일 기록은 응답보다 늦게 남는다 — 남은 것을 보고 지운다.
    await expect.poll(() => rfqMails('pcb', old), { timeout: 10_000 }).toBe(1);
    await getPrisma().spPcbRfq.deleteMany({ where: { specId: old } });
    await getPrisma().spMailLog.deleteMany({ where: { refType: 'pcb_spec', refId: String(old) } });
    const late: Promise<ApiResult>[] = [];
    const moved = await whileMoving('pcb', async () => {
      late.push(price(old, 456_000));
      await waitingAt('%UPDATE%sp_order_spec%');
      late.push(askPcb(old));
      await waitingAt('%SELECT status FROM sp_order_spec%FOR UPDATE%');
    });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    expect((await Promise.all(late)).map(refusal)).toEqual([[409, 'NOT_ACTIVE'], [409, 'NOT_ACTIVE']]);
    const fresh = await refOf('pcb');
    expect(fresh).not.toBe(old);
    expect(await specs()).toEqual([{ id: fresh, status: 'active', finalPrice: null, rfqs: 0 }]);
    expect([await rfqMails('pcb', old), await rfqMails('pcb', fresh)]).toEqual([0, 0]);
  });

  test('⑤ 오래 열어 둔 화면 — 그 뒤에 보낸 견적요청을 모르고 지우지 않는다', async () => {
    await priceSmtPcbPart(j.A(), j.orderId);
    await receiveSmtQuote(j, quoted('8'));
    const old = await refOf('pcb');
    const opened = await look('pcb');
    expect((await askPcb(old)).status).toBe(200);
    expect(refusal(await recreateSeen('pcb', opened))).toEqual([409, 'CHANGED']);
    expect(await specs()).toMatchObject([{ id: old, status: 'active', rfqs: 1 }]);
    // 배포 전에 연 화면은 모습을 보내지 않는다 — 진행 건과 견적이 같으면 전처럼 된다. 새로 읽은 화면도 된다.
    expect((await recreateSeen('pcb', await look('pcb'))).status).toBe(200);
    const fresh = await refOf('pcb');
    expect(await specs()).toEqual([{ id: fresh, status: 'active', finalPrice: null, rfqs: 0 }]);
  });
});
