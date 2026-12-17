// SMT 의뢰 — 공정 조합마다 처음부터 끝까지 (docs/SMARTSMT_INTEGRATION.md §13.19)
//
// 고객이 무엇을 시켰는가(공정 목록)에 따라 자재가 오는 길이 갈린다:
//   · 시킨 PCB · 메탈마스크 · 부품 → 그 트랙의 Case 가 생기고, 트랙의 입고 확인이 조립을 연다
//   · 시킨 메탈마스크(§19)     → 발주 전이면 「주요 내용」에서 받지 않음(보유한 것 재사용)으로 적을 수도 있다
//   · 시키지 않은 것(조립은 시킴) → 고객이 보낸다(사급, not_ordered) — 입고 또는 받지 않음(사유)을 적는다
//   · 시킨 부품인데 사급 줄이 있음 → 트랙의 입고 **와** 고객이 보낸 줄의 입고 둘 다(customer_lines)
// 구간별 스펙은 조합 둘(견본 그대로 · PCB+SMT)만 보고, 자재 입고는 DB 에 직접 넣는다. 여기서는 조합 다섯을
// **트랙의 실제 API**(협력사 견적요청 → 회신 → 선정 → 발주 → 생산 → 선적 → 입고 확인)로 끝까지 흘린다.
//
// 조합마다 지키는 것:
//   ① 수신 — 시킨 공정대로 파트가 서고, 트랙에 맡긴 파트만 Case 를 가진다
//   ② 견적 → 확정 → 주문 — 트랙의 확정가만 SMT 합계에 들고(사지 않는 블록은 들지 않는다), 결제된 주문이 된다
//   ③ 자재 게이트 — 기다리는 자재가 조합대로다. 조립은 막혀 있고 큐의 「자재 대기」 칸에 선다
//   ④ 이행 — 자재를 하나씩 들인다. 마지막 하나가 들어오기 전에는 조립이 열리지 않는다
//   ⑤ 생산 → 배송 → 완료 — 목록의 칸이 단계를 따라 옮겨 가고, 배송 뒤에는 단계를 바꿀 수 없다.
//      조립을 시키지 않은 의뢰에는 생산 단계가 없다 — 시킨 것이 다 들어오면 바로 배송 준비다(§23)
// 끝나면 이 실행이 만든 것(발주 · 선적 · 파일 · 주문 포함)을 지우고 잔재 0 을 확인한다.
//
// 주문 · 결제는 지름길(시험용 주문 헤더)로 건넌다 — 실제 주문서 · 입금확인은 smt-lifecycle-turnkey 가 화면으로 탄다.
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-lifecycle-combos
// 사전: API(3333) · 파일서버 · apps/api/.env 의 SMARTSMT_SHARED_SECRET · 결제용 고정 상품(smartsmt:seed-anchor) · 협력1 조직 · e2e 고객 계정
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  BASE_URL,
  RUN,
  cleanupSmtJourney,
  closeBrowser,
  completeSmtOrder,
  confirmSmtReview,
  disconnectPrisma,
  fulfillBomPart,
  fulfillMaskPart,
  fulfillPcbPart,
  confirmSmtWorkOrder,
  moveSmtAssembly,
  newPhpSession,
  openSmtJourney,
  orderSmtByFixture,
  quoteBomPartByPartner,
  quoteMaskByPartner,
  quotePcbPartByPartner,
  receiveSmtQuote,
  recordSmtSupplied,
  requireCustomerCreds,
  saveSmtReview,
  shipSmtOrder,
  smtAssembly,
  smtCustomerProgress,
  smtDetail,
  smtOdStatus,
  smtQueueBucket,
  smtResidueTotal,
  tryIssueBomPo,
  tryIssuePcbPo,
  type PhpLoginResult,
  type SmtJourney,
  type SmtProcess,
} from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const BUYER = `E2E SMT COMBO ${RUN_TAG}`;
const PCB_FINAL = 95_700; // 부가세 포함 — 공급가 87,000
const PCB_SUPPLY = 87_000;
const BOM_CONFIRMED = 20_000; // 부가세 별도
const SMT_SUPPLY = 178_200; // 견본의 SMT 조립 공급가(피더 작업비 30,000 을 넣은 값 — 메탈마스크는 SmartSMT 금액 120,000)
const MASK_SUPPLY = 100_000; // 메탈마스크 Case 에서 등록하는 공급가
// 메탈마스크 줄이 120,000 → 100,000 이면 직접공정비 150,000 → 130,000 → 간접비 8% 10,400 → 이윤 10% 14,040.
const SMT_SUPPLY_WITH_MASK = 154_440;
const SHIPPING = 5_000;

interface Combo {
  key: string;
  name: string;
  /** 없으면 견본 그대로(턴키). */
  processes?: SmtProcess[];
  customerPartLines?: number;
  /** [종류, 시켰는가, Case 가 있는가] — PCB · 메탈마스크 · 부품 순. */
  parts: [string, boolean, boolean][];
  /** 시킨 메탈마스크를 어떻게 들이는가 — track 협력사 견적 · 발주 · 입고, waive 보유한 것을 쓴다(받지 않음). */
  mask?: 'track' | 'waive';
  /** 주문 직후 기다리는 자재(트랙의 파트). */
  waiting: string[];
  /** 「주요 내용」에서 직접 적는 자재 — [종류, 이유]. */
  supplied: [string, string][];
  /** 그 가운데 고객이 보내는 것. */
  waitingSupplied: string[];
  /** 고객 주문내역의 긴 문구에 들어 있어야 하는 말. */
  says: string[];
}

const COMBOS: Combo[] = [
  {
    key: 'KITL',
    name: '턴키 + 사급 부품 줄 — 부품은 트랙의 입고와 고객이 보낸 줄의 입고 둘 다',
    customerPartLines: 3,
    mask: 'track',
    parts: [['pcb', true, true], ['stencil', true, true], ['parts', true, true]],
    waiting: ['pcb', 'stencil', 'parts'],
    supplied: [['stencil', 'in_house'], ['parts', 'customer_lines']],
    waitingSupplied: ['parts'],
    says: ['PCB 발주 준비', '메탈마스크 발주 준비', '부품 조달 준비', '보내 주실 자재(부품)'],
  },
  {
    key: 'PCBA',
    name: 'PCB + 조립 — 메탈마스크 · 부품은 고객이 보낸다',
    processes: ['pcb', 'smt'],
    parts: [['pcb', true, true], ['stencil', false, false], ['parts', false, false]],
    waiting: ['pcb'],
    supplied: [['stencil', 'not_ordered'], ['parts', 'not_ordered']],
    waitingSupplied: ['stencil', 'parts'],
    says: ['PCB 발주 준비', '보내 주실 자재(메탈마스크 · 부품)'],
  },
  {
    key: 'NOST',
    name: 'PCB + 부품 + 조립 — 메탈마스크만 고객이 보낸다',
    processes: ['pcb', 'parts', 'smt'],
    parts: [['pcb', true, true], ['stencil', false, false], ['parts', true, true]],
    waiting: ['pcb', 'parts'],
    supplied: [['stencil', 'not_ordered']],
    waitingSupplied: ['stencil'],
    says: ['PCB 발주 준비', '부품 조달 준비', '보내 주실 자재(메탈마스크)'],
  },
  {
    key: 'ASSY',
    name: '조립만 — 자재를 전부 고객이 보낸다(트랙의 Case 가 없다)',
    processes: ['smt'],
    parts: [['pcb', false, false], ['stencil', false, false], ['parts', false, false]],
    waiting: [],
    supplied: [['pcb', 'not_ordered'], ['stencil', 'not_ordered'], ['parts', 'not_ordered']],
    waitingSupplied: ['pcb', 'stencil', 'parts'],
    says: ['보내 주실 자재(PCB · 메탈마스크 · 부품)'],
  },
  {
    key: 'NOAS',
    name: '조립을 시키지 않음 — 사급이 없다. 시킨 메탈마스크는 그래도 들여야 한다',
    processes: ['pcb', 'parts', 'stencil'],
    mask: 'waive',
    parts: [['pcb', true, true], ['stencil', true, true], ['parts', true, true]],
    waiting: ['pcb', 'stencil', 'parts'],
    supplied: [['stencil', 'in_house']],
    waitingSupplied: [],
    says: ['PCB 발주 준비', '메탈마스크 발주 준비', '부품 조달 준비'],
  },
];

describe.skipIf(!RUN)('SMT 의뢰 — 공정 조합마다 처음부터 끝까지', () => {
  /** 고객 주문내역(PHP)을 볼 때만 연다. */
  let customer: PhpLoginResult | undefined;
  afterAll(async () => {
    await customer?.close();
    await closeBrowser();
    await disconnectPrisma();
  });
  /** 고객 주문내역 상세의 스텝퍼 — 칸 세트(data-steps) · 칸 이름 · 지금 칸. */
  const customerSteps = async (odId: string): Promise<{ steps: string | null; dots: string[]; current: string }> => {
    customer ??= await newPhpSession(requireCustomerCreds());
    await customer.page.goto(`${BASE_URL}/shop/orderinquiryview.php?od_id=${odId}&_t=${String(Date.now())}`, { waitUntil: 'domcontentloaded' });
    return customer.page.evaluate(() => {
      const text = (el: Element | null): string => (el?.textContent ?? '').trim().replace(/\s+/g, ' ');
      return {
        steps: document.querySelector('.sp-steps-wrap')?.getAttribute('data-steps') ?? null,
        dots: [...document.querySelectorAll('.sp-steps__item .sp-steps__dot')].map((el) => text(el)),
        current: text(document.querySelector('.sp-steps__item.is-current .sp-steps__dot')),
      };
    });
  };

  describe.each(COMBOS)('$key · $name', (combo) => {
    let j: SmtJourney;
    /** 앞 단계가 깨지면 뒤 단계는 건너뛴다 — 같은 원인의 실패가 줄줄이 서지 않게. */
    let broken = false;
    const step = (name: string, run: () => Promise<void>, timeout = 120_000): void => {
      test(name, async (ctx) => {
        if (broken) return ctx.skip();
        try {
          await run();
        } catch (error) {
          broken = true;
          throw error;
        }
      }, timeout);
    };
    const hasPcb = combo.parts[0]?.[2] === true;
    const hasMask = combo.parts[1]?.[2] === true;
    const hasBom = combo.parts[2]?.[2] === true;
    const assembled = combo.processes?.includes('smt') !== false;
    /** 자재가 덜 왔을 때 시작하려 하면 — 조립을 시키지 않았으면 시작할 단계 자체가 없다. */
    const closedError = assembled ? 'MATERIALS_NOT_READY' : 'NOT_ASSEMBLED';

    beforeAll(async () => {
      j = await openSmtJourney({
        tag: RUN_TAG,
        key: combo.key,
        title: `E2E-조합-${combo.key}-${RUN_TAG}`,
        ...(combo.processes === undefined ? {} : { processes: combo.processes }),
        ...(combo.customerPartLines === undefined ? {} : { customerPartLines: combo.customerPartLines }),
      });
    });

    afterAll(async () => {
      if (j === undefined) return;
      const left = await cleanupSmtJourney(j);
      expect(left, `정리 뒤 잔재(${j.orderId})`).toMatchObject({ smtOrders: 0, specs: 0, bomQuotes: 0, pcbPos: 0, pcbRfqs: 0, bomPos: 0, cartRows: 0, g5Orders: 0 });
      expect(smtResidueTotal(left)).toBe(0);
    });

    step('① 수신 — 시킨 공정대로 파트가 서고, 트랙에 맡긴 파트만 Case 를 가진다', async () => {
      await receiveSmtQuote(j);
      const { parts, trackPrices, assembly } = await smtDetail(j);
      expect(parts.map((part) => [part.kind, part.requested, part.refId !== null])).toEqual(combo.parts);
      // 만들 수 있는 것은 받을 때 다 만들었다.
      expect(parts.every((part) => !part.creatable)).toBe(true);
      expect(j.specId !== null).toBe(hasPcb);
      expect(j.maskSpecId !== null).toBe(hasMask);
      expect(j.cloneId !== null).toBe(hasBom);
      // 트랙의 금액 — Case 가 있는 파트만, 아직 확정 전.
      expect(trackPrices.map((track) => [track.kind, track.state, track.amount])).toEqual([
        ...(hasPcb ? [['pcb', 'pending', null]] : []),
        ...(hasMask ? [['stencil', 'pending', null]] : []),
        ...(hasBom ? [['parts', 'pending', null]] : []),
      ]);
      // 주문 전에는 조립이 없다.
      expect(assembly).toBeNull();
    });

    step('② 견적 → 확정 → 주문 — 트랙의 확정가만 SMT 합계에 든다', async () => {
      // 트랙의 금액이 정해지기 전에는 SMT 견적을 보낼 수 없다.
      if (hasPcb || hasBom) {
        const early = await saveSmtReview(j, true);
        expect(early.status).toBe(409);
        expect(early.json).toMatchObject({ error: 'TRACK_PRICE_PENDING' });
      }
      if (hasPcb) await quotePcbPartByPartner(j, { finalPrice: PCB_FINAL });
      if (hasBom) {
        // 하나만 정해진 상태로도 보낼 수 없다.
        if (hasPcb) expect((await saveSmtReview(j, true)).json).toMatchObject({ error: 'TRACK_PRICE_PENDING' });
        const quoted = await quoteBomPartByPartner(j, { confirmedTotal: BOM_CONFIRMED });
        expect(quoted.lines).toBe(2);
      }
      // 메탈마스크는 등록한 공급가가 견적 줄(STN-01)에 들어간다 — 등록하지 않아도(NOAS) SmartSMT 금액으로 보낸다.
      if (combo.mask === 'track') await quoteMaskByPartner(j, { supply: MASK_SUPPLY });
      const total = await confirmSmtReview(j);
      const supply = (combo.mask === 'track' ? SMT_SUPPLY_WITH_MASK : SMT_SUPPLY) + SHIPPING + (hasPcb ? PCB_SUPPLY : 0) + (hasBom ? BOM_CONFIRMED : 0);
      expect(total).toBe(supply + Math.round(supply * 0.1));
      const { trackPrices } = await smtDetail(j);
      expect(trackPrices.map((track) => [track.kind, track.state, track.amount, track.trackPrice])).toEqual([
        ...(hasPcb ? [['pcb', 'confirmed', PCB_SUPPLY, PCB_FINAL]] : []),
        ...(hasMask ? [combo.mask === 'track' ? ['stencil', 'confirmed', MASK_SUPPLY, 110_000] : ['stencil', 'pending', null, null]] : []),
        ...(hasBom ? [['parts', 'confirmed', BOM_CONFIRMED, BOM_CONFIRMED]] : []),
      ]);

      // 담기만 한 의뢰의 파트는 발주할 수 없다 — 결제가 먼저다.
      if (hasPcb) expect((await tryIssuePcbPo(j)).status).toBe(409);
      if (hasBom) expect((await tryIssueBomPo(j)).json).toMatchObject({ error: 'NOT_PAID' });

      await orderSmtByFixture(j, BUYER);
      expect(await smtOdStatus(j)).toBe('입금');
    });

    step('③ 자재 게이트 — 기다리는 자재가 조합대로다', async () => {
      const assembly = await smtAssembly(j);
      expect(assembly).toMatchObject({ stage: 'none', materialsReady: false, waiting: combo.waiting, waitingSupplied: combo.waitingSupplied, openEqs: 0, assembled, arrived: 0, materialTotal: combo.waiting.length + combo.waitingSupplied.length, next: assembled ? 'kitting' : null, blockReason: null, canShip: false });
      expect(assembly.supplied.map((item) => [item.kind, item.reason, item.status])).toEqual(combo.supplied.map(([kind, reason]) => [kind, reason, 'waiting']));
      if (combo.customerPartLines !== undefined) {
        expect(assembly.supplied.find((item) => item.reason === 'customer_lines')?.lines).toBe(combo.customerPartLines);
      }
      // 생산을 시작할 수 없다 — 사유를 적어야만 먼저 올릴 수 있다.
      expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: closedError });
      expect((await moveSmtAssembly(j, 'kitting', { force: true })).json).toMatchObject({ error: assembled ? 'NOTE_REQUIRED' : 'NOT_ASSEMBLED' });
      expect(await smtQueueBucket(j)).toBe('materials');

      // 고객 주문내역 — SMT 한 줄, 자재마다의 단계를 말한다.
      const progress = await smtCustomerProgress(j);
      expect(progress).toHaveLength(1);
      expect(progress[0]).toMatchObject({ track: 'smt', ctId: j.smtCtId, projectName: j.title, stage: 'smt_materials', shortLabel: '자재 준비' });
      for (const phrase of combo.says) expect(progress[0]?.label, phrase).toContain(phrase);
      // 시키지 않은 것은 "보내 주실 자재"에만 든다 — 조합이 사급이 없으면 그 말이 없다.
      if (combo.waitingSupplied.length === 0) expect(progress[0]?.label).not.toContain('보내 주실 자재');
    });

    step('④ 이행 — 마지막 자재가 들어오기 전에는 생산도 배송도 열리지 않는다', async () => {
      const stillClosed = async (): Promise<void> => {
        expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: closedError });
        expect((await smtAssembly(j)).canShip).toBe(false);
      };
      let waiting = [...combo.waiting];
      let waitingSupplied = [...combo.waitingSupplied];
      const left = (): number => waiting.length + waitingSupplied.length;
      const check = async (): Promise<void> => {
        const assembly = await smtAssembly(j);
        expect(assembly.waiting).toEqual(waiting);
        expect(assembly.waitingSupplied).toEqual(waitingSupplied);
        expect(assembly.materialsReady).toBe(left() === 0);
        if (left() > 0) await stillClosed();
      };

      // 트랙의 파트 — 협력사 발주 → 생산 · 조달 → 선적 → 관리자 입고 확인.
      if (hasPcb) {
        await fulfillPcbPart(j);
        waiting = waiting.filter((kind) => kind !== 'pcb');
        const { parts } = await smtDetail(j);
        expect(parts.find((part) => part.kind === 'pcb')).toMatchObject({ received: true });
        await check();
      }
      if (hasBom) {
        await fulfillBomPart(j);
        waiting = waiting.filter((kind) => kind !== 'parts');
        const { parts } = await smtDetail(j);
        expect(parts.find((part) => part.kind === 'parts')).toMatchObject({ received: true });
        await check();
      }
      // 메탈마스크(§19) — 입고는 Case 에서만 확인한다. 보유한 것을 쓰기로 하면 발주 전에 받지 않음으로 적는다.
      if (hasMask) {
        expect((await recordSmtSupplied(j, 'stencil', 'received')).json).toMatchObject({ error: 'TRACKED' });
        if (combo.mask === 'track') {
          await fulfillMaskPart(j);
          expect((await recordSmtSupplied(j, 'stencil', 'waived', '발주 뒤 재사용')).json).toMatchObject({ error: 'PO_ISSUED' });
        } else {
          expect((await recordSmtSupplied(j, 'stencil', 'waived')).json).toMatchObject({ error: 'NOTE_REQUIRED' });
          expect((await recordSmtSupplied(j, 'stencil', 'waived', '보유 메탈마스크 재사용')).status).toBe(200);
        }
        waiting = waiting.filter((kind) => kind !== 'stencil');
        await check();
      }
      // 직접 적는 자재(사급) — 번갈아 입고 확인 · 받지 않음(사유 필수).
      const sent = combo.supplied.filter(([, reason]) => reason !== 'in_house');
      for (const [index, [kind]] of sent.entries()) {
        // 트랙이 입고시킨 파트는 사급이 아니다 — 사급으로 적을 것이 없는 종류는 거절한다.
        const waive = index % 2 === 1;
        if (waive) expect((await recordSmtSupplied(j, kind, 'waived')).json).toMatchObject({ error: 'NOTE_REQUIRED' });
        const recorded = await recordSmtSupplied(j, kind, waive ? 'waived' : 'received', waive ? '고객 요청 — 보유분으로 진행' : undefined);
        expect(recorded.status, JSON.stringify(recorded.json).slice(0, 300)).toBe(200);
        waitingSupplied = waitingSupplied.filter((entry) => entry !== kind);
        await check();
      }
      // 적을 것이 없는 종류는 받지 않는다.
      const known = new Set(combo.supplied.map(([kind]) => kind));
      for (const kind of ['pcb', 'stencil', 'parts'].filter((entry) => !known.has(entry))) {
        expect((await recordSmtSupplied(j, kind, 'received')).json, kind).toMatchObject({ error: 'NOT_EXPECTED' });
      }

      const ready = await smtAssembly(j);
      expect(ready).toMatchObject({ stage: 'none', materialsReady: true, waiting: [], waitingSupplied: [], next: assembled ? 'kitting' : null, canShip: !assembled });
      expect(ready.arrived).toBe(ready.materialTotal);
      // Case 로 들인 메탈마스크에는 기록이 없다 — 그 Case 의 입고가 말한다.
      const settled = new Map(sent.map(([kind], index) => [kind, index % 2 === 1 ? 'waived' : 'received']));
      expect(ready.supplied.map((item) => item.status)).toEqual(
        combo.supplied.map(([kind, reason]) => (reason === 'in_house' ? (combo.mask === 'waive' ? 'waived' : 'waiting') : settled.get(kind))),
      );
      expect(await smtQueueBucket(j)).toBe(assembled ? 'check' : 'to_ship');
      expect((await smtCustomerProgress(j))[0]).toMatchObject({ stage: 'smt_materials_ready', shortLabel: assembled ? '자재 입고 완료' : '배송 준비', noAssembly: !assembled });
      // 고객 스텝퍼 — 조립을 시키지 않은 주문은 조립 칸이 없다(§23).
      if (!assembled) {
        expect(await customerSteps(j.odId)).toEqual({ steps: 'smt_parts', dots: ['입금확인', '입금완료', '자재 준비', '자재 입고', '상품배송', '배송완료'], current: '자재 입고' });
      }
    }, 180_000);

    step('⑤ 생산 → 배송 → 완료 — 목록의 칸이 단계를 따라 옮겨 간다', async () => {
      if (assembled) {
        // 생산이 끝나기 전에는 배송할 수 없다.
        const early = await shipSmtOrder(j, `E2E-${RUN_TAG}-${combo.key}`);
        expect(early.status).toBe(409);
        expect(await smtOdStatus(j)).toBe('입금');

        // 자재 검수 — 작업지시서를 모두 확인해야 키팅으로 넘어간다(§23.6).
        expect((await moveSmtAssembly(j, 'kitting')).json).toMatchObject({ error: 'CHECK_INCOMPLETE' });
        await confirmSmtWorkOrder(j.A(), j.orderRowId);
        for (const [to, bucket] of [['kitting', 'kitting'], ['assembling', 'assembling'], ['inspecting', 'inspecting'], ['done', 'to_ship']] as const) {
          const moved = await moveSmtAssembly(j, to);
          expect(moved.status, `${to}: ${JSON.stringify(moved.json).slice(0, 300)}`).toBe(200);
          expect(await smtQueueBucket(j)).toBe(bucket);
        }
        // 한 칸씩만 — 두 칸을 건너뛸 수 없었다는 기록이 순서대로 남는다.
        const done = await smtAssembly(j);
        expect(done).toMatchObject({ stage: 'done', canShip: true, canComplete: false });
        expect(done.history.map((entry) => `${entry.from}>${entry.to}`)).toEqual(['none>kitting', 'kitting>assembling', 'assembling>inspecting', 'inspecting>done']);
        expect(done.history.every((entry) => !entry.forced)).toBe(true);
        expect((await smtCustomerProgress(j))[0]).toMatchObject({ stage: 'smt_assembled', shortLabel: '조립 완료' });
      }

      const shipped = await shipSmtOrder(j, `E2E-${RUN_TAG}-${combo.key}`);
      expect(shipped.status, JSON.stringify(shipped.json).slice(0, 300)).toBe(200);
      expect(await smtOdStatus(j)).toBe('배송');
      expect(await smtQueueBucket(j)).toBe('shipping');
      // 배송한 뒤에는 생산 · 자재 기록을 바꿀 수 없다.
      expect((await moveSmtAssembly(j, 'inspecting')).json).toMatchObject({ error: 'ORDER_SHIPPED' });
      if (combo.supplied[0] !== undefined) {
        expect((await recordSmtSupplied(j, combo.supplied[0][0], 'undone')).json).toMatchObject({ error: 'ORDER_SHIPPED' });
      }
      const stage = assembled ? 'done' : 'none';
      expect(await smtAssembly(j)).toMatchObject({ stage, blockReason: 'ORDER_SHIPPED', canShip: false, canComplete: true, delivery: { company: 'CJ대한통운', invoiceNo: `E2E-${RUN_TAG}-${combo.key}` } });
      // 배송 뒤에는 주문 상태가 정본 — 진행 카드를 접는다.
      expect(await smtCustomerProgress(j)).toEqual([]);

      const completed = await completeSmtOrder(j);
      expect(completed.status, JSON.stringify(completed.json).slice(0, 300)).toBe(200);
      expect(await smtOdStatus(j)).toBe('완료');
      expect(await smtAssembly(j)).toMatchObject({ stage, canShip: false, canComplete: false, odStatus: '완료' });
      expect(await smtQueueBucket(j)).toBe('closed');
    });
  });
});
