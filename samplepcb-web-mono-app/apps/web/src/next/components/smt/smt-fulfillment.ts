import { computed, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { RouteLocationRaw } from 'vue-router';
import {
  SMT_ASSEMBLY_ERROR_LABELS,
  SMT_ASSEMBLY_STAGE_LABELS,
  SMT_PART_BLOCK_LABELS,
  SMT_PART_HOLD_LABELS,
  SMT_PART_KIND_LABELS,
  SMT_SUPPLIED_KIND_LABELS,
  isSmtCustomerSupplied,
  smartsmtLabel,
  smtInspectionHoldText,
  type AdminSmtAssemblyBodyType,
  type AdminSmtAssemblyType,
  type AdminSmtPartType,
  type AdminSmtSuppliedType,
  type SmtAssemblyStage,
  type SmtPartKind,
  type SmtSuppliedAction,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { usePcbCompleteCustomerOrder } from '@/admin/useAdminPcbOrders';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import { smtTrackCaseTo } from '@/next/smt-navigation';
import type { SmtOrderGroupKey } from './smt-order-items';
import { smtMatesText, smtStageVariant, smtWaitingNames } from './smt-production';
import { useCreateSmtPart, useKeepSmtParts, useMoveSmtAssembly, useRecordSmtSupplied, useRefreshSmt } from './useAdminSmt';

// 「주요 내용」의 묶음마다 서는 진행 줄(SmtGroupProgress.vue)의 상태와 동작 — 결제된 SMT 의뢰가 끝까지 가는 길
// (docs/SMARTSMT_INTEGRATION.md §13.6 · §13.7 · §18. 12-15 까지는 「이행」이라는 따로 선 카드였다).
// 결제 뒤의 탭(「발주·EQ」 · 「선적·입고」 · 「생산·납품」)도 같은 함수로 적는다 — 어디서 눌러도 같은 일이다.
//   ① 자재: PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다. 파트마다 그 트랙의 Case 하나(PCB · 메탈마스크 = PCB 협력 Case, 부품 = 스마트 BOM Case)를
//      만들고, 거기서 하던 대로 협력사 견적 → 발주 → 입고를 한다. 여기는 만들기와 가는 길, 진행 한 줄, 입고 여부만 보인다 —
//      일은 그 Case 에서 한다.
//      메탈마스크(§19)는 보유한 것을 다시 쓸 수 있다 — 협력사에 발주하기 전이면 여기서 "받지 않음"으로 적는다. Case 가 없는 의뢰(제조 파일
//      없음 · 재사용 · 옛 의뢰)는 입고도 여기서 적는다. Case 가 없는 PCB(제작 규격이 STENCIL · 제조 파일 없음)도 같다(§34.4).
//      고객이 보내는 자재(사급 — 시키지 않은 파트 · 사급으로 표시된 부품 줄)도 말해 줄 Case 가 없어 여기서 입고를 적는다(§13.13).
//   ② 생산(§23): samplepcb 가 직접 한다. 자재가 모두 입고되면 자재 검수 → 키팅 → SMT 작업 → 조립 검사 → 배송 준비로 한 칸씩 올린다(내릴 수도
//      있다). 자재 검수는 작업지시서의 줄을 모두 확인해야 끝난다(§23.6) — 확인은 「생산·납품」 탭에서 한다.
//      자재가 덜 들어왔는데 시작해야 하면(부분 입고) 사유를 적고 시작한다. 조립을 시키지 않은 의뢰에는 이 단계가 없다.
//   ③ 배송: 조립 검사를 마친 뒤(조립을 시키지 않았으면 다 들어온 뒤) 고객에게 보낸다(통합 주문의 배송 처리 — PCB 고객 배송과 같은 대화상자).
//      배송은 주문 하나로 나간다 — 같은 주문의 다른 의뢰가 남았으면 기다린다.
// 판매가는 이 견적의 확정 금액 하나다. 파트의 Case 는 원가만 다룬다.

export interface SmtFulfillmentSource {
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: number;
  parts: readonly AdminSmtPartType[];
  /** SMT 생산 — 주문되지 않은 의뢰 · 읽지 못했으면 null(PCBA 줄을 그리지 않는다). */
  assembly: AdminSmtAssemblyType | null;
  /** 배송 대화상자에 보일 고객 · 의뢰 이름. */
  customerLabel: string;
  projectName: string;
  /** 작업지시서를 확인하는 자리(「생산·납품」 탭) — 이미 그 탭이거나 갈 수 없으면 null. */
  workOrderTo?: RouteLocationRaw | null;
}

/** 파트(PCB · 메탈마스크 · 부품)의 진행 줄. */
export interface SmtPartProgress {
  part: AdminSmtPartType;
  /** 직접 적는 자재 — 시키지 않은 파트(사급) · 시킨 메탈마스크(§19) · Case 없는 PCB(§34.4). 그 밖의 트랙에 맡긴 파트는 그 Case 가 말하므로 null. */
  supplied: AdminSmtSuppliedType | null;
  /** 그 기록이 Case 대신 말하는가 — Case 가 없거나, 이미 입고 확인 · 받지 않음으로 적었다. */
  bySupplied: boolean;
  /** 그 트랙의 Case 로 가는 길 — 아직 없으면 null. */
  to: RouteLocationRaw | null;
  caseName: string;
  /** 아직 Case 가 없는 까닭 — 만들 수 없는 이유, 자동으로 만들지 않고 담당자에게 맡긴 까닭(§34). 따로 까닭이 없으면 빈 글자. */
  caseReason: string;
  /** 그 까닭 — 없으면 '아직 진행 건이 없습니다'. */
  reason: string;
}

const CASE_NAMES: Readonly<Record<SmtPartKind, string>> = { pcb: 'PCB', stencil: '메탈마스크', parts: 'BOM' };

const failText = (e: unknown, fallback: string): string => (e instanceof ApiRequestError && e.message !== '' ? e.message : fallback);

/** 그 단계로 올리는 단추. */
const NEXT_LABELS: Readonly<Record<SmtAssemblyStage, string>> = {
  none: '자재 검수로',
  kitting: '검수 완료',
  assembling: 'SMT 작업 시작',
  inspecting: '조립 검사 시작',
  done: '조립 검사 완료',
};

/** 시킨 메탈마스크 · Case 없는 PCB 를 이미 입고 확인 · 받지 않음으로 적었는가 — 메탈마스크는 그 기록이 Case 보다 앞선다. */
const isSettled = (item: AdminSmtSuppliedType | null): boolean => item !== null && item.reason === 'in_house' && item.status !== 'waiting';

/** 입고를 적는 대화상자의 안내와 보기 — 자재마다 적을 때가 다르다. */
const RECORD_GUIDES: Readonly<Record<'customer' | 'stencil' | 'pcb', Readonly<Record<'received' | 'waived', { guide: string; example: string }>>>> = {
  customer: {
    received: { guide: '고객이 보낸 자재가 들어와 수량 · 상태를 확인했을 때 적어 주세요.', example: '예: PCB 22장 도착(12/5), 외관 이상 없음' },
    waived: { guide: '고객에게서 받을 자재가 없을 때만 적어 주세요(예: 보유 메탈마스크 재사용).', example: '예: 지난 주문의 메탈마스크를 다시 씁니다' },
  },
  stencil: {
    received: { guide: '주문한 메탈마스크가 들어왔을 때 적어 주세요. 업체 · 원가를 메모로 남겨 두면 나중에 찾기 쉽습니다.', example: '예: ○○스텐실 · 양면 2 SET · 240,000원 · 12/5 도착' },
    waived: { guide: '새로 만들지 않을 때만 적어 주세요(예: 지난 주문의 메탈마스크 재사용).', example: '예: 지난 주문의 메탈마스크를 다시 씁니다' },
  },
  pcb: {
    received: { guide: '진행 건 없이 들인 PCB 가 들어왔을 때 적어 주세요. 어디서 왔는지(업체 · 고객)와 수량을 메모로 남겨 두면 나중에 찾기 쉽습니다.', example: '예: 고객이 보낸 PCB 22장 도착(12/5)' },
    waived: { guide: '받을 PCB 가 없을 때만 적어 주세요(예: 메탈마스크만 만드는 의뢰).', example: '예: 메탈마스크만 만드는 의뢰입니다' },
  },
};

/** 이 의뢰에서 할 일이 끝났는가 — 조립 검사를 마쳤거나, 조립을 시키지 않았고 다 들어왔다(서버의 판정과 같다). */
const isFinished = (a: AdminSmtAssemblyType): boolean => a.stage === 'done' || (!a.assembled && a.materialsReady);

/**
 * 지금 단계 — 「생산·납품」 목록의 배지와 같은 말이다: 자재가 덜 왔고 시작하지 않았으면 자재 대기, 다 왔으면 자재 검수.
 * 조립을 시키지 않은 의뢰에는 생산 단계가 없다 — 다 들어왔으면 배송 준비다. 결제 전이면 무엇을 기다리는지 말하지 않는다(생산 전).
 */
const stageBadgeOf = (a: AdminSmtAssemblyType): { stageLabel: string; stageVariant: 'secondary' | 'info' | 'success' | 'warning' } => {
  const stage = isFinished(a) ? 'done' : a.assembled ? a.stage : 'none';
  if (stage !== 'none') return { stageLabel: SMT_ASSEMBLY_STAGE_LABELS[stage], stageVariant: smtStageVariant(stage) };
  if (a.blockReason !== null) return { stageLabel: '생산 전', stageVariant: 'secondary' };
  return a.materialsReady ? { stageLabel: SMT_ASSEMBLY_STAGE_LABELS.none, stageVariant: 'warning' } : { stageLabel: '자재 대기', stageVariant: 'secondary' };
};

/** 작업지시서에 확인하지 않은 줄 수 — 자재가 다 들어온 자재 검수에서만. 남아 있으면 검수를 마칠 수 없다(서버가 막는다, §23.6). */
const checkLeftOf = (a: AdminSmtAssemblyType): number =>
  a.blockReason === null && a.assembled && a.stage === 'none' && a.materialsReady && a.workCheck !== null ? a.workCheck.total - a.workCheck.done : 0;

/** 단계 옆의 한 줄 — 무엇을 기다리는가. 생산 중에는 단계가 말하므로 빈 글자다. */
const assemblyNote = (a: AdminSmtAssemblyType, nothingToReceive: boolean): string => {
  if (a.blockReason !== null) return smartsmtLabel(SMT_ASSEMBLY_ERROR_LABELS, a.blockReason, '');
  if (isFinished(a) && a.waitingMates.length > 0) return `같은 주문의 「${smtMatesText(a.waitingMates)}」가 끝나면 함께 배송합니다`;
  if (!a.assembled) {
    return `조립을 시키지 않은 의뢰입니다 — ${a.materialsReady ? '바로 배송할 수 있습니다' : `입고 대기: ${smtWaitingNames(a)}`}`;
  }
  if (a.stage !== 'none') return a.materialsReady || a.stage === 'done' ? '' : `덜 들어온 자재: ${smtWaitingNames(a)}`;
  if (!a.materialsReady) return `입고 대기: ${smtWaitingNames(a)}`;
  const left = checkLeftOf(a);
  if (left > 0) return `작업지시서의 남은 ${String(left)}줄을 확인하면 검수를 마칠 수 있습니다`;
  return nothingToReceive ? '받을 자재가 없습니다 — 준비되면 시작해 주세요' : '작업지시서를 모두 확인했습니다 — 검수를 마칠 수 있습니다';
};

/** 의뢰가 없으면(아직 못 읽음 · 진행을 보일 것이 없음) null 을 돌려주는 함수를 받는다 — 그때는 진행 줄이 하나도 없다. */
export function useSmtFulfillment(source: () => SmtFulfillmentSource | null) {
  const create = useCreateSmtPart();
  const keeping = useKeepSmtParts();
  const move = useMoveSmtAssembly();
  const supply = useRecordSmtSupplied();
  const complete = usePcbCompleteCustomerOrder();
  const refresh = useRefreshSmt();
  /** 실패한 일은 그 묶음의 진행 줄 아래에 적는다 — 카드가 길어 머리에 두면 누른 자리에서 보이지 않는다. */
  const error = ref<{ group: SmtOrderGroupKey; text: string } | null>(null);
  const fail = (group: SmtOrderGroupKey, text: string): void => {
    error.value = { group, text };
  };
  const pendingKind = ref<SmtPartKind | null>(null);
  const shipOdId = ref<string | null>(null);
  watch(
    () => source()?.orderRowId,
    () => {
      error.value = null;
    },
  );

  // 직접 적는 자재 — 시키지 않은 파트(사급, §13.13)와 시킨 메탈마스크(§19) · Case 없는 PCB(§34.4)는 그 파트 줄에서,
  // 부품을 시켰지만 일부 줄이 사급이면 따로 선 줄에서 입고를 적는다.
  const supplied = computed(() => source()?.assembly?.supplied ?? []);
  const suppliedOf = (kind: SmtPartKind): AdminSmtSuppliedType | null =>
    supplied.value.find((item) => item.kind === kind && item.reason !== 'customer_lines') ?? null;
  const extraSupplied = computed(() => supplied.value.filter((item) => item.reason === 'customer_lines'));
  const sentItems = computed(() => supplied.value.filter((item) => isSmtCustomerSupplied(item.reason)));
  // 주문됐고 아직 배송 전이면 적을 수 있다(결제 전에도 — 자재가 입금보다 먼저 올 수 있다).
  const suppliedEditable = computed(() => {
    const assembly = source()?.assembly ?? null;
    return assembly !== null && assembly.blockReason !== 'ORDER_CLOSED' && assembly.blockReason !== 'ORDER_SHIPPED';
  });

  // 그 트랙의 Case 로 건너간다 — 그 Case 의 '돌아가기'가 이 의뢰로 오게 지금 주소를 실어 보낸다(§13.8).
  const route = useRoute();
  const caseTo = (part: AdminSmtPartType): RouteLocationRaw | null =>
    part.refId === null ? null : smtTrackCaseTo(part.kind, part.refId, route.fullPath);

  const partRows = computed<SmtPartProgress[]>(() =>
    (source()?.parts ?? [])
      .map((part) => {
        const item = suppliedOf(part.kind);
        const caseReason =
          part.blockReason !== null
            ? smartsmtLabel(SMT_PART_BLOCK_LABELS, part.blockReason, '')
            : part.holdReason !== null
              ? smartsmtLabel(SMT_PART_HOLD_LABELS, part.holdReason, '')
              : '';
        return {
          part,
          supplied: item,
          bySupplied: item !== null && (part.refId === null || isSettled(item)),
          to: caseTo(part),
          caseName: `${CASE_NAMES[part.kind]} 진행 건 #${String(part.refId)}`,
          caseReason,
          reason: caseReason === '' ? '아직 진행 건이 없습니다' : caseReason,
        };
      })
      // 시키지 않았고 받을 자재도 아직 없으면(주문 전) 할 일이 없다 — 항목 줄이 "시키지 않음"을 말한다.
      .filter((row) => row.part.requested || row.to !== null || row.supplied !== null),
  );
  const partOf = (group: SmtOrderGroupKey): SmtPartProgress | null => partRows.value.find((row) => row.part.kind === group) ?? null;
  const extraOf = (group: SmtOrderGroupKey): AdminSmtSuppliedType[] => extraSupplied.value.filter((item) => item.kind === group);

  const requestedParts = computed(() => (source()?.parts ?? []).filter((part) => part.requested));
  /** 협력 Case 로 들이는 파트 — 이미 기록으로 끝낸 메탈마스크 · PCB(받지 않음 · Case 없이 받음)는 Case 가 필요 없다. */
  const caseParts = computed(() => requestedParts.value.filter((part) => part.refId !== null || !isSettled(suppliedOf(part.kind))));
  const requestedCount = computed(() => requestedParts.value.filter((part) => !isSettled(suppliedOf(part.kind))).length);
  /** 카드 머리의 한 줄 — "파트 2 / 2 · 입고 1 / 3 · 사급 0 / 1". 진행을 보일 것이 없으면 빈 글자. */
  const countText = computed(() => {
    if (source() === null) return '';
    const made = caseParts.value.filter((part) => part.refId !== null).length;
    // 입고 — 그 Case 의 입고 확인, 또는 메탈마스크 · PCB 의 기록(받지 않음도 끝난 것으로 센다).
    const total = requestedParts.value.length;
    const received = requestedParts.value.filter((part) => part.received || isSettled(suppliedOf(part.kind))).length;
    const sentDone = sentItems.value.filter((item) => item.status !== 'waiting').length;
    return [
      `파트 ${String(made)} / ${String(caseParts.value.length)}`,
      ...(total > 0 ? [`입고 ${String(received)} / ${String(total)}`] : []),
      ...(sentItems.value.length > 0 ? [`사급 ${String(sentDone)} / ${String(sentItems.value.length)}`] : []),
    ].join(' · ');
  });

  async function make(kind: SmtPartKind, recreate = false): Promise<void> {
    const orderRowId = source()?.orderRowId;
    if (orderRowId === undefined || create.isPending.value) return;
    // 누른 순간에 보이던 진행 건 — 확인창을 띄워 둔 사이 화면이 새로 읽혀도 바뀌지 않는다. 그 뒤에 다른 담당자가 손댔으면 서버가 멈춘다(§31.4).
    const shown = source()?.parts.find((part) => part.kind === kind);
    const { refId = null, quoteRowId = null, stamp = null } = shown ?? {};
    const seen = refId === null || quoteRowId === null ? null : { refId, quoteRowId, ...(stamp === null ? {} : { stamp }) };
    if (recreate && seen === null) return;
    // 다시 만들기 — 옛 Case 가 담당자가 바꾼 부품 · 협력사 견적 · 확정가째 지워진다. 무엇이 지워지는지 말하고 한 번 더 묻는다.
    const old = shown?.stale === true ? null : (shown?.oldParts ?? null);
    const picks = old === null ? (kind === 'parts' ? '담당자가 바꾼 부품, ' : '') : old.staffLines > 0 ? `담당자가 바꾼 부품 ${String(old.staffLines)}줄, ` : '';
    if (
      recreate &&
      !(await confirmDialog({
        title: old === null ? '새 견적으로 다시 만들기' : '새 수량의 부품으로 다시 만들기',
        message: `${SMT_PART_KIND_LABELS[kind]} 진행 건을 지우고 ${old === null ? '지금 견적으로' : 'SmartSMT 가 새 수량으로 다시 고른 부품으로'} 새로 만듭니다. 그 진행 건에서 ${picks}받은 협력사 견적과 확정가도 함께 지워집니다.`,
        confirmLabel: '다시 만들기',
        tone: 'danger',
      }))
    ) {
      return;
    }
    error.value = null;
    pendingKind.value = kind;
    try {
      await create.mutateAsync({ orderRowId, kind, ...(recreate && seen !== null ? { recreate: seen } : {}) });
    } catch (e) {
      fail(kind, failText(e, '진행 건을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    } finally {
      pendingKind.value = null;
    }
  }

  /** [지금 부품 유지](§34) — 새 견적에서 바뀐 부품을 진행 건에 옮기지 않는다. 고객이 고른 것이 빠지는 일이라 무엇이 어떻게 보이는지 말하고 묻는다. */
  async function keep(): Promise<void> {
    const orderRowId = source()?.orderRowId;
    const part = source()?.parts.find((row) => row.kind === 'parts');
    if (orderRowId === undefined || part === undefined || keeping.isPending.value) return;
    const { refId, quoteRowId, stamp, changedParts } = part;
    if (refId === null || quoteRowId === null || stamp === null || changedParts === null) return;
    const lines = changedParts.length;
    if (
      !(await confirmDialog({
        title: '지금 부품 유지',
        message:
          lines === 0
            ? '진행 건의 부품 · 협력사 견적 · 확정가를 그대로 두고 새 견적에 잇습니다.'
            : `새 견적에서 바뀐 부품 ${String(lines)}줄을 진행 건에 옮기지 않습니다. 진행 건의 부품 · 협력사 견적 · 확정가는 그대로이고, 견적을 확정하면 그 ${String(lines)}줄은 담당자가 바꾼 부품으로 고객에게 보입니다.`,
        confirmLabel: '지금 부품 유지',
      }))
    ) {
      return;
    }
    error.value = null;
    try {
      await keeping.mutateAsync({ orderRowId, seen: { refId, quoteRowId, stamp } });
    } catch (e) {
      fail('parts', failText(e, '지금 부품을 유지하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    }
  }

  // ── 직접 적는 자재 입고(사급 · 시킨 메탈마스크 · Case 없는 PCB) ─────────────────────
  async function recordSupplied(item: AdminSmtSuppliedType | null, action: SmtSuppliedAction): Promise<void> {
    const orderRowId = source()?.orderRowId;
    if (item === null || orderRowId === undefined || supply.isPending.value) return;
    error.value = null;
    const inHouse = item.reason === 'in_house';
    const name = inHouse ? SMT_SUPPLIED_KIND_LABELS[item.kind] : `${SMT_SUPPLIED_KIND_LABELS[item.kind]}(사급)`;
    const fallback = '자재 입고를 적지 못했습니다. 잠시 후 다시 시도해 주세요.';
    const send = (note?: string): Promise<void> =>
      supply
        .mutateAsync({ orderRowId, body: { kind: item.kind, action, ...(note === undefined || note === '' ? {} : { note }) } })
        .then(() => undefined)
        .catch((e: unknown) => {
          throw new Error(failText(e, fallback));
        });
    if (action === 'undone') {
      if (!(await confirmDialog(`${name}의 「${item.status === 'waived' ? '받지 않음' : '입고 확인'}」을 되돌릴까요? 다시 입고 대기가 됩니다.`))) return;
      try {
        await send();
      } catch (e) {
        fail(item.kind, e instanceof Error ? e.message : fallback);
      }
      return;
    }
    // 메모를 받는 대화상자가 열린 채로 저장한다 — 실패하면 적은 글이 남는다.
    const waive = action === 'waived';
    const { guide, example } = RECORD_GUIDES[inHouse && item.kind !== 'parts' ? item.kind : 'customer'][action];
    await promptDialog({
      title: waive ? `${name} — 받지 않음` : `${name} — 입고 확인`,
      description: `${guide} ${waive ? '생산 시작을 막지 않게 됩니다.' : '고객 주문내역의 진행 표시도 함께 바뀝니다.'}${item.tracked ? ' 메탈마스크 진행 건은 남지만 할 일 목록에서 빠집니다.' : ''}`,
      confirmLabel: waive ? '받지 않음으로 적기' : '입고 확인',
      fields: [
        {
          name: 'note',
          label: waive ? '사유' : '메모',
          type: 'textarea',
          required: waive,
          maxlength: 500,
          placeholder: example,
        },
      ],
      submit: (values) => send(values.note ?? ''),
      errorFallback: fallback,
    });
  }

  // ── 생산 ─────────────────────────────────────────────────────────────────────────────
  const assemblyView = computed(() => {
    const a = source()?.assembly ?? null;
    if (a === null) return null;
    // 자재가 덜 들어왔다 — 시작하려면 사유를 적는다(강제 시작). 시작한 뒤에는 다시 묻지 않는다.
    const waitingMaterials = a.assembled && a.stage === 'none' && !a.materialsReady;
    // 끝나지 않은 고객 확인 요청(§13.9) — 회신을 기다리지 않고 올리려면 사유를 적는다.
    const openEq = a.openEqs > 0;
    const needsForce = waitingMaterials || openEq;
    return {
      a,
      ...stageBadgeOf(a),
      /** 끝났지만 같은 주문의 다른 의뢰를 기다린다. */
      waitsForMates: a.blockReason === null && isFinished(a) && a.waitingMates.length > 0,
      needsForce,
      waitingMaterials,
      openEq,
      /** 확인하지 않은 줄이 남아 검수를 마칠 수 없다 — 단추를 막는다. */
      checkLeft: checkLeftOf(a),
      nextLabel: a.next === null ? '' : waitingMaterials ? '자재 입고 전 시작…' : openEq ? `${NEXT_LABELS[a.next]}…` : NEXT_LABELS[a.next],
      note: assemblyNote(a, requestedCount.value === 0 && a.supplied.every((item) => item.status === 'waived')),
      // 가장 최근 것부터.
      history: [...a.history].reverse(),
    };
  });

  async function sendMove(body: AdminSmtAssemblyBodyType, fallback: string): Promise<void> {
    const orderRowId = source()?.orderRowId;
    if (orderRowId === undefined) return;
    await move.mutateAsync({ orderRowId, body }).catch((e: unknown) => {
      throw new Error(failText(e, fallback));
    });
  }

  async function advance(): Promise<void> {
    const view = assemblyView.value;
    if (view?.a.next == null || view.checkLeft > 0 || move.isPending.value) return;
    error.value = null;
    const to = view.a.next;
    const fallback = '생산 단계를 바꾸지 못했습니다. 잠시 후 다시 시도해 주세요.';
    if (view.needsForce) {
      const waitingText = view.waitingMaterials
        ? `아직 입고되지 않은 자재가 있습니다(${smtWaitingNames(view.a)}). 이미 들어온 자재가 있으면 먼저 그 Case(고객이 보낸 자재는 그 줄)에서 입고를 확인해 주세요. 먼저 들어온 자재로 시작하는 경우에만 사유를 적고 진행해 주세요.`
        : '';
      const eqText = view.openEq
        ? `끝나지 않은 고객 확인 요청이 ${String(view.a.openEqs)}건 있습니다. 회신을 기다리지 않고 진행하는 사유를 적어 주세요.`
        : '';
      // 사유를 받는 대화상자가 열린 채로 저장한다 — 실패하면 적은 사유가 남는다.
      await promptDialog({
        title: view.waitingMaterials ? '자재 입고 전에 생산 시작' : '고객 확인이 끝나기 전에 진행',
        description: [waitingText, eqText].filter((text) => text !== '').join(' '),
        confirmLabel: view.waitingMaterials ? '먼저 시작' : NEXT_LABELS[to],
        fields: [{ name: 'note', label: '사유', type: 'textarea', required: true, maxlength: 500, placeholder: '예: 부품 일부는 다음 주 입고 — TOP 면부터 작업' }],
        submit: (values) => sendMove({ to, force: true, note: values.note ?? '' }, fallback),
        errorFallback: fallback,
      });
      return;
    }
    try {
      await sendMove({ to }, fallback);
    } catch (e) {
      fail('pcba', e instanceof Error ? e.message : fallback);
    }
  }

  async function revert(): Promise<void> {
    const view = assemblyView.value;
    if (view?.a.prev == null || move.isPending.value) return;
    const to = view.a.prev;
    // 자재 검수와 키팅은 고객 화면에 보이지 않는다 — 거기서 내리는 것은 고객에게 아무것도 바꾸지 않는다.
    const seen = view.a.stage === 'kitting' ? '' : ' 고객 주문내역의 진행 표시도 함께 바뀝니다.';
    if (!(await confirmDialog(`생산 단계를 「${SMT_ASSEMBLY_STAGE_LABELS[to]}」(으)로 되돌릴까요?${seen}`))) return;
    error.value = null;
    const fallback = '생산 단계를 되돌리지 못했습니다. 잠시 후 다시 시도해 주세요.';
    try {
      await sendMove({ to }, fallback);
    } catch (e) {
      fail('pcba', e instanceof Error ? e.message : fallback);
    }
  }

  // ── 고객 배송 ─────────────────────────────────────────────────────────────────────────
  function openShip(): void {
    shipOdId.value = source()?.assembly?.odId ?? null;
  }

  function closeShip(): void {
    shipOdId.value = null;
    // 대화상자는 PCB 주문 훅으로 주문을 바꾼다 — SMT 화면(주문 상태 배지 · 생산 단계)은 따로 다시 부른다.
    refresh();
  }

  async function finish(): Promise<void> {
    const odId = source()?.assembly?.odId ?? null;
    if (odId === null || complete.isPending.value) return;
    if (!(await confirmDialog('배송 완료로 처리할까요? 주문이 「완료」가 됩니다.'))) return;
    error.value = null;
    try {
      await complete.mutateAsync(odId);
      refresh();
    } catch (e) {
      fail('pcba', failText(e, '배송 완료로 처리하지 못했습니다.'));
    }
  }

  /** 진행 줄이 서는 묶음 — 견적서에 항목이 없어도 이 묶음은 보인다(고객이 보내는 자재의 입고를 적는 자리). */
  const groups = computed<SmtOrderGroupKey[]>(() => [
    ...partRows.value.map((row) => row.part.kind),
    ...extraSupplied.value.map((item) => item.kind),
    ...(assemblyView.value === null ? [] : (['pcba'] as const)),
  ]);

  // reactive 로 싸서 내준다 — 받는 쪽(진행 줄)이 .value 없이 읽는다.
  return reactive({
    orderRowId: computed(() => source()?.orderRowId ?? null),
    customerLabel: computed(() => source()?.customerLabel ?? ''),
    projectName: computed(() => source()?.projectName ?? ''),
    workOrderTo: computed(() => source()?.workOrderTo ?? null),
    groups,
    countText,
    partOf,
    extraOf,
    suppliedEditable,
    assembly: assemblyView,
    error,
    pendingKind,
    creating: create.isPending,
    keeping: keeping.isPending,
    supplying: supply.isPending,
    moving: move.isPending,
    completing: complete.isPending,
    /** 「적합」이 아닌 검사 판정 — 있으면 배송할 때 사유를 적는다(§26). */
    heldText: computed(() => smtInspectionHoldText(source()?.assembly?.inspectionHolds ?? [], source()?.orderRowId ?? null)),
    shipOdId,
    make,
    keep,
    recordSupplied,
    advance,
    revert,
    openShip,
    closeShip,
    finish,
  });
}

export type SmtFulfillment = ReturnType<typeof useSmtFulfillment>;
