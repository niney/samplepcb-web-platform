<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { BomQuotePrintType } from '@sp/api-contract';
import EstimatePaper, { type EstimateTotalRow } from '../estimate/EstimatePaper.vue';
import { smartbomCaseNo } from '../../admin/smartbom';
import { formatKrw } from '../../lib/format';
import { fmtKstDate } from '@sp/utils';

// BOM 견적서(A4) 순수 표시 컴포넌트(§6.8) — props 데이터만 뿌리고 fetch 하지 않는다(관리자·고객 모달이 공용).
// 모양은 Figma 「BOM 견적서」(2482:39281), 종이 틀은 EstimatePaper. 확정가 없으면 예상가 + "가안" 표기.
// 시안과 다르게 둔 것(docs/FIGMA_PAGES.md): 유효기간 · 출고예정일 없음(자료에 없고 부품 시세는 바뀐다),
// 합계 상자에 부품 합계 · 운송료 · 관리비(표의 합과 공급가액이 맞게), 금액 미산정 안내.

const props = withDefaults(defineProps<{
  data: BomQuotePrintType;
  showImages?: boolean;
}>(), {
  showImages: true,
});

// 수기 필드(인쇄 전 일회성 보정, 저장 없음) — 수신처는 회원 정보로 초기화. 부서는 회원 정보에 없다.
const recipient = reactive({
  company: props.data.customerCompany,
  dept: '',
  name: props.data.customerName,
  phone: props.data.customerPhone,
  email: props.data.customerEmail,
});
const RECIPIENT_FIELDS = [
  ['company', '회사명'],
  ['dept', '부서'],
  ['name', '이름'],
  ['phone', '연락처'],
  ['email', '이메일'],
] as const;
const failedImageUrls = ref(new Set<string>());

const isDraft = computed(() => props.data.confirmedTotal === null);
const meta = computed<[string, string][]>(() => [
  ['견적번호', smartbomCaseNo(props.data.quoteId, props.data.requestedAt, props.data.createdAt)],
  ['견적일자', fmtKstDate(props.data.answeredAt ?? new Date().toISOString())],
]);

// 합계 — 확정 우선, 없으면 예상(가안). 부품 합계 + 운송료 + 관리비 = 공급가액 → 부가세 10% → 합계(주문 결제액과 일치).
const totals = computed<EstimateTotalRow[]>(() => {
  const d = props.data;
  const supply = d.confirmedTotal ?? d.estimatedTotal;
  const vat = Math.round(supply * 0.1);
  return [
    { label: '부품 합계', value: formatKrw(d.itemsTotal), tone: 'part' },
    { label: '운송료', value: formatKrw(d.confirmedShippingFee ?? d.estimatedShippingFee), tone: 'part' },
    { label: '관리비', value: formatKrw(d.confirmedManagementFee ?? d.estimatedManagementFee), tone: 'part' },
    { label: '공급가액', value: formatKrw(supply) },
    { label: '부가세', value: formatKrw(vat) },
    { label: '총합계 (VAT 포함)', value: formatKrw(supply + vat) },
  ];
});

const money = (v: number | null): string => (v === null ? '—' : formatKrw(v));
const hasVisibleImages = computed(() =>
  props.showImages && props.data.items.some((item) =>
    item.imageUrl !== null && !failedImageUrls.value.has(item.imageUrl),
  ),
);
const answerNote = computed(() => (props.data.answerNote ?? '').trim());

function canShowImage(imageUrl: string | null): boolean {
  return props.showImages && imageUrl !== null && !failedImageUrls.value.has(imageUrl);
}

function markImageFailed(imageUrl: string | null): void {
  if (imageUrl !== null) failedImageUrls.value.add(imageUrl);
}
</script>

<template>
  <EstimatePaper
    title="BOM 견적서"
    :subtitle="props.data.title"
    :notice="isDraft ? '가안 — 확정가 등록 전(예상 금액)' : ''"
    :meta="meta"
    :supplier="props.data.seller"
    :info="[]"
    :totals="totals"
    testid="bom-estimate"
  >
    <template #recipient>
      <template v-for="[key, label] in RECIPIENT_FIELDS" :key="key">
        <dt :class="{ 'est-blank': recipient[key].trim() === '' }">{{ label }}</dt>
        <dd :class="{ 'est-blank': recipient[key].trim() === '' }">
          <input v-model="recipient[key]" class="est-hw" type="text" :aria-label="`수신 ${label}`">
        </dd>
      </template>
    </template>

    <!-- 품목표 — 선정 부품행(included) -->
    <table class="est-table" data-testid="bom-estimate-table">
      <colgroup>
        <col style="width: 52px">
        <col style="width: 192px">
        <col>
        <col style="width: 53px">
        <col style="width: 95px">
        <col style="width: 99px">
      </colgroup>
      <thead>
        <tr>
          <th class="est-first">No</th>
          <th>품명</th>
          <th>규격</th>
          <th>수량</th>
          <th>단가</th>
          <th class="est-last">금액</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(item, i) in props.data.items" :key="i" class="est-row">
          <td class="est-first">{{ i + 1 }}</td>
          <td class="est-text">
            <div class="est-part-cell">
              <img
                v-if="canShowImage(item.imageUrl)"
                :src="item.imageUrl ?? ''"
                :alt="`${item.mpn} 참고 이미지`"
                class="est-part-image"
                data-estimate-part-image
                loading="eager"
                decoding="async"
                referrerpolicy="no-referrer"
                @error="markImageFailed(item.imageUrl)"
              >
              <span class="est-part-name">{{ item.mpn === '' ? '—' : item.mpn }}</span>
            </div>
          </td>
          <td class="est-text">{{ [item.manufacturerName, item.description].filter((v) => v !== null && v !== '').join(' / ') }}</td>
          <td class="est-num">{{ item.qty.toLocaleString('ko-KR') }}</td>
          <td class="est-num">{{ money(item.unitPriceKrw) }}</td>
          <td class="est-num est-last">{{ money(item.lineTotalKrw) }}</td>
        </tr>
      </tbody>
    </table>

    <ul class="est-notes" data-testid="bom-estimate-notes">
      <li v-if="props.data.uncostedCount > 0" class="est-strong">
        중요: 금액 미산정 품목 {{ props.data.uncostedCount }}건은 이 견적 금액과 주문 금액에 포함되지 않습니다.
      </li>
      <li v-if="answerNote !== ''"><span class="est-pre">비고: {{ answerNote }}</span></li>
      <li v-if="hasVisibleImages">제품 이미지는 참고용이며 실제 공급 기준은 제조사·MPN입니다.</li>
      <li>본 견적 금액은 부품 시세·재고 상황에 따라 변동될 수 있습니다.</li>
    </ul>
  </EstimatePaper>
</template>
