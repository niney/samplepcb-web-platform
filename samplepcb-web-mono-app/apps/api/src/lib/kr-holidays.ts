// 한국 공휴일·영업일 계산 — 「관공서의 공휴일에 관한 규정」을 식으로 옮긴 것.
// 해마다 표를 갈아끼우지 않도록 계산한다. 음력은 Node 에 든 단기력(dangi) 달력을 쓴다.
// 임시공휴일·선거일처럼 그때그때 정해지는 날만 EXTRA_HOLIDAYS 에 손으로 적는다.
//
// 날짜는 모두 'YYYY-MM-DD' 문자열로 다룬다(서버 시간대와 무관하게).

/** 식으로 나오지 않는 공휴일 — 정부가 정하면 여기에 한 줄 더한다. */
const EXTRA_HOLIDAYS: readonly string[] = [
  '2028-04-12', // 제23대 국회의원 선거일(공직선거법 — 임기 만료 50일 전부터 첫 수요일)
];

/** 대체공휴일이 붙는 조건. both=토·일, sunday=일요일만(설·추석 연휴), none=없음 */
type Substitute = 'both' | 'sunday' | 'none';

const FIXED: readonly (readonly [monthDay: string, substitute: Substitute])[] = [
  ['01-01', 'none'],
  ['03-01', 'both'],
  ['05-01', 'both'], // 노동절
  ['05-05', 'both'],
  ['06-06', 'none'],
  ['07-17', 'both'], // 제헌절
  ['08-15', 'both'],
  ['10-03', 'both'],
  ['10-09', 'both'],
  ['12-25', 'both'],
];

const DAY_MS = 24 * 3600 * 1000;
const toTime = (ymd: string): number => Date.parse(`${ymd}T00:00:00Z`);
export const addDays = (ymd: string, days: number): string =>
  new Date(toTime(ymd) + days * DAY_MS).toISOString().slice(0, 10);
/** 0=일 … 6=토 */
const weekday = (ymd: string): number => new Date(toTime(ymd)).getUTCDay();

const lunarFormat = new Intl.DateTimeFormat('en-u-ca-dangi', {
  timeZone: 'UTC',
  month: 'numeric',
  day: 'numeric',
});
/** 음력 'M/D'. 윤달은 '5bis/3' 처럼 나와 명절 날짜와 겹치지 않는다. */
const lunarMonthDay = (ymd: string): string => lunarFormat.format(new Date(toTime(ymd)));

const buildYear = (year: number): ReadonlySet<string> => {
  // 연휴(설·추석)는 사흘을 한 덩어리로 다룬다 — 대체공휴일이 연휴 마지막 날 뒤에 붙는다.
  const groups: { days: string[]; substitute: Substitute }[] = FIXED.map(([md, substitute]) => ({
    days: [`${String(year)}-${md}`],
    substitute,
  }));
  for (let day = `${String(year)}-01-01`; day.startsWith(String(year)); day = addDays(day, 1)) {
    const lunar = lunarMonthDay(day);
    if (lunar === '4/8') groups.push({ days: [day], substitute: 'both' });
    if (lunar === '1/1' || lunar === '8/15') {
      groups.push({ days: [addDays(day, -1), day, addDays(day, 1)], substitute: 'sunday' });
    }
  }
  groups.sort((a, b) => (a.days[0] ?? '').localeCompare(b.days[0] ?? ''));

  const holidays = new Set(groups.flatMap((g) => g.days));
  for (const day of EXTRA_HOLIDAYS) if (day.startsWith(String(year))) holidays.add(day);

  const taken = new Set<string>();
  for (const { days, substitute } of groups) {
    // 이미 다른 공휴일이 차지한 날과 겹쳐도 하루를 잃는다(나중 것만 센다 — 두 번 세지 않게).
    const lost = days.some((day) => {
      if (taken.has(day)) return true;
      const w = weekday(day);
      return w === 0 || (w === 6 && substitute === 'both');
    });
    for (const day of days) taken.add(day);
    if (substitute === 'none' || !lost) continue;
    let next = addDays(days[days.length - 1] ?? '', 1);
    while (weekday(next) === 0 || weekday(next) === 6 || holidays.has(next)) next = addDays(next, 1);
    holidays.add(next);
  }
  return holidays;
};

const cache = new Map<number, ReadonlySet<string>>();
/** 그해 공휴일(대체공휴일 포함). 토·일 자체는 들어 있지 않다. */
export const krHolidays = (year: number): ReadonlySet<string> => {
  const cached = cache.get(year);
  if (cached !== undefined) return cached;
  const built = buildYear(year);
  cache.set(year, built);
  return built;
};

export const isKrBusinessDay = (ymd: string): boolean => {
  const w = weekday(ymd);
  return w !== 0 && w !== 6 && !krHolidays(Number(ymd.slice(0, 4))).has(ymd);
};

/** 그날을 빼고 다음 영업일. */
export const nextKrBusinessDay = (ymd: string): string => {
  let next = addDays(ymd, 1);
  while (!isKrBusinessDay(next)) next = addDays(next, 1);
  return next;
};
