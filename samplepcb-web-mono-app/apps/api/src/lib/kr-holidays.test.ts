import { describe, expect, it } from 'vitest';
import { isKrBusinessDay, krHolidays, nextKrBusinessDay } from './kr-holidays';

const list = (year: number): string[] => [...krHolidays(year)].sort().map((d) => d.slice(5));

describe('krHolidays — 실제 달력과 대조', () => {
  it('2027년(대체공휴일 일곱 번, 현충일은 대체 없음)', () => {
    expect(list(2027)).toEqual([
      '01-01', '02-06', '02-07', '02-08', '02-09', '03-01', '05-01', '05-03', '05-05', '05-13',
      '06-06', '07-17', '07-19', '08-15', '08-16', '09-14', '09-15', '09-16', '10-03', '10-04',
      '10-09', '10-11', '12-25', '12-27',
    ]);
  });

  it('2025년 — 어린이날과 부처님오신날이 겹치면 하루만 더 쉰다', () => {
    expect(krHolidays(2025).has('2025-05-06')).toBe(true);
    expect(krHolidays(2025).has('2025-05-07')).toBe(false);
    expect(krHolidays(2025).has('2025-10-08')).toBe(true); // 추석 연휴 첫날이 일요일
  });

  it('2026년 — 추석 연휴의 토요일은 대체공휴일이 없다', () => {
    expect(krHolidays(2026).has('2026-09-26')).toBe(true);
    expect(krHolidays(2026).has('2026-09-28')).toBe(false);
  });

  it('2028년 — 추석과 개천절이 겹치면 연휴 뒤로 하루, 선거일은 따로 적은 날', () => {
    expect(krHolidays(2028).has('2028-10-05')).toBe(true);
    expect(krHolidays(2028).has('2028-10-06')).toBe(false);
    expect(krHolidays(2028).has('2028-04-12')).toBe(true);
  });
});

describe('영업일', () => {
  it('주말·공휴일을 건너뛴다', () => {
    expect(isKrBusinessDay('2027-01-04')).toBe(true);
    expect(isKrBusinessDay('2027-01-02')).toBe(false);
    expect(nextKrBusinessDay('2027-02-05')).toBe('2027-02-10'); // 설 연휴 + 대체공휴일
    expect(nextKrBusinessDay('2027-12-31')).toBe('2028-01-03'); // 해를 넘긴다
  });
});
