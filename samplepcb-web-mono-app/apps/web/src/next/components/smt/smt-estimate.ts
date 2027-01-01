import { SMARTSMT_LINE_OFF_FORMULA, SMARTSMT_LINE_STATUS_LABELS, SMARTSMT_PARTS_BLOCK, SMARTSMT_SUPPLY_LABELS, smartsmtLabel } from '@sp/api-contract';
import { readSmtAnalysis } from './smt-analysis';
import { smtBlockNames } from './smt-badges';
import { readSmtDocument } from './smt-document';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtAmount, smtCount, smtUnitPrice } from './smt-format';
import { readSmtPartsCard } from './smt-parts';
import { readSmtPcb } from './smt-pcb';
import { readSmtSheet, type SmtSheetRow } from './smt-sheet';
import { readSmtStencil } from './smt-stencil';

// 「예상 견적」 창 — smteyes [예상 견적] 창(견적 미리보기)의 통합 견적서와 별첨 네 가지(PCB · BOM · 메탈마스크 · SMT 견적서)를
// 받은 견적서에서 읽는다(docs/SMARTSMT_INTEGRATION.md §12.16, smteyes 실측 2026-12-04 `.tmp/smteyes/qout*.txt`).
//
// smteyes 통합 견적서 표: 구분 · 구분 · 항목 · 적용 수량 · 단가 · 금액 · 비고(별첨). 줄은 PCB → PARTS(부품 구성 · 도급 · 고객 제공) →
//   메탈마스크 → PCBA(견적 줄을 묶음별로, 수량 0 인 미적용 줄과 고르지 않은 추가 작업은 뺀다) → 기타(간접비 · 기업이윤 · 배송).
// 별첨: PCB 견적서(표 1줄 + PCB 사양) · BOM 견적서(부품 줄 전부) · 메탈마스크 견적서 · SMT 견적서(묶음마다 소계).
// 통합 견적서의 PCBA 는 작업 단계(SMT 준비 · SMT 실장 · 후공정 …)마다 한 줄로 모으고, 줄마다의 식은 별첨 SMT 견적서에 둔다
//   (Figma 「통합 견적서」 2481:38665, 사용자 결정 2027-01-01 — 전에는 줄을 다 실어 3쪽까지 갔다).
// smteyes 와 다르게 바로잡아 보이는 것: PCB 수량 "1세트" → 장 수 · 메탈마스크 "고객 제공" → 안 시킴 · 간접비 · 기업이윤 "—" → 금액
//   (줄의 합 = 공급가액) · 이름 "NM-CTRL-V2" → 의뢰 이름 · 견적번호는 받은 견적의 번호(smteyes 미리보기는 열 때마다 새 번호).
// 금액은 받은 견적서 값이다(관리자 확정 합계는 문서가 한 줄 덧붙인다). 줄의 순서 · 묶음은 smt-sheet.ts 의 readSmtSheet 를 쓴다.

export type SmtEstimateKind = 'total' | 'pcb' | 'bom' | 'stencil' | 'smt';

export const SMT_ESTIMATE_TITLES: Readonly<Record<SmtEstimateKind, string>> = {
  total: '통합 견적서',
  pcb: 'PCB 견적서',
  bom: 'BOM 견적서',
  stencil: '메탈마스크 견적서',
  smt: 'SMT 견적서',
};

export interface SmtEstimateSpan {
  text: string;
  /** 아래로 합친 줄 수. */
  span: number;
}

/** 구분 · 구분 · 항목 … 꼴 표의 한 줄. g1 · g2 · attach 가 null 이면 위 칸에 합쳐진 줄이다. */
export interface SmtEstimateGroupRow {
  kind: 'line' | 'subtotal';
  g1: SmtEstimateSpan | null;
  g2: SmtEstimateSpan | null;
  name: string;
  /** 항목 옆 작은 표지(당사 구매 · 안 시킴 · 입력값 없음 …). */
  tag: string;
  tagTone: 'muted' | 'warn';
  /** 항목 아래 작은 글(식 · 설명). */
  sub: string;
  qty: string;
  unit: string;
  amount: string;
  amountWarn: boolean;
  /** 비고 칸 — 별첨으로 갈 견적서. kind 가 null 이면 빈 칸. */
  attach: { kind: SmtEstimateKind | null; span: number } | null;
}

/** No · 품명 · 규격 · 수량 · 단가 · 금액 꼴 표의 한 줄(PCB · BOM 견적서). */
export interface SmtEstimateListRow {
  no: number;
  name: string;
  marks: string[];
  spec: string;
  qty: string;
  unit: string;
  amount: string;
  /** 금액에 들지 않는 줄(NC · 합계 제외) — 옅게. */
  muted: boolean;
}

export interface SmtEstimateDoc {
  kind: SmtEstimateKind;
  title: string;
  grouped: SmtEstimateGroupRow[] | null;
  list: SmtEstimateListRow[] | null;
  /** PCB 사양(항목 · 값) — PCB 견적서만. */
  specs: [string, string][];
  supply: number | null;
  vat: number | null;
  total: number | null;
  /** 바닥의 "확인 필요" 글. 없으면 빈 글자. */
  pending: string;
  /** 표가 비었을 때의 말. */
  empty: string;
}

export interface SmtEstimateView {
  /** 의뢰 이름(header.title). */
  name: string | null;
  quoteId: string | null;
  quoteDate: string | null;
  validUntil: string | null;
  dueDate: string | null;
  dueDays: number | null;
  remark: string;
  remarkWarn: string;
  currency: string | null;
  /** 확정 금액이 없는 가견적인가 — "확정 견적은 담당자 검토 후 안내됩니다". */
  provisional: boolean;
  /** 통합 견적서의 합계가 추정 값인가(확정 금액은 없고 추정 금액이 있을 때). */
  estimated: boolean;
  docs: Record<SmtEstimateKind, SmtEstimateDoc>;
}

const refsOf = (value: unknown): string[] =>
  asArray(value).flatMap((ref) => (typeof ref === 'string' && ref !== '' ? [ref] : []));

/** SMT 견적서의 둘째 구분 — smteyes: SMT 준비 · SMT 실장 · 후공정 · 검사 · 프로그램 · 조립 · 포장(견적 줄 코드로 나눈다). */
const smtStage = (code: string, fallback: string): string => {
  if (code.startsWith('SMT-P') || code.startsWith('JIG-')) return 'SMT 준비';
  if (code.startsWith('SMT-')) return 'SMT 실장';
  if (code.startsWith('POST-')) return '후공정';
  if (code.startsWith('QA-')) return '검사 · 프로그램';
  if (code.startsWith('ASSY-')) return '조립';
  if (code.startsWith('PACK-')) return '포장';
  return fallback;
};

/** 견적서에 싣는 작업 줄인가 — 수량 0 인 줄(idle)과 고르지 않은 추가 작업("선택 안 함" 0원)은 뺀다. */
const isShownLine = (row: SmtSheetRow): boolean =>
  !row.idle && !(row.original === 0 && row.formula === SMARTSMT_LINE_OFF_FORMULA);

/** 통합 견적서의 단계 줄에 적는 작업 이름 수 — 나머지는 '외 N건'. */
const STAGE_NAMES_MAX = 3;

export function readSmtEstimate(envelope: Readonly<Record<string, unknown>>): SmtEstimateView {
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const currency = asText(header.currency);
  const money = (value: number | null): string => smtAmount(value, currency);
  const doc = readSmtDocument(envelope);
  const pcb = readSmtPcb(envelope);
  const parts = readSmtPartsCard(envelope);
  const stencil = readSmtStencil(envelope);
  const analysis = readSmtAnalysis(envelope);
  const sheet = readSmtSheet(envelope);
  const controls = asRecord(header.controls);
  const vatRate = asNumber(controls['policy.vat_rate']) ?? 10;
  const withVat = (supply: number | null): { supply: number | null; vat: number | null; total: number | null } => {
    if (supply === null) return { supply: null, vat: null, total: null };
    const vat = Math.round((supply * vatRate) / 100);
    return { supply, vat, total: supply + vat };
  };
  const rateText = (key: string): string => {
    const rate = asNumber(controls[key]);
    return rate === null ? '' : ` ${String(rate)}%`;
  };

  // ── 줄 만들기 ─────────────────────────────────────────────────────────────
  const plain = (name: string, over: Partial<SmtEstimateGroupRow> = {}): SmtEstimateGroupRow => ({
    kind: 'line',
    g1: null,
    g2: null,
    name,
    tag: '',
    tagTone: 'muted',
    sub: '',
    qty: '—',
    unit: '—',
    amount: '—',
    amountWarn: false,
    attach: null,
    ...over,
  });
  const lineRow = (row: SmtSheetRow, over: Partial<SmtEstimateGroupRow> = {}): SmtEstimateGroupRow =>
    plain(row.item, {
      tag: row.status === null || row.status === '' ? '' : smartsmtLabel(SMARTSMT_LINE_STATUS_LABELS, row.status),
      tagTone: row.status === 'ESTIMATED_PITCH' ? 'muted' : 'warn',
      sub: row.formula,
      qty: row.count === null ? '—' : `${smtCount(row.count)} ${row.countUnit}`.trim(),
      unit: row.unitPrice === null ? '—' : money(row.unitPrice),
      amount: row.original === null ? '미정' : money(row.original),
      amountWarn: row.original === null,
      ...over,
    });
  /** 묶음의 첫 줄에 구분(g1 · g2) · 별첨 칸을 얹는다. */
  const block = (
    g1: string | null,
    g2: string,
    rows: SmtEstimateGroupRow[],
    attach?: SmtEstimateKind | null,
  ): SmtEstimateGroupRow[] =>
    rows.map((row, index) =>
      index === 0
        ? {
            ...row,
            g1: g1 === null ? row.g1 : { text: g1, span: rows.length },
            g2: { text: g2, span: rows.length },
            attach: attach === undefined ? row.attach : { kind: attach, span: rows.length },
          }
        : row,
    );
  /** 여러 묶음을 한 첫째 구분으로 — 첫 줄의 g1 · 별첨이 전체를 덮는다. */
  const under = (g1: string, groups: SmtEstimateGroupRow[][], attach?: SmtEstimateKind | null): SmtEstimateGroupRow[] => {
    const rows = groups.flat();
    return rows.map((row, index) =>
      index === 0
        ? { ...row, g1: { text: g1, span: rows.length }, attach: attach === undefined ? row.attach : { kind: attach, span: rows.length } }
        : row,
    );
  };
  const subtotal = (label: string, rows: readonly SmtSheetRow[]): SmtEstimateGroupRow => {
    const known = rows.reduce((sum, row) => sum + (row.original ?? 0), 0);
    const unknown = rows.filter((row) => row.original === null).length;
    return plain(label, {
      kind: 'subtotal',
      g2: { text: '', span: 1 },
      amount: unknown > 0 ? `확인 필요 ${String(unknown)}건 + ${money(known)}` : money(known),
      amountWarn: unknown > 0,
    });
  };

  /** 통합 견적서의 PCBA 한 묶음 — 작업 단계마다 한 줄(금액은 그 단계 줄의 합, 금액 없는 줄은 표지로). */
  const stageRows = (rows: readonly SmtSheetRow[], fallback: string): SmtEstimateGroupRow[] => {
    const stages = new Map<string, SmtSheetRow[]>();
    for (const row of rows) {
      const stage = smtStage(row.key, fallback);
      stages.set(stage, [...(stages.get(stage) ?? []), row]);
    }
    return [...stages].map(([stage, lines]) => {
      const unknown = lines.filter((row) => row.original === null).length;
      const names = lines.slice(0, STAGE_NAMES_MAX).map((row) => row.item).join(' · ');
      return plain(stage, {
        tag: unknown === 0 ? '' : `금액 미정 ${String(unknown)}건`,
        tagTone: 'warn',
        sub: lines.length > STAGE_NAMES_MAX ? `${names} 외 ${String(lines.length - STAGE_NAMES_MAX)}건` : names,
        qty: `${String(lines.length)}건`,
        amount: unknown === lines.length ? '미정' : money(lines.reduce((sum, row) => sum + (row.original ?? 0), 0)),
        amountWarn: unknown > 0,
      });
    });
  };

  const stencilGroup = sheet.groups.find((group) => group.rows.some((row) => row.key.startsWith('STN-'))) ?? null;
  const assemblyGroups = sheet.groups.filter((group) => group !== stencilGroup);
  const stencilTag = stencil === null ? '' : stencil.ordered ? smartsmtLabel(SMARTSMT_SUPPLY_LABELS, stencil.supply ?? '') : '안 시킴';

  // ── 통합 견적서 ───────────────────────────────────────────────────────────
  const totalRows: SmtEstimateGroupRow[] = [];
  if (pcb !== null) {
    totalRows.push(
      ...block(
        'PCB',
        'PCB 제작',
        [
          plain(pcb.summary === '' ? 'PCB' : pcb.summary, {
            tag: !pcb.ordered ? '안 시킴' : pcb.amount === null ? (pcb.reason === 'KIND_NOT_PRICED' ? '담당자 견적' : '금액 미정') : '당사 구매',
            tagTone: pcb.ordered && pcb.amount === null ? 'warn' : 'muted',
            qty: pcb.qty === null ? '—' : `${String(pcb.qty)}장`,
            unit: pcb.unitPrice === null ? '—' : money(pcb.unitPrice),
            amount: pcb.ordered && pcb.amount !== null ? money(pcb.amount) : '—',
          }),
        ],
        'pcb',
      ),
    );
  }
  const partsBlock = asArray(asRecord(quote.integrated).blocks).find((entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK);
  const partLines = asArray(asRecord(asRecord(partsBlock).detail).lines).filter(isRecord);
  if (parts !== null) {
    const buyQty = partLines.reduce((sum, line) => sum + (asNumber(line.qty) ?? 0), 0);
    totalRows.push(
      ...block(
        'PARTS',
        '부품 구성',
        parts.ordered
          ? [
              plain(`${String(parts.total.lines)}종 · REF ${String(parts.total.refs)}개`, {
                sub: partLines.length === 0 ? '' : `구매 수량 합 ${smtCount(buyQty)} EA`,
              }),
              plain('도급', {
                tag: '당사 구매',
                sub: parts.unpriced.lines > 0 ? `가격 없음 ${String(parts.unpriced.lines)}종은 금액에 없음` : '',
                qty: parts.sets === null ? '—' : `${String(parts.sets)} SET`,
                unit: parts.perSet === null ? '—' : money(Math.round(parts.perSet)),
                amount: parts.amount === null ? '미정' : money(parts.amount),
                amountWarn: parts.amount === null,
              }),
              plain('고객 제공', { qty: parts.customer.lines === 0 ? 'NO' : `${String(parts.customer.lines)}종`, amount: money(0) }),
            ]
          : [plain('부품', { tag: '안 시킴' })],
        'bom',
      ),
    );
  }
  if (stencilGroup !== null) {
    totalRows.push(
      ...block(
        '메탈마스크',
        '메탈마스크 제작',
        stencilGroup.rows.filter((row) => !row.idle).map((row) => lineRow(row, { tag: stencilTag })),
        'stencil',
      ),
    );
  }
  const assemblyBlocks = assemblyGroups
    .map((group) => block(null, group.label, stageRows(group.rows.filter(isShownLine), group.label)))
    .filter((rows) => rows.length > 0);
  if (assemblyBlocks.length > 0) totalRows.push(...under('PCBA', assemblyBlocks, 'smt'));

  const indirect = asNumber(quote.indirect_cost) ?? asNumber(quote.estimated_indirect_cost);
  const profit = asNumber(quote.profit) ?? asNumber(quote.estimated_profit);
  const markupRows = (): SmtEstimateGroupRow[] => [
    plain('간접비', { sub: `직접공정비 × 간접비율${rateText('markup.indirect_cost_rate')}`, qty: '1회', amount: indirect === null ? '미정' : money(indirect), amountWarn: indirect === null }),
    plain('기업이윤', { sub: `(직접공정비 + 간접비) × 기업이윤율${rateText('markup.profit_rate')}`, qty: '1회', amount: profit === null ? '미정' : money(profit), amountWarn: profit === null }),
  ];
  const hasLines = sheet.groups.length > 0;
  const etcRows = [
    ...(hasLines ? markupRows() : []),
    ...sheet.extras.map((row) =>
      plain(row.item, { qty: '1회', amount: row.original === null ? '미정' : money(row.original), amountWarn: row.original === null }),
    ),
  ];
  if (etcRows.length > 0) totalRows.push(...block('기타', '기타', etcRows, null));

  // ── SMT 견적서 — 묶음(소계)마다 둘째 구분을 코드로 나누고 끝에 소계 ─────────
  const smtBlocks: SmtEstimateGroupRow[][] = [];
  for (const group of assemblyGroups) {
    const shown = group.rows.filter(isShownLine);
    if (shown.length === 0) continue;
    let run: SmtSheetRow[] = [];
    let stage = '';
    const flush = (): void => {
      if (run.length > 0) smtBlocks.push(block(null, stage, run.map((row) => lineRow(row))));
      run = [];
    };
    for (const row of shown) {
      const next = smtStage(row.key, group.label);
      if (next !== stage) flush();
      stage = next;
      run.push(row);
    }
    flush();
    smtBlocks.push([subtotal(`${group.label} 소계`, shown)]);
  }
  const smtRows = smtBlocks.length === 0 ? [] : under('PCBA', smtBlocks);
  if (hasLines) smtRows.push(...block('기타', '원가 · 이윤', markupRows()));
  const unknownSmt = assemblyGroups.flatMap((group) => group.rows.filter((row) => row.original === null).map((row) => row.item));
  const smtSupply = asNumber(quote.supply_price) ?? asNumber(quote.estimated_supply_price);

  // ── 메탈마스크 견적서 ─────────────────────────────────────────────────────
  const stencilShown = stencilGroup?.rows ?? [];
  const stencilRows =
    stencilShown.length === 0
      ? []
      : [
          ...block('메탈마스크', '메탈마스크', stencilShown.map((row) => lineRow(row, { tag: stencilTag }))),
          { ...subtotal('메탈마스크 소계', stencilShown), g1: { text: '', span: 1 } },
        ];
  const stencilAmount = stencil?.ordered === true ? stencilShown.reduce<number | null>((sum, row) => (sum === null || row.original === null ? null : sum + row.original), 0) : null;

  // ── PCB 견적서 ────────────────────────────────────────────────────────────
  const specOf = (label: string): string => pcb?.spec.find((field) => field.label === label)?.value ?? '';
  const pcbList: SmtEstimateListRow[] =
    pcb === null
      ? []
      : [
          {
            no: 1,
            name: pcb.gerberFile ?? doc.title ?? 'PCB',
            marks: pcb.ordered ? (pcb.amount === null ? [pcb.reason === 'KIND_NOT_PRICED' ? '담당자 견적' : '금액 미정'] : []) : ['안 시킴'],
            spec: [specOf('PCB재료'), specOf('PCB층수') === '' ? '' : `${specOf('PCB층수')}L`, pcb.qty === null ? '' : `${String(pcb.qty)}pcs`].filter((part) => part !== '').join(' / '),
            qty: pcb.qty === null ? '—' : String(pcb.qty),
            unit: pcb.unitPrice === null ? '—' : money(pcb.unitPrice),
            amount: pcb.ordered && pcb.amount !== null ? money(pcb.amount) : '—',
            muted: false,
          },
        ];

  // ── BOM 견적서 — 부품 줄 전부(NC · 합계 제외 줄은 표지와 함께 옅게) ────────
  const bomList: SmtEstimateListRow[] = partLines.map((line, index) => {
    const nc = line.mount === 'NC';
    const excluded = line.match === 'EXCLUDED';
    const amount = asNumber(line.amount);
    const refs = refsOf(line.refs);
    const qty = asNumber(line.qty);
    return {
      no: index + 1,
      name: (asText(line.name) ?? '') === '' ? refs.join(', ') || '—' : (asText(line.name) ?? ''),
      marks: [nc ? 'NC · 구매 제외' : null, excluded ? '합계 제외' : null, !nc && !excluded && amount === null ? '가격 없음' : null].filter((mark): mark is string => mark !== null),
      spec: asText(line.spec) ?? '',
      qty: qty === null ? '—' : `${smtCount(qty)} EA`,
      unit: smtUnitPrice(asNumber(line.unit_price), currency),
      amount: amount === null ? '—' : money(amount),
      muted: nc || excluded,
    };
  });

  const emptyDoc = (kind: SmtEstimateKind): SmtEstimateDoc => ({
    kind,
    title: SMT_ESTIMATE_TITLES[kind],
    grouped: null,
    list: null,
    specs: [],
    supply: null,
    vat: null,
    total: null,
    pending: '',
    empty: '',
  });

  return {
    name: doc.title,
    quoteId: doc.quoteId,
    quoteDate: doc.quoteDate,
    validUntil: doc.validUntil,
    dueDate: doc.dueDate,
    dueDays: doc.dueDays,
    remark: doc.remark,
    remarkWarn: doc.remarkWarn,
    currency,
    provisional: analysis?.confirmed !== true,
    estimated: analysis?.estimated ?? false,
    docs: {
      total: {
        ...emptyDoc('total'),
        grouped: totalRows,
        supply: analysis?.supply ?? null,
        vat: analysis?.vat ?? null,
        total: analysis?.total ?? null,
        pending: analysis === null || analysis.blockedBy.length === 0 ? '' : smtBlockNames(analysis.blockedBy),
        empty: '견적 줄이 없는 견적서입니다.',
      },
      pcb: {
        ...emptyDoc('pcb'),
        list: pcbList,
        specs: pcb === null ? [] : pcb.spec.map((field): [string, string] => [field.label, field.value]),
        ...withVat(pcb?.ordered === true ? pcb.amount : null),
        pending: pcb?.ordered === true && pcb.amount === null ? 'PCB 금액' : '',
        empty: 'PCB 가 없는 견적서입니다.',
      },
      bom: {
        ...emptyDoc('bom'),
        list: bomList,
        ...withVat(parts?.ordered === true ? parts.amount : null),
        pending: parts !== null && parts.ordered && parts.unpriced.lines > 0 ? `가격 없는 부품 ${String(parts.unpriced.lines)}종` : '',
        empty: parts?.ordered === false ? '부품을 시키지 않은 주문입니다.' : '이 견적서(판 11 앞)에는 부품 줄이 없습니다.',
      },
      stencil: {
        ...emptyDoc('stencil'),
        grouped: stencilRows,
        ...withVat(stencilAmount),
        empty: '메탈마스크 줄이 없는 견적서입니다.',
      },
      smt: {
        ...emptyDoc('smt'),
        grouped: smtRows,
        supply: smtSupply,
        vat: asNumber(quote.vat) ?? asNumber(quote.estimated_vat),
        total: asNumber(quote.total) ?? asNumber(quote.estimated_total),
        pending: unknownSmt.join(' · '),
        empty: 'SMT 견적 줄이 없는 견적서입니다.',
      },
    },
  };
}
