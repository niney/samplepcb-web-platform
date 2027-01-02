<script setup lang="ts">
import { ExternalLinkIcon, PencilIcon } from '@lucide/vue';
import type { AdminBoardType } from '@sp/api-contract';
import { Badge } from '@/next/components/ui/badge';
import { Button } from '@/next/components/ui/button';
import { Switch } from '@/next/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/next/components/ui/table';
import TableCard from '@/next/components/common/TableCard.vue';
import TableEmptyRow from '@/next/components/common/TableEmptyRow.vue';
import { levelLabel } from './board-levels';

// 게시판 목록 — 사용 스위치와 [수정]. 끄기 확인은 부르는 화면이 묻는다.
defineProps<{ boards: AdminBoardType[]; groupNames: Record<string, string>; loading: boolean; busy: string | null }>();
const emit = defineEmits<{ edit: [boTable: string]; toggle: [board: AdminBoardType, enabled: boolean] }>();
</script>

<template>
  <TableCard>
    <Table class="min-w-5xl">
      <TableHeader>
        <TableRow>
          <TableHead>게시판</TableHead>
          <TableHead class="text-right">글</TableHead>
          <TableHead>마지막 글</TableHead>
          <TableHead>읽기</TableHead>
          <TableHead>쓰기</TableHead>
          <TableHead>답글</TableHead>
          <TableHead>보이는 곳</TableHead>
          <TableHead>사용</TableHead>
          <TableHead><span class="sr-only">동작</span></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow v-for="board in boards" :key="board.boTable">
          <TableCell>
            <p class="font-medium">{{ board.settings.subject }}</p>
            <p class="text-muted-foreground text-xs">
              {{ board.boTable }} · {{ groupNames[board.settings.groupId] ?? board.settings.groupId }} · {{ board.settings.skin }}
            </p>
          </TableCell>
          <TableCell class="text-right tabular-nums" :class="board.writeCount > 0 ? '' : 'text-muted-foreground'">
            {{ board.writeCount.toLocaleString('ko-KR') }}
          </TableCell>
          <TableCell class="text-muted-foreground tabular-nums">{{ board.lastPostAt === '' ? '-' : board.lastPostAt.slice(0, 10) }}</TableCell>
          <!-- 목록을 못 보면 글도 못 읽으므로 둘 중 높은 쪽이 실제 읽기 권한이다 -->
          <TableCell>{{ levelLabel(Math.max(board.settings.listLevel, board.settings.readLevel)) }}</TableCell>
          <TableCell>{{ levelLabel(board.settings.writeLevel) }}</TableCell>
          <TableCell>{{ levelLabel(board.settings.replyLevel) }}</TableCell>
          <TableCell>
            <span v-if="board.usedIn.length > 0" class="flex flex-wrap gap-1">
              <Badge v-for="place in board.usedIn" :key="place" variant="outline">{{ place }}</Badge>
            </span>
            <span v-else class="text-muted-foreground">-</span>
          </TableCell>
          <TableCell>
            <span class="flex items-center gap-2">
              <Switch
                :model-value="board.enabled"
                :disabled="busy === board.boTable"
                :aria-label="`${board.settings.subject} 사용`"
                @update:model-value="emit('toggle', board, $event)"
              />
              <span class="text-xs whitespace-nowrap" :class="board.enabled ? 'text-muted-foreground' : 'text-destructive font-medium'">
                {{ board.enabled ? '사용' : '사용 안 함' }}
              </span>
            </span>
          </TableCell>
          <TableCell>
            <span class="flex justify-end gap-1">
              <Button variant="outline" size="sm" @click="emit('edit', board.boTable)">
                <PencilIcon />
                수정
              </Button>
              <Button variant="ghost" size="sm" as-child>
                <a :href="`/bbs/board.php?bo_table=${board.boTable}`" target="_blank" rel="noopener">
                  보기
                  <ExternalLinkIcon />
                </a>
              </Button>
            </span>
          </TableCell>
        </TableRow>
        <TableEmptyRow v-if="boards.length === 0" :colspan="9" :loading="loading" text="게시판이 없습니다." />
      </TableBody>
    </Table>
  </TableCard>
</template>
