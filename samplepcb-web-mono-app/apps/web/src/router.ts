import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router';
import { enterActAsPartner, useAuthStore } from '@sp/shared';
import DefaultLayout from './layouts/DefaultLayout.vue';
import AdminLayout from './layouts/AdminLayout.vue';
import BomLayout from './layouts/BomLayout.vue';
import PartnerLayout from './layouts/PartnerLayout.vue';
import Home from './pages/Home.vue';
import BomHome from './pages/bom/BomHome.vue';
import BomHistory from './pages/bom/BomHistory.vue';
import BomSearch from './pages/bom/BomSearch.vue';
import BomQuote from './pages/bom/BomQuote.vue';
import { appPath, loginUrl } from './lib/auth-urls';
import { NEXT_CORE_ROUTES } from './next/core-navigation';
import { NEXT_DEVELOP_ROUTES } from './next/develop-navigation';
import { NEXT_MASK_ROUTES, NEXT_PCB_ROUTES } from './next/pcb-navigation';
import { NEXT_SMARTBOM_ROUTES } from './next/smartbom-navigation';
import { NEXT_SMT_ROUTES } from './next/smt-navigation';
import AdminDashboard from './pages/admin/AdminDashboard.vue';
import AdminQuotes from './pages/admin/AdminQuotes.vue';
import AdminOrders from './pages/admin/AdminOrders.vue';
import AdminMembers from './pages/admin/AdminMembers.vue';
import AdminSettings from './pages/admin/AdminSettings.vue';
import AdminSlides from './pages/admin/AdminSlides.vue';
import AdminSeo from './pages/admin/AdminSeo.vue';
import AdminParts from './pages/admin/AdminParts.vue';
import AdminMarketExperts from './pages/admin/AdminMarketExperts.vue';
import AdminMarketProjects from './pages/admin/AdminMarketProjects.vue';
import AdminMarketContracts from './pages/admin/AdminMarketContracts.vue';
import AdminMarketSettings from './pages/admin/AdminMarketSettings.vue';

// 라우트 meta 타입 보강
declare module 'vue-router' {
  interface RouteMeta {
    requiresAdmin?: boolean;
    /** 회원 전용 화면 — 비로그인은 그누보드 로그인으로 왕복. */
    requiresMember?: boolean;
    /** 넓은 본문 레이아웃(BOM 워크벤치 등 테이블 중심 화면). */
    wide?: boolean;
    /** 관리자 셸의 기본 본문 여백을 제거하고 페이지가 전체 높이를 사용한다. */
    adminContentFlush?: boolean;
  }
}

// sp-vue 는 관리자 콘솔 + 일반(회원) 화면을 함께 담는다(2026-07-19 스마트 BOM 부터
// 공개 라우트 그룹 신설 — 이전의 "관리자 전용" 전제 변경). 고객 단순 화면은 여전히
// sp-php(`/`) 담당, SPA 급 인터랙션이 필요한 화면만 여기(/app) 또는 sp-market.
// 미구현 메뉴는 placeholder 로 두지 않고 제거, 기능이 생길 때 라우트·메뉴·i18n 동시 추가.
const routes: RouteRecordRaw[] = [
  {
    path: '/',
    component: DefaultLayout,
    children: [{ path: '', name: 'home', component: Home }],
  },
  // 고객 스마트 BOM 견적 — 회원 전용, Parts Eyes 전용 셸(Figma Smart BOM_Web 2.0 이식).
  // 레거시 spSmartBomV2 재설계(docs/BOM_QUOTE.md).
  {
    path: '/bom',
    component: BomLayout,
    meta: { requiresMember: true },
    children: [
      { path: '', name: 'bom', component: BomHome, meta: { requiresMember: true } },
      // 정적 세그먼트가 ':id' 보다 먼저 — 검색·목록 경로가 견적 id 로 매칭되지 않게 한다
      { path: 'search', name: 'bom-search', component: BomSearch, meta: { requiresMember: true } },
      { path: 'history', name: 'bom-history', component: BomHistory, meta: { requiresMember: true } },
      { path: ':id', name: 'bom-quote', component: BomQuote, meta: { requiresMember: true } },
    ],
  },
  // 협력사 포털(포털 재설계 R1 — 관리자 콘솔 미러의 모듈 분리) — 로그인만 프론트에서
  // 보장하고, 파트너 소속·승인은 서버 requirePartner 가 매 요청 판정한다(403 → 안내).
  // 모듈(BOM/PCB) 노출·진입 근거 = 서버 tracks(조직 capabilities). 모듈 간 화면 공유
  // 금지(관리자 D9 미러) — 수금처럼 모듈 무관 화면만 공통 영역에 둔다.
  {
    path: '/partner',
    component: PartnerLayout,
    meta: { requiresMember: true },
    children: [
      {
        // 진입 리졸버 — 정식 진입점(포털 메일이 전부 이 URL). 트랙 0=안내/1=그 모듈/2=기억
        path: '',
        name: 'partner',
        component: () => import('./pages/partner/PartnerEntry.vue'),
        meta: { requiresMember: true },
      },
      // ── BOM 부품 모듈 ──────────────────────────────────────────────────────
      {
        path: 'bom',
        name: 'partner-bom',
        component: () => import('./pages/partner/PartnerBomHome.vue'),
        meta: { requiresMember: true },
      },
      {
        // 견적요청 워크큐(포털 재설계 R3) — 회신할/회신함/전체 탭(?tab=)
        path: 'bom/rfqs',
        name: 'partner-bom-rfqs',
        component: () => import('./pages/partner/PartnerBomRfqs.vue'),
        meta: { requiresMember: true },
      },
      {
        // 발주서 워크큐(R3) — 확인할/진행 중/완료/전체 탭
        path: 'bom/pos',
        name: 'partner-bom-pos',
        component: () => import('./pages/partner/PartnerBomPos.vue'),
        meta: { requiresMember: true },
      },
      {
        path: 'bom/rfqs/:id',
        name: 'partner-bom-rfq',
        component: () => import('./pages/partner/PartnerRfqDetail.vue'),
        meta: { requiresMember: true },
      },
      {
        path: 'bom/pos/:id',
        name: 'partner-bom-po',
        component: () => import('./pages/partner/PartnerPoDetail.vue'),
        meta: { requiresMember: true },
      },
      {
        // [📦 보내기](§6.11) — 발주서를 박스에 담아 발송을 만드는 순방향 플로우
        path: 'bom/ship',
        name: 'partner-bom-ship',
        component: () => import('./pages/partner/PartnerShip.vue'),
        meta: { requiresMember: true },
      },
      {
        // 완료된 발송(§6.11 분리) — 누적 아카이브, 페이지네이션
        path: 'bom/shipments/done',
        name: 'partner-bom-shipments-done',
        component: () => import('./pages/partner/PartnerShipmentsDone.vue'),
        meta: { requiresMember: true },
      },
      // ── PCB 제작 모듈 ──────────────────────────────────────────────────────
      {
        path: 'pcb',
        name: 'partner-pcb',
        component: () => import('./pages/partner/PartnerPcbHome.vue'),
        meta: { requiresMember: true },
      },
      {
        // 견적요청 워크큐(R3) — 회신할/회신함/전체 탭
        path: 'pcb/rfqs',
        name: 'partner-pcb-rfqs',
        component: () => import('./pages/partner/PartnerPcbRfqs.vue'),
        meta: { requiresMember: true },
      },
      {
        // 발주서 워크큐(R3) — 내 차례/진행 중/전체 탭(MD 관전 포함)
        path: 'pcb/pos',
        name: 'partner-pcb-pos',
        component: () => import('./pages/partner/PartnerPcbPos.vue'),
        meta: { requiresMember: true },
      },
      {
        // PCB 견적요청 상세(docs/PCB_PARTNER_TRACK.md P1) — 회신 + MD 하위 재요청·선정
        path: 'pcb/rfqs/:id',
        name: 'partner-pcb-rfq',
        component: () => import('./pages/partner/PartnerPcbRfqDetail.vue'),
        meta: { requiresMember: true },
      },
      {
        // PCB 발주서 상세(P2) — EQ 5단계 진행 + MD 하위 발주, 발송은 읽기 요약
        path: 'pcb/pos/:id',
        name: 'partner-pcb-po',
        component: () => import('./pages/partner/PartnerPcbPoDetail.vue'),
        meta: { requiresMember: true },
      },
      {
        // PCB A/S(P4) — 재생산 검토 요청 회신(가능/불가+사유·첨부), MD 중계 열람
        path: 'pcb/as',
        name: 'partner-pcb-as',
        component: () => import('./pages/partner/PartnerPcbAs.vue'),
        meta: { requiresMember: true },
      },
      {
        // [📦 PCB 보내기](PCB §9 묶음 재구성) — 받는 곳별 박스에 담아 묶어 발송
        path: 'pcb/ship',
        name: 'partner-pcb-ship',
        component: () => import('./pages/partner/PartnerPcbShip.vue'),
        meta: { requiresMember: true },
      },
      {
        // PCB 완료된 발송(R2 — BOM done 분리 미러) — 누적 아카이브, 페이지네이션
        path: 'pcb/shipments/done',
        name: 'partner-pcb-shipments-done',
        component: () => import('./pages/partner/PartnerPcbShipmentsDone.vue'),
        meta: { requiresMember: true },
      },
      // ── 공통 영역(모듈 밖) ─────────────────────────────────────────────────
      {
        // 수금 현황(P3.11) — 모듈 소속이 본질이 아닌 돈 화면. 현재 데이터는 PCB 발주 대금
        path: 'remittances',
        name: 'partner-remittances',
        component: () => import('./pages/partner/PartnerPcbRemittances.vue'),
        meta: { requiresMember: true },
      },
      {
        // 보유 부품(docs/PARTNER_PARTS.md) — 재고표 업로드·원장. 모듈이 아니라 공통 영역
        // (part_sale capability). 서버가 매 요청 트랙을 다시 판정한다.
        path: 'parts',
        name: 'partner-parts',
        component: () => import('./pages/partner/PartnerParts.vue'),
        meta: { requiresMember: true },
      },
      {
        path: 'parts/uploads/:uploadId',
        name: 'partner-parts-upload',
        component: () => import('./pages/partner/PartnerPartUpload.vue'),
        meta: { requiresMember: true },
      },
      {
        // 하위 협력사 직접 관리(docs/PARTNER_PORTAL.md) — 마스터딜러가 자기 하위를 등록·수정·삭제.
        // 노출 근거는 서버 canManageChildren(PCB 트랙 ∧ 다른 마스터딜러의 하위가 아님).
        path: 'children',
        name: 'partner-children',
        component: () => import('./pages/partner/PartnerChildren.vue'),
        meta: { requiresMember: true },
      },
    ],
  },
  // 포털 초대 수락 — 조회는 공개(토큰이 근거), 수락은 로그인 후. 포털 셸 밖의 독립 문서.
  {
    path: '/partner-invite/:token',
    name: 'partner-invite',
    component: () => import('./pages/PartnerInviteAccept.vue'),
  },
  // 매직링크 무로그인 회신(§6.9) — 공개 라우트(가드 없음). 인증은 URL 토큰이 담당하며
  // 서버가 매 요청 검증한다(무효 404). 권한은 그 RFQ 1건 스코프.
  {
    path: '/rfq-reply/:token',
    name: 'rfq-reply',
    component: () => import('./pages/PublicRfqReply.vue'),
  },
  {
    // PCB 매직링크 무로그인 회신(docs/PCB_PARTNER_TRACK.md P1) — 동일 원칙(토큰=인증)
    path: '/pcb-rfq-reply/:token',
    name: 'pcb-rfq-reply',
    component: () => import('./pages/PublicPcbRfqReply.vue'),
  },
  // ── 관리자(shadcn-vue 리뉴얼, src/next) — 2026-10-10 컷오버로 정식 경로(/admin/*)·이름('admin-*')을
  // 이어받았다. 옛 화면은 아래 옛 셸의 /admin/legacy/* · 'admin-legacy-*' 로 물러나 '이전 화면'으로만 연다.
  // 셸은 지연 로딩 — shadcn·reka-ui 묶음이 옛 화면 번들에 섞이지 않게 한다.
  {
    path: '/admin',
    component: () => import('./next/layouts/AdminNextLayout.vue'),
    meta: { requiresAdmin: true },
    children: [
      // ── 통합(next/core-navigation.ts). 견적관리(/admin/quotes)는 리뉴얼하지 않아 메뉴가 옛 셸의 화면을 가리킨다.
      { path: '', name: NEXT_CORE_ROUTES.dashboard, component: () => import('./next/pages/core/DashboardPage.vue') },
      { path: 'orders', name: NEXT_CORE_ROUTES.orders, component: () => import('./next/pages/core/OrdersPage.vue') },
      { path: 'members', name: NEXT_CORE_ROUTES.members, component: () => import('./next/pages/core/MembersPage.vue') },
      { path: 'partners', name: NEXT_CORE_ROUTES.partners, component: () => import('./next/pages/core/PartnersPage.vue') },
      {
        path: 'partner-parts',
        name: NEXT_CORE_ROUTES.partnerParts,
        component: () => import('./next/pages/core/PartnerPartsPage.vue'),
      },
      { path: 'parts', name: NEXT_CORE_ROUTES.parts, component: () => import('./next/pages/core/PartsPage.vue') },
      { path: 'slides', name: NEXT_CORE_ROUTES.slides, component: () => import('./next/pages/core/SlidesPage.vue') },
      { path: 'boards', name: NEXT_CORE_ROUTES.boards, component: () => import('./next/pages/core/BoardsPage.vue') },
      { path: 'seo', name: NEXT_CORE_ROUTES.seo, component: () => import('./next/pages/core/SeoPage.vue') },
      { path: 'mail-logs', name: NEXT_CORE_ROUTES.mailLogs, component: () => import('./next/pages/core/MailLogsPage.vue') },
      {
        path: 'delete-audits',
        name: NEXT_CORE_ROUTES.deleteAudits,
        component: () => import('./next/pages/core/DeleteAuditsPage.vue'),
      },
      { path: 'settings', name: NEXT_CORE_ROUTES.settings, component: () => import('./next/pages/core/SettingsPage.vue') },
      // ── 개발(next/develop-navigation.ts). 상세는 드로어가 아닌 전면 화면(옛 화면과 같음).
      { path: 'develop', name: NEXT_DEVELOP_ROUTES.home, component: () => import('./next/pages/develop/DevelopHomePage.vue') },
      {
        path: 'develop/intake',
        name: NEXT_DEVELOP_ROUTES.intake,
        component: () => import('./next/pages/develop/DevelopIntakePage.vue'),
      },
      {
        path: 'develop/contracts',
        name: NEXT_DEVELOP_ROUTES.contracts,
        component: () => import('./next/pages/develop/DevelopContractsPage.vue'),
      },
      {
        path: 'develop/projects',
        name: NEXT_DEVELOP_ROUTES.projects,
        component: () => import('./next/pages/develop/DevelopProjectsPage.vue'),
      },
      {
        path: 'develop/deliveries',
        name: NEXT_DEVELOP_ROUTES.deliveries,
        component: () => import('./next/pages/develop/DevelopDeliveriesPage.vue'),
      },
      {
        path: 'develop/inquiries',
        name: NEXT_DEVELOP_ROUTES.inquiries,
        component: () => import('./next/pages/develop/DevelopInquiriesPage.vue'),
      },
      {
        path: 'develop/requests',
        name: NEXT_DEVELOP_ROUTES.requests,
        component: () => import('./next/pages/develop/DevelopRequestsPage.vue'),
      },
      {
        path: 'develop/requests/:id(\\d+)',
        name: NEXT_DEVELOP_ROUTES.request,
        component: () => import('./next/pages/develop/DevelopRequestPage.vue'),
      },
      {
        path: 'develop/settings',
        name: NEXT_DEVELOP_ROUTES.settings,
        component: () => import('./next/pages/develop/DevelopSettingsPage.vue'),
      },
      { path: 'pcb', redirect: { name: NEXT_PCB_ROUTES.cases } },
      { path: 'pcb/cases', name: NEXT_PCB_ROUTES.cases, component: () => import('./next/pages/pcb/PcbCasesPage.vue') },
      { path: 'pcb/rfqs', name: NEXT_PCB_ROUTES.rfqs, component: () => import('./next/pages/pcb/PcbRfqsPage.vue') },
      { path: 'pcb/orders', name: NEXT_PCB_ROUTES.orders, component: () => import('./next/pages/pcb/PcbOrdersPage.vue') },
      { path: 'pcb/pos', name: NEXT_PCB_ROUTES.pos, component: () => import('./next/pages/pcb/PcbPosPage.vue') },
      {
        path: 'pcb/remittances',
        name: NEXT_PCB_ROUTES.remittances,
        component: () => import('./next/pages/pcb/PcbRemittancesPage.vue'),
      },
      {
        path: 'pcb/shipments',
        name: NEXT_PCB_ROUTES.shipments,
        component: () => import('./next/pages/pcb/PcbShipmentsPage.vue'),
      },
      { path: 'pcb/claims', name: NEXT_PCB_ROUTES.claims, component: () => import('./next/pages/pcb/PcbClaimsPage.vue') },
      {
        path: 'pcb/packages/:code',
        name: NEXT_PCB_ROUTES.package,
        component: () => import('./next/pages/pcb/PcbPackagePage.vue'),
      },
      { path: 'pcb/cases/:id', name: NEXT_PCB_ROUTES.case, component: () => import('./next/pages/pcb/PcbCasePage.vue') },
      // ── 메탈마스크(next/pcb-navigation.ts 의 NEXT_MASK_ROUTES, docs/SMARTSMT_INTEGRATION.md §19) — SMT 의뢰의 메탈마스크.
      // PCB 화면을 그대로 쓴다: 부모(MaskScope)가 출처를 내려 주면 목록 · 이름 · 길이 메탈마스크의 것이 된다. 리뉴얼 셸에만 있다.
      {
        path: 'metalmask',
        component: () => import('./next/components/pcb/MaskScope.vue'),
        children: [
          { path: '', redirect: { name: NEXT_MASK_ROUTES.cases } },
          { path: 'cases', name: NEXT_MASK_ROUTES.cases, component: () => import('./next/pages/pcb/PcbCasesPage.vue') },
          { path: 'rfqs', name: NEXT_MASK_ROUTES.rfqs, component: () => import('./next/pages/pcb/PcbRfqsPage.vue') },
          { path: 'pos', name: NEXT_MASK_ROUTES.pos, component: () => import('./next/pages/pcb/PcbPosPage.vue') },
          {
            path: 'remittances',
            name: NEXT_MASK_ROUTES.remittances,
            component: () => import('./next/pages/pcb/PcbRemittancesPage.vue'),
          },
          { path: 'shipments', name: NEXT_MASK_ROUTES.shipments, component: () => import('./next/pages/pcb/PcbShipmentsPage.vue') },
          { path: 'cases/:id', name: NEXT_MASK_ROUTES.case, component: () => import('./next/pages/pcb/PcbCasePage.vue') },
        ],
      },
      // ── SmartBOM(next/smartbom-navigation.ts).
      { path: 'smartbom', name: NEXT_SMARTBOM_ROUTES.cases, component: () => import('./next/pages/smartbom/SmartbomCasesPage.vue') },
      {
        path: 'smartbom/cases/:id',
        name: NEXT_SMARTBOM_ROUTES.case,
        component: () => import('./next/pages/smartbom/SmartbomCasePage.vue'),
      },
      {
        path: 'smartbom/quotes',
        name: NEXT_SMARTBOM_ROUTES.quotes,
        component: () => import('./next/pages/smartbom/SmartbomQuotesPage.vue'),
      },
      {
        path: 'smartbom/orders',
        name: NEXT_SMARTBOM_ROUTES.orders,
        component: () => import('./next/pages/smartbom/SmartbomOrdersPage.vue'),
      },
      { path: 'smartbom/pos', name: NEXT_SMARTBOM_ROUTES.pos, component: () => import('./next/pages/smartbom/SmartbomPosPage.vue') },
      {
        path: 'smartbom/logistics',
        name: NEXT_SMARTBOM_ROUTES.logistics,
        component: () => import('./next/pages/smartbom/SmartbomLogisticsPage.vue'),
      },
      {
        path: 'smartbom/claims',
        name: NEXT_SMARTBOM_ROUTES.claims,
        component: () => import('./next/pages/smartbom/SmartbomClaimsPage.vue'),
      },
      {
        path: 'smartbom/confirms',
        name: NEXT_SMARTBOM_ROUTES.confirms,
        component: () => import('./next/pages/smartbom/SmartbomConfirmsPage.vue'),
      },
      // 옛 화면과 같이 입고 스캔은 선적·배송 화면으로 합류했다.
      { path: 'smartbom/receiving', redirect: (to) => ({ name: NEXT_SMARTBOM_ROUTES.logistics, query: to.query }) },
      {
        path: 'smartbom/packages/:code',
        name: NEXT_SMARTBOM_ROUTES.package,
        component: () => import('./next/pages/smartbom/SmartbomPackagePage.vue'),
      },
      // 2026-08-06 통합 관리로 이동. 기존 북마크·외부 링크는 정식 경로로 보낸다.
      { path: 'smartbom/partners', redirect: { name: NEXT_CORE_ROUTES.partners } },
      // ── SMT(next/smt-navigation.ts) — SmartSMT 가 보낸 견적서. 리뉴얼 셸에만 있다(옛 화면 없음).
      { path: 'smt', redirect: { name: NEXT_SMT_ROUTES.quotes } },
      { path: 'smt/quotes', name: NEXT_SMT_ROUTES.quotes, component: () => import('./next/pages/smt/SmtQuotesPage.vue') },
      {
        path: 'smt/quotes/:id(\\d+)',
        name: NEXT_SMT_ROUTES.quote,
        component: () => import('./next/pages/smt/SmtQuotePage.vue'),
      },
      // 2026-12-15 「견적」 단계 화면을 견적관리로 합쳤다(§15). 옛 주소는 견적관리로 보낸다 — 안쪽 목록의 상태(tab · page · q)는
      // 그 목록이 SMT 견적이었을 때만 잇는다(PCB · 부품 탭의 것은 다른 목록의 이름이다).
      {
        path: 'smt/pricing',
        redirect: ({ query: { track, ...query } }) => ({
          name: NEXT_SMT_ROUTES.quotes,
          query: track === undefined || track === 'smt' ? query : {},
        }),
      },
      { path: 'smt/orders', name: NEXT_SMT_ROUTES.orders, component: () => import('./next/pages/smt/SmtOrdersPage.vue') },
      // 단계 화면(docs/SMARTSMT_INTEGRATION.md §13.8) — 탭으로 PCB · 부품 · SMT 를 갈라 그 트랙의 목록 화면을 그대로 띄운다(SMT 의뢰의 파트만).
      { path: 'smt/pos', name: NEXT_SMT_ROUTES.pos, component: () => import('./next/pages/smt/SmtTrackPage.vue'), props: { stage: 'pos' } },
      { path: 'smt/logistics', name: NEXT_SMT_ROUTES.logistics, component: () => import('./next/pages/smt/SmtTrackPage.vue'), props: { stage: 'logistics' } },
      // 조립 · 배송 큐(§13.9) — 결제된 의뢰가 자재 대기 · 조립 · 배송 가운데 어디에 있는가.
      { path: 'smt/assembly', name: NEXT_SMT_ROUTES.assembly, component: () => import('./next/pages/smt/SmtQueuePage.vue') },
      // 클레임 · A/S 큐(§13.14) — 배송한 뒤 접수된 문제를 할 차례로 가른다.
      { path: 'smt/claims', name: NEXT_SMT_ROUTES.claims, component: () => import('./next/pages/smt/SmtClaimsPage.vue') },
      { path: 'smt/link', name: NEXT_SMT_ROUTES.link, component: () => import('./next/pages/smt/SmtLinkPage.vue') },
      // BOM 업로드·작업대는 옛 화면처럼 본문 여백 없이 전체 높이를 쓴다(adminContentFlush).
      {
        path: 'bom',
        name: NEXT_SMARTBOM_ROUTES.bom,
        component: () => import('./next/pages/bom/BomUploadPage.vue'),
        meta: { adminContentFlush: true },
      },
      {
        path: 'bom/:id',
        name: NEXT_SMARTBOM_ROUTES.bomQuote,
        component: () => import('./next/pages/bom/BomQuotePage.vue'),
        meta: { adminContentFlush: true },
      },
    ],
  },
  // 컷오버 전 리뉴얼 경로(/admin/next/*) 북마크 — 접두만 걷어 정식 경로로 보낸다.
  {
    path: '/admin/next/:rest(.*)*',
    redirect: (to) => ({
      path: `/admin/${([] as string[]).concat(to.params.rest ?? []).join('/')}`,
      query: to.query,
      hash: to.hash,
    }),
  },
  // ── 옛 셸(AdminLayout) — 컷오버(2026-10-10)로 옛 화면은 /admin/legacy/* · 'admin-legacy-*' 로 물러났다
  // (리뉴얼 화면의 '이전 화면' 링크가 연다). 리뉴얼하지 않은 견적관리·재능마켓은 정식 경로·이름 그대로 여기 남는다.
  {
    path: '/admin',
    component: AdminLayout,
    meta: { requiresAdmin: true },
    children: [
      { path: 'legacy', name: 'admin-legacy', component: AdminDashboard },
      { path: 'quotes', name: 'admin-quotes', component: AdminQuotes },
      { path: 'legacy/orders', name: 'admin-legacy-orders', component: AdminOrders },
      { path: 'legacy/members', name: 'admin-legacy-members', component: AdminMembers },
      {
        path: 'legacy/partners',
        name: 'admin-legacy-partners',
        component: () => import('./pages/admin/AdminPartners.vue'),
      },
      {
        // 협력사 보유 부품 뒤처리(docs/PARTNER_PARTS.md) — 만료·제한을 두지 않는 대신
        // 관리자가 낡은 원장을 끄고·비우고·대행 업로드하는 운영 창구.
        path: 'legacy/partner-parts',
        name: 'admin-legacy-partner-parts',
        component: () => import('./pages/admin/AdminPartnerParts.vue'),
      },
      // 재능마켓(/market) 관리 — 전문가 심사·프로젝트 모니터·설정
      { path: 'market/experts', name: 'admin-market-experts', component: AdminMarketExperts },
      { path: 'market/projects', name: 'admin-market-projects', component: AdminMarketProjects },
      { path: 'market/contracts', name: 'admin-market-contracts', component: AdminMarketContracts },
      { path: 'market/settings', name: 'admin-market-settings', component: AdminMarketSettings },
      // 개발의뢰 모듈(docs/DEVELOP_FLOW.md §14) — 홈(진행현황)·단계별 큐·전체 의뢰·상세·설정.
      {
        path: 'legacy/develop',
        name: 'admin-legacy-develop',
        component: () => import('./pages/admin/AdminDevelopHome.vue'),
      },
      {
        path: 'legacy/develop/intake',
        name: 'admin-legacy-develop-intake',
        component: () => import('./pages/admin/AdminDevelopIntake.vue'),
      },
      {
        path: 'legacy/develop/contracts',
        name: 'admin-legacy-develop-contracts',
        component: () => import('./pages/admin/AdminDevelopContracts.vue'),
      },
      {
        path: 'legacy/develop/projects',
        name: 'admin-legacy-develop-projects',
        component: () => import('./pages/admin/AdminDevelopProjects.vue'),
      },
      {
        path: 'legacy/develop/deliveries',
        name: 'admin-legacy-develop-deliveries',
        component: () => import('./pages/admin/AdminDevelopDeliveries.vue'),
      },
      {
        path: 'legacy/develop/inquiries',
        name: 'admin-legacy-develop-inquiries',
        component: () => import('./pages/admin/AdminDevelopInquiries.vue'),
      },
      {
        path: 'legacy/develop/requests',
        name: 'admin-legacy-develop-requests',
        component: () => import('./pages/admin/AdminDevelopRequests.vue'),
      },
      {
        path: 'legacy/develop/requests/:id(\\d+)',
        name: 'admin-legacy-develop-request',
        component: () => import('./pages/admin/AdminDevelopRequestDetail.vue'),
      },
      {
        path: 'legacy/develop/settings',
        name: 'admin-legacy-develop-settings',
        component: () => import('./pages/admin/AdminDevelopSettings.vue'),
      },
      { path: 'legacy/slides', name: 'admin-legacy-slides', component: AdminSlides },
      { path: 'legacy/seo', name: 'admin-legacy-seo', component: AdminSeo },
      {
        // 발송 이력(메일·알림톡·SMS 공용 원장) — 코어 모듈 전역 조회
        path: 'legacy/mail-logs',
        name: 'admin-legacy-mail-logs',
        component: () => import('./pages/admin/AdminMailLogs.vue'),
      },
      {
        // 삭제 기록(관리자 강제 삭제 + 취소 견적 자동 정리) — 코어 모듈 전역 조회
        path: 'legacy/delete-audits',
        name: 'admin-legacy-delete-audits',
        component: () => import('./pages/admin/AdminDeleteAudits.vue'),
      },
      {
        path: 'legacy/bom',
        name: 'admin-legacy-bom',
        component: () => import('./pages/admin/AdminBomUpload.vue'),
        meta: { adminContentFlush: true },
      },
      {
        path: 'legacy/bom/:id',
        name: 'admin-legacy-bom-quote',
        component: () => import('./pages/admin/AdminBomQuote.vue'),
        meta: { adminContentFlush: true },
      },
      { path: 'legacy/parts', name: 'admin-legacy-parts', component: AdminParts },
      { path: 'legacy/settings', name: 'admin-legacy-settings', component: AdminSettings },
      // 스마트 BOM 모듈(docs/SMARTBOM_PARTNER_RFQ.md §3) — 헤더 모듈 스위처의 두 번째
      // 모듈. 라우트 이름 prefix 'admin-smartbom' 이 모듈 소속 판정 기준(admin/menu.ts).
      {
        path: 'legacy/smartbom',
        name: 'admin-legacy-smartbom',
        component: () => import('./pages/admin/AdminSmartbomCases.vue'),
      },
      {
        path: 'legacy/smartbom/cases/:id',
        name: 'admin-legacy-smartbom-case',
        component: () => import('./pages/admin/AdminSmartbomCase.vue'),
      },
      {
        path: 'legacy/smartbom/quotes',
        name: 'admin-legacy-smartbom-quotes',
        component: () => import('./pages/admin/AdminSmartbomQuotes.vue'),
      },
      {
        path: 'legacy/smartbom/orders',
        name: 'admin-legacy-smartbom-orders',
        component: () => import('./pages/admin/AdminSmartbomOrders.vue'),
      },
      {
        path: 'legacy/smartbom/pos',
        name: 'admin-legacy-smartbom-pos',
        component: () => import('./pages/admin/AdminSmartbomPos.vue'),
      },
      {
        path: 'legacy/smartbom/logistics',
        name: 'admin-legacy-smartbom-logistics',
        component: () => import('./pages/admin/AdminSmartbomLogistics.vue'),
      },
      {
        path: 'legacy/smartbom/claims',
        name: 'admin-legacy-smartbom-claims',
        component: () => import('./pages/admin/AdminSmartbomClaims.vue'),
      },
      {
        // 결제 후 부품 확인 요청(D43) 워크큐 — 처리 필요·고객 회신 대기·추가결제·환불·입고 대기
        path: 'legacy/smartbom/confirms',
        name: 'admin-legacy-smartbom-confirms',
        component: () => import('./pages/admin/AdminSmartbomConfirms.vue'),
      },
      {
        // 입고 스캔(D42)은 선적·배송의 통합 스캔 박스로 합쳤다 — 옛 링크·OAuth 복귀는 그대로 보낸다.
        path: 'legacy/smartbom/receiving',
        name: 'admin-legacy-smartbom-receiving',
        redirect: (to) => ({ name: 'admin-legacy-smartbom-logistics', query: to.query }),
      },
      {
        // 선적 리스트 QR 스캔 도착점(D24) — token은 식별자, 실제 접근은 관리자 가드.
        path: 'legacy/smartbom/packages/:code',
        name: 'admin-legacy-smartbom-package',
        component: () => import('./pages/admin/AdminSmartbomPackage.vue'),
      },
      {
        // 2026-08-06 통합 관리로 이동. 기존 북마크·외부 링크는 정식 경로로 보낸다.
        path: 'legacy/smartbom/partners',
        name: 'admin-legacy-smartbom-partners',
        redirect: { name: 'admin-legacy-partners' },
      },
      // ── PCB 협력 모듈(docs/PCB_PARTNER_TRACK.md P1) — 라우트 이름 prefix
      // 'admin-pcb' 가 모듈 소속 판정 기준(admin/menu.ts resolveAdminModuleKey).
      {
        path: 'legacy/pcb/cases',
        name: 'admin-legacy-pcb-cases',
        component: () => import('./pages/admin/AdminPcbCases.vue'),
      },
      {
        path: 'legacy/pcb/rfqs',
        name: 'admin-legacy-pcb-rfqs',
        component: () => import('./pages/admin/AdminPcbRfqs.vue'),
      },
      {
        path: 'legacy/pcb/orders',
        name: 'admin-legacy-pcb-orders',
        component: () => import('./pages/admin/AdminPcbOrders.vue'),
      },
      {
        path: 'legacy/pcb/pos',
        name: 'admin-legacy-pcb-pos',
        component: () => import('./pages/admin/AdminPcbPos.vue'),
      },
      {
        // 송금 워크큐(P3.11) — 지급 대기·부분 송금·협력사별 잔액
        path: 'legacy/pcb/remittances',
        name: 'admin-legacy-pcb-remittances',
        component: () => import('./pages/admin/AdminPcbRemittances.vue'),
      },
      {
        path: 'legacy/pcb/shipments',
        name: 'admin-legacy-pcb-shipments',
        component: () => import('./pages/admin/AdminPcbShipments.vue'),
      },
      {
        // PCB 고객 클레임(A/S 접수) 워크큐(P5) — SmartBOM 클레임 미러.
        path: 'legacy/pcb/claims',
        name: 'admin-legacy-pcb-claims',
        component: () => import('./pages/admin/AdminPcbClaims.vue'),
      },
      {
        // PCB Case QR 스캔 도착점 — token은 식별자, 접근은 관리자 가드와 API 인증이 담당.
        path: 'legacy/pcb/packages/:code',
        name: 'admin-legacy-pcb-package',
        component: () => import('./pages/admin/AdminPcbPackage.vue'),
      },
      {
        path: 'legacy/pcb/cases/:id',
        name: 'admin-legacy-pcb-case',
        component: () => import('./pages/admin/AdminPcbCase.vue'),
      },
    ],
  },
];

// 그누보드와 같은 도메인에서 /app 으로 마운트되므로 base 를 고정한다.
export const router = createRouter({
  history: createWebHistory('/app/'),
  routes,
});

// 접근 가드 — UX용. 실제 보안은 sp-node 가 JWT(isAdmin·mbId)를 검증한다.
router.beforeEach((to) => {
  const auth = useAuthStore();
  // 관리자 대리 접속 진입 — 파트너 관리의 [포털로 보기]가 `/partner?actAs=<조직 id>` 를 새 탭으로
  // 연다. 화면이 뜨기 전에(포털 조회가 나가기 전에) 조직을 기억하고 주소에서 표식을 걷는다.
  const actAs = to.query.actAs;
  if (typeof actAs === 'string' && to.path.startsWith('/partner')) {
    if (auth.me?.isAdmin === true) enterActAsPartner(actAs);
    const query = { ...to.query };
    delete query.actAs;
    return { path: to.path, query, hash: to.hash, replace: true };
  }
  if (to.meta.requiresAdmin) {
    if (!auth.isLoggedIn) return { name: 'home' };
    if (!auth.me?.isAdmin) return { name: 'home' };
    return true;
  }
  if (to.meta.requiresMember && !auth.isLoggedIn) {
    // 그누보드 로그인 왕복 — 로그인 후 원래 경로로 복귀(auth.bootstrap 이 JWT 재교환)
    window.location.href = loginUrl(appPath(to.fullPath));
    return false;
  }
  return true;
});
