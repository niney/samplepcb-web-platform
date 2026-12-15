<script setup lang="ts">
import { Button } from '@/next/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/next/components/ui/dialog';
import { Field, FieldLabel } from '@/next/components/ui/field';
import { Input } from '@/next/components/ui/input';
import { usePcbCaseContext } from '../usePcbCase';

// 확정가 등록 — 부가세 포함가 역산 체계(고객 결제액의 기준).
// SMT 의뢰의 메탈마스크(§19)는 공급가를 받는다 — 고객이 내는 값이 아니라 SMT 견적의 줄에 들어가는 값이다.
const { priceModalOpen, priceInput, confirmPrice, submitPrice, smtMask } = usePcbCaseContext();

const onOpenChange = (open: boolean): void => {
  if (!open) priceModalOpen.value = false;
};
</script>

<template>
  <Dialog :open="priceModalOpen" @update:open="onOpenChange">
    <DialogContent class="sm:max-w-sm">
      <DialogHeader>
        <DialogTitle>{{ smtMask ? '공급가 등록' : '확정가 등록' }}</DialogTitle>
        <DialogDescription v-if="smtMask">
          부가세를 뺀 값입니다 — SMT 견적의 메탈마스크 제작 금액이 이 값으로 바뀌고, 간접비·이윤·부가세는 SMT 견적에서 따로 붙습니다.
          이미 고객에게 보낸 견적은 다시 보낼 때 바뀝니다.
        </DialogDescription>
        <DialogDescription v-else>부가세 포함가 역산 체계 — 고객 결제액의 기준이 됩니다.</DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel for="pcb-final-price">{{ smtMask ? '공급가 (VAT 별도, ₩)' : '확정가 (VAT 포함, ₩)' }}</FieldLabel>
        <Input id="pcb-final-price" v-model="priceInput" type="text" inputmode="numeric" />
      </Field>
      <DialogFooter>
        <Button variant="outline" @click="priceModalOpen = false">취소</Button>
        <Button :disabled="confirmPrice.isPending.value" @click="void submitPrice()">등록</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
