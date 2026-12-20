<script setup lang="ts">
import { computed } from 'vue';
import {
  SMT_INSPECTION_PHOTO_LIMITS,
  SMT_INSPECT_DECISIONS,
  SMT_INSPECT_DECISION_LABELS,
  SMT_INSPECT_PCB_REPORTS,
  SMT_INSPECT_PCB_REPORT_LABELS,
  SMT_INSPECT_RESULTS,
  SMT_INSPECT_RESULT_LABELS,
  SMT_INSPECT_SCOPE_LABELS,
  SMT_INSPECT_SIDES,
  SMT_INSPECT_SIDE_LABELS,
  SMT_PCBA_INSPECT_ITEMS,
  smtInspectScope,
  smtInspectionDocNoText,
  type AdminSmtInspectionMetaType,
  type AdminSmtPcbaAutoType,
  type AdminSmtPcbaSheetType,
  type SmtInspectResult,
} from '@sp/api-contract';
import InspectChoice from './InspectChoice.vue';
import InspectField from './InspectField.vue';
import InspectPhoto from './InspectPhoto.vue';
import {
  BAR,
  BRAND,
  CAPTION,
  CAPTION_VALUE,
  FOOTER,
  GRID,
  GRID_LABEL,
  GRID_VALUE,
  H2,
  H2_NO,
  H2_SIDE,
  HEADER,
  HEADER_SIDE,
  HEADER_VALUE,
  MUTED,
  NOTE,
  SHEET,
  SIGN,
  SIGN_NAME,
  TABLE,
  TD,
  TH,
  TITLE,
  WARN,
} from './inspection-style';
import { inspectQtyOf, inspectQtyText, optionsOf } from '../smt-inspection';

// PCBA 검사성적서(A4 세로, 한 쪽) — 사내 양식 「PCBA 검사성적서 · SMT 포함」(QC-01 Rev. 1.0)의 칸과 차례 그대로다
// (docs/SMARTSMT_INTEGRATION.md §26). 이 종이가 곧 입력 화면이다: editable 이면 칸이 입력칸이 되고, 아니면 글로 그린다(인쇄는 글로만).
// 검사 범위(전수 · 표본)는 고르지 않는다 — 검사 수량이 출고 수량과 같은가로 정해진다.
const props = defineProps<{
  meta: AdminSmtInspectionMetaType;
  auto: AdminSmtPcbaAutoType;
  editable: boolean;
  /** 사진 번호 → 받아 둔 그림 주소. */
  photoUrls: Readonly<Record<number, string>>;
  uploading: boolean;
}>();
const sheet = defineModel<AdminSmtPcbaSheetType>('sheet', { required: true });
const emit = defineEmits<{ 'add-photo': [file: File]; 'remove-photo': [fileId: number] }>();

const set = <K extends keyof AdminSmtPcbaSheetType>(key: K, value: AdminSmtPcbaSheetType[K]): void => {
  sheet.value = { ...sheet.value, [key]: value };
};
const setResult = (index: number, value: SmtInspectResult | null): void => {
  set('results', sheet.value.results.map((result, at) => (at === index ? value : result)));
};
const setCaption = (fileId: number, caption: string): void => {
  set('photos', sheet.value.photos.map((photo) => (photo.fileId === fileId ? { ...photo, caption } : photo)));
};

const docNo = computed(() => smtInspectionDocNoText(props.meta));
const issued = computed(() => props.meta.status === 'issued');
const scope = computed(() => smtInspectScope(sheet.value.shipQty, sheet.value.inspectQty));
const slots = computed(() => Array.from({ length: SMT_INSPECTION_PHOTO_LIMITS.pcba }, (_, index) => sheet.value.photos[index] ?? null));
/** 자동으로 채운 값 그대로인가 — 비어 있는 자동 값은 칠하지 않는다. */
const isAuto = (key: keyof AdminSmtPcbaAutoType): boolean => {
  const value = props.auto[key];
  return value !== '' && value !== null && sheet.value[key] === value;
};

const RESULTS = optionsOf(SMT_INSPECT_RESULTS, SMT_INSPECT_RESULT_LABELS);
const SIDES = optionsOf(SMT_INSPECT_SIDES, SMT_INSPECT_SIDE_LABELS);
const REPORTS = optionsOf(SMT_INSPECT_PCB_REPORTS, SMT_INSPECT_PCB_REPORT_LABELS);
const DECISIONS = optionsOf(SMT_INSPECT_DECISIONS, SMT_INSPECT_DECISION_LABELS);
const SCOPES = optionsOf(['all', 'sample'] as const, SMT_INSPECT_SCOPE_LABELS);
</script>

<template>
  <article data-smt-inspect-sheet data-testid="smt-inspect-pcba-sheet" :style="SHEET">
    <header :style="HEADER">
      <div>
        <div :style="BRAND">SMT Eyes</div>
        <h1 :style="TITLE">PCBA 검사성적서 · SMT 포함</h1>
      </div>
      <div :style="HEADER_SIDE">
        <span>성적서 번호</span>
        <span :style="`${HEADER_VALUE}; ${issued ? 'font-weight: 700' : `color: ${WARN}`}`" data-testid="smt-inspect-doc-no">{{ issued ? docNo : docNo === '' ? '미발급 초안' : `${docNo} · 고치는 중` }}</span>
        <span>검사일</span>
        <span :style="HEADER_VALUE"><InspectField :model-value="sheet.inspectedOn" :editable="editable" :auto="isAuto('inspectedOn')" type="date" label="검사일" test-id="smt-inspect-inspected-on" @update:model-value="set('inspectedOn', $event)" /></span>
      </div>
    </header>

    <h2 :style="H2"><span :style="H2_NO">01</span>제품 및 검사 범위<span :style="H2_SIDE">수량 단위는 개별 보드(PCS) 기준</span></h2>
    <div :style="GRID">
      <div :style="GRID_LABEL">고객사</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.customer" :editable="editable" :auto="isAuto('customer')" label="고객사" test-id="smt-inspect-customer" @update:model-value="set('customer', $event)" /></div>
      <div :style="GRID_LABEL">주문번호</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.orderNo" :editable="editable" :auto="isAuto('orderNo')" :maxlength="40" label="주문번호" test-id="smt-inspect-order-no" @update:model-value="set('orderNo', $event)" /></div>
      <div :style="GRID_LABEL">제품명</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.product" :editable="editable" :auto="isAuto('product')" label="제품명" test-id="smt-inspect-product" @update:model-value="set('product', $event)" /></div>
      <div :style="GRID_LABEL">Rev. / LOT</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.revLot" :editable="editable" :maxlength="40" label="Rev. / LOT" test-id="smt-inspect-rev-lot" @update:model-value="set('revLot', $event)" /></div>
      <div :style="GRID_LABEL">출고 수량</div>
      <div :style="GRID_VALUE"><InspectField :model-value="inspectQtyText(sheet.shipQty)" :editable="editable" :auto="isAuto('shipQty')" type="number" :maxlength="7" label="출고 수량" test-id="smt-inspect-ship-qty" @update:model-value="set('shipQty', inspectQtyOf($event))" /></div>
      <div :style="GRID_LABEL">검사 수량</div>
      <div :style="GRID_VALUE"><InspectField :model-value="inspectQtyText(sheet.inspectQty)" :editable="editable" type="number" :maxlength="7" label="검사 수량" test-id="smt-inspect-inspect-qty" @update:model-value="set('inspectQty', inspectQtyOf($event))" /></div>
      <div :style="GRID_LABEL">검사 범위</div>
      <div :style="GRID_VALUE"><InspectChoice :options="SCOPES" :model-value="scope" :editable="false" label="검사 범위" test-id="smt-inspect-scope" /></div>
      <div :style="GRID_LABEL">검사면</div>
      <div :style="GRID_VALUE"><InspectChoice :options="SIDES" :model-value="sheet.side" :editable="editable" :auto="isAuto('side')" label="검사면" test-id="smt-inspect-side" @update:model-value="set('side', $event)" /></div>
    </div>
    <div :style="BAR">
      <span>PCB 성적서</span>
      <InspectChoice :options="REPORTS" :model-value="sheet.pcbReport" :editable="editable" :auto="isAuto('pcbReport')" label="PCB 성적서" test-id="smt-inspect-pcb-report" @update:model-value="set('pcbReport', $event)" />
      <strong style="margin-left: auto; white-space: nowrap">PCB LOT / 문서번호</strong>
      <span style="display: inline-flex; width: 40mm; min-height: 6mm; border-bottom: 0.25mm solid #859bad; align-items: center">
        <InspectField :model-value="sheet.pcbLot" :editable="editable" :maxlength="40" label="PCB LOT / 문서번호" test-id="smt-inspect-pcb-lot" @update:model-value="set('pcbLot', $event)" />
      </span>
    </div>

    <h2 :style="H2"><span :style="H2_NO">02</span>SMT 및 조립 외관검사<span :style="H2_SIDE">검사한 보드 중 하나라도 이상이 있으면 해당 항목에 이상 표시</span></h2>
    <table :style="TABLE">
      <thead>
        <tr>
          <th :style="`${TH}; width: 17%`">항목</th>
          <th :style="TH">확인 내용</th>
          <th :style="`${TH}; width: 43%`">판정</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(item, index) in SMT_PCBA_INSPECT_ITEMS" :key="item.label">
          <td :style="`${TD}; font-weight: 700`">{{ item.label }}</td>
          <td :style="TD">{{ item.text }}</td>
          <td :style="TD"><InspectChoice :options="RESULTS" :model-value="sheet.results[index] ?? null" :editable="editable" :label="item.label" :test-id="`smt-inspect-result-${String(index)}`" @update:model-value="setResult(index, $event)" /></td>
        </tr>
      </tbody>
    </table>
    <p :style="NOTE">표본검사 결과는 확인한 보드에 한합니다. 저항값·정전용량, 숨은 접합부 및 전기적 기능은 본 외관검사 범위에서 제외합니다.</p>

    <h2 :style="H2"><span :style="H2_NO">03</span>출고 제품 대표 사진<span :style="H2_SIDE">선택 첨부 · 촬영면과 보드 식별번호 또는 촬영 부위 기재</span></h2>
    <div style="display: flex; gap: 3mm">
      <div v-for="(photo, index) in slots" :key="photo?.fileId ?? `empty-${String(index)}`" style="width: 50%; min-width: 0">
        <InspectPhoto
          :file-id="photo?.fileId ?? null"
          :url="photo === null ? null : (photoUrls[photo.fileId] ?? null)"
          :editable="editable"
          :height="40"
          :busy="uploading"
          :label="`사진 ${String(index + 1)}`"
          :test-id="`smt-inspect-photo-${String(index + 1)}`"
          @add="emit('add-photo', $event)"
          @remove="emit('remove-photo', $event)"
        />
        <div :style="CAPTION">
          <span style="white-space: nowrap">사진 {{ index + 1 }}</span>
          <span :style="CAPTION_VALUE">
            <InspectField
              v-if="photo !== null"
              :model-value="photo.caption"
              :editable="editable"
              placeholder="촬영면 / 보드 번호 또는 부위"
              :label="`사진 ${String(index + 1)} 설명`"
              :test-id="`smt-inspect-photo-caption-${String(index + 1)}`"
              @update:model-value="setCaption(photo.fileId, $event)"
            />
          </span>
        </div>
      </div>
    </div>

    <h2 :style="H2"><span :style="H2_NO">04</span>특이사항 및 조치 기록<span :style="H2_SIDE">표본 선정 방법, 이상 위치(Ref.), 조치 및 재검사 결과 등</span></h2>
    <div style="border: 0.25mm solid #c6d3da; min-height: 14mm; padding: 1.2mm 2mm">
      <InspectField :model-value="sheet.notes" :editable="editable" multiline :maxlength="600" placeholder="특이사항이 없으면 ‘없음’으로 기재하세요." label="특이사항 및 조치 기록" test-id="smt-inspect-notes" @update:model-value="set('notes', $event)" />
    </div>

    <div :style="SIGN">
      <strong>종합 판정</strong>
      <span style="flex: none"><InspectChoice :options="DECISIONS" :model-value="sheet.decision" :editable="editable" label="종합 판정" test-id="smt-inspect-decision" @update:model-value="set('decision', $event)" /></span>
      <span style="margin-left: auto">검사자</span>
      <span :style="SIGN_NAME"><InspectField :model-value="sheet.inspector" :editable="editable" :maxlength="20" label="검사자" test-id="smt-inspect-inspector" @update:model-value="set('inspector', $event)" /></span>
      <span>승인자</span>
      <span :style="SIGN_NAME"><InspectField :model-value="sheet.approver" :editable="editable" :maxlength="20" label="승인자" test-id="smt-inspect-approver" @update:model-value="set('approver', $event)" /></span>
    </div>
    <p :style="NOTE">PCB 제조사 발행본은 해당 시 별첨합니다. 자재 입고검사와 부품 CoC는 별도 BOM 성적서에서 관리합니다.</p>
    <footer :style="FOOTER">
      <strong>샘플피씨비 · Sample PCB Co., Ltd.</strong>
      <span :style="`color: ${MUTED}`">SMT Eyes &nbsp;/&nbsp; QC-01 &nbsp;·&nbsp; Rev. 1.0</span>
    </footer>
  </article>
</template>
