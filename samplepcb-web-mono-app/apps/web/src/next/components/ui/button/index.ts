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
