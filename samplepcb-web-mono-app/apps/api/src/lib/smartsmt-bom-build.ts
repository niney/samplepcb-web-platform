import type { FastifyBaseLogger } from 'fastify';
import {
  BomJobResponse,
  BomQuoteCreateResponse,
  BomQuoteDetailResponse,
  SMARTSMT_PARTS_BLOCK,
  SMT_PART_BLOCK_LABELS,
} from '@sp/api-contract';
import type { AdminSmtBomBuildType, BomQuoteDetailType, BomQuoteProcurementModeType } from '@sp/api-contract';
import { engineFetch } from './engine-client';
import { downloadFromFileServer } from './file-server';
import { prisma } from './prisma';
import { SERVICE_MB_ID } from './service-actor';
import { SMARTSMT_FILE_REF_TYPE } from './smartsmt';
import { readSmartsmtFileChecks } from './smartsmt-attach';
import { createSmtPart, loadSmtParts } from './smartsmt-parts';
import { smartsmtReplaySource } from './smartsmt-replay';

// 부품 견적(BOM) 만들기 — 로컬 개발 전용 (docs/SMARTSMT_INTEGRATION.md §13.18)
//
// SmartSMT 는 부품 견적을 **자기가 붙은 환경**(개발 서버)의 BOM API(/api/svc)로 만들고 그 번호만 견적서에 싣는다(PARTS 블록 quote_ref).
// 되받기 · 가져오기(§13.11 · §13.17)는 견적서 · 작업 상태 · 동봉 파일만 옮기므로, 로컬에는 그 번호의 BOM 견적이 없어
// 부품 파트가 이어지지 않는다("견적서의 부품 견적(BOM)을 찾을 수 없습니다").
//
// 그 환경의 BOM 견적을 복사하지 않는다 — 읽기 주소가 주는 것은 화면용 모양이라 분석이 빠지고, 부품 번호(partId)가 이 환경의
// 카탈로그와 어긋난다. 대신 **SmartSMT 가 한 일을 이 환경에서 되풀이한다**: 붙어 있는 BOM 파일을 이 환경의 /api/svc 에 올려
// 견적을 만들고(분석 → 시트 계산 → 공급사 확인), 견적서의 수량으로 맞춘 뒤, 그 견적으로 부품 파트를 잇는다(createSmtPart).
//
//  · 같은 파일(sha256)로 만든 이 환경의 서비스 계정 견적이 있으면 다시 만들지 않고 그것을 쓴다 — 공급사 조회를 아낀다.
//  · 새로 만들 때는 부품 엔진이 떠 있어야 하고, 부품 줄 수만큼 공급사 API 조회가 나가며 몇 분 걸린다. 그래서 자동이 아니라 단추다.
//  · 작업은 이 프로세스 안에서 돈다. 서버가 다시 뜨면 잊지만, 다시 누르면 만들던 견적을 이어받는다.
//  · 되받을 환경이 설정된 곳(SMARTSMT_REPLAY_SOURCE_URL)에서만 된다 — 운영 · 개발 서버는 'unavailable'.

const DEADLINE_MS = 15 * 60_000;
const JOB_POLL_MS = 1_500;
const QUOTE_POLL_MS = 3_000;
const REQUEST_TIMEOUT_MS = 120_000;
/** 만들다 만 견적(분석 · 계산 · 공급사 확인 중)을 이어받는 기한 — 이보다 오래된 것은 멈춘 것으로 보고 새로 만든다. */
const RESUME_WINDOW_MS = 15 * 60_000;

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value);
const positiveInt = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null);

interface Job {
  state: 'running' | 'failed';
  step: string;
  message: string | null;
  bomQuoteId: string | null;
}
/** 의뢰 행 번호 → 이 프로세스가 돌리는(돌렸다 실패한) 작업. 끝난 작업은 지운다 — 그 뒤는 파트가 이어졌는지로 안다. */
const jobs = new Map<string, Job>();

/** 테스트용 — 기억한 작업을 지운다. */
export const resetSmtBomBuilds = (): void => {
  jobs.clear();
};

export interface SmtBomBuildWant {
  setQty: number;
  spareQty: number;
  procurementMode: BomQuoteProcurementModeType;
}

/**
 * 견적서에서 BOM 견적의 수량 · 조달 모드를 읽는다 — SmartSMT 가 개발 서버의 견적에 넣은 값과 같게.
 * SmartSMT 는 세트 수 전체(여유분 포함)를 setQty 로 넣고 여유분은 0 으로 둔다(실측: PARTS 블록 source_qty 6 = make 5 + spare 1).
 */
export function readSmtBomBuildWant(envelope: unknown): SmtBomBuildWant {
  const root = isRecord(envelope) ? envelope : {};
  const header = isRecord(root.header) ? root.header : {};
  const quantities = isRecord(header.quantities) ? header.quantities : {};
  const quote = isRecord(root.quote) ? root.quote : {};
  const integrated = isRecord(quote.integrated) ? quote.integrated : {};
  const blocks = Array.isArray(integrated.blocks) ? integrated.blocks : [];
  const parts = blocks.find((entry): entry is JsonRecord => isRecord(entry) && entry.block === SMARTSMT_PARTS_BLOCK) ?? {};
  const setQty = positiveInt(parts.source_qty) ?? positiveInt(quantities.total_set_qty) ?? positiveInt(quote.quantity) ?? 1;
  // 버전 "21" 부터는 부품 견적을 받은 방식이 온다 — 생산 유형과 다를 수 있다(§33.5). 그 앞의 견적서는 생산 유형으로 안다.
  const told = header.parts_procurement_mode ?? quantities.order_type;
  const mass = told === 'mass' || (told !== 'sample' && header.strategy === 'MASS');
  return { setQty, spareQty: 0, procurementMode: mass ? 'mass' : 'sample' };
}

interface Target {
  orderRowId: bigint;
  orderId: string;
  /** 붙어 있는 BOM 파일. */
  sha256: string;
  fileName: string;
  pathToken: string;
  want: SmtBomBuildWant;
}

const status = (state: AdminSmtBomBuildType['state'], rest: Partial<Omit<AdminSmtBomBuildType, 'state'>> = {}): AdminSmtBomBuildType => ({
  state,
  step: null,
  message: null,
  bomQuoteId: null,
  ...rest,
});

/** 이 의뢰에서 만들 수 있는가 — 만들 수 있으면 재료를, 아니면 그 상태를 준다. 의뢰가 없으면 null. */
async function loadTarget(orderRowId: bigint): Promise<Target | AdminSmtBomBuildType | null> {
  const order = await prisma.spSmtOrder.findUnique({
    where: { id: orderRowId },
    select: { id: true, orderId: true, latestQuote: { select: { id: true, envelope: true, files: true } } },
  });
  if (order === null) return null;
  if (smartsmtReplaySource() === null) return status('unavailable');
  const part = (await loadSmtParts(order.id)).find((entry) => entry.kind === 'parts');
  if (part === undefined) return status('unavailable');
  if (part.refId !== null) return status('linked');
  // 이 환경에 견적서의 BOM 견적이 있으면 [Case 만들기]가 한다 — 여기는 그 견적이 없을 때만.
  if (!part.requested || part.blockReason !== 'NO_BOM_QUOTE') return status('unavailable');
  const latest = order.latestQuote;
  if (latest === null) return status('unavailable');
  const check = readSmartsmtFileChecks(latest.files).find((entry) => entry.part === 'bom' && entry.check === 'match');
  const sha256 = check?.sha256 ?? null;
  if (sha256 === null) return status('unavailable', { message: 'BOM 파일이 붙어 있지 않습니다 — [다시 가져오기]로 동봉 파일을 먼저 받으십시오' });
  const file = await prisma.spFile.findFirst({
    where: { refType: SMARTSMT_FILE_REF_TYPE, refId: latest.id, slot: 'bom' },
    orderBy: { id: 'desc' },
    select: { pathToken: true, originFileName: true },
  });
  if (file === null) return status('unavailable', { message: 'BOM 파일이 붙어 있지 않습니다 — [다시 가져오기]로 동봉 파일을 먼저 받으십시오' });
  let envelope: unknown = null;
  try {
    envelope = JSON.parse(latest.envelope);
  } catch {
    // 읽지 못한 견적서는 수량을 알 수 없다 — 기본값(1세트)으로 만든다.
  }
  return {
    orderRowId: order.id,
    orderId: order.orderId,
    sha256,
    fileName: check?.name ?? file.originFileName,
    pathToken: file.pathToken,
    want: readSmtBomBuildWant(envelope),
  };
}

const isTarget = (value: Target | AdminSmtBomBuildType): value is Target => 'sha256' in value;

/**
 * 같은 파일로 만든 이 환경의 서비스 계정 견적 — 다 만든 것, 또는 방금 만들기 시작해 이어받을 수 있는 것.
 * 오래 멈춰 있는 것(서버가 다시 떠서 버려진 것)은 쓰지 않는다.
 */
async function findReusable(sha256: string, now: number = Date.now()): Promise<{ id: bigint; settled: boolean } | null> {
  const rows = await prisma.spBomQuote.findMany({
    where: { mbId: SERVICE_MB_ID, contentHash: sha256, status: 'draft', buildStatus: { not: 'failed' } },
    orderBy: { id: 'desc' },
    take: 10,
    select: { id: true, buildStatus: true, enrichStatus: true, updatedAt: true },
  });
  for (const row of rows) {
    const settled = row.buildStatus === 'ready' && row.enrichStatus !== 'searching';
    if (settled) return { id: row.id, settled: true };
    if (now - row.updatedAt.getTime() <= RESUME_WINDOW_MS) return { id: row.id, settled: false };
  }
  return null;
}

/** 지금 상태. 의뢰가 없으면 null. */
export async function getSmtBomBuild(orderRowId: bigint): Promise<AdminSmtBomBuildType | null> {
  const target = await loadTarget(orderRowId);
  if (target === null) return null;
  if (!isTarget(target)) {
    // 이어졌으면 지난 실패는 뜻이 없다.
    if (target.state === 'linked') jobs.delete(String(orderRowId));
    return target;
  }
  const job = jobs.get(String(orderRowId));
  if (job !== undefined) return status(job.state, { step: job.state === 'running' ? job.step : null, message: job.message, bomQuoteId: job.bomQuoteId });
  const reusable = await findReusable(target.sha256);
  return status('idle', {
    bomQuoteId: reusable === null ? null : String(reusable.id),
    message:
      reusable === null
        ? `붙어 있는 BOM 파일(${target.fileName})로 이 환경의 BOM 견적을 새로 만듭니다 — 부품 엔진이 떠 있어야 하고, 공급사 조회가 나가며 몇 분 걸립니다`
        : `같은 BOM 파일로 만든 이 환경의 견적 #${String(reusable.id)} 을 씁니다`,
  });
}

class BuildError extends Error {}

interface Api {
  get: (path: string) => Promise<unknown>;
  send: (method: 'POST' | 'PATCH', path: string, body?: FormData | JsonRecord) => Promise<unknown>;
}

/** 이 서버의 /api/svc(서비스 계정 — SmartSMT 가 부르는 그 주소)를 부른다. */
function selfApi(selfBase: string, fetchImpl: typeof fetch): Api {
  const call = async (method: string, path: string, body?: FormData | JsonRecord): Promise<unknown> => {
    const init: RequestInit = { method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.headers = { 'content-type': 'application/json' };
      init.body = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await fetchImpl(`${selfBase}/api/svc${path}`, init);
    } catch {
      throw new BuildError('이 서버의 BOM API 를 부르지 못했습니다');
    }
    const json: unknown = await res.json().catch(() => null);
    if (res.ok) return json;
    const code = isRecord(json) && typeof json.error === 'string' ? json.error : '';
    if (code === 'BOM_ENGINE_UNREACHABLE') throw new BuildError('부품 엔진에 접속하지 못했습니다 — 엔진(8400)을 켠 뒤 다시 누르십시오');
    if (code === 'ENGINE_JOB_GONE') throw new BuildError('부품 엔진이 분석 작업을 잃었습니다(엔진이 다시 떴습니다) — 다시 누르면 새로 만듭니다');
    const message = isRecord(json) && typeof json.message === 'string' ? json.message : '';
    throw new BuildError(`BOM API 가 거절했습니다 (HTTP ${String(res.status)}${code === '' ? '' : ` · ${code}`}${message === '' ? '' : ` · ${message}`})`);
  };
  return { get: (path) => call('GET', path), send: (method, path, body) => call(method, path, body) };
}

const detailOf = (raw: unknown): BomQuoteDetailType => {
  const parsed = BomQuoteDetailResponse.safeParse(raw);
  if (!parsed.success) throw new BuildError('BOM 견적을 읽지 못했습니다');
  return parsed.data.data;
};

const settled = (detail: BomQuoteDetailType): boolean =>
  detail.buildStatus === 'ready' && detail.enrichStatus !== 'searching' && detail.partDataStatus !== 'preparing';

/** 부품 엔진이 살아 있는가 — 어떤 응답이든 오면 살아 있다. */
async function engineAlive(): Promise<boolean> {
  try {
    await engineFetch('/health', undefined, 3_000);
    return true;
  } catch {
    return false;
  }
}

interface RunDeps {
  selfBase: string;
  fetchImpl: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** 만들기 한 번 — 견적을 구하고(있는 것 또는 새로), 다 될 때까지 몰고, 수량을 맞추고, 파트를 잇는다. */
async function run(target: Target, job: Job, actor: string, log: FastifyBaseLogger, deps: RunDeps): Promise<void> {
  const api = selfApi(deps.selfBase, deps.fetchImpl);
  const deadline = deps.now() + DEADLINE_MS;
  const wait = async (ms: number): Promise<void> => {
    if (deps.now() + ms > deadline) throw new BuildError('시간 안에 끝나지 않았습니다(15분) — 다시 누르면 만들던 견적을 이어받습니다');
    await deps.sleep(ms);
  };
  const path = (id: string, rest = ''): string => `/bom/quotes/${encodeURIComponent(id)}${rest}`;

  const reusable = await findReusable(target.sha256, deps.now());
  let quoteId: string;
  if (reusable !== null) {
    quoteId = String(reusable.id);
    job.bomQuoteId = quoteId;
  } else {
    job.step = 'BOM 파일을 올리는 중';
    const file = await downloadFromFileServer(target.pathToken);
    if (file === null) throw new BuildError('붙어 있는 BOM 파일을 파일서버에서 읽지 못했습니다');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file.buffer)], { type: 'application/octet-stream' }), target.fileName);
    form.append('procurementMode', target.want.procurementMode);
    const created = BomQuoteCreateResponse.safeParse(await api.send('POST', '/bom/quotes', form));
    if (!created.success) throw new BuildError('BOM 견적을 만들지 못했습니다');
    quoteId = created.data.data.quoteId;
    job.bomQuoteId = quoteId;
    log.info({ orderId: target.orderId, bomQuoteId: quoteId, by: actor }, 'smartsmt: 부품 견적 만들기 — 붙어 있는 BOM 파일로 이 환경의 BOM 견적을 만들었다');
  }

  let detail = detailOf(await api.get(path(quoteId)));
  if (detail.buildStatus === 'parsing') {
    job.step = 'BOM 을 분석하는 중';
    const jobId = detail.engineJobId;
    if (jobId === null) throw new BuildError('분석 작업이 없는 견적입니다 — 다시 누르면 새로 만듭니다');
    try {
      for (;;) {
        const parsed = BomJobResponse.safeParse(await api.get(`/bom/jobs/${encodeURIComponent(jobId)}`));
        if (!parsed.success) throw new BuildError('분석 작업의 상태를 읽지 못했습니다');
        if (parsed.data.data.status === 'failed') throw new BuildError(`BOM 분석 실패: ${parsed.data.data.error ?? parsed.data.data.message}`);
        if (parsed.data.data.status !== 'running') break;
        await wait(JOB_POLL_MS);
      }
      detail = detailOf(await api.send('POST', path(quoteId, '/prepare')));
    } catch (err) {
      // 분석에서 멈춘 견적은 다시 쓸 수 없다(엔진의 작업은 엔진이 다시 뜨면 사라진다) — 다음에 이어받지 않게 실패로 적는다.
      await prisma.spBomQuote.updateMany({ where: { id: BigInt(quoteId), mbId: SERVICE_MB_ID, buildStatus: 'parsing' }, data: { buildStatus: 'failed' } });
      throw err;
    }
  }
  if (detail.buildStatus === 'selecting') {
    job.step = '시트를 계산하는 중';
    const sheetIndexes = detail.sheets.filter((sheet) => sheet.status === 'parsed').map((sheet) => sheet.sheetIndex).sort((a, b) => a - b);
    if (sheetIndexes.length === 0) throw new BuildError('BOM 으로 인식된 시트가 없습니다');
    detail = detailOf(await api.send('POST', path(quoteId, '/build'), { sheetIndexes }));
  }
  job.step = '공급사를 확인하는 중';
  while (!settled(detail)) {
    if (detail.buildStatus === 'failed') throw new BuildError('견적 시트 계산이 실패했습니다');
    await wait(QUOTE_POLL_MS);
    detail = detailOf(await api.get(path(quoteId)));
  }

  const { want } = target;
  if (detail.setQty !== want.setQty || detail.spareQty !== want.spareQty || detail.procurementMode !== want.procurementMode) {
    job.step = '수량을 맞추는 중';
    // 수량을 바꾸면 줄마다 단가를 다시 고른다 — 엔진이 꺼져 있으면 줄이 낡은 값으로 주저앉는다. 꺼져 있으면 하지 않는다.
    if (!(await engineAlive())) {
      throw new BuildError(
        `부품 엔진이 꺼져 있어 견적 #${quoteId} 의 수량(${String(detail.setQty)}+${String(detail.spareQty)}세트)을 견적서의 ${String(want.setQty)}세트로 맞추지 못했습니다 — 엔진(8400)을 켠 뒤 다시 누르십시오`,
      );
    }
    detailOf(await api.send('PATCH', path(quoteId), { setQty: want.setQty, spareQty: want.spareQty, procurementMode: want.procurementMode }));
  }

  job.step = '부품 진행 건을 만드는 중';
  const made = await createSmtPart(target.orderRowId, 'parts', actor, log, { bomQuoteId: BigInt(quoteId) });
  if (!made.ok && made.error !== 'ALREADY_EXISTS') {
    const labels: Readonly<Record<string, string | undefined>> = SMT_PART_BLOCK_LABELS;
    throw new BuildError(`부품 진행 건을 만들지 못했습니다 — ${labels[made.error] ?? made.error}`);
  }
  log.info({ orderId: target.orderId, bomQuoteId: quoteId, by: actor }, 'smartsmt: 부품 견적 만들기 — 부품 파트를 이었다');
}

export interface SmtBomBuildOptions {
  /** 이 서버의 주소(끝의 / 없이) — /api/svc 를 부른다. */
  selfBase: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * 만들기를 시작한다(또는 실패한 것을 다시). 이미 도는 중이면 그 상태를 그대로 준다. 의뢰가 없으면 null.
 * 작업은 뒤에서 돈다 — 돌려주는 값의 `done` 은 테스트가 끝을 기다릴 때만 쓴다.
 */
export async function startSmtBomBuild(
  orderRowId: bigint,
  actor: string,
  log: FastifyBaseLogger,
  options: SmtBomBuildOptions,
): Promise<{ status: AdminSmtBomBuildType; done: Promise<void> } | null> {
  const target = await loadTarget(orderRowId);
  if (target === null) return null;
  if (!isTarget(target)) return { status: target, done: Promise.resolve() };
  const key = String(orderRowId);
  const running = jobs.get(key);
  if (running?.state === 'running') {
    return { status: status('running', { step: running.step, bomQuoteId: running.bomQuoteId }), done: Promise.resolve() };
  }
  const job: Job = { state: 'running', step: '준비하는 중', message: null, bomQuoteId: null };
  jobs.set(key, job);
  const deps: RunDeps = {
    selfBase: options.selfBase,
    fetchImpl: options.fetchImpl ?? fetch,
    sleep: options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: options.now ?? Date.now,
  };
  const done = run(target, job, actor, log, deps).then(
    () => {
      jobs.delete(key);
    },
    (err: unknown) => {
      job.state = 'failed';
      job.message = err instanceof BuildError ? err.message : '만드는 중 오류가 났습니다 — 서버 로그를 확인하십시오';
      log.warn({ err, orderId: target.orderId, bomQuoteId: job.bomQuoteId }, `smartsmt: 부품 견적 만들기 실패 — ${job.message}`);
    },
  );
  return { status: status('running', { step: job.step }), done };
}
