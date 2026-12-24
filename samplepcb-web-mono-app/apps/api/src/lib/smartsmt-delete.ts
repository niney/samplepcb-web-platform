import type { FastifyBaseLogger } from 'fastify';
import { isSmartsmtProtectedOrder } from '@sp/api-contract';
import type { AdminSmtOrderDeleteResponseType } from '@sp/api-contract';
import { deleteFromFileServer } from './file-server';
import { takeSmtClaimFiles } from './smartsmt-claim';
import { takeSmtInspectionFiles } from './smartsmt-inspection';
import { SMARTSMT_FILE_REF_TYPE } from './smartsmt';
import { discardSmtCases, smtPartsHavePo } from './smartsmt-parts';
import type { SmtPartCaseRef } from './smartsmt-parts';
import { changeSmtCart, releaseSmtCart } from './smartsmt-shop-order';

// SmartSMT 주문 삭제(관리자, 하드 삭제) — docs/SMARTSMT_INTEGRATION.md §11.
// 주문 + 그 주문의 견적 · 확정(sp_smt_review) · 동봉 파일(sp_file 행 + 파일서버)을 통째로 지운다.
//
// 순서가 중요하다:
//  · sp_file 은 FK 가 없는 느슨한 참조(refType='sp_smt_quote', refId=견적 행 번호)라 cascade 가 닿지 않는다 →
//    같은 트랜잭션에서 직접 지운다(안 지우면 고아 행 + 파일서버에 파일이 남는다).
//  · sp_smt_order.latestQuoteId ↔ sp_smt_quote.orderRefId 는 서로를 가리킨다. 견적을 먼저 지우면 latestQuoteId 가
//    SET NULL 이 되고, 그다음 주문을 지운다(sp_smt_review 는 견적 삭제에 cascade).
//  · 파일서버 삭제와 파트의 Case(PCB 프로젝트 · BOM 복제본) 삭제는 DB 가 커밋된 **뒤** 한다 — 실패해도 DB 는 이미 일관되고, 못 지운 것은 로그에 남는다.
//    (먼저 지우면 의뢰 삭제가 실패했을 때 파일이나 Case 가 없는 반쪽 주문이 된다.)
//  · 주문 여부를 보고 지우는 것까지 의뢰를 잠근 채 한 번에 한다(§29.10) — 그 사이에 고객이 담아 결제하면 주문된 의뢰가 사라진다.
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

type Deleted =
  | { reason: 'not_found' | 'protected' | 'ordered' | 'in_fulfillment'; orderId: string | null }
  | { reason: null; orderId: string; quotes: number; files: number; confirmed: boolean; pathTokens: string[]; parts: SmtPartCaseRef[] };

/** 의뢰 하나를 지운다(DB) — 지울 수 없으면 까닭을 준다. */
async function deleteOne(id: bigint): Promise<Deleted> {
  const done = await changeSmtCart({ id }, async (tx, order): Promise<Deleted> => {
    if (order === null) return { reason: 'not_found', orderId: null };
    const { orderId } = order;
    if (isSmartsmtProtectedOrder(orderId)) return { reason: 'protected', orderId };
    // 파트의 Case 에 발주가 있는 의뢰는 지우지 않는다 — 지우면 발주서가 상위 주문을 잃는다(docs §13.6).
    // 발주가 없는 파트(협력사 견적 · 확정가까지)는 의뢰와 함께 지운다 — 파트는 견적서를 받을 때 생긴다(§13.8).
    const parts = await tx.spSmtPart.findMany({ where: { orderRefId: id }, select: { kind: true, refId: true } });
    if (await smtPartsHavePo(parts)) return { reason: 'in_fulfillment', orderId };
    // 영카트에서 주문된 의뢰는 지우지 않는다 — 주문 · 결제가 가리키는 견적이 사라진다(docs §13). 주문을 취소하면 지울 수 있다.
    if (order.state === 'ordered') return { reason: 'ordered', orderId };
    await releaseSmtCart(tx, order);

    // 클레임(§13.14) · 검사성적서(§26)는 의뢰와 함께 지워지지만 그 파일 행은 cascade 가 닿지 않는다 — 의뢰보다 먼저 거둔다.
    const pathTokens = [...(await takeSmtClaimFiles(tx, id)), ...(await takeSmtInspectionFiles(tx, id))];
    const quotes = await tx.spSmtQuote.findMany({ where: { orderRefId: id }, select: { id: true, review: { select: { status: true } } } });
    const where = { refType: SMARTSMT_FILE_REF_TYPE, refId: { in: quotes.map((quote) => quote.id) } };
    const files = await tx.spFile.findMany({ where, select: { pathToken: true } });
    const removedFiles = await tx.spFile.deleteMany({ where });
    const removedQuotes = await tx.spSmtQuote.deleteMany({ where: { orderRefId: id } });
    await tx.spSmtOrder.deleteMany({ where: { id } });
    return {
      reason: null,
      orderId,
      quotes: removedQuotes.count,
      files: removedFiles.count,
      confirmed: quotes.some((quote) => quote.review?.status === 'confirmed'),
      pathTokens: [...pathTokens, ...files.map((file) => file.pathToken)],
      parts,
    };
  });
  // 고객이 결제하는 중이다 — 곧 주문된 의뢰가 된다.
  return done.paying ? { reason: 'ordered', orderId: null } : done.value;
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
    const done = await deleteOne(id);
    if (done.reason !== null) {
      skipped.push({ id: Number(id), orderId: done.orderId, reason: done.reason });
      continue;
    }
    // 파트의 Case — 의뢰가 사라졌으니 주인 없는 건이다.
    await discardSmtCases(done.parts, log);
    deletedIds.push(Number(id));
    quoteCount += done.quotes;
    fileCount += done.files;
    pathTokens.push(...done.pathTokens);
    // 하드 삭제는 envelope 까지 사라진다 — 이 로그가 남는 유일한 흔적이다.
    log.info({ orderId: done.orderId, quotes: done.quotes, files: done.files, confirmed: done.confirmed, by: actor }, 'smartsmt: 주문 삭제');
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
