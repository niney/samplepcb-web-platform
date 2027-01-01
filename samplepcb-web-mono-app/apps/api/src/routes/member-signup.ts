import type { FastifyRequest } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ApiError, MemberDocumentKind, MemberSignupProfile } from '@sp/api-contract';
import type { MemberDocumentKindType } from '@sp/api-contract';
import { getMemberDetailRow } from '../lib/g5-db';
import type { UploadTarget } from '../lib/file-server';
import { eraseLeftMemberProfile, saveSignupProfile } from '../lib/member-profile';

// ── /api/member-signup — 그누보드 가입·탈퇴 처리기가 서버끼리 부르는 자리 ──────
// 브라우저가 부르지 않는다. 가입 중에는 로그인 세션이 없어 회원 JWT 를 쓸 수 없으므로 sp-php 가
// { mbId, purpose, iat, exp } 만 담은 1분짜리 토큰을 만들어 보낸다(extend/sp_register_join.extend.php).
// 회원 JWT 에는 purpose 가 없고 이 토큰에는 mbNick·level·isAdmin 이 없어, 서로의 자리를 대신할 수 없다.
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const FILE_TYPES: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

const Ok = z.object({ result: z.literal(true) });

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export const memberSignupRoutes: FastifyPluginCallbackZod = (fastify, _opts, done) => {
  const signedMember = async (request: FastifyRequest, purpose: 'signup' | 'leave'): Promise<string> => {
    try {
      await request.jwtVerify();
      const claims: unknown = request.user;
      return z
        .object({ mbId: z.string().min(1).max(191), purpose: z.literal(purpose), exp: z.number().int() })
        .parse(claims).mbId;
    } catch {
      throw fastify.httpErrors.unauthorized('Invalid or missing signup token');
    }
  };

  // 가입 직전 프로필·서류 저장. 이미 있는 회원이면 409 — 남의 프로필을 덮을 수 없다.
  fastify.post(
    '/member-signup/profile',
    { schema: { response: { 200: Ok, 400: ApiError, 409: ApiError } } },
    async (request, reply) => {
      const mbId = await signedMember(request, 'signup');

      let payload = '';
      const files: Partial<Record<MemberDocumentKindType, UploadTarget>> = {};
      for await (const part of request.parts({ limits: { fileSize: MAX_FILE_SIZE, files: 2 } })) {
        if (part.type === 'file') {
          const kind = MemberDocumentKind.safeParse(part.fieldname);
          const buffer = await part.toBuffer(); // 한도를 넘으면 413
          if (!kind.success || FILE_TYPES[part.mimetype]?.(buffer) !== true) {
            return reply.status(400).send({ error: 'FILE_TYPE', message: 'JPG·PNG·PDF 파일만 올릴 수 있습니다' });
          }
          files[kind.data] = { buffer, filename: part.filename, mimetype: part.mimetype };
        } else if (part.fieldname === 'payload' && typeof part.value === 'string') {
          payload = part.value;
        }
      }
      const parsed = MemberSignupProfile.safeParse(parseJson(payload));
      if (!parsed.success) {
        return reply.status(400).send({ error: 'INVALID_PROFILE', message: '회원 정보가 올바르지 않습니다' });
      }
      if (parsed.data.memberType === 'corporate' && files.bizLicense === undefined) {
        return reply.status(400).send({ error: 'BIZ_LICENSE_REQUIRED', message: '사업자등록증을 첨부해 주세요' });
      }
      if ((await getMemberDetailRow(mbId)) !== null) {
        return reply.status(409).send({ error: 'MEMBER_EXISTS', message: '이미 가입한 회원입니다' });
      }
      await saveSignupProfile(mbId, parsed.data, files);
      return { result: true as const };
    },
  );

  // 탈퇴·삭제한 회원의 서류와 개인 연락처 지우기(멱등).
  fastify.post('/member-signup/erase', { schema: { response: { 200: Ok } } }, async (request) => {
    await eraseLeftMemberProfile(await signedMember(request, 'leave'));
    return { result: true as const };
  });

  done();
};
