// SMT 검사성적서 — 「생산·납품」 탭에서 두 장을 적고 · 발급하고 · 인쇄한다 (docs/SMARTSMT_INTEGRATION.md §26)
//
// 조립만 시킨 의뢰 하나(자재를 전부 고객이 보낸다)로 본다.
//   ① 자재 검수 단계 — 두 장 모두 아직 적을 수 없다. 단추가 막혀 있고 서버도 거절한다
//   ② 검수를 마치면 BOM 성적서를 적는다 — 주문 · 작업지시서에서 채운 칸, 발급 전 점검, 빈 칸 채우기, 입고사진, 임시 저장 → 발급(번호)
//   ③ 조립 검사 단계 — PCBA 성적서를 적는다. 검사자 · 승인자는 지난번 이름이 채워져 있고, 검사 수량으로 전수 · 표본이 정해진다. 임시 저장
//   ④ 배송 준비 — 발급하지 않은 성적서를 알리되 막지 않는다(상세의 띠 · 목록의 메모). 발급하면 사라진다
//   ⑤ 발급본 — 고치려면 [수정]으로 다시 열고, 다시 발급하면 개정 차수가 오른다. 인쇄는 성적서만 A4 세로 한 쪽
//   ⑥ 배송한 뒤에도 발급본을 볼 수 있다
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

describe.skipIf(!RUN)('SMT 검사성적서 — 작성 · 발급 · 개정 · 인쇄', () => {
  let j: SmtJourney;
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
    await receiveSmtQuote(j);
    await confirmSmtReview(j);
    await orderSmtByFixture(j, BUYER);
    expect((await recordSmtSupplied(j, 'pcb', 'received')).status).toBe(200);
    expect((await recordSmtSupplied(j, 'stencil', 'waived', '보유 메탈마스크 재사용')).status).toBe(200);
    expect((await recordSmtSupplied(j, 'parts', 'received')).status).toBe(200);
  }, 180_000);

  afterAll(async () => {
    try {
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
    expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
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
    expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed)).toBe(1);
    await snap(page, 'smt-inspection-pcba-issued');
    const pdf = await printed('smt-inspection-pcba');
    expect(pdf.box, 'A4 세로').toEqual([595, 842]);
    expect(pdf.pages, '한 쪽').toBe(1);
    await closeDialog('pcba');
    expect(await rowText('pcba', 'smt-inspection-doc-no')).toBe(`${docNoOf('QC')}-R1`);
  });

  step('⑥ 배송한 뒤에도 발급본을 볼 수 있다', async () => {
    expect((await shipSmtOrder(j, INVOICE)).status).toBe(200);
    await openTab();
    for (const kind of ['pcba', 'bom'] as const) {
      expect(await rowText(kind, 'smt-inspection-status')).toBe('발급됨');
      expect(await rowText(kind, 'smt-inspection-open')).toBe('보기 · 인쇄');
    }
    const dialog = await openDialog('bom');
    expect((await dialog.getByTestId('smt-inspect-doc-no').innerText()).trim()).toBe(docNoOf('BQ'));
    await dialog.getByTestId('smt-inspect-bom-photo-1').locator('img').waitFor({ timeout: 30_000 });
    await closeDialog('bom');
    expect(admin.pageErrors).toEqual([]);
  });
});
