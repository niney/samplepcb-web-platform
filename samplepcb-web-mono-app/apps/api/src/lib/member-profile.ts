import { Prisma } from '@prisma/client';
import type { SpMemberProfile } from '@prisma/client';
import { z } from 'zod';
import type {
  AdminMemberBusinessType,
  AdminMemberDocumentType,
  MemberDocumentKindType,
  MemberSignupProfileType,
} from '@sp/api-contract';
import type { FastifyBaseLogger } from 'fastify';
import { getMemberIdsLeftBefore, getMemberOrderCounts, type MemberDetailRow } from './g5-db';
import { deleteFromFileServer, uploadToFileServer } from './file-server';
import type { UploadTarget } from './file-server';
import { prisma } from './prisma';

// 회원 프로필(sp_member_profile) — 회원가입 저장, 탈퇴 때 지우기, 관리자 화면 표시.
// 회원 기본 칸(이름·휴대전화·주소·성별)은 g5_member 가 가지고, 여기에는 영문 이름·회사 정보·서류만 둔다.

const ProfileFile = z.object({ pathToken: z.string().min(1), fileName: z.string(), size: z.number() });
type ProfileFileType = z.infer<typeof ProfileFile>;

const FILE_COLUMN = { bizLicense: 'bizLicenseFile', bankbook: 'bankbookFile' } as const satisfies Record<
  MemberDocumentKindType,
  keyof SpMemberProfile
>;
const DOCUMENT_KINDS = ['bizLicense', 'bankbook'] as const;

type ProfileFiles = Pick<SpMemberProfile, 'bizLicenseFile' | 'bankbookFile'>;

/** 프로필에 적힌 서류의 저장 위치 — 없거나 모양이 다르면 null. */
export function profileFile(profile: ProfileFiles | null, kind: MemberDocumentKindType): ProfileFileType | null {
  const parsed = ProfileFile.safeParse(profile?.[FILE_COLUMN[kind]]);
  return parsed.success ? parsed.data : null;
}

export const profileDocuments = (profile: ProfileFiles | null): AdminMemberDocumentType[] =>
  DOCUMENT_KINDS.flatMap((kind) => {
    const file = profileFile(profile, kind);
    return file === null ? [] : [{ kind, fileName: file.fileName }];
  });

const MEMBER_TYPE_LABEL: Record<string, string> = { personal: '개인', corporate: '기업', partner: '파트너' };

/** 회원구분 — 레거시 mb_1 이 있으면 그 값, 없으면 프로필 값을 화면이 쓰는 한글로. */
export const resolveMemberType = (legacyMb1: string, profileType: string | null | undefined): string =>
  legacyMb1.trim() || (MEMBER_TYPE_LABEL[profileType ?? ''] ?? '');

/** 사업자 정보 — 칸마다 레거시 여분필드 → 프로필. 회사 정보가 하나도 없으면 null. */
export function memberBusiness(row: MemberDetailRow, profile: SpMemberProfile | null): AdminMemberBusinessType | null {
  const pick = (legacy: string, stored: string | null | undefined): string => legacy.trim() || (stored?.trim() ?? '');
  const own = (stored: string | null | undefined): string => stored?.trim() ?? '';
  const company = {
    companyName: pick(row.legacyCompany, profile?.companyName),
    bizNo: pick(row.mb3, profile?.bizNo),
    ceoName: pick(row.mb4, profile?.ceoName),
    bizType: pick(row.mb5, profile?.bizType),
    bizItem: pick(row.mb6, profile?.bizItem),
    managerName: pick(row.mb7, profile?.managerName),
    taxEmail: pick(row.mb8, profile?.taxEmail),
    managerPhone: pick(row.mb9, profile?.managerPhone),
    managerDept: own(profile?.managerDept),
    managerEmail: own(profile?.managerEmail),
    companyPhone: own(profile?.companyPhone),
    homepage: own(profile?.homepage),
    address: [profile?.bizZip, profile?.bizAddr1, profile?.bizAddr2, profile?.bizCountry].map(own).filter((v) => v !== '').join(' '),
    bankAccount: own(profile?.bankAccount),
  };
  if (Object.values(company).every((v) => v === '')) return null;
  return { memberType: resolveMemberType(row.memberType, profile?.memberType), ...company };
}

/** 영문 이름 — "이름 성", 둘 다 없으면 null. */
export const memberNameEn = (profile: Pick<SpMemberProfile, 'nameEnFirst' | 'nameEnLast'> | null): string | null =>
  [profile?.nameEnFirst, profile?.nameEnLast].map((v) => v?.trim() ?? '').filter((v) => v !== '').join(' ') || null;

const removeFiles = async (files: (ProfileFileType | null)[]): Promise<void> => {
  for (const file of files) if (file !== null) await deleteFromFileServer(file.pathToken);
};

/**
 * 가입 직전 저장. 회원이 아직 없을 때만 부른다(라우트가 확인).
 * 앞선 가입 시도가 남긴 행이 있으면 통째로 갈아 끼운다 — 그때 올린 서류도 지운다.
 */
export async function saveSignupProfile(
  mbId: string,
  input: MemberSignupProfileType,
  files: Partial<Record<MemberDocumentKindType, UploadTarget>>,
): Promise<void> {
  const before = await prisma.spMemberProfile.findUnique({ where: { mbId } });
  const uploaded: Partial<Record<MemberDocumentKindType, ProfileFileType>> = {};
  try {
    for (const kind of DOCUMENT_KINDS) {
      const target = files[kind];
      if (target === undefined) continue;
      const [stored] = await uploadToFileServer([target], 'member');
      if (stored === undefined) throw new Error('file server upload failed: empty data');
      uploaded[kind] = { pathToken: stored.pathToken, fileName: target.filename.slice(0, 255), size: stored.size };
    }
    const { memberType, ...text } = input;
    const data = {
      memberType,
      ...Object.fromEntries(Object.entries(text).map(([key, value]) => [key, value === '' ? null : value])),
      bizLicenseFile: uploaded.bizLicense ?? Prisma.DbNull,
      bankbookFile: uploaded.bankbook ?? Prisma.DbNull,
    };
    await prisma.spMemberProfile.upsert({ where: { mbId }, create: { mbId, ...data }, update: data });
  } catch (err) {
    // 저장하지 못한 서류를 파일서버에 남기지 않는다.
    await removeFiles(Object.values(uploaded)).catch(() => undefined);
    throw err;
  }
  await removeFiles(DOCUMENT_KINDS.map((kind) => profileFile(before, kind)));
}

/**
 * 탈퇴·삭제한 회원의 서류와 개인 연락처를 지운다(여러 번 불러도 같다).
 * 회사명·사업자번호처럼 지난 견적서·주문 표기에 쓰는 회사 정보는 주문한 적이 있을 때만 남긴다(5년 뒤 eraseExpiredLeftProfiles 가 지운다).
 */
export async function eraseLeftMemberProfile(mbId: string): Promise<void> {
  const profile = await prisma.spMemberProfile.findUnique({ where: { mbId } });
  if (profile === null) return;
  // 파일을 먼저 지운다 — 실패하면 위치가 남아 있어야 다시 지울 수 있다.
  await removeFiles(DOCUMENT_KINDS.map((kind) => profileFile(profile, kind)));
  if (((await getMemberOrderCounts([mbId])).get(mbId) ?? 0) === 0) {
    await prisma.spMemberProfile.deleteMany({ where: { mbId } });
    return;
  }
  await prisma.spMemberProfile.update({
    where: { mbId },
    data: {
      bizLicenseFile: Prisma.DbNull,
      bankbookFile: Prisma.DbNull,
      bankAccount: null,
      nameEnFirst: null,
      nameEnLast: null,
      managerName: null,
      managerDept: null,
      managerPhone: null,
      managerEmail: null,
      taxEmail: null,
      homepage: null,
      legacyJson: Prisma.DbNull,
    },
  });
}

/** 탈퇴 뒤에도 회사 정보를 두는 기간(년) — 전자상거래법의 거래 기록 보존 기간. 가입 화면의 보유기간 표와 같아야 한다. */
const TRADE_RECORD_YEARS = 5;

/** 탈퇴한 지 5년이 지난 회원의 회사 정보를 지운다. 지운 수를 돌려준다. */
export async function eraseExpiredLeftProfiles(log: FastifyBaseLogger, now = new Date()): Promise<number> {
  const limit = new Date(now);
  limit.setFullYear(limit.getFullYear() - TRADE_RECORD_YEARS);
  const ymd = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(limit).replaceAll('-', '');
  const left = await getMemberIdsLeftBefore(ymd);
  const profiles = left.length === 0 ? [] : await prisma.spMemberProfile.findMany({ where: { mbId: { in: left } } });
  let removed = 0;
  for (const profile of profiles) {
    try {
      await removeFiles(DOCUMENT_KINDS.map((kind) => profileFile(profile, kind)));
      removed += (await prisma.spMemberProfile.deleteMany({ where: { mbId: profile.mbId } })).count;
    } catch (err) {
      log.error({ err }, '보존 기간이 지난 탈퇴 회원의 회사 정보를 지우지 못했습니다');
    }
  }
  return removed;
}
