<script setup lang="ts">
import ellipseFilled from '@/assets/admin/logo/ellipse6.svg';
import ellipseRingA from '@/assets/admin/logo/ellipse1.svg';
import ellipseRingB from '@/assets/admin/logo/ellipse5.svg';
import mark from '@/assets/admin/logo/mark.png';
import union from '@/assets/admin/logo/union.svg';
import unionLong from '@/assets/admin/logo/union1.svg';
import wordSprite from '@/assets/admin/logo/word-sprite.png';

// 사이드바 머리의 SamplePCB 로고(130×22) — 피그마 Samplepcb_Admin 「logo」(276:126575)를 그 짜임 그대로 옮긴다:
// 심볼 PNG 위에 점 9개·연결선 2개 벡터를 겹치고, 글자(SAMPLEPCB)는 두 줄 로고 이미지에서 아랫줄만 잘라 보인다.
// 자리·크기 값은 시안 좌표 그대로다(바꾸면 점이 심볼과 어긋난다).
</script>

<template>
  <span class="relative flex h-[22px] w-[130px] shrink-0 items-center justify-center" role="img" aria-label="SamplePCB">
    <span class="relative size-[22.096px] shrink-0">
      <img :src="mark" alt="" class="pointer-events-none absolute inset-0 size-full max-w-none object-bottom">
    </span>
    <span class="relative h-[16.259px] w-[107.904px] shrink-0">
      <span class="pointer-events-none absolute inset-0 overflow-hidden">
        <img
          :src="wordSprite"
          alt=""
          class="absolute top-[-623.66%] left-[-68.24%] h-[1265.5%] w-[190.53%] max-w-none"
        >
      </span>
    </span>
    <img :src="ellipseRingA" alt="" class="absolute top-[16.94px] left-[8.84px] block size-[4.419px] max-w-none">
    <img :src="ellipseRingB" alt="" class="absolute top-[0.74px] left-[8.84px] block size-[4.419px] max-w-none">
    <img :src="ellipseRingB" alt="" class="absolute top-[12.89px] left-[4.79px] block size-[4.419px] max-w-none">
    <img :src="ellipseFilled" alt="" class="absolute top-[12.89px] left-[13.26px] block size-[4.419px] max-w-none">
    <img :src="ellipseRingB" alt="" class="absolute top-[4.79px] left-[4.79px] block size-[4.419px] max-w-none">
    <img :src="ellipseFilled" alt="" class="absolute top-[4.79px] left-[13.26px] block size-[4.419px] max-w-none">
    <img :src="ellipseRingB" alt="" class="absolute top-[8.84px] left-[8.84px] block size-[4.419px] max-w-none">
    <img :src="ellipseFilled" alt="" class="absolute top-[8.84px] left-[17.31px] block size-[4.419px] max-w-none">
    <img :src="ellipseFilled" alt="" class="absolute top-[8.84px] left-[0.74px] block size-[4.419px] max-w-none">
    <img :src="union" alt="" class="absolute top-[7px] left-[15.47px] block h-[8.102px] w-[4.051px] max-w-none">
    <img :src="unionLong" alt="" class="absolute top-[2.95px] left-[7px] block h-[16.204px] w-[4.051px] max-w-none">
  </span>
</template>
