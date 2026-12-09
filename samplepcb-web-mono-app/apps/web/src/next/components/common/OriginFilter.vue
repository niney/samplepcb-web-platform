<script setup lang="ts">
import { ADMIN_CASE_ORIGIN_LABELS, type AdminCaseOrigin } from '@sp/api-contract';
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Button } from '@/next/components/ui/button';
import { ButtonGroup } from '@/next/components/ui/button-group';
import { queryOrigin, useAdminOrigin } from '@/next/lib/admin-origin';

// 목록의 출처 고르기(docs/SMARTSMT_INTEGRATION.md §13.9) — PCB · 스마트 BOM 메뉴의 목록에는 그 트랙에서 바로 시작한 건과
// SMT 의뢰의 파트가 함께 보인다. 이 단추로 한쪽만 본다. 고른 값은 주소의 ?origin= 에 두고(새로고침 · 링크 공유), 목록 훅이
// 그것을 읽어 요청에 붙인다(useListOrigin). SMT 메뉴의 탭 안에서는 늘 SMT 건만이라 단추를 그리지 않는다.
// 고르면 change 를 알린다 — 화면이 쪽을 1로 돌린다(좁힌 목록에 없는 쪽에 머물지 않게).
//
// variant="adm" — 피그마 Samplepcb_Admin 「02-1 BOM_진행현황」(2026-12-10): 36px 테두리 상자 안에 글자 칸 셋, 고른 칸만
// 옅은 파랑(ButtonGroup·Button 의 adm-filter).
// directLabel — 그 메뉴에서 '바로 시작한 건'을 부르는 이름(BOM 메뉴는 'BOM', 기본은 '일반').
const props = withDefaults(defineProps<{ variant?: 'default' | 'adm'; directLabel?: string }>(), {
  variant: 'default',
  directLabel: '',
});
const emit = defineEmits<{ change: [] }>();

const route = useRoute();
const router = useRouter();
const embedded = useAdminOrigin() !== null;
const current = computed<AdminCaseOrigin>(() => queryOrigin(route.query.origin) ?? 'all');
const OPTIONS: readonly AdminCaseOrigin[] = ['all', 'direct', 'smt'];
const labelOf = (option: AdminCaseOrigin): string =>
  option === 'direct' && props.directLabel !== '' ? props.directLabel : ADMIN_CASE_ORIGIN_LABELS[option];

// 주소가 바뀐 뒤에 알린다 — 화면이 쪽을 돌리며 주소를 다시 쓰는데, 먼저 알리면 그 쓰기가 옛 주소로 이 값을 덮는다.
const pick = async (value: AdminCaseOrigin): Promise<void> => {
  if (value === current.value) return;
  await router.replace({ query: { ...route.query, origin: value === 'all' ? undefined : value } });
  emit('change');
};
</script>

<template>
  <ButtonGroup v-if="!embedded && variant === 'adm'" variant="adm-filter" data-testid="origin-filter" aria-label="출처">
    <Button
      v-for="option in OPTIONS"
      :key="option"
      type="button"
      variant="adm-filter"
      size="adm-filter"
      :aria-pressed="current === option"
      :data-testid="`origin-filter-${option}`"
      @click="void pick(option)"
    >
      {{ labelOf(option) }}
    </Button>
  </ButtonGroup>
  <ButtonGroup v-else-if="!embedded" data-testid="origin-filter" aria-label="출처">
    <Button
      v-for="option in OPTIONS"
      :key="option"
      type="button"
      size="sm"
      :variant="current === option ? 'secondary' : 'outline'"
      :aria-pressed="current === option"
      :data-testid="`origin-filter-${option}`"
      @click="void pick(option)"
    >
      {{ labelOf(option) }}
    </Button>
  </ButtonGroup>
</template>
