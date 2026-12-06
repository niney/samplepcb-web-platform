<script setup lang="ts">
import { Trash2Icon } from '@lucide/vue';
import trashIcon from '@/assets/admin/ic-trash.svg';
import Panel from '@/next/components/common/Panel.vue';
import { Button } from '@/next/components/ui/button';

// 선택 삭제 툴바 — 선택이 없어도 항상 보인다("체크하면 지울 수 있다"를 먼저 알린다, 2026-08-06).
// 바탕은 중립, 위험색은 버튼에만 — 그것도 실제로 고른 게 있을 때만 붉게 켠다.
// '선택 해제'는 두지 않는다(머리 체크박스가 같은 일을 한다).
//
// compact — 피그마 Samplepcb_Admin 목록(2026-12-06, PCB 진행현황부터): 안내 띠 없이 '삭제' 작은 단추 하나(높이 24 ·
// 붉은 테두리 · 휴지통 14px). 고른 게 없으면 흐리게 막는다. 몇 건을 고를지는 단추 이름(aria-label)·title 이 말한다.
withDefaults(defineProps<{ count: number; compact?: boolean }>(), { compact: false });
const emit = defineEmits<{ delete: [] }>();
</script>

<template>
  <Button
    v-if="compact"
    variant="adm-danger"
    size="adm-xs"
    :disabled="count === 0"
    :aria-label="`선택 ${count}건 영구 삭제`"
    :title="count === 0 ? '목록에서 견적을 체크하면 삭제할 수 있습니다' : `선택 ${count}건 영구 삭제`"
    @click="emit('delete')"
  >
    <img :src="trashIcon" alt="" class="size-3.5">
    삭제
  </Button>
  <Panel v-else muted class="flex flex-wrap items-center justify-between gap-3">
    <p class="text-muted-foreground text-sm">
      현재 페이지에서 견적을 체크해 함께 삭제할 수 있습니다.
      <span v-if="count > 0" class="text-foreground ml-1 font-medium">{{ count }}건 선택</span>
    </p>
    <Button
      :variant="count > 0 ? 'destructive' : 'outline'"
      size="sm"
      :disabled="count === 0"
      @click="emit('delete')"
    >
      <Trash2Icon />
      선택 {{ count }}건 영구 삭제
    </Button>
  </Panel>
</template>
