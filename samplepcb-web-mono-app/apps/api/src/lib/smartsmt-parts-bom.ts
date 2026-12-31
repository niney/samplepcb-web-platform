import type { FastifyBaseLogger } from 'fastify';
import { SMARTSMT_PARTS_BLOCK, type AdminSmtPartsBomRowType, type AdminSmtPartsBomType, type BomQuoteItemType } from '@sp/api-contract';
import { bomQuoteAdminAttention, isBomQuoteAdminEditable } from '@sp/utils';
import { loadBomQuoteItemReviewStates, markUncheckedCustomerPicks } from './bom-admin-review';
import { filterActiveQuoteItems, toItemDto, type QuoteItemRow, type QuoteSheetRow } from './bom-quote';
import { prisma } from './prisma';
import { isServiceMbId } from './service-actor';
import { smtEnvelopePartLines } from './smartsmt-parts-lines';

// SMT 견적의 부품 블록 ↔ 우리 BOM 견적(docs/SMARTSMT_INTEGRATION.md §12.17).
//
// SmartSMT 는 부품 견적을 사내 BOM API(/api/svc — 서비스 계정 소유)로 내고 그 견적 번호를 PARTS 블록의 quote_ref 로 싣는다.
// 그래서 받은 견적서의 부품 줄(detail.lines)은 그 BOM 견적의 행과 같은 순서 · 같은 REF 다(2026-12-04 실견적 141줄 대조).
// 관리자 SMT 상세는 이 연결로 BOM 쪽에만 있는 것(후보 수 · 검토 상태 · 선정 구매 조건)을 줄 옆에 보인다 — 여기서는 읽기만 한다.
//
// 연결은 세 가지를 다 확인한 뒤에만 한다:
//   ① 그 번호의 BOM 견적이 있다 ② 서비스 계정의 견적이다(다른 환경의 번호가 이 환경의 고객 견적과 겹칠 수 있다 — 그때는 아무것도 싣지 않는다)
//   ③ 행 수가 부품 줄 수와 같고, REF 가 양쪽에 있는 줄은 REF 가 같다(견적서를 만든 뒤 BOM 견적이 바뀌면 줄 대조를 하지 않는다)

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const refsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap((ref) => (typeof ref === 'string' && ref !== '' ? [ref] : [])) : [];

export interface SmtPartsRef {
  /** PARTS 블록의 quote_ref. */
  quoteRef: string;
  /** 부품 줄마다의 REF — 부품 줄이 없는 옛 견적서(판 10 까지)는 빈 배열. */
  lineRefs: string[][];
  /** 고객이 「Any Vendor」로 바꾼 줄의 행 번호 — 진행 건과 같은 기준으로 확인 대상을 가린다(§32). */
  anyVendorRows: ReadonlySet<number>;
}

/** 견적서의 부품 블록에서 BOM 견적 번호와 부품 줄의 REF 를 읽는다. 블록이나 번호가 없으면 null. */
export function readSmtPartsRef(envelope: Readonly<JsonRecord>): SmtPartsRef | null {
  const quote = isRecord(envelope.quote) ? envelope.quote : {};
  const integrated = isRecord(quote.integrated) ? quote.integrated : {};
  const blocks = Array.isArray(integrated.blocks) ? integrated.blocks : [];
  const block = blocks.find((entry): entry is JsonRecord => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK);
  if (block === undefined) return null;
  const quoteRef = typeof block.quote_ref === 'string' ? block.quote_ref.trim() : '';
  if (quoteRef === '') return null;
  const detail = isRecord(block.detail) ? block.detail : {};
  const lines = Array.isArray(detail.lines) ? detail.lines.filter(isRecord) : [];
  const anyVendorRows = new Set([...smtEnvelopePartLines(envelope).values()].filter((line) => line.anyVendorAgreed).map((line) => line.rowIdx));
  return { quoteRef, lineRefs: lines.map((line) => refsOf(line.refs)), anyVendorRows };
}

export interface SmtPartsBomQuote {
  id: bigint;
  mbId: string;
  title: string;
  status: string;
  itemsTotal: number;
  uncostedCount: number;
  setQty: number;
  usdKrwRateUsed: { toString(): string } | null;
  updatedAt: Date;
  items: QuoteItemRow[];
  sheets: Pick<QuoteSheetRow, 'sheetIndex' | 'selected'>[];
}

const sourceRefs = (row: QuoteItemRow): string[] => (isRecord(row.sourceRow) ? refsOf(row.sourceRow.referenceDesignators) : []);
/** BOM 원본에서 읽은 품번 — 엔진이 원본 행에서 뽑은 입력 품번. */
const sourceMpn = (row: QuoteItemRow): string | null => {
  const value = isRecord(row.sourceRow) ? row.sourceRow.inputPartNumber : null;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};
const sameRefs = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((ref, index) => ref === b[index]);

/** 행마다의 관리자 품목 확인 상태(행 번호 → 상태) — 없으면 확인 기록이 없는 것으로 본다. */
export type SmtPartsBomReviews = ReadonlyMap<string, { required: boolean; completed: boolean; stale: boolean }>;

/** BOM 견적의 행 — 「Any Vendor」로 바뀐 줄이면 진행 건에 옮길 때와 같은 표시를 단다. */
const itemOf = (ref: SmtPartsRef, row: QuoteItemRow): BomQuoteItemType => {
  const item = toItemDto(row);
  return ref.anyVendorRows.has(row.rowIdx) ? { ...item, sourceRow: { ...item.sourceRow, anyVendorAgreed: true } } : item;
};

function toRow(item: BomQuoteItemType, row: QuoteItemRow, line: number, reviews: SmtPartsBomReviews): AdminSmtPartsBomRowType {
  const offer = item.selectedOffer;
  const attention = bomQuoteAdminAttention(item);
  const review = reviews.get(item.id);
  return {
    line,
    itemId: item.id,
    mpn: item.mpn,
    inputMpn: sourceMpn(row),
    manufacturerName: item.manufacturerName,
    included: item.included,
    orderQty: item.orderQty,
    lineTotalKrw: item.lineTotalKrw,
    offer: offer === null ? null : { supplier: offer.supplier, unitPriceKrw: offer.unitPriceKrw, breakQty: offer.breakQty, stock: offer.stock },
    // 후보 서랍은 공급사 중복을 묶어 보인다 — 같은 수를 쓴다(groupedCandidateCount).
    candidateCount: item.matchEvidence?.groupedCandidateCount ?? 0,
    attention: { kind: attention.kind, reasons: attention.reasons },
    review:
      review === undefined
        ? { required: attention.reviewRequired, completed: !attention.reviewRequired, stale: false }
        : { required: review.required, completed: review.completed, stale: review.stale },
    partId: item.partId,
  };
}

/** 찾은 BOM 견적으로 연결 상태와 줄별 요약을 만든다(DB 를 읽지 않는다). checked — 확인 대상 표시까지 단 행(행 번호 → 행), 없으면 행에서 바로 읽는다. */
export function buildSmtPartsBom(
  ref: SmtPartsRef,
  quote: SmtPartsBomQuote | null,
  reviews: SmtPartsBomReviews = new Map(),
  checked: ReadonlyMap<string, BomQuoteItemType> = new Map(),
): AdminSmtPartsBomType {
  const none = (state: 'not_found' | 'not_service'): AdminSmtPartsBomType => ({ quoteRef: ref.quoteRef, state, bom: null, rows: [] });
  if (quote === null) return none('not_found');
  if (!isServiceMbId(quote.mbId)) return none('not_service');

  const items = filterActiveQuoteItems(quote.items, quote.sheets).sort((a, b) => a.rowIdx - b.rowIdx);
  const bom = {
    id: String(quote.id),
    status: quote.status,
    title: quote.title,
    itemCount: items.length,
    itemsTotal: quote.itemsTotal,
    uncostedCount: quote.uncostedCount,
    setQty: quote.setQty,
    usdKrwRateUsed: quote.usdKrwRateUsed === null ? null : Number(quote.usdKrwRateUsed.toString()),
    updatedAt: quote.updatedAt.toISOString(),
    editable: isBomQuoteAdminEditable({ status: quote.status, serviceOwned: true }),
  };
  // 부품 줄이 없는 옛 견적서 — 견적만 잇고 줄 대조는 하지 않는다.
  if (ref.lineRefs.length === 0) return { quoteRef: ref.quoteRef, state: 'linked', bom, rows: [] };

  const aligned =
    items.length === ref.lineRefs.length &&
    items.every((row, index) => {
      const mine = sourceRefs(row);
      const theirs = ref.lineRefs[index] ?? [];
      // REF 가 한쪽에 없는 줄(수동 추가 행 · PCB 행)은 순서만 믿는다.
      return mine.length === 0 || theirs.length === 0 || sameRefs(mine, theirs);
    });
  if (!aligned) return { quoteRef: ref.quoteRef, state: 'line_mismatch', bom, rows: [] };
  return { quoteRef: ref.quoteRef, state: 'linked', bom, rows: items.map((row, index) => toRow(checked.get(String(row.id)) ?? itemOf(ref, row), row, index, reviews)) };
}

/** 견적서의 부품 블록이 가리키는 BOM 견적 — 번호가 없으면 null. 읽기에 실패해도 화면은 뜨게 null. */
export async function readSmtPartsBom(envelope: Readonly<JsonRecord>, log: FastifyBaseLogger): Promise<AdminSmtPartsBomType | null> {
  const ref = readSmtPartsRef(envelope);
  if (ref === null) return null;
  // BOM 견적 번호는 숫자다 — 다른 모양이면 우리 견적이 아니다.
  if (!/^\d{1,18}$/.test(ref.quoteRef)) return buildSmtPartsBom(ref, null);
  try {
    const quote = await prisma.spBomQuote.findUnique({
      where: { id: BigInt(ref.quoteRef) },
      include: { items: true, sheets: { select: { sheetIndex: true, selected: true } } },
    });
    if (quote === null || !isServiceMbId(quote.mbId)) return buildSmtPartsBom(ref, quote);
    // 관리자 품목 확인 기록 — 관리자 BOM 상세와 같은 조회(행이 바뀌면 이전 확인은 stale).
    const active = filterActiveQuoteItems(quote.items, quote.sheets);
    const items = await markUncheckedCustomerPicks(quote, active.map((row) => itemOf(ref, row)));
    const reviews = await loadBomQuoteItemReviewStates(active, items);
    return buildSmtPartsBom(ref, quote, reviews, new Map(items.map((item) => [item.id, item])));
  } catch (err) {
    log.warn({ err, quoteRef: ref.quoteRef }, 'smartsmt: 부품 블록의 BOM 견적을 읽지 못했습니다');
    return null;
  }
}
