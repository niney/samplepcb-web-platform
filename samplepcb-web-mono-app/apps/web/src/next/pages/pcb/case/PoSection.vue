<script setup lang="ts">
import { ChevronDownIcon, ChevronRightIcon } from '@lucide/vue';
import { Button } from '@/next/components/ui/button';
import { Switch } from '@/next/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import AdmEmpty from '@/next/components/common/AdmEmpty.vue';
import AdmSection from '@/next/components/common/AdmSection.vue';
import PoRowGroup from './PoRowGroup.vue';
import { usePcbCaseContext } from './usePcbCase';

// 발주서 · EQ(스텐실: 고객문의사항) 섹션 — 결제(paid) 후 발행, EQ 승인/반려(스텐실: 확인/보완)는 관리자 몫.
// 모양은 피그마 「02-1-1 PCB_진행현황 상세」(2026-12-06): 제목 (건수) · 진행 설명 한 줄(단계 이름만 진하게) ·
// 검은 윗선 표. 열 폭 = 시안 고정 폭(300·100·250·150·120 + 동작) + 칸 사이 몫(약 108px), 상태는 앞 100px 안에서 가운데.
// 선적·배송 목록에서 들어오면(피그마 「02-4-1 PCB_PCB선적배송 상세」 276:125753) 같은 표가 「선적·배송 현황」이 된다 —
// 납기 대신 운송사·선적일·입고일(시안의 '도착 예정일'은 저장하는 값이 없어 실제 기록인 입고일로 — 사용자 결정),
// 시안 고정 폭(300·100·250·150·120·120·120 + 동작 141) + 칸 사이 몫(약 43px). 발행 단추는 이 단계에서 쓸 일이 없어 뺀다.
const {
  detail,
  collapsed,
  expandSection,
  isStencilCase,
  smtMask,
  adminPos,
  inLatestRound,
  olderRoundCount,
  olderRoundsCollapsed,
  latestPoCount,
  roundsExpanded,
  rfqsQuery,
  selectedPoRfq,
  rfqGate,
  openPoModal,
  proxyActionsOn,
  setProxyActions,
  poColCount,
  shipEntry,
} = usePcbCaseContext();
</script>

<template>
  <!-- 접힘은 진입 맥락(?from=)이 정한다 — 접힌 때만 [펼치기](옛 화면 동일). -->
  <AdmSection
    :title="shipEntry ? '선적·배송 현황' : `발주서·${isStencilCase ? '고객문의사항' : 'EQ'}`"
    :count="shipEntry ? null : adminPos.length"
    :ruled="false"
    :collapsed="detail !== null && collapsed.has('po')"
    @expand="expandSection('po')"
  >
    <template #title>
      <template v-if="shipEntry">선적<span class="font-normal">·</span>배송 현황</template>
      <template v-else>발주서<span class="font-normal">·</span>{{ isStencilCase ? '고객문의사항' : 'EQ' }}</template>
    </template>
    <template #actions>
      <!-- 협력사 몫 대행(승인요청·생산·발송 시작·첨부) 버튼은 기본으로 숨긴다 — 관리자 자신의 판정 버튼과 섞여
           잘못 누르기 쉽다. 포털 계정이 없는 조직의 줄은 스위치와 무관하게 보인다(대행이 유일한 길). -->
      <label
        class="text-adm-ink-3 text-adm-sm flex items-center gap-1.5 font-sans"
        title="협력사가 포털에서 하는 일(승인요청·생산 시작·완료·발송 시작·첨부)을 관리자가 대신 누르는 버튼입니다. 포털 계정이 없는 조직은 항상 보입니다."
      >
        <Switch :model-value="proxyActionsOn" aria-label="협력사 대행 동작 보기" data-pcb-proxy-switch @update:model-value="setProxyActions" />
        협력사 대행 동작 보기
        <span v-if="!proxyActionsOn" data-pcb-proxy-hidden>(숨김)</span>
      </label>
      <!-- 선정이 없으면 버튼이 안내로 바뀐다(누르면 RFQ 섹션의 선정 자리로 데려간다). -->
      <Button
        v-if="!shipEntry"
        :variant="selectedPoRfq === null ? 'adm-outline' : 'adm-primary'"
        size="adm-xs"
        :disabled="rfqGate === 'closed' || rfqsQuery.isPending.value"
        :title="rfqGate === 'closed'
          ? '완료·취소된 PCB 주문에는 발주서를 발행할 수 없습니다.'
          : rfqsQuery.isPending.value
            ? '협력사 선정 상태를 확인하는 중입니다.'
            : selectedPoRfq === null
              ? '발주 전에 협력사 선정이 필요합니다.'
              : '선정된 협력사로 발주서를 발행합니다.'"
        @click="void openPoModal()"
      >
        <span v-if="selectedPoRfq === null && !rfqsQuery.isPending.value" class="bg-adm-chip-warning size-1.5 rounded-full" />
        {{ rfqsQuery.isPending.value ? '협력사 확인 중' : selectedPoRfq === null ? '협력사 선정 필요' : '발주서 발행' }}
      </Button>
    </template>
    <template #description>
      <!-- 시안의 단계 이름(선적 대기·선적일 전달·선적 방법 선택·운송장 발급·배송 시작)은 화면 알약에 없는 말이라,
           관리자가 실제로 보게 될 상태 이름으로 쓴다(선적 줄 알약 · 머리의 [배송 처리]). -->
      <template v-if="shipEntry">
        생산이 끝나면 협력사가 출고예정일을 정해 선적을 요청합니다. <b class="text-adm-ink font-semibold">생산완료</b> →
        <b class="text-adm-ink font-semibold">선적 요청</b>(협력사 출고예정일 전달) →
        <b class="text-adm-ink font-semibold">운송서류·운송장 입력</b>(Case ID 요청이면 선적 줄의 카드) →
        <b class="text-adm-ink font-semibold">선적</b> → <b class="text-adm-ink font-semibold">국내도착</b> →
        <b class="text-adm-ink font-semibold">통관</b> → <b class="text-adm-ink font-semibold">완료</b>(입고 확인) →
        <b class="text-adm-ink font-semibold">고객 배송</b>
      </template>
      <template v-else-if="smtMask">
        발행은 SMT 주문의 결제(입금 확인) 후에만 가능합니다. <b class="text-adm-ink font-semibold">발주접수</b>(협력사가
        고객문의사항·사진·좌표파일(모두 선택) 등록) → <b class="text-adm-ink font-semibold">확인 요청</b> →
        <b class="text-adm-ink font-semibold">확인(관리자)</b> → <b class="text-adm-ink font-semibold">생산시작</b> →
        <b class="text-adm-ink font-semibold">생산완료</b> → 선적·입고. 입고를 확인하면 SMT 조립의 자재가 채워집니다.
      </template>
      <template v-else-if="isStencilCase">
        발행은 고객 결제(입금 확인) 후에만 가능합니다. 메탈마스크는 EQ 왕복이 없습니다 —
        <b class="text-adm-ink font-semibold">발주접수</b>(협력사가 좌표파일(필수)과 고객문의사항·사진(선택) 등록) →
        <b class="text-adm-ink font-semibold">확인 요청</b> → <b class="text-adm-ink font-semibold">확인(관리자)</b> →
        <b class="text-adm-ink font-semibold">생산시작</b> → <b class="text-adm-ink font-semibold">생산완료</b>. 확인이 끝나면
        좌표파일을 고객도 주문내역에서 내려받을 수 있습니다(별도 통보는 없습니다).
      </template>
      <template v-else>
        발행은 고객 결제(입금 확인) 후에만 가능합니다. <b class="text-adm-ink font-semibold">발주접수</b>(EQ 선택·Working 업로드 권장) →
        <b class="text-adm-ink font-semibold">EQ 승인요청</b> → (필요하면 EQ 줄의 [EQ 열기]로 고객 확인 — 문항 작성 → 고객 회신 →
        협력사 전달) → <b class="text-adm-ink font-semibold">EQ 승인(관리자)</b> → <b class="text-adm-ink font-semibold">생산시작</b> →
        <b class="text-adm-ink font-semibold">생산완료</b>
      </template>
      <template v-if="olderRoundsCollapsed"> · 현재 회차 {{ latestPoCount }}건(이전 회차 접힘)</template>
    </template>

    <Table variant="adm">
      <colgroup v-if="shipEntry">
        <col class="w-[357px]">
        <col class="w-[143px]">
        <col class="w-[294px]">
        <col class="w-[193px]">
        <col class="w-[163px]">
        <col class="w-[164px]">
        <col class="w-[163px]">
        <col>
      </colgroup>
      <colgroup v-else>
        <col class="w-[422px]">
        <col class="w-[208px]">
        <col class="w-[358px]">
        <col class="w-[258px]">
        <col class="w-[228px]">
        <col>
      </colgroup>
      <TableHeader ruled>
        <TableRow>
          <TableHead>협력사</TableHead>
          <TableHead><span class="block w-25 text-center">상태</span></TableHead>
          <TableHead>발주가</TableHead>
          <TableHead>조건/송금</TableHead>
          <template v-if="shipEntry">
            <TableHead>운송사</TableHead>
            <TableHead>선적일</TableHead>
            <TableHead>입고일</TableHead>
          </template>
          <TableHead v-else>납기</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <PoRowGroup v-for="po in adminPos.filter(inLatestRound)" :key="po.poId" :po="po" />
        <TableRow v-if="adminPos.length === 0">
          <TableCell :colspan="poColCount">
            <AdmEmpty class="-mx-3.5">
              발주서가 없습니다.<br>
              선정 후 결제가 확인되면 [발주서 발행]으로 시작하세요.
            </AdmEmpty>
          </TableCell>
        </TableRow>
        <!-- 이전 회차 토글 — RFQ 섹션과 같은 상태를 접고 편다. RFQ 표 하단에만 있으면 발주 쪽 접힘의
             출구가 안 보인다(재점검 08-10). -->
        <TableRow v-if="olderRoundCount > 0" class="h-10">
          <TableCell :colspan="poColCount">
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
