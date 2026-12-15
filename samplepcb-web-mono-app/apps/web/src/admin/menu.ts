import { developMenu } from './develop-menu';
import type { RouteLocationRaw } from 'vue-router';

// 관리자 사이드바 메뉴 — 헤더 모듈 스위처로 모듈별 메뉴를 전환한다
// (docs/SMARTBOM_PARTNER_RFQ.md §3.1). label 은 i18n 키로 두어 다국어에 대비.
// badge 는 메뉴 옆 카운트 뱃지의 데이터 소스 식별자 — 해석은 AdminLayout 이 한다
// (현재는 rfqCount = 견적 대기 수 하나뿐).
export interface AdminMenuItem {
  to: RouteLocationRaw;
  labelKey: string;
  /** 사용 빈도가 낮은 메뉴는 사이드바의 화면 하단에 배치한다. */
  placement?: 'bottom';
  badge?:
    | 'rfqCount'
    | 'bomOrdersAwaiting'
    | 'bomShipmentPending'
    | 'bomClaimsPending'
    | 'bomConfirmsNeedsAction'
    | 'bomQuotesRequested'
    | 'bomPosAwaiting'
    | 'pcbRfqPending'
    | 'pcbPosPending'
    | 'pcbShipmentPending'
    | 'pcbOrdersAwaiting'
    | 'pcbRemittancePending'
    | 'pcbClaimsPending'
    | 'developReceived' | 'developAccepted' | 'developDelivered' | 'developDocsAwaiting' | 'developInquiries' | 'developReplyOverdue';
  /** 상세 등 형제 라우트에서도 이 메뉴를 활성 표시할 라우트 이름. */
  activeRouteNames?: readonly string[];
}

export type AdminModuleKey = 'core' | 'smartbom' | 'pcb' | 'metalmask' | 'smt' | 'develop' | 'market';

export interface AdminModule {
  key: AdminModuleKey;
  labelKey: string;
  /** 헤더 스위처 클릭 시 이동하는 모듈 홈. */
  homeTo: RouteLocationRaw;
  menu: AdminMenuItem[];
}

// 실제 존재하는 기능만 노출한다 — 미구현 메뉴(주문/상품/통계/설정)는 기능 추가 시
// 라우트와 함께 되살린다(placeholder 나열 금지).
export const adminMenu: AdminMenuItem[] = [
  { to: { name: 'admin' }, labelKey: 'admin.menu.dashboard' },
  { to: { name: 'admin-quotes' }, labelKey: 'admin.menu.quotes', badge: 'rfqCount' },
  { to: { name: 'admin-orders' }, labelKey: 'admin.menu.orders' },
  { to: { name: 'admin-members' }, labelKey: 'admin.menu.members' },
  { to: { name: 'admin-partners' }, labelKey: 'admin.menu.partners' },
  { to: { name: 'admin-partner-parts' }, labelKey: 'admin.menu.partnerParts' },
  { to: { name: 'admin-parts' }, labelKey: 'admin.menu.parts' },
  { to: { name: 'admin-slides' }, labelKey: 'admin.menu.slides' },
  { to: { name: 'admin-seo' }, labelKey: 'admin.menu.seo' },
  // 발송 이력 — 모듈 횡단 공용 원장이라 코어(통합) 모듈에 둔다.
  { to: { name: 'admin-mail-logs' }, labelKey: 'admin.menu.mailLogs' },
  // 삭제 기록 — 강제 삭제(BOM·PCB)와 취소 견적 자동 정리가 함께 쌓는 공용 원장이라 여기 둔다.
  { to: { name: 'admin-delete-audits' }, labelKey: 'admin.menu.deleteAudits' },
  { to: { name: 'admin-settings' }, labelKey: 'admin.menu.settings' },
];

// 재능마켓(/market, sp-market) 전용 관리 메뉴.
const marketMenu: AdminMenuItem[] = [
  { to: { name: 'admin-market-experts' }, labelKey: 'admin.menu.marketExperts' },
  { to: { name: 'admin-market-projects' }, labelKey: 'admin.menu.marketProjects' },
  { to: { name: 'admin-market-contracts' }, labelKey: 'admin.menu.marketContracts' },
  { to: { name: 'admin-market-settings' }, labelKey: 'admin.menu.marketSettings' },
];

// 스마트 BOM 모듈 — 진행현황(총괄 조감) + BOM 업로드(관리자 작성) +
// 견적관리(견적 담당)/주문·결제(경리)/발주(구매)/선적·배송(물류) 워크큐.
// 배지 = 각 역할이 "지금 움직여야 하는 수" 하나씩.
const smartbomMenu: AdminMenuItem[] = [
  {
    to: { name: 'admin-smartbom' },
    labelKey: 'admin.menu.smartbomCases',
    activeRouteNames: ['admin-smartbom-case'],
  },
  // 견적 흐름 워크큐 — 검토 대기 수 배지
  {
    to: { name: 'admin-smartbom-quotes' },
    labelKey: 'admin.menu.smartbomQuotes',
    badge: 'bomQuotesRequested',
  },
  // 주문 축 워크큐(D19, 결제 관점) — 입금 대기 수 배지
  {
    to: { name: 'admin-smartbom-orders' },
    labelKey: 'admin.menu.smartbomOrders',
    badge: 'bomOrdersAwaiting',
  },
  // 발주 워크큐 — 발주 대기(결제 완료+미발주) 수 배지
  {
    to: { name: 'admin-smartbom-pos' },
    labelKey: 'admin.menu.smartbomPos',
    badge: 'bomPosAwaiting',
  },
  // 결제 후 부품 확인 요청(D43) — 고객이 답해 적용·환불이 관리자 차례인 요청 수 배지
  {
    to: { name: 'admin-smartbom-confirms' },
    labelKey: 'admin.menu.smartbomConfirms',
    badge: 'bomConfirmsNeedsAction',
  },
  // 선적·배송 워크큐 — 관리자 차례 선적 수(D22) 배지(협력사 전이 후 메일을 놓쳐도 인지)
  {
    to: { name: 'admin-smartbom-logistics' },
    labelKey: 'admin.menu.smartbomLogistics',
    badge: 'bomShipmentPending',
  },
  // 배송 이후 고객 대응 — 새 접수+검토 중 건수 배지.
  {
    to: { name: 'admin-smartbom-claims' },
    labelKey: 'admin.menu.smartbomClaims',
    badge: 'bomClaimsPending',
  },
  {
    to: { name: 'admin-bom' },
    labelKey: 'admin.menu.bom',
    placement: 'bottom',
    // 업로드 후 작업 화면에서도 BOM 업로드 메뉴를 활성 표시한다.
    activeRouteNames: ['admin-bom-quote'],
  },
];

// PCB 협력 모듈(docs/PCB_PARTNER_TRACK.md §5.4) — SmartBOM 과 같은 골격의 역할별
// 워크큐(구현은 PCB 전용·분리): 진행현황(총괄 조감·모듈 홈)/견적요청(RFQ)/주문·결제
// (경리 — 레거시 이관 주문 이력 포함)/발주·EQ(구매)/선적·배송(물류).
const pcbMenu: AdminMenuItem[] = [
  {
    to: { name: 'admin-pcb-cases' },
    labelKey: 'admin.menu.pcbCases',
    activeRouteNames: ['admin-pcb-case'],
  },
  // 견적요청(RFQ) 워크큐 — 요청 대기 + 견적 대기(회신이 모여 선정할 차례) 수 배지.
  {
    to: { name: 'admin-pcb-rfqs' },
    labelKey: 'admin.menu.pcbRfqs',
    badge: 'pcbRfqPending',
  },
  // 주문·결제 워크큐 — 입금 대기 수 배지(read-only 조감).
  {
    to: { name: 'admin-pcb-orders' },
    labelKey: 'admin.menu.pcbOrders',
    badge: 'pcbOrdersAwaiting',
  },
  // 발주·EQ 워크큐 — 발주 대기 + EQ 승인 대기 수 배지.
  {
    to: { name: 'admin-pcb-pos' },
    labelKey: 'admin.menu.pcbPos',
    badge: 'pcbPosPending',
  },
  // 송금 워크큐(P3.11 — 경리·재무) — 송금 대기(발주됐는데 한 푼도 안 나간 건) 수 배지.
  // 흐름 순서상 발주 다음·선적 앞에 둔다(발주 → 송금 → 선적).
  {
    to: { name: 'admin-pcb-remittances' },
    labelKey: 'admin.menu.pcbRemittances',
    badge: 'pcbRemittancePending',
  },
  // 선적·배송 워크큐 — 발송 대기 + 관리자 차례(입고·수취 처리) + 고객 배송 대기 수 배지.
  {
    to: { name: 'admin-pcb-shipments' },
    labelKey: 'admin.menu.pcbShipments',
    badge: 'pcbShipmentPending',
  },
  // 배송 이후 고객 대응(P5 클레임) — 접수+검토 중 건수 배지(SmartBOM 클레임 미러).
  {
    to: { name: 'admin-pcb-claims' },
    labelKey: 'admin.menu.pcbClaims',
    badge: 'pcbClaimsPending',
  },
];

// SmartSMT 모듈(docs/SMARTSMT_INTEGRATION.md §4.6) — 바깥(SmartSMT)에서 계산을 끝낸 SMT 견적서를 받아 보는 곳.
// 리뉴얼 셸(src/next)에만 화면이 있고 옛 화면은 없다 — 옛 셸 안에서도 이 이름 그대로 리뉴얼 화면으로 건다.
const smtMenu: AdminMenuItem[] = [
  { to: { name: 'admin-smt-quotes' }, labelKey: 'admin.menu.smtQuotes', activeRouteNames: ['admin-smt-quote'] },
  { to: { name: 'admin-smt-orders' }, labelKey: 'admin.menu.smtOrders' },
  { to: { name: 'admin-smt-pos' }, labelKey: 'admin.menu.smtPos' },
  { to: { name: 'admin-smt-logistics' }, labelKey: 'admin.menu.smtLogistics' },
  { to: { name: 'admin-smt-assembly' }, labelKey: 'admin.menu.smtAssembly' },
  { to: { name: 'admin-smt-claims' }, labelKey: 'admin.menu.smtClaims' },
  { to: { name: 'admin-smt-link' }, labelKey: 'admin.menu.smtLink' },
];

// 메탈마스크 모듈(docs/SMARTSMT_INTEGRATION.md §19) — SMT 의뢰의 메탈마스크를 PCB 와 같은 프로세스로 다룬다. SMT 처럼 리뉴얼 셸에만 있다.
const maskMenu: AdminMenuItem[] = [
  { to: { name: 'admin-mask-cases' }, labelKey: 'admin.menu.maskCases', activeRouteNames: ['admin-mask-case'] },
  { to: { name: 'admin-mask-rfqs' }, labelKey: 'admin.menu.maskRfqs' },
  { to: { name: 'admin-mask-pos' }, labelKey: 'admin.menu.maskPos' },
  { to: { name: 'admin-mask-remittances' }, labelKey: 'admin.menu.maskRemittances' },
  { to: { name: 'admin-mask-shipments' }, labelKey: 'admin.menu.maskShipments' },
];

/** 메탈마스크 모듈의 라우트('admin-mask-*'). */
export const isMaskAdminRoute = (routeName: string): boolean => routeName.startsWith('admin-mask-');

/** SmartSMT 모듈의 라우트('admin-smt', 'admin-smt-*'). 'admin-smartbom…' 과 섞이지 않게 접두를 '-' 까지 본다. */
export const isSmtAdminRoute = (routeName: string): boolean =>
  routeName === 'admin-smt' || routeName.startsWith('admin-smt-');

// 모듈 사전 — core(통합) = 공용 기준정보와 기존 관리 기능, pcb·smartbom = 업무 모듈.
// 개발은 의뢰 접수부터 수행·납품·결제까지 별도 업무 모듈로 제공한다.
export const adminModules: readonly AdminModule[] = [
  { key: 'core', labelKey: 'admin.modules.core', homeTo: { name: 'admin' }, menu: adminMenu },
  {
    key: 'pcb',
    labelKey: 'admin.modules.pcb',
    homeTo: { name: 'admin-pcb-cases' },
    menu: pcbMenu,
  },
  { key: 'metalmask', labelKey: 'admin.modules.metalmask', homeTo: { name: 'admin-mask-cases' }, menu: maskMenu },
  {
    key: 'smartbom',
    labelKey: 'admin.modules.smartbom',
    homeTo: { name: 'admin-smartbom' },
    menu: smartbomMenu,
  },
  { key: 'smt', labelKey: 'admin.modules.smt', homeTo: { name: 'admin-smt-quotes' }, menu: smtMenu },
  // 개발의뢰 모듈(docs/DEVELOP_FLOW.md §14) — 단계별 워크큐. 2026-09-10 G 프로토타입 제거로 C 구현이 정본.
  { key: 'develop', labelKey: 'admin.modules.develop', homeTo: { name: 'admin-develop' }, menu: developMenu },
  {
    key: 'market',
    labelKey: 'admin.modules.market',
    homeTo: { name: 'admin-market-experts' },
    menu: marketMenu,
  },
];

// ── 2026-10-10 컷오버 — 리뉴얼 화면(src/next)이 정식 경로·이름('admin-*')을 이어받고, 이 셸의 옛 화면은
// /admin/legacy/* · 'admin-legacy-*' 로 물러났다. 견적관리(admin-quotes)·재능마켓(admin-market-*)은 리뉴얼하지
// 않아 정식 이름 그대로 이 셸에 남는다. 메뉴 정의는 정식 이름으로 두고, 셸이 옛 화면 안에서는 옛 이름으로 바꿔 건다.
const LEGACY_PREFIX = 'admin-legacy';
// 옛 화면이 없는 이름 — 리뉴얼하지 않은 화면(견적관리·마켓)과 리뉴얼 셸에만 있는 화면(SMT·메탈마스크). 옛 이름으로 바꾸면 없는 라우트가 된다.
const isUnrenewed = (name: string): boolean =>
  name === 'admin-quotes' || name.startsWith('admin-market-') || isSmtAdminRoute(name) || isMaskAdminRoute(name);

export const isLegacyAdminRoute = (routeName: string): boolean =>
  routeName === LEGACY_PREFIX || routeName.startsWith(`${LEGACY_PREFIX}-`);

/** 옛 이름 → 정식 이름('admin-legacy-pcb-case' → 'admin-pcb-case'). 정식 이름은 그대로. */
export const canonicalAdminRouteName = (routeName: string): string =>
  isLegacyAdminRoute(routeName) ? `admin${routeName.slice(LEGACY_PREFIX.length)}` : routeName;

/** 정식 이름 → 옛 화면 이름. 리뉴얼하지 않은 화면(견적관리·마켓)은 정식 이름 그대로. */
export const legacyAdminRouteName = (routeName: string): string =>
  isUnrenewed(routeName) || isLegacyAdminRoute(routeName) || !(routeName === 'admin' || routeName.startsWith('admin-'))
    ? routeName
    : `${LEGACY_PREFIX}${routeName.slice('admin'.length)}`;

/** 이름으로 가는 위치를 옛 화면 쪽으로 바꾼다(이름이 없는 위치는 그대로). */
export const legacyAdminTo = (to: RouteLocationRaw): RouteLocationRaw =>
  typeof to === 'object' && 'name' in to && typeof to.name === 'string'
    ? { ...to, name: legacyAdminRouteName(to.name) }
    : to;

// 라우트 이름 → 소속 모듈. 스위처 활성 상태는 이 파생이 단일 진실 — 북마크·새로고침
// 진입에서도 메뉴가 어긋나지 않는다(레거시 useAppMode gotcha 회수). 옛 이름도 정식 이름으로 읽는다.
export const resolveAdminModuleKey = (name: string): AdminModuleKey => {
  const routeName = canonicalAdminRouteName(name);
  // SMT 를 SmartBOM 보다 먼저 — 둘 다 'admin-sm' 으로 시작한다(isSmtAdminRoute 는 'admin-smt-' 까지 본다).
  return isSmtAdminRoute(routeName)
    ? 'smt'
    : isMaskAdminRoute(routeName)
    ? 'metalmask'
    : routeName === 'admin-develop' || routeName.startsWith('admin-develop-')
    ? 'develop'
    : routeName.startsWith('admin-smartbom') || routeName === 'admin-bom' || routeName === 'admin-bom-quote'
    ? 'smartbom'
    : routeName.startsWith('admin-pcb')
      ? 'pcb'
      : routeName.startsWith('admin-market-')
        ? 'market'
        : 'core';
};
