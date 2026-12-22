<script setup lang="ts">
import { computed } from 'vue';
import type { AdminSmtWorkLineType, AdminSmtWorkOrderType } from '@sp/api-contract';
import { smtCount } from '../smt-format';
import { smtStamp } from '../smt-production';
import { SMT_CHECK_MOUNT_LABEL, smtWorkPinsText, smtWorkSidesText } from '../smt-work-order';

// 작업지시서(A4 가로) 인쇄 문서 — SmartSMT 의 「작업지시서 양식 0.1」(2026-12-16)의 칸과 차례 그대로다(docs/SMARTSMT_INTEGRATION.md §23.6).
// 미실장(NC) 부품은 부품 표 끝에 회색 줄로 잇는다 — 비워 둘 자리(REF)를 알리는 줄이라 수량과 확인이 없고, 머리의 종수 · 점수에도 들지 않는다.
// 양식에 없는 것 — PCB · 메탈마스크의 확인, 모자란 줄에 적은 사유 — 은 부품 표 아래에 적는다.
// 종이 서류라 디자인 시스템 밖이다(흰 종이 · mm · pt · 인라인 스타일 — "인쇄 문서" 예외, print/ 폴더).
const props = defineProps<{ sheet: AdminSmtWorkOrderType }>();

const PRICE = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
const price = (value: number | null): string => (value === null ? '' : PRICE.format(value));
const qty = (value: number | null): string => (value === null ? '' : smtCount(value));
const mark = (line: AdminSmtWorkLineType): string => (line.check === null ? '☐' : '☑');
const checkedBy = (line: AdminSmtWorkLineType): string => (line.check === null ? '' : `${smtStamp(line.check.at)} · ${line.check.by}`);

const parts = computed(() => props.sheet.lines.filter((line) => line.kind === 'part'));
/** 양식에 없는 자재 — PCB · 메탈마스크. */
const boards = computed(() =>
  props.sheet.lines
    .filter((line) => line.kind !== 'part')
    .map((line) => ({
      line,
      text: [
        `소요 ${smtCount(line.needQty)}`,
        line.boughtQty === null ? null : `구매 ${smtCount(line.boughtQty)}`,
        line.vendor === '' ? null : line.vendor,
        line.state === 'unordered' ? '발주 없음' : null,
        line.check?.note ?? null,
      ]
        .filter((part) => part !== null)
        .join(' · '),
      by: checkedBy(line),
    })),
);
const notes = computed(() =>
  parts.value.flatMap((line) => {
    const note = line.check?.note ?? null;
    return note === null ? [] : [{ key: line.key, text: `${String(line.no ?? '')}. ${line.partNo} — ${note} (${checkedBy(line)})` }];
  }),
);
const partsAmount = computed(() => (props.sheet.partsSupplied ? '사급' : props.sheet.partsAmount === null ? '' : `${smtCount(props.sheet.partsAmount)}원`));

const TD = 'border: 1px solid #888; padding: 0.8mm 1.2mm; vertical-align: middle; overflow-wrap: anywhere';
const HEAD = `${TD}; background: #d9d5e8; font-weight: 700; text-align: center; white-space: nowrap`;
const PART_HEAD = `${TD}; background: #f3e99a; font-weight: 700; text-align: center; white-space: nowrap`;
const C = `${TD}; text-align: center`;
const R = `${TD}; text-align: right; white-space: nowrap`;
const MARK = `${C}; font-size: 11pt; line-height: 1`;
const TABLE = 'width: 100%; border-collapse: collapse; table-layout: fixed';
const AVOID = 'break-inside: avoid; page-break-inside: avoid';
/** 수삽 줄은 옅은 노랑 — 양식의 색이다. */
const rowStyle = (line: AdminSmtWorkLineType): string => `${AVOID}${line.mount === 'THT' ? '; background: #fbf6cf' : ''}`;
const leftStyle = (line: AdminSmtWorkLineType): string => (line.leftQty !== null && line.leftQty < 0 ? `${C}; color: #b91c1c; font-weight: 700` : C);
</script>

<template>
  <article
    data-smt-work-sheet
    data-testid="smt-work-sheet"
    style="width: 297mm; min-height: 209mm; box-sizing: border-box; padding: 9mm; background: #fff; color: #222; font-family: 'Pretendard', 'Malgun Gothic', '맑은 고딕', sans-serif; font-size: 8pt; line-height: 1.35; -webkit-print-color-adjust: exact; print-color-adjust: exact"
  >
    <table :style="TABLE" data-testid="smt-work-sheet-head">
      <colgroup>
        <col style="width: 10.5%">
        <col style="width: 10.5%">
        <col style="width: 11%">
        <col style="width: 13%">
        <col style="width: 8.5%">
        <col style="width: 8%">
        <col style="width: 8.5%">
        <col style="width: 7%">
        <col style="width: 11.5%">
        <col>
      </colgroup>
      <tbody>
        <tr>
          <th :style="HEAD">견적일자</th>
          <td :style="C">{{ sheet.madeOn ?? '' }}</td>
          <th :style="HEAD">고객명</th>
          <td :style="C">{{ sheet.customerName === '' ? '' : `${sheet.customerName}님` }}</td>
          <th :style="HEAD">작업수량</th>
          <td :style="C">{{ qty(sheet.sets) }}</td>
          <th :style="HEAD">작업면수</th>
          <td :style="C">{{ smtWorkSidesText(sheet.sides) }}</td>
          <th :style="HEAD">부품 도급/사급</th>
          <td :style="R">{{ partsAmount }}</td>
        </tr>
        <tr>
          <th :style="HEAD">매출일자</th>
          <td :style="C">{{ sheet.paidOn ?? '' }}</td>
          <td colspan="8" :style="`${C}; font-weight: 700`">{{ sheet.heading }}</td>
        </tr>
        <tr>
          <th :style="HEAD">작업예정일자</th>
          <td :style="C">{{ sheet.plannedOn ?? '' }}</td>
          <th :style="HEAD">SMT 부품종수</th>
          <td :style="C">{{ qty(sheet.smtKinds) }}종</td>
          <th :style="HEAD">실장점수</th>
          <td :style="C">{{ qty(sheet.points) }}점</td>
          <th :style="HEAD">수삽종수</th>
          <td :style="C">{{ qty(sheet.thtKinds) }}</td>
          <th :style="HEAD">수삽핀총수</th>
          <td :style="C">{{ smtWorkPinsText(sheet) }}</td>
        </tr>
      </tbody>
    </table>

    <table :style="`${TABLE}; margin-top: 4mm`" data-testid="smt-work-sheet-parts">
      <colgroup>
        <col style="width: 3.6%">
        <col style="width: 13.5%">
        <col>
        <col style="width: 8.5%">
        <col style="width: 5.4%">
        <col style="width: 5.4%">
        <col style="width: 5.4%">
        <col style="width: 5.4%">
        <col style="width: 5.4%">
        <col style="width: 5.4%">
        <col style="width: 8.5%">
        <col style="width: 5%">
        <col style="width: 3.6%">
      </colgroup>
      <thead>
        <tr>
          <th :style="PART_HEAD">순번</th>
          <th :style="PART_HEAD">P/N</th>
          <th :style="PART_HEAD">REF</th>
          <th :style="PART_HEAD">PKG</th>
          <th :style="PART_HEAD">세트수량</th>
          <th :style="PART_HEAD">주문수량</th>
          <th :style="PART_HEAD">사급/도급</th>
          <th :style="PART_HEAD">구매수량</th>
          <th :style="PART_HEAD">소요수량</th>
          <th :style="PART_HEAD">잔여수량</th>
          <th :style="PART_HEAD">구매처</th>
          <th :style="PART_HEAD">단가</th>
          <th :style="PART_HEAD">확인</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="line in parts" :key="line.key" :style="rowStyle(line)">
          <td :style="C">{{ line.no }}</td>
          <td :style="TD">{{ line.partNo }}<div v-if="line.checkMount" style="color: #b91c1c; font-weight: 700">{{ SMT_CHECK_MOUNT_LABEL }}</div></td>
          <td :style="TD">{{ line.refs.join(', ') }}</td>
          <td :style="TD">{{ line.package ?? '' }}</td>
          <td :style="C">{{ qty(line.setQty) }}</td>
          <td :style="C">{{ qty(line.needQty) }}</td>
          <td :style="C">{{ line.supply === 'customer' ? '사급' : '도급' }}</td>
          <td :style="C">{{ qty(line.boughtQty) }}</td>
          <td :style="C">{{ qty(line.needQty) }}</td>
          <td :style="leftStyle(line)">{{ qty(line.leftQty) }}</td>
          <td :style="TD">{{ line.supply === 'customer' ? '' : line.vendor }}</td>
          <td :style="R">{{ price(line.unitPrice) }}</td>
          <td :style="MARK">{{ mark(line) }}</td>
        </tr>
        <tr v-for="line in sheet.ncLines" :key="line.key" :style="`${AVOID}; background: #ececec; color: #555`" data-nc>
          <td :style="C">{{ line.no }}</td>
          <td :style="TD">{{ line.partNo }}</td>
          <td :style="TD">{{ line.refs.join(', ') }}</td>
          <td :style="TD">{{ line.package ?? '' }}</td>
          <td :style="C">{{ qty(line.refs.length) }}</td>
          <td colspan="7" :style="`${C}; font-weight: 700`">미실장 (NC)</td>
          <td :style="C">—</td>
        </tr>
      </tbody>
    </table>

    <table :style="`${TABLE}; margin-top: 4mm`" data-testid="smt-work-sheet-notes">
      <colgroup>
        <col style="width: 10.5%">
        <col>
        <col style="width: 17%">
        <col style="width: 4%">
      </colgroup>
      <tbody>
        <tr v-for="board in boards" :key="board.line.key" :style="AVOID">
          <th :style="HEAD">{{ board.line.partNo }}</th>
          <td :style="TD">{{ board.text }}</td>
          <td :style="C">{{ board.by }}</td>
          <td :style="MARK">{{ mark(board.line) }}</td>
        </tr>
        <tr v-if="notes.length > 0">
          <th :style="HEAD">비고</th>
          <td colspan="3" :style="TD">
            <div v-for="note in notes" :key="note.key">{{ note.text }}</div>
          </td>
        </tr>
      </tbody>
    </table>
  </article>
</template>
