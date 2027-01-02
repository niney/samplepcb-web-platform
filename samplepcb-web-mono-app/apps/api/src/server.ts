import Fastify from 'fastify';
import fastifyCors from '@fastify/cors';
import fastifyMultipart from '@fastify/multipart';
import fastifySensible from '@fastify/sensible';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import authPlugin from './plugins/auth';
import { healthRoutes } from './routes/health';
import { meRoutes } from './routes/me';
import { memberSignupRoutes } from './routes/member-signup';
import { pcbProjectRoutes } from './routes/pcb-projects';
import { pcbPricingRoutes } from './routes/pcb-pricing';
import { pcbThumbRoutes } from './routes/pcb-thumbs';
import { marketExpertRoutes } from './routes/market-experts';
import { marketProjectRoutes } from './routes/market-projects';
import { marketBidRoutes } from './routes/market-bids';
import { marketContractRoutes } from './routes/market-contracts';
import { marketSettingsRoutes } from './routes/market-settings';
import { adminPcbProjectRoutes } from './routes/admin-pcb-projects';
import { adminMemberRoutes } from './routes/admin-members';
import { adminOrderRoutes } from './routes/admin-orders';
import { adminSettingsRoutes } from './routes/admin-settings';
import { aiRoutes } from './routes/ai';
import { resumeDevDiagramQueue } from './lib/ai/dev-diagram-runner';
import { adminSlidesRoutes } from './routes/admin-slides';
import { adminSeoRoutes } from './routes/admin-seo';
import { adminBoardsRoutes } from './routes/admin-boards';
import { adminBomRoutes } from './routes/admin-bom';
import { adminPartsRoutes } from './routes/admin-parts';
import { adminBomQuoteRoutes } from './routes/admin-bom-quotes';
import { adminBomRfqRoutes } from './routes/admin-bom-rfqs';
import { adminBomPoRoutes } from './routes/admin-bom-pos';
import { adminBomReceivingRoutes } from './routes/admin-bom-receiving';
import { adminDigikeyRoutes, digikeyOauthCallbackRoutes } from './routes/admin-digikey';
import { adminBomOrderRoutes } from './routes/admin-bom-orders';
import { bomClaimRoutes } from './routes/bom-claims';
import { adminBomClaimRoutes } from './routes/admin-bom-claims';
import { bomConfirmRoutes } from './routes/bom-confirms';
import { adminBomConfirmRoutes } from './routes/admin-bom-confirms';
import { adminMailRoutes } from './routes/admin-mail';
import { adminDeleteAuditRoutes } from './routes/admin-delete-audits';
import { adminPartnerRoutes } from './routes/admin-partners';
import { adminPartnerPartRoutes } from './routes/admin-partner-parts';
import { partnerRfqRoutes } from './routes/partner-rfqs';
import { partnerPoRoutes } from './routes/partner-pos';
import { partnerMdPoRoutes } from './routes/partner-md-pos';
import { adminBomRemittanceRoutes } from './routes/admin-bom-remittances';
import { partnerAccessRoutes } from './routes/partner-access';
import { partnerChildRoutes } from './routes/partner-children';
import { partnerInviteRoutes } from './routes/partner-invite';
import { partnerPartRoutes } from './routes/partner-parts';
import { rfqReplyRoutes } from './routes/rfq-reply';
import { adminPcbRfqRoutes } from './routes/admin-pcb-rfqs';
import { partnerPcbRfqRoutes } from './routes/partner-pcb-rfqs';
import { pcbRfqReplyRoutes } from './routes/pcb-rfq-reply';
import { adminPcbPoRoutes } from './routes/admin-pcb-pos';
import { adminPcbRemittanceRoutes } from './routes/admin-pcb-remittances';
import { adminPcbEqReviewRoutes } from './routes/admin-pcb-eq-reviews';
import { pcbEqReviewRoutes } from './routes/pcb-eq-reviews';
import { adminPcbOrderRoutes } from './routes/admin-pcb-orders';
import { adminPcbCaseRoutes } from './routes/admin-pcb-cases';
import { adminPcbAsCaseRoutes } from './routes/admin-pcb-as-cases';
import { partnerPcbAsCaseRoutes } from './routes/partner-pcb-as-cases';
import { adminPcbClaimRoutes } from './routes/admin-pcb-claims';
import { pcbClaimRoutes } from './routes/pcb-claims';
import { partnerPcbPoRoutes } from './routes/partner-pcb-pos';
import { partnerPcbShipmentRoutes } from './routes/partner-pcb-shipments';
import { adminPcbPackageRoutes } from './routes/admin-pcb-packages';
import { bomRoutes } from './routes/bom';
import { bomQuoteRoutes } from './routes/bom-quotes';
import { bootstrapPartsIndex } from './es/sp-parts-index';
import { drainIndexQueue } from './lib/parts-ingest';
import { recoverSupplierResultArtifacts } from './lib/bom-part-data';
import { cleanupExpiredMailLogs } from './lib/mail-log';
import { eraseExpiredLeftProfiles } from './lib/member-profile';
import {
  CANCELED_QUOTE_CLEANUP_INTERVAL_MS,
  runCanceledQuoteCleanupSafely,
} from './lib/bom-quote-retention';
import { adminMarketExpertRoutes } from './routes/admin-market-experts';
import { adminMarketProjectRoutes } from './routes/admin-market-projects';
import { adminMarketContractRoutes } from './routes/admin-market-contracts';
import { adminMarketSettingsRoutes } from './routes/admin-market-settings';
import { developRequestRoutes } from './routes/develop-requests';
import { adminDevelopRequestRoutes } from './routes/admin-develop-requests';
import { adminDevelopSettingsRoutes } from './routes/admin-develop-settings';
import { adminDevelopQuoteRoutes } from './routes/admin-develop-quotes';
import { adminDevelopDocRoutes } from './routes/admin-develop-docs';
import { smartsmtInboundRoutes } from './routes/smartsmt-inbound';
import { smartsmtOrderRoutes } from './routes/smartsmt-orders';
import { pollSmartsmtReplay, smartsmtReplayPoll } from './lib/smartsmt-replay';
import { smtOrderRoutes } from './routes/smt-orders';
import { adminSmtRoutes } from './routes/admin-smt';
import { adminSmtEqRoutes } from './routes/admin-smt-eqs';
import { smtEqRoutes } from './routes/smt-eqs';
import { adminSmtClaimRoutes } from './routes/admin-smt-claims';
import { smtClaimRoutes } from './routes/smt-claims';
import { scheduleKoreaEximExchangeRateRefresh } from './lib/exchange-rate';
import { registerErrorHandler } from './lib/error-handler';
import { closeG5Pool } from './lib/g5-db';
import { prisma } from './lib/prisma';

const app = Fastify({ logger: true }).withTypeProvider<ZodTypeProvider>();

// Zod 를 req/res 검증 + 직렬화의 단일 진실원본으로 연결.
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);
// 예상하지 못한 예외의 원문(Prisma 경로·SQL 조각)을 응답에 싣지 않는다 — 라우트 등록 전에 건다.
registerErrorHandler(app);

// httpErrors/assert 등 유틸. 개발 시 web(:5173)과 api(:3333)는 다른 origin 이라 CORS 허용.
await app.register(fastifySensible);
await app.register(fastifyCors, { origin: true });
// 거버 zip 업로드 수신 (pcb-projects). 거버 최대 크기 여유 있게 100MB.
await app.register(fastifyMultipart, { limits: { fileSize: 100 * 1024 * 1024 } });

// 그누보드 발급 JWT 검증(데코레이터 authenticate 등록).
await app.register(authPlugin);

// nginx 가 /api → 이 서버로 프록시. 라우트 prefix '/api'.
await app.register(healthRoutes, { prefix: '/api' });
await app.register(meRoutes, { prefix: '/api' });
await app.register(memberSignupRoutes, { prefix: '/api' });
await app.register(pcbProjectRoutes, { prefix: '/api' });
// 레거시 가격 API 호환(무인증·계산 전용·저장 없음) — 거버 뷰어 실시간 표시가의
// 레거시 ↔ sp-node 스위칭 비교용. docs/pricing-engine-parity.md
await app.register(pcbPricingRoutes, { prefix: '/api' });
await app.register(pcbThumbRoutes, { prefix: '/api' });
// 재능마켓 — 전문가 등록·본인 관리·공개 프로필
await app.register(marketExpertRoutes, { prefix: '/api' });
// 재능마켓 — 프로젝트 의뢰·NDA·첨부·내 의뢰
await app.register(marketProjectRoutes, { prefix: '/api' });
// 재능마켓 — 입찰 제출·수정·철회·소유자 비교·채택
await app.register(marketBidRoutes, { prefix: '/api' });
// 재능마켓 — 계약(결제·납품·검수·취소·산출물)
await app.register(marketContractRoutes, { prefix: '/api' });
// 재능마켓 — 공개 설정(수수료율 읽기 전용)
await app.register(marketSettingsRoutes, { prefix: '/api' });
// AI 사전 검토서(실행·폴링) — docs/AI_DEV_REVIEW.md
await app.register(aiRoutes, { prefix: '/api' });
// 관리자 전용(requireAdmin) — 견적 관리 목록·상세·가격 확정·원본 다운로드
await app.register(adminPcbProjectRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 회원 관리 목록·상세·차단/레벨·회사명 프로필
await app.register(adminMemberRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 주문내역 목록·상세(읽기)
await app.register(adminOrderRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 설정(사업자정보 등, g5_shop_default 읽기/쓰기)
await app.register(adminSettingsRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 홈 메인 슬라이드 관리(g5_shop_banner '메인' read/write + 로컬 이미지)
await app.register(adminSlidesRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 페이지별 SEO 메타 관리(sp_seo read/write, 소비는 sp-php head.sub.php)
await app.register(adminSeoRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 게시판 관리(g5_board 설정 · 사용 안 함). 막는 일은 sp-php extend/sp_site_screens.extend.php
await app.register(adminBoardsRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — BOM 추출 + 공급사 검색 (sp-engine Python 프록시)
await app.register(bomRoutes, { prefix: '/api' });
await app.register(bomQuoteRoutes, { prefix: '/api' });
// 사내 서비스용 BOM API — 같은 라우트를 서비스 액터로 한 번 더 등록한다(docs/BOM_SERVICE_API.md).
// 인증 없이 열리므로 배포 시 nginx 에서 /api/svc 를 호출 서비스 IP 로 제한할 것.
await app.register(bomRoutes, { prefix: '/api/svc', actor: 'service' });
await app.register(bomQuoteRoutes, { prefix: '/api/svc', actor: 'service' });
await app.register(bomClaimRoutes, { prefix: '/api' });
// 결제 후 부품 확인 요청(D43) — 고객 회신·추가결제(주문 상세 브리지·마이페이지)
await app.register(bomConfirmRoutes, { prefix: '/api' });
await app.register(adminBomRoutes, { prefix: '/api/admin' });
await app.register(adminBomQuoteRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 협력사 RFQ 발송·현황·대리 입력 (docs/SMARTBOM_PARTNER_RFQ.md)
await app.register(adminBomRfqRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 협력사 발주서(D18)
await app.register(adminBomPoRoutes, { prefix: '/api/admin' });
// BOM 송금 원장(D48) — 협력사 발주서 1:N 송금
await app.register(adminBomRemittanceRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 입고 스캔(D42): 공급사 봉투 라벨 2D 바코드 → 발주 품목 입고 원장
await app.register(adminBomReceivingRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — DigiKey 3-legged OAuth 연결 상태·시작·해제(D42)
await app.register(adminDigikeyRoutes, { prefix: '/api/admin' });
// 무인증 — DigiKey OAuth 콜백(앱에 등록한 Redirect URI). state 가 맞을 때만 code 교환.
await app.register(digikeyOauthCallbackRoutes, { prefix: '/api' });
// 관리자 전용(requireAdmin) — 스마트 BOM 주문·결제(주문 축 파생, D19)
await app.register(adminBomOrderRoutes, { prefix: '/api/admin' });
// 배송·완료 후 고객 문제 접수와 관리자 완료·클레임 워크큐(D37)
await app.register(adminBomClaimRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 결제 후 부품 확인 요청(D43): Case 패널·워크큐·적용·정산
await app.register(adminBomConfirmRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 빠른 메일(§6.15): 템플릿 + Case 컨텍스트 발송·이력
await app.register(adminMailRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 삭제 기록(강제 삭제 + 자동 정리) · 취소 견적 자동 정리 상태·지금 실행
await app.register(adminDeleteAuditRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 공용 파트너(조직) 관리
await app.register(adminPartnerRoutes, { prefix: '/api/admin' });
// 협력사 보유 부품 원장(docs/PARTNER_PARTS.md) — 관리자 뒤처리 도구·대행 업로드
await app.register(adminPartnerPartRoutes, { prefix: '/api/admin' });
// 협력사 포털(requirePartner) — 받은 RFQ 워크큐·회신 + 받은 발주 확인
await app.register(partnerAccessRoutes, { prefix: '/api' });
// 하위 협력사 직접 관리(마스터딜러 포털) + 포털 초대 수락(공개 조회·로그인 수락)
await app.register(partnerChildRoutes, { prefix: '/api' });
await app.register(partnerInviteRoutes, { prefix: '/api' });
// 협력사 보유 부품 — 포털 공통 영역(part_sale capability 는 라우트가 매 요청 재확인)
await app.register(partnerPartRoutes, { prefix: '/api' });
await app.register(partnerRfqRoutes, { prefix: '/api' });
await app.register(partnerPoRoutes, { prefix: '/api' });
// 마스터딜러 하위 발주(D47) — 발주처·수주처 공용, 문서 단위 권한은 라우트가 판정
await app.register(partnerMdPoRoutes, { prefix: '/api' });
// 매직링크 무로그인 회신(§6.9) — 인증 = 토큰(메일함 소유), 권한은 RFQ 1건 스코프
await app.register(rfqReplyRoutes, { prefix: '/api' });
// PCB 파트너 트랙 P1(docs/PCB_PARTNER_TRACK.md) — 견적행 RFQ: 관리자·포털·매직링크
await app.register(adminPcbRfqRoutes, { prefix: '/api/admin' });
await app.register(partnerPcbRfqRoutes, { prefix: '/api' });
await app.register(pcbRfqReplyRoutes, { prefix: '/api' });
// PCB 파트너 트랙 P2 — 발주서·EQ 5단계(관리자 승인/반려 + 포털 진행·MD 하위 발주)
await app.register(adminPcbPoRoutes, { prefix: '/api/admin' });
await app.register(adminPcbOrderRoutes, { prefix: '/api/admin' });
// PCB 송금 원장(P3.11) — 지급 워크큐·협력사별 잔액·증빙
await app.register(adminPcbRemittanceRoutes, { prefix: '/api/admin' });
// PCB EQ 고객 확인(P4.1) — 관리자 요청 발송 + 고객 승인/반려(소비처 = sp-php 주문내역)
await app.register(adminPcbEqReviewRoutes, { prefix: '/api/admin' });
await app.register(pcbEqReviewRoutes, { prefix: '/api' });
// PCB 진행현황(구간 조감) + 역할별 대기 큐(요청 대기·발주 대기)
await app.register(adminPcbCaseRoutes, { prefix: '/api/admin' });
await app.register(adminPcbAsCaseRoutes, { prefix: '/api/admin' });
await app.register(partnerPcbAsCaseRoutes, { prefix: '/api' });
await app.register(adminPcbClaimRoutes, { prefix: '/api/admin' });
await app.register(pcbClaimRoutes, { prefix: '/api' });
await app.register(partnerPcbPoRoutes, { prefix: '/api' });
// PCB 보내기 보드(§9 묶음 재구성) — 선반·박스 담기(발송 문서 자체는 발주서 경유 라우트)
await app.register(partnerPcbShipmentRoutes, { prefix: '/api' });
// PCB Case QR — 관리자 라벨 재인쇄·스캔 조회(고객 신원은 이 관리자 경계에서만 노출).
await app.register(adminPcbPackageRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 부품 카탈로그 검색(ES sp-parts) + 상세(DB sp_part*)
await app.register(adminPartsRoutes, { prefix: '/api/admin' });
// 관리자 전용(requireAdmin) — 재능마켓: 전문가 심사·프로젝트 모니터·설정·파일
await app.register(adminMarketExpertRoutes, { prefix: '/api/admin' });
await app.register(adminMarketProjectRoutes, { prefix: '/api/admin' });
await app.register(adminMarketContractRoutes, { prefix: '/api/admin' });
await app.register(adminMarketSettingsRoutes, { prefix: '/api/admin' });
// 개발의뢰(/develop, sp-develop — docs/DEVELOP_FLOW.md) — 회원(소유자만) · 관리자 워크큐·AI 초안·견적·문서·설정
// 2026-09-10 G(수행관리 프로토타입) 제거 — C 구현이 정본 경로(/api/develop, /api/admin/develop)를 쓴다.
await app.register(developRequestRoutes, { prefix: '/api' });
await app.register(adminDevelopRequestRoutes, { prefix: '/api/admin' });
await app.register(adminDevelopQuoteRoutes, { prefix: '/api/admin' });
await app.register(adminDevelopSettingsRoutes, { prefix: '/api/admin' });
await app.register(adminDevelopDocRoutes, { prefix: '/api/admin' });
// SmartSMT 연동(docs/SMARTSMT_INTEGRATION.md) — SmartSMT 서버가 부르는 견적서 수신 주소.
// 회원 JWT 가 아니라 SmartSMT 전용 토큰(HS256 2분, SMARTSMT_SHARED_SECRET)으로 인증하고, 미설정이면 503 으로 닫는다.
await app.register(smartsmtInboundRoutes, { prefix: '/api' });
// SmartSMT 가 의뢰를 읽어 가는 주소(같은 토큰) · 고객 본인의 SMT 의뢰 목록(회원 JWT) — docs/SMARTSMT_INTEGRATION.md §10
await app.register(smartsmtOrderRoutes, { prefix: '/api' });
await app.register(smtOrderRoutes, { prefix: '/api' });
await app.register(smtEqRoutes, { prefix: '/api' });
await app.register(smtClaimRoutes, { prefix: '/api' });
// 관리자 전용(requireAdmin) — SmartSMT 견적서 가져오기(주문 번호로 SmartSMT 에서 당겨 온다)
await app.register(adminSmtRoutes, { prefix: '/api/admin' });
await app.register(adminSmtEqRoutes, { prefix: '/api/admin' });
await app.register(adminSmtClaimRoutes, { prefix: '/api/admin' });

// ES sp-parts 부트스트랩 + 색인 실패 큐 드레인 — ES 다운이어도 앱은 뜬다(검색만 축퇴).
// 기동 시 1회에 그치면 장기 실행 서버의 일시 실패가 재시작 전까지 남으므로 1분마다 수렴시킨다.
let partsIndexDrainRunning = false;
async function drainPartsIndexQueue(): Promise<void> {
  if (partsIndexDrainRunning) return;
  partsIndexDrainRunning = true;
  try {
    await bootstrapPartsIndex(app.log);
    const result = await drainIndexQueue();
    if (result.drained > 0) {
      app.log.info(`sp-parts 색인 큐 드레인: ${String(result.drained)}건 (잔여 ${String(result.remaining)})`);
    }
    // poison 행은 분당 최대 1줄이라 스팸이 아니다. 신규 변경 인제스트가 자동 부활시키므로 운영 경고로 남긴다.
    if (result.dead > 0) {
      app.log.warn(
        `sp-parts 색인 큐 dead-letter ${String(result.dead)}건 — 신규 변경 인제스트 시 자동 부활, 그 외는 수동 정리 필요`,
      );
    }
  } catch (error) {
    app.log.warn(`sp-parts 색인 큐 드레인 실패: ${String(error)}`);
  } finally {
    partsIndexDrainRunning = false;
  }
}

void drainPartsIndexQueue();
const partsIndexDrainTimer = setInterval(() => void drainPartsIndexQueue(), 60_000);
partsIndexDrainTimer.unref();

// 공급사 결과는 DB에 압축 보존되므로 요청·프로세스 수명과 무관하게 후처리를 재개한다.
// 한 번에 10건을 직렬 처리해 운영 DB와 ES에 복구 트래픽이 몰리지 않게 한다.
let partDataRecoveryRunning = false;
async function recoverPartData(): Promise<void> {
  if (partDataRecoveryRunning) return;
  partDataRecoveryRunning = true;
  try {
    const result = await recoverSupplierResultArtifacts(app.log);
    if (result.completed > 0 || result.scheduled > 0) {
      app.log.info({ ...result }, '부품 정보 백그라운드 복구 실행');
    }
    if (result.dead > 0) {
      app.log.warn({ ...result }, '부품 정보 백그라운드 복구 한도 초과');
    }
  } catch (error) {
    app.log.warn({ err: String(error) }, '부품 정보 백그라운드 복구 워커 실패');
  } finally {
    partDataRecoveryRunning = false;
  }
}

void recoverPartData();
const partDataRecoveryTimer = setInterval(() => void recoverPartData(), 30_000);
partDataRecoveryTimer.unref();

// 발송 이력 보존 기간 정리 — sp_config mail_log_retention_days(기본 180일, 0=무제한).
// 청크 삭제(회당 최대 5만 행)라 6시간 주기면 잔여도 금방 소진된다(docs/MAIL_LOG.md).
let mailLogCleanupRunning = false;
async function cleanupMailLogHistory(): Promise<void> {
  if (mailLogCleanupRunning) return;
  mailLogCleanupRunning = true;
  try {
    const removed = await cleanupExpiredMailLogs(app.log);
    if (removed > 0) {
      app.log.info({ removed }, '발송 이력 보존 기간 경과 행 정리');
    }
  } finally {
    mailLogCleanupRunning = false;
  }
}

void cleanupMailLogHistory();
const mailLogCleanupTimer = setInterval(() => void cleanupMailLogHistory(), 6 * 3_600_000);
mailLogCleanupTimer.unref();

// 탈퇴한 지 5년이 지난 회원의 회사 정보 정리 — 가입 화면에 적은 보유기간을 지킨다.
async function cleanupLeftProfiles(): Promise<void> {
  try {
    const removed = await eraseExpiredLeftProfiles(app.log);
    if (removed > 0) app.log.info({ removed }, '보존 기간이 지난 탈퇴 회원의 회사 정보 정리');
  } catch (err) {
    app.log.error({ err }, '탈퇴 회원 회사 정보 정리 실패');
  }
}
void cleanupLeftProfiles();
setInterval(() => void cleanupLeftProfiles(), 24 * 3_600_000).unref();

// 취소 견적 보존 기간 정리 — 고객에게 고지한 삭제 예정 시각이 지난 취소 견적을 관리자 강제 삭제와
// 같은 경로로 지운다(sp_config bom_canceled_quote_retention_days, 기본 30일, 0=꺼짐).
// 시작 때 한 번 + 6시간마다. 중복 실행 방지와 실행 요약 기록은 lib/bom-quote-retention.ts 가 맡는다.
void runCanceledQuoteCleanupSafely(app.log);
const canceledQuoteCleanupTimer = setInterval(
  () => void runCanceledQuoteCleanupSafely(app.log),
  CANCELED_QUOTE_CLEANUP_INTERVAL_MS,
);
canceledQuoteCleanupTimer.unref();

// SmartSMT 견적서 되받기 — 개발 전용(docs/SMARTSMT_INTEGRATION.md §13.11). 로컬 개발기는 SmartSMT 의 전송을 받지 못하므로
// 개발 서버가 받아 둔 것을 주기적으로 읽어 와 다시 받는다. SMARTSMT_REPLAY_POLL=1 과 주소 · 회원이 설정된 곳에서만 돈다
// (운영 · 개발 서버에는 넣지 않는다 — 설정이 없으면 타이머도 만들지 않는다).
const smartsmtReplay = smartsmtReplayPoll();
if (smartsmtReplay !== null) {
  let smartsmtReplayRunning = false;
  const runSmartsmtReplay = async (): Promise<void> => {
    if (smartsmtReplayRunning) return;
    smartsmtReplayRunning = true;
    try {
      await pollSmartsmtReplay(app.log, smartsmtReplay);
    } catch (error) {
      app.log.warn({ err: String(error) }, 'smartsmt: 되받기 폴러 실패');
    } finally {
      smartsmtReplayRunning = false;
    }
  };
  app.log.info({ everySeconds: smartsmtReplay.intervalMs / 1_000 }, 'smartsmt: 되받기 폴러 켜짐 (개발 전용)');
  void runSmartsmtReplay();
  setInterval(() => void runSmartsmtReplay(), smartsmtReplay.intervalMs).unref();
}

// 놓친 Promise 거절 하나가 프로세스를 내리지 않게 한다. 핸들러가 없으면 Node 는 거절을
// 예외로 승격해 종료하는데(기본 --unhandled-rejections=throw), 이 서버에는 응답 뒤에
// 이어지는 fire-and-forget 호출(메일·치유·정리)이 많아 DB 순단 한 번이 진행 중인 요청과
// 인메모리 폴러를 전부 끊는다. 원인은 로그에 남긴다 — uncaughtException 은 건드리지 않는다
// (상태를 믿을 수 없으므로 종료 후 systemd 재기동이 맞다).
process.on('unhandledRejection', (reason) => {
  app.log.error({ err: reason }, 'unhandled promise rejection');
});

// 종료 신호(systemctl restart·배포·Ctrl+C) — 새 요청을 막고 진행 중인 요청을 마친 뒤
// DB 연결을 닫는다. 타이머·폴러는 unref 라 종료를 막지 않는다. 15초 안에 못 끝내면
// 강제 종료한다(systemd TimeoutStopSec 기본 90초보다 짧게).
let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, '종료 신호 수신 — 진행 중인 요청을 마치고 내린다');
  const force = setTimeout(() => {
    app.log.error('종료 대기 시간 초과 — 강제 종료');
    process.exit(1);
  }, 15_000);
  force.unref();
  try {
    await app.close();
    await Promise.allSettled([prisma.$disconnect(), closeG5Pool()]);
    process.exit(0);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}
process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

try {
  // 기본은 로컬 전용(127.0.0.1). nginx(443)가 같은 호스트에서 /api 를 프록시하므로
  // 0.0.0.0(외부/인터넷 노출)은 불필요하다. 컨테이너 등 외부 바인딩이 필요하면
  // 환경변수 HOST=0.0.0.0 으로 override.
  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen({ port: Number(process.env.PORT ?? 3333), host });
  scheduleKoreaEximExchangeRateRefresh(app.log);
  // 정밀 구성도 큐 복구 — 재시작 전에 queued/running 이던 의뢰를 다시 태운다(docs/AI_DEV_REVIEW.md §13.5).
  void resumeDevDiagramQueue(app.log).then((n) => {
    if (n > 0) app.log.info({ resumed: n }, 'dev diagram queue resumed');
  });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
