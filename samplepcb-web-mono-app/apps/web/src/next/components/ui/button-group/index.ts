import type { VariantProps } from "class-variance-authority"
import { cva } from "class-variance-authority"

export { default as ButtonGroup } from "./ButtonGroup.vue"
export { default as ButtonGroupSeparator } from "./ButtonGroupSeparator.vue"
export { default as ButtonGroupText } from "./ButtonGroupText.vue"

export const buttonGroupVariants = cva(
  "flex w-fit items-stretch [&>*]:focus-visible:z-10 [&>*]:focus-visible:relative [&>[data-slot=select-trigger]:not([class*='w-'])]:w-fit [&>input]:flex-1 has-[select[aria-hidden=true]:last-child]:[&>[data-slot=select-trigger]:last-of-type]:rounded-r-md has-[>[data-slot=button-group]]:gap-2",
  {
    variants: {
      orientation: {
        horizontal:
          "[&>*:not(:first-child)]:rounded-l-none [&>*:not(:first-child)]:border-l-0 [&>*:not(:last-child)]:rounded-r-none",
        vertical:
          "flex-col [&>*:not(:first-child)]:rounded-t-none [&>*:not(:first-child)]:border-t-0 [&>*:not(:last-child)]:rounded-b-none",
      },
    },
    defaultVariants: {
      orientation: "horizontal",
    },
  },
)

export type ButtonGroupVariants = VariantProps<typeof buttonGroupVariants>

// 관리자 리뉴얼: 피그마 Samplepcb_Admin 목록의 출처 고르기(02-1 BOM_진행현황, 2026-12-10) — 붙은 단추가 아니라 36px 테두리
// 상자 안에 떨어진 글자 칸(Button variant/size adm-filter)이 늘어선다. 피그마 테두리는 상자 안쪽이라 좌우 여백을 1px 덜어
// 3px — 글자 칸이 시안 자리(테두리 밖 4px)에 선다.
export const buttonGroupAdmFilterClass =
  "flex h-9 w-fit shrink-0 items-center rounded-md border border-adm-line-strong bg-background px-0.75"
