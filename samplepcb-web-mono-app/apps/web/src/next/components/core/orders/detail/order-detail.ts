import { useI18n } from 'vue-i18n';
import type { AdminOrderCartItemType, AdminOrderStatusRequestType } from '@sp/api-contract';
import { ApiRequestError } from '@sp/shared';
import { orderStatusSlug } from '@/admin/useAdminOrders';
import type { DaumPostcodeData } from '@/lib/useDaumPostcode';
import type { BadgeVariant } from '@/next/components/common/badge-types';

// 주문 상세 서랍(OrderDetailDrawer) 조각들이 함께 쓰는 순수 함수·작은 컴포저블 — 옛 서랍
// (components/admin/OrderDetailDrawer.vue) 안에 있던 것을 그대로 옮겼다. od_status 색은 목록과 같은
// ../order-badges.ts 한 곳에서 가져다 쓴다.

// 주문 상품의 고객 견적 상태(sp_order_spec.quoteStatus) — 라벨은 옛 i18n(admin.quotes.badge.*) 그대로.
const QUOTE_STATUS: Record<string, BadgeVariant> = {
  rfq: 'warning',
  priced: 'info',
  quoted: 'success',
};
export const quoteStatusVariant = (status: string): BadgeVariant => QUOTE_STATUS[status] ?? 'secondary';

/** od_status 라벨 — 미등록 slug 는 원문 그대로(운영 커스텀 상태). */
export function useOrderStatusLabel(): (status: string) => string {
  const { t } = useI18n();
  return (status: string): string => {
    const slug = orderStatusSlug(status);
    return slug !== null ? t(`admin.orders.status.${slug}`) : status;
  };
}

/** 에러 코드 → i18n(미등록이면 서버 message → UNKNOWN). 옛 서랍·확인 모달의 mapError 와 같다. */
export function useOrderErrorText(): (err: unknown) => string | null {
  const i18n = useI18n();
  const { t } = i18n;
  return (err: unknown): string | null => {
    if (err === null || err === undefined) return null;
    if (err instanceof ApiRequestError) {
      const code = err.payload?.error;
      if (code !== undefined && i18n.te(`admin.orders.error.${code}`)) return t(`admin.orders.error.${code}`);
      return err.payload?.message ?? t('admin.orders.error.UNKNOWN');
    }
    return t('admin.orders.error.UNKNOWN');
  };
}

/** 주소 조합("[우편] 기본 상세 참고") — 빈 조각 제외. 전부 비면 ''(화면이 '-' 처리). */
export const formatAddr = (a: { zip1: string; zip2: string; addr1: string; addr2: string; addr3: string }): string => {
  const zip = [a.zip1, a.zip2].filter((x) => x !== '').join('-');
  const rest = [a.addr1, a.addr2, a.addr3].filter((x) => x !== '').join(' ');
  return `${zip !== '' ? `[${zip}] ` : ''}${rest}`.trim();
};

// 협력 트랙 진행(od 무접촉) — od 가 '입금'에 머물러도 실제 제작이 어디까지 왔는지. 줄마다 다르면 가장 느린 줄
// (서버 사전 순서 = 이 배열 순서)이 주문의 현재다. 배송·완료·취소 뒤에는 코어 배송정보가 정본이라 접는다(고객 화면과 같은 규칙).
const TRACK_STAGE_ORDER = ['eq_pending', 'eq', 'eq_done', 'producing', 'produced', 'shipping', 'received'];
const TRACK_CLOSED_OD = new Set(['배송', '완료', '취소']);
export type OrderTrackProgress = NonNullable<AdminOrderCartItemType['pcbProgress']>;
/** 주문의 협력 트랙 진행 — items 를 좁혀 넘기면(한 Case 의 줄만) 그 줄의 진행이 된다. 없거나 접힐 때 null. */
export const orderTrackProgress = (
  odStatus: string,
  items: readonly AdminOrderCartItemType[],
): OrderTrackProgress | null => {
  if (TRACK_CLOSED_OD.has(odStatus)) return null;
  let out: OrderTrackProgress | null = null;
  for (const it of items) {
    const p = it.pcbProgress;
    if (p === null) continue;
    if (out === null || TRACK_STAGE_ORDER.indexOf(p.stage) < TRACK_STAGE_ORDER.indexOf(out.stage)) out = p;
  }
  return out;
};

// 다음 단계 전이(선형 체인) — 현재 상태 → 다음 상태 하나. 메일/SMS 는 입금·배송 전이만, 입금 처리는 무통장 한정,
// 생산완료→배송·A/S 재배송은 운송장 필수. 라벨은 i18n admin.orders.action.{labelKey}(예: 'EQ 처리').
// 통합 주문 상세의 [처리]와 PCB 주문결제 상세의 [상태 변경] 메뉴가 같은 표를 본다.
export interface NextOrderAction {
  target: AdminOrderStatusRequestType['target'];
  labelKey: string;
  notify: boolean;
  needsDelivery: boolean;
  bankOnly: boolean;
}
const NEXT_ACTION: Record<string, NextOrderAction> = {
  주문: { target: '입금', labelKey: 'toDeposit', notify: true, needsDelivery: false, bankOnly: true },
  입금: { target: '준비', labelKey: 'toReady', notify: false, needsDelivery: false, bankOnly: false },
  준비: { target: '가격확인', labelKey: 'toPriceCheck', notify: false, needsDelivery: false, bankOnly: false },
  가격확인: { target: '파일검사', labelKey: 'toFileCheck', notify: false, needsDelivery: false, bankOnly: false },
  파일검사: { target: 'EQ', labelKey: 'toEq', notify: false, needsDelivery: false, bankOnly: false },
  EQ: { target: '생산시작', labelKey: 'toProdStart', notify: false, needsDelivery: false, bankOnly: false },
  생산시작: { target: '생산중', labelKey: 'toProducing', notify: false, needsDelivery: false, bankOnly: false },
  생산중: { target: '품질시험', labelKey: 'toQualityTest', notify: false, needsDelivery: false, bankOnly: false },
  품질시험: { target: '생산완료', labelKey: 'toProdDone', notify: false, needsDelivery: false, bankOnly: false },
  생산완료: { target: '배송', labelKey: 'toShipping', notify: true, needsDelivery: true, bankOnly: false },
  배송: { target: '완료', labelKey: 'toDone', notify: false, needsDelivery: false, bankOnly: false },
  // A/S 는 파이프라인 밖(생산완료↔배송 사이의 가지) — 재생산·재배송이 끝나면 배송 단계로 복귀한다.
  'A/S': { target: '배송', labelKey: 'toReship', notify: true, needsDelivery: true, bankOnly: false },
};
/** 이 상태에서 할 수 있는 다음 단계 — 없으면 null(완료·취소류, 또는 무통장이 아닌 미입금). */
export const nextOrderAction = (status: string, settleCase: string): NextOrderAction | null => {
  const a = NEXT_ACTION[status];
  if (a === undefined) return null;
  if (a.bankOnly && settleCase !== '무통장') return null;
  return a;
};

/** 카트행 표시 금액 — 개별 io 가격(ioPrice>0)이 있으면 그것, 없으면 품목가(ctPrice). */
export const linePrice = (it: AdminOrderCartItemType): number => (it.ioPrice > 0 ? it.ioPrice : it.ctPrice);

/** 주소 형식 플래그 — '' 검색 미적용 · 'R' 도로명 · 'J' 지번(코어 win_zip 동일). */
export type AddrJibeon = '' | 'R' | 'J';

/** 주소 검색 결과를 주소 칸 다섯 개로 — 참고항목은 도로명일 때 법정동·건물명 조합(회원 서랍과 같은 규칙). */
export const addressFromPostcode = (
  d: DaumPostcodeData,
): { zip1: string; zip2: string; addr1: string; addr2: string; addr3: string } => {
  const isRoad = d.userSelectedType === 'R';
  let extra = '';
  if (isRoad) {
    if (d.bname !== '') extra += d.bname;
    if (d.buildingName !== '') extra += extra !== '' ? `, ${d.buildingName}` : d.buildingName;
  }
  return {
    zip1: d.zonecode.slice(0, 3),
    zip2: d.zonecode.slice(3),
    addr1: isRoad ? d.roadAddress : d.jibunAddress,
    addr2: '',
    addr3: extra !== '' ? `(${extra})` : '',
  };
};
