import { describe, expect, it } from 'vitest';
import { smartsmtEnvelopeVersion, smartsmtLineNcRefs, smartsmtNcOverrides, smartsmtPartsQtyMismatch, smartsmtPcbLeadTime, smartsmtProcessesOf, smartsmtQuoteSets, unreadSmartsmtDnpMarks } from '@sp/api-contract';

// 견적서의 부품 줄 읽기 — 계약의 판정(docs/SMARTSMT_INTEGRATION.md §29). 모양은 12-24 실측(판 19 #165 · #175, 판 18 #159)을 줄인 것이다.

describe('미실장 자리', () => {
  const line = { refs: ['R1', 'R2', 'R5'], mount: 'SMT' };
  it('판 19 는 nc_refs, 그 앞은 고객이 바꾼 자리 — 줄이 통째로 NC 면 전부', () => {
    expect(smartsmtLineNcRefs({ ...line, nc_refs: ['R5'] }, {})).toEqual(['R5']);
    expect(smartsmtLineNcRefs({ ...line, nc_refs: [] }, { R5: true })).toEqual([]);
    expect(smartsmtLineNcRefs(line, { R5: true, R1: false })).toEqual(['R5']);
    expect(smartsmtLineNcRefs({ ...line, mount: 'NC' }, {})).toEqual(['R1', 'R2', 'R5']);
    expect(smartsmtLineNcRefs({ mount: 'NC' }, {})).toEqual([]);
  });
  it('고객이 바꾼 자리는 header.user_edits 에서 읽는다 — 없거나 모양이 다르면 빈 것', () => {
    expect(smartsmtNcOverrides({ header: { user_edits: { nc_overrides: { U20: true } } } })).toEqual({ U20: true });
    expect(smartsmtNcOverrides(null)).toEqual({});
    expect(smartsmtNcOverrides({ header: { user_edits: { nc_overrides: ['U20'] } } })).toEqual({});
  });
});

describe('부품 블록의 세트 수', () => {
  const envelope = (block: Record<string, unknown>) => ({
    header: { quantities: { total_set_qty: 101 } },
    quote: { integrated: { blocks: [{ block: 'PCB', included: true, reason: 'QTY_MISMATCH' }, { block: 'PARTS', included: true, source_qty: 6, detail: {}, ...block }] } },
  });
  it('QTY_MISMATCH 면 두 세트 수를 준다 — 적힌 값이 없으면 머리와 블록에서 읽는다', () => {
    expect(smartsmtPartsQtyMismatch(envelope({ reason: 'QTY_MISMATCH', detail: { qty_mismatch: { assembled_qty: 101, source_qty: 6 } } }))).toEqual({ assembled: 101, source: 6 });
    expect(smartsmtPartsQtyMismatch(envelope({ reason: 'QTY_MISMATCH' }))).toEqual({ assembled: 101, source: 6 });
  });
  it('막지 않는 것 — 몇 줄의 수량만 확인하지 못했다(QTY_UNVERIFIED) · 부품을 사지 않는다 · 까닭이 없다', () => {
    expect(smartsmtPartsQtyMismatch(envelope({ reason: 'QTY_UNVERIFIED', source_qty: 101, detail: { unscaled_refs: ['FB65'] } }))).toBeNull();
    expect(smartsmtPartsQtyMismatch(envelope({ included: false, reason: 'NOT_ORDERED' }))).toBeNull();
    expect(smartsmtPartsQtyMismatch(envelope({ reason: null }))).toBeNull();
    expect(smartsmtPartsQtyMismatch(null)).toBeNull();
  });
});

describe('시킨 공정 (§33.4)', () => {
  const of = (processes: unknown) => smartsmtProcessesOf({ header: { processes } });
  it('적힌 공정 — 칸이 없거나 빈 목록이면 네 공정 모두(null)', () => {
    expect(of(['pcb', 'smt'])).toEqual(['pcb', 'smt']);
    expect(of(['smt', 3, ''])).toEqual(['smt']);
    for (const told of [null, undefined, [], [''], 'smt']) expect(of(told), JSON.stringify(told)).toBeNull();
    expect(smartsmtProcessesOf(null)).toBeNull();
  });
});

describe('PCB 제작기간 (§31)', () => {
  const of = (told: unknown) => smartsmtPcbLeadTime({ header: { pcb_lead_time: told } });
  it('고객이 고른 날짜와 급행 여부 — 오지 않았거나 읽을 수 없으면 null', () => {
    expect(of({ days: 3, urgent: true })).toEqual({ days: 3, urgent: true });
    expect(of({ days: 8, urgent: false })).toEqual({ days: 8, urgent: false });
    expect(of({ days: 8 })).toEqual({ days: 8, urgent: false });
    for (const told of [null, undefined, {}, { days: 0, urgent: true }, { days: '3', urgent: true }, 3]) expect(of(told), JSON.stringify(told)).toBeNull();
    expect(smartsmtPcbLeadTime(null)).toBeNull();
  });
});

describe('견적의 세트 수 (§29.4)', () => {
  it('quote.quantity, 없으면 머리의 총 세트 수 — SMT 작업비를 셈하지 못한 견적서에는 앞의 칸이 없다', () => {
    const header = { quantities: { make_set_qty: 5, spare_set_qty: 1, total_set_qty: 6 } };
    expect(smartsmtQuoteSets({ header, quote: { quantity: 101 } })).toBe(101);
    expect(smartsmtQuoteSets({ header, quote: { quote_status: 'REVIEW_REQUIRED' } })).toBe(6);
    expect(smartsmtQuoteSets({ header, quote: { quantity: 0 } })).toBe(6);
    expect([smartsmtQuoteSets({ quote: {} }), smartsmtQuoteSets(null), smartsmtQuoteSets({ quote: { quantity: '6' } }), smartsmtQuoteSets({ quote: { quantity: 1.5 } })]).toEqual([null, null, null, null]);
  });
});

describe('DNP 칸의 글', () => {
  it('판 19 부터 NC · N.C · DNP · DNF · DNI 는 미실장으로 온다 — 남는 것만 준다. 그 앞은 모두 부품으로 셌다', () => {
    const marks = ['1', 'DNF', 'DNP', 'X', 'dnp', 'N.C'];
    expect(unreadSmartsmtDnpMarks(marks, 19)).toEqual(['1', 'X']);
    expect(unreadSmartsmtDnpMarks(marks, 18)).toEqual(marks);
  });
  it('판 번호 — 글자 · 수 모두 읽고, 모르면 0', () => {
    expect([smartsmtEnvelopeVersion({ envelope_version: '19' }), smartsmtEnvelopeVersion({ envelope_version: 18 }), smartsmtEnvelopeVersion({}), smartsmtEnvelopeVersion({ envelope_version: 'x' })]).toEqual([19, 18, 0, 0]);
  });
});
