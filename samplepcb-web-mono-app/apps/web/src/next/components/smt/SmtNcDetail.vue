<script setup lang="ts">
import { SMARTSMT_PART_MOUNT_LABELS, smartsmtLabel } from '@sp/api-contract';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import SmtItemDetail from './SmtItemDetail.vue';
import { smtAmount } from './smt-format';
import { smtRefsHeadline, type SmtNcView } from './smt-nc';

// 「NC」 상세 — 「주요 내용」 PARTS 팝업의 탭(docs/SMARTSMT_INTEGRATION.md §16). 구매도 실장도 하지 않는 부품이라 금액이 없다.
// smteyes Order 화면의 NC 카드(PARTS (NC · NOT MOUNTED): REF · 품번 + 제조사)와 같은 표(§12.5).
// 관리자에게 더 보이는 것: 공급처 견적이 있어 부품비에서 뺀 금액(줄마다 · 합계, 차감 전 → 후),
// BOM 값 끝에 미실장 표기가 있는데 실장으로 잡힌 부품(띠). REF 는 smteyes 처럼 앞 셋만 — 마우스를 올리면 전부.
const props = defineProps<{ nc: SmtNcView }>();

const won = (value: number): string => smtAmount(Math.round(value), 'KRW');
const removedText = (): string => {
  const { removed, partsBefore, partsAfter } = props.nc;
  if (removed === null) return '';
  const head = `공급처 견적이 있던 미실장 ${String(removed.lines)}줄 ${won(removed.krw)}을 부품비에서 뺐습니다`;
  return partsBefore !== null && partsAfter !== null ? `${head} — 부품비 ${won(partsBefore)} → ${won(partsAfter)}.` : `${head}.`;
};
const markedText = (): string =>
  props.nc.markedButMounted
    .map((item) => {
      const mount = item.mount === null ? '' : `(${smartsmtLabel(SMARTSMT_PART_MOUNT_LABELS, item.mount)})`;
      return `${item.ref}${item.name === '' ? '' : ` ${item.name}`}${mount} — 값 ${item.value}`;
    })
    .join(', ');
</script>

<template>
  <SmtItemDetail data-testid="smt-nc-detail">
    <template #notice>
      <NoticeBand v-if="nc.markedButMounted.length > 0" tone="warning" data-testid="smt-nc-marked">
        BOM 값 끝에 미실장 표기(_NI 등)가 있는데 실장 · 구매로 잡혔습니다 — {{ markedText() }}
      </NoticeBand>
      <NoticeBand v-if="nc.removed !== null" tone="muted" data-testid="smt-nc-removed">{{ removedText() }}</NoticeBand>
      <NoticeBand v-if="nc.source === 'warnings'" tone="muted">
        이 견적서(판 11 앞)에는 부품 줄이 없어 품번을 모릅니다 — 경고(PART_NC_NOT_BOUGHT)의 REF 만 보입니다.
      </NoticeBand>
    </template>
    <Table data-testid="smt-nc-rows">
      <TableHeader>
        <TableRow>
          <TableHead>REF</TableHead>
          <TableHead>품번</TableHead>
          <TableHead v-if="nc.removed !== null" class="text-right">부품비에서 뺀 금액</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="(row, index) in nc.rows" :key="index">
          <TableCell>
            <span class="block max-w-64 truncate tabular-nums" :title="row.refs.join(', ')">{{ smtRefsHeadline(row.refs) }}</span>
            <span v-if="row.mountedRefs > 0" class="text-muted-foreground block text-xs" data-testid="smt-nc-partial">같은 줄의 나머지 {{ row.mountedRefs }}자리는 실장</span>
          </TableCell>
          <TableCell>
            <span class="block font-medium">{{ row.name === '' ? '—' : row.name }}</span>
            <span v-if="row.maker !== null" class="text-muted-foreground block text-xs">{{ row.maker }}</span>
          </TableCell>
          <TableCell v-if="nc.removed !== null" class="text-right tabular-nums">
            {{ row.removedKrw === null ? '—' : won(row.removedKrw) }}
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </SmtItemDetail>
</template>
