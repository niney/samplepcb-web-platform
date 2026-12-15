import { splitVatIncluded } from '@sp/utils';
import type { RouteLocationRaw } from 'vue-router';
import { pcbCaseTo, type PcbAdminSection } from '@/next/pcb-navigation';
import { useAdminOrigin } from './admin-origin';

// PCB 화면이 지금 무엇을 보이는가 — PCB 인가, SMT 의뢰의 메탈마스크인가(docs/SMARTSMT_INTEGRATION.md §19).
//
// 두 메뉴가 같은 화면을 쓴다. 다른 것은 이름(제목 · 안내), Case 로 가는 길, 금액 표기뿐이라 그 셋만 여기서 정한다.
// 메탈마스크의 확정가는 SMT 견적의 줄(직접공정비)에 **공급가**로 들어간다 — 고객이 이 값을 보거나 결제하지 않는다. 저장은 PCB 와 같은
// 칸(finalPrice, 부가세 포함)에 하고 화면에서만 공급가로 다룬다.

export interface PcbTrackView {
  /** SMT 의뢰의 메탈마스크를 보는 중인가. */
  mask: boolean;
  /** 제목 · 안내에 쓰는 이름. */
  noun: string;
  /** 확인 단계의 이름 — PCB 는 EQ, 메탈마스크는 문의사항 · 좌표파일의 확인이다. */
  confirmNoun: string;
  /** 금액 칸 이름과 값. */
  priceLabel: string;
  priceOf: (finalPrice: number | null) => number | null;
  /** 목록에서 Case 로 가는 길. */
  caseTo: (specId: number, from: PcbAdminSection, currentFullPath: string) => RouteLocationRaw;
}

/** setup 에서 부른다 — 놓인 자리(MaskScope)가 정한다. */
export const usePcbTrack = (): PcbTrackView => {
  const mask = useAdminOrigin() === 'stencil';
  return {
    mask,
    noun: mask ? '메탈마스크' : 'PCB',
    confirmNoun: mask ? '확인' : 'EQ',
    priceLabel: mask ? '공급가' : '확정가',
    priceOf: (finalPrice) => (mask && finalPrice !== null ? splitVatIncluded(finalPrice).supply : finalPrice),
    caseTo: (specId, from, currentFullPath) => pcbCaseTo(specId, from, currentFullPath, mask ? 'mask' : 'pcb'),
  };
};
