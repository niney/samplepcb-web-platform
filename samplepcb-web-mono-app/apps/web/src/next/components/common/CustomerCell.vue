<script setup lang="ts">
import { computed } from 'vue';
import type { AdminSmtTagType } from '@sp/api-contract';
import SmtTagLink from '@/next/components/smt/SmtTagLink.vue';

// PCB 목록의 '고객명' 한 칸 — 사람 이름을 앞세우고 로그인 아이디를 작게 병기한다(2026-08-12 결정).
// 아이디만 두면 누구 건인지 모르고, 이름만 두면 동명이인·이름 없는 건에서 식별이 끊긴다.
// 이름은 말줄임(줄바꿈하면 열 많은 화면에서 글자 단위로 쪼개진다), 전체는 title 로 남긴다.
// 이름의 정본은 서버(lib/pcb-customer) — 화면은 빈 값을 어떻게 부를지만 정한다.
//
// SMT 의뢰의 파트(docs/SMARTSMT_INTEGRATION.md §13.8)는 [SMT] 표지를 앞에 단다 — 같은 건이 SMT 메뉴에도 있다는 뜻이고,
// 누르면 그 의뢰로 간다(돌아올 주소를 실어 보낸다). 그 Case 에는 고객이 없어 의뢰한 고객의 아이디를 쓴다.
const props = defineProps<{ name: string; mbId: string | null; smt?: AdminSmtTagType | null }>();

const tag = computed(() => props.smt ?? null);
const shownMbId = computed(() => props.mbId ?? tag.value?.ownerMbId ?? null);
const shownName = computed(() => (props.name !== '' ? props.name : (tag.value?.ownerName ?? '').trim()));
</script>

<template>
  <span class="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5">
    <SmtTagLink v-if="tag !== null" :smt="tag" />
    <span v-if="shownName !== ''" class="max-w-56 truncate font-medium" :title="shownName">{{ shownName }}</span>
    <span v-else class="text-muted-foreground">이름 없음</span>
    <span class="text-muted-foreground text-xs whitespace-nowrap">{{ shownMbId ?? '비회원' }}</span>
  </span>
</template>
