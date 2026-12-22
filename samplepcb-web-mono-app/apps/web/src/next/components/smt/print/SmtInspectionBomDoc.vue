<script setup lang="ts">
import { computed } from 'vue';
import {
  SMT_BOM_INSPECT_ITEMS,
  SMT_INSPECTION_PHOTO_LIMITS,
  SMT_INSPECT_DECISIONS,
  SMT_INSPECT_DECISION_LABELS,
  SMT_INSPECT_RESULTS,
  SMT_INSPECT_RESULT_LABELS,
  SMT_INSPECT_ROW_STATUSES,
  SMT_INSPECT_ROW_STATUS_LABELS,
  smtInspectionDocNoText,
  type AdminSmtBomAutoType,
  type AdminSmtBomInspectRowType,
  type AdminSmtBomPhotoType,
  type AdminSmtBomSheetType,
  type AdminSmtInspectionMetaType,
  type SmtInspectResult,
  type SmtInspectRowStatus,
} from '@sp/api-contract';
import InspectChoice from './InspectChoice.vue';
import InspectField from './InspectField.vue';
import InspectPhoto from './InspectPhoto.vue';
import {
  AVOID,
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
  TOOL,
  WARN,
} from './inspection-style';
import { inspectQtyOf, inspectQtyText, optionsOf } from '../smt-inspection';
import { SMT_CHECK_MOUNT_HINT, SMT_CHECK_MOUNT_LABEL } from '../smt-work-order';

// BOM 자재 검사성적서(A4 세로) + 별첨 A 입고사진 — 사내 양식 「BOM 자재 검사성적서」(BOM-QC Rev. 1.0)의 칸과 차례 그대로다
// (docs/SMARTSMT_INTEGRATION.md §26). 이 종이가 곧 입력 화면이다: editable 이면 칸이 입력칸이 된다(인쇄는 글로만).
// 부품 줄은 작업지시서의 줄이다(미실장 NC 제외) — 품번 · REF · PKG · 공급 · 세트당 · 소요 · 구매는 고치지 않고, 실입고 · 사진 번호 · 확인만 적는다.
// 작업 세트도 고치지 않는다 — 소요 수량이 그것으로 정해져 있다.
const props = defineProps<{
  meta: AdminSmtInspectionMetaType;
  auto: AdminSmtBomAutoType;
  editable: boolean;
  /** 사진 번호 → 받아 둔 그림 주소. */
  photoUrls: Readonly<Record<number, string>>;
  uploading: boolean;
}>();
const sheet = defineModel<AdminSmtBomSheetType>('sheet', { required: true });
const emit = defineEmits<{ 'add-photo': [file: File]; 'remove-photo': [fileId: number]; 'fill-received': []; 'fill-status': [] }>();

const set = <K extends keyof AdminSmtBomSheetType>(key: K, value: AdminSmtBomSheetType[K]): void => {
  sheet.value = { ...sheet.value, [key]: value };
};
const setRow = (key: string, patch: Partial<AdminSmtBomInspectRowType>): void => {
  set('rows', sheet.value.rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
};
const setReceived = (row: AdminSmtBomInspectRowType, text: string): void => {
  const received = inspectQtyOf(text);
  setRow(row.key, { received, leftQty: received === null ? null : received - row.needQty });
};
const setStatus = (row: AdminSmtBomInspectRowType, event: Event): void => {
  const value = event.target instanceof HTMLSelectElement ? event.target.value : '';
  setRow(row.key, { status: SMT_INSPECT_ROW_STATUSES.find((status) => status === value) ?? null });
};
const setResult = (index: number, value: SmtInspectResult | null): void => {
  set('results', sheet.value.results.map((result, at) => (at === index ? value : result)));
};
const setPhoto = (fileId: number, patch: Partial<AdminSmtBomPhotoType>): void => {
  set('photos', sheet.value.photos.map((photo) => (photo.fileId === fileId ? { ...photo, ...patch } : photo)));
};
const setCoc = (patch: Partial<AdminSmtBomSheetType['coc']>): void => {
  set('coc', { ...sheet.value.coc, ...patch });
};

const docNo = computed(() => smtInspectionDocNoText(props.meta));
const issued = computed(() => props.meta.status === 'issued');
const docNoText = computed(() => (issued.value ? docNo.value : docNo.value === '' ? '미발급 초안' : `${docNo.value} · 고치는 중`));
const isAuto = (key: keyof AdminSmtBomAutoType): boolean => props.auto[key] !== '' && sheet.value[key] === props.auto[key];
const cocText = computed(() => {
  const { requested, total, done } = sheet.value.coc;
  return requested ? `요청 ${String(total)}건  ·  대조 완료 ${String(done)}건  ·  대기 ${String(Math.max(0, total - done))}건` : '미요청';
});
const photoNo = (index: number): string => `A-${String(index + 1).padStart(2, '0')}`;
const canAddPhoto = computed(() => props.editable && sheet.value.photos.length < SMT_INSPECTION_PHOTO_LIMITS.bom);
/** 별첨 A 는 붙인 사진이 있거나 적는 동안에만 그린다. */
const showPhotos = computed(() => props.editable || sheet.value.photos.length > 0);
const blanks = computed(() => ({
  received: sheet.value.rows.filter((row) => row.received === null).length,
  status: sheet.value.rows.filter((row) => row.status === null).length,
}));

const RESULTS = optionsOf(SMT_INSPECT_RESULTS, SMT_INSPECT_RESULT_LABELS);
const RESULTS_WITHOUT_NA = RESULTS.filter((option) => option.value !== 'na');
const DECISIONS = optionsOf(SMT_INSPECT_DECISIONS, SMT_INSPECT_DECISION_LABELS);
const STATUS_LABEL = (status: SmtInspectRowStatus | null): string => (status === null ? '' : SMT_INSPECT_ROW_STATUS_LABELS[status]);
/** 잔여 — 부족은 양식처럼 −를 붙인다. 실입고를 적기 전이면 빈 칸. */
const leftText = (left: number | null): string => (left === null ? '' : left < 0 ? `−${String(-left)}` : String(left));

const CELL = `${TD}; text-align: center; padding: 1.3mm 0.8mm; border-right: 0.25mm solid #d5dfe2; font-size: 8.5pt`;
const HEAD = `${TH}; text-align: center; padding: 1.5mm 0.8mm; border-right: 0.25mm solid #d5dfe2; font-size: 8.5pt`;
const SELECT = 'box-sizing: border-box; width: 100%; font: inherit; color: inherit; border: 0.25mm solid #c6d3da; border-radius: 0.8mm; padding: 0.6mm 0.4mm; background: #fff';
</script>

<template>
  <article data-smt-inspect-sheet data-testid="smt-inspect-bom-sheet" :style="SHEET">
    <header :style="HEADER">
      <div>
        <div :style="BRAND">SMT Eyes</div>
        <h1 :style="TITLE">BOM 자재 검사성적서</h1>
      </div>
      <div :style="HEADER_SIDE">
        <span>성적서 번호</span>
        <span :style="`${HEADER_VALUE}; ${issued ? 'font-weight: 700' : `color: ${WARN}`}`" data-testid="smt-inspect-doc-no">{{ docNoText }}</span>
        <span>검사일</span>
        <span :style="HEADER_VALUE"><InspectField :model-value="sheet.inspectedOn" :editable="editable" :auto="isAuto('inspectedOn')" type="date" label="검사일" test-id="smt-inspect-inspected-on" @update:model-value="set('inspectedOn', $event)" /></span>
      </div>
    </header>

    <h2 :style="H2"><span :style="H2_NO">01</span>자재 입고 정보<span :style="H2_SIDE">SmartSMT 작업지시서 기준 · 미실장(NC) 제외</span></h2>
    <div :style="GRID">
      <div :style="GRID_LABEL">고객사</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.customer" :editable="editable" :auto="isAuto('customer')" label="고객사" test-id="smt-inspect-customer" @update:model-value="set('customer', $event)" /></div>
      <div :style="GRID_LABEL">주문번호</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.orderNo" :editable="editable" :auto="isAuto('orderNo')" :maxlength="40" label="주문번호" test-id="smt-inspect-order-no" @update:model-value="set('orderNo', $event)" /></div>
      <div :style="GRID_LABEL">제품명</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.product" :editable="editable" :auto="isAuto('product')" label="제품명" test-id="smt-inspect-product" @update:model-value="set('product', $event)" /></div>
      <div :style="GRID_LABEL">BOM Rev.</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.bomRev" :editable="editable" :maxlength="40" label="BOM Rev." test-id="smt-inspect-bom-rev" @update:model-value="set('bomRev', $event)" /></div>
      <div :style="GRID_LABEL">작업 세트</div>
      <div :style="GRID_VALUE" data-testid="smt-inspect-sets">{{ inspectQtyText(sheet.sets) }}</div>
      <div :style="GRID_LABEL">입고일</div>
      <div :style="GRID_VALUE"><InspectField :model-value="sheet.arrivedOn" :editable="editable" :auto="isAuto('arrivedOn')" type="date" label="입고일" test-id="smt-inspect-arrived-on" @update:model-value="set('arrivedOn', $event)" /></div>
    </div>

    <h2 :style="H2"><span :style="H2_NO">02</span>부품별 입고 내역<span :style="H2_SIDE">단위 PCS · 실제 입고수량 기준</span></h2>
    <!-- 적는 동안에만 보이는 도구 — 빈 칸만 채운다. 실입고는 준비된 수량(보유 재고를 쓰면 그것도 센다)이다. -->
    <div v-if="editable" style="display: flex; flex-wrap: wrap; align-items: center; gap: 2mm; margin-bottom: 1.6mm; font-size: 8pt" data-no-print>
      <span :style="`color: ${MUTED}`">실입고가 빈 줄 {{ blanks.received }} · 확인이 빈 줄 {{ blanks.status }}</span>
      <button type="button" :style="TOOL" :disabled="blanks.received === 0" data-testid="smt-inspect-fill-received" @click="emit('fill-received')">빈 실입고를 소요 수량으로</button>
      <button type="button" :style="TOOL" :disabled="blanks.status === 0" data-testid="smt-inspect-fill-status" @click="emit('fill-status')">빈 확인을 양호로</button>
    </div>
    <table :style="`${TABLE}; table-layout: fixed`" data-testid="smt-inspect-rows">
      <colgroup>
        <col style="width: 5%">
        <col style="width: 32%">
        <col style="width: 8%">
        <col style="width: 7%">
        <col style="width: 7%">
        <col style="width: 8%">
        <col style="width: 8%">
        <col style="width: 8%">
        <col style="width: 7%">
        <col style="width: 10%">
      </colgroup>
      <thead>
        <tr>
          <th :style="HEAD">No.</th>
          <th :style="HEAD">P/N · REF · PKG</th>
          <th :style="HEAD">공급</th>
          <th :style="HEAD">세트당</th>
          <th :style="HEAD">주문<br>소요</th>
          <th :style="HEAD">구매</th>
          <th :style="HEAD">실입고</th>
          <th :style="HEAD">잔여<br>부족(−)</th>
          <th :style="HEAD">사진</th>
          <th :style="`${HEAD}; border-right: 0`">확인</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in sheet.rows" :key="row.key" :style="AVOID" :data-testid="`smt-inspect-row-${row.key}`">
          <td :style="`${CELL}; font-weight: 700`">{{ row.no }}</td>
          <td :style="`${CELL}; text-align: left; padding-left: 1.6mm`">
            <div style="font-weight: 700; font-size: 9pt; overflow-wrap: anywhere">{{ row.partNo }}</div>
            <div :style="`color: ${MUTED}; overflow-wrap: anywhere`">{{ row.refs.join(', ') }}<template v-if="row.package !== null"> · {{ row.package }}</template></div>
            <!-- 고객에게 가는 문서라 적는 동안에만 알린다. -->
            <div v-if="editable && row.checkMount" :style="`color: ${WARN}; font-weight: 700`" :title="SMT_CHECK_MOUNT_HINT" data-testid="smt-inspect-row-check-mount">{{ SMT_CHECK_MOUNT_LABEL }}</div>
            <div v-if="row.workNote !== null" :style="`color: ${WARN}; overflow-wrap: anywhere`">{{ row.workNote }}</div>
          </td>
          <td :style="CELL">{{ row.supply === 'customer' ? '사급' : '도급' }}</td>
          <td :style="CELL">{{ row.setQty }}</td>
          <td :style="`${CELL}; font-weight: 700`">{{ row.needQty }}</td>
          <td :style="CELL">{{ inspectQtyText(row.boughtQty) }}</td>
          <td :style="CELL">
            <InspectField :model-value="inspectQtyText(row.received)" :editable="editable" type="number" align="center" :maxlength="7" :label="`${String(row.no)}번 실입고`" test-id="smt-inspect-row-received" @update:model-value="setReceived(row, $event)" />
          </td>
          <td :style="`${CELL}; font-weight: 700; ${(row.leftQty ?? 0) < 0 ? `color: ${WARN}` : ''}`" data-testid="smt-inspect-row-left">{{ leftText(row.leftQty) }}</td>
          <td :style="CELL">
            <InspectField :model-value="row.photoNo" :editable="editable" align="center" :maxlength="2" placeholder="01" :label="`${String(row.no)}번 사진 번호`" test-id="smt-inspect-row-photo" @update:model-value="setRow(row.key, { photoNo: $event.replace(/\D/g, '').slice(0, 2) })" />
          </td>
          <td :style="`${CELL}; border-right: 0`">
            <select v-if="editable" :value="row.status ?? ''" :aria-label="`${String(row.no)}번 확인`" :style="SELECT" data-testid="smt-inspect-row-status" @change="setStatus(row, $event)">
              <option value="" />
              <option v-for="status in SMT_INSPECT_ROW_STATUSES" :key="status" :value="status">{{ SMT_INSPECT_ROW_STATUS_LABELS[status] }}</option>
            </select>
            <span v-else data-testid="smt-inspect-row-status" :style="row.status === 'ok' || row.status === null ? '' : `color: ${WARN}; font-weight: 700`">{{ STATUS_LABEL(row.status) }}</span>
          </td>
        </tr>
      </tbody>
    </table>
    <p :style="NOTE">주문 소요량 = 세트당 수량 × 작업 세트 수 &nbsp;|&nbsp; 잔여량 = 실입고 − 소요량 &nbsp;|&nbsp; 사급은 구매수량을 비워 둡니다.</p>

    <div :style="AVOID">
      <h2 :style="H2"><span :style="H2_NO">03</span>자재 검사 결과<span :style="H2_SIDE">승인 BOM 및 실제 입고 라벨 기준</span></h2>
      <table :style="TABLE">
        <thead>
          <tr>
            <th :style="`${TH}; width: 17%`">검사 항목</th>
            <th :style="TH">대조 자료 및 확인 내용</th>
            <th :style="`${TH}; width: 43%`">판정</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(item, index) in SMT_BOM_INSPECT_ITEMS" :key="item.label">
            <td :style="`${TD}; font-weight: 700`">{{ item.label }}</td>
            <td :style="TD">{{ item.text }}</td>
            <td :style="TD">
              <InspectChoice :options="item.na ? RESULTS : RESULTS_WITHOUT_NA" :model-value="sheet.results[index] ?? null" :editable="editable" :label="item.label" :test-id="`smt-inspect-result-${String(index)}`" @update:model-value="setResult(index, $event)" />
            </td>
          </tr>
        </tbody>
      </table>
      <p :style="NOTE">위 결과는 입고·키팅 시 확인한 자재에 한합니다. 개별 부품의 전기적 특성 및 실장 후 품번을 보증하지 않습니다.</p>
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 4mm; padding: 2.4mm 1.6mm; border-bottom: 0.25mm solid #9cb1bb">
        <strong>부품 적합성 인증서 (CoC)</strong>
        <span v-if="editable" style="display: inline-flex; align-items: center; gap: 2mm" data-testid="smt-inspect-coc">
          <label style="display: inline-flex; align-items: center; gap: 1mm; cursor: pointer">
            <input type="checkbox" :checked="sheet.coc.requested" aria-label="CoC 요청" data-testid="smt-inspect-coc-requested" @change="setCoc({ requested: !sheet.coc.requested })">요청
          </label>
          <template v-if="sheet.coc.requested">
            <span style="display: inline-flex; width: 14mm"><InspectField :model-value="String(sheet.coc.total)" :editable="true" type="number" align="center" :maxlength="4" label="CoC 요청 건수" test-id="smt-inspect-coc-total" @update:model-value="setCoc({ total: inspectQtyOf($event) ?? 0 })" /></span>건 · 대조 완료
            <span style="display: inline-flex; width: 14mm"><InspectField :model-value="String(sheet.coc.done)" :editable="true" type="number" align="center" :maxlength="4" label="CoC 대조 완료 건수" test-id="smt-inspect-coc-done" @update:model-value="setCoc({ done: inspectQtyOf($event) ?? 0 })" /></span>건
          </template>
          <span v-else :style="`color: ${MUTED}`">미요청</span>
        </span>
        <span v-else data-testid="smt-inspect-coc">{{ cocText }}</span>
        <span :style="`font-size: 8pt; color: ${MUTED}`">별첨 B · 요청 시 원본 PDF 제공</span>
      </div>
    </div>

    <div :style="AVOID">
      <h2 :style="H2"><span :style="H2_NO">04</span>특이사항 및 조치<span :style="H2_SIDE">부족 수량 · 대체 품번과 승인 근거 · 재검사 결과</span></h2>
      <div style="border: 0.25mm solid #c6d3da; min-height: 14mm; padding: 1.2mm 2mm">
        <InspectField :model-value="sheet.notes" :editable="editable" :auto="isAuto('notes')" multiline :maxlength="2000" label="특이사항 및 조치" test-id="smt-inspect-notes" @update:model-value="set('notes', $event)" />
      </div>
      <div :style="SIGN">
        <strong>자재 판정</strong>
        <span style="flex: none"><InspectChoice :options="DECISIONS" :model-value="sheet.decision" :editable="editable" label="자재 판정" test-id="smt-inspect-decision" @update:model-value="set('decision', $event)" /></span>
        <span style="margin-left: auto">검사자</span>
        <span :style="SIGN_NAME"><InspectField :model-value="sheet.inspector" :editable="editable" :maxlength="20" label="검사자" test-id="smt-inspect-inspector" @update:model-value="set('inspector', $event)" /></span>
        <span>승인자</span>
        <span :style="SIGN_NAME"><InspectField :model-value="sheet.approver" :editable="editable" :maxlength="20" label="승인자" test-id="smt-inspect-approver" @update:model-value="set('approver', $event)" /></span>
      </div>
      <footer :style="FOOTER">
        <span>샘플피씨비 · Sample PCB Co., Ltd.</span>
        <span :style="`color: ${MUTED}`">BOM-QC · Rev. 1.0 &nbsp;|&nbsp; 별첨 A 입고사진</span>
      </footer>
    </div>
  </article>

  <!-- 별첨 A — 부품 입고사진. 쪽마다 넷. -->
  <article v-if="showPhotos" data-smt-inspect-sheet data-smt-inspect-appendix data-testid="smt-inspect-bom-photos" :style="`${SHEET}; break-before: page; page-break-before: always`">
    <header :style="HEADER">
      <div>
        <div :style="BRAND">SMT Eyes / 별첨 A</div>
        <h1 :style="TITLE">부품 입고사진 내역</h1>
      </div>
      <div :style="HEADER_SIDE">
        <span>성적서 번호</span>
        <span :style="`${HEADER_VALUE}; ${issued ? 'font-weight: 700' : `color: ${WARN}`}`">{{ docNoText }}</span>
        <span>주문번호</span>
        <span :style="HEADER_VALUE">{{ sheet.orderNo }}</span>
      </div>
    </header>
    <p :style="NOTE">해당 입고 행 번호와 품번을 표시하고, 포장 및 라벨에 기재된 LOT 또는 Date Code를 식별할 수 있도록 촬영합니다.</p>
    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 3.5mm">
      <div v-for="(photo, index) in sheet.photos" :key="photo.fileId" :style="`${AVOID}; border: 0.25mm solid #b6c8d2; padding: 2.4mm; min-width: 0`" :data-testid="`smt-inspect-bom-photo-${String(index + 1)}`">
        <div style="font-weight: 700; margin-bottom: 1mm">사진 {{ photoNo(index) }} · 부품 라벨 및 포장</div>
        <InspectPhoto :file-id="photo.fileId" :url="photoUrls[photo.fileId] ?? null" :editable="editable" :height="74" :busy="uploading" :label="`사진 ${photoNo(index)}`" @add="emit('add-photo', $event)" @remove="emit('remove-photo', $event)" />
        <div :style="CAPTION">
          <strong style="white-space: nowrap">No. / P/N</strong>
          <span :style="CAPTION_VALUE"><InspectField :model-value="photo.label" :editable="editable" :label="`${photoNo(index)} No. / P/N`" test-id="smt-inspect-photo-label" @update:model-value="setPhoto(photo.fileId, { label: $event })" /></span>
        </div>
        <div :style="CAPTION">
          <strong style="white-space: nowrap">LOT / Date Code</strong>
          <span :style="CAPTION_VALUE"><InspectField :model-value="photo.lot" :editable="editable" placeholder="없으면 미표기" :label="`${photoNo(index)} LOT / Date Code`" test-id="smt-inspect-photo-lot" @update:model-value="setPhoto(photo.fileId, { lot: $event })" /></span>
        </div>
        <div :style="CAPTION">
          <strong style="white-space: nowrap">입고일 / 수량</strong>
          <span :style="CAPTION_VALUE"><InspectField :model-value="photo.arrival" :editable="editable" :label="`${photoNo(index)} 입고일 / 수량`" test-id="smt-inspect-photo-arrival" @update:model-value="setPhoto(photo.fileId, { arrival: $event })" /></span>
        </div>
      </div>
      <div v-if="canAddPhoto" :style="`${AVOID}; border: 0.25mm solid #b6c8d2; padding: 2.4mm; min-width: 0`" data-no-print>
        <div style="font-weight: 700; margin-bottom: 1mm">사진 {{ photoNo(sheet.photos.length) }} · 부품 라벨 및 포장</div>
        <InspectPhoto :file-id="null" :url="null" :editable="true" :height="74" :busy="uploading" :label="`사진 ${photoNo(sheet.photos.length)}`" test-id="smt-inspect-bom-photo-add" @add="emit('add-photo', $event)" @remove="emit('remove-photo', $event)" />
      </div>
    </div>
    <footer :style="FOOTER">
      <span>샘플피씨비 · Sample PCB Co., Ltd.</span>
      <span :style="`color: ${MUTED}`">BOM-QC / A</span>
    </footer>
  </article>
</template>
