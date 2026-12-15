import { computed, inject, type ComputedRef, type InjectionKey } from 'vue';
import { useRoute } from 'vue-router';

// 목록의 출처 거르기 (docs/SMARTSMT_INTEGRATION.md §13.8 · §19)
//
// 같은 건이 PCB · 스마트 BOM 메뉴와 SMT 메뉴 양쪽에 보인다. SMT 메뉴의 탭(SmtTrackPage)은 그 트랙의 목록 화면을 **그대로** 띄우되
// "SMT 의뢰의 파트만" 보이게 한다 — 화면 · 규칙을 두 벌 만들지 않는다. 탭이 이 값을 내려 주면(provide) 목록 훅이 요청에 origin 을 붙인다.
// SMT 의뢰의 메탈마스크도 같은 방식이다 — 「메탈마스크」 메뉴(components/pcb/MaskScope.vue)가 stencil 을 내려 준다.
// 값이 없으면(그 트랙의 메뉴에서 연 화면) 전부 보인다 — 그 화면의 고르는 단추(OriginFilter)가 주소의 ?origin= 으로 좁힌다(§13.9).

/** 화면이 놓인 자리가 정하는 출처 — smt 는 SMT 메뉴의 탭, stencil 은 SMT 의뢰의 메탈마스크. */
export type AdminOrigin = 'smt' | 'stencil';

/** 요청에 붙는 출처 — smt 는 SMT 의뢰의 파트만, direct 는 그 트랙에서 바로 시작한 건만, stencil 은 SMT 의뢰의 메탈마스크만. 없으면 전부(메탈마스크는 뺀다). */
export type ListOrigin = AdminOrigin | 'direct';

export const ADMIN_ORIGIN_KEY: InjectionKey<AdminOrigin> = Symbol('admin-origin');

/** 이 화면이 출처로 걸러 보이는 중인가 — setup 에서 부른다. */
export const useAdminOrigin = (): AdminOrigin | null => inject(ADMIN_ORIGIN_KEY, null);

/** 주소의 ?origin= 을 읽는다 — 모르는 값은 전부(null). 메탈마스크는 메뉴가 정하지 주소로 고르지 않는다. */
export const queryOrigin = (value: unknown): 'smt' | 'direct' | null => (value === 'smt' || value === 'direct' ? value : null);

/**
 * 목록 요청에 붙일 출처 — SMT 메뉴의 탭이면 늘 smt, 그 트랙의 메뉴에서는 주소의 ?origin=(OriginFilter 가 쓴다).
 * setup 에서 부른다.
 */
export const useListOrigin = (): ComputedRef<ListOrigin | null> => {
  const embedded = useAdminOrigin();
  const route = useRoute();
  return computed(() => embedded ?? queryOrigin(route.query.origin));
};

/** 이미 만든 요청 주소 끝에 출처를 붙인다. */
export const withOrigin = (path: string, origin: ListOrigin | null): string =>
  origin === null ? path : `${path}${path.includes('?') ? '&' : '?'}origin=${origin}`;
