import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  AdminBoardsResponse,
  AdminBoardUpdate,
  BoardsOkResponse,
  ScreenEnabledUpdate,
  SITE_SCREEN_KEYS,
  SiteScreenKey,
  SiteScreensResponse,
} from '@sp/api-contract';
import type { AdminBoardType, AdminBoardUpdateType } from '@sp/api-contract';
import { clearLatestCache, listBoardSkins } from '../lib/board-files';
import { getBoardTheme, lastBoardPosts, listBoardGroups, listBoardMenus, listBoards, updateBoard } from '../lib/g5-db';
import type { BoardFields, BoardRow } from '../lib/g5-db';
import { cleanXssTags } from '../lib/shop-config';
import { offBoards, offScreens, setBoardEnabled, setScreenEnabled } from '../lib/site-screens';

// ── /api/admin/boards · /api/admin/site-screens — 게시판 관리(requireAdmin) ──
// 설정은 그누보드 g5_board 를 그대로 고치고(카탈로그 ㉔), 「사용 안 함」은 sp_config 에 적는다(lib/site-screens.ts).

const BoardParams = z.object({ boTable: z.string().regex(/^[A-Za-z0-9_]{1,20}$/) });
const ScreenParams = z.object({ key: SiteScreenKey });

// sp-php 가 이 게시판들을 직접 보여 주는 자리 — 끄기 전에 알린다.
// 고객센터 탭 = extend/sp_site_screens.extend.php 의 sp_customer_boards, 첫 화면 = theme/sp-lite/inc/home/42-help.php.
const CUSTOMER_CENTER = ['notice', 'qa', 'review', 'data', 'faq'];
const HOME_HELP = ['notice', 'qa'];

const SECRET = ['off', 'choice', 'always'] as const;
const flag = (value: number): boolean => value !== 0;

const categoriesOf = (list: string): string[] => list.split('|').map((name) => name.trim()).filter((name) => name !== '');

// 코어와 같은 정제(adm/board_form_update.php): & 와 = 는 온각으로, 주소와 태그에 쓰이는 글자는 뺀다. | 는 나누는 글자다.
export const categoryListOf = (names: readonly string[]): string =>
  [...new Set(names
    .map((name) => name.replaceAll('&', '＆').replaceAll('=', '〓').replace(/[<>'"\\%()/^*|]/g, '').trim())
    .filter((name) => name !== ''))].join('|');

const toFields = (patch: AdminBoardUpdateType): Partial<BoardFields> => {
  const { subject, useCategory, categories, secret, useEditor, useEmail, ...same } = patch;
  // 계약은 바꾼 칸만 온다 — 오지 않은 칸은 넣지 않는다.
  const fields = Object.fromEntries(Object.entries(same).filter(([, value]) => value !== undefined)) as Partial<BoardFields>;
  if (subject !== undefined) fields.subject = cleanXssTags(subject);
  if (useCategory !== undefined) fields.useCategory = useCategory ? 1 : 0;
  if (categories !== undefined) fields.categoryList = categoryListOf(categories);
  if (secret !== undefined) fields.useSecret = SECRET.indexOf(secret);
  if (useEditor !== undefined) fields.useEditor = useEditor ? 1 : 0;
  if (useEmail !== undefined) fields.useEmail = useEmail ? 1 : 0;
  return fields;
};

const toBoard = (row: BoardRow, extra: Pick<AdminBoardType, 'enabled' | 'lastPostAt' | 'usedIn'>): AdminBoardType => {
  const { boTable, writeCount, useCategory, categoryList, useSecret, useEditor, useEmail, ...same } = row;
  return {
    boTable,
    writeCount,
    ...extra,
    settings: {
      ...same,
      useCategory: flag(useCategory),
      categories: categoriesOf(categoryList),
      secret: SECRET[useSecret] ?? 'off',
      useEditor: flag(useEditor),
      useEmail: flag(useEmail),
    },
  };
};

export const adminBoardsRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  fastify.addHook('preHandler', fastify.requireAdmin);

  fastify.get('/boards', { schema: { response: { 200: AdminBoardsResponse } } }, async () => {
    const [rows, groups, menus, off, skins] = await Promise.all([
      listBoards(), listBoardGroups(), listBoardMenus(), offBoards(), getBoardTheme().then(listBoardSkins),
    ]);
    const lastPosts = await lastBoardPosts(rows.map((row) => row.boTable));
    const boards = rows.map((row) => toBoard(row, {
      enabled: !off.has(row.boTable),
      lastPostAt: lastPosts.get(row.boTable) ?? '',
      usedIn: [
        ...(CUSTOMER_CENTER.includes(row.boTable) ? ['고객센터 탭'] : []),
        ...(HOME_HELP.includes(row.boTable) ? ['첫 화면'] : []),
        ...menus.filter((menu) => new RegExp(`[?&]bo_table=${row.boTable}(?:&|#|$)`).test(menu.link)).map((menu) => `상단 메뉴 「${menu.name}」`),
      ],
    }));
    // 폴더를 못 읽었거나 지워진 스킨이어도 지금 쓰는 값은 고를 수 있어야 한다.
    return { result: true as const, data: { boards, groups, skins: [...new Set([...skins, ...rows.map((row) => row.skin)])] } };
  });

  fastify.patch('/boards/:boTable', { schema: { params: BoardParams, body: AdminBoardUpdate, response: { 200: BoardsOkResponse } } }, async (request, reply) => {
    const { boTable } = request.params;
    const fields = toFields(request.body);
    if (fields.subject === '') return reply.badRequest('게시판 이름을 입력해 주세요');
    if (fields.groupId !== undefined && !(await listBoardGroups()).some((group) => group.id === fields.groupId)) {
      return reply.badRequest('그런 그룹이 없습니다');
    }
    if (!(await updateBoard(boTable, fields))) return reply.notFound('게시판을 찾을 수 없습니다');
    await clearLatestCache(boTable);
    request.log.info({ boTable, fields: Object.keys(fields), mbId: request.user.mbId }, '게시판 설정 변경');
    return { result: true as const };
  });

  fastify.put('/boards/:boTable/enabled', { schema: { params: BoardParams, body: ScreenEnabledUpdate, response: { 200: BoardsOkResponse } } }, async (request, reply) => {
    const { boTable } = request.params;
    if (!(await setBoardEnabled(boTable, request.body.enabled))) return reply.notFound('게시판을 찾을 수 없습니다');
    await clearLatestCache(boTable);
    request.log.info({ boTable, enabled: request.body.enabled, mbId: request.user.mbId }, '게시판 사용 여부 변경');
    return { result: true as const };
  });

  fastify.get('/site-screens', { schema: { response: { 200: SiteScreensResponse } } }, async () => {
    const off = await offScreens();
    return { result: true as const, data: SITE_SCREEN_KEYS.map((key) => ({ key, enabled: !off.has(key) })) };
  });

  fastify.put('/site-screens/:key/enabled', { schema: { params: ScreenParams, body: ScreenEnabledUpdate, response: { 200: BoardsOkResponse } } }, async (request) => {
    await setScreenEnabled(request.params.key, request.body.enabled);
    request.log.info({ screen: request.params.key, enabled: request.body.enabled, mbId: request.user.mbId }, '기본 화면 사용 여부 변경');
    return { result: true as const };
  });

  done();
};
