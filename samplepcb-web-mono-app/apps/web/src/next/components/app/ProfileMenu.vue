<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { History, House, LogOut, Moon, PanelLeft, Sun } from '@lucide/vue';
import { useAuthStore } from '@sp/shared';
import myPageIcon from '@/assets/admin/ic-mypage.svg';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/next/components/ui/dropdown-menu';
import { useSidebar } from '@/next/components/ui/sidebar';
import { legacyNextRoute } from '@/next/admin-menu';
import { useTheme } from '@/bom/useTheme';
import { appPath, loginUrl, logoutUrl, memberInfoUrl, systemAdminUrl } from '@/lib/auth-urls';
import { usePartnerAccess } from '@/partner/usePartnerAccess';

// 프로필 메뉴 — 피그마 Samplepcb_Admin 머리 오른쪽의 사람 아이콘(24px) 하나가 연다(2026-12-06 셸 재편).
// 항목: 스마트 BOM · 파트너 포털(협력사 회원만) · 시스템 관리자(관리자만) · 회원정보 수정 · 로그아웃(옛 AppProfileMenu 와 같음)
// + 시안에 자리가 없어 머리에서 옮겨 온 화면 도구 — 이전 화면(같은 화면의 옛 디자인, 있을 때만) · 다크/라이트 모드 ·
// 사이트 홈 · 사이드바 접기(데스크톱, Ctrl/⌘+B 와 같음). 시안의 통합검색·알림 종은 기능이 생길 때 머리에 더한다.
const auth = useAuthStore();
const route = useRoute();
const { isPartner } = usePartnerAccess();
const { isDark, toggleTheme } = useTheme();
const { isMobile, state, toggleSidebar } = useSidebar();

const displayNick = computed(() => {
  const nick = auth.me?.mbNick.trim();
  if (nick !== undefined && nick !== '') return nick;
  return auth.me?.mbId ?? '회원';
});

// 전환기 비교용 '이전 화면' — 지금 보는 리뉴얼 화면을 같은 params·query 의 옛 화면으로 연다(없는 모듈은 null).
const legacyTo = computed(() =>
  typeof route.name === 'string' ? legacyNextRoute(route.name, route.params, route.query) : null,
);
const themeLabel = computed(() => (isDark.value ? '라이트 모드로 전환' : '다크 모드로 전환'));
const sidebarLabel = computed(() => (state.value === 'expanded' ? '사이드바 접기' : '사이드바 펼치기'));

function goLogin(): void {
  window.location.assign(loginUrl(appPath(route.fullPath)));
}

function goLogout(): void {
  window.location.assign(logoutUrl(appPath('/')));
}
</script>

<template>
  <DropdownMenu v-if="auth.isLoggedIn">
    <DropdownMenuTrigger as-child>
      <!-- 시안: 24px 사람 아이콘(#5b6063). 누르는 자리는 36px. -->
      <Button variant="ghost" size="icon-md" aria-label="프로필 메뉴 열기" :title="displayNick">
        <img :src="myPageIcon" alt="" class="size-6">
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" class="w-60">
      <DropdownMenuLabel>
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="truncate">{{ displayNick }}님</span>
          <span class="text-muted-foreground truncate text-xs">{{ auth.me?.mbId }}</span>
        </div>
        <Badge v-if="auth.me?.isAdmin" variant="info" class="mt-2">{{ $t('auth.admin') }}</Badge>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuItem v-if="legacyTo !== null" as-child>
          <RouterLink :to="legacyTo" title="같은 화면을 이전 디자인으로 엽니다">
            <History />
            이전 화면
          </RouterLink>
        </DropdownMenuItem>
        <DropdownMenuItem @select="toggleTheme">
          <Sun v-if="isDark" />
          <Moon v-else />
          {{ themeLabel }}
        </DropdownMenuItem>
        <DropdownMenuItem v-if="!isMobile" @select="toggleSidebar">
          <PanelLeft />
          {{ sidebarLabel }}
        </DropdownMenuItem>
        <DropdownMenuItem as-child>
          <a href="/">
            <House />
            {{ $t('common.siteHome') }}
          </a>
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuItem as-child>
          <RouterLink :to="{ name: 'bom' }">{{ $t('nav.smartBom') }}</RouterLink>
        </DropdownMenuItem>
        <DropdownMenuItem v-if="isPartner" as-child>
          <RouterLink :to="{ name: 'partner' }">{{ $t('nav.partnerPortal') }}</RouterLink>
        </DropdownMenuItem>
        <DropdownMenuItem v-if="auth.me?.isAdmin" as-child>
          <a :href="systemAdminUrl()">{{ $t('auth.systemAdmin') }}</a>
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem as-child>
        <a :href="memberInfoUrl()">{{ $t('auth.account') }}</a>
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" @select="goLogout">
        <LogOut />
        {{ $t('auth.logout') }}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
  <Button v-else variant="ghost" size="md" @click="goLogin">{{ $t('auth.login') }}</Button>
</template>
