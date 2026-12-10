<script setup lang="ts">
import AdmSection from '@/next/components/common/AdmSection.vue';
import MailLogList from '@/next/components/common/MailLogList.vue';
import { Button } from '@/next/components/ui/button';
import { useSmartbomCaseContext } from './useSmartbomCase';

// 보낸 메일 — 이 Case 컨텍스트의 발송 이력(§6.19 후속, 전 채널 원장 임베드). 조회용이라 기본 접힘, 화면 맨 아래.
// 모양은 PCB Case 상세와 같은 평평한 덩어리(피그마 「02-1-1 BOM_진행현황 상세」에는 없는 섹션 — PCB 와 같이 남긴다).
const { detailId, mailLogOpen } = useSmartbomCaseContext();
</script>

<template>
  <AdmSection title="보낸 메일" :collapsed="!mailLogOpen" @expand="mailLogOpen = true">
    <template #actions>
      <Button variant="adm-outline" size="adm-xs" @click="mailLogOpen = false">접기</Button>
    </template>
    <div class="pt-3">
      <MailLogList v-if="detailId !== null" :fixed="{ refType: 'bom_quote', refId: detailId }" :page-size="10" />
    </div>
  </AdmSection>
</template>
