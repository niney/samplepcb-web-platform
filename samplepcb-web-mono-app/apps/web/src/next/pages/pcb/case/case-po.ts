import { computed, nextTick, ref } from 'vue';
import { ApiRequestError } from '@sp/shared';
import {
  PCB_PAYMENT_TERM_CUSTOM_DATE,
  PCB_PAYMENT_TERM_NET_7,
  isPcbDeliveryOverdue,
  canReopenPcbEq,
  isPcbEqReviewDecided,
  lastPcbEqReworkBoundary,
  lastPcbStencilInquiry,
  pcbEqForwardLabel,
  pcbEqRejectActionLabel,
  type AdminPcbPoViewType,
  type PcbEqFileTypeType,
  type PcbEqReworkBoundary,
} from '@sp/api-contract';
import { fmtKstDate, kstDateInput, kstDateOnly, kstToday } from '@sp/utils';
import {
  useAdminPcbEqSubstitute,
  useAdminRevertPcbEq,
  useApprovePcbEq,
  useCreatePcbPo,
  useDeleteAdminPcbEqFile,
  useDeletePcbPo,
  usePatchPcbPo,
  useRejectPcbEq,
  useUploadAdminPcbEqFile,
  type AdminPcbEqSubstituteAction,
} from '@/admin/useAdminPcbPos';
import { pcbEqReviewState, type PcbEqReviewDisplay } from '@/lib/pcb-eq-review';
import { useAdminPcbEqReopen } from '@/next/components/pcb/eq/useAdminPcbEqReopen';
import { usePollWhile } from '@/next/components/pcb/eq/usePollWhile';
import type { PcbBadge } from '@/next/components/pcb/pcb-badges';
import { pcbEqReviewBadge, pcbEqRowTitle } from '@/next/components/pcb/pos/pos-badges';
import { confirmDialog, promptDialog, type ConfirmOptions } from '@/next/lib/dialog';
import { addDateOnlyDays, type CaseCore } from './case-core';
import type { CaseRfq } from './case-rfq';

// PCB Case 상세 — 발주서·EQ 패널의 조작. 발행은 결제(paid) 후(게이트는 서버), 프리필은 선정 견적행.
// EQ 승인/반려(스텐실: 확인/보완)는 관리자 몫이고, 협력사 몫 전이는 대행(D11)으로 열어 둔다.

const SUBSTITUTE_LABELS: Record<AdminPcbEqSubstituteAction, string> = {
  'eq-request': 'EQ 요청 대행',
  'production-start': '생산 시작 대행',
  'production-complete': '생산 완료 대행',
};

export const substituteActionOf = (status: string): AdminPcbEqSubstituteAction | null =>
  status === 'issued'
    ? 'eq-request'
    : status === 'eq_done'
      ? 'production-start'
      : status === 'producing'
        ? 'production-complete'
        : null;

/** 대행 버튼 문구 — 갈리는 건 제출 대행 하나다(스텐실엔 'EQ 요청'이라는 단계가 없다). */
export const substituteLabelOf = (po: AdminPcbPoViewType, action: AdminPcbEqSubstituteAction): string =>
  action === 'eq-request' && po.track === 'stencil' ? '확인 요청 대행' : SUBSTITUTE_LABELS[action];

/** 협력사 대행 동작 보기 — 브라우저에 기억한다(옛 화면과 키를 나눈다). */
const PROXY_ACTIONS_KEY = 'sp.next.pcbCase.proxyActions';
const readProxyActions = (): boolean => {
  try {
    return localStorage.getItem(PROXY_ACTIONS_KEY) === '1';
  } catch {
    return false;
  }
};

export function useCasePo(core: CaseCore, rfq: CaseRfq) {
  const {
    specId,
    detail,
    detailQuery,
    adminRows,
    allPos,
    posQuery,
    latestRoundRfqs,
    selectedPoRfq,
    rfqsQuery,
    rfqGate,
    poSelectionGuide,
    expandSection,
    rfqSectionEl,
    actionError,
    surfaceError,
    smtMask,
  } = core;

  // ── 발주서 발행 ────────────────────────────────────────────────────────────
  const poModalOpen = ref(false);
  const poPartnerId = ref<number | null>(null);
  const poPrice = ref('');
  const poRate = ref('');
  const poTerms = ref('');
  const poRemittanceDue = ref('');
  const poDelivery = ref('');
  const poMemo = ref('');
  const createPo = useCreatePcbPo();
  const poIsNet7 = computed(() => poTerms.value.trim() === PCB_PAYMENT_TERM_NET_7);
  const poIsCustomPaymentDate = computed(() => poTerms.value.trim() === PCB_PAYMENT_TERM_CUSTOM_DATE);
  const poRemittanceDuePreview = computed(() => (poIsNet7.value ? addDateOnlyDays(kstToday(), 7) : poRemittanceDue.value));
  const poTargetRfq = computed(() => (selectedPoRfq.value?.partnerId === poPartnerId.value ? selectedPoRfq.value : null));
  const poCanSubmit = computed(
    () =>
      !createPo.isPending.value &&
      poPartnerId.value !== null &&
      poTargetRfq.value !== null &&
      (!poIsCustomPaymentDate.value || poRemittanceDue.value !== ''),
  );
  const poCurrencyOf = (partnerId: number | null): string =>
    adminRows.value.find((r) => r.partnerId === partnerId)?.currency ??
    rfq.assignCandidates.value.find((p) => p.partnerId === partnerId)?.defaultCurrency ??
    'KRW';
  const poSelectionGuideMessage = computed(() => {
    if (latestRoundRfqs.value.some((row) => row.status === 'quoted')) {
      return '발주 전에 협력사를 선정해 주세요. 아래 회신 완료 행의 [선정]을 눌러 주세요.';
    }
    if (latestRoundRfqs.value.length === 0) {
      return '먼저 협력사 견적요청을 보내고, 회신이 오면 협력사를 선정해 주세요.';
    }
    return '아직 선정 가능한 회신이 없습니다. 회신을 기다리거나 [대리 회신]을 등록한 뒤 선정해 주세요.';
  });

  function guidePoSelection(message = poSelectionGuideMessage.value): void {
    poModalOpen.value = false;
    poSelectionGuide.value = message;
    expandSection('rfq');
    void nextTick(() => {
      const section = rfqSectionEl.value;
      section?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const selectButton = section?.querySelector<HTMLButtonElement>('[data-pcb-rfq-select]');
      const nextAction = section?.querySelector<HTMLButtonElement>('[data-pcb-rfq-reply], [data-pcb-rfq-assign]');
      (selectButton ?? nextAction ?? section)?.focus({ preventScroll: true });
    });
  }

  async function openPoModal(): Promise<void> {
    if (rfqGate.value === 'closed') return;
    let selected = selectedPoRfq.value;
    // 진입 직후 RFQ 조회보다 발주 버튼이 먼저 보일 수 있다 — 빈 캐시로 "미배정" 안내를 만들면 곧
    // 회신 행이 떠도 잘못된 안내·포커스가 남는다. 미선정 경로만 한 번 동기화한 뒤 판정한다.
    if (selected === null) {
      await rfqsQuery.refetch();
      selected = selectedPoRfq.value;
    }
    if (selected === null) {
      guidePoSelection();
      return;
    }
    poSelectionGuide.value = '';
    poPartnerId.value = selected.partnerId;
    poPrice.value = '';
    poRate.value = '';
    poTerms.value = '';
    poRemittanceDue.value = '';
    poDelivery.value = kstDateInput(selected.quotedDeliveryDate);
    poMemo.value = '';
    poModalOpen.value = true;
  }
  async function submitPo(): Promise<void> {
    if (specId.value === null) return;
    if (poPartnerId.value === null || poTargetRfq.value === null) {
      guidePoSelection();
      return;
    }
    if (poIsCustomPaymentDate.value && poRemittanceDue.value === '') return;
    actionError.value = '';
    const priceRaw = poPrice.value.replaceAll(',', '').trim();
    const rateRaw = poRate.value.replaceAll(',', '').trim();
    try {
      await createPo.mutateAsync({
        specId: specId.value,
        body: {
          partnerId: poPartnerId.value,
          rfqId: poTargetRfq.value.rfqId,
          ...(priceRaw === '' ? {} : { priceOriginal: Number(priceRaw) }),
          ...(rateRaw === '' ? {} : { exchangeRate: Number(rateRaw) }),
          paymentTerms: poTerms.value.trim() === '' ? null : poTerms.value.trim(),
          remittanceDueOn: poIsCustomPaymentDate.value ? poRemittanceDue.value : null,
          deliveryDate: poDelivery.value === '' ? null : poDelivery.value,
          memo: poMemo.value.trim() === '' ? null : poMemo.value.trim(),
        },
      });
      poModalOpen.value = false;
    } catch (e) {
      if (e instanceof ApiRequestError && e.payload?.error === 'RFQ_NOT_SELECTED') {
        await rfqsQuery.refetch();
        guidePoSelection('선정 상태가 변경되었습니다. 협력사를 다시 선정한 뒤 발주해 주세요.');
        return;
      }
      surfaceError(e, '발주서 발행에 실패했습니다.');
    }
  }

  const approveEq = useApprovePcbEq();
  const rejectEq = useRejectPcbEq();
  const revertEqAdmin = useAdminRevertPcbEq();
  const deletePoMut = useDeletePcbPo();

  // ── 발주 조건 수정 — 발행 뒤에도 결제조건·납기·메모를 고친다. 금액·환율은 서버가 issued 상태로만
  //    허용하는 별도 규칙이라 다루지 않고, 송금은 원장([송금] 패널)이 정본이라 여기 없다. ────────
  const patchPo = usePatchPcbPo();
  const editPo = ref<AdminPcbPoViewType | null>(null);
  const editTerms = ref('');
  const editRemittanceDue = ref('');
  const editDelivery = ref('');
  const editMemo = ref('');
  const editIsNet7 = computed(() => editTerms.value.trim() === PCB_PAYMENT_TERM_NET_7);
  const editIsCustomPaymentDate = computed(() => editTerms.value.trim() === PCB_PAYMENT_TERM_CUSTOM_DATE);
  const editRemittanceDuePreview = computed(() => {
    if (!editIsNet7.value) return editRemittanceDue.value;
    const issuedOn = kstDateOnly(editPo.value?.issuedAt) ?? kstToday();
    return addDateOnlyDays(issuedOn, 7);
  });
  const editCanSubmit = computed(
    () => !patchPo.isPending.value && (!editIsCustomPaymentDate.value || editRemittanceDue.value !== ''),
  );
  function openPoEdit(po: AdminPcbPoViewType): void {
    editPo.value = po;
    editTerms.value = po.paymentTerms ?? '';
    editRemittanceDue.value = kstDateInput(po.remittanceDueOn);
    editDelivery.value = kstDateInput(po.deliveryDate);
    editMemo.value = po.memo ?? '';
  }
  async function submitPoEdit(): Promise<void> {
    const target = editPo.value;
    if (specId.value === null || target === null) return;
    if (editIsCustomPaymentDate.value && editRemittanceDue.value === '') return;
    actionError.value = '';
    try {
      await patchPo.mutateAsync({
        specId: specId.value,
        poId: target.poId,
        body: {
          paymentTerms: editTerms.value.trim() === '' ? null : editTerms.value.trim(),
          remittanceDueOn: editIsCustomPaymentDate.value ? editRemittanceDue.value : null,
          deliveryDate: editDelivery.value === '' ? null : editDelivery.value,
          memo: editMemo.value.trim() === '' ? null : editMemo.value.trim(),
        },
      });
      editPo.value = null;
    } catch (e) {
      surfaceError(e, '발주 조건 수정에 실패했습니다.');
    }
  }

  /** 송금 원장 패널 — 워크큐(송금 메뉴)와 같은 컴포넌트. */
  const remittancePoId = ref<number | null>(null);
  /** EQ 고객 확인 패널(D16 문구형) — 작업공간의 [간단 문구로 묻기]·스텐실 행·문구형 이력이 연다. */
  const eqReviewPo = ref<AdminPcbPoViewType | null>(null);

  // ── EQ 고객 확인 작업공간(D20 문항형 회차) — 넓은 오른쪽 패널. 대상은 **id 로** 들고 목록에서 다시 찾는다
  //    (행 스냅샷을 잡아 두면 승인·첨부로 발주가 바뀌어도 패널이 옛 상태를 본다 — 반려 대화상자와 같은 이유).
  //    패널은 Case 화면 수명 동안 살아 있어(닫으면 숨기만) 저장 안 된 변경이 남는다 — 행 버튼이 '작성 이어가기'.
  const eqWorkspacePoId = ref<number | null>(null);
  const eqWorkspaceOpen = ref(false);
  const eqWorkspacePo = computed<AdminPcbPoViewType | null>(() =>
    eqWorkspacePoId.value === null ? null : (allPos.value.find((p) => p.poId === eqWorkspacePoId.value) ?? null),
  );
  /** 저장 안 된 문항 변경이 있는 발주서(작업공간이 알린다). */
  const eqDirtyPoIds = ref<number[]>([]);
  /** 행의 [EQ 열기] — 스텐실은 문항형 회차가 아니라 문구형 고객 확인 하나다(EQ 라는 말도 없다). */
  function openEqWorkspace(po: AdminPcbPoViewType): void {
    if (po.track === 'stencil') {
      eqReviewPo.value = po;
      return;
    }
    eqWorkspacePoId.value = po.poId;
    eqWorkspaceOpen.value = true;
  }
  /** 행 버튼 문구 — 같은 Case 안에서 닫아 둔 초안 변경이 있으면 이어 쓰게 한다. */
  const eqOpenLabelOf = (po: AdminPcbPoViewType): string =>
    po.track === 'stencil' ? '고객 확인' : eqDirtyPoIds.value.includes(po.poId) ? '작성 이어가기' : 'EQ 열기';
  /** 행에 [EQ 열기]를 둘까 — EQ 트랙은 **승인요청 중이거나 문항형 회차가 하나라도 있으면**(eqRoundCount) 상태와 무관하게
   *  둔다: 반려·추가 EQ 요청으로 발주접수에 돌아와 있어도, 승인·생산 뒤에도 지난 회차의 고객 답을 다시 볼 수 있어야
   *  한다(D20 후속). 요약(eqReview)은 **이번 승인요청 뒤**의 회차만 실어 이 판정에 쓸 수 없다 — 다시 돈 발주가 새
   *  회차 없이 승인·반려되면 요약이 비기 때문이다. 다만 문구형(D16) 확인만 있는 발주와 스텐실(문구형뿐)의 문은
   *  요약으로 남긴다 — eqRoundCount 는 문항형만 센다. */
  const showEqOpen = (po: AdminPcbPoViewType): boolean =>
    po.status === 'eq_requested' || po.eqReview !== null || (po.track === 'eq' && po.eqRoundCount > 0);
  /** 행 칩 — 문항형이면 "EQ 2차 · 회신 대기 D+2", 문구형이면 옛 배지 문구, 회차가 없으면 AI 분석 중·안 됨(D20 P2).
   *  워크큐 배지와 같은 판정·색. */
  const eqChipOf = (po: AdminPcbPoViewType): PcbBadge | null =>
    po.eqReview === null && po.eqAi === null ? null : pcbEqReviewBadge(po.eqReview, po.eqAi);
  // AI 분석은 서버 뒤에서 돈다(10~20초) — 'AI 분석 중' 줄이 있는 동안만 발주 목록을 다시 읽어 칩이 초안·실패로 넘어가게 한다.
  usePollWhile(
    () => allPos.value.some((p) => p.eqAi?.status === 'running'),
    () => void posQuery.refetch(),
    5_000,
  );

  // EQ 고객 확인 표시 — 대화상자를 열지 않아도 "보냈는지·답했는지"가 보인다. 버튼 하나가 상태를
  // 입는다: 미요청 → 확인중 → 승인/반려. 판정은 lib/pcb-eq-review 공용(워크큐 배지와 같은 상태).
  const eqReviewStateOf = (po: AdminPcbPoViewType): PcbEqReviewDisplay => pcbEqReviewState(po.eqReview);
  /** 버튼 문구 — 목록 배지와 달리 결정 일자까지 싣는다(자리가 있다). */
  const eqReviewLabelOf = (po: AdminPcbPoViewType): string => {
    const r = po.eqReview;
    switch (eqReviewStateOf(po)) {
      case 'pending':
        return '고객 확인중';
      case 'overdue':
        return '고객 회신 기한초과';
      case 'approved':
        // D20 문항형 회신(answered)도 '답한 상태' 칸이다 — 승인이 아니라 회신이라 말을 가른다.
        return `${r?.status === 'answered' ? '고객 회신' : '고객 승인'} ${fmtKstDate(r?.decidedAt ?? null)}`;
      case 'rejected':
        return `고객 반려 ${fmtKstDate(r?.decidedAt ?? null)}`;
      default:
        return r?.status === 'draft' ? '작성 중' : '고객 확인';
    }
  };
  const eqReviewTitleOf = (po: AdminPcbPoViewType): string => pcbEqRowTitle(po.eqReview, po.eqAi);

  /** 제작 사양 수정 — 저장하면 견적이 새로 발급되므로 상세를 다시 읽는다. */
  const editableSpec = computed<Record<string, string | number>>(() => detail.value?.spec ?? {});
  const specEditOpen = ref(false);
  const specEditSaved = (): void => {
    void detailQuery.refetch();
  };

  // ── D11 — EQ·생산 대행(협력사 포털 미온보딩 조직 대비) ───────────────────────────
  const eqSubstitute = useAdminPcbEqSubstitute();
  const uploadEqAdmin = useUploadAdminPcbEqFile();
  const deleteEqAdmin = useDeleteAdminPcbEqFile();

  // 스텐실 제출 대행은 입력 대화상자로 — 고객문의사항(선택)을 함께 실을 수 있는 유일한 순간이고(제출
  // 뒤엔 잠긴다), 좌표파일 게이트는 서버가 강제한다(대행이라고 요건이 빠지지 않는다).
  async function substituteStencilRequest(po: AdminPcbPoViewType): Promise<void> {
    actionError.value = '';
    await promptDialog({
      title: '확인 요청 대행',
      description: `${po.partnerName} 대신 확인 요청을 올립니다(이력에 관리자 대행으로 남습니다).${smtMask.value ? '' : ' 좌표파일이 먼저 첨부돼 있어야 합니다.'}`,
      fields: [
        {
          name: 'note',
          label: '고객문의사항 (선택)',
          type: 'textarea',
          placeholder: '협력사가 전달한 문의사항이 있으면 적어 주세요.',
        },
      ],
      confirmLabel: '확인 요청',
      // 좌표파일이 없으면 서버가 COORD_FILE_REQUIRED 로 끊는다 — 그 문구가 대화상자 안에 그대로 보인다.
      errorFallback: '대행 진행에 실패했습니다.',
      submit: async (values) => {
        if (specId.value === null) return;
        await eqSubstitute.mutateAsync({ specId: specId.value, poId: po.poId, action: 'eq-request', note: values.note ?? '' });
      },
    });
  }
  async function runSubstitute(po: AdminPcbPoViewType): Promise<void> {
    if (specId.value === null) return;
    const action = substituteActionOf(po.status);
    if (action === null) return;
    if (action === 'eq-request' && po.track === 'stencil') {
      await substituteStencilRequest(po);
      return;
    }
    if (
      !(await confirmDialog(
        `${po.partnerName} 대신 [${substituteLabelOf(po, action)}]을 진행할까요? (이력에 관리자 대행으로 남습니다)`,
      ))
    )
      return;
    actionError.value = '';
    try {
      await eqSubstitute.mutateAsync({ specId: specId.value, poId: po.poId, action });
    } catch (e) {
      surfaceError(e, '대행 진행에 실패했습니다.');
    }
  }
  function pickEqFileAdmin(po: AdminPcbPoViewType, fileType: PcbEqFileTypeType): void {
    if (specId.value === null) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (file === undefined) return;
      actionError.value = '';
      try {
        await uploadEqAdmin.mutateAsync({ specId: specId.value ?? 0, poId: po.poId, file, fileType });
      } catch (e) {
        surfaceError(e, '파일 업로드에 실패했습니다.');
      }
    };
    input.click();
  }
  async function removeEqFileAdmin(po: AdminPcbPoViewType, fileId: number): Promise<void> {
    if (specId.value === null) return;
    if (!(await confirmDialog({ message: '이 첨부를 삭제할까요?', confirmLabel: '삭제', tone: 'danger' }))) return;
    actionError.value = '';
    try {
      await deleteEqAdmin.mutateAsync({ specId: specId.value, poId: po.poId, fileId });
    } catch (e) {
      surfaceError(e, '파일 삭제에 실패했습니다.');
    }
  }
  async function approvePo(po: AdminPcbPoViewType): Promise<void> {
    if (specId.value === null) return;
    // 고객 확인을 띄워 놓고도 답을 기다리지 않거나, 반려된 건을 그대로 승인하는 사고를 막는다. 서버는
    // 막지 않는다 — 관리자 만능 대행(D11)이 원칙이라 여기서 되묻기만 한다. 어휘는 계약 라벨 사전 하나.
    // 답한 상태(문구형 승인·반려 + 문항형 회신)는 계약 isPcbEqReviewDecided 하나로 판정한다 — 반려만 한 번 더
    // 묻는다. 작성 중(D20 draft)은 고객에게 안 갔지만, 승인하면 EQ 전이가 그 초안을 닫으므로 그 사실을 묻는다.
    //
    // D20 후속 R-1 — 승인은 회신 온 **미전달** 문항형 회차를 협력사에 함께 전달한다(서버). 전달 없이 승인돼
    // 공장이 고객 답을 모른 채 생산에 들어가는 길이 없어졌으므로, 여기서는 되묻지 않고 그 사실만 알린다.
    const approveWord = pcbEqForwardLabel('eq_requested', po.track);
    const review = po.eqReview;
    const note = review?.decisionNote ?? null;
    const warn = (message: string): ConfirmOptions => ({ message, confirmLabel: '그래도 진행', tone: 'danger' });
    const ask: ConfirmOptions | null =
      review === null
        ? null
        : review.status === 'rejected'
          ? warn(`고객이 반려한 건입니다${note === null ? '' : `\n사유: ${note}`}\n\n그래도 ${approveWord} 처리할까요?`)
          : isPcbEqReviewDecided(review.status)
            ? review.format === 'items' && review.status === 'answered' && review.forwardedAt === null
              ? {
                  title: approveWord,
                  message: `승인하면 고객 회신${review.roundNo === null ? '' : `(${String(review.roundNo)}차)`}이 협력사에 함께 전달됩니다 — 포털에 문항별 답이 열리고 메일이 나갑니다.\n\n${approveWord} 처리할까요?`,
                  confirmLabel: approveWord,
                }
              : null
            : review.status === 'requested'
              ? warn(`고객 회신을 기다리는 중입니다.\n\n답을 기다리지 않고 ${approveWord} 처리할까요?`)
              : review.status === 'draft'
                ? warn(`작성 중인 고객 확인 초안이 있습니다(고객에게는 아직 안 보냄).\n\n${approveWord}하면 초안은 닫힙니다. 그래도 진행할까요?`)
                : null;
    if (ask !== null && !(await confirmDialog(ask))) return;
    actionError.value = '';
    try {
      await approveEq.mutateAsync({ specId: specId.value, poId: po.poId });
    } catch (e) {
      surfaceError(e, `${approveWord}에 실패했습니다.`);
    }
  }

  // EQ 반려는 사유와 수정지시 첨부를 함께 받는다(전용 대화상자). ⚠ 대상은 **id 로** 들고 목록에서 다시
  // 찾는다 — 행 스냅샷을 잡아 두면 대화상자 안에서 첨부를 올려도 갱신되지 않는다.
  const rejectPoId = ref<number | null>(null);
  const rejectTarget = computed<AdminPcbPoViewType | null>(() =>
    rejectPoId.value === null ? null : (allPos.value.find((p) => p.poId === rejectPoId.value) ?? null),
  );
  // 고객이 반려한 건이면 그 사유를 채워 둔다(다시 타이핑하지 않게). D20 문항형 회신 뒤의 반려는 '개정 EQ 요청'이라
  // 회신을 반영해 다시 올려 달라는 문장을 채운다(회신 내용은 전달로 이미 포털에 있다).
  const rejectPrefill = computed<string>(() => {
    const review = rejectTarget.value?.eqReview ?? null;
    if (review?.status === 'rejected') return review.decisionNote ?? '';
    if (review?.format === 'items' && review.status === 'answered') {
      const round = review.roundNo === null ? '' : `${String(review.roundNo)}차 `;
      return review.forwardedAt === null
        ? `고객 회신(${round}제조 확인)을 반영한 개정 EQ 를 올려 주세요.`
        : `포털에 전달한 고객 회신(${round}제조 확인)을 반영한 개정 EQ 를 올려 주세요.`;
    }
    return '';
  });
  async function submitReject(reason: string): Promise<void> {
    const po = rejectTarget.value;
    if (specId.value === null || po === null) return;
    actionError.value = '';
    try {
      await rejectEq.mutateAsync({ specId: specId.value, poId: po.poId, reason });
      rejectPoId.value = null;
    } catch (e) {
      surfaceError(e, `${pcbEqRejectActionLabel(po.track)}에 실패했습니다.`);
    }
  }
  async function revertPo(po: AdminPcbPoViewType): Promise<void> {
    if (specId.value === null) return;
    if (
      !(await confirmDialog({
        message:
          po.track === 'stencil' ? '확인 완료를 취소(한 단계 되돌리기)할까요?' : 'EQ 승인을 취소(한 단계 되돌리기)할까요?',
        confirmLabel: '되돌리기',
        tone: 'danger',
      }))
    )
      return;
    actionError.value = '';
    try {
      await revertEqAdmin.mutateAsync({ specId: specId.value, poId: po.poId });
    } catch (e) {
      surfaceError(e, '되돌리기에 실패했습니다.');
    }
  }
  async function removePo(po: AdminPcbPoViewType): Promise<void> {
    if (specId.value === null) return;
    if (
      !(await confirmDialog({
        message: `${po.partnerName} 발주서를 취소할까요? (발주접수 상태만 가능)`,
        confirmLabel: '발주 취소',
        tone: 'danger',
      }))
    )
      return;
    actionError.value = '';
    try {
      await deletePoMut.mutateAsync({ specId: specId.value, poId: po.poId });
    } catch (e) {
      surfaceError(e, '발주 취소에 실패했습니다.');
    }
  }

  // 납기 경과 — 발주 큐와 같은 순수 함수. KST 날짜로 넘긴다(납기는 KST 자정 앵커라 ISO 를 자르면
  // 하루 앞당겨진다).
  const isPoOverdue = (po: AdminPcbPoViewType): boolean =>
    isPcbDeliveryOverdue(po.status, kstDateOnly(po.deliveryDate), kstToday());

  // ── EQ 줄(PoEqBand) — 발주 행 아래 전체 폭. 파일·고객 확인·판정을 **요청 회차**로 갈라 보인다 ─────────
  // 전에는 좁은 칸에 종류별 최신만 펼치고 나머지를 [이전 N]으로 접었다(여정 22호 — 옛 도면을 보고 승인하지 않게).
  // 그 걱정은 회차가 대신 맡는다: 기본은 최신 회차이고, 같은 회차에서 다시 올려 밀린 파일은 뒤로 가며 '이전'이 붙는다.
  /** 줄을 둘까 — 위임(MD 경유)·차단(하위 발주 대기) 발주는 하위에서 진행하므로 보여 줄 것이 있을 때만. */
  const showEqBand = (po: AdminPcbPoViewType): boolean =>
    (po.eqDelegatePoId === null && !po.eqBlocked) || po.eqFiles.length > 0 || po.eqHistory.length > 0 || po.eqReview !== null;
  /** 생산이 시작되면 EQ 줄은 한 줄로 접힌다 — [이력 보기]로 편 발주서. */
  const eqBandExpanded = ref<number[]>([]);
  const toggleEqBand = (poId: number): void => {
    eqBandExpanded.value = eqBandExpanded.value.includes(poId)
      ? eqBandExpanded.value.filter((id) => id !== poId)
      : [...eqBandExpanded.value, poId];
  };

  // ── 협력사 대행 동작 보기(2026-10-11) ─────────────────────────────────────────────
  // 관리자는 협력사 몫(승인요청·생산 시작·완료·발송 시작·첨부)도 다 대행할 수 있다(D11). 그 버튼이 관리자 자신의
  // 판정 버튼과 같은 줄·같은 모양으로 늘 서 있으면 잘못 누르기 쉽다 — 기본은 숨기고 스위치로 편다.
  // **포털 계정이 없는 조직은 스위치와 무관하게 보인다** — 대행이 유일한 길이라 꺼 둔 채 막히면 안 된다.
  const proxyActionsOn = ref(readProxyActions());
  const setProxyActions = (on: boolean): void => {
    proxyActionsOn.value = on;
    try {
      localStorage.setItem(PROXY_ACTIONS_KEY, on ? '1' : '0');
    } catch {
      /* 저장 못 해도 이번 화면에서는 동작한다 */
    }
  };
  const showProxy = (po: AdminPcbPoViewType): boolean => proxyActionsOn.value || !po.partnerHasPortal;
  /** EQ 를 다시 돌게 만든 가장 최근의 경계(시각·사유·종류) — 관리자 반려 또는 협력사 추가 EQ 요청(D20 후속).
   *  상태 칸이 "왜 발주접수로 돌아왔는지"를 말하고 사유를 보여 준다. 둘을 갈라 읽는 건 kind 다. */
  const poRework = (po: AdminPcbPoViewType): PcbEqReworkBoundary | null => lastPcbEqReworkBoundary(po.eqHistory);
  /** 추가 EQ 요청 사유를 쓴 쪽 — 협력사가 포털에서 눌렀는가, 관리자가 대행했는가(경계와 같은 시각의 이력 줄 byRole). */
  const poReopenAuthor = (po: AdminPcbPoViewType, boundary: PcbEqReworkBoundary): string =>
    po.eqHistory.find((e) => e.at === boundary.at && e.toStatus === 'issued')?.byRole === 'ADMIN' ? '관리자 대행' : '협력사';
  /** 스텐실 — 협력사가 확인 요청에 실어 보낸 고객문의사항(현행 제출분). */
  const stencilInquiryOf = (po: AdminPcbPoViewType): { at: string; note: string } | null =>
    po.track === 'stencil' ? lastPcbStencilInquiry(po.eqHistory) : null;
  // 경계 뒤 보완 — 첨부는 승인요청 뒤 잠기므로 보완 파일은 경계(반려·추가 EQ 요청)와 재요청 **사이**에만 올라온다.
  // 그 구간이 비었는데 다시 승인요청이 와 있으면 같은 파일로 재요청한 것이다(승인 버튼 옆에서 말한다). 서버가
  // afterReject 를 같은 경계 기준으로 준다.
  const eqUnfixedAfterReject = (po: AdminPcbPoViewType): boolean =>
    po.status === 'eq_requested' && poRework(po) !== null && !po.eqFiles.some((f) => f.afterReject);

  // ── 추가 EQ 요청 대행(D20 후속 R-2 · D11) — 포털 계정이 없는 조직은 누를 사람이 없다 ────────────
  const reopenEq = useAdminPcbEqReopen();
  /** 대행 버튼을 낼까 — 생산 시작 전(eq_done)·EQ 트랙만(계약), 위임/차단 발주는 하위에서 진행한다. */
  const canSubstituteReopen = (po: AdminPcbPoViewType): boolean =>
    canReopenPcbEq(po.status, po.track) && po.eqDelegatePoId === null && !po.eqBlocked;
  async function substituteReopen(po: AdminPcbPoViewType): Promise<void> {
    actionError.value = '';
    await promptDialog({
      title: '추가 EQ 요청 대행',
      description: `${po.partnerName} 대신 추가 EQ 를 요청합니다(이력에 관리자 대행으로 남습니다). 발주가 '발주접수'로 돌아가 EQ 첨부를 다시 올리고 승인요청할 수 있게 됩니다 — 고객에게는 다음 승인요청 뒤 새 회차로 묻습니다.`,
      fields: [
        {
          name: 'reason',
          label: '무엇을 더 확인해야 하나요',
          type: 'textarea',
          required: true,
          maxlength: 2000,
          placeholder: '예) 고객 회신(2번 B) 반영 시 임피던스 스택업이 바뀝니다 — 적층 구조를 다시 확인해야 합니다.',
        },
      ],
      confirmLabel: '추가 EQ 요청',
      // 서버 문턱(생산 시작됨·스텐실 NOT_EQ_TRACK 등)에 걸리면 그 문구가 대화상자 안에 그대로 보인다.
      errorFallback: '추가 EQ 요청에 실패했습니다.',
      submit: async (values) => {
        if (specId.value === null) return;
        await reopenEq.mutateAsync({ specId: specId.value, poId: po.poId, body: { reason: values.reason ?? '' } });
      },
    });
  }

  return {
    poModalOpen,
    poPartnerId,
    poPrice,
    poRate,
    poTerms,
    poRemittanceDue,
    poDelivery,
    poMemo,
    createPo,
    poIsNet7,
    poIsCustomPaymentDate,
    poRemittanceDuePreview,
    poTargetRfq,
    poCanSubmit,
    poCurrencyOf,
    openPoModal,
    submitPo,
    approveEq,
    rejectEq,
    editPo,
    editTerms,
    editRemittanceDue,
    editDelivery,
    editMemo,
    editIsNet7,
    editIsCustomPaymentDate,
    editRemittanceDuePreview,
    editCanSubmit,
    openPoEdit,
    submitPoEdit,
    remittancePoId,
    eqReviewPo,
    eqWorkspacePoId,
    eqWorkspaceOpen,
    eqWorkspacePo,
    eqDirtyPoIds,
    openEqWorkspace,
    eqOpenLabelOf,
    showEqOpen,
    eqChipOf,
    eqReviewStateOf,
    eqReviewLabelOf,
    eqReviewTitleOf,
    editableSpec,
    specEditOpen,
    specEditSaved,
    runSubstitute,
    pickEqFileAdmin,
    removeEqFileAdmin,
    approvePo,
    rejectPoId,
    rejectTarget,
    rejectPrefill,
    submitReject,
    revertPo,
    removePo,
    isPoOverdue,
    showEqBand,
    eqBandExpanded,
    toggleEqBand,
    proxyActionsOn,
    setProxyActions,
    showProxy,
    poRework,
    poReopenAuthor,
    canSubstituteReopen,
    substituteReopen,
    stencilInquiryOf,
    eqUnfixedAfterReject,
  };
}

export type CasePo = ReturnType<typeof useCasePo>;
