<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { PencilIcon, PrinterIcon } from '@lucide/vue';
import {
  SMT_INSPECTION_ERROR_LABELS,
  SMT_INSPECTION_KIND_LABELS,
  SMT_INSPECTION_PHOTO_MAX_BYTES,
  smtInspectionDocNoText,
  type AdminSmtBomSheetType,
  type AdminSmtInspectionsType,
  type AdminSmtPcbaSheetType,
  type SmtInspectionKind,
} from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
// 인쇄 격리는 인쇄 문서라 옛 것을 그대로 쓴다(docs/ADMIN_NEXT_UI.md 허용 예외).
import { usePrintIsolation } from '@/lib/usePrintIsolation';
import { confirmDialog } from '@/next/lib/dialog';
import { Alert, AlertDescription } from '@/next/components/ui/alert';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Dialog, DialogDescription, DialogHeader, DialogScrollContent, DialogTitle } from '@/next/components/ui/dialog';
import { Spinner } from '@/next/components/ui/spinner';
import SmtInspectionBomDoc from './print/SmtInspectionBomDoc.vue';
import SmtInspectionPcbaDoc from './print/SmtInspectionPcbaDoc.vue';
import {
  readSmtInspectionSigners,
  rememberSmtInspectionSigners,
  smtInspectionProblems,
  smtInspectionStatusBadge,
  toSmtBomInspectionBody,
  toSmtPcbaInspectionBody,
} from './smt-inspection';
import { fetchSmtInspectionPhotoUrl, useSmtInspectionActions } from './useAdminSmt';

// 검사성적서 한 장을 적고 · 발급하고 · 인쇄하는 창(docs/SMARTSMT_INTEGRATION.md §26). 종이가 곧 입력 화면이다(print/SmtInspection*Doc).
//   · 적는 중(초안)  [임시 저장] [발급] [미리보기 · 인쇄] — 발급은 빈 칸 · 맞지 않는 칸이 없어야 한다(양식이 인쇄 전에 보던 점검).
//   · 발급됨         [인쇄 / PDF 저장] [수정] — 수정하면 초안으로 돌아가고, 다시 발급할 때 개정 차수가 오른다.
// 인쇄는 늘 글로 그린 보기에서 한다 — 입력칸째 인쇄하면 긴 글이 잘린다. 발급 전에 인쇄하면 번호 자리에 「미발급 초안」이 찍힌다.
// 부모가 v-if 로 마운트를 제어해 인쇄 규칙의 주입 · 제거가 이 창의 수명과 맞는다.
const props = defineProps<{ orderRowId: number; kind: SmtInspectionKind; inspections: AdminSmtInspectionsType }>();
const emit = defineEmits<{ close: [] }>();

const actions = useSmtInspectionActions(() => props.orderRowId);
const doc = computed(() => props.inspections[props.kind]);
const meta = computed(() => doc.value.meta);
const issued = computed(() => meta.value.status === 'issued');
/** 적을 수 있는가 — 발급본은 [수정]으로 연 뒤에, 아직 그 단계가 아니면 볼 수만 있다. */
const canEdit = computed(() => !issued.value && meta.value.writable);

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const pcba = ref<AdminSmtPcbaSheetType>(clone(props.inspections.pcba.sheet));
const bom = ref<AdminSmtBomSheetType>(clone(props.inspections.bom.sheet));
const sheet = computed(() => (props.kind === 'pcba' ? pcba.value : bom.value));
const saved = computed(() => doc.value.sheet);
const dirty = computed(() => JSON.stringify(sheet.value) !== JSON.stringify(saved.value));
/** 서버의 값으로 종이를 다시 채운다 — 저장 · 발급 · 다시 열기 뒤에만. 적는 중에 뒤에서 다시 읽힌 값으로 덮지 않는다. */
function reset(from: AdminSmtInspectionsType): void {
  pcba.value = clone(from.pcba.sheet);
  bom.value = clone(from.bom.sheet);
}

// 검사자 · 승인자가 비어 있으면 지난번에 발급한 이름을 채워 둔다.
if (canEdit.value) {
  const signers = readSmtInspectionSigners();
  for (const target of [pcba, bom]) {
    if (target.value.inspector === '') target.value.inspector = signers.inspector;
    if (target.value.approver === '') target.value.approver = signers.approver;
  }
}

const preview = ref(false);
const editable = computed(() => canEdit.value && !preview.value);
const error = ref('');
const problems = ref<string[]>([]);
const failText = (e: unknown, fallback: string): string => (e instanceof ApiRequestError && e.message !== '' ? e.message : fallback);
const busy = computed(() => actions.saving.value || actions.issuing.value || actions.reopening.value);
const clear = (): void => {
  error.value = '';
  problems.value = [];
};

const send = <T,>(run: (input: Parameters<typeof actions.save>[0]) => Promise<T>): Promise<T> =>
  run(props.kind === 'pcba' ? { kind: 'pcba', body: toSmtPcbaInspectionBody(pcba.value) } : { kind: 'bom', body: toSmtBomInspectionBody(bom.value) });

async function save(): Promise<void> {
  if (busy.value) return;
  clear();
  try {
    reset(await send(actions.save));
  } catch (e) {
    error.value = failText(e, '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

async function issue(): Promise<void> {
  if (busy.value) return;
  clear();
  const found = smtInspectionProblems(props.kind, sheet.value);
  if (found.length > 0) {
    problems.value = found;
    return;
  }
  const ok = await confirmDialog({
    title: `${SMT_INSPECTION_KIND_LABELS[props.kind]} 발급`,
    message: meta.value.docNo === null ? '발급하면 성적서 번호가 붙고 지금 내용이 그대로 남습니다. 고치려면 [수정]으로 다시 열어 개정 발급합니다.' : '고친 내용으로 다시 발급합니다. 번호는 그대로이고 개정 차수가 오릅니다.',
    confirmLabel: '발급',
  });
  if (!ok) return;
  try {
    const result = await send(actions.issue);
    rememberSmtInspectionSigners({ inspector: sheet.value.inspector, approver: sheet.value.approver });
    reset(result);
    preview.value = false;
  } catch (e) {
    // 서버의 점검에 걸렸다 — 줄마다 적어 온다.
    const text = failText(e, '발급하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    if (e instanceof ApiRequestError && e.status === 409 && text.includes('\n')) problems.value = text.split('\n');
    else error.value = text;
  }
}

async function reopen(): Promise<void> {
  if (busy.value) return;
  if (!(await confirmDialog({ title: '성적서 수정', message: '발급한 성적서를 다시 엽니다. 고친 뒤 다시 발급해야 하고, 그때 개정 차수가 오릅니다.', confirmLabel: '수정' }))) return;
  clear();
  try {
    reset(await actions.reopen(props.kind));
  } catch (e) {
    error.value = failText(e, '다시 열지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

const frame = ref<HTMLElement | null>(null);
const printing = ref(false);
async function print(): Promise<void> {
  if (printing.value) return;
  printing.value = true;
  try {
    // 사진을 다 받고 그릴 수 있게 된 다음에 인쇄한다 — 먼저 인쇄하면 사진 자리가 빈 채로 나온다.
    await Promise.all(wanted.value.map(loadPhoto));
    await nextTick();
    // 받지 못한 사진은 그림이 없고, 받았어도 깨진 파일이면 그려지지 않는다 — 둘 다 빈자리로 나온다.
    const drawn = await Promise.all([...(frame.value?.querySelectorAll('img') ?? [])].map((image) => image.decode().then(() => true, () => false)));
    // 기다리는 동안 창을 닫았으면 그만둔다 — 성적서 없이 뒤의 화면이 인쇄된다.
    if (isClosed()) return;
    const missing = wanted.value.length - drawn.filter(Boolean).length;
    if (missing > 0) {
      const ok = await confirmDialog({ title: '불러오지 못한 사진', message: `사진 ${String(missing)}장을 불러오지 못했거나 파일이 깨져 있습니다. 그 자리를 비운 채 인쇄할까요?`, confirmLabel: '그대로 인쇄' });
      if (!ok || isClosed()) return;
    }
    // 글로 그린 보기로 바꾼 다음에 인쇄한다.
    if (canEdit.value) preview.value = true;
    await nextTick();
    window.print();
  } finally {
    printing.value = false;
  }
}

async function close(): Promise<void> {
  if (canEdit.value && dirty.value && !(await confirmDialog({ title: '저장하지 않은 내용', message: '저장하지 않은 내용이 있습니다. 닫으면 사라집니다.', confirmLabel: '닫기', tone: 'danger' }))) return;
  emit('close');
}
const onOpenChange = (open: boolean): void => {
  if (!open) void close();
};

// ── 사진 ────────────────────────────────────────────────────────────────────────────────
// 올리면 서버에 바로 붙는다(설명은 저장할 때 함께). 적던 칸은 그대로 두고 사진 목록만 맞춘다.
const uploading = ref(false);
function syncPhotos(from: AdminSmtInspectionsType): void {
  if (props.kind === 'pcba') {
    const mine = new Map(pcba.value.photos.map((photo) => [photo.fileId, photo]));
    pcba.value = { ...pcba.value, photos: from.pcba.sheet.photos.map((photo) => mine.get(photo.fileId) ?? photo) };
  } else {
    const mine = new Map(bom.value.photos.map((photo) => [photo.fileId, photo]));
    bom.value = { ...bom.value, photos: from.bom.sheet.photos.map((photo) => mine.get(photo.fileId) ?? photo) };
  }
}
async function addPhoto(file: File): Promise<void> {
  if (uploading.value) return;
  clear();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > SMT_INSPECTION_PHOTO_MAX_BYTES) {
    error.value = SMT_INSPECTION_ERROR_LABELS.BAD_FILE;
    return;
  }
  uploading.value = true;
  try {
    syncPhotos(await actions.addPhoto({ kind: props.kind, file }));
  } catch (e) {
    error.value = failText(e, '사진을 올리지 못했습니다. 잠시 후 다시 시도해 주세요.');
  } finally {
    uploading.value = false;
  }
}
async function removePhoto(fileId: number): Promise<void> {
  if (!(await confirmDialog({ message: '이 사진을 지울까요?', confirmLabel: '지우기', tone: 'danger' }))) return;
  clear();
  try {
    syncPhotos(await actions.removePhoto({ kind: props.kind, fileId }));
  } catch (e) {
    error.value = failText(e, '사진을 지우지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
}

// 사진은 인증 헤더가 있어야 받을 수 있다 — 받아서 blob 주소로 바꿔 둔다. 창을 닫으면 풀어 준다.
const photoUrls = ref<Record<number, string>>({});
const wanted = computed(() => sheet.value.photos.map((photo) => photo.fileId));
const photoLoads = new Map<number, Promise<void>>();
let closed = false;
const isClosed = (): boolean => closed;
/** 사진 하나를 받는다 — 이미 받았거나 받는 중이면 그것을 기다린다. 실패한 것은 다음에 다시 받는다(인쇄할 때). */
function loadPhoto(fileId: number): Promise<void> {
  const started = photoLoads.get(fileId);
  if (started !== undefined) return started;
  const load = fetchSmtInspectionPhotoUrl(props.orderRowId, props.kind, fileId)
    .then((url) => {
      if (closed) URL.revokeObjectURL(url);
      else photoUrls.value = { ...photoUrls.value, [fileId]: url };
    })
    .catch(() => {
      photoLoads.delete(fileId);
    });
  photoLoads.set(fileId, load);
  return load;
}
watch(
  wanted,
  (ids) => {
    for (const fileId of ids) void loadPhoto(fileId);
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  closed = true;
  for (const url of Object.values(photoUrls.value)) URL.revokeObjectURL(url);
});

// ── 부품 줄의 빈 칸 채우기(BOM) — 빈 칸만 건드린다 ───────────────────────────────────────────
async function fillReceived(): Promise<void> {
  const blank = bom.value.rows.filter((row) => row.received === null).length;
  if (!(await confirmDialog({ title: '빈 실입고 채우기', message: `실입고가 빈 ${String(blank)}줄을 소요 수량으로 채웁니다. 실제로 준비된 수량이 다른 줄은 고쳐 주세요.`, confirmLabel: '채우기' }))) return;
  bom.value = { ...bom.value, rows: bom.value.rows.map((row) => (row.received === null ? { ...row, received: row.needQty, leftQty: 0 } : row)) };
}
async function fillStatus(): Promise<void> {
  const blank = bom.value.rows.filter((row) => row.status === null).length;
  if (!(await confirmDialog({ title: '빈 확인 채우기', message: `확인이 빈 ${String(blank)}줄을 「양호」로 채웁니다. 보류 · 이상인 줄은 고쳐 주세요.`, confirmLabel: '채우기' }))) return;
  bom.value = { ...bom.value, rows: bom.value.rows.map((row) => (row.status === null ? { ...row, status: 'ok' as const } : row)) };
}

const status = computed(() => smtInspectionStatusBadge(meta.value.status));
const docNo = computed(() => smtInspectionDocNoText(meta.value));

// 인쇄 격리 — 창은 body 로 나가는 포털이라, 인쇄할 때 body 의 다른 자식을 전부 숨기고 문서가 든 포털만 정상 흐름으로 되돌린다.
const PRINT_STYLE_ID = 'sp-next-smt-inspection-print-style';
const PRINT_CSS = `
@media print {
  body { overflow: visible !important; padding-right: 0 !important; }
  body > :not(:has([data-smt-inspect-host])) { display: none !important; }
  body > :has([data-smt-inspect-host]) {
    position: static !important;
    display: block !important;
    overflow: visible !important;
    background: none !important;
    padding: 0 !important;
    /* 창이 나타나는 효과(fade-in)가 끝나기 전에 인쇄해도 빈 쪽이 나오지 않게. */
    animation: none !important;
    opacity: 1 !important;
  }
  [data-smt-inspect-host] {
    position: static !important;
    display: block !important;
    width: auto !important;
    max-width: none !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    background: none !important;
    transform: none !important;
    overflow: visible !important;
    /* 창의 여닫는 효과(duration-200)가 여백 · 폭에도 걸린다 — 끄지 않으면 인쇄가 화면의 값에서 시작한다. */
    transition: none !important;
    animation: none !important;
    /* 창을 가운데 두던 정렬(place-items-center)이 블록에도 걸려 내용 폭으로 줄어든다 — 쪽 폭을 다 쓴다. */
    justify-self: stretch !important;
  }
  [data-smt-inspect-host] > button,
  [data-smt-inspect-host] [data-no-print] { display: none !important; }
  [data-smt-inspect-host] [data-smt-inspect-frame] { overflow: visible !important; border: 0 !important; border-radius: 0 !important; }
  /* 좌우 0.4mm — 쪽 가장자리에 딱 붙은 테두리(사진 칸의 점선)가 잘려 나가지 않게. */
  [data-smt-inspect-host] [data-smt-inspect-sheet] { width: auto !important; min-height: auto !important; padding: 0 0.4mm !important; }
  @page { size: A4 portrait; margin: 10mm 12mm; }
}
`;
usePrintIsolation(PRINT_STYLE_ID, PRINT_CSS);
</script>

<template>
  <Dialog :open="true" @update:open="onOpenChange">
    <DialogScrollContent class="max-w-fit" data-smt-inspect-host :data-testid="`smt-inspection-dialog-${kind}`" @interact-outside.prevent>
      <DialogHeader data-no-print>
        <DialogTitle>
          <span class="flex flex-wrap items-center gap-2">
            {{ SMT_INSPECTION_KIND_LABELS[kind] }}
            <Badge :variant="status.variant" data-testid="smt-inspection-dialog-status">{{ status.label }}</Badge>
            <span v-if="docNo !== ''" class="text-muted-foreground text-sm font-normal tabular-nums" data-testid="smt-inspection-dialog-doc-no">{{ docNo }}</span>
          </span>
        </DialogTitle>
        <DialogDescription>
          <template v-if="issued">발급한 성적서입니다. 인쇄하면 성적서만 A4 로 나옵니다(PDF 로 저장하려면 인쇄 창에서 대상을 PDF 로).</template>
          <template v-else-if="!meta.writable">{{ meta.blockedText }}</template>
          <template v-else>옅은 초록 칸은 주문 · 발주에서 채운 값입니다. 고칠 수 있고, 손대지 않으면 원본을 따라갑니다.</template>
        </DialogDescription>
        <div class="flex flex-wrap items-center gap-2 pt-1">
          <template v-if="canEdit">
            <Button variant="outline" :disabled="busy || !dirty" data-testid="smt-inspection-save" @click="void save()">
              <Spinner v-if="actions.saving.value" />
              임시 저장
            </Button>
            <Button :disabled="busy" data-testid="smt-inspection-issue" @click="void issue()">
              <Spinner v-if="actions.issuing.value" />
              {{ meta.docNo === null ? '발급' : '다시 발급' }}
            </Button>
            <Button v-if="preview" variant="outline" data-testid="smt-inspection-edit" @click="preview = false">
              <PencilIcon />
              계속 작성
            </Button>
            <Button variant="outline" :disabled="printing" data-testid="smt-inspection-print" @click="void print()">
              <Spinner v-if="printing" />
              <PrinterIcon v-else />
              미리보기 · 인쇄
            </Button>
          </template>
          <template v-else>
            <Button :disabled="printing" data-testid="smt-inspection-print" @click="void print()">
              <Spinner v-if="printing" />
              <PrinterIcon v-else />
              인쇄 / PDF 저장
            </Button>
            <Button v-if="issued" variant="outline" :disabled="busy" data-testid="smt-inspection-reopen" @click="void reopen()">
              <Spinner v-if="actions.reopening.value" />
              <PencilIcon v-else />
              수정
            </Button>
          </template>
          <Button variant="ghost" data-testid="smt-inspection-close" @click="void close()">닫기</Button>
          <span v-if="canEdit && dirty" class="text-warning text-xs" data-testid="smt-inspection-dirty">저장하지 않은 내용이 있습니다</span>
        </div>
        <Alert v-if="error !== ''" variant="destructive" size="sm" role="alert" data-testid="smt-inspection-error">
          <AlertDescription>{{ error }}</AlertDescription>
        </Alert>
        <Alert v-if="problems.length > 0" variant="warning" size="sm" role="alert" data-testid="smt-inspection-problems">
          <AlertDescription>
            <p class="font-medium">아래를 채우거나 고친 뒤 발급해 주세요.</p>
            <ul class="list-disc pl-5">
              <li v-for="problem in problems" :key="problem">{{ problem }}</li>
            </ul>
          </AlertDescription>
        </Alert>
      </DialogHeader>

      <!-- 성적서는 흰 A4 문서라 테마와 무관하게 그대로 둔다. 좁은 화면에선 가로 스크롤. -->
      <div ref="frame" class="overflow-x-auto rounded-md border" data-smt-inspect-frame>
        <SmtInspectionPcbaDoc
          v-if="kind === 'pcba'"
          v-model:sheet="pcba"
          :meta="meta"
          :auto="inspections.pcba.auto"
          :editable="editable"
          :photo-urls="photoUrls"
          :uploading="uploading"
          @add-photo="(file) => void addPhoto(file)"
          @remove-photo="(fileId) => void removePhoto(fileId)"
        />
        <SmtInspectionBomDoc
          v-else
          v-model:sheet="bom"
          :meta="meta"
          :auto="inspections.bom.auto"
          :editable="editable"
          :photo-urls="photoUrls"
          :uploading="uploading"
          @add-photo="(file) => void addPhoto(file)"
          @remove-photo="(fileId) => void removePhoto(fileId)"
          @fill-received="void fillReceived()"
          @fill-status="void fillStatus()"
        />
      </div>
    </DialogScrollContent>
  </Dialog>
</template>
