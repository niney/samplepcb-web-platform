<script setup lang="ts">
import { ExternalLinkIcon } from '@lucide/vue';
import { SITE_SCREENS } from '@sp/api-contract';
import type { SiteScreenKeyType } from '@sp/api-contract';
import { Button } from '@/next/components/ui/button';
import { Switch } from '@/next/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';

// 게시판이 아닌 그누보드 · 영카트 기본 화면 — 쓰는지만 정한다.
defineProps<{ screens: { key: SiteScreenKeyType; enabled: boolean }[]; loading: boolean; busy: string | null }>();
const emit = defineEmits<{ toggle: [key: SiteScreenKeyType, enabled: boolean] }>();
</script>

<template>
  <TableCard>
    <Table class="min-w-3xl">
      <TableHeader>
        <TableRow>
          <TableHead>화면</TableHead>
          <TableHead>구분</TableHead>
          <TableHead>설명</TableHead>
          <TableHead>사용</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="screen in screens" :key="screen.key">
          <TableCell>
            <p class="font-medium whitespace-nowrap">{{ SITE_SCREENS[screen.key].name }}</p>
            <p class="text-muted-foreground text-xs">{{ SITE_SCREENS[screen.key].path }}</p>
          </TableCell>
          <TableCell class="text-muted-foreground whitespace-nowrap">{{ SITE_SCREENS[screen.key].group }}</TableCell>
          <TableCell class="whitespace-normal">{{ SITE_SCREENS[screen.key].note }}</TableCell>
          <TableCell>
            <span class="flex items-center gap-2">
              <Switch
                :model-value="screen.enabled"
                :disabled="busy === screen.key"
                :aria-label="`${SITE_SCREENS[screen.key].name} 사용`"
                @update:model-value="emit('toggle', screen.key, $event)"
              />
              <span class="text-xs whitespace-nowrap" :class="screen.enabled ? 'text-muted-foreground' : 'text-destructive font-medium'">
                {{ screen.enabled ? '사용' : '사용 안 함' }}
              </span>
            </span>
          </TableCell>
          <TableCell class="text-right">
            <Button variant="ghost" size="sm" as-child>
              <a :href="SITE_SCREENS[screen.key].path" target="_blank" rel="noopener">
                보기
                <ExternalLinkIcon />
              </a>
            </Button>
          </TableCell>
        </TableRow>
        <TableEmptyRow v-if="screens.length === 0" :colspan="5" :loading="loading" text="화면이 없습니다." />
      </TableBody>
    </Table>
  </TableCard>
</template>
