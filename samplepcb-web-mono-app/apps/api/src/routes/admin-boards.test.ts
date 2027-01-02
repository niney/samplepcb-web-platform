import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import sensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminBoardsResponse, SITE_SCREEN_KEYS, SiteScreensResponse } from '@sp/api-contract';
import auth from '../plugins/auth';
import { lastBoardPosts, listBoardGroups, listBoardMenus, listBoards, updateBoard } from '../lib/g5-db';
import { offBoards, offScreens, setBoardEnabled, setScreenEnabled } from '../lib/site-screens';
import { adminBoardsRoutes, categoryListOf } from './admin-boards';

vi.mock('../lib/g5-db', () => ({
  getBoardTheme: vi.fn().mockResolvedValue('sp-lite'),
  lastBoardPosts: vi.fn(),
  listBoardGroups: vi.fn(),
  listBoardMenus: vi.fn(),
  listBoards: vi.fn(),
  updateBoard: vi.fn(),
}));
vi.mock('../lib/board-files', () => ({ clearLatestCache: vi.fn(), listBoardSkins: vi.fn().mockResolvedValue(['theme/customer', 'basic']) }));
vi.mock('../lib/site-screens', () => ({ offBoards: vi.fn(), offScreens: vi.fn(), setBoardEnabled: vi.fn(), setScreenEnabled: vi.fn() }));

const row = {
  boTable: 'qa', writeCount: 3, subject: '질문답변', groupId: 'community', order: 0, useCategory: 1, categoryList: '|견적|배송|',
  listLevel: 1, readLevel: 1, writeLevel: 2, replyLevel: 2, commentLevel: 10, uploadLevel: 1, downloadLevel: 1,
  useSecret: 1, useEditor: 0, useEmail: 1, uploadCount: 2, uploadSize: 10485760, skin: 'gallery', pageRows: 10,
  readPoint: 0, writePoint: 0, commentPoint: 0, downloadPoint: -20,
};

const app = Fastify();
const token = (isAdmin: boolean): string => app.jwt.sign({ mbId: 'someone', mbNick: '이름', level: isAdmin ? 10 : 2, isAdmin }, { expiresIn: '10m' });
const call = (method: 'GET' | 'PATCH' | 'PUT', url: string, payload?: object, isAdmin = true) => app.inject({
  method, url: `/api/admin${url}`, headers: { authorization: `Bearer ${token(isAdmin)}` }, ...(payload === undefined ? {} : { payload }),
});

beforeAll(async () => {
  vi.stubEnv('JWT_SECRET', 'admin-boards-unit-test-secret');
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(sensible);
  await app.register(auth);
  await app.register(adminBoardsRoutes, { prefix: '/api/admin' });
  await app.ready();
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listBoards).mockResolvedValue([row]);
  vi.mocked(listBoardGroups).mockResolvedValue([{ id: 'community', name: '커뮤니티' }]);
  vi.mocked(listBoardMenus).mockResolvedValue([
    { name: '고객센터', link: '/bbs/board.php?bo_table=qa' },
    { name: '다른 곳', link: '/bbs/board.php?bo_table=qa_old' },
  ]);
  vi.mocked(lastBoardPosts).mockResolvedValue(new Map([['qa', '2026-12-30 10:00:00']]));
  vi.mocked(offBoards).mockResolvedValue(new Set(['qa']));
  vi.mocked(offScreens).mockResolvedValue(new Set(['shop-list']));
  vi.mocked(updateBoard).mockResolvedValue(true);
  vi.mocked(setBoardEnabled).mockResolvedValue(true);
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
});

describe('게시판 관리', () => {
  it('관리자가 아니면 보지도 고치지도 못한다', async () => {
    expect((await call('GET', '/boards', undefined, false)).statusCode).toBe(403);
    expect((await call('PUT', '/boards/qa/enabled', { enabled: false }, false)).statusCode).toBe(403);
    expect((await call('PUT', '/site-screens/search/enabled', { enabled: false }, false)).statusCode).toBe(403);
    expect(setBoardEnabled).not.toHaveBeenCalled();
    expect(setScreenEnabled).not.toHaveBeenCalled();
  });

  it('그누보드 값을 화면의 값으로 바꾸고 보이는 곳을 알린다', async () => {
    const { data } = AdminBoardsResponse.parse((await call('GET', '/boards')).json());
    expect(data.boards[0]).toMatchObject({
      boTable: 'qa', enabled: false, lastPostAt: '2026-12-30 10:00:00',
      usedIn: ['고객센터 탭', '첫 화면', '상단 메뉴 「고객센터」'],
      settings: { categories: ['견적', '배송'], secret: 'choice', useEditor: false, useEmail: true, downloadPoint: -20 },
    });
    // 폴더에 없는 스킨도 지금 쓰는 값이면 고를 수 있다
    expect(data.skins).toEqual(['theme/customer', 'basic', 'gallery']);
  });

  it('보낸 칸만 그누보드 값으로 바꿔 저장한다', async () => {
    const res = await call('PATCH', '/boards/qa', { subject: '문의 <b>게시판</b>', categories: ['A&B', '배송', '배송'], secret: 'always', useEmail: false, writeLevel: 2 });
    expect(res.statusCode).toBe(200);
    expect(updateBoard).toHaveBeenCalledWith('qa', { subject: '문의 게시판', categoryList: 'A＆B|배송', useSecret: 2, useEmail: 0, writeLevel: 2 });
  });

  it('범위를 벗어난 값 · 없는 그룹 · 비는 이름은 저장하지 않는다', async () => {
    for (const body of [{ uploadSize: 10485761 }, { writeLevel: 0 }, { skin: '../../etc' }, { groupId: 'nope' }, { subject: '<b></b>' }]) {
      expect((await call('PATCH', '/boards/qa', body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await call('PATCH', '/boards/qa;drop', { order: 1 })).statusCode).toBe(400);
    expect(updateBoard).not.toHaveBeenCalled();
  });

  it('없는 게시판은 404', async () => {
    vi.mocked(updateBoard).mockResolvedValue(false);
    vi.mocked(setBoardEnabled).mockResolvedValue(false);
    expect((await call('PATCH', '/boards/none', { order: 1 })).statusCode).toBe(404);
    expect((await call('PUT', '/boards/none/enabled', { enabled: false })).statusCode).toBe(404);
  });

  it('기본 화면은 정해 둔 열쇠만 끄고 켠다', async () => {
    const { data } = SiteScreensResponse.parse((await call('GET', '/site-screens')).json());
    expect(data.filter((screen) => !screen.enabled).map((screen) => screen.key)).toEqual(['shop-list']);
    expect((await call('PUT', '/site-screens/shop-cart/enabled', { enabled: false })).statusCode).toBe(400);
    expect((await call('PUT', '/site-screens/search/enabled', { enabled: false })).statusCode).toBe(200);
    expect(setScreenEnabled).toHaveBeenCalledWith('search', false);
  });

  it('분류 이름에서 그누보드가 못 쓰는 글자를 뺀다', () => {
    expect(categoryListOf([' 견적/제작 ', 'a=b', '<x>', '|', '100%'])).toBe('견적제작|a〓b|x|100');
  });
});

describe('sp-php 와 맞는가', () => {
  const php = readFileSync(new URL('../../../../../samplepcb-web/extend/sp_site_screens.extend.php', import.meta.url), 'utf8');
  it('화면 열쇠가 막는 쪽의 목록과 같다', () => {
    const body = /function sp_site_screen_scripts\(\)[\s\S]*?\n\}/.exec(php)?.[0] ?? '';
    expect([...body.matchAll(/^\s+'([a-z-]+)'\s*=> array\(/gm)].map((match) => match[1])).toEqual([...SITE_SCREEN_KEYS]);
  });
  it('내용 화면은 빈 회사소개만 막는다', () => {
    expect([...php.matchAll(/'bbs\/content\.php[^']*'/g)].map((match) => match[0])).toEqual(["'bbs/content.php?co_id=company'", "'bbs/content.php'"]);
  });
  it('장바구니 · 주문 · 결제는 막지 않는다', () => {
    expect(php).not.toMatch(/'shop\/(?:cart|order|personalpay(?:formupdate|result)|inicis|kcp|lg|nicepay|toss|kakaopay)/);
  });
});
