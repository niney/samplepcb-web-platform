import { readSmartsmtSource } from '@sp/api-contract';

// 반영본(docs/SMARTSMT_INTEGRATION.md §9.7)에서 담당자 값 · 트랙의 확정가로 바뀐 칸 — SmartSMT 가 보낸 원래 값.
// 카드는 바뀐 금액 옆에 "고침" · "담당자 입력" · "○○ 확정가"를 달고, 툴팁에 SmartSMT 금액을 적는다(SmtSourceMark).
// 받은 견적서(SmartSMT 원본으로 볼 때)에는 이 칸이 없어 표시가 붙지 않는다.

export interface SmtSourceNote {
  /** 바뀐 줄 · 블록의 이름 — 한 칸에 여러 줄이 모일 때(IC = 일반 IC + QFN …) 툴팁에서 가른다. */
  item: string;
  /** SmartSMT 가 보낸 금액. null = 미정이었다. */
  amount: number | null;
  /** 담당자가 넣은 값인가, 트랙(PCB 견적요청 · 스마트 BOM)의 확정가인가. */
  from: 'edit' | 'track';
}

/** 견적서의 칸(줄 · 블록) 하나 → 바뀌었으면 원래 값, 아니면 null. */
export const smtSourceNote = (entry: unknown, item: string): SmtSourceNote | null => {
  const source = readSmartsmtSource(entry);
  return source === null ? null : { item, amount: source.amount, from: source.from };
};
