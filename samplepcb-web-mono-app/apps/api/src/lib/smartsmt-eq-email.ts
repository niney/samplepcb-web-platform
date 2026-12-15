import { SMT_EQ_TOPIC_LABELS } from '@sp/api-contract';
import type { SmtEqItemType, SmtEqTopic } from '@sp/api-contract';
import { esc, infoRow } from './pcb-rfq-email';

// ── SMT 의뢰의 고객 확인 요청 메일 (docs/SMARTSMT_INTEGRATION.md §13.9) ─────────────────────────
// PCB 제조 확인 메일(pcb-rfq-email.ts)과 같은 원칙이다:
//   · 메일에는 회신 단추를 넣지 않는다 — 메일 보안 게이트웨이가 링크를 미리 열어 본다. 단추는 주문내역 화면을 열 뿐이고
//     회신은 그 화면 안에서 POST 로만 한다.
//   · table + inline style, 동적 값은 전부 esc().

const WEB_BASE_URL = process.env.WEB_BASE_URL ?? 'https://local-web.samplepcb.co.kr';

const shell = (title: string, bodyHtml: string, footer: string): string => `
<div style="margin:0;padding:24px 12px;background:#f5f7fb;font-family:'Apple SD Gothic Neo','Malgun Gothic',sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;margin:0 auto;border-collapse:collapse;">
    <tr><td style="padding:0 4px 12px;font-size:15px;font-weight:800;color:#081226;">SAMPLEPCB · SMT</td></tr>
    <tr><td style="background:#ffffff;border:1px solid #e4eaf3;border-radius:12px;padding:24px;">
      <div style="font-size:17px;font-weight:700;color:#14243e;padding-bottom:12px;">${title}</div>
      ${bodyHtml}
    </td></tr>
    <tr><td style="padding:12px 4px 0;font-size:11px;color:#8593ab;">${footer}</td></tr>
  </table>
</div>`;

/** 주문내역 상세 딥링크 — 그 확인 요청으로 바로 간다(#smt-eq-{id}). */
export const smtEqCustomerUrl = (odId: string, eqId: number): string =>
  `${WEB_BASE_URL}/shop/orderinquiryview.php?od_id=${encodeURIComponent(odId)}#smt-eq-${String(eqId)}`;

/** 관리자 SMT 상세 — 회신 알림이 그 의뢰로 보낸다. */
// #eq — 상세가 「고객 확인 요청」 자리로 내려간다(§17).
export const smtAdminQuoteUrl = (quoteRowId: number): string => `${WEB_BASE_URL}/app/admin/smt/quotes/${String(quoteRowId)}#eq`;

const button = (href: string, label: string): string => `
      <div style="padding-top:20px;">
        <a href="${esc(href)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:10px 18px;border-radius:8px;">
          ${esc(label)}</a>
      </div>`;

const quoteBox = (text: string): string => `
      <div style="margin:0 0 14px;padding:12px 14px;background:#f8fafc;border-left:3px solid #0ea5e9;font-size:13px;color:#0f172a;line-height:1.7;white-space:pre-wrap;">${esc(text)}</div>`;

export interface SmtEqCustomerRequestEmailParams {
  projectName: string;
  odId: string;
  eqId: number;
  topic: SmtEqTopic;
  message: string;
  itemCount: number;
}

export function buildSmtEqCustomerRequestEmail(p: SmtEqCustomerRequestEmailParams): { subject: string; html: string } {
  const rows = [
    infoRow('주문번호', esc(p.odId)),
    infoRow('건', esc(p.projectName)),
    infoRow('구분', esc(SMT_EQ_TOPIC_LABELS[p.topic])),
    infoRow('확인할 항목', `<b>${String(p.itemCount)}개</b>`),
  ].join('');
  return {
    subject: `[샘플피씨비] SMT ${SMT_EQ_TOPIC_LABELS[p.topic]} 확인 요청 — ${p.projectName}`,
    html: shell(
      '확인이 필요한 사항이 있습니다',
      `
      <p style="margin:0 0 12px;font-size:13px;color:#333;line-height:1.6;">
        주문하신 <b>${esc(p.projectName)}</b> 건의 ${esc(SMT_EQ_TOPIC_LABELS[p.topic])}에 대해 확인이 필요한 사항이 <b>${String(p.itemCount)}개</b> 있습니다.
        <b>주문내역 상세</b>에서 항목마다 회신해 주세요.
      </p>${p.message.trim() === '' ? '' : quoteBox(p.message)}
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rows}
      </table>${button(smtEqCustomerUrl(p.odId, p.eqId), '주문내역에서 확인하기')}
      <p style="margin:10px 0 0;font-size:11px;color:#94a3b8;line-height:1.6;">
        이 버튼은 주문내역 화면을 열 뿐이며, 누르는 것만으로는 회신되지 않습니다.
      </p>`,
      '본 메일은 샘플피씨비 SMT 확인 요청 알림입니다.',
    ),
  };
}

export interface SmtEqCustomerAnswerEmailParams {
  projectName: string;
  customerId: string;
  topic: SmtEqTopic;
  items: readonly SmtEqItemType[];
  /** 관리자 SMT 상세 — 견적 행을 모르면 null(단추를 뺀다). */
  adminUrl: string | null;
}

export function buildSmtEqCustomerAnswerEmail(p: SmtEqCustomerAnswerEmailParams): { subject: string; html: string } {
  const rows = p.items
    .map(
      (item, index) => `
        <tr>
          <td style="padding:8px 10px;border:1px solid #e1e6ea;font-size:13px;color:#555;vertical-align:top;white-space:nowrap;">${String(index + 1)}</td>
          <td style="padding:8px 10px;border:1px solid #e1e6ea;font-size:13px;color:#222;line-height:1.6;">
            <div style="color:#64748b;white-space:pre-wrap;">${esc(item.question)}</div>
            <div style="padding-top:4px;font-weight:700;white-space:pre-wrap;">${esc(item.answer ?? '-')}</div>
          </td>
        </tr>`,
    )
    .join('');
  return {
    subject: `[SMT ${SMT_EQ_TOPIC_LABELS[p.topic]} 확인] 고객 회신 — ${p.projectName}`,
    html: shell(
      '고객이 확인 요청에 회신했습니다',
      `
      <p style="margin:0 0 12px;font-size:13px;color:#333;line-height:1.6;">
        <b>${esc(p.projectName)}</b> 건의 ${esc(SMT_EQ_TOPIC_LABELS[p.topic])} 확인 요청에 고객(${esc(p.customerId)})이 회신했습니다.
        내용을 보시고 확인을 마쳐 주세요.
      </p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;">${rows}
      </table>${p.adminUrl === null ? '' : button(p.adminUrl, 'SMT 의뢰 열기')}`,
      '본 메일은 샘플피씨비 SMT 확인 요청 알림입니다.',
    ),
  };
}
