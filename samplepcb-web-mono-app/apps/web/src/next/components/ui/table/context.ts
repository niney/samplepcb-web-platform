import type { ComputedRef, InjectionKey } from "vue"
import { computed, inject } from "vue"

// 관리자 리뉴얼: 표 모양 — Table 이 정하고 머리·줄·칸이 따른다(탭의 tabs/context.ts 와 같은 방식).
// default = shadcn 기본(칸 여백 8px · 줄 밑줄).
// adm     = 피그마 Samplepcb_Admin 목록 표(2026-12-06, PCB 진행현황부터) — Noto 14px #333, 머리 36px 회색 바탕·위아래 선, 칸 사이 6px ·
//           양 끝 14px, 줄 선 #eee. 줄 높이·열 폭은 화면이 정한다(colgroup · h-*).
export type TableVariant = "default" | "adm"

export const TABLE_VARIANT_KEY: InjectionKey<ComputedRef<TableVariant>> = Symbol("table-variant")

export const useTableVariant = (): ComputedRef<TableVariant> =>
  inject(TABLE_VARIANT_KEY, computed<TableVariant>(() => "default"))
