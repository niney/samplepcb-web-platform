<script setup lang="ts">
import { computed } from 'vue';
import type { AdminPcbShipmentGroupPoType, AdminPcbShipmentViewType } from '@sp/api-contract';
import icChevronMore from '@/assets/admin/case/ic-chevron-more.svg';
import { formatOdId } from '@/admin/useAdminOrders';
import { isPcbDirectShipIntl, pcbShipmentStatusLabel } from '@/lib/pcb-shipment-label';
import { fmtPcbAmount, pcbKrwSuffix } from '@/lib/pcb-money';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { pcbShipmentStatusVariant as shipStatusVariant } from '@/next/components/pcb/pcb-badges';
import { dateOnly, rateNote } from './case-core';
import { usePcbCaseContext } from './usePcbCase';

// 선적 상품 정보 — 선적·배송 목록에서 들어온 Case 상세에만 선다(피그마 「02-4-1 PCB_PCB선적배송 상세」 276:125753, 2026-12-06).
// 이 Case 의 발주가 실린 선적마다 **실린 발주를 한 줄씩**(묶음이면 다른 고객의 건도) — "무엇이 누구 주문으로 같이 나가는지"와
// 챙길 때 연락할 협력사 담당자를 한 표에서 읽는다(사용자 결정: 묶음 구성 표 · 첫 번째 시안 모양).
// [배송 상세 >]는 묶음의 다른 Case 줄에만 — 그 Case 를 같은 선적·배송 상세로 연다. 이 Case 줄은 지금 보는 화면이 그 상세다.
// 열 폭 = 시안 고정 폭(320·150·180·150·80·250·100·120 + 동작 76) + 칸 사이 몫(약 22px), 상태는 100px 안에서 가운데.
const { shipments, allPos, openMateCase } = usePcbCaseContext();

interface GoodsRow {
  key: string;
  shipment: AdminPcbShipmentViewType;
  item: AdminPcbShipmentGroupPoType;
  mine: boolean;
}

const rows = computed<GoodsRow[]>(() => {
  const seen = new Set<number>();
  const out: GoodsRow[] = [];
  for (const s of shipments.value) {
    if (seen.has(s.shipmentId)) continue;
    seen.add(s.shipmentId);
    const items = s.groupPos.map((item) => ({ item, mine: allPos.value.some((p) => p.poId === item.poId) }));
    // 이 Case 의 건을 먼저 — 남의 건은 그 아래에서 고객 이름으로 갈린다.
    items.sort((a, b) => Number(b.mine) - Number(a.mine) || a.item.poId - b.item.poId);
    for (const { item, mine } of items) out.push({ key: `${String(s.shipmentId)}-${String(item.poId)}`, shipment: s, item, mine });
  }
  return out;
});

const customerLabel = (item: AdminPcbShipmentGroupPoType): string =>
  item.customerName !== '' ? item.customerName : (item.mbId ?? '비회원');
const statusLabel = (s: AdminPcbShipmentViewType): string =>
  pcbShipmentStatusLabel(s.mode, s.status, { directShip: isPcbDirectShipIntl(s.destinationCountry) });
</script>

<template>
  <AdmSection title="선적 상품 정보" :ruled="false" data-ship-goods>
    <Table variant="adm">
      <colgroup>
        <col class="w-[356px]">
        <col class="w-[172px]">
        <col class="w-[202px]">
        <col class="w-[172px]">
        <col class="w-[102px]">
        <col class="w-[272px]">
        <col class="w-[122px]">
        <col class="w-[142px]">
        <col>
      </colgroup>
      <TableHeader ruled>
        <TableRow>
          <TableHead>프로젝트·주문번호</TableHead>
          <TableHead>주문자</TableHead>
          <TableHead>협력사</TableHead>
          <TableHead>이름·연락처</TableHead>
          <TableHead>수량</TableHead>
          <TableHead>발주가</TableHead>
          <TableHead><span class="block w-25 text-center">상태</span></TableHead>
          <TableHead>납기</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="r in rows" :key="r.key" class="h-12.5" data-ship-goods-row :data-mine="r.mine ? '' : undefined">
          <TableCell>
            <div class="flex min-w-0 flex-col justify-center gap-0.5 py-1.5">
              <p class="flex min-w-0 items-center gap-1.5">
                <span class="truncate text-sm leading-5 font-medium" :title="r.item.projectName">{{ r.item.projectName }}</span>
                <StatusChip v-if="r.shipment.reorderRound > 0" variant="danger">{{ r.shipment.reorderRound }}차</StatusChip>
              </p>
              <p class="text-adm-ink-4 flex items-center gap-1.5 text-xs leading-4 whitespace-nowrap tabular-nums">
                <span v-if="r.item.odId !== null">{{ formatOdId(r.item.odId) }}</span>
                <span>({{ `Q${String(r.item.specId)}` }})</span>
              </p>
            </div>
          </TableCell>
          <TableCell class="text-sm leading-5">{{ customerLabel(r.item) }}</TableCell>
          <TableCell class="text-sm leading-5 whitespace-nowrap">{{ r.shipment.senderName }}</TableCell>
          <TableCell>
            <div v-if="r.shipment.senderContactName !== null || r.shipment.senderContactPhone !== null" class="flex flex-col justify-center gap-0.5" data-ship-goods-contact>
              <p class="text-sm leading-5">{{ r.shipment.senderContactName ?? '—' }}</p>
              <p v-if="r.shipment.senderContactPhone !== null" class="text-adm-ink-4 text-xs leading-4 tabular-nums">{{ r.shipment.senderContactPhone }}</p>
            </div>
            <span v-else class="text-adm-ink-4 text-sm" title="협력사 조직 정보에 담당자가 없습니다.">—</span>
          </TableCell>
          <TableCell class="text-sm leading-4 tabular-nums">{{ r.item.qty.toLocaleString('ko-KR') }}</TableCell>
          <TableCell class="leading-4 whitespace-nowrap tabular-nums">
            <span class="text-sm font-bold">{{ fmtPcbAmount(r.item.currency, r.item.priceOriginal) }}</span>
            <span class="text-adm-ink-4 ml-1 text-xs">
              {{ pcbKrwSuffix(r.item.currency, r.item.krwAmount) }}{{ rateNote(r.item.currency, r.item.krwAmount, r.item.exchangeRate, '발주 시점') }}
            </span>
          </TableCell>
          <TableCell>
            <span class="flex w-25 justify-center">
              <StatusChip :variant="shipStatusVariant(r.shipment.status)">{{ statusLabel(r.shipment) }}</StatusChip>
            </span>
          </TableCell>
          <TableCell class="text-adm-ink-2 text-sm leading-4 whitespace-nowrap">{{ dateOnly(r.item.deliveryDate) }}</TableCell>
          <TableCell class="text-right">
            <Button
              v-if="!r.mine"
              variant="adm-outline"
              size="adm-xs"
              :title="`다른 Case(고객 ${customerLabel(r.item)})의 발주 — 같은 선적으로 나갑니다. 그 Case 를 선적·배송 상세로 엽니다.`"
              data-ship-goods-open
              @click="openMateCase(r.item.specId)"
            >
              배송 상세
              <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                <img :src="icChevronMore" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
              </span>
            </Button>
          </TableCell>
        </TableRow>
        <TableRow v-if="rows.length === 0">
          <TableCell :colspan="9">
            <AdmEmpty class="-mx-3.5">
              아직 선적이 없습니다.<br>
              협력사가 생산을 마치고 선적을 요청하면 실린 상품이 여기에 나옵니다.
            </AdmEmpty>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </AdmSection>
</template>
