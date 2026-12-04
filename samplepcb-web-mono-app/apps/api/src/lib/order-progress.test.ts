import type { CustomerOrderProgressItemType } from '@sp/api-contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// 트랙 공용 주문 진행 — 세 트랙(PCB · BOM · SMT)의 파생을 한 목록으로. 트랙별 판정은 각자의 시험이 본다.
const { pcb, bom, smt } = vi.hoisted(() => ({ pcb: vi.fn(), bom: vi.fn(), smt: vi.fn() }));
vi.mock('./pcb-customer-progress', () => ({ listPcbProgressForLines: pcb }));
vi.mock('./bom-customer-progress', () => ({ listBomProgressForLines: bom }));
vi.mock('./smartsmt-assembly', () => ({ listSmtProgressForLines: smt }));
vi.mock('./g5-db', () => ({ getCartRowByCtId: vi.fn(), getOrderRow: vi.fn() }));

const { listOrderProgressForLines, slowestOrderProgress } = await import('./order-progress');

const item = (track: 'bom' | 'smt', stage: CustomerOrderProgressItemType['stage'], ctId: number): CustomerOrderProgressItemType => ({
  track,
  refId: String(ctId),
  ctId,
  projectName: 'p',
  reorderRound: 0,
  stage,
  label: stage,
  shortLabel: stage,
  partial: false,
  coordFile: null,
});
const LINES = [{ ctId: 501, ctStatus: '입금' }];

beforeEach(() => {
  vi.clearAllMocks();
  pcb.mockResolvedValue([]);
  bom.mockResolvedValue([]);
  smt.mockResolvedValue([]);
});

describe('트랙 공용 주문 진행', () => {
  it('세 트랙을 같은 줄 · 같은 주인으로 묻고 한 목록으로 돌려준다', async () => {
    pcb.mockResolvedValue([{ specId: 21, ctId: 400, projectName: 'board', reorderRound: 0, stage: 'producing', label: '생산 진행 중', shortLabel: '생산 중', coordFile: null }]);
    bom.mockResolvedValue([item('bom', 'procuring', 450)]);
    smt.mockResolvedValue([item('smt', 'smt_materials', 501)]);
    const items = await listOrderProgressForLines(LINES, 'hong123', '입금');
    expect(items.map((entry) => [entry.track, entry.stage, entry.refId])).toEqual([
      ['pcb', 'producing', '21'],
      ['bom', 'procuring', '450'],
      ['smt', 'smt_materials', '501'],
    ]);
    for (const lister of [pcb, bom, smt]) expect(lister).toHaveBeenCalledWith(LINES, 'hong123');
  });

  it("미입금('주문')이면 발주 전 조달 준비와 SMT 진행은 싣지 않는다 — 돈이 먼저다", async () => {
    bom.mockResolvedValue([item('bom', 'procure_pending', 450), item('bom', 'procuring', 451)]);
    smt.mockResolvedValue([item('smt', 'smt_materials', 501)]);
    const items = await listOrderProgressForLines(LINES, 'hong123', '주문');
    expect(items.map((entry) => entry.stage)).toEqual(['procuring']);
    // 상태를 모르면(관리자 드로어) 그대로 싣는다.
    expect((await listOrderProgressForLines(LINES, null)).map((entry) => entry.stage)).toEqual(['procure_pending', 'procuring', 'smt_materials']);
  });

  it('가장 느린 줄 — SMT 단계도 순서표에 있다', () => {
    expect(slowestOrderProgress([])).toBeNull();
    expect(
      slowestOrderProgress([item('smt', 'smt_assembled', 1), item('smt', 'smt_materials_ready', 2), item('smt', 'smt_inspecting', 3)])?.stage,
    ).toBe('smt_materials_ready');
    expect(slowestOrderProgress([item('smt', 'smt_assembling', 1), item('smt', 'smt_materials', 2)])?.stage).toBe('smt_materials');
  });
});
