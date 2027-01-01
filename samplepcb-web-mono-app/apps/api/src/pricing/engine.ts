// 레거시 가격 엔진 이식 (samplepcb_php/lib/pcb_price*.lib.php → TS).
// 원본과의 계산 일치는 engine.test.ts 의 "PHP 골든 값"(레거시 코드를 직접 실행해 얻은
// 기대값)으로 검증한다. 동작이 이상해 보여도 레거시와 다르게 "고치지" 말 것 —
// 충실 이식이 원칙이고, 개선은 골든 테스트를 깨는 별도 결정으로 진행한다.
//
// 레거시와 의도적으로 다른 점(단순화):
// - 파트너 할인(setDiscountPartner): 그누보드 세션 의존 → 미이식 (추후 JWT 클레임 기반)
// - 메탈마스크 eta: 레거시(주문 나흘 뒤)와 달리 당일 출고 기준(metal-mask-eta.ts, 2027-01-01 결정)
import { metalMaskArrivalDate, metalMaskShipDate } from './metal-mask-eta';
import pricingDataJson from './pricing-data.json';

// ── 가격표(pricing-data.json) ───────────────────────────────────────────────
// 라이브 gerber_api/pricing_data.json 스냅샷. scripts/sync-pricing-data.ts 로 동기화하며,
// 정규화는 단 한 건: 사어(死語) diffDesign 표 삭제(레거시 어디서도 읽지 않음 —
// 가격 lib 가 실제 읽는 표는 differentDesign. docs 의 키 지도 참고).
interface RangeBracket {
  gt?: string;
  lt?: string;
  layers?: string;
  days?: string;
  marginRate?: string;
}
interface MenuPricing {
  name: string;
  rate: string;
  ttCostPercent: string;
  duty: string;
  setPrice: RangeBracket[];
  buildTime?: RangeBracket[];
  [option: string]: unknown;
}
export interface PricingData {
  menus: MenuPricing[];
  transferCost: Record<string, string>;
  eta?: string;
}

const pricingData = pricingDataJson as unknown as PricingData;

// 가격표 버전 — 번들 스냅샷의 캡처일. 표를 갈아끼우면 올린다(sp_quote.priceVersion).
export const PRICE_VERSION = 'live-2026-07-03';

/** 계산에 쓸 가격표와 그 출처 표기 — version 이 sp_quote.priceVersion 에 남는다. */
export interface PricingSource {
  data: PricingData;
  version: string;
}

/** 번들 스냅샷 — 라이브 가격표(live-pricing.ts) 조회 실패 시 최후 폴백이자 골든 테스트 기준. */
export const BUNDLED_PRICING: PricingSource = { data: pricingData, version: PRICE_VERSION };

// ── 입출력 ──────────────────────────────────────────────────────────────────
// 입력은 신규 정규화 spec(camelCase). 레거시 가격표 키와의 매핑은 엔진 내부에서만.
export interface QuoteInput {
  category: string; // standard|metalMask|advance|flexible|…
  orderCategory: string; // sample|mass
  qty: number;
  spec: Record<string, string | number | undefined>;
  now?: Date; // eta 계산 기준일 (테스트 주입용, 기본 현재)
}

export interface QuoteResult {
  /** null = 자동견적 불가(rfq): 미지원 메뉴/양산/가격 0원 */
  listPrice: number | null;
  buildTimeDays: number;
  eta: string; // 'YYYY.MM.DD' 또는 ''
  /** 도착예정일 — eta 가 출고일인 메탈마스크에만 있다(거버 화면의 「도착예정일」 칸용). */
  arrival?: string;
  weightKg: string; // 레거시 표기 그대로('' 가능)
  placeOfOrigin: string;
  priceVersion: string;
}

// ── 레거시 수치 헬퍼 (PHP 캐스팅 재현) ──────────────────────────────────────
const phpInt = (v: string | number | undefined): number => {
  if (typeof v === 'number') return Math.trunc(v);
  const n = parseInt(v ?? '', 10);
  return Number.isNaN(n) ? 0 : n;
};

const str = (v: string | number | undefined): string =>
  v === undefined ? '' : String(v);

const findMenu = (data: PricingData, name: string): MenuPricing | undefined =>
  data.menus.find((m) => m.name.toLowerCase() === name.toLowerCase());

// 옵션 가격표 조회 — 표에 키/값이 없으면 0 (레거시 getPrice 동일)
const optionPrice = (menu: MenuPricing, table: string, value: string): number => {
  if (value === '') return 0;
  const t = menu[table];
  if (typeof t !== 'object' || t === null) return 0;
  const p = (t as Record<string, string>)[value];
  return p === undefined ? 0 : parseFloat(p);
};

// 범위 브래킷 매칭 (PHP 느슨한 비교 재현: gt 없으면 통과, lt 없으면 탈락)
const inRange = (b: RangeBracket, v: number): boolean => {
  const gtOk = b.gt === undefined ? true : parseFloat(b.gt) <= v;
  const ltOk = b.lt === undefined ? false : v <= parseFloat(b.lt);
  return gtOk && ltOk;
};

// ── eta: 제작일 + 기본배송 3일을 "달력일"로 가산, 종료일이 주말이면 월요일로 ──
// 레거시 EtaLib.calDayHolidayWeekEnd 재현 — 공휴일/주말 "카운트"는 레거시 자체에서
// 주석 처리돼 있고, 실동작은 단순 달력일 가산 + 종료일 토(+2)/일(+1) 보정뿐이다.
export const calEta = (
  buildTimeDays: number,
  now: Date,
  data: PricingData = pricingData,
): string => {
  if (data.eta !== undefined && data.eta !== '') return data.eta;
  const d = new Date(now);
  d.setDate(d.getDate() + buildTimeDays + 3);
  const w = d.getDay(); // 0=일, 6=토
  if (w === 6) d.setDate(d.getDate() + 2);
  if (w === 0) d.setDate(d.getDate() + 1);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${String(d.getFullYear())}.${mm}.${dd}`;
};

// ── 해외운송비: 무게를 0.5 단위 버킷 문자열로 만들어 표 조회 (레거시 재현) ──
const transferCostByWeight = (data: PricingData, weight: number): number => {
  const parts = String(weight).split('.');
  let ns = parseInt(parts[0] ?? '0', 10);
  let ne = 0;
  if (parts.length > 1) {
    const p = parseInt((parts[1] ?? '').slice(0, 1), 10) || 0;
    if (p >= 5) {
      ns += 1;
      ne = 0;
    } else {
      ne = 5;
    }
  }
  if (ns === 0) ne = 5;
  const key = `${String(ns)}.${String(ne)}`;
  const cost = data.transferCost[key];
  return cost === undefined ? 0 : parseInt(cost, 10);
};

// ── Standard 계열 (PcbPriceLib.calculate 이식) ──────────────────────────────
const calcStandard = (
  input: QuoteInput,
  menu: MenuPricing,
  pricing: PricingSource,
): QuoteResult => {
  const spec = input.spec;
  const layers = phpInt(spec.layers);
  const width = phpInt(spec.width);
  const length = phpInt(spec.length);
  const panel = str(spec.panel);
  const edgerail = str(spec.edgeRail);

  // calQty: 패널(x*y)이면 수량 배수 — 레거시 getPanel 은 'x' 분해가 정확히 2조각이
  // 아니면 (0,0)을 반환하므로, 'yes' 같은 과도기 값은 수량 0(→ 가격 0원 = rfq)이 된다.
  let qty = input.qty;
  if (panel !== '' && panel.toLowerCase() !== 'no') {
    const p = panel.split('x');
    qty = p.length === 2 ? qty * phpInt(p[0]) * phpInt(p[1]) : 0;
  }

  // calUsdNetPrice: 면적식 원가
  const edgerailCost = edgerail !== '' && edgerail.toLowerCase() !== 'no' ? 5 : 0;
  let usdD1 = 37.5;
  let usdD2 = 10;
  if (layers === 2) [usdD1, usdD2] = [40.5, 10];
  if (layers === 4) [usdD1, usdD2] = [80, 30];
  if (layers === 6) [usdD1, usdD2] = [175, 40];
  let usd = (width * length * qty) / 1_000_000 * usdD1 + usdD2 + edgerailCost;

  // calOption: 신규 spec 키 → 레거시 가격표 키 매핑 조회
  const optionTables: [table: string, specKey: string][] = [
    ['surfaceFinish', 'surfaceFinish'],
    ['pcbThickness', 'pcbThickness'],
    ['copperWeights', 'copperWeights'],
    ['solderMask', 'solderMask'],
    ['goldfingers', 'goldFingers'],
    ['minTraceSpacing', 'minTraceSpacing'],
    ['minHole', 'minHole'],
    ['impedence', 'impedance'], // 가격표는 레거시 오탈자 키 유지
    ['halfHole', 'halfHole'],
    ['cutting', 'cutting'],
  ];
  if (layers >= 4) optionTables.push(['finishedCopperAdvance', 'finishedCopperAdvance']);
  let optionUsd = 0;
  for (const [table, specKey] of optionTables) {
    optionUsd += optionPrice(menu, table, str(spec[specKey]));
  }
  usd += optionUsd;

  // 해외운송비 + 무게
  const weight = (3.3 * width * length * qty) / 1_000_000;
  const weightKg = String(Math.round(weight * 100) / 100);
  const transferCost = transferCostByWeight(pricing.data, weight);

  // 제작일
  let buildTimeDays = 0;
  for (const b of menu.buildTime ?? []) {
    const wlq = width * length * qty;
    if (inRange(b, wlq) && phpInt(b.layers) === layers) buildTimeDays = phpInt(b.days);
  }

  // 환율/수수료/관세 → 총원가
  const rate = parseFloat(menu.rate);
  const importPrice = usd * rate;
  const ttCost = importPrice * (parseFloat(menu.ttCostPercent) / 100);
  const duty = parseFloat(menu.duty);
  const netTotal = importPrice + ttCost + duty + transferCost;

  // calMargin: 가격구간 브래킷 → 이윤 → 천원 올림
  let listPrice = 0;
  for (const b of menu.setPrice) {
    if (!inRange(b, netTotal)) continue;
    if (b.layers !== undefined && phpInt(b.layers) !== layers) continue;
    const marginRate = parseFloat(b.marginRate ?? '0');
    const profit = Math.trunc(netTotal * (marginRate / 100));
    listPrice = Math.trunc(netTotal + profit);
    if (String(listPrice).length > 3 && listPrice % 1000 > 0) {
      listPrice = listPrice - (listPrice % 1000) + 1000;
    }
  }

  // calDifferentDesign:
  //  - differentDesign(파일 개수)이 비면 가격 전체가 0 (0원 → 주문버튼 숨김 → 견적요청 유도)
  //  - 2개 이상이면 개당 가산금(표 differentDesign.more1, 원화)을 (개수-1)만큼 가산
  //  ⚠ METAL/ROGERS 레거시 프론트는 이 값을 개수가 아닌 'no'/'yes' 로 보냈다 —
  //    phpInt('no')=0 → 가격 0원. advance 계열은 어차피 rfq 라 현재 실영향 없음.
  const applyDifferentDesign = (total: number): number => {
    const diff = phpInt(spec.differentDesign);
    if (str(spec.differentDesign) === '' || diff === 0) return 0;
    if (diff > 1) {
      const per = optionPrice(menu, 'differentDesign', 'more1'); // 개당 가산금 (원화)
      return total + per * (diff - 1);
    }
    return total;
  };
  listPrice = applyDifferentDesign(listPrice);

  // 소형 고정가 override
  const fixed = ((): number | null => {
    if (width <= 100 && length <= 100) {
      if ((layers === 1 || layers === 2) && qty <= 5) return 35_000;
      if (layers === 2 && qty > 5 && qty <= 10) return 40_000;
      if (layers === 4 && qty <= 5) return 87_000;
    }
    return null;
  })();
  if (fixed !== null) {
    const cuttingUsd = optionPrice(menu, 'cutting', str(spec.cutting));
    listPrice = fixed + Math.round((optionUsd + edgerailCost - cuttingUsd) * rate);
    listPrice = applyDifferentDesign(listPrice);
    listPrice = Math.ceil(listPrice / 1000) * 1000;
  }

  // 양산은 견적요청(가격 미표시)
  if (input.orderCategory === 'mass') listPrice = 0;

  return {
    listPrice: listPrice > 0 ? listPrice : null,
    buildTimeDays,
    eta: calEta(buildTimeDays, input.now ?? new Date(), pricing.data),
    weightKg,
    placeOfOrigin: '중국',
    priceVersion: pricing.version,
  };
};

// ── MetalMask 국내가 (PcbKoreaMetalPriceLib 이식) ──────────────────────────
const calcMetalMask = (input: QuoteInput, pricing: PricingSource): QuoteResult => {
  const spec = input.spec;
  const frame = str(spec.framework);
  const size = str(spec.size);
  const stencilSide = str(spec.stencilSide);

  let listPrice: number;
  if (frame === 'framework') {
    switch (size) {
      case '320x320':
      case '370x470':
      case '400x320':
      case '450x320':
      case '650x550':
        listPrice = 100_000;
        break;
      case '736x736':
        listPrice = 110_000;
        break;
      case '800x736':
        listPrice = 120_000;
        break;
      default:
        listPrice = 0; // 레거시: 미매칭 프레임 사이즈는 가격 없음
    }
  } else {
    listPrice = size === '300x400' || size === '370x470' ? 80_000 : 85_000;
  }
  if (stencilSide === 'Both Side') listPrice += 10_000;
  listPrice *= input.qty;

  const buildTimeDays = 1;
  const now = input.now ?? new Date();
  // 가격표의 고정 문구(eta)가 있으면 그것이 먼저다 — calEta 와 같은 규칙.
  const fixedEta = pricing.data.eta ?? '';
  return {
    listPrice: listPrice > 0 ? listPrice : null,
    buildTimeDays,
    eta: fixedEta !== '' ? fixedEta : metalMaskShipDate(now),
    ...(fixedEta === '' ? { arrival: metalMaskArrivalDate(now) } : {}),
    weightKg: '',
    placeOfOrigin: '국내',
    priceVersion: pricing.version,
  };
};

// ── 진입점 ──────────────────────────────────────────────────────────────────
// 자동견적 지원: standard(가격표 Standard), metalMask(국내가).
// 그 외(advance/flexible/FPCB/Rigid…)는 레거시와 동일하게 rfq(null).
// pricing 을 주면 그 가격표로 계산한다(라이브 pricing_data.json — live-pricing.ts).
// 생략하면 번들 스냅샷 — 골든 테스트가 이 기본값으로 결정론을 유지한다.
export const calculateQuote = (
  input: QuoteInput,
  pricing: PricingSource = BUNDLED_PRICING,
): QuoteResult => {
  const category = input.category.toLowerCase();
  if (category === 'metalmask') return calcMetalMask(input, pricing);
  const menu = findMenu(pricing.data, 'Standard');
  if (category === 'standard' && menu !== undefined) {
    return calcStandard(input, menu, pricing);
  }
  return {
    listPrice: null,
    buildTimeDays: 0,
    eta: '',
    weightKg: '',
    placeOfOrigin: '',
    priceVersion: pricing.version,
  };
};
