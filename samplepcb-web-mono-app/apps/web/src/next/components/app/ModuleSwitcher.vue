<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { nextModuleLinks, resolveNextModuleKey, type NextMenuContext } from '@/next/admin-menu';

// 상단 업무 영역 전환(Module Switcher) — 통합·PCB·BOM·SMT·개발·마켓. 리뉴얼된 모듈은 리뉴얼 화면으로, 나머지(마켓)는
// 아직 옛 화면 홈으로 이동한다. 활성 모듈은 지금 라우트에서 파생한다.
// 모양은 피그마 Samplepcb_Admin 머리(2026-12-06): 글자 탭 16px(Noto Sans KR) · 간격 20px, 활성은 검은 글자 + 글자보다
// 좌우 5px 넓은 3px 검은 밑줄이 머리 밑줄 위에 겹친다. 시안처럼 그 5px 은 활성 탭에만 있다(글자 탭은 여백 없이 20px 간격,
// 활성 탭만 좌우 5px 틀 — 모듈을 옮기면 탭 자리가 5px 씩 움직이는 것도 시안 그대로). 시안에 없는 '마켓'도 실제 모듈이라 남긴다.
const props = defineProps<{ ctx: NextMenuContext }>();

const route = useRoute();
const activeModule = computed(() => resolveNextModuleKey(typeof route.name === 'string' ? route.name : ''));
const modules = computed(() => nextModuleLinks(props.ctx));
</script>

<template>
  <nav class="-mb-px flex min-w-0 items-stretch gap-5 overflow-x-auto" aria-label="업무 모듈">
    <RouterLink
      v-for="mod in modules"
      :key="mod.key"
      :to="mod.to"
      class="font-noto relative flex shrink-0 flex-col items-center pt-5.25 pb-3 text-base leading-6 whitespace-nowrap transition-colors"
      :class="
        mod.key === activeModule ? 'text-adm-strong px-1.25 font-medium' : 'text-adm-ink-2 hover:text-adm-strong font-normal'
      "
      :aria-current="mod.key === activeModule ? 'page' : undefined"
    >
      {{ $t(mod.labelKey) }}
      <span v-if="mod.key === activeModule" class="bg-adm-strong absolute inset-x-0 bottom-0 h-[3px]" aria-hidden="true" />
    </RouterLink>
  </nav>
</template>
