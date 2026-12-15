<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue';
import { ApiRequestError } from '@sp/shared';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import { useRefreshSmt, useSmtBomBuild, useStartSmtBomBuild } from './useAdminSmt';

// 부품 견적(BOM) 만들기 — 로컬 개발 전용 (docs/SMARTSMT_INTEGRATION.md §13.18).
// 다른 환경(개발 서버)의 SmartSMT 에서 받은 견적서는 부품 견적 번호가 그 환경의 것이라 이 환경에 없다. 붙어 있는 BOM 파일로
// 이 환경의 BOM 견적을 만들어 부품 파트에 잇는다(서버가 뒤에서 돈다 — 여기는 시작하고 지켜보기만 한다).
// 되받을 환경이 설정되지 않은 곳(운영 · 개발 서버)은 늘 unavailable 이라 아무것도 그리지 않는다.
const props = defineProps<{
  /** 의뢰 행 번호(sp_smt_order.id). */
  orderRowId: number;
}>();

const orderRowId = toRef(props, 'orderRowId');
const query = useSmtBomBuild(orderRowId, ref(true));
const start = useStartSmtBomBuild();
const refresh = useRefreshSmt();
const error = ref('');

const build = computed(() => query.data.value?.data ?? null);
const running = computed(() => build.value?.state === 'running');
const note = computed(() => {
  const b = build.value;
  if (b === null) return '';
  if (b.state === 'running') return `${b.step ?? '만드는 중'}${b.bomQuoteId === null ? '' : ` — BOM 견적 #${b.bomQuoteId}`}`;
  return b.message ?? '';
});

// 이어지면 상세를 다시 부른다 — 이 줄이 「BOM Case #…」로 바뀐다.
watch(
  () => build.value?.state,
  (state, before) => {
    if (state === 'linked' && before !== undefined && before !== 'linked') refresh();
  },
);

async function run(): Promise<void> {
  if (start.isPending.value || running.value) return;
  error.value = '';
  try {
    await start.mutateAsync(props.orderRowId);
  } catch (e) {
    error.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '시작하지 못했습니다.';
  }
}
</script>

<template>
  <template v-if="build !== null && build.state !== 'linked' && (build.state !== 'unavailable' || build.message !== null)">
    <span
      v-if="error !== '' || note !== ''"
      class="order-last basis-full"
      :class="error !== '' || build.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'"
      :role="error !== '' || build.state === 'failed' ? 'alert' : 'status'"
      data-testid="smt-bom-build-note"
    >
      {{ error !== '' ? error : note }}
    </span>
    <Button
      v-if="build.state !== 'unavailable'"
      variant="outline"
      size="xs"
      :disabled="running || start.isPending.value"
      data-testid="smt-bom-build"
      @click="void run()"
    >
      <Spinner v-if="running || start.isPending.value" />
      {{ running ? '만드는 중' : build.state === 'failed' ? '다시 만들기' : 'BOM 견적 만들기' }}
    </Button>
  </template>
</template>
