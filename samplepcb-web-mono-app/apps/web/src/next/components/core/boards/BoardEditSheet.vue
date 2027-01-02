<script setup lang="ts">
import { computed, reactive, ref, useId } from 'vue';
import { ExternalLinkIcon, SaveIcon } from '@lucide/vue';
import { AdminBoardUpdate, BOARD_UPLOAD_MAX_BYTES } from '@sp/api-contract';
import type { AdminBoardType, BoardSettingsType } from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { useUpdateBoard } from '@/admin/useAdminBoards';
import { confirmDialog } from '@/next/lib/dialog';
import { Alert, AlertTitle } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/next/components/ui/field';
import { Input } from '@/next/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/next/components/ui/native-select';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/next/components/ui/sheet';
import { Spinner } from '@/next/components/ui/spinner';
import { Switch } from '@/next/components/ui/switch';
import { Textarea } from '@/next/components/ui/textarea';
import SectionCard from '@/next/components/common/SectionCard.vue';
import { LEVEL_OPTIONS } from './board-levels';

// 게시판 설정 수정 — 바꾼 칸만 보낸다. v-if 로 띄워 게시판마다 새로 시작한다.
const props = defineProps<{ board: AdminBoardType; groups: { id: string; name: string }[]; skins: string[] }>();
const emit = defineEmits<{ close: [] }>();
const uid = useId();
const update = useUpdateBoard();
const MB = 1024 * 1024;

// 입력 칸의 모양으로 들고 있다가 저장할 때 계약의 모양으로 바꾼다(숫자 칸은 비어 있을 수 있어 글자로).
const s = props.board.settings;
const form = reactive({
  ...s,
  categoryLines: s.categories.join('\n'),
  order: String(s.order),
  uploadCount: String(s.uploadCount),
  uploadMb: String(Math.round((s.uploadSize / MB) * 100) / 100),
  pageRows: String(s.pageRows),
  readPoint: String(s.readPoint),
  writePoint: String(s.writePoint),
  commentPoint: String(s.commentPoint),
  downloadPoint: String(s.downloadPoint),
});

const LEVELS = [
  { key: 'listLevel', label: '목록 보기' },
  { key: 'readLevel', label: '글 읽기' },
  { key: 'writeLevel', label: '글쓰기' },
  { key: 'replyLevel', label: '답글' },
  { key: 'commentLevel', label: '댓글' },
  { key: 'uploadLevel', label: '첨부 올리기' },
  { key: 'downloadLevel', label: '첨부 내려받기' },
] as const;
const POINTS = [
  { key: 'readPoint', label: '글 읽기' },
  { key: 'writePoint', label: '글쓰기' },
  { key: 'commentPoint', label: '댓글' },
  { key: 'downloadPoint', label: '내려받기' },
] as const;

const num = (value: string | number): number => (String(value).trim() === '' ? Number.NaN : Number(value));
const next = computed<BoardSettingsType>(() => {
  const { categoryLines, uploadMb, ...rest } = form;
  return {
    ...rest,
    categories: categoryLines.split('\n').map((line) => line.trim()).filter((line) => line !== ''),
    order: num(form.order),
    uploadCount: num(form.uploadCount),
    uploadSize: Math.round(num(uploadMb) * MB),
    pageRows: num(form.pageRows),
    readPoint: num(form.readPoint),
    writePoint: num(form.writePoint),
    commentPoint: num(form.commentPoint),
    downloadPoint: num(form.downloadPoint),
  };
});
// 첨부 크기는 MB 로 보여 주며 반올림하므로, 칸을 건드리지 않았으면 바꾼 것으로 치지 않는다.
const uploadMbAtStart = form.uploadMb;
const patch = computed<Partial<BoardSettingsType>>(() => {
  const changed = Object.entries(next.value).filter(([key, value]) => {
    if (key === 'uploadSize') return num(form.uploadMb) !== num(uploadMbAtStart);
    return JSON.stringify(value) !== JSON.stringify(s[key as keyof BoardSettingsType]);
  });
  return Object.fromEntries(changed);
});
const dirty = computed(() => Object.keys(patch.value).length > 0);

const FIELD_NAMES: Partial<Record<keyof BoardSettingsType, string>> = {
  subject: '게시판 이름을 100자 안으로 적어 주세요.',
  order: '순서는 숫자로 적어 주세요.',
  categories: '분류는 하나에 50자, 50개까지입니다.',
  uploadCount: '첨부 개수는 0~10개로 적어 주세요.',
  uploadSize: `첨부 크기는 ${String(BOARD_UPLOAD_MAX_BYTES / MB)}MB까지입니다. 서버가 그보다 큰 파일을 받지 않습니다.`,
  pageRows: '한 쪽에 보일 글 수는 1~200개로 적어 주세요.',
};
const error = ref('');

async function onSave(): Promise<void> {
  error.value = '';
  const parsed = AdminBoardUpdate.safeParse(patch.value);
  if (!parsed.success) {
    const key = parsed.error.issues[0]?.path[0] as keyof BoardSettingsType | undefined;
    error.value = (key === undefined ? undefined : FIELD_NAMES[key]) ?? '숫자로 적어야 하는 칸을 확인해 주세요.';
    return;
  }
  try {
    await update.mutateAsync({ boTable: props.board.boTable, patch: parsed.data });
    emit('close');
  } catch (err) {
    error.value = err instanceof ApiRequestError ? err.message : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.';
  }
}

async function onOpenChange(open: boolean): Promise<void> {
  if (open || update.isPending.value) return;
  if (dirty.value && !(await confirmDialog({ message: '바꾼 내용을 저장하지 않고 닫을까요?', confirmLabel: '닫기' }))) return;
  emit('close');
}
</script>

<template>
  <Sheet :open="true" @update:open="onOpenChange">
    <SheetContent side="right" class="w-full sm:max-w-xl">
      <form class="flex h-full min-h-0 flex-col" novalidate @submit.prevent="onSave">
        <header class="flex shrink-0 flex-col gap-1 border-b px-5 py-3 pr-12">
          <SheetTitle>{{ board.settings.subject }}</SheetTitle>
          <SheetDescription>{{ board.boTable }} · 글 {{ board.writeCount.toLocaleString('ko-KR') }}건</SheetDescription>
        </header>

        <div class="bg-muted/30 min-h-0 flex-1 overflow-y-auto">
          <div class="flex flex-col gap-3 p-4">
            <SectionCard title="기본">
              <div class="flex flex-col gap-4">
                <Field>
                  <FieldLabel :for="`${uid}-subject`">이름</FieldLabel>
                  <Input :id="`${uid}-subject`" v-model="form.subject" maxlength="100" />
                  <FieldDescription v-if="board.usedIn.includes('고객센터 탭')">
                    고객센터의 탭 이름은 시안에 맞춰 따로 정해 두어 여기서 바꿔도 달라지지 않습니다.
                  </FieldDescription>
                </Field>
                <div class="grid grid-cols-2 gap-4">
                  <Field>
                    <FieldLabel :for="`${uid}-group`">그룹</FieldLabel>
                    <NativeSelect :id="`${uid}-group`" v-model="form.groupId">
                      <NativeSelectOption v-for="group in groups" :key="group.id" :value="group.id">{{ group.name }}</NativeSelectOption>
                    </NativeSelect>
                  </Field>
                  <Field>
                    <FieldLabel :for="`${uid}-order`">순서</FieldLabel>
                    <Input :id="`${uid}-order`" v-model="form.order" type="number" />
                  </Field>
                </div>
                <Field orientation="horizontal">
                  <FieldLabel :for="`${uid}-use-category`">분류 사용</FieldLabel>
                  <Switch :id="`${uid}-use-category`" v-model="form.useCategory" />
                </Field>
                <Field v-if="form.useCategory">
                  <FieldLabel :for="`${uid}-categories`">분류 이름</FieldLabel>
                  <Textarea :id="`${uid}-categories`" v-model="form.categoryLines" rows="4" />
                  <FieldDescription>한 줄에 하나씩 적습니다. 이름을 바꾸거나 지워도 이미 쓴 글의 분류는 그대로입니다.</FieldDescription>
                </Field>
              </div>
            </SectionCard>

            <SectionCard title="권한">
              <div class="grid grid-cols-2 gap-4">
                <Field v-for="level in LEVELS" :key="level.key">
                  <FieldLabel :for="`${uid}-${level.key}`">{{ level.label }}</FieldLabel>
                  <NativeSelect :id="`${uid}-${level.key}`" v-model.number="form[level.key]">
                    <NativeSelectOption v-for="option in LEVEL_OPTIONS" :key="option.value" :value="option.value">
                      {{ option.value }} · {{ option.label }}
                    </NativeSelectOption>
                  </NativeSelect>
                </Field>
              </div>
            </SectionCard>

            <SectionCard title="기능">
              <div class="flex flex-col gap-4">
                <Field>
                  <FieldLabel :for="`${uid}-secret`">비밀글</FieldLabel>
                  <NativeSelect :id="`${uid}-secret`" v-model="form.secret">
                    <NativeSelectOption value="off">쓰지 않음</NativeSelectOption>
                    <NativeSelectOption value="choice">글쓴이가 고름</NativeSelectOption>
                    <NativeSelectOption value="always">모두 비밀글</NativeSelectOption>
                  </NativeSelect>
                </Field>
                <Field orientation="horizontal">
                  <FieldLabel :for="`${uid}-editor`">편집기로 쓰기</FieldLabel>
                  <Switch :id="`${uid}-editor`" v-model="form.useEditor" />
                </Field>
                <Field orientation="horizontal">
                  <FieldLabel :for="`${uid}-email`">새 글 · 답글 알림 메일</FieldLabel>
                  <Switch :id="`${uid}-email`" v-model="form.useEmail" />
                </Field>
                <div class="grid grid-cols-2 gap-4">
                  <Field>
                    <FieldLabel :for="`${uid}-upload-count`">첨부 개수</FieldLabel>
                    <Input :id="`${uid}-upload-count`" v-model="form.uploadCount" type="number" min="0" max="10" />
                  </Field>
                  <Field>
                    <FieldLabel :for="`${uid}-upload-mb`">첨부 하나의 크기(MB)</FieldLabel>
                    <Input :id="`${uid}-upload-mb`" v-model="form.uploadMb" type="number" min="0" :max="BOARD_UPLOAD_MAX_BYTES / MB" step="any" />
                  </Field>
                </div>
                <p class="text-muted-foreground text-sm">서버는 파일 하나에 10MB, 한 번에 모두 더해 24MB까지 받습니다.</p>
              </div>
            </SectionCard>

            <SectionCard title="표시">
              <div class="grid grid-cols-2 gap-4">
                <Field>
                  <FieldLabel :for="`${uid}-skin`">스킨</FieldLabel>
                  <NativeSelect :id="`${uid}-skin`" v-model="form.skin">
                    <NativeSelectOption v-for="skin in skins" :key="skin" :value="skin">{{ skin }}</NativeSelectOption>
                  </NativeSelect>
                  <FieldDescription>고객센터 모양은 theme/customer 입니다.</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel :for="`${uid}-rows`">한 쪽에 보일 글 수</FieldLabel>
                  <Input :id="`${uid}-rows`" v-model="form.pageRows" type="number" min="1" max="200" />
                </Field>
              </div>
            </SectionCard>

            <SectionCard title="포인트">
              <div class="grid grid-cols-2 gap-4">
                <Field v-for="point in POINTS" :key="point.key">
                  <FieldLabel :for="`${uid}-${point.key}`">{{ point.label }}</FieldLabel>
                  <Input :id="`${uid}-${point.key}`" v-model="form[point.key]" type="number" />
                </Field>
              </div>
              <p class="text-muted-foreground text-sm">빼려면 음수로 적습니다. 읽기를 음수로 두면 비회원은 글을 읽지 못합니다.</p>
            </SectionCard>

            <div>
              <Button variant="link" as-child>
                <a :href="`/adm/board_form.php?w=u&bo_table=${board.boTable}`" target="_blank" rel="noopener">
                  여기 없는 설정은 영카트 관리자에서
                  <ExternalLinkIcon />
                </a>
              </Button>
            </div>
          </div>
        </div>

        <footer class="flex shrink-0 flex-col gap-3 border-t px-5 py-3">
          <Alert v-if="error !== ''" variant="destructive" size="sm">
            <AlertTitle>{{ error }}</AlertTitle>
          </Alert>
          <div class="flex justify-end gap-2">
            <Button type="button" variant="outline" @click="onOpenChange(false)">닫기</Button>
            <Button type="submit" :disabled="!dirty || update.isPending.value">
              <Spinner v-if="update.isPending.value" />
              <SaveIcon v-else />
              저장
            </Button>
          </div>
        </footer>
      </form>
    </SheetContent>
  </Sheet>
</template>
