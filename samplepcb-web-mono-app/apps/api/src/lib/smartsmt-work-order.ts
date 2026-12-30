import { smartsmtLineNcRefs, smartsmtNcOverrides, smtInHouseSourceText, smtWorkNeedsNote } from '@sp/api-contract';
import type { AdminSmtSuppliedType, AdminSmtWorkLineType, AdminSmtWorkNcLineType, AdminSmtWorkProgressType, SmtWorkLineState } from '@sp/api-contract';
import { filterActiveQuoteItems } from './bom-quote';
import { prisma } from './prisma';
import { requestedSmtKinds } from './smartsmt-materials';
import { SMT_SUPPLY_SELECT, isSmtAssembled, loadSmtSupplied, orderedSmtProcesses } from './smartsmt-supplied';

// ── SMT 작업지시서 — 줄 만들기와 확인 세기 (docs/SMARTSMT_INTEGRATION.md §23.6) ──────────────────────────
// 무엇을 몇 개 실장하는가는 주문한 견적서의 부품 줄(PARTS 블록 detail.lines)이 정한다. 그 줄을 부품 Case(BOM 견적의 복제본)의 행에 잇고,
// 그 행의 발주 품목에서 구매수량 · 구매처 · 단가를 읽는다 — SmartSMT 는 이 값을 모른다(양식 0.1 의 「없음」 칸).
//   · 미실장(NC) 줄은 챙길 자재가 없어 확인하지 않는다 — 어느 자리를 비우는지 알리려고 따로 싣는다. BOM 의 빈 줄(이름도 REF 도 없다)은 뺀다.
//   · 한 줄에서 일부 자리만 미실장인 것은 줄의 refs · mount 에 드러나지 않는다(판 19 는 nc_refs, 그 앞은 user_edits.nc_overrides — §29) —
//     그 자리를 빼고 소요를 세고, 뺀 자리는 미실장 줄로 따로 적는다. 줄의 qty 로는 세지 않는다(최소 주문 수량이 섞여 있다).
//   · 구매에서 뺐는데(EXCLUDED) 미실장으로 오지 않은 줄은 「실장 여부 확인」을 붙인다(checkMount) — BOM 의 NC · DNP 표시가 이렇게 온다.
//     정말 끼우는 부품(소켓 · 나사)도 섞여 있어 세는 수에서 빼지 않는다.
//   · 양식에는 부품만 있지만 PCB · 메탈마스크도 함께 확인한다 — 조립에 똑같이 필요하다.
//   · 확인(sp_smt_work_check)은 그때의 품번 · 소요수량에 묶인다. 바뀌었으면 확인하지 않은 것으로 읽는다(지우지는 않는다).
//     사유 없이 확인한 줄이 나중에 모자라게 됐을 때도(발주 취소 · 부족 신고) 다시 확인한다.
// 여기에는 저장이 없다 — 쓰기와 화면에 보일 머리 값은 lib/smartsmt-work-check.ts.

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const asRecord = (value: unknown): JsonRecord => (isRecord(value) ? value : {});
const asText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const asNumber = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const textList = (value: unknown): string[] => (Array.isArray(value) ? value.map(asText).filter((text) => text !== '') : []);
const firstText = (...texts: readonly string[]): string => texts.find((text) => text !== '') ?? '';

/** 견적서의 부품 줄 하나. */
export interface SmtSheetPart {
  /** BOM 의 자리 전부 — 부품 Case 의 행과 잇는 데 쓴다. 실장하는 자리는 ncRefs 를 뺀 것이다. */
  refs: string[];
  /** 그 가운데 싣지 않는 자리(계약 smartsmtLineNcRefs) — 줄이 통째로 미실장이면 전부. */
  ncRefs: string[];
  name: string;
  mpn: string;
  mount: string;
  /** 부품 검색 결과 — EXCLUDED 는 SmartSMT 가 구매에서 뺀 줄이다. */
  match: string;
  supply: string;
  qty: number | null;
  unitPrice: number | null;
  package: string;
}

export interface SmtWorkSheet {
  sets: number | null;
  sides: 'SINGLE' | 'DOUBLE' | null;
  maskSets: number | null;
  /** 견적서에 온 부품 줄 전부 — 자리(index)가 줄의 이름이다. */
  parts: SmtSheetPart[];
}

/** 순수 — 견적서에서 작업지시서가 쓰는 값을 읽는다. 모르는 모양은 비운다. */
export function readSmtWorkSheet(envelope: unknown, quantity: number | null): SmtWorkSheet {
  const root = asRecord(envelope);
  const header = asRecord(root.header);
  const blocks = asRecord(asRecord(root.quote).integrated).blocks;
  const block = asRecord((Array.isArray(blocks) ? blocks : []).find((entry) => asRecord(entry).block === 'PARTS'));
  const lines = asRecord(block.detail).lines;
  const sides = header.assembly_sides;
  const overrides = smartsmtNcOverrides(envelope);
  return {
    sets: asNumber(asRecord(header.quantities).total_set_qty) ?? quantity,
    sides: sides === 'SINGLE' || sides === 'DOUBLE' ? sides : null,
    maskSets: asNumber(header.metal_mask_sets),
    parts: (Array.isArray(lines) ? lines : []).map((raw) => {
      const line = asRecord(raw);
      const refs = textList(line.refs);
      return {
        refs,
        ncRefs: smartsmtLineNcRefs(line, overrides),
        name: asText(line.name),
        mpn: asText(line.mpn),
        mount: asText(line.mount),
        match: asText(line.match),
        supply: asText(line.supply),
        qty: asNumber(line.qty),
        unitPrice: asNumber(line.unit_price),
        package: firstText(asText(line.footprint), asText(line.package)),
      };
    }),
  };
}

/** 부품 Case 의 행. */
export interface SmtWorkBomItem {
  id: bigint;
  rowIdx: number;
  mpn: string;
  matchStatus: string;
  /** 결제 뒤 사급으로 바뀐 행(customer_supply). */
  fulfillment: string;
  sourceRow: unknown;
}
/** 그 행의 발주 품목. */
export interface SmtWorkPoItem {
  quoteItemId: bigint;
  mpn: string;
  qty: number;
  /** 협력사가 신고한 부족 수량 — 대체 발주는 따로 한 품목으로 선다. */
  shortageQty: number;
  unitPrice: number;
  vendor: string;
}

const refsOfItem = (item: SmtWorkBomItem): string[] => textList(asRecord(item.sourceRow).referenceDesignators);

/**
 * 순수 — 견적서의 부품 줄마다 부품 Case 의 행. 두 목록은 같은 BOM 에서 나와 차례가 같다(§12.17) — 수가 같고 REF 가 어긋나지 않으면
 * 차례로 잇는다. 그렇지 않으면(Case 에서 행을 더하거나 뺐다) 첫 REF 로 찾는다.
 */
export function matchSmtWorkItems(parts: readonly SmtSheetPart[], items: readonly SmtWorkBomItem[]): (SmtWorkBomItem | null)[] {
  const ordered = [...items].sort((a, b) => a.rowIdx - b.rowIdx);
  const aligned =
    ordered.length === parts.length &&
    ordered.every((item, index) => {
      const mine = refsOfItem(item);
      const theirs = parts[index]?.refs ?? [];
      return mine.length === 0 || theirs.length === 0 || mine[0] === theirs[0];
    });
  if (aligned) return ordered;
  const byRef = new Map<string, SmtWorkBomItem>();
  for (const item of ordered) for (const ref of refsOfItem(item)) if (!byRef.has(ref)) byRef.set(ref, item);
  return parts.map((part) => (part.refs[0] === undefined ? null : (byRef.get(part.refs[0]) ?? null)));
}

/** PCB · 메탈마스크 한 줄의 바탕 — 우리가 낸 발주서(최신 회차). */
export interface SmtWorkBoardSource {
  /** 이 의뢰에서 시킨 공정인가 — 아니면 고객이 보낸다. */
  requested: boolean;
  /** 발주한 업체와 수량 — 발주 전이면 null. */
  po: { vendor: string; qty: number } | null;
  /** 담당자가 적은 입고(사급 · Case 없는 메탈마스크와 PCB · 받지 않음). */
  record: Pick<AdminSmtSuppliedType, 'status' | 'note'> | null;
}

export interface SmtWorkCheckRow {
  lineKey: string;
  partNo: string;
  needQty: number;
  note: string | null;
  actor: string;
  checkedAt: Date;
}

export interface SmtWorkSource {
  sheet: SmtWorkSheet;
  /** 부품을 시켰는가 — 아니면 부품은 모두 고객이 보낸다. */
  partsRequested: boolean;
  items: readonly SmtWorkBomItem[];
  poItems: readonly SmtWorkPoItem[];
  pcb: SmtWorkBoardSource;
  stencil: SmtWorkBoardSource;
  checks: readonly SmtWorkCheckRow[];
}

const PART_NO_MAX = 191;
/** 확인이 묶이는 내용 — 표의 칸(partNo VARCHAR(191))과 같은 길이로 자른다. */
export const smtWorkBasis = (partNo: string, needQty: number): string => `${partNo.slice(0, PART_NO_MAX)}|${String(needQty)}`;

const stateOf = (need: number, bought: number): SmtWorkLineState => (bought === 0 && need > 0 ? 'unordered' : bought < need ? 'short' : 'ok');

type LineDraft = Omit<AdminSmtWorkLineType, 'basis' | 'check'>;

/** PCB · 메탈마스크 줄 — 담당자가 적은 입고가 있으면 그것이 앞선다(§19 · §34.4). */
function boardLine(kind: 'pcb' | 'stencil', need: number, source: SmtWorkBoardSource): LineDraft {
  const base: LineDraft = {
    key: kind,
    kind,
    no: null,
    mount: null,
    partNo: kind === 'pcb' ? 'PCB' : '메탈마스크',
    bomName: null,
    refs: [],
    package: null,
    setQty: null,
    needQty: need,
    supply: 'turnkey',
    boughtQty: null,
    leftQty: null,
    vendor: '',
    unitPrice: null,
    state: 'ok',
    checkMount: false,
  };
  const settled = source.record !== null && source.record.status !== 'waiting' ? source.record : null;
  if (!source.requested) return { ...base, supply: 'customer', vendor: settled?.status === 'waived' ? '받지 않음' : '고객', state: 'customer' };
  if (settled !== null) return { ...base, vendor: settled.status === 'received' ? smtInHouseSourceText(kind) : kind === 'pcb' ? '받지 않음' : '보유한 것 사용' };
  if (source.po === null) return { ...base, state: 'unordered' };
  const { vendor, qty } = source.po;
  return { ...base, vendor, boughtQty: qty, leftQty: qty - need, state: stateOf(need, qty) };
}

/**
 * 순수 — 작업지시서의 줄. PCB · 메탈마스크 다음에 견적서의 부품 줄 차례다. 미실장(NC) 줄은 따로, 번호는 부품 다음으로 잇는다.
 * 한 줄에서 일부 자리만 미실장이면 남은 자리로 부품 줄을 만들고, 뺀 자리는 미실장 줄로도 적는다(이름은 '<부품 줄>-nc').
 */
export function buildSmtWorkLines(source: SmtWorkSource): { lines: AdminSmtWorkLineType[]; ncLines: AdminSmtWorkNcLineType[] } {
  const { sheet } = source;
  const sets = sheet.sets ?? 0;
  const matched = matchSmtWorkItems(sheet.parts, source.items);
  const bought = new Map<string, SmtWorkPoItem[]>();
  for (const item of source.poItems) bought.set(String(item.quoteItemId), [...(bought.get(String(item.quoteItemId)) ?? []), item]);

  const drafts: LineDraft[] = [boardLine('pcb', sets, source.pcb), boardLine('stencil', sheet.maskSets ?? 0, source.stencil)];
  const ncLines: Omit<AdminSmtWorkNcLineType, 'no'>[] = [];
  let no = 0;
  sheet.parts.forEach((part, index) => {
    if (part.refs.length === 0 && part.name === '' && part.mpn === '') return;
    const item = matched[index] ?? null;
    const packageName = firstText(part.package, asText(asRecord(item?.sourceRow).packageCode)) || null;
    const refs = part.refs.filter((ref) => !part.ncRefs.includes(ref));
    // 줄이 통째로 미실장인가 — 줄에 NC 로 오거나, 자리를 모두 미실장으로 바꿨다.
    const allNc = part.mount === 'NC' || (part.refs.length > 0 && refs.length === 0);
    if (allNc || part.ncRefs.length > 0) {
      // 사지 않는 부품이라 산 품번이 없다 — BOM 에 적힌 이름으로 적는다(「견적」 탭의 NC 줄과 같은 말).
      ncLines.push({
        key: allNc ? `l${String(index)}` : `l${String(index)}-nc`,
        partNo: firstText(part.name, part.mpn) || '(이름 없음)',
        refs: allNc ? part.refs : part.ncRefs,
        package: packageName,
      });
    }
    if (allNc) return;
    no += 1;
    // 금액이 큰 발주가 그 줄의 얼굴이다(품번 · 단가).
    const orders = [...(item === null ? [] : (bought.get(String(item.id)) ?? []))].sort((a, b) => b.qty * b.unitPrice - a.qty * a.unitPrice);
    const need = refs.length > 0 ? refs.length * sets : Math.round(part.qty ?? 0);
    const customer = !source.partsRequested || part.supply === 'CUSTOMER' || item?.fulfillment === 'customer_supply';
    const qty = orders.reduce((sum, order) => sum + Math.max(0, order.qty - order.shortageQty), 0);
    const partNo =
      firstText(
        ...orders.map((order) => order.mpn.trim()),
        item !== null && item.matchStatus !== 'none' ? item.mpn.trim() : '',
        part.mpn,
        part.name,
        item?.mpn.trim() ?? '',
      ) || '(이름 없음)';
    drafts.push({
      key: `l${String(index)}`,
      kind: 'part',
      no,
      mount: part.mount === 'THT' ? 'THT' : 'SMT',
      partNo,
      bomName: part.name === '' || part.name === partNo ? null : part.name,
      refs,
      package: packageName,
      setQty: refs.length,
      needQty: need,
      supply: customer ? 'customer' : 'turnkey',
      boughtQty: customer ? null : qty,
      leftQty: customer ? null : qty - need,
      vendor: customer ? '고객' : [...new Set(orders.map((order) => order.vendor))].join(' · '),
      unitPrice: customer ? null : (orders[0]?.unitPrice ?? part.unitPrice),
      state: customer ? 'customer' : stateOf(need, qty),
      checkMount: part.match === 'EXCLUDED',
    });
  });

  const checkOf = new Map(source.checks.map((check) => [check.lineKey, check]));
  const lines = drafts.map((draft): AdminSmtWorkLineType => {
    const basis = smtWorkBasis(draft.partNo, draft.needQty);
    const found = checkOf.get(draft.key);
    const valid = found !== undefined && smtWorkBasis(found.partNo, found.needQty) === basis && !(smtWorkNeedsNote(draft.state) && found.note === null);
    return { ...draft, basis, check: valid ? { at: found.checkedAt.toISOString(), by: found.actor, note: found.note } : null };
  });
  return { lines, ncLines: ncLines.map((line, index) => ({ ...line, no: no + index + 1 })) };
}

/** 순수 — 확인이 어디까지 됐나. 발주 없음 · 모자람은 부품만 센다 — PCB · 메탈마스크는 발주 현황의 줄이 말한다. */
export function smtWorkProgressOf(lines: readonly AdminSmtWorkLineType[]): AdminSmtWorkProgressType {
  const open = lines.filter((line) => line.check === null);
  const parts = open.filter((line) => line.kind === 'part');
  return {
    done: lines.length - open.length,
    total: lines.length,
    unordered: parts.filter((line) => line.state === 'unordered').length,
    short: parts.filter((line) => line.state === 'short').length,
    noted: lines.filter((line) => line.check !== null && line.check.note !== null).length,
  };
}

// ── 읽기 ────────────────────────────────────────────────────────────────────────────────

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** PCB · 메탈마스크 Case 의 우리 발주(최상위, 최신 회차) — Case 가 없거나 지워졌거나 발주 전이면 null. */
async function boardPoOf(specId: bigint | undefined): Promise<SmtWorkBoardSource['po']> {
  if (specId === undefined) return null;
  const [spec, po] = await Promise.all([
    prisma.spOrderSpec.findUnique({ where: { id: specId }, select: { status: true, qty: true } }),
    prisma.spPcbPo.findFirst({
      where: { specId, parentPartnerId: 0n },
      orderBy: [{ reorderRound: 'desc' }, { id: 'desc' }],
      select: { partner: { select: { name: true } } },
    }),
  ]);
  return spec?.status !== 'active' || po === null ? null : { vendor: po.partner.name, qty: spec.qty };
}

/** 부품 Case 의 행과 발주 품목 — Case 가 없거나 취소됐으면 빈 목록. */
async function bomOf(quoteId: bigint | undefined): Promise<Pick<SmtWorkSource, 'items' | 'poItems'>> {
  if (quoteId === undefined) return { items: [], poItems: [] };
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    select: {
      status: true,
      items: { select: { id: true, rowIdx: true, mpn: true, matchStatus: true, fulfillment: true, sourceRow: true, sourceSheetIndex: true } },
      sheets: { select: { sheetIndex: true, selected: true } },
      pos: {
        select: {
          partner: { select: { name: true } },
          items: { select: { quoteItemId: true, mpn: true, qty: true, unitPrice: true, shortage: { select: { shortageQty: true } } } },
        },
      },
    },
  });
  if (quote === null || quote.status === 'canceled') return { items: [], poItems: [] };
  return {
    items: filterActiveQuoteItems(quote.items, quote.sheets),
    poItems: quote.pos.flatMap((po) =>
      po.items.map((item) => ({
        quoteItemId: item.quoteItemId,
        mpn: item.mpn,
        qty: item.qty,
        shortageQty: item.shortage?.shortageQty ?? 0,
        unitPrice: item.unitPrice.toNumber(),
        vendor: po.partner.name,
      })),
    ),
  };
}

export interface SmtWorkOrderCore {
  orderRowId: bigint;
  orderId: string;
  /** 주문한 견적 — 확인은 이 견적에 묶인다. */
  quoteRowId: bigint;
  envelope: unknown;
  sheet: SmtWorkSheet;
  partsRequested: boolean;
  plannedOn: string | null;
  lines: AdminSmtWorkLineType[];
  ncLines: AdminSmtWorkNcLineType[];
  progress: AdminSmtWorkProgressType;
}

/** 의뢰 하나의 작업지시서 줄 — 없는 의뢰 · 견적이 없는 의뢰 · 조립을 시키지 않은 의뢰는 null. 결제는 부르는 쪽이 본다. */
export async function loadSmtWorkLines(orderRowId: bigint): Promise<SmtWorkOrderCore | null> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { id: orderRowId },
    select: { id: true, orderId: true, orderedQuoteId: true, latestQuoteId: true, workPlannedOn: true, parts: { select: { kind: true, refId: true } } },
  });
  const quoteRowId = order?.orderedQuoteId ?? order?.latestQuoteId ?? null;
  if (order === null || quoteRowId === null) return null;
  const quote = await prisma.spSmtQuote.findUnique({
    where: { id: quoteRowId },
    select: { id: true, quantity: true, ...SMT_SUPPLY_SELECT, suppliedPartLines: true, envelope: true },
  });
  if (quote === null || !isSmtAssembled(quote.processes)) return null;

  const requested = requestedSmtKinds(orderedSmtProcesses(quote));
  const refOf = (kind: string): bigint | undefined => order.parts.find((part) => part.kind === kind)?.refId;
  const [supplied, pcbPo, stencilPo, bom, checks] = await Promise.all([
    // 적어 둔 기록만 쓴다(boardLine) — Case 가 있는지는 발주서가 말한다.
    loadSmtSupplied(order.id, quote, { stencil: null, pcb: false }),
    requested.includes('pcb') ? boardPoOf(refOf('pcb')) : null,
    requested.includes('stencil') ? boardPoOf(refOf('stencil')) : null,
    bomOf(requested.includes('parts') ? refOf('parts') : undefined),
    prisma.spSmtWorkCheck.findMany({
      where: { orderRefId: order.id, quoteRefId: quote.id },
      select: { lineKey: true, partNo: true, needQty: true, note: true, actor: true, checkedAt: true },
    }),
  ]);
  const recordOf = (kind: 'pcb' | 'stencil'): SmtWorkBoardSource['record'] => supplied.find((row) => row.kind === kind) ?? null;
  const envelope = parseJson(quote.envelope);
  const sheet = readSmtWorkSheet(envelope, quote.quantity);
  const partsRequested = requested.includes('parts');
  const { lines, ncLines } = buildSmtWorkLines({
    sheet,
    partsRequested,
    ...bom,
    pcb: { requested: requested.includes('pcb'), po: pcbPo, record: recordOf('pcb') },
    stencil: { requested: requested.includes('stencil'), po: stencilPo, record: recordOf('stencil') },
    checks,
  });
  return {
    orderRowId: order.id,
    orderId: order.orderId,
    quoteRowId: quote.id,
    envelope,
    sheet,
    partsRequested,
    plannedOn: order.workPlannedOn,
    lines,
    ncLines,
    progress: smtWorkProgressOf(lines),
  };
}

/** 의뢰 행 번호 → 확인 진행. 「생산·납품」 목록이 자재 검수 칸의 줄에 붙인다(보이는 쪽의 것만 — 견적서를 통째로 읽는다). */
export async function loadSmtWorkProgress(orderRowIds: readonly bigint[]): Promise<Map<bigint, AdminSmtWorkProgressType>> {
  const out = new Map<bigint, AdminSmtWorkProgressType>();
  for (const id of new Set(orderRowIds)) {
    const core = await loadSmtWorkLines(id);
    if (core !== null) out.set(id, core.progress);
  }
  return out;
}
