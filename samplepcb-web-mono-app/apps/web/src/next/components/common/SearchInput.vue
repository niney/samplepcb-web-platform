<script setup lang="ts">
import type { HTMLAttributes } from 'vue';
import { SearchIcon } from '@lucide/vue';
import { Button } from '@/next/components/ui/button';
import { Input } from '@/next/components/ui/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/next/components/ui/input-group';
import { cn } from '@/next/lib/utils';

// 제출형 검색 — 타이핑마다 조회하지 않고 Enter 로 확정한다(2만 건 목록이라 키 입력마다 쿼리를
// 보내지 않는다). v-model 은 입력 중인 글자, search 는 확정 신호. 폭은 class 로 덮어쓴다(cn 병합 —
// 기본 sm:w-64 와 겹치는 값은 넘긴 쪽이 이긴다).
//
// variant="boxed" — 피그마 Samplepcb_Admin 목록 검색(2026-12-06, PCB 진행현황부터): 돋보기 없는 입력 상자(234×36 ·
// 테두리 #d9d9d9) 오른쪽에 파란 'Search' 단추를 10px 띄워 둔다. Enter 와 단추가 같은 확정 신호를 낸다.
const props = defineProps<{ placeholder: string; class?: HTMLAttributes['class']; variant?: 'default' | 'boxed' }>();
const model = defineModel<string>({ required: true });
const emit = defineEmits<{ search: [] }>();

const onInput = (value: string | number): void => {
  model.value = String(value);
};
</script>

<template>
  <form
    v-if="variant === 'boxed'"
    role="search"
    :class="cn('flex w-full items-center gap-2.5 sm:w-auto', props.class)"
    @submit.prevent="emit('search')"
  >
    <Input
      :model-value="model"
      type="search"
      :placeholder="placeholder"
      :aria-label="placeholder"
      variant="adm"
      class="min-w-0 flex-1 sm:w-[234px] sm:flex-none"
      @update:model-value="onInput"
    />
    <Button type="submit" variant="adm-action" size="adm-md" class="shrink-0">
      Search
    </Button>
  </form>
  <form v-else role="search" :class="cn('w-full sm:w-64', props.class)" @submit.prevent="emit('search')">
    <InputGroup>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        :model-value="model"
        type="search"
        :placeholder="placeholder"
        :aria-label="placeholder"
        @update:model-value="onInput"
      />
    </InputGroup>
  </form>
</template>
