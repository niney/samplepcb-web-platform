import type { VariantProps } from "class-variance-authority"
import { cva } from "class-variance-authority"

export { default as Button } from "./Button.vue"

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive:
          "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
        outline:
          "border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        link: "text-primary underline-offset-4 hover:underline",
        // 관리자 리뉴얼: 업무 상태 버튼 — 옅은 바탕 + 상태 글자(next/theme.css 토큰). 위험(destructive)까지는 아닌
        // 주의 조작(예: 추가결제 확인 전 선적용)과 완료 조작에 쓴다.
        warning: "border border-warning/30 bg-warning-soft text-warning hover:bg-warning-soft/70",
        success: "border border-success/30 bg-success-soft text-success hover:bg-success-soft/70",
        // 피그마 Samplepcb_Admin 목록(2026-12-06, PCB 진행현황부터) — 크기는 adm-md(검색 줄 36px)·adm-xs(표 안 24px)와 짝.
        // adm-action  = 검색 줄의 파란 실행 버튼(Search) — Noto 굵게 · 모서리 8.
        // adm-outline = 표 안의 회색 테두리 작은 버튼(주문상세) — Pretendard 중간 · 모서리 4.
        // adm-danger  = 선택 삭제 — 빨간 옅은 테두리 + 빨간 글자(바탕은 흰색, 위험 강조는 글자만).
        "adm-action": "rounded-lg bg-adm-action font-noto font-bold text-adm-action-foreground hover:bg-adm-action/90",
        "adm-outline": "rounded-sm border border-adm-line-strong bg-background font-sans font-medium text-adm-ink hover:bg-adm-head",
        "adm-danger": "rounded-sm border border-adm-danger-line bg-background font-sans font-medium text-adm-danger hover:bg-adm-danger/5",
        // adm-action-outline = 검색 줄 [Search] 옆의 회색 테두리 버튼(BOM 선적·배송 「입고 패널」, 02-6) — adm-action 과 같은 틀 · Pretendard 굵게.
        "adm-action-outline": "rounded-lg border border-adm-line-strong bg-background font-sans font-bold text-adm-ink hover:bg-adm-head",
        // 상세 화면(02-1-1, 2026-12-06):
        // adm-soft    = 회색 바탕 버튼(보내기 · 선정 해제 · 대리 접수) — 테두리 없음.
        // adm-primary = 파란 실행 버튼(협력사 견적요청 변경 · 송금 · A/S 접수 · 선적 진행) — 옅은 파란 테두리.
        // adm-segment = 두 갈래 고르기(항공 AWB · 해상 B/L) — 고른 쪽(aria-pressed)만 초록 바탕 · 굵은 초록 글자.
        "adm-soft": "rounded-sm bg-adm-soft font-sans font-medium text-adm-ink hover:bg-adm-soft/70",
        "adm-primary": "rounded-sm border border-adm-primary-line bg-adm-primary font-sans font-medium text-adm-primary-foreground hover:bg-adm-primary/90",
        "adm-segment": "rounded-sm border border-adm-line-strong bg-background font-sans font-medium text-adm-ink-5 hover:text-adm-ink aria-pressed:border-adm-chip-success/20 aria-pressed:bg-adm-chip-success-soft aria-pressed:font-bold aria-pressed:text-adm-chip-success",
        // adm-toggle  = 하위 줄의 접고 펴기(EQ 줄 '파일 보기 ⌃') — 옅은 회청 바탕 · Noto 12px. 크기는 adm-toggle 과 짝.
        // adm-text    = 글자만 있는 링크 단추(선적 묶음의 다른 Case 열기) — 크기는 adm-inline 과 짝.
        "adm-toggle": "rounded-sm border border-adm-toggle-line bg-adm-toggle font-noto font-medium text-adm-toggle-ink hover:bg-adm-toggle/70",
        "adm-text": "font-noto font-normal text-adm-ink-3 hover:text-adm-ink",
        // 팝업(02-5-1 송금 원장, 2026-12-06):
        // adm-submit = 팝업 안의 파란 실행 버튼([추가]) — adm-primary 보다 밝은 파랑(#2975ea), 테두리 없음.
        // adm-link   = 글자만 있는 파란 단추(입력칸 이름 옆 '자동 환율') — 크기는 adm-inline 과 짝.
        "adm-submit": "rounded-sm bg-adm-action font-sans font-medium text-adm-primary-foreground hover:bg-adm-action/90",
        "adm-link": "font-sans font-medium text-adm-chip-info hover:underline",
        // 목록 출처 고르기(02-1 BOM 진행현황, 2026-12-10) — 테두리 상자 안의 글자 칸. 고른 쪽(aria-pressed)만 옅은 파랑 바탕 ·
        // 굵은 파란 글자, 나머지는 회색 글자. 크기는 adm-filter 와 짝.
        "adm-filter": "rounded-sm font-sans font-medium text-adm-ink-5 hover:text-adm-ink aria-pressed:bg-adm-chip-primary-soft aria-pressed:font-bold aria-pressed:text-adm-nav-active",
        // Case 상세(02-1-1 BOM, 2026-12-10):
        // adm-card = 누르면 펼쳐 보는 작은 카드(선정 공급사 — 종류 알약 · 이름 / 품목 수 · 합계). data-tone="sub" 면 옅은 회청 바탕(협력사).
        // adm-chip = 표 위 빠른 고르기(저항 제외·37) — 옅은 테두리 · 13px, 지금 고른 묶음(aria-pressed)만 파란 테두리 · 굵은 파란 글자.
        // adm-tag  = 표 안 상태 점 + 이름 단추(품목의 협력사 RFQ) — adm-outline 과 같은 틀에 굵은 글자.
        "adm-card": "rounded-adm-card border border-adm-card-line bg-background text-left font-sans font-normal text-adm-ink hover:border-adm-primary/40 data-[tone=sub]:bg-adm-sub",
        "adm-chip": "rounded-sm border border-adm-line bg-background font-sans font-medium text-adm-tab-ink hover:bg-adm-head aria-pressed:border-adm-primary/40 aria-pressed:font-bold aria-pressed:text-adm-chip-info",
        "adm-tag": "rounded-sm border border-adm-line-strong bg-background font-sans font-bold text-adm-ink hover:bg-adm-head",
      },
      size: {
        "default": "h-8 px-3 py-1.5 has-[>svg]:px-2.5",
        "xs": "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        "sm": "h-7 rounded-md gap-1.5 px-2.5 text-xs has-[>svg]:px-2",
        "lg": "h-10 rounded-md px-6 has-[>svg]:px-4",
        // 관리자 리뉴얼: 셸 헤더(늘 보이는 줄)는 본문(32px)보다 한 단 크게 — 옛 헤더와 같은 36px.
        "md": "h-9 px-3 py-2 has-[>svg]:px-2.5",
        // 피그마 Samplepcb_Admin 목록 — adm-md: 검색 줄 36px(좌우 16 · 14px/24) · adm-xs: 표 안 24px(좌우 8 · 13px, 아이콘 간격 4).
        "adm-md": "h-9 px-4 text-sm leading-6",
        "adm-xs": "h-6 gap-1 px-2 py-1 text-adm-sm leading-none",
        // 상세 화면 단계 카드 안 버튼 — 26px(adm-xs 보다 한 단 높다).
        "adm-sm": "h-6.5 gap-1 px-2 py-1 text-adm-sm leading-none",
        // 접고 펴기 단추 — 26px · 왼쪽 8 · 글자와 꺾쇠 사이 10(꺾쇠 그림이 오른쪽 여백을 품고 있어 오른쪽은 2).
        "adm-toggle": "h-6.5 gap-2.5 pr-0.5 pl-2 text-xs leading-6",
        // 꺾쇠 없는 접고 펴기 단추(BOM 발주 덧줄의 [송금 기록]) — 같은 26px · 좌우 8.
        "adm-toggle-text": "h-6.5 px-2 text-xs leading-6",
        // 고르기 단추(주문결제 상세의 [상태 변경 ⌄]) — adm-xs 와 같은 24px, 글자와 꺾쇠 사이만 6.
        "adm-select": "h-6 gap-1.5 px-2 py-1 text-adm-sm leading-none",
        // 글 속 링크 단추 — 여백 없이 글자 높이 그대로.
        "adm-inline": "h-auto gap-1 rounded-none p-0 text-xs",
        // 카드 안 링크 단추(BOM 발주 덧줄의 「DigiKey 리스트 열기(1회용 URL)→」) — 여백 없이 13px.
        "adm-inline-sm": "h-auto gap-1 rounded-none p-0 text-adm-sm leading-normal",
        // 입력칸 이름 줄의 링크 단추(팝업 '자동 환율') — 이름과 같은 14px/120%.
        "adm-label": "h-auto gap-1 rounded-none p-0 text-adm-md leading-[1.2]",
        // 팝업 머리 줄의 닫기(18px 그림 그대로, 상자 없음).
        "adm-icon": "size-4.5 rounded-sm p-0",
        // 출처 고르기 글자 칸 — 28px(위아래 2 · 좌우 8 · 13px/24).
        "adm-filter": "h-7 px-2 py-0.5 text-adm-sm leading-6",
        // 선정 공급사 카드 — 173px · 위아래 12 · 좌우 14, 두 줄 사이 4.
        "adm-card": "h-auto w-43.25 flex-col items-stretch justify-start gap-1 px-3.5 py-3 text-sm whitespace-normal",
        // 빠른 고르기 — 30px · 좌우 10 · 13px/24.
        "adm-chip": "h-7.5 px-2.5 py-1.5 text-adm-sm leading-6",
        "icon": "size-8",
        "icon-md": "size-9",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)
export type ButtonVariants = VariantProps<typeof buttonVariants>
