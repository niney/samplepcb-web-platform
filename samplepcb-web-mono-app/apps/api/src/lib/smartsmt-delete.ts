import type { FastifyBaseLogger } from 'fastify';
import { isSmartsmtProtectedOrder } from '@sp/api-contract';
import type { AdminSmtOrderDeleteResponseType } from '@sp/api-contract';
import { deleteFromFileServer } from './file-server';
import { deleteSmtClaimFilesOfOrders } from './smartsmt-claim';
import { deleteSmtInspectionFilesOfOrders } from './smartsmt-inspection';
import { prisma } from './prisma';
import { SMARTSMT_FILE_REF_TYPE } from './smartsmt';
import { discardSmtParts, smtPartsHavePo } from './smartsmt-parts';
import { releaseSmtCart, smtShopLinkOf } from './smartsmt-shop-order';

// SmartSMT 주문 삭제(관리자, 하드 삭제) — docs/SMARTSMT_INTEGRATION.md §11.
// 주문 + 그 주문의 견적 · 확정(sp_smt_review) · 동봉 파일(sp_file 행 + 파일서버)을 통째로 지운다.
//
// 순서가 중요하다:
//  · sp_file 은 FK 가 없는 느슨한 참조(refType='sp_smt_quote', refId=견적 행 번호)라 cascade 가 닿지 않는다 →
//    같은 트랜잭션에서 직접 지운다(안 지우면 고아 행 + 파일서버에 파일이 남는다).
//  · sp_smt_order.latestQuoteId ↔ sp_smt_quote.orderRefId 는 서로를 가리킨다. 견적을 먼저 지우면 latestQuoteId 가
//    SET NULL 이 되고, 그다음 주문을 지운다(sp_smt_review 는 견적 삭제에 cascade).
//  · 파일서버 삭제는 DB 가 커밋된 **뒤** 한다 — 실패해도 DB 는 이미 일관되고, 못 지운 파일은 로그에 남는다.
//    (파일서버를 먼저 지우면 DB 삭제가 실패했을 때 행만 남고 파일이 없는 반쪽 주문이 된다.)
// 주문마다 따로 처리한다 — 일부가 건너뛰어져도(이미 없음 · 삭제 금지) 나머지는 지운다.

type DeleteResult = AdminSmtOrderDeleteResponseType['data'];

/** 파일서버 정리는 동시 요청을 5건으로 제한한다. 못 지운 파일은 세어 경고로 남기고 흐름을 막지 않는다. */
async function removeStoredFiles(pathTokens: readonly string[], log: FastifyBaseLogger): Promise<void> {
  const batchSize = 5;
  let failed = 0;
  for (let start = 0; start < pathTokens.length; start += batchSize) {
    await Promise.all(
      pathTokens.slice(start, start + batchSize).map((pathToken) =>
        deleteFromFileServer(pathToken).catch(() => {
          failed += 1;
        }),
      ),
    );
  }
  if (failed > 0) log.warn({ failed, total: pathTokens.length }, 'smartsmt: 삭제한 주문의 파일을 파일서버에서 지우지 못했습니다');
}

export async function deleteSmartsmtOrders(
  ids: readonly bigint[],
  actor: string,
  log: FastifyBaseLogger,
): Promise<DeleteResult> {
  const uniqueIds = [...new Set(ids)];
  const deletedIds: number[] = [];
  const skipped: DeleteResult['skipped'] = [];
  const pathTokens: string[] = [];
  let quoteCount = 0;
  let fileCount = 0;

  for (const id of uniqueIds) {
    const order = await prisma.spSmtOrder.findUnique({
      where: { id },
      select: {
        id: true,
        orderId: true,
        ctId: true,
        quotes: { select: { id: true, review: { select: { status: true } } } },
      },
    });
    if (order === null) {
      skipped.push({ id: Number(id), orderId: null, reason: 'not_found' });
      continue;
    }
    if (isSmartsmtProtectedOrder(order.orderId)) {
      skipped.push({ id: Number(id), orderId: order.orderId, reason: 'protected' });
      continue;
    }
    // 파트의 Case 에 발주가 있는 의뢰는 지우지 않는다 — 지우면 발주서가 상위 주문을 잃는다(docs §13.6).
    // 발주가 없는 파트(협력사 견적 · 확정가까지)는 아래에서 의뢰와 함께 지운다 — 파트는 견적서를 받을 때 생긴다(§13.8).
    if (await smtPartsHavePo(order.id)) {
      skipped.push({ id: Number(id), orderId: order.orderId, reason: 'in_fulfillment' });
      continue;
    }
    // 영카트에서 주문된 의뢰는 지우지 않는다 — 주문 · 결제가 가리키는 견적이 사라진다(docs §13). 주문을 취소하면 지울 수 있다.
    // 카트에만 담긴 의뢰는 그 카트 줄을 먼저 뺀다. 빼는 사이 주문이 됐으면(false) 주문된 것으로 보고 건너뛴다.
    const shop = await smtShopLinkOf(order);
    if (shop?.state === 'ordered' || (shop?.state === 'cart' && !(await releaseSmtCart(order)))) {
      skipped.push({ id: Number(id), orderId: order.orderId, reason: 'ordered' });
      continue;
    }

    // 파트의 Case(PCB 프로젝트 · BOM 복제본)를 먼저 지운다 — 의뢰가 사라지면 그 Case 는 주인 없는 건이 된다.
    await discardSmtParts(order.id, log);

    // 클레임 사진(sp_file) — 클레임은 의뢰와 함께 지워지지만 파일은 cascade 가 닿지 않는다(§13.14).
    await deleteSmtClaimFilesOfOrders([order.id]);
    // 검사성적서의 사진도 같다(§26).
    await deleteSmtInspectionFilesOfOrders([order.id]);

    const quoteIds = order.quotes.map((quote) => quote.id);
    const files = await prisma.spFile.findMany({
      where: { refType: SMARTSMT_FILE_REF_TYPE, refId: { in: quoteIds } },
      select: { pathToken: true },
    });
    const [removedFiles, removedQuotes] = await prisma.$transaction([
      prisma.spFile.deleteMany({ where: { refType: SMARTSMT_FILE_REF_TYPE, refId: { in: quoteIds } } }),
      prisma.spSmtQuote.deleteMany({ where: { orderRefId: order.id } }),
      prisma.spSmtOrder.deleteMany({ where: { id: order.id } }),
    ]);

    deletedIds.push(Number(id));
    quoteCount += removedQuotes.count;
    fileCount += removedFiles.count;
    pathTokens.push(...files.map((file) => file.pathToken));
    // 하드 삭제는 envelope 까지 사라진다 — 이 로그가 남는 유일한 흔적이다.
    log.info(
      {
        orderId: order.orderId,
        quotes: removedQuotes.count,
        files: removedFiles.count,
        confirmed: order.quotes.some((quote) => quote.review?.status === 'confirmed'),
        by: actor,
      },
      'smartsmt: 주문 삭제',
    );
  }

  await removeStoredFiles(pathTokens, log);
  return {
    requestedCount: uniqueIds.length,
    deletedCount: deletedIds.length,
    retainedCount: uniqueIds.length - deletedIds.length,
    deletedIds,
    skipped,
    quoteCount,
    fileCount,
  };
}
