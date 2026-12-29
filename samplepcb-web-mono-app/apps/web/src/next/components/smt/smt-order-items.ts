import { SMARTSMT_ASSEMBLY_SIDES_LABELS, smartsmtLabel } from '@sp/api-contract';
import type { SmtAddonsView } from './smt-addons';
import type { SmtAmountSum, SmtAssemblyView } from './smt-assembly';
import { smtBlockReasonLabel } from './smt-badges';
import { smtAmount, smtCount, smtSumText } from './smt-format';
import { smtHandSolderWarnCount, type SmtHandSolderView } from './smt-handsolder';
import type { SmtNcView } from './smt-nc';
import type { SmtPartsBomView, SmtPartsCardView } from './smt-parts';
import { smtLeadTimeText, type SmtPcbView } from './smt-pcb';
import type { SmtSourceNote } from './smt-source';
import type { SmtStencilView } from './smt-stencil';

// SMT 견적 상세의 「주요 내용」 — 예상 견적(통합 견적서)과 같은 네 묶음 PCB · PARTS · 메탈마스크 · PCBA 로 나눈 항목들
// (docs/SMARTSMT_INTEGRATION.md §16). 줄에는 요약 · 금액 · 확인 건수만 싣고, 자세한 것은 묶음의 팝업(SmtOrderItems)이 보인다.
// 묶음의 일이 어디까지 왔는지(Case · 입고 · 조립 · 배송)는 견적서가 아니라 의뢰의 것이라 여기 없다 — smt-fulfillment.ts(§18).
//
//   · NC(미실장)는 견적서에 금액이 없는 것이라 PARTS 에 두되 합계에는 넣지 않는다 — 0원이 아니라 「금액 제외」.
//   · 간접비 · 기업이윤 · 배송은 여기 없다 — 오른쪽 「분석 결과」에 있다. 그래서 네 묶음의 합은 공급가액이 아니다.

export type SmtOrderItemKey = 'pcb' | 'parts' | 'nc' | 'stencil' | 'assembly' | 'handSolder' | 'addons' | 'basic';
export type SmtOrderGroupKey = 'pcb' | 'parts' | 'stencil' | 'pcba';
export type SmtAmountTone = 'normal' | 'warning' | 'muted';

/** 줄에 붙는 짧은 알림 — 「대체품 N종」 · 「가격 없음 N종 별도」 · 「담당자 변경 N」. */
export interface SmtOrderItemNote {
  text: string;
  tone: 'info' | 'warning';
  testId: string;
}

export interface SmtOrderItem {
  key: SmtOrderItemKey;
  /** 줄의 data-testid — 확인 배지 · 금액 · 단추 · 팝업 본문은 뒤에 -warn · -amount · -open · -detail 이 붙는다. */
  testId: string;
  title: string;
  /** 제목 옆 표지 — PCB 제작 등급(Standard · Advance). */
  kind: string | null;
  /** 한 줄 요약. */
  meta: string;
  amountText: string;
  tone: SmtAmountTone;
  /** 묶음 합계에 드는 금액 — null 이면 들지 않는다(NC · 시키지 않은 공정). */
  sum: SmtAmountSum | null;
  /** 팝업에서 확인할 것의 수. */
  warnCount: number;
  notes: SmtOrderItemNote[];
  /** 반영본에서 바뀐 금액의 SmartSMT 값(§9.7) · 트랙에서 온 값일 때의 이름. */
  sources: readonly SmtSourceNote[];
  trackLabel: string;
  currency: string | null;
  /** 팝업이 있는가 — 시키지 않은 공정 · 기본 제공 작업은 줄이 전부다. */
  detail: boolean;
}

export interface SmtOrderGroup {
  key: SmtOrderGroupKey;
  label: string;
  items: SmtOrderItem[];
  amountText: string;
  tone: SmtAmountTone;
  /** 합계의 바탕 — 금액이 있는 항목이 없으면 null(시키지 않은 공정). */
  sum: SmtAmountSum | null;
}

export interface SmtOrderSource {
  pcb: SmtPcbView | null;
  parts: SmtPartsCardView | null;
  bom: SmtPartsBomView | null;
  nc: SmtNcView | null;
  stencil: SmtStencilView | null;
  assembly: SmtAssemblyView | null;
  handSolder: SmtHandSolderView | null;
  addons: SmtAddonsView | null;
  currency: string | null;
  /** 진행 줄이 서는 묶음(§18) — 항목이 없어도 남긴다. */
  progressGroups: readonly SmtOrderGroupKey[];
}

const NOT_ORDERED = '—';

const sumOf = (amount: number | null): SmtAmountSum => (amount === null ? { known: 0, unknown: 1 } : { known: amount, unknown: 0 });
const toneOf = (sum: SmtAmountSum): SmtAmountTone => (sum.unknown > 0 ? 'warning' : 'normal');
const joined = (parts: readonly (string | null)[]): string => parts.filter((part): part is string => part !== null && part !== '').join(' · ');

/** 값이 정해진 항목의 공통 칸 — 나머지는 항목마다 덮어쓴다. */
const baseItem = (key: SmtOrderItemKey, testId: string, title: string, currency: string | null): SmtOrderItem => ({
  key,
  testId,
  title,
  kind: null,
  meta: '',
  amountText: NOT_ORDERED,
  tone: 'muted',
  sum: null,
  warnCount: 0,
  notes: [],
  sources: [],
  trackLabel: '',
  currency,
  detail: true,
});

const pcbItem = (pcb: SmtPcbView): SmtOrderItem => {
  const base: SmtOrderItem = { ...baseItem('pcb', 'smt-pcb', 'PCB 제작', pcb.currency), kind: pcb.kind };
  if (!pcb.ordered) return { ...base, meta: `이 주문에서 시키지 않음 — ${smtBlockReasonLabel(pcb.reason)}`, detail: false };
  const sum = sumOf(pcb.amount);
  return {
    ...base,
    meta: joined([pcb.qty === null ? null : `${String(pcb.qty)}장`, pcb.summary]),
    // 자동 가격이 없는 종류(Advance)는 smteyes 와 같이 "담당자 견적", 그 밖은 '미정'.
    amountText: pcb.amount === null && pcb.reason === 'KIND_NOT_PRICED' ? '담당자 견적' : smtAmount(pcb.amount, pcb.currency),
    tone: toneOf(sum),
    sum,
    warnCount: pcb.warnings.length,
    notes: pcb.leadTime?.urgent === true ? [{ text: `제작기간 ${smtLeadTimeText(pcb.leadTime)}`, tone: 'warning', testId: 'smt-pcb-lead' }] : [],
    sources: pcb.sources,
    trackLabel: pcb.amount === null ? 'PCB 확정 전' : 'PCB 확정가',
  };
};

const partsItem = (parts: SmtPartsCardView, bom: SmtPartsBomView): SmtOrderItem => {
  const base = baseItem('parts', 'smt-parts-card', '부품 구매', parts.currency);
  if (!parts.ordered) return { ...base, meta: `이 주문에서 사지 않음 — ${smtBlockReasonLabel(parts.reason)}`, detail: false };
  const sum = sumOf(parts.amount);
  const notes: SmtOrderItemNote[] = [];
  if (bom.substitutes.length > 0) {
    notes.push({ text: `대체품 ${String(bom.substitutes.length)}종`, tone: 'info', testId: 'smt-parts-substitute-count' });
  }
  if (parts.unpriced.lines > 0) {
    notes.push({ text: `가격 없음 ${String(parts.unpriced.lines)}종 별도`, tone: 'warning', testId: 'smt-parts-unpriced-count' });
  }
  if (parts.quotedAsNotice !== null) notes.push({ text: `${parts.quotedAs ?? ''} 방식 견적`, tone: 'warning', testId: 'smt-parts-quoted-as' });
  const head = `${String(parts.total.lines)}종 · ${String(parts.total.refs)}개 · 도급 (샘플피씨비 구매)`;
  return {
    ...base,
    meta: parts.headline === null ? head : `${head} — ${parts.headline}`,
    amountText: smtAmount(parts.amount, parts.currency),
    tone: toneOf(sum),
    sum,
    warnCount: bom.review.pending,
    notes,
    sources: parts.sources,
    trackLabel: parts.amount === null ? 'BOM 확정 전' : 'BOM 확정가',
  };
};

const ncItem = (nc: SmtNcView, currency: string | null): SmtOrderItem => ({
  ...baseItem('nc', 'smt-nc', 'NC', currency),
  meta: `${String(nc.rows.length)}줄 · ${String(nc.refCount)}개 — ${nc.headline} (구매 · 실장비 제외)`,
  amountText: '금액 제외',
  warnCount: nc.markedButMounted.length,
});

const stencilItem = (stencil: SmtStencilView, currency: string | null): SmtOrderItem => {
  const sum = sumOf(stencil.amount);
  const where = [stencil.sidesText, stencil.sets === null ? null : `${String(stencil.sets)}개`]
    .filter((part): part is string => part !== null)
    .join(' ');
  return {
    ...baseItem('stencil', 'smt-stencil', '메탈마스크', currency),
    meta: joined([where, stencil.formula]),
    amountText: smtAmount(stencil.amount, currency),
    tone: toneOf(sum),
    sum,
    warnCount: stencil.warnings.length,
    sources: stencil.sources,
    trackLabel: '메탈마스크 공급가',
  };
};

const assemblyItem = (assembly: SmtAssemblyView, currency: string | null): SmtOrderItem => ({
  ...baseItem('assembly', 'smt-assembly', 'SMT 조립', currency),
  meta: joined([
    assembly.sides === null ? null : smartsmtLabel(SMARTSMT_ASSEMBLY_SIDES_LABELS, assembly.sides),
    assembly.pointsPerPcba === null ? null : `장당 ${smtCount(assembly.pointsPerPcba)}점`,
    assembly.sets === null ? null : `${String(assembly.sets)}세트`,
    '부품별 실장 비용 + 작업 준비 비용',
  ]),
  amountText: smtSumText(assembly.total, currency),
  tone: toneOf(assembly.total),
  sum: assembly.total,
  warnCount: assembly.warnings.length,
});

const handSolderItem = (solder: SmtHandSolderView, currency: string | null): SmtOrderItem => {
  const sum = sumOf(solder.amount);
  return {
    ...baseItem('handSolder', 'smt-handsolder', '수삽', currency),
    meta: joined([
      solder.partCount === null ? null : `${String(solder.partCount)} EA`,
      solder.headline,
      solder.totalPins === null ? null : `총 Pin 수 ${smtCount(solder.totalPins)}개`,
    ]),
    amountText: smtAmount(solder.amount, currency),
    tone: toneOf(sum),
    sum,
    warnCount: smtHandSolderWarnCount(solder),
    sources: solder.sources,
  };
};

const addonsItem = (addons: SmtAddonsView, currency: string | null): SmtOrderItem => {
  const sum = sumOf(addons.amount);
  return {
    ...baseItem('addons', 'smt-addons', '추가 작업 · 검사', currency),
    meta: addons.selectedLabels.length === 0 ? '고른 작업 없음' : addons.selectedLabels.join(' · '),
    amountText: smtAmount(addons.amount, currency),
    tone: toneOf(sum),
    sum,
    notes:
      addons.editedCount > 0 ? [{ text: `담당자 변경 ${String(addons.editedCount)}`, tone: 'info', testId: 'smt-addons-edited' }] : [],
  };
};

// smteyes Order 화면 맨 끝의 고정 문구(§12.10) — 견적서에 칸이 없다. SMT 를 시킨 주문에만.
const basicItem = (currency: string | null): SmtOrderItem => ({
  ...baseItem('basic', 'smt-basic-work', '기본 제공 작업', currency),
  meta: 'PCB 분할 · 세척 · 완충 및 외부포장 — 조립비에 포함',
  amountText: smtAmount(0, currency ?? 'KRW'),
  tone: 'normal',
  sum: { known: 0, unknown: 0 },
  detail: false,
});

/** 묶음 합계 — 금액이 있는 항목이 하나면 그 항목의 글자 그대로(담당자 견적 · 미정), 여럿이면 더한 값. */
const groupOf = (
  key: SmtOrderGroupKey,
  label: string,
  items: readonly (SmtOrderItem | null)[],
  currency: string | null,
): SmtOrderGroup => {
  const shown = items.filter((item): item is SmtOrderItem => item !== null);
  const counted = shown.flatMap((item) => (item.sum === null ? [] : [{ item, sum: item.sum }]));
  const first = counted[0];
  if (first === undefined) return { key, label, items: shown, amountText: NOT_ORDERED, tone: 'muted', sum: null };
  if (counted.length === 1) return { key, label, items: shown, amountText: first.item.amountText, tone: first.item.tone, sum: first.sum };
  const total = counted.reduce<SmtAmountSum>(
    (acc, { sum }) => ({ known: acc.known + sum.known, unknown: acc.unknown + sum.unknown }),
    { known: 0, unknown: 0 },
  );
  return { key, label, items: shown, amountText: smtSumText(total, currency), tone: toneOf(total), sum: total };
};

/**
 * 견적서에 온 항목을 묶음으로 — 순서는 예상 견적의 통합 견적서와 같다. 항목도 진행 줄도 없는 묶음은 뺀다
 * (시키지 않은 공정이라 항목이 없어도, 고객이 보내는 자재의 입고를 적을 진행 줄이 있으면 남는다).
 */
export function readSmtOrderGroups(source: SmtOrderSource): SmtOrderGroup[] {
  const { pcb, parts, bom, nc, stencil, assembly, handSolder, addons, currency, progressGroups } = source;
  return [
    groupOf('pcb', 'PCB', [pcb === null ? null : pcbItem(pcb)], currency),
    groupOf(
      'parts',
      'PARTS',
      [parts === null || bom === null ? null : partsItem(parts, bom), nc === null ? null : ncItem(nc, currency)],
      currency,
    ),
    groupOf('stencil', '메탈마스크', [stencil === null ? null : stencilItem(stencil, currency)], currency),
    groupOf(
      'pcba',
      'PCBA',
      [
        assembly === null ? null : assemblyItem(assembly, currency),
        handSolder === null ? null : handSolderItem(handSolder, currency),
        addons === null ? null : addonsItem(addons, currency),
        assembly === null ? null : basicItem(currency),
      ],
      currency,
    ),
  ].filter((group) => group.items.length > 0 || progressGroups.includes(group.key));
}
