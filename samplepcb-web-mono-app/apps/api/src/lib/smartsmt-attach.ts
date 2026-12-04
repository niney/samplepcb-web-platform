import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Prisma } from '@prisma/client';
import { deleteFromFileServer, uploadToFileServer } from './file-server';
import type { UploadedFileType } from './file-server';
import { prisma } from './prisma';
import { SMARTSMT_FILE_REF_TYPE, SMARTSMT_FILE_SERVICE_TYPE, smartsmtFileTypeOf } from './smartsmt';
import type { SmartsmtFileCheck } from './smartsmt';

// 가져온 견적에 동봉 파일 붙이기 (docs/SMARTSMT_INTEGRATION.md §13.10)
//
// 가져오기(pull)로 받은 견적에는 파일이 오지 않는다 — 견적서의 파일 목록(이름 · 크기 · 해시)만 있고 전부 'missing' 이다.
// 제조 파일이 없으면 PCB · 메탈마스크 파트의 Case 를 만들 수 없다(NO_GERBER). 그 파일을 따로 구했을 때 여기로 붙인다.
//
// 대조는 **해시로만** 한다 — 견적서가 적어 둔 해시와 같은 파일만 받는다(이름은 보지 않는다). 그래서 틀린 파일이 붙을 수 없고,
// 전송으로 받은 것과 같은 상태('match')가 된다. 목록에 없는 파일은 받지 않는다.

export interface SmtAttachInput {
  filename: string;
  mimetype: string;
  buffer: Buffer;
}

export type SmtAttachResult =
  | {
      ok: true;
      /** 이번에 붙인 파일. */
      attached: { part: string; name: string }[];
      /** 이미 있어서 건드리지 않은 파트. */
      already: string[];
      /** 견적서 목록에 있는데 여전히 없는 파트. */
      missing: string[];
      /** 견적서 목록의 어떤 파일과도 해시가 맞지 않아 받지 않은 파일 이름. */
      unmatched: string[];
    }
  | { ok: false; error: 'NOT_FOUND' | 'FILE_STORE_FAILED' };

const sha256Of = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex');

/** 보관한 파일 목록(sp_smt_quote.files)을 읽는다 — 모양이 어긋난 항목은 버린다. */
export function readSmartsmtFileChecks(value: Prisma.JsonValue | null): SmartsmtFileCheck[] {
  if (!Array.isArray(value)) return [];
  const out: SmartsmtFileCheck[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const { part, name, bytes, sha256, check } = entry;
    if (typeof part !== 'string' || (check !== 'match' && check !== 'unlisted' && check !== 'missing')) continue;
    out.push({
      part,
      name: typeof name === 'string' ? name : null,
      bytes: typeof bytes === 'number' ? bytes : null,
      sha256: typeof sha256 === 'string' ? sha256 : null,
      check,
    });
  }
  return out;
}

/** 붙일 것을 고른다 — 없는 파트마다 해시가 같은 파일 하나. 순수 함수. */
export function planSmartsmtAttach(
  checks: readonly SmartsmtFileCheck[],
  inputs: readonly SmtAttachInput[],
): { picks: { check: SmartsmtFileCheck; input: SmtAttachInput }[]; already: string[]; missing: string[]; unmatched: string[] } {
  const hashed = inputs.map((input) => ({ input, sha256: sha256Of(input.buffer) }));
  const used = new Set<SmtAttachInput>();
  const picks: { check: SmartsmtFileCheck; input: SmtAttachInput }[] = [];
  const already: string[] = [];
  const missing: string[] = [];
  for (const check of checks) {
    if (check.check !== 'missing') {
      already.push(check.part);
      continue;
    }
    // 해시가 없는 목록 항목은 대조할 값이 없다 — 붙이지 않는다.
    const found = check.sha256 === null ? undefined : hashed.find((entry) => entry.sha256 === check.sha256 && !used.has(entry.input));
    if (found === undefined) {
      missing.push(check.part);
      continue;
    }
    used.add(found.input);
    picks.push({ check, input: found.input });
  }
  // 이미 있는 파트와 같은 파일을 또 준 것은 "맞지 않는 파일"이 아니다.
  const known = new Set(checks.flatMap((check) => (check.sha256 === null ? [] : [check.sha256])));
  const unmatched = hashed.filter((entry) => !used.has(entry.input) && !known.has(entry.sha256)).map((entry) => entry.input.filename);
  return { picks, already, missing, unmatched };
}

/**
 * 그 견적의 없는 동봉 파일을 붙인다 — 파일서버에 올리고, 파일 행을 만들고, 목록의 대조 결과를 'match' 로 바꾼다.
 * 파트의 Case 는 여기서 만들지 않는다 — 호출부가 이어서 맞춘다(syncSmtParts).
 */
export async function attachSmartsmtFiles(
  quoteRowId: bigint,
  inputs: readonly SmtAttachInput[],
  actor: string,
  log: FastifyBaseLogger,
): Promise<SmtAttachResult> {
  const quote = await prisma.spSmtQuote.findUnique({ where: { id: quoteRowId }, select: { id: true, orderId: true, files: true } });
  if (quote === null) return { ok: false, error: 'NOT_FOUND' };
  const checks = readSmartsmtFileChecks(quote.files);
  const plan = planSmartsmtAttach(checks, inputs);
  if (plan.picks.length === 0) return { ok: true, attached: [], already: plan.already, missing: plan.missing, unmatched: plan.unmatched };

  const uploaded: UploadedFileType[] = [];
  const removeUploaded = async (): Promise<void> => {
    for (const file of uploaded) await deleteFromFileServer(file.pathToken).catch(() => undefined);
  };
  try {
    for (const { check, input } of plan.picks) {
      // 이름은 견적서의 것을 쓴다 — 붙인 파일의 이름이 달라도 내용이 같으면 같은 파일이다.
      const [stored] = await uploadToFileServer(
        [{ buffer: input.buffer, filename: check.name ?? input.filename, mimetype: input.mimetype }],
        SMARTSMT_FILE_SERVICE_TYPE,
      );
      if (stored === undefined) throw new Error('file server returned no entry');
      uploaded.push(stored);
    }
  } catch (err) {
    log.error({ err, orderId: quote.orderId }, 'smartsmt: 붙일 파일을 파일서버에 저장하지 못했습니다');
    await removeUploaded();
    return { ok: false, error: 'FILE_STORE_FAILED' };
  }

  const now = new Date();
  const attachedParts = new Set(plan.picks.map((pick) => pick.check.part));
  const nextChecks = checks.map((check) => (attachedParts.has(check.part) ? { ...check, check: 'match' as const } : { ...check }));
  try {
    await prisma.$transaction(async (tx) => {
      for (const [index, { check }] of plan.picks.entries()) {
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
            writeDate: now,
            fileType: smartsmtFileTypeOf(check.part),
            uploadedBy: actor.slice(0, 20),
            slot: check.part,
          },
        });
      }
      await tx.spSmtQuote.update({ where: { id: quote.id }, data: { files: nextChecks } });
    });
  } catch (err) {
    await removeUploaded();
    throw err;
  }
  const attached = plan.picks.map(({ check, input }) => ({ part: check.part, name: check.name ?? input.filename }));
  log.info({ orderId: quote.orderId, quoteRowId: Number(quote.id), parts: attached.map((file) => file.part), by: actor }, 'smartsmt: 가져온 견적에 동봉 파일을 붙였다');
  return { ok: true, attached, already: plan.already, missing: plan.missing, unmatched: plan.unmatched };
}
