import type { SiteScreenKeyType } from '@sp/api-contract';
import { prisma } from './prisma';
import { g5ConnOfTx, getBoardSearchable, setBoardSearchable } from './g5-db';

// 「사용 안 함」 기록 — sp_config 한 줄이 꺼 둔 화면 하나다(줄이 없으면 켜진 것).
//   site.off.board.{bo_table} = {"searchable":true|false}   끄기 전의 전체검색 설정(다시 켤 때 돌려놓는다)
//   site.off.screen.{SiteScreenKey} = {}
// 읽어서 막는 쪽은 samplepcb-web/extend/sp_site_screens.extend.php. 열쇠의 모양을 바꾸면 두 곳을 같이 고친다.
const BOARD_PREFIX = 'site.off.board.';
const SCREEN_PREFIX = 'site.off.screen.';

const offKeys = async (prefix: string): Promise<Set<string>> => {
  const rows = await prisma.spConfig.findMany({ where: { key: { startsWith: prefix } }, select: { key: true } });
  return new Set(rows.map((row) => row.key.slice(prefix.length)));
};
export const offBoards = (): Promise<Set<string>> => offKeys(BOARD_PREFIX);
export const offScreens = (): Promise<Set<string>> => offKeys(SCREEN_PREFIX);

const wasSearchable = (value: string): boolean => {
  try {
    return (JSON.parse(value) as { searchable?: unknown }).searchable === true;
  } catch {
    return false;
  }
};

/** 게시판을 켜거나 끈다. 이미 그 상태면 아무것도 바꾸지 않는다. 그런 게시판이 없으면 false. */
export async function setBoardEnabled(boTable: string, enabled: boolean): Promise<boolean> {
  const key = BOARD_PREFIX + boTable;
  return prisma.$transaction(async (tx) => {
    const g5 = g5ConnOfTx(tx);
    const searchable = await getBoardSearchable(g5, boTable);
    if (searchable === null) return false;
    const off = await tx.spConfig.findUnique({ where: { key } });
    if (enabled && off !== null) {
      if (wasSearchable(off.value)) await setBoardSearchable(g5, boTable, true);
      await tx.spConfig.delete({ where: { key } });
    } else if (!enabled && off === null) {
      await tx.spConfig.create({ data: { key, value: JSON.stringify({ searchable }) } });
      if (searchable) await setBoardSearchable(g5, boTable, false);
    }
    return true;
  });
}

export async function setScreenEnabled(screen: SiteScreenKeyType, enabled: boolean): Promise<void> {
  const key = SCREEN_PREFIX + screen;
  if (enabled) await prisma.spConfig.deleteMany({ where: { key } });
  else await prisma.spConfig.upsert({ where: { key }, create: { key, value: '{}' }, update: {} });
}
