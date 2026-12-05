import { SMT_CLAIM_KIND_LABELS, SMT_CLAIM_RESOLUTION_LABELS } from '@sp/api-contract';
import type { SmtClaimKind, SmtClaimResolution } from '@sp/api-contract';
import { esc, infoRow } from './pcb-rfq-email';

// ── SMT 클레임 · A/S 메일 (docs/SMARTSMT_INTEGRATION.md §13.14) ───────────────────────────────
// 접수 확인(고객) · 판정 회신(고객). PCB 클레임 메일과 같은 원칙이다 — table + inline style, 동적 값은 전부 esc(),
// 단추는 주문내역 화면을 열 뿐이다.

const WEB_BASE_URL = process.env.WEB_BASE_URL ?? 'https://local-web.samplepcb.co.kr';

const shell = (title: string, bodyHtml: string): string => `
<div style="margin:0;padding:24px 12px;background:#f5f7fb;font-family:'Apple SD Gothic Neo','Malgun Gothic',sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;margin:0 auto;border-collapse:collapse;">
    <tr><td style="padding:0 4px 12px;font-size:15px;font-weight:800;color:#081226;">SAMPLEPCB · SMT</td></tr>
    <tr><td style="background:#ffffff;border:1px solid #e4eaf3;border-radius:12px;padding:24px;">
      <div style="font-size:17px;font-weight:700;color:#14243e;padding-bottom:12px;">${title}</div>
      ${bodyHtml}
    </td></tr>
    <tr><td style="padding:12px 4px 0;font-size:11px;color:#8593ab;">본 메일은 샘플피씨비 SMT A/S 알림입니다.</td></tr>
  </table>
</div>`;

/** 주문내역 상세 딥링크 — 그 접수로 바로 간다(#smt-as-{id}). */
export const smtClaimCustomerUrl = (odId: string, claimId: number): string =>
  `${WEB_BASE_URL}/shop/orderinquiryview.php?od_id=${encodeURIComponent(odId)}#smt-as-${String(claimId)}`;

const button = (href: string, label: string): string => `
      <div style="padding-top:20px;">
        <a href="${esc(href)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:10px 18px;border-radius:8px;">
          ${esc(label)}</a>
      </div>`;

const quoteBox = (text: string): string => `
      <div style="margin:0 0 14px;padding:12px 14px;background:#f8fafc;border-left:3px solid #0ea5e9;font-size:13px;color:#0f172a;line-height:1.7;white-space:pre-wrap;">${esc(text)}</div>`;

export interface SmtClaimReceivedEmailParams {
  customerName: string;
  projectName: string;
  odId: string;
  claimId: number;
  kind: SmtClaimKind;
  affectedQty: number;
  /** 주문 수량 — 모르면 0. */
  orderedQty: number;
  /** 담당자가 대신 접수했다(전화 · 메일로 받은 것). */
  byAdmin: boolean;
}

export function buildSmtClaimReceivedEmail(p: SmtClaimReceivedEmailParams): { subject: string; html: string } {
  const qty = p.orderedQty > 0 ? `${String(p.affectedQty)} / ${String(p.orderedQty)}` : String(p.affectedQty);
  const rows = [infoRow('주문번호', esc(p.odId)), infoRow('건', esc(p.projectName)), infoRow('유형', esc(SMT_CLAIM_KIND_LABELS[p.kind])), infoRow('문제 수량', esc(qty))].join('');
  return {
    subject: `[샘플피씨비] SMT A/S 접수 — ${p.projectName}`,
    html: shell(
      'A/S 접수가 완료되었습니다',
      `
      <p style="margin:0 0 12px;font-size:13px;color:#333;line-height:1.6;">
        ${esc(p.customerName)} 님, <b>${esc(p.projectName)}</b> 건의 A/S ${p.byAdmin ? '요청을 담당자가 접수했습니다' : '접수가 완료되었습니다'}.
        담당자가 검토한 뒤 처리 방안을 안내드립니다.
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rows}
      </table>${button(smtClaimCustomerUrl(p.odId, p.claimId), '주문내역에서 보기')}
      <p style="margin:10px 0 0;font-size:11px;color:#94a3b8;line-height:1.6;">
        접수만으로 주문 취소 · 환불이 자동으로 진행되지 않습니다.
      </p>`,
    ),
  };
}

export interface SmtClaimDecidedEmailParams {
  customerName: string;
  projectName: string;
  odId: string;
  claimId: number;
  resolved: boolean;
  resolutionKind: SmtClaimResolution | null;
  response: string;
}

export function buildSmtClaimDecidedEmail(p: SmtClaimDecidedEmailParams): { subject: string; html: string } {
  const outcome = p.resolved ? (p.resolutionKind === null ? '처리 완료' : SMT_CLAIM_RESOLUTION_LABELS[p.resolutionKind]) : '처리 불가';
  const rows = [infoRow('주문번호', esc(p.odId)), infoRow('건', esc(p.projectName)), infoRow('처리', `<b>${esc(outcome)}</b>`)].join('');
  const rework =
    p.resolved && p.resolutionKind === 'rework'
      ? `
      <p style="margin:0 0 12px;font-size:13px;color:#333;line-height:1.6;">
        재작업을 위해 제품을 보내 주셔야 합니다 — 보내실 곳과 방법은 아래 안내를 확인해 주세요. 진행 상황은 주문내역에서 볼 수 있습니다.
      </p>`
      : '';
  return {
    subject: `[샘플피씨비] SMT A/S ${p.resolved ? '처리 안내' : '검토 결과'} — ${p.projectName}`,
    html: shell(
      p.resolved ? 'A/S 처리 방안을 안내드립니다' : 'A/S 검토 결과를 안내드립니다',
      `
      <p style="margin:0 0 12px;font-size:13px;color:#333;line-height:1.6;">
        ${esc(p.customerName)} 님, 접수하신 <b>${esc(p.projectName)}</b> 건의 검토가 끝났습니다.
      </p>${rework}${quoteBox(p.response)}
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rows}
      </table>${button(smtClaimCustomerUrl(p.odId, p.claimId), '주문내역에서 보기')}`,
    ),
  };
}
