<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  BOM_SHIPMENT_FILE_LABELS,
  SHIPMENT_TRANSPORTS,
  SHIPMENT_TRANSPORT_LABELS,
  bomShipmentDocumentsLocked,
  bomShipmentNextStatus,
  bomShipmentStatusLabel,
  shipmentTransportDocType,
  type AdminBomPoViewType,
  type BomShipmentFileTypeType,
  type BomShipmentViewType,
  type ShipmentTransportType,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { fmtKstDate } from '@sp/utils';
import icDownload from '@/assets/admin/case/ic-download.svg';
import icGenerator from '@/assets/admin/case/ic-generator.svg';
import icOpenlink from '@/assets/admin/case/ic-openlink.svg';
import icPrint from '@/assets/admin/case/ic-print.svg';
import icReplace from '@/assets/admin/case/ic-replace.svg';
import icRow from '@/assets/admin/case/ic-sub-row.svg';
import {
  adminInvoiceApi,
  adminPackingApi,
  downloadBomShipmentFile,
  useUploadBomShipmentFile,
} from '@/admin/useAdminBomPos';
import InvoiceEditorDialog from '@/next/components/common/InvoiceEditorDialog.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { ButtonGroup } from '@/next/components/ui/button-group';
import { TableCell, TableRow } from '@/next/components/ui/table';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import ShipmentPackingDialog from './ShipmentPackingDialog.vue';

// 선적 줄 — 피그마 「02-6-1 BOM_선적배송 상세」(324:11567)의 발주 행 아래 하위 줄. 선적·배송 목록에서 들어온 Case
// 상세에서만, 협력사(RFQ) 국제 선적에만 선다(2026-12-10 사용자 결정 — 공급사 API 발주는 국내 구매라 서류가 없다).
//   윗줄: 선적 · 운송수단 · 경로 · 묶음(다른 고객 발주는 그 Case 로 연다) | 출고예정 · 운송장 · 입고 | Case ID · 상태
//   카드 세 장: 1 인보이스 확인(선택) · 2 선적 리스트(선택) · 3 운송서류 첨부(항공 AWB / 해상 B/L)
// 상태를 넘기는 일(선적 · 국내도착 · 통관 · 완료 · 입고 확인 · Case ID 회신)은 행의 [선적 관리] 대화상자가 그대로 맡는다 —
// 이 줄은 서류 손질만 꺼내 놓는다. 시안의 'Packing 리스트 [다운로드]'는 BOM 선적 리스트가 파일이 아니라 화면에서
// 만드는 문서라 [미리보기·인쇄] 하나로 연다. 시안의 'PO-4 …gerber….zip' 은 PCB 시안에서 옮겨 온 자리표시다.
const props = defineProps<{ po: AdminBomPoViewType; shipment: BomShipmentViewType; quoteId: string; colspan: number }>();

const router = useRouter();
const upload = useUploadBomShipmentFile();
const error = ref('');

const locked = computed(() => bomShipmentDocumentsLocked(props.shipment.mode, props.shipment.status, props.shipment.receivedAt));
const fileOf = (kind: BomShipmentFileTypeType) => props.shipment.files.find((f) => f.fileType === kind) ?? null;
const invoiceFile = computed(() => fileOf('invoice'));

// 운송서류 종류 — 박제된 운송수단을 따르고, 아직 없으면 이 줄에서 골라 둔다(항공 기본). 고른 값은 어느 서류를
// 올릴지만 정한다 — 운송수단 저장은 [선적 관리]에서 선적으로 넘길 때 함께 실린다.
const pickedTransport = ref<ShipmentTransportType | null>(null);
const transport = computed<ShipmentTransportType>(() => pickedTransport.value ?? props.shipment.transport ?? 'air');
const docKind = computed(() => shipmentTransportDocType(transport.value));
const docFile = computed(() => fileOf(docKind.value));

const caseRefWaiting = computed(
  () => props.shipment.caseRefRequestedAt !== null && (props.shipment.caseRef === null || props.shipment.caseRef === ''),
);
const hasCaseRef = computed(() => props.shipment.caseRef !== null && props.shipment.caseRef !== '');
const statusDone = computed(
  () => props.shipment.receivedAt !== null || bomShipmentNextStatus(props.shipment.mode, props.shipment.status) === null,
);

const mates = computed(() => (props.shipment.groupPos.length > 1 ? props.shipment.groupPos : []));
const isMine = (quoteId: number | undefined): boolean => quoteId === undefined || String(quoteId) === props.quoteId;
const openMate = (quoteId: number | undefined): void => {
  if (quoteId !== undefined) void router.push(smartbomCaseTo(quoteId, 'logistics'));
};

async function download(kind: BomShipmentFileTypeType): Promise<void> {
  const file = fileOf(kind);
  if (file === null) return;
  error.value = '';
  try {
    await downloadBomShipmentFile(props.quoteId, props.po.poId, file.fileId, file.name);
  } catch {
    error.value = '파일 다운로드에 실패했습니다.';
  }
}

async function onPicked(kind: BomShipmentFileTypeType, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file === undefined || locked.value) return;
  error.value = '';
  try {
    await upload.mutateAsync({ quoteId: props.quoteId, poId: props.po.poId, fileType: kind, file });
  } catch (e) {
    error.value = e instanceof ApiRequestError ? e.message : '파일 업로드에 실패했습니다.';
  }
}

const invoiceOpen = ref(false);
const invoiceApi = computed(() => adminInvoiceApi(props.quoteId, props.po.poId));
async function attachInvoicePdf(file: File): Promise<void> {
  await upload.mutateAsync({ quoteId: props.quoteId, poId: props.po.poId, fileType: 'invoice', file });
}
const packingOpen = ref(false);
const packingApi = computed(() => adminPackingApi(props.shipment.shipmentId));
</script>

<template>
  <TableRow data-bom-ship-row :data-po-id="po.poId">
    <TableCell :colspan="colspan" class="bg-adm-sub whitespace-normal">
      <div class="flex items-start gap-1 py-3.25">
        <span class="flex h-5.5 shrink-0 items-center"><img :src="icRow" alt=""></span>
        <div class="flex min-w-0 flex-1 flex-col gap-2.5">
          <!-- 윗줄 — 선적 · 운송수단 · 경로 · 묶음 | 출고예정 · 운송장 · 입고 | Case ID · 상태 -->
          <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
            <div class="flex min-h-5.5 min-w-0 shrink basis-166.25 flex-wrap items-center gap-x-5 gap-y-1">
              <span class="text-adm-ink font-sans text-sm font-medium">선적</span>
              <span class="flex items-center gap-2">
                <b v-if="shipment.transport !== null" class="text-adm-primary text-adm-sm font-sans font-bold">{{ SHIPMENT_TRANSPORT_LABELS[shipment.transport] }}</b>
                <span class="text-adm-ink-3 font-sans text-xs">국제 · {{ po.partnerName }} → SamplePCB</span>
              </span>
              <span v-if="mates.length > 0" class="flex min-w-0 flex-wrap items-center gap-x-2">
                <b class="text-adm-primary text-adm-sm font-sans font-bold">묶음 {{ mates.length }}건</b>
                <template v-for="m in mates" :key="`mate-${String(m.poId)}`">
                  <span v-if="isMine(m.quoteId)" class="text-adm-ink-3 font-sans text-xs" title="이 Case 의 발주서">PO-{{ m.poId }} {{ m.quoteTitle }} · 이 Case</span>
                  <Button
                    v-else
                    variant="adm-text"
                    size="adm-inline"
                    :title="`다른 Case(고객 ${m.mbId ?? ''})의 발주서 — 함께 움직입니다. 눌러서 그 Case 를 엽니다.`"
                    @click="openMate(m.quoteId)"
                  >
                    PO-{{ m.poId }} {{ m.quoteTitle }} · {{ m.mbId ?? '' }}
                    <img :src="icOpenlink" alt="">
                  </Button>
                </template>
              </span>
            </div>

            <div class="text-adm-ink-3 flex min-h-5.5 w-62.5 shrink-0 flex-col justify-center font-sans text-xs">
              <span v-if="shipment.shipDate !== null">출고예정 {{ fmtKstDate(shipment.shipDate) }}</span>
              <span v-if="shipment.trackingNumber !== null" class="tabular-nums">{{ shipment.carrier ?? '' }} {{ shipment.trackingNumber }}</span>
              <span v-if="shipment.receivedAt !== null" class="text-adm-chip-success font-medium">
                입고 완료 {{ fmtKstDate(shipment.receivedAt) }}<template v-if="shipment.receivedNote !== null && shipment.receivedNote !== ''"> · {{ shipment.receivedNote }}</template>
              </span>
            </div>

            <div class="flex min-h-5.5 w-62.5 shrink-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-1">
              <StatusChip
                v-if="caseRefWaiting"
                variant="warning"
                :title="shipment.caseRefNote !== null && shipment.caseRefNote !== '' ? `요청 메모: ${shipment.caseRefNote}` : '협력사가 발송 참조번호를 기다리고 있습니다 — [선적 관리]에서 회신합니다.'"
              >
                Case ID 요청
              </StatusChip>
              <span v-else-if="hasCaseRef" class="text-adm-link font-sans text-xs leading-6">
                Case ID <b class="font-bold tabular-nums">{{ shipment.caseRef }}</b>
              </span>
              <StatusChip :variant="statusDone ? 'success' : 'info'">{{ bomShipmentStatusLabel(shipment.mode, shipment.status) }}</StatusChip>
            </div>
          </div>

          <!-- 서류 카드 세 장 -->
          <div class="grid gap-3.5 lg:grid-cols-3">
            <!-- ① 인보이스 — 선택. 협력사가 선적 요청 때 붙인 것을 확인하고, 고칠 것만 생성기·교체로. -->
            <div class="bg-background border-adm-card-line rounded-adm-card flex flex-col gap-2 border px-3.5 py-3" data-ship-doc="invoice">
              <div class="flex flex-col gap-1">
                <p class="text-adm-strong flex flex-wrap items-baseline gap-1 font-sans text-sm font-semibold">
                  1. 인보이스 확인
                  <span v-if="invoiceFile !== null && invoiceFile.uploadedBy === 'ADMIN'" class="text-adm-chip-success text-adm-sm font-normal">(수정본)</span>
                  <span v-else class="text-adm-hint text-adm-sm font-normal">(선택)</span>
                </p>
                <p class="text-adm-ink-3 text-adm-sm font-sans">협력사 인보이스를 확인합니다. 고칠 것이 없으면 건너뜁니다.</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <Button v-if="invoiceFile !== null" variant="adm-outline" size="adm-sm" :title="invoiceFile.name" @click="void download('invoice')">
                  <img :src="icDownload" alt="">
                  다운로드
                </Button>
                <Button v-if="!locked" variant="adm-outline" size="adm-sm" title="인보이스 생성기 — 만들어 바로 첨부합니다" @click="invoiceOpen = true">
                  <img :src="icGenerator" alt="">
                  생성기
                </Button>
                <Button v-if="!locked" variant="adm-outline" size="adm-sm" as-child>
                  <label class="cursor-pointer" :title="invoiceFile === null ? 'Invoice 를 올립니다' : '기존 Invoice 를 교체합니다'">
                    <img :src="icReplace" alt="">
                    {{ invoiceFile === null ? '첨부' : '교체' }}
                    <input type="file" class="hidden" :disabled="upload.isPending.value" @change="(e: Event) => void onPicked('invoice', e)">
                  </label>
                </Button>
              </div>
            </div>
            <!-- ② 선적 리스트 — 선택. 실물 포장 단위(릴·트레이·박스)와 QR 라벨. -->
            <div class="bg-background border-adm-card-line rounded-adm-card flex flex-col gap-2 border px-3.5 py-3" data-ship-doc="packing">
              <div class="flex flex-col gap-1">
                <p class="text-adm-strong flex flex-wrap items-baseline gap-1 font-sans text-sm font-semibold">
                  2. Packing 리스트
                  <span class="text-adm-hint text-adm-sm font-normal">(선택)</span>
                </p>
                <p class="text-adm-ink-3 text-adm-sm font-sans">실물 포장 단위와 QR 라벨을 확인하고 인쇄합니다.</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <Button variant="adm-outline" size="adm-sm" @click="packingOpen = true">
                  <img :src="icPrint" alt="">
                  미리보기·인쇄
                </Button>
              </div>
            </div>
            <!-- ③ 운송서류 — 어느 서류를 붙이는지가 곧 운송수단이다(항공 AWB · 해상 B/L). -->
            <div class="bg-background border-adm-card-line rounded-adm-card flex flex-col gap-2 border px-3.5 py-3" data-ship-doc="transport">
              <div class="flex flex-col gap-1">
                <p class="text-adm-strong flex flex-wrap items-baseline gap-1 font-sans text-sm font-semibold">
                  3. 운송서류 첨부
                  <span v-if="docFile !== null" class="text-adm-chip-success text-adm-sm font-normal">({{ BOM_SHIPMENT_FILE_LABELS[docKind] }})</span>
                  <span v-else class="text-adm-chip-warning text-adm-sm font-normal">({{ BOM_SHIPMENT_FILE_LABELS[docKind] }} 필요)</span>
                </p>
                <p class="text-adm-ink-3 text-adm-sm font-sans">부킹한 운송서류를 붙입니다. 항공이면 AWB, 해상이면 B/L 입니다.</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <ButtonGroup>
                  <Button
                    v-for="t in SHIPMENT_TRANSPORTS"
                    :key="t"
                    variant="adm-segment"
                    size="adm-sm"
                    :aria-pressed="transport === t"
                    :disabled="shipment.transport !== null && shipment.transport !== t"
                    @click="pickedTransport = t"
                  >
                    {{ SHIPMENT_TRANSPORT_LABELS[t] }} {{ t === 'air' ? 'AWB' : 'B/L' }}
                  </Button>
                </ButtonGroup>
                <Button v-if="docFile !== null" variant="adm-outline" size="adm-sm" :title="docFile.name" @click="void download(docKind)">
                  <img :src="icDownload" alt="">
                  다운로드
                </Button>
                <Button v-if="!locked" variant="adm-outline" size="adm-sm" as-child>
                  <label class="cursor-pointer">
                    <img :src="icReplace" alt="">
                    {{ docFile === null ? `${BOM_SHIPMENT_FILE_LABELS[docKind]} 첨부` : '교체' }}
                    <input type="file" class="hidden" :disabled="upload.isPending.value" @change="(e: Event) => void onPicked(docKind, e)">
                  </label>
                </Button>
              </div>
            </div>
          </div>
          <Alert v-if="error !== ''" variant="destructive" size="sm" role="alert">
            <AlertDescription>{{ error }}</AlertDescription>
          </Alert>
        </div>
      </div>

      <InvoiceEditorDialog
        v-if="!locked"
        :open="invoiceOpen"
        :load-draft="invoiceApi.loadDraft"
        :save-draft="invoiceApi.saveDraft"
        :render-xlsx="invoiceApi.renderXlsx"
        :attach-pdf="attachInvoicePdf"
        @close="invoiceOpen = false"
      />
      <ShipmentPackingDialog
        :open="packingOpen"
        :load="packingApi.load"
        :save="packingApi.save"
        :mark-printed="packingApi.markPrinted"
        @close="packingOpen = false"
      />
    </TableCell>
  </TableRow>
</template>
