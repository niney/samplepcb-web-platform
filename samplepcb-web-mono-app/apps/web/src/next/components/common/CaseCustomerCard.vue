<script setup lang="ts">
import type { AdminCaseCustomerType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import AdmSection from '@/next/components/common/AdmSection.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import StatusChip from '@/next/components/common/StatusChip.vue';

// Case 상세의 '고객 정보' 카드 — 옛 components/admin/AdminCaseCustomerCard.vue 의 짝.
// 정보원이 둘이라 출처를 밝힌다: 주문이 있으면 주문 시점 정보(od 스냅샷), 없으면 견적 신청자.
// variant='adm' = 피그마 「02-1-1 PCB_진행현황 상세」의 '고객정보'(2026-12-06) — 검은 윗선 아래 네 칸 한 줄(66px),
// 이름·아이디는 "이름(아이디)" 한 덩어리. 출처는 주문 시점 정보일 때만 머리 오른쪽에 알린다(견적 신청자가 기본).
const props = defineProps<{
  customer: AdminCaseCustomerType | null;
  variant?: 'card' | 'adm';
}>();

const displayValue = (value: string | null): string => {
  const normalized = value?.trim() ?? '';
  return normalized === '' ? '-' : normalized;
};
const nameWithId = (c: AdminCaseCustomerType): string =>
  `${displayValue(c.name)}(${c.mbId ?? '비회원'})`;
</script>

<template>
  <AdmSection v-if="props.variant === 'adm'" title="고객정보" role="region" aria-label="고객 정보">
    <template v-if="customer !== null && customer.source === 'order_snapshot'" #actions>
      <StatusChip variant="secondary">주문 시점 정보</StatusChip>
    </template>
    <!-- 첫 칸만 24px 넓다(시안 426 · 402 · 402 · 402) -->
    <dl v-if="customer !== null" class="font-noto grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-[426fr_402fr_402fr_402fr]">
      <div class="border-adm-line-strong flex h-16.5 min-w-0 flex-col justify-center gap-0.5 border-b px-3">
        <dt class="text-adm-ink-4 text-adm-sm leading-4">회사명</dt>
        <dd class="text-adm-ink truncate text-sm" :title="customer.companyName ?? ''">{{ displayValue(customer.companyName) }}</dd>
      </div>
      <div class="border-adm-line-strong flex h-16.5 min-w-0 flex-col justify-center gap-0.5 border-b px-3">
        <dt class="text-adm-ink-4 text-adm-sm leading-4">이름/회원ID</dt>
        <dd class="text-adm-ink truncate text-sm" :title="nameWithId(customer)">{{ nameWithId(customer) }}</dd>
      </div>
      <div class="border-adm-line-strong flex h-16.5 min-w-0 flex-col justify-center gap-0.5 border-b px-3">
        <dt class="text-adm-ink-4 text-adm-sm leading-4">연락처</dt>
        <dd class="text-adm-ink truncate text-sm tabular-nums">{{ displayValue(customer.phone) }}</dd>
      </div>
      <div class="border-adm-line-strong flex h-16.5 min-w-0 flex-col justify-center gap-0.5 border-b px-3">
        <dt class="text-adm-ink-4 text-adm-sm leading-4">이메일</dt>
        <dd class="text-adm-ink truncate text-sm" :title="customer.email ?? ''">{{ displayValue(customer.email) }}</dd>
      </div>
    </dl>
    <p v-else class="border-adm-line-strong text-adm-ink-4 font-noto border-b px-3 py-6 text-sm">저장된 신청자 정보가 없습니다.</p>
  </AdmSection>

  <SectionCard v-else title="고객 정보" role="region" aria-label="고객 정보">
    <template v-if="customer !== null" #actions>
      <Badge :variant="customer.source === 'order_snapshot' ? 'info' : 'secondary'">
        {{ customer.source === 'order_snapshot' ? '주문 시점 정보' : '견적 신청자' }}
      </Badge>
    </template>

    <dl v-if="customer !== null" class="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
      <div class="min-w-0">
        <dt class="text-muted-foreground text-xs">회사명</dt>
        <dd class="mt-0.5 truncate font-medium" :title="customer.companyName ?? ''">
          {{ displayValue(customer.companyName) }}
        </dd>
      </div>
      <div class="min-w-0">
        <dt class="text-muted-foreground text-xs">이름 · 회원 ID</dt>
        <dd class="mt-0.5 min-w-0">
          <span class="font-medium">{{ displayValue(customer.name) }}</span>
          <span v-if="customer.mbId !== null" class="text-muted-foreground ml-1 text-xs break-all">
            {{ customer.mbId }}
          </span>
          <span v-else class="text-muted-foreground ml-1 text-xs">비회원</span>
        </dd>
      </div>
      <div class="min-w-0">
        <dt class="text-muted-foreground text-xs">연락처</dt>
        <dd class="mt-0.5 tabular-nums">{{ displayValue(customer.phone) }}</dd>
      </div>
      <div class="min-w-0">
        <dt class="text-muted-foreground text-xs">이메일</dt>
        <dd class="mt-0.5 break-all">{{ displayValue(customer.email) }}</dd>
      </div>
    </dl>

    <p v-else class="text-muted-foreground text-sm">저장된 신청자 정보가 없습니다.</p>
  </SectionCard>
</template>
