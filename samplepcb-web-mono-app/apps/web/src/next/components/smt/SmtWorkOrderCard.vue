<script setup lang="ts">
import { computed, ref, shallowRef, toRef, watch } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { PrinterIcon, RotateCwIcon } from '@lucide/vue';
import { smtWorkNeedsNote, type AdminSmtWorkLineType, type SmtAssemblyStage } from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { confirmDialog, promptDialog } from '@/next/lib/dialog';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Input } from '@/next/components/ui/input';
import { Spinner } from '@/next/components/ui/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import RowCheckbox from '@/next/components/common/RowCheckbox.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import SmtWorkOrderDialog from './SmtWorkOrderDialog.vue';
import { smtCount } from './smt-format';
import { smtStamp } from './smt-production';
import {
  SMT_CHECK_MOUNT_HINT,
  SMT_CHECK_MOUNT_LABEL,
  smtWorkMatches,
  smtWorkMissingText,
  smtWorkNoText,
  smtWorkPinsText,
  smtWorkProblemBadge,
  smtWorkRefsText,
  smtWorkShortText,
  smtWorkSidesText,
  type SmtWorkFilter,
} from './smt-work-order';
import { useAdminSmtWorkOrder, useCheckSmtWork, usePlanSmtWork } from './useAdminSmt';

// 작업지시서 — 자재 검수가 하는 일(docs/SMARTSMT_INTEGRATION.md §23.6). 품번과 수량이 맞는 자재가 있는지 줄마다 확인하고,
// 모두 확인해야 위의 [검수 완료]가 열린다. 누가 언제 확인했는지는 저절로 적힌다.
//   · 모자라거나 발주하지 않은 줄은 사유를 적어야 확인된다 — 보유 재고를 쓴다 · 실장하지 않기로 했다. 같은 사유면 한 번에 적는다.
//   · 확인한 뒤 품번이나 소요수량이 바뀌면 그 확인은 풀려 있다(서버가 그렇게 읽는다).
//   · 「실장 여부 확인」 — 구매에서 뺐는데 미실장으로 오지 않은 줄이다. 사람이 보라고 붙일 뿐 수량 · 확인 수에서 빼지 않는다.
//   · 미실장(NC) 부품은 표 끝에 흐리게 적는다 — 어느 자리를 비우는지 알리는 줄이라 확인하지 않고, 확인 수에도 들지 않는다.
//   · 「남은 것」처럼 걸러 보는 동안 확인한 줄은 자리에 남는다 — 눌렀더니 사라지면 잘못 눌렀을 때 찾을 수 없다.
// 자재가 오기 전에도 보고 인쇄하고 확인할 수 있다. 검수를 마치면 접혀 있다.
const props = defineProps<{
  orderRowId: number;
  stage: SmtAssemblyStage;
  /** 부품 Case 로 가는 길 — 더 발주하는 자리. */
  partsCaseTo: RouteLocationRaw | null;
}>();

const orderRowId = toRef(() => props.orderRowId);
const query = useAdminSmtWorkOrder(orderRowId);
const check = useCheckSmtWork(orderRowId);
const plan = usePlanSmtWork(orderRowId);
const sheet = computed(() => query.data.value ?? null);
const lines = computed(() => sheet.value?.lines ?? []);
const ncLines = computed(() => sheet.value?.ncLines ?? []);
const editable = computed(() => sheet.value?.editable === true);

const open = ref(props.stage === 'none');
watch(
  () => props.stage,
  (stage) => {
    open.value = stage === 'none';
  },
);
const printing = ref(false);
const error = ref('');
const failText = (e: unknown, fallback: string): string => (e instanceof ApiRequestError && e.message !== '' ? e.message : fallback);

// ── 거르기 ──────────────────────────────────────────────────────────────────────────────
const filter = ref<SmtWorkFilter>('all');
/** 고른 순간에 보이던 줄 — 그 자리에서 확인하거나 풀어도 남는다. */
const kept = shallowRef<ReadonlySet<string>>(new Set());
watch(filter, (key) => {
  kept.value = new Set(lines.value.filter((line) => smtWorkMatches(line, key)).map((line) => line.key));
});
const countOf = (key: SmtWorkFilter): number => lines.value.filter((line) => smtWorkMatches(line, key)).length;
const tabs = computed<QueueTab<SmtWorkFilter>[]>(() => [
  { key: 'all', label: '전체', count: lines.value.length + ncLines.value.length },
  { key: 'left', label: '남은 것', count: countOf('left') },
  { key: 'problem', label: '부족 · 발주 없음', count: countOf('problem') },
  { key: 'checked', label: '확인함', count: countOf('checked') },
  ...(ncLines.value.length === 0 ? [] : [{ key: 'nc' as const, label: '미실장', count: ncLines.value.length }]),
]);

/** 보내는 중인 줄 — 답이 오기 전에도 누른 대로 보인다. */
const pending = ref<Readonly<Record<string, boolean>>>({});
const rows = computed(() =>
  lines.value
    .filter((line) => kept.value.has(line.key) || smtWorkMatches(line, filter.value))
    .map((line) => ({
      line,
      checked: pending.value[line.key] ?? line.check !== null,
      busy: pending.value[line.key] !== undefined,
      no: smtWorkNoText(line),
      refs: smtWorkRefsText(line.refs),
      problem: smtWorkProblemBadge(line),
      stamp: line.check === null ? '' : [smtStamp(line.check.at), line.check.by].join(' · '),
    })),
);
const ncRows = computed(() => (filter.value === 'all' || filter.value === 'nc' ? ncLines.value : []));
const emptyText = computed(() =>
  filter.value === 'left' ? '모두 확인했습니다.' : filter.value === 'problem' ? '모자라거나 발주하지 않은 자재가 없습니다.' : '확인한 줄이 없습니다.',
);

// ── 확인 ────────────────────────────────────────────────────────────────────────────────
const CHECK_FALLBACK = '확인을 적지 못했습니다. 잠시 후 다시 시도해 주세요.';
async function send(targets: readonly AdminSmtWorkLineType[], checked: boolean, note?: string): Promise<void> {
  const keys = targets.map((line) => line.key);
  pending.value = { ...pending.value, ...Object.fromEntries(keys.map((key) => [key, checked])) };
  try {
    await check.mutateAsync({ lines: targets.map(({ key, basis }) => ({ key, basis })), checked, ...(note === undefined ? {} : { note }) });
  } finally {
    pending.value = Object.fromEntries(Object.entries(pending.value).filter(([key]) => !keys.includes(key)));
  }
}
async function sendOrTell(targets: readonly AdminSmtWorkLineType[], checked: boolean): Promise<void> {
  error.value = '';
  try {
    await send(targets, checked);
  } catch (e) {
    error.value = failText(e, CHECK_FALLBACK);
  }
}

/** 모자라거나 발주하지 않은 줄 — 사유를 받는 창이 열린 채로 저장한다. 실패하면 적은 글이 남는다. */
async function checkWithNote(targets: readonly AdminSmtWorkLineType[]): Promise<void> {
  const [first] = targets;
  if (first === undefined) return;
  error.value = '';
  const alone = targets.length === 1;
  await promptDialog({
    title: alone ? first.partNo : `${String(targets.length)}줄을 같은 사유로 확인`,
    description: alone
      ? `${smtWorkShortText(first)}. 그대로 작업해도 되는 까닭을 적어 주세요.`
      : '모자라거나 발주하지 않은 자재입니다. 그대로 작업해도 되는 까닭을 적으면 보이는 줄 모두에 적힙니다.',
    confirmLabel: '확인',
    fields: [{ name: 'note', label: '사유', type: 'textarea', required: true, maxlength: 500, placeholder: '예: 보유 재고 사용 — 2번 선반' }],
    submit: (values) =>
      send(targets, true, values.note ?? '').catch((e: unknown) => {
        throw new Error(failText(e, CHECK_FALLBACK));
      }),
    errorFallback: CHECK_FALLBACK,
  });
}

async function toggle(line: AdminSmtWorkLineType, checked: boolean): Promise<void> {
  if (checked && smtWorkNeedsNote(line.state)) {
    await checkWithNote([line]);
    return;
  }
  // 적어 둔 사유는 되살릴 수 없다 — 지우기 전에 묻는다.
  if (!checked && line.check?.note != null && !(await confirmDialog(`「${line.partNo}」의 확인을 풀까요? 적어 둔 사유도 지워집니다.`))) return;
  await sendOrTell([line], checked);
}

/** 보이는 줄을 한 번에 — 사유가 필요한 줄은 「부족 · 발주 없음」에서 따로 적는다. */
const bulk = computed(() => {
  const left = rows.value.filter((row) => !row.checked).map((row) => row.line);
  const noted = left.filter((line) => smtWorkNeedsNote(line.state));
  return filter.value === 'problem' ? { targets: noted, skipped: 0 } : { targets: left.filter((line) => !smtWorkNeedsNote(line.state)), skipped: noted.length };
});
async function checkAll(): Promise<void> {
  const { targets, skipped } = bulk.value;
  if (filter.value === 'problem') {
    await checkWithNote(targets);
    return;
  }
  const doubtful = targets.filter((line) => line.checkMount).length;
  const ok = await confirmDialog({
    title: '보이는 줄 모두 확인',
    message: `${String(targets.length)}줄을 확인한 것으로 적습니다.${doubtful === 0 ? '' : ` 「${SMT_CHECK_MOUNT_LABEL}」 ${String(doubtful)}줄도 들어 있습니다.`}${skipped === 0 ? '' : ` 모자라거나 발주하지 않은 ${String(skipped)}줄은 사유가 필요해 빼고 적습니다.`}`,
    confirmLabel: '모두 확인',
  });
  if (ok) await sendOrTell(targets, true);
}

// ── 작업예정일 ──────────────────────────────────────────────────────────────────────────
const plannedOn = ref('');
watch(
  () => sheet.value?.plannedOn ?? '',
  (value) => {
    plannedOn.value = value;
  },
  { immediate: true },
);
const planDirty = computed(() => plannedOn.value !== (sheet.value?.plannedOn ?? ''));
async function savePlan(): Promise<void> {
  if (plan.isPending.value) return;
  error.value = '';
  try {
    await plan.mutateAsync({ plannedOn: plannedOn.value === '' ? null : plannedOn.value });
  } catch (e) {
    error.value = failText(e, '작업예정일을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

const missing = computed(() => (editable.value ? smtWorkMissingText(lines.value) : ''));
const facts = computed(() => {
  const s = sheet.value;
  if (s === null) return [];
  return [
    { key: 'sets', label: '작업수량', value: smtCount(s.sets) },
    { key: 'sides', label: '작업면수', value: smtWorkSidesText(s.sides) },
    { key: 'smt', label: 'SMT 부품', value: `${smtCount(s.smtKinds)}종` },
    { key: 'points', label: '실장점수', value: `${smtCount(s.points)}점` },
    { key: 'tht', label: '수삽', value: s.thtKinds === 0 ? '없음' : `${smtCount(s.thtKinds)}종 · ${smtWorkPinsText(s)}` },
  ];
});
</script>

<template>
  <SectionCard v-model:open="open" title="작업지시서" foldable flush data-testid="smt-work-order">
    <template #meta>
      <span v-if="sheet !== null" class="flex flex-wrap items-center gap-x-2">
        <span class="text-foreground tabular-nums" data-testid="smt-work-progress">확인 {{ sheet.progress.done }} / {{ sheet.progress.total }}</span>
        <span>품번과 수량이 맞는 자재가 있는지 줄마다 확인합니다</span>
      </span>
    </template>
    <template #actions>
      <Button v-if="sheet !== null" variant="outline" size="sm" data-testid="smt-work-print" @click="printing = true">
        <PrinterIcon />
        작업지시서 인쇄
      </Button>
    </template>
    <template #notice>
      <NoticeBand v-if="error !== ''" tone="destructive" role="alert" data-testid="smt-work-error">{{ error }}</NoticeBand>
      <NoticeBand v-if="missing !== ''" tone="warning" data-testid="smt-work-missing">
        {{ missing }}이 있습니다 — 더 발주하거나, 보유 재고를 쓰거나 실장하지 않기로 했으면 사유를 적고 확인해 주세요
        <Button v-if="partsCaseTo !== null" variant="link" size="xs" as-child>
          <RouterLink :to="partsCaseTo" data-testid="smt-work-parts-case">부품 진행 건 열기</RouterLink>
        </Button>
      </NoticeBand>
    </template>

    <p v-if="query.isPending.value" class="text-muted-foreground flex items-center gap-2 p-4 text-sm">
      <Spinner />
      작업지시서를 불러오는 중…
    </p>
    <div v-else-if="sheet === null" class="flex flex-wrap items-center gap-3 p-4 text-sm">
      <span class="text-destructive">작업지시서를 불러오지 못했습니다.</span>
      <Button variant="outline" size="sm" :disabled="query.isFetching.value" @click="void query.refetch()">
        <RotateCwIcon />
        다시 시도
      </Button>
    </div>
    <template v-else>
      <div class="flex flex-wrap items-center gap-x-6 gap-y-2 border-b px-4 py-2.5 text-sm">
        <span v-for="fact in facts" :key="fact.key" :data-testid="`smt-work-${fact.key}`">
          <span class="text-muted-foreground mr-1.5 text-xs">{{ fact.label }}</span><span class="font-medium tabular-nums">{{ fact.value }}</span>
        </span>
        <span class="flex items-center gap-1.5">
          <label :for="`smt-work-plan-${String(orderRowId)}`" class="text-muted-foreground text-xs">작업예정일</label>
          <template v-if="editable">
            <span class="w-36"><Input :id="`smt-work-plan-${String(orderRowId)}`" v-model="plannedOn" type="date" data-testid="smt-work-plan" /></span>
            <Button v-if="planDirty" size="xs" :disabled="plan.isPending.value" data-testid="smt-work-plan-save" @click="void savePlan()">
              <Spinner v-if="plan.isPending.value" />
              저장
            </Button>
          </template>
          <span v-else class="font-medium tabular-nums">{{ sheet.plannedOn ?? '정하지 않음' }}</span>
        </span>
      </div>

      <div class="border-b px-4 py-2.5">
        <QueueTabs v-model="filter" :tabs="tabs" variant="pill">
          <template #end>
            <Button v-if="editable" variant="outline" size="sm" :disabled="bulk.targets.length === 0 || check.isPending.value" data-testid="smt-work-check-all" @click="void checkAll()">
              {{ filter === 'problem' ? '같은 사유로 모두 확인…' : '보이는 줄 모두 확인' }}
            </Button>
          </template>
        </QueueTabs>
      </div>

      <Table class="min-w-[1060px] table-fixed">
        <colgroup>
          <col class="w-[56px]">
          <col class="w-[214px]">
          <col>
          <col class="w-[112px]">
          <col class="w-[64px]">
          <col class="w-[64px]">
          <col class="w-[64px]">
          <col class="w-[122px]">
          <col class="w-[244px]">
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead>순번</TableHead>
            <TableHead>P/N</TableHead>
            <TableHead>REF</TableHead>
            <TableHead>PKG</TableHead>
            <TableHead class="text-right">소요</TableHead>
            <TableHead class="text-right">구매</TableHead>
            <TableHead class="text-right">잔여</TableHead>
            <TableHead>구매처</TableHead>
            <TableHead>확인</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="row in rows" :key="row.line.key" :data-testid="`smt-work-line-${row.line.key}`" :data-state-code="row.line.state" :data-checked="row.checked ? 'true' : 'false'">
            <TableCell><span class="text-muted-foreground tabular-nums">{{ row.no }}</span></TableCell>
            <TableCell>
              <span class="flex min-w-0 items-center gap-1.5">
                <span class="min-w-0 truncate font-medium" :title="row.line.bomName === null ? row.line.partNo : `${row.line.partNo} (BOM 표기: ${row.line.bomName})`">{{ row.line.partNo }}</span>
                <Badge v-if="row.line.mount === 'THT'" variant="warning">수삽</Badge>
              </span>
              <Badge v-if="row.line.checkMount" variant="warning" class="mt-1" :title="SMT_CHECK_MOUNT_HINT" data-testid="smt-work-line-check-mount">{{ SMT_CHECK_MOUNT_LABEL }}</Badge>
            </TableCell>
            <TableCell><span class="text-muted-foreground block truncate text-xs" :title="row.line.refs.join(', ')">{{ row.refs === '' ? '—' : row.refs }}</span></TableCell>
            <TableCell><span class="block truncate text-xs" :title="row.line.package ?? ''">{{ row.line.package ?? '—' }}</span></TableCell>
            <TableCell class="text-right"><span class="tabular-nums">{{ smtCount(row.line.needQty) }}</span></TableCell>
            <TableCell class="text-right"><span class="tabular-nums">{{ smtCount(row.line.boughtQty) }}</span></TableCell>
            <TableCell class="text-right">
              <span class="tabular-nums" :class="(row.line.leftQty ?? 0) < 0 ? 'text-destructive font-semibold' : 'text-muted-foreground'">{{ smtCount(row.line.leftQty) }}</span>
            </TableCell>
            <TableCell><span class="block truncate" :title="row.line.vendor">{{ row.line.vendor === '' ? '—' : row.line.vendor }}</span></TableCell>
            <TableCell>
              <span class="flex min-w-0 items-center gap-2">
                <RowCheckbox :checked="row.checked" :disabled="!editable || row.busy" :label="`${row.line.partNo} 확인`" @change="(checked) => void toggle(row.line, checked)" />
                <span v-if="row.line.check !== null" class="flex min-w-0 flex-col" data-testid="smt-work-line-check">
                  <span v-if="row.line.check.note !== null" class="truncate text-xs" :title="row.line.check.note">{{ row.line.check.note }}</span>
                  <span class="text-muted-foreground truncate text-xs tabular-nums">{{ row.stamp }}</span>
                </span>
                <template v-else-if="row.problem !== null">
                  <Badge :variant="row.problem.variant">{{ row.problem.label }}</Badge>
                  <Button v-if="editable" variant="outline" size="xs" :disabled="row.busy" data-testid="smt-work-line-note" @click="void checkWithNote([row.line])">사유 적고 확인…</Button>
                </template>
                <span v-else class="text-muted-foreground text-xs">확인 전</span>
              </span>
            </TableCell>
          </TableRow>
          <!-- 미실장(NC) — 비워 둘 자리가 보여야 하므로 REF 를 줄이지 않는다. -->
          <TableRow v-for="line in ncRows" :key="line.key" data-sub="" :data-testid="`smt-work-nc-${line.key}`">
            <TableCell><span class="text-muted-foreground tabular-nums">{{ line.no }}</span></TableCell>
            <TableCell><span class="text-muted-foreground block truncate" :title="line.partNo">{{ line.partNo }}</span></TableCell>
            <TableCell><span class="text-muted-foreground block text-xs break-words whitespace-normal">{{ line.refs.length === 0 ? '—' : line.refs.join(', ') }}</span></TableCell>
            <TableCell><span class="text-muted-foreground block truncate text-xs" :title="line.package ?? ''">{{ line.package ?? '—' }}</span></TableCell>
            <TableCell :colspan="4" />
            <TableCell><Badge variant="outline">미실장 (NC)</Badge></TableCell>
          </TableRow>
          <TableRow v-if="rows.length === 0 && ncRows.length === 0">
            <TableCell :colspan="9"><span class="text-muted-foreground block py-4 text-center" data-testid="smt-work-empty">{{ emptyText }}</span></TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </template>
  </SectionCard>

  <SmtWorkOrderDialog v-if="printing && sheet !== null" :sheet="sheet" @close="printing = false" />
</template>
