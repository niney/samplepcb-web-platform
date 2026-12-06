<script setup lang="ts">
import { LockIcon, UserCogIcon } from '@lucide/vue';
import {
  PCB_SHIPMENT_FILE_LABELS,
  SHIPMENT_TRANSPORTS,
  SHIPMENT_TRANSPORT_LABELS,
  pcbShipConfirmPending,
  type AdminPcbPoViewType,
  type AdminPcbShipmentViewType,
} from '@sp/api-contract';
import { fmtKstDate } from '@sp/utils';
import icDownload12 from '@/assets/admin/case/ic-download-12.svg';
import icDownload from '@/assets/admin/case/ic-download.svg';
import icGenerator from '@/assets/admin/case/ic-generator.svg';
import icOpenlink from '@/assets/admin/case/ic-openlink.svg';
import icReplace from '@/assets/admin/case/ic-replace.svg';
import icRow from '@/assets/admin/case/ic-sub-row.svg';
import icTruck from '@/assets/admin/case/ic-truck.svg';
import { downloadAdminPcbShipmentFile } from '@/admin/useAdminPcbPos';
import { isPcbDirectShipIntl, pcbShipmentStatusLabel } from '@/lib/pcb-shipment-label';
import { Button } from '@/next/components/ui/button';
import { ButtonGroup } from '@/next/components/ui/button-group';
import { TableCell, TableRow } from '@/next/components/ui/table';
import { pcbShipmentStatusVariant as shipStatusVariant } from '@/next/components/pcb/pcb-badges';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { dateOnly } from './case-core';
import { usePcbCaseContext } from './usePcbCase';

// 선적 줄 — 대표 발주 행 아래 1줄(묶음 포함). 관리자는 받는측 + 양측 만능 대행.
//
// Case ID 요청 건(협력사가 자사 주선 발송을 골랐다)은 **아래 단계 카드가 유일한 작업 자리**다
// (2026-10-11 정리): 1 인보이스 확인(선택) → 2 운송서류 첨부 → 3 Case ID·운송장 입력해 선적 진행.
// 윗줄에는 상태와 [되돌리기]만 남는다 — 예전에는 윗줄의 [선적 진행]·[Case ID 입력]이 같은 값을
// 따로 물었고, [Case ID 입력]만 누르면 협력사에게 "이 번호로 발송하고 운송장을 입력하라"는(이 갈래에서는
// 할 수 없는) 메일이 나갔다.
// 모양은 피그마 「02-1-1 PCB_진행현황 상세」(2026-12-06): EQ 줄과 같은 하위 줄 — 윗줄 세 칸(선적 정보 | 출고예정 |
// Case ID · 상태 알약)이 EQ 줄의 세 칸과 같은 자리에 선다. 단계는 흰 카드 세 장.
const props = defineProps<{ po: AdminPcbPoViewType; shipment: AdminPcbShipmentViewType }>();

const {
  specId,
  shipMatesOf,
  openMateCase,
  caseRefStrip,
  caseRefShipStep,
  caseRefShipLock,
  stripTransportOf,
  setStripTransport,
  adminShipCaseRef,
  adminPickShipFile,
  shipDocTypeOf,
  shipDocLabelOf,
  adminShipAdvanceLabel,
  isShipAdvanceProxy,
  showProxy,
  adminShipAdvance,
  openCaseRef,
  adminShipConfirm,
  canAdminReceive,
  openReceive,
  invoicePoId,
  adminShipRevert,
  adminShipCancel,
  invoiceOf,
  adminInvoiceOf,
  awbOf,
  otherShipFilesOf,
  poColCount,
} = usePcbCaseContext();

const download = (fileId: number, name: string): void => {
  if (specId.value === null) return;
  void downloadAdminPcbShipmentFile(specId.value, props.po.poId, fileId, name);
};
const caseRefWaiting = (s: AdminPcbShipmentViewType): boolean =>
  s.caseRefRequestedAt !== null && (s.caseRef === null || s.caseRef === '');
const hasCaseRef = (s: AdminPcbShipmentViewType): boolean => s.caseRef !== null && s.caseRef !== '';
</script>

<template>
  <TableRow data-ship-row>
    <TableCell :colspan="poColCount" class="bg-adm-sub whitespace-normal">
      <div class="flex items-start gap-1 py-3.25">
        <span class="flex h-5.5 shrink-0 items-center"><img :src="icRow" alt=""></span>
        <div class="flex min-w-0 flex-1 flex-col gap-2.5">
          <!-- 윗줄 — 선적 · 운송수단 · 경로 · 묶음 | 출고예정 · 진행 기록 | Case ID · 상태 -->
          <div class="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
            <div class="flex min-h-5.5 min-w-0 shrink basis-166.25 flex-wrap items-center gap-x-5 gap-y-1">
              <span class="text-adm-ink font-sans text-sm font-medium">선적</span>
              <span class="flex items-center gap-2">
                <!-- 운송수단 — 박제된 값이 있을 때만(null 은 이 축 도입 전 발송). 해상은 리드타임·서류가 달라
                     상태만으로는 진행을 못 읽는다. -->
                <b v-if="shipment.transport !== null" class="font-noto text-adm-primary text-adm-sm font-bold">{{ SHIPMENT_TRANSPORT_LABELS[shipment.transport] }}</b>
                <span class="font-noto text-adm-ink-3 text-xs">
                  {{ shipment.mode === 'domestic' ? '국내(택배)' : '국제' }} · {{ shipment.senderName }} → {{ shipment.receiverName }}
                  <template v-if="shipment.destinationCountry !== null"> · 직송 {{ shipment.destinationCountry }}</template>
                </span>
              </span>
              <!-- 묶음은 Case(고객) 경계를 넘는다 — 구성원을 열거하고, 남의 Case 것은 고객까지 밝혀 그 Case 로 연다. -->
              <span v-if="shipment.poIds.length > 1" class="flex min-w-0 flex-wrap items-center gap-x-2">
                <b class="font-noto text-adm-primary text-adm-sm font-bold">묶음 {{ shipment.poIds.length }}건</b>
                <template v-for="m in shipMatesOf(shipment)" :key="`mate-${String(m.poId)}`">
                  <span v-if="m.mine" class="font-noto text-adm-ink-3 text-xs" title="이 Case 의 발주서">PO-{{ m.poId }} {{ m.projectName }} · 이 Case</span>
                  <Button
                    v-else
                    variant="adm-text"
                    size="adm-inline"
                    :title="`다른 Case(고객 ${m.customerLabel})의 발주서 — 함께 움직입니다. 눌러서 그 Case 를 엽니다.`"
                    @click="openMateCase(m.specId)"
                  >
                    PO-{{ m.poId }} {{ m.projectName }} · {{ m.customerLabel }}
                    <img :src="icOpenlink" alt="">
                  </Button>
                </template>
              </span>
            </div>

            <div class="font-noto text-adm-ink-3 flex min-h-5.5 w-62.5 shrink-0 flex-col justify-center text-xs">
              <span v-if="shipment.shipDate !== null">출고예정 {{ fmtKstDate(shipment.shipDate) }}</span>
              <span v-if="shipment.trackingNumber !== null" class="tabular-nums">{{ shipment.carrier ?? '' }} {{ shipment.trackingNumber }}</span>
              <!-- 협력사 선적 완료 확인 — '선적' 뒤 실물이 운송사로 넘어갔는지. 확인이 없어도 다음 단계는 막지 않는다. -->
              <span
                v-if="pcbShipConfirmPending(shipment)"
                class="text-adm-chip-warning"
                title="협력사가 물품을 운송사에 넘기면 포털에서 [선적 완료]를 누릅니다."
                data-ship-confirm="pending"
              >
                협력사 선적 완료 대기
              </span>
              <span v-else-if="shipment.shipConfirmedAt !== null" class="text-adm-chip-success font-medium" data-ship-confirm="done">
                협력사 선적 완료 {{ dateOnly(shipment.shipConfirmedAt) }}<template v-if="shipment.shipConfirmedBy === 'ADMIN'"> (대행)</template>
              </span>
              <span v-if="shipment.receivedAt !== null" class="text-adm-chip-success font-medium">
                입고완료 {{ dateOnly(shipment.receivedAt) }}<template v-if="shipment.receivedNote !== null && shipment.receivedNote !== ''"> · {{ shipment.receivedNote }}</template>
              </span>
            </div>

            <div class="flex min-h-5.5 w-62.5 shrink-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-1">
              <!-- 발송 참조번호(Case ID) — 요청 대기면 협력사가 이 값에 막혀 있다(내 차례) -->
              <StatusChip
                v-if="caseRefWaiting(shipment)"
                variant="warning"
                :title="shipment.caseRefNote !== null && shipment.caseRefNote !== '' ? `요청 메모: ${shipment.caseRefNote}` : '협력사가 발송 참조번호를 기다리고 있습니다.'"
              >
                Case ID 요청
              </StatusChip>
              <span v-else-if="hasCaseRef(shipment)" class="font-noto text-adm-link text-xs leading-6">
                Case ID <b class="font-bold tabular-nums">{{ shipment.caseRef }}</b>
              </span>
              <StatusChip :variant="shipStatusVariant(shipment.status)">
                {{ pcbShipmentStatusLabel(shipment.mode, shipment.status, { directShip: isPcbDirectShipIntl(shipment.destinationCountry) }) }}
              </StatusChip>
            </div>
          </div>

          <!-- 동작 줄 — 서류 칩 · 관리자 첨부 · 다음 단계. 설 것이 없으면 줄이 사라진다(empty:hidden). -->
          <div class="flex flex-wrap items-center gap-2 px-2.5 empty:hidden">
            <!-- 파일 칩 — Case ID 처리 단계가 서 있는 동안엔 서류 조작이 전부 단계 카드로 모이므로 숨긴다. -->
            <template v-if="!caseRefStrip(shipment)">
              <Button
                v-for="f in shipment.files"
                :key="f.fileId"
                variant="adm-outline"
                size="adm-xs"
                :title="`${f.name} · ${f.uploadedBy === 'ADMIN' ? '자사' : '협력사'} 업로드`"
                @click="download(f.fileId, f.name)"
              >
                <img :src="icDownload12" alt="">
                {{ PCB_SHIPMENT_FILE_LABELS[f.fileType] }}
              </Button>
            </template>
            <!-- 관리자 첨부 — Case ID 갈래는 단계 카드가 맡으므로 자기 계정 갈래(입고 전 국제)에서만. -->
            <template v-if="shipment.mode === 'international' && shipment.receivedAt === null && !caseRefStrip(shipment)">
              <Button
                variant="adm-outline"
                size="adm-xs"
                title="수정한 인보이스(xlsx) 재첨부 — 기존 Invoice 를 교체합니다"
                @click="adminPickShipFile(po.poId, 'invoice')"
              >
                <img :src="icReplace" alt="">
                Invoice
              </Button>
              <Button variant="adm-outline" size="adm-xs" :title="`${shipDocLabelOf(shipment)} 첨부`" @click="adminPickShipFile(po.poId, shipDocTypeOf(shipment))">
                <img :src="icReplace" alt="">
                {{ shipDocLabelOf(shipment) }}
              </Button>
            </template>
            <!-- 국내 종점('입고 완료')은 [입고 확인]이 함께 처리한다 — 전이 버튼을 따로 두면 눌러도 다음 일이
                 안 열리는 상태가 만들어진다(서버도 RECEIVE_REQUIRED). -->
            <!-- 다음 단계가 협력사 몫(선적 요청·배송 중)이면 대행이다 — [협력사 대행 동작 보기]를 따른다. -->
            <Button
              v-if="adminShipAdvanceLabel(shipment) !== null && !caseRefShipStep(shipment) && (!isShipAdvanceProxy(shipment) || showProxy(po))"
              :variant="isShipAdvanceProxy(shipment) ? 'adm-outline' : 'adm-primary'"
              size="adm-xs"
              :title="isShipAdvanceProxy(shipment) ? '협력사가 포털에서 하는 단계입니다 — 관리자 대행으로 진행합니다.' : undefined"
              :data-ship-proxy="isShipAdvanceProxy(shipment) ? '' : undefined"
              @click="void adminShipAdvance(po.poId, shipment)"
            >
              <UserCogIcon v-if="isShipAdvanceProxy(shipment)" class="size-3.5" />
              {{ adminShipAdvanceLabel(shipment) }} 진행
            </Button>
            <!-- 선적 완료 확인 대행 — 협력사 몫이라 [협력사 대행 동작 보기]를 따른다. -->
            <Button
              v-if="pcbShipConfirmPending(shipment) && showProxy(po)"
              variant="adm-outline"
              size="adm-xs"
              title="협력사가 포털에서 하는 확인입니다 — 관리자 대행으로 남깁니다."
              data-ship-proxy
              data-ship-confirm-proxy
              @click="void adminShipConfirm(po.poId, shipment)"
            >
              <UserCogIcon class="size-3.5" />
              선적 완료 대행
            </Button>
            <!-- Case ID 단독 입력 — 기록·정정 경로. 요청 건은 단계 ③ 이 운송장과 함께 받으므로 단계 카드가 서 있는
                 동안엔 없다(같은 값을 두 버튼이 묻지 않게). 발송 뒤에는 오타를 고치는 [Case ID 정정]으로 남는다. -->
            <Button
              v-if="shipment.receivedAt === null && shipment.receiverKind === 'admin' && !caseRefStrip(shipment)"
              variant="adm-outline"
              size="adm-xs"
              data-ship-caseref-edit
              @click="void openCaseRef(po.poId, shipment)"
            >
              {{ hasCaseRef(shipment) ? 'Case ID 정정' : 'Case ID 입력' }}
            </Button>
            <Button
              v-if="canAdminReceive(shipment)"
              variant="adm-primary"
              size="adm-xs"
              :title="shipment.mode === 'domestic' ? '실물 검수 후 누르면 입고 완료까지 함께 처리됩니다.' : undefined"
              @click="void openReceive(po.poId, shipment.mode === 'domestic', shipment.poIds.length)"
            >
              입고 확인
            </Button>
            <Button v-if="shipment.mode === 'international' && !caseRefStrip(shipment)" variant="adm-outline" size="adm-xs" @click="invoicePoId = po.poId">
              <img :src="icGenerator" alt="">
              송장
            </Button>
            <Button v-if="shipment.status !== 'preparing'" variant="adm-outline" size="adm-xs" @click="void adminShipRevert(po.poId)">
              되돌리기
            </Button>
            <!-- 선적 취소 — 발송 전·입고 전만. 견적 삭제의 SHIPMENT_EXISTS 를 푸는 출구. -->
            <Button
              v-if="shipment.status === 'preparing' && shipment.receivedAt === null"
              variant="adm-danger"
              size="adm-xs"
              :title="shipment.poIds.length > 1 ? `묶음 ${shipment.poIds.length}건이 함께 취소됩니다` : '선적 문서를 삭제합니다'"
              @click="void adminShipCancel(po.poId, shipment)"
            >
              선적 취소
            </Button>
          </div>

          <!-- Case ID 처리 — 관리자가 할 일을 순서대로 세 장의 카드로. 끝난 것은 초록 표시, 아직 못 하는 것은 잠그고
               이유를 적는다(눌러 보고 409 로 배우게 하지 않는다). 실발송 전까지만 선다. -->
          <div v-if="caseRefStrip(shipment)" class="flex flex-col gap-2" data-caseref-strip>
            <p
              v-if="shipment.caseRefNote !== null && shipment.caseRefNote !== ''"
              class="font-noto text-adm-chip-warning px-2.5 text-xs leading-6"
              data-caseref-note
            >
              요청 메모: {{ shipment.caseRefNote }}
            </p>
            <div class="grid gap-3.5 lg:grid-cols-3">
              <!-- ① 인보이스 — 선택. 고칠 것이 없으면 건너뛴다(서버도 강제하지 않는다). -->
              <div
                class="bg-background border-adm-card-line rounded-adm-card flex flex-col gap-2 border px-3.5 py-3"
                data-caseref-step="invoice"
                :data-step-done="adminInvoiceOf(shipment) !== null ? '' : undefined"
              >
                <div class="flex flex-col gap-1">
                  <p class="text-adm-strong flex flex-wrap items-baseline gap-1 font-sans text-sm font-semibold">
                    1. 인보이스 확인
                    <span v-if="adminInvoiceOf(shipment) !== null" class="text-adm-chip-success text-adm-sm font-normal">(수정본)</span>
                    <span v-else class="text-adm-hint text-adm-sm font-normal">(선택)</span>
                  </p>
                  <p class="text-adm-ink-3 text-adm-sm font-sans">협력사 인보이스를 확인합니다. 고칠 것이 없으면 건너뜁니다.</p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <Button
                    v-if="invoiceOf(shipment) !== null"
                    variant="adm-outline"
                    size="adm-sm"
                    :title="invoiceOf(shipment)?.name"
                    @click="download(invoiceOf(shipment)?.fileId ?? 0, invoiceOf(shipment)?.name ?? '')"
                  >
                    <img :src="icDownload" alt="">
                    다운로드
                  </Button>
                  <Button variant="adm-outline" size="adm-sm" title="인보이스 생성기 — 만들어 바로 첨부합니다" @click="invoicePoId = po.poId">
                    <img :src="icGenerator" alt="">
                    생성기
                  </Button>
                  <Button
                    variant="adm-outline"
                    size="adm-sm"
                    title="수정한 인보이스(xlsx)를 올립니다 — 기존 Invoice 를 교체합니다"
                    @click="adminPickShipFile(po.poId, 'invoice')"
                  >
                    <img :src="icReplace" alt="">
                    교체
                  </Button>
                </div>
              </div>
              <!-- ② 운송서류 — 필수. 어느 서류를 붙이는지가 곧 운송수단이다(③ 의 전이에 함께 실린다). -->
              <div
                class="bg-background border-adm-card-line rounded-adm-card flex flex-col gap-2 border px-3.5 py-3"
                data-caseref-step="doc"
                :data-step-done="awbOf(shipment) !== null ? '' : undefined"
              >
                <div class="flex flex-col gap-1">
                  <p class="text-adm-strong flex flex-wrap items-baseline gap-1 font-sans text-sm font-semibold">
                    2. 운송서류 첨부
                    <span v-if="awbOf(shipment) !== null" class="text-adm-chip-success text-adm-sm font-normal">({{ shipDocLabelOf(shipment) }})</span>
                    <span v-else class="text-adm-chip-warning text-adm-sm font-normal">({{ shipDocLabelOf(shipment) }} 필요)</span>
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
                      :aria-pressed="stripTransportOf(shipment) === t"
                      :data-caseref-transport="t"
                      @click="setStripTransport(shipment, t)"
                    >
                      {{ SHIPMENT_TRANSPORT_LABELS[t] }} {{ t === 'air' ? 'AWB' : 'B/L' }}
                    </Button>
                  </ButtonGroup>
                  <Button
                    v-if="awbOf(shipment) === null"
                    variant="adm-outline"
                    size="adm-sm"
                    data-caseref-doc-upload
                    @click="adminPickShipFile(po.poId, shipDocTypeOf(shipment))"
                  >
                    <img :src="icReplace" alt="">
                    {{ shipDocLabelOf(shipment) }} 첨부
                  </Button>
                  <template v-else>
                    <Button
                      variant="adm-outline"
                      size="adm-sm"
                      :title="awbOf(shipment)?.name"
                      @click="download(awbOf(shipment)?.fileId ?? 0, awbOf(shipment)?.name ?? '')"
                    >
                      <img :src="icDownload" alt="">
                      다운로드
                    </Button>
                    <Button variant="adm-outline" size="adm-sm" data-caseref-doc-upload @click="adminPickShipFile(po.poId, shipDocTypeOf(shipment))">
                      <img :src="icReplace" alt="">
                      교체
                    </Button>
                  </template>
                </div>
              </div>
              <!-- ③ 입력 → 선적. 협력사 통지는 이때 한 번(Case ID·운송장 동봉). -->
              <div class="bg-background border-adm-card-line rounded-adm-card flex flex-col gap-2 border px-3.5 py-3" data-caseref-step="ship">
                <div class="flex flex-col gap-1">
                  <p class="text-adm-strong flex flex-wrap items-baseline gap-1 font-sans text-sm font-semibold">
                    3. Case ID·운송장 입력
                    <span class="text-adm-chip-success text-adm-sm font-normal">({{ shipDocLabelOf(shipment) }})</span>
                  </p>
                  <p class="text-adm-ink-3 text-adm-sm font-sans">입력하면 선적으로 넘어가고, 협력사에게 Case ID·운송장이 메일로 한 번에 안내됩니다.</p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <Button
                    :variant="caseRefShipLock(shipment) === null ? 'adm-primary' : 'adm-outline'"
                    size="adm-sm"
                    :disabled="caseRefShipLock(shipment) !== null"
                    data-caseref-ship
                    @click="void adminShipCaseRef(po.poId, shipment)"
                  >
                    <LockIcon v-if="caseRefShipLock(shipment) !== null" class="size-3.5" />
                    <img v-else :src="icTruck" alt="">
                    입력 후, 선적 진행
                  </Button>
                  <span v-if="caseRefShipLock(shipment) !== null" class="text-adm-chip-warning text-adm-sm font-sans font-medium" data-caseref-ship-lock>{{ caseRefShipLock(shipment) }}</span>
                  <span v-if="hasCaseRef(shipment)" class="text-adm-ink-3 text-adm-sm font-sans">적어 둔 값 {{ shipment.caseRef }}</span>
                </div>
              </div>
            </div>
            <!-- 그 외 제출 서류(원산지증명원 등) — 윗줄 칩을 숨긴 동안의 다운로드 자리 -->
            <div v-if="otherShipFilesOf(shipment).length > 0" class="font-noto text-adm-ink-3 flex flex-wrap items-center gap-2 px-2.5 text-xs">
              그 외 서류:
              <Button
                v-for="f in otherShipFilesOf(shipment)"
                :key="f.fileId"
                variant="adm-outline"
                size="adm-xs"
                :title="`${f.name} · ${f.uploadedBy === 'ADMIN' ? '자사' : '협력사'} 업로드`"
                @click="download(f.fileId, f.name)"
              >
                <img :src="icDownload12" alt="">
                {{ PCB_SHIPMENT_FILE_LABELS[f.fileType] }}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </TableCell>
  </TableRow>
</template>
