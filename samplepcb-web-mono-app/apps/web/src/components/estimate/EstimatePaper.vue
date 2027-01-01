<script setup lang="ts">
import { computed } from 'vue';
import type { AdminEstimateCompanyType } from '@sp/api-contract';

// 견적서 종이 한 벌(A4) — BOM 견적서와 SMT 「예상 견적」(통합 · PCB · BOM · 메탈마스크 · SMT)이 같이 쓴다.
// 모양은 Figma 「Admin_PCB 견적서」 묶음(2427:35551)의 BOM 2482:39281 · SMT 2481:38160 · 통합 2481:38665(794 폭 = A4 96dpi).
// 머리 · 수신 · 공급자 · 아래 합계 상자는 여기서 그리고, 표와 비고는 쓰는 쪽이 아래 est-* 클래스로 채운다. 순수 표시 — fetch 하지 않는다.
// PCB 견적서(components/admin/EstimateSheet.vue)는 같은 시안의 다른 장이지만 먼저 만든 것이라 따로 있다.
// 스타일은 scoped 가 아니다 — 슬롯으로 들어온 표까지 그려야 해서 est- 접두사로 나눈다.
export interface EstimateInfoRow {
  label: string;
  value: string;
  warn?: boolean;
}
export interface EstimateTotalRow {
  label: string;
  value: string;
  /** part = 공급가액을 이루는 줄(가늘게, 위에 모은다) · ok = 확정 금액(초록). */
  tone?: 'part' | 'ok';
  testid?: string;
}

const props = defineProps<{
  title: string;
  /** 제목 아래 이름(의뢰 · 견적 이름). 길면 줄이 바뀐다. */
  subtitle: string;
  /** 확정 전이라는 알림. 빈 글자면 없다. */
  notice: string;
  meta: readonly (readonly [string, string])[];
  /** 공급자 — 쇼핑몰 기본환경설정. 읽지 못했으면 null. */
  supplier: AdminEstimateCompanyType | null;
  /** 아래 왼쪽 칸 — 결제계좌 위에 놓는 줄. */
  info: readonly EstimateInfoRow[];
  totals: readonly EstimateTotalRow[];
  /** data-testid 접두사. */
  testid: string;
}>();

const stampSrc = `${import.meta.env.BASE_URL}img/stamp.png`;
const logoSrc = `${import.meta.env.BASE_URL}img/logo.svg`;

const orDash = (value: string): string => (value.trim() === '' ? '—' : value);
const supplierAddr = computed(() => {
  const s = props.supplier;
  if (s === null) return '';
  return s.zip.trim() === '' ? s.addr : `(${s.zip}) ${s.addr}`;
});
const bankLines = computed(() =>
  (props.supplier?.bankAccount ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== ''),
);
const partTotals = computed(() => props.totals.filter((row) => row.tone === 'part'));
const mainTotals = computed(() => props.totals.filter((row) => row.tone !== 'part'));
</script>

<template>
  <article class="est-sheet">
    <header class="est-head">
      <h1 class="est-title" :data-testid="`${testid}-title`">{{ title }}</h1>
      <img :src="logoSrc" alt="SAMPLEPCB" class="est-logo" width="125" height="39">
    </header>
    <p v-if="subtitle.trim() !== ''" class="est-sub">{{ subtitle }}</p>
    <p v-if="notice !== ''" class="est-notice" :data-testid="`${testid}-notice`">{{ notice }}</p>

    <dl class="est-meta" :data-testid="`${testid}-meta`">
      <div v-for="[label, value] in meta" :key="label">
        <dt>{{ label }}</dt>
        <dd>{{ value }}</dd>
      </div>
    </dl>

    <div class="est-parties">
      <section class="est-party" :data-testid="`${testid}-recipient`">
        <h2 class="est-party-head">수신</h2>
        <dl class="est-fields"><slot name="recipient" /></dl>
      </section>
      <section class="est-party" :data-testid="`${testid}-supplier`">
        <h2 class="est-party-head">공급자</h2>
        <p v-if="supplier === null" class="est-party-empty">쇼핑몰 기본환경설정을 읽지 못했습니다</p>
        <template v-else>
          <span class="est-stamp-box"><img :src="stampSrc" alt="" class="est-stamp" width="48" height="46"></span>
          <dl class="est-fields">
            <dt>상호</dt>
            <dd class="est-by-stamp">{{ orDash(supplier.name) }}</dd>
            <dt>대표자</dt>
            <dd class="est-by-stamp">{{ orDash(supplier.owner) }}</dd>
            <dt class="est-multi">주소</dt>
            <dd class="est-multi">{{ orDash(supplierAddr) }}</dd>
            <dt>담당자</dt>
            <dd class="est-contact"><span>{{ orDash(supplier.managerName) }}</span><span>{{ supplier.tel }}</span></dd>
            <dt>이메일</dt>
            <dd>{{ orDash(supplier.managerEmail) }}</dd>
          </dl>
        </template>
      </section>
    </div>

    <slot />

    <section class="est-foot" :data-testid="`${testid}-foot`">
      <slot name="remark" />
      <div class="est-summary">
        <dl class="est-info">
          <template v-for="row in info" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd :class="{ 'est-warn': row.warn === true }">{{ row.value }}</dd>
          </template>
          <template v-if="bankLines.length > 0">
            <dt>결제계좌</dt>
            <dd>
              <p v-for="line in bankLines" :key="line" class="est-bank">{{ line }}</p>
            </dd>
          </template>
        </dl>
        <dl class="est-totals" :data-testid="`${testid}-totals`">
          <div v-for="row in partTotals" :key="row.label" class="est-total est-part" :data-testid="row.testid">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </div>
          <div
            v-for="(row, index) in mainTotals"
            :key="row.label"
            class="est-total"
            :class="{ 'est-ok': row.tone === 'ok', 'est-total-line': index === 0 && partTotals.length > 0 }"
            :data-testid="row.testid"
          >
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </div>
        </dl>
      </div>
    </section>
  </article>
</template>

<style>
/* 종이 = 시안 794 폭 · 여백 위 44 · 좌우 50(본문 694). 정확값 297mm 는 반올림으로 2쪽이 되는 함정이라 296mm.
   배경색(머리띠 · 표 머리 · 합계 상자)은 인쇄 '배경 그래픽' 을 꺼도 찍히게 print-color-adjust 를 건다. */
.est-sheet {
  width: 210mm;
  min-height: 296mm;
  padding: 44px 50px 50px;
  background: #fff;
  color: #39404d;
  font-family: Pretendard, 'Pretendard Variable', 'Noto Sans KR', 'Malgun Gothic', '맑은 고딕', sans-serif;
  font-size: 12px;
  line-height: 14px;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
/* 시안 자간은 전부 -4% — em 은 선언한 요소의 글자 크기로 굳어 상속되므로 요소마다 건다. */
.est-sheet,
.est-sheet * {
  box-sizing: border-box;
  letter-spacing: -0.04em;
}
/* :where 로 명시도를 낮춰 아래 블록별 여백이 이긴다 */
:where(.est-sheet) :where(p, h1, h2, h3, dl, dt, dd, ul, li) {
  margin: 0;
  padding: 0;
}

.est-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.est-title {
  font-family: 'Noto Sans KR', Pretendard, sans-serif;
  font-size: 32px;
  font-weight: 700;
  line-height: 1.3;
  color: #061023;
}
/* 로고 오른쪽 끝은 시안대로 표보다 4px 안(740) */
.est-logo {
  display: block;
  flex-shrink: 0;
  width: 125px;
  height: 39px;
  margin: 2px 4px 0 0;
}
.est-sub {
  margin-top: 10px;
  font-family: 'Noto Sans KR', Pretendard, sans-serif;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.3;
  color: #061023;
  overflow-wrap: anywhere;
}
.est-notice {
  margin-top: 6px;
  font-weight: 500;
  color: #ff5873;
}

.est-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  margin-top: 14px;
  padding-left: 1px;
}
.est-meta > div {
  display: flex;
  gap: 6px;
}
.est-meta dt {
  color: #646464;
}
.est-meta dd {
  font-weight: 500;
  color: #191919;
}

.est-parties {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
  margin-top: 14px;
  break-inside: avoid;
}
.est-party {
  position: relative;
  min-height: 221px;
  border: 1px solid #d9d9d9;
}
.est-party-head {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 34px;
  border-bottom: 1px solid #d9d9d9;
  background: #eee;
  font-size: 12px;
  font-weight: 700;
  line-height: 14px;
}
.est-party-empty {
  padding: 20px;
  color: #75777d;
}
.est-fields {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 14px;
  padding: 20px 20px 18px 19px;
  font-size: 13px;
  line-height: 1.1;
}
.est-fields dt {
  color: #646464;
}
.est-fields dd {
  min-width: 0;
  font-weight: 500;
  color: #191919;
  overflow-wrap: anywhere;
}
/* 여러 줄로 흐르는 값(주소)은 줄 간격을 넓히고, 라벨도 첫 줄에 맞춘다 */
.est-fields .est-multi {
  line-height: 1.3;
}
.est-fields .est-contact {
  display: flex;
  flex-wrap: wrap;
  column-gap: 8px;
}
/* 직인 자리(오른쪽 위 50×50)와 겹치는 두 행은 값을 그 앞에서 접는다 */
.est-fields .est-by-stamp {
  padding-right: 60px;
}
.est-stamp-box {
  position: absolute;
  top: 50px;
  right: 19px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 50px;
  height: 50px;
  border: 1px solid #f3f3f3;
  border-radius: 9px;
}
.est-stamp {
  display: block;
  width: 48px;
  height: 46px;
  object-fit: cover;
}
/* 수기 칸 — 화면엔 옅은 점선 밑줄, 인쇄 때는 숨긴다. 밑줄과 위아래 여유는 음수 여백으로 상쇄해 줄 간격을 지킨다. */
.est-hw {
  display: block;
  width: 100%;
  min-width: 0;
  margin: -2px 0 -3px;
  padding: 2px 0;
  border: 0;
  border-bottom: 1px dashed #c4c7cc;
  border-radius: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  outline: none;
}

/* ── 표 ── 바깥 테두리 · 머리줄은 짙게, 칸 사이는 옅게, 묶음 사이는 중간 회색(시안).
   선은 모두 칸이 갖는다(표 자체에는 테두리가 없다) — 표에 걸면 쪽이 바뀔 때 아래가 열린 채 종이 끝까지 세로선이 내려간다.
   줄의 선은 아래쪽 선이라 쪽 끝에서도 닫힌다. 맨 왼쪽 · 오른쪽 칸은 est-first · est-last(rowspan 이 있어 :first-child 로 못 고른다).
   묶음 표는 묶음(첫째 구분)마다 tbody 하나이고, 묶음 끝까지 내려오는 합친 칸은 est-end. */
.est-table {
  width: 100%;
  margin-top: 20px;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: 12px;
  line-height: 1.3;
  color: #000;
}
.est-table th {
  height: 34px;
  padding: 0 4px;
  border: 0 solid #3b424f;
  border-width: 1px 0;
  border-left: 1px solid #d9d9d9;
  background: #fbfbfb;
  font-weight: 400;
  color: #39404d;
  text-align: center;
  white-space: nowrap;
}
.est-table td {
  padding: 10px;
  border: 0 solid #d9d9d9;
  border-bottom-width: 1px;
  border-left-width: 1px;
  font-weight: 500;
  text-align: center;
  vertical-align: middle;
  overflow-wrap: anywhere;
}
.est-table tbody tr:last-child td,
.est-table tbody td.est-end {
  border-bottom-color: #999;
}
.est-table tbody:last-child tr:last-child td,
.est-table tbody:last-child td.est-end {
  border-bottom-color: #3b424f;
}
.est-table .est-first {
  border-left-color: #3b424f;
}
.est-table .est-last {
  border-right: 1px solid #3b424f;
}
/* 아래 줄과 이어지는 구분 칸 — 긴 묶음은 칸을 합치지(rowspan) 않고 사이 선만 지운다.
   합친 칸이 쪽 경계에서 갈리면 둘째 쪽에서 칸 높이가 어긋난다(Chrome). */
.est-table td.est-open {
  border-bottom-width: 0;
}
/* 쪽 나누기 — 줄과 짧은 묶음은 갈리지 않는다. 긴 묶음(SMT 견적서의 PCBA)은 줄 사이에서 나뉜다. */
.est-table tr.est-row,
.est-table tbody.est-keep {
  break-inside: avoid;
}
.est-table td.est-text {
  text-align: left;
}
.est-table td.est-num {
  padding-right: 4px;
  padding-left: 4px;
}
.est-table tr.est-subtotal td:not(.est-key) {
  background: #fbfbfb;
  font-weight: 700;
}
.est-table tr.est-muted td {
  color: #8a9099;
}
.est-table .est-sub-text {
  margin-top: 2px;
  font-size: 11px;
  color: #75777d;
}
.est-table .est-tag {
  display: inline-block;
  padding: 0 4px;
  border: 1px solid #d9d9d9;
  border-radius: 3px;
  font-size: 10px;
  line-height: 14px;
  color: #646464;
  white-space: nowrap;
}
.est-table .est-warn,
.est-table td.est-warn {
  color: #c2410c;
}
.est-attach {
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: 11px;
  color: #2945e8;
  text-decoration: underline;
  cursor: pointer;
}
/* 부품 사진 칸 */
.est-part-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.est-part-image {
  flex: none;
  width: 40px;
  height: 40px;
  padding: 2px;
  border: 1px solid rgb(0 0 0 / 10%);
  border-radius: 4px;
  background: #fff;
  object-fit: contain;
}
.est-part-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
.est-empty {
  margin-top: 20px;
  padding: 14px;
  border: 1px solid #3b424f;
  color: #75777d;
}

/* ── 비고 · Remark ── 글머리는 ::before 점 */
.est-notes {
  margin-top: 12px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  color: #75777d;
  list-style: none;
}
.est-notes > li {
  position: relative;
  padding-left: 16.5px;
}
.est-notes > li::before {
  content: '';
  position: absolute;
  top: calc(0.75em - 1.5px);
  left: 7px;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
}
.est-notes > .est-strong {
  font-weight: 700;
  color: #c2410c;
}
.est-notes > .est-red {
  color: #ff5873;
}
.est-pre {
  white-space: pre-wrap;
}
.est-remark {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid #d9d9d9;
}
.est-remark-title {
  font-size: 13px;
  font-weight: 700;
  line-height: 14px;
}
.est-remark .est-notes {
  margin-top: 6px;
}

/* ── PCB 사양 ── 두 단(PCB 견적서와 같은 모양) */
.est-spec {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 20px;
  margin-top: 14px;
}
.est-spec-head {
  display: flex;
  align-items: center;
  height: 34px;
  border-bottom: 1px solid #a1a3a8;
  font-size: 14px;
  font-weight: 700;
}
.est-spec-cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 32px;
  padding: 8px 12px;
  border-bottom: 1px solid #ececec;
  break-inside: avoid;
}
/* 줄무늬는 행 단위 — 머리 2칸 다음부터 두 칸씩 번갈아 칠한다 */
.est-spec-cell:nth-child(4n + 3),
.est-spec-cell:nth-child(4n + 4) {
  background: #fbfbfb;
}
.est-spec-cell > span:first-child {
  flex-shrink: 0;
}
.est-spec-cell > span + span {
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  text-align: right;
  overflow-wrap: anywhere;
}

/* ── 아래 — 결제계좌(왼쪽) + 합계 상자(오른쪽), 위아래 짙은 선 사이 ── */
.est-foot {
  break-inside: avoid;
}
.est-summary {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin-top: 24px;
  border-top: 1px solid #3b424f;
  border-bottom: 1px solid #3b424f;
}
.est-info {
  display: grid;
  flex: 1 1 auto;
  grid-template-columns: 105px minmax(0, 1fr);
  align-content: start;
  row-gap: 12px;
  min-width: 0;
  padding: 12px 0;
}
.est-info dd {
  min-width: 0;
  font-weight: 700;
  overflow-wrap: anywhere;
}
.est-info .est-warn {
  color: #c2410c;
}
/* 계좌 글의 띄어쓰기(은행명과 번호 사이 두 칸)를 그대로 살린다 */
.est-bank {
  white-space: pre-wrap;
}
.est-bank + .est-bank {
  margin-top: 6px;
  font-weight: 500;
}
.est-totals {
  display: flex;
  flex: 0 0 220px;
  flex-direction: column;
  gap: 12px;
  min-height: 87px;
  padding: 9px 14px;
  background: #eee;
}
.est-total {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.est-total dt {
  font-weight: 600;
}
.est-total dd {
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}
.est-part dt,
.est-part dd {
  font-weight: 500;
}
.est-total-line {
  padding-top: 11px;
  border-top: 1px solid #d0d0d0;
}
.est-ok {
  color: #15803d;
}

/* 인쇄 — 여백은 여는 창의 @page(12mm 13.2mm 14mm)가 맡는다. 종이에 패딩을 두면 둘째 쪽부터 위 여백이 없다.
   폭은 auto 로 두지 않는다 — 여는 창의 w-max 상자 안에서 표가 글 길이만큼 퍼져 잘린다. */
@media print {
  .est-sheet {
    width: 183.6mm;
    min-height: auto;
    padding: 0;
  }
  .est-hw {
    border-bottom-color: transparent;
  }
  /* 적지 않은 수신 칸은 줄째 뺀다 */
  .est-blank {
    display: none;
  }
}
</style>
