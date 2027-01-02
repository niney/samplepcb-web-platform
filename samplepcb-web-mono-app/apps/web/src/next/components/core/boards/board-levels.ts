// 그누보드 권한 등급을 읽기 쉬운 말로. 1 = 비회원까지 · 2 = 가입한 회원 · 10 = 관리자.
export const levelLabel = (level: number): string => {
  if (level <= 1) return '누구나';
  if (level === 2) return '회원';
  return level >= 10 ? '관리자' : `${String(level)}등급 이상`;
};

export const LEVEL_OPTIONS = Array.from({ length: 10 }, (_, i) => ({ value: i + 1, label: levelLabel(i + 1) }));
