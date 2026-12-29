import type { Prisma } from '@prisma/client';
import { prisma } from './prisma';

// 확정 견적 지키기 (docs/SMARTSMT_INTEGRATION.md §33.1) — 확정한 의뢰(주문 전)에 새 견적을 받으면 확정이 풀린다. 그래서 **지금 확정을 보고 보낸
// 견적만** 받는다(saveSmartsmtQuote).
//
// 고객이 본 확정은 견적에 함께 온 `confirmed` 파트가 말해 준다. SmartSMT 가 아직 싣지 않으면(문서 판 2 로 부탁했다) 보내기 직전에 그 의뢰를 읽어 간
// 기록(GET /api/smartsmt/orders/:id)으로 대신한다 — SmartSMT 는 그때 고객이 본 확정과 견주어 같을 때만 보낸다. 실측(12-28): 읽고 나서 보내기까지
// 0.1 ~ 2.2초. ⚠ 읽지 못하면 견주지 않고 보내는데(SmartSMT 회신 12-27), 그 직전에 다른 창이 같은 의뢰를 읽어 갔으면 이 기록으로는 가리지 못한다.
//
// 기록은 메모리에만 둔다(sp-node 는 한 프로세스다). 재시작하면 비므로 그 순간의 견적은 받지 않는 쪽으로 간다 — 고객이 다시 누르면 다시 읽고 보낸다.

/** 확정의 시각 — 확정한 때(옛 행은 마지막으로 고친 때). 읽기 주소의 confirmed_at 이 이 값이다. */
export const smtConfirmedAtOf = (review: { confirmedAt: Date | null; updatedAt: Date }): Date => review.confirmedAt ?? review.updatedAt;

/** 보낸 쪽이 본 확정 — 확정을 보지 않았으면(그때 확정 전이었으면) confirmedAt 이 null. quoteId 는 견적번호까지 알 때만 있다. */
export interface SmtSeenConfirm {
  confirmedAt: Date | null;
  quoteId?: string;
}

/**
 * 견적에 함께 온 `confirmed` 값을 읽는다 — 의뢰를 읽을 때 준 `{ quote_id, confirmed_at }` 그대로, 확정을 보지 않은 창이면 null.
 * 읽을 수 없는 값이면 null 을 준다 — 오지 않은 것으로 보고 읽어 간 기록으로 가린다. 견적번호가 빠졌으면 시각만으로 견준다.
 */
export function readSmtSeenConfirm(value: unknown): SmtSeenConfirm | null {
  let seen = value;
  if (typeof seen === 'string') {
    try {
      seen = JSON.parse(seen) as unknown;
    } catch {
      return null;
    }
  }
  if (seen === null) return { confirmedAt: null };
  const { confirmed_at: at, quote_id: quoteId } = (seen ?? {}) as { confirmed_at?: unknown; quote_id?: unknown };
  if (at === null) return { confirmedAt: null };
  const confirmedAt = typeof at === 'string' ? new Date(at) : null;
  if (confirmedAt === null || Number.isNaN(confirmedAt.getTime())) return null;
  return typeof quoteId === 'string' && quoteId !== '' ? { confirmedAt, quoteId } : { confirmedAt };
}

/** 알려 준 뒤 이만큼 안에 온 견적만 "읽고 보냈다"로 본다. 길수록 다른 창이 읽어 간 것이 섞인다 — 실측(12-28) 10건 중 2분 안 7건, 30초 안 2건. */
const TOLD_MS = 30_000;

/** 기록을 두는 시간. 견적이 **온 때**로 가리므로 다 받을 때까지 남아 있어야 한다(보내는 쪽은 10초까지만 기다린다). */
const KEEP_MS = 2 * 60_000;

/** 의뢰 번호 → 알려 준 것들(오래된 것부터). 다시 알려 주면 그 의뢰를 맨 뒤로 옮긴다 — 오래된 의뢰가 늘 앞에 있다. */
const told = new Map<string, (SmtSeenConfirm & { at: number })[]>();

/** 우리 되받기 도구의 물음에 붙는 머리글 — 같은 주소를 읽지만 견적을 보내려는 것이 아니다. */
export const SMARTSMT_REPLAY_HEADER = 'x-samplepcb-replay';

/** SmartSMT 의 물음에 답했다 — 지금 확정(없으면 null)을 알려 줬다고 적는다. */
export function noteSmtConfirmTold(orderId: string, confirmedAt: Date | null, at: number = Date.now()): void {
  const kept = (told.get(orderId) ?? []).filter((entry) => at - entry.at <= KEEP_MS);
  told.delete(orderId);
  told.set(orderId, [...kept, { at, confirmedAt }]);
  for (const [key, entries] of told) {
    if (at - (entries.at(-1)?.at ?? 0) <= KEEP_MS) break;
    told.delete(key);
  }
}

/** `arrivedAt` 에 온 견적이 읽고 온 확정 — 그때까지 마지막으로 알려 준 것(온 뒤에 다른 창이 읽어 간 것은 아니다). 30초 안에 알려 준 것이 없으면 null. */
export function recentSmtConfirmTold(orderId: string, arrivedAt: number = Date.now()): SmtSeenConfirm | null {
  const last = (told.get(orderId) ?? []).filter((entry) => entry.at <= arrivedAt).at(-1);
  return last === undefined || arrivedAt - last.at > TOLD_MS ? null : { confirmedAt: last.confirmedAt };
}

/** 테스트용 — 기록을 비운다. */
export const resetSmtConfirmTold = (): void => {
  told.clear();
};

/** 알고 있는 확정 — 모르면 null. 'any' = 묻지 않고 바꾼다(되받기). */
export type SmtKnownConfirm = SmtSeenConfirm | null | 'any';

/** 의뢰의 지금 확정 — 무엇이 풀리는지 담당자에게 보일 만큼만 담는다. total 은 부가세를 더한 합계다. */
export interface SmtConfirmNow {
  quoteId: string;
  confirmedAt: Date;
  total: number;
  currency: string | null;
}

/**
 * 알고 있는 것과 다른 **지금 확정** — 알고 있던 그대로면 null. 마지막 견적이 확정돼 있지 않으면(임시 저장 포함) 지킬 것이 없어 null 이다.
 * 저장할 때는 의뢰를 잠근 tx 로 본다.
 */
export async function unknownSmtConfirm(
  orderId: string,
  known: SmtKnownConfirm,
  client: Pick<Prisma.TransactionClient, 'spSmtOrder'> = prisma,
): Promise<SmtConfirmNow | null> {
  if (known === 'any') return null;
  const order = await client.spSmtOrder.findUnique({
    where: { orderId },
    select: {
      latestQuote: {
        select: { quoteId: true, currency: true, review: { select: { status: true, total: true, confirmedAt: true, updatedAt: true } } },
      },
    },
  });
  const latest = order?.latestQuote ?? null;
  if (latest?.review?.status !== 'confirmed') return null;
  const confirmedAt = smtConfirmedAtOf(latest.review);
  // 시각이 같아도 견적번호가 다르면 다른 확정이다. 번호를 모르면(읽어 간 기록 · 담당자의 가져오기) 시각만 본다.
  if (confirmedAt.getTime() === known?.confirmedAt?.getTime() && (known.quoteId ?? latest.quoteId) === latest.quoteId) return null;
  return { quoteId: latest.quoteId, confirmedAt, total: latest.review.total.toNumber(), currency: latest.currency };
}
