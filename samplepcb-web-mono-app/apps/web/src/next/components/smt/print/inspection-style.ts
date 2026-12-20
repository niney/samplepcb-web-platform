// SMT 검사성적서(PCBA · BOM) 두 장이 함께 쓰는 종이의 모양 — 사내 양식(QC-01 · BOM-QC Rev. 1.0)의 색과 치수다
// (docs/SMARTSMT_INTEGRATION.md §26). 종이 서류라 디자인 시스템 밖이다(흰 종이 · mm · pt · 인라인 스타일 — "인쇄 문서" 예외, print/ 폴더).

export const INK = '#17334b';
export const TEAL = '#007875';
const LINE = '#ced9df';
const LINE_STRONG = '#8399a8';
const HEAD_BG = '#edf3f6';
/** 자동으로 채운 값 그대로인 칸 — 적는 동안에만 옅게 칠한다. */
export const AUTO_BG = '#e7f5ec';
export const MUTED = '#52687b';
export const WARN = '#b33300';

export const SHEET = `width: 210mm; min-height: 296mm; box-sizing: border-box; padding: 10mm 12mm; background: #fff; color: ${INK}; font-family: 'Pretendard', 'Malgun Gothic', '맑은 고딕', sans-serif; font-size: 9.5pt; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact`;
export const HEADER = `display: flex; align-items: flex-end; justify-content: space-between; gap: 6mm; border-bottom: 0.8mm solid #13334a; padding-bottom: 2.6mm`;
export const BRAND = `color: ${TEAL}; font-size: 12pt; font-weight: 700`;
export const TITLE = 'margin: 0.6mm 0 0; font-size: 18.5pt; font-weight: 800; letter-spacing: -0.3pt; line-height: 1.25';
export const HEADER_SIDE = 'display: grid; grid-template-columns: auto 46mm; align-items: center; gap: 1.4mm 2.4mm; font-size: 9.5pt';
export const HEADER_VALUE = `border-bottom: 0.25mm solid #acbdc6; min-height: 6.4mm; padding: 0.6mm 1.4mm; display: flex; align-items: center`;
export const H2 = 'display: flex; align-items: baseline; gap: 2.6mm; margin: 4mm 0 1.6mm; font-size: 11pt; font-weight: 700; break-after: avoid';
export const H2_NO = `color: ${TEAL}`;
export const H2_SIDE = `margin-left: auto; font-size: 8pt; font-weight: 400; color: ${MUTED}`;
export const GRID = `display: grid; grid-template-columns: 14% 36% 14% 36%; border-top: 0.25mm solid ${LINE_STRONG}`;
export const GRID_LABEL = `background: ${HEAD_BG}; font-weight: 700; padding: 1.5mm 2.4mm; border-bottom: 0.25mm solid ${LINE}; min-height: 8.4mm; display: flex; align-items: center`;
export const GRID_VALUE = `padding: 0.9mm 1.6mm; border-bottom: 0.25mm solid ${LINE}; min-height: 8.4mm; display: flex; align-items: center; min-width: 0`;
export const TABLE = 'width: 100%; border-collapse: collapse; font-size: 9pt';
export const TH = `background: ${HEAD_BG}; font-weight: 700; text-align: left; padding: 1.8mm 1.4mm; border-top: 0.25mm solid ${LINE_STRONG}; border-bottom: 0.25mm solid ${LINE}`;
export const TD = `padding: 1.8mm 1.4mm; border-bottom: 0.25mm solid ${LINE}; vertical-align: middle`;
export const NOTE = `margin: 1.6mm 0; font-size: 8pt; color: #42596b`;
export const SIGN = `display: flex; align-items: center; gap: 4mm; border-top: 0.5mm solid #006f70; border-bottom: 0.25mm solid #99b2bb; padding: 2.6mm 0; margin: 3.4mm 0 2mm; white-space: nowrap; break-inside: avoid`;
export const SIGN_NAME = 'display: inline-flex; align-items: center; flex: none; width: 30mm; min-height: 6.4mm; border-bottom: 0.25mm solid #99b2bb; padding: 0 1mm';
export const FOOTER = `display: flex; align-items: center; justify-content: space-between; margin-top: 3mm; padding-top: 2mm; border-top: 0.25mm solid #bccdd3; font-size: 8pt`;
export const BAR = 'display: flex; align-items: center; gap: 4.5mm; padding: 1.8mm 2mm; background: #eef4f5; margin-top: 1mm';
export const PIC = `display: flex; align-items: center; justify-content: center; border: 0.25mm dashed #91a6b3; color: #63798a; overflow: hidden; background: #fff`;
export const PIC_IMAGE = 'width: 100%; height: 100%; object-fit: contain; display: block';
export const CAPTION = 'display: flex; align-items: center; gap: 2mm; padding: 1mm 0; font-size: 9pt';
export const CAPTION_VALUE = `flex: 1; min-width: 0; min-height: 6mm; border-bottom: 0.25mm solid #c6d3da; display: flex; align-items: center`;
/** 화면에서만 보이는 작은 단추(사진 지우기 · 일괄 채우기) — 인쇄하는 보기에는 그리지 않는다. */
export const TOOL = `border: 0.25mm solid #b2c7cc; border-radius: 1mm; background: #fff; color: ${INK}; font: inherit; font-size: 8pt; padding: 0.6mm 2mm; cursor: pointer`;
export const AVOID = 'break-inside: avoid; page-break-inside: avoid';
