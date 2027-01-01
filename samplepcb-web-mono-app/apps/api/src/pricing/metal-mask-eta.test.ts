import { describe, expect, it } from 'vitest';
import { BUNDLED_PRICING, calculateQuote } from './engine';
import { displayEta, metalMaskArrivalDate, metalMaskShipDate } from './metal-mask-eta';

const kst = (text: string): Date => new Date(`${text}+09:00`);

describe('메탈마스크 출고예정일 — 오후 1시 이전 당일, 그 뒤는 다음 영업일', () => {
  it.each([
    ['평일 오전', '2027-01-05T09:00:00', '2027.01.05', '2027.01.06'],
    ['마감 1초 전', '2027-01-05T12:59:59', '2027.01.05', '2027.01.06'],
    ['마감 정각', '2027-01-05T13:00:00', '2027.01.06', '2027.01.07'],
    ['한국 자정 직후(UTC 로는 전날)', '2027-01-05T00:10:00', '2027.01.05', '2027.01.06'],
    ['금요일 오전 → 도착은 월요일', '2027-01-08T10:00:00', '2027.01.08', '2027.01.11'],
    ['금요일 오후', '2027-01-08T15:00:00', '2027.01.11', '2027.01.12'],
    ['토요일', '2027-01-09T10:00:00', '2027.01.11', '2027.01.12'],
    ['공휴일(새해 첫날)', '2027-01-01T10:00:00', '2027.01.04', '2027.01.05'],
    ['설 연휴 앞 금요일 오후', '2027-02-05T14:00:00', '2027.02.10', '2027.02.11'],
  ])('%s', (_name, at, ship, arrival) => {
    expect(metalMaskShipDate(kst(at))).toBe(ship);
    expect(metalMaskArrivalDate(kst(at))).toBe(arrival);
  });

  it('가격표에 고정 문구가 있으면 그것을 쓴다', () => {
    const r = calculateQuote(
      { category: 'metalMask', orderCategory: 'sample', qty: 1, spec: { size: '300x400' } },
      { ...BUNDLED_PRICING, data: { ...BUNDLED_PRICING.data, eta: '별도 안내' } },
    );
    expect(r.eta).toBe('별도 안내');
    expect(r.arrival).toBeUndefined();
  });
});

describe('displayEta — 저장된 날을 보여 줄 날로', () => {
  const saved = { category: 'metalMask', quoteStatus: 'priced', eta: '2027.01.05' };
  const later = kst('2027-01-12T10:00:00');

  it('아직 주문하지 않은 메탈마스크는 지금 기준으로 다시 낸다', () => {
    expect(displayEta(saved, later)).toBe('2027.01.12');
    expect(displayEta({ ...saved, quoteStatus: 'quoted' }, later)).toBe('2027.01.12');
  });
  it('가격이 정해지지 않은 건은 날짜를 내지 않는다', () => {
    expect(displayEta({ ...saved, quoteStatus: 'rfq' }, later)).toBeNull();
  });
  it('다른 품목·빈 값·고정 문구는 그대로', () => {
    expect(displayEta({ ...saved, category: 'standard' }, later)).toBe('2027.01.05');
    expect(displayEta({ ...saved, eta: null }, later)).toBeNull();
    expect(displayEta({ ...saved, eta: '별도 안내' }, later)).toBe('별도 안내');
  });
});
