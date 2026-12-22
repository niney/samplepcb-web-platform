<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import { RotateCwIcon } from '@lucide/vue';
import type { SmtInspectionKind } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import SectionCard from '@/next/components/common/SectionCard.vue';
import SmtInspectionDialog from './SmtInspectionDialog.vue';
import { smtInspectionCardRows } from './smt-inspection';
import { useAdminSmtInspections } from './useAdminSmt';

// 검사성적서 — 고객에게 보내기 전에 남기는 문서 두 장(docs/SMARTSMT_INTEGRATION.md §26). 「생산·납품」 탭의 작업지시서 아래에 선다.
//   PCBA 검사성적서      조립 검사의 결과 — 조립 검사 단계부터 적는다
//   BOM 자재 검사성적서  자재 검수의 결과 — 검수를 마친 뒤부터 적는다
// 여기는 어디까지 됐는지 보이고 창을 여는 자리다. 적고 · 발급하고 · 인쇄하는 일은 창(SmtInspectionDialog)에서 한다.
// 발급하지 않아도 배송은 된다 — 보낼 수 있는데 발급하지 않았으면 생산 현황이 알린다. 「보류」 · 「부적합」이면 배송할 때 사유를 적는다.
// 견적서에 부품 줄이 없는 의뢰의 BOM 성적서는 「해당 없음」이다.
const props = defineProps<{ orderRowId: number }>();

const orderRowId = toRef(() => props.orderRowId);
const query = useAdminSmtInspections(orderRowId);
const data = computed(() => query.data.value ?? null);
const rows = computed(() => (data.value === null ? [] : smtInspectionCardRows(data.value)));
/** 열려 있는 창 — 열 때마다 새로 마운트한다(먼저 떠 있던 창이 나중 창 아래로 깔리지 않게). */
const opened = ref<{ kind: SmtInspectionKind; at: number } | null>(null);
const open = (kind: SmtInspectionKind): void => {
  opened.value = { kind, at: Date.now() };
};
</script>

<template>
  <SectionCard title="검사성적서" flush data-testid="smt-inspection">
    <template #meta>고객에게 보내기 전에 남기는 문서입니다 — 발급하지 않아도 배송할 수 있고, 보류 · 부적합이면 사유를 적고 배송합니다</template>
    <p v-if="query.isPending.value" class="text-muted-foreground flex items-center gap-2 p-4 text-sm">
      <Spinner />
      검사성적서를 불러오는 중…
    </p>
    <div v-else-if="data === null" class="flex flex-wrap items-center gap-3 p-4 text-sm">
      <span class="text-destructive">검사성적서를 불러오지 못했습니다.</span>
      <Button variant="outline" size="sm" :disabled="query.isFetching.value" @click="void query.refetch()">
        <RotateCwIcon />
        다시 시도
      </Button>
    </div>
    <Table v-else class="min-w-[860px] table-fixed">
      <colgroup>
        <col class="w-[190px]">
        <col class="w-[110px]">
        <col class="w-[190px]">
        <col class="w-[100px]">
        <col>
        <col class="w-[130px]">
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>문서</TableHead>
          <TableHead>상태</TableHead>
          <TableHead>성적서 번호</TableHead>
          <TableHead>판정</TableHead>
          <TableHead>발급 · 저장</TableHead>
          <TableHead><span class="sr-only">열기</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="row in rows" :key="row.kind" :data-testid="`smt-inspection-row-${row.kind}`">
          <TableCell><span class="font-medium">{{ row.label }}</span></TableCell>
          <TableCell><Badge :variant="row.status.variant" data-testid="smt-inspection-status">{{ row.status.label }}</Badge></TableCell>
          <TableCell><span class="tabular-nums" :class="row.docNo === '' ? 'text-muted-foreground' : ''" data-testid="smt-inspection-doc-no">{{ row.docNo === '' ? '—' : row.docNo }}</span></TableCell>
          <TableCell>
            <Badge v-if="row.decision !== null" :variant="row.decision.variant" data-testid="smt-inspection-decision">{{ row.decision.label }}</Badge>
            <span v-else class="text-muted-foreground">—</span>
          </TableCell>
          <TableCell>
            <span v-if="row.blockedText !== null" class="text-muted-foreground text-xs" data-testid="smt-inspection-blocked">{{ row.blockedText }}</span>
            <span v-else class="tabular-nums" :class="row.stamp === '—' ? 'text-muted-foreground' : ''">{{ row.stamp }}</span>
          </TableCell>
          <TableCell class="text-right">
            <Button size="xs" :variant="row.primary ? 'default' : 'outline'" :disabled="row.empty" data-testid="smt-inspection-open" @click="open(row.kind)">{{ row.action }}</Button>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </SectionCard>

  <SmtInspectionDialog v-if="opened !== null && data !== null" :key="opened.at" :order-row-id="orderRowId" :kind="opened.kind" :inspections="data" @close="opened = null" />
</template>
