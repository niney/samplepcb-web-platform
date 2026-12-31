<script setup lang="ts">
import { computed } from 'vue';
import { useBomPoDraft, type BomPoDraftProps } from '@/admin/useBomPoDraft';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Checkbox } from '@/next/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/next/components/ui/dialog';
import { Empty, EmptyDescription } from '@/next/components/ui/empty';
import { Field, FieldContent, FieldLabel, FieldTitle } from '@/next/components/ui/field';
import { Input } from '@/next/components/ui/input';
import DialogScrollBody from '@/next/components/common/DialogScrollBody.vue';
import PoGapList from './po/PoGapList.vue';

const props = defineProps<BomPoDraftProps>();
const emit = defineEmits<{ close: [] }>();
const { groups, isSelectable, selected, memo, error, create, toggle, submit } = useBomPoDraft(props, () => {
  emit('close');
});
const coverage = computed(() => props.plan?.coverage);
const gapCount = computed(() => (coverage.value?.gaps ?? []).reduce((sum, gap) => sum + gap.items.length, 0));

const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};

const fmt = (v: number): string => v.toLocaleString('ko-KR');
const groupId = (partnerId: number): string => `next-po-create-${String(partnerId)}`;
</script>

<template>
  <Dialog :open="open" @update:open="onOpenChange">
    <DialogContent class="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>발주서 생성</DialogTitle>
        <DialogDescription>
          협력사 회신 선정 행과 공급사 구매 조건 선정 행을 조직별로 발주합니다 — 발주서는 생성 시점 스냅샷으로
          박제(금액 VAT 별도). 협력사는 메일 알림, mouser·digikey 는 발행 즉시 카트 담기/리스트 생성이 자동
          실행됩니다(실결제는 공급사 사이트에서).
        </DialogDescription>
      </DialogHeader>

      <DialogScrollBody>
        <div class="flex flex-col gap-2">
          <Empty v-if="groups.length === 0">
            <EmptyDescription>
              발주 가능한 선정 구매조건이 없습니다 — 협력사 회신 또는 공급사 구매조건을 선정하면 발주 대상이 됩니다.
            </EmptyDescription>
          </Empty>
          <FieldLabel v-for="group in groups" :key="group.partnerId" :for="groupId(group.partnerId)">
            <Field
              orientation="horizontal"
              :data-disabled="isSelectable(group) ? undefined : 'true'"
              :data-testid="`bom-po-group-${String(group.partnerId)}`"
            >
              <Checkbox
                :id="groupId(group.partnerId)"
                :model-value="selected.has(group.partnerId)"
                :disabled="!isSelectable(group)"
                @update:model-value="toggle(group.partnerId)"
              />
              <FieldContent>
                <FieldTitle class="w-full">
                  <span class="flex w-full flex-wrap items-center gap-2">
                    <span>{{ group.partnerName }}</span>
                    <Badge v-if="group.kind === 'supplier-auto'" variant="info">발행 시 자동 실행</Badge>
                    <Badge v-else-if="group.kind === 'supplier-manual'" variant="secondary">수동 진행</Badge>
                    <Badge v-if="group.alreadyIssued" variant="secondary">발행됨</Badge>
                    <Badge v-else-if="group.unreviewed.length > 0" variant="warning">확인 남음 {{ group.unreviewed.length }}건</Badge>
                    <span class="text-muted-foreground ml-auto text-xs font-normal">
                      {{ group.lines.length }}개 품목 · <b class="text-foreground tabular-nums">{{ fmt(group.total) }}원</b> (VAT 별도)
                    </span>
                  </span>
                </FieldTitle>
                <ul class="text-muted-foreground flex w-full flex-col gap-0.5 text-xs">
                  <li v-for="line in group.lines" :key="line.quoteItemId" class="flex justify-between gap-2">
                    <span class="flex min-w-0 items-center gap-1">
                      <span class="break-words">{{ [line.mpn, line.manufacturerName, line.packaging, line.supplierSku].filter(Boolean).join(' · ') }}</span>
                      <Badge v-if="line.noSku === true" variant="warning" title="SKU 가 없어 자동 실행에서 제외됩니다">SKU 없음</Badge>
                    </span>
                    <span class="whitespace-nowrap tabular-nums">
                      {{ fmt(line.qty) }} × {{ fmt(line.unitPrice) }} = {{ fmt(line.lineTotal) }}원
                      <span
                        v-if="line.payText !== undefined"
                        class="text-warning ml-1 font-semibold"
                        title="협력사에게는 이 금액을 지급합니다. 원화 값은 추정이며, 발주 장부에는 발행 시점의 실제 환율이 적힙니다."
                      >
                        ({{ line.payText }} 지급)
                      </span>
                    </span>
                  </li>
                </ul>
                <p v-if="!group.alreadyIssued && group.unreviewed.length > 0" class="text-warning text-xs" data-testid="bom-po-held">
                  담당자 확인이 남은 품목 — {{ group.unreviewed.join(', ') }}. 「관리자 품목 확인」에서 확인하면 발주할 수 있습니다.
                </p>
              </FieldContent>
            </Field>
          </FieldLabel>

          <Alert v-if="coverage && gapCount > 0" variant="warning" size="sm">
            <AlertDescription>
              <PoGapList :coverage="coverage" />
            </AlertDescription>
          </Alert>

          <Field class="mt-1">
            <FieldLabel for="next-po-create-memo">발주 메모(협력사에게 표시 — 선택)</FieldLabel>
            <Input id="next-po-create-memo" v-model="memo" type="text" maxlength="2000" placeholder="예: 납기 준수 부탁드립니다" />
          </Field>

          <Alert v-if="error !== ''" variant="destructive" size="sm">
            <AlertDescription>{{ error }}</AlertDescription>
          </Alert>
        </div>
      </DialogScrollBody>

      <DialogFooter>
        <Button variant="outline" @click="emit('close')">취소</Button>
        <Button :disabled="create.isPending.value || groups.length === 0 || selected.size === 0" @click="submit">
          발주서 발행 ({{ selected.size }}곳)
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
