<script setup lang="ts">
import { provide } from 'vue';
import { ADMIN_ORIGIN_KEY } from '@/next/lib/admin-origin';

// SMT 의뢰의 메탈마스크만 보는 자리(docs/SMARTSMT_INTEGRATION.md §19).
//
// 메탈마스크는 PCB 와 같은 프로세스라 화면을 따로 만들지 않는다 — 이 안에 놓인 PCB 화면은 출처 stencil 로 목록을 거르고,
// 이름 · 길 · 금액 표기를 메탈마스크의 것으로 바꿔 보인다(next/lib/pcb-track.ts). 쓰는 곳은 둘이다:
//   · 「메탈마스크」 메뉴 — router.ts 의 부모 라우트(안에 RouterView 를 그린다)
//   · SMT 메뉴의 단계 화면 — 메탈마스크 탭(slot 에 화면을 넣는다)
provide(ADMIN_ORIGIN_KEY, 'stencil');
</script>

<template>
  <slot><RouterView /></slot>
</template>
