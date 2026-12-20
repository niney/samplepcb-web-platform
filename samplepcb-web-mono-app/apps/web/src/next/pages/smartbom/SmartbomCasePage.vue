<script setup lang="ts">
import { RotateCwIcon, TriangleAlertIcon } from '@lucide/vue';
import CaseCustomerCard from '@/next/components/common/CaseCustomerCard.vue';
import SmtEqCard from '@/next/components/smt/SmtEqCard.vue';
import SmtParentNotice from '@/next/components/smt/SmtParentNotice.vue';
import ConfirmPanel from '@/next/components/smartbom/ConfirmPanel.vue';
import PoPanel from '@/next/components/smartbom/PoPanel.vue';
import RfqPanel from '@/next/components/smartbom/RfqPanel.vue';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import CaseExternals from './case/CaseExternals.vue';
import CaseHeader from './case/CaseHeader.vue';
import CaseItemsSection from './case/CaseItemsSection.vue';
import CaseOrderSection from './case/CaseOrderSection.vue';
import MailSection from './case/MailSection.vue';
import ReviewPanel from './case/ReviewPanel.vue';
import ShipGoodsSection from './case/ShipGoodsSection.vue';
import CompletionDialog from './case/dialogs/CompletionDialog.vue';
import PartAddConfirmDialog from './case/dialogs/PartAddConfirmDialog.vue';
import PartRemoveConfirmDialog from './case/dialogs/PartRemoveConfirmDialog.vue';
import PartSelectionConfirmDialog from './case/dialogs/PartSelectionConfirmDialog.vue';
import QuoteClosingDialog from './case/dialogs/QuoteClosingDialog.vue';
import ReplyDialog from './case/dialogs/ReplyDialog.vue';
import ResendEmailDialog from './case/dialogs/ResendEmailDialog.vue';
import { provideSmartbomCase } from './case/useSmartbomCase';

// SmartBOM Case 상세 — docs/SMARTBOM_PARTNER_RFQ.md. 피그마 Samplepcb_Admin 「02-1-1 BOM_진행현황 상세」(2026-12-10) 배치:
// 머리 → 고객정보 → 주문현황(12단계 스텝퍼 · 주문 내역 · 고객 견적 · 주문 현황) → 협력사 견적요청 → 고객 확인 요청(SMT)/부품 확인 요청(D43)
// → 조달·발주서(D18) → 검토·고객 회신 → 관리자 품목 확인 → 보낸 메일. 섹션 사이 24px(PCB 상세와 같다).
// Case 삭제는 머리(PCB 와 같은 자리). 무관 파트에서 들어오면(?from=) 큰 섹션을 머리 줄만 남기고 접는다(§6.12 — AdmSection collapsed).
// 상태·조작은 case/useSmartbomCase(core·rfq·items·po·review)가 한 곳에 들고, 섹션 컴포넌트는 그리기만 한다.
const {
  detail,
  detailId,
  entry,
  detailQuery,
  detailNotFound,
  detailErrorMessage,
  retryDetail,
  caseNo,
  collapsed,
  expandSection,
  rfqs,
  rfqQuery,
  scopeItems,
  supplierComparisonTargetCount,
  sendOpen,
  compareOpen,
  rfqItemSelection,
  openRfqReply,
  reissueLink,
  rfqLinkNotice,
  rfqLinkError,
  reissueMagicLink,
  pos,
  poCoverage,
  poQuery,
  poError,
  canIssuePo,
  issueDisabledReason,
  poBusy,
  checkingPoId,
  openPoCreate,
  removePo,
  confirmSupplierPurchase,
  closePoRow,
  retryExternalPo,
  checkExternalPo,
  downloadPoImportFile,
  openShipment,
  openShortageRecovery,
} = provideSmartbomCase();

// 선적·배송 진입(피그마 「02-6-1 BOM_선적배송 상세」) — 주문현황 바로 아래로 선적 상품 정보 → 선적·배송 현황(발주 표)이
// 이어지고, 접힌 견적요청 · 확인 요청은 그 아래로 내린다(PCB 선적·배송 상세와 같은 순서). 섹션은 한 벌만 두고 순서만 바꾼다.
const shipEntry = entry === 'logistics';
type MidSection = 'ship' | 'rfq' | 'smtEq' | 'confirm' | 'po';
const midSections: MidSection[] = shipEntry ? ['ship', 'po', 'rfq', 'smtEq', 'confirm'] : ['rfq', 'smtEq', 'confirm', 'po'];
</script>

<template>
  <div class="flex flex-col gap-6">
    <div class="flex flex-col gap-4 pb-1.5">
      <CaseHeader />

      <p v-if="detailQuery.isLoading.value" class="text-muted-foreground flex items-center gap-2 text-sm">
        <Spinner />
        불러오는 중…
      </p>
      <p v-else-if="detailQuery.isError.value && detailNotFound" class="text-muted-foreground text-sm">진행 건을 찾을 수 없습니다.</p>
      <Alert v-else-if="detailQuery.isError.value" variant="destructive">
        <TriangleAlertIcon />
        <AlertDescription>
          <div class="flex flex-wrap items-center gap-3">
            <span>{{ detailErrorMessage }}</span>
            <Button variant="outline" size="sm" :disabled="detailQuery.isFetching.value" @click="void retryDetail()">
              <RotateCwIcon />
              {{ detailQuery.isFetching.value ? '다시 불러오는 중…' : '다시 시도' }}
            </Button>
          </div>
        </AlertDescription>
      </Alert>
      <p v-else-if="detail === null" class="text-muted-foreground text-sm">진행 건을 찾을 수 없습니다.</p>

      <!-- SMT 의뢰의 이행 파트(§13.6) — 이 Case 는 고객 주문이 없다. 결제 · 취소는 상위 SMT 주문을 따른다. -->
      <SmtParentNotice v-if="detail !== null && detail.smtParent !== null" :parent="detail.smtParent" />
    </div>

    <template v-if="detail !== null">
      <CaseCustomerCard :customer="detail.customer" variant="adm" />
      <CaseOrderSection />

      <template v-for="section in midSections" :key="section">
        <!-- 선적 상품 정보 — 선적·배송 진입에만(02-6-1) -->
        <ShipGoodsSection v-if="section === 'ship'" />

        <!-- 협력사 견적요청 — 무관 파트 진입 시 머리 줄만(§6.12) -->
        <RfqPanel
          v-else-if="section === 'rfq'"
          :rfqs="rfqs"
          :scope-items="scopeItems"
          :supplier-comparison-target-count="supplierComparisonTargetCount"
          :loading="rfqQuery.isLoading.value"
          :can-send="detail.status === 'reviewing'"
          :selected-item-count="rfqItemSelection.size"
          :busy="reissueLink.isPending.value"
          :action-notice="rfqLinkNotice"
          :action-error="rfqLinkError"
          :collapsed="collapsed.has('rfq')"
          @expand="expandSection('rfq')"
          @send="sendOpen = true"
          @compare="compareOpen = true"
          @reply="openRfqReply"
          @reissue-link="(rfq) => void reissueMagicLink(rfq)"
        />

        <!-- SMT 의뢰의 부품 파트(§13.9) — 「결제 후 부품 확인」(추가 결제 · 환불) 대신 SMT 의 고객 확인 요청으로 묻는다.
             고객이 결제한 것은 SMT 주문 한 줄이라 금액을 바꾸지 않는다. 회신은 SMT 주문내역에서 받는다. -->
        <SmtEqCard
          v-else-if="section === 'smtEq' && detail.smtParent !== null && detail.smtParent.odId !== null"
          :order-row-id="detail.smtParent.orderRowId"
          topic="parts"
          variant="adm"
        />

        <!-- 결제 후 부품 확인 요청(D43) — 주문이 있는 Case 에만. 발주 게이트와 맞물려 발주 바로 위에 둔다. -->
        <ConfirmPanel
          v-else-if="section === 'confirm' && detail.orderInfo !== null"
          :quote-id="detail.id"
          :usd-krw-rate="detail.usdKrwRateUsed"
          :case-label="`${caseNo} · ${detail.title}`"
          :collapsed="collapsed.has('confirm')"
          @expand="expandSection('confirm')"
        />

        <!-- 조달·발주서(D18) — 결제 확인 후. 선적·배송 진입이면 「선적·배송 현황」(협력사 국제 선적 줄 + 서류 카드). -->
        <div v-else-if="section === 'po'" class="flex flex-col gap-3">
          <PoPanel
            :pos="pos"
            :coverage="poCoverage"
            :loading="poQuery.isLoading.value"
            :can-issue="canIssuePo"
            :issue-disabled-reason="issueDisabledReason"
            :busy="poBusy"
            :checking-po-id="checkingPoId"
            :collapsed="collapsed.has('po')"
            :ship-entry="shipEntry"
            :quote-id="detailId ?? ''"
            @expand="expandSection('po')"
            @create="openPoCreate"
            @remove="(po) => void removePo(po)"
            @confirm-supplier="(po) => void confirmSupplierPurchase(po)"
            @close="(po) => void closePoRow(po)"
            @external="(po) => void retryExternalPo(po)"
            @check="(po) => void checkExternalPo(po)"
            @import-file="(po) => void downloadPoImportFile(po)"
            @shipment="openShipment"
            @recover="openShortageRecovery"
          />
          <Alert v-if="poError !== ''" variant="destructive" size="sm" role="alert">
            <AlertDescription>{{ poError }}</AlertDescription>
          </Alert>
        </div>
      </template>

      <!-- 검토·고객 회신 → 관리자 품목 확인 — 견적 담당 외 진입에선 둘 다 머리 줄만(가장 큰 몸통, §6.12). -->
      <ReviewPanel :collapsed="collapsed.has('review')" @expand="expandSection('review')" />
      <CaseItemsSection :collapsed="collapsed.has('items')" @expand="expandSection('items')" />

      <MailSection />
    </template>

    <CompletionDialog />
    <ResendEmailDialog />
    <QuoteClosingDialog />
    <PartAddConfirmDialog />
    <PartRemoveConfirmDialog />
    <ReplyDialog />
    <CaseExternals />
    <!-- 후보 서랍(CaseExternals) 위에 떠야 하므로 서랍보다 뒤에 둔다. -->
    <PartSelectionConfirmDialog />
  </div>
</template>
