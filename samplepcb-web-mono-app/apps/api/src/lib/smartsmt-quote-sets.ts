import { smartsmtQuoteSets } from '@sp/api-contract';
import { prisma } from './prisma';

/**
 * 견적의 세트 수(예비 포함) — 저장된 칸(sp_smt_quote.quantity), 비어 있으면 견적서에서 읽는다(docs/SMARTSMT_INTEGRATION.md §29.5).
 * 12-24 부터는 받을 때 채우므로 비어 있는 것은 그 전에 받은 견적(18건)뿐이다. 견적서가 없거나 읽을 수 없으면 null.
 * PCB · BOM 트랙의 게이트도 부른다 — 그쪽으로 되돌아가는 의존을 만들지 않게 prisma 만 쓴다.
 */
export async function smtSetsOfQuote(quote: { id: bigint; quantity: number | null } | null): Promise<number | null> {
  if (quote?.quantity !== null) return quote?.quantity ?? null;
  const row = await prisma.spSmtQuote.findUnique({ where: { id: quote.id }, select: { envelope: true } });
  if (row === null) return null;
  try {
    return smartsmtQuoteSets(JSON.parse(row.envelope));
  } catch {
    return null;
  }
}
