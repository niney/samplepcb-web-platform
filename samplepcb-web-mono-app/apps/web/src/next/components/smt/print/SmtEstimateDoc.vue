<script setup lang="ts">
import { computed } from 'vue';
import type { AdminCaseCustomerType, AdminEstimateCompanyType } from '@sp/api-contract';
// 견적서 종이 틀은 고객 BOM 견적서와 한 벌이라 옛 폴더의 것을 그대로 쓴다(docs/ADMIN_NEXT_UI.md 허용 예외).
import EstimatePaper, { type EstimateInfoRow, type EstimateTotalRow } from '@/components/estimate/EstimatePaper.vue';
import { SMT_ESTIMATE_TITLES, type SmtEstimateGroupRow, type SmtEstimateKind, type SmtEstimateView } from '../smt-estimate';
import { smtAmount } from '../smt-format';

// 예상 견적(A4) 인쇄 문서 — 통합 견적서와 별첨(PCB · BOM · 메탈마스크 · SMT 견적서) 중 kind 로 고른 한 장
// (docs/SMARTSMT_INTEGRATION.md §12.16). 내용은 smt-estimate.ts 가 만든다. 모양은 Figma 「Admin_PCB 견적서」 묶음
// (2427:35551 — SMT 2481:38160 · 통합 2481:38665, 메탈마스크는 시안이 없어 SMT 와 같은 모양)이고 종이 틀은 EstimatePaper 다.
// 시안과 다르게 둔 것은 docs/FIGMA_PAGES.md. 통합 견적서의 「별첨」은 단추다(attach 를 올린다).
const props = defineProps<{
  view: SmtEstimateView;
  kind: SmtEstimateKind;
  /** 수신 — 견적서 주인의 회원 정보(상세 API). 없으면 이름만. */
  recipient: AdminCaseCustomerType | null;
  supplier: AdminEstimateCompanyType | null;
  ownerName: string | null;
  /** 관리자가 확정한 합계(부가세 포함) — 통합 견적서 바닥에 한 줄. 확정 전이면 null. */
  confirmedTotal: number | null;
}>();
const emit = defineEmits<{ attach: [kind: SmtEstimateKind] }>();

const CANCEL_NOTICE = '주문 결제 후, 제작에 들어가면 PCB / SMT는 작업 취소가 불가합니다.';
const WARN_MARKS: readonly string[] = ['가격 없음', '담당자 견적', '금액 미정'];

const doc = computed(() => props.view.docs[props.kind]);
const isTotal = computed(() => props.kind === 'total');
const money = (value: number | null): string => (value === null ? '—' : smtAmount(value, props.view.currency));
const orDash = (value: string | null | undefined): string => (value === null || value === undefined || value.trim() === '' ? '—' : value);

const meta = computed<[string, string][]>(() => [
  ['견적번호', orDash(props.view.quoteId)],
  ['견적일자', orDash(props.view.quoteDate)],
  ['유효기간', orDash(props.view.validUntil)],
]);
const recipientRows = computed<[string, string][]>(() => {
  const r = props.recipient;
  if (r === null) return [['이름', orDash(props.ownerName)]];
  return [
    ['회사명', orDash(r.companyName)],
    ['이름', orDash(r.name)],
    ['연락처', orDash(r.phone)],
    ['이메일', orDash(r.email)],
  ];
});

const info = computed<EstimateInfoRow[]>(() => {
  const { dueDate, dueDays } = props.view;
  if (dueDate === null) return [{ label: '희망 납품일', value: '—' }];
  const gap = dueDays === null || dueDays === 0 ? '' : ` (견적일보다 ${String(Math.abs(dueDays))}일 ${dueDays < 0 ? '앞' : '뒤'})`;
  return [{ label: '희망 납품일', value: `${dueDate}${gap}`, warn: dueDays !== null && dueDays < 0 }];
});
const totals = computed<EstimateTotalRow[]>(() => [
  { label: `공급가액${isTotal.value && props.view.estimated ? ' (추정)' : ''}`, value: money(doc.value.supply) },
  { label: '부가세', value: money(doc.value.vat) },
  { label: '총합계 (VAT 포함)', value: money(doc.value.total) },
  ...(isTotal.value && props.confirmedTotal !== null
    ? [{ label: '관리자 확정 합계', value: money(props.confirmedTotal), tone: 'ok' as const, testid: 'smt-estimate-confirmed' }]
    : []),
]);

// 묶음 표 — 첫째 구분마다 tbody 하나. 짧은 묶음은 구분 칸을 아래로 합치고(시안) 쪽 경계에서 갈리지 않게 둔다.
// 긴 묶음(SMT 견적서의 PCBA)은 칸을 합치지 않고 첫 줄에만 이름을 적는다 — 합친 칸이 쪽 경계에서 갈리면 선이 어긋난다.
const KEEP_ROWS = 6;
interface KeyCell {
  text: string;
  span: number;
  /** 묶음 끝까지 내려오는 칸. */
  end: boolean;
  /** 아래 줄과 이어지는 칸(사이 선을 긋지 않는다). */
  open: boolean;
}
interface SheetRow {
  row: SmtEstimateGroupRow;
  g1: KeyCell | null;
  g2: KeyCell | null;
}
const keyCells = (rows: readonly SmtEstimateGroupRow[], pick: (row: SmtEstimateGroupRow) => SmtEstimateGroupRow['g1'], merged: boolean): (KeyCell | null)[] => {
  let end = 0;
  return rows.map((row, index) => {
    const cell = pick(row);
    if (cell !== null) end = index + cell.span;
    if (merged) return cell === null ? null : { text: cell.text, span: cell.span, end: end === rows.length, open: false };
    return { text: cell?.text ?? '', span: 1, end: index === rows.length - 1, open: index + 1 < end };
  });
};
const groups = computed<{ keep: boolean; rows: SheetRow[] }[]>(() => {
  const chunks: SmtEstimateGroupRow[][] = [];
  for (const row of doc.value.grouped ?? []) {
    const last = chunks.at(-1);
    if (last === undefined || row.g1 !== null) chunks.push([row]);
    else last.push(row);
  }
  return chunks.map((rows) => {
    // 비고(별첨) 칸은 늘 합친 칸이라 통합 견적서의 묶음은 길어도 합친다.
    const keep = rows.length <= KEEP_ROWS || isTotal.value;
    const g1 = keyCells(rows, (row) => row.g1, keep);
    const g2 = keyCells(rows, (row) => row.g2, keep);
    return { keep, rows: rows.map((row, index) => ({ row, g1: g1[index] ?? null, g2: g2[index] ?? null })) };
  });
});

// PCB 사양 — 두 단. 줄무늬가 행 단위로 맞게 홀수면 빈 칸 하나로 짝을 맞춘다.
const specCells = computed<([string, string] | null)[]>(() => {
  const cells: ([string, string] | null)[] = [...doc.value.specs];
  if (cells.length % 2 === 1) cells.push(null);
  return cells;
});
const remark = computed(() => props.view.remark.trim());
const remarkWarn = computed(() => props.view.remarkWarn.trim());
const hasNotes = computed(() => isTotal.value || remark.value !== '' || remarkWarn.value !== '' || doc.value.pending !== '');
</script>

<template>
  <EstimatePaper
    data-smt-estimate-sheet
    :data-kind="kind"
    :title="doc.title"
    :subtitle="orDash(view.name)"
    :notice="view.provisional ? '확정 견적은 담당자 검토 후 안내됩니다' : ''"
    :meta="meta"
    :supplier="supplier"
    :info="info"
    :totals="totals"
    testid="smt-estimate"
  >
    <template #recipient>
      <template v-for="[label, value] in recipientRows" :key="label">
        <dt>{{ label }}</dt>
        <dd>{{ value }}</dd>
      </template>
    </template>

    <!-- 표 — 구분 · 구분 · 항목 …(통합 · 메탈마스크 · SMT). -->
    <table v-if="groups.length > 0" class="est-table" data-testid="smt-estimate-table">
      <colgroup>
        <col style="width: 70px">
        <col style="width: 110px">
        <col>
        <col style="width: 63px">
        <col style="width: 97px">
        <col style="width: 97px">
        <col v-if="isTotal" style="width: 47px">
      </colgroup>
      <thead>
        <tr>
          <th class="est-first">구분</th>
          <th>구분</th>
          <th>항목</th>
          <th>적용 수량</th>
          <th>단가</th>
          <th :class="{ 'est-last': !isTotal }">금액</th>
          <th v-if="isTotal" class="est-last">비고</th>
        </tr>
      </thead>
      <tbody v-for="(group, groupIndex) in groups" :key="groupIndex" :class="{ 'est-keep': group.keep }">
        <tr v-for="({ row, g1, g2 }, index) in group.rows" :key="index" class="est-row" :class="{ 'est-subtotal': row.kind === 'subtotal' }">
          <td v-if="g1 !== null" :rowspan="g1.span" class="est-first est-key est-num" :class="{ 'est-end': g1.end, 'est-open': g1.open }">{{ g1.text }}</td>
          <td v-if="g2 !== null" :rowspan="g2.span" class="est-key est-text" :class="{ 'est-end': g2.end, 'est-open': g2.open }">{{ g2.text }}</td>
          <td v-if="row.kind === 'subtotal'" colspan="3" class="est-text">{{ row.name }}</td>
          <template v-else>
            <td class="est-text">
              <div>
                {{ row.name }} <span v-if="row.tag !== ''" class="est-tag" :class="{ 'est-warn': row.tagTone === 'warn' }">{{ row.tag }}</span>
              </div>
              <div v-if="row.sub !== ''" class="est-sub-text">{{ row.sub }}</div>
            </td>
            <td class="est-num">{{ row.qty }}</td>
            <td class="est-num">{{ row.unit }}</td>
          </template>
          <td class="est-num" :class="{ 'est-warn': row.amountWarn, 'est-last': !isTotal }">{{ row.amount }}</td>
          <td v-if="isTotal && row.attach !== null" :rowspan="row.attach.span" class="est-key est-num est-end est-last">
            <button
              v-if="row.attach.kind !== null"
              type="button"
              class="est-attach"
              :data-testid="`smt-estimate-attach-${row.attach.kind}`"
              :title="`${SMT_ESTIMATE_TITLES[row.attach.kind]} 보기`"
              @click="emit('attach', row.attach.kind)"
            >
              별첨
            </button>
          </td>
        </tr>
      </tbody>
    </table>

    <!-- 표 — No · 품명 · 규격 …(PCB · BOM) -->
    <table v-else-if="doc.list !== null && doc.list.length > 0" class="est-table" data-testid="smt-estimate-table">
      <colgroup>
        <col style="width: 45px">
        <col style="width: 192px">
        <col>
        <col style="width: 63px">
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
        <tr v-for="row in doc.list" :key="row.no" class="est-row" :class="{ 'est-muted': row.muted }">
          <td class="est-first est-num">{{ row.no }}</td>
          <td class="est-text">
            {{ row.name }}
            <template v-for="mark in row.marks" :key="mark">{{ ' ' }}<span class="est-tag" :class="{ 'est-warn': WARN_MARKS.includes(mark) }">{{ mark }}</span></template>
          </td>
          <td class="est-text">{{ row.spec }}</td>
          <td class="est-num">{{ row.qty }}</td>
          <td class="est-num">{{ row.unit }}</td>
          <td class="est-num est-last">{{ row.amount }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else class="est-empty" data-testid="smt-estimate-empty">{{ doc.empty }}</p>

    <!-- PCB 사양 -->
    <section v-if="specCells.length > 0" class="est-spec" data-testid="smt-estimate-specs">
      <h3 class="est-spec-head">PCB 사양</h3>
      <div class="est-spec-head" aria-hidden="true" />
      <div v-for="(cell, index) in specCells" :key="index" class="est-spec-cell">
        <template v-if="cell !== null">
          <span>{{ cell[0] }}</span>
          <span>{{ cell[1] }}</span>
        </template>
      </div>
    </section>

    <template v-if="hasNotes" #remark>
      <div :class="{ 'est-remark': isTotal }">
        <h3 v-if="isTotal" class="est-remark-title">Remark</h3>
        <ul class="est-notes">
          <li v-if="doc.pending !== ''" class="est-strong" data-testid="smt-estimate-pending">확인 필요 {{ doc.pending }}</li>
          <li v-if="remark !== ''"><span class="est-pre">비고: {{ remark }}</span></li>
          <li v-if="remarkWarn !== ''" class="est-red"><span class="est-pre">{{ remarkWarn }}</span></li>
          <li v-if="isTotal" class="est-red">{{ CANCEL_NOTICE }}</li>
        </ul>
      </div>
    </template>
  </EstimatePaper>
</template>
