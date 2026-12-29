import type { FastifyBaseLogger } from 'fastify';
import {
  SMARTSMT_FILE_PART_PATTERN,
  SMARTSMT_MAX_FILE_PARTS,
  SMARTSMT_MAX_STATE_BYTES,
  SmartsmtEnvelope,
  SmartsmtOrderDetailResponse,
  SmartsmtOrderListResponse,
} from '@sp/api-contract';
import type { SmartsmtOrderDetailResponseType, SmartsmtOrderFileType, SmartsmtOrderListItemType } from '@sp/api-contract';
import { prisma } from './prisma';
import {
  checkSmartsmtFiles,
  findSmartsmtSameContent,
  isSameSmartsmtContent,
  recordSmartsmtReceive,
  saveSmartsmtQuote,
  smartsmtQuoteExists,
  summarizeSmartsmtEnvelope,
} from './smartsmt';
import type { SmartsmtReceivedFile } from './smartsmt';
import { attachSmartsmtFiles, readSmartsmtFileChecks } from './smartsmt-attach';
import { SMARTSMT_REPLAY_HEADER } from './smartsmt-confirm';
import { syncSmtParts, syncSmtPartsByOrderId } from './smartsmt-parts';
import { smartsmtTimeoutMs } from './smartsmt-pull';
import { SMARTSMT_PEER, SMARTSMT_SELF, signSmartsmtToken, smartsmtSecret } from './smartsmt-token';

// SmartSMT 견적서 되받기 — 개발 전용 (docs/SMARTSMT_INTEGRATION.md §13.11)
//
// SmartSMT 는 견적서를 한 곳(개발 서버)으로만 보낸다. 로컬 개발기는 바깥에서 닿지 않아 그 전송을 받지 못하고,
// [가져오기]로는 파일 · 작업 상태가 오지 않는다. 그래서 **개발 서버가 받아 둔 전송분을 로컬이 읽어 와 그대로 다시 받는다.**
//
//   GET {SMARTSMT_REPLAY_SOURCE_URL}/api/smartsmt/orders?owner=               그 회원의 의뢰 목록
//   GET {SMARTSMT_REPLAY_SOURCE_URL}/api/smartsmt/orders/:orderId?owner=      견적서 · 작업 상태 · 파일 목록
//   GET {SMARTSMT_REPLAY_SOURCE_URL}/api/smartsmt/orders/:orderId/files/:part 원본 파일
//
// 읽는 주소는 SmartSMT 가 의뢰를 읽어 가는 주소(§10)이고, 토큰도 SmartSMT 의 것(iss=smartsmt, aud=samplepcb)을 만든다 —
// 두 환경이 같은 공유 비밀을 쓰기 때문에 된다. 받은 뒤는 전송과 같은 길(파일 대조 → 저장 → 파트 잇기)이다.
//
// ⚠ 운영 · 개발 서버에는 이 설정(SMARTSMT_REPLAY_*)을 넣지 않는다 — 넣지 않으면 아무 일도 하지 않는다.

/** 수신 기록의 "보낸 곳" 칸에 적는 표지 — 폴러가 한 번 다룬 견적번호를 다시 건드리지 않는 근거다. */
export const SMARTSMT_REPLAY_ADDR_PREFIX = 'replay:';
const REPLAY_ACTOR = 'replay';
const FILE_TIMEOUT_MS = 120_000;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const LIST_PAGE_SIZE = 20;
/** 접속 · 파일서버 실패가 이만큼 이어진 견적은 이 프로세스에서 더 시도하지 않는다(20초마다 큰 파일을 다시 받지 않게). */
const MAX_TRANSIENT_FAILURES = 3;

/** 되받을 환경의 주소(끝의 / 제거). 토큰이 실리므로 https 만 받는다. 없거나 틀리면 null. */
export function smartsmtReplaySource(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = (env.SMARTSMT_REPLAY_SOURCE_URL ?? '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^\s/?#]+$/i.test(value) ? value : null;
}

/** 자동으로 살펴볼 회원 아이디(쉼표로 여럿). 읽기 주소가 회원 단위라 누구의 의뢰를 볼지 알아야 한다. */
export function smartsmtReplayOwners(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = (env.SMARTSMT_REPLAY_OWNERS ?? '').split(',').map((value) => value.trim());
  return [...new Set(values.filter((value) => value !== '' && value.length <= 60))];
}

export interface SmartsmtReplayPollConfig {
  intervalMs: number;
  /** 이 시간 안에 요청된 의뢰만 자동으로 받는다. */
  lookbackMs: number;
}

/** 폴러 설정 — SMARTSMT_REPLAY_POLL=1 이고 주소 · 비밀 · 회원이 모두 있을 때만. 아니면 null(돌지 않는다). */
export function smartsmtReplayPoll(env: NodeJS.ProcessEnv = process.env): SmartsmtReplayPollConfig | null {
  if ((env.SMARTSMT_REPLAY_POLL ?? '').trim() !== '1') return null;
  if (smartsmtReplaySource(env) === null || smartsmtSecret(env) === null || smartsmtReplayOwners(env).length === 0) return null;
  const seconds = Number(env.SMARTSMT_REPLAY_POLL_SECONDS);
  const hours = Number(env.SMARTSMT_REPLAY_LOOKBACK_HOURS);
  return {
    intervalMs: (Number.isFinite(seconds) && seconds >= 10 && seconds <= 3_600 ? seconds : 20) * 1_000,
    lookbackMs: (Number.isFinite(hours) && hours > 0 && hours <= 720 ? hours : 24) * 3_600_000,
  };
}

export type SmartsmtReplayError =
  | 'NOT_CONFIGURED'
  | 'UNREACHABLE'
  | 'AUTH_REJECTED'
  | 'NOT_FOUND'
  | 'BAD_RESPONSE'
  | 'FILE_MISMATCH'
  | 'ORDER_LOCKED'
  | 'FILE_STORE_FAILED';

interface ReplayFailure {
  ok: false;
  error: SmartsmtReplayError;
  message: string;
  /** 다시 해 볼 만한 실패인가(접속 · 파일서버). 아니면 같은 견적을 다시 받아도 결과가 같다. */
  transient: boolean;
}

export type SmartsmtReplayResult =
  | {
      ok: true;
      /** saved 새 견적으로 저장 · duplicate 이미 가진 견적번호 · completed 같은 내용의 견적(가져온 것)에 파일 · 작업 상태를 채움 */
      outcome: 'saved' | 'duplicate' | 'completed';
      /** 이 환경이 보관한 견적번호 — completed 는 원래 갖고 있던 번호다. */
      quoteId: string;
      /** 되받은 환경의 견적번호. */
      sourceQuoteId: string;
      orderId: string;
      /** 이번에 저장한 파일의 파트. */
      files: string[];
    }
  | ReplayFailure;

const fail = (error: SmartsmtReplayError, message: string, transient = false): ReplayFailure => ({ ok: false, error, message, transient });

interface Remote {
  source: string;
  secret: string;
  fetchImpl: typeof fetch;
}

/** 되받을 환경을 부른다 — SmartSMT 가 부르는 것과 같은 토큰. 접속하지 못하면 null. */
async function remoteGet(remote: Remote, path: string, timeoutMs: number): Promise<Response | null> {
  try {
    return await remote.fetchImpl(`${remote.source}${path}`, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${signSmartsmtToken(remote.secret, { iss: SMARTSMT_PEER, aud: SMARTSMT_SELF })}`,
        // SmartSMT 가 견적을 보내려고 읽는 것과 가른다(§33.1).
        [SMARTSMT_REPLAY_HEADER]: '1',
      },
      // 다른 주소로 넘기는 응답은 따라가지 않는다 — 토큰이 엉뚱한 곳으로 가지 않게.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return null;
  }
}

/** JSON 응답을 읽는다. 200 이 아니면 그 실패, 본문을 못 읽으면 접속 실패로 본다. */
async function remoteJson(remote: Remote, path: string): Promise<{ ok: true; json: unknown } | ReplayFailure> {
  const res = await remoteGet(remote, path, smartsmtTimeoutMs());
  if (res === null) return fail('UNREACHABLE', '되받을 환경에 접속하지 못했습니다 (연결 실패 또는 응답 시간 초과)', true);
  if (res.status === 401 || res.status === 403) {
    return fail('AUTH_REJECTED', `되받을 환경이 인증을 받아들이지 않았습니다 (HTTP ${String(res.status)}) — 공유 비밀이 같은지 확인하십시오`);
  }
  if (res.status === 404) return fail('NOT_FOUND', '되받을 환경에 그 의뢰가 없습니다 (주문 번호 또는 회원이 다릅니다)');
  if (res.status !== 200) return fail('BAD_RESPONSE', `되받을 환경이 예상하지 못한 응답을 했습니다 (HTTP ${String(res.status)})`, res.status >= 500);
  try {
    return { ok: true, json: await res.json() };
  } catch {
    return fail('UNREACHABLE', '되받을 환경의 응답을 끝까지 읽지 못했습니다', true);
  }
}

const ownerQuery = (owner: string): string => `owner=${encodeURIComponent(owner)}`;

/** 되받을 환경에 있는 그 회원의 최근 의뢰(첫 쪽). */
export async function listSmartsmtReplayOrders(
  owner: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; items: SmartsmtOrderListItemType[] } | ReplayFailure> {
  const source = smartsmtReplaySource();
  const secret = smartsmtSecret();
  if (source === null || secret === null) return fail('NOT_CONFIGURED', '되받을 주소(SMARTSMT_REPLAY_SOURCE_URL) 또는 공유 비밀이 설정되지 않았습니다');
  const got = await remoteJson({ source, secret, fetchImpl }, `/api/smartsmt/orders?${ownerQuery(owner)}&page_size=${String(LIST_PAGE_SIZE)}`);
  if (!got.ok) return got;
  const parsed = SmartsmtOrderListResponse.safeParse(got.json);
  if (!parsed.success) return fail('BAD_RESPONSE', '되받을 환경의 의뢰 목록을 읽을 수 없습니다');
  return { ok: true, items: parsed.data.data.items };
}

/** 원본 파일 한 개. 못 받았거나 너무 크면 null. */
async function downloadPart(remote: Remote, owner: string, orderId: string, file: SmartsmtOrderFileType): Promise<SmartsmtReceivedFile | null> {
  const res = await remoteGet(remote, `/api/smartsmt/orders/${encodeURIComponent(orderId)}/files/${encodeURIComponent(file.part)}?${ownerQuery(owner)}`, FILE_TIMEOUT_MS);
  if (res?.status !== 200) return null;
  if (Number(res.headers.get('content-length') ?? 0) > MAX_FILE_BYTES) return null;
  try {
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_FILE_BYTES) return null;
    // 올린 쪽의 형식은 읽기 주소에 실리지 않는다 — 내용은 해시로 대조하므로 형식 표시는 뜻이 없다.
    return { part: file.part, filename: file.name, mimetype: 'application/octet-stream', buffer };
  } catch {
    return null;
  }
}

async function downloadParts(remote: Remote, owner: string, orderId: string, files: readonly SmartsmtOrderFileType[]): Promise<SmartsmtReceivedFile[] | null> {
  const out: SmartsmtReceivedFile[] = [];
  for (const file of files) {
    const got = await downloadPart(remote, owner, orderId, file);
    if (got === null) return null;
    out.push(got);
  }
  return out;
}

/** 작업 상태를 보관용 글자로 — 없으면 null. 한도를 넘으면 버린다(전송도 그 크기는 받지 않는다). */
function stateTextOf(state: unknown): string | null {
  if (state === null || state === undefined) return null;
  const text = typeof state === 'string' ? state : JSON.stringify(state);
  return Buffer.byteLength(text) > SMARTSMT_MAX_STATE_BYTES ? null : text;
}

const replayAddr = (source: string): string => `${SMARTSMT_REPLAY_ADDR_PREFIX}${new URL(source).host}`.slice(0, 64);

/**
 * 되받을 환경이 보관한 의뢰 한 건(마지막 견적)을 이 환경에 다시 받는다.
 *  · 같은 견적번호가 이미 있으면 아무것도 하지 않는다(duplicate).
 *  · 마지막 견적과 내용이 같으면([가져오기]로 받은 것 — 번호만 다르다) 새 견적을 만들지 않고 없는 파일 · 작업 상태만 채운다(completed).
 *  · 그 밖에는 전송과 똑같이 저장한다(saved, 출처 replay): 파일 대조 → 저장 → 파트 잇기.
 * 결과가 정해진 시도는 수신 기록에 남는다(보낸 곳 `replay:<호스트>`). `fetchImpl` 은 테스트용.
 */
export async function replaySmartsmtOrder(
  orderId: string,
  owner: string,
  log: FastifyBaseLogger,
  fetchImpl: typeof fetch = fetch,
): Promise<SmartsmtReplayResult> {
  const startedAt = performance.now();
  const source = smartsmtReplaySource();
  const secret = smartsmtSecret();
  if (source === null || secret === null) return fail('NOT_CONFIGURED', '되받을 주소(SMARTSMT_REPLAY_SOURCE_URL) 또는 공유 비밀이 설정되지 않았습니다');
  const remote: Remote = { source, secret, fetchImpl };

  const got = await remoteJson(remote, `/api/smartsmt/orders/${encodeURIComponent(orderId)}?${ownerQuery(owner)}`);
  if (!got.ok) return got;
  const detail = SmartsmtOrderDetailResponse.safeParse(got.json);
  if (!detail.success) return fail('BAD_RESPONSE', '되받을 환경의 의뢰를 읽을 수 없습니다');
  const data: SmartsmtOrderDetailResponseType['data'] = detail.data.data;

  const record = (
    result: 'accepted' | 'duplicate' | 'rejected',
    httpStatus: number,
    reason: string | null,
    message: string,
    bytes: number | null = null,
  ): Promise<void> =>
    recordSmartsmtReceive(
      { result, reason, httpStatus, quoteId: data.quote_id, orderId, bytes, durationMs: performance.now() - startedAt, remoteAddr: replayAddr(source), message },
      log,
    );

  const envelope = SmartsmtEnvelope.safeParse(data.envelope);
  if (!envelope.success) {
    await record('rejected', 400, 'INVALID_ENVELOPE', '되받기 — 견적서를 읽을 수 없습니다');
    return fail('BAD_RESPONSE', '되받을 환경이 준 견적서를 읽을 수 없습니다');
  }
  const summary = summarizeSmartsmtEnvelope(envelope.data);
  if (summary.orderId !== orderId) return fail('BAD_RESPONSE', '되받을 환경이 다른 주문의 견적서를 주었습니다');
  const ids = { sourceQuoteId: summary.quoteId, orderId };

  if (await smartsmtQuoteExists(summary.quoteId)) return { ok: true, outcome: 'duplicate', quoteId: summary.quoteId, ...ids, files: [] };

  const stateText = stateTextOf(data.state);
  const remoteFiles = data.files.filter((file) => SMARTSMT_FILE_PART_PATTERN.test(file.part)).slice(0, SMARTSMT_MAX_FILE_PARTS);

  // 내용이 같은 견적을 이미 갖고 있다 — [가져오기]로 받은 것이다(SmartSMT 는 읽을 때마다 번호만 새로 만든다).
  // 견적을 하나 더 만들지 않고, 그 견적에 없는 파일 · 작업 상태만 채운다.
  const sameAs = await findSmartsmtSameContent(orderId, data.envelope);
  const kept = sameAs === null ? null : await prisma.spSmtQuote.findUnique({ where: { quoteId: sameAs }, select: { id: true, orderRefId: true, files: true, state: true } });
  if (sameAs !== null && kept !== null) {
    const missing = new Set(readSmartsmtFileChecks(kept.files).flatMap((check) => (check.check === 'missing' ? [check.part] : [])));
    const wanted = remoteFiles.filter((file) => missing.has(file.part));
    let attachedParts: string[] = [];
    if (wanted.length > 0) {
      const inputs = await downloadParts(remote, owner, orderId, wanted);
      if (inputs === null) return fail('UNREACHABLE', '되받을 환경에서 원본 파일을 받지 못했습니다', true);
      const attached = await attachSmartsmtFiles(kept.id, inputs, REPLAY_ACTOR, log);
      if (!attached.ok) return fail('FILE_STORE_FAILED', '받은 파일을 파일서버에 저장하지 못했습니다', true);
      attachedParts = attached.attached.map((file) => file.part);
    }
    if (kept.state === null && stateText !== null) await prisma.spSmtQuote.update({ where: { id: kept.id }, data: { state: stateText } });
    // 파일이 생겼으면 그 파일이 있어야 만들 수 있던 파트(PCB · 메탈마스크)를 잇는다.
    if (attachedParts.length > 0) await syncSmtParts(kept.orderRefId, log);
    await record('duplicate', 200, null, `되받기 — 같은 내용의 견적 ${sameAs} 에 채움: ${attachedParts.join(', ') || '파일 없음'}`);
    log.info({ orderId, quoteId: sameAs, files: attachedParts }, 'smartsmt: 되받기 — 같은 내용의 견적에 파일 · 작업 상태를 채웠다');
    return { ok: true, outcome: 'completed', quoteId: sameAs, ...ids, files: attachedParts };
  }

  const received = await downloadParts(remote, owner, orderId, remoteFiles);
  if (received === null) return fail('UNREACHABLE', '되받을 환경에서 원본 파일을 받지 못했습니다', true);
  const checked = checkSmartsmtFiles(summary.manifest, received);
  if (!checked.ok) {
    await record('rejected', 400, 'FILE_MISMATCH', `되받기 — ${checked.message}`);
    return fail('FILE_MISMATCH', checked.message);
  }

  const saved = await saveSmartsmtQuote(
    { summary, envelopeText: JSON.stringify(data.envelope), source: 'replay', files: received, fileChecks: checked.files, knownConfirm: 'any', stateText, receivedAt: new Date() },
    log,
  );
  if (!saved.saved) {
    if (saved.reason === 'duplicate') return { ok: true, outcome: 'duplicate', quoteId: summary.quoteId, ...ids, files: [] };
    if (saved.reason === 'order_locked') {
      await record('rejected', 409, 'ORDER_LOCKED', '되받기 — 이 환경에서 이미 주문된 의뢰라 새 견적을 받지 않았습니다');
      return fail('ORDER_LOCKED', '이 환경에서 이미 주문된 의뢰라 새 견적을 받지 않습니다');
    }
    // 되받기는 확정을 묻지 않는다(knownConfirm 'any') — 남는 것은 파일 저장 실패뿐이다.
    return fail('FILE_STORE_FAILED', saved.reason === 'file_store_failed' ? saved.message : '받은 견적을 저장하지 못했습니다', true);
  }
  await syncSmtPartsByOrderId(orderId, log);
  const parts = received.map((file) => file.part);
  await record('accepted', 200, null, `되받기 — 파일: ${parts.join(', ') || '없음'}`, received.reduce((sum, file) => sum + file.buffer.length, 0));
  log.info({ orderId, quoteId: summary.quoteId, files: parts }, 'smartsmt: 되받기 — 새 견적을 받았다');
  return { ok: true, outcome: 'saved', quoteId: summary.quoteId, ...ids, files: parts };
}

// ── [가져오기] 뒤 — 없는 동봉 파일을 되받을 환경에서 채운다 (§13.17) ────────────────────────────

export type SmartsmtPullFillResult =
  | {
      ok: true;
      /** 파일을 받아 온 환경의 호스트. */
      host: string;
      /** 이번에 붙인 파트. */
      files: string[];
      /** 여전히 없는 파트 — 되받을 환경에도 같은 파일이 없다. */
      missing: string[];
    }
  | (ReplayFailure & { host: string });

/**
 * [가져오기]로 받은 견적의 없는 동봉 파일을 되받을 환경에서 받아 붙인다.
 * SmartSMT 의 가져오기 주소는 견적서(파일의 이름 · 크기 · 해시)만 주고 원본은 주지 않는다 — 원본은 전송을 받은 환경에만 있다.
 *  · 견적서가 적어 둔 **해시와 같은 파일만** 붙는다(attachSmartsmtFiles) — 그 환경이 다른 파일을 갖고 있으면 붙지 않는다.
 *  · 작업 상태는 견적 내용이 같을 때만 채운다(그 환경의 상태는 그 환경이 받은 견적의 것이다).
 *  · 그 환경의 견적번호를 수신 기록에 남긴다 — 폴러가 같은 의뢰를 새 견적으로 또 받지 않게.
 * 되받을 주소가 없는 환경(운영 · 개발 서버), 없는 파일이 없는 견적은 아무 일도 하지 않는다(null).
 */
export async function fillSmartsmtPulledQuote(
  quoteId: string,
  log: FastifyBaseLogger,
  fetchImpl: typeof fetch = fetch,
): Promise<SmartsmtPullFillResult | null> {
  const startedAt = performance.now();
  const source = smartsmtReplaySource();
  const secret = smartsmtSecret();
  if (source === null || secret === null) return null;
  const quote = await prisma.spSmtQuote.findUnique({
    where: { quoteId },
    select: { id: true, orderId: true, orderRefId: true, files: true, state: true, envelope: true, order: { select: { ownerMbId: true } } },
  });
  if (quote === null) return null;
  // 해시가 없는 목록 항목은 대조할 값이 없어 붙일 수 없다.
  const lacking = readSmartsmtFileChecks(quote.files).filter((check) => check.check === 'missing' && check.sha256 !== null);
  if (lacking.length === 0) return null;

  const host = new URL(source).host;
  const failed = (failure: ReplayFailure): SmartsmtPullFillResult => ({ ...failure, host });
  const owner = quote.order.ownerMbId ?? '';
  // 읽기 주소는 회원 단위다 — 누구의 의뢰인지 모르면 물을 수 없다.
  if (owner === '') return failed(fail('NOT_FOUND', '의뢰한 회원을 알 수 없어 되받을 환경에 물을 수 없습니다'));
  const remote: Remote = { source, secret, fetchImpl };
  const got = await remoteJson(remote, `/api/smartsmt/orders/${encodeURIComponent(quote.orderId)}?${ownerQuery(owner)}`);
  if (!got.ok) return failed(got);
  const detail = SmartsmtOrderDetailResponse.safeParse(got.json);
  if (!detail.success) return failed(fail('BAD_RESPONSE', '되받을 환경의 의뢰를 읽을 수 없습니다'));
  const data: SmartsmtOrderDetailResponseType['data'] = detail.data.data;

  // 없는 파트만 받는다. 그 환경이 해시를 알려 주면 다른 파일은 받지도 않는다.
  const wantedHash = new Map(lacking.map((check) => [check.part, check.sha256]));
  const wanted = data.files
    .filter((file) => SMARTSMT_FILE_PART_PATTERN.test(file.part) && wantedHash.has(file.part))
    .filter((file) => file.sha256 === null || file.sha256 === wantedHash.get(file.part))
    .slice(0, SMARTSMT_MAX_FILE_PARTS);
  let attachedParts: string[] = [];
  if (wanted.length > 0) {
    const inputs = await downloadParts(remote, owner, quote.orderId, wanted);
    if (inputs === null) return failed(fail('UNREACHABLE', '되받을 환경에서 원본 파일을 받지 못했습니다', true));
    const attached = await attachSmartsmtFiles(quote.id, inputs, REPLAY_ACTOR, log);
    if (!attached.ok) return failed(fail('FILE_STORE_FAILED', '받은 파일을 파일서버에 저장하지 못했습니다', true));
    attachedParts = attached.attached.map((file) => file.part);
  }

  const stateText = stateTextOf(data.state);
  if (quote.state === null && stateText !== null) {
    let same = false;
    try {
      same = isSameSmartsmtContent(JSON.parse(quote.envelope), data.envelope);
    } catch {
      // 보관한 견적서를 읽지 못하면 같은지 알 수 없다 — 채우지 않는다.
    }
    if (same) await prisma.spSmtQuote.update({ where: { id: quote.id }, data: { state: stateText } });
  }
  // 파일이 생겼으면 그 파일이 있어야 만들 수 있던 파트(PCB · 메탈마스크)를 잇는다.
  if (attachedParts.length > 0) await syncSmtParts(quote.orderRefId, log);

  const attachedSet = new Set(attachedParts);
  const missing = lacking.map((check) => check.part).filter((part) => !attachedSet.has(part));
  await recordSmartsmtReceive(
    {
      result: 'duplicate',
      reason: null,
      httpStatus: 200,
      quoteId: data.quote_id,
      orderId: quote.orderId,
      bytes: null,
      durationMs: performance.now() - startedAt,
      remoteAddr: replayAddr(source),
      message: `가져오기 — 견적 ${quoteId} 에 채움: ${attachedParts.join(', ') || '파일 없음'}`,
    },
    log,
  );
  log.info({ orderId: quote.orderId, quoteId, files: attachedParts, missing }, 'smartsmt: 가져온 견적의 동봉 파일을 되받을 환경에서 채웠다');
  return { ok: true, host, files: attachedParts, missing };
}

// ── 폴러 — 새로 들어온 의뢰를 알아서 되받는다 ──────────────────────────────────────────────

const transientFailures = new Map<string, number>();
let lastListError: string | null = null;

/** 테스트용 — 폴러가 기억한 실패를 지운다. */
export const resetSmartsmtReplayPoll = (): void => {
  transientFailures.clear();
  lastListError = null;
};

/**
 * 한 바퀴 — 설정한 회원들의 최근 의뢰 가운데 **이 환경이 아직 다루지 않은 견적**을 되받는다.
 * "다루었다" = 그 견적번호의 견적이 있거나, 되받은 기록이 수신 기록에 있다. 그래서 되받은 의뢰를 지워도 다시 생기지 않는다
 * (다시 받으려면 스크립트로 주문 번호를 지정한다). 돌려주는 값은 이번에 시도한 것들이다.
 */
export async function pollSmartsmtReplay(
  log: FastifyBaseLogger,
  config: Pick<SmartsmtReplayPollConfig, 'lookbackMs'>,
  fetchImpl: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<SmartsmtReplayResult[]> {
  const results: SmartsmtReplayResult[] = [];
  for (const owner of smartsmtReplayOwners()) {
    const listed = await listSmartsmtReplayOrders(owner, fetchImpl);
    if (!listed.ok) {
      // 되받을 환경이 내려가 있으면 바퀴마다 같은 줄이 쌓인다 — 사유가 바뀔 때만 남긴다.
      if (lastListError !== listed.error) log.warn({ error: listed.error }, `smartsmt: 되받기 — ${listed.message}`);
      lastListError = listed.error;
      continue;
    }
    lastListError = null;
    const fresh = listed.items.filter((item) => Date.parse(item.requested_at) >= now - config.lookbackMs);
    if (fresh.length === 0) continue;
    const quoteIds = fresh.map((item) => item.quote_id);
    const [have, logged] = await Promise.all([
      prisma.spSmtQuote.findMany({ where: { quoteId: { in: quoteIds } }, select: { quoteId: true } }),
      prisma.spSmtReceiveLog.findMany({
        where: { quoteId: { in: quoteIds }, remoteAddr: { startsWith: SMARTSMT_REPLAY_ADDR_PREFIX } },
        select: { quoteId: true },
      }),
    ]);
    const known = new Set([...have, ...logged].map((row) => row.quoteId));
    // 목록은 최근 것부터다 — 먼저 요청된 것부터 받는다.
    for (const item of fresh.filter((entry) => !known.has(entry.quote_id)).reverse()) {
      if ((transientFailures.get(item.quote_id) ?? 0) >= MAX_TRANSIENT_FAILURES) continue;
      const result = await replaySmartsmtOrder(item.order_id, owner, log, fetchImpl);
      results.push(result);
      if (result.ok) continue;
      if (result.transient) transientFailures.set(item.quote_id, (transientFailures.get(item.quote_id) ?? 0) + 1);
      else transientFailures.set(item.quote_id, MAX_TRANSIENT_FAILURES);
      log.warn({ orderId: item.order_id, quoteId: item.quote_id, error: result.error }, `smartsmt: 되받기 실패 — ${result.message}`);
    }
  }
  return results;
}
