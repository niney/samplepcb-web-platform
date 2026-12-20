<script setup lang="ts">
import { PIC, PIC_IMAGE, TOOL } from './inspection-style';

// 검사성적서의 사진 칸 — 붙인 사진이 있으면 그 사진, 없으면 적는 동안에만 「＋ 사진 선택」을 보인다.
// 사진은 인증 헤더가 있어야 받을 수 있어 부모가 blob 주소(url)로 바꿔 준다 — 아직 받는 중이면 null.
defineProps<{
  /** 붙인 사진의 번호 — 없으면 빈 칸이다. */
  fileId: number | null;
  url: string | null;
  editable: boolean;
  /** 칸의 높이(mm). */
  height: number;
  /** 올리는 중 — 고르지 못하게 한다. */
  busy: boolean;
  label: string;
  testId?: string;
}>();
const emit = defineEmits<{ add: [file: File]; remove: [fileId: number] }>();

const onPick = (event: Event): void => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const [file] = input.files ?? [];
  input.value = '';
  if (file !== undefined) emit('add', file);
};
</script>

<template>
  <div :style="`${PIC}; height: ${String(height)}mm; position: relative`" :data-testid="testId" :data-file-id="fileId ?? ''">
    <template v-if="fileId !== null">
      <img v-if="url !== null" :src="url" :alt="label" :style="PIC_IMAGE">
      <span v-else>사진을 불러오는 중…</span>
      <button v-if="editable" type="button" :style="`${TOOL}; position: absolute; top: 1.5mm; right: 1.5mm`" :aria-label="`${label} 지우기`" data-testid="inspect-photo-remove" @click="emit('remove', fileId)">
        지우기
      </button>
    </template>
    <label v-else-if="editable" :style="`display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; cursor: ${busy ? 'wait' : 'pointer'}`">
      <input type="file" accept="image/jpeg,image/png,image/webp" hidden :disabled="busy" :aria-label="`${label} 고르기`" data-testid="inspect-photo-input" @change="onPick">
      <span>{{ busy ? '올리는 중…' : '＋ 사진 선택' }}</span>
    </label>
  </div>
</template>
