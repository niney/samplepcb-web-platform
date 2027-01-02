import type { Component } from 'vue';
import type { LocationQuery, LocationQueryRaw, RouteLocationRaw, RouteParamsRawGeneric } from 'vue-router';
import {
  ClipboardList,
  Cpu,
  CreditCard,
  FilePenLine,
  FileText,
  FileUp,
  FolderKanban,
  Globe,
  Handshake,
  Images,
  Inbox,
  LayoutDashboard,
  LifeBuoy,
  List,
  Mail,
  MessageSquareQuote,
  MessagesSquare,
  PackageCheck,
  PlugZap,
  ReceiptText,
  Settings,
  ShoppingBag,
  Trash2,
  Truck,
  Users,
  Warehouse,
} from '@lucide/vue';
import { adminModules, isMaskAdminRoute, isSmtAdminRoute, type AdminModuleKey } from '@/admin/menu';
import pcbCasesIcon from '@/assets/admin/menu/cases.svg';
import pcbClaimsIcon from '@/assets/admin/menu/claims.svg';
import confirmsIcon from '@/assets/admin/menu/confirms.svg';
import pcbOrdersIcon from '@/assets/admin/menu/orders.svg';
import poCartIcon from '@/assets/admin/menu/po-cart.svg';
import pcbPosIcon from '@/assets/admin/menu/pos.svg';
import pcbRemittancesIcon from '@/assets/admin/menu/remittances.svg';
import pcbRfqsIcon from '@/assets/admin/menu/rfqs.svg';
import pcbShipmentsIcon from '@/assets/admin/menu/shipments.svg';
import { maskIcon } from '@/next/components/app/mask-icon';
import { isNextCoreRoute, LEGACY_CORE_QUOTES_ROUTE, legacyCoreRouteName, NEXT_CORE_ROUTES } from '@/next/core-navigation';
import {
  isNextDevelopQueueRoute,
  legacyDevelopRouteName,
  NEXT_DEVELOP_ROUTES,
} from '@/next/develop-navigation';
import {
  isNextMaskRoute,
  MASK_ADMIN_SECTIONS,
  NEXT_MASK_ROUTES,
  NEXT_PCB_BASE_PATH,
  NEXT_PCB_ROUTES,
  PCB_ADMIN_SECTIONS,
  pcbAdminSectionTo,
  type PcbAdminMemory,
} from '@/next/pcb-navigation';
import { legacySmartbomRouteName, NEXT_SMARTBOM_ROUTES, smartbomSectionOf } from '@/next/smartbom-navigation';
import { isNextSmtRoute, NEXT_SMT_ROUTES, smtQuoteViewOf } from '@/next/smt-navigation';

// 리뉴얼 셸(AdminNextLayout)의 모듈·메뉴 정의 — 옛 admin/menu.ts 의 짝. 모듈을 하나 더 리뉴얼할 때는
// 여기 nextModules 에 항목을 더하고 배지 훅(useNextMenuBadges)에 합산식을 옮기면 사이드바·스위처·
// '이전 화면'이 그대로 따라온다. 메뉴 순서·라벨(i18n 키)·배지 식별자는 옛 메뉴와 같게 둔다.
// SMT · 메탈마스크는 리뉴얼 셸에서 처음 지은 모듈이라 옛 화면이 없다(legacyNextRoute 가 null — '이전 화면' 버튼 없음).

export type NextModuleKey = Extract<AdminModuleKey, 'core' | 'pcb' | 'metalmask' | 'smartbom' | 'smt' | 'develop'>;

export type NextMenuBadge =
  | 'rfqCount'
  | 'developReplyOverdue'
  | 'developReceived'
  | 'developAccepted'
  | 'developDocsAwaiting'
  | 'developDelivered'
  | 'developInquiries'
  | 'pcbRfqPending'
  | 'pcbOrdersAwaiting'
  | 'pcbPosPending'
  | 'pcbRemittancePending'
  | 'pcbShipmentPending'
  | 'pcbClaimsPending'
  | 'maskRfqs'
  | 'maskPos'
  | 'maskRemittances'
  | 'maskShipments'
  | 'bomQuotesRequested'
  | 'bomOrdersAwaiting'
  | 'bomPosAwaiting'
  | 'bomConfirmsNeedsAction'
  | 'bomShipmentPending'
  | 'bomClaimsPending'
  | 'smtQuotes'
  | 'smtOrdersAwaiting'
  | 'smtPos'
  | 'smtLogistics'
  | 'smtAssembly'
  | 'smtClaimsPending';

/** 메뉴 링크를 만들 때 필요한 셸 상태 — PCB 는 마지막 본 탭을 기억한다. */
export interface NextMenuContext {
  pcbMemory: PcbAdminMemory;
}

export interface NextMenuItem {
  key: string;
  /** 이 메뉴가 가리키는 라우트 이름(활성 판정 기준). */
  routeName: string;
  labelKey: string;
  icon: Component;
  to: (ctx: NextMenuContext) => RouteLocationRaw;
  badge?: NextMenuBadge;
  /** 상세 등 형제 라우트에서도 이 메뉴를 활성 표시할 라우트 이름. */
  activeRouteNames?: readonly string[];
  /** 사용 빈도가 낮은 메뉴는 사이드바 아래쪽에 둔다. */
  placement?: 'bottom';
  /** 리뉴얼하지 않은 옛 화면으로 가는 메뉴(통합 견적관리) — 사이드바가 '이전 화면' 표지를 붙인다. */
  legacy?: true;
}

export interface NextModule {
  key: NextModuleKey;
  labelKey: string;
  items: readonly NextMenuItem[];
}

const pcbItem = (
  section: (typeof PCB_ADMIN_SECTIONS)[number],
  labelKey: string,
  icon: Component,
  extra: Pick<NextMenuItem, 'badge' | 'activeRouteNames'> = {},
): NextMenuItem => ({
  key: `pcb-${section}`,
  routeName: NEXT_PCB_ROUTES[section],
  labelKey,
  icon,
  to: (ctx) => pcbAdminSectionTo(ctx.pcbMemory, section),
  ...extra,
});

const smartbomItem = (
  key: keyof typeof NEXT_SMARTBOM_ROUTES,
  labelKey: string,
  icon: Component,
  extra: Pick<NextMenuItem, 'badge' | 'activeRouteNames' | 'placement'> = {},
): NextMenuItem => ({
  key: `smartbom-${key}`,
  routeName: NEXT_SMARTBOM_ROUTES[key],
  labelKey,
  icon,
  to: () => ({ name: NEXT_SMARTBOM_ROUTES[key] }),
  ...extra,
});

const coreItem = (
  key: keyof typeof NEXT_CORE_ROUTES,
  labelKey: string,
  icon: Component,
): NextMenuItem => ({
  key: `core-${key}`,
  routeName: NEXT_CORE_ROUTES[key],
  labelKey,
  icon,
  to: () => ({ name: NEXT_CORE_ROUTES[key] }),
});

const coreModule: NextModule = {
  key: 'core',
  labelKey: 'admin.modules.core',
  // 옛 통합 메뉴와 같은 순서. 견적관리는 리뉴얼하지 않아 옛 화면으로 간다(배지는 그대로).
  items: [
    coreItem('dashboard', 'admin.menu.dashboard', LayoutDashboard),
    {
      key: 'core-quotes',
      routeName: LEGACY_CORE_QUOTES_ROUTE,
      labelKey: 'admin.menu.quotes',
      icon: MessageSquareQuote,
      to: () => ({ name: LEGACY_CORE_QUOTES_ROUTE }),
      badge: 'rfqCount',
      legacy: true,
    },
    coreItem('orders', 'admin.menu.orders', ShoppingBag),
    coreItem('members', 'admin.menu.members', Users),
    coreItem('partners', 'admin.menu.partners', Handshake),
    coreItem('partnerParts', 'admin.menu.partnerParts', Warehouse),
    coreItem('parts', 'admin.menu.parts', Cpu),
    coreItem('slides', 'admin.menu.slides', Images),
    coreItem('boards', 'admin.menu.boards', MessagesSquare),
    coreItem('seo', 'admin.menu.seo', Globe),
    coreItem('mailLogs', 'admin.menu.mailLogs', Mail),
    coreItem('deleteAudits', 'admin.menu.deleteAudits', Trash2),
    coreItem('settings', 'admin.menu.settings', Settings),
  ],
};

const pcbModule: NextModule = {
  key: 'pcb',
  labelKey: 'admin.modules.pcb',
  // 흐름 순서: 진행현황 → 견적요청 → 주문·결제 → 발주·EQ → 송금 → 선적·배송 → A/S.
  // 아이콘은 피그마 Samplepcb_Admin 「02-1 PCB_진행현황」 사이드바의 것(assets/admin/menu). 시안의 '대시보드'는 화면이 생기면 더한다.
  items: [
    pcbItem('cases', 'admin.menu.pcbCases', maskIcon(pcbCasesIcon), { activeRouteNames: [NEXT_PCB_ROUTES.case] }),
    pcbItem('rfqs', 'admin.menu.pcbRfqs', maskIcon(pcbRfqsIcon), { badge: 'pcbRfqPending' }),
    pcbItem('orders', 'admin.menu.pcbOrders', maskIcon(pcbOrdersIcon), { badge: 'pcbOrdersAwaiting' }),
    pcbItem('pos', 'admin.menu.pcbPos', maskIcon(pcbPosIcon), { badge: 'pcbPosPending' }),
    pcbItem('remittances', 'admin.menu.pcbRemittances', maskIcon(pcbRemittancesIcon), { badge: 'pcbRemittancePending' }),
    pcbItem('shipments', 'admin.menu.pcbShipments', maskIcon(pcbShipmentsIcon), { badge: 'pcbShipmentPending' }),
    pcbItem('claims', 'admin.menu.pcbClaims', maskIcon(pcbClaimsIcon), { badge: 'pcbClaimsPending' }),
  ],
};

const maskItem = (
  section: (typeof MASK_ADMIN_SECTIONS)[number],
  labelKey: string,
  icon: Component,
  extra: Pick<NextMenuItem, 'badge' | 'activeRouteNames'> = {},
): NextMenuItem => ({
  key: `mask-${section}`,
  routeName: NEXT_MASK_ROUTES[section],
  labelKey,
  icon,
  to: () => ({ name: NEXT_MASK_ROUTES[section] }),
  ...extra,
});

// 메탈마스크(docs/SMARTSMT_INTEGRATION.md §19) — SMT 의뢰에서 들어온 메탈마스크. 흐름 · 화면은 PCB 와 같고(같은 화면을 걸러 쓴다),
// 주문·결제 · 고객 배송 · 클레임은 SMT 메뉴에서 한다. 그래서 그 두 메뉴가 없고 선적은 '선적·입고'에서 끝난다.
const maskModule: NextModule = {
  key: 'metalmask',
  labelKey: 'admin.modules.metalmask',
  items: [
    maskItem('cases', 'admin.menu.maskCases', maskIcon(pcbCasesIcon), { activeRouteNames: [NEXT_MASK_ROUTES.case] }),
    maskItem('rfqs', 'admin.menu.maskRfqs', maskIcon(pcbRfqsIcon), { badge: 'maskRfqs' }),
    maskItem('pos', 'admin.menu.maskPos', maskIcon(pcbPosIcon), { badge: 'maskPos' }),
    maskItem('remittances', 'admin.menu.maskRemittances', maskIcon(pcbRemittancesIcon), { badge: 'maskRemittances' }),
    maskItem('shipments', 'admin.menu.maskShipments', maskIcon(pcbShipmentsIcon), { badge: 'maskShipments' }),
  ],
};

const smartbomModule: NextModule = {
  key: 'smartbom',
  labelKey: 'admin.modules.smartbom',
  // 진행현황(총괄 조감) → 견적관리 → 주문·결제 → 발주 → 부품 확인 → 선적·배송 → 클레임, 아래에 BOM 업로드.
  // 아이콘은 피그마 Samplepcb_Admin 「02-1 BOM_진행현황」 사이드바의 것 — PCB 와 같은 그림은 같은 파일을 쓰고, 발주(카트) ·
  // 부품 확인(체크 문서)만 BOM 것. BOM 업로드는 시안에 없어 그대로 둔다(2026-12-10 사용자 결정). '대시보드'는 화면이 생기면 더한다.
  items: [
    smartbomItem('cases', 'admin.menu.smartbomCases', maskIcon(pcbCasesIcon), {
      activeRouteNames: [NEXT_SMARTBOM_ROUTES.case],
    }),
    smartbomItem('quotes', 'admin.menu.smartbomQuotes', maskIcon(pcbRfqsIcon), { badge: 'bomQuotesRequested' }),
    smartbomItem('orders', 'admin.menu.smartbomOrders', maskIcon(pcbOrdersIcon), { badge: 'bomOrdersAwaiting' }),
    smartbomItem('pos', 'admin.menu.smartbomPos', maskIcon(poCartIcon), { badge: 'bomPosAwaiting' }),
    smartbomItem('confirms', 'admin.menu.smartbomConfirms', maskIcon(confirmsIcon), { badge: 'bomConfirmsNeedsAction' }),
    smartbomItem('logistics', 'admin.menu.smartbomLogistics', maskIcon(pcbShipmentsIcon), {
      badge: 'bomShipmentPending',
      activeRouteNames: [NEXT_SMARTBOM_ROUTES.package],
    }),
    smartbomItem('claims', 'admin.menu.smartbomClaims', maskIcon(pcbClaimsIcon), { badge: 'bomClaimsPending' }),
    smartbomItem('bom', 'admin.menu.bom', FileUp, {
      placement: 'bottom',
      activeRouteNames: [NEXT_SMARTBOM_ROUTES.bomQuote],
    }),
  ],
};

// SmartSMT(docs/SMARTSMT_INTEGRATION.md §4.6 · §13) — 견적관리(목록·상세) → 주문·결제 → 발주·EQ → 선적·입고 → 생산·납품 → 클레임, 아래에 연동 상태.
// 배지는 메뉴마다 「지금 관리자 차례」(§13.20) — 단계 화면(발주·EQ · 선적·입고)은 「전체」 탭의 할 일(의뢰 수, §20 · §22), 견적관리는 견적 보내기 전. 연동 상태는 배지가 없다.
// 발주·EQ · 선적·입고는 탭으로 PCB · 메탈마스크 · 부품 · SMT 를 가르는 단계 화면이다(§13.8) — 그 트랙의 목록을 SMT 의뢰의 파트만으로 띄운다.
const smtModule: NextModule = {
  key: 'smt',
  labelKey: 'admin.modules.smt',
  items: [
    {
      key: 'smt-quotes',
      routeName: NEXT_SMT_ROUTES.quotes,
      labelKey: 'admin.menu.smtQuotes',
      icon: ReceiptText,
      to: () => ({ name: NEXT_SMT_ROUTES.quotes }),
      badge: 'smtQuotes',
      activeRouteNames: [NEXT_SMT_ROUTES.quote],
    },
    {
      key: 'smt-orders',
      routeName: NEXT_SMT_ROUTES.orders,
      labelKey: 'admin.menu.smtOrders',
      icon: CreditCard,
      to: () => ({ name: NEXT_SMT_ROUTES.orders }),
      badge: 'smtOrdersAwaiting',
    },
    {
      key: 'smt-pos',
      routeName: NEXT_SMT_ROUTES.pos,
      labelKey: 'admin.menu.smtPos',
      icon: FileText,
      to: () => ({ name: NEXT_SMT_ROUTES.pos }),
      badge: 'smtPos',
    },
    {
      key: 'smt-logistics',
      routeName: NEXT_SMT_ROUTES.logistics,
      labelKey: 'admin.menu.smtLogistics',
      icon: Truck,
      to: () => ({ name: NEXT_SMT_ROUTES.logistics }),
      badge: 'smtLogistics',
    },
    {
      key: 'smt-assembly',
      routeName: NEXT_SMT_ROUTES.assembly,
      labelKey: 'admin.menu.smtAssembly',
      icon: PackageCheck,
      to: () => ({ name: NEXT_SMT_ROUTES.assembly }),
      badge: 'smtAssembly',
    },
    {
      key: 'smt-claims',
      routeName: NEXT_SMT_ROUTES.claims,
      labelKey: 'admin.menu.smtClaims',
      icon: LifeBuoy,
      to: () => ({ name: NEXT_SMT_ROUTES.claims }),
      badge: 'smtClaimsPending',
    },
    {
      key: 'smt-link',
      routeName: NEXT_SMT_ROUTES.link,
      labelKey: 'admin.menu.smtLink',
      icon: PlugZap,
      to: () => ({ name: NEXT_SMT_ROUTES.link }),
    },
  ],
};

const developItem = (
  key: keyof typeof NEXT_DEVELOP_ROUTES,
  labelKey: string,
  icon: Component,
  extra: Pick<NextMenuItem, 'badge' | 'activeRouteNames'> = {},
): NextMenuItem => ({
  key: `develop-${key}`,
  routeName: NEXT_DEVELOP_ROUTES[key],
  labelKey,
  icon,
  to: () => ({ name: NEXT_DEVELOP_ROUTES[key] }),
  ...extra,
});

const developModule: NextModule = {
  key: 'develop',
  labelKey: 'admin.modules.develop',
  // 옛 개발 메뉴와 같은 순서(docs/DEVELOP_FLOW.md §14): 진행현황 → 접수·검토 → 견적·계약 → 진행 프로젝트 →
  // 납품·검수 → 문의·A/S → 전체 의뢰 → 설정. 배지 = "지금 관리자 차례" 하나씩.
  items: [
    developItem('home', 'admin.menu.developHome', ClipboardList, { badge: 'developReplyOverdue' }),
    developItem('intake', 'admin.menu.developIntake', Inbox, { badge: 'developReceived' }),
    developItem('contracts', 'admin.menu.developContracts', FilePenLine, { badge: 'developAccepted' }),
    developItem('projects', 'admin.menu.developProjects', FolderKanban, { badge: 'developDocsAwaiting' }),
    developItem('deliveries', 'admin.menu.developDeliveries', PackageCheck, { badge: 'developDelivered' }),
    developItem('inquiries', 'admin.menu.developInquiries', MessagesSquare, { badge: 'developInquiries' }),
    developItem('requests', 'admin.menu.developRequests', List, { activeRouteNames: [NEXT_DEVELOP_ROUTES.request] }),
    developItem('settings', 'admin.menu.developSettings', Settings),
  ],
};

export const nextModules: readonly NextModule[] = [coreModule, pcbModule, maskModule, smartbomModule, smtModule, developModule];

/** 라우트 이름 → 리뉴얼 모듈. 리뉴얼 라우트가 아니면 null. */
export const resolveNextModuleKey = (routeName: string): NextModuleKey | null =>
  isNextCoreRoute(routeName)
    ? 'core'
    : routeName.startsWith('admin-pcb-')
      ? 'pcb'
      : // SMT 를 SmartBOM 보다 먼저 — 'admin-smt-*' 와 'admin-smartbom*' 은 'admin-sm' 까지 같다.
        isSmtAdminRoute(routeName)
        ? 'smt'
        : isMaskAdminRoute(routeName)
        ? 'metalmask'
        : routeName.startsWith('admin-smartbom') || routeName.startsWith('admin-bom')
          ? 'smartbom'
          : routeName.startsWith('admin-develop')
            ? 'develop'
            : null;

const MODULE_BY_KEY: Readonly<Record<NextModuleKey, NextModule>> = {
  core: coreModule,
  pcb: pcbModule,
  metalmask: maskModule,
  smartbom: smartbomModule,
  smt: smtModule,
  develop: developModule,
};

/** 리뉴얼 라우트가 아니면(없는 이름 등) PCB 를 그린다 — 예전부터의 기본. */
export const nextModuleOf = (routeName: string): NextModule => {
  const key = resolveNextModuleKey(routeName);
  return key === null ? pcbModule : MODULE_BY_KEY[key];
};

export interface NextModuleLink {
  key: AdminModuleKey;
  labelKey: string;
  to: RouteLocationRaw;
}

/** 헤더 모듈 스위처 — 리뉴얼된 모듈은 리뉴얼 화면으로(PCB 는 마지막 본 워크큐), 나머지는 옛 화면 홈으로. */
export const nextModuleLinks = (ctx: NextMenuContext): NextModuleLink[] =>
  adminModules.map((mod) => {
    const renewed = nextModules.find((next) => next.key === mod.key);
    const first = renewed?.items[0];
    return { key: mod.key, labelKey: mod.labelKey, to: first === undefined ? mod.homeTo : first.to(ctx) };
  });

/** Case 상세는 ?from= 의 워크큐 메뉴를 켠다(옛 셸 CASE_FROM_MENU 와 같은 규칙). */
export const effectiveMenuRouteName = (routeName: string, query: LocationQuery): string => {
  const { from } = query;
  // SMT 상세는 보고 있는 탭의 메뉴를 켠다 — 견적이면 견적관리(activeRouteNames), 발주·EQ · 선적·입고 · 생산·납품이면 그 메뉴(docs/SMARTSMT_INTEGRATION.md §21 ~ §23).
  if (routeName === NEXT_SMT_ROUTES.quote) {
    const routes = { quote: routeName, po: NEXT_SMT_ROUTES.pos, logistics: NEXT_SMT_ROUTES.logistics, production: NEXT_SMT_ROUTES.assembly };
    return routes[smtQuoteViewOf(query)];
  }
  if (routeName === NEXT_PCB_ROUTES.case) {
    const section = PCB_ADMIN_SECTIONS.find((entry) => entry === from);
    return section === undefined ? routeName : NEXT_PCB_ROUTES[section];
  }
  if (routeName === NEXT_MASK_ROUTES.case) {
    const section = MASK_ADMIN_SECTIONS.find((entry) => entry === from);
    return section === undefined ? routeName : NEXT_MASK_ROUTES[section];
  }
  if (routeName === NEXT_SMARTBOM_ROUTES.case) {
    const section = smartbomSectionOf(typeof from === 'string' ? from : undefined);
    return section === null ? routeName : NEXT_SMARTBOM_ROUTES[section];
  }
  // 개발 의뢰 상세는 떠나온 큐(from = 큐 라우트 이름)를 켠다. from 이 없으면 '전체 의뢰'(activeRouteNames).
  if (routeName === NEXT_DEVELOP_ROUTES.request && isNextDevelopQueueRoute(from)) return from;
  return routeName;
};

export const isNextMenuActive = (item: NextMenuItem, effectiveRouteName: string): boolean =>
  item.routeName === effectiveRouteName || item.activeRouteNames?.includes(effectiveRouteName) === true;

// ── '이전 화면' — 리뉴얼 라우트를 같은 params·query 의 옛 화면 라우트(/admin/legacy/*)로 바꾼다.
const LEGACY_PCB_BASE_PATH = '/admin/legacy/pcb';

export const legacyNextRoute = (
  routeName: string,
  params: RouteParamsRawGeneric,
  query: LocationQueryRaw,
): RouteLocationRaw | null => {
  // SMT · 메탈마스크는 리뉴얼 셸에서 처음 지은 모듈이라 옛 화면이 없다 — '이전 화면' 버튼을 띄우지 않는다.
  if (isNextSmtRoute(routeName) || isNextMaskRoute(routeName)) return null;
  const pcbEntry = Object.entries(NEXT_PCB_ROUTES).find(([, name]) => name === routeName);
  if (pcbEntry !== undefined) {
    const nextQuery: LocationQueryRaw = { ...query };
    // Case 상세의 복귀 링크도 옛 워크큐를 가리켜야 옛 화면의 safePcbReturnTo 가 받아 준다.
    const returnTo = nextQuery.returnTo;
    if (typeof returnTo === 'string' && returnTo.startsWith(NEXT_PCB_BASE_PATH)) {
      nextQuery.returnTo = LEGACY_PCB_BASE_PATH + returnTo.slice(NEXT_PCB_BASE_PATH.length);
    }
    return { name: `admin-legacy-pcb-${pcbEntry[0]}`, params, query: nextQuery };
  }
  const legacyDevelop = legacyDevelopRouteName(routeName);
  if (legacyDevelop !== null) {
    // 상세의 from(떠나온 큐)도 옛 큐 이름이어야 옛 화면의 「← 목록으로」가 받아 준다.
    const nextQuery: LocationQueryRaw = { ...query };
    const from = nextQuery.from;
    if (typeof from === 'string') {
      const legacyFrom = legacyDevelopRouteName(from);
      if (legacyFrom === null) delete nextQuery.from;
      else nextQuery.from = legacyFrom;
    }
    return { name: legacyDevelop, params, query: nextQuery };
  }
  const legacyName = legacySmartbomRouteName(routeName) ?? legacyCoreRouteName(routeName);
  return legacyName === null ? null : { name: legacyName, params, query };
};
