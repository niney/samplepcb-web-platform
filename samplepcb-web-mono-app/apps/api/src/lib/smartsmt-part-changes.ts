import { smartsmtLineNcRefs, smartsmtNcOverrides, smartsmtQuoteSets, type AdminSmtChangedPartType } from '@sp/api-contract';
import { prisma } from './prisma';
import { isSamePickText, isSameSmtPick, smtEnvelopeLineEdits, smtEnvelopePartLines, smtPerSetQty, smtPickOfLine, smtPickOfRow } from './smartsmt-parts-lines';

// 부품 진행 건이 지금 견적과 다른가 (docs/SMARTSMT_INTEGRATION.md §34).
//
// 부품 진행 건은 자기를 만든 견적(sp_smt_part.quoteRefId)을 기억한다. 새 견적이 오면 두 견적서의 부품 줄을 견준다.
//   · 줄 자체 — 자리 · 필요한 수량 · 누가 보내는가 · 실장. 하나라도 다르면 진행 건의 행을 그대로 쓸 수 없다(다시 만든다).
//     줄의 수량(qty)은 **주문** 수량이다 — 고른 부품의 최소 수량 · 배수로 올린 값이라 필요한 수량을 말해 주지 않는다. 부품이 바뀌면 필요한 수량이 같아도
//     달라지고(12-30 실측 #266 → #268: 32줄이 50 → 48 · 6 → 10), 필요한 수량이 24 → 30 으로 늘어도 최소 수량 50 이면 그대로다(12-31 리뷰). 그래서 필요한
//     수량을 정하는 것 — 세트 수 · 고객이 고친 한 세트 수량 · 미실장 자리 수 — 을 늘 견주고, 주문 수량은 부품이 그대로인 줄에서만 견준다.
//   · 고른 부품 — 품명 · 품번 · 제조사 · 판매처 · 판매처 번호. 이것만 다르면 담당자가 고른다: 다시 만들기(새 견적의 부품) · 지금 부품 유지.
//     12-30 까지는 품명만 견주었다 — 품번은 같고 제조사 · 판매처만 바꾼 고객의 새 선택이 진행 건에 들어오지 않고, 확정할 때 옛 부품으로 되돌아갔다.
//   · 「Any Vendor」 동의만 바뀐 것은 다른 것이 아니다 — 진행 건의 표시만 맞춘다(lib/smartsmt-parts.ts syncAgreedMarks).
// 단가 · 재고 · 금액은 보지 않는다 — 흔들리는 값이다.
//
// PCB · BOM 트랙의 Case 상세(lib/smartsmt-part-gate.ts)도 부른다 — 그쪽으로 되돌아가는 의존을 만들지 않게 prisma 와 순수 함수만 쓴다.

type Json = Record<string, unknown>;
const asRecord = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

interface QuotedParts {
  envelope: unknown;
  quoteRef: unknown;
  /** place — 그 줄의 자리 · 누가 보내는가 · 실장 · 미실장 자리 수. */
  lines: { line: Json; place: string }[];
}

function quotedPartsOf(envelope: unknown): QuotedParts {
  const blocks = asList(asRecord(asRecord(asRecord(envelope).quote).integrated).blocks);
  const block = asRecord(blocks.find((entry) => asRecord(entry).block === 'PARTS'));
  const overrides = smartsmtNcOverrides(envelope);
  const lines = asList(asRecord(block.detail).lines).map(asRecord);
  return {
    envelope,
    quoteRef: block.quote_ref ?? null,
    lines: lines.map((line) => ({
      line,
      place: JSON.stringify([line.refs ?? null, line.supply ?? null, line.mount ?? null, smartsmtLineNcRefs(line, overrides).length]),
    })),
  };
}

/** 고른 부품의 칸 — 품명 말고는 판 15 부터 온다. 한쪽에만 있는 칸은 견주지 않는다. */
const PICK_FIELDS = ['name', 'mpn', 'manufacturer', 'supplier', 'supplier_sku'] as const;
const isSameQuotedPick = (a: Json, b: Json): boolean =>
  PICK_FIELDS.every((field) => !(field in a) || !(field in b) || isSamePickText(textOf(a[field]), textOf(b[field])));

/** 줄마다 한 세트에 몇 개가 필요한가 — 원본 BOM 의 행을 읽는다. 원본이 없거나 고친 수량의 행을 찾지 못하면 null. */
async function perSetOf({ envelope, quoteRef }: QuotedParts): Promise<string | null> {
  const ref = textOf(quoteRef);
  if (!/^\d{1,18}$/.test(ref)) return null;
  const lines = smtEnvelopePartLines(envelope);
  const edits = smtEnvelopeLineEdits(envelope);
  const rows = await prisma.spBomQuoteItem.findMany({
    where: { quoteId: BigInt(ref), rowIdx: { in: [...lines.keys()] } },
    orderBy: { rowIdx: 'asc' },
    select: { id: true, rowIdx: true, bomQty: true, sourceRow: true },
  });
  const known = new Set(rows.map((row) => String(row.id)));
  if (rows.length === 0 || [...edits.qtyOverrides.keys()].some((id) => !known.has(id))) return null;
  return JSON.stringify(rows.map((row) => [row.rowIdx, smtPerSetQty(row, lines.get(row.rowIdx), edits)]));
}

/**
 * 필요한 수량을 정하는 것이 같은가 — 세트 수와, 고객이 줄마다 고친 한 세트 수량. 고친 수량의 키는 원본 BOM 의 행 번호라 원본이 바뀌면 같은 줄도 키가 다르고,
 * 원래 수량으로 되돌려 적기도 한다 — 다르게 적혀 왔을 때만 원본의 행을 읽어 줄마다 견준다.
 */
async function isSameDemand(was: QuotedParts, now: QuotedParts): Promise<boolean> {
  if (smartsmtQuoteSets(was.envelope) !== smartsmtQuoteSets(now.envelope)) return false;
  const editedOf = ({ envelope }: QuotedParts): string => JSON.stringify([...smtEnvelopeLineEdits(envelope).qtyOverrides].sort(([a], [b]) => a.localeCompare(b)));
  if (editedOf(was) === editedOf(now)) return true;
  const [before, after] = await Promise.all([perSetOf(was), perSetOf(now)]);
  return before !== null && before === after;
}

/**
 * 앞 견적(before)으로 만든 부품 진행 건이 지금 견적(after)과 다른가. 다르지 않으면 null.
 * changed — 부품이 바뀐 줄. 진행 건이 이미 새 견적의 부품을 갖고 있는 줄(담당자가 먼저 바꿨거나, 고객이 바꾼 뒤에 만든 진행 건)은 뺀다. 줄 자체가 달라졌으면
 * null 이고, 줄은 모두 같은데 가리키는 BOM 견적만 바뀌었으면 빈 목록이다.
 */
export async function loadSmtPartsDiff(caseId: bigint, before: unknown, after: unknown): Promise<{ changed: AdminSmtChangedPartType[] | null } | null> {
  const [was, now] = [quotedPartsOf(before), quotedPartsOf(after)];
  const pairs = now.lines.map(({ line, place }, index) => ({ line, place, old: was.lines[index]?.line ?? {}, oldPlace: was.lines[index]?.place }));
  const isSameLines =
    was.lines.length === now.lines.length &&
    pairs.every(({ line, place, old, oldPlace }) => place === oldPlace && ((line.qty ?? null) === (old.qty ?? null) || !isSameQuotedPick(line, old)));
  if (!isSameLines || !(await isSameDemand(was, now))) return { changed: null };

  const isSameSource = was.quoteRef === now.quoteRef;
  const repicked = pairs.filter(({ line, old }) => !isSameQuotedPick(line, old));
  if (repicked.length === 0) return isSameSource ? null : { changed: [] };

  const rows = await prisma.spBomQuoteItem.findMany({
    where: { quoteId: caseId, rowIdx: { in: repicked.flatMap(({ line }) => (typeof line.row_idx === 'number' ? [line.row_idx] : [])) } },
    select: { rowIdx: true, mpn: true, manufacturerName: true, selectedOffer: true },
  });
  const mineOf = new Map<unknown, ReturnType<typeof smtPickOfRow>>(rows.map((row) => [row.rowIdx, smtPickOfRow(row)]));
  const changed = repicked.flatMap(({ line, old }) => {
    const quoted = smtPickOfLine(line);
    const mine = mineOf.get(line.row_idx) ?? smtPickOfLine(old);
    return isSameSmtPick(mine, quoted) ? [] : [{ refs: asList(line.refs).filter((ref): ref is string => typeof ref === 'string'), mine, quoted }];
  });
  return changed.length === 0 && isSameSource ? null : { changed };
}
