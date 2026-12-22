<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { TriangleAlertIcon } from '@lucide/vue';
import { Alert, AlertTitle } from '@/next/components/ui/alert';
import { SMT_INSPECTION_HELD, SMT_INSPECTION_NOTE_MAX } from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { usePcbShipCustomerOrder } from '@/admin/useAdminPcbOrders';
import {
  SELECTABLE_DELIVERY_METHODS,
  isParcelDeliveryMethod,
  nowLocalDateTime,
  toG5DateTime,
  type DeliveryMethodType,
} from '@/admin/useAdminOrders';
import { confirmDialog } from '@/next/lib/dialog';
import { Button } from '@/next/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/next/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/next/components/ui/field';
import { Input } from '@/next/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/next/components/ui/native-select';
import { Textarea } from '@/next/components/ui/textarea';

// 고객 배송 처리(P4.6) — 입고확인 끝난 PCB 주문을 고객에게 발송한다. 옛 PcbCustomerShipModal 과
// props·emits 가 같다(선적·배송 워크큐와 Case 상세가 함께 쓴다).
// 방법+운송장 → 코어 force-status '배송'(운송장 반영+재고 앵커, 조작 경로 단일). 비택배(퀵/방문
// 수령/직배송)는 송장 없이 처리하고 서버가 od_delivery_company 에 방법명을 기록한다.
// SMT 검사 판정이 「보류」 · 「부적합」인 주문은 사유를 적어야 보낸다(docs/SMARTSMT_INTEGRATION.md §26) — SMT 화면은 미리 알려 주고(held),
// 그 밖의 화면에서는 서버가 거절하면(SMT_INSPECTION_HELD) 그때 사유를 묻는다.

const METHOD_LABELS: Record<string, string> = {
  parcel: '택배',
  quick_cod: '퀵서비스(착불)',
  pickup: '방문수령',
  direct: '직배송',
};

const props = defineProps<{
  /** null 이면 닫힘. 열 때마다 입력을 초기화한다. */
  odId: string | null;
  /** 입고확인이 끝나지 않은 발주가 남았는지 — 경고 + 제출 시 확인. */
  incompleteReceipt: boolean;
  /**
   * 누구 것인지 — 주문번호만으로는 확인이 안 된다. 묶음 발송이면 회원이 다른 두 주문을 연달아
   * 처리하게 되므로(여정 9호), 송장을 붙이기 전에 사람이 읽을 이름이 화면에 있어야 오배송이 안 난다.
   */
  customerLabel?: string;
  projectName?: string;
  /** 「적합」이 아닌 SMT 검사 판정('BOM 자재 검사성적서 보류') — 있으면 사유를 적어야 보낸다. */
  held?: string;
}>();
const emit = defineEmits<{ close: [] }>();

const shipMut = usePcbShipCustomerOrder();
const method = ref<DeliveryMethodType>('parcel');
const company = ref('');
const invoiceNo = ref('');
const invoiceTime = ref('');
const error = ref('');
const heldNote = ref('');
/** 서버가 물어 온 판정 — 화면이 미리 알지 못한 주문(다른 메뉴에서 열었거나 그사이 판정이 바뀌었다). */
const askedHeld = ref('');
const heldText = computed(() => (askedHeld.value !== '' ? askedHeld.value : (props.held ?? '') === '' ? '' : `검사 판정이 「적합」이 아닙니다 — ${props.held ?? ''}`));

const isParcel = computed(() => isParcelDeliveryMethod(method.value));

watch(
  () => props.odId,
  (odId) => {
    if (odId === null) return;
    method.value = 'parcel';
    company.value = '';
    invoiceNo.value = '';
    invoiceTime.value = nowLocalDateTime();
    error.value = '';
    heldNote.value = '';
    askedHeld.value = '';
  },
  { immediate: true },
);

const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};

// NativeSelect 의 update 이벤트 타입이 비어 있어(업스트림) 브라우저 change 이벤트로 값을 받는다.
const onMethodChange = (event: Event): void => {
  const value = event.target instanceof HTMLSelectElement ? event.target.value : '';
  const match = SELECTABLE_DELIVERY_METHODS.find((m) => m === value);
  if (match !== undefined) method.value = match;
};

async function submit(): Promise<void> {
  if (props.odId === null) return;
  error.value = '';
  if (isParcel.value && (company.value.trim() === '' || invoiceNo.value.trim() === '')) {
    error.value = '택배사와 송장번호를 입력해 주세요.';
    return;
  }
  if (heldText.value !== '' && heldNote.value.trim() === '') {
    error.value = '그대로 배송하는 사유를 적어 주세요.';
    return;
  }
  if (
    props.incompleteReceipt &&
    !(await confirmDialog('아직 입고 확인되지 않은 발주가 있습니다. 그래도 배송 처리할까요?'))
  ) {
    return;
  }
  try {
    await shipMut.mutateAsync({
      odId: props.odId,
      delivery: {
        method: method.value,
        deliveryCompany: isParcel.value ? company.value.trim() : '',
        invoiceNo: isParcel.value ? invoiceNo.value.trim() : '',
        invoiceTime: toG5DateTime(invoiceTime.value),
      },
      ...(heldText.value === '' ? {} : { inspectionNote: heldNote.value.trim() }),
    });
    emit('close');
  } catch (e) {
    if (e instanceof ApiRequestError && e.payload?.error === SMT_INSPECTION_HELD) {
      askedHeld.value = e.message;
      return;
    }
    error.value = e instanceof ApiRequestError ? e.message : '배송 처리에 실패했습니다.';
  }
}
</script>

<template>
  <Dialog :open="odId !== null" @update:open="onOpenChange">
    <DialogContent v-if="odId !== null">
      <DialogHeader>
        <DialogTitle>
          배송 처리<template v-if="customerLabel !== undefined && customerLabel !== ''"> — {{ customerLabel }}</template>
        </DialogTitle>
        <DialogDescription>
          <span class="font-mono">{{ odId }}</span>
          <template v-if="projectName !== undefined && projectName !== ''"> · {{ projectName }}</template>
        </DialogDescription>
      </DialogHeader>

      <Alert v-if="incompleteReceipt" variant="warning" size="sm">
        <TriangleAlertIcon />
        <AlertTitle>입고 확인이 끝나지 않은 발주가 있습니다 — 검수 후 발송을 권장합니다.</AlertTitle>
      </Alert>

      <Alert v-if="heldText !== ''" variant="warning" size="sm" data-testid="ship-held">
        <TriangleAlertIcon />
        <AlertTitle>{{ heldText }}</AlertTitle>
      </Alert>

      <form class="grid gap-4" @submit.prevent="submit">
        <Field v-if="heldText !== ''">
          <FieldLabel for="pcb-ship-held-note">그대로 배송하는 사유</FieldLabel>
          <Textarea id="pcb-ship-held-note" v-model="heldNote" :maxlength="SMT_INSPECTION_NOTE_MAX" placeholder="예: 고객이 부족 수량을 확인하고 출고에 동의함(12/22 통화)" data-testid="ship-held-note" />
          <FieldDescription>누가 언제 적었는지와 함께 생산 이력에 남습니다.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel for="pcb-ship-method">배송방법</FieldLabel>
          <NativeSelect id="pcb-ship-method" :model-value="method" @change="onMethodChange">
            <NativeSelectOption v-for="m in SELECTABLE_DELIVERY_METHODS" :key="m" :value="m">
              {{ METHOD_LABELS[m] }}
            </NativeSelectOption>
          </NativeSelect>
        </Field>
        <template v-if="isParcel">
          <Field>
            <FieldLabel for="pcb-ship-company">택배사</FieldLabel>
            <Input id="pcb-ship-company" v-model="company" type="text" maxlength="50" placeholder="예: CJ대한통운" />
          </Field>
          <Field>
            <FieldLabel for="pcb-ship-invoice">송장번호</FieldLabel>
            <Input id="pcb-ship-invoice" v-model="invoiceNo" type="text" maxlength="100" />
          </Field>
        </template>
        <Field>
          <FieldLabel for="pcb-ship-time">발송일시</FieldLabel>
          <Input id="pcb-ship-time" v-model="invoiceTime" type="datetime-local" />
          <FieldDescription v-if="!isParcel">
            택배 외 방법은 송장 없이 처리되며, 배송 정보에는 방법명이 기록됩니다.
          </FieldDescription>
        </Field>
        <p class="text-muted-foreground text-xs">
          알림 메일은 발송되지 않습니다 — 배송 안내가 필요하면
          <RouterLink :to="{ name: 'admin-orders' }" target="_blank" class="text-primary font-medium hover:underline">
            통합 주문내역
          </RouterLink>
          에서 이 주문번호로 찾아 발송해 주세요.
        </p>
        <p v-if="error !== ''" class="text-destructive text-sm font-medium" role="alert">{{ error }}</p>
      </form>

      <DialogFooter>
        <Button variant="outline" @click="emit('close')">취소</Button>
        <Button :disabled="shipMut.isPending.value" @click="submit">배송 처리</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
