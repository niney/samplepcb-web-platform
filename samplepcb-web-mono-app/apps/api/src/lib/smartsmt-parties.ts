import type { FastifyBaseLogger } from 'fastify';
import type { AdminCaseCustomerType, AdminEstimateCompanyType } from '@sp/api-contract';
import { getMemberContactRow, getShopEstimateProfile } from './g5-db';
import { resolveMemberCompany } from './member-company';
import { prisma } from './prisma';

// SMT 견적 상세의 「수신」 · 「공급자」 — smteyes 통합 견적서의 같은 칸을 우리 쪽 값으로 채운다(docs/SMARTSMT_INTEGRATION.md §12.13).
// 견적서(envelope)에는 이 칸이 없다: SmartSMT 는 수신을 로그인 인계 토큰(spcb/sso/smartsmt.php)에서, 공급자를 자기 설정에서 읽는다.
//
// 수신 = 견적서 주인(owner_mb_id)의 지금 회원 정보 — 로그인 인계와 같은 규칙이라 smteyes 의 수신 칸과 같은 값이 된다:
//   이름 mb_name · 회사명 = 회원 프로필(sp_member_profile.companyName) → 옛 회원 정보(mb_2) · 연락처 = 휴대폰 → 일반전화 ·
//   이메일 = mb_email(아이디와 같으면 뺀다). 탈퇴 · 차단 회원은 인계가 거절되듯 null.
// 공급자 = 쇼핑몰 기본환경설정(g5_shop_default) — 관리자 PCB · BOM 견적서와 같은 값.

/** 견적서 주인의 수신 칸. 아이디가 없거나 회원이 아니면 null — 읽기에 실패해도 화면은 뜨게 null. */
export async function readSmtRecipient(mbId: string | null, log: FastifyBaseLogger): Promise<AdminCaseCustomerType | null> {
  if (mbId === null || mbId === '') return null;
  try {
    const [member, profile] = await Promise.all([
      getMemberContactRow(mbId),
      prisma.spMemberProfile.findUnique({ where: { mbId }, select: { companyName: true } }),
    ]);
    if (member === null) return null;
    const email = member.email.trim();
    return {
      source: 'applicant',
      mbId,
      companyName: resolveMemberCompany(profile?.companyName ?? null, member.legacyCompany),
      name: member.name.trim(),
      email: email.toLowerCase() === mbId.toLowerCase() ? '' : email,
      phone: member.hp.trim() || member.tel.trim(),
    };
  } catch (err) {
    log.warn({ err }, 'smartsmt: 수신(회원 정보)을 읽지 못했습니다');
    return null;
  }
}

/** 공급자 · 결제계좌 — 쇼핑몰 기본환경설정. 읽지 못하면 null. */
export async function readSmtSupplier(log: FastifyBaseLogger): Promise<AdminEstimateCompanyType | null> {
  try {
    return await getShopEstimateProfile();
  } catch (err) {
    log.warn({ err }, 'smartsmt: 공급자(쇼핑몰 기본환경설정)를 읽지 못했습니다');
    return null;
  }
}
