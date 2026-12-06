import { h, type FunctionalComponent } from 'vue';

// 피그마 메뉴 아이콘(단색 선 SVG)을 글자색으로 칠하는 아이콘 컴포넌트 — SVG 파일을 마스크로 써서 모양은 원본 그대로 두고,
// 색만 지금 글자색(currentColor)을 따른다. 시안은 기본 아이콘 #5b6063 · 활성 아이콘 #205cd2 두 벌이라, 파일 하나로
// 두 상태를 그리려면 색을 바깥에서 정해야 한다. lucide 아이콘 자리(<component :is>)에 그대로 꽂힌다 — 크기는 class 로 준다.
export const maskIcon = (src: string): FunctionalComponent => {
  const mask = `url("${src}")`;
  const icon: FunctionalComponent = (_props, { attrs }) =>
    h('span', {
      ...attrs,
      'aria-hidden': 'true',
      class: ['inline-block shrink-0 bg-current', attrs.class],
      style: [
        {
          maskImage: mask,
          WebkitMaskImage: mask,
          maskSize: '100% 100%',
          WebkitMaskSize: '100% 100%',
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
        },
        attrs.style,
      ],
    });
  return icon;
};
