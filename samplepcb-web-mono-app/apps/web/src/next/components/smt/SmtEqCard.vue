<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { PlusIcon } from '@lucide/vue';
import {
  SMT_EQ_ERROR_LABELS,
  SMT_EQ_MAX_ITEMS,
  SMT_EQ_QUESTION_MAX,
  SMT_EQ_STATUS_LABELS,
  SMT_EQ_TOPIC_LABELS,
  smartsmtLabel,
  type AdminSmtEqType,
  type SmtEqStatus,
  type SmtEqTopic,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import icPlus from '@/assets/admin/case/ic-plus.svg';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { smtDateTime } from './smt-format';
import { useAdminSmtEqsOfOrder, useCancelSmtEq, useCloseSmtEq, useCreateSmtEq } from './useAdminSmt';

// 「고객 확인 요청」 카드 — SMT 의뢰의 고객에게 확인할 것을 적어 보내고 회신을 받는다(docs/SMARTSMT_INTEGRATION.md §13.9).
// 한 회차형이다: 적어 보내기 → 고객이 주문내역에서 항목마다 회신 → 확인 완료. 더 물을 것이 있으면 새 요청을 만든다.
//   · SMT 상세에서는 조립에 대해 묻고(이 의뢰의 요청을 주제와 상관없이 모두 보인다),
//   · 스마트 BOM 의 Case 에서는 부품에 대해 묻는다(topic="parts" — 부품 요청만 보인다). 스마트 BOM 의 「결제 후 부품 확인」은
//     SMT 건에 쓰지 않는다: 고객이 결제한 것은 SMT 주문 한 줄이고, 결제 뒤에는 금액을 바꾸지 않는다.
// 끝나지 않은 요청이 있으면 생산 단계를 올릴 때 사유를 묻는다(「생산·납품」 탭 · 「주요 내용」 PCBA 묶음의 진행 줄).
const props = defineProps<{
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: number;
  /** 주면 그 주제의 요청만 보이고 그 주제로 만든다. 없으면 모두 보이고 조립으로 만든다. */
  topic?: SmtEqTopic;
  /**
   * adm — 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」의 「고객 확인 요청·부품」 덩어리(AdmSection · 빈 상태는 AdmEmpty).
   * 스마트 BOM Case 가 쓴다. 기본(card)은 SMT 상세의 SectionCard 그대로다.
   */
  variant?: 'card' | 'adm';
  /**
   * SMT 상세의 「발주·EQ」 탭(§21) — #lead 자리에 PCB EQ · 메탈마스크 확인을 함께 세우고 이름을 「EQ · 확인 요청」으로 부른다.
   * 그때는 보낸 확인 요청이 없어도 본문을 그린다.
   */
  lead?: boolean;
}>();
const adm = computed(() => props.variant === 'adm');

const orderRowId = toRef(props, 'orderRowId');
const query = useAdminSmtEqsOfOrder(orderRowId, props.topic);
const create = useCreateSmtEq();
const close = useCloseSmtEq();
const cancel = useCancelSmtEq();
const error = ref('');

const createTopic = computed<SmtEqTopic>(() => props.topic ?? 'assembly');
const eqs = computed(() => query.data.value?.data.eqs ?? []);
const blockReason = computed(() => query.data.value?.data.blockReason ?? null);
const blockText = computed(() => (blockReason.value === null ? '' : smartsmtLabel(SMT_EQ_ERROR_LABELS, blockReason.value, '')));
const openCount = computed(() => eqs.value.filter((eq) => eq.status === 'requested' || eq.status === 'answered').length);
const busy = computed(() => create.isPending.value || close.isPending.value || cancel.isPending.value);

const STATUS_VARIANTS: Readonly<Record<SmtEqStatus, 'warning' | 'info' | 'success' | 'secondary'>> = {
  requested: 'warning',
  answered: 'info',
  closed: 'success',
  canceled: 'secondary',
};
const countText = computed(
  () =>
    `${openCount.value > 0 ? `진행 중 ${String(openCount.value)}건 — ` : ''}${
      props.topic === 'parts'
        ? 'SMT 의뢰의 고객에게 부품에 대해 묻습니다(추가 결제 없음). 회신은 SMT 주문내역에서 받습니다'
        : '고객에게 확인할 것을 적어 보내고, 주문내역에서 회신을 받습니다'
    }`,
);
/** 앞자리가 있는 카드의 머리 글 — 아래에 EQ 도 있으므로 무엇을 세는지 이름을 붙인다. */
const leadText = computed(() =>
  openCount.value > 0 ? `고객 확인 요청 ${String(openCount.value)}건 진행 중` : blockReason.value !== null ? blockText.value : '고객에게 보낸 확인 요청 없음',
);
const emptyText = computed(() => (blockReason.value !== null ? blockText.value : '보낸 확인 요청이 없습니다.'));
/**
 * 머리 한 줄만 그리는가(SMT 상세, §17) — 보낸 요청이 없으면 본문 없이 글과 [확인 요청 쓰기]만 남긴다.
 * SectionCard 는 슬롯이 있는지를 처음 한 번만 보므로 바뀌면 새로 붙인다(:key).
 */
const slim = computed(() => !adm.value && !props.lead && eqs.value.length === 0 && error.value === '');
const sectionTitle = computed(() => `고객 확인 요청${props.topic === undefined ? '' : `·${SMT_EQ_TOPIC_LABELS[props.topic]}`}`);
const viewEqs = computed(() =>
  eqs.value.map((eq) => ({
    eq,
    statusLabel: SMT_EQ_STATUS_LABELS[eq.status],
    statusVariant: STATUS_VARIANTS[eq.status],
    topicLabel: SMT_EQ_TOPIC_LABELS[eq.topic],
  })),
);

const failText = (e: unknown, fallback: string): string => (e instanceof ApiRequestError && e.message !== '' ? e.message : fallback);

/** 한 줄에 하나 — 빈 줄은 버린다. */
const questionsOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

async function write(): Promise<void> {
  if (busy.value || blockReason.value !== null) return;
  error.value = '';
  const fallback = '확인 요청을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.';
  await promptDialog({
    title: `고객에게 확인 요청 — ${SMT_EQ_TOPIC_LABELS[createTopic.value]}`,
    description: '보내면 고객에게 메일이 가고, 고객은 주문내역에서 항목마다 회신합니다. 금액이 바뀌는 일은 여기서 다루지 않습니다.',
    confirmLabel: '고객에게 보내기',
    fields: [
      {
        name: 'questions',
        label: '확인할 것',
        type: 'textarea',
        required: true,
        maxlength: SMT_EQ_MAX_ITEMS * SMT_EQ_QUESTION_MAX,
        placeholder: 'U3 실장 방향이 실크와 다릅니다 — 거버 기준으로 실장해도 될까요?\nC12 는 재고가 없어 동급 대체품으로 실장해도 될까요?',
        hint: `한 줄에 하나씩 적습니다 — 줄마다 고객이 회신할 항목이 됩니다(${String(SMT_EQ_MAX_ITEMS)}개까지).`,
      },
      { name: 'message', label: '머리말(선택)', type: 'textarea', maxlength: 2000, placeholder: '조립 전에 확인이 필요한 사항입니다.' },
    ],
    submit: async (values) => {
      const questions = questionsOf(values.questions ?? '');
      if (questions.length === 0) throw new Error('확인할 것을 한 줄 이상 적어 주세요.');
      if (questions.length > SMT_EQ_MAX_ITEMS) throw new Error(`항목은 ${String(SMT_EQ_MAX_ITEMS)}개까지 보낼 수 있습니다.`);
      if (questions.some((line) => line.length > SMT_EQ_QUESTION_MAX)) {
        throw new Error(`한 항목은 ${String(SMT_EQ_QUESTION_MAX)}자까지 적을 수 있습니다.`);
      }
      const message = (values.message ?? '').trim();
      await create
        .mutateAsync({
          orderRowId: props.orderRowId,
          body: { topic: createTopic.value, questions, ...(message === '' ? {} : { message }) },
        })
        .catch((e: unknown) => {
          throw new Error(failText(e, fallback));
        });
    },
    errorFallback: fallback,
  });
}

async function finish(eq: AdminSmtEqType): Promise<void> {
  if (busy.value) return;
  error.value = '';
  const fallback = '확인을 마치지 못했습니다. 잠시 후 다시 시도해 주세요.';
  // 회신 없이 마치면(전화로 확인) 확인한 내용을 꼭 적는다.
  const unanswered = eq.status === 'requested';
  await promptDialog({
    title: unanswered ? '회신 없이 확인 마치기' : '확인 마치기',
    description: unanswered
      ? '고객이 아직 회신하지 않았습니다. 전화 · 메일로 확인했으면 그 내용을 적고 마쳐 주세요. 고객 화면에는 「확인 완료」로 보입니다.'
      : '고객의 회신을 확인했습니다. 메모는 내부 기록입니다(고객에게 보이지 않습니다).',
    confirmLabel: '확인 완료',
    fields: [
      {
        name: 'note',
        label: unanswered ? '확인한 내용' : '메모(선택)',
        type: 'textarea',
        required: unanswered,
        maxlength: 1000,
        placeholder: unanswered ? '예: 12/5 전화로 확인 — 거버 기준으로 실장' : '',
      },
    ],
    submit: async (values) => {
      const note = (values.note ?? '').trim();
      await close.mutateAsync({ eqId: eq.id, ...(note === '' ? {} : { note }) }).catch((e: unknown) => {
        throw new Error(failText(e, fallback));
      });
    },
    errorFallback: fallback,
  });
}

async function withdraw(eq: AdminSmtEqType): Promise<void> {
  if (busy.value) return;
  if (
    !(await confirmDialog({
      title: '확인 요청 취소',
      message: '이 확인 요청을 거둘까요? 고객 주문내역에는 「요청 취소」로 남습니다.',
      confirmLabel: '요청 취소',
      tone: 'danger',
    }))
  ) {
    return;
  }
  error.value = '';
  try {
    await cancel.mutateAsync(eq.id);
  } catch (e) {
    error.value = failText(e, '확인 요청을 취소하지 못했습니다.');
  }
}
</script>

<template>
  <!-- 두 모양이 슬롯 이름만 다르다(SectionCard #meta ↔ AdmSection #description) — 본문은 하나로 둔다. -->
  <component :is="adm ? AdmSection : SectionCard" :key="slim ? 'slim' : 'full'" :title="adm ? sectionTitle : ''" data-testid="smt-eq-card">
    <template #title>
      <template v-if="adm">{{ sectionTitle }}</template>
      <template v-else-if="lead">EQ · 확인 요청</template>
      <template v-else>고객 확인 요청<template v-if="topic !== undefined"> · {{ SMT_EQ_TOPIC_LABELS[topic] }}</template></template>
    </template>
    <template #meta>
      <span v-if="slim" data-testid="smt-eq-empty">{{ emptyText }}</span>
      <span v-else data-testid="smt-eq-count">{{ lead ? leadText : countText }}</span>
    </template>
    <template #description><span data-testid="smt-eq-count">{{ countText }}</span></template>
    <template #actions>
      <Button
        :size="adm ? 'adm-xs' : 'xs'"
        :variant="adm ? 'adm-outline' : 'outline'"
        :disabled="busy || blockReason !== null || query.isLoading.value"
        :title="blockText"
        data-testid="smt-eq-create"
        @click="void write()"
      >
        <img v-if="adm" :src="icPlus" alt="" width="14" height="14">
        <PlusIcon v-else />
        확인 요청 쓰기
      </Button>
    </template>
    <!-- 띠 자리는 (한 줄 모양이 아니면) 늘 둔다 — SectionCard 는 슬롯이 있는지를 처음 한 번만 본다. -->
    <template v-if="!slim" #notice>
      <NoticeBand v-if="error !== ''" tone="destructive" role="alert">{{ error }}</NoticeBand>
    </template>

    <template v-if="!slim" #default>
      <slot name="lead" />
      <template v-if="viewEqs.length === 0 && !lead">
        <AdmEmpty v-if="adm" data-testid="smt-eq-empty">{{ emptyText }}</AdmEmpty>
        <p v-else class="text-muted-foreground text-sm" data-testid="smt-eq-empty">{{ emptyText }}</p>
      </template>
      <ul v-else-if="viewEqs.length > 0" class="flex flex-col divide-y text-sm" :class="adm ? 'divide-adm-line font-sans' : lead ? 'border-t pt-3' : ''">
        <li
          v-for="v in viewEqs"
          :key="v.eq.id"
          class="flex flex-col gap-2"
          :class="adm ? 'px-3.5 py-3.5' : 'py-3 first:pt-0 last:pb-0'"
          :data-testid="`smt-eq-${v.eq.id}`"
        >
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <template v-if="adm">
              <StatusChip :variant="v.statusVariant" data-testid="smt-eq-status">{{ v.statusLabel }}</StatusChip>
              <StatusChip v-if="topic === undefined" variant="secondary" outline>{{ v.topicLabel }}</StatusChip>
            </template>
            <template v-else>
              <Badge :variant="v.statusVariant" data-testid="smt-eq-status">{{ v.statusLabel }}</Badge>
              <Badge v-if="topic === undefined" variant="outline">{{ v.topicLabel }}</Badge>
            </template>
            <span class="min-w-0 flex-1 text-xs" :class="adm ? 'text-adm-ink-3' : 'text-muted-foreground'">
              요청 {{ smtDateTime(v.eq.requestedAt) }} · {{ v.eq.requestedBy }}
              <template v-if="v.eq.answeredAt !== null"> · 회신 {{ smtDateTime(v.eq.answeredAt) }}</template>
              <template v-if="v.eq.closedAt !== null"> · {{ v.eq.status === 'canceled' ? '취소' : '마침' }} {{ smtDateTime(v.eq.closedAt) }} · {{ v.eq.closedBy }}</template>
            </span>
            <Button
              v-if="v.eq.status === 'requested'"
              :variant="adm ? 'adm-soft' : 'ghost'"
              :size="adm ? 'adm-xs' : 'xs'"
              :disabled="busy"
              data-testid="smt-eq-cancel"
              @click="void withdraw(v.eq)"
            >
              요청 취소
            </Button>
            <Button
              v-if="v.eq.status === 'requested' || v.eq.status === 'answered'"
              :size="adm ? 'adm-xs' : 'xs'"
              :variant="v.eq.status === 'answered' ? (adm ? 'adm-primary' : 'default') : adm ? 'adm-outline' : 'outline'"
              :disabled="busy"
              data-testid="smt-eq-close"
              @click="void finish(v.eq)"
            >
              {{ v.eq.status === 'answered' ? '확인 완료' : '회신 없이 마치기…' }}
            </Button>
          </div>
          <p v-if="v.eq.message !== ''" class="whitespace-pre-wrap" :class="adm ? 'text-adm-ink-2' : 'text-muted-foreground'">{{ v.eq.message }}</p>
          <ol class="flex flex-col gap-1.5">
            <li v-for="(item, index) in v.eq.items" :key="index" class="flex gap-2" data-testid="smt-eq-item">
              <span class="w-5 shrink-0 text-right tabular-nums" :class="adm ? 'text-adm-ink-3' : 'text-muted-foreground'">{{ index + 1 }}.</span>
              <div class="min-w-0 flex-1">
                <p class="whitespace-pre-wrap">{{ item.question }}</p>
                <p
                  class="mt-0.5 whitespace-pre-wrap"
                  :class="
                    item.answer === null
                      ? adm
                        ? 'text-adm-ink-3 text-xs'
                        : 'text-muted-foreground text-xs'
                      : adm
                        ? 'text-adm-link font-medium'
                        : 'text-primary font-medium'
                  "
                  data-testid="smt-eq-answer"
                >
                  {{ item.answer === null ? (v.eq.status === 'requested' ? '회신 대기' : '회신 없음') : `↳ ${item.answer}` }}
                </p>
              </div>
            </li>
          </ol>
          <p v-if="v.eq.closeNote !== null" class="text-xs" :class="adm ? 'text-adm-ink-3' : 'text-muted-foreground'" data-testid="smt-eq-note">
            확인 메모 — {{ v.eq.closeNote }}
          </p>
        </li>
      </ul>
    </template>
  </component>
</template>
