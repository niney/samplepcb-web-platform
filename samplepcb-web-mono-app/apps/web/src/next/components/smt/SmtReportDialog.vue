<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { PrinterIcon } from '@lucide/vue';
import { SMARTSMT_REPORT_IMAGE_PARTS, type AdminSmtQuoteFileType, type AdminSmtReviewType, type AdminSmtSupplyModeType } from '@sp/api-contract';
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
import SmtReportDoc from './print/SmtReportDoc.vue';
import { readSmtReport } from './smt-report';
import { fetchAdminSmtImageUrl } from './useAdminSmt';

// 관리자 검토서 미리보기 · 인쇄(PDF 저장) — 주문서 인쇄 대화상자(core/orders/detail/OrderPrintDialog)와 같은 구조
// (docs/SMARTSMT_INTEGRATION.md §12.15). 부모가 v-if 로 마운트를 제어해 인쇄 규칙의 주입 · 제거가 이 대화상자의 수명과 맞는다.
// 문서 내용은 받은 견적서만으로 만든다(smt-report.ts). 그림은 SmartSMT 가 파일로 함께 보냈을 때만(파트 이름 report_*) 불러온다.
const props = defineProps<{
  envelope: Readonly<Record<string, unknown>>;
  files: readonly AdminSmtQuoteFileType[];
  review: AdminSmtReviewType | null;
  /** 품목별 조달 방식 — 상세의 「고객 요청」과 같은 값. */
  supply: readonly AdminSmtSupplyModeType[];
}>();
const emit = defineEmits<{ close: [] }>();

const report = computed(() => readSmtReport(props.envelope, props.supply));
const confirmedTotal = computed(() => (props.review?.status === 'confirmed' ? props.review.totals.total : null));

// 그림 — 약속한 파트 이름으로 저장된 파일만, 약속한 순서대로. 불러오지 못한 그림은 건너뛴다.
const images = ref<{ part: string; label: string; src: string }[]>([]);
onMounted(async () => {
  const wanted = Object.entries(SMARTSMT_REPORT_IMAGE_PARTS).flatMap(([part, label]) => {
    const file = props.files.find((entry) => entry.part === part && entry.fileId !== null);
    const fileId = file?.fileId ?? null;
    return fileId === null ? [] : [{ part, label, fileId, name: file?.name ?? null }];
  });
  const loaded = await Promise.all(
    wanted.map(async (entry) => {
      try {
        return { part: entry.part, label: entry.label, src: await fetchAdminSmtImageUrl(entry.fileId, entry.name) };
      } catch {
        return null;
      }
    }),
  );
  images.value = loaded.filter((entry) => entry !== null);
});
onBeforeUnmount(() => {
  for (const image of images.value) URL.revokeObjectURL(image.src);
});

const onPrint = (): void => {
  window.print();
};
const onOpenChange = (open: boolean): void => {
  if (!open) emit('close');
};

// 인쇄 격리 — 대화상자는 body 로 나가는 포털이라, 인쇄할 때 body 의 다른 자식을 전부 숨기고 검토서가 든 포털만 정상 흐름으로
// 되돌린다(OrderPrintDialog 와 같은 규칙). 검토서는 여러 쪽으로 흐르므로 쪽 여백은 @page 가 맡고 문서의 padding · A4 최소 높이는 푼다.
// 쪽 번호는 @page 여백 상자(지원하는 브라우저에서만).
const PRINT_STYLE_ID = 'sp-next-smt-report-print-style';
const PRINT_CSS = `
@media print {
  body { overflow: visible !important; padding-right: 0 !important; }
  body > :not(:has([data-smt-report-host])) { display: none !important; }
  body > :has([data-smt-report-host]) {
    position: static !important;
    display: block !important;
    overflow: visible !important;
    background: none !important;
    padding: 0 !important;
  }
  [data-smt-report-host] {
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
  [data-smt-report-host] > button,
  [data-smt-report-host] [data-no-print] { display: none !important; }
  [data-smt-report-host] [data-smt-report-frame] { overflow: visible !important; border: 0 !important; border-radius: 0 !important; }
  [data-smt-report-host] [data-smt-report-sheet] { width: auto !important; min-height: auto !important; padding: 0 !important; }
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
    <DialogScrollContent class="max-w-fit" data-smt-report-host data-testid="smt-report-dialog">
      <DialogHeader data-no-print>
        <DialogTitle>검토서</DialogTitle>
        <DialogDescription>
          받은 견적서로 만든 관리자 검토서입니다. 인쇄하면 검토서만 A4 로 나옵니다(PDF 로 저장하려면 인쇄 창에서 대상을 PDF 로).
        </DialogDescription>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <Button data-testid="smt-report-print" @click="onPrint">
            <PrinterIcon />
            인쇄
          </Button>
          <Button variant="outline" data-testid="smt-report-close" @click="emit('close')">닫기</Button>
        </div>
      </DialogHeader>

      <!-- 검토서는 흰 A4 문서라 테마와 무관하게 그대로 둔다. 좁은 화면에선 가로 스크롤. -->
      <div class="overflow-x-auto rounded-md border" data-smt-report-frame>
        <SmtReportDoc :report="report" :images="images" :confirmed-total="confirmedTotal" />
      </div>
    </DialogScrollContent>
  </Dialog>
</template>
