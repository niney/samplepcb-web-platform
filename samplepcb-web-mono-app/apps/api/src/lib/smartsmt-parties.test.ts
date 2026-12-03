import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import { getMemberContactRow, getShopEstimateProfile } from './g5-db';
import { readSmtRecipient, readSmtSupplier } from './smartsmt-parties';

const { db } = vi.hoisted(() => ({ db: { spMemberProfile: { findUnique: vi.fn() } } }));
vi.mock('./prisma', () => ({ prisma: db }));
vi.mock('./g5-db', () => ({ getMemberContactRow: vi.fn(), getShopEstimateProfile: vi.fn() }));
const contact = vi.mocked(getMemberContactRow);
const shop = vi.mocked(getShopEstimateProfile);
const log = { warn: vi.fn() } as unknown as FastifyBaseLogger;

const member = { name: ' 홍길동 ', email: 'hong@example.com', hp: '010-1111-2222', tel: '02-123-4567', legacyCompany: '옛 상사' };

beforeEach(() => {
  vi.clearAllMocks();
  db.spMemberProfile.findUnique.mockResolvedValue(null);
});

// SmartSMT 로그인 인계(spcb/sso/smartsmt.php)와 같은 규칙 — smteyes 통합 견적서의 수신 칸과 같은 값이 되어야 한다.
describe('readSmtRecipient — 통합 견적서의 수신', () => {
  it('이름 · 회사명(프로필 → mb_2) · 연락처(휴대폰 → 일반전화) · 이메일', async () => {
    contact.mockResolvedValue(member);
    db.spMemberProfile.findUnique.mockResolvedValue({ companyName: '홍 상사' });
    await expect(readSmtRecipient('hong123', log)).resolves.toEqual({
      source: 'applicant',
      mbId: 'hong123',
      companyName: '홍 상사',
      name: '홍길동',
      email: 'hong@example.com',
      phone: '010-1111-2222',
    });
    expect(db.spMemberProfile.findUnique).toHaveBeenCalledWith({ where: { mbId: 'hong123' }, select: { companyName: true } });
  });

  it('프로필 회사명이 없으면 mb_2, 휴대폰이 없으면 일반전화, 아이디와 같은 이메일은 뺀다', async () => {
    contact.mockResolvedValue({ ...member, hp: '', email: 'HONG@example.com' });
    await expect(readSmtRecipient('hong@example.com', log)).resolves.toMatchObject({
      companyName: '옛 상사',
      phone: '02-123-4567',
      email: '',
    });
  });

  it('아이디가 없거나 탈퇴 · 차단 회원(행 없음)이면 null, 읽기 실패도 null', async () => {
    await expect(readSmtRecipient(null, log)).resolves.toBeNull();
    expect(contact).not.toHaveBeenCalled();
    contact.mockResolvedValue(null);
    await expect(readSmtRecipient('ghost', log)).resolves.toBeNull();
    contact.mockRejectedValue(new Error('db down'));
    await expect(readSmtRecipient('hong123', log)).resolves.toBeNull();
    expect(log.warn).toHaveBeenCalled();
  });
});

describe('readSmtSupplier — 통합 견적서의 공급자 · 결제계좌', () => {
  it('쇼핑몰 기본환경설정을 그대로, 읽기 실패는 null', async () => {
    const profile = { name: '샘플', owner: '대표', tel: '02', zip: '1', addr: '주소', managerName: '담당', managerEmail: 'm@example.com', bankAccount: '은행 1' };
    shop.mockResolvedValue(profile);
    await expect(readSmtSupplier(log)).resolves.toEqual(profile);
    shop.mockRejectedValue(new Error('db down'));
    await expect(readSmtSupplier(log)).resolves.toBeNull();
  });
});
