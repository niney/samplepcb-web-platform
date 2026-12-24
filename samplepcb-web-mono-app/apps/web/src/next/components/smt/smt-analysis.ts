import {
  SMARTSMT_CHECK_LABELS,
  SMARTSMT_LOAD_FAILED_LABELS,
  SMARTSMT_PART_MATCH_LABELS,
  readSmartsmtSource,
  smartsmtEnvelopeVersion,
  smartsmtLabel,
  unreadSmartsmtDnpMarks,
} from '@sp/api-contract';
import { asArray, asNumber, asRecord, asText, isRecord } from './smt-envelope';
import { smtAmount } from './smt-format';
import { readSmtNc, smtRefsHeadline } from './smt-nc';
import { readSmtPartsCard } from './smt-parts';
import { readSmtPcb } from './smt-pcb';

// 견적 상세의 「분석 결과」 카드 — smteyes Order 화면 오른쪽 패널(주문 정보 · 확인 필요 탭)과 같은 것을 견적서에서 읽는다
// (docs/SMARTSMT_INTEGRATION.md §12.11).
//
// 주문 정보 — smteyes 는 PCB 제작 · 부품 구매 · SMT 조립 · 메탈마스크 · 추가 작업 · 검사 다섯 줄 + 공급가액 · 부가세 · 최종합계다.
//   그 "추가 작업 · 검사"는 실제로는 수삽(POST-01)이고, 배송 · 간접비 · 기업이윤 줄이 없어 줄의 합이 공급가액이 되지 않는다(§12.2).
//   관리자에게는 수삽을 따로 떼고 세 줄을 더해 **줄의 합 = 공급가액**이 되게 보인다(어긋나면 알린다).
//   줄은 견적 줄 코드로 나눈다 — SMT- · JIG- = SMT 조립, STN- = 메탈마스크, POST-01 = 수삽, 나머지 = 추가 작업 · 검사.
// 확인 필요 — smteyes 는 PCB 확인(제작규격 · 등급 — 담당자 견적) · BOM 확인(부품 확인 41종 · 가격 없음 35종) · SMT 확인(오류 없음. 정상).
//   "부품 확인 41종"은 무엇을 센 것인지 맞출 수 없어(부품 줄로는 42) 부품 검색 결과 건수를 그대로 보인다(§12.4).
//   SMT 확인은 quote.checks(판 12~, 문서 확인 목록 25칸)다 — 칸을 PCB · BOM · SMT 로 나눈 것은 우리 판단(API 문서는 한 목록).
//   관리자에게 더: 금액 없는 SMT 줄(smteyes 는 SMT 확인에 안 넣는다) · CPL 없는 주문(handoff) · 소형 칩 검사 권장 · 분석 실패 단계.

export interface SmtSummaryRow {
  key: string;
  label: string;
  /** 금액이 있는 줄의 합(블록이면 블록 금액). 없으면 null. */
  amount: number | null;
  /** 금액이 없는 줄 수 — smteyes "미정 +금액". */
  unknown: number;
  /** 금액 대신 보일 말(담당자 견적 · 안 시킴 …) 또는 금액 옆 덧말(가격 없음 35종 별도). */
  note: string | null;
  /** 줄의 견적 코드 · 칸 이름(툴팁). */
  source: string;
}

export type SmtCheckTone = 'warn' | 'info' | 'ok';

export interface SmtCheckItem {
  key: string;
  label: string;
  value: string;
  /** 전체 목록(툴팁) — 줄여 보인 값의 원문. */
  title: string;
  tone: SmtCheckTone;
}

export interface SmtCheckGroup {
  key: 'PCB' | 'BOM' | 'SMT';
  title: string;
  items: SmtCheckItem[];
  /** 확인할 것(warn) 수. */
  issues: number;
  /** 문서 확인 목록(checks)에서 이 묶음에 걸린 것이 없나 — checks 가 없는 견적서(판 12 앞)는 null. */
  checksClean: boolean | null;
}

export interface SmtAnalysisView {
  rows: SmtSummaryRow[];
  /** 공급가액 · 부가세 · 최종합계 — 확정 값, 없으면 추정 값(estimated=true). 둘 다 없으면 null(미정). */
  supply: number | null;
  vat: number | null;
  total: number | null;
  estimated: boolean;
  /** 확정 금액이 있는가(integrated.totals.supply_price). 없으면 가견적이다 — "확정 견적은 담당자 검토 후 안내됩니다". */
  confirmed: boolean;
  /** 줄의 합(금액이 있는 줄만) — 공급가액과 다르면 화면이 알린다. */
  rowsSum: number;
  groups: SmtCheckGroup[];
  /** 합계를 막은 블록(integrated.blocked_by) — 비어 있지 않으면 확정 금액이 없다. */
  blockedBy: string[];
  /** 추정 합계에 든 블록(integrated.totals.estimated_blocks). */
  estimatedBlocks: string[];
  /** 예시 요율로 계산된 견적인가(policy_is_default). */
  policyIsDefault: boolean;
}

// quote.checks 칸 → 묶음. 적지 않은 칸(새 칸 포함)은 SMT 로.
const CHECK_GROUP: Readonly<Record<string, SmtCheckGroup['key']>> = {
  gerber_layer_roles_suspect: 'PCB',
  gerber_drill_coords_missing: 'PCB',
  nested_gerber_picked: 'PCB',
  nested_archive_expanded: 'PCB',
  nested_archive_skipped: 'PCB',
  dup_ref_bom: 'BOM',
  dup_ref_bom_inline: 'BOM',
  qty_ref_mismatch: 'BOM',
  bom_section_unknown: 'BOM',
  bom_dnp_marked: 'BOM',
  bom_dnp_unread: 'BOM',
  bom_placement_mark: 'BOM',
  placement_mark_not_applied: 'BOM',
  kind_says_not_part: 'BOM',
};
// load_failed 의 단계 → 묶음(API 문서: CPL · BOM · GERBER · COST · PHOTO).
const STAGE_GROUP: Readonly<Record<string, SmtCheckGroup['key']>> = { GERBER: 'PCB', BOM: 'BOM', COST: 'BOM' };

const texts = (value: unknown): string[] =>
  asArray(value).flatMap((entry) => (typeof entry === 'string' && entry !== '' ? [entry] : []));

/** 글 목록을 앞 셋 + '외 N개'로. */
const shortList = (list: readonly string[], shown = 3): string =>
  list.length <= shown ? list.join(' · ') : `${list.slice(0, shown).join(' · ')} 외 ${String(list.length - shown)}개`;

/** checks 칸 하나 → 보일 항목. 비었거나(빈 목록 · false · 낱장 1) 문제가 아니면 null. */
function checkItem(key: string, value: unknown): SmtCheckItem | null {
  const meta = SMARTSMT_CHECK_LABELS[key];
  const label = meta?.label ?? key;
  const tone: SmtCheckTone = meta?.info === true ? 'info' : 'warn';
  if (typeof value === 'boolean') return value ? { key, label, value: '있음', title: key, tone } : null;
  if (typeof value === 'number') {
    // cpl_panel_copies — 낱장이면 1.
    if (key === 'cpl_panel_copies') return value > 1 ? { key, label, value: `${String(value)}장`, title: key, tone } : null;
    return value === 0 ? null : { key, label, value: String(value), title: key, tone };
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  // cpl_same_position — REF 배열의 배열(같은 자리 묶음).
  if (value.every((entry) => Array.isArray(entry))) {
    const groups = value.map((entry) => texts(entry).join('='));
    return { key, label, value: shortList(groups), title: groups.join(', '), tone };
  }
  const list = texts(value);
  if (list.length === 0) return null;
  // REF 배열은 'C1, C2, C3 외 N개', 글 · 경로 배열은 ' · ' 로.
  const looksRef = list.every((entry) => /^[A-Za-z]+[\w.-]*$/.test(entry));
  return {
    key,
    label,
    value: looksRef ? smtRefsHeadline(list, 5) : shortList(list),
    title: list.join(looksRef ? ', ' : '\n'),
    tone,
  };
}

const warnCount = (items: readonly SmtCheckItem[]): number => items.filter((item) => item.tone === 'warn').length;

/**
 * 견적서의 분석 결과 — 견적 줄도 통합 블록도 없으면 null(카드를 그리지 않는다).
 * 반영본(§9.7)을 주면 고친 금액 · 트랙의 확정가로 센다(금액 없는 SMT 줄을 채웠으면 확인할 것에서 빠진다).
 */
export function readSmtAnalysis(envelope: Readonly<Record<string, unknown>>): SmtAnalysisView | null {
  const quote = asRecord(envelope.quote);
  const integrated = asRecord(quote.integrated);
  const blocks = asArray(integrated.blocks).filter(isRecord);
  const lines = asArray(quote.lines).filter(isRecord);
  if (blocks.length === 0 && lines.length === 0) return null;
  const currency = asText(asRecord(envelope.header).currency);
  const blockOf = (name: string) => blocks.find((block) => block.block === name) ?? null;

  // ── 주문 정보 ──────────────────────────────────────────────────────────────
  const rows: SmtSummaryRow[] = [];
  const pcb = readSmtPcb(envelope);
  if (pcb !== null) {
    rows.push({
      key: 'pcb',
      label: 'PCB 제작',
      amount: pcb.ordered ? pcb.amount : null,
      unknown: 0,
      note: !pcb.ordered ? '안 시킴' : pcb.amount !== null ? null : pcb.reason === 'KIND_NOT_PRICED' ? '담당자 견적' : '미정',
      source: 'PCB 블록',
    });
  }
  const parts = readSmtPartsCard(envelope);
  if (parts !== null) {
    rows.push({
      key: 'parts',
      label: parts.ordered && parts.total.lines > 0 ? `부품 구매 (${String(parts.total.lines)}종 · ${String(parts.total.refs)}개)` : '부품 구매',
      amount: parts.ordered ? parts.amount : null,
      unknown: 0,
      note: !parts.ordered
        ? '안 시킴'
        : parts.amount === null
          ? '미정'
          : parts.unpriced.lines > 0
            ? `가격 없음 ${String(parts.unpriced.lines)}종 별도`
            : null,
      source: 'PARTS 블록',
    });
  }
  // 견적 줄 → 네 묶음.
  const bucketOf = (code: string): 'smt' | 'stencil' | 'handSolder' | 'addons' =>
    code.startsWith('SMT-') || code.startsWith('JIG-')
      ? 'smt'
      : code.startsWith('STN-')
        ? 'stencil'
        : code === 'POST-01'
          ? 'handSolder'
          : 'addons';
  const LINE_ROWS = [
    { key: 'smt', label: 'SMT 조립', source: 'SMT- · JIG- 줄' },
    { key: 'stencil', label: '메탈마스크', source: 'STN- 줄' },
    { key: 'handSolder', label: '수삽', source: 'POST-01' },
    { key: 'addons', label: '추가 작업 · 검사', source: 'POST-02~ · QA- · ASSY- · PACK- 줄' },
  ] as const;
  for (const def of LINE_ROWS) {
    const mine = lines.filter((line) => bucketOf(asText(line.code) ?? '') === def.key);
    if (mine.length === 0) continue;
    const amounts = mine.map((line) => asNumber(line.amount));
    const known = amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
    const unknown = amounts.filter((amount) => amount === null).length;
    rows.push({ key: def.key, label: def.label, amount: known, unknown, note: null, source: def.source });
  }
  const shipping = blockOf('SHIPPING');
  if (shipping !== null) {
    const amount = asNumber(shipping.amount);
    rows.push({
      key: 'shipping',
      label: '배송',
      amount: shipping.included === false ? null : amount,
      unknown: 0,
      note: shipping.included === false ? '안 시킴' : amount === null ? '미정' : null,
      source: 'SHIPPING 블록',
    });
  }
  const indirect = asNumber(quote.indirect_cost) ?? asNumber(quote.estimated_indirect_cost);
  const profit = asNumber(quote.profit) ?? asNumber(quote.estimated_profit);
  if (lines.length > 0) {
    rows.push({ key: 'indirect', label: '간접비', amount: indirect, unknown: 0, note: indirect === null ? '미정' : null, source: 'quote.indirect_cost' });
    rows.push({ key: 'profit', label: '기업이윤', amount: profit, unknown: 0, note: profit === null ? '미정' : null, source: 'quote.profit' });
  }

  const totals = asRecord(integrated.totals);
  const confirmed = asNumber(totals.supply_price);
  const supply = confirmed ?? asNumber(totals.estimated_supply_price);

  // ── 확인 필요 ──────────────────────────────────────────────────────────────
  const pcbItems: SmtCheckItem[] = [];
  const bomItems: SmtCheckItem[] = [];
  const smtItems: SmtCheckItem[] = [];
  const itemsOf = (group: SmtCheckGroup['key']): SmtCheckItem[] =>
    group === 'PCB' ? pcbItems : group === 'BOM' ? bomItems : smtItems;

  if (pcb?.ordered === true) {
    pcbItems.push({
      key: 'pcb_price',
      label: pcb.kind === null ? '제작규격' : `제작규격 · ${pcb.kind}`,
      value: pcb.amount !== null ? smtAmount(pcb.amount, pcb.currency ?? currency) : pcb.reason === 'KIND_NOT_PRICED' ? '담당자 견적' : '미정',
      title: pcb.reason ?? '',
      tone: pcb.amount === null ? 'warn' : 'ok',
    });
    for (const [index, warning] of pcb.warnings.entries()) {
      pcbItems.push({ key: `pcb_warning_${String(index)}`, label: warning, value: '', title: '', tone: 'warn' });
    }
  }

  if (parts?.ordered === true) {
    const unmatched = parts.matches.filter((match) => match.code !== 'MATCHED');
    const unmatchedLines = unmatched.reduce((sum, match) => sum + match.lines, 0);
    bomItems.push({
      key: 'parts_match',
      label: '부품 확인',
      value:
        unmatched.length === 0
          ? parts.matches.length === 0
            ? '부품 줄 없음'
            : '모두 찾음'
          : unmatched.map((match) => `${smartsmtLabel(SMARTSMT_PART_MATCH_LABELS, match.code)} ${String(match.lines)}종`).join(' · '),
      title: '실장 줄의 부품 검색 결과(NC · 검색 제외 줄 빼고)',
      tone: unmatchedLines > 0 ? 'warn' : 'ok',
    });
    bomItems.push({
      key: 'parts_unpriced',
      label: '가격 없음',
      value: parts.unpriced.lines === 0 ? '없음' : `${String(parts.unpriced.lines)}종 (${String(parts.unpriced.refs)}개)`,
      title: parts.unpriced.names.join(', '),
      tone: parts.unpriced.lines > 0 ? 'warn' : 'ok',
    });
  }
  const nc = readSmtNc(envelope);
  if (nc !== null && nc.markedButMounted.length > 0) {
    const refs = nc.markedButMounted.map((entry) => entry.ref);
    bomItems.push({
      key: 'nc_marked_mounted',
      label: 'BOM 값에 미실장 표기가 있는데 실장',
      value: smtRefsHeadline(refs),
      title: nc.markedButMounted.map((entry) => `${entry.ref} ${entry.value}`).join('\n'),
      tone: 'warn',
    });
  }

  // CPL 없는 주문 — SMT 금액은 담당자가 넣는다(API 문서 3-3: 견적서 맨 위 handoff 칸).
  const handoff = isRecord(envelope.handoff) ? envelope.handoff : isRecord(quote.handoff) ? quote.handoff : null;
  if (handoff !== null) {
    const reason = asText(handoff.reason);
    smtItems.push({
      key: 'handoff',
      label: reason === 'NO_CPL' ? 'CPL 없는 주문' : '담당자 확인 견적서',
      value: 'SMT 금액 담당자 입력',
      title: `handoff ${JSON.stringify(handoff)}`,
      tone: 'warn',
    });
  }

  const checks = isRecord(quote.checks) ? quote.checks : null;
  const checkWarns = { PCB: 0, BOM: 0, SMT: 0 };
  if (checks !== null) {
    // DNP 칸의 글 가운데 미실장으로 읽지 못한 것(X · 1 …)은 실장 · 구매로 온다 — 어느 줄인지는 견적서에 없어 담당자가 BOM 을 봐야 한다(§29).
    const unreadDnp = unreadSmartsmtDnpMarks(texts(checks.bom_dnp_marked), smartsmtEnvelopeVersion(envelope));
    for (const [key, value] of [...Object.entries(checks), ['bom_dnp_unread', unreadDnp] as const]) {
      if (key === 'load_failed') continue;
      const item = checkItem(key, value);
      if (item === null) continue;
      const group = CHECK_GROUP[key] ?? 'SMT';
      itemsOf(group).push(item);
      if (item.tone === 'warn') checkWarns[group] += 1;
    }
    for (const [stage, code] of Object.entries(asRecord(checks.load_failed))) {
      const reason = asText(code) ?? '';
      const group = STAGE_GROUP[stage] ?? 'SMT';
      checkWarns[group] += 1;
      itemsOf(group).push({
        key: `load_failed_${stage}`,
        label: `분석 실패 — ${stage}`,
        value: smartsmtLabel(SMARTSMT_LOAD_FAILED_LABELS, reason),
        title: reason,
        tone: 'warn',
      });
    }
  }

  // 금액이 없는 SMT 줄 — smteyes SMT 조립 카드의 "확인 필요 N건"(오른쪽 SMT 확인에는 안 나온다).
  // 반영본(§9.7)에서 담당자가 금액을 넣은 줄은 확인할 것이 아니다 — 알림으로 따로 보인다.
  const smtLines = lines.filter((line) => bucketOf(asText(line.code) ?? '') === 'smt');
  const unknownSmt = smtLines.filter((line) => asNumber(line.amount) === null);
  const filledSmt = smtLines.filter((line) => asNumber(line.amount) !== null && readSmartsmtSource(line)?.amount === null);
  const lineItems = (key: string, label: string, list: readonly Readonly<Record<string, unknown>>[], tone: SmtCheckTone): void => {
    if (list.length === 0) return;
    smtItems.push({
      key,
      label: `${label} ${String(list.length)}건`,
      value: list.map((line) => asText(line.item) ?? asText(line.code) ?? '').join(' · '),
      title: list.map((line) => `${asText(line.code) ?? ''} ${asText(line.formula) ?? ''}`).join('\n'),
      tone,
    });
  };
  lineItems('smt_unknown_lines', '금액 없는 SMT 줄', unknownSmt, 'warn');
  lineItems('smt_filled_lines', '담당자가 금액 입력', filledSmt, 'info');
  const smallChip = asRecord(quote.small_chip);
  if (smallChip.recommended === true) {
    smtItems.push({
      key: 'small_chip',
      label: '소형 칩 검사 권장',
      value: asText(smallChip.reason) ?? `소형 칩 ${String(asNumber(smallChip.count) ?? 0)}개`,
      title: texts(smallChip.items).join(', '),
      tone: 'info',
    });
  }

  const clean = (group: SmtCheckGroup['key']): boolean | null => (checks === null ? null : checkWarns[group] === 0);
  const groups: SmtCheckGroup[] = [
    { key: 'PCB', title: 'PCB 확인', items: pcbItems, issues: warnCount(pcbItems), checksClean: clean('PCB') },
    { key: 'BOM', title: 'BOM 확인', items: bomItems, issues: warnCount(bomItems), checksClean: clean('BOM') },
    { key: 'SMT', title: 'SMT 확인', items: smtItems, issues: warnCount(smtItems), checksClean: clean('SMT') },
  ];

  return {
    rows,
    supply,
    vat: asNumber(totals.vat) ?? asNumber(totals.estimated_vat),
    total: asNumber(totals.total) ?? asNumber(totals.estimated_total),
    estimated: confirmed === null && supply !== null,
    confirmed: confirmed !== null,
    rowsSum: rows.reduce((sum, row) => sum + (row.amount ?? 0), 0),
    groups,
    blockedBy: texts(integrated.blocked_by),
    estimatedBlocks: texts(totals.estimated_blocks),
    policyIsDefault: (asRecord(envelope.header).policy_is_default ?? quote.policy_is_default) === true,
  };
}
