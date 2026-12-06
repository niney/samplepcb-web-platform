<script setup lang="ts">
import { TableCell, TableEmpty, TableRow } from '@/next/components/ui/table';
import { Spinner } from '@/next/components/ui/spinner';
import AdmEmpty from './AdmEmpty.vue';

// 표가 비었을 때 한 줄 — 불러오는 중이면 스피너와 함께 '불러오는 중…', 아니면 빈 상태 문구.
// variant 'adm' — 피그마 Samplepcb_Admin 목록의 빈 칸(구름 그림 + 안내 글, AdmEmpty). 두 줄 안내는 기본 슬롯으로
// 넣는다(슬롯이 text 보다 우선). Table variant 'adm' 의 양끝 14px 안쪽 여백을 -mx 로 지워 줄 전체 폭을 채운다.
defineProps<{
  colspan: number;
  text: string;
  loading?: boolean;
  variant?: 'default' | 'adm';
}>();
</script>

<template>
  <TableRow v-if="variant === 'adm'">
    <TableCell :colspan="colspan">
      <AdmEmpty class="-mx-3.5">
        <span v-if="loading === true" class="inline-flex items-center gap-2"><Spinner />불러오는 중…</span>
        <slot v-else>{{ text }}</slot>
      </AdmEmpty>
    </TableCell>
  </TableRow>
  <TableEmpty v-else :colspan="colspan">
    <span class="text-muted-foreground inline-flex items-center gap-2 text-sm">
      <Spinner v-if="loading === true" />
      {{ loading === true ? '불러오는 중…' : text }}
    </span>
  </TableEmpty>
</template>
