<script setup lang="ts">
import { reactive, watch } from 'vue';
import { Badge } from '@/next/components/ui/badge';
import { Checkbox } from '@/next/components/ui/checkbox';
import { Input } from '@/next/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/next/components/ui/radio-group';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import SectionCard from '@/next/components/common/SectionCard.vue';
import {
  smtAddonExamPatch,
  smtAddonExtraPatch,
  smtAddonTogglePatch,
  type SmtAddonItem,
  type SmtAddonLine,
  type SmtAddonState,
  type SmtAddonsView,
} from './smt-addons';
import { smtAmount } from './smt-format';
import { smtSheetLineKey, type SmtReviewDraft } from './smt-review-draft';

// 「추가 작업 · 검사」 카드 — smteyes Order 화면의 같은 카드(체크 10개 "작업 선택 및 상세내역")와 같은 목록 · 같은 동작
// (docs/SMARTSMT_INTEGRATION.md §12.10 · §12.19 · §12.21). 고른 것은 견적 줄과 머리로 가린다(고객이 고른 목록은 견적서에 없다 — smt-addons.ts).
//
// 담당자가 체크를 켜고 끈다 — smteyes 처럼 켜면 단가 × 세트 수가 바로 합계에 든다. 값은 우리 확정(§9)의 줄 금액이다:
//   · 켜면 그 줄에 기본 금액(SmartSMT 와 같은 식)을 넣고, 끄면 0원(받은 견적서에서 켜져 있던 줄) 또는 넣은 금액을 지운다.
//   · 넣은 금액은 줄 옆 칸에서 고칠 수 있다(「견적 확정」 표의 같은 칸이다). 요율이 없는 줄(세척 · 요율 표가 없는 견적서)은 금액을 넣어야 켜진다.
//   · X-ray · FCT 는 둘 중 하나, 딸린 체크 「지그 제작비」. 육안 검사(0원) · 개별 맞춤 포장(머리 값)은 금액 줄이 없어 여기서 바꿀 수 없다.
//   · 저장은 「견적 확정」의 [임시 저장] · [확정]. smteyes 주문의 체크는 바뀌지 않는다 — 금액만 확정 견적으로 간다.
// 관리자에게 더 보이는 것: 줄마다의 식 · 금액, 고르지 않은 작업의 단가(골랐다면 얼마인지), X-ray · FCT 중 무엇인지 · 포장 방식.
const props = defineProps<{
  addons: SmtAddonsView;
  currency: string | null;
  draft: SmtReviewDraft;
  /** 바뀌면(다른 견적으로 옮김) 카드 안의 임시 표시를 지운다. */
  resetKey: number | null;
  /** SmartSMT 원본으로 볼 때 — 체크 · 금액을 고치지 못한다. */
  readonly?: boolean;
}>();
// 머리(요약 · 금액)만 보이고 [상세보기]로 편다 — smteyes Order 화면의 카드와 같은 모양(docs §12.16). 화면이 v-model:open 으로 한꺼번에 편다.
const open = defineModel<boolean>('open', { default: false });

const STATE: Readonly<Record<SmtAddonState, { label: string; variant: 'success' | 'secondary' }>> = {
  selected: { label: '선택', variant: 'success' },
  off: { label: '선택 안 함', variant: 'secondary' },
};

// 담당자가 켰는데 아직 금액이 없는 것(요율 없는 줄) — 금액 칸을 띄워 두려고 카드가 기억한다. 저장되는 값이 아니다.
const opened = reactive(new Set<string>());
const extraOpened = reactive(new Set<string>());
const examChoice = reactive(new Map<string, string>());
watch(
  () => props.resetKey,
  () => {
    opened.clear();
    extraOpened.clear();
    examChoice.clear();
  },
);

const isOn = (item: SmtAddonItem): boolean => item.state === 'selected' || opened.has(item.key);
const ownLines = (item: SmtAddonItem): SmtAddonLine[] => item.lines.filter((line) => line.code !== item.extra?.code);
/** X-ray · FCT 가운데 고른 줄의 코드 — 금액이 든 줄, 없으면 담당자가 방금 고른 줄. */
const examValue = (item: SmtAddonItem): string =>
  ownLines(item).find((line) => line.state === 'selected')?.code ?? examChoice.get(item.key) ?? '';
const extraOn = (item: SmtAddonItem): boolean => item.extra !== null && (item.extra.state === 'selected' || extraOpened.has(item.key));

function toggle(item: SmtAddonItem, on: boolean): void {
  props.draft.patchLines(smtAddonTogglePatch(item, on));
  if (on) {
    opened.add(item.key);
    // 켜면 받은 선택, 없으면 X-ray(첫 줄) — smtAddonTogglePatch 와 같은 고르기.
    if (item.kind === 'exam') {
      const own = ownLines(item);
      examChoice.set(item.key, (own.find((line) => line.received.state === 'selected') ?? own[0])?.code ?? '');
    }
  } else {
    opened.delete(item.key);
    extraOpened.delete(item.key);
    examChoice.delete(item.key);
  }
}
function pickExam(item: SmtAddonItem, code: string): void {
  examChoice.set(item.key, code);
  props.draft.patchLines(smtAddonExamPatch(item, code));
}
function toggleExtra(item: SmtAddonItem, on: boolean): void {
  props.draft.patchLines(smtAddonExtraPatch(item, on));
  if (on) extraOpened.add(item.key);
  else extraOpened.delete(item.key);
}

// 금액 칸 — 「견적 확정」 표의 그 줄 칸과 같은 값이다.
const amountText = (line: SmtAddonLine): string => props.draft.texts[smtSheetLineKey(line.code)] ?? '';
const amountInvalid = (line: SmtAddonLine): boolean => props.draft.parsed.get(smtSheetLineKey(line.code)) === undefined;
const amountPlaceholder = (line: SmtAddonLine): string => {
  if (line.received.state === 'selected') return line.received.amount === null ? '미정' : smtAmount(line.received.amount, props.currency);
  return line.defaultAmount === null ? '금액 입력' : smtAmount(line.defaultAmount, props.currency);
};
/** 금액 칸을 띄울 줄 — 켠 작업의 줄 가운데 담당자가 금액을 넣었거나 아직 꺼져 있는(금액을 넣어야 켜지는) 줄. */
const showsAmount = (item: SmtAddonItem, line: SmtAddonLine): boolean => {
  if (!item.switchable || !isOn(item)) return false;
  if (line.code === item.extra?.code) return extraOn(item) && (line.edited || line.state === 'off');
  if (item.kind === 'exam' && line.code !== examValue(item)) return false;
  return line.edited || line.state === 'off';
};

// 단가의 단위 — 견적 줄의 '회/EA'(한 장에 한 번)는 'EA' 로 줄인다.
const unitOf = (unit: string): string => (unit === '' ? '개' : unit === '회/EA' ? 'EA' : unit);

/** 줄 하나 — 고른 줄은 식, 안 고른 줄은 단가(골랐다면). */
const lineText = (line: SmtAddonLine): string => {
  // 다른 카드에 금액이 든 줄(질소 · 지그)은 금액을 줄에 적는다 — 이 카드의 금액 칸에는 안 든다.
  const tail = line.elsewhere && line.state === 'selected' ? ` = ${smtAmount(line.amount, props.currency)} (SMT 조립에 포함)` : '';
  if (line.state === 'selected') return `${line.item} — ${line.formula}${tail}`;
  return line.unitPrice === null
    ? line.item
    : `${line.item} ${smtAmount(line.unitPrice, props.currency)}/${unitOf(line.countUnit)}`;
};
const lockedTitle = (item: SmtAddonItem): string =>
  item.switchable ? '' : '금액 줄이 없는 선택입니다 — smteyes 주문에서만 바뀝니다';
</script>

<template>
  <SectionCard v-model:open="open" foldable data-testid="smt-addons">
    <template #title>추가 작업 · 검사</template>
    <template #meta>{{ addons.selectedLabels.length === 0 ? '고른 작업 없음' : addons.selectedLabels.join(' · ') }}</template>
    <template #actions>
      <Badge v-if="addons.editedCount > 0" variant="info" data-testid="smt-addons-edited">담당자 변경 {{ addons.editedCount }}</Badge>
      <span
        class="text-base font-semibold whitespace-nowrap tabular-nums"
        :class="addons.amount === null ? 'text-warning' : ''"
        data-testid="smt-addons-amount"
      >{{ smtAmount(addons.amount, currency) }}</span>
    </template>

    <div class="flex flex-col gap-1.5">
      <h3 class="text-muted-foreground text-xs font-medium">작업 선택 및 상세내역</h3>
      <Table data-testid="smt-addons-rows">
        <TableHeader>
          <TableRow>
            <TableHead>작업</TableHead>
            <TableHead>선택</TableHead>
            <TableHead>견적 줄</TableHead>
            <TableHead class="text-right">금액</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-for="item in addons.items" :key="item.key" :data-testid="`smt-addon-${item.key}`">
            <TableCell>
              <span class="flex items-start gap-2">
                <Checkbox
                  class="mt-0.5"
                  :model-value="isOn(item)"
                  :disabled="readonly || !item.switchable"
                  :aria-label="`${item.label} 선택`"
                  :title="lockedTitle(item)"
                  :data-testid="`smt-addon-check-${item.key}`"
                  @update:model-value="(value) => toggle(item, value === true)"
                />
                <span>
                  <span class="font-medium">{{ item.label }}</span>
                  <span v-if="item.massOnly" class="text-muted-foreground ml-1.5 text-xs">양산 시</span>
                  <span v-if="item.note !== null" class="text-muted-foreground block text-xs">{{ item.note }}</span>
                </span>
              </span>
            </TableCell>
            <TableCell>
              <span class="inline-flex flex-wrap items-center gap-1">
                <Badge :variant="STATE[item.state].variant">{{ STATE[item.state].label }}</Badge>
                <Badge v-if="item.edited" variant="info">고침</Badge>
              </span>
            </TableCell>
            <TableCell class="text-muted-foreground text-xs whitespace-normal">
              <!-- X-ray · FCT — 켜면 둘 중 하나를 고른다 -->
              <RadioGroup
                v-if="item.kind === 'exam' && item.switchable && isOn(item)"
                :model-value="examValue(item)"
                :disabled="readonly"
                aria-label="X-ray · FCT 가운데 하나"
                @update:model-value="(value) => pickExam(item, String(value))"
              >
                <span v-for="line in ownLines(item)" :key="line.code" class="flex items-center gap-2" :title="line.code">
                  <RadioGroupItem
                    :id="`smt-addon-pick-${line.code}`"
                    :value="line.code"
                    :data-testid="`smt-addon-pick-${line.code}`"
                  />
                  <label :for="`smt-addon-pick-${line.code}`" class="min-w-0">{{ lineText(line) }}</label>
                  <Input
                    v-if="!readonly && showsAmount(item, line)"
                    :model-value="amountText(line)"
                    inputmode="numeric"
                    class="ml-auto h-7 w-24 shrink-0 text-right tabular-nums"
                    :aria-label="`${line.item} 확정 금액`"
                    :aria-invalid="amountInvalid(line)"
                    :placeholder="amountPlaceholder(line)"
                    :data-testid="`smt-addon-amount-${line.code}`"
                    @update:model-value="(value) => draft.setText(smtSheetLineKey(line.code), value)"
                  />
                </span>
              </RadioGroup>
              <template v-else>
                <span v-for="line in ownLines(item)" :key="line.code" class="flex items-center gap-2" :title="line.code">
                  <span class="min-w-0">{{ lineText(line) }}</span>
                  <Input
                    v-if="!readonly && showsAmount(item, line)"
                    :model-value="amountText(line)"
                    inputmode="numeric"
                    class="ml-auto h-7 w-24 shrink-0 text-right tabular-nums"
                    :aria-label="`${line.item} 확정 금액`"
                    :aria-invalid="amountInvalid(line)"
                    :placeholder="amountPlaceholder(line)"
                    :data-testid="`smt-addon-amount-${line.code}`"
                    @update:model-value="(value) => draft.setText(smtSheetLineKey(line.code), value)"
                  />
                </span>
              </template>
              <!-- 딸린 줄(지그 제작비) — 그 작업을 켰을 때만 -->
              <span
                v-if="item.extra !== null && (isOn(item) || item.extra.state === 'selected')"
                class="mt-1 flex items-center gap-2"
                :title="item.extra.code"
              >
                <Checkbox
                  :id="`smt-addon-extra-${item.key}`"
                  :model-value="extraOn(item)"
                  :disabled="readonly || !item.switchable"
                  :data-testid="`smt-addon-extra-${item.key}`"
                  @update:model-value="(value) => toggleExtra(item, value === true)"
                />
                <label :for="`smt-addon-extra-${item.key}`" class="min-w-0">{{ lineText(item.extra) }}</label>
                <Input
                  v-if="!readonly && showsAmount(item, item.extra)"
                  :model-value="amountText(item.extra)"
                  inputmode="numeric"
                  class="ml-auto h-7 w-24 shrink-0 text-right tabular-nums"
                  :aria-label="`${item.extra.item} 확정 금액`"
                  :aria-invalid="amountInvalid(item.extra)"
                  :placeholder="amountPlaceholder(item.extra)"
                  :data-testid="`smt-addon-amount-${item.extra.code}`"
                  @update:model-value="(value) => draft.setText(smtSheetLineKey(item.extra?.code ?? ''), value)"
                />
              </span>
            </TableCell>
            <TableCell class="text-right tabular-nums" :class="item.amount === null ? 'text-warning' : ''">
              {{ item.priced ? smtAmount(item.amount, currency) : '—' }}
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
    <p class="text-muted-foreground text-xs">
      체크를 켜고 끄면 단가 × 세트 수가 확정 금액에 바로 반영됩니다(smteyes 화면의 "비용은 별도 견적" 문구와 달리 금액이 붙습니다 — 2026-12-04 실측).
      저장은 「견적 확정」의 [임시 저장] · [확정]으로 합니다. smteyes 주문의 체크는 바뀌지 않고, 금액만 확정 견적으로 갑니다.
      고른 것은 견적 줄과 머리로 가렸습니다(고객이 고른 목록은 견적서에 오지 않는다). 질소 리플로우 · 지그 제작비는 SMT 조립에 들어 있어 이 카드 금액에서 뺍니다.
    </p>
  </SectionCard>
</template>
