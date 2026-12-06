<script setup lang="ts">
import {
  PCB_PO_STATUS_LABELS,
  pcbEqForwardLabel,
  pcbEqRejectActionLabel,
  pcbEqRevertLabel,
  type AdminPcbPoViewType,
} from '@sp/api-contract';
import { fmtKstDate } from '@sp/utils';
import icDownload12 from '@/assets/admin/case/ic-download-12.svg';
import icRow from '@/assets/admin/case/ic-sub-row.svg';
import { downloadAdminPcbEqFile } from '@/admin/useAdminPcbPos';
import { isPcbDirectShipIntl, pcbShipmentStatusLabel } from '@/lib/pcb-shipment-label';
import { pcbMoneyWithSub } from '@/lib/pcb-money';
import { Button } from '@/next/components/ui/button';
import { TableCell, TableRow } from '@/next/components/ui/table';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { pcbPoStatusVariant as poStatusVariant, pcbShipmentStatusVariant as shipStatusVariant } from '@/next/components/pcb/pcb-badges';
import { pcbEqReworkBadge } from '@/next/components/pcb/pos/pos-badges';
import { usePcbCaseContext } from './usePcbCase';

// MD 하위 발주(EQ 실작업 문서) 요약 줄 — 한 줄 요약이라 첨부는 **최신만**. 여기서도 승인/반려를 누를 수 있다
// (여정 22호). 라벨은 본행과 같은 계약 사전 — 같은 표의 부모·자식 행이 다른 말을 하면 안 된다.
// 고객 확인(D20)도 하위가 실작업이라 여기서 연다 — 포털의 위임 상위도 하위 발주서의 회차를 본다.
defineProps<{ po: AdminPcbPoViewType }>();

const {
  specId,
  childPosOf,
  shipRowsOf,
  approvePo,
  rejectPoId,
  revertPo,
  poRework,
  eqChipOf,
  eqReviewTitleOf,
  eqOpenLabelOf,
  showEqOpen,
  openEqWorkspace,
  poColCount,
} = usePcbCaseContext();

const download = (poId: number, fileId: number, name: string): void => {
  if (specId.value === null) return;
  void downloadAdminPcbEqFile(specId.value, poId, fileId, name);
};
</script>

<template>
  <TableRow>
    <TableCell :colspan="poColCount" class="bg-adm-sub whitespace-normal">
      <div class="flex items-start gap-1 py-3.25">
        <span class="flex h-5.5 shrink-0 items-center"><img :src="icRow" alt=""></span>
        <div class="flex min-w-0 flex-1 flex-col gap-1.5">
          <p class="text-adm-ink font-sans text-sm leading-5.5 font-medium">
            하위 발주 <span class="font-noto text-adm-ink-3 text-xs font-normal">MD {{ po.partnerName }} 경유 — 승인/반려는 여기서</span>
          </p>
          <div
            v-for="child in childPosOf(po)"
            :key="child.poId"
            class="font-noto text-adm-ink-3 flex flex-wrap items-center gap-2 px-2.5 text-xs"
          >
            <StatusChip :variant="poStatusVariant(child.status)">{{ PCB_PO_STATUS_LABELS[child.track][child.status] }}</StatusChip>
            <!-- 발주접수로 돌아온 이유(반려·추가 EQ 요청) — 본행과 같은 알약, 사유는 툴팁으로. -->
            <StatusChip
              v-if="child.status === 'issued' && poRework(child) !== null"
              :variant="pcbEqReworkBadge(child.track, poRework(child)?.kind ?? 'reject').variant"
              :title="poRework(child)?.note"
              data-eq-child-rework-badge
            >
              {{ pcbEqReworkBadge(child.track, poRework(child)?.kind ?? 'reject').label }} {{ fmtKstDate(poRework(child)?.at ?? null) }}
            </StatusChip>
            <span class="text-adm-ink text-sm">{{ child.partnerName }}</span>
            <span class="tabular-nums">{{ pcbMoneyWithSub(child.currency, child.priceOriginal, child.subCurrency, child.subPriceOriginal) }}</span>
            <template v-for="cs in shipRowsOf(child.poId)" :key="`cship-${String(cs.shipmentId)}`">
              <StatusChip :variant="shipStatusVariant(cs.status)">
                {{ pcbShipmentStatusLabel(cs.mode, cs.status, { directShip: isPcbDirectShipIntl(cs.destinationCountry) }) }}
              </StatusChip>
              <span v-if="cs.receivedAt !== null" class="text-adm-chip-success font-medium">MD 입고완료</span>
            </template>
            <Button
              v-for="f in child.eqFiles.filter((x) => x.isLatest)"
              :key="f.fileId"
              variant="adm-outline"
              size="adm-xs"
              :title="`${f.fileType.toUpperCase()} · ${f.name} (최신)`"
              @click="download(child.poId, f.fileId, f.name)"
            >
              <img :src="icDownload12" alt="">
              {{ f.fileType }}
            </Button>
            <StatusChip v-if="eqChipOf(child) !== null" :variant="eqChipOf(child)?.variant ?? 'outline'" :title="eqReviewTitleOf(child)">
              {{ eqChipOf(child)?.label }}
            </StatusChip>
            <Button v-if="showEqOpen(child)" variant="adm-outline" size="adm-xs" :title="eqReviewTitleOf(child)" @click="openEqWorkspace(child)">
              {{ eqOpenLabelOf(child) }}
            </Button>
            <template v-if="child.status === 'eq_requested'">
              <Button variant="adm-primary" size="adm-xs" @click="void approvePo(child)">
                {{ pcbEqForwardLabel('eq_requested', child.track) }}
              </Button>
              <Button variant="adm-danger" size="adm-xs" @click="rejectPoId = child.poId">
                {{ pcbEqRejectActionLabel(child.track) }}
              </Button>
            </template>
            <Button v-else-if="child.status === 'eq_done'" variant="adm-outline" size="adm-xs" @click="void revertPo(child)">
              {{ pcbEqRevertLabel('eq_done', child.track) }}
            </Button>
          </div>
        </div>
      </div>
    </TableCell>
  </TableRow>
</template>
