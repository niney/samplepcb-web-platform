// 메탈마스크 출고예정일 — 오후 1시 이전 주문은 당일, 그 뒤는 다음 영업일에 보낸다
// (2027-01-01 사용자 결정, 메탈마스크 소개 페이지의 안내와 같은 기준).
// 레거시는 PCB 와 같은 식(제작 1일 + 배송 3일)이라 주문 나흘 뒤로 적혔다.
import { kstDateStr } from '../lib/kst';
import { isKrBusinessDay, nextKrBusinessDay } from '../lib/kr-holidays';

/** 당일 출고 마감 시각(KST). */
export const METAL_MASK_CUTOFF_HOUR = 13;

const kstHour = (at: Date): number => new Date(at.getTime() + 9 * 3600 * 1000).getUTCHours();
const dotted = (ymd: string): string => ymd.replaceAll('-', '.');

const shipDay = (orderedAt: Date): string => {
  const today = kstDateStr(orderedAt);
  return isKrBusinessDay(today) && kstHour(orderedAt) < METAL_MASK_CUTOFF_HOUR
    ? today
    : nextKrBusinessDay(today);
};

/** 출고예정일 'YYYY.MM.DD' */
export const metalMaskShipDate = (orderedAt: Date): string => dotted(shipDay(orderedAt));

/** 도착예정일 'YYYY.MM.DD' — 출고한 다음 영업일. 거버 화면의 「도착예정일」 칸에만 쓴다. */
export const metalMaskArrivalDate = (orderedAt: Date): string =>
  dotted(nextKrBusinessDay(shipDay(orderedAt)));

/**
 * 견적에 저장된 출고예정일을 보여 줄 값으로 바꾼다.
 *
 * 저장값은 견적을 만든 때를 기준으로 한 날이라, 며칠 뒤 열어 보면 이미 지난 날이 된다.
 * 메탈마스크는 아직 주문하지 않았으면 지금, 주문했으면 그 주문 시각을 기준으로 다시 낸다.
 * 가격이 정해지지 않은 건(rfq)은 주문할 수 없으므로 날짜를 내지 않는다.
 * 다른 품목과, 날짜가 아닌 고정 문구(가격표 eta)는 저장값 그대로다.
 */
export const displayEta = (
  quote: { category: string; quoteStatus: string; eta: string | null },
  orderedAt: Date = new Date(),
): string | null => {
  if (quote.category.toLowerCase() !== 'metalmask') return quote.eta;
  if (quote.eta === null || !/^\d{4}\.\d{2}\.\d{2}$/.test(quote.eta)) return quote.eta;
  if (quote.quoteStatus === 'rfq') return null;
  return metalMaskShipDate(orderedAt);
};
