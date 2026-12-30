import type { RouteLocationRaw } from 'vue-router';
import {
  SMT_ASSEMBLY_STAGE_LABELS,
  smtPoRowTurn,
  type AdminSmtAssemblyType,
  type AdminSmtPoBoardItemType,
  type AdminSmtPoDetailType,
  type AdminSmtPoEqType,
  type AdminSmtPoOrderType,
  type AdminSmtPoRowType,
  type AdminSmtSuppliedType,
  type SmtPoRowState,
} from '@sp/api-contract';
import { fmtKstDate, kstToday } from '@sp/utils';
import type { StatusBadge } from '@/next/components/common/badge-types';
import { smtDateTime } from './smt-format';
import type { SmtOrderGroup, SmtOrderGroupKey } from './smt-order-items';
import { SMT_PO_KIND_LABELS, smtPoAction, smtPoConfirmBadge, smtPoDueAtText, smtPoEqBadge, smtPoPartnerText, smtPoStateBadge, type SmtPoAction } from './smt-po-board';

// SMT 상세의 「발주·EQ」 탭이 보이는 값 — 서버가 준 묶음(GET /smt/orders/:id/po-detail)을 단계 줄 · 발주 현황 표 · EQ 목록으로 편다
// (docs/SMARTSMT_INTEGRATION.md §21). 진행 칩 · 단추 · 차례는 목록과 같은 함수(smt-po-board.ts)를 쓴다 — 목록과 상세가 같은 말을 한다.

/** 표의 날짜 — 올해면 '12-05', 아니면 '2025-12-05'. 없으면 '—'. */
export const smtPoDay = (value: string | null, today = kstToday()): string => {
  const day = fmtKstDate(value);
  return day.startsWith(`${today.slice(0, 4)}-`) ? day.slice(5) : day;
};

// ── 단계 줄 ─────────────────────────────────────────────────────────────────────────────

export interface SmtPoStep {
  key: 'order' | 'po' | 'receive' | 'assembly' | 'ship';
  label: string;
  state: 'done' | 'now' | 'todo';
  text: string;
}

/** 자재가 들어온 것으로 치는 상태 — 받지 않기로 한 것도 기다릴 것이 없다. */
const ARRIVED: ReadonlySet<SmtPoRowState> = new Set(['received', 'customer_received', 'waived']);

/**
 * 주문·결제 → 발주·EQ → 입고 → 생산 → 배송. 끝나지 않은 첫 단계가 「지금」이다. 자재가 덜 왔는데 생산을 먼저 시작했으면
 * 생산도 「지금」으로 함께 선다. 생산 단계를 읽지 못했으면(null) 그 단계는 비워 둔다. 조립을 시키지 않은 의뢰의 생산은 다 들어오면 지나간 것이다.
 */
export function smtPoSteps(item: AdminSmtPoBoardItemType, assembly: AdminSmtAssemblyType | null): SmtPoStep[] {
  const closed = item.bucket === 'closed';
  const open = item.rows.filter((row) => smtPoRowTurn(row) !== 'done');
  const materials = item.rows.filter((row) => row.kind !== 'smt');
  const arrived = materials.filter((row) => ARRIVED.has(row.state)).length;
  const allArrived = assembly?.materialsReady ?? arrived === materials.length;
  const stage = assembly?.stage ?? null;
  const assembled = assembly?.assembled !== false;
  const shipText =
    item.odStatus === '완료' ? '배송 완료' : closed ? '배송 중' : item.dueOn === null ? '희망 납기 미지정' : `희망 납기 ${smtPoDay(item.dueOn)}`;

  const steps: (Omit<SmtPoStep, 'state'> & { done: boolean; working?: boolean })[] = [
    { key: 'order', label: '주문·결제', text: smtPoDay(item.orderedAt?.slice(0, 10) ?? null), done: true },
    { key: 'po', label: '발주·EQ', text: closed || open.length === 0 ? '' : `${open.map((row) => SMT_PO_KIND_LABELS[row.kind]).join(' · ')}${open.length > 2 ? '' : ' 남음'}`, done: closed || open.length === 0 },
    {
      key: 'receive',
      label: '입고',
      text: materials.length === 0 ? '받을 자재 없음' : `${String(arrived)} / ${String(materials.length)}${arrived === materials.length && !allArrived ? ' · 사급 대기' : ''}`,
      done: closed || allArrived,
    },
    {
      key: 'assembly',
      label: '생산',
      text: !assembled ? '조립 없음' : stage === null ? '' : closed || stage === 'done' ? '조립 검사 완료' : stage === 'none' && !allArrived ? '자재 대기' : SMT_ASSEMBLY_STAGE_LABELS[stage],
      done: closed || stage === 'done' || (!assembled && allArrived),
      working: assembled && stage !== null && stage !== 'none' && stage !== 'done',
    },
    { key: 'ship', label: '배송', text: shipText, done: item.odStatus === '완료' },
  ];
  const first = steps.findIndex((step) => !step.done);
  return steps.map(({ done, working, ...step }, index) => ({ ...step, state: done ? 'done' : index === first || working === true ? 'now' : 'todo' }));
}

// ── 발주 현황 표 ─────────────────────────────────────────────────────────────────────────

export type SmtPoMaterialKind = 'pcb' | 'parts' | 'stencil';

/** 발주서 한 장 — 부품의 업체별 줄. */
export interface SmtPoOrderLine {
  order: AdminSmtPoOrderType;
  state: string;
  text: string;
  issuedAt: string;
  receivedAt: string;
}

export interface SmtPoTableRow {
  row: AdminSmtPoRowType;
  kind: SmtPoMaterialKind;
  label: string;
  state: StatusBadge;
  /** 업체 — 발주 전이면 견적 회신 수, 업체가 없는 줄은 무엇을 기다리는지. */
  partner: string;
  /** 업체를 적은 것이 아니라 설명이다 — 흐리게 보인다. */
  partnerMuted: boolean;
  /** 발주서 번호 — 한 장일 때만(부품이 여럿이면 업체별 줄이 말한다). */
  poNo: string;
  issuedAt: string;
  dueAt: string;
  eq: (StatusBadge & { title?: string }) | null;
  confirm: StatusBadge | null;
  receivedAt: string;
  /** 입고 칸 옆의 작은 글 — 운송사. */
  carrier: string;
  sale: SmtOrderGroup | null;
  action: SmtPoAction;
  /** 업체별 줄 — 발주서가 둘 이상일 때만. */
  lines: SmtPoOrderLine[];
}

const isMaterialKind = (kind: AdminSmtPoRowType['kind']): kind is SmtPoMaterialKind => kind !== 'smt';
const poNoOf = (order: AdminSmtPoOrderType): string => `PO #${String(order.poId)}`;

/** 입고 칸 — 여럿이면 들어온 발주서 수, 하나면 입고한 날. Case 없이 적은 자재는 적은 날. */
const receivedText = (orders: readonly AdminSmtPoOrderType[], supplied: AdminSmtSuppliedType | null): string => {
  if (orders.length > 1) {
    const done = orders.filter((order) => order.receivedAt !== null).length;
    return done === 0 ? '—' : `${String(done)} / ${String(orders.length)}`;
  }
  const at = orders[0]?.receivedAt ?? (supplied?.status === 'received' ? supplied.at : null);
  return smtPoDay(at);
};

export interface SmtPoTableSource {
  detail: AdminSmtPoDetailType;
  /** 묶음마다의 판매가 — 견적서의 지금 값(「주요 내용」과 같은 합). */
  sales: readonly SmtOrderGroup[];
  /** Case 가 없는 줄에 적을 글 — 메탈마스크 제작 사양, 만들 수 없는 이유. */
  noteOf: (kind: SmtPoMaterialKind) => string;
  /** 직접 적는 자재(사급 · 시킨 메탈마스크)의 기록. */
  suppliedOf: (kind: SmtPoMaterialKind) => AdminSmtSuppliedType | null;
  currentFullPath: string;
}

export function readSmtPoTableRows({ detail, sales, noteOf, suppliedOf, currentFullPath }: SmtPoTableSource): SmtPoTableRow[] {
  return detail.item.rows.flatMap((row) => {
    const { kind } = row;
    if (!isMaterialKind(kind)) return [];
    const orders = detail.orders.filter((order) => order.kind === kind);
    const eq = smtPoEqBadge(row);
    const approvedAt = detail.eqs.find((entry) => entry.kind === kind)?.approvedAt ?? null;
    const partner = smtPoPartnerText(row);
    const note = partner === '' ? noteOf(kind) : '';
    const issued = orders.map((order) => order.issuedAt).sort();
    return [
      {
        row,
        kind,
        label: SMT_PO_KIND_LABELS[kind],
        state: smtPoStateBadge(row),
        partner: partner === '' ? note : partner,
        partnerMuted: row.partnerName === null,
        poNo: orders.length === 1 && orders[0] !== undefined ? poNoOf(orders[0]) : '',
        issuedAt: smtPoDay(issued[0] ?? null),
        dueAt: row.dueAt === null ? '—' : smtPoDay(row.dueAt),
        eq: eq === null || approvedAt === null ? eq : { ...eq, label: `${eq.label} ${smtPoDay(approvedAt)}` },
        confirm: smtPoConfirmBadge(row),
        receivedAt: receivedText(orders, suppliedOf(kind)),
        carrier: orders.length === 1 ? (orders[0]?.carrier ?? '') : '',
        sale: sales.find((group) => group.key === (kind satisfies SmtOrderGroupKey)) ?? null,
        action: smtPoAction(detail.item, row, currentFullPath),
        lines:
          orders.length < 2
            ? []
            : orders.map((order) => ({
                order,
                state: smtPoStateBadge({ ...row, state: order.state, purchase: null }).label,
                text: [order.partnerName, order.itemCount === null ? null : `${String(order.itemCount)}품목`].filter((part) => part !== null).join(' · '),
                issuedAt: smtPoDay(order.issuedAt),
                receivedAt: smtPoDay(order.receivedAt),
              })),
      },
    ];
  });
}

export interface SmtPoTotals {
  /** 발주가 합계 — 하나도 발주하지 않았으면 null. */
  ordered: number | null;
  sale: number;
  /** 판매가에 정해지지 않은 금액이 있다. */
  saleUnknown: boolean;
  /** 발주가에서 빠진 것 — 판매가와 바로 견주지 못하는 까닭. */
  note: string;
}

const CUSTOMER: ReadonlySet<SmtPoRowState> = new Set(['customer_waiting', 'customer_received', 'waived']);

/** 자재 합계 — 아직 발주하지 않은 자재는 발주가에 없다. 두 합계를 그대로 빼면 남는 돈이 아니므로 무엇이 빠졌는지 적는다. */
export function smtPoTotals(rows: readonly SmtPoTableRow[]): SmtPoTotals {
  const amounts = rows.flatMap(({ row }) => (row.amount === null ? [] : [row.amount]));
  const missing = rows.filter(({ row }) => row.amount === null && !CUSTOMER.has(row.state));
  const before = missing.filter(({ row }) => row.partnerName === null && row.state !== 'received').map((entry) => entry.label);
  const bought = missing.filter(({ row }) => row.partnerName === null && row.state === 'received').map((entry) => entry.label);
  const unpriced = missing.filter(({ row }) => row.partnerName !== null).map((entry) => entry.label);
  return {
    ordered: amounts.length === 0 ? null : amounts.reduce((sum, amount) => sum + amount, 0),
    sale: rows.reduce((sum, { sale }) => sum + (sale?.sum?.known ?? 0), 0),
    saleUnknown: rows.some(({ sale }) => (sale?.sum?.unknown ?? 0) > 0),
    note: [
      before.length === 0 ? null : `발주 전이라 발주가에 없음: ${before.join(' · ')}`,
      bought.length === 0 ? null : `진행 건 없이 들여 발주가 없음: ${bought.join(' · ')}`,
      unpriced.length === 0 ? null : `원화 환산 발주가 없음: ${unpriced.join(' · ')}`,
    ]
      .filter((part) => part !== null)
      .join(' / '),
  };
}

/** 표 머리의 한 줄 — "발주 2 / 3 · 입고 1 / 3". 고객이 보내는 자재는 발주에 세지 않는다. */
export function smtPoCountText(rows: readonly SmtPoTableRow[]): string {
  const toOrder = rows.filter(({ row }) => !CUSTOMER.has(row.state));
  const ordered = toOrder.filter(({ row }) => row.partnerName !== null || row.state === 'received').length;
  const arrived = rows.filter(({ row }) => ARRIVED.has(row.state)).length;
  return [toOrder.length === 0 ? null : `발주 ${String(ordered)} / ${String(toOrder.length)}`, rows.length === 0 ? null : `입고 ${String(arrived)} / ${String(rows.length)}`]
    .filter((part) => part !== null)
    .join(' · ');
}

/**
 * 발주 현황 아래의 알림 — 부품을 발주했는데 작업지시서에 사지 않은 부품이 남았다(§23.6). 「모두 입고」는 발주한 것만 보므로 여기서 미리 알린다.
 * 사유를 적고 확인한 줄은 세지 않는다. 키팅을 시작한 뒤에는 말하지 않는다.
 */
export function smtPoMissingText(assembly: AdminSmtAssemblyType | null, rows: readonly SmtPoTableRow[]): string {
  const work = assembly?.stage === 'none' ? assembly.workCheck : null;
  if (work === null || !rows.some(({ kind, row }) => kind === 'parts' && row.partnerName !== null)) return '';
  const { unordered, short } = work;
  return [unordered === 0 ? null : `발주하지 않은 부품 ${String(unordered)}종`, short === 0 ? null : `모자란 부품 ${String(short)}종`].filter((part) => part !== null).join(' · ');
}

// ── EQ · 확인 요청 ───────────────────────────────────────────────────────────────────────

export interface SmtPoEqEntry {
  eq: AdminSmtPoEqType;
  label: string;
  badge: StatusBadge & { title?: string };
  /** 언제 묻고 언제 답을 받았나. */
  times: string;
  /** 질문 대신 적는 한 줄 — 고객에게 물은 것이 없을 때. */
  note: string;
  action: { label: string; primary: boolean; to: RouteLocationRaw | null };
}

/** 고객에게 물은 것이 없는 EQ 를 말로 — 승인했는지, 우리가 볼 차례인지, 협력사를 기다리는지. */
const eqNote = (eq: AdminSmtPoEqType, row: AdminSmtPoRowType): string => {
  const files = eq.fileCount === 0 ? null : `협력사 첨부 ${String(eq.fileCount)}개`;
  if (row.eqApproved) return [files, '고객에게 물은 것 없음'].filter((part) => part !== null).join(' · ');
  if (row.state === 'eq_approve') return [files, '고객에게 물을 것이 있는지 보고 승인해 주세요'].filter((part) => part !== null).join(' — ');
  return row.rework === null ? '협력사가 제조 파일을 확인하고 있습니다' : '협력사가 다시 확인하고 있습니다';
};

export function readSmtPoEqEntries(detail: AdminSmtPoDetailType, currentFullPath: string): SmtPoEqEntry[] {
  return detail.eqs.flatMap((eq) => {
    const row = detail.item.rows.find((entry) => entry.kind === eq.kind);
    if (row === undefined) return [];
    const mask = eq.kind === 'stencil';
    const action = smtPoAction(detail.item, row, currentFullPath);
    const mine = row.state === 'eq_approve';
    const { review } = eq;
    return [
      {
        eq,
        label: mask ? '메탈마스크 확인' : 'PCB EQ',
        badge: row.rework === null && !row.eqApproved && eq.requestedAt === null ? { label: '협력사 확인 중', variant: 'info' } : (smtPoEqBadge(row) ?? { label: mask ? '확인 승인 대기' : 'EQ 승인 대기', variant: 'warning' }),
        times: [
          eq.requestedAt === null ? null : `협력사 요청 ${smtDateTime(eq.requestedAt)}`,
          review === null || review.status === 'draft' ? null : `고객에게 ${smtDateTime(review.requestedAt)}`,
          review?.answeredAt == null ? null : `회신 ${smtDateTime(review.answeredAt)}`,
          review?.forwardedAt == null ? null : `협력사에 전달 ${smtDateTime(review.forwardedAt)}`,
          eq.approvedAt === null ? null : `승인 ${smtDateTime(eq.approvedAt)}`,
        ]
          .filter((part) => part !== null)
          .join(' · '),
        note: review === null ? eqNote(eq, row) : '',
        action: { label: mine ? action.label : mask ? '확인 보기' : 'EQ 보기', primary: mine, to: action.to },
      },
    ];
  });
}

/** 업체 납기의 온전한 날짜 — 칸에는 월-일만 적으므로 툴팁이 말한다. */
export const smtPoDueTitle = (row: AdminSmtPoRowType): string | undefined =>
  row.dueAt === null ? undefined : row.overdue ? `${smtPoDueAtText(row)} — 납기일이 지났는데 아직 생산 완료가 아닙니다` : smtPoDueAtText(row);
