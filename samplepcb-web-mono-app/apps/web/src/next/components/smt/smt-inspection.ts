import {
  SMT_INSPECTION_KINDS,
  SMT_INSPECTION_KIND_LABELS,
  SMT_INSPECTION_STATUS_LABELS,
  SMT_INSPECT_DECISION_LABELS,
  smtBomInspectionProblems,
  smtInspectionDocNoText,
  smtPcbaInspectionProblems,
  type AdminSmtBomInspectionBodyType,
  type AdminSmtBomSheetType,
  type AdminSmtInspectionMetaType,
  type AdminSmtInspectionStatesType,
  type AdminSmtInspectionsType,
  type AdminSmtPcbaInspectionBodyType,
  type AdminSmtPcbaSheetType,
  type SmtInspectDecision,
  type SmtInspectionKind,
  type SmtInspectionStatus,
} from '@sp/api-contract';
import type { StatusBadge } from '@/next/components/common/badge-types';
import { smtStamp } from './smt-production';

// SMT 검사성적서(docs/SMARTSMT_INTEGRATION.md §26) — 카드 · 작성 창 · 인쇄 문서가 함께 쓰는 글과 변환.
// 칸의 값과 발급 점검은 계약(schemas/smartsmt-inspection.ts)에 있다. 여기는 화면의 글과, 종이의 칸 ↔ 보내는 값만 맡는다.

export const SMT_INSPECTION_FORM_CODES: Readonly<Record<SmtInspectionKind, string>> = { pcba: 'QC-01', bom: 'BOM-QC' };

/** 고르는 칸의 선택지 — 값과 양식의 글. */
export const optionsOf = <T extends string>(values: readonly T[], labels: Readonly<Record<T, string>>): { value: T; label: string }[] =>
  values.map((value) => ({ value, label: labels[value] }));

/** 수량 칸의 글 ↔ 값 — 빈 칸 · 숫자가 아닌 글은 "아직 없음"(null). */
export const inspectQtyText = (value: number | null): string => (value === null ? '' : String(value));
export const inspectQtyOf = (text: string): number | null => (/^\d{1,7}$/.test(text.trim()) ? Number(text.trim()) : null);

const STATUS_VARIANTS: Readonly<Record<SmtInspectionStatus, StatusBadge['variant']>> = { none: 'secondary', draft: 'warning', issued: 'success' };
export const smtInspectionStatusBadge = (status: SmtInspectionStatus): StatusBadge => ({ label: SMT_INSPECTION_STATUS_LABELS[status], variant: STATUS_VARIANTS[status] });

const DECISION_VARIANTS: Readonly<Record<SmtInspectDecision, StatusBadge['variant']>> = { pass: 'success', hold: 'warning', fail: 'danger' };
export const smtInspectionDecisionBadge = (decision: SmtInspectDecision | null): StatusBadge | null =>
  decision === null ? null : { label: SMT_INSPECT_DECISION_LABELS[decision], variant: DECISION_VARIANTS[decision] };

export interface SmtInspectionCardRow {
  kind: SmtInspectionKind;
  label: string;
  status: StatusBadge;
  docNo: string;
  decision: StatusBadge | null;
  /** 발급한 때와 사람 — 발급 전이면 마지막으로 저장한 때. */
  stamp: string;
  /** 지금 적을 수 없는 까닭 — 발급했거나 적을 수 있으면 null. */
  blockedText: string | null;
  /** 적을 수도 없고 적어 둔 것도 없다 — 열 것이 없다. */
  empty: boolean;
  /** 열기 단추의 글. */
  action: string;
  primary: boolean;
}

const stampOf = (meta: AdminSmtInspectionMetaType): string => {
  if (meta.status === 'issued') return [smtStamp(meta.issuedAt), meta.issuedBy ?? ''].filter((part) => part !== '').join(' · ');
  return meta.savedAt === null ? '—' : `${smtStamp(meta.savedAt)} 저장`;
};

/** 카드의 두 줄 — 성적서마다 어디까지 됐고 무엇을 누르면 되는가. */
export function smtInspectionCardRows(data: AdminSmtInspectionsType): SmtInspectionCardRow[] {
  return SMT_INSPECTION_KINDS.map((kind) => {
    const { meta, sheet } = data[kind];
    const issued = meta.status === 'issued';
    const status: StatusBadge = meta.applicable ? smtInspectionStatusBadge(meta.status) : { label: '해당 없음', variant: 'secondary' };
    return {
      kind,
      label: SMT_INSPECTION_KIND_LABELS[kind],
      status,
      docNo: smtInspectionDocNoText(meta),
      decision: issued ? smtInspectionDecisionBadge(sheet.decision) : null,
      stamp: stampOf(meta),
      blockedText: issued || meta.writable ? null : meta.blockedText,
      empty: meta.status === 'none' && !meta.writable,
      action: issued ? '보기 · 인쇄' : meta.status === 'none' ? '작성' : meta.writable ? '이어서 작성' : '초안 보기',
      primary: !issued && meta.writable,
    };
  });
}

/** 판정이 「적합」이 아닌 성적서 — 'PCBA 부적합 · BOM 보류'. 없으면 빈 글자. */
export const smtInspectionHeldNames = (states: Pick<AdminSmtInspectionStatesType, 'pcbaDecision' | 'bomDecision'>): string =>
  ([['PCBA', states.pcbaDecision], ['BOM', states.bomDecision]] as const)
    .flatMap(([name, decision]) => (decision === null || decision === 'pass' ? [] : [`${name} ${SMT_INSPECT_DECISION_LABELS[decision]}`]))
    .join(' · ');

/** 발급하지 않은 성적서의 이름 — 'PCBA · BOM'. 둘 다 발급했으면 빈 글자. 부품 줄이 없는 의뢰에는 BOM 성적서가 없다. */
export const smtInspectionMissingText = (states: Pick<AdminSmtInspectionStatesType, 'pcba' | 'bom' | 'bomApplicable'>): string =>
  [states.pcba === 'issued' ? null : 'PCBA', states.bom === 'issued' || !states.bomApplicable ? null : 'BOM'].filter((name) => name !== null).join(' · ');

// ── 종이의 칸 → 보내는 값 ─────────────────────────────────────────────────────────────────

export const toSmtPcbaInspectionBody = ({ photos, ...fields }: AdminSmtPcbaSheetType): AdminSmtPcbaInspectionBodyType => ({
  ...fields,
  photos: photos.map(({ fileId, caption }) => ({ fileId, caption })),
});

export const toSmtBomInspectionBody = (sheet: AdminSmtBomSheetType): AdminSmtBomInspectionBodyType => ({
  inspectedOn: sheet.inspectedOn,
  customer: sheet.customer,
  orderNo: sheet.orderNo,
  product: sheet.product,
  bomRev: sheet.bomRev,
  arrivedOn: sheet.arrivedOn,
  rows: sheet.rows.map(({ key, basis, received, photoNo, status }) => ({ key, basis, received, photoNo, status })),
  results: sheet.results,
  coc: sheet.coc,
  notes: sheet.notes,
  decision: sheet.decision,
  inspector: sheet.inspector,
  approver: sheet.approver,
  photos: sheet.photos.map(({ fileId, label, lot, arrival }) => ({ fileId, label, lot, arrival })),
});

/** 발급할 수 없는 까닭 — 화면이 보내기 전에 같은 점검을 한다(서버가 다시 본다). */
export const smtInspectionProblems = (kind: SmtInspectionKind, sheet: AdminSmtPcbaSheetType | AdminSmtBomSheetType): string[] =>
  kind === 'pcba' ? smtPcbaInspectionProblems(sheet as AdminSmtPcbaSheetType) : smtBomInspectionProblems(sheet as AdminSmtBomSheetType);

// ── 검사자 · 승인자 이름 기억 ──────────────────────────────────────────────────────────────
// 관리자 계정이 하나라 로그인한 사람으로 가를 수 없다 — 이름을 적게 하고, 이 브라우저에서 마지막으로 발급한 이름을 다음 성적서에 채워 준다.

const SIGNERS_KEY = 'sp-smt-inspection-signers';
export interface SmtInspectionSigners {
  inspector: string;
  approver: string;
}
export function readSmtInspectionSigners(): SmtInspectionSigners {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SIGNERS_KEY) ?? '{}');
    const record = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    return { inspector: typeof record.inspector === 'string' ? record.inspector : '', approver: typeof record.approver === 'string' ? record.approver : '' };
  } catch {
    return { inspector: '', approver: '' };
  }
}
export function rememberSmtInspectionSigners(signers: SmtInspectionSigners): void {
  try {
    window.localStorage.setItem(SIGNERS_KEY, JSON.stringify(signers));
  } catch {
    // 저장 공간을 쓸 수 없는 브라우저 — 다음에 다시 적으면 된다.
  }
}
