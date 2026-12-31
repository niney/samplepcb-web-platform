<script setup lang="ts">
import { computed, ref } from 'vue';
import { ArrowRightIcon, ChevronDownIcon, ChevronUpIcon, Undo2Icon } from '@lucide/vue';
import { smtChangedPartsText } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Spinner } from '@/next/components/ui/spinner';
import SmtBomBuild from './SmtBomBuild.vue';
import SmtSuppliedRow from './SmtSuppliedRow.vue';
import { smtDateTime } from './smt-format';
import type { SmtFulfillment } from './smt-fulfillment';
import type { SmtOrderGroupKey } from './smt-order-items';
import { smtRefsHeadline } from './smt-nc';
import { smtOldPartsBadge, smtOldPartsText, smtPickChangeTexts } from './smt-parts';
import { smtEventTitle } from './smt-production';

// 「주요 내용」 묶음의 진행 줄 — 그 묶음의 일이 지금 어디까지 왔고 다음에 무엇을 하는가(docs/SMARTSMT_INTEGRATION.md §18).
//   · PCB · PARTS  그 트랙의 Case(번호 · 입고 · 진행 한 줄)와 [Case 열기]. 시키지 않았으면 고객이 보내는 자재의 입고.
//                  부품을 시켰지만 일부가 사급이면 줄이 하나 더 선다. 새 견적에서 부품만 바뀌었으면 바뀐 줄을 보이고, 다시 만들지 지금 부품을
//                  유지할지 고른다(§34).
//   · 메탈마스크   PCB 와 같이 그 Case 를 보인다(§19). 발주 전이면 [받지 않음…](보유한 것 재사용)을 적을 수 있다. Case 가 없거나 고객이
//                  보내면 입고를 여기서 적는다. 주문된 의뢰의 Case 없는 PCB 도 같다(§34.4).
//   · PCBA         생산 단계 → 고객 배송(「생산·납품」 탭과 같은 단추, §23). 지난 이력은 접어 둔다.
// 보일 것이 없는 묶음(주문 전의 시키지 않은 공정 · 주문 전의 생산)은 아무것도 그리지 않는다.
const props = defineProps<{ group: SmtOrderGroupKey; progress: SmtFulfillment }>();

const row = computed(() => props.progress.partOf(props.group));
const extras = computed(() => props.progress.extraOf(props.group));
const assembly = computed(() => (props.group === 'pcba' ? props.progress.assembly : null));
const errorText = computed(() => (props.progress.error?.group === props.group ? props.progress.error.text : ''));
const historyOpen = ref(false);
const SHOWN_CHANGES = 5;
const changedParts = computed(() => row.value?.part.changedParts ?? null);
const allChangesOpen = ref(false);
const shownChanges = computed(() => {
  const lines = (allChangesOpen.value ? changedParts.value : changedParts.value?.slice(0, SHOWN_CHANGES)) ?? [];
  return lines.map(({ refs, mine, quoted }) => ({ refs, ...smtPickChangeTexts(mine, quoted) }));
});
</script>

<template>
  <ul v-if="row !== null || extras.length > 0 || assembly !== null" class="flex flex-col gap-1.5 text-xs" data-testid="smt-group-progress">
    <li v-if="row !== null" class="flex flex-wrap items-center gap-x-2 gap-y-1" :data-testid="`smt-part-${row.part.kind}`">
      <template v-if="row.to !== null && !row.bySupplied">
        <Badge variant="info">{{ row.caseName }}</Badge>
        <Badge v-if="row.part.received" variant="success" data-testid="smt-part-received">입고 완료</Badge>
        <!-- 새 견적이 와서 이 파트의 내용이 Case 를 만든 견적과 달라졌다(§13.8) — Case 에서 맞추거나 다시 만든다. -->
        <Badge v-if="row.part.stale" variant="warning" data-testid="smt-part-stale">새 견적과 다름</Badge>
        <!-- 고른 부품이 옛 수량 때의 것일 수 있다(§31.3) — SmartSMT 가 새 수량으로 다시 고른 것이 있으면 다시 만들어 가져온다. -->
        <Badge v-else-if="row.part.oldParts !== null" variant="warning" :title="smtOldPartsText(row.part.oldParts)" data-testid="smt-part-old">
          {{ smtOldPartsBadge(row.part.oldParts) }}
        </Badge>
        <span class="text-muted-foreground min-w-40 flex-1" data-testid="smt-part-summary">{{ row.part.summary ?? '' }}</span>
        <Button
          v-if="changedParts !== null"
          variant="ghost"
          size="xs"
          :disabled="progress.keeping || progress.creating"
          data-testid="smt-part-keep"
          @click="void progress.keep()"
        >
          <Spinner v-if="progress.keeping" />
          지금 부품 유지
        </Button>
        <Button
          v-if="row.part.stale || (row.part.oldParts?.changedLines ?? null) !== null"
          variant="ghost"
          size="xs"
          :disabled="progress.creating || progress.keeping"
          data-testid="smt-part-recreate"
          @click="void progress.make(row.part.kind, true)"
        >
          <Spinner v-if="progress.pendingKind === row.part.kind" />
          다시 만들기
        </Button>
        <!-- 보유한 메탈마스크를 다시 쓴다 — 협력사에 발주하기 전에만. -->
        <Button
          v-if="row.supplied !== null && row.supplied.waivable && progress.suppliedEditable"
          variant="ghost"
          size="xs"
          :disabled="progress.supplying"
          data-testid="smt-supplied-waive"
          @click="void progress.recordSupplied(row.supplied, 'waived')"
        >
          받지 않음…
        </Button>
        <Button variant="outline" size="xs" as-child>
          <RouterLink :to="row.to" data-testid="smt-part-open">
            진행 건 열기
            <ArrowRightIcon />
          </RouterLink>
        </Button>
      </template>
      <!-- 시키지 않은 파트(사급, §13.13) · Case 없이 받거나 받지 않기로 한 메탈마스크(§19) · PCB(§34.4) — 입고를 여기서 적는다. -->
      <template v-else-if="row.supplied !== null">
        <SmtSuppliedRow
          :item="row.supplied"
          :reason="row.caseReason"
          :editable="progress.suppliedEditable"
          :busy="progress.supplying"
          @record="(action) => void progress.recordSupplied(row?.supplied ?? null, action)"
        />
        <Button
          v-if="row.part.creatable"
          variant="outline"
          size="xs"
          :disabled="progress.creating"
          data-testid="smt-part-create"
          @click="void progress.make(row.part.kind)"
        >
          <Spinner v-if="progress.pendingKind === row.part.kind" />
          진행 건 만들기
        </Button>
        <Button v-if="row.to !== null" variant="outline" size="xs" as-child>
          <RouterLink :to="row.to" data-testid="smt-part-open">
            진행 건 열기
            <ArrowRightIcon />
          </RouterLink>
        </Button>
      </template>
      <template v-else>
        <span class="text-muted-foreground min-w-40 flex-1" data-testid="smt-part-reason">
          {{ row.reason }}
        </span>
        <!-- 다른 환경의 SmartSMT 에서 받은 견적 — 붙어 있는 BOM 파일로 이 환경의 견적을 만든다(로컬 개발 전용, §13.18). -->
        <SmtBomBuild
          v-if="row.part.kind === 'parts' && row.part.blockReason === 'NO_BOM_QUOTE' && progress.orderRowId !== null"
          :order-row-id="progress.orderRowId"
        />
        <Button
          size="xs"
          :variant="row.part.holdReason === null ? 'default' : 'outline'"
          :disabled="!row.part.creatable || progress.creating"
          data-testid="smt-part-create"
          @click="void progress.make(row.part.kind)"
        >
          <Spinner v-if="progress.pendingKind === row.part.kind" />
          진행 건 만들기
        </Button>
      </template>
    </li>

    <!-- 새 견적에서 부품이 바뀐 줄(§34) — 진행 건의 지금 부품 → 새 견적의 부품. -->
    <li v-if="changedParts !== null" class="flex flex-col gap-1 border-l-2 pl-3" data-testid="smt-changed-parts">
      <span>{{ smtChangedPartsText(changedParts.length) }}{{ changedParts.length > 0 ? ' — 이 진행 건에는 아직 들어 있지 않습니다' : '' }}.</span>
      <ul v-if="shownChanges.length > 0" class="flex flex-col gap-0.5">
        <li v-for="(line, index) in shownChanges" :key="index" class="flex flex-wrap items-center gap-x-2" data-testid="smt-changed-part">
          <span class="min-w-16 font-medium" :title="line.refs.join(', ')">{{ smtRefsHeadline(line.refs, 2) }}</span>
          <span class="text-muted-foreground">{{ line.mine }}</span>
          <ArrowRightIcon class="text-muted-foreground size-3" />
          <span>{{ line.quoted }}</span>
        </li>
      </ul>
      <Button v-if="changedParts.length > SHOWN_CHANGES" variant="link" size="xs" class="w-fit" :aria-expanded="allChangesOpen" @click="allChangesOpen = !allChangesOpen">
        {{ allChangesOpen ? '접기' : `모두 보기(${String(changedParts.length)}줄)` }}
      </Button>
    </li>

    <!-- 부품을 시켰지만 일부 줄은 사급 — 시킨 부품(위의 Case)과 따로 들어온다. -->
    <li v-for="item in extras" :key="item.kind" class="flex flex-wrap items-center gap-x-2 gap-y-1" :data-testid="`smt-supplied-${item.kind}`">
      <SmtSuppliedRow
        :item="item"
        :editable="progress.suppliedEditable"
        :busy="progress.supplying"
        @record="(action) => void progress.recordSupplied(item, action)"
      />
    </li>

    <!-- SMT 생산(§13.7 · §23) — 자재가 모이면 직접 만들고, 끝나면 고객에게 보낸다. -->
    <li v-if="assembly !== null" class="flex flex-col gap-1.5" data-testid="smt-assembly-track">
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge :variant="assembly.stageVariant" data-testid="smt-assembly-stage">{{ assembly.stageLabel }}</Badge>
        <Badge v-if="assembly.a.odStatus === '배송'" variant="info">배송 중</Badge>
        <Badge v-else-if="assembly.a.odStatus === '완료'" variant="success">배송 완료</Badge>
        <Badge v-if="assembly.a.openEqs > 0" variant="warning" data-testid="smt-assembly-eq">확인 요청 {{ assembly.a.openEqs }}건 진행 중</Badge>
        <span class="text-muted-foreground min-w-40 flex-1" data-testid="smt-assembly-note">{{ assembly.note }}</span>
        <Button
          v-if="assembly.history.length > 0"
          variant="ghost"
          size="xs"
          :aria-expanded="historyOpen"
          data-testid="smt-assembly-history-toggle"
          @click="historyOpen = !historyOpen"
        >
          이력 {{ assembly.history.length }}건
          <ChevronUpIcon v-if="historyOpen" />
          <ChevronDownIcon v-else />
        </Button>
        <Button
          v-if="assembly.a.prev !== null"
          variant="ghost"
          size="xs"
          :disabled="progress.moving"
          data-testid="smt-assembly-revert"
          @click="void progress.revert()"
        >
          <Undo2Icon />
          되돌리기
        </Button>
        <!-- 자재 검수 — 작업지시서를 다 확인하기 전에는 올릴 수 없다. 확인하는 자리로 보낸다(§23.6). -->
        <Button v-if="assembly.checkLeft > 0 && progress.workOrderTo !== null" size="xs" as-child>
          <RouterLink :to="progress.workOrderTo" data-testid="smt-assembly-work-order">
            작업지시서 확인
            <ArrowRightIcon />
          </RouterLink>
        </Button>
        <Button
          v-else-if="assembly.a.next !== null"
          size="xs"
          :variant="assembly.needsForce ? 'outline' : 'default'"
          :disabled="progress.moving || assembly.checkLeft > 0"
          data-testid="smt-assembly-next"
          @click="void progress.advance()"
        >
          <Spinner v-if="progress.moving" />
          {{ assembly.nextLabel }}
        </Button>
        <Button v-if="assembly.a.canShip" size="xs" data-testid="smt-assembly-ship" @click="progress.openShip()">배송 처리</Button>
        <Button
          v-if="assembly.a.canComplete"
          variant="outline"
          size="xs"
          :disabled="progress.completing"
          data-testid="smt-assembly-complete"
          @click="void progress.finish()"
        >
          배송 완료 처리
        </Button>
      </div>
      <ol v-if="historyOpen && assembly.history.length > 0" class="text-muted-foreground flex flex-col gap-0.5" data-testid="smt-assembly-history">
        <li v-for="event in assembly.history" :key="event.at">
          {{ smtDateTime(event.at) }} · {{ event.by }} · {{ smtEventTitle(event) }}
          <template v-if="event.forced && !event.shipped"> · {{ event.from === 'none' ? '자재 입고 · 고객 확인 전 시작' : '고객 확인 전 진행' }}</template>
          <template v-if="event.note !== null"> — {{ event.note }}</template>
        </li>
      </ol>
    </li>

    <li v-if="errorText !== ''" class="text-destructive" role="alert" data-testid="smt-group-progress-error">{{ errorText }}</li>
  </ul>
</template>
