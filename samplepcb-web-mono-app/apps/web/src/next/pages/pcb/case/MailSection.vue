<script setup lang="ts">
import { Button } from '@/next/components/ui/button';
import AdmSection from '@/next/components/common/AdmSection.vue';
import MailLogList from '@/next/components/common/MailLogList.vue';
import { usePcbCaseContext } from './usePcbCase';

// 보낸 메일 — 이 Case 컨텍스트의 발송 이력(전 채널 원장 임베드). 조회용이라 기본 접힘, 화면 맨 아래.
// 모양은 다른 섹션과 같은 평평한 덩어리(피그마 「02-1-1」에는 없는 섹션 — 사용자 결정으로 남김).
const { specId, mailLogOpen } = usePcbCaseContext();
</script>

<template>
  <AdmSection title="보낸 메일" :collapsed="!mailLogOpen" @expand="mailLogOpen = true">
    <template #actions>
      <Button variant="adm-outline" size="adm-xs" @click="mailLogOpen = false">접기</Button>
    </template>
    <div class="pt-3">
      <MailLogList v-if="specId !== null" :fixed="{ refType: 'pcb_spec', refId: String(specId) }" :page-size="10" />
    </div>
  </AdmSection>
</template>
