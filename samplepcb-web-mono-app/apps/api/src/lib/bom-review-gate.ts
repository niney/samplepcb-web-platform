import type { BomQuoteItemType } from '@sp/api-contract';
import { loadBomQuoteItemReviewStates, markUncheckedCustomerPicks } from './bom-admin-review';
import { filterActiveQuoteItems, toItemDto, type QuoteItemRow, type QuoteSheetRow } from './bom-quote';

/** 담당자 확인이 남은 품목 — BOM 회신 확정과 SMT 부품의 발주(docs/SMARTSMT_INTEGRATION.md §35.2)가 같은 판정을 쓴다. */
export async function loadPendingReviewItems(quote: {
  id: bigint;
  mbId: string;
  items: QuoteItemRow[];
  sheets: Pick<QuoteSheetRow, 'sheetIndex' | 'selected'>[];
}): Promise<BomQuoteItemType[]> {
  const rows = filterActiveQuoteItems(quote.items, quote.sheets);
  const items = await markUncheckedCustomerPicks(quote, rows.map((row) => toItemDto(row)));
  const states = await loadBomQuoteItemReviewStates(rows, items);
  return items.filter((item) => {
    const review = states.get(item.id);
    return review?.required === true && !review.completed;
  });
}
