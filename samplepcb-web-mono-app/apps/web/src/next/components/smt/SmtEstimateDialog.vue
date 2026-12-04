<script setup lang="ts">
import { computed, ref } from 'vue';
import { PrinterIcon } from '@lucide/vue';
import type { AdminCaseCustomerType, AdminEstimateCompanyType, AdminSmtReviewType } from '@sp/api-contract';
// 인쇄 격리는 인쇄 문서라 옛 것을 그대로 쓴다(docs/ADMIN_NEXT_UI.md 허용 예외).
import { usePrintIsolation } from '@/lib/usePrintIsolation';
import { Button } from '@/next/components/ui/button';
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogScrollContent,
  DialogTitle,
} from '@/next/components/ui/dialog';
import SmtEstimateDoc from './print/SmtEstimateDoc.vue';
import { readSmtEstimate, SMT_ESTIMATE_TITLES, type SmtEstimateKind } from './smt-estimate';

// 「예상 견적」 창 — smteyes [예상 견적] 창(견적 미리보기)과 같은 동작(docs/SMARTSMT_INTEGRATION.md §12.16, 실측 2026-12-04):
// 통합 견적서가 먼저 보이고, 표의 「별첨」을 누르면 그 세부 견적서(PCB · BOM · 메탈마스크 · SMT)로 바뀌며 둘째 단추가 그 이름으로 켜진다.
// [통합 견적서]로 돌아오고, [이 견적서 인쇄]는 지금 보이는 한 장을 인쇄한다. 견적서는 보기만 한다(금액 수정 · 확정은 지금 없다 — §9).
// 부모가 v-if 로 마운트를 제어해 인쇄 규칙의 주입 · 제거가 이 대화상자의 수명과 맞는다(SmtReportDialog 와 같은 구조).
const props = defineProps<{
  envelope: Readonly<Record<string, unknown>>;
  recipient: AdminCaseCustomerType | null;
  supplier: AdminEstimateCompanyType | null;
  ownerName: string | null;
  review: AdminSmtReviewType | null;
}>();
const emit = defineEmits<{ close: [] }>();

const view = computed(() => readSmtEstimate(props.envelope));
const confirmedTotal = computed(() => (props.review?.status === 'confirmed' ? props.review.totals.total : null));

// 지금 보이는 견적서 · 마지막으로 연 세부 견적서(둘째 단추의 이름 — 한 번도 안 열었으면 꺼져 있다).
const current = ref<SmtEstimateKind>('total');
const detail = ref<Exclude<SmtEstimateKind, 'total'> | null>(null);
function openDetail(kind: SmtEstimateKind): void {
  if (kind === 'total') return;
  detail.value = kind;
  current.value = kind;
}

const onPrint = (): void => {
  window.print();
};
const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};

// 인쇄 격리 — 검토서 대화상자와 같은 규칙. BOM 견적서처럼 여러 쪽으로 흐르므로 쪽 여백 · 쪽 번호는 @page 가 맡는다.
const PRINT_STYLE_ID = 'sp-next-smt-estimate-print-style';
const PRINT_CSS = `
@media print {
  body { overflow: visible !important; padding-right: 0 !important; }
  body > :not(:has([data-smt-estimate-host])) { display: none !important; }
  body > :has([data-smt-estimate-host]) {
    position: static !important;
    display: block !important;
    overflow: visible !important;
    background: none !important;
    padding: 0 !important;
  }
  [data-smt-estimate-host] {
    position: static !important;
    display: block !important;
    width: auto !important;
    max-width: none !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: none !important;
    transform: none !important;
    overflow: visible !important;
  }
  [data-smt-estimate-host] > button,
  [data-smt-estimate-host] [data-no-print] { display: none !important; }
  [data-smt-estimate-host] [data-smt-estimate-frame] { overflow: visible !important; border: 0 !important; border-radius: 0 !important; }
  [data-smt-estimate-host] [data-smt-estimate-sheet] { width: auto !important; min-height: auto !important; padding: 0 !important; }
  @page {
    size: A4 portrait;
    margin: 12mm 13mm 14mm;
    @bottom-right { content: counter(page) " / " counter(pages); font-size: 8pt; color: #777; }
  }
}
`;
usePrintIsolation(PRINT_STYLE_ID, PRINT_CSS);
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogScrollContent class="max-w-fit" data-smt-estimate-host data-testid="smt-estimate-dialog">
      <DialogHeader data-no-print>
        <DialogTitle>예상 견적</DialogTitle>
        <DialogDescription>
          받은 견적서로 만든 통합 견적서입니다. 표의 「별첨」을 누르면 세부 견적서가 열립니다. 금액은 보기만 합니다.
        </DialogDescription>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <Button :variant="current === 'total' ? 'default' : 'outline'" data-testid="smt-estimate-tab-total" @click="current = 'total'">
            통합 견적서
          </Button>
          <Button
            :variant="current === 'total' ? 'outline' : 'default'"
            :disabled="detail === null"
            data-testid="smt-estimate-tab-detail"
            @click="detail !== null && (current = detail)"
          >
            {{ detail === null ? '세부 견적서' : SMT_ESTIMATE_TITLES[detail] }}
          </Button>
          <Button variant="outline" data-testid="smt-estimate-print" @click="onPrint">
            <PrinterIcon />
            이 견적서 인쇄
          </Button>
          <Button variant="outline" data-testid="smt-estimate-close" @click="emit('close')">닫기</Button>
        </div>
      </DialogHeader>

      <!-- 견적서는 흰 A4 문서라 테마와 무관하게 그대로 둔다. 좁은 화면에선 가로 스크롤. -->
      <div class="overflow-x-auto rounded-md border" data-smt-estimate-frame>
        <SmtEstimateDoc
          :view="view"
          :kind="current"
          :recipient="recipient"
          :supplier="supplier"
          :owner-name="ownerName"
          :confirmed-total="confirmedTotal"
          @attach="openDetail"
        />
      </div>
    </DialogScrollContent>
  </Dialog>
</template>
