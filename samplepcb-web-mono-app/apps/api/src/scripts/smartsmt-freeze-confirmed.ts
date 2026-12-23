import { prisma } from '../lib/prisma';
import { freezeSmtConfirmedEnvelope } from '../lib/smartsmt-orders';

// 저장본 칸(sp_smt_review.confirmedEnvelope)이 생기기 전에 확정한 견적에 저장본을 채운다 — docs/SMARTSMT_INTEGRATION.md §28. 한 번만 돌린다.
//
// 사용: pnpm smartsmt:freeze-confirmed            무엇을 채울지 보기만 한다
//       pnpm smartsmt:freeze-confirmed --apply    채운다
//
// 지금 읽기 주소가 내주는 것과 같은 내용을 굳힌다(확정 시각 · 금액은 그대로). 이미 저장본이 있는 확정은 건드리지 않아 다시 돌려도 된다.

const apply = process.argv.includes('--apply');

async function main(): Promise<void> {
  const orders = await prisma.spSmtOrder.findMany({
    where: { latestQuote: { is: { review: { is: { status: 'confirmed', confirmedEnvelope: null } } } } },
    select: { id: true, orderId: true, latestQuoteId: true },
    orderBy: { id: 'asc' },
  });
  console.log(`저장본이 없는 확정 ${String(orders.length)}건`);
  let done = 0;
  for (const order of orders) {
    if (order.latestQuoteId === null) continue;
    const quote = await prisma.spSmtQuote.findUnique({ where: { id: order.latestQuoteId }, select: { id: true, envelope: true, review: true } });
    if (quote?.review?.status !== 'confirmed') continue;
    try {
      const { review } = quote;
      const text = await freezeSmtConfirmedEnvelope(order.id, quote.id, JSON.parse(quote.envelope), review);
      const edits = (JSON.parse(text) as { staff_edits?: unknown[] }).staff_edits?.length ?? 0;
      // 그 사이 확정이 바뀌었거나 풀렸으면 쓰지 않는다. updatedAt 은 확정 시각의 대신으로 쓰이는 옛 행이 있어 그대로 둔다.
      const updated = apply
        ? await prisma.spSmtReview.updateMany({
            where: { id: review.id, status: 'confirmed', confirmedEnvelope: null, updatedAt: review.updatedAt },
            data: { confirmedEnvelope: text, updatedAt: review.updatedAt },
          })
        : null;
      if (updated === null || updated.count === 1) done += 1;
      const result = updated === null ? '채울 것' : updated.count === 1 ? '채움' : '건너뜀(그 사이 바뀜)';
      console.log(`${order.orderId}  ${result} · 고친 칸 ${String(edits)}개 · ${String(Math.round(text.length / 1024))}KB`);
    } catch (err) {
      console.error(`${order.orderId}  실패 — ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  }
  console.log(apply ? `${String(done)}건을 채웠습니다` : `${String(done)}건을 채울 수 있습니다 — 채우려면 --apply`);
}

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
