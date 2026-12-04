<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import type { AdminSmtTagType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { smtQuoteTo } from '@/next/smt-navigation';

// [SMT] 표지 — 그 Case(PCB 스펙 · BOM 견적)가 SMT 의뢰의 파트일 때 목록 행에 단다(docs/SMARTSMT_INTEGRATION.md §13.8).
// 같은 건이 SMT 메뉴에도 있다는 뜻이고, 누르면 그 의뢰로 간다 — 돌아올 주소(지금 목록)를 실어 보낸다.
const props = defineProps<{ smt: AdminSmtTagType }>();

const route = useRoute();
const to = computed(() => (props.smt.quoteRowId === null ? null : smtQuoteTo(props.smt.quoteRowId, route.fullPath)));
const title = computed(() => `SMT 의뢰 ${props.smt.title ?? props.smt.orderId} — 눌러서 의뢰 열기`);
</script>

<template>
  <RouterLink v-if="to !== null" :to="to" :title="title" class="shrink-0" data-testid="smt-tag" @click.stop>
    <Badge variant="info">SMT</Badge>
  </RouterLink>
  <Badge v-else variant="info" class="shrink-0" :title="title" data-testid="smt-tag">SMT</Badge>
</template>
