<script setup lang="ts">
import { computed } from 'vue';
import { TriangleAlertIcon } from '@lucide/vue';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import CaseCustomerCard from '@/next/components/common/CaseCustomerCard.vue';
import SmtParentNotice from '@/next/components/smt/SmtParentNotice.vue';
import { smtFpcbNotice } from '@/next/components/smt/smt-pcb';
import AsCasePanel from '@/next/components/pcb/AsCasePanel.vue';
import CaseExternalDialogs from './case/CaseExternalDialogs.vue';
import CaseHeader from './case/CaseHeader.vue';
import CaseSummary from './case/CaseSummary.vue';
import MailSection from './case/MailSection.vue';
import PoSection from './case/PoSection.vue';
import RfqSection from './case/RfqSection.vue';
import ShipGoodsSection from './case/ShipGoodsSection.vue';
import AssignDialog from './case/dialogs/AssignDialog.vue';
import PoEditDialog from './case/dialogs/PoEditDialog.vue';
import PoIssueDialog from './case/dialogs/PoIssueDialog.vue';
import PriceDialog from './case/dialogs/PriceDialog.vue';
import ReplyDialog from './case/dialogs/ReplyDialog.vue';
import SelectDialog from './case/dialogs/SelectDialog.vue';
import { providePcbCase } from './case/usePcbCase';

// PCB Case 상세 — docs/PCB_PARTNER_TRACK.md §5.4. 옛 pages/admin/AdminPcbCase.vue 의 리뉴얼.
// 고객정보 + 주문현황(제작사양·고객 견적·주문) + 협력사 RFQ(배정 diff·대리 회신·선정/해제·매직링크) + 발주·EQ·선적
// + A/S 재발주(고객 클레임 대리 접수 포함) + 보낸 메일.
// 프로세스: 회신 비교 → [선정] → [확정가 등록] → 고객 주문 → 발주 → EQ → 생산 → 선적 → 입고 → 고객 배송.
// 상태·조작은 case/usePcbCase(core·rfq·po·shipment)가 한 곳에 들고, 섹션 컴포넌트는 그리기만 한다.
// 모양은 피그마 Samplepcb_Admin 「02-1-1 PCB_진행현황 상세」(276:122089, 2026-12-06) — 카드 대신 평평한 섹션을 24px 간격으로 쌓는다.
const { detail, specId, actionError, collapsed, expandSection, shipEntry } = providePcbCase();

/** SMT 의뢰의 FPCB — SmartSMT 가 보낸 일반 PCB 의 두께가 그대로다(§34). */
const smtCaution = computed(() => {
  const { category, orderCategory, spec, smtParent } = detail.value ?? {};
  if (smtParent?.kind !== 'pcb') return '';
  return smtFpcbNotice({ category, orderCategory, kindPcb: String(spec?.kindPcb ?? '') }, String(spec?.pcbThickness ?? ''));
});
</script>

<template>
  <div class="flex flex-col gap-6">
    <div class="flex flex-col gap-4 pb-1.5">
      <CaseHeader />

      <Alert v-if="actionError !== ''" variant="destructive" size="sm">
        <TriangleAlertIcon />
        <AlertDescription>{{ actionError }}</AlertDescription>
      </Alert>

      <!-- SMT 의뢰의 파트(§13.8) — 같은 건이 SMT 메뉴에도 있다. 이 Case 에는 자기 주문 · 고객이 없다. -->
      <SmtParentNotice v-if="detail !== null && detail.smtParent !== null" :parent="detail.smtParent" :caution="smtCaution" />
    </div>
    <CaseCustomerCard v-if="detail !== null" :customer="detail.customer" variant="adm" />
    <CaseSummary />
    <!-- 선적·배송 진입(피그마 「02-4-1 PCB_PCB선적배송 상세」) — 선적 상품 정보 → 선적·배송 현황이 이어지고,
         접힌 견적요청은 그 아래로 내린다(접힌 머리 줄이 두 표 사이를 끊지 않게). -->
    <ShipGoodsSection v-if="shipEntry" />
    <RfqSection v-if="!shipEntry" />
    <PoSection />
    <RfqSection v-if="shipEntry" />

    <!-- A/S 재발주 — 완료·출고 건 재생산 접수 → 협력사 회신 → 회차 발주서. 고객 클레임 신호·대리 접수도 여기(판정은 워크큐). -->
    <AsCasePanel
      v-if="detail !== null && specId !== null"
      :spec-id="specId"
      :collapsed="collapsed.has('as')"
      @expand="expandSection('as')"
    />

    <MailSection />

    <PoIssueDialog />
    <PoEditDialog />
    <PriceDialog />
    <AssignDialog />
    <ReplyDialog />
    <SelectDialog />
    <CaseExternalDialogs />
  </div>
</template>
