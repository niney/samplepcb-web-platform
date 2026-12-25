import {
  SMARTSMT_ASSEMBLY_SIDES_LABELS,
  SMARTSMT_CHECK_LABELS,
  SMARTSMT_FILE_PART_LABELS,
  SMARTSMT_LINE_GROUP_LABELS,
  SMARTSMT_ORDER_SCENARIO_LABELS,
  SMARTSMT_PACKING_MODE_LABELS,
  SMARTSMT_PART_MATCH_LABELS,
  SMARTSMT_PARTS_BLOCK,
  SMARTSMT_PROCESS_LABELS,
  SMARTSMT_REFLOW_LABELS,
  SMARTSMT_SUPPLY_LABELS,
  SMT_SUPPLY_MODE_LABELS,
  smartsmtLabel,
  type AdminSmtSupplyModeType,
} from '@sp/api-contract';
import { readSmtAddons } from './smt-addons';
import { readSmtAnalysis, type SmtCheckItem } from './smt-analysis';
import { readSmtAssembly } from './smt-assembly';
import { readSmtDocument } from './smt-document';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtAmount, smtCount } from './smt-format';
import { readSmtHandSolder } from './smt-handsolder';
import { readSmtNc } from './smt-nc';
import { readSmtPartsCard, splitSmtPartLines } from './smt-parts';
import { readSmtPcb } from './smt-pcb';
import { readSmtPcba } from './smt-pcba';
import { readSmtStencil } from './smt-stencil';

// 「관리자 검토서」 — smteyes 「제조 분석 리포트」(PDF 13쪽)와 같은 짜임의 문서를 받은 견적서만으로 만든다
// (docs/SMARTSMT_INTEGRATION.md §12.15, 대조는 §12.14). 주문 내용 카드들의 읽기 모듈을 그대로 조합한다 — 숫자가 화면 카드와 같다.
//
// SmartSMT 검토서와 다르게 한 것(사용자 결정 2026-12-04, 권장안):
//   · 판정("조건부 주문 가능 / 주문 가능")은 문구만 빌리고 규칙은 「분석 결과」의 확인 필요 건수다(0건 = 주문 가능).
//   · 금액 미반영 부품은 우리가 살 줄만 센다(SmartSMT 는 NC 줄을 섞어 40종 — 우리는 35종 + NC 별도).
//   · 「도급」 종수는 우리가 사서 싣는 줄만이다(§31.5) — SmartSMT 는 미실장 줄까지 도급에 넣는다. 전체 = 당사 구매 + 고객 사급 + NC + 검색 제외.
//   · 최종 금액에 배송 줄을 넣어 줄의 합 = 공급가가 되게 한다. 견적번호는 받은 견적의 번호(SmartSMT 는 내려받을 때마다 새 번호).
//   · 금액은 받은 견적서 값. 관리자가 확정한 합계는 문서(SmtReportDoc)가 한 줄 덧붙인다.
// 견적서에 없어 못 채우는 칸(그림 · Gerber 실측 · 부품 선정 5분류 · 면별 수 · Any Vendor · 스텐실 면/두께)은 "견적서에 없음"으로 남긴다.

export type SmtReportTone = 'ok' | 'warn' | 'muted' | 'strong';

export interface SmtReportCell {
  text: string;
  tone?: SmtReportTone | undefined;
  /** 상태 표지(둥근 배지)로 그린다. */
  badge?: boolean | undefined;
}

export interface SmtReportTable {
  key: string;
  title: string;
  /** 제목 오른쪽의 작은 글. */
  side?: string | undefined;
  head: string[];
  rows: SmtReportCell[][];
  /** 오른쪽 맞춤 열(0부터). */
  right?: number[] | undefined;
  /** 열 너비(mm) — null 은 남는 폭. */
  widths?: (number | null)[] | undefined;
  /** 줄이 없을 때의 말. */
  empty?: string | undefined;
}

export interface SmtReportNote {
  text: string;
  tone?: SmtReportTone | undefined;
}

export interface SmtReportStat {
  value: string;
  label: string;
}

export interface SmtReportSection {
  key: string;
  title: string;
  side?: string | undefined;
  stats?: SmtReportStat[] | undefined;
  notes?: SmtReportNote[] | undefined;
  tables: SmtReportTable[];
}

export interface SmtReportView {
  quoteId: string | null;
  quoteDate: string | null;
  /** 머리 한 줄 — 의뢰 이름 · 세트 · 주문 구분 · 통화. */
  headline: string;
  verdict: { text: string; note: string; ok: boolean };
  total: number | null;
  supply: number | null;
  vat: number | null;
  estimated: boolean;
  currency: string | null;
  stats: SmtReportStat[];
  /** 주문 확정 전 확인할 것 — 「분석 결과」의 확인 필요 항목(묶음: 글). */
  confirm: string[];
  sections: SmtReportSection[];
  /** SmartSMT 검토서와 다르게 센 곳 · 견적서에 없어 못 채운 것. */
  differs: string[];
  missing: string[];
}

const MISSING = '견적서에 없음';
const c = (text: string, tone?: SmtReportTone): SmtReportCell => ({ text, tone });
const badge = (text: string, tone: SmtReportTone): SmtReportCell => ({ text, tone, badge: true });
const missing = (): SmtReportCell => c(MISSING, 'muted');

const refsOf = (value: unknown): string[] =>
  asArray(value).flatMap((ref) => (typeof ref === 'string' && ref !== '' ? [ref] : []));

const MATCH_ORDER: readonly string[] = ['MATCHED', 'REVIEW', 'UNMATCHED', 'NOSTOCK'];
const matchRank = (code: string): number => {
  const index = MATCH_ORDER.indexOf(code);
  return index === -1 ? MATCH_ORDER.length : index;
};

/** 문서 확인 목록(checks)에서 온 항목인가 — 「분석 결과」가 덧붙인 항목(가격 없음 · 금액 없는 줄 …)과 가른다. */
const isCheckItem = (item: SmtCheckItem): boolean => item.key in SMARTSMT_CHECK_LABELS || item.key.startsWith('load_failed_');

/** supply — 상세의 「조달 방식」(서버 판정, §15 · §25). 견적서의 parts_supply 는 주문 단위 값이라 고객이 줄마다 사급으로 바꿔도 '도급' 그대로다. */
export function readSmtReport(envelope: Readonly<Record<string, unknown>>, supply: readonly AdminSmtSupplyModeType[]): SmtReportView {
  const partsSupply = supply.find((item) => item.kind === 'parts') ?? null;
  const partsByCustomer = partsSupply?.mode === 'customer';
  const header = asRecord(envelope.header);
  const quote = asRecord(envelope.quote);
  const currency = asText(header.currency);
  const money = (value: number | null): string => smtAmount(value, currency);

  const doc = readSmtDocument(envelope);
  const pcb = readSmtPcb(envelope);
  const nc = readSmtNc(envelope);
  const parts = readSmtPartsCard(envelope);
  const assembly = readSmtAssembly(envelope);
  const stencil = readSmtStencil(envelope);
  const handSolder = readSmtHandSolder(envelope);
  const addons = readSmtAddons(envelope);
  const analysis = readSmtAnalysis(envelope);
  const pcba = readSmtPcba(envelope);

  const lines = asArray(quote.lines).filter(isRecord);
  const partsBlock = asArray(asRecord(quote.integrated).blocks).find((entry) => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK);
  const allPartLines = asArray(asRecord(asRecord(partsBlock).detail).lines).filter(isRecord);
  const { buy: buyLines, customer: customerLines, nc: ncLines, excluded: excludedLines } = splitSmtPartLines(allPartLines);
  const unpricedLines = buyLines.filter((line) => asNumber(line.amount) === null);
  const customerRefs = allPartLines.length === 0 ? (parts?.customer.refs ?? []) : customerLines.flatMap((line) => refsOf(line.refs));
  const customerCount = allPartLines.length === 0 ? (parts?.customer.lines ?? 0) : customerLines.length;
  const customerText = customerLines.length === 0 ? null : `고객 사급 ${String(customerLines.length)}종`;
  const ncText = ncLines.length === 0 ? null : `NC ${String(ncLines.length)}종`;
  const excludedText = excludedLines.length === 0 ? null : `검색 제외 ${String(excludedLines.length)}종`;
  const quantities = asRecord(header.quantities);
  const totalSets = asNumber(quantities.total_set_qty) ?? asNumber(quantities.set_qty);
  const spareSets = asNumber(quantities.spare_set_qty);
  const buckets = asRecord(asRecord(quote.part_counts).buckets);
  const checks = isRecord(quote.checks) ? quote.checks : null;

  // ── 확인 항목 · 판정 ──────────────────────────────────────────────────────
  const groups = analysis?.groups ?? [];
  const issues = groups.reduce((sum, group) => sum + group.issues, 0);
  const issueGroups = groups.filter((group) => group.issues > 0);
  const confirm = issueGroups.flatMap((group) =>
    group.items
      .filter((item) => item.tone === 'warn')
      .map((item) => `${group.title}: ${item.label}${item.value === '' ? '' : ` — ${item.value}`}`),
  );
  const checkWarns = groups.flatMap((group) => group.items.filter((item) => isCheckItem(item) && item.tone === 'warn'));
  const checkItems = groups.flatMap((group) => group.items.filter(isCheckItem));

  // ── 주문 내역 요약 ────────────────────────────────────────────────────────
  const processes = Array.isArray(header.processes) ? refsOf(header.processes) : null;
  const orderRows: SmtReportCell[][] = [
    [
      c('1'),
      c(`${pcba?.orderType ?? '주문'} 수량`),
      c(totalSets === null ? '—' : `${String(totalSets)} 세트`),
      c([spareSets !== null && spareSets > 0 ? `여분 ${String(spareSets)}` : null, pcb?.qty === null || pcb?.qty === undefined ? null : `PCB ${String(pcb.qty)}장`].filter((part) => part !== null).join(', ')),
    ],
    [
      c('2'),
      c('주문 구성'),
      c(processes === null ? '전부 (PCB + 부품 + 메탈마스크 + SMT)' : processes.map((p) => smartsmtLabel(SMARTSMT_PROCESS_LABELS, p)).join(' + ')),
      c(''),
    ],
    [
      c('3'),
      c('희망 납품일'),
      c(doc.dueDate ?? '—'),
      doc.dueDays !== null && doc.dueDays < 0
        ? c(`견적일(${doc.quoteDate ?? ''})보다 ${String(Math.abs(doc.dueDays))}일 앞 — 확인 필요`, 'warn')
        : c(''),
    ],
  ];

  // ── 견적 상태 요약 ────────────────────────────────────────────────────────
  const sizeText = pcb?.spec.find((field) => field.label.startsWith('크기'))?.value ?? null;
  const statusRows: SmtReportCell[][] = [];
  if (pcb !== null) {
    statusRows.push([
      c('PCB 제작'),
      !pcb.ordered ? badge('안 시킴', 'muted') : pcb.amount === null || pcb.warnings.length > 0 ? badge('조건부', 'warn') : badge('확인', 'ok'),
      c([pcb.summary, sizeText].filter((part) => part !== null && part !== '').join(', ')),
      c(
        !pcb.ordered
          ? ''
          : pcb.amount === null
            ? pcb.reason === 'KIND_NOT_PRICED'
              ? '담당자 견적 — PCB 금액은 합계에 없음'
              : 'PCB 금액 미정'
            : (pcb.warnings[0] ?? ''),
      ),
    ]);
  }
  if (parts !== null) {
    statusRows.push([
      c('자재 조달'),
      partsByCustomer ? badge('사급', 'muted') : !parts.ordered ? badge('안 시킴', 'muted') : parts.unpriced.lines > 0 ? badge('확인 필요', 'warn') : badge('확인', 'ok'),
      c(
        !parts.ordered
          ? ''
          : parts.split === null
            ? `${String(parts.total.lines)}종 · 가격 없음 ${String(parts.unpriced.lines)}종`
            : [
                `${customerText === null ? '실장' : '당사 구매'} ${String(buyLines.length)}종 중 ${String(unpricedLines.length)}종 금액 미반영`,
                customerText,
                ncText === null ? null : `${ncText} 별도`,
              ]
                .filter((part) => part !== null)
                .join(' · '),
      ),
      c(parts.ordered && parts.unpriced.lines > 0 ? '가격 없는 부품은 부품 금액에 들어 있지 않음 — 품번 · 대체품 · 재고 확인' : ''),
    ]);
  }
  if (assembly !== null) {
    const unknownNames = lines
      .filter((line) => (asText(line.code) ?? '').startsWith('SMT-') && asNumber(line.amount) === null)
      .map((line) => asText(line.item) ?? '');
    const bga = asNumber(asRecord(asRecord(quote.part_counts).groups).bga) ?? 0;
    const smallChip = asNumber(asRecord(quote.small_chip).count) ?? 0;
    statusRows.push([
      c('SMT 실장'),
      unknownNames.length > 0 || assembly.pitchUnknown !== null ? badge('확인 필요', 'warn') : badge('확인', 'ok'),
      c(`${smtCount(assembly.pointsPerPcba)}점, BGA ${String(bga)}개, 소형 칩 ${String(smallChip)}점`),
      c(
        [
          unknownNames.length > 0 ? `금액 없는 줄 ${String(unknownNames.length)}건(${unknownNames.join(' · ')})` : null,
          assembly.pitchUnknown === null ? null : `피치 미확인 ${assembly.pitchUnknown.refs.join(', ')}`,
        ]
          .filter((part) => part !== null)
          .join(' / '),
      ),
    ]);
  }
  statusRows.push([
    c('데이터 정합성'),
    checks === null ? badge('모름', 'muted') : checkWarns.length > 0 ? badge('확인 필요', 'warn') : badge('확인', 'ok'),
    c(
      `${checks === null ? '문서 확인 목록 없음(판 12 부터 옴)' : `확인 필요 ${String(checkWarns.length)}항목`}${nc === null ? '' : ` / NC ${String(nc.refCount)}개`}`,
    ),
    c('받은 견적서 기준'),
  ]);

  const summary: SmtReportSection = {
    key: 'summary',
    title: '주문 · 견적 요약',
    tables: [
      { key: 'order', title: '주문 내역 요약', head: ['No', '목록', '주문 내용', '비고'], rows: orderRows, widths: [10, 30, 62, null] },
      {
        key: 'status',
        title: '견적 상태 요약',
        side: '견적서로 셀 수 있는 것',
        head: ['구분', '상태', '분석 결과', '견적 · 납기 영향'],
        rows: statusRows,
        widths: [26, 22, 62, null],
      },
    ],
  };

  // ── 1. 주문 및 PCB 분석 ───────────────────────────────────────────────────
  const partsSupplyText =
    partsSupply === null
      ? '—'
      : `${SMT_SUPPLY_MODE_LABELS[partsSupply.mode]}${partsSupply.mode === 'turnkey' ? ' (구매 대행)' : partsSupply.customerLines === null ? '' : ` (고객 제공 ${String(partsSupply.customerLines)}종)`}`;
  const sides = asText(header.assembly_sides);
  const reflow = asText(header.reflow_atmosphere);
  const packing = asText(header.packing_mode);
  const extraWork = [
    handSolder !== null && (handSolder.amount ?? 0) > 0 ? '수삽 및 수동 납땜' : null,
    ...(addons?.items.filter((item) => item.state === 'selected' && item.label !== '질소 리플로우').map((item) => item.label) ?? []),
  ].filter((part): part is string => part !== null);
  const conditionRows: SmtReportCell[][] = [
    [c('부품 공급'), c(partsSupplyText), c('')],
    [c('실장 면'), c(sides === null ? '—' : smartsmtLabel(SMARTSMT_ASSEMBLY_SIDES_LABELS, sides)), c('면별(Top · Bottom) 점수는 견적서에 없음', 'muted')],
    [c('리플로우'), c(reflow === null ? '—' : smartsmtLabel(SMARTSMT_REFLOW_LABELS, reflow)), c('')],
    [c('검사 · 추가 공정'), c(extraWork.length === 0 ? '없음' : extraWork.join(' · ')), c(addons?.items.some((item) => item.amount === null) === true ? '고른 작업 가운데 요율이 없어 금액이 빈 줄이 있다(세척)' : '', 'muted')],
    [c('포장'), c(packing === null ? '—' : smartsmtLabel(SMARTSMT_PACKING_MODE_LABELS, packing)), c('')],
  ];
  // 사양은 두 칸씩 한 줄에(항목 · 사양 · 항목 · 사양) — SmartSMT 검토서는 한 줄에 하나라 한 쪽을 다 쓴다.
  const stencilValue = stencil === null ? '' : `${stencil.sidesText ?? ''} ${stencil.sets === null ? '' : `${String(stencil.sets)} SET`}`.trim();
  const stencilText = stencil === null ? '—' : stencil.ordered ? stencilValue : '안 시킴';
  const specFields: [string, string][] =
    pcb === null ? [] : [['제작 규격', pcb.kind ?? '—'], ...pcb.spec.map((field): [string, string] => [field.label, field.value]), ['메탈마스크', stencilText]];
  const specRows: SmtReportCell[][] = [];
  for (let index = 0; index < specFields.length; index += 2) {
    const left = specFields[index];
    const right = specFields[index + 1];
    if (left === undefined) break;
    specRows.push([c(left[0], 'muted'), c(left[1]), c(right?.[0] ?? '', 'muted'), c(right?.[1] ?? '')]);
  }
  const files = asArray(header.files).filter(isRecord);
  const measured = pcb?.measured ?? null;
  const gerberRows: SmtReportCell[][] = [
    [
      c('분석 파일'),
      c(files.length === 0 ? '—' : files.map((file) => `${smartsmtLabel(SMARTSMT_FILE_PART_LABELS, asText(file.part) ?? '')}: ${asText(file.name) ?? '—'}`).join(' / ')),
      c(''),
    ],
    [
      c('크기 · 구리층 (실측)'),
      measured === null || (measured.widthMm === null && measured.copperCount === null)
        ? missing()
        : c(
            [
              measured.widthMm === null || measured.heightMm === null ? null : `${String(measured.widthMm)} × ${String(measured.heightMm)} mm`,
              measured.copperCount === null ? null : `구리층 ${String(measured.copperCount)}층`,
            ]
              .filter((part) => part !== null)
              .join(', '),
          ),
      c(measured === null ? 'PCB 값이 나온 주문에만 온다' : '', 'muted'),
    ],
    [c('드릴 합계 · 지름별 수 · 최소 홀'), missing(), c('SmartSMT 검토서에만 있다', 'muted')],
    [c('관통 / 비관통 홀'), missing(), c('SmartSMT 검토서에만 있다', 'muted')],
  ];
  const pcbSection: SmtReportSection = {
    key: 'pcb',
    title: '1. 주문 및 PCB 분석',
    side: '입력 조건과 받은 견적서',
    notes: (pcb?.warnings ?? []).map((text) => ({ text, tone: 'warn' as const })),
    tables: [
      { key: 'conditions', title: '주문 조건', head: ['항목', '내용', '비고'], rows: conditionRows, widths: [34, 62, null] },
      {
        key: 'spec',
        title: 'PCB 제작 사양',
        side: [pcb?.ordered === false ? 'PCB 를 시키지 않은 주문' : null, pcb?.qtyBasis ?? null].filter((part) => part !== null).join(' · ') || undefined,
        head: ['항목', '사양', '항목', '사양'],
        rows: specRows,
        widths: [30, 62, 30, null],
        empty: 'PCB 사양이 없는 견적서입니다.',
      },
      { key: 'gerber', title: 'Gerber 분석 결과', head: ['분석 항목', '결과', '비고'], rows: gerberRows, widths: [44, 78, null] },
    ],
  };

  // ── 2. BOM 분석 ───────────────────────────────────────────────────────────
  const matchGroups = new Map<string, { lines: number; priced: number; unpricedRefs: string[]; unpriced: number }>();
  for (const line of buyLines) {
    const code = asText(line.match) ?? '';
    const group = matchGroups.get(code) ?? { lines: 0, priced: 0, unpricedRefs: [], unpriced: 0 };
    group.lines += 1;
    if (asNumber(line.amount) === null) {
      group.unpriced += 1;
      group.unpricedRefs.push(refsOf(line.refs).join(', '));
    } else {
      group.priced += 1;
    }
    matchGroups.set(code, group);
  }
  const bomRows: SmtReportCell[][] = [...matchGroups.entries()]
    .sort((a, b) => matchRank(a[0]) - matchRank(b[0]))
    .map(([code, group]) => [
      c(smartsmtLabel(SMARTSMT_PART_MATCH_LABELS, code)),
      c(`${String(group.lines)}종`),
      c(`${String(group.priced)}종`),
      c(`${String(group.unpriced)}종`, group.unpriced > 0 ? 'warn' : undefined),
      c(group.unpricedRefs.length === 0 ? '—' : group.unpricedRefs.join(' / ')),
    ]);
  if (customerLines.length > 0) {
    bomRows.push([c('고객 사급'), c(`${String(customerLines.length)}종`), c('—'), c('—'), c('고객이 보냄 — 구매하지 않음(3장)', 'muted')]);
  }
  if (ncLines.length > 0) {
    bomRows.push([c('NC (실장 안 함)'), c(`${String(ncLines.length)}종`), c('—'), c('—'), c('구매 · 실장 제외 — 4장의 NC 표', 'muted')]);
  }
  if (excludedLines.length > 0) {
    // PCB 행처럼 자리가 없는 줄도 있고, 값에 NC 라고 적혔지만 미실장으로는 오지 않은 줄도 있다(#195 의 C16 · C17) — 뒤의 것은 실장하는지 봐야 한다(§23.6).
    const refs = excludedLines.flatMap((line) => refsOf(line.refs));
    bomRows.push([
      c('검색 제외'),
      c(`${String(excludedLines.length)}종`),
      c('—'),
      c('—'),
      refs.length === 0 ? c('부품이 아닌 줄(PCB 행 등) — 구매하지 않음', 'muted') : c(`SmartSMT 가 구매에서 뺀 줄 — 실장하는지 확인: ${refs.join(', ')}`, 'warn'),
    ]);
  }
  const unpricedRefCount = unpricedLines.reduce((sum, line) => sum + refsOf(line.refs).length, 0);
  const bomSection: SmtReportSection = {
    key: 'bom',
    title: '2. BOM 분석',
    side: '부품 줄(품번 · 수량 · 단가 · 검색 결과)',
    stats:
      allPartLines.length === 0
        ? [
            { value: `${String(parts?.total.lines ?? 0)}종`, label: 'BOM 줄' },
            { value: `${String(parts?.unpriced.lines ?? 0)}종`, label: '금액 미반영' },
          ]
        : [
            { value: `${String(allPartLines.length)}종`, label: 'BOM 줄' },
            { value: `${String(buyLines.length - unpricedLines.length)}종`, label: '당사 구매 · 금액 반영' },
            { value: `${String(unpricedLines.length)}종`, label: '당사 구매 · 금액 미반영' },
            ...(customerLines.length > 0 ? [{ value: `${String(customerLines.length)}종`, label: '고객 사급' }] : []),
            { value: `${String(ncLines.length)}종`, label: 'NC (구매 제외)' },
            ...(excludedLines.length > 0 ? [{ value: `${String(excludedLines.length)}종`, label: '검색 제외' }] : []),
          ],
    notes:
      unpricedLines.length === 0
        ? []
        : [
            {
              text: `금액이 없는 ${String(unpricedLines.length)}종(${String(unpricedRefCount)}개)은 부품 금액에 들어 있지 않습니다 — 확정 견적 · 납기 산정 전에 확인이 필요합니다. 부품 REF: ${unpricedLines.flatMap((line) => refsOf(line.refs)).join(', ')}`,
              tone: 'warn',
            },
          ],
    tables: [
      {
        key: 'match',
        title: '조달 · 검색 상태',
        side: '부품 선정 방식 5분류(사양 선정 · 품번 일치 …)는 견적서에 없음',
        head: ['검색 결과', '종', '금액 반영', '금액 미반영', '금액 미반영 REF'],
        rows: bomRows,
        widths: [28, 16, 20, 22, null],
        empty: '이 견적서(판 11 앞)에는 부품 줄이 없습니다.',
      },
    ],
  };

  // ── 3. 공급 방식 및 실장 예외 ─────────────────────────────────────────────
  const cplCount = Object.keys(asRecord(asRecord(header.user_edits).people_mark_keys)).length;
  const turnkeyLines = allPartLines.length === 0 ? (parts?.total.lines ?? 0) : buyLines.length;
  const supplyRows: SmtReportCell[][] = [];
  if (pcb !== null) {
    supplyRows.push([
      c('PCB'),
      c(pcb.ordered ? '제조 대행' : '안 시킴'),
      c([pcb.summary, pcb.qty === null ? null : `${String(pcb.qty)}장`].filter((part) => part !== null && part !== '').join(', ')),
      c(pcb.ordered ? (pcb.warnings[0] ?? (pcb.amount === null ? '담당자 견적' : '')) : ''),
    ]);
  }
  if (stencil !== null) {
    supplyRows.push([
      c('메탈마스크'),
      c(stencil.ordered ? smartsmtLabel(SMARTSMT_SUPPLY_LABELS, stencil.supply ?? '') : '안 시킴'),
      c(stencil.ordered ? stencilValue : `견적서 값: ${stencilValue}`, stencil.ordered ? undefined : 'muted'),
      c(stencil.warnings[0] ?? ''),
    ]);
  }
  if (parts !== null) {
    supplyRows.push([
      c('전자부품'),
      c(parts.ordered ? `도급 ${String(turnkeyLines)}종` : partsByCustomer ? '사급' : '안 시킴'),
      c(
        partsByCustomer
          ? '고객이 모두 보냄 — 부품 금액은 합계에 없음'
          : allPartLines.length === 0
            ? `가격 없음 ${String(parts.unpriced.lines)}종`
            : !parts.ordered
              ? ''
              : [
                  `전체 ${String(allPartLines.length)}종`,
                  `당사 구매 ${String(buyLines.length)}종(금액 반영 ${String(buyLines.length - unpricedLines.length)} · 미반영 ${String(unpricedLines.length)})`,
                  customerText,
                  ncText,
                  excludedText,
                ]
                  .filter((part) => part !== null)
                  .join(' · '),
      ),
      c(parts.ordered && parts.unpriced.lines > 0 ? '품번 · 대체품 · 재고 조건' : ''),
    ]);
    supplyRows.push([
      c('고객 지급자재'),
      c(`사급 ${String(customerCount)}종`),
      c(customerCount === 0 ? '사급 품목 없음' : customerRefs.join(', ')),
      c(customerCount === 0 ? '' : '수량 · Loss · 포장 · MSL 검수'),
    ]);
  }
  supplyRows.push([c('Any Vendor 부품'), missing(), c(''), c('SmartSMT 검토서에만 있다', 'muted')]);

  const checkRow = (key: string, label: string): SmtReportCell[] => {
    if (checks === null) return [c(label), c('—'), c('모름 — 문서 확인 목록이 없는 견적서(판 12 부터 옴)', 'muted')];
    const refs = refsOf(checks[key]);
    return [c(label), c(`${String(refs.length)}개`, refs.length > 0 ? 'warn' : undefined), c(refs.length === 0 ? '미검출' : refs.join(', '))];
  };
  // 싣는 자리 — 싣는 줄에서도 일부 자리만 미실장일 수 있다(§29). 그 자리는 NC 쪽에 센다.
  const mountedRefs = (parts?.split?.buy.refs ?? 0) + (parts?.split?.customer.refs ?? 0);
  const matchRows: SmtReportCell[][] = [
    [
      c('BOM 참조번호'),
      c(parts === null ? '—' : `${String(parts.total.refs)}개`),
      c(allPartLines.length === 0 ? '' : `실장 대상 ${String(mountedRefs)}개 + NC/DNP ${String(nc?.refCount ?? 0)}개`),
    ],
    [c('CPL 좌표'), c(cplCount === 0 ? '—' : `${String(cplCount)}개`), c('면별(Top · Bottom) 수는 견적서에 없음', 'muted')],
    checkRow('bom_only', 'BOM 에만 있는 부품'),
    checkRow('cpl_only', 'CPL 에만 있는 부품'),
    checkRow('footprint_mismatch', 'BOM ↔ CPL 부품 불일치'),
  ];
  const supplySection: SmtReportSection = {
    key: 'supply',
    title: '3. 공급 방식 및 실장 예외 분석',
    side: '사급/도급 · BOM/CPL · NC/DNP',
    stats: [
      { value: `${String(turnkeyLines)}종`, label: '도급 (구매 대행)' },
      { value: `${String(customerCount)}종`, label: '사급 (고객 지급)' },
      { value: parts === null ? '—' : `${String(parts.total.refs)}개`, label: 'BOM 참조번호' },
      { value: cplCount === 0 ? '—' : `${String(cplCount)}개`, label: 'CPL 좌표' },
    ],
    tables: [
      { key: 'responsibility', title: '공급 책임 분석', head: ['구분', '공급 방식', '분석 결과', '주문 전 확인'], rows: supplyRows, widths: [28, 28, 66, null] },
      { key: 'bomcpl', title: 'BOM - CPL 양방향 정합 분석', head: ['대조 항목', '수량', '분석 결과'], rows: matchRows, widths: [44, 22, null] },
    ],
  };

  // ── 4. SMT 데이터 교차 분석 ───────────────────────────────────────────────
  const ncRows: SmtReportCell[][] = (nc?.rows ?? []).map((row) => [c(row.refs.join(', ')), c(row.name === '' ? '품번 미기재' : row.name), c(row.maker ?? '')]);
  const thtRows: SmtReportCell[][] = (handSolder?.rows ?? []).map((row) => [c(row.refs.join(', ')), c(row.name === '' ? '—' : row.name), c(row.surfaceMount ? '설명은 표면 실장 — 확인' : '', 'warn')]);
  const placementRows: SmtReportCell[][] = (assembly?.placement ?? []).map((row) => [
    c(row.label),
    c(row.count === null ? '—' : `${smtCount(row.count)}${row.unit === '' ? '' : row.unit}`),
    c(money(row.amount)),
    c(row.parts.length > 1 ? row.parts.map((part) => `${part.item} ${part.count === null ? '—' : String(part.count)}${part.unit}`).join(' · ') : ''),
  ]);
  if (assembly !== null) {
    placementRows.push([
      c('실장점 합계', 'strong'),
      c(`${smtCount(assembly.pointsPerPcba)}점`, 'strong'),
      c(assembly.placementSum.unknown > 0 ? `미정 ${String(assembly.placementSum.unknown)}건 + ${money(assembly.placementSum.known)}` : money(assembly.placementSum.known), 'strong'),
      c('장당. 면별(Top · Bottom) 수 · 분류별 종수는 견적서에 없음', 'muted'),
    ]);
  }
  const integrityRows: SmtReportCell[][] = [];
  if (nc !== null) integrityRows.push([badge('확인', 'warn'), c('NC/DNP'), c(`${String(nc.refCount)}개 — 구매 · 실장 제외 대상 확인`)]);
  if (handSolder !== null) {
    integrityRows.push([badge('정상', 'ok'), c('수삽 부품'), c(handSolder.partCount === null ? '부품 줄 없음' : `수삽 ${String(handSolder.partCount)}개${handSolder.pinsPerPcba === null ? '' : ` · 장당 ${String(handSolder.pinsPerPcba)}핀`}`)]);
  }
  for (const text of [...(nc?.markedButMounted.map((entry) => `BOM 값에 미실장 표기가 있는데 실장 — ${entry.ref} ${entry.value}`) ?? []), ...(assembly?.warnings ?? [])]) {
    integrityRows.push([badge('확인', 'warn'), c('견적서로 센 어긋남'), c(text)]);
  }
  if (checks === null) integrityRows.push([badge('모름', 'muted'), c('문서 확인 목록'), c('이 견적서에는 없습니다(판 12 부터 옴)')]);
  else if (checkWarns.length === 0) integrityRows.push([badge('정상', 'ok'), c('확인 필요'), c('없음')]);
  else integrityRows.push([badge('확인', 'warn'), c('확인 필요'), c(`${String(checkWarns.length)}항목 — 5장`)]);
  const thtCount = handSolder?.partCount ?? null;
  const smtSection: SmtReportSection = {
    key: 'smt',
    title: '4. SMT 데이터 교차 분석',
    side: 'NC/DNP · 수삽 · 실장 분류',
    tables: [
      {
        key: 'nc',
        title: nc === null ? 'NC / DNP' : `NC / DNP — ${String(nc.refCount)}개 (${String(nc.rows.length)}줄)`,
        side: '면(Top · Bottom) 구분은 견적서에 없음',
        head: ['참조', '품번', '제조사'],
        rows: ncRows,
        widths: [84, 52, null],
        empty: 'NC 부품이 없습니다.',
      },
      {
        key: 'tht',
        title: thtCount === null ? '수삽' : `수삽 — ${String(thtCount)}개`,
        head: ['참조', '부품', '비고'],
        rows: thtRows,
        widths: [44, 70, null],
        empty: '수삽 부품이 없습니다.',
      },
      { key: 'placement', title: '실장 분류', side: '장당 수량', head: ['분류', '수량', '금액', '비고'], rows: placementRows, right: [1, 2], widths: [40, 24, 30, null], empty: 'SMT 를 시키지 않은 주문입니다.' },
      { key: 'integrity', title: '데이터 정합성 및 조치 항목', head: ['상태', '항목', '검출 결과'], rows: integrityRows, widths: [20, 40, null] },
    ],
  };

  // ── 5. 확인 필요 부품 ─────────────────────────────────────────────────────
  const checkSection: SmtReportSection = {
    key: 'checks',
    title: '5. 확인 필요 부품',
    side: '극성 · 1번 핀 · BOM/CPL 차이 등',
    notes: [{ text: '부품을 확대한 그림은 SmartSMT 검토서에만 있습니다.', tone: 'muted' }],
    tables: [
      {
        key: 'items',
        title: '문서 확인 목록',
        head: ['구분', '확인 항목', '부품'],
        rows: checkItems.map((item) => [item.tone === 'warn' ? badge('확인', 'warn') : badge('알림', 'muted'), c(item.label), c(item.title === '' || item.title === item.key ? item.value : item.title.replace(/\n/g, ' / '))]),
        widths: [20, 74, null],
        empty: checks === null ? '문서 확인 목록(checks)이 없는 견적서입니다(판 12 부터 옴).' : '확인이 필요한 부품이 없습니다.',
      },
    ],
  };

  // ── 6. 견적 산출 근거 및 합계 ─────────────────────────────────────────────
  const costRows: SmtReportCell[][] = lines
    .filter((line) => asNumber(line.amount) !== 0)
    .map((line) => {
      const amount = asNumber(line.amount);
      const count = asNumber(line.count);
      return [
        c(asText(line.item) ?? asText(line.code) ?? ''),
        c(smartsmtLabel(SMARTSMT_LINE_GROUP_LABELS, asText(line.group) ?? '')),
        c(count === null ? '—' : `${smtCount(count)} ${asText(line.count_unit) ?? ''}`.trim()),
        c(asText(line.formula) ?? ''),
        amount === null ? c('미정', 'warn') : c(money(amount)),
      ];
    });
  const unknownLineCount = lines.filter((line) => asNumber(line.amount) === null).length;
  const controls = asRecord(header.controls);
  const rateText = (key: string): string => {
    const rate = asNumber(controls[key]);
    return rate === null ? '' : ` ${String(rate)}%`;
  };
  const direct = asNumber(quote.direct_cost) ?? asNumber(quote.known_subtotal);
  const indirect = asNumber(quote.indirect_cost) ?? asNumber(quote.estimated_indirect_cost);
  const profit = asNumber(quote.profit) ?? asNumber(quote.estimated_profit);
  const smtSupply = asNumber(quote.supply_price) ?? asNumber(quote.estimated_supply_price);
  const subtotalRows: SmtReportCell[][] = [
    [c(`직접비 합계${unknownLineCount > 0 ? ' (미정 줄 제외)' : ''}`), c(money(direct))],
    [c(`간접비 (직접비 ×${rateText('markup.indirect_cost_rate')})`), c(money(indirect))],
    [c(`이윤 ((직접비 + 간접비) ×${rateText('markup.profit_rate')})`), c(money(profit))],
    [c(`조립 공급가${unknownLineCount > 0 ? ' (미정 줄 제외)' : ''}`, 'strong'), c(money(smtSupply), 'strong')],
  ];
  const row = (key: string) => analysis?.rows.find((entry) => entry.key === key) ?? null;
  const pcbRow = row('pcb');
  const partsRow = row('parts');
  const shippingRow = row('shipping');
  const finalRows: SmtReportCell[][] = [];
  if (pcbRow !== null) finalRows.push([c('PCB'), c(pcbRow.note ?? ''), c(pcbRow.amount === null ? '—' : money(pcbRow.amount))]);
  if (partsRow !== null) {
    finalRows.push([
      c('자재'),
      c(
        partsRow.amount === null
          ? partsByCustomer
            ? '고객이 모두 보냄 — 합계에 없음'
            : (partsRow.note ?? '')
          : unpricedLines.length > 0
            ? `금액 미반영 ${String(unpricedLines.length)}종 제외`
            : '',
      ),
      c(partsRow.amount === null ? '—' : money(partsRow.amount)),
    ]);
  }
  if (lines.length > 0) finalRows.push([c('조립'), c(unknownLineCount > 0 ? `미정 줄 ${String(unknownLineCount)}건 제외` : ''), c(money(smtSupply))]);
  if (shippingRow !== null) finalRows.push([c('배송'), c(shippingRow.note ?? ''), c(shippingRow.amount === null ? '—' : money(shippingRow.amount))]);
  const estimatedMark = analysis?.estimated === true ? ' (추정)' : '';
  finalRows.push(
    [c(`공급가${estimatedMark}`, 'strong'), c('위 줄의 합'), c(money(analysis?.supply ?? null), 'strong')],
    [c(`부가세${estimatedMark}`), c(rateText('policy.vat_rate').trim()), c(money(analysis?.vat ?? null))],
    [c(`현재 예상 합계${estimatedMark}`, 'strong'), c(issues > 0 ? '확인 항목 반영 후 확정' : ''), c(money(analysis?.total ?? null), 'strong')],
  );
  const costSection: SmtReportSection = {
    key: 'cost',
    title: '6. 견적 산출 근거 및 합계',
    side: '공정별 산출(0원 줄 생략)',
    tables: [
      { key: 'lines', title: '산출 근거', head: ['항목', '공정', '수량', '산출 근거', '금액'], rows: costRows, right: [4], widths: [44, 20, 22, null, 26], empty: '견적 줄이 없습니다.' },
      { key: 'subtotal', title: '조립 소계', head: ['구분', '금액'], rows: lines.length === 0 ? [] : subtotalRows, right: [1], widths: [null, 40] },
      { key: 'final', title: '최종 금액 및 주문 확정 조건', head: ['구분', '조건', '금액'], rows: finalRows, right: [2], widths: [44, null, 40] },
    ],
  };

  const title = doc.title ?? '';
  const scenario = asText(header.order_scenario);
  return {
    quoteId: doc.quoteId,
    quoteDate: doc.quoteDate,
    headline: [
      title === '' ? null : title,
      totalSets === null ? null : `${String(totalSets)}세트`,
      scenario === null ? null : `${smartsmtLabel(SMARTSMT_ORDER_SCENARIO_LABELS, scenario)} 주문`,
      currency === null ? null : `금액 단위 ${currency}`,
      '부가세 별도',
    ]
      .filter((part) => part !== null)
      .join(', '),
    verdict:
      issues === 0
        ? { text: '주문 가능', note: '받은 견적서로 셀 수 있는 확인 항목이 없습니다.', ok: true }
        : {
            text: '조건부 주문 가능',
            note: `확인 ${String(issues)}건(${issueGroups.map((group) => group.title).join(' · ')})이 정리되면 제조 투입 여부와 최종 견적을 확정할 수 있습니다.`,
            ok: false,
          },
    total: analysis?.total ?? null,
    supply: analysis?.supply ?? null,
    vat: analysis?.vat ?? null,
    estimated: analysis?.estimated ?? true,
    currency,
    stats: [
      { value: assembly === null ? '—' : `${smtCount(assembly.pointsPerPcba)}점`, label: '실장점 / 세트' },
      { value: parts === null ? '—' : `${String(parts.split === null ? parts.total.lines : buyLines.length + customerLines.length)}종`, label: '부품 종수 (실장)' },
      { value: `${String(issues)}건`, label: '확인 필요' },
      { value: `${String(asNumber(buckets.bga_review) ?? 0)}건`, label: '그중 BGA 수동 검토' },
    ],
    confirm,
    sections: [summary, pcbSection, bomSection, supplySection, smtSection, checkSection, costSection],
    differs: [
      '판정과 확인 건수는 받은 견적서로 셀 수 있는 것(PCB 금액 · 가격 없는 부품 · 금액 없는 줄 · 문서 확인 목록)만 셉니다 — SmartSMT 검토서의 판정과 다를 수 있습니다.',
      '「도급」과 금액 미반영 부품은 샘플피씨비가 사서 싣는 줄만 셉니다(SmartSMT 검토서는 싣지 않는 NC 줄을 도급에 섞어 셉니다). 고객 사급 · NC · 검색 제외는 따로 셉니다.',
      '최종 금액에 배송 줄을 넣어 줄의 합이 공급가가 됩니다(SmartSMT 검토서는 "배송비 미포함"이라 적고 포함한 값을 보입니다).',
      '견적번호는 받은 견적의 번호입니다(SmartSMT 검토서는 내려받을 때마다 새 번호를 매깁니다).',
    ],
    missing: [
      '보드 · Gerber 그림(그림 파일을 함께 받으면 표지에 보입니다)',
      'Gerber 실측 — 드릴 합계 · 지름별 수 · 최소 홀 · 관통/비관통',
      '부품 선정 방식 5분류(사양 선정 · 품번 일치 · 선정 부품 확인 · 품번 확인 필요 · 가격 없음)와 그 사유',
      '실장 면별(Top · Bottom) 점수 · NC 의 면 · 분류별 종수',
      'Any Vendor 지정 부품 · 스텐실 면 · 두께 · 유효기간',
    ],
  };
}
