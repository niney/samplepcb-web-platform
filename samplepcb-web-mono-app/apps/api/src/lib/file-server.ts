import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { fileKey, signFileToken, type FileAction } from './file-token';
import { deleteGSmokeFile, readGSmokeFile, writeGSmokeFiles } from './local-g-smoke';

// file.samplepcb.kr 업로드 대행 클라이언트.
// 거버 뷰어는 파일을 sp-node 로만 보내고(pathToken 클라이언트 미노출),
// 파일서버 전송은 여기서 서버-to-서버로 수행한다 (HANDOFF 2장).
//
// 파일서버 API 는 두 벌이다(docs/FILE_SERVER_V2.md).
//   v1  로그인 확인이 없다. pathToken = 저장 경로의 base64
//   v2  서명 토큰이 있어야 한다. pathToken 칸에 `v2:<fileId>` 로 넣는다(base64 에는 ':' 가 없다)
// 읽기·삭제는 값의 앞머리로 갈리고, 새 파일을 어디에 올릴지는 FILE_UPLOAD_API 가 정한다.

const FILE_SERVER_URL = process.env.FILE_SERVER_URL ?? 'https://file.samplepcb.kr';

const UploadedFile = z.object({
  uploadFileName: z.string(),
  originFileName: z.string(),
  pathToken: z.string(),
  size: z.number(),
});
export type UploadedFileType = z.infer<typeof UploadedFile>;

const UploadResponse = z.object({
  result: z.boolean(),
  message: z.string().optional(),
  data: z.array(UploadedFile).optional(),
});

export interface UploadTarget {
  buffer: Buffer;
  filename: string;
  mimetype: string;
}

const V2_PREFIX = 'v2:';
/** 본문까지 오가는 요청의 한도. */
const TRANSFER_TIMEOUT_MS = 120_000;
/** 파일서버가 답을 시작할 때까지의 한도. */
const RESPONSE_TIMEOUT_MS = 15_000;

/** v2 파일이면 fileId, 아니면 null. */
const v2FileId = (pathToken: string): string | null =>
  pathToken.startsWith(V2_PREFIX) ? pathToken.slice(V2_PREFIX.length) : null;

/** FILE_UPLOAD_API — `v1`(기본) · `v2`(모두) · `v2:member,bom`(적은 용도만 v2). */
export const uploadsToV2 = (serviceType: string, setting = process.env.FILE_UPLOAD_API ?? 'v1'): boolean => {
  const value = setting.trim();
  if (value === '' || value === 'v1') return false;
  if (value === 'v2') return true;
  if (!value.startsWith(V2_PREFIX)) throw new Error('FILE_UPLOAD_API 는 v1 · v2 · v2:용도,용도 가운데 하나여야 합니다');
  return value.slice(V2_PREFIX.length).split(',').some((purpose) => purpose.trim() === serviceType);
};

const callV2 = async (act: FileAction, path: string, init: RequestInit = {}, fileId?: string): Promise<Response> => {
  const key = fileKey();
  // 키가 없다고 v1 으로 돌리지 않는다 — 보호된 줄 알고 올린 파일이 무인증으로 열린다.
  if (key === null) throw new Error('파일서버 v2 키(FILE_API_KEY_ID · FILE_API_PRIVATE_KEY)가 없습니다');
  return fetch(`${FILE_SERVER_URL}/api/v2${path}`, {
    ...init,
    headers: { authorization: `Bearer ${signFileToken(key, act, fileId)}` },
  });
};

/** 없거나 이미 지운 파일. */
const isGone = (status: number): boolean => status === 404 || status === 410;

const V2File = z.object({
  fileId: z.string().uuid(),
  originalName: z.string(),
  size: z.number(),
  sha256: z.string(),
});

const V2Error = z.object({ error: z.string() });
const v2Failure = async (what: string, res: Response): Promise<Error> => {
  const body = V2Error.safeParse(await res.json().catch(() => null));
  return new Error(`file server v2 ${what} HTTP ${String(res.status)}${body.success ? ` ${body.data.error}` : ''}`);
};

/** 설정(FILE_UPLOAD_API)과 상관없이 v2 에 올린다 — 기존 파일을 옮길 때 직접 쓴다. */
export const uploadToFileServerV2 = async (file: UploadTarget, serviceType: string): Promise<UploadedFileType> => {
  const bytes = new Uint8Array(file.buffer);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const form = new FormData();
  // 파일서버는 file 보다 먼저 온 칸만 본다.
  form.append('purpose', serviceType);
  form.append('sha256', sha256);
  form.append('file', new File([bytes], file.filename, { type: file.mimetype }));
  const res = await callV2('create', '/files', {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
  });
  if (!res.ok) throw await v2Failure('upload', res);
  const saved = V2File.safeParse(await res.json());
  if (!saved.success || saved.data.sha256 !== sha256) throw new Error('file server v2 upload: invalid response');
  return {
    uploadFileName: saved.data.fileId,
    originFileName: file.filename,
    pathToken: `${V2_PREFIX}${saved.data.fileId}`,
    size: saved.data.size,
  };
};

const uploadOne = async (file: UploadTarget, serviceType: string): Promise<UploadedFileType> => {
  if (uploadsToV2(serviceType)) return uploadToFileServerV2(file, serviceType);
  const form = new FormData();
  form.append('serviceType', serviceType);
  form.append(
    'files',
    new File([new Uint8Array(file.buffer)], file.filename, { type: file.mimetype }),
  );

  const res = await fetch(`${FILE_SERVER_URL}/api/uploadFileByAnonymous`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`file server HTTP ${String(res.status)}`);
  }

  const parsed = UploadResponse.safeParse(await res.json());
  if (!parsed.success || !parsed.data.result || parsed.data.data === undefined) {
    throw new Error(
      `file server upload failed: ${parsed.success ? (parsed.data.message ?? 'no data') : 'invalid response'}`,
    );
  }
  const first = parsed.data.data[0];
  if (first === undefined) {
    throw new Error('file server upload failed: empty data');
  }
  return first;
};

/**
 * 파일들을 파일서버에 올리고 pathToken 목록을 받는다(입력 순서 보존).
 * ⚠ 파일서버가 한 요청 복수 파일을 처리하지 못해(실측: 2개 전송 시 서버 오류)
 *   파일당 1요청으로 순차 전송한다.
 * 실패 시 throw — 담기 트랜잭션은 파일 없이 진행하면 안 되므로 호출측에서 중단할 것.
 */
export const uploadToFileServer = async (
  files: UploadTarget[],
  serviceType = 'gerber',
  developRequestId?: bigint,
): Promise<UploadedFileType[]> => {
  if (developRequestId !== undefined) {
    const local = await writeGSmokeFiles(developRequestId, files);
    if (local !== null) return local;
  }
  const uploaded: UploadedFileType[] = [];
  for (const f of files) {
    uploaded.push(await uploadOne(f, serviceType));
  }
  return uploaded;
};

export interface DownloadedFile {
  buffer: Buffer;
  contentType: string;
}

export interface OpenedFile {
  stream: Readable;
  contentType: string;
}

/** 파일서버의 내용 응답. 없으면 null. */
const openContent = async (pathToken: string, signal: AbortSignal): Promise<Response | null> => {
  const fileId = v2FileId(pathToken);
  const res = fileId === null
    ? await fetch(`${FILE_SERVER_URL}/api/download/${encodeURIComponent(pathToken)}`, { signal })
    : await callV2('read', `/files/${encodeURIComponent(fileId)}/content`, { signal }, fileId);
  if (isGone(res.status)) return null;
  if (!res.ok) throw new Error(`file server download HTTP ${String(res.status)}`);
  return res;
};

// 파일서버가 content-type 을 안 주면 octet-stream 으로 두고 호출측에서 보정한다.
const contentTypeOf = (res: Response): string => res.headers.get('content-type') ?? 'application/octet-stream';

/** 실파일을 통째로 읽는다 — 내용을 서버가 직접 쓰는 곳(분석·미리보기·메일 첨부)용. 없으면 null. */
export const downloadFromFileServer = async (pathToken: string): Promise<DownloadedFile | null> => {
  if (pathToken.startsWith('local-g-smoke:')) return readGSmokeFile(pathToken);
  const res = await openContent(pathToken, AbortSignal.timeout(TRANSFER_TIMEOUT_MS));
  return res === null ? null : { buffer: Buffer.from(await res.arrayBuffer()), contentType: contentTypeOf(res) };
};

/**
 * 실파일을 메모리에 모으지 않고 연다 — 그대로 내려보내는 라우트용. 없으면 null.
 * 받는 사람의 속도에 맞춰 흐르므로 시간 제한은 답이 시작될 때까지만 건다.
 */
export const openFromFileServer = async (pathToken: string): Promise<OpenedFile | null> => {
  if (pathToken.startsWith('local-g-smoke:')) {
    const file = await readGSmokeFile(pathToken);
    return file === null ? null : { stream: Readable.from([file.buffer]), contentType: file.contentType };
  }
  const waiting = new AbortController();
  const timer = setTimeout(() => {
    waiting.abort(new Error('file server response timeout'));
  }, RESPONSE_TIMEOUT_MS);
  try {
    const res = await openContent(pathToken, waiting.signal);
    if (res === null) return null;
    const stream = res.body === null ? Readable.from([]) : Readable.fromWeb(res.body);
    return { stream, contentType: contentTypeOf(res) };
  } finally {
    clearTimeout(timer);
  }
};

const DeleteResponse = z.object({
  result: z.boolean(),
  message: z.string().optional(),
});

/**
 * 실파일 삭제. 404·410(이미 없음)은 성공으로 취급해
 * 재시도가 멱등이 되게 한다. 그 외 실패는 throw — 호출측은 DB 를 지우기 **전에**
 * 이걸 호출해야 실패 시 pathToken 이 남아 재시도가 가능하다(고아 파일 방지).
 * ⚠ v1 의 삭제는 pathToken 만으로 되는 무인증 GET 이다 — 값을 절대 내보내지 말 것.
 * v2 는 30일 동안 되살릴 수 있고, 회원 서류(member)만 그 자리에서 없어진다.
 */
export const deleteFromFileServer = async (pathToken: string): Promise<void> => {
  if (pathToken.startsWith('local-g-smoke:')) return deleteGSmokeFile(pathToken);
  const signal = AbortSignal.timeout(RESPONSE_TIMEOUT_MS);
  const fileId = v2FileId(pathToken);
  if (fileId !== null) {
    const res = await callV2('delete', `/files/${encodeURIComponent(fileId)}`, { method: 'DELETE', signal }, fileId);
    if (!res.ok && !isGone(res.status)) throw await v2Failure('delete', res);
    return;
  }
  const res = await fetch(`${FILE_SERVER_URL}/api/delete/${encodeURIComponent(pathToken)}`, { signal });
  if (res.status === 404) return;
  if (!res.ok) {
    throw new Error(`file server delete HTTP ${String(res.status)}`);
  }
  const parsed = DeleteResponse.safeParse(await res.json());
  if (!parsed.success) {
    throw new Error('file server delete: invalid response');
  }
  if (!parsed.data.result) {
    throw new Error(`file server delete failed: ${parsed.data.message ?? 'unknown'}`);
  }
};
