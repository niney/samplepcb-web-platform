<script setup lang="ts">
import { computed } from 'vue';
import type { AdminCaseCustomerType, AdminEstimateCompanyType } from '@sp/api-contract';
import { SMT_ESTIMATE_TITLES, type SmtEstimateGroupRow, type SmtEstimateKind, type SmtEstimateView } from '../smt-estimate';
import { smtAmount } from '../smt-format';

// 예상 견적(A4) 인쇄 문서 — smteyes [예상 견적] 창의 통합 견적서와 별첨(PCB · BOM · 메탈마스크 · SMT 견적서)을 같은 짜임으로 그린다
// (docs/SMARTSMT_INTEGRATION.md §12.16). 내용은 smt-estimate.ts 가 만든다 — 이 파일은 kind 로 고른 한 장을 그리기만 한다.
// 머리(이름 · 견적번호 · 견적일자) → 수신 · 공급자 → 표 → (PCB 사양) → Remark → 결제계좌 · 합계 · 확인 필요.
// 종이 서류라 디자인 시스템 밖이다(흰 종이 · mm · pt · 인라인 스타일 — "인쇄 문서" 예외, print/ 폴더). 통합 견적서의 「별첨」은 단추다(attach 를 올린다).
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

const doc = computed(() => props.view.docs[props.kind]);
const money = (value: number | null): string => (value === null ? '—' : smtAmount(value, props.view.currency));
const orDash = (value: string | null | undefined): string => (value === null || value === undefined || value.trim() === '' ? '—' : value);

const recipientRows = computed<[string, string][]>(() => {
  const r = props.recipient;
  if (r === null) return [['이름', orDash(props.ownerName)]];
  return [
    ['회사명', orDash(r.companyName)],
    ['이름', orDash(r.name)],
    ['연락처', orDash(r.phone)],
    ['E-mail', orDash(r.email)],
  ];
});
const supplierRows = computed<[string, string][]>(() => {
  const s = props.supplier;
  if (s === null) return [];
  return [
    ['상호', orDash(s.name)],
    ['대표자', orDash(s.owner)],
    ['주소', s.addr.trim() === '' ? '—' : `${s.zip.trim() === '' ? '' : `(${s.zip}) `}${s.addr}`],
    ['연락처', orDash(s.tel)],
    ['담당자', orDash(s.managerName)],
    ['E-mail', orDash(s.managerEmail)],
  ];
});
const dueText = computed(() => {
  const { dueDate, dueDays } = props.view;
  if (dueDate === null) return '—';
  return dueDays === null || dueDays === 0 ? dueDate : `${dueDate} (견적일보다 ${String(Math.abs(dueDays))}일 ${dueDays < 0 ? '앞' : '뒤'})`;
});
const dueWarn = computed(() => props.view.dueDays !== null && props.view.dueDays < 0);
// PCB 사양 — 세 칸씩 한 줄(항목 · 값 ×3).
const specRows = computed(() => {
  const rows: [string, string][][] = [];
  for (let index = 0; index < doc.value.specs.length; index += 3) rows.push(doc.value.specs.slice(index, index + 3));
  return rows;
});
const withAttach = computed(() => props.kind === 'total');

const TH = 'border: 1px solid #d4d4d4; background: #f3f4f6; padding: 1.6mm 2mm; font-weight: 700; text-align: center; white-space: nowrap';
const TD = 'border: 1px solid #d4d4d4; padding: 1.5mm 2mm; vertical-align: middle';
const GROUP = `${TD}; text-align: center; font-weight: 700; background: #fafafa`;
const NUM = `${TD}; text-align: right; white-space: nowrap`;
const TAG = 'display: inline-block; margin-left: 0.5mm; border: 1px solid #d4d4d4; border-radius: 1mm; padding: 0 1.2mm; font-size: 7pt; white-space: nowrap';
const PARTY = 'border: 1px solid #d4d4d4; border-radius: 1.5mm; padding: 3mm 4mm';
const AVOID = 'break-inside: avoid; page-break-inside: avoid';
const tagStyle = (row: SmtEstimateGroupRow): string => `${TAG}; color: ${row.tagTone === 'warn' ? '#c2410c' : '#555'}`;
const amountStyle = (row: SmtEstimateGroupRow): string =>
  `${NUM}; ${row.amountWarn ? 'color: #c2410c; ' : ''}${row.kind === 'subtotal' ? 'font-weight: 700; background: #f7f7f7' : ''}`;
</script>

<template>
  <article
    data-smt-estimate-sheet
    :data-kind="kind"
    style="width: 210mm; min-height: 296mm; box-sizing: border-box; padding: 12mm 13mm; background: #fff; color: #111; font-family: 'Pretendard', 'Malgun Gothic', '맑은 고딕', sans-serif; font-size: 8.5pt; line-height: 1.45; -webkit-print-color-adjust: exact; print-color-adjust: exact"
  >
    <!-- 머리 -->
    <header style="display: flex; align-items: flex-start; justify-content: space-between; gap: 6mm; margin-bottom: 3mm">
      <div>
        <h1 style="margin: 0; font-size: 19pt; font-weight: 800; letter-spacing: -0.3pt" data-testid="smt-estimate-title">{{ doc.title }}</h1>
        <div v-if="view.provisional" style="margin-top: 1mm; color: #b91c1c">확정 견적은 담당자 검토 후 안내됩니다</div>
        <div style="margin-top: 1.5mm; font-size: 10pt; font-weight: 700">{{ orDash(view.name) }}</div>
      </div>
      <div style="font-size: 10pt; font-weight: 800; letter-spacing: 0.5pt; color: #1d4ed8">SAMPLEPCB</div>
    </header>
    <div style="display: flex; flex-wrap: wrap; gap: 1mm 6mm; margin-bottom: 3mm; color: #444" data-testid="smt-estimate-meta">
      <span><b>견적번호</b> {{ orDash(view.quoteId) }}</span>
      <span><b>견적일자</b> {{ orDash(view.quoteDate) }}</span>
      <span><b>유효기간</b> <span style="color: #888">견적서에 없음</span></span>
    </div>

    <!-- 수신 · 공급자 -->
    <section style="display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; margin-bottom: 4mm">
      <div :style="PARTY" data-testid="smt-estimate-recipient">
        <div style="margin-bottom: 1.5mm; font-weight: 700">수신</div>
        <div v-for="[label, value] in recipientRows" :key="label" style="display: flex; gap: 2mm; padding: 0.4mm 0">
          <span style="width: 15mm; flex-shrink: 0; color: #666">{{ label }}</span>
          <span style="min-width: 0; word-break: break-all">{{ value }}</span>
        </div>
      </div>
      <div :style="PARTY" data-testid="smt-estimate-supplier">
        <div style="margin-bottom: 1.5mm; font-weight: 700">공급자</div>
        <div v-for="[label, value] in supplierRows" :key="label" style="display: flex; gap: 2mm; padding: 0.4mm 0">
          <span style="width: 15mm; flex-shrink: 0; color: #666">{{ label }}</span>
          <span style="min-width: 0; word-break: break-all">{{ value }}</span>
        </div>
        <div v-if="supplierRows.length === 0" style="color: #888">쇼핑몰 기본환경설정을 읽지 못했습니다</div>
      </div>
    </section>

    <!-- 표 — 구분 · 구분 · 항목 … (통합 · 메탈마스크 · SMT) -->
    <table v-if="doc.grouped !== null && doc.grouped.length > 0" style="width: 100%; border-collapse: collapse; table-layout: fixed" data-testid="smt-estimate-table">
      <thead>
        <tr>
          <th :style="`${TH}; width: 20mm`">구분</th>
          <th :style="`${TH}; width: 30mm`">구분</th>
          <th :style="TH">항목</th>
          <th :style="`${TH}; width: 20mm`">적용 수량</th>
          <th :style="`${TH}; width: 20mm`">단가</th>
          <th :style="`${TH}; width: 28mm`">금액</th>
          <th v-if="withAttach" :style="`${TH}; width: 11mm`">비고</th>
        </tr>
      </thead>
      <tbody>
        <!-- 줄에 break-inside: avoid 를 걸지 않는다 — 아래로 합친 구분 칸(rowspan)이 있는 줄에 걸면 묶음 전체가 다음 쪽으로 밀린다. -->
        <tr v-for="(row, index) in doc.grouped" :key="index">
          <td v-if="row.g1 !== null" :rowspan="row.g1.span" :style="GROUP">{{ row.g1.text }}</td>
          <td v-if="row.g2 !== null" :rowspan="row.g2.span" :style="GROUP">{{ row.g2.text }}</td>
          <template v-if="row.kind === 'subtotal'">
            <td colspan="3" :style="`${TD}; font-weight: 700; background: #f7f7f7`">{{ row.name }}</td>
          </template>
          <template v-else>
            <td :style="TD">
              <div>
                {{ row.name }} <span v-if="row.tag !== ''" :style="tagStyle(row)">{{ row.tag }}</span>
              </div>
              <div v-if="row.sub !== ''" style="font-size: 7.5pt; color: #777">{{ row.sub }}</div>
            </td>
            <td :style="`${TD}; text-align: center`">{{ row.qty }}</td>
            <td :style="NUM">{{ row.unit }}</td>
          </template>
          <td :style="amountStyle(row)">{{ row.amount }}</td>
          <td v-if="withAttach && row.attach !== null" :rowspan="row.attach.span" :style="`${TD}; text-align: center`">
            <button
              v-if="row.attach.kind !== null"
              type="button"
              style="border: 0; background: none; padding: 0; color: #1d4ed8; text-decoration: underline; cursor: pointer; font: inherit"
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

    <!-- 표 — No · 품명 · 규격 … (PCB · BOM) -->
    <table v-else-if="doc.list !== null && doc.list.length > 0" style="width: 100%; border-collapse: collapse; table-layout: fixed" data-testid="smt-estimate-table">
      <thead>
        <tr>
          <th :style="`${TH}; width: 10mm`">No</th>
          <th :style="`${TH}; width: 50mm`">품명</th>
          <th :style="TH">규격</th>
          <th :style="`${TH}; width: 20mm`">수량</th>
          <th :style="`${TH}; width: 20mm`">단가</th>
          <th :style="`${TH}; width: 24mm`">금액</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in doc.list" :key="row.no" :style="`${AVOID}; ${row.muted ? 'color: #888' : ''}`">
          <td :style="`${TD}; text-align: center`">{{ row.no }}</td>
          <td :style="`${TD}; word-break: break-all`">
            {{ row.name }}
            <template v-for="mark in row.marks" :key="mark">{{ ' ' }}<span :style="`${TAG}; color: ${mark === '가격 없음' || mark === '담당자 견적' || mark === '금액 미정' ? '#c2410c' : '#555'}`">{{ mark }}</span></template>
          </td>
          <td :style="`${TD}; word-break: break-word`">{{ row.spec }}</td>
          <td :style="NUM">{{ row.qty }}</td>
          <td :style="NUM">{{ row.unit }}</td>
          <td :style="NUM">{{ row.amount }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else style="margin: 0; border: 1px solid #d4d4d4; padding: 4mm; color: #777" data-testid="smt-estimate-empty">{{ doc.empty }}</p>

    <!-- PCB 사양 -->
    <section v-if="specRows.length > 0" :style="`margin-top: 4mm; ${AVOID}`" data-testid="smt-estimate-specs">
      <div style="margin-bottom: 1.2mm; font-weight: 700">PCB 사양</div>
      <table style="width: 100%; border-collapse: collapse; table-layout: fixed">
        <tbody>
          <tr v-for="(cells, index) in specRows" :key="index">
            <template v-for="[label, value] in cells" :key="label">
              <td :style="`${TD}; width: 26mm; background: #fafafa; color: #555`">{{ label }}</td>
              <td :style="TD">{{ value }}</td>
            </template>
            <td v-if="cells.length < 3" :colspan="(3 - cells.length) * 2" :style="TD" />
          </tr>
        </tbody>
      </table>
    </section>

    <!-- Remark · 바닥 -->
    <section :style="`margin-top: 4mm; ${AVOID}`" data-testid="smt-estimate-foot">
      <div style="display: grid; grid-template-columns: 1fr 70mm; gap: 6mm; align-items: start">
        <div>
          <div style="margin-bottom: 1mm; font-weight: 700">Remark</div>
          <div style="display: flex; gap: 2mm; padding: 0.4mm 0">
            <span style="width: 22mm; flex-shrink: 0; color: #666">희망 납품일</span>
            <span :style="dueWarn ? 'color: #c2410c; font-weight: 700' : ''">{{ dueText }}</span>
          </div>
          <div style="display: flex; gap: 2mm; padding: 0.4mm 0">
            <span style="width: 22mm; flex-shrink: 0; color: #666">비고</span>
            <span style="white-space: pre-wrap">{{ orDash(view.remark) }}</span>
          </div>
          <div v-if="view.remarkWarn.trim() !== ''" style="display: flex; gap: 2mm; padding: 0.4mm 0; color: #c2410c">
            <span style="width: 22mm; flex-shrink: 0">주의 문구</span>
            <span style="white-space: pre-wrap">{{ view.remarkWarn }}</span>
          </div>
          <div style="display: flex; gap: 2mm; padding: 0.4mm 0">
            <span style="width: 22mm; flex-shrink: 0; color: #666">결제계좌</span>
            <span>{{ orDash(supplier?.bankAccount) }}</span>
          </div>
          <div v-if="doc.pending !== ''" style="display: flex; gap: 2mm; padding: 0.4mm 0; color: #c2410c" data-testid="smt-estimate-pending">
            <span style="width: 22mm; flex-shrink: 0">확인 필요</span>
            <span>{{ doc.pending }}</span>
          </div>
        </div>
        <table style="width: 100%; border-collapse: collapse" data-testid="smt-estimate-totals">
          <tbody>
            <tr>
              <td :style="`${TD}; background: #fafafa`">공급가액{{ kind === 'total' && view.estimated ? ' (추정)' : '' }}</td>
              <td :style="NUM">{{ money(doc.supply) }}</td>
            </tr>
            <tr>
              <td :style="`${TD}; background: #fafafa`">부가세</td>
              <td :style="NUM">{{ money(doc.vat) }}</td>
            </tr>
            <tr>
              <td :style="`${TD}; background: #fafafa; font-weight: 700`">총합계 (VAT 포함)</td>
              <td :style="`${NUM}; font-size: 10.5pt; font-weight: 800`">{{ money(doc.total) }}</td>
            </tr>
            <tr v-if="kind === 'total' && confirmedTotal !== null" data-testid="smt-estimate-confirmed">
              <td :style="`${TD}; background: #ecfdf3; font-weight: 700; color: #15803d`">관리자 확정 합계</td>
              <td :style="`${NUM}; font-weight: 800; color: #15803d`">{{ money(confirmedTotal) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </article>
</template>
