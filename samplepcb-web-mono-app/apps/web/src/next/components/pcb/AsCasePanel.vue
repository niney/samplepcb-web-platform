<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { PlusIcon, XIcon } from '@lucide/vue';
import { ApiRequestError } from '@sp/shared';
import {
  PCB_AS_CASE_STATUS_LABELS,
  PCB_AS_CASE_TYPES,
  PCB_AS_CASE_TYPE_LABELS,
  PCB_AS_CHARGE_LABELS,
  PCB_AS_CHARGE_TYPES,
  defaultPcbAsCharge,
  type AdminPcbAsCaseViewType,
  type PcbAsCandidateViewType,
  type PcbAsCaseStatusType,
  type PcbAsCaseTypeType,
  type PcbAsChargeTypeType,
} from '@sp/api-contract';
import { fmtKstDate } from '@sp/utils';
import {
  downloadAdminPcbAsCaseFile,
  useAdminPcbAsCandidates,
  useAdminPcbAsCases,
  useCreatePcbAsCase,
  useDeletePcbAsCase,
  useDeletePcbAsCaseFile,
  useProceedPcbAsCase,
  useRecallPcbAsCase,
  useReplyPcbAsCase,
  useSubmitPcbAsCase,
  useUpdatePcbAsCase,
  useUploadPcbAsCaseFile,
} from '@/admin/useAdminPcbAsCases';
import { Button } from '@/next/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/next/components/ui/dialog';
import { Field, FieldLabel } from '@/next/components/ui/field';
import { Label } from '@/next/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/next/components/ui/radio-group';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/next/components/ui/table';
import { Textarea } from '@/next/components/ui/textarea';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import ClaimStrip from './ClaimStrip.vue';
import type { BadgeVariant } from './pcb-badges';

// PCB A/S 재발주 패널(P4) — Case 상세 임베드. 옛 PcbAsCasePanel 과 같은 API.
// 접수(draft)→전송(submitted)→협력사 회신(accepted/rejected)→[재발주 진행](proceeded, 회차 발주서)의 허브.
// 첨부·수정은 draft 에서만 — 전송 후엔 협력사가 보는 내용이라 고정(회수로 되돌림).
// 모양은 피그마 「02-1-1 PCB_진행현황 상세」(2026-12-06): 늘 펼친 평평한 섹션(접수가 없으면 빈 상태 상자), 머리에
// [대리 접수][A/S 접수]. 고객 클레임(따로 서던 섹션)은 여기 합쳤다 — 신호 줄은 설명 아래, 대리 접수는 머리 단추.
// collapsed = 진입 맥락이 접어 둔 상태(주문결제에서 들어온 Case) — 머리 한 줄 + [펼치기], 펼치면 expand 를 올린다.
const props = defineProps<{ specId: number; collapsed?: boolean }>();
const emit = defineEmits<{ expand: [] }>();
const specIdRef = computed(() => props.specId);
const claimRef = ref<InstanceType<typeof ClaimStrip> | null>(null);

const listQuery = useAdminPcbAsCases(specIdRef);
const cases = computed(() => listQuery.data.value?.data.cases ?? []);
const error = ref('');
const failMessage = (e: unknown): string =>
  e instanceof ApiRequestError ? (e.payload?.message ?? '처리에 실패했습니다') : '처리에 실패했습니다';
const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
  error.value = '';
  try {
    await fn();
    return true;
  } catch (e) {
    error.value = failMessage(e);
    return false;
  }
};

// ── 접수 대화상자(생성/수정 겸용) ─────────────────────────────────────────────
const modalOpen = ref(false);
const editId = ref<number | null>(null);
const candQuery = useAdminPcbAsCandidates(specIdRef, modalOpen);
const candidates = computed<PcbAsCandidateViewType[]>(
  () => candQuery.data.value?.data.candidates ?? [],
);
const form = ref<{
  targetPartnerId: number | null;
  caseType: PcbAsCaseTypeType;
  chargeType: PcbAsChargeTypeType;
  description: string;
}>({
  targetPartnerId: null,
  caseType: 'product_defect',
  chargeType: 'free',
  description: '',
});

const openCreate = (): void => {
  editId.value = null;
  form.value = { targetPartnerId: null, caseType: 'product_defect', chargeType: 'free', description: '' };
  modalOpen.value = true;
};
const openEdit = (c: AdminPcbAsCaseViewType): void => {
  editId.value = c.id;
  form.value = {
    targetPartnerId: c.targetPartnerId,
    caseType: c.caseType,
    chargeType: c.chargeType,
    description: c.description ?? '',
  };
  modalOpen.value = true;
};
// 후보가 1곳이면 자동 선택(레거시 UX 승계).
watch(candidates, (v) => {
  if (form.value.targetPartnerId === null && v.length === 1) {
    form.value.targetPartnerId = v[0]?.partnerId ?? null;
  }
});
/** 유형을 바꾸면 비용을 기본 규칙으로 재설정(관리자가 다시 바꿀 수 있다). */
const pickType = (t: PcbAsCaseTypeType): void => {
  form.value.caseType = t;
  form.value.chargeType = defaultPcbAsCharge(t);
};
const setDescription = (value: string | number): void => {
  form.value.description = String(value);
};
// RadioGroup 값은 AcceptableValue 라 사전에 있는 값으로 좁혀 받는다.
const onPartnerPick = (value: unknown): void => {
  if (typeof value === 'number') form.value.targetPartnerId = value;
};
const onTypePick = (value: unknown): void => {
  const hit = PCB_AS_CASE_TYPES.find((t) => t === value);
  if (hit !== undefined) pickType(hit);
};
const onChargePick = (value: unknown): void => {
  const hit = PCB_AS_CHARGE_TYPES.find((c) => c === value);
  if (hit !== undefined) form.value.chargeType = hit;
};

const createMut = useCreatePcbAsCase();
const updateMut = useUpdatePcbAsCase();
const canSave = computed(
  () => form.value.targetPartnerId !== null && !createMut.isPending.value && !updateMut.isPending.value,
);
const save = async (): Promise<void> => {
  const targetPartnerId = form.value.targetPartnerId;
  if (targetPartnerId === null) return;
  const body = {
    targetPartnerId,
    caseType: form.value.caseType,
    chargeType: form.value.chargeType,
    ...(form.value.description.trim() === '' ? {} : { description: form.value.description.trim() }),
  };
  const id = editId.value;
  const ok = await run(() =>
    id === null
      ? createMut.mutateAsync({ specId: props.specId, body })
      : updateMut.mutateAsync({ caseId: id, body }),
  );
  if (ok) modalOpen.value = false;
};

// ── 액션들 ──────────────────────────────────────────────────────────────────
const submitMut = useSubmitPcbAsCase();
const recallMut = useRecallPcbAsCase();
const deleteMut = useDeletePcbAsCase();
const replyMut = useReplyPcbAsCase();
const proceedMut = useProceedPcbAsCase();

const doSubmit = async (c: AdminPcbAsCaseViewType): Promise<void> => {
  if (
    !(await confirmDialog({
      message: `${c.targetPartnerName}에 A/S 접수를 전송합니다.\n전송 후에는 내용·첨부가 고정됩니다(회수로 되돌릴 수 있음).`,
      confirmLabel: '접수 요청',
    }))
  )
    return;
  await run(() => submitMut.mutateAsync(c.id));
};
const doRecall = async (c: AdminPcbAsCaseViewType): Promise<void> => {
  await run(() => recallMut.mutateAsync(c.id));
};
const doDelete = async (c: AdminPcbAsCaseViewType): Promise<void> => {
  if (
    !(await confirmDialog({
      message: '이 A/S 초안을 삭제할까요? 첨부도 함께 삭제됩니다.',
      confirmLabel: '삭제',
      tone: 'danger',
    }))
  )
    return;
  await run(() => deleteMut.mutateAsync(c.id));
};

// 대행 회신 — 포털 미사용 협력사 대비. 사유는 선택(거절 시 권장).
const doReply = async (c: AdminPcbAsCaseViewType, accept: boolean): Promise<void> => {
  error.value = '';
  // 저장은 대화상자가 연 채로 — 실패하면 적어 둔 사유가 남은 채 오류가 보인다.
  await promptDialog({
    title: accept ? '대행 회신 — 재생산 가능' : '대행 회신 — 재생산 불가',
    fields: [
      {
        name: 'reason',
        label: accept ? '사유 (선택)' : '사유 (권장)',
        type: 'textarea',
        placeholder: '협력사가 전한 회신 내용',
      },
    ],
    confirmLabel: accept ? '재생산 가능으로 기록' : '재생산 불가로 기록',
    errorFallback: '대행 회신 기록에 실패했습니다.',
    submit: async (values) => {
      await replyMut.mutateAsync({ caseId: c.id, accept, reason: values.reason ?? '' });
    },
  });
};

const proceededPoId = ref<number | null>(null);
const doProceed = async (c: AdminPcbAsCaseViewType): Promise<void> => {
  if (
    !(await confirmDialog({
      message:
        '회차 발주서를 생성합니다(회차 자동 부여).\n조건은 원발주에서 이어받고 납기는 비워집니다 — 발주서·EQ 섹션에서 발주접수부터 진행하세요.',
      confirmLabel: '재발주 진행',
    }))
  )
    return;
  error.value = '';
  try {
    const res = await proceedMut.mutateAsync(c.id);
    proceededPoId.value = res.data.poId;
  } catch (e) {
    error.value = failMessage(e);
  }
};

// ── 첨부(draft) ─────────────────────────────────────────────────────────────
const uploadMut = useUploadPcbAsCaseFile();
const deleteFileMut = useDeletePcbAsCaseFile();
const fileInput = ref<HTMLInputElement | null>(null);
const uploadFor = ref<number | null>(null);
const pickFile = (caseId: number): void => {
  uploadFor.value = caseId;
  fileInput.value?.click();
};
const onFile = async (e: Event): Promise<void> => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  const caseId = uploadFor.value;
  input.value = '';
  if (file === undefined || caseId === null) return;
  await run(() => uploadMut.mutateAsync({ caseId, file }));
};
const removeFile = async (caseId: number, fileId: number): Promise<void> => {
  await run(() => deleteFileMut.mutateAsync({ caseId, fileId }));
};

// 회신 대기 = 기다림, 재생산 가능 = 우리가 진행할 차례(끝난 합의), 불가 = 문제, 진행됨 = 회차 발주로 넘어감.
const STATUS_VARIANT: Record<PcbAsCaseStatusType, BadgeVariant> = {
  draft: 'secondary',
  submitted: 'warning',
  accepted: 'success',
  rejected: 'danger',
  proceeded: 'info',
};
const trackLabel = (parentPartnerId: number, parentPartnerName: string | null): string =>
  parentPartnerId === 0 ? '직거래' : `MD 경유 · ${parentPartnerName ?? ''}`;
</script>

<template>
  <AdmSection title="A/S 재발주" :collapsed="props.collapsed === true" @expand="emit('expand')">
    <template #actions>
      <!-- 고객 클레임 대리 접수(전화·메일 건) — 따로 서던 클레임 섹션을 여기 합쳤다(피그마 「02-1-1」). -->
      <Button
        variant="adm-soft"
        size="adm-xs"
        title="전화·메일로 받은 A/S 를 고객 대신 접수합니다 — 고객에게 접수 확인 메일이 나갑니다"
        @click="claimRef?.openCreate()"
      >
        대리 접수
      </Button>
      <Button variant="adm-primary" size="adm-xs" @click="openCreate">A/S 접수</Button>
    </template>
    <template #description>
      완료·출고된 발주의 재생산. 접수 작성 → [접수 요청](협력사 통지) → 협력사 회신(가능/불가) →
      <b class="text-adm-ink font-semibold">[재발주 진행]</b> = 회차 발주서 생성(발주접수부터 재진행)
    </template>
    <template #notice>
      <ClaimStrip ref="claimRef" :spec-id="specId" />
      <p v-if="error !== ''" role="alert" class="text-adm-danger text-adm-md font-sans font-medium">{{ error }}</p>
      <p v-if="proceededPoId !== null" class="text-adm-link text-adm-md font-sans font-medium">
        회차 발주서 #{{ proceededPoId }}가 생성되었습니다 — 위 <b>발주서·EQ</b> 섹션에서 진행하세요.
      </p>
    </template>

    <AdmEmpty v-if="cases.length === 0">
      A/S 접수가 없습니다.<br>
      완료·출고된 발주에 재생산이 필요하면 [A/S 접수]로 시작하세요.
    </AdmEmpty>
    <Table v-else variant="adm">
      <TableHeader>
        <TableRow>
          <TableHead>유형 · 비용</TableHead>
          <TableHead>대상 / 트랙</TableHead>
          <TableHead>상태 / 회차</TableHead>
          <TableHead>내용 · 회신</TableHead>
          <TableHead>첨부</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="c in cases" :key="c.id" class="h-12.5 align-top">
          <TableCell>
            <div class="py-3">
              <span class="flex flex-wrap gap-1">
                <StatusChip :variant="c.caseType === 'product_defect' ? 'danger' : 'warning'">
                  {{ PCB_AS_CASE_TYPE_LABELS[c.caseType] }}
                </StatusChip>
                <StatusChip :variant="c.chargeType === 'free' ? 'success' : 'info'">
                  {{ PCB_AS_CHARGE_LABELS[c.chargeType] }}
                </StatusChip>
              </span>
              <span class="text-adm-ink-4 mt-1 block text-xs">{{ fmtKstDate(c.createdAt) }}</span>
            </div>
          </TableCell>
          <TableCell>
            <div class="py-3">
              <span class="block text-sm">{{ c.targetPartnerName }}</span>
              <span class="text-adm-ink-4 block text-xs">{{ trackLabel(c.parentPartnerId, c.parentPartnerName) }}</span>
            </div>
          </TableCell>
          <TableCell>
            <div class="py-3">
              <span class="flex flex-wrap gap-1">
                <StatusChip :variant="STATUS_VARIANT[c.status]">{{ PCB_AS_CASE_STATUS_LABELS[c.status] }}</StatusChip>
                <StatusChip v-if="c.reorderRound !== null" variant="secondary">{{ c.reorderRound }}차</StatusChip>
              </span>
              <span v-if="c.roundPoId !== null" class="text-adm-link mt-1 block text-xs">발주 #{{ c.roundPoId }}</span>
            </div>
          </TableCell>
          <TableCell class="max-w-64 whitespace-normal">
            <div class="py-3">
              <span v-if="c.description !== null" class="text-adm-ink-2 block text-xs whitespace-pre-wrap">{{ c.description }}</span>
              <span
                v-if="c.replyReason !== null"
                class="mt-1 block text-xs whitespace-pre-wrap"
                :class="c.status === 'rejected' ? 'text-adm-danger' : 'text-adm-chip-success'"
              >
                ↳ 회신: {{ c.replyReason }}
              </span>
            </div>
          </TableCell>
          <TableCell>
            <div class="py-3">
              <span v-for="f in c.files" :key="f.fileId" class="flex items-center gap-1.5 text-xs">
                <Button variant="adm-outline" size="adm-xs" @click="void downloadAdminPcbAsCaseFile(c.id, f.fileId, f.name)">
                  {{ f.name }}
                </Button>
                <span class="text-adm-ink-4">{{ f.uploadedBy === 'PARTNER' ? '협력사' : '관리자' }}</span>
                <Button
                  v-if="c.status === 'draft'"
                  variant="adm-danger"
                  size="adm-xs"
                  aria-label="첨부 제거"
                  @click="void removeFile(c.id, f.fileId)"
                >
                  <XIcon class="size-3.5" />
                </Button>
              </span>
              <span v-if="c.status === 'draft'" class="mt-1 block">
                <Button variant="adm-outline" size="adm-xs" @click="pickFile(c.id)">
                  <PlusIcon class="size-3.5" />
                  첨부
                </Button>
              </span>
            </div>
          </TableCell>
          <TableCell>
            <div class="py-3">
              <span class="flex flex-wrap justify-end gap-2">
                <template v-if="c.status === 'draft'">
                  <Button variant="adm-outline" size="adm-xs" @click="openEdit(c)">수정</Button>
                  <Button variant="adm-primary" size="adm-xs" @click="void doSubmit(c)">접수 요청</Button>
                  <Button variant="adm-danger" size="adm-xs" @click="void doDelete(c)">삭제</Button>
                </template>
                <template v-else-if="c.status === 'submitted'">
                  <Button variant="adm-outline" size="adm-xs" @click="void doRecall(c)">회수</Button>
                  <Button variant="adm-outline" size="adm-xs" @click="void doReply(c, true)">대행 수락</Button>
                  <Button variant="adm-outline" size="adm-xs" @click="void doReply(c, false)">대행 거절</Button>
                </template>
                <Button v-else-if="c.status === 'accepted'" variant="adm-primary" size="adm-xs" @click="void doProceed(c)">재발주 진행</Button>
                <span v-else class="text-adm-ink-4">—</span>
              </span>
            </div>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
    <input ref="fileInput" type="file" class="hidden" @change="onFile">

    <!-- 접수 대화상자(생성/수정) -->
    <Dialog v-model:open="modalOpen">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ editId === null ? 'A/S 접수' : 'A/S 접수 수정' }}</DialogTitle>
          <DialogDescription>
            저장하면 '작성'(초안)으로 보관됩니다 — 협력사에는 [접수 요청] 후에 보입니다.
          </DialogDescription>
        </DialogHeader>

        <div class="space-y-4">
          <div>
            <p id="as-case-partner-label" class="text-muted-foreground text-xs font-medium">재생산 협력사</p>
            <p v-if="candidates.length === 0" class="text-warning mt-1 text-sm">
              발주된 협력사가 없습니다 — 원주문 발주서가 있어야 A/S 대상이 됩니다.
            </p>
            <RadioGroup
              v-else
              class="mt-2"
              aria-labelledby="as-case-partner-label"
              :model-value="form.targetPartnerId"
              @update:model-value="onPartnerPick"
            >
              <div v-for="cand in candidates" :key="cand.partnerId" class="flex items-center gap-2">
                <RadioGroupItem :id="'as-case-partner-' + String(cand.partnerId)" :value="cand.partnerId" />
                <Label :for="'as-case-partner-' + String(cand.partnerId)">
                  {{ cand.partnerName }}
                  <span class="text-muted-foreground text-xs">{{ trackLabel(cand.parentPartnerId, cand.parentPartnerName) }}</span>
                </Label>
              </div>
            </RadioGroup>
          </div>
          <div>
            <p id="as-case-type-label" class="text-muted-foreground text-xs font-medium">유형</p>
            <RadioGroup
              class="mt-2 flex flex-wrap"
              aria-labelledby="as-case-type-label"
              :model-value="form.caseType"
              @update:model-value="onTypePick"
            >
              <div v-for="t in PCB_AS_CASE_TYPES" :key="t" class="flex items-center gap-2">
                <RadioGroupItem :id="'as-case-type-' + t" :value="t" />
                <Label :for="'as-case-type-' + t">{{ PCB_AS_CASE_TYPE_LABELS[t] }}</Label>
              </div>
            </RadioGroup>
          </div>
          <div>
            <p id="as-case-charge-label" class="text-muted-foreground text-xs font-medium">
              비용 조건 <span class="font-normal">(유형 선택 시 기본값 자동 — 변경 가능)</span>
            </p>
            <RadioGroup
              class="mt-2 flex flex-wrap"
              aria-labelledby="as-case-charge-label"
              :model-value="form.chargeType"
              @update:model-value="onChargePick"
            >
              <div v-for="ch in PCB_AS_CHARGE_TYPES" :key="ch" class="flex items-center gap-2">
                <RadioGroupItem :id="'as-case-charge-' + ch" :value="ch" />
                <Label :for="'as-case-charge-' + ch">{{ PCB_AS_CHARGE_LABELS[ch] }}</Label>
              </div>
            </RadioGroup>
          </div>
          <Field>
            <FieldLabel for="as-case-desc">설명</FieldLabel>
            <Textarea
              id="as-case-desc"
              :model-value="form.description"
              rows="3"
              placeholder="불량 내용 / 잘못 전달한 정보 등"
              @update:model-value="setDescription"
            />
          </Field>
        </div>

        <DialogFooter>
          <Button variant="outline" @click="modalOpen = false">취소</Button>
          <Button :disabled="!canSave" @click="void save()">저장</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </AdmSection>
</template>
