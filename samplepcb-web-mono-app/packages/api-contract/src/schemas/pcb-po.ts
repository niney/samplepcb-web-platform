import { z } from 'zod';
import { DateOnly } from './common';
import { ADMIN_PCB_CASE_ORIGINS, AdminSmtTag } from './smartsmt-shop-order';
import { PartnerPcbEqRound, PcbEqCommentTranslation, PcbPoEqAiSummary, PcbPoEqReviewSummary } from './pcb-eq-review';
import type { PcbEqCommentTranslationType } from './pcb-eq-review';
import { AdminPcbRfqView, PartnerPcbSpecFile } from './pcb-rfq';
import { BomInvoiceData, BomShipmentMode, BomShipmentStatus, ShipmentTransport, bomShipmentNextStatus } from './bom-po';
import type { BomShipmentModeType, BomShipmentStatusType } from './bom-po';

// ── PCB 파트너 트랙 — sp_pcb_po 계약(P2) ─────────────────────────────────────
// 설계 정본: docs/PCB_PARTNER_TRACK.md §5.2-2·§5.2-3. 발주서 status 가 EQ·생산
// 5단계 진행 머신을 겸한다(레거시 승계 — 별도 컬럼 없음). 전이·되돌리기 사전이
// FE 라벨과 서버 검증의 단일 정본이다(레거시 pcbEqWorkflow.ts 대응, D4 영문 코드).

export const PCB_PO_STATUSES = [
  'issued',
  'eq_requested',
  'eq_done',
  'producing',
  'produced',
] as const;
export type PcbPoStatusType = (typeof PCB_PO_STATUSES)[number];
export const PcbPoStatus = z.enum(PCB_PO_STATUSES);

// 발주 이행 방식 — 조직 역할이 아니라 **발주 건별 박제값**이다. 같은 MD 조직도 어떤 건은
// 직접 제작(self), 다른 건은 하위 협력사 위임(delegated)으로 처리할 수 있다.
export const PCB_PO_FULFILLMENT_MODES = ['self', 'delegated'] as const;
export type PcbPoFulfillmentModeType = (typeof PCB_PO_FULFILLMENT_MODES)[number];
export const PcbPoFulfillmentMode = z.enum(PCB_PO_FULFILLMENT_MODES);
export const PCB_PO_FULFILLMENT_MODE_LABELS = {
  self: '직접 제작',
  delegated: '하위 협력사 위임',
} as const satisfies Record<PcbPoFulfillmentModeType, string>;

// ── 공정 트랙 — 같은 5단계를 무엇이라 부르고 무엇을 요구하는가 ────────────────
// 메탈마스크(스텐실)에는 EQ(제조 확인 질의) 왕복이 없다. 대신 협력사가 **고객문의사항을
// 적고 좌표파일을 올리면 관리자가 확인**하고 지나간다(사용자 결정 2026-08-16).
//
// 그래서 status 5단계는 **건드리지 않는다** — 칸의 개수도 주체도 순서도 같기 때문이다.
// 갈리는 것은 ①그 칸에서 무엇을 반드시 내야 하는가 ②뭐라고 부르는가, 둘뿐이다.
// 상태를 포크하면 워크큐 탭·파생 12단계·선적 게이팅·MD 미러·메일·e2e 31본이 통째로
// 두 벌이 된다. 트랙은 그 전부를 하나로 둔 채 라벨과 게이트만 가른다.
export const PCB_PO_TRACKS = ['eq', 'stencil'] as const;
export type PcbPoTrackType = (typeof PCB_PO_TRACKS)[number];
export const PcbPoTrack = z.enum(PCB_PO_TRACKS);

/** 견적 제품군(sp_order_spec.category) → 공정 트랙. 판정은 **서버 한 곳**에서만 하고
 *  화면에는 파생된 track 을 실어 보낸다(같은 규칙을 두 곳에 두면 반드시 어긋난다). */
export const resolvePcbPoTrack = (category: string | null | undefined): PcbPoTrackType =>
  category === 'metalMask' ? 'stencil' : 'eq';

/** 상태 라벨 — **트랙별 2벌**. flat 사전을 남기지 않는 이유: 남기면 새 화면이 그걸 집어
 *  스텐실 발주에 'EQ 승인요청'을 써도 타입이 통과한다(조용히 틀린다). */
export const PCB_PO_STATUS_LABELS = {
  eq: {
    issued: '발주접수',
    eq_requested: 'EQ 승인요청',
    eq_done: 'EQ 완료',
    producing: '생산시작',
    produced: '생산완료',
  },
  stencil: {
    issued: '발주접수',
    eq_requested: '확인 요청',
    eq_done: '확인 완료',
    producing: '생산시작',
    produced: '생산완료',
  },
} as const satisfies Record<PcbPoTrackType, Record<PcbPoStatusType, string>>;

export const pcbPoStatusLabel = (status: PcbPoStatusType, track: PcbPoTrackType): string =>
  PCB_PO_STATUS_LABELS[track][status];

// 결제조건은 협력사 문서에 그대로 보이는 문자열이라 기존 자유 입력을 유지한다. 그중
// 송금 예정일을 자동/직접 결정하는 두 표준값만 계약 상수로 공유해 화면과 서버의 문자열
// 비교가 어긋나지 않게 한다.
export const PCB_PAYMENT_TERM_NET_7 = 'NET 7 DAYS';
export const PCB_PAYMENT_TERM_CUSTOM_DATE = 'CUSTOM PAYMENT DATE';
export const PCB_PAYMENT_TERM_OPTIONS = [
  'T/T in Advance',
  'NET30 DAYS',
  '50% PRE-PAID',
  PCB_PAYMENT_TERM_NET_7,
  PCB_PAYMENT_TERM_CUSTOM_DATE,
] as const;

// EQ 역할 — RECEIVER=수주 조직(MD 하위 트랙은 MD 가 fallback 대행 가능),
// ORDERER=항상 루트 관리자(§6 D3 — 레거시 실코드 승계, MD 는 승인자가 아니라 다리).
export const PCB_EQ_ROLES = ['RECEIVER', 'ORDERER'] as const;
export type PcbEqRoleType = (typeof PCB_EQ_ROLES)[number];
export const PCB_EQ_ROLE_LABELS = {
  RECEIVER: '수주 협력사',
  ORDERER: '관리자',
} as const satisfies Record<PcbEqRoleType, string>;

export interface PcbEqForwardAction {
  actor: PcbEqRoleType;
  to: PcbPoStatusType;
  label: string;
  /** 반려 지원(ORDERER) — 반려 시 복귀 상태. */
  rejectTo?: PcbPoStatusType;
}

/** 정방향 전이 사전 — 종점(produced)은 null. */
export const PCB_EQ_FORWARD: Record<PcbPoStatusType, PcbEqForwardAction | null> = {
  issued: { actor: 'RECEIVER', to: 'eq_requested', label: 'EQ 승인요청' },
  eq_requested: { actor: 'ORDERER', to: 'eq_done', label: 'EQ 승인', rejectTo: 'issued' },
  eq_done: { actor: 'RECEIVER', to: 'producing', label: '생산 시작' },
  producing: { actor: 'RECEIVER', to: 'produced', label: '생산 완료' },
  produced: null,
};

export interface PcbEqRevertAction {
  actor: PcbEqRoleType; // 그 상태로 진입시킨 주체만 한 칸 되돌릴 수 있다
  to: PcbPoStatusType;
  label: string;
}

/** 역방향(한 칸) 사전 — issued 는 시작 상태라 null. */
export const PCB_EQ_REVERT: Record<PcbPoStatusType, PcbEqRevertAction | null> = {
  issued: null,
  eq_requested: { actor: 'RECEIVER', to: 'issued', label: 'EQ 요청 취소' },
  eq_done: { actor: 'ORDERER', to: 'eq_requested', label: '승인 취소' },
  producing: { actor: 'RECEIVER', to: 'eq_done', label: '생산시작 취소' },
  produced: { actor: 'RECEIVER', to: 'producing', label: '생산완료 취소' },
};

/**
 * 추가 EQ 요청(D20 후속, 2026-10-11 사용자 결정) — EQ 승인 뒤 협력사가 고객 회신을 읽고
 * "더 확인할 것이 있다"며 EQ 를 다시 여는 전이. 되돌리기 사전(PCB_EQ_REVERT)과 **다른 축**이다:
 * 되돌리기는 "그 상태로 들어가게 한 주체가 한 칸 물린다"이고(eq_done 은 관리자의 승인 취소),
 * 이것은 RECEIVER 가 승인된 건을 처음(issued)으로 돌려 수정한 EQ 를 올리고 다시 승인요청한다.
 * **사유 필수**(관리자에게 메일로 간다) · **생산 시작 전(eq_done)에만** — 생산이 시작된 뒤는 EQ 가
 * 아니라 A/S·클레임의 일이다.
 */
export const PCB_EQ_REOPEN = {
  actor: 'RECEIVER',
  from: 'eq_done',
  to: 'issued',
  label: '추가 EQ 요청',
} as const satisfies { actor: PcbEqRoleType; from: PcbPoStatusType; to: PcbPoStatusType; label: string };

/**
 * 이 발주서에서 추가 EQ 요청을 할 수 있는가 — **상태와 트랙**만 본다(주체·위임 가드는 서버).
 * 스텐실은 안 된다: 확인 완료 순간 좌표파일이 고객 주문내역에 공개되고 "그 뒤로 바뀌지 않는다"가
 * 약속이다(고객이 그 파일로 SMT 설비를 잡는다). 좌표를 고쳐야 하면 관리자의 확인 취소로만 되돌린다.
 * 전이 사전은 트랙으로 가르지 않는다 — 이것은 좌표파일 필수와 같은 **트랙별 문턱**이다.
 */
export const canReopenPcbEq = (status: PcbPoStatusType, track: PcbPoTrackType): boolean =>
  status === PCB_EQ_REOPEN.from && track === 'eq';

/** 추가 EQ 요청 본문 — 협력사 포털과 관리자 대행이 같다. */
export const PcbEqReopenBody = z.object({
  /** 무엇을 더 확인해야 하는지 — 관리자 메일·Case 행·타임라인에 그대로 나온다. */
  reason: z.string().trim().min(2).max(2000),
});
export type PcbEqReopenBodyType = z.infer<typeof PcbEqReopenBody>;

// 스텐실 트랙의 버튼 문구 — 전이 사전(PCB_EQ_FORWARD/REVERT)은 **주체·순서의 정본**이라
// 트랙으로 갈리지 않는다(갈리면 서버 검증이 두 벌이 된다). 갈리는 건 사람이 읽는 문구뿐이라
// 여기서 덮어쓴다. 없는 키는 EQ 문구 그대로 쓴다(생산시작·생산완료는 두 트랙이 같은 말).
const STENCIL_FORWARD_LABELS: Partial<Record<PcbPoStatusType, string>> = {
  issued: '확인 요청',
  eq_requested: '확인 완료',
};
const STENCIL_REVERT_LABELS: Partial<Record<PcbPoStatusType, string>> = {
  eq_requested: '확인 요청 취소',
  eq_done: '확인 취소',
};

export const pcbEqForwardLabel = (from: PcbPoStatusType, track: PcbPoTrackType): string => {
  const base = PCB_EQ_FORWARD[from];
  if (base === null) return '';
  return (track === 'stencil' ? STENCIL_FORWARD_LABELS[from] : undefined) ?? base.label;
};

export const pcbEqRevertLabel = (from: PcbPoStatusType, track: PcbPoTrackType): string => {
  const base = PCB_EQ_REVERT[from];
  if (base === null) return '';
  return (track === 'stencil' ? STENCIL_REVERT_LABELS[from] : undefined) ?? base.label;
};

/** 반려 액션의 이름 — 스텐실은 '보완 요청'이다(잘못 온 좌표를 돌려보내는 유일한 문이라
 *  반려라는 말이 과하다). Case 버튼(본행·MD 하위행)·반려 모달·서버 409 가 같은 말을 쓴다
 *  (같은 단어를 화면마다 손으로 적으면 하나만 고쳐진다 — isPcbEqRejectionEvent 교훈). */
export const pcbEqRejectActionLabel = (track: PcbPoTrackType): string =>
  track === 'stencil' ? '보완 요청' : '반려';

// EQ 첨부 종류 — eq(질의서)·working(작업 파일). 저장은 sp_file(refType 'sp_pcb_po_eq').
// eq·working 은 **협력사 → 관리자** 산출물(질의서·작업 데이터)이고, reply 는 그 반대
// 방향 — 관리자가 반려하며 돌려보내는 회신 첨부(수정지시 도면·마크업)다. 방향을 종류로
// 가르는 이유는 isLatest 가 **종류별**로 계산되기 때문이다: 같은 칸에 섞으면 관리자가 올린
// 지시서가 협력사의 최신 작업도면을 밀어내고, 다음 승인 때 자기 파일을 '협력사 최신 도면'
// 으로 보고 승인하게 된다(EQ 는 생산의 근거 서류라 그대로 만들어진다).
// coord(부품 좌표)는 **스텐실 트랙의 필수 산출물**이다. eq·working 과 같은 방향(협력사 →
// 관리자)·같은 잠금 규칙이지만 종류를 따로 두는 이유는 셋이다: ①필수 게이트가 이 종류만
// 센다 ②고객에게 열리는 유일한 종류다(아래 CUSTOMER_VISIBLE) ③isLatest 가 종류별이라
// 섞으면 좌표파일이 질의서에 밀려 최신 자리를 잃는다.
// inquiry(문의 사진)는 **고객문의사항에 곁들이는 선택 첨부**다(스텐실 트랙, 2026-08-17).
// 문의가 "이 부분이요"를 말로 다 못 하니 사진이 붙는다 — 여러 장이 전부 유효한 **누적**
// 종류라, 최신 1건만 남기는 버전 관례(isLatest)에서 예외다(orderPcbEqFiles 참조).
export const PCB_EQ_FILE_TYPES = ['eq', 'working', 'reply', 'coord', 'inquiry'] as const;
export type PcbEqFileTypeType = (typeof PCB_EQ_FILE_TYPES)[number];
export const PcbEqFileType = z.enum(PCB_EQ_FILE_TYPES);

export const PCB_EQ_FILE_LABELS = {
  eq: 'EQ 질의서',
  working: 'Working 데이터',
  reply: '관리자 회신',
  coord: '좌표파일',
  inquiry: '문의 사진',
} as const satisfies Record<PcbEqFileTypeType, string>;

/** 고객이 (통보 없이) 열람할 수 있는 EQ 첨부 종류 — 좌표파일 하나뿐이다.
 *  eq·working 은 협력사 산출물이라 협력사명·로고가 박혀 있을 수 있고, reply 는 내부
 *  수정지시다. 공급망 비노출은 이 트랙의 관례다(P4.1 · 여정 43호). */
export const PCB_EQ_CUSTOMER_VISIBLE_FILE_TYPES: readonly PcbEqFileTypeType[] = ['coord'];

/** multipart 폼 필드(문자열)를 종류로 좁힌다 — 모르는 값은 null(호출부가 400). */
export const asPcbEqFileType = (v: unknown): PcbEqFileTypeType | null =>
  typeof v === 'string' && (PCB_EQ_FILE_TYPES as readonly string[]).includes(v)
    ? (v as PcbEqFileTypeType)
    : null;

/**
 * 지금 이 종류의 첨부를 올리거나 지울 수 있는가 — 관리자·협력사 라우트가 같은 사전을 쓴다.
 *
 * 협력사 산출물(eq·working·coord·inquiry)은 **승인요청 뒤 잠긴다**(EQ_LOCKED): 관리자가 검토하는
 * 동안 근거 서류가 바뀌면 무엇을 보고 승인했는지가 사라진다. 반면 관리자 회신(reply)은 **승인
 * 요청을 받은 상태에서도 붙일 수 있어야 한다** — 받아 보고 "이걸 고쳐 달라"고 말하는 그 순간이
 * 곧 eq_requested 이기 때문이다. 생산이 시작된 뒤(eq_done~)에는 양쪽 다 닫힌다.
 *
 * 좌표파일(coord)이 이 잠금을 그대로 따르는 것은 **고객 열람의 전제**이기도 하다: 확인이
 * 끝난 뒤로는 파일이 영구히 못 바뀌므로, 고객이 내려받은 좌표가 나중에 달라지지 않는다.
 */
export const canEditPcbEqFile = (
  fileType: PcbEqFileTypeType,
  status: PcbPoStatusType,
): boolean =>
  fileType === 'reply' ? status === 'issued' || status === 'eq_requested' : status === 'issued';

/**
 * 이 EQ 첨부가 **기록으로 굳었는가** — 굳은 파일은 발주가 발주접수로 돌아와도 지울 수 없다
 * (2026-10-11 사용자 결정). 추가 EQ 요청(D20 후속)이 생기면서 `issued` 가 "아직 아무것도 안 낸
 * 상태"가 아니게 됐다: 승인된 건을 다시 열면 [[canEditPcbEqFile]] 만으로는 **이미 승인된 1차 EQ
 * 파일까지** 지워진다 — 그 파일은 고객에게 보낸 문항의 근거이고 관리자가 승인한 서류다.
 *
 * 굳는 조건(협력사 산출물만 — 관리자 회신 reply 는 대상이 아니다):
 *  ① 그 파일이 올라온 **뒤에** EQ 승인(`eq_requested → eq_done`)이 한 번이라도 있었다
 *  ② 고객에게 나간 문항형 회차의 근거 첨부(sourceFileIds)다
 * 반려·요청 취소만 거친 파일은 굳지 않는다 — 잘못 올린 파일은 지금처럼 지우고 다시 올린다.
 * 스텐실은 대상이 아니다(메탈마스크는 건드리지 않는다 — R-4).
 */
export const isPcbEqFileRecord = (
  file: { fileId: number; fileType: string; uploadedAt: string },
  history: readonly { at: string; fromStatus: string; toStatus: string }[],
  sentSourceFileIds: ReadonlySet<number>,
  track: PcbPoTrackType,
): boolean => {
  if (track !== 'eq' || file.fileType === 'reply') return false;
  if (sentSourceFileIds.has(file.fileId)) return true;
  // 둘 다 toISOString() 이라 사전식 비교가 곧 시각 비교다.
  return history.some(
    (e) => e.fromStatus === 'eq_requested' && e.toStatus === 'eq_done' && e.at > file.uploadedAt,
  );
};

/** 굳은 파일 삭제 409(`FILE_RECORD_LOCKED`) 문구 — 포털·관리자 대행이 같은 문장을 쓴다. */
export const PCB_EQ_FILE_RECORD_MESSAGE =
  '이미 승인됐거나 고객 확인에 쓰인 파일은 지울 수 없습니다 — 새 파일을 올리면 이전 파일로 접힙니다.';

/** 스텐실 트랙의 제출(발주접수 → 확인 요청) 필수 요건 — 못 채운 것을 코드로 돌려준다.
 *  화면과 서버가 같은 함수를 쓴다(서버가 정본, 화면은 버튼을 미리 잠그는 용도).
 *  고객문의사항(note)은 **선택**이다(사용자 결정 2026-08-17 — 물어볼 것이 없는 주문이
 *  더 많다). 필수는 좌표파일 하나 — 이것이 없으면 고객 화면이 빈자리가 된다.
 *  SMT 의뢰의 메탈마스크는 좌표파일도 선택이다(coordRequired false, docs/SMARTSMT_INTEGRATION.md §19) —
 *  그 파일을 내려받을 고객 화면이 없고, 조립에 쓰는 좌표는 의뢰의 CPL 이다. 어느 쪽인지는 서버가 정한다. */
export type PcbStencilSubmitBlockerType = 'COORD_FILE_REQUIRED';

export const PCB_STENCIL_SUBMIT_BLOCKER_MESSAGES = {
  COORD_FILE_REQUIRED: '좌표파일을 첨부해 주세요.',
} as const satisfies Record<PcbStencilSubmitBlockerType, string>;

export const pcbStencilSubmitBlockers = (
  files: readonly { fileType: string }[],
  coordRequired: boolean,
): PcbStencilSubmitBlockerType[] =>
  !coordRequired || files.some((f) => f.fileType === 'coord') ? [] : ['COORD_FILE_REQUIRED'];

export const PcbEqFileView = z.object({
  fileId: z.number(),
  name: z.string(),
  size: z.number(),
  fileType: PcbEqFileType,
  uploadedBy: z.string().nullable(), // ADMIN|PARTNER|MASTER_DEALER
  uploadedAt: z.string(),
  /** 같은 종류(eq/working/reply) 중 가장 나중에 올라온 1건 — 여정 22호. orderPcbEqFiles 가 정한다. */
  isLatest: z.boolean(),
  /** 직전 EQ 반려 뒤에 올라온 파일(=보완분). 반려 이력이 없으면 전부 false. */
  afterReject: z.boolean(),
  /** 기록으로 굳은 파일 — 승인된 적이 있거나 고객에게 나간 회차의 근거였다. 지울 수 없다
   *  ([[isPcbEqFileRecord]], 서버가 채운다). 새 파일을 올리면 이 파일은 '이전'으로 접힌다. */
  locked: z.boolean(),
});
export type PcbEqFileViewType = z.infer<typeof PcbEqFileView>;

/**
 * EQ 첨부를 **최신 우선**으로 정리한다(여정 22호 교정).
 *
 * 협력사가 같은 종류를 다시 올려도 이전 파일은 지우지 않는다 — 다층 보드처럼 여러 장을
 * 올리는 실무가 있고, 덮어쓰기는 되돌릴 수 없다(선적 첨부와 규칙이 다른 이유). 대신
 * **어느 것이 최신인지**를 여기서 한 번 정해 관리자 Case·고객확인 패널·협력사 포털이 같은
 * 답을 하게 한다. 그러지 않으면 관리자가 늘어선 버튼 중 **맨 앞(=가장 오래된 것)**을 눌러
 * 옛 도면을 보고 승인한다 — EQ 는 생산의 근거 서류라 그대로 만들어진다.
 *
 * '가장 나중'은 fileId 로 정한다 — writeDate 는 같은 초에 두 건이 들어오면 갈리지 않는다.
 *
 * ⚠ inquiry(문의 사진)는 **버전이 아니라 누적**이다 — 석 장을 올렸으면 석 장이 다 문의의
 *   일부다. 종류별 최신 1건 규칙을 그대로 적용하면 두 장이 '이전 업로드'로 접혀 관리자가
 *   못 보므로, inquiry 는 전부 isLatest 로 남긴다.
 */
export const orderPcbEqFiles = <
  T extends { fileId: number; fileType: string; uploadedAt: string },
>(
  files: readonly T[],
  /** 직전 EQ 반려 시각(ISO) — lastPcbEqRejectedAt 결과. null=반려 이력 없음. */
  rejectedAt: string | null = null,
): (T & { isLatest: boolean; afterReject: boolean })[] => {
  const latestId = new Map<string, number>();
  for (const f of files) {
    const cur = latestId.get(f.fileType);
    if (cur === undefined || f.fileId > cur) latestId.set(f.fileType, f.fileId);
  }
  return files
    .map((f) => ({
      ...f,
      isLatest: f.fileType === 'inquiry' || latestId.get(f.fileType) === f.fileId,
      // 둘 다 toISOString() 이라 사전식 비교가 곧 시각 비교다.
      afterReject: rejectedAt !== null && f.uploadedAt > rejectedAt,
    }))
    .sort(
      (a, b) =>
        // 최신이 앞 → 종류 순(eq, working) → 이전 것들끼리는 최근 순
        Number(b.isLatest) - Number(a.isLatest) ||
        a.fileType.localeCompare(b.fileType) ||
        b.fileId - a.fileId,
    );
};

/**
 * 가장 최근 EQ **반려** 시각(ISO) — 없으면 null.
 *
 * 반려와 '요청 취소'는 둘 다 `eq_requested → issued` 로 같은 모양이다. 가르는 것은
 * **사유(note)** 다 — 전진·되돌리기는 사유를 남기지 않고 반려만 남긴다. 역할로는 갈리지
 * 않는다: 관리자 대행(D11)이 협력사 몫의 요청 취소를 하면 byRole 도 ADMIN 이다.
 *
 * 쓰임 — "반려했는데 **새 파일이 올라오긴 했나**". EQ 첨부는 승인요청 뒤 잠기므로(EQ_LOCKED)
 * 보완 파일은 반드시 반려와 재요청 **사이**에 올라온다. 그 구간에 아무것도 없으면 협력사가
 * 같은 도면으로 다시 승인을 요청한 것이고, 관리자는 그것을 모른 채 승인하게 된다.
 */

/**
 * 되돌리기가 이력에 남기던 표식(레거시).
 *
 * ⚠ **이 값이 위 규칙을 깨뜨렸다**(2026-08-16 교정). `revertPcbPoEq` 가 되돌리기마다
 * note 에 이 문자열을 넣고 있었는데, 반려 판정은 "note 가 있으면 반려"였다. 그래서 협력사가
 * **자기 EQ 요청을 취소**하면 포털이 "반려된 건입니다 — 보완 파일을 올리고 다시 승인요청해
 * 주세요"로 뜨고, 관리자 워크큐의 `rejectedAt` 과 Case 의 '반려 후 새 파일 없음' 경고까지
 * 켜졌다. 아무도 반려하지 않았는데 넷이 동시에 거짓말을 했다. 반대로 화면의 '요청 취소'
 * 분기는 **한 번도 도달할 수 없는 죽은 코드**였다.
 *
 * 지금은 되돌리기가 note 를 안 남긴다. 이 상수는 **그 전에 쌓인 이력을 걸러내기 위해서만**
 * 남아 있다 — 판정은 반드시 [[isPcbEqRejectionEvent]] 하나를 거칠 것.
 */
export const PCB_EQ_REVERT_NOTE = '되돌리기';

export interface PcbEqRejection {
  at: string;
  /** 관리자가 쓴 반려 사유 — 협력사에게 메일로 나간 그 문장이다. */
  note: string;
}

/**
 * 이 전이가 **반려**인가 — 반려·요청취소·회차 분할·말풍선 색이 전부 이 하나를 쓴다.
 * 규칙을 네 곳에 복제해 뒀던 것이 위 결함의 조건이었다(고칠 때 한 곳만 고쳐졌다).
 */
export const isPcbEqRejectionEvent = (e: {
  fromStatus?: string;
  toStatus?: string;
  note?: string | null;
}): boolean =>
  e.fromStatus === 'eq_requested' &&
  e.toStatus === 'issued' &&
  e.note !== null &&
  e.note !== undefined &&
  e.note !== '' &&
  e.note !== PCB_EQ_REVERT_NOTE;

/**
 * 가장 최근 EQ 반려(시각 + 사유) — 없으면 null. 판정 규칙은 위 설명과 같다.
 *
 * 사유까지 돌려주는 이유: 관리자 화면이 **자기가 뭐라고 썼는지**를 보여줘야 한다. 반려하면
 * 상태가 issued 로 돌아가 화면에는 '발주접수'만 남는데, 그러면 방금 돌려보낸 건과 발주
 * 직후인 건이 글자까지 같아진다. 재요청이 왔을 때 무엇을 고쳐 달라 했는지 대조할 근거도 없다.
 */
export const lastPcbEqRejection = (
  history: readonly { at: string; fromStatus: string; toStatus: string; note: string | null }[],
): PcbEqRejection | null => {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const e = history[i];
    if (e === undefined) continue;
    if (isPcbEqRejectionEvent(e) && e.at !== '') return { at: e.at, note: e.note ?? '' };
  }
  return null;
};

export const lastPcbEqRejectedAt = (
  history: readonly { at: string; fromStatus: string; toStatus: string; note: string | null }[],
): string | null => lastPcbEqRejection(history)?.at ?? null;

/** 이 전이가 **추가 EQ 요청**인가(eq_done → issued) — 반려(eq_requested → issued)와 전이 모양부터 다르다. */
export const isPcbEqReopenEvent = (e: { fromStatus?: string; toStatus?: string }): boolean =>
  e.fromStatus === PCB_EQ_REOPEN.from && e.toStatus === PCB_EQ_REOPEN.to;

/**
 * EQ 를 다시 돌게 만든 **가장 최근의 경계** — 관리자 반려 또는 협력사 추가 EQ 요청(시각·사유·종류).
 * 둘 다 "그 뒤로 새 파일이 올라왔는가"의 기준 시각이고, 발주가 issued 로 돌아가 있는 동안 화면이
 * "왜 다시 돌아왔는지"를 말할 근거다. 없으면 null.
 */
export interface PcbEqReworkBoundary {
  kind: 'reject' | 'reopen';
  at: string;
  note: string;
}
export const lastPcbEqReworkBoundary = (
  history: readonly { at: string; fromStatus: string; toStatus: string; note: string | null }[],
): PcbEqReworkBoundary | null => {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const e = history[i];
    if (e === undefined || e.at === '') continue;
    if (isPcbEqRejectionEvent(e)) return { kind: 'reject', at: e.at, note: e.note ?? '' };
    if (isPcbEqReopenEvent(e)) return { kind: 'reopen', at: e.at, note: e.note ?? '' };
  }
  return null;
};

/** 타임라인 전이 이벤트의 사람 말 — **트랙이 정본**이다(화면이 EQ 문구를 하드코딩하면
 *  스텐실 발주의 대화가 'EQ 승인요청/EQ 반려'로 그려진다 — 2026-08-17 확정 결함).
 *  반려와 '요청 취소'는 같은 전이(eq_requested → issued)라 [[isPcbEqRejectionEvent]]
 *  하나로만 가른다(레거시 '되돌리기' 표식 제외 포함 — 판정 복제 금지, 2026-08-16 교정과
 *  같은 축). 이력의 상태는 raw 문자열이라 이벤트 객체를 그대로 받는다. */
export const pcbEqEventLabel = (
  e: { fromStatus?: string; toStatus?: string; note?: string | null },
  track: PcbPoTrackType,
): string => {
  const st = track === 'stencil';
  const from = e.fromStatus ?? '';
  const to = e.toStatus ?? '';
  if (from === 'issued' && to === 'eq_requested') return st ? '확인 요청' : 'EQ 승인요청';
  if (from === 'eq_requested' && to === 'issued') {
    if (isPcbEqRejectionEvent(e)) return st ? '보완 요청' : 'EQ 반려';
    return st ? '확인 요청 취소' : 'EQ 요청 취소';
  }
  if (from === 'eq_requested' && to === 'eq_done') return st ? '확인 완료' : 'EQ 승인';
  if (from === 'eq_done' && to === 'eq_requested') return st ? '확인 취소' : '승인 취소';
  if (isPcbEqReopenEvent(e)) return st ? '추가 확인 요청' : PCB_EQ_REOPEN.label;
  if (from === 'eq_done' && to === 'producing') return '생산 시작';
  if (from === 'producing' && to === 'eq_done') return '생산시작 취소';
  if (from === 'producing' && to === 'produced') return '생산 완료';
  if (from === 'produced' && to === 'producing') return '생산완료 취소';
  return `${from} → ${to}`;
};

/**
 * 스텐실 트랙 — 협력사가 확인 요청에 실어 보낸 **고객문의사항**(현재 유효한 것) — 없으면 null.
 *
 * 문의사항은 새 컬럼이 아니라 `issued → eq_requested` 전이의 note 다. 뒤에서부터 훑되:
 * - **요청 취소**(사유 없는 eq_requested → issued)를 먼저 만나면 **철회된 것**이다 — 협력사가
 *   다시 쓰려고 물린 글을 관리자 화면에 현행처럼 세우면 안 된다 → null.
 * - **보완 요청**(반려)은 문의를 철회시키지 않는다 — 돌려보낸 건 파일이지 질문이 아니고,
 *   재요청 전까지는 그 글이 여전히 협력사가 물은 내용이다 → 계속 거슬러 제출 note 를 찾는다.
 * - 제출을 만나면 그 note(무메모면 null — 옛 회차의 메모를 끌어오면 안 된다).
 * 취소/반려 구분은 [[isPcbEqRejectionEvent]] 하나다(판정 복제 금지).
 *
 * 쓰임 — 관리자 Case 가 "무엇을 확인해 달라는 건지"를 행에서 바로 읽게 한다. 확인 완료를
 * 눌러야 하는 관리자에게 문의 본문이 안 보이면 이 트랙의 핑퐁은 빈 껍데기다.
 */
export const lastPcbStencilInquiry = (
  history: readonly { at: string; fromStatus: string; toStatus: string; note: string | null }[],
): { at: string; note: string } | null => {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const e = history[i];
    if (e === undefined) continue;
    if (
      e.fromStatus === 'eq_requested' &&
      e.toStatus === 'issued' &&
      !isPcbEqRejectionEvent(e)
    ) {
      return null; // 요청 취소 — 마지막 제출은 철회됐다.
    }
    if (e.fromStatus === 'issued' && e.toStatus === 'eq_requested') {
      return e.note === null || e.note === '' ? null : { at: e.at, note: e.note };
    }
  }
  return null;
};

// ── EQ 타임라인 — 이력과 첨부를 한 시간축으로 ────────────────────────────────
// EQ 왕복은 구조적으로 **대화**다: "이거 봐주세요(파일)" → "여기 고쳐주세요(사유+파일)" →
// "고쳤습니다(파일)". 그런데 화면은 그 대화를 네 곳(반려 배너·내 파일 칸·받은 첨부·이력)에
// 흩어 놓아, 협력사가 순서를 스스로 조립해야 했다. 여기서 한 축으로 합친다.
//
// 회차는 **반려를 경계로** 나눈다(A/S 회차 reorderRound 와는 다른 축 — 이름이 섞이지 않게
// 주의). 왕복이 서너 번이면 화면이 길어지므로 최신만 펼치고 이전은 접는 것이 전제다.

export interface PcbEqTimelineItem<F> {
  /** event=상태 전이(승인요청·반려·승인…) · files=연속된 같은 주체의 업로드 묶음 */
  kind: 'event' | 'files';
  at: string;
  byRole: string; // ADMIN | PARTNER | MASTER_DEALER
  fromStatus?: string;
  toStatus?: string;
  note?: string | null;
  /** 사유의 번역(관리자가 쓴 사유) — 없으면 원문만 보인다. */
  noteI18n?: PcbEqCommentTranslationType | null;
  files?: F[];
}

export interface PcbEqTimelineRound<F> {
  /** 1부터 — 반려로 닫힐 때마다 다음 회차가 열린다. */
  index: number;
  items: PcbEqTimelineItem<F>[];
  /** 이 회차를 닫은 사유 — 관리자 반려 또는 협력사 추가 EQ 요청. 진행 중인 마지막 회차는 null. */
  closedByNote: string | null;
}

/**
 * 이력 + 첨부를 시간 순으로 병합해 회차별로 나눈다.
 *
 * 파일은 이벤트에 붙이지 않고 **자기 시각 그대로** 놓는다 — "언제 올렸는지"가 곧 흐름이고,
 * 승인요청 전에 올린 것과 반려 후 올린 것이 자연히 갈린다. 다만 연속된 같은 주체의 업로드는
 * 한 묶음으로 접는다(파일 다섯 개가 말풍선 다섯 개가 되면 대화가 안 읽힌다).
 *
 * ⚠ 같은 시각 정렬 — **파일이 먼저, 전이가 나중**이다(올리고 나서 승인요청을 누른다). 그 다음
 *   각자 fileId·입력 순서로 안정화한다. 두 종류의 seq(이벤트 인덱스 vs fileId)를 한 수로
 *   비교하면 안 된다 — 같은 수 공간이 아니라 앞뒤가 뒤집힌다.
 */
export const buildPcbEqTimeline = <
  F extends { fileId: number; uploadedAt: string; uploadedBy: string | null },
>(
  history: readonly {
    at: string;
    byRole: string;
    fromStatus: string;
    toStatus: string;
    note: string | null;
    noteI18n?: PcbEqCommentTranslationType | null | undefined;
  }[],
  files: readonly F[],
): PcbEqTimelineRound<F>[] => {
  interface Sortable {
    at: string;
    kindOrder: number;
    seq: number;
    item: PcbEqTimelineItem<F>;
  }
  const rows: Sortable[] = [];
  history.forEach((e, i) => {
    rows.push({
      at: e.at,
      kindOrder: 1, // 같은 시각이면 전이가 뒤 — 파일을 올리고 나서 누른다
      seq: i,
      item: {
        kind: 'event',
        at: e.at,
        byRole: e.byRole,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        note: e.note,
        // 번역이 없는 사건에는 키를 두지 않는다(대부분의 사건은 사유가 없다).
        ...(e.noteI18n == null ? {} : { noteI18n: e.noteI18n }),
      },
    });
  });
  for (const f of files) {
    rows.push({
      at: f.uploadedAt,
      kindOrder: 0,
      seq: f.fileId,
      item: {
        kind: 'files',
        at: f.uploadedAt,
        byRole: f.uploadedBy ?? 'PARTNER',
        files: [f],
      },
    });
  }
  rows.sort((a, b) =>
    a.at < b.at ? -1 : a.at > b.at ? 1 : a.kindOrder - b.kindOrder || a.seq - b.seq,
  );

  const rounds: PcbEqTimelineRound<F>[] = [{ index: 1, items: [], closedByNote: null }];
  for (const row of rows) {
    const cur = rounds[rounds.length - 1];
    if (cur === undefined) continue;
    const last = cur.items[cur.items.length - 1];
    // 연속된 같은 주체의 업로드는 한 말풍선으로 합친다.
    if (
      row.item.kind === 'files' &&
      last?.kind === 'files' &&
      last.byRole === row.item.byRole
    ) {
      last.files = [...(last.files ?? []), ...(row.item.files ?? [])];
      continue;
    }
    cur.items.push(row.item);
    // 반려가 회차를 닫는다 — 판정은 isPcbEqRejectionEvent 하나뿐이다(요청 취소는 안 닫는다:
    // 같은 회차를 협력사가 잠깐 물렸다 다시 올리는 것이라 대화가 끊기지 않는다).
    // 추가 EQ 요청(eq_done → issued)도 회차를 닫는다 — 승인으로 끝난 대화 뒤에 새 질문이 시작된다.
    if (row.item.kind === 'event' && (isPcbEqRejectionEvent(row.item) || isPcbEqReopenEvent(row.item))) {
      cur.closedByNote = row.item.note ?? '';
      rounds.push({ index: cur.index + 1, items: [], closedByNote: null });
    }
  }
  // 마지막 회차가 비어 있으면(반려 직후 아무 일도 없음) 빈 칸을 남긴다 — "지금 당신 차례"가
  // 그 빈 자리로 보이는 게 맞다(화면이 '지금 할 일' 블록을 거기 붙인다).
  return rounds;
};

// ── EQ 요청 회차 요약 — 관리자 Case 의 'EQ 줄'(회차 칩 1차·2차·3차) ─────────────────
// 타임라인(buildPcbEqTimeline)은 대화를 그리는 모양이고, 이 요약은 **회차 하나를 한 줄로** 말하는 모양이다:
// 그 회차에 무엇이 올라왔고(파일) · 언제 요청됐고 · 어떻게 끝났는가(승인·반려·추가 EQ 요청). 회차 번호는
// 타임라인과 같은 수다(포털의 'N차 요청') — 관리자와 협력사가 같은 번호로 말한다.
// ⚠ 고객 확인 회차(sp_pcb_eq_review.roundNo)와는 **다른 수**다 — 고객에게 묻지 않고 반려·승인한 요청이 있으면
//   어긋난다. 화면은 둘을 'EQ 요청 N차' / '고객 확인 N차'로 갈라 부른다.

/** 회차의 결말 — open(아직 요청 전·요청을 물림) · requested(승인 대기) · approved · rejected · reopened(승인 뒤 추가 EQ 요청). */
export type PcbEqRoundOutcome = 'open' | 'requested' | 'approved' | 'rejected' | 'reopened';

export interface PcbEqRoundSummary<F> {
  /** 1부터 — buildPcbEqTimeline 의 회차와 같은 번호. */
  index: number;
  /** 이 회차의 시간 창 (startAt, endAt] — 고객 확인 회차를 어느 요청 회차에 붙일지 정하는 기준.
   *  첫 회차는 startAt null, 진행 중인 마지막 회차는 endAt null. */
  startAt: string | null;
  endAt: string | null;
  /** 협력사 산출물(관리자 회신 제외) — 올린 순. */
  files: F[];
  /** 관리자가 돌려보낸 회신 첨부. */
  replyFiles: F[];
  /** 같은 회차 안에서 같은 종류가 다시 올라와 밀린 파일(문의 사진은 누적이라 밀리지 않는다). */
  supersededFileIds: number[];
  /** 유효한 승인요청 — 요청 취소로 물린 것은 지운다. */
  requestedAt: string | null;
  requestedBy: string | null;
  /** 요청에 실린 글 — 스텐실 트랙의 고객문의사항. */
  requestNote: string | null;
  outcome: PcbEqRoundOutcome;
  /** 승인 시각(승인 취소로 물리면 null). 추가 EQ 요청으로 닫힌 회차에는 그 전 승인 시각이 남는다. */
  approvedAt: string | null;
  /** 회차를 닫은 경계(반려·추가 EQ 요청)의 시각·주체·사유. */
  closedAt: string | null;
  closedBy: string | null;
  closedNote: string | null;
}

export const summarizePcbEqRounds = <
  F extends { fileId: number; fileType: string; uploadedAt: string; uploadedBy: string | null },
>(
  history: readonly { at: string; byRole: string; fromStatus: string; toStatus: string; note: string | null }[],
  files: readonly F[],
): PcbEqRoundSummary<F>[] => {
  let startAt: string | null = null;
  return buildPcbEqTimeline(history, files).map((round) => {
    const s: PcbEqRoundSummary<F> = {
      index: round.index,
      startAt,
      endAt: null,
      files: [],
      replyFiles: [],
      supersededFileIds: [],
      requestedAt: null,
      requestedBy: null,
      requestNote: null,
      outcome: 'open',
      approvedAt: null,
      closedAt: null,
      closedBy: null,
      closedNote: null,
    };
    for (const item of round.items) {
      if (item.kind === 'files') {
        for (const f of item.files ?? []) (f.fileType === 'reply' ? s.replyFiles : s.files).push(f);
        continue;
      }
      const from = item.fromStatus ?? '';
      const to = item.toStatus ?? '';
      if (isPcbEqRejectionEvent(item) || isPcbEqReopenEvent(item)) {
        s.outcome = isPcbEqReopenEvent(item) ? 'reopened' : 'rejected';
        s.closedAt = item.at;
        s.closedBy = item.byRole;
        s.closedNote = item.note ?? '';
      } else if (from === 'issued' && to === 'eq_requested') {
        s.outcome = 'requested';
        s.requestedAt = item.at;
        s.requestedBy = item.byRole;
        s.requestNote = item.note ?? null;
      } else if (from === 'eq_requested' && to === 'issued') {
        // 요청 취소(사유 없는 되돌림) — 같은 회차에서 잠깐 물린 것이라 회차는 닫지 않는다.
        s.outcome = 'open';
        s.requestedAt = null;
        s.requestedBy = null;
        s.requestNote = null;
      } else if (from === 'eq_requested' && to === 'eq_done') {
        s.outcome = 'approved';
        s.approvedAt = item.at;
      } else if (from === 'eq_done' && to === 'eq_requested') {
        s.outcome = 'requested'; // 승인 취소
        s.approvedAt = null;
      }
      // 생산 전이(eq_done ↔ producing ↔ produced)는 EQ 의 결말을 바꾸지 않는다.
    }
    const newest = new Map<string, number>();
    for (const f of s.files) newest.set(f.fileType, Math.max(newest.get(f.fileType) ?? 0, f.fileId));
    s.supersededFileIds = s.files
      .filter((f) => f.fileType !== 'inquiry' && f.fileId !== newest.get(f.fileType))
      .map((f) => f.fileId);
    s.endAt = s.closedAt;
    startAt = s.closedAt ?? startAt;
    return s;
  });
};

export const PcbEqEvent = z.object({
  at: z.string(),
  byRole: z.string(), // ADMIN|PARTNER|MASTER_DEALER
  fromStatus: z.string(),
  toStatus: z.string(),
  note: z.string().nullable(),
  /** 사유의 번역(D20 P4) — **관리자가 한국어로 쓴 사유**(반려·보완 요청·대행 추가 EQ 요청)를 협력사 포털 언어가
   *  영어·중국어일 때 원문과 함께 보인다. 사유가 저장된 뒤 AI 가 뒤에서 번역해 이력에 붙인다 — 없으면 원문만. */
  noteI18n: PcbEqCommentTranslation.nullish(),
});
export type PcbEqEventType = z.infer<typeof PcbEqEvent>;

// ── PCB 선적(P3) — 상태·핑퐁 주체·필수값은 BOM 선적 코드사전(bom-po.ts §D22) 공유 ──
// 재해석 한 가지: BOM 의 actor 'ADMIN'=받는측 / 'PARTNER'=보내는측. PCB 는 받는측이
// MD(입고)일 수 있어 receiverKind 로 실주체를 해석한다(admin=관리자, md=MD 조직).

export const PCB_SHIPMENT_RECEIVER_KINDS = ['admin', 'md'] as const;
export type PcbShipmentReceiverKindType = (typeof PCB_SHIPMENT_RECEIVER_KINDS)[number];

// PCB 선적 첨부 종류 — BOM 사전(invoice·airwaybill)에 원산지증명원·검사 성적서·선하증권을
// 더한 PCB 전용 확장(2026-08-13 프로세스 재편·08-15 test_report·08-16 bill_of_lading).
// 공유 BOM 사전은 불변 — BOM 화면에 새 종류가 새지 않는다. 필수는 invoice 뿐(요청 게이트)
// — 나머지는 선택이되, Case ID 갈래의 '선적'만 운송수단별 운송서류 1종을 강제한다.
export const PCB_SHIPMENT_FILE_TYPES = [
  'invoice',
  'airwaybill',
  'bill_of_lading',
  'origin_cert',
  'test_report',
] as const;
export type PcbShipmentFileTypeType = (typeof PCB_SHIPMENT_FILE_TYPES)[number];
export const PcbShipmentFileType = z.enum(PCB_SHIPMENT_FILE_TYPES);
export const PCB_SHIPMENT_FILE_LABELS = {
  invoice: 'Invoice',
  airwaybill: 'AWB',
  bill_of_lading: 'B/L',
  origin_cert: '원산지증명원',
  test_report: 'TEST Report',
} as const satisfies Record<PcbShipmentFileTypeType, string>;

// 운송수단(2026-08-16)은 **BOM 과 공용 사전**이다(bom-po.ts `SHIPMENT_TRANSPORTS`) —
// 같은 실물 축을 두 트랙이 다른 어휘로 부르면 협력사가 화면마다 다른 말을 듣는다.
// 여기서는 계약 필드에 쓰기만 하고, 소비처는 공용 이름을 그대로 import 한다.

export const PcbShipmentFileView = z.object({
  fileId: z.number(),
  name: z.string(),
  size: z.number(),
  fileType: PcbShipmentFileType, // invoice|airwaybill|bill_of_lading|origin_cert|test_report
  uploadedBy: z.string().nullable(),
  uploadedAt: z.string(),
});
export type PcbShipmentFileViewType = z.infer<typeof PcbShipmentFileView>;

/** 묶음 소속 발주서 한 줄 — 협력사 포털까지 공유하는 표시 정보. 고객 신원(이름·아이디)은
 *  여기 싣지 않는다 — 관리자 전용은 AdminPcbShipmentGroupPo(아래)가 확장한다. */
export const PcbShipmentGroupPo = z.object({
  poId: z.number(),
  projectName: z.string(),
  qty: z.number().int(),
  currency: z.string(),
  priceOriginal: z.number(),
});
export type PcbShipmentGroupPoType = z.infer<typeof PcbShipmentGroupPo>;

export const PcbShipmentView = z.object({
  shipmentId: z.number(),
  poId: z.number(), // 대표(생성) 발주서
  specId: z.number(),
  /** 대표 발주의 A/S 회차 — 0=원발주, 1..=재생산 회차. 박스 합류 키의 한 축이라
   *  (contextKey `받는측:조직:직송지:회차`) 화면이 이걸 못 실으면 회차로 갈린 두 박스의
   *  헤더가 글자까지 같아진다(여정 11호 X7). 관리자 선적 큐 배지와 같은 값이다. */
  reorderRound: z.number().int(),
  mode: BomShipmentMode,
  status: BomShipmentStatus,
  receiverKind: z.enum(PCB_SHIPMENT_RECEIVER_KINDS),
  receiverName: z.string(), // 관리자=자사명, md=MD 조직명
  senderPartnerId: z.number(),
  senderName: z.string(),
  destinationCountry: z.string().nullable(),
  /** 운송수단 — 국제 전용. null = 미선택(구 데이터·국내)이며 표시는 pcbTransportOf 로 접는다.
   *  운송서류(AWB/BL)·운송회사 프리셋·운송장 라벨이 이 값 하나에서 갈린다. */
  transport: ShipmentTransport.nullable(),
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  trackingUrl: z.string().nullable(),
  shipDate: z.string().nullable(),
  /** 발송 참조번호(Case ID) 핑퐁 — 요청(보내는측)·입력(관리자)·게이트는 서버가 강제.
   *  requestedAt non-null = 요청됨, filledAt non-null = 입력됨(협력사 차례 복귀). */
  caseRefRequestedAt: z.string().nullable(),
  caseRefNote: z.string().nullable(),
  caseRef: z.string().nullable(),
  caseRefFilledAt: z.string().nullable(),
  shippedAt: z.string().nullable(),
  /** 협력사 '선적 완료' 확인 — 받는 쪽이 국제 '선적'을 진행한 뒤 보내는 쪽이 "실제로 넘겼다"를 남긴 시각.
   *  By = PARTNER(본인) | ADMIN(대행). 상태 사전에는 없는 기록이다(pcbShipConfirmPending·pcbShipmentSenderDone). */
  shipConfirmedAt: z.string().nullable(),
  shipConfirmedBy: z.enum(['PARTNER', 'ADMIN']).nullable(),
  receivedAt: z.string().nullable(),
  receivedNote: z.string().nullable(),
  completedAt: z.string().nullable(),
  poIds: z.array(z.number()), // 소속 발주서 전체(조인 기준 — 대표 포함)
  // 소속 발주서 표시 정보 — 묶음 구성이 화면(보내기 보드·상세 발송 카드)에 보여야
  // "무엇이 같이 나가는지"를 확인하고 발송할 수 있다(§9 묶음 재구성).
  groupPos: z.array(PcbShipmentGroupPo),
  files: z.array(PcbShipmentFileView),
});
export type PcbShipmentViewType = z.infer<typeof PcbShipmentView>;

// ── 협력사 '선적 완료' 확인(2026-10-11) ───────────────────────────────────────
// 국제 발송은 '선적'부터 끝까지 받는 쪽(관리자) 단계라, 협력사 화면에는 할 일 없는 건이 입고 확인까지
// 남아 있었다. 그리고 자사 주선(Case ID) 건은 관리자의 '선적'이 실은 **서류 준비 완료**일 뿐이라,
// 실물이 운송사로 넘어갔는지는 어디에도 남지 않았다. → 협력사가 [선적 완료]로 확인을 남긴다.
//   · 상태 사전(BOM 공유)에 단계를 끼우지 않는다 — 문서 필드 하나(shipConfirmedAt)다
//   · 관리자 진행을 막지 않는다 — 확인 없이 국내도착으로 넘어가면 협력사 쪽은 그대로 끝난 것으로 본다
//   · 국내도착·통관·완료는 협력사에게 보여 주기만 한다('샘플피씨비 진행')
interface PcbShipConfirmSubject {
  mode: BomShipmentModeType;
  status: BomShipmentStatusType;
  shipConfirmedAt: unknown;
  receivedAt: unknown;
}

/** 협력사의 [선적 완료] 차례인가 — 국제 '선적' 단계이고 아직 확인이 없다(입고 확인 전). */
export const pcbShipConfirmPending = (s: PcbShipConfirmSubject): boolean =>
  s.mode === 'international' && s.status === 'shipped' && s.shipConfirmedAt == null && s.receivedAt == null;

/**
 * 보내는 쪽(협력사)에게 이 발송이 끝났는가 — 출하 준비(진행 중)와 출하 완료 내역을 가르는 판정.
 * 입고 확인·마지막 단계는 예전 그대로고, 국제 발송은 여기에 **선적 완료 확인** 또는 **'선적'을 지난 단계**가 더해진다
 * (관리자가 확인 없이 국내도착으로 넘겼다면 물건은 떠난 것이다 — 협력사 화면에 할 일로 남기지 않는다).
 */
export const pcbShipmentSenderDone = (s: PcbShipConfirmSubject): boolean => {
  if (s.receivedAt != null || bomShipmentNextStatus(s.mode, s.status) === null) return true;
  if (s.mode !== 'international') return false;
  return s.shipConfirmedAt != null || s.status === 'arrived' || s.status === 'customs' || s.status === 'done';
};

/** 협력사 화면의 가상 단계 이름 — 상태 사전에는 없다(국제 '선적'과 '국내도착' 사이에 선다). */
export const PCB_SHIP_CONFIRM_LABEL = '선적 완료';

// ── 관리자 전용 선적 뷰 — 묶음 구성원의 고객 신원까지 싣는다 ──────────────────
// 묶음은 고객(Case) 경계를 넘어 합류하므로(박스 키에 고객 축이 없다 — 여정 9호)
// 관리자는 "누구 것이 함께 묶였는지"를 알아야 한다. **협력사 포털이 쓰는
// PcbShipmentGroupPo 에는 절대 싣지 않는다** — 보내기 보드·발주 상세가 같은 뷰를
// 공유해, 거기 실으면 다른 엔드 고객의 이름·아이디가 협력사에게 샌다.
// 채움도 lib/pcb-shipment 의 관리자 전용 함수(loadAdminPcbShipmentsForPoIds)만 한다.
export const AdminPcbShipmentGroupPo = PcbShipmentGroupPo.extend({
  specId: z.number(),
  mbId: z.string().nullable(),
  /** od_name > mb_name 사전(lib/pcb-customer) — 없으면 ''(표시 문구는 화면 몫). */
  customerName: z.string(),
  // Case 상세 「선적 상품 정보」(피그마 「02-4-1 PCB_PCB선적배송 상세」, 2026-12-06) — 묶음에 실린 발주마다 한 줄.
  /** 고객 주문번호(스펙 카트행 → od_id). 주문 전·SMT 파트면 null. */
  odId: z.string().nullable(),
  /** 발주 시점 원화 환산(발주서 행과 같은 값) — 원화 발주·MD 하위 발주는 null. */
  krwAmount: z.number().nullable(),
  exchangeRate: z.number().nullable(),
  deliveryDate: z.string().nullable(),
});
export type AdminPcbShipmentGroupPoType = z.infer<typeof AdminPcbShipmentGroupPo>;

export const AdminPcbShipmentView = PcbShipmentView.extend({
  groupPos: z.array(AdminPcbShipmentGroupPo),
  /** 보내는 협력사의 담당자(조직 정보) — 선적을 챙길 때 연락할 사람. 관리자 응답에만 싣는다. */
  senderContactName: z.string().nullable(),
  senderContactPhone: z.string().nullable(),
});
export type AdminPcbShipmentViewType = z.infer<typeof AdminPcbShipmentView>;

// ── PCB Case QR — 합배송 박스 × PO(견적/주문 건) 1개 ───────────────────────
// BOM의 부품 포장 QR처럼 LOT/DATE CODE·수량 분할·창고 출고를 만들지 않는다. PCB는
// 완성 보드 한 건을 식별하고 기존 선적 입고와 상태를 함께 움직이는 것이 목적이다.

export const PCB_PACKAGE_STATUSES = ['prepared', 'received', 'voided'] as const;
export const PcbPackageStatus = z.enum(PCB_PACKAGE_STATUSES);
export type PcbPackageStatusType = z.infer<typeof PcbPackageStatus>;

export const PCB_PACKAGE_STATUS_LABELS = {
  prepared: '발송 준비',
  received: '입고 완료',
  voided: '무효',
} as const satisfies Record<PcbPackageStatusType, string>;

export const PCB_PACKAGE_EVENT_TYPES = ['created', 'printed', 'received', 'voided'] as const;
export const PcbPackageEventType = z.enum(PCB_PACKAGE_EVENT_TYPES);
export type PcbPackageEventTypeType = z.infer<typeof PcbPackageEventType>;

export const PCB_PACKAGE_EVENT_LABELS = {
  created: 'PCB QR 생성',
  printed: 'QR 라벨 인쇄',
  received: '선적 입고 동기화',
  voided: 'QR 무효 처리',
} as const satisfies Record<PcbPackageEventTypeType, string>;

export const PcbPackageEvent = z.object({
  eventId: z.number(),
  eventType: PcbPackageEventType,
  actorType: z.enum(['ADMIN', 'PARTNER', 'SYSTEM']),
  actorMbId: z.string().nullable(),
  fromStatus: PcbPackageStatus.nullable(),
  toStatus: PcbPackageStatus.nullable(),
  note: z.string().nullable(),
  occurredAt: z.string(),
});
export type PcbPackageEventTypeView = z.infer<typeof PcbPackageEvent>;

/** 파트너 라벨에도 안전한 한 건. 고객명·회원 ID·가격은 절대 싣지 않는다. */
export const PcbShipmentPackage = z.object({
  packageId: z.number(),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  labelCode: z.string().max(24),
  status: PcbPackageStatus,
  printedAt: z.string().nullable(),
  receivedAt: z.string().nullable(),
  voidedAt: z.string().nullable(),
  poId: z.number(),
  specId: z.number(),
  projectName: z.string(),
  qty: z.number().int().positive(),
  reorderRound: z.number().int().nonnegative(),
  events: z.array(PcbPackageEvent),
});
export type PcbShipmentPackageType = z.infer<typeof PcbShipmentPackage>;

export const PcbShipmentPackageList = z.object({
  shipmentId: z.number(),
  labelNo: z.string(),
  mode: BomShipmentMode,
  shipmentStatus: BomShipmentStatus,
  senderName: z.string(),
  receiverName: z.string(),
  shipDate: z.string().nullable(),
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  totalLabels: z.number().int().nonnegative(),
  packages: z.array(PcbShipmentPackage).max(100),
});
export type PcbShipmentPackageListType = z.infer<typeof PcbShipmentPackageList>;

export const PcbShipmentPackageListResponse = z.object({
  result: z.literal(true),
  data: PcbShipmentPackageList,
});
export type PcbShipmentPackageListResponseType = z.infer<
  typeof PcbShipmentPackageListResponse
>;

/** 관리자 QR 스캔 상세 — 고객 신원은 이 관리자 전용 계약에서만 확장한다. */
export const AdminPcbPackageDetail = PcbShipmentPackage.extend({
  mbId: z.string().nullable(),
  customerName: z.string(),
  partnerName: z.string(),
  shipment: z.object({
    shipmentId: z.number(),
    mode: BomShipmentMode,
    status: BomShipmentStatus,
    receiverName: z.string(),
    carrier: z.string().nullable(),
    trackingNumber: z.string().nullable(),
    shippedAt: z.string().nullable(),
    receivedAt: z.string().nullable(),
  }),
});
export type AdminPcbPackageDetailType = z.infer<typeof AdminPcbPackageDetail>;

export const AdminPcbPackageResponse = z.object({
  result: z.literal(true),
  data: AdminPcbPackageDetail,
});
export type AdminPcbPackageResponseType = z.infer<typeof AdminPcbPackageResponse>;

/**
 * 납기 경과 판정(여정 14호 T2) — 화면이 "이 발주가 납기를 넘겼는가"를 같은 규칙으로 말하게
 * 하는 순수 함수. Case 상세와 발주 큐가 각자 날짜를 비교하면 규칙이 갈라지므로 여기 하나에 둔다.
 *
 * **생산완료(produced)부터는 지연이 아니다** — 납기는 "물건을 언제까지 만드는가"의 약속이고,
 * 그 뒤(발송·입고)는 선적 축이 따로 기한을 가진다. 만들어 놓은 건을 계속 빨간 줄로 두면
 * 진짜 늦은 건이 묻힌다. 납기 미지정(null)도 지연이 아니다(약속 자체가 없다).
 *
 * 날짜만 비교한다(시분 무시) — 납기는 "그날까지"라 당일은 아직 지난 것이 아니다.
 *
 * ⚠ 두 인자 모두 **KST 'YYYY-MM-DD'** 여야 한다(`kstDateOnly`·`kstToday`). 납기는 KST 자정에
 *   앵커해 저장되므로 ISO 문자열을 그냥 잘라 쓰면 하루 앞당겨진다(packages/utils
 *   kst-date.test.ts 의 실측 회귀 — 2026-08-20 납기가 '2026-08-19' 로 보였다).
 */
export const isPcbDeliveryOverdue = (
  status: string,
  deliveryYmd: string | null,
  todayYmd: string,
): boolean => {
  if (deliveryYmd === null || deliveryYmd === '') return false;
  if (status === 'produced') return false;
  return deliveryYmd < todayYmd;
};

/**
 * 직송 판정(D5 · 판정 축 교정 08-11 — 여정 11호 X9) — **입고된 발주들의 직송지**만 받아
 * "이 주문의 종결이 [직송 완료]인가"를 답한다. 종결 대상이 곧 입고 신호를 만든 발주이므로
 * 직송 여부도 같은 발주를 봐야 한다: 구 규칙('최상위·최신 회차 발주')은 원발주가 KR 로
 * 실제 입고 완료된 주문도 뒤에 선 A/S 회차의 직송지로 뒤집어, 실물이 자사 창고에 있는데
 * 운송장 없이 "현지에서 수령했다"로 닫는 경로를 열었다.
 *
 * 혼재(입고된 발주가 여럿인데 직송지가 서로 다름 — 예: 원발주 KR 입고 + 회차 직송 CN 입고)면
 * **보수적으로 '직송 아님'(null)** 이다: [배송 처리]로 보내 운송장을 한 번 더 확인받는 쪽이
 * 잘못 종결하는 것보다 안전하다. 입고분이 없으면(빈 배열) 판정 근거 자체가 없으므로 null.
 */
export const resolvePcbDirectShipCountry = (
  receivedDestinations: readonly (string | null)[],
): string | null => {
  const distinct = new Set(receivedDestinations);
  if (distinct.size !== 1) return null; // 0=근거 없음 · 2+=혼재(보수적으로 직송 아님)
  return distinct.values().next().value ?? null;
};

// ── 공용 뷰(관리자·MD 하위 표시) ─────────────────────────────────────────────
export const AdminPcbPoView = z.object({
  poId: z.number(),
  specId: z.number(),
  partnerId: z.number(),
  partnerName: z.string(),
  /** 이 조직에 연결 계정이 있는가(false = 포털 토큰을 만들 수 없다 → 발주 이후 전 단계가
   *  관리자 대행 몫). RFQ 회신은 매직링크라 계정이 없어도 협력사가 직접 하므로, 이 값이
   *  가르는 것은 **발주 이후**(EQ·생산·선적)다 — 기다려도 오지 않는 건을 구분한다. */
  partnerHasPortal: z.boolean(),
  parentPartnerId: z.number(),
  parentPartnerName: z.string().nullable(),
  reorderRound: z.number().int(),
  rfqId: z.number().nullable(),
  /** 발주 시점에 박제한 이행 방식. 관계 유무로 다시 추론하지 않는다. */
  fulfillmentMode: PcbPoFulfillmentMode,
  status: PcbPoStatus,
  /** 공정 트랙 — 서버가 spec.category 에서 파생(resolvePcbPoTrack). 화면은 판정하지 않고
   *  라벨 사전을 고르는 데만 쓴다. 구 클라이언트 대비 기본 'eq'. */
  track: PcbPoTrack,
  currency: z.string(),
  priceOriginal: z.number(),
  exchangeRate: z.number().nullable(),
  krwAmount: z.number().nullable(),
  subCurrency: z.string().nullable(),
  subPriceOriginal: z.number().nullable(),
  subExchangeRate: z.number().nullable(),
  destinationCountry: z.string().nullable(),
  paymentTerms: z.string().nullable(),
  /** 실제 송금일이 아닌 지급 예정일. 실제 송금은 remittance 원장이 정본이다. */
  remittanceDueOn: z.string().nullable(),
  remittedAt: z.string().nullable(),
  /** 송금 원장 파생 요약(P3.11 — 원장이 정본, remittedAt 은 마지막 송금일 캐시일 뿐).
   *  날짜만으로는 **부분 송금과 완납이 같은 초록 배지**가 되어 반쯤 나간 돈을 다 준 것처럼
   *  읽힌다(재점검 08-11 확정 #7). 금액은 발주 통화(currency) 기준이다.
   *  ※ 형태를 pcb-remittance.ts 에서 import 하지 않는 건 순환 참조 회피 — 위 remittances 와 같은 이유. */
  remittance: z.object({
    paidAmount: z.number(),
    balance: z.number(),
    count: z.number().int().nonnegative(),
  }),
  deliveryDate: z.string().nullable(),
  memo: z.string().nullable(),
  issuedAt: z.string(),
  eqHistory: z.array(PcbEqEvent),
  eqFiles: z.array(PcbEqFileView),
  /** delegated 상위 발주서의 EQ 위임 대상(하위 po). null=자체 진행 또는 위임 대기. */
  eqDelegatePoId: z.number().nullable(),
  /** delegated 발주인데 하위 발주가 아직 없어 EQ 를 시작할 수 없음. */
  eqBlocked: z.boolean(),
  /** MD 경유 표시용 — 하위 발주 수. */
  childCount: z.number().int(),
  /** EQ 고객 확인 요약(P4.4) — 모달을 열지 않아도 행이 상태를 안다. null=미요청. */
  eqReview: PcbPoEqReviewSummary.nullable(),
  /** EQ AI 분석 요약(D20 P2) — **이번 승인요청**의 분석이 도는 중이거나 안 됐을 때만(칩 "AI 분석 중"·
   *  "AI 분석 안 됨"). 됐으면 null 이고 eqReview.aiDraft 가 말한다. 승인요청 상태가 아니면 null. */
  eqAi: PcbPoEqAiSummary.nullable(),
  /** 이 발주서의 **번호가 붙은** 문항형(format='items') 회차 수 — 관리자 작업공간의 탭 수와 같다
   *  (roundNo !== null: 작성 중인 초안 + 고객에게 나간 회차, 보낸 뒤 취소한 것 포함). **안 나간 채 닫힌
   *  초안은 세지 않는다** — 번호도 탭도 없어, 세면 작업공간 문은 열리는데 안이 빈다. 문구형(D16)도 안 센다.
   *  eqReview 는 이번 승인요청의 것만 실어, 추가 EQ 요청·반려 뒤 다시 올라온 발주는 요약이 null 이어도
   *  지난 회차가 남아 있다 — 화면이 "처음 묻는 건"과 "지난 회차가 있는 건"을 가르는 근거.
   *  협력사 포털로 나가는 직렬화(MD 가 보는 하위 발주)에서는 늘 0. */
  eqRoundCount: z.number().int(),
});
export type AdminPcbPoViewType = z.infer<typeof AdminPcbPoView>;

export const AdminPcbPoListResponse = z.object({
  result: z.literal(true),
  // shipments 는 P3 확장 — 발주 패널이 발주서와 소속 선적을 함께 소비한다.
  // 관리자 뷰(구성원 고객 신원 포함) — 묶음 칩이 "누구 것"인지 말해야 한다.
  data: z.object({ pos: z.array(AdminPcbPoView), shipments: z.array(AdminPcbShipmentView) }),
});
export type AdminPcbPoListResponseType = z.infer<typeof AdminPcbPoListResponse>;

// ── 발주 생성/수정(관리자) — paid 게이트는 서버(od isPaid, §5.2-2) ────────────
// rfqId 를 주면 선정 견적행 스냅샷(통화·금액·sub·환율) 프리필, body 값이 우선.
export const AdminPcbPoCreateBody = z.object({
  partnerId: z.number().int().positive(),
  rfqId: z.number().int().positive().nullable().optional(),
  /** RFQ 없는 수동 발주에서만 선택값으로 사용. RFQ가 있으면 서버가 직접/하위 선정에서 유도한다. */
  fulfillmentMode: PcbPoFulfillmentMode.optional(),
  /** 결제통화 기준 발주가 — rfq 생략 시 필수. */
  priceOriginal: z.number().positive().optional(),
  /** 외화 관리자 발주의 KRW 회계 환율 — 생략 시 rfq 선정 박제값 승계. */
  exchangeRate: z.number().positive().optional(),
  paymentTerms: z.string().trim().max(50).nullable().optional(),
  /** 송금 예정일. CUSTOM PAYMENT DATE면 필수, NET 7 DAYS면 서버가 발주일+7일로 확정. */
  remittanceDueOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  // ⚠ 송금은 여기서 받지 않는다 — 원장(sp_pcb_remittance)이 정본이고 창구는
  //   /pcb-remittances 하나다(P3.11). 발주 바디로도 받으면 금액 없는 기록이 다시 생긴다.
  deliveryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  destinationCountry: z.enum(['KR', 'CN', 'VN']).nullable().optional(),
  memo: z.string().trim().max(2000).nullable().optional(),
});
export type AdminPcbPoCreateBodyType = z.infer<typeof AdminPcbPoCreateBody>;

// 조건 수정 — 금액·환율은 issued 상태에서만 서버가 허용.
export const AdminPcbPoPatchBody = AdminPcbPoCreateBody.omit({
  partnerId: true,
  rfqId: true,
  fulfillmentMode: true,
}).partial();
export type AdminPcbPoPatchBodyType = z.infer<typeof AdminPcbPoPatchBody>;

export const AdminPcbPoMutationResponse = z.object({
  result: z.literal(true),
  data: AdminPcbPoView,
});
export type AdminPcbPoMutationResponseType = z.infer<typeof AdminPcbPoMutationResponse>;

export const PcbPoActionResponse = z.object({ result: z.literal(true) });
export type PcbPoActionResponseType = z.infer<typeof PcbPoActionResponse>;

export const PcbPoRejectBody = z.object({ reason: z.string().trim().min(1).max(1000) });
export type PcbPoRejectBodyType = z.infer<typeof PcbPoRejectBody>;

/** 발주접수 → 승인요청/확인요청 제출 바디.
 *
 *  note 는 스텐실 트랙의 **고객문의사항**이고, 저장은 새 컬럼이 아니라 `eqHistory` 의
 *  note 다 — 그 자리가 이미 있고(전이 이력), 타임라인이 이미 말풍선으로 그린다.
 *  ⚠ `lastPcbEqRejection` 은 "note 가 있으면 반려"로 판정하지만 그건 `eq_requested →
 *    issued` 전이만 본다. 여기는 `issued → eq_requested` 라 서로 안 부딪힌다.
 *  **두 트랙 모두 선택 입력**이다(스텐실 필수 해제 — 사용자 결정 2026-08-17. 물어볼 것이
 *  없는 주문이 더 많고, 필수로 두면 '없음' 같은 무의미한 두 글자만 쌓인다).
 *
 *  ⚠ **본문 없는 호출을 계속 받아야 한다** — 이 라우트는 원래 바디가 없었고, 지금도
 *    EQ 트랙에서는 보낼 것이 없다. 바디를 필수로 두면 본문을 안 싣는 기존 호출이
 *    `FST_ERR_VALIDATION: Expected object, received null` 로 죽는다(실측). nullish 로 받아
 *    빈 객체로 접는다. */
export const PcbEqRequestBody = z
  .object({
    note: z.string().trim().max(2000).nullable().optional(),
  })
  .nullish()
  .transform((v) => v ?? {});
export type PcbEqRequestBodyType = z.infer<typeof PcbEqRequestBody>;

// ── 관리자 횡단 워크큐 (/api/admin/pcb-pos) ──────────────────────────────────
// to_ship = 생산완료인데 아직 발송에 담기지 않은 발주서 = **선적·배송의 "발송 대기"**.
// 다른 탭과 달리 배타적이지 않다(produced 의 부분집합) — 물류가 "이제 보낼 것"을 자기
// 화면 첫 탭에서 보기 위한 절단면이라, 서버는 행별로 소속 탭을 배열로 돌려준다.
// ⚠ 'waiting'(=issued) 이 없던 시절, 발주는 나갔는데 협력사가 아직 EQ 승인요청을 안 한 건이
// **어느 탭에도 없었다** — 실측 49건 중 14건이 '전체'에서만 보였다(2026-08-12). 그중엔 반려
// 뒤 보완을 기다리는 건도 섞여 있어, 반려해 놓고도 그 사실이 목록에서 사라졌다.
// 관리자 차례는 아니지만 **재촉해야 할 대상**이라 조감이 필요하다(RFQ 워크큐의 '회신 대기'와
// 같은 성격 — 상대 차례도 탭으로 둔다).
export const ADMIN_PCB_PO_TABS = [
  'waiting',
  'eq_pending',
  'producing',
  'produced',
  'to_ship',
  'all',
] as const;
export type AdminPcbPoTabType = (typeof ADMIN_PCB_PO_TABS)[number];

/** 관리자 발주·EQ 워크큐 쿼리. 납기 범위는 KST 날짜 양끝 포함이며 두 값을 한 쌍으로 받는다. */
export const AdminPcbPoWorkListQuery = z
  .object({
    tab: z.enum(ADMIN_PCB_PO_TABS).default('all'),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    q: z.string().trim().max(100).optional(),
    deliveryFrom: DateOnly.optional(),
    deliveryTo: DateOnly.optional(),
    /** 건의 출처 — all 전부 · direct 일반 건 · smt SMT 의뢰의 파트(docs/SMARTSMT_INTEGRATION.md §13.8). */
  origin: z.enum(ADMIN_PCB_CASE_ORIGINS).default('all'),
  })
  .superRefine((value, ctx) => {
    if ((value.deliveryFrom === undefined) !== (value.deliveryTo === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [value.deliveryFrom === undefined ? 'deliveryFrom' : 'deliveryTo'],
        message: '납기 시작일과 종료일을 함께 입력해 주세요.',
      });
      return;
    }
    if (
      value.deliveryFrom !== undefined &&
      value.deliveryTo !== undefined &&
      value.deliveryFrom > value.deliveryTo
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['deliveryTo'],
        message: '납기 종료일은 시작일보다 빠를 수 없습니다.',
      });
    }
  });
export type AdminPcbPoWorkListQueryType = z.infer<typeof AdminPcbPoWorkListQuery>;

export const AdminPcbPoWorkItem = z.object({
  poId: z.number(),
  specId: z.number(),
  projectName: z.string(),
  /** 이 발주가 누구 물건인가 — 협력사 축 목록이라도 운영자는 고객으로 건을 기억한다.
   *  이름 해석은 lib/pcb-customer 단일 사전(od_name > mb_name), 비회원이면 mbId=null. */
  mbId: z.string().nullable(),
  customerName: z.string(),
  /** SMT 의뢰의 파트면 그 의뢰(§13.8) — 화면이 [SMT] 표지와 의뢰로 가는 길을 보인다. 아니면 null. */
  smt: AdminSmtTag.nullable().default(null),
  partnerName: z.string(),
  /** 연결 계정 없음 = 이 줄은 협력사가 스스로 진행할 수 없다(대행 대기). */
  partnerHasPortal: z.boolean(),
  parentPartnerName: z.string().nullable(),
  reorderRound: z.number().int(),
  fulfillmentMode: PcbPoFulfillmentMode,
  status: PcbPoStatus,
  /** 공정 트랙(서버 파생) — 목록 배지가 'EQ 승인요청'/'확인 요청'을 가르는 근거. */
  track: PcbPoTrack,
  currency: z.string(),
  priceOriginal: z.number(),
  krwAmount: z.number().nullable(),
  deliveryDate: z.string().nullable(),
  issuedAt: z.string(),
  /** 관리자 차례(EQ 승인 대기 — 미러 반영). 고객 확인(D16)을 보내 답을 기다리는 동안은
   *  공이 고객에게 있어 false 이고, 회신 기한이 지나면 재촉이 관리자 몫이라 다시 true 다. */
  adminTurn: z.boolean(),
  /** 생산완료·발송 미편성 — 보내는측이 발송을 시작해야 하는 상태(to_ship 탭 표시용). */
  awaitingShipment: z.boolean(),
  /** EQ 반려 시각(없으면 null) — '협력사 진행' 탭에서 "그냥 대기"와 "반려 뒤 보완 대기"를 가른다.
   *  **가장 최근 경계가 반려일 때만** 선다(lastPcbEqReworkBoundary) — 그 뒤 협력사가 추가 EQ 를
   *  요청했으면 지금 돌아와 있는 이유는 반려가 아니라 reopenedAt 쪽이다(둘은 서로 배타). */
  rejectedAt: z.string().nullable(),
  /** 협력사가 **추가 EQ 를 요청**한 시각(D20 후속) — 승인됐던 건이 발주접수로 돌아와 있는 이유가
   *  그것일 때(가장 최근 경계가 추가 EQ 요청). 사유는 eqHistory 의 그 전이 note. 아니면 null. */
  reopenedAt: z.string().nullable(),
  /** EQ 고객 확인 요약(Case 상세와 같은 요약) — 'EQ 승인 대기' 탭에서 지금 승인하면 되는
   *  건(고객 승인)과 고객 확인중·고객 반려·미요청을 목록에서 가른다. null=미요청. */
  eqReview: PcbPoEqReviewSummary.nullable(),
  /** EQ AI 분석 요약(D20 P2) — Case 행(AdminPcbPoView.eqAi)과 같은 값·같은 규칙. */
  eqAi: PcbPoEqAiSummary.nullable(),
});
export type AdminPcbPoWorkItemType = z.infer<typeof AdminPcbPoWorkItem>;

export const AdminPcbPoWorkListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminPcbPoWorkItem),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    counts: z.object({
      waiting: z.number().int(), // 발주 후 협력사 차례(첫 EQ 대기 + 반려 뒤 보완 대기)
      eq_pending: z.number().int(),
      producing: z.number().int(),
      produced: z.number().int(),
      to_ship: z.number().int(),
      all: z.number().int(),
    }),
  }),
});
export type AdminPcbPoWorkListResponseType = z.infer<typeof AdminPcbPoWorkListResponse>;

// ── 협력사 포털 (/api/partner/pcb-pos, requirePartner) ───────────────────────
export const PartnerPcbPoListItem = z.object({
  poId: z.number(),
  projectName: z.string(),
  qty: z.number().int(),
  reorderRound: z.number().int(), // 0=원발주, 1..=A/S 회차(화면 배지)
  fulfillmentMode: PcbPoFulfillmentMode,
  status: PcbPoStatus,
  /** 공정 트랙(서버 파생) — 협력사 목록 배지의 문구를 가른다. */
  track: PcbPoTrack,
  /** received=내 조직이 수주 / issued=내 조직(MD)이 하위에 발주. */
  direction: z.enum(['received', 'issued']),
  counterpartyName: z.string(), // received=발주처, issued=하위 협력사
  currency: z.string(),
  priceOriginal: z.number(),
  subCurrency: z.string().nullable(),
  subPriceOriginal: z.number().nullable(),
  deliveryDate: z.string().nullable(),
  remittanceDueOn: z.string().nullable(),
  remittedAt: z.string().nullable(),
  issuedAt: z.string(),
  /** 내 차례(수주 방향 RECEIVER 액션 — 위임·차단 반영). */
  myTurn: z.boolean(),
  /** 직전 EQ 반려 시각(없으면 null) — myTurn 만으로는 **왜** 내 차례인지 모른다(첫 EQ 요청과
   *  반려 뒤 보완이 같은 얼굴이 된다). 포털에 들어오자마자 갈리게 하는 배지의 근거. */
  rejectedAt: z.string().nullable().default(null),
  /** 내가(또는 하위가) **추가 EQ 를 요청**해 발주접수로 돌아와 있다(D20 후속) — 그 시각. 가장 최근
   *  경계가 추가 EQ 요청일 때만 서고 그때 rejectedAt 은 null 이다(서로 배타). 수정한 EQ 를 올리고
   *  다시 승인요청할 차례라는 배지의 근거. */
  reopenedAt: z.string().nullable(),
  /** delegated 수주 발주의 "하위 발주 대기"(EQ 시작 불가) — 이때가 MD 의 차례인데 EQ 사전으로는
   *  actor 가 안 잡혀 홈이 "할 일 없음"으로 침묵했다(MD 실주행 교정). 배지·myTurn 의 근거. */
  eqBlocked: z.boolean().default(false),
});
export type PartnerPcbPoListItemType = z.infer<typeof PartnerPcbPoListItem>;

export const PartnerPcbPoListResponse = z.object({
  result: z.literal(true),
  data: z.object({ items: z.array(PartnerPcbPoListItem), partnerName: z.string() }),
});
export type PartnerPcbPoListResponseType = z.infer<typeof PartnerPcbPoListResponse>;

export const PartnerPcbPoDetail = z.object({
  poId: z.number(),
  specId: z.number(),
  reorderRound: z.number().int(), // 0=원발주, 1..=A/S 회차
  fulfillmentMode: PcbPoFulfillmentMode,
  status: PcbPoStatus,
  /** 공정 트랙(서버 파생) — 상세의 문구·업로드 칸·제출 요건이 전부 이 값에서 갈린다. */
  track: PcbPoTrack,
  direction: z.enum(['received', 'issued']),
  requesterName: z.string(),
  /** 상세의 상대 조직 — received=발주처(requesterName 과 동일), issued=하위 협력사.
   *  MD 가 하위 발주서를 열었을 때 "누구에게 발주한 건지"가 화면에 없던 구멍의 교정
   *  (헤더가 requesterName=자기 조직명을 보여 줬다 — MD 실주행 확정). */
  counterpartyName: z.string().default(''),
  currency: z.string(),
  priceOriginal: z.number(),
  subCurrency: z.string().nullable(),
  subPriceOriginal: z.number().nullable(),
  subExchangeRate: z.number().nullable(),
  paymentTerms: z.string().nullable(),
  remittanceDueOn: z.string().nullable(),
  remittedAt: z.string().nullable(),
  /** 수금 내역(P3.11) — 협력사가 **자기 발주서 건만** 본다. 날짜·금액·메모까지 공개하는
   *  이유는 "언제 얼마 들어왔나" 문의가 전화로 오기 때문이다. 증빙 파일은 내부 자료라
   *  싣지 않는다(관리자 화면 전용).
   *  ※ 형태를 pcb-remittance.ts 에서 import 하지 않고 여기 두는 건 순환 참조 회피다
   *    (그쪽이 이 파일의 PcbPoStatus 를 쓴다). 필드는 관리자 뷰의 부분집합이다. */
  remittances: z
    .array(
      z.object({
        id: z.number(),
        remittedOn: z.string(),
        currency: z.string(),
        amount: z.number(),
        memo: z.string().nullable(),
      }),
    )
    .default([]),
  remittanceSummary: z
    .object({
      currency: z.string(),
      poAmount: z.number(),
      paidAmount: z.number(),
      balance: z.number(),
      status: z.enum(['unpaid', 'partial', 'paid', 'over']),
      count: z.number().int().nonnegative(),
      lastRemittedOn: z.string().nullable(),
    })
    .nullable()
    .default(null),
  deliveryDate: z.string().nullable(),
  memo: z.string().nullable(),
  issuedAt: z.string(),
  eq: z.object({
    files: z.array(PcbEqFileView),
    history: z.array(PcbEqEvent),
    /** 이 발주서에서 내 EQ 역할 — null=차례 아님(관리자 몫 등). */
    myRole: z.enum(PCB_EQ_ROLES).nullable(),
    /** true=MD 가 하위 수주자 대신 진행(보조 스타일 표시). */
    fallback: z.boolean(),
    /** delegated 상위 — EQ 는 하위 발주서에서 진행(delegatePoId). */
    delegatePoId: z.number().nullable(),
    /** delegated 수주인데 하위 발주 전 — "하위에 발주하면 EQ 가 시작됩니다". */
    blocked: z.boolean(),
    /** 스텐실 — 확인 요청에 좌표파일이 필요한가([[pcbStencilSubmitBlockers]] 에 그대로 넘긴다). */
    coordRequired: z.boolean(),
  }),
  /** D20 고객 회신 — 관리자가 협력사에 **전달한 문항형 회차만**(최신 먼저). 전달 전엔 빈 배열.
   *  위임 상위(MD 수주)는 EQ 가 실제로 도는 하위 발주서의 회차를 본다. */
  eqRounds: z.array(PartnerPcbEqRound),
  spec: z.object({
    projectName: z.string(),
    category: z.string(),
    orderCategory: z.string(),
    qty: z.number().int(),
    message: z.string().nullable(),
    specJson: z.record(z.string(), z.unknown()),
    files: z.array(PartnerPcbSpecFile),
  }),
  /** MD 전용 — 내가 발주한 하위 발주서. */
  children: z.array(AdminPcbPoView),
  /** MD 전용 — 하위 발주 프리필 후보(내 하위 트랙의 회신 견적행). */
  childRfqs: z.array(AdminPcbRfqView),
  /** MD 전용·A/S 회차(수주 A′) — 원회차(round 0) 하위 발주 요약. 회차 하위 RFQ 가 없어도
   *  [원발주 조건으로 하위 발주](childRfqId 없는 조건 복사 경로)의 대상 후보가 된다. */
  originChildPos: z
    .array(
      z.object({
        poId: z.number(),
        partnerId: z.number(),
        partnerName: z.string(),
        currency: z.string(),
        priceOriginal: z.number(),
        subCurrency: z.string().nullable(),
        subPriceOriginal: z.number().nullable(),
        paymentTerms: z.string().nullable(),
      }),
    )
    .default([]),
  /** P3 — 이 발주서가 소속된 발송(없으면 null). */
  shipment: PcbShipmentView.nullable(),
  /** P3 — 발송 시작 가능(produced·미배정·출고 게이팅 통과). */
  canShip: z.boolean(),
  /** P3 — MD 출고 게이팅에 걸림(하위 입고 미완료). */
  outboundBlocked: z.boolean(),
  /** 같은 사양의 다른 A/S 회차 발주(내가 볼 수 있는 것만, 회차당 1건 — 원발주 상세의
   *  회차 역링크 재점검 #16). MD 는 같은 회차의 상위·하위가 다 보이므로 수주(내 문서)
   *  우선으로 하나만 고른다. */
  asRounds: z
    .array(
      z.object({
        poId: z.number(),
        reorderRound: z.number().int(),
        status: PcbPoStatus,
      }),
    )
    .default([]),
});
export type PartnerPcbPoDetailType = z.infer<typeof PartnerPcbPoDetail>;

export const PartnerPcbPoDetailResponse = z.object({
  result: z.literal(true),
  data: PartnerPcbPoDetail,
});
export type PartnerPcbPoDetailResponseType = z.infer<typeof PartnerPcbPoDetailResponse>;

// MD 하위 발주 — 하위 회신 견적행 기준(대상·통화·금액 유도, 수정 가능).
// A/S 회차(parentPo.reorderRound>0)는 회차 하위 RFQ 를 만들 경로가 없으므로 childRfqId
// 없이 발주할 수 있다 — 대신 partnerId(대상)를 주면 서버가 원회차(round 0)의 같은 대상
// 하위 발주 조건을 복사한다(proceed 의 A′ 복사와 대칭·레거시 동형 — 회차는 하위 RFQ 없이
// 직발주였다). 원발주(round 0)는 childRfqId 필수 규율 유지(서버 CHILD_RFQ_REQUIRED 400).
export const PartnerPcbChildPoCreateBody = z.object({
  childRfqId: z.number().int().positive().optional(),
  /** childRfqId 생략(회차 조건 복사) 시 대상 하위 협력사 — 원회차 하위 발주와 일치 검증. */
  partnerId: z.number().int().positive().optional(),
  priceOriginal: z.number().positive().optional(),
  paymentTerms: z.string().trim().max(50).nullable().optional(),
  deliveryDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  memo: z.string().trim().max(2000).nullable().optional(),
});
export type PartnerPcbChildPoCreateBodyType = z.infer<typeof PartnerPcbChildPoCreateBody>;

// 발송 전이(보내는측 포털) — 대표 po 경유, 발송(묶음) 단위로 전이한다. 묶음 구성은
// 전이 파라미터가 아니라 **preparing 박스에 담는 행위**(보내기 보드·발송 준비 합류)로
// 확정된다 — 구 withPoIds(전이 순간 일회성 묶기)는 실사용 도달 불가로 폐기(§9 재구성).
export const PcbShipmentAdvanceBody = z.object({
  shipDate: z.string().trim().max(10).nullish(),
  /** 운송수단(국제 전용, 2026-08-16) — '선적 요청'에 얹혀 박제된다. 국내 발송에서 오면
   *  서버가 버린다(mode 게이트). 바꾸려면 되돌리기로 준비 단계에 복귀해 다시 보낸다. */
  transport: ShipmentTransport.nullish(),
  carrier: z.string().trim().max(50).nullish(),
  trackingNumber: z.string().trim().max(100).nullish(),
  trackingUrl: z.string().trim().max(500).nullish(),
  // ── 발송 참조번호(Case ID) 갈래(2026-08-13 재편) ──
  /** '선적 요청' 전이에 얹는 체크 — 자사 주선 발송(관리자가 Case ID·운송장·AWB 처리). */
  caseRefRequested: z.boolean().nullish(),
  caseRefNote: z.string().trim().max(255).nullish(),
  /** 관리자 '선적' 전이에서 운송장과 함께 입력하는 참조번호(요청된 발송의 필수값). */
  caseRef: z.string().trim().max(100).nullish(),
});
export type PcbShipmentAdvanceBodyType = z.infer<typeof PcbShipmentAdvanceBody>;

// ── [📦 PCB 보내기] 보드(/app/partner/pcb-ship) — BOM §6.11 두 칸 모델의 PCB 일반화 ──
// BOM 과 달리 받는 곳이 갈릴 수 있어(관리자/직송 KR·CN·VN/MD) 박스는 **컨텍스트당 1개**다.
// contextKey = 받는측:받는조직:직송지:회차 — 선반 카드가 어느 박스로 담기는지의 매칭 축
// (서버가 담기 시 같은 키의 preparing 발송에 합류시키고, 없으면 새로 만든다).

export const PartnerPcbShipShelfItem = z.object({
  poId: z.number(),
  projectName: z.string(),
  qty: z.number().int(),
  currency: z.string(),
  priceOriginal: z.number(),
  reorderRound: z.number().int(),
  receiverLabel: z.string(), // '샘플피씨비' | '직송 CN' | 'MD ○○'
  contextKey: z.string(), // countryReady=false 면 빈 문자열(컨텍스트 해석 불가)
  outboundBlocked: z.boolean(), // MD 출고 게이팅 — 하위 입고 완료 전 담기 불가
  countryReady: z.boolean(), // 조직 소재 국가 미비 — 담기 불가(관리자 문의)
});
export type PartnerPcbShipShelfItemType = z.infer<typeof PartnerPcbShipShelfItem>;

export const PartnerPcbShipBox = PcbShipmentView.extend({ contextKey: z.string() });
export type PartnerPcbShipBoxType = z.infer<typeof PartnerPcbShipBox>;

export const PartnerPcbShipBoardResponse = z.object({
  result: z.literal(true),
  data: z.object({
    shelf: z.array(PartnerPcbShipShelfItem), // 보낼 물건 — 수주 produced·미편성
    // 곧 보낼 물건 — 수주했지만 생산완료 전(발주접수~생산시작). BOM 은 확인 즉시
    // 선반이지만 PCB 는 생산 머신이 있어, 확인 시점의 가시성은 이 목록이 담당한다.
    producing: z.array(
      z.object({
        poId: z.number(),
        projectName: z.string(),
        qty: z.number().int(),
        status: PcbPoStatus,
        track: PcbPoTrack, // 상태 배지 문구(서버 파생)
      }),
    ),
    boxes: z.array(PartnerPcbShipBox), // 준비 중(preparing) 발송 — 컨텍스트당 1개
    active: z.array(PcbShipmentView), // 발송 시작 후 진행 중(핑퐁·입고 대기)
    doneCount: z.number(),
  }),
});
export type PartnerPcbShipBoardResponseType = z.infer<typeof PartnerPcbShipBoardResponse>;

// 담기 — 서버가 컨텍스트를 해석해 같은 박스에 합류시키거나 새 박스를 만든다.
export const PartnerPcbShipBoxBody = z.object({ poId: z.number().int().positive() });
export type PartnerPcbShipBoxBodyType = z.infer<typeof PartnerPcbShipBoxBody>;

// 완료된 발송 아카이브(포털 재설계 R2 — BOM §6.11 done 분리 미러) — 누적 목록이라
// 보드가 아니라 별도 페이지+페이지네이션. 완료 = 최종 상태 도달 또는 입고 확인.
export const PartnerPcbShipDoneQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});
export type PartnerPcbShipDoneQueryType = z.infer<typeof PartnerPcbShipDoneQuery>;

export const PartnerPcbShipDoneResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(PcbShipmentView),
    total: z.number(),
    page: z.number(),
    pageSize: z.number(),
  }),
});
export type PartnerPcbShipDoneResponseType = z.infer<typeof PartnerPcbShipDoneResponse>;

export const PcbShipmentReceiveBody = z.object({
  note: z.string().trim().max(2000).nullish(),
});
export type PcbShipmentReceiveBodyType = z.infer<typeof PcbShipmentReceiveBody>;

// ── 발송 참조번호(Case ID) — 협력사 요청 → 관리자 입력 → 협력사 운송장(기존 전이) ──
export const PcbShipCaseRefRequestBody = z.object({
  /** 무엇이 필요한지(예: 'DHL 착불 계정번호') — 관리자가 읽고 채운다. */
  note: z.string().trim().max(255).nullish(),
});
export type PcbShipCaseRefRequestBodyType = z.infer<typeof PcbShipCaseRefRequestBody>;

export const AdminPcbShipCaseRefBody = z.object({
  caseRef: z.string().trim().min(1).max(100),
});
export type AdminPcbShipCaseRefBodyType = z.infer<typeof AdminPcbShipCaseRefBody>;

export const PcbInvoiceResponse = z.object({
  result: z.literal(true),
  data: BomInvoiceData,
});
export type PcbInvoiceResponseType = z.infer<typeof PcbInvoiceResponse>;

// ── 관리자 선적 워크큐 (/api/admin/pcb-shipments) ────────────────────────────
export const ADMIN_PCB_SHIPMENT_TABS = ['pending', 'active', 'received', 'all'] as const;
export type AdminPcbShipmentTabType = (typeof ADMIN_PCB_SHIPMENT_TABS)[number];

export const AdminPcbShipmentWorkItem = z.object({
  shipmentId: z.number(),
  poId: z.number(),
  specId: z.number(),
  projectName: z.string(),
  senderName: z.string(),
  receiverKind: z.enum(PCB_SHIPMENT_RECEIVER_KINDS),
  receiverName: z.string(),
  mode: BomShipmentMode,
  status: BomShipmentStatus,
  /** 운송장 — '이동 중' 박스를 큐에서 바로 식별(검색 축이기도 하다). */
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  /** 운송수단 — 해상은 리드타임이 항공과 자릿수로 다르다. 큐에서 그걸 못 가르면
   *  "왜 아직 안 왔나"를 운송장으로 역추론하게 된다(국제 행에만 의미 있다). */
  transport: ShipmentTransport.nullable(),
  poCount: z.number().int(),
  /**
   * 묶음 구성 전체(대표 포함) — 묶음은 **고객(Case) 경계를 넘어** 합류하므로(박스 키에
   * 고객 축이 없다), 대표 프로젝트만 실으면 동반 건이 큐에서 통째로 사라진다(여정 9호).
   * 행 렌더의 정본이기도 하다 — 화면은 박스당 1행이 아니라 구성원마다 한 줄을 세우고,
   * 박스 공통 셀만 rowspan 으로 묶는다(다중 고객 개별 가시성 — 2026-08-12).
   */
  members: z.array(
    z.object({
      poId: z.number(),
      specId: z.number(),
      projectName: z.string(),
      mbId: z.string().nullable(),
      /** od_name > mb_name 사전(lib/pcb-customer) — 없으면 ''. */
      customerName: z.string(),
      /** SMT 의뢰의 파트면 그 의뢰(§13.8) — 화면이 [SMT] 표지와 의뢰로 가는 길을 보인다. 아니면 null. */
      smt: AdminSmtTag.nullable().default(null),
      /** 그 발주서의 확정 납기(ISO, 미정이면 null) — 선적·배송 목록 '납기' 칸(피그마 02-6, 2026-12-06).
       *  묶음이면 구성원마다 납기가 다를 수 있어 박스가 아니라 구성원에 싣는다. */
      deliveryDate: z.string().nullable().default(null),
      /** 이 건의 **앞 구간(하위→MD)** 요약 — MD 경유 건은 한 건이 선적 두 장(하위→MD,
       *  MD→자사)으로 갈라지는데, 자사향 행만 보면 앞 구간 병목(하위가 아직 안 보냈나,
       *  MD 에 묶여 있나)이 안 보인다(2026-08-14 검토). 자사향(받는곳=자사) 행의
       *  구성원에만 싣고, 협력사 구간 행 자신과 MD 무경유 건은 null. */
      mdLeg: z
        .object({
          status: BomShipmentStatus,
          mode: BomShipmentMode,
          receivedAt: z.string().nullable(),
        })
        .nullable()
        .default(null),
    }),
  ),
  receivedAt: z.string().nullable(),
  /** 직송지(D5) — non-null 이면 실물은 자사가 아니라 이 나라의 고객에게 간다(큐 배지). */
  destinationCountry: z.string().nullable(),
  /** 대표 발주의 A/S 회차 — 0=원주문, 1..=재생산 회차(큐 배지). */
  reorderRound: z.number().int(),
  /** 관리자 차례 — 받는측이 관리자이고 다음 전이 주체가 받는측이거나, 최종인데 입고
   *  미확인이거나, **발송 참조번호(Case ID) 요청이 미입력**(협력사가 기다리는 값). */
  adminTurn: z.boolean(),
  /** 발송 참조번호 요청됨·미입력 — 행 배지("Case ID 요청")와 검색 축. */
  caseRefPending: z.boolean(),
  createdAt: z.string(),
});
export type AdminPcbShipmentWorkItemType = z.infer<typeof AdminPcbShipmentWorkItem>;

export const AdminPcbShipmentWorkListResponse = z.object({
  result: z.literal(true),
  data: z.object({
    items: z.array(AdminPcbShipmentWorkItem),
    /** 박스(발송 문서) 수 — 페이징·탭 카운트의 축. */
    total: z.number().int(),
    /** 현재 탭의 발주서 합 — 행은 구성원(발주) 단위로 펼쳐지므로 화면이
     *  "박스 N · 발주 M"을 병기할 수 있게 서버가 함께 센다. */
    poTotal: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    counts: z.object({
      pending: z.number().int(),
      active: z.number().int(),
      received: z.number().int(),
      all: z.number().int(),
    }),
    /** 협력사 구간(받는곳=MD) 숨김 수 — mdLegs=hide 일 때 검색 통과분 중 걸러진 박스 수.
     *  0 이 아니면 화면이 "협력사 구간 N건 숨김"을 말해 소실이 침묵하지 않게 한다. */
    hiddenMdCount: z.number().int().default(0),
  }),
});
export type AdminPcbShipmentWorkListResponseType = z.infer<typeof AdminPcbShipmentWorkListResponse>;
