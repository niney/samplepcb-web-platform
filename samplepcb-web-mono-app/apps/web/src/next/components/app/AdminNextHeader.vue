<script setup lang="ts">
import type { NextMenuContext } from '@/next/admin-menu';
import { SidebarTrigger } from '@/next/components/ui/sidebar';
import ModuleSwitcher from './ModuleSwitcher.vue';
import ProfileMenu from './ProfileMenu.vue';

// 상단 머리 — 피그마 Samplepcb_Admin 셸(2026-12-06 재편): 사이드바에서 24px 띄운 곳부터 화면 오른쪽 끝까지 밑줄(#e5e8ee)
// 한 줄, 그 위에 모듈 글자 탭(왼쪽) · 프로필 아이콘(오른쪽 24px 여백). 높이 57px(탭 위 21 + 글자 24 + 밑줄까지 12).
// 시안의 통합검색 · 알림 종은 기능이 없어 아직 그리지 않는다. 다크 모드 · 이전 화면 · 사이트 홈 · 사이드바 접기는 프로필 메뉴 안에 있다.
// 모바일(<768px)은 사이드바가 시트라 여는 단추가 있어야 한다 — 그 폭에서만 왼쪽에 보인다.
defineProps<{ ctx: NextMenuContext }>();
</script>

<template>
  <!-- 바탕은 머리 전체(밑줄 왼쪽 여백 포함) — 스크롤된 본문이 여백 틈으로 비치지 않게. -->
  <header class="bg-background sticky top-0 z-10 shrink-0 pl-4 md:pl-6">
    <div class="border-sidebar-border flex h-[57px] items-stretch gap-2 border-b pr-2.5 md:pr-4.5">
      <SidebarTrigger class="self-center md:hidden" />
      <ModuleSwitcher :ctx="ctx" />
      <div class="ml-auto flex shrink-0 items-center">
        <ProfileMenu />
      </div>
    </div>
  </header>
</template>
