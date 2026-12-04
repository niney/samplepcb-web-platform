<script setup lang="ts">
import { computed, ref } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { ArrowRightIcon } from '@lucide/vue';
import {
  SMT_PART_BLOCK_LABELS,
  SMT_PART_KIND_LABELS,
  smartsmtLabel,
  type AdminSmtPartType,
  type SmtPartKind,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { NEXT_PCB_ROUTES } from '@/next/pcb-navigation';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { useCreateSmtPart } from './useAdminSmt';

// 「이행」 카드 — 결제된 SMT 의뢰의 PCB · 메탈마스크 · 부품을 기존 트랙에 맡긴다(docs/SMARTSMT_INTEGRATION.md §13.6).
// 파트마다 그 트랙의 Case 하나(PCB · 메탈마스크 = PCB 협력 Case, 부품 = 스마트 BOM Case)를 만들고, 거기서 하던 대로
// 협력사 견적 → 발주 → 입고를 한다. 이 카드는 만들기와 가는 길, 진행 한 줄만 보인다 — 일은 그 Case 에서 한다.
// 판매가는 이 견적의 확정 금액 하나다. 파트의 Case 는 원가만 다룬다.
const props = defineProps<{
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: number;
  parts: readonly AdminSmtPartType[];
}>();

const create = useCreateSmtPart();
const error = ref('');
const pendingKind = ref<SmtPartKind | null>(null);

const caseTo = (part: AdminSmtPartType): RouteLocationRaw | null =>
  part.refId === null
    ? null
    : part.kind === 'parts'
      ? smartbomCaseTo(part.refId)
      : { name: NEXT_PCB_ROUTES.case, params: { id: String(part.refId) } };

const rows = computed(() =>
  props.parts.map((part) => ({
    part,
    label: SMT_PART_KIND_LABELS[part.kind],
    to: caseTo(part),
    caseName: part.kind === 'parts' ? `BOM Case #${String(part.refId)}` : `PCB Case #${String(part.refId)}`,
    // 만들 수 없는 이유 — 시키지 않은 공정은 조용히, 그 밖은 그대로 알린다.
    reason: part.blockReason === null ? '' : smartsmtLabel(SMT_PART_BLOCK_LABELS, part.blockReason, ''),
  })),
);
const madeCount = computed(() => props.parts.filter((part) => part.refId !== null).length);
const requestedCount = computed(() => props.parts.filter((part) => part.requested).length);

async function make(kind: SmtPartKind): Promise<void> {
  if (create.isPending.value) return;
  error.value = '';
  pendingKind.value = kind;
  try {
    await create.mutateAsync({ orderRowId: props.orderRowId, kind });
  } catch (e) {
    error.value = e instanceof ApiRequestError && e.message !== '' ? e.message : 'Case 를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
  } finally {
    pendingKind.value = null;
  }
}
</script>

<template>
  <SectionCard data-testid="smt-fulfillment">
    <template #title>이행</template>
    <template #meta>
      <span data-testid="smt-fulfillment-count">파트 {{ madeCount }} / {{ requestedCount }} — PCB · 부품은 각 Case 에서 하던 대로, SMT 조립은 자재가 입고된 뒤 직접 합니다</span>
    </template>
    <!-- 띠 자리는 늘 둔다 — SectionCard 는 슬롯이 있는지를 처음 한 번만 본다. -->
    <template #notice>
      <NoticeBand v-if="error !== ''" tone="destructive" role="alert">{{ error }}</NoticeBand>
    </template>

    <ul class="flex flex-col divide-y text-sm">
      <li
        v-for="row in rows"
        :key="row.part.kind"
        class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 first:pt-0 last:pb-0"
        :data-testid="`smt-part-${row.part.kind}`"
      >
        <span class="w-24 shrink-0 font-medium">{{ row.label }}</span>
        <template v-if="row.to !== null">
          <Badge variant="info">{{ row.caseName }}</Badge>
          <span class="text-muted-foreground min-w-0 flex-1" data-testid="smt-part-summary">{{ row.part.summary ?? '' }}</span>
          <Button variant="outline" size="xs" as-child>
            <RouterLink :to="row.to" data-testid="smt-part-open">
              Case 열기
              <ArrowRightIcon />
            </RouterLink>
          </Button>
        </template>
        <template v-else-if="!row.part.requested">
          <span class="text-muted-foreground min-w-0 flex-1">이 의뢰에서 시키지 않음</span>
        </template>
        <template v-else>
          <span class="text-muted-foreground min-w-0 flex-1" data-testid="smt-part-reason">
            {{ row.part.creatable ? '아직 Case 가 없습니다' : row.reason }}
          </span>
          <Button
            size="xs"
            :disabled="!row.part.creatable || create.isPending.value"
            data-testid="smt-part-create"
            @click="void make(row.part.kind)"
          >
            <Spinner v-if="pendingKind === row.part.kind" />
            Case 만들기
          </Button>
        </template>
      </li>
    </ul>
  </SectionCard>
</template>
