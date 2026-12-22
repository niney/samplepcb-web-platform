import type { RouteLocationRaw } from 'vue-router';
import {
  SMT_ASSEMBLY_STAGES,
  SMT_ASSEMBLY_STAGE_LABELS,
  SMT_SUPPLIED_KIND_LABELS,
  type AdminSmtAssemblyEventType,
  type AdminSmtAssemblyType,
  type AdminSmtDeliveryType,
  type AdminSmtOrderMateType,
  type AdminSmtQueueItemType,
  type AdminSmtWorkProgressType,
  type SmtAssemblyStage,
  type SmtPartKind,
} from '@sp/api-contract';
import { kstToday } from '@sp/utils';
import type { StatusBadge } from '@/next/components/common/badge-types';
import { smtQuoteTo } from '@/next/smt-navigation';
import { smtInspectionHeldNames, smtInspectionMissingText } from './smt-inspection';
import type { SmtAddonsView } from './smt-addons';
import type { SmtAssemblyView } from './smt-assembly';
import { smtCount, smtDateTime } from './smt-format';
import type { SmtHandSolderView } from './smt-handsolder';
import type { SmtRequestFact, SmtRequestView } from './smt-request';

// SMT 「생산·납품」 — 목록(SmtQueuePage)과 상세 탭(SmtProductionCard)이 함께 쓰는 말과 값(docs/SMARTSMT_INTEGRATION.md §23).
// 단계는 자재 검수 → 키팅 → SMT 작업 → 조립 검사 → 배송 준비 → 배송 중 → 배송 완료. 앞의 다섯은 의뢰에 적고(계약 SMT_ASSEMBLY_STAGES),
// 뒤의 둘은 주문 상태(od)가 말한다. 자재 검수는 작업지시서의 줄을 모두 확인해야 끝난다(§23.6).

/** 단계 배지의 색 — 생산 중은 파랑, 보낼 수 있으면 초록. */
export const smtStageVariant = (stage: SmtAssemblyStage): 'secondary' | 'info' | 'success' =>
  stage === 'done' ? 'success' : stage === 'none' ? 'secondary' : 'info';

/** 아직 들어오지 않은 자재 — 시킨 파트와 고객이 보내는 자재(사급). */
export const smtWaitingNames = (item: { waiting: readonly SmtPartKind[]; waitingSupplied: readonly SmtPartKind[] }): string =>
  [...item.waiting.map((kind) => SMT_SUPPLIED_KIND_LABELS[kind]), ...item.waitingSupplied.map((kind) => `${SMT_SUPPLIED_KIND_LABELS[kind]}(사급)`)].join(' · ');

/** 같은 주문의 기다리는 의뢰 — '의뢰 2' · '의뢰 2 외 1건'. */
export const smtMatesText = (mates: readonly AdminSmtOrderMateType[]): string => {
  const [first] = mates;
  if (first === undefined) return '';
  return mates.length === 1 ? first.title : `${first.title} 외 ${String(mates.length - 1)}건`;
};

/** 시각을 짧게 — 올해면 '12-16 10:20', 아니면 연도까지. 주문의 시각('YYYY-MM-DD HH:mm:ss')은 이미 한국 시각이다. */
export const smtStamp = (value: string | null, today = kstToday()): string => {
  if (value === null || value === '') return '—';
  const text = /^\d{4}-\d\d-\d\d \d\d:\d\d/.test(value) ? value.slice(0, 16) : smtDateTime(value);
  return text.startsWith(`${today.slice(0, 4)}-`) ? text.slice(5) : text;
};

/** 작업지시서를 어디까지 확인했나 — '작업지시서 확인 48 / 127', 사유를 적은 줄이 있으면 '· 사유 3건'. 작업지시서가 없으면 빈 글자. */
export const smtWorkCheckText = (work: AdminSmtWorkProgressType | null): string =>
  work === null
    ? ''
    : `작업지시서 확인 ${String(work.done)} / ${String(work.total)}${work.noted > 0 ? ` · 사유 ${String(work.noted)}건` : ''}`;

/** 송장 한 줄 — 'CJ대한통운 1234'. 택배가 아니면 방법 이름만 있다. 보내기 전이면 빈 글자. */
export const smtInvoiceText = (delivery: AdminSmtDeliveryType | null): string =>
  delivery === null ? '' : [delivery.company, delivery.invoiceNo].filter((text) => text !== null && text !== '').join(' ');

// ── 목록 ────────────────────────────────────────────────────────────────────────────────

/** 이 줄이 지금 어디인가 — 보낸 뒤에는 주문이, 자재가 덜 왔으면 자재가 말한다. */
export const smtQueueBadge = (item: AdminSmtQueueItemType): StatusBadge => {
  switch (item.bucket) {
    case 'closed':
      return { label: '배송 완료', variant: 'secondary' };
    case 'shipping':
      return { label: '배송 중', variant: 'info' };
    case 'materials':
      return { label: '자재 대기', variant: 'secondary' };
    case 'check':
      return { label: SMT_ASSEMBLY_STAGE_LABELS.none, variant: 'warning' };
    case 'kitting':
    case 'assembling':
    case 'inspecting':
      return { label: SMT_ASSEMBLY_STAGE_LABELS[item.bucket], variant: smtStageVariant(item.bucket) };
    case 'to_ship':
    case 'mates':
      return { label: SMT_ASSEMBLY_STAGE_LABELS.done, variant: 'success' };
  }
};

/** 배지 아래 한 줄 — 무엇을 기다리는가. 말할 것이 없으면 빈 글자. */
export const smtQueueNote = (item: AdminSmtQueueItemType): string => {
  switch (item.bucket) {
    case 'materials':
      return `입고 대기: ${smtWaitingNames(item)}`;
    case 'check':
      return smtWorkCheckText(item.workCheck);
    case 'kitting':
    case 'assembling':
    case 'inspecting':
      return item.materialsReady ? '' : `덜 들어온 자재: ${smtWaitingNames(item)}`;
    case 'to_ship': {
      if (!item.assembled) return '조립을 시키지 않은 의뢰';
      if (item.inspections === null) return '';
      // 판정이 「적합」이 아니면 배송할 때 사유를 묻는다. 검사성적서를 내지 않은 것은 알리기만 한다(§26).
      const held = smtInspectionHeldNames(item.inspections);
      const missing = smtInspectionMissingText(item.inspections);
      return [held === '' ? '' : `검사 판정: ${held}`, missing === '' ? '' : `검사성적서 미발급: ${missing}`].filter((text) => text !== '').join(' · ');
    }
    case 'mates':
      return `같은 주문의 「${smtMatesText(item.waitingMates)}」를 기다림`;
    case 'shipping':
    case 'closed':
      return '';
  }
};

export interface SmtQueueAction {
  label: string;
  /** 지금 할 일 — 파란 단추. */
  primary: boolean;
  to: RouteLocationRaw | null;
}

/** 줄의 단추 — 다음에 할 일을 적는다. 일은 SMT 상세에서 한다. 자재가 덜 왔으면 「선적·입고」 탭으로 보낸다. */
export const smtQueueAction = (item: AdminSmtQueueItemType, currentFullPath: string): SmtQueueAction => {
  const view = item.bucket === 'materials' ? 'logistics' : 'production';
  const to = item.quoteRowId === null ? null : smtQuoteTo(item.quoteRowId, currentFullPath, { view });
  switch (item.bucket) {
    case 'check':
      // 확인할 줄이 남았으면 검수를 마칠 수 없다.
      return { label: item.workCheck !== null && item.workCheck.done < item.workCheck.total ? '자재 검수' : '검수 완료', primary: true, to };
    case 'kitting':
      return { label: 'SMT 작업 시작', primary: false, to };
    case 'assembling':
      return { label: '조립 검사 시작', primary: false, to };
    case 'inspecting':
      return { label: '조립 검사 완료', primary: false, to };
    case 'to_ship':
      return { label: '배송 처리', primary: true, to };
    case 'mates':
      return { label: '보기', primary: false, to };
    case 'shipping':
      return { label: '배송 완료', primary: false, to };
    case 'materials':
      return { label: '입고 보기', primary: false, to };
    case 'closed':
      return { label: '보기', primary: false, to };
  }
};

// ── 상세 — 단계별 기록 ────────────────────────────────────────────────────────────────────

type WorkStage = Exclude<SmtAssemblyStage, 'none' | 'done'>;
const WORK_LABELS: Readonly<Record<WorkStage, string>> = { kitting: '키팅', assembling: 'SMT 작업', inspecting: '조립 검사' };
const WORK_STAGES: readonly WorkStage[] = ['kitting', 'assembling', 'inspecting'];
const isWorkStage = (stage: SmtAssemblyStage): stage is WorkStage => stage !== 'none' && stage !== 'done';

export interface SmtProductionRow {
  key: 'check' | WorkStage | 'ship';
  label: string;
  state: 'done' | 'now' | 'todo';
  badge: StatusBadge;
  /** '12-16 10:20 · admin' — 기록이 없으면 '—'. */
  startedAt: string;
  endedAt: string;
  note: string;
}

interface WorkRecord {
  start: AdminSmtAssemblyEventType;
  end: AdminSmtAssemblyEventType | null;
}

/** 지금 단계까지 온 길만 남긴 기록 — 되돌린 단계의 기록은 지운다(되돌린 일 자체는 이력에 있다). */
const recordsOf = (history: readonly AdminSmtAssemblyEventType[]): Map<WorkStage, WorkRecord> => {
  const records = new Map<WorkStage, WorkRecord>();
  for (const event of history) {
    if (event.shipped) continue;
    const forward = SMT_ASSEMBLY_STAGES.indexOf(event.to) > SMT_ASSEMBLY_STAGES.indexOf(event.from);
    const from = isWorkStage(event.from) ? records.get(event.from) : undefined;
    if (forward) {
      if (from !== undefined) from.end = event;
      if (isWorkStage(event.to)) records.set(event.to, { start: event, end: null });
      continue;
    }
    if (isWorkStage(event.from)) records.delete(event.from);
    const back = isWorkStage(event.to) ? records.get(event.to) : undefined;
    if (back !== undefined) back.end = null;
  }
  return records;
};

/** 변경 이력 한 줄의 제목 — '키팅 중 → SMT 작업 중' · '배송 처리' · '배송 처리(BOM 자재 검사성적서 보류)'. */
export const smtEventTitle = (event: AdminSmtAssemblyEventType): string => {
  if (!event.shipped) return `${SMT_ASSEMBLY_STAGE_LABELS[event.from]} → ${SMT_ASSEMBLY_STAGE_LABELS[event.to]}`;
  return event.shippedHeld === null ? '배송 처리' : `배송 처리(${event.shippedHeld})`;
};

const eventText = (event: AdminSmtAssemblyEventType | null | undefined): string =>
  event === null || event === undefined ? '—' : [smtStamp(event.at), event.by].filter((text) => text !== '').join(' · ');
const noteOf = (event: AdminSmtAssemblyEventType | null | undefined): string =>
  event === null || event === undefined ? '' : [event.forced ? '먼저 진행' : '', event.note ?? ''].filter((text) => text !== '').join(' — ');

const ROW_BADGES: Readonly<Record<SmtProductionRow['state'], StatusBadge>> = {
  done: { label: '끝', variant: 'success' },
  now: { label: '진행 중', variant: 'info' },
  todo: { label: '대기', variant: 'secondary' },
};

/** 자재 검수 — 자재가 모두 들어온 때부터 키팅으로 넘긴 때까지. 사유를 적고 먼저 시작했으면 확인하지 않은 줄이 남아 있을 수 있다. */
function checkRow(assembly: AdminSmtAssemblyType, arrivedAt: string | null): SmtProductionRow {
  const state = assembly.stage !== 'none' ? 'done' : assembly.materialsReady ? 'now' : 'todo';
  // 되돌린 뒤 다시 넘겼으면 마지막에 넘긴 때다.
  const passed = state === 'done' ? assembly.history.filter((event) => event.from === 'none').at(-1) : undefined;
  return {
    key: 'check',
    label: '자재 검수',
    state,
    badge: ROW_BADGES[state],
    startedAt: arrivedAt === null || state === 'todo' ? '—' : `${smtStamp(arrivedAt)} · 모두 입고`,
    endedAt: eventText(passed),
    note: state === 'todo' ? '' : smtWorkCheckText(assembly.workCheck),
  };
}

/**
 * 자재 검수 · 키팅 · SMT 작업 · 조립 검사 · 배송 — 언제 누가 시작하고 끝냈는가. 조립을 시키지 않은 의뢰에는 배송 줄만 있다.
 * arrivedAt 은 자재가 모두 들어온 때(「선적·입고」의 값) — 아직이거나 모르면 null.
 */
export function smtProductionRows(assembly: AdminSmtAssemblyType, arrivedAt: string | null): SmtProductionRow[] {
  const at = SMT_ASSEMBLY_STAGES.indexOf(assembly.stage);
  const records = recordsOf(assembly.history);
  const work = !assembly.assembled
    ? []
    : WORK_STAGES.map((stage): SmtProductionRow => {
        const index = SMT_ASSEMBLY_STAGES.indexOf(stage);
        const state = at > index ? 'done' : at === index ? 'now' : 'todo';
        const record = state === 'todo' ? undefined : records.get(stage);
        // 끝낼 때 적은 글은 다음 단계의 시작에도 있다 — 검사를 끝낸 글만 여기 남긴다.
        const notes = [noteOf(record?.start), stage === 'inspecting' ? noteOf(record?.end) : ''].filter((text) => text !== '');
        return { key: stage, label: WORK_LABELS[stage], state, badge: ROW_BADGES[state], startedAt: eventText(record?.start), endedAt: eventText(record?.end), note: notes.join(' / ') };
      });
  const { odStatus, delivery } = assembly;
  const sent = odStatus === '배송' || odStatus === '완료';
  // 지금 나가 있는 배송(마지막 배송 기록)의 사유만 — 되돌린 뒤 적합으로 다시 보냈으면 지난번의 사유는 변경 이력에만 있다.
  const lastShip = sent ? assembly.history.filter((event) => event.shipped).at(-1) : undefined;
  const heldNote = lastShip?.shippedHeld == null ? '' : `${lastShip.shippedHeld}인 채 배송 — ${lastShip.note ?? ''}`;
  const ship: SmtProductionRow = {
    key: 'ship',
    label: '배송',
    state: odStatus === '완료' ? 'done' : sent || assembly.canShip ? 'now' : 'todo',
    badge:
      odStatus === '완료'
        ? { label: '배송 완료', variant: 'success' }
        : sent
          ? { label: '배송 중', variant: 'info' }
          : assembly.canShip
            ? { label: '보낼 수 있음', variant: 'warning' }
            : ROW_BADGES.todo,
    startedAt: sent ? smtStamp(delivery?.shippedAt ?? null) : '—',
    endedAt: '—',
    note: [sent ? smtInvoiceText(delivery) : '', heldNote].filter((text) => text !== '').join(' / '),
  };
  return [...(assembly.assembled ? [checkRow(assembly, arrivedAt)] : []), ...work, ship];
}

// ── 상세 — 작업 내용 ─────────────────────────────────────────────────────────────────────

export interface SmtWorkSource {
  request: SmtRequestView;
  assembly: SmtAssemblyView | null;
  handSolder: SmtHandSolderView | null;
  addons: SmtAddonsView | null;
}

/** 작업에 쓰지 않는 요청 — 「고객 요청」에서 본다. */
const NOT_WORK: ReadonlySet<string> = new Set(['order_scenario', 'preorder.region']);

const fact = (key: string, label: string, value: string, side: string | null = null): SmtRequestFact => ({ key, label, value, side });

/** 무엇을 얼마나 만드는가 — 받은 견적서의 값. 현장에서 찾는 것만 추린다. */
export function readSmtWork({ request, assembly, handSolder, addons }: SmtWorkSource): { facts: SmtRequestFact[]; notes: SmtRequestFact[] } {
  const points = assembly?.pointsPerPcba ?? null;
  const sets = assembly?.sets ?? null;
  const pins = handSolder?.totalPins ?? null;
  const picked = addons?.selectedLabels ?? [];
  return {
    facts: [
      request.quantity,
      request.assembly,
      fact('points', '실장 점수', points === null ? '—' : `${smtCount(points)}점 (보드 1장)`, points === null || sets === null ? null : `총 ${smtCount(points * sets)}점 · ${smtCount(sets)}세트`),
      fact('hand_solder', '수삽', handSolder?.headline ?? '없음', pins === null || pins === 0 ? null : `총 ${smtCount(pins)}핀`),
      request.partsForm,
      fact('addons', '추가 작업 · 검사', picked.length === 0 ? '없음' : picked.join(' · ')),
      ...request.options.filter((entry) => !NOT_WORK.has(entry.key)),
    ],
    notes: request.notes,
  };
}
