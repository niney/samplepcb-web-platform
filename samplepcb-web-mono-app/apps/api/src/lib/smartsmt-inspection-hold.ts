import { z } from 'zod';
import { SMT_INSPECTION_KINDS, SMT_INSPECT_DECISIONS } from '@sp/api-contract';
import type { AdminSmtInspectionHoldType, SmtInspectDecision } from '@sp/api-contract';
import { prisma } from './prisma';

// 「보류」 · 「부적합」인 채 배송하기 (docs/SMARTSMT_INTEGRATION.md §26) — 사유를 적으면 배송할 수 있다(사용자 결정 12-22).
//   · 마지막으로 발급한 판정으로 본다 — 고치려고 다시 연 동안에도 다시 발급하기 전까지는 그 판정이 남아 있다.
//   · 한 번도 발급하지 않은 성적서는 여기서 묻지 않는다 — 알리기만 한다(사용자 결정 12-20).
// 생산 카드(smartsmt-assembly)가 부르므로 여기서는 DB 만 읽는다 — 성적서를 채우는 일은 smartsmt-inspection.ts.

const Verdict = z.object({ decision: z.enum(SMT_INSPECT_DECISIONS).nullable() });

/** 순수 — 박제한 문서의 판정. 발급한 적이 없으면 null. */
export function smtIssuedDecision(snapshot: unknown): SmtInspectDecision | null {
  const parsed = Verdict.safeParse(snapshot);
  return parsed.success ? parsed.data.decision : null;
}

/** 의뢰들의 「적합」이 아닌 성적서 — 의뢰 차례, 그 안에서는 PCBA · BOM 차례. */
export async function loadSmtInspectionHolds(orders: readonly { id: bigint; title: string; quoteRowId: number | null }[]): Promise<AdminSmtInspectionHoldType[]> {
  if (orders.length === 0) return [];
  const rows = await prisma.spSmtInspection.findMany({
    where: { orderRefId: { in: orders.map((order) => order.id) } },
    select: { orderRefId: true, kind: true, snapshot: true },
  });
  return orders.flatMap((order) =>
    SMT_INSPECTION_KINDS.flatMap((kind): AdminSmtInspectionHoldType[] => {
      const decision = smtIssuedDecision(rows.find((row) => row.orderRefId === order.id && row.kind === kind)?.snapshot);
      return decision === null || decision === 'pass' ? [] : [{ orderRowId: Number(order.id), title: order.title, quoteRowId: order.quoteRowId, kind, decision }];
    }),
  );
}
