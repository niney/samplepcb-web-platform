import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { apiGet, apiSend } from '@sp/shared';
import { AdminBoardsResponse, apiRoutes, BoardsOkResponse, SiteScreensResponse } from '@sp/api-contract';
import type { AdminBoardUpdateType, SiteScreenKeyType } from '@sp/api-contract';

// 게시판 관리 — /api/admin/boards(그누보드 g5_board 설정 · 사용 안 함) 와 /api/admin/site-screens(기본 화면).
const BOARDS_KEY = ['admin', 'boards'];
const SCREENS_KEY = ['admin', 'site-screens'];

export function useAdminBoards() {
  return useQuery({ queryKey: BOARDS_KEY, queryFn: () => apiGet(apiRoutes.adminBoards, AdminBoardsResponse) });
}

export function useSiteScreens() {
  return useQuery({ queryKey: SCREENS_KEY, queryFn: () => apiGet(apiRoutes.adminSiteScreens, SiteScreensResponse) });
}

export function useUpdateBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boTable, patch }: { boTable: string; patch: AdminBoardUpdateType }) =>
      apiSend('PATCH', `${apiRoutes.adminBoards}/${boTable}`, patch, BoardsOkResponse),
    onSettled: () => qc.invalidateQueries({ queryKey: BOARDS_KEY }),
  });
}

export function useSetBoardEnabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boTable, enabled }: { boTable: string; enabled: boolean }) =>
      apiSend('PUT', `${apiRoutes.adminBoards}/${boTable}/enabled`, { enabled }, BoardsOkResponse),
    onSettled: () => qc.invalidateQueries({ queryKey: BOARDS_KEY }),
  });
}

export function useSetScreenEnabled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, enabled }: { key: SiteScreenKeyType; enabled: boolean }) =>
      apiSend('PUT', `${apiRoutes.adminSiteScreens}/${key}/enabled`, { enabled }, BoardsOkResponse),
    onSettled: () => qc.invalidateQueries({ queryKey: SCREENS_KEY }),
  });
}
