import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import { SMARTSMT_FILE_PART_PATTERN, SMARTSMT_MAX_FILE_PARTS, SMARTSMT_MAX_STATE_BYTES, smartsmtProcessesOf, smartsmtQuoteSets } from '@sp/api-contract';
import type { SmartsmtEnvelopeType, SmartsmtInboundReason } from '@sp/api-contract';
import { deleteFromFileServer, uploadToFileServer } from './file-server';
import type { UploadedFileType } from './file-server';
import { prisma } from './prisma';
import { readSmtSeenConfirm, unknownSmtConfirm } from './smartsmt-confirm';
import type { SmtConfirmNow, SmtKnownConfirm, SmtSeenConfirm } from './smartsmt-confirm';
import { changeSmtCart, isSmtOrderedAlready, releaseSmtCart } from './smartsmt-shop-order';
import { smtSupplyFactsOfText, suppliedPartLinesOfText } from './smartsmt-supplied';

// SmartSMT 견적서 수신 — 읽기·대조·저장 (docs/SMARTSMT_INTEGRATION.md §4).
//
// 원칙: sp-node 는 계산하지 않는다. 받은 견적서를 통째로 보관하고, 목록에 필요한 값만 뽑아 올린다.
// 보내는 쪽은 재시도가 없으므로 "모르는 값이라 거절"하지 않는다 — 뽑아 올리지 못한 칸은 null 로 둔다.

/** 파일서버 버킷 — 다른 모듈(gerber·bom·develop·market)과 섞이지 않게 따로 둔다. */
export const SMARTSMT_FILE_SERVICE_TYPE = process.env.SMARTSMT_FILE_SERVICE_TYPE ?? 'smt';
export const SMARTSMT_FILE_REF_TYPE = 'sp_smt_quote';
/** envelope 값 파트 한도 — multipart 기본(1MB)으로는 줄 수가 많은 견적서가 잘린다. */
export const SMARTSMT_MAX_ENVELOPE_BYTES = 8 * 1024 * 1024;

// 보관 종류(sp_file.fileType) — 아는 파트는 다른 모듈과 같은 이름을 쓰고, 모르는 파트는 파트 이름 그대로 둔다.
const FILE_TYPE_BY_PART: Readonly<Record<string, string>> = { gerber_archive: 'gerber' };
export const smartsmtFileTypeOf = (part: string): string => FILE_TYPE_BY_PART[part] ?? part;
/** 번호 · 견적서 · 작업 상태 · 본 확정 자리의 이름은 파일로 치지 않는다. 그 밖에는 이름 규칙만 본다(SmartSMT 가 파트를 늘려도 받는다). */
const RESERVED_PARTS: readonly string[] = ['envelope', 'quote_id', 'order_id', 'state', 'confirmed'];

/** 실패 사유의 문장 — SmartSMT 가 부르는 주소(견적서 전송 · 의뢰 읽기)가 함께 쓴다. */
export const SMARTSMT_REASON_MESSAGES: Record<SmartsmtInboundReason, string> = {
  NO_TOKEN: '토큰이 없습니다',
  BAD_TOKEN: '토큰을 읽을 수 없거나 서명이 맞지 않습니다',
  WRONG_AUDIENCE: '토큰의 만든 쪽 또는 받는 쪽이 맞지 않습니다',
  EXPIRED: '토큰이 만료됐습니다',
  NOT_CONFIGURED: 'SmartSMT 연동이 설정되지 않았습니다',
  INVALID_REQUEST: '요청을 읽을 수 없습니다 (multipart/form-data 여야 합니다)',
  TOO_LARGE: '파일 또는 견적서가 허용 크기를 넘습니다',
  INVALID_ENVELOPE: '견적서(envelope)가 없거나 꼭 있어야 하는 칸이 없습니다',
  ID_MISMATCH: 'quote_id 또는 order_id 가 견적서 안의 값과 다릅니다',
  NOT_FOUND: '의뢰를 찾을 수 없습니다',
  FILE_MISMATCH: '동봉 파일이 견적서의 파일 목록과 다릅니다',
  FILE_STORE_FAILED: '동봉 파일을 저장하지 못했습니다. 다시 보내 주십시오',
  ORDER_LOCKED: '이미 주문된 의뢰라 새 견적을 받지 않습니다. 내용이 바뀌면 새 의뢰로 보내 주십시오',
  NOT_CONFIRMED: '아직 담당자가 확정하지 않은 의뢰입니다',
  CONFIRM_CHANGED: '확정 견적이 바뀌었습니다. 의뢰를 다시 읽어 주십시오',
};
const isFilePart = (name: string): boolean => !RESERVED_PARTS.includes(name) && SMARTSMT_FILE_PART_PATTERN.test(name);

// ── 견적서에서 목록용 값 뽑기 ───────────────────────────────────────────────────────────

type JsonObject = Record<string, unknown>;

const asObject = (value: unknown): JsonObject | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
const asText = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;
/** 금액 — null 은 "미정", 0 은 "0원"이다. 숫자가 아니면 미정으로 둔다. Decimal(16,2) 범위 밖도 미정. */
const asAmount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) < 1e14 ? value : null;

/** 날짜 — 앞 열 자가 실제로 있는 YYYY-MM-DD 일 때만. 그 밖의 글은 지정하지 않은 것으로 본다. */
const asDay = (value: unknown): string | null => {
  const day = typeof value === 'string' ? value.trim().slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day) ? day : null;
};

/** 견적서 안의 파일 목록 한 줄(header.files). */
export interface SmartsmtManifestEntry {
  part: string;
  name: string | null;
  bytes: number | null;
  sha256: string | null;
}

export interface SmartsmtEnvelopeSummary {
  quoteId: string;
  orderId: string;
  envelopeVersion: string;
  madeAt: Date | null;
  currency: string | null;
  lang: string | null;
  strategy: string | null;
  quoteStatus: string | null;
  quantity: number | null;
  /** quote.total — SMT 작업비만. */
  smtTotal: number | null;
  finalSupplyPrice: number | null;
  finalVat: number | null;
  /** quote.integrated.totals.total — 최종 금액. */
  finalTotal: number | null;
  /** quote.estimated_total — SMT 작업비 추정. 확정 금액(smtTotal)이 미정일 때 SmartSMT 가 싣는 가견적. */
  smtEstimatedTotal: number | null;
  /** quote.integrated.totals.estimated_total — 최종 금액 추정(고객 화면의 "최종합계"). 확정 금액이 아니다. */
  finalEstimatedTotal: number | null;
  /** quote.integrated.blocked_by — 비어 있지 않으면 합계 미확정. 칸이 없으면 null. */
  blockedBy: string[] | null;
  ownerMbId: string | null;
  ownerName: string | null;
  /** header.title — 의뢰 이름. 오지 않으면 null(화면이 파일 이름으로 대신한다). */
  title: string | null;
  /** header.processes — 이 주문에서 시킨 공정. null = 전부(칸이 없거나 빈 목록). */
  processes: string[] | null;
  /** header.due_date — 고객 희망 납기(YYYY-MM-DD). */
  dueOn: string | null;
  manifest: SmartsmtManifestEntry[];
}

/**
 * 검증을 통과한 견적서에서 목록·정렬용 값을 뽑는다. 순수 함수.
 * `user_edits` · `files` 가 JSON 어디에 놓이는지는 SmartSMT 문서에 없다(§6-2) — 머리 안과 최상위를 둘 다 본다.
 */
export function summarizeSmartsmtEnvelope(envelope: SmartsmtEnvelopeType): SmartsmtEnvelopeSummary {
  const header = envelope.header as JsonObject;
  const quote: JsonObject = envelope.quote;
  const top = envelope as JsonObject;
  const totals = asObject(asObject(quote.integrated)?.totals);
  const blocked = asObject(quote.integrated)?.blocked_by;
  const edits = asObject(header.user_edits) ?? asObject(top.user_edits);
  const fileList = Array.isArray(header.files) ? header.files : Array.isArray(top.files) ? top.files : [];
  const madeAt = new Date(envelope.header.made_at);

  return {
    quoteId: envelope.header.quote_id,
    orderId: envelope.header.order_id,
    envelopeVersion: envelope.envelope_version,
    madeAt: Number.isNaN(madeAt.getTime()) ? null : madeAt,
    currency: asText(header.currency, 8),
    lang: asText(header.lang, 8),
    strategy: asText(header.strategy, 16) ?? asText(quote.strategy, 16),
    quoteStatus: asText(quote.quote_status, 32),
    // SMT 작업비를 셈하지 못한 견적서에는 quote.quantity 가 없다 — 머리의 세트 수로 채운다(§29.4).
    quantity: smartsmtQuoteSets(envelope),
    smtTotal: asAmount(quote.total),
    finalSupplyPrice: asAmount(totals?.supply_price),
    finalVat: asAmount(totals?.vat),
    finalTotal: asAmount(totals?.total),
    smtEstimatedTotal: asAmount(quote.estimated_total),
    finalEstimatedTotal: asAmount(totals?.estimated_total),
    blockedBy: Array.isArray(blocked) ? blocked.map((item) => String(item).slice(0, 64)) : null,
    ownerMbId: asText(edits?.owner_mb_id, 60),
    ownerName: asText(edits?.owner_name, 191),
    title: asText(header.title, 191),
    processes: smartsmtProcessesOf(envelope)?.map((item) => item.slice(0, 32)) ?? null,
    dueOn: asDay(header.due_date),
    manifest: fileList.flatMap((entry) => {
      const row = asObject(entry);
      const part = asText(row?.part, 32);
      if (row === null || part === null) return [];
      return [{
        part,
        name: asText(row.name, 255),
        bytes: typeof row.bytes === 'number' && Number.isFinite(row.bytes) ? row.bytes : null,
        sha256: asText(row.sha256, 64)?.toLowerCase() ?? null,
      }];
    }),
  };
}

// ── 동봉 파일 대조 ──────────────────────────────────────────────────────────────────────

export interface SmartsmtReceivedFile {
  /** multipart 파트 이름 — gerber_archive · bom · cpl 과 그 밖의 이름(규칙: SMARTSMT_FILE_PART_PATTERN). */
  part: string;
  filename: string;
  mimetype: string;
  buffer: Buffer;
}

/**
 * 파일 대조 결과 한 줄(sp_smt_quote.files).
 *  match    — 견적서 목록의 크기·해시와 같다
 *  unlisted — 파일은 왔는데 견적서 목록에 없다(대조할 값이 없어 받은 값만 기록)
 *  missing  — 견적서 목록에는 있는데 파일이 오지 않았다(가져오기로 받은 견적은 전부 이쪽)
 */
export interface SmartsmtFileCheck {
  part: string;
  name: string | null;
  bytes: number | null;
  sha256: string | null;
  check: 'match' | 'unlisted' | 'missing';
}

export type SmartsmtFileCheckResult =
  | { ok: true; files: SmartsmtFileCheck[] }
  | { ok: false; message: string };

/** 받은 파일을 견적서의 파일 목록과 대조한다. 크기나 해시가 다르면 거절한다(전송 중 손상·바꿔치기). 순수 함수. */
export function checkSmartsmtFiles(
  manifest: readonly SmartsmtManifestEntry[],
  received: readonly SmartsmtReceivedFile[],
): SmartsmtFileCheckResult {
  const files: SmartsmtFileCheck[] = [];
  for (const file of received) {
    const listed = manifest.find((entry) => entry.part === file.part);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    if (listed !== undefined) {
      if (listed.bytes !== null && listed.bytes !== file.buffer.length) {
        return { ok: false, message: `${file.part} 파일의 크기가 견적서와 다릅니다` };
      }
      if (listed.sha256 !== null && listed.sha256 !== sha256) {
        return { ok: false, message: `${file.part} 파일의 해시가 견적서와 다릅니다` };
      }
    }
    files.push({
      part: file.part,
      name: file.filename,
      bytes: file.buffer.length,
      sha256,
      check: listed === undefined ? 'unlisted' : 'match',
    });
  }
  for (const entry of manifest) {
    if (received.some((file) => file.part === entry.part)) continue;
    files.push({ part: entry.part, name: entry.name, bytes: entry.bytes, sha256: entry.sha256, check: 'missing' });
  }
  return { ok: true, files };
}

// ── multipart 읽기 ─────────────────────────────────────────────────────────────────────

export interface SmartsmtParts {
  /** envelope 파트 — 객체 또는 아직 파싱하지 않은 값. 없으면 undefined. */
  envelope: unknown;
  /** envelope 가 글자로 왔다면 받은 글자 그대로(보관용). 객체로 왔다면 null. */
  envelopeText: string | null;
  quoteId: string | null;
  orderId: string | null;
  files: SmartsmtReceivedFile[];
  /** 작업 상태(state 파트) — 받은 글자 그대로(객체로 왔으면 다시 글자로). 오지 않았으면 null. */
  stateText: string | null;
  /** 작업 상태가 한도(SMARTSMT_MAX_STATE_BYTES)를 넘었다 — 호출부가 413 으로 답한다. */
  stateTooLarge: boolean;
  /** 견적을 보낸 창이 본 확정(confirmed 파트, §33.1). 오지 않았거나 읽을 수 없으면 null. */
  seenConfirm: SmtSeenConfirm | null;
  /** 읽지 않고 버린 파트 이름(모르는 파트·중복 파트·읽을 수 없는 confirmed). */
  ignored: string[];
}

const discard = (stream: NodeJS.ReadableStream): Promise<void> =>
  pipeline(stream, new Writable({ write: (_chunk, _encoding, callback) => { callback(); } }));

/**
 * 견적서 전송의 multipart 파트를 읽는다. **호출 전에 인증을 끝낼 것** — 파일을 메모리에 올린다.
 *
 * ⚠ `@fastify/multipart` 는 Content-Type 이 `application/json` 인 값 파트를 **객체로 바꿔** 넘긴다
 *   (글자가 아니다). 공용 `collectMultipart`(lib/market.ts)는 글자가 아닌 값을 버리므로 여기에 쓰면
 *   견적서가 사라진다. 그래서 따로 읽는다. envelope 가 글자나 파일 파트로 와도 받는다.
 */
export async function collectSmartsmtParts(request: FastifyRequest): Promise<SmartsmtParts> {
  const out: SmartsmtParts = {
    envelope: undefined,
    envelopeText: null,
    quoteId: null,
    orderId: null,
    files: [],
    stateText: null,
    stateTooLarge: false,
    seenConfirm: null,
    ignored: [],
  };
  // 작업 상태는 뜻을 보지 않는다 — 글자로 보관한다. 첫 번째 것만 받는다.
  const stateTaken = (): boolean => out.stateText !== null || out.stateTooLarge;
  const takeState = (text: string, truncated: boolean): void => {
    if (truncated || Buffer.byteLength(text) > SMARTSMT_MAX_STATE_BYTES) out.stateTooLarge = true;
    else out.stateText = text;
  };
  const takeEnvelopeText = (text: string): void => {
    out.envelopeText = text;
    try {
      out.envelope = JSON.parse(text) as unknown;
    } catch {
      out.envelope = undefined;
    }
  };

  for await (const part of request.parts({ limits: { fieldSize: SMARTSMT_MAX_ENVELOPE_BYTES } })) {
    if (part.type === 'file') {
      if (part.fieldname === 'envelope' && out.envelope === undefined && out.envelopeText === null) {
        takeEnvelopeText((await part.toBuffer()).toString('utf8'));
      } else if (part.fieldname === 'state' && !stateTaken()) {
        takeState((await part.toBuffer()).toString('utf8'), false);
      } else if (
        isFilePart(part.fieldname) &&
        out.files.length < SMARTSMT_MAX_FILE_PARTS &&
        !out.files.some((file) => file.part === part.fieldname)
      ) {
        out.files.push({
          part: part.fieldname,
          filename: part.filename,
          mimetype: part.mimetype,
          buffer: await part.toBuffer(),
        });
      } else {
        // 파일 스트림은 끝까지 읽어야 다음 파트로 넘어간다.
        await discard(part.file);
        out.ignored.push(part.fieldname);
      }
      continue;
    }
    if (part.fieldname === 'envelope' && out.envelope === undefined && out.envelopeText === null) {
      if (typeof part.value === 'string') takeEnvelopeText(part.value);
      else out.envelope = part.value;
    } else if (part.fieldname === 'quote_id' && typeof part.value === 'string') {
      out.quoteId = part.value.trim();
    } else if (part.fieldname === 'order_id' && typeof part.value === 'string') {
      out.orderId = part.value.trim();
    } else if (part.fieldname === 'state' && !stateTaken()) {
      // application/json 값 파트는 객체로 온다(위 ⚠) — 다시 글자로 만들어 둔다.
      if (typeof part.value === 'string') takeState(part.value, part.valueTruncated);
      else takeState(JSON.stringify(part.value), false);
    } else {
      // 첫 번째 confirmed 만 읽는다. 읽을 수 없는 값은 오지 않은 것으로 보고 이름만 남긴다.
      const seen = part.fieldname === 'confirmed' && out.seenConfirm === null ? readSmtSeenConfirm(part.value) : null;
      if (seen === null) out.ignored.push(part.fieldname);
      else out.seenConfirm = seen;
    }
  }
  return out;
}

// ── 저장 ──────────────────────────────────────────────────────────────────────────────

export const smartsmtQuoteExists = async (quoteId: string): Promise<boolean> =>
  (await prisma.spSmtQuote.findUnique({ where: { quoteId }, select: { id: true } })) !== null;

export type SmartsmtSaveResult =
  | { saved: true }
  | { saved: false; reason: 'duplicate' }
  /** 이미 주문된 의뢰 — 새 견적을 받지 않는다(docs §13). */
  | { saved: false; reason: 'order_locked' }
  /** 담당자가 확정한 의뢰인데 그 확정을 알고 한 일이 아니다 — 확정을 그대로 두고 받지 않는다(§33.1). confirmed 는 지금 확정이다. */
  | { saved: false; reason: 'confirm_changed'; confirmed: SmtConfirmNow }
  | { saved: false; reason: 'file_store_failed'; message: string };

const toDecimal = (value: number | null): Prisma.Decimal | null =>
  value === null ? null : new Prisma.Decimal(value);

/** 이미 올린 파일을 되돌린다(저장이 끝까지 가지 못했을 때). 실패해도 흐름을 막지 않는다. */
async function removeUploaded(uploaded: readonly UploadedFileType[], log: FastifyBaseLogger): Promise<void> {
  for (const file of uploaded) {
    try {
      await deleteFromFileServer(file.pathToken);
    } catch (err) {
      log.warn({ err }, 'smartsmt: 올린 파일을 되돌리지 못했습니다');
    }
  }
}

/** 새 견적을 저장하려는데 고객이 결제하는 중이면 기다리는 시간(초). */
const RECEIVE_PAYING_WAIT_SECONDS = 10;

/**
 * 견적서 1건을 저장한다. 순서: 파일서버 → DB(주문 upsert · 견적 · 최신 견적 연결 · 담아 둔 카트 줄 빼기 · 파일 행).
 * 파일 저장이 실패하면 견적만 반쪽으로 남기지 않는다 — 보내는 쪽이 다시 보내면 된다.
 * 주문된 의뢰는 새 견적을 받지 않는다(docs §13). 파일을 올리는 데 몇 초가 걸리므로(운영 평균 1.6초) 그사이 결제됐는지를 **저장할 때 의뢰를 잠그고**
 * 다시 본다(§29.10) — 전에는 결제한 의뢰의 최신 견적이 바뀌어 고객에게 확정 견적서가 사라졌다. 확정한 의뢰도 같은 두 번으로 가린다: 지금 확정을
 * 모르고 보낸 견적이면 받지 않는다(§33.1) — 받으면 확정이 말없이 풀린다.
 * 같은 quote_id 가 동시에 두 번 오면 유니크 제약이 한쪽을 막고, 진 쪽은 올린 파일을 되돌린다.
 */
export async function saveSmartsmtQuote(
  input: {
    summary: SmartsmtEnvelopeSummary;
    envelopeText: string;
    /** push 전송 · pull 가져오기 · replay 되받기(개발 — 다른 환경이 받은 전송분을 다시 받음, docs §13.11). */
    source: 'push' | 'pull' | 'replay';
    files: readonly SmartsmtReceivedFile[];
    fileChecks: readonly SmartsmtFileCheck[];
    /** 보낸 창이 본 확정 · 담당자가 풀겠다고 한 확정 — 지금 확정과 다르면 받지 않는다. */
    knownConfirm: SmtKnownConfirm;
    /** 작업 상태(state 파트). 가져오기(pull)에는 없다. */
    stateText?: string | null;
    receivedAt: Date;
  },
  log: FastifyBaseLogger,
): Promise<SmartsmtSaveResult> {
  const { summary, files, receivedAt } = input;

  // 받지 않을 의뢰면 파일을 올리기 전에 가린다. 저장할 때 다시 본다.
  if (await isSmtOrderedAlready(summary.orderId)) return { saved: false, reason: 'order_locked' };
  const unknown = await unknownSmtConfirm(summary.orderId, input.knownConfirm);
  if (unknown !== null) return { saved: false, reason: 'confirm_changed', confirmed: unknown };

  // 파일서버는 한 요청에 한 파일만 받는다. 하나씩 올려야 중간에 실패했을 때 앞의 것을 되돌릴 수 있다.
  const uploaded: UploadedFileType[] = [];
  try {
    for (const file of files) {
      const [stored] = await uploadToFileServer(
        [{ buffer: file.buffer, filename: file.filename, mimetype: file.mimetype }],
        SMARTSMT_FILE_SERVICE_TYPE,
      );
      if (stored === undefined) throw new Error('file server returned no entry');
      uploaded.push(stored);
    }
  } catch (err) {
    log.error({ err }, 'smartsmt: 파일서버 저장 실패');
    await removeUploaded(uploaded, log);
    return { saved: false, reason: 'file_store_failed', message: '동봉 파일을 저장하지 못했습니다' };
  }

  // 결제를 처리하고 있으면 끝나기를 기다린다 — 보내는 쪽(SmartSMT)은 다시 보내지 않는다. 그래도 끝나지 않으면 주문된 것으로 본다.
  const write = () =>
    changeSmtCart({ orderId: summary.orderId }, async (tx, now): Promise<SmartsmtSaveResult> => {
      if (now?.state === 'ordered') return { saved: false, reason: 'order_locked' };
      const confirmed = await unknownSmtConfirm(summary.orderId, input.knownConfirm, tx);
      if (confirmed !== null) return { saved: false, reason: 'confirm_changed', confirmed };
      // 주인 · 의뢰 이름은 온 값이 있을 때만 바꾼다(칸이 빠진 견적이 앞의 값을 지우지 않게).
      const owner = {
        ...(summary.ownerMbId === null ? {} : { ownerMbId: summary.ownerMbId }),
        ...(summary.ownerName === null ? {} : { ownerName: summary.ownerName }),
        ...(summary.title === null ? {} : { title: summary.title }),
      };
      const order = await tx.spSmtOrder.upsert({
        where: { orderId: summary.orderId },
        create: { orderId: summary.orderId, ...owner, quoteCount: 1, firstReceivedAt: receivedAt, lastReceivedAt: receivedAt },
        update: { ...owner, quoteCount: { increment: 1 }, lastReceivedAt: receivedAt },
        select: { id: true },
      });
      const quote = await tx.spSmtQuote.create({
        data: {
          orderRefId: order.id,
          quoteId: summary.quoteId,
          orderId: summary.orderId,
          source: input.source,
          envelopeVersion: summary.envelopeVersion.slice(0, 16),
          madeAt: summary.madeAt,
          currency: summary.currency,
          lang: summary.lang,
          strategy: summary.strategy,
          quoteStatus: summary.quoteStatus,
          quantity: summary.quantity,
          smtTotal: toDecimal(summary.smtTotal),
          finalSupplyPrice: toDecimal(summary.finalSupplyPrice),
          finalVat: toDecimal(summary.finalVat),
          finalTotal: toDecimal(summary.finalTotal),
          smtEstimatedTotal: toDecimal(summary.smtEstimatedTotal),
          finalEstimatedTotal: toDecimal(summary.finalEstimatedTotal),
          blockedBy: summary.blockedBy ?? Prisma.DbNull,
          processes: summary.processes ?? Prisma.DbNull,
          dueOn: summary.dueOn,
          suppliedPartLines: suppliedPartLinesOfText(input.envelopeText),
          ...smtSupplyFactsOfText(input.envelopeText),
          state: input.stateText ?? null,
          files: input.fileChecks.map((check) => ({ ...check })),
          envelope: input.envelopeText,
          receivedAt,
        },
        select: { id: true },
      });
      // 최신 = 마지막에 받은 견적(SmartSMT 의 최신 판정 기준은 미확인 — 문서 §6-4).
      // 전에 담았던 견적의 표시는 지운다(§29.4) — 남아 있으면 그 옛 견적을 지금 견적으로 읽어, 새 견적의 트랙 금액 · 세트 수를 보지 않는다.
      // 카트에만 담긴 의뢰면 그 카트 줄을 함께 뺀다(옛 금액으로 주문되지 않게).
      if (now !== null) await releaseSmtCart(tx, now);
      await tx.spSmtOrder.update({ where: { id: order.id }, data: { latestQuoteId: quote.id, orderedQuoteId: null } });
      for (const [index, file] of files.entries()) {
        const stored = uploaded[index];
        if (stored === undefined) continue;
        await tx.spFile.create({
          data: {
            refType: SMARTSMT_FILE_REF_TYPE,
            refId: quote.id,
            uploadFileName: stored.uploadFileName.slice(0, 255),
            originFileName: stored.originFileName.slice(0, 255),
            pathToken: stored.pathToken,
            size: BigInt(stored.size),
            writeDate: receivedAt,
            fileType: smartsmtFileTypeOf(file.part),
            uploadedBy: 'SMARTSMT',
            slot: file.part,
          },
        });
      }
      return { saved: true };
    }, { waitSeconds: RECEIVE_PAYING_WAIT_SECONDS });

  // 유니크 충돌(P2002)은 두 가지다.
  //  · 같은 quote_id 가 동시에 왔다 → 이긴 쪽이 저장했으니 중복으로 답한다.
  //  · 같은 **새 주문**의 서로 다른 견적 두 건이 동시에 왔다 → 주문 행을 만드는 데서 부딪친 것이라
  //    이 견적은 아직 저장되지 않았다. 주문 행이 생겼으니 한 번 더 쓰면 된다(중복으로 답하면 견적을 잃는다).
  for (let attempt = 0; ; attempt += 1) {
    try {
      const done = await write();
      const outcome: SmartsmtSaveResult = done.paying ? { saved: false, reason: 'order_locked' } : done.value;
      if (!outcome.saved) await removeUploaded(uploaded, log);
      return outcome;
    } catch (err) {
      const unique = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
      if (unique && (await smartsmtQuoteExists(summary.quoteId))) {
        await removeUploaded(uploaded, log);
        return { saved: false, reason: 'duplicate' };
      }
      if (unique && attempt === 0) continue;
      await removeUploaded(uploaded, log);
      throw err;
    }
  }
}

// ── 같은 내용인가 — 가져오기의 중복 판별 ─────────────────────────────────────────────────

/** 키 순서에 상관없이 같은 글자가 나오는 JSON — 보낼 때(키 정렬)와 가져올 때(넣은 순서)의 키 순서가 다르다. */
export function stableJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as JsonObject).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * 견적서의 "내용" — 견적번호와 만든 시각을 뺀 나머지. SmartSMT 는 같은 주문을 읽을 때마다 이 두 칸만 새로 만든다
 * (2026-11-19 실측: 5분 간격으로 두 번 읽은 견적서의 차이가 header.quote_id · header.made_at 둘뿐).
 *
 * 버전 14 부터 두 칸이 더 흔들린다(2026-12-05 실측 — 같은 의뢰를 전송으로 받은 것과 가져온 것의 차이):
 *  · signature — 번호 · 시각을 넣어 만든 서명이라 읽을 때마다 값이 다르다. 내용이 아니므로 뺀다.
 *  · send_stage — 전송에만 실린다(가져온 견적서에는 없다). 여기서 빼고, 같은 견적인지 가릴 때 따로 견준다.
 */
export function smartsmtContentKey(envelope: unknown): string {
  const root = asObject(envelope);
  if (root === null) return stableJson(envelope);
  const header = asObject(root.header);
  if (header === null) return stableJson(root);
  const rest: JsonObject = { ...header };
  delete rest.quote_id;
  delete rest.made_at;
  const body: JsonObject = { ...root, header: rest };
  delete body.signature;
  delete body.send_stage;
  return stableJson(body);
}

/**
 * 두 견적서가 같은 내용인가. 보낸 단계(send_stage)는 한쪽에만 있으면 따지지 않는다 — 전송으로 받은 것과 가져온 것은
 * 그 칸만 다르다. 둘 다 있고 서로 다르면(자동 전달 → 고객 요청) 다른 견적이다.
 */
export function isSameSmartsmtContent(a: unknown, b: unknown): boolean {
  if (smartsmtContentKey(a) !== smartsmtContentKey(b)) return false;
  const stageA = asText(asObject(a)?.send_stage, 32);
  const stageB = asText(asObject(b)?.send_stage, 32);
  return stageA === null || stageB === null || stageA === stageB;
}

/**
 * 그 주문의 마지막 견적과 내용이 같으면 그 견적번호를, 다르면(또는 주문이 없으면) null 을 준다.
 * 가져오기는 견적번호가 매번 달라 번호로는 같은 견적인지 가릴 수 없다 — 주문 번호와 내용으로 가린다.
 */
export async function findSmartsmtSameContent(orderId: string, envelope: unknown): Promise<string | null> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { orderId },
    select: { latestQuote: { select: { quoteId: true, envelope: true } } },
  });
  const latest = order?.latestQuote ?? null;
  if (latest === null) return null;
  let stored: unknown;
  try {
    stored = JSON.parse(latest.envelope);
  } catch {
    return null;
  }
  return isSameSmartsmtContent(stored, envelope) ? latest.quoteId : null;
}

// ── 수신 기록 ─────────────────────────────────────────────────────────────────────────

export interface SmartsmtReceiveEntry {
  result: 'accepted' | 'duplicate' | 'rejected' | 'failed';
  reason: string | null;
  httpStatus: number;
  quoteId?: string | null;
  orderId?: string | null;
  bytes: number | null;
  durationMs: number;
  remoteAddr: string | null;
  message: string | null;
  /** 인증을 통과하지 못한 시도 — 바깥에서 얼마든지 만들 수 있어 시간당 건수를 제한해 남긴다. */
  unauthenticated?: boolean;
}

const UNAUTHENTICATED_LOG_LIMIT = 30;
const UNAUTHENTICATED_LOG_WINDOW_MS = 3_600_000;
let unauthenticatedWindow = { startedAt: 0, count: 0 };

/** 테스트용 — 인증 실패 기록 제한을 처음으로 되돌린다. */
export const resetSmartsmtReceiveLogLimit = (): void => {
  unauthenticatedWindow = { startedAt: 0, count: 0 };
};

/** 수신 시도 1건을 원장에 남긴다. 기록 실패는 수신 결과를 바꾸지 않는다. */
export async function recordSmartsmtReceive(entry: SmartsmtReceiveEntry, log: FastifyBaseLogger): Promise<void> {
  if (entry.unauthenticated === true) {
    const now = Date.now();
    if (now - unauthenticatedWindow.startedAt > UNAUTHENTICATED_LOG_WINDOW_MS) {
      unauthenticatedWindow = { startedAt: now, count: 0 };
    }
    unauthenticatedWindow.count += 1;
    if (unauthenticatedWindow.count > UNAUTHENTICATED_LOG_LIMIT) return;
  }
  try {
    await prisma.spSmtReceiveLog.create({
      data: {
        result: entry.result,
        reason: entry.reason,
        httpStatus: entry.httpStatus,
        quoteId: entry.quoteId?.slice(0, 100) ?? null,
        orderId: entry.orderId?.slice(0, 100) ?? null,
        bytes: entry.bytes === null ? null : BigInt(entry.bytes),
        durationMs: Math.max(0, Math.round(entry.durationMs)),
        remoteAddr: entry.remoteAddr?.slice(0, 64) ?? null,
        message: entry.message?.slice(0, 500) ?? null,
      },
    });
  } catch (err) {
    log.error({ err }, 'smartsmt: 수신 기록을 남기지 못했습니다');
  }
}
