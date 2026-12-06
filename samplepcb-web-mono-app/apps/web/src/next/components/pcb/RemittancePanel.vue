<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { DownloadIcon, TriangleAlertIcon, XIcon } from '@lucide/vue';
import { fmtKstDate, kstDateInput, kstToday } from '@sp/utils';
import icEdit from '@/assets/admin/case/ic-edit.svg';
import icOpenlink from '@/assets/admin/case/ic-openlink-14.svg';
import icAdd from '@/assets/admin/remit/ic-add.svg';
import icLedger from '@/assets/admin/remit/ic-ledger.svg';
import icTrash from '@/assets/admin/remit/ic-trash.svg';
import icUpload from '@/assets/admin/remit/ic-upload.svg';
import {
  downloadRemittanceFile,
  useAdminPcbRemittanceDetail,
  useCreatePcbRemittance,
  useDeletePcbRemittance,
  useDeleteRemittanceFile,
  usePatchPcbRemittance,
  useUploadRemittanceFile,
} from '@/admin/useAdminPcbRemittances';
import { fetchPcbExchangeRate } from '@/admin/pcbExchangeRate';
import { fmtPcbAmount } from '@/lib/pcb-money';
import { confirmDialog } from '@/next/lib/dialog';
import { Alert, AlertDescription, AlertTitle } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { ButtonGroup } from '@/next/components/ui/button-group';
import { Checkbox } from '@/next/components/ui/checkbox';
import { Input } from '@/next/components/ui/input';
import { Label } from '@/next/components/ui/label';
import { Spinner } from '@/next/components/ui/spinner';
import AdmDateInput from '@/next/components/common/AdmDateInput.vue';
import AdmDialog from '@/next/components/common/AdmDialog.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { pcbPoStatusBadge } from './pos/pos-badges';
import {
  PCB_FREE_AS_BADGE,
  pcbRemittanceDueTiming,
  pcbRemittanceStatusBadge,
  pcbReorderRoundBadge,
} from './remittance/remittance-badges';

// 발주서 1건의 송금 원장 — 워크큐(목록)와 Case 상세가 같은 패널을 쓴다(옛 PcbRemittancePanel 포트,
// props·emits 동일). 창구는 여럿, 원장·잔액 계산은 하나다(서버 summarizePcbRemittances 가 정본).
// 호출부가 v-if 로 띄우고 close 로 내린다(열린 채로 마운트된다).
// 모양은 피그마 Samplepcb_Admin 「02-5-1 PCB_PCB송금 상세」(276:127493, 2026-12-06) — 850px 팝업:
//   머리 줄 = 프로젝트명 · 협력사 · 발주 상태 · 송금 상태(송금 상태는 발주서에 하나라 행마다 붙이지 않는다 — 사용자 결정)
//   요약 3칸(발주가 · 송금 합계 · 미지급 잔액) → 원장 실지급(외화) → 송금 기록(메모·증빙은 있을 때만 둘째 줄)
//   → 송금 기록 추가(아래 줄의 [추가] 하나 — 시안의 제목 줄 [추가]는 중복이라 뺐다). 시안의 '기본 통화' 칸은
//   자리표시 '선금 50% 등'이 말하듯 메모 칸이다 — 협력사에게 보인다는 경고를 남긴다.
// caseLink = 송금 목록에서 열었다 — 머리 줄에 [Case 열기]를 두고 누르면 openCase(specId)를 올린다(길은 호출부가 안다).
const props = defineProps<{ poId: number; caseLink?: boolean }>();
const emit = defineEmits<{ close: []; openCase: [specId: number] }>();

const poIdRef = computed<number | null>(() => props.poId);
const detail = useAdminPcbRemittanceDetail(poIdRef);
const data = computed(() => detail.data.value?.data ?? null);
const summary = computed(() => data.value?.summary ?? null);
const rows = computed(() => data.value?.remittances ?? []);
type LedgerRow = (typeof rows.value)[number];

const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};

// ── 무상 A/S 회차 — 지급 대상이 아니다 ──────────────────────────────────────
// 서버가 목록과 같은 판정을 내려 준다. 화면은 잔액을 프리필하지 않고 기록 버튼도 기본으로 잠근다
// (그 숫자가 곧 오지급 버튼이 된다) — 오기록 정정 같은 예외는 체크로 명시할 때만.
const isFreeAs = computed(() => data.value?.isFreeAs ?? false);
const freeAsUnlocked = ref(false);
watch(isFreeAs, () => {
  freeAsUnlocked.value = false;
});

const createMut = useCreatePcbRemittance();
const patchMut = usePatchPcbRemittance();
const deleteMut = useDeletePcbRemittance();
const uploadMut = useUploadRemittanceFile();
const deleteFileMut = useDeleteRemittanceFile();

const error = ref('');
const surface = (e: unknown, fallback: string): void => {
  error.value = e instanceof Error && e.message !== '' ? e.message : fallback;
};

// ── 새 송금 입력 — 잔액을 기본값으로 채운다(대개 남은 만큼 보낸다) ─────────────
const isForeign = computed(() => (summary.value?.currency ?? 'KRW') !== 'KRW');
const formOn = ref(kstToday());
const formAmount = ref('');
const formRate = ref('');
const formRateDate = ref<string | null>(null);
const formRateIsAuto = ref(false);
const formRateLoading = ref(false);
const formRateError = ref('');
const formMemo = ref('');
let formRateRequest = 0;

watch(
  data,
  (d) => {
    if (d === null || d.isFreeAs) return;
    if (formAmount.value === '') {
      formAmount.value = d.summary.balance > 0 ? String(d.summary.balance) : '';
    }
  },
  { immediate: true },
);

const rateCurrency = computed<'USD' | 'CNY' | null>(() => {
  const currency = summary.value?.currency;
  return currency === 'USD' || currency === 'CNY' ? currency : null;
});
const isTodayRemittance = computed(() => formOn.value === kstToday());

/**
 * 당일 TTS 를 새 송금의 제안값으로 채운다. 늦은 응답은 수동 입력·다른 발주를 덮지 않는다.
 * 과거·미래 송금일에는 최신 캐시를 실제 시점 환율인 것처럼 붙이지 않고 직접 입력을 요구한다.
 */
async function prefillFormRate(force = false): Promise<void> {
  const request = ++formRateRequest;
  const currency = rateCurrency.value;
  const remittedOn = formOn.value;
  formRateError.value = '';

  if (currency === null || remittedOn !== kstToday()) {
    if (formRateIsAuto.value) formRate.value = '';
    formRateIsAuto.value = false;
    formRateDate.value = null;
    formRateLoading.value = false;
    return;
  }
  if (!force && formRate.value.trim() !== '' && !formRateIsAuto.value) return;

  formRateLoading.value = true;
  try {
    const result = await fetchPcbExchangeRate(currency);
    if (request !== formRateRequest || rateCurrency.value !== currency || formOn.value !== remittedOn) {
      return;
    }
    if (result === null) {
      if (formRateIsAuto.value) formRate.value = '';
      formRateIsAuto.value = false;
      formRateDate.value = null;
      formRateError.value = '자동 환율이 준비되지 않았습니다. 적용 환율을 직접 입력해 주세요.';
      return;
    }
    formRate.value = String(result.rate);
    formRateDate.value = result.rateDate;
    formRateIsAuto.value = true;
  } catch (e) {
    if (request !== formRateRequest) return;
    if (formRateIsAuto.value) formRate.value = '';
    formRateIsAuto.value = false;
    formRateDate.value = null;
    formRateError.value =
      e instanceof Error && e.message !== ''
        ? e.message
        : '자동 환율 조회에 실패했습니다. 적용 환율을 직접 입력해 주세요.';
  } finally {
    if (request === formRateRequest) formRateLoading.value = false;
  }
}

watch(
  [rateCurrency, formOn],
  () => {
    void prefillFormRate();
  },
  { immediate: true },
);

function onFormRateInput(value: string | number): void {
  formRate.value = String(value);
  // 진행 중 자동 조회를 무효화해 늦은 응답이 방금 친 숫자를 덮지 않게 한다.
  formRateRequest += 1;
  formRateLoading.value = false;
  formRateError.value = '';
  formRateDate.value = null;
  formRateIsAuto.value = false;
}

const amountNum = computed(() => Number(formAmount.value.replaceAll(',', '').trim()));
const formRateNum = computed(() => {
  const raw = formRate.value.replaceAll(',', '').trim();
  if (raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
});
/** 외화 환율 누락은 회계 합계에서 행을 사라지게 하므로 신규 기록을 막는다. */
const rateMissingWarn = computed(
  () => isForeign.value && formRateNum.value === null && Number.isFinite(amountNum.value) && amountNum.value > 0,
);
const formKrwPreview = computed(() => {
  const amount = amountNum.value;
  const rate = formRateNum.value;
  return isForeign.value && Number.isFinite(amount) && amount > 0 && rate !== null
    ? Math.round(amount * rate)
    : null;
});
/** 잔액 초과 = 과지급. 감추지 않되 손이 미끄러진 것인지 한 번 묻는다. */
const willOverpay = computed(
  () => summary.value !== null && Number.isFinite(amountNum.value) && amountNum.value > summary.value.balance + 0.005,
);

const canSubmit = computed(() => {
  const n = amountNum.value;
  if (isFreeAs.value && !freeAsUnlocked.value) return false;
  if (isForeign.value && formRateNum.value === null) return false;
  return Number.isFinite(n) && n > 0 && formOn.value !== '' && !createMut.isPending.value;
});

async function submitNew(): Promise<void> {
  if (!canSubmit.value) return;
  const amount = amountNum.value;
  const s = summary.value;
  if (
    willOverpay.value &&
    s !== null &&
    !(await confirmDialog({
      title: '잔액 초과(과지급)',
      message:
        `잔액 ${fmtPcbAmount(s.currency, s.balance)} 보다 큰 ${fmtPcbAmount(s.currency, amount)} 를 기록합니다.\n` +
        '초과분은 과지급으로 남습니다 — 그대로 기록할까요?',
      confirmLabel: '과지급으로 기록',
    }))
  ) {
    return;
  }
  error.value = '';
  const rate = formRateNum.value;
  if (isForeign.value && rate === null) return;
  try {
    await createMut.mutateAsync({
      poId: props.poId,
      body: {
        remittedOn: formOn.value,
        amount,
        ...(isForeign.value && rate !== null ? { exchangeRate: rate } : {}),
        ...(formMemo.value.trim() === '' ? {} : { memo: formMemo.value.trim() }),
      },
    });
    formAmount.value = '';
    formRate.value = '';
    formRateDate.value = null;
    formRateIsAuto.value = false;
    formMemo.value = '';
    formOn.value = kstToday();
    void prefillFormRate(true);
  } catch (e) {
    surface(e, '송금 기록에 실패했습니다.');
  }
}

// ── 기존 행 수정 — 환율까지 고칠 수 있다(지우고 다시 기록하지 않게) ──────────────
const editId = ref<number | null>(null);
const editOn = ref('');
const editAmount = ref('');
const editRate = ref('');
const editMemo = ref('');
const editAmountNum = computed(() => Number(editAmount.value.replaceAll(',', '').trim()));
const editRateNum = computed(() => {
  const raw = editRate.value.replaceAll(',', '').trim();
  if (raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
});
const editCanSubmit = computed(() => {
  if (!Number.isFinite(editAmountNum.value) || editAmountNum.value <= 0 || editOn.value === '') {
    return false;
  }
  if (isForeign.value && editRateNum.value === null) return false;
  return !patchMut.isPending.value;
});

function startEdit(r: LedgerRow): void {
  editId.value = r.id;
  editOn.value = kstDateInput(r.remittedOn);
  editAmount.value = String(r.amount);
  editRate.value = r.exchangeRate === null ? '' : String(r.exchangeRate);
  editMemo.value = r.memo ?? '';
}
async function submitEdit(): Promise<void> {
  if (editId.value === null || !editCanSubmit.value) return;
  error.value = '';
  const rate = editRateNum.value;
  try {
    await patchMut.mutateAsync({
      poId: props.poId,
      remittanceId: editId.value,
      body: {
        remittedOn: editOn.value,
        amount: editAmountNum.value,
        ...(isForeign.value && rate !== null ? { exchangeRate: rate } : {}),
        memo: editMemo.value.trim() === '' ? null : editMemo.value.trim(),
      },
    });
    editId.value = null;
  } catch (e) {
    surface(e, '수정에 실패했습니다.');
  }
}

// 삭제는 되돌릴 수 없다 — 원장 행이 사라지면 잔액이 도로 늘고, 붙어 있던 증빙은 파일서버에서
// 실제로 지워진다. 형제 패널(A/S·배송)과 같은 규율로 한 번 묻는다.
async function removeRow(r: LedgerRow): Promise<void> {
  const fileNote =
    r.files.length === 0 ? '' : `\n첨부된 증빙 ${String(r.files.length)}건도 파일서버에서 함께 삭제됩니다(복구 불가).`;
  const ok = await confirmDialog({
    title: '송금 기록 삭제',
    message:
      `${fmtKstDate(r.remittedOn)} · ${fmtPcbAmount(r.currency, r.amount)} 기록을 삭제할까요?\n` +
      `삭제하면 미지급 잔액이 그만큼 다시 늘어납니다.${fileNote}`,
    confirmLabel: '삭제',
    tone: 'danger',
  });
  if (!ok) return;
  error.value = '';
  try {
    await deleteMut.mutateAsync({ poId: props.poId, remittanceId: r.id });
  } catch (e) {
    surface(e, '삭제에 실패했습니다.');
  }
}

async function removeFile(remittanceId: number, file: { fileId: number; name: string }): Promise<void> {
  const ok = await confirmDialog({
    title: '증빙 삭제',
    message: `'${file.name}' 을(를) 삭제할까요?\n파일서버에서 실제로 지워지며 되돌릴 수 없습니다.`,
    confirmLabel: '삭제',
    tone: 'danger',
  });
  if (!ok) return;
  error.value = '';
  try {
    await deleteFileMut.mutateAsync({ poId: props.poId, remittanceId, fileId: file.fileId });
  } catch (e) {
    surface(e, '증빙 삭제에 실패했습니다.');
  }
}

// ── 증빙(이체 확인증) ───────────────────────────────────────────────────────
const fileInput = ref<HTMLInputElement | null>(null);
const uploadTargetId = ref<number | null>(null);

function pickFile(remittanceId: number): void {
  uploadTargetId.value = remittanceId;
  fileInput.value?.click();
}
async function onFilePicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  const remittanceId = uploadTargetId.value;
  input.value = '';
  if (file === undefined || remittanceId === null) return;
  error.value = '';
  try {
    await uploadMut.mutateAsync({ poId: props.poId, remittanceId, file });
  } catch (err) {
    surface(err, '증빙 업로드에 실패했습니다.');
  }
}

// ── 원장 실지급 KRW 와 환차(외화 발주만) ─────────────────────────────────────
// 요약 3칸은 전부 외화라 통장에서 나간 원화가 따로 필요하다. 발주 회계는 발주 시점 환율 1개로
// 박제되고 송금은 건마다 실환율이라 두 값은 다르며, 그 차이가 환차손익이다. 환율을 안 적은 건은
// 합계에서 빠지므로 함께 밝힌다.
const isRateLess = (r: LedgerRow): boolean => r.currency !== 'KRW' && r.exchangeRate === null;
const rateLessCount = computed(() => rows.value.filter(isRateLess).length);
const ledgerKrw = computed(() => rows.value.reduce((sum, r) => sum + (r.krwAmount ?? 0), 0));
/** 발주 회계 환율 = 발주 KRW 박제 ÷ 발주가. */
const poRate = computed(() => {
  const d = data.value;
  if (d?.poKrwAmount === undefined || d.poKrwAmount === null || d.summary.poAmount === 0) return null;
  return d.poKrwAmount / d.summary.poAmount;
});
/** 환차 = 원장 실지급 − (지급 외화 × 발주 회계 환율). 미기입 건이 섞이면 계산하지 않는다. */
const fxDiff = computed(() => {
  const s = summary.value;
  const rate = poRate.value;
  if (s === null || rate === null || rateLessCount.value > 0 || s.paidAmount === 0) return null;
  return Math.round(ledgerKrw.value - s.paidAmount * rate);
});

const text = (value: string | number): string => String(value);

const poChip = computed(() => (data.value === null ? null : pcbPoStatusBadge(data.value.poTrack, data.value.poStatus)));
const roundChip = computed(() =>
  data.value === null || data.value.reorderRound <= 0 ? null : pcbReorderRoundBadge(data.value.reorderRound),
);
// 무상 A/S 는 '송금 전'이 아니다 — 목록과 같은 '무상 A/S' 표지를 세운다.
const remitChip = computed(() => {
  if (summary.value === null) return null;
  return isFreeAs.value ? PCB_FREE_AS_BADGE : pcbRemittanceStatusBadge(summary.value.status);
});
const customerLabel = computed(() => {
  const d = data.value;
  if (d === null) return '';
  return d.customerName !== '' ? d.customerName : (d.mbId ?? '');
});
const dueTiming = computed(() =>
  data.value === null || summary.value === null
    ? null
    : pcbRemittanceDueTiming(data.value.remittanceDueOn, summary.value.balance),
);
const DUE_TONE_CLASS = { danger: 'text-adm-danger', warning: 'text-adm-chip-warning', info: 'text-adm-chip-info' } as const;
const BALANCE_TONE = {
  due: { box: 'bg-adm-danger/5 border-adm-danger-line', text: 'text-adm-danger' },
  settled: { box: 'bg-adm-chip-success-soft/40 border-adm-chip-success/30', text: 'text-adm-chip-success' },
  none: { box: 'bg-adm-head border-adm-line-strong', text: 'text-adm-ink' },
} as const;
const balanceTone = computed<keyof typeof BALANCE_TONE>(() => {
  if (isFreeAs.value) return 'none';
  return (summary.value?.balance ?? 0) > 0 ? 'due' : 'settled';
});
</script>

<template>
  <AdmDialog
    :open="true"
    title="송금 원장"
    :description="`${data?.projectName ?? ''} · ${data?.partnerName ?? ''} 발주서의 송금 기록과 잔액`"
    initial-focus="remit-new-amount"
    @update:open="onOpenChange"
  >
    <!-- 송금 목록에서 열었을 때만 — Case 화면에서 연 팝업은 이미 그 화면 위다. -->
    <template v-if="props.caseLink === true && data !== null" #actions>
      <Button variant="adm-soft" size="adm-xs" data-remit-open-case @click="emit('openCase', data.specId)">
        <img :src="icOpenlink" alt="">
        Case 열기
      </Button>
    </template>

    <div class="flex flex-col gap-3">
      <!-- ── 무엇의 원장인가(회차·상태) + 어느 건을 언제까지 + 지급 요약 3칸(잔액이 이 화면의 결론) ── -->
      <div class="flex flex-col gap-1">
        <div class="flex min-h-8.25 flex-wrap items-center gap-x-4 gap-y-1">
          <p class="font-noto text-adm-ink min-w-0 truncate text-adm-base font-bold" :title="data?.projectName">
            {{ data?.projectName ?? '…' }}
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <!-- A/S 회차 — 같은 프로젝트의 원발주·유상 회차가 같은 머리 줄로 서지 않게(목록과 같은 표지) -->
            <StatusChip v-if="roundChip !== null" :variant="roundChip.variant" data-remit-round>{{ roundChip.label }}</StatusChip>
            <span class="font-noto text-adm-ink text-sm leading-5">{{ data?.partnerName ?? '' }}</span>
            <StatusChip v-if="poChip !== null" :variant="poChip.variant" data-remit-po-status>{{ poChip.label }}</StatusChip>
            <StatusChip v-if="remitChip !== null" :variant="remitChip.variant" data-remit-status>{{ remitChip.label }}</StatusChip>
          </div>
        </div>
        <!-- 어느 건을 언제까지 — 목록 행이 보이던 Q번호·고객·결제조건·송금 예정일. 있는 값만. -->
        <p
          v-if="data !== null"
          class="text-adm-ink-2 text-adm-sm -mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pb-1 font-sans leading-tight"
          data-remit-context
        >
          <span class="tabular-nums">Q{{ data.specId }}</span>
          <template v-if="customerLabel !== ''">
            <span aria-hidden="true">·</span>
            <span :title="data.mbId ?? undefined">{{ customerLabel }}</span>
          </template>
          <template v-if="data.paymentTerms !== null && data.paymentTerms !== ''">
            <span aria-hidden="true">·</span>
            <span class="max-w-80 truncate" :title="data.paymentTerms">결제조건 {{ data.paymentTerms }}</span>
          </template>
          <template v-if="data.remittanceDueOn !== null">
            <span aria-hidden="true">·</span>
            <span class="tabular-nums">
              송금 예정 {{ fmtKstDate(data.remittanceDueOn) }}
              <b v-if="dueTiming !== null" class="font-semibold" :class="DUE_TONE_CLASS[dueTiming.tone]">({{ dueTiming.label }})</b>
            </span>
          </template>
        </p>
        <div v-if="summary !== null" class="font-noto flex h-17.5 gap-3.5">
          <div class="bg-adm-head border-adm-line-strong rounded-adm-box flex w-66.5 shrink-0 flex-col items-center justify-center gap-1.5 border text-center leading-4">
            <p class="text-adm-ink-2 text-xs">발주가</p>
            <p class="text-adm-ink text-lg leading-4 font-bold tabular-nums">{{ fmtPcbAmount(summary.currency, summary.poAmount) }}</p>
          </div>
          <div class="bg-adm-head border-adm-line-strong rounded-adm-box flex min-w-0 flex-1 flex-col items-center justify-center gap-1.5 border text-center leading-4">
            <p class="text-adm-ink-2 text-xs">송금 합계</p>
            <p class="text-adm-ink text-lg leading-4 font-bold tabular-nums">{{ fmtPcbAmount(summary.currency, summary.paidAmount) }}</p>
          </div>
          <!-- 잔액 칸만 상태색(결론 칸) — 남았으면 빨강, 다 냈으면 초록. 무상 A/S 는 줄 돈이 없을 뿐 '냈다'가 아니라 회색. -->
          <div
            class="rounded-adm-box flex w-64.25 shrink-0 flex-col items-center justify-center gap-1.5 border px-2 py-1 text-center leading-4"
            :class="BALANCE_TONE[balanceTone].box"
            data-remit-balance
          >
            <p class="text-adm-ink-2 text-xs">미지급 잔액</p>
            <p class="text-lg leading-4 font-bold tabular-nums" :class="BALANCE_TONE[balanceTone].text">
              {{ fmtPcbAmount(summary.currency, summary.balance) }}
            </p>
          </div>
        </div>
      </div>

      <!-- 무상 A/S 회차 — 발주가는 원가 회계 참고일 뿐 지급 대상이 아니다(무엇의 원장인지 먼저 보이고 그 아래에서 말한다) -->
      <Alert v-if="isFreeAs" variant="success" size="sm">
        <AlertTitle>무상 A/S 재생산 — 지급 대상이 아님</AlertTitle>
        <AlertDescription>
          <p>발주가는 원가 회계용 복사본이고 잔액은 0 입니다. 기록이 꼭 필요하면 아래를 체크해 주세요.</p>
          <div class="mt-1.5 flex items-center gap-2">
            <Checkbox
              id="remit-free-as-unlock"
              :model-value="freeAsUnlocked"
              @update:model-value="freeAsUnlocked = $event === true"
            />
            <Label for="remit-free-as-unlock">그래도 송금을 기록합니다(예: 오기록 정정)</Label>
          </div>
        </AlertDescription>
      </Alert>

      <!-- ── 원장 실지급 KRW — 요약 3칸이 전부 외화라 통장에서 나간 원화를 따로 보인다 ── -->
      <div
        v-if="summary !== null && isForeign && summary.count > 0"
        class="bg-adm-sub border-adm-sub-line rounded-adm-box flex min-h-12.5 items-center justify-between gap-2.5 border px-3 py-2"
        data-remit-ledger-krw
      >
        <p class="text-adm-sm flex min-w-0 flex-wrap items-center gap-x-2 leading-tight">
          <span class="font-noto text-adm-ink font-medium">원장 실지급</span>
          <span v-if="fxDiff !== null" class="text-adm-ink-2 font-sans">
            (환차 {{ fxDiff >= 0 ? '+' : '-' }}{{ fmtPcbAmount('KRW', Math.abs(fxDiff)) }} · 발주 회계 대비)
          </span>
          <span v-if="rateLessCount > 0" class="text-adm-chip-warning font-sans font-semibold">
            환율 미기입 {{ rateLessCount }}건 제외(환차 계산 불가)
          </span>
        </p>
        <p class="font-noto text-adm-chip-info shrink-0 text-base leading-5 font-bold tabular-nums">{{ fmtPcbAmount('KRW', ledgerKrw) }}</p>
      </div>

      <!-- ── 송금 기록 ── -->
      <section class="border-adm-line-strong flex flex-col gap-1 border-b pb-5" aria-label="송금 기록">
        <h3 class="text-adm-strong text-adm-md flex h-8.25 items-center gap-1 font-sans leading-tight font-medium">
          <img :src="icLedger" alt="">
          송금 기록<template v-if="rows.length > 0"> ({{ rows.length }})</template>
        </h3>
        <ul class="flex flex-col gap-1.5">
          <li
            v-for="r in rows"
            :key="r.id"
            class="border-adm-line-strong rounded-adm-box bg-background border px-3"
            :title="`기록 ${r.createdBy}`"
            data-remit-row
          >
            <!-- 수정 — 그 자리에서 펴서 고친다(지우고 다시 기록하지 않게, 환율까지) -->
            <div v-if="editId === r.id" class="flex flex-col gap-3 py-3">
              <div class="grid gap-x-7.5 gap-y-3 sm:grid-cols-2">
                <div class="flex flex-col gap-1">
                  <label :for="`remit-edit-on-${r.id}`" class="text-adm-label text-adm-md py-1.25 leading-tight">송금일</label>
                  <AdmDateInput :id="`remit-edit-on-${r.id}`" :model-value="editOn" @update:model-value="editOn = $event" />
                </div>
                <div class="flex flex-col gap-1">
                  <label :for="`remit-edit-amount-${r.id}`" class="text-adm-label text-adm-md py-1.25 leading-tight">금액 ({{ r.currency }})</label>
                  <Input
                    :id="`remit-edit-amount-${r.id}`"
                    variant="adm-sm"
                    :model-value="editAmount"
                    type="text"
                    inputmode="decimal"
                    class="tabular-nums"
                    @update:model-value="editAmount = text($event)"
                  />
                </div>
                <div v-if="isForeign" class="flex flex-col gap-1">
                  <label :for="`remit-edit-rate-${r.id}`" class="text-adm-label text-adm-md py-1.25 leading-tight">적용 환율 (KRW 환산용) *</label>
                  <Input
                    :id="`remit-edit-rate-${r.id}`"
                    variant="adm-sm"
                    :model-value="editRate"
                    type="text"
                    inputmode="decimal"
                    placeholder="송금 시점 실제 환율"
                    class="tabular-nums"
                    @update:model-value="editRate = text($event)"
                  />
                  <p v-if="editRateNum === null" class="text-adm-chip-warning font-noto text-xs leading-4">
                    외화 송금은 환율 없이 저장할 수 없습니다.
                  </p>
                </div>
                <div class="flex flex-col gap-1" :class="isForeign ? '' : 'sm:col-span-2'">
                  <label :for="`remit-edit-memo-${r.id}`" class="text-adm-label text-adm-md py-1.25 leading-tight">메모</label>
                  <Input
                    :id="`remit-edit-memo-${r.id}`"
                    variant="adm-sm"
                    :model-value="editMemo"
                    type="text"
                    placeholder="메모 — 협력사 포털에 그대로 보입니다"
                    @update:model-value="editMemo = text($event)"
                  />
                </div>
              </div>
              <div class="flex justify-end gap-2">
                <Button variant="adm-outline" size="adm-xs" @click="editId = null">취소</Button>
                <Button variant="adm-submit" size="adm-xs" :disabled="!editCanSubmit" @click="void submitEdit()">
                  <Spinner v-if="patchMut.isPending.value" />
                  저장
                </Button>
              </div>
            </div>

            <template v-else>
              <div class="flex min-h-12 flex-wrap items-center justify-between gap-x-2.5 gap-y-1 py-1">
                <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="font-noto text-adm-ink text-sm leading-5 font-medium tabular-nums">{{ fmtPcbAmount(r.currency, r.amount) }}</span>
                  <span class="text-adm-ink-2 text-adm-sm font-sans leading-tight tabular-nums">{{ fmtKstDate(r.remittedOn) }}</span>
                  <span
                    v-if="r.krwAmount !== null && r.currency !== 'KRW'"
                    class="text-adm-ink-2 text-adm-sm font-sans leading-tight tabular-nums"
                  >
                    ≈ {{ fmtPcbAmount('KRW', r.krwAmount) }}<template v-if="r.exchangeRate !== null"> @{{ r.exchangeRate }}</template>
                  </span>
                  <!-- 환율 미기입 — 왜 원화가 없는지를 말한다(원장 실지급·회계 리포트에서 빠진다) -->
                  <StatusChip
                    v-else-if="isRateLess(r)"
                    variant="warning"
                    title="환율이 없어 KRW 환산이 없습니다 — 원장 실지급 합계·회계 리포트에서 이 건이 빠집니다"
                  >
                    환율 미기입
                  </StatusChip>
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <Button variant="adm-soft" size="adm-xs" :disabled="uploadMut.isPending.value" @click="pickFile(r.id)">
                    <img :src="icUpload" alt="">
                    증빙
                  </Button>
                  <Button variant="adm-outline" size="adm-xs" @click="startEdit(r)">
                    <img :src="icEdit" alt="">
                    수정
                  </Button>
                  <Button variant="adm-danger" size="adm-xs" :disabled="deleteMut.isPending.value" @click="void removeRow(r)">
                    <img :src="icTrash" alt="">
                    삭제
                  </Button>
                </div>
              </div>
              <!-- 둘째 줄 — 메모(협력사 포털에도 보인다)·증빙 파일이 있을 때만 -->
              <div
                v-if="r.memo !== null || r.files.length > 0"
                class="border-adm-line flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t py-2"
                data-remit-row-extra
              >
                <p v-if="r.memo !== null" class="text-adm-ink-2 font-noto min-w-0 truncate text-xs leading-4">메모 · {{ r.memo }}</p>
                <ButtonGroup v-for="f in r.files" :key="f.fileId">
                  <Button
                    variant="adm-outline"
                    size="adm-xs"
                    :title="f.name"
                    @click="void downloadRemittanceFile(props.poId, r.id, f.fileId, f.name)"
                  >
                    <DownloadIcon class="size-3.5" />
                    <span class="max-w-48 truncate">{{ f.name }}</span>
                  </Button>
                  <Button
                    variant="adm-outline"
                    size="adm-xs"
                    title="증빙 삭제"
                    aria-label="증빙 삭제"
                    @click="void removeFile(r.id, f)"
                  >
                    <XIcon class="size-3.5" />
                  </Button>
                </ButtonGroup>
              </div>
            </template>
          </li>
        </ul>
        <p v-if="rows.length === 0" class="text-adm-ink-4 font-noto flex items-center justify-center gap-2 py-4 text-sm">
          <Spinner v-if="detail.isFetching.value" />
          {{ detail.isFetching.value ? '불러오는 중…' : '아직 송금 기록이 없습니다.' }}
        </p>
      </section>

      <!-- ── 송금 기록 추가 — 잔액을 기본값으로 채운다(대개 남은 만큼 보낸다) ── -->
      <section class="flex flex-col gap-1" aria-label="송금 기록 추가">
        <h3 class="text-adm-strong text-adm-md flex h-8.25 items-center gap-1 font-sans leading-tight font-medium">
          <img :src="icAdd" alt="">
          송금 기록 추가
        </h3>
        <div class="flex flex-col gap-3">
          <div class="grid gap-x-7.5 gap-y-3 sm:grid-cols-2">
            <div class="flex flex-col gap-1">
              <label for="remit-new-on" class="text-adm-label text-adm-md py-1.25 leading-tight">송금일</label>
              <div class="flex items-center gap-2.5">
                <AdmDateInput id="remit-new-on" :model-value="formOn" @update:model-value="formOn = $event" />
                <Button variant="adm-outline" size="adm-xs" class="w-12" @click="formOn = kstToday()">오늘</Button>
              </div>
            </div>
            <div class="flex flex-col gap-1">
              <label for="remit-new-amount" class="text-adm-label text-adm-md gap-2.5 py-1.25 leading-tight">
                금액 ({{ summary?.currency ?? '—' }})
                <span v-if="!isFreeAs && summary !== null && summary.balance > 0" class="text-adm-ink-2 text-adm-sm font-normal">
                  기본값 : 잔액
                </span>
              </label>
              <Input
                id="remit-new-amount"
                variant="adm-sm"
                :model-value="formAmount"
                type="text"
                inputmode="decimal"
                class="tabular-nums"
                @update:model-value="formAmount = text($event)"
              />
            </div>
            <div v-if="isForeign" class="flex flex-col gap-1">
              <div class="flex items-center gap-2.5 py-1.25">
                <label for="remit-new-rate" class="text-adm-label text-adm-md leading-tight">적용 환율 (KRW 환산용) *</label>
                <Button
                  v-if="isTodayRemittance"
                  variant="adm-link"
                  size="adm-label"
                  :disabled="formRateLoading"
                  @click="void prefillFormRate(true)"
                >
                  자동 환율
                </Button>
              </div>
              <Input
                id="remit-new-rate"
                variant="adm-sm"
                :model-value="formRate"
                type="text"
                inputmode="decimal"
                placeholder="송금 시점 실제 환율"
                class="tabular-nums"
                @update:model-value="onFormRateInput"
              />
              <p v-if="formRateLoading" class="text-adm-chip-info font-noto flex items-center gap-1.5 pt-0.5 text-xs leading-4">
                <Spinner />
                수출입은행 TTS 환율을 불러오는 중…
              </p>
              <p v-else-if="formRateIsAuto" class="text-adm-chip-success font-noto pt-0.5 text-xs leading-4 break-keep">
                수출입은행 <template v-if="formRateDate !== null">{{ formRateDate }}</template>고시(송금 기준) 자동 반영 ·
                실제 적용값으로 수정 가능
              </p>
              <p v-else-if="!isTodayRemittance" class="text-adm-chip-warning font-noto pt-0.5 text-xs leading-4">
                과거·미래 송금일에는 해당 시점의 실제 적용 환율을 직접 입력해 주세요.
              </p>
              <p v-else-if="formRateError !== ''" class="text-adm-chip-warning font-noto pt-0.5 text-xs leading-4">{{ formRateError }}</p>
              <p v-else-if="formRateNum !== null" class="text-adm-ink-4 font-noto pt-0.5 text-xs leading-4">관리자가 입력한 환율로 박제됩니다.</p>
            </div>
            <div class="flex flex-col gap-1" :class="isForeign ? '' : 'sm:col-span-2'">
              <label for="remit-new-memo" class="text-adm-label text-adm-md gap-2.5 py-1.25 leading-tight">
                메모
                <span class="text-adm-chip-warning text-adm-sm font-normal">협력사에게 보입니다</span>
              </label>
              <Input
                id="remit-new-memo"
                variant="adm-sm"
                :model-value="formMemo"
                type="text"
                placeholder="선금 50% 등"
                @update:model-value="formMemo = text($event)"
              />
            </div>
          </div>

          <!-- 아래 줄 — 예상 원화(외화) · 경고 · [추가]. 환율 공란은 회계 합계에서 그 행을 사라지게 하므로 막는다. -->
          <div class="bg-adm-sub border-adm-sub-line rounded-adm-box flex min-h-12.5 flex-wrap items-center justify-between gap-2.5 border px-3 py-2">
            <p v-if="formKrwPreview !== null" class="text-adm-ink flex items-center gap-2" data-remit-preview>
              <span class="font-noto text-adm-sm leading-tight font-medium">예상 원화 환산</span>
              <span class="font-noto text-base leading-5 font-bold tabular-nums">{{ fmtPcbAmount('KRW', formKrwPreview) }}</span>
            </p>
            <span v-else />
            <div class="flex flex-wrap items-center justify-end gap-2.5">
              <p v-if="rateMissingWarn" class="text-adm-chip-warning font-noto flex items-center gap-1 text-xs font-medium">
                <TriangleAlertIcon class="size-3.5" />
                외화 송금은 적용 환율이 필요합니다.
              </p>
              <p v-if="willOverpay && summary !== null" class="text-adm-danger font-noto flex items-center gap-1 text-xs font-medium">
                <TriangleAlertIcon class="size-3.5" />
                잔액 {{ fmtPcbAmount(summary.currency, summary.balance) }} 초과 — 과지급으로 기록됩니다.
              </p>
              <Button
                variant="adm-submit"
                size="adm-xs"
                class="min-w-12"
                :disabled="!canSubmit"
                :title="isFreeAs && !freeAsUnlocked ? '무상 A/S 회차 — 지급 대상이 아닙니다' : undefined"
                data-remit-submit
                @click="void submitNew()"
              >
                <Spinner v-if="createMut.isPending.value" />
                추가
              </Button>
            </div>
          </div>
        </div>
      </section>

      <p v-if="error !== ''" role="alert" class="text-adm-danger font-noto text-sm font-medium">{{ error }}</p>
    </div>

    <input ref="fileInput" type="file" class="hidden" @change="void onFilePicked($event)">
  </AdmDialog>
</template>
