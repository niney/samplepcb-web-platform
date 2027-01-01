import { asRecord, asText } from './smt-envelope';

// 견적 상세의 「예상 견적 — 통합 견적서」 카드 — smteyes [예상 견적] 창(통합 견적서)의 머리 · Remark 를 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.13). 표(구분 · 항목 · 수량 · 단가 · 금액)는 smt-estimate.ts 가 만든다(「예상 견적」 창).
//
// smteyes 머리: 의뢰 이름 · 견적번호 · 견적일자 · 유효기간 / 수신 · 공급자 / Remark: 납기 · 비고 · 출고예정일 · 결제계좌.
// 견적서에 있는 것: title(의뢰 이름) · quote_id · made_at(견적일자) · due_date(고객 희망 납품일 — smteyes 는 "출고예정일"·"납기")
// · remark · remark_warn. 수신 · 공급자 · 결제계좌는 상세 API 가 우리 쪽 값으로 채운다(recipient · supplier).
// 유효기간은 견적서에 없어 견적일자에서 30일로 센다(PCB 확정 견적서와 같은 기간, 사용자 결정 2027-01-01).

export interface SmtDocumentView {
  /** 의뢰 이름(header.title — 올린 파일 이름, 판 10~). */
  title: string | null;
  quoteId: string | null;
  /** 견적일자 — made_at 의 한국 날짜(YYYY-MM-DD). */
  quoteDate: string | null;
  /** 유효기간 — 견적일자 + 30일(YYYY-MM-DD). 견적일자가 없으면 null. */
  validUntil: string | null;
  /** 고객 희망 납품일(header.due_date). */
  dueDate: string | null;
  /** 희망 납품일 − 견적일자(일). 음수면 견적일보다 앞. */
  dueDays: number | null;
  remark: string;
  remarkWarn: string;
}

const KST_DATE = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });

/** ISO 시각 → 한국 날짜. 읽지 못하면 null. */
const kstDate = (value: string | null): string | null => {
  if (value === null) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : KST_DATE.format(time);
};

/** 'YYYY-MM-DD' 두 날의 차(일). */
const daysBetween = (from: string, to: string): number | null => {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Number.isNaN(a) || Number.isNaN(b) ? null : Math.round((b - a) / 86_400_000);
};

const VALID_DAYS = 30;

/** 'YYYY-MM-DD' 에서 며칠 뒤. */
const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function readSmtDocument(envelope: Readonly<Record<string, unknown>>): SmtDocumentView {
  const header = asRecord(envelope.header);
  const quoteDate = kstDate(asText(header.made_at));
  const due = asText(header.due_date);
  const dueDate = due === null || due.trim() === '' ? null : due.slice(0, 10);
  return {
    title: asText(header.title),
    quoteId: asText(header.quote_id),
    quoteDate,
    validUntil: quoteDate === null ? null : addDays(quoteDate, VALID_DAYS),
    dueDate,
    dueDays: dueDate === null || quoteDate === null ? null : daysBetween(quoteDate, dueDate),
    remark: asText(header.remark) ?? '',
    remarkWarn: asText(header.remark_warn) ?? '',
  };
}
