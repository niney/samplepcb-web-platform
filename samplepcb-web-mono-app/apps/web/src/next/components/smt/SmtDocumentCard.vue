<script setup lang="ts">
import { computed } from 'vue';
import type { AdminCaseCustomerType, AdminEstimateCompanyType } from '@sp/api-contract';
import SectionCard from '@/next/components/common/SectionCard.vue';
import type { SmtDocumentView } from './smt-document';

// 「예상 견적 — 통합 견적서」 카드 — smteyes [예상 견적] 창의 통합 견적서 머리(의뢰 이름 · 견적번호 · 견적일자 · 유효기간 ·
// 수신 · 공급자)와 Remark(납기 · 비고 · 결제계좌)(docs/SMARTSMT_INTEGRATION.md §12.13). 표는 바로 아래 견적서 표다.
// 수신 = 견적서 주인의 회원 정보(SmartSMT 로그인 인계와 같은 규칙), 공급자 · 결제계좌 = 쇼핑몰 기본환경설정 — 상세 API 가 채운다.
const props = defineProps<{
  doc: SmtDocumentView;
  recipient: AdminCaseCustomerType | null;
  supplier: AdminEstimateCompanyType | null;
  ownerMbId: string | null;
  ownerName: string | null;
}>();

interface Field {
  key: string;
  label: string;
  value: string;
  /** 'muted' = 값이 없다는 말, 'warn' = 확인할 값. */
  tone?: 'muted' | 'warn' | undefined;
}

const orDash = (value: string | null | undefined): string => (value === null || value === undefined || value.trim() === '' ? '—' : value);

const headFields = computed<Field[]>(() => [
  { key: 'title', label: '의뢰 이름', value: orDash(props.doc.title) },
  { key: 'quoteId', label: '견적번호', value: orDash(props.doc.quoteId) },
  { key: 'quoteDate', label: '견적일자', value: orDash(props.doc.quoteDate) },
  { key: 'valid', label: '유효기간', value: '견적서에 없음', tone: 'muted' },
]);

const recipientFields = computed<Field[]>(() => {
  const r = props.recipient;
  if (r === null) {
    const why = props.ownerMbId === null ? '견적서에 주인 아이디가 없습니다' : '회원 정보를 찾지 못했습니다(탈퇴 · 차단 또는 회원 아님)';
    return [
      { key: 'name', label: '이름', value: orDash(props.ownerName) },
      { key: 'why', label: '회원 정보', value: why, tone: 'muted' },
    ];
  }
  return [
    { key: 'company', label: '회사명', value: orDash(r.companyName) },
    { key: 'name', label: '이름', value: orDash(r.name) },
    { key: 'phone', label: '연락처', value: orDash(r.phone) },
    { key: 'email', label: 'E-mail', value: orDash(r.email) },
  ];
});

const supplierFields = computed<Field[]>(() => {
  const s = props.supplier;
  if (s === null) return [{ key: 'why', label: '공급자', value: '쇼핑몰 기본환경설정을 읽지 못했습니다', tone: 'muted' }];
  return [
    { key: 'name', label: '상호', value: orDash(s.name) },
    { key: 'owner', label: '대표자', value: orDash(s.owner) },
    { key: 'addr', label: '주소', value: s.addr.trim() === '' ? '—' : `${s.zip.trim() === '' ? '' : `(${s.zip}) `}${s.addr}` },
    { key: 'tel', label: '연락처', value: orDash(s.tel) },
    { key: 'manager', label: '담당자', value: orDash(s.managerName) },
    { key: 'email', label: 'E-mail', value: orDash(s.managerEmail) },
  ];
});

const remarkFields = computed<Field[]>(() => {
  const { dueDate, dueDays, remark, remarkWarn } = props.doc;
  const dueText =
    dueDate === null
      ? '—'
      : dueDays === null || dueDays === 0
        ? dueDate
        : `${dueDate} (견적일보다 ${String(Math.abs(dueDays))}일 ${dueDays < 0 ? '앞' : '뒤'})`;
  const fields: Field[] = [
    { key: 'due', label: '희망 납품일', value: dueText, tone: dueDays !== null && dueDays < 0 ? 'warn' : undefined },
    { key: 'remark', label: '비고', value: orDash(remark) },
  ];
  if (remarkWarn.trim() !== '') fields.push({ key: 'warn', label: '주의 문구', value: remarkWarn, tone: 'warn' });
  fields.push({ key: 'bank', label: '결제계좌', value: orDash(props.supplier?.bankAccount) });
  return fields;
});

const groups = computed(() => [
  { key: 'recipient', title: '수신', fields: recipientFields.value },
  { key: 'supplier', title: '공급자', fields: supplierFields.value },
  { key: 'remark', title: 'Remark', fields: remarkFields.value },
]);
const toneClass = (field: Field): string =>
  field.tone === 'muted' ? 'text-muted-foreground' : field.tone === 'warn' ? 'text-warning font-medium' : '';
</script>

<template>
  <SectionCard data-testid="smt-document">
    <template #title>예상 견적 — 통합 견적서</template>
    <template #meta>확정 견적은 담당자 검토 후 안내됩니다</template>

    <dl class="grid grid-cols-2 gap-x-6 gap-y-3 lg:grid-cols-4" data-testid="smt-document-head">
      <div v-for="field in headFields" :key="field.key" class="flex min-w-0 flex-col gap-0.5">
        <dt class="text-muted-foreground text-xs">{{ field.label }}</dt>
        <dd class="truncate text-sm font-medium" :class="toneClass(field)" :title="field.value">{{ field.value }}</dd>
      </div>
    </dl>

    <div class="grid gap-6 lg:grid-cols-3">
      <section v-for="group in groups" :key="group.key" class="flex flex-col gap-1.5" :data-testid="`smt-document-${group.key}`">
        <h3 class="text-muted-foreground text-xs font-medium">{{ group.title }}</h3>
        <dl class="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1 text-sm">
          <template v-for="field in group.fields" :key="field.key">
            <dt class="text-muted-foreground">{{ field.label }}</dt>
            <dd class="min-w-0 break-words" :class="toneClass(field)">{{ field.value }}</dd>
          </template>
        </dl>
      </section>
    </div>
    <p class="text-muted-foreground text-xs">
      수신은 견적서 주인의 지금 회원 정보(SmartSMT 로그인 인계와 같은 규칙), 공급자 · 결제계좌는 쇼핑몰 기본환경설정입니다 — 견적서에는 이 칸들이 없습니다.
      희망 납품일은 smteyes 에서 「출고예정일」 · 「납기」로 보입니다. 세부 견적서(BOM · SMT …)는 아래 견적서 표와 부품 줄입니다.
    </p>
  </SectionCard>
</template>
