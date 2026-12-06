import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// theme.css 의 글자 크기 토큰(--text-adm-*)을 tailwind-merge 에 알린다 — 모르는 text-* 는 색으로 보아
// 'text-adm-ink text-adm-sm' 에서 색을 지워 버린다. 모서리·그림자 토큰도 같다 — 모르면 키트 기본(rounded-lg·shadow-lg)과
// 함께 남아 CSS 순서로 승부가 난다(관리자 팝업 rounded-adm-dialog · shadow-adm-dialog).
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['adm-xs', 'adm-sm', 'adm-md', 'adm-base', 'adm-caption'],
      radius: ['adm-card', 'adm-box', 'adm-dialog'],
      shadow: ['adm-dialog'],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
