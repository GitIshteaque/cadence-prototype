import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  Printer,
  Search,
  Send,
} from 'lucide-react';
import { pipelineApi } from '../lib/pipelineApi';
import type { TailoredPackage, WorkspaceSettings } from '../types/cadence';

interface PrintableDocumentSheetProps {
  tailoredPackage: TailoredPackage;
  jobTitle: string;
  company: string;
  sourceUrl?: string;
  description?: string;
  jobContactEmail?: string;
  jobContactPhone?: string;
  jobContactName?: string;
  candidateEmail?: string;
  settings: WorkspaceSettings;
  autoOpenEmail?: boolean;
  onAutoOpenConsumed?: () => void;
  onEmailSent?: (toEmail: string) => Promise<void> | void;
  onSkipEmailToFollowUp?: () => Promise<void> | void;
  onSaveContact?: (contact: {
    contactEmail?: string;
    contactPhone?: string;
    contactName?: string;
  }) => Promise<void>;
}

export function PrintableDocumentSheet({
  tailoredPackage,
  jobTitle,
  company,
  sourceUrl = '',
  description = '',
  jobContactEmail = '',
  jobContactPhone = '',
  jobContactName = '',
  candidateEmail = '',
  settings,
  autoOpenEmail = false,
  onAutoOpenConsumed,
  onEmailSent,
  onSkipEmailToFollowUp,
  onSaveContact,
}: PrintableDocumentSheetProps) {
  const [docType, setDocType] = useState<'cv' | 'coverLetter'>('cv');
  const [downloadingKind, setDownloadingKind] = useState<'cv' | 'coverLetter' | 'both' | null>(null);
  const [activeChannel, setActiveChannel] = useState<'none' | 'email' | 'whatsapp'>(
    autoOpenEmail ? 'email' : 'none'
  );
  const [focusHighlighted, setFocusHighlighted] = useState(false);
  const [skippingEmail, setSkippingEmail] = useState(false);
  const emailFormRef = useRef<HTMLFormElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const sendButtonRef = useRef<HTMLButtonElement | null>(null);

  const resolvedDefaultReplyTo = settings.defaultReplyToEmail || candidateEmail || '';

  // Email Dispatch state — auto-filled from extracted company email & user reply-to email
  const [recipientEmail, setRecipientEmail] = useState(jobContactEmail);
  const [ccEmail, setCcEmail] = useState('');
  const [replyToEmail, setReplyToEmail] = useState(resolvedDefaultReplyTo);
  const [emailSubject, setEmailSubject] = useState(
    `Application for ${jobTitle} — ${tailoredPackage.cv.fullName || 'Candidate'}`
  );
  const [attachCv, setAttachCv] = useState(true);
  const [attachCoverLetter, setAttachCoverLetter] = useState(true);
  const [sendingEmail, setSendingEmail] = useState(false);

  // WhatsApp Share state — prefers extracted company phone, falls back to saved WhatsApp number
  const [whatsappTarget, setWhatsappTarget] = useState(jobContactPhone || settings.whatsappNumber || '');
  const [whatsappFormat, setWhatsappFormat] = useState<'full' | 'short'>('full');
  const [copiedWa, setCopiedWa] = useState(false);

  const [findingContact, setFindingContact] = useState(false);
  const [contactEmailType, setContactEmailType] = useState<'hr_verified' | 'company_general' | 'external_hr' | 'none'>('none');
  const [verifiedCompanyWebsite, setVerifiedCompanyWebsite] = useState('');
  const autoLookupKeyRef = useRef<string>('');

  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isPortalOrComplaintEmail = (email: string): boolean => {
    const lower = email.trim().toLowerCase();
    if (!lower.includes('@')) return false;
    const [local, domain] = lower.split('@');
    if (
      /^(complaints?|grievances?|noreply|no-reply|donotreply|abuse|spam|billing|legal|privacy|postmaster|webmaster)([.+_-]|$)/i.test(
        local
      )
    ) {
      return true;
    }
    return /(^|\.)(internshala\.com|naukri\.com|linkedin\.com|indeed\.com|glassdoor\.com|foundit\.in|shine\.com|timesjobs\.com|remotive\.com|remoteok\.com|weworkremotely\.com|jobicy\.com|himalayas\.app|arbeitnow\.com|themuse\.com)$/i.test(
      domain
    );
  };

  // Keep auto-filled fields synchronized when switching jobs or when company contacts are saved
  useEffect(() => {
    const cleanInitial = jobContactEmail && !isPortalOrComplaintEmail(jobContactEmail) ? jobContactEmail : '';
    setRecipientEmail(cleanInitial);
    setContactEmailType('none');
    setVerifiedCompanyWebsite('');
  }, [jobContactEmail, company, jobTitle]);

  useEffect(() => {
    setReplyToEmail(settings.defaultReplyToEmail || candidateEmail || '');
  }, [settings.defaultReplyToEmail, candidateEmail]);

  useEffect(() => {
    setWhatsappTarget(jobContactPhone || settings.whatsappNumber || '');
  }, [jobContactPhone, settings.whatsappNumber, company, jobTitle]);

  useEffect(() => {
    setEmailSubject(`Application for ${jobTitle} — ${tailoredPackage.cv.fullName || 'Candidate'}`);
  }, [jobTitle, tailoredPackage.cv.fullName]);

  // Step 2 Focus Pointer: auto-open SMTP Email drawer, scroll into view, auto-find HR email if empty, and focus input/send button
  useEffect(() => {
    if (!autoOpenEmail) return;
    setActiveChannel('email');
    setFocusHighlighted(true);
    setError(null);

    const lookupKey = `${company}::${jobTitle}`;
    if (
      autoLookupKeyRef.current !== lookupKey &&
      (!recipientEmail.trim() || isPortalOrComplaintEmail(recipientEmail))
    ) {
      autoLookupKeyRef.current = lookupKey;
      void runAutoFindContact(true);
    }

    const focusTimer = window.setTimeout(() => {
      emailFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (!recipientEmail.trim() || isPortalOrComplaintEmail(recipientEmail)) {
        emailInputRef.current?.focus();
      } else {
        sendButtonRef.current?.focus();
      }
    }, 120);

    const ringTimer = window.setTimeout(() => {
      setFocusHighlighted(false);
    }, 4500);

    onAutoOpenConsumed?.();

    return () => {
      window.clearTimeout(focusTimer);
      window.clearTimeout(ringTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenEmail, company, jobTitle]);

  async function runAutoFindContact(silentIfEmpty = false) {
    if (findingContact) return;
    setFindingContact(true);
    setError(null);
    if (!silentIfEmpty) setNotice(null);
    try {
      const { data } = await pipelineApi.findContact({
        company,
        title: jobTitle,
        sourceUrl,
        description,
      });

      const nextEmail = data.contactEmail || (isPortalOrComplaintEmail(recipientEmail) ? '' : recipientEmail);
      const nextPhone = data.contactPhone || jobContactPhone;
      const nextName = data.contactName || jobContactName;

      if (data.contactEmail) setRecipientEmail(data.contactEmail);
      if (data.emailType) setContactEmailType(data.emailType);
      if (data.companyWebsite) setVerifiedCompanyWebsite(data.companyWebsite);
      if (data.contactPhone) setWhatsappTarget(data.contactPhone);

      if (onSaveContact && (data.contactEmail || data.contactPhone || data.contactName || isPortalOrComplaintEmail(jobContactEmail))) {
        try {
          await onSaveContact({
            contactEmail: nextEmail,
            contactPhone: nextPhone,
            contactName: nextName,
          });
        } catch {
          // Keep values filled in the form even if save fails
        }
      }

      if (data.contactEmail || data.contactPhone) {
        const parts = [
          data.contactEmail ? `Email: ${data.contactEmail}` : '',
          data.contactPhone ? `Phone: ${data.contactPhone}` : '',
        ].filter(Boolean);
        setNotice(`${parts.join(' · ')} — ${data.sourceNote}`);
      } else if (!silentIfEmpty) {
        setNotice(data.sourceNote);
      }
    } catch (err) {
      if (!silentIfEmpty) {
        setError(err instanceof Error ? err.message : 'Could not auto-find company contact.');
      }
    } finally {
      setFindingContact(false);
    }
  }

  function handleToggleChannel(channel: 'email' | 'whatsapp') {
    const next = activeChannel === channel ? 'none' : channel;
    setActiveChannel(next);
    setError(null);

    // Automatically look up direct company HR email/phone the first time the drawer opens if blank or stale portal email
    const lookupKey = `${company}::${jobTitle}`;
    if (
      next !== 'none' &&
      autoLookupKeyRef.current !== lookupKey &&
      ((next === 'email' && (!recipientEmail.trim() || isPortalOrComplaintEmail(recipientEmail))) ||
        (next === 'whatsapp' && !jobContactPhone.trim()))
    ) {
      autoLookupKeyRef.current = lookupKey;
      void runAutoFindContact(true);
    }
  }

  const { cv, coverLetter } = tailoredPackage;

  const fullCoverLetterPlain = useMemo(() => {
    return [
      coverLetter.salutation || 'Dear Hiring Team,',
      coverLetter.opening,
      ...(coverLetter.bodyParagraphs || []).filter(Boolean),
      coverLetter.closing,
      `${coverLetter.signOff || 'Sincerely,'}\n${cv.fullName || ''}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }, [coverLetter, cv.fullName]);

  const shortWhatsAppPitch = useMemo(() => {
    const topSkills = (cv.skills || []).slice(0, 5).join(', ');
    return [
      `Hi, I am ${cv.fullName || 'a candidate'} applying for the ${jobTitle} role at ${company}.`,
      coverLetter.opening,
      topSkills ? `Core strengths: ${topSkills}.` : '',
      `I have my tailored CV and cover letter PDF ready—happy to share or jump on a quick call.`,
      cv.contactLine || '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }, [cv, coverLetter, jobTitle, company]);

  const activeWhatsAppText = whatsappFormat === 'full' ? fullCoverLetterPlain : shortWhatsAppPitch;

  const whatsappHref = useMemo(() => {
    const digits = whatsappTarget.replace(/[^\d]/g, '');
    const encoded = encodeURIComponent(activeWhatsAppText);
    return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
  }, [whatsappTarget, activeWhatsAppText]);

  const mailtoHref = useMemo(() => {
    const to = encodeURIComponent(recipientEmail.trim());
    const params = new URLSearchParams({
      subject: emailSubject,
      body: fullCoverLetterPlain,
    });
    if (ccEmail.trim()) params.set('cc', ccEmail.trim());
    return `mailto:${to}?${params.toString()}`;
  }, [recipientEmail, ccEmail, emailSubject, fullCoverLetterPlain]);

  function handlePrint() {
    const prevTitle = document.title;
    const safeCompany = company.replace(/[^a-zA-Z0-9_-]+/g, '_');
    const safeName = (cv.fullName || 'Candidate').replace(/[^a-zA-Z0-9_-]+/g, '_');
    document.title =
      docType === 'cv'
        ? `${safeName}_CV_${safeCompany}`
        : `${safeName}_Cover_Letter_${safeCompany}`;
    window.print();
    setTimeout(() => {
      document.title = prevTitle;
    }, 500);
  }

  async function handleDownloadPdf(kind: 'cv' | 'coverLetter' | 'both') {
    setError(null);
    setNotice(null);
    setDownloadingKind(kind);
    try {
      const filename = await pipelineApi.downloadPdf({
        tailoredPackage,
        kind,
        jobTitle,
        company,
      });
      setNotice(`Downloaded ATS-ready PDF: ${filename}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF download failed.');
    } finally {
      setDownloadingKind(null);
    }
  }

  async function handleSendEmail(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!recipientEmail.trim()) {
      setError('Enter the recruiter or hiring team email address.');
      return;
    }
    setSendingEmail(true);
    try {
      const { data } = await pipelineApi.sendEmail({
        to: recipientEmail.trim(),
        cc: ccEmail.trim() || undefined,
        replyTo: replyToEmail.trim() || undefined,
        subject: emailSubject.trim(),
        attachCv,
        attachCoverLetter,
        jobTitle,
        company,
        tailoredPackage,
      });
      setNotice(
        `Sent professionally formatted email to ${data.to}${
          data.attachments.length ? ` with attached PDFs (${data.attachments.join(', ')})` : ''
        }. Application & Follow-Up schedule updated.`
      );
      if (onEmailSent) {
        try {
          await onEmailSent(data.to);
        } catch {
          // Email already sent; ignore secondary persistence error
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SMTP email delivery failed.');
    } finally {
      setSendingEmail(false);
    }
  }

  async function handleCopyWhatsApp() {
    try {
      await navigator.clipboard.writeText(activeWhatsAppText);
      setCopiedWa(true);
      setTimeout(() => setCopiedWa(false), 2000);
    } catch {
      setError('Could not access clipboard. Select and copy the preview text manually.');
    }
  }

  return (
    <div className="space-y-5">
      {/* Screen-only PDF Export & Dispatch Toolbar */}
      <div className="no-print bg-white border border-[#E4E4E7] rounded-lg p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md self-start">
            <button
              type="button"
              onClick={() => setDocType('cv')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                docType === 'cv' ? 'bg-[#0F172A] text-white' : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              Tailored CV Sheet
            </button>
            <button
              type="button"
              onClick={() => setDocType('coverLetter')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                docType === 'coverLetter'
                  ? 'bg-[#0F172A] text-white'
                  : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              Cover Letter Sheet
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={downloadingKind !== null}
              onClick={() => void handleDownloadPdf(docType)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
            >
              {downloadingKind === docType ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Download {docType === 'cv' ? 'CV' : 'Cover Letter'} PDF
            </button>

            <button
              type="button"
              disabled={downloadingKind !== null}
              onClick={() => void handleDownloadPdf('both')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] disabled:opacity-50 whitespace-nowrap"
            >
              {downloadingKind === 'both' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              Full Pack PDF
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
            >
              <Printer className="w-3.5 h-3.5" />
              Print
            </button>

            <button
              type="button"
              onClick={() => handleToggleChannel('email')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border whitespace-nowrap transition-colors ${
                activeChannel === 'email'
                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                  : 'text-[#18181B] bg-white border-[#E4E4E7] hover:bg-[#F8F9FA]'
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              Send Email
            </button>

            <button
              type="button"
              onClick={() => handleToggleChannel('whatsapp')}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border whitespace-nowrap transition-colors ${
                activeChannel === 'whatsapp'
                  ? 'bg-[#0F172A] text-white border-[#0F172A]'
                  : 'text-[#18181B] bg-white border-[#E4E4E7] hover:bg-[#F8F9FA]'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5" />
              Share WhatsApp
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 bg-[#F8F9FA] border border-[#B91C1C]/30 rounded-md text-xs text-[#B91C1C]">
            {error}
          </div>
        )}
        {notice && !error && (
          <div className="p-3 bg-[#F8F9FA] border border-[#15803D]/30 rounded-md text-xs text-[#15803D]">
            {notice}
          </div>
        )}

        {/* Email Dispatch Drawer */}
        {activeChannel === 'email' && (
          <form
            ref={emailFormRef}
            onSubmit={handleSendEmail}
            className={`pt-4 border-t border-[#E4E4E7] space-y-4 rounded-md transition-all ${
              focusHighlighted ? 'ring-2 ring-[#1D4ED8] bg-[#EFF6FF]/40 p-4 -mx-1' : ''
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[#18181B]">
                  Send Cover Letter &amp; PDF Attachments via Gmail
                </h3>
                <p className="text-xs text-[#52525B]">
                  Recipient and Reply-To emails auto-fill from the job listing and your profile, with ATS PDFs attached.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={findingContact}
                  onClick={() => void runAutoFindContact(false)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-[#18181B] bg-[#F8F9FA] border border-[#E4E4E7] rounded hover:bg-[#F1F5F9] disabled:opacity-50 whitespace-nowrap"
                >
                  {findingContact ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                  {findingContact ? 'Scanning company HR pages...' : 'Auto-Find Company HR Email'}
                </button>
                <a
                  href={mailtoHref}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#52525B] hover:text-[#18181B] underline underline-offset-2 whitespace-nowrap"
                >
                  Open in Mail App Instead
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>

            {recipientEmail.trim() && isPortalOrComplaintEmail(recipientEmail) && (
              <div className="p-2.5 bg-[#FEF2F2] border border-[#B91C1C]/30 rounded-md text-xs text-[#B91C1C]">
                <strong>Blocked job-portal / complaints address:</strong> &ldquo;{recipientEmail}&rdquo; does not go to {company}&apos;s HR team. Click <strong>Auto-Find Company HR Email</strong> or enter {company}&apos;s direct HR address.
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-[#52525B]">
                  Recipient HR / Company Email *{jobContactName ? ` (${jobContactName})` : ''}
                </label>
                <input
                  ref={emailInputRef}
                  type="email"
                  required
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  placeholder={findingContact ? 'Crawling official company site...' : 'hr@company.com'}
                  className="w-full px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/15"
                />
                {(contactEmailType !== 'none' || verifiedCompanyWebsite) && (
                  <p className="text-[11px] text-[#52525B] flex flex-wrap items-center gap-1.5">
                    {contactEmailType === 'hr_verified' && (
                      <span className="font-semibold text-[#15803D]">Verified Company HR Email</span>
                    )}
                    {contactEmailType === 'company_general' && (
                      <span className="font-medium text-[#0F172A]">Official Company Domain Email</span>
                    )}
                    {contactEmailType === 'external_hr' && (
                      <span className="font-medium text-[#0F172A]">Hiring / Recruiting Email</span>
                    )}
                    {verifiedCompanyWebsite && (
                      <a
                        href={verifiedCompanyWebsite}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline hover:text-[#0F172A]"
                      >
                        {verifiedCompanyWebsite.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
                      </a>
                    )}
                  </p>
                )}
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-[#52525B]">CC (Optional)</label>
                <input
                  type="email"
                  value={ccEmail}
                  onChange={(e) => setCcEmail(e.target.value)}
                  placeholder="referral@company.com"
                  className="w-full px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-[#52525B]">Reply-To Email (Auto-filled)</label>
                <input
                  type="email"
                  value={replyToEmail}
                  onChange={(e) => setReplyToEmail(e.target.value)}
                  placeholder="you@domain.com"
                  className="w-full px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-[#52525B]">Email Subject</label>
              <input
                type="text"
                value={emailSubject}
                onChange={(e) => setEmailSubject(e.target.value)}
                className="w-full px-3 py-1.5 text-sm bg-white border border-[#E4E4E7] rounded-md"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-xs text-[#18181B]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachCv}
                    onChange={(e) => setAttachCv(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#0F172A]"
                  />
                  Attach Tailored CV (PDF)
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachCoverLetter}
                    onChange={(e) => setAttachCoverLetter(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#0F172A]"
                  />
                  Attach Cover Letter (PDF)
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {onSkipEmailToFollowUp && (
                  <button
                    type="button"
                    disabled={skippingEmail || sendingEmail}
                    onClick={async () => {
                      setSkippingEmail(true);
                      try {
                        await onSkipEmailToFollowUp();
                      } finally {
                        setSkippingEmail(false);
                      }
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#52525B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] hover:text-[#18181B] disabled:opacity-50 whitespace-nowrap"
                  >
                    {skippingEmail && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Skip Email → Follow-Up Session
                  </button>
                )}
                <button
                  ref={sendButtonRef}
                  type="submit"
                  disabled={sendingEmail}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
                >
                  {sendingEmail ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  {sendingEmail ? 'Sending via SMTP...' : 'Send Application Email'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* WhatsApp Dispatch Drawer (Zero-Setup Direct WhatsApp Sharing) */}
        {activeChannel === 'whatsapp' && (
          <div className="pt-4 border-t border-[#E4E4E7] space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#18181B]">Share Cover Letter via WhatsApp</h3>
                <p className="text-xs text-[#52525B]">
                  Opens WhatsApp directly with your formatted cover letter or short recruiter pitch pre-filled—no extra
                  API setup required.
                </p>
              </div>
              <div className="inline-flex items-center gap-1 p-1 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md self-start">
                <button
                  type="button"
                  onClick={() => setWhatsappFormat('full')}
                  className={`px-2.5 py-1 text-xs font-medium rounded ${
                    whatsappFormat === 'full' ? 'bg-[#0F172A] text-white' : 'text-[#52525B]'
                  }`}
                >
                  Full Cover Letter
                </button>
                <button
                  type="button"
                  onClick={() => setWhatsappFormat('short')}
                  className={`px-2.5 py-1 text-xs font-medium rounded ${
                    whatsappFormat === 'short' ? 'bg-[#0F172A] text-white' : 'text-[#52525B]'
                  }`}
                >
                  Recruiter Pitch
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
              <div className="md:col-span-2 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-[#52525B]">
                    Recipient WhatsApp Number (auto-fills from company phone or your saved number)
                  </label>
                  <div className="flex items-center gap-2">
                    {jobContactPhone && settings.whatsappNumber && jobContactPhone !== settings.whatsappNumber && (
                      <>
                        <button
                          type="button"
                          onClick={() => setWhatsappTarget(jobContactPhone)}
                          className="text-[11px] text-[#52525B] hover:text-[#18181B] underline underline-offset-2"
                        >
                          Company Phone
                        </button>
                        <button
                          type="button"
                          onClick={() => setWhatsappTarget(settings.whatsappNumber)}
                          className="text-[11px] text-[#52525B] hover:text-[#18181B] underline underline-offset-2"
                        >
                          My Number
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={findingContact}
                      onClick={() => void runAutoFindContact(false)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#18181B] underline underline-offset-2 disabled:opacity-50"
                    >
                      {findingContact ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                      {findingContact ? 'Finding...' : 'Auto-Find Phone'}
                    </button>
                  </div>
                </div>
                <input
                  type="tel"
                  value={whatsappTarget}
                  onChange={(e) => setWhatsappTarget(e.target.value)}
                  placeholder={findingContact ? 'Searching company phone...' : 'e.g. +919876543210'}
                  className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-[#E4E4E7] rounded-md"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyWhatsApp()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#18181B] bg-white border border-[#E4E4E7] rounded-md hover:bg-[#F8F9FA] whitespace-nowrap"
                >
                  {copiedWa ? <Check className="w-3.5 h-3.5 text-[#15803D]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedWa ? 'Copied' : 'Copy Text'}
                </button>
                <a
                  href={whatsappHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-md hover:bg-[#1E293B] whitespace-nowrap"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  Open WhatsApp
                </a>
              </div>
            </div>

            <pre className="p-3.5 bg-[#F8F9FA] border border-[#E4E4E7] rounded-md text-xs text-[#18181B] whitespace-pre-wrap font-sans max-h-48 overflow-y-auto leading-relaxed">
              {activeWhatsAppText}
            </pre>
          </div>
        )}
      </div>

      {/* Printable A4 Sheet (Always Crisp White Paper) */}
      <div className="print-only-container mx-auto max-w-[816px] bg-white border border-[#E4E4E7] rounded-sm px-10 py-11 sm:px-14 sm:py-14 text-[#111827] leading-relaxed">
        {docType === 'cv' ? (
          <article className="space-y-6">
            {/* CV Header */}
            <header className="border-b border-[#111827] pb-4 space-y-1.5">
              <h1 className="text-2xl font-bold tracking-tight text-[#111827] font-display">
                {cv.fullName || 'Candidate Name'}
              </h1>
              {cv.headline && (
                <p className="text-sm font-medium text-[#374151]">{cv.headline}</p>
              )}
              {cv.contactLine && (
                <p className="text-xs text-[#4B5563] font-mono">{cv.contactLine}</p>
              )}
            </header>

            {/* Summary */}
            {cv.summary && (
              <section className="space-y-1.5">
                <h2 className="text-xs font-semibold tracking-wider text-[#111827] uppercase border-b border-[#E5E7EB] pb-1">
                  Profile Summary
                </h2>
                <p className="text-[13px] text-[#1F2937] leading-[1.55]">{cv.summary}</p>
              </section>
            )}

            {/* Core Skills */}
            {cv.skills?.length > 0 && (
              <section className="space-y-1.5">
                <h2 className="text-xs font-semibold tracking-wider text-[#111827] uppercase border-b border-[#E5E7EB] pb-1">
                  Core Competencies
                </h2>
                <p className="text-[13px] text-[#1F2937] leading-[1.55]">{cv.skills.join(' · ')}</p>
              </section>
            )}

            {/* Experience */}
            {cv.experiences?.length > 0 && (
              <section className="space-y-3.5">
                <h2 className="text-xs font-semibold tracking-wider text-[#111827] uppercase border-b border-[#E5E7EB] pb-1">
                  Experience
                </h2>
                <div className="space-y-4">
                  {cv.experiences.map((exp, idx) => (
                    <div key={`${exp.company}-${idx}`} className="print-avoid-break space-y-1">
                      <div className="flex items-baseline justify-between gap-4">
                        <h3 className="text-[14px] font-semibold text-[#111827]">
                          {exp.role}
                          {exp.company ? ` — ${exp.company}` : ''}
                        </h3>
                        <span className="text-xs font-mono text-[#4B5563] whitespace-nowrap shrink-0 tabular-nums">
                          {exp.dates}
                        </span>
                      </div>
                      {exp.location && <div className="text-xs text-[#4B5563]">{exp.location}</div>}
                      <ul className="list-disc pl-4 space-y-1 pt-0.5 text-[13px] text-[#1F2937] leading-[1.5]">
                        {exp.bullets.filter(Boolean).map((bullet, bIdx) => (
                          <li key={bIdx}>{bullet}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Projects */}
            {cv.projects?.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="text-xs font-semibold tracking-wider text-[#111827] uppercase border-b border-[#E5E7EB] pb-1">
                  Selected Projects
                </h2>
                <div className="space-y-2.5">
                  {cv.projects.map((proj, idx) => (
                    <div key={`${proj.name}-${idx}`} className="print-avoid-break space-y-0.5">
                      <div className="flex items-baseline justify-between gap-4">
                        <h3 className="text-[13.5px] font-semibold text-[#111827]">
                          {proj.name}
                          {proj.context ? ` · ${proj.context}` : ''}
                        </h3>
                        <span className="text-xs font-mono text-[#4B5563] whitespace-nowrap shrink-0 tabular-nums">
                          {proj.dates}
                        </span>
                      </div>
                      <p className="text-[13px] text-[#1F2937] leading-[1.5]">{proj.summary}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Education */}
            {cv.education?.length > 0 && (
              <section className="space-y-2">
                <h2 className="text-xs font-semibold tracking-wider text-[#111827] uppercase border-b border-[#E5E7EB] pb-1">
                  Education
                </h2>
                <div className="space-y-2">
                  {cv.education.map((edu, idx) => (
                    <div key={`${edu.institution}-${idx}`} className="print-avoid-break">
                      <div className="flex items-baseline justify-between gap-4">
                        <h3 className="text-[13.5px] font-semibold text-[#111827]">
                          {edu.degree} — {edu.institution}
                        </h3>
                        <span className="text-xs font-mono text-[#4B5563] whitespace-nowrap shrink-0 tabular-nums">
                          {edu.dates}
                        </span>
                      </div>
                      {edu.details && <p className="text-xs text-[#4B5563] mt-0.5">{edu.details}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </article>
        ) : (
          <article className="space-y-6">
            {/* Cover Letter Header */}
            <header className="border-b border-[#111827] pb-4 space-y-1">
              <h1 className="text-2xl font-bold tracking-tight text-[#111827] font-display">
                {cv.fullName || 'Candidate Name'}
              </h1>
              {cv.contactLine && <p className="text-xs text-[#4B5563] font-mono">{cv.contactLine}</p>}
            </header>

            <div className="space-y-1 text-[13px] text-[#374151]">
              <div className="font-mono text-xs">{coverLetter.date}</div>
              <div className="font-medium text-[#111827]">
                {coverLetter.recipientLine || `Hiring Team · ${company}`}
              </div>
              <div className="text-xs text-[#4B5563]">Re: {jobTitle}</div>
            </div>

            <div className="space-y-4 text-[13.5px] text-[#1F2937] leading-[1.65]">
              <p className="font-medium">{coverLetter.salutation || 'Dear Hiring Team,'}</p>
              <p>{coverLetter.opening}</p>
              {coverLetter.bodyParagraphs?.filter(Boolean).map((para, idx) => (
                <p key={idx}>{para}</p>
              ))}
              <p>{coverLetter.closing}</p>
            </div>

            <div className="pt-4 space-y-1 text-[13.5px] text-[#111827]">
              <p>{coverLetter.signOff || 'Sincerely,'}</p>
              <p className="font-semibold">{cv.fullName}</p>
            </div>
          </article>
        )}
      </div>
    </div>
  );
}
