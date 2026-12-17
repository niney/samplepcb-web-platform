// SMT 단계 견본 — 메뉴마다 · 단계마다 의뢰 하나를 실제 흐름으로 만들어 **지우지 않고 남긴다**
// (2026-12-16 사용자 요청 "e2e 테스트를 하면서 실제 아이템과 같은 수준의 아이템이 많아져도 괜찮으니 각 메뉴별 단계별 흔적을 남겨 줘").
//
// 다른 스펙은 끝나면 만든 것을 지운다. 여기는 화면을 눈으로 볼 수 있게 남기는 것이 목적이다:
//   · 견적은 SmartSMT 처럼 서명해 보내고, 트랙의 실제 API 로 협력사 견적 · 발주 · EQ · 생산 · 선적 · 입고를 탄다
//   · 주문은 고객이 견적관리에서 [바로 주문] → 주문서(무통장)로 내고, 관리자가 입금확인한다 — 받는 분 · 주소가 실제처럼 찬다
//   · 의뢰 이름은 실제 같은 보드 이름, 희망 납기는 오늘 기준으로 흩어 둔다(목록이 납기 순이다)
// 단계마다 테스트 하나 — 하나가 깨져도 나머지는 만든다.
//
// 실행:  cd e2e && PORTAL_E2E=1 SHOWCASE=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-showcase      (약 5분)
// 지우기: cd e2e && PORTAL_E2E=1 SHOWCASE_CLEAN=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-showcase
//        — e2e/output/smt-showcase/*.json 에 적어 둔 의뢰를 모두 지운다(파일이 없으면 지울 수 없다).
// 남긴 것의 목록: e2e/output/smt-showcase/<실행 꼬리>.md (단계 · 의뢰 · 주문번호 · 상세 주소)
// 사전: smt-lifecycle-turnkey 와 같다 — API(3333) · 웹 · PHP · 파일서버 · 결제용 고정 상품 · 협력1 조직 · e2e 고객 계정
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  API_URL,
  RUN,
  api,
  approveAndProduceMask,
  approvePcbEq,
  cleanupSmtJourney,
  closeBrowser,
  completePcbProduction,
  completeSmtOrder,
  confirmSmtReview,
  disconnectPrisma,
  issueBomPo,
  issueMaskPo,
  issuePcbPo,
  confirmSmtWorkOrder,
  moveSmtAssembly,
  newPhpSession,
  openSmtJourney,
  orderSmtViaShop,
  outputDir,
  producePcb,
  quoteBomPartByPartner,
  quoteMaskByPartner,
  quotePcbPartByPartner,
  receiveBomShipment,
  receiveMask,
  receivePcbShipment,
  receiveSmtQuote,
  recordSmtSupplied,
  requestMaskReview,
  requestPcbEq,
  requireCustomerCreds,
  saveSmtReview,
  shipBom,
  shipMask,
  shipPcb,
  shipSmtOrder,
  smtFutureDate,
  smtQueueBucket,
  type PhpLoginResult,
  type SmtJourney,
  type SmtProcess,
} from '../helpers';

const MAKE = RUN && process.env.SHOWCASE === '1';
const CLEAN = RUN && process.env.SHOWCASE_CLEAN === '1';
const DIR = join(outputDir, 'smt-showcase');
/** 이 실행의 꼬리 — 주문 번호(SIM-E2E-SHOW<꼬리>-S07)에 든다. */
const TAG = `SHOW${Date.now().toString(36).toUpperCase()}`;

interface Shown {
  no: string;
  menu: string;
  stage: string;
  title: string;
  tag: string;
  key: string;
  processes: readonly SmtProcess[];
  orderId: string;
  orderRowId: string;
  quoteRowId: string;
  odId: string;
  buyer: string;
  bomFixtureId: string;
}

const ok = (res: { status: number; json: unknown }, what: string): any => {
  expect(res.status, `${what}: ${JSON.stringify(res.json).slice(0, 300)}`).toBe(200);
  return (res.json as { data: unknown }).data;
};
const ship = (): string => `${String(6_000 + Math.floor(Math.random() * 3_000))}-${String(1_000 + Math.floor(Math.random() * 8_999))}-${String(1_000 + Math.floor(Math.random() * 8_999))}`;

describe.skipIf(!MAKE)('SMT 단계 견본 — 메뉴마다 · 단계마다 하나씩 남긴다', () => {
  let customer: PhpLoginResult;
  const shown: Shown[] = [];

  /** 적어 둔다 — 지울 때 이 파일을 읽는다. 하나 만들 때마다 다시 쓴다(중간에 깨져도 만든 것은 남는다). */
  const save = (): void => {
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, `${TAG}.json`), JSON.stringify(shown, null, 2));
    const rows = shown.map((s) => `| ${s.no} | ${s.menu} | ${s.stage} | ${s.title} | \`${s.orderId}\` | ${s.odId === '' ? '—' : s.odId} | /app/admin/smt/quotes/${s.quoteRowId} |`);
    writeFileSync(
      join(DIR, `${TAG}.md`),
      [`# SMT 단계 견본 ${TAG}`, '', '| # | 메뉴 | 단계 | 의뢰 | 의뢰 번호 | 주문번호 | 상세 |', '|---|---|---|---|---|---|---|', ...rows, ''].join('\n'),
    );
  };

  /** 견적서를 받는다 — 희망 납기 · 고객 요청 글을 실제처럼 바꾼다. */
  const open = async (no: string, menu: string, stage: string, title: string, opts: { due: number; note: string; processes?: SmtProcess[]; rush?: boolean }): Promise<SmtJourney> => {
    const j = await openSmtJourney({ tag: TAG, key: `S${no}`, title, ...(opts.processes === undefined ? {} : { processes: opts.processes }) });
    await receiveSmtQuote(j, (envelope) => {
      const due = smtFutureDate(opts.due);
      envelope.header.due_date = due;
      const preorder = envelope.header.user_edits?.preorder;
      if (preorder !== undefined) Object.assign(preorder, { due_date: due, rush: opts.rush === true });
      envelope.header.quote_request = { ...envelope.header.quote_request, text: opts.note };
    });
    shown.push({
      no, menu, stage, title, tag: TAG, key: `S${no}`, processes: j.processes, orderId: j.orderId,
      orderRowId: String(j.orderRowId), quoteRowId: String(j.quoteRowId), odId: '', buyer: '', bomFixtureId: String(j.bomFixtureId),
    });
    save();
    return j;
  };
  /** 주문 · 의뢰가 바뀐 뒤 적어 둔 것을 고친다. */
  const keep = (j: SmtJourney, also: readonly SmtJourney[] = []): void => {
    for (const item of [j, ...also]) {
      const row = shown.find((s) => s.orderId === item.orderId);
      if (row !== undefined) Object.assign(row, { odId: item.odId, buyer: item.buyer, quoteRowId: String(item.quoteRowId) });
    }
    save();
  };

  /** 트랙 견적 — 시킨 파트마다 협력사 회신까지. 메탈마스크는 공급가도 등록한다(SMT 견적의 STN-01 이 된다). */
  const quoteTracks = async (j: SmtJourney): Promise<void> => {
    if (j.processes.includes('pcb')) await quotePcbPartByPartner(j, { partnerPrice: 58_000, finalPrice: 95_700 });
    if (j.processes.includes('parts')) await quoteBomPartByPartner(j, { unitPrice: 90 });
    if (j.processes.includes('stencil')) await quoteMaskByPartner(j, { partnerPrice: 70_000, supply: 100_000 });
  };
  /** 견적 확정 → 고객이 주문서로 주문(무통장). pay 면 관리자가 입금확인까지. */
  const orderOf = async (j: SmtJourney, buyer: string, pay = true, also: SmtJourney[] = []): Promise<void> => {
    for (const item of [j, ...also]) {
      await quoteTracks(item);
      await confirmSmtReview(item);
    }
    await orderSmtViaShop(j, customer.page, buyer, also);
    keep(j, also);
    if (pay) ok(await api(j.A(), 'PATCH', '/api/admin/orders/status', { target: '입금', odIds: [j.odId], sendMail: false, sendSms: false }), '입금확인');
  };
  const fulfill = {
    pcb: async (j: SmtJourney): Promise<void> => {
      await issuePcbPo(j);
      await requestPcbEq(j);
      await approvePcbEq(j);
      await producePcb(j);
      await shipPcb(j);
      await receivePcbShipment(j);
    },
    mask: async (j: SmtJourney): Promise<void> => {
      await issueMaskPo(j);
      await requestMaskReview(j);
      await approveAndProduceMask(j);
      await shipMask(j);
      await receiveMask(j);
    },
    bom: async (j: SmtJourney): Promise<void> => {
      await issueBomPo(j);
      await shipBom(j);
      await receiveBomShipment(j);
    },
  };
  const fulfillAll = async (j: SmtJourney): Promise<void> => {
    await fulfill.pcb(j);
    await fulfill.mask(j);
    await fulfill.bom(j);
  };
  const move = async (j: SmtJourney, stages: readonly string[], extra: { force?: boolean; note?: string } = {}): Promise<void> => {
    // 사유를 적고 먼저 시작하는 것이 아니면 작업지시서를 확인하고 넘긴다(§23.6).
    if (stages[0] === 'kitting' && extra.force !== true) await confirmSmtWorkOrder(j.A(), j.orderRowId);
    for (const to of stages) ok(await moveSmtAssembly(j, to, to === stages[0] ? extra : {}), `생산 단계 ${to}`);
  };
  /** 고객 확인 요청 — 보내고, 고객이 회신한다(회신 옴 · 확인 전). */
  const answeredEq = async (j: SmtJourney, questions: string[], answers: string[]): Promise<void> => {
    const created = ok(await api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/eqs`, { topic: 'assembly', message: '조립 전에 확인이 필요한 사항입니다.', questions }), '확인 요청');
    const eqId = Number(created.eq.id);
    const mine = ok(await api(j.C(), 'GET', `/api/smt/eqs?odId=${j.odId}`), '고객 확인 요청 목록') as { eqs: { id: number; version: number }[] };
    const version = mine.eqs.find((eq) => eq.id === eqId)?.version ?? 0;
    ok(await api(j.C(), 'POST', `/api/smt/eqs/${String(eqId)}/answer`, { expectedVersion: version, answers }), '고객 회신');
  };
  const shipToCustomer = async (j: SmtJourney): Promise<void> => {
    ok(await shipSmtOrder(j, ship()), '고객 배송');
  };

  beforeAll(async () => {
    customer = await newPhpSession(requireCustomerCreds());
  });

  afterAll(async () => {
    save();
    await customer?.close();
    await closeBrowser();
    await disconnectPrisma();
    console.log(`SMT 단계 견본 ${String(shown.length)}건 — ${join(DIR, `${TAG}.md`)}`);
  });

  // ── 견적관리 ──────────────────────────────────────────────────────────────────────────────
  test('S01 견적관리 — 받은 견적, 협력사 견적 전', async () => {
    await open('01', '견적관리', '받은 견적 · 협력사 견적 전', 'IOT_SENSOR_NODE_V1', { due: 30, note: '시제품 5세트입니다. 부품 대체 가능하면 알려 주세요.' });
  });

  test('S02 견적관리 — 트랙 회신 받음 · 임시 저장(보내기 전)', async () => {
    const j = await open('02', '견적관리', '트랙 회신 받음 · 임시 저장', 'BLE_BEACON_REV2', { due: 24, note: '배터리 홀더는 수삽으로 부탁드립니다.' });
    await quoteTracks(j);
    ok(await saveSmtReview(j, false), '임시 저장');
  });

  test('S03 견적관리 — 견적 보냄 · 고객 주문 전', async () => {
    const j = await open('03', '견적관리', '견적 보냄 · 주문 전', 'USB_PD_CHARGER_V3', { due: 21, note: '양산 전 검증용입니다.' });
    await quoteTracks(j);
    await confirmSmtReview(j);
  });

  // ── 주문·결제 ─────────────────────────────────────────────────────────────────────────────
  test('S04 주문·결제 — 주문 · 입금 대기', async () => {
    const j = await open('04', '주문·결제', '주문 · 입금 대기', 'LED_DRIVER_12CH', { due: 20, note: '입금은 오늘 오후에 하겠습니다.' });
    await orderOf(j, '정하늘', false);
    expect(await smtQueueBucket(j)).toBeNull();
  });

  // ── 발주·EQ ───────────────────────────────────────────────────────────────────────────────
  test('S05 발주·EQ — 결제 완료 · 발주 전', async () => {
    const j = await open('05', '발주·EQ', '결제 완료 · 발주 전', 'MOTOR_CTRL_BLDC_V2', { due: 18, note: 'BLDC 드라이버 시제품입니다.' });
    await orderOf(j, '김도윤');
  });

  test('S06 발주·EQ — PCB EQ 승인 대기 · 메탈마스크 확인 승인 대기 · 부품 발주 확인', async () => {
    const j = await open('06', '발주·EQ', 'EQ · 확인 승인 대기', 'AUDIO_AMP_CLASSD', { due: 16, note: '실크 문구 확인 부탁드립니다.' });
    await orderOf(j, '이서준');
    await issuePcbPo(j);
    await requestPcbEq(j);
    await issueMaskPo(j);
    await requestMaskReview(j);
    await issueBomPo(j);
  });

  test('S07 발주·EQ — 생산 중', async () => {
    const j = await open('07', '발주·EQ', '생산 중', 'GATEWAY_LTE_MAIN', { due: 14, note: 'LTE 모듈은 사급 없이 구매 부탁드립니다.' });
    await orderOf(j, '박지후');
    await issuePcbPo(j);
    await requestPcbEq(j);
    await approvePcbEq(j);
    await producePcb(j, 'producing');
    await issueMaskPo(j);
    await requestMaskReview(j);
    await approveAndProduceMask(j);
    await issueBomPo(j);
  });

  // ── 선적·입고 ─────────────────────────────────────────────────────────────────────────────
  test('S08 선적·입고 — 세 자재 모두 운송 중', async () => {
    const j = await open('08', '선적·입고', '운송 중', 'SOLAR_MPPT_CTRL', { due: 9, note: '현장 설치 일정이 있어 납기 지켜 주세요.' });
    await orderOf(j, '최예린');
    await issuePcbPo(j);
    await requestPcbEq(j);
    await approvePcbEq(j);
    await producePcb(j, 'producing');
    await completePcbProduction(j);
    await shipPcb(j);
    await issueMaskPo(j);
    await requestMaskReview(j);
    await approveAndProduceMask(j);
    await shipMask(j);
    await issueBomPo(j);
    await shipBom(j);
  });

  test('S09 선적·입고 — 일부 입고(부품만 오는 중)', async () => {
    const j = await open('09', '선적·입고', '일부 입고 · 부품 운송 중', 'SMART_PLUG_V4', { due: 7, note: '릴레이 정격 확인 부탁드립니다.' });
    await orderOf(j, '정우진');
    await fulfill.pcb(j);
    await fulfill.mask(j);
    await issueBomPo(j);
    await shipBom(j);
  });

  // ── 생산·납품 ─────────────────────────────────────────────────────────────────────────────
  test('S10 생산·납품 — 자재 검수(자재 모두 입고)', async () => {
    const j = await open('10', '생산·납품', '자재 검수', 'THERMO_LOGGER_V2', { due: 12, note: '온도 센서 방향 실크 기준입니다.' });
    await orderOf(j, '한서윤');
    await fulfillAll(j);
    expect(await smtQueueBucket(j)).toBe('check');
  });

  test('S11 생산·납품 — 키팅(부품 덜 와서 사유 적고 먼저 시작)', async () => {
    const j = await open('11', '생산·납품', '키팅 · 먼저 시작', 'RFID_READER_HF', { due: 6, note: '안테나 매칭 부품은 나중에 와도 됩니다.' });
    await orderOf(j, '윤하준');
    await fulfill.pcb(j);
    await fulfill.mask(j);
    await issueBomPo(j);
    await shipBom(j);
    await move(j, ['kitting'], { force: true, note: '부품 1차분 도착 — TOP 면 키팅부터 진행' });
    expect(await smtQueueBucket(j)).toBe('kitting');
  });

  test('S12 생산·납품 — SMT 작업 중', async () => {
    const j = await open('12', '생산·납품', 'SMT 작업 중', 'CAN_GATEWAY_REV1', { due: 10, note: '' });
    await orderOf(j, '오지민');
    await fulfillAll(j);
    await move(j, ['kitting', 'assembling']);
  });

  test('S13 생산·납품 — 조립 검사 중 · 고객 확인 요청 회신 옴', async () => {
    const j = await open('13', '생산·납품', '조립 검사 중 · 확인 요청 회신 옴', 'VFD_CONTROL_BD', { due: 5, note: '커넥터 방향 확인 부탁드립니다.' });
    await orderOf(j, '서지호');
    await fulfillAll(j);
    await move(j, ['kitting', 'assembling', 'inspecting']);
    await answeredEq(j, ['J3 커넥터를 실크 방향대로 실장할까요?', 'R12 를 0Ω 으로 바꿔도 될까요?'], ['네, 실크 방향대로 해 주세요.', '0Ω 으로 바꿔 주세요.']);
  });

  test('S14 생산·납품 — 배송 준비', async () => {
    const j = await open('14', '생산·납품', '배송 준비', 'POWER_METER_3P', { due: 4, note: '' });
    await orderOf(j, '강민서');
    await fulfillAll(j);
    await move(j, ['kitting', 'assembling', 'inspecting', 'done']);
    expect(await smtQueueBucket(j)).toBe('to_ship');
  });

  test('S15 생산·납품 — 배송 중', async () => {
    const j = await open('15', '생산·납품', '배송 중', 'DOOR_LOCK_MAIN', { due: 3, note: '' });
    await orderOf(j, '조은우');
    await fulfillAll(j);
    await move(j, ['kitting', 'assembling', 'inspecting', 'done']);
    await shipToCustomer(j);
    expect(await smtQueueBucket(j)).toBe('shipping');
  });

  test('S16 생산·납품 — 배송 완료', async () => {
    const j = await open('16', '생산·납품', '배송 완료', 'WEATHER_STATION_V2', { due: 1, note: '' });
    await orderOf(j, '임채원');
    await fulfillAll(j);
    await move(j, ['kitting', 'assembling', 'inspecting', 'done']);
    await shipToCustomer(j);
    ok(await completeSmtOrder(j), '배송 완료');
  });

  // ── 클레임·A/S ────────────────────────────────────────────────────────────────────────────
  test('S17 클레임·A/S — 고객 접수', async () => {
    const j = await open('17', '클레임·A/S', '고객 접수', 'EV_CHARGER_CP', { due: 2, note: '' });
    await orderOf(j, '신유나');
    await fulfillAll(j);
    await move(j, ['kitting', 'assembling', 'inspecting', 'done']);
    await shipToCustomer(j);
    ok(await completeSmtOrder(j), '배송 완료');
    const form = new FormData();
    for (const [key, value] of Object.entries({
      orderRowId: String(j.orderRowId), kind: 'assembly', affectedQty: '2', requestedRemedy: 'rework', acknowledge: '1',
      description: '5세트 중 2세트에서 U3(MCU) 핀 사이 납 브리지가 보입니다. 전원 인가 시 동작하지 않습니다.',
    })) form.set(key, value);
    const res = await fetch(`${API_URL}/api/smt/claims`, { method: 'POST', headers: { authorization: `Bearer ${j.C()}` }, body: form });
    expect(res.status, await res.clone().text()).toBe(200);
  });

  test('S18 클레임·A/S — 재작업 중', async () => {
    const j = await open('18', '클레임·A/S', '재작업 중', 'BATTERY_BMS_4S', { due: 2, note: '' });
    await orderOf(j, '홍시우');
    await fulfillAll(j);
    await move(j, ['kitting', 'assembling', 'inspecting', 'done']);
    await shipToCustomer(j);
    ok(await completeSmtOrder(j), '배송 완료');
    const created = ok(
      await api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/claims`, { kind: 'assembly', affectedQty: 1, description: '셀 밸런싱 FET Q4 냉납 — 전화 접수', requestedRemedy: 'rework' }),
      '클레임 대리 접수',
    );
    const claimId = Number(created.claim?.id ?? created.id);
    const versionOf = async (): Promise<number> =>
      ((ok(await api(j.A(), 'GET', `/api/admin/smt/orders/${String(j.orderRowId)}/claims`), '클레임 목록') as { claims: { id: number; version: number }[] }).claims.find((c) => c.id === claimId)?.version ?? 0);
    ok(await api(j.A(), 'PATCH', `/api/admin/smt/claims/${String(claimId)}`, { action: 'start_review', expectedVersion: await versionOf() }), '검토 시작');
    ok(
      await api(j.A(), 'PATCH', `/api/admin/smt/claims/${String(claimId)}`, {
        action: 'resolve', expectedVersion: await versionOf(), resolutionKind: 'rework', faultType: 'assembly', response: 'Q4 냉납으로 확인했습니다. 회수해 재작업 후 다시 보내 드리겠습니다.',
      }),
      '재작업으로 처리',
    );
    for (const to of ['returned', 'reworking']) ok(await api(j.A(), 'POST', `/api/admin/smt/claims/${String(claimId)}/rework`, { to, expectedVersion: await versionOf() }), `재작업 ${to}`);
  });

  // ── 갈래 ─────────────────────────────────────────────────────────────────────────────────
  test('S19 생산·납품 — 조립을 시키지 않은 의뢰(PCB 만) · 배송 준비', async () => {
    const j = await open('19', '생산·납품', '조립 안 함 · 배송 준비', 'SENSOR_BREAKOUT_V1', { due: 8, note: 'PCB 만 부탁드립니다.', processes: ['pcb'] });
    await orderOf(j, '문태오');
    await fulfill.pcb(j);
    expect(await smtQueueBucket(j)).toBe('to_ship');
  });

  test('S20 · S21 생산·납품 — 한 주문에 의뢰 둘: 하나는 끝나고 다른 하나를 기다린다', async () => {
    const a = await open('20', '생산·납품', '한 주문 · 다른 의뢰 기다림', 'ROBOT_ARM_MAIN', { due: 11, note: '두 보드는 함께 보내 주세요.' });
    const b = await open('21', '생산·납품', '한 주문 · 조립 검사 중', 'ROBOT_ARM_SUB', { due: 11, note: '메탈마스크는 지난번 것 재사용, 부품은 보내 드립니다.', processes: ['pcb', 'smt'] });
    await orderOf(a, '배수아', true, [b]);
    await fulfillAll(a);
    await move(a, ['kitting', 'assembling', 'inspecting', 'done']);
    await fulfill.pcb(b);
    ok(await recordSmtSupplied(b, 'stencil', 'waived', '지난 주문의 메탈마스크 재사용'), '메탈마스크 받지 않음');
    ok(await recordSmtSupplied(b, 'parts', 'received', '부품 박스 2개 도착 · 수량 확인'), '사급 부품 입고');
    await move(b, ['kitting', 'assembling', 'inspecting']);
    expect(await smtQueueBucket(a)).toBe('mates');
  });

  test('S22 선적·입고 — 조립만(자재 전부 사급) · 고객 자재 일부 도착', async () => {
    const j = await open('22', '선적·입고', '조립만 · 사급 일부 도착', 'KIOSK_IO_BOARD', { due: 15, note: 'PCB · 부품 · 메탈마스크 모두 보내 드립니다.', processes: ['smt'] });
    await orderOf(j, '노하린');
    ok(await recordSmtSupplied(j, 'pcb', 'received', 'PCB 6장 도착 — 외관 이상 없음'), '사급 PCB 입고');
    expect(await smtQueueBucket(j)).toBe('materials');
  });
});

describe.skipIf(!CLEAN)('SMT 단계 견본 — 지우기', () => {
  afterAll(async () => {
    await disconnectPrisma();
  });

  test('적어 둔 견본을 모두 지운다', async () => {
    const files = existsSync(DIR) ? readdirSync(DIR).filter((name) => name.endsWith('.json')) : [];
    for (const file of files) {
      const list = JSON.parse(readFileSync(join(DIR, file), 'utf8')) as Shown[];
      // 뒤에서부터 — 한 주문에 함께 담긴 의뢰는 주문을 맡은 쪽(앞)이 마지막에 주문을 지운다.
      for (const s of [...list].reverse()) {
        const j = await openSmtJourney({ tag: s.tag, key: s.key, title: s.title, processes: s.processes });
        Object.assign(j, { orderRowId: BigInt(s.orderRowId), quoteRowId: BigInt(s.quoteRowId), odId: s.odId, buyer: s.buyer, bomFixtureId: BigInt(s.bomFixtureId) });
        // 스펙 · BOM 견적의 잔재는 이름으로 센다 — 견본은 실행마다 같은 이름이라 다른 실행의 것이 함께 세어진다. 번호로 세는 것만 본다.
        // 함께 담긴 의뢰(주문자를 적지 않은 쪽)는 주문을 지우지 않는다 — 주문을 맡은 의뢰가 뒤에 지운다.
        const { specs: _specs, bomQuotes: _bomQuotes, g5Orders, ...rest } = await cleanupSmtJourney(j);
        const left = s.buyer === '' ? rest : { ...rest, g5Orders };
        expect(Object.values(left).reduce((sum, count) => sum + count, 0), `${s.orderId}: ${JSON.stringify(left)}`).toBe(0);
      }
      rmSync(join(DIR, file));
      rmSync(join(DIR, file.replace(/\.json$/, '.md')), { force: true });
    }
  }, 600_000);
});
