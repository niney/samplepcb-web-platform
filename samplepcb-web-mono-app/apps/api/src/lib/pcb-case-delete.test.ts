import { describe, expect, it, vi } from 'vitest';
import type { OrderInfo } from './g5-db';

// PCB Case 영구 삭제의 판정 — 무엇이 막는가. DB 는 쓰지 않는다(순수 함수).
vi.mock('./prisma', () => ({ prisma: {} }));
const { judgePcbCaseDelete, remainingBlockers } = await import('./pcb-case-delete');

const track = { rfqs: 0, pos: 0, shipments: 0, attachments: 0, sentRfqs: 0 };
const judge = (over: Partial<Parameters<typeof judgePcbCaseDelete>[0]> = {}) =>
  judgePcbCaseDelete({ spec: { specJson: {} }, cartState: 'none', order: null, track, unselectedSiblingCount: 0, smtOrderPaid: false, ...over });

describe('PCB Case 삭제 판정', () => {
  it('주문 · 협력 기록이 없으면 막지 않는다', () => {
    expect(judge()).toMatchObject({ blockReasons: [], deletesOrder: false, removesCartRow: false });
  });

  it('결제된 주문 · 발주 · 선적은 막는다', () => {
    const paid = { isPaid: true } as OrderInfo;
    expect(judge({ cartState: 'ordered', order: paid, track: { ...track, pos: 1, shipments: 1 } }).blockReasons).toEqual(['PAID_ORDER', 'PO_ISSUED', 'SHIPMENT_EXISTS']);
  });

  it('결제된 SMT 의뢰의 파트 — 자기 주문이 없어도 결제된 주문으로 막고, 상위 주문을 지우는 일로 보지 않는다(§20)', () => {
    const judged = judge({ smtOrderPaid: true });
    expect(judged).toMatchObject({ blockReasons: ['PAID_ORDER'], deletesOrder: false, removesCartRow: false });
    // 강제 삭제는 전처럼 관리자의 선택이다.
    expect(remainingBlockers(judged.blockReasons, false)).toEqual(['PAID_ORDER']);
    expect(remainingBlockers(judged.blockReasons, true)).toEqual([]);
  });
});
