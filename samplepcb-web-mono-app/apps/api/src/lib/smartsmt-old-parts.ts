import { smartsmtPartsQtyMismatch, smartsmtQuoteSets, type AdminSmtOldPartsType } from '@sp/api-contract';
import { prisma } from './prisma';
import { isServiceMbId } from './service-actor';

// 부품 진행 건이 고른 부품이 옛 수량 때의 것인가 (docs/SMARTSMT_INTEGRATION.md §31.3).
//
// 고객이 수량을 바꾼 직후에 요청한 견적은 부품이 바꾸기 전 세트 수로 계산돼 온다(§29). 진행 건의 세트 수 · 금액은 견적에 맞춰 다시 세지만,
// **어느 부품을 고르는가**는 수량에 따라 다르다. SmartSMT 는 견적을 보낸 뒤 1초 남짓에 원본 BOM 견적을 새 수량으로 다시 고른다(서버 실측 0.8초 · 1.5초).
//   · 우리가 그 뒤에 복제했으면 이미 맞는 부품이다 — 알리지 않는다(12-25 #207: 141줄이 원본과 모두 같았다).
//   · 그 전에 복제했으면 옛 부품이 남는다 — 몇 줄이 다른지 알리고 [다시 만들기]를 연다.
// 수신 중에 원본이 바뀌기를 기다리지는 않는다: SmartSMT 는 10초 안에 응답을 받아야 하고 다시 보내지 않는다(§4.4).
//
// 언제 복제했는가는 부품으로 가린다 — 견적서의 부품 줄은 옛 수량 때 고른 것이라, 옮겨 온 부품이 그것과 다르면 다시 고른 뒤에 복제한 것이다.
// 모두 같으면 원본이 지금 고른 것과 견준다. **담당자가 진행 건에서 바꾼 줄은 빼고 본다** — 일부러 다르게 고른 것이고, 원본은 부품이 같아도
// 저장만 하면 고친 시각이 바뀐다(12-25 리뷰: 맞게 복제한 건에서 담당자가 한 줄을 바꾸고 고객이 원본을 저장하자 「1줄 다름」으로 잘못 알렸다).
//
// PCB · BOM 트랙의 Case 상세(lib/smartsmt-part-gate.ts)도 부른다 — 그쪽으로 되돌아가는 의존을 만들지 않게 prisma 만 쓴다.

type Json = Record<string, unknown>;
const asRecord = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** 고른 부품 — 품번과 판매처(번호까지). 단가 · 수량은 보지 않는다. */
interface Picked {
  mpn: string;
  supplier: string;
  sku: string;
}
const same = (a: Picked, b: Picked): boolean => a.mpn === b.mpn && a.supplier === b.supplier && a.sku === b.sku;
const pickedOf = (row: { mpn: string; selectedOffer: unknown }): Picked => {
  const offer = asRecord(row.selectedOffer);
  return { mpn: textOf(row.mpn), supplier: textOf(offer.supplier), sku: textOf(offer.supplierSku) };
};

/** 견적서의 부품 블록 — 가리키는 원본 BOM 견적의 번호(없거나 숫자가 아니면 null)와, 줄에 적힌 부품(판 15 부터 온다 — 그 앞은 빈 표). */
function quotedParts(envelope: unknown): { sourceId: bigint | null; parts: ReadonlyMap<number, Picked> } {
  const blocks = asRecord(asRecord(asRecord(envelope).quote).integrated).blocks;
  const block = asRecord((Array.isArray(blocks) ? (blocks as unknown[]) : []).find((entry) => asRecord(entry).block === 'PARTS'));
  const lines = asRecord(block.detail).lines;
  const parts = new Map<number, Picked>();
  for (const entry of Array.isArray(lines) ? (lines as unknown[]) : []) {
    const line = asRecord(entry);
    if (typeof line.row_idx !== 'number' || typeof line.mpn !== 'string' || parts.has(line.row_idx)) continue;
    parts.set(line.row_idx, { mpn: textOf(line.mpn), supplier: textOf(line.supplier), sku: textOf(line.supplier_sku) });
  }
  const ref = textOf(block.quote_ref);
  return { sourceId: /^\d{1,18}$/.test(ref) ? BigInt(ref) : null, parts };
}

/** 원본에서 옮겨 온 그대로인 줄의 선정 출처. 그 밖(admin · partner · catalog)은 담당자가 진행 건에서 고르거나 더한 줄이다. */
const COPIED_SOURCES: ReadonlySet<string> = new Set(['none', 'auto', 'customer']);

/** 그 부품 진행 건이 옛 수량의 부품을 갖고 있으면 두 세트 수와 다른 줄 수. 아니면(대부분의 견적) null — 어긋나 온 견적이 아니면 DB 를 읽지 않는다. */
export async function loadSmtOldParts(envelope: unknown, caseId: bigint): Promise<AdminSmtOldPartsType | null> {
  const mismatch = smartsmtPartsQtyMismatch(envelope);
  const quoteSets = smartsmtQuoteSets(envelope);
  if (mismatch === null || quoteSets === null) return null;
  const mine = await prisma.spBomQuote.findUnique({ where: { id: caseId }, select: { status: true, setQty: true, spareQty: true, createdAt: true } });
  // 부품 금액을 확정했으면 담당자가 본 것이다. 세트 수가 아직 다르면 그것부터 맞춘다(§29).
  if (mine === null || mine.status === 'answered' || mine.setQty + mine.spareQty !== quoteSets) return null;

  const rows = await prisma.spBomQuoteItem.findMany({
    where: { quoteId: caseId, included: true },
    select: { rowIdx: true, mpn: true, selectedOffer: true, selectionSource: true },
  });
  const copied = rows.filter((row) => COPIED_SOURCES.has(row.selectionSource));
  if (copied.length === 0) return null; // 사는 줄을 담당자가 모두 골랐다
  const { sourceId, parts: quoted } = quotedParts(envelope);
  // 세트 수를 다시 세면서 재고가 모자라 비운 구매 조건(null)은 견주지 않는다 — 품번은 그대로다.
  const isRepicked = copied.some((row) => {
    const told = quoted.get(row.rowIdx);
    const part = pickedOf(row);
    return told !== undefined && (row.selectedOffer === null ? part.mpn !== told.mpn : !same(part, told));
  });
  if (isRepicked) return null;

  const told = { quoteSets, partSets: mismatch.source, staffLines: rows.length - copied.length };
  const source = sourceId === null ? null : await prisma.spBomQuote.findUnique({ where: { id: sourceId }, select: { mbId: true, setQty: true, spareQty: true, updatedAt: true } });
  if (sourceId === null || source === null || !isServiceMbId(source.mbId) || source.setQty + source.spareQty !== quoteSets) return { ...told, changedLines: null };
  // 진행 건의 만든 시각은 원본을 읽기 직전이다(cloneBomPart) — 그 뒤로 원본이 바뀌지 않았으면 새 수량의 부품을 복제한 것이다.
  if (source.updatedAt <= mine.createdAt) return null;

  const now = new Map(
    (await prisma.spBomQuoteItem.findMany({ where: { quoteId: sourceId }, select: { rowIdx: true, mpn: true, selectedOffer: true } })).map((row) => [row.rowIdx, pickedOf(row)]),
  );
  // 다시 복제하면 정말 달라질 줄만 센다. 재고가 모자라 구매 조건을 비운 줄은, 원본이 견적서에 적힌 부품을 그대로 갖고 있으면 다시 복제해도 또 비운다.
  // 원본에서도 비워졌으면 진행 건과 같다(12-24 서버 #175 의 13줄).
  const changedLines = copied.filter((row) => {
    const current = now.get(row.rowIdx);
    if (current === undefined || same(current, pickedOf(row))) return false;
    const told = quoted.get(row.rowIdx);
    return !(row.selectedOffer === null && told !== undefined && same(current, told));
  }).length;
  return changedLines === 0 ? null : { ...told, changedLines };
}
