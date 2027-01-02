import { promises as fs } from 'node:fs';
import path from 'node:path';

// 게시판 관리가 읽고 지우는 sp-php 의 파일. 자리는 G5_DATA_PATH(samplepcb-web/data)에서 잡는다(lib/banner-image.ts 와 같다).
// 읽지 못해도 관리 화면은 열려야 하므로 없는 것으로 친다.

const dirs = async (dir: string): Promise<string[]> => {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
};

/** 고를 수 있는 게시판 스킨 — 테마의 것은 그누보드처럼 `theme/이름`. */
export async function listBoardSkins(theme: string): Promise<string[]> {
  const data = process.env.G5_DATA_PATH;
  if (data === undefined || data === '') return [];
  const root = path.dirname(path.resolve(data));
  const [ofTheme, ofCore] = await Promise.all([
    /^[A-Za-z0-9_-]+$/.test(theme) ? dirs(path.join(root, 'theme', theme, 'skin', 'board')) : [],
    dirs(path.join(root, 'skin', 'board')),
  ]);
  return [...ofTheme.map((name) => `theme/${name}`), ...ofCore];
}

/** 첫 화면의 최신글 사본을 지운다(그누보드 delete_cache_latest 와 같은 일). 사본은 1시간 살아 있어 지우지 않으면 옛 설정으로 보인다. */
export async function clearLatestCache(boTable: string): Promise<void> {
  const data = process.env.G5_DATA_PATH;
  if (data === undefined || data === '') return;
  const dir = path.join(data, 'cache');
  try {
    const names = (await fs.readdir(dir)).filter((name) => name.startsWith(`latest-${boTable}-`));
    await Promise.all(names.map((name) => fs.rm(path.join(dir, name), { force: true })));
  } catch {
    // 사본은 한 시간 안에 저절로 바뀐다
  }
}
