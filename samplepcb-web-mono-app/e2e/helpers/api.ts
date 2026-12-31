// API 레벨 호출 헬퍼(스모크 call 미러) — 브라우저를 안 끼고 Fastify 를 직접 친다.
// body 미지정이면 content-type 헤더도 싣지 않는다: 본문 없는 액션에 json 헤더만
// 붙이면 Fastify 가 FST_ERR_CTP_EMPTY_JSON_BODY 로 거부한다(@sp/shared apiSend 규약).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { AdminBomPoListResponse, type AdminBomPoCreateBodyType } from '@sp/api-contract';
import { API_URL } from './env';

export interface ApiResult {
  status: number;
  json: any;
}

export async function api(
  token: string | null,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<ApiResult> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* 본문 없는 응답 */
  }
  return { status: res.status, json };
}

/** 정상 발주 여정은 관리자와 같이 먼저 미리보기를 읽는다. 옛 화면·버전 누락은 api로 직접 시험한다. */
export async function issueBomPosFromPreview(
  token: string,
  path: string,
  body: Pick<AdminBomPoCreateBodyType, 'partnerIds' | 'memo'>,
): Promise<ApiResult> {
  const preview = await api(token, 'GET', path);
  if (preview.status !== 200) throw new Error(`발주 미리보기 조회 실패 (${String(preview.status)})`);
  const { drafts } = AdminBomPoListResponse.parse(preview.json).data;
  const draftVersions = Object.fromEntries(
    drafts.filter((draft) => body.partnerIds.includes(draft.partnerId)).map((draft) => [draft.partnerId, draft.version]),
  );
  return api(token, 'POST', path, { ...body, draftVersions });
}
