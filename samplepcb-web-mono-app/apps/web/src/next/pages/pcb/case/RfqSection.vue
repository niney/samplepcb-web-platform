<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue';
import { ChevronDownIcon, ChevronRightIcon } from '@lucide/vue';
import icCopy from '@/assets/admin/case/ic-copy.svg';
import icLink from '@/assets/admin/case/ic-link.svg';
import { pcbMoneyWithSub, pcbKrwSuffix } from '@/lib/pcb-money';
import { Button } from '@/next/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { rfqStatusBadge } from './case-badges';
import { dateOnly, rateNote } from './case-core';
import { usePcbCaseContext } from './usePcbCase';

// 협력사 견적요청(RFQ) 섹션 — 배정 diff·대리 회신·선정/해제·매직링크. 무관 파트 진입이면 머리 줄만 남기고 접는다.
// 모양은 피그마 「02-1-1 PCB_진행현황 상세」(2026-12-06): 제목 (건수) + 파란 [협력사 견적요청 변경], 검은 윗선 표.
// 열 폭은 시안의 고정 폭(300·100·250·150·150·120 + 동작)에 칸 사이 몫(약 54px)을 더한 것 — 시안은 열 사이를
// 고르게 벌린다(justify-between). 상태 칸은 앞 100px 안에서 가운데.
const {
  detail,
  collapsed,
  expandSection,
  rfqSectionEl,
  poSelectionGuide,
  adminRows,
  childrenOf,
  inLatestRound,
  olderRoundCount,
  roundsExpanded,
  rfqGate,
  rfqGateNote,
  openAssign,
  editableRow,
  deliverySignal,
  openSelect,
  submitUnselect,
  copyMagicLink,
  reissueMagicLink,
  copiedRfqId,
  replyTarget,
} = usePcbCaseContext();

// guidePoSelection 이 이 섹션으로 스크롤·포커스한다 — 실제 DOM 요소를 컨텍스트에 꽂아 둔다
// (AdmSection 인스턴스면 그 루트 요소).
const bindSection = (el: Element | ComponentPublicInstance | null): void => {
  const node: unknown = el !== null && !(el instanceof Element) ? el.$el : el;
  rfqSectionEl.value = node instanceof HTMLElement ? node : null;
};
</script>

<template>
  <!-- 접힘은 진입 맥락(?from=)이 정한다 — 접힌 때만 [펼치기]를 두고, 펼친 뒤 다시 접는 동작은 없다(옛 화면 동일). -->
  <AdmSection
    :ref="bindSection"
    title="협력사 견적요청"
    :count="adminRows.length"
    :ruled="false"
    :collapsed="detail !== null && collapsed.has('rfq')"
    tabindex="-1"
    class="scroll-mt-4 focus:outline-none"
    @expand="expandSection('rfq')"
  >
    <template #actions>
      <Button
        data-pcb-rfq-assign
        variant="adm-primary"
        size="adm-xs"
        :disabled="rfqGate !== 'ok'"
        :title="rfqGateNote"
        @click="openAssign"
      >
        협력사 견적요청 {{ adminRows.length > 0 ? '변경' : '보내기' }}
      </Button>
    </template>
    <template v-if="poSelectionGuide !== '' || rfqGate !== 'ok'" #description>
      <span v-if="poSelectionGuide !== ''" role="alert" class="text-adm-chip-warning block font-medium">{{ poSelectionGuide }}</span>
      <span v-if="rfqGate !== 'ok'" class="text-adm-chip-warning block">{{ rfqGateNote }}</span>
    </template>

    <Table variant="adm">
      <colgroup>
        <col class="w-[368px]">
        <col class="w-[154px]">
        <col class="w-[304px]">
        <col class="w-[204px]">
        <col class="w-[204px]">
        <col class="w-[174px]">
        <col>
      </colgroup>
      <TableHeader ruled>
        <TableRow>
          <TableHead>협력사</TableHead>
          <TableHead><span class="block w-25 text-center">상태</span></TableHead>
          <TableHead>회신 견적가</TableHead>
          <TableHead>납기(제시 → 회신)</TableHead>
          <TableHead>메모</TableHead>
          <TableHead>회신일</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <template v-for="row in adminRows.filter(inLatestRound)" :key="row.rfqId">
          <TableRow class="h-12.5">
            <TableCell>
              <p class="flex items-center gap-1.5 text-sm">
                {{ row.partnerName }}
                <StatusChip v-if="row.reorderRound > 0" variant="danger">{{ row.reorderRound }}차</StatusChip>
              </p>
              <p v-if="row.childCount > 0" class="text-adm-link text-xs">
                MD 경유 · 하위 {{ row.childQuotedCount }}/{{ row.childCount }} 회신
                <span v-if="row.marginRate !== null"> · 마진 {{ row.marginRate }}%</span>
              </p>
            </TableCell>
            <TableCell>
              <span class="flex w-25 justify-center">
                <StatusChip :variant="rfqStatusBadge(row.status).variant">{{ rfqStatusBadge(row.status).label }}</StatusChip>
              </span>
            </TableCell>
            <TableCell class="leading-4 whitespace-nowrap tabular-nums">
              <span class="text-sm font-bold">{{ pcbMoneyWithSub(row.currency, row.priceOriginal, row.subCurrency, row.subPriceOriginal) }}</span>
              <span class="text-adm-ink-4 ml-1 text-xs">
                {{ pcbKrwSuffix(row.currency, row.krwAmount) }}{{ rateNote(row.currency, row.krwAmount, row.exchangeRate, '선정 시점') }}
              </span>
            </TableCell>
            <TableCell class="text-adm-ink-2 text-sm leading-4">
              <span class="inline-flex flex-wrap items-center gap-1.5">
                {{ dateOnly(row.suggestedDeliveryDate) }} → {{ dateOnly(row.quotedDeliveryDate) }}
                <StatusChip v-if="deliverySignal(row) !== null" :variant="deliverySignal(row)?.variant ?? 'secondary'">
                  {{ deliverySignal(row)?.label }}
                </StatusChip>
              </span>
            </TableCell>
            <TableCell class="max-w-50 truncate text-sm" :title="row.memo ?? ''">{{ row.memo ?? '-' }}</TableCell>
            <TableCell class="text-adm-ink-2 text-sm leading-4">{{ dateOnly(row.respondedAt) }}</TableCell>
            <TableCell>
              <span class="flex flex-wrap items-center justify-end gap-2">
                <Button v-if="editableRow(row)" data-pcb-rfq-reply variant="adm-outline" size="adm-xs" @click="replyTarget = row">
                  대리 회신
                </Button>
                <Button v-if="row.status === 'quoted'" data-pcb-rfq-select variant="adm-primary" size="adm-xs" @click="openSelect(row)">선정</Button>
                <Button v-if="row.status === 'selected'" variant="adm-soft" size="adm-xs" @click="void submitUnselect(row)">
                  선정 해제
                </Button>
                <Button
                  v-if="row.magicToken !== null"
                  variant="adm-outline"
                  size="adm-xs"
                  title="무로그인 회신 링크 복사"
                  @click="void copyMagicLink(row)"
                >
                  <img :src="icCopy" alt="">
                  {{ copiedRfqId === row.rfqId ? '복사됨!' : '복사' }}
                </Button>
                <Button variant="adm-outline" size="adm-xs" title="매직링크 재발급(기존 링크 무효화)" @click="void reissueMagicLink(row)">
                  <img :src="icLink" alt="">
                  재발급
                </Button>
              </span>
            </TableCell>
          </TableRow>
          <!-- MD 하위 트랙(읽기전용 — 조작은 MD 포털 몫) -->
          <TableRow v-if="childrenOf(row.partnerId).length > 0">
            <TableCell :colspan="7" class="bg-adm-sub">
              <div class="py-3 pl-4.5">
                <p class="text-adm-link text-xs font-medium">하위 협력사 회신(MD {{ row.partnerName }} 경유)</p>
                <div class="mt-1 grid gap-1">
                  <div
                    v-for="child in childrenOf(row.partnerId)"
                    :key="child.rfqId"
                    class="text-adm-ink-3 flex flex-wrap items-center gap-2 text-xs"
                  >
                    <StatusChip :variant="rfqStatusBadge(child.status).variant">{{ rfqStatusBadge(child.status).label }}</StatusChip>
                    <span class="text-adm-ink font-medium">{{ child.partnerName }}</span>
                    <span class="tabular-nums">
                      {{ pcbMoneyWithSub(child.currency, child.priceOriginal, child.subCurrency, child.subPriceOriginal) }}
                    </span>
                    <span>납기 {{ dateOnly(child.quotedDeliveryDate) }}</span>
                  </div>
                </div>
              </div>
            </TableCell>
          </TableRow>
        </template>
        <TableRow v-if="adminRows.length === 0">
          <TableCell :colspan="7">
            <AdmEmpty class="-mx-3.5">
              아직 배정된 협력사가 없습니다.<br>
              [협력사 견적요청 보내기]로 시작하세요.
            </AdmEmpty>
          </TableCell>
        </TableRow>
        <!-- 이전 회차(A/S 재발주) — 지나간 흔적은 지우지 않고 접어 둔다. 카운트는 발주·견적 합산이라
               라벨에 축을 명시한다(발주서 섹션에도 같은 토글). -->
        <TableRow v-if="olderRoundCount > 0" class="h-10">
          <TableCell :colspan="7">
            <Button variant="adm-outline" size="adm-xs" @click="roundsExpanded = !roundsExpanded">
              <ChevronDownIcon v-if="roundsExpanded" class="size-3.5" />
              <ChevronRightIcon v-else class="size-3.5" />
              {{ roundsExpanded ? '이전 회차 접기' : `이전 회차 발주·견적 ${String(olderRoundCount)}건 보기` }}
            </Button>
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  </AdmSection>
</template>
