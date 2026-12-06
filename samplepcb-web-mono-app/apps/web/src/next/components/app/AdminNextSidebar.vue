<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute } from 'vue-router';
import { History } from '@lucide/vue';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/next/components/ui/sidebar';
import {
  effectiveMenuRouteName,
  isNextMenuActive,
  nextModuleOf,
  type NextMenuContext,
  type NextMenuItem,
} from '@/next/admin-menu';
import AdminLogo from './AdminLogo.vue';
import { useNextMenuBadges } from './useNextMenuBadges';

// 좌측 사이드바 — 피그마 Samplepcb_Admin 셸(2026-12-06 재편): 폭 240 · 바탕 #f9fafc · 로고 → 모듈 이름(작은 회색) →
// 메뉴(한 줄 40px · 줄 사이 4px · 아이콘 20px · 글자 13px). 활성 메뉴는 흰 바탕 + 옅은 그림자 + 파란 글자·아이콘,
// 배지는 알약 없이 숫자만 오른쪽에. 데스크톱은 아이콘 폭으로 접히고(Ctrl/⌘+B — 프로필 메뉴에도 있다), 모바일(<768px)은
// 시트로 열린다. 메뉴는 지금 라우트의 모듈(next/admin-menu.ts 의 nextModules)을 그린다. 옛 화면으로 가는 메뉴(통합
// 견적관리)는 이름 뒤에 '이전 화면' 아이콘을 붙인다.
const props = defineProps<{ ctx: NextMenuContext }>();

const route = useRoute();
const { isMobile, setOpenMobile } = useSidebar();
const badges = useNextMenuBadges();

const effectiveRouteName = computed(() =>
  effectiveMenuRouteName(typeof route.name === 'string' ? route.name : '', route.query.from),
);
const activeModule = computed(() => nextModuleOf(typeof route.name === 'string' ? route.name : ''));
const mainItems = computed(() => activeModule.value.items.filter((item) => item.placement !== 'bottom'));
const bottomItems = computed(() => activeModule.value.items.filter((item) => item.placement === 'bottom'));

const badgeCount = (item: NextMenuItem): number =>
  item.badge === undefined ? 0 : badges.value[item.badge];

// 메뉴 한 줄의 모양은 SidebarMenuButton 의 variant·size 'adm'(ui/sidebar/index.ts), 모듈 이름은 SidebarGroupLabel 'adm'.
// 아이콘 색 — 기본 #5b6063, 활성 줄 안에서는 글자와 같은 파랑(아이콘은 글자색을 칠하는 마스크라 색만 바꾸면 된다).
// 크기는 ! — 아직 lucide 아이콘인 모듈(SVG)도 업스트림 [&>svg]:size-4 를 이기고 20px 로 맞춘다.
// 여백: 업스트림 머리·묶음·바닥은 사방 8px 을 갖는다 — 시안의 20px 은 안쪽 감싸개가 12px 을 더해 맞춘다.

// 모바일 시트는 이동하면 닫는다(옛 셸 mobileMenuOpen 과 같은 동작).
watch(
  () => route.fullPath,
  () => {
    if (isMobile.value) setOpenMobile(false);
  },
);
</script>

<template>
  <Sidebar collapsible="icon">
    <SidebarHeader class="group-data-[collapsible=icon]:hidden">
      <RouterLink to="/" class="mt-3.25 ml-3 w-fit" :title="$t('admin.title')">
        <AdminLogo />
      </RouterLink>
    </SidebarHeader>

    <SidebarContent>
      <SidebarGroup>
        <div class="px-3 group-data-[collapsible=icon]:px-0">
          <SidebarGroupLabel variant="adm" class="mt-6 mb-2">
            {{ $t(activeModule.labelKey) }}
          </SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem v-for="item in mainItems" :key="item.key">
                <SidebarMenuButton
                  as-child
                  variant="adm"
                  size="adm"
                  :is-active="isNextMenuActive(item, effectiveRouteName)"
                  :tooltip="$t(item.labelKey)"
                >
                  <RouterLink
                    :to="item.to(props.ctx)"
                    :title="item.legacy === true ? '아직 이전 디자인 화면입니다' : undefined"
                    :data-menu="item.key"
                    :data-badge="badgeCount(item)"
                  >
                    <component
                      :is="item.icon"
                      class="text-adm-nav-icon size-5! group-data-[collapsible=icon]:size-4! [[data-active=true]_&]:text-adm-nav-active"
                    />
                    <span>{{ $t(item.labelKey) }}</span>
                    <History v-if="item.legacy === true" class="text-muted-foreground" aria-label="이전 화면" />
                    <span
                      v-if="badgeCount(item) > 0"
                      class="text-adm-nav-ink ml-auto text-right font-semibold tabular-nums group-data-[collapsible=icon]:hidden"
                    >
                      {{ badgeCount(item) }}
                    </span>
                  </RouterLink>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </div>
      </SidebarGroup>
    </SidebarContent>

    <SidebarFooter v-if="bottomItems.length > 0">
      <div class="px-3 pb-3 group-data-[collapsible=icon]:p-0">
        <SidebarMenu>
          <SidebarMenuItem v-for="item in bottomItems" :key="item.key">
            <SidebarMenuButton
              as-child
              variant="adm"
              size="adm"
              :is-active="isNextMenuActive(item, effectiveRouteName)"
              :tooltip="$t(item.labelKey)"
            >
              <RouterLink :to="item.to(props.ctx)">
                <component
                  :is="item.icon"
                  class="text-adm-nav-icon size-5! group-data-[collapsible=icon]:size-4! [[data-active=true]_&]:text-adm-nav-active"
                />
                <span>{{ $t(item.labelKey) }}</span>
              </RouterLink>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </div>
    </SidebarFooter>
    <SidebarRail />
  </Sidebar>
</template>
