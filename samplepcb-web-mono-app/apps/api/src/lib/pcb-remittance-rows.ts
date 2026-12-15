import { resolvePcbPoTrack } from '@sp/api-contract';
import type { AdminPcbCaseOrigin, AdminPcbRemittanceItemType, PcbRemittanceStatusType } from '@sp/api-contract';
import { prisma } from './prisma';
import { loadPcbCustomerNames } from './pcb-customer';
import { asPcbPoStatus } from './pcb-po';
import { isFreeAsPo, loadFreeAsRoundKeys, loadRemittanceSummaries, summarizePcbRemittances } from './pcb-remittance';
import { matchesPcbLastRemittedRange } from './pcb-remittance-filter';
import { loadSmtTags, matchesOrigin } from './smartsmt-part-gate';

// 관리자 송금 목록의 줄(docs/PCB_PARTNER_TRACK.md D15) — 송금 화면(routes/admin-pcb-remittances.ts)과 메뉴 배지
// (lib/smartsmt-badges.ts)가 같은 함수로 센다. 따로 세면 배지와 목록의 건수가 어긋난다.

const isLegacySpec = (specJson: unknown): boolean =>
  typeof specJson === 'object' && specJson !== null && '_legacy' in specJson;

/** 검색어가 견적번호면 그 specId — 화면 표기 'Q21145' 와 숫자 '21145' 를 둘 다 받는다. */
const specIdOf = (q: string): bigint | null => {
  const m = /^[Qq]?(\d+)$/.exec(q);
  return m?.[1] === undefined ? null : BigInt(m[1]);
};

/** 목록 검색 — 프로젝트·협력사·고객명·아이디·견적번호. 고객명은 g5 파생이라 DB where 로
 *  거를 수 없어(prisma 는 sp 스키마만 안다) 행을 만든 뒤 여기서 판정한다. 이 라우트는
 *  검색이 없을 때도 전량을 로드하므로(아래 주석) 모수 비용은 그대로다. */
const matchesRemittanceQuery = (row: AdminPcbRemittanceItemType, q: string): boolean => {
  const needle = q.toLowerCase();
  const specId = specIdOf(q);
  return (
    row.projectName.toLowerCase().includes(needle) ||
    row.partnerName.toLowerCase().includes(needle) ||
    row.customerName.toLowerCase().includes(needle) ||
    (row.mbId ?? '').toLowerCase().includes(needle) ||
    (specId !== null && BigInt(row.specId) === specId)
  );
};

/** 발주서 + 스펙 + 협력사 + 지급 요약을 한 벌로. 탭 필터는 요약(합계) 기준이라
 *  여기서 전량을 만든 뒤 걸러낸다. PCB 발주 모수가 작아(수천 단위) 충분하며,
 *  더 커지면 sp_pcb_po ⟕ sp_pcb_remittance GROUP BY 집계 SQL 로 바꾼다. */
export const loadAdminPcbRemittanceRows = async (filters: {
  q?: string;
  partnerId?: number;
  lastRemittedFrom?: string;
  lastRemittedTo?: string;
  /** 건의 출처(docs/SMARTSMT_INTEGRATION.md §19) — 기본 all 은 SMT 의뢰의 메탈마스크를 뺀다. */
  origin?: AdminPcbCaseOrigin;
}): Promise<AdminPcbRemittanceItemType[]> => {
  const q = filters.q?.trim() ?? '';
  const pos = await prisma.spPcbPo.findMany({
    where: {
      parentPartnerId: 0n, // 관리자 지급분만 — 하위 발주 지급 주체는 MD(이중 지급 방지)
      ...(filters.partnerId === undefined ? {} : { partnerId: BigInt(filters.partnerId) }),
    },
    include: {
      spec: {
        select: {
          id: true,
          projectName: true,
          specJson: true,
          mbId: true,
          ctId: true,
          category: true, // 공정 트랙 파생(라벨) — resolvePcbPoTrack
        },
      },
      partner: { select: { id: true, name: true } },
    },
    orderBy: { issuedAt: 'desc' },
  });
  const [summaries, freeKeys, customerNames, smtTags] = await Promise.all([
    loadRemittanceSummaries(pos),
    loadFreeAsRoundKeys(pos),
    loadPcbCustomerNames(
      pos.map((po) => ({ specId: po.specId, mbId: po.spec.mbId, ctId: po.spec.ctId })),
    ),
    loadSmtTags(
      'pcb',
      pos.map((po) => po.specId),
    ),
  ]);
  const origin = filters.origin ?? 'all';
  const rows = pos.flatMap((po) => {
    if (!matchesOrigin(origin, smtTags.get(po.specId.toString()) ?? null)) return [];
    const isFreeAs = isFreeAsPo(freeKeys, po);
    const summary =
      summaries.get(po.id.toString()) ??
      summarizePcbRemittances({ currency: po.currency, priceOriginal: po.priceOriginal }, []);
    return [{
      poId: Number(po.id),
      specId: Number(po.specId),
      projectName: po.spec.projectName,
      mbId: po.spec.mbId,
      customerName: customerNames.get(po.specId.toString()) ?? '',
      smt: smtTags.get(po.specId.toString()) ?? null,
      partnerId: Number(po.partnerId),
      partnerName: po.partner.name,
      poStatus: asPcbPoStatus(po.status),
      poTrack: resolvePcbPoTrack(po.spec.category),
      paymentTerms: po.paymentTerms,
      remittanceDueOn:
        po.remittanceDueOn === null ? null : po.remittanceDueOn.toISOString(),
      issuedAt: po.issuedAt.toISOString(),
      deliveryDate: po.deliveryDate === null ? null : po.deliveryDate.toISOString(),
      reorderRound: po.reorderRound,
      isLegacy: isLegacySpec(po.spec.specJson),
      isFreeAs,
      // 무상 A/S — 지급할 것이 없다: 잔액만 0 으로 눕힌다(발주가·기왕의 송금액은 사실 그대로).
      summary: isFreeAs ? { ...summary, balance: 0 } : summary,
    }];
  });
  // 최근 송금일은 원장 전체에서 만든 summary.lastRemittedOn을 기준으로 한다. 기간 중
  // 송금 존재 여부로 거르면 화면의 '최근 송금' 날짜와 필터 결과가 서로 달라진다.
  const dateRows = rows.filter((row) =>
    matchesPcbLastRemittedRange(
      row.summary.lastRemittedOn,
      filters.lastRemittedFrom,
      filters.lastRemittedTo,
    ),
  );
  return q === '' ? dateRows : dateRows.filter((row) => matchesRemittanceQuery(row, q));
};

// 무상 A/S 행은 지급 대기 축(pending/partial/done) 어디에도 서지 않는다 — '전체' 전용.
export const isPcbRemittanceInTab = (row: AdminPcbRemittanceItemType, tab: string): boolean => {
  if (tab === 'all') return true;
  if (row.isFreeAs) return false;
  const status: PcbRemittanceStatusType = row.summary.status;
  return tab === 'pending'
    ? status === 'unpaid'
    : tab === 'partial'
      ? status === 'partial'
      : status === 'paid' || status === 'over';
};
