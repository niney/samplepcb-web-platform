<script setup lang="ts">
import { computed } from 'vue';
import { DownloadIcon } from '@lucide/vue';
import { SMARTSMT_FILE_PARTS, SMARTSMT_FILE_PART_LABELS, smartsmtLabel, type AdminSmtQuoteFileType } from '@sp/api-contract';
import { Button } from '@/next/components/ui/button';
import NoticeBand from '@/next/components/common/NoticeBand.vue';
import Panel from '@/next/components/common/Panel.vue';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { smtBytes } from './smt-format';

// 발주 자료 — 협력사에 보낼 때 찾는 원본 셋(제조 파일 · BOM · 좌표 파일)만 바로 받는다(docs/SMARTSMT_INTEGRATION.md §21).
// 동봉 파일 전부와 대조 결과는 「견적」 탭의 「동봉 파일」에 있다.
const props = defineProps<{ files: readonly AdminSmtQuoteFileType[]; error: string }>();
const emit = defineEmits<{ download: [file: AdminSmtQuoteFileType] }>();

const shown = computed(() => SMARTSMT_FILE_PARTS.flatMap((part) => props.files.filter((file) => file.part === part)));
</script>

<template>
  <SectionCard title="발주 자료" data-testid="smt-po-files">
    <template #meta>고객이 보낸 파일</template>
    <template #notice>
      <NoticeBand v-if="error !== ''" tone="destructive" role="alert">{{ error }}</NoticeBand>
    </template>
    <p v-if="shown.length === 0" class="text-muted-foreground text-sm">받은 파일이 없습니다.</p>
    <div v-else class="grid gap-2 lg:grid-cols-3">
      <Panel v-for="file in shown" :key="file.part" class="flex items-center gap-3" :data-testid="`smt-po-file-${file.part}`">
        <div class="min-w-0 flex-1">
          <p class="text-muted-foreground text-xs">{{ smartsmtLabel(SMARTSMT_FILE_PART_LABELS, file.part) }}</p>
          <p class="truncate text-sm font-medium" :title="file.name ?? ''">{{ file.name ?? '—' }}</p>
        </div>
        <span class="text-muted-foreground shrink-0 text-xs tabular-nums">{{ smtBytes(file.bytes) }}</span>
        <Button v-if="file.fileId !== null" variant="outline" size="xs" :aria-label="`${file.name ?? file.part} 내려받기`" @click="emit('download', file)">
          <DownloadIcon />
          받기
        </Button>
        <span v-else class="text-muted-foreground shrink-0 text-xs">파일 없음</span>
      </Panel>
    </div>
  </SectionCard>
</template>
