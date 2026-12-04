<script setup lang="ts">
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogScrollContent,
  DialogTitle,
} from '@/next/components/ui/dialog';
import SmtPcbaCard from './SmtPcbaCard.vue';
import type { SmtPcbaView } from './smt-pcba';

// 「PCBA Details」 창 — smteyes Order 화면의 [PCBA Details] 단추가 여는 창과 같은 자리(docs/SMARTSMT_INTEGRATION.md §12.12 · §12.16).
// 내용은 카드(SmtPcbaCard) 그대로 — 상세 화면을 줄이려고 창으로 옮겼다. 부모가 v-if 로 마운트를 제어한다.
defineProps<{ pcba: SmtPcbaView; currency: string | null }>();
const emit = defineEmits<{ close: [] }>();

const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogScrollContent class="sm:max-w-4xl" data-testid="smt-pcba-dialog">
      <DialogHeader>
        <DialogTitle>PCBA Details</DialogTitle>
        <DialogDescription>주문 정보와 항목별 금액입니다 — 받은 견적서 값 그대로, 보기만 합니다.</DialogDescription>
      </DialogHeader>
      <SmtPcbaCard :pcba="pcba" :currency="currency" />
    </DialogScrollContent>
  </Dialog>
</template>
