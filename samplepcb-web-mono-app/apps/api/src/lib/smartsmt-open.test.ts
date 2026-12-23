import { describe, expect, it } from 'vitest';
import { smartsmtOpenUrl, smartsmtStaffViewUrl, smartsmtViewLinks, type SmartsmtStaffView } from './smartsmt-open';
import { SMARTSMT_LOGIN, SMARTSMT_SELF, verifySmartsmtToken } from './smartsmt-token';

// samplepcb 에서 smteyes 화면 열기(docs/SMARTSMT_INTEGRATION.md §10 · §27.4 · §27.5).
const base = { SMARTSMT_BASE_URL: 'https://smteyes.samplepcb.co.kr/' };
const SECRET = 'smartsmt-open-unit-test-secret-0123456789abcdef';

describe('SmartSMT 화면으로 가는 주소', () => {
  it('기본은 SmartSMT 의 열기 주소(/open), 설정이 있으면 그것을, SmartSMT 주소가 없으면 null', () => {
    expect(smartsmtOpenUrl('a b/1', null, base)).toBe('https://smteyes.samplepcb.co.kr/open?order=a%20b%2F1');
    expect(
      smartsmtOpenUrl('o1', null, { ...base, SMARTSMT_OPEN_URL_TEMPLATE: 'https://other.example/view/{order_id}' }),
    ).toBe('https://other.example/view/o1');
    // 자리 표시가 없거나 http(s) 주소가 아닌 설정은 쓰지 않는다.
    expect(smartsmtOpenUrl('o1', null, { ...base, SMARTSMT_OPEN_URL_TEMPLATE: 'https://x.test/open' })).toBe('https://smteyes.samplepcb.co.kr/open?order=o1');
    expect(smartsmtOpenUrl('o1', null, { ...base, SMARTSMT_OPEN_URL_TEMPLATE: 'javascript:alert({order_id})' })).toBe('https://smteyes.samplepcb.co.kr/open?order=o1');
    expect(smartsmtOpenUrl('o1', null, {})).toBeNull();
  });

  it('화면을 고르면 view 를 붙인다 — smteyes 의 화면 순서로 다섯', () => {
    expect(smartsmtOpenUrl('o1', 'pcb', base)).toBe('https://smteyes.samplepcb.co.kr/open?order=o1&view=pcb');
    expect(smartsmtViewLinks('o1', base).map((link) => [link.view, link.label, link.url.split('view=')[1]])).toEqual([
      ['pcb', 'PCB', 'pcb'],
      ['parts', 'PART', 'parts'],
      ['smt', 'SMT', 'smt'],
      ['order', 'Order', 'order'],
      ['quote', '견적서', 'quote'],
    ]);
    expect(smartsmtViewLinks('o1', {})).toEqual([]);
  });

  it('덮어쓴 주소에 {view} 자리가 없으면 화면을 고를 수 없다', () => {
    expect(smartsmtViewLinks('o1', { ...base, SMARTSMT_OPEN_URL_TEMPLATE: 'https://other.example/{order_id}' })).toEqual([]);
    const withView = { ...base, SMARTSMT_OPEN_URL_TEMPLATE: 'https://other.example/{order_id}?v={view}' };
    expect(smartsmtOpenUrl('o1', 'smt', withView)).toBe('https://other.example/o1?v=smt');
    expect(smartsmtOpenUrl('o1', null, withView)).toBe('https://other.example/o1?v=');
  });
});

describe('담당자 — 고객 화면을 보기 전용으로', () => {
  const env = { ...base, SMARTSMT_SHARED_SECRET: SECRET };
  const input: SmartsmtStaffView = { orderId: '75e605c6abc3', owner: 'hong@example.com', view: 'pcb', staff: { mbId: 'admin', name: '최고관리자' } };
  const open = (over: Partial<SmartsmtStaffView> = {}, withEnv: NodeJS.ProcessEnv = env): URL => {
    const url = smartsmtStaffViewUrl({ ...input, ...over }, withEnv);
    if (url === null) throw new Error('주소가 없다');
    return new URL(url);
  };
  const claimsOf = (url: URL): Record<string, unknown> =>
    JSON.parse(Buffer.from((url.searchParams.get('token') ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;

  it('로그인 인계 토큰에 보기 전용 표시 · 의뢰 · 고객 아이디 · 1회용 번호를 싣는다', () => {
    const url = open();
    expect(url.origin + url.pathname).toBe('https://smteyes.samplepcb.co.kr/auth/samplepcb');
    const claims = claimsOf(url);
    expect(claims).toMatchObject({
      iss: 'samplepcb',
      aud: 'smartsmt-login',
      sub: 'admin',
      name: '최고관리자',
      smt_view: 'staff_readonly',
      order_id: '75e605c6abc3',
      order_owner: 'hong@example.com',
    });
    // SmartSMT 는 수명이 120초를 넘는 표를 받지 않는다.
    expect(Number(claims.exp) - Number(claims.iat)).toBe(120);
    // 서명은 로그인 쓰임으로 통한다 — 서버 간 호출 토큰으로는 쓸 수 없다.
    const token = url.searchParams.get('token');
    expect(verifySmartsmtToken(token, SECRET, { iss: SMARTSMT_SELF, aud: SMARTSMT_LOGIN }).ok).toBe(true);
    expect(verifySmartsmtToken(token, SECRET, { iss: SMARTSMT_SELF, aud: 'smartsmt' })).toEqual({ ok: false, reason: 'WRONG_AUDIENCE' });
  });

  it('화면은 state 로 고른다 — 돌아갈 경로를 base64url 로', () => {
    const state = open({ view: 'quote' }).searchParams.get('state') ?? '';
    expect(state).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(state, 'base64url').toString('utf8')).toBe('/open?order=75e605c6abc3&view=quote');
  });

  it('누를 때마다 새 표다 — 한 번 쓴 표는 SmartSMT 가 받지 않는다', () => {
    const [first, second] = [claimsOf(open()), claimsOf(open())];
    expect(first.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.jti).not.toBe(second.jti);
  });

  it('SmartSMT 주소나 공유 비밀이 없으면 만들지 않는다', () => {
    expect(smartsmtStaffViewUrl(input, base)).toBeNull();
    expect(smartsmtStaffViewUrl(input, { SMARTSMT_SHARED_SECRET: SECRET })).toBeNull();
    // 공유 비밀 자리에 JWT_SECRET 을 넣은 실수.
    expect(smartsmtStaffViewUrl(input, { ...env, JWT_SECRET: SECRET })).toBeNull();
  });
});
