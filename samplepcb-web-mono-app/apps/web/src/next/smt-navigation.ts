import type { LocationQueryRaw, LocationQueryValue, RouteLocationRaw } from 'vue-router';
import type { SmtPartKind } from '@sp/api-contract';
import { queryString } from '@/next/lib/list-query';
import { NEXT_MASK_ROUTES, NEXT_PCB_ROUTES } from '@/next/pcb-navigation';
import { NEXT_SMARTBOM_ROUTES } from '@/next/smartbom-navigation';

// 관리자 리뉴얼(src/next) SMT 모듈의 라우트 규약 — pcb-navigation.ts 와 같은 문법(docs/SMARTSMT_INTEGRATION.md §4.6).
//
// SmartSMT 가 보낸 견적서를 보는 모듈이다. 처음부터 리뉴얼 셸에만 지었으므로 옛 화면('admin-legacy-smt-*')이 없다 —
// '이전 화면' 버튼이 뜨지 않는다(admin-menu.ts legacyNextRoute). 화면 코드는 이 파일의 NEXT_SMT_ROUTES 로만 부른다.
// 목록 주소 상태(탭·쪽·검색어)는 모듈 공용 next/lib/list-query.ts 를 쓴다.

export const NEXT_SMT_ROUTES = {
  /** 견적관리(§15) — 견적을 검토해 고객에게 보내는 목록. */
  quotes: 'admin-smt-quotes',
  quote: 'admin-smt-quote',
  /** 주문 · 결제 큐 — SMT 의뢰가 담긴 영카트 주문(docs §13). */
  orders: 'admin-smt-orders',
  /** 단계 화면(§13.8) — 발주·EQ · 선적·입고. 탭으로 PCB · 메탈마스크 · 부품 · SMT 를 가른다. */
  pos: 'admin-smt-pos',
  logistics: 'admin-smt-logistics',
  /** 「생산·납품」(§13.9 · §23) — 결제된 의뢰를 할 차례로 가른다. 라우트 이름과 주소는 옛 이름(assembly) 그대로다. */
  assembly: 'admin-smt-assembly',
  /** 클레임 · A/S 큐(§13.14) — 배송한 뒤 접수된 문제. */
  claims: 'admin-smt-claims',
  link: 'admin-smt-link',
} as const;

/** 단계 화면의 단계 → 이름. 주소는 /admin/smt/<단계>. */
export const SMT_TRACK_STAGES = { pos: '발주·EQ', logistics: '선적·입고' } as const;
export type SmtTrackStage = keyof typeof SMT_TRACK_STAGES;

/** 리뉴얼 SMT 화면의 경로 접두. */
export const NEXT_SMT_BASE_PATH = '/admin/smt';

type MaybeQueryValue = LocationQueryValue | LocationQueryValue[] | undefined;

export const isNextSmtRoute = (routeName: string): boolean =>
  Object.values(NEXT_SMT_ROUTES).some((name) => name === routeName);

// 목록 주소 상태는 모듈 공용 — PCB 화면과 같은 이름으로 다시 내보낸다.
export { queryPage, queryString, queryTab, replaceListQuery as replaceSmtListQuery } from '@/next/lib/list-query';

/** 상세에서 바로 내려갈 자리(§17) — 주소의 #eq(고객 확인 요청) · #claims(클레임·A/S). 둘 다 화면 아래쪽에 있다. */
export type SmtQuoteSection = 'eq' | 'claims';
const SMT_QUOTE_SECTIONS: readonly SmtQuoteSection[] = ['eq', 'claims'];
export const smtQuoteSectionOf = (hash: string): SmtQuoteSection | null =>
  SMT_QUOTE_SECTIONS.find((section) => hash === `#${section}`) ?? null;

/**
 * 상세의 보기(§21 · §22 · §23) — quote 견적(검토 · 확정) · po 발주·EQ · logistics 선적·입고 · production 생산·납품. 뒤의 셋은 결제된 의뢰에만 있다.
 * 주소의 view 가 먼저고, 없으면 떠나온 곳이 정한다: 「발주·EQ」에서 들어왔으면 po, 「선적·입고」면 logistics, 「생산·납품」이면 production. 탭을 누르면 view 가 주소에 남아
 * Case 로 건너갔다 돌아와도 보던 탭이다. 결제 전이면 견적만 있다 — 화면이 견적을 보인다.
 */
const SMT_QUOTE_VIEWS = ['quote', 'po', 'logistics', 'production'] as const;
export type SmtQuoteView = (typeof SMT_QUOTE_VIEWS)[number];
/** 단계 화면 → 그 화면에서 들어왔을 때의 보기. */
const VIEW_OF_PATH: Readonly<Record<string, SmtQuoteView>> = {
  [`${NEXT_SMT_BASE_PATH}/pos`]: 'po',
  [`${NEXT_SMT_BASE_PATH}/logistics`]: 'logistics',
  [`${NEXT_SMT_BASE_PATH}/assembly`]: 'production',
};
export const smtQuoteViewOf = (query: { view?: MaybeQueryValue; returnTo?: MaybeQueryValue }): SmtQuoteView => {
  const view = SMT_QUOTE_VIEWS.find((entry) => entry === queryString(query.view));
  if (view !== undefined) return view;
  const from = safeSmtReturnTo(query.returnTo);
  return from === null ? 'quote' : (VIEW_OF_PATH[pathOf(from)] ?? 'quote');
};

/** 상세가 점검용 구획(요율 · 제어값 · 원문)을 보이는가 — 주소의 ?debug=1(§17). */
export const isSmtDebugQuery = (value: MaybeQueryValue): boolean => queryString(value) === '1';

/**
 * 견적 상세로 가는 위치. id 는 sp_smt_quote 의 행 번호(견적 번호 quote_id 가 아니다).
 * returnTo 는 떠나온 목록 주소(검색·탭·쪽 포함) — 상세의 '견적관리로'가 그 자리로 돌아간다.
 */
export const smtQuoteTo = (
  id: number,
  returnTo?: string | null,
  options: { section?: SmtQuoteSection; debug?: boolean; view?: SmtQuoteView } = {},
): RouteLocationRaw => {
  const query: LocationQueryRaw = returnTo === undefined || returnTo === null ? {} : { returnTo };
  if (options.debug === true) query.debug = '1';
  if (options.view !== undefined) query.view = options.view;
  return {
    name: NEXT_SMT_ROUTES.quote,
    params: { id: String(id) },
    query,
    ...(options.section === undefined ? {} : { hash: `#${options.section}` }),
  };
};

/**
 * 견적관리 목록 — 검색어(주문 번호 등)를 실어 연다. 수신 기록의 주문 번호 링크가 쓴다.
 * 보낸 견적도 찾아야 하므로 전체 탭으로 연다(그냥 열면 견적 보내기 전이 먼저다).
 */
export const smtQuotesSearchTo = (q: string): RouteLocationRaw => ({ name: NEXT_SMT_ROUTES.quotes, query: { tab: 'all', q } });

/** 상세가 돌아갈 수 있는 목록 — 견적관리 · 주문·결제 · 발주·EQ · 선적·입고 · 생산·납품 · 클레임·A/S. */
const SMT_RETURN_PATHS: readonly string[] = [
  `${NEXT_SMT_BASE_PATH}/quotes`,
  `${NEXT_SMT_BASE_PATH}/orders`,
  `${NEXT_SMT_BASE_PATH}/pos`,
  `${NEXT_SMT_BASE_PATH}/logistics`,
  `${NEXT_SMT_BASE_PATH}/assembly`,
  `${NEXT_SMT_BASE_PATH}/claims`,
];

// 같은 건이 SMT 메뉴와 PCB · 메탈마스크 · 스마트 BOM 메뉴 양쪽에 보인다(§13.8) — 표지 · 안내를 눌러 모듈을 건너갔다가 돌아온다.
/** 다른 모듈의 목록 · Case 에서 SMT 의뢰로 건너왔을 때 돌아갈 수 있는 경로 접두(같은 관리자 앱 안). */
const CROSS_RETURN_PREFIXES: readonly { prefix: string; label: string }[] = [
  { prefix: '/admin/pcb/', label: 'PCB 로 돌아가기' },
  { prefix: '/admin/metalmask/', label: '메탈마스크로 돌아가기' },
  { prefix: '/admin/smartbom/', label: '스마트 BOM 으로 돌아가기' },
];
const pathOf = (target: string): string => target.split('?', 1)[0] ?? '';

/** returnTo 는 우리 목록 경로만 받는다(열린 리다이렉트 방지) — safePcbReturnTo 와 같은 생각. */
export const safeSmtReturnTo = (value: MaybeQueryValue): string | null => {
  const target = queryString(value);
  const path = pathOf(target);
  return SMT_RETURN_PATHS.includes(path) || CROSS_RETURN_PREFIXES.some((entry) => path.startsWith(entry.prefix)) ? target : null;
};

/** 상세의 '돌아가기' 글 — 떠나온 자리를 말한다. */
export const smtReturnLabel = (target: string | null): string => {
  if (target === null) return '견적관리로';
  const path = pathOf(target);
  const cross = CROSS_RETURN_PREFIXES.find((entry) => path.startsWith(entry.prefix));
  if (cross !== undefined) return cross.label;
  if (path === `${NEXT_SMT_BASE_PATH}/pos`) return '발주·EQ로';
  if (path === `${NEXT_SMT_BASE_PATH}/logistics`) return '선적·입고로';
  if (path === `${NEXT_SMT_BASE_PATH}/assembly`) return '생산·납품으로';
  if (path === `${NEXT_SMT_BASE_PATH}/claims`) return '클레임·A/S로';
  return path === `${NEXT_SMT_BASE_PATH}/orders` ? '주문·결제로' : '견적관리로';
};

/** SMT 화면에서 다른 모듈의 Case 로 건너갈 때 붙이는 주소 상태 — 그 Case 의 '돌아가기'가 지금 자리로 온다. */
export const smtCrossQuery = (currentFullPath: string): LocationQueryRaw => ({ from: 'smt', returnTo: currentFullPath });

const TRACK_CASE_ROUTES: Readonly<Record<SmtPartKind, string>> = {
  pcb: NEXT_PCB_ROUTES.case,
  stencil: NEXT_MASK_ROUTES.case,
  parts: NEXT_SMARTBOM_ROUTES.case,
};

/** 트랙의 Case 로 건너가는 위치 — PCB 는 PCB Case, 메탈마스크는 메탈마스크 Case, 부품은 스마트 BOM Case. */
export const smtTrackCaseTo = (kind: SmtPartKind, refId: number, currentFullPath: string): RouteLocationRaw => ({
  name: TRACK_CASE_ROUTES[kind],
  params: { id: String(refId) },
  query: smtCrossQuery(currentFullPath),
});

/** 다른 모듈의 Case 가 받는 returnTo — SMT 화면 경로만 받는다(열린 리다이렉트 방지). */
export const safeSmtCrossReturnTo = (value: MaybeQueryValue): string | null => {
  const target = queryString(value);
  return pathOf(target).startsWith(`${NEXT_SMT_BASE_PATH}/`) ? target : null;
};

/** 다른 모듈의 Case 가 보이는 '돌아가기' 이름 — 의뢰 상세 · 견적관리 목록(§15) · 단계 화면(§20) · 그 밖의 SMT 화면. */
export const smtCrossReturnLabel = (target: string): string => {
  const path = pathOf(target);
  if (path.startsWith(`${NEXT_SMT_BASE_PATH}/quotes/`)) return 'SMT 의뢰';
  if (path === `${NEXT_SMT_BASE_PATH}/pos`) return `SMT ${SMT_TRACK_STAGES.pos}`;
  if (path === `${NEXT_SMT_BASE_PATH}/logistics`) return `SMT ${SMT_TRACK_STAGES.logistics}`;
  return path === `${NEXT_SMT_BASE_PATH}/quotes` ? 'SMT 견적관리' : 'SMT 메뉴';
};

/** 떠나온 목록이 주문 · 결제인가 — 상세의 '돌아가기' 글을 가른다. */
export const isSmtOrdersReturn = (target: string | null): boolean =>
  target !== null && target.split('?', 1)[0] === `${NEXT_SMT_BASE_PATH}/orders`;
