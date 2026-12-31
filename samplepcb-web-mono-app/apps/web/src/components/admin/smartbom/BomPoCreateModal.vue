<script setup lang="ts">
import { computed } from 'vue';
import { useBomPoDraft, type BomPoDraftProps } from '../../../admin/useBomPoDraft';

const props = defineProps<BomPoDraftProps>();
const emit = defineEmits<{ close: [] }>();
const { groups, isSelectable, selected, memo, error, create, toggle, submit } = useBomPoDraft(props, () => {
  emit('close');
});
const externalSummary = computed(() => (props.plan?.coverage.gaps ?? []).flatMap((gap) =>
  gap.reason === 'unmapped_supplier' && gap.supplier !== null ? [{ supplier: gap.supplier, count: gap.items.length }] : [],
));

const fmt = (v: number): string => v.toLocaleString('ko-KR');
</script>

<template>
  <div v-if="open" class="fixed inset-0 z-40 grid place-items-center bg-black/30 p-4" @click.self="emit('close')">
    <div class="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl bg-surface p-6 shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="bom-po-create-title">
      <div class="flex items-center justify-between">
        <h2 id="bom-po-create-title" class="text-lg font-bold">발주서 생성</h2>
        <button type="button" class="text-gray-400 hover:text-gray-700" aria-label="발주서 생성 닫기" @click="emit('close')">✕</button>
      </div>
      <p class="mt-1 text-xs text-gray-500">
        협력사 회신 선정 행과 공급사 구매 조건 선정 행을 조직별로 발주합니다 — 발주서는 생성 시점
        스냅샷으로 박제(금액 VAT 별도). 협력사는 메일 알림, mouser·digikey 는 발행 즉시
        카트 담기/리스트 생성이 자동 실행됩니다(실결제는 공급사 사이트에서).
      </p>

      <div class="mt-4 min-h-0 flex-1 space-y-2 overflow-y-auto">
        <p v-if="groups.length === 0" class="rounded-lg border border-dashed border-gray-200 px-4 py-6 text-center text-xs text-gray-400">
          발주 가능한 선정 구매조건이 없습니다 — 협력사 회신 또는 공급사 구매조건을 선정하면 발주 대상이 됩니다.
        </p>
        <label
          v-for="group in groups"
          :key="group.partnerId"
          :data-testid="`bom-po-group-${String(group.partnerId)}`"
          class="block cursor-pointer rounded-xl border px-4 py-3"
          :class="group.alreadyIssued ? 'border-gray-100 opacity-60' : selected.has(group.partnerId) ? 'border-emerald-300 bg-emerald-50/40' : 'border-gray-200 hover:bg-gray-50'"
        >
          <div class="flex items-center gap-2">
            <input
              type="checkbox"
              class="size-4"
              :checked="selected.has(group.partnerId)"
              :disabled="!isSelectable(group)"
              @change="toggle(group.partnerId)"
            >
            <span class="font-semibold text-gray-900">{{ group.partnerName }}</span>
            <span v-if="group.kind === 'supplier-auto'" class="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">발행 시 자동 실행</span>
            <span v-else-if="group.kind === 'supplier-manual'" class="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">수동 진행</span>
            <span v-if="group.alreadyIssued" class="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">발행됨</span>
            <span class="ml-auto text-xs text-gray-500">
              {{ group.lines.length }}개 품목 · <b class="tabular-nums">{{ fmt(group.total) }}원</b> (VAT 별도)
            </span>
          </div>
          <ul class="mt-2 space-y-0.5 text-[11px] text-gray-500">
            <li v-for="line in group.lines" :key="line.quoteItemId" class="flex justify-between gap-2">
              <span class="min-w-0 break-words">
                {{ [line.mpn, line.manufacturerName, line.packaging, line.supplierSku].filter(Boolean).join(' · ') }}
                <span v-if="line.noSku === true" class="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-700" title="SKU 가 없어 자동 실행에서 제외됩니다">SKU 없음</span>
              </span>
              <span class="whitespace-nowrap tabular-nums">
                {{ fmt(line.qty) }} × {{ fmt(line.unitPrice) }} = {{ fmt(line.lineTotal) }}원
                <span
                  v-if="line.payText !== undefined"
                  class="ml-1 font-semibold text-amber-700"
                  title="협력사에게는 이 금액을 지급합니다. 원화 값은 추정이며, 발주 장부에는 발행 시점의 실제 환율이 적힙니다."
                >({{ line.payText }} 지급)</span>
              </span>
            </li>
          </ul>
        </label>

        <div v-if="externalSummary.length > 0" class="rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3 text-xs text-amber-800">
          <p class="font-bold">발주 대상 외(파트너 조직 미매핑 — 수동 처리)</p>
          <p class="mt-1">
            <span v-for="entry in externalSummary" :key="entry.supplier" class="mr-2">
              {{ entry.supplier }} {{ entry.count }}종
            </span>
          </p>
          <p class="mt-1 text-[10px] text-amber-600">
            공급사 조직을
            <RouterLink :to="{ name: 'admin-legacy-partners' }" class="font-semibold underline">
              파트너 관리
            </RouterLink>에 등록(supplierCode)하면 발주 대상이 됩니다.
          </p>
        </div>
      </div>

      <label class="mt-3 block text-xs text-gray-500">발주 메모(협력사에게 표시 — 선택)
        <input id="legacy-po-create-memo" v-model="memo" type="text" maxlength="2000" class="mt-1 h-9 w-full rounded-lg border border-gray-300 px-3 text-xs" placeholder="예: 납기 준수 부탁드립니다">
      </label>

      <p v-if="error !== ''" class="mt-2 text-xs font-semibold text-red-600">{{ error }}</p>
      <div class="mt-4 flex justify-end gap-2">
        <button type="button" class="rounded-lg border border-gray-300 px-4 py-2 text-xs font-bold hover:bg-gray-50" @click="emit('close')">
          취소
        </button>
        <button
          type="button"
          class="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
          :disabled="create.isPending.value || groups.length === 0 || selected.size === 0"
          @click="submit"
        >
          발주서 발행 ({{ selected.size }}곳)
        </button>
      </div>
    </div>
  </div>
</template>
