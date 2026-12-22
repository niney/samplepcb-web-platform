// SMT 검사성적서 — 「생산·납품」 탭에서 두 장을 적고 · 발급하고 · 인쇄한다 (docs/SMARTSMT_INTEGRATION.md §26)
//
// 조립만 시킨 의뢰 하나(자재를 전부 고객이 보낸다)로 본다.
//   ① 자재 검수 단계 — 두 장 모두 아직 적을 수 없다. 단추가 막혀 있고 서버도 거절한다
//   ② 검수를 마치면 BOM 성적서를 적는다 — 주문 · 작업지시서에서 채운 칸, 발급 전 점검, 빈 칸 채우기, 입고사진, 임시 저장 → 발급(번호)
//   ③ 조립 검사 단계 — PCBA 성적서를 적는다. 검사자 · 승인자는 지난번 이름이 채워져 있고, 검사 수량으로 전수 · 표본이 정해진다. 임시 저장
//   ④ 배송 준비 — 발급하지 않은 성적서를 알리되 막지 않는다(상세의 띠 · 목록의 메모). 발급하면 사라진다
//   ⑤ 발급본 — 고치려면 [수정]으로 다시 열고, 다시 발급하면 개정 차수가 오른다. 인쇄는 성적서만 A4 세로 한 쪽
//   ⑥ 「보류」로 발급하면 사유를 적어야 배송한다 — 서버도 막고, 적은 사유는 생산 이력에 남는다(12-22)
//   ⑥-2 되돌려 「적합」으로 다시 발급해 보내면 지난번 사유는 변경 이력에만 남는다
//   ⑦ 배송한 뒤에도 발급본을 볼 수 있다. 깨진 사진은 알리고 인쇄하고, 기다리는 동안 창을 닫으면 인쇄하지 않는다
//   ⑧ 견적서에 부품 줄이 없는 의뢰(다른 의뢰 하나) — BOM 성적서는 「해당 없음」이고 미발급이라고 말하지 않는다
//   ⑨ 한 주문의 다른 의뢰가 부적합 — 알리는 띠에서 그 의뢰로 건너간다
// 끝나면 만든 것을 지우고 잔재 0 을 확인한다.
//
// 실행: cd e2e && PORTAL_E2E=1 NODE_OPTIONS=--use-system-ca npx vitest run smt-inspection
// 사전: smt-production 과 같다(웹 5173 · 파일서버)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  RUN,
  api,
  cleanupSmtJourney,
  closeBrowser,
  confirmSmtReview,
  confirmSmtWorkOrder,
  disconnectPrisma,
  getPrisma,
  gotoApp,
  moveSmtAssembly,
  newSession,
  openSmtJourney,
  orderSmtByFixture,
  orderSmtInto,
  receiveSmtQuote,
  recordSmtSupplied,
  shipSmtOrder,
  smtAssembly,
  smtFutureDate,
  smtInspections,
  smtQueueBucket,
  smtResidueTotal,
  smtWorkOrder,
  snap,
  tryAddSmtInspectionPhoto,
  type E2eSession,
  type SmtJourney,
} from '../helpers';

const RUN_TAG = Date.now().toString(36).toUpperCase();
const BUYER = `E2E SMT INSP ${RUN_TAG}`;
const TITLE = `E2E-성적서-${RUN_TAG}`;
const INVOICE = `E2EINSP${RUN_TAG}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const photo = (name: string) => ({ name, mimeType: 'image/png', buffer: PNG });

/** 견적서의 부품 줄 — 고쳐서 보낸다. */
const partLines = (envelope: { quote: { integrated: { blocks: { block: string; detail: { lines: Record<string, unknown>[] } }[] } } }): Record<string, unknown>[] =>
  envelope.quote.integrated.blocks.find((block) => block.block === 'PARTS')?.detail.lines ?? [];

describe.skipIf(!RUN)('SMT 검사성적서 — 작성 · 발급 · 개정 · 인쇄', () => {
  let j: SmtJourney;
  /** 부품 줄이 없는 의뢰(⑧). */
  let bare: SmtJourney | undefined;
  /** 한 주문에 담은 두 의뢰(⑨) — 앞의 것이 주문을 맡는다. */
  const pair: SmtJourney[] = [];
  let admin: E2eSession;
  let outDir = '';

  let broken = false;
  const step = (name: string, run: () => Promise<void>, timeout = 180_000): void => {
    test(name, async (ctx) => {
      if (broken) return ctx.skip();
      try {
        await run();
      } catch (error) {
        broken = true;
        if (admin !== undefined) await snap(admin.page, 'smt-inspection-failed').catch(() => undefined);
        throw error;
      }
    }, timeout);
  };

  const today = (): string => smtFutureDate(0);
  const docNoOf = (prefix: string): string => `${prefix}-${today().slice(2).replaceAll('-', '')}-${String(j.orderRowId).padStart(4, '0')}`;
  const openTab = async (): Promise<void> => {
    await gotoApp(admin.page, `/admin/smt/quotes/${String(j.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/assembly?tab=inspecting')}&_t=${String(Date.now())}`);
    await admin.page.getByTestId('smt-inspection').waitFor();
    await admin.page.getByTestId('smt-inspection-row-pcba').waitFor();
  };
  const row = (kind: 'pcba' | 'bom') => admin.page.getByTestId(`smt-inspection-row-${kind}`);
  const rowText = async (kind: 'pcba' | 'bom', testId: string): Promise<string> => (await row(kind).getByTestId(testId).innerText()).trim();
  const dialogOf = (kind: 'pcba' | 'bom') => admin.page.getByTestId(`smt-inspection-dialog-${kind}`);
  const openDialog = async (kind: 'pcba' | 'bom') => {
    await row(kind).getByTestId('smt-inspection-open').click();
    await dialogOf(kind).waitFor();
    return dialogOf(kind);
  };
  const closeDialog = async (kind: 'pcba' | 'bom'): Promise<void> => {
    await dialogOf(kind).getByTestId('smt-inspection-close').click();
    await dialogOf(kind).waitFor({ state: 'detached' });
  };
  /** 물음 창의 확인 단추를 누른다. */
  const confirm = async (label: string): Promise<void> => {
    const box = admin.page.getByRole('alertdialog');
    await box.waitFor();
    await box.getByRole('button', { name: label, exact: true }).click();
    await box.waitFor({ state: 'detached' });
  };
  const pick = (dialog: ReturnType<typeof dialogOf>, testId: string, option: string) => dialog.getByTestId(testId).locator(`[data-option="${option}"]`).click();
  const problems = async (kind: 'pcba' | 'bom'): Promise<string[]> => {
    await dialogOf(kind).getByTestId('smt-inspection-issue').click();
    const list = dialogOf(kind).getByTestId('smt-inspection-problems');
    await list.waitFor();
    return (await list.locator('li').allInnerTexts()).map((line) => line.trim());
  };
  /** 지금 화면을 인쇄한 PDF — 쪽 수와 용지(pt). */
  const printed = async (name: string): Promise<{ pages: number; box: number[] }> => {
    const { page } = admin;
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: false });
    await page.emulateMedia({ media: 'screen' });
    writeFileSync(join(outDir, `${name}.pdf`), pdf);
    const raw = pdf.toString('latin1');
    const box = (/\/MediaBox\s*\[([^\]]+)\]/.exec(raw)?.[1] ?? '').trim().split(/\s+/).map(Number);
    return { pages: (raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length, box: box.slice(2).map((n) => Math.round(n)) };
  };

  beforeAll(async () => {
    j = await openSmtJourney({ tag: RUN_TAG, key: 'INSP', title: TITLE, processes: ['smt'] });
    admin = await newSession({ mbId: 'e2e-admin', isAdmin: true });
    // window.print 는 헤드리스에서 창을 띄우지 못한다 — 불렸는지만 센다.
    await admin.context.addInitScript(() => {
      const w = window as unknown as { __printed: number; print: () => void };
      w.__printed = 0;
      w.print = () => {
        w.__printed += 1;
      };
    });
    // U1 — SmartSMT 가 구매에서 뺐는데 미실장(NC)으로 보내지는 않은 줄(BOM 의 DNP 표시가 이렇게 온다).
    await receiveSmtQuote(j, (envelope) => {
      for (const line of partLines(envelope)) if (JSON.stringify(line.refs) === '["U1"]') line.match = 'EXCLUDED';
    });
    await confirmSmtReview(j);
    await orderSmtByFixture(j, BUYER);
    expect((await recordSmtSupplied(j, 'pcb', 'received')).status).toBe(200);
    expect((await recordSmtSupplied(j, 'stencil', 'waived', '보유 메탈마스크 재사용')).status).toBe(200);
    expect((await recordSmtSupplied(j, 'parts', 'received')).status).toBe(200);
  }, 180_000);

  afterAll(async () => {
    try {
      for (const one of [...pair].reverse()) expect(smtResidueTotal(await cleanupSmtJourney(one)), `정리 뒤 잔재(${one.title})`).toBe(0);
      if (bare !== undefined) expect(smtResidueTotal(await cleanupSmtJourney(bare)), '정리 뒤 잔재(부품 줄 없는 의뢰)').toBe(0);
      if (j !== undefined) {
        const left = await cleanupSmtJourney(j);
        expect(smtResidueTotal(left), `정리 뒤 잔재(${j.orderId}): ${JSON.stringify(left)}`).toBe(0);
        expect(await getPrisma().spSmtInspection.count({ where: { orderRefId: j.orderRowId } }), '성적서 행').toBe(0);
      }
    } finally {
      await admin?.close();
      await closeBrowser();
      await disconnectPrisma();
    }
  });

  step('① 자재 검수 단계 — 두 장 모두 아직 적을 수 없다', async () => {
    const { page } = admin;
    outDir = dirname(await snap(page, 'smt-inspection-blank'));
    mkdirSync(outDir, { recursive: true });
    expect((await smtAssembly(j)).stage).toBe('none');
    const before = await smtInspections(j.A(), j.orderRowId);
    expect(before.pcba.meta).toMatchObject({ status: 'none', docNo: null, writable: false, blockedText: '조립 검사 단계부터 적을 수 있습니다' });
    expect(before.bom.meta).toMatchObject({ status: 'none', docNo: null, writable: false, blockedText: '자재 검수를 마친 뒤부터 적을 수 있습니다' });
    await openTab();
    expect((await page.getByTestId('smt-inspection').locator('tbody tr').allInnerTexts()).length).toBe(2);
    for (const kind of ['pcba', 'bom'] as const) {
      expect(await rowText(kind, 'smt-inspection-status')).toBe('작성 전');
      expect(await rowText(kind, 'smt-inspection-doc-no')).toBe('—');
      expect(await row(kind).getByTestId('smt-inspection-open').isDisabled(), `${kind} 단추`).toBe(true);
    }
    expect(await rowText('pcba', 'smt-inspection-blocked')).toBe('조립 검사 단계부터 적을 수 있습니다');
    expect(await rowText('bom', 'smt-inspection-blocked')).toBe('자재 검수를 마친 뒤부터 적을 수 있습니다');
    // 서버도 거절한다.
    for (const kind of ['pcba', 'bom'] as const) {
      const refused = await tryAddSmtInspectionPhoto(j.A(), j.orderRowId, kind, new Uint8Array(PNG));
      expect(refused.status).toBe(409);
      expect(refused.json).toMatchObject({ error: 'NOT_READY' });
    }
    expect((await api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/inspections/bom/reopen`)).json).toMatchObject({ error: 'NOT_ISSUED' });
    expect(await getPrisma().spSmtInspection.count({ where: { orderRefId: j.orderRowId } })).toBe(0);
    await snap(page, 'smt-inspection-card-blocked');
  });

  step('② 검수를 마치면 BOM 성적서 — 채워진 칸 · 발급 전 점검 · 빈 칸 채우기 · 입고사진 · 임시 저장 → 발급', async () => {
    const { page } = admin;
    // 작업지시서 — 구매에서 빠진 U1 에만 「실장 여부 확인」이 붙고, 한꺼번에 확인할 때도 들어 있다고 알린다.
    await openTab();
    const marks = page.getByTestId('smt-work-line-check-mount');
    await marks.first().waitFor();
    expect(await marks.count()).toBe(1);
    expect(await page.getByTestId('smt-work-order').locator('tbody tr', { has: marks }).innerText()).toContain('U1');
    await page.getByTestId('smt-work-check-all').click();
    expect(await page.getByRole('alertdialog').innerText()).toContain('「실장 여부 확인」 1줄도 들어 있습니다.');
    await snap(page, 'smt-inspection-check-mount');
    await page.getByRole('alertdialog').getByRole('button', { name: '취소', exact: true }).click();
    await confirmSmtWorkOrder(j.A(), j.orderRowId);
    expect((await moveSmtAssembly(j, 'kitting')).status).toBe(200);
    const work = await smtWorkOrder(j.A(), j.orderRowId);
    const { bom } = await smtInspections(j.A(), j.orderRowId);
    expect(bom.meta).toMatchObject({ status: 'none', writable: true, blockedText: null });
    expect(bom.sheet.rows.length, '작업지시서의 부품 줄(미실장 제외)').toBe(work.lines.filter((line) => line.kind === 'part').length);
    expect(bom.sheet.rows.length).toBeGreaterThan(0);
    expect(bom.auto.inspectedOn, '검사일 = 검수를 마친 날').toBe(today());
    expect(bom.auto.orderNo).toBe(j.odId);
    expect(bom.auto.product).toBe(TITLE);

    await openTab();
    expect(await row('pcba').getByTestId('smt-inspection-open').isDisabled(), 'PCBA 는 아직').toBe(true);
    expect(await rowText('bom', 'smt-inspection-open')).toBe('작성');
    const dialog = await openDialog('bom');
    expect((await dialog.getByTestId('smt-inspection-dialog-status').innerText()).trim()).toBe('작성 전');
    expect((await dialog.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe('미발급 초안');
    // 주문 · 작업지시서에서 채운 칸.
    expect(await dialog.getByTestId('smt-inspect-inspected-on').inputValue()).toBe(today());
    expect(await dialog.getByTestId('smt-inspect-customer').inputValue()).toBe(String(bom.auto.customer));
    expect(await dialog.getByTestId('smt-inspect-order-no').inputValue()).toBe(j.odId);
    expect(await dialog.getByTestId('smt-inspect-product').inputValue()).toBe(TITLE);
    expect((await dialog.getByTestId('smt-inspect-sets').innerText()).trim()).toBe(String(bom.sheet.sets));
    expect(await dialog.getByTestId('smt-inspect-row-received').count()).toBe(bom.sheet.rows.length);
    expect(await dialog.getByTestId('smt-inspection-save').isDisabled(), '고친 것이 없으면 저장할 것도 없다').toBe(true);
    expect(await dialog.getByTestId('smt-inspect-row-check-mount').count(), '적는 동안에는 알린다').toBe(1);
    await snap(page, 'smt-inspection-bom-blank');

    // 발급 전 점검 — 빈 칸을 줄마다 알린다.
    const first = await problems('bom');
    expect(first[0]).toMatch(/^비어 있는 칸: /);
    for (const name of ['BOM Rev.', '자재 검사 판정', '자재 판정', '검사자', '승인자']) expect(first[0]).toContain(name);
    expect(first.some((line) => line.startsWith('실입고 · 확인을 적지 않은 줄이 있습니다'))).toBe(true);
    expect(first).toContain('입고사진을 한 장 이상 붙여 주세요');
    expect((await smtInspections(j.A(), j.orderRowId)).bom.meta.status, '점검에 걸리면 아무것도 남지 않는다').toBe('none');

    // 빈 칸 채우기 — 사급은 실입고가 비어 있다.
    if (await dialog.getByTestId('smt-inspect-fill-received').isEnabled()) {
      await dialog.getByTestId('smt-inspect-fill-received').click();
      await confirm('채우기');
    }
    if (await dialog.getByTestId('smt-inspect-fill-status').isEnabled()) {
      await dialog.getByTestId('smt-inspect-fill-status').click();
      await confirm('채우기');
    }
    const firstRow = dialog.locator('[data-testid="smt-inspect-rows"] tbody tr').first();
    const need = bom.sheet.rows[0]?.needQty ?? 0;
    expect(await firstRow.getByTestId('smt-inspect-row-received').inputValue()).toBe(String(need));
    expect((await firstRow.getByTestId('smt-inspect-row-left').innerText()).trim()).toBe('0');
    expect(await firstRow.getByTestId('smt-inspect-row-status').inputValue()).toBe('ok');
    // 한 줄은 모자라게 — 잔여가 −로 서고, 「적합」으로는 발급할 수 없다.
    await firstRow.getByTestId('smt-inspect-row-received').fill(String(Math.max(0, need - 1)));
    expect((await firstRow.getByTestId('smt-inspect-row-left').innerText()).trim()).toBe('−1');

    await dialog.getByTestId('smt-inspect-bom-rev').fill('Rev.A');
    for (let index = 0; index < 4; index += 1) await pick(dialog, `smt-inspect-result-${String(index)}`, 'ok');
    await pick(dialog, 'smt-inspect-result-4', 'na');
    await pick(dialog, 'smt-inspect-decision', 'pass');
    await dialog.getByTestId('smt-inspect-inspector').fill('김검사');
    await dialog.getByTestId('smt-inspect-approver').fill('박승인');

    // 입고사진 — 올리면 바로 붙고, 적던 칸은 그대로다.
    await dialog.getByTestId('smt-inspect-bom-photo-add').getByTestId('inspect-photo-input').setInputFiles(photo('label-01.png'));
    await dialog.getByTestId('smt-inspect-bom-photo-1').waitFor({ timeout: 30_000 });
    await dialog.getByTestId('smt-inspect-bom-photo-1').locator('img').waitFor({ timeout: 30_000 });
    expect(await dialog.getByTestId('smt-inspect-bom-rev').inputValue(), '적던 칸').toBe('Rev.A');
    await firstRow.getByTestId('smt-inspect-row-photo').fill('1');

    const second = await problems('bom');
    expect(second).toEqual([
      '부족하거나 보류 · 이상인 줄이 있으면 「적합」으로 발급할 수 없습니다 (No. 1)',
      '입고사진마다 No. / P/N · LOT / Date Code · 입고일 / 수량을 적어 주세요(LOT 가 없으면 「미표기」)',
    ]);
    await firstRow.getByTestId('smt-inspect-row-received').fill(String(need + 2));
    expect((await firstRow.getByTestId('smt-inspect-row-left').innerText()).trim()).toBe('2');
    await dialog.getByTestId('smt-inspect-photo-label').fill('No. 1 / 라벨');
    await dialog.getByTestId('smt-inspect-photo-lot').fill('미표기');
    await dialog.getByTestId('smt-inspect-photo-arrival').fill(`${today()} / ${String(need + 2)}`);

    // 임시 저장 → 닫았다 열어도 그대로.
    expect((await dialog.getByTestId('smt-inspection-dirty').innerText()).trim()).toBe('저장하지 않은 내용이 있습니다');
    await dialog.getByTestId('smt-inspection-save').click();
    await dialog.getByTestId('smt-inspection-dirty').waitFor({ state: 'detached', timeout: 30_000 });
    expect((await dialog.getByTestId('smt-inspection-dialog-status').innerText()).trim()).toBe('작성 중');
    await closeDialog('bom');
    await expect.poll(() => rowText('bom', 'smt-inspection-status')).toBe('작성 중');
    expect(await rowText('bom', 'smt-inspection-open')).toBe('이어서 작성');
    const again = await openDialog('bom');
    expect(await again.getByTestId('smt-inspect-bom-rev').inputValue()).toBe('Rev.A');
    expect(await again.locator('[data-testid="smt-inspect-rows"] tbody tr').first().getByTestId('smt-inspect-row-received').inputValue()).toBe(String(need + 2));
    expect(await again.getByTestId('smt-inspect-photo-lot').inputValue()).toBe('미표기');
    expect(await again.getByTestId('smt-inspect-decision').getAttribute('data-value')).toBe('pass');

    // 발급 — 번호가 붙고 글로 굳는다.
    await again.getByTestId('smt-inspection-issue').click();
    await confirm('발급');
    await again.getByTestId('smt-inspection-reopen').waitFor({ timeout: 30_000 });
    expect((await again.getByTestId('smt-inspection-dialog-doc-no').innerText()).trim()).toBe(docNoOf('BQ'));
    expect((await again.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe(docNoOf('BQ'));
    expect(await again.locator('input, select, textarea').count(), '발급본에는 입력칸이 없다').toBe(0);
    expect(await again.getByTestId('smt-inspect-row-check-mount').count(), '고객에게 가는 문서에는 없다').toBe(0);
    expect((await again.getByTestId('smt-inspect-bom-rev').innerText()).trim()).toBe('Rev.A');
    expect((await again.getByTestId('smt-inspect-coc').innerText()).trim()).toBe('미요청');
    const issued = (await smtInspections(j.A(), j.orderRowId)).bom;
    expect(issued.meta).toMatchObject({ status: 'issued', docNo: docNoOf('BQ'), revision: 0, issuedBy: 'e2e-admin' });
    await snap(page, 'smt-inspection-bom-issued');
    const pdf = await printed('smt-inspection-bom');
    expect(pdf.box, 'A4 세로').toEqual([595, 842]);
    expect(pdf.pages, '본문 + 별첨 A').toBeGreaterThanOrEqual(2);
    await closeDialog('bom');
    await expect.poll(() => rowText('bom', 'smt-inspection-status')).toBe('발급됨');
    expect(await rowText('bom', 'smt-inspection-doc-no')).toBe(docNoOf('BQ'));
    expect(await rowText('bom', 'smt-inspection-decision')).toBe('적합');
    expect(await rowText('bom', 'smt-inspection-open')).toBe('보기 · 인쇄');
  }, 300_000);

  step('③ 조립 검사 단계 — PCBA 성적서를 적는다. 지난번 이름 · 전수/표본 · 미리보기 · 임시 저장', async () => {
    const { page } = admin;
    expect((await moveSmtAssembly(j, 'assembling')).status).toBe(200);
    expect((await moveSmtAssembly(j, 'inspecting')).status).toBe(200);
    const { pcba } = await smtInspections(j.A(), j.orderRowId);
    expect(pcba.meta).toMatchObject({ status: 'none', writable: true, blockedText: null });
    expect(pcba.auto.orderNo).toBe(j.odId);
    expect(pcba.auto.product).toBe(TITLE);
    const shipQty = Number(pcba.auto.shipQty);
    expect(shipQty, '출고 수량 = 견적서의 작업 수량').toBeGreaterThan(1);

    await openTab();
    const dialog = await openDialog('pcba');
    expect(await dialog.getByTestId('smt-inspect-ship-qty').inputValue()).toBe(String(shipQty));
    expect(await dialog.getByTestId('smt-inspect-customer').inputValue()).toBe(String(pcba.auto.customer));
    // 검사자 · 승인자 — 이 브라우저에서 마지막으로 발급한 이름.
    expect(await dialog.getByTestId('smt-inspect-inspector').inputValue()).toBe('김검사');
    expect(await dialog.getByTestId('smt-inspect-approver').inputValue()).toBe('박승인');

    const first = await problems('pcba');
    expect(first[0]).toMatch(/^비어 있는 칸: /);
    for (const name of ['Rev. / LOT', '검사 수량', 'PCB 성적서', '외관검사 판정', '특이사항(없으면 「없음」)', '종합 판정']) expect(first[0]).toContain(name);

    // 검사 수량으로 전수 · 표본이 정해진다.
    expect(await dialog.getByTestId('smt-inspect-scope').getAttribute('data-value')).toBe('');
    await dialog.getByTestId('smt-inspect-inspect-qty').fill(String(shipQty + 1));
    expect(await problems('pcba')).toContain('검사 수량이 출고 수량보다 많습니다');
    await dialog.getByTestId('smt-inspect-inspect-qty').fill(String(shipQty - 1));
    expect(await dialog.getByTestId('smt-inspect-scope').getAttribute('data-value')).toBe('sample');
    await dialog.getByTestId('smt-inspect-inspect-qty').fill(String(shipQty));
    expect(await dialog.getByTestId('smt-inspect-scope').getAttribute('data-value')).toBe('all');

    await dialog.getByTestId('smt-inspect-rev-lot').fill('Rev.B / LOT-01');
    if ((await dialog.getByTestId('smt-inspect-side').getAttribute('data-value')) === '') await pick(dialog, 'smt-inspect-side', 'top');
    await pick(dialog, 'smt-inspect-pcb-report', 'missing');
    for (let index = 0; index < 4; index += 1) await pick(dialog, `smt-inspect-result-${String(index)}`, 'ok');
    await pick(dialog, 'smt-inspect-result-4', 'skipped');
    await dialog.getByTestId('smt-inspect-notes').fill('없음');
    await pick(dialog, 'smt-inspect-decision', 'pass');
    expect(await problems('pcba')).toEqual([
      'PCB 성적서가 미수령이면 「적합」으로 발급할 수 없습니다',
      '이상 · 미검사 항목이 있으면 「적합」으로 발급할 수 없습니다',
    ]);
    await pick(dialog, 'smt-inspect-pcb-report', 'na');
    await pick(dialog, 'smt-inspect-result-4', 'ok');

    // 대표 사진 — 설명을 적어야 한다.
    await dialog.getByTestId('smt-inspect-photo-1').getByTestId('inspect-photo-input').setInputFiles(photo('top.png'));
    await dialog.getByTestId('smt-inspect-photo-1').locator('img').waitFor({ timeout: 30_000 });
    expect(await problems('pcba')).toEqual(['붙인 사진의 설명(촬영면 / 보드 번호 또는 부위)을 적어 주세요']);
    await dialog.getByTestId('smt-inspect-photo-caption-1').fill('상면 / 1번 보드');

    // 미리보기 · 인쇄 — 글로 그린 보기로 바뀌고 인쇄를 부른다. [계속 작성]으로 돌아온다.
    await dialog.getByTestId('smt-inspection-print').click();
    await dialog.getByTestId('smt-inspection-edit').waitFor();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
    expect(await dialog.locator('input, select, textarea').count(), '미리보기에는 입력칸이 없다').toBe(0);
    expect((await dialog.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe('미발급 초안');
    expect((await dialog.getByTestId('smt-inspect-rev-lot').innerText()).trim()).toBe('Rev.B / LOT-01');
    await dialog.getByTestId('smt-inspection-edit').click();
    expect(await dialog.getByTestId('smt-inspect-rev-lot').inputValue()).toBe('Rev.B / LOT-01');

    await dialog.getByTestId('smt-inspection-save').click();
    await dialog.getByTestId('smt-inspection-dirty').waitFor({ state: 'detached', timeout: 30_000 });
    await snap(page, 'smt-inspection-pcba-draft');
    await closeDialog('pcba');
    await expect.poll(() => rowText('pcba', 'smt-inspection-status')).toBe('작성 중');
    expect(await page.getByTestId('smt-production-inspection').count(), '보낼 때가 아니면 알리지 않는다').toBe(0);
  }, 300_000);

  step('④ 배송 준비 — 발급하지 않은 성적서를 알리되 막지 않는다. 발급하면 사라진다', async () => {
    const { page } = admin;
    expect((await moveSmtAssembly(j, 'done')).status).toBe(200);
    expect(await smtAssembly(j)).toMatchObject({ stage: 'done', canShip: true });
    expect(await smtQueueBucket(j)).toBe('to_ship');
    await gotoApp(page, `/admin/smt/assembly?tab=delivery&q=${encodeURIComponent(TITLE)}&_t=${String(Date.now())}`);
    const item = page.getByTestId(`smt-queue-${String(j.orderRowId)}`);
    await item.waitFor();
    expect((await item.getByTestId('smt-queue-note').innerText()).trim()).toBe('검사성적서 미발급: PCBA');
    expect((await item.getByTestId('smt-queue-action').innerText()).trim(), '막지 않는다').toBe('배송 처리');
    await snap(page, 'smt-inspection-list-missing');

    await openTab();
    const band = page.getByTestId('smt-production-inspection');
    await band.waitFor();
    expect((await band.innerText()).replace(/\s+/g, ' ')).toContain('검사성적서를 발급하지 않았습니다(PCBA) — 그대로 배송할 수도 있습니다');
    expect(await page.getByTestId('smt-production-ship').count(), '배송 처리 단추는 그대로').toBe(1);
    await snap(page, 'smt-inspection-band');

    const dialog = await openDialog('pcba');
    expect(await dialog.getByTestId('smt-inspect-rev-lot').inputValue()).toBe('Rev.B / LOT-01');
    await dialog.getByTestId('smt-inspection-issue').click();
    await confirm('발급');
    await dialog.getByTestId('smt-inspection-reopen').waitFor({ timeout: 30_000 });
    expect((await dialog.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe(docNoOf('QC'));
    expect(await dialog.getByTestId('smt-inspect-scope').getAttribute('data-value')).toBe('all');
    await closeDialog('pcba');
    await band.waitFor({ state: 'detached', timeout: 15_000 });
    expect(await rowText('pcba', 'smt-inspection-doc-no')).toBe(docNoOf('QC'));
    expect(await rowText('pcba', 'smt-inspection-decision')).toBe('적합');
    await gotoApp(page, `/admin/smt/assembly?tab=delivery&q=${encodeURIComponent(TITLE)}&_t=${String(Date.now())}`);
    await item.waitFor();
    expect(await item.getByTestId('smt-queue-note').count(), '메모가 사라진다').toBe(0);
  });

  step('⑤ 발급본 — [수정]으로 다시 열어 고치고, 다시 발급하면 개정 차수가 오른다. 인쇄는 A4 세로 한 쪽', async () => {
    const { page } = admin;
    await openTab();
    const dialog = await openDialog('pcba');
    // 창이 나타나는 중에 인쇄해도 빈 쪽이 아니다 — 인쇄에서는 나타나는 효과를 끈다.
    await page.emulateMedia({ media: 'print' });
    expect(await dialog.evaluate((host) => { const { opacity, animationName } = getComputedStyle(host.parentElement ?? host); return { opacity, animationName }; })).toEqual({ opacity: '1', animationName: 'none' });
    await page.emulateMedia({ media: 'screen' });
    // 발급본은 그대로는 고칠 수 없다 — 서버도.
    const refused = await tryAddSmtInspectionPhoto(j.A(), j.orderRowId, 'pcba', new Uint8Array(PNG));
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'ISSUED' });
    await dialog.getByTestId('smt-inspection-reopen').click();
    await confirm('수정');
    await dialog.getByTestId('smt-inspection-issue').waitFor({ timeout: 30_000 });
    expect((await dialog.getByTestId('smt-inspection-issue').innerText()).trim()).toBe('다시 발급');
    expect((await dialog.getByTestId('smt-inspection-dialog-status').innerText()).trim()).toBe('작성 중');
    expect((await dialog.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe(`${docNoOf('QC')} · 고치는 중`);
    await dialog.getByTestId('smt-inspect-notes').fill('R12 리워크 후 재검사 — 양호');
    await dialog.getByTestId('smt-inspection-issue').click();
    await confirm('발급');
    await dialog.getByTestId('smt-inspection-reopen').waitFor({ timeout: 30_000 });
    expect((await dialog.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe(`${docNoOf('QC')}-R1`);
    expect((await dialog.getByTestId('smt-inspect-notes').innerText()).trim()).toBe('R12 리워크 후 재검사 — 양호');
    expect((await smtInspections(j.A(), j.orderRowId)).pcba.meta).toMatchObject({ status: 'issued', docNo: docNoOf('QC'), revision: 1 });

    // 인쇄 — 성적서만, A4 세로 한 쪽.
    await dialog.getByTestId('smt-inspection-print').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
    await snap(page, 'smt-inspection-pcba-issued');
    const pdf = await printed('smt-inspection-pcba');
    expect(pdf.box, 'A4 세로').toEqual([595, 842]);
    expect(pdf.pages, '한 쪽').toBe(1);
    await closeDialog('pcba');
    expect(await rowText('pcba', 'smt-inspection-doc-no')).toBe(`${docNoOf('QC')}-R1`);
  });

  step('⑥ 「보류」로 발급하면 사유를 적어야 배송한다 — 서버도 막고, 사유는 생산 이력에 남는다', async () => {
    const { page } = admin;
    await openTab();
    expect(await page.getByTestId('smt-production-held').count(), '모두 적합이면 묻지 않는다').toBe(0);
    const dialog = await openDialog('bom');
    await dialog.getByTestId('smt-inspection-reopen').click();
    await confirm('수정');
    await dialog.getByTestId('smt-inspection-issue').waitFor({ timeout: 30_000 });
    await pick(dialog, 'smt-inspect-decision', 'hold');
    await dialog.getByTestId('smt-inspection-issue').click();
    await confirm('발급');
    await dialog.getByTestId('smt-inspection-reopen').waitFor({ timeout: 30_000 });
    await closeDialog('bom');
    const band = page.getByTestId('smt-production-held');
    await band.waitFor({ timeout: 15_000 });
    expect((await band.innerText()).replace(/\s+/g, ' ')).toContain('검사 판정이 「적합」이 아닙니다(BOM 자재 검사성적서 보류) — 배송하려면 사유를 적어야 합니다');
    expect((await smtAssembly(j)).inspectionHolds).toMatchObject([{ kind: 'bom', decision: 'hold' }]);
    await snap(page, 'smt-inspection-held-band');

    // 화면을 거치지 않아도 사유가 없으면 막는다.
    const refused = await shipSmtOrder(j, INVOICE);
    expect(refused.status).toBe(409);
    expect(refused.json).toMatchObject({ error: 'SMT_INSPECTION_HELD' });
    expect((await smtAssembly(j)).odStatus).toBe('입금');

    // 고치려고 다시 연 동안에도 지난 판정이 남는다.
    expect((await api(j.A(), 'POST', `/api/admin/smt/orders/${String(j.orderRowId)}/inspections/bom/reopen`)).status).toBe(200);
    expect((await smtAssembly(j)).inspectionHolds).toHaveLength(1);
    await gotoApp(page, `/admin/smt/assembly?tab=delivery&q=${encodeURIComponent(TITLE)}&_t=${String(Date.now())}`);
    const item = page.getByTestId(`smt-queue-${String(j.orderRowId)}`);
    await item.waitFor();
    expect((await item.getByTestId('smt-queue-note').innerText()).trim()).toBe('검사 판정: BOM 보류 · 검사성적서 미발급: BOM');
    await openTab();
    const again = await openDialog('bom');
    await again.getByTestId('smt-inspection-issue').click();
    await confirm('발급');
    await again.getByTestId('smt-inspection-reopen').waitFor({ timeout: 30_000 });
    await closeDialog('bom');

    // 화면으로 배송 — 사유를 적기 전에는 보내지 않는다.
    await page.getByTestId('smt-production-ship').click();
    const ship = page.getByRole('dialog');
    await ship.getByTestId('ship-held').waitFor();
    expect((await ship.getByTestId('ship-held').innerText()).trim()).toBe('검사 판정이 「적합」이 아닙니다 — BOM 자재 검사성적서 보류');
    await ship.getByLabel('택배사').fill('CJ대한통운');
    await ship.getByLabel('송장번호').fill(INVOICE);
    await ship.getByRole('button', { name: '배송 처리', exact: true }).click();
    expect((await ship.getByRole('alert').last().innerText()).trim()).toBe('그대로 배송하는 사유를 적어 주세요.');
    await snap(page, 'smt-inspection-held-ship');
    await ship.getByTestId('ship-held-note').fill('부족 1개는 후속 발송 — 고객 동의');
    await ship.getByRole('button', { name: '배송 처리', exact: true }).click();
    await ship.waitFor({ state: 'detached', timeout: 30_000 });
    const shipped = await smtAssembly(j);
    expect(shipped).toMatchObject({ odStatus: '배송', stage: 'done', inspectionHolds: [] });
    expect(shipped.history.at(-1)).toMatchObject({ from: 'done', to: 'done', by: 'e2e-admin', forced: true, shipped: true, note: '부족 1개는 후속 발송 — 고객 동의', shippedHeld: 'BOM 자재 검사성적서 보류' });
    await expect.poll(async () => (await page.getByTestId('smt-production-row-ship').innerText()).replace(/\s+/g, ' ')).toContain('BOM 자재 검사성적서 보류인 채 배송 — 부족 1개는 후속 발송 — 고객 동의');
    await page.getByTestId('smt-production-history-toggle').click();
    expect((await page.getByTestId('smt-production-history').locator('li').first().innerText()).replace(/\s+/g, ' ')).toContain('배송 처리(BOM 자재 검사성적서 보류) — 부족 1개는 후속 발송 — 고객 동의');
    await snap(page, 'smt-inspection-held-shipped');
  }, 300_000);

  step('⑥-2 되돌려 「적합」으로 다시 발급해 보내면 — 지난번 사유는 변경 이력에만 남는다', async () => {
    const { page } = admin;
    expect((await api(j.A(), 'PATCH', `/api/admin/orders/${j.odId}/force-status`, { target: '생산완료', preserveCanceled: true })).status).toBe(200);
    await openTab();
    const dialog = await openDialog('bom');
    await dialog.getByTestId('smt-inspection-reopen').click();
    await confirm('수정');
    await dialog.getByTestId('smt-inspection-issue').waitFor({ timeout: 30_000 });
    await pick(dialog, 'smt-inspect-decision', 'pass');
    await dialog.getByTestId('smt-inspection-issue').click();
    await confirm('발급');
    await dialog.getByTestId('smt-inspection-reopen').waitFor({ timeout: 30_000 });
    await closeDialog('bom');
    expect((await smtAssembly(j)).inspectionHolds).toEqual([]);
    expect((await shipSmtOrder(j, `${INVOICE}2`)).status, '적합이면 사유를 묻지 않는다').toBe(200);
    expect((await smtAssembly(j)).history.filter((event) => event.shipped).map((event) => [event.shippedHeld, event.forced])).toEqual([['BOM 자재 검사성적서 보류', true], [null, false]]);
    await openTab();
    const ship = (await page.getByTestId('smt-production-row-ship').innerText()).replace(/\s+/g, ' ');
    expect(ship).toContain(`${INVOICE}2`);
    expect(ship, '이번 배송에는 사유가 없다').not.toContain('보류');
    await page.getByTestId('smt-production-history-toggle').click();
    const rows = (await page.getByTestId('smt-production-history').locator('li').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim());
    expect(rows[0]).toMatch(/· 배송 처리$/);
    expect(rows[1]).toContain('배송 처리(BOM 자재 검사성적서 보류) — 부족 1개는 후속 발송 — 고객 동의');
    await snap(page, 'smt-inspection-reshipped');
  }, 300_000);

  step('⑦ 배송한 뒤에도 발급본을 볼 수 있다 — 깨진 사진은 알리고, 창을 닫으면 인쇄하지 않는다', async () => {
    await openTab();
    for (const kind of ['pcba', 'bom'] as const) {
      expect(await rowText(kind, 'smt-inspection-status')).toBe('발급됨');
      expect(await rowText(kind, 'smt-inspection-open')).toBe('보기 · 인쇄');
    }
    const dialog = await openDialog('bom');
    expect((await dialog.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe(`${docNoOf('BQ')}-R3`);
    await dialog.getByTestId('smt-inspect-bom-photo-1').locator('img').waitFor({ timeout: 30_000 });
    await closeDialog('bom');

    const { page } = admin;
    const printedTimes = (): Promise<number> => page.evaluate(() => (window as unknown as { __printed: number }).__printed);
    const photos = '**/inspections/bom/photos/*';
    // 200 으로 왔지만 그림이 아니다 — 받은 것으로 치고 넘어가면 사진 없이 인쇄된다.
    await page.route(photos, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: 'broken' }));
    const broken = await openDialog('bom');
    await broken.getByTestId('smt-inspection-print').click();
    const ask = page.getByRole('alertdialog');
    await ask.waitFor();
    expect(await ask.innerText()).toContain('사진 1장을 불러오지 못했거나 파일이 깨져 있습니다');
    await ask.getByRole('button', { name: '취소', exact: true }).click();
    await ask.waitFor({ state: 'detached' });
    expect(await printedTimes()).toBe(0);
    await broken.getByTestId('smt-inspection-print').click();
    await confirm('그대로 인쇄');
    await expect.poll(printedTimes).toBe(1);
    await closeDialog('bom');
    await page.unroute(photos);
    // 사진을 기다리는 동안 닫는다 — 묻지도 인쇄하지도 않는다.
    await page.route(photos, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      await route.continue().catch(() => undefined);
    });
    const slow = await openDialog('bom');
    await slow.getByTestId('smt-inspection-print').click();
    await closeDialog('bom');
    await page.waitForTimeout(2_000);
    expect(await ask.count()).toBe(0);
    expect(await printedTimes()).toBe(1);
    await page.unroute(photos);
    expect(admin.pageErrors).toEqual([]);
  });

  /** 조립만 시킨 의뢰를 배송 준비까지 — 주문에 담은 뒤부터. */
  const toShipReady = async (one: SmtJourney): Promise<void> => {
    expect((await recordSmtSupplied(one, 'pcb', 'received')).status).toBe(200);
    expect((await recordSmtSupplied(one, 'stencil', 'waived', '보유 메탈마스크 재사용')).status).toBe(200);
    expect((await recordSmtSupplied(one, 'parts', 'received')).status).toBe(200);
    await confirmSmtWorkOrder(one.A(), one.orderRowId);
    for (const stage of ['kitting', 'assembling', 'inspecting', 'done']) expect((await moveSmtAssembly(one, stage)).status, stage).toBe(200);
  };

  step('⑧ 부품 줄이 없는 의뢰 — BOM 성적서는 「해당 없음」, 알리는 것은 PCBA 뿐이다', async () => {
    const { page } = admin;
    const title = `${TITLE}-줄없음`;
    bare = await openSmtJourney({ tag: RUN_TAG, key: 'BARE', title, processes: ['smt'] });
    await receiveSmtQuote(bare, (envelope) => {
      partLines(envelope).length = 0;
    });
    await confirmSmtReview(bare);
    await orderSmtByFixture(bare, BUYER);
    await toShipReady(bare);
    expect((await smtInspections(bare.A(), bare.orderRowId)).bom.meta).toMatchObject({ applicable: false, writable: false });

    await gotoApp(page, `/admin/smt/assembly?tab=delivery&q=${encodeURIComponent(title)}&_t=${String(Date.now())}`);
    const item = page.getByTestId(`smt-queue-${String(bare.orderRowId)}`);
    await item.waitFor();
    expect((await item.getByTestId('smt-queue-note').innerText()).trim()).toBe('검사성적서 미발급: PCBA');
    await gotoApp(page, `/admin/smt/quotes/${String(bare.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/assembly?tab=delivery')}&_t=${String(Date.now())}`);
    await row('bom').waitFor();
    expect(await rowText('bom', 'smt-inspection-status')).toBe('해당 없음');
    expect(await rowText('bom', 'smt-inspection-blocked')).toBe('견적서에 부품 줄이 없어 적을 것이 없습니다');
    expect(await row('bom').getByTestId('smt-inspection-open').isDisabled()).toBe(true);
    expect((await page.getByTestId('smt-production-inspection').innerText()).replace(/\s+/g, ' ')).toContain('검사성적서를 발급하지 않았습니다(PCBA)');
    await snap(page, 'smt-inspection-no-parts');
    // 12-22 전에 적어 둔 초안이 있으면 — 볼 수만 있다. 단추가 「이어서 작성」이라고 말하지 않는다.
    await getPrisma().spSmtInspection.create({ data: { orderRefId: bare.orderRowId, kind: 'bom', status: 'draft', input: {}, updatedBy: 'e2e-admin' } });
    await page.reload();
    await expect.poll(() => rowText('bom', 'smt-inspection-open')).toBe('초안 보기');
    expect(await rowText('bom', 'smt-inspection-blocked')).toBe('견적서에 부품 줄이 없어 적을 것이 없습니다');
    const draft = await openDialog('bom');
    expect(await draft.getByTestId('smt-inspection-save').count(), '볼 수만 있다').toBe(0);
    await closeDialog('bom');
    expect((await shipSmtOrder(bare, `${INVOICE}B`)).status, '발급하지 않아도 배송된다').toBe(200);
    expect(admin.pageErrors).toEqual([]);
  });

  step('⑨ 한 주문의 다른 의뢰가 부적합 — 띠에서 그 의뢰로 건너간다', async () => {
    const { page } = admin;
    for (const key of ['HOST', 'MATE']) {
      const one = await openSmtJourney({ tag: RUN_TAG, key, title: `${TITLE}-${key}`, processes: ['smt'] });
      pair.push(one);
      await receiveSmtQuote(one);
      await confirmSmtReview(one);
      const [first] = pair;
      if (first === undefined || first === one) await orderSmtByFixture(one, BUYER);
      else await orderSmtInto(one, first);
    }
    const [host, mate] = pair as [SmtJourney, SmtJourney];
    await toShipReady(host);
    await toShipReady(mate);
    const issued = await api(mate.A(), 'POST', `/api/admin/smt/orders/${String(mate.orderRowId)}/inspections/pcba/issue`, {
      inspectedOn: today(), customer: 'E2E', orderNo: host.odId, product: mate.title, revLot: 'A / 1', shipQty: 5, inspectQty: 5, side: 'top', pcbReport: 'na', pcbLot: '',
      results: ['ok', 'bad', 'ok', 'ok', 'ok'], notes: '브리지', decision: 'fail', inspector: '김검사', approver: '박승인', photos: [],
    });
    expect(issued.status, JSON.stringify(issued.json).slice(0, 200)).toBe(200);
    await gotoApp(page, `/admin/smt/quotes/${String(host.quoteRowId)}?returnTo=${encodeURIComponent('/admin/smt/assembly?tab=delivery')}&_t=${String(Date.now())}`);
    const band = page.getByTestId('smt-production-held');
    await band.waitFor();
    expect((await band.innerText()).replace(/\s+/g, ' ')).toContain(`(「${mate.title}」 PCBA 검사성적서 부적합)`);
    expect(await band.getByTestId('smt-production-held-open').count(), '이 의뢰의 성적서가 아니다').toBe(0);
    await snap(page, 'smt-inspection-held-mate');
    await band.getByTestId('smt-production-held-mate').click();
    await page.waitForURL((url) => url.pathname.endsWith(`/admin/smt/quotes/${String(mate.quoteRowId)}`));
    await expect.poll(() => rowText('pcba', 'smt-inspection-decision')).toBe('부적합');
    expect(await band.getByTestId('smt-production-held-open').count()).toBe(1);
    // 사유를 적고 보내면 두 의뢰 모두에 배송이 남고, 사유는 걸린 의뢰에만 있다.
    const sent = await api(host.A(), 'PATCH', `/api/admin/orders/${host.odId}/force-status`, {
      target: '배송', inspectionNote: '재작업분은 따로 보냄', preserveCanceled: true, delivery: { method: 'pickup', deliveryCompany: '', invoiceNo: '', invoiceTime: `${today()} 10:00:00` },
    });
    expect(sent.status, JSON.stringify(sent.json).slice(0, 200)).toBe(200);
    expect((await smtAssembly(host)).history.at(-1)).toMatchObject({ shipped: true, shippedHeld: null, note: null });
    expect((await smtAssembly(mate)).history.at(-1)).toMatchObject({ shipped: true, shippedHeld: 'PCBA 검사성적서 부적합', note: '재작업분은 따로 보냄' });
    expect(admin.pageErrors).toEqual([]);
  }, 300_000);
});
