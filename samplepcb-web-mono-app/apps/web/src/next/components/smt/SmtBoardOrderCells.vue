<script setup lang="ts">
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { TableCell } from '@/next/components/ui/table';
import CustomerCell from '@/next/components/common/CustomerCell.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { smtPoDue } from './smt-po-board';

// 단계 화면 「전체」의 왼쪽 세 칸(의뢰 · 고객명 · 희망 납기) — 의뢰마다 한 번 서고 그 의뢰의 줄 수만큼 묶는다
// (docs/SMARTSMT_INTEGRATION.md §20 · §22). 「발주·EQ」와 「선적·입고」, 그리고 의뢰마다 한 줄인 「생산·납품」(single, §23)이 함께 쓴다.
// 묶음의 위쪽에 맞춘다 — 줄이 셋이라 가운데면 어느 줄의 것인지 헷갈린다. 한 줄이면 가운데에 두고, 배송 표지는 그 목록의 단계 칸이 말한다.
const props = defineProps<{
  item: {
    orderRowId: number;
    orderId: string;
    title: string;
    odId: string;
    odStatus: string;
    mbId: string;
    customerName: string;
    dueOn: string | null;
    bucket: string;
  };
  rowspan: number;
  /** SMT 상세 — 견적이 없으면 null. */
  to: RouteLocationRaw | null;
  /** data-testid 의 앞부분 — smt-po · smt-logi · smt-queue. */
  testPrefix: string;
  /** 의뢰마다 한 줄인 목록. */
  single?: boolean;
}>();

const closed = computed(() => props.item.bucket === 'closed');
const due = computed(() => smtPoDue(props.item));
</script>

<template>
  <TableCell :rowspan="rowspan" :class="single ? '' : 'align-top'" :data-testid="`${testPrefix}-group-${String(item.orderRowId)}`">
    <span class="font-noto flex min-w-0 flex-col items-start gap-0.5" :class="single ? '' : 'pt-3'" :title="`${item.title} · 주문 ${item.odId}`">
      <RouterLink
        v-if="to !== null"
        :to="to"
        class="text-adm-primary max-w-full truncate text-sm leading-5 font-bold hover:underline"
        :data-testid="`${testPrefix}-open`"
      >
        {{ item.title }}
      </RouterLink>
      <span v-else class="text-adm-ink max-w-full truncate text-sm leading-5 font-bold">{{ item.title }}</span>
      <span class="text-adm-ink-4 max-w-full truncate font-mono text-xs leading-4">{{ item.orderId }}</span>
      <StatusChip v-if="closed && !single" variant="secondary" class="mt-1">{{ item.odStatus === '완료' ? '배송 완료' : '배송 중' }}</StatusChip>
    </span>
  </TableCell>
  <TableCell :rowspan="rowspan" :class="single ? '' : 'align-top'">
    <CustomerCell :class="single ? '' : 'mt-3'" :name="item.customerName" :mb-id="item.mbId === '' ? null : item.mbId" stacked />
  </TableCell>
  <TableCell :rowspan="rowspan" :class="single ? '' : 'align-top'">
    <span class="font-noto flex flex-col gap-0.5" :class="[single ? '' : 'pt-3', due?.urgent === true ? 'text-adm-chip-danger' : '']">
      <span class="text-sm leading-5 tabular-nums" :class="due?.urgent === true ? 'font-bold' : ''">{{ item.dueOn ?? '미지정' }}</span>
      <span v-if="due !== null" class="text-xs leading-4" :class="due.urgent ? '' : 'text-adm-ink-4'" :data-testid="`${testPrefix}-due`">{{ due.label }}</span>
    </span>
  </TableCell>
</template>
