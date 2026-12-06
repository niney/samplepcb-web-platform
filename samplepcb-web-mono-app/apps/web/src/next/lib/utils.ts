import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// theme.css 의 글자 크기 토큰(--text-adm-*)을 tailwind-merge 에 알린다 — 모르는 text-* 는 색으로 보아
// 'text-adm-ink text-adm-sm' 에서 색을 지워 버린다.
const twMerge = extendTailwindMerge({ extend: { theme: { text: ['adm-xs', 'adm-sm', 'adm-md', 'adm-base', 'adm-caption'] } } });

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
