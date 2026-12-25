import nodemailer from 'nodemailer';
import { isBlockedPortalOrComplaintEmail, PipelineError } from './geminiClient.ts';
import { generatePackagePdfBuffer, sanitizePdfFilename } from './pdfGenerator.ts';
import type { TailoredPackage } from '../src/types/cadence.ts';

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

export function getSmtpConfig(): SmtpConfig | null {
  const gmailUser = process.env.GMAIL_USER?.trim();
  const gmailPass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, '').trim();
  if (gmailUser && gmailPass) {
    const from = process.env.SMTP_FROM?.trim() || gmailUser;
    return {
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: gmailUser,
      pass: gmailPass,
      from,
    };
  }

  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.replace(/\s+/g, '').trim();
  if (!host || !user || !pass) {
    return null;
  }

  const port = Number(process.env.SMTP_PORT) || 587;
  const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure = secureEnv === 'true' || port === 465;
  const from = process.env.SMTP_FROM?.trim() || user;

  return { host, port, secure, user, pass, from };
}

export function getSmtpStatus() {
  const cfg = getSmtpConfig();
  const mode =
    process.env.GMAIL_USER?.trim() && process.env.GMAIL_APP_PASSWORD?.trim()
      ? 'gmail'
      : cfg
        ? 'smtp'
        : 'none';
  return {
    configured: Boolean(cfg),
    mode,
    host: cfg ? cfg.host : null,
    port: cfg ? cfg.port : null,
    fromAddress: cfg ? cfg.from : null,
  };
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SIMPLE_EMAIL_RE = /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/;

function validateEmailAddress(raw: string, fieldName: string): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned || cleaned.length > 254 || /[\r\n]/.test(cleaned) || !SIMPLE_EMAIL_RE.test(cleaned)) {
    throw new PipelineError(`Please enter a valid ${fieldName} email address.`, 400, 'INVALID_EMAIL');
  }
  return cleaned;
}

export function buildProfessionalEmailHtml(params: {
  candidateName: string;
  candidateHeadline: string;
  contactLine: string;
  jobTitle: string;
  company: string;
  contextLabel?: string;
  bodyParagraphs: string[];
  signOff: string;
  attachmentLabels: string[];
}): string {
  const paragraphsHtml = params.bodyParagraphs
    .map(
      (p) =>
        `<p class="email-p" style="margin:0 0 11px 0;font-size:13.5px;line-height:1.56;color:#1E293B;word-break:break-word;overflow-wrap:anywhere;">${escapeHtml(p)}</p>`
    )
    .join('');

  const attachmentsBadge =
    params.attachmentLabels.length > 0
      ? `<div style="margin-top:14px;padding:9px 11px;background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:5px;font-size:11.5px;line-height:1.45;color:#475569;word-break:break-word;overflow-wrap:anywhere;">
          <strong style="color:#0F172A;">Attached PDFs:</strong> ${escapeHtml(params.attachmentLabels.join(' · '))}
         </div>`
      : '';

  const contextPrefix = params.contextLabel || 'Application for';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
  <style>
    body { margin: 0; padding: 0; -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    @media only screen and (max-width: 600px) {
      .email-outer { padding: 8px !important; }
      .email-card { border-radius: 4px !important; }
      .email-header { padding: 14px 14px 12px 14px !important; }
      .email-body { padding: 14px 14px 16px 14px !important; }
      .email-footer { padding: 11px 14px !important; font-size: 10.5px !important; }
      .email-name { font-size: 14.5px !important; }
      .email-headline { font-size: 11.5px !important; }
      .email-role { font-size: 11px !important; }
      .email-p { font-size: 13px !important; line-height: 1.52 !important; margin-bottom: 10px !important; }
      .email-signoff { font-size: 12.5px !important; }
    }
  </style>
</head>
<body class="email-outer" style="margin:0;padding:14px;background-color:#F8F9FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;">
    <tr>
      <td align="center" style="padding:0;">
        <div class="email-card" style="width:100%;max-width:560px;margin:0 auto;text-align:left;background-color:#FFFFFF;border:1px solid #E4E4E7;border-top:3px solid #0F172A;border-radius:6px;overflow:hidden;">
          <div class="email-header" style="padding:18px 20px 14px 20px;border-bottom:1px solid #E4E4E7;">
            <div class="email-name" style="font-size:15.5px;font-weight:700;color:#0F172A;letter-spacing:-0.01em;line-height:1.3;">
              ${escapeHtml(params.candidateName)}
            </div>
            ${
              params.candidateHeadline
                ? `<div class="email-headline" style="margin-top:3px;font-size:12px;line-height:1.4;color:#475569;word-break:break-word;">${escapeHtml(params.candidateHeadline)}</div>`
                : ''
            }
            <div class="email-role" style="margin-top:7px;font-size:11.5px;line-height:1.4;color:#64748B;word-break:break-word;">
              ${escapeHtml(contextPrefix)} <strong style="color:#0F172A;">${escapeHtml(params.jobTitle)}</strong> at ${escapeHtml(params.company)}
            </div>
          </div>

          <div class="email-body" style="padding:18px 20px;">
            ${paragraphsHtml}
            <div class="email-signoff" style="margin-top:16px;font-size:13px;line-height:1.45;color:#0F172A;">
              <div>${escapeHtml(params.signOff)}</div>
              <div style="margin-top:3px;font-weight:600;">${escapeHtml(params.candidateName)}</div>
            </div>
            ${attachmentsBadge}
          </div>

          ${
            params.contactLine
              ? `<div class="email-footer" style="padding:12px 20px;background-color:#F8FAFC;border-top:1px solid #E4E4E7;font-size:11px;line-height:1.45;color:#64748B;word-break:break-word;overflow-wrap:anywhere;">
                  ${escapeHtml(params.contactLine)}
                 </div>`
              : ''
          }
        </div>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function verifySmtpConnection(): Promise<{ ok: boolean; host: string; fromAddress: string }> {
  const cfg = getSmtpConfig();
  if (!cfg) {
    throw new PipelineError(
      'Email sending is not connected yet. Add GMAIL_USER (your Gmail address) and GMAIL_APP_PASSWORD in Settings > Secrets — Gmail server settings are handled automatically.',
      400,
      'SMTP_NOT_CONFIGURED'
    );
  }

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
  });

  try {
    await transporter.verify();
    return { ok: true, host: cfg.host, fromAddress: cfg.from };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Connection failed';
    throw new PipelineError(`SMTP verification failed: ${detail}`, 502, 'SMTP_VERIFY_FAILED');
  }
}

export async function sendApplicationEmail(params: {
  to: string;
  cc?: string;
  replyTo?: string;
  subject: string;
  customMessage?: string;
  attachCv: boolean;
  attachCoverLetter: boolean;
  jobTitle: string;
  company: string;
  tailoredPackage: TailoredPackage;
}) {
  const cfg = getSmtpConfig();
  if (!cfg) {
    throw new PipelineError(
      'Email sending is not connected yet. Add GMAIL_USER and GMAIL_APP_PASSWORD in Settings > Secrets (host and port are automatic), or click "Open in Mail App Instead".',
      400,
      'SMTP_NOT_CONFIGURED'
    );
  }

  const toEmail = validateEmailAddress(params.to, 'recipient');
  if (isBlockedPortalOrComplaintEmail(toEmail)) {
    throw new PipelineError(
      `Blocked sending to "${toEmail}" because it is a job portal or complaints mailbox, not the hiring company's HR address. Click "Auto-Find Company HR Email" to resolve the company's direct email, or enter it manually.`,
      400,
      'PORTAL_EMAIL_BLOCKED'
    );
  }
  const ccEmail = params.cc?.trim() ? validateEmailAddress(params.cc, 'CC') : undefined;
  const replyToEmail = params.replyTo?.trim() ? validateEmailAddress(params.replyTo, 'Reply-To') : undefined;

  const subject = String(params.subject || `Application: ${params.jobTitle} — ${params.tailoredPackage.cv.fullName}`)
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 200);

  const { cv, coverLetter } = params.tailoredPackage;
  const candidateName = (cv.fullName || 'Candidate').trim().slice(0, 140);
  const signOff = (coverLetter.signOff || 'Best regards,').trim().slice(0, 80);

  const bodyParagraphs = params.customMessage?.trim()
    ? params.customMessage
        .trim()
        .slice(0, 8000)
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
    : [
        coverLetter.salutation || 'Dear Hiring Team,',
        coverLetter.opening,
        ...(coverLetter.bodyParagraphs || []),
        coverLetter.closing,
      ]
        .map((p) => String(p || '').trim())
        .filter(Boolean);

  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  const attachmentLabels: string[] = [];

  if (params.attachCv) {
    const cvBuf = await generatePackagePdfBuffer({
      tailoredPackage: params.tailoredPackage,
      kind: 'cv',
      jobTitle: params.jobTitle,
      company: params.company,
    });
    const filename = sanitizePdfFilename([candidateName, 'CV', params.company]);
    attachments.push({ filename, content: cvBuf, contentType: 'application/pdf' });
    attachmentLabels.push(filename);
  }

  if (params.attachCoverLetter) {
    const clBuf = await generatePackagePdfBuffer({
      tailoredPackage: params.tailoredPackage,
      kind: 'coverLetter',
      jobTitle: params.jobTitle,
      company: params.company,
    });
    const filename = sanitizePdfFilename([candidateName, 'Cover_Letter', params.company]);
    attachments.push({ filename, content: clBuf, contentType: 'application/pdf' });
    attachmentLabels.push(filename);
  }

  const plainText = [
    ...bodyParagraphs,
    '',
    signOff,
    candidateName,
    cv.contactLine || '',
  ]
    .filter((line) => line !== undefined)
    .join('\n\n');

  const html = buildProfessionalEmailHtml({
    candidateName,
    candidateHeadline: cv.headline || '',
    contactLine: cv.contactLine || '',
    jobTitle: params.jobTitle,
    company: params.company,
    contextLabel: 'Application for',
    bodyParagraphs,
    signOff,
    attachmentLabels,
  });

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
  });

  try {
    const info = await transporter.sendMail({
      from: cfg.from,
      to: toEmail,
      ...(ccEmail ? { cc: ccEmail } : {}),
      ...(replyToEmail ? { replyTo: replyToEmail } : {}),
      subject,
      text: plainText,
      html,
      attachments,
    });

    return {
      sent: true,
      messageId: info.messageId,
      from: cfg.from,
      to: toEmail,
      attachments: attachmentLabels,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'SMTP delivery failed';
    throw new PipelineError(`Could not send email via SMTP: ${detail}`, 502, 'SMTP_SEND_FAILED');
  }
}

export async function sendFollowUpEmail(params: {
  to: string;
  replyTo?: string;
  subject?: string;
  customMessage?: string;
  candidateName: string;
  candidateHeadline?: string;
  candidateContactLine?: string;
  candidatePhone?: string;
  jobTitle: string;
  company: string;
  appliedDate?: string;
  followUpNumber?: number;
  attachCv?: boolean;
  tailoredPackage?: TailoredPackage | null;
}) {
  const cfg = getSmtpConfig();
  if (!cfg) {
    throw new PipelineError(
      'Email sending is not connected yet. Add GMAIL_USER and GMAIL_APP_PASSWORD in Settings > Secrets.',
      400,
      'SMTP_NOT_CONFIGURED'
    );
  }

  const toEmail = validateEmailAddress(params.to, 'recipient');
  if (isBlockedPortalOrComplaintEmail(toEmail)) {
    throw new PipelineError(
      `Blocked sending follow-up to "${toEmail}" because it is a job portal or complaints mailbox, not the hiring company's HR address.`,
      400,
      'PORTAL_EMAIL_BLOCKED'
    );
  }
  const replyToEmail = params.replyTo?.trim() ? validateEmailAddress(params.replyTo, 'Reply-To') : undefined;

  const candidateName = (params.candidateName || params.tailoredPackage?.cv?.fullName || 'Candidate')
    .trim()
    .slice(0, 140);
  const candidateHeadline = (params.candidateHeadline || params.tailoredPackage?.cv?.headline || '').trim();
  const contactLine = (
    params.candidateContactLine ||
    params.tailoredPackage?.cv?.contactLine ||
    [params.replyTo, params.candidatePhone].filter(Boolean).join(' · ')
  ).trim();

  const followNum = Math.max(1, Number(params.followUpNumber) || 1);
  const subject = String(
    params.subject || `Follow-Up: ${params.jobTitle} Application — ${candidateName}`
  )
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 200);

  const datePhrase = params.appliedDate ? ` on ${params.appliedDate}` : ' recently';
  const defaultParagraphs =
    followNum === 1
      ? [
          `Dear ${params.company} Hiring Team,`,
          `I hope you are doing well. I am writing to briefly follow up on my application for the ${params.jobTitle} position submitted${datePhrase}.`,
          `I remain strongly interested in contributing to ${params.company}, and I would welcome the opportunity to share how my hands-on background aligns with your team's immediate goals.`,
          `Please let me know if you need any additional information or if there is a convenient time for a quick introductory call${params.candidatePhone ? ` (I can also be reached directly at ${params.candidatePhone})` : ''}.`,
        ]
      : [
          `Dear ${params.company} Hiring Team,`,
          `I am checking in one more time regarding my application for the ${params.jobTitle} role at ${params.company}.`,
          `I would still be delighted to be considered if the position remains open, and I am happy to arrange a brief conversation at your convenience.`,
          `Thank you for your time and consideration.`,
        ];

  const bodyParagraphs = params.customMessage?.trim()
    ? params.customMessage
        .trim()
        .slice(0, 6000)
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
    : defaultParagraphs;

  const attachments: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  const attachmentLabels: string[] = [];

  if (params.attachCv && params.tailoredPackage?.cv) {
    const cvBuf = await generatePackagePdfBuffer({
      tailoredPackage: params.tailoredPackage,
      kind: 'cv',
      jobTitle: params.jobTitle,
      company: params.company,
    });
    const filename = sanitizePdfFilename([candidateName, 'CV', params.company]);
    attachments.push({ filename, content: cvBuf, contentType: 'application/pdf' });
    attachmentLabels.push(filename);
  }

  const signOff = 'Warm regards,';
  const plainText = [...bodyParagraphs, '', signOff, candidateName, contactLine].filter(Boolean).join('\n\n');

  const html = buildProfessionalEmailHtml({
    candidateName,
    candidateHeadline,
    contactLine,
    jobTitle: params.jobTitle,
    company: params.company,
    contextLabel: 'Follow-Up regarding',
    bodyParagraphs,
    signOff,
    attachmentLabels,
  });

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 12000,
    greetingTimeout: 12000,
  });

  try {
    const info = await transporter.sendMail({
      from: cfg.from,
      to: toEmail,
      ...(replyToEmail ? { replyTo: replyToEmail } : {}),
      subject,
      text: plainText,
      html,
      attachments,
    });

    return {
      sent: true,
      messageId: info.messageId,
      from: cfg.from,
      to: toEmail,
      attachments: attachmentLabels,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'SMTP follow-up delivery failed';
    throw new PipelineError(`Could not send follow-up email: ${detail}`, 502, 'SMTP_SEND_FAILED');
  }
}
