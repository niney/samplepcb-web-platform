import { reactive, watch } from 'vue';

// 「추가 작업 · 검사」에서 담당자가 켰는데 아직 금액이 없는 것(요율 없는 줄) — 금액 칸을 띄워 두려고 기억한다. 저장되는 값이 아니다.
// 팝업은 닫으면 사라지므로 팝업 밖(SmtOrderItems)이 들고 있는다 — 닫았다 열어도 켜 둔 줄이 그대로 있다(docs/SMARTSMT_INTEGRATION.md §16).
export interface SmtAddonPicks {
  /** 켠 작업의 키. */
  opened: Set<string>;
  /** 딸린 체크(지그 제작비)를 켠 작업의 키. */
  extraOpened: Set<string>;
  /** X-ray · FCT 가운데 고른 줄의 코드. */
  examChoice: Map<string, string>;
}

/** resetKey 가 바뀌면(다른 견적으로 옮김) 지운다. */
export function useSmtAddonPicks(resetKey: () => number | null): SmtAddonPicks {
  const picks: SmtAddonPicks = {
    opened: reactive(new Set<string>()),
    extraOpened: reactive(new Set<string>()),
    examChoice: reactive(new Map<string, string>()),
  };
  watch(resetKey, () => {
    picks.opened.clear();
    picks.extraOpened.clear();
    picks.examChoice.clear();
  });
  return picks;
}
