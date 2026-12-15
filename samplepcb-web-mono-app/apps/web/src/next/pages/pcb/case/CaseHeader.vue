<script setup lang="ts">
import { computed } from 'vue';
import icBack from '@/assets/admin/case/ic-back.svg';
import icTrash from '@/assets/admin/ic-trash.svg';
import { Button } from '@/next/components/ui/button';
import StatusChip from '@/next/components/common/StatusChip.vue';
import { usePcbCaseContext } from './usePcbCase';

// Case 머리 — 피그마 「02-1-1 PCB_진행현황 상세」(2026-12-06): ← 제목(24px 굵게) · 견적번호(회색) · [견적서][견적 삭제].
// 제목은 주문이 있으면 "주문번호 (PCB n건)", 없으면 프로젝트명. 주문이 있으면 프로젝트명은 견적번호 옆에 회색으로 남는다.
// 상태 배지(견적 확정·주문됨·원가 소싱·장바구니)는 두지 않는다 — 아래 '주문현황' 섹션이 같은 것을 말한다(사용자 결정).
// 남기는 것은 할 일이 있을 때만 서는 경고·유도뿐: 두 축 불일치(협력 발주 없이 진행된 주문) · 배송 처리 · 직송 완료.
const {
  specId,
  detail,
  backTarget,
  axisMismatch,
  caseDirectShipCountry,
  completeDirectShip,
  openCustomerShip,
  estimateEnabled,
  estimateBlockedReason,
  estimateProjectId,
  deleteOpen,
  smtMask,
} = usePcbCaseContext();

/** 2026101100161244 → 20261011-00161244(날짜 · 일련번호). 모양이 다르면 그대로. */
const fmtOdId = (odId: string): string => (/^\d{16}$/.test(odId) ? `${odId.slice(0, 8)}-${odId.slice(8)}` : odId);
const title = computed(() => {
  const d = detail.value;
  if (d === null) return '';
  return d.order === null ? d.projectName : `${fmtOdId(d.order.odId)} (PCB ${String(d.order.orderPcbCount)}건)`;
});
const caption = computed(() => {
  const d = detail.value;
  const q = specId.value === null ? '' : `Q${String(specId.value)}`;
  return d !== null && d.order !== null && d.projectName !== '' ? `${q} · ${d.projectName}` : q;
});
</script>

<template>
  <header class="flex flex-wrap items-end gap-x-2.5 gap-y-2">
    <div class="flex min-w-0 items-center gap-3.25">
      <RouterLink :to="backTarget.to" class="shrink-0" :aria-label="backTarget.label" :title="backTarget.label">
        <img :src="icBack" alt="">
      </RouterLink>
      <h1 class="font-noto text-adm-title truncate text-2xl font-bold">{{ title }}</h1>
    </div>
    <span class="font-noto text-adm-ink-4 text-adm-caption min-w-0 truncate pb-0.75 font-medium">{{ caption }}</span>
    <!-- 견적서는 확정 전이어도 자리를 지킨다(비활성 + 사유 툴팁). 위험 버튼(삭제)은 그 오른쪽. SMT 의뢰의 메탈마스크는 고객에게
         견적서를 따로 내지 않는다(SMT 견적 하나다). -->
    <div v-if="specId !== null" class="ml-2.5 flex items-center gap-1.5">
      <Button
        v-if="!smtMask"
        variant="adm-outline"
        size="adm-xs"
        :disabled="!estimateEnabled"
        :title="estimateBlockedReason"
        @click="estimateProjectId = specId"
      >
        견적서
      </Button>
      <!-- 영구 삭제 — 차단을 푸는 곳(발주 취소·선적 취소)이 바로 이 화면이라 정리하고 곧장 지울 수 있게 둔다. -->
      <Button variant="adm-danger" size="adm-xs" @click="deleteOpen = true">
        <img :src="icTrash" alt="">
        견적 삭제
      </Button>
    </div>
    <!-- 두 축 불일치 — 주문(od)과 협력 트랙은 서로를 게이트하지 않는다. 강제로 막지 않는 대신 보이게 한다. -->
    <div v-if="axisMismatch !== null" class="ml-auto flex items-center gap-1.5">
      <StatusChip
        v-if="axisMismatch === 'shipped-without-po'"
        variant="warning"
        title="주문은 배송·완료까지 갔는데 협력사 발주 기록이 없습니다(레거시·수동 처리 건일 수 있습니다)"
      >
        협력 발주 없이 진행된 주문
      </StatusChip>
      <!-- 직송 건은 관리자가 보낼 실물이 없다 — 유도 액션이 [직송 완료](운송장 없이 완료 종결)로 바뀐다. -->
      <Button
        v-else-if="axisMismatch === 'received-not-delivered' && caseDirectShipCountry !== null"
        variant="adm-primary"
        size="adm-xs"
        :title="`직송(${caseDirectShipCountry}) 건 — 실물은 주문지로 직송됐습니다. 운송장 없이 완료로 종결하세요`"
        @click="void completeDirectShip()"
      >
        직송 완료 대기 · 직송 완료
      </Button>
      <Button
        v-else-if="axisMismatch === 'received-not-delivered'"
        variant="adm-primary"
        size="adm-xs"
        title="입고가 끝났는데 고객 주문 상태가 아직 배송 전입니다 — 운송장을 입력해 배송 처리하세요"
        @click="openCustomerShip"
      >
        배송 처리 대기 · 배송 처리
      </Button>
    </div>
  </header>
</template>
