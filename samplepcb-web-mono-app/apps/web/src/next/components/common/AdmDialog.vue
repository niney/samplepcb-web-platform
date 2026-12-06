<script setup lang="ts">
import icClose from '@/assets/admin/dialog/ic-close.svg';
import { Button } from '@/next/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/next/components/ui/dialog';

// 관리자 팝업 틀 — 피그마 Samplepcb_Admin 「02-5-1 PCB_PCB송금 상세」(2026-12-06)의 송금 원장 팝업에서 뽑았다.
//   머리 50px 줄(제목 16px 굵게 · 오른쪽 닫기 ✕, 아래 회색 1px 선) → 본문(좌우 20 · 위 16 · 아래 20, 길면 본문만 스크롤).
//   너비는 시안 850px 이 기본 — 화면이 좁으면 키트가 좌우 1rem 을 남기고 줄인다. 가림막은 옅게(검정 10%).
// 아래 닫기 단추 줄은 없다(시안) — 닫기는 ✕ · Esc · 바깥 클릭. 닫힘을 막아야 하면 호출부가 open 을 쥔다.
const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    /** 화면 낭독기용 설명 — 보이지 않는다(시안 머리 줄엔 제목만). */
    description?: string;
  }>(),
  { description: '' },
);
const emit = defineEmits<{ 'update:open': [open: boolean] }>();
</script>

<template>
  <Dialog :open="props.open" @update:open="emit('update:open', $event)">
    <DialogContent variant="adm" :show-close-button="false" class="sm:max-w-212.5">
      <header class="border-adm-line-strong flex h-12.5 shrink-0 items-center justify-between gap-4 border-b px-5">
        <div class="flex min-w-0 items-center gap-4">
          <DialogTitle variant="adm">{{ props.title }}</DialogTitle>
          <slot name="title-extra" />
        </div>
        <DialogClose as-child>
          <Button variant="adm-text" size="adm-icon" aria-label="닫기">
            <img :src="icClose" alt="">
          </Button>
        </DialogClose>
      </header>
      <DialogDescription v-if="props.description !== ''" class="sr-only">{{ props.description }}</DialogDescription>
      <div class="min-h-0 overflow-y-auto px-5 pt-4 pb-5">
        <slot />
      </div>
    </DialogContent>
  </Dialog>
</template>
