<script setup lang="ts">
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import type { SmtReviewDraft } from './smt-review-draft';

// 견적 확정의 단추 셋 — [SmartSMT 금액으로 되돌리기] [임시 저장] [확정]. 「견적 확정」 표의 바닥과 오른쪽 「견적 확정」 패널이 같이 쓴다
// (docs/SMARTSMT_INTEGRATION.md §12.21). 입력 상태(draft)는 화면이 한 벌 들고 있다 — 어느 쪽에서 눌러도 같은 저장이다.
// scope 는 시험용 이름의 앞머리(smt-review-save · smt-panel-save …).
const props = withDefaults(defineProps<{ draft: SmtReviewDraft; scope?: string; compact?: boolean }>(), {
  scope: 'smt-review',
  compact: false,
});
</script>

<template>
  <div class="flex flex-wrap items-center justify-end gap-2">
    <Button
      variant="ghost"
      :size="props.compact ? 'xs' : 'sm'"
      :disabled="!props.draft.canRevert"
      :data-testid="`${props.scope}-revert`"
      @click="void props.draft.revert()"
    >
      {{ props.compact ? '되돌리기' : 'SmartSMT 금액으로 되돌리기' }}
    </Button>
    <Button
      variant="outline"
      :size="props.compact ? 'xs' : 'sm'"
      :disabled="!props.draft.canSave"
      :data-testid="`${props.scope}-save`"
      @click="void props.draft.submit(false)"
    >
      <Spinner v-if="props.draft.saving" />
      임시 저장
    </Button>
    <Button
      :size="props.compact ? 'xs' : 'sm'"
      :disabled="!props.draft.canConfirm"
      :title="props.draft.confirmBlockText !== '' ? props.draft.confirmBlockText : props.draft.totals.complete ? '' : '금액이 비어 있는 항목을 모두 채워야 확정할 수 있습니다'"
      :data-testid="`${props.scope}-confirm`"
      @click="void props.draft.submit(true)"
    >
      확정
    </Button>
  </div>
</template>
