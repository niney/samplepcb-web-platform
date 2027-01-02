<script setup lang="ts">
import { computed, ref } from 'vue';
import { ExternalLinkIcon } from '@lucide/vue';
import { SITE_SCREENS } from '@sp/api-contract';
import type { AdminBoardType, SiteScreenKeyType } from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { useAdminBoards, useSetBoardEnabled, useSetScreenEnabled, useSiteScreens } from '@/admin/useAdminBoards';
import { confirmDialog } from '@/next/lib/dialog';
import { Alert, AlertTitle } from '@/next/components/ui/alert';
import { Button } from '@/next/components/ui/button';
import PageHeader from '@/next/components/common/PageHeader.vue';
import QueueTabs from '@/next/components/common/QueueTabs.vue';
import type { QueueTab } from '@/next/components/common/queue-tabs';
import BoardEditSheet from '@/next/components/core/boards/BoardEditSheet.vue';
import BoardsTable from '@/next/components/core/boards/BoardsTable.vue';
import SiteScreensTable from '@/next/components/core/boards/SiteScreensTable.vue';

// 게시판 관리 — 그누보드 게시판 설정과 「사용 안 함」. 만들기 · 복사 · 삭제는 영카트 관리자에 둔다(사용자 결정 2027-01-02).
// 꺼 둔 화면을 막는 일은 sp-php 의 extend/sp_site_screens.extend.php 가 한다.
type BoardsTab = 'boards' | 'screens';
const tab = ref<BoardsTab>('boards');

const boardsQuery = useAdminBoards();
const screensQuery = useSiteScreens();
const setBoard = useSetBoardEnabled();
const setScreen = useSetScreenEnabled();

const boards = computed(() => boardsQuery.data.value?.data.boards ?? []);
const groups = computed(() => boardsQuery.data.value?.data.groups ?? []);
const skins = computed(() => boardsQuery.data.value?.data.skins ?? []);
const groupNames = computed(() => Object.fromEntries(groups.value.map((group) => [group.id, group.name])));
const screens = computed(() => screensQuery.data.value?.data ?? []);
const tabs = computed<QueueTab<BoardsTab>[]>(() => [
  { key: 'boards', label: '게시판', count: boardsQuery.data.value === undefined ? null : boards.value.length },
  { key: 'screens', label: '기본 화면', count: screensQuery.data.value === undefined ? null : screens.value.length },
]);

const editing = ref<string | null>(null);
const editingBoard = computed(() => boards.value.find((board) => board.boTable === editing.value) ?? null);

const error = ref('');
const loadFailed = computed(() => (tab.value === 'boards' ? boardsQuery.isError.value : screensQuery.isError.value));
const busyBoard = computed(() => (setBoard.isPending.value ? setBoard.variables.value?.boTable ?? null : null));
const busyScreen = computed(() => (setScreen.isPending.value ? setScreen.variables.value?.key ?? null : null));

async function run(work: () => Promise<unknown>): Promise<void> {
  error.value = '';
  try {
    await work();
  } catch (err) {
    error.value = err instanceof ApiRequestError ? err.message : '바꾸지 못했습니다. 잠시 후 다시 시도해 주세요.';
  }
}

async function toggleBoard(board: AdminBoardType, enabled: boolean): Promise<void> {
  if (!enabled) {
    const places = board.usedIn.length > 0 ? ` 지금 ${board.usedIn.join(' · ')}에 보이는 게시판입니다.` : '';
    const ok = await confirmDialog({
      title: '사용 안 함으로 바꿀까요?',
      message: `「${board.settings.subject}」 게시판의 목록 · 글 · 글쓰기 · 첨부가 관리자를 뺀 모두에게 막힙니다.${places} 글은 지워지지 않고, 다시 켜면 그대로 나옵니다.`,
      confirmLabel: '사용 안 함',
      tone: 'danger',
    });
    if (!ok) return;
  }
  await run(() => setBoard.mutateAsync({ boTable: board.boTable, enabled }));
}

async function toggleScreen(key: SiteScreenKeyType, enabled: boolean): Promise<void> {
  if (!enabled) {
    const screen = SITE_SCREENS[key];
    const ok = await confirmDialog({
      title: '사용 안 함으로 바꿀까요?',
      message: `「${screen.name}」 화면이 관리자를 뺀 모두에게 막힙니다. ${screen.note}`,
      confirmLabel: '사용 안 함',
      tone: 'danger',
    });
    if (!ok) return;
  }
  await run(() => setScreen.mutateAsync({ key, enabled }));
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <PageHeader title="게시판 관리" description="게시판 설정을 고치고, 쓰지 않는 게시판과 화면을 고객에게 보이지 않게 합니다.">
      <template #actions>
        <Button variant="outline" as-child>
          <a href="/adm/board_list.php" target="_blank" rel="noopener">
            만들기 · 복사 · 삭제(영카트)
            <ExternalLinkIcon />
          </a>
        </Button>
      </template>
    </PageHeader>

    <QueueTabs v-model="tab" :tabs="tabs" />

    <Alert v-if="error !== '' || loadFailed" variant="destructive" size="sm">
      <AlertTitle>{{ error !== '' ? error : '불러오지 못했습니다. 잠시 후 다시 열어 주세요.' }}</AlertTitle>
    </Alert>

    <BoardsTable
      v-if="tab === 'boards'"
      :boards="boards"
      :group-names="groupNames"
      :loading="boardsQuery.isLoading.value"
      :busy="busyBoard"
      @edit="editing = $event"
      @toggle="toggleBoard"
    />
    <SiteScreensTable v-else :screens="screens" :loading="screensQuery.isLoading.value" :busy="busyScreen" @toggle="toggleScreen" />

    <BoardEditSheet
      v-if="editingBoard !== null"
      :key="editingBoard.boTable"
      :board="editingBoard"
      :groups="groups"
      :skins="skins"
      @close="editing = null"
    />
  </div>
</template>
