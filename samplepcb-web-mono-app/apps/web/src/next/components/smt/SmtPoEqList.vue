<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { ArrowRightIcon } from '@lucide/vue';
import type { AdminSmtPoDetailType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { readSmtPoEqEntries } from './smt-po-detail';

// 제조 확인 — PCB 의 EQ 와 메탈마스크의 확인을 질문 · 회신까지 읽는다(docs/SMARTSMT_INTEGRATION.md §21). 「EQ · 확인 요청」 카드(SmtEqCard)의
// 앞자리에 선다. 승인 · 고객에게 묻기 · 협력사에 전달은 그 Case 에서 한다 — 여기는 읽고 건너가는 자리다.
const props = defineProps<{ detail: AdminSmtPoDetailType }>();

const route = useRoute();
const entries = computed(() => readSmtPoEqEntries(props.detail, route.fullPath));
</script>

<template>
  <ul class="flex flex-col divide-y text-sm" data-testid="smt-po-eqs">
    <li v-for="entry in entries" :key="entry.eq.kind" class="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" :data-testid="`smt-po-eq-${entry.eq.kind}`">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge :variant="entry.badge.variant" :title="entry.badge.title" data-testid="smt-po-eq-badge">{{ entry.badge.label }}</Badge>
        <Badge variant="outline">{{ entry.label }}</Badge>
        <span class="text-muted-foreground min-w-0 flex-1 text-xs">{{ entry.times }}</span>
        <Button v-if="entry.action.to !== null" size="xs" :variant="entry.action.primary ? 'default' : 'outline'" as-child>
          <RouterLink :to="entry.action.to" data-testid="smt-po-eq-open">
            {{ entry.action.label }}
            <ArrowRightIcon />
          </RouterLink>
        </Button>
      </div>
      <p v-if="entry.note !== ''" class="text-muted-foreground" data-testid="smt-po-eq-note">{{ entry.note }}</p>
      <ol v-if="entry.eq.review !== null" class="flex flex-col gap-1.5">
        <li v-for="(item, index) in entry.eq.review.items" :key="index" class="flex gap-2" data-testid="smt-po-eq-item">
          <span class="text-muted-foreground w-5 shrink-0 text-right tabular-nums">{{ index + 1 }}.</span>
          <div class="min-w-0 flex-1">
            <p class="whitespace-pre-wrap">{{ item.question }}</p>
            <p class="mt-0.5 whitespace-pre-wrap" :class="item.answer === null ? 'text-muted-foreground text-xs' : 'text-primary font-medium'" data-testid="smt-po-eq-answer">
              {{ item.answer === null ? (entry.eq.review.status === 'draft' ? '아직 보내지 않음' : '회신 대기') : `↳ ${item.answer}` }}<template v-if="item.comment !== null && item.comment !== ''"> — {{ item.comment }}</template>
            </p>
          </div>
        </li>
      </ol>
    </li>
  </ul>
</template>
