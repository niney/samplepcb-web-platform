import { z } from 'zod';

// ── 게시판 관리 계약 (/app/admin/boards) ────────────────────────────────────
// 게시판 설정의 정본은 그누보드 g5_board 다(영카트 관리자 /adm 과 같은 줄을 고친다). 여기서는 실제로 쓰는 것만 다룬다.
// 「사용 안 함」은 g5_* 가 아니라 sp_config 의 `site.off.*` 한 줄로 적고, sp-php 의 extend/sp_site_screens.extend.php 가 읽어 막는다.
// 게시판 만들기 · 복사 · 삭제는 영카트 관리자에 둔다(사용자 결정 2027-01-02).

/** 그누보드 권한 등급. 1 = 누구나(비회원) · 2 = 회원 · 10 = 관리자. */
export const BoardLevel = z.number().int().min(1).max(10);

/** 첨부 하나의 상한 — 서버 PHP 가 받는 크기(samplepcb-web/bbs/.user.ini 의 upload_max_filesize)와 같다. 더 크게 적어도 올라가지 않는다. */
export const BOARD_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

const Point = z.number().int().min(-100_000).max(100_000);

/** 고칠 수 있는 설정. */
export const BoardSettings = z.object({
  subject: z.string().trim().min(1).max(100),
  groupId: z.string().regex(/^[A-Za-z0-9_]{1,10}$/),
  order: z.number().int().min(-9999).max(9999),
  useCategory: z.boolean(),
  categories: z.array(z.string().trim().min(1).max(50)).max(50),

  listLevel: BoardLevel,
  readLevel: BoardLevel,
  writeLevel: BoardLevel,
  replyLevel: BoardLevel,
  commentLevel: BoardLevel,
  uploadLevel: BoardLevel,
  downloadLevel: BoardLevel,

  secret: z.enum(['off', 'choice', 'always']), // bo_use_secret 0 · 1 · 2
  useEditor: z.boolean(),
  useEmail: z.boolean(),
  uploadCount: z.number().int().min(0).max(10),
  uploadSize: z.number().int().min(0).max(BOARD_UPLOAD_MAX_BYTES), // 바이트

  skin: z.string().regex(/^(theme\/)?[A-Za-z0-9_-]{1,60}$/),
  pageRows: z.number().int().min(1).max(200),

  readPoint: Point,
  writePoint: Point,
  commentPoint: Point,
  downloadPoint: Point,
});
export type BoardSettingsType = z.infer<typeof BoardSettings>;

/** 저장된 값은 위 범위를 벗어나 있을 수 있어(영카트에서 고친 값) 응답은 느슨하게 둔다. */
export const AdminBoard = z.object({
  boTable: z.string(),
  enabled: z.boolean(),
  writeCount: z.number().int(), // 답글을 포함한 글 수(댓글 제외)
  lastPostAt: z.string(), // 'YYYY-MM-DD HH:mm:ss', 글이 없으면 ''
  usedIn: z.array(z.string()), // 이 게시판을 보여 주는 곳(고객센터 탭 · 첫 화면 · 상단 메뉴)
  settings: z.object({
    subject: z.string(),
    groupId: z.string(),
    order: z.number().int(),
    useCategory: z.boolean(),
    categories: z.array(z.string()),
    listLevel: z.number().int(),
    readLevel: z.number().int(),
    writeLevel: z.number().int(),
    replyLevel: z.number().int(),
    commentLevel: z.number().int(),
    uploadLevel: z.number().int(),
    downloadLevel: z.number().int(),
    secret: z.enum(['off', 'choice', 'always']),
    useEditor: z.boolean(),
    useEmail: z.boolean(),
    uploadCount: z.number().int(),
    uploadSize: z.number().int(),
    skin: z.string(),
    pageRows: z.number().int(),
    readPoint: z.number().int(),
    writePoint: z.number().int(),
    commentPoint: z.number().int(),
    downloadPoint: z.number().int(),
  }),
});
export type AdminBoardType = z.infer<typeof AdminBoard>;

export const AdminBoardsResponse = z.object({
  result: z.literal(true),
  data: z.object({
    boards: z.array(AdminBoard),
    groups: z.array(z.object({ id: z.string(), name: z.string() })),
    skins: z.array(z.string()),
  }),
});
export type AdminBoardsResponseType = z.infer<typeof AdminBoardsResponse>;

/** 바꾼 칸만 보낸다 — 그 사이 영카트 관리자에서 고친 다른 칸을 덮지 않는다. */
export const AdminBoardUpdate = BoardSettings.partial();
export type AdminBoardUpdateType = z.infer<typeof AdminBoardUpdate>;

export const ScreenEnabledUpdate = z.object({ enabled: z.boolean() });
export type ScreenEnabledUpdateType = z.infer<typeof ScreenEnabledUpdate>;

// ── 게시판이 아닌 그누보드 · 영카트 기본 화면 ───────────────────────────────
// 어느 PHP 파일이 어느 화면인지는 sp-php 쪽(sp_site_screen_scripts)이 안다. key 를 더하거나 빼면 두 곳을 같이 고친다(시험이 대조한다).
export const SITE_SCREEN_KEYS = [
  'board-group', 'new-posts', 'search', 'faq', 'company-page',
  'memo', 'scrap', 'member-mail',
  'shop-home', 'shop-list', 'shop-search', 'shop-item', 'shop-qa', 'shop-review', 'personal-pay', 'coupon-zone', 'shop-event', 'wishlist',
] as const;
export const SiteScreenKey = z.enum(SITE_SCREEN_KEYS);
export type SiteScreenKeyType = z.infer<typeof SiteScreenKey>;

export interface SiteScreenInfo {
  group: '게시판' | '회원' | '쇼핑몰';
  name: string;
  path: string;
  /** 무엇을 보여 주는 화면인지, 끄면 무엇이 달라지는지. */
  note: string;
}
export const SITE_SCREENS: Record<SiteScreenKeyType, SiteScreenInfo> = {
  'board-group': { group: '게시판', name: '게시판 모음', path: '/bbs/group.php?gr_id=community', note: '그룹의 게시판마다 최신글을 모아 보여 줍니다. 작성자 이름과 아이디가 가려지지 않습니다.' },
  'new-posts': { group: '게시판', name: '새글', path: '/bbs/new.php', note: '모든 게시판의 새 글 목록입니다.' },
  search: { group: '게시판', name: '전체검색', path: '/bbs/search.php', note: '모든 게시판의 글을 찾습니다. 고객센터 안의 찾기와는 다릅니다.' },
  faq: { group: '게시판', name: '그누보드 FAQ', path: '/bbs/faq.php', note: '그누보드 기본 FAQ입니다. 고객센터의 FAQ와는 다릅니다.' },
  'company-page': { group: '게시판', name: '빈 회사소개', path: '/bbs/content.php?co_id=company', note: '그누보드가 만들어 둔 빈 안내 화면입니다. 실제 회사소개(/about)와는 다릅니다.' },
  memo: { group: '회원', name: '쪽지', path: '/bbs/memo.php', note: '회원끼리 쪽지를 주고받습니다.' },
  scrap: { group: '회원', name: '스크랩', path: '/bbs/scrap.php', note: '회원이 담아 둔 게시글 목록입니다.' },
  'member-mail': { group: '회원', name: '자기소개 · 회원에게 메일', path: '/bbs/profile.php?mb_id=admin', note: '쪽지에서 이름을 누르면 나오는 창입니다. 정보공개를 켠 회원끼리만 보입니다.' },
  'shop-home': { group: '쇼핑몰', name: '쇼핑몰 첫 화면', path: '/shop/', note: '끄면 안내 화면 대신 사이트 첫 화면으로 보냅니다.' },
  'shop-list': { group: '쇼핑몰', name: '상품 목록', path: '/shop/list.php?ca_id=10', note: '분류별 · 유형별 상품 목록입니다. 끄면 장바구니의 「쇼핑 계속하기」는 첫 화면으로 갑니다.' },
  'shop-search': { group: '쇼핑몰', name: '상품 검색', path: '/shop/search.php', note: '상품을 이름과 가격으로 찾습니다.' },
  'shop-item': { group: '쇼핑몰', name: '상품 상세', path: '/shop/item.php?it_id=sp-pcb-std', note: '끄면 안내 화면 대신 주문내역으로 보냅니다(주문 메일의 상품 이름이 이 화면으로 갑니다). 장바구니 · 주문내역의 상품 이름에서는 링크가 빠지고, 주문과 결제는 그대로 됩니다.' },
  'shop-qa': { group: '쇼핑몰', name: '상품문의', path: '/shop/itemqalist.php', note: '상품마다 남긴 문의입니다. 1:1 문의와는 다릅니다.' },
  'shop-review': { group: '쇼핑몰', name: '상품 사용후기', path: '/shop/itemuselist.php', note: '상품마다 남긴 후기입니다. 고객센터의 사용 후기와는 다릅니다.' },
  'personal-pay': { group: '쇼핑몰', name: '개인결제', path: '/shop/personalpay.php', note: '관리자가 만든 개인결제 목록입니다.' },
  'coupon-zone': { group: '쇼핑몰', name: '쿠폰존', path: '/shop/couponzone.php', note: '쿠폰을 내려받는 화면입니다. 마이페이지의 쿠폰과는 다릅니다.' },
  'shop-event': { group: '쇼핑몰', name: '이벤트', path: '/shop/event.php', note: '이벤트로 묶은 상품 목록입니다.' },
  wishlist: { group: '쇼핑몰', name: '위시리스트', path: '/shop/wishlist.php', note: '회원이 담아 둔 상품 목록입니다. 메뉴에서는 이미 뺐고 주소로만 열립니다.' },
};

export const SiteScreensResponse = z.object({
  result: z.literal(true),
  data: z.array(z.object({ key: SiteScreenKey, enabled: z.boolean() })),
});
export type SiteScreensResponseType = z.infer<typeof SiteScreensResponse>;

export const BoardsOkResponse = z.object({ result: z.literal(true) });
export type BoardsOkResponseType = z.infer<typeof BoardsOkResponse>;
