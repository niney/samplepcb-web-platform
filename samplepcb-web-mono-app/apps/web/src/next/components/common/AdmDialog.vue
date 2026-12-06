<script setup lang="ts">
import icClose from '@/assets/admin/dialog/ic-close.svg';
import { Button } from '@/next/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/next/components/ui/dialog';

// 관리자 팝업 틀 — 피그마 Samplepcb_Admin 「02-5-1 PCB_PCB송금 상세」(2026-12-06)의 송금 원장 팝업에서 뽑았다.
//   머리 50px 줄(제목 16px 굵게 · 오른쪽 #actions · 닫기 ✕, 아래 회색 1px 선) → 본문(좌우 20 · 위 16 · 아래 20, 길면 본문만 스크롤).
//   너비는 시안 850px 이 기본 — 화면이 좁으면 키트가 좌우 1rem 을 남기고 줄인다. 가림막은 옅게(검정 10%).
// 아래 닫기 단추 줄은 없다(시안) — 닫기는 ✕ · Esc · 바깥 클릭. 닫힘을 막아야 하면 호출부가 open 을 쥔다.
// 열리면 첫 단추(✕)가 아니라 initialFocus 로 준 입력칸에 커서를 둔다 — ✕ 에 포커스 테두리가 뜨고, 바로 칠 칸이 따로 있어서.
const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    /** 화면 낭독기용 설명 — 보이지 않는다(시안 머리 줄엔 제목만). */
    description?: string;
    /** 열릴 때 커서를 둘 요소의 id. 없으면 키트 기본(첫 포커스 가능 요소). */
    initialFocus?: string;
  }>(),
  { description: '', initialFocus: '' },
);
const emit = defineEmits<{ 'update:open': [open: boolean] }>();

const onOpenAutoFocus = (event: Event): void => {
  if (props.initialFocus === '') return;
  const target = document.getElementById(props.initialFocus);
  if (target === null) return;
  event.preventDefault();
  target.focus();
};
</script>

<template>
  <Dialog :open="props.open" @update:open="emit('update:open', $event)">
    <DialogContent variant="adm" :show-close-button="false" class="sm:max-w-212.5" @open-auto-focus="onOpenAutoFocus">
      <header class="border-adm-line-strong flex h-12.5 shrink-0 items-center justify-between gap-4 border-b px-5">
        <div class="flex min-w-0 items-center gap-4">
          <DialogTitle variant="adm">{{ props.title }}</DialogTitle>
          <slot name="title-extra" />
        </div>
        <div class="flex shrink-0 items-center gap-5">
          <slot name="actions" />
          <DialogClose as-child>
            <Button variant="adm-text" size="adm-icon" aria-label="닫기">
              <img :src="icClose" alt="">
            </Button>
          </DialogClose>
        </div>
      </header>
      <DialogDescription v-if="props.description !== ''" class="sr-only">{{ props.description }}</DialogDescription>
      <div class="min-h-0 overflow-y-auto px-5 pt-4 pb-5">
        <slot />
      </div>
    </DialogContent>
  </Dialog>
</template>
