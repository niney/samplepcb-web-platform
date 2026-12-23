import { randomUUID } from 'node:crypto';
import { SMARTSMT_VIEWS, SMARTSMT_VIEW_LABELS } from '@sp/api-contract';
import type { SmartsmtView } from '@sp/api-contract';
import { smartsmtBaseUrl } from './smartsmt-pull';
import { SMARTSMT_LOGIN, SMARTSMT_SELF, signSmartsmtToken, smartsmtSecret } from './smartsmt-token';

// samplepcb 에서 smteyes 화면 열기 (docs/SMARTSMT_INTEGRATION.md §10 · §27.4 · §27.5). 여는 사람이 둘이다:
//   · 고객 — 견적관리의 SMT 행. 자기 smteyes 로그인으로 자기 의뢰를 연다(주소에 비밀이 없다)
//   · 담당자 — 관리자 SMT 상세. 고객의 의뢰를 **보기 전용**으로 연다. 주인이 아니라서 열람 권한을 토큰으로 실어 보낸다

/**
 * 고객이 SmartSMT 화면에서 그 의뢰를 여는 주소. `view` 를 주면 그 화면으로 연다(§27.4).
 * 기본은 SmartSMT 의 열기 주소(`{SMARTSMT_BASE_URL}/open?order=…`)다 — 검토 중인 의뢰는 다시 불러 작업 화면으로,
 * 확정된 의뢰는 확정 견적서로 간다(2026-12-01 운영 확인). 주소가 바뀌면 `SMARTSMT_OPEN_URL_TEMPLATE`(`{order_id}` 자리 포함)로 덮는다 —
 * 그 주소에 `{view}` 자리가 없으면 화면을 고를 수 없다(null).
 */
export function smartsmtOpenUrl(orderId: string, view: SmartsmtView | null = null, env: NodeJS.ProcessEnv = process.env): string | null {
  const order = encodeURIComponent(orderId);
  const template = (env.SMARTSMT_OPEN_URL_TEMPLATE ?? '').trim();
  if (/^https?:\/\/[^\s]+$/i.test(template) && template.includes('{order_id}')) {
    if (view !== null && !template.includes('{view}')) return null;
    return template.replaceAll('{order_id}', order).replaceAll('{view}', view ?? '');
  }
  const base = smartsmtBaseUrl(env);
  return base === null ? null : `${base}/open?order=${order}${view === null ? '' : `&view=${view}`}`;
}

/** 고객 화면에 거는 화면별 주소(§27.4) — smteyes 의 화면 순서. 주소를 만들 수 없으면 빈 목록. */
export const smartsmtViewLinks = (
  orderId: string,
  env: NodeJS.ProcessEnv = process.env,
): { view: SmartsmtView; label: string; url: string }[] =>
  SMARTSMT_VIEWS.flatMap((view) => {
    const url = smartsmtOpenUrl(orderId, view, env);
    return url === null ? [] : [{ view, label: SMARTSMT_VIEW_LABELS[view], url }];
  });

/** SmartSMT 의 로그인 수신 경로 — sp-php 의 로그인 인계(SPCB_SMARTSMT_LOGIN_URL)가 보내는 곳과 같다. */
const LOGIN_PATH = '/auth/samplepcb';
/** 토큰의 smt_view — 이 값이면 SmartSMT 가 회원 로그인이 아니라 그 의뢰 하나의 보기 전용 열람으로 받는다. */
const STAFF_READONLY = 'staff_readonly';

export interface SmartsmtStaffView {
  orderId: string;
  /** 의뢰를 보낸 고객의 회원 아이디 — SmartSMT 가 이 아이디로 우리 읽기 주소를 부른다. */
  owner: string;
  view: SmartsmtView;
  /** 여는 담당자 — 로그인한 관리자. */
  staff: { mbId: string; name: string };
}

/**
 * 담당자가 고객의 smteyes 화면을 보기 전용으로 여는 주소(§27.5, 규격 = SmartSMT 회신 2026-12-21 6절). 연동이 설정되지 않았으면 null.
 *   · 토큰은 만들 때마다 새것이다 — 2분 안에, 한 번만 쓸 수 있다(`jti`)
 *   · 화면은 `state` 로 고른다 — SmartSMT 가 로그인 뒤 돌아갈 경로를 base64url 로 담는 칸이다. 의뢰는 토큰의 order_id 가 정한다
 * ⚠ 주소가 곧 열람 권한이다 — 기록에 남기지 않는다. 고객의 회원 아이디도 주소에 보인다(서명은 되지만 암호화는 아니다).
 */
export function smartsmtStaffViewUrl(input: SmartsmtStaffView, env: NodeJS.ProcessEnv = process.env): string | null {
  const base = smartsmtBaseUrl(env);
  const secret = smartsmtSecret(env);
  if (base === null || secret === null) return null;
  const token = signSmartsmtToken(secret, { iss: SMARTSMT_SELF, aud: SMARTSMT_LOGIN }, undefined, {
    sub: input.staff.mbId,
    name: input.staff.name,
    smt_view: STAFF_READONLY,
    order_id: input.orderId,
    order_owner: input.owner,
    jti: randomUUID(),
  });
  const state = Buffer.from(`/open?order=${encodeURIComponent(input.orderId)}&view=${input.view}`).toString('base64url');
  return `${base}${LOGIN_PATH}?token=${token}&state=${state}`;
}
