<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { bomShipmentNextStatus, bomShipmentStatusLabel, type BomShipmentGroupPoType, type BomShipmentViewType } from '@sp/api-contract';
import icChevronMore from '@/assets/admin/case/ic-chevron-more.svg';
import { smartbomFmtDate, smartbomFmtWon } from '@/admin/smartbom';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import { smartbomCaseTo } from '@/next/smartbom-navigation';
import { useSmartbomCaseContext } from './useSmartbomCase';

// 선적 상품 정보 — 선적·배송 목록에서 들어온 Case 상세에만 선다(피그마 「02-6-1 BOM_선적배송 상세」 324:11372, 2026-12-10).
// PCB 의 같은 표(pages/pcb/case/ShipGoodsSection)를 따른다: 이 Case 의 협력사 국제 선적마다 **실린 발주서를 한 줄씩**
// (묶음이면 다른 고객의 발주서도) — 무엇이 누구 주문으로 같이 나가는지 한 표에서 읽는다. 다른 Case 줄에만 [배송 상세 >].
// 시안의 「이름·연락처」 열은 BOM 협력사 선적에 담당자 정보가 없어 뺐다(지어내지 않는다). 「수량」은 BOM 이라 품목 수.
const { pos, detailId } = useSmartbomCaseContext();
const router = useRouter();

interface GoodsRow {
  key: string;
  shipment: BomShipmentViewType;
  partnerName: string;
  item: BomShipmentGroupPoType;
  mine: boolean;
}

const rows = computed<GoodsRow[]>(() => {
  const seen = new Set<number>();
  const out: GoodsRow[] = [];
  for (const po of pos.value) {
    const s = po.shipment;
    // 선적 줄과 같은 기준 — 협력사(RFQ) 국제 선적만(2026-12-10 사용자 결정).
    if (s === null || po.supplierCode !== null || s.mode !== 'international' || seen.has(s.shipmentId)) continue;
    seen.add(s.shipmentId);
    const items = (s.groupPos.length > 0 ? s.groupPos : [{ poId: po.poId, quoteTitle: '', totalAmount: 0, currency: 'KRW', isPrimary: true }])
      .map((item) => ({ item, mine: item.quoteId === undefined || String(item.quoteId) === detailId.value }));
    items.sort((a, b) => Number(b.mine) - Number(a.mine) || a.item.poId - b.item.poId);
    for (const { item, mine } of items) {
      out.push({ key: `${String(s.shipmentId)}-${String(item.poId)}`, shipment: s, partnerName: po.partnerName, item, mine });
    }
  }
  return out;
});

const statusDone = (s: BomShipmentViewType): boolean => s.receivedAt !== null || bomShipmentNextStatus(s.mode, s.status) === null;
const openMate = (quoteId: number | undefined): void => {
  if (quoteId !== undefined) void router.push(smartbomCaseTo(quoteId, 'logistics'));
};
</script>

<template>
  <AdmSection title="선적 상품 정보" :ruled="false" data-ship-goods>
    <Table variant="adm">
      <colgroup>
        <col class="w-[420px]">
        <col class="w-[172px]">
        <col class="w-[232px]">
        <col class="w-[102px]">
        <col class="w-[202px]">
        <col class="w-[152px]">
        <col class="w-[142px]">
        <col>
      </colgroup>
      <TableHeader ruled>
        <TableRow>
          <TableHead>프로젝트·발주서</TableHead>
          <TableHead>주문자</TableHead>
          <TableHead>협력사</TableHead>
          <TableHead>품목</TableHead>
          <TableHead>발주가</TableHead>
          <TableHead><span class="block w-25 text-center">상태</span></TableHead>
          <TableHead>출고예정</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="r in rows" :key="r.key" class="h-12.5" data-ship-goods-row :data-mine="r.mine ? '' : undefined">
          <TableCell>
            <div class="flex min-w-0 flex-col justify-center gap-0.5 py-1.5">
              <p class="truncate text-sm leading-5 font-medium" :title="r.item.quoteTitle">{{ r.item.quoteTitle !== '' ? r.item.quoteTitle : '—' }}</p>
              <p class="text-adm-ink-4 flex items-center gap-1.5 text-xs leading-4 whitespace-nowrap tabular-nums">
                <span>PO-{{ r.item.poId }}</span>
                <span v-if="r.item.quoteId !== undefined">(Q{{ r.item.quoteId }})</span>
                <span v-if="r.mine">· 이 Case</span>
              </p>
            </div>
          </TableCell>
          <TableCell class="text-sm leading-5">{{ r.item.mbId ?? '—' }}</TableCell>
          <TableCell class="text-sm leading-5 whitespace-nowrap">{{ r.partnerName }}</TableCell>
          <TableCell class="text-sm leading-4 tabular-nums">{{ r.item.itemCount !== undefined ? `${r.item.itemCount.toLocaleString('ko-KR')}종` : '—' }}</TableCell>
          <TableCell class="text-sm leading-4 font-bold whitespace-nowrap tabular-nums">{{ smartbomFmtWon(r.item.totalAmount) }}</TableCell>
          <TableCell>
            <span class="flex w-25 justify-center">
              <StatusChip :variant="statusDone(r.shipment) ? 'success' : 'info'">
                {{ r.shipment.receivedAt !== null ? '입고 완료' : bomShipmentStatusLabel(r.shipment.mode, r.shipment.status) }}
              </StatusChip>
            </span>
          </TableCell>
          <TableCell class="text-adm-ink-2 text-sm leading-4 whitespace-nowrap">{{ r.shipment.shipDate !== null ? smartbomFmtDate(r.shipment.shipDate) : '—' }}</TableCell>
          <TableCell class="text-right">
            <Button
              v-if="!r.mine"
              variant="adm-outline"
              size="adm-xs"
              :title="`다른 Case(고객 ${r.item.mbId ?? ''})의 발주서 — 같은 선적으로 나갑니다. 그 Case 를 선적·배송 상세로 엽니다.`"
              data-ship-goods-open
              @click="openMate(r.item.quoteId)"
            >
              배송 상세
              <span class="relative ml-0.5 h-1.5 w-[3px] shrink-0">
                <img :src="icChevronMore" alt="" class="absolute inset-[-8.33%_-23.57%_-8.33%_-16.67%] block max-w-none">
              </span>
            </Button>
          </TableCell>
        </TableRow>
        <TableRow v-if="rows.length === 0">
          <TableCell :colspan="8">
            <AdmEmpty class="-mx-3.5">
              아직 협력사 선적이 없습니다.<br>
              협력사가 선적을 요청하면 실린 발주서가 여기에 나옵니다.
            </AdmEmpty>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </AdmSection>
</template>
