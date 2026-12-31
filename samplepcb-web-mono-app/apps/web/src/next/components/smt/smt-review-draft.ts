import { computed, reactive, ref, watch } from 'vue';
import {
  SMARTSMT_PARTS_BLOCK,
  SMARTSMT_STENCIL_LINE,
  SMARTSMT_REVIEW_STATUS_LABELS,
  applySmartsmtDraft,
  applySmartsmtTrackAmounts,
  computeSmartsmtParts,
  computeSmartsmtSheet,
  readSmartsmtSheetInput,
  smartsmtBoardKind,
  smartsmtLabel,
  smartsmtPartsGap,
  smartsmtPartsGapText,
  smartsmtPartsQtyMismatch,
  smartsmtPcbLeadTime,
  smartsmtStencilTwice,
  smartsmtStencilTwiceText,
  smtSetMismatchText,
  smtStaleParts,
  smtStaleText,
  type AdminSmtPartType,
  type AdminSmtReviewType,
  type AdminSmtTrackPriceType,
  type SmartsmtPartLineEdit,
  type SmartsmtPartsCaseType,
  type SmartsmtPcbSpecEditType,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { smtBlockNames } from './smt-badges';
import { smtOldPartsText } from './smt-parts';
import { smtPcbSpecLabel } from './smt-pcb';
import {
  parseSheetAmount,
  parseSheetPrice,
  parseSheetQty,
  partPriceKey,
  partQtyKey,
  readSmtPartRows,
  readSmtSheet,
  type SmtSheetRow,
} from './smt-sheet';
import { useResetSmtReview, useSaveSmtReview } from './useAdminSmt';

// 견적 확정의 입력 상태 — 담당자가 고치는 항목 금액 한 벌(docs/SMARTSMT_INTEGRATION.md §9 · §12.21).
//
// 화면의 세 곳이 같은 값을 고친다: 「견적 확정」 표(SmtQuoteSheet — 줄 · 블록 · 부품 줄), 「추가 작업 · 검사」 카드(체크로 줄을 켜고 끈다),
// 「부품 구매」 카드([BOM 단가 가져오기] — 부품 줄). 그래서 상태를 화면(SmtQuotePage)이 한 벌 들고 내려 준다.
//
//   · 입력칸의 글자를 그대로 든다 — 줄은 'line:코드', 블록은 'block:이름', 부품 줄은 'part:번호:qty' · 'part:번호:price'.
//     비워 두면 SmartSMT 값 그대로. 숫자가 아닌 글자는 저장을 막는다.
//   · 합계는 입력하지 않는다 — 계약의 computeSmartsmtSheet 가 낸다(서버가 저장할 때 같은 계산을 다시 한다).
//   · 저장된 확정(review)이 바뀌거나 다른 견적으로 옮기면 저장된 값으로 다시 채운다.
//   · 빈 금액(미정)이 하나도 없어야 확정할 수 있다. 0원은 정한 금액이다.
//   · PCB · 부품 블록은 그 트랙(PCB 견적요청 · 스마트 BOM 견적관리)의 확정가다(§13.8) — 여기서 고치지 않는다. 입력칸을 잠그고
//     트랙의 값을 보인다. 트랙이 아직 값을 정하지 않았으면 그 블록은 금액 없음이라 확정할 수 없다(그 Case 에서 확정한다).
//     이어진 Case 가 없는 블록(제조 파일 없음 · BOM 견적 없음 · 지난 견적)은 전처럼 직접 넣는다.
//   · 메탈마스크 줄(STN-01, §19)도 그 Case 에서 공급가를 등록하면 그 값으로 잠긴다. 등록 전이면 잠그지 않는다 — SmartSMT 금액이나
//     담당자가 넣은 값으로 보낼 수 있다. 주문된 견적에는 끼우지 않는다(주문 뒤에 등록한 값이 주문 금액을 바꾸지 않는다).

const NONE = { lineAmounts: {}, blockAmounts: {}, partLines: {} };

export interface SmtReviewDraftSource {
  quoteRowId: () => number | null;
  envelope: () => Readonly<Record<string, unknown>> | null;
  review: () => AdminSmtReviewType | null;
  /**
   * 고객이 주문한 견적인가(docs §13) — 주문 금액이 이 확정에 묶여 있어 저장 · 확정 · 되돌리기를 모두 잠근다.
   * 서버도 409(ORDER_LOCKED)로 막는다. 주지 않으면 잠그지 않는다.
   */
  locked?: () => boolean;
  /** 트랙의 금액(§13.8) — 의뢰의 지금 견적일 때 PCB · 부품 블록이 어디까지 정해졌나. 주지 않으면 트랙이 정하는 블록이 없다. */
  trackPrices?: () => readonly AdminSmtTrackPriceType[];
  /** 담당자가 PCB 진행 건에서 고친 사양(§27.3) — 입력이 아니다. 반영본에 보이고, 확정하면 서버가 확정 견적서에 싣는다. */
  pcbSpecEdits?: () => readonly SmartsmtPcbSpecEditType[];
  /** 이행 파트 — 지금 견적과 달라진 진행 건(stale)이 금액을 정하고 있으면 확정을 막는다(§29.5). */
  parts?: () => readonly AdminSmtPartType[];
  /** 부품 진행 건의 지금 부품 · 구매 값(§29.5) — 반영본의 부품 줄이 고객에게 갈 확정 견적서와 같아진다. */
  partsCase?: () => SmartsmtPartsCaseType | null;
}

/** 부품 줄에 넣을 값 — null 은 그 칸을 비운다(SmartSMT 값 그대로). */
export interface SmtPartPatch {
  key: string;
  qty: number | null;
  unitPrice: number | null;
}

const rowKey = (row: SmtSheetRow): string => `${row.kind}:${row.key}`;
const lineKey = (code: string): string => `line:${code}`;

const sameAmounts = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};
const sameParts = (
  a: Readonly<Record<string, SmartsmtPartLineEdit>>,
  b: Readonly<Record<string, SmartsmtPartLineEdit>>,
): boolean => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && a[key]?.qty === b[key]?.qty && a[key]?.unitPrice === b[key]?.unitPrice)
  );
};

export function useSmtReviewDraft(source: SmtReviewDraftSource) {
  const envelope = computed<Readonly<Record<string, unknown>>>(() => source.envelope() ?? {});
  const review = computed(() => source.review());
  const sheet = computed(() => readSmtSheet(envelope.value));
  const input = computed(() => readSmartsmtSheetInput(envelope.value));
  const partRows = computed(() => readSmtPartRows(envelope.value));

  const texts = reactive<Record<string, string>>({});
  const note = ref('');
  const error = ref('');
  const notice = ref('');

  function fill(): void {
    for (const key of Object.keys(texts)) Reflect.deleteProperty(texts, key);
    const saved = review.value;
    for (const [code, amount] of Object.entries(saved?.lineAmounts ?? {})) texts[lineKey(code)] = String(amount);
    for (const [name, amount] of Object.entries(saved?.blockAmounts ?? {})) texts[`block:${name}`] = String(amount);
    for (const [key, edit] of Object.entries(saved?.partLines ?? {})) {
      if (edit.qty !== null) texts[partQtyKey(key)] = String(edit.qty);
      if (edit.unitPrice !== null) texts[partPriceKey(key)] = String(edit.unitPrice);
    }
    note.value = saved?.customerNote ?? '';
  }
  watch(() => [source.quoteRowId(), review.value?.updatedAt ?? null], fill, { immediate: true });
  // 다른 견적으로 옮기면 앞 견적의 알림은 지운다.
  watch(
    () => source.quoteRowId(),
    () => {
      error.value = '';
      notice.value = '';
    },
  );

  const allRows = computed<SmtSheetRow[]>(() => [
    ...sheet.value.blocks,
    ...sheet.value.groups.flatMap((group) => group.rows),
    ...sheet.value.extras,
  ]);
  const parsed = computed(() => new Map(allRows.value.map((row) => [rowKey(row), parseSheetAmount(texts[rowKey(row)] ?? '')])));
  // 부품 줄의 입력 — 수량(정수) · 단가(소수 가능).
  const partParsed = computed(() =>
    partRows.value.map((row) => ({
      key: row.key,
      qty: parseSheetQty(texts[partQtyKey(row.key)] ?? ''),
      unitPrice: parseSheetPrice(texts[partPriceKey(row.key)] ?? ''),
    })),
  );
  const invalidCount = computed(
    () =>
      [...parsed.value.values()].filter((value) => value === undefined).length +
      partParsed.value.filter((part) => part.qty === undefined || part.unitPrice === undefined).length,
  );

  const edits = computed(() => {
    const lineAmounts: Record<string, number> = {};
    const blockAmounts: Record<string, number> = {};
    for (const row of allRows.value) {
      const value = parsed.value.get(rowKey(row));
      if (typeof value !== 'number') continue;
      if (row.kind === 'line') lineAmounts[row.key] = value;
      else blockAmounts[row.key] = value;
    }
    const partLines: Record<string, SmartsmtPartLineEdit> = {};
    for (const part of partParsed.value) {
      const qty = typeof part.qty === 'number' ? part.qty : null;
      const unitPrice = typeof part.unitPrice === 'number' ? part.unitPrice : null;
      if (qty !== null || unitPrice !== null) partLines[part.key] = { qty, unitPrice };
    }
    return { lineAmounts, blockAmounts, partLines };
  });
  const editCount = computed(
    () =>
      Object.keys(edits.value.lineAmounts).length +
      Object.keys(edits.value.blockAmounts).length +
      Object.keys(edits.value.partLines).length,
  );

  /** 고객이 주문한 견적 — 저장 · 확정 · 되돌리기를 잠근다(§13). */
  const locked = computed(() => source.locked?.() ?? false);

  // 트랙이 정하는 블록(§13.8) — 블록 이름 → 트랙의 확정 공급가(확정 전이면 null). 이어지지 않은 파트의 블록은 없다.
  const tracks = computed(() => source.trackPrices?.() ?? []);
  const trackAmounts = computed<Record<string, number | null>>(() =>
    Object.fromEntries(tracks.value.flatMap((track) => (track.block === null || track.state === 'unlinked' ? [] : [[track.block, track.amount]]))),
  );
  // 트랙이 정하는 견적 줄(메탈마스크 STN-01) — 확정된 것만. 견적서에 그 줄이 없으면 없다.
  // 주문된 견적은 주문 때의 금액이 남는다 — 그 금액이 트랙의 값과 같을 때만 트랙이 정한 줄이다(보낸 뒤에 바뀐 공급가는 주문에 안 들어갔다).
  const trackLineAmounts = computed<Record<string, number>>(() =>
    Object.fromEntries(
      tracks.value.flatMap((track) =>
        track.line === null ||
        track.amount === null ||
        !input.value.lines.some((line) => line.code === track.line) ||
        (locked.value && review.value?.lineAmounts[track.line] !== track.amount)
          ? []
          : [[track.line, track.amount]],
      ),
    ),
  );
  /** 트랙의 값을 끼운 계산 재료 — 서버가 저장할 때 하는 것과 같다. */
  const applied = computed(() => applySmartsmtTrackAmounts(input.value, edits.value, trackAmounts.value, trackLineAmounts.value));
  /** 부품이 다른 세트 수로 계산돼 있다(§29) — 확정을 막는 까닭. 진행 건이 이어졌으면 그 진행 건의 세트 수를, 아니면 견적서의 표시를 본다(서버와 같은 판정). */
  const setMismatchText = computed(() => {
    if (locked.value) return '';
    const track = tracks.value.find((row) => row.kind === 'parts' && row.state !== 'unlinked');
    if (track !== undefined) return track.setMismatch === null ? '' : smtSetMismatchText(track.setMismatch);
    const mismatch = edits.value.blockAmounts[SMARTSMT_PARTS_BLOCK] === undefined ? smartsmtPartsQtyMismatch(envelope.value) : null;
    return mismatch === null
      ? ''
      : `견적서의 부품 금액이 ${String(mismatch.source ?? '?')}세트 기준입니다(견적은 ${String(mismatch.assembled ?? '?')}세트) — 부품의 확정 금액을 직접 넣거나 고객에게 견적을 다시 요청해 주세요`;
  });
  /** 지금 견적과 달라진 진행 건이 금액을 정하고 있다(§29.5) — 확정을 막는 까닭(서버와 같은 판정). */
  const staleParts = computed(() => (locked.value ? [] : smtStaleParts(source.parts?.() ?? [], tracks.value)));
  const staleText = computed(() => smtStaleText(staleParts.value));
  /** 진행 건이 고른 부품이 옛 수량 때의 것이다(§31.3, 서버의 판정) — 막지 않는다. 부품 금액을 진행 건에서 확정하면 사라진다. */
  const oldPartsText = computed(() => {
    // 지난 견적(이력)을 볼 때는 말하지 않는다 — 진행 건은 의뢰의 지금 견적의 것이고, 그때는 트랙의 금액이 오지 않는다.
    const pending = !locked.value && tracks.value.some((row) => row.kind === 'parts' && row.state === 'pending');
    const old = pending ? (source.parts?.().find((part) => part.kind === 'parts')?.oldParts ?? null) : null;
    if (old === null) return '';
    return `${smtOldPartsText(old)} — ${old.changedLines === null ? '스마트 BOM 진행 건에서 부품과 금액을 확인해 주세요' : '「주요 내용」의 부품에서 [다시 만들기]를 누르면 그 부품으로 바뀝니다'}`;
  });
  /** 고객이 급행 제작기간을 골랐다(§31) — SmartSMT 는 표준 가격만 계산한다. 급행 금액을 넣었는지는 담당자만 알아 막지 않고, 확정할 때까지 알린다. */
  const leadTimeText = computed(() => {
    const lead = smartsmtPcbLeadTime(envelope.value);
    if (locked.value || lead?.urgent !== true || (review.value?.status === 'confirmed' && !dirty.value)) return '';
    const track = tracks.value.find((row) => row.kind === 'pcb' && row.state !== 'unlinked');
    const next =
      track === undefined ? '견적서 표의 PCB 금액에 급행 금액을 넣어 주세요' : track.state === 'confirmed' ? 'PCB 확정가가 급행 금액인지 확인해 주세요' : 'PCB 진행 건에서 급행 금액으로 확정해 주세요';
    return `고객이 급행 PCB 제작기간(${String(lead.days)}일)을 골랐습니다. SmartSMT 의 PCB 금액은 표준 가격입니다 — ${next}`;
  });
  /** 메탈마스크 값이 PCB 금액과 메탈마스크 줄에 두 번 들어 있다(§34.3) — 확정을 막는 까닭(서버와 같은 판정). */
  const stencilTwiceText = computed(() => {
    const twice = locked.value ? null : smartsmtStencilTwice(envelope.value, applied.value, trackAmounts.value);
    return twice === null ? '' : smartsmtStencilTwiceText(twice);
  });
  /**
   * 제작 규격이 STENCIL 이다(§34) — SmartSMT 는 메탈마스크 값을 PCB 금액으로 보내고 메탈마스크 줄(STN-01)은 0원으로 보낸다. PCB 제작이 따로 필요한지는
   * 고객만 알아 막지 않고, 확정할 때까지 알린다. 두 번 들어갔으면 그것을 말한다.
   */
  const stencilBoardText = computed(() => {
    if (stencilTwiceText.value !== '') return stencilTwiceText.value;
    const isAsked = input.value.blocks.some((block) => block.block === 'PCB' && block.included) && smartsmtBoardKind(envelope.value) === 'stencil';
    if (locked.value || !isAsked || (review.value?.status === 'confirmed' && !dirty.value)) return '';
    const head = '제작 규격이 STENCIL 인 의뢰입니다 — PCB 제작이 필요한지 고객에게 확인해 주세요';
    const isMaskInPcb = input.value.lines.some((line) => line.code === SMARTSMT_STENCIL_LINE && line.amount === 0);
    return isMaskInPcb ? `${head}. SmartSMT 는 메탈마스크 값을 PCB 금액에 넣고 메탈마스크 줄은 0원으로 보냈습니다 — 두 번 들어가지 않게 맞춰 주세요` : head;
  });
  const partsCase = computed(() => source.partsCase?.() ?? null);
  /** 그 블록은 트랙이 정하는가 — 입력칸을 잠근다. */
  const isTrackedBlock = (name: string): boolean => name in trackAmounts.value;
  /** 그 견적 줄에 트랙의 확정가가 들어갔는가 — 입력칸을 잠근다. */
  const isTrackedLine = (code: string): boolean => code in trackLineAmounts.value;

  /** SmartSMT 금액 그대로의 계산(가견적)과, 고친 금액 · 트랙의 확정가를 넣은 계산. */
  const base = computed(() => computeSmartsmtSheet(input.value, NONE));
  const totals = computed(() => computeSmartsmtSheet(applied.value.input, applied.value.edits));
  /** 부품 줄의 합 — 줄마다의 금액과, 줄에서 계산한 부품 금액. */
  const parts = computed(() => computeSmartsmtParts(applied.value.input, applied.value.edits));
  const pcbSpec = computed(() => source.pcbSpecEdits?.() ?? []);
  /** 고친 PCB 사양의 칸 이름 — 동박처럼 두 칸이 한 이름이면 한 번만. */
  const pcbSpecLabels = computed(() => [...new Set(pcbSpec.value.map((edit) => smtPcbSpecLabel(edit.key)))]);
  /**
   * 반영본 — 고친 금액 · 트랙의 확정가 · 고친 PCB 사양을 넣은 견적서 사본. 상세의 카드 · 창이 [반영 금액]으로 볼 때 이것을 읽는다(§9.7).
   * 고친 것도 트랙이 정하는 블록도 없으면 받은 견적서 그대로다.
   */
  const appliedEnvelope = computed<Readonly<Record<string, unknown>>>(() => {
    const tracked = [...Object.keys(trackAmounts.value), ...Object.keys(trackLineAmounts.value)];
    if (editCount.value === 0 && tracked.length === 0 && pcbSpec.value.length === 0) return envelope.value;
    return applySmartsmtDraft(envelope.value, { ...applied.value, tracked, pcbSpec: pcbSpec.value, partsCase: partsCase.value });
  });
  /**
   * 부품 금액이 고객에게 보이는 줄 합계와 다르다(§29.5) — 고객 안내 글을 적어야 확정된다. 고객에게 갈 견적서(반영본)를 놓고 센다. 세트 수가 어긋났거나
   * 진행 건이 달라졌으면 그것부터 맞춘다 — 맞추면 줄이 바뀐다.
   */
  const partsGapText = computed(() => {
    if (locked.value || setMismatchText.value !== '' || staleText.value !== '') return '';
    const gap = smartsmtPartsGap(appliedEnvelope.value, partsCase.value?.purchase?.added);
    return gap === null ? '' : smartsmtPartsGapText(gap);
  });
  const partsGapBlocks = computed(() => partsGapText.value !== '' && note.value.trim() === '');
  /** 확정 단추를 막는 까닭 하나 — 단추의 툴팁. 막지 않으면 빈 글자. */
  const confirmBlockText = computed(() => setMismatchText.value || staleText.value || stencilTwiceText.value || (partsGapBlocks.value ? partsGapText.value : ''));
  /** 부품 진행 건이 부품 금액을 정하는 견적의 부품 줄 — 고객에게 갈 값. 여기서 고치지 않는다(그 진행 건에서 고친다). 아니면 null. */
  const fixedPartRows = computed(() => (isTrackedBlock(SMARTSMT_PARTS_BLOCK) ? readSmtPartRows(appliedEnvelope.value) : null));
  const partsOverridden = computed(() => typeof parsed.value.get(`block:${SMARTSMT_PARTS_BLOCK}`) === 'number');

  // 저장된 것과 달라졌는가 — 고친 금액과 안내 글.
  const dirty = computed(() => {
    const saved = review.value;
    if (saved === null) return editCount.value > 0 || note.value.trim() !== '';
    // 저장된 것에는 트랙의 값이 들어 있다 — 같은 모양(트랙을 끼운 값)으로 견준다.
    const now = applied.value.edits;
    return (
      !sameAmounts(now.lineAmounts, saved.lineAmounts) ||
      !sameAmounts(now.blockAmounts, saved.blockAmounts) ||
      !sameParts(now.partLines, saved.partLines) ||
      note.value.trim() !== saved.customerNote
    );
  });

  /** 금액이 비어 있는 항목의 이름 — 모두 채워야 확정할 수 있다. */
  const emptyItems = computed(() => {
    const lineNames = totals.value.unknownLines.map(
      (code) => allRows.value.find((row) => row.kind === 'line' && row.key === code)?.item ?? code,
    );
    return [...lineNames, ...(totals.value.unknownBlocks.length > 0 ? [smtBlockNames(totals.value.unknownBlocks)] : [])];
  });

  const status = computed<{ label: string; variant: 'secondary' | 'success' | 'warning' }>(() => {
    const saved = review.value;
    if (saved === null) return { label: '고치지 않음', variant: 'secondary' };
    return {
      label: smartsmtLabel(SMARTSMT_REVIEW_STATUS_LABELS, saved.status),
      variant: saved.status === 'confirmed' ? 'success' : 'warning',
    };
  });

  const save = useSaveSmtReview();
  const reset = useResetSmtReview();
  const saving = computed(() => save.isPending.value);
  const busy = computed(() => save.isPending.value || reset.isPending.value);
  /** 확정할 수 있는가 — 빈 금액 · 잘못된 입력이 없고, 이미 확정한 것과 달라졌거나 아직 확정 전이다. */
  const canConfirm = computed(
    () =>
      !locked.value &&
      !busy.value &&
      invalidCount.value === 0 &&
      confirmBlockText.value === '' &&
      totals.value.complete &&
      (dirty.value || review.value?.status !== 'confirmed'),
  );
  const canSave = computed(() => !locked.value && !busy.value && invalidCount.value === 0 && dirty.value);
  const canRevert = computed(() => !locked.value && !busy.value && (review.value !== null || dirty.value));

  async function submit(confirm: boolean): Promise<void> {
    const id = source.quoteRowId();
    if (id === null || locked.value || busy.value || invalidCount.value > 0) return;
    error.value = '';
    notice.value = '';
    try {
      // 트랙이 정하는 블록의 값은 보내도 서버가 버리고 트랙에서 다시 읽는다 — 같은 모양으로 보낸다.
      await save.mutateAsync({ id, body: { ...applied.value.edits, customerNote: note.value.trim(), confirm } });
      notice.value = confirm ? '확정했습니다.' : '임시 저장했습니다.';
    } catch (e) {
      error.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.';
    }
  }

  async function revert(): Promise<void> {
    const id = source.quoteRowId();
    if (id === null || locked.value || busy.value) return;
    error.value = '';
    notice.value = '';
    try {
      // 저장된 것이 있으면 지운다(상세를 다시 읽어 오면 위 watch 가 비운다). 없었으면 review 가 그대로(null)라 직접 비운다.
      if (review.value !== null) await reset.mutateAsync(id);
      else fill();
      notice.value = 'SmartSMT 가 보낸 금액으로 되돌렸습니다.';
    } catch (e) {
      error.value = e instanceof ApiRequestError && e.message !== '' ? e.message : '되돌리지 못했습니다. 잠시 후 다시 시도해 주세요.';
    }
  }

  function setText(key: string, value: string | number): void {
    texts[key] = String(value);
  }
  function setNote(value: string): void {
    note.value = value;
  }
  /** 줄 금액을 한꺼번에 넣는다 — null 은 넣은 금액을 지운다(SmartSMT 값 그대로). 「추가 작업 · 검사」 카드의 체크. */
  function patchLines(patch: Readonly<Record<string, number | null>>): void {
    for (const [code, amount] of Object.entries(patch)) {
      if (amount === null) Reflect.deleteProperty(texts, lineKey(code));
      else texts[lineKey(code)] = String(amount);
    }
  }
  /** 부품 줄의 수량 · 단가를 한꺼번에 넣는다 — 「부품 구매」 카드의 [BOM 단가 가져오기]. */
  function patchParts(patches: readonly SmtPartPatch[]): void {
    for (const patch of patches) {
      if (patch.qty === null) Reflect.deleteProperty(texts, partQtyKey(patch.key));
      else texts[partQtyKey(patch.key)] = String(patch.qty);
      if (patch.unitPrice === null) Reflect.deleteProperty(texts, partPriceKey(patch.key));
      else texts[partPriceKey(patch.key)] = String(patch.unitPrice);
    }
  }
  /** 그 부품 줄에 지금 들어 있는 값이 이 값과 같은가. */
  function hasPartPatch(patch: SmtPartPatch): boolean {
    const edit = edits.value.partLines[patch.key];
    return (edit?.qty ?? null) === patch.qty && (edit?.unitPrice ?? null) === patch.unitPrice;
  }

  // reactive 로 싸서 내준다 — 받는 쪽(카드 · 표)이 .value 없이 읽는다.
  return reactive({
    review,
    sheet,
    partRows,
    allRows,
    texts,
    note,
    error,
    notice,
    parsed,
    invalidCount,
    edits,
    editCount,
    base,
    totals,
    parts,
    pcbSpecLabels,
    appliedEnvelope,
    partsOverridden,
    tracks,
    trackAmounts,
    isTrackedBlock,
    trackLineAmounts,
    isTrackedLine,
    dirty,
    setMismatchText,
    oldPartsText,
    leadTimeText,
    stencilBoardText,
    staleParts,
    staleText,
    partsGapText,
    partsGapBlocks,
    confirmBlockText,
    fixedPartRows,
    emptyItems,
    status,
    saving,
    busy,
    locked,
    canConfirm,
    canSave,
    canRevert,
    submit,
    revert,
    setText,
    setNote,
    patchLines,
    patchParts,
    hasPartPatch,
  });
}

export type SmtReviewDraft = ReturnType<typeof useSmtReviewDraft>;

/** 입력 상태 한 줄 — 「견적 확정」 패널과 「주요 내용」 팝업 아래에 같은 말로 보인다. */
export const smtDraftStateText = (draft: SmtReviewDraft): string => {
  if (draft.invalidCount > 0) return '숫자가 아닌 입력이 있습니다';
  // 주문된 견적(§13) — 고쳐 볼 수는 있지만 저장되지 않는다.
  if (draft.locked) return draft.dirty ? '주문된 견적 — 고친 값은 저장되지 않습니다' : '주문된 견적';
  if (draft.dirty) return '저장하지 않은 변경이 있습니다';
  return draft.editCount === 0 ? '고친 항목 없음' : `고친 항목 ${String(draft.editCount)}개`;
};

/** 표의 줄(견적 줄 · 블록)의 입력칸 이름. */
export const smtSheetRowKey = rowKey;
/** 견적 줄의 입력칸 이름 — 코드로. */
export const smtSheetLineKey = lineKey;
