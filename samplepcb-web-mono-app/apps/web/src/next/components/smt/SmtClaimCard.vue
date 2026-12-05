<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { DownloadIcon, PlusIcon, Undo2Icon } from '@lucide/vue';
import {
  SMT_CLAIM_ELIGIBILITY_LABELS,
  SMT_CLAIM_FAULT_LABELS,
  SMT_CLAIM_FAULT_TYPES,
  SMT_CLAIM_KIND_LABELS,
  SMT_CLAIM_KINDS,
  SMT_CLAIM_REMEDIES,
  SMT_CLAIM_REMEDY_LABELS,
  SMT_CLAIM_RESOLUTION_LABELS,
  SMT_CLAIM_RESOLUTIONS,
  SMT_CLAIM_STATUS_LABELS,
  SMT_REWORK_STAGE_LABELS,
  SMT_REWORK_STAGES,
  type SmtClaimEventType,
  type SmtClaimStatus,
  type SmtClaimViewType,
  type SmtReworkStage,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtDateTime } from './smt-format';
import { downloadSmtClaimFile, useAdminSmtClaimsOfOrder, useCreateSmtClaim, useMoveSmtClaimRework, useTransitionSmtClaim } from './useAdminSmtClaims';

// 「클레임 · A/S」 카드 — 고객에게 배송한 SMT 주문의 문제를 접수하고 판정한다(docs/SMARTSMT_INTEGRATION.md §13.14).
//   접수(고객이 주문내역에서 · 담당자가 대신) → 검토 시작 → 처리 완료(재작업 · 환불 협의 · 안내) 또는 처리 불가.
//   재작업으로 종결하면 진행을 한 칸씩 적는다: 회수 대기 → 회수 입고 → 재작업 중 → 재발송.
// 판정과 기록이다 — 주문 취소 · 환불은 통합 주문에서 따로 한다. 원인이 PCB · 부품 협력사에 있으면 그 파트의 Case 에서 다룬다.
// 배송 전에는 접수할 것이 없어 카드를 그리지 않는다.
const props = defineProps<{
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: number;
}>();

const orderRowId = toRef(props, 'orderRowId');
const { data } = useAdminSmtClaimsOfOrder(computed(() => orderRowId.value));
const create = useCreateSmtClaim();
const transition = useTransitionSmtClaim();
const rework = useMoveSmtClaimRework();
const error = ref('');

const claims = computed(() => data.value?.claims ?? []);
const canSubmit = computed(() => data.value?.eligibility.canSubmit === true);
const visible = computed(() => claims.value.length > 0 || canSubmit.value);
const busy = computed(() => create.isPending.value || transition.isPending.value || rework.isPending.value);

const failText = (e: unknown, fallback: string): string => (e instanceof ApiRequestError && e.message !== '' ? e.message : fallback);
const wrap = async (run: () => Promise<unknown>, fallback: string): Promise<void> => {
  await run().catch((e: unknown) => {
    throw new Error(failText(e, fallback));
  });
};

/** 사전의 값 ↔ 대화상자에 보이는 말. */
const keyOf = <K extends string>(labels: Readonly<Record<K, string>>, keys: readonly K[], label: string | undefined): K | null =>
  keys.find((key) => labels[key] === label) ?? null;
const wonOf = (text: string | undefined): number | undefined => {
  const value = Number((text ?? '').replace(/[,\s원]/g, ''));
  return text === undefined || text.trim() === '' || !Number.isInteger(value) || value < 0 ? undefined : value;
};

const statusVariant = (status: SmtClaimStatus): 'warning' | 'info' | 'success' | 'secondary' =>
  status === 'open' ? 'warning' : status === 'reviewing' ? 'info' : status === 'resolved' ? 'success' : 'secondary';

const EVENT_LABELS: Readonly<Record<SmtClaimEventType['action'], string>> = {
  submitted: '접수',
  review_started: '검토 시작',
  resolved: '처리 완료',
  rejected: '처리 불가',
  rework: '재작업',
};
const eventText = (event: SmtClaimEventType): string => {
  const stage = (value: string | null): string => {
    const key = SMT_REWORK_STAGES.find((s) => s === value);
    return key === undefined ? (value ?? '') : SMT_REWORK_STAGE_LABELS[key];
  };
  const what = event.action === 'rework' ? `재작업 ${stage(event.fromStatus)} → ${stage(event.toStatus)}` : EVENT_LABELS[event.action];
  return `${smtDateTime(event.createdAt)} · ${event.actorRole === 'customer' ? '고객' : event.actorMbId} · ${what}${event.note === null ? '' : ` — ${event.note}`}`;
};

const views = computed(() =>
  claims.value.map((claim) => {
    const index = claim.reworkStatus === null ? -1 : SMT_REWORK_STAGES.indexOf(claim.reworkStatus);
    return {
      claim,
      statusLabel: SMT_CLAIM_STATUS_LABELS[claim.status],
      statusVariant: statusVariant(claim.status),
      qty: claim.orderedQty > 0 ? `${String(claim.affectedQty)} / ${String(claim.orderedQty)}` : String(claim.affectedQty),
      nextRework: index < 0 ? null : (SMT_REWORK_STAGES[index + 1] ?? null),
      prevRework: index > 0 ? (SMT_REWORK_STAGES[index - 1] ?? null) : null,
      events: [...claim.events].reverse().slice(0, 6),
    };
  }),
);

// ── 대리 접수 ───────────────────────────────────────────────────────────────�
async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';
  const fallback = '접수하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  await promptDialog({
    title: 'A/S 대리 접수',
    description: '전화 · 메일로 받은 문제를 대신 접수합니다. 고객에게 접수 확인 메일이 가고 주문내역에 보입니다.',
    confirmLabel: '접수',
    fields: [
      { name: 'kind', label: '유형', type: 'select', required: true, allowCustom: false, options: SMT_CLAIM_KINDS.map((key) => SMT_CLAIM_KIND_LABELS[key]) },
      {
        name: 'affectedQty',
        label: '문제 수량',
        type: 'text',
        required: true,
        placeholder: '예: 3',
        ...(data.value !== undefined && data.value.qty > 0 ? { hint: `주문 수량 ${String(data.value.qty)}` } : {}),
      },
      { name: 'requestedRemedy', label: '고객 희망', type: 'select', required: true, allowCustom: false, options: SMT_CLAIM_REMEDIES.map((key) => SMT_CLAIM_REMEDY_LABELS[key]) },
      { name: 'description', label: '증상', type: 'textarea', required: true, maxlength: 2000, placeholder: '예: U3 주변 납땜 브리지로 전원이 들어오지 않습니다(3장)' },
    ],
    submit: async (values) => {
      const kind = keyOf(SMT_CLAIM_KIND_LABELS, SMT_CLAIM_KINDS, values.kind);
      const requestedRemedy = keyOf(SMT_CLAIM_REMEDY_LABELS, SMT_CLAIM_REMEDIES, values.requestedRemedy);
      const affectedQty = Number(values.affectedQty);
      if (kind === null || requestedRemedy === null) throw new Error('유형과 고객 희망을 골라 주세요.');
      if (!Number.isInteger(affectedQty) || affectedQty < 1) throw new Error('문제 수량은 1 이상의 수로 적어 주세요.');
      if ((values.description ?? '').trim().length < 5) throw new Error('증상을 5자 이상 적어 주세요.');
      await wrap(
        () => create.mutateAsync({ orderRowId: props.orderRowId, body: { kind, affectedQty, requestedRemedy, description: (values.description ?? '').trim() } }),
        fallback,
      );
    },
    errorFallback: fallback,
  });
}

// ── 판정 ───────────────────────────────────────────────────────────────────�
async function startReview(claim: SmtClaimViewType): Promise<void> {
  if (busy.value) return;
  error.value = '';
  try {
    await wrap(() => transition.mutateAsync({ claimId: claim.id, body: { action: 'start_review', expectedVersion: claim.version } }), '검토를 시작하지 못했습니다.');
  } catch (e) {
    error.value = e instanceof Error ? e.message : '검토를 시작하지 못했습니다.';
  }
}

async function resolve(claim: SmtClaimViewType): Promise<void> {
  if (busy.value) return;
  error.value = '';
  const fallback = '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  await promptDialog({
    title: 'A/S 처리 완료',
    description: '처리 방식과 회신을 적으면 고객에게 메일이 가고 주문내역에 보입니다. 환불 · 청구는 여기서 실행되지 않습니다(기록만).',
    confirmLabel: '처리 완료',
    fields: [
      { name: 'resolutionKind', label: '처리 방식', type: 'select', required: true, allowCustom: false, options: SMT_CLAIM_RESOLUTIONS.map((key) => SMT_CLAIM_RESOLUTION_LABELS[key]) },
      { name: 'faultType', label: '귀책', type: 'select', required: true, allowCustom: false, options: SMT_CLAIM_FAULT_TYPES.map((key) => SMT_CLAIM_FAULT_LABELS[key]) },
      { name: 'response', label: '고객 회신', type: 'textarea', required: true, maxlength: 2000, placeholder: '예: 납땜 불량으로 확인되어 무상 재작업해 드리겠습니다. 제품을 아래 주소로 보내 주세요 …' },
      { name: 'chargeAmount', label: '유상 청구(원)', type: 'text', placeholder: '없으면 비워 둡니다' },
      { name: 'refundAmount', label: '환불 협의(원)', type: 'text', placeholder: '없으면 비워 둡니다' },
    ],
    submit: async (values) => {
      const resolutionKind = keyOf(SMT_CLAIM_RESOLUTION_LABELS, SMT_CLAIM_RESOLUTIONS, values.resolutionKind);
      const faultType = keyOf(SMT_CLAIM_FAULT_LABELS, SMT_CLAIM_FAULT_TYPES, values.faultType);
      if (resolutionKind === null || faultType === null) throw new Error('처리 방식과 귀책을 골라 주세요.');
      if ((values.response ?? '').trim().length < 5) throw new Error('고객 회신을 5자 이상 적어 주세요.');
      const chargeAmount = wonOf(values.chargeAmount);
      const refundAmount = wonOf(values.refundAmount);
      await wrap(
        () =>
          transition.mutateAsync({
            claimId: claim.id,
            body: {
              action: 'resolve',
              expectedVersion: claim.version,
              resolutionKind,
              faultType,
              response: (values.response ?? '').trim(),
              ...(chargeAmount === undefined ? {} : { chargeAmount }),
              ...(refundAmount === undefined ? {} : { refundAmount }),
            },
          }),
        fallback,
      );
    },
    errorFallback: fallback,
  });
}

async function reject(claim: SmtClaimViewType): Promise<void> {
  if (busy.value) return;
  error.value = '';
  const fallback = '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  await promptDialog({
    title: 'A/S 처리 불가',
    description: '받아들일 수 없는 접수입니다. 사유를 적으면 고객에게 메일이 가고 주문내역에 보입니다.',
    confirmLabel: '처리 불가로 종결',
    tone: 'danger',
    fields: [{ name: 'response', label: '고객 회신', type: 'textarea', required: true, maxlength: 2000, placeholder: '예: 수령 후 사용 중 발생한 손상으로 확인되어 …' }],
    submit: async (values) => {
      if ((values.response ?? '').trim().length < 5) throw new Error('고객 회신을 5자 이상 적어 주세요.');
      await wrap(
        () => transition.mutateAsync({ claimId: claim.id, body: { action: 'reject', expectedVersion: claim.version, response: (values.response ?? '').trim() } }),
        fallback,
      );
    },
    errorFallback: fallback,
  });
}

// ── 재작업 진행 ───────────────────────────────────────────────────────────────
const REWORK_NEXT_LABELS: Readonly<Record<SmtReworkStage, string>> = {
  waiting_return: '회수 대기로',
  returned: '회수 입고',
  reworking: '재작업 시작',
  shipped: '재발송 완료',
};

async function moveRework(claim: SmtClaimViewType, to: SmtReworkStage, back: boolean): Promise<void> {
  if (busy.value) return;
  error.value = '';
  const fallback = '재작업 진행을 적지 못했습니다. 잠시 후 다시 시도해 주세요.';
  const send = (note?: string): Promise<void> =>
    wrap(
      () => rework.mutateAsync({ claimId: claim.id, body: { to, expectedVersion: claim.version, ...(note === undefined || note === '' ? {} : { note }) } }),
      fallback,
    );
  if (back) {
    if (!(await confirmDialog(`재작업 진행을 「${SMT_REWORK_STAGE_LABELS[to]}」(으)로 되돌릴까요?`))) return;
    try {
      await send();
    } catch (e) {
      error.value = e instanceof Error ? e.message : fallback;
    }
    return;
  }
  await promptDialog({
    title: `재작업 — ${SMT_REWORK_STAGE_LABELS[to]}`,
    description: '회수 운송장 · 들어온 수량 · 재작업 내용 · 재발송 송장을 적어 두면 기록에 남습니다.',
    confirmLabel: REWORK_NEXT_LABELS[to],
    fields: [{ name: 'note', label: '메모', type: 'textarea', maxlength: 500, placeholder: to === 'shipped' ? '예: CJ대한통운 1234-5678-9012' : '예: 3장 도착, 외관 확인' }],
    submit: (values) => send(values.note ?? ''),
    errorFallback: fallback,
  });
}

async function download(claim: SmtClaimViewType, fileId: number, name: string): Promise<void> {
  error.value = '';
  try {
    await downloadSmtClaimFile(claim.id, fileId, name);
  } catch (e) {
    error.value = failText(e, '파일을 내려받지 못했습니다.');
  }
}
</script>

<template>
  <SectionCard v-if="visible" data-testid="smt-claims">
    <template #title>클레임 · A/S</template>
    <template #meta>배송한 뒤의 문제를 접수하고 판정합니다 — 환불 · 청구는 기록만 하고 통합 주문에서 따로 처리합니다</template>
    <template #actions>
      <Button v-if="canSubmit" variant="outline" size="xs" :disabled="busy" data-testid="smt-claim-create" @click="void submit()">
        <PlusIcon />
        대리 접수
      </Button>
    </template>
    <!-- 띠 자리는 늘 둔다 — SectionCard 는 슬롯이 있는지를 처음 한 번만 본다. -->
    <template #notice>
      <NoticeBand v-if="error !== ''" tone="destructive" role="alert">{{ error }}</NoticeBand>
    </template>

    <p v-if="views.length === 0" class="text-muted-foreground text-sm" data-testid="smt-claims-empty">접수된 클레임이 없습니다.</p>
    <ul v-else class="flex flex-col divide-y text-sm">
      <li v-for="v in views" :key="v.claim.id" class="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" :data-testid="`smt-claim-${v.claim.id}`">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge :variant="v.statusVariant" data-testid="smt-claim-status">{{ v.statusLabel }}</Badge>
          <span class="font-medium">{{ SMT_CLAIM_KIND_LABELS[v.claim.kind] }}</span>
          <span class="text-muted-foreground">문제 수량 {{ v.qty }} · {{ SMT_CLAIM_REMEDY_LABELS[v.claim.requestedRemedy] }}</span>
          <Badge v-if="v.claim.createdByRole === 'admin'" variant="outline">대리 접수</Badge>
          <span class="text-muted-foreground min-w-0 flex-1 text-xs">{{ smtDateTime(v.claim.submittedAt) }}</span>
          <Button v-if="v.claim.status === 'open'" size="xs" :disabled="busy" data-testid="smt-claim-review" @click="void startReview(v.claim)">
            검토 시작
          </Button>
          <template v-if="v.claim.status === 'reviewing'">
            <Button variant="ghost" size="xs" :disabled="busy" data-testid="smt-claim-reject" @click="void reject(v.claim)">처리 불가…</Button>
            <Button size="xs" :disabled="busy" data-testid="smt-claim-resolve" @click="void resolve(v.claim)">처리 완료…</Button>
          </template>
        </div>
        <p class="whitespace-pre-wrap" data-testid="smt-claim-description">{{ v.claim.description }}</p>
        <div v-if="v.claim.files.length > 0" class="flex flex-wrap gap-2">
          <Button
            v-for="file in v.claim.files"
            :key="file.fileId"
            variant="outline"
            size="xs"
            data-testid="smt-claim-file"
            @click="void download(v.claim, file.fileId, file.name)"
          >
            <DownloadIcon />
            {{ file.name }}
          </Button>
        </div>

        <!-- 판정 — 고객에게 보이는 회신과 기록용 값. -->
        <div v-if="v.claim.adminResponse !== null" class="bg-muted/50 flex flex-col gap-1 rounded-md p-3" data-testid="smt-claim-decision">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span v-if="v.claim.resolutionKind !== null" class="font-medium">{{ SMT_CLAIM_RESOLUTION_LABELS[v.claim.resolutionKind] }}</span>
            <span v-if="v.claim.faultType !== null" class="text-muted-foreground">귀책: {{ SMT_CLAIM_FAULT_LABELS[v.claim.faultType] }}</span>
            <span v-if="v.claim.chargeAmount !== null" class="text-muted-foreground">유상 청구 {{ v.claim.chargeAmount.toLocaleString('ko-KR') }}원</span>
            <span v-if="v.claim.refundAmount !== null" class="text-muted-foreground">환불 협의 {{ v.claim.refundAmount.toLocaleString('ko-KR') }}원</span>
          </div>
          <p class="whitespace-pre-wrap">{{ v.claim.adminResponse }}</p>
        </div>

        <!-- 재작업 진행 — 재작업으로 종결한 클레임만. -->
        <div v-if="v.claim.reworkStatus !== null" class="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="smt-claim-rework">
          <span class="w-24 shrink-0 font-medium">재작업</span>
          <Badge :variant="v.claim.reworkStatus === 'shipped' ? 'success' : 'info'" data-testid="smt-claim-rework-stage">
            {{ SMT_REWORK_STAGE_LABELS[v.claim.reworkStatus] }}
          </Badge>
          <span class="min-w-0 flex-1" />
          <Button
            v-if="v.prevRework !== null"
            variant="ghost"
            size="xs"
            :disabled="busy"
            data-testid="smt-claim-rework-back"
            @click="void moveRework(v.claim, v.prevRework, true)"
          >
            <Undo2Icon />
            되돌리기
          </Button>
          <Button v-if="v.nextRework !== null" size="xs" :disabled="busy" data-testid="smt-claim-rework-next" @click="void moveRework(v.claim, v.nextRework, false)">
            {{ REWORK_NEXT_LABELS[v.nextRework] }}…
          </Button>
        </div>

        <ol class="text-muted-foreground flex flex-col gap-0.5 text-xs" data-testid="smt-claim-events">
          <li v-for="event in v.events" :key="event.id">{{ eventText(event) }}</li>
        </ol>
      </li>
    </ul>
    <p v-if="!canSubmit && data !== undefined && data.eligibility.reason === 'ACTIVE_CLAIM'" class="text-muted-foreground mt-2 text-xs">
      {{ SMT_CLAIM_ELIGIBILITY_LABELS.ACTIVE_CLAIM }} 종결한 뒤에 새로 접수할 수 있습니다.
    </p>
  </SectionCard>
</template>
