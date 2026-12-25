<script setup lang="ts">
import { computed } from 'vue';
import { smtAmount } from '../smt-format';
import type { SmtReportCell, SmtReportTable, SmtReportTone, SmtReportView } from '../smt-report';

// 관리자 검토서(A4) 인쇄 문서 — smteyes 「제조 분석 리포트」와 같은 짜임(표지 요약 → 1~6장)으로 받은 견적서를 한 문서로 묶는다
// (docs/SMARTSMT_INTEGRATION.md §12.15). 내용은 smt-report.ts 가 만든다 — 이 파일은 그리기만 한다.
// 종이 서류라 디자인 시스템 밖이다(흰 종이 · 검은 글자 · mm · pt, 인라인 스타일 — docs/ADMIN_NEXT_UI.md 의 "인쇄 문서" 예외, print/ 폴더).
// 여러 쪽으로 흐르는 문서라 쪽 여백은 인쇄 대화상자의 @page 가 맡고(미리보기에서는 이 문서의 padding), 표의 줄은 쪽 사이에서 잘리지 않게 한다.
// 그림은 SmartSMT 가 파일로 함께 보낼 때만 온다(SMARTSMT_REPORT_IMAGE_PARTS) — 없으면 그 자리를 그리지 않는다.
const props = defineProps<{
  report: SmtReportView;
  /** 받은 그림 — part 는 report_gerber_top 같은 파일 파트 이름. */
  images: { part: string; label: string; src: string }[];
  /** 관리자가 확정한 합계(부가세 포함). 확정 전이면 null. */
  confirmedTotal: number | null;
}>();

const money = (value: number | null): string => smtAmount(value, props.report.currency);
const estimatedMark = computed(() => (props.report.estimated ? ' (추정)' : ''));
const coverImages = computed(() => props.images.filter((image) => /^report_(gerber|board)_/.test(image.part)));
const smtImages = computed(() => props.images.filter((image) => /^report_(nc|tht)_/.test(image.part)));

const TONE_COLOR: Readonly<Record<SmtReportTone, string>> = { ok: '#15803d', warn: '#c2410c', muted: '#777', strong: '#111' };
const BADGE_BG: Readonly<Record<SmtReportTone, string>> = { ok: '#dcfce7', warn: '#ffedd5', muted: '#eee', strong: '#eee' };

const cellStyle = (table: SmtReportTable, index: number, cell: SmtReportCell): string => {
  const parts = ['border-bottom: 1px solid #e2e2e2', 'padding: 1.5mm 2mm', 'vertical-align: top', 'word-break: break-word'];
  if (table.right?.includes(index) === true) parts.push('text-align: right', 'white-space: nowrap');
  if (cell.badge !== true && cell.tone !== undefined) parts.push(`color: ${TONE_COLOR[cell.tone]}`);
  if (cell.tone === 'strong') parts.push('font-weight: 700');
  return parts.join('; ');
};
const headStyle = (table: SmtReportTable, index: number): string => {
  const width = table.widths?.[index] ?? null;
  return [
    'border-top: 1.5px solid #222',
    'border-bottom: 1px solid #ccc',
    'background: #f5f5f5',
    'padding: 1.5mm 2mm',
    'font-weight: 600',
    'color: #444',
    table.right?.includes(index) === true ? 'text-align: right' : 'text-align: left',
    width === null ? '' : `width: ${String(width)}mm`,
  ]
    .filter((part) => part !== '')
    .join('; ');
};
const badgeStyle = (tone: SmtReportTone | undefined): string =>
  `display: inline-block; border-radius: 99px; padding: 0.3mm 2.2mm; font-size: 7.5pt; font-weight: 700; white-space: nowrap; background: ${BADGE_BG[tone ?? 'muted']}; color: ${TONE_COLOR[tone ?? 'muted']}`;

const SECTION_TITLE = 'margin: 0; font-size: 12pt; font-weight: 700';
const TABLE_TITLE = 'margin: 0; font-size: 9.5pt; font-weight: 700';
const SIDE = 'font-size: 8pt; color: #777';
const BOX = 'border: 1px solid #f1e3d3; border-radius: 2mm; background: #fffaf5; padding: 3mm 4mm';
const AVOID = 'break-inside: avoid; page-break-inside: avoid';
</script>

<template>
  <article
    data-smt-report-sheet
    style="width: 210mm; min-height: 296mm; box-sizing: border-box; padding: 12mm 13mm; background: #fff; color: #111; font-family: 'Pretendard', 'Malgun Gothic', '맑은 고딕', sans-serif; font-size: 8.5pt; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact"
  >
    <!-- 머리 -->
    <header style="display: flex; align-items: flex-end; justify-content: space-between; gap: 6mm; margin-bottom: 5mm">
      <div>
        <div style="font-size: 9pt; font-weight: 700; letter-spacing: 0.5pt; color: #1d4ed8">SAMPLEPCB</div>
        <h1 style="margin: 0; font-size: 20pt; font-weight: 800; letter-spacing: -0.3pt">SMT 검토서</h1>
        <div :style="SIDE">관리자 검토서 — 받은 견적서 기준</div>
      </div>
      <div style="text-align: right">
        <div style="font-size: 10pt"><b>Date</b> : {{ report.quoteDate ?? '—' }}</div>
        <div style="font-size: 8.5pt; color: #555">견적번호 {{ report.quoteId ?? '—' }}</div>
        <div style="font-size: 8pt; color: #777">{{ report.headline }}</div>
      </div>
    </header>

    <!-- 판정 · 예상 합계 -->
    <section style="display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; margin-bottom: 4mm" data-testid="smt-report-cover">
      <div :style="`border-radius: 2.5mm; padding: 4mm 5mm; background: ${report.verdict.ok ? '#ecfdf3' : '#fff1e6'}`">
        <div style="font-size: 9.5pt; font-weight: 700">검토 내용</div>
        <div :style="`margin-top: 1mm; font-size: 17pt; font-weight: 800; color: ${report.verdict.ok ? '#15803d' : '#ea580c'}`">{{ report.verdict.text }}</div>
        <div style="margin-top: 1mm; color: #444">{{ report.verdict.note }}</div>
      </div>
      <div style="border-radius: 2.5mm; padding: 4mm 5mm; background: #eaf1ff">
        <div style="font-size: 9.5pt; font-weight: 700">현재 예상 합계{{ estimatedMark }}</div>
        <div style="margin-top: 1mm; font-size: 17pt; font-weight: 800; color: #2563eb">{{ money(report.total) }}</div>
        <div style="margin-top: 1mm; font-weight: 700">공급가 {{ money(report.supply) }} + VAT {{ money(report.vat) }}</div>
        <div v-if="confirmedTotal !== null" style="margin-top: 1mm; font-weight: 700; color: #15803d" data-testid="smt-report-confirmed">
          관리자 확정 합계 {{ money(confirmedTotal) }} (부가세 포함)
        </div>
      </div>
    </section>

    <section style="display: grid; grid-template-columns: repeat(4, 1fr); border-top: 1px solid #222; border-bottom: 1px solid #222; margin-bottom: 4mm" data-testid="smt-report-stats">
      <div v-for="(stat, index) in report.stats" :key="stat.label" :style="`padding: 3mm 4mm; ${index === 0 ? '' : 'border-left: 1px solid #ddd'}`">
        <div style="font-size: 13pt; font-weight: 800">{{ stat.value }}</div>
        <div style="color: #666">{{ stat.label }}</div>
      </div>
    </section>

    <section v-if="coverImages.length > 0" style="display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; margin-bottom: 4mm" data-testid="smt-report-images">
      <figure v-for="image in coverImages" :key="image.part" :style="`margin: 0; ${AVOID}`">
        <figcaption style="margin-bottom: 1mm; font-weight: 700">{{ image.label }}</figcaption>
        <img :src="image.src" :alt="image.label" style="display: block; width: 100%; border-radius: 2mm; background: #15171c">
      </figure>
    </section>

    <section v-if="report.confirm.length > 0" :style="`${BOX}; ${AVOID}; margin-bottom: 5mm`" data-testid="smt-report-confirm">
      <div style="font-size: 10pt; font-weight: 700">주문 확정 전 확인이 필요합니다.</div>
      <ul style="margin: 1.5mm 0 0; padding-left: 4.5mm; list-style: disc">
        <li v-for="line in report.confirm" :key="line">{{ line }}</li>
      </ul>
    </section>

    <!-- 본문 — 요약 · 1~6장 -->
    <section v-for="section in report.sections" :key="section.key" style="margin-top: 6mm" :data-testid="`smt-report-${section.key}`">
      <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 4mm; margin-bottom: 2mm; break-after: avoid; page-break-after: avoid">
        <h2 :style="SECTION_TITLE">{{ section.title }}</h2>
        <span v-if="section.side !== undefined" :style="SIDE">{{ section.side }}</span>
      </div>

      <div
        v-if="section.stats !== undefined"
        :style="`display: grid; grid-template-columns: repeat(${String(section.stats.length)}, 1fr); border-top: 1px solid #222; border-bottom: 1px solid #222; margin-bottom: 3mm; ${AVOID}`"
      >
        <div v-for="(stat, index) in section.stats" :key="stat.label" :style="`padding: 2.5mm 4mm; ${index === 0 ? '' : 'border-left: 1px solid #ddd'}`">
          <div style="font-size: 12pt; font-weight: 800">{{ stat.value }}</div>
          <div style="color: #666; word-break: keep-all">{{ stat.label }}</div>
        </div>
      </div>

      <p
        v-for="note in section.notes ?? []"
        :key="note.text"
        :style="`${BOX}; margin: 0 0 3mm; ${note.tone === undefined ? '' : `color: ${TONE_COLOR[note.tone]}`}`"
      >
        {{ note.text }}
      </p>

      <div v-if="section.key === 'smt' && smtImages.length > 0" style="display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; margin-bottom: 3mm">
        <figure v-for="image in smtImages" :key="image.part" :style="`margin: 0; ${AVOID}`">
          <figcaption style="margin-bottom: 1mm; font-weight: 700">{{ image.label }}</figcaption>
          <img :src="image.src" :alt="image.label" style="display: block; width: 100%; border-radius: 2mm; background: #15171c">
        </figure>
      </div>

      <div v-for="table in section.tables" :key="table.key" style="margin-bottom: 4mm" :data-testid="`smt-report-${section.key}-${table.key}`">
        <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 4mm; margin-bottom: 1.2mm; break-after: avoid; page-break-after: avoid">
          <h3 :style="TABLE_TITLE">• {{ table.title }}</h3>
          <span v-if="table.side !== undefined" :style="SIDE">{{ table.side }}</span>
        </div>
        <table v-if="table.rows.length > 0" style="width: 100%; border-collapse: collapse; table-layout: fixed">
          <thead>
            <tr>
              <th v-for="(head, index) in table.head" :key="head" :style="headStyle(table, index)">{{ head }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, rowIndex) in table.rows" :key="rowIndex" :style="AVOID">
              <td v-for="(cell, index) in row" :key="index" :style="cellStyle(table, index, cell)">
                <span v-if="cell.badge === true" :style="badgeStyle(cell.tone)">{{ cell.text }}</span>
                <template v-else>{{ cell.text }}</template>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-else style="margin: 0; padding: 2mm; border-top: 1.5px solid #222; border-bottom: 1px solid #e2e2e2; color: #777">{{ table.empty ?? '없음' }}</p>
      </div>
    </section>

    <!-- 맺음 — SmartSMT 검토서와 다른 곳 · 견적서에 없는 것 -->
    <section :style="`margin-top: 6mm; padding-top: 3mm; border-top: 1px solid #222; color: #555; ${AVOID}`" data-testid="smt-report-notes">
      <div style="font-weight: 700; color: #111">SmartSMT 검토서(제조 분석 리포트)와 다른 곳</div>
      <ul style="margin: 1mm 0 2.5mm; padding-left: 4.5mm; list-style: disc">
        <li v-for="line in report.differs" :key="line">{{ line }}</li>
      </ul>
      <div style="font-weight: 700; color: #111">견적서에 없어 싣지 못한 것</div>
      <ul style="margin: 1mm 0 0; padding-left: 4.5mm; list-style: disc">
        <li v-for="line in report.missing" :key="line">{{ line }}</li>
      </ul>
    </section>
  </article>
</template>
