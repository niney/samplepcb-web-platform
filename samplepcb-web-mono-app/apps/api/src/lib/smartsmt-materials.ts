import type { Prisma } from '@prisma/client';
import { SMT_PART_KINDS, resolvePcbPoTrack } from '@sp/api-contract';
import type { SmtPartKind } from '@sp/api-contract';
import { bomProgressShortLabel, resolveBomProgress } from './bom-customer-progress';
import { loadPcbSpecStage, pcbProgressShortLabel } from './pcb-customer-progress';
import { prisma } from './prisma';

// ── SMT 의뢰의 자재 — 트랙에 맡긴 파트(PCB · 메탈마스크 · 부품)가 samplepcb 에 들어왔는가 (docs/SMARTSMT_INTEGRATION.md §13.7) ──────
// SMT 조립은 자재가 모인 뒤에 시작한다. 입고는 따로 적지 않는다 — 파트의 Case 가 자기 트랙에서 하던 입고 확인을 그대로 읽는다:
//   · PCB · 메탈마스크 → 최상위 발주(최신 회차)의 관리자향 선적이 입고 확인됨(고객 진행 카드와 같은 판정)
//   · 부품 → 발주서가 있고, 모든 발주서가 입고 확인됐고, 풀리지 않은 공급 부족이 없다(스마트 BOM 고객 배송 게이트와 같은 판정)
// 문구는 고객에게도 보인다 — 협력사 이름 · 발주 건수 · 금액은 싣지 않는다.
// Case 없는 메탈마스크 · PCB(제조 파일 없음 · 재사용 · 제작 규격이 STENCIL · 옛 의뢰)는 여기서 말하지 않는다 — lib/smartsmt-supplied.ts 의 기록(in_house)이
// 말한다(§19 · §34.4).

export interface SmtMaterialSignal {
  /** 입고 확인이 끝났는가. */
  received: boolean;
  /** 지금 단계의 짧은 문구(생산 중 · 조달 중 · 입고 완료 …). */
  shortLabel: string;
}

export interface SmtMaterialRow extends SmtMaterialSignal {
  kind: SmtPartKind;
  /** 그 트랙의 Case 번호 — 아직 만들지 않았거나 지워졌으면 null. */
  refId: bigint | null;
}

/** 견적서의 공정 목록에서 시킨 파트 — 목록이 없는 견적서는 전부 시킨 것으로 본다(견적서의 규칙, smt-stencil.ts 와 같다). */
export const requestedSmtKinds = (processes: Prisma.JsonValue | null | undefined): SmtPartKind[] => {
  const listed = Array.isArray(processes) ? processes.filter((item): item is string => typeof item === 'string') : null;
  return SMT_PART_KINDS.filter((kind) => listed === null || listed.includes(kind));
};

/** PCB · 메탈마스크 Case 의 자재 신호. 스펙이 지워졌으면 null. */
export async function specMaterial(specId: bigint): Promise<SmtMaterialSignal | null> {
  const spec = await prisma.spOrderSpec.findUnique({ where: { id: specId }, select: { status: true, category: true } });
  if (spec?.status !== 'active') return null;
  const found = await loadPcbSpecStage(specId);
  if (found === null) return { received: false, shortLabel: '발주 준비' };
  return {
    received: found.stage === 'received',
    shortLabel: pcbProgressShortLabel(found.stage, found.po.reorderRound, false, resolvePcbPoTrack(spec.category)),
  };
}

/** 부품 Case(BOM 견적의 복제본)의 자재 신호. 견적이 지워졌거나 취소됐으면 null. */
export async function bomMaterial(quoteId: bigint): Promise<SmtMaterialSignal | null> {
  const quote = await prisma.spBomQuote.findUnique({
    where: { id: quoteId },
    select: {
      status: true,
      pos: {
        select: {
          status: true,
          shipmentLink: { select: { shipment: { select: { status: true, mode: true, receivedAt: true } } } },
          items: { select: { shortage: { select: { recoveryPoItemId: true } } } },
        },
      },
    },
  });
  if (quote === null || quote.status === 'canceled') return null;
  const openShortage = quote.pos.some((po) =>
    po.items.some((item) => item.shortage !== null && item.shortage.recoveryPoItemId === null),
  );
  const received =
    quote.pos.length > 0 && !openShortage && quote.pos.every((po) => po.shipmentLink?.shipment.receivedAt != null);
  if (received) return { received, shortLabel: '입고 완료' };
  const resolved = resolveBomProgress(
    quote.pos.map((po) => ({ status: po.status, shipment: po.shipmentLink === null ? null : po.shipmentLink.shipment })),
  );
  // 선적은 다 닿았는데 입고 확인 · 부족분 대체 발주가 남았다 — '입고 완료'라고 말하지 않는다.
  return { received, shortLabel: resolved.stage === 'received' ? '입고 확인 중' : bomProgressShortLabel(resolved) };
}

/**
 * 시킨 파트마다의 자재 상태 — 시키지 않은 파트는 싣지 않는다. 부품은 Case 가 없으면 '준비 중'이고, Case 없는 메탈마스크 · PCB 는 싣지 않는다
 * (담당자가 적는 기록이 대신 말한다).
 */
export async function loadSmtMaterials(
  requested: readonly SmtPartKind[],
  parts: readonly { kind: string; refId: bigint }[],
): Promise<SmtMaterialRow[]> {
  const rows: SmtMaterialRow[] = [];
  for (const kind of requested) {
    const part = parts.find((row) => row.kind === kind);
    const signal = part === undefined ? null : kind === 'parts' ? await bomMaterial(part.refId) : await specMaterial(part.refId);
    if (kind !== 'parts' && signal === null) continue;
    rows.push(
      part === undefined || signal === null
        ? { kind, refId: null, received: false, shortLabel: '준비 중' }
        : { kind, refId: part.refId, ...signal },
    );
  }
  return rows;
}
