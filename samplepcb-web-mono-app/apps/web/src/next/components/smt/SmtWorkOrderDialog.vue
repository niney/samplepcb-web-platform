<script setup lang="ts">
import { PrinterIcon } from '@lucide/vue';
import type { AdminSmtWorkOrderType } from '@sp/api-contract';
// 인쇄 격리는 인쇄 문서라 옛 것을 그대로 쓴다(docs/ADMIN_NEXT_UI.md 허용 예외).
import { usePrintIsolation } from '@/lib/usePrintIsolation';
import { Button } from '@/next/components/ui/button';
import { Dialog, DialogDescription, DialogHeader, DialogScrollContent, DialogTitle } from '@/next/components/ui/dialog';
import SmtWorkOrderDoc from './print/SmtWorkOrderDoc.vue';

// 작업지시서 미리보기 · 인쇄(PDF 저장) — 검토서 대화상자(SmtReportDialog)와 같은 구조, 종이만 A4 가로다(docs/SMARTSMT_INTEGRATION.md §23.6).
// 부모가 v-if 로 마운트를 제어해 인쇄 규칙의 주입 · 제거가 이 대화상자의 수명과 맞는다.
defineProps<{ sheet: AdminSmtWorkOrderType }>();
const emit = defineEmits<{ close: [] }>();

const onPrint = (): void => {
  window.print();
};
const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};

// 인쇄 격리 — 대화상자는 body 로 나가는 포털이라, 인쇄할 때 body 의 다른 자식을 전부 숨기고 문서가 든 포털만 정상 흐름으로 되돌린다.
const PRINT_STYLE_ID = 'sp-next-smt-work-order-print-style';
const PRINT_CSS = `
@media print {
  body { overflow: visible !important; padding-right: 0 !important; }
  body > :not(:has([data-smt-work-host])) { display: none !important; }
  body > :has([data-smt-work-host]) {
    position: static !important;
    display: block !important;
    overflow: visible !important;
    background: none !important;
    padding: 0 !important;
    /* 창이 나타나는 효과(fade-in)가 끝나기 전에 인쇄해도 빈 쪽이 나오지 않게. */
    animation: none !important;
    opacity: 1 !important;
  }
  [data-smt-work-host] {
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
    /* 창의 여닫는 효과(duration-200)가 여백 · 폭에도 걸린다 — 끄지 않으면 인쇄가 화면의 값에서 시작한다. */
    transition: none !important;
    animation: none !important;
    /* 창을 가운데 두던 정렬(place-items-center)이 블록에도 걸려 내용 폭으로 줄어든다 — 쪽 폭을 다 쓴다. */
    justify-self: stretch !important;
  }
  [data-smt-work-host] > button,
  [data-smt-work-host] [data-no-print] { display: none !important; }
  [data-smt-work-host] [data-smt-work-frame] { overflow: visible !important; border: 0 !important; border-radius: 0 !important; }
  [data-smt-work-host] [data-smt-work-sheet] { width: auto !important; min-height: auto !important; padding: 0 !important; }
  @page {
    size: A4 landscape;
    margin: 9mm 9mm 11mm;
    @bottom-right { content: counter(page) " / " counter(pages); font-size: 8pt; color: #777; }
  }
}
`;
usePrintIsolation(PRINT_STYLE_ID, PRINT_CSS);
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogScrollContent class="max-w-fit" data-smt-work-host data-testid="smt-work-dialog">
      <DialogHeader data-no-print>
        <DialogTitle>작업지시서</DialogTitle>
        <DialogDescription>
          지금까지의 확인이 그대로 찍힙니다. 인쇄하면 작업지시서만 A4 가로로 나옵니다(PDF 로 저장하려면 인쇄 창에서 대상을 PDF 로).
        </DialogDescription>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <Button data-testid="smt-work-dialog-print" @click="onPrint">
            <PrinterIcon />
            인쇄
          </Button>
          <Button variant="outline" data-testid="smt-work-dialog-close" @click="emit('close')">닫기</Button>
        </div>
      </DialogHeader>

      <!-- 작업지시서는 흰 A4 문서라 테마와 무관하게 그대로 둔다. 좁은 화면에선 가로 스크롤. -->
      <div class="overflow-x-auto rounded-md border" data-smt-work-frame>
        <SmtWorkOrderDoc :sheet="sheet" />
      </div>
    </DialogScrollContent>
  </Dialog>
</template>
